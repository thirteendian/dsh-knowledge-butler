"""P7 六项 QA（对 assemble 产出的 Markdown 做独立复核）。

六项与 SOP 对齐：
1. 页数守恒：页标总数 == PDF 页数
2. 页码单调：书页严格递增；跳变必须来自页码分段的起点
3. 引用解析率：正文 ``Ex./Example/谱例 N`` 能被锚点 id 解析（>=95%）
4. 锚点密度：锚点数与正文提及数的偏差 <=30%
5. 噪声残留：分隔线/裸数字/字距噪声 ≤9 行
6. 异常字符率：白名单外字符 <0.5%

``run_qa`` 只读输入，返回 JSON 可序列化报告，不写文件（Run.qa 负责落盘）。
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

PAGE_MARKER_RE = re.compile(r"〔p\.(\d+)〕")
PAGE_UNKNOWN_RE = re.compile(r"〔p\.\?\?/pdf\.(\d+)〕")
PAGE_ANY_RE = re.compile(r"〔p\.(\d+)〕|〔p\.\?\?/pdf\.(\d+)〕")
ANCHOR_LINE_PREFIX = "> 🎼"
APPENDIX_TITLE = "## 附录：谱例页码索引"

# 引用号只接受紧贴的 ``2.31`` / ``2-31``；不要跨空格或换行合并。
# 真实书里 ``Figure 2. 31`` 常是「图 2 + 段号 31」或「Figure 29…57」的
# 目录式省略，旧正则会把它们拼成 fig-2.31 / fig-29.57，制造假未解析。
REF_RE = re.compile(
    r"(?i:(?:see |cf\. |见)?[ \t]*(?:ex\.|exs?\.|examples?|example|figures?|figure|谱例)[ \t]*)"
    r"(\d{1,3}|[IVXLC]+)(?:([.\-–])(\d{1,3}))?"
    r"(?:\(?([a-zA-Z])\)?)?(?![A-Za-z])"
)

ALLOWED_RE = re.compile(
    r"[A-Za-zÀ-ÿ0-9\s'’\"“”«»\-.,;:!?()\[\]/&·—–…〔〕🎼｜*#|+_=@`<>]|"
    r"[\u4e00-\u9fff]|[\u3000-\u303f]|[\uff00-\uffef]|"
    r"[\u2000-\u206f]|[\u2190-\u21ff]|[\u2460-\u24ff]|[\u2032-\u2033]"
)

_ABBREV_RE = re.compile(
    r"\b(?:n\.d\.|n\.p\.|i\.e\.|e\.g\.|op\.|cf\.|ed\.|vol\.|pp?\.|fol\.|ms\.|loc\.)")

_ROMAN = {
    "I": 1, "II": 2, "III": 3, "IV": 4, "V": 5, "VI": 6, "VII": 7,
    "VIII": 8, "IX": 9, "X": 10, "XI": 11, "XII": 12, "XIII": 13,
    "XIV": 14, "XV": 15, "XVI": 16, "XVII": 17, "XVIII": 18,
    "XIX": 19, "XX": 20, "XXI": 21, "XXII": 22, "XXIII": 23,
    "XXIV": 24, "XXV": 25, "XXVI": 26, "XXVII": 27, "XXVIII": 28,
    "XXIX": 29, "XXX": 30, "XXXI": 31, "XXXII": 32,
}


def split_frontmatter(md: str) -> Tuple[List[str], str]:
    """返回 (frontmatter 行, 正文)。没有 frontmatter 时第一项为空。"""
    lines = (md or "").splitlines()
    if lines and lines[0].strip() == "---":
        for i in range(1, len(lines)):
            if lines[i].strip() == "---":
                return lines[1:i], "\n".join(lines[i + 1:])
    return [], "\n".join(lines)


def split_appendix(body: str) -> Tuple[str, str]:
    idx = body.find(APPENDIX_TITLE)
    if idx < 0:
        return body, ""
    return body[:idx], body[idx:]


def _canon(ident: str) -> Optional[Tuple[str, Tuple[str, ...]]]:
    m = re.match(r"^(ex|fig|no)-(.+?)([a-zA-Z])?$", ident)
    if not m:
        return None
    parts = tuple(x for x in re.split(r"[.\-–]", m.group(2)) if x)
    return (m.group(1), parts)


def _ref_entries(text: str) -> List[Tuple[str, str]]:
    out: List[Tuple[str, str]] = []
    for m in REF_RE.finditer(text):
        head = m.group(0).lower()
        raw_num = m.group(1)
        if m.group(3):
            sep = "." if m.group(2) in ".–" else "-"
            num = raw_num + sep + m.group(3)
        else:
            num = raw_num
            if raw_num.isupper() and raw_num in _ROMAN and not re.match(r"^\d", raw_num):
                num = str(_ROMAN[raw_num])
        letter = (m.group(4) or "").strip("()").lower()
        kind = "fig" if "fig" in head else ("no" if "no." in head else "ex")
        out.append((m.group(0).strip(), f"{kind}-{num}{letter}"))
    return out


def _resolve_refs(refs: List[Tuple[str, str]], anchors: List[Dict[str, Any]]) -> Tuple[int, List[str]]:
    if not refs:
        return 0, []
    ids = {str(a.get("id")) for a in anchors if a.get("id")}
    cmap: Dict[Tuple[str, Tuple[str, ...]], set] = {}
    for ident in ids:
        c = _canon(ident)
        if c:
            cmap.setdefault(c, set()).add(ident)
    # 有些书的锚点 id 是页/序号，只有 display 里带编号
    display_map: Dict[Tuple[str, Tuple[str, ...]], set] = {}
    for a in anchors:
        disp = str(a.get("display") or "")
        dm = re.match(r"^(Ex\.|谱例|Fig\.|No\.)\s*(\d+(?:[.\-]\d+)?[a-zA-Z]?)$", disp)
        if dm:
            kind = {"Ex.": "ex", "谱例": "ex", "Fig.": "fig", "No.": "no"}[dm.group(1)]
            c = _canon(f"{kind}-{dm.group(2)}")
            if c:
                display_map.setdefault(c, set()).add(str(a.get("id")))

    resolved = 0
    unresolved: List[str] = []
    for raw, ident in refs:
        if ident in ids:
            resolved += 1
            continue
        c = _canon(ident)
        if c and (c in cmap or c in display_map):
            resolved += 1
            continue
        # 引用带字母而锚点合并编号：Ex. 3.6a -> ex-3.6
        if c and len(c[1]) > 1 and c[1][-1].isalpha() and len(c[1][-1]) == 1:
            base = (c[0], c[1][:-1])
            letter = c[1][-1]
            if len(letter) == 1:
                if base in cmap or base in display_map:
                    resolved += 1
                    continue
        # No. 10 与 Ex. 10 的互认：SOP 的 corpus 里存在 No. 指代谱例
        if c and c[0] == "ex":
            alt = ("no", c[1])
            if alt in cmap or alt in display_map:
                resolved += 1
                continue
        unresolved.append(raw)
    return resolved, unresolved


def _count_noise(body: str, music_pages: Optional[set] = None) -> int:
    """统计可疑噪声行。

    ``music_pages`` 里的书页是谱例/图表密集页：帕蒂门托数字低音本来就会
    出现大量裸数字与 ``b ♭`` 记号，不能按普通正文的噪声算。当前页的裸页
    码（``24``）也一律跳过，不要求 OCR 删掉印刷页码。
    """
    noise = 0
    music_pages = music_pages or set()
    current_page: Optional[int] = None
    for line in body.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        m = PAGE_MARKER_RE.search(line)
        if m:
            current_page = int(m.group(1))
        if current_page is not None and stripped == str(current_page):
            continue
        short = len(line) < 80
        if re.search(r"==+", line) or "e • le" in line:
            noise += 1
        elif short and re.fullmatch(r"[\d#b♭♯\s]+", line):
            if current_page in music_pages:
                continue
            noise += 1
        elif short and re.search(r"\b[a-z]{1,2}\.[a-z]{1,2}\b", line) \
                and not _ABBREV_RE.search(line):
            noise += 1
    return noise


def _check(check_id: str, label: str, ok: bool, value: Any,
           threshold: Any, detail: str) -> Dict[str, Any]:
    return {
        "id": check_id,
        "name": check_id,
        "label": label,
        "ok": bool(ok),
        "value": value,
        "threshold": threshold,
        "detail": detail,
    }


def run_qa(md: str, anchors: Optional[List[Dict[str, Any]]] = None,
           page_map: Optional[List[Dict[str, Any]]] = None,
           pdf_pages: int = 0,
           meta: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    text = md or ""
    anchors = list(anchors or [])
    page_map = list(page_map or [])
    meta = dict(meta or {})
    front, body = split_frontmatter(text)
    main_body, appendix = split_appendix(body)
    # 正文引用统计排除谱例行与附录表
    ref_text = "\n".join(
        ln for ln in main_body.splitlines()
        if not ln.startswith(ANCHOR_LINE_PREFIX)
    )
    refs = _ref_entries(ref_text)

    # 1) 页数守恒
    known = [int(x) for x in PAGE_MARKER_RE.findall(text)]
    unknown_pages = [int(x) for x in PAGE_UNKNOWN_RE.findall(text)]
    total_markers = len(known) + len(unknown_pages)
    book_pages: List[int] = []
    for row in page_map:
        bp = row.get("book_page")
        if bp is None:
            continue
        try:
            book_pages.append(int(bp))
        except (TypeError, ValueError):
            continue
    book_pages = sorted(set(book_pages))
    # 跨页扫描/书页偏移时，书页数才是页标的预期；PDF 页数只在没有页映射时兜底。
    # 没有书页号的页（封面、罗马数字前言、JSTOR 外壳）也会各落一个
    # 〔p.??/pdf.N〕页标，必须计入预期，否则已知页 + 未知页永远对不上。
    unknown_slots = sum(1 for row in page_map if row.get("book_page") is None)
    if book_pages:
        expected = len(book_pages) + unknown_slots
    else:
        expected = int(pdf_pages or len(page_map) or 0)
    known_set = set(book_pages)
    duplicate_markers = (len(known) != len(set(known))
                         or len(unknown_pages) != len(set(unknown_pages)))
    ok1 = expected > 0 and total_markers == expected and not duplicate_markers
    checks = [_check(
        "page_conservation", "页数守恒", ok1,
        total_markers, expected,
        f"页标 {total_markers}（已知 {len(known)} + 未知 {len(unknown_pages)}，去重 {len(set(known)) + len(set(unknown_pages))}）/ 预期书页 {expected}"
        + ("；必须相等" if total_markers != expected else "")
        + ("；存在重复页标" if duplicate_markers else ""),
    )]

    # 2) 页码单调
    allowed_jump_pdfs = set()
    for jump in (meta.get("jumps") or []):
        if isinstance(jump, dict) and jump.get("pdf") is not None:
            allowed_jump_pdfs.add(int(jump["pdf"]))
        elif isinstance(jump, (list, tuple)) and jump:
            allowed_jump_pdfs.add(int(jump[0]))
    # 已知页标〔p.N〕与未知页标〔p.??/pdf.N〕必须按「出现顺序」混在一起看：
    # 分成两遍再拼会把未知页全推到末尾，后面按页码对齐 page_map 就全错位了。
    sequence: List[Tuple[Optional[int], int]] = []
    for idx, m in enumerate(PAGE_ANY_RE.finditer(text)):
        known_page = m.group(1)
        sequence.append((int(known_page) if known_page else None, idx))
    monotonic_errors: List[str] = []
    jumps: List[Tuple[int, int]] = []
    prev: Optional[int] = None
    # 跨页扫描一页含左右两面，页标本来就会每次 +2；
    # 所以「正常步长」取分段模型里最大的 step（没有模型时为 1）。
    max_step = 1
    for seg in (meta.get("segments") or []):
        try:
            max_step = max(max_step, int(seg.get("step") or 1))
        except (TypeError, ValueError):
            continue
    for pos, (bp, _idx) in enumerate(sequence):
        if bp is None:
            continue
        if prev is not None and bp <= prev:
            monotonic_errors.append(f"p.{prev}->p.{bp} 未递增")
        if prev is not None and bp > prev + max_step:
            jumps.append((prev, bp))
            pdf = None
            if pos < len(page_map):
                pdf = int(page_map[pos].get("pdf_page") or 0)
            # 源书缺页（扫描本本身没有 148–273）会在页映射里整段缺失；
            # 这种跳变可以解释。若中间页在 page_map 里存在，仍算装配错误。
            gap = range(prev + 1, bp)
            source_gap = bool(known_set) and not any(x in known_set for x in gap)
            if pdf not in allowed_jump_pdfs and not source_gap:
                monotonic_errors.append(f"p.{prev}->p.{bp} 无法用分段解释")
        prev = bp
    ok2 = not monotonic_errors
    checks.append(_check(
        "page_monotonic", "页码单调", ok2,
        len(jumps), 0,
        "页标严格递增（步长 ≤ %d），无无法解释的跳变" % max_step if ok2
        else "；".join(monotonic_errors[:6]),
    ))

    # 3) 引用解析率
    resolved, unresolved = _resolve_refs(refs, anchors)
    rate = (resolved / len(refs) * 100.0) if refs else 100.0
    ok3 = rate >= 95.0
    checks.append(_check(
        "reference_resolution", "引用解析率", ok3,
        round(rate, 2), ">=95%",
        f"正文引用 {len(refs)} 条，解析 {resolved} 条"
        + (f"；未解析：{'；'.join(unresolved[:8])}" if unresolved else "")
        + ("" if refs else "（正文无编号引用，按 100% 计）"),
    ))

    # 4) 锚点密度
    mentions = len(refs)
    if mentions == 0:
        deviation = 0.0
        ok4 = True
        detail4 = f"锚点 {len(anchors)}，正文无编号提及，密度检查不适用"
    else:
        deviation = abs(len(anchors) - mentions) / mentions * 100.0
        ok4 = deviation <= 30.0
        detail4 = f"锚点 {len(anchors)}，正文提及 {mentions}，偏差 {deviation:.1f}%"
    checks.append(_check(
        "anchor_density", "锚点密度", ok4,
        round(deviation, 2), "<=30%", detail4,
    ))

    # 5) 噪声残留
    music_pages = set()
    for a in anchors:
        try:
            music_pages.add(int(a.get("page")))
        except (TypeError, ValueError):
            continue
    noise = _count_noise(body, music_pages)
    ok5 = noise <= 9
    checks.append(_check(
        "noise_residue", "噪声残留", ok5,
        noise, "<=9 行",
        f"可疑行 {noise}（分隔线/裸数字/字距噪声）",
    ))

    # 6) 异常字符率
    chars = [c for c in text if not c.isspace()]
    bad = sum(1 for c in chars if not ALLOWED_RE.match(c))
    bad_rate = (bad / len(chars) * 100.0) if chars else 0.0
    ok6 = bad_rate < 0.5
    checks.append(_check(
        "abnormal_chars", "异常字符率", ok6,
        round(bad_rate, 4), "<0.5%",
        f"白名单外 {bad} / {len(chars)} 字符",
    ))

    passed = all(c["ok"] for c in checks)
    score = round(sum(1 for c in checks if c["ok"]) / len(checks), 3)
    return {
        "checks": checks,
        "passed": passed,
        "score": score,
        "summary": f"{sum(1 for c in checks if c['ok'])}/{len(checks)} 项通过",
        "stats": {
            "pdf_pages": expected,
            "markers": total_markers,
            "unknown_pages": len(unknown_pages),
            "anchors": len(anchors),
            "refs": len(refs),
            "resolved": resolved,
            "jumps": len(jumps),
            "noise": noise,
            "bad_chars": bad,
            "chars": len(chars),
            "frontmatter_fields": len([ln for ln in front if ":" in ln]),
            "appendix_rows": max(0, appendix.count("\n|") - 1) if appendix else 0,
        },
    }
