# PLAN · P21 OCR 三步闭环（抽样复核 / 批量识别 / 红页复核）

> 状态：设计稿，等待用户点头后实施。
> 上位文档：`docs/PLAN-P12-P18.md`（P15 OCR 已交付的是**确定性**流水线）、`OCR_TO_MD_SOP.md`（用户的三步 plan：① 抽样页 → LLM 理解 → 改规则；② 大批量 OCR；③ 红页人工/LLM 复核）。
> **注意（2026-11-28）**：本文的 Host 层「两次裸 `llm.stream`」设计已被 `docs/PLAN-P22-OCR-WORKER.md` 取代（改为插件创建 agent 会话，拿到与普通会话相同的工具）；本文的 daemon 侧 review 契约、状态机与降级原则仍然有效。实施时以 P22 为准。

---

## 1. 一页摘要

OCR 是**插件的领域能力**，不属于任何一次对话。所以：

| 谁 | 负责什么 | 用什么 |
|---|---|---|
| `butlerd`（常驻 Python） | 作业真相：状态机、页缓存、断点续跑、flags、组稿、QA | 纯本地工具链（PyMuPDF / Vision / Tesseract） |
| Host（Node，插件） | 需要**判断**的地方：书型、页码分段、红页处置 | `ctx.llm.stream`（**无会话、无 agent**，支持图片） |
| 可选「工作台会话」 | 只在需要**跑代码/看日志/多轮调试**时开 | `ctx.agents.create`（固定 id `kb-ocr-worker`，自成一棵树的根） |

一句话：**job 活在 daemon，判断走裸模型调用，会话只借给「要动手」的场景。** 用户切页面、关面板、甚至关 DSH 都不影响 job（停在 `awaiting_review`，下次继续）。

---

## 2. 现状与缺口

已交付（P15/P20）：`server/ocr/{run,engines,profile,page_cache,qa}.py`；`service.start_ocr` 的 `prepare → sample → batch → assemble → qa → apply_extracted`；贪心分段拟合的 `_build_page_map`；页缓存按 PDF sha256 复用（4 分钟 → 1 秒）。

三个缺口（用户 m05928 指出）：

1. **第 1 步从未实现**：`run.sample()` 抽 20 页的结果只进 job result，没有任何人看。`server/ocr/run.py:19` 的注释原文就是「不做 agent 迭代…都留给 Host」，而 Host 从来没做过。
2. **第 3 步从未实现**：红页只有 per-page `failed` 计数与 QA 汇总，没有 `flags.jsonl`、没有面板列表、没有单页处置。
3. **规则不可自调**：页码映射、页眉页脚频次、锚点正则都写死在 `run.py`；遇到新书型只能我改代码。

---

## 3. 设计原则（这几条决定实现形态，别中途改）

1. **会话不是容器**。`parent: Agent` 只决定「挂在哪棵树、谁看得见、谁杀得掉」，OCR 不需要这层隶属关系。
2. **模型不碰文件系统**。模型只输出 JSON（页码映射 / 红页判定 / 参数建议），落盘与执行一律由 daemon 完成。这样既不用给模型 shell，也避免审批风暴。
3. **daemon 是唯一真相**。任何 LLM 步骤的输入输出都要落盘（`review-N.json` / `agent.jsonl`），断电可续、可复盘、可计费。
4. **每一步都能降级**。没有 `llm` 服务 / 模型不支持图片 / 调用失败 → 退回「确定性 pipeline + 红页清单」，功能不消失，只少自动化。
5. **全局、无会话归属**。评审调用不传 `sessionId`；不创建任何「幽灵会话」；不修改用户任何对话。

---

## 4. 数据流

```
用户点「OCR」
   │
   ├─ daemon: start_ocr → job(stage=prepare)
   │            prepare()  书型/引擎/参数
   │            sample(12 页)  ← 每页: 页图 + 抽字 + 置信度 + 页码候选
   │            job.state = awaiting_review(stage=sample), 落盘 review-1.json
   │
   ├─ Host 发现 awaiting_review（轮询 /jobs 或由 daemon 触发）
   │      GET /jobs/{id}/review            → 评审包（含 12 张页图相对路径）
   │      attachments.saveImages(png)      → ImageAttachmentRef[]
   │      llm.prepareCall → 校验 inputModalities 含 image
   │      llm.stream({system, messages:[文本 + 图]})  → JSON
   │      校验 JSON（schema 不符可回灌一次）
   │      POST /jobs/{id}/review {decision:'apply', segments, plan_patch, flags}
   │      POST /jobs/{id}/continue
   │
   ├─ daemon: apply → 写 plan["page_map_override"]、flags.jsonl、params
   │            batch()  逐页识别（纯本地，回调 on_progress）
   │            assemble()（用 override 映射）→ qa()
   │            job.state = awaiting_review(stage=flags)（若有红页）
   │
   ├─ Host: 红页批次复核（每批 ≤8 页）→ POST review → 最终 assemble
   └─ daemon: apply_extracted → format=md / 向量 / catalogue
```

