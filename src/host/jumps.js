// @ts-check
/**
 * 知识管家宿主层：PDF 跳转（session-jumps.json）的存储、识别与校验。
 *
 * 这里只做三件事：
 *   1. createJumps —— 按会话保存「这一轮回答里提到的可跳转页」；
 *   2. extractMentions —— 从回答正文里识别页/锚点提及（含是否值得展示）；
 *   3. resolveMentions —— 借 daemon 的 pdfinfo 把书页/PDF 页/锚点互相校准。
 *
 * 存储与 scope.js 同范式：文件签名缓存 + 原子写 + 只保留最近 200 个会话。
 * 本模块不直接访问 daemon：pdfinfo 由 index.js 以函数注入，便于测试。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const FILE = 'session-jumps.json';
const MAX_SESSIONS = 200;
const MAX_JUMPS_PER_TURN = 8;
const MAX_TOTAL_JUMPS = 100;

/** 推荐语气词：出现即认为这一页值得点（40 字以内）。 */
const TONE = /跳到|跳转|翻到|回看|查看|对照|参见|见|打开|定位/g;
/** 诊断/反例语气：整句都不进入跳转列表。 */
const DIAGNOSTIC = /若|如果|判定|错误|不要|反例/;
/** 显式引用语气（只对 wiki/slug 链接额外放宽）。 */
const CITE = /(?:参见|详见|见)\s*[：:]?\s*$/;

/** 把任意值收成去空白字符串。 */
function text(value) {
  return value == null ? '' : String(value).replace(/\s+/g, ' ').trim();
}

/** 正整数页号，非法返回 null。 */
function pageOf(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** 去重并保序。 */
function unique(values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** 页号合法性：避开 0 页、年份、价格、省略号尾巴。 */
function pageNumber(raw, sentence, start, end) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) return null;
  const after = sentence.slice(end, end + 2);
  if (/^\s*(?:年|元|块|%|％|折)/.test(after)) return null;
  // 省略号后面不是页号（例如「第 3…」）。
  if (/^\s*(?:…|\.{3})/.test(sentence.slice(end))) return null;
  // 1900–2099 更可能是年份；宁可漏掉一本两千页的书，也不要冒出一堆年份跳转。
  if (n >= 1900 && n <= 2099) return null;
  return n;
}

/** 触发句：压空白、最多 120 字。 */
function quoteOf(sentence) {
  const quote = text(sentence);
  return quote.length > 120 ? `${quote.slice(0, 119)}…` : quote;
}

/** 是否在本句里 40 字以内出现推荐语气词。 */
function nearTone(sentence, ref) {
  TONE.lastIndex = 0;
  let match;
  while ((match = TONE.exec(sentence)) !== null) {
    const before = match.index >= ref.end ? match.index - ref.end : ref.start >= match.index + match[0].length ? ref.start - (match.index + match[0].length) : 0;
    if (before <= 40) return true;
    if (match.index > ref.end + 40) break;
  }
  return false;
}

/** wiki/slug 页面前是否紧跟着「见/参见/详见」。 */
function citedBefore(sentence, ref) {
  return CITE.test(sentence.slice(Math.max(0, ref.start - 12), ref.start));
}

/** 段落按空行切；句内按换行和中文/英文句末切。 */
function paragraphs(textValue) {
  return String(textValue || '').split(/\n[ \t]*\n/);
}

function sentences(paragraph) {
  const out = [];
  for (const line of String(paragraph).split(/\n/)) {
    const pieces = line.match(/[^。！？!?]+[。！？!?]?/g) || [];
    for (const piece of pieces) {
      const sentence = piece.trim();
      if (sentence) out.push(sentence);
    }
  }
  return out;
}

