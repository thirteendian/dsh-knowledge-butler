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
失败：HTTP 400/403/404/409/413/415/500/503，body：
```json
{"ok": false, "error": {"code": "not_found", "message": "人类可读一句", "detail": {}}}
```

错误码（固定集合）：`missing_credentials, provider_error, stale_index, no_match, not_found, conflict, too_large, unsupported_type, unsupported_filter, invalid_store, invalid_collection, path_escape, db_busy, interrupted, bad_request, internal`。

HTTP 状态码与错误码的对应（客户端按 `error.code` 分支，不只看 status）：

| 错误码 | HTTP |
|---|---|
| `not_found` | 404 |
| `conflict` | 409 |
| `too_large` | 413 |
| `unsupported_type` | 415 |
| `invalid_store` / `invalid_collection` / `path_escape` / `bad_request` / `unsupported_filter` | 400 |
| `missing_credentials` | 400 |
| `provider_error` | 502 |
| `daemon_down` | 503 |
| `db_busy` / `interrupted` | 503 |
| `internal` | 500 |
| `stale_index` / `no_match` | 200（结果里带 `degraded`，不算失败） |

`store` 与 `collection` 在 query/body 里用 **名称或 id** 都行：`store` 省略 = registry 的 `default_store`；`collection` 省略 = 该 store 的第一个 collection。

## 3. 端点

前缀：daemon 无前缀（`/health`）；Host 暴露同名前缀 `/api/knowledge-butler`（`GET /api/knowledge-butler/health`）。

### 3.1 状态 / 仓库

| 方法 | 路径 | 入参 | 返回 `data` |
|---|---|---|---|
| GET | `/health` | — | `{version, pid, uptime_s, runtime_dir, default_store, has_key, daemon_state: "ready"\|"degraded", degraded: [], stores: [{store_id,name,path,exists,is_default}]}` |
| GET | `/stores` | — | `{stores: [{store_id,name,path,exists,is_default,collections_count,last_opened}]}` |
| POST | `/stores/inspect` | `{path}` | `{path, exists, valid, writable, store_id?, name?, format_version?, collections?: [{id,name,description}]}`（不注册） |
| POST | `/stores/create` | `{path?, name?, collections?: [name]}` | `{store_id, name, path, collections: [{id,name,description}]}` |
| POST | `/stores/join` | `{path}` | 同上（要求已存在合法 `.kb-butler.json`，注册进 registry） |
| POST | `/stores/relocate` | `{store_id, path}`（`store` 也可传名字或 id） | `{store_id, name, path, moved}`。`path` 不存在 → 直接把整个仓库目录搬过去（`moved:true`，可跨磁盘）；`path` 已存在且是同一个 store → 只更新登记表（`moved:false`）；目标是别的仓库或非空非仓库目录 → `invalid_store`，不覆盖数据；与当前位置相同 → `bad_request`；挪进自己里面 → `path_escape` |
| DELETE | `/stores/{id}` | — | `{store_id}` 仅取消注册，**不删文件** |
| POST | `/admin/reload` | `{}` | `{default_store, stores}` |
| POST | `/admin/reindex` | `{store?, collection?, mode?}` | `{job_id, mode}` |
| POST | `/shutdown` | `{}` | `{stopping: true}` |

`POST /admin/reindex` 的 `mode`：

- `full`（默认）—— 重新切块 + 重算向量。换 embedding 模型、或想彻底重来时用。
- `vectors` —— 只给「有 chunk 但没有向量」的文档补算，不重新切块、不重读 PDF，快一个数量级。典型场景是先用关键词模式建的库，之后才配了密钥。无密钥时不是错误：job 正常完成，`result.collections[i].skipped == "no_embedding"`。

两种模式都返回 `{job_id, mode}`，进度用 `GET /jobs/{id}` 轮询；未知 `mode` → 400 `bad_request`。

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

