/**
 * 客户端 bundle 的装配 + 交互测试。
 *
 * 不跑浏览器：只模拟 DSH 的 window.__ModuleLoader__、一个最小但**真的会重渲染**
 * 的 React（useState/useEffect/useMemo/useCallback/useRef + 组件树遍历），
 * 确认 client/index.js：
 *   - 能解析并调用 factory（没有 import/export、没有裸奔的 window 依赖）；
 *   - 返回的插件对象带 apply/inject；
 *   - apply(ctx) 会注册 locale、main、sidebar.panellist 与 shell.overlay；
 *   - 禁用（effect 清理）后插槽能全部撤销；
 *   - 样式注入是幂等的；旧 CSS 在热更新时会被替换而不是一直沿用；
 *   - i18n：<html lang="en"> 下渲染出来的关键文案是英文，且 zh/en 键集合对齐；
 *   - P2-01：setState 之后组件树真的变了（导航点击 → 路由切换）。
 *
 * 另外直接装载 client/src/20-common.js 测 Modal 的可访问性（P2-07）：
 * aria-labelledby / 焦点陷阱 / 滚动锁 / 遮罩 mousedown 不直接关闭。
 *
 * 用法：node tests/client.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BUNDLE = path.join(ROOT, 'client', 'index.js');
const COMMON_SRC = path.join(ROOT, 'client', 'src', '20-common.js');

let failed = 0;
let passed = 0;
const TESTS = [];
function check(name, fn) {
  TESTS.push({ name, fn });
}
async function runCheck(name, fn) {
  try {
    const extra = await fn();
    passed += 1;
    console.log(`  ✓ ${name}${typeof extra === 'string' ? ` — ${extra}` : ''}`);
  } catch (err) {
    failed += 1;
    console.log(
      `  ✗ ${name}\n      ${err && err.message ? err.message : err}\n      ${
        process.env.KB_TEST_TRACE && err && err.stack ? err.stack.split('\n').slice(0, 8).join('\n      ') : ''
      }`
    );
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert failed');
}
function sameDeps(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  if (a.length !== b.length) return false;
  return a.every((v, i) => Object.is(v, b[i]));
}
/** 让挂载时发出的 fetch / Promise 回调先跑完，再重渲染一次。 */
async function settle(times = 6) {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/* ---------- 会重渲染的最小 React（单例 engine，组件里绑定的 React 就是它） ---------- */

function createEngine() {
  const instances = new Map();
  // 同一个树位置可能在不同路由下挂不同组件（概览 ↔ 资料）；hook 状态必须
  // 按「位置 + 组件类型」分开，否则 index 会串到别的组件的 useState 上。
  const typeIds = new WeakMap();
  let nextTypeId = 1;
  function typeId(type) {
    if (!typeIds.has(type)) typeIds.set(type, nextTypeId++);
    return typeIds.get(type);
  }
  let current = null;
  let dirty = false;
  let effects = [];
  let lastTree = null;
  let doc = null;

  const same = sameDeps;

  function instanceAt(key) {
    let inst = instances.get(key);
    if (!inst) {
      inst = { hooks: [], fx: [], mounted: false };
      instances.set(key, inst);
    }
    return inst;
  }

  function cell(index) {
    const inst = current.inst;
    if (!(index in inst.hooks)) inst.hooks[index] = {};
    return inst.hooks[index];
  }

  const React = {
    createElement(type, props, ...children) {
      const merged = { ...(props || {}) };
      if (children.length === 1) merged.children = children[0];
      else if (children.length > 1) merged.children = children;
      return { type, props: merged };
    },
    Fragment: 'Fragment',
    useState(init) {
      const index = current.index++;
      const c = cell(index);
      if (!('value' in c)) c.value = typeof init === 'function' ? init() : init;
      return [
        c.value,
        (next) => {
          const value = typeof next === 'function' ? next(c.value) : next;
          if (!Object.is(value, c.value)) {
            c.value = value;
            dirty = true;
          }
        }
      ];
    },
    useRef(init) {
      const index = current.index++;
      const c = cell(index);
      if (!('ref' in c)) c.ref = { current: init };
      return c.ref;
    },
    useMemo(fn, deps) {
      const index = current.index++;
      const c = cell(index);
      if ('value' in c && same(c.deps, deps)) return c.value;
      const value = fn();
      c.value = value;
      c.deps = deps;
      return value;
    },
    useCallback(fn, deps) {
      return React.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const index = current.index++;
      current.effects.push({ index, fn, deps });
    }
  };

  function fakeNode(tag) {
    return {
      tagName: String(tag || 'div').toUpperCase(),
      offsetParent: {},
      disabled: false,
      style: {},
      focused: 0,
      children: [],
      querySelectorAll: () => [],
      contains(other) {
        return other === this || this.children.indexOf(other) >= 0;
      },
      appendChild(child) {
        this.children.push(child);
      },
      focus() {
        this.focused += 1;
        if (doc) doc.activeElement = this;
      }
    };
  }

  function renderNode(el, key) {
    if (el === null || el === undefined || el === true || el === false) return null;
    if (typeof el === 'string' || typeof el === 'number') return String(el);
    if (Array.isArray(el)) return el.map((item, i) => renderNode(item, `${key}/${i}`));
    if (typeof el.type === 'function') {
      const inst = instanceAt(`${key}#${typeId(el.type)}`);
      const parent = current;
      current = { inst, index: 0, effects: [], key };
      let out;
      try {
        out = el.type(el.props || {});
      } finally {
        const made = current.effects;
        current = parent;
        effects.push(...made.map((item) => ({ ...item, inst })));
      }
      return renderNode(out, `${key}>`);
    }
    if (el.type === 'Fragment') return renderNode(el.props.children, `${key}f`);

    const props = { ...(el.props || {}) };
    const children = props.children;
    delete props.children;
    const node = { type: el.type, props, children: [] };
    const fake = fakeNode(el.type);
    node.fake = fake;
    if (props.ref && typeof props.ref === 'object') props.ref.current = fake;
    const rendered = renderNode(children, `${key}/${el.type}`);
    node.children = rendered === null ? [] : [].concat(rendered);
    node.text = textOf(node.children).join(' ');
    return node;
  }

  function runEffects() {
    const queue = effects;
    effects = [];
    for (const item of queue) {
      const prev = item.inst.fx[item.index];
      const mounted = !!prev;
      if (mounted && Array.isArray(prev.deps) && Array.isArray(item.deps) && same(prev.deps, item.deps)) continue;
      if (prev && typeof prev.cleanup === 'function') {
        try {
          prev.cleanup();
        } catch (err) {
          /* 清理失败不阻塞其它 effect */
        }
      }
      const cleanup = item.fn();
      item.inst.fx[item.index] = { deps: item.deps, cleanup };
    }
  }

  function mount(element, maxPasses = 60) {
    let tree = null;
    for (let pass = 0; pass < maxPasses; pass += 1) {
      dirty = false;
      effects = [];
      tree = renderNode(element, 'root');
      runEffects();
      if (!dirty) break;
    }
    lastTree = tree;
    return tree;
  }

  return {
    React,
    mount,
    tree: () => lastTree,
    setDoc(nextDoc) {
      doc = nextDoc;
    },
    reset() {
      instances.clear();
      effects = [];
      lastTree = null;
      dirty = false;
    }
  };
}

function fakeNode(tag) {
  return {
    tagName: String(tag || 'div').toUpperCase(),
    offsetParent: {},
    disabled: false,
    style: {},
    focused: 0,
    children: [],
    querySelectorAll: () => [],
    contains(other) {
      return other === this || this.children.indexOf(other) >= 0;
    },
    appendChild(child) {
      this.children.push(child);
    },
    focus() {
      this.focused += 1;
    }
  };
}

function textOf(node, acc) {
  const out = acc || [];
  if (node === null || node === undefined) return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    node.forEach((item) => textOf(item, out));
    return out;
  }
  if (typeof node === 'object') textOf(node.children, out);
  return out;
}

