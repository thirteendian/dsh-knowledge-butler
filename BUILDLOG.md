# 构建记录

按 `KB_PLATFORM_PLAN.md` §14 的阶段记。每条只写「做了什么 / 怎么验证的 / 和计划哪里不一样」。

---

## 2026-11-30 · 单条笔记删除入口与级联清理

**做**
- `client/src/30-data.js`：笔记阅读态增加「删除」按钮 + 危险确认框；调用 `DELETE /notes/{id}`，带当前 `base_rev`；成功后清空选中/详情并刷新列表，409 冲突提示后重载最新版本。
- `server/kb/global_notes.py:delete_note`：删除时先用同一事务清掉其他笔记 `note_link` 里指向它的 `dst_note_id`，再级联删除 doc/chunk/vec/note/note_source/claim 投影；文件已先移入回收站，数据库删除失败会尝试移回原路径。
- 明确没有「笔记 catalogue」：`catalogue_notes` 是 `collection.json` 里人工维护的资料边界文案，不来自笔记表；删除笔记不影响 `catalogue/00_INDEX.md`。

**验证**
- `tests/notes_eval.py` 新增 `test_delete_removes_chunks_vectors_and_inbound_links`：断言 doc/chunk/vec/note/note_source/FTS 清零、反向链接变 `exists:false`、文件进 trash。
- `tests/e2e.py` 新增 `DELETE notes/{id}` 与删除后 404 断言；**86/0**。
- `notes_eval` 11、`global_notes` 2、`mcp_selftest` 18、`client.mjs` 22 通过；`npm run build` 通过（`client/index.js` 610.5 KB）。

**偏离**
- 未做批量删除/回收站恢复 UI；单条删除只放在阅读态，避免列表误触。
- `embed_cache` 是内容寻址缓存，删除笔记后保留，不参与检索/向量统计。

---

## 2026-11-30 · 重开阶段 2 的「增量轮次」与上一轮交接

**做**
- 诊断 `session-752265e2-2175-4800-a409-2335476e4fd1`：重开后 114 次工具调用、18 本重新 verify、0 fix、0 archive，最终仍是 1 归档 / 18 park，和第一轮结论一致。原因不是模型懒，而是 `reopen_stage2` 只清了 `verify/release`、把 parked 改回 `ocr_done`，没有留下上一轮的 park 原因、finding、QA、fix 数，提示词也仍是「逐本 ocr_done」的通用版本。
- `server/kb/batches.py`：批次新增 `stage2_round`；`park()` 记 `park_round`；`reopen_stage2()` 递增轮次，把上一轮结论存进 `book.previous_round`（`round/park_reason/parked_at/verify/release/fixes_count/qa`），标 `reopened_round`，清当前 `verify/release/park_reason/parked_at` 与 `stage2_session_id`；事件记 `round/reopened`；旧批次按历史 `stage2-reopen` 事件数补轮次，避免把已经重开过的批次又标成第 2 轮。
- `review()` 返回 `previous_round`/`reopened_round`，`batch_info` 随书字段自动带出。
- `src/host/ocr-worker.js`：`stage2Prompt` 第 2 轮起生成「第 N 轮（重开复核，不是从零开始）」+「上一轮交接」逐本列出 fix/QA/findings/park_reason，并加增量规则：只处理 `reopened_round === stage2_round` 的书、继承 A/B/C/D 结论、先判断 finding 是否仍存在、`carried_over:` park、`release_ready:` 交人放行。
- `docs/API.md` 重开路由与 review 返回、`docs/PLAN-P22-OCR-WORKER.md` 重开语义同步。

**验证**
- `tests/ocr_batches.py` 新增轮次、`previous_round`、review 交接、事件 round 断言；**94/0**。
- `tests/ocr_host.mjs` 新增第 2 轮 prompt 断言（上一轮交接、`carried_over`、`release_ready`、只处理 reopened）；**9 项通过**。
- `node --check src/host/ocr-worker.js` 通过。
- 全量回归：`ocr_core` 267/0、`ocr_batches` 94/0、`ocr_worker` 38/0、`mcp_selftest` 18 OK、MCP `--selftest` 8/8、`ocr_host` 9、`host` 45/45、`client` 22/0、`reader` 14/0、`e2e` 86/86、`build-client --check` 610.5 KB sha256 `61dc58ef830f…`、`check-pack` 1220076 B/136 文件、`check-paths` 4 处。

**偏离**
- 只保留最近一次重开的 `previous_round`，更早轮次靠批次事件审计，没有做完整轮次历史表。
- 尚未在真实 DSH 里重开 `b-20261130125432-ec5b53` 验证新会话是否真的减少重复 verify、产生 `carried_over` 与 `release_ready`。

---

## 2026-11-30 · 笔记 P0–P3（检索、写入、链接、claim）

**做**
- P0：`note_text.query_terms` 中文 bigram，检索不再按词 `LIMIT 40`；`chunk.uid` 用内容指纹生成 `ck_` 稳定引用；`PATCH /notes/{id}` 支持 title/tags/type/sources/status；`note_source` + `GET /notes/by-source` 做 source→notes 反查；读/检索/reset 统一 `GlobalNotes._lock`。
- P1：`_vector_scores` 优先 numpy；每个笔记插入 title+tags 的 head chunk；删除进 trash 并可 restore；`POST /notes/import` dry-run；host/MCP 增加 append/patch/delete；`GET /notes/resolve`；`rebuild(vectors=false)` 只重建投影。
- P2：`note_link` 投影、backlinks、`expand_links=1` 一跳扩展；`status` 生命周期与默认过滤。
- P3：`claim`/`claim_evidence`/`slot`，唯一键 `UNIQUE(domain,slot,object,polarity)`，`valid_from/valid_to/recorded_at` 双时间，`domain` 进入唯一键避免跨主题冲突。

**验证**
- `tests/notes_eval.py` 10 项、`note_text.py` 43、`note_links.py` 31、`note_claims.py` 7、`global_notes.py` 2、`e2e.py` 84、`mcp_selftest.py` 18、`host.mjs` 45、`client.mjs` 22、`jobs_quota.py` 107 全绿；`npm run build` 通过。

**偏离**
- `rebuild(vectors=false)` 仍是同步投影重建，向量补算没有独立 jobs；`import` 只接受 daemon 可读路径，没有允许根目录白名单。

---

## P0 · 骨架 + 契约

**做**
- 定下三层结构：Host 插件（`index.js`）— Client 插件（`client/index.js`）— daemon（`server/butlerd.py`），MCP 桥只做协议翻译。理由写在 `docs/ARCHITECTURE.md`。
- 把 daemon ↔ Host ↔ Client ↔ MCP 的所有端点、信封、错误码固化成 `docs/API.md`。后续所有代码以它为准，不以计划文字为准。
- `package.json`（`@local/dsh-knowledge-butler`，`dsh.bundle.patch` + `dsh.client{platform:web}`）、`cordis.patch.yml`（本插件 + `kb` MCP 两条 insert）。
- Host 侧 `index.js`：`ctx.webServer.register({kind:'prefix', path:'/api/knowledge-butler'})` 一条前缀路由；`ensureDaemon()` 单飞启动 + 每 10s 探活；`/credential` 与 `/admin/key` 两条只有 Host 能做的小路由；卸载只 SIGTERM 自己拉起来的那个 pid。
- 前端构建：`scripts/build-client.mjs` 把 `client/src/*.js` 顺序拼成单个 `window.__ModuleLoader__.load(...)` 模块，CSS 内联进 `var __KB_CSS__`，缺文件时用占位实现（允许分片并行开发）。

**验证**
- `node --input-type=module -e "import('./index.js')"` → 导出 `apply/inject/name` 正确。
- `node scripts/build-client.mjs && node --check client/index.js` → 语法通过（占位实现时 38.6 KB）。

**偏离**
- 插件目录用用户给的 `/Users/yuxuan/Project/dsh-knowledge-butler`（计划写的是 `~/Documents/...`）。
- 默认仓库改 `~/KnowledgeButler`：这台机器 `~/Documents` 带 iCloud 痕迹，把 WAL SQLite 和大量切块文件放进去会被反复同步。
- MCP 不用 `mcp` Python SDK，手写 JSON-RPC（见 ARCHITECTURE §3）。

---

## P1 · 共享前端层

**做**
- `client/src/20-common.js`：`KBApi`（同源 fetch + `{ok,data}` 信封解包成带 `.code` 的 Error，支持 Blob/ArrayBuffer 原始字节上传）与 `KBUI`（Btn/Input/Textarea/Select/Switch/Field/Card/Section/Empty/Loading/ErrorBox/Modal/Confirm/Tabs/Tag/KV/StatusDot/notify/fmtTime/useAsync/Icon…）。
- `client/src/20-common.css`：`--kb-*` 局部变量一律映射到真实 DSH 令牌（`--dsw-alias-label-primary`、`--dsw-alias-bg-layer-1`、`--dsw-alias-border-l1` …）并带浅色兜底；同时把 GitHub 风格的 Markdown 排版（`.kb-md`）一次写完，视图层不再重复定义。
- 图标：20×20 线性书本，`stroke="currentColor"`，与 `icon.svg` 同源。

**验证**
- 构建后 `node --check` 通过；`KBUI`/`KBApi` 均挂在 factory 作用域内、无 import/export。

**教训**
- 一开始给视图层的令牌名（`--dsw-alias-text-1` / `bg-1` / `border-1`）在真实主题里**不存在**，是从别的插件里猜的；后来 grep 已安装插件的 CSS 才拿到真实清单并全部改回。

---

## P2 · 摄入与索引（daemon）

**做**
- `server/butlerd.py` + `server/kb/`：store/collection 注册与目录校验（700/600、拒绝 `..`/绝对路径/符号链接逃逸）、md/txt/pdf 摄入、按页切块（≤1800 字整页，超长 900–1400 字并保留页码）、FTS5(unicode61) + trigram 双索引与触发器、embedding/rerank 客户端（超时/429 退避）、学习线与笔记的 rev 并发保护、回收站、audit.log（不含正文与密钥）。
- 无密钥时自动降级：`degraded:["no-embedding"]`，只走 FTS，不报错。

**验证**
- `tests/e2e.py` 28 项全通过；真实语料 41 本书 + 2 篇笔记导入后 `kb_stats` 报 `docs 41 / notes 2 / lines 1`、`index_status ok`。
- `kb_search` 检索 "seventh prepared on the bass" 返回 4 条带 `[[slug#pN]]` 的真实引用（charpentier_treatise_2020#p72、partimento_art#p126…），无命中时 `no_match` 而不是编造。

**偏离**
- 摄入是同步完成的（job 立刻 `done`），没有真正排队；单写者语义更简单，接口形状保持一致。
- 鉴权失败用 403 + `missing_credentials`（错误码集合里没有 `unauthorized`）。

---

## P3 · MCP 桥

**做**
- `server/mcp_server.py`：零依赖 JSON-RPC 2.0（换行分隔），`initialize` 原样回显客户端 `protocolVersion`，15 个 `kb_*` 工具，错误一律 `isError` 而进程不崩；只在 `KB_ALLOW_SPAWN=1` 时自拉 daemon。
- `--selftest` 5 项（握手 / 工具数 / kb_list / kb_search / kb_stats）。

**验证**
- 手写握手在 `2025-06-18` 与 `2026-07-28` 两个协议版本下都通过；`tools/list` 返回 15 个工具。
- `tests/mcp_selftest.py` 4 个用例全绿；DSH 里 `mcp__kb__*` 已可用，`mcp__kb__kb_list`、`mcp__kb__kb_stats`、`mcp__kb__kb_search` 都返回真实数据。

**偏离/坑**
- **不要把 `${credential:SILICONFLOW_API_KEY}` 写进 MCP 的 env**：`expandTemplates` 在凭据未设置时直接抛 `MissingTemplateValue`，配合 `failOnStartupError:false` 就是把整个 server 静默做成死连接（连无密钥的关键词检索也一起没了）。改成 Host 解析密钥后推给 daemon（`/admin/key`），MCP 只读 `KB_RUNTIME_DIR`。

---

## P4 · Host 层

**做**
- `index.js`：解析凭据（30s 缓存 + 只回掩码）、守护 butlerd（`--port 0` 让内核挑端口，读 `runtime.json`）、把 `/api/knowledge-butler/*` 原样代理并注入 `Bearer` 与 `x-kb-key`、10s 健康轮询、`/ping` `/credential` `/admin/key` 三条 Host 专属接口。
- 生命周期用 `ctx.effect()` 注册，禁用/热更新时才真的释放路由与 daemon。

**验证**
- `node tests/host.mjs` 17 项全通过（含上传→轮询→检索引用、密钥只回掩码、`dispose()` 只停自己拉起的 pid）。
- 真实 DSH 里 `GET /api/knowledge-butler/ping` 与 `/health` 正常，daemon 由 Host 拉起并保活。

**坑**
- `PLUGIN_ROOT` 一开始多 `path.resolve(..., '..')` 了一层，daemon 路径变成 `~/Project/server/butlerd.py`，503 `daemon_down`。
- 直接把清理函数 `return` 给 `apply()` 不会被采用：禁用后路由没释放，重新启用就撞 `duplicate prefix route`。必须 `ctx.effect(() => {...; return dispose })`。
- 固定端口 8765 会和别的实例撞车，改用 `--port 0`。

---

## P5 · 面板外壳与视图

**做**
- `client/src/40-shell.js`：壳层（图标栏 + 侧栏导航 + 52px 顶栏 + 内容区 max-width 1040）、概览、设置（仓库/密钥/模型/维护）。
- `client/src/30-data.js`：资料（列表、拖拽上传、正文阅读、页码跳转、引用跳转、删除确认）、笔记（过滤、阅读、编辑+预览、409 冲突保留草稿）、学习线（无伪百分比）、全局搜索。
- `client/src/10-markdown.js`：自写 GFM 渲染器（无第三方依赖），原始 HTML 全部转义，链接白名单，`[[slug#pN]]`/`[[note_id]]`/`〔p.N〕` 三种引用扩展。

**验证**
- 预览台（`scripts/dev/preview.mjs`）四个视图逐屏检查；`/md` 页面光/暗两套主题与 VSCode/GitHub 观感一致（标题下边框、表格斑马、代码块、任务清单、行内代码）。
- 渲染器 35 项用例：嵌套列表、松散列表、`<ol start>`、删除线、自动链接、围栏代码、表格转义管道、脚本/事件属性转义、`javascript:` 链接丢弃等。

**偏离**
- 没有第三方 sanitizer：先把所有 HTML 转义、再只放行自生成的标签与白名单协议，等价但更可控。

---

## P6 · 上传 / PDF / 多仓库

- 上传走原始字节 + `x-kb-filename`，代理不再缓冲整个文件；daemon 侧支持 chunked 请求体（Host 代理是流式的，不带 `Content-Length`）。
- PDF 用 PyMuPDF 逐页抽取，页面标记统一成 `〔p.N〕`；无文本层的扫描件标 `needs_ocr`，不生成空 chunk、不假装成功。
- 多仓库：注册表 `~/.dsh/knowledge-butler/registry.json`，同一 store_id 出现在两个路径会给「移动/副本」提示。

---

## P7 · 迁移与验收

- `scripts/import.mjs` 把 `partimento_kb/kb/books` 的 41 本书与 `Note/Partimento` 的 2 篇笔记导入默认仓库 `~/KnowledgeButler`（collection `baroque`），原件只读、不移动不删除。
- 验收：`kb_stats` 显示 41/2/1、`kb_search` 返回可复核引用、面板五个页面渲染正常、MCP 15 个工具在线、`bash scripts/selftest.sh` 与 `node tests/host.mjs` 全绿。

## P12–P16 · 用户第五轮：核对原文、OCR、挂进每个 agent

用户这轮提了七件事（a–g）。核心是三条：**引用要能落到 PDF 的某一页**、**任务离开页面也要继续**、**知识管家要长在每个 agent 身上**。

**P12 · 内嵌阅读器**

`client/src/45-reader.js`（684 行）+ `45-reader.css`（379 行），挂在 `shell.overlay` 上——所以面板关着也能开。

- 整本模式：`iframe` 直接指向 `/docs/{id}/pdf#page=N&view=FitH`，用浏览器自带的 PDF 引擎。滚动、缩放、选中文字都是原生的，比自绘靠谱得多。
- 逐页模式：`/docs/{id}/page.png?n=`，`iframe` 被 CSP 拦下时的手动兜底；失败态给「重试」，不静默空白。
- 「在 Skim 中打开」：`osascript` 里 `set current page` 是真能跳页的（`SKIMGoTo`），实测退出码 0。
- 引用即入口：`App` 里捕获阶段监听 `.kb-cite` 的点击，解析 `slug#p49` → 查 docs 拿 doc_id → 开阅读器。**踩坑**：这段 `useEffect` 原来写在 `var selectedCollectionId` 声明之前，`var` 提升让依赖永远是 `[undefined, undefined]`，闭包锁死在首帧，请求打成了 `/collections//docs`。把它整段挪到 `collectionId` 解析之后才正常。

