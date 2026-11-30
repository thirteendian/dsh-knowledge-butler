# 资料 / 笔记检索分流与融合设计（notes-split-search）

> 只读调研，基线 `main` @ `9bb45ac`；未改动任何代码、测试或其他文档。
> 同批调研：`docs/research/notes-split-db.md`（拆分与迁移）、`notes-split-surface.md`（接口面）、`notes-split-model.md`（笔记模型/head chunk）。
> 本文只回答检索层：**当前为什么串、拆库后怎么路由、`target=all` 怎么融合、rerank 放在哪、笔记检索怎么增强、对外契约怎么保持兼容、测试怎么防回归。**
>
> 一句话：**拆库是消除串 kind 的必要条件，但不是充分条件。** `target=sources/notes` 必须只打开对应的库；`target=all` 必须“每库各自召回 + 池子预留 + 结果配额”，不能把两库候选拼成一个 RRF 池后只取 24 条——真实库里 19,668 条资料块对 47 条笔记块，拼池会把笔记直接挤出候选。

---

## 0. TL;DR

1. **当前 bug 的根因不是排序，而是候选生成**：关键词通道 `_filter_sql()` 有 `target→kind` 与 `line` 过滤（`server/kb/search.py:230-240`），但向量通道 `_vector_hits()` 的签名里根本没有 `target/line`（`server/kb/search.py:315-346`），它经 `vector_math.top_hits()` 对**全库**矩阵做 argpartition（`server/kb/vector_math.py:119-152`），`vec_rows()` 也只有 `dim` 条件（`server/kb/db.py:709-718`）。向量命中随后**原样**并入 RRF（`search.py:484-518`），再一起 boost、截 24、rerank（`search.py:520-579`）。
2. **逐 target 的现状**：
   - `target=sources`：关键词只出资料，但向量出全库 → 笔记会被带进资料结果，甚至被 rerank 顶到最前；标题 boost 还会给笔记加分（`search.py:397-421`）。
   - `target=notes`：关键词只出笔记，但向量出全库 → 资料会混进笔记结果；更常见的是**笔记在全局向量 top40 里排名靠后，根本进不了 24 条 rerank 池**，返回结果全是资料。
   - `target=all`：两条通道都没有跨 kind 的配额/权重，按混合 RRF 分自然排序；哪边语料多、哪边赢，不可控。
   - `line`：只对关键词通道的笔记生效；向量把其他线的笔记和全部资料拉进来，`target=notes&line=X` 被静默击穿。
3. **推荐路由**：`sources` → 只开资料库（`index.sqlite`）；`notes` → 只开笔记库（`notes.sqlite`）；`all` → 两库都开，但**每库独立走同一套 FTS/trgm/LIKE/向量/RRF**，得到两个 lane，再做“池子预留（默认 16 资料 + 8 笔记）+ 结果配额（笔记默认 ≤ floor(k×25%)）+ 相关性门槛”，最后按 rerank 分排序。**不要把两库候选拼成一个 RRF 池再截 24 条。**
4. **rerank 推荐一次混合调用**：把 16+8 条 lane 候选放进同一个 rerank 请求（`embed.py:318-359` 本来就发送全部 documents，`top_n` 只截返回），分数同一模型逐对可比；分库两次 rerank 只在两库使用不同 rerank 模型时才值得，当前不需要。
5. **API 只加不缩**：HTTP 新增可选 `mix`、`type`、`tag`；`results` 字段与 `target/mode/line/k/debug` 语义不变；`degraded` 新增 `notes_index_missing`/`sources_index_missing`/`note_vectors_missing` 等取值；MCP `kb_search` schema 不动，新增 `kb_notes_search` 薄封装；`all_collections` 合并后要重新按 kind 配额，而不是简单按 score 截 k。
6. **测试必须先红后绿**：至少两条硬断言——`target=sources` 任何情况下不返回 note（含强制向量注入、rerank 把 note 排最前两种构造）；`target=notes` 在“30 条资料向量都比唯一相关笔记更近”时仍能返回该笔记（或至少进入候选池）。现有 e2e 无密钥（`tests/e2e.py:511-519`），只测到关键词路径，**测不到本 bug**。

---

## 1. 当前实际行为与 bug（逐 target）

### 1.1 调用链

```
GET /collections/{id}/search
  -> httpd._search_params()            httpd.py:878-894
  -> service.search()                  service.py:1464-1494
  -> search.search()                   search.py:424-595
       ├─ _run_match(chunk_fts)        search.py:243-265  ── _filter_sql()
       ├─ _run_match(chunk_trgm)       search.py:243-265  ── _filter_sql()
       ├─ _run_like()                  search.py:268-294  ── _filter_sql()
       ├─ _vector_hits()               search.py:315-346  ── 无 target/line
       │    └─ vector_math.top_hits()  vector_math.py:119-152 ── 全库 argpartition
       ├─ RRF 累加                     search.py:475-518
       ├─ title/heading boost          search.py:397-421, 520-523
       ├─ 去重 + 截 RERANK_POOL=24     search.py:528-541
       ├─ rerank（混池）               search.py:547-579
       └─ 归一化/排序/top k            search.py:581-594
  -> service._enrich_search_pdf()      service.py:1494+（只给有 page 的命中补 PDF 页）
```

关键常量：`RRF_K=60`、`RECALL_LIMIT=40`、`RERANK_POOL=24`、`RERANK_TOPN=8`（`server/kb/search.py:19-22`）；`TITLE_BOOST=1.25`、`HEADING_BOOST=1.15`（`search.py:26-27`）。

### 1.2 逐 target 行为矩阵

| target | 关键词通道（FTS/trgm/LIKE） | 向量通道 | 最终 rerank | 实际结果 |
|---|---|---|---|---|
| `sources` | `d.kind='source'`（`search.py:233-235`） | **全库**（`search.py:315-346`） | 混池（source+note） | 资料里混入笔记；笔记可被 rerank 顶到最前 |
| `notes` | `d.kind='note'`，再 `line`（`search.py:233-239`） | **全库**，且 40 条召回里资料占绝大多数 | 混池 | 资料混进笔记；相关笔记若全局排名 >24，直接消失；`line` 被击穿 |
| `all` | 无 kind 过滤（`search.py:233-235` 只对两个单 target 生效） | 全库 | 混池 | 两边按混合 RRF 自由竞争；无配额，笔记多时淹资料，资料多时淹笔记 |

补充事实：

- `line` 的语义是“笔记限该 line，资料始终保留”：`_filter_sql()` 写的是 `(alias.kind!='note' OR alias.line_id=?)`（`search.py:236-239`）。因此 `target=all&line=X` 只约束笔记，资料不受影响；`target=notes&line=X` 才等价于 `kind='note' AND line_id=X`。
- `mode=vector` 并不是纯向量：三个关键词池在 `search.py:468-473` **无条件**执行，`mode` 只控制是否加向量（`search.py:484`）。因此测试“纯向量路径”不能假设 `mode=vector` 关掉了关键词。
- 查询词经过 `_weight_terms()` 后若为空（全停用词/太短），`search.py:454-456` 会在走向量之前直接返回 `no_match`；纯语义查询使用短英文词时要注意。

### 1.3 `target=sources`：笔记从哪进来

三条路径，按发生顺序：

1. **向量召回**：`_vector_hits()` 没有 kind 参数（`search.py:315-346`），`top_hits()` 对全部 `vec` 行做 `argpartition`（`vector_math.py:140-142`），`vec_rows()` 只有 `dim` 条件（`db.py:709-718`）。笔记块完全可能出现在全局 top 40。
2. **RRF 合并**：向量命中在 `search.py:501-502` 同样累加 `1/(RRF_K+rank)`；`search.py:504-518` 只补 `kind/slug/title/line_id/note_type` 等展示字段，**没有一行做 `kind` 或 `line` 过滤**。
3. **加权与重排**：`_apply_title_heading_weights()`（`search.py:397-421`）对全 kind 候选乘 `TITLE_BOOST`/`HEADING_BOOST`；24 条混合池送 rerank（`search.py:550-579`），rerank 只看 `(heading+"\n"+text)[:4000]`（`search.py:553`），**不看 kind**，所以笔记可以被排到资料前面。

