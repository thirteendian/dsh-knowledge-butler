# 学习功能验收记录（task-5）

本文记录本地知识管家「学习 / partimento」功能的独立验证据。
验收人只写测试与验收入口，**没有改实现**；所有结论都来自真实运行，
不是脚本冒充的 UI 操作。

## 范围与边界

- 验收对象：旧 session `a622a9a0-3ba7-456d-9c27-9d9975078a74` 中断后的
  task-1（学习 API）、task-2（Host 绑定）、task-3（六类草稿收件箱）、
  task-4（学习 UI）的合并成果。
- 八场景 E2E 在**隔离的临时 store + 临时 runtime** 里跑真实 Service/HTTP 守护进程，
  不写真实业务库、不碰真实 profile。
- 不测 OCR；不 commit / push；不修改 task-1~4 的实现。
- 本轮用户明确选择跳过；真实 DSH 视觉/点击/登录态未执行，不计为已验证。

## 交付物

| 文件 | 作用 |
| --- | --- |
| `tests/test_learning_e2e.py` | 八场景端到端验收（真实 HTTP + 真 MCP 子进程） |
| `tests/test_final_acceptance.py` | 全部非 OCR 测试 + `build:check` + `paths:check` 执行器 |
| `scripts/accept-learning.sh` | 一键验收入口，日志同时落 `/tmp` |
| `docs/ACCEPTANCE.md` | 本文 |

## 八场景逐项证据

运行方式：`server/.venv/bin/python tests/test_learning_e2e.py`，结果
`Ran 8 tests in 5.5s / OK`。每个场景都自建临时 store，结束时清理。

1. **巴洛克即兴 + 三域结构**
   创建顶层领域与 partimento / counterpoint / cadence 三个子域，共享
   pattern 同时属于三域；`/learning/domains`、`/learning/graph` 返回的
   `domains` 集合与 `edges[].type=trains_with` 均符合预期。
2. **工作区 A 绑定学习线**
   `PUT /learning/lines/{id}` 写入 current concept/domain、`current_position`，
   `POST /learning/lines/{id}/bind` 写入 session/workspace；随后
   `/learning/resume?session_id=…` 与 `?workspace_id=…` 都恢复到同一
   `line_id`、同一 current，shared scope 的 direct 分数可回读。
3. **共享 pattern 检索 + 引用 + PDF**
   上传真实 3 页 PDF（PyMuPDF 生成），笔记与概念 metadata 指向同一
   `doc_id/book_page/pdf_page`；`GET /collections/baroque/search` 命中带
   `citation`（`[[slug#pN]]` 形式）、`pdf_page`，合并检索的
   `sections.sources / sections.notes` 都在；`/docs/{id}/pdfinfo` 书页↔PDF
   页一致，`/docs/{id}/pdf` 真返回 `%PDF-`。
4. **一次训练更新三域 + 幂等 + 失败回滚**
   共享 pattern 以 `policy_ids=[三个目标域 policy]` 训练，效果 = 1 direct +
   3 transfer（每域 delta 0.32），三域 progress 与 `domains/{id}/progress`
   的 derived_score 都更新；同 `event_id` 同内容重放 `idempotent=true`，
   `/learning/events` 仍只有 1 个事件、效果不叠加；改内容 → 409 conflict；
   未知/停用 policy → 明确错误，且事件、效果、三域进度全部保持原值
   （测试在失败前后逐域对比 effective_score）。
5. **草稿不进正式库，确认后只落库一次**
   经真实 MCP 子进程调 `kb_note_create` 两次（同 session）：返回
   `status=draft`、`persisted=false`、`requires_ui_confirmation=true`，
   同一 `draft_id/draft_hash`；隔离 runtime 的 `note-drafts/` 只有一个
   草稿文件、没有 receipt。此时 `GET /notes` 总数为 0、`/notes/search`
   为空、合并检索 notes section 为空。随后用 `POST /notes` + 同
   `dedupe_key` 模拟确认落库：第一次 `duplicate_of=false`，第二次
   `duplicate_of=true` 且 `note_id` 相同，列表总数 1、关键词检索命中且
   命中 `doc_id == note_id`。（Host 侧点击确认的 `draft_hash_mismatch /
   commit-once / 失败释放 committing` 由 `tests/note_drafts.mjs`、
   `tests/draft_inbox.mjs`、`tests/host.mjs` 覆盖，本次一并跑绿。）
6. **工作区 B 新会话恢复**
   ws-b 绑定 line-b 之前 resume 为 `empty`；绑定后 B 新会话拿到
   `line.current_position.next_actions`、current concept/domain、shared
   direct 0.4，`graph.domain_progress` 覆盖三域；ws-a 仍是 line-a；
   两条活跃线不带 selector 时返回 `ambiguous` + 2 个 candidates。
