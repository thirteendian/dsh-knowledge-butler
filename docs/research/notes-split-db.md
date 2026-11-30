# 笔记索引与资料索引拆分调研（notes split）

- 日期：2026-11-30
- 范围：只读调研；不改代码、测试。本文只给结论、算法与 SQL/伪代码。
- 结论：推荐 **方案 B——每个 collection 增加独立的 `notes.sqlite`，与 `index.sqlite` 同 schema；`index.sqlite` 只保留 `kind='source'`，`notes.sqlite` 只保留 `kind='note'`**。迁移以「行复制 + chunk id 重映射 + 向量按 hash 复制」为主路径，md 重建作为校验与修复路径。

---

## 0. 一句话结论

当前「一个 collection 一个 index.sqlite」把资料、笔记、向量、FTS、embed_cache、统计口径全部绑在一个文件、一套 meta、一个 chunk id 命名空间里。拆分的最小正确形态是**两个同构 SQLite 文件、各自持有本角色的 doc/chunk/vec/note 行与 meta**，检索按目标库分别召回后再融合；迁移可以在不调用 embedding API 的前提下完成（47 个笔记块、全部向量可从旧 chunk/vec 按文本 hash 复制）。

---

## 1. 现状：单库假设与实测数据

### 1.1 单库形态（代码事实）

- `Collection.index_path = <collection>/index.sqlite`（`server/kb/store.py:96-98`），`CollectionDB` 以单个 path 构造（`server/kb/db.py:32`），连接串里设 WAL、`foreign_keys=ON`、`busy_timeout=5000`（`server/kb/db.py:46-55`）。
- 一套 schema 同时装两类内容（`server/kb/db.py:149-240`）：
  - `doc.kind` 区分 `source` / `note`，唯一索引 `(kind, slug)`（`db.py:157-180`）；
  - `chunk.id INTEGER PRIMARY KEY`，FTS5 external content（`content_rowid='id'`）与 trigram 触发器都以它为准（`db.py:182-213`、`242-263`）；
  - `vec.chunk_id INTEGER PRIMARY KEY REFERENCES chunk(id)`（`db.py:215-220`）；
  - `embed_cache` 与 `note`（含 `dedupe_key` 唯一索引）也在同一个库（`db.py:222-238`、`293-313`）。
- 一套 meta 决定模型、维度、stale、trigram：`embed_model`/`dim`/`stale`/`trigram`/`built_at`（`db.py:273-279`、`ingest.py:311-317`、`store.py:162-211`）。
- `counts()`、`vector_stats()`、`doc_vector_stats()`、`docs_missing_vec()` 的 SQL 都不区分 kind：`db.py:476-489`、`491-541`、`543-607`、`621-635`。

### 1.2 真实库实测（`~/KnowledgeButler`，只读）

baroque：

| 项 | 值 |
| --- | --- |
| `index.sqlite` | 239 MB（`-wal` 0 B，`-shm` 32 KB） |
| doc | 51 行（`source` 44 / `note` 7） |
| chunk / vec | 19715 / 19715（source 19668 / note 47） |
| 向量 | 全部 `dim=1024`、`model=BAAI/bge-m3` |
| chunk id | 1..21628；**note 占 19132..21628，与 source 的 1..21622 交错** |
| meta | `schema_version=1`、`embed_model=BAAI/bge-m3`、`dim=1024`、`stale=0`、`trigram=1`、`store_id=st_01M8EF4JN7AH7DPKSS`、`built_at=2026-11-27T20:19:30+08:00`、`last_indexed_at=2026-11-30T08:49:55+08:00` |
| embed_cache | 10072 行（`created_at` 从 0.0 到 1795999796） |
| `note` 表 | 7 行，schema 已含 `dedupe_key` + 唯一索引 `note_dedupe_key` |
| 笔记文件 | `notes/*.md` 7 个，与 7 行 note 一一对应 |

7 条笔记的 chunk 数：`Partimento-面板` 7、`Partimento-阶梯` 8、`OCR-阶段-2-两个结构性卡点-duplicates-json-闸门与-锚点冻结` 5、`Partimento-谱例的-AI-可学习化-三层数据模型-结论` 6、`Solfeggio-学习要点与-必看原-PDF-页面清单` 7、`成对-solfeggio-慢-快拼例-Slow-Fast-Pairs` 8、`5-6-上行-定义-声部与练法` 6。

latin：`index.sqlite` 118 KB，`sources/`、`extracted/`、`notes/`、`progress/` 全空；`collection.json` 只有 `format/format_version/collection_id/name/description/created_at/embedding/rerank/default_line`，**没有任何笔记索引配置**。baroque 目录总计 1.8 GB。

结论：现状是「一个 239 MB 文件里混 47 个笔记块」，向量占比 0.24%，噪声不是体量问题，而是**结构耦合**问题（见 1.4）。

### 1.3 单库假设调用点清单

按模块列出所有「默认笔记和资料在同一个库/同一个 meta/同一个 id 空间」的调用点。行号为当前工作区版本。

#### db.py（schema 与查询）

| 位置 | 假设 |
| --- | --- |
| `db.py:149-240` | 单库 schema：doc/chunk/chunk_fts/chunk_trgm/vec/embed_cache/note 同文件 |
| `db.py:183` | `chunk.id` 是**全库唯一**整数，FTS rowid 与 `vec.chunk_id` 都指向它 |
| `db.py:195-213` | `chunk_fts` external content 绑 `chunk` 表（拆库后 note 需要自己的 FTS） |
| `db.py:215-220` | `vec` 只有一张，`dim`/`model` 只能各一套 |
| `db.py:231-238` | `note` 外键指向 `doc(doc_id)`，依赖 note 的 doc 行在同一库 |
| `db.py:281-321` | 迁移函数按单库跑（`schema_version` 只有一份） |
| `db.py:476-489` | `counts()` 一次返回 docs/notes/chunks，默认两者同库 |
| `db.py:491-541` | `vector_stats()` 扫整张 `vec`，状态是「整库」一个 |
| `db.py:543-607` | `doc_vector_stats()` 把全部 doc（含 note）按 doc_id 汇总 |
| `db.py:621-635` | `docs_missing_vec()` 不区分 kind |
| `db.py:637-642` | `delete_doc()` 只删一个库，级联 chunk/vec/note |
| `db.py:651-677` | `insert_chunks()` 不指定 id，依赖单库自增命名空间 |
| `db.py:696-707` | `put_vec()` 的默认 model 读本库 meta |
| `db.py:709-719` | `vec_rows()` 一次读整库向量（`vector_math` 直接消费） |
| `db.py:729-791` | `embed_cache_prune()` 只作用于本库缓存 |

#### store.py（路径、状态、汇总）

| 位置 | 假设 |
| --- | --- |
| `store.py:96-98` | 只有一个 `index_path` |
| `store.py:147-157` | 只有一个懒加载的 `CollectionDB` |
| `store.py:162-181` | `index_status()` 只看本库 meta（missing/stale/ok） |
| `store.py:192-211` | `mark_stale()` / `mark_fresh()` 只写本库 meta；**笔记编辑也会把资料索引标成 fresh** |
| `store.py:228-263` | `summary()` 的 docs、notes、chunks、vectors、`needs_embedding` 全部来自本库 |
| `store.py:265-307` | `vector_summary()` 按本库 `vector_stats()` 出状态 |
| `store.py:527-547` | `create_collection()` 只建一个空库并只写一份 meta |

#### ingest.py（写入与统计）

| 位置 | 假设 |
| --- | --- |
| `ingest.py:301-308` | `_replace_chunks()` 删/插本库 chunk |
| `ingest.py:311-317` | `_set_index_meta()` 只写资料库 meta（embed_model/dim/stale/last_indexed_at） |
| `ingest.py:320-402` | `embed_chunks()` 删本库该 doc 的 vec、按 16 条写 vec + embed_cache（`339-344`、`355`、`384-394`） |
| `ingest.py:548-569` | 上传：doc/chunk 同事务，随后 `_set_index_meta` + `embed_chunks` |
| `ingest.py:710-721` | OCR 回写：`_replace_chunks` + `_set_index_meta` + `embed_chunks` |
| `ingest.py:734-787` | `index_catalogue()` 把 catalogue 当 source doc 写本库 |
| `ingest.py:790-923` | `reindex_collection()` 用 `list_docs()` 同时取 source 和 note（`799`），note 分支走 `notes._index_note()`（`834-869`），末尾写本库 meta（`908`）并 prune 本库 cache（`922`） |
| `ingest.py:945-1011` | `backfill_vectors()` 只看本库 `docs_missing_vec()`（`960`），只补资料 |