服务端配套（`httpd.py` + `service.py`）：`RawResponse` 支持二进制与文件分块读、`_parse_range` 支持单段 Range（越界按 RFC 7233 忽略而不是 416，因为契约错误码里没有 416）、`/docs/{id}/pdf|pdfinfo|page.png`、`/open-external`。

**P13 · PDF 入库与 catalogue**

- 上传 PDF 不再写进 `sources/`，而是 `originals/`（`pdflink.ingest_pdf`），`meta.pdf` 记 `{rel_path,pages,spread,page_offset}`。42 本原件全复制进来大约 3.2GB，`quota` 永远不会清它。
- `pdflink.book_page_to_pdf()` 处理三种页码关系：`same`（书页=PDF 页）、`offset`（常数偏移）、`spread`（一页扫了左右两页 → `ceil(book/2)`）。判不出来的返回 `None`，然后拒绝跳页而不是瞎猜。
- `catalogue.py` 生成 `catalogue/{00_INDEX.md,sources.json,anchors.jsonl,page_map.csv}`，并且把 `00_INDEX.md` 注册成 slug=`catalogue` 的资料——**总索引本身也要能搜到**，否则 agent 永远不知道有这本总目录。
- 新 `DELETE /collections/{id}`：整库移到 `.kb-butler/trash/`，同时摘掉登记。最后一个库不许删。

**P14 · 任务落盘、配额、向量指纹**

- `jobs.py` 把任务状态写到 `<runtime>/jobs/`（200ms 去抖合并落盘）；daemon 重启后 `load_pending()` 把上次没跑完的标成 `interrupted` + `resumable`，面板能看见可续跑的任务而不是凭空消失。
- `quota.py`：`usage()` 分 `originals/sources/notes/progress/catalogue/index/ocr/trash`；`prune()` 按 trash 超 14 天 → OCR 中间图 → 逐页渲染缓存的顺序清，**永不**碰原件、md、笔记、索引。
- `vec` 表加 `model TEXT`，`vector_stats()` 返回 `{count, chunk_total, dims, models, status}`，`status` 多了 `model_mismatch`——换过 embedding 模型但没重建时，向量数量看着「齐」其实全废，只有记着 model 才认得出来。

**P15 · OCR**

`server/ocr/`（`profile/engines/page_cache/run/qa` + vendor 进来的 `baseline/`：`kbgen.py`、`deep_ocr.py`、`frbc.py`、`compendium.py`、`probe_page_nums.py`、`vision_ocr`）。流水线照 `partimento_kb/docs/OCR_TO_MD_SOP.md` 的 P0–P8：清点 → 抽页（文本层干净用 PyMuPDF，否则 Apple Vision / Tesseract）→ 页码映射 → 版面重建 → 组稿（8 字段 frontmatter + `〔p.N〕` + `🎼` 锚点行）→ QA 六项。

三个契约不一致，都是我这边接错，记下来免得再踩：

1. `Run.prepare()` 返回的是**包装**（`{plan, profile, inventory, engine}`），plan 在 `.plan` 里；直接把返回值当 plan 传下去会报 `bad_engine`。
2. `Run.batch()` 的 `on_progress` 回调是**每页的统计 dict**，不是 `(done, total, msg)`。
3. OCR 跑完不等于能搜：必须把组稿的 md 写回 `extracted/<slug>.md` 并重切块（`ingest.apply_extracted`），否则资料还是上传时那份文本层。

**P16 · agent 集成**

- `src/host/agent.js`：`systemPrompt.section()` 插一段「什么时候该查库」的提示；`tools.register()` 注册 `kb_search / kb_get / kb_jump / kb_note_save` 四个工具。两者都受设置开关约束（`tools.register` 的 `when` 选项让工具按会话出现/消失）。
- `src/host/settings.js`：全局开关落在 `<runtime>/settings.json`（0600），**不写** profile 的 `cordis.patch.yml`。
- 面板「设置 → Agent 集成」三个开关，改完立刻生效（工具与提示都随开关上下）。
- 服务访问一律走 `ctx.get(name)` 包 try/catch：Cordis 对未声明的服务直接抛 `cannot get property "x" without inject`，旧版 DSH 缺服务时应当只丢 agent 集成，而不是整个插件 500。

**顺带修掉的一个真 bug（keep-alive 污染）**

经 Host 代理 `POST /collections/{c}/catalogue`（带 body）会报 `Parse Error: Expected HTTP/, RTSP/ or ICE/`。根因不在前端：代理转发用的是 chunked（没有 `Content-Length`），而这条路由的处理器不读 body，剩下的 chunk 分块被 `BaseHTTPRequestHandler` 当成下一个请求行，回了一个 400 HTML——Node 的 HTTP 客户端读到第二个「响应」就抛。

修法：`_read_body` / `_read_chunked` 成功后置 `_body_read = True`，`_handle` 开头重置，`finally` 里若发现没读过体又声明了体，就 `close_connection = True`。`tests/e2e.py` 的 `[http 细节]` 段用裸 socket 断言「一次请求只回一个 `HTTP/1.1`」把它钉住了。

**验证**

- `python3 tests/e2e.py` → **66/66**（新增 PDF 全链路、catalogue、OCR 写回、HTTP 细节、删资料库）。
- `node tests/host.mjs` → **21/21**（新增 `/settings` 读写、agent 层注册 1 个提示段 + 4 个工具、`when()` 随开关翻转）。
- `node tests/client.mjs` → 6/6；MCP `5/5 PASS`；`npm run build` → 356.3 KB（6 个 JS 片段 / 4 个 CSS）。
- 真机：上传 PDF → `/pdf` 200 `application/pdf` + `Accept-Ranges`、Range 206 `Content-Range`、`/page.png?n=2` PNG + `X-KB-Pdf-Page`；OCR 3 页 PDF → job `3/3 done` → `applied {chunks:4, embedded:true}` + QA 全过。
- 预览台（576×1010）：点笔记里的 `C011#p49` → 覆盖层打开、页码框 `49`、`共 527 页`，浏览器原生 PDF 引擎渲染出真书第 49 页（EX. 2.14 那张谱例）。

## P20 · OCR 进度可见性 + 页码映射重做（用户第八轮）

**背景**：用户自己上传了一本 164 页的扫描书（C.P.E. Bach, *Essay*），点了 OCR 之后切走再回来，进度不见了；同时 OCR 跑完得到的页标是 `223…1901` 这种显然是噪声的数字，等于引用全部指错页。

**做（客户端，`client/src/30-data.js` + `.css`）**
- OCR 进度原来是 `Sources` 组件的局部 state，切视图/关面板/刷新就丢。改成模块级 `OcrJobs`：`jobs` 表 + 订阅 + 单一 900ms 轮询器（网络失败 2500ms 重试、条目不清空），`restore()` 用 `GET /jobs?state=running,queued&kind=ocr` 按 `meta.doc_id` 把还在跑的任务捡回来；`useOcrJobs()` 供组件订阅。行内徽标 `OCR 86/514`、`已存/已索引` 状态不变。
- `scripts/dev/preview.mjs`：OCR mock 拉长到 30 tick（≈27s），`/jobs` 列表带上 OCR 条目 —— 浏览器里「启动 → 整页 reload → 回资料页仍显示 `OCR 86/514`」验证通过。

**做（daemon）**
- `service.start_ocr` 去重：已有 `kind=ocr` 且 `meta.doc_id` 相同的运行中任务时，直接返回它的 `job_id` + `deduped:true`（用户那本书实际被点了两次，两个线程同时写同一份 `extracted/*.md`）。
- **页码映射重写（`server/ocr/run.py::_build_page_map`）**：原来逐页挑「最靠下的候选」，噪声一旦被选中就串味。改为**贪心分段拟合**：在剩余页面里找支持度最高的「步长 + 截距」直线（普通扫描 step=1，跨页扫描一页含左右两面 step=2），摘掉它覆盖的页，再拟合下一段；同一步长下 `|Δb| ≤ 1` 视为同一张纸的奇偶两种写法合并，最后压平重叠区间、同段内强制严格递增。这本书实测出 3 段：`pdf 5-53: book = 2×pdf − 8`、`pdf 54-78: book = 2×pdf − 10`、`pdf 79-164: book = 2×pdf + 116` —— 与 `page_map.csv` 抽页核对一致（p50→92、p60→110、p97→310）。
- `_offset_text()` 改成按分段输出（`pdf 5-53: book = 2 × pdf - 8；…`）。
- **写回前修 frontmatter（`server/kb/service.py::_fix_ocr_markdown`）**：OCR 猜出来的书名/slug 会覆盖资料的（真实案例：`book: "trueArt"`、`year: 2016`），改为一律用 doc 自己的 title/slug/source_pdf，`book_pages`/`pdf_pages`/`page_offset` 用本次拟合结果；顺手清掉识别噪声里的 NUL 等控制字符。
- **PDF 关联不再丢（同一处）**：`apply_extracted` 之前只写 `extracted`/`ocr`/`frontmatter`/`anchors`，把 `meta["pdf"]` 覆盖没了 → OCR 之后点引用打不开 PDF、也不能再 OCR。现在把原 `meta["pdf"]` 合并回去，并写入本次的 `book_to_pdf`、`book_pages`、`page_offset`。
- **OCR 之后和其他 41 本书完全同构（用户 m05847 指出）**：`apply_extracted` 的 UPDATE 增加 `format='md'`（资料库列表里显示 MD，不再是 PDF），`start_ocr` 把 `meta["pdf"].source_path` 归一化成仓库内相对路径 `originals/…`（原件仍留在 `originals/` 供核对，点引用照样跳页）。实测：`format: md`、`rel_path: extracted/…md`、`meta.pdf.rel_path: originals/…pdf`、`external: false`、`book_to_pdf` 160 条。
- **重跑复用页缓存**：`_ocr_run_dir(col, doc_id, pdf_sha)` 先按 PDF sha256 找同一 doc 跑过的目录，命中就复用（页缓存/plan/page_map 都在里面）——同一本书重跑从 **4 分钟降到 1 秒**（164/164，只重组装 + 重建块 + 向量命中 embed_cache）。
- **BUG（已修）**：`start_ocr` 里 `with open(path, "rb") as handle:` 覆盖了 jobs 传进来的任务句柄 `handle`，首次重跑直接 `AttributeError: '_io.BufferedReader' object has no attribute 'update'`；改名 `pdf_file`。
- **QA（`server/ocr/qa.py`）**：`page_monotonic` 现在按分段的 step 判步长（跨页扫描 +2 是正常的），未知页标 `〔p.??/pdf.N〕` 与已知页标按出现顺序统一编号（原来两遍扫描把它们排到文末，导致按页码对齐 `page_map` 全错位）。

**验证**
- 真机重跑这本书：job `164/164 done`，`pdfinfo?page=92` → `pdf_page 50`，`GET /page.png?n=92` 渲染出的正是书页 92/93（肉眼核对含 Figure 77–79）。
- `qa`：页数守恒 164/164 ✓、页码单调 ✓、异常字符 0.03% ✓；引用解析 7.28%、锚点密度 27/316、噪声 24 行 → `passed:false`（题注抓取偏弱，下一步做）。
- 测试：`python3 tests/e2e.py` 70/70（新增「重复触发 OCR 不会起第二个任务」）、`node tests/host.mjs` 28/28、`node tests/client.mjs` 6/6；构建 393.9 KB。

## 待办

---

## P8 · 用户第一轮反馈

**问题**
1. 设置页填密钥整块报 `cannot get property "credentials" without inject`。
2. 不同主题的资料库担心被混在一起召回。
3. 面板里没有新建资料库、迁移仓库位置的入口。
4. 新建仓库要能调系统目录选择框。
5. 资料页点开看正文没有意义，要的是文件管理列表。

**做**
- `index.js`：`inject` 从 `['webServer']` 改成 `['webServer','credentials']`。Cordis 对未声明的服务直接抛错，而 `describeKey()` 当时没有 try/catch，于是整个「密钥」区块 500。另加 `creds()` 兜底（服务缺失时返回 null，不炸面板）。
- `index.js`：新增 `POST /pick-dir`，macOS 走 `osascript` 的 `choose folder`，取消返回 409 `cancelled`，非 macOS 返回 501 `picker_unavailable` 让用户手输。
- `server/kb/service.py` + `httpd.py`：`GET /docs/{id}` 支持 `page`/`pages`，按 `〔p.N〕` 切页；越界返回 `page_not_found` 与可用页号，不再整篇返回 12000 字。
- `server/kb/service.py`：`relocate_store` 从「只改登记」改成真正 `shutil.move` 目录，用 `realpath` 比较（macOS `/var`→`/private/var`），同 store 只改登记，别的仓库/非空目录拒绝。
- 面板（`client/src/30-data.js`）：资料页改成纯管理列表（标题/Slug/格式/页数/字符/状态/更新时间/删除 + 统计行），删掉正文阅读区与页码跳转；正文改到 `DocPreview` 弹层，只服务搜索「查看原文」和引用跳转。
- 面板（`client/src/40-shell.js`）：设置页新增「资料库」区块（列表 + 新建 + 编辑）；仓库路径输入加「选择目录…」；顶栏资料库下拉末尾加「＋ 新建资料库…」。

**验证**
- `node tests/host.mjs` 17/17、`python3 tests/e2e.py` 39/39、`node tests/client.mjs` 6/6、`server/mcp_server.py --selftest` 5/5。
- e2e 新增两段：同一关键词在 `latin` 能命中、在 `baroque` 命不中（`degraded: no_match`），且两个 collection 各有独立 `index.sqlite`；仓库迁移真搬目录、原路径保留校验。
- 真机：`GET /api/knowledge-butler/credential` 由 500 变成 `{configured:false, writable:true}`；daemon 换成新进程后 `GET /docs/{id}?page=49` 只回该页（`span:1`、`page_available:true`），`?page=999` 返回 `page_not_found` 与可用页号。

**关于「不同资料库不能混检」**
这不是 embedding 的问题，是召回策略：每个 collection 有自己的 SQLite（`chunk` / `chunk_fts` / `chunk_trgm` / `vec` / `embed_cache` 全在库内），一次检索只查一个库；跨库必须显式 `all_collections=1`，且结果按库分开标注。面板顶栏的下拉框就是「只查这一个库」的开关。

## 待办

- 有 `SILICONFLOW_API_KEY` 时跑一次真实 embedding/rerank，并记录 recall@8 / MRR@8 与 p95 延迟。
- 真正的异步摄入队列与 OCR。

## P9 · 用户第二轮反馈（填密钥报错 / 选模型）

**问题**
1. 填了 sk- 密钥后，密钥区块报 `Parse Error: Expected HTTP/, RTSP/ or ICE/`（错误码 `daemon_down`）。
2. 面板里看不到硅基流动的模型列表，也没有分别指定 embedding / reranker 的入口。

**根因**
- 那条 `Parse Error` 不是密钥写错了：密钥其实已经存进 DSH 凭据库（`GET /credential` 当时返回 `configured:true`，`masked: sk-••••wixw`），daemon 也拿到了 key。报错来自 Host 代理：DSH 重启后 `runtime.json` 可能还指着上一个 daemon 用过的端口，Node 的 HTTP 客户端读到非 HTTP 响应就抛这句；旧代码把它直接当 503 `daemon_down` 抛给面板。
- 模型列表则是另一件事：`Provider.models()` 当时是个桩，只回内置两项，且没有任何写入入口。

**做**
- `server/kb/embed.py`：`models(force=False)` 真去 `GET {base_url}/models`（缓存 10 分钟），按 `sub_type` + 模型名归组 embedding / rerank；网络或鉴权失败**不抛错**，退回内置默认两项并标 `degraded:["provider_error"]`。新增 `_get()`、`dim_for(model)`、`probe(embedding, rerank)`。
- `server/kb/service.py`：`provider_models(force)`、`provider_probe(body)`；`patch_collection` 在**换 embedding 模型且没给 dim** 时自动向 provider 探一次真实维度（拿不到就报 `missing_credentials`，消息里写「需要确认维度」）。
- `server/kb/store.py`：collection summary 补 `rerank {model, enabled}`，面板重新进入才能还原已保存的重排设置。
- `server/kb/httpd.py`：`GET /provider/models?force=1`、`POST /provider/probe`。
- `index.js`：代理遇到**传输层错误**（`ECONNREFUSED`/`ECONNRESET`/`Parse Error`/`socket hang up`…）时不再直接报 `daemon_down`，而是 `recoverDaemon()`——确认 pid 确实是 butlerd（`ps -p … -o command=`）后收掉陈旧实例、删 `runtime.json`、重拉一个再重试一次。`setKey` 也改成「密钥存进去就算成功」，daemon 没接住时只回 `key_pushed:false` + warning，不再让保存失败。
- 面板（`client/src/40-shell.js`，由 client-shell 完成）：设置页「模型」从只读改成可选——两个下拉（向量/重排）+ 启用重排开关 + 「测一下」显示真实维度与耗时 + 「重新获取模型列表」（`?force=1`）+ 「保存模型设置」（先 probe 拿 dim，再 PATCH）；切换模型后提示「索引已过期」并给「重建索引」按钮（轮询 `/jobs/{id}`）。

