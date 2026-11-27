# 检索评测（golden set v1）

一个可重复的检索回归评测：启动临时 runtime、建临时 store、上传固定语料、
跑固定查询集，输出 recall@8 / MRR@8 / p50 / p95 与 PASS/FAIL 判定。
入口只有一条命令：

```bash
server/.venv/bin/python tests/eval_search.py
```

> **语料是自造示例数据。** `tests/golden/corpus/` 下 6 篇 md 全部为评测自造，
> 不是真实出版物或真实书页；每个文件开头都有「示例数据」标注。
> 测得的是检索链路的行为，不代表任何真实资料的检索质量。

## 快速开始

```bash
# 默认：继承当前环境（有 SILICONFLOW_API_KEY 时会走真实 embedding/rerank）
server/.venv/bin/python tests/eval_search.py

# 系统 python3 也可以（daemon 用同一个解释器启动，server 只依赖标准库）
python3 tests/eval_search.py

# 强制关键词降级路径（不把 key 传给 daemon，便于离线复现基线）
server/.venv/bin/python tests/eval_search.py --no-key

# 保留临时 runtime/store，便于排查
server/.venv/bin/python tests/eval_search.py --keep

# 把 JSON 摘要另存（stdout 仍会打印）
server/.venv/bin/python tests/eval_search.py --json-out /tmp/eval.json
```

退出码：

| 退出码 | 含义 |
|---|---|
| 0 | 全部判定 PASS |
| 1 | 有 FAIL（指标或 no-match 不达标） |
| 2 | 环境/契约问题（daemon 起不来、上传失败、语料/查询集缺失等） |

脚本只依赖 Python 标准库（urllib + stdlib），不写真实仓库；临时 store 在
`/tmp/kb-eval-*/`（macOS 为 `$TMPDIR/kb-eval-*/`），正常结束自动删除。

## 语料

`tests/golden/corpus/`：6 篇 md，每篇 3 页，共 18 页（18 chunks）。
页边界用 `〔p.N〕` 标注（也接受 `[p.N]`），与真实书页标记的解析规则一致。

| slug | 主题 | 页数 | 说明 |
|---|---|---:|---|
| `en_rule_of_the_octave` | 八度规则 / partimento / solfeggio | 3 | 英文书稿体 |
| `en_species_counterpoint` | 分类对位 / 不协和音 / 卡农 | 3 | 英文书稿体 |
| `en_figured_bass` | 数字低音 / 变化音 / 宣叙调 | 3 | 英文书稿体 |
| `zh_digital_bass` | 数字低音、终止式、转位 | 3 | 中文笔记体 |
| `zh_ornament` | 颤音、倚音、法国序曲 | 3 | 中文笔记体 |
| `mixed_naples` | partimento / hexachord / clausula | 3 | 中英混排 |

文件名（去扩展名）就是文档 slug；每篇正文都含「示例数据」字样，避免被误当成
真实引文。语料刻意在若干页之间复用术语（如 `partimento`、`solfeggio`），
用来测试多目标命中与排序。

## 查询集

`tests/golden/queries.jsonl`，每行一个 JSON：

```json
{"query":"unfigured bass realization keyboard","target":[{"slug":"en_rule_of_the_octave","page":2}],"mode":"keyword","note":"partimento 段落的 unfigured bass"}
```

- `target`：期望命中的 `slug`（可带 `page`）。`page` 省略时只要求命中该文档的任意页；
  一条查询可以有多个 target，全中才算 recall=1。
- `mode`：该查询的主模式（`keyword` 或 `hybrid`），仅用于标注和 no-match 选择；
  **40 条有靶查询在评测中都会跑 keyword 与 hybrid 两种模式**，这样两种模式各有 40 个样本。
- 共 45 条：24 条英文、8 条中文、8 条单术语/人名、5 条 no-match。

### no-match 语义

5 条 no-match 查询（物理、生物、电子音乐、中文物理、中文流行音乐）要求：
`results` 为空且 `degraded` 含 `no_match`。

评测只在 **keyword 模式** 断言 no-match。原因：hybrid 模式在配置了 embedding 时，
向量近邻总会返回 k 条结果，当前检索没有相似度阈值，因此没有「空结果」语义；
无 key 时 hybrid 会降级为关键词路径。本机基线没有 `SILICONFLOW_API_KEY`，
所以两种模式实际走同一套关键词召回，hybrid 的 `degraded` 会带 `no-embedding`。

新增 no-match 查询时注意：中文查询会被切成 2–4 字片段做 trigram/LIKE 召回，
只要某个 2 字片段在语料里出现，就可能被误召回（例如「音乐」会命中
`mixed_naples` 标题里的「音乐院」）。所以 no-match 词要避开语料中的任何 2 字子串。

## 指标定义

- **recall@8**：对每条查询，命中的 target 数 / 该查询 target 总数；再对所有查询取平均。
  多 target 查询部分命中会得到 0 到 1 之间的分数。
