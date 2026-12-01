/**
 * 宿主侧「学习会话」：把 DSH 会话/工作区绑定到知识管家的学习线（LineState）。
 *
 * 这一层只做三件事：
 *   1. 持久化绑定（会话 → 学习线、工作区 → 最近学习线），供新会话/新工作区续学；
 *   2. 解析优先级严格为「会话显式绑定 → 同工作区最近学习线 → 唯一活跃线」，
 *      多候选只回 needs_choice，绝不替用户挑一条；
 *   3. 每轮给系统提示提供可同步渲染的快照，并在有实际证据时记录训练事件。
 *
 * 数据仍由 daemon 唯一写入：本模块只调 /learning/* 的既有契约，不碰 SQLite。
 */

import fs from 'node:fs';
import path from 'node:path';

const FILE_VERSION = 1;
const MAX_SESSIONS = 500;
const MAX_WORKSPACES = 200;
/** 快照超过这个时间，提示段同步渲染旧值时顺手在后台刷新一次。 */
const SNAPSHOT_TTL_MS = 30_000;
/** 同一会话的 LineState 活动快照最多每 10 秒写一次，避免每步都把 rev 推高。 */
const TOUCH_TTL_MS = 10_000;
/** 学习提示里最多带几个候选/领域/最近事件，控制注入体积。 */
const MAX_CANDIDATES = 8;
const MAX_DOMAINS = 6;
const MAX_EVENTS = 3;
/** 显式 event_id → occurred_at 的持久化上限，保证重启后同 id 重试仍幂等。 */
const MAX_EVENTS_STAMPS = 500;

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isSafeSegment(value) {
  const text = clean(value);
  return !!text && text !== '.' && text !== '..' && !text.includes('/') && !text.includes('\\') && !text.includes('\u0000');
}

function isoNow(now) {
  return new Date(now()).toISOString();
}

function isHttpError(err, code, status) {
  if (!err) return false;
  if (status && Number(err.status) === status) return true;
  return !!code && err.code === code;
}

/** daemon 的 {ok:false,error:{code}} 会被 callDaemon 抛成带 status/code 的 HttpError。 */
function isNotFound(err) {
  return isHttpError(err, 'not_found', 404);
}

function isConflict(err) {
  return isHttpError(err, 'conflict', 409);
}

function withStore(pathname, store) {
  const value = clean(store);
  if (!value) return pathname;
  return `${pathname}${pathname.includes('?') ? '&' : '?'}store=${encodeURIComponent(value)}`;
}

function shortLine(line) {
  if (!line || typeof line !== 'object') return null;
  return {
    line_id: line.line_id || null,
    status: line.status || null,
    current_concept_id: line.current_concept_id || null,
    current_domain_id: line.current_domain_id || null,
    current_position: line.current_position && typeof line.current_position === 'object' ? line.current_position : {},
    last_active_at: line.last_active_at || null,
    rev: Number(line.rev) || 0
  };
}

function trimResume(resume) {
  if (!resume || typeof resume !== 'object') return null;
  const graph = resume.graph && typeof resume.graph === 'object' ? resume.graph : null;
  return {
    status: resume.status || 'ok',
    line: shortLine(resume.line),
    current_concept: resume.current_concept || null,
    current_domain: resume.current_domain || null,
    progress: Array.isArray(resume.progress) ? resume.progress.slice(0, 8) : [],
    recent_events: Array.isArray(resume.recent_events) ? resume.recent_events.slice(0, MAX_EVENTS) : [],
    graph: graph
      ? {
          nodes: Array.isArray(graph.nodes) ? graph.nodes.slice(0, 24) : [],
          edges: Array.isArray(graph.edges) ? graph.edges.slice(0, 32) : [],
          domain_progress: Array.isArray(graph.domain_progress) ? graph.domain_progress.slice(0, MAX_DOMAINS) : [],
          truncated: !!graph.truncated
        }
      : null,
    candidates: Array.isArray(resume.candidates) ? resume.candidates.slice(0, MAX_CANDIDATES) : [],
    at: Date.now()
  };
}

function emptyState() {
  return { version: FILE_VERSION, sessions: {}, workspaces: {}, events: {} };
}