#### notes.py（笔记 CRUD 与索引）

| 位置 | 假设 |
| --- | --- |
| `notes.py:34-41` | `_slug_exists()` 同时查 notes 文件与**资料库** `doc_by_slug()`，防止 note/source slug 撞名 |
| `notes.py:99-190` | `_index_note()` 在**一个事务**里写 doc + chunk + note + dedupe_key，并 `mark_fresh()`（`184`）、同库 embed（`185-189`） |
| `notes.py:119` | 切块用 `chunking.build_note_chunks()`（page 恒 NULL，`chunking.py:269`） |
| `notes.py:166-167` | `DELETE FROM chunk WHERE doc_id` + `insert_chunks()`，依赖本库自增 id |
| `notes.py:168-180` | note 表 upsert（rev/sources），与 doc 同库 |
| `notes.py:181-183` | dedupe_key 写在本库 note 行（**不写进 md frontmatter**） |
| `notes.py:220`、`269` | `note_by_dedupe_key()` 查本库唯一索引 |
| `notes.py:303-307` | `_doc_row()` 从本库 doc 找 note |
| `notes.py:317`、`356` | `note_row()` 取 rev（本库） |
| `notes.py:403-446` | `list_notes()` 在 doc JOIN note 上做 SQL，q 走 chunk LIKE（`417-420`） |

#### search.py（三路召回）

| 位置 | 假设 |
| --- | --- |
| `search.py:230-240` | `_filter_sql()` 用 `doc.kind`/`doc.line_id` 过滤，前提是 chunk 与 doc 同库可 JOIN |
| `search.py:243-265` | `_run_match()` 单 SQL：FTS/trgm JOIN chunk JOIN doc |
| `search.py:268-294` | `_run_like()` 单 SQL：chunk JOIN doc |
| `search.py:297-312` | Python 向量兜底读本库 `vec_rows()` |
| `search.py:315-346` | `_vector_hits()` 读本库整张向量矩阵 |
| `search.py:424-595` | 一次搜索只开一个库：status（`451`）、trigram（`458-460`）、三路池子（`469-483`） |
| `search.py:501-518` | 向量命中后按 chunk_id 取 chunk/doc —— **不按 target/line 过滤**（见 1.4） |
| `search.py:535` | 去重键 `(doc_id, page, heading)`，chunk id 只在单库内唯一即可 |
| `search.py:618-644` | `get_chunk(chunk_id)` 只在一个库查 |
| `search.py:651-653` | `_find_doc()` 先 `doc(id)` 再 `doc_by_slug()`，只在一个库 |
| `search.py:659-691` | `outline()` 从单个库取 doc/chunks |

#### vector_math.py

| 位置 | 假设 |
| --- | --- |
| `vector_math.py:39-44` | `_index_path()` 只认 `index.sqlite` |
| `vector_math.py:47-61` | 缓存签名只含 `index.sqlite` 与 `-wal` 的 mtime/size |
| `vector_math.py:64-83` | `_load_matrix()` 从单个库读全量 vec 拼矩阵 |
| `vector_math.py:119-152` | `top_hits()` 只面对一个矩阵 |

#### service.py

| 位置 | 假设 |
| --- | --- |
| `service.py:877-880` | 换 embedding 模型时 `DELETE FROM vec` **连笔记向量一起清** |
| `service.py:941-1063` | `list_docs()` 一次列全部 doc（含 note，`968`），向量统计来自一个库（`959`） |
| `service.py:1047-1063` | 返回 `vectors.{missing_docs, missing_chunks, mismatch_docs, needs_backfill, needs_rebuild}` 单份 |
| `service.py:1065-1076` | `_find_doc()` 跨 collection 但每库只查一次 `doc(doc_id)` |
| `service.py:1115-1168` | `delete_doc()` 删文件后只 `col.db.delete_doc()`（`1143`） |
| `service.py:1216-1231` | `_referenced_rel_paths()` 用 `list_docs()` 判断文件是否被别的 doc 引用 |
| `service.py:1263-1306` | `remove_collection()` 整目录 rmtree（`1289`），拆库后自然覆盖第二个文件 |
| `service.py:1336-1355` | `list_notes()` / `_find_note()` 只查一个库 |
| `service.py:1592-1688` | `reindex()` 一个 job 重建一个库；`mode=vectors` 只补资料 |
| `service.py:1843`、`2162-2164` | 存储用量走 quota；关闭时只 `col.db.close()` |

#### 其它

| 位置 | 说明 |
| --- | --- |
| `server/kb/quota.py:14-23`、`29-31`、`57-60`、`79-100` | 用量分类只有 `index.sqlite*`，保护名单只认三个 index 文件名 |
| `server/kb/quota.py:248-252` | prune 只对 `collection.db` 做 `embed_cache_prune()` |
| `server/kb/httpd.py:704-711` | 笔记没有独立删除路由，`DELETE /docs/{id}` 走 `svc.delete_doc` |
| `server/kb/httpd.py:720-736` | 笔记只有 GET/PATCH |
| `server/kb/service.py:44` | `_DOC_OWNED_DIRS` 已含 `notes`，删笔记文件不会漏 |
| `server/kb/catalogue.py:318-332` | `_source_docs()` 已用 `list_docs(kind="source")`，**拆分后无需改** |
| `server/kb/pdflink.py:1037`、`1258`；`legacy_qa.py:345`、`408` | 只处理 source，无需改 |
| `server/mcp_server.py:570/582/1158/1179` | 通过 API/服务层拿 docs，不直连库；`kb_note_create` 在 `1425` |
| `index.js:764/798/821/836` | 宿主只读 daemon JSON；notes 计数来自 `collection.notes`，最近笔记走 `/notes?limit=3`，**不直连 SQLite** |
| `scripts/import.mjs:231` | 导入笔记走 `POST /collections/{id}/notes`，payload 无 `dedupe_key`，不碰 SQLite |
| `tests/e2e.py:410-414` | 断言「每个 collection 一套 index.sqlite」 |
| `tests/jobs_quota.py:212-214`、`378-449`、`608-652` | 直接用 `col.index_path`、`vector_stats()`、`embed_cache_prune()` |

### 1.4 单库假设已经造成的三处真实耦合

**（1）向量通道不遵守 target/line 过滤（现存缺陷）。**
关键词通道用 `_filter_sql()` 按 `doc.kind`/`line_id` 过滤（`search.py:230-240`），但向量通道拿到 chunk_id 后直接取 doc 入结果，没有任何 kind/target/line 判断（`search.py:501-518`）。后果：

- `target=sources` 时，笔记向量仍可能进入结果，并被 `_citation()` 渲染成 `[[note-slug]]`（`search.py:353-363`）；
- `target=notes&line=<line>` 时，别的学习线的笔记、甚至资料块也可能混进来（资料块会被 `_citation` 渲染成带页码引用）。

也就是说，「笔记向量污染资料检索」在今天是**代码级事实**，不只是一个体感问题。拆成两个库后，按目标库分别召回即可在物理上消除（见 §2.3）。

**（2）chunk id 的单一命名空间。**
note 块 id 19132..21628 与 source 的 1..21622 交错（实测）。今天是「全库唯一」所以 `search` 用 int 做 RRF 键（`search.py:475-483`）、`get_chunk(id)`（`search.py:618-644`）都没问题；两个库一旦各自从 1 开始，`get_chunk` 与结果去重会出现同 id 不同块。迁移必须处理（推荐 id 基址，见 §3.7）。

