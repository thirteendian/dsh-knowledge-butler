# 笔记模型升级路线：拆库、命题层与复习调度

- 调研任务：task-3（只读，不改代码）。
- 日期：2026-11-30。
- 前置结论（session-ae3a62b3）：笔记要从「段落文章」升级为 **claim 命题层 + 有类型的 edge + 双时间 + 复习调度**；claim 必须内联在 markdown 受控块里，DB 只是投影。用户先要求把笔记 embedding 从资料 embedding 中拆出来，本文给出拆库之后笔记系统本身的模型与分期。
- 阅读范围：`server/kb/notes.py`、`frontmatter.py`、`chunking.py`、`lines.py`、`db.py`、`service.py`、`mcp_server.py`、`src/host/agent.js`、`docs/API.md`、`README.md`、`tests/e2e.py`。

## 0. 结论摘要

1. **拆库是 P0，不是优化项**。当前向量检索没有 target/line 过滤（`server/kb/search.py:315-346`），只有词法通道过滤（`server/kb/search.py:230-240`）；`target=notes` 在向量模式下仍会召回资料块，citation 形态也会错（`server/kb/search.py:353-363`）。
2. **文件仍是唯一真相**：6 个 note 字段写 frontmatter，claim 写正文受控块；`notes.sqlite` 的内容投影（`note_index`/`note_chunk`/`claim`/`claim_evidence`/`edge`/`slot`）可由 md 全量重建。`review`/`retrieval_log` 是运行状态与历史，**不承诺**从文件重建。现有 `ingest.reindex_collection` 已经有按文件重建笔记的路径（`server/kb/ingest.py:834-866`）。
3. **claim 不能放 frontmatter**：现有解析器要求 key 行不缩进、列表项必须缩进、不支持嵌套 dict、重复键后者覆盖（`server/kb/frontmatter.py:146-176`）。一条 claim 一个 info string 为 `kb-claim` 的 fenced block，块内直接复用 `frontmatter.parse_block`，代价最小。
4. **claim 向量和 note chunk 向量同库不同表**：输入、过滤条件、重建频率、结果语义都不同，但共用同一个 provider/model，因此分数仍可比较、可在查询期融合（§7）。
5. **P0 字段先落 frontmatter，投影列后落 notes.sqlite**：旧笔记读取时给默认值，**不自动回填、不批量重写 md**。
6. **agent 写入的 claim 一律 `status=proposed`，edge 随 claim 继承**；解析器缺省也是 proposed，`active` 必须显式写。审核前不进入默认检索。
7. 分期边界：P0 拆库+字段 → P1 检索与 note 专用能力 → P2 claim/edge/图查询 → P3 复习调度/检索日志。P2 依赖 P0 的 `notes.sqlite`，**不要在 P0 之前先建 claim 表**，否则要迁移两次。

## 1. 现有模型与索引路径

### 1.1 文件形态与写入链路

- 笔记文件是 `<collection>/notes/<slug>.md`（`server/kb/notes.py:244`），frontmatter + markdown 正文。slug 与资料共用一个命名空间：创建时同时查 `notes/*.md` 与 `doc_by_slug`（`server/kb/notes.py:34-41`）。
- frontmatter 固定键序 `NOTE_ORDER = (id,title,collection,line,type,tags,sources,created,updated,rev)`（`server/kb/frontmatter.py:23-34`）；`render` 先按 `NOTE_ORDER`，未知键按字母序追加（`server/kb/frontmatter.py:209-225`）。标量支持 null/bool/int/float/行内列表，**不解析行内 dict**（`server/kb/frontmatter.py:115-134`）；`parse_block` 拒绝缩进的 key 行（`:158-159`），但 key 值为空时会消费缩进的 `- item`（`:166-171`）。
- `_file_text` 只做 `frontmatter.render(meta) + body` 并保证结尾换行（`server/kb/notes.py:82-86`）。
- `_read_file` 返回 `(meta, body, raw, error)`；frontmatter 坏掉只标 error，不自动修（`server/kb/notes.py:89-97`）。
- `create_note` 用固定键构造 meta（`server/kb/notes.py:232-243`），先原子写文件（`server/kb/notes.py:246`），再 `_index_note`；SQLite 唯一冲突时回滚并删除刚写的文件（`server/kb/notes.py:265-276`）。
- `update_note` 要求 `base_rev` 是 int（`server/kb/notes.py:339-340`），frontmatter 坏时直接 conflict、拒绝改写（`:349-353`），rev 不匹配 409（`:354-361`），`new_meta = dict(meta)` 保留未知键（`:363-366`），先写文件（`:368`）再重索引（`:390`）。
- `get_note` 每次都从 md 读，rev 以 frontmatter 为准，非 int 才回退 DB（`server/kb/notes.py:310-335`）。

结论：**现有代码已经把文件当真相、DB 当投影**。新增字段/claim 必须顺着这条链路走，不能反过来让 DB 先写。

### 1.2 索引链路

- `_index_note`（`server/kb/notes.py:99-190`）：
  - `build_note_chunks(body)`（`:119`）；
  - `sha256(body)` 写 `doc.sha256`（`:120`）；
  - 同一事务里写 `doc`（`:125-165`，`kind='note'`，`meta_json` 目前只用来放 `index_error`，见 `:141`/`:161`）、删旧 chunk（`:166`）、插新 chunk（`:167`）、upsert `note`（`:168-180`）、写 `dedupe_key`（`:181-183`）；
  - 提交后 `mark_fresh`（`:184`），再 `ingest.embed_chunks`（`:185-189`），embed 失败只 `mark_stale("embedding_failed")`。
- 切块：笔记按 `#` 标题切节，fence 内的 `#` 不算标题（`server/kb/chunking.py:208-266`）；`build_note_chunks`（`:269-295`）的 `page` 恒为 NULL、`heading` 是 `A > B` 路径，节上限 `NOTE_SECTION_LIMIT=1200`、下限 `NOTE_CHUNK_MIN=600`、重叠 `NOTE_OVERLAP=80`（`:30-32`）；大纲 `outline_nodes` 在 `:298-303`。
- DB schema：`doc`（`server/kb/db.py:157-180`）、`chunk`（`:182-193`）、`chunk_fts`（`:195-213`）、`vec`（`:215-220`）、`embed_cache`（`:222-229`）、`note`（`:231-238`，只有 `note_id/rev/created_at/updated_at/sources_json/dedupe_key`）。加列迁移的先例是 `_migrate_note_dedupe`（`:293-313`），幂等、失败只降级不炸库。
- embedding：`ingest.embed_chunks`（`server/kb/ingest.py:320-390`），缓存键是 `sha256(row["text"])`（`:351`），请求是 `provider.embed([batch[i]["text"] ...])`（`:371-375`）。**输入只有 chunk.text，不含 title/heading/tldr**；title 只在词法排序时乘系数（`server/kb/search.py:397-421`，`TITLE_BOOST=1.25`/`HEADING_BOOST=1.15` 在 `:26-27`）。
- 检索：`target` 过滤只拼进词法 SQL（`server/kb/search.py:230-240`）；向量 `_vector_hits` 直接全库点积（`server/kb/search.py:315-346`，底层 `server/kb/vector_math.py:119-140`），没有任何 `target`/`line` 过滤。三路 RRF 在 `server/kb/search.py:480-502`；按 `(doc_id,page,heading)` 去重取前 24（`:528-546`）；笔记 citation 是 `[[slug]]`（`:353-363`）。
- API/MCP：`GET/POST /collections/{id}/notes`（`server/kb/httpd.py:561-580`）、`GET/PATCH /notes/{id}`（`:720-739`）；service 层 `server/kb/service.py:1334-1409`；MCP 笔记工具 `server/mcp_server.py:1195`（list）、`:1234`（sample）、`:1425`（create）、`:1474`（append）、`:1511`（capture）；宿主直连工具 `src/host/agent.js:794-860`；`dedupe_key` 语义见 `docs/API.md:250-253`；笔记回归测试在 `tests/e2e.py:560-668`。

### 1.3 现有约束（直接加 claim 会踩的坑）

1. **frontmatter 表达不了 claim 列表**：没有嵌套、key 行不许缩进、列表项必须缩进、重复键覆盖（`server/kb/frontmatter.py:146-176`）。用 YAML 列表也只能放标量（`:115-134`），放不下 `{evidence, relation}` 这类结构。
2. **正文切块不认识 claim**：`build_note_chunks` 只看 `#` 标题（`server/kb/chunking.py:208-295`）。claim 块会被当成正文进 chunk，重复计分、污染向量。
3. **note 表没有状态/时间列**：`server/kb/db.py:231-238` 只有 rev/sources/dedupe_key，无法按 `status`/`valid_to` 过滤。
4. **`doc.status` 已被索引状态占用**（done/needs_ocr/failed 等），不能拿来表示笔记生命周期。
5. **`type` 是封闭五类** `concept/session/plan/speculation/answer`（`server/kb/notes.py:16`），MCP 枚举也写死这五类（`server/mcp_server.py:1195`）。不要用 type 兼职生命周期。
6. **`created/updated` 是记录时间，不是知识有效期**；双时间里的 world time 需要独立字段。
7. **`review_queue` 已经有了但没有调度器**：它是学习线 JSON 的普通字段（`server/kb/lines.py:19-26`、`:139-156`），patch 语义是追加去重（`:231-275`），没有 due 计算、没有复习结果。

### 1.4 为什么必须先拆库（实证）

| 证据 | 位置 | 后果 |
|---|---|---|
| `vec` 以 `chunk_id` 为键，笔记/资料共用一张表 | `server/kb/db.py:215-220` | 一个模型/维度配置同时管两类内容，无法分别重建 |
| 向量召回无 `target`/`line` 过滤 | `server/kb/search.py:315-346` | `target=notes` 可能返回资料页；`target=sources` 也可能返回笔记；citation 形态错（`search.py:353-363`） |
| `embed_cache` 共用，键是 chunk 文本 | `server/kb/db.py:222-229`、`server/kb/ingest.py:351` | 笔记改标题/加 tldr 不会改变向量；资料与笔记的缓存互相挤占 |
| `index_status` 只看一个 `index.sqlite` 的 meta | `server/kb/store.py:162-181` | 换笔记 embedding 模型会把整个资料库标 stale，反之亦然 |
| 全量重建遍历 notes，并调用同一个 `_index_note` | `server/kb/ingest.py:790-866` | 资料 reindex 与笔记生命周期耦合，无法独立操作 |
| 笔记与资料在同一个 `doc`/`chunk` 命名空间 | `server/kb/notes.py:34-41`、`server/kb/db.py:157-180` | 一次迁移/一次误删会同时影响两类内容 |

