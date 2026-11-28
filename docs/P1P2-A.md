# P1/P2 批次 A：daemon 修复报告

日期：2026-11-28
作用域：`server/kb/{service,httpd,db,registry,pdflink,catalogue,quota,ingest,jobs,frontmatter,chunking,embed,util,store}.py`、
`server/butlerd.py`、`server/ocr/run.py`、`tests/{e2e,pdf_catalogue,jobs_quota,ocr_core}.py`、本报告。
未修改 `server/mcp_server.py`、`server/kb/lines.py`、`index.js`、`src/host/*`、`client/*`、`package.json`、`docs/API.md`；
未使用真实知识库写入，未重启/杀掉真实 daemon（pid 9991）。

## 1. 基线与最终结果

| 套件 | 基线（开工实测） | 修复后 |
|---|---|---|
| `tests/e2e.py` | 76/76 | **80/80** |
| `tests/pdf_catalogue.py` | 138/138 | **164/164** |
| `tests/jobs_quota.py` | 66/66 | **104/104** |
| `tests/ocr_core.py` | 179/179 | **179/179** |

最终一次完整运行（2026-11-28，`server/.venv/bin/python`，3.11.4）：

```
server/.venv/bin/python tests/pdf_catalogue.py   # 164 项检查，0 项失败
server/.venv/bin/python tests/jobs_quota.py      # 104 项检查，0 项失败
server/.venv/bin/python tests/ocr_core.py        # 179 项检查，0 项失败
server/.venv/bin/python tests/e2e.py             # 全部 80 项通过
```

13 项中 13 项完成；没有需要真实库重导入才能验收的项。唯一未执行的是
`scripts/check-pdf-jump.mjs`（原因与替代证据见 §4），不算代码缺口。

## 2. 逐项结果

### P1-D1 中文文件名 PDF 下载 — done

- 症状：`service.doc_pdf` 把原始文件名塞进 `Content-Disposition`，`httpd._send_raw`
  在 200 响应头阶段用 latin-1 编码，中文触发 `UnicodeEncodeError`，客户端看到
  “Header without colon”。
- 修复：`server/kb/service.py:42` 新增 `_content_disposition(name)`，输出
  `inline; filename="<ASCII fallback>"; filename*=UTF-8''<percent-encoded>`；
  `server/kb/httpd.py:38` 新增 `_latin1_header`，所有响应头编码失败时替换而不是抛异常
  （`server/kb/httpd.py:266`）。因此不会再出现“200 已发、补 500”的路径。
- 测试：`tests/e2e.py:1037` `中文文件名 PDF 下载头（RFC 5987 + ASCII fallback）`，
  上传 `中文谱例.pdf`（无空格，避免 `sanitize_name` 把空格规范成 `-`），断言 200、
  `filename*=UTF-8''%E4%B8%AD%E6%96%87%E8%B0%B1%E4%BE%8B.pdf` 存在、
  `filename*` 之前只有 ASCII、响应体以 `%PDF` 开头。

### P1-D2 OCR 写回持 `col.lock` — done

- 修复：`server/kb/service.py:1616` 只把
  `ingest.apply_extracted(...)` + `catalogue.invalidate_anchors` 的写回段包进
  `with col.lock:`（`:1635`）。OCR 的 prepare/sample/batch/assemble/qa 仍在锁外，
  避免长时间阻塞 upload/reindex/patch_note；同一把 `RLock` 可重入，不会自锁。
- 测试：`tests/jobs_quota.py` `test_ocr_writeback_lock`。用假 OCR 模块记录
  `col.lock._is_owned()`：识别阶段必须为 `False`，`apply_extracted` 包装器记录写回
  阶段必须为 `True`；同时断言任务完成、正文含探针、`anchors.jsonl` 被失效。

### P1-D3 SQLite COMMIT 失败 — done

- 修复：`server/kb/db.py` `_Tx.__exit__`（约 `:750`）。`exc_type is None` 时
  单独捕获 `COMMIT` 的 `sqlite3.Error`，尽力 `ROLLBACK` 后**重新抛出**；不再
  `ROLLBACK + pass` 后让 API 返回 200。事务体内异常仍原样传播。
