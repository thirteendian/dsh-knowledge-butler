# 知识管家 · P12–P18 实施计划（内部）

> 本文件是实现期的任务板与接口契约。所有并行工作以这里的签名为准，改契约先改这里。

## 0. 现状（本次开工前的基线）

- 三层结构：Host 插件 `index.js`（路由 `/api/knowledge-butler/*` + daemon 监督）→ daemon `server/butlerd.py` + `server/kb/*.py` → 客户端 `client/src/*.js`（构建产物 `client/index.js`）。
- 已有能力：资料（上传/列表/删除）、笔记、学习线、检索（FTS + trigram + 向量 + RRF + rerank）、任务（内存态，`GET /jobs`）、密钥、模型选择、多仓库、多 collection（物理隔离）。
- 测试：`tests/e2e.py`（53）、`tests/host.mjs`（17）、`tests/client.mjs`（6）、`server/mcp_server.py --selftest`（5）。
- 预览台：`node scripts/dev/preview.mjs` → http://127.0.0.1:7788/（含 mock）。

## 1. 阶段与验收

| 阶段 | 内容 | 验收 |
|---|---|---|
| P12 | 内嵌阅读器：整本 PDF（iframe + `#page=N`）、兜底逐页出图、多标签、Skim 跳页 | 对话/面板点引用 → 整本打开并停在该页 |
| P13 | PDF 全量入库（42 本复制进 `originals/`）、doc 记 `pdf` 元信息、collection catalogue | store 里 42 本齐全；`catalogue/00_INDEX.md` 可读 |
| P14 | 任务落盘/续跑/中断、空间配额与 prune、向量 `(model,dim)` 指纹 | 杀 daemon 后任务显示「已中断·继续」；换模型状态 `model_mismatch` |
| P15 | OCR 流水线（分类 → 抽页 test → agent 改临时 pipeline → 批量 → 标红复核 → 组稿/QA/catalogue） | 一本新书端到端跑通；QA 六项过；kill 可续；单本 < 300MB |
| P16 | agent 集成：全局开关、系统提示、4 个宿主工具、笔记建议卡片、turn 尾按钮、笔记打标 | 新会话自动检索；关掉后工具与提示一起消失；两次存笔记不重复 |
| P17 | 老语料补关联（锚点表 + catalogue 明细），**等用户发话再做** | 随机引用落到正确 PDF 页 |
| P18 | 检索质量：golden set、numpy 向量化、k 截断修复、中文边界、small-to-big、跨库 RRF | recall@8 / MRR / p95 进 BUILDLOG |

本文件落地 P12–P16，P17/P18 留接口。

## 2. 目录与职责边界（并行时不越界）

```
index.js                     # 我（lead）：Host 全部接线
src/host/                    # 我：agent 层 / 工具 / 卡片（新增）
server/kb/httpd.py           # 我：路由表 + RawResponse（二进制响应）
server/kb/service.py         # 我：串联各模块
server/kb/pdflink.py         # A: PDF 入库 / 元信息 / 页映射
server/kb/catalogue.py       # A: catalogue 生成与读取
server/kb/jobs.py            # B: 落盘 / 续跑 / 中断
server/kb/quota.py           # B: 占用统计与 prune
server/kb/db.py              # B: vec 指纹（只加列 + 只改 vector_stats/vec 写入）
server/kb/store.py           # B: 仅 vector_summary；A/我 不动该函数
server/ocr/                  # C: OCR 核心（纯 Python，独立可测）
client/src/45-reader.js/.css # D: 阅读器组件（自包含）
client/src/46-agent.js       # 我：对话内卡片与按钮（后续）
tests/…                      # 各人给自己模块加用例；e2e 由我汇总
docs/API.md                  # 我：契约同步
scripts/dev/preview.mjs      # 我：mock 同步
```

**规则**：只改自己名下的文件；需要改别人的，先在本文件 §5 提「接口变更请求」并在任务里注明。
**禁止**：`git commit`；改 `~/Documents/**` 原件；改 `cordis.patch.yml` 的手写路径（用 `node scripts/sync-paths.mjs`）；在别人文件里做格式化重排。

## 3. 接口契约

### 3.1 daemon 路由（新增）

