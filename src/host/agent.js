/**
 * agent 集成层：把知识库挂给**每一个**会话。
 *
 * 三件事：
 *   1. systemPrompt 段：告诉 agent 这个工作区有本地知识库、什么时候该去查；
 *   2. 宿主工具：kb_search / kb_get / kb_note_save / kb_jump，以及学习线的
 *      kb_learning_resume / kb_learning_bind / kb_learning_train；
 *   3. 全局开关（设置页）：关掉时提示与工具一起下线，agent 完全看不到。
 *
 * 注意：这里的工具跑在 DSH host 进程里，数据仍由 daemon 唯一写入，
 * 所以走的还是同一条 HTTP 契约（和服务端面板完全同一套代码路径）。
 */

import { createNoteDrafts } from './note-drafts.js';
import {
  assembleCrossSearch,
  formatCrossStatus,
  CROSS_SEARCH_TIMEOUT_MS,
  withTimeout
} from './retrieval.js';

const PROMPT_NAME = 'knowledge-butler:library';
const LEARNING_PROMPT_NAME = 'knowledge-butler:learning';

/**
 * 从各种可能的 exec/context 形状里取会话 id：工具里是 `exec.agent.id`，
 * 系统提示段的 context 是 `assembleContextFor(agent)` 造的 `{agent, scope: agent}`，
 * 也就是 `context.agent.id`。两处都对不上时回空串（按「全部资料库」处理）。
 */
