#!/usr/bin/env python3
"""端到端冒烟：拉起 butlerd → 建仓库 → 导入 → 检索 → 笔记/学习线读写 → 冲突 → 关停。

用法：
  python3 tests/e2e.py            # 用临时仓库 + 随机端口，跑完自动清理
  python3 tests/e2e.py --keep     # 保留临时目录，便于查看

退出码 0 = 全绿。任何断言失败会打印 ✗ 与响应原文。
"""

import io
import json
import os
import pathlib
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
DAEMON = os.path.join(ROOT, "server", "butlerd.py")
KEEP = "--keep" in sys.argv

TOKEN = "test-token-" + os.urandom(4).hex()
PORT = 0
BASE = ""
FAILS = []
CHECKS = [0]


# ---------------------------------------------------------------- helpers


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def call(method, route, body=None, raw=False, headers=None, expect=200):
    url = BASE + route
    data = None
    hdrs = {"authorization": "Bearer " + TOKEN}
    if body is not None:
        if isinstance(body, (bytes, bytearray)):
            data = bytes(body)
            hdrs.setdefault("content-type", "application/octet-stream")
        else:
            data = json.dumps(body).encode()
            hdrs["content-type"] = "application/json"
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
    try:
        with urllib.request.urlopen(req, timeout=120) as res:
            status = res.status
            payload = res.read()
    except urllib.error.HTTPError as e:
        status = e.code
        payload = e.read()
    allowed = expect if isinstance(expect, tuple) else ((expect,) if expect is not None else None)
    if allowed is not None and status not in allowed:
        raise AssertionError(f"{method} {route} 期望 HTTP {expect}，实际 {status}：{payload[:400]!r}")
    if raw:
        return payload
    try:
        doc = json.loads(payload)
    except Exception:
        raise AssertionError(f"{method} {route} 返回非 JSON：{payload[:400]!r}")
    if status == 200 and isinstance(doc, dict) and "ok" in doc:
        if not doc["ok"]:
            err = doc.get("error") or {}
            raise AssertionError(f"{method} {route} 返回错误 {err.get('code')}：{err.get('message')}")
        return doc.get("data")
    return doc


def check(name, fn):
    CHECKS[0] += 1
    try:
        out = fn()
        print(f"  ✓ {name}")
        return out
    except AssertionError as e:
        print(f"  ✗ {name}\n      {e}")
        FAILS.append(name)
        return None
    except Exception as e:  # noqa: BLE001
        print(f"  ✗ {name}\n      {type(e).__name__}: {e}")
        FAILS.append(name)
        return None


def wait_health(deadline=25.0):
    start = time.time()
    last = None
    while time.time() - start < deadline:
        try:
            return call("GET", "/health", expect=None)
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(0.2)
    raise AssertionError(f"daemon 在 {deadline}s 内没有就绪：{last}")


def wait_job(job_id, deadline=180.0):
    start = time.time()
    while time.time() - start < deadline:
        job = call("GET", f"/jobs/{job_id}")
        st = job.get("status") or job.get("state")
        if st in ("done", "completed"):
            return job
        if st in ("failed", "error"):
            raise AssertionError(f"job {job_id} 失败：{json.dumps(job, ensure_ascii=False)[:400]}")
        time.sleep(0.3)
    raise AssertionError(f"job {job_id} 超时")


# ------------------------------------------------------------------- main


def main():
    global PORT, BASE
    tmp = tempfile.mkdtemp(prefix="kb-e2e-")
    runtime = os.path.join(tmp, "rt")
    store_path = os.path.join(tmp, "Store")
    os.makedirs(runtime, exist_ok=True)
    PORT = free_port()
    BASE = f"http://127.0.0.1:{PORT}"

    python = sys.executable
    log = open(os.path.join(tmp, "daemon.log"), "wb")
    proc = subprocess.Popen(
        [python, DAEMON, "--port", str(PORT), "--token", TOKEN, "--runtime-dir", runtime],
        cwd=ROOT,
        stdout=log,
        stderr=log,
    )
    print(f"daemon pid={proc.pid} port={PORT} runtime={runtime}")
    try:
        run_suite(store_path)
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:  # noqa: BLE001
            proc.kill()
        log.close()
        if not KEEP:
            shutil.rmtree(tmp, ignore_errors=True)

    print()
    if FAILS:
        print(f"✗ {len(FAILS)}/{CHECKS[0]} 项失败：{', '.join(FAILS)}")
        if KEEP:
            print(f"  临时目录保留在 {tmp}")
        return 1
    print(f"✔ 全部 {CHECKS[0]} 项通过")
    return 0