### 1.5 升级改造点清单

| 位置 | 现状 | 升级点 |
|---|---|---|
| `server/kb/notes.py:99-190` | body 直接切块 + 嵌向量；meta_json 只放 index_error | 解析 note 字段与 claim 块；写 notes.sqlite 投影 |
| `server/kb/notes.py:193-292` | create 用固定 meta 白名单 | 接收 6 个新字段；写 claim 块时校验/降级为 proposed |
| `server/kb/notes.py:338-400` | base_rev 冲突；保留未知 key | 新字段的 PATCH 校验；`superseded_by` 环检测 |
| `server/kb/notes.py:403-446` | list 只过滤 line/type/q | 加 status/include 过滤，返回 tldr/valid_to |
| `server/kb/chunking.py:269-295` | 只按标题切，page 恒 NULL | 加 head chunk；claim 块剔除；生成 embed_text |
| `server/kb/ingest.py:320-390` | hash/embed 都是 chunk.text | notes 走 embed_text + notes 自己的 embed_cache |
| `server/kb/search.py:315-346` | 向量无 target 过滤 | 按库路由：notes.sqlite / index.sqlite |
| `server/kb/frontmatter.py:23-34` | 10 个固定键 | 追加 6 个键（保持稳定 diff 顺序） |
| `server/kb/db.py:231-238` | note 表只有 rev/sources/dedupe | P0 起迁到 notes.sqlite 的 note_index；旧表退为目录投影 |
| `server/kb/store.py:162-181` | 单一索引状态 | notes.sqlite 独立 `meta`/stale/模型版本 |
| `server/mcp_server.py:1195`、`src/host/agent.js:794-860` | 笔记写入只有 body/type/tags/sources | 新增 tldr/status/valid_*/superseded_by/confidence（均可选）；claim 写入默认 proposed |

## 2. P0：note 级字段升级

### 2.1 字段定义

| 字段 | 类型 | 缺省 | 语义 | 检索作用 |
|---|---|---|---|---|
| `tldr` | string，单行 ≤ 280 字符 | NULL | 一句话结论，回答「这条笔记说了什么」 | head chunk、embedding 前缀、结果摘要 |
| `status` | enum：`active/open/conjecture/refuted/superseded/archived` | `active` | 笔记生命周期 | 默认过滤；refuted/superseded 不进默认结果 |
| `valid_from` | `YYYY-MM-DD` 或 NULL | NULL（开放起点） | 这条笔记的知识从哪天开始有效 | world time 过滤 / as-of 查询 |
| `valid_to` | `YYYY-MM-DD` 或 NULL | NULL（开放终点） | 有效期终点，**不含当日** | 同上；supersede 时由作者填 |
| `superseded_by` | note slug 或 NULL | NULL | 被哪条笔记取代 | 结果里提示替代者；默认过滤 |
| `confidence` | float 0..1 或 NULL | NULL | 作者对这条笔记结论的置信度 | 排序/审核队列；不替代证据 |

命名与边界：

- 不复用 `doc.status`（索引状态，`server/kb/db.py:157-180`）和 `type`（五类，`server/kb/notes.py:16`）。
- `valid_to` 用「不含当日」语义，便于把 `valid_to` 直接接到下一条的 `valid_from`，不出现一天重叠。
- `confidence` 是作者自评，不是模型打分；与 claim 级 confidence 分开存，两者不互相覆盖。
- `created/updated` 继续由 `notes._file_text` 维护（`server/kb/notes.py:82-86`）；不要拿它们代替 `valid_from`。双时间见 §4.6。

### 2.2 存 frontmatter，且只存 frontmatter

理由：

- `parse_block` 本来就接受任意 key（`server/kb/frontmatter.py:146-176`），旧版本读新文件只会把新字段当普通字符串，不会炸。
- `render` 对未知键按字母序追加（`:209-225`），所以**旧代码写回时也不会丢字段**；`update_note` 的 `new_meta = dict(meta)` 保证未知键保留（`server/kb/notes.py:363-366`）。
- 加进 `NOTE_ORDER`（`server/kb/frontmatter.py:23-34`）只是让下一次写入的键序稳定，旧笔记不会被重写。建议顺序：

```python
NOTE_ORDER = (
    "id", "title", "tldr", "collection", "line", "type", "status",
    "tags", "sources", "confidence", "valid_from", "valid_to",
    "superseded_by", "created", "updated", "rev",
)
```

- `create_note` 目前是固定键白名单（`server/kb/notes.py:232-243`）。不改这里，HTTP/MCP 传进来的新字段会被**静默丢掉**。P0 必须把 6 个字段接进 create 参数（并同步 `server/kb/httpd.py:561-580`、`server/mcp_server.py:1425`、`src/host/agent.js:794-860`）。
- `update_note(collection, note_id, body, base_rev, ...)` 目前只接收 body（`server/kb/notes.py:338-400`），P0 需要新增可选 `meta_patch`/`fields`、body 可省略；HTTP `PATCH /notes/{id}` 同时接受两者，仍以 `base_rev` 为唯一并发锁，不要另开无 rev 的写口。

### 2.3 DB 投影

P0 的目标态（详见 §3.5 的 `note_index`）：

- `notes.sqlite` 的 `note_index` 列化这 6 个字段；`(status, valid_from, valid_to)` 建索引。
- 字段值从**文件解析结果**写入，不由 DB 推导。
- 旧笔记缺字段：投影时给默认值，`tldr` 留 NULL；**不回写 md**，也不生成“默认值文件”。
- `get_note` 继续返回 frontmatter（天然包含新字段），不需要额外的字段查询。
- `list_notes`（`server/kb/notes.py:403-446`）增加 `status`/`include` 参数；默认 `status in (active, open, conjecture)`，`refuted/superseded/archived` 只在 `include=all` 或显式 status 时返回。
- 状态与替代关系校验放在写入路径：
  - `status=superseded` 必须有 `superseded_by`；`superseded_by` 非空时 status 必须是 `superseded`，否则 `bad_request`。不自动改状态，避免一次 PATCH 隐式改生命周期。
  - `superseded_by` 不能等于自己；沿链 DFS 检测环，深度上限 8。目标 slug 不存在时**不拒绝**：允许先写链、后补笔记（删笔记也会留下悬空链），投影标 `unresolved`；只有格式非法、自指、成环才 400。
  - `valid_from > valid_to` → `bad_request`。
  - `confidence` 用 `0.0`–`1.0` 浮点，渲染成 `0.7` 而不是 `1`，避免 `_scalar` 把 `1` 解析成 int（`server/kb/frontmatter.py:115-134`）。

### 2.4 旧笔记兼容矩阵

| 场景 | 行为 |
|---|---|
| 旧笔记没有任何新字段 | 读取/检索默认 `status=active`，`tldr/valid_*/confidence/superseded_by` 为 NULL；文件不动 |
| 旧 MCP 客户端 create（不传新字段） | 不写新键，生成的文件与今天一致 |
| 新字段已存在，旧客户端 PATCH body | `new_meta=dict(meta)` 保留字段（`server/kb/notes.py:363-366`），rev 正常 +1 |
| 旧客户端 PATCH 不传 base_rev | 仍 409（`server/kb/notes.py:339-361`），不因新字段放宽 |
| frontmatter 坏掉 | 仍 `status=error`（`server/kb/notes.py:316-335`）；不解析 claim、不投影；不自动修 |
| `superseded_by` 指向已删笔记 | 允许保留（文件真相），投影标 `unresolved`；默认检索仍过滤该笔记 |
| `type` 非法/缺省 | 维持现状：缺省 `concept`、非法拒绝（`server/kb/notes.py:17`） |

**不做自动回填**：不写迁移脚本扫描全库改 md；不在打开旧笔记时补默认字段。旧笔记第一次被显式编辑时，新字段由编辑者决定是否写。这样避免一次升级把所有文件的 mtime 和 diff 弄脏。

### 2.5 状态语义与检索

- `active`：正常结论。
- `open`：问题/待回答（与 `type=concept` 不冲突）；默认检索可以返回，结果标「未定」。
- `conjecture`：推测；默认返回但降权/标记。
- `refuted`：已被反驳；默认不返回，保留用于冲突分析。
- `superseded`：已被替代；默认不返回，但 `superseded_by` 在结果里可追踪。
- `archived`：作者主动归档；默认不返回。

`kb_search` 结果增加 `status`、`tldr`、`valid_to`、`superseded_by` 字段（`server/kb/search.py:366-380` 的 `_make_result` 是落点）。默认过滤放在 SQL 召回前，不要只做事后过滤。

## 3. claim / claim_evidence / edge

### 3.1 边界：为什么 claim 必须在正文

- frontmatter 是元数据，claim 是知识内容；把 N 条 claim 塞进 frontmatter 会让 render 出单行 JSON（`server/kb/frontmatter.py:205-207` 对 dict 用 `json.dumps`），不可读、不可 diff、无法手写。
- 正文受控块能保持「文件可读、可手改、可 code review、可 git diff」，也符合「claim 内联、DB 投影」的既定结论。
- claim 块不参与正文切块/embedding（§7.2），避免同一段话在 note chunk 和 claim 向量里重复计分。

### 3.2 受控块格式

规则：

- 一条 claim 一个 fenced block，info string 精确为 `kb-claim`，**大小写敏感**。
- 块内 `key: value` 从第 0 列开始，**禁止缩进**（`parse_block` 会拒绝，`server/kb/frontmatter.py:158-159`）。列表项是例外：`key:` 留空后，每个 `- item` 必须缩进（至少一个空格；`_ITEM_RE` 在 `server/kb/frontmatter.py:18`，消费逻辑在 `:166-171`），否则解析器会把它当新的顶层行而报错。
- claim 块必须位于正文顶层，不能嵌在普通 fenced code 里；解析器遇到普通 fence 先跳过，只识别顶层 ` ```kb-claim `，否则“讲 claim 语法的示例”会被当成真 claim。
- 块内不能出现三反引号 fence；`object` 必须是单行，≤ 400 字符。
- `id` 在笔记内唯一，正则 `^[a-z0-9][a-z0-9._-]{0,31}$`；全局 id 是 `<note_id>:<local_id>`。
- `evidence` 每项 `引用:关系`；引用形式 `slug#p49` 或 `slug`；关系只能是 `supports/refutes/mentions/context`。
- `edges` 每项 `目标:关系`；目标形式 `[[note-slug#local_id]]`（claim）、`[[note-slug]]`（note，仅 `derives_from`）或 `[[line-id#qid]]`（`answers`，qid 见 §4.1）；关系见 §4.1。
- 所有列表既可写成行内 `[a, b]`，也可写成 `key:` 后接缩进的 `- item`（至少一个空格，`server/kb/frontmatter.py:18`、`:166-171`）；建议用行内，紧凑。
- 块列表项必须紧跟 `key:`，中间不能有空行：`parse_block` 遇到第一个非 `- item` 行就停止收集（`:166-171`），后面的缩进行会触发缩进错误。

