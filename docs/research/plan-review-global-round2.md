# 全局笔记 plan v3 复核（第二轮）

复核对象：`docs/PLAN-GLOBAL-NOTES-2026-11-30.md`（v3，815 行，proposal）
对照：`docs/research/plan-review-global.md`（第一轮 5 个 P0 + 26 个 P1）、真实代码。

只写复核，不改代码；行号以 v3 为准。

---

## 0. 结论

**可进 M0 原型；不能直接进 M1。**

5 个 P0 里 4 个已在规格层闭合（P0-1、P0-3、P0-4、P0-5），**P0-2 只闭合了「新代码 ↔ 新代码」这一半**：
`migrate.lock` 只能约束认识它的进程，旧版 daemon 不知道这把锁，升级窗口仍可静默丢笔记。
另外 v3 自己引入 1 个数据安全 P0：`repair` 对 `db_only` residue 的删除/移目录语义会吃掉唯一副本。

| P0 | 状态 | 关键依据 |
|---|---|---|
| P0-1 删除集=导入集 | ✅ 闭合（残余 2 条转 P1-3/P1-4） | v3 §7.2 A2/C6/E2/E7、§7.1 `restore`、R1 |
| P0-2 跨进程互斥 | ⚠️ 半闭合 → 新 P0-A | §7.2 A1（416 行）、§7.4、T23 |
| P0-3 删笔记链路 | ✅ 闭合 | §6.1 `DELETE /notes/{id}` + 路由顺序、M1 `delete_note`、§6.1 `delete_doc` 分流、T21、R16 |
| P0-4 gate 恒真 | ✅ 闭合 | §5.2（257-261 行）raw 分 + ≤0 跳过 + 无 rerank 交错、T3 |
| P0-5 向量参数化 | ✅ 闭合（残余 allowed_ids 来源转 P1-9） | §5.3（276-278 行）、M2、T22 |

---

## 1. 逐条确认（只写证据与断言位置）

### P0-1 ✅ 删除集 = 导入集

- Phase A 同时记 `db_note_ids/md_ids`，`db_only` 非空默认中止：§7.2 A2（421-422 行）。
- 备份写入 `db_only/<note_id>.json`（`--force-skip-missing` 时）：§7.2 A3（427 行）。
- Phase C 第 6 条做集合相等：§7.2 C6（461 行）。
- Phase E 只删 `copied_ids`、每批 900：§7.2 E2（479 行）；E7 仅在 `db_only` 为空时移 notes 目录（487 行）。
- `restore --from`：§7.1（399、409 行）；T14 含「删一条 md 后迁移必须失败」：662 行。

残余：`copied_ids` 的**映射粒度**没写（P1-3）；`restore` 的重建方法不可执行（P1-4）。

### P0-2 ⚠️ 只闭合一半

- 已覆盖：`fcntl.flock` 文件锁 + pid（§7.2 A1，416 行）；daemon 写入口非阻塞试锁并持到事务结束、失败 503（§7.4，515-517 行）；自动迁移在 butlerd 就绪前（§7.4，513 行）；T23（671 行）。
- **未覆盖**：旧版 daemon（v1 代码）不认识 `migrate.lock`，也不会返回 503。用户「先跑 CLI 迁移、后重启 daemon」或「升级后 daemon 未重启」时，旧 daemon 在 Phase B→E 之间写 `<collection>/notes/` 与 collection DB，Phase E 按 `copied_ids` 不会删新笔记行（这点比 v2 好），但 E7 会把整个 `<collection>/notes/` 移进 trash——新笔记的 md 被带走，collection DB 行仍在，用户看到笔记消失。→ 新 P0-A。

### P0-3 ✅ 删除链路

- `notes.delete_note`：先 md 移 trash、再删全局行（M1，719 行；§6.1 310 行）。
- `DELETE /notes/{id}` 与 `/notes/search` 先于 `/notes/{id}`（§6.1，311-313 行）。
- 旧 `DELETE /docs/{id}` 先查全局 notes、命中转 `notes.delete_note`（§6.1，356 行）。
- T21 断言 doc/note/chunk/vec 全无、md 在 trash、`rebuild` 不复活（669 行）。
- 残余：trash 目录命名/清理策略未定义（P2，可沿用 `.kb-butler/trash/notes-deleted-<ts>/`）。

### P0-4 ✅ gate 不再恒真