def run_suite(store_path):
    print("\n[health]")
    health = check("GET /health 返回 ready 且带 version/pid", lambda: wait_health())
    if health:
        assert health.get("version"), "health 缺 version"
        assert health.get("pid"), "health 缺 pid"
        assert health.get("daemon_state") in ("ready", "degraded"), health.get("daemon_state")
        for store in health.get("stores") or []:
            assert isinstance(store.get("collections"), list), "health store 缺 collections"
        print(f"       version={health.get('version')} state={health.get('daemon_state')} degraded={health.get('degraded')}")
    check("未带 token 的请求被拒绝", lambda: call_unauth())
    check("open-external 的 AppleScript 路径不拼进脚本", check_open_in_app_argv)
    check("slice_pages 页标跳号时不返回整本剩余正文", check_slice_pages_gap)
    check("chunking 识别 p.??/pdf.N 页标", check_chunking_pdf_marker)

    print("\n[store / collection]")
    insp = check("POST /stores/inspect 识别不存在的路径", lambda: call("POST", "/stores/inspect", {"path": store_path}))
    if insp is not None:
        assert insp.get("exists") is False, insp
    store = check(
        "POST /stores/create 建仓库 + collection",
        lambda: call("POST", "/stores/create", {"path": store_path, "name": "E2E", "collections": ["baroque"]}),
    )
    if not store:
        return
    store_id = store["store_id"]
    cols = store.get("collections") or []
    # stores/create 返回的 collection 用 id；GET /stores/{id}/collections 用 collection_id
    collection_id = cols[0].get("collection_id") or cols[0]["id"]
    print(f"       store={store_id} collection={collection_id}")
    assert os.path.isdir(store_path), "store 目录没有创建"
    assert os.path.exists(os.path.join(store_path, ".kb-butler.json")), "缺 .kb-butler.json"
    meta = json.load(open(os.path.join(store_path, ".kb-butler.json")))
    assert meta.get("format") == "knowledge-butler/store", meta.get("format")
    assert meta.get("format_version") == 1, meta.get("format_version")

    check(
        "POST /stores/join 幂等注册",
        lambda: call("POST", "/stores/join", {"path": store_path}),
    )
    check(
        "GET /stores 列出仓库",
        lambda: own(call("GET", "/stores"), lambda d: d["stores"], lambda stores: stores and stores[0]["store_id"] == store_id),
    )
    check(
        "GET /stores/{id}/collections 返回索引状态",
        lambda: own(
            call("GET", f"/stores/{store_id}/collections"),
            lambda d: d["collections"],
            lambda cs: cs and cs[0].get("index_status") in ("ok", "stale", "missing"),
        ),
    )

    print("\n[资料：上传 + 索引]")
    body = SAMPLE_MD.encode("utf-8")
    up = check(
        "POST /collections/{id}/upload 上传 md",
        lambda: call(
            "POST",
            f"/collections/{collection_id}/upload?store={store_id}",
            body,
            headers={"x-kb-filename": "C011.md"},
        ),
    )
    if up:
        print(f"       doc={up.get('doc_id')} slug={up.get('slug')} job={up.get('job_id')}")
        if up.get("job_id"):
            check("上传任务跑到 done", lambda: wait_job(up["job_id"]))
    docs = check("GET /collections/{id}/docs 列表含该文档", lambda: call("GET", f"/collections/{collection_id}/docs?store={store_id}"))
    d0 = None
    if docs:
        listing = docs.get("docs") or []
        assert listing, "文档列表为空"
        d0 = listing[0]
        print(f"       {d0.get('slug')} status={d0.get('status')} pages={d0.get('pages')} chars={d0.get('chars')}")
        # 契约：indexed|needs_ocr|error|missing；当前 daemon 用 done 表示已索引（已记录为偏差）
        assert d0.get("status") in ("indexed", "done", "queued", "error", "needs_ocr", "missing"), d0.get("status")
        # 列表要说清两件「状态」的事：正文从哪来（text_source）与向量覆盖（chunks/vectors/vector_status）。
        # 只回 status 的旧版会把「切了块没算 embedding」的新书显示成「已索引」，用户看不出要补算。
        assert d0.get("text_source") in ("file", "text_layer", "scan_ocr", "ocr", "none"), d0.get("text_source")
        assert isinstance(d0.get("chunks"), int), d0.get("chunks")
        assert isinstance(d0.get("vectors"), int), d0.get("vectors")
        assert d0.get("vector_status") in (
            "ok",
            "empty",
            "partial",
            "no_chunks",
            "model_mismatch",
            "dim_mismatch",
        ), d0.get("vector_status")
        assert isinstance(d0.get("needs_vectors"), bool), d0.get("needs_vectors")
        # 文本质量：OCR 过的书才有 quality（质检分 + 引用解析率）；没跑过是 None，
        # 页面按「未质检」显示，不再让「已索引」冒充「正文干净」。
        assert "quality" in d0, sorted(d0.keys())
        if d0.get("quality") is not None:
            q = d0["quality"]
            assert set(("score", "passed", "reviewed", "citation_rate", "checks", "checks_ok")) <= set(
                q
            ), q
        assert isinstance(d0.get("anchors"), int), d0.get("anchors")
        # 扫描件判定：整页图 + 自带 OCR 叠层 → scan_pdf=True、text_source=scan_ocr，
        # 页面据此提示「待核 OCR」，而不是让「已索引」冒充可信正文。
        assert isinstance(d0.get("scan_pdf"), bool), d0.get("scan_pdf")
        env_embedding = docs.get("embedding") or {}
        env_vectors = docs.get("vectors") or {}
        assert set(("model", "dim", "has_key")) <= set(env_embedding), env_embedding
        assert set(
            (
                "missing_docs",
                "missing_chunks",
                "mismatch_docs",
                "needs_backfill",
                "needs_rebuild",
            )
        ) <= set(env_vectors), env_vectors
        print(
            "       text_source=%s chunks=%s vectors=%s vector_status=%s 库级 %s"
            % (
                d0.get("text_source"),
                d0.get("chunks"),
                d0.get("vectors"),
                d0.get("vector_status"),
                env_vectors,
            )
        )

    doc = None
    if d0:
        doc = check(
            "GET /docs/{id} 取回原文",
            lambda: call("GET", f"/docs/{d0['doc_id']}?store={store_id}&collection={collection_id}"),
        )
    if doc:
        assert "七音" in (doc.get("body") or ""), "原文内容不对"

    if d0:
        # 单页取原文：资料视图不再整篇读，只按页核对引用
        page2 = check(
            "GET /docs/{id}?page=2 只返回该页",
            lambda: call(
                "GET",
                f"/docs/{d0['doc_id']}?store={store_id}&collection={collection_id}&page=2",
            ),
        )
        if page2:
            body2 = page2.get("body") or ""
            print(f"       page_available={page2.get('page_available')} span={page2.get('span')}")
            assert page2.get("page") == 2, page2.get("page")
            assert "导音" in body2, body2[:80]
            assert "下行解决" not in body2, "第 2 页不该带出第 3 页内容"
            assert page2.get("truncated") is False, page2.get("truncated")

        missing_page = check(
            "GET /docs/{id}?page=99 不编造页内容",
            lambda: call(
                "GET",
                f"/docs/{d0['doc_id']}?store={store_id}&collection={collection_id}&page=99",
            ),
        )
        if missing_page:
            assert missing_page.get("body") == "", missing_page.get("body")
            assert missing_page.get("error") == "page_not_found", missing_page.get("error")
            assert missing_page.get("available_pages"), "缺少可用页号"

    print("\n[检索]")
    for q, label in (("七音", "关键词命中"), ("下行解决", "另一处命中")):
        res = check(
            f"GET search q={q}（{label}）",
            lambda q=q: call("GET", f"/collections/{collection_id}/search?" + urllib.parse.urlencode({"store": store_id, "q": q, "k": 6})),
        )
        if res:
            hits = res.get("results") or []
            print(f"       hits={len(hits)} degraded={res.get('degraded')} {hits[0].get('citation') if hits else ''}")
            assert hits, f"{q} 无命中"
            assert hits[0].get("citation", "").startswith("[["), hits[0].get("citation")

    nomatch = check(
        "检索无命中返回空列表 + no_match（不编造）",
        lambda: call(
            "GET",
            f"/collections/{collection_id}/search?"
            + urllib.parse.urlencode({"store": store_id, "q": "zzzqqqxxx-not-in-corpus-9182", "k": 6}),
        ),
    )
    if nomatch is not None:
        assert not (nomatch.get("results") or []), "无命中却返回了结果"
        assert "no_match" in (nomatch.get("degraded") or []), nomatch.get("degraded")

    print("\n[资料库隔离]")
    created = check(
        "POST /collections 新建第二个资料库",
        lambda: call("POST", "/collections", {"store": store_id, "name": "latin", "description": "拉丁语阅读"}),
    )
    latin_id = None
    if created is not None:
        latin_id = created.get("collection_id") or created.get("id")
        print(f"       latin={latin_id}")
        assert latin_id == "latin", latin_id

    if latin_id:
        latin_md = "# 拉丁语读本\n\n〔p.1〕Hic liber solum latinam continet materiam.\n"
        up2 = check(
            "向 latin 上传一篇专属资料",
            lambda: call(
                "POST",
                f"/collections/{latin_id}/upload?store={store_id}",
                latin_md.encode("utf-8"),
                headers={"x-kb-filename": "latin_reader.md", "content-type": "text/markdown"},
            ),
        )
        if up2 and up2.get("job_id"):
            wait_job(up2["job_id"])

        latin_hit = check(
            "在 latin 内检索能命中自己",
            lambda: call(
                "GET",
                f"/collections/{latin_id}/search?"
                + urllib.parse.urlencode({"store": store_id, "q": "latinam continet materiam", "k": 6}),
            ),
        )
        if latin_hit is not None:
            hits = latin_hit.get("results") or []
            print(f"       latin hits={len(hits)}")
            assert hits, "latin 内应命中自己上传的资料"
            assert all(h.get("slug") == "latin_reader" for h in hits), [h.get("slug") for h in hits]

        cross = check(
            "baroque 内检索不到 latin 的资料（零交集）",
            lambda: call(
                "GET",
                f"/collections/{collection_id}/search?"
                + urllib.parse.urlencode({"store": store_id, "q": "latinam continet materiam", "k": 6}),
            ),
        )
        if cross is not None:
            hits = cross.get("results") or []
            print(f"       baroque hits={len(hits)} degraded={cross.get('degraded')}")
            assert not any(h.get("slug") == "latin_reader" for h in hits), "latin 的资料串到 baroque 了"

        # 物理隔离：每个 collection 一套 index.sqlite
        db_a = pathlib.Path(store_path) / "baroque" / "index.sqlite"
        db_b = pathlib.Path(store_path) / "latin" / "index.sqlite"
        check(
            "两个资料库各自一套 index.sqlite",
            lambda: (db_a.exists() and db_b.exists()) or (_ for _ in ()).throw(
                AssertionError(f"缺少独立索引：{db_a.exists()=} {db_b.exists()=}")
            ),
        )

    # 多仓库时 /stores/{id}/collections 必须看路径里的 {id}，不能永远回默认仓库
    other_path = str(pathlib.Path(store_path).parent / "Second")
    other = check(
        "POST /stores/create 建第二个仓库",
        lambda: call("POST", "/stores/create", {"path": other_path, "name": "Second", "collections": ["secondcol"]}),
    )
    if other:
        other_id = other["store_id"]
        listed = check(
            "GET /stores/{第二个仓库}/collections 返回它自己的合集",
            lambda: call("GET", f"/stores/{other_id}/collections"),
        )
        if listed is not None:
            names = [c.get("collection_id") for c in (listed.get("collections") or [])]
            print(f"       second collections={names}")
            assert names == ["secondcol"], names
        first_listed = check(
            "再列回第一个仓库仍是它自己的合集",
            lambda: call("GET", f"/stores/{store_id}/collections"),
        )
        if first_listed is not None:
            names = [c.get("collection_id") for c in (first_listed.get("collections") or [])]
            assert collection_id in names, names
            assert "secondcol" not in names, names
        check("DELETE /stores/{id} 取消注册第二个仓库", lambda: call("DELETE", f"/stores/{other_id}"))

    print("\n[向量覆盖率 / 补算]")
    cols_now = check(
        "GET /stores/{id}/collections 报告向量覆盖率",
        lambda: call("GET", f"/stores/{store_id}/collections"),
    )
    if cols_now is not None:
        target = own(
            cols_now,
            lambda d: [
                c for c in (d.get("collections") or []) if c.get("collection_id") == collection_id
            ],
            lambda v: bool(v),
        )[0]
        vec = target.get("vectors") or {}
        print(
            f"       chunks={target.get('chunks')} vectors={vec.get('count')}/{vec.get('chunks')}"
            f" status={vec.get('status')} needs_embedding={target.get('needs_embedding')}"
        )
        assert target.get("chunks", 0) > 0, "索引里应该有 chunk"
        assert vec.get("status") == "empty", vec
        assert vec.get("count") == 0, vec
        assert target.get("needs_embedding") is True, target
        # 没有密钥时向量覆盖率不能算「正常」，否则配好密钥后没人会想起来补算
        assert target.get("index_status") in ("ok", "stale"), target.get("index_status")

    badmode = check(
        "POST /admin/reindex 拒绝未知 mode",
        lambda: call("POST", "/admin/reindex", {"store": store_id, "mode": "whatever"}, expect=(400,)),
    )
    assert badmode is not None

    backfill = check(
        "POST /admin/reindex mode=vectors 无密钥时安全跳过",
        lambda: call("POST", "/admin/reindex", {"store": store_id, "collection": collection_id, "mode": "vectors"}),
    )
    if backfill is not None:
        assert backfill.get("mode") == "vectors", backfill
        job = wait_job(backfill["job_id"])
        if job is not None:
            result = (job.get("result") or {}).get("collections") or []
            first = result[0] if result else {}
            print(f"       backfill skipped={first.get('skipped')} embedded={first.get('embedded')}")
            assert first.get("skipped") == "no_embedding", first
            assert first.get("embedded") == 0, first

    # 面板切走再回来要能捡回还在跑的任务：任务跑在 daemon 线程里，页面只是订阅者。
    jobs_running = check(
        "GET /jobs?state=running,queued 能列出（或为空）",
        lambda: call("GET", "/jobs?state=running,queued"),
    )
    if jobs_running is not None:
        assert isinstance(jobs_running.get("jobs"), list), jobs_running

    listed = check("GET /jobs 列出历史任务（含 meta）", lambda: call("GET", "/jobs"))
    if listed is not None and backfill is not None:
        rows = listed.get("jobs") or []
        mine = [j for j in rows if j.get("job_id") == backfill["job_id"]]
        assert mine, f"刚提交的任务应出现在 /jobs 列表里（共 {len(rows)} 条）"
        meta = mine[0].get("meta") or {}
        print(f"       job meta={json.dumps(meta, ensure_ascii=False)}")
        assert meta.get("mode") == "vectors", meta
        assert meta.get("collection") == collection_id, meta

    print("\n[模型选择]")
    nomodels = check(
        "无密钥时 GET /provider/models 返回 missing_credentials",
        lambda: call("GET", "/provider/models", expect=403),
    )
    if nomodels is not None:
        assert (nomodels.get("error") or {}).get("code") == "missing_credentials", nomodels

    noprobe = check(
        "无密钥时 POST /provider/probe 返回 missing_credentials",
        lambda: call("POST", "/provider/probe", {"embedding": "BAAI/bge-m3"}, expect=403),
    )
    if noprobe is not None:
        assert (noprobe.get("error") or {}).get("code") == "missing_credentials", noprobe

    switch = check(
        "无密钥时切换 embedding 模型会要求确认维度",
        lambda: call(
            "PATCH",
            f"/collections/{collection_id}",
            {"store": store_id, "embedding": {"model": "BAAI/bge-large-zh-v1.5"}},
            expect=403,
        ),
    )
    if switch is not None:
        err = switch.get("error") or {}
        assert err.get("code") in ("missing_credentials", "provider_error"), switch
        assert "维度" in (err.get("message") or ""), switch

    rerank_patch = check(
        "PATCH /collections 可关闭重排并回显 rerank",
        lambda: call(
            "PATCH",
            f"/collections/{collection_id}",
            {"store": store_id, "rerank": {"enabled": False}},
        ),
    )
    if rerank_patch is not None:
        rerank = rerank_patch.get("rerank") or {}
        print(f"       rerank={rerank}")
        assert rerank.get("enabled") is False, rerank
        assert rerank.get("model"), rerank

    check(
        "恢复重排",
        lambda: call(
            "PATCH",
            f"/collections/{collection_id}",
            {"store": store_id, "rerank": {"enabled": True}},
        ),
    )

    print("\n[笔记]")
    note = check(
        "POST notes 新建",
        lambda: call(
            "POST",
            f"/collections/{collection_id}/notes",
            {"store": store_id, "title": "七音的判断顺序", "body": "先从低音问起。", "type": "concept", "tags": ["seventh"]},
        ),
    )
    if note:
        nid = note["note_id"]
        got = check("GET notes/{id} 读回", lambda: call("GET", f"/notes/{nid}?store={store_id}&collection={collection_id}"))
        if got:
            assert got.get("rev") == 1, got.get("rev")
        patched = check(
            "PATCH notes/{id} 追加正文（rev+1）",
            lambda: call("PATCH", f"/notes/{nid}", {"store": store_id, "body": "先从低音问起。\n\n再看叠加音。", "base_rev": 1}),
        )
        if patched:
            assert patched.get("rev") == 2, patched.get("rev")
        stale = check(
            "PATCH notes/{id} 用旧 base_rev → 409 conflict",
            lambda: call("PATCH", f"/notes/{nid}", {"store": store_id, "body": "x", "base_rev": 1}, expect=409),
        )
        if stale is not None:
            assert (stale.get("error") or {}).get("code") == "conflict", stale
        check(
            "GET notes 列表按 type 过滤",
            lambda: own(
                call("GET", f"/collections/{collection_id}/notes?store={store_id}&type=concept"),
                lambda d: d["notes"],
                lambda ns: any(n["note_id"] == nid for n in ns),
            ),
        )
        scoped = check(
            "检索 target=notes 只返回笔记（过滤参数顺序正确）",
            lambda: call(
                "GET",
                f"/collections/{collection_id}/search?"
                + urllib.parse.urlencode({"store": store_id, "q": "叠加音", "target": "notes", "k": 6}),
            ),
        )
        if scoped:
            hits = scoped.get("results") or []
            assert hits, "target=notes 没有命中笔记正文"
            assert all(h.get("kind") == "note" for h in hits), [h.get("kind") for h in hits]
        source_scope = check(
            "检索 target=sources 不返回笔记",
            lambda: call(
                "GET",
                f"/collections/{collection_id}/search?"
                + urllib.parse.urlencode({"store": store_id, "q": "叠加音", "target": "sources", "k": 6}),
            ),
        )
        if source_scope:
            assert not any(h.get("kind") == "note" for h in (source_scope.get("results") or []))
        deleted = check(
            "DELETE notes/{id} 删除单条笔记",
            lambda: call("DELETE", f"/notes/{nid}", {"base_rev": 2}),
        )
        if deleted is not None:
            assert deleted.get("deleted") is True, deleted
        gone = check(
            "删除后 GET notes/{id} → 404",
            lambda: call("GET", f"/notes/{nid}", expect=404),
        )
        if gone is not None:
            assert (gone.get("error") or {}).get("code") == "not_found", gone

    dedupe_key = "e2e-dedupe-" + os.urandom(4).hex()
    notes_route = f"/collections/{collection_id}/notes"
    notes_url = notes_route + "?store=" + store_id

    def dedupe_second_is_duplicate():
        payload = {
            "store": store_id,
            "title": "去重键笔记",
            "body": "同一条消息只存一次。",
            "dedupe_key": dedupe_key,
        }
        first = call("POST", notes_route, payload)
        total_before = call("GET", notes_url)["total"]
        second = call("POST", notes_route, payload)
        total_after = call("GET", notes_url)["total"]
        assert first.get("note_id"), first
        assert first.get("duplicate_of") is False, first
        assert second.get("duplicate_of") is True, second
        assert second.get("note_id") == first["note_id"], (first, second)
        assert second.get("rev") == first.get("rev"), (first, second)
        assert total_after == total_before, (total_before, total_after)

    check(
        "POST notes 同 dedupe_key 第二次返回 duplicate_of=true 且总数不变",
        dedupe_second_is_duplicate,
    )

    def no_dedupe_key_creates_two():
        payload = {
            "store": store_id,
            "title": "无去重键笔记",
            "body": "同一内容两次都应新建。",
        }
        total_before = call("GET", notes_url)["total"]
        one = call("POST", notes_route, payload)
        two = call("POST", notes_route, payload)
        total_after = call("GET", notes_url)["total"]
        assert one.get("note_id") and two.get("note_id"), (one, two)
        assert one["note_id"] != two["note_id"], (one, two)
        assert not two.get("duplicate_of"), two
        assert total_after == total_before + 2, (total_before, total_after)

    check("POST notes 不传 dedupe_key 两次产生两条", no_dedupe_key_creates_two)

    def list_has_dedupe_key():
        notes = call("GET", notes_url)["notes"]
        assert notes, "笔记列表为空"
        missing = [n["note_id"] for n in notes if "dedupe_key" not in n]
        assert not missing, missing
        assert any(n.get("dedupe_key") == dedupe_key for n in notes), dedupe_key
        assert any(n.get("dedupe_key") is None for n in notes), "应至少有一条无去重键的笔记"

    check(
        "GET notes 列表项含 dedupe_key（无则 null）",
        list_has_dedupe_key,
    )

    print("\n[学习线]")
    line = check(
        "POST lines 新建",
        lambda: call(
            "POST",
            f"/collections/{collection_id}/lines",
            {"store": store_id, "title": "Partimento 基础", "goal": "练到能当场反应", "status": "active"},
        ),
    )
    if line:
        lid = line.get("line_id") or line.get("id")
        full = check("GET lines/{id} 读回含 rev", lambda: call("GET", f"/lines/{lid}?store={store_id}&collection={collection_id}"))
        rev = (full or {}).get("rev")
        if full and rev:
            upd = check(
                "PATCH lines/{id} 追加 open_question",
                lambda: call(
                    "PATCH",
                    f"/lines/{lid}",
                    {"store": store_id, "collection": collection_id, "rev": rev, "patch": {"open_questions": [{"question": "七音是天生还是建出来的？"}]}},
                ),
            )
            if upd:
                assert upd.get("rev") == rev + 1, (upd.get("rev"), rev)
                check(
                    "PATCH lines/{id} 用旧 rev → 409 conflict",
                    lambda: call(
                        "PATCH",
                        f"/lines/{lid}",
                        {"store": store_id, "collection": collection_id, "rev": rev, "patch": {"goal": "x"}},
                        expect=409,
                    ),
                )

    print("\n[错误码 / 边界]")
    check("未知 doc_id → 404 not_found", lambda: own(
        call("GET", f"/docs/doc_does_not_exist?store={store_id}&collection={collection_id}", expect=404),
        lambda d: d.get("error", {}).get("code"),
        lambda code: code == "not_found",
    ))
    def unsupported():
        # 契约：unsupported_type，HTTP 400 或 415 都可（415 = Unsupported Media Type）
        last = None
        for status in (415, 400):
            try:
                doc = call(
                    "POST",
                    f"/collections/{collection_id}/upload?store={store_id}",
                    b"MZ...",
                    headers={"x-kb-filename": "a.exe"},
                    expect=status,
                )
                assert (doc.get("error") or {}).get("code") == "unsupported_type", doc
                return status
            except AssertionError as e:
                last = e
        raise last

    check("不支持的扩展名 → unsupported_type（400/415）", unsupported)
    check("路径逃逸 → path_escape", lambda: own(
        call("POST", "/stores/inspect", {"path": os.path.join(store_path, "..", "..", "etc", "passwd")}, expect=None),
        lambda d: d,
        lambda d: d.get("exists") is False or (d.get("error") or {}).get("code") == "path_escape",
    ))

    print("\n[删除 → 永久删除]")
    if d0 and d0.get("doc_id"):
        d0id = d0["doc_id"]
        d0_rel = d0.get("rel_path") or ""
        d0_path = os.path.join(store_path, collection_id, d0_rel) if d0_rel else ""

        def delete_doc_permanently():
            data = call(
                "DELETE",
                f"/docs/{d0id}?store={store_id}&collection={collection_id}",
            )
            assert data.get("deleted") is True, data
            # 正文直接从磁盘消失，不再进回收站
            if d0_path:
                assert not os.path.exists(d0_path), f"文件还在：{d0_path}"
            trash = os.path.join(store_path, ".kb-butler", "trash")
            if os.path.isdir(trash):
                names = os.listdir(trash)
                assert not any((d0_rel or "\0") in n for n in names), names
            return data

        check("DELETE /docs/{id} 就地永久删除（不进回收站）", delete_doc_permanently)

    print("\n[audit]")
    audit = os.path.join(store_path, ".kb-butler", "audit.log")
    if os.path.exists(audit):
        text = open(audit, encoding="utf-8", errors="replace").read()
        leaked = TOKEN in text or "SILICONFLOW" in text
        check("audit.log 已记录且不含令牌", lambda: assert_true(bool(text.strip()) and not leaked))
    else:
        print("  · 没有 audit.log（写操作是否审计未实现）")

    print("\n[仓库迁移]")
    moved_path = store_path + "-moved"
    relocated = check(
        "POST /stores/relocate 把仓库搬到新位置",
        lambda: call("POST", "/stores/relocate", {"store": store_id, "path": moved_path}),
    )
    if relocated is not None:
        print(f"       path={relocated.get('path')} moved={relocated.get('moved')}")
        assert relocated.get("moved") is True, relocated
        assert os.path.isdir(moved_path), "目标目录没有出现"
        assert not os.path.isdir(store_path), "原目录应该已经搬走"
        check(
            "搬完之后资料库仍可读（collection 还在）",
            lambda: own(
                call("GET", f"/stores/{store_id}/collections"),
                lambda d: d["collections"],
                lambda items: any(c.get("collection_id") == collection_id for c in items),
            ),
        )
        check(
            "relocate 到同一个路径 → bad_request",
            lambda: call(
                "POST", "/stores/relocate", {"store": store_id, "path": moved_path}, expect=400
            ),
        )
        back = check(
            "POST /stores/relocate 再搬回原位置",
            lambda: call("POST", "/stores/relocate", {"store": store_id, "path": store_path}),
        )
        if back is not None:
            assert os.path.isdir(store_path), "搬回失败"

    suite_http_extras(store_id, collection_id, store_path)