/** 在一句里找出所有「页/锚点」引用。 */
function scanSentence(sentence) {
  const refs = [];
  const claimed = [];
  const take = (ref) => {
    refs.push(ref);
    claimed.push([ref.start, ref.end]);
  };
  const overlaps = (start, end) => claimed.some(([a, b]) => start < b && end > a);

  // PDF p.N / PDF 第 N 页
  for (const match of sentence.matchAll(/PDF\s*(?:第\s*(\d{1,4})\s*页|[pP]\.?\s*(\d{1,4}))/g)) {
    const page = pageNumber(match[1] || match[2], sentence, match.index, match.index + match[0].length);
    if (!page) continue;
    take({
      kind: 'pdf',
      pdf_page: page,
      start: match.index,
      end: match.index + match[0].length,
      explicitSlug: ''
    });
  }

  // [[slug#pN]] / [[slug#N]]
  for (const match of sentence.matchAll(/\[\[([^\]\n#]{1,200})#(?:[pP]\.?)?(\d{1,4})\]\]/g)) {
    const slug = text(match[1]);
    const page = pageNumber(match[2], sentence, match.index, match.index + match[0].length);
    if (!slug || !page) continue;
    take({
      kind: 'wiki',
      slug,
      book_page: page,
      start: match.index,
      end: match.index + match[0].length,
      explicitSlug: slug
    });
  }

  // slug p.N —— 只在前一个字符是边界时匹配，避免把路径、URL 当书页。
  for (const match of sentence.matchAll(/(?:^|[\s(（[【，,;；、:：*`|>])([A-Za-z0-9][A-Za-z0-9_.-]{0,63})`?[ \t]*[,，]?[ \t]*(?:书[ \t]*)?[pP]\.?[ \t]*(\d{1,4})(?![\d.])/g)) {
    if (overlaps(match.index, match.index + match[0].length)) continue;
    const slug = match[1];
    if (/^(?:pdf|ex|pdfinfo)$/i.test(slug)) continue;
    const page = pageNumber(match[2], sentence, match.index, match.index + match[0].length);
    if (!page) continue;
    take({
      kind: 'slug',
      slug,
      book_page: page,
      start: match.index,
      end: match.index + match[0].length,
      explicitSlug: slug
    });
  }

  // 书 p.N
  for (const match of sentence.matchAll(/书\s*[pP]\.?\s*(\d{1,4})(?![\d.])/g)) {
    if (overlaps(match.index, match.index + match[0].length)) continue;
    const page = pageNumber(match[1], sentence, match.index, match.index + match[0].length);
    if (!page) continue;
    take({
      kind: 'book',
      book_page: page,
      start: match.index,
      end: match.index + match[0].length,
      explicitSlug: ''
    });
  }

  // 第 N 页（排在 PDF 第 N 页之后，靠重叠检测让给 PDF）
  for (const match of sentence.matchAll(/(?:^|[^A-Za-z])第\s*(\d{1,4})\s*页/g)) {
    if (overlaps(match.index, match.index + match[0].length)) continue;
    const page = pageNumber(match[1], sentence, match.index, match.index + match[0].length);
    if (!page) continue;
    take({
      kind: 'book',
      book_page: page,
      start: match.index,
      end: match.index + match[0].length,
      explicitSlug: ''
    });
  }

  // Ex. 6.30 / 例 6.30（锚点本身就是推荐语气）
  for (const match of sentence.matchAll(/(?:Ex\.|例)\s*(\d+(?:\.\d+)*)/gi)) {
    if (overlaps(match.index, match.index + match[0].length)) continue;
    const label = text(match[0]);
    if (!/\d/.test(label)) continue;
    take({
      kind: 'anchor',
      anchor: /^例/.test(label) ? label : `Ex. ${match[1]}`,
      start: match.index,
      end: match.index + match[0].length,
      explicitSlug: ''
    });
  }

  return refs;
}

/** 句中离某个位置最近的引用。 */
function nearest(refs, at) {
  let best = null;
  let bestDistance = Infinity;
  for (const ref of refs) {
    const distance = Math.min(Math.abs(ref.start - at), Math.abs(ref.end - at));
    if (distance < bestDistance) {
      bestDistance = distance;
      best = ref;
    }
  }
  return best;
}

/** 同一句里书页与 PDF 页互相补全，作为「同段页/PDF 页」的线索。 */
function pairPages(refs) {
  const books = refs.filter((ref) => pageOf(ref.book_page));
  const pdfs = refs.filter((ref) => pageOf(ref.pdf_page));
  for (const ref of refs) {
    if (ref.kind === 'pdf' || ref.kind === 'anchor') {
      if (!pageOf(ref.book_page) && books.length) {
        const book = nearest(books, ref.start);
        if (book) ref.book_page = book.book_page;
      }
    }
    if (ref.kind !== 'pdf') {
      if (!pageOf(ref.pdf_page) && pdfs.length) {
        const pdf = nearest(pdfs, ref.start);
        if (pdf) ref.pdf_page = pdf.pdf_page;
      }
    }
    if (ref.kind === 'anchor' && !pageOf(ref.book_page) && books.length) {
      const book = nearest(books, ref.start);
      if (book) ref.book_page = book.book_page;
    }
  }
}

/**
 * 从一段回答正文里识别页/锚点提及。
 *
 * 返回的每一条都带 recommended；resolveMentions 会丢掉 recommended === false 的，
 * 但保留它们是为了「全文唯一 slug」的兜底判断。
 *
 * @param {string} input
 * @returns {Array<{slug?: string, book_page?: number, pdf_page?: number, anchor?: string, quote: string, recommended: boolean}>}
 */
export function extractMentions(input) {
  const out = [];
  for (const paragraph of paragraphs(input)) {
    // 前置 slug 只在本段内延续，避免上一段的书名被带进下一段的「第 N 页」。
    let lastSlug = '';
    for (const sentence of sentences(paragraph)) {
      // 诊断句整句不进入跳转，也不污染 lastSlug。
      if (DIAGNOSTIC.test(sentence)) continue;
      const refs = scanSentence(sentence);
      if (!refs.length) continue;
      refs.sort((a, b) => a.start - b.start);
      // 同一句里显式写出文档名时，优先按「句内最近的显式 slug」归位：
      // 表格行常常是「Ex. 5.6 … | `baragwanath… p.66`」，锚点写在 slug 前面，
      // 只按出现顺序继承上一句的 slug 会把锚点挂到上一行的书上。
      const explicitRefs = refs.filter((ref) => ref.explicitSlug);
      const nearestSlug = (ref) => {
        let best = '';
        let bestDistance = Infinity;
        for (const explicit of explicitRefs) {
          const distance = Math.min(Math.abs(explicit.start - ref.end), Math.abs(ref.start - explicit.end));
          if (distance < bestDistance) {
            bestDistance = distance;
            best = explicit.explicitSlug;
          }
        }
        return bestDistance <= 80 ? best : '';
      };
      for (const ref of refs) {
        if (ref.explicitSlug) {
          lastSlug = ref.explicitSlug;
          ref.slug = ref.explicitSlug;
        } else if (!ref.slug) {
          ref.slug = nearestSlug(ref) || lastSlug;
        }
      }
      pairPages(refs);
      for (const ref of refs) {
        const recommended = ref.kind === 'pdf' || ref.kind === 'anchor' ? true : nearTone(sentence, ref) || ((ref.kind === 'wiki' || ref.kind === 'slug') && citedBefore(sentence, ref));
        out.push({
          slug: ref.slug || undefined,
          book_page: pageOf(ref.book_page) || undefined,
          pdf_page: pageOf(ref.pdf_page) || undefined,
          anchor: ref.anchor || undefined,
          quote: quoteOf(sentence),
          recommended
        });
      }
    }
  }
  return out;
}

/** 回答签名：用来判断同一轮答案是否变过。 */
export function answerSignature(input) {
  return `sha1:${crypto.createHash('sha1').update(String(input || '')).digest('hex')}`;
}

/** 兼容旧命名：同一轮回答的签名。 */
export const turnSignature = answerSignature;

/** 锚点只比数字部分：Ex. 6.30 / 例 6.30 / Ex. 6.30. 都算 6.30。 */
function anchorKey(value) {
  const match = /(\d+(?:\.\d+)*)\s*$/.exec(text(value));
  return match ? match[1] : '';
}

/** pdfinfo 里的书页范围：[起始, 结束]。 */
function bookRange(info) {
  const range = info && info.book_pages;
  if (Array.isArray(range) && range.length >= 2) {
    const start = pageOf(range[0]);
    const end = pageOf(range[1]);
    if (start && end) return [start, end];
  }
  if (typeof range === 'number' && range > 0) return [1, range];
  const pages = pageOf(info && info.pages);
  return pages ? [1, pages] : null;
}

/** 用 book_to_pdf / page_offset 把书页正推到 PDF 页。 */
function mappedPdf(info, book) {
  const map = info && info.book_to_pdf;
  if (map && typeof map === 'object' && map[book] != null) {
    const page = pageOf(map[book]);
    if (page) return page;
  }
  const offset = info && info.page_offset;
  if (!offset || typeof offset !== 'object') return null;
  const kind = offset.kind;
  const delta = Number(offset.delta);
  if (kind === 'same') return book;
  if (kind === 'offset' && Number.isFinite(delta)) {
    const page = book - delta;
    return page > 0 ? page : null;
  }
  if (kind === 'spread') return Math.ceil(book / 2);
  return null;
}

/** 用 book_to_pdf / page_offset 反推 PDF 页对应的书页；多解或不确定返回 null。 */
export function reverseBookPage(info, pdfPage) {
  const pdf = pageOf(pdfPage);
  if (!pdf) return null;
  const range = bookRange(info);
  const within = (book) => !range || (book >= range[0] && book <= range[1]);

  const map = info && info.book_to_pdf;
  if (map && typeof map === 'object') {
    const found = [];
    for (const [book, page] of Object.entries(map)) {
      if (pageOf(page) === pdf && within(pageOf(book))) found.push(pageOf(book));
    }
    const matches = unique(found.filter(Boolean));
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
  }

  const offset = info && info.page_offset;
  if (!offset || typeof offset !== 'object') return null;
  const kind = offset.kind;
  const delta = Number(offset.delta);
  const candidates = [];
  if (kind === 'same') candidates.push(pdf);
  else if (kind === 'offset' && Number.isFinite(delta)) candidates.push(pdf + delta);
  else if (kind === 'spread') candidates.push(pdf * 2 - 1, pdf * 2);
  else return null;

  const ok = unique(candidates.filter((book) => book > 0 && within(book) && mappedPdf(info, book) === pdf));
  return ok.length === 1 ? ok[0] : null;
}

/** 在 anchors 里按数字后缀精确匹配。 */
function anchorMatches(info, mention) {
  const key = anchorKey(mention.anchor);
  const anchors = Array.isArray(info && info.anchors) ? info.anchors : [];
  let matches = anchors.filter((anchor) => anchorKey(anchor && anchor.label) === key);
  if (matches.length > 1 && pageOf(mention.book_page)) {
    const narrowed = matches.filter((anchor) => pageOf(anchor.book_page) === pageOf(mention.book_page));
    if (narrowed.length) matches = narrowed;
  }
  if (matches.length > 1 && pageOf(mention.pdf_page)) {
    const narrowed = matches.filter((anchor) => pageOf(anchor.pdf_page) === pageOf(mention.pdf_page));
    if (narrowed.length) matches = narrowed;
  }
  return matches;
}

/**
 * 把识别出的提及校准成最终跳转条目。
 *
 * @param {Array<object>} mentions extractMentions 的返回值
 * @param {{docsBySlug?: Map<string,object>|object, toolSlugs?: string[], pdfInfo?: (slug: string, opts?: {page?: number, pdfPage?: number}) => Promise<object|null>}} options
 * @returns {Promise<{jumps: Array<object>, skipped: Array<object>}>}
 */
export async function resolveMentions(mentions, options = {}) {
  const list = Array.isArray(mentions) ? mentions.filter((item) => item && typeof item === 'object') : [];
  const docsBySlug = options.docsBySlug instanceof Map ? options.docsBySlug : new Map(Object.entries(options.docsBySlug || {}));
  const toolSlugs = unique((Array.isArray(options.toolSlugs) ? options.toolSlugs : []).map(text).filter(Boolean));
  const pdfInfo = typeof options.pdfInfo === 'function' ? options.pdfInfo : null;
  const jumps = [];
  const skipped = [];
  const skipKeys = new Set();
  const seen = new Set();

  const pushSkip = (reason, extra = {}) => {
    const key = `${reason}|${extra.slug || ''}|${extra.anchor || ''}|${extra.book_page || ''}`;
    if (skipKeys.has(key)) return;
    skipKeys.add(key);
    skipped.push({ reason, ...extra });
  };

  if (!pdfInfo) {
    for (const mention of list) {
      if (mention.recommended !== false) pushSkip('pdfinfo-unavailable', { slug: text(mention.slug) || undefined });
    }
    return { jumps, skipped };
  }

  const wanted = list.filter(
    (mention) =>
      mention.recommended !== false &&
      (pageOf(mention.book_page) || pageOf(mention.pdf_page) || text(mention.anchor))
  );
  if (!wanted.length) return { jumps, skipped };

  const allSlugs = unique(list.map((mention) => text(mention.slug)).filter(Boolean));

  const resolveDoc = (mention) => {
    const explicit = text(mention.slug);
    if (explicit) {
      const doc = docsBySlug.get(explicit);
      if (doc && doc.ambiguous_slug) {
        pushSkip('ambiguous-slug', { slug: explicit, collections: (doc.matches || []).map((item) => item.collection).filter(Boolean) });
        return null;
      }
      if (doc) return doc;
      pushSkip('doc-not-found', { slug: explicit });
      return null;
    }
    if (allSlugs.length === 1) {
      const doc = docsBySlug.get(allSlugs[0]);
      if (doc && doc.ambiguous_slug) {
        pushSkip('ambiguous-slug', { slug: allSlugs[0] });
        return null;
      }
      if (doc) return doc;
      pushSkip('doc-not-found', { slug: allSlugs[0] });
      return null;
    }
    if (toolSlugs.length === 1) {
      const doc = docsBySlug.get(toolSlugs[0]);
      if (doc && doc.ambiguous_slug) {
        pushSkip('ambiguous-slug', { slug: toolSlugs[0] });
        return null;
      }
      if (doc) return doc;
      pushSkip('doc-not-found', { slug: toolSlugs[0] });
      return null;
    }
    pushSkip('doc-ambiguous');
    return null;
  };

  for (const mention of wanted) {
    const doc = resolveDoc(mention);
    if (!doc) continue;
    const slug = text(doc.slug) || text(mention.slug);

    const base = await pdfInfo(slug, {});
    if (!base) {
      pushSkip('pdfinfo-failed', { slug });
      continue;
    }

    let book = pageOf(mention.book_page);
    let pdf = pageOf(mention.pdf_page);
    let anchor = '';
    let confidence = 'verified';
    const range = bookRange(base);

    if (!book && !pdf && text(mention.anchor)) {
      const matches = anchorMatches(base, mention);
      if (!matches.length) {
        pushSkip('anchor-not-found', { anchor: text(mention.anchor) });
        continue;
      }
      if (matches.length > 1) {
        pushSkip('anchor-ambiguous', { anchor: text(mention.anchor) });
        continue;
      }
      const found = matches[0];
      anchor = text(found.label) || text(mention.anchor);
      book = pageOf(found.book_page);
      pdf = pageOf(found.pdf_page);
      if (!book && !pdf) {
        pushSkip('anchor-no-page', { anchor });
        continue;
      }
      if (!book) confidence = 'pdf-only';
    } else if (book) {
      if (range && (book < range[0] || book > range[1])) {
        pushSkip('page-out-of-range', { book_page: book, page_range: range });
        continue;
      }
      const pageInfo = await pdfInfo(slug, { page: book });
      const mapped = pageOf(pageInfo && pageInfo.pdf_page) || mappedPdf(base, book);
      if (!mapped) {
        pushSkip('pdf-unavailable', { book_page: book });
        continue;
      }
      if (pdf && pdf !== mapped) confidence = 'conflict';
      pdf = mapped;
    } else if (pdf) {
      const reverse = await pdfInfo(slug, { pdfPage: pdf });
      const found = pageOf(reverse && reverse.book_page);
      if (found && (!range || (found >= range[0] && found <= range[1]))) {
        book = found;
        const forward = pageOf(reverse && reverse.pdf_page) || mappedPdf(base, book);
        if (forward && forward !== pdf) confidence = 'conflict';
        pdf = forward || pdf;
      } else {
        book = null;
        confidence = 'pdf-only';
      }
    }

    if (!book && !pdf) {
      pushSkip('page-unavailable', { slug });
      continue;
    }

    // 书页能定位时，再取一次规范映射与锚点：回答里给的 PDF 页若和映射不一致，
    // 以 daemon 的映射为准（confidence=conflict，但不展示矛盾）。
    if (book) {
      const canonical = await pdfInfo(slug, { page: book });
      if (canonical) {
        const mapped = pageOf(canonical.pdf_page);
        if (mapped) {
          if (pdf && pdf !== mapped) confidence = 'conflict';
          pdf = mapped;
        }
        const anchors = Array.isArray(canonical.anchors) ? canonical.anchors : [];
        const first = anchors.find((item) => pageOf(item && item.book_page) === book);
        if (first && text(first.label)) anchor = text(first.label);
      }
    }

    const dedupeKey = `${doc.doc_id || slug}|${book != null ? `b:${book}` : `p:${pdf}`}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    jumps.push({
      doc_id: text(doc.doc_id),
      slug,
      title: text(doc.title) || text(base.title) || slug,
      collection: text(doc.collection) || text(base.collection) || '',
      book_page: book ?? null,
      pdf_page: pdf ?? null,
      anchor: anchor || null,
      quote: quoteOf(mention.quote || ''),
      confidence,
      at: Date.now()
    });
    if (jumps.length >= MAX_JUMPS_PER_TURN) break;
  }

  return { jumps, skipped };
}

/** 文件签名：mtime+size，够用来判断外部有没有改过。 */
function signature(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'missing';
  }
}

/** 深拷贝，避免调用方直接改缓存。 */
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * 打开会话跳转存储。
 *
 * @param {string} runtimeDir
 * @param {{debug?: Function}|null} log
 */
export function createJumps(runtimeDir, log) {
  const file = path.join(runtimeDir, FILE);
  let cache = null;
  let cacheSignature = '';

  const note = (event, detail) => {
    if (log && typeof log.debug === 'function') {
      try {
        log.debug(event, detail);
      } catch {
        /* 日志失败不影响功能 */
      }
    }
  };

  const defaults = () => ({ enabled: true, updated: 0, turns: {} });

  const load = () => {
    const sig = signature(file);
    if (cache && cacheSignature === sig) return cache;
    let data = { sessions: {} };
    if (sig !== 'missing') {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.sessions && typeof parsed.sessions === 'object') {
          data = { sessions: parsed.sessions };
        }
      } catch (error) {
        note('jumps-load-failed', { message: String(error && error.message) });
      }
    }
    cache = data;
    cacheSignature = sig;
    return data;
  };

  const persist = (data) => {
    fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (error) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
      throw error;
    }
    cache = data;
    cacheSignature = signature(file);
  };

  const normalizeEntry = (raw) => {
    const source = raw && typeof raw === 'object' ? raw : {};
    const entry = {
      enabled: source.enabled !== false,
      updated: Number.isFinite(Number(source.updated)) ? Number(source.updated) : 0,
      turns: {}
    };
    const turns = source.turns && typeof source.turns === 'object' ? source.turns : {};
    for (const [key, value] of Object.entries(turns)) {
      const turn = Number(key);
      if (!Number.isInteger(turn) || turn <= 0 || !value || typeof value !== 'object') continue;
      const jumps = Array.isArray(value.jumps) ? value.jumps.filter((item) => item && typeof item === 'object').slice(0, MAX_JUMPS_PER_TURN) : [];
      entry.turns[turn] = {
        jumps: clone(jumps),
        answer_sig: typeof value.answer_sig === 'string' ? value.answer_sig : '',
        scanned_at: Number.isFinite(Number(value.scanned_at)) ? Number(value.scanned_at) : 0
      };
    }
    return entry;
  };

  const ensureEntry = (data, sid) => {
    if (!data.sessions[sid]) data.sessions[sid] = defaults();
    return data.sessions[sid];
  };

  /** 只保留最近更新的 MAX_SESSIONS 个会话；正在写的那个永不淘汰。 */
  const prune = (data, keepSid) => {
    const sessions = Object.entries(data.sessions);
    if (sessions.length <= MAX_SESSIONS) return;
    sessions.sort((a, b) => (Number(a[1] && a[1].updated) || 0) - (Number(b[1] && b[1].updated) || 0));
    for (const [id] of sessions.slice(0, sessions.length - MAX_SESSIONS)) {
      if (id !== keepSid) delete data.sessions[id];
    }
  };

  const read = (sid) => {
    const data = load();
    const raw = sid != null ? data.sessions[String(sid)] : null;
    return clone(normalizeEntry(raw));
  };

  const write = (sid, next) => {
    const data = load();
    const entry = normalizeEntry(next);
    entry.updated = Date.now();
    data.sessions[String(sid)] = entry;
    prune(data, String(sid));

    persist(data);
    note('jumps-write', { sid, turns: Object.keys(entry.turns).length, enabled: entry.enabled });
    return clone(entry);
  };

  const settings = (sid) => {
    const entry = read(sid);
    return { enabled: entry.enabled };
  };

  const setEnabled = (sid, enabled) => {
    const data = load();
    const entry = normalizeEntry(ensureEntry(data, String(sid)));
    entry.enabled = Boolean(enabled);
    entry.updated = Date.now();
    data.sessions[String(sid)] = entry;
    prune(data, String(sid));
    persist(data);
    note('jumps-settings', { sid, enabled: entry.enabled });
    return { enabled: entry.enabled };
  };

  const list = (sid) => {
    const entry = read(sid);
    return Object.keys(entry.turns)
      .map(Number)
      .filter((turn) => Number.isInteger(turn) && turn > 0)
      .sort((a, b) => a - b)
      .map((turn) => ({
        turn,
        jumps: entry.turns[turn].jumps,
        scanned_at: entry.turns[turn].scanned_at
      }));
  };

  const total = (sid) => {
    let remaining = MAX_TOTAL_JUMPS;
    let count = 0;
    for (const row of list(sid)) {
      const take = Math.min(row.jumps.length, remaining);
      count += take;
      remaining -= take;
      if (!remaining) break;
    }
    return count;
  };

  return { read, write, settings, setEnabled, total, list, file };
}