**本地复现（临时目录、fake provider、未写仓库）**：dim=4，`has_key=True`，`embed_query=[1,0,0,0]`；3 条 source 正文含查询词，1 条 note 正文措辞完全不同但向量最近；`rerank` 抛错走回退：

- `target=sources, k=6, mode=hybrid` → `kinds = [source, source, source, note]`，note 的 `score=0.512` 排在最后。**资料检索返回了笔记。**
- 把 fake rerank 改成“把 note 文档排最前”，`target=sources, k=2` → `kinds = [note, note]`。**资料检索的前两条全是笔记。**

### 1.4 `target=notes`：被资料淹没的两条路径

- **关键词通道是对的**：`_filter_sql()` 会加 `d.kind='note'`，再按 `line` 过滤（`search.py:230-240`）。问题在另外两条：
  - 向量通道全库召回。资料块数量通常是笔记块的几十到几百倍，笔记块在全局向量排序里很难进前 40；进了前 40 也还要和资料一起争 24 条 rerank 池。
  - 标题/heading 的 boost 只作用在“已经进入候选”的 chunk 上；如果笔记正文与 query 没有共同词、标题也不是完全匹配，它连候选都没有。
- **复现 A（串 kind）**：同一组数据，`target=notes, k=6` → `[note, source, source, source]`。笔记虽然排第一，但结果里出现了资料。
- **复现 B（淹没）**：30 条 source chunk 的向量都设成 `[1,0,0,0]`，唯一相关 note 的向量是 `[0.99,0.14,0,0]`（在 31 条里排第 31）；query 是纯语义的“解释一下这段音乐的含义”，`target=notes, k=3` → `[source, source, source]`（S29/S28/S27），`degraded=["rerank"]`；`target=all` 同样全是 source。**笔记在 RECALL_LIMIT=40 之内，但在 RERANK_POOL=24 之外，被截掉了。**
- **复现 C（line 被击穿）**：`target=notes&line=L1`，另建一条 L2 笔记且其向量更近 → 结果 `[N2(L2), N1, S2, S1, S0]`。关键词通道守住了 L1，向量通道把 L2 和资料都带了进来。

### 1.5 `target=all`：没有配额，只有“谁多谁赢”

- 关键词池不按 kind 过滤（`_filter_sql()` 只对 `sources|notes` 生效，`search.py:233-235`）；向量池全库。两类候选进同一个 `scores` 字典（`search.py:475-518`），按同一个 RRF 公式累加，然后截 24、rerank、取 top k。
- 真实库（只读，见 `notes-split-db.md` §1.2）：baroque 的 `index.sqlite` 有 51 个 doc（44 source / 7 note），19,715 个 chunk/vector，其中 source 19,668、note 47；**笔记块只占 0.24%**。在这种体量下，“all 按分数自然排序”实际上就是“资料排序，偶尔夹一条笔记”。
- 反向也不安全：如果某个 line 的笔记很多、查询又偏笔记，`all` 的 top k 可以被笔记占满，资料被挤掉。当前没有任何 `mix/quota/weight` 参数。
- 复现 B 的 `target=all` 与 `target=notes` 结果相同（全 source），说明当前 `all` 在小 k 下对笔记没有最低可见性。

### 1.6 相邻缺陷（不属于本 bug，但拆库/改检索时会撞上）

| 缺陷 | 证据 | 影响 |
|---|---|---|
| `collection.rerank["enabled"]` 被忽略 | `search.py:550` 只检查 `mode/provider.has_key/status`，没有检查 `(collection.rerank or {}).get("enabled", True)`（该字段在 `store.py:123-133` 生效，UI 有开关） | 用户关掉 rerank 仍然会调用，延迟/成本不降 |
| 笔记向量缺失被静默 | `notes.py:185-190` 只在有 key 时 `embed_chunks`，失败 `mark_stale("embedding_failed")`；但无 key 时写笔记不 embed，之后配 key 也不会自动补；`search.py:499-500` 只在**整个向量通道为空**时标 `no-embedding` | `target=notes` 仍返回关键词/资料命中，用户不知道笔记没有向量；复现：`degraded` 只有 `["rerank"]`，没有 `no-embedding` |
| 全局 `mark_fresh`/`mark_stale` | `notes.py:184` 每次笔记索引成功都 `mark_fresh()`；`store.py:192-211` 是整库 meta | 笔记保存可能把资料库的 stale 状态清掉；笔记 embedding 失败会把整库标记 stale，资料向量检索一起停 |
| 标题不进 FTS/向量 | `chunking.build_note_chunks(body)` 只切正文（`chunking.py:269-295`）；`_chunk()` 的 text 不拼 heading/title（`chunking.py:151-165`）；`search.py:397-421` 的 title boost 只在候选已存在后生效 | 只命中标题的笔记搜不到；`tldr` 字段当前根本不存在（`frontmatter.py:23-34` 的 `NOTE_ORDER` 无 tldr，全仓库 grep 无结果） |
| 笔记多 section 占满结果 | 去重键是 `(doc_id,page,heading)`（`search.py:528-541`），一篇笔记的多个 heading 算多条 | `target=notes` 的 top k 可能被同一篇笔记的多个 section 占满；`all` 中一篇笔记就能吃掉多个配额 |
| `vec.model` 不校验 | `top_hits()` 只按 `dim` 过滤 BLOB 长度（`vector_math.py:64-83`）；`vector_stats()` 才按 model 统计（`db.py:491-541`） | 换模型后若 meta 已更新但 vec 行混杂，可能用旧模型向量（边缘） |
| 矩阵缓存全局失效 | `_signature()` 含 `index.sqlite` 与 `-wal` 的 mtime/size（`vector_math.py:47-61`） | 任何笔记保存都会让资料矩阵缓存失效；拆库后必须按角色分缓存键 |

---

## 2. 新路由设计

### 2.1 前提：物理分库（方案 B）

沿用 `notes-split-db.md` 的推荐：每个 collection 两个 SQLite 文件，同 schema：

```
<collection>/
  index.sqlite     # 只放 kind='source'（资料）
  notes.sqlite     # 只放 kind='note'（笔记）
```

- `CollectionDB` 已经按 path 参数化（`db.py:32`），schema 可直接复用（`db.py:157-238`）。
- 迁移时 note chunk id 重映射到 `1<<40` 基址（`notes-split-db.md` §3.7），这样 `get_chunk` 双查不会误中；新增笔记从基址以上递增。
- `format_version` 升 2，旧版本拒绝读取拆库后的 collection（`notes-split-db.md` §4.13）；迁移/重建不在本文范围。

本文假设 `Collection` 新增：

```python
collection.index_path        # index.sqlite（已有，store.py:96-98）
collection.notes_index_path  # notes.sqlite（新增）
collection.db                # 资料库（保持旧名，避免 12-15 个调用点全改）
collection.notes_db          # 笔记库（新增）
collection.search_db(role)   # role: "sources"|"notes"
```

`target` 决定打开哪个库，而不是“打开一个库再过滤”：

| target | 打开的库 | 说明 |
|---|---|---|
| `sources` | 只 `index.sqlite` | 不碰 `notes.sqlite`；物理上不可能返回 note |
| `notes` | 只 `notes.sqlite` | 不碰 `index.sqlite`；物理上不可能返回 source |
| `all` | 两个都开 | 两个 lane 各自召回，再融合（§3） |

