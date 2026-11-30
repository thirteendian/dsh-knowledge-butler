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
  // 对话页状态条（P16 面 A）的会话状态夹具：两个资料库 + 会话范围。
  if (/\/session\/[^/]+\/state/.test(url)) {
    return {
      settings: {
        agentTools: true,
        agentPrompt: true,
        agentAutoAttach: true,
        noteSuggest: true,
        dockBar: true,
        saveAction: true,
        turnSuggest: true
      },
      store: { store_id: 'st_1', name: '本地库' },
      collections: [
        {
          id: 'col_baroque',
          name: 'baroque',
          docs: 41,
          notes: 5,
          index_status: 'ok',
          vectors: { count: 41, status: 'ok', model: 'bge-m3', dim: 1024 },
          selected: true
        },
        {
          id: 'col_latin',
          name: 'latin',
          docs: 4,
          notes: 2,
          index_status: 'ok',
          vectors: { count: 3, status: 'ok', model: 'bge-m3', dim: 1024 },
          selected: false
        }
      ],
      line: { line_id: 'l1', title: '学习线', mastered: 6, open: 2, next: '下一步' },
      notes: { total: 44, recent: [] },
      activity: { searches: 3, cites: 2, turn: 7 },
      scope: { mode: 'all', store: null, collection: null, collection_name: null, updated_at: null },
      daemon: { state: 'ready', degraded: [] }
    };
  }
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
    // 46-agent.js 用 ctx.inject(['layout']) 拿面板服务（Cordis 的运行时注入）。
    inject(deps, fn) {
      sink.injections.push({ name: (deps || []).join(',') });
      return fn(ctx);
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

check('P16 面 A：状态条的资料库下拉写会话 scope，掌握/待解已删', async () => {
  const fresh = loadBundle({ lang: 'zh-CN' });
  const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
  fresh.plugin.apply(makeCtx(store));
  await settle();
  const dock = store.registrations.find((r) => r.desc.name === 'conversation.input.dock');
  assert(dock, `状态条没注册：${store.registrations.map((r) => r.desc.name).join(',')}`);

  engine.reset();
  engine.setDoc(fresh.doc);
  const element = () => engine.React.createElement(dock.comp, { sessionId: 's1' });
  engine.mount(element());
  await settle();
  // 状态是 fetch 回来后才 emit 的：这一版引擎 on setState 只标脏，要再 mount 一次才重渲染。
  const tree = engine.mount(element());
  await settle();

  const flat = textOf(tree).join(' ');
  assert(!/掌握|待解/.test(flat), `状态条还显示掌握/待解：${flat}`);
  assert(/笔记/.test(flat) && /本轮查了/.test(flat), `状态条缺常规信息：${flat}`);

  const selects = byClass(tree, 'kba-scope');
  assert(selects.length === 1, `资料库下拉数量 ${selects.length}`);
  const options = [];
  walk(selects[0], (node) => {
    if (node.type === 'option') options.push({ value: node.props.value, label: textOf(node.children).join('') });
  });
  assert(options.length === 3, `下拉项 ${JSON.stringify(options)}`);
  assert(options[0].value === '__all__' && options[0].label.includes('全部'), `首项不是「全部资料库」：${options[0].label}`);
  assert(options.some((o) => o.value === 'col_baroque') && options.some((o) => o.value === 'col_latin'), `库选项缺失：${JSON.stringify(options)}`);

  selects[0].props.onChange({ target: { value: 'col_latin' } });
  await settle();
  const posts = fresh.calls.filter((c) => /\/session\/s1\/scope$/.test(c.url) && c.init.method === 'POST');
  assert(posts.length === 1, `POST scope 次数 ${posts.length}`);
  const payload = JSON.parse(posts[0].init.body);
  assert(payload.mode === 'one' && payload.collection === 'col_latin', `payload=${JSON.stringify(payload)}`);
  assert(payload.store === 'st_1', `store 没带上：${JSON.stringify(payload)}`);
  return `options=${options.map((o) => o.label).join(' / ')} → scope=${payload.mode}:${payload.collection}`;
});

check('P16 面 A：「搜索」打开内联搜索，「知识管家」按钮打开面板', async () => {
  const fresh = loadBundle({ lang: 'zh-CN' });
  const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
  const ctx = makeCtx(store);
  const panelCalls = [];
  ctx.layout.selectPanel = (id) => panelCalls.push(id);
  fresh.plugin.apply(ctx);
  await settle();
  const dock = store.registrations.find((r) => r.desc.name === 'conversation.input.dock');
  assert(dock, '状态条没注册');

  engine.reset();
  engine.setDoc(fresh.doc);
  const element = () => engine.React.createElement(dock.comp, { sessionId: 's1' });
  engine.mount(element());
  await settle();
  let tree = engine.mount(element());
  await settle();
  tree = engine.mount(element());

  const searchBtn = buttonByText(tree, '搜索');
  assert(searchBtn, '找不到「搜索」按钮');
  searchBtn.props.onClick();
  assert(panelCalls.length === 0, `内联搜索不应切面板：${JSON.stringify(panelCalls)}`);
  tree = engine.mount(element());
  await settle();
  tree = engine.mount(element());
  assert(byClass(tree, 'kba-inline-search').length === 1, '点「搜索」没有展开内联搜索');
  assert(byClass(tree, 'kba-search-input').length === 1, '内联搜索没有输入框');
  assert(!buttonByText(tree, '面板'), 'dock 右侧不该再有「面板」按钮');
  const jumpBtn = byClass(tree, 'kba-jump-btn')[0];
  assert(jumpBtn, 'dock 右侧缺少「PDF 跳转 N」');
  const actionText = byClass(tree, 'kba-bar-act').map((n) => textOf(n.children).join(''));
  assert(
    /搜索/.test(actionText[0] || '') && /PDF 跳转/.test(actionText[1] || '') && /存成笔记/.test(actionText[2] || ''),
    `dock 操作顺序应为 搜索 / PDF 跳转 / 存成笔记：${actionText.join(' | ')}`
  );

  const leadBtn = buttonByText(tree, '知识管家');
  assert(leadBtn, '找不到「知识管家」打开面板按钮');
  leadBtn.props.onClick();
  assert(
    panelCalls.length === 1 && panelCalls[0] === 'knowledge-butler',
    `selectPanel 调用：${JSON.stringify(panelCalls)}`
  );
  return `search=inline（无「面板」按钮），selectPanel=${panelCalls.join(',')}`;
});

check('P16 面 A：PDF 跳转浮层 —— 空态、开关写 settings、关闭态可再开启', async () => {
  async function mountDock(data) {
    const fresh = loadBundle({ lang: 'zh-CN', data });
    const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
    fresh.plugin.apply(makeCtx(store));
    await settle();
    const dock = store.registrations.find((r) => r.desc.name === 'conversation.input.dock');
    assert(dock, '状态条没注册');
    engine.reset();
    engine.setDoc(fresh.doc);
    const element = () => engine.React.createElement(dock.comp, { sessionId: 's1' });
    engine.mount(element());
    await settle();
    let tree = engine.mount(element());
    await settle();
    tree = engine.mount(element());
    const jumpBtn = byClass(tree, 'kba-jump-btn')[0];
    assert(jumpBtn, '找不到「PDF 跳转」按钮');
    jumpBtn.props.onClick();
    // 浮层加载跳转记录是异步的：多渲染几轮把结果接住。
    for (let i = 0; i < 4; i += 1) {
      tree = engine.mount(element());
      await settle();
    }
    return { fresh, tree, element };
  }

  // 空态：0 条也能打开，提示「会自动出现」。
  const empty = await mountDock({ '/session/s1/jumps': { enabled: true, total: 0, updated: null, turns: [] } });
  const pop = byClass(empty.tree, 'kba-jump-pop');
  assert(pop.length === 1, `没打开跳转浮层；文字=${textOf(empty.tree).join(' ').slice(0, 160)}`);
  const popText = textOf(pop[0]).join(' ');
  assert(popText.includes('本对话 PDF 跳转 0'), `浮层标题不对：${popText.slice(0, 120)}`);
  assert(popText.includes('本对话还没有 PDF 跳转'), `空态文案不对：${popText.slice(0, 200)}`);

  const sw = byClass(empty.tree, 'kb-switch')[0];
  assert(sw, '浮层里没有「维护本对话」开关');
  sw.props.onClick();
  await settle();
  const posts = empty.fresh.calls.filter((c) => /\/jumps\/settings$/.test(c.url) && c.init.method === 'POST');
  assert(posts.length === 1, `POST settings 次数 ${posts.length}`);
  assert(JSON.parse(posts[0].init.body).enabled === false, `settings body=${posts[0].init.body}`);

  // 关闭态：历史保留的提示 + 「开启」按钮，点它写回 enabled=true。
  const off = await mountDock({ '/session/s1/jumps': { enabled: false, total: 2, turns: [] } });
  const offPop = byClass(off.tree, 'kba-jump-pop');
  assert(offPop.length === 1, '关闭态没打开浮层');
  const offText = textOf(offPop[0]).join(' ');
  assert(offText.includes('已关闭 · 不再维护本对话的跳转'), `关闭态文案不对：${offText.slice(0, 200)}`);
  const enableBtn = buttonByText(off.tree, '开启');
  assert(enableBtn, '关闭态没有「开启」按钮');
  enableBtn.props.onClick();
  await settle();
  const enablePosts = off.fresh.calls.filter((c) => /\/jumps\/settings$/.test(c.url) && c.init.method === 'POST');
  assert(enablePosts.length === 1, `开启 POST 次数 ${enablePosts.length}`);
  assert(JSON.parse(enablePosts[0].init.body).enabled === true, `开启 body=${enablePosts[0].init.body}`);
  return '空态 + settings 写入 + 关闭态再开启';
});

check('P16 面 C+：turnTail / assistant-actions 通过 inject 拿 sessionId（自动扫描依赖它）', async () => {
  const fresh = loadBundle({ lang: 'zh-CN' });
  const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
  fresh.plugin.apply(makeCtx(store));
  await settle();
  const ids = ['knowledge-butler-save', 'knowledge-butler-jumps', 'knowledge-butler-turn'];
  for (const id of ids) {
    const row = store.registrations.find((r) => r.desc.id === id);
    assert(row, `缺少注册 ${id}：${store.registrations.map((r) => r.desc.id).join(',')}`);
    assert(typeof row.desc.inject === 'function', `${id} 没有 inject，组件拿不到 sessionId`);
    assert(row.desc.inject('sess-1').sessionId === 'sess-1', `${id} inject(string) 没返回 sessionId`);
    assert(row.desc.inject({ sessionId: 'sess-2' }).sessionId === 'sess-2', `${id} inject(object) 没返回 sessionId`);
    assert(row.desc.inject(undefined).sessionId === undefined, `${id} 对空值不该造 sessionId`);
  }
  return '三个轮末/操作注册都通过 inject 拿到 sessionId';
});

check('P16 面 C：轮末「建议回看」—— 无跳转不渲染，有跳转 2 条 + 还有 N 页', async () => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const rows = [
    { doc_id: 'd_bach', slug: 'C011', title: 'Bach 前奏曲', book_page: 49, pdf_page: 32, anchor: 'Ex. 6.30', quote: '先从属持续音开始。' },
    { doc_id: 'd_bach', slug: 'C011', title: 'Bach 前奏曲', book_page: 124, pdf_page: 145, anchor: 'Ex. 6.31', quote: '终止式在这里解决。' },
    { doc_id: 'd_latin', slug: 'C012', title: '拉丁库资料', book_page: 4, pdf_page: 4, anchor: null, quote: '第三处。' }
  ];

  async function mountRow(data) {
    // 轮末行的自动扫描会按 500/3000/9000ms 退避重试；测试里让宿主直接回
    // scanned_at，避免留下跨用例的定时器。
    const withScan = Object.assign(
      {
        '/jumps/scan': {
          turn: 7,
          enabled: true,
          jumps: [],
          skipped: [],
          archived: 0,
          scanned_at: '2026-11-30T00:00:00Z'
        }
      },
      data
    );
    const fresh = loadBundle({ lang: 'zh-CN', data: withScan });
    const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
    fresh.plugin.apply(makeCtx(store));
    await settle();
    const row = store.registrations.find((r) => r.desc.id === 'knowledge-butler-jumps');
    assert(row, `没有注册 knowledge-butler-jumps：${store.registrations.map((r) => r.desc.id).join(',')}`);
    assert(row.desc.name === 'conversation.chat.turnTail' && row.desc.order === 90, `轮末行插槽=${JSON.stringify(row.desc)}`);
    engine.reset();
    engine.setDoc(fresh.doc);
    const element = () => engine.React.createElement(row.comp, { sessionId: 's1', turn: 7, seq: 1 });
    let tree = engine.mount(element());
    // 500ms 防抖后才 scan，再把结果渲染出来。
    await wait(600);
    await settle();
    tree = engine.mount(element());
    await settle();
    tree = engine.mount(element());
    return { fresh, tree };
  }

  const empty = await mountRow({ '/session/s1/jumps': { enabled: true, total: 0, turns: [] } });
  assert(empty.tree === null, `没有跳转时不该占高度：${textOf(empty.tree).join(' ')}`);

  const full = await mountRow({
    '/session/s1/jumps': { enabled: true, total: 3, turns: [{ turn: 7, jumps: rows }] }
  });
  const lines = byClass(full.tree, 'kba-jump-row');
  assert(lines.length === 2, `轮末行数 ${lines.length}（最多 2 条）`);
  const flat = textOf(full.tree).join(' ');
  assert(flat.includes('本轮建议回看 3 页'), `标题不对：${flat.slice(0, 140)}`);
  assert(flat.includes('书 p.49 → PDF 32'), `缺第一条映射：${flat}`);
  assert(flat.includes('书 p.124 → PDF 145'), `缺第二条映射：${flat}`);
  const more = byClass(full.tree, 'kba-jumps-more')[0];
  assert(more, '前 2 条之外的「还有 N 页」按钮没渲染');
  assert(textOf(more).join(' ').includes('还有 1 页'), `「还有 N 页」文案：${textOf(more).join(' ')}`);
  const scan = full.fresh.calls.filter((c) => /\/jumps\/scan$/.test(c.url) && c.init.method === 'POST');
  assert(scan.length >= 1, '轮末没有触发 jumps/scan');
  assert(JSON.parse(scan[0].init.body).turn === 7, `scan body=${scan[0].init.body}`);
  return '空态不渲染；3 条渲染 2 条 + 还有 1 页';
});

