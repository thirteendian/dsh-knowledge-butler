/**
 * 知识管家 · Host 侧
 *
 * 职责（见 KB_PLATFORM_PLAN.md §9.3）：
 *   1. 解析 SILICONFLOW_API_KEY（只在内存里转一手，绝不落盘/打日志）；
 *   2. 守护 butlerd 守护进程：没有 runtime.json / 探活失败就拉起来；
 *   3. 把 /api/knowledge-butler/* 原样代理到 127.0.0.1:<port>，注入 Bearer 与 x-kb-key；
 *   4. 额外提供只有 Host 能做的事：密钥读写（/credential）、让 daemon 重新拿密钥（/admin/key）、
 *      以及调用系统目录选择框（/pick-dir，面板里没法用 <input webkitdirectory> 拿到绝对路径）；
 *   5. 对话页（P16 UI）用的两个聚合接口：/session/{sid}/state（状态条）与
 *      /session/{sid}/message/{mid}（「存为笔记」预填正文，正文来自 DSH 会话日志）；
 *   6. 卸载时只停「自己拉起来的」那个 daemon。
 *
 * 没有密钥也完全可用：daemon 会降级成关键词检索，只是向量检索缺席。
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { readFile, readdir, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createSettings, DEFAULTS, SETTING_KEYS } from './src/host/settings.js';
import { installAgentLayer } from './src/host/agent.js';

export const name = 'knowledge-butler';
// credentials 必须声明进 inject：Cordis 的服务代理在未声明时访问会直接抛
// 「cannot get property "credentials" without inject」，之前设置页的密钥区块就是这么 500 的。
// tools / systemPrompt 是 agent 集成要用的：Cordis 里访问未声明的服务会直接抛
// `cannot get property "x" without inject`，所以这里必须一起声明。
export const inject = ['webServer', 'credentials', 'tools', 'systemPrompt'];

const PLUGIN_ROOT = path.dirname(fileURLToPath(import.meta.url));
const ROUTE = '/api/knowledge-butler';
// 写请求只接受本机回环地址；`Host` 是浏览器无法伪造的头，配合 `Origin` 可挡住
// 任意网页对本机插件端口的 CSRF（跨站 fetch 一定带 Origin / Sec-Fetch-Site）。
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const NATIVE_WRITE_ROUTES = new Set(['/credential', '/credential/', '/admin/key', '/admin/key/', '/pick-dir', '/pick-dir/', '/settings', '/settings/']);
const CREDENTIAL = 'SILICONFLOW_API_KEY';
const MAX_BODY = 220 * 1024 * 1024; // 200MB 上传再留点余量
const HEALTH_INTERVAL_MS = 10_000;
const START_TIMEOUT_MS = 20_000;

const RUNTIME_DIR = process.env.KB_RUNTIME_DIR
  ? path.resolve(process.env.KB_RUNTIME_DIR)
  : path.join(os.homedir(), '.dsh', 'knowledge-butler');
const RUNTIME_FILE = path.join(RUNTIME_DIR, 'runtime.json');
const LOG_FILE = path.join(RUNTIME_DIR, 'logs', 'butlerd.log');
const DAEMON_SCRIPT = path.join(PLUGIN_ROOT, 'server', 'butlerd.py');
const MCP_SCRIPT = path.join(PLUGIN_ROOT, 'server', 'mcp_server.py');
const MCP_VENV = path.join(PLUGIN_ROOT, 'server', '.venv');
// MCP 桥固定的 15 个工具名。这里只做展示，真正注册以 server/mcp_server.py 为准。
const MCP_TOOL_NAMES = [
  'kb_list', 'kb_search', 'kb_get', 'kb_outline', 'kb_stats',
  'kb_note_create', 'kb_note_append', 'kb_note_list', 'kb_note_sample',
  'kb_line_create', 'kb_progress_get', 'kb_progress_list', 'kb_progress_update',
  'kb_session_log', 'kb_capture',
];
const VENV_PYTHON = path.join(PLUGIN_ROOT, 'server', '.venv', 'bin', 'python');

/** 与 server/kb/service.py 的 _compute_build_id 保持同一算法。 */
function computeBuildId() {
  const server = path.join(PLUGIN_ROOT, 'server');
  const files = [
    path.join(server, 'butlerd.py'),
    path.join(server, 'mcp_server.py')
  ];
  for (const dir of ['kb', 'ocr']) {
    try {
      for (const name of fs.readdirSync(path.join(server, dir))) {
        if (name.endsWith('.py')) files.push(path.join(server, dir, name));
      }
    } catch {
      /* 打包/裁剪时目录可能不在 */
    }
  }
  const digest = crypto.createHash('sha1');
  for (const file of files.sort()) {
    try {
      const st = fs.statSync(file);
      const rel = path.relative(PLUGIN_ROOT, file);
      digest.update(rel);
      digest.update('\0');
      digest.update(String(Math.floor(st.mtimeMs / 1000)));
      digest.update('\0');
      digest.update(String(st.size));
    } catch {
      /* 缺文件不参与指纹 */
    }
  }
  return digest.digest('hex').slice(0, 16);
}

const BUILD_ID = computeBuildId();
// DSH 会话日志的落盘根目录：只在「Host 服务都读不到」时兜底用（测试里指到临时目录）。
const SESSIONS_DIR = process.env.KB_SESSIONS_DIR
  ? path.resolve(process.env.KB_SESSIONS_DIR)
  : path.join(os.homedir(), '.dsh', 'sessions');
/** /session/{sid}/state 的聚合快照缓存（10s，按 仓库|资料库 分键）。 */
const STATE_CACHE_MS = 10_000;
/** 消息正文命中后的短缓存：同一条回答会被「存笔记」反复要。 */
const MESSAGE_CACHE_MS = 10_000;

let VERSION = '0.1.0';
try {
  VERSION = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'package.json'), 'utf8')).version || VERSION;
} catch {
  /* 读不到就用默认版本号，不影响运行 */
}

