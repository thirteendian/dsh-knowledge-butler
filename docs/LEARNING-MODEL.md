# 学习领域模型（Learning Model）

本文件描述 `server/kb/learning.py` + `server/kb/learning_store.py` 的领域模型、进度语义、
训练事件事务、图谱/续学 DTO 与旧学习线迁移规则。它是实现契约，改动这些语义时须同步更新
`tests/test_learning.py`、`tests/test_learning_model.py`。

## 1. 目标与边界

- 解决三个问题：**领域/知识点/概念网络可表达**、**训练记录原样可审计且可撤销**、
  **同一知识点在多领域/多学习线下的进度可区分**。
- 数据落在 store 根目录的 `learning.sqlite`，与检索索引、旧 `progress.json` 解耦。
- 模型、存储、daemon Service/HTTP 与 MCP 桥均已接入；Host 代理、客户端 UI 与旧学习线 JSON
  仍不在本阶段改动范围。学习数据只写 store 根级 `learning.sqlite`，不迁移真实库，旧数据以
  “迁移映射”的方式共存。
- 单测均为临时目录 + 纯标准库，不启动 daemon、不触碰 OCR。

## 2. 数据模型

| 对象 | 表 | 说明 |
| --- | --- | --- |
| Domain | `learning_domain` | 领域，`parent_id` 组成层级（如巴洛克 → Partimento / 对位 / Solfège） |
| Concept | `learning_concept` | 知识点；`kind` 可区分 concept / pattern / gesture 等 |
| ConceptDomain | `learning_concept_domain` | 多对多成员关系，带 `role`（默认 `member`） |
| ConceptEdge | `learning_edge` | `part_of` / `prerequisite` / `related` / `instantiates` / `assesses` / `trains_with` |
| SyncPolicy | `learning_sync_policy` | 显式声明“哪种关系在哪个作用域之间同步训练” |
| ConceptProgress | `learning_concept_progress` | 每个 `(concept_id, scope_key)` 一行，保存 direct / transfer |
| DomainProgress | `learning_domain_progress` | 领域派生分（聚合成员进度，见 §6） |
| TrainingEvent | `learning_event` | 一次训练事实；`event_id` 由调用方给出，是幂等键 |
| ProgressEffect | `learning_effect` | 该事件对每条进度的影响（before/after/delta、策略、撤销指针） |
| LineState | `learning_line_state` | 学习线当前位置与状态，`rev` 做 CAS |
| SessionBinding | `learning_session_binding` | 学习线 ↔ 会话 / 工作区绑定 |
| LegacyConceptMap / LegacyItemMap | `learning_legacy_*` | 旧文本项 → 新概念的稳定映射 |

SQLite 使用 WAL、`foreign_keys=ON`，写事务统一 `BEGIN IMMEDIATE` 并串行化（进程内 RLock），
避免读-改-写竞争。

## 3. 稳定 ID 规则

- 所有实体都接受调用方显式传入 ID（`domain_id` / `concept_id` / `edge_id` / `policy_id` /
  `event_id` / `line_id`），显式 ID 永不复用、永不重写；未传时生成带前缀随机 ID。
- 旧文本迁移使用**确定性 ID**，换机器、重复迁移结果一致：
  - 身份 `identity`：优先 `note:<note_id>`，否则 `text:<NFKC + casefold + 空白折叠>`；
  - 概念 ID：`con_legacy_<sha256(identity)[:24]>`；
  - 迁移事件 ID：`evt_legacy_<sha256(canonical_json([collection, line, domain, identity]))[:24]>`。
- `event_id` 是训练事件的幂等键：同一 ID 同一请求体返回 `idempotent=true`；请求体不同则
  `conflict`，不会覆盖已有事实。

## 4. 作用域（Scope）

`Scope.of(scope_type, domain_id=None, line_id=None)` 只有三种合法组合：

| scope | 约束 | `scope_key` |
| --- | --- | --- |
| `shared` | 不挂 domain/line | `shared` |
| `domain` | 必须给 domain，不能给 line | `domain:<domain_id>` |
| `line` | 必须给 line，可再给 domain | 有 domain：`line:<line_id>@domain:<domain_id>`；无 domain：`line:<line_id>` |

训练时 source 若带 domain，知识点必须已是该 domain 的成员，否则 `bad_request`。
同一知识点可以同时属于多个领域；每条 `(concept, scope)` 的进度互相独立，不会因为“同名”
或“同一条学习线”而串号。

## 5. 关系与同步策略

### 5.1 关系语义

