/**
 * 笔记草稿（src/host/note-drafts.js）单元回归。
 *
 * 这里守的是「信任边界」：Agent / MCP / 摘要接口都只能 propose()，
 * 正式落库必须由浏览器带上 sessionId + messageId + draft_hash 走 commit。
 * 不碰 daemon、不碰磁盘，一个纯内存模块，跑起来是毫秒级。
 *
 *   node tests/note_drafts.mjs
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { createNoteDrafts, DraftError } = await import(path.join(ROOT, 'src/host/note-drafts.js'));

let checks = 0;
let failures = 0;

async function check(name, fn) {
  try {
    const extra = await fn();
    checks += 1;
    console.log(`  ✓ ${name}${typeof extra === 'string' ? ` — ${extra}` : ''}`);
  } catch (err) {
    checks += 1;
    failures += 1;
    console.log(`  ✗ ${name}\n      ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n      ') : err}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assert failed');
}

function eq(actual, expected, msg) {
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${msg || '值不相等'}：实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`,
  );
}

/** 期望抛出 DraftError 且 code / status 对得上。 */
function throwsCode(fn, code, status) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert(caught, `没有抛错（期望 ${code}）`);
  assert(caught instanceof DraftError, `抛的不是 DraftError：${caught}`);
  eq(caught.code, code, '错误码');
  if (status) eq(caught.status, status, 'HTTP 状态');
  return caught;
}

const BINDING = { sessionId: 'sess-1', messageId: 'm-1' };
const PAYLOAD = { title: '原位终止式', body: '正文见 [[C011#p49]]。', sources: ['C011#p49'] };

function makeBound(drafts, extra = {}) {
  return drafts.propose({
    sessionId: BINDING.sessionId,
    messageId: BINDING.messageId,
    operation: 'create',
    dedupeKey: 'k1',
    payload: PAYLOAD,
    ...extra,
  });
}

console.log('\n→ 笔记草稿单元测试（纯内存，不碰 daemon）');

await check('propose：形状 / 绑定字段 / 默认状态都在，且还没有持久化', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts);
  assert(/^nd_[0-9a-f]{32}$/.test(draft.draft_id), `draft_id=${draft.draft_id}`);
  assert(/^[0-9a-f]{64}$/.test(draft.draft_hash), `draft_hash=${draft.draft_hash}`);
  eq(draft.session_id, 'sess-1', 'session_id');
  eq(draft.message_id, 'm-1', 'message_id');
  eq(draft.operation, 'create', 'operation');
  eq(draft.status, 'draft', 'status');
  eq(draft.persisted, false, 'persisted');
  eq(draft.requires_ui_confirmation, true, 'requires_ui_confirmation');
  eq(draft.dedupe_key, 'k1', 'dedupe_key');
  eq(draft.payload, PAYLOAD, 'payload');
  assert(draft.expires_at > draft.created_at, '缺 TTL');
  assert(!('committing' in draft), 'committing 是内部字段，不该回给前端');
  return draft.draft_id.slice(0, 12) + '…';
});

await check('propose：同样的输入重复提交是两个草稿，但 draft_hash 一致（幂等键可用）', () => {
  const drafts = createNoteDrafts();
  const a = makeBound(drafts);
  const b = makeBound(drafts);
  assert(a.draft_id !== b.draft_id, 'draft_id 不该复用');
  eq(a.draft_hash, b.draft_hash, '同样内容的 hash');
  return `hash ${a.draft_hash.slice(0, 8)}… 稳定`;
});

await check('propose：payload 深拷贝，调用方事后改对象不影响已存草稿', () => {
  const drafts = createNoteDrafts();
  const payload = { title: 't', body: 'b', sources: ['C011#p1'] };
  const draft = drafts.propose({ ...BINDING, operation: 'create', dedupeKey: 'k1', payload });
  payload.sources.push('注入#p9');
  payload.title = '改掉了';
  const again = drafts.get(draft.draft_id);
  eq(again.payload, { title: 't', body: 'b', sources: ['C011#p1'] }, 'payload 被外部改动污染');
  eq(again.draft_hash, draft.draft_hash, 'hash 应随内容不变而稳定');
  return '深拷贝 + hash 未被污染';
});

await check('propose：dedupe_key 截到 128 字', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts, { dedupeKey: 'x'.repeat(300) });
  eq(draft.dedupe_key.length, 128, 'dedupe_key 长度');
  return '300 → 128';
});

await check('commit 必须绑定 sessionId + messageId：少一个就 400', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts);
  throwsCode(
    () => drafts.beginCommit({ draftId: draft.draft_id, draftHash: draft.draft_hash, messageId: 'm-1' }),
    'draft_binding_required',
    400,
  );
  throwsCode(
    () => drafts.beginCommit({ draftId: draft.draft_id, draftHash: draft.draft_hash, sessionId: 'sess-1' }),
    'draft_binding_required',
    400,
  );
  eq(drafts.get(draft.draft_id).status, 'draft', '校验失败不该改变草稿状态');
  return 'binding_required';
});

await check('commit 绑定对不上：异会话 / 异消息都是 409 draft_binding_mismatch', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts);
  const base = { draftId: draft.draft_id, draftHash: draft.draft_hash, messageId: 'm-1' };
  throwsCode(() => drafts.beginCommit({ ...base, sessionId: 'sess-2' }), 'draft_binding_mismatch', 409);
  throwsCode(() => drafts.beginCommit({ ...base, sessionId: 'sess-1', messageId: 'm-2' }), 'draft_binding_mismatch', 409);
  return '409';
});

