# 笔记索引 / 资料索引拆分：接口面调研（surface map）

> 只读调研，不含实现。基线：`main` @ 9bb45ac「OCR，pdf jump」，工作区干净。
> 所有行号以该 commit 为准。结论是**建议**，不是已验证的实现。
>
> 现状一句话：一个 collection 只有**一个** `index.sqlite`，资料与笔记都写进同一张 `doc` 表（`kind=source|note`），共用 `chunk / chunk_fts / chunk_trgm / vec / embed_cache`；`index_status`、向量覆盖率、重建入口都只有一个，于是「只重建笔记」「只看笔记向量」「笔记检索单独降级」三件事现在都做不到。

## 0. 事实基线：耦合点在哪

| 耦合点 | 位置 | 说明 |
| --- | --- | --- |
| 单库路径 | `server/kb/store.py:97` | `index_path` 固定为 `<collection>/index.sqlite`；`Collection.db` 懒加载 `CollectionDB(index_path, store_id, collection_id)`（`store.py:145-152`） |
| 双 kind 同表 | `server/kb/db.py:152` 起建表；`server/kb/db.py:411-423` `list_docs(kind=None)` | `doc.kind` 区分 source/note；`chunk.doc_id` 外键指向 `doc` |
| 计数 | `server/kb/db.py:476` `counts()` | 一次 SQL 同时数 `kind='source'` 与 `kind='note'`；`summary()` 用它（`store.py:233`） |
| 索引状态 | `server/kb/store.py:162-182` | `index_status()` 只有一个：无文件/无 `meta.built_at` → `missing`；`meta.stale=1` → `stale`；`meta.embed_model/dim` 与当前 embedding 不符 → `stale` |
| 向量覆盖率 | `server/kb/store.py:265-303` + `server/kb/db.py:491` | 一个 `vector_stats()` 数全库 chunk/vec，不分 kind |
| 重建 | `server/kb/service.py:1592-1687` | `mode` 仅 `full\|vectors`（`service.py:1609`）；`full` 走 `ingest.reindex_collection(..., include_notes=True)`（`server/kb/ingest.py:790`），资料与笔记一起重建 |
| 笔记写入 | `server/kb/notes.py:99-194` | 一个事务里写 `doc` + `chunk` + `note` + `dedupe_key`（`notes.py:122-186`），然后 `mark_fresh()`（`notes.py:187`）、再 `embed_chunks`（`notes.py:188-194`） |
| 检索过滤 | `server/kb/search.py:424`、`439`、`230` | `target in (all,sources,notes)` 只是把 `kind` 拼进 WHERE；索引状态统一用 `collection.index_status()`（`search.py:451`） |
| 笔记列表 | `server/kb/notes.py:403` | `q` 是 `chunk.text LIKE`，走 SQL 不走 `/search` |

由此得到拆分的**最小语义变更集**：`index_status`、`vectors/chunks/needs_embedding`、重建入口、搜索路由、笔记写入事务，这五处都要从「一」变成「二选一」。

## 1. HTTP 端点与响应字段

### 1.1 受影响的端点

路由表在 `server/kb/httpd.py:485-501`（静态）与 `483`（`_route`），collection 子路由在 `httpd.py:549-638`。

| 端点 | 实现位置 | 现在返回/读什么 | 拆分后的变化 |
| --- | --- | --- | --- |
| `GET /stores/{id}/collections` | `httpd.py:509` → `service.py:762` → `store.py:228` | 每库平铺 `docs/notes/lines/index_status/last_indexed_at/embedding/rerank/chunks/vectors{count,dim,status}/needs_embedding` | 新增 `indexes{sources,notes}` 子对象；平铺字段保留（见 1.2） |
| `GET /collections/{id}/docs` | `httpd.py:557` → `service.py:941` | 逐 doc 的 `chunks/vectors/vector_status/needs_vectors`（`service.py:997-1046`），顶部 `vectors{missing_docs,missing_chunks,mismatch_docs,needs_backfill,needs_rebuild}`（`service.py:1048-1064`） | **语义收窄**：只覆盖 `kind=source`。现状把笔记的 chunk 也算进「N 份资料需补算」，客户端注释已承认这点（`client/src/30-data.js:1818-1819`） |
| `GET /collections/{id}/notes` | `httpd.py:561` → `service.py:1336` → `notes.py:403` | `{notes:[...],total}`；`q` 走 `chunk.text LIKE` | 列表形状不变；`q` 改查笔记库（同库内 SQL，不跨库） |
| `POST /collections/{id}/notes` | `httpd.py:569` → `service.py:1362` → `notes.py:193` | 写 md 文件 → 同事务写 doc/chunk/note（`notes.py:122-186`） | 事务边界变成「先 md，后笔记库」；跨库无法原子，需显式失败态（见 1.5） |
| `GET/PATCH /notes/{id}` | `httpd.py:720`、`726` → `service.py:1357`、`1401` → `notes.py:310`、`338` | `rev/dedupe_key/sources` 在同一库 | 形状不变；`rev` 冲突仍 409 |
| `GET /collections/{id}/search` | `httpd.py:597` → `service.py:1464` → `search.py:424` | `target` 过滤 kind；`degraded` 取 `stale_index/no_match/no-embedding`（`search.py:451-518`） | 按 `target` 路由到对应库；`degraded` 增 `notes_index_missing` / `sources_index_missing`；`target=all` 两库各检索一次再融合 |
| `POST /admin/reindex` | `httpd.py:772-773` → `service.py:1592` | 只认 `mode=full\|vectors`（`service.py:1609`）；`docs` 过滤只对 `full` 生效（`service.py:1622`）；job meta 见 `service.py:1679-1686` | 新增 `index: all\|sources\|notes`（默认 `all` 保持旧行为）；`mode=vectors` 也要能带 `docs`，否则无法只补笔记向量 |
| `GET /jobs`、`GET /jobs/{id}` | `httpd.py:760`；restore 在 `client/src/40-shell.js:346` | job meta 有 `mode/collection/docs` | meta 增 `index`；客户端标签据此区分「重建资料索引 / 重建笔记索引」 |
| `GET /health` | `service.py:431` | `degraded` + stores 树（无计数） | `degraded` 可加 `notes_index_missing`，不改结构 |
| `GET /storage` | `httpd.py:685` → `service.py:1843` | 索引文件大小 | 分别列 `index.sqlite`、`notes.sqlite` |
| `POST /admin/reload` | `httpd.py:763` → `service.py:709` | 重新读 meta | 必须同时 reset 两个 `CollectionDB`（`db.reset()` 在 `db.py:120`） |
| `DELETE /docs/{id}` | `httpd.py:704` → `service.py:1115`（会 `rebuild_catalogue`） | 删 doc 行 | 若 id 是笔记，需删对应库的行 + md；这是拆分后新增的分支判断 |
| `POST /collections/{id}/catalogue` | `httpd.py:614` → `service.py:1930` | 只数 `kind=source`（`server/kb/catalogue.py:322`） | **不受影响**；anchors 同理（`service.py:1951`） |

