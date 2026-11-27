# OCR baseline 资产（只读参考，不参与运行时逻辑分支）

本目录的文件复制自
`/Users/yuxuan/Documents/Books/partimento_kb/tools/`，用于离线参考与
Vision CLI；原件不做任何修改。

| 文件 | 来源 | 用途 |
|---|---|---|
| `vision_ocr` | partimento_kb/tools/vision_ocr | macOS Vision CLI（`x,y,w,h<TAB>conf<TAB>text`，坐标为归一化 [0,1]） |
| `vision_ocr.swift` | 同上 | Vision CLI 源码，供审计/重编译 |
| `kbgen.py` | 同上 | 页码映射、组稿、QA 的参考实现 |
| `deep_ocr.py` | 同上 | 老体/低质量扫描的深度 OCR 参考流程 |
| `frbc.py` | 同上 | 页码/版面启发式的另一份实现 |
| `compendium.py` | 同上 | 汇编类书籍的组稿参考 |
| `probe_page_nums.py` | 同上 | 页码候选探测参考 |

说明：

- `tools/mc/`（Swift 构建缓存，约 91MB）**未复制**。
- 运行时只调用 `vision_ocr` 可执行文件；其余 `.py` 仅作实现参考，不被
  `server.ocr` import，避免把旧项目的依赖带进来。
- 如 `vision_ocr` 丢失，可设置环境变量 `DSH_VISION_OCR_BIN` 指向替代实现，
  或用 `swiftc vision_ocr.swift -o vision_ocr` 重建。