- 测试：`tests/jobs_quota.py` `test_db_commit_failure_raises`。事务里手动
  `COMMIT` 再退出上下文，断言 `sqlite3.Error` 抛出、连接仍可用、已提交探针行仍在。

### P1-D4 registry 高版本保护 — done

- 修复：`server/kb/registry.py:102` 新增 `_assert_mutable()`；`load()` 遇到
  `version != 1` 或非 dict 时置 `invalid=True`/`invalid_version`，`save()` 及
  `register/remove/set_default/relocate/touch` 全部先拒绝写入（`:86,142,169,182,193,203`）。
  错误为 `invalid_store`（400），消息说明“版本不受支持，停止写入，请先备份/升级”。
  `service.py:488/513/545/614` 在 create/join/relocate/remove 的副作用之前也检查，
  避免先建目录再失败。
- 测试：`tests/jobs_quota.py` `test_registry_high_version_guard`。写 version=2 的
  registry.json，断言 `invalid=True`、`invalid_version=2`、`save()` 抛 `invalid_store`、
  文件字节未变、`Service.create_store` 抛 `invalid_store` 且没有创建目标目录。

### P1-D5 `attach_pdf(copy=true)` 流式复制 — done

- 修复：`server/kb/pdflink.py:914` 新增 `_stream_copy`：按 1MB 块复制到目标目录的
  `.tmp-pdf-*.part`，`fsync` 后 `os.replace` 原子替换；`:887` 新增
  `_validate_pdf_path`（fitz 直接打开路径）；`:1082` 新增
  `_ingest_pdf_from_path`，保留 sha256/重复文件/`originals/` 命名/`detect_spread(path)`
  逻辑。`attach_pdf(copy=True)` 改走这条路径，不再 `read(MAX_LINK_BYTES+1)` 整本进内存。
- 测试：`tests/pdf_catalogue.py` D5 块。32MiB 临时文件复制后大小/hash 一致；
  `tracemalloc` 峰值 2,107,350 字节（<8MiB 阈值）；`_validate_pdf_path` 对非 PDF
  抛 `bad_request`；`_ingest_pdf_from_path` 返回 `doc_id None` 且 `rel_path` 在
  `originals/`；复制后 `meta.pdf.rel_path` 指向新副本。

### P1-D6 4MB JSON 限额与连接边界 — done

- 修复：`server/kb/httpd.py`。所有读体入口继续先看 `Content-Length` 再读；
  `_read_chunked` 用 `_CHUNK_SIZE_RE`（`:35`）只接受 1–16 位十六进制长度，
  拒绝 `-1`/`+1`/`0x10`，并在每块后校验 CRLF（`:344`）。新增最小连接保护：
  `MAX_CONCURRENT_REQUESTS=64`、`REQUEST_TIMEOUT_S=30`（`:29,31`）、
  `BoundedSemaphore` 限流（`:71`），超限直接回 503 `db_busy` + `Retry-After: 1`；
  `Handler.timeout` 与 `socket.timeout` 静默断开（不再尝试写 500）。
- 测试：`tests/e2e.py` 的 `chunked 超大 JSON 请求体有界拒绝`（5MB → 413
  `too_large`）、`chunked 负分块长度被拒绝`（-1 → 400 `bad_request`），以及原有
  `超大 JSON 请求体预先拒绝`、keep-alive 不被 chunked 残余污染。

### P1-D7 OCR 3 页段 — verified

- 审计怀疑 `server/ocr/run.py` 的 4 页门槛会丢掉 3 页段。现状：`:862`
  已是 `if len(covered) < 3: continue`，注释明确写“3 面即可拟合，4 会静默丢掉
  真实书末尾短段（P1-D7）”。
- 证据：`tests/ocr_core.py:414` `test_offset_page_map` 构造
  folios `[1,2,3,9,10,11]`，断言 `meta.segs == [[1,3,0],[4,6,5]]`（两个 3 页段）、
  书页 `[1,2,3,9,10,11]`、jump `{"pdf":4,"offset":5}`；该函数在 `main()` 的
  `:738` 被调用，`tests/ocr_core.py` 最终 179/179。没有语义冲突，无需改代码。

