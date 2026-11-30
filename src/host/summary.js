/**
 * 把「一条 assistant 回答」整理成一份**可存的笔记草稿**。
 *
 * 为什么要单独的模块：之前对话页的「存成笔记」只是把整条回答原样塞进正文，
 * 存进去的是一段对话抄本，不是笔记。这里做确定性抽取（不用 LLM、不联网、
 * 结果可复现），产出「结论 + 要点 + 引用」三段式子，用户保存前还能改。
 *
 * 设计约束：
 *   - 纯函数，同步，可单测；
 *   - 抽不出来也不编：宁可真接返回原文摘要，并在 body 里说明；
 *   - 引用一律照抄原文里的 `slug p.N` / `[[slug#pN]]`，不新造页码。
 */

/** 结论/总结类信号词：命中的段落优先当「结论」。 */
const CONCLUSION_HINTS = [
  '结论',
  '综上',
  '总结',
  '总之',
  '因此',
  '所以',
  '核心',
  '要点是',
  '答案是',
  '归根到底',
  '简言之',
  '一句话',
];

/** 一段话最多抽几句、正文总长上限（笔记不是摘抄，宁可短）。 */
const MAX_CONCLUSION_SENTENCES = 3;
const MAX_POINTS = 6;
const TITLE_MAX = 60;
const MAX_SENTENCE_CHARS = 180;
const MAX_BODY_CHARS = 1600;

const FENCE = /```[\s\S]*?```/g;
const INLINE_CODE = /`[^`\n]*`/g;
const WIKI_CITE = /\[\[[^\]\n]{1,200}\]\]/g;
const PAGE_CITE = /(?:^|[\s(（[，,;；、])([A-Za-z0-9][A-Za-z0-9_.-]{0,63})\s+p\.(\d{1,4})(?!\d)/g;

function squeeze(value) {
  return String(value == null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

/** 一句话是不是「有信息量」：太短、纯标点、纯列表符号都不要。 */
function meaningful(sentence) {
  const s = squeeze(sentence);
  if (s.length < 8) return false;
  return /[\u4e00-\u9fa5A-Za-z]/.test(s);
}

function clip(value, max) {
  const s = squeeze(value);
  if (s.length <= max) return s;
  // 不切断引用：截断前把半截 [[...]] 去掉。
  return `${s.slice(0, max).replace(/\[\[[^\]]*$/, '').trim()}…`;
}

const CLAUSE_BREAK = /[，,；;、]/;
const TITLE_LEAD = /[：:]/;
const TRAIL_PUNCT = /[。；，、：:;,]+$/;

function trimPunct(value) {
  return String(value).replace(TRAIL_PUNCT, '').trim();
}

function clipTitle(value, max) {
  const s = squeeze(value);
  if (s.length <= max) return s;
  const window = s.slice(0, max).replace(/\[\[[^\]]*$/, '');
  // 「结论：解释……」：冒号前就是标题本身，后面是展开。
  const lead = window.search(TITLE_LEAD);
  if (lead >= 4) return `${trimPunct(window.slice(0, lead))}…`;
  // 否则切在最后一句读标点处，别把半句留在标题里。
  let cut = -1;
  for (let i = window.length - 1; i >= 8; i -= 1) {
    if (CLAUSE_BREAK.test(window[i])) {
      cut = i;
      break;
    }
  }
  const head = cut > 0 ? trimPunct(window.slice(0, cut)) : window.trim();
  return `${head}…`;
}

/** 按中英文句末切句；引用 `[[C011#p49]]` 里的点不是句号。 */
function sentences(text) {
  const value = squeeze(text);
  if (!value) return [];
  const out = [];
  let buffer = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    buffer += ch;
    if (ch === '。' || ch === '！' || ch === '？' || ch === '；') {
      out.push(buffer);
      buffer = '';
      continue;
    }
    if (ch === '.' && !/[A-Za-z0-9]/.test(value[i + 1] || '')) {
      out.push(buffer);
      buffer = '';
      continue;
    }
    if (ch === '\n') {
      out.push(buffer);
      buffer = '';
    }
  }
  if (buffer) out.push(buffer);
  return out.map(squeeze).filter(Boolean);
}

/** 把正文切成块：标题 / 列表项 / 段落。代码块先整段摘掉（不往笔记里抄代码）。 */
function blocksOf(raw) {
  const text = squeeze(String(raw || '').replace(FENCE, '\n'));
  const lines = text.split('\n');
  const blocks = [];
  let para = [];
  const flushPara = () => {
    if (para.length) {
      blocks.push({ kind: 'para', text: para.join(' ') });
      para = [];
    }
  };
  for (const line of lines) {
    const value = line.trim();
    if (!value) {
      flushPara();
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(value);
    if (heading) {
      flushPara();
      blocks.push({ kind: 'heading', level: heading[1].length, text: squeeze(heading[2]) });
      continue;
    }
    const bullet = /^(?:[-*+]|\d{1,2}[.)])\s+(.*)$/.exec(value);
    if (bullet) {
      flushPara();
      blocks.push({ kind: 'item', text: squeeze(bullet[1]) });
      continue;
    }
    if (value.startsWith('>')) {
      flushPara();
      blocks.push({ kind: 'quote', text: squeeze(value.replace(/^>\s?/, '')) });
      continue;
    }
    para.push(value);
  }
  flushPara();
  return blocks;
}

/** 收集可复核引用：`[[slug#pN]]` 与行内 `slug p.N`，去重保序。 */
export function citationsOf(raw) {
  const text = String(raw || '');
  const out = [];
  const seen = new Set();
  const push = (slug, page) => {
    const key = page ? `${slug}#${page}` : slug;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ slug, page: page ? Number(page) : null, label: page ? `${slug} p.${page}` : slug });
  };
  for (const match of text.match(WIKI_CITE) || []) {
    const inner = match.slice(2, -2).trim();
    const [slug, page] = inner.split('#');
    if (slug) push(slug.trim(), page ? String(page).replace(/^p\.?/i, '') : null);
  }
  const rest = text.replace(WIKI_CITE, ' ');
  let match;
  PAGE_CITE.lastIndex = 0;
  while ((match = PAGE_CITE.exec(rest))) push(match[1], match[2]);
  return out;
}

