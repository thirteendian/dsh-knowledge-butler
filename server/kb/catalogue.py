"""catalogue：资料总目录与锚点索引。

职责（plan §3.3）：

- ``rebuild(collection)`` 生成 ``catalogue/00_INDEX.md``、``sources.json``、
  ``anchors.jsonl``、``page_map.csv`` 四个文件；
- ``read(collection, name)`` 按文件名读回这四个文件；
- ``anchors(collection, doc_id, q)`` 供 ``/anchors`` 与 ``/docs/{id}/pdfinfo`` 查询。

锚点优先取 ``doc.meta_json['anchors']``，缺失时回退到资料 markdown 正文里的
``🎼`` 行。资料可以没有 PDF（纯 markdown 书摘），此时仍会出现在书目里。

模块保持纯函数：不启动线程/进程，不缓存全局状态；所有写入都是单一原子的
``util.atomic_write_text``。
"""

import csv
import io
import json
import os
import re
from collections import Counter

from . import pdflink, util
from .errors import bad_request, internal, not_found, path_escape

CATALOGUE_DIRNAME = "catalogue"
INDEX_NAME = "00_INDEX.md"
SOURCES_NAME = "sources.json"
ANCHORS_NAME = "anchors.jsonl"
PAGE_MAP_NAME = "page_map.csv"

FILE_NAMES = (INDEX_NAME, SOURCES_NAME, ANCHORS_NAME, PAGE_MAP_NAME)

# ``书 p.13 / PDF p.13`` / ``书 p.?? / PDF p.31`` / ``书p.9/PDFp.3``。
# 只认「书 p.N」起头，避免把「书页」「书名」这类普通词误当页码。
_PAGE_SPEC_RE = re.compile(
    r"书\s*p?\.?\s*(?P<book>\d+|\?\?|—|-)\s*"
    r"(?:[/／]\s*PDF\s*p?\.?\s*(?P<pdf>\d+|\?\?|—|-))?",
    re.IGNORECASE,
)
_BOLD_RE = re.compile(r"\*\*(.+?)\*\*")
_FIELD_SPLIT_RE = re.compile(r"[｜|]")
_KIND_SPLIT_RE = re.compile(r"^(\S+)\s+(.+)$")
# 目录行的点线引导符：``The medieval gamut ...... 4``。这种行没有书页，
# 只有 PDF 页（目录页本身），把它当谱例锚点会让引用跳到目录而不是谱例。
_TOC_LEADER_RE = re.compile(r"\.{3,}\s*\d+\s*$")

_ANCHOR_KEYS = (
    "doc_id",
    "slug",
    "kind",
    "label",
    "title",
    "book_page",
    "pdf_page",
)

_QA_KEYS = ("score", "overall", "total", "qa_score", "value")
_QA_MISSING = ("—", "")

_BODY_META_KEYS = (
    "extracted",
    "markdown",
    "md",
    "book_md",
    "text_path",
    "body_path",
    "source_md",
)

_CONTENT_TYPES = {
    ".md": "text/markdown",
    ".markdown": "text/markdown",
    ".json": "application/json",
    ".jsonl": "application/json",
    ".csv": "text/csv",
    ".txt": "text/plain",
}


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------


def _field(row, name, default=None):
    if row is None:
        return default
    if isinstance(row, dict):
        value = row.get(name)
        return default if value is None else value
    try:
        value = row[name]
    except (KeyError, IndexError, TypeError):
        value = getattr(row, name, default)
    return default if value is None else value


def _clean_text(value):
    """去掉 markdown 强调/引用标记，压平空白；不改变正文用词。"""
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    text = text.lstrip("> ").strip()
    text = text.replace("**", "")
    text = re.sub(r"\s+", " ", text).strip()
    return text


