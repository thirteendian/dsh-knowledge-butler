# P1/P2 批次 D 报告：发布 / 安装 / 文档

- 日期：2026-11-28
- 执行：release（批次 D）
- 依据：`docs/AUDIT-2026-11-28.md` §4.4、§5；`docs/PLAN-P1P2-2026-11-28.md` §2.D、§3.D
- 任务：`task-4`（P1-R1、P1-R2、P1-R3、P1-R4、P2-12、P2-13、P2-15、P2-16、P2-17）

**结论**：9 项全部完成；`npm run pack:check`、打包解包冒烟、`node scripts/build-client.mjs --check`、`npm run paths:check`、`npm run e2e`（76 项）均通过。仍有三处跨批问题留给 A/C：`mcp_server.py --selftest` 的协议版本断言自相矛盾、per-collection `embedding.base_url` 未真正用于请求、client 尚未消费 `/ping` 的 `python_error`（详见 §11）。

## 1. P1-R1：打包件里的 setup / selftest

**问题**：`package.json` 的 `files` 没有 `tests`，而 `scripts/setup.sh:76` 会跑 `scripts/selftest.sh`，后者第 26 行执行 `tests/e2e.py`。用 `npm pack` 装出来的包一跑 setup 就必然失败。

**体积测量**：`du -sh tests` = **520K**（其中 `__pycache__` 252K、`tests/golden` 32K），源码与 golden 本身很小，可以进包。

**改动**

- `package.json`：`files` 增加 `tests/*.py`、`tests/*.mjs`、`tests/golden`（显式 glob，避免把 `__pycache__` / `.pyc` 带进包）。
- `scripts/setup.sh`：
  - 第 5 步改成 `node scripts/sync-paths.mjs || die`，随后 `node scripts/check-paths.mjs || warn`（路径检查失败只提示，不阻断环境准备）。
  - 第 6 步先判 `tests/e2e.py`：缺了就打「没有 tests/e2e.py（精简安装包），跳过端到端自检；主程序不受影响」，然后打印「环境就绪」并以 0 退出；有 tests 才跑 `selftest.sh`，行为不变。
- `scripts/selftest.sh`：daemon 段先判 `tests/e2e.py` 是否存在；显式 `--daemon` 缺文件时 `rc=1` 并说明「完整源码树才有端到端用例」；`all` 时只提示跳过、不把精简包判失败。
- `scripts/check-pack.mjs`：解包后新增
  - `scripts/setup.sh`、`scripts/selftest.sh`、`scripts/sync-paths.mjs`、`scripts/check-paths.mjs` 存在断言；
  - `tests/e2e.py`、`tests/golden/queries.jsonl` 存在断言（失败文案直接指向 `files` 应列 tests）；
  - `bash -n scripts/setup.sh`、`bash -n scripts/selftest.sh`；
  - 把包复制到 `tmp/no-tests` 并删掉 `tests/`，用一个假 python（`venv` 造解释器、`*fitz*` 返回失败、其余成功）跑 `setup.sh`，断言输出含「跳过端到端自检」。这条是 P1-R1 的回归断言，不联网装依赖。

**验证**

- `npm run pack:check` → `✓ 打包件可 import（92 个文件，约 601 KB）`（耗时含解包与假 python 冒烟；92 = 91 + 本报告）。
- `npm pack --dry-run`（`npm_config_cache` 指向临时目录，否则会撞本机 `~/.npm` 的 root-owned EPERM）→ 92 entries / 约 601 KB；`tests/` 16 个文件；`__pycache__` 0 个。
- 真实 tarball 解包后 `bash -n setup.sh`、`bash -n selftest.sh` 通过；`tests/e2e.py`、`tests/golden/queries.jsonl` 在包内；解包 2.2M。

## 2. P1-R2：换机 / 改名后的绝对路径

