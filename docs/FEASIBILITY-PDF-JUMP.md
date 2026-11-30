# 知识管家 · 对话内 PDF 跳转（按轮）—— 方案评审与可行性报告

- 状态：**v2 计划修订稿（仅文档，未动代码）**
- 本版依据：2026-11-29 用户对 v1 的三条补充
  1. 保留 dock 左侧 `lead` 点击打开面板（这正是删掉尾部「面板」按钮的原因）；
  2. 「搜索」按钮保留，但必须在对话 UI 内展开一个小搜索面板，**不跳插件页**；
  3. 默认维护开、0 时灰态；跳转列表**只放回答要求用户回看的页**，检索命中页可能成千上万，不维护、不展示。
- 结论先行：**方向可行，不需要改 DSH 本体；v1 的两处核心改法保留，但检测层从「工具候选 + 回答确认」收缩为「回答推荐 + KB 校验」，并新增对话内联搜索。**
- 规模：约 **4–4.5 人日**（P0 0.5–1 天、P1 2–2.5 天、P2 约 1 天）。风险中低。

---

## 0. 一句话判断

这次失败不是阅读器坏了，而是三件事同时缺位：对话里没有入口、跳转目标不是结构化数据、书页与 PDF 页在回答里混写。

原 plan 的第 2、3 条（自动检测、每对话开关）是对的；第 1 条的「跟滚动」实现成本高且容易出同步 bug，建议换成「每轮末尾一行」。v2 在此基础上再收敛两点：

- **只记录回答明确建议回看的页**，不把检索命中页当候选池——命中有多少不等于用户要看多少；
- **记录前必须过一遍 KB 校验**（资料存在、书页在范围内、书页→PDF 页可算），校验不通过就不展示，宁可少显示，不误导。

---

## 1. 失败复盘：为什么这次没有出现可点的 PDF 跳转

### 1.1 现场时间线

测试会话：`session-f1c2456c-b938-4bc9-a9ee-d21936df2092`（2026-11-29 22:11，工作目录即本仓库）。

1. 用户要求「用 solfeggio 内容给一个学习中的跳转例子，我手动测」。
2. 助手回答了两个例子：
   - `solfeggiare_guide` 书 p.4 → PDF 5（1:1）；
   - `baragwanath_solfeggio_2020` 书 p.124 → PDF 145，看 Ex. 6.30。
3. 用户追问：「为什么知识管家没把已开发的 pdf 跳转用 UI 展示？没有可点的按钮/列表，也没用内嵌 pdf 打开。」

### 1.2 实际工具记录与矛盾点

| 调用 | 参数 | 返回 |
|---|---|---|
| `kb_jump` | `{slug:"baragwanath_solfeggio_2020", page:145}` | 「书 p.145 → PDF 第 166 页；锚点 Ex. 7.9」 |
| `kb_jump` | `{slug:"solfeggiare_guide", page:4}` | 「书 p.4 → PDF 第 4 页」 |
| `kb_search` | solfeggio 相关查询 | 命中 `[[baragwanath_solfeggio_2020#124]]`，snippet 里带一行锚点：「🎼 **谱例 Ex. 6.30** …｜**书 p.124 / PDF p.145**｜谱面未转写」 |

也就是说：回答里的 **p.124 / PDF 145 / Ex. 6.30 来自 `kb_search` 命中里的锚点行**，不是来自 `kb_jump`；而助手又用 `kb_jump(page=145)` 去「验证」，把 PDF 页 145 当成了书页，得到的是另一页（书 p.145 → PDF 166、Ex. 7.9）。回答把两个来源混写，例子本身自相矛盾。

**但回答正文本身是「可检测」的**。从会话日志里能读到的原句包括：

- 「书 p.124 / PDF p.145」
- 「跳到：**PDF p.145**（这本偏移…）」
- 「到达后应看到：Ex. 6.30 的谱面锚点。」

所以 v2 的检测不靠猜：**从回答里抽「书页/PDF 页/锚点」三个信号，再用 `pdfinfo` 校验成一对确定的页号**。失败例恰好能抽出「书 p.124 ↔ PDF p.145 ↔ Ex. 6.30」这一组，校验后展示正确的一对；而 `kb_jump` 里那条错误的「书 p.145 → PDF 166」因为没有被回答推荐，不会进入列表。

### 1.3 为什么 UI 完全没出现（已核实的五个原因）

1. `KBReader.open` 全仓唯一调用点在**面板** `App` 的引用点击里：`client/src/40-shell.js:3644` 的 `openCitationDoc`，最终 `client/src/40-shell.js:3685` 调 `KBReader.open`。
2. 它依赖 `A.kb-cite` 节点；而 `.kb-cite` 只由插件自家 Markdown 生成（`client/src/10-markdown.js:409`）。聊天消息由宿主的 Markdown 渲染器渲染，`[[slug#pN]]` 在对话里只是纯文本，没有 `.kb-cite`。
3. 对话页只注册了三个与「笔记」相关的槽：dock / assistant-actions / turnTail（`client/src/46-agent.js:797-823`），没有任何 PDF/Jump 组件。
4. `kb_jump` 只返回格式化字符串（`src/host/agent.js:682` 的 `textBlocks(value)`），没有把 `doc_id/book_page/pdf_page/anchor` 作为结构化结果交给宿主或客户端。
5. 计划文档 `docs/PLAN-P12-P18.md:16` 的 P12 验收其实写过「对话/面板点引用 → 整本打开并停在该页」，但只完成了面板一半；README 里的「正文」指面板笔记，不是聊天。

### 1.4 本轮已拍板的产品决定

| # | 决定 | 对方案的影响 |
|---|---|---|
| 1 | 保留 `lead`（左侧「知识管家 + 资料库范围」整块）点击打开面板 | 只删除右侧尾部「面板」按钮；`lead` 行为不动 |
| 2 | 「搜索」保留，但点击在对话内展开小搜索面板 | 不再调用 `openPanel('search')`；新增 `InlineSearch` 组件与宿主搜索接口 |
| 3 | 默认维护开；0 时灰态 | dock 按钮常驻，`total===0` 灰态；关闭需显式开关 |
| 4 | 列表只放「回答要求回看」的页 | 不维护检索命中候选池；只存确认后的推荐页 |
| 5 | 面板按钮删除 | DockBar 的第三个 `BarAction`（`external`）移除 |