**（3）一套 meta 与一个状态口径。**
`index_status()` 只有一个（`store.py:162-181`）；`mark_fresh()` 在笔记编辑时也会清掉资料库的 stale（`notes.py:184` + `store.py:203-211`）；换模型时 `DELETE FROM vec` 会清掉笔记向量（`service.py:877-880`）；`needs_embedding` 只有一份（`store.py:261-262`）。这些都让「笔记用独立模型/独立重建」无法表达。

---

## 2. 方案对比

### 2.1 方案 A：同库独立表族

在同一 `index.sqlite` 内新增一组笔记专用的表与一个笔记 meta 表：

```
note_doc / note_chunk / note_chunk_fts / note_chunk_trgm / note_vec / note_embed_cache / note_meta
```

- `note_doc` 与 `doc` 结构相同（或直接复用 `doc`，只拆 chunk/vec）；
- 笔记 chunk 的 FTS/trgm 触发器改绑 `note_chunk`；
- `note_meta` 存 `embed_model/dim/stale/built_at/schema_version`；
- 检索时对两个表族各跑一遍 SQL，再按 `(kind, chunk_id)` 融合；
- 迁移可以在**一个事务**内完成：建表、`INSERT ... SELECT ...` 搬行、删旧行（SQLite DDL 可事务）。

### 2.2 方案 B：每 collection 独立 `notes.sqlite`

```
<collection>/
  index.sqlite        # kind='source' only
  notes.sqlite        # kind='note' only，schema 与 index.sqlite 相同
```

- 直接复用 `CollectionDB(path, ...)`（`db.py:32` 完全按 path 参数化），不写新 schema；
- `notes.sqlite` 自带 `doc/chunk/vec/note/meta`，因此**笔记可以独立重建、独立 VACUUM、独立换模型**；
- 检索：资料走向 `index.sqlite`，笔记走向 `notes.sqlite`，各自召回后融合；
- 交叉一致性靠「md 是唯一真相 + 启动/读取时按 rev 懒重建」保证，接受跨文件非原子。

### 2.3 逐项对比

| 维度 | 方案 A（同库独立表族） | 方案 B（独立 notes.sqlite） | 取舍 |
| --- | --- | --- | --- |
| **迁移风险** | 低：一个事务搬 47 行 + 删除，失败整体回滚；不需要新文件、无需处理“两库不一致” | 中：跨文件不可原子；但 md 是真相、notes.sqlite 可从 0 重建，失败可丢弃重来；需要状态机与半迁移检测 | A 的迁移更“工程安全”，B 的失败代价更小（可直接删文件重来） |
| **检索耦合** | 中：chunk 与 doc 仍同库可 JOIN；但必须改 SQL 写两套表族，并在融合处处理 id 空间；向量通道仍容易漏过滤（除非显式按表族各查一次） | 低：笔记向量只可能来自 note 库，物理上不会再混入资料结果；每个库内 SQL 与今天完全同构，只多一次调用与融合 | B 更彻底 |
| **未来 claim/edge/复习表** | 表加在同一 239 MB 文件里；schema_version 共用，任何笔记 schema 变更都要迁移大库；VACUUM 整个大库 | 新表落在几百 KB 的 notes.sqlite；schema_version 独立；重建/回滚只影响小文件 | B 明显更好 |
| **备份/重建** | 备份仍要复制 239 MB（或只会得到不一致的部分备份）；笔记索引无法单独备份 | notes.sqlite 可单独 `VACUUM INTO`/复制；损坏时删掉即可从 md 重建，资料索引零影响 | B |
| **独立 embedding 模型** | 可行（note_meta 独立 + note_vec 独立），但两种模型/维度共处一库，`vector_stats`、矩阵缓存都要按表族分支 | 天然：notes.sqlite 的 meta 就是笔记模型；未来可以给笔记换更便宜/更适合短文本的模型而不动 19k 资料向量 | B |
| **锁与内存** | 单库单写者，短事务；无需第二个连接池；向量矩阵仍需按表族拆两份缓存 | 两个连接池、两个 WAL，但**不会提高写并发**（service 对同一 collection 仍用 `col.lock` 串行化，`service.py:1658` 等）；矩阵缓存多一条小矩阵（47×1024×4 ≈ 188 KB），可忽略 | A 略简；B 的并发收益在现有锁模型下为零 |
| **事务原子性** | 强：doc+chunk+note+dedupe 一个事务（现状 `notes.py:122-183`） | 弱：跨文件非原子；但 md 先写（`notes.py:246`），DB 只是派生索引，可用 rev 比对懒重建 | 见 §3.1：B 把“原子”换成“可重建” |
| **代码改动量** | 中：`db.py` 要新增整套 table family 与查询分支；`ingest`/`notes`/`search`/`vector_math`/`service` 都要按表族分支；quota 不变 | 大：新增第二个 `CollectionDB` 与路径；约 15 个 doc 查找点要双查/路由；search 融合；quota/close/summary 双份；但每个库内部逻辑与今天同构，**`db.py` 几乎不用改**（只需 id 分配） | A 改动面更集中，B 改动点更多但每处更简单 |
| **降级兼容** | 好：旧版本仍能读同一文件（只是不认识 note_* 表，笔记照旧在 doc/chunk 里则完全兼容——如果保留旧行就会双份） | 差：旧版本读 index.sqlite 会看到 0 条笔记（doc 行已移走）；需要显式拦截或双写过渡 | A 明显好；B 需要版本门禁（§4.13） |
| **运维/诊断** | 单文件，`sqlite3` 一把梭 | 两个文件，状态要合并；但笔记问题永远只在小文件里，诊断更简单 | 平 |
| **可测试性** | 迁移可用单事务断言 | 需要崩溃注入/半迁移测试，测试面更大 | A 略好 |

### 2.4 推荐方案 B，理由与取舍

推荐 B，按重要性排序：

1. **需求的本质是「两个独立的 embedding 库」**，B 是文件级独立：notes.sqlite 损坏、换模型、加 claim/edge 表、重建，都不触碰 239 MB 的资料索引；A 只是「一个库里两套表」，备份、VACUUM、schema 演进仍绑在大文件上。
2. **笔记索引完全可派生**：md 是唯一真相（`notes.py:1-7`），notes.sqlite 随时可以删掉从 0 重建（7 条、47 块，秒级）。这让 B 的“跨文件非原子”从缺陷变成可接受的工程取舍：任何不一致都通过重建小库修复，而不是去修大库。
3. **它同时修掉 §1.4 的向量过滤缺陷**：每个库的向量召回天然只含本角色，`target=sources` 不可能再拿到笔记向量；关键词通道也能按库分别套用 `_filter_sql`。
4. **未来表有地方长**：claim/edge/复习队列放在 notes.sqlite，schema_version 独立，不再让笔记功能推动 239 MB 库的迁移与 VACUUM。
5. **代码复用最好**：`CollectionDB` 已经按 path 参数化（`db.py:32`），notes.sqlite 直接复用同一套 schema/迁移/事务/统计代码，不需要维护第二套 DDL；A 则要维护一整套平行表族与触发器。

必须承认的代价（写进实施计划）：

- 约 12-15 个「按 doc_id 找 doc」的入口要变成路由/双查（§4.5）；
- `_index_note` 的跨文件写入不再原子，需要「md 先写 + rev 懒重建」；
- 状态、配额、关闭、缓存签名都要双份；
- 旧版本读不到笔记，需要版本门禁或一次性双写过渡（§4.13）。

### 2.5 为什么不选折中（B′：只搬 chunk/vec，doc 留在 index.sqlite）

B′ 看似改动更小（doc 查找全不用动），但会引入：

- note chunk 无 FK 目标（`doc_id` 跨库），删除/重建要手工清理孤儿；
- 笔记检索需要“从 notes 库拿 chunk，再回资料库拿 doc”，跨库 N+1；
- notes.sqlite 无法独立自洽（离开 index.sqlite 就不能出结果），「可独立重建」的收益打折；
- 未来 claim/edge 仍要引用 doc，只好再回大库。

因此**不推荐 B′**：要么彻底独立（B），要么同库分表（A），不要停在中间态。

---

## 3. 迁移算法（B）

### 3.1 目标与不变量

