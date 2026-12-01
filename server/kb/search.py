"""检索：unicode61 + trigram + LIKE 关键词召回，可选向量与 rerank。

无 key / 网络失败时完整降级为关键词检索（degraded 里带 no-embedding），
绝不编造引用。中文与英文关键词都要能命中：
- ASCII 与 ≥3 字中文词走 FTS5（unicode61）与 trigram 两路；
- 2 字及以下中文走 LIKE 兜底（trigram 对 <3 字符不命中）。

向量召回优先走 vector_math 的 numpy 批量点积（一次建矩阵、LRU 缓存、降级兜底）；
numpy 不可用或矩阵异常时自动退回本文件里的纯 Python 逐行点积。
"""

import os
import math
import re
import time

from . import chunking, embed as embed_mod, util, vector_math
from .errors import bad_request, not_found

RRF_K = 60
RECALL_LIMIT = 40
RERANK_POOL = 24
RERANK_TOPN = 8
SNIPPET_LIMIT = 1200
# bge 类归一化 embedding 的保守下限：只挡掉零/负和很弱的近邻，
# 不把它当“相关/不相关”的语义真值。debug 中同时暴露原始最大值。
VECTOR_MIN_SIMILARITY = 0.2

# title/heading 加权：只放大 RRF 分数，rerank 成功时最终分数仍以 rerank 为准
TITLE_BOOST = 1.25
HEADING_BOOST = 1.15
_WEIGHT_ASCII_STOP = {
    "the",
    "and",
    "for",
    "with",
    "from",
    "that",
    "this",
    "are",
    "was",
    "were",
    "which",
    "its",
    "not",
    "but",
    "his",
    "her",
    "der",
    "die",
    "das",
    "les",
    "des",
    "une",
    "und",
    "sur",
    "dans",
    "par",
    "pour",
}

_TERM_SPLIT = re.compile(r"[\s,，。;；、:：!！?？()（）\[\]【】{}<>\"'“”‘’/\\|]+")
_CJK_RE = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]+")
_ASCII_RE = re.compile(r"[A-Za-z0-9_]+")
_STOPWORDS = {
    "什么",
    "怎么",
    "如何",
    "为什么",
    "是否",
    "可以",
    "哪些",
    "这个",
    "那个",
    "我们",
    "他们",
    "它们",
    "以及",
    "并且",
    "因为",
    "所以",
    "然后",
    "就是",
    "一个",
    "进行",
    "关于",
    "有关",
    "介绍",
    "解释",
    "一下",
    "请问",
    "告诉",
    "帮我",
}


def _quote_match(term):
    return '"%s"' % term.replace('"', '""')


def _like_pattern(term):
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return "%" + escaped + "%"


_CJK_CONNECTORS = (
    "为什么",
    "是否",
    "哪些",
    "什么",
    "怎么",
    "如何",
    "可以",
    "而且",
    "但是",
    "所以",
    "因为",
    "如果",
    "我们",
    "他们",
    "它们",
    "以及",
    "并且",
    "然后",
    "就是",
    "同时",
    "此外",
    "因此",
    "不过",
    "可是",
    "或者",
    "还是",
    "这个",
    "那个",
)
_CJK_CONNECTOR_RE = re.compile("|".join(sorted(_CJK_CONNECTORS, key=len, reverse=True)))
_CJK_MAX_TERMS = 16


def _cjk_terms_legacy(run):
    """旧的硬滑窗（3–6 字、最多 24 词），只在切子句切不出词时兜底。"""
    size = len(run)
    terms = []
    if size <= 6:
        terms.append(run)
    for width in (6, 5, 4, 3):
        if width > size:
            continue
        for start in range(0, size - width + 1):
            piece = run[start : start + width]
            if piece not in _STOPWORDS:
                terms.append(piece)
        if len(terms) >= 12:
            break
    return [term for term in terms if len(term) >= 2 and term not in _STOPWORDS]