- **MRR@8**：首个命中结果的排名倒数（第 1 名记 1.0，第 2 名 0.5……），未命中记 0；
  再对所有查询取平均。
- **p50 / p95**：延迟分位数，使用 nearest-rank：排序后取
  `ceil(p/100 × n) - 1` 位置。同时记录两种口径：
  - `wall_ms`：脚本侧从发请求到收完响应的耗时（含 HTTP 与调度开销）；
  - `daemon_ms`：daemon 返回的 `elapsed_ms`（服务端检索自身耗时）。
  `elapsed_ms` 是整数毫秒，表中 `0.0` 表示服务端耗时小于 1 ms。
  延迟只统计成功的请求；有靶查询的延迟与 no-match 查询分开统计。

## 判定与当前基线

固定阈值：

| 判定 | 阈值 |
|---|---|
| recall@8（keyword） | ≥ 0.85 |
| no-match | 5/5 条结果为空且含 `no_match` |
| p95（keyword，wall） | ≤ 300 ms |
| 语料完整性（辅助检查） | 6 篇 × 3 页 |

本机基线（2026-11-27，`--no-key`，Python 3.11.4，daemon 0.1.0，
`has_key=false`，`index_status=ok`，`vectors=empty`）：

| 模式 | 查询数 | recall@8 | MRR@8 | p50 wall | p95 wall |
|---|---:|---:|---:|---:|---:|
| keyword | 40 | 1.000 | 0.892 | 1.7 ms | 2.2 ms |
| hybrid（降级为关键词） | 40 | 1.000 | 0.892 | 1.7 ms | 2.0 ms |

判定结果：PASS（4/4）。40 条有靶查询在两种模式下都命中了全部 target，因此
没有「压不中」的查询。MRR 小于 1 是因为部分查询的首个命中排在第 2–3 名，
例如 `unfigured bass realization keyboard` 首中第 3 名、`solfeggio solfa syllables`
首中第 2 名；这些仍在 @8 内，所以 recall 满分。

延迟数字来自本机一次性测量，会随机器负载波动；阈值 300 ms 是回归护栏，
不是性能目标。语料只有 18 页，关键词检索在毫秒级，因此这个阈值很宽松。

## 结果输出

stdout 依次为：

1. daemon/key/索引状态与语料表；
2. 两种模式的 recall/MRR/p50/p95 表；
3. 未满分查询表（本次为空）；
4. no-match 表；
5. `PASS` / `FAIL` 判定行；
6. 完整 JSON 摘要（含每条查询的 target、命中名次、top-8 结果、降级标记与耗时）。

JSON 顶层字段：`daemon_version`、`python`、`config`、`index`、`docs`、`metrics`、
`no_match`、`checks`、`misses`、`runs`。需要追踪回归时保存这份 JSON，
对比 `metrics` 与 `misses` 即可。

## 设计约束

- **不动 `server/`**：评测通过 HTTP 调用真实的 daemon，不 import 服务端模块，
  也不改搜索实现；搜索算法变化时重跑即可看到差异。
- **不碰真实仓库**：临时 runtime + 临时 store，结束时删除；`--keep` 仅用于排查。
- **零第三方依赖**：urllib + stdlib，venv 里没有装 requests 也能跑。
- **固定输入**：语料和查询集都在 `tests/golden/` 下，改查询集就会改变基线，
  所以改动应和 EVAL.md 的基线数字一起提交。

## 如何扩展 golden 集

1. 加语料：把新的 `.md` 放进 `tests/golden/corpus/`。文件名（去扩展名）就是 slug；
   用 `〔p.N〕` 标页，页标记前不要放正文（否则会多出一个 `page=None` 的 chunk）。
   每篇正文请保留「示例数据」标注。
2. 加查询：在 `tests/golden/queries.jsonl` 追加一行，`target` 指向新 slug/page；
   有靶查询会被自动跑 keyword + hybrid 两种模式，不需要另写配置。
3. 加 no-match：`target: []`，并确认查询词不与语料共享任何 2 字中文子串
   （见上文 no-match 说明）。
4. 重跑 `server/.venv/bin/python tests/eval_search.py`，确认仍 PASS；
   如果指标或语料页数变了，把新的基线数字更新到本文档。

## 已知限制

- 语料是 6 篇自造节选，规模小、查询与原文词汇重叠高；recall@8 满分是这套
  小语料的正常结果，不能外推为真实书库的检索质量。
- 没有真实 key 时 hybrid 只是 keyword 的降级路径，embedding 与 rerank 的效果
  未被这套基线覆盖；配置 key 后应重跑并记录新的 hybrid 数字（keyword 阈值仍是主护栏）。
- 评测不检查 `citation` 文本是否与页面内容逐字一致，只检查 `slug`/`page` 命中；
  引用准确性由 `tests/e2e.py` 与人工抽查覆盖。
- no-match 只在 keyword 模式成立（见上）。
