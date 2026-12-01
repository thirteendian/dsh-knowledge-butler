#!/usr/bin/env python3
"""检索契约回归：把「不许假装成功」的几条硬约定钉下来。

覆盖前任审计发现的四类缺陷，全部在隔离的临时目录 + 内存外 SQLite 里跑，
不碰真实知识库、不调用真实 embedding/rerank 服务（FakeProvider）：

1. 部分失败不得报成功：upload / backfill / reindex 的 embed 失败后
   index_status 必须是 stale，向量状态不得是 ok；
2. 混合维度不得被当成 ok：vec 表里出现 4 维和 8 维时
   vector_stats / doc_vector_stats / summary 都要报 dim_mismatch；补算后修复；
3. 向量召回必须服从 target / 学习线 / 笔记生命周期：source 与 note 都很像时
   不能越界召回，refuted 笔记不得出现，且 50 条高分笔记不能把资料挤出 Top-40；
4. 相似度阈值与空 terms：零/负/低于阈值的点积不得归一成 score=1；
   单字中文（terms 为空）在 mode="vector" 仍要检索，只有 keyword 才 no_match；
5. rerank 开关与配置真生效：enabled=False 一次都不调用；model/base_url 传到 provider。
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import sys
import tempfile
import unittest
import unittest.mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server.kb import embed as embed_mod  # noqa: E402
from server.kb import global_notes as gn_mod  # noqa: E402
from server.kb import ingest  # noqa: E402
from server.kb import lines as lines_mod  # noqa: E402
from server.kb import notes as notes_mod  # noqa: E402
from server.kb import search as search_mod  # noqa: E402
from server.kb import store as store_mod  # noqa: E402
from server.kb import vector_math  # noqa: E402

DIM = 4
EMBED_MODEL = "fake-embed"
RERANK_BASE = "https://fake.local/v1"


def _fake_vector(text, dim=DIM):
    """确定性假向量：同一文本稳定，便于断言而不用真模型。"""
    digest = hashlib.sha256(text.encode("utf-8")).digest()
    values = [byte / 255.0 + 0.001 for byte in digest[:dim]]
    norm = math.sqrt(sum(value * value for value in values)) or 1.0
    return [value / norm for value in values]


def _long_text(paragraphs=40, size=700):
    """> 16 个 chunk 的长文：embed_chunks 的 VEC_BATCH=16，能造出第二批失败。"""
    return "\n\n".join(
        "%02d %s" % (index, "语料" * (size // 2)) for index in range(paragraphs)
    )


class FakeProvider:
    """记录调用、可注入批次失败的 embedding / rerank 假 provider。"""

    def __init__(self, dim=DIM, fail_after=None):
        self.dim = dim
        self.has_key = True
        self.fail_after = fail_after  # 第 fail_after+1 次 embed 起抛异常
        self.embed_calls = 0
        self.embed_args = []
        self.query_vector = [1.0, 0.0, 0.0, 0.0]
        self.rerank_calls = []
        self.rerank_scores = None

    def embed(self, texts, model=None, base_url=None):
        batch = list(texts)
        self.embed_calls += 1
        self.embed_args.append(
            {"model": model, "base_url": base_url, "count": len(batch)}
        )
        if self.fail_after is not None and self.embed_calls > self.fail_after:
            raise RuntimeError("fake embed failure")
        return [_fake_vector(text, self.dim) for text in batch]

    def embed_query(self, text, model=None, base_url=None):
        return list(self.query_vector)

    def rerank(self, query, documents, model=None, top_n=None, base_url=None):
        docs = list(documents)
        self.rerank_calls.append(
            {
                "query": query,
                "model": model,
                "base_url": base_url,
                "count": len(docs),
                "top_n": top_n,
            }
        )
        limit = min(top_n or len(docs), len(docs))
        scores = self.rerank_scores or [1.0 - index * 0.01 for index in range(limit)]
        return [(index, float(scores[index])) for index in range(limit)]


class RetrievalContractTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.store_path = os.path.join(self.tmp.name, "kb")
        self.store, created = store_mod.create_store(
            self.store_path, "检索契约库", ["合集"]
        )
        self.col = created[0]
        self.col.meta["embedding"] = {
            "model": EMBED_MODEL,
            "dim": DIM,
            "base_url": RERANK_BASE,
        }
        self.col.write_meta()
        self.col.reload()

    # ---- 小工具 -----------------------------------------------------

    def _upload(self, name, text, provider=None):
        return ingest.ingest_upload(
            self.col, name, text.encode("utf-8"), provider=provider
        )

    def _chunks(self, doc_id):
        return [dict(row) for row in self.col.db.chunks_for_doc(doc_id)]

    def _put(self, chunk_id, vector, dim=None):
        dim = dim or len(vector)
        self.col.db.put_vec(
            chunk_id, dim, embed_mod.pack_vector(vector), model=EMBED_MODEL
        )

    def _fill(self, doc_id, vector):
        rows = self._chunks(doc_id)
        for row in rows:
            self._put(row["id"], vector)
        return rows

    def _search(self, query, **kwargs):
        kwargs.setdefault("provider", FakeProvider())
        return search_mod.search(self.col, query, **kwargs)

    def _audit_entries(self):
        path = os.path.join(self.store.butler_dir, "audit.log")
        if not os.path.isfile(path):
            return []
        entries = []
        with open(path, "r", encoding="utf-8") as handle:
            for line in handle:
                line = line.strip()
                if not line:
                    continue
                try:
                    entries.append(json.loads(line))
                except ValueError:
                    continue
        return entries

    # ---- 1. 部分失败不得报成功 ---------------------------------------

    def test_upload_partial_embedding_is_partial_and_stale(self):
        provider = FakeProvider(fail_after=1)  # 第二批（>16 块）失败
        result = self._upload("partial.md", _long_text(), provider=provider)

        self.assertEqual(result["status"], "done")
        self.assertFalse(result["embedded"], result)
        self.assertEqual(result["result"], "partial")
        self.assertEqual(self.col.index_status(), "stale")

        stats = self.col.db.vector_stats(current_model=EMBED_MODEL, expected_dim=DIM)
        self.assertEqual(stats["status"], "partial")
        self.assertGreater(stats["count"], 0)
        self.assertLess(stats["count"], stats["chunk_total"])

        upload_events = [
            entry for entry in self._audit_entries() if entry.get("tool") == "ingest.upload"
        ]
        self.assertTrue(upload_events)
        self.assertEqual(upload_events[-1].get("result"), "partial")
        self.assertFalse(upload_events[-1].get("embedded"))

    def test_upload_success_is_ok_and_fresh(self):
        result = self._upload("ok.md", "和声进行 harmony cadence 基础资料", provider=FakeProvider())

        self.assertEqual(result["status"], "done")
        self.assertTrue(result["embedded"])
        self.assertEqual(result["result"], "ok")
        self.assertEqual(self.col.index_status(), "ok")
        stats = self.col.db.vector_stats(current_model=EMBED_MODEL, expected_dim=DIM)
        self.assertEqual(stats["status"], "ok")
        self.assertEqual(stats["count"], stats["chunk_total"])

    def test_backfill_partial_failure_not_ok(self):
        self._upload("bf.md", "补算样本 harmony beta", provider=None)
        self.assertEqual(self.col.index_status(), "ok")

        out = ingest.backfill_vectors(self.col, provider=FakeProvider(fail_after=0))

        self.assertNotEqual(out["status"], "ok")
        self.assertEqual(out["status"], "error")
        self.assertGreater(out["remaining"], 0)
        self.assertEqual(self.col.index_status(), "stale")
        self.assertNotEqual(
            self.col.db.vector_stats(current_model=EMBED_MODEL, expected_dim=DIM)["status"],
            "ok",
        )

    def test_backfill_refreshes_stale_index_when_nothing_missing(self):
        self._upload("done.md", "已完成样本 harmony gamma", provider=FakeProvider())
        self.col.mark_stale("manual")
        self.assertEqual(self.col.index_status(), "stale")

        out = ingest.backfill_vectors(self.col, provider=FakeProvider())

        self.assertEqual(out["status"], "ok")
        self.assertEqual(out["remaining"], 0)
        self.assertEqual(self.col.index_status(), "ok")

    def test_reindex_partial_failure_not_fresh(self):
        self._upload("rx.md", "重建样本 harmony delta", provider=None)

        out = ingest.reindex_collection(self.col, provider=FakeProvider(fail_after=0))

        self.assertEqual(out["status"], "partial")
        self.assertGreaterEqual(out.get("vector_failed", 0), 1)
        self.assertNotEqual(out.get("vector_status"), "ok")
        self.assertEqual(self.col.index_status(), "stale")

    # ---- 2. 混合维度 -------------------------------------------------

    def test_mixed_dimension_is_dim_mismatch_and_backfill_repairs(self):
        result = self._upload("mix.md", _long_text(9, 700), provider=None)
        chunks = self._chunks(result["doc_id"])
        self.assertGreaterEqual(len(chunks), 2, chunks)
        for index, row in enumerate(chunks):
            if index == 1:
                self._put(row["id"], [1.0] + [0.0] * 7, dim=8)
            else:
                self._put(row["id"], [1.0, 0.0, 0.0, 0.0], dim=4)

        stats = self.col.db.vector_stats(current_model=EMBED_MODEL, expected_dim=DIM)
        self.assertEqual(stats["status"], "dim_mismatch")
        self.assertEqual(sorted(stats["dims"]), [4, 8])

        docs = self.col.db.doc_vector_stats(current_model=EMBED_MODEL, expected_dim=DIM)
        self.assertEqual(docs[result["doc_id"]]["status"], "dim_mismatch")

        summary = self.col.summary()
        self.assertEqual(summary["vectors"]["status"], "dim_mismatch")
        self.assertTrue(summary["needs_embedding"])

        out = ingest.backfill_vectors(self.col, provider=FakeProvider())
        self.assertEqual(out["status"], "ok")
        fixed = self.col.db.vector_stats(current_model=EMBED_MODEL, expected_dim=DIM)
        self.assertEqual(fixed["status"], "ok")
        self.assertEqual(fixed["dims"], [DIM])
        self.assertEqual(self.col.index_status(), "ok")

    # ---- 3. scope / 学习线 / 生命周期 ---------------------------------

    def test_vector_respects_target_and_line_scope(self):
        source = self._upload("src.md", "来源资料 omega harmony", provider=None)
        line_a = lines_mod.create_line(self.col, "学习线A", "目标A")
        line_b = lines_mod.create_line(self.col, "学习线B", "目标B")
        note_a = notes_mod.create_note(
            self.col, "笔记A", "alphasign 属于学习线A", line=line_a["line_id"]
        )
        note_b = notes_mod.create_note(
            self.col, "笔记B", "betasign 属于学习线B", line=line_b["line_id"]
        )
        self._fill(source["doc_id"], [1.0, 0.0, 0.0, 0.0])
        self._fill(note_a["note_id"], [1.0, 0.0, 0.0, 0.0])
        self._fill(note_b["note_id"], [1.0, 0.0, 0.0, 0.0])

        provider = FakeProvider()
        sources = self._search("omega", mode="vector", target="sources", provider=provider)
        self.assertEqual([item["kind"] for item in sources["results"]], ["source"])
        self.assertEqual(sources["results"][0]["doc_id"], source["doc_id"])

        notes = self._search("omega", mode="vector", target="notes", provider=provider)
        self.assertEqual(
            {item["doc_id"] for item in notes["results"]},
            {note_a["note_id"], note_b["note_id"]},
        )

        scoped = self._search(
            "omega",
            mode="vector",
            target="all",
            line=line_a["line_id"],
            provider=provider,
            debug=True,
        )
        if vector_math.available():
            # 掩码在打分后、Top-N 前生效：numpy 快路径仍在，且标记为 filtered
            self.assertEqual(scoped["debug"]["vector"]["numpy"], "ok")
            self.assertEqual(scoped["debug"]["vector"]["scope"], "filtered")
            self.assertGreater(scoped["debug"]["vector"]["rows"], 0)
        doc_ids = {item["doc_id"] for item in scoped["results"]}
        self.assertIn(source["doc_id"], doc_ids)
        self.assertIn(note_a["note_id"], doc_ids)
        self.assertNotIn(note_b["note_id"], doc_ids)

        # 关键词通道同一口径
        kw_scoped = self._search(
            "betasign", mode="keyword", target="all", line=line_a["line_id"], provider=None
        )
        self.assertEqual(kw_scoped["results"], [])

    def test_inactive_notes_are_not_recalled(self):
        source = self._upload("live.md", "在用资料 gamma harmony", provider=None)
        note = notes_mod.create_note(self.col, "将被驳回的笔记", "refutedsign 待驳回内容")
        self._fill(source["doc_id"], [0.5, 0.5, 0.0, 0.0])
        self._fill(note["note_id"], [1.0, 0.0, 0.0, 0.0])

        before = self._search("refutedsign", mode="keyword", target="notes", provider=None)
        self.assertEqual({item["doc_id"] for item in before["results"]}, {note["note_id"]})

        with self.col.db.tx() as conn:
            conn.execute(
                "UPDATE note SET status='refuted' WHERE note_id=?", (note["note_id"],)
            )

        for mode in ("keyword", "vector", "hybrid"):
            data = self._search("refutedsign", mode=mode, target="notes")
            self.assertEqual(data["results"], [], (mode, data))

        all_lane = self._search("refutedsign", mode="keyword", target="all", provider=None)
        self.assertNotIn(note["note_id"], {item["doc_id"] for item in all_lane["results"]})

        # 两条关键词 SQL 各自都带生命周期过滤（不依赖查询规划器恰好选哪条）
        self.assertEqual(
            search_mod._run_like(self.col, ["refutedsign"], "notes", None), []
        )
        self.assertEqual(
            search_mod._run_like(self.col, ["refutedsign"], "all", None), []
        )
        fts_rows = search_mod._run_match(
            self.col, "chunk_fts", ["refutedsign"], "notes", None
        )
        self.assertEqual(fts_rows, [])

    def test_high_score_notes_do_not_crowd_out_sources(self):
        source = self._upload("crowd.md", "资料本体 harmony 语料", provider=None)
        self._fill(source["doc_id"], [0.4, 0.916515, 0.0, 0.0])
        body = "\n\n".join(
            "## 小节%02d\n高分笔记内容 %02d unicornmark" % (index, index)
            for index in range(50)
        )
        note = notes_mod.create_note(self.col, "五十段高分笔记", body)
        note_chunks = self._fill(note["note_id"], [1.0, 0.0, 0.0, 0.0])
        self.assertGreaterEqual(len(note_chunks), 40, len(note_chunks))

        data = self._search("harmony", mode="vector", target="sources")
        doc_ids = {item["doc_id"] for item in data["results"]}
        self.assertEqual(doc_ids, {source["doc_id"]}, data)

        # target=all 共用同一个 RECALL_LIMIT=40：50 条笔记向量按点积排在前面时，
        # 资料本来就是这个 lane 的候补；关键契约是 target=sources 不再被笔记挤掉。
        everything = self._search("harmony", mode="vector", target="all")
        self.assertTrue(everything["results"], everything)
        self.assertEqual({item["kind"] for item in everything["results"]}, {"note"})

    def test_global_notes_skip_inactive_but_can_be_asked_for(self):
        root = os.path.join(self.tmp.name, "notes")
        provider = FakeProvider()
        gn = gn_mod.GlobalNotes(root, provider=provider)
        gn.ensure()
        self.addCleanup(gn.close)
        note = gn.create_note("全局失效笔记", "unicornmark 特殊标记")
        for row in gn.db.chunks_for_doc(note["note_id"]):
            gn.db.put_vec(
                row["id"], DIM, embed_mod.pack_vector([1.0, 0.0, 0.0, 0.0]), model=EMBED_MODEL
            )

        active = gn.search("unicornmark", mode="keyword")
        self.assertEqual({item["doc_id"] for item in active["results"]}, {note["note_id"]})

        with gn.db.tx() as conn:
            conn.execute(
                "UPDATE note SET status='refuted' WHERE note_id=?", (note["note_id"],)
            )

        for mode in ("keyword", "vector", "hybrid"):
            data = gn.search("unicornmark", mode=mode)
            self.assertEqual(data["results"], [], (mode, data))

        explicit = gn.search("unicornmark", mode="keyword", include_inactive=True)
        self.assertIn(note["note_id"], {item["doc_id"] for item in explicit["results"]})
        by_status = gn.search("unicornmark", mode="keyword", status="refuted")
        self.assertIn(note["note_id"], {item["doc_id"] for item in by_status["results"]})

    def test_python_fallback_respects_scope_and_lifecycle(self):
        source = self._upload("fallback.md", "兜底资料 harmony 语料", provider=None)
        note = notes_mod.create_note(self.col, "兜底笔记", "fallbacksign 笔记")
        self._fill(source["doc_id"], [1.0, 0.0, 0.0, 0.0])
        self._fill(note["note_id"], [1.0, 0.0, 0.0, 0.0])
        with self.col.db.tx() as conn:
            conn.execute(
                "UPDATE note SET status='archived' WHERE note_id=?", (note["note_id"],)
            )

        with unittest.mock.patch.object(
            search_mod.vector_math, "available", return_value=False
        ):
            scoped = self._search(
                "harmony", mode="vector", target="sources", debug=True
            )
            everything = self._search("harmony", mode="vector", target="all", debug=True)

        self.assertEqual({item["doc_id"] for item in scoped["results"]}, {source["doc_id"]})
        self.assertEqual(scoped["debug"]["vector"]["numpy"], "off")
        self.assertNotIn(
            note["note_id"], {item["doc_id"] for item in everything["results"]}
        )

    # ---- 4. 相似度阈值 / 空 terms -------------------------------------

    def test_below_threshold_similarity_is_not_scored_as_one(self):
        result = self._upload("low.md", _long_text(9, 700), provider=None)
        chunks = self._chunks(result["doc_id"])
        self.assertGreaterEqual(len(chunks), 3, chunks)
        self._put(chunks[0]["id"], [0.1, 0.994987, 0.0, 0.0])   # dot = 0.1
        self._put(chunks[1]["id"], [0.0, 1.0, 0.0, 0.0])       # dot = 0
        self._put(chunks[2]["id"], [-1.0, 0.0, 0.0, 0.0])      # dot = -1

        data = self._search("zeta", mode="vector", debug=True)

        self.assertEqual(data["results"], [], data)
        self.assertIn("vector_below_threshold", data["degraded"])
        self.assertGreaterEqual(data["debug"]["vector"]["candidates"], 3)
        self.assertEqual(data["debug"]["vector"]["eligible"], 0)
        self.assertLessEqual(data["debug"]["vector"]["max_similarity"], 0.100001)
        self.assertEqual(data["debug"]["vector"]["min_similarity"], 0.2)

    def test_vector_mode_with_empty_terms_still_searches(self):
        result = self._upload("cjk.md", "单字查询样本", provider=None)
        self._fill(result["doc_id"], [1.0, 0.0, 0.0, 0.0])
        self.assertEqual(search_mod.query_terms("的"), [])

        for mode in ("vector", "hybrid"):
            data = self._search("的", mode=mode)
            self.assertTrue(data["results"], (mode, data))
            self.assertEqual(data["results"][0]["doc_id"], result["doc_id"])
            self.assertNotIn("no_match", data["degraded"])

        keyword = self._search("的", mode="keyword", provider=None)
        self.assertEqual(keyword["results"], [])
        self.assertIn("no_match", keyword["degraded"])

    # ---- 5. rerank 开关与配置 -----------------------------------------

    def test_rerank_disabled_makes_no_calls(self):
        self._upload("rr.md", "重排样本 eta harmony", provider=FakeProvider())
        self.col.meta["rerank"] = {"enabled": False}
        self.col.write_meta()
        self.col.reload()
        self.assertFalse(self.col.rerank.get("enabled"))

        provider = FakeProvider()
        data = self._search("harmony", mode="hybrid", provider=provider, debug=True)

        self.assertTrue(data["results"], data)
        self.assertEqual(provider.rerank_calls, [])
        self.assertNotIn("rerank", data["debug"])
        self.assertEqual(data["debug"]["reranked"], 0)

    def test_rerank_uses_configured_model_and_base_url(self):
        self._upload("rr2.md", "重排配置样本 theta harmony", provider=FakeProvider())
        self.col.meta["rerank"] = {
            "enabled": True,
            "model": "custom-rerank-v1",
            "base_url": RERANK_BASE,
        }
        self.col.write_meta()
        self.col.reload()

        provider = FakeProvider()
        data = self._search("harmony", mode="hybrid", provider=provider, debug=True)

        self.assertTrue(data["results"], data)
        self.assertTrue(provider.rerank_calls)
        call = provider.rerank_calls[-1]
        self.assertEqual(call["model"], "custom-rerank-v1")
        self.assertEqual(call["base_url"], RERANK_BASE)
        self.assertGreater(data["debug"]["reranked"], 0)
        self.assertIn("rerank", data["debug"])
        self.assertEqual(data["results"][0]["score"], 1.0)

    # ---- 5b. rerank（全局笔记） ---------------------------------------

    def _global_notes(self, rerank=None, provider=None):
        root = tempfile.mkdtemp(dir=self.tmp.name)
        if rerank is not None:
            with open(os.path.join(root, "notes.json"), "w", encoding="utf-8") as handle:
                json.dump({"rerank": rerank}, handle)
        gn = gn_mod.GlobalNotes(root, provider=provider)
        gn.ensure()
        self.addCleanup(gn.close)
        return gn

    def test_global_notes_rerank_switch_and_config(self):
        off_provider = FakeProvider()
        off = self._global_notes({"enabled": False}, provider=off_provider)
        off.create_note("全局重排笔记", "gammamark 内容 harmony")

        data = off.search("harmony", mode="hybrid", debug=True)
        self.assertTrue(data["results"], data)
        self.assertEqual(off_provider.rerank_calls, [])

        on_provider = FakeProvider()
        on = self._global_notes(
            {
                "enabled": True,
                "model": "custom-global-rr",
                "base_url": "https://gn.fake/v1",
            },
            provider=on_provider,
        )
        on.create_note("全局重排笔记2", "gammamark 内容 harmony")

        data = on.search("harmony", mode="hybrid", debug=True)
        self.assertTrue(data["results"], data)
        self.assertTrue(on_provider.rerank_calls)
        call = on_provider.rerank_calls[-1]
        self.assertEqual(call["model"], "custom-global-rr")
        self.assertEqual(call["base_url"], "https://gn.fake/v1")

    # ---- 基线：正常 keyword / hybrid 不回归 ---------------------------

    def test_keyword_and_hybrid_baseline(self):
        self._upload("base.md", "和声进行 harmony cadence 基础资料", provider=FakeProvider())

        keyword = search_mod.search(self.col, "harmony", mode="keyword", debug=True)
        self.assertTrue(keyword["results"], keyword)
        self.assertNotIn("no_match", keyword["degraded"])
        top = keyword["results"][0]
        self.assertEqual(top["kind"], "source")
        self.assertGreater(top["score"], 0.0)
        self.assertLessEqual(top["score"], 1.0)
        self.assertTrue(top["citation"].startswith("[["))

        hybrid = search_mod.search(
            self.col, "harmony", mode="hybrid", provider=FakeProvider(), debug=True
        )
        self.assertTrue(hybrid["results"], hybrid)
        self.assertEqual(hybrid["results"][0]["doc_id"], top["doc_id"])
        self.assertEqual(self.col.index_status(), "ok")


if __name__ == "__main__":
    unittest.main(verbosity=2)
