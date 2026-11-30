# 计划评审：笔记 / 资料双 embedding 库拆分

- 评审对象：`docs/PLAN-NOTES-SPLIT-2026-11-30.md`（765 行，下称 plan）
- 配套调研：`docs/research/notes-split-{db,search,model,surface}.md`
- 评审方式：把 plan 的每条断言对回当前 HEAD 的实现（`server/kb/*`、`server/mcp_server.py`、`client/src/*`、`tests/*`、`scripts/`）。只读评审，**未运行测试、未执行迁移**；凡按代码推演而非实测的结论，文中会写明。
- 分级口径：**P0** = 不修就实施会造成静默数据丢失、功能不可用或 M1 返工；**P1** = 必须在本里程碑开工前补进计划；**P2** = 可后置，但建议记 TODO。

## 0. 总体结论

**方向成立，但不能按现文直接进 M1。** D1–D8 的取舍（双库、按 `index` 路由、迁移不调 API、`all` 两 lane 配额、`index_status` 收窄）是对的，也确实治住了 plan §2.2 的四个复现 bug（`sources` 返回笔记、`notes` 被淹没、`line` 击穿、`all` 无配额）；P0 集中在**迁移状态机**和**「缺库」语义**两处，不需要推翻任何 D 决策，改计划文本 + 迁移脚本规格即可（估计 1–2 天）。

P0 共 4 条：

| # | 一句话 | 后果 |
|---|---|---|
| P0-1 | Phase 3 `os.replace` 前没有 checkpoint / close tmp 库 | `notes.sqlite` 只剩 schema，笔记索引静默丢失 |
| P0-2 | Phase 2→4 之间没有拦写、也没有复核集合 | 迁移窗口内新建/改写的笔记被 Phase 4 删掉 |
| P0-3 | `Collection.db` 懒建，任何「查状态」都会把空库建出来 | `notes_index_missing` 永不出现，Phase 6 自检永远通过 |
| P0-4 | store 级 `format_version` + 三处状态写入没有权威源 | 门禁粒度错、回滚是单向门；M1 的 store/状态代码会返工 |

值得先说的是 plan 做对的地方（评审时逐条核过，不再展开）：D3 的 `BASE = 1<<40` 在 JS `Number` 安全整数内（`1.0995e12 < 2^53`），迁移 `id = BASE + old` 与 `get_chunk` 按区间归属可行；D7「复制 vec 不调 API」与 Phase 2 的「抽 3 条 dot 比对」成本极低；§6.2「mask 必须在 argpartition 之前」方向正确；Phase 0 基线 + Phase 2 五组校验的框架是对的。

---

## P0 阻断

### P0-1 Phase 3 `os.replace` 前未 close/checkpoint，WAL 里的行会丢

- **位置**：plan §5.3 Phase 1（`notes.sqlite.tmp` 用 `CollectionDB` 建 schema）与 Phase 3（`os.replace(notes.sqlite.tmp, notes.sqlite)`）。
- **问题**：`CollectionDB` 每条连接都执行 `PRAGMA journal_mode=WAL`（`server/kb/db.py:53`，`_connect` 在 46–56）。Phase 1 逐 note 提交的内容在 **`notes.sqlite.tmp-wal`** 里，不在主文件。若不做 `close()` 或 `PRAGMA wal_checkpoint(TRUNCATE)` 就 rename，主文件可能只有 schema。新文件打开时 WAL 文件名是 `notes.sqlite-wal`，不会认领 `notes.sqlite.tmp-wal` → Phase 2 的校验（读 tmp 时能看到 WAL）全部通过，Phase 4 删掉旧 note 行后，用户发现笔记搜不到，但没有任何报错。
- **证据**：`db.py:53`（WAL）；`db.py:88-104`（`_borrow`/`_ensure_current` 不 checkpoint）；`db.py:125-138`（`reset()/close()` 只清连接池）；`db.py:65-87`（inode 探测只处理「文件被替换」）。plan §5.3、§5.4 都没有 checkpoint 步骤。
- **建议修法**：Phase 3 固定顺序：
  1. `tmp_db.close()`（清连接池）；
  2. 用裸 `sqlite3.connect(tmp)` 执行 `PRAGMA wal_checkpoint(TRUNCATE)`，确认返回 `(0, -1, -1)`；
  3. 确认 `notes.sqlite.tmp-wal` 不存在或为 0 字节，删除残留 `-shm`；
  4. `os.replace`；
  5. 对新路径开一次连接做 `PRAGMA integrity_check` + `SELECT COUNT(*) FROM doc WHERE kind='note'`，等于基线才继续 Phase 4。
  同时在 Phase 3 前把 tmp 的 `journal_mode` 显式设为 `DELETE`（或 `TRUNCATE`）更稳；至少要在 `scripts/notes_split.py` 里写明此顺序，不要依赖 `CollectionDB.close()`。

### P0-2 迁移窗口内的笔记写入会被 Phase 4 删掉

- **位置**：plan §5.1「daemon 是唯一写者；迁移在 `with col.lock:` 内执行」、§5.3 Phase 2→3→4、§5.2 状态机（`building` / `cleanup`）。
- **问题**：
  1. `col.lock` 是 `Collection` 实例上的 `threading.RLock`（`server/kb/store.py:59` 创建，101–102 暴露），只对**同一个 Collection 对象**有效。`Store.collections()` 每次新建 Collection（`store.py:452-470`），`Service._collection_obj` 则按 `(store_id, collection_id)` 缓存实例（`service.py:730-742`）。迁移若在启动流程里用 `store.collections()` 或新开对象，锁与服务写路径不互斥——plan 没有规定迁移必须复用 Service 缓存的那个对象，也没有跨进程锁（`scripts/notes_split.py` 手动模式靠「要求 daemon 停止」，自动模式没有这条约束）。
  2. 即使锁生效，Phase 2 校验通过 → Phase 3 replace → Phase 4 DELETE 之间，`create_note`/`update_note`/`ingest` 写的是 **index.sqlite**（`notes.py:124-183` 全程 `collection.db`），这批行从未复制进 notes.sqlite，Phase 4 的 `DELETE FROM doc WHERE kind='note'` 会连它们一起删掉，md 还在，索引丢。
  3. plan 没有规定「Phase 3 之后写笔记应该落到哪个库」。`cleanup` 状态下 `target=notes` 可路由到新库（§5.3 Phase 3），但写路径的路由规则没写；如果写仍走 index 库，就是上面第 2 条。
