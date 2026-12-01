#!/usr/bin/env node
/**
 * 宿主层 PDF 跳转测试：假 daemon + 假 Cordis ctx + 真 HTTP 前缀路由。
 *
 * 这个文件只验证宿主侧（index.js + src/host/jumps.js + src/host/retrieval.js）：
 *   - scan 能把「书 p.124 / PDF p.145 / Ex. 6.30」收敛成一条跳转；
 *   - 诊断句（若…说明…）不进入跳转；
 *   - 开关、缓存、force、跨轮累计、daemon 掉线降级、会话内搜索。
 *
 * 用法：node tests/jumps.mjs [--keep]
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KEEP = process.argv.includes('--keep');
const PREFIX = '/api/knowledge-butler';
const SID = 'jump-session';
const SLUG = 'baragwanath_solfeggio_2020';
const TOKEN = 'jump-test-token';
const EVENT_TIME = 1_700_000_002_000;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-jumps-'));
process.env.KB_RUNTIME_DIR = path.join(tmp, 'rt');
process.env.KB_SESSIONS_DIR = path.join(tmp, 'sessions');
fs.mkdirSync(process.env.KB_RUNTIME_DIR, { recursive: true });

/* ------------------------------------------------ 与 index.js 同算法 */

function computeBuildId() {
  const server = path.join(ROOT, 'server');
  const files = [path.join(server, 'butlerd.py'), path.join(server, 'mcp_server.py')];
  for (const dir of ['kb', 'ocr']) {
    try {
      for (const name of fs.readdirSync(path.join(server, dir))) {
        if (name.endsWith('.py')) files.push(path.join(server, dir, name));
      }
    } catch {
      /* 目录可能不在 */
    }
  }
  const digest = crypto.createHash('sha1');
  for (const file of files.sort()) {
    try {
      const st = fs.statSync(file);
      digest.update(path.relative(ROOT, file));
      digest.update('\0');
      digest.update(String(Math.floor(st.mtimeMs / 1000)));
      digest.update('\0');
      digest.update(String(st.size));
    } catch {
      /* 缺文件不参与指纹 */
    }
  }
  return digest.digest('hex').slice(0, 16);
}

const BUILD_ID = computeBuildId();

/* ------------------------------------------------------------ 会话日志 */

const ANSWER =
  '先核对这一页：[[baragwanath_solfeggio_2020#124]]。\n' +
  '跳到：**PDF p.145**（书 p.124），到达后应看到：Ex. 6.30。\n' +
  '若落在 PDF p.124 附近，说明把书页直接当成了 PDF 页。';

function assistantEvent(turn, seq, messageId, text) {
  return {
    type: 'assistant/message',
    seq,
    time: EVENT_TIME + seq,
    data: {
      turn,
      step: 1,
      message: {
        role: 'assistant',
        id: messageId,
        content: [
          { type: 'reasoning', text: '先想一想' },
          { type: 'text', text }
        ]
      }
    }
  };
}

