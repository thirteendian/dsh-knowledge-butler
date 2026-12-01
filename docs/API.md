# 知识管家 · 内部接口契约 v1

本文件是 **butlerd（Python 常驻进程）**、**Host 插件（index.js）**、**MCP 桥（server/mcp_server.py）** 与 **Client 面板（client/）** 之间唯一的接口依据。
改动接口必须先改本文件，再改实现。

```
┌──────────────┐  same-origin fetch   ┌───────────────┐  HTTP + Bearer   ┌──────────────┐
│ Client 面板  │ ───────────────────► │ Host 插件     │ ───────────────► │ butlerd      │
│ (React)      │  /api/knowledge-     │ (index.js)    │  127.0.0.1:port  │ (Python)     │
└──────────────┘  butler/*            └───────────────┘                  └──────────────┘
                                              ▲                                 ▲
                                              │ 读 credentials、拉起/心跳         │ HTTP（同一个 daemon）
                                              │                                 │
                                       ┌──────────────┐                  ┌──────────────┐
                                       │ DSH Host     │                  │ mcp_server   │
                                       └──────────────┘                  │ (stdio MCP)  │
                                                                         └──────────────┘
```

## 1. 进程与文件

| 项 | 值 |
|---|---|
| 插件根目录 | 本仓库（`PLUGIN_ROOT`） |
| 运行目录 | `$KB_RUNTIME_DIR` 或 `~/.dsh/knowledge-butler`（700） |
| `runtime.json` | `{version, pid, port, token, started_at, plugin_root}`（600），daemon 启动后原子写入 |
| `registry.json` | `{version, default_store, stores: [{store_id, name, path, last_opened}]}`（600） |
| `logs/butlerd.log` | daemon 日志，滚动保留 5 份 × 1MB |
| 默认仓库 | `~/KnowledgeButler`（`~/Documents` 在 iCloud 同步下时不用它，见 docs/ARCHITECTURE.md） |

**daemon 启动**：`<python> server/butlerd.py --runtime-dir <dir> --port 0 --token <t> [--store <path>]`
- 拿到空闲端口（`port 0` → 由 daemon 绑定后再写 `runtime.json`）、令牌由调用方生成；
- daemon 在 `/health` 返回 200 之前必须先写好自己的 `runtime.json`；
- 同一个 `runtime.json` 只能有一个健康 daemon：host 先探测，不健康才拉起；`--takeover` 才允许杀掉旧 pid。

## 2. 通用约定

所有请求 `Authorization: Bearer <token>`（`/health` 也要）。
可选头 `x-kb-key: <SILICONFLOW_API_KEY>`：host 每次都带上（值来自 credentials），daemon 只存内存、绝不落盘/落日志。`/admin/key` 就是 host 重新解析后带该头的一次空 POST。

成功（HTTP 200）：
```json
{"ok": true, "data": { ... }}
```
失败：HTTP 400/403/404/405/409/413/415/500/501/502/503，body：
```json
{"ok": false, "error": {"code": "not_found", "message": "人类可读一句", "detail": {}}}
```

错误码（daemon 固定集合，真源是 `server/kb/errors.py` 的 `CODE_STATUS`）：`missing_credentials, provider_error, stale_index, no_match, not_found, conflict, too_large, unsupported_type, unsupported_filter, invalid_store, invalid_collection, path_escape, db_busy, interrupted, bad_request, internal`。

HTTP 状态码与错误码的对应（客户端按 `error.code` 分支，不只看 status）：

| 错误码 | HTTP |
|---|---|
| `not_found` | 404 |
| `conflict` | 409 |
| `stale_index` | 409（结果里带 `degraded`；索引过期不算服务失败） |
| `interrupted` | 409（任务被中断/取消） |
| `too_large` | 413 |
| `unsupported_type` | 415 |
| `invalid_store` / `invalid_collection` / `path_escape` / `bad_request` / `unsupported_filter` | 400 |
| `missing_credentials` | 403（没 key 时检索降级，不是 400；消息里带降级说明） |
| `provider_error` | 503（provider 网络/鉴权/上游错误） |
| `db_busy` | 503（SQLite 忙，可重试） |
| `internal` | 500 |
| `no_match` | 200（`results: []` 且 `degraded` 含 `no_match`，不算失败） |

`daemon_down` **不是 daemon 错误码**（不在上面的固定集合里）：Host 代理在 daemon 起不来、runtime.json 缺失或传输层失败时返回 `503 daemon_down`；代理内部非传输错误另有一条 `502 daemon_down` 分支。面板按 `code` 处理成「启动中/服务未就绪」，不要只看 status。

Host 写接口还会返回几个自己造的 code（不属于 daemon 契约）：`forbidden_origin` 403（跨源写请求）、`method` 405（方法不允许）、`cancelled` 409（目录选择框取消）、`picker_unavailable` 501（系统不支持/选择框异常）、`unsupported` 501（DSH 版本不支持该操作）。

`store` 与 `collection` 在 query/body 里用 **名称或 id** 都行：`store` 省略 = registry 的 `default_store`；`collection` 省略 = 该 store 的第一个 collection。

## 3. 端点

前缀：daemon 无前缀（`/health`）；Host 暴露同名前缀 `/api/knowledge-butler`（`GET /api/knowledge-butler/health`）。

### 3.1 状态 / 仓库

| 方法 | 路径 | 入参 | 返回 `data` |
|---|---|---|---|
| GET | `/health` | — | `{version, pid, uptime_s, runtime_dir, default_store, has_key, daemon_state: "ready"\|"degraded", degraded: [], stores: [{store_id,name,path,exists,is_default,collections_count,collections: [{collection_id,id,name,description}]}]}`。`collections` 是 host 侧「全部资料库」范围解析 collection id 的依据，缺失时默认范围会退化成空集合 |
| GET | `/stores` | — | `{stores: [{store_id,name,path,exists,is_default,collections_count,last_opened}]}` |
| POST | `/stores/inspect` | `{path}` | `{path, exists, valid, writable, store_id?, name?, format_version?, collections?: [{id,name,description}]}`（不注册） |
| POST | `/stores/create` | `{path?, name?, collections?: [name]}` | `{store_id, name, path, collections: [{id,name,description}]}` |
| POST | `/stores/join` | `{path}` | 同上（要求已存在合法 `.kb-butler.json`，注册进 registry） |
| POST | `/stores/relocate` | `{store_id, path}`（`store` 也可传名字或 id） | `{store_id, name, path, moved}`。`path` 不存在 → 直接把整个仓库目录搬过去（`moved:true`，可跨磁盘）；`path` 已存在且是同一个 store → 只更新登记表（`moved:false`）；目标是别的仓库或非空非仓库目录 → `invalid_store`，不覆盖数据；与当前位置相同 → `bad_request`；挪进自己里面 → `path_escape` |
| DELETE | `/stores/{id}` | — | `{store_id}` 仅取消注册，**不删文件** |
| POST | `/admin/reload` | `{}` | `{default_store, stores}` |
| POST | `/admin/reindex` | `{store?, collection?, mode?, docs?}` | `{job_id, mode}` |
| POST | `/shutdown` | `{}` | `{stopping: true}` |

`POST /admin/reindex` 的 `mode`：

- `full`（默认）—— 重新切块 + 重算向量。换 embedding 模型、或想彻底重来时用。
- `vectors` —— 只给「有 chunk 但没有向量」的文档补算，不重新切块、不重读 PDF，快一个数量级。典型场景是先用关键词模式建的库，之后才配了密钥。无密钥时不是错误：job 正常完成，`result.collections[i].skipped == "no_embedding"`。

两种模式都返回 `{job_id, mode}`，进度用 `GET /jobs/{id}` 轮询；未知 `mode` → 400 `bad_request`。

`docs`（可选）是资料 `doc_id` 或 `slug` 的数组，只能配合 `mode=full` 和单个 collection 使用；给定时只重建列出的资料，
用于修补个别书的页标/切块，不必整库重扫。未知资料 → 404 `not_found`。