### P1-D8 anchors 缓存失效 — done

- 修复：`server/kb/catalogue.py:791` 新增 `invalidate_anchors(collection)`，
  删除 `catalogue/anchors.jsonl`（不存在/IO 失败返回 False，不抛）。调用点：
  上传成功后（`service.py:1005`，锁内）、删除资料后（`:908`）、OCR 写回后（`:1635`）。
  查询时 `anchors()` 发现缓存不存在会按当前 docs 重算，所以“上传后立即可见”不再
  依赖手动重建。
- 测试：`tests/e2e.py:930` `上传后 anchors 缓存立即失效`。先重建 catalogue，
  断言 `anchors.jsonl` 存在；再上传含锚点的 md，直接 GET anchors，断言标签
  `99 缓存探针` 立刻出现（解析器会去掉 `Ex. ` 前缀，故用 `startswith`）。

### P1-R4 旧书跨页公式兜底 — done

- 修复：`server/kb/pdflink.py:704` `parse_segment_formulas` 解析
  `pdf a-b: book = n × pdf ± m` 分段；`:748` `_pdf_from_segment_formula` 对每段先
  校验书页落在 `n*a+m .. n*b+m`，再算 `pdf = floor((book - m) / n)` 并校验落在
  `a..b`，按原文顺序取第一个匹配段。`book_page_to_pdf` 仅在
  `kind == "unknown"` 且逐页映射未命中时兜底（`:804`）。含省略号/“逐页见”的截断
  raw 直接放弃，返回 `None`，绝不猜。
- 测试：`tests/pdf_catalogue.py` R4 块使用真实 `/pdfinfo` 的 new Bach meta
  （pages 164、spread、book_pages `[2,444]`、raw 三段公式）：
  p48→28、p49→28、p50→29、p51→29、p96→52、p97→52、p98→53、p99→54、p100→55、
  p146→78、p444→164、p446→None；`{"99":99}` 映射仍优先；compendium_zh 的
  16 段截断 raw → None；`bach_precepts_1994` 的 spread 映射 identity 不变
  （p48→48、p51→51）。`scripts/check-pdf-jump.mjs` 未执行，见 §4。

### P2-09 trash TTL 按删除时间 — done

- 修复：`service.py:54` 新增 `_stamp_trash_time`，`_trash_file`（`:980`）和
  `remove_collection` 的目录搬迁（`:952`）在 `os.replace` 后把顶层条目 mtime
  写成当前时间。`quota.prune`（`server/kb/quota.py:154`）改为按**顶层条目**
  （文件或整个 collection 目录）mtime 判断 14 天 TTL，不再看目录内部旧文件 mtime；
  删目录时用 `_delete_file` 逐个删并遵守预算，最后清空目录。
- 测试：`tests/jobs_quota.py` `test_trash_ttl_follows_delete_time`。构造内部文件
  mtime 为 -15 天、顶层目录 mtime 为现在的回收站条目，prune 后 `freed_bytes=0`
  且目录仍在；把顶层目录 mtime 改成 -15 天后才删除并至少释放 40 字节；
  `_stamp_trash_time` 可刷新 mtime。

### P2-10 embed_cache 只增不删 — done

- 修复：`server/kb/db.py:643` 新增 `embed_cache_prune(model,max_rows,max_age_s,dry_run)`：
  按 `created_at` 删过期行，再按模型保留最新 `EMBED_CACHE_MAX_ROWS=50000` 行；
  `created_at` 由 `embed_cache_put` 写入（`:712`），旧库通过
  `_migrate_embed_cache_time`（`:314`）补列。只删 `embed_cache`，不碰 `vec`，
  仍在用的向量不会失效。清理点：`quota.prune`（`:220`）、
  `ingest.reindex_collection`/`backfill_vectors` 末尾的 `_prune_embed_cache`
  （`server/kb/ingest.py:825`），失败不影响主流程。
