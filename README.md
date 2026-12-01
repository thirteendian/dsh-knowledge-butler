# 知识管家（Knowledge Butler）

DeepSeek Harness 插件：一个本地知识库，**人翻得顺，agent 也查得准**。

- **资料**：书目/文档按领域（collection）入库，md / txt / pdf 自动切块建索引，读的时候能按页码跳。
- **笔记**：跨资料库的**一个全局笔记库**，不属于任何 collection；Markdown 书写，阅读器按 GitHub / VSCode 的样子渲染；稳定的 `note_id`，改名不断链。笔记索引与资料库索引完全分开。
- **学习线**：一条线记「学到哪、会了什么、还悬着什么、下一步做什么、什么该复习」，按 `rev` 写不互相覆盖。
- **学习面板**：主面板新增「学习」页，把学习域、知识点、关系与「域派生进度」画成一张径向图（节点打开笔记/PDF 证据）；可新建/选择/续学学习项目，也可以勾多个学习域做**逐域原子**联合训练。每个域单独一条训练事件、逐域显示 `from → to` 与事件 ID，部分失败单独标红，撤销走补偿事件（`POST /learning/trainings/{id}/revert`）。对话页 Dock 的「学习」按钮复用同一份 Host 绑定，可把当前会话绑到某条学习线。
- **核对原文**：正文里的 `[[slug#p49]]` 是**书页**引用；点一下，内嵌阅读器按这本书的 `book_to_pdf` 逐页表（来自 `kb/index/page_map.csv`）和 `page_offset` 换算成 PDF 页再打开（浏览器自带 PDF 引擎，整本可翻、可选中、可搜索）。分段偏移、扫成一页两页的都认。换算表里查不到这一页时，`GET /docs/{id}/pdfinfo?page=49` 的 `pdf_page` 是 `null`（不猜）；阅读器对 `unknown` 映射同样返回 `null` 并提示切到逐页，**不会把书页号硬当 PDF 页**，精确跳页依赖 `page_map` / `book_to_pdf`。
  - **旧库（升级前 OCR 的）跳页不必重导入**：新版本给 `page_offset.raw` 的解析加了兜底，重启 daemon 后 `[[C011#p49]]` 能换算到 PDF 28/29 —— 书页→PDF 页是读时换算，不依赖索引里有没有记这一页。
  - **但「按 p49 取正文」仍取决于页标**：`GET /docs/{id}?page=49`、`kb_get page=49` 要 OCR chunk 里有 p49 的页标；旧库跨页扫描只记了偶数书页（左页），所以按右页**引用正文**仍需重导入/重建索引。步骤：先保留旧 OCR run 目录（回滚用）→ 设置页对这本书「重新识别」或 `POST /docs/{id}/ocr {force:true}` → 确认新 run 的 p49/p51 都能查到 → 再删旧 run。
  - 已有的 md 资料用 `node scripts/link-originals.mjs` 关联原始 PDF：`--copy` 把原件搬进仓库的 `originals/`（推荐，源文件挪走也不会断）；不加 `--copy` 则只记原处的绝对路径。