- `part_of`：纯层级/结构关系，**不传播训练**，只用于图谱与领域汇总。
- `related`：纯回顾/联想关系，**不传播训练**。
- `prerequisite` / `instantiates` / `assesses` / `trains_with`：可被显式策略用作同步关系。

`create_sync_policy` 对 `related` / `part_of` 直接 `bad_request`；`link_concepts` 额外拒绝自环，
并对 `part_of` / `prerequisite` 做环检测（`related` 不参与环检测）。

### 5.2 同步必须显式

训练请求默认只写 source 的 `direct` 证据，**不会**沿任何边自动传播。只有请求里 `policy_ids`
明确列出的策略才会产生 `transfer`。策略字段：

| 字段 | 语义 |
| --- | --- |
| `relation` | 沿哪种边找目标；`None` 表示目标就是 source 自身，用于把共享训练定向写入某个 domain/line 作用域 |
| `source_domain_id` | 可选；限定来源领域（`None` 表示任意）；来源作用域无 domain 时会与设置了该字段的策略不匹配而报错 |
| `target_scope_type` | `shared` / `domain` / `line`，被同步到的目标作用域 |
| `target_domain_id` | 可选；目标必须属于该领域（非成员边目标跳过） |
| `target_line_id` | 可选；目标作用域绑定到某条学习线 |
| `weight` | `(0, 4]`，实际增量 = `source_delta × weight`，并截断到 `[-1, 1]` |
| `enabled` | 停用策略被引用时 `conflict`，整个事件不落库 |

共享 pattern 同属三域、分别 `trains_with` 三个具体知识点时，可以建三条 target-domain 策略；
每条策略只跟随**属于自己目标域**的边目标，兄弟域目标跳过。若某策略一个目标都没匹配上，
事件仍成功，但 `warnings` 会记录“没有匹配成员（跳过 N 个边目标）”，便于发现配置错误。
同一事件里落到同一 `(concept, scope, value_kind)` 的多个目标会先合并（增量相加、
`policy_ids` 并集），保证一次事件只记一次计数。

## 6. 进度语义

- `direct_score`：本作用域直接训练累积；`transfer_score`：由策略同步而来的累积。
- `effective_score = max(direct, transfer)`：已有直接证据时不被迁移分淹没，也避免重复相加。
- `level`：`unassessed` / `<0.25 introduced` / `<0.5 developing` / `<0.75 practicing` /
  `<0.95 secure` / 其余 `mastered`。
- `direct_events` / `transfer_events` 只统计正向训练次数；撤销用负增量回退数值与计数。
- 查询不存在的进度不建行：返回 `direct_score=None`、`level="unassessed"`、`rev=0`。

### 领域派生进度（大领域）

`DomainProgress.derived_score` 是由成员进度算出的**只读派生值**，写训练事件时在**同一事务**内重算：

1. 取该领域整棵子树（含所有后代领域）的全部 `concept_domain` 成员关系；
2. 每个成员优先读 `domain:<该成员所属领域>` 的进度；没有该行时回退到 `shared` 行；
3. 对每个有分数的成员取 `effective_score`，求算术平均；`sample_count` 为参与平均的成员关系数
   （同一概念属于父子两个领域时会各计一次，父领域样本数因此更大）；
4. 公式版本固定为 `domain-mean-effective-v1`，DTO 携带 `is_derived=true` 与 `formula_version`；
5. 领域自己的定义与成员关系不产生“直接分”，派生值不可手工写入。

训练落在共享作用域时，会通过 `_domains_for_concepts` 找出该知识点所属的全部领域并重算，
因此“共享 pattern 一条训练 → 三域 + 父域派生值同时更新”是默认行为；`related` 边不会把
分数带到其它知识点。

## 7. 训练事件：原子、幂等、可审计

`record_training(event_id, concept_id, delta, scope_type=..., ..., policy_ids=[...])`：

1. **幂等检查**：同 `event_id` 且请求哈希一致 → 直接返回原事件（`idempotent=true`），不重复写进度；
   哈希不同 → `conflict`。请求哈希覆盖 concept/delta/scope/kind/session/workspace/evidence/
   metadata/policy_ids/occurred_at，策略 ID 排序后参与哈希。
2. **先校验后写**：知识点/领域存在性、source 成员资格、策略存在且启用、target 成员资格等
   全部在写事件前完成；校验失败不会留下半条事件。
3. **一个事务写完整条链**：`learning_event` → 逐条 `learning_effect`（direct / transfer）→
   重算受影响领域及祖先的 `domain_progress` 与 `derived` 效果。任何一步抛异常，整个
   `BEGIN IMMEDIATE` 回滚：事件、效果、进度、领域派生值都不留痕。
