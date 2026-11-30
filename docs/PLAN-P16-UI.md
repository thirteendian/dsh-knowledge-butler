# P16-UI：把知识管家挂到每个对话页（设计稿 v1，等确认）

> 目标（用户 m04703）：知识管家开启后，**每个 agent 对话页**都要有一块合理的 UI，显示知识管家状态、笔记状态、学习进度，并提供「把这段存成笔记」的入口；开关可控。
> 前置事实全部来自实时 `cordis_inspect_query` 与已装插件源码，非推测。

---

## 0. 现状（P16 已完成 / 未完成）

| 能力 | 状态 | 说明 |
|---|---|---|
| 设置 → Agent 集成 三个开关 | ✅ | `GET|POST /settings`，落 `<runtime>/settings.json` 0600 |
| 系统提示段（先查库再回答） | ✅ | `systemPrompt.section`，**text 必须同步**（async 曾导致 `text.indexOf is not a function` 崩整个 turn） |
| 4 个宿主工具 | ✅ | `kb_search / kb_get / kb_jump / kb_note_save`，`tools.register(def,{when})` 随开关上下 |
| 对话页 UI（状态/进度/存笔记按钮） | ❌ | 本轮要做 |
| 笔记建议卡片 | ❌ | `actionCards.register` 需要 `ZodType`，本项目无 zod；且 `propose_action` **当前不在工具列表里**（165 个工具中确认没有）→ 阶段 0 先探 |
| 存笔记去重 | ❌ | 验收要求「两次存笔记不重复」 |

---

## 1. 三个 UI 面（都在对话页内，不改 app root）

### 面 A：composer 下方的「知识管家状态条」
槽位 `conversation.input.dock`（list，session 作用域，standardProps 含 `sessionId`、`useConversation`、`useChat`、`useSession`、`useProjection`）。

折叠态（默认，一行 36px）：
```
📖 知识管家 ● [全部资料库 ▾] · 笔记 44 · 本轮查了 3 次   [搜索] [PDF 跳转 4] [存笔记]
```
- 左起：**资料库下拉**（`全部资料库` + 每个 collection），选择写进 `/session/{sid}/scope`；
  选「全部」时对话里的 `kb_*` 可跨库检索，选某一个库时它就是会话的硬范围（见 `docs/API.md` §3.3.1）。
  原来这里显示「掌握 N · 待解 N」——两个数字没人用，已按用户要求删掉（数据仍在面板的「学习线」页）。
- 索引点：● 正常 / ● 关键词模式（无向量）/ ● 索引过期（黄色）/ ● 服务未就绪（灰）
- 当轮检索计数：本轮调用 `kb_*` 次数 > 0 时追加「本轮查了 N 次」
- 右侧按钮（P17 起）：**搜索**（在状态条上方展开对话内联搜索，不跳面板、不改路由）、
  **PDF 跳转 N**（0 时灰态；点击在本对话内展开按轮分组的弹层，不跳面板）、
  **存笔记**（弹窗，正文留空手写）。展开侧栏面板改为点左侧整块 **lead**（📖 知识管家），
  不再单独放「面板」按钮；这三项与「PDF 跳转」维护开关都在设置 → Agent 集成里可关。
- 展开态：点击状态条本身 → 展开为 3 行小卡（仓库/资料库、当前学习线 3 个数字、最近 3 条笔记标题 → 点击打开面板对应笔记），再点收起。展开态高度 ≤ 168px，不遮挡输入框。

约束：`position: fixed` 必须 portal 到 `document.body`；portal 出去的节点要自己带变量——
`.kb-modal-mask` / `.kb-toast-host` 现在是 `.kb-portal`（与 `.kb-root` 共用 `--kb-*` 定义），
否则 primary 按钮只有白字、看起来像「只有一个取消键」。

### 面 B：每条 assistant 消息的「存为笔记」
槽位 `conversation.chat.assistant-actions`（ownerProps `{messageId}`），order 85（在 mnemon-save 90 之前）。
- 图标按钮「存笔记」，hover tooltip「把这条回答存进知识管家」。
- 点击 → portal 弹窗（复用 `KBUI.Modal`）：
  - 标题 / 类型 / 标签：取自 `GET /session/{sid}/message/{mid}/summary`（有引用时 concept，否则 answer）
  - 资料库：默认当前 collection，可切
  - 正文：**摘要**预填（`**结论** / **要点** / **引用**` 三段，规则生成、不调模型），可编辑；
    顶部一行提示「已按结论+要点+引用整理（N 处引用）」
  - 底部：`改用原文全文`（ghost，按需拉整段回答，替换掉摘要）/ 取消 / **保存笔记**
