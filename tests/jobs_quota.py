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
        check(
            "prune 返回结构 = freed_bytes/removed/dry_run",
            set(dry) == {"freed_bytes", "removed", "dry_run"},
            sorted(dry),
        )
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

        # empty_trash：不等 TTL；被删资料库的整目录进了 trash 之后，
        # 里面的 originals/ 与 index.sqlite 也必须真的被删掉（否则回收站只进不出）。
        gone = os.path.join(trash, "20260101-000000-collection-gone")
        write_file(os.path.join(gone, "originals", "x.pdf"), 120)
        write_file(os.path.join(gone, "index.sqlite"), 80)
        write_file(os.path.join(gone, "catalogue", "00_INDEX.md"), 20)
        total_before = quota.usage(store)["total"]
        emptied = quota.prune(store, empty_trash=True)
        after = quota.usage(store)
        check("empty_trash 连被删资料库的 originals 一起清",
              not os.path.isdir(gone), os.listdir(trash) if os.path.isdir(trash) else "gone")
        check("empty_trash freed_bytes 与用量减少一致",
              emptied["freed_bytes"] == total_before - after["total"],
              "%s vs %s" % (emptied["freed_bytes"], total_before - after["total"]))
        check("empty_trash 不动 live originals",
              os.path.exists(os.path.join(col.path, "originals", "book.pdf")))
        check("empty_trash 之后回收站为空", after["trash"] == 0, str(after["trash"]))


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


def test_db_commit_failure_raises():
    """P1-D3：COMMIT 失败必须从 __exit__ 抛出去，不能 ROLLBACK+pass 后 API 200。"""
    with tempfile.TemporaryDirectory() as tmp:
        db = CollectionDB(os.path.join(tmp, "index.sqlite"), "st_commit", "c1")
        with db.connection():
            pass
        raised = None
        try:
            with db.tx() as conn:
                conn.execute("INSERT INTO meta(k, v) VALUES('commit_probe', '1')")
                # 提前提交：__exit__ 里的 COMMIT 必然失败（no transaction is active）
                conn.execute("COMMIT")
        except sqlite3.Error as exc:
            raised = exc
        check("D3 COMMIT 失败会抛出", raised is not None, repr(raised))
        check(
            "D3 COMMIT 失败后连接仍可用",
            db.meta().get("commit_probe") == "1",
            str(db.meta()),
        )
        db.close()


def test_registry_high_version_guard():
    """P1-D4：registry.json 版本不认识时，save()/create_store 都不能覆盖它。"""
    from kb.errors import KBError
    from kb import service as service_mod
    from kb.registry import Registry

    with tempfile.TemporaryDirectory() as tmp:
        rt = os.path.join(tmp, "rt")
        os.makedirs(rt, exist_ok=True)
        path = os.path.join(rt, "registry.json")
        payload = {"version": 2, "default_store": None, "stores": []}
        util.atomic_write_json(path, payload, mode=0o600)
        with open(path, "rb") as handle:
            before = handle.read()
        reg = Registry(rt)
        check(
            "D4 高版本 registry 标记 invalid",
            reg.invalid is True and reg.invalid_version == 2,
            {"invalid": reg.invalid, "version": reg.invalid_version},
        )
        code = None
        try:
            reg.save()
        except KBError as exc:
            code = exc.code
        check("D4 save() 拒绝降级覆盖", code == "invalid_store", code)
        with open(path, "rb") as handle:
            check("D4 registry.json 字节未变", handle.read() == before)

        svc = service_mod.Service(rt)
        try:
            code = None
            try:
                svc.create_store(os.path.join(tmp, "kb"), name="x")
            except KBError as exc:
                code = exc.code
            check("D4 create_store 拒绝高版本 registry", code == "invalid_store", code)
            check(
                "D4 失败前不创建仓库目录",
                not os.path.exists(os.path.join(tmp, "kb")),
            )
        finally:
            svc.close()


def test_error_code_contract():
    """P2-12：错误码以 server/kb/errors.py 的 CODE_STATUS 为准（文档待同步）。"""
    from kb.errors import CODE_STATUS

    expected = {
        "missing_credentials": 403,
        "provider_error": 503,
        "stale_index": 409,
        "interrupted": 409,
        "db_busy": 503,
        "no_match": 200,
        "not_found": 404,
        "conflict": 409,
        "too_large": 413,
        "unsupported_type": 415,
        "unsupported_filter": 400,
        "invalid_store": 400,
        "invalid_collection": 400,
        "path_escape": 400,
        "bad_request": 400,
        "internal": 500,
    }
    check(
        "P2-12 错误码表与 errors.py 一致",
        all(CODE_STATUS.get(code) == status for code, status in expected.items()),
        {code: CODE_STATUS.get(code) for code in expected},
    )