export function apply(ctx) {
  const log = makeLogger(ctx);
  const settings = createSettings(RUNTIME_DIR, log);
  const service = createService({ ctx, log, settings });

  // 所有会占资源的注册都包进 ctx.effect()：插件被禁用/热更新时 Cordis 才会调用
  // 我们返回的清理函数。把清理函数直接 return 给 apply() 在本版本不会被采用，
  // 于是重新启用插件会撞上 "duplicate prefix route"（模块级单例仍持有旧路由）。
  ctx.effect(() => {
    const offRoute = ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE,
      handler: (req, res) => service.handle(req, res)
    });

    // agent 集成：系统提示 + 4 个宿主工具。跑在 host 进程里，数据仍由 daemon 唯一写入。
    let offAgent = null;
    try {
      const layer = installAgentLayer({
        ctx,
        settings,
        log,
        callDaemon: (method, sub, body) => service.callDaemon(method, sub, body)
      });
      service.setAgentActivity(layer.activity);
      offAgent = () => {
        service.setAgentActivity(null);
        layer.dispose();
      };
    } catch (err) {
      log('agent-layer-failed', { message: String(err && err.message ? err.message : err) });
    }

    // 每 10 秒确认一次 daemon 还在；掉线就悄悄拉回来（静默，不打扰用户）。
    const timer = setInterval(() => {
      service
        .ensureDaemon({ silent: true })
        .catch((err) => log('health-check-failed', { message: String(err && err.message ? err.message : err) }));
    }, HEALTH_INTERVAL_MS);
    if (typeof timer.unref === 'function') timer.unref();

    // 备用：先不管有没有人开面板，插件一装上就把 daemon 备好。
    service.ensureDaemon({ silent: true }).catch(() => {});

    return () => {
      clearInterval(timer);
      try {
        offRoute();
      } catch {
        /* 路由已被别处释放 */
      }
      try {
        if (typeof offAgent === 'function') offAgent();
      } catch {
        /* 工具已被别处释放 */
      }
      service.dispose();
    };
  }, 'knowledge-butler: web routes + daemon supervision');
}

// ---------------------------------------------------------------------------
// 主体
// ---------------------------------------------------------------------------

