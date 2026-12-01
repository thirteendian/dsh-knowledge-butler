#!/usr/bin/env node
/**
 * 笔记草稿收件箱的持久化/幂等/越权测试（纯 Node，不需要 daemon）。
 *
 * 覆盖：
 *  1. Host propose 的草稿原子落盘，换一个进程/实例还能读出来并提交（持久）；
 *  2. 跨会话读取/提交被拒（越权），hash 或幂等键不一致被拒；
 *  3. MCP 写进同一个目录的六类提案能被 Host 读取，delete 可以确认提交而不是永远拒绝；
 *  4. 提交只落一次、重复提交幂等、回执留痕、队列文件清除；
 *  5. Host 修订过的草稿带 host_revised，MCP 不会覆盖；
 *  6. 过期/坏文件不会阻塞收件箱。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createNoteDrafts, DraftError } from '../src/host/note-drafts.js';

let passed = 0;
let failed = 0;

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function check(name, fn) {
  try {
    const extra = await fn();
    passed += 1;
    console.log(`  ✓ ${name}${typeof extra === 'string' ? ` — ${extra}` : ''}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err && err.message ? err.message : err}`);
  }
}

function throwsCode(fn, code, status) {
  try {
    fn();
  } catch (err) {
    assert(err instanceof DraftError, `不是 DraftError：${err}`);
    assert(err.code === code, `code=${err.code}，期望 ${code}`);
    if (status != null) assert(err.status === status, `status=${err.status}，期望 ${status}`);
    return;
  }
  throw new Error(`没有抛 ${code}`);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-draft-inbox-'));
const dir = path.join(root, 'note-drafts');
const receipts = path.join(dir, 'receipts');

function readQueue() {
  return fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
}

await check('Host 草稿落盘：新实例能从磁盘读回并提交（持久） ', async () => {
  const host = createNoteDrafts({ dir });
  const draft = host.propose({
    sessionId: 's-host',
    messageId: 'm-1',
    operation: 'create',
    dedupeKey: 'host-create',
    origin: 'host-agent',
    payload: { title: '持久草稿', body: '正文', type: 'concept', tags: ['persist'], sources: [] }
  });
  assert(draft.persisted !== false || draft.queued !== false, 'propose 没有标记入队');
  assert(fs.existsSync(path.join(dir, `${draft.draft_id}.json`)), 'propose 没有写队列文件');

  // 模拟 Host 重启：新实例只靠目录恢复。
  const restarted = createNoteDrafts({ dir });
  const listed = restarted.list({ sessionId: 's-host' });
  assert(listed.length === 1 && listed[0].draft_id === draft.draft_id, `重启后列不出草稿：${JSON.stringify(listed)}`);
  assert(listed[0].operation === 'create' && listed[0].origin === 'host-agent', 'operation/origin 丢了');

  const committing = restarted.beginCommit({
    draftId: draft.draft_id,
    sessionId: 's-host',
    messageId: 'm-1',
    draftHash: listed[0].draft_hash,
    dedupeKey: 'host-create'
  });
  assert(committing.status === 'committing', `状态=${committing.status}`);
  const done = restarted.markCommitted(draft.draft_id, { note_id: 'n_1' }, {
    draft_id: draft.draft_id,
    operation: 'create',
    origin: 'host-agent',
    source: 'host',
    note_id: 'n_1',
    ui_confirmed: true,
    committed_at: new Date().toISOString()
  });
  assert(done.status === 'committed' && done.persisted === true, '提交后状态不对');
  assert(!fs.existsSync(path.join(dir, `${draft.draft_id}.json`)), '提交后队列文件未清理');
  assert(fs.existsSync(path.join(receipts, `${draft.draft_id}.json`)), 'create 来源回执未落盘');

  const receipt = JSON.parse(fs.readFileSync(path.join(receipts, `${draft.draft_id}.json`), 'utf8'));
  assert(receipt.operation === 'create' && receipt.origin === 'host-agent' && receipt.note_id === 'n_1', `回执内容=${JSON.stringify(receipt)}`);
  return `${draft.draft_id} 重启后可提交并留回执`;
});

await check('跨会话越权与 hash/幂等键不一致都被拒绝', async () => {
  const host = createNoteDrafts({ dir });
  const draft = host.propose({
    sessionId: 's-a',
    messageId: 'm-a',
    operation: 'append',
    noteId: 'n_2',
    baseRev: 4,
    dedupeKey: 'a-append',
    origin: 'mcp',
    payload: { body: '追加段' }
  });

  assert(host.list({ sessionId: 's-b' }).length === 0, '别的会话能看到草稿');
  throwsCode(
    () => host.beginCommit({ draftId: draft.draft_id, sessionId: 's-b', messageId: 'm-a', draftHash: draft.draft_hash, dedupeKey: 'a-append' }),
    'draft_binding_mismatch',
    409
  );
  throwsCode(
    () => host.beginCommit({ draftId: draft.draft_id, sessionId: 's-a', messageId: 'm-a', draftHash: 'f'.repeat(64), dedupeKey: 'a-append' }),
    'draft_hash_mismatch',
    409
  );
  throwsCode(
    () => host.beginCommit({ draftId: draft.draft_id, sessionId: 's-a', messageId: 'm-a', draftHash: draft.draft_hash, dedupeKey: 'other' }),
    'dedupe_mismatch',
    409
  );
  throwsCode(
    () => host.beginCommit({ draftId: 'nd_missing', sessionId: 's-a', draftHash: draft.draft_hash }),
    'draft_not_found',
    404
  );
  return '跨会话/旧 hash/幂等键/不存在四类拒绝';
});

await check('MCP 写进共享队列的 delete 提案可被 Host 读取并确认提交', async () => {
  const record = {
    schema: 1,
    source: 'mcp',
    draft_id: 'draft-mcp-delete',
    draft_hash: 'untrusted-disk-hash',
    proposal_hash: 'untrusted-disk-hash',
    operation: 'note.delete',
    payload: { note_id: 'n_9', slug: 'C011', base_rev: 3 },
    dedupe_key: 'mcp-delete',
    session_id: 's-mcp',
    message_id: '',
    note_id: 'n_9',
    base_rev: 3,
    origin: 'mcp',
    status: 'draft',
    persisted: false,
    requires_ui_confirmation: true,
    created_at: Date.now(),
    expires_at: Date.now() + 3600 * 1000
  };
  fs.writeFileSync(path.join(dir, `${record.draft_id}.json`), JSON.stringify(record));

  const host = createNoteDrafts({ dir });
  const listed = host.list({ sessionId: 's-mcp' });
  assert(listed.length === 1 && listed[0].draft_id === 'draft-mcp-delete', `Host 没读到 MCP 草稿：${JSON.stringify(listed)}`);
  assert(listed[0].operation === 'delete', `operation=${listed[0].operation}`);
  assert(listed[0].draft_hash !== 'untrusted-disk-hash', '磁盘里的 draft_hash 不应被信任');
  assert(listed[0].note_id === 'n_9' && listed[0].base_rev === 3, 'note_id/base_rev 丢了');

  const committing = host.beginCommit({
    draftId: 'draft-mcp-delete',
    sessionId: 's-mcp',
    draftHash: listed[0].draft_hash,
    dedupeKey: 'mcp-delete'
  });
  assert(committing.status === 'committing' && committing.operation === 'delete', 'delete 提案被永远拒绝');
  const receipt = {
    draft_id: 'draft-mcp-delete',
    operation: 'delete',
    origin: 'mcp',
    source: 'mcp',
    note_id: 'n_9',
    ui_confirmed: true,
    committed_at: new Date().toISOString()
  };
  const done = host.markCommitted('draft-mcp-delete', { deleted: true, note_id: 'n_9' }, receipt);
  assert(done.status === 'committed', 'delete 提交失败');

  const restarted = createNoteDrafts({ dir });
  const committed = restarted.get('draft-mcp-delete');
  assert(committed.status === 'committed' && committed.operation === 'delete', '回执重建失败');
  assert(committed.receipt && committed.receipt.origin === 'mcp', `回执=${JSON.stringify(committed.receipt)}`);
  assert(restarted.list({ sessionId: 's-mcp', status: 'committed' }).some((row) => row.draft_id === 'draft-mcp-delete'), '已提交记录列不出来');

  const again = restarted.beginCommit({
    draftId: 'draft-mcp-delete',
    sessionId: 's-mcp',
    draftHash: committed.draft_hash,
    dedupeKey: 'mcp-delete'
  });
  assert(again.status === 'committed', '重复提交没有幂等返回 committed');
  assert(!readQueue().includes('draft-mcp-delete.json'), 'delete 提交后队列文件未清理');
  return 'delete：读取→提交→回执→幂等';
});

await check('Host 修订草稿带 host_revised，MCP 再次提案不覆盖用户修订', async () => {
  const host = createNoteDrafts({ dir });
  const draft = host.propose({
    sessionId: 's-revise',
    operation: 'patch',
    noteId: 'n_3',
    baseRev: 7,
    dedupeKey: 'revise-patch',
    origin: 'mcp',
    payload: { title: '原提案', tags: ['raw'] }
  });
  const revised = host.revise({
    draftId: draft.draft_id,
    sessionId: 's-revise',
    draftHash: draft.draft_hash,
    dedupeKey: 'revise-patch',
    payload: { title: '用户改过', tags: ['queued'], base_rev: 7 }
  });
  assert(revised.draft_hash !== draft.draft_hash, '修订后 hash 没变');

  const onDisk = JSON.parse(fs.readFileSync(path.join(dir, `${draft.draft_id}.json`), 'utf8'));
  assert(onDisk.host_revised === true, '修订没有写入 host_revised');
  assert(onDisk.payload.title === '用户改过', '修订内容没有落盘');

  const restarted = createNoteDrafts({ dir });
  const row = restarted.get(draft.draft_id);
  assert(row.host_revised === true && row.payload.title === '用户改过', '重启后修订标记丢了');
  return 'host_revised + 新 payload 落盘';
});

await check('过期记录被过滤并清理，坏文件不阻塞收件箱', async () => {
  const past = Date.now() - 5000;
  const stale = {
    draft_id: 'draft-stale',
    session_id: 's-stale',
    operation: 'capture',
    dedupe_key: 'stale-capture',
    payload: { query: 'q', answer: 'a' },
    origin: 'mcp',
    status: 'draft',
    created_at: past,
    expires_at: past - 1000
  };
  fs.writeFileSync(path.join(dir, `${stale.draft_id}.json`), JSON.stringify(stale));
  fs.writeFileSync(path.join(dir, 'draft-broken.json'), '{not json');

  const host = createNoteDrafts({ dir });
  assert(host.list({ sessionId: 's-stale' }).length === 0, '过期草稿仍出现在收件箱');
  assert(!fs.existsSync(path.join(dir, 'draft-stale.json')), '过期队列文件未清理');
  assert(host.list({ sessionId: 's-host' }).length === 0, '坏文件把收件箱搞崩了');
  return '过期清理 + 坏文件跳过';
});

try {
  fs.rmSync(root, { recursive: true, force: true });
} catch {
  /* 临时目录清不掉不影响结果 */
}

console.log(`\n${failed === 0 ? '✔' : '✘'} 草稿收件箱 ${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
