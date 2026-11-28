# 知识管家 · 架构

> 这份文档解释「为什么是这么拆的」，以及相对 `KB_PLATFORM_PLAN.md` 有哪些有意的偏离。
> 接口细节看 [API.md](API.md)；用户视角看 [../README.md](../README.md)。

## 1. 三层，各管一段

```
DSH 宿主进程
├── Host 插件（index.js）             ← 本仓库根目录
│     · 读 SILICONFLOW_API_KEY（只在内存里转一手）
│     · 守护 butlerd：没有就拉起来，掉线就拉回来
│     · /api/knowledge-butler/* 原样代理，注入 Bearer 和 x-kb-key
│
├── Client 插件（client/index.js）     ← 构建产物，浏览器里跑
│     · 侧栏图标 + 面板（概览 / 资料 / 笔记 / 学习线 / 设置）
│     · 只 fetch 同源 /api/knowledge-butler/...，不碰端口和令牌
│
└── butlerd（server/butlerd.py）      ← 独立进程，127.0.0.1 + Bearer
      · 唯一的写者：仓库文件、SQLite、索引
      · 摄入（md/txt/pdf）、切块、FTS/trigram/向量索引、RRF + 重排检索
      · 笔记与学习线的读写，带 rev/base_rev 冲突检测

MCP：agent 侧
└── server/mcp_server.py（stdio）      ← 只做协议翻译，转发到 butlerd
      · 15 个 kb_* 工具 → 对应 HTTP 端点
      · 不直接开 SQLite，避免第二个写者
```

### 为什么 daemon 必须常驻

- 界面要在「没有任何对话、没有 agent 在跑」的时候也能打开、能搜、能读笔记 —— 只有常驻进程做得到。
- 索引是个长期状态：切块、写 FTS、写向量都要在同一个进程里排队，才能保证 SQLite 和 `sources/` 目录不打架。
- 单写者（daemon）换来的是：不需要文件锁竞争、WAL 语义清晰、冲突只用 rev 这一种形态表达。

### 为什么 MCP 不自己读写库

MCP server 是 stdio 子进程，随 DSH 起落，生命周期短且可能被多次拉起。如果它也开 SQLite，就会出现两个写者 + 两份 embed 缓存，冲突和脏索引几乎是必然的。它只做「JSON-RPC ↔ HTTP」的翻译，顺序、事务、锁全部留给 daemon。

## 2. 数据流

写一条笔记（面板）：

```
面板表单 → POST /api/knowledge-butler/collections/baroque/notes
        → Host 代理（注入 Bearer + x-kb-key）
        → butlerd：生成 frontmatter + note_id，写 notes/<slug>.md
                   临时文件 → fsync → rename（保留 .bak）
                   事务里写 doc / note / chunk / chunk_fts / chunk_trgm
        → 200 {ok:true,data:{note}}
```

同一件事由 agent 做：`mcp__kb__kb_note_create` → MCP 桥 → 同一个 HTTP 端点 → 同一段写逻辑。**两条路径不是两套实现**，这是这套架构最重要的性质。

## 3. 相对计划的偏离（有意为之）

| 计划里写的 | 实际做法 | 原因 |
| --- | --- | --- |
| 插件代码放 `~/Documents/dsh-knowledge-butler` | 放在用户给的工作区 `/Users/yuxuan/Project/dsh-knowledge-butler` | 用户已经在默认工作区放了代码仓库；跟着仓库走，`git` 才管得住 |
| 默认仓库 `~/Documents/KnowledgeButler` | 默认 `~/KnowledgeButler`（`~/Documents/KnowledgeButler` 仍可用作新建路径） | 这台机器的 `~/Documents` 有 iCloud 同步痕迹，SQLite + 大量切块文件不适合交给 iCloud 反复上传；计划本身也把「放 iCloud 上」标为风险 |
| MCP 用 `mcp` Python SDK | 手写 newline-delimited JSON-RPC 2.0 | ① 不引入 venv 之外的依赖；② DSH 的 MCP 客户端会协商固定协议版本，手写的 `initialize` 可以把客户端请求的 `protocolVersion` 原样回显，兼容性最好；③ 桥本身只有几百行，没有用到 SDK 的复杂能力 |
| `client` 侧用构建工具 + 多个模块 | `scripts/build-client.mjs` 把 `client/src/*.js` 拼成单个 UMD 模块 | DSH 的客户端插件产物就是一个 `window.__ModuleLoader__.load(...)` 文件；拆源文件只是为了多人并行修改，构建只是字符串拼接，没有打包器、没有 React 打包 |

