# 资料 / 笔记双 embedding 库与笔记系统升级方案

> **已被 `docs/PLAN-GLOBAL-NOTES-2026-11-30.md` 取代（2026-11-30）。**
> 用户要求「所有笔记不按资料库分、全部放在一起」，本计划的“每 collection 一个 notes.sqlite”不再实施，仅保留作历史设计；请以新 plan 为准。

- 状态：**已被取代（superseded）**
- 日期：2026-11-30
- 作者：lead（汇总 db-scout / search-scout / notes-scout / surface-scout 四份调研）
- 依据：
  - `docs/research/notes-split-db.md`（存储拆分与迁移）
  - `docs/research/notes-split-search.md`（检索路由与融合）
  - `docs/research/notes-split-model.md`（笔记字段与 claim 路线）
  - `docs/research/notes-split-surface.md`（HTTP/MCP/UI/测试改动面）
  - 上一轮讨论 `session-ae3a62b3-caf3-47b0-9efe-67b493343855`
- 评审：`docs/research/plan-review.md`；4 个 P0（WAL checkpoint、迁移窗口写、缺库自建、门禁/权威源）已并入 §5，P1 关键项已并入检索/UI/配额/调用点章节。
- 本文只做方案与实施计划，**不含代码改动**。

---

## 0. TL;DR

1. **每个 collection 两个 SQLite 文件**：`index.sqlite` 只放上传资料（`kind='source'`），`notes.sqlite` 只放笔记（`kind='note'`）。两者复用同一套 `doc/chunk/chunk_fts/chunk_trgm/vec/embed_cache/meta` 基础 schema，但各自有独立的 `meta`、`embed_model`、`dim`、`vec`、`embed_cache`。
2. **向量物理隔离**：笔记向量不再进入资料 `vec` 表；资料检索不可能命中笔记，笔记检索也不会被 19,668 条资料块淹没。
3. **检索按 target 路由**：`sources` 只开资料库；`notes` 只开笔记库；`all` 两库各自召回（16 条资料 + 8 条笔记候选），一次混合 rerank，笔记结果默认不超过 `floor(k×25%)`，且要过相关性门槛。`line/type/tag` 在候选生成阶段过滤，不是取回后再丢。
4. **迁移复制而不是重算**：从旧 `index.sqlite` 直接复制 note 的 `doc/chunk/vec` 行到 `notes.sqlite`，向量按文本 hash 原样搬运，**不调用 embedding API**；`notes/*.md` 仍是唯一真相，随时可从 md 重建。
5. **chunk id 用 2^40 偏移**：`NEW_ID = 2^40 + OLD_ID`，两库 id 不冲突；新笔记从基址以上分配，`get_chunk` 可按 id 直接判断归属。
6. **笔记 P0 同步升级 6 个字段**：`tldr/status/valid_from/valid_to/superseded_by/confidence`，只写 frontmatter；旧笔记不回填、不批量重写。
7. **版本门禁**：拆分后 store `.kb-butler.json` 的 `format_version` 升到 2。已发布的旧版本 `Store.open` 会拒绝打开更高版本，避免“旧界面静默显示 0 条笔记”。回滚提供专门脚本，不是手改文件。
8. **分期**：P0 拆库 + 字段 + 检索路由（约 10 人日）；P1 笔记检索质量（2–3 人日）；P2 claim/edge/slot（5–7 人日）；P3 review/retrieval_log（3–5 人日）。P2 不得提前到 P0。

---

## 1. 背景与目标

### 1.1 用户诉求

> 一个知识库（比如 partimento）下面要维护两个独立的 embedding 库：一个是上传的 PDF OCR 之后 embedding 的资料库，这是 AI 辅助学习新知识的关键；另一个是笔记的向量化知识库。现在新增加的笔记也进入了资料库，跟原始资料的向量化混在了一起。将来可能开发基于笔记的很多拓展，如果笔记跟资料混在一起，传回混杂、噪声过大。

拆成两句话：

- **硬要求**：资料向量与笔记向量物理分开，各自可独立重建、换模型、统计、备份。
- **软要求**：笔记系统本身要升级，为将来 claim / 关系图 / 复习调度留出位置，但不能在拆库之前先堆一套混在资料里的新表。

### 1.2 现状（实测）

`~/KnowledgeButler/baroque/index.sqlite`：

| 类别 | doc | chunk | vec |
|---|---:|---:|---:|
| source（44 本书） | 44 | 19,668 | 19,668 |
| note（7 条笔记） | 7 | 47 | 47 |

笔记块只占全部向量的 **0.24%**，但它们与资料共用同一张 `vec`、同一个 `embed_cache`、同一个 `meta.embed_model`、同一个 `index_status`。这不是“排序偏好”问题，而是**存储层没有角色概念**。

### 1.3 目标

- 每个 collection 固定两个索引库，职责单一，可独立操作。
- `kb_search(target=sources)` 永不返回笔记；`target=notes` 永不返回资料；`target=all` 有明确配额与来源标记。
- 笔记写入不再改变资料索引的 `stale` 状态；笔记 embedding 失败不再拖垮资料向量检索。
- 笔记字段升级与未来 claim 表只落在 `notes.sqlite`，不推动 239MB 的 `index.sqlite` 做结构迁移。
- 迁移可重试、可验证、可回滚；文件始终是真相。

### 1.4 非目标（本方案明确不做）

- 不在 P0 做 claim 抽取、自动建边、知识图谱 UI。
- 不引入第二个向量数据库（Qdrant/Chroma 等）；SQLite + 现有 `vector_math` 足够。
- 不改 embedding 模型（继续 BAAI/bge-m3 1024 维）；不引入 FSRS。
- 不做多用户/远程同步；daemon 仍是单写者。
- 不把 `all` 的默认结果改成“资料绝对优先、笔记永不出现”；笔记仍要可发现，只是有上限和门槛。

---

## 2. 现状诊断：为什么必须拆

### 2.1 单库假设的六个耦合点

| 耦合 | 位置 | 后果 |
|---|---|---|
| `vec` 以 `chunk_id` 为键，资料/笔记共用一张表 | `server/kb/db.py:215-220` | 一个模型/维度配置同时管两类内容，无法分别重建 |
| `embed_cache` 共用，键是 chunk 文本 | `server/kb/db.py:222-229`、`server/kb/ingest.py:351` | 笔记改标题/加 tldr 不改变向量；两类缓存互相挤占 |
| 向量召回不按 target/line 过滤 | `server/kb/search.py:315-346`、`server/kb/vector_math.py:119-152` | `target=sources` 会返回笔记，`target=notes` 会被资料淹没 |
| `index_status` 只看一个库的 meta | `server/kb/store.py:162-181` | 笔记 embedding 失败会把资料库标 stale |
| 全量重建遍历 notes 并复用 `_index_note` | `server/kb/ingest.py:790-900` | 资料 reindex 与笔记生命周期耦合 |
| `doc/chunk` 命名空间共用 | `server/kb/db.py:157-180` | 一次迁移/误删同时影响两类内容 |

### 2.2 已经复现的检索 bug

调研阶段用临时目录 + fake provider 复现（未写仓库）：

1. **`target=sources` 返回笔记**：3 条 source + 1 条 note，note 向量最近 → 结果为 `[source, source, source, note]`；把 fake rerank 改成“note 排最前”后，`k=2` 结果全是 note。
2. **`target=notes` 被资料淹没**：30 条 source 向量都比唯一相关 note 更近，note 在 31 条里排第 31；`target=notes, k=3` 返回 3 条 source。根因不是排序，而是 **24 条 rerank 池只留给资料，笔记连候选都进不去**。
3. **`line` 被击穿**：`target=notes&line=L1`，另一条 L2 笔记向量更近 → 结果含 L2 和 source。关键词通道有 `line` 过滤（`search.py:236-239`），向量通道没有。
4. **`all` 没有配额**：真实库 19,668 source chunk 对 47 note chunk，按混合 RRF 自然排序，实际就是“资料排序，偶尔夹一条笔记”；反向（笔记多时占满）也没有保护。

### 2.3 相邻缺陷（拆库时一并修）

| 缺陷 | 证据 | 修法 |
|---|---|---|
| `collection.rerank.enabled` 被忽略 | `search.py:550` 只检查 `mode/provider.has_key/status` | 补 `(collection.rerank or {}).get("enabled", True)` |
| rerank `top_n` 在 `k<24` 时截断返回 | `search.py:556` 传 `min(max(k,8),24,len)` | 改传 `len(documents)`，否则部分候选没有分数 |
| 笔记无 key 时不 embed，之后配 key 也不补 | `notes.py:185-190` | 笔记库独立 `needs_embedding`；`reindex index=notes mode=vectors` |
| 笔记保存调用 `mark_fresh()` 清资料 stale | `notes.py:184`、`store.py:203-211` | 笔记写笔记库 meta，资料库不动 |
| 笔记多 section 占满 top k | 去重键 `(doc_id,page,heading)`，`search.py:528-541` | notes lane 进 rerank 前按 `doc_id` 去重，保留最高分 chunk |
| 标题不进 FTS/向量 | `chunking.build_note_chunks(body)` 只切正文，`chunking.py:269-295` | P1 加 head chunk + `embed_text` |
| 矩阵缓存全局失效 | `vector_math._signature()` 含 `index.sqlite`，`vector_math.py:47-61` | 缓存 key 加 role，笔记写入不再打掉资料矩阵 |

---

## 3. 方案决策

### 3.1 决策总表