- **建议修法**（建议三条都做，成本都不高）：
  - 状态为 `building`/`cleanup` 时，`create_note`/`update_note`/`ingest` 返回 503 `notes_index_migrating`（`surface` 调研 §1.4 已提过这个 code，plan 收了名字但没收行为）；`all` 的降级已在 §5.3，写路径也照此办理。
  - Phase 3 前重新列一次 `notes/*.md` 与 `index.sqlite` 的 note 行，差集非空则回 Phase 1 做增量复制（按 `note_id` UPSERT，天然幂等），而不是直接 replace。
  - 若坚持在线迁移：Phase 4 的 DELETE 加 `AND doc_id NOT IN (上一轮复制后新出现的 doc_id)`，把漏网的 id 写进 sidecar，作为下一次/重建的输入。
  - 明确写死：**Phase 3 之后，笔记写入只进 notes.sqlite**；`migrating` 只影响检索层，不影响写入路由。

### P0-3 「缺库」检测会把空库建出来，`notes_index_missing` 永远不出现

- **位置**：plan §4.3（`notes_index_status()` 返回 `missing`）、§6.1（`target=notes` 缺库返回 `notes_index_missing`，不是 `no_match`）、§5.3 Phase 6 自检（`split` 时 notes.sqlite 必须存在）。
- **问题**：`Collection.db` 是懒建单例（`store.py:147-157`），`CollectionDB` 在第一次 `_borrow` 时就会 `_ensure_schema()`（`db.py:88-113`，`_create_schema` 在 274 一带），**文件不存在也会被创建并写入 `built_at`（`db.py:278-279`）**。因此：
  - 任何「先 open 再判断 status」的实现（`notes_index_status`、`summary`、`target=notes` 的入口、Phase 6 自检）都会把 notes.sqlite 变成 `ok`/`empty`，`missing` 分支是死代码；
  - 自检「尝试连接 notes 库」会顺手建出空库，把「未迁移/unbuilt」抹成「已建但空」，之后 rebuild/迁移判据全乱。
  - 反过来，`index_exists()` 的写法说明本仓库的约定是**先查文件**（`store.py:159-160`：`os.path.exists(self.index_path)`），plan 没有为 notes 库规定同样的顺序。
- **证据**：`store.py:147-157`、`db.py:88-113`、`db.py:274-279`；plan §4.3/§6.1 只给了返回值，没给「先查 path」的前置。
- **建议修法**：
  - 新增 `Collection.notes_index_path`、`Collection.notes_index_exists()`（与 `index_exists` 同写法）、`Collection.notes_db_if_exists`（文件不存在返回 `None`，**不**构造 `CollectionDB`）。
  - `notes_index_status()` 第一步 `notes_index_exists()`，为假直接 `missing`；所有 `index=notes` 的入口（search/stats/notes CRUD/reindex/outline）都先过这一步。
  - Phase 6 自检用文件存在 + 只读连接（`file:...?mode=ro`），不 touch 可写连接。
  - §9.1 增加用例：删掉 `notes.sqlite` 后调 `target=notes`/`summary`/`GET /notes`，断言返回 `notes_index_missing`、`summary.index_status` 仍 ok、且**不会重新生成** notes.sqlite。

### P0-4 门禁粒度与「迁移完成」判据没有收口：`format_version` 不是死锁，但是单向门

- **位置**：plan §3.6 D6、§5.2 状态机、§5.3 Phase 3（「删旧行前把 store format_version 写为 2」）、Phase 5（`notes_split` + `split_state='ready'` + `state='split'` 三处写）、§5.4 降级。
- **先回答 lead 的问题**：`format_version` 在 Phase 3 提前升级**不会让新代码死锁**——新代码接受 1/2 且能识别 `cleanup`/`rebuild` 并继续，Phase 4 失败也能重跑。真正的风险有三条：
  1. **粒度错**：`format_version` 是 store 级（`store.py:23` 定义、`_new_store_meta` 313-329 在 316 写入默认值、唯一更新入口是 `Store.write_meta()` 416-418），而迁移是 collection 级。任一 collection 拆完写 2，同一 store 里**尚未迁移**的 collection 也对旧版关闭——这是 plan 接受的取舍，但 §11 风险表没有量化「旧版原本还能用 B 的资料检索」。
  2. **单向门**：一旦写 2，唯一的回退路径是 `scripts/notes_split.py downgrade`，而 `scripts/` 下**现在没有这个脚本**（§10.2 才把它列为 M1 交付物）。若新构建有问题、用户要回退，门已经关了。
  3. **回滚语义不清**：§5.4 说「从 md + sidecar 重建回 index.sqlite」，但 sidecar 只存 doc/note 字段（§5.3 Phase 1），**不含 chunk/vec**；重建后笔记向量全丢，需要重算 embedding（要 key、要钱）。downgrade 若只把 store 写回 1，同一 store 里已拆的 collection 对旧版会**静默少数据**（旧版 index.sqlite 没有笔记，却不会报错）。
