#!/usr/bin/env node
/**
 * Host 层集成测试：用假的 Cordis ctx 加载本包 index.js，走真实的 HTTP 前缀路由。
 *
 * 覆盖：
 *   - apply() 注册 {kind:'prefix', path:'/api/knowledge-butler'} 并返回 disposer
 *   - 首次请求把 daemon 拉起来（用 server/.venv/bin/python，KB_RUNTIME_DIR 指到临时目录）
 *   - GET /ping / GET /credential / POST /credential / POST /admin/key / DELETE /credential
 *   - 透明代理：/health、/stores/create、upload、search 全部按契约返回
 *   - GET /session/{sid}/state：daemon 未就绪也 200（灰态）、就绪时聚合成契约字段
 *   - GET /session/{sid}/message/{mid}：404 not_found，以及从会话日志取纯文本
 *   - 设置白名单 7 键、POST /settings 拒未知键/空 patch/非布尔；kb_activity 计数
 *   - 密钥只经 credentials 与 x-kb-key 头传递，不出现在 /ping 或响应体里
 *   - dispose() 只停自己拉起的 daemon
 *
 * 用法：node tests/host.mjs [--keep]
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const KEEP = process.argv.includes('--keep');
const PREFIX = '/api/knowledge-butler';
const KEY = 'sk-test-' + Math.random().toString(36).slice(2, 10);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-host-'));
process.env.KB_RUNTIME_DIR = path.join(tmp, 'rt');
// 会话日志的兜底路径指到临时目录：绝不碰用户真实的 ~/.dsh/sessions。
process.env.KB_SESSIONS_DIR = path.join(tmp, 'sessions');
const STORE = path.join(tmp, 'Store');
fs.mkdirSync(process.env.KB_RUNTIME_DIR, { recursive: true });

/* -------------------------------------------------- 伪造会话日志（message 兜底） */

const EVENT_TIME = 1_700_000_001_000;
const PLAIN_SID = 'fake-plain-session';
const PLAIN_MID = 'msg-plain-1';
const ZSTD_SID = 'fake-zstd-session';
const ZSTD_MID = 'msg-zstd-1';

/** 与真实日志同形：reasoning/tool-call 块不算正文，只拼 text 块。 */
function assistantEvent(seq, messageId, texts) {
  return {
    type: 'assistant/message',
    seq,
    time: EVENT_TIME,
    data: {
      turn: 1,
      step: 1,
      message: {
        role: 'assistant',
        id: messageId,
        content: [
          { type: 'reasoning', text: '先想一想' },
          ...texts.map((text) => ({ type: 'text', text })),
        ],
      },
    },
  };
}

function writeFakeSession(sessionId, fileName, buffer) {
  const dir = path.join(process.env.KB_SESSIONS_DIR, '--fake-workspace--', sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, fileName), buffer);
}

const plainEvents = [
  { type: 'session', seq: 1, time: EVENT_TIME - 1000, data: {} },
  assistantEvent(2, PLAIN_MID, ['第一段回答。', '第二段说明。']),
];
writeFakeSession(
  PLAIN_SID,
  'session.v4.jsonl',
  `${plainEvents.map((event) => JSON.stringify(event)).join('\n')}\n`,
);
// 真机上新会话是「一帧一帧追加」的多帧 zstd：整文件只当一帧解会丢掉后面的内容。
const zstdEvents = [
  { type: 'session', seq: 1, time: EVENT_TIME - 1000, data: {} },
  { type: 'user/message', seq: 2, time: EVENT_TIME - 900, data: { turn: 1, message: { plain: '问题' } } },
  assistantEvent(3, ZSTD_MID, ['多帧 zstd 也能读。']),
];
writeFakeSession(
  ZSTD_SID,
  'session.v4.jsonl.zstd',
  Buffer.concat(
    zstdEvents.map((event) => zlib.zstdCompressSync(Buffer.from(`${JSON.stringify(event)}\n`, 'utf8'))),
  ),
);

let failures = 0;
let checks = 0;

function ok(name, extra) {
  checks += 1;
  console.log(`  ✓ ${name}${extra ? ` — ${extra}` : ''}`);
}

