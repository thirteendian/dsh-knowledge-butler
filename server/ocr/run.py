"""``server.ocr.Run``：可缓存、可断点续跑的单书 OCR 流水线。

Host 层只依赖这一个类（契约见 ``docs/PLAN-P12-P18.md`` §3.7）::

    run = Run(collection, pdf_path, run_dir, engine="auto")
    prep = run.prepare()                    # P0：清点 + profile + 默认 plan
    plan = prep["plan"]                     # Host 可编辑并确认
    s = run.sample(plan, pages=[1, 2, 40])  # P4/P5 抽样复核
    run.batch(plan, on_progress)            # 逐页；缓存命中自动跳过
    asm = run.assemble(plan)                # 产出 book.md（与 kb/books 一致）
    qa = run.qa()                           # P7 六项
    info = run.resume_info()                # 任意时刻：已完成页 + 下一步

设计约束：
- **plan 是纯 JSON**：不含函数/路径对象；同一 plan 可在新进程重跑。
- **每页缓存**：``run_dir/pages/NNNN.json.gz``，键含 PDF sha256 / 页 / 计划引擎 /
  参数指纹；参数或原件变了不会误命中。
- **断点续跑**：``batch`` 每页落盘后再回调；进程中断后重跑只补缺页。
- **不做 agent 迭代**：所有需要判断的地方（确认 profile、红页标记、修规则）
  都留给 Host；本模块只做确定性抽取与组稿。
- 单页图渲染后立即交给引擎并删除；只有抽页/失败页留在 ``run_dir/images``。
"""

from __future__ import annotations

import json
import os
import re
import statistics
import time
import unicodedata
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

try:
    import fitz  # type: ignore
except Exception:  # pragma: no cover
    fitz = None

from . import engines
from . import profile as profile_mod
from . import qa as qa_mod
from .page_cache import (
    PageCache,
    atomic_write_json,
    atomic_write_text,
    params_hash as compute_params_hash,
    read_json,
    sha256_file,
    utc_now,
)

PAGE_MARKER_FORMAT = "〔p.{bp}〕"
PAGE_MARKER_UNKNOWN = "〔p.??/pdf.{pdf}〕"

# 页脚/页眉中的页码：3 / p.3 / [p.3] / 〔p.3〕
PAGE_NUM_RE = re.compile(r"^[〔\[]?\s*(?:p\.?\s*)?(\d{1,4})\s*[〕\]]?$", re.IGNORECASE)

CAPTION_RE = re.compile(
    r"^(EXS?\.|EX\.|EXAMPLES?|EXAMPLE|Examples?|Example|Ex\.|FIGURES?|FIGURE|"
    r"Figures?|Figure|Fig\.|ESEMPIO|Esempio|Beispiel|Beyspiel|Exempel|Figur|"
    r"Tavola|Tableau|Planche|谱例|No\.)\s*"
    r"([0-9]+(?:\s*[.\-–]\s*[0-9]+)?|[IVXLC]+(?:\s*[.\-–]\s*[0-9]+)?|I[oO])([a-zA-Z])?",
    re.IGNORECASE,
)

SENT_END_RE = re.compile(r"[.!?。！？；;:：]\s*$")
TERMINAL_PUNCT_RE = re.compile(r"[.!?。！？；;:：,，]\s*$")

# 页码里被 OCR 读成同形字母的数字：31б -> 316、l0 -> 10、1O -> 10。
# 只在「整行几乎全是数字/同形字母」的页眉页脚短行上做替换，不动正文。
DIGIT_LOOKALIKE = {
    "б": "6", "Б": "6", "b": "6", "O": "0", "o": "0", "О": "0", "о": "0",
    "З": "3", "з": "3", "l": "1", "I": "1", "|": "1", "｜": "1",
    "S": "5", "s": "5", "B": "8", "g": "9", "q": "9", "Z": "2", "z": "2",
}


def folio_digits(text: str) -> Optional[str]:
    """把页眉/页脚里形如页码的短行归一成阿拉伯数字，否则返回 None。

    只接受长度 ≤6、至少含一个真数字、其余全是数字或同形字母的整行，
    避免把正文词（如 "So" / "B 12" 之外的东西）当页码。
    """
    s = str(text or "").strip()
    if not s or len(s) > 6 or len(s) < 2:
        return None
    if re.fullmatch(r"[IVXLCDM]{2,}", s):
        # 纯罗马数字（II / III）留给罗马页码路径，别被 I->1 拆成 11/111
        return None
    if not any(ch.isdigit() for ch in s):
        return None
    mapped = "".join(DIGIT_LOOKALIKE.get(ch, ch) for ch in s)
    return mapped if mapped.isdigit() else None


# 页码两端的装饰：reber 的 "- 46 -"、paisiello 的 "39."、扫描件的 "· 12 ·"。
# 只剥「整行除数字外只剩装饰」的短行；正文行剥完仍有字母，走不到页码路径。
FOLIO_EDGE_RE = re.compile(
    r"^[\s\-–—−_.·•*|~=:：,，;；'’`\"()\[\]〔〕<>《》]+"
    r"|[\s\-–—−_.·•*|~=:：,，;；'’`\"()\[\]〔〕<>《》]+$")


def folio_core(text: str) -> str:
    """剥掉页码两端的装饰符，返回页码主体（不判断合法性）。"""
    s = FOLIO_EDGE_RE.sub("", str(text or "").strip())
    return s.strip()


# 同页左右两栏对照本（意/英、英/法）的栏缝。栏缝位置因书而异：insanguine
# 在 0.50，fenaroli_book3 两栏挤在左侧（意 0.045 / 英 0.364），所以按「行首
# 聚成两簇、两簇纵向平行」来判，而不是猜固定中点。整行横跨版心的本子
# （paisiello 的逐行双语、单栏正文）只有一簇行首，不会被切栏。
_COLUMN_MIN_GAP = 0.04         # 行首聚类粒度：同栏行首抖动远小于此
_COLUMN_MIN_LINES = 4          # 每栏至少 4 行正文
_COLUMN_MIN_TEXT_WIDTH = 0.05  # 「正文行」的最小宽度，挡掉谱面小格/装饰
_COLUMN_MAX_START_SPREAD = 0.08  # 同一栏的行首要不齐也不算一栏
_COLUMN_MAX_WIDTH = 0.60       # 栏宽中位数上限：太宽不是分栏
_COLUMN_MIN_SPAN = 0.25        # 每栏都要纵向铺开，不是并列的两块标签
_COLUMN_MIN_PARALLEL = 3       # 至少 3 个高度上两栏同时有行（平行对照）


def _column_span(lines: Sequence[Dict[str, Any]]) -> float:
    ys = [float(l.get("y") or 0.0) for l in lines]
    hs = [float(l.get("h") or 0.0) for l in lines]
    if not ys:
        return 0.0
    return max(y + h for y, h in zip(ys, hs)) - min(ys)


def _percentile(values: Sequence[float], q: float) -> float:
    """最近秩分位数；空序列返回 0.0（只用于版面几何，不需要插值）。"""
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = int(round(q * (len(ordered) - 1)))
    return ordered[min(len(ordered) - 1, max(0, idx))]


def column_gutter(lines: Sequence[Dict[str, Any]]) -> Optional[float]:
    """单页两栏版式的栏缝位置；不是两栏返回 None。

    判据：正文行（宽 ≥0.05）的行首聚成两簇，每簇 ≥4 行、行首够齐、栏宽
    中位数 ≤0.60、纵向各铺开 ≥0.25，且有 ≥3 个高度上两栏同时有行（平行
    对照本的特征）。返回左栏右缘与右栏左缘的中点；两栏横向重叠则返回 None。
    """
    usable = [l for l in (lines or [])
              if float(l.get("w") or 0.0) >= _COLUMN_MIN_TEXT_WIDTH]
    if len(usable) < 2 * _COLUMN_MIN_LINES:
        return None
    ordered = sorted(usable, key=lambda l: float(l.get("x") or 0.0))
    clusters: List[List[Dict[str, Any]]] = [[ordered[0]]]
    for line in ordered[1:]:
        prev_x = float(clusters[-1][-1].get("x") or 0.0)
        if float(line.get("x") or 0.0) - prev_x <= _COLUMN_MIN_GAP:
            clusters[-1].append(line)
        else:
            clusters.append([line])
    clusters = [c for c in clusters if len(c) >= _COLUMN_MIN_LINES]
    if len(clusters) < 2:
        return None

    def ok(col: List[Dict[str, Any]]) -> bool:
        starts = [float(l.get("x") or 0.0) for l in col]
        if _percentile(starts, 0.9) - _percentile(starts, 0.1) > \
                _COLUMN_MAX_START_SPREAD:
            return False
        if statistics.median([float(l.get("w") or 0.0) for l in col]) > \
                _COLUMN_MAX_WIDTH:
            return False
        return _column_span(col) >= _COLUMN_MIN_SPAN

    best: Optional[Tuple[int, List[Dict[str, Any]], List[Dict[str, Any]]]] = None
    for i, left in enumerate(clusters):
        if not ok(left):
            continue
        for right in clusters[i + 1:]:
            if not ok(right):
                continue
            line_ys = [float(l.get("y") or 0.0) for l in left]
            right_ys = [float(l.get("y") or 0.0) for l in right]
            parallel = sum(
                1 for y in line_ys
                if any(abs(ry - y) <= 0.02 for ry in right_ys))
            if parallel < _COLUMN_MIN_PARALLEL:
                continue
            score = min(len(left), len(right))
            if best is None or score > best[0]:
                best = (score, left, right)
    if best is None:
        return None
    left, right = best[1], best[2]
    left_end = _percentile(
        [float(l.get("x") or 0.0) + float(l.get("w") or 0.0) for l in left], 0.9)
    right_start = _percentile([float(l.get("x") or 0.0) for l in right], 0.1)
    if left_end >= right_start - 0.005:
        # 两栏横向重叠（行框互相压进对方栏），切不干净就不切。
        return None
    return (left_end + right_start) / 2.0


ROMAN = {
    "I": 1, "II": 2, "III": 3, "IV": 4, "V": 5, "VI": 6, "VII": 7,
    "VIII": 8, "IX": 9, "X": 10, "XI": 11, "XII": 12, "XIII": 13,
    "XIV": 14, "XV": 15, "XVI": 16, "XVII": 17, "XVIII": 18,
    "XIX": 19, "XX": 20, "XXI": 21, "XXII": 22, "XXIII": 23,
    "XXIV": 24, "XXV": 25, "XXVI": 26, "XXVII": 27, "XXVIII": 28,
    "XXIX": 29, "XXX": 30, "XXXI": 31, "XXXII": 32,
}


class OcrError(Exception):
    """Run 层错误（参数/状态/缺页），带机器可读 code。"""

    def __init__(self, code: str, message: str,
                 detail: Optional[Dict[str, Any]] = None):
        super().__init__(message)
        self.code = str(code)
        self.message = str(message)
        self.detail = dict(detail or {})

    def as_dict(self) -> Dict[str, Any]:
        return {"code": self.code, "message": self.message, "detail": self.detail}

    def __str__(self) -> str:  # pragma: no cover
        return f"[{self.code}] {self.message}"