- **三处状态没有权威源**：`collection.json.index_layout.state`、`index.sqlite.meta.notes_split`、`notes.sqlite.meta.split_state` 由 Phase 5 顺序写入，plan §5.2 只给了 5 个状态和「恢复动作」，没有给「读到不一致组合时以谁为准」的矩阵。典型窗口：`os.replace` 成功但 collection.json 还没写 → `state=building` + notes.sqlite 已换新；Phase 5 写到一半 → `notes_split=1` + `split_state=ready` + `state=cleanup`。前者按 §5.2 会「删除 tmp、重来」（tmp 已不存在，重跑 Phase 1 再 replace，幂等，尚可）；后者若按 `state` 判就会重跑 Phase 5，尚可；但若按 `split_state` 判「已 finish」而跳过补 `notes_split`，Phase 6 自检又用 `notes_split` 判失败 → 进 rebuild，**把好好的 notes 库重建一遍**。
- **证据**：`store.py:23`、`store.py:316`、`store.py:393-402`、`store.py:416-418`、`store.py:531`（collection.json 也有 `format_version`，但全仓无读者）；`tests/e2e.py:204` `assert meta.get("format_version") == 1`（新 store 硬断言，M5 必须改）；plan §5.2/§5.3/§5.4 原文。
- **建议修法**（M1 动 `store.py` 之前必须定）：
  - 门禁改为 **collection 级**：`collection.json.format_version` 已有字段（`store.py:531`），`Store.open` 遍历 collections 取 max（或保留 store 级，但写入点移到 **Phase 5 完成之后**，Phase 3 只写 collection 级 `index_layout.state`）。
  - 指定**唯一权威源**为 `collection.json.index_layout`（它是原子写，plan 已引 `atomic_write_json`），两库 meta 只做「便于自检」的降级副本；启动自检以 collection.json 为准，meta 不一致时**只补写 meta**，不触发 rebuild。
  - 给出 4 元组 `(state, tmp_exists, index_note_rows, notes_split_state)` 的完整动作表，逐组合写「继续/重跑/补旗/rebuild」，不要只写 5 个状态名。
  - downgrade 支持**逐 collection**；文档写明会丢 chunk/vec、需要重算向量，并在 `scripts/notes_split.py` 落地前**禁止自动迁移**（或把脚本作为 Phase 0 的前置条件）。

---

## P1 应修

### P1-1 Phase 1 的「逐 note 一事务」没有定义 tmp 的重跑语义
- **位置**：§5.3 Phase 1、§5.4「重跑幂等」。
- **问题**：Phase 1 逐 note 提交，失败后 tmp 里是部分笔记；Phase 2 的计数校验必然失败并回到 Phase 1。此时是丢弃 tmp 重建，还是续传？若续传且用裸 `INSERT`，主键冲突；若用 `INSERT OR REPLACE`，需要同时清掉旧 chunk（触发器不删 chunk，`chunk.doc_id` 级联只在 DELETE doc 时生效）。plan 没写。
- **建议**：Phase 1 开头 `os.remove(tmp)` + 删 `tmp-wal/-shm` 重建（最简单），或每 note 用「先 `DELETE FROM doc WHERE doc_id=?` 再插入」实现可重入；§9.1 的「迁移幂等」用例写明断言：连跑两次，`counts()`、`chunk id` 集合、`vec.model` 集合、notes.sqlite 的 `mtime`（或内容 sha）不变。

### P1-2 Phase 2 的校验口径要写死（sha 的 body 口径、`note_vecs` 的 SQL）
- **位置**：§5.3 Phase 0 基线（`note_vecs`）、Phase 2 校验 2「`sha256(md body) == new_doc.sha256 == old_doc.sha256`」、校验 1「vec 数等于旧 note vec 数」。
- **问题**：
  1. `doc.sha256` 对笔记是 `util.sha256_text(body)`（`notes.py:124`，其中 `body` 是**去掉 frontmatter 之后**的 markdown 正文，见 `create_note` 的 `_file_text(meta, body)` 与 `_index_note(body)`）。迁移脚本从 md 读回时必须用 `frontmatter.parse_note()` 的 body，且与 `_index_note` 收到的字符串逐字节一致（含/不含结尾换行都有影响），否则校验永远不过。plan 只写「md body」，口径不够。
  2. `note_vecs` 怎么数没给：`db.counts()` 返回 `(source_docs, note_docs, chunks)` 不含按 kind 的 vec 数（`db.py:476-489`），`vector_stats()` 是全库（`db.py:491-541`）。需要 `SELECT COUNT(*) FROM vec JOIN chunk c ON c.id=vec.chunk_id JOIN doc d ON d.doc_id=c.doc_id WHERE d.kind='note'`。
  3. 原库可能本来就有「有 chunk 无 vec」的笔记（关键词模式建库），Phase 2 用 `vec 行数相等` 会过，但用「每个 chunk 都有 vec」会失败；plan 的措辞介于两者之间。
- **建议**：Phase 0 用四条 SQL 明确基线（`source_docs/source_chunks/note_docs/note_chunks/note_vecs`），写进 sidecar；Phase 2 断言「旧 vec 的 chunk_id 集合 ⊆ 新 vec 的 chunk_id 集合」且「两边 model 集合相等」，不要求等号覆盖全部 chunk；校验 body 时给出确切函数调用（`frontmatter.parse_note(text)["body"]`）。

### P1-3 `schema_version=2` 是假标记：无读者，且每次打开被覆盖回 1
- **位置**：§5.3 Phase 1（`meta.schema_version=2`）。
- **证据**：`server/kb/db.py:274` 在 `_create_schema()` 末尾**无条件** `_meta_set(conn, "schema_version", str(SCHEMA_VERSION))`，`SCHEMA_VERSION = 1`（`db.py:18`）。`grep -rn schema_version server/ tests/ scripts/` 除这一行（与 .pyc）**零命中**：没有读取方。
- **问题**：Phase 1 写 2 → 下一次任何连接（`_borrow` → `_ensure_schema`）就改回 1。若实现者按 plan 写「自检 `meta.schema_version == 2`」，该检查永远失败；若没人检查，这字段就是噪音，还会误导后来的迁移。
- **建议**：删掉这条，用 `meta.role='notes'` + `split_state` + `chunk_id_base` 三个自描述字段；若确实要为将来 D2 加列预留版本，则把 `SCHEMA_VERSION` 改为按 `role` 分（notes 库 2、source 库 1），`_create_schema` 不再强制覆写，并让 `_meta_get("role")` 先于版本决定——plan 里补这段逻辑，否则不要写。

