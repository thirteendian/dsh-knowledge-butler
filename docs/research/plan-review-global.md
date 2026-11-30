# 评审：全局笔记库方案（`PLAN-GLOBAL-NOTES-2026-11-30.md` v2）

评审对象：`docs/PLAN-GLOBAL-NOTES-2026-11-30.md`（751 行，v2，已取代每 collection 一套 `notes.sqlite` 的旧方案）。
参照：`docs/research/notes-split-{db,search,model,surface}.md`、`docs/research/plan-review.md`、`docs/research/plan-review-round2.md`、真实代码与 `~/KnowledgeButler` 只读核对。
本轮只核新方案；旧 review 已关闭的 P0（WAL checkpoint、Phase 4 前拦写、懒建库、store 级门禁）不重复计分，只在「新方案是否继承」处引用。

## 0. 结论

**方向成立，但不能按现文直接进 M1。** 用户新约束（所有笔记不按资料库分、全局一个库、笔记与各资料库索引隔离）在物理布局和检索路由上是成立的：每 collection 的 `index.sqlite` 只存 source、`<store>/notes.sqlite` 只存 note，两边 `doc.kind` 与 target 路由双重隔离，比「每库一份笔记表 + 混合检索」干净得多；D3 复用 `CollectionDB` schema、D5 的 `BASE=2^40`、D10 的单向门、Phase 顺序（全局库就绪并验证 → 升 v2 → 清资料库）都是对的。

但有 **5 个 P0** 必须写进计划才能动 M1：

| # | 一句话 | 性质 |
|---|---|---|
| P0-1 | Phase B 按 md 导入、Phase E 按 `kind='note'` 删除，两个集合不等时会**静默删掉未备份正文**；R1 写的「只删已导入 id」与 Phase E 步骤 2 自相矛盾 | 数据安全 |
| P0-2 | 迁移没有**跨进程**互斥：store 锁是 `threading.RLock`，daemon 单实例 flock 不挡 CLI；CLI 迁移期间 daemon 新写的笔记会落在 `collection/notes/` 与 collection DB，Phase E 全删+移 trash | 数据安全 |
| P0-3 | **笔记删除链路根本不存在**：`notes.py` 无 delete、httpd 无 `DELETE /notes/{id}`、客户端仍走 `DELETE /docs/{id}`；且 `delete_doc` 用 `col.path` 拼全局笔记的 store 相对 `rel_path` | 功能回归 |
| P0-4 | `NOTE_GATE` **恒真**：两 lane 各自 min-max 后 `note_best=1.0`、`source_best=1.0`，`0.5*source_best` 永远成立；T3 只测配额测不出 | 核心语义 |
| P0-5 | 向量层没按库参数化：`vector_math` 的 `_index_path/_load_matrix/top_hits` 全绑 `collection`，只加 `allowed_ids` 和「缓存 key 加 role」不够，笔记 lane 会读 `index.sqlite` | 隔离漏洞 |

**建议节奏**：可进 M0（0.5 日副本原型：`CollectionDB` 复用、`chunk_id_base`、FTS 触发器、两库 vector 隔离），同时把 P0-1…P0-5 的规格补进计划；P0-1/P0-2 是数据安全闸门，未补齐前不得跑真实 store 的 `--apply`。

---

## 1. 与用户约束的对照

| 约束 | 方案落点 | 判断 |
|---|---|---|
| 所有笔记不按资料库分 | `<store>/notes/` 唯一 md 真相 + 全局 `notes.sqlite`；`note.collection_id` 只是归属标签（§3.1/§3.3/§4.2） | ✅ |
| 笔记与各资料库索引隔离 | 每 collection 只 `kind='source'`；`target` 物理路由 + 检索路由（§0/§5.1）；不变式 ①②③ | ✅（除 P0-5 的向量层） |
| `target=all` 才混合 | §5.1；`target=notes` 不需要 collection | ✅ |
| 不丢笔记 | 备份 md + note 行 JSONL；Phase C 验证；v2 在清理前写（§7.2/§7.3/R1） | ❌ 有 P0-1/P0-2 两个静默窗口 |
| 旧版不得在读坏数据的情况下打开 | 单向门 v2；`Store.open` 拒 v2 以上（§3.6/D10，`store.py:393-402`） | ✅ |
| 降级可控 | `downgrade --drop-notes/--export`，无 flag 拒绝（§7.5） | ✅（导出无向量，P1-25） |