- gate 只在 rerank 成功时启用、用 raw 分：`note_best_raw >= 0.5 * source_best_raw`；任一 ≤0 关闭并写 `debug.gate.skipped`（§5.2，257-259 行）。
- 无 rerank 不比较分数，按 `q_note` 配额 + lane rank 交错（§5.2，260-262 行）。
- 「各 lane 各自 min-max」已移除；残留的「联合 min-max」只用于**排序**，不用于 gate（R7，767 行）。
- T3 断言有 rerank 时无关笔记被挡（654 行）。

残余：`target=all` 的「一次混合 rerank」与 `notes_rerank` 允许不同模型冲突（P1-7）；交错序列只给了示意（P1-8）。

### P0-5 ✅ 向量层参数化

- 签名：`top_hits(db, index_path, query_vec, dim, limit, allowed_ids=None)`、`_load_matrix(db, dim)`、`_signature(store_root, index_path, dim, role)`（§5.3，276-278 行）。
- `Lane(db, index_path, embed_cfg, role)`、`Store.notes_db`；关键词 `_run_match/_run_like` 改收 `lane.db`（§5.3，279 行）。
- 缓存 key 含 `role`；T22 用两库不同 dim/model 做红线（670 行）。
- 残余：`allowed_ids` 从哪张表算出来（line/type/tag/status → chunk ids）没有 API（P1-9）。

---

## 2. 新 P0（v3 引入）

### P0-A `migrate.lock` 对旧版 daemon 无效（静默丢笔记窗口）

- **位置**：§7.2 A1（414-416 行）、§7.4（513-521 行）、§7.3 最后一行「迁移中 daemon 写笔记 → 被 migrate.lock 挡住」（510 行）、T23（671 行）。
- **问题**：锁只在**新代码**里被 acquire/try。旧版 daemon 仍在运行时：
  1. 它不持有 `migrate.lock`，CLI 能拿到锁并开始迁移；
  2. 它继续把新笔记写进 `<collection>/notes/` 与 collection `doc/note/chunk`；
  3. Phase B 快照之后写的笔记不会被导入，Phase E2 也不会删它的行（只剩 residue，`verify` 会红），但 **E7 会把整个 `<collection>/notes/` 移进 trash**；
  4. 用户侧表现：新笔记从列表消失，md 在 trash，`repair` 的语义又可能把行清掉（见 P0-B）。
  旧 daemon 的连接还会让 Phase E 的 `wal_checkpoint(TRUNCATE)` 长期 busy（v3 已允许记 degraded，但 mtime 状态会更乱）。
- **证据**：`server/kb/store.py:59`、`101-102`（进程内 RLock）；`server/butlerd.py:140-165` 只有 daemon 单实例 flock，**v1 代码不读 `.kb-butler/migrate.lock`**；v3 416 行只写「拿不到就退出」，没有「探测旧 daemon」；T23 只测新 daemon 与新 CLI。
- **修法**（写进 §7.2 A0 与 §7.4）：
  1. 迁移开始前探测 daemon：`butlerd` 的 runtime flock / `runtime/butlerd.json` pid + socket；store 为 v1 且 daemon 存活 → 默认拒绝，输出「请先停止知识管家再迁移」（`--force-while-running` 才能继续，且只允许 v1→v1 的只读审计）。
  2. 文档写死升级协议：停 daemon → 换二进制 → 启动（daemon 自己持 `migrate.lock` 自动迁移）。CLI 只作为「daemon 已停」的备用路径。
  3. T23 加一条：旧版 daemon 运行中执行 `migrate --apply` 必须拒绝；E7 移目录前再断言「本轮没有未导入 md」。

### P0-B `repair` 会删掉/移走 `db_only` 的唯一副本

- **位置**：§7.1 `repair`（410 行「清理资料库里残留的 note 行」）、§7.3 恢复列（505-507 行「repair 清理残留 / repair 继续删 / repair 移到 trash」）、R4（765 行）、T14（662 行）。
- **问题**：`--force-skip-missing` 时 `db_only` 笔记**只存在于 collection DB**（md 缺失，`db_only/<id>.json` 是备份）。此时：
  1. 崩溃矩阵 D/E 让用户先跑 `repair`，而 `repair` 的既定动作就是「清理资料库里残留的 note 行」——这会把唯一副本（doc/chunk/note）级联删掉；`db_only/<id>.json` 是备份，但 `repair` 没有要求读它，也没有 `restore` 前置检查；
  2. 「E 后、移目录前 → repair 移到 trash」没有继承 Phase E7 的 `db_only` 为空条件；如果 residue 还在，`<collection>/notes/` 里可能还留着该笔记的 md（或至少是待人工处理的目录），repair 一移就进了 trash。
  3. T14 又要求「`repair` 后 8 条不变式全绿」——不变式 1 要求 collection 的 note 行数为 0，唯一让它为绿的路径就是删掉 residue；这与「不丢笔记」直接冲突。