| 编号 | 决策 | 选择 | 主要理由 |
|---|---|---|---|
| D1 | 物理拆分方式 | **每 collection 独立 `notes.sqlite`**（方案 B） | 文件级独立备份/重建/换模型；未来 claim 表不迁移大库；`CollectionDB(path)` 可复用 |
| D2 | 笔记库 schema | **复用 `doc/chunk/chunk_fts/chunk_trgm/vec/embed_cache/meta/note` 基础 schema**，P0 只给 `note` 加列，P2 再加 claim/edge 表 | 避免维护两套切块/FTS/向量/统计代码；不引入 `note_chunk` 平行命名空间 |
| D3 | chunk id | 笔记 id 加 `BASE=2^40` 偏移；新笔记从基址以上分配 | 两库 id 不冲突，`get_chunk` 可按 id 判归属；JS 安全整数内 |
| D4 | 笔记 embedding 配置 | 新增可选 `notes_embedding`，缺省继承 `embedding` | 先同模型跑通，未来可只换笔记模型 |
| D5 | `target=all` 合并 | 两 lane 独立召回；候选池 16+8；一次混合 rerank；结果笔记 ≤ `floor(k×25%)`；过 `NOTE_GATE` | 解决“笔记进不了 24 池”和“笔记淹没资料”两个方向 |
| D6 | 版本门禁 | 拆分后 store `format_version=2`；新代码同时读 1/2 | 旧版本会明确拒绝，不会静默显示 0 条笔记 |
| D7 | 迁移方式 | 复制旧库 note 行（含 vec），不调 API；md 为真相可重建 | 保留 rev/dedupe/向量，迁移快且可验证 |
| D8 | `index_status` 语义 | 收窄为**资料索引**状态；新增 `notes_index_status` 与 `indexes{}` | 老字段不因笔记状态误报；新 UI 读细分字段 |

### 3.2 D1：为什么是独立文件，不是同库独立表族

| 维度 | 方案 A：同库 `note_*` 表族 | 方案 B：独立 `notes.sqlite` |
|---|---|---|
| 迁移原子性 | 单库事务，最安全 | 跨文件，需要状态机 |
| 独立备份/重建/VACUUM | 仍绑 239MB 大库 | 笔记库可单独拷走、单独删、单独重建 |
| 换 embedding 模型 | 需要两套 vec 表，统计代码分叉 | 每个库一份 meta，天然独立 |
| 未来 claim/edge 表 | 继续堆在大库，迁移风险累积 | 落在小库，失败可整库重建 |
| 代码改动 | 中（新增表族 + 双份 FTS/向量代码） | 中（`CollectionDB` 复用，双连接管理） |
| 检索隔离 | 仍要 SQL 过滤 kind，易漏 | 打开哪个文件就是哪个角色 |

**结论**：方案 B。方案 A 的唯一优势是迁移原子，但笔记数据可从 md 重建，原子性可以用“tmp 库 + 校验 + 最后删旧行”补足；而独立文件带来的是长期的结构性隔离，正好对应用户“将来基于笔记做拓展”的诉求。

### 3.3 D2：为什么复用基础 schema，而不是 `note_index/note_chunk`

模型调研提出了一套专用表（`note_index/note_chunk/note_chunk_vec`），概念上更干净，但会带来：

- 两套 chunk/FTS/trigram/向量/统计代码，`vector_math`、`get_chunk`、`outline`、`quota` 都要分叉；
- `CollectionDB` 的大量方法不能复用，测试要写两遍；
- P0 阶段工作量翻倍。

**采纳的折中**：`notes.sqlite` 的表名与 `index.sqlite` 完全一致，`CollectionDB(path)` 直接复用；笔记特有字段放进 `note` 表（P0 加列），claim/edge 作为**增量表**加到同一个库（P2）。这样：

- 资料库代码不需要认识 claim；
- 笔记库仍是一个标准 `CollectionDB`，只多几张表；
- 不会出现 `note_chunk` 与 `chunk` 两套切块逻辑。

`note` 表 P0 目标列（在现有 `note_id/rev/created_at/updated_at/sources_json/dedupe_key` 上追加）：

```sql
ALTER TABLE note ADD COLUMN tldr TEXT;
ALTER TABLE note ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE note ADD COLUMN valid_from TEXT;
ALTER TABLE note ADD COLUMN valid_to TEXT;
ALTER TABLE note ADD COLUMN superseded_by TEXT;
ALTER TABLE note ADD COLUMN confidence REAL;
CREATE INDEX IF NOT EXISTS note_status ON note(status, valid_from, valid_to);
```

> 不新建 `note_index`。`doc` 已有 `slug/title/line_id/note_type/tags_json`，`note` 已有 `rev/sources/dedupe_key`；再加一张表只会让 `get_note/list_notes` 多一次 join 和一份同步逻辑。

**分轮 ALTER，而不是“P0 一次加完”**（评审 P1-12）：P0 只加上面 6 列；P1 做 head chunk 时给 `chunk` 加 `role TEXT`（`body/head`）与 `embed_text TEXT`；P2 做 claim 时再给 `note` 加 `body_sha/claims_sha/projection_rev/claim_error`，并新建 claim 表。这样 D2 的“复用基础 schema”仍然成立，但不会假装 P0 的列已经够用到 P2。P1 落地后，Phase 2 的 `chunk.text == body[char_start:char_end]` 不变式要改成“仅 `role='body'` 的 chunk 成立”；P0 迁移时所有 chunk 都是 body，不受影响。

`note.status` 是生命周期字段（`active/open/...`），**不能与 `get_note()` 现有的读盘失败 `status='error'` 共用**（`server/kb/notes.py:310-335`）。读盘失败改返回 `read_error`，生命周期只由 frontmatter 的 `status` 决定；迁移脚本把旧行的 `note.status` 显式回填 `'active'`，不依赖列默认值。

### 3.4 D3：chunk id 偏移

- `BASE = 1 << 40 = 1,099,511,627,776`（小于 `Number.MAX_SAFE_INTEGER`，JSON/JS 安全）。
- 迁移时 `new_chunk_id = BASE + old_chunk_id`；新笔记统一从 `max(BASE, MAX(id)+1)` 起递增，不再依赖 `meta.chunk_id_base`。
- 空库第一次写笔记时不能依赖 SQLite 的 `MAX(id)+1`（会从 1 开始）；`db.insert_chunks` 在笔记库要显式分配 `new_id = max(BASE, MAX(id)+1)`。**不要依赖 `meta.chunk_id_base` 兜底**——重建/手工建库时它可能缺失，缺了就从 1 开始，`get_chunk` 会把笔记 chunk 误判给资料库（评审 P2-5）。资料库继续用 rowid，并断言 `id < BASE`。
- `get_chunk(chunk_id)`：`id >= BASE` → 笔记库，否则资料库；调用方也可显式传 `index` 覆盖。
- 结果里仍带 `chunk_id`，并新增 `index: "sources"|"notes"`，不改变老字段。

### 3.5 D4：配置模型

`collection.json` P0 目标：

```json
{
  "embedding": {
    "provider": "siliconflow",
    "base_url": "https://api.siliconflow.cn/v1",
    "model": "BAAI/bge-m3",
    "dim": 1024
  },
  "notes_embedding": null,
  "rerank": { "model": "BAAI/bge-reranker-v2-m3", "enabled": true },
  "search": { "mix": { "notes": 0.25 } },
  "index_layout": {
    "version": 1,
    "state": "split",
    "migrating": false,
    "sources": "index.sqlite",
    "notes": "notes.sqlite",
    "chunk_id_base": 1099511627776
  }
}
```

- `notes_embedding` 为 `null`/缺省时，`Collection.notes_embedding` 回退到 `embedding`；两库的 `expected_dim` 各用各的配置。
- 两库模型可以不同（P0 允许配置，默认相同）：`target=all` 时 query 要按两库配置各 embed 一次（或至少按各自 model 分别调用），不能拿资料模型算出的向量去查笔记库；`vector_stats` 按库传各自的 `expected_dim/model`；跨库分数只有在同一 rerank 模型下才可比，没配置 rerank 时不要拿两库 raw 距离硬排。
- `search.mix.notes` 可在 collection 级改；查询级 `?mix=` 只对 `target=all` 生效。
- `index_layout` 只是标记；真正的版本门禁在 store `.kb-butler.json`。

### 3.6 D6：版本门禁与降级

- 新代码 `FORMAT_VERSION = 2`；`Store.open` 接受 1 和 2。
- **门禁保留在 store 级，不下放到 collection 级**（评审 P0-4 的结论）：旧版 `Store.open` 只检查 `.kb-butler.json` 的 `format_version`（`store.py:393-402`），根本不读 `collection.json` 的版本；把门禁改成 collection 级**拦不住旧版**，旧版会静默打开并看到 0 条笔记。代价是：任一 collection 首次拆分后，旧版二进制打不开整个 store（包括还没迁移的其他 collection）——这是可接受的升级语义，但必须在发布说明里写清楚。
- 任一 collection 完成 Phase 3 后，把 store `.kb-butler.json` 的 `format_version` 写为 2；这是**单向门**，不能由新代码自己“绕过”，只能走 downgrade。
- 已发布旧版本（`FORMAT_VERSION=1`）的 `Store.open` 有 `version > FORMAT_VERSION` 检查（`store.py:393-402`），会明确报「仓库格式版本更高，需要升级知识管家后再打开」。**这比“旧界面显示 0 条笔记”安全**。
- 降级必须走 `scripts/notes_split.py downgrade`：从 `notes.sqlite` + md 把笔记行重建回 `index.sqlite`，删除 `notes.sqlite` 与 `-wal/-shm`，清 `index_layout`，最后把 `format_version` 写回 1，之后旧版本可打开。**downgrade 会丢掉笔记向量**（旧 schema 不认 notes_embedding，且向量在 notes.sqlite 里），脚本必须打印“需重建 N 条笔记向量”，并在恢复后触发一次 `reindex index=notes` 等价的重算；不能把它宣传成无损回滚。
- 迁移脚本 `scripts/notes_split.py` 是 M1 前置交付物：`status/migrate/verify/rebuild/downgrade` 先有、先在 live 副本演练，再允许自动迁移；没有 downgrade 就不升 `format_version`。
- 不做双写过渡：双写会让 `target=sources` 仍然看到笔记，违背本次目标。