**正文放哪看「来源」，不看格式**：`sources/` 放用户交进来的文本原件（`.md`/`.markdown`/`.txt`），`extracted/` 放从二进制原件里派生出来的正文（`.pdf` 的文本层抽取或 OCR 产物，带 `〔p.N〕` 页标、文件名同 `<slug>.md`），`originals/` 放二进制原件本体（`.pdf`，只用于核对与跳页）。同一份资料可以同时在 `originals/`（底片）与 `sources/` 或 `extracted/`（正文）里。覆盖写正文时会在旁边留一份 `<slug>.md.bak`（覆盖保护，不是新目录）。

**资料库之间是物理隔离的。** 每个 collection 有自己的目录 `‹stores›/<collection>/{sources/,extracted/,notes/,progress/,index.sqlite}`，各自的 SQLite 里有自己的 `chunk` / `chunk_fts` / `chunk_trgm` / `vec` / `embed_cache`。一次检索只在一个 collection 的库上执行，跨库结果不会混进同一个排名里；需要跨库时客户端必须显式多次调用（或 `all_collections=1`，由调用方自己按库分开呈现）。

道理不是"embedding 不够好"，而是召回策略：两个主题的向量在同一空间里都跟查询"有关"，混进同一个 top-k 后用户分不清哪条属于哪本书。分库之后单库召回更准，需要广度时再各库各查一次。
### 3.3 资料（sources）

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/collections/{id}/docs` | `?store=` | `{docs: [{doc_id,kind,slug,title,format,chars,pages,status,line_id,updated_at,duplicate_of?}], total}` |
| GET | `/docs/{doc_id}` | `?store=&collection=&page=&pages=` | 不带 `page`：`{doc_id,slug,title,format,chars,pages,status,body,truncated}`（md 原文，≤12000 字符）。带 `page`：按 `〔p.N〕` 切出连续 `pages`（1..20）页，返回 `{...,page,span,page_available,body,truncated:false}`；页不存在时 `body:""`、`error:"page_not_found"`、`available_pages:[..]`（最多 50 个） |
| POST | `/collections/{id}/upload` | 原始字节；头 `x-kb-filename: <name>`、`?store=` | `{job_id, doc_id, slug, status}` |
| DELETE | `/docs/{doc_id}` | `?store=&collection=` | 移到 `.kb-butler/trash/`，`{doc_id, trashed: true}` |

上传支持 `.md .markdown .txt .pdf`；≤200MB。文件名去扩展名后作为 `slug`，冲突加 `-2`。

面板的「资料」屏只用 `/collections/{id}/docs` 做文件管理，读原文一律带 `page=`，不整篇拉取。

### 3.3.1 对话页集成（P16-UI，Host 侧聚合）

面板与对话页共用同一套 `/api/knowledge-butler` 前缀；下面两条只有 Host 实现（不是 daemon 路由）。

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/session/{sessionId}/state` | `?store=&collection=` | 见下 |
| GET | `/session/{sessionId}/message/{messageId}` | — | `{role:"assistant", at, text}`；取不到 → 404 `not_found` |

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
  "activity": {"searches": 3, "cites": 2, "turn": 7},
  "daemon": {"state": "ready", "degraded": []}
}
```

`activity` 是本会话本轮的工具调用计数（`kb_search` 记 searches、引用数记 cites，换轮归零），
用来决定 turn 尾要不要提示「值得留成笔记吗」——纯规则判断，不额外调模型。

`message` 的正文由 Host 按 `messageId` 取：先问会话服务，取不到再扫
`~/.dsh/sessions/**/session.v4.jsonl.zstd`（多帧 zstd）；最坏情况约 0.3s，命中后缓存。

### 3.4 笔记

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/collections/{id}/notes` | `?store=&line=&type=&q=` | `{notes: [{note_id,slug,title,line,type,tags,rev,dedupe_key,created_at,updated_at}], total}` |
| GET | `/notes/{id}` | `?store=&collection=` | `{note_id,slug,title,body,frontmatter,rev,created_at,updated_at,path}` |
| POST | `/collections/{id}/notes` | `{store?, title, body?, type?, line?, tags?, dedupe_key?}` | `{note_id,slug,title,rev,duplicate_of}` |
| PATCH | `/notes/{id}` | `{store?, body, base_rev}` | `{note_id,rev}`；`base_rev` 不匹配 → 409 `conflict` |