---

## 2. 对原 plan 的逐条评审

| # | 原方案 | 判断 | v2 建议 |
|---|---|---|---|
| 1 | 去掉「搜索」「面板」两个跳转按钮，改成一个 PDF 跳转按钮 | **部分采纳**：面板按钮该删；搜索按钮要保留，但改成内联搜索 | dock 右侧改为 `[搜索] [PDF 跳转 N] [存成笔记]`；`lead` 仍打开面板；不再需要 `⋯` |
| 2 | 点击按钮打开「本对话内」的可点击列表，不跳插件页 | 完全可行 | 锚定在按钮上方的 popover；窄屏底部抽屉；不改变路由 |
| 3 | 列表跟着滚动，滚到哪一轮就显示该轮跳转 | **建议改** | 不做滚动同步。每轮 `turnTail` 内嵌一行，天然跟着轮次；按钮只做全对话汇总 |
| 4 | 凡是 kb 索引并提到回看 PDF 某页，就自动加入列表 | 目标对；但不能把「检索命中」当候选池 | **回答推荐驱动 + KB 校验**：只抽回答里明确建议回看的页；校验资料/页号/PDF 映射后才落盘 |
| 5 | 每对话提供关闭维护的开关 | 必要且可行 | 开关放 popover 头部；关闭后停止扫描与记录、隐藏行，但保留历史；重开不回溯旧轮（可手动重扫） |
| 6 | 点击跳转在对话页内打开 PDF | 现有能力已具备 | `KBReader` 是模块级对象，`shell.overlay` 常驻注册，面板关着也能开；保持聊天滚动位置 |
| 7 | （新增）搜索按钮不跳插件页 | 可行 | 新增 `InlineSearch`，走 `GET /session/{sid}/search`，结果点击直接开阅读器 |

### 2.1 为什么「跟滚动」不划算

- 对话列表可能有虚拟化：滚出视口的轮次会被卸载，滚动监听拿不到「当前是哪一轮」的稳定锚点。
- 输入区 dock 是 sticky 的，popover 还要处理向上/向下翻转、遮挡输入框、移动端键盘等问题。
- 而 `turnTail` 本来就是「每轮一个」的插槽，组件拿到的 `turn` 对象直接带轮次号；把行放在轮末，滚动时它自然出现在该轮区域内，零同步逻辑。

**用布局解决「跟着轮次」，不要用滚动监听解决。**

### 2.2 为什么改成「回答推荐 + KB 校验」

v1 的「工具结果候选 + 回答确认」有两个问题：

1. **候选池太大**：一次 `kb_search` 6–12 条、跨库合并更多；用户要的是「回答让我回看的那一页」，不是「这一轮检索过哪些页」。把命中页全部落盘，既占存储，也会让 UI 变成第二个搜索结果页。
2. **候选不等于推荐**：命中页可能只是证据，回答不一定让用户去看。用户明确说「检索命中页成千上万，不要维护和展示」。

v2 的链路：

```
回答正文（该轮最后一条 assistant 消息）
   │ 抽取：书页 / PDF 页 / 锚点 / 推荐语气
   ▼
推荐提及（未校验）
   │ 解析 slug → doc；页号 → 书页或 PDF 页
   ▼
pdfinfo 校验：页在范围内？书页→PDF 页是多少？锚点是否存在？
   │
   ├─ 校验通过 → confirmed jump（落盘）
   └─ 校验失败 → 丢弃（只记调试日志，不展示）
```

**为什么仍然可信**：失败例证明回答可能把 PDF 页当书页，但 `pdfinfo` 是权威的——拿回答里的「书 p.124」去查，返回 PDF 145 + Ex. 6.30；拿「PDF p.145」反查，也应回到书 p.124。两者一致才展示；不一致时以 `pdfinfo` 为准，并只展示一对页号，避免把模型的矛盾原样搬给用户。

### 2.3 为什么搜索要内联，而不是跳面板

- 用户正在对话里读一句话，想快速查一个术语/作品；跳到面板会丢失对话上下文和滚动位置。
- 内联搜索只需要「输入 → 结果 → 点开 PDF」三件事，不需要面板的导航、笔记、学习线等完整能力。
- 宿主已经有现成的检索能力：`kb_search` 的跨库合并逻辑（`src/host/agent.js:540-600`）、daemon 的 `/collections/{cid}/search`、面板搜索的客户端实现（`client/src/30-data.js:3699-3830`）。抽一个会话级搜索接口即可，不需要新检索后端。

---

## 3. 推荐交互

### 3.1 输入框上方状态条（DockBar）

```
┌─ 知识管家 ─────────────────────────────────────────────────┐
│ ● 资料库 [全部资料库 ▾]   笔记 12   本轮查了 3 次            │
│                        [🔍 搜索] [📄 PDF 跳转 4] [存成笔记] │
└────────────────────────────────────────────────────────────┘
```

- **`lead` 整块**（`client/src/46-agent.js:641-651`）保持现状：点击打开知识管家面板。
- **删除**尾部「面板」`BarAction`（`client/src/46-agent.js` 约 683 行，`icon:'external'`）。
- **搜索**：点击展开 `InlineSearch`，**不调用 `openPanel`**；按钮标题改为「在对话内搜索知识库」。
- **PDF 跳转 4**：数字 = 本对话已确认的推荐条目数（同一页在两轮各算一条）；`0` 时灰态，文案「PDF 跳转 0」；点击开 popover。
- **存成笔记**：保持现状。
- 不再需要 `⋯` 溢出菜单；三个动作都是高频、平铺即可。

### 3.2 对话内联搜索（新增，替代「跳面板搜索」）

