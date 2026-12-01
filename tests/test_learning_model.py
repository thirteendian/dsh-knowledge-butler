#!/usr/bin/env python3
"""原子训练事件自测：同事务、event_id 幂等、失败回滚、撤销审计、旧线迁移。

纯标准库 + 临时目录；不启动 daemon、不碰真实仓库、不测 OCR。
用法：python3 tests/test_learning_model.py
"""

import copy
import os
import sqlite3
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

from kb.errors import KBError  # noqa: E402
from kb.learning_store import LearningStore  # noqa: E402

DOMAINS = ("dom_partimento", "dom_counterpoint", "dom_solfeggio")


class Scenario(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kb-learning-model-")
        self.store = LearningStore(self.tmp.name)
        self.store.create_domain("巴洛克即兴", domain_id="dom_baroque")
        for domain_id in DOMAINS:
            self.store.create_domain(domain_id, domain_id=domain_id, parent_id="dom_baroque")
        self.store.create_concept(
            "终止式 practical pattern",
            concept_id="con_pattern",
            kind="pattern",
            domain_ids=list(DOMAINS),
        )
        self.policies = []
        for domain_id, concept_id in (
            ("dom_partimento", "con_partimento"),
            ("dom_counterpoint", "con_counterpoint"),
            ("dom_solfeggio", "con_solfeggio"),
        ):
            self.store.create_concept(concept_id, concept_id=concept_id, domain_ids=[domain_id])
            self.store.link_concepts("con_pattern", concept_id, "trains_with")
            policy = self.store.create_sync_policy(
                "pattern->%s" % domain_id,
                "domain",
                policy_id="pol_" + domain_id,
                relation="trains_with",
                target_domain_id=domain_id,
                weight=0.8,
            )
            self.policies.append(policy["policy_id"])

    def tearDown(self):
        self.tmp.cleanup()

    def count_rows(self, table):
        conn = sqlite3.connect(self.store.path)
        try:
            return conn.execute("SELECT COUNT(*) FROM %s" % table).fetchone()[0]
        finally:
            conn.close()

    def assertKBError(self, code, fn, *args, **kwargs):
        with self.assertRaises(KBError) as ctx:
            fn(*args, **kwargs)
        self.assertEqual(ctx.exception.code, code, getattr(ctx.exception, "detail", None))


class AtomicTrainingTest(Scenario):
    def test_one_event_writes_direct_transfer_and_derived(self):
        event = self.store.record_training(
            "evt_all",
            "con_pattern",
            0.5,
            "shared",
            policy_ids=list(self.policies),
            evidence={"drill": "cadence realization"},
            metadata={"source": "test"},
        )
        kinds = [effect["value_kind"] for effect in event["effects"]]
        self.assertEqual(kinds.count("direct"), 1)
        self.assertEqual(kinds.count("transfer"), 3)
        self.assertEqual(kinds.count("derived"), 4)
        self.assertTrue(all(effect["event_id"] == "evt_all" for effect in event["effects"]))
        direct = next(e for e in event["effects"] if e["value_kind"] == "direct")
        self.assertIsNone(direct["before_score"])
        self.assertAlmostEqual(direct["after_score"], 0.5)
        self.assertAlmostEqual(direct["delta"], 0.5)
        self.assertEqual(event["source"]["scope_key"], "shared")
        self.assertEqual(event["evidence"]["drill"], "cadence realization")
        self.assertEqual(event["warnings"], [])
        # 同事件的事务写入完成后，事件、效果和进度都可读。
        self.assertEqual(self.store.get_event("evt_all")["event_id"], "evt_all")
        self.assertAlmostEqual(
            self.store.get_progress("con_pattern", "shared")["direct_score"], 0.5
        )
        self.assertAlmostEqual(
            self.store.get_progress(
                "con_counterpoint", "domain", domain_id="dom_counterpoint"
            )["transfer_score"],
            0.4,
        )
        self.assertEqual(self.count_rows("learning_event"), 1)

    def test_duplicate_event_is_idempotent(self):
        first = self.store.record_training(
            "evt_dup", "con_pattern", 0.5, "shared", policy_ids=list(self.policies)
        )
        revs = {
            row["concept_id"] + "|" + row["scope_key"]: row["rev"]
            for row in self.store.list_progress()
        }
        second = self.store.record_training(
            "evt_dup", "con_pattern", 0.5, "shared", policy_ids=list(self.policies)
        )
        self.assertTrue(second["idempotent"])
        self.assertFalse(first["idempotent"])
        self.assertEqual(
            [e["effect_id"] for e in first["effects"]],
            [e["effect_id"] for e in second["effects"]],
        )
        self.assertEqual(
            revs,
            {
                row["concept_id"] + "|" + row["scope_key"]: row["rev"]
                for row in self.store.list_progress()
            },
        )
        self.assertEqual(self.count_rows("learning_event"), 1)

    def test_reused_event_id_with_different_payload_conflicts(self):
        self.store.record_training(
            "evt_conflict", "con_pattern", 0.2, "shared", policy_ids=list(self.policies)
        )
        before = self.store.get_progress("con_pattern", "shared")
        self.assertKBError(
            "conflict",
            self.store.record_training,
            "evt_conflict",
            "con_pattern",
            0.4,
            "shared",
            policy_ids=list(self.policies),
        )
        after = self.store.get_progress("con_pattern", "shared")
        self.assertEqual(before["direct_score"], after["direct_score"])
        self.assertEqual(before["rev"], after["rev"])
        self.assertEqual(self.count_rows("learning_event"), 1)

    def test_invalid_policy_fails_before_event_is_written(self):
        self.assertKBError(
            "not_found",
            self.store.record_training,
            "evt_missing_policy",
            "con_pattern",
            0.2,
            "shared",
            policy_ids=["pol_missing"],
        )
        self.assertEqual(self.count_rows("learning_event"), 0)
        self.assertIsNone(
            self.store.get_progress("con_pattern", "shared")["direct_score"]
        )

    def test_mid_effect_failure_rolls_back_event_effects_and_progress(self):
        original = self.store._apply_effect
        calls = {"count": 0}

        def flaky(conn, event_id, spec, occurred_at):
            calls["count"] += 1
            if calls["count"] == 2:
                raise RuntimeError("simulated disk failure")
            return original(conn, event_id, spec, occurred_at)

        self.store._apply_effect = flaky
        with self.assertRaises(RuntimeError):
            self.store.record_training(
                "evt_broken", "con_pattern", 0.5, "shared",
                policy_ids=list(self.policies),
            )
        self.store._apply_effect = original

        self.assertEqual(self.count_rows("learning_event"), 0)
        self.assertEqual(self.count_rows("learning_effect"), 0)
        self.assertEqual(self.count_rows("learning_concept_progress"), 0)
        self.assertEqual(self.count_rows("learning_domain_progress"), 0)
        self.assertIsNone(
            self.store.get_progress("con_pattern", "shared")["direct_score"]
        )
        self.assertIsNone(
            self.store.get_progress(
                "con_partimento", "domain", domain_id="dom_partimento"
            )["transfer_score"]
        )
        self.assertIsNone(
            self.store.get_domain_progress("dom_partimento")["derived_score"]
        )


class RevertTest(Scenario):
    def test_revert_appends_compensating_event_and_is_auditable(self):
        self.store.record_training(
            "evt_origin",
            "con_pattern",
            0.6,
            "shared",
            policy_ids=list(self.policies),
            evidence={"drill": "cadence"},
        )
        revert = self.store.revert_training("evt_origin", "evt_revert", reason="录错了")
        self.assertEqual(revert["kind"], "revert")
        self.assertEqual(revert["reverses_event_id"], "evt_origin")
        self.assertEqual(revert["metadata"]["reverses_event_id"], "evt_origin")
        self.assertEqual(revert["evidence"]["reason"], "录错了")
        original = self.store.get_event("evt_origin")
        self.assertEqual(original["reversed_by"], "evt_revert")

        # 直接证据回到 0（不是删除历史），计数归零，派生值随重算恢复。
        direct = self.store.get_progress("con_pattern", "shared")
        self.assertAlmostEqual(direct["direct_score"], 0.0)
        self.assertEqual(direct["direct_events"], 0)
        transfer = self.store.get_progress(
            "con_counterpoint", "domain", domain_id="dom_counterpoint"
        )
        self.assertAlmostEqual(transfer["transfer_score"], 0.0)
        self.assertEqual(transfer["transfer_events"], 0)
        for domain_id in DOMAINS + ("dom_baroque",):
            progress = self.store.get_domain_progress(domain_id)
            self.assertAlmostEqual(progress["derived_score"], 0.0)
            self.assertEqual(progress["last_event_id"], "evt_revert")
        # 原事件与补偿事件都在，效果可追溯到 reverses_effect_id。
        self.assertEqual(self.count_rows("learning_event"), 2)
        reversed_effects = [e for e in revert["effects"] if e["reverses_effect_id"]]
        self.assertEqual(len(reversed_effects), 4)
        self.assertTrue(all(e["delta"] < 0 for e in reversed_effects))

    def test_revert_is_idempotent_and_double_revert_conflicts(self):
        self.store.record_training(
            "evt_origin", "con_pattern", 0.4, "shared", policy_ids=list(self.policies)
        )
        first = self.store.revert_training("evt_origin", "evt_revert", reason="撤销")
        second = self.store.revert_training("evt_origin", "evt_revert", reason="撤销")
        self.assertTrue(second["idempotent"])
        self.assertEqual(first["event_id"], second["event_id"])
        self.assertEqual(self.count_rows("learning_event"), 2)
        self.assertKBError(
            "conflict",
            self.store.revert_training,
            "evt_origin",
            "evt_revert_2",
        )

    def test_revert_rejects_reverting_a_revert(self):
        self.store.record_training(
            "evt_origin", "con_pattern", 0.2, "shared", policy_ids=list(self.policies)
        )
        self.store.revert_training("evt_origin", "evt_revert")
        self.assertKBError(
            "bad_request", self.store.revert_training, "evt_revert", "evt_revert_2"
        )

    def test_revert_unknown_event(self):
        self.assertKBError(
            "not_found", self.store.revert_training, "evt_missing", "evt_revert"
        )


class LegacyMigrationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kb-learning-legacy-")
        self.store = LearningStore(self.tmp.name)
        self.store.create_domain("Partimento", domain_id="dom_partimento")
        self.line = {
            "line_id": "line_legacy",
            "status": "active",
            "mastered": [
                "Cadence",
                {"topic": "  cadence  "},
                {"note_id": "note_1", "topic": "Cadence 笔记"},
            ],
            "review_queue": [{"topic": "Partimento cadence"}],
            "open_questions": [{"question": "如何实现终止式？"}],
            "next_actions": [{"action": "练习终止式"}],
        }

    def tearDown(self):
        self.tmp.cleanup()

    def test_legacy_line_migration_is_idempotent_and_deterministic(self):
        source = copy.deepcopy(self.line)
        first = self.store.migrate_legacy_line(self.line, "dom_partimento")
        # 3 个 mastered 中 "Cadence" 与 "  cadence  " 规范化后同身份，只建一次。
        self.assertEqual(len(first["items"]), 5)
        # 两个 mastered 知识点（文本身份与 note_id 身份各一）各产生一条迁移事件。
        self.assertEqual(len(first["events"]), 2)
        self.assertTrue(all(item["created"] for item in first["items"]))
        mastered = first["items"][0]
        self.assertEqual(mastered["field"], "topic")
        self.assertEqual(mastered["text"], "Cadence")
        # 迁移事件直接把该知识点标成 1.0，并可在事件列表里审计。
        self.assertAlmostEqual(
            self.store.get_progress(
                mastered["concept_id"], "domain", domain_id="dom_partimento"
            )["direct_score"],
            1.0,
        )
        self.assertEqual(
            {event["kind"] for event in self.store.list_events(limit=100)},
            {"legacy_mastered"},
        )
        # 旧数据只读：迁移不修改调用方对象。
        self.assertEqual(self.line, source)

        second = self.store.migrate_legacy_line(self.line, "dom_partimento")
        self.assertEqual(
            [item["concept_id"] for item in first["items"]],
            [item["concept_id"] for item in second["items"]],
        )
        self.assertTrue(all(not item["created"] for item in second["items"]))
        self.assertEqual(
            first["items"][0]["event_id"], second["items"][0]["event_id"]
        )
        self.assertTrue(second["items"][0]["event_idempotent"])
        self.assertEqual(len(self.store.list_events(limit=100)), 2)
        self.assertEqual(
            self.store.get_progress(
                mastered["concept_id"], "domain", domain_id="dom_partimento"
            )["direct_score"],
            1.0,
        )

        # 另一台机器/另一个库对同一旧线得到同一稳定 ID。
        other_tmp = tempfile.TemporaryDirectory(prefix="kb-learning-legacy-2-")
        try:
            other = LearningStore(other_tmp.name)
            other.create_domain("Partimento", domain_id="dom_partimento")
            migrated = other.migrate_legacy_line(self.line, "dom_partimento")
            self.assertEqual(
                [item["concept_id"] for item in first["items"]],
                [item["concept_id"] for item in migrated["items"]],
            )
            self.assertEqual(
                first["items"][0]["event_id"], migrated["items"][0]["event_id"]
            )
        finally:
            other_tmp.cleanup()

    def test_legacy_identity_normalizes_unicode_and_whitespace(self):
        line = {
            "line_id": "line_norm",
            "mastered": ["Ｃａｄｅｎｃｅ", "  cadence  "],
        }
        result = self.store.migrate_legacy_line(line, "dom_partimento")
        self.assertEqual(len(result["items"]), 1)
        identity = result["items"][0]["identity"]
        self.assertEqual(identity, "text:cadence")

    def test_legacy_note_id_identity_wins_over_text(self):
        line = {
            "line_id": "line_note",
            "mastered": [
                {"note_id": "note_1", "topic": "A"},
                {"note_id": "note_1", "topic": "A 改写"},
            ],
        }
        result = self.store.migrate_legacy_line(line, "dom_partimento")
        self.assertEqual(len(result["items"]), 1)
        self.assertEqual(result["items"][0]["identity"], "note:note_1")

    def test_legacy_migration_validation(self):
        with self.assertRaises(KBError) as ctx:
            self.store.migrate_legacy_items("not-a-list", "dom_partimento")
        self.assertEqual(ctx.exception.code, "bad_request")
        with self.assertRaises(KBError) as ctx:
            self.store.migrate_legacy_line(self.line, "dom_missing")
        self.assertEqual(ctx.exception.code, "not_found")
        with self.assertRaises(KBError) as ctx:
            self.store.migrate_legacy_line({"mastered": []}, "dom_partimento")
        self.assertEqual(ctx.exception.code, "bad_request")


if __name__ == "__main__":
    unittest.main(verbosity=2)