- **资料表的状态**：每一行说清三件事——正文从哪来（`PDF 文本层` = 排版出来的真文本 / `扫描件 OCR 文本层` = 每页扫描图 + PDF 自带的那次 OCR，正文不可信，标「待核 OCR」 / `OCR` = 本站识别 / 文件）、正文多脏（OCR 质检分与引用解析率，例如「质检 5/6 · 引用 97.6%」，没跑过质检就写「未质检」）、向量算全没有（`需补算` / `向量待重建`）。**抽得出字不等于正文可信**：扫描本自带的 OCR 叠层能抽出几万字，但词序和断字都可能乱（像 JSTOR 那些扫描期刊），所以这类书不会被当成「已索引且可信」，而是催你勾选后重做一次。行里不放 OCR 按钮：要处理哪几本就在左侧勾选，再点工具条上的「批量 OCR（N）」——单本也是这条路，入口只有一个。资料屏顶部还有一条「N 份资料需补算向量」提示，按钮直接补算缺失向量，不用先去设置页。批量 OCR 跑在后台（阶段 1 调规则 → 逐本识别 → 阶段 2 复核），资料屏顶部给一条常驻进度条：整体百分比（按页数加权）、「已完成 x/y 本」、正在处理的那本与 `p.52/164`，面板顶栏也会常驻一个「批量 OCR 63%」的小入口，切到别的页也看得见，点它回资料页。
- **OCR（两阶段 + 批次）**：资料表里勾一本或几本 PDF，点「批量 OCR（N）」就建一个批次。阶段 1 自动开一个 harness 会话（默认 `standard` 全套工具），它抽页看样本、改 `server/ocr/**` 的规则、跑 `tests/ocr_core.py`，然后交回插件；daemon 验过白名单与测试后，逐本用子进程跑完整流水线（清点 → 抽页 → 逐页识别 → 页码映射 → 组稿 → QA），产出带 `〔p.N〕` 页标与 `🎼` 谱例锚点的 md。没有可靠印刷页码的 PDF 会退配合成页号（`p.N` = PDF 第 N 页，frontmatter 标 `numbering: synthetic-pdf`），不再误判成缺页。全部跑完自动开阶段 2 会话（专用 `ocr-review` preset，不装 shell/网络），在同一会话里逐本看红色页、手工修补、`kb_ocr_verify` 后逐条 release 或归档成 md（原件 PDF 与页映射保留，不另生成 PDF）。P2 辅助层只写运行目录与资料 meta：页眉/页脚/题注/谱例自动标注、阶段 2 可补图题/表题/手写区域，阅读器逐页模式叠加高亮；归档后库内只有 md + 原 PDF，辅助 PDF 由 `/ocr/aux-audit` 审计、`/ocr/aux-cleanup` 清理。某几本失败只把这几本标成等人工，其余照常跑完；不做历史回溯。
- **对话页**：开启后，每个会话的输入框上方有一条状态条：**资料库下拉**（`全部资料库` / 某一个库）、索引状态、全局笔记数、本轮检索次数，右边是「搜索 / PDF 跳转 N / 存笔记」；点左侧整块「📖 知识管家」展开侧栏面板，搜索不再跳面板而是在状态条上方就地展开。下拉只影响**资料检索**的范围——笔记始终是全局的，选任何库都能搜到同一条笔记。每条回答下面有「存笔记」：弹窗里预填的是自动整理的**摘要**（结论 / 要点 / 引用，纯规则不调模型），不满意可以一键「改用原文全文」，底部的「保存笔记」才真正写入；同一段回答重复点也只存一份（`dedupe_key` 幂等）。一轮里查过资料或引用过原文时，末尾会提示「值得留成一条笔记吗」。回答里明确让你回看某本书某页时，轮末还会多一行 **PDF 跳转**（书 p.X → PDF Y · Ex. N），点一下直接在内嵌阅读器打开对应 PDF 页；顶部「PDF 跳转 N」汇总全对话，按轮分组，默认开启、0 时灰态，可单会话关闭。三个面各自可以在「设置 → Agent 集成」里单独关掉。
- **agent**：装好后多出 36 个 `mcp__kb__*` 工具（`kb_search` / `kb_get` / `kb_note_create` / `kb_progress_update` / `kb_ocr_*` …），与面板共用同一个 daemon、同一条写路径。另外在**每个会话**里还会注册 `kb_search / kb_get / kb_jump / kb_note_save` 四个直接工具，并往系统提示里插一段「碰到书目、术语、谱例先查库」的提醒——这两项在「设置 → Agent 集成」里可以分别关掉。

![面板示意](docs/preview.svg)

## 安装

