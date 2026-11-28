# P1/P2 批次 C 报告：Host / Client 修复

- 日期：2026-11-28
- 执行：host（批次 C；客户端、构建脚本、Reader 与测试由本代理完成；`index.js`、`src/host/settings.js`、`src/host/agent.js` 由 lead 并行改）
- 依据：`docs/AUDIT-2026-11-28.md` §4.1、§4.3-M1、§4.4-R2、§5；`docs/PLAN-P1P2-2026-11-28.md` §2.C、§3.C
- 任务：`task-3`

**结论**：18 项全部落地。三套测试全绿：`tests/host.mjs` **35/35**、`tests/client.mjs` **14/14**、`tests/reader.mjs` **13/13**；`node scripts/build-client.mjs` 与 `--check` 均通过（440.2 KB，sha256 `277bd420692a…`）。构建校验已能在四种破坏场景下退出非 0；Markdown 病态输入从 1000ms 级降到 10ms 级；阅读器 404/断网有失败态与「切到逐页」；会话路由的编码穿越被 400 拒绝。

## 0. 状态总表

| # | 项 | 状态 | 证据 |
| --- | --- | --- | --- |
| 1 | P1-H1 Markdown O(n²) | 完成 | 扫描预算 4096 字符/200k 步；20k 病态串 1073.9ms→8.0ms；16 文档语料渲染结果与旧实现 0 差异 |
| 2 | P1-H2 build --check 假绿 | 完成 | 重新生成后逐字节比对 + 片段标记 + 关键串 + `node --check`；4 种破坏各自 exit 1 |
| 3 | P1-H3 阅读器无失败态 | 完成 | Range 探测 + 8s 超时 + 失败块 +「切到逐页」；reader 用例覆盖 404/断网/206 |
| 4 | P1-H4 session 路径穿越 | 完成（lead） | `isSafePathSegment` 先解码再校验；编码 `../` 返回 400；host 用例 |
| 5 | P1-H5 Esc 抢 Modal | 完成 | reader 只在无 Modal 时处理 Esc，且不再 `stopImmediatePropagation`；reader 用例 |
| 6 | P1-H6 设置/缓存/i18n | 完成 | settings `read()` 按 `mtimeMs:size` 失效；`ensureStyles()` 热替换；zh/en 102 键对齐；`agentAutoAttach` 接成总开关并在设置页可改 |
| 7 | P1-M1 Host 工具对齐 MCP | 完成（lead，执行断言本代理补） | `mode/line/debug/all_collections`、`k` 夹 1..12、`kb_get` 无 page 返回整段、`sources/dedupe_key`、`[[slug]]` 无页引用 |
| 8 | P1-R2 MCP 静默消失（client） | 完成 | 设置页 `McpSection` 消费 `/ping.mcp`；ready 不报错，缺 python/脚本时给修复链路 |
| 9 | P2-01 客户端测试太弱 | 完成 | 真实 hooks 引擎：点导航真重渲染；host 侧同源/跨源走真实 HTTP server |
| 10 | P2-02 reader loadInfo 缓存 | 完成 | `invalidate(docId?)`；catalogue 重建/删资料后失效；`pdfPageOf` 走 book_to_pdf → page_offset(same/offset/unknown/spread)，不硬塞书页号 |
| 11 | P2-03 卸载残留/单例/缓存 | 完成 | `installAgentLayer` 异常回滚已注册项；activity 改成每次安装一份；客户端三处缓存设上限 |
| 12 | P2-04 旧 exit 回调/误杀 | 完成（lead） | `if (child === proc)` 才清空；`isButlerPid` 还要求 cmdline 含本仓库根或 runtime 目录 |
| 13 | P2-05 46-agent 闪烁/轮询 | 完成 | 先拉设置再 sync（不再挂载后立刻卸载）；`document.hidden` 暂停轮询、可见立即刷新（有测试） |
| 14 | P2-06 列表分页 | 完成 | docs/notes/lines 带 `limit/offset`，超窗口显示「还有 N 条未显示」+「加载更多」 |
| 15 | P2-07 Modal a11y | 完成 | 焦点陷阱/还原、滚动锁、`aria-labelledby`、portal 到 body；遮罩 `mousedown` 不直接关 |
| 16 | P2-08 Markdown `href="#"` | 完成 | 引用链接点击只 `preventDefault`，不再跳页首 |
| 17 | P2-14 资料计数 | 完成 | 「43 份资料 · 157 条笔记」，不再拿 `allDocs.length` 冒充资料数 |
| 18 | P2-11 `--token` 经 ps 可见 | 完成（lead） | spawn argv 不再含 token；token 走 runtime.json；host 用例覆盖 |
| — | 验收 | 通过 | 三套测试 + 构建 + `--check`，见 §10 |

