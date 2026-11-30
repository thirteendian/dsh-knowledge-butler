#!/usr/bin/env python3
"""OCR 核心（server/ocr）契约测试。

用法：
  python3 tests/ocr_core.py

覆盖：
  - prepare 清点 + plan JSON 可序列化
  - sample 缓存命中
  - batch 断点续跑（回调中断后新进程续跑）
  - assemble 与 partimento_kb 的 kb/books/*.md 同格式（8 字段 frontmatter、
    〔p.N〕页标、🎼 锚点行、附录表）
  - 页码偏移分段（1,2,3,9,10,11 -> pdf4 起 book = pdf + 5）
  - scan 页 needs_ocr + vision / tesseract 两条真实 OCR 路径
  - allow_missing、错误清晰性、幂等性、PageCache 缓存键
  - QA 六项的正/负样例

只用标准库 + PyMuPDF；PDF 全部现造在临时目录，结束后删除。
退出码 0 = 全绿。
"""

import json
import os
import re
import shutil
import sys
import tempfile
import threading
import time
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from server.kb.chunking import PAGE_RE
from server.ocr import (
    EngineError,
    EngineUnavailable,
    OcrError,
    PageCache,
    PageOutOfRange,
    Run,
    engine_status,
    params_hash,
)
from server.ocr import engines, profile as profile_mod, qa as qa_mod

FAILS = []
CHECKS = [0]
TMP = None


def check(name, condition, detail=None):
    CHECKS[0] += 1
    if condition:
        print("PASS %s" % name)
        return True
    message = "FAIL %s" % name
    if detail is not None:
        message += "：%r" % (detail,)
    print(message)
    FAILS.append(message)
    return False


def eq(name, actual, expected):
    return check(name, actual == expected, {"actual": actual, "expected": expected})


def expect_ocr_error(name, func, code):
    try:
        func()
    except OcrError as exc:
        return eq("%s 错误码" % name, exc.code, code)
    except Exception as exc:  # noqa: BLE001
        return check(name, False, {"unexpected": repr(exc)})
    return check(name, False, "没有抛错")


def expect_engine_error(name, func, code):
    try:
        func()
    except EngineError as exc:
        return eq("%s 错误码" % name, exc.code, code)
    except Exception as exc:  # noqa: BLE001
        return check(name, False, {"unexpected": repr(exc)})
    return check(name, False, "没有抛错")


# ---------------------------------------------------------------------------
# 造 PDF
# ---------------------------------------------------------------------------
def make_text_pdf(path, folios=None, title="A Test Book of Cadences",
                  author="Test Author", year="D:20200101000000Z"):
    """6 页文本层 PDF：页脚 p.N、首页大标题、第 2 页谱例题注 + 正文引用。"""
    import fitz

    folios = list(folios or [1, 2, 3, 4, 5, 6])
    doc = fitz.open()
    doc.set_metadata({
        "title": title,
        "author": author,
        "creationDate": year,
    })
    for idx, folio in enumerate(folios, 1):
        page = doc.new_page(width=595, height=842)
        if idx == 1:
            page.insert_text((72, 90), title, fontsize=20)
            page.insert_text((72, 135), "Chapter 1", fontsize=13)
            body_top = 175
        elif idx == 2:
            page.insert_text((72, 100), "Example 3.6: A simple cadence",
                             fontsize=14)
            page.insert_text(
                (72, 150),
                "As shown in Example 3.6, the bass steps down by step.",
                fontsize=11,
            )
            body_top = 185
        else:
            body_top = 120
        lines = [
            "This page belongs to section %d of the test book." % idx,
            "Cadences are built from a bass line and upper voices.",
            "The upper voices move while the bass holds or steps.",
            "Each example is numbered for later reference.",
            "Page %d continues the explanation of the method." % idx,
            "A final remark closes this page of the test book.",
        ]
        for k, line in enumerate(lines):
            page.insert_text((72, body_top + k * 22), line, fontsize=11)
        if folio is not None:
            page.insert_text((285, 800), "p.%d" % folio, fontsize=9)
    doc.save(path)
    doc.close()


def make_scan_pdf(path, text="Scanned page test"):
    """2 页纯图片 PDF（无文本层），用来走 needs_ocr / OCR 引擎。"""
    import fitz

    src = fitz.open()
    page = src.new_page(width=595, height=842)
    page.insert_text((72, 100), text, fontsize=24)
    page.insert_text((72, 155), "Example 3.6 shows a simple cadence.",
                     fontsize=12)
    pix = page.get_pixmap(dpi=150)
    png = pix.tobytes("png")
    src.close()

    doc = fitz.open()
    for _ in range(2):
        page = doc.new_page(width=595, height=842)
        page.insert_image(page.rect, stream=png)
    doc.save(path)
    doc.close()
    return png


def build_text_pdf(name="text.pdf", **kwargs):
    path = os.path.join(TMP, name)
    make_text_pdf(path, **kwargs)
    return path


def make_wide_layout_pdf(path):
    """3 页文本层 PDF：前两页正文排到页盒之外（JSTOR 扫描件的坏文字层）。

    这类文字层页内那几行是短的，长行整行排在页外；按页取字时页外的行
    被整行丢掉，字符数、乱码率却都正常。
    """
    import fitz

    doc = fitz.open()
    for idx in (1, 2):
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 100), "Example %d. Wide Layout Test" % idx,
                         fontsize=11)
        for k in range(3):
            page.insert_text((72, 130 + k * 22),
                             "Inside line %d of broken page %d." % (k + 1, idx),
                             fontsize=11)
        for k in range(4):
            page.insert_text(
                (1200, 240 + k * 22),
                "Outside line %d of broken page %d dropped by clipping." % (k + 1, idx),
                fontsize=11)
    page = doc.new_page(width=595, height=842)
    page.insert_text((72, 100), "A Clean Page", fontsize=13)
    for k in range(6):
        page.insert_text((72, 130 + k * 22),
                         "Normal line %d of the clean page." % (k + 1),
                         fontsize=11)
    doc.save(path)
    doc.close()


def parse_frontmatter(md):
    lines = md.splitlines()
    if not lines or lines[0] != "---":
        return [], {}
    try:
        end = lines.index("---", 1)
    except ValueError:
        return [], {}
    order = []
    fields = {}
    for line in lines[1:end]:
        if ":" not in line:
            continue
        key, value = line.split(":", 1)
        order.append(key.strip())
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] == '"':
            value = value[1:-1]
        fields[key.strip()] = value
    return order, fields


def checks_by_id(report):
    return {c["id"]: c for c in report["checks"]}


# ---------------------------------------------------------------------------
# 测试主体
# ---------------------------------------------------------------------------
def test_prepare_and_plan():
    pdf = build_text_pdf()
    run = Run("col", pdf, os.path.join(TMP, "run-main"))
    try:
        check("prepare 前 resume_info 可调用", run.resume_info()["next_step"] == "prepare")
        eq("默认单页超时 60s", run.timeout, 60.0)
        prep = run.prepare()
        eq("plan 默认单页超时", prep["plan"]["timeout"], 60.0)
        eq("prepare kind=text_layer", prep["profile"]["kind"], "text_layer")
        eq("prepare engine=text_layer", prep["engine"]["resolved"], "text_layer")
        eq("prepare pdf_pages", prep["pdf_pages"], 6)
        eq("prepare sha256 长度", len(prep["pdf_sha256"]), 64)
        eq("prepare book 取 PDF 元数据", prep["plan"]["book"],
           "A Test Book of Cadences")
        eq("prepare author", prep["plan"]["author"], "Test Author")
        eq("prepare year", prep["plan"]["year"], 2020)
        eq("prepare slug", prep["plan"]["slug"], "a-test-book-of-cadences")
        check("prepare plan 文件存在",
              os.path.isfile(os.path.join(run.run_dir, "plan.json")))
        check("prepare profile 文件存在",
              os.path.isfile(os.path.join(run.run_dir, "profile.json")))
        check("prepare inventory 有 workflow",
              bool(prep["inventory"].get("workflow")))
        status = engine_status()
        check("engine_status 三引擎字段",
              all(k in status for k in ("text_layer", "tesseract", "vision")))
        check("prepare 结果 JSON 可序列化",
              isinstance(json.dumps(prep, ensure_ascii=False), str))
        check("plan JSON 可序列化",
              json.loads(json.dumps(prep["plan"], ensure_ascii=False))["pdf_pages"] == 6)
        with open(os.path.join(run.run_dir, "plan.json"), encoding="utf-8") as f:
            eq("plan.json 回读一致", json.load(f)["slug"], "a-test-book-of-cadences")
        return prep, run
    finally:
        run.close()


