#!/usr/bin/env python3
"""OCR 批次管理器契约测试（不起 HTTP，直接调 Service）。

用法：
  python3 tests/ocr_batches.py

覆盖：
  - 建批次：阶段 1、快照、baseline
  - 阶段 1 验收门：无改动也能过；编译 + tests/ocr_core.py
  - 批量线程：worker 子进程跑完整本，进度落盘
  - 阶段 2：review / page / fix / reassemble / archive
  - 归档后资料状态为 done、extracted/*.md 存在
退出码 0 = 全绿。
"""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

FAILS = []
CHECKS = [0]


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


def make_text_pdf(path, pages=4, title="Batch Test Book"):
    import fitz

    doc = fitz.open()
    doc.set_metadata({"title": title, "author": "T. Author"})
    for idx in range(1, pages + 1):
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 90), title, fontsize=18)
        for k in range(8):
            page.insert_text(
                (72, 140 + k * 24),
                "Line %d on page %d of the batch contract test." % (k + 1, idx),
                fontsize=11,
            )
        page.insert_text((285, 800), "p.%d" % idx, fontsize=9)
    doc.save(path)
    doc.close()


SYNTH_WORDS = (
    "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi "
    "omicron pi rho sigma tau upsilon phi chi psi omega"
).split()
SYNTH_TEXT = " ".join(SYNTH_WORDS)

QA_CHECKS = (
    ("page_conservation", "页序守恒"),
    ("page_monotonic", "页标单调"),
    ("reference_resolution", "引用可解析"),
    ("anchor_density", "锚点密度"),
    ("noise_residue", "噪声残留"),
    ("abnormal_chars", "异常字符"),
)


def synth_page_text(offset=0):
    return " ".join("term%03d" % (offset + i) for i in range(len(SYNTH_WORDS)))


def qa_report(failed=()):
    """造一份 qa.json：默认六项全绿，failed 里的 id 变成失败项。"""
    failed = set(failed)
    checks = []
    for check_id, label in QA_CHECKS:
        ok = check_id not in failed
        checks.append({
            "id": check_id,
            "name": check_id,
            "label": label,
            "ok": ok,
            "value": 0 if ok else 7,
            "threshold": "<= 3",
            "detail": "" if ok else "%s 有 7 处待人工确认" % label,
        })
    return {
        "checks": checks,
        "passed": not failed,
        "score": round(1 - len(failed) / float(len(checks)), 3),
        "summary": "全部通过" if not failed else "有失败项",
        "stats": {},
    }


def write_synthetic_run(run_dir, pages, duplicates=None, qa=None, meta=None):
    """造一份「已经跑完 OCR」的 run_dir（book.md + assemble/qa/duplicates）。

    pages 是 [(书页号, 正文)]；书页号同时当作 pdf 页号，方便造重复扫描。
    """
    os.makedirs(run_dir, exist_ok=True)
    md = "\n".join("〔p.%d〕\n%s" % (page_no, text) for page_no, text in pages) + "\n"
    md_path = os.path.join(run_dir, "book.md")
    with open(md_path, "w", encoding="utf-8") as handle:
        handle.write(md)
    page_map = [{
        "pdf_page": page_no,
        "book_page": page_no,
        "source": "ocr",
        "chars": len(text),
        "engine": "synthetic",
    } for page_no, text in pages]
    assembled = {
        "md_path": md_path,
        "page_map": page_map,
        "frontmatter": {"book": "Synthetic Book"},
        "anchors": [],
        "stats": {"pages": len(pages), "book_pages": len(pages)},
        "meta": meta or {},
    }
    with open(os.path.join(run_dir, "assemble.json"), "w", encoding="utf-8") as handle:
        json.dump(assembled, handle, ensure_ascii=False)
    if duplicates is not None:
        with open(os.path.join(run_dir, "duplicates.json"), "w",
                  encoding="utf-8") as handle:
            json.dump(duplicates, handle, ensure_ascii=False)
    if qa is not None:
        with open(os.path.join(run_dir, "qa.json"), "w", encoding="utf-8") as handle:
            json.dump(qa, handle, ensure_ascii=False)
    return md_path, md


def attach_run(mgr, batch_id, doc_id, run_dir):
    batch = mgr.get(batch_id)
    for book in batch.get("books") or []:
        if str(book.get("doc_id")) == str(doc_id):
            book["run_dir"] = run_dir
    mgr._save(batch)


def error_code(exc):
    detail = getattr(exc, "detail", None)
    if isinstance(detail, dict):
        return detail.get("code")
    return None