这样做的直接收益：`target=sources`/`notes` 的“串 kind”不是靠过滤补丁，而是**查询面根本看不到另一个库**。即使某天有人把 `_vector_hits` 写成全库，也只会扫当前库。

### 2.2 lane 内部管线

`search.py` 的每个通道都加 `db`（或 `role`）参数，函数体基本不变：

```python
def _run_match(collection, table, terms, target, line, db, extra_where=None): ...
def _run_like(collection, terms, target, line, db): ...
def _vector_hits(collection, query, provider, db, role, stats=None): ...
def _vector_hits_python(collection, query_vector, dim, db): ...
```

lane 管线：

```
lane_candidates(role, query, target_filter, limit):
  terms = _weight_terms(query)
  pools = []
  pools += _run_match(db, "chunk_fts", terms, target, line)   # 若 trigram_ok
  pools += _run_match(db, "chunk_trgm", terms, target, line)
  pools += _run_like(db, terms, target, line)
  if use_vectors and provider.has_key and lane_status == "ok":
      pools += _vector_hits(db, query, provider, role)
  # 每个池内 rank 从 1 开始，累加 1/(RRF_K+rank)
  # title/heading boost 只在 lane 内、候选已存在后做
  dedupe: sources 用 (doc_id,page,heading)
          notes   用 doc_id（一篇笔记只留一个代表 chunk，见 §5.4）
  cap lane_pool_size
  return ranked candidates  # 每项带 kind, chunk_id, score, channels
```

要点：

- **`_filter_sql()` 在 lane 内仍然调用**：单库时 `d.kind=?` 退化为常量条件，但保留它可以防止未来把两个 kind 放回一个库；`line` 在 notes lane 继续生效，sources lane 不传 line（保持现有“line 只约束笔记”的语义）。
- **状态/trigram 按库取**：`index_status()` 要能按 role 查（`notes.sqlite` 的 meta 独立），不能再用一个全局 `status` 同时决定两个 lane。`trigram_ok` 也按库（`chunk_trgm` 是否存在）。
- **候选键用 `(kind, chunk_id)`**：虽然 id 偏移后 int 不冲突，显式带 kind 可读、可测、日志清楚。
- **lane 内 RRF 的 rank 从 1 开始**：每个 lane 自己编号；**跨 lane 不做分数相加**（§3.1）。

### 2.3 `target=notes` 的 line/type/tag 过滤位置

- `line`：继续走 `_filter_sql()` 的 `(kind!='note' OR line_id=?)`；单库时等价于 `line_id=?`。必须在 SQL 里过滤，不能等向量 top 40 回来再丢——否则目标 line 的笔记可能被其他 line 挤出 40。
- `note_type`：`doc.note_type` 有值（`db.py:157-180`），SQL 直接加 `d.note_type=?`；当前 `search()` 没有这个参数，新增可选 `type`。
- `tag`：`doc.tags_json` 没有索引；语料小（真实库 7 篇笔记）时两种都可：
  - SQL `EXISTS (SELECT 1 FROM json_each(d.tags_json) WHERE value=?)`（SQLite JSON1 随 Python 自带）；
  - 或先用 `db.list_docs(kind="note", line_id=?, note_type=?)`（`db.py:411-429`）拿 doc_id 集合，再 `IN (...)` 过滤。后者不依赖 JSON1，推荐先做。
- **过滤必须在召回 SQL / 向量候选生成之前**：`vec_rows()` 要能接受 `doc_ids`/`kind`/`line`，或在矩阵加载时带一份 `chunk_id → (kind, line_id)` 的元数据，评分后、`argpartition` 前做 mask（§2.4）。先取全库 top 40 再过滤，等于把过滤变成“降级”，`target=notes` 仍可能 0 条。

### 2.4 向量候选过滤：三种实现与取舍

| 实现 | 做法 | 优点 | 缺点 |
|---|---|---|---|
| A. SQL JOIN 过滤 | `vec_rows` 增加 `role/kind/line/type`，`SELECT v.chunk_id,v.v FROM vec v JOIN chunk c ON c.id=v.chunk_id JOIN doc d ON d.doc_id=c.doc_id WHERE ...` | 语义最直白；过滤在候选生成前 | 每次查询多一次 JOIN；矩阵缓存仍要全量加载，只是行少了 |
| B. 矩阵 + 掩码（推荐） | 矩阵加载时多取一份 `chunk_id→(kind,line_id,note_type)`；`scores[~mask] = -inf` 后再 `argpartition` | 一次加载、多次查询；单库内天然无串 kind；line/type 过滤仍是 O(n) 掩码 | 元数据与矩阵要同一把锁/同一份缓存；`vec_rows` 需多返回列或另查一次 |
| C. 按 scope 建独立矩阵 | `vector_math._CACHE` 的 key 加 `(role, kind, line?)`，每个 scope 一个矩阵 | 查询最快；`target=notes` 只有 47 行 | scope 组合多（line/type/tag）会复制矩阵；只适合 role/kind 两级 |

**推荐 A+B 组合**：

- 拆库后，role 已经由 `db` 决定，A 的 `kind` 条件可以省掉，但 `line/type/tag` 仍要下推；`vec_rows(db, dim, doc_ids=None)` 增加可选 `doc_ids`，内部 JOIN 一次 `chunk` 即可。
- `vector_math.top_hits()` 增加 `mask`（或 `allowed_chunk_ids`）参数：**在 `np.argpartition` 之前**把不允许的位置设 `-inf`（`vector_math.py:137-142`）。绝不能先取 top limit 再过滤——这是当前“笔记被 24 池截掉”的同类错误。
- 缓存 key 加 `role`（`vector_math.py:47-61`），资料矩阵只签名 `index.sqlite*`，笔记矩阵只签名 `notes.sqlite*`；否则编辑笔记会把资料矩阵缓存打掉（§1.6）。

### 2.5 `target=all` 的两 lane 候选

`all` 的候选构建不要复用单 target 的 `search()` 再拼结果（会重复打开库、状态判断混乱）。推荐：

```python
def search_all(...):
    src_pool  = lane_candidates("sources", limit=SOURCE_POOL)   # 默认 16
    note_pool = lane_candidates("notes",   limit=NOTE_POOL)     # 默认 8
    if rerank_active:
        ranked = rerank_mixed(query, src_pool + note_pool)      # 一次调用，top_n=len
    else:
        ranked = merge_by_lane_rank(src_pool, note_pool)        # 无 rerank 回退
    selected = apply_quota_and_gate(ranked, k, mix)             # §3
    return finalize(selected)
```

- 两个 lane 各自做关键词/向量/RRF/boost/dedupe；`score` 在 lane 内可比。
- `all` 的 `line`：只传给 notes lane（sources lane 不传），与现有语义一致。
- 两个 lane 的 `degraded` 合并去重；某个 lane 缺失不应让整个 `all` 失败（§6.3）。

### 2.6 状态、缓存、重建的接口

| 位置 | 现状 | 拆库后 |
|---|---|---|
| `Collection.index_status()` | 单库 meta（`store.py:162-181`） | 新增 `index_status(role)`；聚合 `index_status()` 保持“两库最差”兼容 |
| `Collection.vector_summary()` | 全库统计（`store.py:265-307`） | 按 role 统计；summary 里新增 `indexes.{sources,notes}`，平铺字段聚合（surface 文档 §1.2） |
| `vector_math._signature()` | 只含 index.sqlite（`vector_math.py:47-61`） | 加 role；notes 用 notes.sqlite 的 mtime/size |
| `backfill_vectors()` | 不分 kind（`ingest.py:945-990`） | 加 role 或跑两次 |
| `reindex_collection()` | `list_docs()` 含 notes，note 分支重切（`ingest.py:790-900`） | 资料库只遍历 source；note 分支改为 notes 库（`notes-split-db.md` §4.10） |
| `get_chunk()` | 单库（`search.py:618-644`） | 先资料库、未命中再笔记库；id 偏移保证不误中 |
| `outline()` | note 用 `build_note_chunks`（`search.py:659-691`） | note 走 notes 库 |
| `_citation()` | 已按 kind 分支（`search.py:353-363`） | 无需改 |