# ---------------------------------------------------------------------------
# 小工具
# ---------------------------------------------------------------------------
def _drop_order_conflicts(segments: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """丢掉与页序自相矛盾的假分段（多为目录页的条目页码）。

    目录页上「Fingering 41」这类数字都落在页眉页脚带里、宽度又短，会变成
    页码候选；凑够 3 面就能拟合出一条假直线，把开头几页映到几百页之后。
    分段本身没有对错可判，但书页必须随 PDF 页单调增：假分段一旦和真分段
    冲突（前段末尾书页 >= 后段开头书页），按支持度丢掉小的那一段。真书的
    分段缺口只会让后段更大，不会被误删。
    """
    out = sorted(segments, key=lambda s: (int(s["first"]), int(s["last"])))
    while len(out) > 1:
        victim = None
        for i in range(1, len(out)):
            prev, cur = out[i - 1], out[i]
            prev_val = prev["step"] * prev["last"] + prev["intercept"]
            cur_val = cur["step"] * cur["first"] + cur["intercept"]
            if cur_val <= prev_val:
                # 只处理「页码整体回退一大截、又只有零星支持」的假分段。
                # 页码在新一卷重新从 1 开始的真书，两段支持度相当，这里
                # 不动它（保持原有兜底行为），免得把半本书判成未知页。
                if prev_val - cur_val <= 2:
                    break
                if min(prev["support"], cur["support"]) > 0.5 * max(
                        prev["support"], cur["support"]):
                    break
                victim = prev if prev["support"] < cur["support"] else cur
                break
        if victim is None:
            break
        out.remove(victim)
    return out


def _same_scan_text(a: Dict[str, Any], b: Dict[str, Any]) -> bool:
    """两页正文是否几乎相同（同一张纸被扫了两次的判据）。

    只比较 OCR 文本，不看图像：跨页扫描的重复页通常一张偏亮/一张偏暗，
    aHash 距离可能不够小，但正文逐字相同。OCR 的阅读顺序在两张扫描上
    可能不同（先右页/先左页），所以按词袋比较；空白页也视为相同。
    """
    from collections import Counter
    ta = Counter(re.findall(r"[0-9a-z\u00c0-\u024f]+",
                            (a.get("text") or "").lower()))
    tb = Counter(re.findall(r"[0-9a-z\u00c0-\u024f]+",
                            (b.get("text") or "").lower()))
    total_a, total_b = sum(ta.values()), sum(tb.values())
    if not total_a and not total_b:
        return True
    if min(total_a, total_b) < 20:
        return ta == tb
    overlap = sum((ta & tb).values())
    return overlap / max(1, max(total_a, total_b)) >= 0.85


def _slugify(name: str) -> str:
    s = unicodedata.normalize("NFKC", str(name or ""))
    s = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]+", "-", s).strip("-").lower()
    return s or "book"


def _is_cjk(ch: str) -> bool:
    if not ch:
        return False
    cp = ord(ch)
    return (0x3400 <= cp <= 0x4DBF) or (0x4E00 <= cp <= 0x9FFF) or \
           (0xF900 <= cp <= 0xFAFF) or (0x3040 <= cp <= 0x30FF) or \
           (0xAC00 <= cp <= 0xD7AF)


def _join_line(parts: Sequence[str]) -> str:
    out = ""
    for t in parts:
        t = engines.norm_text(t)
        if not t:
            continue
        if not out:
            out = t
        elif _is_cjk(out[-1:]) or _is_cjk(t[:1]):
            out += t
        elif out.endswith("-") and (t[:1].islower() or t[:1].isupper()):
            out = out[:-1] + t
        else:
            out += " " + t
    return out


def _split_para(text: str, limit: int = 1400, cut: int = 1000) -> List[str]:
    text = (text or "").strip()
    if len(text) <= limit:
        return [text] if text else []
    out: List[str] = []
    rest = text
    while len(rest) > limit:
        window = rest[:limit]
        pos = -1
        for m in re.finditer(r"[.。!?！？]\s+", window[:cut]):
            pos = m.end()
        if pos < 400:
            pos = window.rfind(" ")
        if pos < 400:
            pos = cut
        out.append(rest[:pos].strip())
        rest = rest[pos:].strip()
    if rest:
        out.append(rest)
    return out


def _clean_para(text: str) -> str:
    t = engines.norm_text(text)
    t = re.sub(r"^#{1,6}\s*", "", t)
    return t.strip()


def _roman_first(num: str, sep: str, second: Optional[str]) -> Tuple[str, str, Optional[str]]:
    if not second or num.upper() not in ROMAN or (second and second.upper() in ROMAN):
        return num, sep, second
    return str(ROMAN[num.upper()]), sep, second