`45-reader.js` 与索引无关（只走 `/pdf`、`/pdfinfo`、`/page.png`，`client/src/45-reader.js:209/213/225`），拆分不需要动阅读器。

### 1.2 字段级兼容策略（推荐：先加不缩）

```
"index_status": "ok",        // 保持聚合语义（两库最差），老客户端零改动
"docs": 12, "notes": 30,     // 不变
"chunks": 812,               // 第一版保持「两库合计」，下一版才收窄
"vectors": {...},            // 同上
"needs_embedding": false,    // 同上
"indexes": {
  "sources": {"status":"ok","built_at":"...","last_indexed_at":"...","stale_reason":null,
              "chunks":812,"vectors":{"count":812,"dim":1024,"status":"ok"},
              "needs_embedding":false,"path":"index.sqlite"},
  "notes":   {"status":"missing","built_at":null,"last_indexed_at":null,"stale_reason":null,
              "chunks":0,"vectors":{"count":0,"dim":null,"status":"missing"},
              "needs_embedding":false,"path":"notes.sqlite"}
}
```

规则：

1. **平铺字段不删不改名**。老客户端（daemon 面板、已装插件、MCP 的 `kb_stats`）读到的 JSON 完全兼容。
2. `index_status` 聚合规则：`ok` 只有当两库都 `ok`；任一 `stale` → `stale`；`sources=missing` → `missing`；**`notes=missing` 但 `sources` 可用时降级成 `stale`**，避免老 UI 把「笔记索引还没建」显示成「整个库没建索引」并劝用户全量重建。
3. 下一版（N+1）再把 `chunks/vectors/needs_embedding` 收窄为 sources-only，并同步客户端横幅（`client/src/30-data.js:2384-2410`）。这一版必须在 `docs/API.md` 写「语义收窄」条目，否则外部脚本会把数字变小当 bug。
4. `degraded` 值是字符串，新增取值本身兼容；但 `docs/API.md` 3.6 列过枚举（`docs/API.md:265`），必须同步。

### 1.3 建议新增端点（尽量少）

| 端点 | 用途 | 备注 |
| --- | --- | --- |
| `POST /collections/{id}/index/migrate` | body `{index:"notes", mode:"dry_run"\|"apply"}`；返回报告或 `{job_id}` | 灰度期手动/自动迁移入口（见 §6） |
| `POST /collections/{id}/index/claim` | body `{index, ttl_s, action:"claim"\|"release"\|"status"}` | 迁移/重建占用锁；两人同时操作时第二个拿 409 `index_busy` |
| `GET /collections/{id}/indexes` | 可选 | 若 summary 已带 `indexes`，这个端点可以不做 |

**不建议**新开 `GET /collections/{id}/notes/search`：`/search` 的 `target=notes` 已经具备 line 过滤与向量通道（`search.py:439-518`），新增端点会让 MCP、host、客户端三处各多一条路径。笔记页现有的 `q`（SQL LIKE，`notes.py:403`）可以继续用，等需要语义检索再切 `/search?target=notes`。

### 1.4 错误与降级

- 新增错误码：`index_busy`（claim 冲突，409）、`notes_index_missing`（笔记库未建且没走 legacy，409/503）、`index_migrate_failed`（附 `detail.{stage,recoverable}`）。
- `degraded` 取值扩展：`notes_index_missing`、`sources_index_missing`（`search.py:598` 的 `_envelope` 加字段）。
- 语义：`target=notes` 且笔记库缺失时**不能**回 `no_match`（现状空结果就是 `no_match`，`mcp_server.py:897-907` 在 MCP 层也转成 `no_match`），否则 agent 会以为「库里没有」而不是「索引没建」。

### 1.5 事务边界（重要）

`notes.py:122-186` 现在是**一个** SQLite 事务写 doc/chunk/note/dedupe。拆成两个库后没有跨库事务，必须定一条硬规则：