最小示例：

````markdown
## 七音判断的顺序

```kb-claim
id: c1
status: active
subject: 七音判断
predicate: 判断顺序
object: 先由低音确定七音性质，再看上方叠置音
polarity: 1
confidence: 0.7
valid_from: 2026-11-30
evidence: [C011#p49:supports, C011#p52:supports]
```
````

一条带反驳和关系的例子：

````markdown
```kb-claim
id: c2
status: proposed
origin: agent
subject: 七音判断
predicate: 判断顺序
object: 先看上方叠置音，再反推低音
polarity: 1
confidence: 0.4
valid_from: 2026-11-30
evidence: [C011#p61:refutes]
edges:
  - [[partimento-basics#c2]]:contradicts
  - [[partimento-basics#c5]]:refines
```
````

一条“取代”旧结论的例子：

````markdown
```kb-claim
id: c3
status: active
subject: 七音判断
predicate: 判断顺序
object: 先由低音确定七音性质，再看上方叠置音；例外见减七和弦
polarity: 1
confidence: 0.8
valid_from: 2026-12-01
edges:
  - [[this-note#c1]]:supersedes
```
````

字段表：

| 键 | 必填 | 类型 | 说明 |
|---|---|---|---|
| `id` | 是 | string | 笔记内唯一，稳定，不改名 |
| `status` | 否 | enum | 缺省 **proposed**；只接受 `proposed/active/conjecture/refuted/superseded/retracted` |
| `subject` | 是 | string | 命题主语，用于 slot |
| `predicate` | 是 | string | 命题谓语，用于 slot |
| `object` | 是 | string | 命题内容（单行） |
| `polarity` | 否 | int | 1 断言 / -1 否定 / 0 中性，缺省 1 |
| `confidence` | 否 | float | 0..1 |
| `valid_from` / `valid_to` | 否 | date | 同 note 字段语义 |
| `superseded_by` | 否 | claim 引用 | 指向取代它的 claim |
| `evidence` | 否 | list | `slug#p49:supports` 形式 |
| `edges` | 否 | list | `[[note#c2]]:contradicts` 形式 |
| `asserted_on` | 否 | date | 作者断言日期，缺省用笔记 `created` |
| `origin` | 否 | enum | `human/agent/import`，缺省 `human`；agent 写入器落文件前必须写 `origin: agent` 并强制 `status: proposed` |

为什么用 `:关系` 后缀而不是嵌套：

- frontmatter 的列表只放标量（`server/kb/frontmatter.py:115-134`），`[{slug, page, relation}]` 表达不了。
- 后缀字符串是单行、可读、可 diff；解析时用 `rsplit(":", 1)` 取关系，引用部分仍可复用现有 citation 解析。
- `C011#p49` 里的 `#` 只有在前面有空格/Tab 时才被当注释（`server/kb/frontmatter.py:58-70`），所以页面引用安全；写入器遇到值里有 ` #` 时自动加引号。

### 3.3 解析算法（伪代码）

```python
FENCE_OPEN = "```kb-claim"

def split_claim_blocks(body):
    """返回 (clean_body, claims, errors, removed)。
    clean_body 用于 build_note_chunks；claims 是 [(block_text, line_no)]；
    removed 是 [(clean_offset, full_start, full_end)]，用来把 chunk 的
    char_start/char_end 从 clean_body 映射回原文件。
    """
    lines = body.splitlines(keepends=True)
    clean, claims, errors, removed = [], [], [], []
    clean_len = 0
    i = 0
    while i < len(lines):
        if lines[i].rstrip("\n") != FENCE_OPEN:
            clean.append(lines[i]); clean_len += len(lines[i]); i += 1
            continue
        start, j = i, i + 1
        block = []
        closed = False
        while j < len(lines):
            if lines[j].rstrip("\n") == "```":
                closed = True
                break
            if lines[j].startswith("```"):
                errors.append((start + 1, "claim 块内不允许嵌套 fence"))
                break
            block.append(lines[j]); j += 1
        if not closed:
            errors.append((start + 1, "claim 块未闭合"))
            break  # 整篇停止解析，后面的正文不再产生 claim
        # 重复键预检（parse_block 会静默覆盖）
        keys = keys_of(block)  # 用 frontmatter._KEY_RE 或同款正则
        dup = {k for k in keys if keys.count(k) > 1}
        if dup:
            errors.append((start + 1, "claim 块重复键: %s" % ",".join(sorted(dup))))
        else:
            claims.append(("".join(block), start + 1))
        full_start = sum(len(line) for line in lines[:start])
        full_end = full_start + sum(len(line) for line in lines[start:j + 1])
        removed.append((clean_len, full_start, full_end))
        i = j + 1
    return "".join(clean), claims, errors, removed


def to_full_offset(pos, removed):
    """把 clean_body 的偏移映射回原文件；chunk 建好后统一调用。"""
    delta = 0
    for clean_at, full_start, full_end in removed:
        if clean_at <= pos:
            delta += full_end - full_start
        else:
            break
    return pos + delta
```

说明：这里刻意**不用等长空格占位**（会把大段空白带进 chunk 文本和 snippet），而是把被删除区间记下来，切块后映射偏移。如果实现上不想维护映射，P2 可以先接受 chunk 偏移相对 `clean_body`，但 `outline` 与后续编辑器定位会出现偏差，测试要固定这一行为。伪代码为突出 claim 解析略去了普通 fenced code 的状态跟踪；实现必须按 §3.4 风险表跳过非 `kb-claim` 的 fence，否则“讲 claim 语法的示例”会被误解析。

解析单个块：

```python
def parse_claim(block_text):
    meta = frontmatter.parse_block(block_text)
    # parse_block 的类型转换可能把 true/null/123 变成非字符串
    for key in ("subject", "predicate", "object"):
        if not isinstance(meta.get(key), str):
            raise ClaimError("%s 必须是字符串；如以 true/null/数字开头，请加引号" % key)
    if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,31}", meta.get("id") or ""):
        raise ClaimError("id 非法")
    status = meta.get("status") or "proposed"
    if status not in CLAIM_STATUSES:
        raise ClaimError("status 非法: %s" % status)
    origin = meta.get("origin") or "human"
    if origin not in ("human", "agent", "import"):
        raise ClaimError("origin 非法: %s" % origin)
    evidence = [parse_ref(x, "evidence") for x in as_list(meta.get("evidence"))]
    edges = [parse_ref(x, "edge") for x in as_list(meta.get("edges"))]
    return Claim(..., origin=origin)
```

要点：

- **缺省 status = proposed**，不是 active；agent 写入显式写 `status: proposed`。
- **缺省 origin = human**。解析器只校验枚举，不按 origin 强制降级：人工确认后 `origin: agent` 的 claim 也可以 `status: active`；“agent 必写 proposed”由写入器在落文件前保证（§6.1）。
- 解析在一篇笔记内做**全或无**：任何一个块坏掉，整篇 `claim_error`，本次不更新 claim 投影；正文仍可检索。
- `parse_block` 的错误是中文、带行号（`server/kb/frontmatter.py:146-176`），直接透传到 `claim_error`。
- `parse_block` 报的是**块内相对行号**；`parse_claim` 要加上 claim 块在 md 里的起始行偏移，再写进 `claim_error`，否则定位不到文件行。
- `evidence`/`edges` 必须是 list 或 None；`as_list` 不做“按逗号猜切分”。作者漏写外层方括号时，`_scalar` 会返回字符串，解析器直接报“必须是列表”，避免把 `a,b` 静默当成一条。

### 3.4 复用 frontmatter 的可行性与风险

可行：

- `parse_block` 接受任意键（`:146-176`），标量与行内列表/块列表正好覆盖 claim 所需。
- 引号、注释、转义规则与 frontmatter 完全一致，作者只学一套。
- 不需要引入 YAML 依赖；现有项目没有 PyYAML 依赖（`server/kb/frontmatter.py` 手写解析）。

风险与对策：

| 风险 | 后果 | 对策 |
|---|---|---|
| key 行缩进 | `parse_block` 抛“frontmatter 第 N 行缩进异常”（`:158-159`） | key 一律列 0；写入器不缩进；fixture 覆盖 |
| 列表项未缩进 | `_ITEM_RE` 不匹配，`- item` 落到主循环报“无法解析”（`:166-171`） | 规定列表项至少缩进 1 空格；fixture 覆盖 |
| 行内 dict / 嵌套 | 值被当成字符串，不报错（`:115-134`） | 禁止嵌套；`evidence/edges` 用后缀字符串 |
| 重复键 | 后值覆盖前值（`:146-176`） | 解析前用 `_KEY_RE` 扫重复键，整块报错 |
| bool/int 误转 | `object: true` 变成 bool | 校验 subject/predicate/object 必须是 str；报错提示加引号 |
| ` # ` 被当注释 | 值被截断（`:58-70`） | 写入器自动加引号；claimblock 在调用 `parse_block` 前按原始行检查“未加引号且含 ` # `”并报错 |
| 未闭合 fence | 吞掉后文 | 整篇 `claim_error`，不投影；不自动补闭 fence |
| 块内嵌套 fence | 提前截断 | 检出后整块报错 |
| claim 示例被普通 fence 包裹 | 示例被当真实 claim | 跟踪普通 fenced code，只在顶层识别 `kb-claim`；fixture 覆盖 |
| 一行过长 | 可读性差 | object ≤ 400 字符、单行；超出报错 |
| 多块 id 重复 | 后覆盖 | 整篇报错，列出重复 id |
| claim 块进正文切块 | 向量污染/重复计分 | 切块前剔除并记录偏移（§3.3、§7.2） |