def raw_http(method, path, body=b"", chunked=False, timeout=20):
    """直接用 socket 发请求，看清服务端到底往连接上写了什么。

    urllib 不做 keep-alive，掩盖不了「响应后面还多写了一份」这类问题；
    面板走的是 Node 的 keep-alive 代理，所以这里必须按最坏情况验证。
    """
    sock = socket.create_connection(("127.0.0.1", PORT), timeout=timeout)
    try:
        head = (
            f"{method} {path} HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{PORT}\r\n"
            f"Authorization: Bearer {TOKEN}\r\n"
        )
        if body:
            head += "Content-Type: application/json\r\n"
        if chunked:
            head += "Transfer-Encoding: chunked\r\n\r\n"
            payload = b"%x\r\n" % len(body) + body + b"\r\n0\r\n\r\n"
        else:
            head += f"Content-Length: {len(body)}\r\n\r\n"
            payload = body
        sock.sendall(head.encode() + payload)
        chunks = []
        while True:
            try:
                piece = sock.recv(65536)
            except socket.timeout:
                break
            if not piece:
                break
            chunks.append(piece)
            # 读到完整响应就再等一小会儿：如果没有更多字节，说明连接干净。
            sock.settimeout(0.35)
        return b"".join(chunks)
    finally:
        sock.close()


