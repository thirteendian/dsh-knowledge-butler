"""切分：把资料/笔记正文切成带页码、标题与字符偏移的 chunk。

规则（plan §5.3）：
- 资料按 `〔p.N〕` 切页；页 ≤1800 字一块；超长按段落切 900–1400 字，重叠 120。
- 解析不到页码：page=None，不猜页号。
- 笔记按 markdown 标题分节；单块 ≤1200 字；超长按段落切，重叠 80。
- char_start/char_end 相对“可索引正文”（资料 = 去掉页标记后的正文；笔记 = 去掉
  frontmatter 的正文），与 /docs 返回的 body 可能相差 frontmatter/页标记长度。
"""

import bisect
import re

PAGE_RE = re.compile(r"[〔\[]\s*p\.?\s*(\d+)\s*[〕\]]", re.IGNORECASE)
# OCR 对页码未知的前页会写 `〔p.??/pdf.N〕`：书页未知，但 PDF 页已知。
# 这类页不能整页丢掉（否则封面/序言既搜不到，page=1 也 404）；这里把
# PDF 页码当成定位用的 page。已知书页的 `〔p.N〕` 仍优先。
PAGE_ANY_RE = re.compile(
    r"[〔\[]\s*p\.(?:(?P<book>\d+)|\?\?/pdf\.(?P<pdf>\d+))\s*[〕\]]",
    re.IGNORECASE,
)
_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_FENCE_RE = re.compile(r"^(```|~~~)")

BOOK_PAGE_LIMIT = 1800
BOOK_CHUNK_MAX = 1400
BOOK_CHUNK_MIN = 900
BOOK_OVERLAP = 120

NOTE_SECTION_LIMIT = 1200
NOTE_CHUNK_MIN = 600
NOTE_OVERLAP = 80


def normalize_page_markers(text):
    """把 [p.49] / 〔p. 49〕 统一成 〔p.49〕。"""
    return PAGE_RE.sub(lambda m: "〔p.%d〕" % int(m.group(1)), text or "")


def extract_pages(raw_text):
    """返回 [(page:int|None, text)]；text 不含页标记本身。"""
    raw = raw_text or ""
    matches = list(PAGE_ANY_RE.finditer(raw))
    if not matches:
        return [(None, raw)]
    out = []
    pre = raw[: matches[0].start()]
    if pre.strip():
        out.append((None, pre))
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(raw)
        if match.group("book"):
            page = int(match.group("book"))
        else:
            page = int(match.group("pdf"))
        out.append((page, raw[match.end() : end]))
    return out


def page_span_totals(segments):
    pages = {page for page, text in segments if page is not None and text.strip()}
    return len(pages)


def _headings(text):
    """[(char_start, level, title)]，跳过 code fence 里的 #。"""
    out = []
    offset = 0
    in_fence = False
    fence = None
    for line in text.splitlines(keepends=True):
        match = _FENCE_RE.match(line.strip())
        if match:
            if not in_fence:
                in_fence, fence = True, match.group(1)
            elif line.strip().startswith(fence or "```"):
                in_fence, fence = False, None
        elif not in_fence:
            heading = _HEADING_RE.match(line.rstrip("\n"))
            if heading:
                out.append(
                    (offset, len(heading.group(1)), heading.group(2).strip())
                )
        offset += len(line)
    return out


def _heading_before(headings, offset, max_distance=None):
    # headings 按 pos 升序；二分查找避免每个 chunk 线性扫一遍标题表。
    index = bisect.bisect_right(headings, offset, key=lambda item: item[0]) - 1
    if index < 0:
        return None
    pos, level, title = headings[index]
    if max_distance is not None and offset - pos > max_distance:
        return None
    return title


def _find_break(text, low, high, hard_end):
    """在 [low, high) 里找段落/句子边界，返回切点（不含）。"""
    window = text[low:high]
    if not window:
        return high
    # 优先空行
    cut = window.rfind("\n\n")
    if cut >= 0:
        return low + cut + 2
    # 其次换行
    cut = window.rfind("\n")
    if cut >= 0:
        return low + cut + 1
    # 中文句号 / 英文句点 + 空格
    for token in ("。", "！", "？", "；", ". ", "? ", "! "):
        cut = window.rfind(token)
        if cut >= 0:
            return low + cut + len(token)
    # 退到空白
    for probe in range(high - 1, low, -1):
        if text[probe].isspace():
            return probe + 1
    return hard_end


def split_spans(text, max_len, min_len, overlap):
    """把一段文本按长度切分，尽量落在段落边界，返回 [(start, end)]。"""
    spans = []
    size = len(text)
    start = 0
    while start < size:
        hard_end = min(start + max_len, size)
        end = hard_end
        if hard_end < size:
            low = min(start + min_len, hard_end)
            end = _find_break(text, low, hard_end, hard_end)
            if end <= low:
                end = hard_end
        # 去掉尾部空白（保留偏移精确性）
        trimmed = end
        while trimmed > start and text[trimmed - 1] in " \t\r\n":
            trimmed -= 1
        if trimmed > start:
            spans.append((start, trimmed))
        if end >= size:
            break
        next_start = max(end - overlap, start + 1)
        # 避免重叠部分把一个 chunk 推成纯空白
        start = next_start
    return spans


