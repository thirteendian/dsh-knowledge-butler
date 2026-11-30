/**
 * OCR Host 会话层的契约测试：用假的 ctx/sessionController/daemon，
 * 验证「发现阶段 → 建会话 → 审批 never → 回写 session id → prompt」这条链。
 *
 * 不连真 daemon，也不建真会话；真 DSH 里的重载验证见 BUILDLOG 的「未实测项」。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installOcrWorker, OCR_WORKSPACE, stage1Prompt, stage2Prompt } from '../src/host/ocr-worker.js';

const settings = {
  read: () => ({
    ocrAgent: true,
    ocrPreset: 'standard',
    ocrStage2Preset: 'ocr-review',
    ocrAutoOpen: true,
    ocrAllowCodeEdit: true,
    ocrTeam: true,
    ocrTestTimeoutS: 1800,
    ocrStage1TimeoutS: 3600,
    ocrStage2TimeoutS: 7200,
  }),
};

const repo = process.cwd();
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-ocr-host-'));

const prompts = [];
const renames = [];
const approvals = [];
const restrictions = [];
const teamEnables = [];
const agentCreatedHandlers = [];
const writableGrants = [];
const sessionPosts = [];
const creates = [];
const workspaceCreates = [];
const workspaces = [];
const sessions = {};
let stage1Session = null;
let stage2Session = null;

const batch1 = {
  id: 'b1',
  state: 'stage1',
  collection: 'co',
  books: [{ doc_id: 'd1', slug: 'bk1', title: 'Book One', pdf: '/tmp/x.pdf', status: 'pending' }],
};
const batch2 = {
  id: 'b2',
  state: 'stage2',
  collection: 'co',
  books: [{
    doc_id: 'd2',
    slug: 'bk2',
    title: 'Book Two',
    pdf: '/tmp/y.pdf',
    status: 'ocr_done',
    run_dir: path.join(scratch, 'd2-run'),
  }],
};
const batch3 = {
  id: 'b3',
  state: 'stage2',
  stage2_round: 2,
  collection: 'co',
  books: [{
    doc_id: 'd3',
    slug: 'bk3',
    title: 'Book Three',
    pdf: '/tmp/z.pdf',
    status: 'ocr_done',
    reopened_round: 2,
    previous_round: {
      round: 1,
      status: 'parked',
      park_reason: 'carried_over: markers:missing 缺少 15 个页标',
      fixes_count: 4,
      qa: { summary: '5/6' },
      verify: { ok: false, findings: [{ id: 'markers:missing' }] },
      release: null,
    },
  }],
};

const workspaceRegistry = {
  async resolveByPath(target) {
    return workspaces.find((row) => row.path === target);
  },
  async create(target, title) {
    const found = workspaces.find((row) => row.path === target);
    if (found) return found;
    const row = { id: `ws-${workspaces.length + 1}`, path: target, title };
    workspaces.push(row);
    workspaceCreates.push({ path: target, title });
    return row;
  },
};

const controller = {
  async create(req) {
    creates.push(req);
    return { sessionId: `sess-${creates.length}` };
  },
  async rename(req) {
    renames.push(req);
    return { title: req.title, seq: 1 };
  },
  async resolveAgent(sessionId) {
    // 真实契约：{ agent } | { error }。
    return {
      agent: {
        id: sessionId,
        session: {
          id: sessionId,
          append(type, payload) { approvals.push({ type, payload }); },
        },
        ctx: {
          tools: {
            definitions() {
              return [{ name: 'read' }, { name: 'bash' }, { name: 'web_fetch' }];
            },
            restrict(filter) { restrictions.push(filter); },
          },
        },
      },
    };
  },
  async prompt(req, signal) {
    assert.equal(typeof signal?.throwIfAborted, 'function', 'prompt 必须收到 AbortSignal');
    signal.throwIfAborted();
    prompts.push(req);
    return { accepted: true };
  },
  async state() {
    return { running: false };
  },
};

const sandboxPolicy = {
  registerWritableRoot(session, directory) {
    writableGrants.push({ sessionId: session && session.id, directory });
    return () => {};
  },
};

const agentTeams = {
  async setEnabled(agent, enabled) {
    teamEnables.push({ sessionId: agent && agent.id, enabled });
  },
};

const ctx = {
  get(name) {
    if (name === 'sessionController') return controller;
    if (name === 'workspaceRegistry') return workspaceRegistry;
    if (name === 'sandboxPolicy') return sandboxPolicy;
    if (name === 'agentTeams') return agentTeams;
    return null;
  },
  on(event, handler) {
    if (event === 'agent/created') agentCreatedHandlers.push(handler);
    return () => {};
  },
};

async function callDaemon(method, sub, body) {
  if (method === 'GET' && sub === '/ocr/batches?active=1') {
    return {
      batches: [
        { ...batch1, stage1_session_id: stage1Session },
        { ...batch2, stage2_session_id: stage2Session },
      ],
    };
  }
  if (method === 'GET' && sub === '/ocr/batches/b1') return { ...batch1, stage1_session_id: stage1Session };
  if (method === 'GET' && sub === '/ocr/batches/b2') return { ...batch2, stage2_session_id: stage2Session };
  if (method === 'POST' && sub === '/ocr/batches/b1/sessions') {
    sessionPosts.push(body);
    stage1Session = body.stage1_session_id;
    return { ok: true };
  }
  if (method === 'POST' && sub === '/ocr/batches/b2/sessions') {
    sessionPosts.push(body);
    stage2Session = body.stage2_session_id;
    return { ok: true };
  }
  throw new Error(`unexpected daemon call ${method} ${sub}`);
}

const disposed = installOcrWorker({ ctx, callDaemon, settings, log: () => {} });
const deadline = Date.now() + 2000;
while (prompts.length < 2 && Date.now() < deadline) {
  await new Promise((resolve) => setTimeout(resolve, 10));
}
assert.equal(agentCreatedHandlers.length, 1, '应注册 agent/created 监听，给团队子代理补限制');
agentCreatedHandlers[0]({
  agent: {
    id: 'child-1',
    session: { header: { id: 'child-1', parentSession: 'sess-2' } },
    ctx: {
      tools: {
        definitions() {
          return [{ name: 'read' }, { name: 'bash' }, { name: 'web_fetch' }, { name: 'subagent' }];
        },
        restrict(filter) { restrictions.push(filter); },
      },
    },
  },
});
await new Promise((resolve) => setTimeout(resolve, 0));
await disposed.dispose();
fs.rmSync(scratch, { recursive: true, force: true });

assert.equal(creates.length, 2, '两个阶段各建一个会话');
assert.deepEqual(Object.keys(creates[0]).sort(), ['agentPreset', 'workspaceId'], '阶段 1 应传 workspaceId');
assert.deepEqual(Object.keys(creates[1]).sort(), ['agentPreset', 'workspaceId'], '阶段 2 应传 workspaceId');
assert.equal(creates[0].workspaceId, 'ws-1');
assert.equal(creates[1].workspaceId, 'ws-1', '两个阶段共用同一个 OCR 工作区');
assert.equal(creates[0].agentPreset, 'standard');
assert.equal(creates[1].agentPreset, 'ocr-review', '阶段 2 必须用无 bash/网络的 ocr-review preset');
assert.equal(workspaceCreates.length, 1, '两个阶段只注册一个 workspace');
assert.equal(workspaceCreates[0].path, fs.realpathSync(OCR_WORKSPACE));
assert.equal(writableGrants.length, 1, '阶段 1 应额外授权仓库写');
assert.equal(writableGrants[0].sessionId, 'sess-1');
assert.equal(writableGrants[0].directory, fs.realpathSync(repo));
assert.equal(renames.length, 2, '两个阶段各重命名一次');
assert.match(renames[0].title, /OCR 阶段1 · b1/);
assert.match(renames[1].title, /OCR 阶段2 · b2/);
assert.equal(approvals.length, 2, '两个会话都应把审批策略写成 never');
assert.deepEqual(approvals[0], { type: 'approval/policy', payload: { policy: 'never' } });
assert.deepEqual(teamEnables, [
  { sessionId: 'sess-1', enabled: true },
  { sessionId: 'sess-2', enabled: true },
], '两个阶段都应打开 Agent Teams');
assert.equal(restrictions.length, 2, '阶段 2 根会话和团队子代理都应限制工具');
assert.ok(restrictions[0].deny.includes('bash'), '阶段 2 应禁用 bash');
assert.ok(restrictions[0].deny.includes('web_fetch'), '阶段 2 应禁用网络工具');
assert.ok(!restrictions[0].deny.includes('read'), '阶段 2 仍应能读页图');
assert.ok(!restrictions[0].deny.includes('subagent'), '阶段 2 应允许团队子代理');
assert.ok(restrictions[1].deny.includes('bash'), '阶段 2 子代理也应禁用 bash');
assert.ok(restrictions[1].deny.includes('web_fetch'), '阶段 2 子代理也应禁用网络');
assert.ok(!restrictions[1].deny.includes('read'), '阶段 2 子代理仍应能读页图');
assert.equal(sessionPosts.length, 2, '两个 sessionId 都应回写');
assert.deepEqual(sessionPosts[0], { stage1_session_id: 'sess-1' });
assert.deepEqual(sessionPosts[1], { stage2_session_id: 'sess-2' });
assert.equal(prompts.length, 2, '两个阶段各发一条提示');
assert.match(prompts[0].content[0].text, /OCR 阶段 1/);
assert.match(prompts[0].content[0].text, /b1/);
assert.match(prompts[0].content[0].text, new RegExp(`${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/tests/ocr_core\\.py`));
assert.match(prompts[1].content[0].text, /kb_ocr_review/);
assert.match(prompts[1].content[0].text, /没有 bash \/ 网络工具/);

const s1 = stage1Prompt(batch1, settings.read());
const s2 = stage2Prompt(batch2, settings.read());
const s3 = stage2Prompt(batch3, settings.read());
assert.match(s1, /kb_ocr_stage1_done/);
assert.match(s1, /test_timeout_s: 1800/);
assert.match(s1, /先侦察/, '阶段 1 应先侦察再改代码');
assert.match(s1, /3 类页面/, '阶段 1 应要求三类页面验证');
assert.match(s1, /图表/, '阶段 1 应覆盖非乐谱内容');
assert.match(s1, /假阳性/, '阶段 1 应提醒检测器假阳性');
assert.match(s1, /Agent Teams/, '阶段 1 应提醒可用团队协作');
assert.match(s2, /kb_ocr_review/);
assert.match(s2, /kb_ocr_archive/);
assert.match(s2, /QA 是绊线/, '阶段 2 应把 QA 当绊线而非分数');
assert.match(s2, /A\/B\/C\/D/, '阶段 2 应要求四类残差分诊');
assert.match(s2, /外部转引/, '阶段 2 应明确 D 类不修');
assert.match(s2, /图表/, '阶段 2 应覆盖非乐谱内容');
assert.match(s2, /Agent Teams/, '阶段 2 应提醒可用团队协作');
assert.match(s2, /kb_ocr_page_map/, '阶段 2 应能重建合成页标');
assert.match(s2, /kb_ocr_duplicates/, '阶段 2 应能解除重复页误报');
assert.match(s2, /不要直接 park/, '结构项不应一看到就 park');
assert.ok(s2.length > 200, '阶段 2 提示不应为空');
assert.doesNotMatch(s2, /第 2 轮/, '第 1 轮不应带重开交接');
assert.match(s3, /第 2 轮/, '重开轮次应写进标题');
assert.match(s3, /上一轮交接/, '重开应带上一轮结论');
assert.match(s3, /bk3/, '重开交接应逐本列出');
assert.match(s3, /5\/6/, '重开交接应带上一轮 QA');
assert.match(s3, /markers:missing/, '重开交接应带上一轮 finding');
assert.match(s3, /carried_over/, '重开应要求 carried_over park');
assert.match(s3, /release_ready/, '重开应要求标出可放行项');
assert.match(s3, /只处理 .*reopened_round/, '重开应只处理本轮重开的书');
assert.match(s3, /kb_ocr_page_map/, '重开应要求先补合成页标');
assert.match(s3, /kb_ocr_duplicates/, '重开应要求先解除重复页误报');

console.log('OCR Host 会话层契约：9 项通过');