- 去重：提交带 `dedupe_key = sha1(sessionId + messageId + collection)`，daemon 侧唯一索引，重复返回 `duplicate_of` → 按钮直接显示「已存过」。

### 面 C：turn 尾的「要不要存成笔记」建议条
槽位 `conversation.chat.turnTail`（mnemon 用它放 turn 工具条，order 100）。

**不做 LLM 判断**（会多一次模型调用、且不可预测），用确定性规则触发，命中任一即出建议条：
1. 本轮调过 `kb_*` 工具 ≥ 2 次；或
2. 本轮回答里有 ≥ 2 个 `slug p.N` / `[[…]]` 引用；或
3. 本轮有 `kb_note_save` 之外的新引用（说明 agent 查了库但没存笔记）

建议条（一行）：
```
这轮查了 3 条资料、引用了 2 页 · [存成笔记] [换个标题] [不用了]
```
- 「存成笔记」→ 同一个弹窗（预填同上，正文取本轮最后一条 assistant 消息）
- 「不用了」→ 本次会话内同一 turn 不再提示（记住 turnId）
- 全部受设置项 `noteSuggest` 控制

同一槽位还注册一行 **PDF 跳转**（id `knowledge-butler-jumps`，order 90，在 mnemon 的
turn 工具条 100 之前）：本轮回答推荐回看的页面按「书 p.X → PDF Y · Ex. N」列出，
最多 2 条 + 「还有 N 页」；点击直接用 `KBReader.open({docId, page, pdfPage})` 打开 PDF。
关闭该会话的维护开关后这一行消失，且不再扫描。

---

## 2. 设置项扩展（`settings.json`，全局）

现有：`agentTools / agentPrompt / agentAutoAttach / noteSuggest`。
新增：`dockBar`（面 A）、`saveAction`（面 B）、`turnSuggest`（面 C）。

- 开关变更 → 客户端订阅 settings 快照，**动态 register / unregister 槽**（照 dsh-mnemon 的 `Pd(e,'turnBar')` 模式，而不是在组件里 `return null`）。
- 设置页「Agent 集成」区块改成 6 行（3 个已存在 + 3 个 UI 面），每条带一句说明「关掉后对话页立即消失，无需重启」。
- 保持现有约定：全局开关（不按会话），因为系统提示段无法按会话卸载。

---

## 3. 后端改动（最小集）

### 3.1 新增聚合接口 `GET /session/{sessionId}/state`
一次拿齐对话页 UI 需要的数据（避免 5 个请求打满 10s 轮询）：
```json
{
  "store": {"store_id":"st_…","name":"知识管家","collection":{"id":"baroque","name":"巴洛克对位"},
            "index":{"status":"ok","chunks":19146,"vectors":19146,"model":"BAAI/bge-m3","dim":1024}},
  "health": {"daemon_state":"ready","degraded":[]},
  "lines": [{"line_id":"line_partimento","title":"Partimento 基础","mastered":6,"open":3,"next":"…"}],
  "notes": {"total":44,"recent":[{"note_id":"…","title":"…","updated_at":"…"}]},
  "activity": {"turn_searches":3,"turn_cites":2,"note_hint":true},
  "settings": {"dockBar":true,"saveAction":true,"turnSuggest":true}
}
```
- 全部来自已有 daemon 接口（`/health`、`/stores/{id}/collections`、`/lines`、`/notes`），Host 侧聚合 + 15s 缓存（health 复用现有 10s 轮询结果）。
- `sessionId` 只用于 key 缓存与 activity 归属；**不落盘**会话内容。

### 3.2 活动计数 `kb_activity`
- Host 在 4 个工具的 `execute` 里累加 `{sessionId → {turn_searches, last_note_id}}`，内存环形表（每会话最近 20 turn），进程退出即丢（够用）。
- 同时统计引用：在工具返回文本里数 `slug p.N` / `[[…]]` 出现次数。

### 3.3 笔记去重 `dedupe_key`
- `POST /collections/{c}/notes` 增可选 `dedupe_key`；`note` 表加 `dedupe_key TEXT`（唯一索引，NULL 不参与）。
- 命中 → 返回 200 + `{note_id, duplicate_of:true}`（不报错）。
- 迁移：旧库 `ALTER TABLE` + `CREATE UNIQUE INDEX`（幂等，失败跳过）。