def _cjk_terms(run):
    """中文片段 → 检索词：先按连词/停用词切子句，再在子句内 2–4 字滑窗去重。

    旧实现（3–6 字硬滑窗）会把「这个时期意大利的装饰音」切成
    「这个时期意大 / 期意大利的装」这类跨虚词碎片；先切子句能去掉
    「这个」这类整词噪声，2–4 字窗口也更容易命中 trigram。
    """
    terms = []
    seen = set()
    for clause in _CJK_CONNECTOR_RE.split(run or ""):
        size = len(clause)
        if size < 2:
            continue
        # 只在子句本身只有 2 字时才用 2 字词：2 字词 trigram 不命中，
        # 只能走 LIKE 全表扫描（实测单次 20–50ms，多词叠加 200ms+），
        # 而 3/4 字词走 trigram 已经够召回。
        widths = (4, 3) if size >= 3 else (2,)
        for width in widths:
            if width > size:
                continue
            for start in range(0, size - width + 1):
                piece = clause[start : start + width]
                if piece in seen or piece in _STOPWORDS:
                    continue
                seen.add(piece)
                terms.append(piece)
                if len(terms) >= _CJK_MAX_TERMS:
                    return terms
    if not terms:
        return _cjk_terms_legacy(run)
    return terms[:_CJK_MAX_TERMS]


def query_terms(query):
    """把查询拆成关键词（ASCII 词 + 中文 n-gram），保序去重。"""
    terms = []
    seen = set()

    def add(term):
        term = (term or "").strip()
        if not term or term in seen:
            return
        seen.add(term)
        terms.append(term)

    for raw in _TERM_SPLIT.split(query or ""):
        if not raw:
            continue
        for cjk in _CJK_RE.findall(raw):
            for term in _cjk_terms(cjk):
                add(term)
        for word in _ASCII_RE.findall(raw):
            if len(word) >= 2:
                add(word.lower())
    return terms[:24]


def _channels(terms, trigram_ok):
    fts, trgm, like = [], [], []
    for term in terms:
        has_cjk = bool(_CJK_RE.search(term))
        if has_cjk:
            if len(term) >= 3 and trigram_ok:
                trgm.append(term)
            else:
                like.append(term)
        else:
            if len(term) >= 3:
                fts.append(term)
                if trigram_ok:
                    trgm.append(term)
            else:
                like.append(term)
    return fts, trgm, like


def _notes_in_scope(target, line):
    """这次检索是否可能返回笔记（决定要不要 JOIN note 做生命周期过滤）。"""
    return target in ("all", "notes") or line is not None


def _filter_sql(alias, target, line, note_alias=None):
    where = []
    params = []
    if target in ("sources", "notes"):
        where.append("%s.kind=?" % alias)
        params.append("source" if target == "sources" else "note")
    if line:
        # line 只过滤 notes，sources 始终保留（plan §6.3）
        where.append("(%s.kind!='note' OR %s.line_id=?)" % (alias, alias))
        params.append(line)
    if note_alias and _notes_in_scope(target, line):
        # refuted/superseded/archived 的笔记默认不召回；note 表缺行按 active 处理。
        where.append(
            "(%s.kind!='note' OR COALESCE(%s.status,'active')"
            " NOT IN ('refuted','superseded','archived'))"
            % (alias, note_alias)
        )
    return where, params


def _run_match(collection, table, terms, target, line, extra_where=None):
    if not terms:
        return []
    match = " OR ".join(_quote_match(term) for term in terms)
    where, params = _filter_sql("d", target, line, note_alias="n")
    if extra_where:
        where.extend(extra_where)
    note_join = (
        " LEFT JOIN note n ON n.note_id=d.doc_id"
        if _notes_in_scope(target, line)
        else ""
    )
    sql = (
        "SELECT c.id AS chunk_id, c.doc_id, c.page, c.heading, c.char_start,"
        " c.char_end, c.text, d.kind, d.slug, d.title, d.line_id, d.note_type"
        " FROM %s JOIN chunk c ON c.id = %s.rowid JOIN doc d ON d.doc_id = c.doc_id"
        "%s WHERE %s MATCH ?" % (table, table, note_join, table)
    )
    if where:
        sql += " AND " + " AND ".join(where)
    sql += " ORDER BY bm25(%s) LIMIT ?" % table
    params = [match] + params + [RECALL_LIMIT]
    try:
        with collection.db.connection() as conn:
            rows = conn.execute(sql, params).fetchall()
    except Exception:
        return []
    return [dict(row) for row in rows]