function walk(node, fn) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((item) => walk(item, fn));
    return;
  }
  if (node.type) fn(node);
  walk(node.children, fn);
}

function byClass(tree, cls) {
  const hits = [];
  walk(tree, (node) => {
    if (String((node.props && node.props.className) || '').split(/\s+/).includes(cls)) hits.push(node);
  });
  return hits;
}

function buttonByText(tree, label) {
  let hit = null;
  walk(tree, (node) => {
    if (hit) return;
    if (node.type === 'button' && textOf(node.children).join(' ').includes(label)) hit = node;
  });
  return hit;
}

/* ---------- 浏览器沙箱 ---------- */

function makeDocument(opts) {
  const options = opts || {};
  const styleNodes = [];
  const listeners = [];
  const doc = {
    documentElement: {
      lang: options.lang || 'zh-CN',
      getAttribute(name) {
        return name === 'lang' ? this.lang : null;
      }
    },
    hidden: false,
    activeElement: null,
    listeners,
    styleNodes,
    head: {
      appendChild(node) {
        styleNodes.push(node);
        node.parentNode = doc.head;
      }
    },
    body: {
      style: {},
      appendChild() {},
      classList: { add() {}, remove() {} }
    },
    createElement(tag) {
      const node = {
        tagName: String(tag || 'div').toUpperCase(),
        style: {},
        attrs: {},
        setAttribute(name, value) {
          this.attrs[name] = value;
        },
        getAttribute(name) {
          return name in this.attrs ? this.attrs[name] : null;
        },
        appendChild() {}
      };
      return node;
    },
    getElementById(id) {
      if (options.nodeById && options.nodeById[id]) return options.nodeById[id];
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture: !!capture });
    },
    removeEventListener(type, fn) {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (at >= 0) listeners.splice(at, 1);
    },
    contains() {
      return true;
    },
    dispatch(type, ev) {
      listeners.filter((l) => l.type === type).forEach((l) => l.fn(ev));
    }
  };
  return doc;
}