迁移后必须满足：

1. `index.sqlite`：`SELECT COUNT(*) FROM doc WHERE kind='note'` = 0；`note` 表、旧库里的笔记 chunk 与笔记 vec 均为 0；资料侧 44 docs、19668 chunks、19668 vec **逐字节不变**（除被删的 note 行及其 FTS 段）。
2. `notes.sqlite`：7 docs、47 chunks、47 vec；`doc.sha256 == sha256(md body)`；每条 note 的 `rev/created_at/updated_at/sources_json/dedupe_key` 与旧库一致；chunk 文本、heading、char_start/char_end 与旧库一致；`vec.dim/model` 与旧库一致。
3. 检索行为：`target=sources` 不含笔记；`target=notes` 只含笔记；`line` 过滤只作用于笔记；同一条笔记不会因迁移出现两份。
4. 可重建性：删除 `notes.sqlite` 后，能只凭 `notes/*.md` + `collection.json` 重建出等价的笔记索引（dedupe_key 例外，需要 sidecar 或接受丢失）。
5. 幂等：重复执行迁移不产生重复行、不改变资料侧。

### 3.2 目标布局与标记

```
<collection>/
  index.sqlite          # 只含 source
  notes.sqlite          # 只含 note，schema 与 index.sqlite 同构
  collection.json       # 增加 "index_layout": {"version": 1, "notes": "notes.sqlite"}
```

`notes.sqlite.meta`（键值）：

```
role=notes
split_state=building|ready
split_version=1
chunk_id_base=1099511627776        # 2^40
source_index=<相对路径 index.sqlite>
source_schema_version=1
embed_model / dim（沿用 collection.embedding，未来可覆盖）
stale=0
built_at / last_indexed_at
```

`index.sqlite.meta`（在删除完 note 行后写）：`notes_split=1`、`notes_split_at=<iso>`。

### 3.3 状态机（半迁移检测）

| 状态 | notes.sqlite | `notes_split` | 旧库 note 行 | 处理 |
| --- | --- | --- | --- | --- |
| `UNMIGRATED` | 无 | 无 | 有 | 正常迁移 |
| `BUILDING` | 有，`split_state=building`，或 `ready` 但无 flag、旧行可能已删 | 无 | 有/无 | 校验 notes.sqlite；不通过→删文件重来；通过→删残留旧行→写 flag |
| `CLEANUP` | 有 | 1 | 有 | 删旧行（上次删到一半） |
| `SPLIT` | 有 | 1 | 无 | 完成态 |
| `REBUILD_NOTES` | 无/坏 | 1 | 无 | 从 md 重建 notes.sqlite（可能丢 dedupe_key，见 §3.12） |
| `NO_NOTES` | 无 | 无 | 无 | 建空 notes.sqlite 并写 flag（或首次建笔记时再建） |

`detect()` 伪代码：

```
flag = index.db.meta().get("notes_split") == "1"
exists = os.path.exists(notes_path)
legacy = index.db.conn.execute("SELECT COUNT(*) FROM doc WHERE kind='note'").fetchone()[0]
state = ("SPLIT" if flag and exists and not legacy else
         "CLEANUP" if flag and legacy else
         "BUILDING" if exists and not flag else
         "REBUILD_NOTES" if flag and not exists else
         "UNMIGRATED" if legacy else "NO_NOTES")
```

启动时（服务开始接请求前）对每个 collection 跑一次 `ensure_layout()`；同时在 `GET /collections` 前惰性调用，避免 daemon 没重启就漏。

### 3.4 Phase 0：预检

只读检查，任一失败则**不写任何东西**并报错：

1. `PRAGMA integrity_check` 在 `index.sqlite` 上通过（可接受 `ok`）。
2. 记录基线：`docs/notes/chunks/vec` 计数、`MIN/MAX(chunk.id)`、逐 note 的 `(doc_id, slug, rev, sha256, chunk_count, vec_count)`、`meta.embed_model/dim`。
3. 7 个 note 的 `rel_path` 都能在磁盘找到（缺失则标 `md_missing`，见 §3.13，不阻塞）。
4. 空闲磁盘 ≥ 200 MB（仅小备份+新库；不做整库 VACUUM，不需要 2×239 MB）。
5. 确认没有第二个写者：迁移脚本要求在 daemon 停止时运行，或由 daemon 在启动阶段、持 `col.lock` 执行。**不要**在 daemon 运行中从外部 CLI 直接迁移（虽然 WAL 允许并发读，但迁移会删行）。

### 3.5 Phase 1：备份（小备份，不复制 239 MB）

理由：note 行 + chunk + vec 合计约 200 KB（47×1024 float32 原始 188 KB），资料侧才是大头且本次不动；整库 `VACUUM INTO` 需要 239 MB 额外空间且会长时间占锁，不值得。

**（a）库内一致性备份（同一事务，失败无残留）：**

```sql
BEGIN IMMEDIATE;
CREATE TABLE _bak_notesplit_doc   AS SELECT * FROM doc   WHERE kind='note';
CREATE TABLE _bak_notesplit_note  AS SELECT * FROM note;
CREATE TABLE _bak_notesplit_chunk AS SELECT * FROM chunk
  WHERE doc_id IN (SELECT doc_id FROM doc WHERE kind='note');
CREATE TABLE _bak_notesplit_vec   AS SELECT v.* FROM vec v
  JOIN chunk c ON c.id = v.chunk_id
  WHERE c.doc_id IN (SELECT doc_id FROM doc WHERE kind='note');
COMMIT;
```

**（b）可读 sidecar（防文件损坏、也用于回滚重建）：**

`<store>/.kb-butler/backups/notes-split-<ts>/notes.json`，每条：

```json
{"note_id":"n_...","slug":"...","title":"...","rel_path":"notes/x.md",
 "rev":3,"created":"...","updated":"...","sources":[...],"dedupe_key":"...",
 "line":null,"type":"concept","tags":[...],"sha256":"...","chunk_count":7}
```

**（c）可选**：`sqlite3 notes.sqlite ".backup <dir>/notes.sqlite.bak"`（迁移成功后自检用，几百 KB）。

迁移成功且观察一个版本周期后，`DROP TABLE _bak_notesplit_*`（或在迁移命令加 `--cleanup-backup`）。

### 3.6 Phase 2：建 notes.sqlite

复用现成 schema，不写第二套 DDL：

```
db = CollectionDB(notes_path, store_id, collection_id)
with db.connection(): pass          # 建表（db.py:242-279）
db.set_meta(role="notes", split_state="building", split_version="1",
            chunk_id_base=str(1 << 40), source_schema_version="1",
            embed_model=emb.model, dim=str(emb.dim), built_at=now)
```

- 同一个 `SCHEMA_VERSION`（`db.py:18`）先起步；未来笔记 schema 演进只 bump `notes.sqlite.meta.schema_version`。
- trigram 是否可用由 `db.trigram_ok` 与 `meta.trigram` 记录（`db.py:242-273`），与资料库无关。
- 建议给 `CollectionDB.__init__` 增加可选 `role="notes"` 做防御：写入 `kind='source'` 的 doc 时报错，避免把资料写进笔记库。

### 3.7 Phase 3：行复制 + chunk id 重映射 + 向量复制

**为什么复制行而不是只从 md 重建？**

- 复制能保留**旧切块边界**（chunk 文本/heading/char 范围）与向量一一对应，不触发任何 embedding API 调用；
- 复制后用 md 做校验（`doc.sha256 == sha256(body)`、每个 chunk `text == body[char_start:char_end]`），既快又可验证；
- 从 md 重建是**校验失败时的修复路径**，不是主路径（见 §3.12）。

**chunk id 重映射。** 单库 id 全局唯一，拆库后两库各自自增会撞；采用确定性的区间隔离：

```
NEW_ID = BASE + OLD_ID          # BASE = 2^40 = 1_099_511_627_776
```