```
┌ 搜索知识库                                  [全部资料库] ┐
│ 🔍 [solfeggio                                  ] 清除   │
│ ─────────────────────────────────────────────────────── │
│ 📖 baragwanath_solfeggio_2020                          │
│    书 p.124 → PDF 145 · Ex. 6.30                       │
│    …Solano 1764 年在这首 solfeggio 上标注了 la/re/fa…   │
│                                                        │
│ 📖 solfeggiare_guide                                   │
│    书 p.4 → PDF 4                                      │
│    …solfeggio 的练习方法…                              │
│                                                        │
│ Enter 搜索 · Esc 关闭 · 范围跟随上方资料库选择           │
└────────────────────────────────────────────────────────┘
```

行为：

- 点击 dock「搜索」切换显示；打开时输入框自动聚焦；再次点击或点外部/Esc 关闭。
- 输入防抖 250ms；空输入显示提示，不请求；`k=8`。
- 结果行显示：书名、`书 p.N → PDF M`（有锚点加 `· Ex. N`）、两行 snippet；跨库模式在行尾标 `〔资料库名〕`。
- 键盘：`Enter` 立即搜、`↑/↓` 选行、`Enter` 打开选中行、`Esc` 关闭。
- 点击结果：关闭 popover → `KBReader.open({docId, page: hit.page, title})`，在当前对话页内打开内嵌 PDF；**不改变路由、不打开面板**。
- 空结果：「没有找到。试试更短的关键词，或切换资料库范围。」
- 失败：「搜索失败：…（可重试）」；不把错误吞掉。
- **搜索结果不进入 PDF 跳转列表**：内联搜索是即时查阅，只有回答推荐页才维护跳转。
- 搜索范围跟随 dock 的资料库选择：`全部` 时跨库合并；`单库` 时只查该库。范围提示放在标题右侧，避免用户误以为只搜了当前库。
- 内联搜索与 PDF 跳转 popover **互斥**：打开一个就关闭另一个，避免两个浮层叠在输入框上方。

数据接口：`GET /session/{sid}/search?q=&k=`（见 4.5）。宿主复用 `kb_search` 的跨库合并逻辑与 `scopeOf(sid)`，返回与工具一致的命中结构；客户端不再直接拼 daemon 路径，避免跨库/锁定范围逻辑在两端各写一份。

### 3.3 点击「PDF 跳转」后的 popover（不跳页）

```
┌ 本对话 PDF 跳转 4                       维护本对话 [开] ┐
│ 第 3 轮 · 2 处                                          │
│  📖 baragwanath_solfeggio_2020                          │
│     书 p.124 → PDF 145 · Ex. 6.30                [打开] │
│     「跳到：PDF p.145」                                  │
│  📖 solfeggiare_guide                                   │
│     书 p.4 → PDF 4                               [打开] │
│ 第 5 轮 · 1 处                                          │
│  ...                                                     │
│ 第 7 轮 · 1 处                                          │
│  ...                                                     │
└─────────────────────────────────────────────────────────┘
```

- 按轮分组，组头「第 N 轮 · M 处」；组内按 `doc_id + book_page` 去重。
- 顶部数字 `total` 按「条」计（同一页在两轮各推荐一次就算 2 条）；组内去重，跨轮不去重，因为「哪一轮让你看」本身是信息。
- 有书页时固定显示「书 p.X → PDF Y」，有锚点再显示 `· Ex. N`；PDF-only 且反查失败时显示「PDF p.Y（书页不确定）」。下方一行引用原句（截断 120 字），让用户知道「为什么这里有一条」。
- 点击行 = 在对话页内 `KBReader.open`，保持聊天滚动位置；打开前关闭 popover，避免层级遮挡。
- 空态：「本对话还没有 PDF 跳转。提问涉及谱例/页码、且回答建议你回看时，会自动出现。」
- 关闭态：「已关闭 · 不再维护本对话的跳转」+「开启」按钮；历史列表保留，不删除。
- 底部次要动作：「重新扫描本轮」/「重新扫描本对话」——用于回答措辞没被识别到的兜底；不自动全量重扫。

### 3.4 每轮末尾一行（turnTail）

```
── 📄 本轮建议回看 2 页：书 p.124→PDF 145（Ex. 6.30） · 书 p.4→PDF 4 ──
```

- 只在 `turn` 有已确认跳转、且本对话维护开启时渲染；没有就返回 `null`（不占高度）。
- 最多显示 2 条，超出显示「还有 N 页」；点击打开 popover 并定位到该轮。
- 位置 order 90（在现有「查了 N 次资料…存成笔记」的 TurnSuggest order 95 之前）。
- 文案用「建议回看」而不是「跳转」，与「回答要求用户看」的语义一致。
- 点击行内条目直接打开对应 PDF；点击「还有 N 页」打开 popover。

### 3.5 可选增强（P2）：回答下的 chip

在 `conversation.chat.assistant-actions` 里，每条回答下渲染 1–3 个 chip：

```
[📖 书 p.124 → PDF 145 · Ex. 6.30]  [📖 书 p.4 → PDF 4]   [存成笔记]
```

优点是最贴近「正在读的这句话」；缺点是每条 assistant 消息都会挂一个组件，需要按 messageId 取正文/匹配。建议 P2 再做，P1 先用轮末行。

### 3.6 窄屏/移动端

- 内联搜索和 PDF popover 都改为底部抽屉（宽度 100%，最大高度 60vh），避免从输入框上方弹出时被键盘顶飞。
- dock 只显示图标 + 数字，隐藏文字标签（现有 `kba-bar-hide-md/lg` 断点样式可复用）。
- 抽屉内结果行保持「书 p.X → PDF Y」双页号，不省略 PDF 页——这是本功能的核心信息。

---

## 4. 技术方案

### 4.1 总体数据流