function defaultPayload(url) {
  if (url.endsWith('/health')) {
    return {
      daemon_state: 'ready',
      version: '0.0.0-test',
      build_id: 'test',
      has_key: true,
      style: 'mcp',
      collections: [{ collection_id: 'C011', name: 'Bach 前奏曲' }]
    };
  }
  if (url.endsWith('/stores')) {
    return { stores: [{ store_id: 'st_1', name: '本地库' }] };
  }
  if (/\/stores\/[^/]+\/collections/.test(url)) {
    return { collections: [{ collection_id: 'C011', name: 'Bach 前奏曲' }] };
  }
  if (url.endsWith('/settings')) {
    return {
      agentTools: true,
      agentPrompt: true,
      agentAutoAttach: true,
      noteSuggest: true,
      dockBar: true,
      saveAction: true,
      turnSuggest: true
    };
  }
  if (/\/ping$/.test(url)) {
    return {
      plugin: { version: '0.0.0-test' },
      python: { ok: true, path: '/usr/bin/python3' },
      python_error: null,
      daemon: { port: 0, pid: 0, ours: false },
      alive: false,
      mcp: {
        configured: true,
        ready: true,
        script: '/repo/server/mcp_server.py',
        python: '/repo/server/.venv/bin/python',
        venv: true,
        venv_exists: true,
        transport: 'stdio',
        tools: ['kb_search', 'kb_get'],
        error: null
      }
    };
  }
  if (/\/stats/.test(url)) return { total: 45, indexed: 40, pending: 3, failed: 2 };
  if (/\/notes/.test(url)) return { notes: [], total: 0 };
  if (/\/lines/.test(url)) return { lines: [], total: 0 };
  if (/\/docs/.test(url)) return { docs: [], total: 0 };
  return {};
}

function makeFetch(calls, overrides) {
  const fetch = (url, init) => {
    calls.push({ url: String(url), init: init || {} });
    const target = String(url);
    let payload = null;
    if (overrides) {
      const hit = Object.keys(overrides).find((needle) => target.includes(needle));
      if (hit) payload = overrides[hit];
    }
    if (payload === null) payload = defaultPayload(target);
    return Promise.resolve({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, data: payload })
    });
  };
  return fetch;
}