---

## 2. P0（必须修才能实施）

### P0-1 迁移的「删除集」≠「导入集」，会静默丢笔记

- **位置**：计划 §7.2 Phase B 步骤 3（逐 md 导入）、Phase E 步骤 2（第 433 行 `DELETE FROM doc WHERE kind='note'`）、§12 R1（第 702 行「Phase E 只删已导入 id」）。
- **问题**：Phase B 的枚举源是 `<collection>/notes/*.md`；Phase E 的删除源是 collection DB 里 `kind='note'` 的行。二者不相等时（DB 有 note 行但 md 缺失/不可读/被手工改名），该笔记正文只存在于 collection DB，Phase B 从未读它，Phase C 的五组校验也只比「已导入的」，于是 Phase E 连行带 chunk/vec 一起级联删掉，Phase E 步骤 7 再把 `notes/` 移进 trash。备份里确实有 note 行 JSONL（§7.2 A3），但脚本没有 `restore` 子命令，R1 的「可恢复」落不了地。
- **证据**：`server/kb/notes.py:99-190`（`_index_note` 以 md 为源）、`server/kb/db.py:637`（`delete_doc` 级联）、计划第 433 行与第 702 行原文冲突；`Phase C` 五条（计划 411-417 行）无「DB 残余 vs 导入集」这条。
- **修法**：
  1. Phase A manifest 同时记录 `db_note_ids`（每 collection）与 `md_ids`；Phase B 之前断言 `db_note_ids ⊆ md_ids`，不等时**中止并列出差集**（`--force-skip-missing` 才能继续，且差集写进报告、`notes/` 副本保留）。
  2. Phase C 新增第 6 条：`每 collection 的 note 行集合 == 该 collection 被导入的 note_id 集合`。
  3. Phase E 改 `DELETE FROM doc WHERE kind='note' AND doc_id IN (...)`，按 900 个/批（SQLite 旧版参数上限），删后复查；`repair` 用同一规则。
  4. 新增 `notes_globalize.py restore --from <backup-ts> [--note-id]`：从 JSONL + md 副本回填笔记库与磁盘；T14 增加「删掉一个 md 后迁移，必须失败或明确列出，不得静默减少」。

### P0-2 迁移没有跨进程互斥（CLI 与 daemon）

- **位置**：计划 §7.2 A1（第 382 行「获取 store 级迁移锁（daemon 启动时用同一把锁；HTTP 写入口也拿它）」）、§7.4 自动迁移、§11 M4（CLI 脚本）。
- **问题**：`Collection._lock` 是 `threading.RLock`（`server/kb/store.py:59`、`101-102`），只在单进程内生效；`server/butlerd.py:140-165` 只有 **daemon 单实例** flock（runtime_dir 级），不阻止第二个 CLI 进程打开同一 store。计划没写「迁移与代码部署/daemon 生命周期的先后」，于是三种并发都成立：
  - 旧 daemon 还在跑（旧代码写 collection DB + `<collection>/notes/`）时手工跑 `migrate --apply`：Phase B 快照之后新写的笔记，Phase E 会把 collection DB 里的行删掉、把 `<collection>/notes/` 整个移进 trash——**用户视角是笔记凭空消失**（md 还在 trash，但脚本无 restore 路径，见 P0-1）；
  - 先部署新代码、daemon 已带自动迁移，又手工跑 CLI：两个进程同时对同一个 `notes.sqlite` 建表/导入，出现重复导入、`IntegrityError`、半状态；
  - 两个 CLI 同时跑或失败后立刻重试：同上，且 `--force` 会叠加以致 slug 后缀膨胀。
