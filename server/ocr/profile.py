"""P0 清点 / 书型 profile。

只读 PDF，不渲染整页图（内存里只保留少量文本片段），产出一个 JSON 可序列化的
profile 草案，供 Host 在 ``sample`` 阶段确认/覆盖。

书型取值：
- ``text_layer``: 文本层干净，直接取字，无需 OCR
- ``scan``:      整页扫描图，必须 OCR
- ``mixed``:     部分页有可用文本层、部分页是扫描
- ``unknown``:   抽样无法判断（空白页/异常 PDF）

跨页扫描用 ``spread=True`` 单独标注；按 SOP，跨页时书页号与 PDF 页号相等，
assembler 会在 frontmatter 里说明。

``vision`` 参数是一个可选回调（Host 层可以接入视觉模型复核）::

    def review(draft: dict) -> dict:
        return {"kind": "scan", "spread": False, "engine": "vision", "confidence": 0.9}

回调只允许覆盖 kind/spread/engine/langs/confidence/notes，异常会被记录为 note。
"""

from __future__ import annotations

import math
import statistics
from typing import Any, Dict, List, Optional

try:  # PyMuPDF 是可选的软依赖：缺失时 classify 抛清晰错误
    import fitz  # type: ignore
except Exception:  # pragma: no cover
    fitz = None

from . import engines

_ALLOWED_KINDS = ("text_layer", "scan", "mixed", "unknown")
_ALLOWED_ENGINES = ("text_layer", "tesseract", "vision")
_TEXT_MIN_CHARS = 120
_TEXT_SAMPLE_CHARS = 40


def _sample_pages(page_count: int, limit: int = 6) -> List[int]:
    if page_count <= 0:
        return []
    if page_count <= limit:
        return list(range(1, page_count + 1))
    pages = []
    for i in range(limit):
        p = int(round(i * (page_count - 1) / (limit - 1))) + 1
        if p not in pages:
            pages.append(p)
    return pages


def _text_stats(text: str) -> Dict[str, Any]:
    chars = [c for c in (text or "") if not c.isspace()]
    total = len(chars)
    bad = 0
    cjk = 0
    alpha = 0
    for c in chars:
        cp = ord(c)
        if c == "\ufffd" or cp in (0xE000, 0xF8FF) or 0xE000 <= cp <= 0xF8FF:
            bad += 1
        elif 0x3400 <= cp <= 0x4DBF or 0x4E00 <= cp <= 0x9FFF:
            cjk += 1
        elif c.isalpha():
            alpha += 1
    return {
        "chars": total,
        "bad": bad,
        "cjk": cjk,
        "alpha": alpha,
        "bad_ratio": (bad / total) if total else 0.0,
        "cjk_ratio": (cjk / total) if total else 0.0,
    }


def _image_coverage(page) -> float:
    try:
        info = page.get_image_info()
    except Exception:
        return 0.0
    if not info:
        return 0.0
    pw, ph = float(page.rect.width or 1.0), float(page.rect.height or 1.0)
    area = max(1.0, pw * ph)
    covered = 0.0
    for item in info:
        bbox = item.get("bbox")
        if not bbox:
            continue
        x0, y0, x1, y1 = [float(v) for v in bbox]
        x0, x1 = max(0.0, min(pw, x0)), max(0.0, min(pw, x1))
        y0, y1 = max(0.0, min(ph, y0)), max(0.0, min(ph, y1))
        covered += max(0.0, x1 - x0) * max(0.0, y1 - y0)
    return round(min(1.0, covered / area), 4)


def _median(values: List[float], default: float = 0.0) -> float:
    vals = [v for v in values if v is not None]
    return float(statistics.median(vals)) if vals else default