def test_sample_cache(prep, run):
    try:
        s1 = run.sample(prep["plan"], pages=[1, 2])
        eq("sample 请求页数", len(s1["results"]), 2)
        eq("sample 首次缓存命中 0", s1["metrics"]["cached"], 0)
        check("sample 首页文本有标题",
              "A Test Book of Cadences" in s1["results"][0]["text_head"])
        check("sample 第 2 页文本有题注",
              "Example 3.6" in s1["results"][1]["text_head"])
        eq("sample needs_ocr=False", s1["needs_ocr"], False)
        s2 = run.sample(prep["plan"], pages=[1, 2])
        eq("sample 二次全部缓存命中", s2["metrics"]["cached"], 2)
        check("sample 二次结果全部 cached",
              all(r["cached"] for r in s2["results"]))
        check("sample 对 text_layer 不产页图",
              all(r["image"] is None for r in s2["results"]))
        check("sample 标出 source=text_layer",
              all(r.get("source") == "text_layer" for r in s2["results"]))
        return s1
    finally:
        pass


def test_text_layer_page_fallback():
    """kind=text_layer 的书里出现空白/扫描插页时，单页回退 OCR。"""
    import fitz
    pdf = os.path.join(TMP, "mixed-text.pdf")
    doc = fitz.open()
    p1 = doc.new_page(width=595, height=842)
    lines = ["This page has a usable text layer.",
             "The lines fit inside the page geometry.",
             "It should be read without OCR.",
             "A fourth line makes the block unambiguous."]
    for i, line in enumerate(lines):
        p1.insert_text((72, 100 + i * 22), line, fontsize=11)
    doc.new_page(width=595, height=842)  # blank page: no text layer
    doc.save(pdf)
    doc.close()
    run = Run("col", pdf, os.path.join(TMP, "run-mixed-text"))
    try:
        prep = run.prepare()
        plan = prep["plan"]
        if not plan.get("ocr_engine"):
            return
        plan["engine"] = "text_layer"
        got = run.sample(plan, pages=[1, 2])["results"]
        eq("文本层页仍走 text_layer", got[0]["engine"], "text_layer")
        eq("文本层页 source", got[0]["source"], "text_layer")
        eq("空白页回退 OCR", got[1]["engine"], plan["ocr_engine"])
        eq("空白页 source=ocr", got[1]["source"], "ocr")
    finally:
        run.close()


def test_page_cache_keys(prep, run):
    plan = prep["plan"]
    ph = run._param_hash(plan)
    sha = plan["pdf_sha256"]
    rec = run.cache.get(1, engine="text_layer", params_hash=ph, pdf_sha256=sha)
    check("缓存命中 page1", bool(rec))
    eq("缓存记录 plan_engine", rec.get("plan_engine"), "text_layer")
    check("缓存记录 chars>0", int(rec.get("chars") or 0) > 0)
    check("缓存键 engine 不匹配则 miss",
          run.cache.get(1, engine="vision") is None)
    check("缓存键 params_hash 不匹配则 miss",
          run.cache.get(1, params_hash="deadbeef") is None)
    check("缓存键 pdf_sha256 不匹配则 miss",
          run.cache.get(1, pdf_sha256="0" * 64) is None)
    entries = run.cache.manifest_entries()
    check("manifest 逐页追加", len(entries) >= 2)
    keys = {"page", "pdf_sha256", "plan_engine", "engine", "params_hash", "ts"}
    check("manifest 字段齐全", keys.issubset(entries[0].keys()))
    eq("params_hash 规范化顺序",
       params_hash({"a": 1, "b": 2}), params_hash({"b": 2, "a": 1}))
    check("params_hash 对参数敏感",
          params_hash({"a": 1}) != params_hash({"a": 2}))
    eq("缓存 pages 枚举", run.cache.pages()[:2], [1, 2])


def test_batch_resume(prep, run):
    plan = prep["plan"]
    calls = []

    def on_progress(payload):
        calls.append(payload)
        if payload["done"] == 2:
            raise RuntimeError("模拟 Host 中断")

    try:
        run.batch(plan, on_progress=on_progress)
    except RuntimeError as exc:
        check("batch 回调异常可中断", "模拟 Host 中断" in str(exc))
    eq("中断时已有 4 页缓存", run.cache.pages(), [1, 2, 3, 4])
    eq("中断回调次数（含缓存命中页）", len(calls), 4)
    eq("中断发生在第 4 页", calls[-1]["page"], 4)

    r2 = Run("col", run.pdf_path, run.run_dir)
    try:
        info = r2.resume_info()
        eq("续跑 done=4", info["done"], 4)
        eq("续跑 pending=[5,6]", info["pending_pages"], [5, 6])
        eq("续跑 next_step=batch", info["next_step"], "batch")
        eq("续跑 can_resume", info["can_resume"], True)
        out = r2.batch(plan)
        eq("续跑 done 2", out["done"], 2)
        eq("续跑 skipped 4", out["skipped"], 4)
        eq("续跑 failed 0", out["failed"], 0)
        eq("续跑 complete", out["complete"], True)
        again = r2.batch(plan)
        eq("重跑全部 skipped", again["skipped"], 6)
        eq("重跑 done 0", again["done"], 0)
        eq("manifest 每次抽取一行", len(r2.cache.manifest_entries()), 6)
        eq("text_layer 成功后不留页图", r2.cache.image_pages(), [])
        info2 = r2.resume_info()
        eq("batch 后 next_step=assemble", info2["next_step"], "assemble")
        eq("batch 后 progress 100", info2["progress"], 100.0)

        r3 = Run("col", run.pdf_path, run.run_dir)
        try:
            roundtrip = json.loads(json.dumps(plan, ensure_ascii=False))
            out3 = r3.batch(roundtrip)
            eq("plan 经 JSON 往返仍全命中", out3["skipped"], 6)
            eq("plan 经 JSON 往返 failed", out3["failed"], 0)
        finally:
            r3.close()
        return r2
    except Exception:
        r2.close()
        raise