**问题**：`cordis.patch.yml:19-28` 有 4 个硬编码绝对路径（command、args、cwd、env.KB_RUNTIME_DIR）；`scripts/sync-paths.mjs` 只按字段重写，旧的 `link:` 和 profile 里的记录不会自动跟着变；`failOnStartupError:false` 又让 MCP 起不来时静默缺席。

**改动**

- `scripts/sync-paths.mjs` 重写：
  1. 从 patch 里已有的 `…/server/.venv/bin/python` 与 `…/server/mcp_server.py`（引号内或 `command:` / `cwd:` 裸路径）反推旧仓库根目录，用 `escape(oldRoot) + "(?=/|$)"` 整段替换成当前 ROOT —— 这样 `args`、`env` 以及以后新增的路径字段都会被覆盖，不依赖字段白名单；
  2. 再按字段兜底写 `command`、`cwd`、`args` 列表、`env.KB_RUNTIME_DIR`（防止文件被手工改坏后旧根反推不出来）；
  3. 写盘改为**原子写**：同目录 `${FILE}.tmp-${pid}` → `rename`，失败时 `unlink`；DSH 不会读到半个 YAML；
  4. 打印「搬了 N 处旧根目录」以及最终的 python / server / runtime 路径。
- 新增 `scripts/check-paths.mjs`（`npm run paths:check`）：
  - 字段一致性：`command` 必须是当前仓库的 venv python，`cwd` 必须是 ROOT，`args[0]` 必须是当前仓库的 `mcp_server.py`，`env.KB_RUNTIME_DIR` 必须是绝对路径且等于运行目录；
  - 扫描 patch 里所有绝对路径（正则 `(?<![\w@])(\/[^\s"'#]+)`，负向后顾排除 `@local/...` 作用域名；跳过注释行），从已知后缀反推旧根，报「残留旧仓库根目录/旧仓库路径」；
  - `server/.venv/bin/python` 不存在只 warn（换机后还没跑 setup 是正常的），`server/mcp_server.py` 不存在 fail；运行目录放在仓库内 warn（换库时容易连带删）；
  - 失败时逐条 `✗` 并 exit 1，提示重跑 `npm run paths`。
- `package.json`：新增 `"paths:check": "node scripts/check-paths.mjs"`。
- `cordis.patch.yml`：注释改成换机流程「`npm run paths` → `npm run paths:check` → 重启 → 设置页看 MCP 状态」，并写清 `failOnStartupError:false` 的语义（Python/venv 没准备好只让 `kb_*` 缺席，不能拖死 DSH 启动）与「首次 `npm run setup`，之后挪仓库只需 `npm run paths`」。
- `README.md`「换机 / 改仓库目录名」5 步：新位置重装包 → `bash scripts/setup.sh` → `npm run paths:check` → 重启 DSH → 设置页看 `/ping` 的 `python_error`/daemon 与「检查服务」。同时说明 profile 里的 `link:` 和「只搬仓库不重装」会表现为「插件在、`kb_*` 没了」。

**是否把 `failOnStartupError` 改成 true**：**保持 false**。Python 没装或 venv 未建时，MCP 子进程起不来；改成 true 会把这个可恢复状态升级成 DSH 启动错误，风险大于收益。正确做法是保持 false + 文档说明 + client 显示 `/ping` 的 `python_error`（client 属批次 C）。

**验证**

- `npm run paths` → 写入 4 处，patch 的 diff 只有注释改动（字段值本来就是当前仓库）。
- `npm run paths:check` → `✓ 路径检查通过：command / args / cwd / KB_RUNTIME_DIR 都指向当前仓库（扫描 4 处绝对路径）`。
- 临时目录改名测试：把 patch 里的旧根换成 `/old/home/KB`，`sync-paths` 正确迁移 1 处旧根，随后 `check-paths` 通过。
- 反向测试：保留旧根时 `check-paths` exit 1，逐条报 command / cwd / args / 旧路径残留。

## 3. P1-R3：catalogue / anchors 文档参数名

