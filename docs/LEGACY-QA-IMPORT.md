# 旧 partimento_kb 质检记录回填

把旧库 `partimento_kb/kb/qa/*.report.md` 的六节质检结果，转成当前插件的
`meta.ocr`，让资料列表重新显示「质检 X/6」与「引用 Y%」。

## 适用范围

- 旧正文 `partimento_kb/kb/books/<slug>.md` 与当前库
  `~/KnowledgeButler/baroque/sources/<slug>.md` 必须逐字节一致（脚本按
  sha256 校验）。
- 只写 `index.sqlite` 的 `meta_json.ocr`，不改正文、不改索引、不改其他
  meta；已有本站 OCR 记录（`meta.ocr.run_dir` 非空）的书默认跳过。

## 字段映射

| 旧报告 | 当前 `meta.ocr.qa.checks` |
| --- | --- |
| 1. 页数守恒（页标、未知页、逻辑页） | `page_conservation` |
| 2. 页码单调（跳变/缺口） | `page_monotonic` |
| 3. 引用解析率（≥95%，`不适用` 视为通过） | `reference_resolution` |
| 4. 锚点密度（偏差 ≤30%） | `anchor_density` |
| 5. 噪声残留（≤9 行） | `noise_residue` |
| 6. 字符异常率（<0.5%） | `abnormal_chars` |

同时写 `qa.stats`（PDF 页、页标、未知页、锚点、引用/解析数、跳变、噪声、
异常字符、正文长度、旧引用率）和 `legacy{source,report,book}`。
`reviewed=false`、`quality="partimento_kb-legacy"`，表示这是历史回填，
不是本站重新 OCR 的复核结果。

## 试运行

```bash
server/.venv/bin/python -m server.kb.legacy_qa \
  --store ~/KnowledgeButler \
  --collection baroque \
  --legacy partimento_kb/kb \
  --dry-run
```

`would-write=41 skipped=0` 说明 41 本都能对上。正式写入去掉 `--dry-run`；
已有本站 OCR 记录要覆盖时再加 `--force`。

写库需要访问工作区外的 `~/KnowledgeButler`，在受沙箱限制的会话里要用
`danger-full-access` 或由 daemon 代跑。

## 预期分布

当前 41 本旧书的 dry-run 结果：18 本 6/6、11 本 5/6、10 本 4/6、2 本
3/6。分数低是旧报告本身的指标，不是回填失败；例如
`bach_precepts_1994` 4/6（引用 64.8%）、`frbc200_v6` 4/6
（引用 45.5%）。没有编号谱例的书，引用项按 `不适用` 通过，不显示百分比。