- **证据**：v3 410 行、487 行（E7 有条件）、505-507 行（repair 无条件）、662 行（T14 全绿）、765 行（R4）；`server/kb/db.py:637` `delete_doc` 级联 chunk/vec/note。
- **修法**（写进 §7.1 `repair` 与 §7.3）：
  1. `repair` 必须 `--from <backup>` 才能写；读 manifest 的 `imported: [{collection, old_id, new_id}]`，**只删有全局对应且 `doc.sha256` 匹配的行**；没有对应关系的行一律保留并列出「待 restore」。
  2. `<collection>/notes/` 的移动条件与 E7 完全一致：`db_only` 非空或有未导入 md 时拒绝移动，只报告。
  3. 不变式判定分三态：`green / partial(residue) / failed`；`repair` 不带 `--from` 时只读、退出码 2；T14 拆成两段——纯崩溃场景要求 green，`db_only` 场景要求 partial 且 `restore` 后 green。
  4. 新增 T27：人为制造 `db_only` + 只跑 `repair`，断言 collection note 行仍在、md 未被移走。

---

## 3. P1（实施中必须修）

| # | 位置 | 问题 | 证据 | 修法 |
|---|---|---|---|---|
| P1-1 | §7.2 A2（422）/C6（461）/§7.1（448） | `--mode=reset` 与 C6「`global_note_ids == md_ids`」矛盾：reset 不导入，全局 0 ≠ md_ids，Phase C 必失败，T12 无法通过；Phase A 的 `db_only` 中止也没排除 reset | 422、448、461、660 行 | reset 分支跳过 A2 的 db_only 检查与 C6/C2 的「相等」，只校验全局 0、FTS 空、source 计数不变 |
| P1-2 | §4.3（211） | `max(BASE, MAX(id)+1)` 在空表是 NULL：Python 端 `MAX(id)` 为 None 会 TypeError，SQL 端 `max(BASE, NULL)` 为 NULL 会主键冲突；笔记库第一次写入必踩 | `server/kb/db.py:651-677`（现 `insert_chunks` 不写 id） | 写死 `COALESCE(MAX(id), BASE-1)+1`；verify 增加「source 库所有 chunk.id < BASE」 |
| P1-3 | §7.2 E2（479） | `copied_ids` 的粒度没定义。Phase B 允许 `--force` 以 md id 为准，一旦新旧 id 不等，用全局 id 去 collection DB 删会漏删 | 446 行（`--force` 以 md 为准）、479 行 | manifest 存 `imported:[{collection, old_id, new_id}]`，按 collection 分摊，用 `old_id` 分批删 |
| P1-4 | §7.1 `restore`（409） | 「按 chunk 顺序拼接」不可执行：`build_note_chunks` 有 `NOTE_OVERLAP`，顺序拼接会重复正文；chunk 只含 body，不含 frontmatter，重建的 md 缺 id/title，`_index_note` 会拒绝 | `server/kb/chunking.py:269-295`；`server/kb/notes.py:99-124` | 按 `char_start/char_end` 写入 buffer（重叠区只写一次）；frontmatter 从 note 行/manifest 重新 render（`frontmatter.render`），并置 `recovered: true` |
| P1-5 | §7.3 C 行（504）/C6（461）/F1（491） | 三处矛盾：C 行「不能带 residue 升 v2」vs C6「`--force-skip-missing` 可带 residue 进 D」；F1「verify 全绿才 complete」与 residue 并存；T14「repair 后全绿」不可达 | 504、461、491、662 行 | 统一成一句：**residue 允许存在但状态是 partial**；C 行改为「默认中止；显式 `--force-skip-missing` 可继续，Phase D 写 v2 并把 residue 记入报告」；verify 三态 |
| P1-6 | §7.4（515-517） | 只拦「笔记写」；`upload`/`reindex`/`create_collection` 不受 `migrate.lock` 保护。上传会改 source 计数，Phase C5/E6 的「数量与迁移前一致」会误报失败，可能发生在写完 v2、删完备注之后 | §7.2 C5（460）、E6（483）；`server/kb/service.py:1316` upload | 二选一：把写入口扩到 upload/reindex/collection 增删；或 C5/E6 改成集合比较（source rel_path/sha 集合不减、note 行只减不增）并在 Phase D 记快照 |
| P1-7 | §3.1（113）/§5.2（256） | D6 允许 `notes_rerank` 与 `rerank` 是不同模型，但 all 只有「一次混合 rerank」。用哪个模型没写；若两边各跑各的再比 raw 分，gate 跨模型不可比 | 113、256-258 行 | 写死：`target=all` 用 **source rerank 模型**对两 lane 候选统一 rerank；`notes_rerank` 只用于 `target=notes`；无法统一则跳过 gate、退 rank 交错 |
| P1-8 | §5.2（260-262） | 无 rerank 的「source#1、note#1、source#2、source#3…」只是示意，q_note 任意、lane 长度不等时没有唯一序列，无法写测试 | 260-262 行 | 给公式：按 `(rank_source, rank_note)` 的加权交错（如 note 在第 2、6、10… 位，或每 `ceil((k-q_note)/q_note)` 个 source 插 1 个 note），结果写 `debug.interleave`；T3 固定序列 |
| P1-9 | §5.3（275） | `allowed_ids` 的来源没定义：line/type/tag/status 过滤要变成 chunk id 集合，`db.doc_ids_for_filter` 不存在；`_vector_hits_python`（无 numpy 回退）也没有 mask | `server/kb/db.py` 无此方法；`server/kb/search.py:297-312` | 增加 `Lane.allowed_chunk_ids(...)`（SQL：doc JOIN chunk + 过滤），传给 `top_hits`；python 回退同样接受集合；T22 覆盖 |
| P1-10 | §11 M1（719）/§4.1（177） | `_index_note(store, ...)` 的抽象没定义：现函数依赖 `collection.db`、`collection.mark_fresh()/mark_stale()`、`_notes_dir()`、`collection.path`；`Store` 没有这些方法。`Store.notes_db` 若懒建，只读路径（summary/list）会顺手建库，破坏 `missing` 语义 | `server/kb/notes.py:22-24、99-190、184-190`；`server/kb/store.py:147-157` | M1 明确 `NotesIndex(store, db, root, notes_dir, collection_id="__notes__")`：`_index_note` 写 `meta.stale/built_at/last_indexed_at`；`notes_db` 只读版不建库（`notes_db_if_exists`），写路径显式 `create=True` |
| P1-11 | §8.1（556）/M1（719） | `note.status`（生命周期）与 `get_note` 现有的 `payload["status"]="error"`（读盘失败）冲突：同一响应里 `status` 有两个含义 | `server/kb/notes.py:310-335` | 响应体拆三键：`status`=生命周期、`read_error`=读盘失败原因、`doc_status`=索引健康；迁移脚本 verify 也按这三键 |
| P1-12 | §11 M1（719）vs M3（732） | M1 先把 `notes.py` 全部改成 `store` 签名，M3 才改 `service.py` 调用点 → M1 结束时代码不可运行，2.5 天里没有可回归的中间态 | 719、732-734 行 | 要么 M1 保留 `collection` 兼容 shim（`Collection` → `NotesIndex` 适配），要么把 `service.py` 的 notes 调用点更新并入 M1；测试在 M1 末就能跑 |
| P1-13 | §7.2 B1（435）/§9.1（603） | 两个死判据：`meta.split_state != 'ready'` —— v3 从不写 `split_state='ready'`；`built_at=0` —— `_create_schema` 每次都兜底写 `built_at`，永远不为 0 | 435、603 行；`server/kb/db.py:274、278-279` | Phase F 写 `split_state='ready'`（或删掉该判据）；stale 改为「meta 缺 built_at」 |
| P1-14 | §7.2 B3（443） | `collection_id = frontmatter.collection 或目录名` 未校验：手工 md 的 `collection` 可能是显示名（"Baroque"），直接写入会让不变式 6 失败或错误归属 | 443 行；`server/kb/notes.py:193-202`（旧代码写的是 id） | 先按 collection id 精确匹配，再按 name 唯一匹配，都不中则失败（`--force` 才置 NULL 并报告）；`verify` 加 `collection_mismatch` 计数 |
| P1-15 | §9.4（636-637） | `remove_collection` 取 `migrate.lock` + notes 事务 + 改名，但没有取 `col.lock`；在飞的 upload 持 `col.lock` 写 `col.path`，目录被改名后写入落进 trash 再被清掉（源文件丢） | `server/kb/service.py:1263-1304`（现在只 `store.lock` + `rmtree`）；`server/kb/service.py:1316` upload | 锁序写死 `migrate.lock → store.lock → col.lock`；rename 前取 `col.lock`；改名失败时回滚 NULL 事务；T10 加并发 upload 用例 |
| P1-16 | §10.3（701） | 「`target=all` 只多一次 notes 查询 + 最多 8 个候选」与 `NOTE_POOL = min(40, max(8, q_note+2, min(k,12)))` 不符：k=50 时 16+40=56 个文档送 rerank，延迟未量化 | 249、701 行 | 改成实际上限并给 rerank 56 文档的耗时预算；或 all-lane 把 NOTE_POOL 收到 16 |
| P1-17 | §11（716-750） | 估算偏乐观：M1 2.5 要改 notes.py 11 个函数 + store/db/frontmatter/quota；M3 1.5 要动 service/httpd/mcp 三处契约；M4 3.5 含脚本、锁、restore、repair、崩溃注入、live 演练 | 716-750 行 | 建议 M1 3、M3 2、M4 4、M6 1.5，总 14.5–15 人日；先按 P0-A/B 加 0.5 计划修订 |