/** 装载一次 bundle；返回 { module, plugin, calls, doc }。 */
function loadBundle(opts) {
  const options = opts || {};
  const react = options.react || engine.React;
  const doc = makeDocument(options);
  const calls = [];
  const fetch = makeFetch(calls, options.data);
  const sandboxWindow = {
    document: doc,
    fetch,
    addEventListener(type, fn) {
      doc.addEventListener(type, fn);
    },
    removeEventListener(type, fn) {
      doc.removeEventListener(type, fn);
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
    navigator: { language: options.lang || 'zh-CN' }
  };
  const navigator = sandboxWindow.navigator;
  const localStorage = { getItem() {}, setItem() {}, removeItem() {} };
  const source = fs.readFileSync(BUNDLE, 'utf8');
  let loaded = null;
  sandboxWindow.__ModuleLoader__ = {
    load(mod) {
      loaded = mod;
    }
  };
  const fn = new Function('window', 'document', 'localStorage', 'navigator', 'fetch', source);
  fn(sandboxWindow, doc, localStorage, navigator, fetch);
  assert(loaded, '没有调用 __ModuleLoader__.load');
  const plugin = loaded.factory((name) => (name === 'react' ? react : {}));
  return { module: loaded, plugin, doc, calls, fetch, window: sandboxWindow };
}

function makeCtx(sink) {
  const ctx = {
    effect(fn, label) {
      sink.effects.push({ label, off: fn() });
    },
    locale: {
      register(ns, dict) {
        sink.locale = { ns, dict };
      },
      bind() {
        return (key) => key;
      }
    },
    slots: {
      inject(name, fn) {
        sink.injections.push({ name });
        const off = fn();
        sink.injectOffs.push(() => {
          if (typeof off === 'function') off();
        });
      },
      register(desc, comp) {
        sink.registrations.push({ desc, comp });
        return () => {
          const i = sink.registrations.findIndex((r) => r.desc === desc);
          if (i >= 0) sink.registrations.splice(i, 1);
        };
      }
    },
    layout: { selectPanel() {}, toggleSidebar() {} },
    theme: { mode: 'light' }
  };
  sink.ctx = ctx;
  return ctx;
}

/* ================= 测试 ================= */

const engine = createEngine();
let bundle = null;
const sink = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };

check('client/index.js 通过 __ModuleLoader__ 装载', () => {
  bundle = loadBundle({ lang: 'zh-CN' });
  assert(bundle.module.id === '@local/dsh-knowledge-butler', `id=${bundle.module.id}`);
  assert(typeof bundle.module.factory === 'function', 'factory 不是函数');
  return `id=${bundle.module.id}`;
});

check('factory(require) 返回带 apply/inject 的插件', () => {
  const plugin = bundle.plugin;
  assert(typeof plugin.apply === 'function', 'apply 不是函数');
  assert(Array.isArray(plugin.inject) && plugin.inject.includes('slots'), `inject=${plugin.inject}`);
  assert(plugin.inject.includes('locale'), `inject=${plugin.inject}`);
  return `inject=${plugin.inject.join(',')}`;
});

check('apply(ctx) 注册 locale 与三个插槽', () => {
  bundle.plugin.apply(makeCtx(sink));
  assert(sink.locale && sink.locale.ns === 'knowledge-butler', '没注册 locale 命名空间');
  const names = sink.registrations.map((r) => r.desc.name);
  ['main', 'sidebar.panellist', 'shell.overlay'].forEach((name) => {
    assert(names.includes(name), `缺少 ${name}：${names.join(',')}`);
  });
  const main = sink.registrations.find((r) => r.desc.name === 'main');
  assert(main.desc.key === 'knowledge-butler', `main.key=${main.desc.key}`);
  const side = sink.registrations.find((r) => r.desc.name === 'sidebar.panellist');
  assert(side.desc.id === 'knowledge-butler', `panellist.id=${side.desc.id}`);
  assert(typeof side.desc.label === 'function', 'panellist.label 不是函数');
  const label = side.desc.label();
  assert(typeof label === 'string' && label.length > 0, `panellist.label 返回 ${label}`);
  return `main.key=${main.desc.key}, order=${side.desc.order}`;
});

check('图标是 20×20 线条书本（currentColor）', () => {
  const side = sink.registrations.find((r) => r.desc.name === 'sidebar.panellist');
  const el = side.comp({ size: 20, active: true });
  const svgEl = typeof el.type === 'function' ? el.type(el.props) : el;
  const svg = JSON.stringify(svgEl);
  assert(svg.includes('0 0 20 20'), 'viewBox 不是 0 0 20 20');
  assert(svg.includes('currentColor'), '没有用 currentColor');
  return 'stroke=currentColor';
});

check('样式注入幂等：重复 apply 不再插 <style>', () => {
  const before = bundle.doc.styleNodes.length;
  assert(before >= 1, 'apply 没有注入 <style>');
  bundle.plugin.apply(makeCtx({ effects: [], injections: [], injectOffs: [], registrations: [], locale: null }));
  assert(
    bundle.doc.styleNodes.length === before,
    `重复 apply 又注入了 ${bundle.doc.styleNodes.length - before} 个 <style>`
  );
  return `${before} 个 <style>`;
});