4. **可审计**：每条 effect 记录 `before_score` / `after_score` / 实际 `delta` / `policy_ids` /
   `value_kind` / `metadata`；`get_event`、`list_events(line_id=..., concept_id=..., limit 1..100)` 可按线/来源知识点过滤，
按 `occurred_at` 倒序、同时间按 `event_id` 倒序稳定排序。
5. `warnings` 记录策略跳过、无匹配目标等非致命情况；事件本身仍成功。

## 8. 撤销（追加补偿，不改历史）

`revert_training(event_id, revert_event_id, reason="")`：

- 不删除、不修改原事件，而是追加一个 `kind="revert"` 的补偿事件，逐条反转原事件**实际发生**
  的 direct/transfer 增量，并重新计算领域派生值；
- 原事件写 `reversed_by=<revert_event_id>`，补偿事件写 `reverses_event_id=<原事件>`，
  每条补偿 effect 写 `reverses_effect_id`，可逐条追溯；
- 同一 `(event_id, revert_event_id)` 重复调用返回 `idempotent=true`；原事件已撤销但换一个
  revert ID 则 `conflict`；
- 不支持撤销一个撤销事件（`bad_request`）；目标事件不存在 `not_found`；
- 数值回到 0 后保留 `progress` 行（`direct_score=0.0`、`direct_events=0`），历史仍可查询。

## 9. Graph DTO

`graph(root_concept_id=None, domain_id=None, depth=0..8, relation_types=None,
direction="out|in|both", max_nodes=1..1000)` 返回：

```json
{
  "root_concept_id": "...", "domain_id": null, "depth": 1, "direction": "both",
  "nodes": [{"id": "con_x", "concept_id": "con_x", "slug": "...", "title": "...",
             "kind": "pattern", "domains": [...], "progress": [...], "metadata": {}}],
  "edges": [{"id": "edge_x", "source": "con_x", "target": "con_y", "type": "trains_with"}],
  "domain_progress": [{"domain_id": "...", "derived_score": 0.45, "is_derived": true}],
  "truncated": false
}
```

- 根可以是单个 concept，也可以是某领域全部成员（成员数超过 `max_nodes` 时先截断根并置
  `truncated=true`）；两者都不给时返回前 `max_nodes` 个知识点且 `depth` 强制为 0。
- BFS 按 `direction` 扩展，`depth` 有界；节点数达到 `max_nodes` 立即停止并置
  `truncated=true`，不返回无界图。
- `edges` 是可见节点集合的**导出边**，按 `relation_types` 过滤，因此可能包含与遍历方向相反的
  边（例如从 pattern 向外看时仍显示成员指向 pattern 的 `part_of`）；渲染端可按需再筛。
- `domain_progress` 覆盖查询领域（若有）以及节点直接所属的全部领域；父领域汇总值用
  `get_domain_progress` 单独查。

## 10. Resume DTO

`resume_summary(line_id=None, session_id=None, workspace_id=None)`：

- 显式 `line_id` 不存在 → `not_found`；`session_id` 无绑定 / `workspace_id` 无记录 → `status="empty"`；
- 未指定任何参数且有多条 `active` 学习线 → `status="ambiguous"` + `candidates`，让调用方选择，
  **不会**默默取第一条；
- 命中时返回 `status="ok"`，含 `line`（含 `rev`）、`current_concept`、`current_domain`、
  `progress`（该知识点全部作用域）、`recent_events`（该线最近 5 条）、`graph`（当前知识点
  depth=1 邻域）与 `candidates=[]`。

`upsert_line_state(..., expected_rev=N)` 使用版本 CAS：创建 `rev=1`；传入过期 `rev` → `conflict`；
`status` 只允许 `active` / `paused` / `done`；`current_concept` 与 `current_domain` 同时给出时
必须是成员关系，否则 `bad_request`。`bind_session` 把会话/工作区指向学习线，供续学回退。

## 11. 旧学习线文本迁移

`migrate_legacy_line(line, domain_id)` 处理 `mastered` / `review_queue` / `open_questions` /
`next_actions` 四类旧文本项：

- 只新增 `learning_legacy_concept_map` / `learning_legacy_item_map` 映射与新概念，**不修改**
  旧 JSON（测试会断言调用方对象原样不变）；
- 身份规范化见 §3，同一 `mastered` 下 `"Cadence"` 与 `"  cadence  "` 合并为一个概念；
  `note_id` 优先于文本，`note_id` 相同则视为同一条；
