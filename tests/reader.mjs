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

function stubUI(opts) {
  const Stub = (props) => 'stub';
  return {
    Icon: Stub,
    Btn: Stub,
    Input: Stub,
    Loading: Stub,
    ensureStyles() {},
    notify() {},
    t(key, fallback) {
      return fallback === undefined ? key : fallback;
    },
    tmpl(text, vars) {
      let out = String(text === undefined || text === null ? '' : text);
      if (!vars) return out;
      Object.keys(vars).forEach((name) => {
        out = out.split(`{${name}}`).join(String(vars[name]));
      });
      return out;
    },
    activeModals() {
      return opts && typeof opts.activeModals === 'function' ? opts.activeModals() : 0;
    }
  };
}

function createRuntime(opts) {
  const options = opts || {};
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
    listeners: [],
    addEventListener(type, fn, capture) {
      win.added += 1;
      win.listeners.push({ type, fn, capture: !!capture });
    },
    removeEventListener(type, fn) {
      const at = win.listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (at >= 0) win.listeners.splice(at, 1);
    }
  };
  if (typeof options.fetch === 'function') win.fetch = options.fetch;
  if (options.abortController) win.AbortController = options.abortController;

  // eslint-disable-next-line no-new-func
  const factory = new Function('React', 'KBUI', 'KBApi', 'window', 'document', `${source}\nreturn KBReader;`);
  const ui = stubUI(options);
  const KBReader = factory(hooks.React, ui, KBApi, win, {});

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

  /** 渲染树里的所有文本（按钮文案、错误提示都靠它断言）。 */
  function text(node, out) {
    const acc = out || [];
    if (node === null || node === undefined) return acc;
    if (typeof node === 'string' || typeof node === 'number') {
      acc.push(String(node));
      return acc;
    }
    if (Array.isArray(node)) {
      node.forEach((item) => text(item, acc));
      return acc;
    }
    if (typeof node === 'object') text(node.props && node.props.children, acc);
    return acc;
  }

  /** 按可见文案找一个按钮节点（UI.Btn 在沙箱里是同一个 Stub 组件）。 */
  function findButton(label) {
    let hit = null;
    (function walk(node) {
      if (!node || typeof node !== 'object' || hit) return;
      if (Array.isArray(node)) {
        node.forEach(walk);
        return;
      }
      if (node.type === ui.Btn) {
        if (text(node).join(' ').includes(label)) {
          hit = node;
          return;
        }
      }
      walk(node.props && node.props.children);
    })(tree);
    return hit;
  }

  return {
    KBReader,
    calls,
    flush,
    find,
    findButton,
    text: () => text(tree).join(' '),
    win,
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

/* ---------- P1-H3：PDF 必须真的探测，失败要有失败态 ---------- */

function escEvent() {
  return {
    key: 'Escape',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    prevented: false,
    stopped: false,
    immediate: false,
    preventDefault() {
      this.prevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    stopImmediatePropagation() {
      this.immediate = true;
    }
  };
}

function keydownHandler(rt) {
  const list = rt.win.listeners.filter((l) => l.type === 'keydown');
  assert(list.length >= 1, '阅读器没有在 window 上挂键盘监听');
  return list[list.length - 1].fn;
}

async function casePdf404() {
  const rt = createRuntime({ fetch: () => Promise.resolve({ status: 404 }) });
  rt.KBReader.open({ docId: 'd_missing', page: 5, pages: 10, title: 'Missing' });
  rt.flush();
  await settle();
  rt.flush();

  eq(rt.iframe(), null, '404 之后不该再挂一个空白 iframe');
  const body = rt.text();
  assert(body.includes('HTTP 404'), `失败态要带上探测到的状态，实际：${body.slice(0, 240)}`);
  assert(body.includes('切到逐页'), '失败态必须给出「切到逐页」这条退路');

  const btn = rt.findButton('切到逐页');
  assert(btn, '找不到「切到逐页」按钮');
  btn.props.onClick();
  rt.flush();
  const img = rt.image();
  assert(img, '切到逐页后应该渲染 page.png');
  assert(String(img.props.src).includes('/page.png?n=5'), `逐页请求的应是书页号，实际 ${img.props.src}`);
  return '404 → 失败态 + 切到逐页';
}

async function casePdfNetworkError() {
  const rt = createRuntime({ fetch: () => Promise.reject(new Error('net down')) });
  rt.KBReader.open({ docId: 'd_offline', page: 2, title: 'Offline' });
  rt.flush();
  await settle();
  rt.flush();

  eq(rt.iframe(), null, '探测抛错时不该继续挂 iframe');
  const body = rt.text();
  assert(body.includes('net down'), `失败态要保留原始错误，实际：${body.slice(0, 240)}`);
  return '探测抛错 → 失败态';
}

async function caseProbe206() {
  const rt = createRuntime({ fetch: () => Promise.resolve({ status: 206 }) });
  rt.KBReader.open({ docId: 'd_partial', page: 8, title: 'Partial' });
  rt.flush();
  await settle();
  rt.flush();
  assert(rt.iframe(), '206（Range 探测的合法响应）不该被当成失败');
}

/* ---------- P1-H5：Esc 先关 Modal，再关阅读器；且不吞同一节点的其他监听器 ---------- */

async function caseEscWithModal() {
  let modals = 1;
  const rt = createRuntime({ activeModals: () => modals });
  rt.KBReader.open({ docId: 'd_modal', page: 4, title: 'Modal' });
  rt.flush();
  const onKey = keydownHandler(rt);

  const first = escEvent();
  onKey(first);
  assert(rt.iframe(), 'Modal 打开时 Esc 不该把阅读器关了');
  eq(first.prevented, false, 'Modal 打开时阅读器不该 preventDefault');
  eq(first.stopped, false, 'Modal 打开时阅读器不该 stopPropagation');

  modals = 0;
  const second = escEvent();
  onKey(second);
  eq(second.prevented, true, '只有阅读器时 Esc 应该 preventDefault');
  eq(second.stopped, true, '只有阅读器时 Esc 应该 stopPropagation');
  eq(second.immediate, false, '不能用 stopImmediatePropagation 吞掉同一节点的其他监听器');
  rt.flush();
  eq(rt.iframe(), null, '只有阅读器时 Esc 应该关掉书壳');
  return 'Modal 优先，阅读器其次';
}

/* ---------- P2-02：page_offset 回退 + 目录重建后强制刷新 ---------- */

async function casePageOffset() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_shifted', page: 40, pages: 300, title: 'Shifted' });
  rt.flush();
  rt.lastPdfinfo().resolve({
    pages: 300,
    book_to_pdf: { 1: 5 },
    page_offset: { kind: 'offset', delta: 8 }
  });
  await settle();
  rt.flush();
  const src = String(rt.iframe().props.src);
  assert(src.includes('#page=32'), `offset 书：书页 40 - delta 8 应该是 PDF 32，实际 ${src}`);

  // 负页码不塞给 iframe：丢掉 #page= 让阅读器从第一页开始。
  rt.KBReader.open({ docId: 'd_shifted', page: 3, title: 'Shifted' });
  rt.flush();
  const low = String(rt.iframe().props.src);
  assert(low.indexOf('#page=') < 0, `映射不出的页不该硬塞 #page=，实际 ${low}`);
  return 'delta 方向：pdf = book - delta';
}

async function caseUnknownOffset() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_unknown', page: 12, title: 'Unknown' });
  rt.flush();
  rt.lastPdfinfo().resolve({ pages: 120, book_to_pdf: {}, page_offset: { kind: 'unknown' } });
  await settle();
  rt.flush();
  const src = String(rt.iframe().props.src);
  assert(src.indexOf('#page=') < 0, `unknown 映射不能猜页码，实际 ${src}`);
}