def raw_http_chunked_payload(path, chunk_header, deadline=8.0):
    """发一个手工 chunked 请求，容忍服务端提前关闭连接（超限时本来就会）。"""
    sock = socket.create_connection(("127.0.0.1", PORT), timeout=deadline)
    try:
        head = (
            f"POST {path} HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{PORT}\r\n"
            f"Authorization: Bearer {TOKEN}\r\n"
            "Content-Type: application/json\r\n"
            "Transfer-Encoding: chunked\r\n\r\n"
        )
        try:
            sock.sendall(head.encode() + chunk_header)
        except OSError:
            pass
        sock.settimeout(deadline)
        chunks = []
        while True:
            try:
                piece = sock.recv(65536)
            except (socket.timeout, OSError):
                break
            if not piece:
                break
            chunks.append(piece)
        return b"".join(chunks)
    finally:
        sock.close()


def upload_pdf_with_utf8_name(store_id, collection_id, filename, data):
    """上传接口的 x-kb-filename 按 UTF-8 传输；urllib 只能发 latin-1，这里手工发。"""
    sock = socket.create_connection(("127.0.0.1", PORT), timeout=15)
    try:
        head = (
            f"POST /collections/{collection_id}/upload?store={urllib.parse.quote(store_id)} HTTP/1.1\r\n"
            f"Host: 127.0.0.1:{PORT}\r\n"
            f"Authorization: Bearer {TOKEN}\r\n"
            "Content-Type: application/pdf\r\n"
            f"x-kb-filename: "
        ).encode("ascii") + filename.encode("utf-8") + (
            f"\r\nContent-Length: {len(data)}\r\n\r\n"
        ).encode("ascii")
        sock.sendall(head + data)
        sock.settimeout(10)
        chunks = []
        while True:
            try:
                piece = sock.recv(65536)
            except socket.timeout:
                break
            if not piece:
                break
            chunks.append(piece)
            sock.settimeout(0.4)
    finally:
        sock.close()
    raw = b"".join(chunks)
    head, _, payload = raw.partition(b"\r\n\r\n")
    if b" 200 " not in head.split(b"\r\n", 1)[0]:
        raise AssertionError(f"上传失败：{raw[:400]!r}")
    envelope = json.loads(payload.decode("utf-8"))
    if not envelope.get("ok"):
        raise AssertionError(f"上传错误：{envelope}")
    return envelope.get("data") or {}