function normalizeState(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object') return state;
  for (const [sid, rec] of Object.entries(raw.sessions || {})) {
    if (!isSafeSegment(sid) || !rec || typeof rec !== 'object') continue;
    // 显式解绑的墓碑记录没有 line_id，但必须保留，否则下次 resolve 会被 daemon 会话绑定重新拉回。
    if (rec.unbound === true ? clean(rec.source) !== 'unbound' : !isSafeSegment(rec.line_id)) continue;
    state.sessions[sid] = rec;
  }
  for (const [wid, rec] of Object.entries(raw.workspaces || {})) {
    if (!isSafeSegment(wid) || !rec || typeof rec !== 'object' || !isSafeSegment(rec.line_id)) continue;
    state.workspaces[wid] = rec;
  }
  for (const [eventId, at] of Object.entries(raw.events || {})) {
    if (typeof eventId !== 'string' || !eventId || eventId.length > 200) continue;
    if (typeof at !== 'string' || !at) continue;
    state.events[eventId] = at;
  }
  return state;
}

function levelOf(progress) {
  const item = Array.isArray(progress) ? progress[0] : null;
  if (!item) return null;
  return item.effective && typeof item.effective === 'object'
    ? item.effective
    : { score: item.effective_score, level: item.level };
}

function pct(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '未评估';
  return `${Math.round(Math.max(0, Math.min(1, n)) * 100)}%`;
}

/**
 * @param {object} options
 * @param {string} options.runtimeDir 宿主运行时目录（KB_RUNTIME_DIR）
 * @param {string} [options.sessionsDir] DSH 会话日志根目录，用于推断工作区
 * @param {Function} options.callDaemon (method, path, body?) => Promise<data>
 * @param {Function} [options.log]
 * @param {Function} [options.now]
 */
