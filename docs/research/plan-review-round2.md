# 复核（第二轮）：4 个 P0 是否闭合

- 复核对象：`docs/PLAN-NOTES-SPLIT-2026-11-30.md`（844 行，从 765 行增至 844 行）
- 对照基准：`docs/research/plan-review.md`（第一轮，P0-1…P0-4、P1-5/6/8/9/10/11/12）
- 方式：只读复核，只核修订是否把上一轮的缺口写进规格；未运行代码/迁移，不对全文重开评审。

## 结论速览

| 项 | 判定 | 一句话 |
|---|---|---|
| P0-1 WAL/替换 | **已闭合** | Phase 1 切 `journal_mode=DELETE`，Phase 3 关库 + `wal_checkpoint(TRUNCATE)` + 清 `-shm` + replace 后 `integrity_check`/计数，验收用例已列 |
| P0-2 迁移窗口写入 | **已闭合** | `Store.migration_lock` + `building/cleanup` 一律 503 + Phase 3 差量补拷（最多 3 轮）+ Phase 4 只删 `copied_ids` + 放行写路由的时点写死 |
| P0-3 缺库自建 | **已闭合** | `notes_index_exists`/`notes_db_if_exists` 先查文件、Phase 6 用 `mode=ro`、验收断言「不重新生成文件」 |
| P0-4 门禁/权威源 | **已闭合（接受单向门）** | 保留 store 级门禁并给出理由（旧版只读 store 版本）；权威源唯一为 `collection.json.index_layout`；四元组动作表 + downgrade 作为 M1 前置 |
| P1-5/6/8/9/10/11/12 | **均有明确落点** | 7 条全部在对应章节写成规格，见下 |

**可进入 M1**：P0 无阻断项；下列 5 条是「实施时必须同时做的规格补丁」，不影响 M1 开工，但建议直接进 M1 任务清单。

## P0 逐条

### P0-1 Phase 3 关库/checkpoint —— 已闭合
- **落点**：§5.3 Phase 1「建完 schema 后立刻把 tmp 切到非 WAL（`PRAGMA journal_mode=DELETE`）」；Phase 3 步骤 3（`tmp_db.close()` → 裸 `sqlite3` 执行 `wal_checkpoint(TRUNCATE)` → 确认 `tmp-wal` 不存在/为 0、删 `-shm`）→ 步骤 4（`os.replace` → 只读连接 `integrity_check` + `counts()` + `vec` 计数，失败则删新库重来）。
- **验收**：§9.1「迁移 checkpoint」行（无残留、reopen 后 `integrity_check=ok`、计数全在）。
- **残余（小，建议 M1 修正）**：
  1. 步骤 3 写「确认返回 `(0, -1, -1)`」——只在「无 WAL 帧」时成立；若实现者坚持 WAL，`(0, N, N)` 也是成功。建议改为断言 `busy == 0 and log == checkpointed`，不要锁死字面值。
  2. Phase 1 切 `DELETE` 后，`CollectionDB` 的任意新连接仍会按 `db.py:53` 再开 WAL；Phase 3 的 checkpoint 兜住了，但注释里应写明「切换只对已建连接有效」。