async function caseInvalidateRefresh() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_rebuilt', page: 10, title: 'Rebuilt' });
  rt.flush();
  rt.lastPdfinfo().resolve({ pages: 100, book_to_pdf: { 10: 20 } });
  await settle();
  rt.flush();
  eq(rt.pdfinfoCalls().length, 1, '第一次打开只该请求一次 pdfinfo');
  assert(String(rt.iframe().props.src).includes('#page=20'), '映射到手后应换成 PDF 20');

  // 目录重建（新 daemon / 换了 PDF）后 pdfinfo 已经变了，必须重新问一次。
  rt.KBReader.invalidate();
  rt.markDirty();
  rt.flush();
  await settle();
  rt.flush();
  eq(rt.pdfinfoCalls().length, 2, 'invalidate() 之后必须重新请求 pdfinfo');
  rt.lastPdfinfo().resolve({ pages: 100, book_to_pdf: { 10: 22 } });
  await settle();
  rt.flush();
  assert(String(rt.iframe().props.src).includes('#page=22'), '刷新后的映射应该立刻生效');
}

/** 调用方直接给 PDF 页（跳转记录里有 pdf_page）：优先用显式值，不等映射、也不被映射覆盖。 */
async function caseExplicitPdfPage() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: 'd_explicit', page: 124, pdfPage: 145, pages: 385, title: 'Explicit' });
  rt.flush();

  const first = rt.iframe();
  assert(first, '打开后应该渲染 iframe');
  assert(
    String(first.props.src).includes('#page=145'),
    `显式 pdfPage 应该直接用 145，实际 ${first.props.src}`
  );

  // 映射还没到（甚至服务端给 null）都不影响显式页。
  rt.lastPdfinfo().resolve({ pages: 200, spread: true, book_pages: [1, 385], book_to_pdf: null });
  await settle();
  rt.flush();
  assert(
    String(rt.iframe().props.src).includes('#page=145'),
    `book_to_pdf=null 时不该改写显式 PDF 页，实际 ${rt.iframe().props.src}`
  );

  // 已打开的标签再次 open 且带新的 pdfPage：更新并重渲染。
  rt.KBReader.open({ docId: 'd_explicit', page: 126, pdfPage: 147, title: 'Explicit' });
  rt.flush();
  assert(
    String(rt.iframe().props.src).includes('#page=147'),
    `再次 open 的 pdfPage 没生效，实际 ${rt.iframe().props.src}`
  );

  // 不传 pdfPage 的旧调用完全不变：仍然走 book_to_pdf 映射。
  const plain = createRuntime();
  plain.KBReader.open({ docId: 'd_plain', page: 49, pages: 200, title: 'Plain' });
  plain.flush();
  plain.lastPdfinfo().resolve({ pages: 200, book_to_pdf: { 49: 32 } });
  await settle();
  plain.flush();
  assert(
    String(plain.iframe().props.src).includes('#page=32'),
    `不传 pdfPage 时应继续走映射，实际 ${plain.iframe().props.src}`
  );
  return '显式 145（映射为 null 也保持）→ 重开 147；不传时仍映射到 32';
}