def _run_like(collection, terms, target, line):
    if not terms:
        return []
    where, where_params = _filter_sql("d", target, line, note_alias="n")
    like_params = []
    clauses = []
    for term in terms:
        clauses.append("c.text LIKE ? ESCAPE '\\'")
        like_params.append(_like_pattern(term))
    note_join = (
        " LEFT JOIN note n ON n.note_id=d.doc_id"
        if _notes_in_scope(target, line)
        else ""
    )
    sql = (
        "SELECT c.id AS chunk_id, c.doc_id, c.page, c.heading, c.char_start,"
        " c.char_end, c.text, d.kind, d.slug, d.title, d.line_id, d.note_type"
        " FROM chunk c JOIN doc d ON d.doc_id = c.doc_id"
        + note_join
        + " WHERE (" + " OR ".join(clauses) + ")"
    )
    if where:
        sql += " AND " + " AND ".join(where)
    sql += " ORDER BY LENGTH(c.text) LIMIT ?"
    # SQL 占位符顺序是 LIKE 在前、where 在后；旧实现把 where 参数先装进
    # params，导致 target/line 过滤错位，scoped search 静默返回 no_match。
    params = like_params + where_params + [RECALL_LIMIT]
    try:
        with collection.db.connection() as conn:
            rows = conn.execute(sql, params).fetchall()
    except Exception:
        return []
    return [dict(row) for row in rows]


def _vector_hits_python(collection, query_vector, dim, target="all", line=None):
    """逐行实现；带 scope 时也在 Top-N 前过滤。返回 (chunk_id, rank, dot)。"""
    rows = collection.db.vec_rows(
        dim=dim,
        target=target,
        line=line,
        active_notes_only=_notes_in_scope(target, line),
    )
    if not rows:
        return []
    scored = []
    for chunk_id, blob in rows:
        vector = embed_mod.unpack_vector(blob, dim)
        if len(vector) != len(query_vector):
            continue
        dot = 0.0
        for left, right in zip(query_vector, vector):
            dot += left * right
        if math.isfinite(dot):
            scored.append((dot, chunk_id))
    scored.sort(reverse=True)
    return [
        (chunk_id, rank + 1, float(dot))
        for rank, (dot, chunk_id) in enumerate(scored[:RECALL_LIMIT])
    ]


def _vector_scope_ids(collection, target, line):
    """scope 允许的 chunk_id；None 表示不用过滤（可直接用全表矩阵）。

    库里没有笔记且只查资料时无需过滤，保持「一次矩阵点积」的快路径；
    一旦涉及笔记或学习线，就必须先算出 allowed 集合，让 numpy 掩码和
    Python 兜底都在 Top-N 之前完成过滤。
    """
    if line is None and target in ("all", "sources") and not collection.db.has_notes():
        return None
    return collection.db.chunk_ids_for_scope(target=target, line=line)


def _vector_hits(collection, query, provider, stats=None, target="all", line=None):
    """返回 [(chunk_id, rank, dot)]；无法计算时抛异常由调用方降级。"""
    emb = collection.embedding or {}
    model = emb.get("model") or embed_mod.DEFAULT_EMBED_MODEL
    dim = int(emb.get("dim") or embed_mod.DEFAULT_EMBED_DIM)
    started = time.perf_counter()
    query_vector = provider.embed_query(
        query, model=model, base_url=emb.get("base_url")
    )
    if stats is not None:
        stats["embed_ms"] = round((time.perf_counter() - started) * 1000, 1)
    started = time.perf_counter()
    # vector_math 的矩阵是全表的，缓存键不含 target/line；scope 过滤通过
    # allowed_ids 掩码在打分后、Top-N 之前完成，既不泄露其它资料/学习线，
    # 也不会让库外的高分向量挤掉真正的候选。
    allowed = _vector_scope_ids(collection, target, line)
    if vector_math.available():
        try:
            hits = vector_math.top_hits(
                collection,
                query_vector,
                dim,
                RECALL_LIMIT,
                stats=stats,
                allowed_ids=allowed,
                with_scores=True,
            )
        except Exception:
            # numpy 路径的任何问题都不影响检索：记录后走旧实现
            if stats is not None:
                stats["numpy"] = "fallback"
        else:
            if stats is not None:
                stats["numpy"] = "ok"
                stats["scope"] = "filtered" if allowed is not None else "all"
                stats["vector_ms"] = round((time.perf_counter() - started) * 1000, 1)
            return hits
    hits = _vector_hits_python(collection, query_vector, dim, target=target, line=line)
    if stats is not None:
        if stats.get("numpy") != "fallback":
            stats["numpy"] = "off"
        stats["vector_ms"] = round((time.perf_counter() - started) * 1000, 1)
    return hits


