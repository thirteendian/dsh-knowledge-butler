#!/usr/bin/env node
/**
 * 把已有的 Partimento 资料 / 笔记导入知识管家（计划 §8 M1–M8）。
 *
 * 只读源目录：/Users/yuxuan/Documents/Books/partimento_kb/kb/books（41 本 md）
 *             /Users/yuxuan/Documents/Note/Note/Partimento（笔记 md）
 * 写入：daemon 的 store（默认 ~/KnowledgeButler）里的 sources/ 与 notes/。
 * 原文件一律不动，导入是「复制 + 建索引」。
 *
 * 用法：
 *   node scripts/import.mjs                    # 导入书 + 笔记 + 学习线
 *   node scripts/import.mjs --only books       # 只导书
 *   node scripts/import.mjs --only notes
 *   node scripts/import.mjs --dry-run          # 只打印计划，不发请求
 *   node scripts/import.mjs --limit 3          # 先拿 3 本书试水
 *
 * 前置：butlerd 已在跑（打开 DSH 面板会自动拉起，或 `python3 server/butlerd.py`）。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
const ARGS = parseArgs(process.argv.slice(2));

const RUNTIME_DIR = ARGS.runtime || process.env.KB_RUNTIME_DIR || path.join(HOME, '.dsh', 'knowledge-butler');
const STORE_PATH = ARGS.store || path.join(HOME, 'KnowledgeButler');
const COLLECTION = ARGS.collection || 'baroque';
const BOOKS_DIR = ARGS.books || path.join(HOME, 'Documents', 'Books', 'partimento_kb', 'kb', 'books');
const NOTES_DIR = ARGS.notes || path.join(HOME, 'Documents', 'Note', 'Note', 'Partimento');
const ONLY = ARGS.only || 'all';
const DRY = !!ARGS['dry-run'];

/* ---------------------------------------------------------------- http */

let RT = null;