def _chunk(text, start, end, page, heading):
    piece = text[start:end]
    trimmed = piece.strip()
    if not trimmed:
        return None
    lead = piece.index(trimmed[0]) if trimmed else 0
    real_start = start + lead
    real_end = real_start + len(trimmed.rstrip())
    return {
        "page": page,
        "heading": heading,
        "char_start": real_start,
        "char_end": real_end,
        "text": text[real_start:real_end],
    }


def build_source_chunks(raw_text):
    """资料 → {chunks, pages, chars}。"""
    segments = extract_pages(raw_text)
    canonical_parts = []
    bounds = []  # (canonical_start, canonical_end, page)
    cursor = 0
    for page, text in segments:
        if canonical_parts:
            cursor += 1  # 段间用 \n 连接
        bounds.append((cursor, cursor + len(text), page))
        canonical_parts.append(text)
        cursor += len(text)
    canonical = "\n".join(canonical_parts)
    headings = _headings(canonical)

    chunks = []
    for seg_start, seg_end, page in bounds:
        seg_text = canonical[seg_start:seg_end]
        if not seg_text.strip():
            continue
        spans = (
            [(0, len(seg_text))]
            if len(seg_text) <= BOOK_PAGE_LIMIT
            else split_spans(seg_text, BOOK_CHUNK_MAX, BOOK_CHUNK_MIN, BOOK_OVERLAP)
        )
        for local_start, local_end in spans:
            start = seg_start + local_start
            end = seg_start + local_end
            heading = _heading_before(headings, start)
            item = _chunk(canonical, start, end, page, heading)
            if item is not None:
                chunks.append(item)
    return {
        "chunks": chunks,
        "pages": page_span_totals(segments),
        "chars": len(canonical),
        "text": canonical,
    }


def markdown_sections(body):
    """按标题切节：[{heading, heading_path, text, char_start, char_end}]。"""
    body = body or ""
    lines = body.splitlines(keepends=True)
    offsets = []
    cursor = 0
    for line in lines:
        offsets.append(cursor)
        cursor += len(line)

    sections = []
    stack = []  # [(level, title)]
    current = {
        "heading": None,
        "heading_path": None,
        "char_start": 0,
        "lines": [],
    }
    in_fence = False
    fence = None
    for index, line in enumerate(lines):
        stripped = line.strip()
        match = _FENCE_RE.match(stripped)
        if match:
            if not in_fence:
                in_fence, fence = True, match.group(1)
            elif stripped.startswith(fence or "```"):
                in_fence, fence = False, None
        heading = None if in_fence else _HEADING_RE.match(line.rstrip("\n"))
        if heading:
            if current["lines"]:
                text = "".join(current["lines"])
                current["text"] = text
                current["char_end"] = current["char_start"] + len(text)
                current.pop("lines", None)
                sections.append(current)
            level = len(heading.group(1))
            title = heading.group(2).strip()
            while stack and stack[-1][0] >= level:
                stack.pop()
            stack.append((level, title))
            current = {
                "heading": title,
                "heading_path": " > ".join(t for _, t in stack),
                "char_start": offsets[index],
                "lines": [line],
            }
            continue
        if current["lines"] or line.strip():
            if not current["lines"]:
                current["char_start"] = offsets[index]
            current["lines"].append(line)
    if "lines" in current:
        text = "".join(current["lines"])
        current["text"] = text
        current["char_end"] = current["char_start"] + len(text)
        current.pop("lines", None)
        sections.append(current)
    return sections


def build_note_chunks(body):
    """笔记正文 → {chunks, chars}；page 恒为 NULL，heading 为标题路径。"""
    body = body or ""
    chunks = []
    for section in markdown_sections(body):
        text = section["text"]
        base = section["char_start"]
        if not text.strip():
            continue
        spans = (
            [(0, len(text))]
            if len(text) <= NOTE_SECTION_LIMIT
            else split_spans(text, NOTE_SECTION_LIMIT, NOTE_CHUNK_MIN, NOTE_OVERLAP)
        )
        for local_start, local_end in spans:
            item = _chunk(
                text,
                local_start,
                local_end,
                None,
                section["heading_path"],
            )
            if item is not None:
                item["char_start"] += base
                item["char_end"] += base
                chunks.append(item)
    return {"chunks": chunks, "chars": len(body), "text": body}


def outline_nodes(text):
    """标题大纲：[{level, title, char_start}]。"""
    return [
        {"level": level, "title": title, "char_start": pos}
        for pos, level, title in _headings(text or "")
    ]
