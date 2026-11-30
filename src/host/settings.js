/**
 * 插件自己的设置（agent 集成开关等），落在 <runtime>/settings.json。
 *
 * 不写 profile 的 cordis.patch.yml：那是 DSH 的配置真源，改它容易和用户在
 * 界面上的操作打架；这里只存「知识管家自己的偏好」，坏了删掉即可恢复默认。
 */
import fs from 'node:fs';
import path from 'node:path';

const FILE = 'settings.json';

export const DEFAULTS = {
  /** 是否把知识库能力挂给所有 agent（系统提示 + 4 个宿主工具）。 */
  agentTools: true,
  /** 是否在系统提示里注入「何时该去查库」的引导。 */
  agentPrompt: true,
  /** 新对话默认带上知识管家（跟随 agentTools）。 */
  agentAutoAttach: true,
  /** 笔记建议：agent 认为值得沉淀时调用 kb_note_save 的提示强度。 */
  noteSuggest: true,
  /** 面 A：对话页 composer 下方的知识管家状态条。 */
  dockBar: true,
  /** 面 B：每条 assistant 消息旁的「存为笔记」按钮。 */
  saveAction: true,
  /** 面 C：turn 尾的「要不要存成笔记」建议条。 */
  turnSuggest: true,
  /** OCR 两阶段：是否允许插件自动开 harness 会话。关掉则只建批次、等人手动开。 */
  ocrAgent: true,
  /** 阶段会话用哪个 agent preset；`ocr` 需要在 profile 里装了同名 preset。 */
  ocrPreset: 'standard',
  /** 阶段 2 用哪个 preset；默认 ocr-review（没有 bash/网络/插件安装）。 */
  ocrStage2Preset: 'ocr-review',
  /** 新会话建好后，客户端是否自动切到该会话。 */
  ocrAutoOpen: true,
  /** 阶段 1 是否允许改 server/ocr/** 与 tests/ocr_core.py（关掉则只读跑测试）。 */
  ocrAllowCodeEdit: true,
  /** 阶段会话是否默认开启 Agent Teams 协作（团队任务板 + 子代理）。 */
  ocrTeam: true,
  /** 阶段 1 验收门里 tests/ocr_core.py 的超时（秒）。 */
  ocrTestTimeoutS: 1800,
  /** 阶段 1 会话最长存活（秒），超时取消。 */
  ocrStage1TimeoutS: 3600,
  /** 阶段 2 会话最长存活（秒），超时取消。 */
  ocrStage2TimeoutS: 7200,
};

const ENUMS = {
  ocrPreset: ['standard', 'ocr'],
  ocrStage2Preset: ['ocr-review', 'standard'],
};

const RANGES = {
  ocrTestTimeoutS: [60, 3600],
  ocrStage1TimeoutS: [300, 14400],
  ocrStage2TimeoutS: [300, 21600],
};

/**
 * 把任意输入投影成该键的合法值。旧 settings.json 只有布尔键，新键缺失时
 * 回默认值；手改脏了（字符串当数字、preset 拼错）也回默认值，不抛错。
 */
function project(key, value) {
  const fallback = DEFAULTS[key];
  if (typeof fallback === 'boolean') {
    return typeof value === 'boolean' ? value : fallback;
  }
  if (typeof fallback === 'string') {
    const allowed = ENUMS[key];
    return allowed && allowed.includes(value) ? value : fallback;
  }
  if (typeof fallback === 'number') {
    const number = Number(value);
    if (!Number.isFinite(number) || !Number.isInteger(number)) return fallback;
    const range = RANGES[key];
    if (!range) return number;
    return number >= range[0] && number <= range[1] ? number : fallback;
  }
  return fallback;
}

/**
 * 白名单：POST /settings 只认这几个键，GET /settings 也只回这几个键。
 * 从 DEFAULTS 派生，避免「加默认值忘了加白名单」这种两处不同步。
 */
export const SETTING_KEYS = Object.keys(DEFAULTS);

export function createSettings(runtimeDir, log = () => {}) {
  const file = path.join(runtimeDir, FILE);
  let cache = null;
  let cacheSignature = null;

  /** 文件身份：mtime + size。外部手改/另一个进程写入后必须失效（P1-H6）。 */
  function signature() {
    try {
      const st = fs.statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch (err) {
      if (err && err.code === 'ENOENT') return 'missing';
      return `error:${err && err.code ? err.code : 'unknown'}`;
    }
  }

  function read() {
    const sig = signature();
    if (cache && cacheSignature === sig) return cache;
    let data = {};
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') data = parsed;
    } catch (err) {
      if (err && err.code !== 'ENOENT') log('settings-read-failed', { message: String(err.message || err) });
    }
    // 只投影白名单里的键：settings.json 可能是旧版本写的（少键），
    // 也可能被手改脏了（多键/类型不对），这两种都不该泄漏到面板与 /session/state。
    cache = {};
    for (const key of SETTING_KEYS) {
      cache[key] = project(key, data[key]);
    }
    cacheSignature = sig;
    return cache;
  }

  function write(patch) {
    const current = read();
    const next = {};
    for (const key of SETTING_KEYS) {
      next[key] = key in (patch || {}) ? project(key, patch[key]) : current[key];
    }
    try {
      fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      log('settings-write-failed', { message: String(err.message || err) });
      throw err;
    }
    cache = next;
    cacheSignature = signature();
    return next;
  }

  return { read, write, file };
}