def suite_http_extras(store_id, collection_id, store_root):
    print("\n[http 细节]")

    def chunked_post_clean():
        """带 chunked body 的 POST 不能把残余分块写回连接。

        这是真实踩过的坑：处理器不读 body 时，残留的 chunk 会被当成下一个
        请求行，Node 侧只看到一句 Parse Error，面板报 daemon_down。
        """
        raw = raw_http(
            "POST", f"/collections/{collection_id}/catalogue", body=b"{}", chunked=True
        )
        text = raw.decode("utf-8", "replace")
        assert text.startswith("HTTP/1.1 200"), f"首个响应不是 200：{text[:200]}"
        assert text.count("HTTP/1.1") == 1, f"一条连接上出现了多个响应：{text[:400]}"
        assert "<html" not in text.lower(), "响应后面跟着一个错误页"
        return "chunked POST 只写了一份响应"

    check("chunked 请求体不会污染 keep-alive 连接", chunked_post_clean)

    def json_body_too_large():
        """4MB JSON 上限必须在读 body 之前拒绝，不能先读 200MB。"""
        payload = b'{"x":"' + b"a" * (4 * 1024 * 1024 + 64) + b'"}'
        # 必须选一个真正解析 JSON 的写路由；catalogue 重建不读 body。
        raw = raw_http("POST", "/storage/prune", body=payload)
        text = raw.decode("utf-8", "replace")
        assert text.startswith("HTTP/1.1 413"), f"不是 413：{text[:200]}"
        assert "too_large" in text, f"错误码不对：{text[:400]}"
        return "5MB JSON 在读取前被 413"

    check("超大 JSON 请求体预先拒绝", json_body_too_large)

    def chunked_json_too_large():
        """chunked 没有 Content-Length 可查，读取也必须按 4MB 上限截断。"""
        payload = b'{"x":"' + b"a" * (4 * 1024 * 1024 + 64) + b'"}'
        chunk = b"%x\r\n" % len(payload) + payload + b"\r\n0\r\n\r\n"
        raw = raw_http_chunked_payload("/storage/prune", chunk)
        text = raw.decode("utf-8", "replace")
        assert text.startswith("HTTP/1.1 413"), f"不是 413：{text[:300]}"
        assert "too_large" in text, f"错误码不对：{text[:500]}"
        return "chunked 5MB 被 413"

    check("chunked 超大 JSON 请求体有界拒绝", chunked_json_too_large)

    def chunked_negative_size():
        """负的 chunk size 不能当 EOF：必须按协议错误拒绝，且连接能收尾。"""
        chunk = b"-1\r\n" + b"x" * 16 + b"\r\n0\r\n\r\n"
        raw = raw_http_chunked_payload("/storage/prune", chunk)
        text = raw.decode("utf-8", "replace")
        assert text.startswith("HTTP/1.1 400"), f"不是 400：{text[:300]}"
        assert "bad_request" in text, f"错误码不对：{text[:500]}"
        return "负 chunk size → 400"

    check("chunked 负分块长度被拒绝", chunked_negative_size)

    def anchors_visible_after_upload():
        """上传后 anchors 缓存必须失效：否则面板要等一次手动重建才看见新谱例。"""
        rebuilt = call("POST", f"/collections/{collection_id}/catalogue", {})
        assert rebuilt and rebuilt.get("counts"), f"重建失败：{rebuilt}"
        anchors_file = os.path.join(store_root, collection_id, "catalogue", "anchors.jsonl")
        assert os.path.isfile(anchors_file), anchors_file
        md = (
            "# 新谱例资料\n\n"
            "> 🎼 **Ex. 99 缓存探针**｜**书 p.2 / PDF p.2**｜谱面未转写\n\n"
            "〔p.2〕缓存探针正文 unique-anchor-probe-9271。\n"
        )
        up = call(
            "POST",
            f"/collections/{collection_id}/upload?store={store_id}",
            md.encode("utf-8"),
            headers={"x-kb-filename": "anchor_probe.md"},
        )
        assert up and up.get("doc_id"), up
        data = call(
            "GET",
            f"/collections/{collection_id}/anchors?store={store_id}",
        )
        labels = [str(a.get("label") or "") for a in (data.get("anchors") or [])]
        assert any(label.startswith("99 缓存探针") for label in labels), labels[:10]
        return "上传后 anchors 立即含 99 缓存探针"

    check("上传后 anchors 缓存立即失效", anchors_visible_after_upload)

    def catalogue_files():
        # 这个端点是「给面板直接显示的文件」，返回 markdown 原文而不是 JSON 信封。
        raw = call("GET", f"/collections/{collection_id}/catalogue", raw=True)
        text = raw.decode("utf-8", "replace")
        assert text.startswith("# "), f"不是 markdown 索引：{text[:80]!r}"
        assert "书目" in text, "索引里没有书目表"
        return text.splitlines()[0]

    check("GET /collections/{c}/catalogue 返回总索引", catalogue_files)

    def storage_usage():
        data = call("GET", f"/storage?store={urllib.parse.quote(store_id)}")
        assert isinstance(data, dict), f"storage 返回 {type(data)}"
        assert "total" in data and data["total"] >= 0, data
        return f"total={data['total']}"

    check("GET /storage 统计各目录占用", storage_usage)

    def page_png_on_text_doc():
        docs = call("GET", f"/collections/{collection_id}/docs")
        doc = (docs.get("docs") or [{}])[0]
        # 文本资料没有 PDF：pdfinfo 要给出明确错误而不是 500。
        try:
            call("GET", f"/docs/{doc['doc_id']}/pdfinfo", expect=(400, 404, 409))
        except AssertionError:
            raise
        return "文本资料没有 pdfinfo，按契约报错"

    check("纯文本资料请求 pdfinfo 有明确错误", page_png_on_text_doc)

    suite_pdf(store_id, collection_id, store_root)