```
GET  /docs/{doc_id}/pdf?store=&collection=          # 200 application/pdf, 支持 Range(206), inline
GET  /docs/{doc_id}/page.png?n=13&dpi=150           # 200 image/png, 单页渲染（兜底）
GET  /docs/{doc_id}/pdfinfo                         # {rel_path,pages,spread,page_offset,book_pages,anchors}
POST /collections/{c}/catalogue/rebuild             # {store} → {index_md, sources, anchors, page_map}
GET  /collections/{c}/catalogue?file=00_INDEX.md    # text/markdown | text/csv | application/json
GET  /collections/{c}/anchors?doc_id=&q=            # {anchors:[{doc_id,slug,kind,label,book_page,pdf_page}]}
POST /open-external                                 # {doc_id, page, app:"skim"|"preview"} → {opened:true}
GET  /storage?store=                                # 占用明细 {originals,sources,notes,index,catalogue,ocr,trash,total}
POST /storage/prune                                 # {store, keep_ocr:false} → {freed_bytes}
POST /docs/{doc_id}/ocr                             # 起 OCR 任务 → {job_id}
GET  /jobs?state=running,queued&kind=reindex,ocr   # 已有，补 kind/resumable
```

**二进制响应**：处理器返回 `RawResponse(body: bytes, content_type: str, headers: dict)`；`_handle` 负责写头写体。Range 解析放 `httpd.py` 的 `_serve_file` 辅助函数里。

### 3.2 `pdflink.py`

```python
ORIGINALS_DIRNAME = "originals"

def ingest_pdf(collection, filename: str, data: bytes) -> dict:
    """写 <collection>/originals/<safe_name>，sha256 去重。
    返回 {rel_path, name, sha256, size, pages, pdf:{pages,spread,page_offset}}"""

def pdf_meta(path: str) -> dict:
    """{pages, encrypted, has_text_layer, title, page_sizes, rotation}"""

def detect_spread(path: str, pages: list[int] | None = None) -> dict:
    """用页面宽高比 + 文本列启发式判断单页/跨页：{spread: bool, confidence: float, reason: str}"""

def normalize_page_offset(raw) -> dict:
    """把 frontmatter 的 page_offset 文本（如 'book = pdf（跨页扫描…）'）归一化为
    {kind:'same'|'offset'|'spread'|'unknown', delta: int, spread: bool, raw: str}"""

def doc_pdf_info(collection, doc_row) -> dict:
    """读 doc.meta_json['pdf']，返回 {rel_path, abspath, pages, spread, page_offset, book_pages}"""

def book_page_to_pdf(info: dict, book_page: int) -> int | None:
    """按 offset/spread 换算；无法确定返回 None（调用方提示而不是猜）"""
```

### 3.3 `catalogue.py`

```python
def rebuild(collection) -> dict:
    """在 <collection>/catalogue/ 生成：
       00_INDEX.md   — 书列表（slug/题名/页数/锚点数/QA）+ 锚点索引
       sources.json  — [{doc_id,slug,title,pages,chars,anchors,qa,sha256,status}]
       anchors.jsonl — 每行 {doc_id,slug,kind,label,title,book_page,pdf_page}
       page_map.csv  — slug,pdf_page,book_page,offset
       返回 {files:{...}, counts:{sources,anchors,pages}}"""

def read(collection, name: str) -> tuple[bytes, str]:
    """返回 (bytes, content_type)"""

def anchors(collection, doc_id=None, q=None) -> list[dict]
```

锚点来源（按优先级）：`doc.meta_json['anchors']`（OCR 产物写入）→ md 正文 `🎼` 行解析（正则 `🎼\s*\*\*(.+?)\*\*｜(.*?)｜\*\*书 p\.(\d+) / PDF p\.(\d+)\*\*`)。

### 3.4 `quota.py`

```python
CATEGORIES = {"originals":"originals","sources":"sources","notes":"notes","progress":"progress",
              "catalogue":"catalogue","index":"index.sqlite*","ocr":".kb-butler/ocr/","trash":".kb-butler/trash/"}

def usage(store) -> dict:      # {"originals":bytes, ..., "total":bytes}
def prune(store, keep_ocr=False, max_bytes=None) -> dict:  # {"freed_bytes":int,"removed":[paths]}
```

`prune` 顺序：`trash`（>14 天）→ `ocr` 页图（保留 md/json/manifest）→ `ocr` 中间产物（保留最终 md）→ 不删 `originals/sources/index`。

### 3.5 `jobs.py` 扩展