- **证据**：`server/kb/store.py:59`、`101-102`；`server/butlerd.py:140-165`（仅 daemon 锁）；`server/kb/notes.py:193-292`（创建笔记的写路径）；计划第 382 行只承诺「同一把锁」，未说明锁的**类型与作用域**。
- **修法**：二选一，并写死：
  - **A（推荐）**：store 级文件锁 `<store>/.kb-butler/migrate.lock`，`fcntl.flock(LOCK_EX|LOCK_NB)`，锁内写 pid/开始时间；daemon 的写入口（create/update/delete/reindex/upload）先非阻塞试锁，失败返回 503 `notes_index_migrating`；CLI 迁移持同一把文件锁，拿不到就退出并提示「daemon 正在使用」。
  - **B**：迁移前用 `butlerd` 的 runtime flock 探测 daemon，在跑则拒绝；文档写死「先停 daemon」，并在 `migrate` 输出里给出停止命令。
  - 无论哪种，§7.4 的自动迁移必须在 daemon 自己进程内、启动就绪前完成，避免与 CLI 并发。
  - 同时写死**升级顺序**：停 daemon → 换代码 → 启动时自动迁移（持文件锁）；CLI 只用于「daemon 停止的手工迁移」或副本演练，并在计划里写明。
- **验收**：T14 新增「daemon 运行中执行 CLI 迁移 → 被拒绝（非阻塞）」「迁移窗口内 HTTP 写笔记 → 503，且迁移后该笔记未丢失」。

### P0-3 笔记删除链路缺失，且路径基会拼错

- **位置**：计划 §6.1（HTTP 表没有 `DELETE /notes/{id}`）、§6.3（客户端笔记页）、§9.4。
- **问题**：现状没有删除笔记的能力：
  - `server/kb/notes.py` 只有 `_index_note/create_note/get_note/update_note/list_notes`，无 delete（`grep "^def " notes.py` 可核）；
  - `server/kb/httpd.py:704-711` 只有 `DELETE /docs/{id}`；`server/kb/service.py:1115-1168` 的 `delete_doc` 用 `server/kb/service.py:1065-1076` `_find_doc`（只查各 collection DB）定位，再用 `util.safe_join(col.path, rel)` 删文件、`col.db.delete_doc` 删行；
  - 客户端全仓只有一处 DELETE，就是资料页的 `doDelete`（`client/src/30-data.js:2072-2082`）；它能删到笔记，是因为 `list_docs()` 不带 kind（`server/kb/service.py:968`）把 note 行也列进 `/collections/{id}/docs`，页面再按 kind 拆（`client/src/30-data.js:1826-1836`）。
  迁移后笔记 `rel_path='notes/<slug>.md'` 相对 **store 根**，`col.db` 里也没有 note 行 → `/docs/{id}` 直接 404；就算路由过去，`safe_join(col.path, "notes/x.md")` 会拼到 `<collection>/notes/x.md`（不存在），文件也删不到。
- **证据**：上述文件行号；计划 §6.1 表、§6.3 只提「笔记页全局」，未提删除。
- **修法**：
  1. `notes.py` 增 `delete_note(store, note_id)`：在 notes 库单事务删 `doc`（级联 chunk/vec/FTS）+ `note` 行；md 先 `shutil.move` 到 `<store>/.kb-butler/trash/notes-<ts>/`（不直接 unlink），返回 `{deleted, trashed}`。
  2. 新增 `DELETE /notes/{id}`；`service.delete_doc` 对 `kind='note'` 分流到 `delete_note`（或在 `_find_doc` 找不到时试 notes 库），返回 `deleted_index:"notes"`。
  3. 客户端 `30-data.js` 删除笔记改调新端点；`40-shell.js` 提示文案区分「笔记已移入回收站」。
  4. 测试 T21：创建→删除→`/notes` 不再出现、md 在 trash、`chunk/vec` 无残留、同 slug 可重建。