1. 先写 `notes/<slug>.md`（真源）；
2. 再写笔记库（单库事务）；
3. 失败 → `notes_index.mark_stale("note_write_failed")`，md 仍在，`POST /admin/reindex {index:"notes"}` 可完全修复。

反面做法（先写库后写文件）会在崩溃时丢正文。资料侧不受影响：资料正文本来就在 `sources/`。

## 2. MCP 工具面

工具清单在 `server/mcp_server.py:2352`（`TOOLS`），分发在 `2284`（`TOOL_HANDLERS`）+ `3084`。

### 2.1 需要改的既有工具

| 工具 | schema 位置 | 改动 |
| --- | --- | --- |
| `kb_search` | `mcp_server.py:2359-2405`；实现 `830-948` | **schema 不动**（`target` 已有 `all\|sources\|notes`）。行为变化：`target=notes` 路由到笔记库；新增降级原因；`target=all` 从两库各取池再融合（现在是一个池） |
| `kb_stats` | schema `2554-2559`；实现 `1350-1422` | schema 不扩；返回里每 collection 增 `indexes`。`totals` 语义不变。`stale_collections` 建议从字符串数组升级为 `{collection, indexes:[...]}`（读端都是模型，加字段安全，但 `docs/API.md` §5 要写） |
| `kb_outline` | `2448-2458` | 不变；文档里注明「只对资料有效」（实现只用 source 的 md，`catalogue.py:322`） |
| `kb_note_list` | `2460-2489` | `q` 改查笔记库；参数不变 |
| `kb_note_create/append`、`kb_capture`、`kb_session_log` | `2561`、`2600`、`2618`、`2647` | 无 schema 变化；写路径改投笔记库 |
| `kb_get` | `2407-2446` | 不变（`/notes/{id}`、`/docs/{id}` 两条路都已存在，`search.py:618`、`service.py:1357`） |

### 2.2 建议新增工具

1. **`kb_notes_search`** —— 笔记专用检索，给「只知道要找笔记」的模型用，省得它自己拼 `target` 又拿到资料命中。

```json
{"name": "kb_notes_search",
 "inputSchema": {"type": "object",
   "properties": {
     "query": {"type": "string"},
     "store": {"type": "string"},
     "collection": {"type": "string"},
     "all_collections": {"type": "boolean"},
     "line": {"type": "string"},
     "type": {"type": "string"},          // concept/session/plan/speculation/answer
     "k": {"type": "integer", "minimum": 1, "maximum": 12, "default": 6},
     "mode": {"type": "string", "enum": ["hybrid", "keyword", "vector"]}
   },
   "required": ["query"], "additionalProperties": false}}
```

内部直接调 `tool_kb_search`（`mcp_server.py:830`）并把 `target` 钉成 `notes`、加 `type` 过滤；**不要**复用 `/collections/{id}/notes?q=`（那是 LIKE，不是检索）。

2. **`kb_reindex`** —— 分库重建。

```json
{"name": "kb_reindex",
 "inputSchema": {"type": "object",
   "properties": {
     "store": {"type": "string"}, "collection": {"type": "string"},
     "index": {"type": "string", "enum": ["all", "sources", "notes"], "default": "all"},
     "mode": {"type": "string", "enum": ["full", "vectors"], "default": "full"},
     "docs": {"type": "array", "items": {"type": "string"}},
     "wait": {"type": "boolean", "default": false}
   }, "additionalProperties": false}}
```

返回 `{job_id, index, mode}`；`wait=true` 时轮询 `/jobs/{id}`（`httpd.py:760`）到 `done|failed`。

3. **`kb_index_claim`** —— 迁移/重建占用锁，防止两个编排者同时改一个库。

```json
{"name": "kb_index_claim",
 "inputSchema": {"type": "object",
   "properties": {
     "store": {"type": "string"}, "collection": {"type": "string"},
     "index": {"type": "string", "enum": ["sources", "notes"]},
     "action": {"type": "string", "enum": ["claim", "release", "status"], "default": "claim"},
     "ttl_s": {"type": "integer", "minimum": 30, "maximum": 3600, "default": 600}
   }, "required": ["collection", "index"], "additionalProperties": false}}
```

返回 `{claimed, owner, token, expires_at}`；release 要带 `token`。

4. 可选 **`kb_index_migrate`**（dry_run/apply）——如果希望模型能自己发起迁移；否则只留 HTTP 端点，由面板触发（更安全，推荐后者）。

> 「claim」一词的歧义：如果 lead 指的是「引用/结论的 claim（断言）」，那是另一种工具（写笔记 + 断言校验），与本报告的迁移占用锁不是同一件事。本报告按**迁移锁**实现建议；如需前者请另开一任务。

### 2.3 连带影响（不加会挂的地方）

- `mcp_server.py:3796`、`3806` 断言 `len(tools) == len(TOOL_HANDLERS)` 与 `expected == list(TOOL_HANDLERS)`；加工具必须同步 `TOOL_HANDLERS`（`2284`）。
- `--selftest`（`3598-3641`）用**固定响应下标**，例如 `_call(14, "kb_stats")`（`3641`）；`tests/mcp_selftest.py:533` 同样 `_call(14,"kb_stats")`。**新工具插在 `kb_stats` 前面会让这两个 selftest 全挂** —— 要么把新工具追加到表尾，要么把下标改成按名字查找。
- README 里写死了「27 个 `mcp__kb__*` 工具」（`README.md:15`）与测试表的「27 工具」（`README.md:92-93`），必须同步。
- **host 侧四个直接工具**（`src/host/agent.js:528/620/679/794`）是另一套 schema，`kb_search` 的 `target` 枚举要与 MCP 对齐；建议 host **不**加 `kb_reindex`/`kb_index_claim`（写操作不暴露给对话模型），只在系统提示里说「索引坏了去设置页重建」。