- 测试：`tests/jobs_quota.py` `test_embed_cache_prune`。10 天前的行按
  `max_age_s=86400` 删除、新行保留；每模型上限 3 行时只留最新 h3/h2；
  先写 `vec` 再 prune，`vector_stats` 计数仍为 2（证明不误删向量）。

### P2-11 daemon 杂项 — done

- 外部 PDF 路径：`server/kb/pdflink.py:637` 外部分支校验非空、NUL、`~` 展开后
  必须是绝对路径，`os.path.normpath`，相对路径抛 `path_escape`。
- frontmatter 引号：`server/kb/frontmatter.py:115` 先判断 `_is_quoted`，`"123"`
  保持字符串、`"null"` 保持 `"null"`；裸 `123`/`null` 仍转 int/None。
- `_heading_before`：`server/kb/chunking.py:88` 改用 `bisect_right`，不再每个
  chunk 线性扫标题表。
- `remove_collection`：`server/kb/service.py:931` 把“最后一个资料库”检查移入
  `with store.lock:`，与删除动作同一临界区。
- `job.error`：`server/kb/jobs.py:330` traceback 只进日志
  (`log.error(..., exc_info=True)`)，job detail 只保留 `{"error": 类型名}`。
- `KB_TOKEN`：`server/butlerd.py:82` 环境变量优先于 `--token`，`--token` 保留兼容。
- 测试：`tests/jobs_quota.py` `test_p2_11_daemon_helpers`（frontmatter、二分标题、
  KB_TOKEN env 优先与 --token 兼容）、`test_job_error_has_no_traceback`
  （job.error 无 `Traceback`/`File "`，保留异常类型）。

### P2-12 daemon 契约 — done

- 错误码口径以 `server/kb/errors.py` 的 `CODE_STATUS` 为准，未改实现去迎合旧文档。
  `tests/jobs_quota.py` `test_error_code_contract` 锁定 16 个 code 的状态；
  `tests/e2e.py` 把无密钥 `GET /provider/models`、`POST /provider/probe`、切换
  embedding 模型的期望收紧为 HTTP 403；未带 token 也断言 403。
- prune 返回结构实现为 `{freed_bytes, removed:[相对路径], dry_run}`，
  `test_quota_usage_and_prune` 增加精确 key 断言；与文档差异只记录在 §5，未改实现。
- 每 collection 的 `embedding.base_url`：`server/kb/embed.py:28` 新增
  `normalize_base_url`（空/非 http(s) → `provider_error`）；`_post`
  （`:132`）、`embed`、`embed_query`、`rerank` 接受可选 `base_url`；
  `ingest.embed_chunks` 传 `collection.embedding.base_url`（`:266,305`），
  搜索向量查询传同一值（`search.py:322`），rerank 传 `collection.rerank.base_url`
  （`:563`）。未传时仍用 Provider 全局 base_url。
- 测试：`tests/jobs_quota.py` `test_embedding_base_url_per_collection` 用假
  `_post` 记录请求：`embed_chunks` 的所有 `/embeddings` 都带 collection 的
  `https://collector.example/v1` 和 model，rerank 走 `/rerank` 且带 base_url。

## 3. 接口形状变化（旧 → 新 + 调用方）

| 位置 | 旧 | 新 | 调用方 |
|---|---|---|---|
| `GET /docs/{id}/pdf` 响应头 | `inline; filename="<原始中文>"`（随后 500/断连） | `inline; filename="<ASCII>"; filename*=UTF-8''<pct>` | 客户端阅读器/浏览器下载、e2e；老客户端继续读 `filename` |
| registry 写入（create/join/relocate/remove/register） | version≠1 时静默改写成 version 1 | 抛 `invalid_store` 400，detail `{path,version}`，文件原样保留 | Host 建库/加入库流程（批次 C）、butlerd service |
| HTTP 并发 >64 | 无上限，慢连接可拖爆线程 | 503 `db_busy` + `Retry-After: 1` | Host/client HTTP 层应把 503 视为可重试 |
| chunked 分块长度 | `int(size,16)` 接受 `-1`/`0x10` | 非 1–16 位十六进制 → 400 `bad_request`；缺 CRLF → 400 | 所有走 chunked 的客户端 |
| `GET /jobs/{id}` 的 `error.detail` | 可能含 `{traceback: "..."}` | `{error: "ValueError"}`，栈只进日志 | 客户端任务面板（只展示 message 则无需改） |
| `Provider.embed/embed_query/rerank` | 只用全局 `base_url` | 新增可选 `base_url` 参数（wire 形状不变） | `ingest.embed_chunks`、`search._vector_hits`、rerank |