进度单位是**块（chunk）**，不是文件数：`progress / total` 是「已算完的块 / 总块数」，`message` 形如
`重建 C011（3 / 41 篇）· 4787 / 19146 块`。向量按批（16 块）落库，所以进程中途被杀时已完成的批次保留，
再次补算只补剩下的；算过的文本进 `embed_cache`，重跑同样的内容不再消耗配额。

### 3.2 collection

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/stores/{id}/collections` | — | `{collections: [{collection_id,name,description,docs,notes,lines,index_status: "ok"\|"stale"\|"missing", last_indexed_at, embedding:{model,dim}, rerank:{model,enabled}, chunks, vectors:{count,dim,status}, needs_embedding}]}`（路径里的 `{id}` 优先于 `?store=`） |

`vectors.status` 说明「这个库的向量算完了没有」，和 `index_status`（索引新不新鲜）是两件事：

| status | 含义 |
|---|---|
| `ok` | 每个 chunk 都有向量，且维度与 `embedding.dim` 一致 |
| `empty` | 有 chunk、一个向量都没有——典型是**关键词模式下建的库**，配好密钥后应当补算 |
| `partial` | 一部分 chunk 有向量（中途失败或被中断） |
| `dim_mismatch` | 向量维度与当前 `embedding.dim` 不一致（换过模型但没重建） |
| `missing` | 还没建索引 |

`needs_embedding` 就是 `status in (empty, partial, dim_mismatch)`，面板据此显示「补算向量」入口。
| POST | `/collections` | `{store?, name, description?}` | `{collection_id,name,description}` |
| PATCH | `/collections/{id}` | `{store?, name?, description?, embedding?: {model, dim, base_url}, rerank?: {model, enabled}}` | collection 摘要（含 `embedding{model,dim}`、`rerank{model,enabled}`）+ `rebuild_required`（改了 embedding 的 model/dim 时索引标 stale 并清空 `vec`，需要重建）。**换 embedding 模型时可以只传 `model`**：daemon 会向 provider 探一次真实维度再写盘；无 key 时这一步报 `missing_credentials`（消息里带「需要确认维度」） |

> **`embedding.base_url`（P2-12）**：PATCH 会校验它是 http(s) URL 并写进 collection 元数据
> （`store.embedding()` 会给缺省值）；嵌入与查询请求会使用该 collection 的 `base_url`，
> 未配置时回落到内置 `https://api.siliconflow.cn/v1`。`embed_cache` 的键包含规范化后的
> base_url，换地址不会复用到旧地址的向量。

**正文放哪看「来源」，不看格式**：`sources/` 放用户交进来的文本原件（`.md`/`.markdown`/`.txt`），`extracted/` 放从二进制原件里派生出来的正文（`.pdf` 的文本层抽取或 OCR 产物，带 `〔p.N〕` 页标、文件名同 `<slug>.md`），`originals/` 放二进制原件本体（`.pdf`，只用于核对与跳页）。同一份资料可以同时在 `originals/`（底片）与 `sources/` 或 `extracted/`（正文）里。覆盖写正文时会在旁边留一份 `<slug>.md.bak`（覆盖保护，不是新目录）。

**资料库之间是物理隔离的。** 每个 collection 有自己的目录 `‹stores›/<collection>/{sources/,extracted/,notes/,progress/,index.sqlite}`，各自的 SQLite 里有自己的 `chunk` / `chunk_fts` / `chunk_trgm` / `vec` / `embed_cache`。一次检索只在一个 collection 的库上执行，跨库结果不会混进同一个排名里；需要跨库时客户端必须显式多次调用（或 `all_collections=1`，由调用方自己按库分开呈现）。

道理不是"embedding 不够好"，而是召回策略：两个主题的向量在同一空间里都跟查询"有关"，混进同一个 top-k 后用户分不清哪条属于哪本书。分库之后单库召回更准，需要广度时再各库各查一次。
### 3.3 资料（sources）

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/collections/{id}/docs` | `?store=` | `{docs: [{doc_id,kind,slug,title,format,chars,pages,status,line_id,updated_at,duplicate_of?,text_source,scan_pdf,ocr?,quality?,anchors,chunks,vectors,vector_status,needs_vectors}], total, embedding:{model,dim,has_key}, vectors:{missing_docs,missing_chunks,mismatch_docs,needs_backfill,needs_rebuild}}`。`status` 只说明这一行能不能用；**正文来源**看 `text_source`：`file`（md/txt）、`text_layer`（排版出来的真文本层，不需要 OCR）、`scan_ocr`（**整页扫描图 + PDF 自带的那次 OCR 叠层**：抽得出字但词序/断字不可靠，页面标「待核 OCR」建议重做）、`ocr`（本站识别产物，`ocr:{passed,score,reviewed}`）、`none`（没有可用正文，等 OCR）；`scan_pdf=true` 是 `scan_ocr` 的结构依据（多数页是整页图且带文本，判定缓存在 `meta.text_layer`，老库首次列表时补算并写回）。**向量覆盖**看 `chunks`/`vectors`/`vector_status`：`ok` / `partial`（算了一部分）/ `empty`（一块都没算）/ `no_chunks`（还没切块，例如待 OCR）/ `model_mismatch`、`dim_mismatch`（旧模型算的，要整库重建）；`needs_vectors=true` 表示缺向量、可以补算。**文本质量**看 `quality`（只有 OCR 过的书才有，否则 `null`）：`{score(0..1 质检通过项占比), passed, reviewed, pages, checks, checks_ok, citation_rate(引用解析率 %), refs, resolved, anchors, summary}`；`citation_rate` 来自 QA 的 `reference_resolution` 项（正文编号引用能对上锚点的比例，低于 95% 说明按页引用不可靠）；`anchors` 是行级锚点总数（`meta.anchors` 的长度，任何资料都有）。没有质检记录的资料页面显示「未质检」，勾选后走批量 OCR 才能拿到这些数字 |
| GET | `/docs/{doc_id}` | `?store=&collection=&page=&pages=` | 不带 `page`：`{doc_id,slug,title,format,chars,pages,status,body,truncated}`（md 原文，≤12000 字符）。带 `page`：按 `〔p.N〕` 切出连续 `pages`（1..20）页，返回 `{...,page,span,page_available,body,truncated:false}`；页不存在时 `body:""`、`error:"page_not_found"`、`available_pages:[..]`（最多 50 个） |
| POST | `/collections/{id}/upload` | 原始字节；头 `x-kb-filename: <name>`、`?store=` | `{job_id, doc_id, slug, status}` |
| DELETE | `/docs/{doc_id}` | `?store=&collection=&rebuild_catalogue=1\|0` | **永久删除**，`{doc_id, deleted:true, files:[{role,path}], shared_files:[{role,path,reason:"shared"}], ocr_runs:[目录名], catalogue}`。`files` 含 `rel_path`（`sources/` / `originals/`）、`meta.extracted`、`meta.pdf.rel_path` 三处引用，直接 unlink，不进回收站；被别的资料共用的原件不删（`attach-pdf(copy=true)` 按 sha256 复用）；`<col>/.kb-butler/ocr/runs/<doc_id>-*` 整个目录一起删；`rebuild_catalogue=1` 时顺手重建 catalogue（`00_INDEX.md`/`sources.json`/`anchors.jsonl`/`page_map.csv`）并重建总索引。DB 行级联删除 chunk/vec/note，搜索立刻不再命中 |

上传支持 `.md .markdown .txt .pdf`；≤200MB。文件名去扩展名后作为 `slug`，冲突加 `-2`。

PDF 上传时按「抽不抽得出文本」判决：抽得出就写 `extracted/<slug>.md` 并继续切块建索引（`status=done`）；完全抽不出文本才落 `status=needs_ocr`（`text_source=none`），响应里同时带 `status:"needs_ocr"`，上传卡片据此提示「需要 OCR」而不是「已完成」。**抽得出字 ≠ 正文可信**：扫描本（JSTOR 等）每页是整页位图，叠上去的是当年那次 OCR 的文本层，词序错乱/重复字很常见。上传时用 `pdf_layer_scan()` 做结构判定（过半页面是整页图且带文本 → `scan`），记进 `meta.text_layer`，列表给 `text_source=scan_ocr` + `scan_pdf=true`；这类书要 QC 就勾选后批量 OCR 重做（有文本层的 PDF 也能进批次），产出自己的 `meta.ocr` 与 `quality`。切块与算 embedding 是两步：`status=done` 但 `vector_status=empty/partial` 的资料列表里标「需补算」，面板「资料」屏顶部给「补算向量」按钮（等价于 `POST /admin/reindex {mode:"vectors", store, collection}`）。

面板的「资料」屏只用 `/collections/{id}/docs` 做文件管理，读原文一律带 `page=`，不整篇拉取。

### 3.3.1 对话页集成（P16-UI，Host 侧聚合）

面板与对话页共用同一套 `/api/knowledge-butler` 前缀；下面两条只有 Host 实现（不是 daemon 路由）。

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/session/{sessionId}/state` | `?store=&collection=` | 见下 |
| GET | `/session/{sessionId}/message/{messageId}` | — | `{role:"assistant", at, text}`；取不到 → 404 `not_found` |
| GET | `/session/{sessionId}/message/{messageId}/summary` | — | `{title, body, type, tags, citations, at, session_id, message_id}`；取不到 → 404 `not_found` |
| GET / POST | `/session/{sessionId}/scope` | POST `{mode:"all"\|"one", store?, collection?, collection_name?}` | `{session_id, scope}`；`mode:"one"` 缺 `collection` → 400 `bad_request` |
| GET | `/session/{sessionId}/jumps` | `?turn=N` | `{session_id, turn, enabled, total, jumps:[…]}`；`turn` 省略时取当前轮 |
| POST | `/session/{sessionId}/jumps/scan` | `{turn, force?}` | 同 `GET /jumps`；`turn` 省略时取当前轮，`force:true` 跳过一次 `answer_sig` 缓存 |
| GET / POST | `/session/{sessionId}/jumps/settings` | POST `{enabled:boolean}` | `{session_id, enabled, total}` |
| GET | `/session/{sessionId}/search` | `?q=&k=8&store=&collection=&target=sources` | `{query, results:[…], degraded:[]}`（内联搜索，只搜资料） |