def test_p2_11_daemon_helpers():
    """P2-11：frontmatter 引号不误转、heading 预建索引、butlerd 读 KB_TOKEN。"""
    from kb import chunking, frontmatter

    meta, _body, _raw = frontmatter.parse(
        '---\nnum: "123"\nnil: "null"\nreal_num: 123\nreal_nil: null\n---\n正文\n'
    )
    check("P2-11 frontmatter 引号数字保持字符串", meta.get("num") == "123", meta)
    check("P2-11 frontmatter 引号 null 保持字符串", meta.get("nil") == "null", meta)
    check("P2-11 frontmatter 裸数字仍是 int", meta.get("real_num") == 123, meta)
    check("P2-11 frontmatter 裸 null 仍是 None", meta.get("real_nil") is None, meta)
    headings = [(0, 0, "a"), (10, 0, "b")]
    check(
        "P2-11 _heading_before 命中前一个标题",
        chunking._heading_before(headings, 10) == "b"
        and chunking._heading_before(headings, 5) == "a",
        [chunking._heading_before(headings, n) for n in (5, 10)],
    )

    import butlerd

    old = os.environ.get("KB_TOKEN")
    try:
        os.environ["KB_TOKEN"] = "env-token"
        env_args = butlerd.parse_args(["--token", "cli-token"])
        check("P2-11 KB_TOKEN 环境变量优先", env_args.token == "env-token", env_args.token)
        del os.environ["KB_TOKEN"]
        cli_args = butlerd.parse_args(["--token", "cli-token"])
        check("P2-11 --token 兼容仍可用", cli_args.token == "cli-token", cli_args.token)
    finally:
        if old is None:
            os.environ.pop("KB_TOKEN", None)
        else:
            os.environ["KB_TOKEN"] = old


def test_job_error_has_no_traceback():
    """P2-11：job.error 只给类型，traceback 只进日志。"""
    import json as json_mod

    with tempfile.TemporaryDirectory() as tmp:
        jm = jobs.JobManager(state_dir=tmp)

        def boom(handle):
            raise ValueError("炸了 unique-job-err-771")

        job_id = jm.submit("reindex", boom)
        deadline = time.time() + 5
        job = {}
        while time.time() < deadline:
            time.sleep(0.05)
            job = jm.get(job_id) or {}
            if job.get("state") in ("done", "failed"):
                break
        dumped = json_mod.dumps(job.get("error") or {}, ensure_ascii=False)
        check("P2-11 job.error 不泄漏 traceback", "Traceback" not in dumped, dumped)
        check("P2-11 job.error 不泄漏文件行号", 'File "' not in dumped, dumped)
        check(
            "P2-11 job.error 保留异常类型",
            "ValueError" in dumped,
            dumped,
        )
        jm.cancel_all()


def test_embed_cache_prune():
    """P2-10：embed_cache 按时间/条数清理，但不能碰仍在用的 vec。"""
    with tempfile.TemporaryDirectory() as tmp:
        db = CollectionDB(os.path.join(tmp, "index.sqlite"), "st_cache", "c1")
        with db.connection():
            pass
        db.embed_cache_put("m", "old", 2, b"\x00" * 8)
        db.embed_cache_put("m", "new", 2, b"\x00" * 8)
        with db.tx() as conn:
            conn.execute(
                "UPDATE embed_cache SET created_at=? WHERE hash='old'",
                (time.time() - 10 * 86400,),
            )
        removed = db.embed_cache_prune(max_age_s=86400)
        check("P2-10 过期缓存被清理", removed == 1, removed)
        check("P2-10 过期项真的没了", db.embed_cache_get("m", "old") is None)
        check("P2-10 新缓存保留", db.embed_cache_get("m", "new") is not None)

        for i in range(4):
            db.embed_cache_put("m", "h%d" % i, 2, b"\x00" * 8)
            with db.tx() as conn:
                conn.execute(
                    "UPDATE embed_cache SET created_at=? WHERE hash=?",
                    (time.time() + i, "h%d" % i),
                )
        removed = db.embed_cache_prune(model="m", max_rows=2)
        check("P2-10 条数上限生效", removed == 3, removed)
        with db.connection() as conn:
            hashes = [
                row["hash"]
                for row in conn.execute(
                    "SELECT hash FROM embed_cache ORDER BY created_at DESC"
                )
            ]
        check(
            "P2-10 保留最新两条",
            set(hashes) == {"h3", "h2"},
            hashes,
        )
        _seed(db)
        with db.tx() as conn:
            db.put_vec(1, 2, b"v1", conn, model="m")
            db.put_vec(2, 2, b"v2", conn, model="m")
        db.embed_cache_prune(model="m", max_rows=1)
        stats = db.vector_stats(current_model="m", expected_dim=2)
        check("P2-10 清理缓存不删向量", stats["count"] == 2, stats)
        db.close()