## 1. P1-H1：Markdown 未闭合标记的 O(n²)

**问题**：`client/src/10-markdown.js` 里四个扫描器（`renderInlineRaw` 主循环、`parseCitation`、`parseStrike`、`findLabelEnd` / `findParenEnd`）遇到未闭合的 `~~`、`[`、`[a](` 会一路扫到串尾；每个 `[` 都触发一次全串扫描，20k 输入 1–3.5 秒。

**改动**（只改 `client/src/10-markdown.js`）：

- 新增 `SCAN_WINDOW = 4096`、`SCAN_BUDGET = 200000`、`newScan()`、`scanCan(scan, origin, at)`：任一候选最多向后看 4096 字符，整段渲染最多消耗 20 万步。
- `renderInlineRaw` 每次渲染建一个 `scan`，并把它串给 `parseCitation` / `parseStrike` / `parseEmphasis` / `findCodeClose` / `findEmphasisClose` / `findLabelEnd` / `findParenEnd`；预算或窗口用尽时这些函数返回 -1，调用方按字面文本输出并 bail。
- `parsePagemark` 的 `indexOf('〕')` 换成 41 字符窗口（pagemark 本身只有 40 字符）。
- 表格行 `splitTableRow` 里的 `findCodeClose` 不传 scan：行长度有限，保持原行为，避免改变表格解析。
- 未关标记者一律退化成字面文本；合法输入（闭合的引用/链接/删除线）结果不变。

**验证**：用 `git show HEAD:client/src/10-markdown.js` 的旧实现做差分，16 份文档（标题、强调、删除线、代码、引用、链接/图片/参考式链接、围栏、表格、任务列表、pagemark、嵌套、CRLF）`render()` 与 `renderInline()` **0 处差异**。病态输入（`render`，旧 → 新）：`'['*20000` 1073.9ms → 8.0ms；`'[a]('*5000` 145.8ms → 3.9ms；`'[[a'*6666` 693.6ms → 3.8ms；`'!['*10000` 1069.9ms → 6.0ms；`'~~'*10000`、`'('*20000`、围栏、1 MB 纯文本均无退化（0.2–5ms）。bail 之后正常链接仍渲染（`after-bail link: true`）。

## 2. P1-H2：build `--check` 的假绿

**问题**：旧 `scripts/build-client.mjs` 的 `--check` 只跑 5 条正则，缺 JS 片段只打警告并用 PLACEHOLDER 顶替，缺 CSS 直接 `continue`，从不与 `client/index.js` 比对，也不检查产物语法——源码改了、产物过期照样打勾。

**改动**（`scripts/build-client.mjs` 重写）：

- 生成阶段：缺任何 JS/CSS 片段都 `fail()` 退出 1（两种模式都一样），收集每个片段的标记行（`/* ---- <file> · <label> ---- */`、`/* ---- <file> ---- */`）。
- `inspectBundle()`：断言所有片段标记、关键串（`id: '@local/dsh-knowledge-butler'`、`var KB_PANEL_ID = `、`ctx.slots.inject('shell.overlay'`、`ctx.locale.register(KB_NS, KB_LOCALE)`），把内容写到 `os.tmpdir()` 后跑 `node --check`。
- `normalizeBundle()`：只把头部 ` * 生成时间：…` 一行替换成占位（唯一白名单），其余逐字节比较；不一致时报告首处差异字符位、两侧大小与 sha256。
- `--check`：产物必须存在 → 重新生成 → 归一化比对 → 比对失败 exit 1；通过时打印大小、片段数、sha256。
- 构建模式：写盘后重新读回并再跑一次 `inspectBundle`。