# ---------------------------------------------------------------------------
# Run
# ---------------------------------------------------------------------------
class Run:
    """单本书的 OCR 运行器；一个实例可跨多次调用/多个进程复用同一 run_dir。"""

    def __init__(self, collection: str, pdf_path: str, run_dir: str,
                 engine: str = "auto", timeout: float = 60.0):
        self.collection = str(collection)
        self.pdf_path = os.path.abspath(str(pdf_path))
        if not os.path.isfile(self.pdf_path):
            raise OcrError("pdf_missing", f"PDF 不存在: {self.pdf_path}",
                           {"pdf_path": self.pdf_path})
        self.run_dir = os.path.abspath(str(run_dir))
        os.makedirs(self.run_dir, exist_ok=True)
        self.engine = str(engine or "auto").strip().lower()
        if self.engine not in engines.SUPPORTED_ENGINES:
            raise OcrError(
                "bad_engine",
                f"未知引擎 {engine!r}；可用：{', '.join(engines.SUPPORTED_ENGINES)}",
                {"engine": engine},
            )
        try:
            self.timeout = float(timeout)
        except (TypeError, ValueError):
            raise OcrError("bad_timeout", f"timeout 必须是数字: {timeout!r}",
                           {"timeout": timeout})
        if self.timeout <= 0:
            self.timeout = engines.DEFAULT_TIMEOUT
        self.cache = PageCache(self.run_dir)
        self._doc = None
        self._pdf_sha: Optional[str] = None
        self._profile: Optional[Dict[str, Any]] = None
        self._plan: Optional[Dict[str, Any]] = None
        self._assembled: Optional[Dict[str, Any]] = None

    # -- 生命周期 / 基础访问 -------------------------------------------------
    def close(self) -> None:
        if self._doc is not None:
            try:
                self._doc.close()
            except Exception:
                pass
            self._doc = None

    def __enter__(self) -> "Run":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def __del__(self):  # pragma: no cover - 解释器退出时的兜底
        try:
            self.close()
        except Exception:
            pass

    def _open_doc(self):
        if fitz is None:
            raise engines.EngineUnavailable(
                "PyMuPDF 不可用，无法打开 PDF（pip install PyMuPDF）",
                {"pdf_path": self.pdf_path},
            )
        if self._doc is None:
            try:
                self._doc = fitz.open(self.pdf_path)
            except Exception as exc:
                raise engines.EngineFailed(
                    f"无法打开 PDF: {self.pdf_path}", {"pdf_path": self.pdf_path}
                ) from exc
        return self._doc

    @property
    def pdf_pages(self) -> int:
        return int(self._open_doc().page_count)

    def _pdf_sha256(self) -> str:
        if self._pdf_sha is None:
            self._pdf_sha = sha256_file(self.pdf_path)
        return self._pdf_sha

    def _default_metadata(self) -> Dict[str, Any]:
        doc = self._open_doc()
        meta = {}
        try:
            meta = doc.metadata or {}
        except Exception:
            meta = {}
        stem = os.path.splitext(os.path.basename(self.pdf_path))[0]
        book = (meta.get("title") or "").strip() or re.sub(r"[_-]+", " ", stem).strip() or stem
        author = (meta.get("author") or "").strip()
        year = None
        for key in ("creationDate", "modDate"):
            m = re.search(r"(1[4-9]\d\d|20\d\d)", str(meta.get(key) or ""))
            if m:
                year = int(m.group(1))
                break
        return {
            "book": book,
            "author": author,
            "year": year,
            "slug": _slugify(book),
            "source_pdf": os.path.basename(self.pdf_path),
        }

    # -- P0 prepare ---------------------------------------------------------
    def prepare(self) -> Dict[str, Any]:
        """P0 清点 + 规则 profile + 默认 plan；不抽页、不 OCR。"""
        if self.engine == "auto":
            if not engines.engine_available("text_layer") and \
                    not engines.vision_available() and not engines.tesseract_available():
                raise engines.EngineUnavailable(
                    "没有任何可用的取字引擎（PyMuPDF / vision / tesseract）",
                    {"engine_status": engines.engine_status()},
                )
        elif self.engine == "mixed":
            if not engines.vision_available() and not engines.tesseract_available():
                raise engines.EngineUnavailable(
                    "engine=mixed 需要 vision 或 tesseract，但两者都不可用",
                    {"engine_status": engines.engine_status()},
                )
        else:
            engines.ensure_engine(self.engine)

        doc = self._open_doc()
        profile = profile_mod.classify(
            self.pdf_path,
            pages=None,
        )
        profile["pdf_pages"] = int(doc.page_count)
        profile["pdf_sha256"] = self._pdf_sha256()
        self._profile = profile

        resolved = self._resolve_engine(self.engine, profile)
        plan = self._make_default_plan(profile, resolved)
        inventory = self._inventory(profile, doc)
        self._plan = plan

        atomic_write_json(os.path.join(self.run_dir, "profile.json"), profile)
        atomic_write_json(os.path.join(self.run_dir, "inventory.json"), inventory)
        atomic_write_json(os.path.join(self.run_dir, "plan.json"), plan)
        return {
            "collection": self.collection,
            "pdf_path": self.pdf_path,
            "run_dir": self.run_dir,
            "pdf_pages": int(doc.page_count),
            "pdf_sha256": plan["pdf_sha256"],
            "profile": profile,
            "plan": plan,
            "inventory": inventory,
            "engine": {
                "requested": self.engine,
                "resolved": resolved,
                "status": engines.engine_status(),
            },
            "paths": {
                "run_dir": self.run_dir,
                "pages": self.cache.pages_dir,
                "images": self.cache.images_dir,
                "plan": os.path.join(self.run_dir, "plan.json"),
                "profile": os.path.join(self.run_dir, "profile.json"),
            },
        }

    def _resolve_engine(self, requested: str, profile: Dict[str, Any]) -> str:
        if requested == "auto":
            resolved = profile.get("engine")
            if resolved is None:
                if profile.get("has_text_layer"):
                    resolved = "text_layer"
                else:
                    raise engines.EngineUnavailable(
                        "profile 判断此 PDF 需要 OCR，但没有可用 OCR 引擎",
                        {"profile_kind": profile.get("kind"),
                         "engine_status": engines.engine_status()},
                    )
            engines.ensure_engine(resolved)
            return resolved
        if requested == "mixed":
            engines.ensure_engine("text_layer")
            ocr = "vision" if engines.vision_available() else (
                "tesseract" if engines.tesseract_available() else None)
            if not ocr:
                raise engines.EngineUnavailable(
                    "engine=mixed 需要 vision 或 tesseract",
                    {"engine_status": engines.engine_status()},
                )
            engines.ensure_engine(ocr)
            return "mixed"
        engines.ensure_engine(requested)
        return requested

    def _make_default_plan(self, profile: Dict[str, Any], resolved: str) -> Dict[str, Any]:
        meta = self._default_metadata()
        if resolved in ("mixed", "text_layer"):
            # text_layer 也保留逐页回退引擎：封面/插图版/扫描插页没有可用
            # 文本层时，整本不会因为 kind=text_layer 而留下空白页。
            ocr_engine = "vision" if engines.vision_available() else (
                "tesseract" if engines.tesseract_available() else None)
        elif resolved in engines.OCR_ENGINES:
            ocr_engine = resolved
        else:
            ocr_engine = None
        return {
            "version": 1,
            "collection": self.collection,
            "book": meta["book"],
            "author": meta["author"],
            "year": meta["year"],
            "slug": meta["slug"],
            "source_pdf": meta["source_pdf"],
            "pdf_pages": int(profile.get("pdf_pages") or self.pdf_pages),
            "pdf_sha256": profile.get("pdf_sha256") or self._pdf_sha256(),
            "kind": profile.get("kind"),
            "spread": bool(profile.get("spread")),
            "engine": resolved,
            "ocr_engine": ocr_engine,
            "langs": profile.get("langs") or engines.DEFAULT_LANGS,
            "dpi": int(profile.get("dpi") or 200),
            "psm": int(profile.get("psm") or engines.DEFAULT_PSM),
            "prior": None,
            # auto：有可靠 folio 就按印刷页码，没有就退配合成页号；
            # folio：只用印刷页码（缺失就保持 unknown）；
            # synthetic：显式使用合成页号（book = pdf）。
            "numbering": "auto",
            "timeout": self.timeout,
            "text_layer_min_chars": 80,
            "allow_missing": False,
            "keep_images": False,
        }

    def _inventory(self, profile: Dict[str, Any], doc) -> Dict[str, Any]:
        samples = profile.get("samples") or []
        widths = [s["width"] for s in samples]
        heights = [s["height"] for s in samples]
        return {
            "collection": self.collection,
            "pdf_path": self.pdf_path,
            "pdf_pages": int(doc.page_count),
            "pdf_sha256": profile.get("pdf_sha256"),
            "page_size": {
                "min": [min(widths), min(heights)] if widths else None,
                "max": [max(widths), max(heights)] if heights else None,
            },
            "rotated_pages_sampled": sum(1 for s in samples if s.get("rotation")),
            "text_pages_sampled": sum(1 for s in samples
                                      if s["chars"] >= 120 and s["bad_ratio"] < 0.02),
            "image_pages_sampled": sum(1 for s in samples
                                       if s["image_coverage"] >= 0.5),
            "sample_pages": profile.get("sample_pages"),
            "workflow": [
                "prepare: 清点并生成 plan（Host 确认 book/author/slug/engine/langs）",
                "sample: 抽页渲染 + 取字，Host 检查书型/页码/版面",
                "batch: 逐页缓存；中断后重跑自动续",
                "assemble: 页码映射 + Markdown + 附录",
                "qa: 六项硬指标",
            ],
        }

    # -- plan 规范化 --------------------------------------------------------
    def _coerce_plan(self, plan: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        if plan is None:
            if self._plan is not None:
                plan = self._plan
            else:
                loaded = read_json(os.path.join(self.run_dir, "plan.json"))
                if not isinstance(loaded, dict):
                    raise OcrError("plan_missing",
                                   "没有 plan；先调用 prepare() 或传入 plan")
                plan = loaded
        if not isinstance(plan, dict):
            raise OcrError("bad_plan", "plan 必须是 dict", {"type": type(plan).__name__})
        p = dict(plan)
        p.setdefault("version", 1)
        p["collection"] = str(p.get("collection") or self.collection)
        actual_pages = self.pdf_pages
        if p.get("pdf_pages") not in (None, actual_pages):
            # 以原件为准，但保留原值方便 Host 发现 plan 过期
            p["pdf_pages_planned"] = p.get("pdf_pages")
        p["pdf_pages"] = actual_pages
        p["pdf_sha256"] = self._pdf_sha256()
        # 保留调用方原值，用于识别 plan 过期
        original_sha = plan.get("pdf_sha256")
        if original_sha and original_sha != p["pdf_sha256"]:
            raise OcrError(
                "pdf_changed",
                "PDF 内容与 plan 记录不一致（sha256 不同）；换 run_dir 或重新 prepare",
                {"plan_sha256": original_sha, "actual_sha256": p["pdf_sha256"]},
            )
        if p.get("engine") == "auto" or not p.get("engine"):
            if self._profile is None:
                self._profile = profile_mod.classify(self.pdf_path)
            p["engine"] = self._resolve_engine("auto", self._profile)
        p["engine"] = str(p["engine"]).lower()
        if p["engine"] not in engines.SUPPORTED_ENGINES:
            raise OcrError("bad_engine", f"plan.engine 非法: {p['engine']!r}",
                           {"engine": p["engine"]})
        if p["engine"] in ("mixed", "text_layer"):
            ocr = p.get("ocr_engine")
            if ocr not in engines.OCR_ENGINES:
                ocr = "vision" if engines.vision_available() else (
                    "tesseract" if engines.tesseract_available() else None)
            p["ocr_engine"] = ocr
        elif p["engine"] in engines.OCR_ENGINES:
            p["ocr_engine"] = p["engine"]
        else:
            p["ocr_engine"] = None

        try:
            p["dpi"] = max(72, min(400, int(p.get("dpi") or 200)))
        except (TypeError, ValueError):
            raise OcrError("bad_plan", "plan.dpi 必须是整数", {"dpi": p.get("dpi")})
        try:
            p["psm"] = max(0, min(13, int(p.get("psm") or engines.DEFAULT_PSM)))
        except (TypeError, ValueError):
            raise OcrError("bad_plan", "plan.psm 必须是整数", {"psm": p.get("psm")})
        try:
            p["timeout"] = float(p.get("timeout") or self.timeout)
        except (TypeError, ValueError):
            p["timeout"] = self.timeout
        if p["timeout"] <= 0:
            p["timeout"] = engines.DEFAULT_TIMEOUT
        try:
            p["text_layer_min_chars"] = max(0, int(p.get("text_layer_min_chars") or 80))
        except (TypeError, ValueError):
            p["text_layer_min_chars"] = 80
        p["langs"] = str(p.get("langs") or engines.DEFAULT_LANGS)
        p["allow_missing"] = bool(p.get("allow_missing"))
        p["keep_images"] = bool(p.get("keep_images"))
        p["spread"] = bool(p.get("spread"))
        numbering = str(p.get("numbering") or "auto").strip().lower()
        p["numbering"] = numbering if numbering in ("auto", "folio", "synthetic") else "auto"
        prior = p.get("prior")
        if prior is not None:
            try:
                p["prior"] = int(prior)
            except (TypeError, ValueError):
                p["prior"] = None
        for key in ("book", "author", "slug", "source_pdf"):
            p.setdefault(key, "")
        p["book"] = str(p.get("book") or self._default_metadata()["book"])
        p["author"] = str(p.get("author") or "")
        p["slug"] = _slugify(p.get("slug") or p["book"])
        p["source_pdf"] = str(p.get("source_pdf") or os.path.basename(self.pdf_path))
        if p.get("year") in ("", "null"):
            p["year"] = None
        self._plan = p
        return p

    def _ensure_plan_engines(self, plan: Dict[str, Any]) -> None:
        eng = plan["engine"]
        if eng == "mixed":
            engines.ensure_engine("text_layer")
            engines.ensure_engine(plan["ocr_engine"])
        else:
            engines.ensure_engine(eng)

    def _params(self, plan: Dict[str, Any]) -> Dict[str, Any]:
        ocr_engine = plan.get("ocr_engine") or plan["engine"]
        extra = {
            "plan_engine": plan["engine"],
            "text_layer_min_chars": plan["text_layer_min_chars"],
        }
        if plan["engine"] in ("text_layer", "mixed"):
            # 取字范围与版面判据都变了，旧的文本层缓存要作废
            extra["text_layout"] = engines.TEXT_LAYOUT
        if ocr_engine == "vision":
            # vision 改成整页切带识别后，缓存里的整页结果要作废
            extra["vision_layout"] = engines.VISION_LAYOUT
        payload = engines.params_hash_payload(
            ocr_engine, plan["langs"], plan["dpi"], plan["psm"],
            extra=extra,
        )
        return payload

    def _param_hash(self, plan: Dict[str, Any]) -> str:
        return compute_params_hash(self._params(plan))

    def _save_plan(self, plan: Dict[str, Any]) -> None:
        atomic_write_json(os.path.join(self.run_dir, "plan.json"), plan)

    # -- 单页抽取 -----------------------------------------------------------
    def _render_page(self, page: int, plan: Dict[str, Any]) -> str:
        doc = self._open_doc()
        if page < 1 or page > doc.page_count:
            raise engines.PageOutOfRange(
                f"页码 {page} 超出范围（共 {doc.page_count} 页）",
                {"page": page, "pdf_pages": doc.page_count},
            )
        path = self.cache.image_path(page)
        try:
            pix = doc[page - 1].get_pixmap(dpi=int(plan["dpi"]), alpha=False)
            pix.save(path)
            size = [int(pix.width), int(pix.height)]
            del pix
        except engines.EngineError:
            raise
        except Exception as exc:
            raise engines.EngineFailed(
                f"第 {page} 页渲染失败: {exc}", {"page": page}
            ) from exc
        return path

    def _extract_page(self, page: int, plan: Dict[str, Any]) -> Tuple[Dict[str, Any], Optional[str]]:
        """返回 (record, image_path)；图片是否保留由调用方决定。"""
        mode = plan["engine"]
        langs = plan["langs"]
        timeout = plan["timeout"]
        image_path: Optional[str] = None
        actual = mode
        rejected = None
        if mode in ("text_layer", "mixed"):
            raw = engines.extract_page(
                "text_layer", self.pdf_path, langs, timeout,
                page=page, psm=plan["psm"], doc=self._open_doc(),
            )
            enough = len((raw.get("text") or "").strip()) >= plan["text_layer_min_chars"]
            if enough and float(raw.get("layout_overflow") or 0.0) > engines.TEXT_FIT_MAX:
                # 文字层按另一版心排版：长行整行落在页外，取字会每隔一行丢
                # 一行，字符数却看着够。这种页只能 OCR。
                enough = False
                rejected = "layout"
            if enough:
                actual = "text_layer"
            else:
                ocr_engine = plan.get("ocr_engine")
                if ocr_engine:
                    rejected = rejected or "short"
                    image_path = self._render_page(page, plan)
                    raw = engines.extract_page(
                        ocr_engine, image_path, langs, timeout,
                        page=page, psm=plan["psm"],
                    )
                    actual = ocr_engine
                else:
                    actual = "text_layer"
        else:
            image_path = self._render_page(page, plan)
            raw = engines.extract_page(
                mode, image_path, langs, timeout,
                page=page, psm=plan["psm"],
            )
            actual = mode

        text = engines.norm_text(raw.get("text") or "")
        lines = raw.get("lines") or []
        record = {
            "page": int(page),
            "pdf_sha256": plan["pdf_sha256"],
            "plan_engine": mode,
            "engine": actual,
            "params_hash": self._param_hash(plan),
            "text": text,
            "lines": lines,
            "chars": len(text),
            "confidence": float(raw.get("confidence") or 0.0),
            "ms": int(raw.get("ms") or 0),
            "dpi": int(plan["dpi"]) if actual != "text_layer" else None,
            "source": "text_layer" if actual == "text_layer" else "ocr",
            "created_at": utc_now(),
        }
        if rejected:
            record["text_layer_rejected"] = rejected
        return record, image_path

    def _clean_image(self, page: int, plan: Dict[str, Any]) -> None:
        if plan.get("keep_images"):
            return
        try:
            os.unlink(self.cache.image_path(page))
        except OSError:
            pass

    # -- P4 抽样 ------------------------------------------------------------
    def _sample_pages(self, total: int, limit: int) -> List[int]:
        if total <= 0:
            return []
        if total <= limit:
            return list(range(1, total + 1))
        out: List[int] = []
        for i in range(limit):
            p = int(round(i * (total - 1) / (limit - 1))) + 1
            if p not in out:
                out.append(p)
        return out

    # -- P4b 重复扫描检测 ---------------------------------------------------
    def _image_signature(self, page: int) -> Optional[Tuple[int, float]]:
        """16×16 灰度 aHash + 墨迹比例；用于找整页重复扫描。"""
        if fitz is None:
            return None
        try:
            doc = self._open_doc()
            pix = doc.load_page(page - 1).get_pixmap(
                matrix=fitz.Matrix(0.22, 0.22), colorspace=fitz.csGRAY, alpha=False)
        except Exception:
            return None
        w, h = int(pix.width), int(pix.height)
        if w <= 0 or h <= 0:
            return None
        samples = pix.samples
        stride = int(pix.stride)
        cells = 16
        vals: List[float] = []
        for by in range(cells):
            y0 = by * h // cells
            y1 = max(y0 + 1, (by + 1) * h // cells)
            for bx in range(cells):
                x0 = bx * w // cells
                x1 = max(x0 + 1, (bx + 1) * w // cells)
                total = 0
                count = 0
                for y in range(y0, y1, 2):
                    row = y * stride
                    for x in range(x0, x1, 2):
                        total += samples[row + x]
                        count += 1
                vals.append(total / count if count else 255.0)
        mean = sum(vals) / len(vals)
        bits = 0
        for v in vals:
            bits = (bits << 1) | (1 if v < mean else 0)
        ink = sum(1 for v in vals if v < 250.0) / len(vals)
        return bits, ink

    def duplicates(self, pages: Optional[Sequence[int]] = None,
                   max_distance: int = 12) -> List[Dict[str, Any]]:
        """相邻/全书页图近似重复检测；结果缓存到 run_dir/duplicates.json。

        只做报告，不自动删页：重复扫描有时是「左页/右页」同版式，直接删会
        丢内容。阶段 1 拿到 pairs 后决定在 plan/assemble 里怎么处理。
        """
        cache_path = os.path.join(self.run_dir, "duplicates.json")
        cached = read_json(cache_path, None)
        sha = None
        try:
            sha = self._coerce_plan(None).get("pdf_sha256")
        except Exception:
            sha = None
        if (isinstance(cached, dict) and cached.get("pdf_sha256") == sha
                and cached.get("max_distance") == int(max_distance)
                and isinstance(cached.get("pairs"), list)):
            return cached["pairs"]
        if fitz is None:
            return []
        total = self.pdf_pages
        page_list = sorted({int(x) for x in (pages or range(1, total + 1))
                            if 1 <= int(x) <= total})
        sig: Dict[int, Tuple[int, float]] = {}
        for page in page_list:
            got = self._image_signature(page)
            if got is None:
                continue
            bits, ink = got
            if ink < 0.005 or ink > 0.95:
                continue
            sig[page] = (bits, ink)
        ordered = sorted(sig)
        pairs: List[Dict[str, Any]] = []
        for i, a in enumerate(ordered):
            ba, ia = sig[a]
            for b in ordered[i + 1:]:
                bb, ib = sig[b]
                dist = (ba ^ bb).bit_count()
                if dist <= max_distance and abs(ia - ib) <= 0.06:
                    pairs.append({
                        "a": a, "b": b, "distance": dist,
                        "ink_a": round(ia, 3), "ink_b": round(ib, 3),
                    })
        data = {
            "pdf_sha256": sha,
            "pages_scanned": len(sig),
            "max_distance": max_distance,
            "pairs": pairs,
            "duplicate_pages": sorted({p for pair in pairs for p in (pair["a"], pair["b"])}),
            "generated_at": utc_now(),
        }
        atomic_write_json(cache_path, data)
        return pairs

    def sample(self, plan: Optional[Dict[str, Any]] = None,
               pages: Optional[List[int]] = None) -> Dict[str, Any]:
        """抽少量页跑同一套抽取链，供 Host 复核书型/页码/版面。"""
        p = self._coerce_plan(plan)
        self._ensure_plan_engines(p)
        self._save_plan(p)
        self._plan = p
        total = p["pdf_pages"]
        if pages:
            page_list = sorted({int(x) for x in pages if 1 <= int(x) <= total})
            if not page_list:
                raise OcrError("bad_pages", "pages 全部超出 PDF 范围",
                               {"pages": pages, "pdf_pages": total})
        else:
            page_list = self._sample_pages(total, 20)
        t0 = time.time()
        results: List[Dict[str, Any]] = []
        errors: List[Dict[str, Any]] = []
        cached = 0
        for page in page_list:
            try:
                rec = self.cache.get(page, engine=p["engine"],
                                     params_hash=self._param_hash(p),
                                     pdf_sha256=p["pdf_sha256"])
                is_cached = rec is not None
                if rec is None:
                    rec, image_path = self._extract_page(page, p)
                    self.cache.put(rec)
                    if image_path and not p.get("keep_images"):
                        # sample 阶段保留页图供 Host 标记红页；这里不删
                        pass
                else:
                    cached += 1
                results.append({
                    "page": page,
                    "cached": bool(is_cached),
                    "engine": rec.get("engine"),
                    "source": rec.get("source"),
                    "chars": int(rec.get("chars") or 0),
                    "confidence": round(float(rec.get("confidence") or 0.0), 3),
                    "ms": rec.get("ms"),
                    "text_head": (rec.get("text") or "")[:200],
                    "image": self.cache.image_path(page)
                    if os.path.isfile(self.cache.image_path(page)) else None,
                })
            except Exception as exc:
                err = exc.as_dict() if isinstance(exc, engines.EngineError) else {
                    "code": "extract_failed", "message": str(exc), "detail": {}}
                errors.append({"page": page, **err})
        chars = [r["chars"] for r in results]
        confs = [r["confidence"] for r in results if r["confidence"] > 0]
        empty = [r["page"] for r in results if r["chars"] < 20]
        fallback = [r["page"] for r in results
                    if r.get("source") == "ocr" and p["engine"] == "text_layer"]
        ocr_needed = (p["engine"] in engines.OCR_ENGINES or p["engine"] == "mixed"
                      or bool(empty) or bool(fallback))
        metrics = {
            "pages": len(results),
            "cached": cached,
            "chars_total": sum(chars),
            "chars_median": int(statistics.median(chars)) if chars else 0,
            "empty_pages": empty,
            "fallback_pages": fallback,
            "mean_confidence": round(statistics.mean(confs), 3) if confs else 0.0,
            "ocr_needed": bool(ocr_needed),
            "errors": len(errors),
        }
        return {
            "collection": self.collection,
            "pdf_pages": total,
            "engine": p["engine"],
            "ocr_engine": p.get("ocr_engine"),
            "pages_requested": page_list,
            "results": results,
            "errors": errors,
            "metrics": metrics,
            "needs_ocr": bool(ocr_needed),
            "elapsed_ms": int((time.time() - t0) * 1000),
            "cache_hits": cached,
            # 只抽 1–2 页时不值得扫全书；3 页以上才顺带查重复扫描。
            "duplicates": self.duplicates() if len(page_list) >= 3 else [],
        }

    # -- P5 逐页批处理 ------------------------------------------------------
    def batch(self, plan: Optional[Dict[str, Any]] = None,
              on_progress: Optional[Callable[[Dict[str, Any]], None]] = None,
              pages: Optional[List[int]] = None) -> Dict[str, Any]:
        """逐页抽取并缓存；缓存命中跳过，失败不中断（汇总在 errors）。"""
        p = self._coerce_plan(plan)
        self._ensure_plan_engines(p)
        self._save_plan(p)
        self._plan = p
        total = p["pdf_pages"]
        page_list = sorted({int(x) for x in pages if 1 <= int(x) <= total}) if pages else \
            list(range(1, total + 1))
        started = time.time()
        done = skipped = failed = 0
        errors: List[Dict[str, Any]] = []
        for idx, page in enumerate(page_list, 1):
            rec = self.cache.get(page, engine=p["engine"],
                                 params_hash=self._param_hash(p),
                                 pdf_sha256=p["pdf_sha256"])
            error = None
            if rec is not None:
                skipped += 1
                cached = True
                self._clean_image(page, p)
            else:
                cached = False
                image_path = None
                try:
                    rec, image_path = self._extract_page(page, p)
                    self.cache.put(rec)
                    done += 1
                    self._clean_image(page, p)
                except Exception as exc:
                    failed += 1
                    err = exc.as_dict() if isinstance(exc, engines.EngineError) else {
                        "code": "extract_failed", "message": str(exc), "detail": {}}
                    error = {"page": page, **err}
                    errors.append(error)
                    # 失败页保留页图供 Host 诊断
                    if image_path and os.path.isfile(image_path):
                        pass
                    else:
                        stale = self.cache.image_path(page)
                        if not os.path.isfile(stale):
                            try:
                                self._render_page(page, p)
                            except Exception:
                                pass
            payload = {
                "phase": "batch",
                "collection": self.collection,
                "page": page,
                "index": idx,
                "loop_total": len(page_list),
                "pdf_total": total,
                "done": done,
                "skipped": skipped,
                "failed": failed,
                "cached": cached,
                "engine": (rec or {}).get("engine") or p["engine"],
                "chars": int((rec or {}).get("chars") or 0),
                "error": error,
                "elapsed_ms": int((time.time() - started) * 1000),
                "percent": round((done + skipped + failed) / max(1, len(page_list)) * 100, 1),
            }
            if on_progress is not None:
                on_progress(payload)
        return {
            "phase": "batch",
            "collection": self.collection,
            "total": len(page_list),
            "pdf_total": total,
            "done": done,
            "skipped": skipped,
            "failed": failed,
            "processed": done + skipped + failed,
            "errors": errors[:100],
            "error_count": len(errors),
            "complete": failed == 0,
            "engine": p["engine"],
            "ocr_engine": p.get("ocr_engine"),
            "params_hash": self._param_hash(p),
            "pdf_sha256": p["pdf_sha256"],
            "elapsed_ms": int((time.time() - started) * 1000),
        }

    # -- P3 页码映射 --------------------------------------------------------
    @staticmethod
    def _folio_isolated(line: Dict[str, Any],
                        lines: Sequence[Dict[str, Any]],
                        min_neighbors: int = 2) -> bool:
        """页码行附近不该有同一高度的其它行。

        谱例页的数字低音（`35 65 39 65`）、图注编号（`4` `6` `7`）和页码一样
        窄、一样贴在页首/页尾，只能靠「同一高度还有没有别的行」区分：成排出现
        的谱面数字同高邻行有 8–10 个，真页码旁边最多蹭到一两个行（paisiello
        p61 的 `60` 只挨着 `Nir t`；guglielmi p17 的手写 `16` 挨着谱例小字）。
        收候选用 min_neighbors=3（宁多收，交给 ≥3 页一致的分段拟合去筛），
        删正文用 min_neighbors=2（宁可不删）。纯装饰行（`-`、`•`）不算，
        reber 的 `- 46 -` 被拆成 `66` + `-` + `-` 时仍算孤立。
        不按左右半页分区：两页一面的扫描里左右两个页码同高，但彼此只算一个
        邻行，阈值 3 / 2 都放得过；反过来，单页谱例里横跨中线的成排数字
        只有这样才不会被半边切开后当成页码。
        """
        y = float(line.get("y") or 0.0)
        h = float(line.get("h") or 0.02) or 0.02
        cy = y + h / 2.0
        seen = 0
        for other in lines:
            if other is line:
                continue
            oy = float(other.get("y") or 0.0)
            oh = float(other.get("h") or 0.02) or 0.02
            if abs((oy + oh / 2.0) - cy) > 0.6 * max(h, oh):
                continue
            seen += 1
            if seen >= min_neighbors:
                return False
        return True

    def _folio_candidates(self, rec: Dict[str, Any]) -> List[Tuple[int, str, float, float]]:
        out: List[Tuple[int, str, float, float]] = []
        raw_lines = list(rec.get("lines") or [])
        # 纯装饰行（"-"、"•"' 这类）不参与「同一高度」判断。
        text_lines = [l for l in raw_lines
                      if engines.norm_text(l.get("text") or "")
                      and folio_core(l.get("text") or "")]
        for line in raw_lines:
            text = engines.norm_text(line.get("text") or "")
            if not text:
                continue
            text = re.sub(r"(?<=[0-9])\.I(?![A-Za-z0-9])", ".1", text)
            y = float(line.get("y") or 0.0)
            h = float(line.get("h") or 0.0)
            w = float(line.get("w") or 0.0)
            x = float(line.get("x") or 0.0)
            # JSTOR/扫描件的天头常压在 13%–14%，0.13 会把整本书的页眉页脚
            # 全漏掉；0.16 仍在正文首行（约 17%）之上。
            top = y < 0.16
            bottom = (y + h) > 0.85
            m_orig = re.search(r"(?i)\bOriginal\s+p\.?\s*(\d{1,4})\b", text)
            if m_orig:
                n = int(m_orig.group(1))
                if 1 <= n <= 9999:
                    out.append((n, "bottom", 1.0, x))
            if not (top or bottom):
                continue
            zone = "top" if top else "bottom"
            core = folio_core(text)
            m = PAGE_NUM_RE.fullmatch(core)
            digits = m.group(1) if m else folio_digits(core)
            if digits and w < 0.25:
                n = int(digits)
                if 1 <= n <= 9999 and self._folio_isolated(
                        line, text_lines, min_neighbors=3):
                    out.append((n, zone, 1.0 if m else 0.85, x))
                continue
            # 页眉/页脚夹页码："2  Name" / "Introduction  3"
            m2 = re.match(r"^(\d{1,4})\s+[A-ZÀ-Þ]", text) or \
                re.search(r"[A-Za-zÀ-ÿ].*?\s(\d{1,4})$", text)
            if m2:
                n = int(m2.group(1))
                if 1 <= n <= 9999:
                    out.append((n, zone, 0.6, x))
        return out

    def _build_page_map(self, recs: List[Dict[str, Any]],
                        plan: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
        """把「PDF 页 → 书页」定下来。

        逐页挑候选不可靠（页眉年份、脚注编号、图号都会被当成页码），而整本书用一条
        直线也不够：真实语料里的扫描件常常是分段偏移的（前 84 面按 book = 2×pdf−8，
        之后跳到 book = 2×pdf+116）。所以这里用「贪心分段拟合」：每一步在剩余页面里
        找支持度最高的「步长 + 截距」直线，把它覆盖的页摘掉，再拟合下一段。
        普通扫描 step=1；跨页扫描一页含左右两面，左页偶数右页奇数，step=2。
        """
        prior = plan.get("prior")
        cands: Dict[int, List[Tuple[int, str, float, float]]] = {}
        dets: List[Tuple[int, int, float, float]] = []
        for rec in recs:
            page = int(rec["page"])
            items = self._folio_candidates(rec)
            cands[page] = items
            for n, _zone, conf, x in items:
                dets.append((page, n, conf, x))

        segments: List[Dict[str, Any]] = []
        remaining = {page for page, _n, _c, _x in dets}
        while remaining:
            best: Optional[Tuple[int, int, float, set]] = None
            for step in (1, 2):
                buckets: Dict[int, float] = {}
                members: Dict[int, set] = {}
                for page, n, conf, x in dets:
                    if page not in remaining:
                        continue
                    # 跨页扫描：候选页号可能是右页（奇数），先折成左页号再
                    # 拟合，否则左右页会各成一条截距差 1 的直线，贪心先碰到
                    # 哪条就按哪条走，同书内的 page_offset 会左右横跳。
                    n_left = n - 1 if (step == 2 and float(x) >= 0.5) else n
                    b = int(n_left - step * page)
                    buckets[b] = buckets.get(b, 0.0) + conf
                    members.setdefault(b, set()).add(page)
                for b, weight in buckets.items():
                    covered = members.get(b) or set()
                    # 3 面即可拟合一条直线；真实书里末尾的短段经常只有 3 面，
                    # 用 4 会把它们静默丢掉（P1-D7）。误检由 conf/后续 QA 兜底。
                    if len(covered) < 3:
                        continue
                    score = (len(covered), weight)
                    if best is None or score > best[2:]:
                        best = (step, b, score[0], score[1], covered)
            if best is None:
                break
            step, b, support, weight, covered = best[0], best[1], best[2], best[3], best[4]
            segments.append(
                {
                    "step": step,
                    "intercept": b,
                    "first": min(covered),
                    "last": max(covered),
                    "support": support,
                    "weight": round(weight, 3),
                }
            )
            remaining -= covered

        # 跨页扫描里左页偶数、右页奇数的截距只差 1，是同一张纸的两种写法；差 2 才是
        # 真正换了一张（分段偏移）。所以先按 |Δb| ≤ 1 合并，再压平重叠区间。
        segments.sort(key=lambda seg: (-seg["support"], seg["first"]))
        merged: List[Dict[str, Any]] = []
        for seg in segments:
            hit = None
            for prev in merged:
                if (
                    prev["step"] == seg["step"]
                    and abs(prev["intercept"] - seg["intercept"]) <= 1
                    and seg["first"] <= prev["last"] + 3
                    and prev["first"] <= seg["last"] + 3
                ):
                    hit = prev
                    break
            if hit is not None:
                hit["first"] = min(hit["first"], seg["first"])
                hit["last"] = max(hit["last"], seg["last"])
                hit["support"] = hit["support"] + seg["support"]
                continue
            merged.append(dict(seg))
        merged.sort(key=lambda seg: seg["first"])
        clipped: List[Dict[str, Any]] = []
        for seg in merged:
            if clipped:
                seg["first"] = max(seg["first"], clipped[-1]["last"] + 1)
            if seg["first"] > seg["last"]:
                clipped[-1]["last"] = max(clipped[-1]["last"], seg["last"])
                continue
            clipped.append(seg)
        merged = clipped
        merged = _drop_order_conflicts(merged)
        # 相邻且首尾相接的分段如果「续得上」，并成一段（缺口 ≤ 2 面）
        if not merged and prior is not None:
            merged = [{
                "step": 1,
                "intercept": int(prior),
                "first": int(recs[0]["page"]) if recs else 1,
                "last": int(recs[-1]["page"]) if recs else 1,
                "support": 0,
                "weight": 0.0,
            }]

        numbering = str(plan.get("numbering") or "auto").strip().lower()
        if numbering not in ("auto", "folio", "synthetic"):
            numbering = "auto"
        # P0-1：没有可靠印刷页码（或显式要求 synthetic）时，用 PDF 页号作为
        # 稳定的「合成书页号」。这样页标、anchor、页映射和跳转都有确定身份，
        # 不会把「本书没有印刷页码」误判成 markers:missing；也不能冒充印刷页。
        has_content = any(not rec.get("missing") for rec in recs)
        use_synthetic = (
            numbering == "synthetic"
            or (numbering == "auto" and not merged and has_content)
        )
        if use_synthetic:
            spread = bool(plan.get("spread"))
            for rec in recs:
                page = int(rec["page"])
                if spread:
                    left = max(1, 2 * page - 1)
                    rec["book_page"] = left
                    rec["page_left"] = left
                    rec["page_right"] = left + 1
                    rec["page_source"] = "synthetic"
                    rec["page_source_right"] = "synthetic"
                    rec["_step"] = 2
                else:
                    rec["book_page"] = page
                    rec["page_source"] = "synthetic"
                    rec["_step"] = 1
                rec.pop("_book_value", None)
            meta: Dict[str, Any] = {
                "kind": "synthetic",
                "numbering": "synthetic-pdf",
                "spread": spread,
                "segments": [],
                "segs": [],
                "jumps": [],
                "detections": len(dets),
                "detected_pages": len({page for page, _n, _c, _x in dets}),
                "prior": prior,
            }
            return recs, meta

        def segment_for(page: int) -> Optional[Dict[str, Any]]:
            if not merged:
                return None
            for seg in merged:
                if seg["first"] <= page <= seg["last"]:
                    return seg
            if page < merged[0]["first"]:
                return merged[0]
            return merged[-1]

        for rec in recs:
            page = int(rec["page"])
            seg = segment_for(page)
            if seg is None:
                rec["book_page"] = None
                rec["page_source"] = "unknown"
                rec["_step"] = None
                continue
            value = seg["step"] * page + seg["intercept"]
            rec["_book_value"] = value
            rec["book_page"] = value if value >= 1 else None
            rec["_step"] = int(seg["step"])
            near = any(
                abs((n - 1 if (seg["step"] == 2 and float(x) >= 0.5) else n)
                    - value) <= 1
                for n, _z, _c, x in cands.get(page) or []
            )
            rec["page_source"] = "folio" if near else "model"
            # 第一页没有印刷页码时，不要用拟合直线把它反推成 p.N：扫描件
            # 的 pdf1 往往是封面/期刊外壳，不是书页。第一页有页码候选则照常。
            if (
                page == 1
                and int(seg["step"]) == 1
                and int(seg.get("support") or 0) > 0
                and not cands.get(1)
                and value >= 1
            ):
                rec["book_page"] = None
                rec["page_source"] = "unknown"

        # 重复扫描：同一对书页被扫了两次（如 p53/p54 都是 pp.98/99）。两页
        # 映射到同一组书页且正文几乎相同，保留先出现的一页、丢掉后一页，
        # 否则页标重复、引用会指到两份同样的内容。必须在递增兜底之前做，
        # 否则重复页会被改写成 prev+1，反而变成相邻的假页。
        deduped: List[Dict[str, Any]] = []
        duplicate_pages: List[Dict[str, Any]] = []
        prev_rec: Optional[Dict[str, Any]] = None
        for rec in sorted(recs, key=lambda r: int(r["page"])):
            if (
                rec.get("_step") == 2
                and prev_rec is not None
                and prev_rec.get("_step") == 2
                and rec.get("_book_value") == prev_rec.get("_book_value")
                and _same_scan_text(prev_rec, rec)
            ):
                rec["duplicate_of"] = int(prev_rec["page"])
                duplicate_pages.append({
                    "pdf": int(rec["page"]),
                    "of": int(prev_rec["page"]),
                    "book_left": int(rec["_book_value"]),
                    "book_right": int(rec["_book_value"]) + 1,
                })
                continue
            deduped.append(rec)
            prev_rec = rec
        recs = deduped

        # 兜底：同一分段内书页必须严格递增（跨页页号成对，下一轮再处理，
        # 不能被 +1 改写成奇数左页）
        prev: Optional[int] = None
        for rec in sorted(recs, key=lambda r: int(r["page"])):
            bp = rec.get("book_page")
            if rec.get("_step") == 2:
                if bp is not None:
                    prev = bp
                continue
            if prev is not None and (bp is None or bp <= prev):
                bp = prev + 1
                rec["book_page"] = bp
                rec["page_source"] = "model"
            if bp is not None:
                prev = bp

        # 跨页扫描（step=2）：拟合值已经是左页号（上面的候选已按横坐标
        # 折成左页），一个 PDF 页挂左右两面；正文仍按整页渲染，但
        # book_to_pdf 能覆盖两个书页号，引用不会掉到「无此页」。
        # 值 0 表示左页是空白/未编号、书的第一面在右半（p.1），此时不能
        # 把左页推成 1、右页推成 2，只能挂右页 p.1。
        for rec in recs:
            if rec.get("_step") != 2:
                continue
            value = int(rec.pop("_book_value", rec.get("book_page") or 0))
            if value >= 1:
                rec["book_page"] = value
                rec["page_left"] = value
                rec["page_right"] = value + 1
                rec["page_source_right"] = "spread-right"
            elif value == 0:
                rec["book_page"] = None
                rec["page_left"] = None
                rec["page_left_absent"] = True
                rec["page_right"] = 1
                rec["page_source"] = "model"
                rec["page_source_right"] = "spread-right"
            rec.pop("_step", None)

        segs = [[int(seg["first"]), int(seg["last"]), int(seg["intercept"])] for seg in merged]
        jumps = []
        for seg in merged[1:]:
            jump = {"pdf": int(seg["first"]), "offset": int(seg["intercept"])}
            if int(seg["step"]) != 1:
                jump["step"] = int(seg["step"])
            jumps.append(jump)
        meta: Dict[str, Any] = {
            "kind": "folio" if merged else ("prior" if prior is not None else "none"),
            "segments": [
                {k: seg[k] for k in ("step", "intercept", "first", "last", "support")}
                for seg in merged
            ],
            "segs": segs,
            "jumps": jumps,
            "detections": len(dets),
            "detected_pages": len({page for page, _n, _c, _x in dets}),
            "prior": prior,
        }
        if duplicate_pages:
            meta["duplicates"] = duplicate_pages
        return recs, meta

    # -- P4 版面 + P5 组稿 --------------------------------------------------
    @staticmethod
    def _hf_keys(recs: List[Dict[str, Any]]) -> set:
        from collections import Counter
        cnt: Counter = Counter()
        n = max(1, len(recs))
        for rec in recs:
            seen = set()
            for line in rec.get("lines") or []:
                y = float(line.get("y") or 0.0)
                h = float(line.get("h") or 0.0)
                if (y < 0.15 or y + h > 0.85) and h < 0.030:
                    # 题注不是页眉页脚：「Figure 59」归一后全是 figure #，
                    # 会把全书的谱例题注一起误删（谱例索引因此全空）。
                    if CAPTION_RE.match(engines.norm_text(
                            line.get("text") or "")):
                        continue
                    key = re.sub(r"\d+", "#", engines.norm_text(line.get("text") or "").lower()).strip()
                    if len(key) > 3 and key not in seen:
                        seen.add(key)
                        cnt[key] += 1
        return {k for k, v in cnt.items() if v >= 4 and v > 0.06 * n}

    @staticmethod
    def _is_pagenum(line: Dict[str, Any], isolated: bool = True) -> bool:
        text = engines.norm_text(line.get("text") or "")
        core = folio_core(text)
        m = PAGE_NUM_RE.fullmatch(core)
        w = float(line.get("w") or 0.0)
        y = float(line.get("y") or 0.0)
        h = float(line.get("h") or 0.0)
        if not m and not folio_digits(core):
            return False
        # 谱例页里成排的数字低音（`35 65 39 65`）与图注编号（`4` `6` `7`）
        # 也「窄、贴页边」，只有孤立成行时才是真页码。
        if not isolated:
            return False
        return w < 0.25 and (y < 0.16 or y + h > 0.85)

    @staticmethod
    def _is_header_embedded(line: Dict[str, Any],
                            folios: Iterable[int] = ()) -> bool:
        text = engines.norm_text(line.get("text") or "")
        if not text or len(text) > 90:
            return False
        y = float(line.get("y") or 0.0)
        h = float(line.get("h") or 0.0)
        w = float(line.get("w") or 0.0)
        if not (y < 0.16 or y + h > 0.85) or w > 0.7:
            return False
        matched = bool(
            re.match(r"^[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ .,'’\-]{2,}\s+\d{1,3}$", text)
            or re.match(r"^\d{1,3}\s+[A-ZÀ-Þ][A-Za-zÀ-ÿ .,'’\-]{2,}$", text))
        if not matched:
            return False
        # 光看形状不够：「ONE-PART ACCOMPANIMENT FOR THE LEFT HAND 1」是
        # 小节标题，不是「书名 页码」。只有行里的数字就是本页页码时才当页眉，
        # 否则一律保留（标题被静默吃掉比留一行页眉贵得多）。
        nums = {int(n) for n in re.findall(r"\d{1,3}", text)}
        return bool(nums & {int(f) for f in folios})

    @staticmethod
    def _caption_match(text: str):
        if not text:
            return None
        stripped = text.strip()
        if stripped[:1].islower():
            return None
        m = CAPTION_RE.match(stripped)
        if not m:
            return None
        if len(stripped) > 220:
            return None
        rest = stripped[m.end():].strip()
        # 正文里的“Example 1.1 shows …”是指代句，不是题注
        if re.match(r"^[a-zà-ÿ]{2,}", rest):
            return None
        return m

    @staticmethod
    def _norm_caption(text: str, m) -> Tuple[str, str, str]:
        prefix = m.group(1).upper().rstrip(".")
        num = re.sub(r"\s+", "", m.group(2)).replace("–", "-")
        if num in ("Io", "IO", "l0", "1O", "lo"):
            num = "10"
        letter = (m.group(3) or "").lower()
        if num == "I" and letter == "o":
            num, letter = "10", ""
        if prefix in ("FIG", "FIGURE", "FIGURES"):
            display, ident = f"Fig. {num}{letter}", f"fig-{num}{letter}"
        elif prefix in ("谱例",):
            display, ident = f"谱例 {num}{letter}", f"ex-{num}{letter}"
        elif prefix in ("NO",):
            display, ident = f"No. {num}{letter}", f"no-{num}{letter}"
        else:
            display, ident = f"Ex. {num}{letter}", f"ex-{num}{letter}"
        rest = text.strip()[m.end():]
        rest = re.sub(r"^[\s:：.．,，;；\-–—]+", "", rest).strip()
        return display, ident, rest

    @staticmethod
    def _clean_title(text: str, limit: int = 180) -> str:
        s = engines.norm_text(text).replace("|", "/").replace("｜", "/")
        if s.count("(") != s.count(")") and "(" in s:
            s = s[:s.rfind("(")].rstrip(" ,;:-–—")
        s = re.sub(r"\s+", " ", s).strip(" .,;:")
        if len(s) > limit:
            s = s[:limit].rstrip() + "…"
        return s or "（无标题）"

    def _page_items(self, rec: Dict[str, Any], hfkeys: set,
                    footnote_counter: Dict[str, int],
                    spread: bool = False) -> List[Dict[str, Any]]:
        lines = [dict(l) for l in (rec.get("lines") or [])]
        if not lines and rec.get("text"):
            texts = (rec.get("text") or "").splitlines()
            step = min(0.03, 0.8 / max(1, len(texts)))
            lines = [{"text": t, "x": 0.08, "y": 0.1 + i * step, "w": 0.8,
                      "h": 0.014, "conf": rec.get("confidence", 1.0), "size": 0.014}
                     for i, t in enumerate(texts) if t.strip()]
        if not lines:
            return []
        # 一页两面的扫描按 x=0.5 分左右页；单页两栏对照本要按检测到的栏缝
        # 分栏（意/英对照的两种印本都是「同一 y 上有左右两行」）。不切栏时
        # 段落会被逐行交错劈开，页标也会错位。
        two_col = bool(spread)
        if spread:
            for line in lines:
                line["col"] = 1 if float(line.get("x") or 0) >= 0.5 else 0
        else:
            gutter = column_gutter(lines)
            if gutter is not None:
                two_col = True
                for line in lines:
                    line["col"] = 1 if float(line.get("x") or 0) >= gutter else 0
        lines.sort(key=lambda l: (int(l.get("col") or 0),
                                  round(float(l.get("y") or 0), 4),
                                  round(float(l.get("x") or 0), 4)))
        folios = [int(rec[k]) for k in ("book_page", "page_left", "page_right")
                  if isinstance(rec.get(k), int)]
        # 纯装饰行（"-"、"•"）不算「同一高度还有别的行」。
        text_lines = [l for l in lines
                      if engines.norm_text(l.get("text") or "")
                      and folio_core(l.get("text") or "")]
        kept: List[Dict[str, Any]] = []
        for line in lines:
            text = engines.norm_text(line.get("text") or "")
            if not text:
                continue
            line["text"] = text
            key = re.sub(r"\d+", "#", text.lower()).strip()
            ly = float(line.get("y") or 0.0)
            lh = float(line.get("h") or 0.0)
            # 页眉页脚只在页首/页尾那一带成立：同一句话出现在版心中间
            # 是正文（或被误收进 hfkeys 的题注），不能跟着删。
            if key in hfkeys and (ly < 0.15 or ly + lh > 0.85):
                continue
            if self._is_pagenum(
                    line, isolated=self._folio_isolated(line, text_lines)):
                continue
            if self._is_header_embedded(line, folios):
                continue
            kept.append(line)
        if not kept:
            return []

        # 字号/行高统计要按栏（按页）分别算：一页两面的扫描里，左右两面
        # 的成图比例、清晰度不同，行高的绝对分布能差一倍（实测左页中位
        # 0.030、右页 0.019）。全页混算会把左页正常正文行判成标题。
        cols = (0, 1) if two_col else (0,)
        col_med: Dict[int, float] = {}
        col_measure: Dict[int, float] = {}
        col_len: Dict[int, float] = {}
        for col in cols:
            cs = [l for l in kept if int(l.get("col") or 0) == col]
            if not cs:
                continue
            col_med[col] = (statistics.median(
                [float(l.get("h") or 0.02) for l in cs]) or 0.02)
            widths = sorted(float(l.get("w") or 0.0) for l in cs)
            col_measure[col] = widths[int(round(0.9 * (len(widths) - 1)))] or 0.0
            col_len[col] = statistics.median(
                [len(l.get("text") or "") for l in cs]) or 0.0
        med_h = statistics.median([float(l.get("h") or 0.02) for l in kept]) or 0.02

        consumed = set()
        items: List[Dict[str, Any]] = []
        body: List[Dict[str, Any]] = []
        for idx, line in enumerate(kept):
            if idx in consumed:
                continue
            text = line["text"]
            y = float(line.get("y") or 0.0)
            h = float(line.get("h") or 0.0)
            # 脚注：页底、字号小于中位、以数字或 * 开头
            m_fn = re.match(r"^(\d{1,2}|\*)\s+(.{3,})$", text)
            if y > 0.78 and h < 0.8 * med_h and m_fn:
                num, fn_text = m_fn.group(1), m_fn.group(2)
                if num == "*":
                    footnote_counter["*"] = footnote_counter.get("*", 0) + 1
                    num = str(footnote_counter["*"])
                items.append({"kind": "footnote", "y": y, "num": num,
                              "col": int(line.get("col") or 0),
                              "text": engines.norm_text(fn_text)})
                consumed.add(idx)
                continue
            # 题注 -> 锚点
            m_cap = self._caption_match(text)
            if m_cap:
                display, ident, rest = self._norm_caption(text, m_cap)
                title = rest
                if len(re.sub(r"\W", "", title)) < 3:
                    for j in range(idx + 1, min(idx + 3, len(kept))):
                        nxt = kept[j]
                        if j in consumed:
                            continue
                        # 只有「短行」才可能是题注的标题：整行正文若被当
                        # 标题吃掉，等于凭空删掉一句正文（宁可不取标题）。
                        nxt_text = nxt["text"]
                        short = (len(nxt_text) <= 40
                                 or float(nxt.get("w") or 0.0)
                                 <= 0.35 * (col_measure.get(
                                     int(nxt.get("col") or 0)) or 1.0))
                        if not short or self._caption_match(nxt_text):
                            continue
                        if abs(float(nxt.get("y") or 0) - y) < 0.06:
                            title = nxt["text"]
                            consumed.add(j)
                            break
                items.append({
                    "kind": "anchor",
                    "y": y,
                    "col": int(line.get("col") or 0),
                    "id": ident,
                    "display": display,
                    "title": self._clean_title(title),
                    "desc": "谱面未转写（谱面未做结构化转录）",
                })
                consumed.add(idx)
                continue
            # 标题：比本栏正文明显大、明显短、无句末标点
            col = int(line.get("col") or 0)
            cur_med = col_med.get(col) or med_h
            measure = col_measure.get(col) or 0.0
            cur_len = col_len.get(col) or 0.0
            size = float(line.get("size") or h)
            word_count = len(re.findall(r"[A-Za-zÀ-ÿ0-9]+", text)) or len(text)
            first = text[:1]
            looks_heading = (
                size > 1.15 * cur_med
                # 标题不会像正文那样折行：要么行宽明显短于版心，要么字数
                # 明显少于本栏正文行。整行正文的框高噪声可达中位的 1.5 倍
                # （实测），只看字号会把成段正文行切成标题。
                and ((not measure
                      or float(line.get("w") or 0.0) <= 0.75 * measure)
                     or (cur_len and len(text) <= 0.62 * cur_len))
                and len(text) < 90
                and word_count <= 12
                and not TERMINAL_PUNCT_RE.search(text)
                and (first.isupper() or _is_cjk(first))
                and not re.match(r"^[\[(（]", text)
            )
            if looks_heading:
                items.append({"kind": "heading", "y": y,
                              "col": int(line.get("col") or 0), "text": text})
                consumed.add(idx)
                continue
            body.append(line)
            consumed.add(idx)

        # 正文行合并成段（记录每段起始 y，锚点才能按原位排序）
        paragraph_items: List[Dict[str, Any]] = []
        if body:
            gaps = []
            for a, b in zip(body, body[1:]):
                gap = float(b.get("y") or 0) - (float(a.get("y") or 0) + float(a.get("h") or 0))
                if gap > 0:
                    gaps.append(gap)
            med_gap = statistics.median(gaps) if gaps else 0.0
            cur: List[str] = []
            cur_start: Dict[str, Any] = {}
            prev = None
            cur_col = 0
            for line in body:
                col = int(line.get("col") or 0)
                if prev is None:
                    cur = [line["text"]]
                    cur_start = line
                    cur_col = col
                else:
                    gap = float(line.get("y") or 0) - (
                        float(prev.get("y") or 0) + float(prev.get("h") or 0))
                    new_para = col != cur_col or gap > max(1.55 * med_gap, 0.45 * med_h)
                    if not new_para and SENT_END_RE.search(prev["text"]):
                        if float(line.get("x") or 0) > float(prev.get("x") or 0) + 0.012:
                            new_para = True
                    if new_para:
                        paragraph_items.append({
                            "kind": "para",
                            "y": float(cur_start.get("y") or 0.0),
                            "col": cur_col,
                            "text": _join_line(cur),
                        })
                        cur = [line["text"]]
                        cur_start = line
                        cur_col = col
                    else:
                        cur.append(line["text"])
                prev = line
            if cur:
                paragraph_items.append({
                    "kind": "para",
                    "y": float(cur_start.get("y") or 0.0),
                    "col": cur_col,
                    "text": _join_line(cur),
                })
        for para in paragraph_items:
            clean = _clean_para(para["text"])
            if not clean:
                continue
            items.append({"kind": "para", "y": para["y"],
                          "col": para.get("col", 0), "text": clean})
        if two_col:
            items.sort(key=lambda it: (int(it.get("col") or 0),
                                       float(it.get("y") or 0.0)))
        else:
            items.sort(key=lambda it: float(it.get("y") or 0.0))
        return items

    def _offset_text(self, plan: Dict[str, Any], meta: Dict[str, Any]) -> str:
        if str(meta.get("kind") or "") == "synthetic":
            if meta.get("spread"):
                return "book = 2 × pdf − 1（合成页号；跨页扫描一页含左右两面）"
            return "book = pdf（无印刷页码，合成页号 = PDF 页）"
        segments = meta.get("segments") or []
        if segments:
            def one(seg: Dict[str, Any]) -> str:
                step = int(seg.get("step") or 1)
                b = int(seg.get("intercept") or 0)
                sign = "+" if b >= 0 else "-"
                if step == 2:
                    return "book = 2 × pdf %s %d" % (sign, abs(b))
                return "book = pdf" if b == 0 else "book = pdf %s %d" % (sign, abs(b))

            if len(segments) == 1:
                text = one(segments[0])
                if int(segments[0].get("step") or 1) == 2:
                    text += "（跨页扫描：一页含原书左右两面，左页偶数、右页奇数，书页按左页算）"
                return text
            parts = []
            for seg in segments:
                parts.append(
                    "pdf %d-%d: %s" % (int(seg["first"]), int(seg["last"]), one(seg))
                )
            return "；".join(parts)
        if plan.get("spread"):
            return "book = pdf（跨页扫描：一页含原书左右两页，正文先左页后右页）"
        prior = plan.get("prior")
        segs = meta.get("segs") or []
        if segs and len(segs) > 1:
            parts = []
            for a, b, d in segs:
                sign = "+" if d >= 0 else "-"
                parts.append(f"pdf {a}-{b}: book = pdf {sign} {abs(d)}")
            return "; ".join(parts)
        if segs:
            d = segs[0][2]
            return "book = pdf" if d == 0 else f"book = pdf {'+' if d >= 0 else '-'} {abs(d)}"
        if prior is not None:
            return "book = pdf" if prior == 0 else f"book = pdf {'+' if prior >= 0 else '-'} {abs(prior)}"
        return "book = pdf + ?"

    def _render_markdown(self, plan: Dict[str, Any], recs: List[Dict[str, Any]],
                         meta: Dict[str, Any]) -> Tuple[str, List[Dict[str, Any]], Dict[str, Any]]:
        hfkeys = self._hf_keys(recs)
        footnote_counter: Dict[str, int] = {}
        pages: List[Dict[str, Any]] = []
        all_anchors: List[Dict[str, Any]] = []
        paragraphs = headings = footnotes = 0
        for rec in recs:
            items = self._page_items(rec, hfkeys, footnote_counter,
                                     spread=bool(rec.get("page_right")
                                                 or plan.get("spread")))
            for it in items:
                if it["kind"] == "anchor":
                    col = int(it.get("col") or 0)
                    # 只有真 2-up（有 page_right）才按栏分左右页；单页两栏
                    # 对照本的第二栏仍是同一书页，不能落成 None。
                    it["page"] = (rec.get("page_right")
                                  if (col == 1 and rec.get("page_right"))
                                  else rec.get("book_page"))
                    it["pdf"] = int(rec["page"])
                    all_anchors.append(it)
            pages.append({"rec": rec, "items": items})
            paragraphs += sum(1 for it in items if it["kind"] == "para")
            headings += sum(1 for it in items if it["kind"] == "heading")
            footnotes += sum(1 for it in items if it["kind"] == "footnote")

        seen_ids = set()
        for a in all_anchors:
            if a["id"] in seen_ids:
                k = 2
                while f"{a['id']}-{k}" in seen_ids:
                    k += 1
                a["id"] = f"{a['id']}-{k}"
            seen_ids.add(a["id"])

        bps = []
        for rec in recs:
            if rec.get("page_left"):
                bps.append(int(rec["page_left"]))
            if rec.get("page_right"):
                bps.append(int(rec["page_right"]))
            if not rec.get("page_left") and rec.get("book_page"):
                bps.append(int(rec["book_page"]))
        book_pages = f"{min(bps)}-{max(bps)}" if bps else f"1-{plan['pdf_pages']}"
        title = str(plan.get("book") or plan["slug"])
        year = plan.get("year")
        year_line = f"year: {int(year)}" if isinstance(year, int) else 'year: ""'

        out: List[str] = []
        out.append("---")
        out.append(f'book: "{title.replace(chr(34), chr(39))}"')
        out.append(f'author: "{str(plan.get("author") or "").replace(chr(34), chr(39))}"')
        out.append(year_line)
        out.append(f'slug: "{plan["slug"]}"')
        out.append(f'source_pdf: "{plan["source_pdf"]}"')
        out.append(f"pdf_pages: {plan['pdf_pages']}")
        out.append(f'book_pages: "{book_pages}"')
        out.append(f'page_offset: "{self._offset_text(plan, meta)}"')
        if meta.get("numbering") == "synthetic-pdf":
            out.append('numbering: "synthetic-pdf"')
        out.append("---")
        out.append("")
        out.append(f"# {title}")
        out.append("")
        out.append("> 阅读约定：`〔p.N〕` = 原书第 N 页；`🎼` 行为谱例位置说明，"
                   "谱面内容未转写，需回原 PDF 查看。")
        if plan.get("spread"):
            if meta.get("numbering") == "synthetic-pdf":
                out.append("> 本卷为跨页扫描：一个 PDF 页含左右两面，正文先左页后右页；"
                           "合成页号左页 = 2×PDF−1、右页 = 2×PDF。")
            else:
                out.append("> 本卷为跨页扫描：一个 PDF 页含原书左右两页，正文先左页后右页；"
                           "页标 `〔p.N〕` 是原书页码，回查 PDF 时按 `page_offset`/页映射定位。")
        if meta.get("numbering") == "synthetic-pdf":
            out.append("> 本 PDF 没有可靠的印刷页码：`〔p.N〕` 是合成页号（PDF 第 N 页），"
                       "不是纸书页码；引用时请注明“合成页号”。")
        else:
            out.append("> PDF 页码 = 书页码 − 常数，见 frontmatter `page_offset`；"
                       "页码未知时标为 `p.??/pdf.N`。")
        out.append("")

        for pg in pages:
            rec = pg["rec"]
            bp = rec.get("book_page")
            marker_left = PAGE_MARKER_FORMAT.format(bp=bp) if bp else \
                PAGE_MARKER_UNKNOWN.format(pdf=rec["page"])
            markers = {0: marker_left}
            if rec.get("page_right"):
                markers[1] = PAGE_MARKER_FORMAT.format(bp=rec["page_right"])
            items = pg["items"]
            left_absent = bool(rec.get("page_left_absent"))
            if not items:
                if left_absent:
                    if rec.get("page_right"):
                        out.append(markers[1])
                        out.append("")
                else:
                    out.append(marker_left)
                    out.append("")
                    if rec.get("page_right"):
                        out.append(markers[1])
                        out.append("")
                continue
            emitted = set()
            # 跨页页标必须与 page_map 一一对应：左页即使没有正文（空白页/
            # 整页图）也要先落一个页标；右页同样在末尾补齐。
            if rec.get("page_right") and not left_absent:
                out.append(marker_left)
                out.append("")
                emitted.add(0)
            for it in items:
                col = int(it.get("col") or 0)
                if left_absent:
                    col = 1
                if col not in markers:
                    col = 0
                if col not in emitted:
                    out.append(markers[col])
                    out.append("")
                    emitted.add(col)
                if it["kind"] == "para":
                    parts = _split_para(it["text"])
                    out.append(parts[0])
                    for extra in parts[1:]:
                        out.append("")
                        out.append(extra)
                else:
                    if it["kind"] == "heading":
                        out.append("## " + it["text"])
                    elif it["kind"] == "footnote":
                        out.append(f'> 注{it["num"]}：{it["text"]}')
                    elif it["kind"] == "anchor":
                        bp_txt = f'p.{it["page"]}' if it.get("page") else "p.??"
                        lab = it["display"] if it["display"].startswith("谱例") \
                            else f'谱例 {it["display"]}'
                        out.append(f'> 🎼 **{lab}**｜{it["title"]}｜'
                                   f'**书 {bp_txt} / PDF p.{it["pdf"]}**｜{it["desc"]}')
                out.append("")
            if not emitted:
                out.append(marker_left)
                out.append("")
            elif rec.get("page_right") and 1 not in emitted:
                out.append(markers[1])
                out.append("")

        out.append("## 附录：谱例页码索引")
        out.append("")
        out.append("| 例号 | 标题 | 书页 | PDF页 |")
        out.append("|---|---|---|---|")
        seen = set()
        for a in sorted(all_anchors, key=lambda x: (x["pdf"], x["y"])):
            if a["id"] in seen:
                continue
            seen.add(a["id"])
            t = str(a["title"]).replace("|", "/").replace("｜", "/")
            page = a["page"] if a.get("page") else "??"
            out.append(f'| {a["display"]} | {t} | {page} | {a["pdf"]} |')
        out.append("")
        md = "\n".join(out)
        md = re.sub(r"\n{4,}", "\n\n\n", md)
        stats = {
            "pages": len(recs),
            "known_pages": sum(1 for r in recs
                               if r.get("book_page") or r.get("page_right")),
            "unknown_pages": sum(1 for r in recs
                                 if not (r.get("book_page") or r.get("page_right"))),
            "chars": sum(len(r.get("text") or "") for r in recs),
            "paragraphs": paragraphs,
            "headings": headings,
            "footnotes": footnotes,
            "anchors": len(all_anchors),
            "book_pages": book_pages,
            "missing_pages": [r["page"] for r in recs if r.get("missing")],
        }
        return md, all_anchors, stats

    # -- P2-2 页面辅助标注 ------------------------------------------------
    def _page_annotations(self, recs: List[Dict[str, Any]],
                          anchors: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """从版面行与谱例锚点生成**可丢弃**的页级标注。

        这里只做保守的版式判断：页眉页脚、题注、谱示例。图/表/手写不靠
        启发式硬猜，留给阶段 2 用 `kb_ocr_annotate` 人工补。标注只写运行目录
        与资料 meta，不写进 PDF。
        """
        anchors_by_pdf: Dict[int, List[Dict[str, Any]]] = {}
        for anchor in anchors or []:
            try:
                pdf_page = int(anchor.get("pdf") or 0)
            except (TypeError, ValueError):
                continue
            if pdf_page > 0:
                anchors_by_pdf.setdefault(pdf_page, []).append(anchor)
        out: List[Dict[str, Any]] = []

        def add(page: int, rec: Dict[str, Any], kind: str, text: str,
                bbox: List[float], conf: float, source: str,
                index: int) -> None:
            x, y, w, h = bbox
            x = max(0.0, min(1.0, float(x)))
            y = max(0.0, min(1.0, float(y)))
            w = max(0.0, min(1.0 - x, float(w)))
            h = max(0.0, min(1.0 - y, float(h)))
            book_page = rec.get("book_page")
            if rec.get("page_right") and x >= 0.5:
                book_page = rec.get("page_right") or book_page
            out.append({
                "id": "auto:p%d:%s:%d" % (page, kind, index),
                "pdf_page": page,
                "book_page": book_page,
                "kind": kind,
                "bbox": [round(x, 4), round(y, 4), round(w, 4), round(h, 4)],
                "text": " ".join(str(text or "").split())[:200],
                "source": source,
                "confidence": round(float(conf or 0.0), 3),
            })

        for rec in recs or []:
            try:
                page = int(rec.get("page") or 0)
            except (TypeError, ValueError):
                continue
            if page <= 0:
                continue
            seen = 0
            for line in rec.get("lines") or []:
                text = engines.norm_text(line.get("text") or "")
                if not text:
                    continue
                try:
                    x = float(line.get("x") or 0.0)
                    y = float(line.get("y") or 0.0)
                    w = float(line.get("w") or 0.0)
                    h = float(line.get("h") or 0.0)
                    conf = float(line.get("conf") or 0.0)
                except (TypeError, ValueError):
                    continue
                # 页码本身不是页眉/页脚，避免把 folio 当标注。
                if PAGE_NUM_RE.fullmatch(text.strip()) or folio_digits(text):
                    continue
                kind = None
                if y < 0.10:
                    kind = "header"
                elif y + h > 0.90:
                    kind = "footer"
                elif CAPTION_RE.match(text):
                    kind = "caption"
                if kind:
                    seen += 1
                    add(page, rec, kind, text, [x, y, w, h], conf,
                        "layout", seen)
            for idx, anchor in enumerate(anchors_by_pdf.get(page, [])):
                label = str(anchor.get("display") or anchor.get("title") or "谱例")
                try:
                    ay = float(anchor.get("y") or 0.0)
                except (TypeError, ValueError):
                    ay = 0.0
                add(page, rec, "score", label,
                    [0.0, max(0.0, ay - 0.02), 1.0, 0.18],
                    float(anchor.get("conf") or 1.0), "anchor", idx)
        return out

    # -- P5 assemble --------------------------------------------------------
    def assemble(self, plan: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        p = self._coerce_plan(plan)
        self._save_plan(p)
        self._plan = p
        total = p["pdf_pages"]
        recs: List[Dict[str, Any]] = []
        missing: List[int] = []
        for page in range(1, total + 1):
            rec = self.cache.get(page, engine=p["engine"],
                                 params_hash=self._param_hash(p),
                                 pdf_sha256=p["pdf_sha256"])
            if rec is None:
                if not p["allow_missing"]:
                    missing.append(page)
                    continue
                rec = {
                    "page": page,
                    "pdf_sha256": p["pdf_sha256"],
                    "plan_engine": p["engine"],
                    "engine": "missing",
                    "params_hash": self._param_hash(p),
                    "text": "",
                    "lines": [],
                    "chars": 0,
                    "confidence": 0.0,
                    "ms": 0,
                    "source": "missing",
                    "missing": True,
                    "created_at": utc_now(),
                }
            recs.append(rec)
        if missing:
            raise OcrError(
                "pages_missing",
                f"还有 {len(missing)} 页未缓存；先跑 batch，或把 plan.allow_missing 设为 true",
                {"missing": missing[:100], "missing_count": len(missing),
                 "pdf_pages": total},
            )
        recs.sort(key=lambda r: int(r["page"]))
        recs, meta = self._build_page_map(recs, p)
        md, anchors, stats = self._render_markdown(p, recs, meta)
        page_annotations = self._page_annotations(recs, anchors)
        stats["annotations"] = len(page_annotations)
        # OCR/PDF 文本层里偶发 NUL；read 工具会把它当二进制拒掉，先清掉。
        md = md.replace("\x00", "")
        md_path = os.path.join(self.run_dir, "book.md")
        atomic_write_text(md_path, md)

        page_map = []
        for rec in recs:
            # 左页空白/未编号时 main 行没有书页号，只保留下面的右页行，
            # 否则 QA 会把这一行当成一个「未知页」多算一次。
            if not rec.get("page_left_absent"):
                page_map.append({
                    "pdf_page": int(rec["page"]),
                    "book_page": rec.get("book_page"),
                    "source": rec.get("page_source") or "unknown",
                    "chars": int(rec.get("chars") or 0),
                    "engine": rec.get("engine"),
                    "missing": bool(rec.get("missing")),
                })
            # 跨页扫描：同一个 PDF 页再挂一条右页映射。正文仍只有一份，
            # chars 记 0 避免把同一页字符数重复计入统计。
            if rec.get("page_right") and rec.get("page_source_right"):
                page_map.append({
                    "pdf_page": int(rec["page"]),
                    "book_page": rec.get("page_right"),
                    "source": rec.get("page_source_right") or "spread-right",
                    "chars": 0,
                    "engine": rec.get("engine"),
                    "missing": bool(rec.get("missing")),
                })
        csv_lines = ["pdf_page,book_page,source,chars,engine"]
        for row in page_map:
            csv_lines.append(",".join([
                str(row["pdf_page"]),
                "" if row["book_page"] is None else str(row["book_page"]),
                str(row["source"]), str(row["chars"]), str(row["engine"]),
            ]))
        atomic_write_text(os.path.join(self.run_dir, "page_map.csv"),
                          "\n".join(csv_lines) + "\n")
        atomic_write_json(os.path.join(self.run_dir, "anchors.json"), anchors)
        atomic_write_json(os.path.join(self.run_dir, "annotations.json"),
                          page_annotations)
        frontmatter = {
            "book": str(p.get("book") or p["slug"]),
            "author": str(p.get("author") or ""),
            "year": p.get("year"),
            "slug": p["slug"],
            "source_pdf": p["source_pdf"],
            "pdf_pages": total,
            "book_pages": stats["book_pages"],
            "page_offset": self._offset_text(p, meta),
        }
        if meta.get("numbering") == "synthetic-pdf":
            frontmatter["numbering"] = "synthetic-pdf"
        assembled = {
            "frontmatter": frontmatter,
            "anchors": anchors,
            "page_map": page_map,
            "page_annotations": page_annotations,
            "meta": meta,
            "stats": stats,
            "md_path": md_path,
            "missing_pages": [r["page"] for r in recs if r.get("missing")],
            "plan": p,
        }
        atomic_write_json(os.path.join(self.run_dir, "assemble.json"), assembled)
        self._assembled = dict(assembled, md=md)
        return {
            "collection": self.collection,
            "md_path": md_path,
            "md": md,
            "frontmatter": frontmatter,
            "anchors": anchors,
            "page_map": page_map,
            "page_annotations": page_annotations,
            "meta": meta,
            "stats": stats,
            "missing_pages": assembled["missing_pages"],
            "plan": p,
            "files": {
                "book": md_path,
                "page_map": os.path.join(self.run_dir, "page_map.csv"),
                "anchors": os.path.join(self.run_dir, "anchors.json"),
                "annotations": os.path.join(self.run_dir, "annotations.json"),
                "assemble": os.path.join(self.run_dir, "assemble.json"),
            },
        }

    # -- P7 QA --------------------------------------------------------------
    def qa(self) -> Dict[str, Any]:
        assembled = self._assembled
        if assembled is None:
            data = read_json(os.path.join(self.run_dir, "assemble.json"))
            if not isinstance(data, dict):
                raise OcrError("qa_not_ready", "还没有 assemble 产物；先调用 assemble(plan)",
                               {"run_dir": self.run_dir})
            md_path = data.get("md_path")
            try:
                with open(md_path, "r", encoding="utf-8") as f:
                    md = f.read()
            except (OSError, TypeError) as exc:
                raise OcrError("qa_not_ready", f"assemble 的 Markdown 不存在: {md_path}",
                               {"md_path": md_path}) from exc
            assembled = dict(data, md=md)
            self._assembled = assembled
        report = qa_mod.run_qa(
            assembled.get("md") or "",
            anchors=assembled.get("anchors") or [],
            page_map=assembled.get("page_map") or [],
            pdf_pages=int(assembled.get("frontmatter", {}).get("pdf_pages") or
                          self._coerce_plan(None)["pdf_pages"]),
            meta=assembled.get("meta") or {},
        )
        report["generated_at"] = utc_now()
        report["md_path"] = assembled.get("md_path")
        atomic_write_json(os.path.join(self.run_dir, "qa.json"), report)
        return report

    # -- 断点信息 -----------------------------------------------------------
    def resume_info(self, plan: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """已完成页 + 还缺哪些页 + 下一步动作。任意时刻可调用。"""
        p: Optional[Dict[str, Any]] = None
        if plan is not None:
            p = self._coerce_plan(plan)
        else:
            loaded = read_json(os.path.join(self.run_dir, "plan.json"))
            if isinstance(loaded, dict):
                try:
                    p = self._coerce_plan(loaded)
                except OcrError:
                    p = None
        total = int(p["pdf_pages"]) if p else self.pdf_pages
        done: List[int] = []
        if p:
            for page in range(1, total + 1):
                if self.cache.get(page, engine=p["engine"],
                                  params_hash=self._param_hash(p),
                                  pdf_sha256=p["pdf_sha256"]) is not None:
                    done.append(page)
        else:
            done = [pg for pg in self.cache.pages() if 1 <= pg <= total]
        pending = [pg for pg in range(1, total + 1) if pg not in set(done)]

        has_profile = os.path.isfile(os.path.join(self.run_dir, "profile.json"))
        has_assemble = os.path.isfile(os.path.join(self.run_dir, "assemble.json"))
        qa_report = read_json(os.path.join(self.run_dir, "qa.json"))
        if not has_profile or not p:
            next_step = "prepare"
        elif pending:
            next_step = "batch"
        elif not has_assemble:
            next_step = "assemble"
        elif not isinstance(qa_report, dict):
            next_step = "qa"
        elif qa_report.get("passed"):
            next_step = "done"
        else:
            next_step = "qa"

        def _cap(xs: List[int], limit: int = 2000) -> Tuple[List[int], bool]:
            return xs[:limit], len(xs) > limit

        done_capped, done_trunc = _cap(done)
        pending_capped, pending_trunc = _cap(pending)
        return {
            "collection": self.collection,
            "run_dir": self.run_dir,
            "pdf_path": self.pdf_path,
            "pdf_pages": total,
            "done": len(done),
            "pending": len(pending),
            "done_pages": done_capped,
            "pending_pages": pending_capped,
            "truncated": bool(done_trunc or pending_trunc),
            "progress": round(len(done) / max(1, total) * 100, 1),
            "engine": p.get("engine") if p else None,
            "ocr_engine": p.get("ocr_engine") if p else None,
            "params_hash": self._param_hash(p) if p else None,
            "pdf_sha256": p.get("pdf_sha256") if p else self._pdf_sha256(),
            "has_profile": has_profile,
            "has_plan": p is not None,
            "assembled": has_assemble,
            "qa": {
                "present": isinstance(qa_report, dict),
                "passed": qa_report.get("passed") if isinstance(qa_report, dict) else None,
                "summary": qa_report.get("summary") if isinstance(qa_report, dict) else None,
            },
            "next_step": next_step,
            "can_resume": bool(done) and bool(pending),
            "images": len(self.cache.image_pages()),
            "cache": self.cache.stats(),
        }