---

## 4. 阶段 0：三个未知点探针（必须先做，约 2 小时）

| # | 未知 | 探法 | 决策 |
|---|---|---|---|
| 1 | 注册 `actionCards` kind 后 `propose_action` 会不会出现在工具列表 | 注册一个 `probe` kind → `cordis_inspect_query` Tool.listTools 过滤 `propose_action` | 出现 → P16 增加「agent 主动提议存笔记」卡片（面 D，优先级低）；不出现 → 只用面 C 的确定性建议 |
| 2 | 客户端怎么拿到 assistant 消息正文 | 读 `dsh-client-*` 源码里 `useProjection` / `useSession` 的返回结构（`~/.dsh/profiles/desktop/node_modules/`），必要时 `cordis_inspect_query` client/Slots | 拿得到 → 面 B/C 预填正文；拿不到 → 面 B 只预填标题+引用，正文留空手写（降级但可用） |
| 3 | `conversation.chat.turnTail` 里能否读到本轮工具调用列表 | 同上，找 projection 里 tool-call 记录 | 能 → 用真实 kb_* 计数；不能 → 退回「回答里有 ≥2 个引用」单条件 |

探针结果写进 `docs/API.md` 的「客户端契约」小节，避免下次再查。

---

## 5. 实施顺序与验收

| 阶段 | 内容 | 文件 | 验收 |
|---|---|---|---|
| P16U-1 | 阶段 0 探针 + 结论 | `docs/API.md` | 三条结论明确，含降级选择 |
| P16U-2 | 后端：`/session/{sid}/state`、`dedupe_key`、`kb_activity` | `index.js`、`src/host/agent.js`、`server/kb/{httpd,service,db,notes}.py` | e2e 新增 4 项（聚合接口字段、activity 计数、dedupe 重复返回 `duplicate_of`、旧库迁移幂等） |
| P16U-3 | 面 A 状态条（折叠/展开）+ 开关 | `client/src/46-agent.js`、`46-agent.css` | 预览台渲染两种状态；关开关后槽位注销（`tests/client.mjs` 断言注册数） |
| P16U-4 | 面 B 存笔记弹窗 + 面 C 建议条 | 同上 | 预览台点按钮走完「预填 → 保存 → 已存入」；重复保存不产生第二条 |
| P16U-5 | 设置页 6 行开关 + 文案 | `client/src/40-shell.js` | 关任一开关，对话页对应 UI 立刻消失（不刷新） |
| P16U-6 | 真机验收 + 文档 | `BUILDLOG.md`、`README.md` | 新开会话看到状态条；点消息上的「存笔记」能存；两次存同一条不重复；关开关后消失 |

工期：P16U-1 ~2h，P16U-2 ~0.5d，P16U-3 ~0.5d，P16U-4 ~0.5d，P16U-5 ~0.5h，P16U-6 ~0.5d → **约 2.5 天**（可与 P18 的第 ① ② 项并行，两者文件不冲突）。

P16U 完成后再进 **P18**：① `RERANK_TOPN=8` 截断 ② numpy 批量点积 ③ golden set ④ 中文虚词边界 ⑤ title 加权 + 跨库 RRF。

---

## 6. 风险与降级

| 风险 | 影响 | 降级 |
|---|---|---|
| 客户端拿不到消息正文 | 面 B 预填为空 | 只预填标题/引用/标签，正文手写；或存「引用卡」（正文 = 引用列表） |
| `input.dock` 高度挤压输入区 | 体验差 | 折叠态固定 36px，展开态推入而非浮层；窄屏（<640px）只显示 📖 图标 + 索引点 |
| 槽位随会话切换重建导致状态丢失 | 闪烁 | UI 状态全放模块级（照 KBJobs/KBReader 的做法），组件只订阅 |
| DSH 版本无某个槽位 | 该面静默缺失 | 注册全部包 `ctx.slots.inject` + try/catch，缺槽只少一个面，不影响另两个 |
| 每个对话页都轮询 `/session/state` | 请求偏多 | 只在「面 A 已注册且页面可见」时轮询，间隔 30s；切到别的会话立即停 |

---

## 7. 明确不做（本轮）