def test_assemble_and_qa(prep, run2):
    plan = prep["plan"]
    expect_ocr_error("未 assemble 前 qa 报错", run2.qa, "qa_not_ready")
    try:
        a = run2.assemble(plan)
    except Exception:
        raise

    md = a["md"]
    check("assemble 写 book.md", os.path.isfile(a["md_path"]))
    order, fm = parse_frontmatter(md)
    eq("frontmatter 8 字段顺序", order,
       ["book", "author", "year", "slug", "source_pdf",
        "pdf_pages", "book_pages", "page_offset"])
    eq("frontmatter book", fm["book"], "A Test Book of Cadences")
    eq("frontmatter author", fm["author"], "Test Author")
    eq("frontmatter year", fm["year"], "2020")
    eq("frontmatter pdf_pages", fm["pdf_pages"], "6")
    eq("frontmatter book_pages", fm["book_pages"], "1-6")
    eq("frontmatter page_offset", fm["page_offset"], "book = pdf")
    eq("frontmatter source_pdf", fm["source_pdf"], "text.pdf")
    eq("frontmatter slug", fm["slug"], "a-test-book-of-cadences")

    eq("页标数量", len(PAGE_RE.findall(md)), 6)
    eq("页标序列", PAGE_RE.findall(md), [str(i) for i in range(1, 7)])
    check("首页页标紧接章标题", "〔p.1〕\n\n## A Test Book of Cadences" in md)
    check("阅读约定行", "> 阅读约定：`〔p.N〕`" in md)

    anchor_lines = [ln for ln in md.splitlines() if ln.startswith("> 🎼")]
    eq("锚点行数量", len(anchor_lines), 1)
    if anchor_lines:
        line = anchor_lines[0]
        check("锚点行例号", "**谱例 Ex. 3.6**" in line)
        check("锚点行标题", "A simple cadence" in line)
        check("锚点行书页与 PDF 页", "**书 p.2 / PDF p.2**" in line)
        check("锚点行说明", "谱面未转写（谱面未做结构化转录）" in line)

    check("附录标题", "## 附录：谱例页码索引" in md)
    check("附录表头", "| 例号 | 标题 | 书页 | PDF页 |" in md)
    check("附录行", "| Ex. 3.6 | A simple cadence | 2 | 2 |" in md)

    eq("anchors 数量", len(a["anchors"]), 1)
    if a["anchors"]:
        eq("anchor id", a["anchors"][0]["id"], "ex-3.6")
        eq("anchor 书页", a["anchors"][0]["page"], 2)
        eq("anchor PDF 页", a["anchors"][0]["pdf"], 2)
    eq("page_map 行数", len(a["page_map"]), 6)
    eq("page_map 书页", [r["book_page"] for r in a["page_map"]], [1, 2, 3, 4, 5, 6])
    check("page_map source=folio",
          all(r["source"] == "folio" for r in a["page_map"]))
    eq("meta 模式 folio", a["meta"]["kind"], "folio")
    eq("meta 无分段跳变", a["meta"]["jumps"], [])
    eq("stats unknown_pages", a["stats"]["unknown_pages"], 0)
    eq("stats anchors", a["stats"]["anchors"], 1)
    check("assemble 结果 JSON 可序列化",
          isinstance(json.dumps(a, ensure_ascii=False), str))
    for key in ("page_map", "anchors", "assemble"):
        check("assemble 落盘 %s" % key, os.path.isfile(a["files"][key]))
    check("page_map.csv 表头", open(a["files"]["page_map"], encoding="utf-8")
          .readline().strip() == "pdf_page,book_page,source,chars,engine")

    qa = run2.qa()
    eq("QA 六项", len(qa["checks"]), 6)
    eq("QA 全通过", qa["passed"], True)
    eq("QA summary", qa["summary"], "6/6 项通过")
    eq("QA 页数守恒", checks_by_id(qa)["page_conservation"]["ok"], True)
    eq("QA 引用解析率", checks_by_id(qa)["reference_resolution"]["value"], 100.0)
    check("qa.json 落盘", os.path.isfile(os.path.join(run2.run_dir, "qa.json")))
    check("QA 结果 JSON 可序列化",
          isinstance(json.dumps(qa, ensure_ascii=False), str))
    info = run2.resume_info()
    eq("qa 后 next_step=done", info["next_step"], "done")
    eq("qa 后 cache pages", info["cache"]["pages"], 6)

    # 幂等：同一 run_dir 新实例再 assemble，输出逐字节一致
    r4 = Run("col", run2.pdf_path, run2.run_dir)
    try:
        a2 = r4.assemble(plan)
        eq("重复 assemble md 一致", a2["md"], md)
        qa2 = r4.qa()
        eq("重复 assemble 后 QA 仍通过", qa2["passed"], True)
    finally:
        r4.close()


def test_offset_page_map():
    pdf = os.path.join(TMP, "offset.pdf")
    make_text_pdf(pdf, folios=[1, 2, 3, 9, 10, 11])
    run = Run("col", pdf, os.path.join(TMP, "run-offset"))
    try:
        prep = run.prepare()
        eq("偏移 PDF kind", prep["profile"]["kind"], "text_layer")
        plan = prep["plan"]
        out = run.batch(plan)
        eq("偏移 batch complete", out["complete"], True)
        a = run.assemble(plan)
        eq("偏移页标", PAGE_RE.findall(a["md"]), ["1", "2", "3", "9", "10", "11"])
        eq("偏移 page_map 书页",
           [r["book_page"] for r in a["page_map"]], [1, 2, 3, 9, 10, 11])
        eq("偏移 meta.segs", a["meta"]["segs"], [[1, 3, 0], [4, 6, 5]])
        eq("偏移 meta.jumps", a["meta"]["jumps"], [{"pdf": 4, "offset": 5}])
        check("偏移 frontmatter 两段",
              "pdf 1-3: book = pdf" in a["frontmatter"]["page_offset"]
              and "pdf 4-6: book = pdf + 5" in a["frontmatter"]["page_offset"])
        qa = run.qa()
        eq("偏移 QA 页码单调", checks_by_id(qa)["page_monotonic"]["ok"], True)
        eq("偏移 QA 全通过", qa["passed"], True)
        return prep
    finally:
        run.close()


def test_synthetic_page_numbering():
    """无印刷页码的 PDF 必须退配合成页号，而不是判成 markers:missing。"""
    pdf = os.path.join(TMP, "no-folio.pdf")
    make_text_pdf(pdf, folios=[None, None, None, None, None, None])
    run = Run("col", pdf, os.path.join(TMP, "run-no-folio"))
    try:
        prep = run.prepare()
        plan = prep["plan"]
        eq("无页码 plan.numbering 默认 auto", plan.get("numbering"), "auto")
        run.batch(plan)
        a = run.assemble(plan)
        eq("合成页号 book_page", [r["book_page"] for r in a["page_map"]],
           [1, 2, 3, 4, 5, 6])
        check("合成页号 source=synthetic",
              all(r["source"] == "synthetic" for r in a["page_map"]))
        eq("合成页标序列", PAGE_RE.findall(a["md"]),
           [str(i) for i in range(1, 7)])
        eq("合成 frontmatter numbering",
           a["frontmatter"].get("numbering"), "synthetic-pdf")
        check("合成 page_offset 明确说明",
              "合成页号" in a["frontmatter"]["page_offset"],
              a["frontmatter"]["page_offset"])
        check("合成页面说明", "不是纸书页码" in a["md"])
        eq("合成 anchor 书页", a["anchors"][0]["page"], 2)
        qa = run.qa()
        eq("合成 QA 页数守恒",
           checks_by_id(qa)["page_conservation"]["ok"], True)
        eq("合成 QA 页码单调",
           checks_by_id(qa)["page_monotonic"]["ok"], True)
    finally:
        run.close()

    # 显式 folio：不伪造，仍保留未知页标（供阶段 2 人工处理）。
    run = Run("col", pdf, os.path.join(TMP, "run-no-folio-strict"))
    try:
        prep = run.prepare()
        plan = prep["plan"]
        plan["numbering"] = "folio"
        run.batch(plan)
        a = run.assemble(plan)
        check("folio 严格模式不合成",
              all(r["book_page"] is None for r in a["page_map"]))
        check("folio 严格模式保留未知页标", "〔p.??/pdf.1〕" in a["md"])
    finally:
        run.close()

    # 显式 synthetic：即使有印刷页码，也按 PDF 页号统一编号。
    pdf2 = os.path.join(TMP, "folio-synthetic.pdf")
    make_text_pdf(pdf2, folios=[5, 6, 7, 8, 9, 10])
    run = Run("col", pdf2, os.path.join(TMP, "run-force-synthetic"))
    try:
        prep = run.prepare()
        plan = prep["plan"]
        plan["numbering"] = "synthetic"
        run.batch(plan)
        a = run.assemble(plan)
        eq("显式合成页标", PAGE_RE.findall(a["md"]),
           [str(i) for i in range(1, 7)])
        eq("显式合成 book_page", [r["book_page"] for r in a["page_map"]],
           [1, 2, 3, 4, 5, 6])
    finally:
        run.close()