await check('commit 的 draft_hash 必须与当前内容一致：改一个字就 409', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts);
  const revised = drafts.revise({
    draftId: draft.draft_id,
    ...BINDING,
    dedupeKey: 'k1',
    draftHash: draft.draft_hash,
    payload: { ...PAYLOAD, body: '用户改过的正文' },
  });
  assert(revised.draft_hash !== draft.draft_hash, '修订后 hash 应变化');
  throwsCode(
    () => drafts.beginCommit({ draftId: draft.draft_id, ...BINDING, dedupeKey: 'k1', draftHash: draft.draft_hash }),
    'draft_hash_mismatch',
    409,
  );
  const ok = drafts.beginCommit({ draftId: draft.draft_id, ...BINDING, dedupeKey: 'k1', draftHash: revised.draft_hash });
  eq(ok.status, 'committing', '旧 hash 被拒后新 hash 仍可提交');
  return '旧 hash 拒、新 hash 过';
});

await check('dedupe_key 与草稿不一致：409 dedupe_mismatch', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts);
  throwsCode(
    () => drafts.beginCommit({ draftId: draft.draft_id, ...BINDING, dedupeKey: 'other', draftHash: draft.draft_hash }),
    'dedupe_mismatch',
    409,
  );
  return '409';
});

await check('未知 / 过期草稿：404 draft_not_found', () => {
  const drafts = createNoteDrafts();
  throwsCode(
    () => drafts.beginCommit({ draftId: 'nd_missing', ...BINDING, draftHash: 'x'.repeat(64) }),
    'draft_not_found',
    404,
  );

  let now = 1_000_000;
  const clock = createNoteDrafts({ now: () => now, ttlMs: 1000 });
  const draft = makeBound(clock);
  now += 999;
  eq(clock.get(draft.draft_id).status, 'draft', 'TTL 内还在');
  now += 2;
  throwsCode(() => clock.get(draft.draft_id), 'draft_not_found', 404);
  return '缺失 + 过期';
});

await check('提交中不可重入：第二次 beginCommit 是 409，releaseCommit 后可重试', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts);
  const committed = { draftId: draft.draft_id, ...BINDING, dedupeKey: 'k1', draftHash: draft.draft_hash };
  drafts.beginCommit(committed);
  throwsCode(() => drafts.beginCommit(committed), 'draft_committing', 409);
  const released = drafts.releaseCommit(draft.draft_id);
  eq(released.status, 'draft', 'release 后回到 draft');
  eq(released.persisted, false, 'release 后仍是未持久化');
  const again = drafts.beginCommit(committed);
  eq(again.status, 'committing', '释放后可重试');
  return 'draft_committing → release → 重试';
});

await check('已提交的草稿：重复 commit 幂等，不会出现第二个草稿状态', () => {
  const drafts = createNoteDrafts();
  const draft = makeBound(drafts);
  const body = { draftId: draft.draft_id, ...BINDING, dedupeKey: 'k1', draftHash: draft.draft_hash };
  drafts.beginCommit(body);
  const done = drafts.markCommitted(draft.draft_id, { note_id: 'n-1', title: '原位终止式' });
  eq(done.status, 'committed', 'markCommitted');
  eq(done.persisted, true, 'persisted');
  eq(done.requires_ui_confirmation, false, '已确认就不需要再确认');
  eq(done.result, { note_id: 'n-1', title: '原位终止式' }, 'result');

  const again = drafts.beginCommit(body);
  eq(again.status, 'committed', '重复 commit 幂等');
  eq(again.result, { note_id: 'n-1', title: '原位终止式' }, '结果仍在');
  throwsCode(
    () =>
      drafts.revise({
        draftId: draft.draft_id,
        ...BINDING,
        dedupeKey: 'k1',
        draftHash: draft.draft_hash,
        payload: PAYLOAD,
      }),
    'draft_committed',
    409,
  );
  return 'committed 幂等 + 不可再改';
});

await check('append / patch 草稿带 note_id 与 base_rev，hash 随之变化', () => {
  const drafts = createNoteDrafts();
  const created = makeBound(drafts, { operation: 'create' });
  const appended = drafts.propose({
    ...BINDING,
    operation: 'append',
    noteId: 'n-9',
    baseRev: 3,
    dedupeKey: 'k1',
    payload: { body: '追加一段' },
  });
  assert(appended.draft_hash !== created.draft_hash, '操作不同 hash 应不同');
  eq(appended.operation, 'append', 'operation');
  eq(appended.note_id, 'n-9', 'note_id');
  eq(appended.base_rev, 3, 'base_rev');
  return 'append n-9@3';
});

await check('草稿上限 500：最旧的被挤掉，且不会挤掉正在提交的', () => {
  const drafts = createNoteDrafts();
  const pinned = makeBound(drafts, { dedupeKey: 'pin' });
  drafts.beginCommit({ draftId: pinned.draft_id, ...BINDING, dedupeKey: 'pin', draftHash: pinned.draft_hash });
  const ids = [];
  for (let i = 0; i < 520; i += 1) {
    ids.push(
      drafts.propose({
        ...BINDING,
        operation: 'create',
        dedupeKey: `k-${i}`,
        payload: { title: `t${i}`, body: 'b' },
      }).draft_id,
    );
  }
  throwsCode(() => drafts.get(ids[0]), 'draft_not_found', 404);
  eq(drafts.get(ids[ids.length - 1]).status, 'draft', '最新一条还在');
  eq(drafts.get(pinned.draft_id).status, 'committing', '提交中的草稿不被挤掉');
  return `520 条后只剩最近的一批（上限 500）`;
});

console.log();
if (failures) {
  console.log(`✗ ${failures}/${checks} 项失败`);
  process.exit(1);
} else {
  console.log(`✔ 全部 ${checks} 项通过`);
}