结论：**可行**，但要在 `frontmatter` 外再加一层 `claimblock` 包装（新文件，例如 `server/kb/claimblock.py`），不要把 claim 语义塞进 `frontmatter.py`。

### 3.5 notes.sqlite 表设计

数据库文件：`<collection>/notes.sqlite`，与 `index.sqlite` 并列（现有目录布局见 `server/kb/store.py:5`、`index_path` 在 `:77-99`）。内容投影表可整库重建（slot 的 cardinality 编辑值来自 `collection.json`，见 §3.5 说明）；`review`/`retrieval_log` 只做可丢的运行状态。

```sql
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);
-- 必写：built_at / stale / stale_reason / embed_model / dim / schema_version

CREATE TABLE IF NOT EXISTS note_index (
  note_id         TEXT PRIMARY KEY,
  slug            TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  tldr            TEXT,
  status          TEXT NOT NULL DEFAULT 'active'
                  CHECK (status IN ('active','open','conjecture','refuted','superseded','archived')),
  note_type       TEXT NOT NULL DEFAULT 'concept',
  line_id         TEXT,
  tags_json       TEXT NOT NULL DEFAULT '[]',
  sources_json    TEXT NOT NULL DEFAULT '[]',
  dedupe_key      TEXT,
  confidence      REAL,
  valid_from      TEXT,
  valid_to        TEXT,
  superseded_by   TEXT,
  rev             INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT,
  updated_at      TEXT NOT NULL,
  body_sha        TEXT NOT NULL,
  claims_sha      TEXT,
  claim_error     TEXT,
  projection_rev  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_note_status ON note_index(status, valid_from, valid_to);
CREATE INDEX IF NOT EXISTS idx_note_line   ON note_index(line_id, note_type);
CREATE UNIQUE INDEX IF NOT EXISTS idx_note_dedupe ON note_index(dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS note_chunk (
  id          INTEGER PRIMARY KEY,
  note_id     TEXT NOT NULL REFERENCES note_index(note_id) ON DELETE CASCADE,
  role        TEXT NOT NULL DEFAULT 'body' CHECK (role IN ('head','body')),
  heading     TEXT,
  char_start  INTEGER NOT NULL,
  char_end    INTEGER NOT NULL,
  text        TEXT NOT NULL,        -- 原样，供 FTS/snippet
  embed_text  TEXT NOT NULL,        -- 实际送 embedding 的文本
  embed_hash  TEXT NOT NULL         -- sha256(embed_text)
);
CREATE INDEX IF NOT EXISTS idx_note_chunk_note ON note_chunk(note_id);

CREATE VIRTUAL TABLE IF NOT EXISTS note_chunk_fts USING fts5(
  text,
  content='note_chunk',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
-- 触发器按 server/kb/db.py:195-213 的写法补 ai/ad/au

CREATE TABLE IF NOT EXISTS note_chunk_vec (
  chunk_id  INTEGER PRIMARY KEY REFERENCES note_chunk(id) ON DELETE CASCADE,
  dim       INTEGER NOT NULL,
  v         BLOB NOT NULL,
  model     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS embed_cache (
  model      TEXT NOT NULL,
  hash       TEXT NOT NULL,          -- sha256(embed_text)
  dim        INTEGER NOT NULL,
  v          BLOB NOT NULL,
  created_at TEXT,
  PRIMARY KEY (model, hash)
);

CREATE TABLE IF NOT EXISTS claim (
  claim_id      TEXT PRIMARY KEY,          -- <note_id>:<local_id>
  note_id       TEXT NOT NULL REFERENCES note_index(note_id) ON DELETE CASCADE,
  local_id      TEXT NOT NULL,
  block_ordinal INTEGER NOT NULL,
  slot          TEXT NOT NULL,
  subject       TEXT NOT NULL,
  predicate     TEXT NOT NULL,
  object        TEXT NOT NULL,
  object_key    TEXT NOT NULL,             -- 归一化后的 object
  polarity      INTEGER NOT NULL DEFAULT 1 CHECK (polarity IN (-1,0,1)),
  status        TEXT NOT NULL DEFAULT 'proposed'
                CHECK (status IN ('proposed','active','conjecture','refuted','superseded','retracted')),
  confidence    REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
  valid_from    TEXT,
  valid_to      TEXT,
  superseded_by TEXT,
  asserted_on   TEXT,
  origin        TEXT NOT NULL DEFAULT 'human' CHECK (origin IN ('human','agent','import')),
  present       INTEGER NOT NULL DEFAULT 1, -- 0 = 文件里已删，保留墓碑
  note_rev      INTEGER NOT NULL,
  raw_sha       TEXT NOT NULL,
  created_at    TEXT,
  updated_at    TEXT,
  UNIQUE (note_id, local_id)
);
CREATE INDEX IF NOT EXISTS idx_claim_slot  ON claim(slot, status);
CREATE INDEX IF NOT EXISTS idx_claim_note  ON claim(note_id, status);
CREATE INDEX IF NOT EXISTS idx_claim_valid ON claim(valid_from, valid_to);

CREATE VIRTUAL TABLE IF NOT EXISTS claim_fts USING fts5(
  subject, predicate, object,
  content='claim',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS claim_vec (
  claim_id  TEXT PRIMARY KEY REFERENCES claim(claim_id) ON DELETE CASCADE,
  dim       INTEGER NOT NULL,
  v         BLOB NOT NULL,
  model     TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS claim_evidence (
  claim_id    TEXT NOT NULL REFERENCES claim(claim_id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('source','note')),
  source_slug TEXT NOT NULL,
  page        INTEGER NOT NULL DEFAULT -1,   -- -1 = 无页码
  anchor      TEXT NOT NULL DEFAULT '',
  relation    TEXT NOT NULL
              CHECK (relation IN ('supports','refutes','mentions','context')),
  quote       TEXT,
  raw         TEXT NOT NULL,
  PRIMARY KEY (claim_id, source_kind, source_slug, page, anchor, relation)
);

CREATE TABLE IF NOT EXISTS edge (
  edge_id    TEXT PRIMARY KEY,              -- sha256(kind|src|dst|relation)[:16]
  src_kind   TEXT NOT NULL CHECK (src_kind IN ('claim','note')),
  src_id     TEXT NOT NULL,
  dst_kind   TEXT NOT NULL CHECK (dst_kind IN ('claim','note','line','source')),
  dst_id     TEXT NOT NULL,
  relation   TEXT NOT NULL CHECK (relation IN (
               'supports','refutes','mentions','context',
               'contradicts','supersedes','refines','generalizes',
               'depends_on','same_as','answers','derives_from')),
  status     TEXT NOT NULL DEFAULT 'proposed'
             CHECK (status IN ('proposed','active','rejected')),
  confidence REAL,
  created_at TEXT,
  updated_at TEXT,
  UNIQUE (src_kind, src_id, dst_kind, dst_id, relation)
);
CREATE INDEX IF NOT EXISTS idx_edge_src ON edge(src_id, relation, status);
CREATE INDEX IF NOT EXISTS idx_edge_dst ON edge(dst_id, relation, status);

-- 一条边可以由多篇笔记各自声明；edge 本身只有一份，避免镜像重复
CREATE TABLE IF NOT EXISTS edge_decl (
  edge_id  TEXT NOT NULL REFERENCES edge(edge_id) ON DELETE CASCADE,
  note_id  TEXT NOT NULL,
  local_id TEXT,
  raw      TEXT NOT NULL,
  PRIMARY KEY (edge_id, note_id)
);

CREATE TABLE IF NOT EXISTS slot (
  slot          TEXT PRIMARY KEY,
  subject_key   TEXT NOT NULL,
  predicate_key TEXT NOT NULL,
  cardinality   TEXT NOT NULL DEFAULT 'multi'
                CHECK (cardinality IN ('functional','multi')),
  updated_at    TEXT
);

-- P3 才建；P0/P1 不要提前引入
CREATE TABLE IF NOT EXISTS review (
  claim_id         TEXT PRIMARY KEY REFERENCES claim(claim_id) ON DELETE CASCADE,
  due_on           TEXT NOT NULL,
  interval_days    INTEGER NOT NULL DEFAULT 1,
  ease             REAL NOT NULL DEFAULT 2.5,
  last_reviewed_on TEXT,
  last_result      TEXT CHECK (last_result IN ('again','hard','good','easy')),
  lapses           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS retrieval_log (
  id          INTEGER PRIMARY KEY,
  at          TEXT NOT NULL,
  session_id  TEXT,
  query       TEXT NOT NULL,
  result_kind TEXT NOT NULL CHECK (result_kind IN ('note_chunk','claim')),
  result_id   TEXT NOT NULL,
  rank        INTEGER,
  cited       INTEGER NOT NULL DEFAULT 0,
  feedback    TEXT
);
CREATE INDEX IF NOT EXISTS idx_retrieval_at ON retrieval_log(at);
```

设计说明：

- **跨库不做 FK**：`claim.note_id` 指向 notes.sqlite 自己的 `note_index`，不指向 index.sqlite（SQLite 不能跨库外键）。与资料 `doc`/`chunk` 的关联全部靠 slug 字符串。
- **`claim.present`**：文件里删掉一条 claim 时，不硬删行，置 `present=0,status='retracted'`，保留 edge/review 历史；检索只取 `present=1`。整库重建时墓碑会消失（这是可接受的 best-effort 历史）。
- **`edge` + `edge_decl`**：edge 是规范化后的唯一行（对称关系按端点排序），`edge_decl` 记录“哪篇笔记声明了它”。这样 A 笔记声明 `same_as B`、B 也声明时不会出现两条镜像；删 A 的声明不会误删 B 的声明。
- **`claim_fts` 的 rowid**：`claim.claim_id` 是 TEXT 主键，表仍有隐式 rowid，external content 可用；触发器写法与 `server/kb/db.py:195-213` 一致。
- **`slot`**：从 claim 聚合重建，缺省 `multi`；人工把某个 slot 标成 functional 的编辑值放 `collection.json`（文件真相）的 `note_model.slot_policies`，启动/重建时投影进 slot 表。不要只改 DB。
- **`meta`**：P0 必须写 `embed_model`/`dim`，让 `store.index_status` 能对两个库分别判 stale（`server/kb/store.py:162-181` 的模式照搬）。

### 3.6 重建、幂等与误差处理

触发点：

