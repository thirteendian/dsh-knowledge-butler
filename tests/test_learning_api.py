#!/usr/bin/env python3
"""学习接口隔离自测：真实 Service + HTTP + MCP 桥。

不启动 butlerd、不碰真实仓库/OCR；每个用例使用临时 runtime 与临时 store。
覆盖学习数据库根级初始化、三域共享 pattern、训练/撤销/CAS、legacy 映射、
跨 cwd 同 store，以及 18 个 kb_learning_* 的注册和实际调用。

用法：python3 tests/test_learning_api.py
"""

import json
import os
import sqlite3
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

from kb.errors import KBError  # noqa: E402
from kb.httpd import Handler, KBServer  # noqa: E402
from kb.learning_store import LearningStore  # noqa: E402
from kb.service import Service  # noqa: E402

LEARNING_TOOLS = {
    "kb_learning_domains",
    "kb_learning_upsert_domain",
    "kb_learning_concepts",
    "kb_learning_upsert_concept",
    "kb_learning_concept_domain",
    "kb_learning_link",
    "kb_learning_policy_create",
    "kb_learning_progress",
    "kb_learning_domain_progress",
    "kb_learning_graph",
    "kb_learning_resume",
    "kb_learning_record",
    "kb_learning_revert",
    "kb_learning_events",
    "kb_learning_line_state",
    "kb_learning_update_line_state",
    "kb_learning_bind_session",
    "kb_learning_import_legacy",
}

DOMAINS = ("dom_partimento", "dom_counterpoint", "dom_solfeggio")
TOKEN = "test-learning-token"