function createService({ ctx, log, settings }) {
  /** agent 层每次 install 的活动实例；卸载时清空，不跨实例泄漏。 */
  let agentActivity = null;
  let child = null; // 我们自己拉起来的 daemon
  let starting = null; // 单飞：并发的 ensureDaemon 共用一次启动
  let disposed = false;
  const keyCache = { value: null, at: 0, known: false };

  const python = pickPython();

  // ---- 运行时描述文件 ----
  async function readRuntime() {
    try {
      const raw = await readFile(RUNTIME_FILE, 'utf8');
      const rt = JSON.parse(raw);
      if (!rt || typeof rt.port !== 'number' || typeof rt.token !== 'string') return null;
      return rt;
    } catch {
      return null;
    }
  }

  function pidAlive(pid) {
    if (!pid) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return err && err.code === 'EPERM';
    }
  }

  async function healthBody(rt) {
    const target = rt || (await readRuntime());
    if (!target) return null;
    if (!pidAlive(target.pid)) return null;
    try {
      const res = await rawRequest(target, { method: 'GET', path: '/health', timeoutMs: 1500 });
      if (res.status !== 200) return null;
      const body = parseJson(res.body);
      if (!body || body.ok !== true) return null;
      return body.data || null;
    } catch {
      return null;
    }
  }

  async function healthy(rt) {
    const body = await healthBody(rt);
    return !!(body && body.build_id === BUILD_ID);
  }

  async function stopDaemon(pid) {
    if (isButlerPid(pid)) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* 已经不在了 */
      }
      await sleep(500);
      if (isButlerPid(pid)) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* ignore */
        }
      }
    }
    try {
      fs.unlinkSync(RUNTIME_FILE);
    } catch {
      /* 没有就算了 */
    }
  }

  // ---- 启动 ----
  async function ensureDaemon({ silent } = {}) {
    if (disposed) throw new Error('插件已卸载');
    if (await healthy()) return true;
    if (starting) return starting;
    starting = (async () => {
      const existing = await readRuntime();
      // runtime.json 里的 pid 还活着但探活失败：可能是正在启动，再等一会儿。
      if (existing && pidAlive(existing.pid)) {
        const body = await healthBody(existing);
        if (body && body.build_id === BUILD_ID) return true;
        if (body) {
          // 旧版本 daemon：代码升级后必须换掉，绝不能继续用旧进程。
          await stopDaemon(existing.pid);
        } else {
          const ok = await waitHealthy(START_TIMEOUT_MS);
          if (ok) return true;
          await stopDaemon(existing.pid);
        }
      }
      if (!fs.existsSync(DAEMON_SCRIPT)) {
        throw new Error(`找不到 butlerd：${DAEMON_SCRIPT}`);
      }
      if (!python.ok) {
        throw new Error(python.reason || '找不到可用的 python3');
      }
      await mkdir(path.dirname(LOG_FILE), { recursive: true, mode: 0o700 }).catch(() => {});
      const fd = fs.openSync(LOG_FILE, 'a', 0o600);
      try {
        fs.writeSync(fd, `\n=== ${new Date().toISOString()} host 启动 butlerd（${python.path}）===\n`);
      } catch {
        /* 日志写不进去也不影响 */
      }
      // --port 0 = 让内核挑一个空闲端口：固定 8765 会和别的实例（另一个 profile、
      // 遗留进程）撞车，撞上就永远起不来。真实端口由 daemon 写进 runtime.json。
      // P2-04：旧 child 的 exit 回调不能把新 child 清掉。
      // P2-11：token 通过 runtime.json 传递，argv 里不出现密钥（--token 仍兼容旧调用）。
      const proc = spawn(python.path, [DAEMON_SCRIPT, '--runtime-dir', RUNTIME_DIR, '--port', '0'], {
        cwd: PLUGIN_ROOT,
        detached: true,
        stdio: ['ignore', fd, fd],
        env: { ...process.env, KB_RUNTIME_DIR: RUNTIME_DIR, PYTHONUNBUFFERED: '1' }
      });
      child = proc;
      proc.unref();
      proc.on('error', (err) => log('daemon-spawn-error', { message: String(err && err.message ? err.message : err) }));
      proc.on('exit', (code, signal) => {
        log('daemon-exit', { code, signal });
        if (child === proc) child = null;
      });
      const ok = await waitHealthy(START_TIMEOUT_MS);
      if (!ok) {
        if (!silent) throw new Error(`知识管家服务启动超时，详见 ${prettyPath(LOG_FILE)}`);
        return false;
      }
      // 新起的 daemon 还不知道密钥；这里补一次，MCP 侧就不用再传密钥了。
      await pushKeyToDaemon().catch((err) =>
        log('key-push-failed', { message: String(err && err.message ? err.message : err) })
      );
      return true;
    })().finally(() => {
      starting = null;
    });
    return starting;
  }

  /** 这个 pid 真的是 butlerd 吗？避免 pid 复用后被我们误杀。 */
  function isButlerPid(pid) {
    if (!pid) return false;
    try {
      const out = execFileSync('ps', ['-p', String(pid), '-o', 'command='], {
        encoding: 'utf8',
        timeout: 3000
      });
      // 只认「本仓库的 butlerd.py」：别的 profile/项目也可能有同名脚本，
      // 单看进程名会在端口冲突时误杀别人的 daemon（P2-04）。
      return /butlerd\.py/.test(out) && (out.includes(PLUGIN_ROOT) || out.includes(RUNTIME_DIR));
    } catch {
      return false;
    }
  }

  /**
   * runtime.json 指向的 daemon 已经不可用（进程死了、端口换了、对端不是 HTTP），
   * 清掉陈旧记录并重新拉起一个。只在真的探活失败时才动手。
   */
  async function recoverDaemon(staleRuntime) {
    if (staleRuntime && (await healthy(staleRuntime))) return staleRuntime;
    const pid = staleRuntime && staleRuntime.pid;
    await stopDaemon(pid);
    log('daemon-recover', { pid: pid || null });
    await ensureDaemon({});
    return readRuntime();
  }

  async function waitHealthy(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let delay = 120;
    while (Date.now() < deadline) {
      if (disposed) return false;
      if (await healthy()) return true;
      await sleep(Math.min(delay, Math.max(0, deadline - Date.now())));
      delay = Math.min(delay * 1.4, 900);
    }
    return false;
  }

  // ---- 密钥 ----
  /** 拿 credentials 服务；即便未来某个 DSH 版本没有它，也不要让面板整块 500。 */
  function creds() {
    try {
      const svc = ctx.credentials;
      return svc && typeof svc === 'object' ? svc : null;
    } catch {
      return null;
    }
  }

  async function resolveKey({ force } = {}) {
    const fresh = force || !keyCache.known || Date.now() - keyCache.at > 30_000;
    if (!fresh) return keyCache.value;
    keyCache.known = true;
    keyCache.at = Date.now();
    keyCache.value = null;
    try {
      const svc = creds();
      const cred = svc && typeof svc.resolve === 'function' ? await svc.resolve(CREDENTIAL) : null;
      if (cred && typeof cred.value === 'string' && cred.value.length > 0) keyCache.value = cred.value;
    } catch (err) {
      log('credential-resolve-failed', { message: String(err && err.message ? err.message : err) });
    }
    return keyCache.value;
  }

  async function describeKey() {
    let described = null;
    const svc = creds();
    try {
      if (svc && typeof svc.describe === 'function') {
        described = await svc.describe(CREDENTIAL);
      }
    } catch (err) {
      log('credential-describe-failed', { message: String(err && err.message ? err.message : err) });
    }
    const canWrite = !!(svc && typeof svc.set === 'function');
    const configured = !!(described && described.configured);
    let masked = null;
    if (configured) {
      // 只在内存里取一次真值做掩码，永远不回传明文。
      const value = await resolveKey();
      masked = maskKey(value);
    }
    return {
      ref: CREDENTIAL,
      configured,
      source: described && typeof described.source === 'string' ? described.source : null,
      writable: described && described.writable === false ? false : canWrite,
      masked
    };
  }

  async function setKey(value) {
    const svc = creds();
    if (!svc || typeof svc.set !== 'function') {
      throw new HttpError(501, 'unsupported', '当前 DSH 版本不支持从面板保存密钥，请用 dsh 的密钥设置写入 SILICONFLOW_API_KEY');
    }
    if (typeof value !== 'string' || value.trim().length === 0) {
      throw new HttpError(400, 'bad_request', '密钥不能为空');
    }
    const trimmed = value.trim();
    if (/\s/.test(trimmed)) throw new HttpError(400, 'bad_request', '密钥里不应包含空白字符');
    await svc.set(CREDENTIAL, trimmed);
    keyCache.known = true;
    keyCache.at = Date.now();
    keyCache.value = trimmed;
    // 推给 daemon 只是「让它在内存里拿到 key」；推不动也不该让保存失败
    // （daemon 可能正被重启），毕竟密钥已经安全写进 DSH 凭据库了。
    const push = await pushKeyToDaemon().catch((err) => ({
      pushed: false,
      reason: String(err && err.message ? err.message : err)
    }));
    const described = await describeKey();
    described.key_pushed = !!push.pushed;
    if (!push.pushed) described.warning = push.reason || 'daemon 暂不可用，密钥已保存，服务恢复后会自动推送';
    return described;
  }

  async function unsetKey() {
    const svc = creds();
    if (!svc || typeof svc.unset !== 'function') {
      throw new HttpError(501, 'unsupported', '当前 DSH 版本不支持从面板删除密钥');
    }
    await svc.unset(CREDENTIAL);
    keyCache.known = true;
    keyCache.at = Date.now();
    keyCache.value = null;
    const push = await pushKeyToDaemon().catch(() => ({ pushed: false }));
    const described = await describeKey();
    described.key_pushed = !!push.pushed;
    return described;
  }

  /** 让 daemon 重新拿一次密钥（daemon 只在内存里存）。 */
  async function pushKeyToDaemon() {
    const key = await resolveKey({ force: true });
    const rt = await readRuntime();
    if (!rt) return { pushed: false, reason: 'daemon_down' };
    try {
      const res = await rawRequest(rt, {
        method: 'POST',
        path: '/admin/key',
        headers: key ? { 'x-kb-key': key } : {},
        body: Buffer.alloc(0)
      });
      const body = parseJson(res.body);
      return { pushed: !!(body && body.ok), status: res.status };
    } catch (err) {
      return { pushed: false, reason: String(err && err.message ? err.message : err) };
    }
  }

  // ---- HTTP 转发 ----
  async function rawRequest(rt, { method, path: p, headers, body, timeoutMs = 120_000 }) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: rt.port,
          method,
          path: p,
          headers: { authorization: `Bearer ${rt.token}`, ...headers }
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve({ status: res.statusCode || 500, headers: res.headers, body: Buffer.concat(chunks) }));
          res.on('error', reject);
        }
      );
      req.setTimeout(timeoutMs, () => req.destroy(new Error('daemon 超时')));
      req.on('error', reject);
      if (body && body.length) req.write(body);
      req.end();
    });
  }

  /**
   * 传输层错误：对端不是 HTTP、连接被拒/被重置、对端半死。
   * 这类错误重拉一次 daemon 重试就有救（典型的是一次重启后 runtime.json
   * 指向了上一个进程占过的端口）。
   */
  function isTransportError(err) {
    const code = String((err && err.code) || '');
    const message = String((err && err.message) || '');
    return /ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|Parse Error|HPE_[A-Z_]+|socket hang up|daemon 超时/i.test(
      code + ' ' + message
    );
  }

  async function proxy(req, res, { sub, search }) {
    const rt = await readRuntime();
    if (!rt || !(await healthy(rt))) {
      try {
        await ensureDaemon({});
      } catch (err) {
        return sendJson(res, 503, fail('daemon_down', String(err && err.message ? err.message : err)));
      }
    }
    const runtime = await readRuntime();
    if (!runtime) return sendJson(res, 503, fail('daemon_down', '知识管家服务未就绪'));

    const body = await readBody(req);
    const headers = {};
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    if (req.headers['x-kb-filename']) headers['x-kb-filename'] = req.headers['x-kb-filename'];
    // PDF 阅读器靠 Range 随机跳页：不透传的话每跳一次都要整本重下（几十 MB）。
    if (req.headers.range) headers.range = req.headers.range;
    if (req.headers['if-range']) headers['if-range'] = req.headers['if-range'];
    const key = await resolveKey();
    if (key) headers['x-kb-key'] = key;

    let upstream;
    try {
      upstream = await rawRequest(runtime, { method: req.method, path: sub + search, headers, body });
    } catch (err) {
      if (!isTransportError(err)) {
        return sendJson(res, 502, fail('daemon_down', String(err && err.message ? err.message : err)));
      }
      // 传输层坏了：把这次运行时当作陈旧记录，重拉一个 daemon 再试一次。
      log('daemon-transport-error', { message: String(err && err.message ? err.message : err), path: sub });
      try {
        await recoverDaemon(runtime);
        const fresh = await readRuntime();
        if (!fresh) throw new Error('知识管家服务未就绪');
        upstream = await rawRequest(fresh, { method: req.method, path: sub + search, headers, body });
      } catch (again) {
        return sendJson(res, 503, fail('daemon_down', String(again && again.message ? again.message : again)));
      }
    }
    const outType = upstream.headers['content-type'] || 'application/json; charset=utf-8';
    const outHeaders = { 'content-type': outType, 'cache-control': 'no-store' };
    // 原样带回分块/页信息（206 的 content-range 少一个头，浏览器就不认）。
    for (const name of [
      'accept-ranges',
      'content-range',
      'content-length',
      'content-disposition',
      'x-kb-page',
      'x-kb-pdf-page',
    ]) {
      if (upstream.headers[name]) outHeaders[name] = upstream.headers[name];
    }
    res.writeHead(upstream.status, outHeaders);
    res.end(upstream.body);
  }

  // ---- 对话页（P16 UI）：状态聚合 + 消息正文 --------------------------

  const stateCache = new Map();
  const messageCache = new Map();

  /** 取宿主服务：ctx.get() 不走 inject 守卫，拿不到就 null（旧版 DSH 要能降级）。 */
  function hostService(name) {
    try {
      if (ctx && typeof ctx.get === 'function') return ctx.get(name) || null;
    } catch {
      /* 没有这个服务 */
    }
    return null;
  }

  /** 只读设置；settings.json 坏掉也不该让状态条整块 500。 */
  function readSettings() {
    try {
      return settings.read();
    } catch (err) {
      log('session-settings-failed', { message: String(err && err.message ? err.message : err) });
      return { ...DEFAULTS };
    }
  }

  /**
   * 一次很轻的探活：拿不到就是 null。**不拉起 daemon**——状态条要立刻画灰态，
   * 而不是等 20 秒启动超时。
   */
  async function daemonHealth() {
    const rt = await readRuntime();
    if (!rt || !pidAlive(rt.pid)) return null;
    try {
      const res = await rawRequest(rt, { method: 'GET', path: '/health', timeoutMs: 1500 });
      if (res.status !== 200) return null;
      const doc = parseJson(res.body);
      if (!doc || doc.ok !== true || !doc.data) return null;
      return doc.data;
    } catch {
      return null;
    }
  }

  /** 聚合用的 daemon 读：某一块读失败只让这一块缺数据，不把状态条打挂。 */
  async function daemonRead(apiPath) {
    try {
      const rt = await readRuntime();
      if (!rt) return null;
      const res = await rawRequest(rt, {
        method: 'GET',
        path: apiPath,
        headers: { accept: 'application/json' },
        timeoutMs: 4000
      });
      const doc = parseJson(res.body);
      if (!doc || doc.ok !== true) return null;
      return doc.data || null;
    } catch (err) {
      log('session-state-daemon-failed', {
        path: apiPath,
        message: String(err && err.message ? err.message : err)
      });
      return null;
    }
  }

  /**
   * 本轮活动：轮次已经翻篇就把计数归零。
   * 否则上一轮的建议条会一直挂到这一轮（新一轮还没调用 kb_* 时读数仍是旧的）。
   */
  function sessionActivity(sessionId) {
    const stored = agentActivity
      ? agentActivity.read(sessionId)
      : { searches: 0, cites: 0, turn: 0 };
    try {
      const sessions = hostService('sessions');
      const agents = hostService('agents');
      const session = sessions && typeof sessions.get === 'function' ? sessions.get(sessionId) : null;
      if (session && agents && typeof agents.turnBoundaryOf === 'function') {
        const boundary = agents.turnBoundaryOf(session);
        const turn = boundary && Number.isFinite(boundary.lastTurn) ? boundary.lastTurn : 0;
        if (turn && turn !== stored.turn) return { searches: 0, cites: 0, turn };
      }
    } catch {
      /* 老版本/冷会话拿不到轮次：用记账里的数 */
    }
    return stored;
  }

  /** daemon 未就绪时的灰态：字段齐全、集合为空，客户端照着画就行。 */
  function emptyState(sessionId) {
    return {
      settings: readSettings(),
      store: null,
      collections: [],
      line: null,
      notes: { total: 0, recent: [] },
      activity: sessionActivity(sessionId),
      daemon: { state: 'down', degraded: [] }
    };
  }

  /**
   * 聚合一次 daemon 侧数据（契约见 docs/PLAN-P16-UI.md §8.2）。
   * ?store= / ?collection= 既认 id 也认名字；省略就用默认仓库/第一个资料库。
   */
  async function collectState(health, params) {
    const stores = Array.isArray(health.stores) ? health.stores : [];
    const wantedStore = String(params.store || '').trim();
    const store =
      (wantedStore && stores.find((s) => s.store_id === wantedStore || s.name === wantedStore)) ||
      stores.find((s) => (s.store_id || s.id) === health.default_store) ||
      stores[0] ||
      null;
    const pack = { store: null, collections: [], line: null, notes: { total: 0, recent: [] } };
    if (!store) return pack;
    const storeId = store.store_id || store.id || '';
    pack.store = { store_id: storeId || null, name: store.name || null };

    const listing = await daemonRead(`/stores/${encodeURIComponent(storeId)}/collections`);
    const raw = listing && Array.isArray(listing.collections) ? listing.collections : [];
    pack.collections = raw.map((collection) => {
      const vectors = collection.vectors || {};
      const embedding = collection.embedding || {};
      return {
        id: collection.collection_id || collection.id || collection.name || '',
        name: collection.name || collection.collection_id || collection.id || '',
        docs: countOf(collection.docs),
        notes: countOf(collection.notes),
        index_status: collection.index_status || null,
        vectors: {
          count: countOf(vectors.count),
          status: vectors.status || null,
          model: embedding.model || vectors.model || null,
          dim: countOf(vectors.dim || embedding.dim)
        }
      };
    });
    if (!pack.collections.length) return pack;

    const wantedCollection = String(params.collection || '').trim();
    const target =
      (wantedCollection &&
        pack.collections.find((c) => c.id === wantedCollection || c.name === wantedCollection)) ||
      pack.collections[0];
    // 标记本次聚合用的是哪个库：客户端拿 ?collection= 指定时，状态条按它显示，
    // 而不是一律拿 collections[0]（那样 line/notes 会和 chip 上的库对不上）。
    for (const collection of pack.collections) collection.selected = collection === target;
    const cid = encodeURIComponent(target.id);
    const [listed, noted] = await Promise.all([
      daemonRead(`/collections/${cid}/lines`),
      daemonRead(`/collections/${cid}/notes?limit=3`)
    ]);

    const lines = listed && Array.isArray(listed.lines) ? listed.lines : [];
    const active = lines.find((line) => line.status === 'active') || lines[0] || null;
    pack.line = active
      ? {
          line_id: active.line_id || null,
          title: active.title || '',
          mastered: countOf(active.mastered_count),
          open: countOf(active.open_questions_count),
          next: firstActionText(active.next_actions)
        }
      : null;

    const recent = noted && Array.isArray(noted.notes) ? noted.notes : [];
    pack.notes = {
      total: countOf(noted && noted.total),
      recent: recent.slice(0, 3).map((note) => ({
        note_id: note.note_id || note.id || null,
        title: note.title || '',
        updated_at: note.updated_at || note.created_at || null
      }))
    };
    return pack;
  }

  /**
   * GET /session/{sessionId}/state 的 data。
   * 探活每请求都做（本地 1ms），聚合结果才缓存 10s：
   * 这样 daemon 掉线时永远不会被上一次的 ready 快照盖住。
   */
  async function sessionState(sessionId, params) {
    const health = await daemonHealth();
    if (!health) return emptyState(sessionId);
    const key = `${params.store || ''}\u0000${params.collection || ''}`;
    const hit = stateCache.get(key);
    let aggregate = hit && Date.now() - hit.at < STATE_CACHE_MS ? hit.value : null;
    if (!aggregate) {
      aggregate = await collectState(health, params);
      stateCache.set(key, { at: Date.now(), value: aggregate });
      if (stateCache.size > 64) stateCache.delete(stateCache.keys().next().value);
    }
    return {
      settings: readSettings(),
      store: aggregate.store,
      collections: aggregate.collections,
      line: aggregate.line,
      notes: aggregate.notes,
      activity: sessionActivity(sessionId),
      daemon: {
        state: typeof health.daemon_state === 'string' ? health.daemon_state : 'ready',
        degraded: Array.isArray(health.degraded) ? health.degraded : []
      }
    };
  }

  /** 找一条 assistant 消息的纯文本；三条路依次试，任何一条抛都只记日志。 */
  async function findMessage(sessionId, messageId) {
    if (!isSafePathSegment(sessionId) || !isSafePathSegment(messageId)) return null;
    const key = `${sessionId}\u0000${messageId}`;
    const hit = messageCache.get(key);
    if (hit && Date.now() - hit.at < MESSAGE_CACHE_MS) return hit.value;
    let found = null;
    for (const read of [readLiveMessage, readQueriedMessage, readLoggedMessage]) {
      try {
        found = await read(sessionId, messageId);
      } catch (err) {
        log('session-message-failed', {
          via: read.name,
          message: String(err && err.message ? err.message : err)
        });
        found = null;
      }
      if (found) break;
    }
    if (found) {
      messageCache.set(key, { at: Date.now(), value: found });
      if (messageCache.size > 200) messageCache.delete(messageCache.keys().next().value);
    }
    return found;
  }

  /** 活会话：消息表面就在内存里，不读盘。 */
  async function readLiveMessage(sessionId, messageId) {
    const sessions = hostService('sessions');
    if (!sessions || typeof sessions.get !== 'function') return null;
    const session = sessions.get(sessionId);
    if (!session || typeof session.ownEvents !== 'function') return null;
    return assistantMessageIn(session.ownEvents(), messageId);
  }

  /** 冷会话：走 DSH 自己的「活优先」会话读取服务。 */
  async function readQueriedMessage(sessionId, messageId) {
    const query = hostService('sessionQuery');
    if (!query || typeof query.readSession !== 'function') return null;
    const snapshot = await query.readSession(sessionId);
    return assistantMessageIn(snapshot && snapshot.events, messageId);
  }

  // ---- 路由 ----
  async function handle(req, res) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch {
      return sendJson(res, 400, fail('bad_request', '请求地址不合法'));
    }
    let sub = url.pathname.slice(ROUTE.length);
    if (!sub.startsWith('/')) sub = '/' + sub;
    const search = url.search || '';

    try {
      // 非 GET/HEAD 一律先过同源检查。没有 Origin 的本机脚本仍可用，但 Host 自带的
      // 写接口要求 JSON（浏览器跨站表单只能发 text/plain/multipart，发不了 JSON）。
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS' && !originAllowed(req, sub)) {
        return sendJson(res, 403, fail('forbidden_origin', '仅允许本机同源写请求'));
      }

      if (sub === '/ping' || sub === '/ping/') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET');
          return sendJson(res, 405, fail('bad_request', '只允许 GET'));
        }
        // 面板一打开就问 /ping，别让它报「没在运行」这种假状态。
        try {
          await ensureDaemon({ silent: true });
        } catch {
          /* 起不来就照实报 alive:false */
        }
        const rt = await readRuntime();
        const mcpScriptExists = fs.existsSync(MCP_SCRIPT);
        const venvPython = process.platform === 'win32'
          ? path.join(MCP_VENV, 'Scripts', 'python.exe')
          : path.join(MCP_VENV, 'bin', 'python');
        const venvExists = fs.existsSync(venvPython);
        const mcpError = !python.ok
          ? python.reason
          : !mcpScriptExists
            ? `找不到 ${prettyPath(MCP_SCRIPT)}`
            : !venvExists
              ? 'server/.venv 还没建：先跑 bash scripts/setup.sh'
              : null;
        return sendJson(res, 200, {
          ok: true,
          data: {
            plugin: VERSION,
            runtime_dir: RUNTIME_DIR,
            python: python.ok ? python.path : null,
            python_error: python.ok ? null : python.reason,
            mcp: {
              configured: mcpScriptExists,
              ready: !mcpError,
              script: MCP_SCRIPT,
              python: python.ok ? python.path : null,
              venv: MCP_VENV,
              venv_exists: venvExists,
              error: mcpError,
              transport: 'stdio',
              tools: MCP_TOOL_NAMES
            },
            daemon: rt
              ? { port: rt.port, pid: rt.pid, version: rt.version || null, started_at: rt.started_at || null, ours: !!child }
              : null,
            alive: rt ? pidAlive(rt.pid) : false
          }
        });
      }

      if (sub === '/credential' || sub === '/credential/') {
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, data: await describeKey() });
        if (req.method === 'POST') {
          const body = parseJson(await readBody(req)) || {};
          const data = await setKey(body.value);
          return sendJson(res, 200, { ok: true, data });
        }
        if (req.method === 'DELETE') {
          const data = await unsetKey();
          return sendJson(res, 200, { ok: true, data });
        }
        return sendJson(res, 405, fail('method', '仅支持 GET / POST / DELETE'));
      }

      if (sub === '/admin/key' || sub === '/admin/key/') {
        if (req.method !== 'POST') return sendJson(res, 405, fail('method', '仅支持 POST'));
        try {
          await ensureDaemon({});
        } catch {
          /* daemon 没起来时只回报推不进去，不让设置页整体失败 */
        }
        const result = await pushKeyToDaemon();
        return sendJson(res, 200, { ok: true, data: result });
      }

      if (sub === '/pick-dir' || sub === '/pick-dir/') {
        if (req.method !== 'POST') return sendJson(res, 405, fail('method', '仅支持 POST'));
        const body = parseJson(await readBody(req)) || {};
        const data = await pickDirectory(body.prompt);
        return sendJson(res, 200, { ok: true, data });
      }

      // 插件自己的设置（agent 集成开关）。存在 <runtime>/settings.json，
      // 不改 profile 的 cordis.patch.yml。
      if (sub === '/settings' || sub === '/settings/') {
        if (req.method === 'GET') return sendJson(res, 200, { ok: true, data: settings.read() });
        if (req.method === 'POST') {
          const body = parseJson(await readBody(req));
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendJson(res, 400, fail('bad_request', '请求体必须是 JSON 对象'));
          }
          const keys = Object.keys(body);
          if (!keys.length) return sendJson(res, 400, fail('bad_request', '没有可识别的设置项'));
          // 白名单外的键一律拒绝：静默忽略会让前端以为「保存成功但其实没生效」。
          const unknown = keys.filter((key) => !SETTING_KEYS.includes(key));
          if (unknown.length) return sendJson(res, 400, fail('bad_request', `未知设置项：${unknown.join(', ')}`));
          const patch = {};
          for (const key of SETTING_KEYS) {
            if (!(key in body)) continue;
            if (typeof body[key] !== 'boolean') {
              return sendJson(res, 400, fail('bad_request', `设置项 ${key} 必须是布尔值`));
            }
            patch[key] = body[key];
          }
          return sendJson(res, 200, { ok: true, data: settings.write(patch) });
        }
        return sendJson(res, 405, fail('method', '仅支持 GET / POST'));
      }

      // ---- 对话页（P16 UI）----
      // 状态条：daemon 没起来也要 200（客户端画灰态），所以这条路由绝不抛。
      const stateRoute = /^\/session\/([^/]+)\/state\/?$/.exec(sub);
      if (stateRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET');
          return sendJson(res, 405, fail('method', '只允许 GET'));
        }
        const sessionId = safeSessionSegment(stateRoute[1]);
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session id 不合法'));
        let data;
        try {
          data = await sessionState(sessionId, {
            store: url.searchParams.get('store') || '',
            collection: url.searchParams.get('collection') || ''
          });
        } catch (err) {
          log('session-state-failed', { message: String(err && err.message ? err.message : err) });
          data = emptyState(sessionId);
        }
        return sendJson(res, 200, { ok: true, data });
      }

      // 消息正文：给「存为笔记」预填。找不到就是 404 not_found，不能把 turn 打挂。
      const messageRoute = /^\/session\/([^/]+)\/message\/([^/]+)\/?$/.exec(sub);
      if (messageRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET');
          return sendJson(res, 405, fail('method', '只允许 GET'));
        }
        const sessionId = safeSessionSegment(messageRoute[1]);
        const messageId = safeSessionSegment(messageRoute[2]);
        if (!sessionId || !messageId) {
          return sendJson(res, 400, fail('bad_request', 'session id 或 message id 不合法'));
        }
        let found = null;
        try {
          found = await findMessage(sessionId, messageId);
        } catch (err) {
          log('session-message-failed', { message: String(err && err.message ? err.message : err) });
        }
        if (!found) return sendJson(res, 404, fail('not_found', '找不到这条消息'));
        return sendJson(res, 200, { ok: true, data: found });
      }

      return await proxy(req, res, { sub, search });
    } catch (err) {
      if (err instanceof HttpError) return sendJson(res, err.status, fail(err.code, err.message));
      log('route-error', { sub, message: String(err && err.message ? err.message : err) });
      return sendJson(res, 500, fail('internal', String(err && err.message ? err.message : err)));
    }
  }

  function dispose() {
    disposed = true;
    keyCache.value = null;
    if (child && child.pid) {
      // 只停自己拉起来的那个；别人（比如 MCP 自启）的 daemon 留着。
      try {
        process.kill(child.pid, 'SIGTERM');
      } catch {
        /* 已经退出了 */
      }
      child = null;
    }
  }

  /**
   * 给宿主侧工具用：直接调 daemon 并解开 {ok,data} 信封。
   * 走的是和面板完全同一条契约，所以不用两套语义。
   */
  async function callDaemon(method, sub, body) {
    await ensureDaemon({ silent: true });
    const runtime = await readRuntime();
    if (!runtime) throw new HttpError(503, 'daemon_down', '知识管家 daemon 没有运行');
    const headers = { accept: 'application/json' };
    let payload = null;
    if (body !== undefined && body !== null) {
      payload = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body), 'utf8');
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.length);
    }
    let upstream;
    try {
      upstream = await rawRequest(runtime, { method, path: sub, headers, body: payload });
    } catch (err) {
      if (!isTransportError(err)) throw err;
      const fresh = await recoverDaemon(runtime);
      if (!fresh) throw new HttpError(503, 'daemon_down', '知识管家 daemon 无法启动');
      upstream = await rawRequest(fresh, { method, path: sub, headers, body: payload });
    }
    let doc = null;
    try {
      doc = JSON.parse(upstream.body.toString('utf8'));
    } catch {
      throw new HttpError(502, 'internal', `daemon 返回了非 JSON（HTTP ${upstream.status}）`);
    }
    if (!doc || doc.ok !== true) {
      const error = (doc && doc.error) || {};
      throw new HttpError(upstream.status === 200 ? 500 : upstream.status, error.code || 'internal', error.message || 'daemon 调用失败');
    }
    return doc.data;
  }

  return {
    handle,
    ensureDaemon,
    dispose,
    callDaemon,
    setAgentActivity: (next) => {
      agentActivity = next || null;
    }
  };
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