def test_page_map_order_guard():
    """目录页的条目页码能凑出假分段；与页序冲突时必须丢支持度小的那段。"""
    from server.ocr.run import _drop_order_conflicts, folio_digits

    # 页码同形字母归一：'31б' -> 316、'l0' -> 10；纯罗马数字与正文词不动。
    eq("页脚 31б 归一", folio_digits("31б"), "316")
    eq("页脚 l0 归一", folio_digits("l0"), "10")
    eq("纯罗马数字不归一", folio_digits("III"), None)
    eq("正文词不归一", folio_digits("So"), None)
    eq("单字符不归一", folio_digits("5"), None)

    toc = {"step": 1, "intercept": 222, "first": 2, "last": 4,
           "support": 3, "weight": 3.0}
    real = [
        {"step": 2, "intercept": -7, "first": 10, "last": 50,
         "support": 41, "weight": 41.0},
        {"step": 2, "intercept": 116, "first": 79, "last": 164,
         "support": 80, "weight": 80.0},
    ]
    eq("冲突分段被丢弃",
       [s["intercept"] for s in _drop_order_conflicts([toc] + real)], [-7, 116])
    eq("无冲突分段全保留", len(_drop_order_conflicts(real)), 2)

    pdf = build_text_pdf("order-guard.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-order-guard"))
    try:
        def rec(page, nums):
            lines = []
            for num, x in nums:
                lines.append({"text": str(num), "x": x, "y": 0.06,
                              "h": 0.01, "w": 0.05, "conf": 1.0,
                              "size": 0.01})
            return {"page": page, "text": "", "chars": 1, "lines": lines}

        recs = [rec(p, [(222 + p, 0.90)]) for p in (1, 2, 3)]
        recs += [rec(p, [(2 * p - 2, 0.08), (2 * p - 1, 0.92)])
                 for p in range(5, 11)]
        out, meta = run._build_page_map(recs, {"pdf_pages": 10, "prior": None})
        by_page = {r["page"]: r.get("book_page") for r in out}
        check("假分段未污染正文章节",
              [by_page[p] for p in range(5, 11)] == [8, 10, 12, 14, 16, 18],
              [by_page[p] for p in range(5, 11)])
        check("没有 225 级假映射",
              all((v or 0) < 225 for v in by_page.values()), by_page)
        eq("冲突后仅剩一条分段", len(meta["segments"]), 1)
    finally:
        run.close()


def test_caption_not_running_head():
    """题注不能当页眉页脚整批删；补题注标题不能吃掉正文行。"""
    pdf = build_text_pdf("caption.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-caption"))
    try:
        def rec(page, caption, extra=None):
            word = ["one", "two", "three", "four", "five"][page - 1]
            lines = [
                {"text": caption, "x": 0.08, "y": 0.09, "h": 0.012,
                 "w": 0.10, "conf": 1.0, "size": 0.012},
                {"text": "Body line %s follows the caption and must stay."
                         % word,
                 "x": 0.08, "y": 0.12, "h": 0.018, "w": 0.36,
                 "conf": 1.0, "size": 0.018},
                {"text": "Second body line %s of ordinary text for weight."
                         % word,
                 "x": 0.08, "y": 0.16, "h": 0.018, "w": 0.36,
                 "conf": 1.0, "size": 0.018},
            ]
            if extra:
                lines.append(extra)
            return {"page": page, "text": "", "chars": 1, "lines": lines}

        recs = [rec(p, "Figure %d" % (10 + p)) for p in range(1, 6)]
        hf = Run._hf_keys(recs)
        check("题注不进页眉页脚集合", "figure #" not in hf, hf)
        items = run._page_items(recs[0], hf, {}, spread=False)
        anchors = [i for i in items if i["kind"] == "anchor"]
        eq("题注成为锚点", len(anchors), 1)
        eq("锚点编号归一", anchors[0]["display"], "Fig. 11")
        body = " ".join(i["text"] for i in items if i["kind"] == "para")
        check("补题注标题不吃正文", "must stay" in body, body[:80])

        # 版心中间出现与页眉同名的行是正文，不能跟着删。
        mid = rec(1, "Figure 12", {"text": "FINGERING", "x": 0.08,
                                   "y": 0.50, "h": 0.020, "w": 0.10,
                                   "conf": 1.0, "size": 0.020})
        mid_items = run._page_items(mid, {"fingering"}, {}, spread=False)
        mid_body = " ".join(i["text"] for i in mid_items
                            if i["kind"] in ("para", "heading"))
        check("版心同名行不删", "FINGERING" in mid_body, mid_body[:80])
    finally:
        run.close()


def test_cancel_active():
    """取消/退出时要杀掉取字子进程，不能只置任务标志。"""
    result = {}

    def worker():
        try:
            result["cp"] = engines._run(["sleep", "30"], 60, "sleep")
        except Exception as exc:  # noqa: BLE001
            result["error"] = exc

    thread = threading.Thread(target=worker, daemon=True)
    thread.start()
    deadline = time.time() + 5
    while not engines._ACTIVE and time.time() < deadline:
        time.sleep(0.02)
    check("取字子进程已登记", bool(engines._ACTIVE))
    cancelled = engines.cancel_active()
    thread.join(5)
    proc = result.get("cp")
    check("cancel_active 杀掉了子进程",
          cancelled > 0 and proc is not None and proc.returncode != 0,
          {"cancelled": cancelled, "result": result})


def test_spread_page_map():
    """step=2 跨页扫描：每个 PDF 页要同时挂左页和右页。"""
    pdf = build_text_pdf("spread-map.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-spread-map"))

    def rec(page, number, x):
        return {
            "page": page,
            "text": "%s left %s right %s" % (number, page, page),
            "chars": 1,
            "lines": [
                {"text": str(number), "x": x, "y": 0.95, "h": 0.01,
                 "w": 0.04, "conf": 1.0, "size": 0.01},
                {"text": "left %s" % page, "x": 0.08, "y": 0.5, "h": 0.02,
                 "w": 0.3, "conf": 1.0, "size": 0.02},
                {"text": "right %s" % page, "x": 0.92, "y": 0.5, "h": 0.02,
                 "w": 0.3, "conf": 1.0, "size": 0.02},
            ],
        }

    try:
        # 检测到的是左页（x 靠左）：book = 2*pdf + 0。
        left_recs = [rec(i, 2 * i, 0.08) for i in range(1, 5)]
        out, meta = run._build_page_map(left_recs, {"pdf_pages": 4, "prior": None})
        eq("跨页 step", meta["segments"][0]["step"], 2)
        eq("跨页左页", [r["page_left"] for r in out], [2, 4, 6, 8])
        eq("跨页右页", [r["page_right"] for r in out], [3, 5, 7, 9])
        check("跨页 source", all(r["page_source_right"] == "spread-right" for r in out))
        plan = {"pdf_pages": 4, "slug": "spread-book",
                "source_pdf": "spread.pdf", "book": "Spread Book",
                "author": "A", "year": 2020}
        md, _anchors, _stats = run._render_markdown(plan, out, meta)
        check("跨页左页标", "〔p.2〕" in md and "〔p.7〕" in md)
        check("跨页右页标", "〔p.3〕" in md and "〔p.9〕" in md)
        check("跨页正文先左后右",
              md.index("left 1") < md.index("right 1"))

        # 检测到的是右页（x 靠右）：值本身是右页，左页应是 value-1。
        right_recs = [rec(i, 2 * i + 1, 0.92) for i in range(1, 5)]
        out2, _meta2 = run._build_page_map(right_recs, {"pdf_pages": 4, "prior": None})
        eq("右页检测左页", [r["page_left"] for r in out2], [2, 4, 6, 8])
        eq("右页检测右页", [r["page_right"] for r in out2], [3, 5, 7, 9])
    finally:
        run.close()


