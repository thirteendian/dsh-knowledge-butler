# 全局笔记库与资料库分离方案

- 状态：**superseded（v4 按「每 Store 一个 notes.sqlite」设计；用户 m01226 改为跨 Store 单例，实施见 `docs/PLAN-GLOBAL-NOTES-V5-2026-11-30.md`）**
- 日期：2026-11-30
- 作者：lead（汇总四份调研 + 三轮评审 + 用户新约束）
- 取代：`docs/PLAN-NOTES-SPLIT-2026-11-30.md`（每 collection 一个 notes.sqlite 的旧方案，不再实施）
- 依据：
  - `docs/research/notes-split-db.md`（存储拆分与迁移）
  - `docs/research/notes-split-search.md`（检索路由与融合）
  - `docs/research/notes-split-model.md`（笔记字段与 claim 路线）
  - `docs/research/notes-split-surface.md`（HTTP/MCP/UI/测试改动面）
  - `docs/research/plan-review.md`、`docs/research/plan-review-round2.md`、`docs/research/plan-review-global.md`、`docs/research/plan-review-global-round2.md`、`docs/research/plan-review-global-round3.md`
  - 讨论 `session-ae3a62b3-caf3-47b0-9efe-67b493343855`
- 用户新约束（m00592）：
  1. **所有笔记不按资料库分，全部放在一起**；
  2. **笔记与各资料库的索引互相隔离**；
  3. 现有笔记全是测试数据，可任意删改。

> 本文只给方案与实施计划，**不改任何代码**。等拍板后再按里程碑实施。

---

## 0. 一句话结论

把「每 collection 一个 notes.sqlite」改为「**每个知识库仓库（Store）一个全局笔记库**」：

```text
~/KnowledgeButler/
├── .kb-butler.json          # format_version=2，notes_index 配置
├── notes/                   # 全局笔记 markdown（唯一真相）
├── notes.sqlite             # 全局笔记索引（FTS + 向量），只装 kind='note'
├── baroque/
│   ├── collection.json
│   ├── sources/ extracted/ progress/
│   ├── index.sqlite         # 只装 kind='source'
│   └── （不再有 notes/）
└── latin/
    ├── collection.json
    ├── sources/ extracted/ progress/
    └── index.sqlite         # 只装 kind='source'
```

任何资料库检索都不会命中笔记；任何笔记检索都不依赖当前资料库；`target=all` 才把两边结果按配额合并。

### 0.1 v3/v4 修订摘要（针对两轮全局笔记 review 的 7 个 P0）

1. **删除集=导入集**：Phase A 同时记 `db_note_ids/md_ids`，`db_only` 非空默认中止；Phase E 只删 `copied_ids`（900/批），不再按 `kind='note'` 全删；新增 `restore --from`。
2. **跨进程互斥**：`<store>/.kb-butler/migrate.lock`（`fcntl.flock`）；daemon 笔记写入口非阻塞试锁，失败 503；CLI 迁移持同一把锁；自动迁移在 butlerd 就绪前完成。
3. **删除链路**：新增 `notes.delete_note`（md 先移 trash 再删 DB）、`DELETE /notes/{id}`、`service.delete_doc` 按 kind 分流、客户端改端点。
4. **gate 不再恒真**：只在 rerank 成功时用 raw 分比较；无 rerank 不做分数 gate，按 `q_note` 配额 + lane rank 交错。
5. **向量层参数化**：`top_hits(db,index_path,...)`、`_load_matrix(db,dim)`、`_signature(store_root,index_path,dim,role)`、`Lane`；笔记 lane 不再读 `collection.db`。
6. **旧版 daemon 升级协议（P0-A）**：迁移前探测 `runtime.json` 的旧 butlerd；v1 store 且旧 daemon 存活时默认拒绝迁移。升级协议写死为「停 daemon → 换代码 → 启动」，CLI 只作备用；Phase E 前二次快照，md/DB 集合变化即中止。
7. **repair 不吃唯一副本（P0-B）**：`repair` 必须 `--from <backup>` 才能写；只删有全局对应且 sha 匹配的 imported 行；`db_only` 或未导入 md 存在时拒绝移目录；verify 分 `green/partial/failed` 三态。

---

## 1. 现状与问题

### 1.1 现状

| 事实 | 位置 |
|---|---|
| 每个 collection 一个 `index.sqlite`，`doc.kind` 同时装 `source` 和 `note` | `server/kb/db.py` schema |
| 笔记写在 `<collection>/notes/*.md`，索引写进同一个 `index.sqlite` | `server/kb/notes.py:99-190` |
| 笔记向量和资料向量共用 `vec` 表 | `server/kb/db.py`、`server/kb/ingest.py` |
| 检索先按 collection 选库，向量通道直接读全库 `vec`，没有 `kind` mask | `server/kb/search.py:315-346` |
| 7 条测试笔记（47 chunk / 47 vec）混在 baroque 的 44 本资料（19,668 chunk / 19,668 vec）里 | live `~/KnowledgeButler/baroque/index.sqlite` |

### 1.2 问题

1. **噪声**：19,668 个资料块对 47 个笔记块，`target=all` 时笔记占比 0.24%，几乎没有可见性。
2. **污染**：`target=sources` 可能返回笔记，`target=notes` 可能返回资料；`line` 过滤也会被向量通道击穿。
3. **耦合**：笔记写入会 `collection.mark_fresh()`，清掉资料索引的 stale 标记；笔记 embedding 失败会诱导重建整个资料库。
4. **未来扩展**：claim/edge/review 表如果继续挂在资料库上，会随资料库备份、换模型、删除而抖动；它们本质上是跨资料库的知识。

### 1.3 为什么不是「每个 collection 两个库」

旧方案能解决噪声，但不符合「所有笔记放一起」：

- 同一条笔记无法同时属于 baroque 和 latin；
- 跨资料库的 claim/edge 需要跨库 JOIN 或复制；
- 笔记检索要遍历所有 collection，`target=notes` 没有单一入口；
- 迁移要为每个 collection 维护一套 notes.sqlite 状态机，复杂度高。

---

## 2. 决策表

| # | 决策 | 结论 | 理由 |
|---|---|---|---|
| D1 | 笔记范围 | **一个 Store 一个全局笔记库**，该 Store 下所有 collection 共用 | Store 是备份/同步/配额边界；笔记是跨资料库的知识 |
| D2 | 物理路径 | `<store>/notes.sqlite` + `<store>/notes/` | 用户内容可见、易备份；DB 与 md 同层，路径短 |
| D3 | 索引 schema | 复用 `CollectionDB` 的 `meta/doc/chunk/chunk_fts/chunk_trgm/vec/embed_cache/note` | 不维护第二套 chunk/向量代码；只是换一个 DB 文件 |
| D4 | 笔记归属 | `note.collection_id` 可空；frontmatter `collection` 保留为来源 | 笔记可以不属于任何资料库；归属只用于过滤/引用解析，不用于分库 |
| D5 | chunk id | 笔记 chunk 从 `BASE=2^40` 起；资料 chunk 永远 `< BASE` | 一个 `chunk_id` 就能判断该查哪个库 |
| D6 | embedding/rerank 配置 | Store 级 `notes_embedding`/`notes_rerank`，缺省继承 `defaults.embedding`/`defaults.rerank`；不再读 collection.embedding | 笔记全局，不能随某个 collection 换模型；需要时 query 可 embed 两次 |
| D7 | 检索 | `target=sources` 只查资料；`target=notes` 只查全局笔记；`target=all` 才合并，笔记配额 25%、gate 0.5 | 物理隔离之外再加检索层隔离 |
| D8 | 状态 | `Collection.index_status` 只表示资料；新增 `Store.notes_index_status`；summary 增加 `indexes{sources,notes}` | 笔记 embedding 失败不能诱导重建 19,668 个资料块 |
| D9 | 迁移 | 默认 **import**（保留现有 7 条测试笔记），`--mode=reset` 可清空；先备份、再建全局库、验证后升 `format_version=2`、最后清资料库里的 note 行 | 用户允许删，但保留更安全；顺序保证旧版不会看到半状态 |
| D10 | 门禁 | `.kb-butler.json` 的 `format_version` 升 2；旧版 `Store.open` 会拒绝；降级默认丢笔记，必须显式 `--drop-notes` | 旧版读不到全局笔记，静默丢比报错更糟 |
| D11 | 未来 claim | claim/edge/review 直接建在全局 `notes.sqlite` | 天然跨资料库，不随资料库删除而消失 |

---

## 3. 目标架构

### 3.1 目录与元数据

```text
<store>/
├── .kb-butler.json
│   ├── format_version: 2
│   ├── defaults.embedding
│   ├── defaults.notes_embedding   # 可选，缺省继承 embedding
│   ├── defaults.rerank
│   ├── defaults.notes_rerank      # 可选，缺省继承 rerank
│   └── notes_index: {path:"notes.sqlite", dir:"notes", layout:"global"}
├── notes/
│   └── <slug>.md
├── notes.sqlite
├── <collection>/
│   ├── collection.json
│   ├── sources/
│   ├── extracted/
│   ├── progress/
│   └── index.sqlite
└── .kb-butler/
    ├── migrate.lock                 # store 级迁移锁（fcntl.flock）
    ├── backups/notes-globalize-<ts>/
    └── trash/notes-globalize-<ts>/
```