def _page_and_heading(row):
    return row.get("page"), row.get("heading")


def _citation(row):
    slug = row.get("slug") or ""
    if row.get("kind") == "note":
        return "[[%s]]" % slug
    page = row.get("page")
    if page:
        return "[[%s#p%d]]" % (slug, page)
    heading = (row.get("heading") or "").strip()
    if heading:
        return "[[%s#%s]]" % (slug, heading)
    return "[[%s]]" % slug


def _make_result(row, score):
    snippet, truncated = util.truncate(row.get("text") or "", SNIPPET_LIMIT)
    return {
        "kind": row.get("kind"),
        "doc_id": row.get("doc_id"),
        "slug": row.get("slug"),
        "title": row.get("title"),
        "page": row.get("page"),
        "heading": row.get("heading"),
        "score": round(float(score), 6),
        "snippet": snippet,
        "citation": _citation(row),
        "truncated": bool(truncated),
        "chunk_id": row.get("chunk_id"),
    }


def _weight_terms(terms):
    """参与 title/heading 加权的词：CJK ≥2 字、ASCII ≥3 字并去掉英文停用词。"""
    picked = []
    for term in terms or []:
        if not term:
            continue
        if _CJK_RE.search(term):
            if len(term) >= 2 and term not in picked:
                picked.append(term)
        elif len(term) >= 3 and term not in _WEIGHT_ASCII_STOP and term not in picked:
            picked.append(term)
    return picked


def _apply_title_heading_weights(scores, rows, terms):
    """对候选 chunk 的 RRF 分数按 title / heading 命中做乘法加权。

    只在 RRF 排序阶段生效；rerank 成功时最终分数仍取 rerank 的分数，
    不会被加权后的 RRF 分顶掉。返回 {terms, title, heading} 供 debug 使用。
    """
    weight_terms = _weight_terms(terms)
    summary = {"terms": weight_terms, "title": 0, "heading": 0}
    if not weight_terms:
        return summary
    lowered = [term.lower() for term in weight_terms]
    for chunk_id, score in scores.items():
        row = rows.get(chunk_id)
        if row is None:
            continue
        title = (row.get("title") or "").lower()
        heading = (row.get("heading") or "").lower()
        if title and any(term in title for term in lowered):
            score *= TITLE_BOOST
            summary["title"] += 1
        if heading and any(term in heading for term in lowered):
            score *= HEADING_BOOST
            summary["heading"] += 1
        scores[chunk_id] = score
    return summary