```bash
cd <本仓库目录>              # 例：~/Project/dsh-knowledge-butler，路径随你放，不要有空格
bash scripts/setup.sh        # 建 server/.venv、检查 SQLite/PyMuPDF、写入绝对路径、跑自检
```

然后把本目录作为 bundle 装进 DSH（任选其一）：

- DSH 界面：插件市场 → 本地安装 → 选这个目录；
- 或者让 agent 执行 `plugin_manager install_bundle { target: "<本目录绝对路径>" }`。

装完重载 DSH：左侧出现书本图标，点开即「知识管家」。

### 换机 / 改仓库目录名

DSH 的 MCP 配置要求绝对路径，profile 里还可能记着 `link:`，所以只把仓库搬走、不重装会表现为「插件还在，但 `kb_*` 工具没了」。正确顺序：

1. 在新位置重新装包（界面「本地安装」选新目录，或 `plugin_manager install_bundle { target: "<新路径>" }`；旧的先卸）；
2. `bash scripts/setup.sh`（会建/复用 venv，并调用 `npm run paths` 把这个仓库的绝对路径写进 `cordis.patch.yml`）；
3. `npm run paths:check` —— 应输出「路径检查通过」；若列出旧路径，重跑 `npm run paths` 再检查；
4. 重启 DSH（或重载插件）；
5. 设置页看 MCP 状态：`/ping` 的 `python_error` 应为 `null`、`daemon` 应为 ready；「设置 → 检查服务」能看到 `kb_*` 工具才算起来了。

`cordis.patch.yml` 里 `failOnStartupError: false` 是**故意**的：Python / venv 没准备好时只让 MCP 工具缺席，不能把整个 DSH 的启动拖死。所以「面板能用、agent 查不了库」先看设置页与 `/ping`；这属于可恢复状态，不是插件损坏。

## 首次使用

1. **设置 → 仓库**：新建一个（默认路径 `~/KnowledgeButler`）或「加入」一个已有目录。
2. **设置 → 密钥**（可选）：填 `SILICONFLOW_API_KEY`。不填也能用，检索降级成关键词模式，搜索结果是 FTS + trigram。
3. **设置 → 模型**（配了密钥才有意义）：从硅基流动的模型列表里分别挑 embedding 和 rerank。「测一下」会真的打一次最短请求，告诉你所选模型的维度与耗时。
   - 如果这个库是**先用关键词模式建的**（当时还没配密钥），维护区块会显示「向量 0/N · 关键词模式」，点「补算向量」只补向量、不重新切块，比整库重建快得多。
   - 如果是**换了 embedding 模型**，则要用「重建」：重新切块 + 重算向量。
4. **资料 → 上传**：丢一份 md/pdf 进去，等状态到「完成」。
5. **搜索**：问一句只有原文里才有的说法，看回来的 citation（如 `C011 · p.49`）能不能对上；点 citation 就地打开 PDF 那一页核对。
6. **设置 → Agent 集成**：决定要不要让每个会话都能查库、要不要在系统提示里提醒「先查库再回答」。

## 目录与数据

```
~/KnowledgeButler/                    ← 默认仓库（可用设置页改）
├── .kb-butler.json                   仓库元信息（format / store_id / collections）
├── .kb-butler/{audit.log,trash,locks}
└── <collection>/
    ├── collection.json
    ├── sources/                      原始资料（只读复制进来）
    ├── extracted/                    PDF 按页抽出的 Markdown
    ├── progress/<line_id>.json       学习线
    └── index.sqlite                  切块 + FTS/trigram + 向量

~/.dsh/knowledge-butler/              ← daemon 运行目录（KB_RUNTIME_DIR 可改）
├── notes.sqlite                      全局笔记索引（跨所有 store）
└── notes/*.md                        全局笔记正文（唯一真相）
```

- 一切都在你自己磁盘上，没有云端账号，daemon 只监听 `127.0.0.1`。
- 原始资料目录（如 `~/Documents/Books/...`、`~/Documents/Note/...`）**只读**，不会被移动或删除。
- 卸载插件只移除代码，`~/KnowledgeButler` 原样保留，任何编辑器都能打开。

