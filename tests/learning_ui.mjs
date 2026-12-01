#!/usr/bin/env node
/**
 * 学习 UI 集成契约（静态 + 纯适配器断言）。
 *
 * 边界：这里不启动 daemon、不发真实请求。真实 DTO → 图谱 DTO 的链路由
 * tests/client.mjs 的「学习面板」用例用 /learning/* 夹具覆盖；Host 绑定由
 * tests/learning_host.mjs 覆盖。本文件只保证：
 *   1) 47-learning.js / 47-learning.css 真的进了构建，且只有一套图；
 *   2) 30-data / 46-agent / 40-shell 的接线没有被拆掉；
 *   3) 纯 DTO 适配器把 DomainProgress / TrainingEvent 映射成展示层 DTO。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const BUNDLE = path.join(ROOT, 'client/index.js');
const GRAPH = path.join(ROOT, 'client/src/47-learning.js');
const CSS = path.join(ROOT, 'client/src/47-learning.css');
const DATA = path.join(ROOT, 'client/src/30-data.js');
const AGENT = path.join(ROOT, 'client/src/46-agent.js');
const SHELL = path.join(ROOT, 'client/src/40-shell.js');
const BUILD = path.join(ROOT, 'scripts/build-client.mjs');

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert failed');
}
function check(name, fn) {
  try {
    const note = fn();
    passed += 1;
    console.log(`  ✓ ${name}${note ? ` — ${note}` : ''}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err && err.message ? err.message : err}`);
  }
}
const read = (file) => fs.readFileSync(file, 'utf8');

function loadAdapters() {
  const source = read(GRAPH);
  const React = {
    createElement: () => null,
    useState: (v) => [v, () => {}],
    useRef: () => ({ current: null }),
    useEffect: () => {},
    useMemo: (fn) => fn()
  };
  const KBUI = { t: (key, fallback) => (fallback === undefined ? key : fallback) };
  // eslint-disable-next-line no-new-func
  return new Function('React', 'KBUI', `${source}\nreturn KBLearning;`)(React, KBUI);
}

const KBLearning = loadAdapters();
const bundle = read(BUNDLE);
const css = read(CSS);
const dataSrc = read(DATA);
const agentSrc = read(AGENT);
const shellSrc = read(SHELL);
const buildSrc = read(BUILD);

check('构建产物：47-learning.js 片段与 KBLearning 已进 client/index.js', () => {
  assert(bundle.includes('47-learning.js · KBLearning'), '构建清单没有 47-learning.js');
  assert(bundle.includes('var KBLearning'), 'bundle 里没有 KBLearning');
  assert(bundle.includes('kb-learning-stage'), 'bundle 里没有图谱样式/节点标记');
  assert(bundle.includes('Learning: Learning'), 'KBViews 没有导出 Learning');
  return `bundle ${Math.round(bundle.length / 1024)} KB`;
});

check('只有一套图：47 源码只定义一个 Graph，30-data 不复制图谱结构', () => {
  const defs = (read(GRAPH).match(/function Graph\s*\(/g) || []).length;
  assert(defs === 1, `47-learning.js 里 Graph 定义 ${defs} 次`);
  const bundleDefs = (bundle.match(/function Graph\s*\(/g) || []).length;
  assert(bundleDefs === 1, `bundle 里 Graph 定义 ${bundleDefs} 次`);
  assert(!/kb-learning-stage/.test(dataSrc), '30-data.js 自己拼了图谱结构，应复用 47 组件');
  assert(dataSrc.includes('KBLearning.Graph'), '30-data.js 没有挂 47 图谱组件');
  assert(dataSrc.includes('KBLearning.adaptDomains'), '30-data.js 没有用 47 的 DTO 适配');
  return 'Graph×1 / KBLearning.Graph 接线';
});

check('构建脚本与 CSS：47 两片都在清单里', () => {
  assert(buildSrc.includes("'47-learning.js'"), 'build-client.mjs 没包含 47-learning.js');
  assert(buildSrc.includes("'47-learning.css'"), 'build-client.mjs 没包含 47-learning.css');
  for (const selector of ['.kb-learning-view', '.kb-learning-view', '.kb-learning-banner-partial', '.kb-learning-change']) {
    assert(css.includes(selector) && bundle.includes(selector.slice(1)), `缺 ${selector} 样式`);
  }
  return 'JS/CSS 片段 + 视图样式';
});

check('30-data.js：学习视图只打真实 /learning API，训练逐域 + revert', () => {
  for (const pathName of ['/learning/domains', '/learning/concepts', '/learning/edges', '/learning/resume', '/learning/graph', '/learning/events', '/learning/trainings']) {
    assert(dataSrc.includes(`'${pathName}`) || dataSrc.includes(pathName), `缺请求 ${pathName}`);
  }
  assert(/\/learning\/trainings\/' \+ enc\(change\.eventId\) \+ '\/revert'/.test(dataSrc), '撤销没有走 /revert');
  assert(dataSrc.includes("scope_type: 'domain'"), '训练没有显式 domain scope');
  assert(dataSrc.includes("kind: 'practice'"), '训练没有 practice 类型');
  assert(dataSrc.includes('部分数据加载失败'), '缺部分失败横幅');
  assert(dataSrc.includes('当前离线'), '缺离线提示');
  return '7 类端点 + 逐域 training/revert';
});

check('46-agent.js / 40-shell.js：Dock 绑定与学习路由接线保留', () => {
  assert(agentSrc.includes("'/learning/bind'") && agentSrc.includes("'/learning/unbind'"), 'Dock 没有复用 Host /learning/bind|unbind');
  assert(agentSrc.includes('kba-learn-btn'), 'Dock 没有学习入口按钮');
  assert(agentSrc.includes('openPanel(\'learning\')'), '学习浮层打不开学习面板');
  assert(shellSrc.includes("key: 'learning'"), '外壳没有 learning 路由');
  assert(
    /route === 'learning'[\s\S]{0,40}'Learning'/.test(shellSrc),
    'learning 路由没有接到 KBViews.Learning'
  );
  return 'Dock bind/unbind + shell route';
});

check('适配器：DomainProgress/score → 图谱域状态', () => {
  assert(KBLearning.statusFromScore(0) === 'not_started', '0 应是 not_started');
  assert(KBLearning.statusFromScore(0.3) === 'learning', '0.3 应是 learning');
  assert(KBLearning.statusFromScore(0.76) === 'review', '0.76 应是 review');
  assert(KBLearning.statusFromScore(0.95) === 'mastered', '0.95 应是 mastered');
  assert(KBLearning.percent(0.3) === '30%', `percent(0.3)=${KBLearning.percent(0.3)}`);
  const domains = KBLearning.adaptDomains({
    domains: [
      { domain_id: 'd1', title: '和声' },
      { domain_id: 'd2', title: '对位', parent_id: 'd1' }
    ],
    progress: [
      { domain_id: 'd1', derived_score: 0.3 },
      { domain_id: 'd2', derived_score: 0.96 }
    ],
    concepts: [
      { concept_id: 'c1', title: '终止式', domains: [{ domain_id: 'd1' }], metadata: { note_id: 'n1', title: '笔记 A' } }
    ],
    events: []
  });
  assert(domains.length === 2, `域数 ${domains.length}`);
  assert(domains[0].id === 'd1' && domains[0].status === 'learning', JSON.stringify(domains[0]));
  assert(domains[0].progressLabel.startsWith('30%'), `d1 进度=${domains[0].progressLabel}`);
  assert(domains[1].status === 'mastered', `d2 状态=${domains[1].status}`);
  assert(domains[0].evidence.some((e) => e.kind === 'note' && e.noteId === 'n1'), '域证据缺笔记');
  return '30% learning / 96% mastered';
});

check('适配器：TrainingEvent/revert → 逐域前后变化与事件 ID', () => {
  const event = KBLearning.adaptEvent({
    event_id: 'evt_1',
    kind: 'practice',
    source: { domain_id: 'd1' },
    occurred_at: '2026-01-01T00:00:00Z',
    evidence: { note_id: 'n1' },
    reverses_event_id: 'evt_prev',
    reversed_by: 'evt_revert'
  });
  assert(event.id === 'evt_1' && event.domainId === 'd1', JSON.stringify(event));
  assert(event.evidence[0].kind === 'note' && event.evidence[0].noteId === 'n1', '事件证据没解析');
  assert(event.reverses === 'evt_prev' && event.reversedBy === 'evt_revert', '撤销关系丢了');

  const evidence = KBLearning.evidenceFromRaw({ doc_id: 'doc_1', book_page: 49, pdf_page: 32, title: '对位手册' });
  assert(evidence[0].kind === 'pdf' && evidence[0].bookPage === 49 && evidence[0].pdfPage === 32, JSON.stringify(evidence));

  const training = KBLearning.adaptTraining('联合训练结果', [
    { domainId: 'd1', label: '和声', from: '30%', to: '40%', status: 'applied', eventId: 'evt_1', message: '已写入事件 evt_1（原子）', evidence },
    { domainId: 'd2', label: '对位', from: '40%', to: '40%', status: 'failed', message: '数据库忙' }
  ]);
  assert(training.status === 'partial', `整体状态=${training.status}`);
  assert(training.summary.includes('部分完成'), `summary=${training.summary}`);
  assert(training.changes[0].eventId === 'evt_1' && training.changes[0].to === '40%', '成功域丢了事件/变化');
  assert(training.changes[1].status === 'failed' && training.changes[1].message === '数据库忙', '失败域没保留');
  const complete = KBLearning.adaptTraining('x', [{ status: 'applied', eventId: 'e', from: '0%', to: '10%' }]);
  assert(complete.status === 'complete', '全成功应是 complete');
  const failedAll = KBLearning.adaptTraining('x', [{ status: 'failed' }]);
  assert(failedAll.status === 'failed' && failedAll.summary.includes('未应用'), '全失败应是 failed');
  return 'partial/complete/failed + evt_1';
});

check('适配器：pattern 标题/学习线来自真实 resume', () => {
  const pattern = KBLearning.adaptPattern({
    line: { line_id: 'line_1', status: 'active' },
    domains: [{ id: 'd1', label: '和声', summary: '终止式 / 二声部' }],
    selectedDomainId: 'd1',
    title: 'Partimento 项目'
  });
  assert(pattern.id === 'line_1' && pattern.title === 'Partimento 项目', JSON.stringify(pattern));
  assert(pattern.description.includes('终止式'), `pattern 描述缺域内容：${pattern.description}`);
  assert(pattern.meta.includes('line_1'), `pattern meta=${pattern.meta}`);
  return `id=${pattern.id}`;
});

console.log(`\n${failed === 0 ? '✔' : '✗'} 学习 UI 契约 ${passed} 通过 / ${failed} 失败（mock 边界：不启动 daemon）`);
process.exit(failed === 0 ? 0 : 1);