**问题**：`docs/API.md:252/256` 写 `name=` / `doc=`；`server/kb/httpd.py` 实际读 `file=`（第 533 行）与 `doc_id=`（第 543/619 行）。

**改动**（以实现为准，未改 server）

- `docs/API.md` §3.9：
  - catalogue：`GET /collections/{c}/catalogue?store=&file=00_INDEX.md`；`file` 只接受 `00_INDEX.md`（默认）、`sources.json`、`anchors.jsonl`、`page_map.csv`，可带 `catalogue/` 前缀；其它名字 `not_found`，越层 `path_escape`；按扩展名给 `text/markdown` / `application/json` / `application/x-ndjson` / `text/csv`。
  - anchors：collection 级 `GET /collections/{c}/anchors` 与顶层 `GET /anchors` 都用 `?store=&collection=&doc_id=&q=`；返回 `{anchors:[{doc_id,slug,kind,label,title,book_page,pdf_page}]}`，**无 `total`**；`doc_id` 精确过滤、`q` 关键词过滤，都省略返回该库全部。
- 旧参数名兼容：**没有改实现**。建议（仅建议，留给 lead 决定）在 httpd 里把 `name`/`doc` 作为 `file`/`doc_id` 的临时别名并记 deprecation；当前文档选择「只写实现认识的参数」，避免用户按旧文档调用拿到 `00_INDEX.md` 或全量 anchors。

**验证**

- 代码抽样：`grep -n 'query.get("file")\|query.get("doc_id")' server/kb/httpd.py` 对照；e2e 的 `GET /collections/{c}/catalogue` 用例通过（76 项里含 catalogue GET）。
- 文档全库检索：除 `docs/AUDIT-2026-11-28.md` 的历史记录外，无 `name=00_INDEX` / `?doc=` / `anchors?store` 残留。

## 4. P1-R4：`[[slug#p49]]` 的承诺边界与旧库迁移

**问题**：README 原来把「点一下打开 PDF 第 49 页」写成一个承诺，没有区分「引用定位（书页→PDF 页）」和「按书页取正文」。旧库（升级前 OCR 的跨页扫描）只记了偶数书页，按 p49/p51 取正文会 `page_not_found`；而书页→PDF 页的换算可以在读时算出来。批次 A 给 `page_offset.raw` 的解析加了兜底，但**只修换算，不补页标**。

**改动**（README 第 8-10 行，按 lead 要求写成两层）

1. **引用定位不必重导入**：`[[C011#p49]]` 是书页引用，阅读器按 `book_to_pdf` / `page_offset` 换算成 PDF 页再打开；旧库重启 daemon 后即可把 p49/p51 换到 PDF 28/29，不依赖索引里有没有这一页。
2. **按 p49 取正文仍取决于页标**：`GET /docs/{id}?page=49`、`kb_get page=49` 要 OCR chunk 里有 p49 页标；旧库跨页扫描只记偶数书页（左页），所以按右页**引用正文**仍需重导入/重建索引。步骤：保留旧 OCR run 目录（回滚用）→ 设置页「重新识别」或 `POST /docs/{id}/ocr {force:true}` → 确认新 run 的 p49/p51 都能查到 → 再删旧 run。
3. `docs/API.md` §3.8 的 `page_offset.kind` 补 `unknown`：`/pdfinfo?page=` 返回 `pdf_page: null`（API 不猜）。
4. **不夸大客户端行为**：阅读器代码 `client/src/45-reader.js` 的 `pdfPageOf()` 在拿不到 `book_to_pdf` 映射时会退回书页号（可能偏）。README/API 已按实际写：「API 返回 null 不猜；阅读器无映射时先按书页号兜底，精确跳页依赖 `page_map`/`book_to_pdf`，跨页旧库建议重建」。如果批次 C 后续把阅读器改成显示「无法定位」，请同步改这两处文档。

**验证**