def _page_num(value):
    """把 13 / "p.13" / "??" / {"page":13} 规整成正整数或 None。"""
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, dict):
        for key in ("page", "value", "number", "p"):
            if key in value:
                page = _page_num(value.get(key))
                if page is not None:
                    return page
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, float):
        return int(value) if value > 0 else None
    text = str(value).strip()
    if not text or text in ("??", "?", "—", "-", "–", "未知"):
        return None
    match = re.search(r"\d+", text)
    if not match:
        return None
    number = int(match.group(0))
    return number if number > 0 else None


def _count(value):
    if value is None or isinstance(value, bool):
        return 0
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


def _split_kind(label):
    """从 ``谱例 Ex. 10`` 拆出 kind=谱例、label=Ex. 10。

    首个 token 是数字（如 ``p12-i1``）时不拆，整体作为 label。
    """
    label = _clean_text(label)
    if not label:
        return "", ""
    match = _KIND_SPLIT_RE.match(label)
    if not match:
        return "", label
    kind = match.group(1)
    if not kind or kind[0].isdigit():
        return "", label
    kind = kind.rstrip(".").strip()
    rest = _clean_text(match.group(2))
    if not kind or not rest:
        return "", label
    return kind, rest


def _first_string(item, keys):
    if not isinstance(item, dict):
        return ""
    for key in keys:
        value = item.get(key)
        if isinstance(value, (dict, list, tuple)):
            continue
        text = _clean_text(value)
        if text:
            return text
    return ""


def _item_pages(item, keys):
    """从一个 dict 的一组别名里取 (book_page, pdf_page)。"""
    if not isinstance(item, dict):
        return None, None
    for key in keys:
        if key not in item:
            continue
        value = item.get(key)
        if isinstance(value, str) and _PAGE_SPEC_RE.search(value):
            match = _PAGE_SPEC_RE.search(value)
            if match:
                return _page_num(match.group("book")), _page_num(match.group("pdf"))
        page = _page_num(value)
        if page is not None:
            return page, None
    return None, None


def _normalize_anchor_item(item):
    """把 meta 里的一条锚点（dict 或字符串）规整成内部结构。"""
    if isinstance(item, str):
        return _parse_anchor_text(item)
    if not isinstance(item, dict):
        return None

    label = _first_string(item, ("label", "name", "id", "example", "number", "示例"))
    title = _first_string(
        item, ("title", "caption", "description", "note", "说明", "标题")
    )
    kind = _first_string(item, ("kind", "type", "类别", "类型"))

    book_page, spec_pdf = _item_pages(
        item, ("book_page", "book_p", "book", "bookpage", "书页")
    )
    pdf_page, _ = _item_pages(
        item, ("pdf_page", "pdf_p", "pdf", "pdfpage", "page", "page_number")
    )
    if pdf_page is None:
        pdf_page = spec_pdf

    # 某些 meta 把整段页码写在同一个字段里（如 page="书 p.13 / PDF p.13"）。
    if book_page is None and pdf_page is None:
        for key in ("page", "pages", "location", "ref", "页码"):
            value = item.get(key)
            if isinstance(value, str):
                match = _PAGE_SPEC_RE.search(value)
                if match:
                    book_page = _page_num(match.group("book"))
                    pdf_page = _page_num(match.group("pdf"))
                    break

    if not kind and label:
        kind, label = _split_kind(label)
    label = _clean_text(label)
    title = _clean_text(title)

    if book_page is None and pdf_page is None:
        return None
    if not label and not title and pdf_page is None:
        return None
    return {
        "kind": kind,
        "label": label,
        "title": title,
        "book_page": book_page,
        "pdf_page": pdf_page,
    }