**验证**
- 真机：`GET /provider/models?force=1` 用用户密钥拿到真实列表——embedding 8 个（`BAAI/bge-m3`、`Qwen/Qwen3-Embedding-8B/4B/0.6B`、`bge-large-en/zh-v1.5`…）、rerank 6 个；`POST /provider/probe` → `{dim:1024, ms:233}`、rerank `top_score 0.890901`；`PATCH /collections/baroque` 同模型返回 `rebuild_required:false`；`POST /admin/key` → `{pushed:true}`。
- 测试：`python3 tests/e2e.py` 44/44（新增 5 项：无 key 时 models/probe 报 `missing_credentials`、无 key 换模型要求确认维度、关闭/恢复重排并回显）；`node tests/host.mjs` 17/17；`node tests/client.mjs` 6/6；MCP `5/5`。
- 预览台实测：选 `BAAI/bge-large-zh-v1.5` → 「测一下」显示 `1024 维 · 120ms`、重排 `top 0.912` → 保存 → 出现「索引已过期」→ 维护区块 baroque 变「索引过期」→ 重建后恢复「索引正常」。

**顺带说明**：模型是 collection 级配置，写进 `collection.json` 的 `embedding` / `rerank`；换 embedding 模型会把该库标 stale 并清空 `vec` 表（不会污染别的资料库的向量）。

## P17 · 把已有 md 关联到原始 PDF（用户第六轮）

**问题**：用户仓库里 `originals: 0` —— 41 本书当初只导入了 md，点引用能打开阅读器却报「没有关联 PDF」。而 `partimento_kb/original/` 有 42 个 PDF（1.6GB）。

**决定**：默认**只记绝对路径、不复制**（省 1.6GB，`copy=true` 才进 `originals/`）。理由：这些 PDF 是用户自己的资料库资产，插件只是"指过去"；复制会带来两份真相，用户挪走原件后还得重新关联，而外部引用失败时的提示语能直接告诉他该做什么。

> **2026-11-28 补**：这条「不复制」的决定已被 P20 取代——用户明确要求把原件搬进库，41 本已全部 `--copy` 进 `originals/`。保留下面的原始记录，是为了记住当时的权衡。

- `pdflink.attach_pdf()`：校验绝对路径/存在/`.pdf`/≤512MB，`copy=false` 记 `source_path/name/bytes/pages`，`copy=true` 走 `ingest_pdf`；`page_offset` 优先用调用方给的（md frontmatter 原值），否则自动探测。
- `pdflink.doc_pdf_info()` 支持 `source_path`：`abspath` 取绝对路径、`external: true`；`service._doc_pdf_path()` 优先 `info["abspath"]`。
- `scripts/link-originals.mjs`：读 `kb/books/*.md` frontmatter（`slug`/`source_pdf`/`page_offset`/`book_pages`）+ `kb/index/page_map.csv` 生成逐页映射，逐本调 `POST /collections/{c}/attach-pdf`。真实迁移：**成功 41 · 跳过 0 · 失败 0**。

**书页≠PDF 页**：真实语料里至少三种扫描方式并存——`same`（bach）、`offset`（ijzerman `book = pdf - 21`）、分段偏移（`pdf 8-18: book = pdf - 7; pdf 19-…`）。第三种没有常数可算，所以 `attach-pdf` 接受 `book_to_pdf`（来自 `page_map.csv`，41 本共 9071 行），`book_page_to_pdf()` **优先**查这张表，查不到才退回 spread/offset 推算，再查不到返回 `null` 而不是猜一个页码。

**BUG（已修）**：`doc_page_png` 原本自己算 `pdf_page = max(1, (page+1)//2)`——把"跨页扫描"当成了唯一可能。实测 bach 书页 49 被渲染成 PDF 25（页眉印着 25）。改为统一走 `book_page_to_pdf()`，无法换算时 404 + 提示"重建 catalogue，或用 book_to_pdf 指定"。

**Range 透传（已修）**：Host 代理原来不带 `Range`/`If-Range`，也不回 `Content-Range`，于是浏览器每次跳页都把 24MB 整本重下，且 206 缺 `Content-Range` 会被判成坏响应。现在 8 个相关头双向透传，`curl -H "Range: bytes=0-1023"` → `206` + `content-range: bytes 0-1023/23805285`。

**验证**
- `node scripts/link-originals.mjs`：41 本全部"外部引用"，逐页映射条数等于书页数（bach 71、partimento_art 385、schubert_modal 356）。
- `pdfinfo?page=49`：bach → 49（identity）、ijzerman → 70、partimento_art（跨页）→ 32；`page.png?n=49`（ijzerman）渲染出的那页页眉印着「49」，肉眼核对通过。
- `node tests/client.mjs` 6/6、`node tests/host.mjs` 22/22、`python3 tests/e2e.py` **67/67**（新增 attach-pdf 用例）。
- 构建 `client/index.js` 357.2 KB；真实 GUI 里点 `C011 p.49` 直接打开该页（浏览器原生 PDF 引擎，可滚动、可选中、可 ⌘F）。

## 待办

- 有 `SILICONFLOW_API_KEY` 时跑一次真实 embedding/rerank，并记录 recall@8 / MRR@8 与 p95 延迟。
- 检索质量（P18）：numpy 批量点积（当前 vector 检索 1.7s，纯 Python 逐行点积）、`RERANK_TOPN=8` 的静默截断（`k=20` 只回 8 条）、中文虚词边界、title 加权（`chunk_fts` 只有 `text` 一列）、跨库 RRF。
- 老语料补 OCR 到新流水线：现有 41 本 md 是上一代工具产物，P15 的 `server/ocr` 只服务新上传 PDF；若要统一格式需重跑 9129 页（等用户发话）。
- 笔记建议的可点卡片（`actionCards.register` 需要 ZodType；当前用 `kb_note_save` 工具替代）。

## P11 · 用户第四轮反馈（进度粒度 / 关掉面板也要继续跑）

**问题**（m02539 原文）

> 1. 点击重建时，进度是 0/1 而非更细粒度（向量个数）的进度；
> 2. 一旦页面转移并不会在后台继续向量化，我需要随时点出插件，此时插件在后台继续工作，回来应该显示当前进度，而非直接停止消失。

**根因**

- 进度停在 `0/1`：`service.reindex` 的 job 外壳把 `total` 设成「要处理的 collection 个数」，单库就是 1；`ingest` 内部虽然按文档推进，但每次 `update` 都被外壳的 `progress/total` 覆盖。而 `Provider.embed` 一次提交整批（16 条）没有回调，连「文档内」的进度都拿不到。
- 「切走就消失」：任务其实一直活在 daemon 进程里（Python 侧），消失的是**界面**——面板把 `job_id` 存在组件 state 里，切视图/关面板/刷新页面组件卸载，state 就没了，也没有任何接口能把任务找回来。
- 顺手发现第三个问题：`embed_chunks` 是「先算完全部向量，再一次性写库」，进程中途被杀会**丢掉全部已算向量**（只有 API 配额被消耗掉）。这跟「后台继续工作」是同一件事的两面。

**做**

- `server/kb/db.py`：新增 `chunk_counts()`。
- `server/kb/embed.py`：`embed(..., on_batch=None)`，每批成功后回调。
- `server/kb/ingest.py`：新增 `_ChunkProgress`（累加块数并 `handle.update(progress=done, total=...)`）；`embed_chunks` 改为**取一批 → 写一批**（`VEC_BATCH = 16`），每批同时写 `embed_cache`；`reindex_collection` / `backfill_vectors` 都用块级进度，消息形如 `重建 C011（3 / 41 篇）`、结束 `索引重建完成（19146 块）`。
- `server/kb/jobs.py`：`submit(..., meta=None)` 把 `meta`（`mode` / `store` / `collection`）挂到任务上；新增 `list(state, kind)`。`service.list_jobs` + `httpd` 的 `GET /jobs?state=running,queued` 对外暴露。
- 面板（`client/src/40-shell.js`）：新增模块级 `KBJobs`——订阅式任务追踪器，`timer` 挂在模块上而不跟组件生命周期绑死，切视图不打断轮询；`restore(scope)` 在面板重新挂载时用 `GET /jobs?state=running,queued` 把任务捡回来。设置页两处任务卡与概览横幅都改成 `useJobState()`，显示「9573 / 19146 块」；任务完成时 `App` 统一刷新一次。

**验证**

- `tests/e2e.py` 53/53（新增 `GET /jobs` 列表、任务 `meta.mode` / `meta.collection` 两项）。
- 独立探针（临时 store + 3 篇多块 md + 会中途抛错的 FakeProvider）：第 2 批失败时已写入 1 个向量且保留；重跑只补剩下的、命中缓存的块 0 次 API 调用；第三次跑 `api=[]` 完全走缓存。
- 预览台实测：设置页两处任务卡同显「补算向量 · 进行中 / 9573 / 19146 块」→ 切到「资料」再回来变「已完成 / 19146 / 19146 块」；用 `curl` 起任务后**整页刷新**，进设置页即显示「重建索引 · 进行中 / 4787 / 19146 块」（`restore()` 捡回）。
- `node tests/host.mjs` 17/17、`node tests/client.mjs` 6/6、MCP `5/5 PASS`；`npm run build` → 320.2 KB。

**结论**：任务的真相在 daemon 里，界面只是观察者——现在关掉面板、切视图、甚至刷新页面，embedding 都会继续，回来能看到块级进度。

## P10 · 用户第三轮反馈（配了模型之后怎么补 embedding）

**问题**：用户问「在我选择了 embedding 和 reranker 之后的资料库，是否提供重新 embedding 的按钮」。答案是「按钮有，但触发条件写错了」。

**根因**：`Collection.summary()` 只看 `index_status`（索引新不新鲜），而 `index_status == "ok"` 在**关键词模式下建的库**上同样成立——实测用户仓库 `baroque`：`chunks 19146`、`vec 0`、`embed_model` 却已经记着 `BAAI/bge-m3`。面板因此显示「索引正常」，用户拿不到任何「补算向量」的提示，配好密钥之后这个库仍然只能关键词检索。

同时发现一个**更严重的老 bug**：`GET /stores/{id}/collections` 只读 `?store=`，完全不看路径里的 `{id}`——多仓库时永远列默认仓库的合集。它一直没被发现，是因为之前只有 `知识管家` 一个仓库。

**做**
- `server/kb/db.py`：新增 `vector_stats()`（vec 行数 / chunk 行数 / 已存在维度）与 `docs_missing_vec()`（哪些 doc 有 chunk 没向量）。
- `server/kb/store.py`：`Collection.summary()` 增加 `chunks`、`vectors{count,dim,status}`、`needs_embedding`；新增 `vector_summary()`，`status` 分 `ok / empty / partial / dim_mismatch / missing`。
- `server/kb/ingest.py`：新增 `backfill_vectors()`——只给缺向量的 doc 补算，不重新切块、不重读 PDF；无密钥不是错误，返回 `skipped:"no_embedding"`。
- `server/kb/service.py` + `httpd.py`：`POST /admin/reindex` 增加 `mode: "full" | "vectors"`（默认 full），未知值 400；job 结果带上 `mode`。
- `server/kb/httpd.py`：`GET /stores/{id}/collections` 改为路径里的 `{id}` 优先，`?store=` 只作兜底。
- 面板（task-9，`client/src/40-shell.js`）：维护行显示「向量 0/19146 · 关键词模式」并给「补算向量」按钮（`mode:"vectors"`），原「重建」改为 `mode:"full"`；保存模型后若该库还没有向量，提示补算而不是「重建」。

**验证**
- `tests/e2e.py` 51/51：新增「向量覆盖率 / 补算」4 项（`chunks>0`、`vectors.status=="empty"`、`needs_embedding===true`、无密钥时 `mode:"vectors"` 的 job `skipped=="no_embedding"`、未知 mode 400），以及「多仓库列合集」3 项（第二仓库只列自己的 `secondcol`、列回第一个仓库不含 `secondcol`、可取消注册）。
- 真机端到端（临时仓库 `VecTest`，用用户密钥）：清空 `vec` 后 `chunks 0 向量` → `POST /admin/reindex {mode:"vectors"}` → job `done {docs:2, embedded:2, failed:0}` → `vectors {count:6, dim:1024, status:"ok"}`、`needs_embedding:false`、`last_indexed_at` 更新。验证完删掉临时仓库与目录。
- 用户真实仓库现在的状态：`baroque` `chunks 19146 / vectors 0 / status empty / needs_embedding true` —— 面板会提示补算；补算本身会消耗 embedding 配额，所以没有替用户自动跑。

## P19 · 启用 agent 层后整轮对话失败（text.indexOf is not a function）

**问题**：`plugin_manager set_bundle enabled:true` 之后，下一步什么都没发出去就 `turn/end` 报错，只有一句 `text.indexOf is not a function`（code UNKNOWN）。之后每一轮（"继续" / "test"）都是同一个错，step 1 秒进秒出，模型完全没被调用。

**根因**：`src/host/agent.js` 把系统提示段写成了 async：

```js
text: async () => promptText(settings.read(), await health()),
```

但 DSH 装配 prompt 时**不会 await** `section.text`。`dsh-system-prompt` 的 `assemble()` 里只有

```js
text: typeof section.text === "function" ? section.text(context) : section.text
```

拿到的是 Promise，接着 `renderPrompt() → interpolate()` 执行 `text.indexOf("{{")`，于是抛出 `text.indexOf is not a function`。因为出错点在「请求装配」阶段而不是模型调用，所以表现为整轮失败，而且报错信息离现场极远（没有任何堆栈指向插件）。

同一个坑适用于 `systemPrompt.section()` / `context()` / `variable()`：三者都是同步取值，`assemble()` 只 await 它自己后面那条 `system-prompt/assemble` waterfall。

**做**
- `src/host/agent.js`：prompt 段改为同步 provider，读后台维护的 `cachedHealth` 快照；`health()` 保留异步给工具 `execute()` 用，`refreshHealth()` 做并发合并（同一时刻只发一个 `/health`），安装时点一次火 + 60s 定时续（`unref()`，并进 `disposes`）。
- `promptText()` 去掉「没有 stores 就整段消失」的早退：快照没到（冷启动 / daemon 未起）时仍输出「有库、先查库、引用写 slug p.N」的引导，只是不列仓库名。
- 提示段 provider 外面套 `try/catch` + `String(... ?? '')`：提示段出任何意外都退回空串，不能连带把整个会话打挂。
- `enabled()`（工具 `when` 的判定）也套 `try/catch` 回落到 `false`：`when()` 抛错同样会打断 step 的工具装配。
- `log('agent-layer-installed', { prompt: Boolean(ctx.systemPrompt) })` → 改用 `svc()` 拿到的变量，避免在未声明 inject 的宿主上这里抛错、被外层 catch 静默掉整层。
- `tests/host.mjs`：假 `systemPrompt.section()` 现在复刻真实 harness 的取值方式（同步调用一次 `text`），新增用例「提示段 text 同步返回 string（DSH 不会 await section.text）」。之前的假实现只把 section 存进数组、从不调用 `text`，所以这个 bug 在 22 项全绿的情况下漏了出去。

**验证**
- `node tests/host.mjs` 22/22 通过，新增用例输出 `string, 357 字符`。
- 复现路径：disable → enable 之后第一次 prompt 装配即失败；本次会话日志里 step 331 的 `step/start` 与 `step/end` 同一毫秒、紧跟 `turn/end` error，确认失败发生在装配阶段而非模型调用。

**坑（给以后）**
- 任何往 `systemPrompt` 注册的东西都必须是**同步**的。需要异步数据就自己维护快照，别在 provider 里 `await`。
- 工具的 `parameters` 走 JSON Schema 校验、`output.render` 必须返回内容块数组，这些在 `register()` 时就抛，属于「能立刻发现」的那类错误；唯独 `text` 的异步违约要等到下一轮装配才炸，且报错完全不带插件上下文。

## P16 · 对话页集成（用户第七轮：状态条 / 存笔记 / turn 提示）