- 文档对照：`README.md` 两层描述与 `docs/API.md` 的 `unknown` 行、`book_to_pdf` 优先级段落一致。
- 未执行真实重导入（会写真实库），步骤按现有端点与设置页功能书写；`check-pdf-jump.mjs` 仍可做真库验证。

**已知但不在本批写作用域**：`scripts/check-pdf-jump.mjs:46` 的默认根目录是 `~/Documents/Books/partimento_kb`，而本机真实库在 `/Users/yuxuan/KnowledgeButler`。该脚本不在 D 批白名单，未改；建议 lead 让脚本负责人把默认值改成 `~/KnowledgeButler`，或在 README 提醒用 `--kb-root`。

## 5. P2-13：文档漂移逐项对齐

| 项 | 旧文档 | 实际（真源） | 处理 |
|---|---|---|---|
| settings 键数 | 4 个 | `src/host/settings.js` 的 `DEFAULTS` 7 个：`agentTools/agentPrompt/agentAutoAttach/noteSuggest/dockBar/saveAction/turnSuggest` | `docs/API.md` §4 改 7 键，并写清 GET 投影、POST 未知键 400（不是忽略）、空 body 400、非布尔 400；README 测试表同步「七键白名单」 |
| Host `inject` | 2 项 `['webServer','credentials']` | `index.js:33` 4 项：`webServer/credentials/tools/systemPrompt` | `docs/API.md` 改 4 项 |
| `dsh.client.inject` | 未区分 | `package.json` 5 个 UI 包（api-remotes、client-connection、client-locale、ui-conversation、ui-settings） | `docs/API.md` 单独一段说明「Host 服务注入 4 项 ≠ 客户端 bundle 依赖 5 项」 |
| `missing_credentials` | 400 | `server/kb/errors.py` 403 | `docs/API.md` 改 403，注明「没 key 时检索降级不是 400」 |
| `provider_error` | 502 | 503 | 改 503 |
| `stale_index` / `interrupted` | 200 / 503 | 409 / 409 | 改 409，`stale_index` 标注结果里带 `degraded` |
| `db_busy` | 503（与 interrupted 合并） | 503 | 拆开写 |
| `daemon_down` | 错误码表里列为 daemon code | daemon 固定集合没有它；Host 代理 503，另有 502 分支 | 单列为「Host 网关层」，明确不是 daemon 契约 code；另补 Host 自造码 `forbidden_origin 403 / method 405 / cancelled 409 / picker_unavailable 501 / unsupported 501` |
| `server/README` Python | 3.9+ | `setup.sh` 要求 3.10+ | 改 3.10+，并注明 setup 会拒绝更低版本 |
| `/ping` | 只有 `python`/daemon/alive | 另有 `python_error`，且**没有 mcp 字段** | `docs/API.md` 补 `python_error` 与「无 mcp 字段」的现状 |

**验证**：`node tests/host.mjs` → 32/32（含 `/settings` 七键白名单）；`grep` 对照 `src/host/settings.js:12-27` 与 `index.js:33`；`npm run build` 产物未动。

## 6. P2-15：BUILDLOG 的 eval 口径

**问题**：`BUILDLOG.md:407` 的「数字（同一台机器，41 本书真实库）」把两组不同来源的数字放在同一张表：性能（41 本真实库）与召回（`tests/eval_search.py` + `tests/golden/` 的 **6 篇自造语料**）。后者被误读成「41 本书上的 recall@8/MRR」，口径不实。

**改动**

- P18 的「数字」拆成两张表：
  - **数字 A：41 本书真实库（性能）**：本地检索 p95 860–894ms → 23.4/23.8ms；端到端 keyword 19–20 → 22–28ms；hybrid 1380–1476 → 710–830ms；vector 1323–1755 → 647–1044ms。
  - **数字 B：合成语料 eval（召回质量）**：`tests/golden/` 6 篇 × 3 页 = 18 chunks + 45 条查询（24 英 / 8 中 / 8 术语 / 5 no-match）；recall@8 1.000、MRR@8 0.892 → 0.917；eval p95 keyword 2.2ms。表下明确：这是自造示例语料，**不代表真实库检索质量**，不能与数字 A 混读；来源 `tests/eval_search.py`、`docs/EVAL.md`。