**重建入口**：`POST /admin/reindex` 增加可选 `index=all|sources|notes`（`httpd.py:766-773` → `service.py:1592-1710`），默认 `all`；`mode=vectors` 时两库都要补。拆库迁移/重建本身见 db 与 surface 文档，本文只要求检索层按 role 调用。

---

## 3. `target=all` 的合并策略

### 3.1 为什么不能“拼成一个 RRF 池”

同批 `notes-split-db.md` §4.9 建议“RRF 的 rank 在合并后的列表上重新编号，避免两库各 rank 1”。这个建议解决了“双 rank 1 被重复加分”的问题，但没有解决**池子容量**问题：

- 真实库 19,668 source chunk vs 47 note chunk。若把两库同一通道的结果拼成一个 40 条召回池，再按合并 rank 编号，笔记的 rank 会被资料尾部推到 24 名之外；`RERANK_POOL=24` 一截，笔记连 rerank 都进不去。
- 如果只把两库各自 top 40 拼成 80 条再截 24，同样会被资料数量淹没；而且两库各有一个 rank 1，直接相加会重复计分。
- 因此：**RRF 只在 lane 内计算，跨 lane 不做分数相加；跨 lane 用“池子预留 + 结果配额”融合。** 这与 db 文档“避免双 rank 1”的目标一致，但实现路径不同：不是把两份列表拼成一个池，而是承认两个池的存在，分别给配额。

### 3.2 策略对比

| 策略 | 机制 | 资料被笔记污染 | 笔记在 all 中的可见性 | 跨库分数 | 实现/兼容 | 评价 |
|---|---|---|---|---|---|---|
| S0 现状 | 全库向量 + 单池 RRF + 混池 rerank | 高（复现 A/C） | 低（复现 B，24 池截断） | 混合分，无 kind 概念 | 已有 | 必须改 |
| S1 拆库 + 统一 RRF（拼池） | 两 lane 候选拼一个池，rank 重编号，取前 24 再 rerank | 单 target 低；all 中笔记多时仍可挤占资料 | **仍低**：47 条笔记在 19,668 条资料里很难进 24 | 同一公式，但 rank 被语料量压缩 | 中 | 不推荐单独使用 |
| S2 加权 RRF | 笔记贡献乘 `w_note`（如 0.7），再统一排序 | 中：软权重，笔记多时仍可占满 | 中：权重降低，反而更难被发现 | 同公式 | 低 | 可作为 fallback，不推荐默认 |
| S3 结果强制配额 | `q_note=floor(k×mix)`，笔记不足回填、超出截断 | 低（硬上限） | 高（保底） | 排序仍用 lane 分/rerank | 低 | 简单，但可能给资料查询塞一条无关笔记 |
| **S4 池预留 + 结果上限 + 门槛（推荐）** | 16+8 池；rerank 后按 lane 选；笔记 ≤ `q_note`；相关度达标才保留 | 低 | 高（8 条笔记必进 rerank） | rerank 分同一模型可比；无 rerank 用 lane rank 代理 | 中 | 同时满足“资料不被污染”和“笔记不被淹没” |
| S5 分段返回 | `results` 里按 kind 分两段，或加 `sections` | 低 | 高 | 各自排序 | 高：改变消费方式 | 可作为 v2 可选字段，不作为默认 |

### 3.3 推荐默认：S4

**两层配额：**

1. **候选池预留（防“进不了 rerank”）**：`SOURCE_POOL=16`、`NOTE_POOL=8`，总 24，与现有 `RERANK_POOL` 对齐。即使资料有 19,668 条，也固定给笔记 8 个 rerank 名额。
   - 动态调整：`mix=0` 时 `NOTE_POOL=0`，不开 notes lane；`mix=1` 时 `NOTE_POOL=24`；`k` 很大而 `q_note` 超过 8 时，可按 `min(24, max(8, q_note+2))` 提高，但保持总池 24。
   - 笔记库不足 8 条时按实际条数；没用掉的笔记名额可以回填给资料，但总池不超过 24（避免某个 lane 反向挤压）。
2. **结果上限（防“笔记淹没资料”）**：`q_note = floor(k × mix_notes)`，默认 `mix_notes=0.25`。
   - `k=6 → 1`；`k=8 → 2`；`k=12 → 3`；`k=10 → 2`；`k=4 → 1`；`k=3 → 0`；`k=2/1 → 0`。
   - `q_source = k - q_note`；笔记结果超过 `q_note` 时，丢掉 rerank 分最低的笔记，用后面的资料补足；资料不足时允许笔记回填（结果总数优先）。
   - `mix` 是**上限**，不是必须填满：没有相关笔记时，全部返回资料，不强行塞笔记。
3. **相关性门槛（防“资料查询被塞笔记”）**：只在 `rerank` 可用时用分数门槛；否则用 lane 内信号。
   - rerank 可用：`note_top_score >= NOTE_GATE × source_top_score`（初始 `NOTE_GATE=0.5`，可调/可 debug）才保留笔记配额；否则 `q_note=0`，资料填满。
   - 无 rerank：若笔记 lane 的最佳候选来自关键词/trigram/LIKE（`channels` 含 keyword 位），或 lane 内原始 RRF 分 ≥ `0.6 ×` 资料 lane 最佳，则保留最多 `q_note`；否则不保留。
   - 这个门槛是启发式，必须写进 debug，并在测试里固定 fake rerank 分数，避免“看起来能过、换模型就挂”。

**最终排序：**

- rerank 可用：`score = rerank.relevance_score`，按降序；配额只决定“选谁”，不改变分数。
- rerank 不可用：`score = 1/(RRF_K + lane_rank)`（lane 内 dedupe 后的名次），同分时 `sources` 在前；这样 `score` 仍是全局可比的“排序键”，老客户端按 score 降序不会打乱。
  - 注意：这不是把两 lane 的 RRF 和相加，而是**用 rank 做跨 lane 的可比代理**；lane 内部的先后仍由 lane RRF 决定。
- 如果 lead 更希望“资料绝对优先”，可把无 rerank 的 `score` 改成 `sources` 先、`notes` 后，但会破坏“按 score 排序”的客户端契约；默认不这么做。

**默认值理由：**

- 25% 是“资料为主、笔记可发现”的折中：真实库笔记只占 0.24%，25% 已经远高于语料占比；k=6 给 1 条，足够回答“有没有相关笔记”。
- 池子 16+8 让笔记必进 rerank，解决复现 B；结果上限 25% 解决“笔记多时淹资料”；门槛解决“资料查询被塞无关笔记”。
- 不建议默认 `w_note=0.7` 的加权 RRF：权重是软的，笔记数量多时仍可占满；而且降低权重会让笔记更难被发现，和“笔记检索要能用”冲突。

### 3.4 可选：分段返回（v2）

如果产品希望 UI 明确分区，可在 `results` 之外新增：

```json
{
  "results": [...],           // 兼容：仍按上述规则扁平返回
  "sections": {
    "sources": [...],
    "notes": [...]
  }
}
```

`results` 仍是主契约，`sections` 只是可选；这样老客户端不受影响，新 UI 可以分栏。不要在 v1 把 `results` 改成嵌套结构。

### 3.5 配置与覆盖

