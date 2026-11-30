#!/usr/bin/env python3
"""笔记检索/写入/链接/claim 的回归与金标用例（P0–P3）。

这些用例直接跑 GlobalNotes，不依赖 daemon；目标是把这次修复的
行为固定下来：
- 中文 bigram 查询能命中，不再只按空白切词；
- 每个词不再只取最新 40 条，老笔记不会被永久丢弃；
- chunk uid 在未改内容时稳定，正文变化后才换；
- PATCH 能改 title/tags/status/sources；
- status 默认过滤，include_inactive 才带出；
- source→notes 反查；
- [[slug]] 链接与一跳扩展；
- claim 的 domain/slot 唯一键与跨域隔离。
"""

from __future__ import annotations

import os
import tempfile
import unittest

import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server.kb import global_notes as gn_mod  # noqa: E402


class NotesEvalTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.gn = gn_mod.GlobalNotes(self.tmp.name)
        self.gn.ensure()

    def tearDown(self):
        self.gn.close()
        self.tmp.cleanup()

    def _create(self, title, body, **kwargs):
        return self.gn.create_note(title, body, **kwargs)

    def _chunk_uids(self, note_id):
        rows = self.gn.db.chunks_for_doc(note_id)
        return [row["uid"] for row in rows if row.get("uid")]

    def test_chinese_query_uses_bigrams(self):
        self._create(
            "半终止的 4-3 延留怎么处理",
            "半终止处 4-3 延留应解决到三音，避免平行五度。",
        )
        data = self.gn.search("半终止的4-3延留怎么处理", k=6)
        self.assertTrue(data["results"], data)
        hit = data["results"][0]
        self.assertEqual(hit["index"], "notes")
        self.assertIn("半终止", hit["title"] + hit["snippet"])

    def test_title_is_indexed_even_when_body_is_empty(self):
        note = self._create("只有标题的延留问题", "")
        data = self.gn.search("延留问题", k=6)
        self.assertTrue(data["results"])
        self.assertEqual(data["results"][0]["doc_id"], note["note_id"])

    def test_old_note_is_not_dropped_by_per_term_limit(self):
        target = self._create("旧笔记", "这里有一个独角兽标记。")
        for i in range(45):
            self._create("填充笔记 %02d" % i, "普通的和声练习 %02d。" % i)
        data = self.gn.search("独角兽", k=6)
        ids = [hit["doc_id"] for hit in data["results"]]
        self.assertIn(target["note_id"], ids, ids)

    def test_chunk_uid_is_stable_when_body_is_unchanged(self):
        note = self._create("稳定 uid", "第一段。\n\n第二段。")
        before = self._chunk_uids(note["note_id"])
        self.assertTrue(before)
        got = self.gn.get_chunk(before[0])
        self.assertEqual(got["chunk_uid"], before[0])
        self.gn.rebuild(vectors=False)
        after = self._chunk_uids(note["note_id"])
        self.assertEqual(before, after)

    def test_patch_updates_title_tags_status_and_sources(self):
        note = self._create(
            "原题",
            "正文 [[C012#p12]]。",
            tags=["old"],
            sources=["C011#p49"],
        )
        body = self.gn.get_note(note["note_id"])
        self.assertIn("C011#p49", body["sources"])
        self.assertIn("C012#p12", body["sources"])

        updated = self.gn.update_note(
            note["note_id"],
            base_rev=body["rev"],
            title="新题",
            tags=["new", "harmony"],
            status="superseded",
            sources=["C013#p3"],
        )
        self.assertEqual(updated["rev"], body["rev"] + 1)
        got = self.gn.get_note(note["note_id"])
        self.assertEqual(got["title"], "新题")
        self.assertEqual(got["tags"], ["new", "harmony"])
        self.assertEqual(got["status"], "superseded")
        self.assertIn("C013#p3", got["sources"])
        self.assertNotIn("C011#p49", got["sources"])

    def test_status_default_filter_and_include_inactive(self):
        active = self._create("活跃笔记", "active")
        old = self._create("旧结论", "old", status="superseded")
        default = self.gn.list_notes()
        ids = [row["note_id"] for row in default[0]]
        self.assertIn(active["note_id"], ids)
        self.assertNotIn(old["note_id"], ids)
        all_rows = self.gn.list_notes(include_inactive=True)
        all_ids = [row["note_id"] for row in all_rows[0]]
        self.assertIn(old["note_id"], all_ids)
        self.gn.rebuild(vectors=False)
        self.assertEqual(self.gn.get_note(old["note_id"])["status"], "superseded")

        search = self.gn.search("旧结论", k=6)
        self.assertNotIn(old["note_id"], [hit["doc_id"] for hit in search["results"]])
        search_all = self.gn.search("旧结论", k=6, include_inactive=True)
        self.assertIn(old["note_id"], [hit["doc_id"] for hit in search_all["results"]])

    def test_notes_for_source_and_links(self):
        a = self._create("A", "引用 [[b-note]] 和 [[C011#p49]]。")
        b = self._create("b-note", "被引用的笔记。")
        # b 的 slug 是 b-note，A 的正文已经指向它；确认反查与 backlinks。
        a_data = self.gn.get_note(a["note_id"])
        self.assertTrue(any(link["slug"] == "b-note" for link in a_data["links"]))
        b_data = self.gn.get_note(b["note_id"])
        self.assertTrue(any(link["slug"] == a_data["slug"] for link in b_data["backlinks"]))
        rows = self.gn.notes_for_source("C011", 49)
        self.assertTrue(any(row["note_id"] == a["note_id"] for row in rows))

        expanded = self.gn.search("A", k=6, expand_links=True)
        self.assertIn(b["note_id"], [hit["doc_id"] for hit in expanded["results"]])

    def test_claim_domain_slot_and_contradiction(self):
        body_a = """```kb-claim
id: c1
domain: partimento
subject: cadence
predicate: resolves-to
object: tonic
status: active
confidence: 0.9
valid_from: 1700-01-01
```
"""
        body_b = """```kb-claim
id: c1
domain: partimento
subject: cadence
predicate: resolves-to
object: dominant
status: active
confidence: 0.8
valid_from: 1700-01-01
```
"""
        a = self._create("claim A", body_a)
        b = self._create("claim B", body_b)
        claims = self.gn.list_claims(domain="partimento")
        self.assertEqual(len(claims), 2)
        pairs = self.gn.contradictions(domain="partimento")
        self.assertTrue(pairs)
        self.assertEqual(len(self.gn.claim_coverage()), 3)

        # 不同 domain 的同一 slot 不应互相冲突。
        body_c = body_a.replace("domain: partimento", "domain: counterpoint")
        c = self._create("claim C", body_c)
        pairs_after = self.gn.contradictions(domain="partimento")
        self.assertEqual(len(pairs_after), len(pairs))
        self.assertNotIn(c["note_id"], [pair.get("note_id") for pair in pairs_after])

    def test_trash_restore(self):
        note = self._create("待删笔记", "正文")
        self.gn.delete_note(note["note_id"], base_rev=1)
        trash = self.gn.list_trash()
        self.assertTrue(trash)
        self.gn.restore_note(trash[0]["name"])
        got = self.gn.get_note(note["note_id"])
        self.assertEqual(got["title"], "待删笔记")

    def test_delete_removes_chunks_vectors_and_inbound_links(self):
        target = self._create("被删的笔记", "正文")
        source = self._create("引用者", "[[%s]]" % target["slug"])
        chunks = self.gn.db.chunks_for_doc(target["note_id"])
        self.assertTrue(chunks)
        for row in chunks:
            self.gn.db.put_vec(row["id"], 4, b"\x00" * 16)
        chunk_ids = [row["id"] for row in chunks]

        self.gn.delete_note(target["note_id"], base_rev=target["rev"])

        self.assertIsNone(self.gn.db.doc(target["note_id"]))
        self.assertFalse(self.gn.db.chunks_for_doc(target["note_id"]))
        remaining_vecs = {
            chunk_id for chunk_id, _blob in self.gn.db.vec_rows() if chunk_id in chunk_ids
        }
        self.assertEqual(remaining_vecs, set())
        with self.gn.db.connection() as conn:
            for chunk_id in chunk_ids:
                fts = conn.execute(
                    "SELECT COUNT(*) AS n FROM chunk_fts WHERE rowid=?", (chunk_id,)
                ).fetchone()["n"]
                self.assertEqual(fts, 0)
            sources = conn.execute(
                "SELECT COUNT(*) AS n FROM note_source WHERE note_id=?",
                (target["note_id"],),
            ).fetchone()["n"]
            self.assertEqual(sources, 0)
        self.assertIsNone(self.gn.db.note_row(target["note_id"]))
        outgoing = self.gn.get_note(source["note_id"])["links"]
        self.assertEqual(len(outgoing), 1)
        self.assertEqual(outgoing[0]["slug"], target["slug"])
        self.assertFalse(outgoing[0]["exists"])
        self.assertTrue(self.gn.list_trash())

    def test_import_dry_run_and_write(self):
        folder = os.path.join(self.tmp.name, "import-me")
        os.makedirs(folder)
        path = os.path.join(folder, "imported.md")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(
                "---\n"
                "id: n_imported\n"
                "title: 导入的笔记\n"
                "type: concept\n"
                "tags: [imported]\n"
                "status: active\n"
                "sources: [C011#p49]\n"
                "---\n\n"
                "导入正文 [[C012#p12]]。\n"
            )
        dry = self.gn.import_notes(folder, dry_run=True)
        self.assertTrue(dry["dry_run"])
        self.assertEqual(len(dry["imported"]), 1)
        self.assertFalse(self.gn.list_notes()[1])

        report = self.gn.import_notes(folder, dry_run=False)
        self.assertEqual(len(report["imported"]), 1)
        got = self.gn.get_note("n_imported")
        self.assertEqual(got["title"], "导入的笔记")
        self.assertEqual(got["sources"], ["C011#p49", "C012#p12"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