- 新增「2026-11-28 · P1/P2 修复（批次 D）」整节：做（逐项）、验证表（填真实结果）、仍待 A/C（见 §11）。

**验证**：`docs/EVAL.md` 与 `tests/eval_search.py` 的语料/查询数一致；BUILDLOG 的验证表已填本次实测，没有「待填」残留。

## 7. P2-16：预览台绝对路径

**问题**：`scripts/dev/preview.mjs` 硬编码 `/tmp/kb-dev-react/node_modules` 与 `/Users/yuxuan/Documents/Books/partimento_kb/original`，换机/换用户直接跑不起来或拿到空数据。

**改动**

- React UMD：按 `KB_PREVIEW_REACT` → 兼容旧 `KB_DEV_REACT` → `<repo>/node_modules` 依次找，要求同时存在 `react/umd` 与 `react-dom/umd`；全部找不到时打印试过的目录与 `npm install --no-save react react-dom` 提示，`process.exit(1)`。
- 样例 PDF：按 `KB_PREVIEW_ORIGINAL`（单个 PDF 或目录）→ 兼容旧 `KB_DEV_PDF` → `<repo>/originals` 找排序后的第一份；找不到只 `console.warn`，阅读器页签显示空态，不阻断启动。
- 数页优先用 `server/.venv/bin/python`（PyMuPDF），没有再退回 `python3`；404 文案补环境变量名，vendor 404 明确 `KB_PREVIEW_REACT`。

**验证**：`node --check scripts/dev/preview.mjs` 通过；本机直接跑仍用仓库根 `node_modules`（若存在）或环境变量；未改任何假数据接口。

## 8. P2-17：`npm run e2e` 假绿

**问题**：`package.json` 的 `e2e` 是 `python3 tests/e2e.py`。系统 python3 没有 PyMuPDF 时，PDF 用例会被静默跳过，脚本仍 exit 0（本机曾只跑 60/70）；venv 下才是 70/70。

**改动**

- 新增 `scripts/run-e2e.mjs`：
  - 固定用 `server/.venv/bin/python`；缺 venv 时报「找不到 …。先跑 bash scripts/setup.sh 建 venv（3.10+ 且带 PyMuPDF），不再退回系统 python3」并 exit 1；
  - venv 不可执行、缺 `tests/e2e.py` 同样 exit 1；
  - 存在则 `spawnSync(PYTHON, [tests/e2e.py, ...args], {cwd: ROOT, stdio: 'inherit'})`，透传参数与退出码；信号/异常转 1。
- `package.json`：`"e2e": "node scripts/run-e2e.mjs"`。
- README 测试表：改成 `npm run e2e`，写明「缺 venv 直接失败，不会静默跳过 PDF」。

**验证**

- `npm run e2e` → `✔ 全部 76 项通过`（exit 0；本次实际计数 76，README 同步从 70 改 76）。
- 缺 venv 分支：把脚本与空 `tests/` 复制到临时目录运行 → exit 1，stderr 为上面的提示。
- `node tests/host.mjs` 32/32、`server/.venv/bin/python tests/eval_search.py` 可离线跑（未改语料）。

## 9. P2-12：API 契约文档

以 `server/kb/errors.py` 的 `CODE_STATUS` 为真源更新 `docs/API.md`（没有改代码）：

