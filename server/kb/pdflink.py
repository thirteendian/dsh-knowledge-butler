"""PDF 入库、元信息与书页映射。

本模块只做纯函数式处理：调用方传入 ``Collection`` / doc 行，模块内部不
起线程、不碰服务状态。所有写盘都通过 :mod:`server.kb.util` 的原子写。

几个约定：

- ``page_offset`` 的 ``delta`` 固定为 ``书页 - PDF 页``。所以
  ``book = pdf + 15`` 是 ``delta=15``，换算时 ``pdf = book - delta``。
- 跨页扫描（一页 PDF 含原书左右两页）的 ``kind`` 为 ``spread``。真实语料里
  这类书的 md 锚点通常直接写 PDF 页（``书 p.N / PDF p.N``）；只有
  ``book_pages`` 跨度恰为 PDF 页数两倍时才按 ``ceil(book / 2)`` 换算。
  ``book_left = 2*pdf - 16`` 这类公式在真实锚点上并不总成立，无法确定时
  :func:`book_page_to_pdf` 返回 ``None``，绝不猜。
- 上传的 PDF 默认 ``page_offset`` 为 ``same``；若 :func:`detect_spread`
  判为跨页，则把 ``kind`` 改回 ``spread``。
"""

import json
import os
import re
import tempfile
import unicodedata

from . import util
from .errors import bad_request, internal, not_found, path_escape, unsupported_type

ORIGINALS_DIRNAME = "originals"

# 页面尺寸判定的经验阈值：宽高比大于它更像横放的跨页，小于它更像单页。
SPREAD_RATIO = 1.15
PORTRAIT_RATIO = 0.9

_BOOK_PDF_DELTA_RE = re.compile(
    r"book\s*=\s*pdf\s*(?P<sign>[+-])\s*(?P<delta>\d+)",
    re.IGNORECASE,
)
_BOOK_PDF_PLAIN_RE = re.compile(
    r"book\s*=\s*pdf(?!\s*[+-])",
    re.IGNORECASE,
)
# 分段式 page_offset：`pdf 5-53: book = 2 × pdf - 8；pdf 54-78: ...`。
# 老语料的扫描件常这样标：每段一个线性公式，段之间是页码跳变。
_PDF_SEGMENT_RE = re.compile(r"pdf\s*(\d+)\s*[-~]\s*(\d+)\s*[:：]?", re.IGNORECASE)
_SEGMENT_FORMULA_RE = re.compile(
    r"book\s*=\s*(?:(\d+)\s*[×*xX·]\s*)?pdf"
    r"(?:\s*([+-])\s*(\d+))?",
    re.IGNORECASE,
)
_SPREAD_WORDS = (
    "跨页",
    "跨页扫描",
    "一页含",
    "左右两页",
    "左右两頁",
    "2*pdf",
    "2 * pdf",
    "2-up",
    "spread",
    "book_left",
    "book_right",
)


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------


def _fitz():
    """惰性导入 PyMuPDF（系统已装，避免拖慢 daemon 启动）。"""
    try:
        import fitz  # noqa: F401  (PyMuPDF)
    except ImportError as exc:  # pragma: no cover - 环境缺包时才会走到
        raise internal(
            "服务器缺少 PyMuPDF（fitz），无法处理 PDF",
            {"error": str(exc)},
        ) from exc
    return fitz


def _field(row, name, default=None):
    """兼容 sqlite3.Row / dict / 普通对象的字段读取。"""
    if row is None:
        return default
    if isinstance(row, dict):
        return row.get(name, default)
    try:
        return row[name]
    except (KeyError, IndexError, TypeError):
        return getattr(row, name, default)


def doc_meta(doc_row):
    """读 doc.meta_json；坏 JSON / 非对象一律当空对象，避免 catalogue 失败。"""
    raw = _field(doc_row, "meta_json")
    if raw is None:
        raw = _field(doc_row, "meta")
    if isinstance(raw, dict):
        return dict(raw)
    if isinstance(raw, str) and raw.strip():
        try:
            value = json.loads(raw)
        except ValueError:
            return {}
        return value if isinstance(value, dict) else {}
    return {}


def _median(values):
    if not values:
        return 0.0
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return float(ordered[middle])
    return (float(ordered[middle - 1]) + float(ordered[middle])) / 2.0


def _as_page(value):
    """把 ``13`` / ``"p.13"`` / ``"??"`` 转成 int 或 None。"""
    if value is None or isinstance(value, bool):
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


def _book_range(value):
    """把 frontmatter 的 book_pages 归一化为 [first, last] 或 None。"""
    if value is None:
        return None
    if isinstance(value, dict):
        first = _as_page(value.get("first") or value.get("start"))
        last = _as_page(value.get("last") or value.get("end"))
        if first is None:
            first = last
        if last is None:
            last = first
        if first is None or last is None:
            return None
        return [min(first, last), max(first, last)]
    if isinstance(value, (list, tuple)):
        if len(value) < 2:
            return None
        first = _as_page(value[0])
        last = _as_page(value[1])
        if first is None or last is None:
            return None
        return [min(first, last), max(first, last)]
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return [1, value] if value > 0 else None
    text = str(value).strip()
    if not text:
        return None
    text = text.replace("–", "-").replace("—", "-").replace("~", "-")
    text = text.replace("至", "-").replace("－", "-")
    match = re.match(r"^\s*(\d+)\s*-\s*(\d+)\s*$", text)
    if match:
        first, last = int(match.group(1)), int(match.group(2))
        if first <= 0 or last <= 0:
            return None
        return [min(first, last), max(first, last)]
    single = re.match(r"^\s*(\d+)\s*$", text)
    if single:
        last = int(single.group(1))
        return [1, last] if last > 0 else None
    return None