```
该轮最后一条 assistant 消息（live / session 日志）
        │
        │ 抽取「推荐回看」提及：slug + 书页 / PDF 页 / 锚点 + 语气
        ▼
推荐提及（内存中，未落盘）
        │
        │ 解析 doc（slug / 本轮唯一资料）；解析页号（书页优先，PDF 页反查）
        ▼
pdfinfo 校验：页范围、book_page→pdf_page、anchors
        │
        ├─ 通过 → confirmed jumps（session-jumps.json，按 turn）
        └─ 不通过 → 丢弃（仅调试日志）
        │
        ├── DockBar：total + popover 汇总
        └── turnTail：本轮行
                │
                └── 点击 → KBReader.open({docId, page: book_page, pdfPage?})
```

### 4.2 识别层：从回答里抽「推荐回看」

触发：`turnTail` 在 `turn.status === 'closed'` 后调用 `POST /session/{sid}/jumps/scan {turn}`；同一轮只扫一次（`scanned_at` + 答案文本签名），手动「重新扫描」可 `force:true`。

调度：不要在每个 turnTail 的 `useEffect` 里无脑并发扫。用 `IntersectionObserver` 只在行接近视口时入队，宿主侧并发上限 2；popover 打开时可对未扫描轮批量补扫（同样限并发）。长对话首屏只扫可见的 2–3 轮，避免打开旧对话时一次读几十轮日志。

取正文：

- 活跃会话：`sessions.get(sid).ownEvents()` 里筛 `type === 'assistant/message'`、`data.turn === turn`，取最后一条有文本的消息；复用现有的消息文本提取逻辑。
- 历史/已落盘会话：读 `~/.dsh/sessions/<workspace>/<sid>/session.v4.jsonl[.zstd]`；日志是多帧 zstd 追加写，`index.js:1504` 的 `messageInLog` 已有按魔数切帧、从尾部找消息的做法；解出事件后按 `data.turn` 分组。已实测事件形如
  `{"type":"assistant/message","seq":475,"data":{"turn":3,"step":42,"message":{...}}}`。
- 新增宿主 helper `turnAnswer(sid, turn)` 统一 live/log 两条路径；取不到就返回空，不阻塞 UI。

抽取规则（同一段落内匹配，避免把表格里的随机数字当页号）：

| 模式 | 含义 | 处理 |
|---|---|---|
| `[[slug#pN]]` / `[[slug#N]]` | KB 引用，按约定是**书页** | doc=slug，book_page=N |
| `slug p.N` / `slug, p.N` | 带 slug 的书页 | doc=slug，book_page=N |
| `书 p.N` / `第 N 页` | 书页 | doc 由上下文解析，book_page=N |
| `PDF p.N` / `PDF 第 N 页` | PDF 页 | doc 由上下文解析，pdf_page=N，反查 book_page |
| `Ex. N` / `例 N` | 锚点标签 | 由 `pdfinfo.anchors` 精确匹配，得到 book/pdf 页 |

「推荐语气」判定（满足任一即视为推荐，避免把每条脚注都收进来）：

- 句内出现 `跳到|跳转|翻到|回看|查看|对照|参见|见|打开|定位` 且邻近 40 字内有页号/锚点；
- 或出现显式 `PDF p.N` / `Ex. N`（这本身就是让用户去看某页的信号）；
- 或句内是 `[[slug#pN]]` 且前有「见/参见/详见」。

反例：纯事实陈述里的 `[[slug#pN]]`（如「作者在 p.12 讨论了…」）不进入列表；用户要的是「让我回看」，不是「引用过」。

假设/诊断句要排除：同一句里出现 `若|如果|说明|判定|错误|不要|反例` 时，即使有页号也不收——失败例的回答里就有「若落在 PDF p.124 附近，说明把书页直接当成了 PDF 页」这种诊断文字，不能把它当成推荐。

doc 解析顺序：

1. 提及里显式带 slug；
2. 同一段落里最近的前置 slug；
3. 回答里唯一出现过的 slug；
4. 该轮 kb 工具调用涉及的唯一 doc（扫描时从 live 事件/日志临时读取，**不落盘**）；
5. 仍不唯一 → 跳过（宁缺毋滥）。

页号解析：

- 同时有「书 p.A」和「PDF p.B」→ 以 `pdfinfo(book=A)` 为准，校验 `pdf_page === B`；不一致时用 pdfinfo 的映射，并记 `conflict:true`（不展示矛盾）。
- 只有书页 → `pdfinfo(book=A)`。
- 只有 PDF 页 → `pdf_page_to_book(doc, B)` 反查书页（见 4.3）；反查失败则保留 `book_page:null, pdf_page:B`，UI 显示「PDF p.B（书页不确定）」，点击按 PDF 页打开（P1 给 `KBReader.open` 加可选 `pdfPage`）。
- 只有 `Ex. N` → 在 anchors 里精确匹配 `label`；多条命中时用同段书页/PDF 页消歧。
- 页码必须是 1..book_pages 的整数；`p.0`、`p.9999`、年份、价格等一律丢弃。

每条确认记录带 `quote`（触发句，≤120 字），用于 popover 展示「为什么有这条」。

### 4.3 校验层：pdfinfo 与反向映射

- 对每条推荐提及调 `GET /docs/{doc_id}/pdfinfo`（已有接口，`server/kb/service.py:1705`）；返回 `pages, book_pages, spread, page_offset, book_to_pdf, pdf_page, anchors`。有书页时带 `?page=book_page` 直接拿 `pdf_page/anchors`；只有 PDF 页时先不带 `page` 拿映射表，反查书页后再带 `?page=book_page` 复核一次。
- 校验：`1 <= book_page <= book_pages`；`pdf_page` 非空；若回答同时给了 PDF 页，比较是否一致。
- **反向映射**：`server/kb/pdflink.py:769` 已有 `book_page_to_pdf`，但没有反向函数。新增 `pdf_page_to_book`：
  1. 先查 `book_to_pdf` 反查表（精确、最稳）；
  2. 否则按 `page_offset` 反算（`offset`：book = pdf + delta；`same`：book = pdf）；
  3. `spread` 时按 `ceil/floor` 反推并复核 `book_page_to_pdf(book) === pdf`；多解时取往返一致的候选，仍多解返回 `null`；
  4. `unknown` 返回 `null`，不猜。
