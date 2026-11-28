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
};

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
    // 只投影白名单里的布尔值：settings.json 可能是旧版本写的（少键），
    // 也可能被手改脏了（多键/非布尔），这两种都不该泄漏到面板与 /session/state。
    cache = {};
    for (const key of SETTING_KEYS) {
      cache[key] = typeof data[key] === 'boolean' ? data[key] : DEFAULTS[key];
    }
    cacheSignature = sig;
    return cache;
  }

  function write(patch) {
    const next = { ...read(), ...(patch || {}) };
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
