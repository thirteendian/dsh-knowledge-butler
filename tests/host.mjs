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
 *   - daemon 换进程（丢失内存密钥）后，下一次 /ping 自动补推（healKey）
 *   - dispose() 只停自己拉起的 daemon
 *
 * 用法：node tests/host.mjs [--keep]
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SETTING_KEYS } from '../src/host/settings.js';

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

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(probe, tries = 50, gap = 100) {
  for (let i = 0; i < tries; i++) {
    if (await probe()) return true;
    await new Promise((r) => setTimeout(r, gap));
  }
  return false;
}

function readRuntime() {
  try {
    return JSON.parse(fs.readFileSync(path.join(process.env.KB_RUNTIME_DIR, 'runtime.json'), 'utf8'));
  } catch {
    return null;
  }
}

// 直连 daemon（带 Bearer 但不带 x-kb-key）：用来观察 daemon 内存里有没有密钥。
function daemonGet(pathname) {
  const rt = readRuntime();
  if (!rt || !rt.port || !rt.token) return Promise.resolve(null);
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port: rt.port, path: pathname, method: 'GET', headers: { authorization: `Bearer ${rt.token}` } },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          try {
            const envelope = JSON.parse(text);
            resolve(envelope && envelope.ok ? envelope.data : null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.setTimeout(1500, () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}


// 直连 daemon 写学习线（session_log 提交需要一条真实学习线）。
function daemonCall(method, pathname, body) {
  const rt = readRuntime();
  if (!rt || !rt.port || !rt.token) return Promise.resolve(null);
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: rt.port,
        path: pathname,
        method,
        headers: {
          authorization: `Bearer ${rt.token}`,
          ...(payload ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {})
        }
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          try {
            const envelope = JSON.parse(text);
            resolve(envelope && envelope.ok ? envelope.data : null);
          } catch {
            resolve(null);
          }
        });
      }
    );
    req.on('error', () => resolve(null));
    req.setTimeout(3000, () => {
      req.destroy();
      resolve(null);
    });
    if (payload) req.write(payload);
    req.end();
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
  assert(
    d.settings && Object.keys(d.settings).length === SETTING_KEYS.length,
    `settings 键数=${d.settings && Object.keys(d.settings).length}（白名单 ${SETTING_KEYS.length}）`
  );
  assert(d.activity && ['searches', 'cites', 'turn'].every((k) => typeof d.activity[k] === 'number'), 'activity 缺字段');
  assert(d.notes && typeof d.notes.total === 'number' && Array.isArray(d.notes.recent), 'notes 形状不对');
  return `daemon=${d.daemon.state} store=${d.store ? d.store.store_id : 'null'}`;
});

// PDF 跳转不依赖 daemon：灰态也要有 jumps 字段，开关/扫码接口不能因 daemon 未起而 500。
await check('state 灰态里带 jumps {enabled:true,total:0}', async () => {
  const res = await request('GET', `${PREFIX}/session/test-session/state`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.jumps && d.jumps.enabled === true, `jumps=${JSON.stringify(d.jumps)}`);
  assert(d.jumps.total === 0, `jumps.total=${d.jumps.total}`);
  return `jumps=${JSON.stringify(d.jumps)}`;
});

await check('jumps settings 默认开启，POST false 后 GET false', async () => {
  const sid = 'jumps-settings-session';
  const route = `${PREFIX}/session/${sid}/jumps/settings`;
  const first = await request('GET', route);
  assert(first.status === 200, `GET HTTP ${first.status}：${first.text.slice(0, 200)}`);
  assert(first.json.data.enabled === true, `默认 enabled=${JSON.stringify(first.json.data)}`);
  const off = await request('POST', route, { enabled: false });
  assert(off.status === 200, `POST HTTP ${off.status}：${off.text.slice(0, 200)}`);
  assert(off.json.data.enabled === false, `POST enabled=${JSON.stringify(off.json.data)}`);
  const read = await request('GET', route);
  assert(read.json.data.enabled === false, `GET enabled=${JSON.stringify(read.json.data)}`);
  const bad = await request('POST', route, { enabled: 'no' });
  assert(bad.status === 400, `非 boolean 应该 400，实际 ${bad.status}`);
  await request('POST', route, { enabled: true }); // 还原，避免影响后续用例
});

await check('jumps scan 非法 turn 返回 400', async () => {
  const route = `${PREFIX}/session/test-session/jumps/scan`;
  const text = await request('POST', route, { turn: 'x' });
  assert(text.status === 400, `turn='x' HTTP ${text.status}`);
  assert(text.json && text.json.ok === false && text.json.error.code === 'bad_request', text.text.slice(0, 200));
  const zero = await request('POST', route, { turn: 0 });
  assert(zero.status === 400, `turn=0 HTTP ${zero.status}`);
});