- 锚点：`pdfinfo.anchors` 已是 `{kind,label,title,book_page,pdf_page}`（`server/kb/catalogue.py:253-296` 解析 `🎼 谱例 Ex. N｜书 p.X / PDF p.Y`）；按 `book_page` 或 `label` 匹配。
- 缓存：按 `(doc_id, book_page)` 缓存 pdfinfo，TTL 与资料版本绑定；失败不缓存，避免一次网络抖动把页永久标错。

**失败例走查**：回答原句「书 p.124 / PDF p.145」「跳到：PDF p.145」→ 抽到 slug `baragwanath_solfeggio_2020`、book 124、pdf 145 → `pdfinfo(book=124)` 返回 pdf 145 + Ex. 6.30 → 一致 → 落盘一条「书 p.124 → PDF 145 · Ex. 6.30」→ 点击 `KBReader.open({docId, page:124})`，阅读器内部映射到 PDF 145。`kb_jump(page=145)` 那条错误记录没有被回答推荐，不进入列表。

### 4.4 存储：只存确认后的推荐页

新增 `src/host/jumps.js`，仿 `src/host/scope.js` 的会话级存储：

```
<KB_RUNTIME_DIR>/session-jumps.json
{
  "sessions": {
    "<sid>": {
      "enabled": true,
      "updated": 1795...,
      "turns": {
        "3": {
          "jumps": [
            {
              "doc_id": "...", "slug": "baragwanath_solfeggio_2020",
              "title": "...", "collection": "...",
              "book_page": 124, "pdf_page": 145,
              "anchor": "Ex. 6.30",
              "quote": "跳到：PDF p.145",
              "confidence": "verified",
              "at": 1795...
            }
          ],
          "answer_sig": "sha1:...",
          "scanned_at": 1795...
        }
      }
    }
  }
}
```

- **没有 `candidates` 字段**：检索命中页不落盘、不展示；工具调用只在扫描时作为临时上下文。
- 原子写、mtime+size 签名缓存、`MAX_SESSIONS=200` 淘汰最旧（照抄 `scope.js`）。
- `enabled` 缺省视为 true；只有用户关闭、或某轮真的产出 jump 时才写文件，避免给每个新对话写空文件。
- `answer_sig` 是该轮最后一条 assistant 消息正文的哈希；签名变化（重新生成/编辑）时视为未扫描，自动重扫；正文没变就复用，避免重复读日志。
- 每轮确认上限 8 条，全对话展示上限 100；超出显示「还有 N 页」。
- 旧会话：打开时按需扫描（`turnTail` 可见 + 未 `scanned_at`），可回填历史轮；不主动全量扫描，避免一次打开老对话扫几百轮。
- 同一 `(sid, turn)` 的 scan 用 in-flight Promise 去重，避免 turnTail 与 popover 同时触发时重复解析、重复写盘。
- 只读该轮**最后一条 assistant 消息**，不读用户提问；用户自己说「我要看 p.124」不构成推荐页。

### 4.5 接口