**背景**
用户原话：「如果知识管家挂给 agent 开启，你应该在每个 agent 的对话页面显示合理的 UI 的区域…以展示知识管家的状态、笔记状态、学习进度、按钮来保存笔记等等」。计划见 `docs/PLAN-P16-UI.md`。

**两个探针（决定了方案形态）**
1. `propose_action` 不是常驻工具：`dsh-action-cards/src/index.ts:414` 的 `declares(agent)` 要求该 agent 加载过与 `kind.skill` **同名**的 skill，否则工具根本不声明。本插件没有注册 skill 的通道 → 「agent 主动弹出建议卡片」这条本轮直接放弃，改做确定性 UI（不依赖模型判断）。
2. `conversation.chat.assistant-actions` 只给 `{messageId}`，消息正文在 chat 包内部由 `assistantText(closing.blocks)` 算出，没有从标准 props 暴露 → 正文只能由 Host 侧按 `messageId` 取回。

**做**
- Host（`index.js`）：`GET /session/{sid}/state`（聚合 health/collections/line/notes + 本会话工具计数，10s 缓存，daemon 挂掉也 200 只是 `daemon.state="down"`）、`GET /session/{sid}/message/{mid}`（会话服务 → 日志文件三级回退，多帧 zstd 倒扫，命中后缓存）、`kb_activity` 计数（`kb_search` 记 searches、引用数记 cites，换轮归零）；`POST /settings` 白名单扩到 7 键。
- Daemon：`note.dedupe_key`（幂等迁移 + 唯一索引，NULL 不冲突），重复 POST 回 `{duplicate_of:true}` 不写第二条；`kb_note_create`（MCP）也支持该参数。
- Client：`client/src/46-agent.js` 三个面 —— 输入框上方状态条（资料库/索引状态/学习线 掌握·待解/笔记数/本轮检索次数 + 搜索·存笔记·面板）、每条回答的「存笔记」（正文预填、`dedupe_key` 防重复、已存变「已存」）、turn 尾建议条（`searches>=2 || cites>=2` 时提示）。三个面按 `dockBar/saveAction/turnSuggest` 三个开关**动态注册/注销槽位**（对齐 dsh-mnemon 的做法）。

**验证**
- `node tests/host.mjs` 28/28；`node tests/client.mjs` 6/6；`tests/e2e.py` 70/70（新增 3 项 dedupe）。
- 预览台 DOM 断言：三个槽位齐活、状态条展开三行、存笔记弹窗正文预填 + 保存后 toast「已存进知识管家」+ 按钮变「已存」、再点不重复写。
- 真机：`GET /session/{sid}/state` 200（知识管家 / baroque / 19152 向量）、`message` 命中真实回答、缺失 404，最坏 268ms（7.7MB / 6792 帧日志），缓存后 3ms。

## P18 · 检索质量

**做**
- `server/kb/vector_math.py` + `search.py`：向量打分改为 numpy 批量（模块级投影矩阵 + `argpartition`），numpy 缺失或抛错自动退回旧的纯 Python 实现。
- 静默截断修正：`top_n = min(max(k, 8), RERANK_POOL)`，被池截断时 `degraded` 加 `rerank_truncated`（以前 k=12 只回 8 条且不报）。
- 中文查询：先按标点/停用词切子句，再在子句内做 2–4 字滑窗，最多 16 词（原来是全局 6/5/4/3 字硬滑窗，产生「这个时期意大」这类碎片）。
- title ×1.25 / heading ×1.15 加权放在 Python 侧，不改 schema、不重建 FTS。
- `tests/eval_search.py` + `tests/golden/`（6 篇自造语料 + 45 行查询，24 英 / 8 中 / 8 术语 / 5 条 no-match）+ `docs/EVAL.md`。

**数字 A：41 本书真实库（性能；同一台机器）**

| 指标 | 改造前 | 改造后 |
|---|---|---|
| 本地检索段（vector/hybrid）p95 | 860–894ms/次 | **23.4 / 23.8ms** |
| 端到端 keyword（HTTP） | 19–20ms | 22–28ms |
| 端到端 hybrid（HTTP） | 1380–1476ms | **710–830ms** |
| 端到端 vector（HTTP） | 1323–1755ms | **647–1044ms** |

端到端剩余时间里 ≈440ms 是远端 rerank 网络、≈300ms 是查询向量化；**p95 ≤150ms 的目标只对本地检索段成立**，关掉 rerank 才能压到端到端 150ms 量级——这属于新需求，未做。

**数字 B：合成语料 eval（召回质量；不是真实库）**

| 指标 | 改造前 | 改造后 |
|---|---|---|
| recall@8 / MRR@8 | 1.000 / 0.892 | 1.000 / **0.917** |
| p95（keyword，wall） | — | **2.2ms** |

口径：`tests/eval_search.py` 打的是 `tests/golden/` 里的 **6 篇自造示例语料（每篇 3 页、共 18 chunks）与 45 条查询**（24 英 / 8 中 / 8 术语 / 5 条 no-match），语料正文自带「示例数据」字样；`docs/EVAL.md` 明确写了它**不代表真实资料库的检索质量**。recall@8/MRR@8 只在这套合成语料上可比，不能与上表的真实库性能混读。

**中文与截断的实测**
- 「这个时期意大利的装饰音」keyword：改造前 no_match 0 条 → 改造后 12 条；「巴洛克时期的装饰音」候选 15 → 40（`lost=0`）。
- `k=6/12/20` 分别返回 6/12/20 条且 `degraded=[]`；`k=30` 返回 24 条 + `["rerank_truncated"]`。

## P20 · 原始 PDF 搬进库 + 阅读器跳页实测（用户第八轮）

**背景**：P17 的 md 已经 OCR 完、索引也建好，但 41 本书的 PDF 只是"指"在 `partimento_kb/original/`，`originals/` 里一个都没有；引用点开的跳页也从没在真库上验过。用户要求把原件搬进来并实测。

**做**
- `node scripts/link-originals.mjs --copy` 全量跑：**成功 41 · 跳过 0 · 失败 0**，`originals/` 增到 **1.68 GB / 42 个文件**（含 P17 起就在仓库里的 Bach 英文版）。
- 逐份核对：42 份资料 `rel_path` 全为 `originals/*`、0 外链、0 坏 meta；盘上 sha256 与 bytes 逐一对齐、无重复文件。
- **BUG（已修，`server/kb/pdflink.py`）**：`attach-pdf` 带 `copy=true` 时，若这份 PDF 早就以 `format=pdf` 入库过（`doc_by_sha` 命中同一个 doc），`ingest_pdf()` 会短路，`attach_pdf()` 仍把 `_result_from_doc()` 的**展示用** `rel_path`（外部分支里是 `os.path.basename(source_path)` 得到的裸文件名）写进 meta —— 结果是 `rel_path` 指向仓库根、`exists:false`。修复：`_result_from_doc()` 遇到 `external` 或 `rel_path` 不在 `originals/` 下一律返回 `None`；`attach_pdf()` 复制后校验 `os.path.isfile(target)`，没落盘就 500 并拒绝写 meta。此前 `attach_pdf` 一个测试都没有，bug 就是这么漏的 —— `tests/pdf_catalogue.py` 补 3 项（外部关联、复制进 `originals/`、同字节不重复复制），现 **138 项 0 失败**。
- **阅读器 BUG（已修，`client/src/45-reader.js`）**：`loadInfo()` 拿到 `book_to_pdf` 后只在"页数变了"时才 `emit()`，而 `openCitationDoc()` 已经把 `doc.pages` 传进去，于是不重渲染 —— 点 `partimento_art p.49` 停在 PDF 49 页而不是 32 页；且 Chrome 只在 iframe 首次加载时解析 `#page`，即使重渲染也必须换 `key` 才会真正重载。改为：映射到手就 `emit()`（`mapArrived`）；`elementKey` 带上解析后的 PDF 页。
- **`tests/reader.mjs`（新，6 项）**：不需要浏览器 —— 用 `new Function(...)` 把真实源码放进只有 React 钩子/`KBUI`/`KBApi` 的沙箱，自带迷你 React（保存 state、比较 deps、dirty→flush，上限 20 次防死循环），用可控 Promise 模拟 `pdfinfo`。覆盖：映射前先 `#page=49`、到手后自动变 `#page=32` 且 key 变化；同资料二次跳页不再请求 `pdfinfo`；映射表没有的页退回书页号；逐页模式按书页取 `page.png?n=25&dpi=150`；无标签返回 `null`；关最后一个标签不再渲染。**反向验证过**：把两处修复改回旧写法 → 5 过 1 败，报「拿到 book_to_pdf 后阅读器没有重渲染」。
- **`scripts/check-pdf-jump.mjs`（新）**：真库实测，默认打宿主代理（免 token），`--base/--token/--book/--limit/--collection/--kb-root` 可选。以 `page_map.csv` 为 oracle 逐本抽首/中/末三页，核 `pdfinfo` 换算、`/pdf` 的 `Range: bytes=0-1023` → 206 + `%PDF-`、`page.png` 的 PNG 魔数与 `x-kb-page`/`x-kb-pdf-page` 头、越界页 404。**41 本 164 项 0 失败**；全部 42 份资料均可打开。

**验证**
- `node tests/reader.mjs` 6/6；`node scripts/check-pdf-jump.mjs` 164/164；`python3 tests/pdf_catalogue.py` 138/138；`node tests/host.mjs` 28/28；`node tests/client.mjs` 6/6；`bash scripts/selftest.sh` 全绿（e2e 70 项 + MCP 5/5）。
- 构建：`node scripts/build-client.mjs` → 394.7 KB（7 JS / 5 CSS），`--check` 通过。

## 2026-11-28 · P1/P2 修复（批次 D：发布 / 安装 / 文档）

审计与计划见 `docs/AUDIT-2026-11-28.md` §4.4/§5、`docs/PLAN-P1P2-2026-11-28.md` §2.D/§3.D；逐项报告见 `docs/P1P2-D.md`。

**做**
- **P1-R1 打包 setup**：`package.json` 的 `files` 加 `tests/*.py`、`tests/*.mjs`、`tests/golden`（`tests/` 共 520K，去掉 `__pycache__` 后更小）；`scripts/setup.sh` 在缺 `tests/e2e.py` 时提示「跳过端到端自检」并继续，不失败；`scripts/selftest.sh` 同口径（显式 `--daemon` 仍报错）；`scripts/check-pack.mjs` 解包后加 `bash -n scripts/setup.sh`/`selftest.sh`、`tests/` 存在断言，并用假 python 跑一遍「删掉 tests 的包」，确认 setup 走跳过分支而不是失败。
- **P1-R2 换机路径**：`scripts/sync-paths.mjs` 从 patch 里已有的 `…/server/.venv/bin/python`、`…/server/mcp_server.py` 反推旧仓库根目录并整段替换（覆盖 command/args/cwd/env 及以后新增字段），再按字段兜底，写盘改为原子（同目录临时文件 + rename）；新增 `scripts/check-paths.mjs`（`npm run paths:check`）检查旧路径残留、字段一致性、运行目录不在仓库内；`cordis.patch.yml` 注释补 `paths:check` 与 `failOnStartupError:false` 的语义（保持 false，Python 未装不应阻塞 DSH 启动）。
- **P1-R3 API 参数**：`docs/API.md` 的 catalogue 改为 `?file=`（只接受 `00_INDEX.md`/`sources.json`/`anchors.jsonl`/`page_map.csv`，可带 `catalogue/` 前缀；未知 404、越层 `path_escape`），anchors 改为 `?doc_id=`（collection 级与顶层 `/anchors` 两处），与 `server/kb/httpd.py` 的实现一致；两个示例可直接执行。
- **P1-R4 引用边界**：README 把「引用定位（书页→PDF 页）」与「按书页取正文」拆成两层 —— 旧库不重导入也能把 `[[C011#p49]]` 换算到 PDF 28/29（读时换算）；但 `GET /docs/{id}?page=49` / `kb_get page=49` 仍取决于 OCR chunk 页标，按 p49 引用正文仍需重导入/重建索引，并给出「保留旧 run → 重新识别 → 验证 → 删旧 run」回滚步骤。`docs/API.md` 的 `page_offset.kind` 补 `unknown`（`pdf_page:null`，不猜）。
- **P2-13 文档漂移**：settings 从 4 键改为实际的 **7 键**（`agentTools/agentPrompt/agentAutoAttach/noteSuggest/dockBar/saveAction/turnSuggest`），POST 未知键 400（不是忽略）；Host `inject` 写成实际 4 项（`webServer/credentials/tools/systemPrompt`），并把 `dsh.client.inject`（5 个 UI 包）单独说明；`/ping` 补 `python_error`；错误码以 `server/kb/errors.py` 的 `CODE_STATUS` 为准（`missing_credentials` 403、`provider_error` 503、`stale_index`/`interrupted` 409、`db_busy` 503），`daemon_down` 标成 Host 网关层 503（另有一条 502 分支，不是 daemon 契约 code）；`server/README` Python 依赖改 **3.10+**。
- **P2-15 eval 口径**：BUILDLOG P18 的「数字」拆成两张表 —— 「41 本真实库（性能）」与「6 篇自造语料 eval（召回）」；后者注明 recall@8/MRR@8 来自 `tests/golden/`（6 篇 × 3 页 = 18 chunks + 45 条查询），**不代表真实库检索质量**，不能与性能数字混读。
- **P2-16 预览台**：`scripts/dev/preview.mjs` 去掉 `/tmp/kb-dev-react/node_modules` 与 `/Users/yuxuan/Documents/Books/partimento_kb/original` 两个硬编码；改 `KB_PREVIEW_REACT` / `KB_PREVIEW_ORIGINAL`（兼容旧 `KB_DEV_REACT`/`KB_DEV_PDF`）+ 仓库根 `node_modules/`、`originals/` fallback；缺 React 直接报错并给安装命令，缺样例 PDF 只警告。
- **P2-17 e2e 假绿**：`package.json` 的 `e2e` 改走新增的 `scripts/run-e2e.mjs`：缺 `server/.venv/bin/python` 直接报错退出 1，存在则用 venv 执行 `tests/e2e.py` 并透传参数/退出码，不再退回系统 python3 静默跳过 PDF。

**验证**

| 命令 | 结果 |
|---|---|
| `npm run pack:check` | ✓ `打包件可 import（92 个文件，约 601 KB）`；含「删掉 tests 后 setup 仍成功」的假 python 冒烟 |
| `npm pack` 解包后 `bash -n scripts/setup.sh` | ✓ `setup.sh`、`selftest.sh` 均通过；`tests/e2e.py`、`tests/golden/queries.jsonl` 在包内（92 entries / 16 个 tests 文件 / 0 个 `__pycache__`） |
| `node scripts/build-client.mjs --check` | ✓ `client/index.js 与源码一致（7 JS / 5 CSS，398.0 KB，sha256 0919e4209da7…）` |
| `npm run paths:check` | ✓ `command / args / cwd / KB_RUNTIME_DIR 都指向当前仓库（扫描 4 处绝对路径）`；临时目录改名 + 残留旧路径两个反向用例均按预期 |
| `npm run e2e`（venv） | ✓ `全部 76 项通过`（exit 0）；缺 venv 时临时目录实测 exit 1 并提示先跑 setup |
| `node tests/host.mjs` / `client.mjs` / `reader.mjs` | ✓ 32 / 6 / 6 项全过 |

文档抽验（与实现逐项对照）：`server/kb/httpd.py` 的 `file=`/`doc_id=`、`src/host/settings.js` 7 键、`index.js` 的 `inject` 4 项、`package.json` 的 `dsh.client.inject` 5 项。

**仍待 A / C**
- A：per-collection `embedding.base_url` 目前只校验并写 meta，Provider 仍用默认 endpoint；`prune` 无可清理项时返回缺 `dry_run` 字段；Host 代理的 502 `daemon_down` 分支是否保留由 lead 定。
- C：client 消费 `/ping` 的 `python_error` 并在设置页显示 MCP 状态（本批未改 client）。
- 非本批（写进报告）：`scripts/check-pdf-jump.mjs` 默认 `KB_ROOT` 仍是 `/Users/yuxuan/Documents/Books/partimento_kb`，真实库在 `~/KnowledgeButler`，需 `--kb-root` 或后续改默认。

## 2026-11-28 · P1/P2 集成完成（A/B/C/D）

四批合流后的最终回归（当前工作区实测）：