def search(
    collection,
    query,
    k=6,
    mode="hybrid",
    target="all",
    line=None,
    provider=None,
    debug=False,
):
    query = (query or "").strip()
    if not query:
        raise bad_request("缺少查询词 q")
    if mode not in ("hybrid", "keyword", "vector"):
        raise bad_request("不支持的检索模式", {"mode": mode, "allowed": ["hybrid", "keyword", "vector"]})
    if target not in ("all", "sources", "notes"):
        raise bad_request(
            "不支持的 target",
            {"target": target, "allowed": ["all", "sources", "notes"]},
        )
    k = max(1, min(int(k or 6), 50))
    degraded = []
    debug_info = {"terms": [], "channels": {}, "candidates": 0}
    started = time.time()

    terms = query_terms(query)
    debug_info["terms"] = terms
    status = collection.index_status()
    if status != "ok":
        degraded.append("stale_index")
    if status == "missing" or (not terms and mode == "keyword"):
        degraded.append("no_match")
        return _envelope(query, collection, degraded, started, [], debug, debug_info)

    trigram_ok = bool(
        collection.db.trigram_ok and collection.db.meta().get("trigram") != "0"
    )
    fts_terms, trgm_terms, like_terms = _channels(terms, trigram_ok)
    debug_info["channels"] = {
        "fts": fts_terms,
        "trigram": trgm_terms,
        "like": like_terms,
    }

    pools = []
    if mode != "vector" and terms:
        pools.append(_run_match(collection, "chunk_fts", fts_terms, target, line))
        pools.append(_run_match(collection, "chunk_trgm", trgm_terms, target, line))
        if not trigram_ok:
            like_terms = list({*like_terms, *trgm_terms, *fts_terms})
        pools.append(_run_like(collection, like_terms, target, line))

    scores = {}
    rows = {}
    for pool in pools:
        for rank, row in enumerate(pool, start=1):
            chunk_id = row["chunk_id"]
            scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (RRF_K + rank)
            if chunk_id not in rows:
                rows[chunk_id] = row

    use_vectors = mode in ("hybrid", "vector")
    if use_vectors:
        if status != "ok":
            degraded.append("stale_index")
        elif provider is None or not provider.has_key:
            degraded.append("no-embedding")
        else:
            try:
                vector_stats = {} if debug else None
                hits = _vector_hits(
                    collection, query, provider, stats=vector_stats, target=target, line=line
                )
            except Exception:
                degraded.append("no-embedding")
            else:
                if debug:
                    debug_info["vector"] = vector_stats
                raw_count = len(hits)
                max_similarity = max((item[2] for item in hits), default=None)
                hits = [item for item in hits if item[2] >= VECTOR_MIN_SIMILARITY]
                if debug:
                    vector_stats.update(
                        {
                            "candidates": raw_count,
                            "eligible": len(hits),
                            "min_similarity": VECTOR_MIN_SIMILARITY,
                            "max_similarity": max_similarity,
                        }
                    )
                if not hits:
                    degraded.append(
                        "vector_below_threshold" if raw_count else "vector_no_match"
                    )
                for rank, (chunk_id, _position, _similarity) in enumerate(hits, start=1):
                    scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (RRF_K + rank)
                    if chunk_id not in rows:
                        fetched = collection.db.chunk(chunk_id)
                        if fetched is None:
                            continue
                        doc = collection.db.doc(fetched["doc_id"]) or {}
                        fetched = dict(fetched)
                        fetched.update(
                            {
                                "kind": doc.get("kind"),
                                "slug": doc.get("slug"),
                                "title": doc.get("title"),
                                "line_id": doc.get("line_id"),
                                "note_type": doc.get("note_type"),
                            }
                        )
                        rows[chunk_id] = fetched

    # title/heading 加权：只放大 RRF 分数；rerank 成功时最终分数仍以 rerank 为准
    weight_debug = _apply_title_heading_weights(scores, rows, terms)
    if debug:
        debug_info["weights"] = weight_debug

    debug_info["candidates"] = len(scores)
    ranked = sorted(scores.items(), key=lambda pair: pair[1], reverse=True)

    # 按 doc + page/heading 去重（同一页多个 chunk 只留分数最高的一段）
    deduped = []
    seen = set()
    for chunk_id, score in ranked:
        row = rows.get(chunk_id)
        if row is None:
            continue
        key = (row.get("doc_id"), row.get("page"), row.get("heading"))
        if key in seen:
            continue
        seen.add(key)
        deduped.append((chunk_id, score, row))
        if len(deduped) >= RERANK_POOL:
            break

    if not deduped:
        degraded.append("no_match")
        return _envelope(query, collection, degraded, started, [], debug, debug_info)

    top = None
    reranked_count = 0
    pool_truncated = len(deduped) >= RERANK_POOL
    rerank_config = collection.rerank or {}
    rerank_enabled = bool(rerank_config.get("enabled", True))
    if (
        mode != "keyword"
        and rerank_enabled
        and provider is not None
        and provider.has_key
        and status == "ok"
    ):
        documents = []
        for _chunk_id, _score, row in deduped:
            text = (row.get("heading") or "") + "\n" + (row.get("text") or "")
            documents.append(text[:4000])
        # k 大于 RERANK_TOPN 时按 k 取，避免「要 12 条只给 8 条」；仍受池子上限约束
        top_n = min(max(k, RERANK_TOPN), RERANK_POOL, len(documents))
        rerank_started = time.perf_counter()
        try:
            reranked = provider.rerank(
                query,
                documents,
                top_n=top_n,
                model=rerank_config.get("model") or embed_mod.DEFAULT_RERANK_MODEL,
                base_url=rerank_config.get("base_url"),
            )
            if reranked:
                top = [
                    (deduped[index][0], score, deduped[index][2])
                    for index, score in reranked
                ]
                reranked_count = len(top)
        except Exception:
            degraded.append("rerank")
        if debug:
            debug_info["rerank"] = {
                "pool": len(documents),
                "requested": top_n,
                "returned": reranked_count,
                "ms": round((time.perf_counter() - rerank_started) * 1000, 1),
            }

    if top is None:
        max_score = max(score for _, score, _ in deduped) or 1.0
        top = [
            (chunk_id, score / max_score, row)
            for chunk_id, score, row in deduped
        ]

    results = [_make_result(row, score) for _chunk_id, score, row in top[:k]]
    if debug:
        debug_info["pool"] = len(deduped)
        debug_info["reranked"] = reranked_count
    # 池子只有 RERANK_POOL 条、k 又要得更多：明确告诉调用方结果被截断
    if reranked_count and len(results) < k and pool_truncated:
        degraded.append("rerank_truncated")
    return _envelope(query, collection, degraded, started, results, debug, debug_info)