未改返回结构：anchors 仍 `{anchors:[...]}`；prune 仍
`{freed_bytes,removed,dry_run}`；错误码集合与 `CODE_STATUS` 未变。

## 4. 未执行项与风险

- `scripts/check-pdf-jump.mjs` 未执行：它默认打真实 daemon（pid 9991），
  而真实 daemon 是旧构建，重启它违反本批约束；用临时 daemon 则需要把真实
  仓库注册进临时 runtime 并产生 audit 写入，同样不允许。替代证据：
  `tests/pdf_catalogue.py` 的 R4 单测（真实 meta 结构 + 三段公式全部向量）与
  `tests/e2e.py` 的 PDF `pdfinfo?page=` / Range / 中文下载链路。建议 D 在
  可重启的验收环境补跑一次 mjs。
- 真实库未做上传/OCR/删除写操作，因此 P1-D8、P2-09 的真实书验证只在临时库完成；
  真实库行为需等 D 环境验收。
- `remove_collection` 的“最后一个库”并发窗口已用同一把锁消除，但没有线程级
  并发测试（只能靠代码审查），未标记为阻塞。

## 5. 需要文档同步（只记录，不改 `docs/API.md`）

1. `docs/API.md` §2 错误码表：`missing_credentials` 文档 400 → 实现 403；
   `provider_error` 文档 502 → 实现 503；`stale_index`/`interrupted` 文档
   503/200 → 实现 409/409；`no_match` 文档 200 与实现一致（确认保留）。
2. 文档列了 `daemon_down 503`，但 `errors.CODE_STATUS` 没有该 code，daemon 也
   不会发出；需决定是补实现还是删文档行。`db_busy` 503 已实际用于并发限流与
   SQLite busy。
3. prune（约 line 263）：文档 `{removed:[{path,bytes,reason}],freed,kept}`，
   实现 `{freed_bytes,removed:[相对路径],dry_run}`。
4. anchors（约 line 256）：文档 `{anchors,total}`，实现只有 `{anchors}`。
5. PDF 下载（约 line 240）：补充 `filename*=UTF-8''...`（RFC 5987）与 ASCII
   fallback 的说明。
6. 每 collection `embedding.base_url`/`rerank.base_url` 已生效，文档若写“未生效”
   需要更新；`Provider` 新增可选 `base_url` 参数（内部 API，不必写进 HTTP 文档）。
7. job error（约 line 218）：可补一句 detail 不再包含 traceback。

## 6. 跨批次事项

- 批次 C：`butlerd.py` 已支持 `KB_TOKEN` 环境变量且优先于 `--token`。Host 改
  `index.js` 时应通过 env 传 token，`--token` 继续可用；不要删 CLI 参数。
- Host/client：处理 503 `db_busy`（带 `Retry-After: 1`）的重试/提示；下载中文
  文件名时优先读 `filename*`；如果任务面板展示过 `error.detail.traceback`，
  需改为只显示 message（detail 现在只有异常类型）。
- 其他批次若也改 `server/kb/httpd.py` 的限流/超时，注意 64 并发与 30s 超时是
  本批最小实现，未做可配置化。

## 7. 主要改动文件

`server/kb/service.py`、`server/kb/httpd.py`、`server/kb/db.py`、
`server/kb/registry.py`、`server/kb/pdflink.py`、`server/kb/catalogue.py`、
`server/kb/quota.py`、`server/kb/ingest.py`、`server/kb/jobs.py`、
`server/kb/frontmatter.py`、`server/kb/chunking.py`、`server/kb/embed.py`、
`server/kb/search.py`、`server/butlerd.py`、
`tests/e2e.py`、`tests/pdf_catalogue.py`、`tests/jobs_quota.py`。
