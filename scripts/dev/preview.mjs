#!/usr/bin/env node
/**
 * 开发用预览台：不启动 DSH，也不碰真实 daemon。
 *
 * 起一个本地服务器：
 *   GET /                          → 一个最小页面，加载 React，再用 __ModuleLoader__ 加载
 *                                    client/index.js，然后用假 ctx 挂载面板
 *   GET /client/index.js           → 构建产物
 *   GET /vendor/*                  → 本机 React 18 UMD（KB_PREVIEW_REACT 指定 node_modules 目录，
 *                                    缺省找仓库根的 node_modules）
 *   /api/knowledge-butler/**       → 按 docs/API.md 返回固定假数据
 *
 * 用途：改完前端就能看渲染结果，尤其是 Markdown 阅读器与各种空/错状态。
 * 用法：
 *   node scripts/build-client.mjs && node scripts/dev/preview.mjs [端口]
 *   KB_PREVIEW_REACT=/path/to/node_modules KB_PREVIEW_ORIGINAL=/path/to/书.pdf \
 *     node scripts/dev/preview.mjs
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = Number(process.argv[2] || process.env.KB_PREVIEW_PORT || 7788);

// React 18 UMD：优先 KB_PREVIEW_REACT（旧名 KB_DEV_REACT 兼容），其次仓库根的
// node_modules。都没有就直接报错，别再让 /vendor/* 在页面里 404 成白屏。
const REACT_CANDIDATES = [
  process.env.KB_PREVIEW_REACT,
  process.env.KB_DEV_REACT,
  path.join(ROOT, 'node_modules'),
].filter(Boolean);
const REACT_DIR = REACT_CANDIDATES.find(
  (dir) => fs.existsSync(path.join(dir, 'react', 'umd')) && fs.existsSync(path.join(dir, 'react-dom', 'umd'))
);
if (!REACT_DIR) {
  console.error('✗ 预览台需要 React 18 的 UMD 构建（react/umd、react-dom/umd 两个目录）。');
  for (const dir of REACT_CANDIDATES) console.error(`  试过：${dir}`);
  console.error('  设置 KB_PREVIEW_REACT=<node_modules 目录>，或在仓库根执行：');
  console.error('  npm install --no-save react react-dom');
  process.exit(1);
}

const now = new Date();
const iso = (minutesAgo) => new Date(now.getTime() - minutesAgo * 60000).toISOString();

const STORE_ID = 'st_preview001';
let COLLECTIONS = [
  // 故意还原用户的真实处境：索引建起来了（关键词模式），但一个向量都没有。
  { collection_id: 'col_baroque', name: 'baroque', description: '巴洛克对位与 partimento', docs: 41, notes: 5, lines: 1, index_status: 'ok', last_indexed_at: iso(30), embedding: { model: 'BAAI/bge-m3', dim: 1024 }, rerank: { model: 'BAAI/bge-reranker-v2-m3', enabled: true }, chunks: 19146, vectors: { count: 0, dim: null, status: 'empty' }, needs_embedding: true },
  { collection_id: 'col_latin', name: 'latin', description: '拉丁语阅读', docs: 0, notes: 2, lines: 1, index_status: 'missing', last_indexed_at: null, embedding: { model: 'BAAI/bge-m3', dim: 1024 }, rerank: { model: 'BAAI/bge-reranker-v2-m3', enabled: true }, chunks: 0, vectors: { count: 0, dim: null, status: 'missing' }, needs_embedding: false }
];

let lastReindexTarget = null;
// 预览台里「正在跑」的索引任务：轮询 8 次才结束，用来验证进度与重连。
let mockJob = null;
// OCR 任务：同样轮询 8 次，结束后把目标 doc 从 needs_ocr 改成 done。
let mockOcrJob = null;

// 把内部状态翻译成 daemon 的 job 形状。
function jobPayload(job) {
  const steps = 8;
  const progress = Math.min(job.total, Math.round((job.total * job.tick) / steps));
  const done = job.tick >= steps;
  return {
    job_id: job.id,
    kind: 'reindex',
    state: done ? 'done' : 'running',
    progress: done ? job.total : progress,
    total: job.total,
    message: done
      ? '索引重建完成（' + job.total + ' 块）'
      : '重建 ' + (job.collection || 'collection') + '（' + progress + ' / ' + job.total + ' 块）',
    error: null,
    started_at: iso(2),
    finished_at: done ? iso(0) : null,
    meta: { mode: job.mode, store: job.store, collection: job.collection, collections: job.collection ? [job.collection] : [] },
    result: done ? { mode: job.mode, collections: [] } : null,
  };
}
let lastReindexMode = 'full';

// 内嵌阅读器要一份真 PDF 才看得出效果：KB_PREVIEW_ORIGINAL 可给单个 PDF 或目录，
// 缺省查仓库根的 originals/（README 推荐把原件 --copy 进这里）。找不到只警告，
// 阅读器页签显示空态，不影响其他面板。
const SAMPLE_PDF = (function () {
  const candidates = [
    process.env.KB_PREVIEW_ORIGINAL,
    process.env.KB_DEV_PDF,
    path.join(ROOT, 'originals'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && candidate.toLowerCase().endsWith('.pdf')) return candidate;
      const dir = stat.isDirectory() ? candidate : path.dirname(candidate);
      const hit = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.pdf')).sort()[0];
      if (hit) return path.join(dir, hit);
    } catch {
      /* 下一个候选 */
    }
  }
  return null;
})();
if (!SAMPLE_PDF) {
  console.warn('! 没找到样例 PDF：设置 KB_PREVIEW_ORIGINAL=<PDF 或目录>（缺省查 <repo>/originals/），阅读器页签会显示空态');
}
const SAMPLE_PDF_PAGES = (function () {
  if (!SAMPLE_PDF) return 0;
  // 页数只有 PyMuPDF 数得准（PDF 1.5 的对象流是压缩的），预览台为此起一次 python
  const venvPython = path.join(ROOT, 'server', '.venv', 'bin', 'python');
  const python = process.env.KB_DEV_PYTHON || (fs.existsSync(venvPython) ? venvPython : 'python3');
  try {
    const out = execFileSync(
      python,
      ['-c', 'import sys,fitz;d=fitz.open(sys.argv[1]);print(d.page_count)', SAMPLE_PDF],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }
    );
    return Number(String(out).trim()) || 0;
  } catch {
    return 0;
  }
})();

