# P2 独立任务：OCR 非破坏性辅助层（无中间产物）

> 状态：已实现（2026-11-30）。  
> 取代：旧 P2「原 PDF 优化（压缩/线性化/ocrmypdf）」的想法。  
> 关联：P0-1 合成页号已实现；P1 的 page_map/重复页决策仍按原计划推进。

## 0. 实现摘要

- P2-1 页面身份：沿用 P0-1 的 `numbering=auto|folio|synthetic`；`page_map`/`book_to_pdf`/`anchors` 仍写 MD 与资料 meta，不写 PDF。
- P2-2 页级/区域标注：自动标页眉/页脚/题注/谱例（`annotations.json`）；阶段 2 可用 `kb_ocr_annotate` 补图题/表题/手写/谱例区域（`annotations.manual.json`）；归档时合并进 `meta.ocr.page_annotations`。
- P2-3 跳转高亮：阅读器逐页模式读 `GET /docs/{id}/annotations?pdf_page=`，按归一化 `bbox` 叠加半透明框；`kb_jump` 对合成页号给出「不是印刷页码」提示。
- P2-4 清理审计：`GET /ocr/aux-audit` 报告 `originals/` 以外的 PDF、sidecar、运行目录临时 PDF；`POST /ocr/aux-cleanup` 只删运行目录临时 PDF。
- P2-5 不变量测试：`tests/ocr_batches.py` 断言归档前后原 PDF sha256 不变、审计干净、临时 PDF 可清理。
- 未做：PDF 注释对象、PDF 文本层写回、第二份 PDF。

## 1. 背景与纠正

旧设想是生成一份更适合 OCR 的 optimized PDF。这个方向被否决，因为它会：

- 改变原件的字节、图像、页面尺寸或文本层；
- 让 `sha256`、页缓存、`book_to_pdf`、`kb_jump` 失去稳定基准；
- 在库里留下第二份 PDF，违背「入库后只有 MD + 原 PDF」的约定。

本任务的目标不是「改 PDF」，而是**在原 PDF 之外维护一层可丢弃、可重建的辅助信息**，帮助 OCR 入库、页映射、阅读跳转和人工复核。原 PDF 始终只读。

## 2. 硬约束（不可协商）

1. **原 PDF 字节不变**：不压缩、不线性化、不重写、不替换、不删页、不改图像、不加持久注释层；归档前后 `sha256` 必须一致。
2. **库内只留 MD + 原 PDF**：`sources/`、`extracted/`、`originals/` 中不得出现 `optimized.pdf`、`annotated.pdf`、sidecar PDF、优化副本或临时 PDF。
3. **中间产物不得持久化**：OCR 运行期可以生成页图、页缓存、临时叠加层，但它们位于 `.kb-butler/ocr/runs/` 等运行目录，归档后不进入资料正文，且必须可被清理；不得把辅助 PDF 当作资料或附件。
4. **辅助信息必须可重建**：页映射、合成页号、锚点、标注都从原 PDF + 页缓存 + MD 重建；删除运行目录不损坏已归档的 MD。
5. **不冒充印刷页码**：无印刷页码时用合成页号，并在 frontmatter/正文明确标注；有 folio 时仍以 folio 为引用语义。

## 3. 允许的辅助信息

这些信息可以写入 MD frontmatter、正文约定、`meta.ocr`、`meta.pdf`、`page_map.csv`、`anchors.json` 或运行期内存，但**不写入 PDF 文件**：

- `numbering`：`folio` / `synthetic` / `hybrid`，以及每页 `page_source`。
- `page_map`：`pdf_page ↔ book_page`、`book_to_pdf`、分段 offset。
- `anchors`：谱例/图/表的书页、PDF 页、区域（用于阅读器高亮）。
- `page_annotations`：页级/区域级标签，如 `header`、`footer`、`figure`、`table`、`score`、`caption`、`handwriting`；供 OCR 规则与人工复核使用。
- `qa` / `verify`：检查结果、finding id、release/review 记录。

区域坐标用 PDF 页面坐标系（0–1 或 PDF point，需在 schema 里固定），不修改 PDF 内容。

## 4. 功能需求

### P2-1 页面身份辅助（P0-1 的延伸）

- 批次可声明 `numbering=auto|folio|synthetic`；`auto` 无可靠 folio 时退配合成页号。
- 每页记录 `page_source`（`folio|model|synthetic|unknown`）。
- `verify` 认可合成页标，不再把「本书没有印刷页码」判成 `markers:missing`。
- 引用/UI 明确显示「p.N（合成页号）」，并提供 `pdf_page`。

### P2-2 页级/区域级标注

- 存储：`page_annotations: [{pdf_page, kind, bbox?, text?, source, confidence}]`。
- 用途：阶段 1 抽页侦察、阶段 2 复核、OCR 版面规则、阅读器高亮。
- 不把标注烧进 PDF；阅读器按坐标叠加显示。
- 标注可被 `fix/reassemble` 后重算，不能成为唯一真源。

### P2-3 跳转与高亮

- `kb_jump` / 阅读器使用 `book_to_pdf` + `anchors` + `page_annotations`。
- 原 PDF 仍是打开目标；高亮由客户端叠加，不生成新 PDF。
- 合成页号时必须同时显示 `p.N` 与 `PDF n`，避免误引。

### P2-4 清理与审计

- 归档后检查：`originals/` 只有原 PDF；无 `*.optimized.pdf`、无标注副本、无临时 sidecar。
- 运行目录清理：页图/临时叠加层可由 `storage/prune` 清理；归档流程结束应主动删临时 PDF/叠加层。
- 提供只读审计：列出「疑似辅助 PDF/副本/未清理临时文件」，不自动删用户原件。

### P2-5 不变量测试

- 原 PDF `sha256` 前后一致；
- 页数、页面尺寸不变；
- `kb_jump(page)` 与 `book_to_pdf` 仍能定位；
- 删除 `.kb-butler/ocr/runs` 后，已归档 MD 的页标/锚点仍可读；
- `find` 库内无 `optimized/annotated` PDF。

## 5. 明确不做

- 不做 PDF 压缩、线性化、图像重采样、OCR 文本层写回。
- 不生成第二份 PDF 作为「优化版」。
- 不把辅助标注写进原 PDF 的注释对象。
- 不把 P2 的辅助层作为归档前置条件；阶段 2 仍以 MD + 原 PDF 为交付物。

## 6. 验收

1. 一份无印刷页码的 PDF 走 `synthetic`：页标完整、`kb_jump` 可到 PDF 页、MD 明确标注合成页号。
2. 一份有 folio 的 PDF 不被合成页号覆盖（除显式 `synthetic`）。
3. 归档后库内只有 `sources/*.md` + `originals/*.pdf`；无辅助 PDF；原 PDF sha 不变。
4. 删除运行目录后，已归档 MD 仍可读，页标/锚点不依赖运行期文件。
5. 审计命令能报告残留临时文件，但不会误删原 PDF。

## 7. 与 P0/P1 的边界

- P0-1：合成页号（已实现）——解决 `markers:missing` 与无 folio 引用。
- P1：page_map 编辑、重复页决策、从页缓存重组——修结构问题。
- P2：辅助标注/跳转/清理/审计——只读原 PDF，不产生持久中间件。