- 2^40 在 JS `Number` 安全整数范围（2^53）内，MCP/面板原样传 int 不会失真；
- `NEW_ID` 对每个旧块唯一，重跑迁移结果一致（幂等）；
- 迁移后 note 新块从 `BASE + (MAX_OLD+1)` 继续（`MAX_OLD` 21628），仍远小于 2^53；
- 空库首条笔记从 `BASE` 开始，资料块 id（1..21622）不会撞。注意 `insert_chunks()` 现在的自增在空表上会从 1 开始（`db.py:651-677`），所以分配器必须显式读 `meta.chunk_id_base` 作为下限——这是拆库后 `db.py` 唯一必改的地方。

备选（不推荐）：`(kind, chunk_id)` 复合键 + API 改格式（`chunk_id` 变字符串/对象）——会波及 `search.get_chunk`、MCP 引用、面板跳转与所有已有调用方，收益只是省一个 int 偏移。

**逐条笔记一个事务（可重入）：**

```sql
BEGIN IMMEDIATE;
DELETE FROM chunk WHERE doc_id=:doc_id;   -- 触发器同步本库 chunk_fts/chunk_trgm（表名与 index.sqlite 相同）
INSERT INTO doc(...17 列...) VALUES(...); -- 从旧库 doc 行复制，kind='note'
INSERT INTO chunk(id, doc_id, page, heading, char_start, char_end, text, hash)
  VALUES(:new_id, :doc_id, ...);          -- 逐行，new_id = BASE + old_id
INSERT INTO note(note_id, rev, created_at, updated_at, sources_json, dedupe_key)
  VALUES(...) ON CONFLICT(note_id) DO UPDATE SET ...;
COMMIT;
```

**向量复制（不调 API）：**

```sql
-- 旧库（读）
SELECT c.id AS old_id, c.doc_id, v.dim, v.v, COALESCE(v.model,'') AS model
FROM chunk c JOIN vec v ON v.chunk_id = c.id
WHERE c.doc_id IN (SELECT doc_id FROM doc WHERE kind='note');
-- 新库（写）
INSERT INTO vec(chunk_id, dim, v, model) VALUES(:new_id, :dim, :blob, :model)
ON CONFLICT(chunk_id) DO UPDATE SET dim=excluded.dim, v=excluded.v, model=excluded.model;
```

若旧库缺某个块的向量（`docs_missing_vec()` 语义），迁移继续，记 `notes_needs_embedding`，由后续 `backfill` 补——不要因为缺向量阻塞迁移。

**embed_cache**：不必复制。新库空缓存不影响检索（向量已直接写入 vec）；设置 `notes_embedding` 后首次补算自然会填。

**optionally** 把旧 `embed_cache` 中命中的行复制到新库（47 行，纯优化），注意 `created_at` 保留会导致 `prune(max_age_s)` 立即清掉，建议重置为 `now`。

### 3.8 Phase 4：校验（不通过就不删旧行）

逐项断言，全部通过才进入 Phase 5：

1. `new.counts() == (0, 7, 47)`（docs, notes, chunks）；`vec` 计数 = 旧 note vec 计数；`chunk_fts`/`chunk_trgm` 行数与 `chunk` 一致（外部内容表可用 `fts_orphans()` 思路，`db.py:679-692`）。
2. 每个 note：
   - `sha256(md_body) == new_doc.sha256 == old_doc.sha256`；
   - `new_note.rev/created_at/updated_at/sources_json/dedupe_key` 与旧行逐字段相等（`None` 也算相等）；
   - chunk 多重集合 `{(heading, char_start, char_end, sha256(text))}` 与旧库该 doc 完全一致；
   - 每个 chunk `text == body[char_start:char_end]`（note 的 `page` 恒 NULL，`chunking.py:269`）；
   - `new_chunk.id == BASE + old_chunk.id`。
3. 向量：`dim/model` 集合与旧库相同；`vec_rows()` 行数相等；抽 3 条算 `dot(q, v)` 与旧库一致。
4. FTS 冒烟：对每篇笔记标题中的词做一次 `MATCH`，命中包含该 note；trigram 可用时同样。
5. 资料侧未变：旧库 source 的 count/min-max chunk id 与迁移前基线一致。

### 3.9 Phase 5：删除 index.sqlite 中的 note 行

前置：Phase 4 全绿；notes.sqlite `split_state=ready`。

```sql
BEGIN IMMEDIATE;
DELETE FROM doc WHERE kind='note';     -- FK 级联 chunk → vec、note（foreign_keys=ON，db.py:52）
COMMIT;
```

- 触发器会同步删除 `chunk_fts`/`chunk_trgm` 的对应行（`db.py:202-213`、`250-263`）。
- 之后跑一次 `PRAGMA foreign_key_check` 与 `SELECT COUNT(*) FROM chunk WHERE doc_id NOT IN (SELECT doc_id FROM doc)`（应为 0，参考 `fts_orphans`）。
- 不做 `VACUUM`：只释放了约 1 MB 级页面，整库 VACUUM 需要 2× 空间与长时间锁；留给日常维护或用户显式操作。
- 写 `index.sqlite.meta`：`notes_split=1`、`notes_split_at`。
- 写 `collection.json.index_layout`（`util.atomic_write_json`，`store.py:136-137` 同款，`backup=True`）：`{"version":1,"notes":"notes.sqlite"}`。
- `notes.sqlite.meta.split_state=ready`、`last_indexed_at=now`。

顺序选择「先删后写 flag」：若在删完、写 flag 前崩溃，状态是 `BUILDING` 且 notes.sqlite 已 ready、旧行已无——检测逻辑会走“校验后补写 flag”，不会重建。

### 3.10 幂等与重试

- 建库：`CREATE TABLE IF NOT EXISTS`（沿用 `db.py`），`INSERT OR REPLACE`/`ON CONFLICT`，按 note 分事务，重跑安全。
- 若 `notes.sqlite` 处于 `building` 且校验失败：**删除该文件重来**（它是纯派生数据），不要尝试修复半写状态。
- 若旧库 note 行删到一半（理论上单事务不会），`doc WHERE kind='note'` 残留会被 `CLEANUP` 再删。
- `notes_split=1` 但 `notes.sqlite` 缺失/损坏：走 `REBUILD_NOTES`（§3.12），资料索引不动。
- 迁移写入过程要持有 collection 级锁（daemon 内 `with col.lock:`；外部 CLI 要求 daemon 停止并校验端口/进程）。

### 3.11 回滚

定义：迁移失败/发现异常时回到“单库”形态。分两种时机：

**（a）尚未删除旧行（Phase ≤ 4）**：直接 `rm notes.sqlite*`，删除 meta 标记（其实未写），完成。零风险。

**（b）已删除旧行、已写 flag**：

- 快速路径（仅当迁移后尚无新的 source chunk 写入）：用 `_bak_notesplit_*` 反向插入：

  ```sql
  BEGIN IMMEDIATE;
  INSERT INTO doc    SELECT * FROM _bak_notesplit_doc;
  INSERT INTO note   SELECT * FROM _bak_notesplit_note;
  INSERT INTO chunk  SELECT * FROM _bak_notesplit_chunk;
  INSERT INTO vec    SELECT * FROM _bak_notesplit_vec;
  COMMIT;
  ```

  **风险**：`chunk.id` 不是 AUTOINCREMENT（`db.py:183`），删行后新资料块会从 `MAX(id)+1` 重新分配，可能占用 19132..21628 区间 → 插入备份行会主键冲突。因此快速路径只在“迁移后未写入新资料块”时成立。
- 稳妥路径（推荐，任何时刻可用）：以 md 真相重建单库笔记行：
  1. 读 sidecar 的 `dedupe_key/rev/sources/created/updated`（dedupe_key 只存在 DB，必须靠 sidecar 或备份表）；
  2. 对每篇 md 调 `notes._index_note()` 写回 `index.sqlite`（chunk id 重新分配即可；向量由 `embed_chunks` 用 `embed_cache` 或重新调 API 补）；
  3. 删除 `notes.sqlite`，清 `notes_split` 与 `collection.json.index_layout`。

结论：**回滚的正确形态是“从 md 重建”，不是“字节级还原”**。备份表用于审计与快速校验；dedupe_key 必须在 sidecar 里单独落一份，否则不可恢复。

### 3.12 从 md 重建 notes.sqlite（REBUILD_NOTES）