## 维护

```bash
bash scripts/setup.sh          # 环境准备（幂等，可重跑；最后跑一遍自检）
bash scripts/selftest.sh       # 自检：临时目录里建库/入库/检索/写笔记 + MCP 桥
node scripts/import.mjs        # 把现有书目/笔记导入仓库（--dry-run 先看清单）
npm run build                  # 从 client/src/*.js 重新生成 client/index.js
npm run paths                  # 仓库挪位置后重写 cordis.patch.yml 里所有绝对路径（原子写）
npm run paths:check            # 校验 patch 里没有旧仓库路径 / 字段都对得上
npm run pack:check             # 发布门禁：npm pack → 解包 → import + bash -n + 缺 tests 的 setup 冒烟
```

测试（Python 用例统一用 setup 建好的 `server/.venv/bin/python`；Node 用例零依赖）：

| 测试 | 覆盖 |
| --- | --- |
| `npm run e2e` | daemon 端到端 86 项：建库、上传、切块、检索、按页取正文、资料库隔离、仓库迁移、模型列表/探测、向量补算与任务列表、笔记/学习线 rev 与 409、回收站、鉴权、PDF 阅读器（Range/逐页出图）、attach-pdf 外部关联与书页换算、catalogue、OCR 写回、笔记 dedupe_key 幂等、keep-alive。**必须用 setup 建好的 venv**：缺 `server/.venv/bin/python` 直接报错退出 1，不会退回系统 python3 静默跳过 PDF（那样会假绿） |
| `server/.venv/bin/python tests/global_notes.py` | 全局笔记 2 项：两个 store 共用同一份笔记、旧 collection 笔记默认 drop 后资料索引干净、reset 不影响资料、rebuild 从 md 恢复 |
| `server/.venv/bin/python tests/notes_eval.py` | 笔记 P0–P3 金标 10 项：中文 bigram、老笔记不被 40 截断、chunk uid 稳定、PATCH 全字段、status、source 反查、links/expand、claim/矛盾/覆盖、trash/restore、import |
| `server/.venv/bin/python server/mcp_server.py --selftest` | MCP 桥 8 项：协议回退、36 个工具、kb_list、kb_search 探针、kb_get 整段/单页/缺页、kb_stats |
| `server/.venv/bin/python tests/mcp_selftest.py` | MCP stdio 桥 18 项：协议边界、36 工具成功/失败路径、progress 增量与 409、本机代理绕过 |
| `server/.venv/bin/python tests/ocr_core.py` | OCR 核心契约 281 项：prepare/plan/sample/assemble/QA、页数守恒、source gap、重复扫描、fix 唯一匹配、NUL/页码映射、合成页号 |
| `server/.venv/bin/python tests/ocr_worker.py` | OCR 子进程 38 项：prepare 落盘、sample 指定页、run 全覆盖与 QA、progress 事件、缺 PDF/坏页码退出码 |
| `server/.venv/bin/python tests/legacy_qa.py` | 旧 partimento_kb 质检报告解析 5 项：六节数字、slug 校验、六项检查映射、无编号谱例、页标不符 |
| `server/.venv/bin/python tests/ocr_batches.py` | 批次 110 项：建批次 → 阶段 1 门 → 逐本 OCR → 阶段 2 review/fix/reassemble/verify/archive，含 sample 抽页、force 拒绝、fix 校验、二次归档、重开轮次与上一轮交接、page-map 重建/重复页判断、页级标注、原 PDF sha 不变、辅助 PDF 审计/清理 |
| `node tests/ocr_host.mjs` | OCR Host 会话层 9 项：用假 ctx 验证「阶段 → 建会话 → 审批 never → 回写 sessionId → prompt」，以及两阶段提示词的关键约束 |
| `node tests/host.mjs` | Host 层 45 项：代理与 Range 透传、/ping、/credential 掩码、/admin/key、/settings 类型化白名单、/session/{id}/state 与 /message、agent 层注册（提示段同步返回）与撤销、上传、断开只停自己 |
| `node tests/client.mjs` | 客户端装配 30 项：ModuleLoader 装载、插槽注册（面板 + 阅读器 + 对话页三面）、图标、样式只注入一次；学习面板 5 项用 `/learning/*` 夹具覆盖图谱/项目/证据、逐域训练部分失败与 revert、Domain/Concept/关系表单、Dock bind、空态与离线横幅 |
| `node tests/test_learning_ui.js` | 学习脉络图展示层 10 项：mock DTO 沙箱，状态/关系/证据/键盘/折叠/空态/移动 CSS、源码无网络/DOM 依赖 |
| `node tests/learning_ui.mjs` | 学习 UI 契约 8 项：47 组件与 CSS 已进构建且只有一套图、30-data/46-agent/40-shell 接线、DomainProgress→域状态、TrainingEvent→逐域变化与事件 ID、pattern 续学 |
| `node tests/learning_host.mjs` | Host 学习绑定 23 项：假 cordis ctx 起真实 daemon，`/learning/state` 空/绑定/跨工作区/needs_choice/唯一活跃线回退、`kb_learning_train` 幂等、笔记提交回写、提示撤销 |
| `node tests/reader.mjs` | 阅读器跳页/失败态 14 项：沙箱里跑真实的 `client/src/45-reader.js`，断言 iframe 的 `#page=` 用 PDF 页而不是书页号、404/断网失败态与「切到逐页」、`invalidate()` 后重新请求 `pdfinfo`、`page_offset` 回退不猜、逐页模式仍按书页号取 `page.png`、关最后一个标签不再渲染 |
| `node scripts/check-pdf-jump.mjs` | 真库实测打开/跳页：以 `page_map.csv` 为 oracle，逐本抽首/中/末三页核对 `pdfinfo` 的书页→PDF 页换算、`/pdf` 的 Range 206、`page.png` 的 `x-kb-page`/`x-kb-pdf-page` 头与 PNG 魔数、越界页 404 |
| `server/.venv/bin/python tests/eval_search.py` | 检索评测：45 条 golden 查询的 recall@8 / MRR@8 / p50 / p95 + 5 条 no-match（`--no-key` 可离线跑） |