/**
 * 弹出系统目录选择框。
 * 面板是网页，`<input type="file" webkitdirectory>` 只给相对路径、拿不到绝对路径，
 * 所以「新建仓库 / 加入仓库 / 重新定位」要选目录时只能由 Host 侧调系统对话框。
 */
async function pickDirectory(prompt) {
  if (process.platform !== 'darwin') {
    throw new HttpError(501, 'picker_unavailable', '当前系统不支持从面板调起目录选择框，请手动输入绝对路径');
  }
  const raw = typeof prompt === 'string' ? prompt.trim().slice(0, 80) : '';
  const text = (raw || '选择知识库目录').replace(/["\\]/g, '');
  const script = [
    'try',
    '  set chosenFolder to choose folder with prompt "' + text + '"',
    '  return POSIX path of chosenFolder',
    'on error number -128',
    '  return "__KB_CANCELLED__"',
    'end try'
  ].join('\n');

  let result;
  try {
    result = await new Promise((resolve, reject) => {
      const child = spawn('osascript', ['-e', script], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      let err = '';
      const timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          /* 已经退出 */
        }
        reject(new Error('系统选择框超时'));
      }, 180_000);
      child.stdout.on('data', (chunk) => {
        out += String(chunk);
      });
      child.stderr.on('data', (chunk) => {
        err += String(chunk);
      });
      child.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
    });
  } catch (err) {
    throw new HttpError(
      500,
      'picker_unavailable',
      '未能打开系统目录选择框：' + String(err && err.message ? err.message : err)
    );
  }

  if (result.code !== 0) {
    const detail = String(result.err || '').trim().slice(0, 200);
    throw new HttpError(500, 'picker_unavailable', '未能打开系统目录选择框' + (detail ? '：' + detail : ''));
  }
  const picked = String(result.out || '').trim();
  if (picked === '__KB_CANCELLED__') throw new HttpError(409, 'cancelled', '已取消选择');
  if (!picked) throw new HttpError(500, 'picker_unavailable', '系统选择框没有返回目录');
  return { path: picked.replace(/\/+$/, '') };
}

