#!/usr/bin/env python3
"""跨库检索契约：状态分层、空库不污染、rerank 配置规范化。

这些用例跑在临时目录 + 内存外 SQLite 上，不碰真实知识库。覆盖：

1. target=all 合并时，空 notes 的 no_match 不得污染成功返回的 sources 降级条；
   空 sources 的 no_match 同样不得污染 notes；
2. 真实的部分失败（notes_index_missing / rerank / no-embedding）仍要保留，
   并在 section_status 里分别标注 sources / notes；
3. 只有两边都没有命中时，才在全局 degraded 里出现 no_match；
4. rerank.enabled 的类型：字符串 "false" 不得被 bool() 当真，
   patch 写入前严格校验，历史脏数据读出来也要规范化。
"""

from __future__ import annotations

import os
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server.kb import ingest  # noqa: E402
from server.kb import service as service_mod  # noqa: E402
from server.kb import store as store_mod  # noqa: E402
from server.kb.errors import KBError  # noqa: E402


def _hit(score, slug="C011", page=1, collection="baroque"):
    return {
        "slug": slug,
        "doc_id": "doc-%s" % slug,
        "title": "资料 %s" % slug,
        "page": page,
        "score": score,
        "collection": collection,
    }


class MergeStatusTest(unittest.TestCase):
    """_merge_search_results 只做纯数据合并，不起 daemon、不连网。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.svc = service_mod.Service(self.tmp.name)
        self.addCleanup(self.svc.close)

    def _merge(self, sources, notes, k=6):
        return self.svc._merge_search_results(sources, notes, k)

    def test_empty_notes_do_not_pollute_successful_sources(self):
        data = self._merge(
            {"results": [_hit(0.93)], "degraded": ["no-embedding"]},
            {"results": [], "degraded": ["no_match"]},
        )
        self.assertEqual(len(data["results"]), 1)
        # 空笔记的 no_match 不能混进 sources 的降级条
        self.assertEqual(data["degraded"], ["no-embedding"])
        self.assertEqual(data["section_status"]["sources"]["state"], "ok")
        self.assertEqual(data["section_status"]["sources"]["count"], 1)
        self.assertEqual(data["section_status"]["notes"]["state"], "no_match")
        self.assertEqual(data["section_status"]["notes"]["count"], 0)
        self.assertEqual(data["sections"]["notes"], [])

    def test_empty_sources_do_not_pollute_successful_notes(self):
        data = self._merge(
            {"results": [], "degraded": ["no_match"]},
            {"results": [{"slug": "n1", "score": 0.8}], "degraded": []},
        )
        self.assertEqual(len(data["results"]), 1)
        self.assertEqual(data["degraded"], [])
        self.assertEqual(data["section_status"]["sources"]["state"], "no_match")
        self.assertEqual(data["section_status"]["notes"]["state"], "ok")
        self.assertEqual(data["section_status"]["notes"]["count"], 1)

    def test_partial_failure_is_kept_and_reported_per_section(self):
        data = self._merge(
            {"results": [_hit(0.7)], "degraded": ["no-embedding", "rerank"]},
            {"results": [], "degraded": ["notes_index_missing"]},
        )
        self.assertIn("no-embedding", data["degraded"])
        self.assertIn("rerank", data["degraded"])
        self.assertIn("notes_index_missing", data["degraded"])
        self.assertNotIn("no_match", data["degraded"])
        self.assertEqual(data["section_status"]["sources"]["state"], "ok")
        self.assertEqual(data["section_status"]["notes"]["state"], "error")
        self.assertEqual(
            data["section_status"]["notes"]["degraded"], ["notes_index_missing"]
        )

    def test_only_nothing_found_marks_no_match(self):
        data = self._merge(
            {"results": [], "degraded": ["no_match"]},
            {"results": [], "degraded": ["no_match"]},
        )
        self.assertEqual(data["results"], [])
        self.assertEqual(data["degraded"], ["no_match"])
        self.assertEqual(data["section_status"]["sources"]["state"], "no_match")
        self.assertEqual(data["section_status"]["notes"]["state"], "no_match")

    def test_no_results_keeps_no_match_and_real_flags(self):
        # 整次检索没有任何结果时，「no_match」是结论，必须与真实降级并列保留。
        data = self._merge(
            {"results": [], "degraded": ["no-embedding"]},
            {"results": [], "degraded": ["no_match"]},
        )
        self.assertEqual(data["degraded"], ["no-embedding", "no_match"])

    def test_note_quota_and_interleave(self):
        data = self._merge(
            {"results": [_hit(1 - i * 0.01, slug="S%d" % i) for i in range(6)]},
            {
                "results": [{"slug": "n%d" % i, "score": 0.5} for i in range(4)],
                "degraded": [],
            },
            k=6,
        )
        self.assertEqual(len(data["results"]), 6)
        # k=6 → 笔记配额 1 条，其余用资料补满
        self.assertEqual(data["section_status"]["notes"]["used"], 1)
        self.assertEqual(len(data["sections"]["notes"]), 1)
        self.assertEqual(len(data["sections"]["sources"]), 5)


class RerankConfigTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.svc = service_mod.Service(os.path.join(self.tmp.name, "rt"))
        self.addCleanup(self.svc.close)
        self.store_path = os.path.join(self.tmp.name, "kb")
        created = self.svc.create_store(
            self.store_path,
            name="跨库测试库",
            collections=["baroque", "latin"],
        )
        self.store_id = created["store_id"]
        self.store = store_mod.Store.open(self.store_path)

    def test_strict_bool_rejects_garbage(self):
        with self.assertRaises(KBError) as ctx:
            service_mod._strict_bool("maybe", "rerank.enabled")
        self.assertEqual(ctx.exception.code, "bad_request")
        self.assertFalse(service_mod._strict_bool("false"))
        self.assertFalse(service_mod._strict_bool("0"))
        self.assertFalse(service_mod._strict_bool(0))
        self.assertTrue(service_mod._strict_bool("TRUE"))
        self.assertTrue(service_mod._strict_bool(1))

    def test_patch_writes_normalized_bool(self):
        data = self.svc.patch_collection(
            "baroque", self.store_id, {"rerank": {"enabled": "false"}}
        )
        # 返回摘要与落盘 meta 都必须是真布尔，不能留字符串
        self.assertIs(data["rerank"]["enabled"], False)
        col = store_mod.Store.open(self.store_path).get_collection("baroque")
        self.assertIs(col.meta["rerank"]["enabled"], False)
        self.assertFalse(col.rerank["enabled"])

    def test_patch_rejects_bad_rerank_types(self):
        with self.assertRaises(KBError) as ctx:
            self.svc.patch_collection(
                "baroque", self.store_id, {"rerank": {"enabled": "maybe"}}
            )
        self.assertEqual(ctx.exception.code, "bad_request")
        with self.assertRaises(KBError) as ctx:
            self.svc.patch_collection(
                "baroque", self.store_id, {"rerank": {"provider": 3}}
            )
        self.assertEqual(ctx.exception.code, "bad_request")

    def test_legacy_string_false_reads_as_disabled(self):
        # 模拟旧版本写进 meta 的脏数据：读侧必须当成关闭，而不是 bool("false")=True
        col = self.store.get_collection("latin")
        col.meta["rerank"] = {"enabled": "false"}
        col.write_meta()
        col.reload()
        resolved = self.svc.resolve_collection(self.store, "latin")
        self.assertIs(resolved.meta["rerank"]["enabled"], False)
        self.assertFalse(resolved.rerank["enabled"])

    def test_global_notes_legacy_string_false(self):
        self.svc.global_notes.rerank = {"enabled": "false"}
        self.svc._normalize_global_notes_rerank()
        self.assertIs(self.svc.global_notes.rerank["enabled"], False)


class SearchEndToEndTest(unittest.TestCase):
    """真的走 service.search(target=all)，确认空库不污染且诊断分层。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.svc = service_mod.Service(os.path.join(self.tmp.name, "rt"))
        self.addCleanup(self.svc.close)
        self.store_path = os.path.join(self.tmp.name, "kb")
        created = self.svc.create_store(
            self.store_path,
            name="跨库检索库",
            collections=["baroque", "latin"],
        )
        self.store_id = created["store_id"]
        self.store = store_mod.Store.open(self.store_path)
        baroque = self.store.get_collection("baroque")
        ingest.ingest_upload(
            baroque,
            "cadence.md",
            "# 终止式\n\ncadence 终止式是巴洛克音乐的核心语汇。\n".encode("utf-8"),
            provider=None,
        )

    def test_successful_baroque_with_empty_latin_and_notes(self):
        data = self.svc.search(
            self.store.store_id, "baroque", "cadence", k=6, mode="keyword", target="all"
        )
        self.assertTrue(data["results"])
        self.assertNotIn("no_match", data["degraded"])
        self.assertEqual(data["section_status"]["sources"]["state"], "ok")
        # 没有笔记时 notes 是空 lane，不能把整体判成失败
        self.assertIn(
            data["section_status"]["notes"]["state"], ("no_match", "error")
        )

    def test_empty_collection_reports_no_match_per_section(self):
        data = self.svc.search(
            self.store.store_id, "latin", "cadence", k=6, mode="keyword", target="all"
        )
        self.assertEqual(data["results"], [])
        self.assertEqual(data["degraded"], ["no_match"])
        self.assertEqual(data["section_status"]["sources"]["state"], "no_match")
        self.assertEqual(data["section_status"]["notes"]["state"], "no_match")


if __name__ == "__main__":
    unittest.main(verbosity=2)
