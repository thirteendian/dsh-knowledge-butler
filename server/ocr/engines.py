"""OCR / text-layer 引擎适配器。

对外只有一个统一入口::

    extract_page(engine, source, langs="en-US", timeout=60, page=None, psm=6)

- ``engine="text_layer"``: ``source`` 是 PDF 路径，用 PyMuPDF ``get_text("dict")``
  取字；可传 ``page`` 指定 1-based 页码。
- ``engine="tesseract"``: ``source`` 是页图路径；子进程调用 tesseract，
  ``--psm 6`` + TSV 输出，坐标由像素归一化到 [0, 1]。
- ``engine="vision"``: ``source`` 是页图路径；子进程调用
  ``server/ocr/baseline/vision_ocr``（macOS Vision），输出
  ``x,y,w,h<TAB>conf<TAB>text``，坐标已是 [0, 1]。整页识别会整段丢行，
  所以按 :func:`vision_band_count` 把页图切成上下几带分别识别再合并。

不可用/超时不会静默降级，分别抛 :class:`EngineUnavailable` /
:class:`PageTimeout` / :class:`EngineFailed`，都带稳定的 ``code``。

本模块只依赖标准库 + PyMuPDF，不依赖项目其他模块。
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import statistics
import struct
import subprocess
import tempfile
import threading
import time
import unicodedata
import difflib
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

DEFAULT_TIMEOUT = 60.0
DEFAULT_LANGS = "en-US"
DEFAULT_PSM = 6

_HERE = os.path.dirname(os.path.abspath(__file__))
BASELINE_DIR = os.path.join(_HERE, "baseline")
VISION_BIN = os.path.join(BASELINE_DIR, "vision_ocr")

TESSERACT_CANDIDATES = (
    os.environ.get("DSH_TESSERACT_BIN", ""),
    "/opt/homebrew/bin/tesseract",
    "/usr/local/bin/tesseract",
    "/usr/bin/tesseract",
)

# 语言名归一：vision 用 BCP-47，tesseract 用 traineddata 前缀。
# key 统一小写（把 _ 当 -），value = (vision, tesseract)。
_LANG_TABLE = {
    "en": ("en-US", "eng"),
    "en-us": ("en-US", "eng"),
    "eng": ("en-US", "eng"),
    "zh": ("zh-Hans", "chi_sim"),
    "zh-hans": ("zh-Hans", "chi_sim"),
    "zh-cn": ("zh-Hans", "chi_sim"),
    "chi-sim": ("zh-Hans", "chi_sim"),
    "chi_sim": ("zh-Hans", "chi_sim"),
    "zh-hant": ("zh-Hant", "chi_tra"),
    "zh-tw": ("zh-Hant", "chi_tra"),
    "chi-tra": ("zh-Hant", "chi_tra"),
    "chi_tra": ("zh-Hant", "chi_tra"),
    "fr": ("fr-FR", "fra"),
    "fr-fr": ("fr-FR", "fra"),
    "fra": ("fr-FR", "fra"),
    "fre": ("fr-FR", "fra"),
    "frm": ("fr-FR", "frm"),
    "de": ("de-DE", "deu"),
    "de-de": ("de-DE", "deu"),
    "deu": ("de-DE", "deu"),
    "ger": ("de-DE", "deu"),
    "it": ("it-IT", "ita"),
    "it-it": ("it-IT", "ita"),
    "ita": ("it-IT", "ita"),
    "la": ("la", "lat"),
    "lat": ("la", "lat"),
    "es": ("es-ES", "spa"),
    "es-es": ("es-ES", "spa"),
    "spa": ("es-ES", "spa"),
    "pt": ("pt-BR", "por"),
    "por": ("pt-BR", "por"),
}

OCR_ENGINES = ("tesseract", "vision")
SUPPORTED_ENGINES = ("auto", "text_layer", "tesseract", "vision", "mixed")


# ---------------------------------------------------------------------------
# 错误
# ---------------------------------------------------------------------------
class EngineError(Exception):
    """引擎层错误基类，带机器可读 code。"""

    code = "engine_error"

    def __init__(self, message: str, detail: Optional[Dict[str, Any]] = None,
                 code: Optional[str] = None):
        super().__init__(message)
        self.message = str(message)
        self.detail = dict(detail or {})
        if code:
            self.code = code

    def as_dict(self) -> Dict[str, Any]:
        return {"code": self.code, "message": self.message, "detail": self.detail}

    def __str__(self) -> str:  # pragma: no cover - 便于日志
        return f"[{self.code}] {self.message}"


class EngineUnavailable(EngineError):
    """引擎不存在、不可执行、语言包缺失等环境问题。"""

    code = "engine_unavailable"


class PageTimeout(EngineError):
    """单页处理超时。"""

    code = "page_timeout"


class EngineFailed(EngineError):
    """引擎已启动但执行失败 / 输出不可解析。"""

    code = "engine_failed"


class PageOutOfRange(EngineError):
    """页码超出 PDF 范围。"""

    code = "page_out_of_range"


# ---------------------------------------------------------------------------
# 文本清洗
# ---------------------------------------------------------------------------
_TEXT_SUBS = {
    "\u00ad": "",      # soft hyphen
    "\u200b": "",      # zero width space
    "\u200c": "",
    "\u200d": "",
    "\ufeff": "",
    "\u2060": "",
}


def norm_text(text: Any) -> str:
    """统一清洗：NFKC、去 PUA/控制符、修 OCR 字距噪声、收敛空白。

    不合并行，行合并由调用方（版面层）负责。
    """
    if not text:
        return ""
    s = unicodedata.normalize("NFKC", str(text))
    for old, new in _TEXT_SUBS.items():
        s = s.replace(old, new)
    # 去掉私用区与替换符；保留 \n \t
    out = []
    for ch in s:
        cat = unicodedata.category(ch)
        if cat == "Co" or ch == "\ufffd":
            continue
        if cat == "Cc" and ch not in "\n\t":
            continue
        out.append(ch)
    s = "".join(out)
    # OCR 常见字距噪声：e • le -> ele
    s = re.sub(r"(?<=\w)[ \t]*[•·][ \t]*(?=\w)", "", s)
    s = re.sub(r"[ \t\u00a0\u2000-\u200a]+", " ", s)
    s = re.sub(r" *\n *", "\n", s)
    return s.strip()


def _is_cjk(ch: str) -> bool:
    if not ch:
        return False
    cp = ord(ch)
    return (0x3400 <= cp <= 0x4DBF) or (0x4E00 <= cp <= 0x9FFF) or \
           (0xF900 <= cp <= 0xFAFF) or (0x3040 <= cp <= 0x30FF) or \
           (0xAC00 <= cp <= 0xD7AF)


# ---------------------------------------------------------------------------
# 路径 / 语言 / 可用性
# ---------------------------------------------------------------------------
def tesseract_path() -> Optional[str]:
    for cand in TESSERACT_CANDIDATES:
        if cand and os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    found = shutil.which("tesseract")
    if found and os.access(found, os.X_OK):
        return found
    return None


def vision_path() -> Optional[str]:
    override = os.environ.get("DSH_VISION_OCR_BIN")
    path = override or VISION_BIN
    if os.path.isfile(path) and os.access(path, os.X_OK):
        return path
    return None


def _split_langs(langs: Any) -> List[str]:
    if not langs:
        return [DEFAULT_LANGS]
    if isinstance(langs, (list, tuple)):
        tokens = [str(x) for x in langs]
    else:
        tokens = re.split(r"[,;]", str(langs))
    out: List[str] = []
    for tok in tokens:
        tok = tok.strip()
        if tok and tok not in out:
            out.append(tok)
    return out or [DEFAULT_LANGS]


def _lang_pair(token: str) -> Tuple[str, str]:
    key = token.strip().lower().replace("_", "-")
    if key in _LANG_TABLE:
        return _LANG_TABLE[key]
    # 未知语言原样保留，交给引擎自己报错
    return token, key


def vision_langs(langs: Any) -> str:
    seen: List[str] = []
    for tok in _split_langs(langs):
        code = _lang_pair(tok)[0]
        if code not in seen:
            seen.append(code)
    return ",".join(seen)


def tesseract_langs(langs: Any) -> str:
    seen: List[str] = []
    for tok in _split_langs(langs):
        code = _lang_pair(tok)[1]
        if code not in seen:
            seen.append(code)
    return "+".join(seen)


def _tessdata_dirs() -> List[str]:
    dirs: List[str] = []
    env = os.environ.get("TESSDATA_PREFIX")
    if env:
        dirs.append(env)
    dirs.extend([
        "/opt/homebrew/share/tessdata",
        "/usr/local/share/tessdata",
        "/usr/share/tessdata",
        "/usr/share/tesseract-ocr/5/tessdata",
        "/usr/share/tesseract-ocr/4.00/tessdata",
    ])
    # Homebrew 的 tesseract-lang 版本目录（可能缺字库，作为候选之一）
    for base in ("/opt/homebrew/Cellar/tesseract-lang", "/usr/local/Cellar/tesseract-lang"):
        try:
            for name in sorted(os.listdir(base)):
                d = os.path.join(base, name, "share", "tessdata")
                if os.path.isdir(d):
                    dirs.append(d)
        except OSError:
            pass
    # 去重且保持顺序
    out: List[str] = []
    for d in dirs:
        if d and d not in out:
            out.append(d)
    return out


def resolve_tessdata_dir(codes: Iterable[str]) -> Optional[str]:
    """找一个包含全部语言文件的 tessdata 目录，避免 TESSDATA_PREFIX 指偏。

    本机上 Homebrew 的 TESSDATA_PREFIX 指向 tesseract-lang 目录却缺 eng，
    但 ``/opt/homebrew/share/tessdata`` 有完整符号链接，因此按文件存在性判断。
    """
    needed = [c for c in codes if c]
    if not needed:
        needed = ["eng"]
    for d in _tessdata_dirs():
        if all(os.path.isfile(os.path.join(d, c + ".traineddata")) for c in needed):
            return d
    return None


def _list_tesseract_langs(binary: str) -> List[str]:
    try:
        r = subprocess.run([binary, "--list-langs"], capture_output=True,
                           text=True, timeout=15)
    except (OSError, subprocess.SubprocessError):
        return []
    lines = (r.stdout or "").splitlines()
    return [ln.strip() for ln in lines[1:] if ln.strip()]


def tesseract_available() -> bool:
    binary = tesseract_path()
    if not binary:
        return False
    return bool(resolve_tessdata_dir(["eng"]) or resolve_tessdata_dir(["fra"]) or
                resolve_tessdata_dir(["chi_sim"]) or _list_tesseract_langs(binary))


def vision_available() -> bool:
    return vision_path() is not None


def engine_available(engine: str) -> bool:
    if engine == "text_layer":
        try:
            import fitz  # noqa: F401
            return True
        except Exception:
            return False
    if engine == "tesseract":
        return tesseract_available()
    if engine == "vision":
        return vision_available()
    return False


def engine_status() -> Dict[str, Dict[str, Any]]:
    """prepare / inventory 用的引擎环境快照（JSON 可序列化）。"""
    tess = tesseract_path()
    vis = vision_path()
    tess_data = None
    if tess:
        tess_data = resolve_tessdata_dir(["eng"])
    return {
        "text_layer": {
            "available": engine_available("text_layer"),
            "path": "PyMuPDF",
            "langs": "n/a",
        },
        "tesseract": {
            "available": bool(tess and (tess_data or _list_tesseract_langs(tess))),
            "path": tess,
            "tessdata_dir": tess_data,
            "langs": sorted(_list_tesseract_langs(tess))[:200] if tess else [],
        },
        "vision": {
            "available": bool(vis),
            "path": vis,
            "langs": "BCP-47 (en-US, zh-Hans, fr-FR, de-DE, it-IT, la, ...)",
        },
    }


def ensure_engine(engine: str) -> None:
    """显式引擎不可用时抛清晰错误，绝不静默降级。"""
    if engine == "text_layer":
        if not engine_available("text_layer"):
            raise EngineUnavailable(
                "PyMuPDF 不可用，无法使用 text_layer 引擎",
                {"engine": engine, "hint": "pip install PyMuPDF"},
            )
        return
    if engine == "tesseract":
        binary = tesseract_path()
        if not binary:
            raise EngineUnavailable(
                "tesseract 未安装或不在 PATH（候选：/opt/homebrew/bin、/usr/local/bin、/usr/bin）",
                {"engine": engine, "env": "DSH_TESSERACT_BIN 可指定路径"},
            )
        if not tesseract_available():
            raise EngineUnavailable(
                "tesseract 已找到但缺 tessdata 语言文件（至少需要 eng/fra/chi_sim 之一）",
                {"engine": engine, "path": binary, "tessdata_candidates": _tessdata_dirs()[:8]},
            )
        return
    if engine == "vision":
        if not vision_available():
            raise EngineUnavailable(
                "macOS Vision OCR 不可用：缺少可执行的 server/ocr/baseline/vision_ocr"
                "（或设置 DSH_VISION_OCR_BIN）",
                {"engine": engine, "expected": VISION_BIN},
            )
        return
    raise EngineError(
        f"未知引擎 {engine!r}；可用：text_layer / tesseract / vision / mixed / auto",
        {"engine": engine}, code="unknown_engine",
    )


# ---------------------------------------------------------------------------
# 子进程辅助
# ---------------------------------------------------------------------------
_ACTIVE = set()
_ACTIVE_LOCK = threading.Lock()


def cancel_active() -> int:
    """终止当前所有取字子进程（OCR 取消 / daemon 退出时调用）。"""
    with _ACTIVE_LOCK:
        procs = list(_ACTIVE)
    for proc in procs:
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except (OSError, ProcessLookupError):
            pass

    def force():
        time.sleep(2.0)
        for proc in procs:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except (OSError, ProcessLookupError):
                pass

    if procs:
        threading.Thread(target=force, name="kb-ocr-kill", daemon=True).start()
    return len(procs)


def _run(argv: Sequence[str], timeout: float, engine: str,
         env: Optional[Dict[str, str]] = None) -> subprocess.CompletedProcess:
    if timeout is None or timeout <= 0:
        timeout = DEFAULT_TIMEOUT
    try:
        proc = subprocess.Popen(
            list(argv),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
            start_new_session=True,
        )
    except FileNotFoundError as exc:
        raise EngineUnavailable(
            f"{engine} 可执行文件不存在: {argv[0]}",
            {"engine": engine, "path": argv[0]},
        ) from exc
    except OSError as exc:
        raise EngineFailed(
            f"{engine} 启动失败: {exc}",
            {"engine": engine, "errno": getattr(exc, "errno", None)},
        ) from exc
    with _ACTIVE_LOCK:
        _ACTIVE.add(proc)
    try:
        try:
            out, err = proc.communicate(timeout=float(timeout))
        except subprocess.TimeoutExpired as exc:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except (OSError, ProcessLookupError):
                pass
            out, err = proc.communicate()
            raise PageTimeout(
                f"{engine} 单页处理超时（>{timeout:g}s）",
                {"engine": engine, "timeout": timeout, "cmd": list(argv)[:3]},
            ) from exc
        return subprocess.CompletedProcess(list(argv), proc.returncode, out, err)
    finally:
        with _ACTIVE_LOCK:
            _ACTIVE.discard(proc)


def _tail(text: Optional[str], limit: int = 400) -> str:
    s = (text or "").strip()
    return s[-limit:]


# ---------------------------------------------------------------------------
# 图片尺寸（tesseract 坐标归一化用）
# ---------------------------------------------------------------------------
def image_size(path: str) -> Tuple[int, int]:
    """读 PNG/JPEG 头部取宽高；其他格式退化到 PyMuPDF。"""
    try:
        with open(path, "rb") as f:
            head = f.read(33)
        if len(head) >= 24 and head[:8] == b"\x89PNG\r\n\x1a\n":
            return struct.unpack(">II", head[16:24])
        if len(head) >= 4 and head[:2] == b"\xff\xd8":
            with open(path, "rb") as f:
                data = f.read(200000)
            i = 2
            while i + 9 < len(data):
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                              0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h, w = struct.unpack(">HH", data[i + 5:i + 9])
                    return w, h
                seg = struct.unpack(">H", data[i + 2:i + 4])[0]
                i += 2 + seg
    except (OSError, struct.error):
        pass
    try:
        import fitz
        pix = fitz.Pixmap(path)
        return pix.width, pix.height
    except Exception as exc:  # pragma: no cover - 极端输入
        raise EngineFailed(f"无法读取图片尺寸: {path}", {"path": path}) from exc


def _bbox_line(x: float, y: float, w: float, h: float, text: str,
               conf: float, size: float = 0.0) -> Dict[str, Any]:
    return {
        "text": text,
        "x": max(0.0, min(1.0, float(x))),
        "y": max(0.0, min(1.0, float(y))),
        "w": max(0.0, min(1.0, float(w))),
        "h": max(0.0, min(1.0, float(h))),
        "conf": round(float(conf), 3),
        "size": round(float(size), 5),
    }


# ---------------------------------------------------------------------------
# text layer
# ---------------------------------------------------------------------------
#
# 文本层“版面是否可信”的判据。
#
# JSTOR 一类扫描件的隐藏 OCR 文字层是按另一个版心排的：实测
# Serebrennikov《From Partimento Fugue to Thoroughbass Fugue》页盒宽
# 468pt，正文行却排到 x≈1400pt。PyMuPDF 默认 clip=页盒，落在页外的字
# 整行消失，取字结果看上去“有字、不乱码”，实际每隔一行少一行（第 4 页
# 页内只有 345 字符，页外 2586 字符）。字符数、bad_ratio 都看不出来，
# 只有 bbox 溢出是可靠信号。
TEXT_CLIP_PAD = 5000.0    # 取字范围在页面盒外再扩多少 pt
TEXT_FIT_MARGIN = 0.02    # 允许的出血（占页宽/页高比例）
TEXT_FIT_MAX = 0.02       # 页外字符比例超过 2% → 该页文本层不可用
TEXT_LAYOUT = "fit-v1"    # 判据版本，进缓存键；改判据要跟着改


def _text_box(pg):
    """页面可见范围，用 CropBox（未旋转坐标，与取字 bbox 同一套坐标）。

    ``pg.rect`` 是已按 rotation 转过的可见矩形，而 ``get_text`` 的 bbox 在
    未旋转坐标里，两者不能混用；CropBox 正好是“印出来能看见”的范围。
    """
    import fitz
    box = fitz.Rect(pg.cropbox)
    if box.is_empty or box.is_infinite:
        box = fitz.Rect(pg.mediabox)
    if box.is_empty or box.is_infinite:
        box = fitz.Rect(pg.rect)
    return box


def _text_clip(pg):
    """取字范围：可见范围向外扩 TEXT_CLIP_PAD，页外的字也要取到。"""
    import fitz
    box = _text_box(pg)
    return fitz.Rect(box.x0 - TEXT_CLIP_PAD, box.y0 - TEXT_CLIP_PAD,
                     box.x1 + TEXT_CLIP_PAD, box.y1 + TEXT_CLIP_PAD)


def text_extract_dict(pg) -> Dict[str, Any]:
    """取整页文本 dict，含落在页面盒之外的字符。"""
    return pg.get_text("dict", clip=_text_clip(pg))


def text_fit_counts(pg, raw: Optional[Dict[str, Any]] = None) -> Tuple[int, int]:
    """(全部字符数, 落在页面盒之外的字符数)，空白不计。"""
    if raw is None:
        raw = text_extract_dict(pg)
    box = _text_box(pg)
    mx = TEXT_FIT_MARGIN * max(1.0, float(box.width or 1.0))
    my = TEXT_FIT_MARGIN * max(1.0, float(box.height or 1.0))
    total = 0
    outside = 0
    for block in raw.get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                text = str(span.get("text", ""))
                n = sum(1 for ch in text if not ch.isspace())
                if not n:
                    continue
                total += n
                bbox = span.get("bbox") or (0.0, 0.0, 0.0, 0.0)
                x0, y0, x1, y1 = [float(v) for v in bbox]
                if (x1 > box.x1 + mx or x0 < box.x0 - mx
                        or y1 > box.y1 + my or y0 < box.y0 - my):
                    outside += n
    return total, outside


def text_layout_overflow(pg, raw: Optional[Dict[str, Any]] = None) -> float:
    """页外字符占全部字符的比例（0..1）。

    超过 :data:`TEXT_FIT_MAX` 说明这一页的文本层与页面几何不匹配，按页
    取字会整行丢字，必须改走 OCR。
    """
    total, outside = text_fit_counts(pg, raw)
    return round(outside / total, 4) if total else 0.0


def _text_layer_page(pdf_path: str, page: int,
                     doc=None) -> Dict[str, Any]:
    t0 = time.time()
    try:
        import fitz
    except Exception as exc:  # pragma: no cover
        raise EngineUnavailable("PyMuPDF 不可用", {"engine": "text_layer"}) from exc

    owns = doc is None
    try:
        if owns:
            doc = fitz.open(pdf_path)
    except Exception as exc:
        raise EngineFailed(f"无法打开 PDF: {pdf_path}", {"path": pdf_path}) from exc
    try:
        if page is None:
            raise EngineError("text_layer 需要 page 参数（1-based）",
                              {"engine": "text_layer"}, code="page_required")
        if page < 1 or page > doc.page_count:
            raise PageOutOfRange(
                f"页码 {page} 超出范围（该 PDF 共 {doc.page_count} 页）",
                {"engine": "text_layer", "page": page, "pdf_pages": doc.page_count},
            )
        pg = doc[page - 1]
        width = float(pg.rect.width or 1.0)
        height = float(pg.rect.height or 1.0)
        rotation = int(pg.rotation or 0)
        raw = text_extract_dict(pg)
        lines: List[Dict[str, Any]] = []
        for block in raw.get("blocks", []):
            if block.get("type") != 0:
                continue
            for line in block.get("lines", []):
                spans = line.get("spans", [])
                text = norm_text("".join(str(s.get("text", "")) for s in spans))
                if not text:
                    continue
                bbox = line.get("bbox") or (0, 0, 0, 0)
                x0, y0, x1, y1 = [float(v) for v in bbox]
                sizes = [float(s.get("size", 0) or 0) for s in spans]
                size = (max(sizes) if sizes else 0.0) / height
                lines.append(_bbox_line(x0 / width, y0 / height,
                                        (x1 - x0) / width, (y1 - y0) / height,
                                        text, 1.0, size))
        lines.sort(key=lambda l: (round(l["y"], 4), round(l["x"], 4)))
        text = "\n".join(l["text"] for l in lines)
        return {
            "engine": "text_layer",
            "page": page,
            "text": text,
            "lines": lines,
            "confidence": 1.0 if text.strip() else 0.0,
            "ms": int((time.time() - t0) * 1000),
            "page_size": [round(width, 2), round(height, 2)],
            "rotation": rotation,
            "layout_overflow": text_layout_overflow(pg, raw),
        }
    finally:
        if owns:
            doc.close()


# ---------------------------------------------------------------------------
# vision（macOS Vision，baseline/vision_ocr）
# ---------------------------------------------------------------------------
#
# 整页交给 Vision 时，版面模型会把成段正文判进同一块而整段丢行：实测
# Serebrennikov《From Partimento Fugue to Thoroughbass Fugue》第 2 页两段
# 脚注全丢、第 7 页一段 7 行正文只读出 2 行，第 16 页页底脚注同样只剩一半
# （250/300/400 dpi 全页都一样丢，所以不是分辨率问题）。把同一页图纵切成
# 几带分别识别，丢行基本消失：整本 24 页从约 40.2k 字符涨到 43.5k 字符，
# 另有 52 行是整页识别完全没读到的。
#
# 带之间留 VISION_BAND_OVERLAP 的重叠，每行按「行中心落在哪个带的核心区」
# 归属唯一一个带：既不重复，也不会被带边界切断。
VISION_BAND_PX = 1100        # 每带目标高度（像素）
VISION_BAND_MAX = 4          # 单页最多切几带
VISION_BAND_OVERLAP = 0.05   # 相邻带重叠（占页高比例）
VISION_LAYOUT = "bands-v2"   # 版面算法版本，进缓存键，改算法要跟着改


def vision_band_count(height: int) -> int:
    """按页图高度决定切几带；矮页（整页图版、单行切片）不切。"""
    try:
        h = int(height or 0)
    except (TypeError, ValueError):
        return 1
    if h < int(VISION_BAND_PX * 1.3):
        return 1
    return max(2, min(VISION_BAND_MAX,
                      (h + VISION_BAND_PX - 1) // VISION_BAND_PX))


def _crop_image(src: str, dst: str, y0: float, y1: float) -> None:
    """把页图按页高比例 ``[y0, y1]`` 纵向裁下来写入 ``dst``（像素 1:1）。"""
    try:
        import fitz
    except Exception as exc:  # pragma: no cover - 环境缺库
        raise EngineUnavailable("PyMuPDF 不可用", {"engine": "vision"}) from exc
    try:
        doc = fitz.open(src)
    except Exception as exc:
        raise EngineFailed(f"无法打开页图: {src}", {"path": src}) from exc
    try:
        if doc.page_count < 1:
            raise EngineFailed(f"页图没有页面: {src}", {"path": src})
        page = doc[0]
        rect = page.rect
        if not rect.width or not rect.height:
            raise EngineFailed(f"页图尺寸为 0: {src}", {"path": src})
        width, height = image_size(src)
        zooms = [float(v) / float(d)
                 for v, d in ((width, rect.width), (height, rect.height)) if d]
        zoom = min(zooms) if zooms and min(zooms) > 0 else 1.0
        clip = fitz.Rect(rect.x0, rect.y0 + float(y0) * rect.height,
                         rect.x1, rect.y0 + float(y1) * rect.height)
        pix = page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=clip)
        pix.save(dst)
        del pix
    except EngineError:
        raise
    except Exception as exc:
        raise EngineFailed(f"裁图失败: {exc}",
                           {"path": src, "y0": y0, "y1": y1}) from exc
    finally:
        doc.close()


def _vision_ocr_image(image_path: str, langs: Any,
                      timeout: float) -> Tuple[List[Dict[str, Any]], int]:
    """跑一次 vision_ocr，返回 (行列表, 毫秒)。"""
    binary = vision_path()
    ensure_engine("vision")
    t0 = time.time()
    lang_arg = vision_langs(langs)
    r = _run([binary, image_path, lang_arg], timeout, "vision")
    if r.returncode != 0:
        raise EngineFailed(
            f"vision_ocr 失败（rc={r.returncode}）: {_tail(r.stderr)}",
            {"engine": "vision", "rc": r.returncode, "stderr": _tail(r.stderr)},
        )
    lines: List[Dict[str, Any]] = []
    for raw_line in (r.stdout or "").splitlines():
        if not raw_line.strip():
            continue
        parts = raw_line.split("\t", 2)
        if len(parts) < 3:
            continue
        box, conf, text = parts[0].strip(), parts[1].strip(), norm_text(parts[2])
        if not text:
            continue
        try:
            x, y, w, h = [float(v) for v in box.split(",")]
        except ValueError:
            continue
        try:
            c = float(conf)
        except ValueError:
            c = 0.0
        if c > 1.0:
            c = c / 100.0
        lines.append(_bbox_line(x, y, w, h, text, max(0.0, min(1.0, c))))
    return lines, int((time.time() - t0) * 1000)


def _dedupe_overlapping(lines: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """丢掉「同一条正文行被相邻两带各读一次」的重复结果。

    切带时相邻带共享 :data:`VISION_BAND_OVERLAP` 的重叠。一行正好压在带边界
    上时，两条带都会读到它，而裁切让两边输出的框略有偏移，两个框的中心于是
    各自落进自己的核心区，合并后留下两份（实测 Bach Essay p.10/p.40 同文同
    位置各留一行）。

    只在两行几乎完全重合、且文字相同或高度相似时才判重：文字不同就两行都
    留，宁可留一条噪声，也不吃掉正文。
    """
    keep: List[Dict[str, Any]] = []
    order = sorted(lines, key=lambda l: (-len(l.get("text") or ""),
                                         -float(l.get("conf") or 0.0)))
    for line in order:
        text = (line.get("text") or "").strip().lower()
        dup = False
        for kept in keep:
            hmin = min(float(kept.get("h") or 0.0),
                       float(line.get("h") or 0.0)) or 0.01
            wmin = min(float(kept.get("w") or 0.0),
                       float(line.get("w") or 0.0)) or 0.01
            oy = (min(float(kept["y"]) + float(kept["h"]),
                      float(line["y"]) + float(line["h"]))
                  - max(float(kept["y"]), float(line["y"])))
            if oy < 0.7 * hmin:
                continue
            ox = (min(float(kept["x"]) + float(kept["w"]),
                      float(line["x"]) + float(line["w"]))
                  - max(float(kept["x"]), float(line["x"])))
            if ox < 0.6 * wmin:
                continue
            other = (kept.get("text") or "").strip().lower()
            if text == other:
                dup = True
                break
            if difflib.SequenceMatcher(None, text, other).ratio() >= 0.78:
                dup = True
                break
        if not dup:
            keep.append(line)
    return keep


def _vision_result(lines: List[Dict[str, Any]], ms: int,
                   **extra: Any) -> Dict[str, Any]:
    lines = _dedupe_overlapping(lines)
    lines.sort(key=lambda l: (round(l["y"], 4), round(l["x"], 4)))
    text = "\n".join(l["text"] for l in lines)
    confs = [l["conf"] for l in lines if l["conf"] > 0]
    out: Dict[str, Any] = {
        "engine": "vision",
        "page": None,
        "text": text,
        "lines": lines,
        "confidence": round(statistics.mean(confs), 3) if confs else 0.0,
        "ms": int(ms),
    }
    out.update(extra)
    return out


def _vision_page(image_path: str, langs: Any, timeout: float) -> Dict[str, Any]:
    """整页识别（不切带）；``extract_page`` 只在矮页上走这里。"""
    lines, ms = _vision_ocr_image(image_path, langs, timeout)
    return _vision_result(lines, ms, bands=1)


def _vision_bands(image_path: str, langs: Any, timeout: float) -> Dict[str, Any]:
    """把页图纵切成若干带分别识别，再按带核心区合并成整页结果。"""
    bands = vision_band_count(image_size(image_path)[1])
    t0 = time.time()
    workdir = tempfile.mkdtemp(prefix="ocr-vision-")
    merged: List[Dict[str, Any]] = []
    try:
        for i in range(bands):
            core0, core1 = i / bands, (i + 1) / bands
            y0 = max(0.0, core0 - VISION_BAND_OVERLAP)
            y1 = min(1.0, core1 + VISION_BAND_OVERLAP)
            span = y1 - y0
            if span <= 0:
                continue
            crop_path = os.path.join(workdir, "band%d.png" % i)
            _crop_image(image_path, crop_path, y0, y1)
            part = _vision_page(crop_path, langs, timeout)
            for line in part.get("lines") or []:
                y = y0 + float(line.get("y") or 0.0) * span
                h = float(line.get("h") or 0.0) * span
                centre = y + h / 2.0
                if not (core0 <= centre < core1):
                    continue
                merged.append({
                    "text": line["text"],
                    "x": line["x"],
                    "y": min(1.0, max(0.0, y)),
                    "w": line["w"],
                    "h": min(1.0, max(0.0, h)),
                    "conf": line["conf"],
                    "size": line.get("size") or 0.0,
                })
    except EngineUnavailable:
        raise
    except EngineError as exc:
        # 某一带识别失败就退回整页：宁可丢几行，也不要整页失败。
        fallback = _vision_page(image_path, langs, timeout)
        fallback["bands"] = bands
        fallback["band_fallback"] = True
        fallback["error"] = str(exc)
        fallback["ms"] = int((time.time() - t0) * 1000)
        return fallback
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
    return _vision_result(merged, int((time.time() - t0) * 1000), bands=bands)


# ---------------------------------------------------------------------------
# tesseract
# ---------------------------------------------------------------------------
def _tess_parse_tsv(tsv: str, width: int, height: int) -> Tuple[List[Dict[str, Any]], List[float]]:
    groups: Dict[Tuple[str, str, str], List[Tuple[int, int, int, int, str, float]]] = {}
    for idx, raw in enumerate(tsv.splitlines()):
        if idx == 0 or not raw.strip():
            continue
        cols = raw.split("\t")
        if len(cols) < 12:
            continue
        try:
            page_num = int(cols[1])
            block_num = cols[2]
            par_num = cols[3]
            line_num = cols[4]
            left = int(cols[6])
            top = int(cols[7])
            w = int(cols[8])
            h = int(cols[9])
            conf = float(cols[10])
        except ValueError:
            continue
        if page_num <= 0:
            continue
        text = norm_text(cols[11])
        if not text:
            continue
        key = (block_num, par_num, line_num)
        groups.setdefault(key, []).append((left, top, w, h, text, conf))

    lines: List[Dict[str, Any]] = []
    for words in groups.values():
        words.sort(key=lambda w: w[0])
        texts: List[str] = []
        confs: List[float] = []
        x0 = min(w[0] for w in words)
        y0 = min(w[1] for w in words)
        x1 = max(w[0] + w[2] for w in words)
        y1 = max(w[1] + w[3] for w in words)
        for left, top, w, h, text, conf in words:
            if texts and not (_is_cjk(texts[-1][-1:]) or _is_cjk(text[:1])):
                texts.append(" ")
            texts.append(text)
            if conf >= 0:
                confs.append(conf / 100.0)
        line_text = norm_text("".join(texts))
        if not line_text:
            continue
        lines.append(_bbox_line(x0 / width, y0 / height,
                                (x1 - x0) / width, (y1 - y0) / height,
                                line_text, statistics.mean(confs) if confs else 0.0,
                                (y1 - y0) / height))
    lines.sort(key=lambda l: (round(l["y"], 4), round(l["x"], 4)))
    return lines, [l["conf"] for l in lines]


def _tesseract_page(image_path: str, langs: Any, timeout: float,
                    psm: int = DEFAULT_PSM) -> Dict[str, Any]:
    binary = tesseract_path()
    if not binary:
        raise EngineUnavailable("tesseract 未安装或不可执行",
                                {"engine": "tesseract"})
    codes = tesseract_langs(langs)
    code_list = [c for c in codes.split("+") if c]
    tessdata = resolve_tessdata_dir(code_list)
    if tessdata is None:
        listed = set(_list_tesseract_langs(binary))
        missing = [c for c in code_list if c not in listed]
        if missing:
            raise EngineUnavailable(
                f"tesseract 缺少语言包: {','.join(missing)}",
                {"engine": "tesseract", "missing": missing,
                 "candidates": _tessdata_dirs()[:8]},
            )
        tessdata = None  # 交给 tesseract 自己找

    t0 = time.time()
    outdir = None
    try:
        import tempfile
        outdir = tempfile.mkdtemp(prefix=".ocr-tess-", dir=os.path.dirname(os.path.abspath(image_path)))
        base = os.path.join(outdir, "out")
        argv = [binary, image_path, base, "-l", codes,
                "--psm", str(int(psm)), "-c", "tessedit_create_tsv=1"]
        if tessdata:
            argv[1:1] = ["--tessdata-dir", tessdata]
        env = dict(os.environ)
        if tessdata:
            env["TESSDATA_PREFIX"] = tessdata
        r = _run(argv, timeout, "tesseract", env=env)
        tsv_path = base + ".tsv"
        if r.returncode != 0:
            raise EngineFailed(
                f"tesseract 失败（rc={r.returncode}）: {_tail(r.stderr)}",
                {"engine": "tesseract", "rc": r.returncode,
                 "langs": codes, "stderr": _tail(r.stderr)},
            )
        if not os.path.isfile(tsv_path):
            raise EngineFailed(
                "tesseract 未生成 TSV 输出",
                {"engine": "tesseract", "langs": codes, "stderr": _tail(r.stderr)},
            )
        with open(tsv_path, "r", encoding="utf-8", errors="replace") as f:
            tsv = f.read()
        width, height = image_size(image_path)
        lines, confs = _tess_parse_tsv(tsv, width, height)
        text = "\n".join(l["text"] for l in lines)
        return {
            "engine": "tesseract",
            "page": None,
            "text": text,
            "lines": lines,
            "confidence": round(statistics.mean(confs), 3) if confs else 0.0,
            "ms": int((time.time() - t0) * 1000),
            "langs": codes,
            "tessdata_dir": tessdata,
        }
    finally:
        if outdir:
            shutil.rmtree(outdir, ignore_errors=True)


# ---------------------------------------------------------------------------
# 统一入口
# ---------------------------------------------------------------------------
def extract_page(engine: str, source: str, langs: Any = DEFAULT_LANGS,
                 timeout: float = DEFAULT_TIMEOUT, page: Optional[int] = None,
                 psm: int = DEFAULT_PSM, doc=None) -> Dict[str, Any]:
    """按引擎抽取一页。

    Parameters
    ----------
    engine: ``text_layer`` | ``tesseract`` | ``vision``
    source: text_layer 传 PDF 路径；tesseract/vision 传页图路径
    langs:  逗号分隔的统一语言名（en-US / zh-Hans / fr-FR / la ...）
    page:   text_layer 必填，1-based
    doc:    可选已打开的 PyMuPDF Document（Run 复用，避免反复 open）
    """
    name = str(engine or "").strip().lower()
    if name == "text_layer":
        return _text_layer_page(source, page, doc=doc)
    if name == "tesseract":
        return _tesseract_page(source, langs, timeout, psm=psm)
    if name == "vision":
        # 整页识别会整段丢行，高页切成几带分别识别（见 vision 段的说明）。
        try:
            bands = vision_band_count(image_size(source)[1])
        except EngineError:
            bands = 1
        if bands > 1:
            return _vision_bands(source, langs, timeout)
        return _vision_page(source, langs, timeout)
    raise EngineError(
        f"未知引擎 {engine!r}；extract_page 只接受 text_layer / tesseract / vision",
        {"engine": engine}, code="unknown_engine",
    )


def params_hash_payload(engine: str, langs: Any, dpi: int, psm: int,
                        extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """缓存参数指纹的规范载荷（排序后交给 page_cache.params_hash）。"""
    payload: Dict[str, Any] = {
        "engine": engine,
        "langs": vision_langs(langs) if engine == "vision" else
                 (tesseract_langs(langs) if engine == "tesseract" else "n/a"),
        "dpi": int(dpi),
        "psm": int(psm),
    }
    if extra:
        payload["extra"] = extra
    return payload