def make_test_pdf(pages=3):
    """现造一个带文字层的 PDF，不依赖外部样本文件。"""
    try:
        import fitz  # PyMuPDF
    except ImportError:  # pragma: no cover - 装不上就跳过
        return None
    doc = fitz.open()
    for i in range(1, pages + 1):
        page = doc.new_page()
        page.insert_text(
            (72, 96),
            "Chapter %d" % i,
            fontsize=18,
        )
        page.insert_text(
            (72, 130),
            "The seventh is prepared on the bass and resolved downward.",
            fontsize=11,
        )
        page.insert_text((72, 760), "%d" % i, fontsize=10)  # 页脚页码
    data = doc.tobytes()
    doc.close()
    return data


def suite_pdf(store_id, collection_id, store_path):
    """PDF 全链路：上传进 originals → 阅读器要的 Range → 逐页出图 → 删资料库。"""
    print("\n[pdf]")
    pdf = make_test_pdf()
    if pdf is None:
        print("  - 跳过：没有 PyMuPDF")
        return

    created = check(
        "建临时资料库 pdftest",
        lambda: call("POST", "/collections", {"store": store_id, "name": "pdftest"}),
    )
    if not created:
        return

    up = check(
        "上传 PDF 走 originals/ 并建立索引",
        lambda: call(
            "POST",
            "/collections/pdftest/upload",
            pdf,
            headers={"x-kb-filename": "probe3.pdf"},
        ),
    )
    doc_id = up["doc_id"] if up else None
    if doc_id:
        assert up["status"] == "done", f"状态 {up['status']}"
        assert up["pages"] == 3, f"页数 {up['pages']}"

    q = "?store=%s&collection=pdftest" % urllib.parse.quote(store_id)

    def pdfinfo_ok():
        data = call("GET", "/docs/%s/pdfinfo%s" % (doc_id, q))
        assert data["rel_path"].startswith("originals/"), data["rel_path"]
        assert data["pages"] == 3, data["pages"]
        assert data["page_offset"]["kind"] == "same", data["page_offset"]
        return data["rel_path"]

    check("GET /docs/{id}/pdfinfo 指向 originals/", pdfinfo_ok)

    def pdf_full():
        raw = call("GET", "/docs/%s/pdf%s" % (doc_id, q), raw=True)
        assert raw[:5] == b"%PDF-", raw[:20]
        return f"{len(raw)} bytes"

    check("GET /docs/{id}/pdf 返回整本 PDF", pdf_full)

    def pdf_chinese_filename_header():
        """中文文件名：RFC 5987 filename* 给浏览器，ASCII fallback 给老客户端。"""
        data = make_test_pdf(2)
        uploaded = upload_pdf_with_utf8_name(
            store_id, "pdftest", "中文谱例.pdf", data
        )
        cn_doc = uploaded.get("doc_id")
        assert cn_doc, uploaded
        req = urllib.request.Request(
            BASE + "/docs/%s/pdf%s" % (cn_doc, q),
            headers={"authorization": "Bearer " + TOKEN},
        )
        with urllib.request.urlopen(req, timeout=30) as res:
            status, body, headers = res.status, res.read(), res.headers
        assert status == 200, status
        disposition = headers.get("Content-Disposition") or ""
        assert "filename*=UTF-8''" in disposition, disposition
        encoded = urllib.parse.quote("中文谱例.pdf", safe="")
        assert encoded in disposition, disposition
        ascii_part = disposition.split("filename*=")[0]
        assert "filename=" in ascii_part, disposition
        assert all(ord(ch) < 128 for ch in ascii_part), disposition
        assert body[:5] == b"%PDF-", body[:20]
        return disposition

    check(
        "中文文件名 PDF 下载头（RFC 5987 + ASCII fallback）",
        pdf_chinese_filename_header,
    )

    def pdf_range():
        req = urllib.request.Request(
            BASE + "/docs/%s/pdf%s" % (doc_id, q),
            headers={"authorization": "Bearer " + TOKEN, "Range": "bytes=0-99"},
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                status, body, headers = res.status, res.read(), res.headers
        except urllib.error.HTTPError as e:  # pragma: no cover
            status, body, headers = e.code, e.read(), e.headers
        assert status == 206, f"Range 请求返回 {status}"
        assert len(body) == 100, len(body)
        assert headers.get("Content-Range"), "缺 Content-Range"
        assert headers.get("Accept-Ranges") == "bytes", headers.get("Accept-Ranges")
        return headers.get("Content-Range")

    check("GET /docs/{id}/pdf 支持 HTTP Range（阅读器要靠它流式翻页）", pdf_range)

    def page_png():
        raw = call("GET", "/docs/%s/page.png?n=2&%s" % (doc_id, q[1:]), raw=True)
        assert raw[:8] == b"\x89PNG\r\n\x1a\n", raw[:8]
        return f"{len(raw)} bytes"

    check("GET /docs/{id}/page.png 逐页渲染", page_png)

    def ocr_pipeline():
        """OCR 不只跑识别，还要把结果挂回资料（否则跑完仍然搜不到）。"""
        started = call("POST", f"/docs/{doc_id}/ocr?{q[1:]}", {"force": True})
        job_id = (started or {}).get("job_id")
        assert job_id, f"没有拿到 job：{started}"
        # 同一条资料再点一次：要么把正在跑的任务还回来（deduped），
        # 要么因为已经建好索引而跳过；都不允许再起一个并发任务抢着写同一份 md。
        again = call("POST", f"/docs/{doc_id}/ocr?{q[1:]}", {"force": True})
        assert (
            again.get("deduped")
            or again.get("skipped") == "already_indexed"
            or again.get("job_id") == job_id
        ), f"重复触发 OCR 起了第二个任务：{again}"
        deadline = time.time() + 180
        job = None
        while time.time() < deadline:
            time.sleep(1)
            job = call("GET", f"/jobs/{job_id}")
            if job.get("state") in ("done", "failed"):
                break
        assert job and job.get("state") == "done", f"OCR 任务没完成：{job}"
        result = job.get("result") or {}
        applied = result.get("applied") or {}
        assert applied.get("chunks"), f"没有写回块：{applied}"
        qa = result.get("qa") or {}
        assert "checks" in qa, qa
        docs = call("GET", "/collections/pdftest/docs" + q)
        row = [d for d in docs["docs"] if d["doc_id"] == doc_id][0]
        assert row["status"] == "done", row["status"]
        return "pages=%s chunks=%s qa=%s" % (
            (result.get("assembled") or {}).get("stats", {}).get("pdf_pages"),
            applied.get("chunks"),
            "pass" if qa.get("passed") else "warn",
        )

    check("OCR 任务跑完会把正文挂回资料并重建索引", ocr_pipeline)

    def ocr_keeps_pdf_link():
        """OCR 把正文改成 extracted/*.md 之后，PDF 关联不能跟着丢。

        旧版上传的 meta.pdf 里没有 rel_path，写完 OCR 之后 doc.rel_path 变成
        extracted/*.md，pdfinfo 就再也找不到原件（阅读器跳页失效，原件成孤儿）。
        """
        info = call("GET", "/docs/%s/pdfinfo%s" % (doc_id, q))
        rel = info.get("rel_path") or ""
        assert rel.startswith("originals/"), rel
        assert os.path.isfile(os.path.join(store_path, "pdftest", rel)), rel
        return rel

    check("OCR 写回正文之后仍保留 PDF 关联", ocr_keeps_pdf_link)

    def catalogue_indexed():
        data = call("POST", f"/collections/{collection_id}/catalogue", {})
        indexed = data.get("indexed") or {}
        assert indexed.get("slug") == "catalogue", indexed
        docs = call("GET", f"/collections/{collection_id}/docs")
        slugs = [d["slug"] for d in docs["docs"]]
        assert "catalogue" in slugs, slugs[:8]
        return f"chunks={indexed.get('chunks')}"

    check("重建 catalogue 会把总索引注册成可检索资料", catalogue_indexed)

    def attach_external_pdf():
        """老语料补关联：已有 md 指向仓库外的 PDF，并按书页换算 PDF 页。"""
        md_doc = call(
            "POST",
            "/collections/pdftest/upload",
            SAMPLE_MD.encode("utf-8"),
            headers={"x-kb-filename": "linked_md.md"},
        )
        tmpdir = tempfile.mkdtemp(prefix="kb-attach-")
        pdf_path = os.path.join(tmpdir, "outside3.pdf")
        with open(pdf_path, "wb") as handle:
            handle.write(pdf)
        try:
            data = call(
                "POST",
                "/collections/pdftest/attach-pdf",
                {"doc_id": md_doc["doc_id"], "path": pdf_path, "page_offset": "book = pdf - 1"},
            )
            assert data["external"] is True, data
            assert data["pdf"]["pages"] == 3, data["pdf"]
            assert data["pdf"]["source_path"] == pdf_path, data["pdf"]
            info = call(
                "GET",
                "/docs/%s/pdfinfo?page=1&%s" % (md_doc["doc_id"], q[1:]),
            )
            assert info["pdf_page"] == 2, info  # 书页 1 → PDF 第 2 页（book = pdf - 1）
            raw = call(
                "GET",
                "/docs/%s/page.png?n=1&%s" % (md_doc["doc_id"], q[1:]),
                raw=True,
            )
            assert raw[:8] == b"\x89PNG\r\n\x1a\n", raw[:8]
            return "pdf_page=%s" % info["pdf_page"]
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)

    check("attach-pdf 把已有资料关联到仓库外 PDF，并按书页换算 PDF 页", attach_external_pdf)

    def delete_trashes_pdf_and_ocr_runs():
        """删一本 PDF 资料：原件、正文、OCR 工作目录一起从磁盘删掉，并重建 catalogue。

        旧实现只看 doc.rel_path，语料导入的书 rel_path 是 sources/*.md，
        originals/ 里的 PDF 会留在磁盘上变成孤儿；OCR runs 也永远不清。
        现在没有回收站：删掉就是删掉。
        """
        docs = call("GET", "/collections/pdftest/docs" + q)["docs"]
        row = [d for d in docs if d["doc_id"] == doc_id][0]
        slug = row["slug"]
        info = call("GET", "/docs/%s/pdfinfo%s" % (doc_id, q))
        original = os.path.join(store_path, "pdftest", info["rel_path"])
        assert os.path.isfile(original), original
        runs = os.path.join(store_path, "pdftest", ".kb-butler", "ocr", "runs")
        assert any(n.startswith(doc_id + "-") for n in os.listdir(runs)), "OCR 目录缺失"
        data = call("DELETE", "/docs/%s%s&rebuild_catalogue=1" % (doc_id, q))
        assert data.get("deleted") is True, data
        assert not os.path.exists(original), "originals/ 里的原件没有删掉：%s" % original
        assert any(
            (f or {}).get("path") == info["rel_path"] for f in data.get("files") or []
        ), data
        assert not any(
            n.startswith(doc_id + "-") for n in os.listdir(runs)
        ), "OCR 工作目录没有跟着删掉"
        trash = os.path.join(store_path, ".kb-butler", "trash")
        base = os.path.basename(info["rel_path"])
        if os.path.isdir(trash):
            assert not any(base in n for n in os.listdir(trash)), "文件进了回收站"
        rebuilt = data.get("catalogue") or {}
        assert rebuilt.get("files"), "catalogue 没有重建：%s" % rebuilt
        index_md = os.path.join(store_path, "pdftest", "catalogue", "00_INDEX.md")
        if os.path.isfile(index_md):
            text = io.open(index_md, encoding="utf-8").read()
            assert slug not in text, "catalogue 里还留着已删的 %s" % slug
        return "files=%d ocr_runs=%d" % (
            len(data.get("files") or []),
            len(data.get("ocr_runs") or []),
        )

    check("删 PDF 资料永久删除原件与 OCR 目录，并重建 catalogue", delete_trashes_pdf_and_ocr_runs)

    def shared_pdf_kept():
        """两本书共用一份被复制进 originals/ 的 PDF：删一本不能搬走原件。"""
        tmpdir = tempfile.mkdtemp(prefix="kb-share-")
        path = os.path.join(tmpdir, "shared.pdf")
        with open(path, "wb") as handle:
            handle.write(make_test_pdf(2))
        try:
            first = call(
                "POST",
                "/collections/pdftest/upload",
                "# 共用原件 A\n\n〔p.1〕第一本的正文。\n".encode("utf-8"),
                headers={"x-kb-filename": "share_a.md"},
            )
            second = call(
                "POST",
                "/collections/pdftest/upload",
                "# 共用原件 B\n\n〔p.1〕第二本的正文。\n".encode("utf-8"),
                headers={"x-kb-filename": "share_b.md"},
            )
            one = call(
                "POST",
                "/collections/pdftest/attach-pdf",
                {"doc_id": first["doc_id"], "path": path, "copy": True},
            )
            two = call(
                "POST",
                "/collections/pdftest/attach-pdf",
                {"doc_id": second["doc_id"], "path": path, "copy": True},
            )
            # attach-pdf 的响应是 {"pdf": block, ...}，原件路径在 block 里
            rel = one["pdf"]["rel_path"]
            assert rel == two["pdf"]["rel_path"], (one, two)
            target = os.path.join(store_path, "pdftest", rel)
            assert os.path.isfile(target), target
            data = call("DELETE", "/docs/%s%s" % (first["doc_id"], q))
            assert os.path.isfile(target), "共用原件被删掉的那本一起搬走了"
            assert any(
                (f or {}).get("reason") == "shared" for f in data.get("shared_files") or []
            ), data
            info = call("GET", "/docs/%s/pdfinfo%s" % (second["doc_id"], q))
            assert info["pages"] == 2, info
            raw = call("GET", "/docs/%s/pdf%s" % (second["doc_id"], q), raw=True)
            assert raw[:5] == b"%PDF-", raw[:20]
            # 最后一本删掉时没有别人引用它了，原件才该真的被删掉。
            call("DELETE", "/docs/%s%s" % (second["doc_id"], q))
            assert not os.path.exists(target), "最后一本删了原件还在"
            return "rel_path=%s" % rel
        finally:
            shutil.rmtree(tmpdir, ignore_errors=True)

    check("共用 originals 原件：删一本只解引用，另一本仍可读", shared_pdf_kept)

    def remove_collection():
        """永久删除资料库：整个目录（含 originals/ 与 index.sqlite）从磁盘消失。"""
        col_path = os.path.join(store_path, "pdftest")
        assert os.path.isdir(col_path), col_path
        data = call("DELETE", "/collections/pdftest")
        assert os.path.realpath(data["removed"]) == os.path.realpath(col_path), data
        assert not os.path.exists(col_path), "资料库目录还在"
        assert "pdftest" not in data["remaining"], data["remaining"]
        cols = call("GET", f"/stores/{store_id}/collections")["collections"]
        assert all(c["collection_id"] != "pdftest" for c in cols), "还列在仓库里"
        trash = os.path.join(store_path, ".kb-butler", "trash")
        if os.path.isdir(trash):
            assert not any("pdftest" in n for n in os.listdir(trash)), "进了回收站"
        return "已永久删除"

    check("DELETE /collections/{id} 永久删除并摘掉登记", remove_collection)

    def empty_trash():
        """旧版本遗留的回收站仍要能清：里层的 originals/ 与 index.sqlite 也要删掉。"""
        trash = os.path.join(store_path, ".kb-butler", "trash")
        legacy = os.path.join(trash, "20240101-000000-collection-legacy")
        os.makedirs(os.path.join(legacy, "originals"), exist_ok=True)
        with open(os.path.join(legacy, "originals", "old.pdf"), "wb") as fh:
            fh.write(b"%PDF-1.4 legacy")
        before = [n for n in os.listdir(trash)] if os.path.isdir(trash) else []
        data = call("POST", "/storage/prune", {"store": store_id, "empty_trash": True})
        left = [n for n in os.listdir(trash)] if os.path.isdir(trash) else []
        assert not left, "回收站没清干净：%s" % left[:5]
        assert not os.path.exists(legacy), "回收站目录里的文件没删掉"
        assert data["freed_bytes"] > 0, data
        return "freed=%s 项=%d" % (data["freed_bytes"], len(before))

    check("POST /storage/prune empty_trash 清空旧回收站", empty_trash)