在 `index.js` 的 HTTP 路由里新增（照 `scopeRoute` 的写法；state 路由在 `index.js:1040`，scope 在 `:1064`）：

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/session/{sid}/jumps?turn=N` | 取本对话/某一轮的确认跳转（`turn` 省略 = 全部）；打开 popover 或轮末行时调用 |
| `POST` | `/session/{sid}/jumps/scan` | 对指定 `turn` 做一次「取回答 → 抽取 → 解析 → 校验 → 落盘」，返回 `{jumps, skipped, scanned_at}`；`force:true` 可重扫 |
| `GET` | `/session/{sid}/jumps/settings` | 读 `{enabled}` |
| `POST` | `/session/{sid}/jumps/settings` | 写 `{enabled}`；关闭后 scan 直接返回空，不再写新记录 |
| `GET` | `/session/{sid}/search?q=&k=8` | 内联搜索：按 `scopeOf(sid)` 决定单库/跨库，复用 `kb_search` 的合并逻辑；返回 `{results, degraded, scope}` |

- `GET /session/{sid}/state` 增加 `jumps:{enabled,total}`，dock 首屏即可显示数字，不必额外请求；scan 成功后轻量刷新。
- `POST /jumps/scan` 与 `POST /jumps/settings` 成功后清掉该会话的 `stateCache`（`index.js` 现有 10s 聚合缓存），否则 dock 数字最多晚 10 秒才变。
- 搜索接口与 `kb_search` 共用同一段「跨库合并」代码：建议抽到 `src/host/retrieval.js`（`searchScoped({store, collection, crossAll, q, k, target})`），`agent.js` 与 `index.js` 都调它，避免逻辑漂移。若不想重构，P1 可先在 `index.js` 里复用同样的循环，P2 再抽。
- 搜索返回结构沿用 `_make_result`（`server/kb/search.py:367`）的 `doc_id/slug/title/page/snippet/citation`；若 P0 已补 `pdf_page/anchor`，一并返回，客户端直接显示双页号。

### 4.6 客户端组件

在 `client/src/46-agent.js` 新增/修改：

- **DockBar**（553-703）：
  - 保留 `lead`（641-651）的 `openPanel()`；**删除** `icon:'external'` 的面板 `BarAction`（约 683 行）；
  - 搜索 `BarAction` 改为 `toggleSearch()`，不再 `openPanel('search')`；
  - 增加 `JumpButton`（数字来自 `state.jumps.total`，0 灰态）。
- **InlineSearch**：`position:fixed` 锚定 dock 上方；输入框 autofocus；`fetch('/session/{sid}/search?q=...')`；`AbortController` 取消上一次请求；结果点击 `KBReader.open`；Esc/外部点击关闭；窄屏 bottom sheet。
- **JumpPopover**：锚定 `JumpButton`，向上弹；`max-height:50vh` 滚动；头部 `UI.Switch`（`client/src/20-common.js:360`）控制 `enabled`；按轮分组；每行「书 p.X → PDF Y · Ex. N」+ quote；点击打开阅读器；空态/关闭态/「重新扫描」。
- **JumpRow**：注册到 `conversation.chat.turnTail`，id `knowledge-butler-jumps`，order 90；从 slot props 拿 `turn.turn`、`turn.status`、`sessionId`；`status==='closed'` 后 `POST /jumps/scan`（幂等）；渲染 1–2 条 + 「还有 N 页」。
- **JumpChips**（P2）：assistant-actions 里按 `messageId` 渲染，数据来自 scan 返回或 `GET /jumps?message=...`。
- 点击统一走 `KBReader.open({docId, page: book_page, pdfPage: pdf_page || undefined, title})`；`KBReader` 已在 `shell.overlay` 常驻注册（入口 `client/index.js` 尾部），面板没挂载也能开。
- 状态同步：模块级 `jumpListeners`/`emitJumps(sid, turn)`；scan 成功后 emit，dock 与 turnTail 各自重取；dock 的 `useSessionState` 轮询间隔 20s，不必等下一次轮询。

### 4.7 提示词与工具

- `src/host/agent.js` 的 `promptText` 增加一段：
  - 「要让用户回看某页时，先用 `kb_jump` 核对书页→PDF 页；回答里同时写 `slug p.书页（PDF p.PDF页）`，不要只写 PDF 页。」
  - 「推荐回看请用明确措辞，如『跳到 / 回看 / 见』；对话页会自动生成 PDF 跳转，不需要输出链接或 HTML。」
- `kb_jump` 增加可选 `pdf_page` 参数（与 `page` 二选一）：只有 PDF 页时也能反查书页；宿主侧用新增的 `pdf_page_to_book`，或至少用 `book_to_pdf` 反查。
- `formatSearch` 输出 `→ PDF p.N` / `· Ex. N`（依赖 P0 的服务端补字段）——这不是检测的前提，但能显著降低模型把 PDF 页当书页的概率，建议保留。
- `kb_search` / `kb_jump` **不再记录候选**；现有 `recordActivity` 继续用于 dock 的「本轮查了 N 次」显示。

### 4.8 开关语义

- 默认：`enabled=true`；dock 按钮常驻，`total=0` 灰态；只有该轮真的产出确认跳转才写记录。
- 关闭：scan 直接返回空；turnTail 行隐藏；popover 显示「已关闭」；历史数据保留。
- 重开：从当前轮开始继续；旧轮不自动回溯，用户可在 popover 里点「重新扫描本对话」按需回填。
- 可选全局设置 `agentJumps`（默认 true）：关掉后所有对话都不显示该功能，适合完全不用 PDF 的用户。

---

## 5. 可行性证据

| 需要的能力 | 现状 | 位置 | 结论 |
|---|---|---|---|
| 每轮渲染一行 | `conversation.chat.turnTail`，组件实参 `{turn,seq,sessionId,connection,...}`，0.1.6-alpha.2 起为 additive list | `client/src/46-agent.js:815-821`；dsh-mnemon 源码实证 | 可行，只追加不替换宿主行 |
| 每条回答挂 chip（P2） | `conversation.chat.assistant-actions`，`SaveAction` 使用 `props.sessionId + props.messageId` | `client/src/46-agent.js:706-745` | 可行；需按 messageId 取正文 |
| 对话内打开 PDF | `KBReader` 模块级，`open({docId,page})`；`Overlay` 由 `shell.overlay` 常驻 | `client/src/45-reader.js:319`；入口 `client/index.js` 尾部 | 可行，面板关着也能开 |
| 按 PDF 页直接打开 | `KBReader.open` 目前只接受书页；iframe 本身只认 `#page=PDF页` | `client/src/45-reader.js:319` | 小改：加可选 `pdfPage`，跳过 book→pdf 换算 |
| 书页→PDF 页 | `pdfPageOf` 走 `book_to_pdf`/`page_offset`/spread；`pdfinfo` 返回 `pdf_page` | `client/src/45-reader.js`；`server/kb/service.py:1705` | 已具备，UI 只需显示两个页号 |
| PDF 页→书页 | 只有 `book_page_to_pdf`，没有反向函数 | `server/kb/pdflink.py:769` | 新增 `pdf_page_to_book`，~30 行，低风险 |
| 回答正文按 turn 取 | live `ownEvents()` 有 `data.turn`；日志 `messageInLog` 可解帧；实测事件 `data.turn:3` | `index.js:868, 1504-1540` | 可行；新增 `turnAnswer(sid,turn)` helper |
| 锚点元数据 | `catalogue.py` 解析 `🎼 谱例 Ex. N｜书 p.X / PDF p.Y` | `server/kb/catalogue.py:253-296` | 已有；pdfinfo 直接返回 anchors |
| 会话级存储 | `scope.js` 的 `session-scope.json` 范式 | `src/host/scope.js`；`index.js:1064` | 照抄即可 |
| 内联搜索 | 面板已有搜索表单与结果 UI；daemon 有 `/collections/{cid}/search`；`kb_search` 已有跨库合并 | `client/src/30-data.js:3699-3830`；`index.js:1175`；`src/host/agent.js:540-600` | 可行；抽一个 `GET /session/{sid}/search` 复用合并逻辑 |
| 开关 | 会话级 setting + scan 短路 | 新增 | 低风险 |
| 测试 | `tests/host.mjs`、`tests/client.mjs`、`tests/reader.mjs` | 仓库 | 可覆盖；现有 P16 用例断言「搜索/面板」按钮，需同步改 |

**没有任何一项需要改 DSH 本体或替换 app root。**

---

## 6. 风险与回退

