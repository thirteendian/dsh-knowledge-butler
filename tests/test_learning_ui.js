/**
 * 独立学习脉络图的纯前端 / 沙箱测试。
 *
 * 不启动浏览器、不连接 daemon、不调用真实 API；所有输入均为 mock DTO。
 * 这些用例验证组件结构、状态与回调，不是 live DSH 的视觉或集成验收。
 *
 * 用法：node tests/test_learning_ui.js
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SOURCE = path.join(ROOT, 'client', 'src', '47-learning.js');
const STYLES = path.join(ROOT, 'client', 'src', '47-learning.css');

let passed = 0;
let failed = 0;
function assert(condition, message) {
  if (!condition) throw new Error(message || 'assert failed');
}
function eq(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
}
function check(name, fn) {
  try {
    const extra = fn();
    passed += 1;
    console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${error && error.stack ? error.stack : error}`);
  }
}

/* 只实现本组件用到的 React API，但 state 更新会触发真实重渲染。 */
function createHooks() {
  const cells = [];
  let index = 0;
  let dirty = false;
  const React = {
    createElement(type, props, ...children) {
      const merged = { ...(props || {}) };
      if (children.length === 1) merged.children = children[0];
      else if (children.length > 1) merged.children = children;
      return { type, props: merged };
    },
    useState(initial) {
      const at = index++;
      if (!(at in cells)) cells[at] = { value: typeof initial === 'function' ? initial() : initial };
      const cell = cells[at];
      return [
        cell.value,
        (next) => {
          const value = typeof next === 'function' ? next(cell.value) : next;
          if (!Object.is(value, cell.value)) {
            cell.value = value;
            dirty = true;
          }
        }
      ];
    },
    useRef(initial) {
      const at = index++;
      if (!(at in cells)) cells[at] = { ref: { current: initial } };
      return cells[at].ref;
    }
  };
  return {
    React,
    begin() { index = 0; },
    dirty() { return dirty; },
    clearDirty() { dirty = false; }
  };
}

function flatten(value, out = []) {
  if (Array.isArray(value)) value.forEach((item) => flatten(item, out));
  else if (value !== undefined && value !== null && value !== false && value !== true) out.push(value);
  return out;
}

function textOf(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    node.forEach((item) => textOf(item, out));
    return out;
  }
  if (node.children) textOf(node.children, out);
  return out;
}

function createRuntime(initialProps) {
  const source = fs.readFileSync(SOURCE, 'utf8');
  const hooks = createHooks();
  // 故意不注入 KBApi、window、document、fetch：组件若偷偷接 API 会直接失败。
  const factory = new Function('React', 'KBUI', `${source}\nreturn KBLearning;`);
  const KBLearning = factory(hooks.React, {
    t(_key, fallback) { return fallback; }
  });
  let props = initialProps || {};
  let tree = null;
  const focused = [];

  function materialize(element) {
    if (element === null || element === undefined || typeof element !== 'object') return element;
    if (Array.isArray(element)) return element.map(materialize);
    if (typeof element.type === 'function') return materialize(element.type(element.props || {}));
    const node = {
      type: element.type,
      props: { ...(element.props || {}) },
      children: []
    };
    const children = node.props.children;
    delete node.props.children;
    node.children = flatten(children).map(materialize);
    if (typeof node.props.ref === 'function') {
      node.fake = {
        tagName: String(node.type).toUpperCase(),
        focused: 0,
        focus() {
          this.focused += 1;
          focused.push(this);
        }
      };
      node.props.ref(node.fake);
    }
    return node;
  }

  function render() {
    hooks.begin();
    tree = materialize(KBLearning.Graph(props));
    hooks.clearDirty();
  }
  function flush() {
    let count = 0;
    do {
      render();
      count += 1;
      if (count > 20) throw new Error('重渲染超过 20 次，疑似死循环');
    } while (hooks.dirty());
  }
  function all(predicate, node = tree, out = []) {
    if (!node || typeof node !== 'object') return out;
    if (Array.isArray(node)) {
      node.forEach((item) => all(predicate, item, out));
      return out;
    }
    if (predicate(node)) out.push(node);
    if (node.children) node.children.forEach((item) => all(predicate, item, out));
    return out;
  }
  function one(predicate) {
    return all(predicate)[0] || null;
  }
  function domains() {
    return all((node) => node.type === 'button' && node.props['data-domain-id']);
  }
  function evidence(id) {
    return one((node) => node.props['data-evidence-id'] === id);
  }
  render();
  return {
    KBLearning,
    flush,
    domains,
    evidence,
    all,
    one,
    focused,
    text: () => textOf(tree).join(' '),
    tree: () => tree,
    setProps(next) {
      props = { ...props, ...next };
      flush();
    }
  };
}