### P0-4 `NOTE_GATE` 恒真（噪声抑制形同虚设）

- **位置**：计划 §5.2 第 243 行「每个 lane 的分数各自 min-max 到 [0,1]；分母为 0 时记 1.0。`NOTE_GATE` 只能作用于归一化后的 lane 分」。
- **问题**：每 lane 各自 min-max，意味着该 lane 的最高分**必然**是 `1.0`。gate 判定 `note_best >= 0.5 * source_best` 于是恒为 `1.0 >= 0.5`，任何一条笔记都会通过，不管它和多不相关。`target=all` 成了「先塞满 `q_note`」；R6「噪声回流」的缓解措施失效，而 T3 只测「笔记 ≤ q_note」这种配额断言，测不出 gate 空转。
- **证据**：计划第 243-250 行；`server/kb/search.py:21` 现有 `RRF_K=60`（RRF 分本身是 1/(60+rank)，量级 0.016，不能直接和 0.5 比）；旧方案用「跨 lane 的 0.6 代理」正是为解决尺度问题。
- **修法**（三选一，写死并给测试）：
  - rerank 路径：gate 用**同一 rerank 模型的 raw relevance**（`embed.py:318-367`，同查询、同模型，可比），min-max 只用于展示排序；
  - 无 rerank：用「lane 内 rank 归一」代理（旧方案 0.6），或把两 lane 的 RRF 分做**联合** min-max（共享分母），不要各 lane 各自归一；
  - `mix=1`/`target=notes`/source lane 为空 时跳过 gate（计划已写）。
  同时把 gate 判决写进 `debug`（`note_gate: {passed, note_best, source_best, basis}`），T3 增加「强相关资料 + 完全无关笔记（同词但语义无关）在 `target=all,k=6` 不出现」。

### P0-5 向量层没有按库参数化，笔记 lane 会读错库

- **位置**：计划 §5.3 第 258-259 行（只写 `top_hits` 加 `allowed_ids`、`_signature` 缓存 key 加 `role`）、§11 M2 第 667 行（`vector_math.py`：mask/allowed_ids、缓存 key role）。
- **问题**：现有向量读取三层都绑死 `collection`：
  - `server/kb/vector_math.py:39-44` `_index_path(collection)` 返回 `collection.index_path`（即 `index.sqlite`）；
  - `server/kb/vector_math.py:64-83` `_load_matrix(collection, dim)` 调 `collection.db.vec_rows(dim=dim)`；
  - `server/kb/vector_math.py:119-152` `top_hits(collection, query_vector, dim, limit, stats)` 用上面的矩阵。
  只加 `allowed_ids`/`role` 而不把 `db`/`path` 传进来，笔记 lane 仍会从 `index.sqlite` 读向量（且 `_signature` 的路径部分仍是 collection 的），隔离在向量层破掉，且很难被「关键词/统计」类测试发现。同理 `search.py:243-294` 的 `_run_match/_run_like` 直接 `collection.db.connection()`，`search.py:315-346` 传 `collection`。
- **证据**：上述行号；计划 §5.3/M2 的措辞（没提 db/path 参数化）。
- **修法**：把向量/关键词读取改成「显式库」签名：
  - `top_hits(db, index_path, query_vector, dim, limit, allowed_ids=None, stats=None)`；`_load_matrix(db, dim)`；`_signature(store_root, index_path, dim, role)`；
  - `search` 内部统一用 `Lane(db, path, embed_cfg, role)` 对象，source lane 取 `collection.db/index_path`，note lane 取 `store.notes_db/notes_index_path`；
  - 缓存 key = `[store_root, index_path, role, dim, mtime×2]`；
  - 新增单测 T22：两库造不同 dim/不同向量的 chunk，断言 `target=notes` 只命中 notes 库、`target=sources` 不命中笔记 chunk（用假 provider 固定向量，避免依赖真模型）。