本地预览面板（不装进 DSH 也能看界面）：

```bash
npm run build
node scripts/dev/preview.mjs          # http://127.0.0.1:7788/ 面板，/md 只渲染 Markdown
```

预览台需要 React 18 的 UMD 与一份样例 PDF，按需用环境变量指定（缺省分别找仓库根的 `node_modules/` 与 `originals/`）：

```bash
KB_PREVIEW_REACT=/path/to/node_modules \
KB_PREVIEW_ORIGINAL=/path/to/书.pdf \
  node scripts/dev/preview.mjs
```

完全没有 React 时会直接报错并给出安装提示；没有样例 PDF 只警告，阅读器页签显示空态。

文档：

- [docs/API.md](docs/API.md) —— daemon ↔ Host ↔ Client ↔ MCP 的内部契约（改代码前先看这里）
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) —— 为什么这样拆、与计划的偏离、失败时的表现
- [docs/DETAIL.md](docs/DETAIL.md) —— 插件详情页（功能与边界）
- [BUILDLOG.md](BUILDLOG.md) —— 构建记录

## 边界

- agent 没有删除工具；面板的删除是移到 `.kb-butler/trash/`。
- 笔记被两边同时改 → 返回 `conflict` 要求刷新，不自动合并。
- 换 embedding 模型 / 维度 → 索引标记 `stale`，需要手动重建。
- PDF 需要 PyMuPDF；没有就只支持 md/txt。

## License

MIT（见 [LICENSE](LICENSE)）。