1. 新建空库，meta `split_state=building`；
2. 枚举 `notes/*.md`，按 `notes.py` 的 frontmatter 读取（`id/title/line/type/tags/sources/created/updated/rev`），body 重新 `build_note_chunks()`；
3. `doc_id` 优先用 frontmatter `id`；缺失/重复时用确定性回退（`"n_" + sha256(rel_path)[:10]`），并记 `index_error`。若回退值与原 frontmatter `id` 不同，必须把新 id 原子写回 frontmatter，否则 `update_note()` 按文件里的 id 找不到行（`notes.py:303-307`）；
4. `dedupe_key` 从 `index.sqlite._bak_notesplit_note`（若还在）或 sidecar 取；都没有则留 NULL 并在报告里标注“去重能力降级”；
5. 向量：按 chunk 文本 hash 与旧库 `chunk+vec`（或 `embed_cache`）匹配复制；匹配不到则留空，`needs_embedding` 提示补算；
6. 逐条事务写入，最后校验（同 §3.8）并置 `ready`。

### 3.13 边界情况

| 情况 | 处理 |
| --- | --- |
| latin 空库 | `NO_NOTES`：建空 notes.sqlite 或首次建笔记时创建；不要报错 |
| md 缺失但 DB 有行 | 复制行并标 `status='error', meta.index_error='md_missing'`；不静默删除（数据仍在 DB 可导出） |
| md frontmatter 坏 | 复制旧行；`status` 保留旧值；重建路径下按 `notes.py` 的 error 状态落库 |
| 同 slug 的 source 与 note | `doc_kind_slug` 允许；但 `[[slug]]` 引用会歧义 → 保留 `_slug_exists()` 跨库检查（`notes.py:34-41`），拆分后仍要查 source 库 |
| note chunk 数变化 | 复制路径不会变；重建路径会按当前 chunker 重切，属预期 |
| 模型/维度与资料不同 | notes.sqlite 用 `notes_embedding`（collection.json 可选块）；`vector_stats` 按库分别校验 |
| 迁移中 daemon 在跑 | 拒绝；由 daemon 启动阶段执行或 CLI 前置检查 |
| `index.sqlite` 被外部替换 | `_ensure_current()` 按 inode 重开（`db.py:65-87`）；notes.sqlite 也要同样处理（复用 `CollectionDB` 即自动具备） |

---

## 4. 对现有功能的影响

### 4.1 index_status

现状：`Collection.index_status()` 读本库 meta，返回 `missing/stale/ok`（`store.py:162-181`）；`summary()` 只用这一个状态（`store.py:229-238`）。

拆后：

- `index_status()` 语义收窄为**资料索引**状态；
- 新增 `notes_index_status()`，同样的枚举，读 notes.sqlite meta（无文件→missing；`split_state != ready` 或 `stale=1`→stale）；
- `summary()` 增加 `notes_index_status`、`notes_last_indexed_at`，保留旧键；`index_status` 不再因为“笔记没索引”而整体 stale。

### 4.2 vector_stats / doc_vector_stats

现状：`db.vector_stats()` 扫整库 vec（`db.py:491-541`），`doc_vector_stats()` 按 doc 汇总（`543-607`）。

拆后：**函数本身不改**，分别对两个 `CollectionDB` 调用即可；注意两库调用时 `expected_dim` 必须取**各自**的模型——资料库用 `collection.embedding`，笔记库用 `notes_embedding`（缺省继承 collection 的值），否则笔记库会被误判 `dim_mismatch`：

- 资料库：`count=19668, chunk_total=19668, model=BAAI/bge-m3`；
- 笔记库：`count=47, chunk_total=47`。
- `summary.vectors` 保持资料口径；新增 `notes_vectors: {count, dim, status}`。
- `service.list_docs()` 的 `vectors.{missing_docs...}` 只算资料；笔记的缺失在 `/notes` 或 summary 里单独给（新增 `notes_needs_embedding`）。

注意：`vector_stats` 的 `status` 优先级（empty > model_mismatch > partial > dim_mismatch > ok）在单库内仍然成立，因为每个库的 dim/model 是同一套。

### 4.3 counts

现状：`db.counts()` 返回 `(docs, notes, chunks)`（`db.py:476-489`），`summary()` 直接展示（`store.py:233`）。

拆后：

- `index.sqlite.counts()` → `(44, 0, 19668)`；
- `notes.sqlite.counts()` → `(0, 7, 47)`；
- `Collection.counts()` 封装为两次求和，或 `summary` 分别取；`index.js:798` 的 `collection.notes` 继续可用。
- 测试里如果断言单个库的 counts，需要按库写。

### 4.4 needs_embedding

现状：`needs_embedding = vectors.status in ("empty","partial","dim_mismatch","model_mismatch")`（`store.py:261-262`），一份。

拆后：

- `needs_embedding` 只表达资料；
- 新增 `notes_needs_embedding`（或 `notes.vectors.status`）；
- 面板的「补算向量」按钮应同时覆盖两个库；`reindex mode=vectors` 要跑两遍（§4.10）。

### 4.5 删除

现状：`service.delete_doc()` 删文件 → `col.db.delete_doc(doc_id)`（`service.py:1143`），FK 级联 chunk/vec/note（`db.py:637-642`、`184`、`232`）。笔记也走这条（`httpd.py:704-711`），文件路径已覆盖 `notes/`（`service.py:44`）。

拆后必须：

1. `_find_doc()`（`service.py:1065-1076`）先查资料库，未命中再查笔记库；
2. `delete_doc()` 按 `doc.kind` 路由到对应库的 `delete_doc()`；
3. `_find_note()`（`service.py:1344-1355`）、`notes._doc_row()`（`notes.py:303-307`）、`search._find_doc()`（`search.py:651-653`）、`search.get_chunk()`（`search.py:618-644`）同样双查；
4. 删除顺序：先删 md 文件还是先删库？现状是先删文件（`service.py:1130-1145` 区域），拆后建议**先删库行、再删文件**，最坏留下 md（可被重建逻辑捡回），不会出现“文件没了但检索还能命中”的悬空结果；若保留现状顺序，需要在启动时做 note 悬空清理。

删除整个 collection：`service.remove_collection()` 是整目录 `shutil.rmtree(col.path)`（`service.py:1263-1306`，`1289`），`notes.sqlite*` 随目录一起删除，无需额外代码；但迁移备份若放在 `<store>/.kb-butler/backups/`（collection 目录之外），不会被连带清理，需要在 store 级清理策略里处理（或迁移成功一个版本后自动 drop）。

### 4.6 配额与存储

- 最小改动：`_index_files()` 返回两个库 + 各自 `-wal/-shm`（`quota.py:57-60`），仍记在 `index` 类别（`quota.py:14-23`、`79-100`），`total` 自动正确、宿主无需适配；可选再加 `notes_index: "notes.sqlite*"` 单列展示，但 `usage()` 按 `_index_files()` 逐文件累加，两处只能计其一，避免重复计数；
- `_PROTECTED_NAMES` 增加 `notes.sqlite` 三件套（`quota.py:29-31`）；
- `prune()` 里 `embed_cache_prune()` 要对两个库各调一次（`quota.py:248-252`）；
- 备份目录 `backups/` 不在 CATEGORIES，用量统计会漏；建议把它列为 `backups` 类别或在迁移后清理。

### 4.7 关闭与连接

`service.close()` 目前只 `col.db.close()`（`service.py:2162-2164`）；拆后必须同时关闭 notes DB（建议 `Collection.close()` 统一关闭两个连接池，服务层调用 `col.close()`）。

### 4.8 向量矩阵与缓存

- `vector_math._index_path()` 与 `_signature()`（`vector_math.py:39-61`）要加 role：资料矩阵签名含 `index.sqlite*`，笔记矩阵含 `notes.sqlite*`；
- 缓存 key 加 `role`，否则同一 collection 的两个矩阵会互相覆盖；
- 笔记矩阵 47×1024 可忽略；总体内存不变（原本 19668 行矩阵现在少 47 行）。

### 4.9 search

改动点：