### P1-4 状态三写的崩溃窗口缺一张动作表
- **位置**：§5.2、§5.3 Phase 3/4/5、§5.4。
- **问题**：`os.replace` / collection.json / `notes_split` / `split_state` 四次写不是原子的，plan 只对「Phase 3 后 Phase 4 前」「Phase 4 删到一半」「Phase 5 前」给了三句话，覆盖不到：replace 成功但 json 未写、json 写成功但 `notes_split` 未写、`notes_split` 写成功但 `split_state` 未写、以及 Phase 4 COMMIT 成功但悬空检查未跑。
- **建议**：在 §5.2 补一张表，行是 `(state, tmp 存在, index note 行数, split_state)`，列是「继续/重跑/补旗/rebuild」；每个单元给一句可执行命令（如「index note=0 且 split_state=ready → 只补 `notes_split=1` 与 `state='split'`」）。这张表同时也是 `scripts/notes_split.py` 的 `--resume` 规格。

### P1-5 `keep_notes` 在「资料 lane 为空 / 比值为 0」时会误杀或抛异常
- **位置**：§6.3「`keep_notes = note_best_score >= NOTE_GATE * source_best_score`」。
- **问题**：资料库为空（新建 collection 只写笔记）或资料 lane 一条没召回时，`source_best_score` 不存在。写成 `max([])` 直接 `ValueError`；写成 0 则全部保留（又违背「配额」的本意）；写成 `None` 判断则要额外分支。plan 只对 `mix=1` 做了例外。
- **建议**：`if not source_lane: keep = True`；`mix=0` 时压根不跑 note lane。§9.1 补用例「空资料库 + 有笔记 + target=all 默认 mix → 笔记可见且 degraded 不含 notes_vectors_missing 的误报」。

### P1-6 两 lane 模型不同时的 query 向量、rerank 尺度与归一化
- **位置**：§3.5 D4（`notes_embedding` 可不同）、§6.3「一次混合 rerank」「rerank 不可用时用 lane 内 RRF 归一」。
- **问题**：
  1. §6.2 只写 `_vector_hits` 按 lane 跑，没写笔记 lane 用 `collection.notes_embedding`（回退 `embedding`）。两模型不同时，一次 `all` 查询要 embed 两次 query；`embed_cache` 与 `vec.model` 校验要按库分别做（`vector_stats` 的 model 集合现在只有一份）。
  2. 门槛的两套阈值（rerank 的 0.5、无 rerank 的 0.6）作用在**不同尺度**：无 rerank 是 RRF（`1/(60+rank)`，0.015–0.016 量级），rerank 是模型原始分（可能是负 logits）。plan 没写 0.5 的输入是哪种，实现者很容易把 0.5 用到 RRF 上，导致「永远不通过」。
  3. 现有 `top is None` 的归一化（`search.py:581-586`）是 `score / max_score`；若 rerank 分数含负值，`-3 / -2 = 1.5`，会把负分候选抬到 >1，门槛失效。plan 把 `top_n` 从 8 放大到 24，会让更多结果带着未归一化的原始分。
- **建议**：明示 gate 的输入是「lane 内归一化到 [0,1] 的分数」还是「rerank raw」，并在 `debug`/结果里带 `score_kind`；`top is None` 归一化改为 `(s-min)/(max-min)`（或不做）；`notes_embedding` 在 `PATCH /collections` 的字段白名单里补上（见 P1-7），并规定切模型时按库分别清 vec。

### P1-7 路由切换的调用点清单没有进 plan，几个已知路径会断
- **位置**：§10.2 只按文件分派（M1 db/store/ingest、M2 search、M3 notes、M4 service/httpd/mcp/client），没有「调用点 → 新库」的清单。
- **已知缺口（均核过代码）**：
  1. `service.py:1115-1168 delete_doc`：`_find_doc` 只查 index 库 → 拆库后删笔记 404；httpd 只有 `DELETE /docs/{id}`（`httpd.py:704-711`），没有 `DELETE /notes/{id}`；客户端只有 `30-data.js:2077` 一处 DELETE。
  2. `service.py:1562-1574 get_chunk`：无 collection 时遍历所有 collection 逐个 `search.get_chunk`，拆库后每个 collection 要试两库；`get_chunk(chunk_id, index=None)` 的 `index` 解决不了「属于哪个 collection」。
  3. `service.py:1620-1645 reindex`：`known` 集合来自 `cols[0].db.list_docs()`（只有第一个 collection、只有 index 库）→ 传 note slug 会 404；且 `mode != "full"` 时禁止 docs 过滤（`service.py:1622-1624`）与 §8.1「docs 允许配 mode=vectors」**冲突**。
  4. `service.py:874-879`：改 embedding 且 `rebuild_required` 时 `mark_stale` + `DELETE FROM vec` 只清资料库；切 `notes_embedding` 或换 notes 模型后，笔记 vec 仍是旧 model/dim（`vector_stats` 会报 model_mismatch，但无清理路径）。
  5. `ingest.backfill_vectors`（`ingest.py:945-975`）：只用 `collection.db.docs_missing_vec()`（index 库）→「补算向量」静默忽略笔记；§8.1 的 `index=notes mode=vectors` 需要另一条路径或扩这个函数。
  6. `notes.py:184 mark_fresh()`：写笔记会清**资料库**的 stale 标记（plan §2.3 已列，但仅作为「修法」表，M3 的验收里没有对应测试）；`_index_note` 的 11 处 `collection.db.*` 需要逐处改成笔记库。