def _parse_anchor_text(line):
    """解析一行 ``🎼`` 锚点，例如：

    ``> 🎼 **谱例 Ex. 10**｜practice in 4 3 ...｜**书 p.13 / PDF p.13**｜谱面未转写``

    ``书 p.?? / PDF p.31`` 会得到 book_page=None、pdf_page=31；两页都未知
    的行直接跳过（不制造空锚点）。
    """
    if not isinstance(line, str):
        return None
    text = line.strip()
    if not text:
        return None
    match = _PAGE_SPEC_RE.search(text)
    if not match:
        return None
    book_page = _page_num(match.group("book"))
    pdf_page = _page_num(match.group("pdf"))
    if book_page is None and pdf_page is None:
        return None

    rest = text.split("🎼", 1)[1] if "🎼" in text else text

    label = ""
    for bold in _BOLD_RE.finditer(rest):
        candidate = _clean_text(bold.group(1))
        if candidate and not _PAGE_SPEC_RE.search(candidate):
            label = candidate
            break

    parts = _FIELD_SPLIT_RE.split(rest)
    if not label and parts:
        first = _clean_text(parts[0])
        if first and not _PAGE_SPEC_RE.search(first):
            label = first

    title = ""
    for part in parts[1:]:
        candidate = _clean_text(part)
        if not candidate or _PAGE_SPEC_RE.search(candidate):
            continue
        if candidate.startswith("谱面未转写") or candidate.startswith("谱面未做"):
            continue
        title = candidate
        break

    # 目录行：没有书页，标题以「...... 4」结尾。它不是谱例锚点，跳过。
    if book_page is None and title and _TOC_LEADER_RE.search(title):
        return None

    kind, label = _split_kind(label)
    if not label and not title:
        # 只有页码也可以保留：它仍能定位 PDF。
        label = ""
    return {
        "kind": kind,
        "label": label,
        "title": title,
        "book_page": book_page,
        "pdf_page": pdf_page,
    }


# ---------------------------------------------------------------------------
# 文档 / 锚点读取
# ---------------------------------------------------------------------------


def _source_docs(collection):
    if collection is None:
        raise bad_request("缺少 collection")
    try:
        docs = collection.db.list_docs(kind="source")
    except Exception as exc:  # noqa: BLE001 - 统一转成契约错误
        raise internal("读取资料列表失败", {"error": str(exc)})
    return sorted(
        docs,
        key=lambda doc: (
            str(_field(doc, "slug", "") or ""),
            str(_field(doc, "doc_id", "") or ""),
        ),
    )


def _doc_meta(doc):
    return pdflink.doc_meta(doc)


def _meta_anchor_items(raw):
    if raw is None:
        return []
    if isinstance(raw, str):
        text = raw.strip()
        if text.startswith(("[", "{")):
            try:
                value = json.loads(text)
            except ValueError:
                pass
            else:
                return _meta_anchor_items(value)
        items = [line for line in raw.splitlines() if line.strip()]
        return items
    if isinstance(raw, dict):
        for key in ("anchors", "items", "list"):
            value = raw.get(key)
            if isinstance(value, (list, tuple)):
                return list(value)
        return [raw]
    if isinstance(raw, (list, tuple)):
        return list(raw)
    return []


def _meta_anchors(meta):
    rows = []
    for item in _meta_anchor_items(meta.get("anchors")):
        row = _normalize_anchor_item(item)
        if row is not None:
            rows.append(row)
    return rows


def _body_candidates(collection, doc, meta):
    values = []
    for key in _BODY_META_KEYS:
        value = meta.get(key)
        if isinstance(value, str) and value.strip():
            values.append(value.strip())
    rel_path = _field(doc, "rel_path", "")
    rel_path = str(rel_path or "")
    if rel_path.lower().endswith((".md", ".markdown", ".txt")):
        values.append(rel_path)
    slug = str(_field(doc, "slug", "") or "")
    if slug:
        for folder in ("sources", "extracted", "notes"):
            values.append("%s/%s.md" % (folder, slug))
            values.append("%s/%s.txt" % (folder, slug))
    seen = set()
    for value in values:
        try:
            path = util.safe_join(collection.path, value)
        except Exception:  # noqa: BLE001 - 单个候选非法就跳过
            continue
        if path in seen:
            continue
        seen.add(path)
        if os.path.isfile(path):
            yield path