1. `create_note` / `update_note` 写文件成功后（`server/kb/notes.py:246`、`:368`）。
2. `ingest.reindex_collection` 的 note 分支（`server/kb/ingest.py:834-866`）；拆库后改为 notes 专用重建。
3. `notes.sqlite` 缺失/损坏时，启动或首次访问按文件全量 backfill。
4. 后台 `notes_reindex`（可按 note_id 列表，不重建资料）。

单篇笔记的重建事务：

```text
BEGIN
  upsert note_index（含 6 字段、rev、body_sha、claims_sha、claim_error）
  parse claims（文件）
  for claim in parsed:
      upsert claim（claim_id, slot, object_key, present=1, raw_sha, note_rev=rev）
      for ev in claim.evidence: upsert claim_evidence
  for claim in DB where note_id=? and local_id not in parsed:
      update claim set present=0, status='retracted'
  DELETE FROM edge_decl WHERE note_id=?
  for edge in parsed:
      canonical = canonicalize(edge)
      upsert edge（手写边按声明 claim 继承；note 边留待未来；自动候选一律 proposed）
      insert edge_decl(edge_id, note_id, local_id, raw)
  DELETE FROM edge WHERE edge_id NOT IN (SELECT edge_id FROM edge_decl)
  enqueue claim_vec refresh（raw_sha 变了的）
COMMIT
mark_fresh / mark_stale
```

幂等要求：同一份 md 连续重建两次，`claim`/`edge`/`claim_evidence` 的行数与内容完全一致；`claim_id` 不随 block 顺序变化；`edge_id` 稳定。

错误处理：

- 单个 claim 块坏 → 整篇 `claim_error`，不更新该笔记的 claim/edge 投影，但 `note_index` 和正文 chunk 仍更新（笔记还能搜到）。
- 别的笔记坏 → 不影响本笔记；错误列表进 `list_notes`/`get_note` 的 `claim_error` 字段。
- 引用悬空（`superseded_by`/edge 目标不存在）→ 保留字符串，投影标记 `unresolved`（不删、不猜）；每次重建重算。
- 删除笔记 → `note_index` 删行，`note_chunk`/`claim`/`claim_evidence` 按 FK 级联；`edge_decl` 删；没有 decl 的 edge 回收（`edge` 的端点是字符串，本来就没有到 note 的 FK）。

### 3.7 claim 与 note chunk 的检索边界

- 正文 chunk 只代表“笔记的散文”，claim 单独一条结果，`kind='claim'`，citation `[[slug#c1]]`（扩展 `server/kb/search.py:353-363` 的 `_citation`）。
- 同一 claim 的 note chunk 也命中时，两者都返回：一个是上下文，一个是命题；不要按分数强行合并。
- `kb_get` 读回笔记时，正文包含 claim 块（文件真相）；API 额外返回解析后的 `claims` 数组（只读派生，来自 notes.sqlite），方便 agent 直接引用。
- 新增只读 MCP 工具（P2）：`kb_claim_search`、`kb_claim_get`、`kb_claim_conflicts`、`kb_claim_coverage`；写仍然走 `kb_note_create/append` 或文件编辑，不新增“直接 INSERT claim”的工具。

## 4. 12 个关系词与 slot

### 4.1 关系词表

证据关系（`claim_evidence.relation`；其中 `supports/refutes/mentions/context` 也可作为 edge 关系，但 source→claim 只走 `claim_evidence`，不要重复建边）：

| # | 关系 | 方向 | 含义 | 端点 |
|---|---|---|---|---|
| 1 | `supports` | 有向 | 证据/另一 claim 支持本 claim | evidence: source/note→claim；edge: claim→claim |
| 2 | `refutes` | 有向 | 证据/另一 claim 反驳本 claim | evidence: source/note→claim；edge: claim→claim |
| 3 | `mentions` | 有向 | 原文只是提到，不表态 | evidence only（source/note→claim） |
| 4 | `context` | 有向 | 背景、限定条件、反例语境 | evidence only（source/note→claim） |

claim 关系（`edge.relation`）：

| # | 关系 | 方向 | 含义 | 对称/传递 |
|---|---|---|---|---|
| 5 | `contradicts` | claim ↔ claim | 不可同真 | 对称；不自动传递 |
| 6 | `supersedes` | claim → claim | 新结论取代旧结论 | 有向；查询可传递但需限深 |
| 7 | `refines` | claim → claim | 收窄/细化 | 有向；与 generalizes 互逆 |
| 8 | `generalizes` | claim → claim | 泛化 | 有向；显式存，不自动生成逆边 |
| 9 | `depends_on` | claim → claim | 前提依赖 | 有向；环检测 |
| 10 | `same_as` | claim ↔ claim | 等价/重复 | 对称；用于去重与合并展示 |
| 11 | `answers` | claim → line | 回答学习线里的开放问题 | 有向；目标是问题不是 claim |
| 12 | `derives_from` | claim → note/source | 这条 claim 由哪篇笔记/资料综合而来 | 有向；来源溯源，不是证据 |

edge 端点校验在应用层做（SQLite CHECK 不能跨表；source→claim 的四种证据关系由 `claim_evidence` 承担）：

```python
ALLOWED = {
    "supports":     {("claim", "claim")},
    "refutes":      {("claim", "claim")},
    "mentions":     set(),              # 只走 claim_evidence
    "context":      set(),              # 只走 claim_evidence
    "contradicts":  {("claim", "claim")},
    "supersedes":   {("claim", "claim")},
    "refines":      {("claim", "claim")},
    "generalizes":  {("claim", "claim")},
    "depends_on":   {("claim", "claim")},
    "same_as":      {("claim", "claim")},
    "answers":      {("claim", "line")},
    "derives_from": {("claim", "note"), ("claim", "source")},
}
```

约定：

- `claim_evidence` 只存“证据/资料 → claim”的证据引用；`edge` 存“claim → claim/note/source/line”的结构关系。`supports/refutes` 在两个表都出现是允许的，但同一对端点不要重复写（写路径查重）。
- P2 的 edge 源端固定为 claim：note→claim 的支持/提及只进 `claim_evidence`；不要为了 note 级关系发明第二套块语法。`edge.src_kind='note'` 预留给未来独立的 note-edge 块，P2 解析器不产生。
- `answers` 的目标是学习线里的开放问题。问题目前没有稳定 id（`server/kb/lines.py:19-26` 的 `open_questions` 是任意 JSON 项），用 `<line_id>#<sha1(question)[:8]>` 作为 `dst_id`（`dst_kind='line'`）；问题文本改了会变成新目标，这是已知限制（§8）。
- `edge.src_id`/`dst_id` 存稳定 id（`claim_id`、`note_id`、line 的 qid、source 的 slug），不存可变 slug；解析 `[[note-slug#c2]]` 时先解析成 `claim_id`，解析 `[[note-slug]]` 时解析成 `note_id`。改笔记 slug 不会改 `claim_id`，但其他笔记里按旧 slug 写的引用会悬空，这是引用稳定性的已知风险（§8）。
- `supersedes`/`refines` 不要物化传递闭包：查询时按深度 ≤ 3 遍历，并做环检测；`contradicts` 不做传递（A 与 B 矛盾、B 与 C 矛盾，推不出 A 与 C）。
- **edge.status 不在 md 里单独写**：作者在 claim 块里写出的边，随声明它的 claim 继承（claim `active` → edge `active`，否则 `proposed`）。系统自动生成的候选边（去重/矛盾提示）一律 `proposed`，不因源 claim 是 active 就自动生效。人工确认 claim 即同时确认它手写的出边；重建投影时按此规则重算。

### 4.2 slot 归一化

```python
def norm_key(text: str) -> str:
    s = unicodedata.normalize("NFKC", text).casefold()
    s = re.sub(r"[\s\u3000]+", "", s)
    s = re.sub(r"[，。、；：！？“”‘’（）()\[\]【】《》<>.,;:!?\"'`~@#$%^&*+=|\\/_-]+", "", s)
    return s[:120]

def object_key(text: str) -> str:
    return norm_key(text)

slot = norm_key(subject) + "." + norm_key(predicate)
```

- `slot` 只由 subject+predicate 决定，**object 不进 slot**；object 归一化后进 `object_key`，用于同义去重。
- 例：`subject=七音判断`、`predicate=判断顺序` → `七音判断.判断顺序`。
- `slot` 表是派生索引；`cardinality=functional` 表示同一 slot 在同一有效期内只能有一个 object（例如“判断顺序”只能有一种），`multi` 表示可以并存（例如“包含练习”）。
- 归一化不要做同义词替换（“七音”与“七和弦”是不同概念）；同义词只通过 `same_as` 边显式表达。

### 4.3 矛盾对（SQL）

候选定义：同一 slot、两边都 `present=1` 且状态为 `active/conjecture`、笔记本身有效、有效期重叠，并且：

- 极性相反；或
- slot 是 `functional` 且两个对象不同。

排除已被 `same_as`/`supersedes` 解释的 pair。

```sql
WITH live AS (
  SELECT c.*
  FROM claim c
  JOIN note_index n ON n.note_id = c.note_id
  WHERE c.present = 1
    AND c.status IN ('active','conjecture')
    AND n.status IN ('active','open','conjecture')
    AND (n.valid_to IS NULL OR n.valid_to > date('now'))
),
pairs AS (
  SELECT a.claim_id AS a_id,
         b.claim_id AS b_id,
         a.note_id AS a_note,
         b.note_id AS b_note,
         a.slot,
         a.object_key AS a_obj,
         b.object_key AS b_obj,
         a.polarity AS a_pol,
         b.polarity AS b_pol,
         CASE
           WHEN a.polarity * b.polarity < 0 THEN 'polarity'
           ELSE 'functional_slot'
         END AS reason
  FROM live a
  JOIN live b
    ON a.slot = b.slot
   AND a.claim_id < b.claim_id
   AND COALESCE(a.valid_from, '0000-01-01') < COALESCE(b.valid_to, '9999-12-31')
   AND COALESCE(b.valid_from, '0000-01-01') < COALESCE(a.valid_to, '9999-12-31')
  LEFT JOIN slot s ON s.slot = a.slot
  WHERE (
          a.polarity * b.polarity < 0
       OR (COALESCE(s.cardinality, 'multi') = 'functional'
           AND a.polarity = b.polarity
           AND a.object_key <> b.object_key)
        )
    AND NOT EXISTS (
      SELECT 1
      FROM edge e
      WHERE e.status IN ('active','proposed')
        AND e.relation IN ('same_as','supersedes')
        AND ((e.src_id = a.claim_id AND e.dst_id = b.claim_id)
          OR (e.src_id = b.claim_id AND e.dst_id = a.claim_id))
    )
)
SELECT *,
       CASE WHEN a_note = b_note THEN 1 ELSE 0 END AS same_note
