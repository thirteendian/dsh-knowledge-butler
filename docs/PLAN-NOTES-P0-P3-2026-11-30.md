# 笔记系统 P0–P3 实施记录（2026-11-30）

状态：已实施，待用户验收。全局笔记库仍为跨 store 单例：
`<runtime>/notes.sqlite` + `<runtime>/notes/*.md`，不归属任何资料库。

## P0：修漏洞

| 项 | 做法 | 落点 |
|---|---|---|
| A1 中文查询不命中 | `query_terms` 做中文 bigram（同时保留 4-3 这类术语），英文按词 | `server/kb/note_text.py` |
| A2 每词只取最新 40 条 | 检索改为一次 OR LIKE，不再按 term `LIMIT 40`；Python 打分后统一截断 | `server/kb/global_notes.py:1233` |
| A5 chunk id 复用 | `chunk.uid = "ck_"+sha256(doc_id,page,heading,char_start,char_end,text)[:24]`，`get_chunk` 接受 uid 或旧整数 | `server/kb/db.py` |
| B1 PATCH 只改正文 | PATCH 支持 `body/title/tags/type/sources/status`，partial 更新，内容变化才重嵌 | `server/kb/global_notes.py:812` |
| B4 sources 不可反查 | 正文 `[[...]]` 与显式 `sources` 合并写入 `note.sources_json` + `note_source`；新增 `GET /notes/by-source` | `global_notes.py:1431` |
| B7 锁不一致 | `get_note/list_notes/search/reset/update/delete` 统一 `self._lock` | `global_notes.py` |
| A6 无金标 | `tests/notes_eval.py` 固定中文、老笔记、uid、PATCH、status、source、link、claim、trash、import 行为 | `tests/notes_eval.py` |

## P1：便宜的大改善

| 项 | 做法 | 落点 |
|---|---|---|
| A3 全表 Python 点积 | 优先 numpy 矩阵乘；无 numpy 回退旧循环 | `global_notes._vector_scores` |
| A4 标题不进索引 | `_index_note` 插入 head chunk（title+tags），正文切块照旧 | `global_notes._index_note` |
| restore | 删除进 `<runtime>/.kb-butler/trash/notes/`；`GET /notes/trash` + restore | `global_notes.py:939` |
| import | `POST /notes/import`，默认 dry-run，报告 invalid/conflict/dedupe | `global_notes.py:1037` |
| agent 三动词 | host 增加 `kb_note_append`/`kb_note_patch`；MCP 增加 patch/delete | `src/host/agent.js`、`server/mcp_server.py` |
| resolve | `GET /notes/resolve?ref=`；客户端引用点击不再靠前 50 条猜 | `httpd.py`、`client/src/30-data.js` |
| rebuild 两段 | `{vectors:false}` 只重建投影；向量可后续补 | `global_notes.rebuild` |

## P2：链接与状态

- `note_link`：`replace_links` 在每次索引时重建出链；`outgoing/backlinks/related` 提供一跳扩展。
- 检索 `expand_links=1` 把强命中的一跳邻居以 0.4 倍分补入。
- 生命周期：`active/open/conjecture/refuted/superseded/archived`；默认过滤后三者，`include_superseded=1` 才带出。

## P3：claim

- `note_claims.py`：`claim`、`claim_evidence`、唯一键 `UNIQUE(domain,slot,object,polarity)`；`slot=domain.subject.predicate`，把 domain 放进唯一键，避免跨主题冲突；`polarity` 区分正/负命题。
- 双时间：`valid_from/valid_to/recorded_at`；`contradictions` 只在同 domain+slot、有效期重叠、object 不同时成立。
- claim 写在正文的 `kb-claim` 受控块，DB 只是投影；坏块入 errors，不影响其他块。
- `GET /claims`、`/claims/{id}`、`/claims/contradictions`、`/claims/coverage`。

## 验证

```
python3 tests/notes_eval.py          # 9
python3 tests/note_text.py           # 43
python3 tests/note_links.py          # 31
python3 tests/note_claims.py         # 7
python3 tests/global_notes.py        # 2
python3 tests/e2e.py                 # 84
python3 tests/mcp_selftest.py        # 18
python3 tests/jobs_quota.py          # 107
node tests/host.mjs                  # 45
node tests/client.mjs                # 22
npm run build
```

## 已知边界

- import 只接受 daemon 能读到的本地路径；没有做“允许根目录”白名单，需在受信环境使用。
- rebuild `vectors:false` 是同步投影重建；向量补算仍走现有嵌入路径，没有独立的笔记 jobs。
- claim 仅从 md 受控块投影；agent 自动生成 claim 时必须 `status: proposed`，审核前不计入默认检索。
