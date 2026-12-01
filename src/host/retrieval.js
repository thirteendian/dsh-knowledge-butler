// @ts-check
/**
 * 知识管家宿主层：会话内搜索的跨库合并。
 *
 * 跨库合并只做「按库内名次」的融合（RRF），绝不拿各库的局部 score（尤其是
 * rerank 分）直接混排——不同库的分数不在同一个尺度上，直接比较会把某个库
 * 的头部全排到另一个库的尾部前面。每库内部仍按 daemon 返回的局部名次，
 * 融合分统一为 1/(RRF_K + 名次)，原始分留在 local_score 里供排查。
 *
 * 合并结果同时按 collection / section 报告状态：空库（no_match）只写进对应的
 * collection 状态，不污染成功库的 degraded；真正的失败（超时、HTTP 错误、
 * rerank 降级等）才进全局 degraded，并置 partial_errors。
 */

export const RRF_K = 60;
/** 单个 collection 检索的超时（毫秒）；daemonRead 自身还有 4s 上限。 */
export const CROSS_SEARCH_TIMEOUT_MS = 4000;
/** 跨库检索的总预算（毫秒）：所有 collection 并行，到点未返回的一律记超时。 */
export const CROSS_SEARCH_BUDGET_MS = 12000;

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

/**
 * 给一个 promise 加超时；超时错误带 code='timeout'，和 daemon 的失败区分开。
 * @template T
 * @param {Promise<T>} promise
 * @param {number} ms
 * @returns {Promise<T>}
 */
export function withTimeout(promise, ms) {
  const limit = Number(ms);
  if (!Number.isFinite(limit) || limit <= 0) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const error = new Error(`timeout after ${limit}ms`);
      // @ts-ignore 自定义错误码
      error.code = 'timeout';
      reject(error);
    }, limit);
    Promise.resolve(promise).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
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
 * RRF 融合：groups 里每条 hit 按所在库的局部名次取 1/(RRF_K + rank)。
 * 同一分时按库顺序、再按库内名次定序，保证结果可复现。
 *
 * @param {Array<{id?:string,name?:string,hits?:Array<object>}>} groups
 * @returns {Array<object>}
 */
export function fuseRankedGroups(groups) {
  const rows = [];
  (Array.isArray(groups) ? groups : []).forEach((group, groupIndex) => {
    const hits = Array.isArray(group && group.hits) ? group.hits : [];
    const name = text(group && (group.name || group.id));
    const id = text(group && (group.id || group.name));
    hits.forEach((hit, index) => {
      if (!hit || typeof hit !== 'object') return;
      rows.push({
        ...hit,
        collection: name || id,
        collection_id: id,
        local_score: num(hit.score),
        local_rank: index + 1,
        score: 1 / (RRF_K + index + 1),
        score_kind: 'rrf',
        _group: groupIndex
      });
    });
  });
  rows.sort((a, b) => b.score - a.score || a._group - b._group || a.local_rank - b.local_rank);
  return rows.map((row) => {
    const copy = { ...row };
    delete copy._group;
    return copy;
  });
}

/** 把一组 degraded 里的 no_match（空库标记）滤掉，只留真正的降级原因。 */
function realFlags(values) {
  return unique((Array.isArray(values) ? values : []).map(text).filter((flag) => flag && flag !== 'no_match'));
}

/**
 * 跨库合并的公共口径（Host 的 kb_search 与 searchScoped 共用）。
 *
 * @param {{
 *   groups: Array<{id?:string,name?:string,hits?:Array<object>,degraded?:string[],error?:string|null}>,
 *   notes?: {hits?:Array<object>,degraded?:string[],error?:string|null}|null,
 *   k?: number
 * }} input
 * @returns {{
 *   results: Array<object>,
 *   sections: {sources: Array<object>, notes: Array<object>},
 *   collections: Array<{collection_id:string, collection:string, state:string, count:number, degraded:string[], error:string|null}>,
 *   section_status: {sources: object, notes: object},
 *   degraded: string[],
 *   errors: Array<object>
 * }}
 */
