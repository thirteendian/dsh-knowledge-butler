#!/usr/bin/env node
/**
 * 把仓库里已有的 md 资料关联到原始 PDF（P17：老语料补关联）。
 *
 * 为什么要这一步：最早导入的是 `partimento_kb/kb/books/*.md`，仓库里没有 PDF，
 * 所以点 `C011 p.49` 这类引用时阅读器打不开。这个脚本按 md 的 frontmatter
 * （slug / source_pdf / pdf_pages / book_pages / page_offset）把 PDF 关联回去。
 *
 * 默认**不复制** PDF：只在 doc 的 meta 里记 `source_path`（仓库外的绝对路径），
 * 42 本原件 1.6GB 留在 partimento_kb/original 原处。要复制进 originals/ 加 --copy。
 *
 * 逐页映射：`kb/index/page_map.csv` 有每本书的 pdf_page ↔ book_page 对照，
 * 分段偏移的书（`pdf 8-18: book = pdf - 7；……`）只能靠它跳页，所以一并读入。
 *
 * 用法：
 *   node scripts/link-originals.mjs --dry-run     # 只打印计划
 *   node scripts/link-originals.mjs               # 真关联（不复制）
 *   node scripts/link-originals.mjs --only C011   # 只处理一本（slug）
 *   node scripts/link-originals.mjs --limit 3     # 先试 3 本
 *   node scripts/link-originals.mjs --copy        # 把 PDF 复制进 originals/
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const HOME = os.homedir();
const ARGS = parseArgs(process.argv.slice(2));

const RUNTIME_DIR = ARGS.runtime || process.env.KB_RUNTIME_DIR || path.join(HOME, '.dsh', 'knowledge-butler');
const KB_ROOT = ARGS['kb-root'] || path.join(HOME, 'Documents', 'Books', 'partimento_kb');
const BOOKS_DIR = ARGS.books || path.join(KB_ROOT, 'kb', 'books');
const PAGE_MAP = ARGS['page-map'] || path.join(KB_ROOT, 'kb', 'index', 'page_map.csv');
const COLLECTION = ARGS.collection || 'baroque';
const STORE = ARGS.store || null;
const ONLY = ARGS.only || null;
const LIMIT = ARGS.limit ? Number(ARGS.limit) : 0;
const COPY = !!ARGS.copy;
const DRY = !!ARGS['dry-run'];

let RT = null;

/* ---------------------------------------------------------------- http */

async function api(method, route, body) {
  // dry-run 仍然读 daemon（列资料用），只是不写。
  if (DRY && method !== 'GET') {
    log(`[dry] ${method} ${route}`);
    return { fake: true, pages: 0, external: !COPY, book_to_pdf_pages: 0 };
  }
  const init = { method, headers: { authorization: `Bearer ${RT.token}` } };
  if (body !== undefined && body !== null) {
    init.body = JSON.stringify(body);
    init.headers['content-type'] = 'application/json';
  }
  const res = await fetch(`http://127.0.0.1:${RT.port}${route}`, init);
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${method} ${route} → HTTP ${res.status}，非 JSON：${text.slice(0, 200)}`);
  }
  if (!res.ok || (json && json.ok === false)) {
    const err = (json && json.error) || {};
    throw new Error(`${err.code || res.status}：${err.message || text.slice(0, 200)}`);
  }
  return json.data !== undefined ? json.data : json;
}

function readRuntime() {
  const file = path.join(RUNTIME_DIR, 'runtime.json');
  if (!fs.existsSync(file)) {
    fail(`找不到 ${file}。先在 DSH 里打开知识管家面板把 daemon 拉起来。`);
  }
  const rt = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!rt || !rt.port || !rt.token) fail(`${file} 缺少 port / token。`);
  return rt;
}

const qs = (obj) => {
  const parts = Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join('&')}` : '';
};

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) out[key] = true;
    else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

/* -------------------------------------------------------------- 解析 */

function splitFrontmatter(text) {
  if (!text.startsWith('---')) return {};
  const end = text.indexOf('\n---', 3);
  if (end < 0) return {};
  const raw = text.slice(3, end).trim();
  const meta = {};
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim().replace(/^['"]|['"]$/g, '');
    if (v) meta[m[1]] = v;
  }
  return meta;
}

/** page_map.csv → { slug: { 书页: PDF页 } } */
function readPageMaps(file) {
  const maps = new Map();
  if (!fs.existsSync(file)) return maps;
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    const cells = splitCsvLine(line);
    if (cells.length < 4) continue;
    const [slug, pdfPage, , bookPage] = cells;
    const pdf = Number(pdfPage);
    const book = Number(bookPage);
    if (!slug || !Number.isFinite(pdf) || pdf <= 0) continue;
    if (!Number.isFinite(book) || book <= 0) continue;
    if (!maps.has(slug)) maps.set(slug, {});
    const table = maps.get(slug);
    // 同一书页只认第一条（CSV 按 PDF 页升序，先出现的是正文起始）。
    if (table[String(book)] === undefined) table[String(book)] = pdf;
  }
  return maps;
}