class LearningApiTest(unittest.TestCase):
    """真实 Service + KBServer，覆盖 REST 路由与 MCP 桥。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kb-learning-api-")
        self.runtime_dir = os.path.join(self.tmp.name, "runtime")
        self.store_path = os.path.join(self.tmp.name, "store")
        os.makedirs(self.runtime_dir, mode=0o700)
        self.service = Service(self.runtime_dir)
        self.store = self.service.create_store(self.store_path, name="api-test")
        self.store_id = self.store["store_id"]
        self.server = KBServer(("127.0.0.1", 0), Handler, self.service, TOKEN)
        self.thread = threading.Thread(
            target=self.server.serve_forever, name="kb-http-test", daemon=True
        )
        self.thread.start()
        with open(os.path.join(self.runtime_dir, "runtime.json"), "w", encoding="utf-8") as fh:
            json.dump({"port": self.server.port, "token": TOKEN}, fh)

    def tearDown(self):
        self.server.request_shutdown()
        self.thread.join(timeout=5)
        self.server.server_close()
        self.service.close()
        self.tmp.cleanup()

    # ---- HTTP helpers -------------------------------------------------

    def _request(self, method, path, body=None, query=None, token=TOKEN):
        url = "http://127.0.0.1:%d%s" % (self.server.port, path)
        if query:
            url += "?" + urllib.parse.urlencode(query)
        data = None
        headers = {"Accept": "application/json"}
        if body is not None:
            data = json.dumps(body, ensure_ascii=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if token is not None:
            headers["Authorization"] = "Bearer %s" % token
        request = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            response = urllib.request.urlopen(request, timeout=10)
            status = response.status
            raw = response.read()
        except urllib.error.HTTPError as exc:
            status = exc.code
            raw = exc.read()
        return status, json.loads(raw.decode("utf-8"))

    def _ok(self, method, path, body=None, query=None):
        status, payload = self._request(method, path, body=body, query=query)
        self.assertEqual(status, 200, payload)
        self.assertTrue(payload.get("ok"), payload)
        return payload["data"]

    def _error(self, status_expected, code, method, path, body=None, query=None):
        status, payload = self._request(method, path, body=body, query=query)
        self.assertEqual(status, status_expected, payload)
        self.assertFalse(payload.get("ok"), payload)
        self.assertEqual(payload["error"]["code"], code, payload)
        return payload["error"]

    def _seed_three_domains(self, with_policy=True):
        self._ok(
            "POST",
            "/learning/domains",
            {"title": "巴洛克即兴", "domain_id": "dom_baroque", "slug": "baroque"},
        )
        for domain_id, title in (
            ("dom_partimento", "Partimento"),
            ("dom_counterpoint", "对位"),
            ("dom_solfeggio", "Solfège"),
        ):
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
            },
        )
        self.assertEqual(len(shared["domains"]), 3)
        for domain_id, title, concept_id in (
            ("dom_partimento", "具体 Partimento", "con_partimento"),
            ("dom_counterpoint", "具体 对位", "con_counterpoint"),
            ("dom_solfeggio", "具体 Solfège", "con_solfeggio"),
        ):
            self._ok(
                "POST",
                "/learning/concepts",
                {
                    "title": title,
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
                    "edge_id": "edge_" + concept_id,
                },
            )
        if with_policy:
            policy = self._ok(
                "POST",
                "/learning/policies",
                {
                    "name": "pattern->partimento",
                    "policy_id": "pol_partimento",
                    "target_scope_type": "domain",
                    "relation": "trains_with",
                    "target_domain_id": "dom_partimento",
                    "weight": 0.8,
                },
            )
            self.assertEqual(policy["policy_id"], "pol_partimento")

    # ---- REST: model / graph ------------------------------------------

    def test_http_domain_concept_edge_idempotent_and_graph(self):
        self._seed_three_domains()

        # 同 ID 同内容幂等，改标题冲突。
        again = self._ok(
            "POST",
            "/learning/domains",
            {"title": "巴洛克即兴", "domain_id": "dom_baroque", "slug": "baroque"},
        )
        self.assertTrue(again["idempotent"])
        self._error(
            409,
            "conflict",
            "POST",
            "/learning/domains",
            {"title": "改标题", "domain_id": "dom_baroque", "slug": "baroque"},
        )

        domains = self._ok("GET", "/learning/domains")
        self.assertEqual(len(domains["domains"]), 4)
        child = self._ok("GET", "/learning/domains/dom_partimento")
        self.assertEqual(child["parent_id"], "dom_baroque")

        filtered = self._ok(
            "GET", "/learning/concepts", query={"domain_id": "dom_partimento"}
        )
        ids = {item["concept_id"] for item in filtered["concepts"]}
        self.assertEqual(ids, {"con_pattern", "con_partimento"})

        # ConceptDomain 幂等 upsert。
        membership = self._ok(
            "POST",
            "/learning/concepts/con_pattern/domains",
            {"domain_id": "dom_partimento", "role": "shared"},
        )
        self.assertFalse(membership["created"])

        # Edge 幂等；非法关系 400。
        edge = self._ok(
            "POST",
            "/learning/edges",
            {
                "source_concept_id": "con_pattern",
                "target_concept_id": "con_partimento",
                "relation": "trains_with",
            },
        )
        self.assertTrue(edge["idempotent"])
        self._error(
            400,
            "bad_request",
            "POST",
            "/learning/edges",
            {
                "source_concept_id": "con_pattern",
                "target_concept_id": "con_partimento",
                "relation": "nope",
            },
        )

        graph = self._ok(
            "GET",
            "/learning/graph",
            query={"root_concept_id": "con_pattern", "depth": 1},
        )
        self.assertEqual(graph["root_concept_id"], "con_pattern")
        self.assertEqual(len(graph["nodes"]), 4)
        self.assertEqual(len(graph["edges"]), 3)
        self.assertFalse(graph["truncated"])
        self._error(
            400,
            "bad_request",
            "GET",
            "/learning/graph",
            query={"root_concept_id": "con_pattern", "depth": 9},
        )

        # 参数 / store / 资源不存在。
        self._error(
            400,
            "bad_request",
            "POST",
            "/learning/domains",
            {"title": "", "domain_id": "dom_empty"},
        )
        self._error(
            404, "not_found", "GET", "/learning/domains", query={"store": "no-such"}
        )
        self._error(404, "not_found", "GET", "/learning/domains/dom_missing")
        self._error(
            400,
            "bad_request",
            "POST",
            "/learning/policies",
            {
                "name": "非法同步",
                "target_scope_type": "shared",
                "relation": "related",
            },
        )

    # ---- REST: training / revert / line state -------------------------

    def test_http_training_progress_revert_cas_and_resume(self):
        self._seed_three_domains()
        policy = self._ok("GET", "/learning/policies/pol_partimento")
        self.assertEqual(policy["target_domain_id"], "dom_partimento")
        event_body = {
            "event_id": "evt_1",
            "concept_id": "con_pattern",
            "delta": 0.4,
            "scope_type": "shared",
            "kind": "practice",
            "evidence": {"drill": "cadence realization", "tempo": 72},
            "policy_ids": ["pol_partimento"],
        }
        event = self._ok("POST", "/learning/trainings", event_body)
        kinds = {effect["value_kind"] for effect in event["effects"]}
        self.assertIn("direct", kinds)
        self.assertIn("transfer", kinds)
        self.assertFalse(event["idempotent"])
        self.assertEqual(event["evidence"]["drill"], "cadence realization")
        event_detail = self._ok("GET", "/learning/events/evt_1")
        self.assertEqual(event_detail["event_id"], "evt_1")

        # 同 event_id 同内容幂等；同 id 改内容冲突。
        replay = self._ok("POST", "/learning/trainings", event_body)
        self.assertTrue(replay["idempotent"])
        changed = dict(event_body, delta=0.5)
        self._error(409, "conflict", "POST", "/learning/trainings", changed)

        progress = self._ok(
            "GET",
            "/learning/progress",
            query={"concept_id": "con_pattern", "scope_type": "shared"},
        )
        self.assertAlmostEqual(progress["direct_score"], 0.4)
        transferred = self._ok(
            "GET",
            "/learning/progress",
            query={
                "concept_id": "con_partimento",
                "scope_type": "domain",
                "domain_id": "dom_partimento",
            },
        )
        self.assertAlmostEqual(transferred["transfer_score"], 0.32)
        self.assertIsNone(transferred["direct_score"])

        # 显式策略之外的领域不迁移。
        untouched = self._ok(
            "GET",
            "/learning/progress",
            query={
                "concept_id": "con_counterpoint",
                "scope_type": "domain",
                "domain_id": "dom_counterpoint",
            },
        )
        self.assertIsNone(untouched["transfer_score"])

        rows = self._ok("GET", "/learning/progress")
        self.assertTrue(any(row["concept_id"] == "con_pattern" for row in rows["progress"]))
        domain_progress = self._ok("GET", "/learning/domains/dom_baroque/progress")
        self.assertTrue(domain_progress["is_derived"])

        # 未知策略：整笔事务回滚，不留下事件。
        self._error(
            404,
            "not_found",
            "POST",
            "/learning/trainings",
            {
                "event_id": "evt_bad_policy",
                "concept_id": "con_pattern",
                "delta": 0.2,
                "policy_ids": ["pol_missing"],
            },
        )
        self._error(
            404, "not_found", "GET", "/learning/events/evt_bad_policy"
        )

        # 撤销：补偿事件；重复撤销幂等；二次撤销冲突。
        reverted = self._ok(
            "POST",
            "/learning/trainings/evt_1/revert",
            {"revert_event_id": "evt_rev_1", "reason": "录入错误"},
        )
        self.assertEqual(reverted["reverses_event_id"], "evt_1")
        self.assertEqual(reverted["evidence"]["reason"], "录入错误")
        replay_revert = self._ok(
            "POST",
            "/learning/trainings/evt_1/revert",
            {"revert_event_id": "evt_rev_1", "reason": "录入错误"},
        )
        self.assertTrue(replay_revert["idempotent"])
        self._error(
            409,
            "conflict",
            "POST",
            "/learning/trainings/evt_1/revert",
            {"revert_event_id": "evt_rev_2"},
        )
        after = self._ok(
            "GET",
            "/learning/progress",
            query={"concept_id": "con_pattern", "scope_type": "shared"},
        )
        self.assertEqual(after["direct_score"], 0.0)
        events = self._ok("GET", "/learning/events", query={"limit": 10})
        self.assertEqual(len(events["events"]), 2)

        # LineState + CAS + session resume。
        line = self._ok(
            "PUT",
            "/learning/lines/line_a",
            {
                "current_concept_id": "con_pattern",
                "current_domain_id": "dom_partimento",
                "current_position": {"doc_id": "doc1", "page": 2},
                "expected_rev": 0,
            },
        )
        self.assertEqual(line["rev"], 1)
        self._error(
            409,
            "conflict",
            "PUT",
            "/learning/lines/line_a",
            {"current_concept_id": "con_partimento", "expected_rev": 0},
        )
        line = self._ok(
            "PUT",
            "/learning/lines/line_a",
            {
                "current_concept_id": "con_partimento",
                "current_position": {"doc_id": "doc2", "page": 5},
                "expected_rev": 1,
            },
        )
        self.assertEqual(line["rev"], 2)
        line_read = self._ok("GET", "/learning/lines/line_a")
        self.assertEqual(line_read["rev"], 2)
        bound = self._ok(
            "POST",
            "/learning/lines/line_a/bind",
            {"session_id": "sess_1", "workspace_id": "ws_1"},
        )
        self.assertEqual(bound["line_id"], "line_a")
        resumed = self._ok(
            "GET", "/learning/resume", query={"session_id": "sess_1"}
        )
        self.assertEqual(resumed["status"], "ok")
        self.assertEqual(resumed["line"]["line_id"], "line_a")
        self.assertEqual(resumed["current_concept"]["concept_id"], "con_partimento")
        self.assertEqual(resumed["line"]["current_position"]["page"], 5)
        self._error(
            404,
            "not_found",
            "GET",
            "/learning/resume",
            query={"line_id": "line_missing"},
        )

        # 越界参数。
        self._error(
            400,
            "bad_request",
            "GET",
            "/learning/events",
            query={"limit": 0},
        )

    # ---- REST: joint training -----------------------------------------

    def test_http_joint_training_with_multiple_policies(self):
        """共享 pattern 可同时按多个显式策略迁移；未列出的领域不动。"""
        self._seed_three_domains(with_policy=False)
        for domain_id, policy_id in (
            ("dom_partimento", "pol_joint_partimento"),
            ("dom_counterpoint", "pol_joint_counterpoint"),
        ):
            self._ok(
                "POST",
                "/learning/policies",
                {
                    "name": "joint->" + domain_id,
                    "policy_id": policy_id,
                    "target_scope_type": "domain",
                    "relation": "trains_with",
                    "target_domain_id": domain_id,
                    "weight": 0.8,
                },
            )
        event = self._ok(
            "POST",
            "/learning/trainings",
            {
                "event_id": "evt_joint",
                "concept_id": "con_pattern",
                "delta": 0.5,
                "scope_type": "shared",
                "policy_ids": ["pol_joint_partimento", "pol_joint_counterpoint"],
            },
        )
        transfers = {
            effect["target_concept_id"]: effect
            for effect in event["effects"]
            if effect["value_kind"] == "transfer"
        }
        self.assertIn("con_partimento", transfers)
        self.assertIn("con_counterpoint", transfers)
        for concept_id, domain_id in (
            ("con_partimento", "dom_partimento"),
            ("con_counterpoint", "dom_counterpoint"),
        ):
            progress = self._ok(
                "GET",
                "/learning/progress",
                query={
                    "concept_id": concept_id,
                    "scope_type": "domain",
                    "domain_id": domain_id,
                },
            )
            self.assertAlmostEqual(progress["transfer_score"], 0.4)
        untouched = self._ok(
            "GET",
            "/learning/progress",
            query={
                "concept_id": "con_solfeggio",
                "scope_type": "domain",
                "domain_id": "dom_solfeggio",
            },
        )
        self.assertIsNone(untouched["transfer_score"])

    # ---- REST: legacy / collections isolation ------------------------

    def test_http_legacy_import_and_collections_untouched(self):
        self._ok(
            "POST",
            "/learning/domains",
            {"title": "巴洛克即兴", "domain_id": "dom_baroque"},
        )
        first = self._ok(
            "POST",
            "/learning/legacy/import",
            {
                "domain_id": "dom_baroque",
                "items": [{"topic": "终止式"}, {"topic": "cadence"}],
                "field": "topic",
            },
        )
        self.assertEqual(len(first), 2)
        self.assertTrue(all(item["created"] for item in first))
        second = self._ok(
            "POST",
            "/learning/legacy/import",
            {
                "domain_id": "dom_baroque",
                "items": [{"topic": "终止式"}, {"topic": "cadence"}],
                "field": "topic",
            },
        )
        self.assertEqual(
            [item["concept_id"] for item in first],
            [item["concept_id"] for item in second],
        )
        self.assertTrue(all(not item["created"] for item in second))

        # learning.sqlite 在 store 根级，且没有改动 collection 列表。
        self.assertTrue(os.path.isfile(os.path.join(self.store_path, "learning.sqlite")))
        stores = self._ok("GET", "/stores")
        self.assertEqual(stores["stores"][0]["store_id"], self.store_id)
        collections = self._ok("GET", "/stores/%s/collections" % self.store_id)
        self.assertEqual(len(collections["collections"]), 1)
        self.assertEqual(collections["collections"][0]["name"], "默认合集")

    # ---- 隔离 / 迁移错误 ---------------------------------------------

    def test_corrupt_learning_db_is_clear_and_collections_still_work(self):
        learning_path = os.path.join(self.store_path, "learning.sqlite")
        with open(learning_path, "wb") as fh:
            fh.write(b"this is not a sqlite database")
        with self.assertRaises(KBError) as ctx:
            self.service.list_learning_domains(self.store_id)
        self.assertEqual(ctx.exception.code, "invalid_store")
        self.assertIn("学习数据库无法打开", ctx.exception.message)

        # 学习库坏了，普通 store / collection 列表仍然可用。
        stores = self.service.list_stores()
        self.assertEqual(stores["stores"][0]["store_id"], self.store_id)
        collections = self.service.list_collections(self.store_id)
        self.assertEqual(len(collections["collections"]), 1)

    def test_schema_version_above_supported_is_rejected(self):
        path = tempfile.mkdtemp(prefix="kb-learning-version-", dir=self.tmp.name)
        LearningStore(path)
        conn = sqlite3.connect(os.path.join(path, "learning.sqlite"))
        try:
            conn.execute("PRAGMA user_version = 999")
            conn.commit()
        finally:
            conn.close()
        with self.assertRaises(KBError) as ctx:
            LearningStore(path)
        self.assertEqual(ctx.exception.code, "invalid_store")
        self.assertIn("版本高于", ctx.exception.message)

    def test_same_store_across_cwd(self):
        self._ok(
            "POST",
            "/learning/domains",
            {"title": "巴洛克即兴", "domain_id": "dom_baroque"},
        )
        other_cwd = tempfile.mkdtemp(prefix="kb-learning-cwd-", dir=self.tmp.name)
        old_cwd = os.getcwd()
        second = None
        try:
            os.chdir(other_cwd)
            second = Service(self.runtime_dir)
            domains = second.list_learning_domains(self.store_id)
            self.assertEqual(domains["domains"][0]["domain_id"], "dom_baroque")
            second.upsert_learning_concept(
                "跨 cwd 知识点",
                store_selector=self.store_id,
                concept_id="con_cwd",
            )
            self.assertIn(
                "con_cwd",
                [item["concept_id"] for item in self.service.list_learning_concepts(self.store_id)["concepts"]],
            )
        finally:
            os.chdir(old_cwd)
            if second is not None:
                second.close()

    # ---- MCP: registry + bridge --------------------------------------

    def test_tool_registry_contains_all_learning_handlers(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "mcp_server_learning_test", ROOT / "server" / "mcp_server.py"
        )
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        names = [tool["name"] for tool in module.TOOLS]
        self.assertEqual(len(names), 54)
        self.assertEqual(len(set(names)), 54)
        self.assertEqual(set(names), set(module.TOOL_HANDLERS))
        self.assertEqual({name for name in names if name.startswith("kb_learning_")}, LEARNING_TOOLS)
        for tool in module.TOOLS:
            if tool["name"] in LEARNING_TOOLS:
                self.assertTrue(tool["description"])
                self.assertEqual(tool["inputSchema"]["type"], "object")

    def test_mcp_tools_list_and_domain_calls_via_bridge(self):
        def call(message_id, name, arguments=None):
            return {
                "jsonrpc": "2.0",
                "id": message_id,
                "method": "tools/call",
                "params": {"name": name, "arguments": arguments or {}},
            }

        messages = [
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "learning-api-test", "version": "1.0"},
                },
            },
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            call(3, "kb_learning_upsert_domain", {
                "store": self.store_id,
                "title": "MCP 巴洛克",
                "domain_id": "dom_mcp",
            }),
            call(4, "kb_learning_domains", {"store": self.store_id}),
            call(5, "kb_learning_upsert_concept", {
                "store": self.store_id,
                "title": "MCP 终止式",
                "concept_id": "con_mcp",
                "domain_ids": ["dom_mcp"],
            }),
            call(6, "kb_learning_record", {
                "store": self.store_id,
                "concept_id": "con_mcp",
                "delta": 0.5,
                "event_id": "evt_mcp",
                "evidence": {"source": "mcp-test"},
            }),
            call(7, "kb_learning_progress", {
                "store": self.store_id,
                "concept_id": "con_mcp",
                "scope_type": "shared",
            }),
            call(8, "kb_learning_graph", {
                "store": self.store_id,
                "root_concept_id": "con_mcp",
                "depth": 1,
            }),
            call(9, "kb_learning_update_line_state", {
                "store": self.store_id,
                "line_id": "line_mcp",
                "current_concept_id": "con_mcp",
                "expected_rev": 0,
            }),
            call(10, "kb_learning_resume", {
                "store": self.store_id,
                "line_id": "line_missing",
            }),
        ]
        env = dict(os.environ)
        env["KB_RUNTIME_DIR"] = self.runtime_dir
        env["KB_ALLOW_SPAWN"] = "0"
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        proc = subprocess.run(
            [sys.executable, "-B", str(ROOT / "server" / "mcp_server.py")],
            input="\n".join(json.dumps(message) for message in messages) + "\n",
            text=True,
            capture_output=True,
            cwd=str(ROOT),
            env=env,
            timeout=60,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr[-2000:])
        responses = {}
        for line in proc.stdout.splitlines():
            if not line.strip():
                continue
            item = json.loads(line)
            if "id" in item:
                responses[item["id"]] = item

        tools = responses[2]["result"]["tools"]
        self.assertEqual(len(tools), 54)
        self.assertTrue(LEARNING_TOOLS <= {tool["name"] for tool in tools})

        def payload(message_id):
            result = responses[message_id]["result"]
            self.assertFalse(result.get("isError"), result)
            return json.loads(result["content"][0]["text"])

        created = payload(3)
        self.assertEqual(created["domain_id"], "dom_mcp")
        listed = payload(4)
        self.assertIn("dom_mcp", [item["domain_id"] for item in listed["domains"]])
        payload(5)
        event = payload(6)
        self.assertEqual(event["event_id"], "evt_mcp")
        self.assertEqual(event["evidence"]["source"], "mcp-test")
        progress = payload(7)
        self.assertAlmostEqual(progress["direct_score"], 0.5)
        graph = payload(8)
        self.assertEqual(graph["root_concept_id"], "con_mcp")
        line = payload(9)
        self.assertEqual(line["rev"], 1)

        missing = responses[10]["result"]
        self.assertTrue(missing.get("isError"))
        error = json.loads(missing["content"][0]["text"])
        self.assertEqual(error["error"]["code"], "not_found")


if __name__ == "__main__":
    unittest.main(verbosity=2)