def test_spread_edges_and_dedupe():
    """跨页：左空白 + 右 p.1、重复扫描去重、页标与 page_map 对齐。"""
    pdf = build_text_pdf("spread-edge.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-spread-edge"))
    plan = {"pdf_pages": 10, "slug": "spread-edge",
            "source_pdf": "spread-edge.pdf", "book": "Spread Edge",
            "author": "A", "year": 2020}
    try:
        def folio(num, x):
            return {"text": str(num), "x": x, "y": 0.95, "h": 0.01,
                    "w": 0.04, "conf": 1.0, "size": 0.01}

        def rec(page, left, text):
            return {"page": page, "text": text, "chars": len(text),
                    "lines": [folio(left, 0.08), folio(left + 1, 0.92)]}

        # p4 = 空白左页 + 右页 p.1；p5..p9 = 2/3 ... 10/11。
        recs = [{"page": 4, "chars": 30,
                 "text": "INTRODUCTION body on right page",
                 "lines": [
                     {"text": "INTRODUCTION", "x": 0.55, "y": 0.06,
                      "h": 0.02, "w": 0.2, "conf": 1.0, "size": 0.02},
                     {"text": "body on right page", "x": 0.55, "y": 0.2,
                      "h": 0.02, "w": 0.4, "conf": 1.0, "size": 0.02},
                 ]}]
        recs += [rec(p, 2 * p - 8, "page %d body" % p) for p in range(5, 10)]
        out, meta = run._build_page_map(recs, {"pdf_pages": 10, "prior": None})
        by = {r["page"]: r for r in out}
        eq("跨页首面右页", by[4].get("page_right"), 1)
        eq("跨页首面左页未知", by[4].get("book_page"), None)
        check("跨页首面左页缺失标记", by[4].get("page_left_absent") is True)
        eq("跨页首面后续左页", by[5].get("page_left"), 2)
        md, _anchors, _stats = run._render_markdown(plan, out, meta)
        check("跨页首面 p.1 页标",
              "〔p.1〕" in md and "〔p.??/pdf.4〕" not in md, md[:120])
        eq("跨页首面 p.1 前无假页", md.count("〔p.1〕"), 1)

        # 同一对书页被扫两次，后续书页整体前移两面（真实 p53/p54）：
        # 保留先出现的一页，后一页不再进正文/页标。
        dup = "same words in a different order for duplicate scan test"
        recs = [rec(1, 2, "page one unique body words"),
                rec(2, 4, "page two unique body words"),
                rec(3, 6, "page three unique body words"),
                rec(4, 8, dup),
                rec(5, 8, " ".join(reversed(dup.split()))),
                rec(6, 10, "page six unique body words"),
                rec(7, 12, "page seven unique body words")]
        out2, meta2 = run._build_page_map(recs, {"pdf_pages": 10, "prior": None})
        eq("重复跨页保留首页", [r["page"] for r in out2],
           [1, 2, 3, 4, 6, 7])
        eq("重复跨页记录", meta2.get("duplicates"),
           [{"pdf": 5, "of": 4, "book_left": 8, "book_right": 9}])
    finally:
        run.close()


def test_cover_page_and_header_band():
    """天头 13%–14% 的页码要能读到；第一页无页码时不能反推出假页。"""
    pdf = build_text_pdf("cover-band.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-cover-band"))
    try:
        def rec(page, num=None):
            lines = []
            if num is not None:
                lines.append({"text": str(num), "x": 0.9, "y": 0.14,
                              "h": 0.01, "w": 0.04, "conf": 1.0, "size": 0.01})
            return {"page": page, "text": "", "chars": 1, "lines": lines}

        recs = [rec(1)] + [rec(p, 20 + p) for p in range(2, 7)]
        out, meta = run._build_page_map(recs, {"pdf_pages": 6, "prior": None})
        by = {r["page"]: r for r in out}
        eq("天头页码分段截距", meta["segments"][0]["intercept"], 20)
        eq("天头页码分段首末", (meta["segments"][0]["first"],
                               meta["segments"][0]["last"]), (2, 6))
        eq("第一页无页码不反推", by[1].get("book_page"), None)
        eq("第一页 source unknown", by[1].get("page_source"), "unknown")
        eq("第二页按页码映射", by[2].get("book_page"), 22)
        plan = {"pdf_pages": 6, "slug": "cover-band",
                "source_pdf": "cover-band.pdf", "book": "Cover Band",
                "author": "A", "year": 2020}
        md, _anchors, _stats = run._render_markdown(plan, out, meta)
        check("天头页码不进正文", "\n22\n" not in md, md)
    finally:
        run.close()


def test_folio_decorations_and_columns():
    """装饰页码、谱面成排数字、单页双语双栏的收发边界。"""
    from server.ocr.run import column_gutter

    pdf = build_text_pdf("design.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-design"))

    def line(text, x, y, w, h=0.02, size=None):
        return {"text": text, "x": x, "y": y, "h": h, "w": w,
                "conf": 1.0, "size": size or h}

    def body_lines(x=0.10, w=0.80):
        return [line("Body line %d of ordinary prose for weight." % i,
                     x, 0.20 + 0.04 * i, w, 0.018) for i in range(3)]

    try:
        # 1) reber 式两侧破折号页码："- 46 -" 要认成 46，且不留在正文。
        decorated = body_lines() + [line("- 46 -", 0.44, 0.09, 0.09, 0.016)]
        rec = {"page": 50, "lines": decorated, "text": "", "chars": 1}
        eq("装饰页码识别", [c[0] for c in run._folio_candidates(rec)], [46])
        items = run._page_items(rec, set(), {}, spread=False)
        body = " ".join(i["text"] for i in items
                        if i["kind"] in ("para", "heading"))
        check("装饰页码不留在正文", "46" not in body, body[:80])

        # 2) 谱例页成排的数字低音（insanguine p8 那种一行 10 个）：不当页码，
        #    也不从正文整行删掉——删错比留着贵。
        row = [line("Ogni volta, che il partimento ha #6a e b", 0.06, 0.045,
                    0.42, 0.018),
               line("Every time the partimento has a #6th and", 0.51, 0.045,
                    0.42, 0.018)]
        nums = ["35", "65", "39", "65", "39", "65", "39", "63"]
        row += [line(n, 0.27 + 0.04 * i, 0.87, 0.009, 0.032)
                for i, n in enumerate(nums)]
        rec_row = {"page": 8, "lines": row, "text": "", "chars": 1}
        check("成排数字不当页码", run._folio_candidates(rec_row) == [],
              run._folio_candidates(rec_row))
        row_items = run._page_items(rec_row, set(), {}, spread=False)
        row_body = " ".join(i["text"] for i in row_items
                            if i["kind"] in ("para", "heading"))
        eq("成排数字不从正文删", sum(1 for n in nums if n in row_body), 8)

        # 3) 孤立页码（哪怕贴页脚）仍要认。
        solo = body_lines() + [line("58", 0.48, 0.87, 0.03, 0.016)]
        eq("孤立页脚页码仍认",
           [c[0] for c in run._folio_candidates(
               {"page": 58, "lines": solo, "text": "", "chars": 1})], [58])

        # 4) 单页双语双栏：栏缝在 0.49 附近，出稿先整栏意文再整栏英文。
        paired = []
        for i in range(6):
            y = 0.15 + 0.05 * i
            paired.append(line("Italian prose line %d about cadences." % i,
                               0.06, y, 0.42, 0.018))
            paired.append(line("English prose line %d about cadences." % i,
                               0.51, y, 0.42, 0.018))
        gutter = column_gutter(paired)
        check("双栏栏缝", gutter is not None and 0.45 < gutter < 0.56, gutter)
        rec_col = {"page": 30, "book_page": 30, "lines": paired,
                   "text": "", "chars": 1}
        col_items = run._page_items(rec_col, set(), {}, spread=False)
        joined = " ".join(i["text"] for i in col_items
                          if i["kind"] in ("para", "heading"))
        check("先左栏后右栏",
              joined.index("Italian prose line 0")
              < joined.index("English prose line 0"), joined[:120])

        # 5) 逐行交替双语（paisiello 那种整行横跨版心）：不能按 x 切栏。
        alternating = []
        for i in range(5):
            alternating.append(line(
                "Italian alternating line %d spanning the measure." % i,
                0.18, 0.20 + 0.06 * i, 0.66, 0.018))
            alternating.append(line(
                "English alternating line %d spanning the measure." % i,
                0.18, 0.232 + 0.06 * i, 0.66, 0.018))
        eq("逐行双语不切栏", column_gutter(alternating), None)
    finally:
        run.close()