| 命令 | 结果 |
|---|---|
| `server/.venv/bin/python tests/e2e.py` | **80/80** |
| `node tests/host.mjs` | **35/35** |
| `node tests/client.mjs` | **16 通过 / 0 失败** |
| `node tests/reader.mjs` | **13/13** |
| `server/.venv/bin/python tests/pdf_catalogue.py` | **164/164** |
| `server/.venv/bin/python tests/jobs_quota.py` | **104/104** |
| `server/.venv/bin/python tests/ocr_core.py` | **179/179** |
| `server/.venv/bin/python tests/mcp_selftest.py` | **18 tests OK** |
| `bash scripts/selftest.sh --mcp` | **8/8 PASS** |
| `node scripts/build-client.mjs --check` | ✓ **440.2 KB**，sha256 `277bd420692a…` |
| `node scripts/check-pack.mjs` | ✓ **≈666 KB / 95 个文件** |
| `node scripts/check-paths.mjs` | ✓ 4 处 |

跨批收尾：`embedding.base_url` 已真正进入 Provider 请求与缓存 key；`quota.prune` 空结果补 `dry_run`；client 设置页已消费 `/ping.mcp` 与 `python_error`；`/ping` 的 `mcp.tools` 是 Host 侧 15 工具清单（表示“已配置/缺依赖”，不是 MCP 进程存活）。MCP 本机 HTTP 客户端改为绕过系统代理（macOS 系统代理曾把 `127.0.0.1/health` 劫持成 503，已加回归用例 `test_daemon_client_bypasses_system_proxy`）。P2-11 的 token 路径以 `runtime.json` 0600 为准，daemon 仍兼容 `KB_TOKEN` 环境变量。

## 待办

- 端到端 p95：含远端 rerank 时约 0.7–0.8s；要把整条链路压到 150ms 量级，得让 rerank 可关/异步（新需求，未做）。
- OCR：单本 >300MB、批量 40 本、任务中途 kill 后 `interrupted → 续跑` 三条路径还没在真书上跑过（结构已具备）。
- `RERANK_POOL=24` 的上限：`k>24` 时仍只回 24 条（会标 `rerank_truncated`）；要更多得先考虑 rerank 成本。
- 2 字中文词仍走 LIKE（如「七音」57ms），库继续变大时是线性成本，后续可上 trigram/自定义词典。
- 笔记建议目前是规则触发（本轮检索/引用次数），没有「让 agent 判断该不该存」的模型回路；`propose_action` 需要注册同名 skill 才能用，属扩展项。

## 2026-11-28 · P22 OCR 两阶段会话工作台

按用户 m00443 / m00555 的决策实现：批次是任务真源；阶段 1（调 OCR 规则）与阶段 2（复核归档）各按**批次**开一个真正的 harness 会话，默认 `standard` preset，`ocr` preset 可选；不生成新 PDF（归档 = `extracted/<slug>.md` + 原始 PDF + 页映射）；失败书单独 `parked`，其余继续；不回溯历史。

新增/改动：

- `server/ocr/worker.py`：子进程 CLI（`prepare/sample/batch/assemble/qa/run/status`），stdout JSONL 进度，退出码 0/2/3/4/130；解决 daemon `_load_ocr_module()` 缓存导致阶段 1 改代码不生效的问题。
- `server/kb/batches.py`：`BatchManager`（`stage1 → running → stage2 → done`，另有 `needs_human/cancelled/interrupted`；`server/ocr/*.py` 与 `tests/ocr_core.py` 快照 + git 白名单 + `compileall` + `tests/ocr_core.py` 验收门；逐本顺序跑 worker；review/sample/page/fix/reassemble/archive/park/retry/cancel/restore-src/reopen-stage2/set-sessions）。
- `server/kb/service.py`：抽出 `apply_ocr_output(..., reviewed=False)`，`start_ocr` 与阶段 2 归档共用同一条写回路径。
- `server/kb/httpd.py`：`/ocr/batches` 路由族（15 组子路由）。
- `server/mcp_server.py`：新增 `kb_ocr_batch_info/sample/stage1_done/review/page/fix/reassemble/archive/park`，工具与 handler 各 24 项。
- Host：`src/host/ocr-worker.js`（发现 stage1/stage2 批次 → `sessionController.create` → `rename` → 回写 session id → `prompt`；approval 直接 append `approval/policy='never'`；看门狗超时 `cancel`；`dispose` 停轮询）、`src/host/settings.js` 类型化（布尔/字符串/整数 + 枚举 + 范围）、`index.js` 接线。
- Client：`OcrBatches` 4s 轮询 `/ocr/batches?active=1`；资料表多选 + 「批量 OCR（N）」+ 批次条；阶段会话建好按 `ocrAutoOpen` 调 `uiWorkspace.openSession` 自动切换；设置页加 `ocrAgent` / `ocrAutoOpen` / `ocrAllowCodeEdit`。
- 修：`POST /session/{id}/scope` 之前把任意非 `one` 当 `all`，现在未知 `mode` 返回 400（`tests/host.mjs` 的未知 mode 用例因此转绿）。

回归（当前工作区实测）：

| 命令 | 结果 |
|---|---|
| `node scripts/run-e2e.mjs` | **84/84** |
| `node tests/host.mjs` | **40/40** |
| `node tests/client.mjs` | **16 通过 / 0 失败** |
| `node tests/reader.mjs` | **13/13** |
| `server/.venv/bin/python tests/ocr_core.py` | **179/179** |
| `server/.venv/bin/python tests/ocr_worker.py` | **38/38** |
| `server/.venv/bin/python tests/ocr_batches.py` | **23/23** |
| `server/.venv/bin/python tests/mcp_selftest.py` | **18 tests OK**（断言改为 24 工具） |
| `server/.venv/bin/python server/mcp_server.py --selftest` | **8/8 PASS** |
| `node scripts/build-client.mjs --check` | ✓ **477.5 KB**（sha256 以本机 `--check` 输出为准） |
| `node scripts/check-pack.mjs` | ✓ **约 773 KB / 107 个文件** |
| `node scripts/check-paths.mjs` | ✓ 4 处 |

**尚未实测**：真实 DSH 里重载插件后，`sessionController.create` 是否建出 `standard` 会话、客户端 `uiWorkspace.openSession` 是否切过去、页图绝对路径能否被 `read` 工具读入。原因：插件是 link 安装，改 `index.js` 需重载插件/重启 DSH；本轮不主动重启用户进程。`ocr` preset 未写入 `cordis.patch.yml`（`ocrPreset` 选 `ocr` 而缺失时会回退 `standard`）。

### 补丁 · 真实 DSH 首跑失败：会话无归属 + prompt 缺 signal

用户在真实 DSH 里点批量 OCR 后复现：会话确实被自动创建，但界面先要求手动选工作目录；选完目录后提示词没有出现，仍需手动开始。排查结论是两个独立契约错误：

1. **会话没挂进 workspace。** `dsh-api-session-controller/src/commands.ts` 的 `create` 只在请求带 `workspaceId` 时执行 `workspace.attachSession(sessionId)`；只传 `cwd` 时会话 `cwd` 正确，但 `~/.dsh/storages/workspace.json` 里没有任何 workspace 拥有它。UI 只能把它当无归属会话，先要求选目录；选目录会走 `openWorkspace`，在目标 workspace 新建/复用另一个空白会话，而不是插件原会话。
2. **`prompt` 少了 AbortSignal。** `dsh-api-session-controller/src/index.ts` 的 `@Remote('prompt') async prompt(request, signal)` 第一行就是 `signal.throwIfAborted()`。`src/host/ocr-worker.js` 只传了一个 request，`undefined.throwIfAborted()` 立即抛错，被 catch 成 `ocr-session-failed`，所以会话日志里只有 seed、没有 `user/message`。
3. **审批策略没写成 `never`。** `resolveAgent` 返回 `{ agent } | { error }`，插件把返回值当 Agent 用，`agent.session` 为 undefined；fallback 也失败，`approval/policy` 仍是 `ask`。

修复：

- `src/host/ocr-worker.js`：新增 `ensureWorkspace(registry, cwd, title)`，先 `workspaceRegistry.create(realpath(cwd), title)` 再 `sessionController.create({ workspaceId })`；没有 registry 时才退回 `{ cwd }` 并记 `ocr-workspace-unresolved`。`setApprovalNever` 解包 `{ agent }`，再 `agent.session.append('approval/policy', { policy: 'never' })`。`prompt` 改为传 `new AbortController().signal`。
- `client/src/30-data.js`：`openSession` 先检查 `workspaces` 快照的 `items[].sessionIds`（退化检查 `sessions.byId`），未就绪每 250ms 重试、最多 5 秒，避免切到还没入 workspace 的会话。
- `tests/ocr_host.mjs`：mock 改成真实契约（`resolveAgent` 返回 `{ agent }`、`prompt(req, signal)` 断言 signal 可用），两个阶段各一个批次，断言 create 只带 `workspaceId/agentPreset`、两个 cwd 都注册成 workspace、审批两次 `never`、prompt 两条。
- 修 `BatchManager.cancel` 只发信号、不落状态的问题：取消后永远停在 `stage1`/`running`，`active=1` 每次都把它带回来，刷新/重启都去不掉。现在取消会写 `state=cancelled`、`error=用户取消` 并落盘；runner 收尾仍尊重取消事件。`tests/ocr_batches.py` 增加「取消后不在 active 列表」断言（25 checks）。
- 两个阶段的会话 cwd 都改为插件安装目录下固定的 `.kb-butler/ocr-workspace`（已 gitignore），整批共用一个 workspace，删了下次 `mkdirSync` 重建。阶段 1 不再把 cwd 设到仓库根：创建会话后对这个 Session 调 `sandboxPolicy.registerWritableRoot(session, <repo>)`，只授权它写仓库；提示词改用绝对路径读写 `server/ocr/**` 与 `tests/ocr_core.py`。`tests/ocr_host.mjs` 断言两个阶段共用 `ws-1`、只注册一个 workspace、阶段 1 恰好一次仓库授权。
- 批次条新增「取消批次」按钮（`client/src/30-data.js` + `30-data.css`；`OcrBatches.cancel` 调 `POST /ocr/batches/{id}/cancel`）。Host 在该路由上先 `controller.cancel({sessionId})` 停掉阶段会话，再代理 daemon 停 worker——daemon 原本只停子进程，不停 agent。

### 补丁 · 阶段 1 交还被 500 挡住（gate 自己抛异常）

用户第二条批次 `b-20261129172412-76fdc1` 的阶段 1 会话已跑完（改了 `server/ocr/engines.py` / `run.py` / `tests/ocr_core.py`，契约测试 198 项通过），但两次调 `kb_ocr_stage1_done` 都只拿到：

```
{"error":{"code":"internal","message":"服务器内部错误：'KBError' object has no attribute 'as_dict'","detail":{}}}
```

原因有两层：

1. `server/kb/batches.py` 的 `stage1_done` 在 gate 失败时走 `except KBError`，却调用了不存在的 `exc.as_dict()`；`KBError` 只有 `to_payload()`。异常处理器自己炸成 internal，`batch["gate"]` 没落盘，批次永远停在 `stage1`。
2. gate 为什么会失败：批次创建后 `.gitignore` 被插件维护改动，不在 `baseline_paths` 里，于是被 allowlist 判成「改了允许范围之外的文件」。这是维护动作误伤，不是阶段 1 agent 改的。

修复：

- `gate["error"] = exc.to_payload()["error"]`，gate 失败现在返回结构化 409，批次转 `needs_human` 并带 `gate.steps`。
- `_allowed()` 忽略插件维护性漂移：`.gitignore`、`BUILDLOG.md`、`README.md`、`docs/`；`server/ocr/**` 与 `tests/ocr_core.py` 之外的代码仍然会被拦。
- `src/host/ocr-worker.js`：阶段 1 与阶段 2 同用 `OCR_WORKSPACE`；新增 `grantRepoWrite()`，用 `ctx.get('sandboxPolicy').registerWritableRoot(agent.session, repo)` 给阶段 1 会话加仓库写权限，dispose 时撤销。`stage1Prompt()` 增加 repo/cwd 参数，测试命令改成绝对路径。
- `client/src/05-locale.js`：`ocr.codeEdit.hint` 说明「固定 OCR 工作区 + 只对这个会话额外授权仓库写」。

### 补丁 · 阶段 2 同页多条 fix 把页标复制一遍

阶段 2 会话在 `b-20261129175551-dc2e7d` 上报：一本 24 页的书 `book.md` 出现 45 个 `〔p.N〕`，`qa.page_conservation` 判 45/24 失败；同一页只有第一条 fix 生效（`applied 21 / missed 17`）。它没有 `server/kb/` 写权限（阶段 2 本来就不授权仓库），所以只报告、不改代码。

根因在 `server/kb/batches.py` 的 `_page_body()`：它返回的 `start = match.end()` 是页标**之后**的位置，而 `_apply_fixes()` 的 `new_segment` 已经包含页标；`md[:start] + new_segment` 于是每应用一条 fix 就多一个页标。第二个页标紧挨着第一个，下一轮 `_page_body` 切出的第 N 页变成空段，同页后续 fix 全部 miss。

修复：

- `_page_body()` 改为返回 `start = match.start()`（页标本身的位置），正文仍从 `match.end()` 取，`segment` 仍是「页标 + 正文」。
- `tests/ocr_batches.py` 的阶段 2 用例改成同页两条 fix，断言 `applied == 2`、两条都写进 md、`〔p.1〕` 只出现一次；**26 checks, 0 failed**。
- 注意 `reassemble()` 每次都从 `book.raw.md`（首次 reassemble 前的原始组稿）重建，再应用整份 `fixes` 列表；所以已经写坏 `book.md` 的书不需要手动修，调一次 `kb_ocr_reassemble` 就会从 24 个页标重新开始。实测该批次：raw 24 个页标 + 38 条 fix → `applied 38 / missed 0`，结果仍是 24 个页标。

回归（本次实测）：

| 命令 | 结果 |
|---|---|
| `node tests/ocr_host.mjs` | **9 项通过** |
| `node tests/host.mjs` | **40/40** |
| `node tests/client.mjs` | **16 通过 / 0 失败** |
| `node scripts/run-e2e.mjs` | **84/84** |
| `node scripts/build-client.mjs --check` | ✓ **477.7 KB**，sha256 `5568537481ca…` |
| `tests/ocr_core.py` / `tests/ocr_worker.py` / `tests/ocr_batches.py` | 214/214、38/38、26/26 |
| `tests/mcp_selftest.py` / `mcp_server.py --selftest` | 18 tests OK、8/8 |

仍需真实 DSH 重载插件后确认：会话出现在仓库/批次 workspace 下、提示词自动入队并开始、客户端自动切到该会话。

---

## P23 · 删除资料时的级联（用户第九轮：删一本书会不会把 PDF / catalogue / 向量一起删）

**做**

- 先按现状审了一遍：DB 侧本来就是干净的（`db.py` 每条连接 `PRAGMA foreign_keys=ON`，`DELETE FROM doc` 级联清 `chunk`、`vec`、`note`，FTS/trigram 由触发器维护）；不干净的是**磁盘**——`delete_doc` 只搬 `doc.rel_path` 与 `meta.extracted`，语料书的正文是 `sources/*.md`、原件只在 `meta.pdf.rel_path`（`originals/*.pdf`）里，于是 PDF 变孤儿；catalogue 只失效 `anchors.jsonl`，`00_INDEX.md`/`sources.json`/`page_map.csv` 仍是旧内容；`<col>/.kb-butler/ocr/runs/<doc_id>-*` 永远不清；回收站只有 14 天 TTL 且没有入口，实际永不清理。
- `server/kb/service.py`：重写 `delete_doc(doc_id, store, collection, rebuild_catalogue=False)`——按 `_doc_file_refs()`（`rel_path` / `meta.extracted` / `meta.pdf.rel_path`，只收 `_DOC_OWNED_DIRS = sources|extracted|originals|notes` 下的相对路径）逐份搬进回收站，`_referenced_rel_paths()` 先算出被同库其它资料引用的集合，命中的只解引用不搬（`attach_pdf(copy=True)` 按 sha256 复用原件，删一本不能连累另一本）；`_trash_ocr_runs()` 整目录搬 OCR 工作目录；`rebuild_catalogue=True` 时 `_rebuild_catalogue_after_delete()` 重建 catalogue 并重建总索引（异常只记不回滚删除）。返回 `{files, shared_files, ocr_runs, catalogue}`。
- **顺带修一个真 bug**：`ingest.ingest_upload` 上传 PDF 时 `meta.pdf` 只记页数不记 `rel_path`，OCR 把正文改成 `extracted/*.md` 之后 `doc_pdf_info` 既拿不到 `meta.pdf.rel_path`、`doc.rel_path` 也已不是 `.pdf` → `GET /docs/{id}/pdfinfo` 404「该资料没有关联 PDF」（阅读器跳页失效、删资料也找不到原件）。现在上传即写 `meta.pdf.rel_path`，`apply_ocr_output` 再给老资料补一次兜底。
- `server/kb/httpd.py`：`DELETE /docs/{id}?rebuild_catalogue=1`；`POST /storage/prune` 接 `empty_trash`。
- `server/kb/quota.py`：`prune(..., empty_trash=False)`——为真时无视 14 天 TTL 清空回收站；`_delete_file(..., allow_protected=)` 只对 trash 放开 `originals/sources/index.sqlite` 保护（被删资料库整个目录进了回收站，不放开就一个字节都清不掉，只进不出）。
- Client：删除确认框加「顺带重建总索引」开关（`30-data.js` + `30-data.css`）；设置页新增「存储与回收站」区块（`40-shell.js`：分类用量 KV + 清理 / 清空回收站 / 刷新，两个 `UI.Confirm`）；`05-locale.js` 中英各 21 + 4 个键。
- `docs/API.md` 同步两个端点的新参数与返回字段。