---

## 4. 事实核查

| 计划引用 | 结论 | 依据 |
|---|---|---|
| `notes.py:99-194`（62 行） | ⚠️ 仍未修：`_index_note` 到 190 结束，194 已是 `create_note` 区 | `server/kb/notes.py:99`、`193` |
| `notes.py:120`（sha） | ✅ | `server/kb/notes.py:120` |
| `search.py:315-346`（向量无 mask） | ✅ | `server/kb/search.py:315-346` |
| `search.py:550`（忽略 rerank.enabled）、`559-564`（只传 base_url） | ✅ | 同文件 |
| `mcp_server.py:3796` / `mcp_selftest.py:533` | ✅（`tools` 在 3795，`len` 断言在 3806） | `server/mcp_server.py:3795-3810` |
| `tests/e2e.py:204`（v1 断言） | ✅ | 同文件 |
| `tests/jobs_quota.py:386-441`（vector_stats 精确集合） | ✅ | 同文件 |
| `service.py:1263-1304`（remove_collection） | ✅ | 同文件 |
| `store.py:59/101-102`（进程内 RLock） | ✅ | 同文件 |
| `db.py:170`（pages NOT NULL） | ✅（v3 已改成 `pages=0`） | `server/kb/db.py:170` |
| `httpd.py:720-726`（`/notes/{id}` 分派） | ✅ | 同文件 |
| §10.2 live 数字 44/19,668/7/47 | ✅（19,715 总量 − 47 笔记） | 只读核对 `baroque/index.sqlite` |
| §10.3「最多 8 个候选」 | ❌ 与 NOTE_POOL 上限 40 不符 | 249、701 行 |
| §9.1「`built_at=0` → stale」 | ❌ 死条件 | `server/kb/db.py:278-279` 总写 built_at |
| §7.2 B1「`split_state != 'ready'`」 | ❌ 无写入点，判据不可达 | 435 行；全文无 `split_state='ready'` |
| §7.3 C 行「不能带 residue 升 v2」 | ❌ 与 C6/D3 矛盾 | 504 vs 461、472 行 |