---

## 5. 接口契约

### 5.1 daemon（`server/kb/{service,httpd}.py` + `server/ocr/*`）

**job 状态扩展**（`server/kb/jobs.py` 已有 `queued|running|done|failed|cancelled|interrupted`）：

| 字段 | 说明 |
|---|---|
| `state: "awaiting_review"` | 新状态。`resumable: true`、`meta.stage: "sample" \| "flags"` |
| `meta.review_id` | `review-1` / `review-2`，与落盘文件对应 |
| `meta.agent` | `{model, calls, tokens, ms}` 累计（由 Host 回写） |

**`GET /jobs/{job_id}/review`** → 评审包（仅 `awaiting_review` 可读，否则 409）：

```json
{
  "job_id": "job_01…", "stage": "sample", "review_id": "review-1",
  "store": "st_01…", "collection": "baroque",
  "doc": { "doc_id": "d_01…", "slug": "…", "title": "…", "pages": 164, "spread": true },
  "plan_digest": "sha256:…",
  "rules": { "engine": "vision", "header_footer_max_lines": 4, "caption_pattern": "…", "folio_bands": [[0.02,0.13],[0.84,0.94]] },
  "pages": [
    { "pdf_page": 50, "image": "pages/0050.png", "chars": 812, "confidence": 0.91,
      "text_head": "…", "folio_candidates": [[92,"top",1.0],[93,"top",1.0]],
      "engine": "vision", "ms": 640 }
  ],
  "flags": [ { "pdf_page": 137, "reason": "folio_conflict", "detail": {…} } ],
  "window": { "total": 164, "sampled": 12, "index": 1 }
}
```

页图路径相对 `run_dir`；Host 通过新路由取二进制：

**`GET /jobs/{job_id}/page.png?n={pdf_page}&dpi=150`** → PNG（复用 `Run.cache.image_path` / `_render_page`；不存在则现渲）。

**`POST /jobs/{job_id}/review`**：

```json
{
  "review_id": "review-1",
  "decision": "apply",                  // apply | reject（reject = 保持确定性结果）
  "segments": [ {"step":2,"intercept":-8,"first":5,"last":53,"confidence":0.95} ],
  "book_to_pdf": { "92": 50, "93": 51 },   // 可选：逐页覆盖（优先于 segments）
  "plan_patch": { "header_footer_max_lines": 3, "caption_pattern": "…" },
  "flags": [ {"pdf_page":137,"reason":"low_confidence","action":"repair","note":"…"} ],
  "agent": { "provider": "deepseek", "model": "deepseek-v4.1-flash", "calls":1, "tokens": 8123, "ms": 9120 }
}
```

→ 写 `run_dir/review-1.json`、更新 `plan.json`（`page_map_override` / `book_to_pdf` / `params_patch`）、`flags.jsonl`（追加）、job `meta.agent`；返回 `{ok, applied: true, stage_next: "batch"}`。**校验**：`segments` 单调不重叠、`book_to_pdf` 键值均为正整数且页数在范围内，否则 400 `bad_request`（不写入）。

**`POST /jobs/{job_id}/continue`** → 从当前阶段继续（`batch` 或最终 `assemble`）；幂等（已在跑返回 `already_running`）。

**`GET /jobs/{job_id}/flags`** → `{flags: [...], counts: {by_reason}}`（面板用）。

**改 `server/ocr/run.py`**：

- `assemble()` 里 `recs, meta = self._build_page_map(recs, p)` 之后，若 `p.get("page_map_override")` 或 `p.get("book_to_pdf")` 存在，**以 override 为准**（`segments` 覆盖 `_build_page_map` 的结果，`book_to_pdf` 再逐页覆盖），并把 `meta["source"] = "agent"` 记进产物 frontmatter 的 `page_offset` 注释里（可追溯）。
- `sample()` 增加 `return_pages` 里的 `folio_candidates` 字段（`_folio_candidates` 已有，只是没外露）。