check('P2-08 资料页：行内不再有 OCR 按钮，勾选后走批量 OCR；状态列显示质检分/引用解析率', async () => {
  const docsPayload = {
    docs: [
      {
        doc_id: 'd_scan',
        slug: 'C019',
        title: '扫描件（无文本层）',
        format: 'pdf',
        chars: 0,
        pages: 514,
        status: 'needs_ocr',
        updated_at: 1700000000000,
        text_source: 'none',
        ocr: null,
        quality: null,
        anchors: 0,
        chunks: 0,
        vectors: 0,
        vector_status: 'no_chunks',
        needs_vectors: false
      },
      {
        doc_id: 'd_layer',
        slug: 'C057',
        title: 'PDF 文本层',
        format: 'pdf',
        chars: 36964,
        pages: 24,
        status: 'done',
        updated_at: 1700000000000,
        text_source: 'text_layer',
        ocr: null,
        quality: null,
        anchors: 0,
        chunks: 35,
        vectors: 35,
        vector_status: 'ok',
        needs_vectors: false
      },
      {
        doc_id: 'd_scanocr',
        slug: 'C090',
        title: 'JSTOR 扫描件（自带 OCR 叠层）',
        format: 'pdf',
        chars: 37076,
        pages: 24,
        status: 'done',
        updated_at: 1700000000000,
        text_source: 'scan_ocr',
        scan_pdf: true,
        ocr: null,
        quality: null,
        anchors: 0,
        chunks: 35,
        vectors: 35,
        vector_status: 'ok',
        needs_vectors: false
      },
      {
        doc_id: 'd_ocr',
        slug: 'C088',
        title: 'OCR 过的书',
        format: 'pdf',
        chars: 128400,
        pages: 164,
        status: 'done',
        updated_at: 1700000000000,
        text_source: 'ocr',
        ocr: { passed: false, score: 0.833, reviewed: true },
        quality: {
          score: 0.833,
          passed: false,
          reviewed: true,
          pages: 164,
          checks: 6,
          checks_ok: 5,
          citation_rate: 97.62,
          refs: 42,
          resolved: 41,
          anchors: 40,
          summary: '5/6 项通过'
        },
        anchors: 40,
        chunks: 900,
        vectors: 900,
        vector_status: 'ok',
        needs_vectors: false
      }
    ],
    total: 4,
    embedding: { model: 'BAAI/bge-m3', dim: 1024, has_key: true },
    vectors: { missing_docs: 0, missing_chunks: 0, mismatch_docs: 0, needs_backfill: false, needs_rebuild: false }
  };
  // 后台批次的假数据：资料页要能画出进度条（整批在后台跑，只有 toast 不够）。
  const batchPayload = {
    batches: [
      {
        id: 'b-test-0001',
        state: 'stage1',
        count: 2,
        counts: { running: 1, pending: 1 },
        progress: 63,
        finished: 0,
        current_book: {
          doc_id: 'd_scan',
          slug: 'C019',
          title: '扫描件（无文本层）',
          status: 'running',
          progress: 63,
          page: 52,
          total: 164
        },
        stage1_session_id: 'sess-1',
        stage2_session_id: null,
        gate_ok: false,
        error: null
      }
    ]
  };
  const fresh = loadBundle({
    lang: 'zh-CN',
    data: { '/collections/C011/docs': docsPayload, '/ocr/batches': batchPayload }
  });
  const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
  fresh.plugin.apply(makeCtx(store));
  await settle();
  const main = store.registrations.find((r) => r.desc.name === 'main');
  assert(main, '面板没注册');

  engine.reset();
  engine.setDoc(fresh.doc);
  const host = makeCtx({ effects: [], injections: [], injectOffs: [], registrations: [], locale: null });
  const appElement = main.comp({ host });
  let tree = engine.mount(appElement);
  await settle();
  tree = engine.mount(appElement);

  const sourcesNav = buttonByText(tree, '资料');
  assert(sourcesNav, '找不到「资料」导航');
  sourcesNav.props.onClick();
  // 列表是 fetch 回来才画的：多挂几轮等它落定。
  let rows = [];
  for (let i = 0; i < 6 && rows.length === 0; i += 1) {
    await settle();
    tree = engine.mount(appElement);
    rows = byClass(tree, 'kbx-doc-row');
  }
  assert(rows.length === 4, `资料行数 ${rows.length}`);

  // 1) 行内只留删除（和运行中进度），不再有「OCR」按钮。
  const rowLabels = [];
  rows.forEach((row) => {
    byClass(row, 'kb-btn').forEach((btn) => rowLabels.push(textOf(btn.children).join(' ').trim()));
  });
  assert(
    !rowLabels.some((label) => label.toUpperCase() === 'OCR'),
    `行内还能看到 OCR 按钮：${JSON.stringify(rowLabels)}`
  );

  // 2) 状态列把「正文多脏」摆出来：质检分 + 引用解析率；没质检的明说未质检。
  const flat = textOf(tree).join(' ');
  assert(/质检 5\/6/.test(flat), `没显示质检通过项：${flat.slice(0, 400)}`);
  assert(/引用 97\.6%/.test(flat), `没显示引用解析率：${flat.slice(0, 400)}`);
  assert(/未质检/.test(flat), `文本层那行没标未质检：${flat.slice(0, 400)}`);
  const qualityRow = byClass(tree, 'kbx-doc-quality').find((n) => textOf(n.children).join(' ').includes('质检 5/6'));
  assert(qualityRow, '找不到质量那一行');
  assert(
    String(qualityRow.props.className || '').includes('is-warn'),
    `质检没过却没标 warn：${qualityRow.props.className}`
  );

  // 2b) 扫描件自带的 OCR 叠层不能只写「已索引」：要明确标出「待核 OCR」。
  assert(/待核 OCR/.test(flat), `扫描件那行没标待核 OCR：${flat.slice(0, 500)}`);
  const scanSrc = byClass(tree, 'kbx-doc-src').find((n) => textOf(n.children).join(' ').includes('扫描件'));
  assert(scanSrc, '找不到扫描件的来源标记');
  assert(String(scanSrc.props.className || '').includes('is-warn'), `扫描件来源没标 warn：${scanSrc.props.className}`);

  // 3) 批量 OCR 由勾选驱动：一开始禁用，勾一本之后可用且带计数。
  // 顶栏还有个「批量 OCR 63%」的常驻入口按钮，所以这里只认工具条里的 .kb-btn。
  const batchButton = () => {
    let hit = null;
    walk(tree, (node) => {
      if (hit) return;
      if (node.type !== 'button') return;
      const cls = String(node.props.className || '');
      if (!cls.includes('kb-btn')) return;
      if (textOf(node.children).join(' ').includes('批量 OCR')) hit = node;
    });
    return hit;
  };
  assert(batchButton() && batchButton().props.disabled === true, '没勾选时批量 OCR 应是禁用');
  // 只数行内的勾选框（表头那个是全选，见下一条断言）。
  const boxes = rows
    .map((row) => {
      let found = null;
      walk(row, (node) => {
        if (!found && node.type === 'input' && node.props.type === 'checkbox') found = node;
      });
      return found;
    })
    .filter(Boolean);
  assert(boxes.length === 4, `可勾选的行 ${boxes.length}（PDF 都应能勾）`);
  boxes[0].props.onChange({ target: { checked: true }, stopPropagation() {} });
  await settle();
  tree = engine.mount(appElement);
  await settle();
  tree = engine.mount(appElement);
  const enabled = batchButton();
  assert(enabled, '勾选后找不到批量 OCR 按钮');
  assert(enabled.props.disabled === false, '勾选后批量 OCR 仍禁用');
  assert(
    textOf(enabled.children).join(' ').includes('（1）'),
    `批量 OCR 没带选中计数：${textOf(enabled.children).join(' ')}`
  );

  // 4) 表头有「全选」：一次勾中所有可 OCR 的 PDF。
  const headerCheck = (() => {
    const head = byClass(tree, 'kbx-doc-thead')[0];
    if (!head) return null;
    let found = null;
    walk(head, (node) => {
      if (!found && node.type === 'input' && node.props.type === 'checkbox') found = node;
    });
    return found;
  })();
  assert(headerCheck, '表头没有全选勾选框');
  assert(String(headerCheck.props.title || '').includes('4'), `全选标题没写数量：${headerCheck.props.title}`);
  headerCheck.props.onChange({ target: { checked: true } });
  await settle();
  tree = engine.mount(appElement);
  await settle();
  tree = engine.mount(appElement);
  const afterAll = batchButton();
  assert(
    textOf(afterAll.children).join(' ').includes('（4）'),
    `全选后按钮没变成 4：${textOf(afterAll.children).join(' ')}`
  );
  // 5) 后台批量 OCR 要有进度条：整体百分比 + 正在处理那本的页码。
  let batchBar = null;
  for (let i = 0; i < 6 && !batchBar; i += 1) {
    await settle();
    tree = engine.mount(appElement);
    batchBar = byClass(tree, 'kbx-batchbar')[0] || null;
  }
  assert(batchBar, '资料页没有批次进度条');
  const barText = textOf(batchBar.children).join(' ');
  assert(/63%/.test(barText), `进度条没写百分比：${barText.slice(0, 300)}`);
  assert(/识别中/.test(barText), `有 current_book 时应显示「识别中」：${barText.slice(0, 300)}`);
  assert(/p\.52\/164/.test(barText), `没显示正在处理的页码：${barText.slice(0, 300)}`);
  const track = byClass(batchBar.children[0] ? batchBar : tree, 'kbx-progress')[0];
  assert(track, '没有进度条轨道');
  assert(String(track.props['aria-valuenow']) === '63', `aria-valuenow=${track.props['aria-valuenow']}`);
  const fill = byClass(batchBar, 'kbx-progress-bar')[0];
  assert(fill && String(fill.props.style.width) === '63%', `填充宽度=${fill && fill.props.style.width}`);

  return `${rows.length} 行都没行内 OCR；质量=质检 5/6·引用 97.6% + 待核 OCR；勾 1 本=${textOf(enabled.children).join(
    ' '
  )}；全选=${textOf(afterAll.children).join(' ')}；批次进度=${barText.replace(/\s+/g, ' ').trim().slice(0, 80)}`;
});