check('P1-H6 样式热更新：旧 <style> 会被替换而不是一直沿用', () => {
  const stale = {
    id: 'kb-styles',
    textContent: '/* 旧 CSS */',
    attrs: {},
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    getAttribute(name) {
      return name in this.attrs ? this.attrs[name] : null;
    }
  };
  const fresh = loadBundle({ nodeById: { 'kb-styles': stale } });
  fresh.plugin.apply(makeCtx({ effects: [], injections: [], injectOffs: [], registrations: [], locale: null }));
  assert(stale.textContent !== '/* 旧 CSS */', '旧样式没有被替换');
  assert(stale.textContent.length > 200, `替换后的 CSS 太短：${stale.textContent.length}`);
  assert(stale.attrs['data-kb-css'], '没有记录 CSS 指纹');
  return `${Math.round(stale.textContent.length / 1024)} KB CSS 已替换`;
});

check('P1-H6 i18n：zh/en 键集合对齐，en 不残留中文', () => {
  const { zh, en } = sink.locale.dict;
  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  const missing = zhKeys.filter((k) => !enKeys.includes(k));
  const extra = enKeys.filter((k) => !zhKeys.includes(k));
  assert(missing.length === 0, `en 缺少键：${missing.slice(0, 8).join(',')}`);
  assert(extra.length === 0, `en 多出键：${extra.slice(0, 8).join(',')}`);
  const cjk = /[\u4e00-\u9fff]/;
  ['label', 'nav.settings', 'settings.title', 'reader.retry', 'agent.saveNote'].forEach((key) => {
    assert(typeof en[key] === 'string' && en[key].length > 0, `en.${key} 是空的`);
    assert(!cjk.test(en[key]), `en.${key} 还是中文：${en[key]}`);
  });
  return `${zhKeys.length} 键对齐`;
});

check('P2-01 setState 真重渲染：点导航后路由切换', async () => {
  const { doc, calls } = bundle;
  engine.reset();
  engine.setDoc(doc);
  const main = sink.registrations.find((r) => r.desc.name === 'main');
  const host = makeCtx({ effects: [], injections: [], injectOffs: [], registrations: [], locale: null });
  const element = main.comp({ host });
  let tree = engine.mount(element);
  assert(tree, '没有渲染出任何节点');
  await settle();
  tree = engine.mount(element);
  const initialActive = byClass(tree, 'kb-nav-active').map((n) => textOf(n.children).join(' '));
  assert(initialActive.some((t) => t.includes('概览')), `初始选中导航异常：${initialActive.join('|')}`);
  assert(calls.some((c) => c.url.includes('/health')), '外壳没有请求 /health');

  const notesNav = buttonByText(tree, '笔记');
  assert(notesNav, '找不到「笔记」导航按钮');
  notesNav.props.onClick();
  tree = engine.mount(element);
  await settle();
  tree = engine.mount(element);
  const active = byClass(tree, 'kb-nav-active').map((n) => textOf(n.children).join(' '));
  assert(active.length === 1 && active[0].includes('笔记'), `点击后选中项仍是：${active.join('|')}`);
  const pressed = buttonByText(tree, '笔记');
  assert(pressed.props['aria-current'] === 'page', 'aria-current 没有跟着路由走');
  return `概览 → ${active[0]}`;
});

check('P1-R2 设置页消费 /ping 的 MCP 状态（ready 时不报错）', async () => {
  const { doc, calls } = bundle;
  engine.reset();
  engine.setDoc(doc);
  const main = sink.registrations.find((r) => r.desc.name === 'main');
  const host = makeCtx({ effects: [], injections: [], injectOffs: [], registrations: [], locale: null });
  const element = main.comp({ host });
  let tree = engine.mount(element);
  const settingsNav = buttonByText(tree, '设置');
  assert(settingsNav, '找不到「设置」导航按钮');
  settingsNav.props.onClick();
  tree = engine.mount(element);
  await settle();
  tree = engine.mount(element);
  const pingCalls = calls.filter((c) => /\/ping$/.test(c.url));
  assert(pingCalls.length >= 1, '设置页没有请求 /ping');
  assert(textOf(tree).join(' ').includes('MCP'), '设置页没有 MCP 区块');
  const errors = byClass(tree, 'kb-error');
  assert(errors.length === 0, `ready 状态不该显示错误块（${errors.length} 个）`);
  return `${pingCalls.length} 次 /ping`;
});