### 3.7 D7：迁移复制 vs 从 md 重建

| 方式 | 优点 | 缺点 |
|---|---|---|
| 从 md 重建 | 代码简单，文件真相 | 丢掉 `dedupe_key`（只在 DB）、rev 可能变化、要重算向量（有 API 成本）、chunk 可能因 chunker 变化而不同 |
| 复制旧行 + vec | 保留 id/rev/dedupe/向量；零 API；可逐字段校验 | 需要 id 偏移与跨文件状态机 |

**结论**：迁移用复制；`notes/*.md` 重建只作为灾难恢复与回滚路径。复制时：

- `doc/chunk/note` 原样复制，`chunk.id` 加 BASE；
- `vec` 按 `old_chunk_id → new_chunk_id` 复制，保留 `model/dim`，**不调 API**；
- `embed_cache` 不复制（或复制但把 `created_at` 重置为 now）；新库缓存为空不影响检索，只影响未来重算成本；
- `doc.sha256`、`note.rev`、`dedupe_key`、`sources_json` 原样保留。

---

## 4. 目标架构

### 4.1 目录

```text
<store>/
  .kb-butler.json                 # format_version=2（首次拆分后）
  baroque/
    collection.json               # index_layout + notes_embedding + search.mix
    index.sqlite                  # 只放 source
    notes.sqlite                  # 只放 note（P2 起含 claim/edge）
    sources/ ...
    notes/ ...
    progress/ ...
```

### 4.2 两个库的职责

| | `index.sqlite` | `notes.sqlite` |
|---|---|---|
| `doc.kind` | 只有 `source` | 只有 `note` |
| `chunk` | 书页切块 | 笔记 section + P1 head chunk |
| `vec` | bge-m3 资料向量 | bge-m3 笔记向量（可独立模型） |
| `embed_cache` | 资料文本 hash | 笔记 `embed_text` hash |
| `meta.embed_model/dim` | `collection.embedding` | `notes_embedding` 或继承 |
| `meta.stale` | 资料索引状态 | 笔记索引状态 |
| `note` 表 | 空（迁移后） | 笔记投影（P0 扩展列） |
| claim/edge | 不建 | P2 建 |

### 4.3 状态字段

`Collection` 新增：

```python
collection.index_status()        # 资料库：missing/stale/ok（语义收窄）
collection.notes_index_status()  # 笔记库：missing/stale/ok/empty
collection.summary()             # 保留旧键；新增 indexes{sources,notes}、notes_index_status
```

**“缺库”必须先查文件，不能让懒加载把库建出来**（评审 P0-3）：`Collection.db` 是懒建单例（`server/kb/store.py:147-157`），第一次 `_borrow` 就会 `_ensure_schema()`（`server/kb/db.py:88-113`、`274-279`）。因此新增：

```python
collection.notes_index_path      # 属性，不打开库
collection.notes_index_exists()  # os.path.exists，风格同 index_exists()
collection.notes_db_if_exists()  # 文件不存在返回 None；绝不构造 CollectionDB
```

`notes_index_status()` 第一步是 `notes_index_exists()`，为假直接返回 `missing`；`target=notes`、`summary`、`GET /notes`、`GET /stats`、`outline(note)`、`reindex index=notes` 全部先过这一步。Phase 6 自检用只读 URI（`file:...?mode=ro`）打开，不 touch 可写连接。验收要断言：删掉 `notes.sqlite` 后调这些入口返回 `notes_index_missing`，且**不会重新生成文件**。

`empty` 与 `missing` 的分界要写死：**文件存在但 `note` 数为 0 = `empty`**（新建 collection、latin 空库）；**文件不存在 = `missing`**（需要迁移/重建/告警）。不能把 `empty` 判成 `missing`，否则 `create_collection` 刚建的空库会被启动自检反复触发 `rebuild`。

- `indexes.sources = {status, docs, chunks, vectors, model, dim, last_indexed_at}`
- `indexes.notes = {status, notes, chunks, vectors, model, dim, last_indexed_at, needs_embedding}`
- 平铺旧键第一版保留：`docs/notes/chunks/vectors/index_status/needs_embedding`。`docs/chunks/vectors` 为两库合计，`index_status` 为**资料**状态（见 D8），`needs_embedding` 只表达资料。N+1 再把平铺收窄为 sources-only。
- 客户端聚合展示时取两者最差作为“库健康”，但重建按钮分开。

> 与 surface 调研的差异：surface 建议 `index_status` 聚合两库、notes missing 降为 stale；本方案选择“收窄为资料”。理由：`index_status` 历史上驱动“全量重建资料索引”，让它因笔记 embedding 失败而变 stale 会诱导用户重建 19,668 个资料块。笔记状态由 `notes_index_status`/`indexes.notes` 单独表达。

**配额与清理要认识两个库**（评审 P1-11）：`server/kb/quota.py` 的 `CATEGORIES` 目前只有 `index`，`_index_files()` 只返回 `index.sqlite*`，prune 只清 `index` 的 `embed_cache`。M1 要加 `notes` 类别（`notes.sqlite`、`-wal`、`-shm`）、把 `notes.sqlite*` 加进 `_PROTECTED_NAMES`、按库分别 prune；否则 ① 笔记库不占配额，用户看不到真实占用；② 清理时可能把笔记库的 cache 当垃圾或反过来漏清；③ 备份/导出只带 index，恢复后笔记索引全丢。

---

## 5. 迁移

### 5.1 前置条件

- daemon 是唯一写者。**不能只靠 `with col.lock:`**：`col.lock` 是每个 `Collection` 实例自己的 `RLock`（`server/kb/store.py:59/101-102`），而 `Store.collections()` 每次新建对象（`452-470`），HTTP/Service 的写路径拿到的不是迁移线程那个实例，锁根本不互斥（评审 P0-2）。迁移必须满足三者之一，方案选第 1 条：
  1. 在 `Store` 上增加进程级 `migration_lock`（`threading.RLock`）。所有写路径的**顶层入口**（`create_note/update_note/delete_note/ingest/reindex`）在进入 `col.lock` **之前**拿它；`_index_note` 只在已有事务内检查 `building/cleanup` 状态并抛 `notes_index_migrating`，**不自己拿 `migration_lock`**（否则会形成 `col.lock → migration_lock` 的逆序）。迁移全程持有 `migration_lock`，并且**完全不取 `col.lock`**——它已经排除了所有写者，不需要再拿实例锁。锁序写死为 `migration_lock → col.lock`；现有写路径先 `with col.lock:` 再进 `_index_note`（`service.py:795/1129/1375/1406/1658` 等 10 处），实现时必须把顶层 `with col.lock:` 改成先拿迁移锁再拿实例锁，或在入口处统一包一层。
  2. 手动迁移时要求 daemon 停止（`scripts/notes_split.py` 的 `--offline` 模式）。
  3. 只允许在 daemon 启动早期、HTTP 端口未监听前迁移。
- 目标 collection 存在 `notes/*.md`；`index.sqlite` 可读；磁盘剩余 ≥ 2× 笔记库预计大小。
- 迁移不要求 provider key；复制向量不需要 API。
- 迁移可由 daemon 启动时自动触发，也可由 `scripts/notes_split.py` 手动执行（手动执行前要求 daemon 停止）。
- `scripts/notes_split.py` 是 M1 的**前置交付物**，不是事后补：`migrate/verify/rebuild/downgrade/status` 五个子命令先有、先测，再打开自动迁移（评审 P0-4）。没有 `downgrade` 就不允许把 `format_version` 升到 2。
- **`reindex` 是隐藏写入口**：`service.py:1658` → `ingest.reindex_collection` → `notes._index_note`（`include_notes` 默认 True），只在 HTTP 入口加 guard 会被它绕过。guard 必须放在 `_index_note` 内部（读到 `building/cleanup` 直接抛 `notes_index_migrating`），`reindex` 入口再检查一次做双保险。

### 5.2 状态机

**权威源只有一个：`collection.json.index_layout`。** `index.sqlite.meta.notes_split` 与 `notes.sqlite.meta.split_state` 只是镜像/自检缓存，冲突时以 `collection.json` 为准，并由修复动作回写镜像（评审 P0-4）。状态机：

| 状态 | 含义 | 恢复动作 |
|---|---|---|
| `unmigrated` | 单库旧布局 | 开始迁移 |
| `building` | `notes.sqlite.tmp` 构建中 | 删除 tmp，重来 |
| `cleanup` | notes 库已 ready，旧库 note 行未删/删到一半 | 校验后继续删 |
| `split` | 完成 | 正常 |
| `rebuild` | 布局是 split，但 notes 库缺失/损坏 | 从 md + sidecar 重建 |

`--resume` 的动作表有五个输入：`index_layout.state` / `notes.sqlite`（正式库）/ `index.sqlite` note 行数 / `notes.sqlite.meta.split_state` / `notes.sqlite.tmp` 是否存在。`building` 行依赖 tmp，不能漏读。

| state | notes.sqlite | index note 行 | notes meta | 动作 |
|---|---|---|---|---|
| `unmigrated` | 无 | >0 | 无 | Phase 0 开始 |
| `building` | tmp 有/无 | >0 | `building` 或无 | 删 tmp，Phase 1 重来；已有 tmp 也删，避免半成品 |
| `building` | 正式库已有 | >0 | `ready` | 说明 Phase 3 已 replace 但 state 未写；按 `cleanup` 处理 |
| `cleanup` | 有 | >0 | `ready` | 校验后 Phase 4；删到一半就重跑 Phase 4 |
| `cleanup` | 有 | 0 | `ready` | Phase 5 补 flag |
| `cleanup` | 无/坏 | >0 | — | **禁止 Phase 4**；回 `building` 从 md+sidecar 重建，重建校验通过前不得删旧行 |
| `unmigrated` | 有 | >0 | `ready`/`building` | 说明上次 replace 成功但 state 没写；按 `cleanup` 处理；若 notes 库校验不过则删除重建 |
| `split` | 有 | 0 | `ready` | 正常，自检 |
| `split` | 无/坏 | 0 | — | 进 `rebuild`，从 md 重建 |
| `split` | 有 | >0 | 任意 | 回滚残留：先校验 notes 库，再补 Phase 4；不要直接删 notes |
| `rebuild` | 无/坏 | 0 | — | 重建，成功后回 `split` |