- 首次迁移 `created=true`；重复迁移 `created=false`，概念 ID 与迁移事件 ID 不变；
- `mastered` 项额外产生一个 `kind="legacy_mastered"`、`delta=+1.0` 的 domain 作用域训练事件，
  使该知识点直接达到 `mastered`；重复迁移靠 `event_id` 幂等，不会叠加分数；
- 迁移可以按 `mastered` / `review_queue` / `open_questions` / `next_actions` 分次调用
  `migrate_legacy_items(items, domain_id, field=...)`，分次调用与整线迁移共用同一身份表，
  不会重复建概念；
- 旧项没有真实训练时间，事件时间取迁移时刻，但 `metadata` 保留 `migration="legacy-line-v1"`、
  原 line/collection/identity，可追溯来源。

## 12. 错误码

沿用 `server/kb/errors.py` 契约集合，不新增：

| 场景 | code |
| --- | --- |
| 参数缺失/非法、自环、环、非法同步关系、撤销撤销 | `bad_request` |
| 知识点/领域/策略/事件/学习线不存在 | `not_found` |
| `event_id` 复用但请求不同、策略停用、已撤销再撤、`expected_rev` 过期 | `conflict` |
| 数据库忙/中断 | `db_busy` / `interrupted` |

## 13. 测试

```bash
python3 tests/test_learning.py        # 领域模型：多域成员、显式策略、related/part_of 不传播、
                                      # 派生进度、图谱 DTO/截断、LineState CAS 与续学歧义
python3 tests/test_learning_model.py  # 事件原子性：幂等/冲突/中途失败回滚、撤销审计与幂等、
                                      # 旧线迁移确定性/幂等/不改旧数据
```

模型/存储两组共 26 个用例；接口层另有 9 个用例（`tests/test_learning_api.py`），
覆盖真实 Service/HTTP/MCP 桥。全部使用临时目录，可重复执行、互不污染。

## 14. REST 路径（已接入 daemon）

以下路径沿用 daemon 现有风格（daemon 无前缀，Host 代理前缀 `/api/knowledge-butler`），
响应统一 `{ok:true,data:...}`，错误用 `{ok:false,error:{code,message,detail}}`。
实现位于 `server/kb/httpd.py` 的 `_learning_route`，路由前缀为 `/learning`。

| 方法 | 路径 | 入参 | 返回 `data` |
| --- | --- | --- | --- |
| GET | `/learning/domains` | — | `{domains:[Domain DTO]}` |
| GET | `/learning/domains/{id}` | — | Domain DTO |
| POST | `/learning/domains` | `{title, domain_id?, parent_id?, slug?, metadata?}` | Domain DTO（含 `idempotent`） |
| GET | `/learning/concepts` | `?domain_id=` | `{concepts:[Concept DTO]}` |
| POST | `/learning/concepts` | `{title, kind?, domain_ids?, slug?, metadata?}` | Concept DTO |
| GET | `/learning/concepts/{id}` | — | Concept DTO |
| POST | `/learning/concepts/{id}/domains` | `{domain_id, role?}` | `{concept_id,domain_id,role,created}` |
| POST | `/learning/edges` | `{source_concept_id,target_concept_id,relation,metadata?}`（也接受 `src`/`dst` 别名） | ConceptEdge DTO（含 `idempotent`） |
| POST | `/learning/policies` | `{name,target_scope_type,relation?,source_domain_id?,target_domain_id?,target_line_id?,weight?,enabled?}` | SyncPolicy DTO |
| GET | `/learning/policies/{id}` | — | SyncPolicy DTO |
| POST | `/learning/trainings` | 见下方示例 | TrainingEvent DTO（含 effects/warnings） |
| POST | `/learning/trainings/{event_id}/revert` | `{revert_event_id, reason?}` | 补偿 TrainingEvent DTO |
| GET | `/learning/progress` | `?concept_id=&scope_type=&domain_id=&line_id=` | 带 `concept_id` 时为 ConceptProgress DTO；省略时为 `{progress:[...]}` |
| GET | `/learning/domains/{id}/progress` | — | DomainProgress DTO（`is_derived=true`） |
| GET | `/learning/graph` | `?root_concept_id=|domain_id=&depth=&relation_types=&direction=&max_nodes=` | Graph DTO |
| GET | `/learning/resume` | `?line_id=|session_id=|workspace_id=` | Resume DTO |
| GET | `/learning/events` | `?line_id=&concept_id=&limit=` | `{events:[TrainingEvent DTO]}` |
| GET | `/learning/events/{id}` | — | TrainingEvent DTO |
| GET | `/learning/lines/{id}` | — | LineState DTO |
| PUT | `/learning/lines/{id}` | `{expected_rev?, status?, current_concept_id?, current_domain_id?, current_position?}` | LineState DTO |
| POST | `/learning/lines/{id}/bind` | `{session_id, workspace_id?}` | LineState DTO |
| POST | `/learning/legacy/import` | `{domain_id, line?}` 或 `{domain_id, field, items, line_id?, collection?}` | `[迁移项]` |