- **建议**：把 `notes-split-db.md` §1.3 的调用点清单（db.py 13 / store.py 6 / ingest.py 8 / notes.py 12 / search.py 9 / vector_math 4 / service.py 12 / 其他 8）收进 plan 附录，按「调用点」而不是「文件」分派验收；在 §9.1 增加「删除笔记」「补算笔记向量」「换 notes 模型」「reindex docs=[note]」四个用例。

### P1-8 客户端兼容层的前提有误：`index.js` 是白名单重建，`empty` 状态没人处理
- **证据与问题**：
  1. `index.js:792-812` `pack.collections = raw.map((c) => ({ id, name, docs, notes, index_status, vectors:{...}, ... }))` **重建对象**，白名单外字段全部丢弃。plan §8.3 写「透传」与代码不符；`indexes`、`notes_index_status`、`needs_embedding` 不加进去就丢。
  2. `40-shell.js:181-187 indexMeta` 只认 `ok/stale/missing`，plan §4.3 新增的 `empty` 会落到「索引未知」；`46-agent.js:445-455 indexDot` 同时读 `col.index_status` 与 `col.vectors.status`，若平铺 `vectors` 改成两库合计、`index_status` 收窄为资料，健康灯会先矛盾（`index_status=missing` + `vectors.count>0`）。
  3. `vectorMeta(c)`（`40-shell.js:190-217`）用 `c.chunks` 与 `c.vectors.count` 算 `count/total`、用 `c.needs_embedding` 决定文案。§4.3 若让 `chunks/vectors` 为两库合计而 `needs_embedding` 只表达资料，会出现「向量 812/859」但 `needs=false`（笔记向量缺失不显示），或反之。§4.3 需要写死「`vectorMeta` 消费哪组字段」，或让 UI 改读 `indexes.sources.vectors`。
  4. plan §8.3 说「30-data.js:4190-4225 搜索 Tabs 已有全部/资料/笔记，改为传 target」——**该逻辑已在**：`runSearch(term,targetValue)` 在 `30-data.js:4088`，请求在 4104 已带 `target: targetValue || 'all'`，Tabs 在 4222-4230 且 `changeTarget` 会重跑。真正要改的是「结果 Tag 加 `index`」，不是「传 target」。
  5. `30-data.js:1826-1836` 的 `counts` 已按 `d.kind==='note'` 分开，`2359-2360` 用 `counts.sources`/`counts.notes` 渲染「N 份资料 · N 条笔记」。`/docs` 收窄为 source 后 `counts.notes` 恒 0，「· N 条笔记」chip 会消失——plan 没提这一处，需改成读 `summary.indexes.notes`。
- **建议**：`index.js` 改为整体展开 `...c` 再覆盖；`indexMeta` 加 `empty`；`vectorMeta` 优先读 `indexes.sources.vectors` 并回退旧键；§8.3 更正「Tabs 已传 target」的事实、补「笔记 chip 来源改 summary」；§9.1 UI 用例补 `empty`、`notes missing`、`/docs 只剩资料时笔记 chip 仍显示` 三态。

### P1-9 `sections` / MCP 的兼容层没有定义，缺库会被转成 `no_match`
- **位置**：§8.1「`results` 字段兼容，新增 `index` 与可选 `sections`」、§8.2 MCP。
- **问题**：
  1. `_envelope`（`search.py:598-615`）只拼 `results`；加 `sections` 要同时改 `_envelope` 与 `service.search` 的校验层，否则 httpd/MCP 的 schema 会丢。plan 标「可选」但没给结构（`{sources:[...], notes:[...]}` 还是 `[{index,count}]`），客户端也不消费。
  2. `mcp_server.py:867/898/942` 在空结果/异常时统一转 `no_match`；`target=notes` 缺库会被转成「没有结果」，与 `notes_index_missing` 语义冲突（MCP 看不到 degraded）。
  3. §8.2 写「`kb_search` schema 不动」又「新增 mix/type/tag」，措辞自相矛盾（只增可选参数是兼容的，但确实改了 schema）。
- **建议**：`sections` 定成 `{sources:[chunk_id...], notes:[chunk_id...]}`（或两 lane 的 `{id, score, index}` 列表），P0 只做 `results[].index`；MCP 对 `notes_index_missing` 返回 `{error:{code,message}}` 而不是 `no_match`；把「schema 不动」改成「只增可选参数，旧客户端不受影响」。

### P1-10 `target` 单库时 §6.3 的配额 / 门槛 / `k<4` 规则边界没写清
- **位置**：§6.1 路由表、§6.3（标题是「`all` 的融合」，规则只该作用于 `all`）、§8.2 `kb_notes_search`（强制 `target=notes`、默认 k=6）。
- **问题**：
  1. §6.3 标题已限定 `all`，但 `lane_candidates`/路由表没有写「`target=notes` 时 `q_note=k`、跳过 `k<4 → 0`、跳过 `mix`」。§6.3 后文只有一句「需要笔记请显式 `target=notes`」，是暗示而不是规格。若实现者把公式套到单库，`kb_notes_search(k=3)` 会返回 0 条。
  2. `mix = clamp(query.mix or collection.search_mix_notes or 0.25, 0, 1)`：`or` 会把显式的 `mix=0` 当成「没传」→ 落 0.25。该表达式在 plan 里写出来了，容易被照抄；`mix=0` 是「只要资料」的合法值。
  3. `q_note = floor(k*mix)` 在 `k` 大且 `mix` 高时会超过 `NOTE_POOL=8`（k=32、mix=0.5 → 16），plan 没写 pool 随 `q_note` 扩容（`notes-split-search.md` §3.3 建议 `min(24, max(8, q_note+2))`）。