function sessionIdOf(carrier) {
  const agent = carrier && carrier.agent;
  const candidates = [
    agent && agent.id,
    carrier && carrier.sessionId,
    carrier && carrier.session && carrier.session.id,
    carrier && carrier.id && typeof carrier.id === 'string' ? carrier.id : null,
  ];
  for (const value of candidates) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/**
 * 书页 → PDF 页的纯函数兜底：优先逐页映射，其次 page_offset，绝不按
 * `spread` 猜。daemon 的 /pdfinfo?page=N 已经返回 pdf_page 时不会走到这里；
 * 这个函数给旧 daemon / 单测用。
 */
export function pdfPageForJump(info, page) {
  if (!info || !Number.isFinite(Number(page))) return null;
  const number = Number(page);
  if (number <= 0) return null;
  const mapping = info.book_to_pdf;
  if (mapping && typeof mapping === 'object') {
    const key = String(number);
    if (Object.prototype.hasOwnProperty.call(mapping, key)) {
      const mapped = Number(mapping[key]);
      return Number.isFinite(mapped) && mapped > 0 ? mapped : null;
    }
  }
  const offset = info.page_offset || {};
  const kind = offset.kind || 'same';
  if (kind === 'offset') {
    const delta = Number(offset.delta);
    // 与 pdflink.book_page_to_pdf 一致：pdf = book - delta。
    return Number.isFinite(delta) ? number - delta : null;
  }
  if (kind === 'same') return number;
  return null;
}

/**
 * 拼系统提示段。**必须是同步纯函数**：DSH 每步装配 prompt 时对 section.text
 * 只做 `section.text(context)` 取值，不 await（见 dsh-system-prompt 的
 * assemble()/interpolate()）。返回 Promise 会让 harness 在
 * `renderPrompt → interpolate → text.indexOf('{{')` 处崩成
 * 「text.indexOf is not a function」。
 *
 * 所以这里只读后台刷新的健康快照；快照还没到（冷启动、daemon 未起）时也要
 * 能给出「有库、先查库」的引导，只是不列具体仓库名。
 */
/**
 * 这一句话是「本会话能查哪个库」。用户在对话页状态条里选的范围是**硬约束**：
 * 不写进提示里，模型就会照老习惯问「要不要查另一个库」，然后拿到一份被忽略参数的结果。
 */
function scopeLine(scope) {
  if (!scope || scope.mode !== 'one' || !scope.collection) {
    return '本会话资料库范围：**全部资料库**。`kb_search` 默认跨库合并结果（命中会标出所属库）；只想看某一个库时传 `collection`。';
  }
  const name = scope.collection_name || scope.collection;
  return [
    `本会话资料库范围：**只有「${name}」**（用户在对话页里选的，工具会忽略你传的其它库）。`,
    `如果改用 \`mcp__kb__*\` 系列工具，也要把 \`collection\` 传成「${name}」，别去查别的库。`,
    `这个库里没有的内容就直说「这个库里没有」；要换库得请用户在上方的知识库下拉里切换，不要假装查过别的库。`,
  ].join('');
}

function promptText(settings, health, scope) {
  if (!settings.agentTools || !settings.agentPrompt) return '';
  const stores = (health && Array.isArray(health.stores) && health.stores) || [];
  const names = [];
  for (const store of stores) {
    const cols = (store.collections || []).map((c) => c.id || c.collection_id || c.name).filter(Boolean);
    names.push(`${store.name || '仓库'}${cols.length ? `(${cols.join(' / ')})` : ''}`);
  }
  const defaultStore = (health && health.default_store) || (stores[0] && (stores[0].name || stores[0].store_id)) || '';
  const degraded = health && Array.isArray(health.degraded) ? health.degraded : [];
  const noVector = degraded.includes('no-embedding');
  const libraryLine = names.length
    ? `用户在这台机器上有一个本地知识库：${names.join('；')}。${defaultStore ? `默认仓库是「${defaultStore}」。` : ''}`
    : '用户在这台机器上有一个本地知识库（「知识管家」）。';
  return [
    '## 本地知识库（知识管家）',
    libraryLine,
    scopeLine(scope),
    '凡涉及这些主题的事实性问题（人物、作品、术语、谱例位置、页码、引文），',
    '**先查库再回答**：调用 `kb_search` 检索，再用 `kb_get` 读到确切页面。',
    '引用一律写成「slug + 书页」的形式（例如 `bach_precepts_1994 p.49` 或 `[[bach_precepts_1994#p49]]`，slug 与页码都照抄工具结果），绝不自己编页码。',
    '查不到时直说「库里没有」，不要用常识补一段看起来像引文的段落。',
    noVector
      ? '（当前没有配置向量模型，检索只走关键词/字面匹配，命中率偏低但结果仍然可核对。）'
      : '',
    settings.noteSuggest
      ? '当一次讨论产生了值得长期保存的结论时，可以调用 `kb_note_save` 生成笔记草稿并请用户在对话页确认；该工具绝不正式保存，不能声称已存成笔记。正文要自洽、带引用，不要整段抄对话。'
      : '',
    '需要把「书页」换算成 PDF 页、或要确认某页有没有谱例时，用 `kb_jump`。',
    '如果这一页是要让用户自己回看或对照的，调用 `kb_jump` 时带 `recommend: true`，宿主会把它收进本对话的「PDF 跳转」列表；只是自己核对、不打算让用户看的页不要带。',
    '引用时同时写书页与 PDF 页（`slug p.书页（PDF p.PDF页）`）；要让用户回看时先用 `kb_jump` 核对并带 `recommend: true`，并用「跳到/回看/见」这类明确措辞，不要输出链接或 HTML。',
  ]
    .filter(Boolean)
    .join('\n');
}

function textBlocks(text) {
  return [{ type: 'text', text: String(text || '') }];
}

export function formatSearch(value) {
  const results = (value && value.results) || [];
  if (!results.length) {
    return '没有命中。可以换关键词（书名、人名、术语、原文片段），或直接说明库里没有。';
  }
  const lines = results.map((hit, index) => {
    // 服务端 P0 会给命中补 pdf_page / anchor；同时标出来，模型才不容易把
    // PDF 页当书页引用（两个页号都在，引用时可以双写）。
    const pdfPage = Number(hit.pdf_page);
    const where = hit.page
      ? `p.${hit.page}` +
        (Number.isFinite(pdfPage) && pdfPage > 0 ? ` → PDF ${pdfPage}` : '') +
        (hit.anchor ? ` · ${hit.anchor}` : '')
      : hit.heading || '';
    // 无页码时是文档级引用 [[slug]]，不能产出 [[slug#]]（P1-M1）。
    const cite = hit.page ? `[[${hit.slug}#p${hit.page}]]` : `[[${hit.slug}]]`;
    // 跨库检索时命中带 collection，标出来才知道这条来自哪个库（也方便后续限定）。
    const from = hit.collection ? `〔${hit.collection}〕` : '';
    const head = `${index + 1}. ${cite} ${hit.title || ''} ${where}${from}`.trim();
    const snippet = (hit.snippet || '').replace(/\s+/g, ' ').slice(0, 400);
    return `${head}\n   ${snippet}`;
  });
  const tail = [];
  if (value && value.degraded && value.degraded.length) tail.push(`降级：${value.degraded.join(' / ')}`);
  return `${lines.join('\n')}${tail.length ? `\n\n${tail.join('\n')}` : ''}`;
}

// ---------------------------------------------------------------------------
// kb_activity：给对话页的数（不用 LLM、纯计数）
// ---------------------------------------------------------------------------

/** 每会话保留最近多少条工具调用记录（进程退出即丢，够 UI 用就行）。 */
const ACTIVITY_RECENT = 20;
/** 最多记多少个会话（长期运行的进程里别无限长）。 */
const ACTIVITY_SESSIONS = 200;
/** 拿不到 turn 号时的兜底：隔了这么久没调用过 kb_*，就当换了一轮。 */
const TURN_IDLE_MS = 90_000;

const WIKI_CITE = /\[\[[^\]\n]{1,200}\]\]/g;
/** 形如 `C011 p.49` / `bach_precepts_1994 p.49` 的引用（不含被 [[...]] 包住的）。 */
const PAGE_CITE = /(?:^|[\s(（[，,;；、])[A-Za-z0-9][A-Za-z0-9_.-]{0,63}\s+p\.\d{1,4}(?!\d)/g;

/**
 * 数一段工具返回文本里有几处可复核引用。
 * 与系统提示里约定的两种写法对齐：`slug p.N` 与 `[[slug#pN]]`。
 * 先数 [[...]] 再从文本里抹掉，避免同一处引用被算两遍。
 */
export function countCitations(text) {
  const value = String(text || '');
  if (!value) return 0;
  const wiki = value.match(WIKI_CITE) || [];
  const rest = wiki.length ? value.replace(WIKI_CITE, ' ') : value;
  const pages = rest.match(PAGE_CITE) || [];
  return wiki.length + pages.length;
}

/**
 * 进程内活动计数：{sessionId → {searches, cites, turn}}，外加最近 20 条记录。
 *
 * searches / cites 是**本轮**的数（turn 变了就归零），因为对话页要回答的是
 * 「这一轮查了几条、引了几页」，不是历史总量。turn 号来自 Session 的
 * turn/start 投影；拿不到时退回「静默超过 TURN_IDLE_MS 算新一轮」的兜底，
 * 保证客户端记住 turnId 去重建议条这个用法不会失效。
 */
export function createActivity({ limit = ACTIVITY_RECENT } = {}) {
  const sessions = new Map();

  function empty(turn = 0) {
    return { searches: 0, cites: 0, turn, at: 0, recent: [] };
  }

  /**
   * 记一次工具调用。
   * @param {{sessionId?: string, turn?: number, tool?: string, text?: string, at?: number}} input
   * @returns {{searches:number, cites:number, turn:number}|null} 记完后的本轮快照
   */
  function note({ sessionId, turn, tool, text, at = Date.now() } = {}) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!sid) return null;
    let bucket = sessions.get(sid);
    if (!bucket) {
      bucket = empty();
      sessions.set(sid, bucket);
      if (sessions.size > ACTIVITY_SESSIONS) sessions.delete(sessions.keys().next().value);
    }
    const numbered = Number.isFinite(turn) && turn > 0 ? Math.floor(turn) : 0;
    const nextTurn = numbered || (bucket.at && at - bucket.at > TURN_IDLE_MS ? bucket.turn + 1 : bucket.turn || 1);
    if (nextTurn !== bucket.turn) {
      bucket.turn = nextTurn;
      bucket.searches = 0;
      bucket.cites = 0;
    }
    const cites = countCitations(text);
    if (tool === 'kb_search') bucket.searches += 1;
    bucket.cites += cites;
    bucket.at = at;
    bucket.recent.push({ tool: tool || '', cites, at });
    if (bucket.recent.length > limit) bucket.recent.splice(0, bucket.recent.length - limit);
    return { searches: bucket.searches, cites: bucket.cites, turn: bucket.turn };
  }

  /** 读某个会话的本轮快照；没记过就是 0。 */
  function read(sessionId) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const bucket = sid ? sessions.get(sid) : null;
    if (!bucket) return { searches: 0, cites: 0, turn: 0 };
    return { searches: bucket.searches, cites: bucket.cites, turn: bucket.turn };
  }

  function clear(sessionId) {
    if (sessionId === undefined) sessions.clear();
    else sessions.delete(String(sessionId));
  }

  return { note, read, clear, size: () => sessions.size };
}