function mockDTO() {
  return {
    pattern: {
      id: 'rule-of-octave',
      title: 'Rule of the Octave',
      description: '同一音阶模式的联合训练',
      meta: '本周 · 3 个学习域'
    },
    domains: [
      {
        id: 'partimento',
        label: 'Partimento',
        status: 'learning',
        progressSource: 'direct',
        progressLabel: '3 次直接训练',
        summary: '能在低音上实现音阶和声。',
        relation: { type: 'realizes', label: '和声实现' },
        evidence: [
          { id: 'pdf-1', kind: 'pdf', label: 'Ex. 2.14', detail: '书 p.49 · PDF p.64', docId: 'C011', bookPage: 49, pdfPage: 64 },
          { id: 'note-1', kind: 'note', label: '本次摘要', noteId: 'note-1' },
          { id: 'cite-1', kind: 'citation', label: 'C011 p.49', slug: 'C011', page: 49 },
          { id: 'run-1', kind: 'training', label: '第 3 次实现记录' }
        ]
      },
      {
        id: 'counterpoint',
        label: 'Counterpoint',
        status: 'review',
        progressSource: 'derived',
        progressLabel: '由和声实现派生',
        relation: { type: 'derived', label: '声部约束' },
        evidence: [{ id: 'counterpoint-run', kind: 'training', label: '二声部复练' }]
      },
      {
        id: 'solfeggio',
        label: 'Solfeggio',
        status: 'mastered',
        progressSource: 'direct',
        relation: { type: 'sings', label: '唱名训练' },
        evidence: [{ id: 'solfeggio-run', kind: 'training', label: '视唱录音' }]
      }
    ],
    training: {
      status: 'partial',
      summary: '两域已处理，一域写入失败；失败域已回滚。',
      changes: [
        { domainId: 'partimento', from: 'learning', to: 'review', status: 'applied', message: '已记录直接训练证据。' },
        { domainId: 'counterpoint', from: 'review', to: 'mastered', status: 'failed', message: '版本冲突，未写入。' },
        { domainId: 'solfeggio', from: 'mastered', to: 'learning', status: 'rolled_back', message: '已恢复训练前状态。' }
      ]
    }
  };
}

function keyEvent(key) {
  return {
    key,
    prevented: false,
    preventDefault() { this.prevented = true; }
  };
}

console.log('\n学习脉络图：mock DTO / 纯前端沙箱（不是 live 验收）');

check('空数据与空学习域都有明确空态', () => {
  const empty = createRuntime({ data: null });
  assert(empty.text().includes('还没有可显示的学习脉络'), empty.text());
  eq(empty.one((node) => node.props.role === 'status').type, 'div');
  empty.setProps({ data: { pattern: { id: 'p', title: 'Pattern P' }, domains: [] } });
  assert(empty.text().includes('Pattern P'), '空学习域仍应显示 pattern 标题');
  assert(empty.text().includes('还没有关联学习域'), empty.text());
});