export function assembleCrossSearch(input = {}) {
  const limit = Math.min(12, Math.max(1, Math.floor(num(input.k) || 8)));
  const groups = (Array.isArray(input.groups) ? input.groups : []).map((group) => {
    const hits = (Array.isArray(group && group.hits) ? group.hits : []).filter(
      (hit) => hit && typeof hit === 'object'
    );
    const name = text(group && (group.name || group.id));
    const id = text(group && (group.id || group.name));
    const error = group && group.error ? text(group.error) : null;
    return {
      id,
      name,
      hits,
      degraded: realFlags(group && group.degraded),
      error,
      state: error ? 'error' : hits.length ? 'ok' : 'no_match'
    };
  });

  const collections = groups.map((group) => ({
    collection_id: group.id,
    collection: group.name,
    state: group.state,
    count: group.hits.length,
    degraded: group.degraded,
    error: group.error
  }));

  const errors = groups
    .filter((group) => group.error)
    .map((group) => ({ collection: group.name || group.id, message: group.error }));

  const fused = fuseRankedGroups(groups);

  const notesGiven = Boolean(input.notes);
  const noteHits = notesGiven
    ? (Array.isArray(input.notes.hits) ? input.notes.hits : [])
        .filter((hit) => hit && typeof hit === 'object')
        .map((hit) => ({ ...hit, collection: '笔记' }))
    : [];
  const noteFlags = notesGiven ? realFlags(input.notes.degraded) : [];
  const noteError = notesGiven && input.notes.error ? text(input.notes.error) : null;

  const qNote = notesGiven
    ? Math.max(0, Math.min(noteHits.length, limit >= 4 ? Math.floor(limit * 0.25) : 0))
    : 0;
  const sourceHits = fused.slice(0, Math.max(0, limit - qNote));
  const out = [];
  let si = 0;
  let ni = 0;
  while (out.length < limit && (si < sourceHits.length || ni < qNote)) {
    if (si < sourceHits.length) out.push(sourceHits[si++]);
    if (ni < qNote && (si % 3 === 0 || si >= sourceHits.length)) out.push(noteHits[ni++]);
  }

  const degraded = unique([...groups.flatMap((group) => group.degraded), ...noteFlags]);
  if (errors.length) degraded.push('partial_errors');
  if (!out.length && !errors.length && groups.length) degraded.push('no_match');

  const failed = groups.filter((group) => group.state === 'error').length;
  const empty = groups.filter((group) => group.state === 'no_match').length;
  const succeeded = groups.filter((group) => group.state === 'ok').length;
  // sources 的状态只看资料 lane：只有笔记命中时，资料来源仍是 no_match。
  let sourceState = 'no_match';
  if (sourceHits.length) sourceState = failed ? 'partial' : 'ok';
  else if (groups.length && failed === groups.length) sourceState = 'error';

  const notesStatus = notesGiven
    ? {
        state: noteError ? 'error' : noteHits.length ? 'ok' : 'no_match',
        count: noteHits.length,
        used: qNote,
        degraded: noteFlags,
        error: noteError
      }
    : { state: 'skipped', count: 0, used: 0, degraded: [], error: null };

  return {
    results: out,
    sections: { sources: sourceHits, notes: noteHits.slice(0, qNote) },
    collections,
    section_status: {
      sources: {
        state: sourceState,
        count: sourceHits.length,
        collections: groups.length,
        ok: succeeded,
        no_match: empty,
        failed,
        degraded: unique(groups.flatMap((group) => group.degraded))
      },
      notes: notesStatus
    },
    degraded: unique(degraded),
    errors
  };
}

/**
 * 把 section/collection 状态压成一行短诊断；全 ok 时返回空串。
 * 只列异常（无命中 / 失败 / 笔记异常），成功库不占字数。
 *
 * @param {{collections?: Array<object>, section_status?: {notes?: object}}} value
 * @returns {string}
 */
export function formatCrossStatus(value) {
  const parts = [];
  for (const row of (value && value.collections) || []) {
    if (!row || row.state === 'ok') continue;
    if (row.state === 'error') {
      parts.push(`${row.collection} 检索失败（${row.error || '未知错误'}）`);
    } else if (row.state === 'no_match') {
      parts.push(`${row.collection} 无命中`);
    }
  }
  const notes = value && value.section_status && value.section_status.notes;
  if (notes && notes.state !== 'ok' && notes.state !== 'skipped') {
    parts.push(
      notes.state === 'error'
        ? `笔记检索失败（${notes.error || '索引不可用'}）`
        : '笔记无命中'
    );
  }
  return parts.length ? `检索状态：${parts.join('；')}` : '';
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
 *   timeoutMs?: number,
 *   budgetMs?: number,
 *   daemonRead: (apiPath: string) => Promise<object|null>
 * }} input
 * @returns {Promise<{
 *   results: Array<object>,
 *   degraded: string[],
 *   errors: Array<object>,
 *   collections: Array<object>,
 *   sections: {sources: Array<object>, notes: Array<object>},
 *   section_status: {sources: object, notes: object},
 *   collection_errors: Array<object>
 * }>}
 */