function pickPython() {
  const candidates = [VENV_PYTHON, 'python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'];
  for (const p of candidates) {
    if (p.includes(path.sep) || p.startsWith('/')) {
      if (fs.existsSync(p)) return { ok: true, path: p };
      continue;
    }
    return { ok: true, path: p }; // 交给 PATH 解析
  }
  return { ok: false, path: null, reason: '没有找到 python3，请先安装 Python 3.10+' };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'too_large', '请求体超过 200MB 上限'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseJson(buffer) {
  try {
    const text = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || '');
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

/**
 * 判断写请求是否来自本机同源页面。
 *
 * - 浏览器跨站请求一定带 `Origin` 或 `Sec-Fetch-Site: cross-site`，直接拒绝；
 * - 有 `Origin` 时要求 host 与 `Host` 完全一致（同时挡住 DNS rebinding 的异源 Host）；
 * - 无 `Origin` 的本机 curl/脚本允许，但 Host 自带的写接口要求 JSON，避免
 *   `<form enctype="text/plain">` 这类“无预检”的跨站提交被当成合法写请求。
 */
function originAllowed(req, sub) {
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site === 'cross-site') return false;

  const host = String(req.headers.host || '').toLowerCase();
  const hostname = host.replace(/:\d+$/, '');
  if (!LOOPBACK_HOSTS.has(hostname)) return false;

  const origin = req.headers.origin;
  if (origin) {
    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return parsed.host.toLowerCase() === host;
  }

  // DELETE 没有 body，跨站浏览器也无法在不触发预检的情况下发出；本机脚本放行。
  if (req.method === 'DELETE') return true;
  if (NATIVE_WRITE_ROUTES.has(sub)) {
    return String(req.headers['content-type'] || '').toLowerCase().includes('application/json');
  }
  return true;
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store'
  });
  res.end(body);
}

