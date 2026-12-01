#!/usr/bin/env node
/**
 * 学习会话 / 续学 Host 层集成测试。
 *
 * 覆盖：
 *   - /learning/state 无绑定 → empty；不替用户挑线
 *   - 会话显式绑定 → 新会话同工作区续学 → 跨工作区不串线
 *   - 多条活跃线 → needs_choice（绝不默认第一条）
 *   - 唯一活跃线 → 唯一回退
 *   - 持久化：新进程/新实例加载同一 runtime 状态仍能续学
 *   - kb_learning_train：必须带 evidence；同一 event_id 并发 5 次只落一条事件
 *   - 用户确认笔记（noteCommitted）自动训练，重复提交幂等
 *   - 系统提示同步注入目标/current/掌握/下一步，且返回 string
 *   - /session/{sid}/state 带 learning 字段，Host API 参数校验
 *
 * 用法：node tests/learning_host.mjs [--keep]
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KEEP = process.argv.includes('--keep');
const PREFIX = '/api/knowledge-butler';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-learning-'));
process.env.KB_RUNTIME_DIR = path.join(tmp, 'rt');
process.env.KB_SESSIONS_DIR = path.join(tmp, 'sessions');
const STORE = path.join(tmp, 'Store');
fs.mkdirSync(process.env.KB_RUNTIME_DIR, { recursive: true });
fs.mkdirSync(path.join(process.env.KB_SESSIONS_DIR, 'ws-alpha', 'sess-a'), { recursive: true });
fs.mkdirSync(path.join(process.env.KB_SESSIONS_DIR, 'ws-beta', 'sess-b'), { recursive: true });

let failures = 0;
let checks = 0;
function ok(name, extra) {
  checks += 1;
  console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
}
function bad(name, err) {
  checks += 1;
  failures += 1;
  console.log(`  ✗ ${name}\n      ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n      ') : err}`);
}
async function check(name, fn) {
  try {
    const extra = await fn();
    ok(name, typeof extra === 'string' ? extra : undefined);
    return extra;
  } catch (e) {
    bad(name, e);
    return null;
  }
}
function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert failed');
}

/* ------------------------------------------------ fake cordis ctx */

const registered = [];
const effects = [];
const hostTools = new Map();
const promptSections = [];
const sectionProbes = new Map();
let consentWrites = 0;
const ctx = {
  webServer: {
    register(desc) {
      registered.push(desc);
      return () => {
        const i = registered.indexOf(desc);
        if (i >= 0) registered.splice(i, 1);
      };
    }
  },
  credentials: {
    async resolve() {
      return undefined;
    },
    async describe() {
      return { configured: false, source: null, writable: true };
    },
    async set() {
      consentWrites += 1;
    },
    async unset() {
      consentWrites += 1;
    }
  },
  effect(fn) {
    const off = fn();
    const disposer = () => typeof off === 'function' && off();
    effects.push(disposer);
    return disposer;
  },
  get(name) {
    if (name === 'tools') {
      return {
        register(definition) {
          hostTools.set(definition.name, definition);
          return () => hostTools.delete(definition.name);
        }
      };
    }
    if (name === 'systemPrompt') {
      return {
        section(section) {
          promptSections.push(section);
          const probe = typeof section.text === 'function' ? section.text({}) : section.text;
          if (probe && typeof probe.then === 'function') probe.then(() => {}, () => {});
          sectionProbes.set(section.name, probe);
          return () => {
            const i = promptSections.indexOf(section);
            if (i >= 0) promptSections.splice(i, 1);
          };
        }
      };
    }
    return undefined;
  },
  logger() {
    return { debug() {} };
  }
};

/* --------------------------------------------------------- http utils */

let server;
let base;

