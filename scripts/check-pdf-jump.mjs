#!/usr/bin/env node
/**
 * 实测「打开 PDF + 跳到指定书页」这条链路。
 *
 * 覆盖的是服务端真正被阅读器调用的三个接口：
 *   GET /docs/{id}/pdfinfo?page=N      书页 → PDF 页的换算是否和 page_map.csv 一致
 *   GET /docs/{id}/pdf                 （带 Range）能不能随机跳页取字节
 *   GET /docs/{id}/page.png?n=N&dpi=   逐页模式那张图，书页与 PDF 页头是否对得上
 *   GET /docs/{id}/page.png?n=超大      越界页必须是 404，不能返回别的页
 *
 * 默认走 DSH 的宿主代理（免 token）；也可以直接打 daemon：
 *   node scripts/check-pdf-jump.mjs
 *   node scripts/check-pdf-jump.mjs --base http://127.0.0.1:65226 --token xxx
 *   node scripts/check-pdf-jump.mjs --book partimento_art --book solfeggiare_guide
 *
 * 参数：--base --token --collection --store --kb-root --book（可重复）--limit --quiet
 * 退出码 0 = 全绿。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const ARGS = {};
for (let i = 2; i < process.argv.length; i += 1) {
  const token = process.argv[i];
  if (!token.startsWith('--')) continue;
  const key = token.slice(2);
  if (key === 'quiet') {
    ARGS.quiet = true;
    continue;
  }
  const value = process.argv[i + 1];
  if (value === undefined || value.startsWith('--')) {
    ARGS[key] = true;
    continue;
  }
  i += 1;
  if (key === 'book') ARGS.books = [...(ARGS.books || []), value];
  else ARGS[key] = value;
}

const PROXY_BASE = 'http://127.0.0.1:63296/api/knowledge-butler';
const KB_ROOT = ARGS['kb-root'] || path.join(os.homedir(), 'Documents/Books/partimento_kb');
const COLLECTION = ARGS.collection || 'baroque';
const LIMIT = Number(ARGS.limit || 0);

function runtimeBase() {
  try {
    const file = path.join(os.homedir(), '.dsh/knowledge-butler/runtime.json');
    const rt = JSON.parse(fs.readFileSync(file, 'utf8'));
    return { base: `http://127.0.0.1:${rt.port}`, token: rt.token };
  } catch (err) {
    return null;
  }
}

function connection() {
  if (ARGS.base) {
    const base = String(ARGS.base).replace(/\/+$/, '');
    const rt = runtimeBase();
    // 直接打 daemon 时懒得手抄 token：端口对上就用 runtime.json 里的。
    const token = ARGS.token || (rt && base.endsWith(String(new URL(rt.base).port)) ? rt.token : '');
    return { base, token: token || '' };
  }
  return { base: PROXY_BASE, token: '' };
}

const CONN = connection();
const BASE = CONN.base;
const TOKEN = CONN.token;

let passed = 0;
let failed = 0;
const problems = [];

function ok(name, detail) {
  passed += 1;
  if (!ARGS.quiet) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
}
function bad(name, detail) {
  failed += 1;
  problems.push(`${name}：${detail}`);
  console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ''}`);
}
function check(name, cond, detail) {
  if (cond) ok(name, typeof detail === 'string' ? detail : '');
  else bad(name, typeof detail === 'string' ? detail : JSON.stringify(detail));
}

async function get(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(60000) });
  const buffer = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body: buffer };
}

function parseCsv(text) {
  const rows = [];
  const lines = text.split(/\r?\n/);
  const header = (lines.shift() || '').split(',');
  for (const line of lines) {
    if (!line.trim()) continue;
    const cells = line.split(',');
    const row = {};
    header.forEach((key, i) => {
      row[key.trim()] = (cells[i] || '').trim();
    });
    rows.push(row);
  }
  return rows;
}

function loadPageMap() {
  // 兼容两种仓库布局：旧版 partimento_kb/kb/index/，以及当前 store 的
  // <collection>/catalogue/。传 --kb-root 指到 collection 目录也可以。
  const candidates = [
    path.join(KB_ROOT, 'kb/index/page_map.csv'),
    path.join(KB_ROOT, 'catalogue/page_map.csv'),
    path.join(KB_ROOT, COLLECTION, 'catalogue/page_map.csv'),
  ];
  const csvPath = candidates.find((p) => fs.existsSync(p));
  if (!csvPath) {
    console.error(`找不到 page_map.csv，试过：\n  ${candidates.join('\n  ')}`);
    process.exit(2);
  }
  const map = new Map();
  for (const row of parseCsv(fs.readFileSync(csvPath, 'utf8'))) {
    // 旧布局列名是 book，新 store 的 catalogue 列名是 slug。
    const slug = row.book || row.slug;
    const bookPage = Number(row.book_page);
    const pdfPage = Number(row.pdf_page);
    if (!slug || !bookPage || !pdfPage) continue;
    if (bookPage < 1 || pdfPage < 1) continue;
    if (!map.has(slug)) map.set(slug, new Map());
    map.get(slug).set(bookPage, pdfPage);
  }
  return map;
}

function pickPages(map) {
  const pages = [...map.keys()].sort((a, b) => a - b);
  if (!pages.length) return [];
  const first = pages[0];
  const last = pages[pages.length - 1];
  const middle = pages[Math.floor(pages.length / 2)];
  return [...new Set([first, middle, last])];
}

async function main() {
  const pageMap = loadPageMap();
  const auth = TOKEN ? { authorization: `Bearer ${TOKEN}` } : {};
  const col = encodeURIComponent(COLLECTION);
  const listUrl = `${BASE}/collections/${col}/docs`;
  let docs;
  try {
    const res = await get(listUrl, auth);
    if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
    docs = JSON.parse(res.body.toString('utf8')).data.docs;
  } catch (err) {
    console.error(`取资料列表失败（${listUrl}）：${err && err.message}`);
    process.exit(2);
  }

  const wanted = ARGS.books && ARGS.books.length ? new Set(ARGS.books) : null;
  const targets = docs.filter(
    (doc) => pageMap.has(doc.slug) && (!wanted || wanted.has(doc.slug))
  );
  if (wanted) {
    for (const slug of wanted) {
      if (!targets.some((doc) => doc.slug === slug)) console.log(`  ! 没有可测的资料：${slug}`);
    }
  }
  const list = LIMIT > 0 ? targets.slice(0, LIMIT) : targets;

  console.log(
    `→ PDF 打开/跳页实测：${list.length} 本（${BASE}${TOKEN ? '，Bearer 鉴权' : '，宿主代理'}）`
  );

  for (const doc of list) {
    const map = pageMap.get(doc.slug);
    const pages = pickPages(map);
    const id = encodeURIComponent(doc.doc_id);
    const q = `collection=${col}`;
    console.log(`\n  《${doc.slug}》（${doc.pages} 页，映射 ${map.size} 条）`);

    // 1) pdfinfo 换算
    let infoError = null;
    let reverseProbed = false;
    let reverseError = null;
    for (const bookPage of pages) {
      const expected = map.get(bookPage);
      const res = await get(`${BASE}/docs/${id}/pdfinfo?page=${bookPage}&${q}`, auth);
      if (res.status !== 200) {
        infoError = `pdfinfo HTTP ${res.status}`;
        break;
      }
      const data = JSON.parse(res.body.toString('utf8')).data;
      if (Number(data.pdf_page) !== expected) {
        infoError = `p.${bookPage} 应为 PDF ${expected}，实际 ${data.pdf_page}`;
        break;
      }
      if (data.external) {
        infoError = 'PDF 仍是仓库外引用（external=true），没有搬进 originals/';
        break;
      }
      // 反查：PDF 页 → 书页（P0 新增）。旧版 daemon 没有这个字段就跳过。
      const back = await get(`${BASE}/docs/${id}/pdfinfo?pdf_page=${expected}&${q}`, auth);
      if (back.status === 200) {
        const backData = JSON.parse(back.body.toString('utf8')).data;
        if (Object.prototype.hasOwnProperty.call(backData, 'book_page')) {
          reverseProbed = true;
          if (Number(backData.book_page) !== bookPage) {
            reverseError = `PDF ${expected} 应反查为书 p.${bookPage}，实际 ${backData.book_page}`;
            break;
          }
          const anchorLabels = (backData.anchors || [])
            .filter((a) => Number(a.book_page) === bookPage || Number(a.pdf_page) === expected)
            .map((a) => a.label)
            .filter(Boolean);
          if (anchorLabels.length && !anchorLabels.some((label) => /^Ex\./.test(label))) {
            reverseError = `PDF ${expected} 的锚点里没有 Ex. 标签：${anchorLabels.join(', ')}`;
            break;
          }
        }
      }
    }
    if (infoError) bad(`${doc.slug} pdfinfo 换算`, infoError);
    else ok(`${doc.slug} pdfinfo 换算`, `${pages.map((p) => `p.${p}→PDF ${map.get(p)}`).join('，')}`);
    if (reverseError) bad(`${doc.slug} pdfinfo 反查`, reverseError);
    else if (reverseProbed) ok(`${doc.slug} pdfinfo 反查`, 'PDF 页 → 书页一致');

    // 2) Range 取字节（阅读器靠它随机跳页）
    const pdfRes = await get(`${BASE}/docs/${id}/pdf?${q}`, { ...auth, range: 'bytes=0-1023' });
    check(
      `${doc.slug} pdf Range 206`,
      pdfRes.status === 206 &&
        /^bytes 0-1023\//.test(String(pdfRes.headers.get('content-range') || '')) &&
        pdfRes.body.slice(0, 5).toString('latin1') === '%PDF-',
      `status=${pdfRes.status} range=${pdfRes.headers.get('content-range')} magic=${pdfRes.body
        .slice(0, 5)
        .toString('latin1')}`
    );

    // 3) 逐页模式的位图：书页进、PDF 页出头
    const sample = pages[0];
    const pngRes = await get(`${BASE}/docs/${id}/page.png?n=${sample}&dpi=72&${q}`, auth);
    check(
      `${doc.slug} page.png 对页`,
      pngRes.status === 200 &&
        pngRes.body.slice(0, 4).toString('latin1') === '\x89PNG' &&
        Number(pngRes.headers.get('x-kb-page')) === sample &&
        Number(pngRes.headers.get('x-kb-pdf-page')) === map.get(sample),
      `status=${pngRes.status} x-kb-page=${pngRes.headers.get('x-kb-page')} x-kb-pdf-page=${pngRes.headers.get(
        'x-kb-pdf-page'
      )} magic=${pngRes.body.slice(0, 4).toString('latin1')}`
    );

    // 4) 越界页必须 404，而不是悄悄给一页
    const overflow = Math.max(...map.keys()) + 1000;
    const missRes = await get(`${BASE}/docs/${id}/page.png?n=${overflow}&dpi=72&${q}`, auth);
    check(
      `${doc.slug} 越界页 404`,
      missRes.status === 404,
      `n=${overflow} → HTTP ${missRes.status}`
    );
  }

  console.log(`\n${passed} 项通过，${failed} 项失败`);
  if (failed) {
    console.log('\n失败明细：');
    for (const item of problems) console.log(`  - ${item}`);
  }
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(2);
});