/** 标题：优先第一个 markdown 标题，其次首句；去掉行内代码与引用标记。 */
function titleOf(blocks, citations) {
  const heading = blocks.find((b) => b.kind === 'heading' && b.text);
  if (heading) return clipTitle(heading.text.replace(WIKI_CITE, ''), TITLE_MAX);
  const firstPara = blocks.find((b) => b.kind === 'para' && meaningful(b.text));
  const candidate = firstPara
    ? // 标题只要一句话，不必满足「有信息量」的 8 字下限（短回答也得有标题）。
      sentences(firstPara.text).find(meaningful) || sentences(firstPara.text)[0] || firstPara.text
    : citations.length
      ? `关于 ${citations[0].slug} 的笔记`
      : '';
  const cleaned = clipTitle(String(candidate).replace(WIKI_CITE, '').replace(INLINE_CODE, ''), TITLE_MAX);
  // 标题不带句末标点：`第一段回答。` → `第一段回答`
  return String(cleaned).replace(/[。；，、:：;,\s]+$/, '') || '对话摘要';
}

/** 结论句：带信号词的段落优先，其次首段；每句都要有信息量。 */
function conclusionsOf(blocks) {
  const paras = blocks.filter((b) => b.kind === 'para' || b.kind === 'quote').map((b) => b.text);
  const scored = paras.map((para, index) => {
    const hits = CONCLUSION_HINTS.filter((word) => para.includes(word)).length;
    return { para, index, hits };
  });
  scored.sort((a, b) => b.hits - a.hits || a.index - b.index);
  const picked = [];
  for (const entry of scored) {
    if (picked.length >= MAX_CONCLUSION_SENTENCES) break;
    for (const sentence of sentences(entry.para)) {
      if (!meaningful(sentence)) continue;
      if (picked.some((s) => s === sentence)) continue;
      picked.push(clip(sentence, MAX_SENTENCE_CHARS));
      if (picked.length >= MAX_CONCLUSION_SENTENCES) break;
    }
    if (entry.hits === 0 && picked.length) break; // 没有信号词时只取一段，别把全文抄进来
  }
  return picked;
}