- collection 级默认：`collection.json` 增加 `"search": {"mix": {"notes": 0.25}}`；`Collection.search_mix` 读取，缺省 0.25；`PATCH /collections` 允许写 `search`（`service.py:788-892` 现在只接受 name/description/embedding/rerank，需要扩 key 与校验）。
- 查询级覆盖：`?mix=0.4`（仅 `target=all` 有意义；`target=sources/notes` 忽略或 400，建议忽略并在 debug 标注）。
- 校验：`0 ≤ mix ≤ 1`，非法值 `bad_request`；`mix=0` 等价 `target=sources`（但保留 `all` 的返回结构），`mix=1` 等价 `target=notes`。
- 不在 query 里暴露 `SOURCE_POOL/NOTE_POOL`；需要调参时放 debug/内部配置，避免契约膨胀。

---

## 4. rerank 方案与跨库分数可比性

### 4.1 三种放法

| 方案 | 调用次数 | 输入 | 分数可比性 | 成本/延迟 | 评价 |
|---|---|---|---|---|---|
| R0 现状：混池 rerank | 1 | 24 条（source+note 混合） | 同一模型逐对可比 | 1× | 排序本身没问题，问题是候选池被资料占满 |
| R1 分库 rerank | 2（sources 一次、notes 一次） | 各 24 条 | 同一模型下仍可比；若两库用不同 rerank 模型则不可比 | 2× | 只有“两库独立模型/独立 topN”才值得；当前不需要 |
| **R2 一次混合 rerank（推荐）** | 1 | 16 source + 8 note（动态） | 同一模型逐对可比 | 1×（`embed.py:336-340` 发送全部 documents，`top_n` 只截返回） | 保留 S4 的池预留，成本不增 |

**结论**：用 R2。两 lane 各自产生候选后，合成一个 24 条列表，调用一次 `provider.rerank(query, documents, top_n=len(documents))`。`top_n` 必须传 `len(documents)` 才能拿到全部 24 条分数；当前 `search.py:556` 传的是 `min(max(k,8),24,len)`，在 `k<24` 时会截断返回，导致部分候选没有分数——拆库后要改。

### 4.2 跨库分数可比性

- `Provider.rerank()` 返回的是 **同一 query 与每条 document 的 relevance_score**（`embed.py:318-359`），同一模型、同一 query 下逐对可比；不同 collection 只要用同一个 rerank 模型/配置，分数也大致可比（`all_collections` 场景）。
- 不可比的情况：
  - 不同 rerank 模型/不同 `base_url`（collection 级 `rerank` 可配，`store.py:123-133`）；
  - 一个库 rerank 成功、另一个失败（不能把 rerank 分和 RRF 分混排）；
  - 不同 query 之间（本来就不该比）。
- 处理：
  - `all` 在一个 collection 内只调用一次 rerank，天然同一模型；`all_collections` 由 MCP/宿主逐库调用，若各库 rerank 配置不同，**不要跨库按 score 硬排**；先按库内规则取配额，再按库轮转/加权合并（§6.4）。
  - 某库 rerank 失败：该库整体回退到 lane rank 分数，`degraded` 加 `rerank`；不要把失败库的 RRF 分和成功库的 rerank 分放一起排序。

### 4.3 rerank 关闭/失败的回退

- 先修 `search.py:550`：`if mode != "keyword" and provider and provider.has_key and status == "ok" and (collection.rerank or {}).get("enabled", True):`。
- 关闭或失败时：
  - 不调用 rerank；
  - `all` 用 §3.3 的 lane rank 代理分 + 配额/门槛；
  - 单 target 用 lane 内 RRF 分（保持现状的归一化方式，避免单库行为漂移）。
- 不要用“缺失 rerank 分的文档记 0”再统一排序：这会把未打分的候选系统性压低；要么全部回退，要么对缺失项用 lane rank 分补齐并标记 `degraded`。

### 4.4 性能

- 24 条文档的 rerank 请求与现状同量级；拆库后 `target=sources` 不再发送笔记、`target=notes` 不再发送资料，单 target 的 rerank 输入更小。
- 向量矩阵：资料 19,668×1024（约 80MB float32），笔记 47×1024（约 188KB）；拆库后总内存不增（少了 47 行），但**缓存要按 role 分开**，否则每次笔记写入都会让资料矩阵 miss（`vector_math.py:47-61`）。
- `target=notes` 的 FTS/trgm 查询只扫 47 条块，延迟应低于现状；`target=all` 多一次 lane 查询，但 rerank 仍一次，P95 目标不超过现状 20%。

---

## 5. notes 专用检索增强（取舍）

### 5.1 title / tldr / heading

现状：

- 笔记 chunk 只来自正文：`build_note_chunks(body)`（`chunking.py:269-295`），`_chunk()` 的 `text` 只取正文切片，不拼 title/heading（`chunking.py:151-165`）。
- `chunk.heading` 存的是 `heading_path`（`" > "` 连接），但 FTS 只索引 `chunk.text`（`chunk_fts` 是 `content='chunk'` 的外部内容表，`db.py:195-200`）；heading 不参与关键词召回。
- `search.py:397-421` 的 title/heading boost 只对**已进入候选**的 chunk 生效；标题命中但正文不含 query 的笔记，根本进不了候选。
- `tldr` 字段当前不存在：`frontmatter.NOTE_ORDER` 只有 id/title/collection/line/type/tags/sources/created/updated/rev（`frontmatter.py:23-34`），全仓库 grep 无 `tldr`。

建议（与 model 文档对齐）：

| 阶段 | 做法 | 收益 | 成本/风险 |
|---|---|---|---|
| 短期（拆库同期） | rerank 的 document 拼上 title：`title + "\n" + heading + "\n" + text`（现在只有 heading+text，`search.py:553`） | 标题相关的候选在 rerank 中排得更准；零 schema 改动 | 只影响已进池的候选，不解决召回 |
| 短期可选 | notes lane 增加 title LIKE 通道（复用 `notes.list_notes` 的 title LIKE 思路，`notes.py:403-445`），只对 note 生效 | 只命中标题的笔记能被召回；无需重建 | 多一个通道；要选代表 chunk/snippet；可作为过渡 |
| P1（model 文档） | 笔记 head chunk：`text=title+"\n"+(tldr or "")`，`heading=NULL`，`char_start=char_end=0`；`embed_text` 拼 `{title}｜{tldr}\n\n{heading_path}\n\n{chunk_text}` | 标题/tldr 同时进 FTS 和向量；正文为空的笔记也能搜 | 需要重建笔记索引；chunk 数 +1/篇；与 model 文档的 P0 字段升级绑定 |
| P1+ | heading 进 FTS（或 head chunk 已覆盖标题，heading 只保留在 rerank 文本） | heading 关键词可召回 | FTS 列/重建成本；语料小，优先级低于 title |

**取舍**：不要把“title/tldr/heading”做成四个独立通道。首选 model 文档的 **head chunk + embed_text**，一次解决 FTS 与向量；在 head chunk 落地前，用 rerank 文本拼 title + 可选 title LIKE 通道过渡。`tldr` 不要为检索单独加列/索引，等 P0 字段落地后由 head chunk 自然覆盖。

### 5.2 type / line / tag

| 过滤 | 现状 | 建议 | 位置 |
|---|---|---|---|
| `line` | 关键词通道支持（`search.py:236-239`）；向量通道不支持 | 继续支持；notes lane SQL/掩码过滤；sources lane 不传 | `_filter_sql` + `vec_rows`/mask |
| `type` | 无搜索参数；`notes.list_notes` 支持（`notes.py:403-445`） | 新增可选 `type`，枚举 `NOTE_TYPES`（`notes.py:16`）；非法值 400 | doc.note_type |
| `tag` | 无搜索参数；tags 只在 note 行/`tags_json`，无索引 | 新增可选 `tag`；小语料用 `list_docs` 先取 doc_id 集合或 JSON1；不建索引 | `doc.tags_json` |