**`dedupe_key`（幂等键，可选）**：≤128 字符。同一个 key 重复 POST 不会写第二份笔记，直接返回
`{note_id, duplicate_of: true, rev}`（第一次是 `duplicate_of: false`）。面板的「存笔记」按钮用
`msg-<sessionId|messageId|collection 的 fnv 哈希>` 做键，所以同一段回答点两次也只有一条；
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
              "snippet":"...","citation":"[[C011#p49]]","truncated":false}]
}}
```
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
| `offset` | `book + delta` |
| `spread` | 一页扫了两页：`ceil(book/2)`（`pdf_pages ≈ book_pages×2` 时）；若 PDF 页数与书页跨度一致则按 `same` |

`meta.pdf.book_to_pdf` 存在时**优先**用它：这本书是分段偏移（`pdf 8-18: book = pdf - 7; pdf 19-...: book = pdf - 9`）时没有常数可算，只能逐页映射。OCR 跑完也会写这张表——`server/ocr/run.py` 对全书做「步长 + 截距」的贪心分段拟合（跨页扫描 step=2），`page_offset` 形如 `pdf 5-53: book = 2 × pdf - 8；pdf 54-78: book = 2 × pdf - 10；…`。OCR 完成后这份资料的 `format` 会变成 `md`（正文 = `extracted/<slug>.md`），原件仍在 `originals/` 下、`meta.pdf.rel_path` 指向它——与另外 41 本书同构。同一份 PDF（sha256 相同）重跑 OCR 会复用上次的 run 目录（页缓存），只重新组装与索引。`book_to_pdf` 来自 `kb/index/page_map.csv`（`{书页: PDF页}`），`scripts/link-originals.mjs` 关联时一并写入；查不到该页就返回 `pdf_page: null`，不猜。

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
| GET | `/collections/{c}/catalogue` | `?store=&name=00_INDEX.md` | 纯 Markdown（`text/markdown; charset=utf-8`），形如 `# baroque · 资料总索引` + 书目表 + 谱例锚点索引 |
| POST | `/collections/{c}/catalogue` | `{store?}` | `{counts:{sources,anchors,pages}, files:{index,sources,anchors,page_map}, indexed:{doc_id,slug,chunks}}`——生成 `catalogue/{00_INDEX.md,sources.json,anchors.jsonl,page_map.csv}`，并把 `00_INDEX.md` 注册成 slug=`catalogue` 的资料参与检索（否则总索引搜不到） |
| GET | 任一 | `/anchors?store=&collection=&doc=&q=` | `{anchors:[...],total}`：谱例锚点（`🎼` 行）跨书检索 |

### 3.10 存储与维护

| 方法 | 路径 | 入参 | 返回 |
|---|---|---|---|
| GET | `/storage` | `?store=` | `{originals,sources,notes,progress,catalogue,index,ocr,trash,total}`（字节） |
| POST | `/storage/prune` | `{store?, keep_ocr?: bool, dry_run?: bool}` | `{removed:[{path,bytes,reason}], freed, kept}`；顺序是 `trash` 超 14 天 → OCR 中间图 → 逐页渲染缓存。**绝不删** `originals/`、`sources/`、`notes/`、`index.sqlite` |
| DELETE | `/collections/{id}` | `?store=` | `{collection_id, trashed_to, remaining}`；整个库目录移入 `.kb-butler/trash/`，同时摘掉 `collection.json` 里的登记。最后一个库不许删（400 `bad_request`） |

## 4. 前端 → Host 路径对照

Client 只调 `/api/knowledge-butler/` + 上述路径（不加别的前缀）。Host 收到后去掉 `/api/knowledge-butler` 前缀、补 `x-kb-key`、原样转发到 daemon 的 `http://127.0.0.1:<port><path>`，返回 daemon 的状态码与 body。