SAMPLE_MD = """---
book: 和声与对位练习
slug: C011
pages: 3
---

# 七音与转位

〔p.1〕判断七音的第一步是看低音：低音上承担的是哪一音？

〔p.2〕如果低音上的音是导音，那么上面的叠置就决定了它是属七还是减七。

〔p.3〕最后一个动作是下行解决。
"""


def own(data, extract, pred):
    """在 check() 里做多步断言的小工具。"""
    value = extract(data)
    assert pred(value), f"断言失败，实际：{value!r}"
    return value


def assert_true(v):
    assert v, "断言为假"


def call_unauth():
    req = urllib.request.Request(BASE + "/health", method="GET")
    try:
        with urllib.request.urlopen(req, timeout=5) as res:
            raise AssertionError(f"未带 token 也拿到了 HTTP {res.status}")
    except urllib.error.HTTPError as e:
        assert e.code == 403, f"未带 token 返回 {e.code}，期望 403"
        return e.code


def check_open_in_app_argv():
    """P0-02：恶意路径必须作为 argv 单独传入，不能出现在 AppleScript 源码里。"""
    from server.kb import service as svc

    evil = '/tmp/kb-" & do shell script "true" & ".pdf'
    captured = {}
    original = svc.subprocess.run

    def fake_run(args, **kwargs):
        captured["args"] = list(args)
        return subprocess.CompletedProcess(args, 0, b"", b"")

    svc.subprocess.run = fake_run
    try:
        svc._open_in_app(evil, 7, "skim")
    finally:
        svc.subprocess.run = original

    args = captured.get("args") or []
    assert evil in args, f"路径没有作为单独 argv 传入：{args!r}"
    if args and args[0] == "osascript":
        script = args[2]
        assert evil not in script, "恶意路径被拼进了 AppleScript 源码"
        assert args[-1] == "7", f"页码没有作为 argv 传入：{args!r}"
    return "argv 参数化"


