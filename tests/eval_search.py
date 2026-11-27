#!/usr/bin/env python3
"""知识管家检索评测：recall@8 / MRR@8 / 延迟 + no-match 空结果检查。

用法（零第三方依赖，只用 urllib + stdlib）：

    server/.venv/bin/python tests/eval_search.py
    server/.venv/bin/python tests/eval_search.py --no-key   # 强制关键词降级模式
    server/.venv/bin/python tests/eval_search.py --keep     # 保留临时 runtime/store 供排查

脚本会：
1. 用临时 runtime 目录启动一个独立的 butlerd（绝不碰真实仓库）；
2. 建临时 store + collection，上传 tests/golden/corpus/*.md；
3. 读 tests/golden/queries.jsonl，逐条调用 /search（k=8），
   40 条有靶查询每条都跑 keyword 与 hybrid 两种模式；
4. 输出 recall@8 / MRR@8 / p50 / p95 表格、no-match 结果、未命中明细、
   PASS/FAIL 判定与一份 JSON 摘要；退出码 0=全部 PASS，1=有 FAIL，2=环境/启动失败。

corpus 全部为**自造示例数据**，不是真实出版物，见各文件开头的「示例数据」标注。
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DAEMON = ROOT / "server" / "butlerd.py"
GOLDEN_DIR = Path(__file__).resolve().parent / "golden"
CORPUS_DIR = GOLDEN_DIR / "corpus"
QUERIES_FILE = GOLDEN_DIR / "queries.jsonl"

K = 8
RECALL_MIN = 0.85
P95_MAX_MS = 300.0
EXPECTED_DOCS = 6
EXPECTED_PAGES_PER_DOC = 3


class Failure(RuntimeError):
    """启动/契约错误：打印诊断并以退出码 2 结束。"""


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def log_tail(path: Path, lines: int = 40) -> str:
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return "(daemon 日志不可读)"
    return "\n".join(text.splitlines()[-lines:]) or "(daemon 日志为空)"


class Client:
    def __init__(self, base: str, token: str):
        self.base = base
        self.token = token

    def call(self, method: str, route: str, body=None, headers=None, timeout: float = 180.0):
        url = self.base + route
        data = None
        hdrs = {"authorization": "Bearer " + self.token}
        if body is not None:
            if isinstance(body, (bytes, bytearray)):
                data = bytes(body)
                hdrs.setdefault("content-type", "application/octet-stream")
            else:
                data = json.dumps(body, ensure_ascii=False).encode("utf-8")
                hdrs["content-type"] = "application/json"
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(url, data=data, method=method, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=timeout) as res:
                status = res.status
                payload = res.read()
        except urllib.error.HTTPError as exc:
            status = exc.code
            payload = exc.read()
        except Exception as exc:  # 连接失败等
            raise Failure("%s %s 请求失败：%s" % (method, route, exc)) from exc

        parsed = None
        try:
            parsed = json.loads(payload.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            parsed = None
        if status != 200:
            detail = payload[:300].decode("utf-8", "replace")
            if isinstance(parsed, dict):
                err = parsed.get("error")
                if isinstance(err, dict):
                    detail = str(err.get("message") or err.get("code") or err)
                elif err:
                    detail = str(err)
            raise Failure("%s %s -> HTTP %s：%s" % (method, route, status, detail))
        if isinstance(parsed, dict) and "ok" in parsed:
            if not parsed.get("ok"):
                err = parsed.get("error")
                raise Failure("%s %s 返回 ok=false：%s" % (method, route, err))
            return parsed.get("data")
        return parsed


def wait_health(client: Client, proc: subprocess.Popen, log_path: Path, deadline: float = 30.0) -> dict:
    start = time.time()
    while time.time() - start < deadline:
        if proc.poll() is not None:
            raise Failure("butlerd 提前退出（code=%s）：\n%s" % (proc.returncode, log_tail(log_path)))
        try:
            health = client.call("GET", "/health", timeout=3.0)
            if isinstance(health, dict):
                return health
        except Failure:
            pass
        time.sleep(0.2)
    raise Failure("butlerd 在 %.0fs 内没有就绪：\n%s" % (deadline, log_tail(log_path)))


def wait_job(client: Client, job_id: str, deadline: float = 180.0) -> dict:
    start = time.time()
    while time.time() - start < deadline:
        job = client.call("GET", "/jobs/" + job_id)
        state = (job or {}).get("status") or (job or {}).get("state")
        if state in ("done", "completed"):
            return job
        if state in ("failed", "error"):
            raise Failure("job %s 失败：%s" % (job_id, json.dumps(job, ensure_ascii=False)[:500]))
        time.sleep(0.2)
    raise Failure("job %s 超时" % job_id)


def load_queries() -> list[dict]:
    if not QUERIES_FILE.exists():
        raise Failure("缺少查询集：%s" % QUERIES_FILE)
    rows = []
    for lineno, line in enumerate(QUERIES_FILE.read_text(encoding="utf-8").splitlines(), 1):
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except ValueError as exc:
            raise Failure("queries.jsonl 第 %d 行不是合法 JSON：%s" % (lineno, exc)) from exc
        query = row.get("query")
        if not isinstance(query, str) or not query.strip():
            raise Failure("queries.jsonl 第 %d 行缺少 query" % lineno)
        if row.get("mode") not in ("keyword", "hybrid"):
            raise Failure("queries.jsonl 第 %d 行 mode 必须是 keyword|hybrid" % lineno)
        targets = row.get("target") or []
        if not isinstance(targets, list):
            raise Failure("queries.jsonl 第 %d 行 target 必须是数组" % lineno)
        for target in targets:
            if not isinstance(target, dict) or not target.get("slug"):
                raise Failure("queries.jsonl 第 %d 行 target 缺少 slug" % lineno)
            if target.get("page") is not None and not isinstance(target["page"], int):
                raise Failure("queries.jsonl 第 %d 行 target.page 必须是整数" % lineno)
        rows.append(row)
    if not rows:
        raise Failure("queries.jsonl 为空")
    return rows


def corpus_files() -> list[Path]:
    files = sorted(CORPUS_DIR.glob("*.md"))
    if not files:
        raise Failure("corpus 为空：%s" % CORPUS_DIR)
    return files


def pct(values: list[float], percent: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = max(0, math.ceil(percent / 100.0 * len(ordered)) - 1)
    return ordered[index]


def fmt_ms(value: float) -> str:
    return "%.1f" % value


def fmt_score(value: float) -> str:
    return "%.3f" % value


def match_targets(targets: list[dict], results: list[dict], k: int) -> tuple[int, float, int | None]:
    """返回 (命中的 target 数, reciprocal rank, 首个命中排名)。"""
    matched = set()
    first_rank = None
    for rank, result in enumerate(results[:k], 1):
        for target in targets:
            if (target["slug"], target.get("page")) in matched:
                continue
            if result.get("slug") != target["slug"]:
                continue
            if target.get("page") is not None and result.get("page") != target["page"]:
                continue
            matched.add((target["slug"], target.get("page")))
            if first_rank is None:
                first_rank = rank
    rr = 1.0 / first_rank if first_rank else 0.0
    return len(matched), rr, first_rank


def summarize(runs: list[dict]) -> dict:
    total = len(runs)
    if not total:
        return {"n": 0, "recall@8": 0.0, "mrr@8": 0.0,
                "p50_wall_ms": 0.0, "p95_wall_ms": 0.0,
                "p50_daemon_ms": 0.0, "p95_daemon_ms": 0.0}
    ok_runs = [run for run in runs if run.get("ok")]
    wall = [run["wall_ms"] for run in ok_runs]
    daemon = [run["daemon_ms"] for run in ok_runs if run.get("daemon_ms") is not None]
    return {
        "n": total,
        "recall@8": round(sum(run["recall"] for run in runs) / total, 4),
        "mrr@8": round(sum(run["rr"] for run in runs) / total, 4),
        "p50_wall_ms": round(pct(wall, 50), 1),
        "p95_wall_ms": round(pct(wall, 95), 1),
        "p50_daemon_ms": round(pct(daemon, 50), 1),
        "p95_daemon_ms": round(pct(daemon, 95), 1),
    }


def run_search(client: Client, store_id: str, collection_id: str, query: str, mode: str) -> dict:
    route = "/collections/%s/search?%s" % (
        collection_id,
        urllib.parse.urlencode({"store": store_id, "q": query, "k": K, "mode": mode}),
    )
    started = time.perf_counter()
    data = client.call("GET", route)
    wall_ms = (time.perf_counter() - started) * 1000.0
    if not isinstance(data, dict):
        raise Failure("search 返回结构异常：%r" % (data,))
    return {
        "results": data.get("results") or [],
        "degraded": data.get("degraded") or [],
        "elapsed_ms": data.get("elapsed_ms"),
        "wall_ms": wall_ms,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="知识管家检索评测（golden set，示例数据）")
    parser.add_argument("--keep", action="store_true", help="保留临时 runtime/store 目录")
    parser.add_argument("--no-key", action="store_true",
                        help="不把 SILICONFLOW_API_KEY 传给 daemon，强制关键词降级路径")
    parser.add_argument("--json-out", default=None, help="把 JSON 摘要另写到指定路径")
    args = parser.parse_args(argv)

    if not DAEMON.exists():
        print("FAIL 找不到 daemon：%s" % DAEMON)
        return 2

    queries = load_queries()
    files = corpus_files()
    targeted = [row for row in queries if row.get("target")]
    no_match = [row for row in queries if not row.get("target")]

    tmp = Path(tempfile.mkdtemp(prefix="kb-eval-"))
    runtime_dir = tmp / "runtime"
    runtime_dir.mkdir(parents=True, exist_ok=True)
    store_dir = tmp / "store"
    log_path = tmp / "daemon.log"
    token = "eval-" + str(os.getpid()) + "-" + str(int(time.time()))
    port = free_port()
    base = "http://127.0.0.1:%d" % port

    env = os.environ.copy()
    if args.no_key:
        env.pop("SILICONFLOW_API_KEY", None)
    env.setdefault("PYTHONUNBUFFERED", "1")

    log_file = open(log_path, "wb")
    proc = subprocess.Popen(
        [sys.executable, str(DAEMON), "--port", str(port), "--token", token,
         "--runtime-dir", str(runtime_dir)],
        cwd=str(ROOT),
        stdout=log_file,
        stderr=subprocess.STDOUT,
        env=env,
    )

    code = 2
    client = Client(base, token)
    try:
        health = wait_health(client, proc, log_path)
        has_key = bool(health.get("has_key"))
        print("知识管家检索评测（golden set，corpus 为自造示例数据，不是真实出版物）")
        print("daemon=%s  runtime=%s" % (base, tmp))
        print("SILICONFLOW_API_KEY=%s  has_key=%s  daemon_state=%s  degraded=%s" % (
            "未传入(--no-key)" if args.no_key else ("存在" if os.environ.get("SILICONFLOW_API_KEY") else "未设置"),
            has_key,
            health.get("daemon_state"),
            ",".join(health.get("degraded") or []) or "-",
        ))

        store = client.call("POST", "/stores/create", {
            "path": str(store_dir),
            "name": "检索评测（示例数据）",
            "collections": ["eval"],
        })
        store_id = store["store_id"]
        collections = store.get("collections") or []
        if not collections:
            raise Failure("stores/create 没有返回 collection")
        collection_id = collections[0].get("collection_id") or collections[0].get("id")

        docs = []
        for path in files:
            uploaded = client.call(
                "POST",
                "/collections/%s/upload?store=%s" % (collection_id, store_id),
                body=path.read_bytes(),
                headers={"x-kb-filename": path.name, "content-type": "text/markdown"},
            )
            if not uploaded:
                raise Failure("上传 %s 没有返回结果" % path.name)
            if uploaded.get("job_id"):
                wait_job(client, uploaded["job_id"])
            docs.append(uploaded)

        listing = client.call("GET", "/collections/%s/docs?store=%s" % (collection_id, store_id))
        listed_docs = (listing or {}).get("docs") or []
        if len(listed_docs) != len(files):
            raise Failure("文档数不符：期望 %d，实际 %d" % (len(files), len(listed_docs)))
        expected_slugs = {path.stem for path in files}
        actual_slugs = {doc.get("slug") for doc in listed_docs}
        if actual_slugs != expected_slugs:
            raise Failure("slug 不符：期望 %s，实际 %s" % (sorted(expected_slugs), sorted(actual_slugs)))
        pages_total = sum(int(doc.get("pages") or 0) for doc in listed_docs)

        collections_info = client.call("GET", "/stores/%s/collections" % store_id)
        colinfo = next(
            (item for item in (collections_info or {}).get("collections", [])
             if item.get("collection_id") == collection_id),
            {},
        )
        vectors = colinfo.get("vectors") or {}
        print("索引：index_status=%s  chunks=%s  vectors=%s(count=%s)  needs_embedding=%s" % (
            colinfo.get("index_status"),
            colinfo.get("chunks"),
            vectors.get("status"),
            vectors.get("count"),
            colinfo.get("needs_embedding"),
        ))
        print("语料：%d 篇 / %d 页（每篇 %d 页的 md，页标记 〔p.N〕）" % (
            len(listed_docs), pages_total, EXPECTED_PAGES_PER_DOC,
        ))

        print("\n| slug | 标题 | 页 | 字符 | 状态 |")
        print("|---|---|---:|---:|---|")
        for doc in sorted(listed_docs, key=lambda item: item.get("slug") or ""):
            print("| %s | %s | %s | %s | %s |" % (
                doc.get("slug"), doc.get("title"), doc.get("pages"),
                doc.get("chars"), doc.get("status"),
            ))

        # 预热一次，避免第一次查询把建索引/连接开销算进延迟。
        try:
            run_search(client, store_id, collection_id, "warmup", "keyword")
        except Failure:
            pass

        runs: list[dict] = []
        for row in targeted:
            for mode in ("keyword", "hybrid"):
                run = {
                    "query": row["query"],
                    "mode": mode,
                    "note": row.get("note") or "",
                    "targets": row["target"],
                    "ok": False,
                    "recall": 0.0,
                    "rr": 0.0,
                    "first_rank": None,
                    "wall_ms": None,
                    "daemon_ms": None,
                    "degraded": [],
                    "results": [],
                    "error": None,
                }
                try:
                    response = run_search(client, store_id, collection_id, row["query"], mode)
                    hits, rr, first_rank = match_targets(row["target"], response["results"], K)
                    run.update({
                        "ok": True,
                        "recall": hits / len(row["target"]),
                        "rr": rr,
                        "first_rank": first_rank,
                        "wall_ms": response["wall_ms"],
                        "daemon_ms": response["elapsed_ms"],
                        "degraded": response["degraded"],
                        "results": [
                            {
                                "slug": item.get("slug"),
                                "page": item.get("page"),
                                "heading": item.get("heading"),
                                "score": item.get("score"),
                            }
                            for item in response["results"][:K]
                        ],
                    })
                except Exception as exc:  # 单条失败不中断整轮，记为未命中
                    run["error"] = str(exc)
                runs.append(run)

        keyword_runs = [run for run in runs if run["mode"] == "keyword"]
        hybrid_runs = [run for run in runs if run["mode"] == "hybrid"]
        keyword_summary = summarize(keyword_runs)
        hybrid_summary = summarize(hybrid_runs)

        no_match_runs: list[dict] = []
        for row in no_match:
            run = {
                "query": row["query"],
                "mode": row["mode"],
                "note": row.get("note") or "",
                "ok": False,
                "result_count": 0,
                "degraded": [],
                "wall_ms": None,
                "error": None,
            }
            try:
                response = run_search(client, store_id, collection_id, row["query"], row["mode"])
                run.update({
                    "ok": True,
                    "result_count": len(response["results"]),
                    "degraded": response["degraded"],
                    "wall_ms": response["wall_ms"],
                })
            except Exception as exc:
                run["error"] = str(exc)
            no_match_runs.append(run)

        print("\n## 指标（有靶查询 %d 条 × 2 种模式，k=%d）" % (len(targeted), K))
        print("| 模式 | 查询数 | recall@8 | MRR@8 | p50 wall (ms) | p95 wall (ms) | p50 daemon (ms) | p95 daemon (ms) |")
        print("|---|---:|---:|---:|---:|---:|---:|---:|")
        for mode, summary in (("keyword", keyword_summary), ("hybrid", hybrid_summary)):
            print("| %s | %d | %s | %s | %s | %s | %s | %s |" % (
                mode, summary["n"], fmt_score(summary["recall@8"]), fmt_score(summary["mrr@8"]),
                fmt_ms(summary["p50_wall_ms"]), fmt_ms(summary["p95_wall_ms"]),
                fmt_ms(summary["p50_daemon_ms"]), fmt_ms(summary["p95_daemon_ms"]),
            ))

        degraded_keyword = Counter()
        degraded_hybrid = Counter()
        for run in runs:
            counter = degraded_keyword if run["mode"] == "keyword" else degraded_hybrid
            for item in run["degraded"]:
                if item != "no_match":
                    counter[item] += 1
        def degrade_text(counter):
            if not counter:
                return "-"
            return ", ".join("%s×%d" % (key, value) for key, value in sorted(counter.items()))
        print("降级标记：keyword=%s  hybrid=%s" % (degrade_text(degraded_keyword), degrade_text(degraded_hybrid)))

        misses = [run for run in runs if run["recall"] < 1.0 - 1e-9]
        print("\n## 未满分查询（%d 条运行）" % len(misses))
        if not misses:
            print("无：40 条有靶查询在两种模式下都命中全部目标。")
        else:
            print("| query | mode | recall | 期望 | 首个命中 | top-%d（slug:page） |" % K)
            print("|---|---|---:|---|---:|---|")
            for run in misses:
                expected = ", ".join(
                    "%s:%s" % (target["slug"], target.get("page")) for target in run["targets"]
                )
                top = ", ".join(
                    "%s:%s" % (item.get("slug"), item.get("page")) for item in run["results"][:5]
                ) or ("请求失败：" + (run["error"] or ""))
                print("| %s | %s | %s | %s | %s | %s |" % (
                    run["query"], run["mode"], fmt_score(run["recall"]),
                    expected, run["first_rank"] or "-", top,
                ))

        print("\n## no-match 查询（%d 条）" % len(no_match_runs))
        print("| query | mode | 结果数 | degraded | 判定 |")
        print("|---|---|---:|---|---|")
        for run in no_match_runs:
            if run["ok"]:
                good = run["result_count"] == 0 and "no_match" in run["degraded"]
                verdict = "PASS" if good else "FAIL"
            else:
                verdict = "FAIL（请求失败）"
            print("| %s | %s | %s | %s | %s |" % (
                run["query"], run["mode"], run["result_count"],
                ",".join(run["degraded"]) or "-", verdict,
            ))

        no_match_ok = (
            len(no_match_runs) == 5
            and all(run["ok"] and run["result_count"] == 0 and "no_match" in run["degraded"]
                    for run in no_match_runs)
        )
        docs_ok = len(listed_docs) == EXPECTED_DOCS and pages_total == EXPECTED_DOCS * EXPECTED_PAGES_PER_DOC
        keyword_latency_ok = keyword_summary["p95_wall_ms"] <= P95_MAX_MS

        checks = [
            (
                "recall@8 (keyword) ≥ %.2f" % RECALL_MIN,
                keyword_summary["recall@8"] >= RECALL_MIN - 1e-9,
                "%.3f" % keyword_summary["recall@8"],
            ),
            (
                "no-match 5/5 空结果且 degraded 含 no_match",
                no_match_ok,
                "%d/%d 条为空且带 no_match" % (
                    sum(1 for run in no_match_runs if run["ok"] and run["result_count"] == 0
                        and "no_match" in run["degraded"]),
                    len(no_match_runs),
                ),
            ),
            (
                "p95 (keyword, wall) ≤ %.0f ms" % P95_MAX_MS,
                keyword_latency_ok,
                "%.1f ms" % keyword_summary["p95_wall_ms"],
            ),
        ]
        extra_checks = [
            (
                "语料完整（%d 篇 × %d 页，示例数据）" % (EXPECTED_DOCS, EXPECTED_PAGES_PER_DOC),
                docs_ok,
                "%d 篇 / %d 页" % (len(listed_docs), pages_total),
            ),
        ]

        print("\n## 判定")
        all_pass = True
        for name, ok, detail in checks + extra_checks:
            if not ok:
                all_pass = False
            print("%s  %s（%s）" % ("PASS" if ok else "FAIL", name, detail))

        summary = {
            "golden_set": "tests/golden/queries.jsonl",
            "corpus": "tests/golden/corpus（自造示例数据，非真实出版物）",
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "daemon_version": health.get("version"),
            "python": sys.version.split()[0],
            "config": {
                "k": K,
                "recall_min": RECALL_MIN,
                "p95_max_ms": P95_MAX_MS,
                "has_key": has_key,
                "no_key_flag": args.no_key,
                "mode": "hybrid" if has_key else "keyword-degraded",
            },
            "index": {
                "index_status": colinfo.get("index_status"),
                "chunks": colinfo.get("chunks"),
                "vectors": vectors,
                "needs_embedding": colinfo.get("needs_embedding"),
            },
            "docs": [
                {
                    "slug": doc.get("slug"),
                    "title": doc.get("title"),
                    "pages": doc.get("pages"),
                    "chars": doc.get("chars"),
                    "status": doc.get("status"),
                }
                for doc in listed_docs
            ],
            "metrics": {"keyword": keyword_summary, "hybrid": hybrid_summary},
            "no_match": {
                "passed": no_match_ok,
                "runs": no_match_runs,
            },
            "checks": [
                {"name": name, "pass": ok, "detail": detail}
                for name, ok, detail in checks + extra_checks
            ],
            "misses": misses,
            "runs": runs,
        }
        print("\n## JSON")
        text = json.dumps(summary, ensure_ascii=False, indent=2)
        print(text)
        if args.json_out:
            out = Path(args.json_out)
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(text + "\n", encoding="utf-8")
            print("\nJSON 已写入：%s" % out)

        code = 0 if all_pass else 1
    except Failure as exc:
        print("FAIL  %s" % exc)
        print("--- daemon 日志尾部 ---")
        print(log_tail(log_path))
        code = 2
    except Exception as exc:  # 未预期错误也给日志，避免只有 traceback
        print("FAIL  未预期错误：%r" % (exc,))
        print("--- daemon 日志尾部 ---")
        print(log_tail(log_path))
        code = 2
    finally:
        try:
            proc.terminate()
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
        except Exception:
            pass
        log_file.close()
        if args.keep:
            print("\n--keep：临时目录保留在 %s" % tmp)
        else:
            shutil.rmtree(tmp, ignore_errors=True)

    if code == 0:
        print("\n结果：PASS（全部判定通过）")
    elif code == 1:
        print("\n结果：FAIL（见上方 FAIL 行）")
    else:
        print("\n结果：ERROR（环境/契约问题，见上方诊断）")
    return code


if __name__ == "__main__":
    sys.exit(main())
