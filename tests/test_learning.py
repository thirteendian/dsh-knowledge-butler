#!/usr/bin/env python3
"""学习领域模型自测：领域 / 知识点 / 关系 / 显式策略 / 进度 / 图谱 / 续学。

纯标准库 + 临时目录；不启动 daemon、不碰真实仓库、不测 OCR。
用法：python3 tests/test_learning.py
"""

import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

from kb.errors import KBError  # noqa: E402
from kb.learning_store import LearningStore  # noqa: E402

# 三域 + 父领域的巴洛克即兴场景：
#   共享 practical pattern 同属三域，分别 trains_with 各域的一个具体知识点。
DOMAINS = ("dom_partimento", "dom_counterpoint", "dom_solfeggio")


class LearningScenario(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kb-learning-")
        self.store = LearningStore(self.tmp.name)
        self.store.create_domain("巴洛克即兴", domain_id="dom_baroque")
        for domain_id in DOMAINS:
            self.store.create_domain(domain_id, domain_id=domain_id, parent_id="dom_baroque")
        # 共享 pattern：一个 Concept 同时属于三域。
        self.store.create_concept(
            "终止式 practical pattern",
            concept_id="con_pattern",
            kind="pattern",
            domain_ids=list(DOMAINS),
        )
        self.concrete = {}
        for domain_id, concept_id in (
            ("dom_partimento", "con_partimento"),
            ("dom_counterpoint", "con_counterpoint"),
            ("dom_solfeggio", "con_solfeggio"),
        ):
            self.store.create_concept(
                concept_id.replace("con_", "具体 "),
                concept_id=concept_id,
                domain_ids=[domain_id],
            )
            self.store.link_concepts(
                "con_pattern", concept_id, "trains_with", edge_id="edge_" + concept_id
            )
            self.concrete[domain_id] = concept_id
        # 结构关系与回顾关系：都不能成为同步策略。
        self.store.link_concepts("con_partimento", "con_pattern", "part_of")
        self.store.create_concept(
            "对比终止式", concept_id="con_contrast", domain_ids=["dom_solfeggio"]
        )
        self.store.link_concepts("con_pattern", "con_contrast", "related")
        self.policies = {}
        for domain_id in DOMAINS:
            policy = self.store.create_sync_policy(
                "pattern->%s" % domain_id,
                "domain",
                policy_id="pol_" + domain_id,
                relation="trains_with",
                target_domain_id=domain_id,
                weight=0.8,
            )
            self.policies[domain_id] = policy["policy_id"]

    def tearDown(self):
        self.tmp.cleanup()

    def assertKBError(self, code, fn, *args, **kwargs):
        with self.assertRaises(KBError) as ctx:
            fn(*args, **kwargs)
        self.assertEqual(ctx.exception.code, code, getattr(ctx.exception, "detail", None))


class DomainConceptEdgeTest(LearningScenario):
    def test_shared_concept_belongs_to_three_domains(self):
        concept = self.store.get_concept("con_pattern")
        self.assertEqual(
            sorted(item["domain_id"] for item in concept["domains"]), sorted(DOMAINS)
        )
        for domain_id in DOMAINS:
            self.assertIn(
                "con_pattern",
                [c["concept_id"] for c in self.store.list_concepts(domain_id)],
            )

    def test_independent_patterns_keep_independent_progress(self):
        self.store.record_training(
            "evt_partimento", "con_partimento", 0.3, "domain", domain_id="dom_partimento"
        )
        self.assertAlmostEqual(
            self.store.get_progress(
                "con_partimento", "domain", domain_id="dom_partimento"
            )["direct_score"],
            0.3,
        )
        # 同领域独立知识点与其它领域的同名概念都不受影响。
        self.assertIsNone(
            self.store.get_progress("con_pattern", "domain", domain_id="dom_partimento")[
                "direct_score"
            ]
        )
        self.assertIsNone(
            self.store.get_progress(
                "con_counterpoint", "domain", domain_id="dom_counterpoint"
            )["direct_score"]
        )

    def test_related_and_part_of_are_rejected_as_sync_relations(self):
        for relation in ("related", "part_of"):
            self.assertKBError(
                "bad_request",
                self.store.create_sync_policy,
                "非法策略",
                "shared",
                relation=relation,
            )

    def test_edge_validation_rejects_self_cycle_and_unknown_relation(self):
        self.assertKBError(
            "bad_request",
            self.store.link_concepts,
            "con_pattern",
            "con_pattern",
            "related",
        )
        self.assertKBError(
            "bad_request", self.store.link_concepts, "con_pattern", "con_pattern", "???"
        )
        # part_of 环：con_pattern -> con_partimento 已有 part_of，反向再连应被拒。
        self.assertKBError(
            "bad_request",
            self.store.link_concepts,
            "con_pattern",
            "con_partimento",
            "part_of",
        )
        # prerequisite 环同样拒绝；related 不参与环检测（只回顾）。
        self.store.link_concepts("con_pattern", "con_contrast", "related")
        self.store.link_concepts("con_contrast", "con_pattern", "related")

    def test_explicit_policy_only_propagates(self):
        # 不带 policy：只有 direct，不跨域。
        event = self.store.record_training(
            "evt_plain", "con_pattern", 0.4, "shared"
        )
        evidence = [
            (e["value_kind"], e["target_concept_id"])
            for e in event["effects"]
            if e["value_kind"] != "derived"
        ]
        self.assertEqual(evidence, [("direct", "con_pattern")])
        self.assertIsNone(
            self.store.get_progress(
                "con_partimento", "domain", domain_id="dom_partimento"
            )["transfer_score"]
        )

        # 显式带上一个策略：只有该域收到 transfer。
        event = self.store.record_training(
            "evt_one_policy",
            "con_pattern",
            0.2,
            "shared",
            policy_ids=[self.policies["dom_partimento"]],
        )
        transfers = [e for e in event["effects"] if e["value_kind"] == "transfer"]
        self.assertEqual([e["target_concept_id"] for e in transfers], ["con_partimento"])
        self.assertAlmostEqual(transfers[0]["after_score"], 0.16)
        self.assertIsNone(
            self.store.get_progress(
                "con_counterpoint", "domain", domain_id="dom_counterpoint"
            )["transfer_score"]
        )

    def test_disabled_policy_conflicts_without_writing(self):
        policy = self.store.create_sync_policy(
            "停用策略",
            "domain",
            policy_id="pol_disabled",
            relation="trains_with",
            target_domain_id="dom_solfeggio",
            enabled=False,
        )
        self.assertFalse(policy["enabled"])
        self.assertKBError(
            "conflict",
            self.store.record_training,
            "evt_disabled",
            "con_pattern",
            0.2,
            "shared",
            policy_ids=["pol_disabled"],
        )
        self.assertEqual(self.store.list_events(limit=100), [])
        self.assertIsNone(
            self.store.get_progress("con_pattern", "shared")["direct_score"]
        )

    def test_policy_without_matching_edge_warns_and_writes_nothing(self):
        # con_contrast 只有 related 边，trains_with 策略没有可作用目标。
        event = self.store.record_training(
            "evt_no_edge",
            "con_pattern",
            0.2,
            "shared",
            policy_ids=[self.policies["dom_solfeggio"]],
        )
        # pattern 对 solfeggio 有 trains_with 边，所以这里应成功；改用一个
        # 没有任何 trains_with 边的知识点验证 warning 分支。
        self.assertEqual(event["warnings"], [])
        solo = self.store.create_concept(
            "孤立知识点", concept_id="con_solo", domain_ids=["dom_solfeggio"]
        )
        event = self.store.record_training(
            "evt_solo", solo["concept_id"], 0.2, "shared",
            policy_ids=[self.policies["dom_solfeggio"]],
        )
        self.assertEqual(len(event["warnings"]), 1)
        self.assertIn("没有匹配", event["warnings"][0])
        self.assertIsNone(
            self.store.get_progress(
                "con_contrast", "shared"
            )["transfer_score"]
        )

    def test_domain_derived_progress_is_separate_from_direct_evidence(self):
        # 共享 pattern 训练：三域各自派生值更新，父领域汇总。
        self.store.record_training(
            "evt_shared",
            "con_pattern",
            0.5,
            "shared",
            policy_ids=list(self.policies.values()),
        )
        direct = self.store.get_progress("con_pattern", "shared")
        self.assertAlmostEqual(direct["direct_score"], 0.5)
        self.assertEqual(direct["transfer_score"], None)
        for domain_id in DOMAINS:
            progress = self.store.get_domain_progress(domain_id)
            self.assertTrue(progress["is_derived"])
            self.assertEqual(progress["sample_count"], 2)
            # pattern 的 shared 0.5 与具体知识点的 transfer 0.4 取均值。
            self.assertAlmostEqual(progress["derived_score"], 0.45)
            self.assertEqual(progress["formula_version"], "domain-mean-effective-v1")
        parent = self.store.get_domain_progress("dom_baroque")
        self.assertEqual(parent["sample_count"], 6)
        self.assertAlmostEqual(parent["derived_score"], 0.45)

    def test_domain_rollup_follows_shared_scope_without_domain_scope_rows(self):
        solo = self.store.create_concept(
            "纯共享 pattern", concept_id="con_shared_only", domain_ids=["dom_solfeggio"]
        )
        self.store.record_training(
            "evt_shared_only", solo["concept_id"], 0.5, "shared"
        )
        self.assertIsNone(
            self.store.get_progress(
                solo["concept_id"], "domain", domain_id="dom_solfeggio"
            )["direct_score"]
        )
        self.assertAlmostEqual(
            self.store.get_domain_progress("dom_solfeggio")["derived_score"], 0.5
        )
        self.assertAlmostEqual(
            self.store.get_domain_progress("dom_baroque")["derived_score"], 0.5
        )


class GraphAndResumeTest(LearningScenario):
    def test_graph_dto_edges_types_and_direction(self):
        out = self.store.graph(
            root_concept_id="con_pattern", depth=1, direction="out"
        )
        self.assertEqual(out["root_concept_id"], "con_pattern")
        self.assertFalse(out["truncated"])
        self.assertEqual(
            {node["id"] for node in out["nodes"]},
            {
                "con_pattern",
                "con_partimento",
                "con_counterpoint",
                "con_solfeggio",
                "con_contrast",
            },
        )
        # edges 是可见节点集合的导出边（按 relation_types 过滤），因此也包含
        # con_partimento -> con_pattern 这条结构边，而不仅是遍历方向上的边。
        self.assertEqual(
            {edge["type"] for edge in out["edges"]},
            {"trains_with", "related", "part_of"},
        )
        self.assertEqual(len(out["edges"]), 5)

        only_part_of = self.store.graph(
            root_concept_id="con_pattern",
            depth=2,
            direction="out",
            relation_types=["part_of"],
        )
        self.assertEqual(only_part_of["edges"], [])

        inbound = self.store.graph(
            root_concept_id="con_partimento", depth=1, direction="in"
        )
        self.assertEqual(
            {node["id"] for node in inbound["nodes"]},
            {"con_partimento", "con_pattern"},
        )
        self.assertEqual(
            {(e["source"], e["target"], e["type"]) for e in inbound["edges"]},
            {("con_pattern", "con_partimento", "trains_with"),
             ("con_partimento", "con_pattern", "part_of")},
        )

    def test_domain_graph_and_truncation(self):
        graph = self.store.graph(domain_id="dom_solfeggio", depth=1)
        self.assertIn("con_solfeggio", {node["id"] for node in graph["nodes"]})
        self.assertIn("con_pattern", {node["id"] for node in graph["nodes"]})
        node = next(n for n in graph["nodes"] if n["id"] == "con_pattern")
        self.assertIn("progress", node)
        # domain_progress 覆盖节点直接所属领域；父领域汇总用 get_domain_progress 查。
        self.assertEqual(
            {item["domain_id"] for item in graph["domain_progress"]},
            {"dom_solfeggio", "dom_counterpoint", "dom_partimento"},
        )
        self.assertTrue(
            all(item["is_derived"] for item in graph["domain_progress"])
        )

        # 小图预算：domain 根超过 max_nodes 时必须截断且保持有界。
        for index in range(5):
            self.store.create_concept(
                "成员 %d" % index,
                concept_id="con_tiny_%d" % index,
                domain_ids=["dom_baroque"],
            )
        tiny = self.store.graph(domain_id="dom_baroque", max_nodes=2)
        self.assertTrue(tiny["truncated"])
        self.assertEqual(len(tiny["nodes"]), 2)

    def test_line_state_revision_and_resume(self):
        line = self.store.upsert_line_state(
            "line_a",
            current_concept_id="con_partimento",
            current_domain_id="dom_partimento",
            current_position={"page": 12},
        )
        self.assertEqual(line["rev"], 1)
        self.assertKBError(
            "conflict",
            self.store.upsert_line_state,
            "line_a",
            status="paused",
            expected_rev=0,
        )
        line = self.store.upsert_line_state(
            "line_a", status="paused", expected_rev=1
        )
        self.assertEqual(line["rev"], 2)
        self.assertEqual(line["status"], "paused")
        self.assertKBError(
            "bad_request", self.store.upsert_line_state, "line_a", status="bogus"
        )
        self.assertKBError(
            "bad_request",
            self.store.upsert_line_state,
            "line_a",
            current_concept_id="con_solfeggio",
            current_domain_id="dom_partimento",
        )

        # 续学摘要：current、进度、图与最近事件。
        self.store.record_training(
            "evt_resume",
            "con_partimento",
            0.3,
            "line",
            domain_id="dom_partimento",
            line_id="line_a",
        )
        summary = self.store.resume_summary(line_id="line_a")
        self.assertEqual(summary["status"], "ok")
        self.assertEqual(summary["line"]["line_id"], "line_a")
        self.assertEqual(summary["current_concept"]["concept_id"], "con_partimento")
        self.assertEqual(summary["current_domain"]["domain_id"], "dom_partimento")
        self.assertEqual(summary["recent_events"][0]["event_id"], "evt_resume")
        self.assertTrue(summary["progress"])
        self.assertIsNotNone(summary["graph"])

        self.store.bind_session("sess_a", "line_a", "ws_a")
        by_session = self.store.resume_summary(session_id="sess_a")
        self.assertEqual(by_session["line"]["line_id"], "line_a")
        by_workspace = self.store.resume_summary(workspace_id="ws_a")
        self.assertEqual(by_workspace["line"]["line_id"], "line_a")

    def test_resume_reports_ambiguity_instead_of_picking_first(self):
        self.store.upsert_line_state("line_a", current_concept_id="con_partimento")
        self.store.upsert_line_state("line_b", current_concept_id="con_solfeggio")
        summary = self.store.resume_summary()
        self.assertEqual(summary["status"], "ambiguous")
        self.assertEqual(
            {item["line_id"] for item in summary["candidates"]},
            {"line_a", "line_b"},
        )
        self.store.upsert_line_state("line_b", status="done")
        summary = self.store.resume_summary()
        self.assertEqual(summary["status"], "ok")
        self.assertEqual(summary["line"]["line_id"], "line_a")


if __name__ == "__main__":
    unittest.main(verbosity=2)