## 4. 失败时会怎样（如实说明）

| 情况 | 表现 |
| --- | --- |
| 没有 `SILICONFLOW_API_KEY` | 一切照常可用，只是检索降级成关键词（FTS + trigram），搜索结果里 `degraded: ["no-embedding"]`，面板会明确标注「未配置密钥 · 关键词模式」 |
| 没建 `server/.venv` / 仓库被搬动 | Host 会退到系统 `python3` 起 daemon（通常能跑）；MCP 那条 `failOnStartupError: false`，那批工具只是缺席、不会拖垮 DSH 启动。`/ping` 的 `python_error` 与设置页说明原因；换机后先 `npm run paths` → `npm run paths:check`，再看 MCP 状态 |
| 没有 PyMuPDF | md/txt 正常入库，PDF 上传返回 `unsupported_type` 并提示装 PyMuPDF |
| daemon 崩溃 | Host 每 10 秒探活并自动重拉；期间面板返回 `daemon_down`，不吞错误 |
| 换 embedding 模型/维度 | 该 collection 的索引标记 `stale`，检索返回 `stale_index`，面板给「重建索引」按钮 |
| 笔记被两边同时改 | 带旧 `rev` 的写返回 `conflict`，面板提示「他人已修改，请刷新后重试」，不静默覆盖 |
| 仓库 `format_version` 比本插件新 | 拒绝打开（`invalid_store`），绝不按旧格式改写用户数据 |

## 5. 安全边界

- API key：只在 `ctx.credentials` 里；Host 每次转发时从内存塞进 `x-kb-key`；daemon 只存内存；`runtime.json`、日志、`collection.json`、`audit.log` 都不含密钥。
- daemon 只监听 `127.0.0.1`，所有请求必须带 `runtime.json` 里的 Bearer；面板无法直连，必须过 Host。
- 路径：上传文件名、`rel_path`、`x-kb-filename` 全部过「必须落在仓库内」的校验，拒绝 `..`、绝对路径、符号链接逃逸。
- 写边界：agent 只能写 `notes/` 和 `progress/`；没有删除工具；面板删除只是移到 `.kb-butler/trash/`，14 天后才清理。
- 原始资料：`~/Documents/Books/...`、`~/Documents/Note/...` 只读复制，从不移动或删除。

## 6. 目录

```
dsh-knowledge-butler/
├── index.js                 Host 插件入口（本文件 §1 的第一层）
├── cordis.patch.yml         DSH 加载补丁：本插件 + kb MCP
├── icon.svg                 侧栏图标（20×20，currentColor）
├── client/
│   ├── src/05-locale.js     界面文案 zh/en
│   ├── src/10-markdown.js   GFM 渲染器（笔记阅读器用）
│   ├── src/20-common.js     共享组件库 KBUI + 请求层 KBApi
│   ├── src/20-common.css    设计令牌映射 + 组件样式 + Markdown 排版
│   ├── src/30-data.js       资料 / 笔记 / 学习线 / 搜索视图
│   ├── src/40-shell.js      外壳、概览、设置（仓库与密钥）
│   └── index.js             构建产物，别手改
├── server/
│   ├── butlerd.py           daemon 入口
│   ├── mcp_server.py        MCP stdio 桥
│   └── kb/                  仓库格式 / SQLite / 摄入 / 检索 / 笔记 / 学习线
├── scripts/                 setup.sh、selftest.sh、build-client.mjs、sync-paths.mjs
├── locale/                  DSH 插件详情页文案
├── docs/                    本目录：API.md、ARCHITECTURE.md、DETAIL.md、preview.svg
└── BUILDLOG.md              每个阶段的构建记录与偏差
```
