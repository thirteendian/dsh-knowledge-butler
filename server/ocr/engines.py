"""OCR / text-layer 引擎适配器。

对外只有一个统一入口::

    extract_page(engine, source, langs="en-US", timeout=60, page=None, psm=6)

- ``engine="text_layer"``: ``source`` 是 PDF 路径，用 PyMuPDF ``get_text("dict")``
  取字；可传 ``page`` 指定 1-based 页码。
- ``engine="tesseract"``: ``source`` 是页图路径；子进程调用 tesseract，
  ``--psm 6`` + TSV 输出，坐标由像素归一化到 [0, 1]。
- ``engine="vision"``: ``source`` 是页图路径；子进程调用
  ``server/ocr/baseline/vision_ocr``（macOS Vision），输出
  ``x,y,w,h<TAB>conf<TAB>text``，坐标已是 [0, 1]。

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
import threading
import time
import unicodedata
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
        raw = pg.get_text("dict")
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
        }
    finally:
        if owns:
            doc.close()


# ---------------------------------------------------------------------------
# vision（macOS Vision，baseline/vision_ocr）
# ---------------------------------------------------------------------------
def _vision_page(image_path: str, langs: Any, timeout: float) -> Dict[str, Any]:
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
    lines.sort(key=lambda l: (round(l["y"], 4), round(l["x"], 4)))
    text = "\n".join(l["text"] for l in lines)
    confs = [l["conf"] for l in lines if l["conf"] > 0]
    return {
        "engine": "vision",
        "page": None,
        "text": text,
        "lines": lines,
        "confidence": round(statistics.mean(confs), 3) if confs else 0.0,
        "ms": int((time.time() - t0) * 1000),
    }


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