export function createLearningSessions({ runtimeDir, sessionsDir = '', callDaemon, log = () => {}, now = Date.now }) {
  if (typeof callDaemon !== 'function') throw new Error('createLearningSessions 需要 callDaemon');
  const file = path.join(runtimeDir, 'learning-session.json');
  let cache = load();
  let cacheSig = signature();
  const workspaces = new Map(); // sessionId -> {workspaceId, at}
  const inflight = new Map(); // sessionId -> Promise
  const lastTouch = new Map(); // sessionId -> at

  function signature() {
    try {
      const st = fs.statSync(file);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return 'missing';
    }
  }

  function load() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      return normalizeState(JSON.parse(raw));
    } catch {
      return emptyState();
    }
  }

  function adopt() {
    const sig = signature();
    if (sig !== cacheSig) {
      cache = load();
      cacheSig = sig;
    }
    return cache;
  }

  function persist() {
    const state = adopt();
    // 两个上限都按「最近的留下」裁剪，避免状态文件无限增长。
    const sessions = Object.entries(state.sessions).sort(
      (a, b) => String(b[1].updated_at || b[1].bound_at || '').localeCompare(String(a[1].updated_at || a[1].bound_at || ''))
    );
    state.sessions = Object.fromEntries(sessions.slice(0, MAX_SESSIONS));
    const spaces = Object.entries(state.workspaces).sort(
      (a, b) => String(b[1].updated_at || '').localeCompare(String(a[1].updated_at || ''))
    );
    state.workspaces = Object.fromEntries(spaces.slice(0, MAX_WORKSPACES));
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
      cacheSig = signature();
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* 清理失败不影响主流程 */
      }
      log('learning-session-persist-failed', { message: String(err && err.message ? err.message : err) });
    }
  }

  /** 从会话日志目录推断工作区：<sessionsDir>/<workspace>/<sessionId>/session.v4.*。 */
  function workspaceOf(sessionId) {
    if (!isSafeSegment(sessionId) || !sessionsDir) return '';
    const hit = workspaces.get(sessionId);
    if (hit && now() - hit.at < 60_000) return hit.workspaceId;
    let found = '';
    try {
      for (const entry of fs.readdirSync(sessionsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !isSafeSegment(entry.name)) continue;
        try {
          const st = fs.statSync(path.join(sessionsDir, entry.name, sessionId));
          if (st.isDirectory()) {
            found = entry.name;
            break;
          }
        } catch {
          /* 不在这里 */
        }
      }
    } catch {
      /* 目录不存在就是推不出来 */
    }
    workspaces.set(sessionId, { workspaceId: found, at: now() });
    return found;
  }

  function sessionRecord(sessionId) {
    return adopt().sessions[clean(sessionId)] || null;
  }

  /**
   * 显式 event_id 的 occurred_at：服务端幂等 hash 包含时间戳，
   * 所以同一 event_id 的重试（含宿主重启后）必须复用同一个值。
   * 之前只放在进程内 Map，重启后会生成新时间戳 → 同 id 不同 hash → 冲突。
   */
  function stampOf(eventId) {
    const key = clean(eventId);
    if (!key) return '';
    const stamp = adopt().events[key];
    return typeof stamp === 'string' ? stamp : '';
  }

  function keepStamp(eventId, occurredAt) {
    const key = clean(eventId);
    const at = clean(occurredAt);
    if (!key || !at) return;
    const state = adopt();
    if (state.events[key] === at) return;
    state.events[key] = at;
    const keys = Object.keys(state.events);
    if (keys.length > MAX_EVENTS_STAMPS) {
      for (const old of keys.slice(0, keys.length - MAX_EVENTS_STAMPS)) delete state.events[old];
    }
    persist();
  }

  function workspaceRecord(workspaceId) {
    const wid = clean(workspaceId);
    return wid ? adopt().workspaces[wid] || null : null;
  }

  function remember(resume, { sessionId, workspaceId, store, source }) {
    const line = shortLine(resume && resume.line);
    if (!sessionId || !line || !line.line_id) return null;
    const state = adopt();
    const at = isoNow(now);
    const previous = state.sessions[sessionId];
    const snapshot = trimResume(resume);
    const record = {
      line_id: line.line_id,
      workspace_id: clean(workspaceId) || clean(line.last_workspace_id) || '',
      store: clean(store) || '',
      source: clean(source) || 'resolved',
      bound_at: previous && previous.line_id === line.line_id ? previous.bound_at || at : at,
      updated_at: at,
      snapshot
    };
    state.sessions[sessionId] = record;
    const wid = record.workspace_id;
    if (wid) {
      state.workspaces[wid] = {
        line_id: line.line_id,
        store: record.store,
        source: record.source,
        updated_at: at,
        // 工作区快照让「同工作区的新会话」在首轮同步提示里就有内容，而不必等异步 resolve。
        snapshot
      };
    }
    const space = line.last_workspace_id;
    if (space && space !== wid) {
      state.workspaces[space] = {
        line_id: line.line_id,
        store: record.store,
        source: record.source,
        updated_at: at,
        snapshot
      };
    }
    persist();
    return record;
  }

  function rememberChoice(sessionId, workspaceId, candidates) {
    if (!sessionId) return;
    const state = adopt();
    const previous = state.sessions[sessionId];
    state.sessions[sessionId] = {
      line_id: '',
      workspace_id: clean(workspaceId) || '',
      store: previous && previous.store ? previous.store : '',
      source: 'needs_choice',
      bound_at: '',
      updated_at: isoNow(now),
      pending: {
        status: 'needs_choice',
        candidates: (Array.isArray(candidates) ? candidates : []).slice(0, MAX_CANDIDATES).map(shortLine),
        at: Date.now()
      }
    };
    persist();
  }

  function forgetSession(sessionId) {
    const state = adopt();
    if (state.sessions[sessionId]) {
      delete state.sessions[sessionId];
      persist();
    }
  }

  function forgetWorkspace(workspaceId) {
    const state = adopt();
    if (state.workspaces[workspaceId]) {
      delete state.workspaces[workspaceId];
      persist();
    }
  }

  async function resumeLine(lineId, store) {
    const data = await callDaemon('GET', withStore(`/learning/resume?line_id=${encodeURIComponent(lineId)}`, store));
    return data && typeof data === 'object' ? data : { status: 'empty', candidates: [] };
  }

  async function resumeQuery(params, store) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (clean(value)) query.set(key, clean(value));
    }
    const suffix = query.toString();
    const data = await callDaemon('GET', withStore(`/learning/resume${suffix ? `?${suffix}` : ''}`, store));
    return data && typeof data === 'object' ? data : { status: 'empty', candidates: [] };
  }

  /** 统一成宿主自己的状态：ok / needs_choice / empty / not_found。 */
  function normalize(result, extra = {}) {
    const status = result && result.status;
    if (status === 'ok' && result.line) {
      return { ...result, status: 'ok', ...extra };
    }
    if (status === 'ambiguous') {
      return {
        status: 'needs_choice',
        candidates: (result.candidates || []).map(shortLine).filter((item) => item && item.line_id),
        ...extra
      };
    }
    if (status === 'empty') return { status: 'empty', candidates: [], ...extra };
    return { status: 'empty', candidates: [], ...extra };
  }

  async function resolve({ sessionId = '', workspaceId = '', store = '', lineId = '' } = {}) {
    sessionId = clean(sessionId);
    store = clean(store);
    const explicitWorkspace = clean(workspaceId);
    workspaceId = explicitWorkspace || workspaceOf(sessionId);

    // 1) 会话显式指定（工具/UI 传 line_id）：这是最高优先级。
    if (lineId) {
      try {
        const data = await resumeLine(lineId, store);
        if (data.status === 'ok') {
          remember(data, { sessionId, workspaceId, store, source: 'explicit' });
          return normalize(data, { source: 'explicit', workspace_id: workspaceId, fetched_at: isoNow(now) });
        }
      } catch (err) {
        if (isNotFound(err)) return { status: 'not_found', line_id: lineId, candidates: [], source: 'explicit' };
        throw err;
      }
      return { status: 'not_found', line_id: lineId, candidates: [], source: 'explicit' };
    }

    // 2) 本宿主里该会话的既有绑定：先向 daemon 复核，学习线被删就丢弃再往下走。
    const bound = sessionRecord(sessionId);
    // 显式解绑（墓碑）：该会话拒绝自动续学，也不会被 daemon 侧 session binding 拉回。
    // 只影响这一个会话，工作区历史（learning-session.json 的 workspaces）保持不动。
    if (bound && bound.unbound) {
      return {
        status: 'unbound',
        candidates: [],
        source: 'unbound',
        workspace_id: workspaceId,
        fetched_at: isoNow(now)
      };
    }
    if (bound && bound.line_id) {
      try {
        const data = await resumeLine(bound.line_id, bound.store || store);
        if (data.status === 'ok') {
          remember(data, {
            sessionId,
            workspaceId: workspaceId || bound.workspace_id,
            store: bound.store || store,
            source: bound.source || 'session'
          });
          return normalize(data, {
            source: bound.source || 'session',
            binding: { line_id: bound.line_id, workspace_id: bound.workspace_id || workspaceId, store: bound.store || store },
            workspace_id: workspaceId || bound.workspace_id,
            fetched_at: isoNow(now)
          });
        }
      } catch (err) {
        if (!isNotFound(err)) throw err;
      }
      log('learning-session-stale-binding', { session_id: sessionId, line_id: bound.line_id });
      forgetSession(sessionId);
    }

    // 3) daemon 侧的会话绑定（本宿主的旧状态被清掉、或别的宿主写过）。
    if (sessionId) {
      const data = await resumeQuery({ session_id: sessionId }, store);
      if (data.status === 'ok') {
        remember(data, { sessionId, workspaceId, store, source: 'session' });
        return normalize(data, {
          source: 'session',
          workspace_id: workspaceId,
          fetched_at: isoNow(now)
        });
      }
    }

    // 4) 同工作区最近线：daemon 侧是权威（workspace 绑定 / last_workspace_id），
    // 宿主缓存可能落后于别的宿主/直达 daemon 的写入，所以排在它之后。
    if (workspaceId) {
      const data = await resumeQuery({ workspace_id: workspaceId }, store);
      if (data.status === 'ok') {
        remember(data, { sessionId, workspaceId, store, source: 'workspace' });
        return normalize(data, {
          source: 'workspace',
          workspace_id: workspaceId,
          fetched_at: isoNow(now)
        });
      }
    }

    // 5) 宿主记录的同工作区最近线（再向 daemon 复核，被删就丢弃）。
    if (workspaceId) {
      const space = adopt().workspaces[workspaceId];
      if (space && space.line_id) {
        try {
          const data = await resumeLine(space.line_id, space.store || store);
          if (data.status === 'ok') {
            remember(data, { sessionId, workspaceId, store: space.store || store, source: 'workspace' });
            return normalize(data, {
              source: 'workspace',
              workspace_id: workspaceId,
              fetched_at: isoNow(now)
            });
          }
        } catch (err) {
          if (!isNotFound(err)) throw err;
        }
        log('learning-session-stale-workspace', { workspace_id: workspaceId, line_id: space.line_id });
        forgetWorkspace(workspaceId);
      }
    }

    // 6) 唯一活跃线：daemon 侧多于一条会明确回 ambiguous，宿主原样转 needs_choice。
    const any = await resumeQuery({}, store);
    if (any.status === 'ok') {
      remember(any, { sessionId, workspaceId, store, source: 'unique' });
      return normalize(any, {
        source: 'unique',
        workspace_id: workspaceId,
        fetched_at: isoNow(now)
      });
    }
    if (any.status === 'ambiguous') {
      const candidates = (any.candidates || []).map(shortLine).filter((item) => item && item.line_id);
      rememberChoice(sessionId, workspaceId, candidates);
      return {
        status: 'needs_choice',
        source: 'ambiguous',
        candidates,
        workspace_id: workspaceId,
        fetched_at: isoNow(now)
      };
    }
    return { status: 'empty', candidates: [], source: 'none', workspace_id: workspaceId, fetched_at: isoNow(now) };
  }

  /** 显式绑定：写入 daemon（session/workspace 双份），再落宿主状态。 */
  async function bind({ sessionId = '', lineId, workspaceId = '', store = '' } = {}) {
    sessionId = clean(sessionId);
    const line = clean(lineId);
    if (!line) throw new Error('bind 需要 line_id');
    if (!sessionId) throw new Error('bind 需要 session_id');
    const wid = clean(workspaceId) || workspaceOf(sessionId);
    const body = { session_id: sessionId };
    if (wid) body.workspace_id = wid;
    try {
      await callDaemon('POST', withStore(`/learning/lines/${encodeURIComponent(line)}/bind`, store), body);
    } catch (err) {
      if (isNotFound(err)) return { status: 'not_found', line_id: line, candidates: [] };
      throw err;
    }
    return resolve({ sessionId, workspaceId: wid, store, lineId: line });
  }

  async function unbind({ sessionId = '' } = {}) {
    sessionId = clean(sessionId);
    if (!sessionId) throw new Error('unbind 需要 session_id');
    const state = adopt();
    const previous = state.sessions[sessionId] || null;
    const wid = clean(previous && previous.workspace_id) || workspaceOf(sessionId);
    // 墓碑：本会话从此不再自动续学（daemon 没有 unbind 接口，宿主墓碑是权威）。
    // 不删除 workspaces[wid]：工作区「最近学习线」历史保留，同工作区的新会话仍可续学。
    state.sessions[sessionId] = {
      line_id: '',
      unbound: true,
      workspace_id: wid,
      store: previous && previous.store ? previous.store : '',
      source: 'unbound',
      bound_at: '',
      updated_at: isoNow(now)
    };
    persist();
    lastTouch.delete(sessionId);
    return { status: 'unbound', line_id: null, workspace_id: wid || null };
  }

  /**
   * LineState 活动快照：只写 session/workspace/last_active_at，不动掌握值。
   * 用缓存的 rev 做 CAS；冲突说明别处改过，后台重新解析即可，不阻断对话。
   */
  async function touch({ sessionId = '', workspaceId = '', store = '', force = false } = {}) {
    sessionId = clean(sessionId);
    const record = sessionRecord(sessionId) || {};
    if (!record || !record.snapshot || !record.snapshot.line || !record.line_id) return null;
    if (!force && now() - (lastTouch.get(sessionId) || 0) < TOUCH_TTL_MS) return null;
    const rev = Number(record.snapshot.line.rev) || 0;
    const wid = clean(workspaceId) || record.workspace_id || workspaceOf(sessionId);
    try {
      const data = await callDaemon('PUT', withStore(`/learning/lines/${encodeURIComponent(record.line_id)}`, store || record.store), {
        last_active_at: isoNow(now),
        expected_rev: rev,
        session_id: sessionId,
        ...(wid ? { workspace_id: wid } : {})
      });
      lastTouch.set(sessionId, now());
      if (data && data.line_id) {
        const state = adopt();
        const current = state.sessions[sessionId];
        if (current && current.line_id === data.line_id) {
          current.updated_at = isoNow(now);
          current.snapshot = {
            ...(current.snapshot || {}),
            line: shortLine(data),
            at: Date.now()
          };
          persist();
        }
      }
      return data;
    } catch (err) {
      if (isConflict(err)) {
        scheduleRefresh(sessionId, { store, workspaceId: wid, force: true });
        return null;
      }
      log('learning-session-touch-failed', { session_id: sessionId, message: String(err && err.message ? err.message : err) });
      return null;
    }
  }

  function currentConcept(sessionId, fallback = '') {
    const record = sessionRecord(sessionId);
    const concept = record && record.snapshot && record.snapshot.current_concept;
    return clean(fallback) || clean(concept && concept.concept_id) || clean(record && record.snapshot && record.snapshot.line && record.snapshot.line.current_concept_id);
  }

  function currentDomain(sessionId, fallback = '') {
    const record = sessionRecord(sessionId);
    const domain = record && record.snapshot && record.snapshot.current_domain;
    return clean(fallback) || clean(domain && domain.domain_id) || clean(record && record.snapshot && record.snapshot.line && record.snapshot.line.current_domain_id);
  }

  /** 记录训练事件：调用方必须给出可复核的证据。 */
  async function train({
    sessionId = '',
    lineId = '',
    conceptId = '',
    delta = 0.1,
    kind = 'practice',
    evidence = {},
    eventId = '',
    workspaceId = '',
    store = '',
    metadata = {},
    occurredAt = ''
  } = {}) {
    sessionId = clean(sessionId);
    const record = sessionRecord(sessionId);
    const line = clean(lineId) || clean(record && record.line_id);
    if (!line) return { status: 'unbound' };
    const concept = currentConcept(sessionId, conceptId);
    if (!concept) return { status: 'no_concept' };
    const value = Number(delta);
    if (!Number.isFinite(value) || value === 0) throw new Error('delta 必须是非零数字');
    // occurred_at 参与服务端幂等 hash：同一 event_id 的重试（含宿主重启后）必须复用同一时间戳。
    // 持久化的 stamp 优先于调用方新传入的时间，保证重试用同一 hash。
    const eventKey = clean(eventId);
    const occurred = (eventKey ? stampOf(eventKey) : '') || clean(occurredAt) || isoNow(now);
    if (eventKey) keepStamp(eventKey, occurred);
    const body = {
      concept_id: concept,
      delta: value,
      scope_type: 'line',
      line_id: line,
      kind: clean(kind) || 'practice',
      session_id: sessionId || undefined,
      workspace_id: clean(workspaceId) || (record && record.workspace_id) || undefined,
      evidence,
      metadata,
      occurred_at: occurred
    };
    if (clean(eventId)) body.event_id = clean(eventId);
    const data = await callDaemon('POST', withStore('/learning/trainings', store || (record && record.store)), body);
    // 训练会推进 LineState 的 rev：立刻刷新快照（await），
    // 否则同一轮系统提示会拿训练前的掌握值/旧 rev。
    await refresh(sessionId, { store: store || (record && record.store), force: true });
    return { status: 'ok', event: data, event_id: (data && data.event_id) || clean(eventId) || null };
  }

  /**
   * 用户正式确认笔记后才算实际证据：笔记提交成功时由 index.js 调用。
   * event_id 用 note_id + rev 派生：并发/重复提交同一版本只会落一条事件。
   */
  async function noteCommitted({ sessionId = '', note = null, sources = [], store = '' } = {}) {
    const record = sessionRecord(sessionId);
    if (!record || !record.line_id) return { status: 'unbound' };
    const concept = currentConcept(sessionId);
    if (!concept) return { status: 'no_concept' };
    const noteId = clean(note && (note.note_id || note.id));
    if (!noteId) return { status: 'no_note' };
    const rev = Number(note && (note.rev || note.version)) || 0;
    const eventId = `host-note-${noteId}-${rev || 'v0'}`;
    // 优先用笔记自身的时间戳；缺省时按 event_id 冻结一个，保证并发/重试/重启后同 hash。
    const occurredAt = stampOf(eventId) || clean(note && (note.updated_at || note.created_at)) || isoNow(now);
    const evidence = {
      type: 'note_commit',
      note_id: noteId,
      rev: rev || null,
      sources: Array.isArray(sources) ? sources.slice(0, 20) : []
    };
    return train({
      sessionId,
      conceptId: concept,
      delta: 0.1,
      kind: 'practice',
      evidence,
      eventId,
      occurredAt,
      store: store || record.store
    });
  }

  function refresh(sessionId, options = {}) {
    sessionId = clean(sessionId);
    if (!sessionId) return Promise.resolve(null);
    if (inflight.has(sessionId)) return inflight.get(sessionId);
    const task = resolve({ sessionId, ...options })
      .catch((err) => {
        log('learning-session-refresh-failed', {
          session_id: sessionId,
          message: String(err && err.message ? err.message : err)
        });
        return null;
      })
      .finally(() => inflight.delete(sessionId));
    inflight.set(sessionId, task);
    return task;
  }

  function scheduleRefresh(sessionId, options = {}) {
    // 给系统提示/工具用：不阻塞当前调用；同一会话单飞。
    void refresh(sessionId, options);
  }

  function describeProgress(progress) {
    const item = levelOf(progress);
    if (!item) return null;
    const score = item.score ?? item.effective_score;
    const level = item.level || 'unassessed';
    return `score=${score == null ? 'null' : Number(score).toFixed(2)} (${level})`;
  }

  function domainLine(snapshot) {
    const domains = snapshot && snapshot.graph && Array.isArray(snapshot.graph.domain_progress) ? snapshot.graph.domain_progress : [];
    const parts = domains
      .map((item) => {
        const title = item.title || item.domain_id || item.domain;
        const score = item.derived_score ?? item.score;
        return title ? `${title} ${score == null ? '未评估' : pct(score)}` : '';
      })
      .filter(Boolean)
      .slice(0, MAX_DOMAINS);
    return parts.length ? parts.join('；') : '';
  }

  function neighbors(snapshot) {
    const graph = snapshot && snapshot.graph;
    if (!graph) return '';
    const nodes = Array.isArray(graph.nodes) ? graph.nodes : [];
    const edges = Array.isArray(graph.edges) ? graph.edges : [];
    if (!nodes.length) return '';
    const names = nodes
      .slice(1, 6)
      .map((item) => item.title || item.concept_id)
      .filter(Boolean);
    const relations = [...new Set(edges.map((edge) => edge.relation).filter(Boolean))].slice(0, 4);
    return `${names.length ? `相邻：${names.join('、')}` : ''}${relations.length ? `；关系：${relations.join('/')}` : ''}`;
  }

  /**
   * 同步渲染学习提示（DSH 不会 await section.text）。
   * - 会话有持久快照：直接渲染，冷启动/新 Host 实例首轮也不会为空；
   * - 会话还没绑定但同工作区有最近学习线快照：用工作区快照兜底，
   *   首轮同步就有内容，同时后台 resolve 把会话真正绑上；
   * - 多条活跃线：明确要求用户选择；显式解绑：保持安静。
   * 完全无数据时返回空串，不制造噪音。
   */
  function promptText(sessionId, options = {}) {
    sessionId = clean(sessionId);
    if (!sessionId) return '';
    const record = sessionRecord(sessionId) || {};
    if (record.pending && record.pending.status === 'needs_choice') {
      const candidates = (record.pending.candidates || [])
        .map((item) => `- ${item.line_id}（${item.status || 'active'}，current=${item.current_concept_id || '未设'}）`)
        .join('\n');
      return [
        '## 学习线（需要用户选择）',
        `当前检测到 ${(record.pending.candidates || []).length} 条活跃学习线，不能替你决定。`,
        candidates,
        '先问用户要续哪条线；用户选定后调用 kb_learning_bind({line_id})。未确认前不要记录训练事件。'
      ].join('\n');
    }
    // 显式解绑的会话不再自动注入任何学习线内容。
    if (record.unbound) return '';
    let snapshot = record.snapshot && record.snapshot.line ? record.snapshot : null;
    let source = clean(record.source) || 'resolved';
    let store = clean(record.store) || clean(options.store);
    let workspaceId = clean(record.workspace_id) || clean(options.workspaceId);
    let workspaceFallback = false;
    if (!snapshot) {
      workspaceId = workspaceId || workspaceOf(sessionId);
      const space = workspaceRecord(workspaceId);
      if (space && space.snapshot && space.snapshot.line) {
        snapshot = space.snapshot;
        source = 'workspace-cache';
        store = store || clean(space.store);
        workspaceFallback = true;
      }
    }
    if (!snapshot) {
      // 没有任何持久快照：返回空串，不制造噪音。
      // 不在提示段里顺手 resolve：那会把一次只读探测变成「自动绑定」，
      // 甚至让陌生工作区被写成最近学习线（ws-none 之类）。
      return '';
    }
    const line = snapshot.line;
    const concept = snapshot.current_concept || {};
    const domain = snapshot.current_domain || {};
    const position = line.current_position && typeof line.current_position === 'object' ? line.current_position : {};
    const goal = clean(position.goal || position.target) || '';
    const nextActions = Array.isArray(position.next_actions)
      ? position.next_actions.map((item) => (typeof item === 'string' ? item : item && item.action)).filter(Boolean)
      : [];
    const openQuestions = []
      .concat(Array.isArray(position.open_questions) ? position.open_questions : [])
      .concat(Array.isArray(position.pending_questions) ? position.pending_questions : [])
      .map((item) => (typeof item === 'string' ? item : item && (item.question || item.text)))
      .filter(Boolean);
    const recent = Array.isArray(snapshot.recent_events) ? snapshot.recent_events : [];
    const recentText = recent
      .map((event) => {
        const value = event.delta == null ? '' : `${event.delta > 0 ? '+' : ''}${Number(event.delta).toFixed(2)}`;
        return `${event.kind || 'practice'} ${value} ${event.occurred_at ? String(event.occurred_at).slice(0, 10) : ''}`.trim();
      })
      .filter(Boolean)
      .join('；');
    const lines = [
      '## 学习线',
      workspaceFallback
        ? `本会话尚未绑定；续用工作区最近学习线：${line.line_id}（${line.status || 'active'}；${workspaceId || '当前工作区'}）。确认继续后可调用 kb_learning_resume。`
        : `当前学习线：${line.line_id}（${line.status || 'active'}；来源：${source}）`,
      goal ? `目标：${goal}` : '',
      position.current ? `当前位置：${position.current}` : '',
      concept.concept_id
        ? `当前知识点：${concept.title || concept.concept_id}${concept.concept_id && concept.title ? `（${concept.concept_id}）` : ''}${domain.title ? `；领域：${domain.title}` : ''}`
        : '',
      describeProgress(snapshot.progress) ? `掌握（当前知识点）：${describeProgress(snapshot.progress)}` : '',
      domainLine(snapshot) ? `各领域掌握：${domainLine(snapshot)}` : '',
      openQuestions.length ? `待解决：${openQuestions.slice(0, 5).join('；')}` : '',
      nextActions.length ? `下一步：${nextActions.slice(0, 5).join('；')}` : '',
      recentText ? `最近训练：${recentText}` : '',
      neighbors(snapshot) ? `关系邻域：${neighbors(snapshot)}` : '',
      '规则：检索/阅读不等于掌握；只有实际练习、讲解或用户确认笔记等成果才调用 kb_learning_train，delta 要与证据一致。需要读原文用 kb_get，笔记仍只产生草稿。'
    ];
    const text = lines.filter(Boolean).join('\n');
    // 提示段同步取值：顺手在后台刷新旧快照（或把工作区兜底的会话真正绑上）。
    if (workspaceFallback || !snapshot.at || now() - snapshot.at > SNAPSHOT_TTL_MS) {
      scheduleRefresh(sessionId, { store, workspaceId: workspaceId || undefined });
    }
    return text;
  }

  /** 同步状态给 /session/{sid}/state 与 /learning/state 的缓存字段。 */
  function state(sessionId) {
    sessionId = clean(sessionId);
    const record = sessionRecord(sessionId);
    if (!record) return null;
    if (record.pending && record.pending.status === 'needs_choice') {
      return {
        status: 'needs_choice',
        line_id: null,
        source: 'ambiguous',
        workspace_id: record.workspace_id || null,
        candidates: record.pending.candidates || []
      };
    }
    if (record.unbound) {
      return {
        status: 'unbound',
        line_id: null,
        source: 'unbound',
        workspace_id: record.workspace_id || null,
        store: record.store || null,
        line: null,
        current_concept: null,
        current_domain: null,
        progress: [],
        recent_events: [],
        domain_progress: [],
        fetched_at: null
      };
    }
    const snapshot = record.snapshot || {};
    return {
      status: record.line_id ? 'ok' : 'empty',
      line_id: record.line_id || null,
      source: record.source || null,
      workspace_id: record.workspace_id || null,
      store: record.store || null,
      line: snapshot.line || null,
      current_concept: snapshot.current_concept || null,
      current_domain: snapshot.current_domain || null,
      progress: snapshot.progress || [],
      recent_events: snapshot.recent_events || [],
      domain_progress: (snapshot.graph && snapshot.graph.domain_progress) || [],
      fetched_at: snapshot.at ? new Date(snapshot.at).toISOString() : null
    };
  }

  /** /learning/state 的完整响应（含提示与候选）。 */
  async function inspect(input = {}) {
    const sessionId = clean(input.sessionId);
    const result = await resolve({
      sessionId,
      workspaceId: input.workspaceId,
      store: input.store
    });
    const binding = sessionId ? sessionRecord(sessionId) : null;
    return {
      ...result,
      prompt: promptText(sessionId, { workspaceId: input.workspaceId, store: input.store }),
      binding: binding
        ? {
            line_id: binding.line_id || null,
            source: binding.source || null,
            unbound: binding.unbound === true,
            workspace_id: binding.workspace_id || null,
            store: binding.store || null,
            bound_at: binding.bound_at || null
          }
        : null
    };
  }

  function dispose() {
    inflight.clear();
    workspaces.clear();
    lastTouch.clear();
  }

  return {
    file,
    resolve,
    inspect,
    bind,
    unbind,
    touch,
    train,
    noteCommitted,
    refresh,
    promptText,
    state,
    workspaceOf,
    dispose
  };
}