| 风险 | 影响 | 缓解 |
|---|---|---|
| 回答措辞没被识别（如只写「见 124 页」） | 该轮没有跳转 | 推荐语气词表放宽 + 每轮「重新扫描」按钮 + prompt 引导明确措辞；仍漏就手动开阅读器 |
| 回答里裸页码歧义（书页还是 PDF 页） | 展示错页 | 有「PDF」前缀才按 PDF 页处理；否则按书页；pdfinfo 范围校验；两者都有时以 pdfinfo 为准 |
| 回答自相矛盾（失败例） | 用户看到两个页号 | 只展示 pdfinfo 校验后的一对；`conflict:true` 只进调试日志，不展示 |
| `pdf_page_to_book` 遇 `unknown`/spread 边界 | 反查失败 | 返回 null；UI 显示「PDF p.N（书页不确定）」或跳过；绝不猜 |
| 老会话按需扫描较慢 | 打开旧对话卡顿 | 只扫可见轮 + `scanned_at` 缓存 + 并发限 2；popover 里可手动全扫 |
| 内联搜索跨库延迟 | 输入后等待久 | `k=8`、250ms 防抖、AbortController 取消旧请求、部分库失败时返回 `degraded` 并提示 |
| popover/抽屉被输入框或键盘遮挡 | 打不开/点不到 | fixed 定位 + 向上翻转；窄屏 bottom sheet；Esc/外部点击关闭；打开阅读器前先关 popover |
| turnTail 行与「存成笔记」TurnSuggest 拥挤 | 轮末两行 | PDF 行 order 90、笔记行 95；PDF 行默认 1 行，超出折叠 |
| 关闭开关后历史数据残留 | 用户困惑 | UI 明示「已关闭，历史保留」；重开恢复；可选「清空本对话跳转」 |
| `currentTurn` 与事件 `data.turn` 不一致 | 行挂错轮 | scan 以日志事件的 `data.turn` 为准；live 取 `turn.turn`；不一致时记 `turn:0` 并在 popover 归入「较早轮次」 |
| DSH 槽位/props 版本变化 | 组件不渲染 | 复用现有 slot 名称与 inject 模式；组件对缺失 props 返回 null；升级跑 `tests/client.mjs` |

---

## 7. 实施计划

### P0（0.5–1 天）：补齐「页号可校验」的基础能力

- `server/kb/pdflink.py`：新增 `pdf_page_to_book`（`book_to_pdf` 反查 → offset 反算 → spread 复核 → unknown 返回 null）。
- `src/host/agent.js`：`kb_jump` 增加可选 `pdf_page` 参数；`promptText` 增加「回看时书页/PDF 页双写、先 kb_jump 核对」。
- （可选但建议）`server/kb/service.py search()` 给命中补 `pdf_page`/`anchor`；`formatSearch` 输出 `p.N → PDF M · Ex. X`。这一项不阻塞检测，但能减少模型写错页。
- 测试：`pdflink` 反查往返；`kb_jump` 的 `pdf_page` 路径；`formatSearch` 双页号。

验收：`baragwanath_solfeggio_2020` 书 124 ↔ PDF 145 双向可算；`kb_jump(page=124)` 与 `kb_jump(pdf_page=145)` 返回同一锚点。

### P1（2–2.5 天）：按轮跳转 + 内联搜索 + 开关

- `src/host/jumps.js`：存储、`turnAnswer`、抽取、解析、pdfinfo 校验、scan、开关；无候选池。
- `index.js`：`/session/{sid}/jumps`、`/jumps/scan`、`/jumps/settings`、`/session/{sid}/search`；`state` 加 `jumps`。
- `src/host/retrieval.js`（建议）：把 `kb_search` 的跨库合并抽成 `searchScoped`，供工具与搜索接口共用。
- `client/src/46-agent.js`：DockBar 保留 lead、删面板按钮、搜索改内联、加 `JumpButton`；新增 `InlineSearch`、`JumpPopover`、`JumpRow`（turnTail order 90）。
- `client/src/05-locale.js`：新增内联搜索、跳转按钮、popover、开关的文案键；`46-agent.css` 新增样式。
- `client/src/45-reader.js`：`KBReader.open` 支持可选 `pdfPage`。
- CSS：`.kba-jump-*`、内联搜索、popover/抽屉、窄屏。
- 测试：host 的 scan/校验/开关；client 的 lead/搜索/跳转/开关；P16 旧用例更新（不再断言面板按钮，改断言内联搜索）。

验收：失败会话同一轮出现「书 p.124 → PDF 145 · Ex. 6.30」；点击打开 PDF 145；只检索不建议回看的轮次为 0 条；搜索在对话内展开、不跳面板；关闭开关后该轮行消失、再提问不再新增。

### P2（约 1 天）：打磨 + 可选增强

- 回答引用解析的边角：`Ex. N` 消歧、PDF-only 反查、`conflict` 调试信息。
- assistant-actions 下的 `JumpChips`（可选）。
- popover 按轮分组、定位到轮、上限/「还有 N 页」、重新扫描本对话。
- 旧会话按需扫描与缓存；`pdf_page_to_book` 的 spread 边界测试。
- 文档：更新 `docs/PLAN-P16-UI.md` 与 README 的「对话内 PDF 跳转」一节。

验收：见第 8 节。

---

## 8. 验收清单