**验证**

| 命令 | 结果 |
|---|---|
| `server/.venv/bin/python tests/e2e.py` | **84/84**（新增：删 PDF 资料连带 `originals/` 原件与 OCR 目录并重建 catalogue；两本共用原件删一本只解引用；`empty_trash` 当场清空；OCR 写回后仍保留 PDF 关联） |
| `server/.venv/bin/python tests/jobs_quota.py` | **108/108**（新增 empty_trash 四条） |
| `node tests/client.mjs` | **14/14**（zh/en 141 键对齐） |
| `node scripts/build-client.mjs --check` | ✓ **474.3 KB**，sha256 `a5fc319e1a10…` |
| `server/.venv/bin/python -m compileall -q server/kb` | ✓ |

## 2026-11-29 · P22 补丁：自带文本层 / 自带 OCR 的快路径

**问题**：`kind=text_layer` 的书原来整本直接 `get_text`，单页空白、扫描插页或文本层版面溢出时不会回退，留下空页；阶段 1 也容易为“统一流程”去调 OCR 参数。

**改动**：

- `server/ocr/run.py`：`_make_default_plan` / `_ensure_plan_engines` 对 `text_layer` 也保留 `ocr_engine`（vision/tesseract，若可用）；`_extract_page` 对 `text_layer` 与 `mixed` 一样逐页判断，空白/版面溢出才回退 OCR，记录 `source=text_layer|ocr` 与 `text_layer_rejected=short|layout`。
- `sample` 返回每页 `source` 与 `metrics.fallback_pages`，`needs_ocr` 把 fallback 页计入；`BatchManager.sample/page` 透传 `source`。
- `src/host/ocr-worker.js`：阶段 1 增加“文本层干净就直接交回”的快路径；自带 OCR 只修坏页，不整本重跑。阶段 2 用 `source` 区分文本层问题与识别问题。
- `server/ocr/profile.py` 的 notes、`docs/API.md`、`docs/ARCHITECTURE.md` 同步。

**实测**：`B04_gregorian_melodic_function.pdf`（363 页，`kind=text_layer`）`prepare` 0.08s，`sample` 1–3 页 1.52s；p1/p2 走 `text_layer`，p3 回退 `vision/ocr`，`fallback_pages=[3]`、`needs_ocr=True`。`tests/ocr_core.py` **243/0**。

**偏离 / 未做**

- 真实仓库里此前 OCR 过、`meta.pdf` 缺 `rel_path` 的书没有做迁移脚本：它们的 PDF 关联要等下一次 OCR 写回才补上；在那之前删这些书，`originals/` 里的原件仍会留下（届时 `POST /storage/prune` 也清不掉——它按目录扫，不按引用扫）。
- `prune` 仍然没有定时任务，只有界面入口 + 手动调用。

---

## P24 · 去掉回收站，删除即永久删除（用户第十轮：为什么不用主机回收站 / 为什么自建还要定时清）

**为什么原来是自建 trash（回答用户的两问）**

- 主机回收站不可移植：daemon 是后台进程，macOS `~/.Trash`、Linux `.local/share/Trash`、Windows `SHFileOperation` 三套 API 互不相通，还有「无桌面会话的 daemon 能不能用」的问题；而且仓库可能在别的卷/NAS 上（每卷各自的 `.Trashes`、网络盘根本没有），跨卷 move 会退化成整本 PDF 拷贝，遇到大文件就是卡住。
- 自建的 trash 能保住「恢复」所需要的那点元数据：文件改名成 `<时间戳>-<collection>-<文件名>`，目录名带 `collection_id`，加上审计日志里的 `docs.delete` 记录，才知道把它塞回哪本书的 `rel_path`/`meta.pdf` 里；主机回收站只有文件名。
- **但它确实是个坏设计**：没人负责清，TTL 没有定时器驱动，一年下来就是「只进不出」的第二份数据。用户的要求（删除 = 删除）比这个半吊子回收站更对。

**做**

- `service.delete_doc`：不再 `os.replace` 进 trash，直接 `os.unlink` 三处引用（`rel_path` / `meta.extracted` / `meta.pdf.rel_path`）；被别的资料共用的原件仍然只解引用不删（`attach_pdf(copy=true)` 按 sha256 复用）。OCR 工作目录 `<col>/.kb-butler/ocr/runs/<doc_id>-*` 用 `shutil.rmtree` 删掉。返回 `{doc_id, deleted:true, files, shared_files, ocr_runs, catalogue}`，审计 `result=deleted`。
- `service.remove_collection`：整目录 `shutil.rmtree`，返回 `{collection_id, removed, remaining}`；「最后一个库不许删」的保护不变。
- 删除掉 `_trash_file` / `_trash_dir` / `_stamp_trash_time` 与 `_trash_ocr_runs`（换成 `_delete_file` / `_delete_ocr_runs`）。
- `quota.prune` 的 trash 分支保留但降级为「清旧版本遗留」：新删除不再产生条目；`empty_trash` 语义不变（设置页按钮改成「清空旧回收站」）。`store.py` 建仓库时仍会建空的 `trash/`，只为兼容旧数据。
- 客户端：资料删除确认框改成「永久删除：正文、PDF 原件、笔记与 OCR 产物都会直接从磁盘移除，无法恢复」，按钮标题同改；资料库删除确认改成「含 PDF 原件、笔记与索引会从磁盘永久删除」，去掉「移入回收站」字样；设置页区块改名「存储」。
- `docs/API.md` 三个端点行同步。

**验证**

| 命令 | 结果 |
|---|---|
| `server/.venv/bin/python tests/e2e.py` | **84/84**（删除类用例改为断言「文件从磁盘消失、回收站里不出现」；整库删除断言目录被 rmtree；`empty_trash` 用例自己造一个旧 trash 目录再清） |
| `server/.venv/bin/python tests/jobs_quota.py` | **108/108** |
| `node tests/client.mjs` | **16/16** |
| `node scripts/build-client.mjs --check` | ✓ **475.0 KB**，sha256 `3cda5ee2b68b…` |
| `server/.venv/bin/python -m compileall -q server/kb` | ✓ |

**偏离 / 未做**

- 真实仓库 `~/KnowledgeButler/.kb-butler/trash/` 里还留着旧版本测试目录（1.0 MB），没有自动删除：设置页「清空旧回收站」或 `POST /storage/prune {empty_trash:true}` 一条命令清掉。
- 永久删除没有撤销：误删只能靠 Time Machine / 备份。整库删除仍然只有一次确认框（用户明确选择不加手输库名）。

---

## 补丁 · 阶段 2 复检暴露的二次归档与页码语义

**做**

- `BatchManager.archive`：先看 `fixes_pending` 再判 `status=archived`。已归档后追加 fix 不会被 `already: true` 短路；二次归档会重新 reassemble 并写回。
- `_maybe_done`：批次已是 `done` 时不再追加第二个 `done` 事件。
- `_fix_ocr_markdown`：`source_pdf` 优先取 `pdf_block.rel_path/source_path`，只有 doc 源路径确实是 `.pdf` 才回退；二次归档不再把 `source_pdf` 改写成 `extracted/*.md`。`doc.title` 等于 slug/doc_id 时保留 OCR 运行稿识别出的真实书名。
- `kb_ocr_page` / `GET .../pages/{n}`：`page` 明确为书页码；新增 `pdf_page` 参数与 `GET .../pages/pdf/{n}` 路由；返回 `{book_page, pdf_page, book_page_mapped}`。MCP 描述同步。
- 阶段 2 prompt 说明 `page` 是书页、`pdf_page` 是 PDF 页。
- 阶段 2 的工具限制：会话创建后用 `agent.ctx.tools.restrict({deny})` 收掉 `bash`/`pwsh`/`powershell`/`web_*`/`job_*`/`subagent`/`workflow`/`plugin_*`/`browser_*` 等；只保留 `read`（看页图）与 `mcp__kb__*`（review/fix/archive）。这是工具层硬限制，不再依赖 prompt。阶段 1 仍需 bash 改代码/跑测试，因此不限制。

**验证**

| 命令 | 结果 |
|---|---|
| `server/.venv/bin/python tests/ocr_batches.py` | **33 checks, 0 failed**（新增二次归档、source_pdf、真实书名、pdf_page 参数用例） |
| `server/.venv/bin/python tests/mcp_selftest.py` | **18 tests OK** |
| `server/.venv/bin/python server/mcp_server.py --selftest` | **8/8 PASS** |
| `server/.venv/bin/python -m compileall -q server` | ✓ |

**偏离 / 未做**

- 阶段 1 的“整仓可写 + 事后 git status 门禁”未改；若需要强隔离，要另做 worktree/commit-diff 方案。

---

## 补丁 · 用 Lesson1 / Lesson3 重写两个阶段提示词

**做**

- `src/host/ocr-worker.js` 的 `stage1Prompt`：从「抽 2–4 页 → 改代码 → 跑测试」扩成「先侦察 → 失败模式分类 → 最小改动 → 交回」。
  - 要求先做书型/页型清单：正文、密集图/表/谱、章首/标题、跨页/2-up、脚注/边注、封面/版权/空白；批量 >1 本时跨书抽样。
  - 失败模式分 A–G：取图/方向/跨页、文本层/引擎/语言、版面（页眉页脚/分栏/脚注/图内文字混入正文）、页码/偏移、题注与编号、段落/标题/表格结构、图表/图片/谱面/装饰边框误判。
  - 把 Lesson1 的方法写成硬要求：一次只改一个变量、记录改前信号（行数/字符数/置信度/区域数/锚点数/异常字符率/引用解析率）、新规则至少在 3 类页面成立、批量 >1 本至少在 2 本不同书型复验、频次型规则标注「整书后复核」、检测器先问用途（删正文的假阳性宁可不删）。
  - 明确非乐谱内容：图表、插图、地图、表格、公式、手写、印章、多语言混排；图内文字不得混入正文，图题/表题/编号/单位/脚注要保留，没有编号体系时不要硬造锚点。
  - 保留原有写边界、venv 测试命令、`kb_ocr_stage1_done` 交回、门禁失败两次停下。
- `src/host/ocr-worker.js` 的 `stage2Prompt`：从「逐本 review/fix/archive」扩成「红标分诊 → 八步 → 四类残差 → 归档」。
  - 定义硬/软/人工三类红标，明确「QA 是绊线，不是分数，95% 不是法律」。
  - 八步：读 QA 与未解析列表 → 抽 3 条（不只看第一条）→ 回原页看页图 → 归类 → 判断类/实例 → 只修类并核对漂移 → fix/reassemble/QA → archive/park。
  - A/B/C/D 四类残差：题注/标签变体、编号体系不一致、题注缺失、外部转引；判定顺序 D→C→B→A；D 类永远不修。
  - 非乐谱内容：图表/图片/表格的图内文字、图题/表题/单位/脚注、行列错位；自然缺页/装订遮挡/空白页不硬补；手写/古文字保留 `[?]` 并 park；装饰边框不删正文。
  - 保留「没有 bash / 网络工具」边界、逐本串行、不生成新 PDF、归档后追加 fix 要重新 reassemble/archive。
- `tests/ocr_host.mjs` 增加阶段 1/2 提示词断言：先侦察、三类页面、图表、假阳性；QA 绊线、A/B/C/D、外部转引。

**验证**

| 命令 | 结果 |
|---|---|
| `node --check src/host/ocr-worker.js` | ✓ |
| `node tests/ocr_host.mjs` | **9 项通过** |
| `node scripts/build-client.mjs --check` | ✓（客户端未改） |

**偏离 / 未做**

- 提示词仍是单文件长文本，没有拆成按书型/内容类型动态拼接的片段；后续若书型差异大，可再做 `profile` 分支注入。
- 阶段 2 的「已归档后追加 fix」仍依赖 `archive()` 的二次写回，不在提示词里替代代码逻辑。

---

## 补丁 · OCR 阶段会话默认启用 Agent Teams

**做**

- `src/host/ocr-worker.js`：建好阶段 1/2 会话、写入审批策略后，调用 `agentTeams.setEnabled(agent, true)`。Team 服务与 `team_task_*` 工具已由 `dsh-base` 全局挂载，但每个新会话默认关闭，因此需要显式写 `team/mode`；打开后再发 prompt，第一步就能看到团队工具。
- 阶段 2 的 `tools.restrict` 不再 deny `subagent`/`subagent_fork`，否则团队建不出来。为不破坏阶段 2 的「无 bash/网络」边界，注册 `ctx.on('agent/created')`：如果新 Agent 的 `parentSession` 属于阶段 2 根会话（或已登记的子代理），就对它再下发一次同样的 `restrict`；这样团队子代理也只有 `read` + `mcp__kb__*`。
- 两个阶段的提示词各加一句团队用法：阶段 1 可拆侦察/页型/只读检查（仓库写授权只发主会话），阶段 2 可按书/页拆复核；都要求主会话统一跑测试、fix、reassemble、archive，teammate 不归档、不改代码。
- 新增设置 `ocrTeam`（默认 `true`）与设置页开关；关掉后仍按单会话执行，提示词里的团队句也保留「没有 `team_task_*` 就单会话」的降级说明。

**验证**

| 命令 | 结果 |
|---|---|
| `node --check src/host/ocr-worker.js` | ✓ |
| `node tests/ocr_host.mjs` | **9 项通过**（新增两阶段 `setEnabled`、阶段 2 子代理 `agent/created` 追发限制） |
| `node tests/host.mjs` | **40/40**（设置白名单 15 键） |
| `node tests/client.mjs` | **16/0** |
| `node scripts/build-client.mjs` | ✓ 478.6 KB，sha256 `09d68b3015b9…` |

**偏离 / 未做**

- 还没在真实 DSH 里重载插件验证：Team 工具是否在第一步就出现、阶段 2 子代理的限制是否真的在第一步前生效。这两点需要重载后新建一个批次观察。
- Team 只在根会话上启用；已存在的旧阶段会话不会追溯打开。

---

## 补丁 · P0/P1 归档门与 verify（2026-11-29）

**做**

- 归档门收紧：`archive` 的 `force` 只在批次创建时 `force=true` 才允许；`fixes_missed` 非空直接 409；有待应用 fix 先 reassemble；非 force 必须先 `verify.ok`，且 md sha256 / fixes 数与 verify 时一致；二次归档用 `archived_fixes_count` 比较，不再被 `already` 短路。
- 新增 `verify`：统计 page_map 去重书页数、页标数/缺失/多余、重复页标、`duplicates.json` 的重复扫描页、NUL、QA、missed/pending；结果写入 `book.verify`，`archive` 前必须先跑。
- `fix` 校验：页码必须存在；`find` 非空、不含页标、≤2000 字符、在当前页唯一命中；`text` 不含页标、≤20000；不合法整批 400，不入库。
- QA 口径：`page_conservation` 按 `page_map` 去重书页算 expected，重复页标直接 fail；`page_monotonic` 允许 page_map 里不存在的源书缺页（source gap）；`REF_RE` 不再跨空白拼 `Figure 2. 31`；谱例页（有 anchors 的页）的裸数字不计噪声；`noise_residue` 仍保留严格阈值。
- 重复扫描：`run.duplicates()` 用 0.22 倍灰度 16×16 aHash + 墨迹比例，缓存键含 pdf_sha 与阈值；真实 164 页书只报 p53/54。
- NUL：`assemble` 写 `book.md` 前剥 NUL，`reassemble` 写回前再剥一次；`kb_ocr_page` 的提示改为 `read_image`。
- `kb_ocr_review` 支持 offset/limit（默认 60000），并返回 `md_path`；新增 `kb_ocr_verify` MCP 工具（工具总数 25）。
- 阶段 1/2 提示词同步：阶段 1 先看 `duplicates`、跑 QA 契约；阶段 2 必须 verify 后 archive、禁止 force、missed/重复/NUL 先修或 park。

**验证**