FROM pairs;
```

说明：

- 返回的是**候选**，不是判决；`kb_claim_conflicts` 只读展示，不改 claim 状态。
- 同一条笔记内的 pair 标 `same_note=1`（多为起草笔误）；跨笔记 pair 才是知识冲突。
- 如果一对 claim 已经显式写了 `contradicts` 边且 `status='active'`，查询仍可返回，但 UI 标“已登记”；不要重复创建边。
- 日期比较用 `COALESCE` 处理开放区间；`date('now')` 只用于笔记级 `valid_to`，claim 级有效期不强制“今天有效”（历史断言也能冲突）。

### 4.4 覆盖盲区（SQL + 伪代码）

（1）没有任何 claim 的笔记（散落文章，尚未命题化）：

```sql
SELECT n.note_id, n.slug, n.title, n.note_type
FROM note_index n
WHERE n.status IN ('active','open','conjecture')
  AND NOT EXISTS (
    SELECT 1 FROM claim c
    WHERE c.note_id = n.note_id AND c.present = 1
  );
```

（2）没有证据的 active claim（可能是空口断言）：

```sql
SELECT c.claim_id, c.note_id, c.slot, c.object
FROM claim c
WHERE c.present = 1
  AND c.status IN ('active','conjecture')
  AND NOT EXISTS (
    SELECT 1 FROM claim_evidence e WHERE e.claim_id = c.claim_id
  );
```

（3）声称被反驳、却没有 `refutes` 证据（状态与证据不一致）：

```sql
SELECT c.claim_id, c.note_id, c.slot
FROM claim c
WHERE c.present = 1
  AND c.status = 'refuted'
  AND NOT EXISTS (
    SELECT 1 FROM claim_evidence e
    WHERE e.claim_id = c.claim_id AND e.relation = 'refutes'
  );
```

（4）学习线的开放问题没有被任何 claim 回答（问题在 line JSON，不在 SQL 能 join 的范围）：

```python
def unanswered_questions(collection):
    out = []
    for line in lines.list_lines(collection):
        for item in line.get("open_questions") or []:
            q = item.get("question") if isinstance(item, dict) else str(item)
            if not q:
                continue
            qid = "%s#%s" % (line["line_id"], sha1(q)[:8])
            if not db.edge_exists(dst_kind="line", dst_id=qid, relation="answers"):
                out.append({"line_id": line["line_id"], "question": q, "qid": qid})
    return out
```

（5）可选：note 有 `tldr` 但零 claim——说明摘要写了、命题没拆，进审核队列。

这些查询放进 `kb_claim_coverage`（只读），输出带原因标签；不要自动创建 claim 或改状态。

### 4.5 写入去重（伪代码）

原则：

- **跨笔记重复不合并**：两篇笔记独立得出同一结论是 corroboration，应该保留两条 claim，用 `same_as` 关联；合并会丢来源和独立证据。
- **同一笔记内重复硬去重**：同 note、同 slot、同 object_key、同极性、同有效期 → 复用已有 claim，不新增；有效期不同视为两次时间断言，保留两条。
- 去重键不用 title（可改），用 `slot + object_key + polarity + 有效期`。

```python
def propose_claim(note, c):
    c.slot, c.object_key = normalize(c)
    c.raw_sha = sha256(canonical_json(c))

    # 1) 同一笔记内完全重复
    same = query("""
        SELECT claim_id FROM claim
        WHERE note_id=? AND slot=? AND object_key=? AND polarity=?
          AND COALESCE(valid_from,'')=COALESCE(?,'')
          AND COALESCE(valid_to,'')=COALESCE(?,'')
          AND present=1
    """, note.note_id, c.slot, c.object_key, c.polarity, c.valid_from, c.valid_to)
    if same:
        return Reuse(same[0])

    # 2) 跨笔记同义：只提示，不拦截
    twins = query("""
        SELECT claim_id FROM claim
        WHERE slot=? AND object_key=? AND polarity=? AND present=1
          AND note_id <> ?
          AND COALESCE(valid_from,'0000-01-01') < COALESCE(?,'9999-12-31')
          AND COALESCE(?,'0000-01-01') < COALESCE(valid_to,'9999-12-31')
    """, c.slot, c.object_key, c.polarity, note.note_id, c.valid_to, c.valid_from)

    # 3) 冲突：新 claim 默认 proposed，并生成 contradicts 候选
    conflicts = conflict_pairs_for(c)
    c.status = "proposed" if c.origin == "agent" else (c.status or "proposed")
    insert_claim(c)
    for other in twins:
        insert_edge("same_as", c, other, status="proposed")
    for other in conflicts:
        insert_edge("contradicts", c, other, status="proposed")
    return Created(c.claim_id, twins=twins, conflicts=conflicts)


SYMMETRIC = {"same_as", "contradicts"}


def insert_edge(relation, src, dst, status):
    # 对称关系按端点排序，保证 A→B / B→A 只有一行
    if relation in SYMMETRIC:
        left, right = sorted([src.claim_id, dst.claim_id])
    else:
        left, right = src.claim_id, dst.claim_id
    edge_id = sha256("|".join([src.kind, left, dst.kind, right, relation]))[:16]
    upsert_edge(edge_id, left, right, relation, status)
    insert_edge_decl(edge_id, src.note_id, src.local_id)
```

写入时序：

1. 解析 + 校验（关系词、端点类型、id 唯一、证据 slug 存在、page ≤ `doc.pages`）。
2. 计算 slot/object_key/raw_sha。
3. 在同一个 notes.sqlite 事务里做上面的查重/插入；`note_index.rev` 必须匹配本次文件 rev。
4. 文件写成功之前不写 DB；文件写成功、DB 失败时靠重建修复（沿用 `server/kb/notes.py:246-276` 的“文件优先”原则）。

### 4.6 双时间

- **world time**：`valid_from`/`valid_to`，知识在现实世界/文本世界里何时有效。
- **transaction time**：`note_index.created_at/updated_at`、`claim.created_at/updated_at`，记录何时被写进系统。
- 两者独立：一条 1994 年的结论可以今天才录入（`valid_from=1994-...`，`created_at=2026-...`）。
- 默认检索：`claim.status in (active,conjecture)` 且 `valid_to is null or valid_to > date('now')`。
- `as_of=YYYY-MM-DD` 查询（P2 可选）：取在指定日期有效的 claim，包括当时有效、后来被 supersede 的：

```sql
SELECT * FROM claim
WHERE present = 1
  AND COALESCE(valid_from, '0000-01-01') <= :as_of
  AND COALESCE(valid_to, '9999-12-31') > :as_of
  AND status NOT IN ('proposed','retracted');