恢复动作必须幂等：每一步先读权威状态，再按表执行；不允许“看到 tmp 就 assume 没复制完”这类猜测。

### 5.3 步骤

**Phase 0：预检**

- 读 `collection.json`、`index.sqlite.meta`；若 `index_layout.state in (split, rebuild)` 直接走自检，不重复迁移。
- 统计基线：`source_docs, source_chunks, note_docs, note_chunks, note_vecs`。
- 检查 `notes/*.md` 与 `doc(kind='note')` 的差集；记录但不阻塞（md 缺失的 db 行标 `error`，db 缺失的 md 在重建时补）。

**Phase 1：构建 tmp 库**

- `notes.sqlite.tmp` 用 `CollectionDB` 建 schema；`meta.role='notes'`、`split_state='building'`、`embed_model/dim` 取 `notes_embedding`。**不要写 `schema_version=2`**：`db.py:274` 每次 `_ensure_schema` 都会把它覆写回 `1`，全仓没有读者，是个死字段（评审 P1-3）。chunk id 也不依赖 `meta.chunk_id_base`，见 D3。
- 建完 schema 后立刻把 tmp 切到非 WAL（`PRAGMA journal_mode=DELETE`），再开始复制；如果坚持 WAL，Phase 3 必须先 checkpoint（见下）。`CollectionDB` 默认每条连接都开 WAL（`db.py:53`），直接 `os.replace` 会丢掉 `tmp-wal` 里的页——这是本方案唯一会“校验全绿但数据静默丢失”的缺陷（评审 P0-1）。
- 逐 note（一个 note 一个事务）：
  - 先 `DELETE FROM doc WHERE doc_id=?`（级联 chunk/vec/note），再插；这样 tmp 重跑是幂等的，不会因上一次半成品撞 UNIQUE（评审 P1-1）。
  - 复制 `doc` 行（`kind='note'`）；
  - 复制 `chunk` 行，`id = BASE + old_id`；
  - 复制 `vec` 行，`chunk_id = BASE + old_id`；
  - 复制 `note` 行，保留 `rev/dedupe_key/sources_json/created_at/updated_at`；P0 新增六列显式回填：`status='active'`，`tldr/valid_from/valid_to/superseded_by/confidence` 为 `NULL`（不要依赖列默认值，旧行必须可解释）；
  - 触发器自动建 FTS/trgm。
- 写 sidecar `<store>/.kb-butler/backups/notes-split-<collection>-<ts>.json`：每篇 note 的 `note_id/slug/rev/dedupe_key/sources_json/created_at/updated_at/sha256`。`dedupe_key` 只在 DB，sidecar 是回滚时的唯一来源。
- 可选：在 `index.sqlite` 建 `_bak_notesplit_doc`/`_bak_notesplit_note` 两张小表（只存 doc/note 行，不存 chunk/vec），便于审计；不存 chunk/vec，避免大库膨胀。

**Phase 2：校验（全绿才继续）**

1. `notes.sqlite.tmp.counts() == (0, note_docs, note_chunks)`；`vec` 数等于旧 note vec 数（旧库可能有 chunk 无 vec，所以 `vec` 数可以小于 `chunk` 数，不能要求两者相等）。
2. 逐 note：
   - `sha256(frontmatter.parse(md)[1]) == new_doc.sha256 == old_doc.sha256`（`parse()` 返回 `(meta, body, raw_block)`）。**不能直接 hash 整个 md 文件**：`notes.py:120` 存的是去掉 frontmatter 后 body 的 sha256，连换行差异都会让校验假红（评审 P1-2）。frontmatter 本身坏掉时 `parse()` 抛 `ValueError`：不阻断复制，记 `md_frontmatter_error`，退化为只比 `new_doc.sha256 == old_doc.sha256`（旧行是上一次成功解析时写的）。
   - `rev/created_at/updated_at/sources_json/dedupe_key` 逐字段相等；
   - chunk 多重集 `{(heading, char_start, char_end, sha256(text))}` 与旧库一致；
   - 每个 chunk 的 `text == body[char_start:char_end]`（note 的 `page` 恒 NULL；P0 全量是 body，P1 引入 `role` 后这条只约束 `role='body'`，head 用单独口径校验）；
   - `new_chunk.id == BASE + old_chunk.id`。
3. 向量：复制的是全部旧 vec，因此 `new_vec.chunk_id` 集合 **==** 旧 `vec.chunk_id` 集合；`dim/model` 集合相等。旧库允许“有 chunk 无 vec”（embedding 失败是合法的），所以不能要求 `vec` 数 == `chunk` 数。抽 3 条算 `dot(q,v)` 与旧库一致（浮点允许 1e-6 误差）。用 `chunk JOIN vec` 统计笔记向量数，不能只数 `vec` 表（评审 P1-2）。
4. FTS 冒烟：每篇笔记标题中的一个词做 `MATCH`，命中包含该 note；trigram 可用时同样。
5. 资料侧未变：`index.sqlite` 的 source doc/chunk/vec 计数与基线一致；`source` 的 id 全部 `< BASE`。
6. 校验全绿后，把 tmp 的 `meta.split_state` 从 `building` 改为 `ready` 并提交，再进入 Phase 3；否则 replace 后自检/检索会看到 `building`，误判成迁移中。

**Phase 3：切换**

Phase 3 是本方案唯一“切换点”，顺序不能改（评审 P0-1/P0-2）：

1. **拦写**：进入 Phase 1 前已把 `index_layout.state='building'` 写入 `collection.json`，并持有 `Store.migration_lock`；`create_note/update_note/delete_note/_index_note/ingest/reindex` 看到 `building/cleanup` 一律返回 `503 notes_index_migrating`。Phase 3 开始后、replace 完成前仍然拦写，不能提前放行。
2. **差量补拷**：以 `notes/*.md` 为准，重新枚举 md 与 `index.sqlite` 的 note 行，把 Phase 1 之后新增/修改的 note 按同一规则 UPSERT 进 tmp；最多 3 轮，直到差集为空。3 轮仍不空说明有绕过锁的写者，中止迁移并告警，不能带着差集往下走（评审 P0-2）。
3. **关库并 checkpoint**：`tmp_db.close()`；用裸 `sqlite3` 连 tmp 执行 `PRAGMA wal_checkpoint(TRUNCATE)`，断言 `busy == 0` 且 `log == checkpointed`（返回三元组 `(busy, log, checkpointed)`；无 WAL 帧时是 `(0,-1,-1)`，WAL 下 `(0,N,N)` 也是成功，**不要锁死字面值**）；确认 `notes.sqlite.tmp-wal` 不存在或大小为 0，删除残留 `-shm`。**不能只用 `CollectionDB.close()`**，它不会 checkpoint。注意 `journal_mode=DELETE` 只对已建连接生效，`CollectionDB` 新开的连接仍可能按 `db.py:53` 回到 WAL，所以这一步是兜底而不是可选。
4. **原子替换**：同目录 `os.replace(notes.sqlite.tmp, notes.sqlite)`；随后用只读连接跑 `PRAGMA integrity_check`、`counts()`、`vec` 计数，全过才继续。若在 replace 之后才发现失败，删掉新库、清 `cleanup`、从 md 重来，不能回退到 tmp（tmp 已被 replace 消耗）。
5. **写状态**：`index_layout.state='cleanup'`、`migrating=true`；`collection.json` 原子写（`util.atomic_write_json(..., backup=True)`）。此时 `target=notes` 可路由到新库；`all` 只用资料 lane 并在 `degraded` 标 `notes_migrating`，避免短暂重复。
6. **写门禁**：**在删旧行之前**把 store `.kb-butler.json.format_version` 写为 2。旧版 `Store.open` 只认这一个字段（`store.py:393-402`），从这一刻起旧二进制会明确拒绝打开，不会出现“旧界面看到 0 条笔记”的窗口；新代码能识别 `cleanup` 并继续。这是单向门，`downgrade` 脚本必须已存在且测过（见 5.4）。
7. **放行笔记写**：replace + 门禁完成后，笔记写路由切到 `notes.sqlite`（按 `index_layout.state in (cleanup, split)` 判断），不再写 `index.sqlite`；`migrating` 仍为 true 直到 Phase 5，检索的 `all` 继续只走资料 lane。这样 Phase 4 删除旧行时，不会再有新笔记写进旧库。

**Phase 4：删旧行**

```sql
BEGIN IMMEDIATE;
CREATE TEMP TABLE _migrate_copied(doc_id TEXT PRIMARY KEY);
-- 应用层每 500 条一批 INSERT 进 _migrate_copied（见下）
DELETE FROM doc
 WHERE kind='note'
   AND doc_id IN (SELECT doc_id FROM _migrate_copied);   -- FK 级联 chunk → vec、note
COMMIT;
```

- `_migrate_copied` 来自 Phase 2/3 实际复制并校验过的 doc_id 列表（sidecar 里有）；**不要无条件 `DELETE ... kind='note'`**，也不要把 10,000 个 id 塞进 `IN (?,?,...)`：SQLite 的绑定参数上限常见是 999，万级笔记会直接报错（评审第二轮②）。按 500 条一批 `INSERT OR IGNORE` 进临时表，再用上面那条 `DELETE ... IN (SELECT ...)` 一次删。
- 删完再查一次 `SELECT doc_id FROM doc WHERE kind='note'`，非空则中止并告警，留给人工判断。
- 检查 `PRAGMA foreign_key_check`、`SELECT COUNT(*) FROM chunk WHERE doc_id NOT IN (SELECT doc_id FROM doc)`、`vec` 悬空。
- 不做 `VACUUM`；把空间留给日常维护或显式操作。