def test_allow_missing():
    pdf = build_text_pdf("allow-missing.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-missing"))
    try:
        prep = run.prepare()
        plan = dict(prep["plan"])
        expect_ocr_error("缺页 assemble 报错", lambda: run.assemble(plan),
                         "pages_missing")
        plan["allow_missing"] = True
        a = run.assemble(plan)
        eq("allow_missing 页标数", len(PAGE_RE.findall(a["md"])), 0)
        eq("allow_missing 未知页标数",
           len(re.findall(r"〔p\.\?\?/pdf\.\d+〕", a["md"])), 6)
        eq("allow_missing missing_pages", a["missing_pages"], [1, 2, 3, 4, 5, 6])
        check("allow_missing page_map 全 unknown",
              all(r["source"] == "unknown" and r["book_page"] is None
                  for r in a["page_map"]))
        eq("allow_missing 页数守恒",
           checks_by_id(run.qa())["page_conservation"]["ok"], True)
    finally:
        run.close()


def test_scan_and_engines():
    pdf = os.path.join(TMP, "scan.pdf")
    make_scan_pdf(pdf)
    prof = profile_mod.classify(pdf)
    eq("scan kind", prof["kind"], "scan")
    eq("scan spread", prof["spread"], False)
    check("scan needs_ocr", profile_mod.needs_ocr(prof) is True)
    eq("scan profile JSON", isinstance(json.dumps(prof), str), True)

    has_ocr = engines.vision_available() or engines.tesseract_available()
    run = Run("col", pdf, os.path.join(TMP, "run-scan"))
    try:
        if not has_ocr:
            expect_engine_error("无 OCR 引擎 prepare 报错", run.prepare,
                                "engine_unavailable")
            return
        prep = run.prepare()
        plan = prep["plan"]
        check("scan plan 引擎为 OCR", plan["engine"] in ("vision", "tesseract"))
        s = run.sample(plan, pages=[1])
        eq("scan sample 无错误", s["metrics"]["errors"], 0)
        eq("scan sample needs_ocr", s["needs_ocr"], True)
        check("scan sample 有文字", s["metrics"]["chars_total"] >= 10,
              s["metrics"])
        check("scan sample 保留页图",
              os.path.isfile(run.cache.image_path(1)))
        eq("scan sample 引擎", s["results"][0]["engine"], plan["engine"])

        if engines.tesseract_available():
            tplan = dict(plan)
            tplan["engine"] = "tesseract"
            tplan["ocr_engine"] = "tesseract"
            tplan["langs"] = "en-US"
            ts = run.sample(tplan, pages=[1])
            eq("tesseract sample 无错误", ts["metrics"]["errors"], 0)
            check("tesseract sample 有文字", ts["metrics"]["chars_total"] >= 10)
            rec = run.cache.get(1, engine="tesseract",
                                params_hash=run._param_hash(tplan),
                                pdf_sha256=tplan["pdf_sha256"])
            check("tesseract 记录", bool(rec) and rec.get("engine") == "tesseract")
            if rec:
                check("tesseract 置信度", float(rec.get("confidence") or 0) > 0.5)
                check("tesseract 行坐标归一化",
                      all(0.0 <= float(l["x"]) <= 1.0 and
                          0.0 <= float(l["y"]) <= 1.0 for l in rec["lines"]))
            expect_engine_error(
                "tesseract 未知语言报清晰错误",
                lambda: engines.extract_page("tesseract",
                                             run.cache.image_path(1),
                                             "xx-unknown-lang"),
                "engine_unavailable",
            )
    finally:
        run.close()


def test_text_layer_engine_errors():
    pdf = build_text_pdf("engine-errors.pdf")
    raw = engines.extract_page("text_layer", pdf, "en-US", 10, page=1)
    eq("text_layer 引擎名", raw["engine"], "text_layer")
    check("text_layer 有行", bool(raw["lines"]))
    check("text_layer 行坐标归一化",
          all(0.0 <= float(l["x"]) <= 1.0 and 0.0 <= float(l["y"]) <= 1.0
              for l in raw["lines"]))
    check("text_layer 结果 JSON 可序列化",
          isinstance(json.dumps(raw, ensure_ascii=False), str))
    expect_engine_error("text_layer 页码越界",
                        lambda: engines.extract_page("text_layer", pdf, page=99),
                        "page_out_of_range")
    expect_engine_error("text_layer 缺 page 参数",
                        lambda: engines.extract_page("text_layer", pdf),
                        "page_required")
    expect_engine_error("未知引擎",
                        lambda: engines.extract_page("bogus", pdf),
                        "unknown_engine")
    try:
        Run("col", pdf, os.path.join(TMP, "run-bad"), engine="bogus")
    except OcrError as exc:
        eq("Run 未知引擎构造错误", exc.code, "bad_engine")
    else:
        check("Run 未知引擎构造错误", False, "没有抛错")
    expect_ocr_error("PDF 不存在",
                     lambda: Run("col", os.path.join(TMP, "nope.pdf"),
                                 os.path.join(TMP, "run-nope")),
                     "pdf_missing")


def test_profile_callback():
    pdf = build_text_pdf("profile-cb.pdf")
    prof = profile_mod.classify(
        pdf, pages=[1],
        vision=lambda draft: {"kind": "scan", "engine": "vision",
                              "langs": "fr-FR", "confidence": 0.9},
    )
    eq("vision 回调 kind 覆盖", prof["kind"], "scan")
    eq("vision 回调 engine 覆盖", prof["engine"], "vision")
    eq("vision 回调 langs 覆盖", prof["langs"], "fr-FR")
    eq("vision 回调标记", prof["vision_callback"], True)
    check("vision 回调结果 JSON", isinstance(json.dumps(prof), str))