const DOCS = [
  { doc_id: 'doc_bach', kind: 'source', slug: 'C011', title: 'Bach: Precepts and Principles (1994)', format: 'md', chars: 184320, pages: 132, status: 'indexed', line_id: 'line_partimento', updated_at: iso(30) },
  { doc_id: 'doc_fenaroli', kind: 'source', slug: 'C004', title: 'Fenaroli · Partimenti ossia Basso numerato', format: 'md', chars: 96400, pages: 88, status: 'indexed', line_id: null, updated_at: iso(120) },
  { doc_id: 'doc_gjerdingen', kind: 'source', slug: 'C019', title: 'Gjerdingen · Music in the Galant Style', format: 'pdf', chars: 0, pages: 514, status: 'needs_ocr', line_id: null, updated_at: iso(240) }
];

const NOTE_BODY = `# 七音与转位：一条可复用的判断路径

判断七音的转位，关键不在和弦名字，而在**低音上承担的是哪一音**。[[C011#p49]] 给的例子足够用了。

## 判断顺序

1. 低音上是哪一音？
2. 它上面还叠着什么？
3. 解决方向是上行还是下行？

> 「the seventh is prepared on the bass and resolved downward」
> —— Bach, *Precepts*, 〔p.49〕

## 同一个手法在两处终止里

| 位置 | 低音 | 七音 | 解决 |
| --- | --- | --- | --- |
| C011 p.49 | F | E♭ | 下行到 D |
| C011 p.51 | B♭ | A | 下行到 G |

\`\`\`text
F  →  B♭6  →  F/A
\`\`\`

任务：

- [x] 抄下 C011 p.49 的原文
- [x] 对照 p.51 的第二个终止
- [ ] 在 Fenaroli 里找三个同类终止

也可以写成行内代码 \`7-6\`，或者用引用块记一条猜测：

<这里本来是一个 html 标签，渲染器应当把它当文本显示>

多页引用：[[C011#p49-51]]，笔记引用：[[note_01HQ0000000000000000000001]]，标题引用：[[C011#判断顺序]]。
`;

const NOTES = [
  { note_id: 'note_01HQ0000000000000000000001', slug: 'seventh-inversion', title: '七音与转位：一条可复用的判断路径', line: 'line_partimento', type: 'concept', tags: ['partimento', 'seventh'], rev: 3, created_at: iso(2880), updated_at: iso(45) },
  { note_id: 'note_01HQ0000000000000000000002', slug: 'session-2026-11-26', title: '2026-11-26 · C011 p.49-56', line: 'line_partimento', type: 'session', tags: ['session'], rev: 1, created_at: iso(1440), updated_at: iso(1440) }
];

const LINES = [
  { line_id: 'line_partimento', title: 'Partimento 基础', status: 'active', current: { doc_id: 'doc_bach', slug: 'C011', page: 49, heading: 'Chapter 4' }, next_actions: [{ action: '把 C011 p.49-56 的终止抄成表格', due: null }], mastered_count: 12, open_questions_count: 3, updated_at: iso(45) }
];

const LINE_DETAIL = {
  format: 'knowledge-butler/line',
  format_version: 1,
  line_id: 'line_partimento',
  title: 'Partimento 基础',
  collection: 'baroque',
  status: 'active',
  goal: '能看着一条没有数字的低音，写出符合风格的终止。',
  current: { doc_id: 'doc_bach', slug: 'C011', page: 49, heading: 'Chapter 4' },
  mastered: [
    { topic: '七音的预备与下行解决', note_id: 'note_01HQ0000000000000000000001', date: '2026-11-24' },
    { topic: 'cadenza composta 的两种低音型', note_id: null, date: '2026-11-20' }
  ],
  open_questions: [
    { question: '为什么 p.51 那里低音要先跳到 B♭？', since: '2026-11-25' },
    { question: 'Fenaroli 的 partimento 里同样的终止是不是也这么处理？', since: '2026-11-26' }
  ],
  next_actions: [
    { action: '把 C011 p.49-56 的终止抄成表格', due: '2026-11-28' },
    { action: '在 Fenaroli 里找三个同类终止', due: null }
  ],
  review_queue: [{ topic: '7-6 解决的三种低音写法', due: '2026-11-29', source: 'C011#p52' }],
  milestones: [{ title: '读完 C011 第 4 章', done: false }],
  sessions: [{ date: '2026-11-26', note_id: 'note_01HQ0000000000000000000002', summary: '把 p.49 与 p.51 的终止并排看，确认是同一手法。' }],
  rev: 7,
  updated_at: iso(45)
};

const SEARCH = {
  query: 'partimento 转位',
  store: 'KnowledgeButler',
  collection: 'baroque',
  degraded: [],
  elapsed_ms: 42,
  results: [
    { kind: 'source', doc_id: 'doc_bach', slug: 'C011', title: 'Bach: Precepts and Principles', page: 49, heading: null, score: 0.834, snippet: '…the seventh is prepared on the bass and resolved downward into the next chord…', citation: '[[C011#p49]]', truncated: false },
    { kind: 'source', doc_id: 'doc_fenaroli', slug: 'C004', title: 'Fenaroli · Partimenti', page: 12, heading: 'Regola', score: 0.612, snippet: '…la settima si prepara sul basso…', citation: '[[C004#p12]]', truncated: false },
    { kind: 'note', doc_id: 'note_01HQ0000000000000000000001', slug: 'seventh-inversion', title: '七音与转位：一条可复用的判断路径', page: null, heading: '判断顺序', score: 0.588, snippet: '判断七音的转位，关键不在和弦名字，而在低音上承担的是哪一音。', citation: '[[note_01HQ0000000000000000000001]]', truncated: false }
  ]
};