```

- 不承诺完整 bitemporal：notes.sqlite 只存“当前投影”，没有历史版本表；历史靠文件 git。不要对外宣称“可查询任意时间点的系统认知”。

## 5. 分期与验收

### 5.0 总表

| 期 | 主题 | 主要交付 | 依赖 |
|---|---|---|---|
| P0 | 拆库 + 字段 | `notes.sqlite`（note_index/chunk/fts/vec）；6 字段 frontmatter + 投影；检索路由到笔记库 | 无（本文的拆库部分） |
| P1 | 检索与 note 专用能力 | head chunk、title+tldr 前缀、notes 自己的 embed_cache、status/valid 过滤、相似笔记 | P0 |
| P2 | claim/edge/图查询 | 受控块解析、claim/evidence/edge/slot 表、claim FTS/vec、矛盾/盲区/去重查询、只读工具 | P0（P1 可并行） |
| P3 | 复习调度/检索日志 | `review`、`retrieval_log`、due 计算、复习工具；与 line.review_queue 的展示合并 | P2 |

### 5.1 P0：拆库 + 字段

交付：

- 每个 collection 新增 `notes.sqlite`；笔记的 chunk/FTS/向量从 `index.sqlite` 迁出，`index.sqlite` 只留资料的 chunk/vec。
- `note_index` 投影 6 个字段；`get_note` 返回 frontmatter；`list_notes` 支持 status/include。
- `dedupe_key` 一并迁到 `note_index`，保留“非 NULL 唯一”的幂等语义（`docs/API.md:250-253`）；`create_note` 的 `duplicate_of` 行为不变（`server/kb/service.py:1362-1399`）。
- `create_note`/`update_note` 接收并校验 6 个字段；HTTP/MCP/宿主三处参数同步。
- 检索：`target=notes` 只查 notes.sqlite；`target=sources` 只查 index.sqlite；`target=all` 合并两库；`line` 只作用于笔记（保持 `server/kb/search.py:230-240` 的语义）。
- `notes.sqlite` 的 `meta` 写 `built_at/stale/embed_model/dim`；`store.index_status` 能分别报告两个库。
- `service.reindex` 增加 `mode=notes`（或独立 `reindex_notes`）；资料 `mode=full/vectors` 不再顺带重建笔记（现有 `include_notes=True` 的默认行为要在这里拆开，`server/kb/ingest.py:790-800`）。
- 迁移：首次打开旧 collection 时按 md backfill；旧 `index.sqlite` 里的 note chunk/vec 在验证后清理。

验收：

1. `tests/e2e.py` 笔记段（`tests/e2e.py:560-668`）全部用例保持通过；新增：
   - create 带 `tldr/status/valid_from/valid_to/confidence` → GET 返回同值；
   - 不带新字段的旧笔记 GET 默认 `status=active`，文件字节不变；
   - `PATCH` 旧 `base_rev` → 409；字段编辑走新 base_rev；
   - `superseded_by` 自指/成环 → 400，文件不写；指向不存在 slug → 200 且投影 `unresolved`；
   - `target=notes` + 仅资料含有的 token（带 embedding 的测试配置）返回 0；`target=sources` + 仅笔记含有的 token 返回 0。
2. 重建：删除 `notes.sqlite` → `POST /admin/reindex`（或 notes backfill）→ 笔记数、chunk 数、`note_index` 行与删除前一致（向量在 provider 可用时一致）。
3. 旧库检查：
   ```sql
   SELECT count(*) FROM chunk c JOIN doc d ON d.doc_id=c.doc_id
   WHERE d.kind='note';  -- 期望 0
   ```
4. `GET /collections/{id}` 的索引状态在 notes.sqlite 缺失时显示笔记侧 missing，而资料侧仍 ok。

明确不做：

- 不解析 claim 块、不建 claim/edge 表。
- 不批量重写旧笔记的 frontmatter。
- 不改进笔记 embedding 输入（title+tldr 前缀是 P1）。
- 不改 `NOTE_TYPES` 五类；不把 status 并入 type。
- 不做复习调度/日志。
- 不合并 `index.sqlite` 的 `doc` 目录行（P1 再议）。

### 5.2 P1：检索与 note 专用能力

交付：

- 笔记 head chunk（title+tldr）；body chunk 沿用标题切分，`embed_text` 加 title/tldr 前缀（§7.2）。
- notes.sqlite 自己的 `embed_cache`；缓存键改为 `sha256(embed_text)`。
- 默认过滤 `refuted/superseded/archived`；返回 `tldr/status/valid_to`。
- 相似笔记：`kb_note_similar` 或 `/notes/{id}/similar`，只用笔记库向量。
- 写入侧：agent create 时 `tldr` 缺失只警告；`dedupe_key` 仍幂等（`docs/API.md:250-253`）。

验收：

1. 单元测试：给定 title/tldr/body，`embed_text` 精确等于约定拼接；head chunk 的 `text` 含 title+tldr，`heading IS NULL`。
2. 改 tldr → 该笔记的 `embed_hash` 变化、旧缓存不命中；只改 status/confidence/valid_* → `embed_hash` 不变。
3. `kb_search` 的 note 结果带 `status/tldr`；`include=all` 能看到 superseded；默认看不到。
4. `tests/eval_search.py` 的笔记集基线不回退；新增“仅 title 文本”的查询能命中（用固定假 provider 断言输入构造，不依赖模型质量）。
5. 不存在资料块出现在 `target=notes` 结果里（词法+向量两条通道都测）。

明确不做：

- 不建 claim/edge。
- 不做自动 tldr 生成、不做自动标签。
- 不做跨笔记重复合并。
- 不改资料侧 embedding 输入。

### 5.3 P2：claim/edge/图查询

交付：

- `claimblock` 解析器 + `split_claim_blocks`，解析错误进 `claim_error`。
- `claim`/`claim_evidence`/`edge`/`edge_decl`/`slot`/`claim_vec` 表；单篇重建幂等。
- claim FTS + claim 向量（独立表，同模型）；`target=notes` 可包含 claim 结果，`kind='claim'`。
- 只读工具：`kb_claim_search`、`kb_claim_get`、`kb_claim_conflicts`、`kb_claim_coverage`；`kb_search` 结果里 claim 带 `[[slug#c1]]`。
- 写入：`kb_note_create/append` 可写 claim 块，agent 产出强制 `status=proposed`；人类通过文件/PATCH 写。

验收：

1. 解析 fixture：12 个关系词各一条（`mentions/context` 走 `claim_evidence`，其余走 `edge`）、行内列表/块列表、引号/`#`/中文/长 object；坏例（key 行缩进、列表项未缩进、未闭合、重复 id、重复键、未知关系、bool object）全部报错且不产生半套投影。
2. 幂等：同一文件重建两次，claim/evidence/edge 行数一致；删掉一条 claim 后重建 → `present=0`，引用它的 edge 在 `kb_claim_get` 里标 unresolved。
3. claim 块编辑（只改 object）不改变 note chunk 数/正文向量；改正文才改变。
4. 矛盾 SQL 用两条人工 fixture（同 functional slot 不同 object；极性相反）各命中一对；`same_as` 已登记的 pair 不再报。
5. 盲区 SQL：零 claim 笔记、无 evidence claim、refuted 无证据、未回答开放问题各命中一条 fixture。
6. 去重：同 note 同 slot/object 第二次写入返回 reuse；跨 note 同义返回 same_as 候选且不阻止写入。
7. `kb_claim_search` 默认不返回 proposed/refuted/superseded；显式 `include` 才返回。

明确不做：

- 不做自动抽取旧笔记 claim 的全库批处理（最多做离线提议，人工审核后写入）。
- 不做自动矛盾裁决、不自动改 status、不自动 supersede。
- 不物化传递闭包，不做图数据库/图 UI。
- 不做 claim 级复习调度（P3）。
- 不合并笔记、不跨笔记删重。

### 5.4 P3：复习调度与检索日志

交付：

- `review`/`retrieval_log` 表；`kb_review_due`、`kb_review_record` 工具（或 HTTP 对应）。
- 调度：对 active claim 计算 `due_on`；结果四档 `again/hard/good/easy`，间隔按简单规则增长（例如 `again` 重置 1 天，`good` ×2.5，`easy` ×3.5，`hard` ×1.2，ease 限制在 1.3–2.8），公式固定在代码与测试里，不引入 FSRS。
- `retrieval_log` 记录搜索 query、返回的 claim/note、rank、cited、feedback；`cited` 默认 0，由上层在引用时标 1。
- 学习线 `review_queue`（`server/kb/lines.py:19-26`）只在**展示层合并**：line 文件里的队列仍是作者手写意图；系统调度结果不自动写回 line JSON（避免后台任务改文件、rev 打架）。

验收：

1. 固定时钟下，同一 review 记录重复计算 due 结果一致；四档结果产生预期间隔。
2. `kb_review_due` 返回按 due 升序，分页稳定；不返回 refuted/superseded/present=0。
3. `retrieval_log` 每次搜索一条，字段完整；日志条数超过阈值时有上限/清理策略。
4. 复习记录不修改任何 md 文件（用文件 mtime/hash 断言）。
5. 关掉复习功能不影响笔记读写与检索。

明确不做：

- 不做完整 FSRS/Anki 导入导出。
- 不做通知/日历/移动端。
- 不做自动写回 `review_queue`。
- 不做跨设备同步。

### 5.5 依赖矩阵

| 能力 | 依赖 | 未满足时 |
|---|---|---|
| 6 字段写 frontmatter | 无 | 可先做；`get_note` 立刻能读到 |
| 6 字段过滤/索引 | notes.sqlite 的 `note_index`（或 index.sqlite 临时列） | 只能进程内过滤，不能进 SQL |
| `target=notes` 严格隔离 | 拆库完成 | 继续受 `server/kb/search.py:315-346` 混召回影响 |
| claim 表 | notes.sqlite | 放 index.sqlite 会二次迁移，不建议 |
| claim 向量 | notes.sqlite 的模型 meta + 独立 cache | 与资料共用 cache 会互相污染 |
| 矛盾/盲区查询 | claim + slot + edge | 只能做文本搜索 |
| 复习调度 | claim + review + 可选 retrieval_log | 没有稳定对象可调度 |
| `target=all` 合并 | 两个库都可用 | 只能单库 |

### 5.6 与“拆库”任务的接口

拆库任务（P0）负责：`notes.sqlite` 文件、`store` 路径/状态、notes chunk/vec 迁移、检索路由、backfill。本文负责：表的目标形状（§3.5）、字段语义（§2）、claim 块语法（§3.2）、关系词（§4.1）。

两边必须对齐的三件事：

1. `note_index` 列名与类型（§3.5），避免 P2 再 ALTER。
2. `meta.embed_model/dim` 的写入时机与 `index_status` 语义（`server/kb/store.py:162-181`）。
3. `target=notes` 的路由规则：笔记库不返回资料块；claim 结果属于 notes target。

## 6. 反模式与护栏

1. **agent 直写 active**：MCP/宿主写入的 claim 一律 `status=proposed`、`origin=agent`；edge 随声明 claim 继承（§4.1），不单独放行。解析器缺省也是 proposed。只有显式确认（人工编辑或 `kb_note_confirm` 类工具）才置 active。文件里也写 `status: proposed`，不要依赖“解析器默认 active”。
2. **用 type 表达生命周期**：`type` 保持五类（`server/kb/notes.py:16`），生命周期只走 `status`；否则 MCP 枚举、列表过滤、UI 全部要跟着改。
3. **自动 supersede / 自动合并**：新 claim 不能因为“看起来更具体”就自动取代旧 claim；`supersedes` 必须显式声明，`valid_to`/`superseded_by` 由作者填。跨笔记重复保留两条，用 `same_as` 关联。
4. **只写 DB 不写文件**：每条 edge 必须在某篇笔记的 claim 块里有 `edge_decl`；DB 里没有 decl 的 edge 视为 bug，重建时回收。claim 同理，文件里没有的 claim 只能以 `present=0` 墓碑存在。
5. **自动重编号 claim id**：id 是引用锚点（`[[slug#c1]]`），改名会让 edge/复习/日志全部悬空。工具不得批量重排；删除就是删除，重建后旧 id 以墓碑保留。
6. **把 claim 块塞进正文向量**：正文切块前剔除 claim 块；claim 单独向量化。否则同一句话两路召回、双计分。
7. **把笔记向量混回资料 vec 表**：拆库后笔记只写 `notes.sqlite`；任何“先塞回 index.sqlite 再迁”的捷径都会重新引入 `server/kb/search.py:315-346` 的混召回。
8. **无证据的 supports/refutes**：尤其 LLM 编页码。证据 slug 必须存在，page ≤ `doc.pages`；不确定就用 `mentions`/`context` 或不写。引用可复核是现有库的硬规则（`server/kb/search.py:353-363`）。
9. **把 note.status 从 claims 自动 rollup 成文件值**：rollup 只做视图（例如“全部 claim 都是 refuted → 显示已反驳”），不自动改写 frontmatter；文件状态由作者决定，避免一次重建把作者意图改掉。
10. **全库一次性自动抽取 claim 并激活**：批量提议要限额、进审核队列，默认 proposed；不允许一个 agent 任务把几百条 claim 直接写成 active。
11. **用 tldr 代替证据/验证**：tldr 只是检索锚点和摘要，不参与“真假”判断；claim 的证据仍看 `claim_evidence`。
12. **删除 claim 时硬删行**：会级联删掉 edge/review/日志历史，且重建前后 id 不稳定；用 `present=0, status='retracted'`。
13. **在 P0 之前建 claim 表**：会先落在 index.sqlite，拆库时再迁一次；P2 必须等 notes.sqlite 就绪。
14. **默认检索包含 proposed/refuted/superseded**：笔记默认只取 `active/open/conjecture`，claim 默认只取 `active/conjecture`；proposed 只在审核工具里看，避免 agent 草稿污染答案。
15. **把 `review_queue` 当成调度结果写回 line JSON**：后台任务写文件会与用户编辑撞 rev；调度状态只放 notes.sqlite，line 队列只做展示合并。

## 7. notes 专用 embedding

### 7.1 现状与目标

现状（`server/kb/ingest.py:320-390`）：

- 输入 = `chunk.text`，hash = `sha256(chunk.text)`（`:351`）；
- 不包含 title/heading（title 只在词法排序乘 1.25，`server/kb/search.py:397-421`）；
- 笔记与资料共用 `vec`/`embed_cache`（`server/kb/db.py:215-229`）。

目标：

- 笔记有独立的 `note_chunk`/`note_chunk_fts`/`note_chunk_vec`/`embed_cache`；
- embedding 输入包含 title + tldr + heading + 正文；
- claim 单独一张向量表，不混进 note chunk。

### 7.2 切块与输入构造

切块：

1. 从 body 中剔除 claim 块（§3.3 的 `split_claim_blocks`），得到 `clean_body`；剔除时保留偏移映射，chunk 与 `outline_nodes`（`server/kb/chunking.py:298-303`）的 `char_start/char_end` 统一经 `to_full_offset` 映射回原文件偏移，保证编辑器定位与 chunk 一致。
2. 生成一个 **head chunk**：`role='head'`，`heading=NULL`，`char_start=char_end=0`，`text = title + "\n" + (tldr or "")`。正文为空、或只有 claim 块的笔记也能被检索。
3. body chunk 沿用 `build_note_chunks(clean_body)`（`server/kb/chunking.py:269-295`），保留 `page=NULL`、`heading=heading_path`、1200/600/80 的现有参数。

`embed_text` 构造（只送 embedding，不改 `text`）：

```text
{title}｜{tldr}

{heading_path}

{chunk_text}
```

- `title` 截断 120 字符，`tldr` 截断 200 字符，`heading_path` 原样，`chunk_text` 原样。
- 用固定分隔符（`｜`、换行）让模型能区分标题/摘要/上下文；不要重复 title 多次。
- 整段控制在 ~2000 字符以内；bge-m3 的上下文足够，但过长会稀释正文。
- `chunk.text` 仍存原文，供 FTS、snippet、citation；`embed_text` 只用于向量与缓存键。
- head chunk 的 `text` 已经是 title+tldr，`embed_text` 直接等于 `text`，不再套用上面的三段式前缀。

不做：

- 不把整篇笔记拼成一个向量（长笔记会稀释，且无法按节引用）。
- 不把 claim 块放进 body chunk 的 `text`（claim 有自己的 FTS/vec）。
- 不在 P1 引入多向量/ColBERT 之类；先把输入构造做对。

### 7.3 缓存、失效与重建

- `notes.sqlite` 自己的 `embed_cache`，键 `(model, sha256(embed_text))`；hash 用 `embed_text`，不是 `chunk.text`（对应 `server/kb/ingest.py:351` 的改造）。
- 失效规则：
  - 改 title/tldr/heading/正文 → 对应 chunk 的 `embed_hash` 变 → 重嵌；
  - 只改 status/confidence/valid_* → 不重嵌（`embed_text` 不变）；
- 改 claim object → 重嵌该 claim 的 `claim_vec`；只改 claim status → 按可见性增删：`proposed → active` 需补嵌，`active → refuted/superseded/retracted` 删行，不重算其他 claim。
- 模型/维度变化：`notes.sqlite.meta.embed_model/dim` 与当前配置不一致 → 笔记侧 stale；资料侧不受影响。`mode=full` 的资料重建**不应**顺带重建笔记（拆开后分开触发）；笔记在写路径内增量重建，另有 notes 专用 rebuild。
- 删除笔记：级联删 `note_chunk`→`note_chunk_vec`、`claim`→`claim_vec`；`embed_cache` 可保留（按 hash 复用），按容量上限清理。

### 7.4 claim 是否进同一向量库

结论：**同一个 notes.sqlite，但独立 `claim_vec` 表**；共用同一 provider/model/dim。

理由：

| 维度 | note chunk | claim |
|---|---|---|
| 输入 | title+tldr+heading+正文 | subject+predicate+object（可加 note title 前缀） |
| 过滤 | note status/validity | claim status/polarity/validity/evidence |
| 重建频率 | 正文/标题变 | claim 块变，正文不变 |
| 结果语义 | 上下文段落 | 可引用的命题 `[[slug#c1]]` |
| 计分 | 段落相似度 | 命题相似度，粒度更短 |

如果混进同一张表：

- 无法按 claim 状态过滤（proposed/refuted 不该默认召回）；
- 一条 claim 和它所在的段落会互相“重复召回”；
- 重建 claim 会牵动 note chunk 的 vec 行；
- citation 形态无法区分。

同模型的好处：查询期可以把两路分数放在同一尺度上做 RRF；未来做“段落→命题”的跨层相似也不需要换模型。

claim embedding 输入建议：

```text
{note_title}｜{subject}。{predicate}：{object}
```

- `note_title` 前缀截断 80 字符，用于消歧（不同笔记里的“判断顺序”）。
- 不加 evidence 文本（引用不是语义内容），不加整篇正文。
- 只嵌 `active`/`conjecture`；`proposed` **不进 claim_vec**（审核通过转 active 时补嵌），草稿只走 claim FTS；`refuted`/`superseded`/`retracted` 不嵌。
- `claim_vec` 的 `model` 与 `note_chunk_vec` 保持一致；`meta.dim` 只有一个。
- 数量控制：一条笔记 10–50 条 claim 是可接受上限；超出时先提示拆分笔记，而不是无上限嵌。

### 7.5 检索融合

- `target=notes`：note chunk 一路 + claim 一路，各自 RRF 后合并；默认 claim 只取 `active/conjecture`，`include=all` 才取 proposed。
- `target=all`：notes（chunk+claim）与 sources 两库合并；按来源类型保留召回通道，再统一 RRF；不要先把分数归一化到不可比的尺度。
- 结果字段：`kind` 扩展为 `note_chunk|claim|source`；claim 结果带 `claim_id`、`note_slug`、`status`、`valid_to`、`citation=[[slug#c1]]`。
- 去重：同一 claim 的 note chunk 与 claim 结果都保留（上下文 vs 命题）；同一 claim 的 `same_as` 多条只展示一条，其余折叠。
- `line` 过滤只作用于笔记（含 claim 所属笔记），资料不受影响（保持 `server/kb/search.py:230-240` 的语义）。

### 7.6 检索验收指标（不追求模型调参）

- 输入构造单测：title/tldr/heading/正文拼接精确；claim 块不出现；head chunk 存在。
- 缓存单测：只改 status 不重嵌；改 tldr 重嵌；换模型整库 stale。
- 隔离单测：`target=notes` 不返回 source；`target=sources` 不返回 note；`target=all` 两者都有。
- 状态单测：默认不返回 superseded/refuted/proposed；`include=all` 返回。
- 回归：`tests/eval_search.py` 现有笔记集指标不回退（作为门槛，不追求提升）。

## 8. 开放问题（需要 lead/用户拍板）

1. **index.sqlite 的 doc/note 目录行何时退役**：P0 保留 `doc.kind='note'` 作为全局目录（列表/统计仍用它），还是直接让 notes.sqlite 成为唯一来源？前者迁移小、有重复投影；后者干净但要改 `list_docs`/统计/搜索的 join。
2. **note.status 是否允许从 claims 自动派生**：建议不写回文件，只做视图；需要确认 UI 是否接受“文件状态”和“展示状态”可能不同。
3. **slot 的 functional 编辑入口**：放 `collection.json`（文件真相）还是做一个只读 UI + 手工编辑？这决定 slot 表是纯投影还是带编辑缓存。
4. **evidence 页码校验严格度**：slug 不存在/page 越界时，整条 claim 拒绝，还是保留 claim、把 evidence 标 `unverified`？前者安全但会挡住草稿；后者宽松但可能让假页码进库。
5. **review 状态是否写回 `line.review_queue`**：建议只读合并，不写文件；如果用户希望离线也能看到 due，需要另定同步策略。
6. **claim 自动抽取是否做**：若做，只做离线“提议”工具，产出 proposed + 人工审核；不做全库自动激活。需要确认是否在 P2 范围内。
7. **12 个关系词是否要调整**：例如用 `exemplifies`（谱例例证）替换 `derives_from`，或增加 `part_of`。当前按“证据 4 + 命题 8”分组；一旦对外发布就不要再改词表（改词要迁移 edge）。
8. **claim id 是否允许人类可读的语义 id**：当前限制小写字母/数字/点/下划线/连字符；中文 slug 不支持，保持引用稳定。是否接受？

## 附录 A：解析与重建 fixture 清单

- 正常：12 个关系词各一条；行内列表；块列表；引号值；中文标点；`C011#p49`；`[[note#c2]]`；空 evidence/edges。
- 坏例：key 行缩进 2 空格；列表项未缩进；未闭合 fence；块内嵌套 fence；重复 `id`；重复 key；`status: activ`；`polarity: 2`；未知关系；`object: true`（bool）；object 超 400 字；12 条以上 evidence。
- 幂等：同一 md 连续重建两次，比较 `claim`/`edge`/`claim_evidence` 的 `SELECT * ORDER BY ...`。
- 删除：删一条 claim → `present=0`；删整篇笔记 → 级联无残留；edge 目标缺失 → `unresolved` 可查。
- 状态：proposed 不出现在默认检索；refuted/superseded 只在 include=all；as_of 查询能取到当时有效的旧 claim。

## 附录 B：实现涉及的文件（P0-P3，按阶段）

| 阶段 | 预期改动 |
|---|---|
| P0 | `server/kb/store.py`、`db.py`、`notes.py`、`frontmatter.py`、`ingest.py`、`search.py`、`service.py`、`httpd.py`、`mcp_server.py`、`src/host/agent.js`、`tests/e2e.py`、`docs/API.md` |
| P1 | `server/kb/chunking.py`、`notes.py`、`ingest.py`、`search.py`、`tests/e2e.py`、`tests/eval_search.py` |
| P2 | 新 `server/kb/claimblock.py`、`db.py`（notes 库 schema）、`notes.py`、`ingest.py`、`search.py`、`mcp_server.py`、新 `tests/claim*.py` |
| P3 | `server/kb/review.py`（新）、`mcp_server.py`、`lines.py`（只读合并）、`tests/e2e.py` |

（本文件是调研产出，以上文件均未改动；P0 的拆库实现与本文的 schema 必须在同一个变更里对齐，避免二次迁移。）