- 错误码表：`missing_credentials 403`、`provider_error 503`、`stale_index 409`、`interrupted 409`、`db_busy 503`、`no_match 200`；`not_found 404`、`conflict 409`、`too_large 413`、`unsupported_type 415`、`invalid_* / path_escape / bad_request / unsupported_filter 400` 保持。
- `daemon_down`：单列为 Host 网关层 503（daemon 起不来 / runtime.json 缺失 / 传输失败），并注明 Host 另有一条 502 分支；明确「不是 daemon 错误码」，没有往固定集合里新增契约外 code。
- Host 专属码：`forbidden_origin 403`、`method 405`、`cancelled 409`、`picker_unavailable 501`、`unsupported 501`。
- 失败状态行补 405/501/502。
- `/storage/prune`：请求补 `max_bytes`，返回改 `{freed_bytes, removed:[相对 store 路径字符串], dry_run}`（真源 `server/kb/quota.py:prune`），并注明无可清理项时提前返回 `{freed_bytes:0, removed:[]}`、缺 `dry_run` 字段。
- `embedding.base_url`：§3.2 加「现状」note —— PATCH 会校验 http(s) 并写 meta，`store.embedding()` 会补默认值，但 daemon 的 Provider 只在启动时按内置 endpoint 建一次，**per-collection 的 base_url 还没有真正用于嵌入请求**。
- catalogue / anchors 参数见 §3；settings/inject 见 §5。
- `/ping` 补 `python_error`，并写「当前没有独立的 mcp 状态字段」给 C 批接手。

**实现与文档仍不一致（未改代码，列给 lead）**

1. `embedding.base_url` 只持久化、不生效（上面 note）。
2. `quota.prune` 无可清理项时返回缺 `dry_run`；文档已按实际写，但字段形状不一致，建议 A 批统一成始终带 `dry_run`。
3. `daemon_down` 的 502 分支是 Host 内部实现细节，是否保留由 lead 定；文档两条都写了。
4. 旧参数名 `name=` / `doc=` 未兼容（建议而已，见 §3）。
5. `server/mcp_server.py --selftest` 4/5（见 §11），属 A/B 批范围。

## 10. 验收命令与结果

| 命令 | 结果 |
|---|---|
| `npm run pack:check` | ✓ `打包件可 import（92 个文件，约 601 KB）`；含 `bash -n` 与「删 tests 后 setup 跳过自检」断言 |
| `npm pack --dry-run`（临时 cache） | ✓ 92 entries / 约 601 KB；tests 16 文件；`__pycache__` 0 |
| 真实 tarball 解包后 `bash -n scripts/setup.sh` | ✓（`selftest.sh` 也通过；`tests/e2e.py`、`tests/golden/queries.jsonl` 存在） |
| `node scripts/build-client.mjs --check` | ✓ `client/index.js 与源码一致（7 JS / 5 CSS，398.0 KB，sha256 0919e4209da7…）` |
| `npm run paths:check` | ✓ 4 处绝对路径均指向当前仓库 |
| `npm run e2e` | ✓ `全部 76 项通过` |
| `node tests/host.mjs` / `client.mjs` / `reader.mjs` | ✓ 32 / 6 / 6 项 |
| `npm run e2e` 缺 venv 分支（临时目录） | ✓ exit 1，提示先跑 setup |
| `bash scripts/selftest.sh --mcp` | ✗ `4/5 PASS`，失败项 `initialize 握手：protocolVersion=2024-11-05`（跨批，见 §11） |

文档抽验：`server/kb/httpd.py` 的 `file=` / `doc_id=`、`src/host/settings.js` 7 键、`index.js` 的 `inject` 4 项、`package.json` 的 `dsh.client.inject` 5 项，均已逐项对照。

> **共享工作树提醒（完成时点）**：`node scripts/build-client.mjs --check` 在本批开始时通过（`398.0 KB`，sha256 `0919e4209da7…`）；随后批次 C 又改了 `client/src/*` 且尚未 `npm run build`，当前共享树该检查失败（源码 `421.4 KB`，sha256 `32898a6ec7ef…`，约第 66014 字符起不同）。这不是 D 批改动（D 批不写 `client/*`、不运行 build），最终门禁前请 lead 让 C 批重建 `client/index.js`。