注意：`type/tag` 只对 notes lane 有意义。`target=sources` 传这两个参数应 `bad_request`（避免“看起来过滤了其实没过滤”）；`target=all` 时只过滤 notes lane，sources lane 忽略并在 debug 标注。

### 5.3 时间衰减

- 现状没有时间衰减；`note.updated_at`/`doc.updated_at` 可查（`db.py:157-180`、`231-238`）。
- **不建议默认开启**：
  - 破坏检索可复现性和 golden 评测（`tests/eval_search.py` 是固定期望）；
  - 不解决“串 kind/淹没”这个核心问题；
  - 笔记是长期知识，旧笔记不应因为时间被系统性压低。
- 如需，作为 notes lane 的可选 tie-break：`score *= exp(-λ·age_days)` 或 `score += μ·recency_rank`，默认 `λ=0`；只作用于 notes，不影响 sources；参数进 debug，不改变默认结果。
- 真正需要“复习/到期”时，用 model 文档的 review queue/`next_review` 字段做专用工具，不要混进通用检索排序。

### 5.4 笔记去重与代表 chunk

- 现状去重键 `(doc_id,page,heading)`（`search.py:528-541`）：一篇笔记有多个 heading 就会占多条结果；`target=notes` 的 top k 可能被同一篇笔记的多个 section 占满，`all` 中一篇笔记可能吃掉多个笔记配额。
- 建议 notes lane 在进入 rerank 前按 `doc_id` 去重，保留 lane 分最高的 chunk 作为代表；被丢弃的 section 可在 debug/`sections` 里保留（可选）。
- 代表 chunk 的 snippet：保留原 chunk 文本；citation 仍是 `[[slug]]`（`search.py:353-363`），不因去重改变。
- 如果未来 claim 与 note chunk 同时返回（model 文档 §7.5），它们属于不同 `kind`，不应互相去重；同一 claim 的多条 `same_as` 才折叠。

### 5.5 状态过滤（为 claim 预留）

model 文档计划给 note 增加 `status`（active/conjecture/refuted/superseded/archived/proposed）。当前没有该字段；检索层先不做，但接口设计要留余地：

- 默认只返回 active/conjecture（与 model 文档一致）；`include=all` 才返回 refuted/superseded/proposed。
- 该过滤只作用于 notes lane；不要把 note 状态语义套到 source。
- 在 `type/tag` 之外新增 `include` 参数属于 P2；当前文档只登记，不实现。

---

## 6. API / degraded / debug / MCP 契约

### 6.1 HTTP：只加可选参数

`GET /collections/{id}/search`（`httpd.py:597-601` → `_search_params` `httpd.py:878-894`）：

| 参数 | 现状 | 变更 | 默认 | 说明 |
|---|---|---|---|---|
| `store` | 有 | 不变 | — | 多 store 选择 |
| `q` | 有 | 不变 | — | 空/全停用词仍 `bad_request`/`no_match` 语义不变 |
| `k` | 有（1..50） | 不变 | 6 | 返回条数上限 |
| `mode` | `hybrid|keyword|vector` | 不变 | hybrid | 仍不是纯向量；语义保持 |
| `target` | `all|sources|notes` | 不变 | all | 路由见 §2 |
| `line` | 有 | 不变 | — | 只约束笔记；sources 忽略 |
| `debug` | 有 | 不变 | 0 | 加 lane 信息（§6.3） |
| `mix` | 无 | **新增可选**，0..1 | collection 配置/0.25 | 仅 `target=all`；`sources/notes` 忽略并 debug 标注 |
| `type` | 无 | **新增可选**，`NOTE_TYPES` 枚举 | — | 仅 `target=notes/all` 的 notes lane；`target=sources` 传则 400 |
| `tag` | 无 | **新增可选**，字符串 | — | 同上；小语料 post-filter |

校验顺序：`target`/`mode` 枚举 → `k` 范围 → `mix` 范围 → `type` 枚举 → `tag` 长度（如 ≤64）。非法值 400 `bad_request`，错误体沿用现有格式。

示例：

```
GET /collections/baroque/search?store=st_01...&q=终止式&k=6&target=all&mix=0.3
GET /collections/baroque/search?store=st_01...&q=partimento&k=8&target=notes&line=latin&type=concept&tag=cadence
GET /collections/baroque/search?store=st_01...&q=...&target=sources   # 永不返回 note
```

### 6.2 响应字段与语义

`results` 字段保持不变：`kind/doc_id/slug/title/page/heading/score/snippet/citation/truncated/pdf_page/anchor`（`_make_result` `search.py:366-380`，`API.md:269-285`；`chunk_id` 是既有附加字段）。新增字段只加不缩：

| 字段 | 何时出现 | 说明 |
|---|---|---|
| `score` | 始终 | 排序键；rerank 成功时为 relevance_score；无 rerank 的 `all` 为 `1/(RRF_K+lane_rank)`；单 target 保持现有分 |
| `mix` | debug | 实际生效的 notes 配额比例 |
| `kind`（既有） | 始终 | 不新增顶层 `lane` 字段；lane 信息只在 debug 里 |
| `degraded` | 始终 | 字符串数组；见 §6.3 |
| `debug.lanes` | debug=1 | `{sources:{status,terms,channels,candidates,pool_size,vector_status}, notes:{...}}` |
| `debug.rerank.scope` | debug=1 | `"mixed"`/`"sources"`/`"notes"`；`debug.rerank.pool_by_kind` |
| `debug.quota` | debug=1 | `{note_cap, note_selected, source_selected, backfilled, gate}` |

`target=all` 且 rerank 成功时，`results` 按 rerank 降序；无 rerank 时按 `1/(RRF_K+lane_rank)` 降序，同分 sources 在前。`target=sources/notes` 保持现有排序语义。

### 6.3 degraded 与错误

`degraded` 现有取值（`API.md:265-288`）：`no-embedding`、`rerank`、`stale_index`、`no_match`（既有返回约定）、`rerank_truncated`。保持旧值语义，新增：

| 新值 | 何时 | 影响 target | 说明 |
|---|---|---|---|
| `notes_index_missing` | `notes.sqlite` 不存在或未初始化 | `all`/`notes` | `all` 仍返回资料；`notes` 见下 |
| `sources_index_missing` | `index.sqlite` 不存在 | `all`/`sources` | 对称 |
| `note_vectors_missing` | notes lane 有 chunk 但 `vec` 为空/无 key | `all`/`notes` | 关键词仍可用；不要误报 `no-embedding`（那是“有向量能力但调用失败/未配置 key”的旧语义） |
| `source_vectors_missing` | 对称 | `all`/`sources` | 可选，按需 |
| `lane_error` | 某个 lane 查询异常（损坏/锁） | `all` | 另一个 lane 仍返回；错误进 `debug.lanes[lane].error`，不把整个请求打成 500 |

语义边界：

- `target=notes` 且 `notes_index_missing`：**不能返回 `no_match`**（会让 agent 以为“库里没有笔记”）。建议 HTTP 409，错误码 `notes_index_missing`，`detail` 里给 `POST /admin/reindex {index:"notes"}` 的提示；这与 surface 文档 §1.4 一致。若为了兼容不想新增 409，退化为 `200 + results:[] + degraded:["notes_index_missing"]` 且**不带** `no_match`，但 agent 仍可能误判；推荐 409。
- `target=all` 且 `notes_index_missing`：200，返回资料，`degraded` 带 `notes_index_missing`；不阻塞资料检索。
- `target=all` 且两边都空：`200 + results:[] + degraded:["no_match", ...]`，与现有 `no_match` 一致。
- 某个 lane rerank 失败：`degraded:["rerank"]`，该 lane 回退；不要给未 rerank 的候选记 0 分。
- `mix` 导致笔记配额为 0 且没有笔记：不要加 `no_match`（资料有结果就不算 no_match）。