def test_qa_negative():
    # 页数守恒
    r = qa_mod.run_qa("〔p.1〕a\n\n〔p.2〕b\n", [], [{"pdf_page": 1},
                                                    {"pdf_page": 2}], 3)
    eq("QA 负例页数守恒", checks_by_id(r)["page_conservation"]["ok"], False)
    # 页码单调（p.1 -> p.3 无分段解释）
    md = "〔p.1〕a\n\n〔p.3〕b\n"
    r = qa_mod.run_qa(md, [], [{"pdf_page": 1}, {"pdf_page": 2}], 2)
    eq("QA 负例页码单调", checks_by_id(r)["page_monotonic"]["ok"], False)
    # 引用解析率
    r = qa_mod.run_qa("〔p.1〕See Example 3.6 for the cadence.\n", [],
                      [{"pdf_page": 1}], 1)
    eq("QA 负例引用解析", checks_by_id(r)["reference_resolution"]["ok"], False)
    # 噪声
    body = "\n".join(["12"] * 12)
    r = qa_mod.run_qa("〔p.1〕" + body + "\n", [], [{"pdf_page": 1}], 1)
    eq("QA 负例噪声", checks_by_id(r)["noise_residue"]["ok"], False)
    # 异常字符
    body = "Ж" * 200
    r = qa_mod.run_qa("〔p.1〕" + body + "\n", [], [{"pdf_page": 1}], 1)
    eq("QA 负例异常字符", checks_by_id(r)["abnormal_chars"]["ok"], False)

    # 书页口径：page_map 有 2 个书页时，pdf_pages 不应再当预期
    pm = [{"pdf_page": 1, "book_page": 1}, {"pdf_page": 2, "book_page": 2}]
    r = qa_mod.run_qa("〔p.1〕a\n\n〔p.2〕b\n", [], pm, 100)
    eq("QA 书页守恒按 page_map", checks_by_id(r)["page_conservation"]["ok"], True)
    eq("QA 书页守恒期望值", checks_by_id(r)["page_conservation"]["threshold"], 2)
    # 已知页 + 未知页（封面/罗马数字前言）各占一个页标，预期要相加
    pm = [{"pdf_page": 1, "book_page": 1},
          {"pdf_page": 2, "book_page": 2},
          {"pdf_page": 3, "book_page": None}]
    r = qa_mod.run_qa("〔p.1〕a\n\n〔p.2〕b\n\n〔p.??/pdf.3〕c\n",
                      [], pm, 3)
    eq("QA 已知+未知页守恒",
       checks_by_id(r)["page_conservation"]["ok"], True)
    eq("QA 已知+未知页预期",
       checks_by_id(r)["page_conservation"]["threshold"], 3)
    # 重复页标：p.1 出现两次，即使总数对也要 fail
    pm = [{"pdf_page": 1, "book_page": 1}]
    r = qa_mod.run_qa("〔p.1〕a\n\n〔p.1〕b\n", [], pm, 1)
    eq("QA 重复页标 fail", checks_by_id(r)["page_conservation"]["ok"], False)
    # 源书缺页：page_map 里没有 2–4，p.1 -> p.5 应允许
    pm = [{"pdf_page": 1, "book_page": 1}, {"pdf_page": 2, "book_page": 5}]
    r = qa_mod.run_qa("〔p.1〕a\n\n〔p.5〕b\n", [], pm, 2)
    eq("QA 源缺页跳变允许", checks_by_id(r)["page_monotonic"]["ok"], True)
    # 假引用：Figure 2. 31 不能拼成 fig-2.31
    anchors = [{"id": "fig-2", "kind": "figure", "page": 1}]
    r = qa_mod.run_qa("〔p.1〕Figure 2. 31 shows the cadence.\n", anchors,
                      [{"pdf_page": 1, "book_page": 1}], 1)
    eq("QA 假引用不合并", checks_by_id(r)["reference_resolution"]["ok"], True)
    # 谱例页裸数字不算噪声
    anchors = [{"id": "ex-1", "kind": "example", "page": 1}]
    body = "\n".join(["12"] * 12)
    r = qa_mod.run_qa("〔p.1〕" + body + "\n", anchors,
                      [{"pdf_page": 1, "book_page": 1}], 1)
    eq("QA 谱例页数字不记噪声", checks_by_id(r)["noise_residue"]["ok"], True)


def test_pdf_changed_and_pages():
    pdf = build_text_pdf("plan-check.pdf")
    run = Run("col", pdf, os.path.join(TMP, "run-plan-check"))
    try:
        prep = run.prepare()
        bad = dict(prep["plan"])
        bad["pdf_sha256"] = "0" * 64
        expect_ocr_error("plan sha 不一致",
                         lambda: run.sample(bad, pages=[1]), "pdf_changed")
        expect_ocr_error("sample 页码全部越界",
                         lambda: run.sample(prep["plan"], pages=[99]),
                         "bad_pages")
        eq("sample 越界页被过滤",
           len(run.sample(prep["plan"], pages=[99, 1])["results"]), 1)
    finally:
        run.close()


def test_page_cache_standalone():
    cache = PageCache(os.path.join(TMP, "cache-alone"))
    rec = {
        "page": 7,
        "pdf_sha256": "a" * 64,
        "plan_engine": "vision",
        "engine": "vision",
        "params_hash": "abc123",
        "text": "hello cache",
        "lines": [],
        "confidence": 0.9,
        "ms": 1,
    }
    path = cache.put(rec)
    check("独立缓存写入", os.path.isfile(path))
    got = cache.get(7, engine="vision", params_hash="abc123",
                    pdf_sha256="a" * 64)
    eq("独立缓存命中 text", got["text"], "hello cache")
    check("独立缓存 plan_engine 不匹配 miss",
          cache.get(7, engine="text_layer") is None)
    eq("独立缓存 manifest", len(cache.manifest_entries()), 1)
    eq("独立缓存 stats pages", cache.stats()["pages"], 1)
    cache.clear_page(7)
    check("clear_page 删除记录", cache.get(7) is None)
    check("clear_page 删除图片", not os.path.isfile(cache.image_path(7)))


def test_text_pdf_engine_unavailable():
    """vision 路径缺失时，Run(engine='vision') 的构造/ prepare 要有清晰错误。"""
    pdf = build_text_pdf("vision-missing.pdf")
    saved = engines.VISION_BIN
    engines.VISION_BIN = os.path.join(TMP, "missing-vision")
    old_env = os.environ.pop("DSH_VISION_OCR_BIN", None)
    try:
        expect_engine_error(
            "Run(engine=vision) 不可用报错",
            lambda: Run("col", pdf, os.path.join(TMP, "run-v"),
                        engine="vision").prepare(),
            "engine_unavailable",
        )
    finally:
        engines.VISION_BIN = saved
        if old_env is not None:
            os.environ["DSH_VISION_OCR_BIN"] = old_env


def test_text_layer_layout_fit():
    """文本层按另一版心排版（长行落在页外）时，取字会整行丢字，必须改走 OCR。"""
    pdf = os.path.join(TMP, "wide-layout.pdf")
    make_wide_layout_pdf(pdf)

    wide = engines.extract_page("text_layer", pdf, "en-US", 10, page=1)
    clean = engines.extract_page("text_layer", pdf, "en-US", 10, page=3)
    check("坏文字层页外的行也能取到",
          "Outside line 4 of broken page 1" in (wide.get("text") or ""),
          (wide.get("text") or "")[:120])
    check("坏文字层页溢出比例超阈值",
          float(wide.get("layout_overflow") or 0) > engines.TEXT_FIT_MAX,
          wide.get("layout_overflow"))
    check("正常文字层页溢出比例为 0",
          float(clean.get("layout_overflow") or 0) <= engines.TEXT_FIT_MAX,
          clean.get("layout_overflow"))
    eq("正常文字层页引擎", clean.get("engine"), "text_layer")

    prof = profile_mod.classify(pdf)
    by_page = {s["page"]: s for s in prof["samples"]}
    check("坏文字层页不算可用文本页",
          float(by_page[1]["text_overflow"]) > engines.TEXT_FIT_MAX, by_page[1])
    check("正常文字层页仍算可用文本页",
          float(by_page[3]["text_overflow"]) <= engines.TEXT_FIT_MAX, by_page[3])
    check("文本覆盖率只算能用的页",
          prof["text_coverage"] < 1.0, prof["text_coverage"])
    check("profile 标注页面几何不匹配",
          any("页面几何不匹配" in n for n in prof["notes"]), prof["notes"])
    check("坏文字层页 kind 不是 text_layer",
          prof["kind"] != "text_layer", prof["kind"])

    if not (engines.vision_available() or engines.tesseract_available()):
        print("SKIP mixed 逐页回退（没有 OCR 引擎）")
        return
    run = Run("col", pdf, os.path.join(TMP, "run-wide"), engine="mixed")
    try:
        plan = run.prepare()["plan"]
        eq("mixed plan 引擎", plan["engine"], "mixed")
        s = run.sample(plan, pages=[1, 3])
        eq("mixed 抽样无错误", s["metrics"]["errors"], 0)
        got = {r["page"]: r for r in s["results"]}
        eq("坏文字层页改走 OCR", got[1]["engine"], plan["ocr_engine"])
        eq("正常文字层页仍取字", got[3]["engine"], "text_layer")
        rec = run.cache.get(1, engine="mixed", params_hash=run._param_hash(plan),
                            pdf_sha256=plan["pdf_sha256"])
        eq("坏文字层页记录退回原因",
           (rec or {}).get("text_layer_rejected"), "layout")
        eq("坏文字层页记录 source=ocr", (rec or {}).get("source"), "ocr")
        rec3 = run.cache.get(3, engine="mixed", params_hash=run._param_hash(plan),
                             pdf_sha256=plan["pdf_sha256"])
        check("正常文字层页没有退回标记",
              not (rec3 or {}).get("text_layer_rejected"), rec3)
    finally:
        run.close()