`collection.json` 不再需要 `notes` 字段；旧的 `notes/` 目录在迁移后移入 trash。`Collection` 不再有 `notes_dir` 属性（或保留为只读兼容别名，但内部禁止再用它拼路径）。collection id 不能是 `notes`、`notes.sqlite`、`.kb-butler`（与 store 顶层保留名冲突，创建时拒绝）。

### 3.2 职责表

| 组件 | 资料库 `index.sqlite` | 全局 `notes.sqlite` |
|---|---|---|
| 内容 | `kind='source'` | `kind='note'` |
| markdown | `sources/` + `extracted/` | `<store>/notes/` |
| FTS/trgm | 有 | 有 |
| 向量 | 有，用 `collection.embedding` | 有，用 `notes_embedding` |
| 对外计数 | `docs/chunks/vectors` | `notes/chunks/vectors` |
| 状态 | `Collection.index_status` | `Store.notes_index_status` |
| 删除 collection | 整个目录删除 | 笔记保留；`note.collection_id` 置 NULL，不保留悬空归属 |
| 备份/配额 | 按 collection | 按 store 顶层 |

### 3.3 笔记身份

- `note_id`：仍用 `n` + 随机串，**全局唯一**。
- `slug`：全局唯一；笔记与任意资料库的 source slug 也不能撞（创建/改名时遍历所有 collection 的 `doc_by_slug` 检查）。
- `dedupe_key`：全局唯一索引。
- `doc.rel_path`：`notes/<slug>.md`，相对 **store 根**，不再相对 collection。
- `note.collection_id`：可空。通过 `/collections/{id}/notes` 创建时写 `id`；通过全局 `/notes` 创建时默认 `null`；删除 collection 时置 `null`，避免“悬空归属”在 verify 里无法判定。
- frontmatter 的 `collection` 保留：它是来源/归属提示，不是物理分区。导入旧笔记时写入原 collection id。
- `note.collection_id` 与 frontmatter `collection` 必须一致（都为空或同一个 id）；PATCH 改归属时同时改两处，否则 `verify` 报 `collection_mismatch`。
- `line_id` 保留；它属于某个 collection。全局笔记如果同时有 `line`，必须同时有 `collection_id`，否则列表拒绝该组合（避免同名 line 歧义）。

### 3.4 引用规则（P0）

| 场景 | 规则 |
|---|---|
| 笔记引用资料 | 有 `collection_id`：`sources: [C011#p49]` 按 home collection 解析；没有 home：P0 要求 `sources` 为空 |
| 资料引用笔记 | 资料正文不写笔记引用；只在搜索结果/UI 里显示 |
| 笔记引用笔记 | `[[other-note-slug]]` 全局解析；不做跨库前缀 |
| 跨资料库引用 | P1 支持 `[[baroque/C011#p49]]`；P0 不开放，避免半套解析 |

> 这是 P0 的保守边界。用户如果希望一条笔记同时引用 baroque 和 latin 的资料，P1 再开显式 `collection/slug` 语法；不要用「按 slug 猜 collection」的隐式规则。

---

## 4. 数据模型

### 4.1 全局 `notes.sqlite`

复用 `CollectionDB`，只是构造参数不同：

```python
CollectionDB(<store>/notes.sqlite, store_id=store.id, collection_id="__notes__")
```

`meta` 增加：

| key | 值 |
|---|---|
| `role` | `notes` |
| `layout` | `global` |
| `chunk_id_base` | `1099511627776`（2^40） |
| `schema_version` | 仍为 1（P0 不升 schema version；用 `meta.role` 区分） |
| `embed_model` / `embed_dim` | 来自 `notes_embedding` |
| `built_at` / `stale` / `last_indexed_at` | 笔记索引状态 |

**对象边界**：不要让 `Store.notes_db` 懒建（否则 `notes_index_missing` 永远不会出现）。新增 `NotesIndex`（M1）作为唯一入口：

```python
class NotesIndex:
    store: Store
    db: CollectionDB          # 已打开的全局库
    root: Path                # store.root
    notes_dir: Path           # store.root/"notes"
    collection_id = "__notes__"
```

- `NotesIndex.open(store)`：写入口用；文件不存在时创建 schema。
- `NotesIndex.if_exists(store)`：只读入口用；文件不存在返回 `None`，不创建。
- `_index_note(index: NotesIndex, ...)`：只接受已打开的 `NotesIndex`，不再接受 `collection`。
- `Store` 只提供 `notes_index_path` / `notes_dir` / `notes_index_exists()` 三个只读属性；`summary()` 不得通过创建 DB 来判断 missing。

### 4.2 `note` 表新增列（P0）

| 列 | 类型 | 说明 |
|---|---|---|
| `collection_id` | TEXT NULL | 归属资料库；可空；建索引 |
| `tldr` | TEXT NULL | ≤280 字单行摘要 |
| `status` | TEXT NOT NULL DEFAULT `active` | `active/open/conjecture/refuted/superseded/archived` |
| `valid_from` | TEXT NULL | `YYYY-MM-DD` |
| `valid_to` | TEXT NULL | `YYYY-MM-DD`，不含当日 |
| `superseded_by` | TEXT NULL | 目标 note slug |
| `confidence` | REAL NULL | 0..1 |

`doc.status` 继续表示**索引健康**（`ok/error`），不表示笔记生命周期；读盘失败用 `read_error`，不要复用 `status`。

### 4.3 `doc` / `chunk` / `vec`

- `doc.kind='note'`、`doc.rel_path='notes/<slug>.md'`、`doc.pages=0`（`doc.pages` 是 `NOT NULL DEFAULT 0`，不能写 NULL）。
- `doc.sha256` 仍是 **去掉 frontmatter 后的 body** 的 sha256（`server/kb/notes.py:120`）；迁移校验必须用 `frontmatter.parse(text)[1]`。
- `chunk` 沿用 `chunking.build_note_chunks(body)`，`page=NULL`，`heading` 是标题路径。
- `vec` 沿用 `(chunk_id, dim, v, model)`；笔记向量只存在 `notes.sqlite`。
- `insert_chunks` 增加可选 `start_id` / `id_base` 参数；笔记库显式分配 `COALESCE(MAX(id), BASE-1)+1`，不能用 `max(BASE, MAX(id)+1)`（空表时 `MAX(id)` 为 NULL，Python 端会 TypeError，SQL 端 `max(BASE,NULL)` 为 NULL 导致主键冲突）。资料库保持原行为，并断言所有 source chunk id < BASE。
- 导入时若 md 的 `id` 与旧 DB `note_id` 不一致，默认失败并列出；不能用 md id 静默覆盖 DB 身份（`--force` 才以 md 为准）。

### 4.4 不变式

迁移完成后，以下必须成立：

1. 每个 `collection/index.sqlite`：`SELECT COUNT(*) FROM doc WHERE kind='note'` = 0。
2. 每个 `collection/index.sqlite`：`note` 表为空。
3. `notes.sqlite`：`SELECT COUNT(*) FROM doc WHERE kind='source'` = 0。
4. `notes.sqlite`：所有 `chunk.id >= BASE`（列名是 `chunk.id`，不是 `chunk.chunk_id`）。
5. `notes.sqlite`：所有 `note.note_id` 都能在 `doc(note_id)` 找到，且 `doc.kind='note'`。
6. `notes.sqlite`：`note.collection_id` 要么为 NULL，要么是当前 store 的 collection id；删除 collection 时必须置 NULL，不再保留悬空 id。
7. `notes.sqlite`：每条 `note` 的 `doc.rel_path` 文件存在，md 里的 `id` 与 `note_id` 一致，且 md body 的 sha256 与 `doc.sha256` 一致。
8. 全局 slug 不与该 store 任意 collection 的 source slug 冲突（note 与 source 共用可读命名空间）。

`scripts/notes_globalize.py verify` 逐条检查这 8 条。

---

## 5. 检索设计

### 5.1 入口路由

| 调用 | 查哪个库 | 说明 |
|---|---|---|
| `target=sources` | 当前 collection 的 `index.sqlite` | 永远不查 notes.sqlite |
| `target=notes` | 全局 `notes.sqlite` | collection 可选：给了就按 `note.collection_id` 过滤 |
| `target=all` | 当前 collection + 全局 notes | 两边分别召回，合并配额 |
| `/collections/{id}/search` | 同服务层；`target=notes` 时按 id 过滤 | 兼容旧客户端 |
| `/notes/search` | 全局 notes | 新增的 store 级入口 |

`target=all` 和 `target=sources` 仍需要 collection；`target=notes` 不需要。MCP `kb_search` 在 `target=notes` 且无 collection 时走全局；其余保持「无 collection 用默认 collection」的旧行为。

### 5.2 候选与配额

```text
SOURCE_POOL = 16
NOTE_POOL   = min(40, max(8, q_note + 2, min(k, 12)))
q_note      = floor(k * mix)         # mix 默认 0.25
NOTE_GATE   = 0.5
```