`state` 结构（Host 侧 10s 缓存；daemon 不可用也返回 200，把 `daemon.state` 置为 `"down"`、`store=null`、`collections=[]`）：

```json
{
  "settings": {"dockBar": true, "saveAction": true, "turnSuggest": true},
  "store": {"store_id": "st_…", "name": "知识管家"},
  "collections": [{"id": "baroque", "name": "baroque", "docs": 41, "notes": 5,
                   "index_status": "ok", "vectors": {"count": 19152, "status": "ok"},
                   "selected": true}],
  "line": {"line_id": "line_partimento", "title": "Partimento 基础",
           "mastered": 6, "open": 3, "next": "…"},
  "notes": {"total": 44, "recent": [{"note_id": "note_…", "title": "…", "updated_at": "ISO"}]},
  "scope": {"mode": "one", "store": "st_…", "collection": "baroque",
            "collection_name": "baroque", "updated_at": "ISO"},
  "activity": {"searches": 3, "cites": 2, "turn": 7},
  "jumps": {"enabled": true, "total": 4},
  "daemon": {"state": "ready", "degraded": []}
}
```

**会话级资料库范围（`scope`）**：对话页状态条里的「全部资料库 / 某一个库」下拉写在这里，
存在 `~/.dsh/knowledge-butler/session-scope.json`（按会话，最多 200 条，按 `updated_at` 淘汰；
删文件即恢复默认「全部」）。

- `mode:"all"`：`kb_search` 不传 `collection` 时默认**跨库合并**，命中里标出 `〔库名〕`；
  提示段里写「本会话资料库范围：全部资料库」。
- `mode:"one"`：该库是硬范围——模型传进来的 `collection` 被忽略，`kb_get` / `kb_jump`
  只在这个库里按 slug 找，输出前置「（本会话限定资料库：X）」；提示段里写「只有「X」」。
- `GET /state` 不带 `?collection=` 时，选中的库用于 `selected` 标记与 `line`/`notes` 的聚合；
  `collections` 仍返回全部（下拉里要能切走）。

`summary` 是「存笔记」按钮的草稿来源：把一条回答整理成 `**结论** / **要点** / **引用**` 三段
（`src/host/summary.js`，纯规则、不调模型），而不是把整段回答原样塞进笔记。

`activity` 是本会话本轮的工具调用计数（`kb_search` 记 searches、引用数记 cites，换轮归零），
用来决定 turn 尾要不要提示「值得留成笔记吗」——纯规则判断，不额外调模型。

`message` 的正文由 Host 按 `messageId` 取：先问会话服务，取不到再扫
`~/.dsh/sessions/**/session.v4.jsonl.zstd`（多帧 zstd）；最坏情况约 0.3s，命中后缓存。

### 3.3.2 对话内 PDF 跳转（按轮维护）

对话页的「PDF 跳转」和轮末行把 **该轮最后一条 assistant 消息**与 **该轮生成过程中
`kb_jump` 且显式带 `recommend: true` 的调用**合并成按轮列表：工具页是模型在生成时
明确标记「要让用户回看」的页，正文里明确让用户回看的页作为补充；`kb_get` 只是研究性
阅读、未带 `recommend` 的 `kb_jump` 只是背景核对，都不进列表；`kb_search` 的检索命中页
本身**不落盘、不展示**。数据存在
`~/.dsh/knowledge-butler/session-jumps.json`（按会话，最多 200 条，按 `updated_at` 淘汰；
删文件即恢复默认开启、无历史），结构：

```json
{"version":1,"sessions":{"<sid>":{"enabled":true,"updated":"ISO","turns":{
  "3":{"jumps":[{"doc_id":"d_…","slug":"baragwanath_solfeggio_2020",
                "title":"The Solfeggio Tradition…","collection":"baroque",
                "book_page":124,"pdf_page":145,"anchor":"Ex. 6.30",
                "quote":"跳到：**PDF p.145** … 到达后应看到 Ex. 6.30","confidence":"high","at":"ISO"}],
       "answer_sig":"sha1…","scanned_at":"ISO"}}}}
```

- 来源：工具页只收 `kb_jump` 且 `recommend: true` 的 `slug` + `page`/`pdf_page`
  （同一轮按文档+页去重）；`kb_get` 与未带 `recommend` 的 `kb_jump` 不收。
  回答正文补充；正文句子须带推荐语气（`跳到/跳转/翻到/回看/查看/对照/参见/见/打开/定位`），
  且不含假设/诊断语气（`若/如果/判定/错误/不要/反例`）；页号先按 `book p.N` 解释，
  `pdf_page_to_book` 反查一致才收；`unknown` 映射不猜。
- 校验：`GET /docs/{doc_id}/pdfinfo?page=N`（书页）或 `?pdf_page=N`（PDF 页）必须给出对应页；
  拿不到对应关系就丢弃这一条，不落盘。
- 上限：每轮最多 8 条，全对话最多 100 条；同一轮按 `doc_id + book_page` 去重；
  同一页在不同轮出现各计一条（轮末行按轮展示）。
- 扫描：`answer_sig`（该轮最后一条 assistant 的 sha1）不变则复用缓存；客户端在轮结束
  （`conversation.chat.turnTail` 的 `seq` 变化）后调用一次 `scan`，服务端按 `(sid,turn)`
  做 in-flight 合并。开关关闭时 `enabled:false`、`total:0`，`GET /jumps` 不再返回条目，
  `scan` 直接返回 0 条且不写文件。

### 3.4 笔记

