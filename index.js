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
import { installOcrWorker } from './src/host/ocr-worker.js';
import { createScope } from './src/host/scope.js';
import { createLearningSessions } from './src/host/learning-session.js';
import { summarizeMessage } from './src/host/summary.js';
import { createNoteDrafts, DraftError } from './src/host/note-drafts.js';
import { createJumps, extractMentions, resolveMentions, answerSignature, reverseBookPage } from './src/host/jumps.js';
import { searchScoped } from './src/host/retrieval.js';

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
const NATIVE_WRITE_ROUTES = new Set(['/credential', '/credential/', '/admin/key', '/admin/key/', '/pick-dir', '/pick-dir/', '/settings', '/settings/', '/notes/commit', '/notes/commit/']);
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
  // 会话级「只查哪个资料库」的选择：宿主侧状态，跟着会话进程走。
  const scope = createScope(RUNTIME_DIR, log);
  // 会话级「这一轮提到哪些可跳转页」：只存确认后的结果，不存候选。
  const jumps = createJumps(RUNTIME_DIR, log);
  // 草稿收件箱落在 runtime 下：Host 与 MCP 两个进程通过同一目录共享待确认队列。
  const noteDrafts = createNoteDrafts({ dir: path.join(RUNTIME_DIR, 'note-drafts') });
  const service = createService({ ctx, log, settings, scope, jumps, noteDrafts });
  // 学习会话：会话/工作区 → 学习线的持久绑定；数据仍由 daemon 唯一写入。
  const learning = createLearningSessions({
    runtimeDir: RUNTIME_DIR,
    sessionsDir: SESSIONS_DIR,
    log,
    callDaemon: (method, sub, body) => service.callDaemon(method, sub, body)
  });
  service.setLearning(learning);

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
        scope,
        noteDrafts,
        recordJump: (input) => service.recordJump(input),
        callDaemon: (method, sub, body) => service.callDaemon(method, sub, body),
        learning
      });
      service.setAgentActivity(layer.activity);
      offAgent = () => {
        service.setAgentActivity(null);
        layer.dispose();
      };
    } catch (err) {
      log('agent-layer-failed', { message: String(err && err.message ? err.message : err) });
    }

    // OCR 两阶段：发现需要判断的批次，自动开 harness 会话（阶段 1 / 阶段 2）。
    let offOcr = null;
    try {
      const worker = installOcrWorker({
        ctx,
        settings,
        log,
        callDaemon: (method, sub, body) => service.callDaemon(method, sub, body)
      });
      offOcr = () => worker.dispose();
    } catch (err) {
      log('ocr-worker-failed', { message: String(err && err.message ? err.message : err) });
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
      try {
        if (typeof offOcr === 'function') offOcr();
      } catch {
        /* OCR 会话层已被别处释放 */
      }
      try {
        learning.dispose();
      } catch {
        /* 学习会话状态已释放 */
      }
      service.dispose();
    };
  }, 'knowledge-butler: web routes + daemon supervision');
}

// ---------------------------------------------------------------------------
// 主体
// ---------------------------------------------------------------------------

