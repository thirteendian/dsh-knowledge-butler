#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""知识管家 MCP stdio 桥自检。

不依赖真实 butlerd：本脚本内置一个最小可写假 daemon（只实现桥用到的端点），
再用子进程按 DSH 的方式通过 stdin/stdout 驱动 server/mcp_server.py，验证：

1. initialize / ping / notifications / 未知方法等 JSON-RPC 行为；
2. tools/list 的 15 个工具与 inputSchema；
3. 15 个工具的成功路径（含读、写、检索、进度）；
4. 业务错误的 isError 路径（no_match / invalid_collection）；
5. daemon 不可用时的 daemon_unavailable 且进程不崩；
6. SILICONFLOW_API_KEY 通过 x-kb-key 头转发、为空时不带该头；
7. 协议协商回退、batch/id/jsonrpc 校验与通知语义；
8. kb_progress_update 的增量 add/remove、去重与字段校验；
9. `mcp_server.py --selftest` 自身 8 项检查全过（强制 stub，无 key），
   并用一个故意查不到的探针证明失败路径确实会返回非 0。

运行：python3 tests/mcp_selftest.py
退出码：0=全部通过，1=有失败。
"""

import contextlib
import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import unittest.mock
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "server" / "mcp_server.py"
TOKEN = "mcp-selftest-token"


def _now():
    return "2026-01-02T03:04:05+08:00"


class FakeDaemon:
    """最小可写假 daemon：内存状态 + 桥实际用到的 HTTP 端点。"""

    def __init__(self, runtime_dir: Path):
        self.runtime_dir = runtime_dir
        self.port = None
        self.httpd = None
        self.thread = None
        self.last_headers = {}
        self.lock = threading.Lock()
        self.store = {
            "store_id": "st_test",
            "name": "test",
            "path": str(runtime_dir / "store"),
            "exists": True,
            "is_default": True,
            "collections_count": 1,
        }
        self.collection = {
            "collection_id": "test",
            "name": "test",
            "description": "MCP 桥自检用临时 collection",
            "docs": 1,
            "notes": 1,
            "lines": 1,
            "index_status": "ok",
            "last_indexed_at": _now(),
            "embedding": {"model": "stub", "dim": 0},
        }
        self.doc = {
            "doc_id": "doc1",
            "slug": "C011",
            "title": "和声学导论",
            "format": "md",
            "pages": 2,
            "status": "indexed",
        }
        self.doc_body = "〔p.1〕第一页：cadence 的基本概念\n\n〔p.2〕第二页：终止式的分类"
        self.notes = {
            "note1": {
                "note_id": "note1",
                "slug": "note-one",
                "title": "旧笔记",
                "type": "concept",
                "line": "line1",
                "tags": ["test"],
                "body": "原始笔记正文",
                "rev": 1,
                "created_at": _now(),
            }
        }
        self.lines = {
            "line1": {
                "line_id": "line1",
                "title": "Partimento 学习",
                "status": "active",
                "goal": "掌握 partimento",
                "current": {},
                "rev": 1,
                "mastered": [],
                "open_questions": [],
                "next_actions": [],
                "review_queue": [],
                "milestones": [],
                "sessions": [],
            }
        }
        self._next = 2

    # -- 生命周期 ---------------------------------------------------------
    def start(self):
        daemon = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args):
                return

            def _send(self, status, payload):
                body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
                self.send_response(status)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                try:
                    self.wfile.write(body)
                except OSError:
                    pass

            def _ok(self, data):
                self._send(200, {"ok": True, "data": data})

            def _err(self, status, code, message):
                self._send(
                    status,
                    {"ok": False, "error": {"code": code, "message": message}},
                )

            def _auth(self):
                daemon.last_headers = {k: v for k, v in self.headers.items()}
                if self.headers.get("Authorization") != "Bearer " + TOKEN:
                    self._err(403, "bad_request", "unauthorized")
                    return False
                return True

            def _body(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b"{}"
                try:
                    return json.loads(raw.decode("utf-8") or "{}")
                except ValueError:
                    return {}

            def do_GET(self):
                if not self._auth():
                    return
                parsed = urlparse(self.path)
                path = parsed.path
                query = parse_qs(parsed.query)
                with daemon.lock:
                    if path == "/health":
                        self._ok(
                            {
                                "version": "fake-1",
                                "pid": os.getpid(),
                                "uptime_s": 1,
                                "runtime_dir": str(daemon.runtime_dir),
                                "default_store": "st_test",
                                "has_key": False,
                                "daemon_state": "degraded",
                                "degraded": ["no-embedding"],
                                "stores": [daemon.store],
                            }
                        )
                    elif path == "/stores":
                        self._ok({"stores": [daemon.store]})
                    elif path == "/stores/st_test/collections":
                        self._ok(
                            {"collections": [daemon.collection]}
                        )
                    elif path == "/collections/test/docs":
                        self._ok({"docs": [daemon.doc], "total": 1})
                    elif path == "/collections/test/lines":
                        self._ok(
                            {
                                "lines": [
                                    {
                                        "line_id": item["line_id"],
                                        "title": item["title"],
                                        "status": item["status"],
                                    }
                                    for item in daemon.lines.values()
                                ],
                                "total": len(daemon.lines),
                            }
                        )
                    elif path in ("/notes", "/collections/test/notes"):
                        wanted = (query.get("q") or [""])[0].lower()
                        note_type = (query.get("type") or [""])[0]
                        rows = []
                        for note in daemon.notes.values():
                            if wanted and wanted not in (
                                note["title"] + note["body"]
                            ).lower():
                                continue
                            if note_type and note["type"] != note_type:
                                continue
                            rows.append(
                                {
                                    "note_id": note["note_id"],
                                    "slug": note["slug"],
                                    "title": note["title"],
                                    "type": note["type"],
                                    "line": note["line"],
                                    "tags": note["tags"],
                                    "created_at": note["created_at"],
                                    "rev": note["rev"],
                                }
                            )
                        self._ok(
                            {
                                "notes": rows,
                                "total": len(rows),
                                "index": {"index": "notes", "index_status": "ok", "notes": len(rows)},
                            }
                        )
                    elif path == "/collections/test/outline":
                        self._ok(
                            {
                                "doc_id": "doc1",
                                "slug": "C011",
                                "title": "和声学导论",
                                "outline": [
                                    {"page": 1, "heading": "第一页"},
                                    {"page": 2, "heading": "第二页"},
                                ],
                            }
                        )
                    elif path == "/collections/test/search":
                        q = (query.get("q") or [""])[0]
                        if "cadence" in q.lower():
                            self._ok(
                                {
                                    "query": q,
                                    "store": "test",
                                    "collection": "test",
                                    "degraded": ["no-embedding"],
                                    "elapsed_ms": 2,
                                    "results": [
                                        {
                                            "kind": "source",
                                            "doc_id": "doc1",
                                            "slug": "C011",
                                            "title": "和声学导论",
                                            "page": 1,
                                            "heading": "第一页",
                                            "score": 0.93,
                                            "snippet": "cadence 的基本概念",
                                            "citation": "[[C011#p1]]",
                                            "truncated": False,
                                        }
                                    ],
                                }
                            )
                        else:
                            self._ok(
                                {
                                    "query": q,
                                    "store": "test",
                                    "collection": "test",
                                    "degraded": ["no_match"],
                                    "elapsed_ms": 1,
                                    "results": [],
                                }
                            )
                    elif path == "/docs/doc1":
                        page_raw = (query.get("page") or [None])[0]
                        page = int(page_raw) if page_raw not in (None, "") else None
                        page_bodies = {
                            1: "第一页：cadence 的基本概念",
                            2: "第二页：终止式的分类",
                        }
                        available = page is None or page in page_bodies
                        if page is None:
                            body = daemon.doc_body
                        else:
                            body = page_bodies.get(page, "")
                        self._ok(
                            {
                                "doc_id": "doc1",
                                "slug": "C011",
                                "title": "和声学导论",
                                "format": "md",
                                "page": page,
                                "page_available": available,
                                "body": body,
                                "truncated": False,
                            }
                        )
                    elif path == "/chunks/1":
                        self._ok(
                            {
                                "chunk_id": 1,
                                "doc_id": "doc1",
                                "slug": "C011",
                                "text": "chunk text",
                                "citation": "[[C011#p1]]",
                            }
                        )
                    elif path == "/notes/note1":
                        self._ok(dict(daemon.notes["note1"]))
                    elif path == "/lines/line1":
                        self._ok(dict(daemon.lines["line1"]))
                    else:
                        self._err(404, "not_found", "fake: not found " + path)

            def do_POST(self):
                if not self._auth():
                    return
                path = urlparse(self.path).path
                body = self._body()
                with daemon.lock:
                    if path in ("/notes", "/collections/test/notes"):
                        note_id = "note%d" % daemon._next
                        daemon._next += 1
                        note = {
                            "note_id": note_id,
                            "slug": "note-%d" % daemon._next,
                            "title": body.get("title") or "",
                            "type": body.get("type") or "concept",
                            "line": body.get("line"),
                            "tags": body.get("tags") or [],
                            "body": body.get("body") or "",
                            "rev": 1,
                            "created_at": _now(),
                        }
                        daemon.notes[note_id] = note
                        self._ok(
                            {
                                "note_id": note_id,
                                "slug": note["slug"],
                                "title": note["title"],
                                "rev": 1,
                            }
                        )
                    elif path == "/collections/test/lines":
                        line_id = body.get("line_id") or "line2"
                        line = {
                            "line_id": line_id,
                            "title": body.get("title") or "",
                            "status": body.get("status") or "active",
                            "goal": body.get("goal") or "",
                            "current": {},
                            "rev": 1,
                            "mastered": [],
                            "open_questions": [],
                            "next_actions": [],
                            "review_queue": [],
                            "milestones": [],
                            "sessions": [],
                        }
                        daemon.lines[line_id] = line
                        self._ok(dict(line))
                    elif path == "/shutdown":
                        self._ok({"stopping": True})
                        threading.Thread(
                            target=daemon.httpd.shutdown, daemon=True
                        ).start()
                    else:
                        self._err(404, "not_found", "fake: not found " + path)

            def do_PATCH(self):
                if not self._auth():
                    return
                path = urlparse(self.path).path
                body = self._body()
                with daemon.lock:
                    if path == "/notes/note1":
                        note = daemon.notes["note1"]
                        if body.get("base_rev") != note["rev"]:
                            self._err(409, "conflict", "base_rev 不匹配")
                            return
                        note["body"] = body.get("body") or note["body"]
                        note["rev"] += 1
                        self._ok(
                            {
                                "note_id": "note1",
                                "slug": note["slug"],
                                "rev": note["rev"],
                            }
                        )
                    elif path.startswith("/lines/"):
                        line_id = path.rsplit("/", 1)[-1]
                        line = daemon.lines.get(line_id)
                        if line is None:
                            self._err(404, "not_found", "没有该学习线")
                            return
                        if body.get("rev") != line["rev"]:
                            self._err(409, "conflict", "rev 不匹配")
                            return
                        for key, value in (body.get("patch") or {}).items():
                            if isinstance(value, dict) and "set" in value:
                                line[key] = value["set"]
                            elif isinstance(value, list) and isinstance(
                                line.get(key), list
                            ):
                                line[key].extend(value)
                            else:
                                line[key] = value
                        line["rev"] += 1
                        self._ok(dict(line))
                    else:
                        self._err(404, "not_found", "fake: not found " + path)

        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.httpd.daemon_threads = True
        self.port = self.httpd.server_address[1]
        self.thread = threading.Thread(
            target=self.httpd.serve_forever, daemon=True
        )
        self.thread.start()

        self.runtime_dir.mkdir(parents=True, exist_ok=True)
        runtime = {
            "version": 1,
            "pid": os.getpid(),
            "port": self.port,
            "token": TOKEN,
            "started_at": _now(),
            "plugin_root": str(ROOT),
        }
        path = self.runtime_dir / "runtime.json"
        path.write_text(json.dumps(runtime), encoding="utf-8")
        os.chmod(path, 0o600)

    def stop(self):
        if self.httpd is not None:
            self.httpd.shutdown()
            self.httpd.server_close()


def _bridge_env(runtime_dir: Path, key=None):
    env = dict(os.environ)
    env["KB_RUNTIME_DIR"] = str(runtime_dir)
    env["KB_ALLOW_SPAWN"] = "0"
    env["PYTHONUNBUFFERED"] = "1"
    env.pop("SILICONFLOW_API_KEY", None)
    if key is not None:
        env["SILICONFLOW_API_KEY"] = key
    return env


def _run_bridge(runtime_dir: Path, messages, key=None, timeout=40):
    payload = "".join(
        json.dumps(item, ensure_ascii=False) + "\n" for item in messages
    )
    proc = subprocess.run(
        [sys.executable, str(SERVER)],
        input=payload,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=timeout,
        env=_bridge_env(runtime_dir, key=key),
        cwd=str(ROOT),
    )
    responses = {}
    for line in proc.stdout.splitlines():
        if not line.strip():
            continue
        message = json.loads(line)  # stdout 必须每行都是 JSON
        if "id" in message:
            responses[message["id"]] = message
    return proc, responses


def _text(response):
    return json.loads(response["result"]["content"][0]["text"])


def _initialize(version="2025-06-18"):
    return {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": version,
            "capabilities": {},
            "clientInfo": {"name": "mcp-selftest", "version": "1"},
        },
    }


def _call(message_id, name, arguments=None):
    return {
        "jsonrpc": "2.0",
        "id": message_id,
        "method": "tools/call",
        "params": {"name": name, "arguments": arguments or {}},
    }


class ProtocolTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="kb-mcp-test-")
        cls.runtime_dir = Path(cls.tmp.name) / "runtime"
        cls.daemon = FakeDaemon(cls.runtime_dir)
        cls.daemon.start()

    @classmethod
    def tearDownClass(cls):
        cls.daemon.stop()
        cls.tmp.cleanup()

    def test_full_protocol_and_all_tools(self):
        messages = [
            _initialize(),
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "ping"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 4, "method": "no/such/method"},
            _call(5, "kb_list"),
            _call(6, "kb_search", {"query": "cadence", "k": 3}),
            _call(7, "kb_search", {"query": "zzz-no-hit"}),
            _call(8, "kb_get", {"doc_id": "doc1", "page": 2}),
            _call(9, "kb_outline", {"doc_id": "doc1"}),
            _call(10, "kb_note_list", {"collection": "test"}),
            _call(11, "kb_note_sample", {"collection": "test", "n": 1}),
            _call(12, "kb_progress_list", {"collection": "test"}),
            _call(13, "kb_progress_get", {"collection": "test", "line": "line1"}),
            _call(14, "kb_stats"),
            _call(
                15,
                "kb_note_create",
                {
                    "collection": "test",
                    "title": "新笔记",
                    "body": "正文",
                    "type": "concept",
                },
            ),
            _call(
                16,
                "kb_note_append",
                {"note_id": "note1", "body": "追加一段"},
            ),
            _call(
                17,
                "kb_capture",
                {
                    "collection": "test",
                    "query": "什么是 cadence？",
                    "answer": "终止式。",
                    "citations": ["C011#p1"],
                },
            ),
            _call(
                18,
                "kb_session_log",
                {
                    "collection": "test",
                    "line": "line1",
                    "summary": "今天练习了终止式",
                    "next_actions": ["复习第二页"],
                },
            ),
            _call(
                19,
                "kb_progress_update",
                {
                    "collection": "test",
                    "line": "line1",
                    "rev": 2,
                    "patch": {"goal": "新目标", "mastered_add": ["cadence"]},
                },
            ),
            _call(
                20,
                "kb_line_create",
                {
                    "collection": "test",
                    "title": "新学习线",
                    "current": {"phase": "入门"},
                    "milestones": ["完成第一章"],
                },
            ),
            _call(21, "kb_search", {"query": "cadence", "collection": "nope"}),
            _call(22, "kb_get", {"doc_id": "doc1", "page": 99}),
        ]
        proc, responses = _run_bridge(self.runtime_dir, messages)

        # 通知不应有回复；22 个带 id 的请求 = 22 条回复。
        self.assertEqual(len(responses), 22)
        self.assertIn("MCP stdio 桥就绪", proc.stderr)

        init = responses[1]["result"]
        self.assertEqual(init["protocolVersion"], "2025-06-18")  # 原样回显
        self.assertEqual(init["serverInfo"], {"name": "kb", "version": "0.1.0"})
        self.assertEqual(init["capabilities"], {"tools": {"listChanged": False}})
        self.assertEqual(responses[2]["result"], {})

        tools = responses[3]["result"]["tools"]
        self.assertEqual(len(tools), 36)
        for tool in tools:
            self.assertEqual(tool["inputSchema"]["type"], "object")
            self.assertIsInstance(tool["inputSchema"]["properties"], dict)
            self.assertTrue(tool["description"])
        self.assertEqual(responses[4]["error"]["code"], -32601)

        listed = _text(responses[5])
        self.assertEqual(listed["stores"][0]["name"], "test")
        self.assertEqual(len(listed["stores"][0]["collections"]), 1)
        self.assertEqual(
            listed["stores"][0]["collections"][0]["line_items"][0]["line_id"],
            "line1",
        )

        hit = _text(responses[6])
        self.assertEqual(hit["results"][0]["citation"], "[[C011#p1]]")
        self.assertFalse(responses[6]["result"].get("isError"))

        miss = _text(responses[7])
        self.assertTrue(responses[7]["result"]["isError"])
        self.assertEqual(miss["error"]["code"], "no_match")

        doc = _text(responses[8])
        self.assertIn("第二页", doc["text"])
        self.assertNotIn("第一页", doc["text"])
        self.assertEqual(doc["citation"], "[[C011#p2]]")
        self.assertTrue(doc["page_found"])

        self.assertTrue(responses[22]["result"].get("isError"))
        missing = _text(responses[22])
        self.assertEqual(missing["error"]["code"], "page_not_found")
        self.assertFalse(missing["error"]["detail"]["page_found"])
        self.assertNotIn("#p99", json.dumps(missing, ensure_ascii=False))

        self.assertEqual(_text(responses[9])["outline"][0]["page"], 1)
        self.assertEqual(_text(responses[10])["total"], 1)
        sample = _text(responses[11])
        self.assertEqual(sample["notes"][0]["citation"], "[[note-one]]")
        self.assertEqual(_text(responses[12])["total"], 1)
        self.assertEqual(
            _text(responses[13])["recent_sessions"], []
        )
        stats = _text(responses[14])
        self.assertEqual(stats["totals"]["collections"], 1)
        self.assertEqual(stats["totals"]["docs"], 1)

        created = _text(responses[15])
        self.assertTrue(created["note_id"].startswith("note"))
        self.assertEqual(created["citation"][:2], "[[")
        appended = _text(responses[16])
        self.assertEqual(appended["appended_chars"], len("追加一段"))
        self.assertFalse(responses[16]["result"].get("isError"))

        captured = _text(responses[17])
        self.assertEqual(captured["citations"], ["C011#p1"])
        logged = _text(responses[18])
        self.assertTrue(logged["progress_updated"])
        self.assertEqual(logged["note_id"], "note4")

        updated = _text(responses[19])
        self.assertEqual(updated["goal"], "新目标")
        self.assertEqual(updated["mastered"], [{"topic": "cadence"}])
        line = _text(responses[20])
        self.assertEqual(line["line_id"], "line2")
        self.assertEqual(line["rev"], 2)

        bad = _text(responses[21])
        self.assertTrue(responses[21]["result"]["isError"])
        self.assertEqual(bad["error"]["code"], "invalid_collection")

        self.assertEqual(proc.returncode, 0)
        self.assertNotIn("x-kb-key", {k.lower() for k in self.daemon.last_headers})

    def test_api_key_forwarded_as_header(self):
        proc, responses = _run_bridge(
            self.runtime_dir,
            [_initialize(), _call(2, "kb_list")],
            key="sk-selftest-123",
        )
        self.assertEqual(proc.returncode, 0)
        self.assertFalse(responses[2]["result"].get("isError"))
        headers = {k.lower(): v for k, v in self.daemon.last_headers.items()}
        self.assertEqual(headers.get("x-kb-key"), "sk-selftest-123")
        self.assertEqual(headers.get("authorization"), "Bearer " + TOKEN)


class UnavailableTests(unittest.TestCase):
    def test_daemon_unavailable_keeps_process_alive(self):
        with tempfile.TemporaryDirectory(prefix="kb-mcp-empty-") as tmp:
            runtime_dir = Path(tmp) / "runtime"  # 故意没有 runtime.json
            proc, responses = _run_bridge(
                runtime_dir,
                [_initialize(), {"jsonrpc": "2.0", "id": 2, "method": "ping"},
                 _call(3, "kb_list")],
            )
            self.assertEqual(proc.returncode, 0)
            self.assertEqual(responses[1]["result"]["protocolVersion"], "2025-06-18")
            self.assertEqual(responses[2]["result"], {})
            self.assertTrue(responses[3]["result"]["isError"])
            payload = _text(responses[3])
            self.assertEqual(payload["error"]["code"], "daemon_unavailable")
            self.assertIn("daemon", payload["error"]["message"].lower())


class BuiltinSelftestTest(unittest.TestCase):
    def test_builtin_selftest_passes_without_key(self):
        env = dict(os.environ)
        env.pop("SILICONFLOW_API_KEY", None)
        env["KB_SELFTEST_DAEMON"] = "stub"
        proc = subprocess.run(
            [sys.executable, str(SERVER), "--selftest"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=90,
            env=env,
            cwd=str(ROOT),
        )
        self.assertEqual(proc.returncode, 0, proc.stdout + proc.stderr)
        self.assertIn("8/8 PASS", proc.stdout)

    def test_daemon_client_bypasses_system_proxy(self):
        """macOS 的系统代理会把 127.0.0.1 也劫持成 503，本机请求必须绕过它。"""
        spec = importlib.util.spec_from_file_location(
            "kb_mcp_server_proxy", SERVER
        )
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        self.assertFalse(
            any(
                getattr(handler, "proxies", None)
                for handler in module._NO_PROXY.handlers
            ),
            "本机 daemon 的 opener 不应带任何代理",
        )

    def test_builtin_selftest_fails_when_probe_missing(self):
        """故意把探针换成查不到的词，证明失败路径返回非 0 而不是恒过。"""
        spec = importlib.util.spec_from_file_location("kb_mcp_server_selftest", SERVER)
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)

        original = module._selftest_requests

        def broken_requests(collection_name, doc_id):
            return original(collection_name, doc_id).replace(
                module.SELFTEST_PROBE, "zzz-absent-token"
            )

        module._selftest_requests = broken_requests
        env = dict(os.environ)
        env.pop("SILICONFLOW_API_KEY", None)
        env["KB_SELFTEST_DAEMON"] = "stub"
        buffer = io.StringIO()
        try:
            with unittest.mock.patch.dict(os.environ, env, clear=True), \
                    contextlib.redirect_stdout(buffer):
                exit_code = module.run_selftest()
        finally:
            module._selftest_requests = original
        output = buffer.getvalue()
        self.assertEqual(exit_code, 1, output)
        self.assertIn("[FAIL]", output)
        self.assertIn("kb_search 探针命中", output)
        self.assertIn("7/8 PASS", output)


class ProtocolEdgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(prefix="kb-mcp-proto-")
        cls.runtime_dir = Path(cls.tmp.name) / "runtime"
        cls.daemon = FakeDaemon(cls.runtime_dir)
        cls.daemon.start()

    @classmethod
    def tearDownClass(cls):
        cls.daemon.stop()
        cls.tmp.cleanup()

    def test_unsupported_protocol_version_falls_back_with_marker(self):
        proc, responses = _run_bridge(
            self.runtime_dir,
            [
                _initialize("2026-07-28"),
                {"jsonrpc": "2.0", "method": "notifications/initialized"},
                {"jsonrpc": "2.0", "id": 2, "method": "ping"},
            ],
        )
        self.assertEqual(proc.returncode, 0)
        # 通知不回复：3 条消息只应有 2 条响应。
        self.assertEqual(len(responses), 2)
        init = responses[1]["result"]
        self.assertEqual(init["protocolVersion"], "2024-11-05")
        info = init["serverInfo"]
        self.assertEqual(info["name"], "kb")
        self.assertEqual(info["version"], "0.1.0")
        self.assertIs(info["protocolFallback"], True)
        self.assertEqual(info["requestedProtocolVersion"], "2026-07-28")
        fallback = init["capabilities"]["experimental"]["protocolFallback"]
        self.assertEqual(fallback["requested"], "2026-07-28")
        self.assertEqual(fallback["negotiated"], "2024-11-05")
        self.assertEqual(responses[2]["result"], {})

    def test_supported_protocol_version_is_echoed(self):
        proc, responses = _run_bridge(
            self.runtime_dir, [_initialize("2025-03-26")]
        )
        self.assertEqual(proc.returncode, 0)
        init = responses[1]["result"]
        self.assertEqual(init["protocolVersion"], "2025-03-26")
        self.assertNotIn("protocolFallback", init["serverInfo"])

    def test_bad_jsonrpc_is_rejected(self):
        proc, responses = _run_bridge(
            self.runtime_dir,
            [{"jsonrpc": "1.0", "id": 1, "method": "ping"}],
        )
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(responses[1]["error"]["code"], -32600)
        self.assertIn("jsonrpc", responses[1]["error"]["message"])

    def test_id_must_be_scalar_or_null(self):
        proc, responses = _run_bridge(
            self.runtime_dir,
            [{"jsonrpc": "2.0", "id": {"nested": 1}, "method": "ping"}],
        )
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(responses[None]["error"]["code"], -32600)
        self.assertIn("id", responses[None]["error"]["message"])

    def test_batch_array_is_rejected(self):
        batch = [
            {"jsonrpc": "2.0", "id": 1, "method": "ping"},
            {"jsonrpc": "2.0", "id": 2, "method": "ping"},
        ]
        proc, responses = _run_bridge(self.runtime_dir, [batch])
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(len(responses), 1)
        error = responses[None]["error"]
        self.assertEqual(error["code"], -32600)
        self.assertIn("batch", error["message"])

    def test_unknown_method_notification_is_silent(self):
        proc, responses = _run_bridge(
            self.runtime_dir,
            [
                {"jsonrpc": "2.0", "method": "no/such/notification"},
                {"jsonrpc": "2.0", "id": 2, "method": "no/such/method"},
            ],
        )
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(len(responses), 1)
        self.assertEqual(responses[2]["error"]["code"], -32601)
        self.assertEqual(
            len([line for line in proc.stdout.splitlines() if line.strip()]), 1
        )

    def test_kb_get_whole_document_has_document_citation(self):
        proc, responses = _run_bridge(
            self.runtime_dir,
            [_initialize(), _call(2, "kb_get", {"doc_id": "doc1"})],
        )
        self.assertEqual(proc.returncode, 0)
        doc = _text(responses[2])
        self.assertFalse(responses[2]["result"].get("isError"))
        self.assertIn("第一页", doc["text"])
        self.assertIn("第二页", doc["text"])
        self.assertEqual(doc["citation"], "[[C011]]")


class ProgressUpdateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kb-mcp-progress-")
        self.runtime_dir = Path(self.tmp.name) / "runtime"
        self.daemon = FakeDaemon(self.runtime_dir)
        self.daemon.start()

    def tearDown(self):
        self.daemon.stop()
        self.tmp.cleanup()

    def _update(self, rev, patch):
        proc, responses = _run_bridge(
            self.runtime_dir,
            [
                _initialize(),
                _call(
                    2,
                    "kb_progress_update",
                    {
                        "collection": "test",
                        "line": "line1",
                        "rev": rev,
                        "patch": patch,
                    },
                ),
            ],
        )
        self.assertEqual(proc.returncode, 0)
        return responses[2]

    def test_add_is_incremental_and_deduplicated(self):
        response = self._update(
            1,
            {
                "mastered_add": [
                    "cadence",
                    "cadence",
                    {"topic": "cadence", "note_id": "note-c"},
                    {"topic": "partimento", "note_id": "note-p"},
                ]
            },
        )
        self.assertFalse(response["result"].get("isError"))
        line = _text(response)
        self.assertEqual(
            line["mastered"],
            [
                {"topic": "cadence", "note_id": "note-c"},
                {"topic": "partimento", "note_id": "note-p"},
            ],
        )
        self.assertEqual(line["rev"], 2)

        response = self._update(
            2, {"mastered_add": [{"topic": "partimento", "date": "2026-02-01"}]}
        )
        line = _text(response)
        self.assertEqual(len(line["mastered"]), 2)
        by_topic = {item["topic"]: item for item in line["mastered"]}
        self.assertEqual(by_topic["partimento"]["date"], "2026-02-01")
        self.assertNotIn("cadence", [item["topic"] for item in line["mastered"][2:]])

    def test_remove_matches_topic_or_note_id(self):
        response = self._update(
            1,
            {
                "mastered_add": [{"topic": "a"}, {"topic": "b", "note_id": "n-b"}],
                "open_add": [{"question": "q1"}, {"question": "q2", "note_id": "n-q2"}],
            },
        )
        self.assertFalse(response["result"].get("isError"))
        response = self._update(
            2, {"mastered_remove": ["b"], "open_remove": ["n-q2"]}
        )
        line = _text(response)
        self.assertEqual(line["mastered"], [{"topic": "a"}])
        self.assertEqual(line["open_questions"], [{"question": "q1"}])

    def test_next_actions_replaced_and_strings_normalized(self):
        response = self._update(
            1,
            {
                "next_actions": [
                    "先读第一章",
                    {"action": "做练习", "due": "2026-02-01"},
                ]
            },
        )
        line = _text(response)
        self.assertEqual(
            line["next_actions"],
            [{"action": "先读第一章"}, {"action": "做练习", "due": "2026-02-01"}],
        )
        response = self._update(
            2, {"next_actions": [{"action": "复习", "due": "2026-03-01"}]}
        )
        self.assertEqual(
            _text(response)["next_actions"],
            [{"action": "复习", "due": "2026-03-01"}],
        )

    def test_invalid_patch_is_rejected_without_writing(self):
        bad_patches = [
            {"mastered_add": "topic"},
            {"mastered_add": {"topic": "x"}},
            {"mastered_add": [{"foo": "bar"}]},
            {"mastered_add": [{"topic": ""}]},
            {"mastered_add": [{"topic": "ok"}, 3]},
            {"mastered_remove": [{"topic": "a"}]},
            {"open_add": [{"topic": "wrong-key"}]},
            {"next_actions": [{"due": "2026-01-01"}]},
            {"next_actions": [{"action": "x", "extra": 1}]},
            {"current": "page 3"},
            {"current": {"page": 0}},
            {"master_add": ["typo"]},
        ]
        for patch in bad_patches:
            with self.subTest(patch=patch):
                response = self._update(1, patch)
                self.assertTrue(response["result"].get("isError"))
                payload = _text(response)
                self.assertEqual(payload["error"]["code"], "bad_request")

        proc, responses = _run_bridge(
            self.runtime_dir,
            [
                _initialize(),
                _call(2, "kb_progress_get", {"collection": "test", "line": "line1"}),
            ],
        )
        self.assertEqual(proc.returncode, 0)
        line = _text(responses[2])
        self.assertEqual(line["rev"], 1)
        self.assertEqual(line["mastered"], [])
        self.assertEqual(line["open_questions"], [])
        self.assertEqual(line["next_actions"], [])

    def test_rev_conflict_keeps_cas_semantics(self):
        response = self._update(9, {"goal": "冲突目标"})
        self.assertTrue(response["result"].get("isError"))
        payload = _text(response)
        self.assertEqual(payload["error"]["code"], "conflict")


if __name__ == "__main__":
    unittest.main(verbosity=2)
