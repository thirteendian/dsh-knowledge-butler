#!/usr/bin/env python3
"""note_claims 自测：claim 投影、坏块、证据、矛盾、覆盖。

纯标准库，临时内存 sqlite；不启动 daemon、不碰真实仓库。
用法：python3 tests/note_claims.py
"""

import json
import os
import sqlite3
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

from kb import note_claims  # noqa: E402

NOW = "2026-11-30T11:00:00+08:00"


def block(inner):
    return "```kb-claim\n" + inner.strip("\n") + "\n```\n"


class NoteClaimsTest(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.execute("PRAGMA foreign_keys=ON")
        self.conn.execute("CREATE TABLE doc (doc_id TEXT PRIMARY KEY, kind TEXT NOT NULL)")
        note_claims.ensure_schema(self.conn)
        note_claims.ensure_schema(self.conn)  # 幂等

    def tearDown(self):
        self.conn.close()

    def add_doc(self, doc_id, kind="note"):
        self.conn.execute("INSERT INTO doc (doc_id, kind) VALUES (?,?)", (doc_id, kind))

    def replace(self, note_id, body):
        report = note_claims.replace_claims(self.conn, note_id, body, NOW)
        self.assertIsInstance(report["claims"], int)
        return report

    def count(self, table):
        return self.conn.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]

    def test_rebuild_and_fields(self):
        self.add_doc("note_1")
        body = (
            "说明文字。\n\n"
            + block(
                """
id: c1
domain: partimento
subject: cadenza.half
predicate: resolution
object: 4-3 延留须在重拍解决
text: 半终止处的 4-3 延留须解决
status: active
confidence: 0.8
valid_from: 2026-01-01
valid_to: 2027-01-01
evidence: C011#p49
evidence: C012#p12
quote: 4-3 延留须解决
"""
            )
            + "\n"
            + block(
                """
domain: partimento
subject: cadence
predicate: type
object: half cadence
extra_note: 来自测试
evidence: C013#partimento.cadenza
"""
            )
        )

        report = self.replace("note_1", body)
        self.assertEqual(report, {"claims": 2, "evidence": 3, "errors": []})

        rows = note_claims.list_claims(self.conn)
        self.assertEqual(len(rows), 2)
        claim = note_claims.get_claim(self.conn, "note_1:c1")
        self.assertEqual(claim["local_id"], "c1")
        self.assertEqual(claim["domain"], "partimento")
        self.assertEqual(claim["slot"], "partimento.cadenza.half.resolution")
        self.assertEqual(claim["object"], "4-3 延留须在重拍解决")
        self.assertEqual(claim["text"], "半终止处的 4-3 延留须解决")
        self.assertEqual(claim["status"], "active")
        self.assertAlmostEqual(claim["confidence"], 0.8)
        self.assertEqual(claim["valid_from"], "2026-01-01")
        self.assertEqual(claim["valid_to"], "2027-01-01")
        self.assertEqual(claim["recorded_at"], NOW)
        self.assertEqual(claim["present"], 1)
        self.assertIsNone(claim["superseded_by"])
        self.assertEqual(len(claim["evidence"]), 2)
        self.assertEqual({item["page"] for item in claim["evidence"]}, {49, 12})
        self.assertEqual({item["slug"] for item in claim["evidence"]}, {"C011", "C012"})
        self.assertTrue(all(item["heading"] is None for item in claim["evidence"]))
        self.assertTrue(all(item["quote"] == "4-3 延留须解决" for item in claim["evidence"]))
        self.assertTrue(all(item["relation"] == "supports" for item in claim["evidence"]))
        self.assertTrue(all(item["anchor_status"] == "unverified" for item in claim["evidence"]))

        second = note_claims.get_claim(self.conn, "note_1:c2")
        self.assertEqual(second["status"], "proposed")
        self.assertIsNone(second["confidence"])
        self.assertEqual(second["slot"], "partimento.cadence.type")
        self.assertEqual(second["evidence"][0]["page"], None)
        self.assertEqual(second["evidence"][0]["heading"], "partimento.cadenza")
        meta = self.conn.execute(
            "SELECT meta_json FROM claim WHERE claim_id='note_1:c2'"
        ).fetchone()[0]
        self.assertEqual(json.loads(meta), {"extra_note": "来自测试"})

        # 过滤与检索
        self.assertEqual(len(note_claims.list_claims(self.conn, domain="partimento")), 2)
        self.assertEqual(len(note_claims.list_claims(self.conn, domain="其他")), 0)
        self.assertEqual(len(note_claims.list_claims(self.conn, status="active")), 1)
        self.assertEqual(len(note_claims.list_claims(self.conn, status=["active", "proposed"])), 2)
        self.assertEqual(
            [row["claim_id"] for row in note_claims.list_claims(self.conn, q="延留")],
            ["note_1:c1"],
        )
        self.assertEqual(
            [row["claim_id"] for row in note_claims.list_claims(self.conn, q="C012")],
            ["note_1:c1"],
        )
        self.assertEqual(
            [row["claim_id"] for row in note_claims.list_claims(self.conn, q="C013")],
            ["note_1:c2"],
        )
        self.assertEqual(len(note_claims.list_claims(self.conn, limit=1)), 1)

        # 正文重建：旧 claim 与证据被删干净
        report = self.replace("note_1", block("domain: d\nsubject: s\npredicate: p\nobject: o"))
        self.assertEqual(report, {"claims": 1, "evidence": 0, "errors": []})
        rebuilt = note_claims.get_claim(self.conn, "note_1:c1")
        self.assertEqual(rebuilt["object"], "o")
        self.assertEqual(rebuilt["evidence"], [])
        self.assertEqual(self.count("claim"), 1)
        self.assertEqual(self.count("claim_evidence"), 0)

        # 正文里没有块 → 清空投影
        self.assertEqual(
            self.replace("note_1", "没有 claim 的正文"),
            {"claims": 0, "evidence": 0, "errors": []},
        )
        self.assertEqual(self.count("claim"), 0)

    def test_bad_blocks_do_not_block_good_ones(self):
        self.add_doc("note_bad")
        body = (
            block("domain: d\nsubject: s\npredicate: p\nobject: ok")
            + block("domain: d\nsubject: s\npredicate: p")
            + block("domain: d\nsubject: s\npredicate: p\nobject: x\nconfidence: 1.5")
            + block("domain: d\nsubject: s\npredicate: p\nobject: y\nvalid_from: 2026-13-01")
            + block("domain: d\nsubject: s\npredicate: p\nobject: z\nstatus: impossible")
            + block("domain: d\nsubject: s\npredicate: p\nobject: m\ngarbage line")
        )
        report = self.replace("note_bad", body)
        self.assertEqual(report["claims"], 1)
        self.assertEqual(report["evidence"], 0)
        self.assertEqual(len(report["errors"]), 5)
        joined = "\n".join(report["errors"])
        self.assertIn("缺少 object", joined)
        self.assertIn("confidence", joined)
        self.assertIn("日期", joined)
        self.assertIn("status", joined)
        self.assertIn("无法解析", joined)
        self.assertIn("claim 块 2", joined)

        rows = note_claims.list_claims(self.conn)
        self.assertEqual([row["object"] for row in rows], ["ok"])

    def test_duplicate_and_default_local_ids(self):
        self.add_doc("note_dup")
        body = (
            block("id: c1\ndomain: d\nsubject: s\npredicate: p\nobject: A")
            + block("id: c1\ndomain: d\nsubject: s\npredicate: p\nobject: B")
        )
        report = self.replace("note_dup", body)
        self.assertEqual(report["claims"], 1)
        self.assertEqual(len(report["errors"]), 1)
        self.assertIn("local id 重复", report["errors"][0])
        self.assertIsNotNone(note_claims.get_claim(self.conn, "note_dup:c1"))
        self.assertEqual(self.count("claim"), 1)

        # 缺省 id 按出现顺序 c1、c2
        body = (
            block("domain: d\nsubject: s\npredicate: p\nobject: B")
            + block("domain: d\nsubject: s\npredicate: p\nobject: C")
        )
        report = self.replace("note_dup", body)
        self.assertEqual(report, {"claims": 2, "evidence": 0, "errors": []})
        self.assertEqual(
            [row["claim_id"] for row in note_claims.list_claims(self.conn)],
            ["note_dup:c1", "note_dup:c2"],
        )

    def test_evidence_page_heading_and_quote(self):
        self.add_doc("note_ev")
        body = block(
            """
domain: d
subject: s
predicate: p
object: o
evidence: C011#p49
evidence: C012#partimento.cadenza
evidence: C013
evidence: C011#p49
quote: q1
quote: q2
"""
        )
        report = self.replace("note_ev", body)
        self.assertEqual(report["claims"], 1)
        self.assertEqual(report["evidence"], 3)
        claim = note_claims.get_claim(self.conn, "note_ev:c1")
        evidence = claim["evidence"]
        self.assertEqual(
            [(item["slug"], item["page"], item["heading"], item["quote"]) for item in evidence],
            [
                ("C011", 49, None, "q1"),
                ("C012", None, "partimento.cadenza", "q2"),
                ("C013", None, None, None),
            ],
        )

        # 多个 evidence + 一个 quote：quote 应用到全部证据
        body = block(
            "domain: d\nsubject: s\npredicate: p\nobject: o2\n"
            "evidence: C011#p1\nevidence: C012#p2\nquote: 共同引文"
        )
        self.replace("note_ev", body)
        self.assertEqual(
            [item["quote"] for item in note_claims.get_claim(self.conn, "note_ev:c1")["evidence"]],
            ["共同引文", "共同引文"],
        )

        # 同一 slug 的重复锚点只留一条，不会撞证据表主键
        body = block(
            "domain: d\nsubject: s\npredicate: p\nobject: o4\n"
            "evidence: C011#headA\nevidence: C011#headB\nquote: q"
        )
        report = self.replace("note_ev", body)
        self.assertEqual(report["evidence"], 1)
        evidence = note_claims.get_claim(self.conn, "note_ev:c1")["evidence"]
        self.assertEqual([item["heading"] for item in evidence], ["headA"])

        # 非法证据（空 slug）整块跳过
        body = block("domain: d\nsubject: s\npredicate: p\nobject: o3\nevidence: #p9")
        report = self.replace("note_ev", body)
        self.assertEqual(report["claims"], 0)
        self.assertEqual(len(report["errors"]), 1)
        self.assertIn("slug", report["errors"][0].lower())

    def test_contradictions(self):
        self.add_doc("note_a")
        self.add_doc("note_b")

        def claim_body(obj, valid_from, valid_to, status="active", polarity=None):
            polarity_line = ""
            if polarity is not None:
                polarity_line = "polarity: %s\n" % polarity
            return block(
                "domain: partimento\nsubject: cadenza\npredicate: resolution\n"
                "object: %s\nstatus: %s\nvalid_from: %s\nvalid_to: %s\n%s"
                % (obj, status, valid_from, valid_to, polarity_line)
            )

        self.replace("note_a", claim_body("A", "2026-01-01", "2026-06-01"))
        self.replace("note_b", claim_body("B", "2026-06-02", "2026-12-31"))
        self.assertEqual(note_claims.contradictions(self.conn), [])

        # 有效期重叠 → 一对
        self.replace("note_b", claim_body("B", "2026-05-01", "2026-12-31"))
        pairs = note_claims.contradictions(self.conn)
        self.assertEqual(len(pairs), 1)
        self.assertEqual(pairs[0]["slot"], "partimento.cadenza.resolution")
        self.assertEqual(pairs[0]["left"]["claim_id"], "note_a:c1")
        self.assertEqual(pairs[0]["right"]["claim_id"], "note_b:c1")
        self.assertEqual(pairs[0]["left"]["evidence"], [])

        # 非 live 状态不参与
        self.replace("note_b", claim_body("B", "2026-05-01", "2026-12-31", status="refuted"))
        self.assertEqual(note_claims.contradictions(self.conn), [])
        self.replace("note_a", claim_body("A", "2026-01-01", None, status="archived"))
        self.replace("note_b", claim_body("B", None, None, status="active"))
        self.assertEqual(note_claims.contradictions(self.conn), [])

        # 无界有效期重叠
        self.replace("note_a", claim_body("A", "2026-01-01", None))
        self.assertEqual(len(note_claims.contradictions(self.conn)), 1)

        # 同一 object、相反极性也构成矛盾
        self.replace("note_b", claim_body("A", "2026-01-01", None, polarity=-1))
        pairs = note_claims.contradictions(self.conn)
        self.assertEqual(len(pairs), 1)
        self.assertNotEqual(
            pairs[0]["left"]["polarity"], pairs[0]["right"]["polarity"]
        )

        # domain 过滤
        self.assertEqual(len(note_claims.contradictions(self.conn, domain="partimento")), 1)
        self.assertEqual(note_claims.contradictions(self.conn, domain="其他"), [])

        # 不同 domain 即使 slot 字符串相同也不互相矛盾（SQL 必须同时比 domain）
        self.conn.execute(
            "INSERT INTO claim (claim_id, note_id, local_id, domain, subject, predicate,"
            " slot, object, status, recorded_at, present)"
            " VALUES ('manual:1','note_a','m','other','cadenza','resolution',"
            "'partimento.cadenza.resolution','C','active',?,1)",
            (NOW,),
        )
        pairs = note_claims.contradictions(self.conn)
        self.assertEqual(len(pairs), 1)
        self.assertNotIn(
            "manual:1", {pairs[0]["left"]["claim_id"], pairs[0]["right"]["claim_id"]}
        )

        # 同 domain、不同 slot 不比较
        self.conn.execute("UPDATE claim SET predicate='other' WHERE claim_id='manual:1'")
        self.replace("note_b", claim_body("B2", None, None))
        pairs = note_claims.contradictions(self.conn)
        self.assertEqual(len(pairs), 1)

    def test_coverage(self):
        self.add_doc("note_a")
        self.add_doc("note_b")
        self.add_doc("src_1", kind="source")
        self.replace(
            "note_a",
            block("domain: d1\nsubject: s1\npredicate: p1\nobject: o1")
            + block("domain: d1\nsubject: s2\npredicate: p2\nobject: o2")
            + block("domain: d2\nsubject: s3\npredicate: p3\nobject: o3"),
        )
        self.assertEqual(
            note_claims.coverage(self.conn),
            {"slots": 3, "claims": 3, "notes_without_claims": ["note_b"]},
        )
        self.assertEqual(
            note_claims.coverage(self.conn, domain="d1"),
            {"slots": 2, "claims": 2, "notes_without_claims": ["note_b"]},
        )
        self.assertEqual(
            note_claims.coverage(self.conn, domain="nope"),
            {"slots": 0, "claims": 0, "notes_without_claims": ["note_a", "note_b"]},
        )

    def test_delete_doc_cascades(self):
        self.add_doc("note_fk")
        self.replace(
            "note_fk",
            block(
                "domain: d\nsubject: s\npredicate: p\nobject: o\n"
                "evidence: C011#p4\nquote: 引文"
            ),
        )
        self.assertEqual(self.count("claim"), 1)
        self.assertEqual(self.count("claim_evidence"), 1)
        self.conn.execute("DELETE FROM doc WHERE doc_id='note_fk'")
        self.assertEqual(self.count("claim"), 0)
        self.assertEqual(self.count("claim_evidence"), 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