def _file_anchors(path):
    rows = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if "🎼" not in line:
                    continue
                row = _parse_anchor_text(line)
                if row is not None:
                    rows.append(row)
    except OSError:
        return []
    return rows


def _record(doc, row):
    return {
        "doc_id": str(_field(doc, "doc_id", "") or ""),
        "slug": str(_field(doc, "slug", "") or ""),
        "kind": row.get("kind") or "",
        "label": row.get("label") or "",
        "title": row.get("title") or "",
        "book_page": row.get("book_page"),
        "pdf_page": row.get("pdf_page"),
    }


def _doc_anchors(collection, doc):
    meta = _doc_meta(doc)
    rows = _meta_anchors(meta)
    if not rows:
        for path in _body_candidates(collection, doc, meta):
            rows = _file_anchors(path)
            if rows:
                break
    return [_record(doc, row) for row in rows]


def _collect_anchors(collection, docs=None):
    docs = docs if docs is not None else _source_docs(collection)
    anchors = []
    for doc in docs:
        anchors.extend(_doc_anchors(collection, doc))
    return anchors


def _pdf_info(collection, doc):
    try:
        return pdflink.doc_pdf_info(collection, doc)
    except Exception:  # noqa: BLE001 - 没有关联 PDF / 单条坏 meta 都不应让索引失败
        return None


def _doc_qa(meta):
    qa = meta.get("qa")
    if qa is None:
        qa = meta.get("qa_score")
    return qa


# ---------------------------------------------------------------------------
# 生成四个文件
# ---------------------------------------------------------------------------


def _qa_short(qa):
    if isinstance(qa, dict):
        for key in _QA_KEYS:
            if key in qa:
                return _qa_short(qa.get(key))
        return "—"
    if isinstance(qa, bool) or qa is None:
        return "—"
    if isinstance(qa, (int, float)):
        text = "%.2f" % float(qa)
        return text.rstrip("0").rstrip(".")
    text = _clean_text(qa)
    return text[:40] if text else "—"


def _md_cell(value):
    text = _clean_text(value)
    if not text:
        return "—"
    return text.replace("|", "\\|")


def _kind_summary(anchor_rows):
    counter = Counter()
    for item in anchor_rows:
        kind = _clean_text(item.get("kind")) or "未分类"
        counter[kind] += 1
    ordered = sorted(counter.items(), key=lambda pair: (-pair[1], pair[0]))
    return " / ".join("%s %d" % (name, count) for name, count in ordered)