### 6.4 MCP 与宿主

**MCP `kb_search`**（`mcp_server.py:830-915`，schema `2359-2405`）：

- **schema 不动**：`target` 已三值；`k` 1..12；`mode` 三值；`line`、`debug`、`all_collections` 保持。
- 行为变：`target` 真正路由；`all` 遵守 §3 配额；`all_collections` 逐库查询后**按 kind 重新配额**，不是简单按 score 取 k。
- `no_match` 仍只在“真的没有结果”时返回；`notes_index_missing` 用独立错误码，不要映射成 `no_match`（`mcp_server.py:897-907` 现在会把 daemon 的空结果转 no_match，要区分）。
- 新增 `kb_notes_search`（surface 文档 §2.2 已建议）：query/line/type/tag/k/mode/all_collections，内部固定 `target=notes`；这是薄封装，不改变 `kb_search`。是否本轮做由 lead 定；若不做，至少保证 `kb_search(target=notes)` 可用。

**`all_collections` 的合并**（现在 `mcp_server.py:877-885` 按 score 降序取 k；`retrieval.js:145`、`agent.js:598` 同样）：

- 逐库结果先按库内 §3 规则排好；跨库合并时：
  1. 按库内配额取每个库的 source/note 候选；
  2. 跨库按 `kind` 再配额（默认 75/25），而不是把所有库的 score 放一起截 k；
  3. 若某库 `notes_index_missing`，该库只贡献 source，degraded 汇总，不失败。
- 跨库 score 可比的唯一情况是同一 rerank 模型；否则按库轮转/加权，不要硬排。
- `collection_errors`/`partial_errors` 语义不变：某库请求失败仍记 partial；某 lane 缺失不是 partial。

**宿主**：

- `src/host/retrieval.js:82-153` 的 `params` 加 `mix/type/tag` 透传（仅当目标支持）；`searchScoped` 的 `sort + slice` 改为“按库内规则取，再跨库配额”，至少不要在所有场景下重新按 score 全局排序。
- `src/host/agent.js:528-610` 的 `kb_search` target 枚举不变；`crossAll` 的 `sort((a,b)=>b.score-a.score)`（`agent.js:598`）同样要加 kind 配额；否则 MCP 修好了，宿主仍会把笔记排没。
- 不在宿主暴露 `mix` 的 UI 必填项；默认值即可，设置页可后置。

### 6.5 向后兼容清单

| 场景 | 兼容性 |
|---|---|
| 老客户端只传 q/k/mode/target/line/debug | 全部仍可用；`target=sources` 从“可能返回 note”变为“只返回 source”，是**修复**不是破坏 |
| 老客户端按 `score` 降序排序 | `all` 无 rerank 时 score 仍是全局可比排序键；单 target 分不变 |
| 老客户端不认识 `degraded` 新值 | 字符串数组，忽略未知值即可；不改变旧值含义 |
| 老客户端不传 `mix/type/tag` | 默认行为；`type/tag` 为空即不过滤 |
| MCP `kb_search` 旧 schema | 不变；新增 `kb_notes_search` 不影响旧调用 |
| `all_collections` 旧语义“按 score 合并” | 结果更偏向资料/笔记配额；这是行为修复；文档要写明 |
| `get_chunk` 用旧 note chunk id | 迁移把 note id 重映射到 2^40；旧 id 不再有效，需迁移期兼容（见 db 文档） |
| `outline` note | 走 notes 库；返回字段不变 |
| API 文档 | 更新 `docs/API.md` 的 search 段（`265-288`）、all_collections 段（`441`）、degraded 枚举、`summary.indexes` |

---

## 7. 测试清单

### 7.1 必须的红线（先写红，修后转绿）

| ID | 构造 | 断言 | 覆盖的 bug |
|---|---|---|---|
| **T1** | 1 条 note 向量与 query 最近，3 条 source 仅关键词命中；`target=sources, k=6, hybrid`，rerank 关闭/抛错 | `results` 中 `kind` 全为 `source`；note 的 chunk_id 不出现 | 向量串 kind（复现 A） |
| **T2** | 同上，但 fake rerank 把 note 文档排最前；`target=sources, k=2` | 仍全为 `source`；如果实现是先 rerank 再过滤，必须在 rerank **之前**过滤 | rerank 把 note 顶到资料最前 |
| **T3** | 30 条 source 向量都比唯一相关 note 更近（note 全局 rank 31）；`target=notes, k=3`，rerank 可用/关闭各一版 | 至少返回该 note（`results` 含 note，或 `debug.lanes.notes.pool` 含它）；`degraded` 不掩盖 | 笔记被 24 池截断（复现 B） |
| **T4** | notes 库有 L1/L2 两线，L2 向量更近；`target=notes&line=L1` | 结果不含 L2 笔记；不含 source | line 被向量击穿（复现 C） |
| **T5** | `target=all, k=6/8/12`，两库都有足够候选 | 笔记条数 ≤ floor(k×0.25)（分别 1/2/3）；资料条数 ≥ k−配额；总数 k（不足回填）；无 note 时全 source | 配额/回填 |
| **T6** | `notes.sqlite` 不存在；`target=notes` / `target=all` / `target=sources` | notes：409 `notes_index_missing`（或 200+[]+degraded，按拍板）；all：200，有 source，degraded 含 `notes_index_missing`；sources：正常 | 缺库语义，不能 no_match |
| **T7** | notes 有 chunk 无 vec、有 key；`target=notes` | 关键词仍返回；`degraded` 含 `note_vectors_missing`，不是 `no-embedding`/`no_match` | 笔记缺向量静默 |
| **T8** | `(collection.rerank or {}).get("enabled") = False` | `provider.rerank` 调用次数 0；结果仍正常；`degraded` 不含 `rerank` | 关闭 rerank 被忽略 |
| **T9** | `target=all`，fake rerank 记录输入 | 只调用 1 次；输入同时含 source/note；`top_n=len(documents)`；最终 note ≤ 配额 | 混合 rerank 与配额 |
| **T10** | 构造 source chunk_id=100、note chunk_id=2^40+100；`get_chunk` 各查一次 | 各自返回正确 kind/text；不误中 | id 偏移/双查 |
| **T11** | 先查一次建立矩阵缓存，再写一条笔记，再查 `target=sources` | 资料结果不变；资料矩阵缓存 hit（或至少不被 notes 写入 invalidate）；notes 矩阵独立 | 缓存 role |
| **T12** | 只命中 title 的笔记（正文无 query 词），`target=notes` | 能返回（head chunk 或 title 通道）；`citation=[[slug]]` | 标题不进召回 |
| **T13** | 一篇笔记含 3 个 heading，query 命中全部；`target=notes, k=3` | 同一 note 只出现 1 次（doc 级去重）；不同笔记可占其余名额 | 多 section 占满 |
| **T14** | notes 有 type/tag/line 组合；`target=notes&type=...&tag=...&line=...` | 只返回满足全部条件的笔记；`target=sources&type=...` → 400 | 元数据过滤 |
| **T15** | 两个 collection 都有 source/note；`all_collections=true` | 跨库合并后仍满足 75/25 配额；某库 notes 缺失只降级该库；`partial_errors` 语义不变 | 跨库合并 |
| **T16** | 旧参数（无 mix/type/tag）与旧响应字段 | 所有旧字段存在、类型不变；`target=sources` 不含 note；`target=notes` 不含 source | 向后兼容 |
| **T17** | 空结果/全缺失 | `no_match` 只在真无结果时出现；缺 notes 库不叫 no_match | no_match 语义 |
| **T18** | MCP `kb_search` / `kb_notes_search` | target 路由、degraded 透传、错误码 `notes_index_missing` 不映射 no_match；`all_collections` 重新配额 | MCP 契约 |

