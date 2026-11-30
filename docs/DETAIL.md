![知识管家：左侧图标打开一栏面板，资料 / 笔记 / 学习线 / 设置四屏，agent 通过 kb 工具查同一份库](preview.svg)

**一个本地知识库，人翻得顺，agent 也查得准。**

1. **资料** — 按领域（collection）管理书目与文档：上传 md / txt / pdf，自动切块建索引，读的时候能按页码跳转；每条结果都带可核对的引用（`C011 · p.49`）。
2. **笔记** — 用你习惯的 Markdown 写，阅读器按 GitHub / VSCode 的样子渲染（标题、表格、任务列表、代码块、引用都能看）。笔记有稳定的 `note_id`，文件名改了链接也不断。
3. **学习线** — 一条线记一件事学到哪：当下在读哪本哪页、已掌握什么、还悬着哪些问题、下一步做什么、哪些该复习了。按 `rev` 写，不会把别人的修改悄悄盖掉。
4. **设置** — 仓库（store）的新建 / 加入 / 重新定位，密钥的配置与测试，索引重建。没有密钥也能用，只是检索降级成关键词模式，面板会写明。

![面板结构：左导航、顶部条、内容区分卡片](preview.svg)

**agent 侧是同一份数据。** 装上后 DSH 多一组 `kb` 工具：`kb_search` 找证据、`kb_get` 按页码取原文、`kb_note_create` / `kb_note_append` 记笔记、`kb_progress_update` 推进学习线。它们和面板走同一个 daemon、同一条写路径，所以面板里刚写下的内容，下一句对话里 agent 就能引用。

**数据放在你自己的磁盘上。** 资料库是普通目录（默认 `~/KnowledgeButler`）：`collection.json` + `sources/` + `progress/` + 一个 SQLite；笔记单独放在 daemon 运行目录（默认 `~/.dsh/knowledge-butler`）的 `notes.sqlite` + `notes/`，跨所有资料库共用。没有云端账号，没有隐式上传；原始资料目录只读复制，从不移动或删除。

**删掉插件不会删掉笔记。** 卸载只移除代码；`~/KnowledgeButler` 的资料与 `~/.dsh/knowledge-butler/notes/` 的 Markdown 原样保留，任何编辑器都能打开。

---

### 它需要什么

- Python 3.10+（`scripts/setup.sh` 会建 `server/.venv`，复用系统里的 PyMuPDF 处理 PDF）。
- 可选：`SILICONFLOW_API_KEY` —— 配了走「向量 + 关键词 + 重排」混合检索，没配就纯关键词。
- 不需要任何网络服务；daemon 只监听 `127.0.0.1`。

### 第一次用

1. `bash scripts/setup.sh` —— 建 venv、检查 SQLite / PyMuPDF、把绝对路径写进 `cordis.patch.yml`、跑自检。
2. 重载 DSH（或重启），左侧出现书本图标，点开就是「知识管家」。
   没跑 setup（没有 `server/.venv`）时面板仍能打开，只是 `kb_*` 工具缺席、设置页会说明原因（`failOnStartupError: false`，不让知识库拖垮 DSH 启动）；补跑 setup 即可。
3. 设置页里新建或加入一个仓库；想开语义检索就在同一页填密钥。
4. 资料页上传第一份文档，等索引进度到「完成」，然后在搜索里试一句只有原文里才有的话。

### 边界

- 没有删除工具给 agent；面板的删除是移到 `.kb-butler/trash/`，14 天后清理。
- 笔记被两边同时编辑时会返回冲突，要求刷新后重试，不会自动合并。
- 换 embedding 模型或维度会让旧索引失效（标记 `stale`），需要手动重建；这是有意为之，免得两次不同模型算出来的向量混在一起还装作可比。