function fail(code, message) {
  return { ok: false, error: { code, message } };
}

/**
 * 密钥掩码：前端只用于「已配置」展示，任何情况下都不回传真值。
 * 短于 9 位的直接全遮，避免把整串露出来。
 */
function maskKey(value) {
  if (typeof value !== 'string') return null;
  const s = value.trim();
  if (!s) return null;
  if (s.length <= 8) return '••••••';
  return `${s.slice(0, 3)}••••${s.slice(-4)}`;
}

/* ----------------------------------------------------------- 对话页小工具 */

/** 宽容地当数字用：undefined / null / 非数字都算 0，前端不用再判空。 */
function countOf(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** line.next_actions 里第一条动作的文字（契约里 next 是单值）。 */
function firstActionText(actions) {
  const list = Array.isArray(actions) ? actions : [];
  for (const item of list) {
    if (typeof item === 'string' && item.trim()) return item.trim();
    if (item && typeof item.action === 'string' && item.action.trim()) return item.action.trim();
    if (item && typeof item.title === 'string' && item.title.trim()) return item.title.trim();
  }
  return null;
}

/** URL 段解码：坏转义不该变成 500。 */
function safeDecode(value) {
  try {
    return decodeURIComponent(String(value == null ? '' : value));
  } catch {
    return String(value == null ? '' : value);
  }
}

/**
 * 路径段白名单：sessionId / messageId / workspace 目录名都只允许单段。
 * 必须在 decodeURIComponent 之后调用；`%2e%2e%2f` 这类编码穿越会在这里被拒。
 */
function isSafePathSegment(value) {
  if (typeof value !== 'string' || !value || value.length > 256) return false;
  if (value === '.' || value === '..') return false;
  if (value.includes('\0') || value.includes('/') || value.includes('\\')) return false;
  if (path.isAbsolute(value)) return false;
  return true;
}

/** URL 段解码并校验；不合法返回空串，调用方回 400。 */
function safeSessionSegment(value) {
  const decoded = safeDecode(value);
  return isSafePathSegment(decoded) ? decoded : '';
}

/**
 * 一条 assistant 消息的纯文本。
 * 与 DSH 客户端自己的 assistantText() 一致：只取 text 块、直接拼接。
 */
function assistantTextOf(message) {
  const blocks = message && Array.isArray(message.content) ? message.content : [];
  const parts = [];
  for (const block of blocks) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
  }
  return parts.join('').trim();
}