1. `_run_match()` / `_run_like()` 加 `db` 参数（函数体不用改）；
2. `_vector_hits()` 加 `db`/`role`；
3. `search()`：
   - 按 `target` 决定开几个库：`sources` 只开资料库，`notes` 只开笔记库，`all` 两个都开；
   - 每个库分别套用 `_filter_sql()`（`doc.kind` 条件退化为常量）；
   - 池子项用 `(kind, chunk_id)` 做键，或依赖 id 偏移后仍可用 int（推荐仍显式写 `(kind,id)`，可读性更好）；
   - RRF 的 rank 在合并后的列表上重新编号，避免“两个库各有一个 rank 1”；
   - `status`/`trigram_ok` 按库取，分别在结果元数据里标 `degraded`；
4. `get_chunk()` 双查（先资料，未命中再笔记；偏移保证不会误中）；
5. `outline()` 对 note 走 notes.sqlite；
6. `_citation()` 无需改（kind 已在 doc 行里）。

### 4.10 reindex / backfill

- `reindex_collection()` 的 `list_docs()`（`ingest.py:799`）只看资料库；note 分支（`834-869`）改为遍历 `notes.list_notes()`/notes 库的 doc；
- `_set_index_meta()` 要按库调用（资料库一份、笔记库一份）；
- `_prune_embed_cache()` 两库各一次（`ingest.py:922`）；
- `backfill_vectors()`（`945-1011`）加 `role` 或对两库各跑一次；
- `service.reindex()`（`1592-1688`）的 `mode=vectors` 同时补两库；`docs` 过滤只针对资料（笔记用 note_id）。

### 4.11 patch_collection（换模型）

现状：改 `embedding.model/dim` → `mark_stale("embedding_changed")` + `DELETE FROM vec`（`service.py:874-880`）。

拆后：

- 若笔记没有独立 `notes_embedding`（继承 collection）：两个库都要 `DELETE FROM vec` 并 `mark_stale`（注意笔记库 stale 语义是 `split_state`/`stale` 分开）；
- 若笔记有独立模型：只清资料库，笔记库不动；
- `rebuild_required` 提示要说明“资料向量与笔记向量将分别重算”。

### 4.12 notes CRUD

- `_index_note()` 写 notes.sqlite；`mark_fresh()` 改为写笔记库 meta（不再污染资料索引状态）；
- `create_note()` 的 dedupe 预查/唯一索引冲突回滚（`notes.py:219-223`、`265-276`）改查笔记库；
- `_slug_exists()` 仍要查资料库（`doc_by_slug`）+ 笔记文件，防止 `[[slug]]` 歧义；
- `get_note()`/`update_note()`/`list_notes()` 全部走笔记库；
- `list_docs` 若要保持“文档列表里能看到笔记”，服务层合并两个库的结果（带 `kind`），否则前端文档列表会少 7 行。

### 4.13 兼容与版本门禁

- 旧版本 daemon 读 `index.sqlite` 会把笔记当 0 条（doc 行已移走），不会报错但会“静默丢笔记”，比报错更糟。
- 能做的只有两件事：①本版本在 `store.py:454-470` 新增 `format_version > FORMAT_VERSION` → 拒绝打开（`unsupported_version`），让**此后发布的版本**在降级时拒绝；②把 `collection.json.format_version` 升到 2 并写 `index_layout`，同时在升级说明里写明“回退旧版本会显示 0 条笔记，需先 `--rollback`”。
- **已经发布的旧版本没有这段校验，无法被 `format_version` 拦住**——这一点必须如实写进发布说明，不能宣称“旧版本会拒绝”。若确实需要旧版本可用，只能做一次性双写过渡（保留 note 的 doc 行，但清空其 chunk/vec），代价是旧版本能看到笔记列表却搜不到。
- `notes.sqlite` 对旧版本完全不可见，不会损坏；风险只在“旧版本显示 0 条笔记”。

---

## 5. 风险清单

| # | 风险 | 影响 | 缓解 |
| --- | --- | --- | --- |
| R1 | 跨文件非原子：md 写完、notes.sqlite 未更新（或反之） | 检索缺/旧一条笔记 | md 真相 + 读取/启动时比较 frontmatter.rev 与 note.rev，懒重建；`/notes` 报 `index_error` |
| R2 | chunk id 冲突（两库各自从 1 开始） | `get_chunk` 取错块、RRF 串 id | 迁移用 2^40 基址；新笔记从 `MAX(id)+1` 且不低于基址；加回归测试 |
| R3 | 半迁移（两库都有 / 都没） | 同一条笔记出现两份或消失 | §3.3 状态机 + 启动自愈；迁移命令幂等 |
| R4 | dedupe_key 只存在 DB，md 无 | 重建后重复笔记无法拦 | 迁移前写 sidecar/备份表；重建时回填；缺失则显式降级告警 |
| R5 | 回滚使用备份表撞 id | 主键冲突/数据错乱 | 默认“从 md 重建”回滚；备份表仅审计 |
| R6 | 旧版本看不到笔记 | 用户以为丢数据 | `format_version` 门禁 + 升级说明 |
| R7 | 配额漏算 notes.sqlite / 备份目录 | 磁盘用量偏小 | 补 CATEGORIES、protected、usage；备份目录单独列 |
| R8 | 向量矩阵缓存签名不含 notes DB | 笔记改动后仍用旧矩阵 | 签名加 role 与 notes.sqlite mtime/size |
| R9 | 删除顺序导致悬空 | 检索到已删笔记 | 先删库行再删文件；启动时扫 `doc` 无 md 的 note 并标 error/清理 |
| R10 | 笔记与资料模型不同 | 分数不可比、状态口径混乱 | 融合只按 rank（RRF），不混合原始分数；`vector_stats` 按库 |
| R11 | 迁移在 daemon 运行时执行 | 与写请求交错、唯一索引冲突 | daemon 启动期持锁执行；CLI 要求停止并检查端口 |
| R12 | `_index_note` 跨库失败后文件与库不一致 | 搜索结果旧 | 可重入 + rev 懒重建 + `create_note` 失败时保留文件并返回可修复状态 |
| R13 | trigram 在 notes 库不可用 | 笔记关键词召回退化 | 复用 `db.trigram_ok` + `meta.trigram`，搜索走 LIKE 兜底 |
| R14 | 迁移后 `list_docs` 行为变化 | 面板文档数从 51 变 44 | 服务层合并两库；e2e 断言总数 |
| R15 | SQLite 文件数增加导致备份脚本漏 | 备份缺笔记索引 | 备份文档明确列 `notes.sqlite*`；可加 `Store.index_files()` 统一枚举 |

---

## 6. 测试用例清单

### 6.1 单元（db/store）

1. `CollectionDB(notes_path)` 建库后 schema 与 `index.sqlite` 完全一致（对象名集合相等）。
2. `counts()` 在资料库返回 `notes=0`，在笔记库返回 `docs=0`。
3. `vector_stats()` 两库各自状态正确（empty/ok/model_mismatch/partial）。
4. `delete_doc()` 对 note 只删笔记库 + 文件，资料库不受影响。
5. `_ensure_current()` 对 notes.sqlite 的 inode 替换同样生效。

### 6.2 迁移

6. 真实 baroque 副本：迁移后计数 44/19668/19668 + 7/47/47；`doc.sha256`、chunk 多重集、vec 数量/维度/model、note.rev/sources/dedupe 全等。
7. 幂等：连跑两次，第二次零变更（行集与 meta 时间戳符合预期）。
8. 中断注入：Phase 3 每条笔记之间 `os._exit`，重启后自愈到 SPLIT。
9. 半迁移：手工造 `BUILDING`（notes 有、flag 无、旧行已在）、`CLEANUP`（flag 有、旧行在）两态，启动后都收敛到 SPLIT 且无重复。
10. 旧行删除后立刻回滚：sidecar 回填 dedupe_key，重建后 dedupe 仍生效。
11. 缺 md：迁移保留行并标 error；`REBUILD_NOTES` 时该条不丢。
12. latin 空库：迁移不建脏文件、不报错，首条笔记落在 `BASE`。
13. 迁移后 `index.sqlite` 资料 chunk id 完全不变（基线对比）。