def _pdf_block(pages, spread, page_offset=None):
    offset = (
        normalize_page_offset(page_offset)
        if page_offset is not None
        else normalize_page_offset(None)
    )
    if spread and offset.get("kind") == "same":
        offset = _offset_result("spread", 0, True, offset.get("raw") or "")
    block = {
        "pages": int(pages or 0),
        "spread": bool(spread),
        "page_offset": offset,
    }
    return block


def _open_document(path):
    if not isinstance(path, str) or not path.strip():
        raise bad_request("PDF 路径不能为空")
    if not os.path.isfile(path):
        raise not_found("PDF 文件不存在", {"path": path})
    fitz = _fitz()
    try:
        return fitz.open(path)
    except Exception as exc:  # fitz 可能抛多种类型
        raise bad_request(
            "PDF 无法解析",
            {"path": path, "error": str(exc)[:300]},
        ) from exc


def _sample_pages(page_count):
    """默认采样最多 8 页：首 3、中 2、末 2，尽量覆盖不同扫描段。"""
    if page_count <= 0:
        return []
    if page_count <= 8:
        return list(range(1, page_count + 1))
    picks = [1, 2, 3, page_count // 2, page_count // 2 + 1, page_count - 1, page_count]
    return sorted({p for p in picks if 1 <= p <= page_count})


def _column_evidence(page, width):
    """看文本行是否明显分居左右两栏；无文本层返回 None。

    优先用 ``dict`` 的行级 bbox：PyMuPDF 会把同一基线上的左右两栏文本
    合成一个 block，用 block bbox 会误判成横跨页面。
    """
    try:
        payload = page.get_text("dict")
    except Exception:
        payload = None
    total = left = right = cross = 0
    if isinstance(payload, dict):
        for block in payload.get("blocks") or []:
            if not isinstance(block, dict) or block.get("type") != 0:
                continue
            for line in block.get("lines") or []:
                if not isinstance(line, dict):
                    continue
                text = "".join(
                    str(span.get("text") or "")
                    for span in (line.get("spans") or [])
                    if isinstance(span, dict)
                )
                size = len(text.strip())
                if not size:
                    continue
                bbox = line.get("bbox")
                if not bbox or len(bbox) < 4:
                    continue
                try:
                    x0 = float(bbox[0])
                    x1 = float(bbox[2])
                except (TypeError, ValueError):
                    continue
                if x1 <= width * 0.52:
                    left += size
                elif x0 >= width * 0.48:
                    right += size
                else:
                    cross += size
                total += size
    if total == 0:
        # 极老/异常的 PDF 可能没有 dict 结构，退回到 blocks。
        try:
            blocks = page.get_text("blocks")
        except Exception:
            return None
        for block in blocks:
            if not block or len(block) < 5:
                continue
            text = block[4] or ""
            size = len(text.strip())
            if not size:
                continue
            try:
                x0 = float(block[0])
                x1 = float(block[2])
            except (TypeError, ValueError):
                continue
            if x1 <= width * 0.52:
                left += size
            elif x0 >= width * 0.48:
                right += size
            else:
                cross += size
            total += size
    if total < 20:
        return None
    floor = max(10, int(total * 0.15))
    ok = left >= floor and right >= floor and cross <= total * 0.25
    return {
        "ok": ok,
        "total": total,
        "left": left,
        "right": right,
        "cross": cross,
    }


# ---------------------------------------------------------------------------
# 元信息 / 单页跨页判断
# ---------------------------------------------------------------------------


def pdf_meta(path):
    """读取 PDF 元信息。

    返回 ``{pages, encrypted, has_text_layer, title, page_sizes, rotation}``。
    ``page_sizes`` 是出现过的唯一尺寸（保留首次出现顺序）及页数。
    """
    document = _open_document(path)
    try:
        try:
            pages = int(document.page_count)
        except Exception as exc:
            raise bad_request(
                "PDF 页数无法读取",
                {"path": path, "error": str(exc)[:300]},
            ) from exc
        encrypted = bool(
            getattr(document, "needs_pass", False)
            or getattr(document, "is_encrypted", False)
        )
        title = ""
        try:
            metadata = document.metadata or {}
            title = str(metadata.get("title") or "").strip()[:500]
        except Exception:
            title = ""
        has_text_layer = False
        rotation = 0
        sizes = []
        seen = {}
        if not getattr(document, "needs_pass", False):
            for index in range(pages):
                try:
                    page = document.load_page(index)
                    rect = page.rect
                    width = round(float(rect.width), 1)
                    height = round(float(rect.height), 1)
                    page_rotation = int(page.rotation or 0)
                except Exception:
                    continue
                if index == 0:
                    rotation = page_rotation
                key = (width, height)
                if key in seen:
                    sizes[seen[key]]["count"] += 1
                else:
                    seen[key] = len(sizes)
                    sizes.append({"width": width, "height": height, "count": 1})
                if not has_text_layer and index < 10:
                    try:
                        if (page.get_text("text") or "").strip():
                            has_text_layer = True
                    except Exception:
                        pass
            if pages and not sizes:
                # 加密但不需要密码时也可能读不到；回退到首页尺寸。
                try:
                    rect = document.load_page(0).rect
                    sizes = [
                        {
                            "width": round(float(rect.width), 1),
                            "height": round(float(rect.height), 1),
                            "count": pages,
                        }
                    ]
                except Exception:
                    sizes = []
        return {
            "pages": pages,
            "encrypted": encrypted,
            "has_text_layer": has_text_layer,
            "title": title,
            "page_sizes": sizes,
            "rotation": rotation,
        }
    finally:
        try:
            document.close()
        except Exception:
            pass


def detect_spread(path, pages=None):
    """用宽高比 + 文本左右分栏启发式判断单页/跨页扫描。

    返回 ``{spread, confidence, reason}``。``pages`` 为 1 基页码列表；
    缺省时自动采样最多 8 页。
    """
    document = _open_document(path)
    try:
        try:
            page_count = int(document.page_count)
        except Exception as exc:
            raise bad_request(
                "PDF 页数无法读取",
                {"path": path, "error": str(exc)[:300]},
            ) from exc
        if getattr(document, "needs_pass", False):
            return {
                "spread": False,
                "confidence": 0.0,
                "reason": "PDF 有密码，无法读取页面布局（按单页处理）",
            }
        sample = []
        if pages is not None:
            if not isinstance(pages, (list, tuple, set, frozenset)):
                pages = [pages]
            for item in pages:
                try:
                    number = int(item)
                except (TypeError, ValueError):
                    continue
                if 1 <= number <= page_count and number not in sample:
                    sample.append(number)
                if len(sample) >= 12:
                    break
        else:
            sample = _sample_pages(page_count)
        if not sample:
            return {
                "spread": False,
                "confidence": 0.0,
                "reason": "没有可检测的页面",
            }

        ratios = []
        rotations = []
        text_pages = 0
        column_pages = 0
        for number in sample:
            try:
                page = document.load_page(number - 1)
                rect = page.rect
                width = float(rect.width)
                height = float(rect.height)
                if width <= 0 or height <= 0:
                    continue
                rotations.append(int(page.rotation or 0))
                ratios.append(width / height)
            except Exception:
                continue
            evidence = _column_evidence(page, width)
            if evidence is not None:
                text_pages += 1
                if evidence["ok"]:
                    column_pages += 1

        if not ratios:
            return {
                "spread": False,
                "confidence": 0.0,
                "reason": "无法读取页面尺寸",
            }

        ratio = _median(ratios)
        ratio_text = "%.2f" % ratio
        rotated = sum(1 for item in rotations if item % 180 == 90)
        columns = (
            text_pages > 0
            and column_pages >= max(1, (text_pages + 1) // 2)
        )

        if ratio >= SPREAD_RATIO:
            if columns:
                return {
                    "spread": True,
                    "confidence": 0.92,
                    "reason": (
                        "页面宽高比中位数 %s（横向），%d/%d 页文本分左右两栏，"
                        "判定为跨页扫描" % (ratio_text, column_pages, text_pages)
                    ),
                }
            if text_pages == 0:
                return {
                    "spread": True,
                    "confidence": 0.75,
                    "reason": (
                        "页面宽高比中位数 %s（横向）且无文本层，按跨页扫描处理"
                        % ratio_text
                    ),
                }
            if rotated >= max(1, int(len(rotations) * 0.8)):
                return {
                    "spread": False,
                    "confidence": 0.65,
                    "reason": (
                        "页面宽高比中位数 %s，但多数页面带 90° 旋转，"
                        "按单页处理" % ratio_text
                    ),
                }
            return {
                "spread": True,
                "confidence": 0.7,
                "reason": (
                    "页面宽高比中位数 %s（横向），未检出明显分栏，"
                    "仍按跨页扫描处理" % ratio_text
                ),
            }

        if ratio <= PORTRAIT_RATIO:
            reason = "页面宽高比中位数 %s（纵向），判定为单页" % ratio_text
            if columns:
                reason += "（双栏排版不等于跨页）"
            return {"spread": False, "confidence": 0.85, "reason": reason}

        if columns:
            return {
                "spread": True,
                "confidence": 0.6,
                "reason": (
                    "页面宽高比中位数 %s 接近方形，但文本明显分左右两栏，"
                    "按跨页处理" % ratio_text
                ),
            }
        return {
            "spread": False,
            "confidence": 0.4,
            "reason": (
                "页面宽高比中位数 %s 接近方形，缺少分栏证据，按单页处理"
                % ratio_text
            ),
        }
    finally:
        try:
            document.close()
        except Exception:
            pass


# ---------------------------------------------------------------------------
# page_offset 归一化
# ---------------------------------------------------------------------------


def _offset_result(kind, delta=0, spread=False, raw=""):
    return {
        "kind": kind,
        "delta": int(delta),
        "spread": bool(spread),
        "raw": raw if isinstance(raw, str) else str(raw or ""),
    }


def normalize_page_offset(raw):
    """把 frontmatter 的 page_offset 文本归一化。

    返回 ``{kind, delta, spread, raw}``；``delta = 书页 - PDF 页``。
    支持：``book = pdf``、``book = pdf + 15``、``book = pdf - 20``、
    跨页说明、``book_left/right = 2*pdf ...``，以及 ``pdf 76-80: book = pdf - 11``
    这类分段式（各段 delta 一致才算 offset，否则 unknown）。
    """
    if isinstance(raw, dict):
        kind = raw.get("kind")
        if kind not in ("same", "offset", "spread", "unknown"):
            kind = "unknown"
        delta = util.int_or(raw.get("delta"), 0)
        spread = bool(raw.get("spread")) or kind == "spread"
        if kind == "spread":
            delta = 0
        return _offset_result(kind, delta, spread, raw.get("raw") or "")

    text = "" if raw is None else str(raw)
    stripped = text.strip()
    if not stripped:
        return _offset_result("same", 0, False, "")

    # 全角字符、各种减号先归一化，便于正则统一处理。
    normalized = (
        unicodedata.normalize("NFKC", stripped)
        .replace("−", "-")
        .replace("–", "-")
        .replace("—", "-")
    )
    lowered = normalized.casefold()
    spread = any(word in lowered for word in _SPREAD_WORDS)
    if spread:
        return _offset_result("spread", 0, True, stripped)

    deltas = []
    for match in _BOOK_PDF_DELTA_RE.finditer(normalized):
        value = int(match.group("delta"))
        if match.group("sign") == "-":
            value = -value
        deltas.append(value)

    if deltas:
        unique = set(deltas)
        if len(unique) == 1:
            delta = unique.pop()
            return _offset_result(
                "offset" if delta else "same", delta, False, stripped
            )
        return _offset_result("unknown", 0, False, stripped)
    if _BOOK_PDF_PLAIN_RE.search(normalized):
        return _offset_result("same", 0, False, stripped)
    return _offset_result("unknown", 0, False, stripped)


# ---------------------------------------------------------------------------
# doc_pdf_info / book_page_to_pdf
# ---------------------------------------------------------------------------


def doc_pdf_info(collection, doc_row):
    """读 doc.meta_json['pdf']，返回 PDF 相关信息。

    返回 ``{rel_path, abspath, pages, spread, page_offset, book_pages, exists}``。
    ``book_pages`` 归一化为 ``[first, last]`` 或 ``None``。
    ``exists`` 为额外字段，便于 service 在文件被删时回 404。
    没有关联 PDF 时抛 ``not_found``。
    """
    if collection is None:
        raise bad_request("缺少 collection")
    meta = doc_meta(doc_row)
    pdf_meta_block = meta.get("pdf")
    if not isinstance(pdf_meta_block, dict):
        pdf_meta_block = {}

    # 两种关联：仓库内 originals/ 的副本（rel_path），或仓库外原件的引用
    # （source_path，老语料补关联用，不复制 1.6GB）。
    source_path = pdf_meta_block.get("source_path")
    if source_path:
        if not isinstance(source_path, str) or not source_path.strip():
            raise bad_request("外部 PDF 路径为空", {"doc_id": _field(doc_row, "doc_id")})
        if "\x00" in source_path:
            raise path_escape("外部 PDF 路径包含非法字符", {"source_path": source_path})
        # 外部引用允许在仓库外，但必须是绝对路径：曾经直接把 meta 里的字符串
        # 当路径用，相对路径会随 daemon 的 cwd 漂移（P2-11）。
        expanded = os.path.expanduser(source_path.strip())
        if not os.path.isabs(expanded):
            raise path_escape(
                "外部 PDF 路径必须是绝对路径", {"source_path": source_path}
            )
        abspath = os.path.normpath(expanded)
        rel_path = str(pdf_meta_block.get("name") or os.path.basename(abspath))
        external = True
    else:
        rel_path = pdf_meta_block.get("rel_path") or _field(doc_row, "rel_path")
        if not rel_path or not str(rel_path).lower().endswith(".pdf"):
            raise not_found(
                "该资料没有关联 PDF",
                {"doc_id": _field(doc_row, "doc_id"), "slug": _field(doc_row, "slug")},
            )
        rel_path = str(rel_path)
        abspath = util.safe_join(collection.path, rel_path)
        external = False
    exists = os.path.isfile(abspath)

    pages = util.int_or(pdf_meta_block.get("pages"), 0)
    if pages <= 0:
        pages = util.int_or(_field(doc_row, "pages"), 0)
    if pages <= 0 and exists:
        try:
            pages = int(pdf_meta(abspath).get("pages") or 0)
        except Exception:
            pages = 0

    raw_offset = pdf_meta_block.get("page_offset")
    if raw_offset is None:
        raw_offset = meta.get("page_offset")
    page_offset = normalize_page_offset(raw_offset)

    spread_value = pdf_meta_block.get("spread")
    if spread_value is None:
        if exists:
            try:
                spread_value = bool(detect_spread(abspath).get("spread"))
            except Exception:
                spread_value = bool(page_offset.get("spread"))
        else:
            spread_value = bool(page_offset.get("spread"))
    spread = bool(spread_value) or bool(page_offset.get("spread"))

    if spread and not page_offset.get("spread"):
        page_offset = dict(page_offset)
        page_offset["spread"] = True
        if page_offset.get("kind") == "same" and raw_offset is None:
            page_offset["kind"] = "spread"

    book_pages = _book_range(
        pdf_meta_block.get("book_pages")
        if pdf_meta_block.get("book_pages") is not None
        else meta.get("book_pages")
    )

    return {
        "rel_path": rel_path,
        "abspath": abspath,
        "external": external,
        "pages": int(pages or 0),
        "spread": spread,
        "page_offset": page_offset,
        "book_pages": book_pages,
        "book_to_pdf": pdf_meta_block.get("book_to_pdf") or None,
        "exists": exists,
    }


def parse_segment_formulas(raw):
    """把 ``pdf 5-53: book = 2 × pdf - 8；...`` 解析成 [(pdf_first, pdf_last, a, b)]。

    只接受 ``book = [a ×] pdf [+/- b]`` 这一种线性式；解析不了的段直接跳过。
    """
    text = "" if raw is None else str(raw)
    if not text.strip():
        return []
    # 省略号表示原始分段被截断（例如「共 16 段，逐页见 index/page_map.csv」），
    # 只剩一两段时按公式推其余页就是猜，直接放弃兜底。
    if "…" in text or "..." in text or "逐页见" in text:
        return []
    normalized = (
        unicodedata.normalize("NFKC", text)
        .replace("−", "-")
        .replace("–", "-")
        .replace("—", "-")
    )
    starts = list(_PDF_SEGMENT_RE.finditer(normalized))
    segments = []
    for index, match in enumerate(starts):
        end = starts[index + 1].start() if index + 1 < len(starts) else len(normalized)
        formula = _SEGMENT_FORMULA_RE.search(normalized[match.end() : end])
        if formula is None:
            continue
        if formula.group(1) is None:
            factor = 1
        else:
            factor = int(formula.group(1))
        if factor <= 0:
            continue
        if formula.group(2) is None:
            delta = 0
        else:
            delta = int(formula.group(3))
            if formula.group(2) == "-":
                delta = -delta
        first, last = int(match.group(1)), int(match.group(2))
        if first > last:
            first, last = last, first
        segments.append((first, last, factor, delta))
    return segments


def _pdf_from_segment_formula(raw, book_page):
    """按分段公式求 PDF 页：``pdf = floor((book - b) / a)``，并校验落在该段内。

    跨页扫描里一页 PDF 含原书左右两页，两个书页算出同一个 PDF 页是正常的。
    段按原文顺序匹配，取第一个同时覆盖「书页区间」与 ``pdf a-b`` 的段：只查
    pdf 范围会把段边界上的下一段书页错算进本段（P1-R4 review）。book 区间
    按公式端点 ``a*first+b .. a*last+b`` 计算。
    """
    for first, last, factor, delta in parse_segment_formulas(raw):
        book_first = factor * first + delta
        book_last = factor * last + delta
        if book_first > book_last:
            book_first, book_last = book_last, book_first
        if not book_first <= book_page <= book_last:
            continue
        pdf_page = (book_page - delta) // factor
        if first <= pdf_page <= last:
            return pdf_page
    return None


def book_page_to_pdf(info, book_page):
    """按 ``info`` 里的映射把书页换成 PDF 页；无法确定返回 ``None``。"""
    if not isinstance(info, dict):
        return None
    try:
        number = int(book_page)
    except (TypeError, ValueError):
        return None
    if number <= 0:
        return None
    # 逐页映射优先：老语料里不少书是分段偏移（``pdf 8-18: book = pdf - 7；
    # ……``），解析不出一个常数，只能靠 kb/index/page_map.csv 的逐页对应。
    mapping = info.get("book_to_pdf")
    if isinstance(mapping, dict) and mapping:
        hit = mapping.get(str(number))
        if hit is None:
            hit = mapping.get(number)
        try:
            page = int(hit)
        except (TypeError, ValueError):
            page = 0
        if page > 0:
            return page
        if hit is not None:
            return None

    offset = info.get("page_offset")
    if not isinstance(offset, dict):
        offset = normalize_page_offset(offset)
    kind = offset.get("kind") or "same"
    delta = util.int_or(offset.get("delta"), 0)
    spread = bool(info.get("spread")) or bool(offset.get("spread")) or kind == "spread"
    pages = util.int_or(info.get("pages"), 0)

    if kind == "unknown":
        # 老语料的分段公式（kind=unknown）仍可能逐段解析出 ``book = a*pdf + b``；
        # 只在逐页映射未命中时兜底，解析不出/越界都返回 None，绝不猜。
        pdf_page = _pdf_from_segment_formula(offset.get("raw"), number)
        if pdf_page is None:
            return None
        return pdf_page if pdf_page <= pages or pages <= 0 else None

    if spread:
        book_range = _book_range(info.get("book_pages"))
        if not book_range or pages <= 0:
            return None
        span = book_range[1] - book_range[0] + 1
        if span <= pages * 1.2:
            # 一页扫描对应一页书页（如 ``book = pdf（跨页扫描：一页含原书
            # 左右两页）``），此时书页标注就是 PDF 页。
            pdf_page = number
        elif abs(span - pages * 2) <= max(1, int(round(pages * 0.02))):
            # 书页跨度恰为 PDF 页数的两倍：一本书页对应半页扫描，
            # 按约定取 ``ceil(book / 2)``。
            pdf_page = (number + 1) // 2
        else:
            # 其余非线性情况（如 ``book_left = 2*pdf - 16`` 且实测锚点
            # 并不遵守公式）无法确定，按契约返回 None，绝不猜。
            return None
    elif kind == "offset":
        pdf_page = number - delta
    elif kind == "same":
        pdf_page = number
    else:
        return None

    if pdf_page < 1:
        return None
    if pages > 0 and pdf_page > pages:
        return None
    return pdf_page


def pdf_page_to_book(info, pdf_page):
    """按 ``info`` 里的映射把 PDF 页反查成书页；无法确定返回 ``None``。

    反查顺序与 :func:`book_page_to_pdf` 相反，但同样只认能往返一致的页：

    1. 有 ``book_to_pdf`` 逐页映射时先反查：收集映射到该 PDF 页的书页，
       再用 :func:`book_page_to_pdf` 复核；恰好一个才返回。
    2. 否则按 ``page_offset`` 反算：``offset`` 为 ``book = pdf + delta``，
       ``same`` 为 ``book = pdf``。
    3. 跨页扫描按 ``ceil/floor`` 反推并复核；仍多解返回 ``None``。
    4. ``kind=unknown``（分段公式）不反推，返回 ``None``，绝不猜。
    """
    if not isinstance(info, dict):
        return None
    try:
        number = int(pdf_page)
    except (TypeError, ValueError):
        return None
    if number <= 0:
        return None
    pages = util.int_or(info.get("pages"), 0)
    if pages > 0 and number > pages:
        return None

    # 1) 逐页映射反查：跨页扫描里同一 PDF 页可能对应左右两个书页，两个书页
    # 都能往返一致时无法判断用户指哪一页，按多解返回 None，绝不猜。
    mapping = info.get("book_to_pdf")
    if isinstance(mapping, dict) and mapping:
        candidates = []
        for key, value in mapping.items():
            if util.int_or(value, 0) != number:
                continue
            try:
                book = int(key)
            except (TypeError, ValueError):
                continue
            if book > 0 and book not in candidates:
                candidates.append(book)
        verified = [
            book for book in candidates if book_page_to_pdf(info, book) == number
        ]
        if len(verified) == 1:
            return verified[0]
        if len(verified) > 1:
            return None

    offset = info.get("page_offset")
    if not isinstance(offset, dict):
        offset = normalize_page_offset(offset)
    kind = offset.get("kind") or "same"
    delta = util.int_or(offset.get("delta"), 0)
    spread = bool(info.get("spread")) or bool(offset.get("spread")) or kind == "spread"

    if kind == "unknown":
        # 分段公式只有 ``book → pdf`` 方向；反推会把段边界上的书页猜错，放弃。
        return None

    book_range = _book_range(info.get("book_pages"))
    if spread:
        if not book_range or pages <= 0:
            return None
        span = book_range[1] - book_range[0] + 1
        if span <= pages * 1.2:
            # 一页扫描对应一页书页：书页标注就是 PDF 页。
            candidates = [number]
        elif abs(span - pages * 2) <= max(1, int(round(pages * 0.02))):
            # 一本书页对应半页扫描：候选是左右两个书页，交给往返校验消歧。
            candidates = [2 * number - 1, 2 * number]
        else:
            # 其余非线性情况无法确定，按契约返回 None，绝不猜。
            return None
    elif kind == "offset":
        candidates = [number + delta]
    elif kind == "same":
        candidates = [number]
    else:
        return None

    top = book_range[1] if book_range else 0
    verified = []
    for book in candidates:
        if book <= 0:
            continue
        if top and book > top:
            continue
        if book not in verified and book_page_to_pdf(info, book) == number:
            verified.append(book)
    if len(verified) == 1:
        return verified[0]
    return None


# ---------------------------------------------------------------------------
# 入库
# ---------------------------------------------------------------------------


def _pdf_filename(filename):
    base = os.path.basename(str(filename or "").strip())
    if not base:
        base = "document.pdf"
    stem, ext = os.path.splitext(base)
    if ext and ext.lower() != ".pdf":
        raise unsupported_type(
            "只支持 PDF 文件",
            {"filename": base, "ext": ext},
        )
    stem = stem.strip().strip(".") or "document"
    return stem + ".pdf"


def _validate_pdf_bytes(data, filename):
    fitz = _fitz()
    try:
        document = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise bad_request(
            "PDF 无法解析",
            {"filename": filename, "error": str(exc)[:300]},
        ) from exc
    try:
        pages = int(document.page_count)
    except Exception as exc:
        raise bad_request(
            "PDF 页数无法读取",
            {"filename": filename, "error": str(exc)[:300]},
        ) from exc
    finally:
        try:
            document.close()
        except Exception:
            pass
    if pages <= 0:
        raise bad_request("PDF 没有页面", {"filename": filename})
    return pages


def _validate_pdf_path(path, filename):
    """按路径校验 PDF（fitz 直接打开文件，不把整本读进 Python 内存）。"""
    fitz = _fitz()
    try:
        document = fitz.open(path)
    except Exception as exc:
        raise bad_request(
            "PDF 无法解析",
            {"filename": filename, "error": str(exc)[:300]},
        ) from exc
    try:
        pages = int(document.page_count)
    except Exception as exc:
        raise bad_request(
            "PDF 页数无法读取",
            {"filename": filename, "error": str(exc)[:300]},
        ) from exc
    finally:
        try:
            document.close()
        except Exception:
            pass
    if pages <= 0:
        raise bad_request("PDF 没有页面", {"filename": filename})
    return pages


def _stream_copy(source_path, target_path, chunk=1024 * 1024):
    """按块复制到同目录临时文件，fsync 后原子替换；内存不随文件大小增长。"""
    directory = os.path.dirname(os.path.abspath(target_path)) or "."
    util.ensure_dir(directory, 0o700)
    fd, tmp_path = tempfile.mkstemp(
        prefix=".tmp-pdf-", suffix=".part", dir=directory
    )
    try:
        os.fchmod(fd, 0o600)
        with open(source_path, "rb") as source, os.fdopen(fd, "wb") as target:
            while True:
                block = source.read(chunk)
                if not block:
                    break
                target.write(block)
            target.flush()
            os.fsync(target.fileno())
        os.replace(tmp_path, target_path)
        util.chmod_file(target_path, 0o600)
        util._fsync_dir(directory)
    except BaseException:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass
        raise
    return target_path


def _existing_doc(collection, sha256):
    try:
        return collection.db.doc_by_sha(sha256, kind="source")
    except Exception:
        return None


def _result_from_doc(collection, doc, sha256):
    try:
        info = doc_pdf_info(collection, doc)
    except Exception:
        return None
    if not info.get("exists"):
        return None
    # 只有仓库内的副本才能拿来当 rel_path 复用。外部关联（source_path）的
    # 文档在 doc_pdf_info 里把 rel_path 换成了展示用的裸文件名，直接写回会
    # 变成仓库根目录下一个不存在的文件（曾经把巴赫 Essay 指丢过）。
    if info.get("external"):
        return None
    rel_path = str(info.get("rel_path") or "")
    if not rel_path.startswith(ORIGINALS_DIRNAME + "/"):
        return None
    try:
        size = os.path.getsize(info["abspath"])
    except OSError:
        return None
    return {
        "rel_path": rel_path,
        "name": os.path.basename(rel_path),
        "sha256": sha256,
        "size": size,
        "pages": info["pages"],
        "pdf": _pdf_block(info["pages"], info["spread"], info["page_offset"]),
        "duplicate": True,
        "doc_id": _field(doc, "doc_id"),
    }


def _existing_file(collection, sha256, size):
    directory = os.path.join(collection.path, ORIGINALS_DIRNAME)
    if not os.path.isdir(directory):
        return None
    try:
        entries = sorted(os.listdir(directory))
    except OSError:
        return None
    for entry in entries:
        if not entry.lower().endswith(".pdf"):
            continue
        try:
            path = util.safe_join(directory, entry)
        except Exception:
            continue
        if not os.path.isfile(path):
            continue
        try:
            if os.path.getsize(path) != size:
                continue
            if util.sha256_file(path) != sha256:
                continue
        except OSError:
            continue
        try:
            meta = pdf_meta(path)
        except Exception:
            continue
        spread = False
        try:
            spread = bool(detect_spread(path).get("spread"))
        except Exception:
            spread = False
        return {
            "rel_path": "%s/%s" % (ORIGINALS_DIRNAME, entry),
            "name": entry,
            "sha256": sha256,
            "size": size,
            "pages": int(meta.get("pages") or 0),
            "pdf": _pdf_block(meta.get("pages") or 0, spread),
            "duplicate": True,
            "doc_id": None,
        }
    return None


def ingest_pdf(collection, filename, data):
    """把 PDF 写入 ``<collection>/originals/`` 并按 sha256 去重。

    返回 ``{rel_path, name, sha256, size, pages, pdf:{pages,spread,page_offset}}``；
    命中已有文件/文档时额外带 ``duplicate: True`` 与 ``doc_id``。
    """
    if collection is None:
        raise bad_request("缺少 collection")
    if not isinstance(data, (bytes, bytearray, memoryview)):
        raise bad_request("PDF 内容必须是 bytes")
    data = bytes(data)
    if not data:
        raise bad_request("PDF 内容为空")
    name = _pdf_filename(filename)
    sha256 = util.sha256_bytes(data)
    pages = _validate_pdf_bytes(data, name)

    existing_doc = _existing_doc(collection, sha256)
    if existing_doc is not None:
        result = _result_from_doc(collection, existing_doc, sha256)
        if result is not None:
            return result

    existing_file = _existing_file(collection, sha256, len(data))
    if existing_file is not None:
        return existing_file

    originals_dir = util.ensure_dir(
        os.path.join(collection.path, ORIGINALS_DIRNAME), 0o700
    )
    stem = os.path.splitext(name)[0]
    safe_stem = util.sanitize_name(stem, fallback="document", max_len=80)
    path = util.unique_path(os.path.join(originals_dir, safe_stem + ".pdf"))
    util.atomic_write_bytes(path, data, mode=0o600, backup=False)
    final_name = os.path.basename(path)
    rel_path = "%s/%s" % (ORIGINALS_DIRNAME, final_name)

    spread = False
    try:
        spread = bool(detect_spread(path).get("spread"))
    except Exception:
        spread = False
    pdf = _pdf_block(pages, spread)
    return {
        "rel_path": rel_path,
        "name": final_name,
        "sha256": sha256,
        "size": len(data),
        "pages": pages,
        "pdf": pdf,
        "duplicate": False,
        "doc_id": None,
    }


def _ingest_pdf_from_path(collection, filename, source_path):
    """``ingest_pdf`` 的流式版本：从路径按块复制，不把整本 PDF 读进内存。"""
    if collection is None:
        raise bad_request("缺少 collection")
    if not os.path.isfile(source_path):
        raise not_found("找不到这个 PDF 文件", {"path": source_path})
    name = _pdf_filename(filename)
    size = os.path.getsize(source_path)
    if size <= 0:
        raise bad_request("PDF 内容为空")
    sha256 = util.sha256_file(source_path)
    pages = _validate_pdf_path(source_path, name)

    existing_doc = _existing_doc(collection, sha256)
    if existing_doc is not None:
        result = _result_from_doc(collection, existing_doc, sha256)
        if result is not None:
            return result

    existing_file = _existing_file(collection, sha256, size)
    if existing_file is not None:
        return existing_file

    originals_dir = util.ensure_dir(
        os.path.join(collection.path, ORIGINALS_DIRNAME), 0o700
    )
    stem = os.path.splitext(name)[0]
    safe_stem = util.sanitize_name(stem, fallback="document", max_len=80)
    path = util.unique_path(os.path.join(originals_dir, safe_stem + ".pdf"))
    _stream_copy(source_path, path)
    final_name = os.path.basename(path)
    rel_path = "%s/%s" % (ORIGINALS_DIRNAME, final_name)

    spread = False
    try:
        spread = bool(detect_spread(path).get("spread"))
    except Exception:
        spread = False
    return {
        "rel_path": rel_path,
        "name": final_name,
        "sha256": sha256,
        "size": size,
        "pages": pages,
        "pdf": _pdf_block(pages, spread),
        "duplicate": False,
        "doc_id": None,
    }


# 关联外部 PDF 的体积上限：语料里最大单本约 90MB，留出余量。
MAX_LINK_BYTES = 512 * 1024 * 1024

# 逐页映射的上限：语料里最大的一本 527 页，留足余量防止塞爆 meta。
MAX_PAGE_MAP = 20000


def _normalize_book_to_pdf(value):
    """把 ``{书页: PDF 页}`` 归一化成 ``{"书页": PDF 页}``；无效返回 ``{}``。"""
    if value is None:
        return {}
    if not isinstance(value, dict):
        raise bad_request("book_to_pdf 必须是对象：{书页: PDF 页}")
    out = {}
    for key, val in value.items():
        book_page = _as_page(key)
        pdf_page = _as_page(val)
        if book_page is None or pdf_page is None:
            continue
        if book_page <= 0 or pdf_page <= 0:
            continue
        out[str(book_page)] = pdf_page
        if len(out) >= MAX_PAGE_MAP:
            break
    return out


def _write_doc_pdf_meta(collection, doc_row, block):
    """把 ``meta['pdf']`` 写回 doc 行，返回写后的 meta。"""
    doc_id = _field(doc_row, "doc_id")
    if not doc_id:
        raise bad_request("缺少 doc_id")
    meta = doc_meta(doc_row)
    meta["pdf"] = block
    with collection.db.tx() as conn:
        conn.execute(
            "UPDATE doc SET meta_json=?, updated_at=? WHERE doc_id=?",
            (util.json_dumps(meta), util.now_iso(), doc_id),
        )
    return meta


def attach_pdf(collection, doc_row, source_path, *, copy=False, page_offset=None,
               book_pages=None, book_to_pdf=None):
    """把一份已有的 PDF 关联到已有资料上（老语料补关联用）。

    两种模式：

    - ``copy=False``（默认）：只在 doc 的 meta 里记绝对路径 ``source_path``，
      不复制文件。语料里的 ``original/*.pdf`` 本来就该留在原处，省 1.6GB。
    - ``copy=True``：复制进 ``<collection>/originals/`` 并记 ``rel_path``，
      适合之后要挪走/打包的场景。

    ``page_offset`` 可传 md frontmatter 里的原值（如 ``"book = pdf + 15"``），
    传了就优先用它，没传才用 PDF 自己的页脚去猜。
    """
    if collection is None:
        raise bad_request("缺少 collection")
    path = util.checked_absolute_path(source_path, "PDF 路径")
    if not path.lower().endswith(".pdf"):
        raise unsupported_type("只能关联 .pdf 文件", {"path": path})
    if not os.path.isfile(path):
        raise not_found("找不到这个 PDF 文件", {"path": path})
    size = os.path.getsize(path)
    if size <= 0:
        raise bad_request("PDF 文件是空的", {"path": path})
    if size > MAX_LINK_BYTES:
        raise bad_request("PDF 超过 %d MB" % (MAX_LINK_BYTES // (1024 * 1024)), {"path": path})

    raw = None
    if copy:
        # 流式复制：512MB 的 PDF 也不该在 Python 里出现一份完整 bytes 副本。
        kept = _ingest_pdf_from_path(collection, os.path.basename(path), path)
        pages = int(kept.get("pages") or 0)
        if kept.get("doc_id") and kept["doc_id"] != _field(doc_row, "doc_id"):
            # 同名 PDF 已经作为另一份资料入过库：仍然按文件关联，避免重复入库。
            pass
        block = {
            "rel_path": kept["rel_path"],
            "name": kept["name"],
            "sha256": kept["sha256"],
            "bytes": kept["size"],
            "pages": pages,
        }
        target = os.path.join(collection.path, kept["rel_path"])
        exists = os.path.isfile(target)
        if not exists:
            # 副本没落到 originals/ 就别写 meta：写进去只会得到一份打不开的
            # 资料，排查起来比直接报错难得多。
            raise internal(
                "PDF 副本没有落到 originals/，拒绝写入关联",
                {"rel_path": kept.get("rel_path"), "path": path},
            )
    else:
        try:
            pages = int(pdf_meta(path).get("pages") or 0)
        except Exception:
            raise unsupported_type("这个文件不是可解析的 PDF", {"path": path})
        block = {
            "source_path": path,
            "name": os.path.basename(path),
            "bytes": size,
            "pages": pages,
        }
        exists = True

    offset = normalize_page_offset(page_offset)
    block["page_offset"] = offset
    try:
        block["spread"] = bool(detect_spread(path).get("spread")) or bool(offset.get("spread"))
    except Exception:
        block["spread"] = bool(offset.get("spread"))
    if block["spread"] and not offset.get("spread"):
        offset = dict(offset)
        offset["spread"] = True
        if offset.get("kind") == "same":
            offset["kind"] = "spread"
        block["page_offset"] = offset
    book_range = _book_range(book_pages)
    if book_range:
        block["book_pages"] = book_range
    mapping = _normalize_book_to_pdf(book_to_pdf)
    if mapping:
        block["book_to_pdf"] = mapping
    block["linked_at"] = util.now_iso()
    block["exists"] = exists

    _write_doc_pdf_meta(collection, doc_row, block)
    return block