| 命令 | 结果 |
|---|---|
| `server/.venv/bin/python tests/ocr_core.py` | **243/0** |
| `server/.venv/bin/python tests/ocr_batches.py` | **44/0** |
| `server/.venv/bin/python tests/ocr_worker.py` | **38/0** |
| `server/.venv/bin/python tests/mcp_selftest.py` | **18 OK** |
| `server/.venv/bin/python server/mcp_server.py --selftest` | **8/8** |
| `node tests/ocr_host.mjs` | **9 项通过** |
| `node tests/host.mjs` | **40/40** |
| `node tests/client.mjs` | **16/0** |
| `node scripts/run-e2e.mjs` | **84/84** |
| `node scripts/build-client.mjs --check` | 477.7 KB sha256 `5568537481ca…` |

真实 164 页书只读复核：新 QA `page_conservation` 318/318 但检出 p98 重复页标而失败（旧实现 318 vs 164 的误报消失），`page_monotonic` 因 p98 重复失败，`reference_resolution` 85.67，`noise_residue` 19，`abnormal_chars` 0.0331%，2/6；`duplicates()` 只报 p53/54。这些是书本身的待修项，阶段 2 应 verify → fix/park，不能 force 归档。

**偏离 / 未做**

- 阶段 2 的 bash/网络仍按用户明确选择保留；本次不再收紧。
- 阶段 1 仍对整个仓库根有写权限，门禁是事后审计（可被 `git add/commit` 绕过）；安装时权限确认、阶段 1 新 workspace 真机验证尚未做。
- 客户端尚未展示 `verify`/`fixes_missed` 细节，agent 侧已可用。

## 2026-11-29 · P0/P2：release 闸门、待处理页与阶段 2 preset

**做了什么**

- 阶段 2 不再用「发布后 `tools.restrict`」兜底：新增 `ocr-review` preset（`cordis.patch.yml`），作用域创建期就不装 `tool-bash`/`tool-web`/`tool-jobs`/`tool-schedule`/`tool-office`/`plugin_*`，只留文件读/搜索、subagent/team、`tool-ask-user`、`tool-todo` 与 kb MCP。阶段 2 建会话失败不回退 `standard`，避免静默退回全工具。
- `verify` 从布尔升级成 findings：每条 `{id,kind,title,message,blocking,waivable,detail}`；重复扫描分 `confirmed`（阻塞、不可豁免）与 `suspected`（可豁免，不阻塞 verify.ok）。
- 新增逐书 `release`：`POST /ocr/batches/{id}/books/{doc}/release {reason, waived[], by}` 与 MCP `kb_ocr_release`；豁免单绑定 `md_sha256/fixes_count/verify_checked_at`，`fix/reassemble/retry` 会清掉它；硬项（缺页、页标数、NUL、confirmed duplicate、missed fix）永不可放行。
- `archive` 改为 release 制：无 release 且 verify 不过 → `release_required`；release 过期 → `release_stale`；豁免没盖住全部 blocking → `release_incomplete`；force 仍只在批次创建时开启。
- 阶段 1 门禁加 `snapshot_sha256`（`server/ocr/*.py` + `tests/ocr_core.py` 内容哈希），即使批次创建前三份文件已经 dirty，`stage1_done` 也能检出改动；`gate.status` 的 git 路径差集保留作审计。
- `reopen_stage2` 清 `stage2_session_id`/`error`/每本 `verify`/`release`，parked 回 `ocr_done`；插件因此能重新建阶段 2 会话。
- 客户端新增「待处理」主导航与徽标：4s 轮询 `GET /ocr/batches?all=1`，逐书显示 park_reason、verify findings、缺页硬项、证据、release 表单（reason/by/豁免项）→ release → archive；`done` 批次的历史默认折叠，可重开阶段 2。
- 阶段 1/2 提示词把团队协作从「可选」改成必做：批量 >1 本先 `team_task_create` 拆只读侦察；阶段 2 每本书至少一条任务，verify 只剩可豁免项时不得自行 release，必须 park 并列出 finding id。

**回归**

| 命令 | 结果 |
|---|---|
| `server/.venv/bin/python tests/ocr_core.py` | **259/0** |
| `server/.venv/bin/python tests/ocr_batches.py` | **85/0** |
| `server/.venv/bin/python tests/ocr_worker.py` | **38/0** |
| `server/.venv/bin/python tests/mcp_selftest.py` | **18 OK** |
| `server/.venv/bin/python server/mcp_server.py --selftest` | **8/8** |
| `node tests/ocr_host.mjs` | **9 项通过** |
| `node tests/host.mjs` | **41/41** |
| `node tests/client.mjs` | **19/0** |
| `node scripts/run-e2e.mjs` | **84/84** |
| `node scripts/build-client.mjs --check` | 599.1 KB sha256 `930c70bccfe4…` |

真实批次 `b-20261129220849-eb3f78` 的只读复核（在批次副本上）：书 1 的 22 对 aHash 现在归为 `suspected`（不阻塞，可逐条 waive），书 2 只剩 `qa:reference_resolution` 一条 blocking+waivable；release 后再 archive 的闸门已用副本验证通过，改内容后会返回 `release_stale`。

**未做**

- 尚未真实 DSH 重载后验证阶段 2 `request/header` 确实没有 `bash`；需新批次。
- 阶段 1 仍对整个仓库根有写权限，安装时权限确认未做。
- 错误报告笔记的 `batch/status/resolved` 元数据、issue store 与 anchors 重建属于 P1，未做。

## 2026-11-30 · PDF 跳转（P0/P1/P2）：对话内按轮维护 + 双页号校验

**做了什么**

- 服务端：`pdflink.pdf_page_to_book` 反查（book_to_pdf 往返复核 → page_offset → 不猜 spread）；`service.search` 为 PDF 命中补 `pdf_page`/`anchor`（失败静默、不影响检索）；`doc_pdf_info` 增加 `pdf_page` 入参并返回 `book_page`；`httpd` pdfinfo 路由透传 `pdf_page`；`mcp_server` 检索结果随 daemon 字段自动透出。
- 宿主工具：`kb_jump` 支持可选 `pdf_page`；`formatSearch` 输出 `书 p.N → PDF M · 锚点`；`promptText` 要求引用时同时写书页与 PDF 页。
- 宿主层：新增 `src/host/jumps.js`（推荐语气/诊断句排除、slug 解析、双页号与锚点校验、每轮 8 条/全对话 100 条、answer_sig 缓存、原子写）与 `src/host/retrieval.js`（跨库检索合并）；`index.js` 增加 GET/POST `/session/{sid}/jumps`、`/jumps/scan`、`/jumps/settings`、`/session/{sid}/search`，`state.jumps={enabled,total}`，scan/settings 清 stateCache。
- 客户端：DockBar 保留 lead 开面板、删除「面板」按钮，搜索改为就地展开 InlineSearch、新增「PDF 跳转 N」按钮与 JumpPopover（开关、按轮列表、重新扫描）；新增 JumpRow 注册 `conversation.chat.turnTail`（order 90，≤2 条 + 「还有 N 页」）；`KBReader.open` 支持显式 `pdfPage`，点击直接落到 PDF 页。
- 文档：`docs/API.md` 增 §3.3.2 与检索字段说明；`docs/PLAN-P16-UI.md` 更新面 A/面 C 与路由；README 更新 DockBar 行为。

**回归**

| 命令 | 结果 |
|---|---|
| `python3 tests/pdf_catalogue.py` | **181/0** |
| `node tests/jumps.mjs` | **12/12** |
| `node tests/host.mjs` | **45/45** |
| `node tests/client.mjs` | **21/0** |
| `node tests/reader.mjs` | **14/0** |
| `node scripts/build-client.mjs --check` | 7 JS / 5 CSS，599.8 KB，sha256 `b2c1bb1caa07…` |
| `node scripts/check-pdf-jump.mjs`（真实 baroque） | 4 项通过；反查 `pdf_page=145` → `book_page=124` |

真实数据：`baragwanath_solfeggio_2020` 书 p.124 ↔ PDF 145 ↔ Ex. 6.30 已由新 daemon 的 pdfinfo 与检索 enrichment 验证。

**未做 / 注意**

- 运行中的 DSH 仍加载旧 `index.js`（内存 BUILD_ID 与新 `server/` 文件不符），需要重启 DSH 或重载 knowledge-butler 插件后新路由/新前端才生效；重启前 daemon 会因 build-id 失配每 ~10s 被重启一次，属暂时现象。
- 裸 `p.N` 不解析（保守策略）；1900–2099 页号按年份丢弃；anchor 仅比较数字后缀；无 slug 且该轮无唯一工具 slug 时跳过。
- 客户端窄屏 680px 以下用底部抽屉；turnTail 未注入 sessionId 的版本会跳过 JumpRow。

## 2026-11-30 · 修复：回答里反引号 slug 引用导致「PDF 跳转 0 条」

**现象**：测试会话 `session-a6c32e14-b9b2-4ccb-82fa-feee387cbdf3` 的回答按规范写成 `` `solfeggiare_guide p.2`（PDF p.2） ``，宿主 state 显示 `jumps.total=0`；手动 `POST /jumps/scan {turn:1}` 返回 `jumps:[]`、`skipped:[{reason:'doc-ambiguous'}]`。

**根因**：`src/host/jumps.js` 的 slug 正则边界类不含 Markdown 反引号，回答里的显式 slug 都在代码引用内（`` `slug p.N` ``），一个也没解析出来；该轮工具又检索了 3 本书，没有唯一工具 slug 兜底，所有提及都 `doc-ambiguous`。

**修复**（`src/host/jumps.js`）：

