# 知识管家 butlerd

「知识管家」DSH 插件的本机常驻后端。单进程、单写者，只监听
`127.0.0.1`，用 Bearer token 鉴权；HTTP 契约见 `docs/API.md`（权威），
设计见 `KB_PLATFORM_PLAN.md`。

## 运行

```bash
python3 server/butlerd.py \
  --runtime-dir /tmp/kbdev/rt \
  --port 0 \
  --token devtoken
```

- `--runtime-dir`：运行目录（默认 `~/.knowledge-butler/run`），写
  `runtime.json`、`registry.json`、`logs/butlerd.log` 和单实例锁。
- `--port`：默认 `8765`；`0` 表示由系统分配，实际端口以
  `runtime.json` 为准。
- `--token`：缺省时随机生成并写入 `runtime.json`（权限 600）。
- `--takeover`：同 runtime-dir 已有实例时，先发 SIGTERM 请求其退出再接管。
- `--plugin-root`：写入 `runtime.json`，供插件定位。

`runtime.json` 在 HTTP 服务开始接受请求之前原子写入，包含
`version / pid / port / token / started_at / plugin_root`。
SIGTERM/SIGINT 会停止接收请求、关闭 SQLite、删除 `runtime.json` 并释放端口。

## 依赖

- Python **3.10+**（本机验证 3.11.4；`scripts/setup.sh` 会拒绝更低版本），只用标准库，见 `requirements.txt`。
- SQLite 需内置 FTS5；trigram tokenizer 可用时自动启用，不可用时退回
  `unicode61 + LIKE`。
- PDF 文本层抽取使用系统 PyMuPDF（`import fitz`），惰性导入。
- 无 `SILICONFLOW_API_KEY` 时完全可用：检索走关键词（FTS/trigram/LIKE），
  响应里 `degraded` 含 `no-embedding`；摄入、笔记、学习线、任务均不依赖网络。

## 仓库结构

`POST /stores/create` 生成的目录（plan §3.2）：

```
<store>/
  .kb-butler.json          # 仓库元数据（600，带 .bak）
  .kb-butler/              # 700
    audit.log              # 写操作审计（JSONL）
    trash/                 # 删除的文档移到这里
    locks/
  <collection>/
    collection.json
    sources/               # 原始资料（md/txt/pdf）
    extracted/             # PDF 抽出的文本（每页带 〔p.N〕）
    notes/                 # 笔记 <slug>.md（frontmatter 带 rev）
    progress/              # 学习线 <line_id>.json
    index.sqlite           # 每 collection 一个索引（WAL）
```

目录 700、文件 600；写入使用临时文件 + fsync + rename，并保留 `.bak`。
资料目录（`~/Documents/Books`、`~/Documents/Note` 等）只读，daemon
只写仓库内与本机运行目录。

## 代码结构

| 文件 | 职责 |
| --- | --- |
| `server/butlerd.py` | 入口：参数、单实例锁、绑定、runtime.json、日志、优雅退出 |
| `server/kb/httpd.py` | HTTP 路由、Bearer 鉴权、统一信封、上传 |
| `server/kb/service.py` | 业务编排：store/collection 解析与缓存、锁、各端点 |
| `server/kb/store.py` / `registry.py` | 仓库磁盘格式与注册表 |
| `server/kb/db.py` | SQLite schema、FTS/trigram 触发器、向量缓存 |
| `server/kb/ingest.py` / `chunking.py` | 摄入（md/txt/pdf）、切页/切块、去重 |
| `server/kb/search.py` | 关键词 + 向量混合召回、RRF、rerank、citation |
| `server/kb/global_notes.py` | 跨 store 的全局笔记库（runtime notes.sqlite + md，无 collection 归属） |
| `server/kb/notes.py` / `lines.py` / `frontmatter.py` | 旧 per-collection 笔记兼容层、学习线（rev 冲突检测、追加语义） |
| `server/kb/embed.py` | 硅基流动 embeddings/rerank（超时、退避、内存 LRU） |
| `server/kb/jobs.py` | 后台任务表（progress/total/message/error） |
| `server/kb/errors.py` / `util.py` | 契约错误码、原子写/哈希/路径安全 |

## 安全与降级

- 所有请求（含 `/health`）都要 `Authorization: Bearer <token>`；缺失/错误
  返回 403，错误码用契约集合里的 `missing_credentials`。
- 可选 `x-kb-key` 只保留在进程内存，绝不落盘、不进日志；日志不打印
  Authorization 头。
- 删除文档只移入 `.kb-butler/trash/`，不物理删除用户原文件。
- 无 key 或网络失败：检索保留关键词结果并标 `degraded`，不会返回旧向量。
- 仓库格式版本高于本实现时拒绝打开（`invalid_store`），不静默改写。

## 手工冒烟

开发自测脚本放在仓库外（如 `/tmp/kbdev/smoke.sh`），覆盖：启动 1 秒内
写出 runtime.json、`/health`、建仓目录、上传与 job done、中英文检索、
笔记与学习线 rev/409、鉴权/路径/未找到错误、SIGTERM 清理。脚本不提交。