Host 额外提供几个只在 Host 侧完成的端点：
- `GET  /api/knowledge-butler/health` — 代理 daemon；daemon 不可用时返回 `{ok:true,data:{daemon_state:"down", ...}}` 而不是 5xx，让 UI 能显示"启动中"。
- `POST /api/knowledge-butler/admin/key` — host 用 `ctx.credentials.resolve()` 重读 key，再带头发给 daemon；不接收 body，不回显 key。
- `GET|POST|DELETE /api/knowledge-butler/credential` — 读/写/删 `SILICONFLOW_API_KEY`。GET 只回 `{configured, masked}`（掩码形如 `sk-••••t7aw`），永不回明文。写走 `ctx.credentials.set`，随后 `POST /admin/key` 推给 daemon。
- `POST /api/knowledge-butler/pick-dir` `{prompt?}` → `{path}` — 调系统目录选择框（macOS 用 `osascript` 的 `choose folder`）。面板拿不到网页文件选择框的绝对路径，所以新建/加入/重新定位仓库都由 Host 代选。用户取消 → `409 cancelled`；系统不支持 → `501 picker_unavailable`（前端改为手输路径）。
- `GET  /api/knowledge-butler/ping` — 插件版本、运行时目录、python 路径、daemon `{port,pid,version,started_at,ours}` 与 `alive`。只允许 GET（其它方法 405）。
- `GET|POST /api/knowledge-butler/settings` — agent 集成开关，落在 `<runtime>/settings.json`（0600）：`{agentTools, agentPrompt, agentAutoAttach, noteSuggest}`。POST 只接受这四个布尔键（其它键忽略，全空 → 400）。这是**全局**开关：关掉 `agentTools` 后所有会话都不再注册 `kb_*` 工具，关掉 `agentPrompt` 则不再往系统提示里插知识库段落。

要点：`credentials` 必须出现在 Host 插件的 `inject` 里（`export const inject = ['webServer','credentials']`）。Cordis 的服务代理对未声明的服务直接抛 `cannot get property "credentials" without inject`，会让设置页整块 500。

## 5. MCP 工具 → daemon 映射

| MCP 工具 | daemon |
|---|---|
| `kb_list` | `GET /stores` + `GET /stores/{id}/collections` |
| `kb_search` | `GET /collections/{id}/search` |
| `kb_get` | `GET /docs/{doc_id}`（按 page/pages 截取；`chunk_id` 走 `/chunks/{id}`） |
| `kb_outline` | `GET /collections/{id}/outline` |
| `kb_note_list` | `GET /collections/{id}/notes` |
| `kb_note_sample` | `GET /collections/{id}/notes?q=` |
| `kb_progress_list` | `GET /collections/{id}/lines` |
| `kb_progress_get` | `GET /lines/{id}` |
| `kb_stats` | `GET /stores` + collections 摘要 |
| `kb_note_create` | `POST /collections/{id}/notes` |
| `kb_note_append` | `GET /notes/{id}` + `PATCH /notes/{id}`（base_rev=读到的 rev） |
| `kb_capture` | `POST /collections/{id}/notes`（type=answer，正文含问题/回答/引用/生成时间） |
| `kb_session_log` | `POST /collections/{id}/notes`（type=session，line 必填） |
| `kb_progress_update` | `PATCH /lines/{id}` |
| `kb_line_create` | `POST /collections/{id}/lines` |

补充端点（MCP 需要）：`GET /chunks/{chunk_id}?store=&collection=`、`POST /collections/{id}/lines {store?, title, goal?, collection?, status?}`。

实现注记（与计划 §7 对齐，覆盖此前草稿口径）：

- `kb_capture` 写 `type=answer` 而不是 `speculation`：计划 §7.1/§7.3 把「整理一次问答」定义为 answer，草稿表里的 speculation 是笔误。
- `kb_note_create` / `kb_capture` / `kb_session_log` 的 `sources` 不在 `POST /collections/{id}/notes` 契约字段里，写工具会把它们落到正文末尾的「## 引用」小节，并原样回显。
- 资料 `status` 取值以 daemon 为准：`queued | indexing | done | needs_ocr | error | missing`。

## 6. 时间与编码

- 时间：ISO-8601 带本地时区偏移，例如 `2026-11-27T19:44:08+08:00`。
- 所有读写 UTF-8；HTTP 响应 `content-type: application/json; charset=utf-8`。
- 大正文（笔记 body / 资料 body）在响应里超 `max_chars` 就截断并给 `truncated: true`。