- `target=all`：source lane 取 16，note lane 取 `NOTE_POOL`；两 lane 各自去重（source 按 `(doc_id,page,heading)`，note 按 `doc_id`，优先 head chunk）。`target=notes` 单 lane 用 `min(max(k,8),40)`，其余单 lane 仍用 `RECALL_LIMIT=40`。
- 一次混合 rerank：把两 lane 候选合并送 `provider.rerank`，**仅 `target=all`** 用 `top_n=len(documents)`；`target=sources/notes` 保留现有 `top_n=min(max(k,RERANK_TOPN),RERANK_POOL,len)`，避免既有 golden 排序抖动。修 `server/kb/search.py:550` 忽略 `rerank.enabled` 的问题，并把 `model` 传给 `provider.rerank`（当前只传 `base_url`，`server/kb/search.py:559-564`）。`target=all` **统一用 source 的 rerank 模型**（`collection.rerank.model`）给两 lane 打分；`notes_rerank` 只用于 `target=notes`。若用户把 `notes_rerank` 配成不同模型，`target=all` 仍用 source 模型并写 `debug.notes_rerank_ignored=true`；不能用两个模型的分做 gate。
- **gate 只在 rerank 成功时启用，且用 rerank 原始分**：`note_best_raw >= NOTE_GATE * source_best_raw`，同一 rerank 模型下分数可比；若任一 best ≤ 0，关闭 gate 并写 `debug.gate.skipped="nonpositive"`。**无 rerank 时不启用 gate**：RRF 的 top1 都是 `1/(60+1)`，比不出相关性，硬比会恒真；此时只靠 `q_note` 配额 + 交错排序。不能再用「各 lane 各自 min-max」——那样两边最高分都是 1.0，gate 恒真。
- 最终排序（仅 `target=all`）：
  - rerank 成功：**对两 lane 合并后的 rerank 原始分做联合 min-max**，按归一化分排序（gate 仍用未归一化的 raw 分，两者不要混用）；`target=sources/notes` 保持各自现有分数。
  - 无 rerank：**不做跨 lane 分数比较**，按 lane rank 交错，序列写死：对 `i in 0..q_note-1`，note 放在 1-based 位置 `ceil((i+1)*k/(q_note+1))`，其余位置按 rank 填 source；**回填只用 source，source 用尽就留空，不拿 note 补位**（唯一例外是 source lane 为空，见边界）；`q_note` 用尽后不再加 note，总数可少于 `k`。例：k=6,q=1 → note 在第 3 位；k=8,q=2 → note 在第 3、6 位。序列写 `debug.interleave`，T3 按该公式断言。
  - gate/排序结果写 `debug.gate = {note_best, source_best, passed, skipped}`。
- 选择：按联合排序取结果，笔记最多 `q_note` 条、总数最多 `k`；笔记不足时资料补位；资料不足时留空，**不拿笔记补位**（source lane 为空除外）。`target=notes` 不受此限。
- 边界：
  - `mix=0`：只查资料；
  - `mix=1`：只查笔记，`q_note=k`，跳过 gate；**优先于 `k<4`**，即使 k=2 也返回 2 条笔记；
  - `target=notes`：只看笔记，`q_note=k`，不套 `mix`；
  - source lane 为空：`q_note=k`，保留全部笔记，跳过 gate 与交错；
  - `k<4`：`q_note=0`，`target=all` 不返回笔记（这是配额语义，不是 bug；要笔记请用 `target=notes`）。
- `mix` 必须用 `mix if mix is not None else 0.25`，不能用 `mix or 0.25`，否则显式 `mix=0` 会被吃掉。

### 5.3 过滤

- `line` / `type` / `tag` / `collection_id` / `status` 必须在**候选 SQL 或向量 mask 阶段**过滤，不能等 RRF 之后。
- 笔记的 `line` 过滤要求 `collection_id` 非空（line 属于某个 collection）；无 home 的笔记不能按 line 过滤，API 返回明确错误，不要静默忽略。
- 笔记默认 `status IN ('active','open','conjecture')`；`status=all` 才包含 `refuted/superseded/archived`；`proposed` 不进入默认检索。
- 关键词通道：`chunk_fts` + `chunk_trgm`，JOIN `doc` 时同时按 `d.kind='note'` 和上述条件过滤；`_run_match/_run_like` 改为接收 `lane.db`（不是 `collection.db`），source/notes 两个 lane 各用各的 DB。
- 向量通道：`vector_math.top_hits(db, index_path, query_vec, dim, limit, allowed_ids=None)`，`allowed_ids`/mask 在 argpartition **之前**应用，不要读全库再后筛；`_load_matrix(db, dim)` 也接收 db，不能再用 `collection` 拼 `index.sqlite`。`allowed_ids` 由新增 `Lane.allowed_chunk_ids(line/type/tag/status/collection_id)` 生成（`doc JOIN chunk` 一次 SQL），不要临时写不存在的方法；无 numpy 的 `_vector_hits_python` 也接受同一个集合，不能只给 `top_hits` 加 mask。
- `vector_math._signature(store_root, index_path, dim, role)` 的缓存 key 同时含路径、dim 和 `role`（`source`/`notes`），避免两个库同路径/同 store 的签名冲突。
- `search.py` 内部用 `Lane(db, index_path, embed_cfg, role)` 表示一个检索库；`Collection` 只提供 source lane，`Store.notes_db` 提供 notes lane；没有 `collection` 时也能构造 notes lane。

### 5.4 返回结构

- 每条结果增加 `index: "sources" | "notes"`；可选增加 `collection` 和 `note_collection`。
- `_envelope` 增加 `scope: "collection" | "store"`；全局笔记搜索的 `collection` 为 `null`。
- `degraded` 新增：`notes_index_missing`、`sources_index_missing`、`notes_vectors_missing`、`notes_index_migrating`、`rerank`。
- `target=notes` 且笔记库不存在：返回 `notes_index_missing`（HTTP 200 + degraded，MCP 明确 error），**不能**返回 `no_match`，否则 agent 会误判「库里没有」。
- `target=notes` 在 `service.search` 里**不能**先走 `resolve_collection`：无 collection 时直接 `search_notes(store, ...)`；否则 `resolve_collection` 的默认 collection/早退会把全局笔记挡掉（`service.py:1464-1481`、`search.py:451-456`）。`/notes/search` 和 `kb_search target=notes` 都走这条新入口。
- `sections` 可选：`{sources:[...], notes:[...]}`，给调试/UI 用；默认不返回，避免破坏旧客户端。

### 5.5 `get_chunk`

- `chunk_id >= BASE` → 全局 `notes.sqlite`；
- 否则 → 指定 collection，或遍历所有 collection 的 `index.sqlite`；
- 显式传 `index="notes"` 时只查笔记库；
- 找不到时返回 `not_found`，不要静默回空。

---

## 6. HTTP / MCP / 客户端

### 6.1 HTTP