check('三域、四种状态、关系类型与直接/派生进度可理解', () => {
  const rt = createRuntime({ data: mockDTO() });
  eq(rt.domains().length, 3, '应显示三个学习域');
  ['Partimento', 'Counterpoint', 'Solfeggio', '学习中', '待复习', '已掌握'].forEach((label) => {
    assert(rt.text().includes(label), `缺少 ${label}`);
  });
  const legend = rt.text();
  assert(legend.includes('未开始'), '图例应包含未开始');
  eq(rt.domains()[1].props['data-progress-source'], 'derived');
  assert(rt.domains()[1].props.className.includes('kb-learning-status-review'));
  const derivedLine = rt.one((node) => node.type === 'line' && node.props['data-relation-type'] === 'derived');
  assert(derivedLine, '派生关系必须有对应边');
  assert(derivedLine.props.className.includes('kb-learning-edge-derived'), '派生边应使用可区分样式');
  assert(rt.text().includes('声部约束'), '边上和节点里都应保留关系类型');
});

check('pattern 与 domain 选择回调拿到规范化 DTO 和上下文', () => {
  const calls = [];
  const rt = createRuntime({
    data: mockDTO(),
    onSelectPattern(pattern) { calls.push(['pattern', pattern]); },
    onSelectDomain(domain, context) { calls.push(['domain', domain, context]); }
  });
  rt.one((node) => node.type === 'button' && node.props['data-pattern-id']).props.onClick();
  eq(calls[0][1].id, 'rule-of-octave');
  rt.domains()[1].props.onClick();
  rt.flush();
  eq(calls[1][1].id, 'counterpoint');
  eq(calls[1][1].progressSource, 'derived');
  eq(calls[1][2].pattern.id, 'rule-of-octave');
  eq(calls[1][2].index, 1);
  assert(rt.text().includes('二声部复练'), '选择后详情应切换到 Counterpoint');
  eq(rt.domains()[1].props['aria-pressed'], true);
});

check('证据回调按 note/citation/pdf 分流，通用回调处理训练证据', () => {
  const calls = [];
  const record = (kind) => (item, context) => calls.push({ kind, item, context });
  const rt = createRuntime({
    data: mockDTO(),
    onOpenNote: record('note'),
    onOpenCitation: record('citation'),
    onOpenPdf: record('pdf'),
    onOpenEvidence: record('generic')
  });
  ['note-1', 'cite-1', 'pdf-1', 'run-1'].forEach((id) => rt.evidence(id).props.onClick());
  eq(calls.map((call) => call.kind).join(','), 'note,citation,pdf,generic');
  eq(calls[2].item.pdfPage, 64, 'PDF 页等原字段必须保留');
  eq(calls[0].context.domain.id, 'partimento');
  eq(calls[0].context.pattern.id, 'rule-of-octave');
  eq(calls[0].context.kind, 'note');
});

check('没有打开回调时证据保持静态，不产生无效按钮', () => {
  const rt = createRuntime({ data: mockDTO() });
  eq(rt.evidence('note-1').type, 'div');
  eq(typeof rt.evidence('note-1').props.onClick, 'undefined');
});

check('方向键、Home/End 移动焦点，按钮仍可选择', () => {
  const rt = createRuntime({ data: mockDTO() });
  const nodes = rt.domains();
  const right = keyEvent('ArrowRight');
  nodes[0].props.onKeyDown(right);
  assert(right.prevented, '方向键应阻止页面滚动');
  eq(nodes[1].fake.focused, 1, 'ArrowRight 应聚焦下一域');
  const end = keyEvent('End');
  nodes[0].props.onKeyDown(end);
  eq(nodes[2].fake.focused, 1, 'End 应聚焦最后一域');
  const home = keyEvent('Home');
  nodes[2].props.onKeyDown(home);
  eq(nodes[0].fake.focused, 1, 'Home 应聚焦第一域');
  nodes[1].props.onClick(); // 原生按钮的 Enter/Space 在浏览器中触发 click。
  rt.flush();
  eq(rt.domains()[1].props['aria-pressed'], true);
  const plain = keyEvent('a');
  nodes[0].props.onKeyDown(plain);
  assert(!plain.prevented, '普通按键不应被拦截');
});