**Phase 5：收尾**

- `index.sqlite.meta`：`notes_split=1`、`notes_split_at`。
- `notes.sqlite.meta`：Phase 2 已写 `split_state='ready'`，这里只校验；补 `last_indexed_at`。
- `collection.json.index_layout.state='split'`、`migrating=false`。
- 确认 store `.kb-butler.json.format_version=2`（Phase 3 已写，这里只校验）。
- 清 `_bak_notesplit_*` 可延后；建议保留到用户确认后的下一次启动。

**Phase 6：自检**

- 启动时对每个 collection 做轻量自检：`index_layout.state == 'split'` 时，先 `notes_index_exists()`（只查文件），再用 `file:...?mode=ro` 只读打开，断言 `meta.split_state=='ready'`、`index.sqlite` 的 note 计数为 0、笔记数 == md 数（允许 error 行）；不满足则进入 `rebuild` 或提示。**不能用可写连接做自检**，否则 `CollectionDB` 的懒建会把缺失的 `notes.sqlite` 自动建出来，自检永远通过（评审 P0-3）。

### 5.4 失败与回滚

| 时机 | 处理 |
|---|---|
| Phase 1–2 失败 | 删除 `notes.sqlite.tmp`，`index_layout` 回 `unmigrated`；旧库未动，零风险 |
| Phase 3 checkpoint/replace 失败 | 删 `notes.sqlite`（若已 replace）与 tmp-wal/shm，`index_layout` 回 `unmigrated`；旧库未动，零风险 |
| Phase 3 后、Phase 4 前 | `notes.sqlite` 已 ready、旧行还在：可直接继续 Phase 4；若要回退，走 `downgrade`（从 md 把 note 行重建回 `index.sqlite`，再删 `notes.sqlite`，最后写回 `format_version=1`） |
| Phase 4 删到一半（理论单事务不会） | 重跑 Phase 4；残留 note 行按 `doc.kind='note'` 再删 |
| Phase 5 写 flag 前崩溃 | 状态 `cleanup`，自检发现旧行已无、notes 库 ready → 补写 flag |
| `split` 后 notes 库损坏 | `rebuild`：新建空库，枚举 `notes/*.md`，按 frontmatter 重建；`dedupe_key` 从 sidecar 取，缺失则 NULL 并报告“去重降级”；向量按文本 hash 从旧库/缓存匹配，匹配不到留空待补算 |
| 需要降级到旧版本 | `scripts/notes_split.py downgrade`：从 md + sidecar 重建 note 行到 `index.sqlite`（frontmatter 的六字段丢弃，旧 schema 不认识），删除 `notes.sqlite` 与 `-wal/-shm`，清 `index_layout`，**最后**把 store `format_version` 写回 1。downgrade 会丢笔记向量：旧库 `index.sqlite` 需要重新 backfill，脚本要明确打印“需重建 N 条笔记向量”，不能假装无损 |

**回滚的正确形态是“从 md 重建”，不是“字节级还原”。** `_bak_notesplit_*` 只用于审计/快速比对，不作为唯一恢复源。

`format_version=2` 是**单向门**：一旦写下，旧二进制就打不开整个 store；新代码自己也不能“绕过”它，只能走 downgrade。因此自动迁移的开关必须在 downgrade 脚本可用、且 live 副本演练通过之后才默认打开；之前只允许手动 `--apply`。

### 5.5 边界情况

| 情况 | 处理 |
|---|---|
| latin 空库（无 note） | 仍创建空 `notes.sqlite`，`split`；`notes_index_status=empty`，不报错 |
| 新建 collection | `create_collection` 同时创建空 `index.sqlite` 与 `notes.sqlite`（先建 tmp、checkpoint、replace，复用同一套安全建库函数），`index_layout.state='split'`；不等第一次写笔记。**同时把 store `format_version` 写为 2**：新 collection 从第一天就是双库，旧版二进制即使只打开空库也应被门禁拦住，否则它会把笔记看成 0 条 |
| md 缺失但 DB 有 note 行 | 复制行并标 `status='error', meta.index_error='md_missing'`；不静默删除 |
| md frontmatter 坏 | 复制旧行；重建路径按 `notes.py` 现有 error 行为落库 |
| 同 slug 的 source 与 note | `doc_kind_slug` 允许；`_slug_exists()` 继续跨库查 source，避免 `[[slug]]` 歧义 |
| note chunk 数变化 | 复制路径不变；重建路径按当前 chunker 重切，属预期 |
| 笔记 embedding 模型与资料不同 | `notes_embedding` 独立；`vector_stats` 各用各的 `expected_dim` |
| 迁移中 daemon 收到笔记写请求 | 持 `Store.migration_lock`；`building/cleanup` 期间返回 `503 notes_index_migrating`，不是排队（排队会突破 Phase 3 的差量窗口）；资料 ingest 不受影响，照常写 `index.sqlite` |
| 迁移中收到检索 | `target=sources` 正常；`target=notes` 若 notes 库未 ready 返回 `notes_index_migrating`；`all` 只用资料 lane |
| tmp 库残留 `-wal/-shm` | Phase 3 已 checkpoint+清理；启动自检看到残留则删 tmp 重来，不能直接 replace |

### 5.6 迁移预估

- 当前 baroque：7 notes / 47 chunks / 47 vec，复制耗时 < 1s；校验（含 FTS 冒烟）< 2s。
- 即使 10,000 条笔记 / 200,000 chunks，复制 + 校验也在分钟级；瓶颈是 SQLite 逐事务写，可用 `BEGIN IMMEDIATE` 每 100 条一批。
- 不调用 embedding API，迁移不受 provider 限流影响。

---

## 6. 检索设计

### 6.1 路由

| target | 打开的库 | 关键词通道 | 向量通道 | line/type/tag | 缺库时 |
|---|---|---|---|---|---|
| `sources` | `index.sqlite` | FTS/trgm/LIKE，`kind='source'` | 资料 `vec` | `line` 忽略；`type/tag` 400 | `sources_index_missing` |
| `notes` | `notes.sqlite` | FTS/trgm/LIKE，`kind='note'` | 笔记 `vec` | `line`/`type`/`tag` 在 SQL 过滤 | `notes_index_missing`（不是 `no_match`） |
| `all` | 两库 | 各自 lane | 各自 lane | `line` 只作用于 notes lane；`type/tag` 只作用于 notes lane | 缺一侧时降级为单 lane + `degraded` |

### 6.2 lane 候选生成

每个 lane 复用现有 `_run_match/_run_like/_vector_hits`，但显式传 `db`：

```python
def lane_candidates(collection, db, role, query, *, limit, line=None, note_type=None, tag=None):
    allowed = None
    if role == "notes" and (line or note_type or tag):
        allowed = db.doc_ids_for_filter(line=line, note_type=note_type, tag=tag)
    # 关键词三通道 + 向量通道都只在这个 db 上跑
    # 向量：allowed 作为 mask 传入 vector_math.top_hits，必须在 argpartition 之前生效
```

- 向量过滤必须在候选生成阶段完成，不能先取全库 top 40 再过滤；否则 `target=notes&line=X` 仍可能 0 条。
- `vector_math.top_hits(db, query_vec, dim, limit, allowed_ids=None)`：加载矩阵时同时取一份 `chunk_id` 列表；`scores[~mask] = -inf` 后再 `argpartition`。
- 缓存 key 加 `role`：资料矩阵只签名 `index.sqlite*`，笔记矩阵只签名 `notes.sqlite*`；编辑笔记不再打掉资料矩阵缓存。

### 6.3 `all` 的融合

**候选池**

- `SOURCE_POOL = 16`、`NOTE_POOL = 8`，总 24，与现有 `RERANK_POOL` 对齐。
- `mix=0` → 只开资料 lane；`mix=1` → 只开笔记 lane；`0<mix<1` 时按池子预留。
- 笔记库不足 8 条按实际；空出的名额可回填资料，但总数不超过 24。
- `mix=1` 时只开笔记 lane，`q_note=k`，跳过相关性门槛（用户明确只要笔记）。

**rerank**

- 把 16+8 条候选合成一个列表，调用一次 `provider.rerank(query, documents, top_n=len(documents))`。
- 同一模型、同一 query 下分数逐对可比；不要分库调用两次（除非两库配置了不同 rerank 模型）。
- 修 `search.py:550` 的 `rerank.enabled` 判断；修 `top_n` 截断。
- rerank 不可用/失败：两 lane 各自用 lane 内 RRF 名次归一为 `1/(RRF_K+rank)`，跨 lane 只用于排序键，不相加；`degraded` 加 `rerank`。

**配额与门槛**

```python
# 只有 target=all 才套 mix；target=notes 时 q_note=k，target=sources 时 q_note=0
explicit = query.mix if query.mix is not None else collection.search_mix_notes
mix = clamp(0.25 if explicit is None else explicit, 0, 1)   # 不能用 `or`，否则显式 mix=0 被吃掉
q_note = min(len(note_ranked), floor(k * mix))             # 默认 k=6 → 1
if source_ranked:
    # 两个 lane 的分数先各自 min-max 到 [0,1]，再做门槛；raw rerank 可能是负数，
    # 直接 `note >= 0.5 * source` 会把“负得少”误判为相关（评审 P1-6）。
    # 单条 lane 的 max==min 时分母为 0：该 lane 归一化分数定为 1.0，不要产生 NaN。
    keep_notes = note_lane_norm_best >= NOTE_GATE * source_lane_norm_best  # 0.5
else:
    keep_notes = True   # 资料 lane 为空时 max([]) 会抛，也不能把笔记误杀
if not keep_notes or q_note == 0:
    q_note = 0
```

