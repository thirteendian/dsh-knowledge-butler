/**
 * 会话级「资料库作用域」：<runtime>/session-scope.json
 *
 * 用户在对话页的状态条里选「全部资料库」或某一个库，选择**跟着会话走**：
 * 同一个会话里 agent 调 kb_* 工具时，范围由这份记录决定，不由模型自己猜。
 *
 *   mode: 'all' → 可以访问全部资料库（kb_search 默认跨库合并）
 *   mode: 'one' → 只能访问 store/collection 指定的那一个库
 *
 * 为什么不放 daemon：daemon 是「资料与笔记的唯一写者」，它不认识 DSH 的会话；
 * 这份选择是宿主侧的 UI 状态，跟着 DSH 进程走才合理。坏掉删文件即可恢复默认（全部）。
 */
import fs from 'node:fs';
import path from 'node:path';

const FILE = 'session-scope.json';
/** 长期运行的宿主进程里别无限长：超过就按 updated_at 淘汰最旧的。 */
const MAX_SESSIONS = 200;
export const SCOPE_MODES = ['all', 'one'];

/** 默认作用域（没有选择 = 全部资料库，保持与加这个功能之前一致的行为）。 */
export function defaultScope() {
  return { mode: 'all', store: null, collection: null, collection_name: null, updated_at: null };
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 把磁盘上的一条记录规整成对外契约；不合法就当没选过。 */
function normalize(entry) {
  if (!entry || typeof entry !== 'object') return defaultScope();
  if (entry.mode !== 'one') return defaultScope();
  const collection = text(entry.collection);
  if (!collection) return defaultScope();
  return {
    mode: 'one',
    store: text(entry.store) || null,
    collection,
    collection_name: text(entry.collection_name) || collection,
    updated_at: typeof entry.updated_at === 'string' ? entry.updated_at : null,
  };
}

export function createScope(runtimeDir, log = () => {}) {
  const file = path.join(runtimeDir, FILE);
  let cache = null;
  let cacheSignature = null;

  /** 文件身份：mtime + size。外部手改或另一个进程写入后必须失效（同 settings.js）。 */
  function signature() {
    try {
      const st = fs.statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch (err) {
      if (err && err.code === 'ENOENT') return 'missing';
      return `error:${err && err.code ? err.code : 'unknown'}`;
    }
  }

  function load() {
    const sig = signature();
    if (cache && cacheSignature === sig) return cache;
    let data = {};
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) data = parsed;
    } catch (err) {
      if (err && err.code !== 'ENOENT') log('scope-read-failed', { message: String(err.message || err) });
    }
    cache = data;
    cacheSignature = sig;
    return cache;
  }

  function persist(next) {
    try {
      fs.mkdirSync(runtimeDir, { recursive: true, mode: 0o700 });
      const tmp = `${file}.tmp-${process.pid}`;
      fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch (err) {
      log('scope-write-failed', { message: String(err.message || err) });
      throw err;
    }
    cache = next;
    cacheSignature = signature();
  }

  /** 读某个会话的作用域；没选过或记录坏了都回「全部资料库」。 */
  function read(sessionId) {
    const sid = text(sessionId);
    if (!sid) return defaultScope();
    try {
      const all = load();
      return normalize(all[sid]);
    } catch (err) {
      log('scope-read-failed', { message: String(err.message || err) });
      return defaultScope();
    }
  }

  /**
   * 写某个会话的作用域。
   * @param {string} sessionId
   * @param {{mode?: 'all'|'one', store?: string, collection?: string, collection_name?: string}} patch
   */
  function write(sessionId, patch) {
    const sid = text(sessionId);
    if (!sid) throw new Error('session id 不能为空');
    const input = patch && typeof patch === 'object' ? patch : {};
    const mode = input.mode === 'one' ? 'one' : 'all';
    let entry;
    if (mode === 'all') {
      entry = { ...defaultScope(), updated_at: new Date().toISOString() };
    } else {
      const collection = text(input.collection);
      if (!collection) throw new Error('选择单个资料库时必须给 collection');
      entry = {
        mode: 'one',
        store: text(input.store) || null,
        collection,
        collection_name: text(input.collection_name) || collection,
        updated_at: new Date().toISOString(),
      };
    }
    const all = { ...load() };
    all[sid] = entry;
    const ids = Object.keys(all);
    if (ids.length > MAX_SESSIONS) {
      ids
        .sort((a, b) => String(all[a] && all[a].updated_at).localeCompare(String(all[b] && all[b].updated_at)))
        .slice(0, ids.length - MAX_SESSIONS)
        .forEach((id) => delete all[id]);
    }
    persist(all);
    return normalize(entry);
  }

  /** 全部会话的作用域（设置页/排查用）。 */
  function list() {
    const all = load();
    const out = {};
    for (const id of Object.keys(all)) out[id] = normalize(all[id]);
    return out;
  }

  /** 清掉一个会话（或全部）的选择，回到默认。 */
  function clear(sessionId) {
    if (sessionId === undefined) {
      persist({});
      return;
    }
    const sid = text(sessionId);
    if (!sid) return;
    const all = { ...load() };
    if (!(sid in all)) return;
    delete all[sid];
    persist(all);
  }

  return { read, write, list, clear, file };
}