function request(method, route, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, base);
    const init = { method, headers: { ...headers } };
    let payload = null;
    if (body !== undefined && body !== null) {
      payload = JSON.stringify(body);
      init.headers['content-type'] = 'application/json';
    }
    const req = http.request(url, init, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          /* 由调用方判断 */
        }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function readRuntime() {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.KB_RUNTIME_DIR, 'runtime.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** 直连 daemon：造学习数据用（和 MCP/客户端同一条 HTTP 契约）。 */
function daemonCall(method, pathname, body) {
  const rt = readRuntime();
  if (!rt || !rt.port) return Promise.reject(new Error('daemon 没起来'));
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
    const req = http.request(
      {
        host: '127.0.0.1',
        port: rt.port,
        path: pathname,
        method,
        headers: {
          authorization: `Bearer ${rt.token}`,
          accept: 'application/json',
          ...(payload ? { 'content-type': 'application/json', 'content-length': String(payload.length) } : {})
        }
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          text += c;
        });
        res.on('end', () => {
          let doc = null;
          try {
            doc = JSON.parse(text);
          } catch {
            /* ignore */
          }
          if (!doc || doc.ok !== true) {
            const error = (doc && doc.error) || { code: 'http', message: text.slice(0, 200) };
            const err = new Error(`${method} ${pathname} → ${error.code}: ${error.message}`);
            err.status = res.statusCode;
            err.code = error.code;
            reject(err);
            return;
          }
          resolve(doc.data);
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitUntil(probe, tries = 80, gap = 100) {
  for (let i = 0; i < tries; i++) {
    if (await probe()) return true;
    await new Promise((r) => setTimeout(r, gap));
  }
  return false;
}

/* ---------------------------------------------------------------- main */

const mod = await import(path.join(ROOT, 'index.js'));
const learningMod = await import(path.join(ROOT, 'src/host/learning-session.js'));

await check('index.js 导出 apply / learning-session 导出工厂', () => {
  assert(typeof mod.apply === 'function', 'apply 不是函数');
  assert(typeof learningMod.createLearningSessions === 'function', '没有 createLearningSessions');
});

mod.apply(ctx);
server = http.createServer((req, res) => registered[0].handler(req, res));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${server.address().port}`;

console.log(`\n[learning] ${base}${PREFIX}  runtime=${process.env.KB_RUNTIME_DIR}`);

const cleanup = () => {
  while (effects.length) {
    try {
      effects.pop()();
    } catch {
      /* ignore */
    }
  }
  server.close();
  if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
};

let storeId = '';
let domainId = '';
let conceptId = '';

await check('GET /ping 拉起 daemon 并建仓库', async () => {
  const res = await request('GET', `${PREFIX}/ping`);
  assert(res.status === 200, `HTTP ${res.status}`);
  assert(res.json.data.alive, `daemon 没起来：${JSON.stringify(res.json.data.daemon)}`);
  const created = await request('POST', `${PREFIX}/stores/create`, { path: STORE });
  assert(created.status === 200, `建仓库 HTTP ${created.status}：${created.text.slice(0, 300)}`);
  const health = await daemonCall('GET', '/health');
  storeId = health.default_store || (health.stores && health.stores[0] && health.stores[0].store_id) || '';
  assert(storeId, '没有默认仓库');
  return `store=${storeId}`;
});

await check('无绑定 Host：/learning/state 返回 empty，不瞎选', async () => {
  const res = await request('GET', `${PREFIX}/learning/state?session_id=sess-none&workspace_id=ws-none`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.status === 'empty', `status=${d.status}`);
  assert(Array.isArray(d.candidates) && d.candidates.length === 0, '空态不该有候选');
  assert(d.binding === null, `空态 binding=${JSON.stringify(d.binding)}`);
  return 'empty + 无候选';
});

await check('造学习域/知识点/学习线 line-a（ws-alpha, sess-a）', async () => {
  const q = `?store=${encodeURIComponent(storeId)}`;
  const domain = await daemonCall('POST', `/learning/domains${q}`, { title: 'Partimento' });
  domainId = domain.domain_id;
  const concept = await daemonCall('POST', `/learning/concepts${q}`, {
    title: 'Cadenza doppia',
    domain_ids: [domainId]
  });
  conceptId = concept.concept_id;
  const line = await daemonCall('PUT', `/learning/lines/line-a${q}`, {
    current_concept_id: conceptId,
    current_domain_id: domainId,
    current_position: {
      goal: '掌握终止式',
      next_actions: ['练习 cadenza doppia', '回看 p.49'],
      open_questions: ['为什么终止式必须落在导音上']
    },
    expected_rev: 0,
    session_id: 'sess-a',
    workspace_id: 'ws-alpha'
  });
  assert(line.line_id === 'line-a', `line_id=${line.line_id}`);
  return `${domainId} / ${conceptId} / rev=${line.rev}`;
});

await check('会话服务端绑定可直接续学，并返回 prompt', async () => {
  const res = await request('GET', `${PREFIX}/learning/state?session_id=sess-a&workspace_id=ws-alpha`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 300)}`);
  const d = res.json.data;
  assert(d.status === 'ok', `status=${d.status}`);
  assert(d.line && d.line.line_id === 'line-a', `line=${JSON.stringify(d.line)}`);
  assert(d.prompt && d.prompt.includes('line-a'), `prompt 没带学习线：${String(d.prompt).slice(0, 120)}`);
  assert(d.prompt.includes('掌握终止式'), 'prompt 没带目标');
  assert(d.source === 'session', `source=${d.source}`);
  return `source=${d.source} line=${d.line.line_id}`;
});

await check('显式绑定持久化：sess-b → line-a，状态文件可读', async () => {
  const res = await request('POST', `${PREFIX}/learning/bind`, {
    session_id: 'sess-b',
    line_id: 'line-a',
    workspace_id: 'ws-alpha'
  });
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 300)}`);
  assert(res.json.data.status === 'ok', `status=${res.json.data.status}`);
  const file = path.join(process.env.KB_RUNTIME_DIR, 'learning-session.json');
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(state.sessions['sess-b'] && state.sessions['sess-b'].line_id === 'line-a', '状态文件没落 sess-b 绑定');
  assert(state.workspaces['ws-alpha'] && state.workspaces['ws-alpha'].line_id === 'line-a', '状态文件没落工作区');
  return `binding=${state.sessions['sess-b'].source}`;
});

await check('/session/{sid}/state 带 learning 字段', async () => {
  const res = await request('GET', `${PREFIX}/session/sess-b/state`);
  assert(res.status === 200, `HTTP ${res.status}`);
  const d = res.json.data;
  assert(d.learning && d.learning.line_id === 'line-a', `learning=${JSON.stringify(d.learning)}`);
  return `learning=${d.learning.status}/${d.learning.line_id}`;
});

await check('新会话同工作区续学：sess-c(ws-alpha) → line-a，不要求重新绑定', async () => {
  const res = await request('GET', `${PREFIX}/learning/state?session_id=sess-c&workspace_id=ws-alpha`);
  assert(res.status === 200, `HTTP ${res.status}`);
  const d = res.json.data;
  assert(d.status === 'ok' && d.line.line_id === 'line-a', `status=${d.status} line=${JSON.stringify(d.line)}`);
  assert(['workspace', 'session'].includes(d.source), `source=${d.source}`);
  return `source=${d.source}`;
});

await check('跨工作区不串线：line-b 绑 ws-beta，sess-d(ws-beta) 得到 line-b', async () => {
  const q = `?store=${encodeURIComponent(storeId)}`;
  const line = await daemonCall('PUT', `/learning/lines/line-b${q}`, {
    current_concept_id: conceptId,
    current_domain_id: domainId,
    expected_rev: 0,
    session_id: 'sess-b2',
    workspace_id: 'ws-beta'
  });
  assert(line.line_id === 'line-b', `line_id=${line.line_id}`);
  const res = await request('GET', `${PREFIX}/learning/state?session_id=sess-d&workspace_id=ws-beta`);
  const d = res.json.data;
  assert(d.status === 'ok' && d.line.line_id === 'line-b', `sess-d 得到 ${d.status}/${d.line && d.line.line_id}`);
  // 已显式绑定的 sess-b 仍然留在 line-a，不被工作区最近线改绑。
  const held = await request('GET', `${PREFIX}/learning/state?session_id=sess-b&workspace_id=ws-alpha`);
  assert(held.json.data.line.line_id === 'line-a', `显式绑定被覆盖：${held.json.data.line.line_id}`);
  // 原工作区的新会话也不能被 beta 的线抢走。
  const alpha = await request('GET', `${PREFIX}/learning/state?session_id=sess-e&workspace_id=ws-alpha`);
  assert(alpha.json.data.line.line_id === 'line-a', `alpha 被串到：${alpha.json.data.line.line_id}`);
  return 'sess-d→line-b；sess-b/sess-e 仍 line-a';
});

await check('多候选 needs_choice：3 条活跃线 + 陌生会话/工作区', async () => {
  const q = `?store=${encodeURIComponent(storeId)}`;
  const line = await daemonCall('PUT', `/learning/lines/line-c${q}`, {
    current_concept_id: conceptId,
    current_domain_id: domainId,
    expected_rev: 0,
    workspace_id: 'ws-gamma'
  });
  assert(line.line_id === 'line-c', `line_id=${line.line_id}`);
  const res = await request('GET', `${PREFIX}/learning/state?session_id=sess-new&workspace_id=ws-none`);
  assert(res.status === 200, `HTTP ${res.status}`);
  const d = res.json.data;
  assert(d.status === 'needs_choice', `status=${d.status}（不能默认挑第一条）`);
  assert(d.line == null, 'needs_choice 不应返回 line');
  const ids = d.candidates.map((item) => item.line_id).sort();
  assert(ids.join(',') === 'line-a,line-b,line-c', `candidates=${ids.join(',')}`);
  assert(!d.binding || !d.binding.line_id, `needs_choice 不应落绑定：${JSON.stringify(d.binding)}`);
  return ids.join(',');
});

await check('唯一活跃线回退：暂停 line-b/line-c 后 sess-new2 续 line-a', async () => {
  const q = `?store=${encodeURIComponent(storeId)}`;
  for (const lineId of ['line-b', 'line-c']) {
    const current = await daemonCall('GET', `/learning/lines/${lineId}${q}`);
    await daemonCall('PUT', `/learning/lines/${lineId}${q}`, {
      status: 'paused',
      expected_rev: current.rev,
      session_id: current.last_session_id || undefined,
      workspace_id: current.last_workspace_id || undefined
    });
  }
  const res = await request('GET', `${PREFIX}/learning/state?session_id=sess-new2&workspace_id=ws-none`);
  const d = res.json.data;
  assert(d.status === 'ok' && d.line.line_id === 'line-a', `status=${d.status} line=${JSON.stringify(d.line)}`);
  assert(d.source === 'unique', `source=${d.source}`);
  // 恢复 line-b，后续用例还需要它活跃
  const b = await daemonCall('GET', `/learning/lines/line-b${q}`);
  await daemonCall('PUT', `/learning/lines/line-b${q}`, { status: 'active', expected_rev: b.rev });
  return `source=unique line=${d.line.line_id}`;
});

await check('Host API 参数校验：缺 line_id 400 / 不存在的线 404', async () => {
  const missing = await request('POST', `${PREFIX}/learning/bind`, { session_id: 'sess-x' });
  assert(missing.status === 400, `缺 line_id HTTP ${missing.status}`);
  const ghost = await request('POST', `${PREFIX}/learning/bind`, { session_id: 'sess-x', line_id: 'line-ghost' });
  assert(ghost.status === 404, `不存在线 HTTP ${ghost.status}：${ghost.text.slice(0, 160)}`);
  return '400 + 404';
});

/* ---------------------------------------------------- 训练事件/并发 */

const toolExec = (sid) => ({ agent: { id: sid } });

await check('kb_learning_train 缺 evidence 拒绝记录', async () => {
  const tool = hostTools.get('kb_learning_train');
  assert(tool && typeof tool.execute === 'function', '没有注册 kb_learning_train');
  const text = await tool.execute({ delta: 0.2 }, toolExec('sess-a'));
  assert(text.includes('拒绝记录') && text.includes('evidence'), `返回=${text.slice(0, 160)}`);
  return '拒绝 + 说明原因';
});

await check('同一 event_id 并发 5 次只落一条训练事件', async () => {
  const tool = hostTools.get('kb_learning_train');
  const args = {
    delta: 0.2,
    kind: 'practice',
    event_id: 'evt-host-dup-1',
    evidence: { summary: '用户完整弹了 cadenza doppia 并讲解了两处解决', source: 'turn:3' }
  };
  const results = await Promise.all(Array.from({ length: 5 }, () => tool.execute(args, toolExec('sess-a'))));
  for (const text of results) {
    assert(text.includes('evt-host-dup-1'), `返回没带 event_id：${text.slice(0, 200)}`);
  }
  const q = `?store=${encodeURIComponent(storeId)}`;
  const events = await daemonCall('GET', `/learning/events?line_id=line-a&limit=50${q.slice(1) ? `&${q.slice(1)}` : ''}`);
  const matched = (events.events || []).filter((event) => event.event_id === 'evt-host-dup-1');
  assert(matched.length === 1, `并发后事件数=${matched.length}`);
  const progress = await daemonCall(
    'GET',
    `/learning/progress?concept_id=${encodeURIComponent(conceptId)}&scope_type=line&line_id=line-a${q.slice(1) ? `&${q.slice(1)}` : ''}`
  );
  const progressList = Array.isArray(progress && progress.progress) ? progress.progress : [progress];
  const lineProgress = progressList.find(
    (item) => item && (item.scope_key === 'line:line-a' || (item.scope && item.scope.line_id === 'line-a'))
  );
  assert(lineProgress, `没有 line-a 进度：${JSON.stringify(progress).slice(0, 300)}`);
  assert(Number(lineProgress.direct_events) === 1, `direct_events=${lineProgress.direct_events}（应只加一次）`);
  assert(Math.abs(Number(lineProgress.direct_score) - 0.2) < 1e-6, `direct_score=${lineProgress.direct_score}`);
  return '5 并发 → 1 事件，score=0.20';
});

await check('用户确认笔记自动训练（noteCommitted）：重复/并发幂等', async () => {
  const learner = learningMod.createLearningSessions({
    runtimeDir: process.env.KB_RUNTIME_DIR,
    sessionsDir: process.env.KB_SESSIONS_DIR,
    callDaemon: daemonCall
  });
  const unbound = await learner.noteCommitted({ sessionId: 'sess-unknown', note: { note_id: 'n0', rev: 1 } });
  assert(unbound.status === 'unbound', `无绑定应 unbound：${JSON.stringify(unbound)}`);
  const note = { note_id: 'note-abc', rev: 3 };
  const results = await Promise.all(Array.from({ length: 3 }, () => learner.noteCommitted({ sessionId: 'sess-a', note, sources: ['C011#p49'] })));
  const ids = new Set(results.map((item) => item.event_id));
  assert(ids.size === 1 && ids.has('host-note-note-abc-3'), `event_id=${[...ids].join(',')}`);
  const q = `?store=${encodeURIComponent(storeId)}`;
  const events = await daemonCall('GET', `/learning/events?line_id=line-a&limit=50${q.slice(1) ? `&${q.slice(1)}` : ''}`);
  const matched = (events.events || []).filter((event) => event.event_id === 'host-note-note-abc-3');
  assert(matched.length === 1, `笔记事件数=${matched.length}`);
  assert(matched[0].evidence && matched[0].evidence.type === 'note_commit', `evidence=${JSON.stringify(matched[0].evidence)}`);
  learner.dispose();
  return '3 并发 → 1 事件，evidence.type=note_commit';
});

/* --------------------------------------------------- 提示与持久化 */

await check('学习提示段同步注入目标/current/掌握/下一步（string）', async () => {
  const section = promptSections.find((item) => item.name === 'knowledge-butler:learning');
  assert(section, `没有学习提示段：${promptSections.map((s) => s.name).join(',')}`);
  const value = section.text({ agent: { id: 'sess-a' } });
  assert(typeof value === 'string', `section.text 必须同步返回 string，实际 ${Object.prototype.toString.call(value)}`);
  assert(value.includes('line-a'), `没带 line：${value.slice(0, 200)}`);
  assert(value.includes('掌握终止式'), '没带目标');
  assert(value.includes('Cadenza doppia') || value.includes(conceptId), '没带 current concept');
  assert(value.includes('kb_learning_train'), '没引导训练工具');
  assert(/score=0\.\d{2}/.test(value), `没带掌握值：${value.slice(0, 400)}`);
  assert(value.includes('待解决') && value.includes('导音'), `没带 open questions：${value.slice(0, 400)}`);
  const probe = sectionProbes.get('knowledge-butler:learning');
  assert(typeof probe === 'string', `注册瞬间 text 不是 string：${Object.prototype.toString.call(probe)}`);
  // 无绑定会话返回空串，不制造噪音。
  const empty = section.text({ agent: { id: 'sess-never-seen' } });
  assert(empty === '', `无绑定提示应为空：${empty.slice(0, 120)}`);
  return `${value.length} 字符`;
});

await check('新实例加载同一 runtime：绑定与快照仍可续学（新对话）', async () => {
  const fresh = learningMod.createLearningSessions({
    runtimeDir: process.env.KB_RUNTIME_DIR,
    sessionsDir: process.env.KB_SESSIONS_DIR,
    callDaemon: daemonCall
  });
  const cached = fresh.state('sess-b');
  assert(cached && cached.line_id === 'line-a', `新实例没读到绑定：${JSON.stringify(cached)}`);
  const resolved = await fresh.resolve({ sessionId: 'sess-b', workspaceId: 'ws-beta' });
  assert(resolved.status === 'ok' && resolved.line.line_id === 'line-a', `新实例解析=${resolved.status}`);
  const prompt = fresh.promptText('sess-b');
  assert(prompt.includes('line-a'), '新实例 prompt 为空');
  fresh.dispose();
  return `source=${resolved.source}`;
});

await check('LineState 活动快照：touch 推进 last_active_at 且失败不打断', async () => {
  const learner = learningMod.createLearningSessions({
    runtimeDir: process.env.KB_RUNTIME_DIR,
    sessionsDir: process.env.KB_SESSIONS_DIR,
    callDaemon: daemonCall
  });
  await learner.resolve({ sessionId: 'sess-a', workspaceId: 'ws-alpha' });
  const before = await daemonCall('GET', `/learning/lines/line-a?store=${encodeURIComponent(storeId)}`);
  await new Promise((r) => setTimeout(r, 20));
  const touched = await learner.touch({ sessionId: 'sess-a', store: storeId, force: true });
  assert(touched && touched.line_id === 'line-a', `touch 返回=${JSON.stringify(touched)}`);
  const after = await daemonCall('GET', `/learning/lines/line-a?store=${encodeURIComponent(storeId)}`);
  assert(Number(after.rev) === Number(before.rev) + 1, `rev 未推进：${before.rev} → ${after.rev}`);
  assert(new Date(after.last_active_at).getTime() >= new Date(before.last_active_at).getTime(), 'last_active_at 倒退');
  learner.dispose();
  return `rev ${before.rev} → ${after.rev}`;
});

/* --------------------------------------- 返工：冷启动 / 解绑 / 重启幂等 */

function mkLearner() {
  return learningMod.createLearningSessions({
    runtimeDir: process.env.KB_RUNTIME_DIR,
    sessionsDir: process.env.KB_SESSIONS_DIR,
    callDaemon: daemonCall
  });
}

await check('冷启动（新 Host 实例）首轮提示非空：不依赖异步解析', async () => {
  const cold = mkLearner();
  // 第一个动作就是同步取提示，模拟新实例第一轮 system prompt。
  const prompt = cold.promptText('sess-a');
  assert(prompt && prompt.includes('line-a'), `冷启动提示为空：${JSON.stringify(prompt).slice(0, 200)}`);
  assert(prompt.includes('掌握终止式'), '冷启动没带目标');
  assert(prompt.includes('导音'), '冷启动没带待解决');
  cold.dispose();
  return `${prompt.length} 字符`;
});

await check('同工作区新会话首轮提示非空（工作区持久快照兜底）', async () => {
  const sid = 'sess-ws-first';
  fs.mkdirSync(path.join(process.env.KB_SESSIONS_DIR, 'ws-alpha', sid), { recursive: true });
  const cold = mkLearner();
  const prompt = cold.promptText(sid);
  assert(prompt && prompt.includes('line-a'), `工作区兜底提示为空：${JSON.stringify(prompt).slice(0, 200)}`);
  assert(prompt.includes('本会话尚未绑定'), '没标出工作区兜底来源');
  assert(prompt.includes('掌握终止式'), '工作区兜底没带目标');
  // 同一逻辑必须能从 DSH 同步 system prompt 段直接观察到（section.text 不是 Promise）。
  const section = promptSections.find((item) => item.name === 'knowledge-butler:learning');
  assert(section, '没有学习提示段');
  const viaSection = section.text({ agent: { id: sid } });
  assert(typeof viaSection === 'string' && viaSection.includes('line-a'), `同步提示段没兜底：${String(viaSection).slice(0, 200)}`);
  const resolved = await cold.resolve({ sessionId: sid });
  assert(resolved.status === 'ok' && resolved.line.line_id === 'line-a', `兜底后 resolve=${resolved.status}`);
  cold.dispose();
  return '首轮非空 + 解析到 line-a';
});

await check('/learning/unbind 解绑生效：重启不反弹，工作区历史保留', async () => {
  fs.mkdirSync(path.join(process.env.KB_SESSIONS_DIR, 'ws-alpha', 'sess-unbind'), { recursive: true });
  const bind = await request('POST', `${PREFIX}/learning/bind`, { session_id: 'sess-unbind', line_id: 'line-a' });
  assert(bind.status === 200 && bind.json.data.status === 'ok', `绑定失败：${bind.text.slice(0, 200)}`);
  const off = await request('POST', `${PREFIX}/learning/unbind`, { session_id: 'sess-unbind' });
  assert(off.status === 200 && off.json.data.status === 'unbound', `解绑失败：${off.text.slice(0, 200)}`);
  const after = await request('GET', `${PREFIX}/learning/state?session_id=sess-unbind&workspace_id=ws-alpha`);
  assert(after.json.data.status === 'unbound', `解绑后 state=${after.json.data.status}`);
  // 模拟宿主重启：新实例读同一 runtime 状态，解绑必须仍生效。
  const restarted = mkLearner();
  const state = restarted.state('sess-unbind');
  assert(state && state.status === 'unbound', `重启后 state=${JSON.stringify(state)}`);
  const resolved = await restarted.resolve({ sessionId: 'sess-unbind' });
  assert(resolved.status === 'unbound' && resolved.source === 'unbound', `重启后 resolve=${JSON.stringify(resolved).slice(0, 200)}`);
  const prompt = restarted.promptText('sess-unbind');
  assert(prompt === '', `解绑后提示应为空：${String(prompt).slice(0, 120)}`);
  const file = JSON.parse(fs.readFileSync(path.join(process.env.KB_RUNTIME_DIR, 'learning-session.json'), 'utf8'));
  assert(file.workspaces['ws-alpha'] && file.workspaces['ws-alpha'].line_id === 'line-a', '工作区历史被误删');
  // 同工作区的新会话不受解绑影响。
  const other = await restarted.resolve({ sessionId: 'sess-ws-first', workspaceId: 'ws-alpha' });
  assert(other.status === 'ok' && other.line.line_id === 'line-a', `同工作区新会话=${other.status}`);
  restarted.dispose();
  return '墓碑生效，ws-alpha 历史保留';
});

await check('显式 event_id 的 occurred_at 持久化：重启后同 id 重试仍幂等', async () => {
  const first = mkLearner();
  const one = await first.train({
    sessionId: 'sess-a',
    eventId: 'evt-restart-idem-1',
    delta: 0.05,
    evidence: { summary: '重启前练习' }
  });
  assert(one.status === 'ok' && one.event_id === 'evt-restart-idem-1', `首次训练=${JSON.stringify(one).slice(0, 200)}`);
  first.dispose();
  const file = JSON.parse(fs.readFileSync(path.join(process.env.KB_RUNTIME_DIR, 'learning-session.json'), 'utf8'));
  assert(file.events && file.events['evt-restart-idem-1'], 'occurred_at 没持久化');
  const second = mkLearner();
  const two = await second.train({
    sessionId: 'sess-a',
    eventId: 'evt-restart-idem-1',
    delta: 0.05,
    evidence: { summary: '重启前练习' }
  });
  assert(two.status === 'ok', `重启后训练=${JSON.stringify(two).slice(0, 200)}`);
  assert(two.event && two.event.idempotent === true, `重启后不是幂等事件：${JSON.stringify(two.event && two.event.idempotent)}`);
  second.dispose();
  const q = `?store=${encodeURIComponent(storeId)}`;
  const events = await daemonCall('GET', `/learning/events?line_id=line-a&limit=100${q.slice(1) ? `&${q.slice(1)}` : ''}`);
  const matched = (events.events || []).filter((event) => event.event_id === 'evt-restart-idem-1');
  assert(matched.length === 1, `重启后同 id 事件数=${matched.length}`);
  return '1 条事件，idempotent=true';
});

/* -------------------------------------------------------------- 收尾 */

await check('提示段撤销 / 工具撤销（dispose 后为空）', () => {
  cleanup();
  assert(hostTools.size === 0, `工具没撤销：${[...hostTools.keys()].join(',')}`);
  assert(promptSections.length === 0, '提示段没撤销');
  return '工具/提示均已撤销';
});

console.log(`\n[learning] ${checks - failures}/${checks} 通过`);
if (failures) {
  console.log(`[learning] 失败 ${failures} 项`);
  process.exit(1);
}
console.log('[learning] 全部通过');