训练请求示例（共享 pattern + 两个显式策略）：

```json
{
  "event_id": "evt_20261201_0001",
  "concept_id": "con_pattern",
  "delta": 0.5,
  "scope_type": "shared",
  "kind": "practice",
  "session_id": "sess_123",
  "workspace_id": "ws_abc",
  "evidence": {"drill": "cadence realization"},
  "policy_ids": ["pol_partimento", "pol_counterpoint"]
}
```

响应 `data`（节选；`effects` 同时含 direct / transfer / derived）：

```json
{
  "event_id": "evt_20261201_0001",
  "kind": "practice",
  "source_concept_id": "con_pattern",
  "source": {"scope_type": "shared", "scope_key": "shared", "domain_id": null, "line_id": null},
  "warnings": [],
  "reverses_event_id": null,
  "reversed_by": null,
  "effects": [
    {"value_kind": "direct", "target_concept_id": "con_pattern",
     "scope_key": "shared", "before_score": null, "after_score": 0.5, "delta": 0.5},
    {"value_kind": "transfer", "target_concept_id": "con_partimento",
     "scope_key": "domain:dom_partimento", "before_score": null, "after_score": 0.4, "delta": 0.4,
     "policy_ids": ["pol_partimento"]},
    {"value_kind": "derived", "target_concept_id": null,
     "scope_key": "domain:dom_baroque", "after_score": 0.45,
     "metadata": {"formula_version": "domain-mean-effective-v1",
                  "before_sample_count": 0, "after_sample_count": 6}}
  ],
  "idempotent": false
}
```

图谱请求 `GET /learning/graph?root_concept_id=con_pattern&depth=1&direction=both&max_nodes=200`
返回 §9 的 Graph DTO；续学请求 `GET /learning/resume?session_id=sess_123` 返回 §10 的
Resume DTO，多活跃线时是 `{status:"ambiguous",candidates:[...]}`，HTTP 仍为 200，由前端选择。

错误映射沿用现有状态码：`bad_request` 400、`not_found` 404、`conflict` 409、
`db_busy` 503；`event_id` 幂等成功仍返回 200，`idempotent=true`。

## 15. 当前边界

- `service/`、`httpd.py` 与 MCP 桥已接入这些 API（MCP 另见 §16）；Host 代理、`index.js`、
  `client/` 与旧学习线 JSON 仍按本阶段约束不改动。
- 领域派生是写入时重算，领域下成员很多时单次训练会重算整棵子树的成员分数；已限制在图谱
  `max_nodes` 与受控领域规模内，后续如需可加缓存/脏标记。
- 撤销只支持一层（撤销事件本身不可再撤销）；如需链式审计需另行设计。

## 16. MCP 工具

`server/mcp_server.py` 已注册 18 个 `kb_learning_*` 工具；它们只经 daemon HTTP
读写学习库，不创建正式笔记。训练工具与 `kb_session_log` 的草稿语义互不影响。

| 分组 | 工具 |
| --- | --- |
| 领域 / 知识点 / 关系 | `kb_learning_domains`、`kb_learning_upsert_domain`、`kb_learning_concepts`、`kb_learning_upsert_concept`、`kb_learning_concept_domain`、`kb_learning_link` |
| 策略 / 进度 / 图谱 / 续学 | `kb_learning_policy_create`、`kb_learning_progress`、`kb_learning_domain_progress`、`kb_learning_graph`、`kb_learning_resume` |
| 训练 / 撤销 / 事件 / 学习线 | `kb_learning_record`、`kb_learning_revert`、`kb_learning_events`、`kb_learning_line_state`、`kb_learning_update_line_state`、`kb_learning_bind_session`、`kb_learning_import_legacy` |

验收：`python tests/test_learning_api.py` 会通过真实 `KBServer` 调用 MCP 桥，
断言 `tools/list` 共 54 个工具、18 个学习工具全部可见，并实际执行
domain upsert / concept upsert / record / progress / graph / line state / resume。