const HEALTH = {
  version: '0.1.0',
  pid: 4242,
  uptime_s: 1830,
  runtime_dir: '/Users/yuxuan/.dsh/knowledge-butler',
  default_store: 'KnowledgeButler',
  // 预览台按用户真实状态摆：密钥已配、daemon ready，但资料库还没算向量。
  has_key: true,
  daemon_state: 'ready',
  degraded: [],
  stores: [{ store_id: STORE_ID, name: 'KnowledgeButler', path: '/Users/yuxuan/KnowledgeButler', exists: true, is_default: true }]
};

// ---------------------------------------------------------------------------

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}
const ok = (res, data) => json(res, 200, { ok: true, data });
const err = (res, status, code, message) => json(res, status, { ok: false, error: { code, message } });

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}
function parse(buf) {
  try {
    return JSON.parse(buf.toString('utf8') || '{}');
  } catch {
    return {};
  }
}

// 预览台的插件设置（真实实现存在 <runtime>/settings.json，由 host 读写）
// 预览台的笔记幂等键表（真实实现在 daemon 的 note.dedupe_key 唯一索引）
const NOTE_DEDUPE = {};

const SETTINGS = {
  agentTools: true,
  agentPrompt: true,
  agentAutoAttach: true,
  noteSuggest: true,
  dockBar: true,
  saveAction: true,
  turnSuggest: true,
};

const API = {
  'GET /ping': (_q, res) => ok(res, { plugin: '0.1.0', runtime_dir: '/Users/yuxuan/.dsh/knowledge-butler', python: '/usr/bin/python3', python_error: null, daemon: { port: 51999, pid: 4242, version: '0.1.0', started_at: iso(31), ours: true }, alive: true }),
  'GET /settings': (_q, res) => ok(res, SETTINGS),
  'POST /settings': (_q, res, req) => {
    Object.assign(SETTINGS, req.body || {});
    return ok(res, SETTINGS);
  },
  // 对话页集成（P16-UI）：真实实现由 Host 聚合 daemon 数据，这里给一份固定夹具。
  'GET /session/sess_demo/state': (_q, res) =>
    ok(res, {
      settings: SETTINGS,
      store: { store_id: HEALTH.stores[0].store_id, name: HEALTH.stores[0].name },
      collections: COLLECTIONS.map((c) => ({
        id: c.collection_id,
        name: c.name,
        docs: c.docs,
        notes: c.notes,
        index_status: c.index_status,
        vectors: c.vectors,
        selected: c.collection_id === COLLECTIONS[0].collection_id,
      })),
      line: { line_id: 'line_partimento', title: 'Partimento 基础', mastered: 6, open: 3, next: '把 Rule 7 的 4/2 决议练熟' },
      notes: { total: 44, recent: [{ note_id: 'note_1', title: '七音与转位：一条可复用的判断路径', updated_at: iso(2) }, { note_id: 'note_2', title: '2026-11-26 · C011 p.49–56', updated_at: iso(3) }] },
      activity: { searches: 3, cites: 2, turn: 7 },
      daemon: { state: 'ready', degraded: [] },
    }),
  'GET /session/sess_demo/message/msg_demo': (_q, res) =>
    ok(res, {
      role: 'assistant',
      at: iso(0),
      text:
        '巴洛克的七音必须先预备再下行解决：低音上出现七音时，先在同声部把它「准备」好（前一小节作为和弦音出现），再让它下行二度落到目标音。参 C011 p.49 与 [[C004#p12]]。\n\n判断顺序：先看低音承担的是哪一音，再看它上面叠了什么，最后看解决方向。',
    }),
  'GET /credential': (_q, res) => ok(res, { ref: 'SILICONFLOW_API_KEY', configured: true, source: 'file', writable: true, masked: 'sk-••••wixw' }),
  'POST /credential': (_q, res) => ok(res, { ref: 'SILICONFLOW_API_KEY', configured: true, source: 'file', writable: true, masked: 'sk-••••wixw' }),
  'DELETE /credential': (_q, res) => ok(res, { ref: 'SILICONFLOW_API_KEY', configured: false, source: null, writable: true }),
  'POST /admin/key': (_q, res) => ok(res, { pushed: true }),
  'GET /health': (_q, res) => ok(res, HEALTH),
  'GET /stores': (_q, res) => ok(res, { stores: HEALTH.stores.map((s) => ({ ...s, collections_count: COLLECTIONS.length, last_opened: iso(5) })) }),
  // 预览台默认给一份可选的模型清单：设置页要能真的换模型、保存、触发重建提示。
  'GET /provider/models': (q, res) =>
    ok(res, {
      source: q.get('force') ? 'provider' : 'default',
      degraded: [],
      fetched_at: iso(1),
      embedding: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'Qwen/Qwen3-Embedding-0.6B'],
      rerank: ['BAAI/bge-reranker-v2-m3', 'BAAI/bge-reranker-base'],
      all: ['BAAI/bge-m3', 'BAAI/bge-large-zh-v1.5', 'Qwen/Qwen3-Embedding-0.6B', 'BAAI/bge-reranker-v2-m3', 'BAAI/bge-reranker-base']
    }),
  // 探针：返回维度，设置页保存前会先拿 dim；rerank 只有传了才测。
  'POST /provider/probe': (_q, res, req) => {
    const body = req.body || {};
    const embedding = body.embedding || 'BAAI/bge-m3';
    const rerank = body.rerank
      ? { model: body.rerank, ok: true, ms: 86, top_score: 0.9123 }
      : null;
    return ok(res, { embedding: { model: embedding, dim: 1024, ms: 120 }, rerank });
  },
  'POST /provider/test': (_q, res) => err(res, 400, 'missing_credentials', '未配置 SILICONFLOW_API_KEY')
};