- **建议**：在 §6.1 表里加一列「配额/门槛是否生效」：`sources`/`notes` = 否，`all` = 是；`mix` 用 `mix if mix is not None else ...`；`note_pool = min(24, max(NOTE_POOL, q_note + 2))`；§9.1 增加 `target=notes&k=1/3/6`、`target=all&mix=0/0.25/1&k=24` 的组合断言。

### P1-11 quota：`notes.sqlite` 不计入 `/storage`，缓存也永不清理
- **证据**：`quota.py:14-23` 的 `CATEGORIES` 只有 `"index": "index.sqlite*"`；`_index_files()`（57-60）只返回 `collection.index_path` ± wal/shm；`usage()`（79-100）据此算 `/storage`。`prune()`（248-252）只对 `collection.db` 调 `embed_cache_prune`。
- **问题**：拆库后每个 collection 多一个 `notes.sqlite`（可能还有 -wal），`/storage` 与 `total` 偏小；notes 库的 `embed_cache` 只增不减。§11 风险表没有这条。`_PROTECTED_NAMES` 也只保护 index 三件套。
- **建议**：`CATEGORIES["index"]` 改为 `("index.sqlite*", "notes.sqlite*")` 或新增 `notes` 类；`_index_files` 返回两库；`prune` 对两库都跑 `embed_cache_prune`；`_PROTECTED_NAMES` 加 `notes.sqlite` 系列。

### P1-12 D2 的「note 扩列 + 复用 chunk」撑不到 P1 head chunk，P2 claim 还要再 ALTER
- **位置**：§3.3 D2（只给 `note` 加 6 列）、§6.5 P1「head chunk：`text = title + "\n" + (tldr or "")`、`heading=NULL`、`role='head'`」、§7.3 P2 claim。
- **问题**：
  1. `chunk` 表没有 `role`/`embed_text` 列（列见 `db.py:182-191`：`id/doc_id/page/heading/char_start/char_end/text/hash`）。head chunk 要 `role='head'`、embedding 用 `embed_text`（`chunk.text` 仍存原文供 snippet），这两项在 D2 的 schema 里无处安放——**P1 落地时必须再 ALTER chunk**。plan §3.3 的「不新建表」结论仍可成立，但「P0 一次加列就够」不成立。
  2. Phase 2 校验 2 的 `每个 chunk.text == body[char_start:char_end]` 对 head chunk 直接失败（head text 不是正文切片，`char_start/char_end` 也无意义）。若 P1 在迁移**之后**加 head chunk，这条不变式不影响迁移；但 plan 把 head chunk 写成「P1 增强」，没有说明它与 Phase 2 不变式、`_index_note` 的 chunk 生成、`get_chunk` 的 snippet 展示如何共存。
  3. P2 claim 需要 `body_sha/claims_sha/projection_rev/claim_error`（model 调研 §3.5 的 `note_index` 列），D2 的 6 列没有；P2 还要 `claim_vec` 与「claim 块在切块前剔除」的偏移映射，这些都不是「note 加 6 列」能覆盖的。
- **建议**：D2 保留「不建平行表」，但在 §3.3 明确**后续 ALTER 轮次**：
  - P0：note 6 列（去掉 `status` 与 `get_note` 的 `status=error` 冲突，见 P1-13）；
  - P1：`chunk` 加 `role TEXT`、`chunk.embed_text TEXT`（或 `note.head_text`），并把 Phase 2 不变式改成「`role='body'` 时 `text == body[char_start:char_end]`」；
  - P2：`note` 再加 `body_sha/claims_sha/projection_rev/claim_error` + `claim`/`claim_vec` 表。
  这样 D2 的「一次设计、分轮加列」才自洽。

### P1-13 `note.status` 与 `get_note` 现有的 `status="error"` 撞车
- **证据**：`notes.py:310-335 get_note` 在 md 读取失败时返回 `payload["status"]="error"`（带 `error.code/message`）；`30-data.js` 的笔记详情按 `status==='error'` 展示错误态。
- **问题**：plan §7.1 把 `status` 用作生命周期（active/open/conjecture/refuted/superseded/archived），§6.5 默认过滤 `status in ('active','open','conjecture')`。两者共用同一个 key：读盘失败的笔记会被默认过滤掉，客户端也无法区分「读盘失败」和「状态=error」。
- **建议**：读盘失败改用 `payload["read_error"]`（或只留顶层 `error`）；`note.status` 只放生命周期；`notes.py` 的 UPSERT 显式写默认值，不依赖列默认；迁移脚本对缺列旧行回填 `'active'`（列默认已够，但 UPDATE 一次更稳）。

---

## P2 可选

### P2-1 rerank `top_n=len(documents)` 会改所有既有集合的排序与 golden
- **证据**：`search.py:556` 现为 `min(max(k, RERANK_TOPN), RERANK_POOL, len(documents))`；`tests/golden/queries.jsonl` + `tests/eval_search.py` 用 `k=8`、40 条靶查询、keyword+hybrid 两模式算 recall@8/MRR@8。
- **问题**：`target=all` 把 `top_n` 放到 24 后，9–24 名候选也参与 rerank，排序与分数会变；`target=sources` 与旧的单池查询（默认 8）也会变，golden 阈值要重定。plan §9.1 只说「改 golden」，没说分组。
- **建议**：`target != all` 时保持 `min(max(k,8), len)`；`all` 时 `top_n=len(documents)`；golden 按 `target` 分两组、记录新旧 MRR 差异。

