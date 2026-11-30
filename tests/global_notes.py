"""全局笔记库：跨 store 合并、与资料库索引隔离、默认 drop。

不启动 daemon；直接验证 GlobalNotes + 两个 store 的 source 库。
"""

import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

from kb import global_notes, notes as legacy_notes, store as store_mod  # noqa: E402


class GlobalNotesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="kb-global-notes-")
        self.root = self.tmp.name
        self.runtime = os.path.join(self.root, "runtime")
        self.stores = []
        for name in ("store-a", "store-b"):
            path = os.path.join(self.root, name)
            store, _created = store_mod.create_store(path, name, ["partimento"])
            self.stores.append(store)

    def tearDown(self):
        self.tmp.cleanup()

    def test_notes_are_global_and_sources_stay_clean(self):
        g = global_notes.GlobalNotes(self.runtime).ensure()
        a = g.create_note("跨库笔记", "两个 store 共用这一条", tags=["global"])
        b = g.create_note("第二条", "仍然没有 collection")
        self.assertEqual(g.summary()["notes"], 2)
        self.assertEqual(len(g.list_notes()[0]), 2)

        # 旧 per-collection 笔记（测试数据）在 drop 时清掉，并不影响全局库。
        col = self.stores[0].collections()[0]
        legacy_notes.create_note(col, "旧测试笔记", "应该被 drop")
        self.assertEqual(col.db.counts()[1], 1)
        report = global_notes.drop_legacy_notes(self.stores)
        self.assertEqual(col.db.counts()[1], 0)
        self.assertEqual(g.summary()["notes"], 2)
        self.assertTrue(report)
        # 第二次 drop 幂等
        global_notes.drop_legacy_notes(self.stores)
        self.assertEqual(col.db.counts()[1], 0)

        # 两个 store 的笔记 API 看到的是同一组笔记。
        self.assertEqual(len(g.list_notes()[0]), 2)
        self.assertEqual(g.get_note(a["note_id"])["title"], "跨库笔记")
        self.assertEqual(g.get_note(b["note_id"])["title"], "第二条")

        # 清空只清全局笔记，source 行/资料索引不动。
        before = col.db.counts()
        g.reset(move_files=True)
        self.assertEqual(g.summary()["notes"], 0)
        self.assertEqual(col.db.counts()[0], before[0])

    def test_rebuild_from_md(self):
        g = global_notes.GlobalNotes(self.runtime).ensure()
        created = g.create_note("可从 md 重建", "正文")
        g.rebuild()
        self.assertEqual(g.summary()["notes"], 1)
        self.assertEqual(g.get_note(created["note_id"])["title"], "可从 md 重建")


if __name__ == "__main__":
    unittest.main(verbosity=2)