/** 要点：优先原文的列表项，不够再从段落里补句。 */
function pointsOf(blocks, skip) {
  const items = blocks.filter((b) => b.kind === 'item' && meaningful(b.text)).map((b) => squeeze(b.text));
  const out = [];
  for (const item of items) {
    if (out.length >= MAX_POINTS) break;
    const value = clip(item.replace(WIKI_CITE, ''), 140);
    if (value && !out.includes(value)) out.push(value);
  }
  if (out.length >= 3) return out;
  const used = new Set([...out, ...skip].map((s) => String(s)));
  for (const block of blocks) {
    if (out.length >= MAX_POINTS) break;
    if (block.kind !== 'para' && block.kind !== 'quote') continue;
    for (const sentence of sentences(block.text)) {
      if (out.length >= MAX_POINTS) break;
      if (!meaningful(sentence)) continue;
      const value = clip(sentence, MAX_SENTENCE_CHARS);
      if (used.has(value)) continue;
      used.add(value);
      out.push(value);
    }
  }
  return out;
}

/**
 * 生成笔记草稿。
 * @param {string} raw 这条 assistant 回答的纯文本
 * @param {{at?: string|null}} [meta]
 * @returns {{title:string, body:string, type:'concept'|'answer', tags:string[], citations:{slug:string,page:number|null,label:string}[]}}
 */
export function summarizeMessage(raw, meta = {}) {
  const text = squeeze(raw);
  const citations = citationsOf(text);
  if (!text) {
    return { title: '空白回答', body: '', type: 'answer', tags: [], citations: [] };
  }
  const blocks = blocksOf(text);
  const title = titleOf(blocks, citations);
  const conclusions = conclusionsOf(blocks);
  const points = pointsOf(blocks, conclusions);

  const parts = [];
  const when = meta && meta.at ? String(meta.at).slice(0, 10) : '';
  parts.push(`> ${when ? `${when} · ` : ''}由对话自动整理（抽取原回答的结论与要点，保存前可再改）。`);
  if (conclusions.length) {
    // 中文句子自带句末标点，直接连；西文句子要补空格，否则会粘成一串。
    const joined = conclusions.reduce((acc, cur, index) => {
      if (!index) return cur;
      const prev = acc.trimEnd();
      return `${prev}${/[。！？；.!?;]$/.test(prev) ? '' : ' '}${cur}`;
    }, '');
    parts.push(`**结论**\n\n${joined}`);
  }
  if (points.length) parts.push(`**要点**\n\n${points.map((p) => `- ${p}`).join('\n')}`);
  if (!conclusions.length && !points.length) {
    // 抽取失败（例如整条都是表格）时不要把原文整段抄进来。
    parts.push(`**要点**\n\n- ${clip(text.replace(WIKI_CITE, ''), 240)}`);
  }
  if (citations.length) {
    parts.push(`**引用**\n\n${citations.map((c) => `- \`${c.label}\``).join('\n')}`);
  }

  let body = parts.join('\n\n');
  if (body.length > MAX_BODY_CHARS) body = `${body.slice(0, MAX_BODY_CHARS).trim()}\n\n（摘要已截断）`;

  const tags = [];
  for (const citation of citations) {
    if (tags.length >= 4) break;
    if (!tags.includes(citation.slug)) tags.push(citation.slug);
  }

  return {
    title,
    body,
    // 带可复核引用的讨论用 concept（它是能站住的结论）；纯回答用 answer。
    type: citations.length ? 'concept' : 'answer',
    tags,
    citations,
  };
}