---

## 3. P1（实施中必须修，不阻塞 M1 启动）

| # | 位置 | 问题 | 证据 | 修法 |
|---|---|---|---|---|
| P1-1 | §4.3（第 197 行） | `doc.pages=NULL` 违反 schema | `server/kb/db.py:170` `pages INTEGER NOT NULL DEFAULT 0` | 保持 `0`（或先加迁移，改 NOT NULL 代价大） |
| P1-2 | §4.4 不变式 4（第 210 行） | 写 `chunk.chunk_id`，实际列名是 `chunk.id` | `server/kb/db.py:182-191`；`vec.chunk_id` 才是外键列 | `SELECT COUNT(*) FROM chunk WHERE id < :BASE` 必须为 0 |
| P1-3 | §4.4 不变式 6（第 212 行） | 「当前 store 的 collection id（允许已删除）」自相矛盾，无法自动判定 | 同左 | 改为「值 ∈ 当前 collections ∪ manifest 记录的已删 id 集合」；verify 输出两类计数 |
| P1-4 | §4.4 | 缺「md↔doc 一一对应」不变式 | 计划 Phase C 只比 sha，不比文件存在 | 增：每个 `doc(kind='note')` 的 `store.root/rel_path` 存在可读；每个 `<store>/notes/*.md` 都有 doc 行；无孤立文件 |
| P1-5 | §7.2 B3 | 全局 slug 只查笔记之间，未查 **source slug**；`doc_kind_slug` 每库唯一不会拦 | §3.3 要求「不能撞任何 collection 的 source slug」；`server/kb/db.py:176` 只是 per-DB 唯一 | import 前逐 collection `SELECT 1 FROM doc WHERE kind='source' AND slug=?`；冲突失败并列出 |
| P1-6 | §7.2 B3 | dedupe 冲突「保留第一个并报告」，第二个的 `dedupe_key` 怎么处理没定义 | §7.2 C3 又要求 dedupe 唯一 | 冲突者 `dedupe_key=NULL` + 报告；T11 断言唯一索引与 NULL 数量 |
| P1-7 | §7.2 B3 | md 里的 `id` 与 DB `note_id` 不一致时只校验不处理 | `server/kb/notes.py:124-165`（md 是源）；旧 DB 的 id 被丢弃 | 不一致默认失败并列出；`--force` 仅允许改 slug，不允许改 id |
| P1-8 | §7.2 B5 | 迁移有 key 时**重新 embedding**，大库成本/限流/失败面 | §10.3 只按 7 条笔记估「<3s」；`server/kb/ingest.py:320-402` 逐批 embed | 优先把 vec 按 `chunk_id=BASE+old` 复制（同模型时），缺失/模型不符才 embed；加 `--no-embed`；报告 embed 条数 |
| P1-9 | §7.2 E5 | 提交后 `wal_checkpoint(TRUNCATE)` 在 daemon 仍持有连接时会 busy | `server/kb/db.py:53` WAL；无跨进程锁（P0-2） | checkpoint 失败不阻塞（记 degraded 并重试一次）；或由 P0-2 的锁保证独占 |
| P1-10 | §7.4 | 自动迁移若挂在 `Store.open`，`notes_globalize.py status`（只读）和测试也会触发迁移 | 计划 §7.1 明确 `status` 只读；`Store.open` 被 service/tests 直接调用 | 挂在 `butlerd` 启动（进程内、就绪前）；`Store.open` 只校验不迁移；加环境变量与「status 不迁移」测试 |
| P1-11 | §3.6/§4.1/§11 M1 | `create_store` 用 `FORMAT_VERSION` 常量，新建 store 直接 v2；旧客户端全拒；`tests/e2e.py:204` 硬断言 `==1` | `server/kb/store.py:316`（`_new_store_meta`）、`679`（`create_store` 调用）、`531`（collection.json）；`tests/e2e.py:204` | 在计划里写明「新 store 直接 v2」并改 e2e/夹具；或决定新 store 先 v1、首次写笔记时升 v2 |
| P1-12 | §5.1 | `service.search` 必须先 resolve collection；`search.search` 在 collection index missing 时 `no_match` 早返回，`target=notes` 会被击穿（T2 的前提） | `server/kb/service.py:1464-1481`；`server/kb/search.py:451-456` | `target=notes` 走新 `search_notes(store, ...)`，不解析 collection、不看 collection status；`all` 时 sources missing 记 `sources_index_missing` 并继续 notes lane；`_enrich_search_pdf` 对 note 跳过 |
| P1-13 | §5.2 | 只定义了 `all` 的池（`SOURCE_POOL=16`/`NOTE_POOL`），没写 single lane 的池；照抄 16 会让 `target=sources&k=50` 从现 40 降到 16 | 现 `RECALL_LIMIT=40`（`server/kb/search.py:21`） | 写死：`target=sources/notes` 仍用 `RECALL_LIMIT=40`；`target=notes` 池 `min(max(k,8),40)` |
| P1-14 | §5.2 | 无 rerank 时「按合并后的顺序」跨 lane 排序键没定义（分数不可比） | 第 243-250 行 | 定义 `(-lane_rank, -lane_score)` 或 gate 代理分；写进 `debug` 供 golden 固定 |
| P1-15 | §6.1（第 290 行） | `/notes/search` 会被 httpd 的 `length==2 && GET && parts[0]=='notes'` 分支当成 note_id | `server/kb/httpd.py:720-726`（手写 parts 分派） | 在 notes GET 之前匹配 `parts[1]=='search'`；或改用 `/notes/_search` |
| P1-16 | §6.1（第 300 行）/§9.2（第 558-566 行） | `/collections/{id}/summary`、`GET /stats`、`Store.summary()` 都不存在 | `server/kb/service.py:762-764` 只返回 `[col.summary()]`；httpd 无 stats/summary 路由；`Store` 无 summary | 明确新增端点与响应形状；或扩展 `/stores/{id}/collections` envelope 加 `notes_index`，M5 只改一处；`Store.summary()` 命名改为新方法 |
| P1-17 | §4.1/D6 | `notes_embedding` 没有写入 API | `server/kb/service.py:788-828` `patch_collection` 只收 name/description/embedding/rerank；无 patch_store | 新增 store 级配置路由；变更时清 notes `vec` + `meta.stale=1`（对照 `server/kb/service.py:874-879` 只清资料库） |
| P1-18 | §6.1/§11 M3 | 没列 `outline`/`kb_get`/`kb_outline` 的笔记路由 | `server/kb/search.py:659-691` 对 note 用 `collection.path` 拼 `rel_path`；`server/kb/service.py:1557-1560` 必传 collection；`server/mcp_server.py:984-1010`、`1151-1160` | M3 加三条：note 的 outline/整篇/分页读，路径基改 `store.root`，`kb_get` 支持 `index`/无 collection |
| P1-19 | §9.2/§6.3 | `summary.notes` 语义变「归属本库」，旧客户端 `30-data.js:1826-1836` 已按 kind 拆、`2359-2360` 显示「· N 条笔记」，迁移后 `/docs` 只 source 会让 chip 消失；`40-shell.js:181-217` `indexMeta` 无 `empty` | 上述行号 | M5 明确改计数来源与 chip 文案；`indexMeta` 增 `empty/missing` 分支，笔记卡读 `notes_index` |
| P1-20 | §9.3 | quota 只认 `index.sqlite*`，`notes_dir` 由 collection 上移 store；protected 名单不含 notes | `server/kb/quota.py:31`、`85`；`server/kb/store.py:85`（`notes_dir` 属性） | M1 列 `_notes_index_files(store)`、`_PROTECTED_NAMES` 加 `notes.sqlite*`、`notes_dir` 消费点清单；T9 断言 notes 字节计入 `/storage` |
| P1-21 | §9.4（第 583 行） | 函数名写 `delete_collection`，实际是 `remove_collection`；实现 `shutil.rmtree(col.path)` 会连旧 notes 一起删；客户端提示「笔记已从磁盘移除」 | `server/kb/service.py:1263-1304`；`client/src/40-shell.js:1530` | 改名并写清「只删 collection 目录；全局笔记不动；collection_id 悬空」；改客户端文案；T10 断言全局笔记仍在 |
| P1-22 | §3.1 | `<store>/notes/` 与 collection 名 `notes` 冲突：`create_collection` 的 existing 来自 `_collection_dirs()`，没有保留名校验 | `server/kb/store.py:513-530` | 拒绝 `notes` 作为 collection 名/slug；`_collection_dirs` 显式排除 store 级 notes 目录 |
| P1-23 | §6.2 | `kb_stats` 由 collection summaries 拼装，不会带 `notes_index`；而 `vector_stats` 又被 `tests/jobs_quota.py:386-441` 用精确集合断言锁住 | `server/mcp_server.py:1350-1385`；`tests/jobs_quota.py:386-441` | M3 明确 kb_stats 顶层加 `notes_index`（不加工具，工具数不变）；`vector_stats` 不要加字段，否则 jobs_quota 精确断言会红 |
| P1-24 | §10.1 | 测试矩阵缺 6 条红线 | 见左 | 加 T21 删笔记、T22 向量隔离（P0-5）、T23 残留不复活（`reindex_collection(include_notes=True)`，`server/kb/ingest.py:790-923`）、T24 gate 真拒绝（P0-4）、T25 `notes/` 目录不被当 collection、T26 CLI+daemon 并发（P0-2）；T14 增「迁移窗口新写入」 |
| P1-25 | §7.5 | `--export` 降级不建向量，属 P1；但没写「导出后旧版搜索质量下降」的提示 | 计划 §7.5 | 在输出里提示并给出 `reindex` 命令；或把 `--export` 的向量重建列为可选参数 |
| P1-26 | §11 M4 | 2 人日偏紧（六阶段 + 崩溃矩阵 + 演练 + restore + 并发测试） | 计划 646-690 行 | M4 调为 2.5–3 人日，总 11 → 11.5–12；M0 保持 0.5 |