- slug 边界增加反引号、`|`、`>`（`` ` ``|> 等），能识别 `` `slug p.N` ``；
- slug 与 `p.N` 之间允许闭引号和可选「书」，识别 `` `slug` 书 p.N ``；
- 同一句里按「距离最近的显式 slug」归位，而不是只继承上一句的 slug；表格行「Ex. 5.6 … | `baragwanath… p.66`」不再把锚点挂到上一行的书上。

**回归**：`tests/jumps.mjs` 增加 2 个用例（反引号 slug + 无工具调用；表格 anchor 在 slug 前），现 14/14；host 45/45、client 21/0、reader 14/0、pdf_catalogue 181/0、build:check 通过。真实 a6c 会话正文（真实 docsBySlug + 真实 pdfinfo）重跑解析得到 8 条 verified（上限 8）：solfeggiare 书 2/3/10/11/13/15 与 baragwanath 书 66→87 Ex. 5.6、71→92 Ex. 5.10。

**注意**：本次改的是宿主代码，仍需重启 DSH/重载插件后生效；0 条结果不落盘，重启后打开该会话会自动重扫。

## 2026-11-30 · 修复：release 空豁免单 / 软项被误禁用 / 结构硬项 override

**现象**：批次 `b-20261129220849-eb3f78` 的第二本书在「待处理」里点「放行并归档」，UI 显示「已放行，但归档失败：release 还没有覆盖全部阻塞项（硬项永远不能放行）：qa:reference_resolution」。截图里 `引用解析率 未达标` 复选框是灰的，无法勾选；`batch.json` 的 release 记录却是 `waived=[]`。

**根因**：

1. 客户端 `pendingVerifyFindings()` 用 `f.waivable !== false && f.blocking !== true` 归一化，把所有 `blocking=true` 的 finding 强制成 `waivable=false`；服务端明明给了 `qa:reference_resolution` 的 `waivable=true`，UI 仍禁用复选框。
2. `BatchManager.release()` 对 `uncovered` 非空仍写入 release 并返回 `released:true, ok:false`，客户端随后无条件 archive，产生「已放行、归档失败」的半张单。
3. 归档错误文案把所有未覆盖项都叫「硬项」，把软项和结构硬项混为一谈。

**修复**：

- `client/src/30-data.js`：以服务端的 `waivable` 为准，`blocking` 与 `waivable` 拆成两条独立的轴；行摘要同时显示 `硬项`/`可豁免`。
- `client/src/30-data.js`：确认按钮在理由为空或阻塞项未全选时禁用；未勾选时显示具体缺项；release 失败不再自动 archive。
- `server/kb/batches.py`：`release()` 未覆盖全部 blocking 时 409 `release_incomplete` 且不落盘；结构硬项必须 `override=true` + `acknowledge`（≥4 字）才放行；放行记录写 `override/hard_waived/acknowledged/quality`。
- `server/kb/batches.py`：`_check_archive_gate()` 对硬项再核 override；`archive()` 把 `quality=incomplete` 传给 `apply_ocr_output`，写入 `meta.ocr.quality`；返回 `quality`。
- `server/kb/service.py`：`apply_ocr_output(..., quality="verified")`，`meta.ocr.quality` 持久化。
- `server/kb/httpd.py` / `server/mcp_server.py`：release 透传 `override`/`acknowledge`；MCP 工具描述更新。
- 客户端新增「仍要归档（接受结构缺陷）」二次确认区：开启后硬项可勾选，必须输入本地化确认语；归档后资料带 `quality=incomplete` 标记。

**回归**：

| 命令 | 结果 |
| --- | --- |
| `tests/ocr_core.py` | **259/259** |
| `tests/ocr_batches.py` | **89/89**（新增未覆盖不落单、硬项确认语、override 归档 quality） |
| `tests/ocr_worker.py` | **38/38** |
| `tests/mcp_selftest.py` | **18 OK** |
| `mcp_server.py --selftest` | **8/8** |
| `node tests/ocr_host.mjs` | **9/9** |
| `node tests/host.mjs` | **45/45** |
| `node tests/client.mjs` | **21/0**（fixture 改成 blocking+waivable 的 `qa:reference_resolution`，断言复选框可用、未勾选禁用提交、waived 正确） |
| `node tests/reader.mjs` | **14/0** |
| `node scripts/run-e2e.mjs` | **84/84** |
| `node scripts/build-client.mjs --check` | 7 JS / 5 CSS，606.4 KB，sha256 `2b1be1078e86…` |
| `node scripts/check-pack.mjs` | 962061 B / 111 文件 |
| `node scripts/check-paths.mjs` | 4 处一致 |

**注意**：Python 改动需重启 butlerd；客户端改动需重载 link 插件/重启 DSH。已存在的半张 release 记录（`waived=[]`）不会自动修复，重新勾选后 release 会覆盖它。

## 2026-11-30 · PDF 跳转数据源增强：工具核对的页进入候选

**问题**：测试会话 `session-8cdc9b10-…` 只出 2 条跳转。回答后半段的「见 p.279（PDF p.300）」「见 p.281–283」没有重复写 slug，段落级 slug 继承拿不到文档；「说明…不是硬性体裁标记」整句又被过宽的诊断过滤（含 `说明`）丢掉；结果只剩两处显式 slug 引用。

**改动**：

- `index.js` 的 `turnEvents` 收集该轮 `kb_jump`/`kb_get` 的 `{slug,page}`（含 `pdf_page`），`scanTurn` 合并进候选（工具页优先于正文）；回答正文仍保留，作为「明确让用户回看」的补充。
- `src/host/jumps.js` 诊断词去掉过宽的 `说明`（`若/如果` 已能覆盖假设句）。
- 客户端跳转行不再无条件拼 `Ex. `，锚点自带 `Ex.`/`Fig.`/`例` 时原样显示，修掉「Ex. Ex. 6.2」。
- docs/API.md §3.3.2 与 BUILDLOG 同步。

**验证**：该会话真实数据重跑解析 7 条（baragwanath 278/279/280/281/283、counterpoint 107、paisiello 73，全部 verified，上限 8）；`tests/jumps.mjs` 新增「回答没写页时工具核对的页也进入跳转」用例，15/15；host 45/45、client 21/0、reader 14/0；client 重建 606.5 KB sha256 `21197bb4996f…`。

**注意**：宿主与前端都有改动，需重启 DSH/重载插件；重启后该会话 force 重扫即可看到 7 条。

## 2026-11-30 · 旧 partimento_kb 质检记录回填

**问题**：`partimento_kb` 的 41 本旧书在旧库里已有六节 QA 报告，但当前插件只读 `meta.ocr.qa`，旧数据只有 `meta.qa`，列表全显示「未质检」。正文 `partimento_kb/kb/books/<slug>.md` 与 `~/KnowledgeButler/baroque/sources/<slug>.md` 经 sha256 校验 41/41 完全一致。

**改动**：

- `server/kb/legacy_qa.py`：解析旧六节报告并生成插件 `meta.ocr`（六项 `qa.checks`、`qa.stats`、`quality="partimento_kb-legacy"`、`reviewed=false`）；写前校验正文 sha256；已有本站 OCR 记录默认跳过。
- 映射：页数守恒、页码单调、引用解析率（`不适用` 视为通过）、锚点密度、噪声残留、字符异常率。
- `tests/legacy_qa.py`：5 项解析/映射契约。
- `docs/LEGACY-QA-IMPORT.md` 与 README 测试表同步。

**执行**：dry-run `would_write=41 skipped=0`；正式写入 `written=41`。分布 18 本 6/6、11 本 5/6、10 本 4/6、2 本 3/6。daemon 列表已回读 `quality.checks/checks_ok/citation_rate/summary`，如 `bach_precepts_1994` 4/6、64.8%，`gjerdingen_galant_2007` 5/6、95.4%。

**注意**：只改 `index.sqlite` 的 `meta_json.ocr`，不改正文/索引；`reviewed=false` 表示历史回填，不是本站复核。

## 2026-11-30 · PDF 跳转改为「kb_jump + recommend:true」显式信号

**问题**：上一版把该轮所有 `kb_get`/`kb_jump` 带页调用都收进候选，模型读完发现「不是想要的」、回答里根本没提的页也会出现在跳转列表；`kb_get` 是研究性阅读，不等于「要让用户回看」。

**改动**：

- `src/host/agent.js` 的 `kb_jump` 增加 `recommend`（boolean）参数：`true` 表示这一页要用户回看/对照，宿主会收进本对话的 PDF 跳转列表；工具描述与提示段同步说明「只是自己核对、不打算让用户看的页不要带」。带 `recommend:true` 且页号能换算时，工具输出追加「已记入本对话的『PDF 跳转』列表」。
- `index.js` 的 `turnEvents` 只收 **名字为 `kb_jump` 且 `arguments.recommend === true`** 的 `{slug, page|pdf_page}`；`kb_get` 与未带 `recommend` 的 `kb_jump` 一律不收。回答正文仍按推荐语气解析，作为补充来源。
- `tests/jumps.mjs` 的 turn 5 改为：`kb_jump(page:50, recommend:true)` 收、`kb_jump(page:60)` 不收、`kb_get(page:70)` 不收；断言只出 1 条 50，daemon 掉线后的历史 total 相应改为 4。
- `tests/host.mjs` 增加 `kb_jump.recommend` 参数与提示段 `recommend: true` 的断言。
- `docs/API.md` §3.3.2 数据源说明同步（只收显式推荐页）。

**验证**：`node tests/jumps.mjs` 15/15、`node tests/host.mjs` 45/45、`tests/client.mjs` 21/0、`tests/reader.mjs` 14/0、`tests/pdf_catalogue.py` 181/0、`build-client.mjs --check` 606.5 KB sha256 `21197bb4996f…`。

**注意**：旧会话日志里的 `kb_jump` 没有 `recommend` 字段，force 重扫后工具页不再进入列表，只剩回答正文里能解析出的页；新会话需模型按提示带 `recommend: true` 才会有工具页。宿主与提示段都有改动，需重启 DSH/重载插件。

## 2026-11-30 · 修复 kb_jump `recommendedBook is not defined`

**现象**：`kb_jump({slug:"compendium_zh", page:90, recommend:true})` 返回 `Error: recommendedBook is not defined`。原因是上一次补丁把 `let recommendedBook = 0;` 的插入点匹配到了 `kb_get` 的 `if (hasPage)`（同名片段先出现），而 `kb_jump` 分支的赋值/标记判断没有声明；运行中的插件恰好加载了这版中间构建。

**改动**：

- `src/host/agent.js`：删掉 `kb_get` 里误插的 `let recommendedBook = 0;`；`kb_jump` 的声明保留在 `execute` 内、`try` 之前，与 `recommendedBook` 的赋值/判断同作用域。
- `tests/host.mjs`：fake daemon 的 C011 改为 PDF 资料并补 `/docs/d1/pdfinfo` 映射；新增执行级断言——`kb_jump({page:49, recommend:true})` 必须含「书 p.49 → PDF 第 49 页」与「已记入本对话」，不带 recommend 的调用不得出现标记。这条会直接暴露未声明变量（旧测试只验 schema，测不到）。

**验证**：`node tests/host.mjs` 45/45、`node tests/jumps.mjs` 15/15、`tests/client.mjs` 21/0、`tests/reader.mjs` 14/0、`python3 tests/pdf_catalogue.py` 181/0，`build-client.mjs --check` 通过（606.5 KB，sha256 `21197bb4996f…`）。

**注意**：这是一次宿主侧回归；需重启 DSH/重载插件后才生效，重启后 `kb_jump` 带 `recommend:true` 会正常输出并进入跳转列表。

## 2026-11-30 · 修复：自动「PDF 跳转」为 0，手动「重新扫描」才有

**现象**：`session-a4c21c60-fc28-4914-af1e-b67d8f09f411` 轮末的 PDF 跳转行不出现或 0 条；用户点状态条浮层里的「重新扫描」才出现 8 条。会话日志里 `kb_jump` 已带 `recommend:true`、工具输出也有「已记入…」标记，宿主 `session-jumps.json` 里的 8 条是手动扫描写入的，自动扫描从未发出请求。

**根因**：`conversation.chat.turnTail` 的渲染参数只有 `{turn, seq, openFile}`（`assistant-actions` 只有 `{messageId}`），不带 `sessionId`。`client/src/46-agent.js` 的 `mount()` 注册轮末行/存笔记槽位时没有传 `inject`，组件 `props.sessionId` 为 `undefined`，`JumpRow` 的 effect 第一行就直接 return，自动 `POST /jumps/scan` 从未发生。Dock 状态条不受影响，因为 `conversation.input.dock` 的渲染参数里带 session。

**改动**：

- `client/src/46-agent.js`：新增 `slotInject(value)`（字符串或 `{sessionId}` → `{sessionId}`），给 `conversation.chat.assistant-actions`（保存按钮）与两条 `conversation.chat.turnTail`（跳转行 order 90、轮末提示 order 95）注册补 `inject`。
- `JumpRow` 的自动扫描改为 500/3000/9000ms 退避重试：拿到跳转或宿主返回 `scanned_at` 即停；网络失败也重试，卸载时清 timer。这样即使轮末行在流式过程中先挂上、第一次扫到半截回答，也会在回答写完后补扫。
- `tests/client.mjs`：新增「三个注册的 inject 能拿到 sessionId」断言；轮末行用例给 POST scan 返回 `scanned_at`，避免留下跨用例定时器。

**验证**：`tests/client.mjs` 22/0、`tests/reader.mjs` 14/0、`tests/host.mjs` 45/45、`tests/jumps.mjs` 15/15、`tests/pdf_catalogue.py` 181/0，`build-client.mjs --check` 通过（608.0 KB，sha256 `5f291ee83beb…`）。

**注意**：需重启 DSH/重载插件后生效；在 a4c21c60 会话里重启后应直接读到手动扫描已写入的 8 条；新会话轮末会自动出现，若首轮没等到可点「重新扫描」（force）。

## 2026-11-30 · 笔记升级为跨 Store 的全局库

**改动**：笔记从「每个资料库一份、混在 collection 的 index.sqlite」升级为 daemon 运行目录下唯一的 `<runtime>/notes.sqlite` + `<runtime>/notes/*.md`，跨所有 store 共用，不再有 `collection_id` / `collection` / `line` 归属。

- 新增 `server/kb/global_notes.py`：`GlobalNotes`（ensure/summary/list/get/create/update/delete/search/rebuild/reset/drop_legacy_notes），md 为唯一真相，SQLite 可重建。
- Service/HTTP/MCP 的笔记 API 全部改为全局；旧 `/collections/{id}/notes` 保留兼容但忽略 collection。
- `target=notes` 只查全局笔记库；`target=all` 资料限当前 collection、笔记全局，按 25% 配额合并；`kb_get` 支持笔记 slug/note_id。
- 启动默认 drop 各 collection 的旧测试笔记（移到 `<store>/.kb-butler/trash/legacy-notes/`），不迁移。
- 客户端笔记页去掉 collection/line 依赖，新增「清空」确认框；概览笔记数改读全局 `index.notes`。

**验证**：`tests/e2e.py` 84、`tests/mcp_selftest.py` 18、`tests/host.mjs` 45、`tests/client.mjs` 22、`tests/jobs_quota.py` 107、`tests/global_notes.py` 2；`npm run build` 通过。

**注意**：需重启 DSH/重载插件；重启后 daemon 会 drop 旧 collection 里的测试笔记，并创建全局空笔记库。

## 2026-11-30 · P0-1：无印刷页码的 PDF 改用合成页号

**现象**：`what_are_schemas`、`cher_marches_part_11` 这类 0 页标、QA 6/6 的书被 `verify` 判成 `markers:missing`。根因不是 OCR 失败，而是 `_build_page_map` 找不到印刷 folio 时留下 `book_page=None`，正文写 `p.??/pdf.N`，`verify` 又用 `stats.pages` 当 expected，于是 0 个页标对 N 页。

**改动**：

- `server/ocr/run.py`：plan 新增 `numbering: auto|folio|synthetic`（默认 `auto`）。`auto` 在整本没有可靠 folio 时退配合成页号；`synthetic` 显式按 PDF 页号编号；显式 `folio` 仍严格保留未知页标。合成时 `book_page=pdf_page`，`page_source="synthetic"`；跨页扫描左页 = `2×pdf−1`、右页 = `2×pdf`。
- `_offset_text` 写「book = pdf（无印刷页码，合成页号 = PDF 页）」；`_render_markdown` 加 `numbering: synthetic-pdf` frontmatter 与「不是纸书页码」阅读约定；`assemble` 的 frontmatter 同步。
- `server/kb/service.py` 的 `_FRONTMATTER_KEYS` 保留 `numbering`，二次归档不丢。
- 真实 no-folio 书副本验证：`what_are_schemas` 5 页，合成后 `page_map` 1–5、页标 1–5、QA 6/6、`page_offset` 明确合成；显式 `folio` 仍保留 `p.??/pdf.1`。
- `tests/ocr_core.py` 新增 `test_synthetic_page_numbering`：无 folio 自动合成、显式 folio 不伪造、显式 synthetic 覆盖 folio。

**验证**：`tests/ocr_core.py` 281/0；`tests/ocr_batches.py` 94/0；`tests/ocr_worker.py` 38/0；`tests/mcp_selftest.py` 18 OK；`mcp_server.py --selftest` 8/8；`node tests/ocr_host.mjs` 9；`node tests/host.mjs` 45/45；`node tests/client.mjs` 22/0；`node tests/reader.mjs` 14/0；`node scripts/run-e2e.mjs` 86/86；`build-client --check` 610.5 KB sha256 `61dc58ef830f…`。

**注意**：Python 改动需重启 butlerd 才生效；已有 run 的 `plan.json` 没有 `numbering` 时按 `auto` 处理，重新 assemble 即可。P2 独立任务已改为「非破坏性辅助层、无中间产物」，见 `docs/SPEC-P2-PDF-AUX.md`。

## 2026-11-30 · P2：非破坏性辅助层（页级标注 / 阅读器高亮 / 清理审计）

**目标**：OCR 后库内只留 `extracted/*.md` + `originals/*.pdf`；所有辅助信息只写 MD frontmatter、资料 meta 或运行目录，不改原 PDF、不生成 optimized/annotated/sidecar PDF。

**改动**：

- `server/ocr/run.py`：`assemble` 生成 `page_annotations`（页眉/页脚/题注/谱例，字段 `{id,pdf_page,book_page,kind,bbox,text,source,confidence}`），写 `run_dir/annotations.json`，`stats.annotations` 计数；`files.annotations`。
- `server/kb/batches.py`：`annotate()` 补人工标注到 `annotations.manual.json`，校验页码/kind/bbox/文本；`_annotations()` 合并自动+人工；`page()` 返回当页标注；归档时把合并结果交给 `apply_ocr_output`。
- `server/kb/service.py`：`apply_ocr_output` 写 `meta.ocr.page_annotations` 与 `meta.pdf.numbering`；新增 `doc_annotations()`（已归档资料按 PDF/书页取标注）、`aux_audit()`（只允许 `originals/` 下的 PDF）、`aux_cleanup()`（只删运行目录临时 PDF）。
- `server/kb/httpd.py`：`GET /docs/{id}/annotations`、`GET /ocr/aux-audit`、`POST /ocr/aux-cleanup`、`POST /ocr/batches/{id}/books/{doc}/annotations`。
- `server/mcp_server.py`：新增 `kb_ocr_annotate`、`kb_ocr_aux_audit`、`kb_ocr_aux_cleanup`（工具 34）。
- `client/src/45-reader.js`：逐页模式请求 `annotations?pdf_page=`，按 `bbox` 叠加高亮层；`45-reader.css` 加 `.kbr-page-wrap/.kbr-anno-layer/.kbr-anno*`。
- `src/host/agent.js`：`kb_jump` 对 `numbering=synthetic-pdf` 提示「合成页号，不是印刷页码」。
- `src/host/ocr-worker.js`：阶段 2 提示词加入 `kb_ocr_annotate`（图题/表题/手写/谱例区域）与 `kb_ocr_aux_audit` 用法。

**验证**：`tests/ocr_core.py` 281/0；`tests/ocr_batches.py` 104/0（含原 PDF sha 不变、临时 PDF 审计/清理、标注入库）；`tests/ocr_worker.py` 38/0；`tests/mcp_selftest.py` 18 OK；`mcp_server.py --selftest` 8/8；`node tests/ocr_host.mjs` 9；`node tests/host.mjs` 45/45；`node tests/client.mjs` 22/0；`node tests/reader.mjs` 14/0；`node scripts/run-e2e.mjs` 86/86；`build-client --check` 613.1 KB sha256 `769e5485d10f…`。

**注意**：Python 改动需重启 butlerd；客户端需重载 link 插件/刷新；已有 run 的 `annotations.json` 在重新 assemble 后生成；只对已归档资料提供 `doc_annotations`，阶段 2 中途用 `kb_ocr_page` 取当前标注。

## 2026-11-30 · 阶段 2 连续修复：重建页标 / 解除重复误报

**背景**：`b-20261130125432-ec5b53` 迭代到第 4 轮仍有 16/18 本 parked。根因不是 OCR 质量，而是旧 run 整本没有印刷页码，`page_map` 的 `book_page` 全空；`verify` 退回 `1..pdf_pages`，旧 `〔p.??/pdf.N〕` 不被 `PAGE_MARK_RE` 识别，于是 `markers:missing` 被当成不可修的硬项，阶段 2 只能 park。

**改动**：

- `server/kb/batches.py`：`rebuild_page_map(batch_id, doc_id, numbering)` 用已有页缓存重新 `assemble`（不重新 OCR、不改原 PDF）：改 `plan.json.numbering`、重建 `page_map/book.md/frontmatter`、重放已有 fixes、重跑 QA；失败恢复旧 plan 与 md。`duplicates_decision(...)` 记录人工重复页判断，`verify` 读取 `duplicates.decisions.json`，把 `not_duplicate/keep_both` 的 pair 标为 resolved，不再进入 confirmed/suspected findings；不删页。
- `server/kb/httpd.py`：`POST .../page-map`、`POST .../duplicates`。
- `server/mcp_server.py`：`kb_ocr_page_map`、`kb_ocr_duplicates`（工具 36）。
- `src/host/ocr-worker.js`：阶段 2 删除“markers:missing / confirmed 直接 park”，改为先 `kb_ocr_page_map(synthetic)` 重建页标、再 `kb_ocr_verify`；重复页先抽两页核对，同版式误报用 `kb_ocr_duplicates(not_duplicate)` 解除；只有页图损坏/真缺页/真重复/NUL 才 park，且 park 前必须至少试过 page_map 或一条页级 fix；一本书必须走到 archive/park 才换下一本。
- `tests/ocr_batches.py`：page-map 重建、fix 重放、duplicates 决策入库。
- `docs/API.md`：补两条路由与 MCP 映射。

**真实验证（只读副本）**：16 本 parked 逐本 `rebuild_page_map(synthetic)` 后，7 本 verify 直接通过（`what_are_schemas`、`cher_marches_part_11`、`sala_elementi_small`、`books_to_read`、`fenaroli_book3`、`who_was_who`、`fellerer_1934`）；`fenaroli_realizations` 用 `duplicates(not_duplicate)` 解除 11-13 后通过；其余仍是 QA 软项或真实重复，留给阶段 2 修或人工放行。

**验证**：`tests/ocr_core.py` 281/0；`tests/ocr_batches.py` 110/0；`tests/ocr_worker.py` 38/0；`tests/mcp_selftest.py` 18 OK；`mcp_server.py --selftest` 8/8；`node tests/ocr_host.mjs` 9；`node tests/host.mjs` 45/45；`node tests/client.mjs` 22/0；`node tests/reader.mjs` 14/0；`node scripts/run-e2e.mjs` 86/86；`build-client --check` 613.1 KB sha256 `769e5485d10f…`。

**注意**：Python 改动需重启 butlerd；Host 提示词需重载 link 插件；已有 run 重建后 `book.md` 的页标会变成 `〔p.N〕`（合成页号，不是印刷页码）。
