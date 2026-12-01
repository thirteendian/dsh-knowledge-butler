/**
 * 笔记草稿收件箱的持久化层：<runtime>/note-drafts/ 下一份草稿一个 JSON 文件。
 *
 * 为什么是目录而不是一个队列文件：MCP 桥是独立进程，它只把「待确认提案」
 * 原子写成一个文件，Host 读取目录合并进收件箱；两个进程不需要互相调用，
 * 也不会互相覆盖。Host 仍是唯一的确认/落库权威（见 note-drafts.js）。
 *
 * 约定：
 *   - 文件名就是 <draft_id>.json，draft_id 只允许 [A-Za-z0-9_-]，拒绝路径穿越；
 *   - 写入用同目录临时文件 + rename，权限 0600；读坏文件只跳过并记日志；
 *   - 队列文件 = 未确认草稿；receipts/<draft_id>.json = 确认后的回执，
 *     提交成功后队列文件删除，回执保留一段时间，供幂等重放与来源查询。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const QUEUE_DIRNAME = 'note-drafts';
export const RECEIPT_DIRNAME = 'receipts';
export const SCHEMA_VERSION = 1;
const MAX_DRAFTS = 500;
const MAX_RECEIPTS = 200;
const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_FILE_BYTES = 512 * 1024;
const ID_RE = /^[A-Za-z0-9_-]{1,96}$/;

function text(value) {
  return String(value == null ? '' : value).trim();
}

function stamp() {
  return `${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

function atomicWrite(dir, name, value) {
  const target = path.join(dir, name);
  const tmp = path.join(dir, `.${name}.${stamp()}.tmp`);
  const body = `${JSON.stringify(value, null, 2)}\n`;
  let fd = null;
  try {
    fd = fs.openSync(tmp, 'wx', 0o600);
    fs.writeFileSync(fd, body);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmp, target);
  } catch (err) {
    try {
      if (fd !== null) fs.closeSync(fd);
    } catch {
      /* 已经关了 */
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 没写出来 */
    }
    throw err;
  }
}

function readJson(file, log) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    if (err && err.code !== 'ENOENT') log('draft-inbox-read-failed', { file: path.basename(file), message: String(err && err.message ? err.message : err) });
    return null;
  }
}

function pruneDir(dir, { keep, max, fresh = false } = {}) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  const rows = [];
  for (const name of names) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    const file = path.join(dir, name);
    let stat = null;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    rows.push({ file, name, mtime: stat.mtimeMs });
  }
  rows.sort((a, b) => b.mtime - a.mtime);
  const live = keep ? rows.filter((row) => keep(row)) : rows;
  const dead = rows.filter((row) => !live.includes(row));
  for (const row of dead) {
    try {
      fs.unlinkSync(row.file);
    } catch {
      /* 并发删除 */
    }
  }
  if (max && live.length > max) {
    for (const row of live.slice(max)) {
      try {
        fs.unlinkSync(row.file);
      } catch {
        /* 并发删除 */
      }
    }
  }
  if (fresh) {
    /* 过期清理由上层按业务时钟判定，这里只处理文件数量。 */
  }
}

/**
 * @param {{dir?: string, now?: () => number, log?: Function, maxDrafts?: number}} options
 */
export function createDraftInbox({ dir, now = () => Date.now(), log = () => {}, maxDrafts = MAX_DRAFTS } = {}) {
  const root = dir ? path.resolve(dir) : null;
  const receipts = root ? path.join(root, RECEIPT_DIRNAME) : null;
  if (root) {
    try {
      fs.mkdirSync(root, { recursive: true, mode: 0o700 });
      fs.mkdirSync(receipts, { recursive: true, mode: 0o700 });
    } catch (err) {
      log('draft-inbox-dir-failed', { dir: root, message: String(err && err.message ? err.message : err) });
    }
  }

  function validId(draftId) {
    return ID_RE.test(text(draftId));
  }

  function listRecords() {
    if (!root) return [];
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      return [];
    }
    const rows = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      const raw = readJson(path.join(root, name), log);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) rows.push(raw);
    }
    return rows;
  }

  function getRecord(draftId) {
    if (!root || !validId(draftId)) return null;
    return readJson(path.join(root, `${draftId}.json`), log);
  }

  function putRecord(record) {
    if (!root || !record || !validId(record.draft_id)) return false;
    try {
      atomicWrite(root, `${record.draft_id}.json`, record);
      pruneDir(root, { max: maxDrafts });
      return true;
    } catch (err) {
      log('draft-inbox-write-failed', { draft_id: record.draft_id, message: String(err && err.message ? err.message : err) });
      return false;
    }
  }

  function removeRecord(draftId) {
    if (!root || !validId(draftId)) return false;
    try {
      fs.unlinkSync(path.join(root, `${draftId}.json`));
      return true;
    } catch (err) {
      return err && err.code === 'ENOENT';
    }
  }

  function putReceipt(receipt) {
    if (!root || !receipt || !validId(receipt.draft_id)) return false;
    try {
      atomicWrite(receipts, `${receipt.draft_id}.json`, receipt);
      const cutoff = now() - RECEIPT_TTL_MS;
      pruneDir(receipts, {
        max: MAX_RECEIPTS,
        keep: (row) => row.mtime >= cutoff
      });
      return true;
    } catch (err) {
      log('draft-inbox-receipt-failed', { draft_id: receipt.draft_id, message: String(err && err.message ? err.message : err) });
      return false;
    }
  }

  function getReceipt(draftId) {
    if (!root || !validId(draftId)) return null;
    return readJson(path.join(receipts, `${draftId}.json`), log);
  }

  function listReceipts() {
    if (!root) return [];
    let names = [];
    try {
      names = fs.readdirSync(receipts);
    } catch {
      return [];
    }
    const rows = [];
    for (const name of names) {
      if (!name.endsWith('.json') || name.startsWith('.')) continue;
      const raw = readJson(path.join(receipts, name), log);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) rows.push(raw);
    }
    return rows;
  }

  return {
    dir: root,
    available: Boolean(root),
    listRecords,
    getRecord,
    putRecord,
    removeRecord,
    putReceipt,
    getReceipt,
    listReceipts
  };
}
