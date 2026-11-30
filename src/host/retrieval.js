// @ts-check
/**
 * 知识管家宿主层：会话内搜索的跨库合并。
 *
 * 与工具层 kb_search 的合并口径保持一致：跨库时逐 collection 检索，命中补上
 * collection 展示名，按 score 降序截断；任何一库失败都要在 degraded 里留痕。
 * 这里不直接拿 daemon 的详细错误（daemonRead 只返回 data 或 null），所以
 * 单库失败统一记为 partial_errors，具体原因写进 errors 供日志/排查使用。
 */

function text(value) {
  return value == null ? '' : String(value);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function unique(values) {
  const out = [];
  const seen = new Set();
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/** health.stores 里挑一个 store id。 */
function storeIdOf(store) {
  return text(store && (store.store_id || store.id || store.name));
}

/** 默认 store：显式给的 > health.default_store > 第一个。 */
function pickStore(health, store) {
  const stores = Array.isArray(health && health.stores) ? health.stores : [];
  const wanted = text(store);
  if (wanted) {
    const found = stores.find((item) => storeIdOf(item) === wanted || text(item && item.name) === wanted);
    if (found) return storeIdOf(found);
    if (stores.length) return wanted;
  }
  const preferred = text(health && health.default_store);
  if (preferred) {
    const found = stores.find((item) => storeIdOf(item) === preferred || text(item && item.name) === preferred);
    if (found) return storeIdOf(found);
  }
  return stores.length ? storeIdOf(stores[0]) : wanted;
}

/** 从 store 的 collections 里取 {id, name}。 */
function collectionRows(store) {
  const rows = Array.isArray(store && store.collections) ? store.collections : [];
  return rows
    .map((row) => ({
      id: text(row && (row.collection_id || row.id || row.name)),
      name: text(row && (row.name || row.collection_id || row.id))
    }))
    .filter((row) => row.id);
}

/**
 * 在会话 scope 内检索。
 *
 * @param {{
 *   health: object,
 *   store?: string|null,
 *   collection?: string|null,
 *   crossAll?: boolean,
 *   q: string,
 *   k?: number,
 *   target?: string,
 *   mode?: string,
 *   line?: string,
 *   debug?: boolean,
 *   daemonRead: (apiPath: string) => Promise<object|null>
 * }} input
 * @returns {Promise<{results: Array<object>, degraded: string[], errors: Array<object>}>}
 */
export async function searchScoped(input = {}) {
  const health = input.health || {};
  const q = text(input.q);
  const rawK = input.k;
  const numK = rawK == null || rawK === '' ? NaN : Number(rawK);
  const k = Math.min(12, Math.max(1, Number.isFinite(numK) ? Math.floor(numK) : 8));
  const daemonRead = typeof input.daemonRead === 'function' ? input.daemonRead : null;

  if (!q || !daemonRead) return { results: [], degraded: [], errors: [] };

  const params = new URLSearchParams({ q, k: String(k) });
  for (const key of ['store', 'target', 'mode', 'line']) {
    const value = text(input[key]);
    if (value) params.set(key, value);
  }
  if (input.debug) params.set('debug', '1');

  const storeId = pickStore(health, input.store);
  const stores = Array.isArray(health.stores) ? health.stores : [];
  const storeRow = stores.find((item) => storeIdOf(item) === storeId) || null;
  const used = new Set();
  const degraded = new Set();
  const errors = [];
  const results = [];

  const searchOne = async (collectionId, displayName) => {
    if (!collectionId || used.has(collectionId)) return;
    used.add(collectionId);
    const query = new URLSearchParams(params);
    query.set('store', storeId);
    const payload = await daemonRead(`/collections/${encodeURIComponent(collectionId)}/search?${query.toString()}`);
    if (!payload || typeof payload !== 'object') {
      errors.push({ collection: displayName || collectionId, message: 'search-failed' });
      return;
    }
    for (const flag of Array.isArray(payload.degraded) ? payload.degraded : []) {
      if (flag) degraded.add(text(flag));
    }
    const hits = Array.isArray(payload.results) ? payload.results : [];
    for (const hit of hits) {
      if (!hit || typeof hit !== 'object') continue;
      results.push({ ...hit, collection: displayName || collectionId });
    }
  };

  if (input.crossAll) {
    const payload = storeId ? await daemonRead(`/stores/${encodeURIComponent(storeId)}/collections`) : null;
    const rows = Array.isArray(payload && payload.collections)
      ? payload.collections.map((row) => ({
          id: text(row && (row.collection_id || row.id || row.name)),
          name: text(row && (row.name || row.collection_id || row.id))
        }))
      : collectionRows(storeRow);

    for (const row of rows) {
      if (row.id) await searchOne(row.id, row.name || row.id);
    }
  } else if (input.collection) {
    const collectionId = text(input.collection);
    const row = collectionRows(storeRow).find((item) => item.id === collectionId || item.name === collectionId);
    await searchOne(collectionId, row ? row.name : collectionId);
  }

  results.sort((a, b) => num(b.score) - num(a.score));
  if (errors.length) degraded.add('partial_errors');

  return {
    results: results.slice(0, k),
    degraded: unique([...degraded]),
    errors
  };
}