- `note_pool = min(24, max(8, q_note + 2))`，不要固定 8：`k=12, mix=1` 时 q_note=12，池子必须装得下，否则会被池子截断（评审 P1-10）。`source_pool = 24 - note_pool`。
- 先取 `q_note` 条笔记、`k-q_note` 条资料；某侧不足时另一侧回填，结果总数优先。
- `mix` 是上限，不是必须填满；没有相关笔记时全部返回资料，不硬塞。
- `k<4` 时 `q_note=0`（`floor(0.25k)`），这是有意为之：小 k 查询以资料为主；需要笔记请显式 `target=notes`。
- `mix=1` 时跳过 `keep_notes` 门槛，否则显式要笔记的查询会被门槛清零。
- `target=notes` / `target=sources` 是单 lane：不套 `mix`、不套 `k<4`、不套门槛；`notes` 直接返回 `k` 条笔记，缺库回 `notes_index_missing`。`mix` 只属于 `target=all`。
- 返回 `sections: {sources: [chunk_id, ...], notes: [chunk_id, ...]}`（P0 可选字段，定义结构并改 `_envelope`；不定义就别加），`results` 仍是兼容的扁平列表，每条带 `index`。
- rerank 的 `top_n`：`target=all` 用 `len(documents)`；`target=sources/notes` 保持旧的 `RERANK_TOPN`，避免单库 golden 排序/分数被无意改掉（评审 P2-1）。

**为什么不是“拼成一个 RRF 池再截 24”**

- 真实库 19,668 source chunk vs 47 note chunk；拼池后笔记 rank 会被资料尾部推到 24 名之外，连 rerank 都进不去。
- 两库各有一个 rank 1，直接相加会重复计分。
- 因此：**RRF 只在 lane 内计算，跨 lane 用池子预留 + 结果配额 + 门槛融合。**

### 6.4 结果字段与引用

- 新增 `index: "sources"|"notes"`；保留 `kind/slug/title/line_id/note_type/page/chunk_id/score/channels`。
- note 命中 `page=null`；P0 字段升级后带 `status/valid_from/valid_to/tldr`（列表页可直接显示）。
- `_citation()` 不变：note → `[[slug]]`，source → `[[slug#pN]]`；P2 claim → `[[slug#c1]]`。
- `get_chunk(chunk_id, index=None)`：显式 `index` 优先；否则 `id >= BASE` 走笔记库。
- `outline(doc)`：note 走 notes 库；source 走资料库。
- `all_collections`（MCP 跨库）：逐 collection 按上述规则取，再按库轮转/配额合并；不同 collection 的 rerank 模型可能不同，不跨库按 score 硬排。

`degraded` 码表（P0 收口，避免各层各叫一个名字）：

| 码 | 触发条件 | 行为 |
|---|---|---|
| `notes_index_missing` | 文件不存在（不是 0 note） | `target=notes` 返回 error，不返回 `no_match`；`all` 只用资料 lane |
| `sources_index_missing` | `index.sqlite` 不存在/不可读 | `target=sources` error；`all` 只用笔记 lane（若也在迁移则直接 error） |
| `notes_index_migrating` | `index_layout.state in (building, cleanup)` | 笔记写 503；`target=notes` 返回该码；`all` 只用资料 lane |
| `notes_vectors_missing` | 笔记有 chunk 无 vec，或 `notes_needs_embedding > 0` | 关键词仍返回；向量 lane 跳过；提示 `reindex index=notes mode=vectors` |
| `rerank` | `rerank.enabled=false`、无 key、调用失败 | 两 lane 各自 lane-rank，不混排 |

### 6.5 notes 专用增强（P1）

| 增强 | 做法 | 时机 |
|---|---|---|
| head chunk | `text = title + "\n" + (tldr or "")`，`heading=NULL`，`role='head'`；FTS 与向量都能命中标题/tldr | P1 |
| embed_text | `title｜tldr\n\nheading_path\n\nchunk_text`；`chunk.text` 仍存原文供 snippet；`embed_cache` 键用 `sha256(embed_text)` | P1 |
| 标题 LIKE 过渡 | head chunk 落地前，notes lane 加一个 title LIKE 通道，只对 note 生效 | P0 可选 |
| `line/type/tag` | 候选阶段 SQL/mask 过滤；非法 `type` 400 | P0 |
| 时间衰减 | 默认关闭；需要时只作用于 notes lane，`λ=0` 默认，参数进 debug | P2 以后 |
| 笔记去重 | notes lane 进 rerank 前按 `doc_id` 去重，保留最高分 chunk | P0 |

**默认过滤**：`status in ('active','open','conjecture')`；`refuted/superseded/archived` 默认不返回，显式 `status=` 或 `include=all` 才返回。P0 字段落地后生效；旧笔记缺 status 视为 `active`。

---

## 7. 笔记系统升级

### 7.1 P0：6 个 note 级字段

| 字段 | 类型 | 缺省 | 语义 |
|---|---|---|---|
| `tldr` | string，单行 ≤280 | NULL | 一句话结论；P1 进 head chunk/embedding |
| `status` | enum `active/open/conjecture/refuted/superseded/archived` | `active` | 生命周期；默认过滤 |
| `valid_from` | `YYYY-MM-DD` | NULL | 知识生效起点 |
| `valid_to` | `YYYY-MM-DD`（不含当日） | NULL | 生效终点 |
| `superseded_by` | note slug | NULL | 被谁取代 |
| `confidence` | float 0..1 | NULL | 作者自评，不替代证据 |

**存储**：只写 frontmatter；`frontmatter.NOTE_ORDER` 固定顺序；`create_note` 的固定白名单必须接新字段（否则 HTTP/MCP 传进来会被静默丢掉）；`update_note` 支持 `fields` 补丁且保留未知 key。

**校验**：

- `status=superseded` 必须有 `superseded_by`；`superseded_by` 非空时 status 必须是 `superseded`；不自动改状态。
- `superseded_by` 不能自指；沿链 DFS 深度 8 检测环；目标 slug 不存在允许（投影标 `unresolved`）。
- `valid_from > valid_to` → 400；`confidence` 渲染为 `0.7` 而不是 `1`，避免被解析成 int。
- 旧笔记不回填、不批量重写；读取时缺省 `status=active`。

**DB 投影**：`note` 表加列；值来自文件解析，不由 DB 推导；`list_notes` 增加 `status/include` 过滤；`get_note` 继续返回 frontmatter。

### 7.2 P1：笔记检索质量

- head chunk + `embed_text`（见 6.5）。
- 笔记库独立 `embed_cache`；只改 status 不重嵌，改 tldr/正文才重嵌。
- `notes_index_status`、`notes_needs_embedding` 进 summary/UI。
- 相似笔记（按 head chunk 向量）可作为工具，不塞进主检索。

### 7.3 P2：claim / edge / slot

> P2 依赖 P0；**不要在 P0 前建 claim 表**。以下为设计定稿，实施另开 plan。

**claim 写在正文受控块**（一条 claim 一个 fenced block，info string 精确 `kb-claim`）：

````markdown
## 七音判断的顺序

```kb-claim
id: c1
status: active
subject: 七音判断
predicate: 判断顺序
object: 先由低音确定七音性质，再看上方叠置音
polarity: 1
confidence: 0.7
valid_from: 2026-11-30
evidence: [C011#p49:supports, C011#p52:supports]
```
````

- 字段：`id/status/subject/predicate/object/polarity/confidence/valid_from/valid_to/superseded_by/evidence/edges/origin/asserted_on`。
- 块内 `key: value` 从第 0 列起、禁止缩进，复用 `frontmatter.parse_block`；列表可写行内 `[a, b]` 或 `key:` 后缩进 `- item`。
- `id` 规则 `^[a-z0-9][a-z0-9._-]{0,31}$`；全局 id 为 `<note_id>:<local_id>`；引用 `[[slug#c1]]`。
- 缺省 `status=proposed`；agent 写入强制 proposed，作者审核后才 active。
- 解析全或无：任一坏块整篇 `claim_error`，不更新 claim 投影，但正文仍可检索；解析前扫重复键；普通 fence 内的示例不识别。
- claim 块在切块前剔除，保留偏移映射；claim 文本不进笔记正文向量（避免双重语义），单独进 `claim_vec`。

**表（只建在 notes.sqlite）**：

```sql
claim(claim_id PK, note_id, local_id, status, subject, predicate, object,
      polarity, confidence, valid_from, valid_to, superseded_by, origin,
      asserted_on, present, body_hash, updated_at)
claim_evidence(claim_id, target_kind, target_id, page, chunk_id,
               relation, quote, pinned_sha)
edge(src_claim_id, dst_claim_id, relation, weight, origin, status, created_at)
edge_decl(decl_id PK, note_id, src, dst, relation, status)  -- 去镜像声明
slot(slot_key PK, subject_key, predicate_key, functional)
claim_fts(...) / claim_vec(claim_id, dim, v, model)
```

- `claim` 用 `present=0,status='retracted'` 墓碑，不硬删；`claim_id` 稳定不重编号。
- `edge` 与 `edge_decl` 去镜像：声明一侧存，查询双向 union；对称关系排序归一。
- `contradicts` 不传递；`supersedes/refines` 查询限深 3，不物化闭包。

**关系词表（12 个）**：

- 证据关系（`claim_evidence.relation`）：`supports/refutes/mentions/context`。
- 命题关系（`edge.relation`）：`contradicts/supersedes/refines/generalizes/depends_on/same_as/answers/derives_from`。
- 端点类型白名单在应用层校验；未知关系整篇 claim_error，不做自由字符串。

**slot 与矛盾/盲区**：