新增 store 级笔记路由（`store` 查询参数可选，默认 store）：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/notes` | 全局列表；`collection/line/type/q/status/limit/offset` |
| POST | `/notes` | 全局创建；body 的 `collection` 可选 |
| GET | `/notes/{id}` | 全局读取；不需要 collection |
| PATCH | `/notes/{id}` | 全局更新；rev 冲突 409 |
| DELETE | `/notes/{id}` | 删除笔记：先把 md 移入 trash，再删全局 doc/note 行 |
| GET | `/notes/search` | 全局笔记检索；`q/k/mode/collection/line/type/status` |

路由顺序必须是 **`/notes/search` 先于 `/notes/{id}`**：`httpd.py:720-726` 现在把 `parts` 长度为 2 且 `parts[0]=='notes'` 的请求当 note_id，`/notes/search` 会被误判为 `note_id="search"`。

笔记响应固定三个键，不要复用：`status` 是生命周期（active/open/...），`read_error` 是 md 读盘失败原因，`doc_status` 是索引健康（ok/error）。旧 `get_note` 把读盘失败塞进 `status="error"`，与新的生命周期字段冲突，M1 一并改。

保留但改语义：

| 方法 | 路径 | 新语义 |
|---|---|---|
| GET | `/collections/{id}/notes` | 全局列表 + `collection_id=id` 过滤 |
| POST | `/collections/{id}/notes` | 全局创建，`collection_id=id` |
| GET | `/collections/{id}/notes/{note_id}` | 若存在则代理到全局（可选，P1） |

`/collections/{id}/docs` 继续只返回 source。注意 `/collections/{id}/summary` **当前不存在**，M3 新增该端点（或扩展 `GET /collections/{id}` 的返回）；`/stats` 同样需要新增 store 级汇总。`/collections/{id}/summary` 返回：

```json
{
  "docs": 44, "chunks": 19668, "vectors": {"count": 19668, "dim": 1024},
  "notes": 7, "notes_index_status": "ok",
  "index_status": "ok",
  "indexes": {
    "sources": {"status": "ok", "chunks": 19668, "vectors": 19668},
    "notes": {"status": "ok", "count": 7, "path": "notes.sqlite"}
  }
}
```

`POST /admin/reindex`：

```json
{"index": "all|sources|notes", "mode": "full|vectors", "docs": ["..."], "note_ids": ["..."]}
```

- `docs` 只允许配 `index=sources` 且 `mode=full`；
- `note_ids` 只允许配 `index=notes`；
- `index=notes` 全量时按 `store.notes/` 重建；
- job meta 带 `index`，前端进度标签显示「资料索引 / 笔记索引」。

`GET /stats`（store 级）增加：

```json
{"notes_index": {"status":"ok", "count":7, "chunks":47, "vectors":{"count":47,"dim":1024}, "path":"notes.sqlite"}}
```

`PATCH /admin/defaults`（或 `PUT /admin/defaults`）新增 `notes_embedding`/`notes_rerank` 的写入；否则用户只能改 `.kb-butler.json`。`patch_collection` 不再负责笔记模型。

旧 `DELETE /docs/{id}` 收到笔记 id 时：先查全局 notes，命中则转 `notes.delete_note`（保持旧客户端可用），没命中才按资料删除；不能再用 `_find_doc` 在 collection 里找全局笔记。

### 6.2 MCP

不新增工具，避免触发 `server/mcp_server.py:3795/3806` 的 `len(TOOLS)==len(TOOL_HANDLERS)` 与 `tests/mcp_selftest.py:533` 的固定下标；只改 schema/实现：

| 工具 | 改动 |
|---|---|
| `kb_search` | `collection` 继续可选；`target=notes` 时允许无 collection；新增可选 `status`、`notes_collection` |
| `kb_note_list` | `collection` 可选；省略时返回全局列表 |
| `kb_note_sample` | `collection` 可选 |
| `kb_note_create` | `collection` 从 required 改为可选；省略则 `collection_id=null` |
| `kb_capture` | `collection` 可选；无 collection 时 `sources` 必须为空 |
| `kb_note_append` | 先查全局 `notes.sqlite`，再回退旧 collection；找不到返回 `not_found` |
| `kb_get` / `kb_outline` | 笔记路径改为 `store.root + doc.rel_path`；不能用 `collection.path` 拼全局笔记；source 路径保持原样 |

`kb_note_create` 的 schema 改动会影响 agent 调用习惯，但只是放宽必填，不破坏旧调用。

### 6.3 客户端

- **笔记页**：改为 store 级列表；顶部 chips：全部 / 各 collection / 未归属；创建对话框的 collection 可选；空态显示「还没有笔记，创建第一条」；索引缺失时显示「笔记索引未建」+ 重建按钮。
- **删除笔记**：笔记页/详情页的删除走 `DELETE /notes/{id}`，不要复用资料页的 `DELETE /docs/{id}`；确认文案明确「md 会移入 trash，可从备份恢复」。
- **资料页**：只读 `/collections/{id}/docs`，不再按 `kind` 拆笔记；统计卡只显示资料数；加一个「笔记」入口跳到全局笔记页。
- **搜索页**：保留全部/资料/笔记 Tabs；`全部` 用当前 collection 的资料 + 全局笔记；`笔记` 用全局；结果 Tag 显示「笔记 · baroque」/「资料」；`openResult` 仍用 `note_id || doc_id`。
- **概览/设置**：资料索引按 collection 一行；笔记索引单独一张卡（全局一条），显示 count/status/重建；不要用 collection 的 `chunks/vectors` 推笔记状态。
- **Host `index.js`**：collection 列表的字段白名单重建（`index.js:792-812`）增加 `notes_index`、`indexes`、`notes`；`40-shell.js:181-217` 的 `indexMeta`/`vectorMeta` 双读保留，但笔记状态读新字段。
- **KBJobs**：job 标签显示 `index`；`index=notes` 时不要显示 collection 名。

---

## 7. 迁移

### 7.1 命令

新增 `scripts/notes_globalize.py`（原 `notes_split.py` 不再需要）：

```text
python scripts/notes_globalize.py status
python scripts/notes_globalize.py migrate [--mode=import|reset] [--apply] [--force] [--force-skip-missing] [--no-embed] [--reembed] [--runtime-dir <dir>] [--stop-daemon-first]
python scripts/notes_globalize.py verify
python scripts/notes_globalize.py rebuild [--vectors] [--rebuild-global --from <backup>]
python scripts/notes_globalize.py export --out <dir>
python scripts/notes_globalize.py restore --from <backup>
python scripts/notes_globalize.py downgrade --drop-notes|--export
python scripts/notes_globalize.py repair --from <backup>
```

- `status` 只读：store 版本、daemon 是否存活（`runtime.json` + pid）、全局笔记库是否存在、每个 collection 的 `db_note_ids/md_ids` 差集、孤儿 note、重复 slug/id、向量状态、`verify` 三态预览。
- `migrate` 默认 dry-run；`--apply` 才写。
- `--mode=import`（默认）：保留现有笔记；`--mode=reset`：清空旧笔记，只建空全局库。
- `--mode=reset` 是「丢弃旧笔记」的显式选择：Phase A 跳过 `db_only` 中止，Phase C 只校验全局 0 笔记、FTS 空、source 计数不变，不做 `global_note_ids == md_ids`。如果需要保留，先 `export`，不要用 reset。
- `--force-skip-missing`：仅在 `db_note_ids` 有、md 缺失时继续；这些 DB-only note 不导入、不删除，留在资料库并标记 residue，`verify` 不绿，必须 `restore` 或人工处理。
- `--no-embed`：只建 FTS，不调用 embedding；之后 `rebuild --vectors` 补。
- `--reembed`：即使能复制旧向量也全部重算（换模型/怀疑旧向量脏时用）；默认只在模型相同且向量完整时复制。
- `restore --from <backup>`：从备份 manifest/JSONL 恢复 DB-only note 到全局库（v2）或旧 collection（v1）；P0 至少支持恢复到全局库。若原 md 不存在，按 chunk 的 `char_start/char_end` 写入 buffer（重叠区只写一次，不能简单顺序拼接），frontmatter 从 note 行/manifest 重新 render（`frontmatter.render`）；恢复出的文件标记 `recovered: true`，并在报告里提示校对（无法保证与原文逐字节一致）。恢复成功后必须往 manifest 追加 `restored: [{collection, old_id, new_id, global_sha256}]`，`repair` 同时认 `imported` 和 `restored`，否则恢复后永远 partial。
- `repair`：**必须带 `--from <backup>` 才能写**；不带时只读并退出码 2。只删「manifest `imported` 或 `restored` 里有 `(collection, old_id, new_id)` 映射、且全局 `doc.sha256` 与旧行匹配」的旧 collection note 行；没有对应关系或 sha 不匹配的一律保留并列入「待 restore」，不能按 `kind='note'` 全清。`<collection>/notes/` 的移动条件与 Phase E8 相同：`db_only` 为空且没有未导入 md 才允许移动，否则只报告。

### 7.2 迁移阶段

#### Phase A：审计与备份

0. **探测旧 daemon（P0-A）**：读 `KB_RUNTIME_DIR`（默认 `~/.dsh/knowledge-butler`；也接受 `--runtime-dir`）下的 `runtime.json` 与 `butlerd.py` 的 `InstanceLock`；如果 store 仍是 v1、且旧 daemon 存活，**默认拒绝迁移**并打印「请先完全退出知识管家（停 butlerd）再升级；升级后再启动会自动迁移」。CLI 只作备用，参数 `--stop-daemon-first` 只用于用户确认已停（不主动杀进程）。**探测不到 runtime.json 时不能假定没有 daemon**：默认按「可能有 daemon」拒绝 v1 迁移，必须显式 `--stop-daemon-first`；只有 store 已 v2 或明确 `--runtime-dir` 空目录才可跳过。不能在旧 daemon 还写 `<collection>/notes/` 时进入 Phase E。
1. 获取 store 级**文件锁** `<store>/.kb-butler/migrate.lock`：`fcntl.flock(LOCK_EX|LOCK_NB)`，写入 `{pid, started_at, mode}`；拿不到就退出并打印持锁进程。不能只用 `Collection._lock`（`threading.RLock`，`store.py:59/101-102`），它不跨进程。
2. 扫描每个 collection：
   - `notes/*.md` 文件列表；
   - 每个 md 必须能从 frontmatter 解析出 `id`；缺 id 的 md 默认中止（`--force` 才用文件名生成并回写）；
   - `index.sqlite` 的 `doc(kind='note')`、`note`、`chunk`、`vec` 行；
   - 记录 `note_id/slug/rev/dedupe_key/sources/created/updated` 到 manifest，并分别保存 `db_note_ids` 与 `md_ids`（从 md frontmatter 解析）。
   - 计算 `db_only = db_note_ids - md_ids`、`md_only = md_ids - db_note_ids`；`--mode=import` 下 `db_only` 非空则**中止**，打印缺失清单；`--mode=reset` 跳过此检查（reset 本来就丢弃）。
3. 备份到 `<store>/.kb-butler/backups/notes-globalize-<ts>/`：
   - `manifest.json`（上述元数据 + 文件 sha256 + `db_note_ids/md_ids/db_only` + `imported: [{collection, old_id, new_id, global_sha256}]`）；
   - 每个 collection 的 `notes/` 目录副本；
   - 每个 collection 的 note 行导出（JSONL，含 doc/note/chunk 文本；不含 19,668 个 source 向量）；
   - `db_only/<note_id>.json`（若 `--force-skip-missing`）：doc/note/chunk 全文，供 `restore` 使用；
   - `.kb-butler.json` 与各 `collection.json` 副本。
4. **不备份整个 index.sqlite**（baroque 约 239MB）；note 行很小，md 才是正文真相。

> 这一层是 P0-1 的根：**导入集合必须等于删除集合**。Phase E 只删 `copied_ids`，不再按 `kind='note'` 全删。

#### Phase B：建全局笔记库

1. 若 `notes.sqlite` 已存在且 `--force` 未给：拒绝，提示先 `status`/`verify`。若存在但 `meta.split_state != 'ready'`，视为半成品，`--force` 删除重建。**若已 `split_state='ready'`：`--force` 是 no-op（跳过 Phase B），绝不删库重建**；确实要重做只能显式 `--rebuild-global`，并先 `export`，否则会清掉迁移后新写的笔记。
2. 用 `CollectionDB(<store>/notes.sqlite, store_id, "__notes__")` 建 schema；写 `meta.role='notes'`、`layout='global'`、`chunk_id_base=BASE`、`embed_model/dim`。
3. `--mode=import`：
   - 逐 collection、逐 md 文件：`frontmatter.parse()`，校验 `id/slug/collection/rev`；
   - 若该 md 对应旧 DB note_id：要求 md `id == note_id`；不等默认失败（`--force` 才以 md 为准并记录）；
   - 全局 slug 冲突：默认失败并列出；`--force` 才加 `-2` 后缀并写回 md；
   - 检查全局 slug 是否撞任意 collection 的 source slug（`doc_by_slug`）；撞了默认失败；
   - `collection_id`：先按 collection **id** 精确匹配，再按 **name** 唯一匹配；都不中默认失败（`--force` 才置 NULL 并报告）；`line` 只在有 collection 时保留；
   - `sources` 按 home collection 校验；无 home 但有 sources → 失败（P0 引用规则）；
   - 写 `<store>/notes/<slug>.md`（frontmatter 保留/补齐）；
   - `_index_note(store, ...)` 写 doc/chunk/note/FTS；chunk id 从 BASE 分配；
   - 旧 DB 的 `dedupe_key` 优先；冲突时把后来的置 NULL 并报告，不能两个都留（唯一索引会炸）。
   - 向量：若旧 `vec` 存在且 `notes_embedding.model/dim == 旧 collection.embedding.model/dim`，按“旧 chunk → 新 chunk”映射复制向量（不调 API）；模型不同或 `--no-embed` 则跳过，Phase B-5/`rebuild --vectors` 补。
4. `--mode=reset`：不导入 md；全局库为空；旧 `notes/` 在 Phase F 移入 trash。
5. 嵌入：
   - 已按同模型复制全部向量：不重嵌，只校验 `vec` 数 = chunk 数；
   - 有 provider key 且有缺失：`reindex index=notes mode=vectors` 只补缺失；只有显式 `--reembed` 才 `mode=full`；
   - 无 key：只建 FTS，`notes_index_status=stale`，提示稍后 `rebuild --vectors`。

#### Phase C：验证全局库

0. **`--mode=reset` 分支**：跳过第 1/6 条的集合相等；只校验全局 `doc(kind='note')==0`、`chunk==0`、FTS 空、每个 collection 的 source doc/chunk/vec 计数不变。reset 是显式丢弃，不能拿它满足“8 条不变式”。
1. 每个导入的 note：`doc.sha256 == sha256(parse(body))`、`note.rev` 一致、`note_id` 唯一。
2. 全局 `doc` 数 = 导入笔记数；`chunk` 数 = 各 note 的 `build_note_chunks` 总和（允许 head chunk 在 P1 增加）。
3. 全局 `note` 行数 = `doc(kind='note')` 数；`dedupe_key` 唯一。
4. FTS 冒烟：随机取 3 条笔记标题/正文词，`chunk_fts MATCH` 能命中。
5. 资料库侧未变：每个 collection 的 source doc/chunk/vec 数量与迁移前一致。
6. **集合相等**：`global_note_ids == md_ids`，且 `db_note_ids - md_ids` 为空；若有 `--force-skip-missing`，则要求 `global_note_ids == md_ids` 且 `db_only` 已写入 `db_only/` 备份，并在报告里列为 residue。
7. 每条全局 note 的 `rel_path` 文件存在，md id 与 `note_id` 一致（否则不得进入 Phase D）。

#### Phase D：升 format_version=2（门禁）

1. 原子写 `.kb-butler.json`：
   - `format_version: 2`
   - `notes_index: {path:"notes.sqlite", dir:"notes", layout:"global", created_at:"..."}`
   - `defaults.notes_embedding`（可选，缺省不写）
2. 写完后旧版 `Store.open` 会拒绝；这是有意的单向门。
3. 此时资料库里还有 note 行，但新代码只认全局库；`verify` 会把残留标为 `residue`，不阻断。
4. 写 v2 前必须仍持有 `migrate.lock`；写完后才允许释放锁或继续 Phase E。若 Phase C 有 `db_only` 且没加 `--force-skip-missing`，这里不允许进入。

#### Phase E：清理资料库

对每个 collection：

1. `BEGIN IMMEDIATE`；
2. **按模式删除**：
   - `--mode=import`：只删已成功导入的旧 id，按 manifest `imported` 里该 collection 的 `old_id` 列表分批 900 个 `DELETE FROM doc WHERE kind='note' AND doc_id IN (...)`（SQLite 999 参数上限）；`copied_ids` 只是这个映射的投影，必须带 collection，不能用一个全局整数集合；不能按 `kind='note'` 全删；
   - `--mode=reset`：显式丢弃，按 `kind='note'` 全删（这是唯一允许全删的模式），仍断言 source 计数不变；
   - FK 级联 chunk/vec/note/FTS/trgm，若 `vec` 没有 `ON DELETE CASCADE`，先按 `chunk_id` 显式删 `vec`；
3. `PRAGMA foreign_key_check`；
4. `COMMIT`；
5. `PRAGMA wal_checkpoint(TRUNCATE)`（busy 不阻塞，记录结果）；
6. 断言 `doc(kind='note')` 只剩 `db_only` residue（正常为 0）、`note` 同、source 计数不变。

然后：

7. **移目录前二次快照**（P0-A）：重新枚举 `notes/*.md` 与 `doc(kind='note')`，与 Phase A manifest 比较 **id 集合 + 每个 md/DB 行的 sha256**；集合或任一内容变化（旧 daemon 在窗口内编辑过已有笔记）就中止，不移动、不删残留，输出差异清单。不能只比集合，否则旧 daemon 改内容会被静默覆盖。
8. **只在 `db_only` 为空、且没有未导入 md、二次快照一致** 时把 `<collection>/notes/` 移到 `<store>/.kb-butler/trash/notes-globalize-<ts>/<collection>/`；有 residue 或未导入 md 时保留原目录，等 `restore`/人工处理；
9. 不删除 `<collection>/notes/` 空目录（可留，也可删；建议删，避免旧代码误用）。

#### Phase F：收尾

1. `verify` 三态：`green`（8 条全绿）/ `partial`（有 residue 或未导入 md，功能可用但不完整）/ `failed`（不变式失败）。只有 `green` 能写 `complete`；`partial` 写报告并保留迁移锁记录，等 `restore` 或人工处理；
2. 重建/补笔记向量（若 Phase B 没做）；
3. 写 `notes.sqlite.meta.built_at/last_indexed_at` 与 `split_state='ready'`（v3 漏了写入点，导致 `verify` 永远看不到 ready）；
4. 清迁移锁；
5. 输出报告：导入/跳过/冲突/失败数，`db_only/md_only` 清单，source 计数对比，下一步建议。
6. **`--mode=reset` 收尾**：把每个 `<collection>/notes/` 移到 trash（不受 E8 的「未导入 md」条件限制，reset 本来就丢弃），并删除旧空目录；报告列出丢弃的 md 数。

### 7.3 崩溃矩阵

| 崩溃点 | 状态 | 恢复 |
|---|---|---|
| A 备份中 | v1，原笔记完好；migrate.lock 可能残留 | 重跑前检查锁文件 pid 是否存活；备份目录可复用/覆盖 |
| B 建全局库中 | v1，原笔记完好；全局库可能半成品 | 删 `notes.sqlite` 重跑；md 未动 |
| C 验证失败 / 有 db_only | v1，原笔记完好 | 默认中止；先 `restore`/补齐 md，不能带 residue 升 v2；`--force-skip-missing` 时状态为 `partial`，不得当 green |
| D 写完 v2、E 未开始 | v2，旧版拒绝；资料库仍有 note 行；全局库已可用 | 新代码 `repair` 清理残留；`target=notes` 正常 |
| E 清理到一半 | v2，部分 collection 有残留 | `repair --from <backup>` 只删 imported 且 sha 匹配的行；断言 source 计数不变 |
| E 后、移目录前 | v2，旧 notes 目录还在 | `repair --from <backup>` 在确认无 residue 后移到 trash；全局 md 已存在 |
| F 收尾前 | v2，功能可用但状态未写 | `rebuild`/`verify` 补 |
| 迁移中 daemon 写笔记 | 被 `migrate.lock` 挡住 | HTTP 503 `notes_index_migrating`；不得删掉窗口内新写 |

原则：**先让全局库可用并验证，再升 v2，最后清资料库**。旧版在任何时刻都不会打开一个「笔记已删但全局库还没好」的 store。

### 7.4 自动迁移

- **在 `butlerd.py` 启动、HTTP 就绪之前**（不是 `Store.open` 里，避免只读打开也触发迁移），若 `KB_NOTES_MIGRATE` 未设为 `0`，自动执行 `migrate --mode=import --apply`（带备份、持 `migrate.lock`）。
- daemon 的**所有写入口**（笔记创建/更新/删除、笔记 reindex、upload、全量 reindex、collection 创建/删除）在进入 collection 锁之前先非阻塞试 `migrate.lock`，并**持有到该次写事务结束**；拿不到返回 503 `notes_index_migrating`。只拦笔记写不够：upload/reindex 会改变 source 计数，让 C5/E6 误报。**异步任务**（upload/reindex）必须在整个 job 生命周期持锁，或迁移前等待 job 队列为空；不能只持到“任务入队”就释放，否则 job 会在迁移窗口写 source。CLI 迁移持同一把锁，迁移期间 daemon 不能写，反之 CLI 会退出。
- **升级协议（写死）**：旧版 daemon 存活时不迁移；用户必须「完全退出知识管家 → 替换代码 → 启动」。启动时 `butlerd.py` 在 HTTP 就绪前自动迁移；CLI 只在 daemon 停止后手动执行。`migrate.lock` 只对新代码有效，不能假装能挡住旧 daemon；Phase E 前必须做第二次快照（md 集合 + 各 collection `doc(kind='note')` 集合），与 Phase A manifest 不一致就中止，不移动目录、不删 residue。
- 失败则保持 v1，daemon 以 **source-only 降级模式**启动：资料检索/上传可用；笔记 API 统一返回 `notes_index_migrating`；UI 显示「笔记迁移未完成」和重试按钮。不保留第二套“从 collection 读笔记”的 legacy 路径，避免双重实现。
- 成功则按 v2 启动。
- 自动迁移只做一次；`notes.sqlite` 存在且 v2 后不再扫描。

> 如果用户希望「升级后先看报告再迁移」，把 `KB_NOTES_MIGRATE=0` 写进设置即可；默认自动是为了不出现「升级后笔记消失」的惊吓。

### 7.5 降级

旧版看不到全局笔记，因此 `downgrade` 必须显式选择：

```text
notes_globalize.py downgrade --drop-notes
notes_globalize.py downgrade --export --out <dir>
```

- `--drop-notes`：`export` 到备份目录 → 删/改名 `notes.sqlite` → 从 `.kb-butler.json` 移除 `notes_index` → `format_version=1`。旧版打开只剩资料；全局 md 保留在 `notes/` 但旧版忽略。
- `--export`：先把全局笔记按 `collection_id` 写回 `<collection>/notes/`，并在每个资料库重建 note 行（只建 FTS，不建向量；旧版可读，向量需旧版 reindex）。这是 P1 的“无损降级”，P0 只保证 `--drop-notes`。
- **`--export` 的向量提示**：旧版打开后 `note` 行存在但 `vec` 为空，`target=notes` 关键词可用、向量不可用；脚本必须打印「请对每个 collection 跑一次 reindex 才能恢复笔记向量」。
- 两个模式都要求先备份；没有 `--drop-notes` 或 `--export` 时拒绝执行。
- 迁移失败可用 `restore --from <backup>` 把 `db_only`/导出 JSONL 恢复为 md 并重建全局行；恢复前不要删备份。

---

## 8. 笔记字段与未来扩展

### 8.1 P0：六个 frontmatter 字段

`frontmatter.NOTE_ORDER` 增加（建议放在 `type` 之后、`tags` 之前）：

```text
tldr, status, valid_from, valid_to, superseded_by, confidence
```

规则：

- `status` 默认 `active`；`superseded` 必须有 `superseded_by`，不能自指/成环（DFS 深度 8）。
- `valid_from`/`valid_to`：`YYYY-MM-DD`；`valid_to` 不含当日；`valid_from <= valid_to`。
- `confidence`：0..1；DB 存 REAL，渲染保留 2 位。
- 旧笔记不回填、不批量重写；读取时缺省即可。
- `doc.status` 是索引健康，`note.status` 是生命周期；读盘失败用 `read_error`。
- 创建/更新 API 必须显式接这些字段，否则 `create_note` 的白名单会静默丢弃。

### 8.2 P1：head chunk 与检索增强

- 每条笔记增加一个 `role='head'` 的 chunk：`text = title + "\n" + (tldr or "")`，`page=NULL`，`heading=""`。
- `embed_text = title + "｜" + (tldr or "") + "\n\n" + heading + "\n\n" + chunk_text`；`chunk.text` 仍存原文供 FTS/snippet。
- `embed_cache` 键用 `(model, sha256(embed_text))`；只改 `status` 不重嵌；改 `tldr`/正文才重嵌。
- `chunk` 增加 `role TEXT DEFAULT 'body'`、`embed_text TEXT`；迁移时 `ALTER TABLE`，不要重建表。
- 笔记默认过滤 `status IN (active,open,conjecture)`；时间衰减默认关闭，避免把旧笔记压死。

### 8.3 P2：claim / edge / slot

全部建在全局 `notes.sqlite`，不建在 collection：

| 表 | 关键列 |
|---|---|
| `claim` | `claim_id PK`、`note_id`、`local_id`、`status`、`subject`、`predicate`、`object`、`polarity`、`confidence`、`valid_from`、`valid_to`、`superseded_by`、`asserted_on`、`present`、`body_sha` |
| `claim_fts` | FTS5(unicode61)，跟 claim 触发器同步 |
| `claim_vec` | `(claim_id, model, dim, v)`，只嵌 `active/conjecture` |
| `claim_evidence` | `(claim_id, source_slug, page, relation, quote)`，关系 `supports/refutes/mentions/context` |
| `edge` | `(from_claim, to_claim, relation, status, declared_by)`；关系 `contradicts/supersedes/refines/generalizes/depends_on/same_as/answers/derives_from` |
| `edge_decl` | 声明来源/时间，防镜像重复 |
| `slot` | `subject_key.predicate_key`，`functional`，`updated_at` |

约束：

- claim 写在 md 的 `kb-claim` 受控代码块，DB 只是投影；删除 claim 用 `present=0` 墓碑。
- `claim_id = <note_id>:<local_id>`；agent 写入默认 `status='proposed'`，不自动激活/不自动 supersede。
- 证据关系只允许 4 种；命题关系只允许 8 种；端点类型在应用层校验。
- `slot` 用于矛盾对/覆盖盲区/写入去重；`contradicts` 不传递；`supersedes/refines` 查询限深 3。

### 8.4 P3：review

- `review` 表挂 `claim_id`，不挂 note；调度用简单间隔规则（P3 不引入 FSRS）。
- review 结果默认不写回 `line.review_queue`；先只读展示，避免污染学习线。
- `retrieval_log` 记录“查过但没引用”的 claim，用于后续校准。

---

## 9. 状态、统计与配额

### 9.1 `notes_index_status`

| 值 | 条件 |
|---|---|
| `missing` | `notes.sqlite` 不存在（只查文件，不构造 DB） |
| `stale` | `meta.stale=1`，或 `embed_model/dim` 与 `notes_embedding` 不符，或 **`vec` 数 < `chunk` 数且 `chunk>0`**（覆盖 `--no-embed` 空向量库），或最近 embedding 失败 |
| `ok` | 文件存在且上述都不成立 |

`0` 条笔记不单独设 `empty` 状态；用 `count=0` 表示。这样 UI 的状态颜色不会因为“空库”误报。

### 9.2 summary

`Collection.summary()`：

- `docs/chunks/vectors/needs_embedding/index_status` 只来自资料库；
- `notes` = 全局 `notes.sqlite` 中 `note.collection_id=self.id` 的计数；
- `indexes.sources` 是资料库详情；`indexes.notes` 是全局详情（同一份，所有 collection 共享）。

`Store.summary()` 当前不存在，M3 新增；增加 `notes_index` 全局块，`GET /stats` 用它。

MCP `kb_stats` 目前由各 collection summary 拼装；M3 在顶层加 `notes_index`，但**不要**改 `db.vector_stats()` 的返回字段（`tests/jobs_quota.py:386-441` 有精确集合断言）。

> 旧 UI 仍能读 `summary.notes`，但语义从「本库混表里的笔记」变成「归属本库的全局笔记」，数量通常不变。

### 9.3 配额

`server/kb/quota.py`：

- 新增全局 `notes` 类别：`<store>/notes/` 目录 + `<store>/notes.sqlite`（含 -wal/-shm）。
- `_PROTECTED_NAMES` 增加 `notes.sqlite*`（相对 store 根，不是 collection）。
- `_index_files(collection)` 仍只算 collection 的 `index.sqlite*`；另加 `_notes_index_files(store)`。
- prune：资料库只清 `index.sqlite` 的 `embed_cache`；笔记库单独清 `notes.sqlite` 的 `embed_cache`，不要互相清。
- `CATEGORIES` 的 `index` 仍是 per-collection；`notes` 改为 store 级。
- trash 统计包含迁移移入的旧 notes 目录。

### 9.4 删除 collection

- 实际函数是 `service.remove_collection`（不是 `delete_collection`，`service.py:1263-1304`）：只删 collection 目录；全局笔记不动。
- **删除前**先取 `migrate.lock`，再取该 collection 的 `col.lock`（锁序 `migrate.lock → store.lock → col.lock`，避免 upload 在飞时把文件写进 trash 的 collection），在一个 `notes.sqlite` 事务里把 `note.collection_id = <id>` 置 NULL 并提交，然后把 collection 目录**改名**到 `.kb-butler/trash/`（不要直接 rmtree）；最后释放锁并异步/手动清 trash。不能先删目录再改，否则中途失败会留下悬空 id。
- 旧 `<collection>/notes/` 若还存在（未迁移），rmtree 会删掉它；M1 迁移后该目录应已移入 trash。`remove_collection` 要显式拒绝删除仍有旧 `notes/` 的 collection，提示先跑迁移，避免误删。
- `note.collection_id` 不再保留悬空 id；`list_notes?collection=<已删>` 查不到，全局列表仍显示为“未归属”。
- P1 提供 `PATCH /notes/{id}` 改 `collection_id`，P0 只读展示。

---

## 10. 测试矩阵

### 10.1 单元/集成

| # | 测试 | 断言 |
|---|---|---|
| T1 | `target=sources` 隔离 | 返回结果 `kind` 全为 `source`，即使笔记向量更近 |
| T2 | `target=notes` 隔离 | 返回结果全为 note；资料库为空/不存在也能返回全局笔记 |
| T3 | `target=all` 配额与 gate | k=6 时笔记 ≤1；k=8 ≤2；k=12 ≤3；`mix=0` 无笔记；`mix=1` 全笔记；有 rerank 时强相关 source + 无关笔记必须被 gate 挡掉（不能恒真）；无 rerank 时按配额+交错，笔记不得连续占满 top |
| T4 | 跨 collection | baroque/latin 笔记在同一 `notes.sqlite`；`/collections/baroque/notes` 只返回 home=baroque |
| T5 | 无 home 笔记 | 全局创建 `collection=null`；列表/检索可见；带 `sources` 时创建失败 |
| T6 | chunk id | 笔记 chunk ≥ BASE，资料 chunk < BASE；`get_chunk` 按 id 路由 |
| T7 | 状态 | `Collection.index_status` 不受笔记影响；`notes_index_status` 单独变化 |
| T8 | summary | `notes` 按 home 过滤；`chunks/vectors` 只算资料 |
| T9 | quota | 全局 notes 目录/DB 计入；prune 不互清 |
| T10 | 删除 collection | 笔记保留；`collection_id` 置 NULL，显示“未归属”；重建同 id 不会自动恢复归属 |
| T11 | 迁移 import | 7 条笔记/47 chunk 全量进全局库；source 计数 44/19668/19668 不变；source note 行=0 |
| T12 | 迁移 reset | 全局库 0 笔记；旧 md 在 trash；每个 collection 的 `doc(kind='note')=0`；source 计数不变 |
| T13 | 迁移幂等 | 连续跑两次 `migrate --apply` 不重复、不丢 |
| T14a | 纯崩溃恢复 | 在 Phase B/C/D/E 各注入一次失败（无 db_only），`repair --from <backup>` 后 8 条不变式全绿；迁移窗口新代码写返回 503 且不丢 |
| T14b | db_only 数据不齐 | 删掉一条 md 后迁移必须失败并列出 `db_only`；`repair` 不带 `--from` 退出码 2；带 `--from` 也不能删 db_only；`restore` 后 8 条全绿 |
| T15 | 备份完整性 | manifest 的 note 数/rev/dedupe 与备份一致；可从 md 重建 |
| T16 | 降级 | `--drop-notes` 后旧版可打开，资料可查；笔记不可见但 md 仍在 |
| T17 | MCP schema | `kb_note_create` 省略 collection 可用；`kb_search target=notes` 无 collection 可用 |
| T18 | 工具计数 | `len(TOOLS)==len(TOOL_HANDLERS)`；selftest 下标不破 |
| T19 | UI e2e | 笔记页全局 7 条；筛选 baroque=7/latin=0；资料页不再显示笔记计数 |
| T20 | golden | 5 条笔记查询的 top1 不退化；source 查询不混 note |
| T21 | 删除笔记 | 创建→`DELETE /notes/{id}`→全局 doc/note/chunk/vec 全无；md 在 trash；`rebuild` 不复活 |
| T22 | 向量参数化 | source/notes 两库不同 dim/model；`target=sources` 只读 index.sqlite，`target=notes` 只读 notes.sqlite；`vector_math` 缓存不串 |
| T23 | 跨进程锁/旧 daemon | 新 daemon 持锁时 CLI 迁移退出；CLI 持锁时 daemon 的笔记写、upload、reindex、collection 增删均 503；锁文件 pid 死掉可恢复；**旧版 daemon 存活时 v1 store 迁移默认拒绝**，不移动 `<collection>/notes/`；Phase E 前二次快照发现旧版新写/改内容即中止 |
| T24 | 统计/配置/新 store | `/stats` 有顶层 `notes_index`；`PATCH /admin/defaults` 能写 `notes_embedding`；`kb_stats` 不改 `vector_stats` 字段；新 store 直接 v2，`tests/e2e.py:204` 的 v1 断言同步更新 |
| T25 | 保留名 | 创建名为 `notes`/`notes.sqlite` 的 collection 被拒；旧 collection 已有 `notes/` 时 `remove_collection` 拒绝 |
| T26 | 全局入口 | `/notes/search` 不被当 `note_id`；`target=notes` 无 collection 时不走默认 collection、不返回 `no_match` |
| T27 | repair 不吃唯一副本 | 构造 db_only 笔记：`repair --from <backup>` 只删有 imported 映射且 sha 匹配的行；无映射的 note 行/目录保留；`verify` 返回 `partial` 而非 `green` |
| T28 | restore 后 repair | `restore` 追加 `restored` 映射；再 `repair --from` 能清掉对应旧行并让 `verify` 转 `green`；恢复文件按 char 区间去重、含 frontmatter |
| T29 | 快照比内容 | 迁移窗口内修改一条已有 md（集合不变、sha 变），Phase E7 必须中止；只比集合的旧实现会漏，测试作为红线 |

### 10.2 迁移验收（live）

在 `~/KnowledgeButler` 的副本上先跑，再对 live 跑：

```text
迁移前：
  baroque: 44 sources / 19,668 chunks / 19,668 vec / 7 notes / 47 note chunks
            （历史 totals：19,715 chunks / 19,715 vec，含 47 个笔记 chunk）
  latin:   0 sources / 0 chunks / 0 vec / 0 notes

迁移后：
  notes.sqlite: 7 notes / 47 chunks / 47 vec（若 provider 可用）
  baroque/index.sqlite: 44 sources / 19,668 chunks / 19,668 vec / 0 notes
  latin/index.sqlite:   0 / 0 / 0 / 0
  /notes: 7 条（home=baroque）
  /collections/baroque/notes: 7 条
  /collections/latin/notes: 0 条
  kb_search target=notes: 7 条都可达
  kb_search target=sources: 0 条 note
  kb_search target=all k=6: 笔记 ≤1
```

### 10.3 性能

- 笔记库 < 1MB；`target=notes` 不读 19,668 个资料向量。
- `target=all` 只多一次 notes DB 查询 + `NOTE_POOL` 最多 40 个候选（v3 误写 8）；rerank 一次，输入 ≤56 条。按实测 24 条 rerank 的 p95 外推并在 M2 写预算；如果耗时超标，把 all-lane 的 `NOTE_POOL` 降到 16，而不是改 `q_note`。
- 迁移 import 7 条笔记 < 5s（不含 embedding）；embedding 7 条 < 3s。
- 迁移 Phase E 对每个 collection 的 `DELETE` 走 `doc_kind` 索引；baroque 只有 7 行 note，秒级。
- 备份不复制 239MB 的 source 向量。

---

## 11. 里程碑与写入范围

### M0 方案/原型（0.5 人日）

- 在 store 副本上手工建 `notes.sqlite`，验证 `CollectionDB` 复用、`chunk_id_base`、FTS 触发器。
- 产出：一份迁移 dry-run 报告；不改主线代码。

### M1 存储与笔记核心（3 人日）

- `server/kb/store.py`：`NotesIndex`、`notes_index_path/notes_index_exists`、`notes_embedding/notes_rerank`、`migrate.lock` 的 acquire/try/release、`create` 新 store 直接 v2、`open` 同时接受 v1/v2、移除 `Collection.notes_dir`。注意 `create_collection` 当前把 `collection.json.format_version` 写成 `FORMAT_VERSION`（`store.py:531`）；v1 store 上新建 collection 时写 1，不要写 2，避免出现「store v1 / collection v2」的假象（collection 版本无读者，但测试会看）。
- `server/kb/db.py`：`note` 六列、`insert_chunks` 的 id 分配、`list_docs`/`counts` 的 kind 过滤、`note` 查询。
- `server/kb/notes.py`：`_index_note(index: NotesIndex, ...)`、`create_note/get_note/update_note/list_notes/_slug_exists/delete_note` 全局化、路径 `store.root/notes`；`delete_note` 先移 md 到 trash 再删全局行。**M1 末尾必须保留 `_index_note(collection)` 兼容 shim 或同步改 `service` 的 notes 调用点**，不能让 M1 结束时 main 不可运行（P1-12）。
- `server/kb/frontmatter.py`：`NOTE_ORDER` 六字段；解析/校验。
- `server/kb/chunking.py`：P0 不变；预留 head chunk。
- `server/kb/quota.py`：全局 notes 类别。

### M2 检索（2 人日）

- `server/kb/search.py`：`search_notes`、`search` 的 target 路由、`Lane`、配额、raw 分 gate、联合 min-max、`_envelope`；`target=notes` 绕过 collection resolve。
- `server/kb/vector_math.py`：`top_hits(db,index_path,...)`、`_load_matrix(db,dim)`、mask/allowed_ids、缓存 key `(store_root,index_path,dim,role)`。
- `server/kb/ingest.py`：`embed_chunks` 接受 target（db/embedding/role）、notes 回填。

### M3 API（2 人日）

- `server/kb/service.py`：全局 notes 列表/创建/读取/更新/删除、`_find_note` 全局、search 路由、reindex index=notes、summary/get_chunk；`delete_doc` 按 kind 分流。
- `server/kb/httpd.py`：`/notes`、`/notes/search`（先于 `/notes/{id}`）、`DELETE /notes/{id}`、summary/stats、reindex 参数、defaults 写入。
- `server/mcp_server.py`：collection 可选；`kb_search target=notes` 全局；不加新工具。

### M4 迁移（4 人日）

- `scripts/notes_globalize.py`：status/migrate/verify/rebuild/export/restore/downgrade/repair。
- 备份、`db_note_ids/md_ids` 差集、`imported` 映射、`copied_ids` 分批删除、`migrate.lock`、旧 daemon 探测、Phase E 二次快照、崩溃恢复、自动迁移开关、`repair --from`/`restore`。
- 在 store 副本上演练 import/reset/降级/删 md/并发写。

### M5 客户端（1.5 人日）

- `client/src/30-data.js`：笔记页全局、资料页去笔记、搜索 Tabs/Tag。
- `client/src/40-shell.js`：概览/设置双索引卡。
- `index.js`：summary 白名单。

### M6 测试/文档/验收（1.5 人日）

- 新增 `tests/notes_global.py`、`tests/notes_migration.py`、`tests/search_isolation.py`；更新 `tests/jobs_quota.py`、`tests/mcp_selftest.py`、`tests/e2e.py`。
- 更新 `docs/API.md`、`docs/ARCHITECTURE.md`、`docs/DETAIL.md`、`README.md`、`BUILDLOG.md`。
- live 迁移演练、回滚演练、最终验收。

合计 **约 14.5 人日**（M0 0.5 + M1 3 + M2 2 + M3 2 + M4 4 + M5 1.5 + M6 1.5），日历 7–8 天。P1（head chunk/跨库引用/无损降级）3–4 人日；P2（claim/edge/slot）5–7 人日；P3（review）3–5 人日。

---

## 12. 风险与缓解

| # | 风险 | 影响 | 缓解 |
|---|---|---|---|
| R1 | 迁移中静默丢笔记 | 高 | Phase A 断言 `db_note_ids ⊆ md_ids`；默认不等即中止；Phase C 集合相等；Phase E 只删 `copied_ids`（900/批）；`restore` 兜底 |
| R2 | 旧版打开 v2 | 中 | `format_version=2` 门禁；旧版明确报错；文档给 downgrade |
| R3 | 降级丢笔记 | 高 | 默认拒绝；必须 `--drop-notes` 或 `--export`；先 export 备份 |
| R4 | 资料库残留 note 行 | 中 | `repair --from <backup>` 只删有 imported 映射且 sha 匹配的行；无映射的 residue 保留并报 `partial`；source 检索按 `kind` 过滤，残留不影响结果 |
| R5 | 全局 slug/id/dedupe 冲突 | 中 | 迁移前 preflight；冲突默认失败；`--force` 才改名并写回 md |
| R6 | 笔记噪声回流 | 高 | 物理分库 + target 路由 + 25% 配额 + **rerank raw 分 gate**；无 rerank 用 lane rank 交错，不做恒真的分数比较；T1/T3 作为 CI 红线 |
| R7 | 笔记 embedding 模型不同 | 中 | Store 级 `notes_embedding`；query 分别 embed；`target=all` 最终排序用联合 min-max；gate 只用同一 rerank 模型的 raw 分 |
| R8 | 删除 collection 导致笔记孤儿 | 中 | 删除前把 `collection_id` 置 NULL；笔记保留并显示“未归属”；P1 支持改归属 |
| R9 | `Collection.notes_dir` 旧引用 | 中 | 全仓替换；移除属性或改成抛错别名；测试覆盖 |
| R10 | 配额漏算/重复 | 中 | `_notes_index_files` 单独统计；`_PROTECTED_NAMES` 加 notes.sqlite；测试 T9 |
| R11 | 迁移备份太大 | 低 | 不备份 source 向量；只备份 note 行 + md |
| R12 | 自动迁移失败导致启动失败 | 中 | Phase D 前失败：回退 v1 source-only；Phase D 后失败：保持 v2，用 `repair`/`restore` 修，不能直接回 v1；`KB_NOTES_MIGRATE=0` 可跳过；`migrate.lock` 挡住并发写；日志/UI 提示 |
| R13 | `get_chunk` 遍历所有 collection 变慢 | 低 | id≥BASE 直接笔记库；source 仍按 collection；无 collection 才遍历 |
| R14 | 旧客户端把 `summary.notes` 当混表数 | 低 | 语义变化写文档；数量通常不变；UI 同步改 |
| R15 | 跨库引用半套解析 | 中 | P0 只允许 home collection；无 home 不允许 sources；P1 再开显式前缀 |
| R16 | 删除笔记走错路径 | 中 | `DELETE /notes/{id}` 独立路由；`service.delete_doc` 按 kind 分流；md 先移 trash 再删 DB |
| R17 | 向量层仍读错库 | 高 | `top_hits(db,index_path,...)`/`Lane` 参数化；T22 用不同 dim 两库做红线 |
| R18 | 迁移锁失效/死锁 | 中 | `migrate.lock` 写 pid/时间；daemon 非阻塞试锁返回 503；锁文件 pid 不存活时提示清理 |
| R19 | 旧版 daemon 在升级窗口写笔记 | 高 | v1 store + 旧 daemon 存活默认拒绝迁移；升级协议「停 daemon→换码→启动」；Phase E 前二次快照，集合变化即中止；T23 覆盖 |
| R20 | `repair` 删掉 db_only 唯一副本 | 高 | `repair` 必须 `--from <backup>`；只删 imported+sha 匹配行；residue 保留；verify 三态；T14b/T27 |
| R21 | 迁移窗口 upload/reindex 改 source 计数 | 中 | 所有写入口（笔记/upload/reindex/collection 增删）先试 `migrate.lock`，失败 503；锁序 `migrate.lock → store.lock → col.lock` |

---

## 13. 待拍板

以下 6 项需要用户确认；括号内是推荐值。

1. **笔记范围**：一个 Store 内全局（推荐），还是跨多个 Store 也合并？
   - 推荐 Store 内：Store 是备份/同步/配额边界；跨 Store 需要新的全局服务层。
2. **现有 7 条测试笔记**：import 保留（推荐）还是 reset 清空？
   - 推荐 import；`--mode=reset` 随时可清。
3. **笔记是否必须有归属资料库**：可空（推荐），还是必须选一个？
   - 推荐可空；有 `sources` 时 P0 要求有 home；无 home 的笔记不能引用资料。
4. **`target=all` 的笔记范围**：全局（推荐，按 25% 配额）还是只当前资料库？
   - 推荐全局；需要限定用 `notes_collection=<id>` / `/collections/{id}/notes`。
5. **升级时是否自动迁移**：自动 + 备份（推荐），还是只提示、手动跑脚本？
   - 推荐自动；`KB_NOTES_MIGRATE=0` 可关闭。
6. **降级策略**：默认 `--drop-notes`（推荐，当前测试数据），还是必须先 `--export`？
   - 推荐默认要求显式 flag；`--export` 作为无损路径（P1 完整实现）。

拍板后按 M0→M6 实施；在 M0 dry-run 报告出来之前不改主线代码。

---

## 14. 附：与旧方案的关键差异

| 维度 | 旧方案（每 collection 双库） | 新方案（全局笔记库） |
|---|---|---|
| 笔记物理位置 | `<col>/notes.sqlite` + `<col>/notes/` | `<store>/notes.sqlite` + `<store>/notes/` |
| 笔记数量 | 每个 collection 一套 | 全 store 一套 |
| 迁移 | 复制 note 行/向量 + 状态机 + WAL checkpoint | 从 md 重建全局行；同模型时按 chunk 映射复制向量，否则重嵌；`copied_ids` 分批清 source note 行 |
| chunk id | 每库 BASE 偏移 | 笔记库统一 BASE；资料永久 < BASE |
| 检索 | 按 target 选 collection 的库 | target 选全局 notes / collection sources；all 才合并 |
| claim/edge | 每库一套 | 全局一套，天然跨库 |
| 降级 | 删 notes.sqlite 即回 source-only | 同样，但笔记是全局的，需显式 drop/export |
| 复杂度 | 每 collection 状态机、锁、差量补拷 | 一个全局库 + 一次清理；显著更简单 |
