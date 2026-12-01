#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Task-5 八场景端到端验收（隔离临时 store / runtime，不碰真实库、不测 OCR）。

每个场景使用独立临时目录里的真实 ``Service`` + ``KBServer``（真实 HTTP），
需要时再拉起真实的 ``server/mcp_server.py`` 子进程。所有学习数据都写进
临时 store 的 learning.sqlite，笔记草稿与笔记索引也只写临时 runtime。

场景：
  1. 巴洛克即兴 + 三个子领域 + 共享 practical pattern；
  2. 工作区 A 的会话绑定到学习线；
  3. 共享 practical pattern 的检索、引用与 PDF 页码（真实 PDF 上传）；
  4. 一次训练按 policy 更新三域；同 event_id 幂等；失败不落库；
  5. MCP 笔记草稿不进正式库/索引；确认提交只落库一次；
  6. 工作区 B 新会话恢复 current / 三域进度 / next（工作区隔离）；
  7. 图谱证据与 PDF 页码映射；显式跳页后翻页正确；
  8. rerank 关闭零调用；越界 doc_id 被拒；失效笔记不被召回。

边界（不是本脚本的职责，故不声称已覆盖）：
  - 真实 DSH 浏览器里的视觉与鼠标点击，由 lead 在真实宿主上另行验收；
  - OCR 链路（tests/ocr_*）与本脚本无关；
  - 正式库/真实 profile 不在本脚本任何路径内。

运行：server/.venv/bin/python tests/test_learning_e2e.py
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "server"))

from kb.httpd import Handler, KBServer  # noqa: E402
from kb.service import Service  # noqa: E402

TOKEN = "test-learning-e2e-token"
DOMAINS = {
    "dom_partimento": "Partimento",
    "dom_counterpoint": "对位",
    "dom_solfeggio": "Solfège",
}
CONCRETE = {
    "dom_partimento": "con_partimento",
    "dom_counterpoint": "con_counterpoint",
    "dom_solfeggio": "con_solfeggio",
}
POLICIES = {
    "dom_partimento": "pol_partimento",
    "dom_counterpoint": "pol_counterpoint",
    "dom_solfeggio": "pol_solfeggio",
}
WEIGHT = 0.8


def _test_pdf(pages: int = 3) -> bytes:
    """现造带文字层的 PDF；每页都有可检索的 cadence 文本与页脚页号。"""
    try:
        import fitz  # PyMuPDF
    except ImportError as exc:  # pragma: no cover - venv 缺依赖时明确失败
        raise AssertionError(
            "本测试需要 PyMuPDF（server/.venv/bin/python 内已安装）：%s" % exc
        )
    doc = fitz.open()
    for number in range(1, pages + 1):
        page = doc.new_page()
        page.insert_text(
            (72, 96),
            "Chapter %d cadence practical pattern" % number,
            fontsize=18,
        )
        page.insert_text(
            (72, 130),
            "The seventh is prepared on the bass and resolved downward in partimento.",
            fontsize=11,
        )
        page.insert_text((72, 760), "%d" % number, fontsize=10)
    data = doc.tobytes()
    doc.close()
    return data


class FakeRerankProvider:
    """只记录调用的假 provider；证明 rerank 开关真能阻止请求。"""

    def __init__(self) -> None:
        self.has_key = True
        self.rerank_calls: list[dict] = []
        self.embed_calls: list[int] = []

    def embed(self, texts, model=None, base_url=None):
        texts = list(texts)
        self.embed_calls.append(len(texts))
        vectors = []
        for text in texts:
            digest = hashlib.sha256(text.encode("utf-8")).digest()
            values = [byte / 255.0 + 0.001 for byte in digest[:8]]
            norm = math.sqrt(sum(value * value for value in values)) or 1.0
            vectors.append([value / norm for value in values])
        return vectors

    def rerank(self, query, documents, model=None, top_n=None, base_url=None):
        documents = list(documents)
        self.rerank_calls.append(
            {
                "query": query,
                "count": len(documents),
                "model": model,
                "top_n": top_n,
                "base_url": base_url,
            }
        )
        limit = min(top_n or len(documents), len(documents))
        return [(index, 1.0 - index * 0.01) for index in range(limit)]