**验证**（每次备份/还原，4 种破坏都 exit 1，文案可区分）：

1. 改 `client/src/45-reader.js` 不重建 → `✗ client/index.js 过期：与源码重新生成的结果不一致（约第 362465 字符起不同）` + 大小/sha256；
2. `mv client/src/46-agent.css` → `✗ 缺少样式片段 client/src/46-agent.css（缺了界面会掉样式，不能静默跳过）`；
3. 往产物尾部追加 `function broken( {` → 过期提示 + `✗ client/index.js 不是合法的 JavaScript（node --check 失败）: SyntaxError: Unexpected end of input`；
4. `mv client/src/46-agent.js` → `✗ 缺少源片段 client/src/46-agent.js（KBAgentUI…）`。

正常路径：`node scripts/build-client.mjs --check` → `✓ client/index.js 与源码一致（7 个 JS 片段 / 5 个 CSS，440.2 KB，sha256 277bd420692a…）`，exit 0。

## 3. P1-H3：阅读器 PDF 失败态

**问题**：`client/src/45-reader.js` 的 iframe 只挂 `onLoad`；404 或 daemon 掉线时浏览器照样触发 load，遮罩与「若长时间空白」提示一起消失，用户面对一块空白。

**改动**：

- Overlay 新增探测 effect（依赖 `[viewKey, retryToken, version]`）：`window.fetch` 存在时对 PDF 地址发 `GET` + `Range: bytes=0-0`，`AbortController` 8 秒超时；状态 200–399（含 206）算通过，其余 `HTTP <status>`，抛错保留原始 message，超时给专门文案。
- 失败时不再渲染 iframe：`.kbr-fail` 块给「PDF 没能加载：服务不可达、已登出，或文件不存在（404）」+ 具体错误 + 「重试」（重建 iframe key）与「切到逐页」两个按钮。
- iframe 同时补 `onError`；探测不到的宿主（没有 `window.fetch`）保持旧的 onLoad 行为。
- 逐页模式的失败块文案/「重试」也走 i18n。

**验证**：`tests/reader.mjs` 由 6 例扩到 13 例，新增 404（无 iframe、含 `HTTP 404`、点「切到逐页」后请求 `/page.png?n=5`）、断网 reject（保留 `net down`）、206（iframe 保留）三例。

## 4. P1-H4：session 路由的路径穿越（lead 完成，记录契约）

`index.js` 不再对原始 `url.pathname` 做匹配后再解码：路由先 `safeDecode`，再由 `isSafePathSegment()`（拒绝 `''`、`.`、`..`、含 `/`、`\`、`\0`、绝对路径、超 256 字符）校验，`findMessage` 读盘时对 `workspace` 与 `sessionId` 都做同样校验，路径只在 `SESSIONS_DIR` 内拼接。`readLoggedMessage` 仍会枚举 workspace 目录，但只读 `workspace/sessionId/session.v4.jsonl[.zstd]`，不再整 workspace 全文件读。host 用例：`GET /session/%2E%2E%2F.../state` 与 `message` 均 `400 bad_request`。

## 5. P1-H5：Esc 与 Modal 的抢占

**问题**：阅读器在 `window` 捕获阶段 `preventDefault + stopImmediatePropagation`，Modal 挂在 `document` 冒泡上的 Esc 永远收不到。

**改动**：`onKeyDown` 的 Esc 分支先看 `UI.activeModals()`（`20-common.js` 新增的打开计数）；大于 0 时直接返回，交给 Modal 自己关；否则 `preventDefault + stopPropagation`（不再 `stopImmediatePropagation`）并关书壳。

**验证**：reader 用例「Modal 打开时 Esc 不关阅读器、只关 Modal」与「单独阅读器 Esc 关书壳」；Modal 侧用例另测 Esc 触发 `onClose` 并 `preventDefault`。

## 6. P1-H6：设置缓存、样式热更新、i18n、agentAutoAttach

**问题**：`src/host/settings.js` 的 `read()` 首次读入后永久缓存，手改 `settings.json` 不重启不生效；`20-common.js` 的 `ensureStyles()` 见到 `#kb-styles` 就返回，热更新后一直是旧 CSS；`05-locale.js` 只有 20 个键，切 en 后设置页/阅读器/agent 面板仍是中文；`agentAutoAttach` 有默认值但没有任何消费方。

