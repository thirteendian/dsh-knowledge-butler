# P1/P2 批次 B：MCP 桥修复报告

日期：2026-11-28
作用域：`server/mcp_server.py`、`server/kb/lines.py`、`tests/mcp_selftest.py`、本报告。
未修改 Host、Client、`docs/API.md`、`package.json`；未使用真实知识库，未动真实 daemon。

## 1. 基线与结果

| 项目 | 基线 | 修复后 |
|---|---|---|
| `server/mcp_server.py --selftest`（真实 butlerd） | 5/5 PASS | **8/8 PASS**（EXIT 0） |
| `server/mcp_server.py --selftest`（`KB_SELFTEST_DAEMON=stub`） | 5/5 PASS | **8/8 PASS**（EXIT 0） |
| `tests/mcp_selftest.py` | 4 tests OK | **18 tests OK**（EXIT 0） |
| 工具数量/schema | 15 个 | 15 个，未删必填字段 |

自检真实 daemon 模式会在临时 runtime 里拉起临时 butlerd、上传两页探针 markdown，结束后清理；不触碰默认 `~/.dsh/knowledge-butler` 数据。

## 2. P1-M2：`kb_progress_update` 增量语义与脏数据校验

实现位置：`server/mcp_server.py:1651-1932`（规整/合并辅助）、`:1933`（工具实现）；`server/kb/lines.py:201`（`_clean_items`）、`:231`（`apply_patch`）。

### 2.1 语义

- `mastered_add` / `open_add`：按 `topic` / `question`（或 `note_id`）去重合并；重复 add 只更新字段，不产生重复项；字符串元素规整为 `{topic: ...}` / `{question: ...}`。
- `mastered_remove` / `open_remove`：只接受非空字符串数组，按 `topic`/`question` 或 `note_id` 精确匹配删除；不再用 `str(item.get(...))` 拼字面 `"None"`。
- `next_actions`：保持整体替换；元素允许 `{action,due}` 或字符串，字符串规整为 `{action: ...}`。
- `review_queue` / `milestones` / `current`：同样先校验再发送；`current.page` 必须为 ≥1 的整数。
- 先完成全部校验与规整，再 `GET /lines/{id}`、再 `PATCH`；任何一处不合法都不会落盘。
- 保留 `rev` CAS：rev 不匹配仍返回 `conflict`。

### 2.2 错误

所有脏数据统一 `isError: true`，`error.code = "bad_request"`，带 `field`/`index`/`type` 等 `detail`。覆盖：

- `mastered_add` / `open_add` 传非数组（字符串、对象）；
- 元素非对象/字符串、空字符串、未知字段、空 `topic`、既无 `topic`/`question` 也无 `note_id`；
- `mastered_remove` / `open_remove` 元素非字符串；
- `next_actions` 缺 `action`、未知字段、非对象/字符串；
- `current` 非对象、未知字段、`page` 非整数/小于 1；
- patch 未知顶层字段（如 `master_add` 拼写错误）。

### 2.3 lines.py 侧

`_clean_items` 对 `mastered/open_questions/next_actions/review_queue/milestones/sessions` 的所有写入路径（`{set: [...]}` 与追加数组）校验元素只能是对象或非空字符串；非 `sessions` 字段去重；`sessions` 保持不去重。这样即使 daemon 被绕过 MCP 直接调用，也不会把数字/空串写进数组。

### 2.4 测试

`ProgressUpdateTests`：增量去重、重复 add 更新字段、按 topic/note_id 删除、`next_actions` 替换与字符串规整、12 种非法 patch 均返回 `bad_request` 且 rev 与数组未变、rev 冲突返回 `conflict`。

## 3. P1-M3：`--selftest` 真断言

实现位置：`server/mcp_server.py:3185`（探针上传）、`:3228`（请求构造）、`:3311`（8 项检查）。

- 8 项检查：initialize 协议回退、tools/list、kb_list、kb_search 探针命中、kb_get 整段、kb_get 单页、kb_get 缺页、kb_stats。
- `kb_search` 不再把 `no_match` 判 PASS：必须真的命中上传的探针文档（且 `doc_id` 匹配）；空结果/降级/`isError` 均 FAIL。
- 上传探针：两页 markdown（`〔p.1〕`/`〔p.2〕`），通过 raw HTTP `POST /collections/{id}/upload` + `x-kb-filename` 写入临时 store；stub 模式由 `_StubDaemon` 提供同样的 upload/docs/search。
- 子进程仍走 stdio，期望恰好 8 条响应；少一条或多一条都 FAIL。
- 失败路径可复现：`BuiltinSelftestTest.test_builtin_selftest_fails_when_probe_missing` 用 `importlib` 加载 `mcp_server`，把 `_selftest_requests` 里的探针词替换成不存在的词，断言 `run_selftest()` 返回 1、输出含 `[FAIL]` 与 `7/8 PASS`。没有留下坏代码。
- `tests/mcp_selftest.py` 的 `FakeDaemon` 现在按 `page` 返回不同正文（1/2 各一页，99 为空且 `page_available=false`），不再整段返回。

## 4. P1-M4：MCP 协议协商与校验