class LearningE2ETest(unittest.TestCase):
    """真实 Service + HTTP + MCP 子进程，按八个验收场景分组。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kb-learning-e2e-")
        self.runtime_dir = os.path.join(self.tmp.name, "runtime")
        self.store_path = os.path.join(self.tmp.name, "store")
        os.makedirs(self.runtime_dir, mode=0o700)
        self.service = Service(self.runtime_dir)
        # 隔离环境默认不联网：清掉 key 只走关键词检索；场景 8 再注入假 provider。
        self.service.provider.clear_key()
        self.store = self.service.create_store(self.store_path, name="learning-e2e")
        self.store_id = self.store["store_id"]
        self.server = KBServer(("127.0.0.1", 0), Handler, self.service, TOKEN)
        self.thread = threading.Thread(
            target=self.server.serve_forever, name="kb-learning-e2e", daemon=True
        )
        self.thread.start()
        with open(
            os.path.join(self.runtime_dir, "runtime.json"), "w", encoding="utf-8"
        ) as handle:
            json.dump({"port": self.server.port, "token": TOKEN}, handle)
        created = self._ok(
            "POST", "/collections", {"store": self.store_id, "name": "baroque"}
        )
        self.col_id = created["collection_id"]

    def tearDown(self):
        self.server.request_shutdown()
        self.thread.join(timeout=5)
        self.server.server_close()
        self.service.close()
        self.tmp.cleanup()

    # ---- HTTP helpers -------------------------------------------------

    def _http(self, method, path, body=None, query=None, headers=None, raw=False):
        url = "http://127.0.0.1:%d%s" % (self.server.port, path)
        if query:
            url += "?" + urllib.parse.urlencode(query)
        send_headers = {"Accept": "application/json"}
        data = None
        if body is not None:
            if raw:
                data = bytes(body)
            else:
                data = json.dumps(body, ensure_ascii=False).encode("utf-8")
                send_headers["Content-Type"] = "application/json"
        if headers:
            send_headers.update(headers)
        send_headers["Authorization"] = "Bearer %s" % TOKEN
        request = urllib.request.Request(
            url, data=data, method=method, headers=send_headers
        )
        try:
            response = urllib.request.urlopen(request, timeout=20)
            status = response.status
            response_headers = {key.lower(): value for key, value in response.headers.items()}
            payload = response.read()
        except urllib.error.HTTPError as exc:
            status = exc.code
            response_headers = {key.lower(): value for key, value in exc.headers.items()}
            payload = exc.read()
        return status, response_headers, payload

    def _json(self, method, path, body=None, query=None):
        status, _headers, payload = self._http(
            method, path, body=body, query=query
        )
        return status, json.loads(payload.decode("utf-8"))

    def _ok(self, method, path, body=None, query=None):
        status, envelope = self._json(method, path, body=body, query=query)
        self.assertEqual(status, 200, envelope)
        self.assertTrue(envelope.get("ok"), envelope)
        return envelope["data"]

    def _error(self, expected_status, expected_code, method, path, body=None, query=None):
        status, envelope = self._json(method, path, body=body, query=query)
        self.assertEqual(status, expected_status, envelope)
        self.assertFalse(envelope.get("ok"), envelope)
        self.assertEqual(envelope["error"]["code"], expected_code, envelope)
        return envelope["error"]

    def _store_q(self, **extra):
        query = {"store": self.store_id}
        query.update(extra)
        return query

    # ---- shared fixtures ---------------------------------------------

    def _seed_graph(self, concept_metadata=None, with_policies=False):
        self._ok(
            "POST",
            "/learning/domains",
            {"title": "巴洛克即兴", "domain_id": "dom_baroque", "slug": "baroque"},
        )
        for domain_id, title in DOMAINS.items():
            self._ok(
                "POST",
                "/learning/domains",
                {
                    "title": title,
                    "domain_id": domain_id,
                    "parent_id": "dom_baroque",
                },
            )
        shared = self._ok(
            "POST",
            "/learning/concepts",
            {
                "title": "终止式 practical pattern",
                "concept_id": "con_pattern",
                "kind": "pattern",
                "domain_ids": list(DOMAINS),
                "metadata": concept_metadata,
            },
        )
        self.assertEqual(len(shared["domains"]), 3)
        for domain_id, concept_id in CONCRETE.items():
            self._ok(
                "POST",
                "/learning/concepts",
                {
                    "title": "具体 %s" % DOMAINS[domain_id],
                    "concept_id": concept_id,
                    "domain_ids": [domain_id],
                },
            )
            self._ok(
                "POST",
                "/learning/edges",
                {
                    "source_concept_id": "con_pattern",
                    "target_concept_id": concept_id,
                    "relation": "trains_with",
                    "edge_id": "edge_%s" % concept_id,
                },
            )
        if with_policies:
            for domain_id, policy_id in POLICIES.items():
                self._ok(
                    "POST",
                    "/learning/policies",
                    {
                        "name": "pattern->%s" % domain_id,
                        "policy_id": policy_id,
                        "target_scope_type": "domain",
                        "relation": "trains_with",
                        "target_domain_id": domain_id,
                        "weight": WEIGHT,
                    },
                )

    def _train_three_domains(self, event_id="evt_three"):
        return self._ok(
            "POST",
            "/learning/trainings",
            {
                "event_id": event_id,
                "concept_id": "con_pattern",
                "delta": 0.4,
                "scope_type": "shared",
                "kind": "practice",
                "evidence": {"drill": "cadence realization", "source": "e2e"},
                "policy_ids": [POLICIES[domain_id] for domain_id in DOMAINS],
            },
        )

    def _create_note(self, title, body, dedupe_key):
        return self._ok(
            "POST",
            "/notes",
            {
                "title": title,
                "body": body,
                "type": "concept",
                "tags": ["e2e"],
                "sources": [],
                "dedupe_key": dedupe_key,
            },
        )

    def _upload_pdf(self, filename="cadence.pdf"):
        status, _headers, payload = self._http(
            "POST",
            "/collections/%s/upload" % self.col_id,
            body=_test_pdf(),
            query={"store": self.store_id},
            headers={"x-kb-filename": filename},
            raw=True,
        )
        self.assertEqual(status, 200, payload[:400])
        envelope = json.loads(payload.decode("utf-8"))
        self.assertTrue(envelope.get("ok"), envelope)
        data = envelope["data"]
        self.assertEqual(data.get("status"), "done", data)
        self.assertEqual(data.get("pages"), 3, data)
        return data

    def _create_line(self, line_id, next_actions=None):
        body = {
            "current_concept_id": "con_pattern",
            "current_domain_id": "dom_partimento",
            "status": "active",
            "expected_rev": 0,
        }
        if next_actions:
            body["current_position"] = {"next_actions": list(next_actions)}
        return self._ok(
            "PUT", "/learning/lines/%s" % line_id, body=body, query=self._store_q()
        )

    # ---- 场景 1 -------------------------------------------------------

    def test_scenario_1_baroque_domains_and_shared_pattern(self):
        """场景 1：巴洛克即兴 + 三域 + 共享 pattern 属于三个领域。"""
        self._seed_graph()

        domains = self._ok("GET", "/learning/domains", query=self._store_q())
        listed = {item["domain_id"]: item for item in domains["domains"]}
        self.assertEqual(set(listed), {"dom_baroque", *DOMAINS})
        for domain_id in DOMAINS:
            self.assertEqual(listed[domain_id]["parent_id"], "dom_baroque")

        filtered = self._ok(
            "GET",
            "/learning/concepts",
            query=self._store_q(domain_id="dom_partimento"),
        )
        self.assertEqual(
            {item["concept_id"] for item in filtered["concepts"]},
            {"con_pattern", CONCRETE["dom_partimento"]},
        )

        graph = self._ok(
            "GET",
            "/learning/graph",
            query=self._store_q(root_concept_id="con_pattern", depth=1),
        )
        self.assertEqual(len(graph["nodes"]), 4)
        self.assertEqual(len(graph["edges"]), 3)
        self.assertFalse(graph["truncated"])
        node = {item["id"]: item for item in graph["nodes"]}["con_pattern"]
        self.assertEqual({item["domain_id"] for item in node["domains"]}, set(DOMAINS))
        self.assertEqual(
            {item["type"] for item in graph["edges"]}, {"trains_with"}
        )
        self._error(
            400,
            "bad_request",
            "GET",
            "/learning/graph",
            query=self._store_q(root_concept_id="con_pattern", depth=9),
        )

    # ---- 场景 2 -------------------------------------------------------

    def test_scenario_2_workspace_a_binds_learning_line(self):
        """场景 2：工作区 A 的会话绑定学习线，current/进度可回读。"""
        self._seed_graph()
        line = self._create_line("line_a", next_actions=["复习终止式", "练习对位"])
        self.assertEqual(line["line_id"], "line_a")
        self.assertEqual(line["rev"], 1)
        self.assertEqual(
            line["current_position"]["next_actions"], ["复习终止式", "练习对位"]
        )

        bound = self._ok(
            "POST",
            "/learning/lines/line_a/bind",
            body={"session_id": "sess-a", "workspace_id": "ws-a"},
            query=self._store_q(),
        )
        self.assertEqual(bound["line_id"], "line_a")
        self.assertEqual(bound["session_id"], "sess-a")
        self.assertEqual(bound["workspace_id"], "ws-a")

        state = self._ok(
            "GET", "/learning/lines/line_a", query=self._store_q()
        )
        self.assertEqual(state["last_session_id"], "sess-a")
        self.assertEqual(state["last_workspace_id"], "ws-a")
        self.assertEqual(state["rev"], 2)

        resumed = self._ok(
            "GET",
            "/learning/resume",
            query=self._store_q(session_id="sess-a"),
        )
        self.assertEqual(resumed["status"], "ok")
        self.assertEqual(resumed["line"]["line_id"], "line_a")
        self.assertEqual(resumed["current_concept"]["concept_id"], "con_pattern")
        self.assertEqual(
            resumed["current_domain"]["domain_id"], "dom_partimento"
        )

        by_workspace = self._ok(
            "GET", "/learning/resume", query=self._store_q(workspace_id="ws-a")
        )
        self.assertEqual(by_workspace["status"], "ok")
        self.assertEqual(by_workspace["line"]["line_id"], "line_a")

    # ---- 场景 3 -------------------------------------------------------

    def test_scenario_3_shared_pattern_retrieval_citation_pdf(self):
        """场景 3：共享 pattern 的检索命中带引用与 PDF 页码，PDF 真能打开。"""
        self._upload_pdf()
        docs = self._ok("GET", "/collections/baroque/docs", query=self._store_q())
        self.assertEqual(len(docs["docs"]), 1)
        doc = docs["docs"][0]
        doc_id = doc["doc_id"]
        slug = doc["slug"]

        note = self._create_note(
            "终止式 practical pattern 笔记",
            "cadence 的实践要点：低音上的七度准备并下行解决。",
            "note-s3",
        )
        self._seed_graph(
            concept_metadata={
                "note_id": note["note_id"],
                "doc_id": doc_id,
                "slug": slug,
                "book_page": 1,
                "pdf_page": 1,
            }
        )

        sources = self._ok(
            "GET",
            "/collections/baroque/search",
            query=self._store_q(
                q="cadence", target="sources", mode="keyword", k=5
            ),
        )
        self.assertTrue(sources["results"], sources)
        hit = sources["results"][0]
        self.assertEqual(hit["doc_id"], doc_id)
        self.assertIsInstance(hit["page"], int)
        self.assertEqual(hit["pdf_page"], hit["page"])
        self.assertIn("[[", hit["citation"])
        self.assertIn("#p%d" % hit["page"], hit["citation"])
        self.assertIn(slug, hit["citation"])

        merged = self._ok(
            "GET",
            "/collections/baroque/search",
            query=self._store_q(q="cadence", target="all", mode="keyword", k=8),
        )
        self.assertIn("sources", merged["sections"])
        self.assertTrue(merged["sections"]["sources"])
        self.assertEqual(merged["section_status"]["notes"]["state"], "ok")
        # 笔记命中的 doc_id 就是笔记的 note_id（笔记在底层是一份 doc）。
        note_ids = {
            item.get("doc_id")
            for item in merged["sections"]["notes"]
            if isinstance(item, dict)
        }
        self.assertIn(note["note_id"], note_ids)

        info = self._ok(
            "GET", "/docs/%s/pdfinfo" % doc_id, query=self._store_q()
        )
        self.assertTrue(info["rel_path"].startswith("originals/"), info)
        self.assertEqual(info["pages"], 3)
        self.assertEqual(info["page_offset"]["kind"], "same")
        page_info = self._ok(
            "GET",
            "/docs/%s/pdfinfo" % doc_id,
            query=self._store_q(page=1),
        )
        self.assertEqual(page_info["page"], 1)
        self.assertEqual(page_info["pdf_page"], 1)

        status, headers, png = self._http(
            "GET",
            "/docs/%s/page.png" % doc_id,
            query=self._store_q(n=1),
        )
        self.assertEqual(status, 200)
        self.assertEqual(png[:8], b"\x89PNG\r\n\x1a\n")
        self.assertEqual(headers["x-kb-page"], "1")
        self.assertEqual(headers["x-kb-pdf-page"], "1")

        graph = self._ok(
            "GET",
            "/learning/graph",
            query=self._store_q(root_concept_id="con_pattern", depth=0),
        )
        concept = graph["nodes"][0]
        self.assertEqual(concept["metadata"]["doc_id"], doc_id)
        self.assertEqual(concept["metadata"]["note_id"], note["note_id"])
        self.assertEqual(concept["metadata"]["book_page"], 1)
        self.assertEqual(concept["metadata"]["pdf_page"], 1)

    # ---- 场景 4 -------------------------------------------------------

    def test_scenario_4_training_three_domains_idempotent_rollback(self):
        """场景 4：一次训练按 policy 更新三域；同 event 幂等；失败不落库。"""
        self._seed_graph(with_policies=True)
        event = self._train_three_domains()
        effects = event["effects"]
        direct = [item for item in effects if item["value_kind"] == "direct"]
        transfer = [item for item in effects if item["value_kind"] == "transfer"]
        self.assertEqual(len(direct), 1)
        self.assertEqual(direct[0]["scope_type"], "shared")
        self.assertAlmostEqual(direct[0]["delta"], 0.4)
        self.assertIsNone(direct[0]["before_score"])
        self.assertAlmostEqual(direct[0]["after_score"], 0.4)
        self.assertEqual(len(transfer), 3)
        self.assertEqual(
            {item["domain_id"] for item in transfer}, set(DOMAINS)
        )
        for effect in transfer:
            self.assertEqual(
                effect["policy_ids"], [POLICIES[effect["domain_id"]]], effect
            )
            self.assertAlmostEqual(effect["delta"], 0.4 * WEIGHT, places=6)
            self.assertIsNone(effect["before_score"])
            self.assertAlmostEqual(effect["after_score"], 0.4 * WEIGHT, places=6)
        self.assertFalse(event["idempotent"])

        # 三域进度都真实更新。
        for domain_id, concept_id in CONCRETE.items():
            progress = self._ok(
                "GET",
                "/learning/progress",
                query=self._store_q(
                    concept_id=concept_id,
                    scope_type="domain",
                    domain_id=domain_id,
                ),
            )
            self.assertAlmostEqual(progress["transfer_score"], 0.4 * WEIGHT, places=6)
            self.assertAlmostEqual(progress["effective_score"], 0.4 * WEIGHT, places=6)
            domain_progress = self._ok(
                "GET",
                "/learning/domains/%s/progress" % domain_id,
                query=self._store_q(),
            )
            self.assertGreater(domain_progress["derived_score"], 0.0)
            self.assertTrue(domain_progress["is_derived"])

        # 同 event_id 同内容：幂等重放，事件与效果都不重复。
        replay = self._train_three_domains()
        self.assertTrue(replay["idempotent"])
        events = self._ok(
            "GET", "/learning/events", query=self._store_q(limit=100)
        )
        self.assertEqual(len(events["events"]), 1)
        self.assertEqual(events["events"][0]["event_id"], "evt_three")
        detail = self._ok(
            "GET", "/learning/events/evt_three", query=self._store_q()
        )
        self.assertEqual(len(detail["effects"]), 8)
        kinds = [item["value_kind"] for item in detail["effects"]]
        self.assertEqual(kinds.count("direct"), 1)
        self.assertEqual(kinds.count("transfer"), 3)
        self.assertEqual(kinds.count("derived"), 4)
        changed = {
            "event_id": "evt_three",
            "concept_id": "con_pattern",
            "delta": 0.5,
            "scope_type": "shared",
            "policy_ids": [POLICIES["dom_partimento"]],
        }
        self._error(
            409,
            "conflict",
            "POST",
            "/learning/trainings",
            body=changed,
            query=self._store_q(),
        )

        # 失败回滚：未知策略 / 已停用策略都不能留下事件、效果或进度。
        before = {
            domain_id: self._ok(
                "GET",
                "/learning/progress",
                query=self._store_q(
                    concept_id=CONCRETE[domain_id],
                    scope_type="domain",
                    domain_id=domain_id,
                ),
            )["effective_score"]
            for domain_id in DOMAINS
        }
        unknown = {
            "event_id": "evt_fail_unknown",
            "concept_id": "con_pattern",
            "delta": 0.25,
            "scope_type": "shared",
            "policy_ids": [POLICIES["dom_partimento"], "pol_missing"],
        }
        self._error(
            404,
            "not_found",
            "POST",
            "/learning/trainings",
            body=unknown,
            query=self._store_q(),
        )
        disabled = self._ok(
            "POST",
            "/learning/policies",
            {
                "name": "patch-disabled",
                "policy_id": "pol_disabled",
                "target_scope_type": "domain",
                "relation": "trains_with",
                "target_domain_id": "dom_partimento",
                "weight": 0.5,
                "enabled": False,
            },
        )
        self.assertFalse(disabled["enabled"])
        self._error(
            409,
            "conflict",
            "POST",
            "/learning/trainings",
            body={
                "event_id": "evt_fail_disabled",
                "concept_id": "con_pattern",
                "delta": 0.25,
                "scope_type": "shared",
                "policy_ids": ["pol_disabled"],
            },
            query=self._store_q(),
        )
        events_after = self._ok(
            "GET", "/learning/events", query=self._store_q(limit=100)
        )
        self.assertEqual(len(events_after["events"]), 1)
        self._error(
            404,
            "not_found",
            "GET",
            "/learning/events/evt_fail_unknown",
            query=self._store_q(),
        )
        for domain_id in DOMAINS:
            after = self._ok(
                "GET",
                "/learning/progress",
                query=self._store_q(
                    concept_id=CONCRETE[domain_id],
                    scope_type="domain",
                    domain_id=domain_id,
                ),
            )["effective_score"]
            self.assertAlmostEqual(after, before[domain_id], places=9)

    # ---- 场景 5 -------------------------------------------------------

    def _mcp_messages(self):
        def call(message_id, name, arguments):
            return {
                "jsonrpc": "2.0",
                "id": message_id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments},
            }

        arguments = {
            "title": "终止式 practical pattern",
            "body": "低音七度准备并下行解决。见 [[cadence-doc#p1]]。",
            "type": "concept",
            "sources": ["cadence-doc#p1"],
            "dedupe_key": "note-s5",
            "session_id": "sess-a",
            "message_id": "msg-1",
        }
        return [
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "learning-e2e", "version": "1.0"},
                },
            },
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            call(2, "kb_note_create", arguments),
            call(3, "kb_note_create", arguments),
        ]

    def _run_mcp(self):
        env = dict(os.environ)
        env["KB_RUNTIME_DIR"] = self.runtime_dir
        env["KB_ALLOW_SPAWN"] = "0"
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        proc = subprocess.run(
            [sys.executable, "-B", str(ROOT / "server" / "mcp_server.py")],
            input="\n".join(json.dumps(item) for item in self._mcp_messages()) + "\n",
            text=True,
            capture_output=True,
            cwd=str(ROOT),
            env=env,
            timeout=60,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr[-2000:])
        responses = {}
        for line in proc.stdout.splitlines():
            if line.strip():
                item = json.loads(line)
                if "id" in item:
                    responses[item["id"]] = item
        self.assertIn(2, responses)
        self.assertIn(3, responses)
        return responses

    def test_scenario_5_note_draft_not_persisted_commit_once(self):
        """场景 5：MCP 草稿不进正式库/索引；确认后只落库一次。"""
        responses = self._run_mcp()
        drafts = []
        for message_id in (2, 3):
            result = responses[message_id]["result"]
            self.assertFalse(result.get("isError"), result)
            drafts.append(json.loads(result["content"][0]["text"]))
        draft = drafts[0]
        self.assertEqual(draft["status"], "draft")
        self.assertFalse(draft["persisted"])
        self.assertTrue(draft["requires_ui_confirmation"])
        self.assertEqual(draft["session_id"], "sess-a")
        self.assertEqual(draft["message_id"], "msg-1")
        self.assertTrue(draft["queued"], draft)
        self.assertEqual(drafts[0]["draft_id"], drafts[1]["draft_id"])
        self.assertEqual(drafts[0]["draft_hash"], drafts[1]["draft_hash"])

        queue_dir = Path(self.runtime_dir) / "note-drafts"
        queued_files = sorted(queue_dir.glob("*.json"))
        self.assertEqual(len(queued_files), 1, queued_files)
        queued = json.loads(queued_files[0].read_text(encoding="utf-8"))
        self.assertEqual(queued["status"], "draft")
        self.assertFalse(queued["persisted"])
        self.assertEqual(queued["source"], "mcp")
        self.assertFalse((queue_dir / "receipts").exists())

        # 确认前：正式笔记列表、笔记索引、资料检索都看不到它。
        listed = self._ok("GET", "/notes", query={"limit": 100})
        self.assertEqual(listed["total"], 0, listed)
        keyword = self._ok(
            "GET", "/notes/search", query={"q": "cadence", "mode": "keyword"}
        )
        self.assertEqual(keyword["results"], [], keyword)
        merged = self._ok(
            "GET",
            "/collections/baroque/search",
            query=self._store_q(q="cadence", target="all", mode="keyword"),
        )
        self.assertEqual(merged.get("notes", {}).get("results", []), [])

        # 确认落库（与 Host `/notes/commit` 相同的 daemon 写入口）：第二次是幂等。
        body = {
            "title": draft["payload"]["title"],
            "body": draft["payload"]["body"],
            "type": draft["payload"]["type"],
            "sources": draft["payload"]["sources"],
            "dedupe_key": draft["payload"]["dedupe_key"],
        }
        created = self._ok("POST", "/notes", body=body)
        self.assertFalse(created["duplicate_of"], created)
        self.assertTrue(created["note_id"])
        again = self._ok("POST", "/notes", body=body)
        self.assertTrue(again["duplicate_of"], again)
        self.assertEqual(again["note_id"], created["note_id"])
        listed = self._ok("GET", "/notes", query={"limit": 100})
        self.assertEqual(listed["total"], 1, listed)
        self.assertEqual(listed["notes"][0]["note_id"], created["note_id"])
        hits = self._ok(
            "GET", "/notes/search", query={"q": "cadence", "mode": "keyword"}
        )
        self.assertIn(
            created["note_id"], {item["doc_id"] for item in hits["results"]}
        )
        # 边界：真实浏览器里的「点击确认」由 lead 在宿主验收；Host 已由
        # tests/host.mjs（/notes/commit）与 tests/draft_inbox.mjs 覆盖。

    # ---- 场景 6 -------------------------------------------------------

    def test_scenario_6_workspace_b_new_session_resume(self):
        """场景 6：工作区 B 新会话恢复 current / 三域进度 / next，且与 A 隔离。"""
        self._seed_graph(with_policies=True)
        self._train_three_domains("evt_s6")

        self._create_line("line_a", next_actions=["A 的下一步"])
        self._ok(
            "POST",
            "/learning/lines/line_a/bind",
            body={"session_id": "sess-a", "workspace_id": "ws-a"},
            query=self._store_q(),
        )
        # B 工作区还没有任何学习线：不能串到 A。
        empty = self._ok(
            "GET", "/learning/resume", query=self._store_q(workspace_id="ws-b")
        )
        self.assertEqual(empty["status"], "empty")
        self.assertIsNone(empty["line"])

        self._create_line(
            "line_b",
            next_actions=["复习终止式", "练习对位", "复习 Solfège"],
        )
        self._ok(
            "POST",
            "/learning/lines/line_b/bind",
            body={"session_id": "sess-b", "workspace_id": "ws-b"},
            query=self._store_q(),
        )

        resumed = self._ok(
            "GET", "/learning/resume", query=self._store_q(workspace_id="ws-b")
        )
        self.assertEqual(resumed["status"], "ok")
        self.assertEqual(resumed["line"]["line_id"], "line_b")
        self.assertEqual(
            resumed["line"]["current_position"]["next_actions"],
            ["复习终止式", "练习对位", "复习 Solfège"],
        )
        self.assertEqual(resumed["current_concept"]["concept_id"], "con_pattern")
        self.assertEqual(
            resumed["current_domain"]["domain_id"], "dom_partimento"
        )
        progress = {item["scope_type"]: item for item in resumed["progress"]}
        self.assertIn("shared", progress, resumed["progress"])
        self.assertAlmostEqual(progress["shared"]["direct_score"], 0.4)
        domain_progress = {
            item["domain_id"]: item for item in resumed["graph"]["domain_progress"]
        }
        self.assertEqual(set(domain_progress), set(DOMAINS))
        for domain_id in DOMAINS:
            self.assertGreater(domain_progress[domain_id]["derived_score"], 0.0)

        by_session = self._ok(
            "GET", "/learning/resume", query=self._store_q(session_id="sess-b")
        )
        self.assertEqual(by_session["line"]["line_id"], "line_b")
        # A 工作区仍是自己的线，没有被 B 覆盖。
        by_a = self._ok(
            "GET", "/learning/resume", query=self._store_q(workspace_id="ws-a")
        )
        self.assertEqual(by_a["line"]["line_id"], "line_a")

        # 没有 selector 时两条 active 线不猜：返回候选让宿主选择。
        ambiguous = self._ok(
            "GET", "/learning/resume", query=self._store_q()
        )
        self.assertEqual(ambiguous["status"], "ambiguous")
        self.assertEqual(
            {item["line_id"] for item in ambiguous["candidates"]},
            {"line_a", "line_b"},
        )

    # ---- 场景 7 -------------------------------------------------------

    def test_scenario_7_graph_evidence_and_pdf_page_jump(self):
        """场景 7：图谱证据→显式跳页→翻页，书页/PDF 页始终对得上。"""
        self._upload_pdf("jump.pdf")
        doc = self._ok(
            "GET", "/collections/baroque/docs", query=self._store_q()
        )["docs"][0]
        doc_id, slug = doc["doc_id"], doc["slug"]
        note = self._create_note(
            "跳页证据笔记",
            "cadence 的谱例在第 1 页（PDF 第 1 页）。",
            "note-s7",
        )
        self._seed_graph(
            concept_metadata={
                "note_id": note["note_id"],
                "doc_id": doc_id,
                "slug": slug,
                "book_page": 1,
                "pdf_page": 1,
            }
        )
        graph = self._ok(
            "GET",
            "/learning/graph",
            query=self._store_q(root_concept_id="con_pattern", depth=0),
        )
        evidence = graph["nodes"][0]["metadata"]
        self.assertEqual(evidence["doc_id"], doc_id)
        self.assertEqual(evidence["slug"], slug)
        self.assertEqual(evidence["note_id"], note["note_id"])
        book_page = int(evidence["book_page"])
        pdf_page = int(evidence["pdf_page"])
        self.assertEqual(book_page, pdf_page)

        info = self._ok(
            "GET",
            "/docs/%s/pdfinfo" % doc_id,
            query=self._store_q(page=book_page),
        )
        self.assertEqual(info["doc_id"], doc_id)
        self.assertEqual(info["pdf_page"], pdf_page)
        reverse = self._ok(
            "GET",
            "/docs/%s/pdfinfo" % doc_id,
            query=self._store_q(pdf_page=pdf_page + 1),
        )
        self.assertEqual(reverse["book_page"], book_page + 1)

        # 显式跳页：按图谱证据里的 PDF 页取图，响应头把书页与 PDF 页都报回来。
        def png_headers(page):
            status, headers, body = self._http(
                "GET",
                "/docs/%s/page.png" % doc_id,
                query=self._store_q(n=page),
            )
            self.assertEqual(status, 200, body[:200])
            self.assertEqual(body[:8], b"\x89PNG\r\n\x1a\n")
            return headers, hashlib.sha256(body).hexdigest()

        first_headers, first_hash = png_headers(pdf_page)
        self.assertEqual(first_headers["x-kb-page"], str(book_page))
        self.assertEqual(first_headers["x-kb-pdf-page"], str(pdf_page))
        second_headers, second_hash = png_headers(pdf_page + 1)
        self.assertEqual(second_headers["x-kb-page"], str(book_page + 1))
        self.assertEqual(second_headers["x-kb-pdf-page"], str(pdf_page + 1))
        third_headers, third_hash = png_headers(pdf_page + 2)
        self.assertEqual(third_headers["x-kb-pdf-page"], str(pdf_page + 2))
        self.assertEqual(len({first_hash, second_hash, third_hash}), 3)

        status, headers, pdf = self._http(
            "GET",
            "/docs/%s/pdf" % doc_id,
            query=self._store_q(),
            headers={"Range": "bytes=0-99"},
        )
        self.assertEqual(status, 206, pdf[:200])
        self.assertEqual(pdf[:5], b"%PDF-")
        self.assertIn("bytes 0-99/", headers["content-range"])

        # 越界页码：PDF 页超出范围明确 404，不猜；书页超范围 pdf_page 为 None。
        self._error(
            404,
            "not_found",
            "GET",
            "/docs/%s/page.png" % doc_id,
            query=self._store_q(n=99),
        )
        beyond = self._ok(
            "GET",
            "/docs/%s/pdfinfo" % doc_id,
            query=self._store_q(page=99),
        )
        self.assertIsNone(beyond["pdf_page"])

    # ---- 场景 8 -------------------------------------------------------

    def test_scenario_8_rerank_off_out_of_range_invalidated_note(self):
        """场景 8：rerank 关掉零请求；越界 doc/page 被拒；refuted 笔记不召回。"""
        status, _headers, payload = self._http(
            "POST",
            "/collections/%s/upload" % self.col_id,
            body="cadence harmony pattern unique-rerank-marker\n".encode("utf-8") * 40,
            query=self._store_q(),
            headers={"x-kb-filename": "rerank.md"},
            raw=True,
        )
        self.assertEqual(status, 200, payload[:400])
        upload = json.loads(payload.decode("utf-8"))
        self.assertTrue(upload["ok"], upload)
        self.assertEqual(upload["data"]["status"], "done")

        fake = FakeRerankProvider()
        self.service.provider = fake
        enabled = self._ok(
            "GET",
            "/collections/baroque/search",
            query=self._store_q(
                q="unique-rerank-marker", target="sources", k=5, debug=1
            ),
        )
        self.assertEqual(len(fake.rerank_calls), 1, fake.rerank_calls)
        self.assertGreater(enabled["results"][0]["score"], 0.0)
        self.assertGreater(enabled["debug"]["reranked"], 0)

        patched = self._ok(
            "PATCH",
            "/collections/baroque",
            body={"rerank": {"enabled": False}},
            query=self._store_q(),
        )
        self.assertFalse(patched["rerank"]["enabled"], patched)
        calls_before = len(fake.rerank_calls)
        disabled = self._ok(
            "GET",
            "/collections/baroque/search",
            query=self._store_q(
                q="unique-rerank-marker", target="sources", k=5, debug=1
            ),
        )
        self.assertEqual(len(fake.rerank_calls), calls_before)
        self.assertEqual(disabled["debug"]["reranked"], 0)
        self.assertNotIn("rerank", disabled["debug"])
        self.assertTrue(disabled["results"])

        # 越界 doc_id：明确 404，不返回猜出来的数据。
        self._error(
            404,
            "not_found",
            "GET",
            "/docs/doc_missing/pdfinfo",
            query=self._store_q(),
        )

        # 失效笔记不被召回；显式 include_inactive 才看得到。
        note = self._create_note(
            "待失效笔记",
            "quarantinezt marker 只在确认前有效。",
            "note-s8",
        )
        found = self._ok(
            "GET",
            "/notes/search",
            query={"q": "quarantinezt", "mode": "keyword"},
        )
        self.assertIn(
            note["note_id"], {item["doc_id"] for item in found["results"]}
        )
        patched_note = self._ok(
            "PATCH",
            "/notes/%s" % note["note_id"],
            body={"base_rev": note["rev"], "status": "refuted"},
        )
        self.assertEqual(patched_note["status"], "refuted")
        after = self._ok(
            "GET",
            "/notes/search",
            query={"q": "quarantinezt", "mode": "keyword"},
        )
        self.assertEqual(after["results"], [], after)
        inactive = self._ok(
            "GET",
            "/notes/search",
            query={
                "q": "quarantinezt",
                "mode": "keyword",
                "include_inactive": 1,
            },
        )
        self.assertIn(
            note["note_id"], {item["doc_id"] for item in inactive["results"]}
        )
        listed = self._ok("GET", "/notes", query={"limit": 100})
        self.assertNotIn(
            note["note_id"], {item["note_id"] for item in listed["notes"]}
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)