function route(method, pathname, query, req, res) {
  const exact = API[method + ' ' + pathname];
  if (exact) return exact(query, res, req);

  let m;
  if (method === 'GET' && (m = pathname.match(/^\/stores\/([^/]+)\/collections$/))) {
    return ok(res, { collections: COLLECTIONS });
  }
  // ---- 内嵌 PDF 阅读器用的三个端点（对齐 daemon 契约）----
  if (method === 'GET' && (m = pathname.match(/^\/docs\/([^/]+)\/pdfinfo$/))) {
    return ok(res, {
      doc_id: m[1],
      slug: 'C011',
      title: 'Bach: Precepts and Principles (1994)',
      rel_path: 'originals/bach_precepts_1994.pdf',
      pages: SAMPLE_PDF_PAGES,
      spread: false,
      page_offset: { kind: 'same', delta: 0, spread: false, raw: '' },
      book_pages: SAMPLE_PDF_PAGES,
      anchors: [],
      anchor_count: 0
    });
  }
  if (method === 'GET' && (m = pathname.match(/^\/docs\/([^/]+)\/pdf$/))) {
    if (!SAMPLE_PDF) return err(res, 404, 'not_found', '预览台没找到样例 PDF（设置 KB_PREVIEW_ORIGINAL 指定）');
    // 阅读器要的是浏览器原生 PDF 引擎：直接给整本 + Accept-Ranges（不做分段，够预览用）
    const buf = fs.readFileSync(SAMPLE_PDF);
    res.writeHead(200, {
      'content-type': 'application/pdf',
      'content-length': buf.length,
      'content-disposition': 'inline',
      'accept-ranges': 'bytes',
      'cache-control': 'no-store'
    });
    return res.end(buf);
  }
  if (method === 'GET' && (m = pathname.match(/^\/docs\/([^/]+)\/page\.png$/))) {
    return err(res, 404, 'not_found', '预览台不做逐页渲染，请在真实 daemon 里验证');
  }
  if (method === 'GET' && pathname === '/storage') {
    return ok(res, {
      originals: 1.6e9, sources: 2.0e7, notes: 5468, progress: 447,
      catalogue: 1.1e6, index: 2.28e8, ocr: 0, trash: 0, total: 1.9e9
    });
  }
  if (method === 'GET' && (m = pathname.match(/^\/collections\/([^/]+)\/catalogue$/))) {
    res.writeHead(200, { 'content-type': 'text/markdown; charset=utf-8', 'cache-control': 'no-store' });
    return res.end('# baroque · 资料总索引\n\n> 预览台 mock：真实内容由 daemon 生成。\n\n## 书目\n\n| # | slug | 标题 |\n| ---: | --- | --- |\n| 1 | C011 | Bach: Precepts and Principles |\n');
  }
  if (method === 'POST' && (m = pathname.match(/^\/collections\/([^/]+)\/catalogue$/))) {
    return ok(res, {
      files: { index_md: 'catalogue/00_INDEX.md' },
      counts: { sources: 41, anchors: 6587, pages: 0 },
      indexed: { doc_id: 'd_catalogue', slug: 'catalogue', chunks: 6 }
    });
  }
  if (method === 'DELETE' && (m = pathname.match(/^\/collections\/([^/]+)$/))) {
    const target = COLLECTIONS.find((c) => c.collection_id === m[1]);
    if (!target) return err(res, 404, 'not_found', '资料库不存在');
    if (COLLECTIONS.length <= 1) return err(res, 400, 'bad_request', '这是最后一个资料库，不能删除');
    COLLECTIONS = COLLECTIONS.filter((c) => c.collection_id !== m[1]);
    return ok(res, { collection_id: m[1], trashed_to: '.kb-butler/trash/preview', remaining: COLLECTIONS.map((c) => c.collection_id) });
  }
  if (method === 'GET' && (m = pathname.match(/^\/collections\/([^/]+)\/docs$/))) {
    return ok(res, { docs: DOCS, total: DOCS.length });
  }
  if (method === 'POST' && (m = pathname.match(/^\/docs\/([^/]+)\/ocr$/))) {
    // 面板「OCR」按钮：起一个任务，8 次轮询后完成
    const doc = DOCS.find((d) => d.doc_id === m[1]);
    if (!doc) return err(res, 404, 'not_found', '资料不存在');
    if (doc.status !== 'needs_ocr') return ok(res, { job_id: null, skipped: 'already_indexed', doc_id: doc.doc_id });
    mockOcrJob = {
      doc,
      collection: COLLECTIONS[0].collection_id,
      tick: 0,
      total: doc.pages || 100
    };
    return ok(res, { job_id: 'job_ocr_preview', doc_id: doc.doc_id, state: 'queued' });
  }
  if (method === 'GET' && (m = pathname.match(/^\/docs\/([^/]+)$/))) {
    const doc = DOCS.find((d) => d.doc_id === m[1]) || DOCS[0];
    const page = Number(query.get('page') || 0);
    if (page) {
      // 与 daemon 的 GET /docs/{id}?page= 对齐：只回这一页
      const span = Math.max(1, Math.min(20, Number(query.get('pages') || 1)));
      const texts = {
        49: '〔p.49〕 the seventh is prepared on the bass and resolved downward into the next chord.\n\n原文接着说明低音上的音决定七音如何解决。',
        50: '〔p.50〕 a second illustration follows the same preparation.\n\n同一条路径在另一处终止里复用。',
        51: '〔p.51〕 here the bass leaps to B♭ first, then descends.'
      };
      const known = Object.keys(texts).map(Number);
      if (!texts[page]) {
        return ok(res, {
          doc_id: doc.doc_id, slug: doc.slug, title: doc.title, format: doc.format,
          chars: doc.chars, pages: doc.pages, status: doc.status,
          page, span, page_available: false, body: '', truncated: false,
          error: 'page_not_found', available_pages: known
        });
      }
      return ok(res, {
        doc_id: doc.doc_id, slug: doc.slug, title: doc.title, format: doc.format,
        chars: doc.chars, pages: doc.pages, status: doc.status,
        page, span, page_available: true, body: texts[page], truncated: false
      });
    }
    return ok(res, {
      doc_id: doc.doc_id,
      slug: doc.slug,
      title: doc.title,
      format: doc.format,
      chars: doc.chars,
      pages: doc.pages,
      status: doc.status,
      body: `## Chapter 4\n\n〔p.49〕 the seventh is prepared on the bass and resolved downward into the next chord.\n\n〔p.50〕 a second illustration follows the same preparation.\n\n〔p.51〕 here the bass leaps to B♭ first, then descends.`,
      truncated: false
    });
  }
  if (method === 'GET' && (m = pathname.match(/^\/collections\/([^/]+)\/notes$/))) {
    const q = (query.get('q') || '').toLowerCase();
    const line = query.get('line');
    let list = NOTES;
    if (q) list = list.filter((n) => (n.title + n.slug).toLowerCase().includes(q));
    if (line) list = list.filter((n) => n.line === line);
    return ok(res, { notes: list, total: list.length });
  }
  if (method === 'GET' && (m = pathname.match(/^\/notes\/([^/]+)$/))) {
    const note = NOTES.find((n) => n.note_id === m[1]) || NOTES[0];
    return ok(res, {
      ...note,
      body: NOTE_BODY,
      frontmatter: { id: note.note_id, title: note.title, collection: 'baroque', line: note.line, type: note.type, tags: note.tags, sources: ['C011#p49'], created: '2026-11-20', updated: '2026-11-27', rev: note.rev },
      path: `notes/${note.slug}.md`
    });
  }
  if (method === 'GET' && (m = pathname.match(/^\/collections\/([^/]+)\/lines$/))) {
    return ok(res, { lines: LINES });
  }
  if (method === 'GET' && (m = pathname.match(/^\/lines\/([^/]+)$/))) {
    return ok(res, LINE_DETAIL);
  }
  if (method === 'GET' && (m = pathname.match(/^\/collections\/([^/]+)\/search$/))) {
    const q = query.get('q') || '';
    if (!q.trim()) return err(res, 400, 'bad_request', 'q 不能为空');
    if (/zzzz/i.test(q)) return ok(res, { ...SEARCH, query: q, results: [], degraded: ['no_match'] });
    return ok(res, { ...SEARCH, query: q });
  }
  if (method === 'GET' && (m = pathname.match(/^\/collections\/([^/]+)\/outline$/))) {
    return ok(res, { doc_id: 'doc_bach', slug: 'C011', title: 'Bach: Precepts', pages: 132, nodes: [{ level: 1, title: 'Chapter 4', char_start: 0, page: 45 }, { level: 2, title: 'On the seventh', char_start: 1200, page: 49 }] });
  }
  if (method === 'POST' && (m = pathname.match(/^\/collections\/([^/]+)\/upload$/))) {
    return ok(res, { job_id: 'job_1', doc_id: 'doc_new', slug: 'newdoc', status: 'queued' });
  }
  if (method === 'POST' && pathname === '/collections') {
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) return err(res, 400, 'bad_request', 'name 不能为空');
    if (COLLECTIONS.some((c) => (c.name || c.collection_id) === name)) {
      return err(res, 409, 'conflict', `资料库 ${name} 已存在`);
    }
    const created = {
      collection_id: name, name, description: body.description || '',
      docs: 0, notes: 0, lines: 0, index_status: 'ok', last_indexed_at: iso(0),
      embedding: { model: 'BAAI/bge-m3', dim: 1024 },
      rerank: { model: 'BAAI/bge-reranker-v2-m3', enabled: true },
      chunks: 0, vectors: { count: 0, dim: null, status: 'missing' }, needs_embedding: false
    };
    COLLECTIONS = COLLECTIONS.concat([created]);
    return ok(res, { collection_id: name, name, description: created.description });
  }
  if (method === 'PATCH' && (m = pathname.match(/^\/collections\/([^/]+)$/))) {
    const target = COLLECTIONS.find((c) => c.collection_id === m[1] || c.name === m[1]);
    if (!target) return err(res, 404, 'not_found', '资料库不存在');
    const body = req.body || {};
    let rebuildRequired = false;
    if (typeof body.description === 'string') target.description = body.description;
    if (typeof body.name === 'string' && body.name.trim()) target.name = body.name.trim();
    // 模型切换：embedding 变了才要求重建；daemon 侧会把索引标 stale。
    if (body.embedding && body.embedding.model) {
      const prev = target.embedding && target.embedding.model;
      if (prev && prev !== body.embedding.model) {
        rebuildRequired = true;
        target.index_status = 'stale';
      }
      target.embedding = { ...(target.embedding || {}), model: body.embedding.model, dim: body.embedding.dim || (target.embedding && target.embedding.dim) || 1024 };
    }
    if (body.rerank) {
      target.rerank = { model: body.rerank.model || null, enabled: body.rerank.enabled !== false };
    }
    return ok(res, { ...target, rebuild_required: rebuildRequired });
  }
  if (method === 'POST' && pathname === '/pick-dir') {
    return ok(res, { path: '/tmp/picked-store' });
  }
  if (method === 'POST' && (m = pathname.match(/^\/collections\/([^/]+)\/notes$/))) {
    // dedupe_key 语义与 daemon 一致：同一个键第二次只回已有笔记。
    const body = req.body || {};
    const key = typeof body.dedupe_key === 'string' ? body.dedupe_key : null;
    if (key) {
      if (NOTE_DEDUPE[key]) {
        return ok(res, { note_id: NOTE_DEDUPE[key], slug: 'new-note', title: body.title || '新笔记', rev: 1, duplicate_of: true });
      }
      NOTE_DEDUPE[key] = 'note_01HQnew';
    }
    return ok(res, { note_id: 'note_01HQnew', slug: 'new-note', title: body.title || '新笔记', rev: 1, duplicate_of: false });
  }
  if (method === 'PATCH' && (m = pathname.match(/^\/notes\/([^/]+)$/))) {
    return ok(res, { note_id: m[1], rev: 4 });
  }
  if (method === 'PATCH' && (m = pathname.match(/^\/lines\/([^/]+)$/))) {
    return ok(res, { ...LINE_DETAIL, rev: LINE_DETAIL.rev + 1 });
  }
  if (method === 'POST' && pathname === '/admin/reindex') {
    const body = req.body || {};
    lastReindexTarget =
      COLLECTIONS.find((c) => c.collection_id === body.collection || c.name === body.collection) || null;
    lastReindexMode = body.mode === 'vectors' ? 'vectors' : 'full';
    // 慢任务：8 次轮询才跑完，方便验证「切视图/关面板再回来进度还在」。
    mockJob = {
      id: 'job_reindex_preview',
      mode: lastReindexMode,
      target: lastReindexTarget,
      store: body.store || null,
      collection: lastReindexTarget ? lastReindexTarget.collection_id : null,
      tick: 0,
      total: (lastReindexTarget && lastReindexTarget.chunks) || 24,
    };
    return ok(res, { job_id: mockJob.id, mode: lastReindexMode });
  }
  if (method === 'GET' && pathname === '/jobs') {
    // 面板重新挂载时用这个接口把还在跑的任务捡回来。
    const wanted = ((new URL(req.url, 'http://x').searchParams.get('state')) || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const rows = [];
    if (mockJob) {
      const job = jobPayload(mockJob);
      if (!wanted.length || wanted.indexOf(job.state) !== -1) rows.push(job);
    }
    if (mockOcrJob) {
      // OCR 任务也要能被「面板重新挂载时捡回来」这条路捡到
      rows.push({
        job_id: 'job_ocr_preview',
        kind: 'ocr',
        state: 'running',
        progress: Math.min(mockOcrJob.total, Math.round((mockOcrJob.total * mockOcrJob.tick) / 30)),
        total: mockOcrJob.total,
        message: '识别中',
        error: null,
        started_at: iso(2),
        finished_at: null,
        meta: { store: STORE_ID, collection: mockOcrJob.collection, doc_id: mockOcrJob.doc.doc_id, slug: mockOcrJob.doc.slug }
      });
    }
    return ok(res, { jobs: rows });
  }
  if (method === 'GET' && (m = pathname.match(/^\/jobs\/([^/]+)$/))) {
    const kind = m[1] === 'job_reindex_preview' ? 'reindex' : 'ingest';
    if (m[1] === 'job_ocr_preview' && mockOcrJob) {
      // OCR：8 次轮询后完成，并把目标资料从 needs_ocr 改成 done
      mockOcrJob.tick += 1;
      // 30 次轮询 ≈ 27s：留出「切视图 / 刷新页面再回来」的时间窗
      const done = mockOcrJob.tick >= 30;
      if (done && mockOcrJob.doc) {
        mockOcrJob.doc.status = 'done';
        mockOcrJob.doc.chars = 412000;
        mockOcrJob.doc.updated_at = iso(0);
      }
      return ok(res, {
        job_id: m[1], kind: 'ocr', state: done ? 'done' : 'running',
        progress: done ? mockOcrJob.total : Math.round((mockOcrJob.total * mockOcrJob.tick) / 30),
        total: mockOcrJob.total,
        message: done ? 'OCR 完成（' + mockOcrJob.total + ' 页）' : '识别第 ' + mockOcrJob.tick + ' / ' + mockOcrJob.total + ' 页',
        error: null, started_at: iso(2), finished_at: done ? iso(0) : null,
        meta: { store: STORE_ID, collection: mockOcrJob.collection, doc_id: mockOcrJob.doc.doc_id, slug: mockOcrJob.doc.slug }
      });
    }
    if (kind === 'reindex' && mockJob) {
      mockJob.tick += 1;
      const job = jobPayload(mockJob);
      if (job.state === 'done') {
        // 预览台：重建任务完成时把对应资料库的索引状态恢复为 ok，模拟 daemon 重建成功。
        if (mockJob.target) {
          mockJob.target.index_status = 'ok';
          mockJob.target.last_indexed_at = iso(0);
          if (mockJob.target.chunks > 0) {
            mockJob.target.vectors = { count: mockJob.target.chunks, dim: 1024, status: 'ok' };
            mockJob.target.needs_embedding = false;
          }
        }
        lastReindexTarget = null;
        lastReindexMode = 'full';
      }
      return ok(res, job);
    }
    return ok(res, {
      job_id: m[1], kind, state: 'done', progress: 3, total: 3,
      message: '索引完成', error: null, started_at: iso(2), finished_at: iso(1),
      result: kind === 'reindex' ? { mode: lastReindexMode, collections: [] } : null
    });
  }
  return err(res, 404, 'not_found', `预览台没有实现 ${method} ${pathname}`);
}