def _render_index(collection, sources, anchor_map, page_count, generated_at):
    name = _clean_text(_field(collection, "name", "")) or "资料合集"
    anchor_total = sum(len(rows) for rows in anchor_map.values())
    lines = [
        "# %s · 资料总索引" % name,
        "",
        "> 自动生成于 `%s`，共 **%d** 本资料、**%d** 个锚点、**%d** 条页映射。"
        "请勿手改；重建请调用 `catalogue.rebuild`。" % (
            generated_at,
            len(sources),
            anchor_total,
            page_count,
        ),
        "",
        "## 书目",
        "",
        "| # | slug | 题名 | 页数 | 锚点 | QA | PDF |",
        "| ---: | --- | --- | ---: | ---: | --- | --- |",
    ]
    for index, source in enumerate(sources, 1):
        doc_id = source.get("doc_id")
        rows = anchor_map.get(doc_id, [])
        info = source.get("_pdf") or {}
        pdf_cell = "—"
        if info.get("rel_path"):
            pdf_cell = "`%s`" % _md_cell(info.get("rel_path"))
        lines.append(
            "| %d | %s | %s | %d | %d | %s | %s |"
            % (
                index,
                _md_cell(source.get("slug")),
                _md_cell(source.get("title")),
                _count(source.get("pages")),
                len(rows),
                _qa_short(source.get("qa")),
                pdf_cell,
            )
        )
    if not sources:
        lines.append("| — | — | 暂无资料 | 0 | 0 | — | — |")

    lines.extend(
        [
            "",
            "## 锚点索引",
            "",
            "| slug | 锚点数 | 类型分布 | 可回查 PDF |",
            "| --- | ---: | --- | ---: |",
        ]
    )
    for source in sources:
        doc_id = source.get("doc_id")
        rows = anchor_map.get(doc_id, [])
        locatable = sum(1 for item in rows if item.get("pdf_page") is not None)
        lines.append(
            "| %s | %d | %s | %d |"
            % (
                _md_cell(source.get("slug")),
                len(rows),
                _kind_summary(rows),
                locatable,
            )
        )
    if not sources:
        lines.append("| — | 0 | — | 0 |")

    # 合集级的数据边界说明（例如原始 page_map 的已知冲突/缺页），由
    # collection.json 的 catalogue_notes 提供；没有就不渲染这一段。
    meta = getattr(collection, "meta", None)
    notes = []
    if isinstance(meta, dict) and isinstance(meta.get("catalogue_notes"), list):
        notes = [
            _clean_text(item)
            for item in meta["catalogue_notes"]
            if _clean_text(item)
        ]
    if notes:
        lines.extend(["", "## 数据边界", ""])
        lines.extend("- %s" % note for note in notes)

    lines.extend(
        [
            "",
            "## 文件",
            "",
            "- `%s` — 本索引" % INDEX_NAME,
            "- `%s` — 全部锚点，每行一个 JSON 对象（%d 行）"
            % (ANCHORS_NAME, anchor_total),
            "- `%s` — 书目、页数、字符数、锚点数、QA、状态与 sha256（%d 条）"
            % (SOURCES_NAME, len(sources)),
            "- `%s` — PDF 页到书页的映射，表头 "
            "`slug,pdf_page,book_page,offset`（%d 行）"
            % (PAGE_MAP_NAME, page_count),
            "",
            "## 说明",
            "",
            "- 锚点优先取 `doc.meta_json.anchors`，缺失时回退到资料 markdown 的 "
            "`🎼` 行。",
            "- `%s` 的空单元格表示该书的页码偏移无法唯一确定（分段/跨页非线性），"
            "不是数据缺失。" % PAGE_MAP_NAME,
            "- 没有关联 PDF 的 markdown 资料也会出现在书目中。",
            "",
        ]
    )
    return "\n".join(lines)


def _sources_rows(collection, docs, anchor_map):
    rows = []
    for doc in docs:
        meta = _doc_meta(doc)
        info = _pdf_info(collection, doc)
        doc_pages = _count(_field(doc, "pages", 0))
        pages = _count((info or {}).get("pages")) or doc_pages
        qa = _doc_qa(meta)
        row = {
            "doc_id": str(_field(doc, "doc_id", "") or ""),
            "slug": str(_field(doc, "slug", "") or ""),
            "title": _clean_text(_field(doc, "title", ""))
            or str(_field(doc, "slug", "") or ""),
            "pages": pages,
            "chars": _count(_field(doc, "chars", 0)),
            "anchors": len(anchor_map.get(str(_field(doc, "doc_id", "") or ""), [])),
            "qa": qa,
            "sha256": str(_field(doc, "sha256", "") or ""),
            "status": str(_field(doc, "status", "") or ""),
        }
        if info is not None and info.get("exists"):
            row["_pdf"] = info
        rows.append(row)
    return rows