### 6.3 检索

14. `target=sources` + hybrid + 有向量时，结果不含任何 note（**当前缺陷的回归测试**，`search.py:501-518`）。
15. `target=notes` 只含笔记；`line=<某线>` 只含该线笔记。
16. 构造 source chunk id 与 note chunk id 相同值，`get_chunk` 各自取对（偏移保证不冲突）。
17. RRF 融合：两库各一条 rank 1，最终分数按合并后的 rank 重新编号，不出现双 rank 1。
18. 引用：note → `[[slug]]`，source → `[[slug#pN]]` 不变（`search.py:353-363`）。
19. 关掉 embedding key：关键词仍可检索两库；`needs_embedding` 分别上报。

### 6.4 写入与生命周期

20. 新建笔记：只写 notes.sqlite；md frontmatter rev 与 note.rev 一致；dedupe_key 重复 POST 返回已有（`notes.py:295-300`）。
21. 编辑笔记：`base_rev` 冲突返回 409；成功后旧内容搜不到、新内容可搜；资料索引 `last_indexed_at` 不被笔记编辑改动。
22. 删除笔记：文件与两个库都干净；重建 catalogue 不受影响。
23. 删除资料：笔记库不变；`_referenced_rel_paths()`（`service.py:1216-1231`）行为不变。
24. 换模型：两库 vec 清空、状态 stale；`reindex full` 后两库恢复 ok；`mode=vectors` 能补两库缺口。
25. `notes.sqlite` 手工删除/损坏：启动后从 md 重建，资料搜索全程可用。
26. 并发：迁移 CLI 在 daemon 运行时拒绝；daemon 内迁移持 `col.lock`，期间检索仍可读 WAL。

### 6.5 配额与宿主

27. `storage.usage` 含 `notes.sqlite*`；`prune` 不删两个库；保护名单拦截直接删除。
28. `summary` JSON 同时含 `vectors` 与 `notes_vectors`、`notes_index_status`；`index.js` 旧字段仍能渲染。
29. `tests/e2e.py:410-414` 改为断言“每 collection 两套库”，并新增笔记计数断言。
30. `tests/jobs_quota.py:212-214` 的 `col.index_path` 语义不变；新增 notes 索引文件断言。

---

## 7. 实施顺序与改动量

1. **第 1 步（只读准备）**：`Collection.notes_index_path` / `notes_db` / `ensure_layout()` + 状态机；不动现有写入。（0.5 天）
2. **第 2 步**：迁移脚本 + sidecar + 备份表 + 校验；先在 baroque 副本上跑通，再对 latin 空库跑。（1 天）
3. **第 3 步**：把笔记写入/读取切到 notes.sqlite（`notes.py`、`service._find_note/list_notes`、`delete_doc` 路由）。（1 天）
4. **第 4 步**：检索双库（search/vector_math）+ 修掉向量通道过滤缺陷。（1 天）
5. **第 5 步**：状态/统计/配额/关闭/宿主字段 + 兼容门禁。（0.5 天）
6. **第 6 步**：测试（迁移 2 天里含崩溃注入；检索与生命周期 1 天）。

预计 4–5 人日（不含评审）。真正的风险集中在第 2、3 步的边界（半迁移、dedupe、删除顺序），而不是代码量。

---

## 附录 A：必须改的函数清单

### 必改（B 方案）

| 文件:函数（行） | 改动 |
| --- | --- |
| `store.py:Collection.index_path`（96-98） | 新增 `notes_index_path` |
| `store.py:Collection.db`（147-157） | 新增 `notes_db` 懒加载（同一 `CollectionDB`，不同 path） |
| `store.py:Collection.index_status`（162-181） | 保留为资料口径；新增 `notes_index_status` |
| `store.py:Collection.mark_stale/mark_fresh`（192-211） | 增加 `role`/目标库参数 |
| `store.py:Collection.summary`（228-263） | 合并两库 counts/vectors，输出 `notes_*` 字段 |
| `store.py:Collection.vector_summary`（265-307） | 支持按库调用（加 db 参数） |
| `store.py:Store.create_collection`（527-547） | 同时建空 `notes.sqlite` 与两份 meta |
| `db.py:insert_chunks`（651-677） | 支持笔记库 id 基址（新增 `id_base` 或笔记专用插入） |
| `ingest.py:_set_index_meta`（311-317） | 按库写 meta |
| `ingest.py:embed_chunks`（320-402） | 按库删/写 vec 与 embed_cache |
| `ingest.py:reindex_collection`（790-923） | note 分支走 notes 库；两库 meta/prune |
| `ingest.py:backfill_vectors`（945-1011） | 支持两库补算 |
| `notes.py:_index_note`（99-190） | 写 notes 库；`mark_fresh` 指向笔记库 |
| `notes.py:create_note`（193-292） | dedupe 查笔记库；IntegrityError 处理；md 先写 |
| `notes.py:_doc_row/get_note/update_note/list_notes`（303-446） | 全部走笔记库 |
| `notes.py:_slug_exists`（34-41） | 保留查资料库 + 笔记文件 |
| `search.py:_run_match/_run_like`（243-294） | 加 db 参数 |
| `search.py:_vector_hits`（315-346） | 按库召回 |
| `search.py:search`（424-595） | 双库召回、`(kind,id)` 键、按库 status/trigram |
| `search.py:get_chunk/_find_doc/outline`（618-691） | 双查/按 kind 路由 |
| `vector_math.py:_index_path/_signature/_load_matrix/top_hits`（39-152） | 加 role/db，缓存签名含两库 |
| `service.py:list_docs`（941-1063） | 两库合并/统计 |
| `service.py:_find_doc/_find_note`（1065-1076、1344-1355） | 双查 |
| `service.py:delete_doc`（1115-1168） | 按 kind 路由到对应库 |
| `service.py:patch_collection`（874-880） | 换模型时按库清 vec/mark stale |
| `service.py:reindex`（1592-1688） | 两库/两模式 |
| `service.py:close`（2147-2166） | 关闭两个连接池 |
| `quota.py:CATEGORIES/_index_files/_PROTECTED_NAMES/usage/prune`（14-31、57-60、79-100、248-252） | 覆盖 notes.sqlite |
| `scripts/`（新增） | `migrate_notes_split.py`：detect/backup/build/verify/delete/mark，支持 `--dry-run`、`--rollback` |

### 不需要改

| 文件:函数 | 原因 |
| --- | --- |
| `catalogue.py:_source_docs`（318-332） | 已 `kind="source"` 过滤 |
| `ingest.py:index_catalogue`（734-787） | 只写资料 |
| `ingest.py:apply_extracted`（657-728） | OCR 只针对资料 |
| `pdflink.py`（1037、1258）、`legacy_qa.py`（345、408） | 只处理 source |
| `chunking.py:build_note_chunks`（269） | 纯函数 |
| `embed.py`（21、23） | 与存储无关 |
| `httpd.py`（704-711、720-736） | 路由不变（笔记仍走 `DELETE /docs/{id}` 与 `/notes`）；按 kind 选库在 `service`/`notes` 层完成，不需要新端点 |
| `index.js`（764/798/821/836） | 只读 JSON，字段向后兼容 |
| `scripts/import.mjs`（231） | 走 HTTP API，不直连 SQLite |

## 附录 B：建议的 JSON 形状（additive）

```json
{
  "index_status": "ok",
  "notes_index_status": "ok",
  "last_indexed_at": "2026-11-30T08:49:55+08:00",
  "notes_last_indexed_at": "2026-11-30T08:49:55+08:00",
  "docs": 44,
  "notes": 7,
  "chunks": 19668,
  "vectors": {"count": 19668, "dim": 1024, "status": "ok"},
  "notes_chunks": 47,
  "notes_vectors": {"count": 47, "dim": 1024, "status": "ok"},
  "needs_embedding": false,
  "notes_needs_embedding": false
}
```

旧键全部保留，新键只增不改；宿主（`index.js:792-804`）与 MCP 不需要同步修改即可显示资料口径，后续再补笔记口径。