check('P2-07 Modal：aria-labelledby / 滚动锁 / Esc / 遮罩 mousedown 不直接关闭', () => {
  const doc = makeDocument({ lang: 'zh-CN' });
  engine.reset();
  engine.setDoc(doc);
  const ReactShim = engine.React;
  const source = fs.readFileSync(COMMON_SRC, 'utf8');
  // eslint-disable-next-line no-new-func
  const previousDocument = globalThis.document;
  globalThis.document = doc;
  let KBUI;
  try {
    KBUI = new Function('React', 'require', '__KB_CSS__', `${source}\nreturn KBUI;`)(
    ReactShim,
      (name) => {
        if (name === 'react-dom') throw new Error('no react-dom in sandbox');
        return null;
      },
      ''
    );
  } catch (err) {
    globalThis.document = previousDocument;
    throw err;
  }
  let closed = 0;
  const element = ReactShim.createElement(KBUI.Modal, {
    title: '删除资料',
    onClose: () => {
      closed += 1;
    }
  }, '确定要删除吗？');
  const tree = engine.mount(element);
  assert(tree, 'Modal 没有渲染');
  const dialog = byClass(tree, 'kb-modal')[0];
  assert(dialog, '找不到 .kb-modal');
  assert(dialog.props.role === 'dialog', `role=${dialog.props.role}`);
  assert(dialog.props['aria-modal'] === 'true', '缺少 aria-modal');
  assert(dialog.props['aria-labelledby'], '缺少 aria-labelledby');
  assert(String(dialog.props['aria-labelledby']).startsWith('kb-modal-title-'), 'aria-labelledby 不是标题 id');
  const titleNode = byClass(tree, 'kb-modal-title')[0];
  assert(titleNode && titleNode.props.id === dialog.props['aria-labelledby'], 'aria-labelledby 没指向标题');
  assert(doc.body.style.overflow === 'hidden', '没有锁滚动');
  assert(doc.activeElement, '打开后没有把焦点放进对话框');

  // Esc 在 document 捕获阶段关掉 Modal
  const esc = { key: 'Escape', prevented: false, preventDefault() { this.prevented = true; } };
  doc.dispatch('keydown', esc);
  assert(closed === 1, 'Esc 没有触发 onClose');
  assert(esc.prevented, 'Esc 没有 preventDefault');

  // 焦点陷阱：Tab 从最后一个可聚焦节点回到第一个
  const first = { disabled: false, offsetParent: {}, focus() { doc.activeElement = first; } };
  const last = { disabled: false, offsetParent: {}, focus() { doc.activeElement = last; } };
  dialog.fake.querySelectorAll = () => [first, last];
  doc.activeElement = last;
  const tab = { key: 'Tab', shiftKey: false, prevented: false, preventDefault() { this.prevented = true; } };
  doc.dispatch('keydown', tab);
  assert(tab.prevented, 'Tab 到末尾没有拦截');
  assert(doc.activeElement === first, 'Tab 没有绕回第一个可聚焦元素');

  // 遮罩：只有 mousedown 也落在遮罩上，click 才关闭
  const mask = byClass(tree, 'kb-modal-mask')[0];
  assert(mask, '找不到遮罩');
  const inner = { target: dialog.fake, currentTarget: mask.fake };
  mask.props.onMouseDown(inner);
  mask.props.onClick(inner);
  assert(closed === 1, '在弹窗内容上按下/松开不该关闭');

  const onMask = { target: mask.fake, currentTarget: mask.fake };
  mask.props.onClick(onMask);
  assert(closed === 1, '只点一下遮罩（没有 mousedown）不该关闭');
  mask.props.onMouseDown(onMask);
  mask.props.onClick(onMask);
  assert(closed === 2, '遮罩上完整点击没有关闭');
  globalThis.document = previousDocument;
  return 'aria-labelledby + 焦点陷阱 + 滚动锁 + 双段遮罩';
});