function writeSessionLog() {
  const dir = path.join(process.env.KB_SESSIONS_DIR, '--jump-workspace--', SID);
  fs.mkdirSync(dir, { recursive: true });
  const events = [
    { type: 'session', seq: 1, time: EVENT_TIME, data: {} },
    assistantEvent(1, 2, 'msg-turn-1', ANSWER),
    {
      type: 'tool/call',
      seq: 3,
      time: EVENT_TIME + 3,
      data: { turn: 1, step: 2, name: 'kb_get', input: { slug: SLUG, doc_id: 'd1' } }
    },
    assistantEvent(2, 4, 'msg-turn-2', '跳到：**PDF p.145**（书 p.124），见 [[baragwanath_solfeggio_2020#124]]。'),
    assistantEvent(3, 5, 'msg-turn-3', '跳到：**PDF p.145**（书 p.124）。'),
    // 回归（2026-11-30）：真实回答里显式 slug 是 Markdown 反引号包着的
    // `slug p.N`，而且该轮可能一次检索了多本书、没有可用的 tool/call 唯一 slug。
    assistantEvent(
      4,
      6,
      'msg-turn-4',
      '回看：`baragwanath_solfeggio_2020 p.124`（PDF p.145），到达后应看到 Ex. 6.30。'
    ),
    // 回归（2026-11-30）：回答本身没写页码，但生成时用 kb_jump(recommend:true)
    // 核对过页；只有显式推荐页进入跳转，kb_get 和未带 recommend 的 kb_jump 都不收。
    assistantEvent(5, 7, 'msg-turn-5', '工具已核对，建议回看这一页。'),
    {
      type: 'tool/call',
      seq: 8,
      time: EVENT_TIME + 8,
      data: {
        turn: 5,
        step: 1,
        name: 'kb_jump',
        arguments: JSON.stringify({ slug: SLUG, page: 50, recommend: true })
      }
    },
    {
      type: 'tool/call',
      seq: 9,
      time: EVENT_TIME + 9,
      data: {
        turn: 5,
        step: 2,
        name: 'kb_jump',
        arguments: JSON.stringify({ slug: SLUG, page: 60 })
      }
    },
    {
      type: 'tool/call',
      seq: 10,
      time: EVENT_TIME + 10,
      data: {
        turn: 5,
        step: 3,
        name: 'kb_get',
        arguments: JSON.stringify({ slug: SLUG, page: 70, pages: 1 })
      }
    }
  ];
  const buffer = Buffer.concat(
    events.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`)))
  );
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), buffer);
}

writeSessionLog();

// 跨库重名 slug 的会话：只有一轮、答案里带显式 slug，便于观察「先记一条 → 重扫变歧义 → 清旧」。
const AMB_SID = 'ambiguous-session';
function writeAmbiguousSession() {
  const dir = path.join(process.env.KB_SESSIONS_DIR, '--jump-workspace--', AMB_SID);
  fs.mkdirSync(dir, { recursive: true });
  const events = [
    { type: 'session', seq: 1, time: EVENT_TIME, data: {} },
    assistantEvent(1, 2, 'msg-amb-1', '回到这一页：[[baragwanath_solfeggio_2020#124]]（PDF p.145）。')
  ];
  const buffer = Buffer.concat(
    events.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`)))
  );
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl.zstd'), buffer);
}

writeAmbiguousSession();

/* ------------------------------------------------------------ 假 daemon */

const BASE_INFO = {
  doc_id: 'd1',
  slug: SLUG,
  title: 'Solfeggio',
  pages: 180,
  book_pages: [1, 200],
  spread: false,
  page_offset: { kind: 'offset', delta: -21 },
  book_to_pdf: { 124: 145 },
  anchors: [
    {
      doc_id: 'd1',
      slug: SLUG,
      kind: 'example',
      label: 'Ex. 6.30',
      title: '例 6.30',
      book_page: 124,
      pdf_page: 145
    }
  ]
};

// 第二个库也放一本同名 slug 的书，用来验证「跨库重名不猜、直接报歧义」。
// 默认关闭，只有相应用例开头才打开，避免影响前面「一份资料」的断言。
let extraSlugCollection = false;

function storeCollections() {
  const list = [{ collection_id: 'C1', name: 'C1', docs: 1, notes: 0 }];
  if (extraSlugCollection) list.push({ collection_id: 'C2', name: 'C2', docs: 1, notes: 0 });
  return list;
}

function pdfInfo(url) {
  const page = Number(url.searchParams.get('page'));
  if (Number.isInteger(page) && page > 0) {
    return { ...BASE_INFO, page, pdf_page: page === 124 ? 145 : null };
  }
  return { ...BASE_INFO };
}

let daemon;
let daemonPort;

function envelope(data) {
  return { ok: true, data };
}

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