/** 学习线状态的可读文本：工具结果与「无绑定」都走这里，保持口径一致。 */
function formatLearningState(result) {
  if (!result || typeof result !== 'object') return '学习线状态不可用。';
  if (result.status === 'needs_choice') {
    const rows = (result.candidates || [])
      .map((item) => `- ${item.line_id}（${item.status || 'active'}，current=${item.current_concept_id || '未设'}）`)
      .join('\n');
    return [
      `检测到 ${(result.candidates || []).length} 条活跃学习线，不能替你决定：`,
      rows,
      '先问用户要续哪条线，再用 kb_learning_bind({ line_id }) 绑定；未确认前不要记录训练事件。'
    ].filter(Boolean).join('\n');
  }
  if (result.status === 'not_found') {
    return `学习线 ${result.line_id || ''} 不存在（可能已删除）。先 kb_learning_resume 看当前可用学习线，或让用户指定。`;
  }
  if (result.status === 'empty') {
    return '当前没有绑定学习线，也没有活跃学习线。可以正常检索/阅读；需要记录学习进度时先让用户指定或创建学习线再绑定。';
  }
  if (result.status === 'unbound') {
    return '当前会话已显式解绑学习线，不再自动续学。需要继续时让用户指定学习线后用 kb_learning_bind({ line_id }) 重新绑定；解绑不影响同工作区其他会话。';
  }
  const line = result.line || {};
  const concept = result.current_concept || {};
  const domain = result.current_domain || {};
  const rows = [
    `学习线：${line.line_id || '?'}（${line.status || 'active'}，source=${result.source || 'resolved'}）`,
    line.current_position && typeof line.current_position === 'object'
      ? `当前位置：${JSON.stringify(line.current_position)}`
      : '',
    concept.concept_id ? `当前知识点：${concept.title || concept.concept_id}（${concept.concept_id}）` : '',
    domain.domain_id ? `当前领域：${domain.title || domain.domain_id}` : '',
    Array.isArray(result.progress) && result.progress.length
      ? `掌握：${result.progress
          .slice(0, 4)
          .map((item) => {
            const scope = item.scope || item.scope_key || '';
            const effective = item.effective || {};
            const score = effective.score ?? item.effective_score;
            return `${scope}:${score == null ? '未评估' : Number(score).toFixed(2)}`;
          })
          .join('；')}`
      : '',
    Array.isArray(result.recent_events) && result.recent_events.length
      ? `最近训练：${result.recent_events
          .slice(0, 3)
          .map((event) => `${event.kind || 'practice'}:${event.delta == null ? '' : event.delta}`)
          .filter(Boolean)
          .join('；')}`
      : ''
  ].filter(Boolean);
  rows.push(
    '记录训练用 kb_learning_train，必须带 evidence（实际练习/讲解/用户确认的成果）；检索和阅读不算掌握。'
  );
  return rows.join('\n');
}

/**
 * 每次 install 创建一份：工具里写、/session/{sid}/state 里读，卸载后随实例丢弃。
 * @param {{scope?: {read:Function}}} options.scope 会话级资料库作用域（src/host/scope.js）
 */