### 5.2 Host（新文件 `src/host/ocr-agent.js`）

```js
export function installOcrAgent({ ctx, callDaemon, settings, log }) → disposer
```

- **触发**：`createService` 的 10s 健康循环之外，新增 `ocrWatch()`（同一 interval，`settings.ocrAgent === true` 时生效）：`GET /jobs?state=awaiting_review&kind=ocr` → 对每个 job 串行处理（同一 doc 同时只跑一个 review）。
- **评审**：`runReview(job)`：
  1. `GET /jobs/{id}/review`；`GET /jobs/{id}/page.png?n=…` 取 6–12 张（超过 `ocrBatchPages` 的张数分批）。
  2. `ctx.attachments.saveImages([{mediaType:'image/png', data, name:'p50.png'}])`。
  3. `ctx.llm.prepareCall({provider, model})` → 若 `!inputModalities?.includes('image')` → 降级 `decision:'reject'` + 记 `unsupported-image`。
  4. `ctx.llm.stream({provider, model, system: SYSTEM_PROMPT, messages:[…], maxTokens: 1500, temperature: 0})`，收集 `text-delta` 拼 JSON、`usage` 记 tokens、`finish.reason.kind !== 'stop'` 视为失败。
  5. `extractJson()`（取第一个平衡的 `{…}`，容忍 ```json 围栏）→ `validateReview()`（与 daemon 同一套规则，本地先挡一次）。
  6. 校验失败 → 把错误回灌一次（`ocrMaxRounds`，默认 2）；仍失败 → `decision:'reject'`。
  7. `POST /jobs/{id}/review` → `POST /jobs/{id}/continue`。
- **降级矩阵**：

| 情况 | 行为 |
|---|---|
| 没有 `llm` 服务 / 无 key | 不进入 review，job 直接走确定性路径（现有行为） |
| 模型不支持 image | `reject` + 面板提示「当前模型不支持看图，页码映射用自动拟合」 |
| 调用超时（90s）/ 429 | 重试 1 次；再失败 → `reject` + 保持 job `awaiting_review` 以便人工点「按此继续」 |
| JSON 不合法 | 回灌 1 次；再失败 → `reject` |
| `awaiting_review` 超过 30 分钟无人处理 | 面板显示黄条「OCR 在等一次复核」，提供「直接用自动结果继续」按钮 |

- **不做**：不创建会话、不注册工具、不写 `sessionId`、不改用户对话。可选「工作台会话」只在 `settings.ocrWorkerSession === true` 且需要跑代码时 `ctx.agents.create({sessionId:'kb-ocr-worker', …})`（**默认关**，本轮不实现，只留开关位）。

### 5.3 设置（`src/host/settings.js` + `POST /settings`）

现有 7 个布尔键保持不动，新增：

| 键 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `ocrAgent` | bool | `false` | 是否让模型参与抽样复核/红页复核（关掉=纯确定性） |
| `ocrModel` | `{provider, model}` | `null`（= 用 DSH 默认模型） | 复核用模型，必须支持 image |
| `ocrBatchPages` | int 1..16 | `12` | 单次送图的页数上限 |
| `ocrMaxRounds` | int 1..3 | `2` | JSON 校验失败回灌次数 |
| `ocrWorkerSession` | bool | `false` | 预留：是否允许开工作台会话（本轮不实现） |

`settings.js` 的白名单投影要从「只认布尔」扩成「按 schema 校验类型」，旧文件缺键照用默认值。

### 5.4 面板（`client/src/30-data.js` + `40-shell.js`）

- 资料行徽标状态机：`OCR 排队中 → 抽样复核（12 页）→ 识别 120/514 → 红页复核 5/14 → 完成`。
- 「OCR」确认框加一句：「会用 `<model>` 看图核一次页码（约 10–20 秒）」，并在设置里可关。
- 设置页「模型」卡片下新增「OCR 复核」小节：开关 + 模型下拉（只列 `inputModalities` 含 image 的）+ 每批页数 + 重试次数。
- 红页列表（新组件 `OcrReview`，放资料详情抽屉里）：每行 `pdf_page / 原因 / 抽字预览 / [看页图] [标记已处理]`；「看页图」用现有 `KBReader.open` 的逐页模式。
- 不新增浮层、不新增颜色，沿用 `--kb-*`。

---

## 6. 任务板（并行，写作用域互不重叠）

| 任务 | owner | 写作用域 | 交付与验收 |
|---|---|---|---|
| `T21-daemon` | daemon 侧 | `server/kb/jobs.py`、`server/kb/service.py`、`server/kb/httpd.py`、`server/ocr/run.py`、`tests/e2e.py` | 状态机 + 3 条新路由 + `page_map_override`；e2e 新增 6 项（review 包形状、apply 写入、非法 segments 400、reject 保持确定性、重跑幂等、page.png 200） |
| `T21-host` | host 侧 | `src/host/ocr-agent.js`（新）、`src/host/settings.js`、`index.js`、`tests/host.mjs` | `installOcrAgent` + 5 个设置键 + 降级矩阵；host 测试新增 5 项（无 llm 时跳过、image 不支持时 reject、JSON 二次回灌、超时重试、apply 后 continue） |
| `T21-client` | client 侧 | `client/src/30-data.js`、`client/src/40-shell.js`、`client/src/46-agent.*`（仅红页列表）、`scripts/dev/preview.mjs` | 徽标状态机 + 设置小节 + 红页列表；预览台 4 个 mock（awaiting_review / review / flags / continue） |
| `T21-verify` | lead | `tests/ocr_review_eval.py`（新）、`docs/API.md`、`BUILDLOG.md`、`README.md` | 用真实 1 本书跑通闭环，记数字：分段与人工核对一致率、红页处理率、单本耗时、token 用量 |

依赖：`T21-daemon` 先交付契约（路由形状），`T21-host` 与 `T21-client` 可并行；`T21-verify` 最后统一跑。

---

## 7. 验收（可量化的才算过）

1. **功能**：一本 164 页、跨页扫描、三段偏移的书（`…Essay-on`）走完整闭环：抽样复核 → 自动分段 → 批量 → 红页复核 → 资料变 `md`；抽 10 页人工核对 PDF 页，**一致率 ≥ 9/10**。
2. **可恢复**：识别中途 `POST /shutdown` 杀掉 daemon，重启后 job 标 `interrupted`，`POST /jobs/{id}/continue` 从断点继续（页缓存命中，不重认）。
3. **降级**：把 `ocrAgent` 关掉 → 行为与现在完全一致（纯确定性），测试全绿。
4. **不越权**：review 调用不带 `sessionId`，不产生任何新会话（`GET /sessions` 前后数量一致）。
5. **记账**：`agent.jsonl` 有每次调用的 `{ts, stage, model, images, tokens, ms, decision}`；BUILDLOG 引用它。
6. **测试**：e2e ≥ 76、host ≥ 33、client 6/6、`eval_search` 仍 PASS。

---

## 8. 成本与上限

- 抽样：12 张页图（压到长边 1600px，≈ 1.5k token/张）+ 提示词 ≈ 20k input tokens / 本。
- 红页：按 5% 计，164 页 ≈ 8 页，一批 8 张 ≈ 12k tokens。
- 单本总成本 ≈ 30–40k tokens（vision 输入）；全书 41 本一次性跑 ≈ 1.4M tokens —— **默认只对新书生效**，历史 41 本不重跑（用户点名才跑）。
- 硬上限：单 job 最多 3 次 review 调用、总 token ≤ 120k，超限直接 `reject` 并提示人工。

---

## 9. 明确不做

- 不重跑历史 41 本的 OCR（P17 已把它们关联到外部 PDF）。
- 不让模型直接写文件 / 执行 shell（要执行就走可选工作台会话，且默认关）。
- 不引入 zod（校验用手写 schema，保持插件零依赖）。
- 不做「agent 自己改 pipeline 代码并跑测试」的自动闭环（那是 P22 的事；本轮只把 `plan_patch` 通道留好）。
- 不动检索（P18 已收口）。

---

## 10. 时间表

| 阶段 | 内容 | 估时 |
|---|---|---|
| P21-1 | daemon 状态机 + 3 条路由 + override | 1 天 |
| P21-2 | Host `ocr-agent.js` + 降级矩阵 | 0.75 天 |
| P21-3 | 面板徽标 / 设置 / 红页列表 | 0.5 天 |
| P21-4 | 真实书验收 + 文档 | 0.5 天 |
| 合计 | | **2.75 天** |