7. **图谱证据 + PDF 显式跳页**
   图节点 metadata 的 `doc_id/book_page/pdf_page` 与 pdfinfo 对得上；
   `page.png?n=book_page` 响应头 `x-kb-page / x-kb-pdf-page` 正确，连续三页
   PNG 哈希互不相同；`/docs/{id}/pdf` 带 `Range: bytes=0-99` 返回 206 与
   `Content-Range`；`n=99` / `pdfinfo?page=99` 按契约明确拒绝/给 `None`，
   不猜页码。
8. **rerank 关闭零请求、越界拒绝、失效笔记不召回**
   先装 fake provider 证明会 rerank（`debug.reranked>0` 且确有调用）；
   `PATCH /collections/baroque {"rerank":{"enabled":false}}` 后同查询不再
   调用 provider，`debug.reranked=0` 且无 `rerank` 字段；不存在的
   `doc_id` → 404 `not_found`；笔记 status 改为 `refuted` 后默认检索/列表
   不出现，`include_inactive=1` 才可见。

## 全量回归

命令：`server/.venv/bin/python tests/test_final_acceptance.py`
（等价一键入口：`scripts/accept-learning.sh`；日志
`/tmp/kb-accept-learning-final.log`，JSON `/tmp/kb-accept-learning-last.json`）。

| # | 命令 | 退出码 | 断言计数 | 耗时 |
| --- | --- | --- | --- | --- |
| 1 | `tests/test_learning_e2e.py` | 0 | 8 | 5.65s |
| 2 | `tests/e2e.py` | 0 | 86 | 6.58s |
| 3 | `tests/global_notes.py` | 0 | 2 | 0.12s |
| 4 | `tests/notes_eval.py` | 0 | 11 | 0.21s |
| 5 | `server/mcp_server.py --selftest` | 0 | 8/8 | 0.95s |
| 6 | `tests/mcp_selftest.py` | 0 | 29 | 11.95s |
| 7 | `tests/legacy_qa.py` | 0 | 5 | 0.05s |
| 8 | `tests/pdf_catalogue.py` | 0 | 181 | 0.73s |
| 9 | `tests/jobs_quota.py` | 0 | 107 | 1.30s |
| 10 | `tests/eval_search.py --no-key` | 0 | PASS | 1.14s |
| 11 | `tests/test_learning.py` | 0 | 13 | 0.50s |
| 12 | `tests/test_learning_model.py` | 0 | 13 | 0.35s |
| 13 | `tests/test_learning_api.py` | 0 | 9 | 5.94s |
| 14 | `tests/test_retrieval_contract.py` | 0 | 17 | 0.40s |
| 15 | `tests/cross_collection.py` | 0 | 13 | 0.74s |
| 16 | `tests/host.mjs` | 0 | 53 | 5.03s |
| 17 | `tests/client.mjs` | 0 | 30 | 1.47s |
| 18 | `tests/reader.mjs` | 0 | 15 | 0.05s |
| 19 | `tests/note_drafts.mjs` | 0 | 13 | 0.06s |
| 20 | `tests/draft_inbox.mjs` | 0 | 5 | 0.11s |
| 21 | `tests/learning_ui.mjs` | 0 | 8 | 0.05s |
| 22 | `tests/test_learning_ui.js` | 0 | 10 | 0.05s |
| 23 | `tests/learning_host.mjs` | 0 | 23/23 | 0.46s |
| 24 | `tests/jumps.mjs` | 0 | 16 | 0.13s |
| 25 | `npm run build:check` | 0 | — | 0.46s |
| 26 | `npm run paths:check` | 0 | — | 0.31s |

汇总：`26 run, 26 passed, 0 failed`。仓库 `main`，dirty 50 项（47 项为
task-1~4 既有保留成果 + 本任务 3 个新文件；第 4 个即本文，写入后 dirty 变 51）。

## 明确未执行（not_run）

| 项 | 原因 |
| --- | --- |
| `tests/ocr_core.py`、`ocr_worker.py`、`ocr_batches.py`、`ocr_host.mjs` | OCR 不在 task-5 范围 |
| `scripts/check-pdf-jump.mjs` | 需要真实业务书库，brief 禁止 |
| 真实 DSH 浏览器视觉/点击/登录态 | 本轮用户明确选择跳过；未执行，不计为已验证 |

## 验收过程中记录的实现行为（非失败）

- 笔记检索命中的 id 字段是 `doc_id`（等于 `note_id`），不是 `note_id`；
  列表接口 `GET /notes` 才有 `note_id`。
- 首次训练时 `before_score` 为 `null`（没有旧进度行），不是 0。
- 事件的 effects 含 1 个 direct、N 个 transfer 和每域 derived 记录
  （三域 + 根域共 4 条），所以一次三域训练 detail 是 8 条 effect。
- `page.png?n=0` 会被入口的 `or 1` 兜底成第 1 页（不是 400）；
  越界页码仍明确 404，因此验收把越界用例放在真实 PDF 文档上。

以上均为测试侧对齐契约，不涉及修改实现；没有发现需要返工的实现 bug。