## 3. 客户端消费点与双库 UI

### 3.1 现状消费清单

| 文件:行 | 读什么 | 拆分后要改 |
| --- | --- | --- |
| `client/src/40-shell.js:181-186` `indexMeta` | 单个 `index_status` → 文案/Tag 颜色 | 改成接受 `(status)` 的纯函数 + 两处调用；或 `indexMeta(kind, status)` |
| `40-shell.js:192-217` `vectorMeta` | `c.vectors{count,dim,status}`、`c.chunks`、`c.needs_embedding` | 先读 `c.indexes.sources.*`，**回退**读平铺字段（老 daemon）；再渲染第二条笔记行 |
| `40-shell.js:220-227` `jobSkippedNoEmbedding` | `job.result.collections[].skipped=="no_embedding"` | 不变（job 结构不改） |
| `40-shell.js:241-410` `KBJobs` | `labelOf` 只看 `meta.mode`（`270-273`） | 标签加入 `meta.index`：「重建笔记索引 / 补算笔记向量」 |
| `40-shell.js:560-579` 概览聚合 | `docs/notes/lines` 累加、`okCount` 数 `index_status==='ok'`、`aggIndex` 优先级 `missing>stale>ok`（`571-578`） | `okCount` 改成「两库都 ok 的库数」，或额外显示「索引 2/4」；`aggIndex` 用聚合状态（§1.2 规则 2） |
| `40-shell.js:581-613` `vectorMissing` | `c.needs_embedding===true` 的库 | 只提示资料库向量；笔记向量提示放到设置页/笔记页，避免首页刷两条 |
| `40-shell.js:736-781` 资料库行 | 一个 StatusDot + `资料 N / 笔记 M / 学习线 K` + 上次索引 | 加第二个点或 `笔记` 旁的小徽标「笔记索引过期」；「上次索引」两行或 tooltip |
| `40-shell.js:1618-1700` 设置页库列表 | `docs_count??docs`、`notes_count??notes`、`indexMeta Tag` | 加 `indexes` 两行状态 |
| `40-shell.js:2211-2229` `startRebuild` | `POST /admin/reindex {store,collection}` | body 加 `index`（按钮分组：资料 / 笔记 / 全部） |
| `40-shell.js:2232-2250` `startBackfill` | 同端点 + `{mode:'vectors'}` | 加 `index`；无 key 时仍先 `POST /admin/key` |
| `40-shell.js:2283-2316` `rebuildBody` | `rebuild_required` 单值 | daemon 返回可保留单值；若改为对象，这里要兼容 |
| `40-shell.js:2897-2930` 设置页索引行 | `indexMeta` + `vectorMeta` 文本 | 资料索引 / 笔记索引两组 |
| `client/src/30-data.js:142-170` 向量徽标 | `stale→待重建`、`向量待重建` tooltip | 双读：优先 `indexes.sources` |
| `30-data.js:1735-1745` 资料页 | `docsState.data.vectors{missing_docs,...}`、`embedding.has_key` | **语义变为 sources-only**；横幅文案「N 份资料需补算向量」从此名副其实 |
| `30-data.js:1745-1772` `startBackfill` | 无 key 先 `POST /admin/key`（`1750`），再 reindex `mode=vectors`（`1752`） | 加 `index:'sources'`；笔记补算另给入口 |
| `30-data.js:1818-1819` 计数注释 | 承认 `doc` 表混着笔记 | 拆分后可删注释与补偿逻辑（若 note 行搬走） |
| `30-data.js:2384-2410` 补算横幅 | 「N 份资料需补算向量」「向量是旧模型算的，需整库重建」 | 只针对资料；重语文案「整库」→「资料索引」 |
| `30-data.js:2900-2990` 笔记页 | `GET /collections/{id}/notes?...`（`2925-2933`） | 加「笔记索引未建」空态 + 重建按钮；`q` 暂不变 |
| `client/src/46-agent.js:445-455` `indexDot` | `index_status` + `vectors.status` + `needs_ocr` | 决定点代表哪个库：建议**代表资料索引**（对话检索以资料为主），笔记索引只影响 `target=notes` |
| `46-agent.js:625` collection 选项 | `name（N 篇笔记）` | 不变 |
| `46-agent.js:786/840` 状态条 | `notes.total`、`recent` | 不变 |
| `index.js:772-876` host 聚合 | 把 summary 压成 `{id,name,docs,notes,index_status,vectors{count,status,model,dim}}`（`792-812`） | 增 `indexes` 透传；`stateCache` 10s（`850-876`）会让迁移后的状态最多延迟 10s，迁移横幅要自带刷新 |
| `src/host/retrieval.js:108-152` | 逐库 `GET /collections/{id}/search` | 不变（`target` 已透传） |
| `src/host/agent.js:528-618` | `kb_search` 工具 | schema 不变；`target=notes` 的降级文案要能透出 |

### 3.2 UI 呈现建议