check('大数据量默认折叠，展开后使用可换行网格且可再折叠', () => {
  const dto = mockDTO();
  dto.domains = Array.from({ length: 9 }, (_, index) => ({
    id: `domain-${index}`,
    label: `Domain ${index}`,
    status: 'not_started',
    relation: { type: index % 2 ? 'derived' : 'direct', label: index % 2 ? '派生' : '直接' },
    evidence: []
  }));
  const rt = createRuntime({ data: dto, maxVisibleDomains: 3 });
  eq(rt.domains().length, 3);
  assert(rt.text().includes('大数据量已折叠'), rt.text());
  const expand = rt.one((node) => node.props.className && node.props.className.includes('kb-learning-expand'));
  eq(expand.props['aria-expanded'], false);
  expand.props.onClick();
  rt.flush();
  eq(rt.domains().length, 9);
  eq(rt.one((node) => node.type === 'svg'), null, '展开网格不再堆叠径向边');
  assert(rt.one((node) => node.props.className && node.props.className.includes('kb-learning-stage-expanded')), '应有展开网格样式');
  const collapse = rt.one((node) => node.props.className && node.props.className.includes('kb-learning-expand'));
  collapse.props.onClick();
  rt.flush();
  eq(rt.domains().length, 3);
});

check('联合训练逐域显示前后状态，部分失败与回滚均醒目可见', () => {
  const rt = createRuntime({ data: mockDTO() });
  const training = rt.one((node) => node.props['data-training-status']);
  eq(training.props['data-training-status'], 'partial');
  assert(training.props.className.includes('kb-learning-training-partial'));
  eq(training.props['aria-live'], 'polite');
  assert(rt.text().includes('两域已处理，一域写入失败'), '应显示整体结果');
  assert(rt.text().includes('学习中 → 待复习'), '应显示状态前后变化');
  assert(rt.text().includes('应用失败'), '部分失败不能隐藏');
  assert(rt.text().includes('版本冲突，未写入'), '失败原因应可见');
  assert(rt.text().includes('已回滚'), '回滚不能隐藏');
  assert(rt.text().includes('已恢复训练前状态'), '回滚结果应可见');
  eq(rt.all((node) => node.props['data-change-status'] === 'failed').length, 1);
  eq(rt.all((node) => node.props['data-change-status'] === 'rolled_back').length, 1);
});

check('状态别名被规范化，重复 domain id 不会导致错误选择', () => {
  const dto = mockDTO();
  dto.domains[0].status = 'in-progress';
  dto.domains[1].status = 'needs-review';
  dto.domains[1].id = 'partimento';
  const rt = createRuntime({ data: dto });
  eq(rt.domains()[0].props['data-domain-id'], 'partimento');
  eq(rt.domains()[1].props['data-domain-id'], 'partimento-2');
  assert(rt.domains()[0].props.className.includes('kb-learning-status-learning'));
  assert(rt.domains()[1].props.className.includes('kb-learning-status-review'));
});

check('组件无网络/宿主 DOM 依赖，样式覆盖主题、键盘、移动端与减弱动画', () => {
  const source = fs.readFileSync(SOURCE, 'utf8');
  assert(!/\bfetch\s*\(|XMLHttpRequest|KBApi\.|window\.|document\./.test(source), '展示组件不应读取网络或宿主 DOM');
  assert(!/^\s*(?:import|export)\s/m.test(source), '源码片段不能带 import/export');
  const css = fs.readFileSync(STYLES, 'utf8');
  ['var(--dsw-alias-', ':focus-visible', '@media (max-width: 640px)', '@media (prefers-reduced-motion: reduce)', '.kb-learning-stage-expanded', '.kb-learning-edge-derived'].forEach((needle) => {
    assert(css.includes(needle), `样式缺少 ${needle}`);
  });
  assert(!/@import/.test(css), '不能引入外部样式依赖');
});

console.log(`\n${passed} passed, ${failed} failed`);
console.log('证据边界：以上均为 mock DTO / 沙箱结果，不代表 live DSH 集成、视觉或真机验收。');
if (failed) process.exitCode = 1;
