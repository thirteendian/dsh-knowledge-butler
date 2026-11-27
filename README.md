# 知识管家（Knowledge Butler）

DeepSeek Harness 插件：一个本地知识库，**人翻得顺，agent 也查得准**。

- **资料**：书目/文档按领域（collection）入库，md / txt / pdf 自动切块建索引，读的时候能按页码跳。
- **笔记**：Markdown 书写，阅读器按 GitHub / VSCode 的样子渲染；稳定的 `note_id`，改名不断链。
- **学习线**：一条线记「学到哪、会了什么、还悬着什么、下一步做什么、什么该复习」，按 `rev` 写不互相覆盖。
- **核对原文**：正文里的 `[[slug#p49]]` 点一下，内嵌阅读器直接打开那本书的 PDF 第 49 页（浏览器自带 PDF 引擎，整本可翻、可选中、可搜索）；书页与 PDF 页的换算按每本书的 `book_to_pdf` 逐页表（来自 `kb/index/page_map.csv`）与 `page_offset` 自动处理，分段偏移、扫成一页两页的都认。已有的 md 资料用 `node scripts/link-originals.mjs` 关联原始 PDF：`--copy` 把原件搬进仓库的 `originals/`（推荐，源文件挪走也不会断）；不加 `--copy` 则只记原处的绝对路径。
- **OCR**：上传扫描版 PDF 会走 `partimento_kb/docs/OCR_TO_MD_SOP.md` 那套流水线（清点 → 抽页 → 逐页识别 → 页码映射 → 组稿 → QA），产出带 `〔p.N〕` 页标与 `🎼` 谱例锚点的 md，并自动挂回索引。任务在 daemon 里跑，切页面、关面板都不中断。
- **对话页**：开启后，每个会话的输入框上方有一条状态条（当前资料库、索引/向量状态、学习线「掌握 / 待解」、笔记数、本轮检索次数），旁边是「搜索 / 存笔记 / 面板」；每条回答下面有「存笔记」，同一段回答重复点也只存一份（`dedupe_key` 幂等）；一轮里查过资料或引用过原文时，末尾会提示「值得留成一条笔记吗」。三个面各自可以在「设置 → Agent 集成」里单独关掉。
- **agent**：装好后多出 15 个 `mcp__kb__*` 工具（`kb_search` / `kb_get` / `kb_note_create` / `kb_progress_update` …），与面板共用同一个 daemon、同一条写路径。另外在**每个会话**里还会注册 `kb_search / kb_get / kb_jump / kb_note_save` 四个直接工具，并往系统提示里插一段「碰到书目、术语、谱例先查库」的提醒——这两项在「设置 → Agent 集成」里可以分别关掉。

![面板示意](docs/preview.svg)

## 安装

```bash
cd /Users/yuxuan/Project/dsh-knowledge-butler
bash scripts/setup.sh        # 建 server/.venv、检查 SQLite/PyMuPDF、写入绝对路径、跑自检
```

然后把本目录作为 bundle 装进 DSH（任选其一）：

- DSH 界面：插件市场 → 本地安装 → 选这个目录；
- 或者让 agent 执行 `plugin_manager install_bundle { target: "<本目录绝对路径>" }`。

装完重载 DSH：左侧出现书本图标，点开即「知识管家」。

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
    ├── notes/                        Markdown 笔记
    ├── progress/<line_id>.json       学习线
    └── index.sqlite                  切块 + FTS/trigram + 向量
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
npm run paths                  # 仓库挪位置后重写 cordis.patch.yml 里的绝对路径
```

测试（都是零依赖，直接 `node` / `python3` 跑）：

| 测试 | 覆盖 |
| --- | --- |
| `python3 tests/e2e.py` | daemon 端到端 70 项：建库、上传、切块、检索、按页取正文、资料库隔离、仓库迁移、模型列表/探测、向量补算与任务列表、笔记/学习线 rev 与 409、回收站、鉴权、PDF 阅读器（Range/逐页出图）、attach-pdf 外部关联与书页换算、catalogue、OCR 写回、笔记 dedupe_key 幂等、keep-alive |
| `python3 server/mcp_server.py --selftest` | MCP 桥 5 项：握手、15 个工具、kb_list/kb_search/kb_stats |
| `node tests/host.mjs` | Host 层 28 项：代理与 Range 透传、/ping、/credential 掩码、/admin/key、/settings 七键白名单、/session/{id}/state 与 /message、agent 层注册（提示段同步返回）与撤销、上传、断开只停自己 |
| `node tests/client.mjs` | 客户端装配 6 项：ModuleLoader 装载、插槽注册（面板 + 阅读器 + 对话页三面）、图标、样式只注入一次 |
| `node tests/reader.mjs` | 阅读器跳页 6 项：沙箱里跑真实的 `client/src/45-reader.js`，断言 iframe 的 `#page=` 用 PDF 页而不是书页号、逐页映射到手后自动重渲染并重建 iframe、逐页模式仍按书页号取 `page.png`、关最后一个标签不再渲染 |
| `node scripts/check-pdf-jump.mjs` | 真库实测打开/跳页：以 `page_map.csv` 为 oracle，逐本抽首/中/末三页核对 `pdfinfo` 的书页→PDF 页换算、`/pdf` 的 Range 206、`page.png` 的 `x-kb-page`/`x-kb-pdf-page` 头与 PNG 魔数、越界页 404 |
| `server/.venv/bin/python tests/eval_search.py` | 检索评测：45 条 golden 查询的 recall@8 / MRR@8 / p50 / p95 + 5 条 no-match（`--no-key` 可离线跑） |

本地预览面板（不装进 DSH 也能看界面）：

```bash
npm run build
node scripts/dev/preview.mjs          # http://127.0.0.1:7788/ 面板，/md 只渲染 Markdown
```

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