check('P2-06/P2-14 资料列表：分页窗口 + 拆分的资料/笔记计数', async () => {
  // 直接渲染 KBViews.Sources：分页窗口与计数都在这个视图里，
  // 走整包 App 会先经历「store → collections → 自动选第一个库」的异步链，
  // 断言会被导航时序干扰（上一版就是这样误报的）。
  const docs = [];
  for (let i = 0; i < 200; i += 1) {
    docs.push({
      doc_id: 'd' + i,
      slug: 's' + i,
      title: '资料 ' + i,
      kind: i < 43 ? 'source' : 'note',
      status: i % 10 === 0 ? 'failed' : 'indexed'
    });
  }
  const calls = [];
  const qs = (obj) =>
    '?' +
    Object.keys(obj || {})
      .filter((k) => obj[k] !== undefined && obj[k] !== null)
      .map((k) => k + '=' + encodeURIComponent(String(obj[k])))
      .join('&');
  const KBApi = {
    BASE: '/api/knowledge-butler',
    qs,
    req(method, path) {
      calls.push({ method, path });
      if (/\/docs(\?|$)/.test(path)) return Promise.resolve({ docs, total: docs.length });
      if (/\/jobs/.test(path)) return Promise.resolve({ jobs: [] });
      return Promise.resolve({});
    }
  };
  const h = engine.React.createElement;
  function stub(name, kind) {
    return function Stub(props) {
      const kids =
        props.children !== undefined
          ? props.children
          : props.text !== undefined
            ? props.text
            : props.title !== undefined
              ? props.title
              : null;
      const attrs = {
        className: 'stub-' + name,
        onClick: props.onClick,
        onChange: props.onChange,
        title: props.title,
        'aria-label': props['aria-label']
      };
      if (kind === 'input') attrs.value = props.value === undefined ? '' : props.value;
      return h(kind === 'button' ? 'button' : 'div', attrs, kids);
    };
  }
  const UI = {
    Btn: stub('Btn', 'button'),
    Input: stub('Input', 'input'),
    Select: stub('Select', 'input'),
    Textarea: stub('Textarea', 'input'),
    Field: stub('Field'),
    Empty: stub('Empty'),
    ErrorBox: stub('ErrorBox'),
    Loading: stub('Loading'),
    Modal: stub('Modal'),
    Confirm: stub('Confirm'),
    Tabs: stub('Tabs'),
    Tag: stub('Tag'),
    Icon: stub('Icon'),
    cls: (...names) => names.filter(Boolean).join(' '),
    fmtTime: (v) => String(v || ''),
    fmtNum: (v) => String(v),
    t: (key, fallback) => (fallback === undefined ? key : fallback),
    tmpl: (text, vars) =>
      String(text || '').replace(/\{(\w+)\}/g, (m, k) => (vars && k in vars ? String(vars[k]) : m)),
    notify() {},
    useAsync(fn, deps) {
      const state = engine.React.useState({ data: undefined, error: null, loading: true });
      const [value, setValue] = state;
      const tick = engine.React.useState(0);
      const reload = engine.React.useCallback(() => {
        setValue((s) => ({ data: s.data, error: null, loading: true }));
        tick[1]((n) => n + 1);
      }, []);
      engine.React.useEffect(() => {
        let alive = true;
        setValue((s) => ({ data: s.data, error: null, loading: true }));
        Promise.resolve()
          .then(fn)
          .then((data) => {
            if (alive) setValue({ data, error: null, loading: false });
          })
          .catch((err) => {
            if (alive) setValue((s) => ({ data: s.data, error: err, loading: false }));
          });
        return () => {
          alive = false;
        };
      }, [tick[0]].concat(deps || []));
      return { data: value.data, error: value.error, loading: value.loading, reload };
    }
  };
  const source = fs.readFileSync(new URL('../client/src/30-data.js', import.meta.url), 'utf8');
  const KBViews = new Function(
    'React',
    'KBUI',
    'KBApi',
    'KBMarkdown',
    'window',
    'document',
    source + '\nreturn KBViews;'
  )(engine.React, UI, KBApi, { render: () => '<p>x</p>', renderInline: () => 'x' }, {}, engine.doc);
  const element = h(KBViews.Sources, { collection: 'C011', store: 'st_1' });
  engine.reset();
  engine.setDoc(engine.doc);
  let tree = engine.mount(element);
  await settle();
  tree = engine.mount(element);
  await settle();
  tree = engine.mount(element);

  const docCalls = calls.filter((c) => /\/docs(\?|$)/.test(c.path));
  assert(docCalls.length >= 1, `资料列表没有请求 /docs：${calls.map((c) => c.path).join(' , ')}`);
  assert(/limit=80/.test(docCalls[0].path), `请求没有带 limit：${docCalls[0].path}`);

  const body = textOf(tree).join(' ');
  assert(/还有\s*120\s*条未显示/.test(body), `超过一页时没有提示剩余条数：${body.slice(0, 300)}`);
  const more = buttonByText(tree, '加载更多');
  assert(more, '超过一页时没有「加载更多」');

  more.props.onClick();
  tree = engine.mount(element);
  await settle();
  tree = engine.mount(element);
  const after = textOf(tree).join(' ');
  assert(/还有\s*40\s*条未显示/.test(after), `点「加载更多」后窗口没有变大：${after.slice(0, 300)}`);
  assert(after.includes('43 份资料'), `资料数没有单独计数：${after.slice(0, 300)}`);
  assert(after.includes('157 条笔记'), `笔记数没有单独计数：${after.slice(0, 300)}`);
  return '80 → 160，43 资料 · 157 笔记';
});