/** 显式 pdfPage 只属于 open 时的定位；翻页后必须清掉，否则会停在旧 PDF 页。 */
async function caseExplicitPdfPageClearedOnTurn() {
  const rt = createRuntime();
  rt.KBReader.open({ docId: "d_turn", page: 124, pdfPage: 145, pages: 385, title: "Turn" });
  rt.flush();
  assert(String(rt.iframe().props.src).includes("#page=145"), `初始应停在显式 pdfPage，实际 ${rt.iframe().props.src}`);

  rt.lastPdfinfo().resolve({ pages: 385, book_to_pdf: { 125: 200 } });
  await settle();
  rt.flush();
  assert(String(rt.iframe().props.src).includes("#page=145"), "映射到手也不该覆盖显式 pdfPage");

  // 翻页：下一次渲染必须按新书页（125）重算，而不是继续用 145。
  const next = rt.findButton("下一页");
  assert(next, "找不到「下一页」按钮");
  next.props.onClick();
  rt.flush();
  const src = String(rt.iframe().props.src);
  assert(src.includes("#page=200"), `翻页后应改用新书页的映射 200，实际 ${src}`);
  assert(!src.includes("#page=145"), `翻页后不该还停在显式 PDF 页，实际 ${src}`);
  assert(rt.text().includes("第 125 页"), `工具栏页码没跟着翻，实际 ${rt.text().slice(0, 160)}`);

  // 再翻一页（映射里没有 126）→ 退回书页号，不能残留上一条的 PDF 页。
  const again = rt.findButton("下一页");
  again.props.onClick();
  rt.flush();
  const after = String(rt.iframe().props.src);
  assert(!after.includes("#page=200"), `映射缺失时不该沿用上一页的 PDF 页，实际 ${after}`);
  return "显式 145 → 翻页改用 125 的映射 200 → 再翻页不残留";
}

const CASES = [
  ['跨页/偏移书：引用 p.49 先落到书页号，映射到手后自动改到 PDF 32 并重建 iframe', caseOffsetBook],
  ['同一资料第二次跳页不再请求 pdfinfo，且书页=PDF 页', caseSecondJump],
  ['映射表里没有的页退回书页号', caseUnmappedPage],
  ['逐页模式用书页号请求 page.png', casePageMode],
  ['没有标签时 Overlay 返回 null', caseNoTabs],
  ['关闭最后一个标签后不再渲染 iframe', caseClose],
  ['PDF 探测 404 → 失败态 + 「切到逐页」', casePdf404],
  ['PDF 探测抛错（断网）→ 失败态保留原始错误', casePdfNetworkError],
  ['PDF 探测接受 206（Range 部分内容）', caseProbe206],
  ['Esc：Modal 打开时先让 Modal 处理，只剩阅读器时才关书壳', caseEscWithModal],
  ['P2-02：page_offset 回退（pdf = book - delta），映射不出的页不硬塞 #page=', casePageOffset],
  ['P2-02：page_offset=unknown 时不猜页码', caseUnknownOffset],
  ['P2-02：invalidate() 后重新请求 pdfinfo 并用新映射', caseInvalidateRefresh],
  ['显式 pdfPage 优先于 book_to_pdf（未到 / null 都不覆盖），重开可更新', caseExplicitPdfPage],
  ['翻页会清掉显式 pdfPage，按新书页重新映射（不残留旧 PDF 页）', caseExplicitPdfPageClearedOnTurn]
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