check('P2-15 待处理：源码契约（all=1 / release→archive / 重开 / 徽标 / 无背景色）', () => {
  const dataSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', '30-data.js'), 'utf8');
  const shellSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', '40-shell.js'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'client', 'src', '30-data.css'), 'utf8');
  const bundleSrc = fs.readFileSync(BUNDLE, 'utf8');
  // 队列必须拉 all=1：只用 active=1 的话 done 批次会从待处理页消失。
  assert(dataSrc.includes('KBApi.qs({ all: 1 })'), '待处理队列没有用 all=1 拉全部批次');
  assert(dataSrc.includes("'/release'"), '没有 release 调用');
  assert(dataSrc.includes("'/archive'"), '放行之后没有接 archive');
  assert(dataSrc.includes("'/stage2/reopen'"), '没有重开阶段 2');
  assert(dataSrc.includes('pending_count'), '没有消费服务端的 pending_count');
  assert(
    dataSrc.includes("typeof f.waivable === 'boolean'"),
    'verify findings 没有按服务端 waivable 归一化（blocking 软项会被误禁用）'
  );
  assert(
    dataSrc.includes("if (p.override) body.override = true") &&
      dataSrc.includes("if (p.acknowledge) body.acknowledge"),
    'release 队列没有把 override/acknowledge 转发给服务端'
  );
  assert(
    dataSrc.includes('override: hardSelected.length > 0'),
    '放行表单没有按硬项勾选生成 override'
  );
  assert(shellSrc.includes("t('nav.pending'"), '外壳没有用 nav.pending 的本地化文案');
  assert(shellSrc.includes('kb-nav-badge'), '导航没有数量徽标');
  assert(
    bundleSrc.includes('kbx-pending-history') && bundleSrc.includes('kb-nav-badge'),
    '构建产物里没有待处理视图'
  );
  const cssTail = cssSrc.slice(cssSrc.indexOf('/* ---------- 待处理'));
  assert(cssTail.length > 500, '找不到待处理的样式块');
  assert(!/background\s*:/.test(cssTail), '待处理样式里出现了 background（不引入新底色）');
  assert(cssTail.includes('kb-nav-badge'), '徽标样式不在允许修改的 30-data.css 里');
  return 'all=1 → release → archive；重开阶段 2；pending_count；徽标；CSS 无 background';
});

