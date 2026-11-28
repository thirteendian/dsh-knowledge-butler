# 构建记录

按 `KB_PLATFORM_PLAN.md` §14 的阶段记。每条只写「做了什么 / 怎么验证的 / 和计划哪里不一样」。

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
| `node tests/client.mjs` | **14/14** |
| `node tests/reader.mjs` | **13/13** |
| `server/.venv/bin/python tests/pdf_catalogue.py` | **164/164** |
| `server/.venv/bin/python tests/jobs_quota.py` | **104/104** |
| `server/.venv/bin/python tests/ocr_core.py` | **179/179** |
| `server/.venv/bin/python tests/mcp_selftest.py` | **18 tests OK** |
| `bash scripts/selftest.sh --mcp` | **8/8 PASS** |
| `node scripts/build-client.mjs --check` | ✓ **440.2 KB**，sha256 `277bd420692a…` |
| `node scripts/check-pack.mjs` | ✓ **664537 B / 95 个文件** |
| `node scripts/check-paths.mjs` | ✓ 4 处 |

跨批收尾：`embedding.base_url` 已真正进入 Provider 请求与缓存 key；`quota.prune` 空结果补 `dry_run`；client 设置页已消费 `/ping.mcp` 与 `python_error`；`/ping` 的 `mcp.tools` 是 Host 侧 15 工具清单（表示“已配置/缺依赖”，不是 MCP 进程存活）。MCP 本机 HTTP 客户端改为绕过系统代理（macOS 系统代理曾把 `127.0.0.1/health` 劫持成 503，已加回归用例 `test_daemon_client_bypasses_system_proxy`）。P2-11 的 token 路径以 `runtime.json` 0600 为准，daemon 仍兼容 `KB_TOKEN` 环境变量。

## 待办

- 端到端 p95：含远端 rerank 时约 0.7–0.8s；要把整条链路压到 150ms 量级，得让 rerank 可关/异步（新需求，未做）。
- OCR：单本 >300MB、批量 40 本、任务中途 kill 后 `interrupted → 续跑` 三条路径还没在真书上跑过（结构已具备）。
- `RERANK_POOL=24` 的上限：`k>24` 时仍只回 24 条（会标 `rerank_truncated`）；要更多得先考虑 rerank 成本。
- 2 字中文词仍走 LIKE（如「七音」57ms），库继续变大时是线性成本，后续可上 trigram/自定义词典。
- 笔记建议目前是规则触发（本轮检索/引用次数），没有「让 agent 判断该不该存」的模型回路；`propose_action` 需要注册同名 skill 才能用，属扩展项。