实现位置：`server/mcp_server.py:54`（版本白名单）、`:2651`（`handle_message`）。

- `protocolVersion`：只回显白名单 `2025-06-18`、`2025-03-26`、`2024-11-05`；请求不在列表时回退 `2024-11-05`，并在 `serverInfo.protocolFallback=true`、`serverInfo.requestedProtocolVersion`、`capabilities.experimental.protocolFallback` 中标注。`initialize` 之外不重复协商。
- `jsonrpc` 必须严格等于 `"2.0"`；带 id 的错误请求返回 `-32600`，通知则不回复。
- `id` 只允许字符串、数字或 `null`；对象/数组/布尔等返回 `-32600`、响应 id 为 `null`。
- batch 数组明确返回 `-32600`（消息说明「不支持 batch 数组」），不假装处理。
- 未知方法：带 id 返回 `-32601`；不带 id（notification）静默。
- `notifications/*`：带 id 不再被静默丢弃，返回 `-32601`；不带 id 静默。

测试：`ProtocolEdgeTests` 覆盖不支持版本回退+标记、支持版本原样回显、错 jsonrpc、id 为对象、batch、未知方法通知、整段 `kb_get` citation。

## 5. P2-12：MCP 侧契约核对（未改 `docs/API.md`）

| # | 项目 | MCP 现状 | `docs/API.md` | 处理 |
|---|---|---|---|---|
| 1 | 空检索 | 把 daemon 的 200 + `results: []` + `degraded:["no_match"]` 转成 `isError`、`code=no_match` | §2/§3.6：`no_match` 是 HTTP 200 的「不算失败」状态 | 保留 MCP 行为（现有测试与工具语义依赖）；文档需说明 MCP 层差异 |
| 2 | `kb_progress_update` 扩展字段 | `mastered_add/open_add/mastered_remove/open_remove` + `{set}` 写入 | §3.5 只描述底层 patch；未记录 MCP 扩展字段 | MCP 侧实现正确，文档待补（归 D） |
| 3 | `kb_note_list` 分页/标签 | `limit/offset/tag` 在 MCP 本地过滤分页 | §3.4 的 notes 只有 `store/line/type/q` | 文档标注本地实现即可 |
| 4 | `kb_note_sample` 过滤 | `n/seed/tag/exclude_tags/before` 本地抽样/过滤 | 无对应 daemon 参数 | 同上 |
| 5 | 学习线数组写入 | MCP 一律发 `{set: [...]}`，lines.py 现在校验元素并去重 | §3.5 说数组追加、`{set}` 替换 | 行为兼容；`{set}` 现在会去重（sessions 除外），需其他批次知悉 |
| 6 | 错误码兜底 | `_STATUS_CODE_MAP`：401→`daemon_unavailable`、403→`bad_request`、503→`internal` | §2：403 对应 `missing_credentials`、503 对应 `provider_error/db_busy` | 仅无信封时兜底，daemon 正常返回时以 `error.code` 为准；未改 |
| 7 | `kb_line_create` | 创建后若带 `current/milestones`，再 PATCH 补写 | §5 补充端点只列 `{store?,title,goal?,collection?,status?}` | 文档待补，MCP 行为合理（失败写入 warning） |
| 8 | `kb_get` 缺页 | `isError`、`page_not_found`、`detail.page_found=false`，不产生 citation | §3.3 page 语义一致 | 一致，无需改 |

只修了 MCP 侧确凿错误：`kb_progress_update` schema 的 `mastered_add/open_add/next_actions` 元素类型由 `object` 放宽为 `anyOf [object,string]`，与实现及任务要求一致（新增可选形态，未删必填字段）。

## 6. 跨批次同步事项

- **schema 变化**：`kb_progress_update.patch.mastered_add/open_add/next_actions.items` 现在是 `anyOf: [object, string]`；只放宽、未收紧，15 个工具名与必填字段未变。
- **lines.py 收紧**：直接 PATCH 学习线数组时，数字/布尔/空字符串元素会 `bad_request`；非 `sessions` 的 `{set}` 会去重。其他批次若绕过 MCP 写数组需注意。
- **文档待补（D 批）**：`docs/API.md` 需记录 MCP 层 `mastered_add/open_add/mastered_remove/open_remove`、本地分页/抽样、`no_match` 转 `isError` 的差异，以及 `kb_line_create` 的 `current/milestones` 补写。
- **测试**：`tests/mcp_selftest.py` 现在 18 个用例；内置自检 8 项，任何一项失败退出码为 1。

## 7. 验收命令

```bash
server/.venv/bin/python tests/mcp_selftest.py
# Ran 18 tests ... OK (EXIT 0)

> 2026-11-28 补：新增 `test_daemon_client_bypasses_system_proxy`。本机 macOS 系统代理 `127.0.0.1:8001` 会把 daemon 的 `/health` 劫持成 503；`DaemonClient` 改用 `_NO_PROXY` opener（空 `ProxyHandler`）访问本机 daemon。

server/.venv/bin/python server/mcp_server.py --selftest
# 8/8 PASS (EXIT 0)

KB_SELFTEST_DAEMON=stub server/.venv/bin/python server/mcp_server.py --selftest
# 8/8 PASS (EXIT 0)
```