### P0-2 迁移期写入 —— 已闭合
- **落点**：§5.1 三条互斥方案并选第 1 条（`Store.migration_lock` 进程级锁 + 状态 503），明确「不能只靠 `col.lock`」；§5.3 Phase 3 步骤 1 拦写、步骤 2 差量补拷（以 md 为准、最多 3 轮、仍不空则中止）、步骤 7 放行笔记写到 notes 库；Phase 4 `DELETE ... doc_id IN (:copied_ids)` + 删后复查非空即中止；§5.5「迁移中收到笔记写请求」→ 503 不排队。
- **残余（小，建议 M1 修正）**：
  1. 拦写清单写的是 `create_note/update_note/delete_note/_index_note/ingest`，**没有 `reindex`**（`service.py:1658` → `ingest.reindex_collection` → `notes._index_note`，`include_notes` 默认 True）。若 guard 只放在 HTTP 入口，迁移中一次 `reindex` 会绕过锁写回 `index.sqlite`。建议把 guard 放在 `_index_note` 内部 + reindex 入口双保险，并写进 §10.2 的 reindex 行。
  2. Phase 4 的 `IN (:copied_ids)`：10,000 条笔记就是 1 万个绑定参数，旧 SQLite（`SQLITE_MAX_VARIABLE_NUMBER=999`）会直接报错。建议写成「分批 500 条」或「建临时表 `_migrate_copied(doc_id)` 再 JOIN 删」，§5.6 已按 10,000 条估算，正好会撞上。
  3. 差量补拷进来的 note 只做了计数校验（Phase 3 步骤 4），没有重跑 Phase 2 的逐字段校验；建议对增量 id 单跑一遍「sha/chunk 多重集/id=BASE+old」。
  4. **锁序没写死**：既有写路径是 `with col.lock:` → `_index_note`（`service.py:795/1129/1375/1406/1658` 等 10 处）。若把 `migration_lock` 的获取放在 `_index_note` 内部，顺序是 `col.lock → migration_lock`；迁移全程持有 `migration_lock`，Phase 4 若再取 `col.lock`，就是经典的逆序死锁。plan 只写「入口在写前先拿它」，没写顺序。建议规定 **`migration_lock → col.lock`** 为唯一顺序（入口先拿进程锁，再进 `col.lock`），或迁移路径完全不取 `col.lock`。

### P0-3 缺库先查文件 —— 已闭合
- **落点**：§4.3 三个新成员（`notes_index_path`/`notes_index_exists()`/`notes_db_if_exists()`）+ 六个入口先过 `notes_index_exists()` + Phase 6 只读 URI 自检 + 验收「删文件后不重新生成」；§9.1「缺库」行覆盖 search/summary/get_note/reindex。
- **残余（小）**：`notes_index_status()` 返回 `empty` 与 `missing` 的分界要写死（文件存在但 0 note = `empty`；文件不存在 = `missing`），否则 `create_collection` 刚建空库时会被判 `missing` 而触发 rebuild。

### P0-4 门禁粒度/权威源 —— 已闭合（单向门是接受项）
- **落点**：§5.2「权威源只有一个：`collection.json.index_layout`」，两库 meta 降为镜像并有冲突回写规则；四元组动作表 9 行；§3.6 明确保留 store 级门禁并给出**成立的理由**（旧版 `Store.open` 只读 `.kb-butler.json`，改成 collection 级拦不住旧版，会静默 0 笔记）；§5.4 写明 downgrade 丢向量并需 backfill；§5.1/§3.6 把 `scripts/notes_split.py` 列为 M1 前置、没有 downgrade 不升 2、自动迁移晚于 live 演练。
- **评价**：第一轮的核心反对是「门先关、脚本后到」，修订用「脚本前置 + 默认手动 + 发布说明」消解了，粒度取舍也给了可核对的理由，判定闭合。
- **残余（小）**：
  1. 动作表缺两格：`cleanup | notes.sqlite 无/坏 | index note > 0`（replace 后被删/损坏）与 `unmigrated | notes.sqlite 存在`。前者若按表落到 Phase 4，会删掉旧行却没新库——建议补一行「回 `building` 重建，禁止 Phase 4」。
  2. 表头写「四元组」，但 `--resume` 实际还要读 `tmp 是否存在`（`building` 行依赖它），建议显式列为第五个输入，避免实现时漏读。

## P1 七条落点抽查

