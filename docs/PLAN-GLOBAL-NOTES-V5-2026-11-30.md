# 全局笔记库 v5：跨 Store、与资料库无关

状态：**已实施（2026-11-30 自查通过：e2e 84 / MCP 18 / host 45 / client 22 / jobs-quota 107 / global-notes 2）**

取代：`docs/PLAN-GLOBAL-NOTES-2026-11-30.md`（v4，每 Store 一个 notes.sqlite）。
旧 `docs/PLAN-NOTES-SPLIT-2026-11-30.md` 已 superseded。

## 1. 目标

笔记是一个**独立于资料库的整体**：

- 一个 daemon 运行目录只有一套笔记：`<runtime>/notes.sqlite` + `<runtime>/notes/*.md`；
- 不按 store 分，不按 collection 分，笔记没有 `collection_id` / `collection` / `line` 归属；
- 资料库的 `index.sqlite` 只装 source，笔记不再写入任何资料库索引；
- 旧版留在各 collection 的测试笔记，默认在启动时 **drop**；
- 可以整体清空（`POST /notes/reset`），可以从 md 重建索引（`POST /notes/rebuild`）。

非目标（本轮不做）：

- claim / edge / 双时间 / review 等 P2 结构；
- 旧笔记的逐条迁移与向量复制（用户确认现有笔记都是测试数据）；
- 笔记按资料库过滤（已明确取消归属）。

## 2. 目录与数据模型

```
<runtime_dir>/                     # 默认 ~/.dsh/knowledge-butler，KB_RUNTIME_DIR 可覆盖
  notes.sqlite                     # 全局笔记投影（可重建）
  notes/<slug>.md                  # 唯一真相：frontmatter + 正文
  .kb-butler/trash/notes/          # 删除/清空后的 md
  .kb-butler/trash/legacy-notes/   # 旧 collection/notes 的 drop 现场
```

笔记库复用 `CollectionDB` 的 schema：`meta/doc/chunk/chunk_fts/chunk_trgm/vec/embed_cache/note`。

- `CollectionDB(notes.sqlite, "__global__", "__notes__")`；
- `doc.kind='note'`，`doc.line_id=NULL`，`doc.rel_path='notes/<slug>.md'`；
- note id 全局唯一；slug / dedupe_key 全局唯一；
- md 是唯一真相，SQLite 只是投影；`rebuild()` 扫描 md 重建。

## 3. 生命周期

### 3.1 启动

`Service.__init__`：

1. `GlobalNotes(runtime_dir, provider).ensure()` 建空库/目录；
2. `_validate_registry()`；
3. `drop_legacy_notes(stores)`：对每个 collection，若 `meta.notes_dropped != '1'`，级联删
   `doc.kind='note'`，把 `<collection>/notes` 移到
   `<store>/.kb-butler/trash/legacy-notes/<collection>/<ts>`，写 `notes_dropped=1`。

drop 是幂等的；无 `index.sqlite` 且无 `notes/` 的 collection 直接跳过。

### 3.2 清空与重建

- `POST /notes/reset`：`{move_files:true}` 把 md 移到 trash，删 `notes.sqlite*` 并重建空库。
- `POST /notes/rebuild`：扫描 `notes/*.md`，重建 doc/chunk/note/向量；md 损坏时保留正文并标
  `read_error`，不静默删除。

### 3.3 删除与更新

- 删除：md 移到 `<runtime>/.kb-butler/trash/notes/`，再删 doc（级联 chunk/vec/note）；
- 更新：先校验 `base_rev`，再写 md（atomic + backup），最后重建该笔记投影；
- md 写入失败不删旧文件；SQLite 失败时 md 仍保留，可 `rebuild` 修复。

## 4. 检索

### 4.1 入口

- `target=notes`：只查全局笔记库，不 resolve store/collection；
- `target=sources`：只查当前 store/collection 的资料库，行为不变；
- `target=all`：资料 lane 限当前 collection，笔记 lane 全局；两路结果带
  `index:"sources"|"notes"` 合并。

### 4.2 配额与融合

- `q_note = floor(k * 0.25)`（k<4 为 0）；
- 资料取 `k - q_note`，笔记取 `q_note`；笔记不足时用资料补足；
- 无 rerank 时每 3 条资料插 1 条笔记，不混排分数；
- 结果保留 `sections{sources,notes}` 供调试；`degraded` 合并两路。

### 4.3 引用

- 笔记：`[[slug]]`（无页码）；
- 资料：`[[slug#pN]]` 或 `[[slug#heading]]`；
- `kb_get` 支持笔记 slug / note_id / note chunk_id，返回全文与 `[[slug]]`。

## 5. API

### HTTP

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/notes` | 全局列表；`type`/`q`/`tag`/`limit`/`offset` |
| POST | `/notes` | 创建；`title`/`body`/`type`/`tags`/`dedupe_key` |
| GET | `/notes/{id}` | 详情；`status`/`doc_status`/`read_error` 分开 |
| PATCH | `/notes/{id}` | 更新；`body` + `base_rev` |
| DELETE | `/notes/{id}` | 删除到 trash |
| GET | `/notes/search` | 全局笔记检索；必须先于 `/notes/{id}` 匹配 |
| POST | `/notes/reset` | 清空（`move_files` 默认 true） |
| POST | `/notes/rebuild` | 从 md 重建 |
| GET | `/notes/by-slug/{slug}` | 按 slug 取笔记（`kb_get` 兜底） |

旧 `/collections/{id}/notes` GET/POST 保留兼容，但忽略 collection，返回全局笔记。

### MCP

- `kb_note_list` / `kb_note_sample` / `kb_note_create` / `kb_note_append` / `kb_capture`
  去掉 store/collection/line 参数，全部走全局；
- `kb_search` 的 `target=notes` 走 `/notes/search`；
- `all_collections` 的 `target=all` 先查各 collection 的 source，再合并一次全局笔记；
- `kb_stats` 返回顶层 `notes_index`，`totals.notes` 是全局笔记数；
- `kb_session_log` 仍保留 collection/line（学习线归属，不属于笔记本体）。

## 6. 兼容与回滚

- `format_version` 仍为 1：本轮没有拆 store 内文件，旧版读到的是 source-only
  `index.sqlite`；旧版看不到全局笔记，但不会损坏资料库。
- 回滚代码即可恢复旧版笔记 API；全局笔记文件仍在 `<runtime>/notes/`，不会被旧版触碰。
- 旧 collection 的 `notes/` 在 drop 后已移到 trash，如需人工找回从 trash 取。

## 7. 测试

已通过：

- `python3 tests/e2e.py`：84 项；
- `python3 tests/mcp_selftest.py`：18 项；
- `node tests/host.mjs`：45 项；
- `node tests/client.mjs`：22 项；
- `python3 tests/jobs_quota.py`：107 项；
- `python3 tests/global_notes.py`：2 项（跨 store、drop、reset、rebuild）。

## 8. 待收尾

- `docs/API.md`、`README.md`、`docs/ARCHITECTURE.md`、`docs/DETAIL.md`、`BUILDLOG.md`
  同步本文件；
- quota 是否把 runtime notes 纳入统计；
- 客户端「清空」已加入笔记页，删除单条仍未在 UI 暴露；
- `notes_embedding` 独立配置暂未提供写 API，当前继承 store 默认 embedding。