### 7.2 测试落点与 fixture

- **单元/集成（推荐主战场）**：新增 `tests/search_lanes.py`，直接构造临时 collection（`CollectionDB` + doc/chunk/vec + fake provider），调用 `search.search()`：
  - fake provider：`has_key=True`、`dim=4`、`embed_query` 固定向量、`rerank` 可配置为「按文档顺序 / 按预设分数 / 抛错 / 记录调用」；
  - 不依赖网络、不依赖 daemon；T1–T14 都能在这里做。
  - 需要拆库时用两个 `CollectionDB`（`index.sqlite`/`notes.sqlite`）或先以单库 + 显式 role 参数模拟，等拆分实现后再切双库。
- **e2e**：`tests/e2e.py:595-616` 的 target 断言保留，但要补“有向量”的版本；`tests/e2e.py:511-519` 的无密钥环境只能测关键词，**不能作为本 bug 的回归**。`tests/e2e.py:410-414` 的“每 collection 一套 index.sqlite”断言改为两套库（surface 文档 §4.1）。
- **评测**：`tests/eval_search.py:242-257` 的 `run_search` 增加 `target` 参数；`tests/golden/queries.jsonl` 增加 5 条 note 查询（`target` 指向 note slug，`page` 可为 `null`，`mode` 覆盖 keyword/hybrid），并给 `all` 加 2 条混合查询。门槛保持 `recall@8 ≥ 0.85`、`p95 ≤ 300ms`（`eval_search.py:45`），不因拆库回退。
- **契约测试**：用 `httpd` 的 fake service 或现有 e2e client 检查新参数/新 degraded/旧字段；MCP 用 `tool_kb_search` 直接调（schema 不变）。
- **性能**：19,668 行矩阵的加载/查询 benchmark（可选，不放进 CI）；重点看 `target=notes` 是否显著快于现状、`target=all` P95 不超过 +20%。

### 7.3 验收标准

1. T1–T5 在修复前必须红（至少 T1/T3 在 `main` 上可复现），修复后全绿；T1/T3 作为 CI 必跑。
2. `target=sources` 的 SQL/向量/rerank 路径都不出现 note；`target=notes` 不出现 source；`line` 不被向量击穿。
3. `target=all` 在 `k=6/8/12` 下笔记数不超过配额；笔记库缺失不阻塞资料；资料库缺失不阻塞笔记（`all` 对称）。
4. 旧 API/MCP 调用零改动可用；`degraded` 旧值语义不变；`score` 仍可降序排序。
5. 现有 golden 评测 `recall@8` 不低于 0.85，P95 不高于 300ms（或与基线相比不劣化超过 20%）。
6. 文档更新：`docs/API.md` search/all_collections/degraded、MCP schema/description、`docs/ARCHITECTURE.md` 的单库假设。

---

## 附录 A：本地复现记录（只读，未改仓库）

环境：临时目录 + fake provider；`dim=4`；`has_key=True`；`embed_query=[1,0,0,0]`；`mode=hybrid`；`rerank` 默认抛错（走回退），另有一版 fake rerank 按预设顺序返回。

| 场景 | 构造 | 结果 |
|---|---|---|
| A1 资料串笔记 | 3 source 正文含“资料正文”；1 note 正文不同但向量最近；`target=sources,k=6` | `kinds=[source,source,source,note]`，note score 0.512 排最后 |
| A2 rerank 顶笔记 | 同 A1，另建 N2；fake rerank 把 note 排最前；`target=sources,k=2` | `kinds=[note,note]` |
| B1 笔记串资料 | 同 A1；`target=notes,k=6` | `[note,source,source,source]` |
| B2 笔记被淹没 | 30 source 向量全 `[1,0,0,0]`；1 note 向量 `[0.99,0.14,0,0]`（rank 31）；`target=notes,k=3` | `[source,source,source]`（S29/S28/S27）；`degraded=["rerank"]` |
| B3 all 无笔记 | 同 B2；`target=all,k=3` | 全 source，无 note |
| C1 line 击穿 | L1/L2 两笔记，L2 向量更近；`target=notes&line=L1` | `[N2(L2),N1,S2,S1,S0]` |
| D1 缺向量静默 | note 有 chunk 无 vec；source 有 vec；status=ok；`target=notes` | 结果含 note+source；`degraded=["rerank"]`，无 `no-embedding` |

> 说明：A/B/C/D 是代码推导 + 本地复现，不是真实库的线上日志；真实库的体量数据来自 `notes-split-db.md` §1.2 的只读实测（19,668 source vs 47 note chunk）。

## 附录 B：开放问题（需要 lead 拍板）

1. **`target=all` 的笔记可见性策略**：S4（池预留 + 结果上限 + 门槛）实现量最大，但最符合“资料不被污染、笔记仍可发现”；如果本轮只要最小修复，可先做 S3（强制 floor 配额），把门槛留到下一轮。两者 API 不变，可渐进。
2. **`NOTE_GATE` 阈值**：0.5 是初始值；rerank 模型/分数分布不同，需用真实 query 集校准。建议先做成 debug 可观测的内部常量，不暴露给用户。
3. **`target=notes` 缺库返回 409 还是 200+degraded**：本文推荐 409 + `notes_index_missing`（与 surface 文档一致），但这会成为新的错误码；如果 lead 要求“任何搜索都 200”，则退化为 200+[]+degraded，但必须在 MCP 层避免映射 no_match。
4. **note 去重粒度**：文档级去重会丢掉同一笔记的不同 section 证据；是否要在 `sections.notes` 里保留被折叠的 section？本文默认只保留代表 chunk，UI 可后续加“展开”。
5. **title LIKE 通道是否本轮做**：如果 model 文档的 head chunk 能在同一轮落地，就不需要 title LIKE；否则建议加，作为过渡（只对 notes lane）。
6. **`all_collections` 跨库排序**：同一 rerank 模型下可分数合并；不同模型时本文建议“按库配额 + 轮转”，但还没有真实多库场景验证。
7. **`mix` 的命名/位置**：`collection.json` 的 `search.mix.notes` 还是顶层 `search_mix`？本文倾向前者（可扩展 `sources`/`pool`），但 `patch_collection` 需要新增 `SEARCH_KEYS` 校验。

---

## 附录 C：实现顺序（仅检索层，供 plan 参考）

1. **先写红测试**：T1/T3 在单库现状上复现（可直接用 fake provider + 现有 `search.py`），确认失败。
2. **路由参数化**：`_run_match/_run_like/_vector_hits/_vector_hits_python` 加 `db`/`role`；`search()` 按 target 选库；`_filter_sql` 保留。
3. **向量掩码**：`vec_rows`/`top_hits` 加 role/line/type 过滤，在 `argpartition` 前 mask；缓存 key 加 role。
4. **两 lane 候选**：抽出 `lane_candidates()`；单 target 先走 lane，再加 `all` 分支。
5. **all 融合**：池预留 16+8、配额、门槛、rerank 一次混合调用、回退；debug 字段。
6. **MCP/宿主**：`kb_search` 行为修正、`all_collections` 配额、`kb_notes_search`（可选）；`retrieval.js`/`agent.js` 透传与合并。
7. **笔记增强**：rerank 文本拼 title；head chunk（依赖 model P0/P1）；type/tag/line 过滤。
8. **状态/重建**：`index_status(role)`、`vector_summary(role)`、`backfill_vectors(role)`、`reindex index=`。
9. **回归**：T1–T18、golden、e2e 两库断言、API 文档。

> 本文不包含迁移代码；迁移、双库 schema、`format_version` 以 `notes-split-db.md` 与 `notes-split-surface.md` 为准。检索层的边界是：**target 选库、lane 召回、all 融合、rerank、对外契约。**