def classify(pdf_path: str, pages: Optional[List[int]] = None,
             vision=None, sample_pages: Optional[List[int]] = None
             ) -> Dict[str, Any]:
    """对 PDF 做 P0 清点，返回 profile dict（JSON 可序列化）。

    ``pages`` 与 ``sample_pages`` 等价（后者是任务契约里的名字，兼容保留）。
    """
    if pages is None and sample_pages is not None:
        pages = sample_pages
    if fitz is None:
        raise engines.EngineUnavailable(
            "PyMuPDF 不可用，无法执行 P0 清点（pip install PyMuPDF）",
            {"path": pdf_path},
        )
    try:
        doc = fitz.open(pdf_path)
    except Exception as exc:
        raise engines.EngineFailed(
            f"无法打开 PDF: {pdf_path}", {"path": pdf_path}
        ) from exc
    try:
        page_count = int(doc.page_count)
        if page_count <= 0:
            raise engines.EngineFailed("PDF 没有页面", {"path": pdf_path})
        if pages:
            sample_pages = sorted({int(p) for p in pages if 1 <= int(p) <= page_count})
            if not sample_pages:
                sample_pages = _sample_pages(page_count)
        else:
            sample_pages = _sample_pages(page_count)

        samples: List[Dict[str, Any]] = []
        rotations: List[int] = []
        for pno in sample_pages:
            page = doc[pno - 1]
            text = page.get_text("text") or ""
            st = _text_stats(text)
            coverage = _image_coverage(page)
            width = float(page.rect.width or 0.0)
            height = float(page.rect.height or 0.0)
            aspect = round(width / height, 4) if height else 0.0
            rotations.append(int(page.rotation or 0))
            samples.append({
                "page": pno,
                "chars": st["chars"],
                "bad_ratio": round(st["bad_ratio"], 4),
                "cjk_ratio": round(st["cjk_ratio"], 4),
                "image_coverage": coverage,
                "text_overflow": engines.text_layout_overflow(page),
                "width": round(width, 2),
                "height": round(height, 2),
                "aspect": aspect,
                "rotation": int(page.rotation or 0),
                "text_head": engines.norm_text(text)[:160],
            })
    finally:
        doc.close()

    n = len(samples)
    half = max(1, math.ceil(n / 2))
    # 文本层能不能用，不只看有没有字：文字层按另一版心排版的页（JSTOR
    # 扫描件常见）会把长行整行排在页外，按页取字时整行消失，字符数却仍
    # 然“够”。这种页只能 OCR，不能算作可用文本层。
    text_pages = [s for s in samples
                  if s["chars"] >= _TEXT_MIN_CHARS and s["bad_ratio"] < 0.02
                  and s["text_overflow"] <= engines.TEXT_FIT_MAX]
    image_pages = [s for s in samples if s["image_coverage"] >= 0.5]
    med_chars = _median([s["chars"] for s in samples])
    med_aspect = _median([s["aspect"] for s in samples], 1.0)
    spread = bool(len(image_pages) >= half and med_aspect > 1.25)
    cjk_ratio = _median([s["cjk_ratio"] for s in samples])

    if len(text_pages) >= half and med_chars >= _TEXT_MIN_CHARS:
        kind = "text_layer" if len(image_pages) < half else "mixed"
    elif len(image_pages) >= half and len(text_pages) == 0:
        kind = "scan"
    elif len(image_pages) >= half:
        kind = "mixed"
    elif med_chars < _TEXT_SAMPLE_CHARS and not image_pages:
        kind = "unknown"
    elif len(text_pages) > 0:
        kind = "mixed"
    else:
        kind = "unknown"

    has_text_layer = kind in ("text_layer", "mixed") and med_chars >= _TEXT_MIN_CHARS
    tess_ok = engines.tesseract_available()
    vis_ok = engines.vision_available()
    if kind == "text_layer" and has_text_layer:
        engine = "text_layer"
    elif vis_ok:
        engine = "vision"
    elif tess_ok:
        engine = "tesseract"
    else:
        engine = None

    langs = "zh-Hans,en-US" if cjk_ratio >= 0.05 else "en-US"
    confidence = {
        "text_layer": 0.95,
        "mixed": 0.85,
        "scan": 0.8 if engine and engine != "text_layer" else 0.55,
        "unknown": 0.2,
    }.get(kind, 0.5)

    notes: List[str] = []
    if kind == "text_layer":
        notes.append("抽样页文本层干净，直接取字；若个别页空白、是扫描插页或版面溢出，会逐页回退到 vision/tesseract（若可用）。")
    elif kind == "scan":
        notes.append("抽样页为整页扫描图，必须 OCR。")
    elif kind == "mixed":
        notes.append("部分页有文本层、部分页为扫描；建议 engine=mixed（逐页回退）。")
    else:
        notes.append("抽样无法判断书型：页面几乎空白或文本层/图像都不可用。")
    if spread:
        notes.append("页宽大于页高，疑似跨页扫描；按 SOP book=pdf，请在 sample 中确认。")
    bad_fit = [s for s in samples
               if s["text_overflow"] > engines.TEXT_FIT_MAX]
    if bad_fit:
        worst = max(float(s["text_overflow"]) for s in bad_fit)
        notes.append(
            "抽样页文本层与页面几何不匹配（%d/%d 页有 %.0f%% 字符落在页外）："
            "按页取字会整行丢字，这些页 engine=mixed 会自动改走 OCR。"
            % (len(bad_fit), n, worst * 100))
    if engine is None:
        notes.append("vision 与 tesseract 均不可用；需要先安装 OCR 引擎。")
    elif kind != "text_layer" and engine == "tesseract":
        notes.append("vision 不可用，已回退到 tesseract；老体/fra 需在 plan.langs 指定。")
    if cjk_ratio >= 0.05:
        notes.append("检测到中文占比，langs 建议包含 zh-Hans。")
    else:
        notes.append("默认 en-US；如为 fra/lat/de/it，请在 plan.langs 覆盖。")
    if any(r != 0 for r in rotations):
        notes.append("存在旋转页（rotation != 0），渲染时按页面 rotation 处理。")
    if page_count < 4:
        notes.append("PDF 页数很少，清点置信度有限。")

    profile: Dict[str, Any] = {
        "kind": kind,
        "spread": spread,
        "engine": engine,
        "engine_available": engine is not None,
        "has_text_layer": has_text_layer,
        "langs": langs,
        "dpi": 200,
        "psm": 6,
        "confidence": confidence,
        "pdf_pages": page_count,
        "sample_pages": sample_pages,
        "text_coverage": round(len(text_pages) / max(1, n), 4),
        "image_coverage": round(len(image_pages) / max(1, n), 4),
        "median_chars": int(med_chars),
        "median_aspect": med_aspect,
        "rotation": max(rotations) if rotations else 0,
        "text_head": samples[0]["text_head"] if samples else "",
        "samples": samples,
        "notes": notes,
        "vision_callback": False,
    }

    if callable(vision):
        try:
            override = vision(dict(profile))
            if isinstance(override, dict):
                applied = []
                for key in ("kind", "spread", "engine", "langs", "confidence", "notes"):
                    if key not in override:
                        continue
                    val = override[key]
                    if key == "kind" and val not in _ALLOWED_KINDS:
                        continue
                    if key == "engine" and val not in _ALLOWED_ENGINES + (None,):
                        continue
                    if key == "spread":
                        val = bool(val)
                    if key == "confidence":
                        if not isinstance(val, (int, float)):
                            continue
                        val = round(max(0.0, min(1.0, float(val))), 3)
                    if key == "langs":
                        val = str(val)
                    if key == "notes":
                        val = [str(x) for x in (val if isinstance(val, (list, tuple)) else [val])]
                    profile[key] = val
                    applied.append(key)
                profile["vision_callback"] = True
                if applied:
                    profile["notes"] = list(profile["notes"]) + (
                        ["vision 回调覆盖: " + ", ".join(applied)])
                if profile.get("kind") == "text_layer":
                    profile["has_text_layer"] = True
            else:
                profile["notes"].append("vision 回调未返回 dict，忽略。")
        except Exception as exc:
            profile["notes"].append(f"vision 回调失败，保留规则结果：{exc}")
    return profile


def needs_ocr(profile: Dict[str, Any]) -> bool:
    """是否至少有一页需要 OCR（mixed 也算）。"""
    return profile.get("kind") in ("scan", "mixed", "unknown") or \
        profile.get("engine") not in (None, "text_layer")