def check_slice_pages_gap():
    """P0-09：页标缺号时只返回请求页，不能把后面整本书都当成这一页。"""
    from server.kb.service import slice_pages

    text = "〔p.48〕第四十八页正文\n\n〔p.50〕第五十页正文\n\n〔p.52〕第五十二页正文"
    body, found, available = slice_pages(text, 48, 1)
    assert found and "第四十八页" in body and "第五十页" not in body, body
    assert 48 in available and 49 not in available, available
    body2, found2, _ = slice_pages(text, 49, 1)
    assert not found2 and body2 == "", (body2, found2)
    body3, found3, _ = slice_pages(text, 50, 1)
    assert found3 and "第五十页" in body3 and "第五十二页" not in body3, body3
    return "48/50 跳号正确"


def check_chunking_pdf_marker():
    """P0-11：`〔p.??/pdf.N〕` 不能整段丢弃，用 PDF 页作为定位页。"""
    from server.kb import chunking

    text = "〔p.??/pdf.1〕封面页\n\n〔p.2〕第二页正文\n\n〔p.??/pdf.3〕前言"
    pages = chunking.extract_pages(text)
    assert [p for p, _t in pages] == [1, 2, 3], pages
    assert chunking.page_span_totals(pages) == 3, pages
    assert chunking.PAGE_RE.findall("〔p.??/pdf.1〕") == [], "PAGE_RE 不应吞掉未知书页标"
    return "1/2/3 三页均在"


if __name__ == "__main__":
    sys.exit(main())