结论：v3 的事实引用比 v2 干净，抽查 16 处 11 处准确；4 处为 v3 新引入的表述错误（性能、两个死判据、residue 矛盾），1 处旧行程偏差未改。

---

## 5. 开放问题（建议补进 §13）

1. **旧版 daemon 升级协议**：只靠文档「先停 daemon」，还是 `migrate` 主动探测并拒绝？（P0-A，建议后者）
2. **`repair` 的写权限**：是否强制 `--from <backup>`？还是保留「只读 repair + 显式 `--apply`」？（P0-B）
3. **reset 的定位**：`--mode=reset` 是「丢弃旧笔记」，还是「先导出再清空」？现在与 C6 冲突。（P1-1）
4. **all-lane 的 rerank 模型**：统一用 source 的，还是允许 notes 的单独模型？后者必须跳过 gate。（P1-7）
5. **residue 的用户可见性**：partial 状态在 UI 上如何显示「有 N 条笔记待恢复」？
6. **`unregistered` collection**（有目录无 collection.json）在迁移里算不算？`_collection_dirs` 会认，但 Phase A 的 `notes/` 扫描与 `collection_id` 取目录名，可能与真实 id 不一致。

---

## 6. 修订顺序与人日

1. P0-A、P0-B（数据安全）→ 计划层 0.5 日；T23/T27 补进 §10.1。
2. P1-1、P1-3、P1-4、P1-5（迁移语义，决定 M4 能否一次跑通）→ 0.5 日。
3. P1-2、P1-9、P1-10、P1-11（M1/M2 接口）→ 0.5 日。
4. 其余 P1 随实现修。

人日：v3 13 → 本复核建议 **14.5–15**（M1 +0.5、M3 +0.5、M4 +0.5、M6 +0.5，另加 P0 修订 0.5）；日历 7–8 天。方向不变，仍是「先 M0 原型、再 M1」的小步路径。