- `slot_key = norm(subject) + "." + norm(predicate)`，`object_key` 归一化。
- 矛盾候选：同 slot、live、有效期重叠、极性相反；或 functional slot 不同 object；且没有 `same_as/supersedes` 解释。
- 覆盖盲区：零 claim 笔记、无 evidence 的 claim、refuted 无 refutes 证据、学习线开放问题无 `answers`、有 tldr 但零 claim。
- 写入去重：同笔记同 slot/object/极性/有效期复用；跨笔记同义只提示 `same_as`，不自动合并。

**工具（P2）**：`kb_claim_list`、`kb_claim_show`、`kb_claim_propose`、`kb_claim_review`（只读 + 审核写）、`kb_notes_search`。agent 自动建边一律 `proposed`；作者审核后才 `active`。

**反模式**（P2 护栏）：agent 直写 active、用 `type` 表生命周期、自动 supersede/合并、只写 DB 不写文件、自动重编号 claim id、claim 块进正文向量、无证据 supports/refutes、从 claims 自动 rollup 改文件 status、全库自动抽取并激活、硬删 claim。

### 7.4 P3：review / retrieval_log

- `review(claim_id, due, interval, ease, last_reviewed_at)` 或 note 级；先做简单间隔规则（1/3/7/21 天），不引入 FSRS。
- `retrieval_log(query, hit_ids, used)` 用于后续评估；默认关闭，避免写放大。
- 复习结果不写回 `line.review_queue`，避免两套真相。

---

## 8. 接口与 UI

### 8.1 HTTP

| 端点 | 改动 |
|---|---|
| `GET /collections/{id}/search` | 新增可选 `mix`、`type`、`tag`；`degraded` 新增 `notes_index_missing`/`sources_index_missing`/`notes_index_migrating`/`notes_vectors_missing`；`results` 字段兼容，新增 `index` 与可选 `sections` |
| `GET /collections/{id}/docs` | 语义收窄为只返回 source；笔记走 `/notes` |
| `GET /collections/{id}/notes` | 形状不变；`q` 改查 notes 库；新增 `status`/`include` 参数 |
| `POST /collections/{id}/notes` | 接受 6 个新字段 |
| `PATCH /notes/{id}` | 接受 `fields` 补丁 + 可选 body；`base_rev` 仍是唯一并发锁 |
| `POST /admin/reindex` | 新增 `index=all|sources|notes`（默认 all）；`docs` 过滤允许配 `mode=full|vectors`，但每个 doc_id 必须属于 `index` 指定的库，否则 400；job meta 带 `index` |
| `GET /collections/{id}/stats` / `summary` | 保留旧键；新增 `indexes{sources,notes}`、`notes_index_status` |

### 8.2 MCP

- `kb_search`：**不是“schema 不动”，是“只加可选参数、不缩已有字段”**；`target` 语义按新路由，新增 `mix/type/tag`（评审 P1-9）。
- 新增 `kb_notes_search`：薄封装，强制 `target=notes`，默认 `k=6`，支持 `line/type/tag/status`。
- 新增 `kb_reindex`：`index=all|sources|notes`、`mode=full|vectors`、`docs`；用于迁移/补算。
- `kb_note_create`：接受 6 个新字段；`kb_note_update`（P1）接受字段补丁；`kb_note_append` 不变。
- `kb_get`/`kb_jump`：`index` 可选；note chunk 按 BASE 判断归属。
- `target=notes` 缺库时，`server/mcp_server.py:867/898/942` 这三处“空结果 → no_match”不能套用；必须把 `notes_index_missing` 原样返回为 `error`/`degraded`，否则 agent 会误判“库里没有”。
- **工具计数断言**：`server/mcp_server.py:3796/3806` 的 `len(TOOLS)==len(TOOL_HANDLERS)` 与 `tests/mcp_selftest.py:533` 的固定下标 `_call(14,"kb_stats")` 必须同步改；新工具追加到表尾或改成按名字查找。
- `db.vector_stats()` 不加字段（`tests/jobs_quota.py:386-441` 精确集合断言）；分库调用。

### 8.3 Host / 客户端

- `index.js:792-812`：这里不是“透传”，是**白名单重建**对象；不把 `indexes`/`notes_index_status`/`notes` 加进白名单，host 聚合会静默丢字段（评审 P1-8）。
- `client/src/40-shell.js:181-217`：`indexMeta` 不认识 `empty`，`notes_index_status=empty` 会被当异常；`vectorMeta` 同时读 `c.chunks`/`c.vectors.count`/`c.needs_embedding`，分库后会互相矛盾。双读回退要按 `indexes.sources/notes` 各取各的计数，`empty` 单独渲染为「空库」而不是错误。
- `client/src/30-data.js:1826-1836`：资料页只数 `kind==='source'`；`/docs` 收窄后笔记 chip 改读 summary 的 `notes`，不能继续从 `/docs` 数；补算横幅只数资料（2384-2410）；笔记页加「索引未建」空态。
- `client/src/30-data.js:4222-4230`：搜索 Tabs **已经**传 `target`，不要再改一遍；真正要改的是结果 Tag 用 `index`（不是 `kind`，两库都有 `kind`），`openResult` 不变。
- `client/src/46-agent.js:445-455`：点建议代表资料索引，不要拿合计。
- 笔记编辑器 P0：展示/编辑 `tldr/status/valid_from/valid_to/confidence`；`superseded_by` 先只读展示。若排期紧，P0 只做 API + 详情页只读，编辑器 P1。

### 8.4 文档

`docs/API.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/DETAIL.md`、`BUILDLOG.md` 五处同步。重点写：两库布局、`index_status` 语义收窄、`target` 路由、`mix` 默认 25%、迁移/降级命令、claim 块格式（P2）。

---

## 9. 测试与验收

### 9.1 测试矩阵

| 类别 | 用例 | 断言 |
|---|---|---|
| 迁移 | 7 notes → notes.sqlite | doc/chunk/vec 计数、id=BASE+old、rev/dedupe/sha 全等 |
| 迁移幂等 | 连续跑两次 | 第二次直接返回 split，不重复复制 |
| 迁移 checkpoint | Phase 1/3 后检查 tmp-wal/shm | 无残留；reopen 后 `integrity_check=ok`、计数全在（覆盖 P0-1） |
| 迁移窗口写 | building/cleanup 并发 `create_note/update_note` | 返回 503 `notes_index_migrating`；迁移后该笔记仍在 `notes.sqlite`，未丢未重（覆盖 P0-2） |
| 崩溃恢复 | 在 building/cleanup 各注入异常 | 重启后能继续或干净回退，无重复/丢失 |
| 回滚 | downgrade 脚本 | 旧布局恢复，旧版本能打开，笔记数一致 |
| 隔离 T1 | `target=sources` + 强制 note 向量最近 + rerank 把 note 排最前 | 结果 0 条 note（CI 红线） |
| 隔离 T3 | 30 条 source 比唯一 note 更近 | `target=notes` 仍返回该 note（至少进候选池） |
| line | `target=notes&line=L1`，L2 笔记更近 | 结果无 L2、无 source |
| 配额 | `target=all, k=6` | note ≤1；k=8 ≤2；k=12 ≤3；k=3 → 0 |
| 门槛 | 资料查询 + 无关笔记 | 笔记不出现（gate 生效） |
| 缺库 | 删 notes.sqlite 后 `target=notes`/summary/get_note/reindex | `notes_index_missing`，不是 `no_match`；且**不会自动重建空文件**（覆盖 P0-3） |
| 门禁 | 迁移后旧版二进制打开 store | 明确报「格式版本更高」，不静默 0 笔记（覆盖 P0-4） |
| rerank 关闭 | `rerank.enabled=false` | 不调用 provider；回退 lane rank |
| 重建 | `reindex index=notes` | 资料 `built_at` 不变；笔记 `built_at` 变 |
| 统计 | summary | `indexes` 两库计数不含对方；旧键仍在 |
| 笔记字段 | 创建/更新/校验 | 6 字段 roundtrip；旧笔记读取默认 active；环/自指 400 |
| UI | 概览/设置/搜索/笔记页 | 两库状态、分组按钮、结果 Tag 用 `index`、笔记空态 |
| MCP | 新工具 + selftest | `TOOLS`/`HANDLERS` 计数、按名调用、schema 校验 |
| 性能 | `target=notes` | P95 不高于现状；`all` 不高于现状 20% |

新增测试文件建议：`tests/notes_split.py`、`tests/notes_search.py`、`tests/notes_fields.py`、`tests/notes_claim.py`（P2）；修改 `tests/jobs_quota.py`、`tests/mcp_selftest.py`、`tests/e2e.py`、`tests/golden`。

### 9.2 live 验收（baroque 副本）

1. 迁移前：source 44/19,668/19,668；note 7/47/47。
2. `dry_run` 复制到临时目录，全绿后再对 live 执行。
3. 迁移后：`index.sqlite` doc 44、note 行 0、chunk 19,668；`notes.sqlite` note 7、chunk 47、vec 47。
4. 随机抽 3 条 note 向量，与迁移前 dot product 误差 < 1e-6。
5. `kb_search(target=sources)` 20 条查询无 note；`target=notes` 能返回 7 条笔记；`target=all, k=6` 笔记 ≤1。
6. `reindex index=notes` 后资料 `last_indexed_at` 不变。
7. 旧版本二进制在临时 store 上打开 v2 → 明确报“格式版本更高”。

### 9.3 不变式（必须一直成立）

- `index.sqlite` 中 `SELECT COUNT(*) FROM doc WHERE kind='note'` 恒为 0。
- `notes.sqlite` 中 `SELECT COUNT(*) FROM doc WHERE kind='source'` 恒为 0。
- 两库 `chunk.id` 不相交；笔记 id ≥ BASE。
- 每篇 `notes/*.md` 最多对应一条 note doc；`dedupe_key` 非空时唯一。
- `target=sources` 结果 `kind` 全为 `source`；`target=notes` 全为 `note`。
- 笔记写入不改变资料库 `meta.stale`。

---

## 10. 实施计划

### 10.1 里程碑