function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

function bookRange(value) {
  const text = String(value || '').trim();
  const m = text.match(/(\d+)\s*[-–~]\s*(\d+)/);
  if (m) return [Number(m[1]), Number(m[2])];
  const one = text.match(/^(\d+)$/);
  if (one) return [1, Number(one[1])];
  return null;
}

/* ------------------------------------------------------------ actions */

async function listDocs(storeParam) {
  const data = await api('GET', `/collections/${encodeURIComponent(COLLECTION)}/docs${qs({ store: storeParam })}`);
  return data.docs || data.items || [];
}

/* --------------------------------------------------------------- main */

const log = (msg) => process.stdout.write(`${msg}\n`);
const fail = (msg) => {
  process.stderr.write(`✖ ${msg}\n`);
  process.exitCode = 1;
  throw new Error(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  RT = readRuntime();

  const pageMaps = readPageMaps(PAGE_MAP);
  log(`逐页映射：${PAGE_MAP} → ${pageMaps.size} 本`);

  const books = fs
    .readdirSync(BOOKS_DIR)
    .filter((n) => n.toLowerCase().endsWith('.md'))
    .sort()
    .slice(0, LIMIT > 0 ? LIMIT : undefined);

  const docs = await listDocs(STORE);
  const bySlug = new Map();
  for (const doc of docs) {
    const slug = String(doc.slug || '').trim();
    if (slug) bySlug.set(slug, doc);
  }
  log(`仓库里 ${docs.length} 份资料，其中 ${bySlug.size} 份有 slug`);

  let ok = 0;
  let skipped = 0;
  let failed = 0;
  const rows = [];

  for (const name of books) {
    const meta = splitFrontmatter(fs.readFileSync(path.join(BOOKS_DIR, name), 'utf8'));
    const slug = meta.slug || path.basename(name, '.md');
    if (ONLY && slug !== ONLY) continue;

    const doc = bySlug.get(slug);
    if (!doc) {
      skipped += 1;
      rows.push(`  - ${slug.padEnd(34)} 跳过：仓库里没有这份资料`);
      continue;
    }
    const sourcePdf = meta.source_pdf || '';
    const pdfPath = sourcePdf
      ? path.isAbsolute(sourcePdf)
        ? sourcePdf
        : path.join(KB_ROOT, sourcePdf)
      : '';
    if (!pdfPath || !fs.existsSync(pdfPath)) {
      skipped += 1;
      rows.push(`  - ${slug.padEnd(34)} 跳过：找不到 ${sourcePdf || 'source_pdf'}`);
      continue;
    }

    const map = pageMaps.get(slug) || {};
    const body = {
      doc_id: doc.doc_id,
      path: pdfPath,
      copy: COPY,
      page_offset: meta.page_offset || null,
      book_pages: bookRange(meta.book_pages || meta.pdf_pages),
      book_to_pdf: Object.keys(map).length ? map : null,
    };

    try {
      const data = await api(
        'POST',
        `/collections/${encodeURIComponent(COLLECTION)}/attach-pdf${qs({ store: STORE })}`,
        body,
      );
      ok += 1;
      const pages = data.pages || (data.pdf && data.pdf.pages) || 0;
      const mapped = data.book_to_pdf_pages || Object.keys(map).length;
      rows.push(
        `  ✓ ${slug.padEnd(34)} ${String(pages).padStart(4)} 页  逐页映射 ${String(mapped).padStart(4)} 条  ${
          data.external ? '外部引用' : '已复制'
        }`,
      );
    } catch (err) {
      failed += 1;
      rows.push(`  ✖ ${slug.padEnd(34)} ${err.message}`);
    }
    if (!DRY) await sleep(40);
  }

  log('');
  for (const row of rows) log(row);
  log('');
  log(`${DRY ? '[dry-run] ' : ''}完成：成功 ${ok} · 跳过 ${skipped} · 失败 ${failed}`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`✖ ${err && err.message ? err.message : err}\n`);
  process.exitCode = 1;
});
