/**
 * 客户端 bundle 的装配测试。
 *
 * 不跑浏览器：只模拟 DSH 的 window.__ModuleLoader__ + 一个最小 React，
 * 确认 client/index.js：
 *   - 能解析并调用 factory（没有 import/export、没有裸奔的 window 依赖）；
 *   - 返回的插件对象带 apply/inject；
 *   - apply(ctx) 会注册 locale、main 与 sidebar.panellist 三个插槽；
 *   - 禁用（effect 清理）后插槽能全部撤销。
 *
 * 用法：node tests/client.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BUNDLE = path.join(ROOT, 'client', 'index.js');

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

/* 最小 React：只要能把组件当函数调用、能创建元素就够。 */
const React = {
  createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children: children.length ? children : props && props.children } };
  },
  Fragment: Symbol('Fragment'),
  useState(init) {
    return [typeof init === 'function' ? init() : init, () => {}];
  },
  useEffect() {},
  useMemo(fn) {
    return fn();
  },
  useCallback(fn) {
    return fn;
  },
  useRef(v) {
    return { current: v };
  }
};

const registrations = [];
const effects = [];
const injectOffs = [];
const styleNodes = [];
let localeRegistered = null;

const ctx = {
  effect(fn, label) {
    effects.push({ label, off: fn() });
  },
  locale: {
    register(ns, dict) {
      localeRegistered = { ns, dict };
    },
    bind() {
      return (key) => key;
    }
  },
  slots: {
    inject(name, fn) {
      registrations.push({ kind: 'inject', name });
      const off = fn();
      // 真实 DSH 里 inject 的回调返回值就是这块注册的清理函数，
      // 由插槽服务在卸载时调用；这里原样收着，供清理测试使用。
      injectOffs.push(() => {
        if (typeof off === 'function') off();
      });
    },
    register(desc, comp) {
      registrations.push({ kind: 'register', desc, comp });
      return () => {
        const i = registrations.findIndex((r) => r.kind === 'register' && r.desc === desc);
        if (i >= 0) registrations.splice(i, 1);
      };
    }
  },
  layout: {
    selectPanel() {},
    toggleSidebar() {}
  },
  theme: { mode: 'light' }
};

const src = fs.readFileSync(BUNDLE, 'utf8');

check('client/index.js 通过 __ModuleLoader__ 装载', () => {
  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(mod) {
          loaded = mod;
        }
      }
    },
    document: {
      head: {
        appendChild(node) {
          styleNodes.push(node);
        }
      },
      createElement() {
        return { setAttribute() {}, appendChild() {}, style: {} };
      },
      querySelector() {
        return null;
      },
      getElementById() {
        return null;
      },
      addEventListener() {},
      body: { appendChild() {}, classList: { add() {}, remove() {} } }
    },
    localStorage: { getItem() {}, setItem() {}, removeItem() {} }
  };
  const fn = new Function('window', 'document', 'localStorage', 'navigator', src);
  fn(sandbox.window, sandbox.document, sandbox.localStorage, { userAgent: 'node' });
  assert(loaded, '没有调用 __ModuleLoader__.load');
  assert(loaded.id === '@local/dsh-knowledge-butler', `id=${loaded.id}`);
  assert(typeof loaded.factory === 'function', 'factory 不是函数');
  globalThis.__kbModule = loaded;
  return `id=${loaded.id}`;
});

check('factory(require) 返回带 apply/inject 的插件', () => {
  const plugin = globalThis.__kbModule.factory((name) => (name === 'react' ? React : {}));
  assert(typeof plugin.apply === 'function', 'apply 不是函数');
  assert(Array.isArray(plugin.inject) && plugin.inject.includes('slots'), `inject=${plugin.inject}`);
  globalThis.__kbPlugin = plugin;
  return `inject=${plugin.inject.join(',')}`;
});

check('apply(ctx) 注册 locale 与两个插槽', () => {
  globalThis.__kbPlugin.apply(ctx);
  assert(localeRegistered && localeRegistered.ns === 'knowledge-butler', '没注册 locale 命名空间');
  const names = registrations.filter((r) => r.kind === 'register').map((r) => r.desc.name);
  assert(names.includes('main'), `缺少 main：${names.join(',')}`);
  assert(names.includes('sidebar.panellist'), `缺少 sidebar.panellist：${names.join(',')}`);
  const main = registrations.find((r) => r.kind === 'register' && r.desc.name === 'main');
  assert(main.desc.key === 'knowledge-butler', `main.key=${main.desc.key}`);
  const side = registrations.find((r) => r.kind === 'register' && r.desc.name === 'sidebar.panellist');
  assert(side.desc.id === 'knowledge-butler', `panellist.id=${side.desc.id}`);
  assert(typeof side.desc.label === 'function', 'panellist.label 不是函数');
  assert(typeof side.comp === 'function', 'panellist 图标不是函数组件');
  return `main.key=${main.desc.key}, order=${side.desc.order}`;
});

check('图标是 20×20 线条书本（currentColor）', () => {
  const side = registrations.find((r) => r.kind === 'register' && r.desc.name === 'sidebar.panellist');
  const el = side.comp({ size: 20, active: true });
  // panellist 的组件是一层包装，真正的 <svg> 由 SidebarIcon 渲染。
  const svgEl = typeof el.type === 'function' ? el.type(el.props) : el;
  const svg = JSON.stringify(svgEl);
  assert(svg.includes('0 0 20 20'), 'viewBox 不是 0 0 20 20');
  assert(svg.includes('currentColor'), '没有用 currentColor');
  assert(svg.includes('1.5') || svg.includes('strokeWidth'), '缺少描边宽度');
  return 'stroke=currentColor';
});

check('effect 清理后插槽全部撤销', () => {
  const before = registrations.filter((r) => r.kind === 'register').length;
  assert(injectOffs.length >= 2, `只登记了 ${injectOffs.length} 个插槽注入`);
  for (const off of injectOffs.reverse()) off();
  const after = registrations.filter((r) => r.kind === 'register').length;
  assert(after === 0, `还剩下 ${after} 个注册（之前 ${before}）`);
  return `${before} → 0`;
});

check('样式只在首次 apply 注入一次', () => {
  assert(styleNodes.length >= 1, 'apply 没有注入 <style>');
  const before = styleNodes.length;
  const ctx2 = {
    ...ctx,
    effect: (fn) => {
      effects.push({ label: 'second', off: fn() });
    },
    slots: {
      inject: (name, fn) => fn(),
      register: () => () => {}
    }
  };
  globalThis.__kbPlugin.apply(ctx2);
  assert(styleNodes.length === before, `重复 apply 又注入了 ${styleNodes.length - before} 个 <style>`);
  return `${before} 个 <style>`;
});

console.log(`\n${failed === 0 ? '✔' : '✗'} 客户端装配 ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