笔记是**跨 store 的全局资源**，不属于任何资料库：所有 store 共用
`<runtime>/notes.sqlite` 与 `<runtime>/notes/*.md`。旧版按 collection 的
`/collections/{id}/notes` 保留为兼容入口，但忽略 `id`，返回同一组全局笔记。

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/notes` | `?type=&q=&tag=&status=&include_superseded=1&limit=&offset=` | `{notes:[{note_id,slug,title,type,tags,status,rev,...}], total, scope:"global", index}` |
| POST | `/notes` | `{title, body?, type?, tags?, sources?, status?, dedupe_key?}` | `{note_id,slug,title,rev,status,sources,duplicate_of}` |
| GET | `/notes/{id}` | 无 collection | `{note_id,slug,title,body,frontmatter,rev,status,doc_status,read_error,sources,links,backlinks,claims}` |
| GET | `/notes/by-slug/{slug}` | 无 collection | 同上；`kb_get` 按 slug 兜底 |
| PATCH | `/notes/{id}` | `{base_rev, body?, title?, tags?, type?, sources?, status?}` | `{note_id,rev,title,status}`；`base_rev` 不匹配 → 409 `conflict` |
| DELETE | `/notes/{id}` | `{base_rev?}`（可选） | `{deleted:true,note_id}`；md 移到 runtime 的 trash |
| GET | `/notes/search` | `?q=&k=&mode=&debug=&status=&include_superseded=1&expand_links=1` | `{query,index:"notes",degraded,elapsed_ms,results}`；结果带 `chunk_uid` |
| POST | `/notes/reset` | `{move_files?:true}` | `{ok:true}`；清空全局笔记 |
| POST | `/notes/rebuild` | `{vectors?:false}` | `{notes:N,vectors}`；`vectors:false` 只重建投影，向量留待补算 |
| GET | `/notes/trash` | `?limit=` | `{items:[{name,title,size,deleted_at,body_chars}]}` |
| POST | `/notes/trash/{name}/restore` | 无 | 恢复后的笔记；同名 slug 自动加后缀 |
| POST | `/notes/import` | `{path, dry_run?:true}` | `{seen,imported,conflicts,invalid,dedupe_conflicts}`；dry-run 只报告 |
| GET | `/notes/resolve` | `?ref=[[slug]]` | `{kind:"note"|"source",note_id?,doc_id?,slug,title,citation}` |
| GET | `/notes/by-source` | `?slug=&page=&limit=` | `{source:{slug,page},notes:[...]}` |
| GET | `/notes/{id}/links` | 无 | `{note_id,outgoing,backlinks}` |

笔记状态：`active/open/conjecture/refuted/superseded/archived`。列表与检索默认只出 active/open/conjecture；
显式 `status=` 取某一状态，`include_superseded=1` 才带出废弃/归档/反驳。

Claim 与链接：

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/claims` | `?domain=&slot=&status=&q=&note_id=&limit=` | `{claims:[...]}` |
| GET | `/claims/{id}` | 无 | claim + evidence |
| GET | `/claims/contradictions` | `?domain=&limit=` | `{pairs:[{left_id,right_id,slot}]}` |
| GET | `/claims/coverage` | `?domain=` | 每条笔记的 claim 数与无 claim 标记 |

`GET /notes/search` 必须先于 `/notes/{id}` 匹配，否则 `search` 会被当成 note_id。
旧 `GET/POST /collections/{id}/notes` 仍可用，参数/返回与 `/notes` 相同，`id` 被忽略。

笔记响应固定三个状态键，不要复用：`status` 是生命周期（active/open/...），
`doc_status` 是索引健康（ok/error），`read_error` 是 md 读盘失败原因。

**`dedupe_key`（幂等键，可选）**：≤128 字符。同一个 key 重复 POST 不会写第二份笔记，直接返回
`{note_id, duplicate_of: true, rev}`（第一次是 `duplicate_of: false`）。面板的「存笔记」按钮用
`msg-<sessionId|messageId 的 fnv 哈希>` 做键，所以同一段回答点两次也只有一条；
agent 侧 `kb_note_create` 也可以传 `dedupe_key`。键只存在 note 表的一列（唯一索引，NULL 不冲突）。

### 3.5 学习线

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/collections/{id}/lines` | `?store=` | `{lines: [{line_id,title,status,current,next_actions,mastered_count,open_questions_count,updated_at}]}` |
| GET | `/lines/{id}` | `?store=&collection=` | 完整 line JSON（含 `rev`） |
| PATCH | `/lines/{id}` | `{store?, collection?, rev, patch}` | 完整 line JSON；`rev` 不匹配 → 409 `conflict` |

`patch` 是浅合并：顶层字段直接覆盖；`mastered/open_questions/next_actions/review_queue/milestones/sessions` 若给数组则**追加**元素（`sessions` 追加；其余同 `id/topic/action` 去重），给 `{set: [...]}` 才整体替换。

### 3.6 检索

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/collections/{id}/search` | `?store=&q=&k=6&mode=hybrid\|keyword\|vector&target=all\|sources\|notes&line=&debug=0` | 见下 |
| GET | `/collections/{id}/outline` | `?store=&doc=`（slug 或 doc_id） | `{doc_id,slug,title,pages,nodes:[{level,title,char_start,page?}]}` |

搜索结果：
```json
{"ok":true,"data":{
  "query":"...", "store":"...", "collection":"baroque",
  "degraded": [],            // "no-embedding" | "rerank" | "stale_index"
  "elapsed_ms": 42,
  "results":[{"kind":"source|note","doc_id":"...","slug":"C011","title":"...",
              "page":49,"heading":null,"score":0.83,
              "pdf_page":67,"anchor":"Ex. 12.3",
              "snippet":"...","citation":"[[C011#p49]]","truncated":false}]
}}
```
`pdf_page` / `anchor` 是 daemon 对 PDF 资料补的：前者由 `book_to_pdf` / `page_offset` 换算
（`unknown` 映射为 `null`，不猜），后者取同书同页的谱例/小节标签；笔记命中不带这两个字段。
`anchor` 解析失败只影响该字段，不影响检索本身。

无命中 → `no_match` 错误码（HTTP 200 但 `results: []` 且 `degraded` 含 `no_match`）。**禁止编造**。