async function api(method, route, body, headers = {}) {
  if (DRY) {
    log(`[dry] ${method} ${route}${body && typeof body === 'string' ? ` (${body.length}B)` : ''}`);
    return { fake: true };
  }
  const url = `http://127.0.0.1:${RT.port}${route}`;
  const init = {
    method,
    headers: { authorization: `Bearer ${RT.token}`, ...headers },
  };
  if (body !== undefined && body !== null) {
    if (typeof body === 'string' || Buffer.isBuffer(body)) {
      init.body = body;
      if (!headers['content-type'] && !headers['Content-Type']) {
        init.headers['content-type'] = 'application/octet-stream';
      }
    } else {
      init.body = JSON.stringify(body);
      init.headers['content-type'] = 'application/json';
    }
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${method} ${route} → HTTP ${res.status}，非 JSON 响应：${text.slice(0, 200)}`);
  }
  if (!res.ok || (json && json.ok === false)) {
    const err = (json && json.error) || {};
    throw new Error(`${method} ${route} → ${err.code || res.status}：${err.message || text.slice(0, 200)}`);
  }
  return json.data !== undefined ? json.data : json;
}

function readRuntime() {
  const file = path.join(RUNTIME_DIR, 'runtime.json');
  if (!fs.existsSync(file)) {
    fail(`找不到 ${file}。\n先启动 daemon：在 DSH 里打开知识管家面板，或运行\n  python3 server/butlerd.py --runtime-dir ${RUNTIME_DIR}`);
  }
  const rt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!rt || !rt.port || !rt.token) fail(`${file} 缺少 port / token，daemon 可能启动未完成。`);
  return rt;
}

async function waitJob(jobId, label) {
  if (DRY || !jobId) return null;
  const started = Date.now();
  let last = '';
  for (;;) {
    const job = await api('GET', `/jobs/${encodeURIComponent(jobId)}`);
    const state = job.status || job.state || 'unknown';
    const progress = job.progress !== undefined ? ` ${job.progress}%` : '';
    const stage = job.stage ? ` ${job.stage}` : '';
    const line = `${state}${progress}${stage}`;
    if (line !== last) {
      process.stdout.write(`      · ${label}: ${line}\n`);
      last = line;
    }
    if (state === 'done' || state === 'failed' || state === 'error') {
      if (state !== 'done') throw new Error(`${label} 失败：${job.error ? JSON.stringify(job.error) : state}`);
      return job;
    }
    if (Date.now() - started > 30 * 60 * 1000) throw new Error(`${label} 超时（30 分钟）`);
    await sleep(700);
  }
}

/* -------------------------------------------------------------- files */

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const p = path.join(dir, name);
    const st = fs.statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (/\.(md|markdown|txt)$/i.test(name)) out.push(p);
  }
  return out;
}

function firstHeading(body) {
  const m = body.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : null;
}

/** 拆 frontmatter（没有就返回空对象 + 原文） */
function splitFrontmatter(text) {
  if (!text.startsWith('---')) return { meta: {}, body: text };
  const end = text.indexOf('\n---', 3);
  if (end < 0) return { meta: {}, body: text };
  const raw = text.slice(3, end).trim();
  const body = text.slice(end + 4).replace(/^\r?\n/, '');
  const meta = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim().replace(/^['"]|['"]$/g, '');
    if (!v) continue;
    if (/^\[.*\]$/.test(v)) v = v.slice(1, -1).split(',').map((s) => s.trim()).filter(Boolean);
    meta[m[1]] = v;
  }
  return { meta, body };
}

/* ------------------------------------------------------------ actions */

async function ensureStore() {
  log(`仓库：${STORE_PATH}`);
  const inspect = await api('POST', '/stores/inspect', { path: STORE_PATH });
  if (inspect.fake) {
    return { store: { store_id: 'dry', name: 'dry', collections: [] }, collection_id: COLLECTION };
  }

  let store;
  if (inspect.exists && inspect.valid) {
    log(`  已存在（${inspect.store_id}），注册进 registry`);
    store = await api('POST', '/stores/join', { path: STORE_PATH });
  } else if (inspect.exists && !inspect.valid) {
    fail(`${STORE_PATH} 已存在但不是合法 store：请换路径或用 --store 指定。`);
  } else {
    log('  新建');
    store = await api('POST', '/stores/create', { path: STORE_PATH, name: '知识管家', collections: [COLLECTION] });
  }

  const cols = store.collections || [];
  const found = cols.find((c) => (c.collection_id || c.id) === COLLECTION || c.name === COLLECTION);
  if (found) return { store, collection_id: found.collection_id || found.id };
  log(`  collection「${COLLECTION}」不存在，创建`);
  const created = await api('POST', '/collections', { store: store.store_id, name: COLLECTION });
  return { store, collection_id: created.collection_id };
}

async function importBooks(collectionId, storeId) {
  const files = walk(BOOKS_DIR);
  if (!files.length) return log(`  跳过：${BOOKS_DIR} 没有 md`);
  const picked = ARGS.limit ? files.slice(0, Number(ARGS.limit)) : files;
  log(`书：${picked.length} / ${files.length} 个文件 ← ${BOOKS_DIR}`);

  let ok = 0;
  const failed = [];
  for (const [i, file] of picked.entries()) {
    const name = path.basename(file);
    const buf = fs.readFileSync(file);
    const tag = `[${i + 1}/${picked.length}] ${name}`;
    try {
      if (!DRY) log(`  ${tag}  ${(buf.length / 1024).toFixed(0)}KB`);
      const qs = storeId ? `?store=${encodeURIComponent(storeId)}` : '';
      const res = await api('POST', `/collections/${encodeURIComponent(collectionId)}/upload${qs}`, buf, {
        'x-kb-filename': name,
      });
      if (res.duplicate_of) log(`      · 重复，已跳过（duplicate_of=${res.duplicate_of}）`);
      else if (res.job_id) await waitJob(res.job_id, name);
      ok += 1;
    } catch (e) {
      failed.push({ name, error: e.message });
      log(`      ✗ ${e.message}`);
    }
  }
  log(`  书导入完成：${ok} 成功，${failed.length} 失败`);
  for (const f of failed) log(`    - ${f.name}: ${f.error}`);
  return failed.length === 0;
}

async function importNotes(collectionId) {
  // _templates 是模板、_state 是机器状态，都不是笔记正文
  const skip = [`${path.sep}_templates${path.sep}`, `${path.sep}_state${path.sep}`];
  const files = walk(NOTES_DIR).filter((f) => !skip.some((s) => f.includes(s)));
  if (!files.length) return log(`  跳过：${NOTES_DIR} 没有 md`);
  log(`笔记：${files.length} 个文件 ← ${NOTES_DIR}`);

  let ok = 0;
  const failed = [];
  for (const [i, file] of files.entries()) {
    const rel = path.relative(NOTES_DIR, file);
    try {
      const text = fs.readFileSync(file, 'utf8');
      const { meta, body } = splitFrontmatter(text);
      const title = meta.title || firstHeading(body) || path.basename(file, '.md');
      const type = pickType(meta.type || rel);
      const tags = normalizeTags(meta.tags);
      const payload = {
        title: String(title).slice(0, 200),
        body,
        type,
        tags,
        store: STORE_ID || undefined,
        imported_from: rel,
      };
      log(`  [${i + 1}/${files.length}] ${rel}  →  ${title}${DRY ? '' : ''}`);
      const created = await api('POST', `/collections/${encodeURIComponent(collectionId)}/notes`, payload);
      if (created && created.slug && /-imported/.test(created.slug)) log('      · 同名已存在，落成 -imported');
      ok += 1;
    } catch (e) {
      failed.push({ rel, error: e.message });
      log(`      ✗ ${e.message}`);
    }
  }
  log(`  笔记导入完成：${ok} 成功，${failed.length} 失败`);
  for (const f of failed) log(`    - ${f.rel}: ${f.error}`);
  return failed.length === 0;
}

function pickType(hint) {
  const s = String(hint).toLowerCase();
  if (s.includes('session')) return 'session';
  if (s.includes('plan') || s.includes('roadmap')) return 'plan';
  if (s.includes('speculat')) return 'speculation';
  if (s.includes('answer')) return 'answer';
  return 'concept';
}

function normalizeTags(v) {
  if (!v) return [];
  const list = Array.isArray(v) ? v : String(v).split(/[,，\s]+/);
  return list.map((s) => String(s).replace(/^#/, '').trim()).filter(Boolean).slice(0, 12);
}

/** 从 _state/current_state.md 里提炼学习线（能读多少算多少，不强求） */
async function ensureLine(collectionId) {
  const stateFile = path.join(NOTES_DIR, '_state', 'current_state.md');
  if (!fs.existsSync(stateFile)) return log('  跳过：没有 _state/current_state.md');
  const text = fs.readFileSync(stateFile, 'utf8');

  let lines = [];
  try {
    const res = await api('GET', `/collections/${encodeURIComponent(collectionId)}/lines`);
    lines = res.lines || [];
  } catch (e) {
    log(`  读取学习线失败（${e.message}），跳过`);
    return;
  }
  if (lines.length) return log(`  已存在 ${lines.length} 条学习线，跳过创建`);

  const goal = (text.match(/^##?\s*(?:目标|Goal)[:：]?\s*(.+)$/im) || [])[1] || '把 Partimento 的判断方法练到能当场反应';
  const title = 'Partimento 基础';
  log(`  创建学习线「${title}」`);
  await api('POST', `/collections/${encodeURIComponent(collectionId)}/lines`, {
    store: STORE_ID || undefined,
    title,
    goal: goal.trim(),
    status: 'active',
  });
}

/* --------------------------------------------------------------- main */

let STORE_ID = null;

async function main() {
  log(`运行时目录：${RUNTIME_DIR}`);
  RT = DRY ? { port: 0, token: 'dry' } : readRuntime();
  if (!DRY) {
    const health = await api('GET', '/health');
    log(`daemon ${health.version} pid=${health.pid} 状态=${health.daemon_state}${health.degraded && health.degraded.length ? ` 降级=${health.degraded.join(',')}` : ''}`);
    if (!health.has_key) log('  ⚠ 未配置 SILICONFLOW_API_KEY：这次只会建 FTS 索引，向量检索降级（之后可重建）。');
  }

  const { store, collection_id } = await ensureStore();
  STORE_ID = store.store_id;
  log(`store=${store.store_id} collection=${collection_id}（${COLLECTION}）`);

  let okAll = true;
  if (ONLY === 'all' || ONLY === 'books') okAll = (await importBooks(collection_id, STORE_ID)) && okAll;
  if (ONLY === 'all' || ONLY === 'notes') okAll = (await importNotes(collection_id)) && okAll;
  if (ONLY === 'all' || ONLY === 'line') await ensureLine(collection_id);

  log('');
  log(okAll ? '✔ 导入完成。刷新面板即可看到资料/笔记。' : '⚠ 导入完成但有失败项，见上面的 ✗ 行。');
  if (!okAll) process.exitCode = 1;
}

/* -------------------------------------------------------------- utils */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i++;
    }
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(msg) {
  process.stdout.write(`${msg}\n`);
}
function fail(msg) {
  process.stderr.write(`\n✗ ${msg}\n`);
  process.exit(1);
}

main().catch((e) => {
  process.stderr.write(`\n✗ ${e && e.message ? e.message : e}\n`);
  if (e && e.stack && process.env.KB_DEBUG) process.stderr.write(`${e.stack}\n`);
  process.exit(1);
});