1. **失败例复现**：`session-f1c2456c` 同类提问（solfeggio / baragwanath）→ 该轮出现可点行「书 p.124 → PDF 145 · Ex. 6.30」；点击在对话页内打开内嵌 PDF 并停在 PDF 145；**不出现**「书 p.145 → PDF 166」。
2. **只收推荐页**：同一轮 `kb_search` 命中 20 页但回答没有建议回看 → 该轮 0 条；回答只建议 1 页 → 只有 1 条。检索命中页在任何层级都不可见。
3. **内联搜索**：点 dock「搜索」在对话内展开输入框与结果，不打开面板、不改变路由；输入有防抖与加载态；点击结果在当前对话页打开 PDF；Esc/外部点击关闭；范围跟随 dock 的资料库选择（全部/单库）。
4. **Dock 行为**：点 `lead` 仍打开面板；尾部「面板」按钮已移除；「搜索」不再跳面板；`PDF 跳转 0` 灰态、`N>0` 可点。
5. **开关**：关闭后不再 scan、行消失、popover 显示已关闭；重开新轮恢复；刷新页面状态保持；历史列表保留。
6. **多轮/去重**：同一页在两轮各显示一次；同一轮同一 `doc_id+book_page` 去重；超过 8 条显示「还有 N 页」。
7. **页号边界**：`page_offset.kind==='unknown'` 时显示「PDF 页不确定」，点击退回按页图预览；PDF-only 且反查失败时显示「PDF p.N（书页不确定）」，不猜书页。
8. **窄屏**：内联搜索和 popover 变底部抽屉，不遮输入框；按钮只显示图标+数字。
9. **不改路由**：点击跳转不离开对话页；关闭阅读器后聊天滚动位置不变。
10. **回归**：`tests/host.mjs`、`tests/client.mjs`、`tests/reader.mjs` 全绿；`npm run build:check` 通过。

---

## 9. 拍板状态

已按用户补充确定：

1. **默认维护开**，`0` 灰态；关闭需显式操作。
2. **面板按钮删除，`lead` 保留**；搜索按钮保留但改为对话内联搜索，不跳插件页。
3. **只维护「回答要求回看」的页**；检索命中页不落盘、不展示。

仍建议确认的两个小口径（不阻塞开工，可开工后按默认走）：

1. 「见 p.N / 参见 p.N」算不算推荐？建议算（词表已含），否则会漏掉一部分学习类回答。
2. 内联搜索只查资料正文、不查笔记？建议 P1 先只查资料（目标是找 PDF 页）；需要笔记时从面板进。若希望连笔记一起搜，`target=all` 即可，不增加后端成本。

---

## 附录 A：失败会话证据（摘录）

- 会话文件：`~/.dsh/sessions/--Users-yuxuan-Project-dsh-knowledge-butler--/session-f1c2456c-b938-4bc9-a9ee-d21936df2092/session.v4.jsonl.zstd`
- 事件样例：`{"type":"assistant/message","seq":475,"time":1795962097374,"data":{"turn":3,"step":42,"message":{"role":"assistant","content":[...]}}}`
- 回答原句（节选）：「书 p.124 / PDF p.145」「跳到：**PDF p.145**（这本偏移…）」「到达后应看到：Ex. 6.30 的谱面锚点。」
- `kb_jump {slug:"baragwanath_solfeggio_2020", page:145}` → 「书 p.145 → PDF 第 166 页；锚点 Ex. 7.9」
- `kb_search` 命中 `[[baragwanath_solfeggio_2020#124]]`，snippet：「🎼 **谱例 Ex. 6.30**…｜**书 p.124 / PDF p.145**｜谱面未转写」

## 附录 B：代码索引

| 文件 | 位置 | 内容 |
|---|---|---|
| `client/src/46-agent.js` | 553-703 | DockBar（当前 lead 打开面板、搜索/存笔记/面板三个 BarAction；P1 删面板项、搜索改内联） |
| `client/src/46-agent.js` | 641-651 | `lead` 点击 → `openPanel()`（**保留**） |
| `client/src/46-agent.js` | 约 683 | `icon:'external'` 面板 BarAction（**删除**） |
| `client/src/46-agent.js` | 706-745 | SaveAction（assistant-actions，使用 sessionId+messageId） |
| `client/src/46-agent.js` | 748-795 | TurnSuggest（turnTail 模板） |
| `client/src/46-agent.js` | 797-823 | mount：dock order 60 / save 85 / turn 95 |
| `client/src/45-reader.js` | 319-360 | `KBReader.open`（同 doc 复用标签、翻页重建 iframe；P1 加 `pdfPage`） |
| `client/src/45-reader.js` | 984 | `__onOpen` 回调 |
| `client/src/40-shell.js` | 3644-3696 | 面板内 `openCitationDoc` → `KBReader.open` |
| `client/src/10-markdown.js` | 409 | `.kb-cite` 只由插件自家 Markdown 生成 |
| `client/src/30-data.js` | 3699-3830 | 面板搜索表单与 `/search` 调用（内联搜索可复用样式/请求形状） |
| `client/src/20-common.js` | 360 | `UI.Switch`（popover 头部的开关） |
| `src/host/agent.js` | 453 | `currentTurn(exec)` |
| `src/host/agent.js` | 540-600 | `kb_search` execute（跨库合并逻辑；抽 `searchScoped` 的位置） |
| `src/host/agent.js` | 670-743 | `kb_jump` execute（P0 加 `pdf_page` 参数） |
| `src/host/agent.js` | 682 | `textBlocks(value)`：当前只返回字符串 |
| `index.js` | 705 | `sessionActivity`（轮次翻篇归零） |
| `index.js` | 837 | `sessionState`（聚合快照） |
| `index.js` | 868 | `findMessage`（live → queried → log） |
| `index.js` | 1040/1064/1106/1132 | state/scope/summary/message 路由 |
| `index.js` | 1175 | 未匹配路由的 daemon proxy（搜索接口的现有通道） |
| `index.js` | 1504-1540 | `messageInLog`：按 zstd 魔数切帧、从尾部找消息 |
| `src/host/scope.js` | 全文 | 会话级 JSON 存储范式（原子写、缓存、淘汰） |
| `server/kb/catalogue.py` | 253-296 | 锚点行解析（`书 p.X / PDF p.Y`） |
| `server/kb/service.py` | 1705-1736 | `doc_pdf_info`（pdf_page、anchors） |
| `server/kb/service.py` | 1464-1481 | `search()`（可选补 pdf_page/anchor 的位置） |
| `server/kb/search.py` | 367 | `_make_result`（当前只给书页 page） |
| `server/kb/pdflink.py` | 769 | `book_page_to_pdf`（P0 新增反向 `pdf_page_to_book`） |
| `tests/client.mjs` | 1045-1103 | P16 DockBar 用例（断言搜索/面板按钮，需改为内联搜索/无面板按钮） |