### P2-2 `_vector_hits_python` 回退路径没有 mask
- **证据**：`search.py:297-312` 全表 `vec_rows(dim)` 逐行点积，**无任何过滤**；`_vector_hits` 只在主路径用 numpy（`315-346`）。
- **问题**：即使 `top_hits` 实现了 `allowed_ids`，numpy 缺失/异常时 `line/type/tag` 仍会击穿——红线的「line 不击穿」在降级模式下不成立。
- **建议**：`allowed_ids` 也传进回退函数；或回退路径遇到带过滤的查询直接标 `degraded` 并拒绝（宁可不返回，不要返回错误 lane 的结果）。

### P2-3 `doc_ids_for_filter` 不存在，doc→chunk 的展开缺失
- **位置**：§6.2 `db.doc_ids_for_filter(line, note_type, tag)` → 向量 mask。
- **问题**：`top_hits` 的 mask 作用在**chunk id**（`vec_rows` 返回 `chunk_id`，`vector_math.py:64-83`），`doc_ids_for_filter` 若只返回 doc id，还需 `SELECT id FROM chunk WHERE doc_id IN (...)` 展开；plan 没写在哪一层做，也没说展开取全部 chunk 还是只取关键词命中的。另：该方法目前在 `db.py` 中不存在，plan 没有标「新增」。
- **建议**：明确 `doc_ids_for_filter` 返回 doc id，`chunk_ids_for_filter` 再展开（同一事务/连接），mask 用 chunk id 集合；§9.1 加一条「notes lane + tag 过滤 + 无 numpy」的组合用例。

### P2-4 trigram 状态按 lane 取
- **证据**：`search.py:458-460` 的 `trigram_ok` 来自 `collection.db`（index 库）；`_run_match` 用 `collection.db.connection()`。`db._create_schema` 对每个库建 `chunk_trgm`，失败置 `trigram_ok=False` 并写 `meta.trigram='0'`（`db.py:245-273`）。
- **问题**：两库同进程、同 SQLite 编译选项，实际很少分叉；但若 notes 库建表时失败，`target=notes` 会访问不存在的 `chunk_trgm`，异常被吞成空列表（`_run_match` 的 `except`），静默只走向量。
- **建议**：`_run_match` 按 lane 的 `db.trigram_ok` 判断，并在 degraded 里显式 `notes_fts_unavailable`。

### P2-5 chunk id 的实现细节（BASE 本身安全，边角要注意）
- **验证结论**：`BASE=1<<40=1,099,511,627,776` 远小于 `2^53`，JSON/Python/JS 都不会丢精度；FTS5/trgm 的 `content_rowid='id'` 用 64 位 rowid，`BASE+id` 无溢出风险。这条 plan 是对的，不必再论证。
- **仍需补**：
  1. `insert_chunks`（`db.py:651-677`）不写 id，靠 rowid；笔记库要显式分配时，建议**无条件** `new_id = max(BASE, COALESCE(MAX(id),0)+1)`，不要依赖 `meta.chunk_id_base`（该 meta 只在 Phase 1 写，rebuild/手工建库时可能缺，缺了就从 1 开始，`get_chunk` 会把笔记 chunk 判给资料库）。
  2. 资料库要断言 `id < BASE`（`§9.3` 只写了「两库不相交且笔记 ≥ BASE」，没写资料侧上界）；可在 `insert_chunks` 加 `assert`/`CHECK`，或在 `§9.3` 补一条不变式。
  3. `os.replace` 后要删 `notes.sqlite.tmp-wal`/`-shm`：SQLite 打开同名库时会尝试恢复同名 WAL，残留文件在后续「重建 tmp」时可能把旧页恢复进新库。
  4. `chunk_page` 索引（`db.py:193`）对 note（`page=NULL`）无意义但无害，不必动。

### P2-6 `frontmatter.NOTE_ORDER` 没给新字段的插入位置
- **证据**：`frontmatter.py:23-34` 固定顺序 `id,title,collection,line,type,tags,sources,created,updated,rev`；`render_block`（213-225）按该顺序输出，未知 key 追加末尾。
- **问题**：新增 6 字段若不写进 `NOTE_ORDER`，md 里的字段顺序会随创建方式漂移，round-trip/golden 测试会抖。
- **建议**：在 §7.1 给出完整 order 元组（建议 `tldr/status/valid_from/valid_to/superseded_by/confidence` 放在 `tags` 之后、`created` 之前）。

### P2-7 `get_chunk` 的 collection 解析成本
- **问题**：`service.py:1562-1574` 无 collection 时遍历所有 collection；拆库后每个 collection 要试两库，且 `chunk_id>=BASE` 只能判断「是笔记」，不能判断属于哪个 collection（BASE 是全局常量）。
- **建议**：遍历顺序固定「先资料后笔记」，命中即返回；result 里带 `collection`，MCP 客户端可显式传；或在 plan 里承认这是 O(collections) 的已知成本。

### P2-8 测试矩阵缺的具体项
§9.1 的 16 行覆盖了大部分红线，但缺：
- P0-1：Phase 3 前后 `kill -9`，断言 notes.sqlite 行数完整、无 `*-wal` 残留；
- P0-2：迁移中 `POST /notes` 的行为（拒绝 or 补写），不能只测「迁移后」；
- P0-3：删掉 `notes.sqlite` 后调 search/summary/notes CRUD，断言不生成文件（见 P0-3）；
- P0-4：`format_version` 新旧二进制互操作（旧版打开 v2 store 报什么错、v1 是否可开）；
- P1-10：`target=notes&k=1/3/6`、`target=all&mix=0/0.25/1&k=24`；
- P1-6：`notes_embedding` 与 `embedding` 不同模型时的查询与重建；
- P2-2：`_vector_hits_python` 降级下的 line 过滤；
- `index.js` 白名单字段的 CLI 断言（现有 e2e 只查 daemon HTTP，不查 `pack.collections`）。

---

## 事实核查（plan 引用 vs HEAD）