- `JobManager(state_dir=None)`：`state_dir = <runtime>/jobs`；任务 `create/update` 时按 200ms 去抖写盘；`load_pending()` 在启动时把 `running|queued` 任务标 `interrupted`，带 `resumable: bool` 与 `resume_from: {page}|{doc_id}`。
- `list(state=None, kind=None, resumable=None)`。
- 任务 dict 增加 `kind`（`reindex|backfill|ocr|import`）、`resumable`、`meta`。
- 内存里保留最近 200 条，磁盘保留 200 个文件。

### 3.6 `db.py` vec 指纹

- `vec` 表加列 `model TEXT`（`ALTER TABLE ... ADD COLUMN`，幂等迁移）。
- `vector_stats()` → `{count, chunk_total, dims:[...], models:{model:count}, status}`，status 增加 `model_mismatch`。
- `store.vector_summary(current_model)` 用新字段。

### 3.7 OCR 包 `server/ocr/`

```python
class Run:                       # 一次 OCR 运行
    def __init__(self, collection, pdf_path, run_dir, engine="auto"): ...
    def prepare(self) -> dict    # P0 清点 + profile（若 vision 回调可用则分类）
    def sample(self, plan: dict, pages: list[int] | None = None) -> dict  # 抽页产出 + 指标
    def batch(self, plan: dict, on_progress: callable) -> dict            # 页缓存 + 断点续跑
    def assemble(self, plan: dict) -> dict   # md + 〔p.N〕 + 🎼 锚点 + catalogue 输入
    def qa(self) -> dict                     # 六项检查，返回 {checks:[...], score}
    def resume_info(self) -> dict            # 已完成的页 / 还需要哪步
```

- 引擎适配：`engine/vision_ocr.py`（子进程调 `server/ocr/baseline/vision_ocr`）、`engine/tesseract.py`、`engine/text_layer.py`（PyMuPDF text layer，干净文本直接用）。
- 缓存：`run_dir/pages/NNNN.json.gz` + `run_dir/manifest.jsonl`（page, sha256, engine, params_hash）。
- 空间：页图只在 `run_dir/images/` 且仅抽页 + 标红页保留；成功页删图。
- 组稿输出与 `partimento_kb/kb/books/*.md` 格式一致（frontmatter 八字段 + `〔p.N〕` + `🎼` 行）。

### 3.8 客户端阅读器 `KBReader`

```js
var KBReader = (function () {
  // 状态：tabs:[{docId, page, title, mode:'pdf'|'page'}], active:index
  return {
    open: function (target) {},       // {docId, page, title} — 已开则切页
    close: function (docId) {},
    setMode: function (mode) {},      // 'pdf' | 'page'
    Overlay: function (props) {},     // React 组件；无标签时渲染 null
    __onOpen: null                    // 由 shell 注入（可选）
  };
})();
```

- PDF 模式：`<iframe src={base + '/docs/' + docId + '/pdf#page=' + page + '&view=FitH'} />`，`title` 显示书名，工具栏：页码输入、上一页/下一页、逐页模式切换、`在 Skim 中打开`、关闭。
- 逐页模式：`<img src={base + '/docs/' + docId + '/page.png?n=' + page + '&dpi=150'} />`。
- 样式只用 `--kb-*` 变量；遮罩 `position:fixed; inset:0; z-index:2147483000`。
- 键盘：Esc 关闭、←/→ 上/下一页。

## 4. 任务板

| id | 任务 | 归属 | 写作用域 | 依赖 |
|---|---|---|---|---|
| T-A | pdflink.py + catalogue.py + 自测 | daemon-pdf | `server/kb/pdflink.py`, `server/kb/catalogue.py`, `tests/pdf_catalogue.py` | — |
| T-B | jobs 落盘/续跑 + quota.py + vec 指纹 | daemon-jobs | `server/kb/jobs.py`, `server/kb/quota.py`, `server/kb/db.py`, `server/kb/store.py`(仅 vector_summary), `tests/jobs_quota.py` | — |
| T-C | OCR 核心包（无 Host 依赖） | ocr-core | `server/ocr/**`, `tests/ocr_core.py` | — |
| T-D | 阅读器组件 | client-reader | `client/src/45-reader.js`, `client/src/45-reader.css` | — |
| T-E | 路由/服务/构建/预览台接线 | lead | `index.js`, `src/host/**`, `server/kb/httpd.py`, `server/kb/service.py`, `scripts/build-client.mjs`, `scripts/dev/preview.mjs`, `docs/API.md` | A–D |
| T-F | e2e/host/client 测试扩展 | lead | `tests/e2e.py`, `tests/host.mjs`, `tests/client.mjs` | E |

## 5. 接口变更请求（谁要改别人的文件写这里）

（空）