---

## 4. 事实核查

| 计划引用 | 结论 | 依据 |
|---|---|---|
| `notes.py:99-194`（第 54 行） | **轻微偏差**：`_index_note` 实际 99-190，194 已进入 `create_note` 定义区 | `server/kb/notes.py:99`、`193` |
| `notes.py:120` sha（第 198 行） | ✅ | `server/kb/notes.py:120` `sha = util.sha256_text(body)` |
| `search.py:315-346`（第 56 行） | ✅ | `server/kb/search.py:315-346` `_vector_hits` |
| `search.py:550` 忽略 `rerank.enabled`（第 242 行） | ✅ | `server/kb/search.py:550` 条件里没有 `collection.rerank.enabled` |
| `search.py:559-564` 只传 `base_url`（第 242 行） | ✅ | `server/kb/search.py:559-564`；`Provider.rerank(..., model=..., top_n=..., base_url=...)` 在 `server/kb/embed.py:318-367` |
| `mcp_server.py:3796` / `mcp_selftest.py:533`（第 333 行） | ✅（3795 是 `tools = ...`，3796 是 `expected`；断言在 3806 附近） | `server/mcp_server.py:3795-3810`；`tests/mcp_selftest.py:533` `_call(14,"kb_stats")` |
| `40-shell.js:181-217`、`index.js:792-812`（第 352 行） | ✅ | `index.js` 是白名单**重建**不是透传，计划 §6.3 要求「增加字段」方向正确 |
| §10.2 迁移前 44/19668/19668/7/47 | ✅ | 只读核对 `baroque/index.sqlite`：source 44、note 7、chunk 19715（note 47）、vec 19715；`baroque/notes/*.md` 7 个；latin 全 0 |
| §9.1「`built_at=0` → stale」 | ⚠️ 死条件 | `server/kb/db.py:278-279` 每次 `_create_schema` 兜底写 `built_at`，不会为 0；删掉或改成 `built_at 缺失` |
| §9.4 说「`delete_collection`」 | ❌ 名称不存在 | 实际 `remove_collection`（`server/kb/service.py:1263`） |
| §9.2 说「`Store.summary()`」 | ❌ 方法不存在 | `Store` 无 summary（`server/kb/store.py` 类定义 332 起） |
| §6.1 说「`/collections/{id}/summary` 增加」 | ❌ 端点不存在（需新增） | `server/kb/httpd.py` 分派表无此路由 |
| 我最初怀疑 `<store>/notes/` 会被 `_collection_dirs()` 当成 collection | ❌ 不成立，**不算问题** | `server/kb/store.py:430-450`：只认 `collection.json` 或 `sources/notes/progress` 子目录；`<store>/notes/` 只有 md 文件 |