await check('jumps scan 无正文会话 graceful 返回 no-answer', async () => {
  const res = await request('POST', `${PREFIX}/session/never-seen-session/jumps/scan`, { turn: 1 });
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.enabled === true && Array.isArray(d.jumps) && d.jumps.length === 0, `payload=${JSON.stringify(d)}`);
  assert(d.skipped.some((item) => item.reason === 'no-answer'), `skipped=${JSON.stringify(d.skipped)}`);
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

await check('GET /settings 返回白名单里的全部开关', async () => {
  const res = await request('GET', `${PREFIX}/settings`);
  assert(res.status === 200, `HTTP ${res.status}`);
  const d = res.json.data;
  const keys = Object.keys(d).sort();
  // 白名单以 SETTING_KEYS 为准（OCR 等后续阶段会往里加键，硬编码清单只会越来越旧）。
  const want = SETTING_KEYS.slice().sort();
  assert(keys.join(',') === want.join(','), `键=${keys.join(',')}`);
  assert(d.agentTools === true, `agentTools=${d.agentTools}`);
  assert(d.noteSuggest === true, `noteSuggest=${d.noteSuggest}`);
  // 布尔开关默认都开；非布尔键（如超时秒数）不参与这条断言。
  assert(
    keys.filter((key) => typeof d[key] === 'boolean').every((key) => d[key] === true),
    '布尔开关默认不全是 true'
  );
  return `${keys.length} 个键（布尔开关默认全开）`;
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

// ---- 会话级资料库范围（面板里的「全部资料库 / 某一条」下拉）----
// 用户诉求：选「全部」时会话可以跨库检索；选某一库时只能查这一库。
// 服务端把选择落到会话上，state 与四个 kb_* 工具都按它收窄。

await check('POST /session/{sid}/scope 切到单库后 state 跟着该库走', async () => {
  // 再加一个库：「全部 / 单个」在 state 上才有区别。
  const second = await request('POST', `${PREFIX}/collections`, { store: storeId, name: 'renaissance' });
  assert(second.status === 200, `建第二个库 HTTP ${second.status}：${second.text.slice(0, 200)}`);
  const secondData = second.json.data || {};
  const secondId = secondData.collection_id || secondData.id || 'renaissance';

  const before = await request('GET', `${PREFIX}/session/test-session/scope`);
  assert(before.status === 200, `HTTP ${before.status}：${before.text.slice(0, 200)}`);
  assert(before.json.data.scope.mode === 'all', `默认应是全部：${JSON.stringify(before.json.data.scope)}`);

  const allState = (await request('GET', `${PREFIX}/session/test-session/state`)).json.data;
  assert(allState.collections.length === 2, `「全部」时应看到 2 个库：${allState.collections.length}`);

  const posted = await request('POST', `${PREFIX}/session/test-session/scope`, {
    mode: 'one',
    collection: secondId,
    collection_name: 'renaissance'
  });
  assert(posted.status === 200, `HTTP ${posted.status}：${posted.text.slice(0, 200)}`);
  const written = posted.json.data.scope;
  assert(written.mode === 'one' && written.collection === secondId, `写回=${JSON.stringify(written)}`);

  // 换进程也要读得到：落盘在 <runtime>/session-scope.json。
  const file = path.join(process.env.KB_RUNTIME_DIR, 'session-scope.json');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert(saved['test-session'] && saved['test-session'].collection === secondId, `落盘=${JSON.stringify(saved)}`);

  // 不带 ?collection= 也要落到选中的库：selected 只标这一个，line/notes 也跟它走。
  const scoped = (await request('GET', `${PREFIX}/session/test-session/state`)).json.data;
  assert(scoped.scope && scoped.scope.mode === 'one', `state.scope=${JSON.stringify(scoped.scope)}`);
  const marked = scoped.collections.filter((c) => c.selected).map((c) => c.id);
  assert(marked.length === 1 && marked[0] === secondId, `selected=${JSON.stringify(marked)}（期望 ${secondId}）`);

  // 单库模式缺 collection 必须 400，别静默当「全部」。
  const bad = await request('POST', `${PREFIX}/session/test-session/scope`, { mode: 'one' });
  assert(bad.status === 400, `缺 collection 应 400，实际 ${bad.status}`);
  const badMode = await request('POST', `${PREFIX}/session/test-session/scope`, { mode: 'two' });
  assert(badMode.status === 400, `未知 mode 应 400，实际 ${badMode.status}`);

  // 收回「全部」：state 又回到不限定。
  await request('POST', `${PREFIX}/session/test-session/scope`, { mode: 'all' });
  const back = await request('GET', `${PREFIX}/session/test-session/scope`);
  assert(back.json.data.scope.mode === 'all', `复原失败：${JSON.stringify(back.json.data.scope)}`);
  return `全部 2 库 → 限定 ${secondId}（selected 只有一个）→ 400 校验 → 收回`;
});

await check('系统提示按会话切库：选了单库就只写这一个库', async () => {
  const sid = 'scope-prompt-session';
  const section = promptSections.find((item) => item.name === 'knowledge-butler:library');
  assert(section, '没有注册提示段');
  const before = section.text({ agent: { id: sid } });
  assert(before.includes('**全部资料库**'), `默认应写「全部」：${before.slice(0, 200)}`);

  await request('POST', `${PREFIX}/session/${sid}/scope`, {
    mode: 'one',
    collection: collectionId,
    collection_name: 'baroque'
  });
  const after = section.text({ agent: { id: sid } });
  assert(after.includes('只有「baroque」'), `限定库没写进提示段：${after.slice(0, 300)}`);
  assert(!after.includes('**全部资料库**'), '选了单库之后提示里还写着「全部」');

  // 范围是「按会话」的：别的会话不受影响。
  const other = section.text({ agent: { id: 'another-session' } });
  assert(other.includes('**全部资料库**'), 'scope 泄漏到别的会话了');
  // 空 context / 老装配也要能同步取到字符串（DSH 不 await section.text）。
  const empty = section.text({});
  assert(typeof empty === 'string' && empty.includes('kb_search'), '空 context 取不到提示段');

  await request('POST', `${PREFIX}/session/${sid}/scope`, { mode: 'all' });
  return '全部 → 只有「baroque」→ 别的会话仍是全部';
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

// ---- 需求 4：存笔记要的是「摘要」，不是把整段回答原样塞进去 ----

await check('summarizeMessage 抽结论/要点/引用，标题不带句末标点', async () => {
  const { summarizeMessage, citationsOf } = await import(path.join(ROOT, 'src/host/summary.js'));

  const short = summarizeMessage('第一段回答。第二段说明。', { at: '2024-01-01T00:00:00.000Z' });
  assert(short.title === '第一段回答', `短回答标题=${JSON.stringify(short.title)}`);
  assert(short.body.includes('2024-01-01'), `摘要没带日期：${short.body}`);
  assert(short.type === 'answer' && short.citations.length === 0, `无引用时 type=${short.type}`);

  const raw = [
    '## 终止式的两种写法',
    '',
    '原位终止式在低音上解决到主音（bach_precepts_1994 p.49）。',
    '',
    '- 正格终止：V–I',
    '- 变格终止：IV–I',
    '',
    '结论：先看低音，再看七音解决。'
  ].join('\n');
  const full = summarizeMessage(raw, { at: '2024-02-02T00:00:00.000Z' });
  assert(full.title === '终止式的两种写法', `标题=${JSON.stringify(full.title)}`);
  assert(/\*\*结论\*\*/.test(full.body) && /\*\*要点\*\*/.test(full.body), `摘要缺结论/要点段：${full.body}`);
  assert(/\*\*引用\*\*/.test(full.body) && full.body.includes('bach_precepts_1994 p.49'), `摘要缺引用段：${full.body}`);
  assert(full.type === 'concept', `有引用时 type=${full.type}`);
  assert(full.tags.includes('bach_precepts_1994'), `tags=${JSON.stringify(full.tags)}`);
  assert(full.body.length <= 1700, `摘要太长：${full.body.length}`);
  // 摘要是「重新组织」，不是原文搬运：列表项保留，但代码块不进笔记。
  assert(!full.body.includes('```'), '代码块不该进笔记');
  const withFence = summarizeMessage('## 标题\n\n```bash\nls -la\n```\n\n正文说明在这里。');
  assert(!withFence.body.includes('ls -la'), `代码块漏进摘要：${withFence.body}`);

  // [[slug#pN]] 与行内 slug p.N 都要认，且顺序稳定、去重。
  const cites = citationsOf('见 [[C011#p49]] 与 bach_precepts_1994 p.49，还有 [[C011#p49]]。');
  assert(cites.length === 2, `引用去重后应 2 条：${JSON.stringify(cites)}`);
  assert(cites[0].slug === 'C011' && cites[0].page === 49, `第一条=${JSON.stringify(cites[0])}`);
  assert(cites[1].slug === 'bach_precepts_1994' && cites[1].page === 49, `第二条=${JSON.stringify(cites[1])}`);
  return `${short.title} / ${full.title} / 引用 ${cites.length} 条`;
});

await check('GET /message/{mid}/summary 返回结构化摘要，找不到 404', async () => {
  const res = await request('GET', `${PREFIX}/session/${PLAIN_SID}/message/${PLAIN_MID}/summary`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const d = res.json.data;
  assert(d.title && typeof d.title === 'string', `title=${JSON.stringify(d.title)}`);
  assert(typeof d.body === 'string' && d.body.length > 0, `body=${JSON.stringify(d.body)}`);
  // 摘要而不是原文：正文由「结论/要点/引用」组成，并带日期抬头。
  assert(d.body.includes('由对话自动整理'), `不是摘要正文：${d.body.slice(0, 120)}`);
  assert(d.at === new Date(EVENT_TIME).toISOString(), `at=${d.at}`);
  assert(d.session_id === PLAIN_SID && d.message_id === PLAIN_MID, '摘要没标注来源消息');
  assert(Array.isArray(d.citations) && Array.isArray(d.tags), '缺 citations/tags');

  const missing = await request('GET', `${PREFIX}/session/${PLAIN_SID}/message/no-such-message/summary`);
  assert(missing.status === 404, `找不到时应 404，实际 ${missing.status}`);
  assert(missing.json.error.code === 'not_found', `错误码=${missing.json.error.code}`);
  return `title=${d.title} type=${d.type} 摘要 ${d.body.length} 字`;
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

await check('agent 集成注册了 2 个系统提示段与 9 个工具', async () => {
  assert(promptSections.length === 2, `提示段数量 ${promptSections.length}`);
  const names = [...hostTools.keys()].sort();
  const want = [
    'kb_get',
    'kb_jump',
    'kb_learning_bind',
    'kb_learning_resume',
    'kb_learning_train',
    'kb_note_append',
    'kb_note_patch',
    'kb_note_save',
    'kb_search',
  ];
  assert(names.join(',') === want.join(','), `工具名 ${names.join(',')}`);
  assert(
    promptSections.some((item) => item.name === 'knowledge-butler:learning'),
    '没有注册学习提示段',
  );
  const bind = hostTools.get('kb_learning_bind');
  assert(bind.parameters.properties.line_id && bind.parameters.required.includes('line_id'), 'kb_learning_bind 缺 line_id');
  const resume = hostTools.get('kb_learning_resume');
  assert(resume.parameters.properties.line_id && resume.parameters.properties.workspace_id, 'kb_learning_resume 缺参数');
  const train = hostTools.get('kb_learning_train');
  assert(train.parameters.properties.evidence && train.parameters.required.includes('evidence'), 'kb_learning_train 缺 evidence');
  assert(train.parameters.properties.delta && train.parameters.required.includes('delta'), 'kb_learning_train 缺 delta');
  const search = hostTools.get('kb_search');
  assert(typeof search.execute === 'function', 'kb_search 没有 execute');
  assert(search.parameters && search.parameters.properties.query, 'kb_search 缺 query 参数');
  for (const name of ['mode', 'debug', 'all_collections']) {
    assert(search.parameters.properties[name], `kb_search 缺 ${name} 参数（P1-M1）`);
  }
  const get = hostTools.get('kb_get');
  assert(!get.parameters.required || !get.parameters.required.includes('page'), 'kb_get 不应必填 page');
  const jump = hostTools.get('kb_jump');
  assert(jump.parameters.properties.recommend, 'kb_jump 缺 recommend 参数');
  assert(jump.parameters.properties.recommend.type === 'boolean', 'recommend 应为 boolean');
  const note = hostTools.get('kb_note_save');
  assert(note.parameters.properties.sources, 'kb_note_save 缺 sources（P1-M1）');
  assert(note.parameters.properties.dedupe_key, 'kb_note_save 缺 dedupe_key（P1-M1）');
  const noPage = agentMod.formatSearch({ results: [{ slug: 'C011', title: '无页码命中' }] });
  assert(noPage.includes('[[C011]]') && !noPage.includes('[[C011#]]'), `无页码引用=${noPage}`);
  const withPage = agentMod.formatSearch({ results: [{ slug: 'C011', page: 49, title: '有页码命中' }] });
  // 引用写法统一成 [[slug#pN]]：客户端 markdown（client/src/10-markdown.js）
  // 与 Reader 都按 #pN 解析，旧的 #49 会被当成「无页码」，点了跳不到原文。
  assert(withPage.includes('[[C011#p49]]'), `有页码引用=${withPage}`);
  assert(!withPage.includes('[[C011#49]]'), `旧写法没清干净=${withPage}`);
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
  const section = promptSections.find((item) => item.name === 'knowledge-butler:library');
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
  assert(value.includes('recommend: true'), '提示段没有引导 kb_jump 带 recommend: true');
  const learning = promptSections.find((item) => item.name === 'knowledge-butler:learning');
  const learningValue = typeof learning.text === 'function' ? learning.text({ agent: { id: 'learning-probe-none' } }) : learning.text;
  assert(typeof learningValue === 'string', `学习提示段必须同步返回 string，实际是 ${Object.prototype.toString.call(learningValue)}`);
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

// daemon 换了进程（插件重载、崩溃重启、别的路径拉起）时，密钥只在 daemon 内存里，
// 必须由宿主补推；否则界面会误报「没有可用的 API Key」，补算向量被拦下。
await check('daemon 重启丢了内存密钥时，下一次 /ping 自动补推（healKey）', async () => {
  // 先确保宿主这一侧确实配了密钥（前一阶段的 DELETE 用例把它清掉了）。
  const set = await request('POST', `${PREFIX}/credential`, { value: KEY });
  assert(set.status === 200, `POST /credential HTTP ${set.status}：${set.text.slice(0, 200)}`);
  const configured = (await request('GET', `${PREFIX}/credential`)).json;
  assert(configured && configured.data && configured.data.configured === true, '密钥没存下来');

  const before = readRuntime();
  assert(before && Number.isFinite(before.pid), `runtime.json 里没有 pid：${JSON.stringify(before)}`);
  const info = (await request('GET', `${PREFIX}/ping`)).json;
  const python = info && info.data && info.data.python;
  assert(typeof python === 'string' && python, '/ping 没给出 python 路径');
  const script = path.join(ROOT, 'server', 'butlerd.py');
  assert(fs.existsSync(script), `找不到 ${script}`);

  try {
    try {
      process.kill(before.pid, 'SIGTERM');
    } catch {
      /* 已经退出也行 */
    }
    const died = await waitUntil(() => !alive(before.pid), 60);
    assert(died, `pid ${before.pid} 没有退出`);

    // 模拟「daemon 被插件之外的路径拉起」：直接 spawn，内存里没有密钥。
    const child = spawn(python, [script, '--runtime-dir', process.env.KB_RUNTIME_DIR, '--port', '0'], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env, KB_RUNTIME_DIR: process.env.KB_RUNTIME_DIR, PYTHONUNBUFFERED: '1' }
    });
    child.unref();
    const wrote = await waitUntil(() => {
      const rt = readRuntime();
      return Boolean(rt && rt.pid !== before.pid && rt.port && rt.token);
    }, 150);
    assert(wrote, '新 daemon 没有写出 runtime.json');

    // 注意：经插件代理的 /health 会带 x-kb-key，daemon 收到就顺手收下密钥了。
    // 要观察「daemon 内存里到底有没有密钥」，必须绕开代理直连它。
    const coldBody = await daemonGet('/health');
    assert(coldBody, 'health 不可用');
    assert(coldBody.has_key === false, `新 daemon 不应该是带密钥的：has_key=${coldBody.has_key}`);

    const healedPing = await request('GET', `${PREFIX}/ping`);
    assert(healedPing.status === 200, `HTTP ${healedPing.status}`);
    const afterBody = await daemonGet('/health');
    assert(afterBody && afterBody.has_key === true, `密钥没被补推：has_key=${afterBody && afterBody.has_key}`);
  } finally {
    // 收尾：停掉我们拉起的 daemon，再让插件自己拉起一个，后面的 dispose 测试才有得测。
    const ours = readRuntime();
    if (ours && Number.isFinite(ours.pid) && ours.pid !== before.pid) {
      try {
        process.kill(ours.pid, 'SIGTERM');
      } catch {
        /* ignore */
      }
      await waitUntil(() => !alive(ours.pid), 60);
    }
    await request('GET', `${PREFIX}/ping`).catch(() => null);
  }
  return 'has_key false → true，随后由插件重新拉起';
});

/* ---- 需求 4：笔记草稿 → /notes/commit（信任边界在 Host，不在模型）---- */
// 摘要接口 / Agent 工具 / MCP 桥都只能产草稿；正式写入必须由浏览器带上
// sessionId + messageId + draft_hash 走 /notes/commit，并由 Host 重新核真来源。

function bindingOf(draft) {
  return { session_id: draft.session_id, message_id: draft.message_id, dedupe_key: draft.dedupe_key };
}

async function noteTotal() {
  const res = await request('GET', `${PREFIX}/notes?limit=1`);
  if (res.status !== 200) return null;
  const data = res.json.data || {};
  return typeof data.total === 'number' ? data.total : (data.notes || []).length;
}

await check('摘要接口只产草稿：带绑定、不落库，重复取用同一 dedupe_key', async () => {
  const before = await noteTotal();
  const res = await request('GET', `${PREFIX}/session/${PLAIN_SID}/message/${PLAIN_MID}/summary`);
  assert(res.status === 200, `HTTP ${res.status}：${res.text.slice(0, 200)}`);
  const first = res.json.data;
  assert(first.draft_status === 'draft' && first.status === 'draft', `草稿标记不对：${JSON.stringify({ draft_status: first.draft_status, status: first.status })}`);
  assert(first.persisted === false && first.requires_ui_confirmation === true, '草稿不该是已保存态');
  assert(first.draft_id && first.draft_hash, '缺 draft_id / draft_hash');
  assert(first.session_id === PLAIN_SID && first.message_id === PLAIN_MID, '草稿没绑定到这条回答');
  assert(/^msg-[0-9a-f]{24}$/.test(first.dedupe_key || ''), `dedupe_key=${first.dedupe_key}`);
  assert(Array.isArray(first.citations) && Array.isArray(first.tags), '摘要缺 citations/tags');

  const after = await noteTotal();
  if (before !== null) assert(after === before, `摘要接口把笔记落库了：${before} → ${after}`);

  const second = (await request('GET', `${PREFIX}/session/${PLAIN_SID}/message/${PLAIN_MID}/summary`)).json.data;
  assert(second.draft_id !== first.draft_id, '每次打开弹窗应是一份新草稿');
  assert(
    second.dedupe_key === first.dedupe_key && second.draft_hash === first.draft_hash,
    '同一条回答的草稿内容与幂等键应稳定'
  );
  return `${first.draft_id.slice(0, 11)}… dedupe=${first.dedupe_key}`;
});

await check('提交笔记：绑定 + hash 对得上才落库，sources 核真后写进笔记（幂等）', async () => {
  const before = await noteTotal();
  const draft = (await request('GET', `${PREFIX}/session/${PLAIN_SID}/message/${PLAIN_MID}/summary`)).json.data;

  // 没过 UI 的编辑就改 hash：内容已变化，必须 409。
  const stale = await request('POST', `${PREFIX}/notes/commit`, {
    ...bindingOf(draft),
    draft_id: draft.draft_id,
    draft_hash: 'f'.repeat(64)
  });
  assert(stale.status === 409 && stale.json.error.code === 'draft_hash_mismatch', `旧 hash HTTP ${stale.status}：${stale.text.slice(0, 200)}`);

  // /notes/commit 属于 NATIVE_WRITE_ROUTES：无 Origin 的非 JSON 提交一律 403。
  const formPost = await request('POST', `${PREFIX}/notes/commit`, '{"draft_id":"x"}', { 'content-type': 'text/plain' });
  assert(
    formPost.status === 403 && formPost.json && formPost.json.error.code === 'forbidden_origin',
    `非 JSON commit HTTP ${formPost.status}：${formPost.text.slice(0, 200)}`
  );

  // 用户在弹窗里改过正文与来源：先 revise 绑定新内容，再用新 hash 提交。
  const edited = await request('POST', `${PREFIX}/note-drafts/${encodeURIComponent(draft.draft_id)}`, {
    ...bindingOf(draft),
    draft_hash: draft.draft_hash,
    payload: {
      title: '终止式的两种写法（Host E2E）',
      body: '先在低音上找七音，见 [[C099#p49]]。',
      type: 'concept',
      tags: ['host-e2e'],
      sources: ['C099#p49'],
      status: 'active'
    }
  });
  assert(edited.status === 200, `修订草稿 HTTP ${edited.status}：${edited.text.slice(0, 200)}`);
  const next = edited.json.data;
  assert(next.draft_hash !== draft.draft_hash, '修订后 hash 应变化');

  const commit = await request('POST', `${PREFIX}/notes/commit`, {
    ...bindingOf(draft),
    draft_id: next.draft_id,
    draft_hash: next.draft_hash
  });
  assert(commit.status === 200, `提交 HTTP ${commit.status}：${commit.text.slice(0, 300)}`);
  const saved = commit.json.data;
  assert(saved.ui_confirmed === true, `ui_confirmed=${saved.ui_confirmed}`);
  assert(saved.note_id, '提交成功却没有 note_id');

  const note = (await request('GET', `${PREFIX}/notes/${encodeURIComponent(saved.note_id)}`)).json.data;
  assert(note && note.title === '终止式的两种写法（Host E2E）', `笔记标题=${note && note.title}`);
  assert((note.body || '').includes('[[C099#p49]]'), `正文没保存：${note && note.body}`);
  assert((note.sources || []).includes('C099#p49'), `sources 没核真写入：${JSON.stringify(note.sources)}`);

  // 幂等：同一份草稿重复提交不会造第二条笔记。
  const again = await request('POST', `${PREFIX}/notes/commit`, {
    ...bindingOf(draft),
    draft_id: next.draft_id,
    draft_hash: next.draft_hash
  });
  assert(again.status === 200 && again.json.data.note_id === saved.note_id, `重复提交 HTTP ${again.status}：${again.text.slice(0, 200)}`);
  const after = await noteTotal();
  if (before !== null && after !== null) assert(after === before + 1, `重复提交多写了笔记：${before} → ${after}`);
  return `note=${saved.note_id} sources 已核真`;
});

await check('提交笔记：来源核真失败 400，草稿退回可改后重试（不会卡在 committing）', async () => {
  const base = { session_id: PLAIN_SID, message_id: PLAIN_MID, dedupe_key: 'ui-c099' };
  const created = await request('POST', `${PREFIX}/note-drafts`, {
    ...base,
    payload: { title: '核真反例', body: 'x', sources: ['no-such-book#p1'], status: 'active' }
  });
  assert(created.status === 200, `建草稿 HTTP ${created.status}：${created.text.slice(0, 200)}`);
  const draft = created.json.data;

  const bad = await request('POST', `${PREFIX}/notes/commit`, {
    ...base,
    draft_id: draft.draft_id,
    draft_hash: draft.draft_hash
  });
  assert(bad.status === 400 && bad.json.error.code === 'invalid_source', `未知 slug HTTP ${bad.status}：${bad.text.slice(0, 200)}`);

  // 失败后必须 releaseCommit：同一份草稿还能再次尝试，而不是 409 draft_committing。
  const retry = await request('POST', `${PREFIX}/notes/commit`, {
    ...base,
    draft_id: draft.draft_id,
    draft_hash: draft.draft_hash
  });
  assert(retry.status === 400 && retry.json.error.code === 'invalid_source', `失败后草稿卡在 committing：HTTP ${retry.status} ${retry.text.slice(0, 200)}`);

  // 页不存在也要 400 invalid_source_page，不能把越界页写进 sources。
  const pageBase = { ...base, dedupe_key: 'ui-c099-page' };
  const pageDraft = (
    await request('POST', `${PREFIX}/note-drafts`, {
      ...pageBase,
      payload: { title: '页反例', body: 'x', sources: ['C099#p999'], status: 'active' }
    })
  ).json.data;
  const badPage = await request('POST', `${PREFIX}/notes/commit`, {
    ...pageBase,
    draft_id: pageDraft.draft_id,
    draft_hash: pageDraft.draft_hash
  });
  assert(
    badPage.status === 400 && badPage.json.error.code === 'invalid_source_page',
    `越界书页 HTTP ${badPage.status}：${badPage.text.slice(0, 200)}`
  );

  // 修正来源后正式提交成功（证明失败没有留下半提交状态）。
  const fixed = await request('POST', `${PREFIX}/note-drafts/${encodeURIComponent(draft.draft_id)}`, {
    ...base,
    draft_hash: draft.draft_hash,
    payload: { title: '核真反例（已修）', body: '见 [[C099#p50]]。', sources: ['C099#p50'], status: 'active' }
  });
  assert(fixed.status === 200, `修正草稿 HTTP ${fixed.status}：${fixed.text.slice(0, 200)}`);
  const ok = await request('POST', `${PREFIX}/notes/commit`, {
    ...base,
    draft_id: draft.draft_id,
    draft_hash: fixed.json.data.draft_hash
  });
  assert(ok.status === 200 && ok.json.data.ui_confirmed === true, `修正后提交 HTTP ${ok.status}：${ok.text.slice(0, 300)}`);
  return 'invalid_source → 可重试 → invalid_source_page → 修正后 200';
});

await check('提交笔记：跨库同 slug 是 409 歧义，限定资料库后同一草稿可提交', async () => {
  const cols = ((await request('GET', `${PREFIX}/stores/${encodeURIComponent(storeId)}/collections`)).json.data || {}).collections || [];
  const ren = cols.find((c) => (c.name || c.collection_id) === 'renaissance');
  assert(ren, `没有找到 renaissance：${JSON.stringify(cols.map((c) => c.name || c.collection_id))}`);
  const renId = ren.collection_id || ren.id || ren.name;

  // 同一个 slug 落进第二个库：此后跨库引用必须报歧义，不能静默挑第一本。
  const up = await request(
    'POST',
    `${PREFIX}/collections/${encodeURIComponent(renId)}/upload?store=${encodeURIComponent(storeId)}`,
    Buffer.from(SAMPLE, 'utf8'),
    { 'x-kb-filename': 'C099.md' }
  );
  assert(up.status === 200, `重名上传 HTTP ${up.status}：${up.text.slice(0, 200)}`);

  const sid = 'ambiguity-session';
  const base = { session_id: sid, message_id: 'm-amb', dedupe_key: 'amb-1' };
  const draft = (
    await request('POST', `${PREFIX}/note-drafts`, {
      ...base,
      payload: { title: '歧义反例', body: '见 [[C099#p49]]。', sources: ['C099#p49'], status: 'active' }
    })
  ).json.data;

  const ambiguous = await request('POST', `${PREFIX}/notes/commit`, {
    ...base,
    draft_id: draft.draft_id,
    draft_hash: draft.draft_hash
  });
  assert(
    ambiguous.status === 409 && ambiguous.json.error.code === 'ambiguous_slug',
    `重名提交 HTTP ${ambiguous.status}：${ambiguous.text.slice(0, 200)}`
  );

  const scoped = await request('POST', `${PREFIX}/session/${sid}/scope`, {
    mode: 'one',
    collection: collectionId,
    collection_name: 'baroque'
  });
  assert(scoped.status === 200, `限定资料库 HTTP ${scoped.status}：${scoped.text.slice(0, 200)}`);

  const ok = await request('POST', `${PREFIX}/notes/commit`, {
    ...base,
    draft_id: draft.draft_id,
    draft_hash: draft.draft_hash
  });
  assert(ok.status === 200 && ok.json.data.ui_confirmed === true, `限定后提交 HTTP ${ok.status}：${ok.text.slice(0, 300)}`);
  await request('POST', `${PREFIX}/session/${sid}/scope`, { mode: 'all' });
  return '409 ambiguous_slug → 限定 baroque → 200';
});

await check('收件箱持久化：状态带待确认数、跨会话 404、MCP delete 草稿可确认提交并留回执', async () => {
  // 先建一条笔记，作为 delete 草稿的目标。
  const base = { session_id: PLAIN_SID, message_id: PLAIN_MID, dedupe_key: 'inbox-create' };
  const created = (
    await request('POST', `${PREFIX}/note-drafts`, {
      ...base,
      payload: { title: '待在收件箱里删除的笔记', body: '正文', sources: [], status: 'active' }
    })
  ).json.data;
  const commit = await request('POST', `${PREFIX}/notes/commit`, {
    ...base,
    draft_id: created.draft_id,
    draft_hash: created.draft_hash
  });
  assert(commit.status === 200 && commit.json.data.note_id, `create 提交 HTTP ${commit.status}：${commit.text.slice(0, 200)}`);
  const noteId = commit.json.data.note_id;
  const createReceipt = commit.json.data.receipt;
  assert(
    createReceipt && createReceipt.draft_id === created.draft_id && createReceipt.operation === 'create' &&
      createReceipt.origin === 'ui' && createReceipt.note_id === noteId && createReceipt.ui_confirmed === true,
    `create 来源回执不对：${JSON.stringify(createReceipt)}`
  );

  // MCP 侧把 delete 提案原子写进共享队列（和 server/mcp_server.py `_queue_draft` 同形）。
  const queueDir = path.join(process.env.KB_RUNTIME_DIR, 'note-drafts');
  fs.mkdirSync(queueDir, { recursive: true });
  const mcpDraftId = 'draft-e2e-delete';
  const nowMs = Date.now();
  fs.writeFileSync(
    path.join(queueDir, `${mcpDraftId}.json`),
    JSON.stringify({
      schema: 1,
      source: 'mcp',
      draft_id: mcpDraftId,
      draft_hash: 'disk-hash-not-trusted',
      proposal_hash: 'disk-hash-not-trusted',
      operation: 'note.delete',
      payload: { note_id: noteId, base_rev: 1 },
      dedupe_key: 'mcp-e2e-delete',
      session_id: PLAIN_SID,
      message_id: PLAIN_MID,
      note_id: noteId,
      base_rev: 1,
      origin: 'mcp',
      status: 'draft',
      persisted: false,
      requires_ui_confirmation: true,
      created_at: nowMs,
      expires_at: nowMs + 3600 * 1000
    })
  );

  const st = (await request('GET', `${PREFIX}/session/${PLAIN_SID}/state`)).json.data;
  assert(st.drafts && st.drafts.pending >= 1, `state 没有待确认草稿数：${JSON.stringify(st.drafts)}`);

  const listed = (await request('GET', `${PREFIX}/note-drafts?session_id=${encodeURIComponent(PLAIN_SID)}`)).json.data;
  const row = (listed.drafts || []).find((item) => item.draft_id === mcpDraftId);
  assert(row && row.operation === 'delete', `收件箱看不到 delete 提案：${JSON.stringify(listed.drafts)}`);
  assert(row.draft_hash !== 'disk-hash-not-trusted', '磁盘里的 draft_hash 被直接信任了');

  const foreign = await request('GET', `${PREFIX}/note-drafts/${encodeURIComponent(mcpDraftId)}?session_id=other-session`);
  assert(foreign.status === 404, `跨会话读草稿 HTTP ${foreign.status}：${foreign.text.slice(0, 200)}`);

  const del = await request('POST', `${PREFIX}/notes/commit`, {
    session_id: PLAIN_SID,
    message_id: PLAIN_MID,
    dedupe_key: 'mcp-e2e-delete',
    draft_id: mcpDraftId,
    draft_hash: row.draft_hash
  });
  assert(del.status === 200 && del.json.data.deleted === true, `delete 提交 HTTP ${del.status}：${del.text.slice(0, 300)}`);
  assert(del.json.data.receipt && del.json.data.receipt.operation === 'delete' && del.json.data.receipt.origin === 'mcp', `delete 回执=${JSON.stringify(del.json.data.receipt)}`);
  const gone = await request('GET', `${PREFIX}/notes/${encodeURIComponent(noteId)}`);
  assert(gone.status === 404, `笔记没被删除：HTTP ${gone.status}`);
  assert(!fs.existsSync(path.join(queueDir, `${mcpDraftId}.json`)), '提交后队列文件没清理');

  // 重复点击提交：幂等返回同一结果，不会二次删除或报错。
  const again = await request('POST', `${PREFIX}/notes/commit`, {
    session_id: PLAIN_SID,
    message_id: PLAIN_MID,
    dedupe_key: 'mcp-e2e-delete',
    draft_id: mcpDraftId,
    draft_hash: row.draft_hash
  });
  assert(again.status === 200 && again.json.data.ui_confirmed === true, `重复提交 HTTP ${again.status}：${again.text.slice(0, 200)}`);
  return `create 回执 + delete：${mcpDraftId} 提交一次后清理`;
});

await check('六类草稿提交：append/patch/capture/session_log 都走真实落库且可重放', async () => {
  const queueDir = path.join(process.env.KB_RUNTIME_DIR, 'note-drafts');
  const seen = [];
  const push = (record) => {
    fs.writeFileSync(path.join(queueDir, `${record.draft_id}.json`), JSON.stringify(record));
    seen.push(record.draft_id);
  };
  const sha = 'placeholder';
  const baseRecord = (id, operation, payload, extra = {}) => ({
    schema: 1,
    source: 'mcp',
    draft_id: id,
    draft_hash: sha,
    operation,
    payload,
    dedupe_key: `e2e-${operation}`,
    session_id: PLAIN_SID,
    message_id: PLAIN_MID,
    origin: 'mcp',
    status: 'draft',
    persisted: false,
    requires_ui_confirmation: true,
    created_at: Date.now(),
    expires_at: Date.now() + 3600 * 1000,
    ...extra
  });

  // 目标笔记：先走 create 建出来。
  const createBase = { session_id: PLAIN_SID, message_id: PLAIN_MID, dedupe_key: 'e2e-target' };
  const targetDraft = (
    await request('POST', `${PREFIX}/note-drafts`, {
      ...createBase,
      payload: { title: '六类目标笔记', body: '原始正文', tags: ['raw'], sources: [], status: 'active' }
    })
  ).json.data;
  const target = (
    await request('POST', `${PREFIX}/notes/commit`, {
      ...createBase,
      draft_id: targetDraft.draft_id,
      draft_hash: targetDraft.draft_hash
    })
  ).json.data;
  assert(target.note_id, '目标笔记没建成');

  const getNote = async () => (await request('GET', `${PREFIX}/notes/${encodeURIComponent(target.note_id)}`)).json.data;

  // append：整篇正文替换（MCP 提案里已带旧正文+追加段）。
  push(baseRecord('draft-e2e-append', 'note.append', {
    note_id: target.note_id, slug: 'C011', base_rev: 1, body: '原始正文\n\n追加段'
  }, { note_id: target.note_id, base_rev: 1 }));
  // capture：问答草稿，type 固定 answer。
  push(baseRecord('draft-e2e-capture', 'note.capture', {
    query: '什么是终止式？', answer: '先找低音上的七音。', tags: ['qa']
  }));

  const commitQueued = async (id, dedupeKey, noteId) => {
    const listed = (await request('GET', `${PREFIX}/note-drafts?session_id=${encodeURIComponent(PLAIN_SID)}`)).json.data;
    const row = listed.drafts.find((item) => item.draft_id === id);
    assert(row, `收件箱看不到 ${id}：${JSON.stringify(listed.drafts.map((d) => d.draft_id))}`);
    const res = await request('POST', `${PREFIX}/notes/commit`, {
      session_id: PLAIN_SID,
      message_id: PLAIN_MID,
      dedupe_key: dedupeKey,
      draft_id: id,
      draft_hash: row.draft_hash
    });
    return res;
  };

  const appended = await commitQueued('draft-e2e-append', 'e2e-note.append', target.note_id);
  assert(appended.status === 200, `append 提交 HTTP ${appended.status}：${appended.text.slice(0, 200)}`);
  const afterAppend = await getNote();
  assert(afterAppend.body.includes('追加段'), 'append 没落库');

  // patch：只改 tags，不该带 body；base_rev 用 append 之后的最新版本。
  push(baseRecord('draft-e2e-patch', 'note.patch', {
    note_id: target.note_id, slug: 'C011', base_rev: afterAppend.rev, tags: ['queued']
  }, { note_id: target.note_id, base_rev: afterAppend.rev }));

  const patched = await commitQueued('draft-e2e-patch', 'e2e-note.patch', target.note_id);
  assert(patched.status === 200, `patch 提交 HTTP ${patched.status}：${patched.text.slice(0, 200)}`);
  const patchedNote = await getNote();
  assert((patchedNote.tags || []).includes('queued'), `patch 没落库：${JSON.stringify(patchedNote.tags)}`);
  assert(patchedNote.body.includes('追加段'), 'patch 把正文清掉了');

  const notesBefore = await noteTotal();
  const captured = await commitQueued('draft-e2e-capture', 'e2e-note.capture');
  assert(captured.status === 200 && captured.json.data.note_id, `capture 提交 HTTP ${captured.status}：${captured.text.slice(0, 300)}`);
  assert(captured.json.data.ui_confirmed === true, 'capture 没返回 ui_confirmed');
  const capturedNote = (await request('GET', `${PREFIX}/notes/${encodeURIComponent(captured.json.data.note_id)}`)).json.data;
  assert(capturedNote.type === 'answer' && String(capturedNote.body).trim() === '先找低音上的七音。', `capture 没落成语义笔记：${JSON.stringify(capturedNote)}`);
  if (notesBefore !== null) assert((await noteTotal()) === notesBefore + 1, 'capture 没新增笔记');

  // session_log：先建一条真实学习线，再让草稿同时追加会话记录与笔记。
  const line = await daemonCall(
    'POST',
    `/collections/${encodeURIComponent(collectionId)}/lines?store=${encodeURIComponent(storeId)}`,
    { line_id: 'line-inbox-e2e', title: '收件箱 E2E 学习线', status: 'active' }
  );
  assert(line && line.rev, `学习线没建成：${JSON.stringify(line)}`);
  push(baseRecord('draft-e2e-session', 'session.log', {
    note: { title: '学习会话 · 2026-12-01', body: '本次摘要', type: 'session', tags: ['sess'] },
    progress: {
      line_id: 'line-inbox-e2e',
      store: storeId,
      collection: collectionId,
      rev: line.rev,
      patch: { sessions: [{ date: '2026-12-01', summary: '本次摘要' }] }
    }
  }, { line_id: 'line-inbox-e2e', progress_target: { line_id: 'line-inbox-e2e' } }));


  const logged = await commitQueued('draft-e2e-session', 'e2e-session.log');
  assert(logged.status === 200, `session_log 提交 HTTP ${logged.status}：${logged.text.slice(0, 300)}`);
  assert(logged.json.data.line_id === 'line-inbox-e2e' && logged.json.data.progress_updated === true, `session_log 结果=${JSON.stringify(logged.json.data)}`);
  assert(logged.json.data.note_id, 'session_log 没建会话笔记');
  const lineAfter = await daemonCall('GET', `/lines/line-inbox-e2e?store=${encodeURIComponent(storeId)}&collection=${encodeURIComponent(collectionId)}`);
  assert(
    lineAfter && Array.isArray(lineAfter.sessions) && lineAfter.sessions.some((item) => item.summary === '本次摘要'),
    `学习线没写入会话：${JSON.stringify(lineAfter && lineAfter.sessions)}`
  );
  const committedRow = (await request('GET', `${PREFIX}/note-drafts/draft-e2e-session?session_id=${encodeURIComponent(PLAIN_SID)}`)).json.data;
  const replay = await request('POST', `${PREFIX}/notes/commit`, {
    session_id: PLAIN_SID,
    message_id: PLAIN_MID,
    dedupe_key: 'e2e-session.log',
    draft_id: 'draft-e2e-session',
    draft_hash: committedRow.draft_hash
  });
  assert(replay.status === 200 && replay.json.data.note_id === logged.json.data.note_id, 'session_log 重放不幂等');
  const lineAgain = await daemonCall('GET', `/lines/line-inbox-e2e?store=${encodeURIComponent(storeId)}&collection=${encodeURIComponent(collectionId)}`);
  assert((lineAgain.sessions || []).filter((item) => item.summary === '本次摘要').length === 1, '重放重复追加了会话');
  return 'append/patch/capture/session_log：4 提交 + session_log 重放幂等';
});

// ---- dispose ----
await check('dispose() 移除路由并停掉自己拉起的 daemon', async () => {
  const rt = readRuntime();
  const pid = rt && Number.isFinite(rt.pid) ? rt.pid : null;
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
await check('P1-M1：kb_search 透传 mode/debug，k 夹到 1..12；kb_get 无页返回整段', async () => {
  const calls = [];
  const tools = new Map();
  // kb_jump 的持久化回调由 Host 注入（src/host/jumps.js 的 recordJump）；
  // 这里记录调用与返回值，验证「没真的写盘就不能说已记入」。
  const jumps = [];
  let jumpOk = true;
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
      return { docs: [{ doc_id: 'd1', slug: 'C011', title: '示例资料', format: 'pdf', pages: 100 }] };
    }
    if (/^\/docs\/d1\?/.test(sub)) {
      return { slug: 'C011', title: '示例资料', page: 3, span: 1, body: '整段正文', pages: 100 };
    }
    if (/^\/docs\/d1\/pdfinfo\?/.test(sub)) {
      return { pages: 100, book_pages: [1, 100], book_to_pdf: { 49: 49 } };
    }
    return {};
  }
  const layer = agentMod.installAgentLayer({
    ctx: fakeCtx,
    callDaemon: fakeCallDaemon,
    settings: { read: () => ({ agentTools: true, agentPrompt: true }) },
    log: () => {},
    recordJump: async (input) => {
      jumps.push(input);
      return jumpOk;
    }
  });
  const exec = { agent: { id: 'sess-1' } };
  try {
    const search = tools.get('kb_search');
    assert(search, '没有注册 kb_search');
    await search.execute({ query: '前奏曲', mode: 'vector', debug: true, k: 99 }, exec);
    const searchCall = calls.find((c) => /\/collections\/C011\/search\?/.test(c.sub));
    assert(searchCall, `检索没有打到 /collections/C011/search：${calls.map((c) => c.sub).join(' , ')}`);
    assert(/[?&]mode=vector(&|$)/.test(searchCall.sub), `mode 没透传：${searchCall.sub}`);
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
    assert(withPage.includes('[[C011#p3]]'), `有页引用=${withPage}`);

    // 回归：recommend:true + 回调真的持久化成功才写「已记入…」；没写成就不能这么说。
    // 这条同时防「recommendedBook 只在别的工具里声明」的 ReferenceError。
    const jump = tools.get('kb_jump');
    assert(jump, '没有注册 kb_jump');
    const recommended = await jump.execute({ slug: 'C011', page: 49, recommend: true }, exec);
    assert(recommended.includes('书 p.49 → PDF 第 49 页'), `kb_jump 换算=${recommended}`);
    assert(recommended.includes('已记入本对话'), `recordJump 返回 true 时没写已记入=${recommended}`);
    assert(jumps.length === 1, `recordJump 调用次数=${jumps.length}`);
    assert(jumps[0].sessionId === 'sess-1' && jumps[0].bookPage === 49, `recordJump 入参=${JSON.stringify(jumps[0])}`);
    assert(jumps[0].doc && jumps[0].doc.slug === 'C011', `recordJump 没带资料：${JSON.stringify(jumps[0].doc)}`);
    jumpOk = false;
    const unpersisted = await jump.execute({ slug: 'C011', page: 49, recommend: true }, exec);
    assert(!unpersisted.includes('已记入本对话'), `没写盘却写了已记入=${unpersisted}`);
    assert(unpersisted.includes('尚未确认写入'), `没写盘时没提示=${unpersisted}`);
    jumpOk = true;
    const plain = await jump.execute({ slug: 'C011', page: 49 }, exec);
    assert(!plain.includes('已记入本对话'), `没带 recommend 也写了标记=${plain}`);
    assert(jumps.length === 2, `不带 recommend 不该触发回调，次数=${jumps.length}`);

    // 写工具只产草稿：内存里 propose，绝不 POST /notes，也不能自己说已落库。
    const note = tools.get('kb_note_save');
    const draftText = await note.execute(
      { title: '测试笔记', body: '正文', sources: ['C011#p49'], dedupe_key: 'k1' },
      exec
    );
    assert(!calls.some((c) => c.method === 'POST' && /\/notes$/.test(c.sub)), '草稿阶段不能 POST /notes');
    assert(!calls.some((c) => /note-drafts/.test(c.sub)), 'Host 草稿在内存里，不该发 /note-drafts');
    const draft = JSON.parse(draftText.split('\n')[0]);
    assert(draft.tool === 'kb_note_save' && draft.status === 'draft', `草稿头=${draftText.split('\n')[0]}`);
    assert(draft.persisted === false && draft.requires_ui_confirmation === true, `草稿状态=${JSON.stringify(draft)}`);
    assert(draft.session_id === 'sess-1', `草稿没绑定会话：${draft.session_id}`);
    assert(draft.dedupe_key === 'k1', `dedupe_key 没透传：${draft.dedupe_key}`);
    assert(
      Array.isArray(draft.payload.sources) &&
        draft.payload.sources.includes('C011#p49') &&
        !/## 引用/.test(draft.payload.body || ''),
      `sources 没有结构化进草稿：${JSON.stringify(draft.payload)}`
    );
    assert(draftText.includes('草稿未保存'), `草稿回执缺提醒：${draftText}`);
    return 'mode/debug/k/store 透传 + 无页整段 + recordJump 持久化判定 + 只出草稿';
  } finally {
    layer.dispose();
  }
});

// 需求 1 的另一半：用户在状态条里选了单库，工具就**只能**查那个库——
// 模型传进来的 collection 被忽略，输出里也要写明范围（否则回答看起来像查了很多库）。
await check('scope=one 时 kb_* 只碰这一个库；scope=all 时跨库合并', async () => {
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
      if (name === 'systemPrompt') return { section: () => () => {} };
      return undefined;
    }
  };
  const healthPayload = {
    default_store: 'S1',
    stores: [
      {
        store_id: 'S1',
        name: '本地库',
        collections: [
          { collection_id: 'C011', name: 'C011' },
          { collection_id: 'C012', name: 'C012' }
        ]
      }
    ]
  };
  const docsByCollection = {
    C011: [{ doc_id: 'd11', slug: 'C011', title: '巴洛克资料' }],
    C012: [{ doc_id: 'd12', slug: 'C012', title: '文艺复兴资料' }]
  };
  async function fakeCallDaemon(method, sub, body) {
    calls.push({ method, sub, body });
    if (sub === '/health') return healthPayload;
    const search = /\/collections\/([^/]+)\/search\?/.exec(sub);
    if (search) return { results: [{ doc_id: 'x', slug: search[1], page: 1, title: `命中 ${search[1]}`, score: 1 }], degraded: [] };
    const listing = /\/collections\/([^/]+)\/docs\?/.exec(sub);
    if (listing) return { docs: docsByCollection[listing[1]] || [] };
    if (/^\/docs\/d1[12]\?/.test(sub)) {
      const slug = /\/docs\/d(1[12])/.exec(sub)[1] === '11' ? 'C011' : 'C012';
      return { slug, title: `${slug} 资料`, page: 1, span: 1, body: `${slug} 正文`, pages: 10 };
    }
    // 越界 doc_id 会退到「这也许是个笔记 id」的查询：源资料缺失时这里必须是 404。
    if (method === 'GET' && /^\/notes\//.test(sub)) throw new Error('404 not_found');
    if (method === 'POST' && /\/notes$/.test(sub)) return { note_id: 'n-scope' };
    return {};
  }
  const bound = { read: (sid) => (sid === 'sess-one' ? { mode: 'one', store: 'S1', collection: 'C012', collection_name: 'C012' } : { mode: 'all' }) };
  const layer = agentMod.installAgentLayer({
    ctx: fakeCtx,
    callDaemon: fakeCallDaemon,
    settings: { read: () => ({ agentTools: true, agentPrompt: true }) },
    log: () => {},
    scope: bound
  });
  const one = { agent: { id: 'sess-one' } };
  const all = { agent: { id: 'sess-all' } };
  try {
    const search = tools.get('kb_search');
    const get = tools.get('kb_get');
    const jump = tools.get('kb_jump');
    const note = tools.get('kb_note_save');

    // 单库：模型点名 C011 也必须落到 C012，并且输出里写明范围。
    const locked = await search.execute({ query: '终止式', collection: 'C011' }, one);
    assert(calls.some((c) => /\/collections\/C012\/search\?/.test(c.sub)), '限定 C012 时没有查 C012');
    assert(!calls.some((c) => /\/collections\/C011\/search\?/.test(c.sub)), '限定 C012 时仍然查了 C011');
    assert(locked.includes('本会话限定资料库'), `输出没写范围：${locked.slice(0, 160)}`);
    assert(locked.includes('C012'), `输出没写库名：${locked.slice(0, 160)}`);

    // 单库：kb_get 只在 C012 里按 slug 找。
    calls.length = 0;
    await get.execute({ slug: 'C012' }, one);
    assert(calls.some((c) => /\/collections\/C012\/docs\?/.test(c.sub)), 'kb_get 没在 C012 里找');
    assert(!calls.some((c) => /\/collections\/C011\/docs\?/.test(c.sub)), 'kb_get 越界去 C011 找了');

    // 单库：显式 doc_id 也只能在本库清单里解析，不能拿别的库的 id 直接取正文。
    calls.length = 0;
    const outside = await get.execute({ doc_id: 'd11' }, one);
    assert(outside.includes('本会话限定在这个库'), `越界 doc_id 没提示限定：${outside.slice(0, 160)}`);
    assert(!calls.some((c) => /^\/docs\/d11\?/.test(c.sub)), '越界 doc_id 仍然取了正文');

    // 单库：kb_jump 的 slug 也只能在本库清单里解析，不能越界跳页。
    calls.length = 0;
    const jumpOutside = await jump.execute({ slug: 'C011' }, one);
    assert(!calls.some((c) => /\/collections\/C011\/docs\?/.test(c.sub)), 'kb_jump 越界去 C011 找了');
    assert(
      jumpOutside.includes('没有') || jumpOutside.includes('本会话限定'),
      `kb_jump 越界没有拒绝：${jumpOutside.slice(0, 160)}`
    );

    // 全部：doc_id 在本库清单里解析到后仍按库标记取正文。
    calls.length = 0;
    const inScope = await get.execute({ doc_id: 'd12' }, all);
    assert(inScope.includes('C012 正文'), `全部模式 doc_id 取正文失败：${inScope.slice(0, 160)}`);
    assert(
      calls.some((c) => /^\/docs\/d12\?/.test(c.sub) && /collection=C012(&|$)/.test(c.sub)),
      `doc_id 没把资料库一起带给 /docs：${calls.map((c) => c.sub).join(' , ')}`
    );

    // 全部：不给 collection 时默认跨库合并，输出写「全部 N 个资料库」。
    calls.length = 0;
    const merged = await search.execute({ query: '终止式' }, all);
    assert(calls.some((c) => /\/collections\/C011\/search\?/.test(c.sub)), '全部模式没查 C011');
    assert(calls.some((c) => /\/collections\/C012\/search\?/.test(c.sub)), '全部模式没查 C012');
    assert(merged.includes('全部 2 个资料库'), `全部模式没写范围：${merged.slice(0, 160)}`);
    assert(/〔/.test(merged), `跨库命中没标出所属库：${merged.slice(0, 240)}`);

    // 全部：点名 collection 时只查那一个（不跨库）。
    calls.length = 0;
    await search.execute({ query: '终止式', collection: 'C011' }, all);
    assert(calls.some((c) => /\/collections\/C011\/search\?/.test(c.sub)), '点名 C011 没查 C011');
    assert(!calls.some((c) => /\/collections\/C012\/search\?/.test(c.sub)), '点名 C011 不该再跨到 C012');

    // 全部 + 没点名：笔记工具只产草稿（绑定会话、留在 Host 内存），绝不直接写 /notes。
    calls.length = 0;
    const draftText = await note.execute({ title: '跨库笔记', body: '正文', sources: ['C011#p49'] }, all);
    const draft = JSON.parse(draftText.split('\n')[0]);
    assert(draft.status === 'draft' && draft.persisted === false, `草稿状态=${draftText.split('\n')[0]}`);
    assert(draft.session_id === 'sess-all', `草稿没绑定会话：${draft.session_id}`);
    assert(!calls.some((c) => c.method === 'POST' && /\/notes$/.test(c.sub)), 'kb_note_save 草稿阶段不能落盘');
    assert(!calls.some((c) => /\/collections\/[^/]+\/docs\?/.test(c.sub)), '草稿阶段不该核真来源（留给 /notes/commit）');
    return '限定 C012 忽略 C011 参数 + doc_id 越界不给正文 + 全部跨 2 库合并 + 只出草稿';
  } finally {
    layer.dispose();
  }
});

// 跨库部分成功：空库/失败库各自报状态，不污染成功库的降级条；
// 跨库统一排序用 RRF（不能直接混排各库局部 rerank score）。
await check('跨库部分成功：分库状态 + 并行 + 同 slug 歧义', async () => {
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
      if (name === 'systemPrompt') return { section: () => () => {} };
      return undefined;
    }
  };
  const healthPayload = {
    default_store: 'S1',
    stores: [
      {
        store_id: 'S1',
        name: '本地库',
        collections: [
          { collection_id: 'C011', name: 'C011' },
          { collection_id: 'C012', name: 'C012' },
          { collection_id: 'C013', name: 'C013' }
        ]
      }
    ]
  };
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function fakeCallDaemon(method, sub) {
    calls.push({ method, sub });
    if (sub === '/health') return healthPayload;
    const search = /\/collections\/([^/]+)\/search\?/.exec(sub);
    if (search) {
      const cid = search[1];
      await sleep(120);
      if (cid === 'C011') {
        return {
          results: [
            { doc_id: 'd11', slug: 'C011', page: 1, title: '和声学导论', score: 0.97 },
            { doc_id: 'd14', slug: 'C014', page: 7, title: '赋格的艺术', score: 0.96 }
          ],
          degraded: ['no-embedding']
        };
      }
      if (cid === 'C012') return { results: [], degraded: ['no_match'] };
      throw new Error('503 provider_error');
    }
    if (/^\/notes\/search\?/.test(sub)) return { results: [], degraded: ['no_match'] };
    const listing = /\/collections\/([^/]+)\/docs\?/.exec(sub);
    if (listing) {
      return { docs: [{ doc_id: `d-${listing[1]}`, slug: '同名', title: '同名资料' }] };
    }
    return {};
  }
  const bound = { read: () => ({ mode: 'all' }) };
  const layer = agentMod.installAgentLayer({
    ctx: fakeCtx,
    callDaemon: fakeCallDaemon,
    settings: { read: () => ({ agentTools: true, agentPrompt: false }) },
    log: () => {},
    scope: bound
  });
  const exec = { agent: { id: 'sess-cross' } };
  async function expectErr(promise, code) {
    try {
      await promise;
    } catch (err) {
      assert(err.code === code, `期望 ${code}，实际 ${err.code}：${err.message}`);
      return;
    }
    throw new Error(`期望抛 ${code}，但没有抛`);
  }
  try {
    const search = tools.get('kb_search');
    const get = tools.get('kb_get');
    const started = Date.now();
    const out = await search.execute({ query: '终止式' }, exec);
    const elapsed = Date.now() - started;
    assert(elapsed < 340, `3 个库各 sleep 120ms 仍在串行：${elapsed}ms`);
    assert(out.includes('全部 3 个资料库'), `没写跨库范围：${out.slice(0, 160)}`);
    assert(out.includes('C012 无命中'), `空库没报 no_match：${out.slice(-220)}`);
    assert(out.includes('C013 检索失败'), `失败库没报错：${out.slice(-220)}`);
    assert(/降级：[^\n]*no-embedding/.test(out), `真实降级被吞：${out.slice(-220)}`);
    assert(/降级：[^\n]*partial_errors/.test(out), `部分失败没标 partial_errors：${out.slice(-220)}`);
    assert(!/降级：[^\n]*no_match/.test(out), `空库 no_match 污染了成功库：${out.slice(-220)}`);
    // 跨库同 slug：必须报歧义，不能静默取第一个。
    await expectErr(get.execute({ slug: '同名' }, exec), 'ambiguous_slug');
    return '并行 3 库 + 分库状态 + 真实降级保留 + 同 slug 歧义';
  } finally {
    layer.dispose();
  }
});

// 纯函数层：RRF 分数与总预算超时是跨库统一排序的地基。
await check('跨库 RRF 与超时预算', async () => {
  const { assembleCrossSearch, withTimeout } = await import(
    path.join(ROOT, 'src/host/retrieval.js')
  );
  const assembled = assembleCrossSearch({
    groups: [
      {
        id: 'A',
        name: 'baroque',
        hits: [
          { slug: 'x', score: 0.9 },
          { slug: 'y', score: 0.89 }
        ],
        degraded: ['no-embedding']
      },
      { id: 'B', name: 'latin', hits: [{ slug: 'z', score: 0.95 }], degraded: [] },
      { id: 'C', name: 'empty', hits: [], degraded: ['no_match'] }
    ],
    notes: { hits: [], degraded: ['no_match'] },
    k: 6
  });
  const rows = assembled.results;
  assert(rows.map((row) => row.slug).join(',') === 'x,z,y', `RRF 顺序=${rows.map((row) => row.slug)}`);
  assert(rows.every((row) => row.score_kind === 'rrf'), '有行没用 RRF 分数');
  assert(
    rows.every((row) => Math.abs(row.score - 1 / (60 + row.local_rank)) < 1e-9),
    'RRF 分数不是 1/(60+rank)'
  );
  assert(
    rows[1].score < 0.02 && rows[1].score !== rows[1].local_score && rows[1].local_score === 0.95,
    '局部分数没保留，或直接把局部 rerank 分数当全局分'
  );
  assert(!assembled.degraded.includes('no_match'), `空库 no_match 污染：${assembled.degraded}`);
  assert(assembled.degraded.includes('no-embedding'), '真实降级丢了');
  assert(
    assembled.collections.find((row) => row.collection === 'latin').state === 'ok',
    '有命中的库状态不是 ok'
  );
  assert(
    assembled.collections.find((row) => row.collection === 'empty').state === 'no_match',
    '空库状态不是 no_match'
  );
  // 没有失败库时 sources 仍是 ok（空库只记 no_match:1，不算实时故障）。
  assert(
    assembled.section_status.sources.state === 'ok' &&
      assembled.section_status.sources.no_match === 1 &&
      assembled.section_status.sources.ok === 2,
    `sources 状态=${JSON.stringify(assembled.section_status.sources)}`
  );
  let code = '';
  try {
    await withTimeout(new Promise(() => {}), 30);
  } catch (err) {
    code = err.code;
  }
  assert(code === 'timeout', `withTimeout 没按时超时：${code}`);
  return 'RRF 顺序 x,z,y + 局部分数保留 + 分区状态 + withTimeout';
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