def _page_map_rows(collection, docs):
    rows = []
    for doc in docs:
        info = _pdf_info(collection, doc)
        if info is None or not info.get("exists"):
            continue
        pages = _count(info.get("pages"))
        if pages <= 0:
            continue
        slug = str(_field(doc, "slug", "") or "")
        offset = info.get("page_offset") or pdflink.normalize_page_offset(None)
        kind = offset.get("kind") or "unknown"
        delta = int(offset.get("delta") or 0)
        spread = bool(info.get("spread") or offset.get("spread"))
        book_pages = info.get("book_pages")
        spread_identity = False
        if spread and isinstance(book_pages, (list, tuple)) and len(book_pages) == 2:
            span = abs(int(book_pages[1]) - int(book_pages[0])) + 1
            spread_identity = span <= pages * 1.2
        for pdf_page in range(1, pages + 1):
            book_page = ""
            cell_offset = ""
            if spread:
                if spread_identity:
                    book_page = pdf_page
                    cell_offset = 0
            elif kind == "same":
                book_page = pdf_page
                cell_offset = 0
            elif kind == "offset":
                book_page = pdf_page + delta
                cell_offset = delta
            rows.append((slug, pdf_page, book_page, cell_offset))
    return rows


def _render_sources(sources):
    clean = []
    for row in sources:
        item = dict(row)
        item.pop("_pdf", None)
        clean.append(item)
    return json.dumps(clean, ensure_ascii=False, indent=2) + "\n"


def _render_anchors(anchors):
    return "".join(util.json_dumps(item) + "\n" for item in anchors)


def _render_page_map(rows):
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(["slug", "pdf_page", "book_page", "offset"])
    for row in rows:
        writer.writerow(list(row))
    return buffer.getvalue()


def rebuild(collection):
    """重建 catalogue 四个文件，返回文件相对路径与计数。"""
    if collection is None:
        raise bad_request("缺少 collection")
    catalogue_dir = util.ensure_dir(
        os.path.join(collection.path, CATALOGUE_DIRNAME), 0o700
    )
    docs = _source_docs(collection)
    anchor_map = {
        str(_field(doc, "doc_id", "") or ""): _doc_anchors(collection, doc)
        for doc in docs
    }
    all_anchors = []
    for doc in docs:
        all_anchors.extend(anchor_map.get(str(_field(doc, "doc_id", "") or ""), []))

    sources = _sources_rows(collection, docs, anchor_map)
    page_rows = _page_map_rows(collection, docs)
    generated_at = util.now_iso()

    files = {
        "index_md": "%s/%s" % (CATALOGUE_DIRNAME, INDEX_NAME),
        "sources": "%s/%s" % (CATALOGUE_DIRNAME, SOURCES_NAME),
        "anchors": "%s/%s" % (CATALOGUE_DIRNAME, ANCHORS_NAME),
        "page_map": "%s/%s" % (CATALOGUE_DIRNAME, PAGE_MAP_NAME),
    }
    counts = {
        "sources": len(sources),
        "anchors": len(all_anchors),
        "pages": len(page_rows),
    }

    # 先写数据文件，最后写索引：索引里包含计数，失败时不会留下自相矛盾的索引。
    util.atomic_write_text(
        os.path.join(catalogue_dir, SOURCES_NAME),
        _render_sources(sources),
        mode=0o600,
        backup=False,
    )
    util.atomic_write_text(
        os.path.join(catalogue_dir, ANCHORS_NAME),
        _render_anchors(all_anchors),
        mode=0o600,
        backup=False,
    )
    util.atomic_write_text(
        os.path.join(catalogue_dir, PAGE_MAP_NAME),
        _render_page_map(page_rows),
        mode=0o600,
        backup=False,
    )
    util.atomic_write_text(
        os.path.join(catalogue_dir, INDEX_NAME),
        _render_index(collection, sources, anchor_map, len(page_rows), generated_at),
        mode=0o600,
        backup=False,
    )

    result = {"files": files, "counts": counts}
    result.update(files)
    return result


# ---------------------------------------------------------------------------
# 读取 / 查询
# ---------------------------------------------------------------------------


def _content_type(name):
    return _CONTENT_TYPES.get(os.path.splitext(name)[1].lower(), "application/octet-stream")