def test_vision_banding():
    """Vision 整页识别会整段丢行，切带识别要能补回来且不重不漏。"""
    import fitz

    # 纯规则：按页图高度决定切几带
    eq("vision 矮页不切带", engines.vision_band_count(900), 1)
    eq("vision 200dpi A4 切 3 带", engines.vision_band_count(2339), 3)
    eq("vision 单页最多 4 带", engines.vision_band_count(9000),
       engines.VISION_BAND_MAX)
    check("vision 高页至少 2 带", engines.vision_band_count(1430) >= 2)

    # 造一张 40 行正文的页图（200 dpi）：整页识别容易丢行的高密度版面
    src = fitz.open()
    page = src.new_page(width=595, height=842)
    page.insert_text((72, 90), "TOPMARK of the banded page", fontsize=12)
    for k in range(38):
        page.insert_text((72, 120 + k * 17),
                         "body line %02d of the banded test page" % (k + 1),
                         fontsize=9)
    page.insert_text((72, 800), "BOTTOMMARK closes the banded page",
                     fontsize=12)
    pix = page.get_pixmap(dpi=200)
    img = os.path.join(TMP, "banded.png")
    pix.save(img)
    width, height = int(pix.width), int(pix.height)
    del pix
    src.close()

    bands = engines.vision_band_count(height)
    check("banded 页图需要切带", bands >= 2, {"height": height, "bands": bands})

    # 裁带：像素 1:1，宽度不变、高度按比例
    crop = os.path.join(TMP, "banded-crop.png")
    engines._crop_image(img, crop, 0.0, 0.5)
    cw, ch = engines.image_size(crop)
    eq("裁带宽度不变", cw, width)
    check("裁带高度约半页", abs(ch - height * 0.5) <= max(4, height * 0.01),
          {"crop_h": ch, "page_h": height})

    # 矮页仍走整页识别
    tiny = fitz.open()
    tpage = tiny.new_page(width=200, height=120)
    tpage.insert_text((20, 60), "small page", fontsize=10)
    tpng = os.path.join(TMP, "tiny.png")
    tpage.get_pixmap(dpi=72).save(tpng)
    tiny.close()

    if not engines.vision_available():
        print("SKIP vision 切带识别（vision 不可用）")
        return

    eq("矮页整页识别带数", engines.extract_page("vision", tpng, "en-US",
                                               120).get("bands"), 1)

    rec = engines.extract_page("vision", img, "en-US", 120)
    eq("切带识别引擎", rec["engine"], "vision")
    eq("切带识别带数", rec.get("bands"), bands)
    texts = [l["text"] for l in rec["lines"]]
    check("切带识别首行不丢", any("TOPMARK" in t for t in texts), texts[:3])
    check("切带识别末行不丢", any("BOTTOMMARK" in t for t in texts), texts[-3:])
    got = sum(1 for k in range(38)
              if any(("body line %02d" % (k + 1)) in t for t in texts))
    check("切带识别覆盖全部正文行", got >= 36, {"got": got, "lines": len(texts)})
    check("切带识别行坐标归一化",
          all(0.0 <= float(l["y"]) <= 1.0 and 0.0 <= float(l["h"]) <= 1.0
              for l in rec["lines"]))
    check("切带识别 y 单调",
          [l["y"] for l in rec["lines"]] == sorted(l["y"] for l in rec["lines"]))
    check("切带识别无重复行",
          len({(round(float(l["y"]), 3), l["text"]) for l in rec["lines"]})
          == len(rec["lines"]))
    check("切带识别文字含首尾标记",
          "TOPMARK" in (rec.get("text") or "")
          and "BOTTOMMARK" in (rec.get("text") or ""))

    # 某一带识别失败时退回整页，不要让整页失败
    real_crop = engines._crop_image
    calls = {"n": 0}

    def flaky_crop(src_path, dst, y0, y1):
        calls["n"] += 1
        if calls["n"] >= 2:
            raise engines.EngineFailed("band boom", {"engine": "vision"})
        return real_crop(src_path, dst, y0, y1)

    engines._crop_image = flaky_crop
    try:
        fb = engines.extract_page("vision", img, "en-US", 120)
    finally:
        engines._crop_image = real_crop
    check("切带失败退回整页", bool(fb.get("band_fallback")),
          {"bands": fb.get("bands"), "error": fb.get("error")})
    check("退回整页仍有文字", "TOPMARK" in (fb.get("text") or ""))


def test_duplicate_scan_pages():
    """两页完全相同的扫描件应被 aHash 报成重复。"""
    pdf = os.path.join(TMP, "dup.pdf")
    make_scan_pdf(pdf, "Duplicate page test")
    run = Run("col", pdf, os.path.join(TMP, "run-dup"))
    try:
        run.prepare()
        pairs = run.duplicates()
        check("重复扫描检出", len(pairs) >= 1, pairs)
        if pairs:
            eq("重复扫描页码", (pairs[0]["a"], pairs[0]["b"]), (1, 2))
            check("重复扫描距离小", pairs[0]["distance"] <= 2, pairs[0])
    finally:
        run.close()


def main():
    global TMP
    TMP = tempfile.mkdtemp(prefix="dsh-ocr-core-")
    print("临时目录：%s" % TMP)
    try:
        try:
            prep, run = test_prepare_and_plan()
            test_sample_cache(prep, run)
            test_page_cache_keys(prep, run)
            run2 = test_batch_resume(prep, run)
            try:
                test_assemble_and_qa(prep, run2)
            finally:
                run2.close()
            run.close()

            test_offset_page_map()
            test_synthetic_page_numbering()
            test_spread_page_map()
            test_spread_edges_and_dedupe()
            test_cover_page_and_header_band()
            test_page_map_order_guard()
            test_caption_not_running_head()
            test_folio_decorations_and_columns()
            test_cancel_active()
            test_allow_missing()
            test_scan_and_engines()
            test_text_layer_layout_fit()
            test_vision_banding()
            test_duplicate_scan_pages()
            test_text_layer_page_fallback()
            test_text_layer_engine_errors()
            test_profile_callback()
            test_qa_negative()
            test_pdf_changed_and_pages()
            test_page_cache_standalone()
            test_text_pdf_engine_unavailable()
        except Exception:  # noqa: BLE001 - 让意外异常也计入失败
            traceback.print_exc()
            FAILS.append("未捕获异常（见上方 traceback）")
    finally:
        shutil.rmtree(TMP, ignore_errors=True)

    print("\n%d 项检查，%d 项失败" % (CHECKS[0], len(FAILS)))
    if FAILS:
        for f in FAILS:
            print("  - %s" % f)
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