### 3.7 任务 / provider

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/jobs/{id}` | — | `{job_id,kind,state:"queued"\|"running"\|"done"\|"failed",progress,total,message,error,started_at,finished_at,meta?,result?}` |
| GET | `/jobs` | `?state=running,queued&kind=reindex` | `{jobs:[同上]}`：按创建时间倒序。面板重新挂载（切视图、关面板、刷新页面）时用它把还在跑的任务捡回来——任务本身活在这个 daemon 进程里，不随界面生命周期结束 |
| GET | `/provider/models` | `?force=1` | `{source:"provider"\|"default", degraded:[], fetched_at, embedding:[id...], rerank:[id...], all:[id...]}`；模型列表来自 `GET {base_url}/models`（缓存 10 分钟，`force=1` 强刷），按 `sub_type` 与模型名归组；网络/鉴权失败不报错，退回内置默认两项并标 `degraded:["provider_error"]`；无 key → `missing_credentials` |
| POST | `/provider/probe` | `{embedding?: id, rerank?: id}` | `{embedding:{model,dim,ms}, rerank:{model,ok,ms,top_score}\|null}`：各打一次最短请求，用来确认所选模型的真实维度；无 key → `missing_credentials`，provider 失败 → `provider_error` |
| POST | `/provider/test` | `{}` | `{embedding:{model,dim,ms}, rerank:{model,ms,top_score}\|null, ok}`；无 key → `missing_credentials` |
| POST | `/admin/key` | `{}` | `{has_key: true}` |

### 3.8 核对原文（PDF 阅读器）

引用里写的 `[[C011#p49]]` 是**书页**；阅读器要的是 **PDF 页**。两者的换算由 `meta.pdf` 决定（上传时由 `pdflink` 探测，记 `{rel_path, pages, spread, page_offset:{kind,delta,spread}}`）：

| page_offset.kind | 书页 → PDF 页 |
|---|---|
| `same` | 相同 |
| `offset` | `pdf = book - delta`（`delta` 的约定是「书页 − PDF 页」） |
| `spread` | 一页扫了两页：`ceil(book/2)`（`pdf_pages ≈ book_pages×2` 时）；若 PDF 页数与书页跨度一致则按 `same` |
| `unknown` | 常量算不出：服务端会再尝试解析 `page_offset.raw` 里的分段公式（`book = a × pdf + b`），命中时返回换算后的 PDF 页；仍确定不了则 `/pdfinfo?page=` 返回 `pdf_page: null`。客户端**不解析 raw**，`unknown` 时返回 `null`，绝不把书页直接当 PDF 页 |

`meta.pdf.book_to_pdf` 存在时**优先**用它：这本书是分段偏移（`pdf 8-18: book = pdf - 7; pdf 19-...: book = pdf - 9`）时没有常数可算，只能逐页映射。映射表 miss 时，服务端再用 `page_offset.raw` 的分段公式兜底（例如 `pdf 79-164: book = 2 × pdf + 116`）；raw 含省略号/`逐页见` 时不做猜测。OCR 跑完也会写这张表——`server/ocr/run.py` 对全书做「步长 + 截距」的贪心分段拟合（跨页扫描 step=2），`page_offset` 形如 `pdf 5-53: book = 2 × pdf - 8；pdf 54-78: book = 2 × pdf - 10；…`。OCR 完成后这份资料的 `format` 会变成 `md`（正文 = `extracted/<slug>.md`），原件仍在 `originals/` 下、`meta.pdf.rel_path` 指向它——与另外 41 本书同构。同一份 PDF（sha256 相同）重跑 OCR 会复用上次的 run 目录（页缓存），只重新组装与索引。`book_to_pdf` 来自 `kb/index/page_map.csv`（`{书页: PDF页}`），`scripts/link-originals.mjs` 关联时一并写入；查不到该页就返回 `pdf_page: null`，不猜。

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/docs/{doc_id}/pdfinfo` | `?page=&store=&collection=` | `{doc_id,slug,title,rel_path,abspath,external,pages,spread,page_offset,book_pages,book_to_pdf,anchors:[…],anchor_count}`，传 `page` 时多返 `{page,pdf_page}`；`external: true` 表示 PDF 仍在仓库外（只记绝对路径、没有副本，`rel_path` 这时只是展示用的文件名，不是仓库内路径）；非 PDF → 400 `unsupported_type` |
| GET | `/docs/{doc_id}/pdf` | 同上；支持 `Range: bytes=a-b` | 整本 PDF，`Content-Type: application/pdf`、`Content-Disposition: inline`、`Accept-Ranges: bytes`。Range 命中 → 206 + `Content-Range: a-b/total`（`bytes=-N` 后缀形式也支持）；越界 Range 按 RFC 7233 忽略，回 200 整本 |
| GET | `/docs/{doc_id}/page.png` | `?n=<书页>&dpi=150&store=&collection=` | 单页 PNG，带 `X-KB-Page`（书页）与 `X-KB-Pdf-Page`（实际渲染的 PDF 页）两个响应头。iframe 被 CSP 拦下时的兜底 |
| POST | `/docs/{doc_id}/ocr` | `{force?: bool, store?, collection?}` | `{job_id, doc_id}`；`status=done` 且未 `force` 时 `{job_id:null, skipped:"already_indexed"}`。任务跑 P0–P8（清点→抽页→逐页识别→页码映射→版面重建→组稿→QA），完成后**自动写回**：`extracted/<slug>.md`、重建块、能算向量就算 |
| POST | `/open-external` | `{doc_id, page?, app?: "skim"\|"system", store?, collection?}` | 用本机 App 打开同一份 PDF 并跳到那一页。`skim` 用 AppleScript（`set current page`），其它 App 只打开文件、返回 `warning`（不保证跳页） |
| POST | `/collections/{c}/attach-pdf` | `{doc_id?\|slug?, path, copy?, page_offset?, book_pages?, book_to_pdf?}` | `{doc_id,slug,title,pdf,pages,spread,page_offset,external,exists,book_to_pdf_pages}`：把**已入库的 md** 关联到一份 PDF。`copy=false`（默认）只记 `source_path` 绝对路径；`copy=true` 复制进 `originals/<文件名>` 并记 `rel_path`（sha256 已存在时直接复用那份规范路径，不多存一份）。复制分支落盘后会校验文件确实存在，否则 500 `internal`「PDF 副本没有落到 originals/」并**不写** meta —— 坏路径比报错难查。`path` 必须是存在的 `.pdf`、≤512MB |

阅读器的两种模式都由同一批端点支撑：**整本模式**直接 `iframe` 指向 `/docs/{id}/pdf#page=N&view=FitH`（浏览器自带 PDF 引擎负责滚动与缩放）；**逐页模式**拉 `/page.png`。

Host 代理透传 `Range`/`If-Range` 与 `Accept-Ranges`/`Content-Range`/`Content-Length`/`Content-Disposition`/`X-KB-Page`/`X-KB-Pdf-Page` —— 少了 `Content-Range`，浏览器会把 206 当坏响应，整本 PDF 每次跳页都重下。

### 3.9 资料库目录（catalogue）

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/collections/{c}/catalogue` | `?store=&file=00_INDEX.md` | 读 `catalogue/` 下的文件，按扩展名给 `text/markdown` / `application/json` / `application/x-ndjson` / `text/csv`。`file` 只接受 `00_INDEX.md`（默认）、`sources.json`、`anchors.jsonl`、`page_map.csv`（可带 `catalogue/` 前缀）；其它名字 → `not_found`，越层路径 → `path_escape` |
| POST | `/collections/{c}/catalogue` | `{store?}` | `{counts:{sources,anchors,pages}, files:{index,sources,anchors,page_map}, indexed:{doc_id,slug,chunks}}`——生成 `catalogue/{00_INDEX.md,sources.json,anchors.jsonl,page_map.csv}`，并把 `00_INDEX.md` 注册成 slug=`catalogue` 的资料参与检索（否则总索引搜不到） |
| GET | `/collections/{c}/anchors` 或顶层 `/anchors` | `?store=&collection=&doc_id=&q=` | `{anchors:[{doc_id,slug,kind,label,title,book_page,pdf_page}]}`：谱例锚点（`🎼` 行）。`doc_id` 精确过滤、`q` 关键词过滤，都省略则返回该库全部；无 `total` 字段 |

### 3.10 存储与维护

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/storage` | `?store=` | `{originals,sources,notes,progress,catalogue,index,ocr,trash,total}`（字节） |
| POST | `/storage/prune` | `{store?, keep_ocr?: bool, dry_run?: bool, max_bytes?: int, empty_trash?: bool}` | `{freed_bytes, removed:[相对 store 的路径字符串], dry_run}`（字段真源是 `server/kb/quota.py:prune`）。`keep_ocr=true` 只清 trash；`max_bytes` 给了就删到 `total<=max_bytes` 为止；`empty_trash=true` 当场清空旧版本遗留的 `.kb-butler/trash/`（不等 14 天 TTL，里层的 `originals/`、`index.sqlite` 也一起清）。自 P24 起删除资料/资料库都是就地永久删除，不再产生回收站条目，这一类只为清理旧数据保留。顺序是 `trash` 超 14 天 → OCR 页图 → OCR `pages/*.json.gz`。**绝不删** `originals/`、`sources/`、`notes/`、`index.sqlite`。实现细节：没有可清理项时提前返回 `{freed_bytes:0, removed:[]}`，此时没有 `dry_run` 字段，客户端按可选处理 |
| DELETE | `/collections/{id}` | `?store=` | `{collection_id, removed, remaining}`；整个库目录（含 `originals/`、笔记、`index.sqlite`）`shutil.rmtree` 永久删除，同时摘掉 `collection.json` 里的登记。没有回收站；最后一个库不许删（400 `bad_request`） |

### 3.11 OCR 两阶段批次

批次是 OCR 的任务真源，落在 `<runtime>/ocr/batches/<batch_id>/batch.json`。状态机：`stage1`（等阶段 1 会话调规则）→ `running`（逐本跑 OCR）→ `stage2`（等阶段 2 会话复核归档）→ `done`；门禁不过/全失败 → `needs_human`；用户取消 → `cancelled`；daemon 重启时未完成的 → `interrupted`。一本书的状态：`pending | running | ocr_done | failed | archived | parked`。

页号：`plan.numbering` 为 `auto|folio|synthetic`（默认 `auto`）。`auto` 在整本没有可靠印刷页码时退配合成页号（`book_page=pdf_page`，`page_source=synthetic`，frontmatter `numbering: synthetic-pdf`、`page_offset` 明确写合成）；`folio` 只用印刷页码，缺失保留 `p.??/pdf.N`；`synthetic` 显式按 PDF 页号编号。合成页号仍写 `book_to_pdf`，`verify`/`kb_jump` 与印刷页码同构，但引用时必须注明「合成页号」。

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/ocr/batches` | `?active=1` / `?all=1` | `{batches:[{id,state,created_at,updated_at,stage1_session_id,stage2_session_id,stage2_round,count,counts,pending_count,progress,finished,current_book,gate_ok,error}]}`；`active=1` 只返回未完成批次；`all=1`（别名 `include_all=1`）返回全部，供「待处理」页显示已 `done` 但仍有 parked/pending 书的批次。列表里的 `progress`（0..100，按页数加权，失败的书也算跑到 100，别让进度条卡住）、`finished`（已跑完本数）、`current_book:{doc_id,slug,title,status,progress,page,total}`（正在跑的那本，用于「p.78/164」）是给前端进度条算的聚合；逐本细节用 `GET /ocr/batches/{id}` |
| POST | `/ocr/batches` | `{doc_ids:[...], store?, collection?, force?}` | 新建批次（最多 50 本），状态 `stage1`，同时把 `server/ocr/*.py` 与 `tests/ocr_core.py` 快照到 `<batch>/snapshot/` |
| GET | `/ocr/batches/{id}` | — | 单个批次详情 |
| POST | `/ocr/batches/{id}/stage1/done` | `{test_timeout_s?}` | 阶段 1 验收门：git 白名单（只许 `server/ocr/` 与 `tests/ocr_core.py`；`.gitignore`/`README.md`/`BUILDLOG.md`/`docs/` 的维护性改动忽略）→ `compileall` → `tests/ocr_core.py`；通过则 `running` 并开始逐本 OCR，不通过写 `gate`、转 `needs_human`、返回 409 `conflict` |
| POST | `/ocr/batches/{id}/sessions` | `{stage1_session_id?, stage2_session_id?}` | 会话回写 |
| POST | `/ocr/batches/{id}/cancel` | — | 置取消标并 SIGTERM 当前 worker |
| POST | `/ocr/batches/{id}/retry` | `{doc_ids?}` | 把 failed/pending/running/interrupted 的书重置为 pending 并重跑 |
| POST | `/ocr/batches/{id}/restore-src` | — | 用快照还原阶段 1 改过的允许文件，状态回 `stage1` |
| POST | `/ocr/batches/{id}/stage2/reopen` | — | 已 `done` 的批次把 parked 书改回 `ocr_done`，状态回 `stage2`；批次 `stage2_round += 1`。重开的书把上一轮 `park_reason/verify/release/fixes_count/qa` 存进 `previous_round`，并标 `reopened_round`；当前 `verify/release` 清空、`stage2_session_id` 清空，让插件新建**带上一轮交接**的阶段 2 会话。`review`/`batch_info` 会返回这两个字段；新会话只处理 `reopened_round === stage2_round` 的书。 |
| GET | `/ocr/batches/{id}/books/{doc}/review` | `?offset=0&limit=60000` | `{md,md_path,md_chars,offset,limit,next_offset,truncated,page_map,qa,verify,previous_round,reopened_round,anchors,frontmatter,fixes,fixes_missed}`；读当前 `book.md`（reassemble 后的版本），长书用 offset 续读 |
| GET | `/ocr/batches/{id}/books/{doc}/sample` | `?pages=1,2` | 阶段 1 抽页：每页 `{page,engine,chars,confidence,text,image}`，并返回 `duplicates:[{a,b,distance,ink_a,ink_b}]`（aHash 整页重复对）；`text_layer` 没图时按 `page_map` 用 PyMuPDF 渲染到 `<run_dir>/images/` |
| GET | `/ocr/batches/{id}/books/{doc}/pages/{n}` | — | 单页，`n` 是**书页码**；返回 `{page,book_page,pdf_page,book_page_mapped,image,text,chars,confidence,engine,annotations}`（`annotations` 是该 PDF 页的页级标注） |
| GET | `/ocr/batches/{id}/books/{doc}/pages/pdf/{n}` | — | 单页，`n` 是 **PDF 页码**；按 `page_map` 找书页并返回同样的字段 |
| POST | `/ocr/batches/{id}/books/{doc}/annotations` | `{annotations:[{pdf_page,kind,bbox?,text?}]}` | 阶段 2 人工补页级/区域标注（P2-2）：只写运行目录，不碰原 PDF；校验页码在 page_map、bbox 0..1；归档时进 `meta.ocr.page_annotations` |
| POST | `/ocr/batches/{id}/books/{doc}/page-map` | `{numbering:"auto"\|"folio"\|"synthetic"}` | 用已有页缓存重新组稿，不重新 OCR、不改原 PDF：整本无印刷页码的旧 run 传 `synthetic`，`book_page=pdf_page`、`numbering=synthetic-pdf`；重放已有 fixes 并重跑 QA；重建后需重新 `verify` |
| POST | `/ocr/batches/{id}/books/{doc}/duplicates` | `{pairs:[{a,b}], decision:"not_duplicate"\|"keep_both", reason?, by?}` | 登记重复页对的人工判断，解除同版式模板/连续规则页的 aHash 误报；只影响 `verify` 的 confirmed/suspected，不删页 |
| POST | `/ocr/batches/{id}/books/{doc}/fix` | `{fixes:[{page,find,replace}\|{page,text}]}` | 追加修补，标记 `fixes_pending`；校验 page 存在、find 在本页唯一且不含页标、text 不含页标/不超长；不合法整批 400，不入库 |
| POST | `/ocr/batches/{id}/books/{doc}/reassemble` | — | 按 `〔p.N〕` 分页应用修补到 `book.md`（原稿留 `book.raw.md`），再跑 QA |
| GET | `/ocr/batches/{id}/books/{doc}/verify` | — | 归档前自检，返回 `{ok,md_sha256,fixes_count,fixes_missed,fixes_pending,expected_pages,markers,missing_pages,extra_pages,duplicate_markers,duplicate_pages,nul,qa_passed,qa_score,findings,blocking,waivable,duplicates:{pairs,confirmed,suspected,resolved}}`；`findings[]` 每项 `{id,kind,title,message,blocking,waivable,detail,reason}`，是实现「待处理 / 逐条放行」的稳定契约；先写进 `batch.json` 的 `book.verify` |
| POST | `/ocr/batches/{id}/books/{doc}/release` | `{reason, waived:[finding_id], by?, override?, acknowledge?}` | 人工豁免单（`reason` 必填、留痕）：`waived` 必须覆盖当前 `verify` 的全部 blocking finding；软项可直接放行，结构硬项（缺页/页标数/NUL/确认重复/missed fix）必须同时传 `override:true` 与确认语 `acknowledge`。未覆盖时 409 `release_incomplete` 且不落单；硬项未 override 409 `release_not_waivable`；缺确认语 400 `release_ack_required`。放行单绑定 `md_sha256/fixes_count/verify_checked_at`，后续 `fix/reassemble/retry` 会清掉它；带硬项 override 的归档写 `meta.ocr.quality=incomplete`。放行不会自动归档 |
| POST | `/ocr/batches/{id}/books/{doc}/archive` | `{}` | 有待应用修补先 reassemble；`fixes_missed` 非空 → 409；无 release 且 `verify.ok=false` → 409 `release_required`；release 与当前 md/fix 不符 → 409 `release_stale`/`release_incomplete`；通过则走 `apply_ocr_output(..., reviewed=True, quality=...)` 写回 `extracted/<slug>.md` 并重建索引；带结构硬项 override 的书写 `quality=incomplete`。`force` 只在批次创建时 `force=true` 才允许，阶段 2 不能自行强制 |
| POST | `/ocr/batches/{id}/books/{doc}/park` | `{reason?}` | 标 `parked`，等人工；其余书继续 |
| GET | `/docs/{id}/annotations` | `?pdf_page=` 或 `?book_page=` | 已归档资料的页级标注（P2-2/P2-3），阅读器逐页模式叠加 |
| GET | `/ocr/aux-audit` | `?store=&collection=` | P2-4 审计：`originals/` 以外的 PDF、sidecar、运行目录临时 PDF 列为 suspicious；不自动删 |
| POST | `/ocr/aux-cleanup` | `{store?,collection?}` | 只删 `.kb-butler/ocr/runs/` 下的临时 PDF；原件/正文不碰 |

自带文本层/自带 OCR 的 PDF：`profile.classify` 抽样 6 页，文本层足够干净时 `kind=text_layer`、`engine=text_layer`，直接 `get_text` 取字，不渲染、不跑 OCR；若个别页空白、是扫描插页或文本层与页面几何不匹配，会**逐页回退**到 `vision`/`tesseract`（`ocr_engine`），并在记录里标 `source=text_layer|ocr` 与 `text_layer_rejected=short|layout`。`kb_ocr_sample`/`kb_ocr_page` 都返回 `source`，阶段 1/2 可据此区分“文本层问题”和“OCR 识别问题”。`engine=mixed` 则从第一页起就走逐页判断。

OCR 一律由 `server/ocr/worker.py` 子进程执行（`prepare/sample/batch/assemble/qa/run`，stdout JSONL 进度，退出码 0/2/3/4/130），因此阶段 1 改过的 `server/ocr/*.py` 不需要重载 daemon，也不会污染常驻进程。

### 3.12 学习模型（`/learning/*`）

学习模型按「域 / 知识点 / 关系 / 进度 / 训练事件」存 SQLite；掌握度是**事件累加出来的投影**，不是手工字段。一次训练写入一条 `TrainingEvent`，撤销是**追加补偿事件**，不改历史。前端学习面板（`KBViews.Learning`）只读这些 DTO。

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/learning/domains` | `?store=` | `{domains: [{domain_id,slug,title,parent_id,metadata}]}` |
| POST | `/learning/domains` | `{title,domain_id?,parent_id?,slug?,metadata?}` | Domain |
| GET | `/learning/domains/{id}/progress` | — | 该域派生进度 |
| GET | `/learning/concepts` | `?domain_id=&store=` | `{concepts: [{concept_id,title,kind,domains,metadata}]}` |
| POST | `/learning/concepts` | `{title,kind?,domain_ids?,slug?,metadata?}` | Concept |
| POST | `/learning/concepts/{id}/domains` | `{domain_id,role?}` | 成员关系 |
| POST | `/learning/edges` | `{source_concept_id,target_concept_id,relation}` | 关系；`part_of/prerequisite/related/instantiates/assesses/trains_with` |
| GET | `/learning/graph` | `?root_concept_id=&domain_id=&depth=&relation_types=&direction=&max_nodes=` | `{nodes,edges,domain_progress,truncated}`；不带根时 roots=全部 concept 且 depth=0 |
| GET | `/learning/resume` | `?line_id=&session_id=&workspace_id=` | `{status: ok\|ambiguous\|empty\|not_found, line, current_concept, current_domain, progress, recent_events, candidates}` |
| POST | `/learning/trainings` | `{event_id?,concept_id,delta,scope_type?,domain_id?,line_id?,kind?,evidence?,metadata?}` | `TrainingEvent`（含 `effects[]` 的 `before_score/after_score`；`delta ∈ [-1,1]` 非 0） |
| POST | `/learning/trainings/{event_id}/revert` | `{revert_event_id?,reason?}` | 补偿 `TrainingEvent`（`reverses_event_id` 指向原事件） |
| GET | `/learning/events` | `?line_id=&concept_id=&limit=` | `{events}` |
| GET/PUT | `/learning/lines/{id}` | `PUT {expected_rev?,status?,current_concept_id?,current_domain_id?}` | LineState；`rev` 不匹配 → 409 |

Scope 三态：`shared` / `domain:<domain_id>`（知识点必须是该域成员）/ `line:<line_id>`（可带 `@domain:`）。**跨域联合训练不是批量接口**：前端按域逐个调用 `POST /learning/trainings`，每域一条原子事件；一个域失败不影响其他域，所以 UI 会显示 `partial`，并允许逐域撤销。

UI 映射（`30-data.js`）：`GET /learning/graph` 的 `domain_progress` → 图谱域状态；`Resume` → 续学区；`TrainingEvent.effects[]` → 训练结果的 `from → to` 与事件 ID；`Concept.metadata.note_id` / `doc_id+book_page` → 笔记/PDF 证据链接。

## 4. 前端 → Host 路径对照

Client 只调 `/api/knowledge-butler/` + 上述路径（不加别的前缀）。Host 收到后去掉 `/api/knowledge-butler` 前缀、补 `x-kb-key`、原样转发到 daemon 的 `http://127.0.0.1:<port><path>`，返回 daemon 的状态码与 body。

Host 额外提供几个只在 Host 侧完成的端点：
- `GET  /api/knowledge-butler/learning/state?session_id=` — 返回当前会话学习绑定与 `line/current_concept/current_domain/progress/recent_events/graph/candidates`；`needs_choice` 时 `candidates` 必须由用户点选。`POST /learning/bind {session_id,line_id}` 绑定，`POST /learning/unbind {session_id}` 解除；同时 `GET /session/{id}/state` 的 `learning` 字段也带同一份投影，对话页 Dock 直接复用。
- `GET  /api/knowledge-butler/health` — 代理 daemon；daemon 不可用时返回 `{ok:true,data:{daemon_state:"down", ...}}` 而不是 5xx，让 UI 能显示"启动中"。
- `POST /api/knowledge-butler/admin/key` — host 用 `ctx.credentials.resolve()` 重读 key，再带头发给 daemon；不接收 body，不回显 key。
  daemon 只在内存里存密钥，进程一换就没了；所以 Host 每次 `/ping`（以及健康早退分支）都会先探一次 `/health`，
  发现 `has_key:false` 就自动重推一次（`healKey`，单飞、失败不报错、用户没配 key 时推空会被跳过），
  免得插件重载/崩溃重启之后界面误报「没有可用的 API Key」把补算按钮拦住。
- `GET|POST|DELETE /api/knowledge-butler/credential` — 读/写/删 `SILICONFLOW_API_KEY`。GET 只回 `{configured, masked}`（掩码形如 `sk-••••t7aw`），永不回明文。写走 `ctx.credentials.set`，随后 `POST /admin/key` 推给 daemon。
- `POST /api/knowledge-butler/pick-dir` `{prompt?}` → `{path}` — 调系统目录选择框（macOS 用 `osascript` 的 `choose folder`）。面板拿不到网页文件选择框的绝对路径，所以新建/加入/重新定位仓库都由 Host 代选。用户取消 → `409 cancelled`；系统不支持 → `501 picker_unavailable`（前端改为手输路径）。
- `GET  /api/knowledge-butler/ping` — `{plugin, runtime_dir, python, python_error, mcp, daemon:{port,pid,version,started_at,ours}|null, alive}`。`python_error` 是 Host 找不到可用 Python 3.10+ 时的原因（`null` = 正常）。`mcp` 是**配置就绪**信息，不是实时连接状态：`{configured, ready, script, python, venv, venv_exists, error, transport:"stdio", tools:[36 个工具名]}`；`ready` 只表示脚本、Python 与 `server/.venv` 都在位，面板据此显示设置页的 MCP 工具源状态。只允许 GET（其它方法 405）。
- `GET|POST /api/knowledge-butler/settings` — agent 集成 / 对话页开关，落在 `<runtime>/settings.json`（0600），共 **16 个键**（7 布尔 + OCR 9）（真源 `src/host/settings.js` 的 `DEFAULTS`）：`{agentTools, agentPrompt, agentAutoAttach, noteSuggest, dockBar, saveAction, turnSuggest, ocrAgent, ocrPreset, ocrStage2Preset, ocrAutoOpen, ocrAllowCodeEdit, ocrTeam, ocrTestTimeoutS, ocrStage1TimeoutS, ocrStage2TimeoutS}`。
  - GET 回这 16 个键（旧文件少键/脏数据按默认值投影；非布尔键也走白名单/枚举/范围校验）；
  - POST 只接受这 7 个布尔键：**未知键 → 400 `bad_request`（不是静默忽略）**，空 body → 400，非布尔值 → 400；
  - 这是**全局**开关：关掉 `agentTools` 后所有会话都不再注册 `kb_*` 工具，关掉 `agentPrompt` 则不再往系统提示里插知识库段落；`dockBar`/`saveAction`/`turnSuggest` 分别对应对话页三个面。

要点：Host 插件入口（`index.js`）的 `inject` 是 **4 项**：

```js
export const inject = ['webServer', 'credentials', 'tools', 'systemPrompt'];
```

缺任何一项，Cordis 的服务代理会直接抛 `cannot get property "credentials" without inject` 一类错误，让设置页整块 500。
另有 `package.json` 里的 **`dsh.client.inject`（5 个 UI 包，给 bundle 加载客户端用）**：`@deepseek-ai/dsh-api-remotes`、`@deepseek-ai/dsh-client-connection`、`@deepseek-ai/dsh-client-locale`、`@deepseek-ai/dsh-client-ui-conversation`、`@deepseek-ai/dsh-client-ui-settings`。两者不是一回事：前者是 Host 服务注入，后者是客户端 bundle 依赖。

## 5. MCP 工具 → daemon 映射

| MCP 工具 | daemon |
|---|---|
| `kb_list` | `GET /stores` + `GET /stores/{id}/collections` |
| `kb_search` | `GET /collections/{id}/search` |
| `kb_get` | `GET /docs/{doc_id}`（资料）；笔记走 `GET /notes/by-slug/{slug}` 或 `GET /notes/{id}`；`chunk_id` 走 `/chunks/{id}`，全局笔记块由 daemon 兜底 |
| `kb_outline` | `GET /collections/{id}/outline` |
| `kb_note_list` | `GET /notes`（全局，无 store/collection） |
| `kb_note_sample` | `GET /notes?type=&limit=`（全局） |
| `kb_progress_list` | `GET /collections/{id}/lines` |
| `kb_progress_get` | `GET /lines/{id}` |
| `kb_stats` | `GET /stores` + collections 摘要 + `GET /notes`（全局笔记索引状态） |
| `kb_note_create` | `POST /notes`（全局） |
| `kb_note_append` | `GET /notes/{id}` + `PATCH /notes/{id}`（base_rev=读到的 rev） |
| `kb_note_patch` | `GET /notes/{id}` + `PATCH /notes/{id}`（title/body/tags/type/sources/status） |
| `kb_note_delete` | `DELETE /notes/{id}`（可带 base_rev） |
| `kb_note_claims` | `GET /claims?note_id=` |
| `kb_claim_contradictions` | `GET /claims/contradictions?domain=` |
| `kb_capture` | `POST /notes`（type=answer，正文含问题/回答/引用/生成时间） |
| `kb_session_log` | 笔记 `POST /notes`（type=session）；学习线进度仍用 collection/line |
| `kb_progress_update` | `PATCH /lines/{id}` |
| `kb_line_create` | `POST /collections/{id}/lines` |
| `kb_ocr_batch_info` | `GET /ocr/batches/{id}`（另可 `?active=1` 列活跃批次） |
| `kb_ocr_sample` | `GET /ocr/batches/{id}/books/{doc}/sample?pages=` |
| `kb_ocr_stage1_done` | `POST /ocr/batches/{id}/stage1/done` |
| `kb_ocr_review` | `GET /ocr/batches/{id}/books/{doc}/review?offset=&limit=` |
| `kb_ocr_page` | `GET .../pages/{n}`（`page`=书页）或 `GET .../pages/pdf/{n}`（`pdf_page`=PDF 页）；返回含 `annotations` |
| `kb_ocr_fix` | `POST /ocr/batches/{id}/books/{doc}/fix` |
| `kb_ocr_reassemble` | `POST /ocr/batches/{id}/books/{doc}/reassemble` |
| `kb_ocr_verify` | `GET /ocr/batches/{id}/books/{doc}/verify` |
| `kb_ocr_archive` | `POST /ocr/batches/{id}/books/{doc}/archive` |
| `kb_ocr_park` | `POST /ocr/batches/{id}/books/{doc}/park` |
| `kb_ocr_release` | `POST /ocr/batches/{id}/books/{doc}/release` |
| `kb_ocr_reopen` | `POST /ocr/batches/{id}/stage2/reopen` |
| `kb_ocr_annotate` | `POST /ocr/batches/{id}/books/{doc}/annotations` |
| `kb_ocr_page_map` | `POST /ocr/batches/{id}/books/{doc}/page-map` |
| `kb_ocr_duplicates` | `POST /ocr/batches/{id}/books/{doc}/duplicates` |
| `kb_ocr_aux_audit` | `GET /ocr/aux-audit` |
| `kb_ocr_aux_cleanup` | `POST /ocr/aux-cleanup` |

补充端点（MCP 需要）：`GET /chunks/{chunk_id}?store=&collection=`、`POST /collections/{id}/lines {store?, title, goal?, collection?, status?}`。

实现注记（与计划 §7 对齐，覆盖此前草稿口径）：

- `kb_capture` 写 `type=answer` 而不是 `speculation`：计划 §7.1/§7.3 把「整理一次问答」定义为 answer，草稿表里的 speculation 是笔误。
- `kb_note_create` / `kb_capture` / `kb_session_log` 的 `sources` 直接作为 `POST /notes` 的 `sources` 字段，不再拼进正文；正文里手写的 `[[...]]` 也会被服务端合并进 sources。
- 资料 `status` 取值以 daemon 为准：`queued | indexing | done | needs_ocr | error | missing`。
- `kb_progress_update` 是 daemon 裸 PATCH 之上的**增量层**：`mastered_add` / `open_add` 按 `topic` / `question`（或 `note_id`）合并去重，`mastered_remove` / `open_remove` 按同样键精确删除，`next_actions` 整体替换（元素可为 `{action,due}` 或字符串）。MCP 先校验全部元素再发 PATCH；脏数据返回 `isError` + `bad_request` 且不落盘。daemon 侧收到 `{set:[...]}` 时会去重（`sessions` 除外）。
- `kb_note_list` 的 `type/q/tag/limit/offset` 直接转给 `GET /notes`；`kb_note_sample` 的 `n/seed/tag/exclude_tags/before` 是 MCP 进程内抽样/过滤（先取一页候选）。
- `kb_search` 的 `all_collections` 由 MCP 按 store 逐个 collection 查询后按 `score` 合并；单库 `no_match` 被跳过，全失败时如实报错。daemon 层 `no_match` 是 HTTP 200 + `results:[]`（不算失败），MCP 层把它转成 `isError` + `code=no_match`。
- `kb_get` 不带 `page` 返回整段文档，citation 是 `[[slug]]`；带 `page` 才是 `[[slug#pN]]`。缺页返回 `isError` + `page_not_found`，不产生 citation。`chunk_id` 现在也接受 `ck_` 稳定 uid（旧整数仍兼容）。
- `kb_line_create` 创建后若带 `current` / `milestones`，再发一次 `PATCH /lines/{id}` 补写；补写失败只记 warning，不回滚已创建的 line。
- 协议协商只支持 `2025-06-18` / `2025-03-26` / `2024-11-05`；其它版本回退 `2024-11-05` 并在 `serverInfo` 标 `protocolFallback=true`。不支持 batch 数组，未知方法带 id 返回 `-32601`。

## 6. 时间与编码

- 时间：ISO-8601 带本地时区偏移，例如 `2026-11-27T19:44:08+08:00`。
- 所有读写 UTF-8；HTTP 响应 `content-type: application/json; charset=utf-8`。
- 大正文（笔记 body / 资料 body）在响应里超 `max_chars` 就截断并给 `truncated: true`。