## 11. 仍待 A / C / lead

**A（daemon / MCP）**

1. **`mcp_server.py --selftest` 自相矛盾（高优先）**：`PROTOCOL_FALLBACK="2024-11-05"`、`SUPPORTED_PROTOCOL_VERSIONS=("2025-06-18","2025-03-26",PROTOCOL_FALLBACK)`，`initialize` 只回显支持列表内的版本，否则回退；但同文件的 `--selftest` 发 `protocolVersion: "2026-07-28"` 并断言回显 `2026-07-28`（约 3234/3403 行），必然失败。结果：`bash scripts/selftest.sh --mcp` 4/5，`setup.sh` 最后一步也会 rc=1。修法二选一：把 `2026-07-28` 加进支持列表，或让 `--selftest` 用 `2025-06-18`。
2. `embedding.base_url` 是否真正接入 Provider（API 已按「接受并持久化」写，若接入请改文档并补 e2e）。
3. `quota.prune` 空结果补 `dry_run`。
4. 502 `daemon_down` 分支保留/删除。
5. （建议）catalogue/anchors 兼容旧参数名 `name`/`doc`，或明确不兼容（当前文档只写新名）。

**C（client）**

1. 消费 `/ping` 的 `python_error` 与 daemon 信息，在设置页显示 MCP 状态（`/ping` 目前没有独立 `mcp` 字段）；对应 README 换机第 5 步。
2. 阅读器拿不到 `book_to_pdf` 映射时的兜底行为：当前代码按书页号打开（README/API 已按实际写）。若 C 改成「无法定位」，请同步改 README 第 8 行与 API §3.8 的 `unknown` 行。
3. （跨批）`scripts/check-pdf-jump.mjs:46` 默认 KB_ROOT 是 `~/Documents/Books/partimento_kb`，真实库在 `/Users/yuxuan/KnowledgeButler`；不在 D 批写作用域，建议改默认值或文档提示 `--kb-root`。

## 12. 改动文件清单

| 文件 | 类型 | 内容 |
|---|---|---|
| `package.json` | 修改 | files 加 tests；`paths:check`；`e2e` 走 run-e2e |
| `scripts/setup.sh` | 修改 | 路径检查步骤；缺 tests 跳过自检 |
| `scripts/selftest.sh` | 修改 | 缺 tests 的显式/隐式分支 |
| `scripts/check-pack.mjs` | 修改 | 包内 tests 断言、`bash -n`、删 tests 冒烟 |
| `scripts/sync-paths.mjs` | 修改 | 旧根反推整段替换、字段兜底、原子写 |
| `scripts/check-paths.mjs` | 新增 | 路径残留/字段一致性检查 |
| `scripts/run-e2e.mjs` | 新增 | 强制 venv、透传退出码 |
| `scripts/dev/preview.mjs` | 修改 | `KB_PREVIEW_REACT` / `KB_PREVIEW_ORIGINAL` + fallback |
| `cordis.patch.yml` | 修改 | 换机流程与 `failOnStartupError:false` 说明 |
| `README.md` | 修改 | 引用两层、换机步骤、命令/测试计数、预览环境变量 |
| `BUILDLOG.md` | 修改 | eval/性能口径拆分、2026-11-28 修复节 |
| `docs/API.md` | 修改 | 错误码、catalogue/anchors、prune、settings/inject、ping、未知页 |
| `docs/ARCHITECTURE.md` | 修改 | 失败表补 `failOnStartupError:false` 与 paths:check |
| `docs/DETAIL.md` | 修改 | 缺 venv 时的工具缺席说明 |
| `server/README.md` | 修改 | Python 3.10+ |
| `docs/P1P2-D.md` | 新增 | 本报告 |

未改：`index.js`、`src/host/*`、`client/*`、`server/*.py`、`tests/*`、`scripts/build-client.mjs`；未执行 `git commit/checkout/reset`；未写真实库、未杀真实 daemon。
