/**
 * 内嵌 PDF 阅读器的「打开到第几页」测试（不需要浏览器）。
 *
 * 直接把 client/src/45-reader.js 放进一个只有 React 钩子、KBUI、KBApi 的沙箱里跑，
 * 断言三件事：
 *   1. iframe 的 #page= 用的是 PDF 页码，不是书页号；
 *   2. 逐页映射（book_to_pdf）是异步拿到的，到手后阅读器必须自己重渲染一次，
 *      并且 iframe 真的重建（key 变了），否则 Chrome 不会重新解析 #page；
 *   3. 「逐页」模式仍然用书页号请求 page.png（换算交给服务端）。
 *
 * 用法：node tests/reader.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SOURCE = path.join(ROOT, 'client', 'src', '45-reader.js');

let failed = 0;
let passed = 0;
function check(name, fn) {
  try {
    const extra = fn();
    passed += 1;
    console.log(`  ✓ ${name}${typeof extra === 'string' ? ` — ${extra}` : ''}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err && err.message ? err.message : err}`);
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert failed');
}
function eq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}

/* ---------- 最小 React：真正保存 state、跑 effect、按需重渲染 ---------- */

function createHooks() {
  const cells = {};
  const effects = {};
  const queue = [];
  let index = 0;
  let dirty = false;

  function slot() {
    const i = index;
    index += 1;
    return i;
  }

  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props || {}), children: children.length ? children : undefined } };
    },
    useState(init) {
      const i = slot();
      if (!(i in cells)) cells[i] = typeof init === 'function' ? init() : init;
      const set = (next) => {
        const value = typeof next === 'function' ? next(cells[i]) : next;
        if (value === cells[i]) return;
        cells[i] = value;
        dirty = true;
      };
      return [cells[i], set];
    },
    useEffect(fn, deps) {
      const i = slot();
      const prev = effects[i];
      const same =
        prev &&
        Array.isArray(deps) &&
        Array.isArray(prev.deps) &&
        deps.length === prev.deps.length &&
        deps.every((dep, k) => dep === prev.deps[k]);
      if (!same) queue.push({ index: i, fn, deps });
    }
  };

  return {
    React,
    beginRender() {
      index = 0;
    },
    runEffects() {
      for (const task of queue.splice(0)) {
        const prev = effects[task.index];
        if (prev && typeof prev.cleanup === 'function') {
          try {
            prev.cleanup();
          } catch (err) {
            /* 清理失败不该影响渲染 */
          }
        }
        const cleanup = task.fn();
        effects[task.index] = { deps: task.deps, cleanup };
      }
    },
    takeDirty() {
      const value = dirty;
      dirty = false;
      return value;
    },
    isDirty() {
      return dirty;
    },
    markDirty() {
      dirty = true;
    }
  };
}

/* ---------- 沙箱环境 ---------- */

function stubUI() {
  const Stub = (props) => 'stub';
  return {
    Icon: Stub,
    Btn: Stub,
    Input: Stub,
    Loading: Stub,
    ensureStyles() {},
    notify() {}
  };
}

function createRuntime() {
  const source = fs.readFileSync(SOURCE, 'utf8');
  const hooks = createHooks();
  const calls = [];

  const KBApi = {
    base: '/api/knowledge-butler',
    req(method, url, body) {
      let resolve;
      let reject;
      const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
      });
      calls.push({ method, url, body, resolve, reject, promise });
      return promise;
    }
  };

  const win = {
    added: 0,
    addEventListener() {
      win.added += 1;
    },
    removeEventListener() {}
  };

  // eslint-disable-next-line no-new-func
  const factory = new Function('React', 'KBUI', 'KBApi', 'window', 'document', `${source}\nreturn KBReader;`);
  const KBReader = factory(hooks.React, stubUI(), KBApi, win, {});

  let renders = 0;
  let tree = null;

  function renderOnce() {
    hooks.beginRender();
    tree = KBReader.Overlay({});
    renders += 1;
    hooks.runEffects();
  }

  renderOnce();

  /** 把「有人 emit 了」这件事兑现成一次重渲染；返回实际渲染次数。 */
  function flush(limit = 20) {
    let times = 0;
    while (hooks.isDirty() && times < limit) {
      renderOnce();
      hooks.takeDirty();
      times += 1;
    }
    if (times >= limit) throw new Error('重渲染超过 20 次，疑似死循环');
    return times;
  }

  function find(type) {
    let hit = null;
    (function walk(node) {
      if (!node || typeof node !== 'object' || hit) return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node.type === type) {
        hit = node;
        return;
      }
      const children = node.props && node.props.children;
      if (children) walk(children);
    })(tree);
    return hit;
  }

  return {
    KBReader,
    calls,
    flush,
    find,
    iframe: () => find('iframe'),
    image: () => find('img'),
    renderCount: () => renders,
    pendingRender: () => hooks.isDirty(),
    markDirty: () => hooks.markDirty(),
    pdfinfoCalls: () => calls.filter((c) => /\/pdfinfo$/.test(c.url)),
    lastPdfinfo: () => {
      const list = calls.filter((c) => /\/pdfinfo$/.test(c.url));
      return list[list.length - 1];
    }
  };
}