| 里程碑 | 内容 | 预计 | 依赖 | 验收 |
|---|---|---:|---|---|
| M0 | 方案拍板（本文） | 0.5d | 四份调研 | 用户确认 D1–D8 |
| M1 | 存储拆分 + 迁移 | 3.5d | M0 | `notes.sqlite` 建成；锁/checkpoint/迁移/校验/回滚脚本通过 |
| M2 | 检索路由 + 融合 | 2d | M1 | T1/T3 红线；`all` 配额；缺库 degraded |
| M3 | 笔记 6 字段 + 投影 | 1d | M1 | frontmatter roundtrip、校验、旧笔记兼容 |
| M4 | service/HTTP/MCP/UI 接线 | 1.5d | M1–M3 | 端点可用；UI 两库状态；MCP selftest |
| M5 | 测试/文档/灰度 | 2d | M2–M4 | 测试矩阵全绿；baroque 副本验收 |
| P1 | head chunk/embed_text/检索增强 | 2–3d | M5 | 标题/tldr 可召回；笔记向量独立缓存 |
| P2 | claim/edge/slot/审核工具 | 5–7d | P1 | 受控块解析、矛盾/盲区只读、proposed 审核 |
| P3 | review/retrieval_log | 3–5d | P2 | 简单间隔复习；日志可关闭 |

P0 合计约 **10 人日**；四人并行、M4 收口，日历约 **5–6 天**（M1 含迁移脚本、锁改造、强杀恢复与回滚演练）。

### 10.2 写入 scope（避免并发冲突）

| 里程碑 | 文件 scope | 负责人建议 |
|---|---|---|
| M1 | `server/kb/db.py`、`store.py`、`ingest.py`、`quota.py`、`scripts/notes_split.py` | db-scout |
| M2 | `server/kb/search.py`、`vector_math.py` | search-scout |
| M3 | `server/kb/notes.py`、`frontmatter.py`、`chunking.py` | notes-scout |
| M4 | `server/kb/service.py`、`httpd.py`、`mcp_server.py`、`client/src/*`、`index.js` | surface-scout |
| M5 | `tests/*`、`docs/*`、`BUILDLOG.md` | lead + reviewer |

`service.py` 是共享集成点，只由 M4 改；M1–M3 先暴露函数/字段，M4 接线，避免三人同时改同一文件。M1 的迁移脚本不依赖 M2/M3，可先行。

**最容易漏的调用点清单**（评审 P1-7，M4 验收逐项打勾）：

| 位置 | 现状 | 拆分后 |
|---|---|---|
| `server/kb/service.py:1115-1168` `delete_doc/_find_doc` | 只查 `col.db` | 先按 `doc.kind`/显式 `index` 选库；同 slug 的 source/note 不能误删 |
| `server/kb/service.py:1562-1574` `get_chunk` | 只查 `col.db` | `id >= BASE` 查笔记库，否则资料库；显式 `index` 优先 |
| `server/kb/service.py:1620-1645` `reindex` | `known` 只来自 `cols[0].db.list_docs`；`mode!=full` 时也套 `docs` | 两库分别列 known；`docs` **允许 `full` 和 `vectors`**（与 §8.1 一致），但每个 doc_id 必须先按 `index=sources|notes` 找到所属库，找不到就 400；禁止把笔记 doc_id 塞进资料重算 |
| `server/kb/service.py:874-879` `patch_collection` | 换 embedding 只清资料 `vec` | 两库各清各的；`notes_embedding` 未变时不清笔记 |
| `server/kb/ingest.py:945-975` `backfill_vectors` | 只遍历 `index.sqlite` | 按 `index` 参数分库；`needs_embedding` 各算各的 |
| `server/kb/notes.py:184` | `collection.mark_fresh()` 清资料 stale | 笔记写入只 `notes_db.mark_fresh()`；其余 11 处 `collection.db` 逐一改成 `notes_db_if_exists()` |
| `server/mcp_server.py:867/898/942` | 空结果转 `no_match` | `notes_index_missing` 原样返回 error/degraded，不吞成 no_match |
| `index.js:792-812` | 白名单重建 summary | 把 `indexes`、`notes_index_status`、`notes` 加进白名单 |

### 10.3 每步的完成定义（DoD）

- 代码：`python -m compileall server` 通过；`pytest` 相关用例通过；`git diff` 只含 scope 内文件。
- 迁移：`dry_run` 输出计数与校验报告；失败可重跑。
- 检索：T1/T3 测试先红后绿；`debug.kind_pools` 能看出每 lane 候选。
- UI：e2e 能截图两库状态；老数据回退路径可用。
- 文档：`docs/API.md` 与 README 同步，迁移/降级命令可复制执行。

### 10.4 上线顺序

1. 合并 M1 + M5 的迁移测试（不启用自动迁移）。
2. 合并 M2/M3/M4；在 baroque 副本上跑 `dry_run`。
3. 发布新版本；daemon 启动时对 `index_layout` 缺失的 collection 执行迁移（串行、持锁），失败只影响该 collection。
4. 观察 1 周：`/stats`、检索日志、UI 错误；确认后清理 `_bak_notesplit_*` 与 sidecar 备份。
5. P1 单独发版；P2 另立 plan。

**M1 退出条件**（全部满足才允许打开自动迁移）：① baroque 副本 `dry_run` 全绿；② 在 `building` 和 `cleanup` 各强杀一次 daemon，重启后能按动作表恢复且 notes 不丢；③ 旧版二进制打开 v2 副本明确报「格式版本更高」；④ `downgrade` 在副本上跑通并打印需重建的向量数；⑤ `tests/e2e.py` 里 `format_version == 1` 的断言已随新 collection 行为更新。

---

## 11. 风险与回滚

| 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|
| 跨文件迁移非原子，半迁移 | 中 | 笔记暂时不可见/重复 | 状态机 + tmp 库 + 校验 + 单事务删旧行；失败删 tmp |
| chunk id 冲突 | 低 | `get_chunk` 取错文档 | BASE 偏移；两库 id 不相交；测试断言 |
| `dedupe_key` 只在 DB，回滚丢失 | 中 | 去重降级 | sidecar 备份；回滚报告标注；P1 可把 dedupe 写进 collection 级 sidecar |
| 旧版本静默 0 笔记 | 中 | 用户以为笔记丢了 | store `format_version=2` 门禁；发布说明 |
| 笔记 embedding 失败拖垮资料 | 中 | 资料检索停 | 两库独立 `stale`；`notes_index_status`；失败只标笔记库 |
| `all` 配额让笔记不可见 | 中 | 笔记搜不到 | `target=notes` 仍完整；`all` 有 1 条保底（k≥4）；`sections` 可选 |
| rerank 分数不可比 | 低 | `all` 排序怪 | 一次混合 rerank；失败整体回退 lane rank，不混排 |
| 迁移时 daemon 有写请求 | 中 | 数据不一致/新笔记被删 | `Store.migration_lock` + `building/cleanup` 状态拦截；Phase 3 前差量补拷；Phase 4 只删已复制 doc_id；不能只靠 per-instance `col.lock` |
| 大库迁移慢 | 低 | 启动卡住 | 迁移可手动执行；批事务；进度事件 |
| UI 旧字段回退错 | 中 | 状态显示错 | `indexMeta` 双读；golden/e2e 覆盖有/无 `indexes` |
| `vector_math` 缓存未加 role | 中 | 笔记写入打掉资料矩阵 | 缓存 key 加 role + 测试 |
| 删除顺序悬空 | 低 | 检索命中已删笔记 | 先删库行再删文件；启动清悬空 |

**回滚三层**：

1. **关闭新路径**：`index_layout` 回 `unmigrated`，删 `notes.sqlite`，`format_version` 回 1（仅 Phase 4 前；用 `downgrade` 脚本）。
2. **重建回旧布局**：`scripts/notes_split.py downgrade`，从 md + sidecar 重建 `index.sqlite` note 行，`format_version=1`。
3. **最后手段**：从 store 备份恢复整个 collection 目录（迁移前自动备份 `collection.json` 与两个 db 的 sha 清单）。

---

## 12. 待拍板

| # | 问题 | 建议 | 备选 |
|---|---|---|---|
| 1 | `all` 默认笔记配额 25% 是否合适？ | 25%，k=6 给 1 条 | 0%（默认只看资料，笔记显式查）；或 33% |
| 2 | `index_status` 收窄为资料，还是聚合两库？ | **收窄为资料**，笔记用 `notes_index_status` | 聚合最差（surface 建议） |
| 3 | 是否在迁移 Phase 3 把 store `format_version` 升 2？ | **是**（downgrade 脚本先就绪），防旧版静默丢笔记 | 保持 1，仅靠发布说明（不推荐） |
| 4 | 笔记库 schema 复用 `doc/chunk` 还是专用 `note_chunk`？ | **复用**，P0 只加 `note` 列 | 专用表（概念干净但工作量大） |
| 5 | P0 是否包含笔记编辑器的新字段 UI？ | API + 详情只读，编辑器 P1 | P0 全做（+1–1.5d） |
| 6 | claim/edge 是否 P1 就开？ | **P2**，先让拆库稳定 | P1 提前（风险高） |

---

## 13. 结论

这次改动的核心不是“给笔记换一个向量表”，而是**给 collection 引入角色**：资料是证据层，笔记是叙事层，两层各有索引、各有生命周期、各有重建入口。做完 P0 后：

- 资料检索的噪声从结构上消失，不再依赖 `target` 过滤的补丁；
- 笔记可以独立换模型、独立补算、独立备份，不会推动 239MB 大库迁移；
- claim/edge/review 有地方落，不需要再把新表塞进资料库；
- 旧的 `[[slug#pN]]` 引用、MCP 工具、UI 搜索 Tabs 都保持兼容。

建议按 M0 → M1 → M2/M3 并行 → M4 → M5 推进；M1 的迁移脚本先在 baroque 副本上 `dry_run`，全绿后再对 live 执行。
