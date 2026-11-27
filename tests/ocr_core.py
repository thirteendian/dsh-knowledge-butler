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
        return s1
    finally:
        pass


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
            test_spread_page_map()
            test_cancel_active()
            test_allow_missing()
            test_scan_and_engines()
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
