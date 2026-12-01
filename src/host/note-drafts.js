/**
 * 笔记草稿收件箱：Agent / MCP / 摘要接口只 propose()，正式落库必须由浏览器
 * 里的真实点击带上 sessionId + dedupeKey + draft_hash 走 /notes/commit。
 *
 * 不配置 dir 时是纯内存模块（单元测试、没有 runtime 的宿主）；配置 dir
 * 后每个草稿同时落在 <runtime>/note-drafts/<draft_id>.json，Host 与 MCP
 * 两个进程通过这个目录共享同一份待确认队列。Host 仍是唯一的确认权威：
 * MCP 只写「提案」，commit 状态与正式笔记都只由 Host 写入。
 */
import crypto from 'node:crypto';
import { createDraftInbox } from './draft-inbox.js';

const MAX_DRAFTS = 500;
const TTL_MS = 30 * 60 * 1000;
/** 这些来源只是弹窗里的暂存内容，不占 Dock 的「待确认」数字。 */
const STAGING_ORIGINS = new Set(['summary', 'ui']);
const OPERATIONS = new Set(['create', 'append', 'patch', 'delete', 'capture', 'session_log']);
const OPERATION_ALIASES = {
  'note.create': 'create',
  'note.append': 'append',
  'note.patch': 'patch',
  'note.delete': 'delete',
  'note.capture': 'capture',
  'session.log': 'session_log'
};

export class DraftError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function text(value) {
  return String(value == null ? '' : value).trim();
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function hashOf(record) {
  return crypto.createHash('sha256').update(stable({
    session_id: record.session_id,
    message_id: record.message_id,
    operation: record.operation,
    note_id: record.note_id,
    base_rev: record.base_rev,
    dedupe_key: record.dedupe_key,
    payload: record.payload,
  })).digest('hex');
}

function cleanPayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {};
  return JSON.parse(JSON.stringify(payload));
}

function normalizeOperation(value) {
  const raw = text(value).toLowerCase();
  if (!raw) return '';
  const mapped = OPERATION_ALIASES[raw] || raw;
  return OPERATIONS.has(mapped) ? mapped : '';
}

function autoDedupe(record) {
  return `auto:${crypto.createHash('sha256').update(stable({
    session_id: record.session_id,
    message_id: record.message_id,
    operation: record.operation,
    note_id: record.note_id,
    payload: record.payload,
  })).digest('hex').slice(0, 32)}`;
}

function publicRow(row, { compact = false } = {}) {
  const { committing: _committing, revoked: _revoked, ...safe } = row;
  if (compact && safe.payload) {
    const payload = safe.payload;
    const preview = text(payload.body || payload.title || '');
    safe.payload = {
      title: text(payload.title),
      type: text(payload.type),
      tags: Array.isArray(payload.tags) ? payload.tags.slice(0, 8) : [],
      body_chars: text(payload.body).length,
      body_preview: preview.length > 160 ? `${preview.slice(0, 160)}…` : preview,
      has_sources: Boolean((Array.isArray(payload.sources) && payload.sources.length) || (Array.isArray(payload.citations) && payload.citations.length))
    };
  }
  return JSON.parse(JSON.stringify(safe));
}

/**
 * @param {{now?: Function, ttlMs?: number, dir?: string, inbox?: object, maxDrafts?: number}} options
 */