- **概览**：库行 `● 索引正常 · 资料 12 / 笔记 30`；若两库不一致，点变成 `◐`，tooltip「资料 ✓ / 笔记 ⚠ 过期」。不要出现两个大按钮，避免首页噪音。
- **设置 → 索引**（`40-shell.js:2897-2930`）：每库两行——
  `资料索引   ok   812 块 · 向量 812/812 · 上次 11-29 14:20   [重建] [补算向量]`
  `笔记索引   missing  0 块                    [重建]`
- **资料页**：横幅只报资料向量（`30-data.js:2384-2410`）；笔记向量问题不在资料页提示。
- **笔记页**：`indexes.notes.status!=='ok'` 时显示条「笔记索引未建/过期，检索可能不完整」+ 重建按钮；写笔记不阻塞。
- **迁移横幅（一次性）**：`正在把笔记拆到独立索引（3/7 个资料库）`，失败项可点「查看原因 / 重试 / 跳过」。
- **任务面板**（`40-shell.js:241-410`）：`重建索引` 与 `重建笔记索引` 必须能区分，否则用户看到两个同名任务。
- **不要**在两个库之间显示「总向量数」作为主 KPI，容易误导覆盖率。

## 4. 测试

### 4.1 现有用例中会失败 / 必须改的

| 测试 | 位置 | 影响 |
| --- | --- | --- |
| `kb_stats` 固定响应下标 | `tests/mcp_selftest.py:533` `_call(14,"kb_stats")`；`server/mcp_server.py:3598-3641` | **加 MCP 工具就会挂**（下标位移 + 计数断言 `3796/3806`）。这是最硬的一处 |
| 工具计数 | `server/mcp_server.py:3796`、`3806`；`README.md:15/92-93` | 加工具后 expected 列表与 README 数字要同步 |
| `vector_stats` 字段集 | `tests/jobs_quota.py:386-441` `set(stats)=={"count","chunk_total","dims","models","status"}` | **不要**给 `db.vector_stats()` 加字段（精确集合断言会挂）；分库后它天然只统计本库 |
| 向量覆盖率断言 | `tests/e2e.py:451-473`（`vec.status=="empty"`、`count==0`、`needs_embedding is True`） | 若平铺字段保持混合语义 → 通过；若直接收窄 → 需按 `indexes.sources` 改写 |
| `index_status` 断言 | `tests/e2e.py:219`（`in (ok,stale,missing)`） | 聚合值仍在三值内 → 通过；建议追加 `indexes` 断言 |
| 未知 mode 400 | `tests/e2e.py:476` | 通过；**新增**未知 `index` 也 400 的用例 |
| `mode=vectors` 无 key 跳过 | `tests/e2e.py:484` | 通过；新增 `index=notes` 同场景 |
| catalogue 重建 | `tests/e2e.py:970` `rebuilt.get("counts")` | 只断言存在，加字段安全（`catalogue.py:322` 只看 source） |
| 客户端假数据 | `tests/client.mjs:441-470`（`vectors{...}`）、`1251-1325`（docs 载荷）、`387-394`（最小 collections） | 新 `indexes` 未提供时 UI 必须回退到平铺字段；`387-394` 这种极简假数据是最容易崩的一例 |
| host 形状 | `tests/host.mjs:663-664`（`vectors.count/model/dim`）、`670`（`notes.total/recent`） | 加字段安全；若改 host 聚合结构需更新 |
| 检索评测 | `tests/eval_search.py:357-362`、`555-572` 打印/落盘 `index_status/chunks/needs_embedding` | 需加 per-index 字段；`tests/golden/queries.jsonl` 的 golden 不用改，但 `target=all` 的融合顺序变化可能影响 recall |
| MCP 假 collection | `tests/mcp_selftest.py:70-72` | 若 `kb_stats` item 形状变化，需要补字段 |

结论：**在「先加不缩」的兼容策略下，绝大部分测试仍然通过**；真正必挂的是 MCP 工具计数与固定下标两处，以及任何给 `vector_stats()` 加字段的改动。

### 4.2 必须新增的测试

1. **迁移**（`tests/e2e.py` 新增一节）
   - 造 v1 单库（上传 1 份 md + 写 1 条笔记），跑 `POST /collections/{id}/index/migrate {mode:apply}`；
   - 断言：`notes.sqlite` 存在且含该 note 的 doc/chunk/note 行；`index.sqlite` 里 `kind='note'` 行数为 0；`note.rev/dedupe_key/sources_json` 原样；两库 `indexes.*.status == ok`；
   - 幂等：第二次 apply 返回 `skipped`，行数不变；
   - 崩溃：在 rename 前注入失败 → 旧库完好、`degraded` 有提示、重跑成功。
2. **隔离**
   - `search?target=notes` 不返回 `kind=source`，反之亦然；
   - 重建笔记索引不改变资料索引的 `built_at`/`vec` 行数（用 `meta` 与 `SELECT count(*)` 断言）；
   - `target=all` 结果数量上限 `k` 仍成立。
3. **分库重建**
   - `POST /admin/reindex {index:"notes"}` 只重建笔记；`{index:"sources"}` 只重建资料（`built_at` 对比）；
   - `{mode:"vectors", index:"notes", docs:[...]}` 可用（现状 `docs` 只配 `full`，`service.py:1622`）；
   - 未知 `index` → 400；job meta 带 `index`。