/**
 * 在 SessionEvent[] 里按 messageId 找 assistant 正文。
 * 从后往前扫：同一 id 出现两次时，后面的才是最终版本。
 */
function assistantMessageIn(events, messageId) {
  if (!Array.isArray(events) || !messageId) return null;
  const wanted = String(messageId);
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (!event || event.type !== 'assistant/message') continue;
    const message = event.data && event.data.message;
    if (!message || String(message.id) !== wanted) continue;
    const text = assistantTextOf(message);
    if (!text) return null; // 命中但这条没有正文（只有工具调用）→ 当作找不到
    const time = Number(event.time);
    return {
      text,
      role: 'assistant',
      at: Number.isFinite(time) ? new Date(time).toISOString() : null
    };
  }
  return null;
}

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/**
 * 在一份会话日志里找 messageId 对应的 assistant 正文。
 *
 * session.v4.jsonl.zstd 是**多帧** zstd 追加写的：整个文件当一帧解只会拿到第一段，
 * 必须按魔数切帧。这里从**最后一帧往前**解：刚说完的那条消息就在尾部，
 * 通常只解一两帧就命中，长会话也不必把整本日志读进内存。
 * （实测本机 187 份日志 / 51264 帧，逐帧解出来的都是完整行，不存在跨帧的行。）
 */