def wait_for(fn, timeout=240, interval=0.5):
    deadline = time.time() + timeout
    while time.time() < deadline:
        value = fn()
        if value:
            return value
        time.sleep(interval)
    return None


def main():
    try:
        import fitz  # noqa: F401
    except ImportError:
        print("SKIP 缺少 PyMuPDF")
        return 0
    tmp = tempfile.mkdtemp(prefix="kb-ocr-batches-")
    svc = None
    try:
        from server.kb.service import Service

        runtime = os.path.join(tmp, "runtime")
        store_path = os.path.join(tmp, "store")
        svc = Service(runtime, plugin_root=ROOT)
        created = svc.create_store(store_path, name="Test Store", collections=["books"])
        store_id = created["store_id"]
        pdf = os.path.join(tmp, "book.pdf")
        make_text_pdf(pdf)
        with open(pdf, "rb") as handle:
            data = handle.read()
        uploaded = svc.upload("books", "book.pdf", data, store_selector=store_id)
        doc_id = uploaded.get("doc_id") or (uploaded.get("doc") or {}).get("doc_id")
        check("upload 得到 doc_id", bool(doc_id), uploaded)
        original_pdf = os.path.join(store_path, "books", "originals", "book.pdf")
        before_pdf_sha = hashlib.sha256(data).hexdigest()

        mgr = svc.batches
        batch = mgr.create([doc_id], store_selector=store_id,
                           collection_selector="books")
        batch_id = batch["id"]
        check("批次 stage1", batch.get("state") == "stage1", batch.get("state"))
        check("批次一本", len(batch.get("books") or []) == 1, batch.get("books"))
        check("快照存在",
              os.path.isfile(os.path.join(mgr._dir(batch_id), "snapshot",
                                          "server", "ocr", "run.py")))
        check("baseline 记录", isinstance(batch.get("baseline_paths"), list))

        cancelled_batch = mgr.create([doc_id], store_selector=store_id,
                                     collection_selector="books")
        cancelled = mgr.cancel(cancelled_batch["id"])
        check("取消后 state=cancelled", cancelled.get("state") == "cancelled",
              cancelled.get("state"))
        active_ids = [row.get("id") for row in
                      (mgr.list(active=True).get("batches") or [])]
        check("取消后不在 active 列表", cancelled_batch["id"] not in active_ids,
              active_ids)

        # 进度条：列表里的 progress/finished/current_book 供资料页显示后台进度。
        from server.kb.batches import _batch_progress, _book_percent, _current_book

        check("_batch_progress 空批次为 0", _batch_progress([]) == (0, 0), _batch_progress([]))
        check(
            "_batch_progress 按页数加权",
            _batch_progress([
                {"status": "ocr_done", "pages": 100, "progress": 100},
                {"status": "running", "pages": 900, "progress": 50},
            ]) == (55, 1),
            _batch_progress([
                {"status": "ocr_done", "pages": 100, "progress": 100},
                {"status": "running", "pages": 900, "progress": 50},
            ]),
        )
        check(
            "_batch_progress 失败的书算跑完",
            _book_percent({"status": "failed"}) == 100.0,
            _book_percent({"status": "failed"}),
        )
        check(
            "_batch_progress 失败的书推进度但不计入已完成",
            _batch_progress([
                {"status": "failed", "pages": 100},
                {"status": "ocr_done", "pages": 100},
                {"status": "pending", "pages": 100},
            ]) == (67, 1),
            _batch_progress([
                {"status": "failed", "pages": 100},
                {"status": "ocr_done", "pages": 100},
                {"status": "pending", "pages": 100},
            ]),
        )
        check(
            "_current_book 带页码",
            _current_book(
                [{"doc_id": "d1", "slug": "s1", "title": "t1", "status": "running",
                  "progress": 42, "page": 78, "total": 164}],
                "d1",
            )
            == {"doc_id": "d1", "slug": "s1", "title": "t1", "status": "running",
                "progress": 42, "page": 78, "total": 164},
            _current_book([{"doc_id": "d1", "status": "running", "page": 78, "total": 164}], "d1"),
        )
        row = [r for r in (mgr.list().get("batches") or []) if r.get("id") == batch_id]
        check("列表带 progress", bool(row) and isinstance(row[0].get("progress"), int),
              row[:1] and row[0].keys())
        check("列表带 finished", bool(row) and isinstance(row[0].get("finished"), int),
              row[:1] and row[0].get("finished"))
        check("列表 current_book 字段存在", bool(row) and "current_book" in row[0],
              row[:1] and row[0].keys())

        sampled = mgr.sample(batch_id, doc_id, [1, 2])
        pages = sampled.get("pages") or []
        check("sample 抽两页", len(pages) == 2, pages)
        check("sample 页有图",
              bool(pages and os.path.isfile(pages[0].get("image") or "")),
              pages[:1])
        check("sample 页有正文",
              bool(pages and "Line 1 on page 1" in (pages[0].get("text") or "")),
              pages[:1])

        # 验收门：没有改动 → 应该通过并启动批量
        gate = mgr.stage1_done(batch_id)
        check("验收门通过", (gate.get("gate") or {}).get("ok") is True,
              gate.get("gate"))
        check("进入 running/stage2",
              gate.get("state") in ("running", "stage2"), gate.get("state"))

        def done():
            row = mgr.get(batch_id)
            return row if row.get("state") in ("stage2", "needs_human", "done") else None

        row = wait_for(done, timeout=240)
        check("批量结束", bool(row), "timeout")
        if row:
            check("批量进入 stage2", row.get("state") == "stage2", row.get("state"))
            book = (row.get("books") or [{}])[0]
            check("书 ocr_done", book.get("status") == "ocr_done", book.get("status"))

            reviewed = mgr.review(batch_id, doc_id)
            check("review 有 md", bool(reviewed.get("md")), reviewed.get("truncated"))
            check("review 有 page_map", bool(reviewed.get("page_map")))

            page = mgr.page(batch_id, doc_id, 1)
            check("page 有图路径", bool(page.get("image")), page)
            check("page 有正文", bool(page.get("text")), page.get("chars"))
            check("page 带 book_page/pdf_page",
                  page.get("book_page") == 1 and page.get("pdf_page") == 1, page)
            page_by_pdf = mgr.page(batch_id, doc_id, pdf_page=1)
            check("page 支持 pdf_page 参数",
                  page_by_pdf.get("book_page") == 1 and page_by_pdf.get("pdf_page") == 1,
                  page_by_pdf)

            before_bad = len(mgr.get(batch_id)["books"][0].get("fixes") or [])
            bad_cases = [
                ("page 不存在", {"page": 99, "text": "x"}),
                ("find 含页标", {"page": 1, "find": "〔p.1〕", "replace": "x"}),
                ("find 匹配不唯一", {"page": 1, "find": "e", "replace": "x"}),
                ("find 找不到", {"page": 1, "find": "not on page", "replace": "x"}),
                ("text 含页标", {"page": 1, "text": "〔p.1〕x"}),
            ]
            for label, bad in bad_cases:
                try:
                    mgr.fix(batch_id, doc_id, [bad])
                    check("fix 拒绝 " + label, False)
                except Exception as exc:
                    check("fix 拒绝 " + label, bool(str(exc)), str(exc))
            after_bad = len(mgr.get(batch_id)["books"][0].get("fixes") or [])
            check("非法 fix 未入库", after_bad == before_bad,
                  {"before": before_bad, "after": after_bad})

            fixes = [
                {"page": 1, "find": "Line 1 on page 1",
                 "replace": "Line 1 on page 1 (fixed)"},
                {"page": 1, "find": "Line 2 on page 1",
                 "replace": "Line 2 on page 1 (fixed)"},
            ]
            mgr.fix(batch_id, doc_id, fixes)
            rebuilt = mgr.reassemble(batch_id, doc_id)
            check("reassemble 应用两条同页修补", rebuilt.get("applied") == 2, rebuilt)
            with open(rebuilt["md_path"], encoding="utf-8") as handle:
                body = handle.read()
            check("修补写进 md", "Line 1 on page 1 (fixed)" in body
                  and "Line 2 on page 1 (fixed)" in body)
            check("同页多条修补不复制页标", body.count("〔p.1〕") == 1,
                  body.count("〔p.1〕"))

            try:
                mgr.rebuild_page_map(batch_id, doc_id, "bogus")
                check("非法 numbering 被拒绝", False)
            except Exception as exc:
                check("非法 numbering 被拒绝", "numbering" in str(exc), str(exc))
            remapped = mgr.rebuild_page_map(batch_id, doc_id, "synthetic")
            rows = remapped.get("page_map") or []
            check("page-map 重建后每页都有合成页号",
                  bool(rows) and all(int(r.get("book_page") or 0) > 0 for r in rows),
                  rows[:3])
            check("page-map 重建重放已有 fix", remapped.get("applied") == 2, remapped)
            with open(remapped["md_path"], encoding="utf-8") as handle:
                body2 = handle.read()
            check("page-map 重建后 fix 仍在正文",
                  "Line 1 on page 1 (fixed)" in body2 and "Line 2 on page 1 (fixed)" in body2)
            decided = mgr.duplicates_decision(
                batch_id, doc_id, [{"a": 1, "b": 2}], "not_duplicate", "单元测试")
            check("重复页判断入库", decided.get("count") == 1,
                  decided)

            try:
                mgr.archive(batch_id, doc_id, force=True)
                check("force 被批次策略拒绝", False)
            except Exception as exc:
                check("force 被批次策略拒绝", "force" in str(exc), str(exc))
            try:
                mgr.archive(batch_id, doc_id)
                check("未 verify 不得归档", False)
            except Exception as exc:
                check("未 verify 不得归档", "verify" in str(exc), str(exc))
            verified = mgr.verify(batch_id, doc_id)
            check("verify 通过", verified.get("ok") is True, verified)
            check("verify 页标数正确",
                  verified.get("markers") == verified.get("expected_pages"), verified)
            annotated = mgr.annotate(batch_id, doc_id, [
                {"pdf_page": 1, "kind": "caption",
                 "bbox": [0.1, 0.2, 0.4, 0.08], "text": "Figure 1"},
            ])
            check("人工标注入库", annotated.get("added") == 1, annotated)
            archived = mgr.archive(batch_id, doc_id)
            check("archive 成功", archived.get("archived") is True, archived)
            col = svc.resolve_collection(svc.resolve_store(store_id), "books")
            doc = col.db.doc(doc_id)
            check("归档后 doc done", doc.get("status") == "done", doc.get("status"))
            check("归档后仍能取页",
                  mgr.page(batch_id, doc_id, pdf_page=1).get("pdf_page") == 1)
            check("归档后 format md", doc.get("format") == "md", doc.get("format"))
            meta = json.loads(doc.get("meta_json") or "{}")
            check("归档携带页级标注",
                  len((meta.get("ocr") or {}).get("page_annotations") or []) >= 1,
                  (meta.get("ocr") or {}).get("page_annotations"))
            audit = svc.aux_audit(store_id, "books")
            check("辅助 PDF 审计干净", audit.get("ok") is True, audit)
            with open(original_pdf, "rb") as handle:
                after_pdf_sha = hashlib.sha256(handle.read()).hexdigest()
            check("原 PDF 字节不变", after_pdf_sha == before_pdf_sha)
            book = mgr._book(mgr.get(batch_id), doc_id)
            aux = os.path.join(book["run_dir"], "tmp_aux.pdf")
            with open(aux, "wb") as handle:
                handle.write(b"%PDF-1.4\n")
            dirty = svc.aux_audit(store_id, "books")
            check("审计发现运行目录临时 PDF",
                  any(item.get("reason") == "temporary_pdf_in_run"
                      for item in dirty.get("suspicious") or []), dirty)
            cleaned = svc.aux_cleanup(store_id, "books")
            check("清理临时 PDF", cleaned.get("removed_count") == 1, cleaned)
            check("清理后审计干净",
                  svc.aux_audit(store_id, "books").get("ok") is True)

            # 归档后再追加 fix：不能因为 status=archived 直接 already，
            # 也不能把 source_pdf 改写成 extracted/*.md。
            mgr.fix(batch_id, doc_id, [
                {"page": 2, "find": "Line 1 on page 2",
                 "replace": "Line 1 on page 2 (late fix)"},
            ])
            mgr.reassemble(batch_id, doc_id)
            late_verify = mgr.verify(batch_id, doc_id)
            check("二次 verify 通过", late_verify.get("ok") is True, late_verify)
            late = mgr.archive(batch_id, doc_id)
            check("二次归档不短路", late.get("already") is not True, late)
            doc = col.db.doc(doc_id)
            extracted = os.path.join(col.path, doc.get("rel_path") or "")
            with open(extracted, encoding="utf-8") as handle:
                final_md = handle.read()
            check("二次归档写入新修补", "Line 1 on page 2 (late fix)" in final_md)
            check("二次归档 source_pdf 仍是 pdf",
                  'source_pdf: "book.pdf"' in final_md,
                  final_md.split("---", 2)[1][:300])
            check("二次归档保留真实书名",
                  'book: "Batch Test Book"' in final_md,
                  final_md.split("---", 2)[1][:300])
            mgr.annotate(batch_id, doc_id, [
                {"pdf_page": 2, "kind": "figure", "bbox": [0.2, 0.3, 0.3, 0.2],
                 "text": "Figure 2"},
            ])
            again = mgr.archive(batch_id, doc_id)
            check("归档后补标注可再归档", again.get("already") is not True, again)
            doc = col.db.doc(doc_id)
            meta = json.loads(doc.get("meta_json") or "{}")
            check("二次归档带上新标注",
                  len((meta.get("ocr") or {}).get("page_annotations") or []) >= 2,
                  (meta.get("ocr") or {}).get("page_annotations"))
            anns = svc.doc_annotations(doc_id, store_id, "books", pdf_page=2)
            check("已归档资料可取标注",
                  any(row.get("source") == "manual"
                      for row in anns.get("annotations") or []), anns)

            final = mgr.get(batch_id)
            check("批次 done", final.get("state") == "done", final.get("state"))
            done_events = [e for e in final.get("events") or []
                           if e.get("event") == "done"]
            check("done 事件不重复", len(done_events) == 1,
                  [e.get("event") for e in final.get("events") or []])

        # ---- 合成书：verify findings 三态 / release 豁免单 / archive 闸门 ----
        synth_docs = []
        for name, title in (("book-two.pdf", "Synthetic Book Two"),
                            ("book-three.pdf", "Synthetic Book Three")):
            path = os.path.join(tmp, name)
            make_text_pdf(path, pages=4, title=title)
            with open(path, "rb") as handle:
                extra = svc.upload("books", name, handle.read(),
                                   store_selector=store_id)
            synth_docs.append(extra.get("doc_id")
                              or (extra.get("doc") or {}).get("doc_id"))
        check("合成书上传两本",
              len([d for d in synth_docs if d]) == 2
              and len(set(synth_docs)) == 2, synth_docs)

        synth = mgr.create(synth_docs, store_selector=store_id,
                           collection_selector="books")
        synth_id = synth["id"]
        run_two = os.path.join(tmp, "run-two")
        run_three = os.path.join(tmp, "run-three")
        resolved_meta = {"duplicates": [
            {"pdf": 4, "of": 3, "book_left": 3, "book_right": 4},
        ]}
        short_text = " ".join(SYNTH_WORDS[:20])  # 与 SYNTH_TEXT 重合 0.833
        other_a = synth_page_text(0)
        other_b = synth_page_text(100)

        # 情形 1：assemble 没去重的重复扫描 + 一对已去重的跨页扫描
        md2_path, md2_body = write_synthetic_run(
            run_two,
            [(1, SYNTH_TEXT), (2, short_text), (3, other_a), (4, other_b)],
            duplicates={"pairs": [{"a": 1, "b": 2}, {"a": 3, "b": 4}]},
            qa=qa_report(),
            meta=resolved_meta,
        )
        attach_run(mgr, synth_id, synth_docs[0], run_two)
        first = mgr.verify(synth_id, synth_docs[0])
        first_blocking = first.get("blocking") or []
        check("确认重复阻塞归档",
              first.get("ok") is False
              and "duplicates:confirmed:1-2" in first_blocking, first_blocking)
        confirmed_row = [f for f in first.get("findings") or []
                         if f.get("id") == "duplicates:confirmed:1-2"]
        check("确认重复不可豁免",
              bool(confirmed_row) and confirmed_row[0].get("waivable") is False,
              confirmed_row[:1])
        check("finding 带 title/detail 供待处理界面显示",
              bool(confirmed_row) and bool(confirmed_row[0].get("title"))
              and bool(confirmed_row[0].get("detail")), confirmed_row[:1])
        dup_info = first.get("duplicates") or {}
        check("已去重的跨页扫描算 resolved",
              dup_info.get("resolved") == 1 and dup_info.get("confirmed") == 1,
              dup_info)
        try:
            mgr.release(synth_id, synth_docs[0], "想绕过重复扫描",
                        ["duplicates:confirmed:1-2"])
            check("硬项不可 release", False)
        except Exception as exc:  # noqa: BLE001 - 只关心错误码
            check("硬项不可 release",
                  error_code(exc) == "release_not_waivable", str(exc))
        try:
            mgr.archive(synth_id, synth_docs[0])
            check("确认重复不得归档", False)
        except Exception as exc:  # noqa: BLE001
            check("确认重复不得归档",
                  error_code(exc) == "release_required", str(exc))

        # 情形 2：同一对页面正文各改一处 → 只是疑似重复，不阻塞
        _, md2_body = write_synthetic_run(
            run_two,
            [(1, SYNTH_TEXT), (2, other_b), (3, other_a), (4, other_b)],
            duplicates={"pairs": [{"a": 1, "b": 2}]},
            qa=qa_report(),
            meta=resolved_meta,
        )
        second = mgr.verify(synth_id, synth_docs[0])
        suspected_row = [f for f in second.get("findings") or []
                         if f.get("id") == "duplicates:suspected:1-2"]
        check("疑似重复不阻塞",
              second.get("ok") is True and not second.get("blocking"),
              second.get("blocking"))
        check("疑似重复可豁免",
              bool(suspected_row)
              and suspected_row[0].get("waivable") is True
              and suspected_row[0].get("blocking") is False,
              suspected_row[:1])

        reason = "两页版式相同，人工确认不是重复扫描"
        released = mgr.release(synth_id, synth_docs[0], reason,
                               ["duplicates:suspected:1-2"])
        check("release 成功",
              released.get("released") is True and released.get("ok") is True
              and released.get("uncovered") == [], released)
        stored = [b for b in mgr.get(synth_id).get("books") or []
                  if str(b.get("doc_id")) == str(synth_docs[0])][0]
        release_rec = stored.get("release") or {}
        check("release 记下豁免单",
              release_rec.get("waived") == ["duplicates:suspected:1-2"]
              and release_rec.get("reason") == reason
              and bool(release_rec.get("md_sha256"))
              and release_rec.get("fixes_count") == 0
              and bool(release_rec.get("verify_checked_at")), release_rec)
        again = mgr.release(synth_id, synth_docs[0], reason,
                            ["duplicates:suspected:1-2",
                             "duplicates:suspected:1-2"])
        check("release 幂等",
              again.get("waived") == ["duplicates:suspected:1-2"], again)

        refreshed = mgr.verify(synth_id, synth_docs[0])
        stored = [b for b in mgr.get(synth_id).get("books") or []
                  if str(b.get("doc_id")) == str(synth_docs[0])][0]
        check("verify 内容没变时豁免单仍然有效",
              (stored.get("release") or {}).get("verify_checked_at")
              == refreshed.get("checked_at"),
              (stored.get("release") or {}).get("verify_checked_at"))

        with open(md2_path, "a", encoding="utf-8") as handle:
            handle.write("这一行是 release 之后才加进来的。\n")
        try:
            mgr.archive(synth_id, synth_docs[0])
            check("release 过期被拦", False)
        except Exception as exc:  # noqa: BLE001
            check("release 过期被拦",
                  error_code(exc) == "release_stale", str(exc))
        with open(md2_path, "w", encoding="utf-8") as handle:
            handle.write(md2_body)
        archived2 = mgr.archive(synth_id, synth_docs[0])
        check("豁免后归档成功", archived2.get("archived") is True, archived2)
        stored = [b for b in mgr.get(synth_id).get("books") or []
                  if str(b.get("doc_id")) == str(synth_docs[0])][0]
        release_rec = stored.get("release") or {}
        check("归档在豁免单上留痕",
              bool(release_rec.get("archived_at"))
              and bool(release_rec.get("archived_md_sha256")), release_rec)

        # 情形 3：硬项（NUL）+ 可豁免的 QA 失败项
        write_synthetic_run(
            run_three,
            [(1, SYNTH_TEXT), (2, "bad \x00 char " + other_a),
             (3, other_a), (4, other_b)],
            duplicates={"pairs": []},
            qa=qa_report(failed=("noise_residue",)),
        )
        attach_run(mgr, synth_id, synth_docs[1], run_three)
        third = mgr.verify(synth_id, synth_docs[1])
        third_blocking = third.get("blocking") or []
        check("NUL 与 QA 失败项都阻塞",
              set(third_blocking) == {"nul", "qa:noise_residue"}, third_blocking)
        nul_row = [f for f in third.get("findings") or []
                   if f.get("id") == "nul"]
        check("NUL 是硬项",
              bool(nul_row) and nul_row[0].get("waivable") is False, nul_row[:1])
        try:
            mgr.release(synth_id, synth_docs[1], "NUL 也放行", ["nul"])
            check("NUL 不可 release", False)
        except Exception as exc:  # noqa: BLE001
            check("NUL 不可 release",
                  error_code(exc) == "release_not_waivable", str(exc))
        try:
            mgr.release(synth_id, synth_docs[1], "只放噪声",
                        ["qa:noise_residue"])
            check("未覆盖全部阻塞项不得落豁免单", False)
        except Exception as exc:  # noqa: BLE001
            detail = getattr(exc, "detail", None) or {}
            check("未覆盖全部阻塞项不得落豁免单",
                  error_code(exc) == "release_incomplete"
                  and detail.get("uncovered") == ["nul"], detail)
        kept0 = [b for b in mgr.get(synth_id).get("books") or []
                 if str(b.get("doc_id")) == str(synth_docs[1])][0]
        check("失败的 release 不留下半张单",
              not kept0.get("release"), kept0.get("release"))
        try:
            mgr.release(synth_id, synth_docs[1], "硬项也放行",
                        ["nul", "qa:noise_residue"], override=True)
            check("结构硬项需要确认语", False)
        except Exception as exc:  # noqa: BLE001
            check("结构硬项需要确认语",
                  error_code(exc) == "release_ack_required", str(exc))
        try:
            mgr.release(synth_id, synth_docs[1], "瞎写一个", ["qa:not-a-check"])
            check("未知 finding 被拒", False)
        except Exception as exc:  # noqa: BLE001
            check("未知 finding 被拒",
                  error_code(exc) == "release_unknown_finding", str(exc))
        hard_rel = mgr.release(
            synth_id, synth_docs[1], "NUL 与噪声人工接受",
            ["nul", "qa:noise_residue"], override=True,
            acknowledge="我接受结构缺陷")
        check("结构硬项显式 override 可放行",
              hard_rel.get("released") is True
              and hard_rel.get("override") is True
              and hard_rel.get("quality") == "incomplete", hard_rel)
        archived_hard = mgr.archive(synth_id, synth_docs[1])
        check("带缺陷归档成功",
              archived_hard.get("archived") is True
              and archived_hard.get("quality") == "incomplete",
              archived_hard)
        hard_book = [b for b in mgr.get(synth_id).get("books") or []
                     if str(b.get("doc_id")) == str(synth_docs[1])][0]
        check("带缺陷归档留痕",
              (hard_book.get("release") or {}).get("override") is True
              and bool((hard_book.get("release") or {}).get("archived_at")),
              hard_book.get("release"))
        kept = [b for b in mgr.get(synth_id).get("books") or []
                if str(b.get("doc_id")) == str(synth_docs[1])][0]
        check("失败的重签不改动豁免单",
              (kept.get("release") or {}).get("waived")
              == ["nul", "qa:noise_residue"],
              (kept.get("release") or {}).get("waived"))

        # ---- reopen 阶段 2：旧 session / verify / release 不能带过来 ----
        reopen_src = mgr.get(batch_id)
        if reopen_src.get("state") == "done":
            mgr.set_sessions(batch_id, {"stage2_session_id": "sess-old"})
            seeded = mgr.get(batch_id)
            seeded["books"][0]["status"] = "parked"
            seeded["books"][0]["verify"] = {"ok": False, "checked_at": "old"}
            seeded["books"][0]["release"] = {"waived": ["qa:noise_residue"]}
            seeded["books"][0]["park_reason"] = "markers:missing 15 本结构硬项"
            seeded["books"][0]["fixes"] = [{"page": 1, "find": "a", "replace": "b"}]
            seeded["books"][0]["qa"] = {"passed": False, "summary": "4/6"}
            mgr._save(seeded)
            reopened = mgr.reopen_stage2(batch_id)
            rbook = (reopened.get("books") or [{}])[0]
            check("reopen 回 stage2", reopened.get("state") == "stage2",
                  reopened.get("state"))
            check("reopen 轮次 +1", reopened.get("stage2_round") == 2,
                  reopened.get("stage2_round"))
            check("reopen 清掉旧 session",
                  not reopened.get("stage2_session_id"),
                  reopened.get("stage2_session_id"))
            check("reopen 清掉 verify/release",
                  not rbook.get("verify") and not rbook.get("release"),
                  {k: rbook.get(k) for k in ("verify", "release")})
            check("reopen 把 parked 改回 ocr_done",
                  rbook.get("status") == "ocr_done", rbook.get("status"))
            previous = rbook.get("previous_round") or {}
            check("reopen 保留上一轮 round",
                  previous.get("round") == 1
                  and rbook.get("reopened_round") == 2,
                  {"previous": previous.get("round"),
                   "reopened": rbook.get("reopened_round")})
            check("reopen 保留上一轮结论",
                  (previous.get("verify") or {}).get("ok") is False
                  and (previous.get("release") or {}).get("waived")
                  == ["qa:noise_residue"]
                  and previous.get("park_reason")
                  == "markers:missing 15 本结构硬项"
                  and previous.get("fixes_count") == 1
                  and (previous.get("qa") or {}).get("summary") == "4/6",
                  previous)
            review = mgr.review(batch_id, rbook.get("doc_id"))
            check("reopen 后 review 能拿到上一轮",
                  (review.get("previous_round") or {}).get("round") == 1
                  and review.get("reopened_round") == 2,
                  {"previous": (review.get("previous_round") or {}).get("round"),
                   "reopened": review.get("reopened_round")})
            events = [e.get("event") for e in reopened.get("events") or []]
            check("reopen 有事件与轮次",
                  "stage2-reopen" in events
                  and [e for e in reopened.get("events") or []
                       if e.get("event") == "stage2-reopen"][-1].get("round") == 2,
                  events)
            summary = [b for b in mgr.list()["batches"] if b.get("id") == batch_id][0]
            check("reopen 列表带轮次", summary.get("stage2_round") == 2,
                  summary.get("stage2_round"))
        else:
            check("reopen 前批次 done", False, reopen_src.get("state"))

        # ---- 阶段 1 门禁：批次创建前就已经 dirty 的文件，改了也要能检出 ----
        dirty_repo = os.path.join(tmp, "dirty-repo")
        os.makedirs(os.path.join(dirty_repo, "server", "ocr"), exist_ok=True)
        os.makedirs(os.path.join(dirty_repo, "tests"), exist_ok=True)
        profile = os.path.join(dirty_repo, "server", "ocr", "profile.py")
        with open(profile, "w", encoding="utf-8") as handle:
            handle.write("VALUE = 1\n")
        with open(os.path.join(dirty_repo, "tests", "ocr_core.py"), "w",
                  encoding="utf-8") as handle:
            handle.write("print('ok')\n")
        for argv in (["git", "init", "-q"],
                     ["git", "add", "-A"],
                     ["git", "-c", "user.email=t@example.com",
                      "-c", "user.name=t", "commit", "-q", "-m", "init"]):
            subprocess.run(argv, cwd=dirty_repo, capture_output=True, text=True)
        # 批次创建之前先把它改脏：git 里这条路径会一直挂着 M，靠路径差集看不出来
        with open(profile, "a", encoding="utf-8") as handle:
            handle.write("# 创建批次之前就改脏了\n")

        saved_root = svc.plugin_root
        dirty_batch_id = None
        dirty_gate = None
        try:
            svc.plugin_root = dirty_repo
            dirty = mgr.create([synth_docs[1]], store_selector=store_id,
                               collection_selector="books")
            dirty_batch_id = dirty["id"]
            snapshot = dirty.get("snapshot_sha256") or {}
            check("创建时按内容记 sha256 快照",
                  set(snapshot) == {"server/ocr/profile.py",
                                    "tests/ocr_core.py"}, snapshot)
            pending = mgr.get(dirty_batch_id)
            pending["books"][0]["status"] = "parked"
            mgr._save(pending)
            with open(profile, "a", encoding="utf-8") as handle:
                handle.write("# 批次创建之后又改了一次\n")
            dirty_gate = mgr.stage1_done(dirty_batch_id).get("gate") or {}
        finally:
            svc.plugin_root = saved_root
            if dirty_batch_id:
                try:
                    mgr.cancel(dirty_batch_id)
                except Exception:  # noqa: BLE001 - 线程可能已经自己结束
                    pass
        check("dirty 文件改了可检出",
              dirty_gate.get("changed") == ["server/ocr/profile.py"],
              dirty_gate.get("changed"))
        check("路径差集对 dirty 文件是瞎的",
              dirty_gate.get("status") == [], dirty_gate.get("status"))
        check("sha 快照不影响验收通过", dirty_gate.get("ok") is True,
              dirty_gate.get("ok"))
        steps = dirty_gate.get("steps") or []
        check("验收门记下 snapshot 步骤",
              any(s.get("name") == "snapshot"
                  and s.get("changed") == ["server/ocr/profile.py"]
                  for s in steps),
              [s.get("name") for s in steps])
    finally:
        if svc is not None:
            try:
                svc.close()
            except Exception:
                pass
        shutil.rmtree(tmp, ignore_errors=True)
    print("\n%d checks, %d failed" % (CHECKS[0], len(FAILS)))
    if FAILS:
        for item in FAILS:
            print("  -", item)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