| plan 位置 | 实际 | 结论 |
|---|---|---|
| §3.6「旧版本门禁 `store.py:390-405`」 | 检查在 `store.py:393-402`（`version > FORMAT_VERSION` 在 399） | 偏移 6 行，语义无误 |
| §2.3「rerank 不看 `enabled`，`search.py:550`」 | `search.py:550` | 准确 |
| §2.3「`top_n` 截断，`search.py:556`」 | `search.py:556` | 准确 |
| §2.3「笔记无 key 不 embed，`notes.py:185-190`、`search.py:499-500`」 | `notes.py:185-190` 是正确证据；`search.py:499-500` 只是「hits 为空标 no-embedding」 | 前一处准确；建议删 `search.py:499-500` 这个引用 |
| §2.3「`mark_fresh` 清资料 stale，`store.py:192-211`」 | 192-201 是 `mark_stale`，203-211 是 `mark_fresh` | 引用跨两函数，建议写 203-211 |
| §2.3「缓存 key `vector_math.py:47-61`」 | 准确 | — |
| §2.3「标题不进 FTS/向量 `chunking.build_note_chunks` 只切正文，`chunking.py:269-295`」 | 该段确为 `build_note_chunks`，只切正文，标题不进 `chunk.text` | 准确（针对笔记） |
| §3.4「`db.insert_chunks` 显式分配 `max(chunk_id_base, MAX(id)+1)`」 | `db.py:651-677` 无 id 参数 | 需新增参数/新函数，plan 未标「新增」 |
| §5.3「`schema_version=2`」 | `db.py:274` 每次打开覆写为 `SCHEMA_VERSION=1`，且全仓无读者 | **计划事实错误**（见 P1-3） |
| §5.3「`vec_rows` 见 `db.py:709-718`」 | 709-719 | 准确 |
| §6.2「`db.doc_ids_for_filter`」 | 不存在 | 需新建（见 P2-3） |
| §6.2「`top_hits(db, ...)`」 | 现签名 `(collection, ...)`，且依赖 `collection.index_path`/`collection.db`（`vector_math.py:39-83`） | 签名变更范围被低估，`_signature/_load_matrix` 要一起改 |
| §8.3「`index.js:792-812` 透传」 | 白名单重建 | **事实错误**（见 P1-8） |
| §8.3「`30-data.js:4190-4225` Tabs 改为传 target」 | 4088/4104 已传 target，Tabs 4222-4230 已有三态 | **把已实现写成待改** |
| §8.3「`30-data.js:1735-1772` 资料页只数 source」 | 1735-1772 是向量覆盖；按 kind 计数在 1826-1836 | 行号错位，且逻辑已存在 |
| §8.2「`mcp_server.py:3796/3806`」 | 计数断言在 3806；3796 附近是 tools 列表 | 基本准确 |
| §8.2「`tests/mcp_selftest.py:533` `_call(14,"kb_stats")`」 | 准确 | — |
| §8.2「`tests/jobs_quota.py:386-441` vector_stats 精确断言」 | 准确 | — |
| §2.3 未列的相邻缺陷 | `search.py:561-568` 调 `provider.rerank(...)` **不传 model** → `collection.rerank.model` 永远被忽略 | 建议补进 §2.3（改一行的事） |

---

## 直接回答 lead 的四个聚焦问题

1. **`format_version` 在 Phase 3 提前升级会死锁吗？** 新代码不会（接受 2、能续跑 `cleanup`）；但它是**单向门**：旧版从此打不开整个 store，唯一的回退脚本还不存在（§10.2 才交付），且回退会丢向量（sidecar 无 chunk/vec）。根因是 store 级门禁与 collection 级迁移不对称。见 P0-4。
2. **commit 点够原子吗？** 三处不原子：`os.replace` 本身原子但 WAL 未 checkpoint（P0-1）；`format_version` 与 collection.json/两库 meta 四次写不原子（P0-4/P1-4）；Phase 4 的 DELETE 单事务原子，但「删完 + 写 flag」跨库不原子（P1-4）。
3. **`notes_split` / `index_layout` 双写会不一致吗？** 会，而且是**三写**（另有 notes 库 `split_state`）。plan 没给权威源，典型组合会误判 rebuild（P0-4 给了动作表示例）。
4. **D2 兼容 P1/P2 吗？** 不建平行表的结论可以保留，但「note 加 6 列」撑不到 P1：head chunk 需要 `chunk.role`/`embed_text`，且与 Phase 2 的 `text == body[char_start:char_end]` 不变式冲突；P2 claim 还需要 `body_sha/claims_sha/projection_rev/claim_error`。建议改成「分轮 ALTER」并写进 §3.3。见 P1-12。

---

## 建议的修订顺序

1. **P0-4 先拍板**（门禁粒度 + 状态权威源）：它决定 M1 的 `store.py`/迁移脚本怎么写，返工成本最高。
2. **P0-1 + P0-2** 落进 §5.3 的 Phase 3 步骤与「迁移期写规则」；`scripts/notes_split.py` 按 P1-1/P1-4 的幂等与动作表实现。
3. **P0-3** 加 `notes_index_exists`/`open_existing` 与「先查文件」约定，删掉 `schema_version=2`（P1-3）。
4. **P1-7** 把调研 §1.3 的调用点清单并入 §10.2，逐条给验收。
5. **P1-8/P1-9** 修正客户端与 MCP 的兼容层前提（`index.js` 白名单、`empty`、`notes_index_missing`）。
6. 其余 P1/P2 在对应里程碑开工前补，不必阻塞 M1。

**是否可进入实施**：P0 四条修完后可以；其中 P0-4 需要 lead 拍板（collection 级门禁 vs store 级 + Phase 5 写入），其余三条是把规格写死。P1 里 P1-5/P1-6/P1-10 会直接影响 `all` 的行为，建议与 M2 同步定稿；P1-12 影响 D2 的 schema 演进，建议在 M1 动 `db.py` 前定。