- 不做按会话的独立开关（系统提示段无法按会话卸载）。
- 不在对话页做完整面板（搜索/资料/笔记/学习线仍只在侧栏面板里）。
- 不做 agent 自动写笔记（只做「人在对话页一键存」+ 现有 `kb_note_save` 工具）。
- 不改 `main` / `sidebar.panellist` 现有注册方式。

---

## 8. 接口契约（v1，实施以本节为准）

### 8.1 阶段 0 探针结论（已做）

| # | 结论 |
|---|---|
| 1 | **`propose_action` 只有 agent 加载了与 `kind.skill` 同名的 skill 才会声明**（`dsh-action-cards/src/index.ts:414 declares()`：`skills.has(kind.skill)`）。本插件没有注册 skill 的通道 → **actionCards 方案本轮不用**，只做面 A/B/C 的确定性 UI。 |
| 2 | 客户端 `conversation.chat.assistant-actions` 只拿到 `{messageId}`；消息正文在 chat 包内部（`assistantText(closing.blocks)`），未通过标准 props 暴露 → **正文由 Host 端按 messageId 取**（`GET /session/{sid}/message/{mid}`），客户端只负责展示与编辑。 |
| 3 | 本轮建议条不依赖 turn 工具列表，用 Host 侧 `kb_activity` 计数（确定性、无额外模型调用）。 |

### 8.2 Host 新路由

```
GET /session/{sessionId}/state?store=<id|name>&collection=<id|name>
→ { settings:{dockBar,saveAction,turnSuggest,agentTools,agentPrompt,agentAutoAttach,noteSuggest},
    store:{store_id,name},
    collections:[{id,name,docs,notes,index_status,vectors:{count,status,model,dim}}],
    line:{line_id,title,mastered,open,next}|null,
    notes:{total,recent:[{note_id,title,updated_at}]},
    activity:{searches,cites,turn},
    jumps:{enabled,total},
    daemon:{state,degraded} }

GET  /session/{sessionId}/jumps?turn=N
POST /session/{sessionId}/jumps/scan        {turn?, force?}
GET  /session/{sessionId}/jumps/settings    → {session_id,enabled,total}
POST /session/{sessionId}/jumps/settings    {enabled}
GET  /session/{sessionId}/search?q=&k=8&target=sources
→ {query, results:[{doc_id,slug,title,book_page,pdf_page,anchor,snippet,…}], degraded:[]}

GET /session/{sessionId}/message/{messageId}
→ {text, role:"assistant", at:"ISO"} | 404 {error:{code:"not_found"}}
```

### 8.3 设置项（`<runtime>/settings.json`）

`DEFAULTS = { agentTools:true, agentPrompt:true, agentAutoAttach:true, noteSuggest:true, dockBar:true, saveAction:true, turnSuggest:true }`
`POST /settings` 只接受这 7 个布尔键；空 patch → 400；未知键 → 400。

### 8.4 Daemon

- `POST /collections/{c}/notes` body 新增可选 `dedupe_key`（≤128 字符）：
  - `note` 表加 `dedupe_key TEXT`，`CREATE UNIQUE INDEX IF NOT EXISTS note_dedupe ON note(collection 内唯一)`（NULL 不参与）。
  - 命中已存在 → 200 `{ note_id, duplicate_of:true, rev }`（不报错、不写第二条）。
- `GET /collections/{c}/notes` 返回项新增 `dedupe_key`（可为 null）。

### 8.5 客户端

- 文件：`client/src/46-agent.js`（`var KBAgentUI = (function(){…})()`，暴露 `install(ctx)` / `refresh()`）、`client/src/46-agent.css`。
- `install(ctx)`：读一次 `GET /settings`，按 `dockBar/saveAction/turnSuggest` 注册三个槽；订阅 settings 变更（`ctx.locale`/自轮询 30s）动态增删。
  - `conversation.input.dock`：`{name:'conversation.input.dock', id:'knowledge-butler-dock', order:60}`
  - `conversation.chat.assistant-actions`：`{name:'conversation.chat.assistant-actions', id:'knowledge-butler-save', order:85}`
  - `conversation.chat.turnTail`：`{name:'conversation.chat.turnTail', id:'knowledge-butler-jumps', order:90}`（PDF 跳转行）
  - `conversation.chat.turnTail`：`{name:'conversation.chat.turnTail', id:'knowledge-butler-turn', order:95}`（存笔记建议）
- 所有浮层 portal 到 `document.body` 且外层加 `.kb-root`。