check(
  'P2-16 待处理视图：徽标 / parked 书 / 历史折叠 / 证据 / 放行表单（理由必填、豁免项、release→archive）',
  async () => {
    const batchId = 'b-pend-9';
    const listPayload = {
      pending_count: 1,
      batches: [
        {
          id: batchId,
          state: 'done',
          store: 'st_1',
          collection: 'C011',
          count: 3,
          counts: { archived: 2, parked: 1, ocr_done: 0, failed: 0 },
          pending_count: 1,
          stage2_session_id: 'sess-stage2',
          updated_at: '2026-11-29T10:00:00Z'
        },
        {
          id: 'b-old-3',
          state: 'done',
          store: 'st_1',
          collection: 'C011',
          count: 2,
          counts: { archived: 2 },
          updated_at: '2026-11-28T09:00:00Z'
        }
      ]
    };
    const detailPayload = {
      id: batchId,
      state: 'done',
      books: [
        {
          doc_id: 'd_park',
          title: '扫描本《赋格的艺术》',
          status: 'parked',
          park_reason: '原书装订处被裁切，p.17 缺页',
          verify: {
            ok: false,
            markers: 163,
            expected_pages: 164,
            missing_pages: [],
            extra_pages: [],
            duplicate_pages: [],
            nul: false,
            qa_passed: true,
            findings: [
              {
                id: 'qa:reference_resolution',
                title: '引用解析率 未达标',
                detail: '正文引用 328 条，解析 277 条',
                blocking: true,
                waivable: true
              }
            ],
            checked_at: '2026-11-29T09:58:00Z'
          }
        },
        { doc_id: 'd_arch1', title: '已归档甲', status: 'archived' },
        { doc_id: 'd_arch2', title: '已归档乙', status: 'archived' }
      ]
    };
    const fresh = loadBundle({
      lang: 'zh-CN',
      data: {
        '/ocr/batches?all=1': listPayload,
        '/ocr/batches/b-pend-9': detailPayload
      }
    });
    const store = { effects: [], injections: [], injectOffs: [], registrations: [], locale: null };
    fresh.plugin.apply(makeCtx(store));
    await settle();
    const main = store.registrations.find((r) => r.desc.name === 'main');
    assert(main, '面板没注册');

    engine.reset();
    engine.setDoc(fresh.doc);
    const host = makeCtx({ effects: [], injections: [], injectOffs: [], registrations: [], locale: null });
    const appElement = main.comp({ host });
    let tree = engine.mount(appElement);
    await settle();
    tree = engine.mount(appElement);

    // 1) 导航徽标只显示有数的「待处理」，数字来自 pending_count。
    let badge = null;
    for (let i = 0; i < 8 && !badge; i += 1) {
      await settle();
      tree = engine.mount(appElement);
      badge = byClass(tree, 'kb-nav-badge')[0] || null;
    }
    assert(badge, '待处理导航没有数量徽标（pending_count=1）');
    assert(
      textOf(badge.children).join('').trim() === '1',
      `徽标数字异常：${textOf(badge.children).join('')}`
    );

    const pendingNav = buttonByText(tree, '待处理');
    assert(pendingNav, '找不到「待处理」导航');
    pendingNav.props.onClick();
    tree = engine.mount(appElement);

    let batchSections = [];
    for (let i = 0; i < 8 && batchSections.length === 0; i += 1) {
      await settle();
      tree = engine.mount(appElement);
      batchSections = byClass(tree, 'kbx-pending-batch');
    }
    assert(batchSections.length === 1, `待处理批次区 ${batchSections.length} 个（全归档的 done 批次应折叠）`);
    assert(byClass(tree, 'kbx-pending').length === 1, '待处理视图根节点没挂 .kbx-pending');

    // 2) 只列还要人管的书：parked 那本；已归档的两本收成计数。
    let bookRows = [];
    for (let i = 0; i < 8 && bookRows.length === 0; i += 1) {
      await settle();
      tree = engine.mount(appElement);
      bookRows = byClass(tree, 'kbx-pending-book');
    }
    assert(bookRows.length === 1, `书行 ${bookRows.length}（只有 parked 那本该出现）`);
    let flat = textOf(tree).join(' ');
    assert(flat.includes('扫描本《赋格的艺术》'), `没显示书名：${flat.slice(0, 240)}`);
    assert(flat.includes('原书装订处被裁切'), '没显示 park_reason');
    assert(/引用解析率 未达标/.test(flat), '没显示可豁免的阻塞项：' + flat.slice(0, 300));
    assert(flat.includes('可豁免'), '没标可豁免项');
    assert(/已归档 2/.test(flat), '没显示已归档计数');
    assert(flat.includes('已搁置'), '没显示书的 parked 状态');

    // 3) 全归档的 done 批次折叠进历史，默认收起。
    assert(byClass(tree, 'kbx-pending-history').length === 1, '没有历史批次区');
    assert(byClass(tree, 'kbx-pending-historyrow').length === 0, '历史默认应收起');
    const historyHead = buttonByText(tree, '历史批次');
    assert(historyHead, '历史区没有展开按钮');
    historyHead.props.onClick();
    tree = engine.mount(appElement);
    await settle();
    tree = engine.mount(appElement);
    assert(byClass(tree, 'kbx-pending-historyrow').length === 1, '展开后没有历史批次行');

    // 4) 查看证据：GET /verify，硬项和可豁免项分组。
    const evidenceBtn = buttonByText(tree, '查看证据');
    assert(evidenceBtn, '找不到「查看证据」');
    evidenceBtn.props.onClick();
    tree = engine.mount(appElement);
    let evidence = null;
    for (let i = 0; i < 8 && !evidence; i += 1) {
      await settle();
      tree = engine.mount(appElement);
      evidence = byClass(tree, 'kbx-pending-evidence')[0] || null;
    }
    assert(evidence, '证据区没展开');
    assert(
      fresh.calls.some((c) => c.url.includes('/books/d_park/verify')),
      '证据区没请求 /verify'
    );
    const evidenceText = textOf(evidence).join(' ');
    assert(evidenceText.includes('硬项（必须修）'), `证据里没有硬项分区：${evidenceText.slice(0, 200)}`);
    assert(evidenceText.includes('可豁免项'), '证据里没分组可豁免项');
    assert(evidenceText.includes('引用解析率 未达标'), `证据里没有引用解析项：${evidenceText.slice(0, 200)}`);

    // 5) 重开阶段 2：done 批次可用，POST .../stage2/reopen。
    const reopenBtn = buttonByText(tree, '重开阶段 2');
    assert(reopenBtn, '找不到「重开阶段 2」');
    assert(reopenBtn.props.disabled === false, 'done 批次的重开按钮不该禁用');
    reopenBtn.props.onClick();
    for (let i = 0; i < 8 && !fresh.calls.some((c) => c.url.includes('/stage2/reopen')); i += 1) {
      await settle();
      tree = engine.mount(appElement);
    }
    assert(fresh.calls.some((c) => c.url.includes('/stage2/reopen')), '没发重开阶段 2 请求');

    // 6) 放行表单是内联的（不用 alert/confirm）。
    const releaseBtn = buttonByText(tree, '放行并归档');
    assert(releaseBtn, '找不到「放行并归档」');
    releaseBtn.props.onClick();
    tree = engine.mount(appElement);
    let form = null;
    for (let i = 0; i < 8 && !form; i += 1) {
      await settle();
      tree = engine.mount(appElement);
      form = byClass(tree, 'kbx-pending-form')[0] || null;
    }
    assert(form, '放行表单没展开（应为内联表单）');

    // 理由必填：空着点提交不能发 release。
    const releasePosts = () =>
      fresh.calls.filter(
        (c) => String(c.init.method || '').toUpperCase() === 'POST' && c.url.includes('/release')
      );
    const submitBtn = () => buttonByText(tree, '确认放行并归档');
    assert(submitBtn(), '表单里没有确认按钮');
    assert(submitBtn().props.disabled === true, '理由为空时确认按钮应禁用');
    assert(releasePosts().length === 0, '理由为空却发了 release');

    // 填理由（默认操作人「本地用户」）。
    let textarea = null;
    walk(tree, (n) => {
      if (!textarea && n.type === 'textarea') textarea = n;
    });
    assert(textarea, '没有理由输入框');
    // KBUI.Textarea 的 props.onChange 收的是原生 event，要按 DOM 的形状喂。
    textarea.props.onChange({ target: { value: '原书装订裁切，正文已人工核对' } });
    tree = engine.mount(appElement);
    await settle();
    tree = engine.mount(appElement);
    let byInput = null;
    walk(tree, (n) => {
      if (!byInput && n.type === 'input' && String(n.props.className || '').includes('kb-input')) {
        byInput = n;
      }
    });
    assert(byInput, '没有操作人输入框');
    assert(byInput.props.value === '本地用户', `操作人默认值=${byInput.props.value}`);
    assert(submitBtn().props.disabled === true, '未勾选阻塞项时确认按钮应禁用');

    // 可豁免项可勾，并进 release 的 waived。
    const formNode = byClass(tree, 'kbx-pending-form')[0];
    assert(formNode, '表单节点丢了');
    const boxes = [];
    walk(formNode, (n) => {
      if (n.type === 'input' && n.props.type === 'checkbox') boxes.push(n);
    });
    assert(boxes.length === 1, `finding 复选 ${boxes.length} 个（只应有引用解析可豁免项）`);
    assert(boxes[0].props.disabled === false, '可豁免项被错误禁用');
    assert(submitBtn().props.disabled === true, '未勾选阻塞项时确认按钮应禁用');
    boxes[0].props.onChange({ target: { checked: true } });
    tree = engine.mount(appElement);
    await settle();
    tree = engine.mount(appElement);
    const boxesAfter = [];
    walk(byClass(tree, 'kbx-pending-form')[0], (n) => {
      if (n.type === 'input' && n.props.type === 'checkbox') boxesAfter.push(n);
    });
    assert(boxesAfter[0].props.checked === true, '可豁免项勾选后没生效');
    assert(submitBtn().props.disabled === false, '勾选后确认按钮仍禁用');

    // 提交：先 release 再 archive，理由/操作人/豁免项都进 body。
    assert(buttonByText(tree, '确认放行并归档'), '勾选后确认按钮不见了');
    buttonByText(tree, '确认放行并归档').props.onClick();
    for (let i = 0; i < 8 && !fresh.calls.some((c) => c.url.includes('/archive')); i += 1) {
      await settle();
      tree = engine.mount(appElement);
    }
    const posts = fresh.calls.filter((c) => String(c.init.method || '').toUpperCase() === 'POST');
    const relIdx = posts.findIndex((c) => c.url.includes('/release'));
    const arcIdx = posts.findIndex((c) => c.url.includes('/archive'));
    assert(relIdx >= 0, '没发 release');
    assert(arcIdx > relIdx, `release / archive 顺序不对：${posts.map((c) => c.url).join(' , ')}`);
    const relBody = JSON.parse(posts[relIdx].init.body);
    assert(relBody.reason === '原书装订裁切，正文已人工核对', `release reason=${relBody.reason}`);
    assert(relBody.by === '本地用户', `release by=${relBody.by}`);
    assert(
      Array.isArray(relBody.waived) && relBody.waived.length === 1 && relBody.waived[0] === 'qa:reference_resolution',
      `release waived=${JSON.stringify(relBody.waived)}`
    );
    const arcBody = JSON.parse(posts[arcIdx].init.body);
    assert(
      arcBody && typeof arcBody === 'object' && Object.keys(arcBody).length === 0,
      `archive body 应为空对象：${posts[arcIdx].init.body}`
    );
    await settle();
    tree = engine.mount(appElement);
    assert(byClass(tree, 'kbx-pending-form').length === 0, '成功后放行表单应关闭');
    assert(
      fresh.calls.filter((c) => c.url.includes('/ocr/batches?all=1')).length >= 2,
      '成功后没有重新拉批次列表'
    );

    return '徽标=1；1 本 parked（多页可豁免）；历史 1 个默认折叠；证据 GET /verify；空理由拦住 POST；未勾选时按钮禁用；release→archive（waived=qa:reference_resolution、by=本地用户）';
  }
);

for (const item of TESTS) {
  await runCheck(item.name, item.fn);
}
console.log(`\n${failed === 0 ? '✔' : '✗'} 客户端装配 ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