**改动**：

- `src/host/settings.js`（lead）：缓存带 `mtimeMs:size` 身份，文件变了就重读；写操作仍原子替换并更新缓存。
- `client/src/20-common.js`：`ensureStyles()` 计算 CSS 的 FNV-1a 签名 + 长度，写入 `data-kb-css`；已有 `<style>` 且签名不同就替换 `textContent`，相同则不动（首次注入语义不变）。
- `client/src/05-locale.js`：扩展为 zh/en 各 102 键（导航、资料/笔记/学习线、阅读器、agent 三入口、设置页含 MCP），并新增 `KB_I18N`（`t/tmpl/fmt/setLang/getLang/detect`）。`20/30/40/45/46` 的界面文案改走 `KBUI.t` / `KBUI.tmpl`。
- 设置页 `AgentSection` 新增「自动挂载对话入口」行并本地化；`client/src/46-agent.js` 的 `sync()` 把它当总开关：关掉即注销三个对话槽位，打开则按各自开关挂载。
- 阅读器、agent 面板（DockBar/SaveAction/TurnSuggest）、MCP 区块的硬编码中文全部换成键。

**验证**：client 用例「旧 `<style>` 被替换（61 KB）」；「zh/en 键集合对齐、en 不残留中文（102 键）」；「`lang=en-US` 下导航是 Overview/Sources/Notes/Lines/Settings」；host 用例「settings.json 外部修改后无需重启即生效（mtime 缓存失效）」。

## 7. P1-M1：Host 工具与 MCP 对齐（lead 实现，执行断言本代理补）

- `kb_search` 参数补 `mode`(hybrid/keyword/vector)、`line`、`debug`、`all_collections`；`k` 统一夹到 1..12（默认 6）；`all_collections` 逐库检索后按 score 合并、`degraded` 追加 `partial_errors`。
- `kb_get` 的 `page` 变成可选：不传就不带 `page=` 去 `/docs/{id}`，引用输出 `[[slug]]`，正文按整段返回；传了才拼 `[[slug#pN]]` 与 `p.N`。
- `kb_note_save` 补 `sources`（清洗 `[[...]]` 后写到正文 `## 引用` 段）与 `dedupe_key`（透传；重复时返回 `duplicate_of` 提示）。
- `formatSearch` 无页码时输出 `[[slug]]`，不再产生 `[[slug#]]`。
- 系统提示对 Host/MCP 两种传输都成立（`kb_jump` 只在 Host 存在，措辞不再假设两种传输都有）。

**验证**：host 用例断言 schema（4 个新参数、`page` 非必填、`sources/dedupe_key` 存在、无页引用）；新增执行断言：`k=99` 实际请求 `k=12`、`mode=vector&line=L1&debug=1` 原样透传、`kb_get` 无页时 URL 无 `page=` 且正文为整段、有页时 `page=3` + `[[C011#3]]`、`kb_note_save` POST body 含 `## 引用`/`[[C011#p49]]`/`dedupe_key`。

## 8. P1-R2：客户端消费 MCP 状态

设置页新增 `McpSection`（资料库/密钥之后）：`GET /ping` 读 `mcp` 与 `python_error`，`ready` 时只显示状态点与脚本/python 路径；缺 venv、缺脚本或 python 不可用时显示 `.kb-error`（`role=alert`）与修复链路（`npm run setup` → `npm run paths` → `npm run paths:check` → 重启 DSH），可「重新检查」。

**验证**：client 用例在 `/settings` 路由下断言发出 `/ping`、MCP 区块存在、ready 时无 `.kb-error`。

## 9. P2 项