// ---------------------------------------------------------------------------

function pageHtml() {
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8" />
<title>知识管家 · 预览台</title>
<style>
  :root { color-scheme: dark; }
  html, body { margin: 0; min-height: 100%; background: #0b0d11; }
  #mount { width: 100%; height: 760px; }
  #conv-root { padding: 0 24px 40px; max-width: 760px; margin: 0 auto; }
  .demo-conv { border: 1px solid #23272f; border-radius: 12px; padding: 14px 16px 18px; background: #0f1218; }
  .demo-conv-head { color: #7c8598; font: 12px -apple-system, 'PingFang SC', sans-serif; margin-bottom: 10px; }
  .demo-msg { margin-bottom: 6px; }
  .demo-who { color: #5f6779; font: 11px -apple-system, sans-serif; margin-bottom: 4px; }
  .demo-bubble { color: #d7dce6; font: 14px/1.7 -apple-system, 'PingFang SC', sans-serif; background: #151a22; border-radius: 10px; padding: 10px 12px; }
  .demo-msg-actions { display: flex; gap: 6px; padding: 4px 2px 0; }
  .demo-turn { margin: 4px 0 0; }
  .demo-composer { margin-top: 10px; border: 1px solid #23272f; border-radius: 12px; padding: 8px; background: #11151c; }
  .demo-input { width: 100%; box-sizing: border-box; resize: none; border: 0; background: transparent; color: #cfd6e2; font: 13px/1.6 -apple-system, 'PingFang SC', sans-serif; outline: none; }
  .demo-dock-slot { margin-top: 4px; }
  #boot { color: #8b93a5; font: 13px -apple-system, 'PingFang SC', sans-serif; padding: 24px; }
  #boot.error { color: #ff6b6b; white-space: pre-wrap; }
</style>
<script src="/vendor/react.development.js"></script>
<script src="/vendor/react-dom.development.js"></script>
<script>
  // 把 React 的 warning 收进 window.__kbWarnings，浏览器 console 读起来不方便核对
  window.__kbWarnings = [];
  (function () {
    var orig = console.error;
    console.error = function () {
      try {
        window.__kbWarnings.push(Array.prototype.map.call(arguments, String).join(' '));
      } catch (e) {}
      return orig.apply(console, arguments);
    };
  })();
  window.__ModuleLoader__ = { load: function (mod) { window.__KB_MOD = mod; } };
</script>
</head>
<body>
<div id="mount"><div id="boot">加载中…</div></div>
<div id="conv-root"></div>
<div id="overlay-root"></div>
<script src="/client/index.js"></script>
<script>
(function () {
  var boot = document.getElementById('boot');
  try {
    if (!window.__KB_MOD) throw new Error('client/index.js 没有调用 __ModuleLoader__.load');
    var registered = [];
    var fakeCtx = {
      effect: function (fn) { try { var off = fn(); return typeof off === 'function' ? off : function () {}; } catch (e) { console.error(e); return function () {}; } },
      locale: {
        register: function () {},
        bind: function () { return function (key) { return key; }; }
      },
      slots: {
        inject: function (name, fn) { try { fn(); } catch (e) { console.error('inject ' + name, e); } },
        register: function (desc, comp) { registered.push({ desc: desc, comp: comp }); return function () {}; }
      },
      layout: { selectPanel: function () {}, toggleSidebar: function () {} },
      theme: { mode: 'dark' },
      logger: function () { return { debug: function () {} }; }
    };
    var mod = window.__KB_MOD.factory(function (name) {
      if (name === 'react') return window.React;
      if (name === 'react-dom') return window.ReactDOM;
      throw new Error('预览台没有提供模块：' + name);
    });
    mod.apply(fakeCtx);
    var main = registered.filter(function (r) { return r.desc.name === 'main'; })[0];
    if (!main) throw new Error('面板没有注册 main 插槽');
    var sidebar = registered.filter(function (r) { return r.desc.name === 'sidebar.panellist'; })[0];
    boot.removeChild && boot.remove();
    window.__KB_REGISTERED = registered;
    window.__KB_MAIN = main;
    window.__KB_SIDEBAR = sidebar;
    var root = ReactDOM.createRoot(document.getElementById('mount'));
    root.render(React.createElement(main.comp, {}));
    window.__KB_ROOT = root;
    // 真实 GUI 里阅读器挂在 shell.overlay 上；预览台也要挂，否则点引用没反应
    var overlays = registered.filter(function (r) { return r.desc.name === 'shell.overlay'; });
    if (overlays.length) {
      var oroot = ReactDOM.createRoot(document.getElementById('overlay-root'));
      oroot.render(
        React.createElement(
          'div',
          null,
          overlays.map(function (o, i) {
            return React.createElement(o.comp, { key: 'ov' + i, size: undefined, active: false });
          })
        )
      );
      window.__KB_OVERLAY_ROOT = oroot;
    }
    // 对话页三个面（P16-UI）：预览台伪造一个会话页把它们挂上，便于逐个验收。
    var dockSlots = registered.filter(function (r) { return r.desc.name === 'conversation.input.dock'; });
    var actionSlots = registered.filter(function (r) { return r.desc.name === 'conversation.chat.assistant-actions'; });
    var turnSlots = registered.filter(function (r) { return r.desc.name === 'conversation.chat.turnTail'; });
    if (dockSlots.length || actionSlots.length || turnSlots.length) {
      var conv = document.getElementById('conv-root');
      window.__KB_CONV_SLOTS = { dock: dockSlots.length, actions: actionSlots.length, turn: turnSlots.length };
      var convRoot = ReactDOM.createRoot(conv);
      convRoot.render(
        React.createElement(
          'div',
          { className: 'demo-conv' },
          React.createElement('div', { className: 'demo-conv-head' }, '对话页（预览台伪造）'),
          React.createElement(
            'div',
            { className: 'demo-msg' },
            React.createElement('div', { className: 'demo-who' }, 'assistant'),
            React.createElement(
              'div',
              { className: 'demo-bubble' },
              '巴洛克的七音必须先预备再下行解决：低音上出现七音时，先在同声部把它「准备」好，再让它下行二度落到目标音。参 C011 p.49。'
            ),
            React.createElement(
              'div',
              { className: 'demo-msg-actions' },
              actionSlots.map(function (r, i) {
                return React.createElement(r.comp, { key: 'act' + i, sessionId: 'sess_demo', messageId: 'msg_demo' });
              })
            )
          ),
          React.createElement(
            'div',
            { className: 'demo-turn' },
            turnSlots.map(function (r, i) {
              return React.createElement(r.comp, { key: 'turn' + i, sessionId: 'sess_demo', turn: 7 });
            })
          ),
          React.createElement(
            'div',
            { className: 'demo-dock-above' },
            dockSlots.map(function (r, i) {
              return React.createElement(r.comp, { key: 'dock' + i, sessionId: 'sess_demo' });
            })
          ),
          React.createElement(
            'div',
            { className: 'demo-composer' },
            React.createElement('textarea', { className: 'demo-input', placeholder: '给 agent 发消息…', rows: 2 })
          )
        )
      );
      window.__KB_CONV_ROOT = convRoot;
    }
  } catch (e) {
    boot.className = 'error';
    boot.textContent = '预览失败：' + (e && e.stack ? e.stack : e);
  }
})();
</script>
</body>
</html>`;
}

/** 阅读器样张：一页 GitHub 宽度的正文，便于目视检查排版 */
function mdPageHtml(dark) {
  const body = JSON.stringify(NOTE_BODY);
  return `<!doctype html>
<html lang="zh">
<head>
<meta charset="utf-8" />
<title>Markdown 阅读器样张</title>
<link rel="stylesheet" href="/md/common.css" />
<style>
  html, body { margin: 0; background: ${dark ? '#0d1117' : '#ffffff'}; }
  body { padding: 32px 24px 64px; }
  .readme {
    max-width: 860px; width: 100%; box-sizing: border-box; margin: 0 auto;
    --kb-fg: ${dark ? '#e6edf3' : '#1f2328'};
    --kb-fg-2: ${dark ? '#9198a1' : '#59636e'};
    --kb-fg-3: ${dark ? '#6e7681' : '#6e7781'};
    --kb-bg: ${dark ? '#0d1117' : '#ffffff'};
    --kb-bg-1: ${dark ? '#151b23' : '#f6f8fa'};
    --kb-bg-2: ${dark ? '#1f2630' : '#f6f8fa'};
    --kb-bg-3: ${dark ? '#252d38' : '#eef1f4'};
    --kb-border: ${dark ? '#3d444d' : '#d1d9e0'};
    --kb-border-2: ${dark ? '#4b5563' : '#b7bdc4'};
    --kb-brand: ${dark ? '#4493f8' : '#0969da'};
    --kb-code-bg: ${dark ? '#151b23' : '#f6f8fa'};
    --kb-inline-code: ${dark ? 'rgba(101,108,118,0.4)' : 'rgba(129,139,152,0.12)'};
  }
  .readme-hint { max-width: 860px; margin: 0 auto 18px; font: 12px/1.6 ui-monospace, Menlo, monospace; color: ${dark ? '#6e7681' : '#8b949e'}; }
</style>
</head>
<body>
<div class="readme-hint">/md —— 只渲染正文，宽 860px，${dark ? '深色' : '浅色'}；⌘/Ctrl 点击引用可查看 data-cite</div>
<div class="readme"><div class="kb-md" id="out"></div></div>
<script src="/md/markdown.js"></script>
<script>
  var src = ${body};
  document.getElementById('out').innerHTML = KBMarkdown.render(src);
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a.kb-cite');
    if (!a) return;
    e.preventDefault();
    console.log('cite', a.getAttribute('data-cite'));
    a.style.outline = '2px solid #ffb02e';
    setTimeout(function () { a.style.outline = ''; }, 900);
  });
</script>
</body>
</html>`;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');

  if (url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(pageHtml());
  }

  if (url.pathname === '/client/index.js') {
    try {
      const file = await readFile(path.join(ROOT, 'client', 'index.js'));
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(file);
    } catch {
      res.writeHead(404).end('先跑 node scripts/build-client.mjs');
      return;
    }
  }

  // 独立的 Markdown 阅读器样张：直接加载 10-markdown.js + 20-common.css，
  // 用来目视核对「像 GitHub/VSCode 那样的渲染」，不经过面板外壳。
  if (url.pathname === '/md/markdown.js') {
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(await readFile(path.join(ROOT, 'client', 'src', '10-markdown.js')));
  }
  if (url.pathname === '/md/common.css') {
    res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(await readFile(path.join(ROOT, 'client', 'src', '20-common.css')));
  }
  if (url.pathname === '/md') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(mdPageHtml(url.searchParams.get('theme') === 'dark'));
  }

  if (url.pathname.startsWith('/vendor/')) {
    const name = url.pathname.slice('/vendor/'.length);
    const candidates = [path.join(REACT_DIR, 'react', 'umd', name), path.join(REACT_DIR, 'react-dom', 'umd', name)];
    for (const file of candidates) {
      if (fs.existsSync(file)) {
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' });
        return res.end(await readFile(file));
      }
    }
    res.writeHead(404).end(`找不到 ${name}（KB_PREVIEW_REACT=${REACT_DIR}）`);
    return;
  }

  if (url.pathname.startsWith('/api/knowledge-butler')) {
    const sub = url.pathname.slice('/api/knowledge-butler'.length) || '/';
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const raw = await readBody(req);
      req.rawBody = raw;
      req.body = parse(raw);
    }
    try {
      return route(req.method, sub, url.searchParams, req, res);
    } catch (e) {
      return err(res, 500, 'internal', String(e && e.message ? e.message : e));
    }
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`预览台：http://127.0.0.1:${PORT}/   (React: ${REACT_DIR})`);
  console.log(`样例 PDF：${SAMPLE_PDF || '（无，设置 KB_PREVIEW_ORIGINAL）'}`);
});