| 项 | 落点 | 判定 |
|---|---|---|
| P1-5 `keep_notes` 空资料 lane | §6.3 `if source_ranked: ... else: keep_notes = True`；`mix=0` 不开 note lane | 闭合 |
| P1-6 两 lane 模型/尺度 | §3.5「query 按两库配置各 embed 一次」+ `expected_dim` 各算各的；§6.3 两 lane 先 min-max 到 [0,1] 再套 `NOTE_GATE`，并写明 raw rerank 可能为负 | 闭合（建议补：单条 lane 的 min-max 分母为 0 时的规则） |
| P1-8 客户端前提 | §8.3 逐条改了：`index.js` 白名单重建、`indexMeta` 认 `empty`、`vectorMeta` 按 `indexes` 分读、笔记 chip 改读 summary、Tabs「已经传 target」 | 闭合 |
| P1-9 `sections`/MCP | §6.3 定义 `sections{sources:[chunk_id], notes:[...]}` 并点名改 `_envelope`；§8.2「只加可选参数」措辞修正 + `mcp_server.py:867/898/942` 不得吞 `notes_index_missing` + `vector_stats` 不加字段 | 闭合 |
| P1-10 单库配额边界 | §6.1 表新增「line/type/tag」列；§6.3 注释「只有 target=all 才套 mix」、`explicit is not None` 不用 `or`、`note_pool=min(24,max(8,q_note+2))`、单 lane 不套 mix/门槛/`k<4` | 闭合 |
| P1-11 quota | §4.3 新增 `notes` 类别、`_PROTECTED_NAMES` 扩、按库 prune，并写进 M1 scope（`quota.py`） | 闭合 |
| P1-12 D2 分轮 ALTER | §3.3「分轮 ALTER」：P0 六列 / P1 `chunk.role`+`embed_text` / P2 `body_sha` 等 + claim 表；Phase 2 不变式改为仅 `role='body'` | 闭合 |

## 复核中新发现（不改变「可进 M1」判定）

1. **§8.1 与 §10.2 对 `reindex docs` 的规则冲突**：§8.1 写「`docs` 过滤允许配 `mode=vectors`」，§10.2 写「`docs` 只允许 `mode=full`（或按库分别校验）」。两处必须留一个，M4 开工前定，否则实现会照抄前一处。
2. **`format_version=2` 的连带范围没有量化**：§5.5 让 `create_collection` 也写 2，意味着**新建空 collection 也会立刻关门**（`tests/e2e.py:204` 的 `== 1` 断言必改）。这不是缺陷，但发布说明应写「v2 之后旧版连新建 store 都打不开」。
3. **`degraded` 码表未收口**：§8.1 列了 `notes_index_missing/sources_index_missing/notes_index_migrating/notes_vectors_missing`，§6.3 只提 `rerank`，`notes_migrating` 在 §5 出现；`notes_vectors_missing` 的触发条件（笔记有 chunk 无 vec）没写在哪一节。建议 §6.4 加一张 degraded 码表。
4. **第一轮文档笔误更正**：`plan-review.md` P1-2 写 `notes.py:124`，实际 `sha = util.sha256_text(body)` 在 `notes.py:120`；修订后的 plan 引的是 120，**plan 正确**。本文件留档，不回改第一轮文档（只读约束）。

## 400 字结论

**可进 M1**。4 个 P0 均在规格层闭合：Phase 3 有关库/checkpoint/清残留/replace 后校验；P0-2 有迁移锁 + 503 + 差量补拷 + 只删 `copied_ids` + 写路由时点；P0-3 先查文件、自检只读；P0-4 权威源唯一到 `collection.json`，有 9 行动作表，downgrade 前置、自动迁移后置——store 级单向门成为有意取舍。P1-5/6/8/9/10/11/12 全部有可执行落点。

仍有 5 处小缺口，不阻断 M1，建议直接并入 M1 任务：① Phase 3 checkpoint 断言 `(0,-1,-1)` 过窄（WAL 下 `(0,N,N)` 也成功）；② Phase 4 万级 `IN` 列表需分批或临时表；③ 动作表缺 `cleanup + notes 库缺失 + 旧行>0`、`unmigrated + notes 存在` 两格；④ 拦写接入点漏 `reindex`，且 `migration_lock`/`col.lock` 的锁序要写死（逆序会死锁）；⑤ §8.1 与 §10.2 对 `reindex docs` 的规则冲突，二选一。

另建议补 `notes_index_status` 的 `empty`/`missing` 分界与 `degraded` 码表；M1 退出条件应含 baroque 副本 `dry_run`、building/cleanup 各强杀一次、旧版打开 v2 报错。