function createService({ ctx, log, settings, scope, jumps, noteDrafts }) {
  /** agent 层每次 install 的活动实例；卸载时清空，不跨实例泄漏。 */
  let agentActivity = null;
  /** 学习会话层（宿主侧绑定/续学）；由 apply() 装配后注入。 */
  let learning = null;
  let child = null; // 我们自己拉起来的 daemon
  let starting = null; // 单飞：并发的 ensureDaemon 共用一次启动
  let keyHealing = null; // 单飞：并发的补推密钥共用一次
  // 宿主插件是长驻进程，BUILD_ID 只在加载时算一次；Python 代码一改，
  // 新 daemon 的 build_id 就和宿主手里的旧值不同。spawn 成功后先接受
  // 这个新 daemon 的 build_id，否则 healthy() 永远为假，会陷入
  // 「stop → spawn → 仍不匹配 → stop」的循环。
  let acceptedBuildId = null;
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

  async function healthy(rt, { acceptAny = false } = {}) {
    const body = await healthBody(rt);
    if (!body) return false;
    if (acceptAny) return true;
    return body.build_id === BUILD_ID || (!!acceptedBuildId && body.build_id === acceptedBuildId);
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
    if (await healthy()) {
      // daemon 活着，但要确认它还捏着密钥：daemon 只在内存里存 key，
      // 进程被重启（插件重载、崩溃恢复）后 has_key 会变回 false，
      // 而 ensureDaemon 的早退分支原本不会再推一次 —— 用户看到的就是
      // 「明明配了密钥，补算向量却提示需要先配置」。
      await healKey().catch(() => false);
      return true;
    }
    if (starting) return starting;
    starting = (async () => {
      const existing = await readRuntime();
      // runtime.json 里的 pid 还活着但探活失败：可能是正在启动，再等一会儿。
      if (existing && pidAlive(existing.pid)) {
        const body = await healthBody(existing);
        if (body && (body.build_id === BUILD_ID || body.build_id === acceptedBuildId)) return true;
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
      const ok = await waitHealthy(START_TIMEOUT_MS, { acceptAny: true });
      if (!ok) {
        if (!silent) throw new Error(`知识管家服务启动超时，详见 ${prettyPath(LOG_FILE)}`);
        return false;
      }
      const startedBody = await healthBody();
      if (startedBody && startedBody.build_id) acceptedBuildId = startedBody.build_id;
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

  async function waitHealthy(timeoutMs, { acceptAny = false } = {}) {
    const deadline = Date.now() + timeoutMs;
    let delay = 120;
    while (Date.now() < deadline) {
      if (disposed) return false;
      if (await healthy(undefined, { acceptAny })) return true;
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

  /**
   * daemon 掉了密钥就补推一次。
   *
   * `/admin/key` 只改 daemon 的内存，进程重启后就没了；而 daemon 重启的路径
   * 有两类：宿主自己 spawn 的（spawn 后会推一次），和「健康检查发现掉线、
   * 由别的路径拉起」的。后者会让 daemon 一直处于 degraded/no-embedding 状态，
   * 面板上「补算向量」按钮因此被判成「缺密钥」而禁用。
   * 这里在每次确认健康时顺手核对 has_key，缺了就补推。
   */
  async function healKey() {
    if (keyHealing) return keyHealing;
    keyHealing = (async () => {
      const rt = await readRuntime();
      if (!rt) return false;
      let body = null;
      try {
        body = await healthBody(rt);
      } catch {
        return false;
      }
      // has_key 只有明确为 false 才处理：读不到健康、或本来就有，都不动。
      if (!body || body.has_key !== false) return false;
      const key = await resolveKey({ force: true }).catch(() => null);
      if (!key) return false; // 用户真没配密钥：别推空 key 把 daemon 弄脏
      const push = await pushKeyToDaemon().catch(() => ({ pushed: false }));
      log('key-healed', { pushed: !!push.pushed });
      return !!push.pushed;
    })().finally(() => {
      keyHealing = null;
    });
    return keyHealing;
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

  /** 读本会话的资料库范围；scope 实例缺失（测试/旧装配）时按「全部」处理。 */
  function scopeOf(sessionId) {
    try {
      const value = scope && typeof scope.read === 'function' ? scope.read(sessionId) : null;
      if (value && typeof value === 'object' && value.mode === 'one' && value.collection) {
        return {
          mode: 'one',
          store: value.store || null,
          collection: value.collection,
          collection_name: value.collection_name || value.collection
        };
      }
    } catch (err) {
      log('scope-read-failed', { message: String(err && err.message ? err.message : err) });
    }
    return { mode: 'all', store: null, collection: null, collection_name: null };
  }

  /** 保存前重新核真来源；模型给出的 slug/page 不能直接成为正式笔记的 sources。 */
  async function validateNoteSources(input, sessionId) {
    const requested = Array.isArray(input) ? input : [];
    if (!requested.length) return [];
    const health = await daemonHealth();
    if (!health) throw new HttpError(503, 'source_validation_unavailable', '无法核对引用：daemon 不可用');
    const bound = scopeOf(sessionId);
    const candidates = [];
    for (const store of health.stores || []) {
      const storeId = String(store.store_id || store.id || '');
      if (bound.mode === 'one' && bound.store && bound.store !== storeId && bound.store !== store.name) continue;
      for (const collection of store.collections || []) {
        const collectionId = String(collection.id || collection.collection_id || collection.name || '');
        if (!collectionId) continue;
        if (bound.mode === 'one' && bound.collection !== collectionId && bound.collection !== collection.name) continue;
        candidates.push({ storeId, collectionId });
      }
    }
    const parsed = [];
    const seen = new Set();
    for (const raw of requested.slice(0, 50)) {
      const cleaned = String(raw || '').trim().replace(/^\[\[|\]\]$/g, '').trim();
      const match = /^([^#\s]+)(?:#p([1-9]\d*)|\s+p\.([1-9]\d*))?$/.exec(cleaned);
      if (!match) throw new HttpError(400, 'invalid_source', `来源格式无效：${cleaned || '(空)'}`);
      const slug = match[1];
      const page = Number(match[2] || match[3]) || 0;
      const canonical = page ? `${slug}#p${page}` : slug;
      if (seen.has(canonical)) continue;
      seen.add(canonical);
      const matches = [];
      for (const candidate of candidates) {
        const listing = await callDaemon('GET', `/collections/${encodeURIComponent(candidate.collectionId)}/docs?store=${encodeURIComponent(candidate.storeId)}`);
        for (const doc of listing.docs || []) {
          if (doc.slug === slug) matches.push({ ...candidate, doc });
        }
      }
      const unique = [...new Map(matches.map((item) => [`${item.storeId}|${item.collectionId}|${item.doc.doc_id}`, item])).values()];
      if (!unique.length) throw new HttpError(400, 'invalid_source', `来源 slug 不在当前会话范围：${slug}`);
      if (unique.length > 1) throw new HttpError(409, 'ambiguous_slug', `来源 slug 跨库歧义：${slug}，请先限定资料库`);
      if (page) {
        const found = unique[0];
        const data = await callDaemon('GET', `/docs/${encodeURIComponent(found.doc.doc_id)}?page=${page}&pages=1&store=${encodeURIComponent(found.storeId)}&collection=${encodeURIComponent(found.collectionId)}`);
        if (!data || data.error === 'page_not_found' || Number(data.page) !== page) {
          throw new HttpError(400, 'invalid_source_page', `来源页不存在：${canonical}`);
        }
      }
      parsed.push(canonical);
    }
    return parsed;
  }

  /**
   * 把一份已 beginCommit 的草稿变成正式写入。调用方保证用户已经点过确认。
   * 六类操作：create / append / patch / delete / capture / session_log。
   * 返回 { result, sources, noteCreated }：只有真正新建了笔记的才触发学习训练。
   */
  async function applyDraftProposal(draft) {
    const payload = draft.payload || {};
    const noteId = draft.note_id || String(payload.note_id || '');
    if (draft.operation === 'delete') {
      if (!noteId) throw new DraftError('invalid_draft', '删除草稿缺 note_id');
      const deleted = await callDaemon('DELETE', `/notes/${encodeURIComponent(noteId)}`, { base_rev: draft.base_rev || undefined });
      return { result: { ...deleted, note_id: noteId }, sources: [], noteCreated: false };
    }
    let sources = [];
    if (Array.isArray(payload.sources)) {
      sources = await validateNoteSources(payload.sources, draft.session_id);
    } else if (Array.isArray(payload.citations)) {
      sources = await validateNoteSources(payload.citations, draft.session_id);
    }

    if (draft.operation === 'create') {
      const title = String(payload.title || '').trim();
      const body = String(payload.body || '').trim();
      if (!title || !body) throw new DraftError('invalid_draft', '标题与正文不能为空');
      const created = await callDaemon('POST', '/notes', {
        title,
        body,
        type: payload.type,
        tags: payload.tags,
        status: payload.status,
        sources,
        dedupe_key: draft.dedupe_key
      });
      return { result: created, sources, noteCreated: true };
    }

    if (draft.operation === 'capture') {
      // MCP 的 kb_question_capture 用 query/answer 命名；两种形态都要能提交。
      const title = String(payload.title || payload.query || '').trim();
      const body = String(payload.body || payload.answer || '').trim();
      if (!title || !body) throw new DraftError('invalid_draft', '问答草稿缺标题或正文');
      const created = await callDaemon('POST', '/notes', {
        title,
        body,
        type: 'answer',
        tags: payload.tags,
        status: 'active',
        sources,
        dedupe_key: draft.dedupe_key
      });
      return { result: created, sources, noteCreated: true };
    }

    if (draft.operation === 'session_log') {
      const progress = payload.progress && typeof payload.progress === 'object' ? payload.progress : {};
      const lineId = String(progress.line_id || draft.line_id || '');
      if (!lineId) throw new DraftError('invalid_draft', '会话记录草稿缺 line_id');
      const store = String(progress.store || '');
      const collection = String(progress.collection || '');
      const query = new URLSearchParams();
      if (store) query.set('store', store);
      if (collection) query.set('collection', collection);
      const suffix = query.toString() ? `?${query}` : '';
      const current = await callDaemon('GET', `/lines/${encodeURIComponent(lineId)}${suffix}`);
      const patch = progress.patch && typeof progress.patch === 'object' ? progress.patch : {};
      const entry = Array.isArray(patch.sessions) ? patch.sessions[0] : null;
      const already = Boolean(entry) && Array.isArray(current && current.sessions) &&
        current.sessions.some((item) => item && item.date === entry.date && (entry.summary == null || item.summary === entry.summary));
      let progressUpdated = false;
      if (!already) {
        // 先写学习线再写笔记：中途失败重试时按 date+summary 判重，不会重复追加。
        await callDaemon('PATCH', `/lines/${encodeURIComponent(lineId)}`, {
          store,
          collection,
          rev: current && current.rev,
          patch
        });
        progressUpdated = true;
      }
      const note = payload.note && typeof payload.note === 'object' ? payload.note : {};
      const noteSources = Array.isArray(note.sources) ? await validateNoteSources(note.sources, draft.session_id) : sources;
      const created = await callDaemon('POST', '/notes', {
        title: String(note.title || '').trim() || `学习会话 · ${entry && entry.date ? entry.date : ''}`,
        body: note.body,
        type: note.type || 'session',
        tags: note.tags,
        status: 'active',
        sources: noteSources,
        dedupe_key: draft.dedupe_key
      });
      return { result: { ...created, line_id: lineId, progress_updated: progressUpdated }, sources: noteSources, noteCreated: true };
    }

    if (draft.operation === 'append' || draft.operation === 'patch') {
      if (!noteId || !draft.base_rev) throw new DraftError('invalid_draft', '修改草稿缺 note_id 或 base_rev');
      const body = { base_rev: draft.base_rev };
      for (const key of ['title', 'body', 'tags', 'type', 'status']) {
        if (payload[key] !== undefined) body[key] = payload[key];
      }
      if (Array.isArray(payload.sources)) body.sources = sources;
      const updated = await callDaemon('PATCH', `/notes/${encodeURIComponent(noteId)}`, body);
      return { result: { ...updated, note_id: noteId }, sources, noteCreated: false };
    }

    throw new DraftError('unsupported_draft', `暂不支持的草稿操作：${draft.operation}`, 409);
  }

  /** 状态条上的跳转摘要：存储坏了也只回灰态，不影响整块 state。 */
  function stateJumps(sessionId) {
    try {
      if (!jumps || typeof jumps.settings !== 'function') return { enabled: true, total: 0 };
      return { enabled: jumps.settings(sessionId).enabled, total: jumps.total(sessionId) };
    } catch (err) {
      log('session-jumps-failed', { message: String(err && err.message ? err.message : err) });
      return { enabled: true, total: 0 };
    }
  }

  /** 状态条上的待确认草稿数：收件箱存储坏了也只回 0，不影响整块 state。 */
  function stateDrafts(sessionId) {
    try {
      const drafts = noteDrafts.list({ sessionId, limit: 20 });
      return { pending: drafts.length };
    } catch (err) {
      log('session-drafts-failed', { message: String(err && err.message ? err.message : err) });
      return { pending: 0 };
    }
  }

  /** daemon 未就绪时的灰态：字段齐全、集合为空，客户端照着画就行。 */
  function emptyState(sessionId) {
    return {
      settings: readSettings(),
      store: null,
      collections: [],
      line: null,
      notes: { total: 0, recent: [] },
      scope: scopeOf(sessionId),
      learning: learning ? learning.state(sessionId) : null,
      activity: sessionActivity(sessionId),
      jumps: stateJumps(sessionId),
      drafts: stateDrafts(sessionId),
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
    const bound = scopeOf(sessionId);
    // 会话选了「只有 X」时，状态条的 line/notes 也必须是 X 的：不加这层，
    // 客户端拿到的还是第一个库的数据，下拉显示 X、下面数字却是别的库。
    const wantedCollection = String(params.collection || '').trim() || (bound.mode === 'one' ? bound.collection : '');
    const key = `${params.store || ''}\u0000${wantedCollection}`;
    const hit = stateCache.get(key);
    let aggregate = hit && Date.now() - hit.at < STATE_CACHE_MS ? hit.value : null;
    if (!aggregate) {
      aggregate = await collectState(health, { ...params, collection: wantedCollection });
      stateCache.set(key, { at: Date.now(), value: aggregate });
      if (stateCache.size > 64) stateCache.delete(stateCache.keys().next().value);
    }
    return {
      settings: readSettings(),
      store: aggregate.store,
      collections: aggregate.collections,
      line: aggregate.line,
      notes: aggregate.notes,
      scope: bound,
      learning: learning ? learning.state(sessionId) : null,
      activity: sessionActivity(sessionId),
      jumps: stateJumps(sessionId),
      // 草稿数不进 10s 聚合缓存：用户刚确认/取消，状态条要立刻少一条。
      drafts: stateDrafts(sessionId),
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

  // ---- PDF 跳转：取正文 → 识别 → 校准 → 写盘 ----

  const inflightScans = new Map();
  const docsCache = new Map();
  const pdfCache = new Map();
  const DOCS_CACHE_MS = 30_000;
  const PDF_INFO_CACHE_MS = 60_000;

  /**
   * 取某一轮的 assistant 正文与该轮工具调用里出现过的 slug。
   * 三条路依次试：活会话内存 → sessionQuery → 会话日志；谁先给出正文用谁。
   */
  async function turnEvents(sessionId, turn) {
    const wanted = Number(turn);
    const sources = [];
    const live = hostService('sessions');
    if (live && typeof live.get === 'function') {
      const session = live.get(sessionId);
      if (session && typeof session.ownEvents === 'function') {
        try {
          sources.push(session.ownEvents());
        } catch {
          /* 拿不到就换下一条路 */
        }
      }
    }
    const query = hostService('sessionQuery');
    if (query && typeof query.readSession === 'function') {
      try {
        const snapshot = await query.readSession(sessionId);
        sources.push(snapshot && snapshot.events);
      } catch (err) {
        log('session-turn-query-failed', { sessionId, message: String(err && err.message ? err.message : err) });
      }
    }
    try {
      sources.push(await readSessionLogEvents(sessionId));
    } catch (err) {
      log('session-turn-log-failed', { sessionId, message: String(err && err.message ? err.message : err) });
    }

    for (const events of sources) {
      if (!Array.isArray(events) || !events.length) continue;
      const messages = events.filter(
        (event) => event && event.type === 'assistant/message' && Number(event.data && event.data.turn) === wanted
      );
      if (!messages.length) continue;
      let answer = '';
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        const body = assistantTextOf(messages[i].data && messages[i].data.message);
        if (body) {
          answer = body;
          break;
        }
      }
      if (!answer) continue;

      const toolSlugs = [];
      const toolPages = [];
      const pageKeys = new Set();
      for (const event of events) {
        if (!event || event.type !== 'tool/call') continue;
        if (Number(event.data && event.data.turn) !== wanted) continue;
        let raw = '';
        try {
          raw = JSON.stringify(event.data);
        } catch {
          continue;
        }
        for (const match of raw.matchAll(/"slug"\s*:\s*"([^"]+)"/g)) {
          const slug = match[1];
          if (slug && !toolSlugs.includes(slug)) toolSlugs.push(slug);
        }
        // 只有 kb_jump 且显式 recommend:true 的页才进列表：
        // kb_jump 是「让用户回看这一页」的信号，kb_get 是研究性阅读，
        // 读完发现无关的页不应被带进列表。
        const name = String((event.data && event.data.name) || '');
        if (!/(?:^|__)kb_jump$/.test(name)) continue;
        let args = event.data && event.data.arguments;
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args);
          } catch {
            args = null;
          }
        }
        if (!args || typeof args !== 'object') continue;
        if (args.recommend !== true) continue;
        const slug = typeof args.slug === 'string' ? args.slug : '';
        if (!slug) continue;
        const book = Number(args.page);
        const pdfPage = Number(args.pdf_page);
        const addPage = (value, key) => {
          if (!Number.isInteger(value) || value <= 0) return;
          const dedupe = `${slug}|${key}:${value}`;
          if (pageKeys.has(dedupe)) return;
          pageKeys.add(dedupe);
          toolPages.push({ slug, tool: name, [key]: value });
        };
        addPage(book, 'book_page');
        addPage(pdfPage, 'pdf_page');
      }
      return { answer, toolSlugs, toolPages };
    }
    return { answer: '', toolSlugs: [] };
  }

  /** 只要正文：scan 之外的调用方用。 */
  async function turnAnswer(sessionId, turn) {
    return (await turnEvents(sessionId, turn)).answer;
  }

  /** 每 (store, collection) 缓存 30s 的 slug → 文档索引。 */
  async function documentIndex(health) {
    const map = new Map();
    const stores = Array.isArray(health && health.stores) ? health.stores : [];
    for (const store of stores) {
      const storeId = String((store && (store.store_id || store.id)) || '');
      if (!storeId) continue;
      const collections = Array.isArray(store.collections) ? store.collections : [];
      for (const collection of collections) {
        const collectionId = String((collection && (collection.collection_id || collection.id || collection.name)) || '');
        if (!collectionId) continue;
        const key = `${storeId}\u0000${collectionId}`;
        const hit = docsCache.get(key);
        let docs;
        if (hit && Date.now() - hit.at < DOCS_CACHE_MS) {
          docs = hit.docs;
        } else {
          const payload = await daemonRead(
            `/collections/${encodeURIComponent(collectionId)}/docs?store=${encodeURIComponent(storeId)}`
          );
          docs = payload && Array.isArray(payload.docs) ? payload.docs : [];
          docsCache.set(key, { at: Date.now(), docs });
          if (docsCache.size > 128) docsCache.delete(docsCache.keys().next().value);
        }
        for (const doc of docs) {
          const slug = String((doc && doc.slug) || '').trim();
          const docId = String((doc && doc.doc_id) || '').trim();
          if (!slug || !docId) continue;
          const normalized = {
            doc_id: docId,
            slug,
            title: doc.title || slug,
            collection: (collection && collection.name) || collectionId,
            collection_id: collectionId,
            store: storeId
          };
          const previous = map.get(slug);
          if (!previous) {
            map.set(slug, normalized);
          } else if (previous.doc_id !== docId || previous.collection_id !== collectionId) {
            const matches = [...(previous.matches || [previous]), normalized];
            map.set(slug, { ...previous, doc_id: '', ambiguous_slug: true, matches });
          }
        }
      }
    }
    return map;
  }

  /** 拼 pdfinfo 地址：store/collection 让 daemon 在重名 doc_id 里也能定位。 */
  function pdfInfoPath(doc, extra) {
    const params = new URLSearchParams();
    if (doc.store) params.set('store', doc.store);
    if (doc.collection_id) params.set('collection', doc.collection_id);
    if (extra) {
      for (const [key, value] of Object.entries(extra)) params.set(key, String(value));
    }
    const query = params.toString();
    return `/docs/${encodeURIComponent(doc.doc_id)}/pdfinfo${query ? `?${query}` : ''}`;
  }

  /**
   * 注入给 resolveMentions 的 pdfinfo：
   *   page=书页  → daemon 返回 PDF 映射；
   *   pdfPage=PDF 页 → 宿主反推书页，再用 page=书页 复核一次。
   */
  function makePdfInfo(docsBySlug) {
    return async function pdfInfo(slug, options = {}) {
      const doc = docsBySlug.get(slug);
      if (!doc || doc.ambiguous_slug) return null;
      const page = positivePage(options.page);
      const pdfPage = positivePage(options.pdfPage);
      const key = `${doc.doc_id}|${page || ''}|${pdfPage || ''}`;
      const hit = pdfCache.get(key);
      if (hit && Date.now() - hit.at < PDF_INFO_CACHE_MS) return hit.value;

      const base = await daemonRead(pdfInfoPath(doc));
      if (!base) return null;

      let value;
      if (page) {
        const info = await daemonRead(pdfInfoPath(doc, { page }));
        value = {
          ...base,
          ...(info || {}),
          book_page: page,
          pdf_page: positivePage(info && info.pdf_page)
        };
        if (!info) return value;
      } else if (pdfPage) {
        const book = reverseBookPage(base, pdfPage);
        if (book) {
          const info = await daemonRead(pdfInfoPath(doc, { page: book }));
          if (info && positivePage(info.pdf_page) === pdfPage) {
            value = { ...base, ...info, book_page: book, pdf_page: pdfPage };
          } else {
            value = { ...base, book_page: null, pdf_page: pdfPage };
          }
        } else {
          value = { ...base, book_page: null, pdf_page: pdfPage };
        }
      } else {
        value = base;
      }

      pdfCache.set(key, { at: Date.now(), value });
      if (pdfCache.size > 128) pdfCache.delete(pdfCache.keys().next().value);
      return value;
    };
  }

  /** 扫一轮：关闭/无正文/未变/daemon 掉线都返回 200 的空结果。 */
  async function recordJump({ sessionId, turn, doc, bookPage, pdfPage, anchor }) {
    const sid = String(sessionId || '');
    const number = Number(turn);
    if (!sid || !Number.isInteger(number) || number <= 0 || !jumps.settings(sid).enabled) return false;
    const entry = jumps.read(sid);
    const previous = entry.turns[String(number)] || { jumps: [], answer_sig: '', scanned_at: 0 };
    const key = `${doc.doc_id}|b:${bookPage}`;
    const jump = {
      doc_id: String(doc.doc_id || ''), slug: String(doc.slug || ''),
      title: String(doc.title || doc.slug || ''), collection: String(doc.collection || ''),
      book_page: Number(bookPage), pdf_page: Number(pdfPage) || null,
      anchor: anchor ? String(anchor) : null, quote: 'kb_jump 工具核对并推荐',
      confidence: 'verified', at: Date.now()
    };
    const list = previous.jumps.filter((item) => `${item.doc_id}|b:${item.book_page}` !== key);
    list.push(jump);
    jumps.write(sid, {
      ...entry,
      turns: { ...entry.turns, [number]: { ...previous, jumps: list.slice(0, 8), scanned_at: Date.now() } }
    });
    stateCache.clear();
    return true;
  }

  async function scanTurn(sessionId, turn, force) {
    const key = `${sessionId}|${turn}`;
    const running = inflightScans.get(key);
    if (running) return running;

    const task = (async () => {
      const entry = jumps.read(sessionId);
      const clearPrevious = () => {
        if (!entry.turns[String(turn)]) return false;
        const turns = { ...entry.turns };
        delete turns[String(turn)];
        jumps.write(sessionId, { ...entry, turns });
        return true;
      };
      if (!entry.enabled) {
        return { turn, enabled: false, jumps: [], skipped: [{ reason: 'disabled' }], scanned_at: null, cached: false, written: false };
      }
      const found = await turnEvents(sessionId, turn);
      if (!found.answer) {
        const written = clearPrevious();
        return { turn, enabled: true, jumps: [], skipped: [{ reason: 'no-answer' }], scanned_at: null, cached: false, written };
      }
      const answerSig = answerSignature(found.answer);
      const previous = entry.turns[String(turn)];
      if (!force && previous && previous.answer_sig === answerSig) {
        return {
          turn,
          enabled: true,
          jumps: previous.jumps,
          skipped: [],
          scanned_at: previous.scanned_at,
          cached: true,
          written: false
        };
      }
      const mentions = extractMentions(found.answer);
      for (const item of found.toolPages || []) {
        const where = item.book_page ? ` 书 p.${item.book_page}` : ` PDF p.${item.pdf_page}`;
        mentions.push({
          slug: item.slug,
          book_page: item.book_page,
          pdf_page: item.pdf_page,
          quote: `工具核对：${item.tool} ${item.slug}${where}`,
          recommended: true,
          source: 'tool'
        });
      }
      if (!mentions.some((mention) => mention.recommended !== false)) {
        const written = clearPrevious();
        return { turn, enabled: true, jumps: [], skipped: [], scanned_at: null, cached: false, written };
      }
      const health = await daemonHealth();
      if (!health) {
        return { turn, enabled: true, jumps: [], skipped: [{ reason: 'daemon-down' }], scanned_at: null, cached: false, written: false };
      }
      const docsBySlug = await documentIndex(health);
      const resolved = await resolveMentions(mentions, {
        docsBySlug,
        toolSlugs: found.toolSlugs,
        pdfInfo: makePdfInfo(docsBySlug)
      });
      const scannedAt = Date.now();
      let written = false;
      if (resolved.jumps.length || previous) {
        jumps.write(sessionId, {
          ...entry,
          turns: {
            ...(resolved.jumps.length ? entry.turns : Object.fromEntries(Object.entries(entry.turns).filter(([key]) => key !== String(turn)))),
            ...(resolved.jumps.length ? { [turn]: { jumps: resolved.jumps, answer_sig: answerSig, scanned_at: scannedAt } } : {})
          }
        });
        written = true;
      }
      return {
        turn,
        enabled: true,
        jumps: resolved.jumps,
        skipped: resolved.skipped,
        scanned_at: scannedAt,
        cached: false,
        written
      };
    })().finally(() => inflightScans.delete(key));

    inflightScans.set(key, task);
    return task;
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

      // ---- 学习会话（续学）----
      // GET /learning/state：解析当前会话/工作区的学习线；多候选只回 needs_choice。
      if (sub === '/learning/state' || sub === '/learning/state/') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET');
          return sendJson(res, 405, fail('method', '只允许 GET'));
        }
        if (!learning) return sendJson(res, 503, fail('unavailable', '学习会话层不可用'));
        const sessionId = safeSessionSegment(url.searchParams.get('session_id') || '');
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session_id 不合法'));
        try {
          const data = await learning.inspect({
            sessionId,
            workspaceId: url.searchParams.get('workspace_id') || '',
            store: url.searchParams.get('store') || ''
          });
          return sendJson(res, 200, { ok: true, data: { session_id: sessionId, ...data } });
        } catch (err) {
          if (err instanceof HttpError) return sendJson(res, err.status, fail(err.code, err.message));
          throw err;
        }
      }

      // POST /learning/bind：显式把会话绑到一条学习线（持久化，供新会话/工作区续学）。
      if (sub === '/learning/bind' || sub === '/learning/bind/') {
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST');
          return sendJson(res, 405, fail('method', '只允许 POST'));
        }
        if (!learning) return sendJson(res, 503, fail('unavailable', '学习会话层不可用'));
        const body = parseJson(await readBody(req)) || {};
        const sessionId = safeSessionSegment(body.session_id || '');
        const lineId = typeof body.line_id === 'string' ? body.line_id.trim() : '';
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session_id 不合法'));
        if (!lineId) return sendJson(res, 400, fail('bad_request', 'line_id 不能为空'));
        try {
          const data = await learning.bind({
            sessionId,
            lineId,
            workspaceId: body.workspace_id || '',
            store: body.store || ''
          });
          if (data.status === 'not_found') {
            return sendJson(res, 404, fail('not_found', `学习线不存在：${lineId}`));
          }
          return sendJson(res, 200, { ok: true, data: { session_id: sessionId, ...data } });
        } catch (err) {
          if (err instanceof HttpError) return sendJson(res, err.status, fail(err.code, err.message));
          throw err;
        }
      }

      // 解除会话绑定：宿主写「解绑墓碑」，该会话不再自动续学；
      // 工作区最近学习线历史保留，同工作区的新会话仍可续学（daemon 无 unbind 接口）。
      if (sub === '/learning/unbind' || sub === '/learning/unbind/') {
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST');
          return sendJson(res, 405, fail('method', '只允许 POST'));
        }
        if (!learning) return sendJson(res, 503, fail('unavailable', '学习会话层不可用'));
        const body = parseJson(await readBody(req)) || {};
        const sessionId = safeSessionSegment(body.session_id || '');
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session_id 不合法'));
        const data = await learning.unbind({ sessionId });
        return sendJson(res, 200, { ok: true, data: { session_id: sessionId, ...data } });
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

      // ---- 会话级资料库范围：GET 读、POST 改 ----
      // 状态条上的「知识库」下拉就是打这条：选「全部资料库」发 { mode:'all' }，
      // 选某一个库发 { mode:'one', store, collection, collection_name }。
      const scopeRoute = /^\/session\/([^/]+)\/scope\/?$/.exec(sub);
      if (scopeRoute) {
        const sessionId = safeSessionSegment(scopeRoute[1]);
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session id 不合法'));
        if (req.method === 'GET' || req.method === 'HEAD') {
          return sendJson(res, 200, { ok: true, data: { session_id: sessionId, scope: scopeOf(sessionId) } });
        }
        if (req.method !== 'POST') {
          res.setHeader('allow', 'GET, POST');
          return sendJson(res, 405, fail('method', '仅支持 GET / POST'));
        }
        if (!scope || typeof scope.write !== 'function') {
          return sendJson(res, 503, fail('unavailable', '资料库范围存储不可用'));
        }
        let body;
        try {
          body = parseJson(await readBody(req));
        } catch {
          return sendJson(res, 400, fail('bad_request', '请求体不是合法 JSON'));
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, fail('bad_request', '请求体必须是 JSON 对象'));
        }
        if (body.mode !== 'all' && body.mode !== 'one') {
          return sendJson(res, 400, fail('bad_request', 'mode 只能是 all 或 one'));
        }
        try {
          const written = scope.write(sessionId, {
            mode: body.mode === 'one' ? 'one' : 'all',
            store: typeof body.store === 'string' ? body.store : '',
            collection: typeof body.collection === 'string' ? body.collection : '',
            collection_name: typeof body.collection_name === 'string' ? body.collection_name : ''
          });
          // 换了库，之前那份聚合里的 line/notes 就不对了：整份缓存清掉最省事。
          stateCache.clear();
          return sendJson(res, 200, { ok: true, data: { session_id: sessionId, scope: written } });
        } catch (err) {
          return sendJson(res, 400, fail('bad_request', String(err && err.message ? err.message : err)));
        }
      }

      // ---- PDF 跳转：读取 / 扫描 / 开关 ----
      // 存储不依赖 daemon：daemon 掉线时 scan 只回 daemon-down，GET 仍能看历史。
      const jumpsScanRoute = /^\/session\/([^/]+)\/jumps\/scan\/?$/.exec(sub);
      if (jumpsScanRoute) {
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST');
          return sendJson(res, 405, fail('method', '只允许 POST'));
        }
        const sessionId = safeSessionSegment(jumpsScanRoute[1]);
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session id 不合法'));
        if (!jumps || typeof jumps.read !== 'function') {
          return sendJson(res, 503, fail('unavailable', '跳转存储不可用'));
        }
        let body;
        try {
          body = parseJson(await readBody(req));
        } catch {
          return sendJson(res, 400, fail('bad_request', '请求体不是合法 JSON'));
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return sendJson(res, 400, fail('bad_request', '请求体必须是 JSON 对象'));
        }
        const turn = positivePage(body.turn);
        if (!turn) return sendJson(res, 400, fail('bad_request', 'turn 必须是正整数'));
        const result = await scanTurn(sessionId, turn, body.force === true);
        if (result.written) stateCache.clear();
        const { written, ...data } = result;
        return sendJson(res, 200, { ok: true, data });
      }

      const jumpsSettingsRoute = /^\/session\/([^/]+)\/jumps\/settings\/?$/.exec(sub);
      if (jumpsSettingsRoute) {
        const sessionId = safeSessionSegment(jumpsSettingsRoute[1]);
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session id 不合法'));
        if (!jumps || typeof jumps.settings !== 'function') {
          return sendJson(res, 503, fail('unavailable', '跳转存储不可用'));
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
          return sendJson(res, 200, { ok: true, data: jumps.settings(sessionId) });
        }
        if (req.method !== 'POST') {
          res.setHeader('allow', 'GET, POST');
          return sendJson(res, 405, fail('method', '仅支持 GET / POST'));
        }
        let body;
        try {
          body = parseJson(await readBody(req));
        } catch {
          return sendJson(res, 400, fail('bad_request', '请求体不是合法 JSON'));
        }
        if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.enabled !== 'boolean') {
          return sendJson(res, 400, fail('bad_request', 'enabled 必须是布尔值'));
        }
        const data = jumps.setEnabled(sessionId, body.enabled);
        stateCache.clear();
        return sendJson(res, 200, { ok: true, data });
      }

      const jumpsRoute = /^\/session\/([^/]+)\/jumps\/?$/.exec(sub);
      if (jumpsRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET');
          return sendJson(res, 405, fail('method', '只允许 GET'));
        }
        const sessionId = safeSessionSegment(jumpsRoute[1]);
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session id 不合法'));
        if (!jumps || typeof jumps.read !== 'function') {
          return sendJson(res, 503, fail('unavailable', '跳转存储不可用'));
        }
        let entry;
        try {
          entry = jumps.read(sessionId);
        } catch (err) {
          log('session-jumps-read-failed', { message: String(err && err.message ? err.message : err) });
          entry = { enabled: true, updated: 0, turns: {} };
        }
        const rawTurn = url.searchParams.get('turn');
        const wantedTurn = rawTurn == null || rawTurn === '' ? null : positivePage(rawTurn);
        if (rawTurn != null && rawTurn !== '' && !wantedTurn) {
          return sendJson(res, 400, fail('bad_request', 'turn 必须是正整数'));
        }
        let remaining = 100;
        let total = 0;
        const turns = [];
        for (const row of jumps.list(sessionId)) {
          if (wantedTurn && row.turn !== wantedTurn) continue;
          if (!remaining) break;
          const visible = row.jumps.slice(0, remaining);
          remaining -= visible.length;
          total += visible.length;
          turns.push({ turn: row.turn, jumps: visible, scanned_at: row.scanned_at });
        }
        return sendJson(res, 200, {
          ok: true,
          data: { enabled: entry.enabled, total, updated: entry.updated, turns }
        });
      }

      // ---- 会话内搜索：按 scope 单库或跨库 ----
      const sessionSearchRoute = /^\/session\/([^/]+)\/search\/?$/.exec(sub);
      if (sessionSearchRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET');
          return sendJson(res, 405, fail('method', '只允许 GET'));
        }
        const sessionId = safeSessionSegment(sessionSearchRoute[1]);
        if (!sessionId) return sendJson(res, 400, fail('bad_request', 'session id 不合法'));
        const q = String(url.searchParams.get('q') || '').trim();
        const rawK = url.searchParams.get('k');
        const numK = rawK == null || rawK === '' ? NaN : Number(rawK);
        const k = Math.min(12, Math.max(1, Number.isFinite(numK) ? Math.floor(numK) : 8));
        const bound = scopeOf(sessionId);
        if (!q) return sendJson(res, 200, { ok: true, data: { results: [], degraded: [], scope: bound } });
        const health = await daemonHealth();
        if (!health) {
          return sendJson(res, 200, { ok: true, data: { results: [], degraded: ['daemon-down'], scope: bound } });
        }
        let data;
        try {
          const found = await searchScoped({
            health,
            store: bound.mode === 'one' ? bound.store : '',
            collection: bound.mode === 'one' ? bound.collection : '',
            crossAll: bound.mode !== 'one',
            q,
            k,
            target: url.searchParams.get('target') || '',
            mode: url.searchParams.get('mode') || '',
            line: url.searchParams.get('line') || '',
            debug: url.searchParams.get('debug') === '1',
            daemonRead
          });
          data = {
            results: found.results,
            degraded: found.degraded,
            scope: bound,
            // 跨库时按 collection / section 分别报告，便于 UI 与诊断；
            // 不改变 results/degraded 的既有语义。
            collections: found.collections,
            sections: found.sections,
            section_status: found.section_status,
            collection_errors: found.collection_errors
          };
        } catch (err) {
          log('session-search-failed', { message: String(err && err.message ? err.message : err) });
          data = { results: [], degraded: ['search-failed'], scope: bound };
        }
        return sendJson(res, 200, { ok: true, data });
      }

      // 会话笔记草稿收件箱：Host / MCP / 摘要接口的提案都先落这里；
      // 正式落库只能由用户在 UI 里点确认后走 /notes/commit。
      if ((sub === '/note-drafts' || sub === '/note-drafts/') && req.method === 'GET') {
        const sessionId = safeSessionSegment(url.searchParams.get('session_id') || '');
        if (!sessionId) return sendJson(res, 400, fail('bad_request', '缺少合法的 session_id'));
        const status = url.searchParams.get('status') || 'draft';
        const includeStaging = url.searchParams.get('include_staging') === '1';
        const limit = Number(url.searchParams.get('limit')) || 20;
        const drafts = noteDrafts.list({ sessionId, status, includeStaging, limit });
        const pending = status === 'committed' ? 0 : noteDrafts.list({ sessionId, status: 'draft', limit: 100 }).length;
        return sendJson(res, 200, { ok: true, data: { drafts, pending, counts: { pending } } });
      }
      if ((sub === '/note-drafts' || sub === '/note-drafts/') && req.method === 'POST') {
        const body = parseJson(await readBody(req)) || {};
        try {
          // 先验绑定再建草稿：否则会在收件箱里留下没有归属的垃圾草稿。
          if (!body.session_id || !body.message_id || !body.dedupe_key) {
            throw new DraftError('draft_binding_required', 'UI 草稿必须绑定 sessionId、messageId 与 dedupe_key');
          }
          const draft = noteDrafts.propose({
            sessionId: body.session_id,
            messageId: body.message_id,
            operation: 'create',
            payload: body.payload,
            dedupeKey: body.dedupe_key,
            origin: 'ui'
          });
          return sendJson(res, 200, { ok: true, data: draft });
        } catch (err) {
          if (err instanceof DraftError) return sendJson(res, err.status, fail(err.code, err.message));
          throw err;
        }
      }
      const draftRoute = /^\/note-drafts\/([^/]+)\/?$/.exec(sub);
      if (draftRoute && (req.method === 'GET' || req.method === 'HEAD')) {
        const sessionId = safeSessionSegment(url.searchParams.get('session_id') || '');
        try {
          const draft = noteDrafts.get(draftRoute[1]);
          if (sessionId && draft.session_id !== sessionId) {
            return sendJson(res, 404, fail('draft_not_found', '草稿不存在或已过期'));
          }
          return sendJson(res, 200, { ok: true, data: draft });
        } catch (err) {
          if (err instanceof DraftError) return sendJson(res, err.status, fail(err.code, err.message));
          throw err;
        }
      }
      if (draftRoute && req.method === 'POST') {
        const body = parseJson(await readBody(req)) || {};
        try {
          const draft = noteDrafts.revise({ ...body, draftId: draftRoute[1] });
          return sendJson(res, 200, { ok: true, data: draft });
        } catch (err) {
          if (err instanceof DraftError) return sendJson(res, err.status, fail(err.code, err.message));
          throw err;
        }
      }
      if ((sub === '/notes/commit' || sub === '/notes/commit/') && req.method === 'POST') {
        const body = parseJson(await readBody(req)) || {};
        let committing = false;
        let draft = null;
        try {
          draft = noteDrafts.beginCommit(body);
          const done = () => sendJson(res, 200, {
            ok: true,
            data: {
              ...(draft.result || {}),
              draft_id: draft.draft_id,
              draft_hash: draft.draft_hash,
              ui_confirmed: true,
              receipt: draft.receipt || null
            }
          });
          if (draft.status === 'committed') return done();
          committing = true;
          if (!draft.dedupe_key) throw new DraftError('dedupe_required', '正式保存必须有 dedupe_key');
          const outcome = await applyDraftProposal(draft);
          const receipt = {
            draft_id: draft.draft_id,
            draft_hash: draft.draft_hash,
            operation: draft.operation,
            origin: draft.origin,
            source: draft.source || 'host',
            note_id: outcome.result.note_id || draft.note_id || null,
            ui_confirmed: true,
            committed_at: new Date().toISOString()
          };
          const committed = noteDrafts.markCommitted(draft.draft_id, outcome.result, receipt);
          stateCache.clear();
          // 用户正式确认笔记后才算「实际证据」：记录一次学习训练事件（异步旁路，
          // 失败只记日志，绝不影响笔记保存结果）。删除/修改不产生新笔记，不触发。
          if (learning && outcome.noteCreated) {
            Promise.resolve()
              .then(() => learning.noteCommitted({ sessionId: draft.session_id, note: outcome.result, sources: outcome.sources }))
              .catch((err) => log('learning-note-commit-failed', { message: String(err && err.message ? err.message : err) }));
          }
          return sendJson(res, 200, {
            ok: true,
            data: {
              ...outcome.result,
              draft_id: committed.draft_id,
              draft_hash: committed.draft_hash,
              ui_confirmed: true,
              receipt
            }
          });
        } catch (err) {
          if (committing && draft) {
            try { noteDrafts.releaseCommit(draft.draft_id); } catch { /* 已提交或已过期 */ }
          }
          if (err instanceof DraftError) return sendJson(res, err.status, fail(err.code, err.message));
          throw err;
        }
      }

      // 笔记摘要：生成可编辑草稿，只有后续 /notes/commit 才正式落库。
      const summaryRoute = /^\/session\/([^/]+)\/message\/([^/]+)\/summary\/?$/.exec(sub);
      if (summaryRoute) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET');
          return sendJson(res, 405, fail('method', '只允许 GET'));
        }
        const sessionId = safeSessionSegment(summaryRoute[1]);
        const messageId = safeSessionSegment(summaryRoute[2]);
        if (!sessionId || !messageId) {
          return sendJson(res, 400, fail('bad_request', 'session id 或 message id 不合法'));
        }
        let message = null;
        try {
          message = await findMessage(sessionId, messageId);
        } catch (err) {
          log('session-message-failed', { message: String(err && err.message ? err.message : err) });
        }
        if (!message) return sendJson(res, 404, fail('not_found', '找不到这条消息'));
        const summary = summarizeMessage(message.text, { at: message.at });
        const dedupeKey = `msg-${crypto.createHash('sha256').update(`${sessionId}|${messageId}`).digest('hex').slice(0, 24)}`;
        const draft = noteDrafts.propose({
          sessionId,
          messageId,
          operation: 'create',
          origin: 'summary',
          dedupeKey,
          payload: {
            title: summary.title,
            body: summary.body,
            type: summary.type,
            tags: summary.tags,
            sources: summary.citations.map((cite) => cite.page ? `${cite.slug}#p${cite.page}` : cite.slug),
            status: 'active'
          }
        });
        return sendJson(res, 200, {
          ok: true,
          data: { ...summary, ...draft, session_id: sessionId, message_id: messageId, at: message.at || null, draft_status: 'draft' }
        });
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

      // 取消批次时连阶段会话一起停：daemon 只停 worker 子进程，阶段 1 的
      // agent 还在改代码；不 cancel 会话等于留了个后台编辑者。
      const ocrCancel = /^\/ocr\/batches\/([^/]+)\/cancel\/?$/.exec(sub);
      if (ocrCancel && req.method === 'POST') {
        try {
          const batch = await callDaemon('GET', `/ocr/batches/${encodeURIComponent(ocrCancel[1])}`);
          const controller = hostService('sessionController');
          const ids = [batch && batch.stage1_session_id, batch && batch.stage2_session_id];
          for (const sessionId of ids) {
            if (sessionId && controller && typeof controller.cancel === 'function') {
              try {
                await controller.cancel({ sessionId });
              } catch (err) {
                log('ocr-cancel-session-failed', { sessionId, message: String(err && err.message ? err.message : err) });
              }
            }
          }
        } catch (err) {
          log('ocr-cancel-lookup-failed', { batchId: ocrCancel[1], message: String(err && err.message ? err.message : err) });
        }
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
    healKey,
    dispose,
    callDaemon,
    recordJump,
    setAgentActivity: (next) => {
      agentActivity = next || null;
    },
    setLearning: (next) => {
      learning = next || null;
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

/** 正整数页号/轮次，非法返回 null。 */
function positivePage(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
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

/**
 * 与 messageInLog 同样的多帧切法，但把每一帧都解开：扫描一轮需要该轮所有事件
 * （assistant 正文 + tool/call 的 slug），不能只读到命中的那一条就停。
 */
function eventsInLog(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return [];
  if (typeof zlib.zstdDecompressSync !== 'function') {
    return parseLogLines(buffer.toString('utf8'));
  }
  const offsets = [];
  let at = buffer.indexOf(ZSTD_MAGIC, 0);
  while (at >= 0) {
    offsets.push(at);
    at = buffer.indexOf(ZSTD_MAGIC, at + 4);
  }
  if (!offsets.length) return parseLogLines(buffer.toString('utf8')); // 未压缩的 jsonl
  const events = [];
  for (let i = 0; i < offsets.length; i += 1) {
    const frame = buffer.subarray(offsets[i], i + 1 < offsets.length ? offsets[i + 1] : buffer.length);
    let chunk;
    try {
      chunk = zlib.zstdDecompressSync(frame);
    } catch {
      continue; // 坏帧（多半是正在写的那一帧）跳过
    }
    events.push(...parseLogLines(chunk.toString('utf8')));
  }
  return events;
}

/** 扫 SESSIONS_DIR 找这个会话的日志，把所有事件读出来（不按 messageId 过滤）。 */
async function readSessionLogEvents(sessionId) {
  if (!isSafePathSegment(sessionId)) return [];
  let workspaces;
  try {
    workspaces = await readdir(SESSIONS_DIR);
  } catch {
    return [];
  }
  for (const workspace of workspaces) {
    if (!isSafePathSegment(workspace)) continue;
    const dir = path.join(SESSIONS_DIR, workspace, sessionId);
    for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl']) {
      let buffer;
      try {
        buffer = await readFile(path.join(dir, name));
      } catch {
        continue;
      }
      const events = eventsInLog(buffer);
      if (events.length) return events;
    }
  }
  return [];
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