def test_legacy_trash_ttl():
    """旧回收站 TTL 按顶层目录的 mtime 算（P24：新删除已不产生 trash 条目）。

    目录内部可能还留着几十天前的旧文件；如果按内部文件算，一个刚删的库会被
    立刻清掉，所以只看顶层目录的 mtime。
    """
    with tempfile.TemporaryDirectory() as tmp:
        store, col = _make_store(tmp)
        col.db.close()
        trash = os.path.join(store.butler_dir, "trash")
        moved = os.path.join(trash, "20260101-000000-1-collection-c1")
        write_file(
            os.path.join(moved, "catalogue", "old.json"),
            40,
            mtime=time.time() - 15 * 86400,
        )
        os.utime(moved, None)
        first = quota.prune(store, keep_ocr=True)
        check(
            "P2-09 新删除目录不立即过期",
            os.path.isdir(moved) and first["freed_bytes"] == 0,
            first,
        )
        old = time.time() - 15 * 86400
        os.utime(moved, (old, old))
        second = quota.prune(store, keep_ocr=True)
        check(
            "P2-09 旧回收站目录到期后清理",
            not os.path.exists(moved) and second["freed_bytes"] >= 40,
            second,
        )


def test_embedding_base_url_per_collection():
    """P2-12：collection.embedding.base_url 必须真正用于嵌入/重排请求。"""
    from kb import embed as embed_mod

    with tempfile.TemporaryDirectory() as tmp:
        store, col = _make_store(tmp)
        meta = util.read_json(col.collection_json, default={})
        meta["embedding"] = {
            "provider": "siliconflow",
            "model": "fake-embed",
            "dim": 2,
            "base_url": "https://collector.example/v1",
        }
        meta["rerank"] = {
            "provider": "siliconflow",
            "model": "fake-rerank",
            "enabled": True,
            "base_url": "https://collector.example/v1",
        }
        util.atomic_write_json(col.collection_json, meta, mode=0o600, backup=True)
        col.reload()
        _seed(col.db)
        calls = []

        def fake_post(self, path, payload, base_url=None):
            calls.append((path, base_url, payload.get("model")))
            if path == "/embeddings":
                return {
                    "data": [
                        {"index": index, "embedding": [1.0, 0.0]}
                        for index, _ in enumerate(payload.get("input") or [])
                    ]
                }
            return {"results": [{"index": 0, "relevance_score": 0.9}]}

        original = embed_mod.Provider._post
        embed_mod.Provider._post = fake_post
        try:
            provider = embed_mod.Provider(api_key="test-key")
            provider.set_key("test-key")
            ok = ingest.embed_chunks(col, "d1", provider)
            check("P2-12 嵌入成功", ok is True, ok)
            check(
                "P2-12 嵌入请求用 collection base_url",
                bool(calls)
                and all(
                    path == "/embeddings"
                    and base_url == "https://collector.example/v1"
                    and model == "fake-embed"
                    for path, base_url, model in calls
                ),
                calls,
            )
            calls.clear()
            provider.rerank(
                "q",
                ["a", "b"],
                model="fake-rerank",
                base_url="https://collector.example/v1",
            )
            check(
                "P2-12 重排请求可覆盖 base_url",
                calls
                and calls[0][0] == "/rerank"
                and calls[0][1] == "https://collector.example/v1",
                calls,
            )
        finally:
            embed_mod.Provider._post = original
            col.db.close()