结论：计划的事实引用总体可靠（抽查 12 处：7 处准确、1 处行程偏差、3 处把不存在的方法/端点写成已存在、1 处死条件）；错误集中在「端点/方法名写成已存在」和 `notes.py` 行程一处；没有发现把旧调研结论写错的情况（D2 与旧 model 调研的差异、D7 不复制 embed_cache、§5.2 复用 rerank 一次，都与调研一致）。

---

## 5. 开放问题（建议补进 §13 待拍板）

1. **迁移窗口的新写入**：选择「停 daemon」还是「文件锁 + 503」？（P0-2；建议后者，但需 UI 提示）
2. **gate 的量化基准**：rerank raw / 联合 min-max / rank 代理？（P0-4；建议 raw，无 rerank 用旧 0.6 代理）
3. **`target=notes` 的池**：`min(max(k,8),40)` 还是 `k` 无上限？（P1-13）
4. **迁移是否重新 embed**：复制 vec（同模型）还是统一重算？（P1-8；建议复制+补缺）
5. **新 store 的 `format_version`**：直接 v2 还是先 v1？（P1-11；影响 e2e 与首次使用）
6. **`notes` 保留名**：拒绝 collection 名 `notes` 还是改全局目录名（如 `_notes/`）？（P1-22）
7. **`/stats`、`summary` 的载体**：新端点还是扩 `/stores/{id}/collections` envelope？（P1-16）
8. **删笔记进 trash 还是直接删**：trash 需要清理策略与配额口径（P0-3）

---

## 6. 修订顺序与人日

1. **P0-1、P0-2**（数据安全）：改 Phase B/C/E + 加文件锁 + restore + 崩溃测试 → 计划层 0.5 日。
2. **P0-3、P0-4、P0-5**（功能正确）：删除链路、gate 基准、向量参数化 → 计划层 0.5 日。
3. P1-12/P1-15/P1-16/P1-17（路由与端点契约）→ 0.5 日。
4. 其余 P1 随实现修。

人日：原 11 人日 + 计划修订 1.5 + M4 加 0.5 = **约 12.5–13 人日**；日历 6–7 天。方向不变，估算仍属「小改动、可逆、可演练」。

---

## 7. 一句话给 lead

方向成立、物理隔离正确，但现文有 5 个 P0（2 个数据安全：删除集≠导入集、CLI/daemon 无跨进程锁；3 个功能正确：删笔记链路缺失、gate 恒真、向量层未按库参数化），补齐后可进 M0 原型、再进 M1；不建议按现文直接开 M1 编码。