export function createNoteDrafts({ now = () => Date.now(), ttlMs = TTL_MS, dir = '', inbox: givenInbox = null, maxDrafts = MAX_DRAFTS } = {}) {
  const inbox = givenInbox || (dir ? createDraftInbox({ dir, now, maxDrafts }) : null);
  const rows = new Map();
  const committed = new Map();

  function prune() {
    const time = now();
    for (const [id, row] of rows) {
      if (row.status !== 'committing' && row.expires_at <= time) rows.delete(id);
    }
    while (rows.size > maxDrafts) {
      const oldest = [...rows.values()].find((row) => row.status !== 'committing');
      if (!oldest) break;
      rows.delete(oldest.draft_id);
    }
    for (const [id, row] of committed) {
      if ((row.committed_at || 0) + ttlMs * 2 <= time) committed.delete(id);
    }
  }

  function recordOf(row) {
    const record = {
      schema: 1,
      source: row.source || 'host',
      draft_id: row.draft_id,
      draft_hash: row.draft_hash,
      operation: row.operation,
      payload: row.payload,
      dedupe_key: row.dedupe_key,
      session_id: row.session_id,
      message_id: row.message_id,
      note_id: row.note_id || (row.result && row.result.note_id) || '',
      base_rev: row.base_rev,
      origin: row.origin,
      status: row.status === 'committing' ? 'draft' : row.status,
      persisted: row.persisted,
      requires_ui_confirmation: row.requires_ui_confirmation,
      created_at: row.created_at,
      expires_at: row.expires_at,
      host_revised: Boolean(row.host_revised),
      proposal_hash: row.proposal_hash || '',
      target: row.target,
      progress_target: row.progress_target,
      line_id: row.line_id,
      citations: row.citations
    };
    // 提交回执要能跨进程重放：把结果与回执本身一并留下，而不只是草稿信封。
    if (row.result) record.result = row.result;
    if (row.receipt) record.receipt = row.receipt;
    if (row.committed_at) record.committed_at = row.committed_at;
    return record;
  }

  function persist(row) {
    if (!inbox || !inbox.available) return false;
    return inbox.putRecord(recordOf(row));
  }

  function normalizeRecord(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const operation = normalizeOperation(raw.operation);
    const sessionId = text(raw.session_id ?? (raw.payload && raw.payload.session_id));
    if (!operation || !sessionId) return null;
    const draftId = text(raw.draft_id);
    if (!/^[A-Za-z0-9_-]{1,96}$/.test(draftId)) return null;
    const payload = cleanPayload(raw.payload);
    const row = {
      draft_id: draftId,
      session_id: sessionId,
      message_id: text(raw.message_id),
      operation,
      note_id: text(raw.note_id || payload.note_id),
      base_rev: Number(raw.base_rev ?? payload.base_rev) || 0,
      dedupe_key: text(raw.dedupe_key || payload.dedupe_key).slice(0, 128),
      payload,
      origin: text(raw.origin) || text(raw.source) || 'unknown',
      source: text(raw.source) || 'unknown',
      status: raw.status === 'committed' ? 'committed' : raw.status === 'committing' ? 'committing' : 'draft',
      persisted: Boolean(raw.persisted),
      requires_ui_confirmation: raw.status === 'committed' ? false : true,
      created_at: Number(raw.created_at) || 0,
      expires_at: Number(raw.expires_at) || 0,
      host_revised: Boolean(raw.host_revised),
      proposal_hash: text(raw.proposal_hash || raw.draft_hash),
      target: cleanPayload(raw.target),
      progress_target: cleanPayload(raw.progress_target),
      line_id: text(raw.line_id),
      citations: Array.isArray(raw.citations) ? raw.citations.slice(0, 50) : []
    };
    if (!row.dedupe_key) row.dedupe_key = autoDedupe(row);
    if (!row.expires_at) row.expires_at = (row.created_at || now()) + ttlMs;
    row.draft_hash = hashOf(row);
    if (raw.result) row.result = cleanPayload(raw.result);
    if (raw.receipt) row.receipt = cleanPayload(raw.receipt);
    if (raw.committed_at) row.committed_at = Number(raw.committed_at);
    return row;
  }

  function propose(input = {}) {
    prune();
    const record = {
      session_id: text(input.sessionId || input.session_id),
      message_id: text(input.messageId || input.message_id),
      operation: normalizeOperation(input.operation) || 'create',
      note_id: text(input.noteId || input.note_id),
      base_rev: Number(input.baseRev ?? input.base_rev) || 0,
      payload: cleanPayload(input.payload)
    };
    const row = {
      draft_id: `nd_${crypto.randomUUID().replaceAll('-', '')}`,
      session_id: record.session_id,
      message_id: record.message_id,
      operation: record.operation,
      note_id: record.note_id,
      base_rev: record.base_rev,
      dedupe_key: text(input.dedupeKey || input.dedupe_key || record.payload.dedupe_key).slice(0, 128),
      payload: record.payload,
      origin: text(input.origin) || 'agent',
      source: text(input.source) || 'host',
      status: 'draft',
      persisted: false,
      requires_ui_confirmation: true,
      created_at: now(),
      expires_at: now() + ttlMs,
      line_id: text(input.lineId || input.line_id || record.payload.line_id),
      target: cleanPayload(input.target),
      progress_target: cleanPayload(input.progressTarget || input.progress_target),
      citations: Array.isArray(input.citations) ? input.citations.slice(0, 50) : []
    };
    if (!row.dedupe_key) row.dedupe_key = autoDedupe(row);
    row.draft_hash = hashOf(row);
    row.queued = false;
    if (row.session_id) row.queued = persist(row);
    rows.set(row.draft_id, row);
    prune();
    return publicRow(row);
  }

  function loaded(draftId) {
    prune();
    const id = text(draftId);
    if (rows.has(id)) return rows.get(id);
    if (committed.has(id)) return committed.get(id);
    if (!inbox) return null;
    const raw = inbox.getRecord(id);
    if (raw) {
      const row = normalizeRecord(raw);
      if (row) {
        if (row.status !== 'committing' && row.status !== 'committed' && row.expires_at <= now()) {
          inbox.removeRecord(id);
        } else {
          rows.set(id, row);
          return row;
        }
      }
    }
    const receipt = inbox.getReceipt(id);
    if (receipt) {
      const row = normalizeRecord(receipt);
      if (row) {
        committed.set(id, row);
        return row;
      }
    }
    return null;
  }

  function required(draftId) {
    const row = loaded(draftId);
    if (!row) throw new DraftError('draft_not_found', '草稿不存在或已过期，请重新打开保存弹窗', 404);
    return row;
  }

  function checkBinding(row, input = {}) {
    const sessionId = text(input.sessionId || input.session_id);
    if (!sessionId) {
      throw new DraftError('draft_binding_required', '正式保存必须绑定 sessionId');
    }
    if (row.session_id !== sessionId) {
      throw new DraftError('draft_binding_mismatch', '草稿不属于这条会话', 409);
    }
    const messageId = text(input.messageId || input.message_id);
    if (row.message_id) {
      if (!messageId) throw new DraftError('draft_binding_required', '正式保存必须绑定 messageId');
      if (row.message_id !== messageId) {
        throw new DraftError('draft_binding_mismatch', '草稿不属于这条回答', 409);
      }
    } else if (messageId && messageId !== row.message_id) {
      throw new DraftError('draft_binding_mismatch', '草稿没有绑定到这条回答', 409);
    }
    if (text(input.draftHash || input.draft_hash) !== row.draft_hash) {
      throw new DraftError('draft_hash_mismatch', '草稿内容已变化，请重新确认', 409);
    }
    if (row.dedupe_key && text(input.dedupeKey || input.dedupe_key) !== row.dedupe_key) {
      throw new DraftError('dedupe_mismatch', 'dedupe_key 与草稿不一致', 409);
    }
  }

  function revise(input = {}) {
    const row = required(input.draftId || input.draft_id);
    if (row.status === 'committed') throw new DraftError('draft_committed', '这份草稿已经保存', 409);
    if (row.status === 'committing') throw new DraftError('draft_committing', '这份草稿正在保存', 409);
    checkBinding(row, input);
    const next = {
      ...row,
      payload: cleanPayload(input.payload),
      dedupe_key: text(input.dedupeKey || input.dedupe_key || row.dedupe_key).slice(0, 128),
      status: 'draft',
      persisted: false,
      host_revised: true,
      expires_at: now() + ttlMs
    };
    next.draft_hash = hashOf(next);
    rows.set(row.draft_id, next);
    if (inbox && inbox.available) persist(next);
    return publicRow(next);
  }

  function beginCommit(input = {}) {
    const row = required(input.draftId || input.draft_id);
    if (row.status === 'committed') return publicRow(row);
    if (row.status === 'committing') throw new DraftError('draft_committing', '这份草稿正在保存', 409);
    checkBinding(row, input);
    row.status = 'committing';
    rows.set(row.draft_id, row);
    if (inbox && inbox.available) persist(row);
    return publicRow(row);
  }

  function markCommitted(draftId, result, receipt = null) {
    const row = required(draftId);
    row.status = 'committed';
    row.persisted = true;
    row.requires_ui_confirmation = false;
    row.result = cleanPayload(result);
    row.committed_at = now();
    row.receipt = cleanPayload(receipt || {});
    rows.set(row.draft_id, row);
    committed.set(row.draft_id, row);
    if (inbox && inbox.available) {
      inbox.putReceipt(recordOf(row));
      inbox.removeRecord(row.draft_id);
    }
    return publicRow(row);
  }

  function releaseCommit(draftId) {
    const row = required(draftId);
    if (row.status === 'committing') row.status = 'draft';
    rows.set(row.draft_id, row);
    if (inbox && inbox.available) persist(row);
    return publicRow(row);
  }

  function list(input = {}) {
    prune();
    const sessionId = text(input.sessionId || input.session_id);
    const includeStaging = Boolean(input.includeStaging || input.include_staging);
    const status = text(input.status) || 'draft';
    const limit = Math.min(Math.max(Number(input.limit) || 50, 1), 100);
    const merged = new Map();
    if (inbox && inbox.available) {
      for (const raw of inbox.listRecords()) {
        const row = normalizeRecord(raw);
        if (!row) continue;
        if (row.status !== 'committing' && row.status !== 'committed' && row.expires_at <= now()) {
          inbox.removeRecord(row.draft_id);
          continue;
        }
        merged.set(row.draft_id, row);
      }
      for (const raw of inbox.listReceipts()) {
        const row = normalizeRecord(raw);
        if (row && row.status === 'committed') merged.set(row.draft_id, row);
      }
    }
    for (const [id, row] of rows) merged.set(id, row);
    let out = [...merged.values()];
    out = out.filter((row) => {
      if (status === 'all') return true;
      if (status === 'committed') return row.status === 'committed';
      return row.status !== 'committed';
    });
    if (sessionId) out = out.filter((row) => row.session_id === sessionId);
    if (!includeStaging) out = out.filter((row) => !STAGING_ORIGINS.has(row.origin));
    // 同一提案重复 propose 时只展示最新的一份；旧草稿仍可按 id 提交（幂等键兜底）。
    const seen = new Set();
    out.sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
    out = out.filter((row) => {
      const key = `${row.session_id}|${row.operation}|${row.note_id}|${row.dedupe_key}`;
      if (row.dedupe_key && seen.has(key)) return false;
      if (row.dedupe_key) seen.add(key);
      return true;
    });
    return out.slice(0, limit).map((row) => publicRow(row));
  }

  function pending(sessionId) {
    return list({ sessionId, limit: 100 }).length;
  }

  return {
    propose,
    revise,
    beginCommit,
    markCommitted,
    releaseCommit,
    list,
    pending,
    get: (id) => publicRow(required(id)),
    peek: (id) => publicRow(required(id)),
    getCompact: (id) => publicRow(required(id), { compact: true })
  };
}