4. **统计**
   - `summary.indexes` 两库字段齐全；聚合 `index_status` 的 `stale`/`missing` 规则；
   - `needs_embedding` 分库；`/health` 的 `degraded`；
   - `GET /collections/{id}/docs` 的 `vectors.missing_docs` 不含笔记（造一条笔记 + 一个未补算资料，断言计数=1）。
5. **claim**
   - 并发两次 claim → 一次 409 `index_busy`；TTL 过期后可再 claim；release 后立刻可 claim。
6. **MCP**
   - `len(TOOLS)==len(TOOL_HANDLERS)`（已有断言，靠新增工具触发）；新工具 schema 键/枚举；`kb_notes_search` 只回 note；`kb_reindex` 回 `job_id`；
   - `--selftest` 与 `tests/mcp_selftest.py` 全绿（含改名后的 `_call` 或表尾追加）。
7. **UI**（`tests/client.mjs`）
   - 两库状态渲染（一个 ok 一个 stale → 显示「◐」与两条设置行）；
   - `indexes` 缺失时回退平铺字段不崩（老 daemon）；
   - 资料页横幅只数资料；
   - 笔记页「索引未建」空态 + 重建按钮；
   - 任务面板标签区分两种重建。
8. **golden 扩展**：`tests/golden/queries.jsonl` 现在都是资料查询（`{query,target:[{slug,page}],mode,note}`）；建议加 5 条 `target: "notes"` 的笔记查询，覆盖 `kb_notes_search`，否则拆分后笔记检索没有回归网。

## 5. 文档要改的章节

| 文档 | 章节/行 | 改法 |
| --- | --- | --- |
| `docs/API.md` | 1 进程与文件（`docs/API.md:20`） | 目录加 `notes.sqlite`，说明两库各自的作用与「笔记 md 仍是真源」 |
| `docs/API.md` | 3.2 collection（`:108`） | summary 字段表加 `indexes`；把「每库自己的 chunk/chunk_fts/chunk_trgm/vec/embed_cache」一段改写为「每库两份索引，各自有 …」；补聚合规则（§1.2） |
| `docs/API.md` | 3.3 资料（`:138`） | `GET /docs` 的向量字段标注 sources-only（N+1 版收窄时） |
| `docs/API.md` | 3.4 笔记（`:241`） | 写入顺序（md→笔记库）、`q` 查笔记库、`rev/dedupe` 在笔记库、失败态 |
| `docs/API.md` | 3.6 检索（`:265`） | `target` 路由规则；`degraded` 新取值；`notes_index_missing` 不返回 `no_match` |
| `docs/API.md` | 3.7 任务（`:290`） | `POST /admin/reindex` 的 `index` 参数、`docs` 对 `vectors` 生效、job meta `index` |
| `docs/API.md` | 3.10 存储（`:335`） | 两个 db 文件的大小 |
| `docs/API.md` | 5 MCP→daemon 映射（`:400`） | 新增 `kb_notes_search`/`kb_reindex`/`kb_index_claim` 三行；`kb_stats` 行补 `indexes`；工具总数（27→30）+ 8 条注记里补「迁移与回滚」一条 |
| `README.md` | 13-15（功能/工具数） | 「27 个 `mcp__kb__*` 工具」→ 实际数；补一句「笔记与资料分索引」 |
| `README.md` | 56-73 目录树 | `<collection>/index.sqlite` 旁加 `notes.sqlite`，说明可删除后由 md 重建 |
| `README.md` | 75-127 维护/测试表 | 新增迁移/隔离/claim 用例的条目与数量；`--selftest`、`mcp_selftest` 的工具数 |
| `README.md` | 129 边界 | 补「笔记索引可随时删掉重建，资料索引删了要重抽 PDF」 |
| `docs/ARCHITECTURE.md` | 2 数据流（`:45`） | 画两条索引通道（source / note） |
| `docs/ARCHITECTURE.md` | 4 失败时会怎样（`:104`） | 加「笔记索引缺失/迁移失败」的降级与提示 |
| `docs/ARCHITECTURE.md` | 6 目录（`:124`） | 加 `notes.sqlite` |
| `docs/DETAIL.md` | 边界（`:34`） | 一句话说明分索引与回滚 |
| `BUILDLOG.md` | 新条目 | 记录本次拆分的动机、迁移与回滚路径 |

`docs/API.md` 顶部标着「内部接口契约 v1」——建议这次**不动版本号**，只加「向后兼容的新增字段」说明；真正收窄（平铺字段变 sources-only）时升 v2 并在 3.2 写出。

## 6. 灰度与回滚

### 6.1 迁移策略：自动为主，手动兜底

- **自动**：daemon 启动时扫一遍 collection meta（`store.list_collections` / `service.py:540`），对 `index.sqlite` 里存在 `kind='note'` 行且没有 `notes.sqlite` 的库，排一个迁移 job（串行，一次一个）。理由：笔记数据量小、迁移快，用户不需要理解「为什么我的笔记搜不到」。
- **手动**：设置页每库一个「迁移笔记索引」按钮（走 `POST /collections/{id}/index/migrate`），先 `dry_run` 回报告（N 篇笔记 / M 块 / 预计大小 / 用时），再 `apply`。给不愿意自动改库的用户。
- **总开关**：环境变量 `KB_NOTES_INDEX=off` 或 collection meta `indexes.notes.mode="legacy"`，一键退回旧路径（见 6.4）。
- **顺序**：先只迁「资料索引 ok」的库（健康库优先），失败库不阻塞其他库；全部迁移完成前，未迁移库的笔记写入仍走旧路径（双读窗口：按库看 `indexes.notes.mode`，`legacy` 写旧库、`split` 写新库）。