def _envelope(query, collection, degraded, started, results, debug, debug_info):
    seen = set()
    unique = []
    for item in degraded:
        if item not in seen:
            seen.add(item)
            unique.append(item)
    data = {
        "query": query,
        "store": collection.store.store_id,
        "collection": collection.collection_id,
        "degraded": unique,
        "elapsed_ms": int((time.time() - started) * 1000),
        "results": results,
    }
    if debug:
        data["debug"] = debug_info
    return data


def get_chunk(collection, chunk_id):
    try:
        chunk_id = int(chunk_id)
    except (TypeError, ValueError):
        raise not_found("chunk 不存在", {"chunk_id": chunk_id})
    row = collection.db.chunk(chunk_id)
    if row is None:
        raise not_found("chunk 不存在", {"chunk_id": chunk_id})
    doc = collection.db.doc(row["doc_id"]) or {}
    payload = dict(row)
    payload.update(
        {
            "kind": doc.get("kind"),
            "doc_id": doc.get("doc_id"),
            "slug": doc.get("slug"),
            "title": doc.get("title"),
            "citation": _citation(
                {
                    "kind": doc.get("kind"),
                    "slug": doc.get("slug"),
                    "page": row.get("page"),
                    "heading": row.get("heading"),
                }
            ),
        }
    )
    return payload


def _find_doc(collection, selector):
    selector = (selector or "").strip()
    if not selector:
        raise bad_request("缺少 doc 参数（slug 或 doc_id）")
    row = collection.db.doc(selector)
    if row is None:
        row = collection.db.doc_by_slug(selector)
    if row is None:
        raise not_found("文档不存在", {"doc": selector})
    return row


def outline(collection, selector):
    from . import ingest as ingest_mod

    doc = _find_doc(collection, selector)
    if doc.get("kind") == "note":
        rel_path = doc.get("rel_path") or ("notes/%s.md" % doc.get("slug"))
        path = util.safe_join(collection.path, rel_path)
        if not path or not os.path.isfile(path):
            raise not_found("笔记正文不存在", {"doc_id": doc.get("doc_id")})
        _meta, body, _raw, _error = ingest_mod._read_note_text(path)
        nodes = chunking.outline_nodes(body)
    else:
        text, _pages, has_text = ingest_mod._read_source_text(collection, doc)
        if not has_text:
            nodes = []
        else:
            nodes = chunking.outline_nodes(
                chunking.build_source_chunks(text)["text"]
            )
    chunks = collection.db.chunks_for_doc(doc["doc_id"])
    for node in nodes:
        for chunk in chunks:
            if chunk["char_start"] <= node["char_start"] < chunk["char_end"]:
                if chunk.get("page") is not None:
                    node["page"] = chunk["page"]
                break
    return {
        "doc_id": doc.get("doc_id"),
        "slug": doc.get("slug"),
        "title": doc.get("title"),
        "pages": doc.get("pages") or 0,
        "nodes": nodes,
    }