def read(collection, name=None):
    """读取 catalogue 目录里的一个文件，返回 ``(bytes, content_type)``。"""
    if collection is None:
        raise bad_request("缺少 collection")
    file_name = str(name or INDEX_NAME).strip().replace("\\", "/")
    prefix = CATALOGUE_DIRNAME + "/"
    if file_name.startswith(prefix):
        # 允许直接使用 rebuild 返回的 ``catalogue/00_INDEX.md``。
        file_name = file_name[len(prefix):]
    if (
        not file_name
        or file_name.startswith(".")
        or file_name != os.path.basename(file_name)
        or "/" in file_name
    ):
        raise path_escape("非法的 catalogue 文件名", {"name": name})
    if file_name not in FILE_NAMES:
        raise not_found("未知的 catalogue 文件", {"file": file_name})
    directory = os.path.join(collection.path, CATALOGUE_DIRNAME)
    path = util.safe_join(directory, file_name)
    if not os.path.isfile(path):
        raise not_found(
            "catalogue 文件不存在，请先重建", {"file": file_name}
        )
    try:
        with open(path, "rb") as fh:
            return fh.read(), _content_type(file_name)
    except OSError as exc:
        raise internal("读取 catalogue 文件失败", {"file": file_name, "error": str(exc)})


def _load_cached_anchors(collection):
    path = os.path.join(collection.path, CATALOGUE_DIRNAME, ANCHORS_NAME)
    if not os.path.isfile(path):
        return None
    rows = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                line = line.strip()
                if not line:
                    continue
                try:
                    item = json.loads(line)
                except ValueError:
                    continue
                if isinstance(item, dict):
                    rows.append({key: item.get(key) for key in _ANCHOR_KEYS})
    except OSError:
        return None
    return rows


def invalidate_anchors(collection):
    """资料上传/删除/OCR 写回后让 anchors 缓存失效（下次查询按当前 docs 重算）。

    不在这里整本重建：anchors.jsonl 只是缓存，重建应由 POST /catalogue 显式触发；
    删除缓存足以保证「上传后 anchors 立即可见」。
    """
    if collection is None:
        return False
    path = os.path.join(collection.path, CATALOGUE_DIRNAME, ANCHORS_NAME)
    try:
        os.unlink(path)
        return True
    except FileNotFoundError:
        return False
    except OSError:
        return False


def _matches(anchor, query):
    parts = [
        anchor.get("kind"),
        anchor.get("label"),
        anchor.get("title"),
        anchor.get("slug"),
        anchor.get("book_page"),
        anchor.get("pdf_page"),
    ]
    # 允许「PDF 31」「书 13」这类带字段名的查询命中页码。
    for field, prefix in (("book_page", "书"), ("pdf_page", "PDF")):
        page = anchor.get(field)
        if page is not None:
            parts.extend((prefix, str(page), "p.%s" % page))
    haystack = " ".join(str(part) for part in parts if part is not None).casefold()
    needle = query.casefold()
    if needle in haystack:
        return True
    # 多词查询按 AND 兜底，允许 word1 与 word2 分别命中不同字段。
    tokens = [token for token in needle.split() if token]
    return bool(tokens) and all(token in haystack for token in tokens)


def anchors(collection, doc_id=None, q=None):
    """返回锚点列表；``doc_id`` / ``q`` 为空时返回全部。"""
    if collection is None:
        raise bad_request("缺少 collection")
    doc_filter = str(doc_id).strip() if doc_id not in (None, "") else None
    query = str(q).strip() if q not in (None, "") else None

    rows = _load_cached_anchors(collection)
    if rows is None:
        rows = _collect_anchors(collection)
    else:
        rows = [{key: item.get(key) for key in _ANCHOR_KEYS} for item in rows]

    result = []
    for item in rows:
        if doc_filter is not None and str(item.get("doc_id")) != doc_filter:
            continue
        if query is not None and not _matches(item, query):
            continue
        result.append({key: item.get(key) for key in _ANCHOR_KEYS})
    return result