export async function searchScoped(input = {}) {
  const health = input.health || {};
  const q = text(input.q);
  const rawK = input.k;
  const numK = rawK == null || rawK === '' ? NaN : Number(rawK);
  const k = Math.min(12, Math.max(1, Number.isFinite(numK) ? Math.floor(numK) : 8));
  const daemonRead = typeof input.daemonRead === 'function' ? input.daemonRead : null;
  const budgetMs = Number(input.budgetMs) > 0 ? Number(input.budgetMs) : CROSS_SEARCH_BUDGET_MS;
  const perRequestMs = Math.min(
    budgetMs,
    Number(input.timeoutMs) > 0 ? Number(input.timeoutMs) : CROSS_SEARCH_TIMEOUT_MS
  );

  const empty = {
    results: [],
    degraded: [],
    errors: [],
    collections: [],
    sections: { sources: [], notes: [] },
    section_status: {
      sources: {
        state: 'no_match',
        count: 0,
        collections: 0,
        ok: 0,
        no_match: 0,
        failed: 0,
        degraded: []
      },
      notes: { state: 'skipped', count: 0, used: 0, degraded: [], error: null }
    },
    collection_errors: []
  };
  if (!q || !daemonRead) return empty;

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
  const noteHits = [];
  const noteSeen = new Set();
  let noteRequested = false;

  const searchOne = async (collectionId, displayName) => {
    if (!collectionId || used.has(collectionId)) return null;
    used.add(collectionId);
    const query = new URLSearchParams(params);
    query.set('store', storeId);
    try {
      const payload = await withTimeout(
        daemonRead(`/collections/${encodeURIComponent(collectionId)}/search?${query.toString()}`),
        perRequestMs
      );
      if (!payload || typeof payload !== 'object') {
        return {
          id: collectionId,
          name: displayName || collectionId,
          hits: [],
          degraded: [],
          error: 'search-failed'
        };
      }
      // target=all 时 daemon 会把笔记 lane 折进 sections；这里单独收，
      // 免得笔记命中被当成某个 collection 的资料命中。
      if (payload.sections && Array.isArray(payload.sections.notes)) {
        noteRequested = true;
        for (const hit of payload.sections.notes) {
          if (!hit || typeof hit !== 'object') continue;
          const key = `${text(hit.note_id || hit.slug)}|${text(hit.page)}`;
          if (noteSeen.has(key)) continue;
          noteSeen.add(key);
          noteHits.push(hit);
        }
      }
      const rows = Array.isArray(payload.results) ? payload.results : [];
      const isNote = (hit) =>
        hit && (hit.index === 'notes' || hit.kind === 'note');
      if (input.target === 'notes') {
        // 直接查笔记时 results 全是笔记，不能当资料行排序。
        noteRequested = true;
        for (const hit of rows) {
          const key = `${text(hit.note_id || hit.slug)}|${text(hit.page)}`;
          if (noteSeen.has(key)) continue;
          noteSeen.add(key);
          noteHits.push(hit);
        }
        return {
          id: collectionId,
          name: displayName || collectionId,
          hits: [],
          degraded: Array.isArray(payload.degraded) ? payload.degraded.map(text) : [],
          error: null
        };
      }
      // target=all 时 daemon 会把笔记 lane 折进 results；这里只把资料行
      // 当 source 命中，笔记走上面的 sections.notes（否则会被重复计一次）。
      return {
        id: collectionId,
        name: displayName || collectionId,
        hits: rows.filter((hit) => hit && typeof hit === 'object' && !isNote(hit)),
        degraded: Array.isArray(payload.degraded) ? payload.degraded.map(text) : [],
        error: null
      };
    } catch (error) {
      const message =
        error && error.code === 'timeout'
          ? 'timeout'
          : text(error && error.message ? error.message : 'search-failed');
      return { id: collectionId, name: displayName || collectionId, hits: [], degraded: [], error: message };
    }
  };

  let groups = [];
  if (input.crossAll) {
    let rows = collectionRows(storeRow);
    if (storeId) {
      try {
        const payload = await withTimeout(
          daemonRead(`/stores/${encodeURIComponent(storeId)}/collections`),
          perRequestMs
        );
        if (payload && Array.isArray(payload.collections)) {
          rows = payload.collections
            .map((row) => ({
              id: text(row && (row.collection_id || row.id || row.name)),
              name: text(row && (row.name || row.collection_id || row.id))
            }))
            .filter((row) => row.id);
        }
      } catch {
        // 列不出 collection 就用 health 里的快照；两个都没有时下面自然空结果。
      }
    }
    // 并行：慢库不阻塞其它库；总时长由 perRequestMs（≤ budgetMs）封顶。
    groups = (
      await Promise.all(rows.map((row) => searchOne(row.id, row.name || row.id)))
    ).filter(Boolean);
  } else if (input.collection) {
    const collectionId = text(input.collection);
    const row = collectionRows(storeRow).find(
      (item) => item.id === collectionId || item.name === collectionId
    );
    const one = await searchOne(collectionId, row ? row.name : collectionId);
    if (one) groups = [one];
  }

  const assembled = assembleCrossSearch({
    groups,
    notes: noteRequested ? { hits: noteHits, degraded: [], error: null } : null,
    k
  });

  // 单库、非 target=all 时保持旧返回（缺省就是空），不额外加 no_match。
  return {
    ...assembled,
    collection_errors: assembled.errors
  };
}