function reply(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function startDaemon() {
  daemon = http.createServer((req, res) => {
    if ((req.headers.authorization || '') !== `Bearer ${TOKEN}`) {
      return reply(res, 401, fail('unauthorized', 'bad token'));
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;
    if (pathname === '/health') {
      return reply(
        res,
        200,
        envelope({
          build_id: BUILD_ID,
          daemon_state: 'ready',
          degraded: [],
          default_store: 'S1',
          has_key: true,
          stores: [
            {
              store_id: 'S1',
              name: '主库',
              collections: storeCollections()
            }
          ]
        })
      );
    }
    if (pathname === '/stores/S1/collections') {
      return reply(res, 200, envelope({ collections: storeCollections() }));
    }
    if (pathname === '/collections/C1/docs') {
      return reply(
        res,
        200,
        envelope({ docs: [{ doc_id: 'd1', slug: SLUG, title: 'Solfeggio', format: 'pdf', pages: 180, status: 'ready' }] })
      );
    }
    if (pathname === '/collections/C2/docs') {
      return reply(
        res,
        200,
        envelope({ docs: [{ doc_id: 'd2', slug: SLUG, title: 'Solfeggio（另一版）', format: 'pdf', pages: 180, status: 'ready' }] })
      );
    }
    if (pathname === '/collections/C1/lines') {
      return reply(res, 200, envelope({ lines: [] }));
    }
    if (pathname === '/collections/C1/notes') {
      return reply(res, 200, envelope({ notes: [], total: 0 }));
    }
    if (pathname === '/docs/d1/pdfinfo') {
      return reply(res, 200, envelope(pdfInfo(url)));
    }
    if (pathname === '/collections/C1/search') {
      return reply(
        res,
        200,
        envelope({
          results: [
            {
              doc_id: 'd1',
              slug: SLUG,
              title: 'Solfeggio',
              collection: 'C1',
              page: 124,
              pdf_page: 145,
              anchor: 'Ex. 6.30',
              snippet: 'PDF p.145 · Ex. 6.30',
              citation: 'baragwanath_solfeggio_2020 p.124',
              score: 0.91
            }
          ],
          degraded: []
        })
      );
    }
    return reply(res, 404, fail('not_found', `no route ${pathname}`));
  });
  await new Promise((resolve) => daemon.listen(0, '127.0.0.1', resolve));
  daemonPort = daemon.address().port;
  fs.writeFileSync(
    path.join(process.env.KB_RUNTIME_DIR, 'runtime.json'),
    JSON.stringify({ port: daemonPort, token: TOKEN, pid: process.pid })
  );
}

/* ------------------------------------------------------- fake cordis ctx */

const registered = [];
const effects = [];
const hostTools = new Map();
const promptSections = [];

const ctx = {
  webServer: {
    register(desc) {
      registered.push(desc);
      return () => {
        const i = registered.indexOf(desc);
        if (i >= 0) registered.splice(i, 1);
      };
    }
  },
  credentials: {
    async resolve() {
      return undefined;
    },
    async describe() {
      return { configured: false, source: null, writable: true };
    },
    async set() {},
    async unset() {}
  },
  effect(fn) {
    const off = fn();
    effects.push(() => typeof off === 'function' && off());
  },
  get(name) {
    if (name === 'tools') {
      return {
        register(definition) {
          hostTools.set(definition.name, definition);
          return () => hostTools.delete(definition.name);
        }
      };
    }
    if (name === 'systemPrompt') {
      return {
        section(section) {
          promptSections.push(section);
          if (typeof section.text === 'function') {
            const probe = section.text({});
            if (probe && typeof probe.then === 'function') probe.then(() => {}, () => {});
          }
          return () => {
            const i = promptSections.indexOf(section);
            if (i >= 0) promptSections.splice(i, 1);
          };
        }
      };
    }
    if (name === 'sessions') {
      return { get: () => null };
    }
    return undefined;
  },
  logger() {
    return { debug() {} };
  }
};

/* ------------------------------------------------------------ test utils */

function assert(cond, message) {
  if (!cond) throw new Error(message || 'assert failed');
}

let ok = 0;
let bad = 0;

async function check(name, fn) {
  try {
    await fn();
    ok += 1;
    console.log(`ok  ${name}`);
  } catch (err) {
    bad += 1;
    console.error(`FAIL ${name}\n     ${err && err.stack ? err.stack.split('\n')[0] : err}`);
  }
}

let server;
let base;

function request(method, route, body) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, base);
    const init = { method, headers: {} };
    let payload = null;
    if (body !== undefined && body !== null) {
      payload = JSON.stringify(body);
      init.headers['content-type'] = 'application/json';
    }
    const req = http.request(url, init, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          /* 非 JSON 留给调用方 */
        }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function dataOf(res) {
  assert(res.status === 200, `HTTP ${res.status}: ${res.text.slice(0, 300)}`);
  assert(res.json && res.json.ok === true, `信封不是 ok: ${res.text.slice(0, 300)}`);
  return res.json.data;
}

/* ------------------------------------------------------------------ main */

try {
  await startDaemon();
  const mod = await import(path.join(ROOT, 'index.js'));
  mod.apply(ctx);
  assert(registered.length === 1, `注册了 ${registered.length} 条路由`);

  server = http.createServer((req, res) => {
    const desc = registered[0];
    if (!desc) {
      res.writeHead(503).end('plugin disposed');
      return;
    }
    desc.handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  console.log(`\n[jumps] ${base}${PREFIX}  runtime=${process.env.KB_RUNTIME_DIR}`);

  await check('初始 state 带 jumps 灰态 {enabled:true,total:0}', async () => {
    const state = dataOf(await request('GET', `${PREFIX}/session/${SID}/state`));
    assert(state.jumps && state.jumps.enabled === true, `jumps.enabled=${JSON.stringify(state.jumps)}`);
    assert(state.jumps.total === 0, `jumps.total=${state.jumps.total}`);
  });

  await check('scan turn 1：只留一条，书 124 / PDF 145 / Ex. 6.30', async () => {
    const data = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 1 }));
    assert(data.enabled === true, `enabled=${data.enabled}`);
    assert(data.cached === false, `cached=${data.cached}`);
    assert(Array.isArray(data.jumps) && data.jumps.length === 1, `jumps=${JSON.stringify(data.jumps)}`);
    const jump = data.jumps[0];
    assert(jump.book_page === 124, `book_page=${jump.book_page}`);
    assert(jump.pdf_page === 145, `pdf_page=${jump.pdf_page}`);
    assert(jump.anchor === 'Ex. 6.30', `anchor=${jump.anchor}`);
    assert(jump.confidence === 'verified', `confidence=${jump.confidence}`);
    assert(jump.doc_id === 'd1' && jump.slug === SLUG, `doc=${jump.doc_id}/${jump.slug}`);
    assert(jump.quote.includes('跳到'), `quote=${jump.quote}`);
    assert(!jump.quote.includes('说明'), '诊断句混进了跳转');
    assert(!data.jumps.some((item) => item.pdf_page === 12 || item.pdf_page === 124), 'p.12/p.124 误入列');
    assert(data.scanned_at > 0, `scanned_at=${data.scanned_at}`);

    const stored = JSON.parse(fs.readFileSync(path.join(process.env.KB_RUNTIME_DIR, 'session-jumps.json'), 'utf8'));
    const entry = stored.sessions[SID];
    assert(entry && entry.enabled === true, '落盘 enabled 不对');
    assert(entry.turns['1'].jumps.length === 1, `落盘 jumps=${entry.turns['1'].jumps.length}`);
    assert(/^sha1:[0-9a-f]{40}$/.test(entry.turns['1'].answer_sig), 'answer_sig 不是 sha1:hex');
  });

  await check('GET jumps：total=1，turn 升序', async () => {
    const data = dataOf(await request('GET', `${PREFIX}/session/${SID}/jumps`));
    assert(data.enabled === true, `enabled=${data.enabled}`);
    assert(data.total === 1, `total=${data.total}`);
    assert(data.turns.length === 1 && data.turns[0].turn === 1, `turns=${JSON.stringify(data.turns.map((t) => t.turn))}`);
  });

  await check('state 聚合出 jumps.total=1', async () => {
    const state = dataOf(await request('GET', `${PREFIX}/session/${SID}/state`));
    assert(state.jumps.total === 1, `jumps.total=${state.jumps.total}`);
  });

  await check('会话内搜索返回 pdf_page / anchor', async () => {
    const data = dataOf(await request('GET', `${PREFIX}/session/${SID}/search?q=solfeggio&k=8`));
    assert(data.scope.mode === 'all', `scope=${JSON.stringify(data.scope)}`);
    assert(Array.isArray(data.results) && data.results.length === 1, `results=${JSON.stringify(data.results)}`);
    assert(data.results[0].pdf_page === 145, `pdf_page=${data.results[0].pdf_page}`);
    assert(data.results[0].anchor === 'Ex. 6.30', `anchor=${data.results[0].anchor}`);
    assert(data.results[0].collection === 'C1', `collection=${data.results[0].collection}`);
  });

  await check('关闭开关：GET false、scan 空、历史保留', async () => {
    const off = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/settings`, { enabled: false }));
    assert(off.enabled === false, `settings=${JSON.stringify(off)}`);
    const read = dataOf(await request('GET', `${PREFIX}/session/${SID}/jumps/settings`));
    assert(read.enabled === false, `settings GET=${JSON.stringify(read)}`);
    const scan = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 2 }));
    assert(scan.enabled === false && scan.jumps.length === 0, `scan=${JSON.stringify(scan)}`);
    assert(scan.skipped.some((item) => item.reason === 'disabled'), `skipped=${JSON.stringify(scan.skipped)}`);
    const list = dataOf(await request('GET', `${PREFIX}/session/${SID}/jumps`));
    assert(list.enabled === false, `GET jumps enabled=${list.enabled}`);
    assert(list.total === 1, `历史不该丢：total=${list.total}`);
  });

  await check('重新打开 + force 重扫 turn 1', async () => {
    const on = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/settings`, { enabled: true }));
    assert(on.enabled === true, `settings=${JSON.stringify(on)}`);
    const scan = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 1, force: true }));
    assert(scan.jumps.length === 1 && scan.cached === false, `scan=${JSON.stringify(scan)}`);
    const list = dataOf(await request('GET', `${PREFIX}/session/${SID}/jumps`));
    assert(list.total === 1, `total=${list.total}`);
  });

  await check('第二轮同页：跨轮各计一条，total=2', async () => {
    const scan = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 2 }));
    assert(scan.jumps.length === 1, `turn 2 jumps=${scan.jumps.length}`);
    const list = dataOf(await request('GET', `${PREFIX}/session/${SID}/jumps`));
    assert(list.total === 2, `total=${list.total}`);
    assert(list.turns.length === 2 && list.turns[0].turn === 1 && list.turns[1].turn === 2, 'turn 顺序不对');
    const state = dataOf(await request('GET', `${PREFIX}/session/${SID}/state`));
    assert(state.jumps.total === 2, `state total=${state.jumps.total}`);
  });

  await check('同一轮答案未变且非 force：直接返回已存 cached', async () => {
    const scan = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 2 }));
    assert(scan.cached === true, `cached=${scan.cached}`);
    assert(scan.jumps.length === 1, `jumps=${scan.jumps.length}`);
  });

  await check('turn 非法：400 bad_request', async () => {
    const bad1 = await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 'x' });
    assert(bad1.status === 400, `turn='x' HTTP ${bad1.status}`);
    assert(bad1.json && bad1.json.ok === false && bad1.json.error.code === 'bad_request', bad1.text);
    const bad2 = await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 0 });
    assert(bad2.status === 400, `turn=0 HTTP ${bad2.status}`);
  });

  await check('无正文的轮次：skipped no-answer，不写盘', async () => {
    const data = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 99 }));
    assert(data.jumps.length === 0, `jumps=${data.jumps.length}`);
    assert(data.skipped.some((item) => item.reason === 'no-answer'), `skipped=${JSON.stringify(data.skipped)}`);
  });

  await check('回归：反引号内 `slug p.N` + 无工具调用也能归位成一条', async () => {
    const data = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 4, force: true }));
    assert(data.jumps.length === 1, `jumps=${JSON.stringify(data.jumps)}`);
    const jump = data.jumps[0];
    assert(jump.slug === SLUG && jump.doc_id === 'd1', `doc=${jump.doc_id}/${jump.slug}`);
    assert(jump.book_page === 124 && jump.pdf_page === 145, `pages=${jump.book_page}/${jump.pdf_page}`);
    assert(jump.anchor === 'Ex. 6.30', `anchor=${jump.anchor}`);
    assert(data.skipped.length === 0, `skipped=${JSON.stringify(data.skipped)}`);
  });

  await check('回归：表格行 anchor 写在 slug 前，按句内最近 slug 归位', async () => {
    const { extractMentions } = await import(path.join(ROOT, 'src/host/jumps.js'));
    const mentions = extractMentions(
      '先看 `solfeggiare_guide p.1`。\n| Ex. 5.6 完整 gamut | `baragwanath_solfeggio_2020 p.66`（PDF p.87） |'
    );
    const anchor = mentions.find((item) => item.anchor === 'Ex. 5.6');
    assert(anchor, '没抽出 Ex. 5.6 锚点');
    assert(anchor.slug === 'baragwanath_solfeggio_2020', `锚点挂错文档：${anchor.slug}`);
    const samePage = mentions.filter((item) => item.book_page === 66);
    assert(samePage.length > 0, '没抽出书 66');
    assert(
      samePage.every((item) => item.slug === 'baragwanath_solfeggio_2020'),
      `书 66 上有提及挂错文档：${JSON.stringify(samePage.map((item) => item.slug))}`
    );
  });

  await check('回归：只有 kb_jump(recommend:true) 核对的页进入跳转，kb_get 不收', async () => {
    const data = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 5, force: true }));
    assert(data.jumps.length === 1, `jumps=${JSON.stringify(data.jumps)}`);
    const pages = data.jumps.map((item) => item.book_page).sort((a, b) => a - b);
    assert(JSON.stringify(pages) === '[50]', `pages=${JSON.stringify(pages)}`);
    assert(data.jumps.every((item) => item.slug === SLUG && item.confidence === 'verified'), JSON.stringify(data.jumps));
  });

  await check('跨库同 slug：跳过歧义，重扫成空结果会清掉该轮旧跳转', async () => {
    // 先只有一本：正常记下一条。
    const first = dataOf(await request('POST', `${PREFIX}/session/${AMB_SID}/jumps/scan`, { turn: 1 }));
    assert(first.jumps.length === 1, `首次应记 1 条：${JSON.stringify(first.jumps)}`);
    const storedBefore = JSON.parse(fs.readFileSync(path.join(process.env.KB_RUNTIME_DIR, 'session-jumps.json'), 'utf8'));
    assert(storedBefore.sessions[AMB_SID].turns['1'].jumps.length === 1, '首次没有落盘');

    // 第二个库也有同名 slug：不能再静默挑第一本。
    extraSlugCollection = true;
    try {
      const second = dataOf(await request('POST', `${PREFIX}/session/${AMB_SID}/jumps/scan`, { turn: 1, force: true }));
      assert(second.jumps.length === 0, `歧义时不该猜：${JSON.stringify(second.jumps)}`);
      const skip = second.skipped.find((item) => item.reason === 'ambiguous-slug');
      assert(skip, `skipped=${JSON.stringify(second.skipped)}`);
      assert(skip.slug === SLUG, `skip.slug=${skip.slug}`);
      assert(
        Array.isArray(skip.collections) && skip.collections.length === 2 && skip.collections.includes('C2'),
        `skip.collections=${JSON.stringify(skip.collections)}`
      );
      // 重扫出空结果：这一轮的旧跳转必须被删掉，而不是留在列表里让用户点错书。
      const list = dataOf(await request('GET', `${PREFIX}/session/${AMB_SID}/jumps`));
      assert(list.total === 0, `旧跳转没清掉：total=${list.total}`);
      const storedAfter = JSON.parse(fs.readFileSync(path.join(process.env.KB_RUNTIME_DIR, 'session-jumps.json'), 'utf8'));
      assert(
        !storedAfter.sessions[AMB_SID] || !storedAfter.sessions[AMB_SID].turns['1'],
        `盘上还留着第 1 轮：${JSON.stringify(storedAfter.sessions[AMB_SID])}`
      );
      const state = dataOf(await request('GET', `${PREFIX}/session/${AMB_SID}/state`));
      assert(state.jumps.total === 0, `state total=${state.jumps.total}`);
    } finally {
      extraSlugCollection = false;
    }
    return '歧义跳过（2 个库）→ 旧跳转清空';
  });

  await check('daemon 掉线：scan 200 + skipped daemon-down，历史仍可读', async () => {
    await new Promise((resolve) => daemon.close(resolve));
    const scan = dataOf(await request('POST', `${PREFIX}/session/${SID}/jumps/scan`, { turn: 3 }));
    assert(scan.jumps.length === 0, `jumps=${JSON.stringify(scan.jumps)}`);
    assert(scan.skipped.some((item) => item.reason === 'daemon-down'), `skipped=${JSON.stringify(scan.skipped)}`);
    const list = dataOf(await request('GET', `${PREFIX}/session/${SID}/jumps`));
    assert(list.total === 4, `历史不该丢：total=${list.total}`);
  });

  console.log(`\n[jumps] ${ok} passed, ${bad} failed`);
} catch (err) {
  bad += 1;
  console.error(`\n[jumps] fatal: ${err && err.stack ? err.stack : err}`);
} finally {
  while (effects.length) {
    const off = effects.pop();
    try {
      off();
    } catch {
      /* 清理失败不影响结果 */
    }
  }
  if (server) await new Promise((resolve) => server.close(resolve));
  if (daemon) {
    try {
      await new Promise((resolve) => daemon.close(resolve));
    } catch {
      /* 已关闭 */
    }
  }
  if (!KEEP) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* 临时目录删不掉也不影响断言 */
    }
  } else {
    console.log(`[jumps] kept ${tmp}`);
  }
}

if (bad) process.exit(1);