function bad(name, err) {
  checks += 1;
  failures += 1;
  console.log(`  ✗ ${name}\n      ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n      ') : err}`);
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

/* ------------------------------------------------------- fake cordis ctx */

const registered = [];
const effects = [];
const hostTools = new Map();
const hostToolOptions = new Map();
const promptSections = [];
/** 注册时同步取到的 section.text 结果，用来验证「必须是 string」这条契约。 */
const sectionProbes = new Map();
let credentialWrites = 0;
const credential = { value: null };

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
    async resolve(ref) {
      assert(ref === 'SILICONFLOW_API_KEY', `意外的凭据引用 ${ref}`);
      return credential.value ? { value: credential.value, source: 'store' } : undefined;
    },
    async describe(ref) {
      assert(ref === 'SILICONFLOW_API_KEY', `意外的凭据引用 ${ref}`);
      return { configured: !!credential.value, source: credential.value ? 'store' : null, writable: true };
    },
    async set(ref, value) {
      credentialWrites += 1;
      credential.value = value;
    },
    async unset() {
      credentialWrites += 1;
      credential.value = null;
    }
  },
  effect(fn) {
    // 真实 Cordis：effect() 登记清理函数，插件卸载时统一回调。
    const off = fn();
    const disposer = () => typeof off === 'function' && off();
    effects.push(disposer);
    return disposer;
  },
  // agent 集成要用的两个服务：工具注册表与系统提示。
  get(name) {
    if (name === 'tools') {
      return {
        register(definition, options) {
          hostTools.set(definition.name, definition);
          hostToolOptions.set(definition.name, options || {});
          return () => {
            hostTools.delete(definition.name);
            hostToolOptions.delete(definition.name);
          };
        }
      };
    }
    if (name === 'systemPrompt') {
      return {
        section(section) {
          promptSections.push(section);
          // 复刻真实 harness 的取值方式：section.text 被同步调用，结果直接当字符串用
          // （dsh-system-prompt 的 assemble() 不 await）。这里提前把「返回 Promise」
          // 这种违约抓出来——真实环境里它会变成 "text.indexOf is not a function"，
          // 把整轮对话打挂，且报错离现场很远。
          const probe = typeof section.text === 'function' ? section.text({}) : section.text;
          // 顺手吞掉可能的 Promise 拒绝，避免测试进程被 unhandled rejection 打断。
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

/* ------------------------------------------------------------ http utils */

let server;
let base;

function request(method, route, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(route, base);
    const init = { method, headers: { ...headers } };
    let payload = null;
    if (body !== undefined && body !== null) {
      if (typeof body === 'string' || Buffer.isBuffer(body)) {
        payload = body;
        init.headers['content-type'] = init.headers['content-type'] || 'application/octet-stream';
      } else {
        payload = JSON.stringify(body);
        init.headers['content-type'] = 'application/json';
      }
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
          /* 非 JSON 由调用方判断 */
        }
        resolve({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function expectOk(name, method, route, body, extra = {}) {
  return check(name, async () => {
    const res = await request(method, route, body, extra.headers);
    assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 300)}`);
    assert(res.json && res.json.ok === true, `信封不是 ok：${res.text.slice(0, 300)}`);
    return extra.then ? extra.then(res.json.data) : undefined;
  });
}

/* ------------------------------------------------------------------ main */

const mod = await import(path.join(ROOT, 'index.js'));
const agentMod = await import(path.join(ROOT, 'src/host/agent.js'));

await check('index.js 导出 name / inject / apply', () => {
  assert(mod.name === 'knowledge-butler', `name=${mod.name}`);
  assert(Array.isArray(mod.inject) && mod.inject.includes('webServer'), `inject=${mod.inject}`);
  assert(typeof mod.apply === 'function', 'apply 不是函数');
});

mod.apply(ctx);
// 插件把注册都包在 ctx.effect() 里；这里模拟容器卸载：回调每个 effect 的清理函数。
const dispose = () => {
  while (effects.length) {
    const off = effects.pop();
    try {
      off();
    } catch {
      /* 清理失败不影响后续断言 */
    }
  }
};

await check('注册了 {kind:prefix, path:/api/knowledge-butler}', () => {
  assert(registered.length === 1, `注册了 ${registered.length} 条路由`);
  const r = registered[0];
  assert(r.kind === 'prefix', `kind=${r.kind}`);
  assert(r.path === PREFIX, `path=${r.path}`);
  assert(typeof r.handler === 'function', 'handler 不是函数');
});

server = http.createServer((req, res) => {
  const desc = registered[0];
  if (!desc) {
    res.writeHead(503).end('plugin disposed');
    return;
  }
  desc.handler(req, res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
base = `http://127.0.0.1:${server.address().port}`;

console.log(`\n[host] ${base}${PREFIX}  runtime=${process.env.KB_RUNTIME_DIR}`);

// 状态条的关键契约：daemon 还没起来（这一刻通常还没起）也必须拿到 200 与灰态字段。
await check('GET /session/{sid}/state 在 daemon 未就绪时也返回 200', async () => {
  const res = await request('GET', `${PREFIX}/session/test-session/state`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  assert(res.json && res.json.ok === true, `信封不是 ok：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.daemon && ['down', 'ready', 'degraded'].includes(d.daemon.state), `daemon.state=${d.daemon && d.daemon.state}`);
  assert(Array.isArray(d.collections), 'collections 不是数组');
  assert(d.settings && Object.keys(d.settings).length === 7, `settings 键数=${d.settings && Object.keys(d.settings).length}`);
  assert(d.activity && ['searches', 'cites', 'turn'].every((k) => typeof d.activity[k] === 'number'), 'activity 缺字段');
  assert(d.notes && typeof d.notes.total === 'number' && Array.isArray(d.notes.recent), 'notes 形状不对');
  return `daemon=${d.daemon.state} store=${d.store ? d.store.store_id : 'null'}`;
});

// 第一次访问应该把 daemon 拉起来
const ping = await check('GET /ping 首次访问即拉起 daemon', async () => {
  const res = await request('GET', `${PREFIX}/ping`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.alive, `daemon 没起来：${JSON.stringify(d)}`);
  assert(d.daemon && d.daemon.port, 'ping 没有 daemon 端口');
  assert(d.python, 'ping 没有 python 路径');
  assert('python_error' in d, 'ping 缺少 python_error');
  assert(d.mcp && typeof d.mcp.ready === 'boolean', 'ping 缺少 mcp.ready');
  assert(d.mcp.script.endsWith('mcp_server.py'), `mcp.script=${d.mcp.script}`);
  assert(Array.isArray(d.mcp.tools) && d.mcp.tools.length === 15, `mcp.tools=${d.mcp.tools && d.mcp.tools.length}`);
  assert(d.mcp.transport === 'stdio', `mcp.transport=${d.mcp.transport}`);
  return `pid=${d.daemon.pid} port=${d.daemon.port} python=${path.basename(d.python)}`;
});

await expectOk('GET /health 经代理返回 ready', 'GET', `${PREFIX}/health`, undefined, {
  then: (d) => {
    assert(d.version, 'health 缺 version');
    assert(d.build_id && d.build_id.length === 16, `health 缺 build_id: ${d.build_id}`);
    assert(['ready', 'degraded'].includes(d.daemon_state), `daemon_state=${d.daemon_state}`);
    return `state=${d.daemon_state} degraded=${JSON.stringify(d.degraded)}`;
  }
});

await check('密钥未配置时 /credential 报告未配置', async () => {
  const res = await request('GET', `${PREFIX}/credential`);
  assert(res.status === 200, `HTTP ${res.status}`);
  assert(res.json.data.configured === false, `configured=${res.json.data.configured}`);
  assert(!('value' in res.json.data), '返回体里不该有 value 字段');
});

let storeId = null;
let collectionId = null;

await expectOk('POST /stores/create 经代理建仓库', 'POST', `${PREFIX}/stores/create`, {
  path: STORE,
  name: 'HostE2E',
  collections: ['baroque']
}, {
  then: (d) => {
    storeId = d.store_id;
    collectionId = d.collections[0].collection_id || d.collections[0].id;
    assert(storeId, '缺 store_id');
    return `store=${storeId} collection=${collectionId}`;
  }
});

const SAMPLE = `# 判断七音\n\n〔p.49〕先在低音上找七音。\n\n〔p.50〕再看解决方向。\n`;

await expectOk('POST upload 原始字节 + x-kb-filename', 'POST', `${PREFIX}/collections/${collectionId}/upload?store=${storeId}`, Buffer.from(SAMPLE, 'utf8'), {
  headers: { 'x-kb-filename': 'C099.md' },
  then: (d) => {
    assert(d.doc_id, '缺 doc_id');
    return `slug=${d.slug} job=${d.job_id}`;
  }
});

// 等索引完成（代理 /jobs/{id}）
await check('索引任务经代理轮询到完成', async () => {
  const docs = await request('GET', `${PREFIX}/collections/${collectionId}/docs?store=${storeId}`);
  assert(docs.status === 200, `docs HTTP ${docs.status}`);
  let list = docs.json.data.docs || [];
  for (let i = 0; i < 40; i++) {
    list = (await request('GET', `${PREFIX}/collections/${collectionId}/docs?store=${storeId}`)).json.data.docs || [];
    if (list.length && ['done', 'indexed'].includes(list[0].status)) return `status=${list[0].status}`;
    if (list.length && ['error', 'needs_ocr'].includes(list[0].status)) throw new Error(`索引失败：${list[0].status}`);
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`索引超时，最后状态 ${list[0] && list[0].status}`);
});

await expectOk('GET search 返回 citation', 'GET', `${PREFIX}/collections/${collectionId}/search?store=${storeId}&q=${encodeURIComponent('低音')}`, undefined, {
  then: (d) => {
    assert((d.results || []).length, '没有命中');
    const r = d.results[0];
    assert(String(r.citation).startsWith('[['), `citation=${r.citation}`);
    return `hit=${r.citation} score=${r.score}`;
  }
});

// ---- 密钥流程 ----
await check('POST /credential 空值被拒', async () => {
  const res = await request('POST', `${PREFIX}/credential`, { value: '   ' });
  assert(res.status >= 400 && res.status < 500, `空值竟然被接受：HTTP ${res.status}`);
});

await check('POST /credential 保存密钥（不回显）', async () => {
  const before = credentialWrites;
  const res = await request('POST', `${PREFIX}/credential`, { value: KEY });
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  assert(credentialWrites === before + 1, '没有写到 credentials');
  assert(credential.value === KEY, 'credentials 里的值与提交的不一致');
  const body = res.text;
  assert(!body.includes(KEY), '响应体里回显了明文密钥');
  return '写入 credentials 且未回显';
});

await check('保存后 GET /credential 只给掩码', async () => {
  const res = await request('GET', `${PREFIX}/credential`);
  assert(res.json.data.configured === true, 'configured 不是 true');
  assert(res.json.data.masked && !res.json.data.masked.includes(KEY), `masked=${res.json.data.masked}`);
  assert(!res.text.includes(KEY), '响应体泄露明文');
  return res.json.data.masked;
});

await check('POST /admin/key 把密钥推进 daemon', async () => {
  const res = await request('POST', `${PREFIX}/admin/key`, {});
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  assert(!res.text.includes(KEY), '响应里泄露密钥');
  const health = await request('GET', `${PREFIX}/health`);
  assert(health.json.data.has_key === true, `daemon has_key=${health.json.data.has_key}`);
  return 'daemon has_key=true';
});

await check('DELETE /credential 清除', async () => {
  const res = await request('DELETE', `${PREFIX}/credential`);
  assert(res.status === 200, `HTTP ${res.status}`);
  assert(credential.value === null, 'credentials 没清掉');
  const after = await request('GET', `${PREFIX}/credential`);
  assert(after.json.data.configured === false, '清除后仍报告已配置');
});

await check('未知子路径透传给 daemon（404 not_found）', async () => {
  const res = await request('GET', `${PREFIX}/definitely-not-a-route`);
  assert([404, 400].includes(res.status), `HTTP ${res.status}`);
  assert(res.json && res.json.ok === false, '不是错误信封');
});

await check('方法不允许返回 405 或 404', async () => {
  const res = await request('PATCH', `${PREFIX}/ping`);
  assert([404, 405].includes(res.status), `HTTP ${res.status}`);
});

// ---- 插件设置 & agent 集成 ----

await check('GET /settings 返回白名单里的 7 个开关', async () => {
  const res = await request('GET', `${PREFIX}/settings`);
  assert(res.status === 200, `HTTP ${res.status}`);
  const d = res.json.data;
  const keys = Object.keys(d).sort();
  const want = [
    'agentAutoAttach',
    'agentPrompt',
    'agentTools',
    'dockBar',
    'noteSuggest',
    'saveAction',
    'turnSuggest',
  ];
  assert(keys.join(',') === want.join(','), `键=${keys.join(',')}`);
  assert(d.agentTools === true, `agentTools=${d.agentTools}`);
  assert(d.noteSuggest === true, `noteSuggest=${d.noteSuggest}`);
  assert(keys.every((key) => d[key] === true), '默认值不全是 true');
  return `${keys.length} 个键全是默认 true`;
});

await check('P1-H6：settings.json 外部修改后无需重启即生效（mtime 缓存失效）', async () => {
  const file = path.join(process.env.KB_RUNTIME_DIR, 'settings.json');
  fs.writeFileSync(file, `${JSON.stringify({ dockBar: false, noteSuggest: false }, null, 2)}\n`, { mode: 0o600 });
  const res = await request('GET', `${PREFIX}/settings`);
  assert(res.status === 200, `HTTP ${res.status}`);
  assert(res.json.data.dockBar === false, '外部写入的 dockBar=false 没生效');
  assert(res.json.data.noteSuggest === false, '外部写入的 noteSuggest=false 没生效');
  assert(res.json.data.agentTools === true, '缺键应回默认 true');
  await request('POST', `${PREFIX}/settings`, { dockBar: true, noteSuggest: true });
  return 'mtime 变化后立即读到新值';
});

await check('POST /settings 拒未知键 / 空 patch / 非布尔', async () => {
  const unknown = await request('POST', `${PREFIX}/settings`, { agentTools: false, junk: 'x' });
  assert(unknown.status === 400, `未知键应当 400，实际 ${unknown.status}`);
  assert(unknown.json.error.code === 'bad_request', `错误码=${unknown.json.error.code}`);
  const empty = await request('POST', `${PREFIX}/settings`, {});
  assert(empty.status === 400, `空 patch 应当 400，实际 ${empty.status}`);
  const notBoolean = await request('POST', `${PREFIX}/settings`, { dockBar: 'yes' });
  assert(notBoolean.status === 400, `非布尔应当 400，实际 ${notBoolean.status}`);
  // 未知键整体拒绝：不能悄悄把 agentTools 改了。
  const check = await request('GET', `${PREFIX}/settings`);
  assert(check.json.data.agentTools === true, '被拒的请求改了设置');
  const good = await request('POST', `${PREFIX}/settings`, { dockBar: false, saveAction: false });
  assert(good.status === 200, `合法 patch HTTP ${good.status}：${good.text.slice(0, 200)}`);
  assert(good.json.data.dockBar === false && good.json.data.saveAction === false, '合法 patch 没生效');
  assert(good.json.data.turnSuggest === true, '没改的键被覆盖了');
  await request('POST', `${PREFIX}/settings`, { dockBar: true, saveAction: true });
  return '400/400/400 → 200 → 复原';
});

// ---- 写接口的同源保护（CSRF） ----

await check('跨源写设置被拒（CSRF）', async () => {
  const res = await request('POST', `${PREFIX}/settings`, { dockBar: false }, { origin: 'https://evil.example' });
  assert(res.status === 403, `跨源写应当 403，实际 ${res.status}`);
  assert(res.json.error.code === 'forbidden_origin', `错误码=${res.json.error.code}`);
  const after = await request('GET', `${PREFIX}/settings`);
  assert(after.json.data.dockBar === true, '被拒的跨源请求改了设置');
  return '403 + 设置未变';
});

await check('同源写设置通过', async () => {
  const res = await request('POST', `${PREFIX}/settings`, { dockBar: false }, { origin: base });
  assert(res.status === 200, `同源写 HTTP ${res.status}：${res.text.slice(0, 200)}`);
  assert(res.json.data.dockBar === false, '同源写没生效');
  await request('POST', `${PREFIX}/settings`, { dockBar: true }, { origin: base });
  return '200 + 生效';
});

await check('无 Origin 的非 JSON 写设置被拒', async () => {
  const res = await request('POST', `${PREFIX}/settings`, '{"dockBar":false}', { 'content-type': 'text/plain' });
  assert(res.status === 403, `text/plain 写应当 403，实际 ${res.status}`);
  const after = await request('GET', `${PREFIX}/settings`);
  assert(after.json.data.dockBar === true, '被拒的 text/plain 请求改了设置');
  return '403 + 设置未变';
});

await check('kb_activity 计数：searches / cites / turn', () => {
  const activity = agentMod.createActivity();
  assert(activity && typeof activity.note === 'function' && typeof activity.read === 'function', '没有导出 createActivity');
  const after = activity.note({
    sessionId: 'test-session',
    turn: 7,
    tool: 'kb_search',
    text: '[[C099#p49]] 以及 C011 p.12 和 bach_precepts_1994 p.49',
  });
  assert(after && after.turn === 7, `turn=${after && after.turn}`);
  assert(after.searches === 1, `searches=${after.searches}`);
  assert(after.cites === 3, `cites=${after.cites}（期望 3：1 个 [[…]] + 2 个 slug p.N）`);
  assert(agentMod.countCitations('这段话里没有任何引用') === 0, 'countCitations 把普通文本算成引用');
  return `${after.searches} 检索 / ${after.cites} 引用 / turn ${after.turn}`;
});

await check('GET /session/{sid}/state 聚合 daemon 数据（?collection= 认名字）', async () => {
  const res = await request('GET', `${PREFIX}/session/test-session/state?collection=baroque`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.daemon.state === 'ready', `daemon.state=${d.daemon.state}`);
  assert(d.store && d.store.store_id === storeId, `store=${JSON.stringify(d.store)}`);
  assert(d.collections.length === 1, `collections 数量=${d.collections.length}`);
  const collection = d.collections[0];
  assert(collection.id === collectionId, `collection.id=${collection.id}（期望 ${collectionId}）`);
  assert(typeof collection.docs === 'number' && collection.docs >= 1, `docs=${collection.docs}`);
  assert(collection.vectors && typeof collection.vectors.count === 'number', 'vectors.count 不是数字');
  assert('model' in collection.vectors && 'dim' in collection.vectors, 'vectors 缺 model/dim');
  assert(
    d.line === null ||
      (d.line.line_id && typeof d.line.mastered === 'number' && typeof d.line.open === 'number'),
    `line=${JSON.stringify(d.line)}`,
  );
  assert(typeof d.notes.total === 'number' && Array.isArray(d.notes.recent), 'notes 形状不对');
  // 每个 install 有自己的 activity 实例；未调用工具时应为零，形状必须稳定。
  assert(d.activity && typeof d.activity.searches === 'number' && typeof d.activity.cites === 'number', `activity=${JSON.stringify(d.activity)}`);
  return `docs=${collection.docs} vectors=${collection.vectors.count} 笔记=${d.notes.total} 活动=${d.activity.searches}/${d.activity.cites}`;
});

await check('GET /session/{sid}/message/{mid} 找不到时 404 not_found', async () => {
  const res = await request('GET', `${PREFIX}/session/test-session/message/no-such-message`);
  assert(res.status === 404, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  assert(res.json && res.json.ok === false, '不是错误信封');
  assert(res.json.error && res.json.error.code === 'not_found', `错误码=${res.json.error && res.json.error.code}`);
  return '404 not_found';
});

await check('GET /session/{sid}/message/{mid} 从会话日志取纯文本（jsonl）', async () => {
  const res = await request('GET', `${PREFIX}/session/${PLAIN_SID}/message/${PLAIN_MID}`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.text === '第一段回答。第二段说明。', `text=${JSON.stringify(d.text)}`);
  assert(d.role === 'assistant', `role=${d.role}`);
  assert(d.at === new Date(EVENT_TIME).toISOString(), `at=${d.at}`);
  return `assistant @ ${d.at}`;
});

await check('GET /session/{sid}/message/{mid} 能解多帧 zstd 日志', async () => {
  const res = await request('GET', `${PREFIX}/session/${ZSTD_SID}/message/${ZSTD_MID}`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  assert(res.json.data.text === '多帧 zstd 也能读。', `text=${JSON.stringify(res.json.data.text)}`);
  return 'multi-frame zstd';
});

await check('P1-H4：session/message 的路径穿越段被 400 拒绝', async () => {
  const badSession = encodeURIComponent('../../etc/passwd');
  const state = await request('GET', `${PREFIX}/session/${badSession}/state`);
  assert(state.status === 400, `state 应当 400，实际 ${state.status}`);
  assert(state.json.error.code === 'bad_request', `state 错误码=${state.json.error.code}`);
  const badMessage = encodeURIComponent('../../secret');
  const message = await request('GET', `${PREFIX}/session/${PLAIN_SID}/message/${badMessage}`);
  assert(message.status === 400, `message 应当 400，实际 ${message.status}`);
  assert(message.json.error.code === 'bad_request', `message 错误码=${message.json.error.code}`);
  return '400 + bad_request（编码的 ../ 未落到文件系统）';
});

await check('agent 集成注册了系统提示段与 4 个工具', async () => {
  assert(promptSections.length === 1, `提示段数量 ${promptSections.length}`);
  const names = [...hostTools.keys()].sort();
  const want = ['kb_get', 'kb_jump', 'kb_note_save', 'kb_search'];
  assert(names.join(',') === want.join(','), `工具名 ${names.join(',')}`);
  const search = hostTools.get('kb_search');
  assert(typeof search.execute === 'function', 'kb_search 没有 execute');
  assert(search.parameters && search.parameters.properties.query, 'kb_search 缺 query 参数');
  for (const name of ['mode', 'line', 'debug', 'all_collections']) {
    assert(search.parameters.properties[name], `kb_search 缺 ${name} 参数（P1-M1）`);
  }
  const get = hostTools.get('kb_get');
  assert(!get.parameters.required || !get.parameters.required.includes('page'), 'kb_get 不应必填 page');
  const note = hostTools.get('kb_note_save');
  assert(note.parameters.properties.sources, 'kb_note_save 缺 sources（P1-M1）');
  assert(note.parameters.properties.dedupe_key, 'kb_note_save 缺 dedupe_key（P1-M1）');
  const noPage = agentMod.formatSearch({ results: [{ slug: 'C011', title: '无页码命中' }] });
  assert(noPage.includes('[[C011]]') && !noPage.includes('[[C011#]]'), `无页码引用=${noPage}`);
  const withPage = agentMod.formatSearch({ results: [{ slug: 'C011', page: 49, title: '有页码命中' }] });
  assert(withPage.includes('[[C011#49]]'), `有页码引用=${withPage}`);
  const blocks = search.output.render({ query: 'x' }, '结果文本');
  assert(blocks[0].type === 'text' && blocks[0].text === '结果文本', 'render 没返回文本块');
  return names.join(',');
});

await check('kb_jump 书页换算优先 book_to_pdf，不再按 spread 猜', async () => {
  const f = agentMod.pdfPageForJump;
  assert(typeof f === 'function', '没有导出 pdfPageForJump');
  assert(f({ book_to_pdf: { 49: 49 }, spread: true }, 49) === 49, 'spread 恒等映射');
  assert(
    f({ page_offset: { kind: 'offset', delta: -21 } }, 49) === 70,
    'offset 书页 49 应换算成 PDF 70',
  );
  assert(
    f({ book_to_pdf: { 48: 28, 100: 55 }, page_offset: { kind: 'unknown' } }, 48) === 28,
    '逐页映射 p.48 → 28',
  );
  assert(
    f({ book_to_pdf: {}, page_offset: { kind: 'unknown' }, spread: true }, 49) === null,
    'unknown 且无映射必须返回 null，不能猜 ceil(49/2)',
  );
  assert(f({ book_to_pdf: { 49: null }, page_offset: { kind: 'same' } }, 49) === null, '显式 null 映射');
  return '4 组换算 + 缺页 null';
});

await check('提示段 text 同步返回 string（DSH 不会 await section.text）', async () => {
  // 回归用例：曾经写成 `text: async () => ...`，harness 装配 prompt 时拿到 Promise，
  // 在 renderPrompt → interpolate 里执行 text.indexOf('{{') 直接把整轮 step 打挂，
  // 报错只有一句 "text.indexOf is not a function"，离现场极远。
  const section = promptSections[0];
  assert(section, '没有注册提示段');
  const value = typeof section.text === 'function' ? section.text({}) : section.text;
  assert(
    typeof value === 'string',
    `section.text 必须同步返回 string，实际是 ${Object.prototype.toString.call(value)}；` +
    '若返回 Promise，真实 harness 会抛 "text.indexOf is not a function"',
  );
  const probed = sectionProbes.get(section.name);
  assert(typeof probed === 'string', `注册瞬间取到的 text 也不是 string：${Object.prototype.toString.call(probed)}`);
  assert(value.includes('kb_search') && value.includes('kb_get'), '提示段没有引导使用 kb_search / kb_get');
  return `string, ${value.length} 字符`;
});

await check('关掉开关后工具的 when() 返回 false（会话里彻底下线）', async () => {
  const opts = hostToolOptions.get('kb_search');
  assert(opts && typeof opts.when === 'function', 'register 没传 when 选项');
  assert(opts.when() === true, '开关开着时 when 应为 true');
  await request('POST', `${PREFIX}/settings`, { agentTools: false });
  assert(opts.when() === false, '开关关掉后 when 仍为 true');
  await request('POST', `${PREFIX}/settings`, { agentTools: true });
  return 'when(): true → false → true';
});

// ---- dispose ----
await check('dispose() 移除路由并停掉自己拉起的 daemon', async () => {
  const pid = ping && ping.daemon && ping.daemon.pid;
  dispose();
  assert(registered.length === 0, '路由没有被移除');
  assert(hostTools.size === 0, `工具没有撤销：${[...hostTools.keys()].join(',')}`);
  assert(promptSections.length === 0, '系统提示段没有撤销');
  if (pid) {
    for (let i = 0; i < 30; i++) {
      try {
        process.kill(pid, 0);
      } catch {
        return `pid ${pid} 已退出`;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`pid ${pid} 仍在运行`);
  }
  return undefined;
});

// P1-M1 的执行断言：schema 之外还要确认参数真的透传、越界的 k 被夹住、
// kb_get 不传 page 时不猜页码（和 MCP 侧行为对齐）。
await check('P1-M1：kb_search 透传 mode/line/debug，k 夹到 1..12；kb_get 无页返回整段', async () => {
  const calls = [];
  const tools = new Map();
  const fakeCtx = {
    get(name) {
      if (name === 'tools') {
        return {
          register(definition) {
            tools.set(definition.name, definition);
            return () => tools.delete(definition.name);
          }
        };
      }
      if (name === 'systemPrompt') {
        return { section: () => () => {} };
      }
      return undefined;
    }
  };
  const healthPayload = {
    default_store: 'S1',
    stores: [
      {
        store_id: 'S1',
        name: '本地库',
        collections: [{ collection_id: 'C011', name: 'C011' }]
      }
    ]
  };
  async function fakeCallDaemon(method, sub, body) {
    calls.push({ method, sub, body });
    if (sub === '/health') return healthPayload;
    if (/\/search\?/.test(sub)) {
      return { results: [{ doc_id: 'd1', slug: 'C011', page: 49, title: '示例命中', score: 1 }], degraded: [] };
    }
    if (sub === '/notes') return { note_id: 'n1', title: '测试笔记' };
    if (/\/collections\/[^/]+\/docs\?/.test(sub)) {
      // 按 slug 取正文时先列一遍资料，拿 doc_id。
      return { docs: [{ doc_id: 'd1', slug: 'C011', title: '示例资料' }] };
    }
    if (/^\/docs\/d1\?/.test(sub)) {
      return { slug: 'C011', title: '示例资料', page: 3, span: 1, body: '整段正文', pages: 100 };
    }
    return {};
  }
  const layer = agentMod.installAgentLayer({
    ctx: fakeCtx,
    callDaemon: fakeCallDaemon,
    settings: { read: () => ({ agentTools: true, agentPrompt: true }) },
    log: () => {}
  });
  const exec = { agent: { id: 'sess-1' } };
  try {
    const search = tools.get('kb_search');
    assert(search, '没有注册 kb_search');
    await search.execute({ query: '前奏曲', mode: 'vector', line: 'L1', debug: true, k: 99 }, exec);
    const searchCall = calls.find((c) => /\/collections\/C011\/search\?/.test(c.sub));
    assert(searchCall, `检索没有打到 /collections/C011/search：${calls.map((c) => c.sub).join(' , ')}`);
    assert(/[?&]mode=vector(&|$)/.test(searchCall.sub), `mode 没透传：${searchCall.sub}`);
    assert(/[?&]line=L1(&|$)/.test(searchCall.sub), `line 没透传：${searchCall.sub}`);
    assert(/[?&]debug=1(&|$)/.test(searchCall.sub), `debug 没透传：${searchCall.sub}`);
    assert(/[?&]k=12(&|$)/.test(searchCall.sub), `k=99 没夹到 12：${searchCall.sub}`);
    assert(/[?&]store=/.test(searchCall.sub), `store 没带上：${searchCall.sub}`);

    const get = tools.get('kb_get');
    const noPage = await get.execute({ slug: 'C011' }, exec);
    const docCall = calls.filter((c) => /^\/docs\/d1\?/.test(c.sub)).pop();
    assert(docCall, `kb_get 没有按 doc_id 取正文：${calls.map((c) => c.sub).join(' , ')}`);
    assert(!/[?&]page=/.test(docCall.sub), `不传 page 时不该猜页码：${docCall.sub}`);
    assert(noPage.includes('[[C011]]') && !noPage.includes('[[C011#]]'), `无页引用=${noPage}`);
    assert(noPage.includes('整段正文'), `无页时应返回整段正文：${noPage}`);

    const withPage = await get.execute({ slug: 'C011', page: 3 }, exec);
    const pageCall = calls.filter((c) => /^\/docs\/d1\?/.test(c.sub)).pop();
    assert(/[?&]page=3(&|$)/.test(pageCall.sub), `有 page 时应透传：${pageCall.sub}`);
    assert(withPage.includes('[[C011#3]]'), `有页引用=${withPage}`);

    const note = tools.get('kb_note_save');
    await note.execute(
      { title: '测试笔记', body: '正文', sources: ['C011#p49'], dedupe_key: 'k1' },
      exec
    );
    const noteCall = calls.find((c) => c.method === 'POST' && /\/notes$/.test(c.sub));
    assert(noteCall, 'kb_note_save 没有 POST /notes');
    assert(noteCall.body && noteCall.body.dedupe_key === 'k1', `dedupe_key 没透传：${JSON.stringify(noteCall.body)}`);
    assert(
      noteCall.body && /## 引用/.test(noteCall.body.body || '') && /\[\[C011#p49\]\]/.test(noteCall.body.body || ''),
      `sources 没写进正文：${JSON.stringify(noteCall.body)}`
    );
    return 'mode/line/debug/k/store 透传 + 无页整段 + sources/dedupe_key';
  } finally {
    layer.dispose();
  }
});

server.close();
await new Promise((r) => setTimeout(r, 200));

if (!KEEP) fs.rmSync(tmp, { recursive: true, force: true });
else console.log(`\n临时目录保留：${tmp}`);

console.log();
if (failures) {
  console.log(`✗ ${failures}/${checks} 项失败`);
  process.exit(1);
} else {
  console.log(`✔ 全部 ${checks} 项通过`);
}