check('P2-05：页面隐藏时暂停会话轮询，回到前台立即刷新', async () => {
  const doc = makeDocument();
  doc.hidden = true;
  const calls = [];
  const API = {
    BASE: '/api/knowledge-butler',
    qs: () => '',
    req(method, path) {
      calls.push({ method, path });
      return Promise.resolve({
        collection: 'C011',
        docs: 0,
        notes: 0,
        lines: 0,
        activity: { searches: 0, cites: 0, turns: 0 }
      });
    }
  };
  const UI = { ensureStyles() {}, notify() {}, t: (k, f) => (f === undefined ? k : f), tmpl: (t) => t };
  const source = fs.readFileSync(new URL('../client/src/46-agent.js', import.meta.url), 'utf8');
  const KBAgentUI = new Function(
    'React',
    'KBUI',
    'KBApi',
    'window',
    'document',
    source + '\nreturn KBAgentUI;'
  )(engine.React, UI, API, { addEventListener() {}, removeEventListener() {} }, doc);
  engine.reset();
  engine.setDoc(doc);
  function Probe() {
    KBAgentUI._internals.useSessionState('s1');
    return engine.React.createElement('div', null, 'probe');
  }
  engine.mount(engine.React.createElement(Probe, {}));
  await settle();
  const stateCalls = () => calls.filter((c) => /\/session\/s1\/state/.test(c.path)).length;
  assert(stateCalls() === 0, `document.hidden 时仍在轮询：${calls.map((c) => c.path).join(' , ')}`);
  doc.hidden = false;
  doc.dispatch('visibilitychange', {});
  await settle();
  assert(stateCalls() >= 1, '回到前台后没有立即刷新');
  return '隐藏暂停 / 可见刷新';
});

check('effect 清理后插槽全部撤销', () => {
  const before = sink.registrations.length;
  assert(sink.injectOffs.length >= 2, `只登记了 ${sink.injectOffs.length} 个插槽注入`);
  for (const off of sink.injectOffs.reverse()) off();
  assert(sink.registrations.length === 0, `还剩下 ${sink.registrations.length} 个注册（之前 ${before}）`);
  return `${before} → 0`;
});

check('P1-H6 en 渲染：<html lang="en"> 下导航是英文', () => {
  const en = loadBundle({ lang: 'en-US' });
  const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
  en.plugin.apply(makeCtx(store));
  const main = store.registrations.find((r) => r.desc.name === 'main');
  engine.reset();
  engine.setDoc(en.doc);
  const host = makeCtx({ effects: [], injections: [], injectOffs: [], registrations: [], locale: null });
  const tree = engine.mount(main.comp({ host }));
  const labels = byClass(tree, 'kb-nav-label').map((n) => textOf(n.children).join(' '));
  assert(labels.length >= 4, `导航项太少：${labels.join(',')}`);
  const cjk = /[\u4e00-\u9fff]/;
  const chinese = labels.filter((t) => cjk.test(t));
  assert(chinese.length === 0, `en 下导航还是中文：${chinese.join(',')}`);
  const title = byClass(tree, 'kb-nav-item').map((n) => n.props['aria-label']);
  assert(title.some((t) => /overview/i.test(String(t))), `en 导航 aria-label 异常：${title.join(',')}`);
  return labels.join(' / ');
});

for (const item of TESTS) {
  await runCheck(item.name, item.fn);
}
console.log(`\n${failed === 0 ? '✔' : '✗'} 客户端装配 ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