### 6.2 迁移算法（幂等）

```
1. 若 notes.sqlite 已存在且 meta.migrated_from_v1=1 → skip
2. claim(index="notes", ttl=600)；失败 → 记 job failed(index_busy)，退出
3. 在 notes.sqlite.tmp 上建同构 schema（复用 db._create_schema，db.py:152）
4. 逐行搬：doc(kind='note') → chunk → note(rev/dedupe/sources) → vec（带 model）→ embed_cache（按需）
   —— 走 insert_chunks/put_vec 同一套写入函数，保证 fts 触发器生效
5. 写 meta：built_at/last_indexed_at/embed_model/dim ← 旧库 meta；migrated_from_v1=1
6. fsync + os.replace(tmp → notes.sqlite)
7. 旧库：DELETE FROM doc WHERE kind='note'（cascade 清 chunk/vec/note）
8. 旧库 mark_fresh()；notes 库 mark_fresh()
9. audit({tool:"index.migrate", index:"notes", docs, chunks, result})；release claim
```

要点：

- **第 6 步之前失败**：旧库完好，删除 tmp，重试即可。第 7 步之后崩：笔记已在新库，旧库无 note 行——重跑会 skip（第 1 步），安全。
- 先 `os.replace` 再删旧行，保证任何时刻笔记至少在一处。
- `vec` 复制必须带 `model`（`db.py` 的 `vec.model`），否则新库 `vector_stats` 会判 `model_mismatch`。
- 迁移不重算 embedding：笔记量小但 key 可能没配，复制是唯一不依赖网络的路径。

### 6.3 失败提示

| 场景 | 用户看到 | 内部 |
| --- | --- | --- |
| 迁移失败（可重试） | 设置页该库「笔记索引：迁移失败（点击查看）」+ 重试 | job `failed` + `detail.stage`；`indexes.notes.status="missing"` |
| 迁移失败（不可恢复，如磁盘满） | 同上 + 「跳过此库」 | `meta.indexes.notes.mode="legacy"`，继续旧路径 |
| 笔记索引缺失但用户搜笔记 | 检索结果附 `degraded:"notes_index_missing"` + 提示「笔记索引未建，去设置重建」，**不回** `no_match` | `search.py` 分支 |
| 笔记索引过期（换 embedding 模型） | 复用现有 `rebuild_required` 机制（`service.py:859-860`）+ 笔记行标 `stale` | `mark_stale("embedding_changed")` 两库分别调用 |

### 6.4 回滚路径

三层，从轻到重：

1. **关开关**（秒级）：`indexes.notes.mode="legacy"` 或 `KB_NOTES_INDEX=off` → 读路径回退到 `index.sqlite` 的 note 行，搜索/列表/写入都走旧代码。**前提：旧代码路径保留一个版本**。这是拆库的主要成本，必须显式接受。
2. **数据回迁**（分钟级）：`POST /admin/reindex {index:"all", mode:"full"}`，在 legacy 模式下把 `notes/*.md` 重灌回 `index.sqlite`，然后删 `notes.sqlite`。资料会重切块并重算向量（不重跑 OCR，但大库仍很慢），所以更稳的是只重建 note：`{index:"notes", mode:"full"}` + legacy 写入。
3. **删库**（最重）：删 `notes.sqlite` + 重跑全量重建 = 资料索引也要重抽 PDF。只在两库都不可信时用；文档里写明代价。

回滚必须留痕：`audit`（`index.migrate.rollback`）、`BUILDLOG.md`、`docs/API.md` 3.2 的「已回滚」说明。

### 6.5 观察指标（灰度判据）

- 迁移成功率、单库耗时、`notes.sqlite` 大小；
- `search?target=notes` 的 `degraded` 比例；
- 笔记写入失败率（`note_write_failed`）；
- `eval_search` 的 recall@8 在 `target=all` 下不下降（含新增笔记 golden）；
- 面板「两个重建按钮」的误点率（用户先点资料后点笔记）——若高，改成下拉。

## 附录 A：改动面一览

| 层 | 文件 | 主要位置 |
| --- | --- | --- |
| 存储 | `server/kb/store.py` | `notes_dir` 85、`index_path` 97、`db` 145-152、`index_status` 162-182、`mark_stale` 192、`mark_fresh` 203、`summary` 228-263、`vector_summary` 265-303 |
| 存储 | `server/kb/db.py` | `_create_schema` 152、`list_docs` 411、`counts` 476、`vector_stats` 491、`doc_vector_stats` 543 |
| 写入 | `server/kb/notes.py` | `_index_note` 99-194（事务 122-186）、`update_note` 338、`list_notes` 403 |
| 重建 | `server/kb/ingest.py` | `reindex_collection` 790（note 分支 834-869）、`backfill_vectors` 945 |
| 检索 | `server/kb/search.py` | `search` 424、target 校验 439、`_filter_sql` 230、`_envelope` 598 |
| 服务 | `server/kb/service.py` | `list_docs` 941-1064、`reindex` 1592-1687、`patch_collection` 788-892、`search` 1464-1492 |
| HTTP | `server/kb/httpd.py` | 路由表 485-501、collection 子路由 549-638、`/admin/reindex` 772、`/notes` 720/726 |
| MCP | `server/mcp_server.py` | `TOOLS` 2352、`TOOL_HANDLERS` 2284、`kb_search` 2359、`kb_stats` 2554、`tool_kb_search` 830、`tool_kb_stats` 1350、selftest 3598-3641、3796/3806 |
| host | `index.js`、`src/host/agent.js`、`src/host/retrieval.js` | `collectState` 772-876、`kb_search` 528-618、`kb_note_save` 794-862、`searchOne` 108-152 |
| 客户端 | `client/src/40-shell.js` | 181、192-217、241-410、560-613、736-781、1618-1700、2211-2250、2283-2316、2897-2930 |
| 客户端 | `client/src/30-data.js` | 142-170、1735-1772、1818-1819、2384-2410、2900-2990 |
| 客户端 | `client/src/46-agent.js` | 445-455、625、786/840 |
| 测试 | `tests/e2e.py`、`mcp_selftest.py`、`client.mjs`、`host.mjs`、`jobs_quota.py`、`eval_search.py` | 见 §4 |
| 文档 | `docs/API.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/DETAIL.md`、`BUILDLOG.md` | 见 §5 |

