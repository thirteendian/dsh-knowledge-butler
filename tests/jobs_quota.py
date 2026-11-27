#!/usr/bin/env python3
"""P14-B 自测：任务落盘/续跑、存储统计与清理、旧库向量指纹迁移。

纯标准库、不联网、不碰真实仓库；临时目录跑完即删。
用法：python3 tests/jobs_quota.py
退出码 0 = 全绿。
"""

import os
import sqlite3
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

from kb import ingest, jobs, quota, store as store_mod  # noqa: E402
from kb import util  # noqa: E402
from kb.db import CollectionDB  # noqa: E402

FAILS = []
CHECKS = [0]


def check(name, cond, detail=""):
    CHECKS[0] += 1
    if not cond:
        FAILS.append(name)
        print("✗ %s%s" % (name, (": " + detail) if detail else ""))


def write_file(path, size, mtime=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(b"x" * int(size))
    if mtime is not None:
        os.utime(path, (mtime, mtime))


# ---------------------------------------------------------------- jobs
def test_jobs_debounce_and_flush():
    with tempfile.TemporaryDirectory() as tmp:
        jm = jobs.JobManager(state_dir=tmp)
        job_id = jm.create("import", total=3, message="排队中", meta={"doc_id": "d1"})
        path = os.path.join(tmp, job_id + ".json")
        time.sleep(0.05)
        check("200ms 去抖：create 后不立刻写盘", not os.path.exists(path))
        jm.update(job_id, progress=1, message="导入中")
        time.sleep(0.35)
        check("200ms 去抖：窗口后自动落盘", os.path.exists(path))
        payload = util.read_json(path, default={})
        check("落盘内容含最新进度", payload.get("progress") == 1, str(payload))
        check("落盘内容含 kind/meta/resumable",
              payload.get("kind") == "import"
              and payload.get("meta", {}).get("doc_id") == "d1"
              and "resumable" in payload
              and "resume_from" in payload)
        jm.update(job_id, progress=2)
        jm.flush()
        payload = util.read_json(path, default={})
        check("flush() 同步落盘", payload.get("progress") == 2)
        jm.cancel_all()


def test_jobs_list_filters():
    with tempfile.TemporaryDirectory() as tmp:
        jm = jobs.JobManager(state_dir=tmp)
        a = jm.create("reindex", meta={"doc_id": "d1"})
        b = jm.create("import", meta={"resumable": True})
        c = jm.create("ocr", meta={"resumable": False})
        d = jm.create("reindex")
        jm.start(a)
        jm.start(b)
        jm.finish(d)
        jm.fail(c, "internal", "坏了")
        got = {j["job_id"] for j in jm.list(state="running,queued")}
        check("list(state=...) 支持逗号多状态", got == {a, b}, str(got))
        check("list(kind=reindex)", {j["job_id"] for j in jm.list(kind="reindex")} == {a, d})
        check("list(resumable=True)", {j["job_id"] for j in jm.list(resumable=True)} == {a, b, d})
        check("list(resumable=False)", {j["job_id"] for j in jm.list(resumable=False)} == {c})
        job = jm.get(c)
        check("任务 dict 有 kind/resumable/resume_from/meta",
              job.get("kind") == "ocr" and job.get("resumable") is False
              and "resume_from" in job and isinstance(job.get("meta"), dict))
        jm.cancel_all()


def test_jobs_load_pending():
    with tempfile.TemporaryDirectory() as tmp:
        jm = jobs.JobManager(state_dir=tmp)
        ocr = jm.create("ocr", total=10)
        jm.start(ocr)
        jm.update(ocr, progress=7, message="第 7 页")
        reindex = jm.create("reindex", total=2, meta={"doc_id": "doc-9"})
        jm.start(reindex)
        unknown = jm.create("import", total=0, meta={})
        jm.start(unknown)
        done = jm.create("import")
        jm.finish(done)
        not_resumable = jm.create("ocr", meta={"resumable": False})
        jm.start(not_resumable)
        jm.flush()

        jm2 = jobs.JobManager(state_dir=tmp)
        interrupted = jm2.load_pending()
        check("load_pending 把 running/queued 标 interrupted", interrupted == 4,
              str(interrupted))
        job = jm2.get(ocr)
        check("OCR 续跑点 {page}", job["state"] == "interrupted"
              and job["resumable"] is True
              and job["resume_from"] == {"page": 7}, str(job))
        job = jm2.get(reindex)
        check("reindex 续跑点 {doc_id}", job["resumable"] is True
              and job["resume_from"] == {"doc_id": "doc-9"}, str(job))
        job = jm2.get(unknown)
        check("判断不了的 resume_from 为 null",
              job["resumable"] is True and job["resume_from"] is None, str(job))
        job = jm2.get(not_resumable)
        check("meta.resumable=False 覆盖", job["resumable"] is False
              and job["resume_from"] is None, str(job))
        check("已完成任务不重复标记", jm2.get(done)["state"] == "done")
        disk = util.read_json(os.path.join(tmp, ocr + ".json"), default={})
        check("中断状态同步回磁盘", disk.get("state") == "interrupted", str(disk))
        check("load_pending 幂等", jm2.load_pending() == 0)
        jm2.cancel_all()

        # 优雅停机 cancel_all 留下的 failed/interrupted 也要能被识别
        jm3 = jobs.JobManager(state_dir=tmp)
        running = jm3.create("reindex")
        jm3.start(running)
        jm3.cancel_all()
        jm4 = jobs.JobManager(state_dir=tmp)
        interrupted = jm4.load_pending()
        check("cancel_all 的中断任务可续跑",
              interrupted == 1 and jm4.get(running)["resumable"] is True,
              str(interrupted))
        jm4.cancel_all()


def test_jobs_caps_and_submit():
    with tempfile.TemporaryDirectory() as tmp:
        check("默认内存/磁盘上限 200", jobs.DEFAULT_MAX_JOBS == 200)
        jm = jobs.JobManager(state_dir=tmp, max_jobs=5)
        for i in range(8):
            job_id = jm.create("import", meta={"i": i})
            jm.finish(job_id)
            jm.flush()
        files = [n for n in os.listdir(tmp) if n.endswith(".json")]
        check("磁盘保留上限", len(files) <= 5, str(len(files)))
        check("内存保留上限", len(jm.list()) <= 5, str(len(jm.list())))
        check("任务文件是 <job_id>.json", files and all(
            util.read_json(os.path.join(tmp, name), default={}).get("job_id") + ".json" == name
            for name in files
        ))

        jm2 = jobs.JobManager(state_dir=tmp)
        flag = {"done": False}

        def work(handle):
            handle.update(progress=1, message="跑")
            flag["done"] = True
            return {"ok": True}

        job_id = jm2.submit("reindex", work, total=1, meta={"store": "s1"})
        for _ in range(100):
            job = jm2.get(job_id)
            if job and job["state"] == "done":
                break
            time.sleep(0.02)
        job = jm2.get(job_id)
        check("submit(kind, fn, meta=...) 兼容", flag["done"]
              and job["state"] == "done" and job["meta"].get("store") == "s1"
              and job["result"] == {"ok": True}, str(job))

        def review_work(handle):
            handle.update(progress=1, message="跑完待复核")
            return {"needs_review": True, "qa": {"passed": False, "score": 0.5}}

        review_id = jm2.submit("ocr", review_work, total=1, meta={"store": "s1"})
        for _ in range(100):
            review_job = jm2.get(review_id)
            if review_job and review_job["state"] == "needs_review":
                break
            time.sleep(0.02)
        review_job = jm2.get(review_id)
        check("QA 不通过的任务标 needs_review 而不是 done",
              review_job["state"] == "needs_review"
              and review_job["result"].get("qa", {}).get("passed") is False
              and review_job.get("finished_at"),
              str(review_job))
        check("needs_review 不进入续跑队列",
              jm2.load_pending() == 0, str(jm2.load_pending()))
        jm2.cancel_all()


# ---------------------------------------------------------------- quota
def _make_store(tmp):
    store, cols = store_mod.create_store(os.path.join(tmp, "kb"), name="test")
    return store, cols[0]


def test_quota_usage_and_prune():
    with tempfile.TemporaryDirectory() as tmp:
        store, col = _make_store(tmp)
        col.db.close()
        write_file(os.path.join(col.path, "originals", "book.pdf"), 100)
        write_file(os.path.join(col.sources_dir, "a.md"), 50)
        write_file(os.path.join(col.notes_dir, "n.md"), 30)
        write_file(os.path.join(col.progress_dir, "p.json"), 20)
        write_file(os.path.join(col.path, "catalogue", "00_INDEX.md"), 10)
        index_size = os.path.getsize(col.index_path)
        write_file(col.index_path + "-wal", 4)
        write_file(col.index_path + "-shm", 6)

        ocr = os.path.join(store.butler_dir, "ocr", "run")
        write_file(os.path.join(ocr, "images", "p1.png"), 60)
        write_file(os.path.join(ocr, "pages", "p1.json.gz"), 40)
        write_file(os.path.join(ocr, "final.md"), 25)
        write_file(os.path.join(col.path, ".kb-butler", "ocr", "r2", "images", "p2.png"), 20)

        trash = os.path.join(store.butler_dir, "trash")
        write_file(os.path.join(trash, "old.bin"), 90, mtime=time.time() - 15 * 86400)
        write_file(os.path.join(trash, "new.bin"), 10)

        usage = quota.usage(store)
        check("usage originals", usage["originals"] == 100, str(usage))
        check("usage sources", usage["sources"] == 50, str(usage))
        check("usage notes", usage["notes"] == 30, str(usage))
        check("usage progress", usage["progress"] == 20, str(usage))
        check("usage catalogue", usage["catalogue"] == 10, str(usage))
        check("usage index 含 -wal/-shm",
              usage["index"] == index_size + 4 + 6, str(usage))
        check("usage ocr 含仓库级+collection 级",
              usage["ocr"] == 60 + 40 + 25 + 20, str(usage))
        check("usage trash", usage["trash"] == 100, str(usage))
        check("usage total = 各类别之和",
              usage["total"] == sum(usage[name] for name in quota.CATEGORIES),
              str(usage))

        dry = quota.prune(store, keep_ocr=False, dry_run=True)
        check("dry_run 只预览不删除",
              dry["dry_run"] is True
              and dry["freed_bytes"] > 0
              and os.path.exists(os.path.join(trash, "old.bin"))
              and os.path.exists(os.path.join(ocr, "images", "p1.png"))
              and os.path.exists(os.path.join(ocr, "pages", "p1.json.gz")),
              str(dry))
        check("dry_run 返回候选文件",
              len(dry["removed"]) >= 3, str(dry["removed"]))

        before_ocr = usage["ocr"]
        kept = quota.prune(store, keep_ocr=True)
        check("keep_ocr=True 不动 OCR", quota.usage(store)["ocr"] == before_ocr)
        check("keep_ocr=True 清 >14 天 trash", kept["freed_bytes"] == 90, str(kept))
        check("trash 新文件保留", os.path.exists(os.path.join(trash, "new.bin")))
        check("prune 不删 originals", os.path.exists(os.path.join(col.path, "originals", "book.pdf")))
        check("prune 不删 sources", os.path.exists(os.path.join(col.sources_dir, "a.md")))
        check("prune 不删 index", os.path.exists(col.index_path))
        check("removed 返回相对路径",
              os.path.join(".kb-butler", "trash", "old.bin") in kept["removed"],
              str(kept["removed"]))

        total_before = quota.usage(store)["total"]
        freed = quota.prune(store, keep_ocr=False)
        after = quota.usage(store)
        check("prune 删 OCR 页图 images/",
              not os.path.exists(os.path.join(ocr, "images", "p1.png"))
              and not os.path.exists(os.path.join(col.path, ".kb-butler", "ocr", "r2", "images", "p2.png")))
        check("prune 删 pages/*.json.gz",
              not os.path.exists(os.path.join(ocr, "pages", "p1.json.gz")))
        check("prune 保留 OCR 最终 md", os.path.exists(os.path.join(ocr, "final.md")))
        check("prune freed_bytes 与总量一致",
              freed["freed_bytes"] == total_before - after["total"],
              "%s vs %s" % (freed["freed_bytes"], total_before - after["total"]))
        check("prune 返回删掉的文件", len(freed["removed"]) == 3, str(freed["removed"]))
        check("prune 再跑无事可做",
              quota.prune(store, keep_ocr=False)["freed_bytes"] == 0)

        # max_bytes：预算达到即停
        write_file(os.path.join(ocr, "images", "big.png"), 70)
        write_file(os.path.join(ocr, "images", "small.png"), 5)
        total = quota.usage(store)["total"]
        result = quota.prune(store, keep_ocr=False, max_bytes=total - 30)
        check("max_bytes 达到预算即停",
              quota.usage(store)["total"] <= total - 30, str(result))
        check("max_bytes 只删了必要的页图",
              result["freed_bytes"] >= 70 and os.path.exists(os.path.join(ocr, "final.md")))
        check("prune 始终保留 originals/sources/index",
              os.path.exists(os.path.join(col.path, "originals", "book.pdf"))
              and os.path.exists(os.path.join(col.sources_dir, "a.md"))
              and os.path.exists(col.index_path))


# ---------------------------------------------------------------- db
DOC_SQL = (
    "INSERT INTO doc(doc_id,kind,slug,title,rel_path,format,sha256,status,"
    "created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)"
)
CHUNK_SQL = (
    "INSERT INTO chunk(id,doc_id,page,heading,char_start,char_end,text,hash) "
    "VALUES(?,?,?,?,?,?,?,?)"
)


def _seed(db, doc_id="d1"):
    with db.tx() as conn:
        conn.execute(DOC_SQL, (doc_id, "book", doc_id, "书", doc_id + ".md",
                               "md", "sha", "ready", util.now_iso(), util.now_iso()))
        conn.execute(CHUNK_SQL, (1, doc_id, 1, "", 0, 5, "hello", "h1"))
        conn.execute(CHUNK_SQL, (2, doc_id, 2, "", 5, 10, "world", "h2"))


def test_ingest_atomicity():
    """P0-13：正文文件、doc 行、chunk 必须同生共死。"""
    with tempfile.TemporaryDirectory() as tmp:
        _store, col = _make_store(tmp)
        try:
            up = ingest.ingest_upload(col, "atomic.md", b"# Old\n\nold body")
            doc_id = up["doc_id"]
            doc = col.db.doc(doc_id)
            old_rel = doc["rel_path"]
            old_meta = doc["meta_json"]
            target = os.path.join(col.path, "extracted", doc["slug"] + ".md")

            original = ingest._replace_chunks

            def boom(*_args, **_kwargs):
                raise RuntimeError("boom")

            ingest._replace_chunks = boom
            try:
                try:
                    ingest.apply_extracted(col, doc_id, "# New\n\nnew body")
                except RuntimeError:
                    pass
            finally:
                ingest._replace_chunks = original

            doc2 = col.db.doc(doc_id)
            check("apply 失败不留下新正文", not os.path.exists(target))
            check("apply 失败 doc 行不变",
                  doc2["rel_path"] == old_rel and doc2["meta_json"] == old_meta,
                  str(doc2))

            out = ingest.apply_extracted(col, doc_id, "# New\n\nnew body")
            check("apply 成功写正文并切块",
                  os.path.exists(target) and out["chunks"] > 0, str(out))
        finally:
            col.db.close()


def test_db_model_fingerprint():
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, "index.sqlite")
        db = CollectionDB(path, "st_test", "c1")
        with db.connection():
            pass
        db.set_meta(embed_model="BAAI/bge-m3")
        _seed(db)
        with db.tx() as conn:
            db.put_vec(1, 1024, b"v1", conn)
        stats = db.vector_stats(current_model="BAAI/bge-m3", expected_dim=1024)
        check("vector_stats 返回新字段",
              set(stats) == {"count", "chunk_total", "dims", "models", "status"},
              str(stats))
        check("vector_stats 正常状态", stats["count"] == 1
              and stats["chunk_total"] == 2 and stats["status"] == "partial", str(stats))
        check("put_vec 缺省用 meta.embed_model 写 model",
              stats["models"] == {"BAAI/bge-m3": 1}, str(stats))
        with db.tx() as conn:
            db.put_vec(2, 1024, b"v2", conn, model="other/model")
        stats = db.vector_stats(current_model="BAAI/bge-m3", expected_dim=1024)
        check("模型不一致 → model_mismatch", stats["status"] == "model_mismatch",
              str(stats))
        check("models 分组计数", stats["models"] == {"BAAI/bge-m3": 1, "other/model": 1},
              str(stats))
        db.close()

        # 模拟旧库：只有一条向量、无 model 列；重新打开应幂等 ALTER + 用 meta 回填
        legacy = os.path.join(tmp, "legacy.sqlite")
        db = CollectionDB(legacy, "st_test", "c1")
        with db.connection():
            pass
        db.set_meta(embed_model="BAAI/bge-m3")
        _seed(db)
        with db.tx() as conn:
            db.put_vec(1, 1024, b"v1", conn)
        db.close()
        conn = sqlite3.connect(legacy)
        conn.execute("ALTER TABLE vec DROP COLUMN model")
        conn.commit()
        conn.close()
        db2 = CollectionDB(legacy, "st_test", "c1")
        stats = db2.vector_stats(current_model="BAAI/bge-m3", expected_dim=1024)
        cols = [row[1] for row in sqlite3.connect(legacy).execute("PRAGMA table_info(vec)")]
        check("旧库自动补 vec.model 列", "model" in cols, str(cols))
        check("旧库回填 meta.embed_model", stats["models"].get("BAAI/bge-m3") == 1,
              str(stats))
        check("旧库迁移后可继续写向量", stats["status"] == "partial", str(stats))
        with db2.connection() as conn:
            db2._migrate_vec_model(conn)
            db2._migrate_vec_model(conn)
        with db2.tx() as conn:
            db2.put_vec(2, 1024, b"v2", conn)
        stats = db2.vector_stats(current_model="BAAI/bge-m3", expected_dim=1024)
        check("旧库迁移后写入 model 生效",
              stats["count"] == 2 and stats["status"] == "ok"
              and stats["models"] == {"BAAI/bge-m3": 2}, str(stats))
        # NULL model 视为 unknown：不参与 mismatch
        db3 = CollectionDB(os.path.join(tmp, "null.sqlite"), "st_test", "c2")
        _seed(db3)
        with db3.tx() as conn:
            conn.execute("INSERT INTO vec(chunk_id,dim,v,model) VALUES(1,1024,?,NULL)", (b"v",))
        stats = db3.vector_stats(current_model="BAAI/bge-m3", expected_dim=1024)
        check("NULL model 记为 unknown 且不误报",
              stats["models"] == {"unknown": 1} and stats["status"] == "partial",
              str(stats))
        db2.close()
        db3.close()


def main():
    test_jobs_debounce_and_flush()
    test_jobs_list_filters()
    test_jobs_load_pending()
    test_jobs_caps_and_submit()
    test_quota_usage_and_prune()
    test_ingest_atomicity()
    test_db_model_fingerprint()
    print("\n%d 项检查，%d 项失败" % (CHECKS[0], len(FAILS)))
    if FAILS:
        print("失败：")
        for name in FAILS:
            print("  -", name)
        return 1
    print("✓ jobs / quota / db 自测全绿")
    return 0


if __name__ == "__main__":
    sys.exit(main())