async function settle() {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

/* ---------- 用例 ---------- */

async function caseOffsetBook() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_partimento_art', page: 49, pages: 385, title: 'The Art of Partimento' });
  rt.flush();

  const first = rt.iframe();
  assert(first, '打开后应该渲染 iframe');

  // 映射还没到：先退化成书页号，这是可接受的中间态。
  assert(
    String(first.props.src).includes('#page=49'),
    `映射未到时应该先用书页号，实际 ${first.props.src}`
  );
  eq(rt.pdfinfoCalls().length, 1, '应该只请求一次 pdfinfo');

  const call = rt.lastPdfinfo();
  call.resolve({
    pages: 200,
    spread: true,
    book_pages: [1, 385],
    book_to_pdf: { 49: 32, 50: 33 }
  });
  await settle();

  // 关键回归：映射到手必须自己触发一次重渲染，而不是等用户下次点。
  assert(rt.pendingRender(), '拿到 book_to_pdf 后阅读器没有重渲染（点引用会停在错误的 PDF 页）');
  rt.flush();

  const second = rt.iframe();
  const src = String(second.props.src);
  assert(src.includes('#page=32'), `p.49 应该换成 PDF 第 32 页，实际 ${src}`);
  assert(
    src.includes('view=FitH') && src.includes('toolbar=1'),
    `iframe 地址应保留阅读器参数，实际 ${src}`
  );
  assert(
    second.props.key !== first.props.key,
    `iframe 的 key 必须变，否则 Chrome 不会重新解析 #page（${first.props.key} / ${second.props.key}）`
  );
  return `#page=32，key ${first.props.key} → ${second.props.key}`;
}

async function caseSecondJump() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_book', page: 1, pages: 100, title: 'T' });
  rt.flush();
  rt.lastPdfinfo().resolve({ pages: 100, book_to_pdf: {} });
  await settle();
  rt.flush();

  rt.KBReader.open({ docId: 'd_book', page: 50, title: 'T' });
  rt.flush();
  assert(
    String(rt.iframe().props.src).includes('#page=50'),
    `没有映射的书应该书页=PDF 页，实际 ${rt.iframe().props.src}`
  );
  // 同一份资料第二次打开不该重复请求 pdfinfo。
  eq(rt.pdfinfoCalls().length, 1, 'pdfinfo 应该只请求一次');
}

async function caseUnmappedPage() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_heinichen', page: 7, pages: 274, title: 'Heinichen' });
  rt.flush();
  rt.lastPdfinfo().resolve({ pages: 274, book_to_pdf: { 1: 19, 2: 20 } });
  await settle();
  rt.flush();
  const src = String(rt.iframe().props.src);
  assert(
    src.includes('#page=7'),
    `映射表里没有的页应该退回书页号（服务端的 404 页面图会兜底），实际 ${src}`
  );
}

async function casePageMode() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_solfeggiare', page: 25, pages: 25, mode: 'page', title: 'Solfeggiare' });
  rt.flush();
  const img = rt.image();
  assert(img, '逐页模式应该渲染 img');
  assert(
    String(img.props.src).includes('/page.png?n=25'),
    `逐页模式请求的必须是书页号，实际 ${img.props.src}`
  );
  assert(
    String(img.props.src).includes('dpi=150'),
    `逐页模式应该带 dpi，实际 ${img.props.src}`
  );
}

async function caseNoTabs() {
  const rt = createRuntime();
  eq(rt.KBReader.Overlay({}), null, '没有标签时 Overlay 应该返回 null');
}

async function caseClose() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_x', page: 3, title: 'X' });
  rt.flush();
  rt.KBReader.close('d_x');
  rt.flush();
  eq(rt.iframe(), null, '关掉最后一个标签后不该再有 iframe');
}

const CASES = [
  ['跨页/偏移书：引用 p.49 先落到书页号，映射到手后自动改到 PDF 32 并重建 iframe', caseOffsetBook],
  ['同一资料第二次跳页不再请求 pdfinfo，且书页=PDF 页', caseSecondJump],
  ['映射表里没有的页退回书页号', caseUnmappedPage],
  ['逐页模式用书页号请求 page.png', casePageMode],
  ['没有标签时 Overlay 返回 null', caseNoTabs],
  ['关闭最后一个标签后不再渲染 iframe', caseClose]
];

console.log('→ 阅读器跳页测试（沙箱内渲染 client/src/45-reader.js）');
for (const [name, fn] of CASES) {
  try {
    const extra = await fn();
    passed += 1;
    console.log(`  ✓ ${name}${typeof extra === 'string' ? ` — ${extra}` : ''}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err && err.message ? err.message : err}`);
  }
}

console.log(`\n${passed} 项通过，${failed} 项失败`);
process.exit(failed ? 1 : 0);