## 附录 B：开放问题（需要 lead 决策）

1. 平铺字段这一版**保持混合**还是**直接收窄**？本报告推荐先混合、N+1 再收窄。
2. 笔记库文件名 `notes.sqlite` 还是 `index.notes.sqlite`？目录 `index.sqlite` 已有文档引用（`README.md:56-73`），命名要一次定。
3. 迁移是**自动**还是**手动**？本报告推荐自动 + 手动兜底，但自动迁移会在 daemon 启动路径上增加一次全库扫描。
4. legacy 代码路径保留几个版本？不保留则回滚只能删库重抽 PDF。
5. `claim` 是否指「迁移占用锁」？若指「断言 claim」需重开任务。
6. 笔记索引是否也需要 `chunk_trgm`（trigram 中文短笔记检索）？成本是迁移时多建一张表。

## 附录 C：实施 checklist（按依赖顺序，可直接当 plan 骨架）

| # | 动作 | 位置 | 验收 |
| --- | --- | --- | --- |
| 1 | `Collection` 增 `notes_index_path`、`notes_db`（懒加载）、`notes_index_status()`；`index_status()` 变聚合 | `server/kb/store.py:97`、`145-152`、`162-182` | 单库两库都能 `ok/stale/missing`；老库无 `notes.sqlite` 时聚合仍返回原三值 |
| 2 | 迁移模块（tmp → replace → 删旧 note 行），带 claim 与断点重试 | 新 `server/kb/migrate.py`（参考 §6.2） | 幂等；rename 前失败旧库完好 |
| 3 | `summary()` 增 `indexes`，平铺字段语义保持不变 | `store.py:228-263` | `tests/e2e.py:219`、`451-473` 不改也过 |
| 4 | `reindex` 接 `index`，`docs` 对 `vectors` 也生效；job meta 带 `index` | `service.py:1592-1687`、`httpd.py:772` | 未知 `index` 400；只重建一个库时另一个 `built_at` 不变 |
| 5 | `reindex_collection` 拆 `sources/notes` 两开关；`backfill_vectors` 加 kind 过滤 | `ingest.py:790`、`834-869`、`945` | 笔记重建不动资料 vec 行数 |
| 6 | 笔记写路径改投新库（md 先写） | `notes.py:99-194` | 写失败留 md + `stale`，重跑修复 |
| 7 | `list_notes` 的 `q` 查新库 | `notes.py:403` | 笔记页筛选仍工作 |
| 8 | `search` 按 `target` 路由 + `indexes` 降级原因 | `search.py:424`、`439`、`451`、`598` | `target=notes` 缺库时回 `notes_index_missing` 而非 `no_match` |
| 9 | HTTP：`/index/migrate`、`/index/claim`；`/storage`、`/admin/reload` 适配两库 | `httpd.py:549-638`、`685`、`763` | 两个入口都有 e2e 覆盖 |
| 10 | MCP：`kb_notes_search`/`kb_reindex`/`kb_index_claim` + `TOOL_HANDLERS`；修固定下标 | `mcp_server.py:2284`、`2352`、`3598-3641`、`3796/3806`；`tests/mcp_selftest.py:533` | 两条 selftest 全绿，工具数一致 |
| 11 | 客户端双读 + 双状态 UI + 两个重建按钮 | `client/src/40-shell.js:181-217`、`241-410`、`736-781`、`1618-1700`、`2211-2250`、`2897-2930`；`30-data.js:142-170`、`2384-2410`；`46-agent.js:445-455` | `indexes` 缺失时回退不崩；两库状态可区分 |
| 12 | host 聚合透传 `indexes` | `index.js:792-812`、`850-876` | 对话页状态条能显示「笔记索引过期」 |
| 13 | 测试：迁移 / 隔离 / 分库重建 / 统计 / claim / UI / golden 笔记查询 | `tests/e2e.py`、`mcp_selftest.py`、`client.mjs`、`host.mjs`、`golden/queries.jsonl` | §4.2 八类全绿 |
| 14 | 文档五处 + BUILDLOG | `docs/API.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/DETAIL.md`、`BUILDLOG.md` | §5 表格逐条勾掉 |

> 顺序理由：1–2 是数据形状，3 决定兼容面，4–8 是行为，9–10 是接口暴露，11–12 是 UI，13–14 收尾。任何一步回滚都只需回退到 `legacy` 开关（§6.4 第 1 条）。