function messageInLog(buffer, messageId) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
  if (typeof zlib.zstdDecompressSync !== 'function') {
    return assistantMessageIn(parseLogLines(buffer.toString('utf8')), messageId);
  }
  const offsets = [];
  let at = buffer.indexOf(ZSTD_MAGIC, 0);
  while (at >= 0) {
    offsets.push(at);
    at = buffer.indexOf(ZSTD_MAGIC, at + 4);
  }
  if (!offsets.length) return assistantMessageIn(parseLogLines(buffer.toString('utf8')), messageId); // 未压缩的 jsonl
  for (let i = offsets.length - 1; i >= 0; i -= 1) {
    const frame = buffer.subarray(offsets[i], i + 1 < offsets.length ? offsets[i + 1] : buffer.length);
    let chunk;
    try {
      chunk = zlib.zstdDecompressSync(frame);
    } catch {
      continue; // 坏帧（多半是正在写的那一帧）跳过
    }
    const found = assistantMessageIn(parseLogLines(chunk.toString('utf8')), messageId);
    if (found) return found;
  }
  return null;
}

function parseLogLines(text) {
  const events = [];
  for (const line of String(text || '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      events.push(JSON.parse(trimmed));
    } catch {
      /* 半行/坏行跳过：读日志不该要求整个文件都完好 */
    }
  }
  return events;
}

/**
 * 最后一条退路：直接读 ~/.dsh/sessions/<workspace>/<sessionId>/session.v4.jsonl[.zstd]。
 * 会话落在哪个 workspace 目录由 cwd 决定，这里不知道，所以按目录扫一遍。
 */
async function readLoggedMessage(sessionId, messageId) {
  if (!isSafePathSegment(sessionId) || !isSafePathSegment(messageId)) return null;
  let workspaces;
  try {
    workspaces = await readdir(SESSIONS_DIR);
  } catch {
    return null;
  }
  for (const workspace of workspaces) {
    // workspace 也是目录名：防止异常目录/符号链接把路径带出 SESSIONS_DIR。
    if (!isSafePathSegment(workspace)) continue;
    const dir = path.join(SESSIONS_DIR, workspace, sessionId);
    for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
      let buffer;
      try {
        buffer = await readFile(path.join(dir, name));
      } catch {
        continue; // 这个 workspace 下没有这个会话
      }
      const found = messageInLog(buffer, messageId);
      if (found) return found;
    }
  }
  return null;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** 把绝对路径缩成 ~/... 便于在提示里展示 */
function prettyPath(p) {
  const home = os.homedir();
  return p && p.startsWith(home) ? '~' + p.slice(home.length) : String(p);
}

function makeLogger(ctx) {
  let logger = null;
  try {
    if (ctx && typeof ctx.logger === 'function') logger = ctx.logger('knowledge-butler');
  } catch {
    logger = null;
  }
  return (event, data) => {
    try {
      if (logger && typeof logger.debug === 'function') logger.debug(event, data);
      else console.debug('[knowledge-butler]', event, data);
    } catch {
      /* 日志失败不影响业务 */
    }
  };
}