- **P2-01**：`tests/client.mjs` 重写为真实 hooks 引擎（`useState/useRef/useMemo/useCallback/useEffect` + 递归渲染 + effect 队列 + 脏标记），hook 状态按「树位置 + 组件类型」分桶（否则同一位置 概览↔资料 会串 index）。用例：挂载 `main` → 点「笔记」导航 → 真重渲染，`.kb-nav-active` 变「笔记」且带 `aria-current=page`。host 侧原有请求已走真实 `http.createServer`，同源 200 / 跨源 403 / 无 Origin 非 JSON 写 403 均有用例。
- **P2-02**：`KBReader.invalidate(docId?)` 清 `infoPages/infoPdfMap/infoOffset/infoSpread` 并 `emit()`；`loadInfo(docId, force)` 支持强制刷新，effect 依赖加 `version`（invalidate 后重新拉 pdfinfo）。`pdfPageOf` 顺序：`book_to_pdf` 命中 → `page_offset`（`offset` 用 `pdf = book - delta`，`same` 原页，`unknown` 返回 null，`spread` 按 `book_pages` 判恒等/半页）→ 都没有才退回书页号/null，`pdfUrl` 对 null 不拼 `#page=`。调用方：`40-shell.js` 的 `/admin/reload` 之后、`30-data.js` 删除资料成功后。reader 用例 4 例覆盖（偏移、unknown、invalidate 刷新、映射缺失）。
- **P2-03**：`installAgentLayer` 用 `disposes` + `try/catch disposeAll()` 保证异常时回滚已注册工具；`kbActivity` 模块单例改为 `activity = createActivity()` 每次安装一份，`index.js` 用 `layer.activity` 注入服务。客户端：reader 的 info 三表保留最近 64 本（lead 随后改为 200 并 `touchInfo`），30-data 的资料缓存单键天然有界，46-agent 的 `stateCache` 32 个会话、`savedByMessage` 500 条。
- **P2-04**（lead）：`child.on('exit')` 只有 `child === proc` 时才清空（旧进程退出不会打断新进程）；`isButlerPid` 除 `/butlerd\.py/` 还要求 cmdline 含本仓库 `PLUGIN_ROOT` 或 `RUNTIME_DIR`。
- **P2-05**：`install()` 不再先 `sync()` 再拉设置（那会挂载后立刻卸载）；改为 `loadSettings(true)` 完成后 `sync`，并用 `disposed` 标记避免卸载后回调继续挂载。`useSessionState` 的 `pull()` 在 `document.hidden` 时直接返回，`visibilitychange` 转可见时 `pull(true)`。用例：隐藏时 0 次 `/session/.../state`，转可见后 ≥1 次。
- **P2-06**：`docs` 80 / `notes` 50 / `lines` 50 的窗口 + 重置 effect；请求带 `limit/offset`（服务端当前忽略，见 §11）；窗口小于总数时显示「还有 N 条未显示」与「加载更多」，点击按页增大窗口，不静默截断。
- **P2-07**：Modal 用标题 id + `aria-labelledby`、`role=dialog`、`aria-modal`、`tabIndex=-1`；打开时记录并锁 `body.style.overflow`、把焦点移入对话框，Tab/Shift+Tab 在可聚焦元素间环绕，关闭时还原滚动与焦点；`mousedown` 只记录「是否落在遮罩上」，`click` 且两次都在遮罩才关闭；节点 portal 到 `document.body`（拿不到 `react-dom` 时退回原位）。
- **P2-08**：`KBMarkdown` 在 `render()`/`renderInline()` 首次调用时挂一个 document 捕获 click 守卫：命中 `.kb-cite` 只 `preventDefault()`（不阻断视图自己的打开逻辑），不改变其他链接行为。
- **P2-14**：`counts` 拆 `sources`/`notes`（`kind==='note'` 计入笔记），统计行显示「43 份资料 · 157 条笔记」，筛选行单独显示「当前筛选 N 条」。
- **P2-11**（lead）：spawn 参数只剩 `--runtime-dir`、`--port`，token 经 runtime.json 下发；`--token` 仅为兼容旧调用的入参保留，不再由 Host 传。

## 10. 验收