export function installAgentLayer({ ctx, callDaemon, settings, log, scope = null, noteDrafts = createNoteDrafts(), recordJump = null, activity = createActivity(), learning = null }) {
  const disposes = [];
  const disposeAll = () => {
    while (disposes.length) {
      const off = disposes.pop();
      try {
        if (typeof off === 'function') off();
      } catch (err) {
        log('agent-layer-dispose-failed', { message: String(err && err.message ? err.message : err) });
      }
    }
  };
  try {
  let cachedHealth = null;
  let healthAt = 0;

  /**
   * 取宿主服务：用 ctx.get() 而不是 ctx.x —— 后者在未声明 inject 时直接抛错，
   * 而知识管家在缺少某些服务的旧版本 DSH 上仍应能降级运行（只丢 agent 集成）。
   */
  function svc(name) {
    try {
      if (ctx && typeof ctx.get === 'function') {
        const found = ctx.get(name);
        if (found) return found;
      }
    } catch {
      /* 没这个服务 */
    }
    try {
      return ctx ? ctx[name] : null;
    } catch {
      return null;
    }
  }

  // ---- 健康快照：异步刷新、同步读取 ---------------------------------
  // 工具的 execute() 是异步的，可以等；但系统提示段不能等（见 promptText 注释）。
  // 于是把「拉 /health」收敛到 refreshHealth() 里，后台定时刷新，
  // 装配 prompt 时只读 cachedHealth 这一份快照。
  const HEALTH_TTL_MS = 15_000;
  const HEALTH_POLL_MS = 60_000;
  let refreshing = null;

  async function fetchHealth() {
    try {
      const data = await callDaemon('GET', '/health');
      if (data && typeof data === 'object') {
        cachedHealth = data;
        healthAt = Date.now();
      }
    } catch (err) {
      log('agent-health-failed', { message: String(err && err.message ? err.message : err) });
    }
    return cachedHealth;
  }

  /** 并发安全的刷新：同一时刻只跑一个请求，工具与提示段共用。 */
  function refreshHealth() {
    if (!refreshing) {
      refreshing = fetchHealth().finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  /** 异步取健康信息（工具调用用）：快照过期就等一次刷新。 */
  async function health() {
    if (cachedHealth && Date.now() - healthAt < HEALTH_TTL_MS) return cachedHealth;
    return refreshHealth();
  }

  /** 同步取健康快照（系统提示段用）：没有快照就顺手点一次后台刷新，绝不阻塞。 */
  function healthSnapshot() {
    if (!cachedHealth && !refreshing) void refreshHealth();
    return cachedHealth;
  }

  /**
   * 读本会话选定的资料库范围。scope 缺失（老版本注入/测试）时按「全部资料库」处理。
   * 记录坏了也不抛：查库失败比越界查询更糟。
   */
  function scopeOf(carrier) {
    const fallback = { mode: 'all' };
    if (!scope || typeof scope.read !== 'function') return fallback;
    try {
      const value = scope.read(sessionIdOf(carrier));
      return value && typeof value === 'object' ? value : fallback;
    } catch (err) {
      log('agent-scope-failed', { message: String(err && err.message ? err.message : err) });
      return fallback;
    }
  }

  /** 某仓库下的资料库列表（跨库检索/跨库找文档用）。 */
  function collectionsOf(info, storeKey) {
    const stores = (info && info.stores) || [];
    const store =
      stores.find((s) => (s.store_id || s.id) === storeKey || s.name === storeKey) || stores[0] || {};
    return (store.collections || [])
      .map((col) => ({
        id: col.id || col.collection_id || col.name,
        name: col.name || col.collection_id || col.id,
      }))
      .filter((col) => col.id);
  }

  /**
   * 解析这次调用要打哪个资料库。
   *
   * 会话里选了「只有 X」时，X 是硬约束：忽略模型传的 collection（提示段里已经说明了），
   * 返回的 locked 让调用方在结果里写明「本会话限定」。
   *
   * @returns {Promise<{store:string, collection:string|null, collectionName:string, locked:boolean, scope:object}>}
   */
  async function target(collection, exec) {
    const info = await health();
    if (!info) throw new Error('知识管家 daemon 不可用，先打开面板确认服务在运行');
    const stores = info.stores || [];
    if (!stores.length) throw new Error('还没有任何仓库，先在知识管家面板里创建或加入一个');
    const storeId = info.default_store || stores[0].store_id || stores[0].id;
    const storeName = (stores.find((s) => (s.store_id || s.id) === storeId) || {}).name;
    const bound = scopeOf(exec);
    if (bound.mode === 'one' && bound.collection) {
      return {
        store: bound.store || storeName || storeId,
        collection: bound.collection,
        collectionName: bound.collection_name || bound.collection,
        locked: true,
        scope: bound,
      };
    }
    if (collection) {
      const cols = collectionsOf(info, storeName || storeId);
      const match = cols.find((col) => col.id === collection || col.name === collection);
      return {
        store: storeName || storeId,
        collection,
        collectionName: (match && match.name) || collection,
        locked: false,
        explicit: true,
        scope: bound,
      };
    }
    const store = stores.find((s) => (s.store_id || s.id) === storeId) || stores[0];
    const cols = store.collections || [];
    const first = cols[0] || {};
    const collectionId = first.id || first.collection_id || first.name || null;
    return {
      store: store.name || storeId,
      collection: collectionId,
      collectionName: first.name || collectionId || '',
      locked: false,
      explicit: false,
      scope: bound,
    };
  }

  /** 开关读取失败时按「关」处理：when() 抛错会直接打断整个 step 的工具装配。 */
  const enabled = () => {
    try {
      return Boolean(settings.read().agentTools);
    } catch (err) {
      log('agent-settings-failed', { message: String(err && err.message ? err.message : err) });
      return false;
    }
  };

  const systemPrompt = svc('systemPrompt');
  const tools = svc('tools');
  /** 学习提示探测节流：没有本地快照时别每一步都去问 daemon。 */
  const learningProbe = new Map();
  const LEARNING_PROBE_MS = 8_000;

  /**
   * 这次调用允许在哪几个资料库里按 slug 找资料。
   * 锁定了就只有一个；模型点名了也只有一个；「全部资料库」且没点名才逐个找。
   */
  async function candidateCollections(pick) {
    if (pick.locked || pick.explicit) {
      return [{ id: pick.collection, name: pick.collectionName }];
    }
    const info = await health();
    const cols = collectionsOf(info, pick.store);
    return cols.length ? cols : [{ id: pick.collection, name: pick.collectionName }];
  }

  /** 按 slug 找资料；跨库重名必须报歧义，不能静默选第一本。 */
  async function findDocBySlug(slug, pick) {
    const cols = await candidateCollections(pick);
    const matches = [];
    for (const col of cols) {
      if (!col.id) continue;
      let docs = [];
      try {
        const listing = await callDaemon(
          'GET',
          `/collections/${encodeURIComponent(col.id)}/docs?store=${encodeURIComponent(pick.store || '')}`,
        );
        docs = (listing && listing.docs) || [];
      } catch (err) {
        // 单个库列不出来不影响其它库；真的都失败时下面会报「没有」。
        continue;
      }
      for (const hit of docs.filter((doc) => doc && doc.slug === slug)) {
        matches.push({ doc: hit, collectionId: col.id, collectionName: col.name || col.id });
      }
    }
    const unique = [...new Map(matches.map((item) => [`${item.collectionId}|${item.doc.doc_id}`, item])).values()];
    if (unique.length > 1) {
      const error = new Error(`slug「${slug}」在多个资料库中重名（${unique.map((item) => item.collectionName).join(' / ')}），请先限定 collection`);
      error.code = 'ambiguous_slug';
      throw error;
    }
    return unique[0] || null;
  }

  /** 显式 doc_id 也只能在当前 scope 的资料清单里解析。 */
  async function findDocById(docId, pick) {
    const cols = await candidateCollections(pick);
    const matches = [];
    for (const col of cols) {
      if (!col.id) continue;
      const listing = await callDaemon('GET', `/collections/${encodeURIComponent(col.id)}/docs?store=${encodeURIComponent(pick.store || '')}`);
      for (const hit of (listing.docs || []).filter((doc) => doc && doc.doc_id === docId)) {
        matches.push({ doc: hit, collectionId: col.id, collectionName: col.name || col.id });
      }
    }
    const unique = [...new Map(matches.map((item) => [`${item.collectionId}|${item.doc.doc_id}`, item])).values()];
    if (unique.length > 1) {
      const error = new Error(`doc_id「${docId}」在当前范围有歧义，请先限定 collection`);
      error.code = 'ambiguous_doc_id';
      throw error;
    }
    return unique[0] || null;
  }

  // ---- 活动计数 -----------------------------------------------------
  /**
   * 这次工具调用属于哪个会话（ToolExecution.agent 就是 { id: SessionId }）。
   * turn 号优先取 Session 的 turn/start 投影；任何一个服务不可用都退回 0，
   * 由 kbActivity 的时间兜底决定「是不是新一轮」。
   */
  function currentTurn(exec) {
    const sid = exec && exec.agent && exec.agent.id ? String(exec.agent.id) : '';
    let turn = 0;
    if (!sid) return { sessionId: '', turn };
    try {
      const sessions = svc('sessions');
      const agents = svc('agents');
      const session = sessions && typeof sessions.get === 'function' ? sessions.get(sid) : null;
      if (session && agents && typeof agents.turnBoundaryOf === 'function') {
        const boundary = agents.turnBoundaryOf(session);
        if (boundary && Number.isFinite(boundary.lastTurn)) turn = boundary.lastTurn;
      }
    } catch {
      /* 老版本 DSH 没有 sessions/agents：不影响工具结果，只是 turn 号缺席 */
    }
    return { sessionId: sid, turn };
  }

  /** 计数是旁路：任何异常都吞掉，绝不能因为统计把工具调用打挂。 */
  function recordActivity(exec, tool, text) {
    try {
      const who = currentTurn(exec);
      if (!who.sessionId) return;
      activity.note({ sessionId: who.sessionId, turn: who.turn, tool, text });
    } catch (err) {
      log('agent-activity-failed', { message: String(err && err.message ? err.message : err) });
    }
  }


  /** 学习线挂在「仓库」层：沿用同一个会话作用域解析，避免锁定的库和训练数据对不上。 */
  async function learningStoreFor(exec) {
    try {
      const pick = await target('', exec);
      return pick && pick.store ? String(pick.store) : '';
    } catch (err) {
      log('agent-learning-store-failed', { message: String(err && err.message ? err.message : err) });
      return '';
    }
  }

  /** 学习类工具也是「活动」：成功解析后顺手推进 LineState 的 last_active_at。 */
  function touchLearning(exec) {
    if (!learning) return;
    try {
      const sid = sessionIdOf(exec);
      if (sid) void learning.touch({ sessionId: sid });
    } catch (err) {
      log('agent-learning-touch-failed', { message: String(err && err.message ? err.message : err) });
    }
  }

  // ---- 系统提示 -----------------------------------------------------
  if (systemPrompt && typeof systemPrompt.section === 'function') {
    disposes.push(
      systemPrompt.section({
        name: PROMPT_NAME,
        order: 60,
        // 同步！绝不能是 async：DSH 不 await section.text（会抛 text.indexOf is not a function）。
        // 同时兜住「任何意外都返回 string」，提示段的异常不该拖垮整个会话。
        // context 是 assembleContextFor(agent) 造的 {agent, scope, signal}：拿 agent.id 才能
        // 说出「本会话只查哪个库」。老版本 DSH 或测试传空对象时退回「全部资料库」。
        text: (context) => {
          try {
            return String(promptText(settings.read(), healthSnapshot(), scopeOf(context)) ?? '');
          } catch (err) {
            log('agent-prompt-failed', { message: String(err && err.message ? err.message : err) });
            return '';
          }
        },
      }),
    );
  }

  // 学习线提示：和库提示分开一段，没绑定时整段为空，不占系统提示体积。
  if (systemPrompt && typeof systemPrompt.section === 'function' && learning) {
    disposes.push(
      systemPrompt.section({
        name: LEARNING_PROMPT_NAME,
        order: 61,
        text: (context) => {
          try {
            if (!enabled()) return '';
            const sid = sessionIdOf(context);
            if (!sid) return '';
            const text = String(learning.promptText(sid) ?? '');
            if (text) return text;
            // 本地还没有快照：后台解析一次，下一轮提示就能带上；节流避免每步都问 daemon。
            const at = learningProbe.get(sid) || 0;
            if (Date.now() - at > LEARNING_PROBE_MS) {
              learningProbe.set(sid, Date.now());
              if (learningProbe.size > 200) learningProbe.delete(learningProbe.keys().next().value);
              void learning.refresh(sid).catch((err) => {
                log('agent-learning-refresh-failed', { message: String(err && err.message ? err.message : err) });
              });
            }
            return '';
          } catch (err) {
            log('agent-learning-prompt-failed', { message: String(err && err.message ? err.message : err) });
            return '';
          }
        }
      })
    );
  }

  // 后台刷新：装好就先点一次火，之后定时续；unref 掉，保证不吊住 DSH 进程退出。
  void refreshHealth();
  const healthTimer = setInterval(() => {
    void refreshHealth();
  }, HEALTH_POLL_MS);
  if (typeof healthTimer.unref === 'function') healthTimer.unref();
  disposes.push(() => clearInterval(healthTimer));

  // ---- 工具 ---------------------------------------------------------
  if (tools && typeof tools.register === 'function') {
    const when = () => enabled();
    const draftText = (tool, draft) => {
      const text = `${JSON.stringify({ tool, ...draft })}\n草稿未保存：请用户在对话页检查并点击「保存笔记」；不要把这份草稿说成已经落库。`;
      recordActivity({ agent: { id: draft.session_id } }, tool, text);
      return text;
    };

    disposes.push(
      tools.register(
        {
          name: 'kb_search',
          description:
            '在本地知识库里检索（书目资料 + 笔记）。回答涉及这些主题的事实问题前先调用它；' +
            '返回带 slug 与书页的可复核片段，引用时用 `slug p.N`。',
          parameters: {
            type: 'object',
            properties: {
              query: { type: 'string', description: '检索词：原文片段、术语、人名、作品名都可以' },
              collection: { type: 'string', description: '限定资料库（留空用默认仓库的第一个库）' },
              k: { type: 'integer', description: '返回条数，1–12，默认 6' },
              target: { type: 'string', enum: ['all', 'sources', 'notes'], description: '只查资料或只查笔记' },
              mode: { type: 'string', enum: ['hybrid', 'keyword', 'vector'], description: '检索模式，默认 hybrid' },
              debug: { type: 'boolean', description: '返回召回/排序细节（排查用）' },
              all_collections: { type: 'boolean', description: '跨默认仓库的全部资料库检索并合并' },
              include_superseded: { type: 'boolean', description: '笔记是否带出 superseded/archived/refuted' },
              status: { type: 'string', description: '只取某个笔记生命周期状态' },
              expand_links: { type: 'boolean', description: '按 [[slug]] 一跳扩展笔记结果' },
            },
            required: ['query'],
            additionalProperties: false,
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            const pick = await target(input.collection, exec);
            const bound = pick.scope || { mode: 'all' };
            // 会话选「全部」且模型没点名某个库时，默认跨库合并——这正是需求里
            // 「一次查询同时拿到不同资料库结果」的路径。
            const crossAll =
              input.target !== 'notes' &&
              !pick.locked &&
              (Boolean(input.all_collections) || (bound.mode === 'all' && !input.collection));
            const rawK = input.k === undefined || input.k === null || input.k === '' ? 6 : Number(input.k);
            const k = Number.isFinite(rawK) ? Math.min(12, Math.max(1, rawK)) : 6;
            const params = new URLSearchParams({ q: String(input.query || ''), k: String(k) });
            if (pick.store) params.set('store', pick.store);
            if (input.target) params.set('target', input.target);
            if (input.mode) params.set('mode', input.mode);
            if (input.debug) params.set('debug', '1');
            if (input.include_superseded) params.set('include_superseded', '1');
            if (input.status) params.set('status', String(input.status));
            if (input.expand_links) params.set('expand_links', '1');
            let data;
            let scopeNote = '';
            if (pick.locked) {
              scopeNote = `（本会话限定资料库：「${pick.collectionName}」）\n`;
            }
            if (crossAll) {
              const info = await health();
              const cols = collectionsOf(info, pick.store);
              if (!cols.length) return '这个仓库里还没有资料库，先导入一本资料再检索。';
              scopeNote = `（范围：全部 ${cols.length} 个资料库）\n`;
              const sourceParams = new URLSearchParams(params);
              sourceParams.set('target', 'sources');
              // 并行查每个库：慢库/坏库不拖住其它库；单库超时只算这一库失败。
              const groups = await Promise.all(
                cols.map(async (col) => {
                  const cid = col.id;
                  try {
                    const one = await withTimeout(
                      callDaemon(
                        'GET',
                        `/collections/${encodeURIComponent(cid)}/search?${sourceParams}`,
                      ),
                      CROSS_SEARCH_TIMEOUT_MS,
                    );
                    return {
                      id: cid,
                      name: col.name || cid,
                      hits: (one && one.results) || [],
                      degraded: (one && one.degraded) || [],
                      error: null,
                    };
                  } catch (err) {
                    return {
                      id: cid,
                      name: col.name || cid,
                      hits: [],
                      degraded: [],
                      error:
                        err && err.code === 'timeout'
                          ? 'timeout'
                          : String(err && err.message ? err.message : 'search-failed'),
                    };
                  }
                }),
              );
              let notes = null;
              if (input.target === 'all') {
                const noteK = Math.max(1, Math.floor(k * 0.25));
                try {
                  const noteOne = await withTimeout(
                    callDaemon(
                      'GET',
                      `/notes/search?q=${encodeURIComponent(String(input.query || ''))}&k=${noteK}&mode=${encodeURIComponent(String(input.mode || 'hybrid'))}${input.include_superseded ? '&include_superseded=1' : ''}${input.status ? `&status=${encodeURIComponent(String(input.status))}` : ''}${input.expand_links ? '&expand_links=1' : ''}`,
                    ),
                    CROSS_SEARCH_TIMEOUT_MS,
                  );
                  notes = {
                    hits: (noteOne && noteOne.results) || [],
                    degraded: (noteOne && noteOne.degraded) || [],
                    error: null,
                  };
                } catch (err) {
                  notes = { hits: [], degraded: [], error: 'notes_error' };
                }
              }
              const assembled = assembleCrossSearch({ groups, notes, k });
              if (!assembled.results.length) {
                if (groups.length && groups.every((group) => group.error)) {
                  return `全部 ${cols.length} 个资料库检索失败：${groups[0].error}`;
                }
                const status = formatCrossStatus(assembled);
                const flags =
                  assembled.degraded.filter((flag) => flag !== 'no_match').join('、') || '无命中';
                return `在 ${cols.length} 个资料库中没有命中（${flags}${status ? `；${status}` : ''}）。换关键词，或直接说明库里没有。`;
              }
              data = assembled;
            } else {
              data = await callDaemon(
                'GET',
                `/collections/${encodeURIComponent(pick.collection || '')}/search?${params}`,
              );
            }
            if (exec && exec.signal && exec.signal.aborted) throw new Error('aborted');
            const status = crossAll ? formatCrossStatus(data) : '';
            const text = `${scopeNote}${formatSearch(data)}${status ? `\n\n${status}` : ''}`;
            recordActivity(exec, 'kb_search', text);
            return text;
          },
        },
        { when },
      ),
    );

    disposes.push(
      tools.register(
        {
          name: 'kb_get',
          description: '按页读知识库里的原文。参数给 slug 或 doc_id，页码来自 kb_search 的结果。',
          parameters: {
            type: 'object',
            properties: {
              slug: { type: 'string', description: '资料 slug，例如 C011' },
              doc_id: { type: 'string', description: 'doc_id（与 slug 二选一）' },
              page: { type: 'integer', description: '书页页码（1 起）' },
              pages: { type: 'integer', description: '连续读几页，默认 1，最多 20' },
              collection: { type: 'string', description: '限定资料库' },
            },
            additionalProperties: false,
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            const pick = await target(input.collection, exec);
            let docId = input.doc_id;
            let where = pick.collectionName || '';
            let sourceCollection = '';
            if (docId) {
              const found = await findDocById(String(docId), pick);
              if (found) {
                where = found.collectionName;
                sourceCollection = found.collectionId;
              } else {
                // doc_id 也可能其实是全局笔记 id；只有源资料才受会话 scope 限制。
                try {
                  const note = await callDaemon('GET', `/notes/${encodeURIComponent(docId)}`);
                  const text = `${note.title || docId} [[${note.slug || docId}]] · 笔记\n\n${note.body || ''}${note.truncated ? '\n\n（已截断）' : ''}`;
                  recordActivity(exec, 'kb_get', text);
                  return text;
                } catch {
                  return pick.locked
                    ? `「${pick.collectionName}」里没有 doc_id 为 ${docId} 的资料（本会话限定在这个库）。`
                    : `当前资料库范围里没有 doc_id 为 ${docId} 的资料。`;
                }
              }
            }
            if (!docId) {
              const slug = String(input.slug || '').trim();
              if (!slug) return '需要给 slug 或 doc_id。';
              const found = await findDocBySlug(slug, pick);
              if (!found) {
                try {
                  const note = await callDaemon(
                    'GET',
                    `/notes/by-slug/${encodeURIComponent(slug)}`,
                  );
                  const text = `${note.title || slug} [[${note.slug || slug}]] · 笔记\n\n${note.body || ''}${note.truncated ? '\n\n（已截断）' : ''}`;
                  recordActivity(exec, 'kb_get', text);
                  return text;
                } catch (err) {
                  // 不是笔记，按资料缺失处理。
                }
                return pick.locked
                  ? `「${pick.collectionName}」里没有 slug 为 ${slug} 的资料（本会话限定在这个库）。`
                  : `资料库里没有 slug 为 ${slug} 的资料。`;
              }
              docId = found.doc.doc_id;
              where = found.collectionName;
              sourceCollection = found.collectionId;
            }
            const params = new URLSearchParams({ store: pick.store || '' });
            if (sourceCollection) params.set('collection', sourceCollection);
            const hasPage = input.page !== undefined && input.page !== null && input.page !== '';
            if (hasPage) {
              params.set('page', String(Math.min(1000000, Math.max(1, Number(input.page) || 1))));
              params.set('pages', String(Math.min(20, Math.max(1, Number(input.pages) || 1))));
            }
            let data;
            try {
              data = await callDaemon('GET', `/docs/${encodeURIComponent(docId)}?${params}`);
            } catch (err) {
              try {
                const note = await callDaemon('GET', `/notes/${encodeURIComponent(docId)}`);
                const text = `${note.title || docId} [[${note.slug || docId}]] · 笔记\n\n${note.body || ''}${note.truncated ? '\n\n（已截断）' : ''}`;
                recordActivity(exec, 'kb_get', text);
                return text;
              } catch (noteErr) {
                throw err;
              }
            }
            const cite = hasPage ? `[[${data.slug}#p${data.page}]]` : `[[${data.slug}]]`;
            // 跨库模式下标出这个 slug 落在哪个库，方便继续 kb_search 时限定范围。
            const tag = !pick.locked && !pick.explicit && where ? `〔${where}〕` : '';
            const head = hasPage
              ? `${data.title || data.slug} ${cite} · p.${data.page}${data.span > 1 ? `-${data.page + data.span - 1}` : ''}${tag}`
              : `${data.title || data.slug} ${cite} · 全文${tag}`;
            const text =
              data.error === 'page_not_found'
                ? `${head}：没有这一页。可用页：${(data.available_pages || []).slice(0, 20).join(', ')}`
                : `${head}\n\n${data.body || ''}${data.truncated ? '\n\n（已截断）' : ''}`;
            recordActivity(exec, 'kb_get', text);
            return text;
          },
        },
        { when },
      ),
    );

    disposes.push(
      tools.register(
        {
          name: 'kb_jump',
          description:
            '查一份资料的 PDF 页信息：总页数、跨页扫描、书页↔PDF 页换算、以及这一页有没有谱例锚点。' +
            '要告诉用户「去看这一页」时带 recommend: true；只有 Host 确认持久化后才会说已记入跳转列表。',
          parameters: {
            type: 'object',
            properties: {
              slug: { type: 'string', description: '资料 slug，例如 C011' },
              page: { type: 'integer', description: '书页页码（可省略）' },
              pdf_page: { type: 'integer', description: 'PDF 页页码（与 page 二选一；只有 PDF 页时用）' },
              collection: { type: 'string', description: '限定资料库' },
              recommend: {
                type: 'boolean',
                description:
                  'true = 这一页是要用户回看/对照的，收进本对话的 PDF 跳转列表；自己核对时省略',
              },
            },
            required: ['slug'],
            additionalProperties: false,
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            const pick = await target(input.collection, exec);
            const found = await findDocBySlug(String(input.slug || '').trim(), pick);
            if (!found) {
              return pick.locked
                ? `「${pick.collectionName}」里没有 slug 为 ${input.slug} 的资料（本会话限定在这个库）。`
                : `资料库里没有 slug 为 ${input.slug} 的资料。`;
            }
            const hit = found.doc;
            const hasPage = input.page !== undefined && input.page !== null && input.page !== '';
            const hasPdfPage =
              input.pdf_page !== undefined && input.pdf_page !== null && input.pdf_page !== '';
            // 文本资料也可能 attach-pdf 到仓库外原件；显式给了 PDF 页号时让 daemon
            // 判断，不因「正文没有页数」把有 PDF 的资料挡掉（书页分支保持原提示）。
            if (!hasPdfPage && hit.format !== 'pdf' && (hit.pages || 0) === 0) {
              return `${hit.slug} 是文本资料，没有 PDF 页。`;
            }
            let info = null;
            let recommendedBook = 0;
            try {
              // 带 page 时让 daemon 用 book_to_pdf / page_offset 算好 pdf_page，
              // 不要在宿主侧用 spread 猜（分段偏移的书会算错）；只有 PDF 页时
              // 让 daemon 反查书页，宿主不重复实现映射。
              const q = hasPage
                ? `?page=${encodeURIComponent(input.page)}`
                : hasPdfPage
                  ? `?pdf_page=${encodeURIComponent(input.pdf_page)}`
                  : '';
              info = await callDaemon('GET', `/docs/${encodeURIComponent(hit.doc_id)}/pdfinfo${q}`);
            } catch (err) {
              return `${hit.slug} 还没有关联 PDF：${String(err && err.message ? err.message : err)}`;
            }
            const bookRange =
              Array.isArray(info.book_pages) && info.book_pages.length === 2
                ? `书页 ${info.book_pages[0]}-${info.book_pages[1]}`
                : `${info.pages || hit.pages || '?'} 页`;
            const lines = [
              `${info.title || info.slug}：共 ${bookRange}` +
                (Array.isArray(info.book_pages) && info.pages ? `（PDF ${info.pages} 页）` : '') +
                `${info.spread ? '（跨页扫描：一个 PDF 页含原书左右两页）' : ''}`,
            ];
            if (info.page_offset && info.page_offset.kind && info.page_offset.kind !== 'same') {
              lines.push(`页码偏移：${JSON.stringify(info.page_offset)}`);
            }
            if (info.numbering === 'synthetic-pdf') {
              lines.push('页号来源：合成页号（book = pdf），不是印刷页码；引用时请注明「合成页号」。');
            }
            const pushAnchors = (anchors) => {
              if (!anchors.length) return;
              lines.push(
                `这一页有 ${anchors.length} 个谱例/图版锚点：` +
                  anchors.map((a) => `${a.label || a.title || '锚点'}（${a.kind || 'example'}）`).join('；'),
              );
            };
            if (hasPage) {
              const page = Number(input.page);
              const pdfPage =
                Number.isFinite(Number(info.pdf_page)) && Number(info.pdf_page) > 0
                  ? Number(info.pdf_page)
                  : pdfPageForJump(info, page);
              if (Number.isFinite(pdfPage) && pdfPage > 0) {
                lines.push(`书 p.${page} → PDF 第 ${pdfPage} 页`);
                recommendedBook = page;
              } else {
                lines.push(`书 p.${page} → 这一页的 PDF 位置不确定（分段偏移或缺页标），不要猜页号`);
              }
              pushAnchors((info.anchors || []).filter((a) => Number(a.book_page) === page));
            } else if (hasPdfPage) {
              const pdfPage = Number(input.pdf_page);
              const bookPage = Number(info.book_page);
              if (Number.isFinite(bookPage) && bookPage > 0) {
                lines.push(`PDF 第 ${pdfPage} 页 → 书 p.${bookPage}`);
                recommendedBook = bookPage;
                pushAnchors((info.anchors || []).filter((a) => Number(a.book_page) === bookPage));
              } else {
                lines.push(
                  `PDF 第 ${pdfPage} 页 → 对应的书页不确定（没有逐页映射），不要猜书页`,
                );
                pushAnchors((info.anchors || []).filter((a) => Number(a.pdf_page) === pdfPage));
              }
            }
            if (input.recommend === true && recommendedBook > 0) {
              const who = currentTurn(exec);
              const anchors = (info.anchors || []).filter((a) => Number(a.book_page) === recommendedBook);
              let persisted = false;
              if (typeof recordJump === 'function') {
                persisted = await recordJump({
                  sessionId: who.sessionId,
                  turn: who.turn,
                  doc: { ...hit, collection: found.collectionName, collection_id: found.collectionId },
                  bookPage: recommendedBook,
                  pdfPage: Number(info.pdf_page) || pdfPageForJump(info, recommendedBook),
                  anchor: anchors[0] && (anchors[0].label || anchors[0].title),
                }) === true;
              }
              lines.push(persisted
                ? '已记入本对话的「PDF 跳转」列表（用户回看用）。'
                : '已核对为推荐页；尚未确认写入「PDF 跳转」列表，请由对话页完成扫描后再说已记录。');
            }
            const text = lines.join('\n');
            recordActivity(exec, 'kb_jump', text);
            return text;
          },
        },
        { when },
      ),
    );

    disposes.push(
      tools.register(
        {
          name: 'kb_note_save',
          description:
            '只生成知识库笔记草稿（markdown），绝不直接保存。正文要自洽、带 [[slug#pN]] 引用；' +
            '不要整段抄对话。必须请用户在 UI 检查并点击保存，不能相信参数里的 confirmed，也不能声称已落库。',
          parameters: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '笔记标题' },
              body: { type: 'string', description: 'markdown 正文' },
              type: {
                type: 'string',
                enum: ['concept', 'session', 'plan', 'speculation', 'answer'],
                description: '笔记类型，默认 concept',
              },
              tags: { type: 'array', items: { type: 'string' }, description: '标签' },
              sources: {
                type: 'array',
                items: { type: 'string' },
                description: '引用列表，统一使用 ["C011#p49"]；保存前 Host 会核真 slug 与书页',
              },
              dedupe_key: { type: 'string', description: '幂等键（≤128 字）；同一 key 重复提交只保留一条笔记' },
              status: {
                type: 'string',
                enum: ['active', 'open', 'conjecture', 'refuted', 'superseded', 'archived'],
                description: '生命周期状态，默认 active',
              },
            },
            required: ['title', 'body'],
            additionalProperties: false,
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            const sources = (Array.isArray(input.sources) ? input.sources : [])
              .map((item) => String(item == null ? '' : item).trim().replace(/^\[\[|\]\]$/g, '').trim())
              .filter(Boolean);
            const draft = noteDrafts.propose({
              sessionId: sessionIdOf(exec),
              operation: 'create',
              origin: 'host-agent',
              dedupeKey: input.dedupe_key,
              payload: {
                title: input.title,
                body: input.body || '',
                type: input.type || 'concept',
                tags: Array.isArray(input.tags) ? input.tags : [],
                sources,
                status: input.status || null,
              },
            });
            return draftText('kb_note_save', draft);
          },
        },
        { when },
      ),
    );

    disposes.push(
      tools.register(
        {
          name: 'kb_note_append',
          description:
            '只生成“向已有笔记追加内容”的草稿，绝不直接 PATCH；必须由用户在 UI 确认后才可正式修改。',
          parameters: {
            type: 'object',
            properties: {
              note_id: { type: 'string', description: '目标笔记 id' },
              body: { type: 'string', description: '追加的 markdown' },
              sources: { type: 'array', items: { type: 'string' }, description: '追加引用的来源' },
            },
            required: ['note_id', 'body'],
            additionalProperties: false,
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            const noteId = String(input.note_id || '').trim();
            const note = await callDaemon('GET', `/notes/${encodeURIComponent(noteId)}`);
            const oldBody = String(note.body || '');
            const addition = `\n\n---\n\n${input.body || ''}`;
            const draft = noteDrafts.propose({
              sessionId: sessionIdOf(exec), operation: 'append', origin: 'host-agent', noteId,
              baseRev: note.rev, payload: { body: oldBody + addition, sources: Array.isArray(input.sources) ? input.sources : [] },
            });
            return draftText('kb_note_append', draft);
          },
        },
        { when },
      ),
    );

    disposes.push(
      tools.register(
        {
          name: 'kb_note_patch',
          description:
            '只生成笔记修改草稿，绝不直接 PATCH；base_rev 用于防并发，必须由用户在 UI 确认后才可正式修改。',
          parameters: {
            type: 'object',
            properties: {
              note_id: { type: 'string', description: '目标笔记 id' },
              title: { type: 'string', description: '新标题' },
              body: { type: 'string', description: '完整新正文' },
              tags: { type: 'array', items: { type: 'string' }, description: '新标签' },
              type: {
                type: 'string',
                enum: ['concept', 'session', 'plan', 'speculation', 'answer'],
                description: '新类型',
              },
              status: {
                type: 'string',
                enum: ['active', 'open', 'conjecture', 'refuted', 'superseded', 'archived'],
                description: '新生命周期状态',
              },
            },
            required: ['note_id'],
            additionalProperties: false,
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            const noteId = String(input.note_id || '').trim();
            const note = await callDaemon('GET', `/notes/${encodeURIComponent(noteId)}`);
            const patch = {};
            for (const key of ['title', 'body', 'tags', 'type', 'status']) {
              if (input[key] !== undefined) patch[key] = input[key];
            }
            if (!Object.keys(patch).length) {
              return '没有可修改的字段。';
            }
            const draft = noteDrafts.propose({
              sessionId: sessionIdOf(exec), operation: 'patch', origin: 'host-agent', noteId,
              baseRev: note.rev, payload: patch,
            });
            return draftText('kb_note_patch', draft);
          },
        },
        { when },
      ),
    );
    disposes.push(
      tools.register(
        {
          name: 'kb_learning_resume',
          description:
            '解析当前会话该续哪条学习线，并返回目标、当前知识点/领域、掌握、最近训练与下一步。' +
            '优先级：会话显式绑定 → 同工作区最近学习线 → 唯一活跃线；多条活跃线会返回候选，必须让用户选择，不能自己挑。',
          parameters: {
            type: 'object',
            properties: {
              line_id: { type: 'string', description: '显式指定学习线（可选；会写成该会话的显式绑定）' },
              workspace_id: { type: 'string', description: '工作区标识（可选；默认从会话日志推断）' },
              store: { type: 'string', description: '限定仓库（可选）' }
            },
            additionalProperties: false
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            if (!learning) return '学习线未启用。';
            const sessionId = sessionIdOf(exec);
            const store = String(input.store || '').trim() || (await learningStoreFor(exec));
            const result = await learning.resolve({
              sessionId,
              workspaceId: input.workspace_id,
              store,
              lineId: input.line_id
            });
            if (result.status === 'ok') {
              await learning.touch({ sessionId, store, force: true });
            }
            const text = formatLearningState(result);
            recordActivity(exec, 'kb_learning_resume', text);
            return text;
          }
        },
        { when }
      )
    );

    disposes.push(
      tools.register(
        {
          name: 'kb_learning_bind',
          description:
            '把当前会话显式绑定到一条学习线（会话级，落盘持久化；换会话/新工作区可按工作区最近学习线续上）。只在用户明确指定学习线后调用。',
          parameters: {
            type: 'object',
            properties: {
              line_id: { type: 'string', description: '要绑定的学习线 id（必填）' },
              workspace_id: { type: 'string', description: '工作区标识（可选）' },
              store: { type: 'string', description: '限定仓库（可选）' }
            },
            required: ['line_id'],
            additionalProperties: false
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            if (!learning) return '学习线未启用。';
            const lineId = String(input.line_id || '').trim();
            if (!lineId) return '必须提供 line_id。';
            const sessionId = sessionIdOf(exec);
            const store = String(input.store || '').trim() || (await learningStoreFor(exec));
            const result = await learning.bind({ sessionId, lineId, workspaceId: input.workspace_id, store });
            const text = result.status === 'ok'
              ? `已绑定学习线 ${lineId}。\n${formatLearningState(result)}`
              : formatLearningState(result);
            recordActivity(exec, 'kb_learning_bind', text);
            return text;
          }
        },
        { when }
      )
    );

    disposes.push(
      tools.register(
        {
          name: 'kb_learning_train',
          description:
            '记录一次可复核的训练事件（会改变掌握值）。必须带 evidence：实际练习结果、讲解要点或用户确认的最后成果；检索/阅读不算。' +
            '同一 event_id 幂等：并发或重复提交只落一条事件。',
          parameters: {
            type: 'object',
            properties: {
              concept_id: { type: 'string', description: '知识点 id（可选；默认当前学习线的 current_concept）' },
              delta: { type: 'number', description: '本次训练证据对应的分值变化，-1..1 之间的非零数' },
              kind: { type: 'string', description: '训练类型：practice/review/reading/…，默认 practice' },
              evidence: {
                type: 'object',
                description: '可复核证据：summary 必填，可带 source/page/note_id 等',
                properties: {
                  summary: { type: 'string', description: '这次练习/讲解实际发生了什么' },
                  source: { type: 'string', description: '证据来源（会话轮次、笔记、页码等）' }
                }
              },
              event_id: { type: 'string', description: '幂等键（可选；重复提交同一键只落一条）' },
              line_id: { type: 'string', description: '学习线（可选；默认当前会话绑定）' },
              store: { type: 'string', description: '限定仓库（可选）' }
            },
            required: ['delta', 'evidence'],
            additionalProperties: false
          },
          output: { schema: { type: 'string' }, render: (args, value) => textBlocks(value) },
          execute: async (args, exec) => {
            const input = args || {};
            if (!learning) return '学习线未启用。';
            const evidence = input.evidence;
            if (!evidence || typeof evidence !== 'object' || !String(evidence.summary || '').trim()) {
              return '拒绝记录：训练事件必须带 evidence.summary（实际练习/讲解/用户确认的成果），检索和阅读不算掌握。';
            }
            const delta = Number(input.delta);
            if (!Number.isFinite(delta) || delta === 0 || delta < -1 || delta > 1) {
              return '拒绝记录：delta 必须是 -1..1 之间的非零数字。';
            }
            const sessionId = sessionIdOf(exec);
            const store = String(input.store || '').trim() || (await learningStoreFor(exec));
            const result = await learning.train({
              sessionId,
              lineId: input.line_id,
              conceptId: input.concept_id,
              delta,
              kind: input.kind,
              evidence,
              eventId: input.event_id,
              store
            });
            if (result.status === 'unbound') return '拒绝记录：当前会话还没有绑定学习线。先 kb_learning_resume，或让用户指定后 kb_learning_bind。';
            if (result.status === 'no_concept') return '拒绝记录：当前学习线没有 current_concept，先让用户指定知识点。';
            const event = result.event || {};
            const effect = Array.isArray(event.effects) ? event.effects[0] : null;
            const fresh = learning.state(sessionId);
            const text = `已记录训练事件 ${event.event_id || result.event_id || '?'}（kind=${event.kind || input.kind || 'practice'}，delta=${effect ? effect.delta : delta}${event.idempotent ? '，幂等命中' : ''}）。\n${formatLearningState(fresh)}`;
            recordActivity(exec, 'kb_learning_train', text);
            touchLearning(exec);
            return text;
          }
        },
        { when }
      )
    );
  }

  // 注意这里不能写 ctx.systemPrompt：未声明 inject 的宿主会直接抛，反而把整个 agent 层带下去。
  log('agent-layer-installed', { tools: 9, prompt: Boolean(systemPrompt), toolsService: Boolean(tools) });

  } catch (err) {
    disposeAll();
    throw err;
  }

  return {
    activity,
    dispose: disposeAll
  };
}