def test_ocr_writeback_lock():
    """P1-D2：OCR 写回必须持 collection 锁，识别阶段不能持锁。"""
    import fitz
    from kb import service as service_mod

    with tempfile.TemporaryDirectory() as tmp:
        svc = service_mod.Service(os.path.join(tmp, "rt"))
        try:
            created = svc.create_store(
                os.path.join(tmp, "kb"), name="lock", collections=["c"]
            )
            store_id = created["store_id"]
            pdf = fitz.open()
            for i in range(3):
                page = pdf.new_page()
                page.insert_text((72, 96), "Chapter %d" % (i + 1), fontsize=16)
            data = pdf.tobytes()
            pdf.close()
            up = svc.upload("c", "lock.pdf", data, store_selector=store_id)
            doc_id = up["doc_id"]
            store_obj = svc.resolve_store(store_id)
            col = svc.resolve_collection(store_obj, "c")
            svc.catalogue_rebuild(store_id, "c")
            anchors_file = os.path.join(col.path, "catalogue", "anchors.jsonl")
            check("D2 前置 anchors 缓存已生成", os.path.isfile(anchors_file))

            observed = {}

            class FakeRun:
                def __init__(self, collection, path, run_dir=None):
                    self.collection = collection

                def prepare(self):
                    return {"plan": {"pdf_pages": 3}}

                def sample(self, plan):
                    return None

                def batch(self, plan, on_progress=None):
                    observed["compute_locked"] = self.collection.lock._is_owned()
                    if on_progress:
                        on_progress(
                            {
                                "page": 1,
                                "done": 1,
                                "skipped": 0,
                                "failed": 0,
                                "loop_total": 3,
                            }
                        )

                def assemble(self, plan):
                    return {
                        "md": "# 重写\n\n〔p.1〕OCR 写回探针 unique-lock-8821\n",
                        "page_map": [],
                        "frontmatter": {},
                        "anchors": [],
                        "meta": {},
                        "stats": {"pages": 3},
                    }

                def qa(self):
                    return {"passed": True, "checks": {}}

            class FakeModule:
                Run = FakeRun

                @staticmethod
                def cancel_active():
                    return 0

            original_loader = service_mod._load_ocr_module
            original_apply = service_mod.ingest.apply_extracted

            def apply_wrapper(collection, doc_id_, md_text, **kwargs):
                observed["write_locked"] = collection.lock._is_owned()
                observed["md"] = md_text
                return original_apply(collection, doc_id_, md_text, **kwargs)

            service_mod._load_ocr_module = lambda: FakeModule
            service_mod.ingest.apply_extracted = apply_wrapper
            try:
                started = svc.start_ocr(doc_id, store_selector=store_id, force=True)
                job_id = started.get("job_id")
                check("D2 OCR 任务已提交", bool(job_id), started)
                deadline = time.time() + 30
                job = {}
                while time.time() < deadline:
                    time.sleep(0.1)
                    job = svc.jobs.get(job_id) or {}
                    if job.get("state") in ("done", "failed"):
                        break
                check("D2 OCR 任务完成", job.get("state") == "done", job.get("state"))
                check(
                    "D2 OCR 识别阶段不持 col.lock",
                    observed.get("compute_locked") is False,
                    observed,
                )
                check(
                    "D2 OCR 写回阶段持 col.lock",
                    observed.get("write_locked") is True,
                    observed,
                )
                check(
                    "D2 OCR 写回正文已落盘",
                    "unique-lock-8821" in (observed.get("md") or ""),
                    (observed.get("md") or "")[:80],
                )
                check(
                    "D2 OCR 写回后 anchors 缓存失效",
                    not os.path.exists(anchors_file),
                )
            finally:
                service_mod._load_ocr_module = original_loader
                service_mod.ingest.apply_extracted = original_apply
        finally:
            svc.close()


def main():
    test_jobs_debounce_and_flush()
    test_jobs_list_filters()
    test_jobs_load_pending()
    test_jobs_caps_and_submit()
    test_quota_usage_and_prune()
    test_ingest_atomicity()
    test_db_model_fingerprint()
    test_db_commit_failure_raises()
    test_registry_high_version_guard()
    test_error_code_contract()
    test_embed_cache_prune()
    test_legacy_trash_ttl()
    test_embedding_base_url_per_collection()
    test_ocr_writeback_lock()
    test_p2_11_daemon_helpers()
    test_job_error_has_no_traceback()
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