```
$ node tests/host.mjs
✔ 全部 35 项通过
$ node tests/client.mjs
✔ 客户端装配 14 通过 / 0 失败
$ node tests/reader.mjs
13 项通过，0 项失败
$ node scripts/build-client.mjs
✓ client/index.js 已生成（440.2 KB，7 个 JS 片段 / 5 个 CSS，sha256 277bd420692a…）
$ node scripts/build-client.mjs --check
✓ client/index.js 与源码一致（… 440.2 KB，sha256 277bd420692a…）   # exit 0
```

测试增量：host 32 → 35（P1-H6 mtime、P1-H4 穿越、P1-M1 执行断言），client 6 → 14（真实渲染、样式热替换、i18n 对齐/en 渲染、MCP 状态、Modal a11y、分页/计数、隐藏暂停），reader 6 → 13（404/断网/206、Esc 优先、offset/unknown、invalidate 刷新）。

## 11. 接口形状变化（旧 → 新，调用方）

1. `KBReader`：新增 `invalidate(docId?)`；`loadInfo(docId)` → `loadInfo(docId, force)`。调用方 `client/src/40-shell.js`（`/admin/reload` 后）、`client/src/30-data.js`（删资料成功后）。
2. `KBUI`：新增 `t(key, fallback)`、`tmpl(text, vars)`、`activeModals()`。调用方 `30/40/45/46`。
3. `KBAgentUI._internals`：新增 `useSessionState`（仅供测试渲染探针）。
4. `/ping` 响应 `data`：新增 `mcp: {configured, ready, script, python, venv, venv_exists, error, transport, tools}`，保留 `python_error`。调用方 `client/src/40-shell.js` 的 `McpSection`。
5. 设置项：`agentAutoAttach` 从「有默认值无消费方」变为「三个对话入口总开关」；设置页新增对应行。
6. `installAgentLayer({ctx, callDaemon, settings, log})` → 增加可选 `activity`，返回 `{activity, dispose}`；模块级 `kbActivity` 导出移除。调用方 `index.js`（`service.setAgentActivity(layer.activity)`）。
7. 宿主工具 schema：`kb_search` 增 `mode/line/debug/all_collections`（`k` 夹 1..12）；`kb_get` 的 `page` 变可选；`kb_note_save` 增 `sources/dedupe_key`。调用方为 agent 提示与 MCP 对照实现，接口形状与 MCP 侧一致。
8. daemon 启动：旧「argv `--token <key>`」→ 新「runtime.json 里的 token」（argv 不含密钥）。调用方 `index.js` 的 spawn / `setKey`；`server/butlerd.py` 侧 `--token` 仅作兼容。

## 12. 跨批次事项

- **批次 A**：本批 Host 侧把 token 改为经 runtime.json 下发（argv 无 token），与 A 约定的 `KB_TOKEN` 环境变量路径不同；若 A 的 butlerd 只认 env，需要确认 runtime.json 这条路径仍被读取（daemon 自己写 runtime.json 时 token 在其中）。
- **批次 B**：`server/kb/service.py` 的 `list_docs/list_notes/list_lines` 仍忽略 `limit/offset`（返回全量 + `total`）。客户端已按契约发送并做窗口兜底；若 B 加真分页，请返回 `total` 且保持列表字段名，客户端无需再改。
- **批次 D**：`/ping.mcp` 的 `tools` 目前是 Host 侧维护的工具名清单（`service.py` 不汇报 MCP 存活），设置页据此显示「已配置/缺依赖」，不代表 MCP 进程已连上；打包/安装文档里若描述 MCP 状态，请与这一语义对齐。`client/index.js` 需随源码重建（440.2 KB），`pack:check` 已能发现过期。
- **环境限制**：本机沙箱拒绝 `/bin/ps`（`Operation not permitted`），任何用 `ps` 读 daemon cmdline/env 的断言在这台机器上无法运行；P2-11 的验证改为「源码不含 `--token` + 测试断言 spawn 参数」，跨机器回归需要非沙箱环境。
- **遗留（非本批范围）**：`splitTableRow` 的 `findCodeClose` 仍未加扫描预算（表格行长度有限，风险低）；P2-05 的「三个对话面闪烁」只有代码层与 hooks 级轮询测试，没有真实 DSH 会话的视觉回归。
