/**
 * 知识管家 · 对话页集成（P16-UI）
 *
 * 三个面，都挂在 DSH 的会话槽位上，开关关闭时**注销槽位**（不是渲染 null）：
 *   A. conversation.input.dock             —— 输入框上方的一行状态条（整行、单行、窄屏折行）
 *   B. conversation.chat.assistant-actions —— 每条回答后面的「存笔记」按钮
 *   C. conversation.chat.turnTail          —— 一轮结束时「这轮查了 N 条资料」的提示条
 *
 * 依赖：20-common.js 的 KBUI / KBApi，构建时同作用域的全局 React。
 * 约定：所有状态挂模块级（组件只是订阅者），这样切会话、切视图都不丢；
 *      浮层一律 portal 到 document.body，并套 .kb-root 以继承 --kb-* 变量。
 */
var KBAgentUI = (function () {
  'use strict';

  var h = React.createElement;
  var UI = KBUI;
  var API = KBApi;

  var FLAGS = ['dockBar', 'saveAction', 'turnSuggest'];
  var DEFAULTS = {
    agentTools: true,
    agentPrompt: true,
    agentAutoAttach: true,
    noteSuggest: true,
    dockBar: true,
    saveAction: true,
    turnSuggest: true
  };
  var SETTINGS_TTL = 30000;
  var STATE_TTL = 20000;

  var settings = Object.assign({}, DEFAULTS);
  var settingsAt = 0;
  var settingsPending = null;
  var STATE_CACHE_MAX = 32;
  var SAVED_MAX = 500;
  var stateCache = {}; // sessionId -> { at, data }
  var savedByMessage = {}; // '<sid>|<mid>' -> note_id
  var listeners = [];
  var disposers = {};
  var hostCtx = null;
  // 宿主布局服务：必须通过 ctx.inject(['layout']) 取（未声明 inject 时 ctx.layout 是
  // undefined，之前正是因此「面板」按钮点了没反应）。
  var layout = null;
  var SCOPE_ALL = '__all__';

  function noop() {}

  // P2-03：这些缓存按会话/消息无限增长（长会话、多会话都会积累），
  // 定期按上限回收；stateCache 按最近一次拉取时间淘汰最旧的。
  function capKeys(map, max) {
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length - max; i += 1) delete map[keys[i]];
    return map;
  }

  function capCache(map, max) {
    var keys = Object.keys(map);
    if (keys.length <= max) return map;
    keys.sort(function (a, b) {
      return ((map[a] && map[a].at) || 0) - ((map[b] && map[b].at) || 0);
    });
    for (var i = 0; i < keys.length - max; i += 1) delete map[keys[i]];
    return map;
  }

  function emit() {
    listeners.slice().forEach(function (fn) {
      try {
        fn();
      } catch (err) {
        /* 订阅者出错不能影响别人 */
      }
    });
  }

  function subscribe(fn) {
    listeners.push(fn);
    return function () {
      var i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  function useTick() {
    var s = React.useState(0);
    React.useEffect(function () {
      return subscribe(function () {
        s[1](function (n) {
          return n + 1;
        });
      });
    }, []);
    return s[0];
  }

  // ---------- 设置 ----------
  function loadSettings(force) {
    var now = Date.now();
    if (!force && settingsAt && now - settingsAt < SETTINGS_TTL) return Promise.resolve(settings);
    if (settingsPending) return settingsPending;
    settingsPending = API.req('GET', '/settings')
      .then(function (data) {
        settingsAt = Date.now();
        var next = Object.assign({}, DEFAULTS, data || {});
        var changed = JSON.stringify(next) !== JSON.stringify(settings);
        settings = next;
        if (changed) emit();
        return settings;
      })
      .catch(function () {
        settingsAt = Date.now();
        return settings;
      })
      .then(function (v) {
        settingsPending = null;
        return v;
      });
    return settingsPending;
  }

  function setSettings(next) {
    settings = Object.assign({}, settings, next || {});
    settingsAt = Date.now();
    emit();
  }

  // ---------- 会话状态 ----------
  function loadState(sessionId) {
    if (!sessionId) return Promise.resolve(null);
    return API.req('GET', '/session/' + encodeURIComponent(sessionId) + '/state')
      .then(function (data) {
        stateCache[sessionId] = { at: Date.now(), data: data };
        capCache(stateCache, STATE_CACHE_MAX);
        emit();
        return data;
      })
      .catch(function (err) {
        stateCache[sessionId] = { at: Date.now(), data: null, error: err };
        capCache(stateCache, STATE_CACHE_MAX);
        emit();
        return null;
      });
  }

  function useSessionState(sessionId) {
    useTick();
    var entry = stateCache[sessionId];
    React.useEffect(
      function () {
        if (!sessionId) return undefined;
        var stopped = false;
        function pull(force) {
          if (stopped) return;
          // P2-05：页面不可见时暂停轮询，回到前台立即刷新一次。
          if (typeof document !== 'undefined' && document.hidden) return;
          var cur = stateCache[sessionId];
          if (!force && cur && cur.data && Date.now() - cur.at < STATE_TTL) return;
          loadState(sessionId);
        }
        function onVisible() {
          if (typeof document !== 'undefined' && !document.hidden) pull(true);
        }
        pull(false);
        var timer = setInterval(pull, STATE_TTL);
        if (typeof document !== 'undefined' && document.addEventListener) {
          document.addEventListener('visibilitychange', onVisible);
        }
        return function () {
          stopped = true;
          clearInterval(timer);
          if (typeof document !== 'undefined' && document.removeEventListener) {
            document.removeEventListener('visibilitychange', onVisible);
          }
        };
      },
      [sessionId]
    );
    return entry ? entry.data : null;
  }

  // ---------- 通用 ----------
  var ReactDOM = null;
  function portal(node) {
    if (typeof document === 'undefined' || !document.body) return node;
    if (!ReactDOM) {
      try {
        ReactDOM = require('react-dom');
      } catch (err) {
        ReactDOM = null;
      }
    }
    if (ReactDOM && typeof ReactDOM.createPortal === 'function') return ReactDOM.createPortal(node, document.body);
    return node;
  }

  /**
   * 打开知识管家面板，可选地要求它切到某个路由（'search' 等）。
   * @returns {boolean} 是否已经发出打开/切路由的请求
   */
  function openPanel(route) {
    var opened = false;
    // 先投递路由请求再开面板：面板可能是这次才挂载的，它的 effect 会自己取走 pending；
    // 反过来（先 selectPanel 再投递）依赖 React 不在同一帧里跑完 effect，没必要冒这个险。
    if (route && typeof KBShell !== 'undefined' && KBShell && typeof KBShell.requestRoute === 'function') {
      KBShell.requestRoute(route);
      opened = true;
    }
    var service = layout;
    if (!service) {
      try {
        service = hostCtx && hostCtx.layout;
      } catch (err) {
        service = null;
      }
    }
    try {
      if (service && typeof service.selectPanel === 'function') {
        service.selectPanel('knowledge-butler');
        opened = true;
      }
    } catch (err) {
      opened = false;
    }
    return opened;
  }

  // ---------- PDF 跳转 / 内联搜索（P1） ----------
  // 跳转数据的模块级版本号：开关、重扫后自增，让已经挂载的轮末行重新拉一次。
  // dock 上的数字仍以 /session/{sid}/state 为权威（scan 成功后 refreshState）。
  var jumpVersion = 0;
  var jumpListeners = [];

  function emitJumps() {
    jumpVersion += 1;
    jumpListeners.slice().forEach(function (fn) {
      try {
        fn(jumpVersion);
      } catch (err) {
        /* 单个订阅者失败不影响其他 */
      }
    });
  }

  function subscribeJumps(fn) {
    if (typeof fn !== 'function') return function () {};
    jumpListeners.push(fn);
    return function () {
      var at = jumpListeners.indexOf(fn);
      if (at >= 0) jumpListeners.splice(at, 1);
    };
  }

  function useJumpVersion() {
    var tick = React.useState(0);
    React.useEffect(function () {
      return subscribeJumps(function () {
        tick[1](function (n) {
          return n + 1;
        });
      });
    }, []);
    return tick[0];
  }

  /** 让 dock（以及任何 useSessionState 订阅者）立刻重新拉一次会话状态。 */
  function refreshState(sessionId) {
    return loadState(sessionId);
  }

  function apiPath(sessionId, tail) {
    return '/session/' + encodeURIComponent(sessionId) + tail;
  }

  function truncate(text, max) {
    var s = String(text === undefined || text === null ? '' : text).replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max) + '…' : s;
  }

  /** 跳转行的「书页 → PDF 页 · Ex. N」文案；缺书页时只说 PDF 页不确定。 */
  function jumpPageText(jump) {
    var j = jump || {};
    var book = j.book_page;
    var pdf = j.pdf_page;
    var text = '';
    var hasBook = book !== undefined && book !== null && book !== '';
    var hasPdf = pdf !== undefined && pdf !== null && pdf !== '';
    if (hasBook && hasPdf) {
      text = UI.tmpl(UI.t('agent.jumps.bookPage', '书 p.{book} → PDF {pdf}'), { book: book, pdf: pdf });
    } else if (hasPdf) {
      text = UI.tmpl(UI.t('agent.jumps.pdfOnly', 'PDF p.{pdf}（书页不确定）'), { pdf: pdf });
    } else if (hasBook) {
      text = UI.tmpl(UI.t('agent.jumps.pageOnly', 'p.{book}（PDF 页不确定）'), { book: book });
    }
    if (j.anchor) { var label = String(j.anchor); if (!/^[A-Za-z]|^例/.test(label)) label = 'Ex. ' + label; text += (text ? ' · ' : '') + label; }
    return text;
  }

  function jumpTitle(jump) {
    var j = jump || {};
    return String(j.title || j.slug || j.doc_id || '');
  }

  /** 打开跳转/搜索结果：先关浮层，再开内嵌阅读器（不切路由、不开面板）。 */
  function openJump(jump, onClose) {
    if (typeof onClose === 'function') onClose();
    var j = jump || {};
    var book = j.book_page;
    var pdf = j.pdf_page;
    var reader = null;
    try {
      reader = KBReader;
    } catch (err) {
      reader = null;
    }
    if (!reader || typeof reader.open !== 'function') return;
    reader.open({
      docId: j.doc_id,
      page: book === undefined || book === null || book === '' ? undefined : book,
      pdfPage: pdf === undefined || pdf === null || pdf === '' ? undefined : pdf,
      title: j.title
    });
  }

  /**
   * 浮层定位：贴在 dock 上方，宽度跟 dock 走；拿不到 rect（测试/无布局）时用兜底值，
   * 窄屏由 CSS 媒体查询改成底部抽屉。
   */
  function overlayPosition(anchorEl, fallbackWidth, maxWidth) {
    var style = { left: '50%', transform: 'translateX(-50%)', width: fallbackWidth + 'px', bottom: '96px' };
    var rect = null;
    try {
      if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') rect = anchorEl.getBoundingClientRect();
    } catch (err) {
      rect = null;
    }
    if (rect && rect.width) {
      var viewHeight = typeof window !== 'undefined' && window.innerHeight ? window.innerHeight : 800;
      style.transform = 'none';
      style.left = Math.max(8, Math.round(rect.left)) + 'px';
      style.width = Math.round(Math.max(280, Math.min(rect.width, maxWidth || 640))) + 'px';
      style.bottom = Math.max(8, Math.round(viewHeight - rect.top + 8)) + 'px';
    }
    return style;
  }

  /** 外点 / Esc 关闭浮层；anchor 内部点击不算外点。 */
  function useDismiss(ref, anchorRef, onClose) {
    React.useEffect(function () {
      if (typeof document === 'undefined' || !document.addEventListener) return undefined;
      function onDown(ev) {
        var target = ev && ev.target;
        var box = ref && ref.current;
        var anchor = anchorRef && anchorRef.current;
        if (box && typeof box.contains === 'function' && box.contains(target)) return;
        if (anchor && typeof anchor.contains === 'function' && anchor.contains(target)) return;
        if (onClose) onClose();
      }
      function onKey(ev) {
        if (!ev || ev.key !== 'Escape') return;
        if (typeof ev.preventDefault === 'function') ev.preventDefault();
        if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
        if (onClose) onClose();
      }
      document.addEventListener('mousedown', onDown, true);
      document.addEventListener('keydown', onKey, true);
      return function () {
        document.removeEventListener('mousedown', onDown, true);
        document.removeEventListener('keydown', onKey, true);
      };
    }, []);
  }

  /** 并发受限的批量任务：返回失败条数，单个失败不打断整批。 */
  function runLimited(items, limit, worker) {
    var list = (items || []).slice();
    var at = 0;
    var failed = 0;
    function next() {
      if (at >= list.length) return Promise.resolve();
      var item = list[at];
      at += 1;
      return Promise.resolve()
        .then(function () {
          return worker(item);
        })
        .then(
          function () {
            return null;
          },
          function () {
            failed += 1;
          }
        )
        .then(next);
    }
    var workers = [];
    var width = Math.min(Math.max(1, limit || 1), list.length);
    for (var i = 0; i < width; i += 1) workers.push(next());
    return Promise.all(workers).then(function () {
      return failed;
    });
  }

  /** 本会话的资料库范围（宿主 scope）；没拿到状态时按「全部资料库」。 */
  function scopeOf(state) {
    var value = state && state.scope;
    if (value && value.mode === 'one' && value.collection) return value;
    return { mode: 'all', store: null, collection: null, collection_name: null };
  }

  function scopeValueOf(state) {
    var value = scopeOf(state);
    return value.mode === 'one' ? value.collection : SCOPE_ALL;
  }

  /** 改本会话能查哪个库：POST 到宿主，然后重拉状态（line/notes 也跟着换库）。 */
  function saveScope(sessionId, state, next) {
    var store = state && state.store && state.store.store_id;
    return API.req('POST', '/session/' + encodeURIComponent(sessionId) + '/scope', {
      mode: next.mode === 'one' ? 'one' : 'all',
      store: next.store || store || '',
      collection: next.collection || '',
      collection_name: next.collection_name || ''
    }).then(function () {
      return loadState(sessionId);
    });
  }

  function fnv(str) {
    var hash = 0x811c9dc5;
    var s = String(str || '');
    for (var i = 0; i < s.length; i += 1) {
      hash ^= s.charCodeAt(i);
      hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
    }
    return ('0000000' + hash.toString(16)).slice(-8);
  }

  function dedupeKey(sessionId, messageId) {
    return 'msg-' + fnv(String(sessionId) + '|' + String(messageId));
  }

  function indexDot(health) {
    var col = health && health.collection;
    if (!col) return 'down';
    var v = col.vectors || {};
    if (col.index_status === 'missing' || col.index_status === 'error') return 'error';
    if (v.status === 'empty') return 'degraded';
    if (v.status === 'partial' || v.status === 'dim_mismatch' || v.status === 'model_mismatch') return 'stale';
    if (col.index_status === 'needs_ocr') return 'stale';
    return 'ready';
  }

  function currentCollection(state, override) {
    if (override) return override;
    var list = (state && state.collections) || [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].selected) return list[i].id;
    }
    return list.length ? list[0].id : null;
  }

  function tagsFrom(text) {
    var out = [];
    var re = /\[\[([a-zA-Z0-9_\-]+)#(?:p(\d+))/g;
    var m;
    while ((m = re.exec(text || '')) && out.length < 4) {
      if (out.indexOf(m[1]) < 0) out.push(m[1]);
    }
    return out;
  }

  function firstLine(text, max) {
    var s = String(text || '').trim();
    var lines = s.split(/\r?\n/);
    var line = '';
    for (var i = 0; i < lines.length; i += 1) {
      var candidate = lines[i].trim();
      if (!candidate) continue;
      if (/^[-=_*]{3,}$/.test(candidate)) continue; // 分隔线
      if (/^\|/.test(candidate)) continue; // 表格
      line = candidate;
      break;
    }
    line = line.replace(/^#+\s*/, '').replace(/^[>*-]\s*/, '').replace(/[*`]/g, '').trim();
    if (!line) return '';
    return line.length > max ? line.slice(0, max) + '…' : line;
  }

  // ---------- 存笔记弹窗 ----------
  // 两种入口共用：① 一条回答后的「存成笔记」（先取摘要草稿）；
  // ② 状态条「草稿 N」收件箱里点进来（Host agent / MCP 的待确认提案）。
  var DRAFT_OPERATION_LABEL = {
    create: '新建笔记',
    append: '追加到笔记',
    patch: '修改笔记',
    delete: '删除笔记',
    capture: '记录问答',
    session_log: '记录学习会话'
  };
  var DRAFT_ORIGIN_LABEL = { mcp: 'MCP', 'host-agent': 'Agent', summary: '摘要', ui: '界面' };

  function NoteDialog(props) {
    var inboxDraft = props.draft || null;
    var draftPayload = (inboxDraft && inboxDraft.payload) || {};
    var operation = (inboxDraft && inboxDraft.operation) || 'create';
    var isDelete = operation === 'delete';
    var sessionId = props.sessionId || (inboxDraft && inboxDraft.session_id) || '';
    var messageId = props.messageId || (inboxDraft && inboxDraft.message_id) || '';
    var state = useSessionState(sessionId);
    var collections = (state && state.collections) || [];
    var initial = currentCollection(state, props.collection);

    var text = React.useState(draftPayload.body || (draftPayload.note && draftPayload.note.body) || '');
    var title = React.useState(props.title || draftPayload.title || '');
    var type = React.useState(draftPayload.type || (operation === 'capture' ? 'answer' : operation === 'session_log' ? 'session' : 'concept'));
    var collection = React.useState(initial);
    var tags = React.useState(Array.isArray(draftPayload.tags) ? draftPayload.tags.join(', ') : '');
    var busy = React.useState(false);
    var error = React.useState(null);
    // 「这条回答」的原文：摘要不满意时可以一键换回整段原文再手动改。
    var rawHook = React.useState('');
    var loadingRaw = React.useState(false);
    var summaryHook = React.useState(null);
    var sourcesHook = React.useState(
      Array.isArray(draftPayload.sources)
        ? draftPayload.sources.slice()
        : Array.isArray(draftPayload.citations)
          ? draftPayload.citations.slice()
          : []
    );

    React.useEffect(
      function () {
        if (!collection[0] && initial) collection[1](initial);
      },
      [initial]
    );

    // 收件箱里可能连续打开不同的草稿：同一位置复用时要把表单换成新提案的内容，
    // 否则上一条的用户输入会被带到下一条（真 React 里 key 会重建，这里也显式同步）。
    React.useEffect(
      function () {
        if (!inboxDraft) return;
        var next = inboxDraft.payload || {};
        text[1](next.body || (next.note && next.note.body) || '');
        title[1](next.title || inboxDraft.title || '');
        type[1](next.type || (inboxDraft.operation === 'capture' ? 'answer' : inboxDraft.operation === 'session_log' ? 'session' : 'concept'));
        tags[1](Array.isArray(next.tags) ? next.tags.join(', ') : '');
        sourcesHook[1](
          Array.isArray(next.sources)
            ? next.sources.slice()
            : Array.isArray(next.citations)
              ? next.citations.slice()
              : []
        );
        error[1](null);
        busy[1](false);
      },
      [inboxDraft && inboxDraft.draft_id]
    );

    // 取笔记草稿：宿主把这条回答整理成「结论 + 要点 + 引用」（src/host/summary.js）。
    // 之前这里直接把整条回答原样塞进正文，存进去的是对话抄本而不是笔记。
    React.useEffect(
      function () {
        // 收件箱里的草稿已经带全内容，不再重新生成摘要（避免覆盖用户/Agent 的提案）。
        if (inboxDraft || !messageId || !sessionId) return undefined;
        var stopped = false;
        API.req('GET', '/session/' + encodeURIComponent(sessionId) + '/message/' + encodeURIComponent(messageId) + '/summary')
          .then(function (data) {
            if (stopped) return;
            summaryHook[1](data || null);
            text[1]((data && data.body) || '');
            if (data && data.payload && Array.isArray(data.payload.sources)) sourcesHook[1](data.payload.sources.slice());
            if (!title[0] && data && data.title) title[1](data.title);
            else if (!title[0] && data && data.body) title[1](firstLine(data.body, 60));
            if (data && data.type) type[1](data.type);
            var guess = data && data.tags && data.tags.length ? data.tags : tagsFrom(data && data.body);
            if (guess.length) tags[1](guess.join(', '));
          })
          .catch(function () {
            // 摘要接口不可用（旧版宿主/消息取不到）时退回原文，至少不丢内容。
            if (stopped) return;
            API.req('GET', '/session/' + encodeURIComponent(sessionId) + '/message/' + encodeURIComponent(messageId))
              .then(function (data) {
                if (stopped) return;
                var body = (data && data.text) || '';
                rawHook[1](body);
                text[1](body);
                if (!title[0] && body) title[1](firstLine(body, 60));
                var guess = tagsFrom(body);
                if (guess.length) tags[1](guess.join(', '));
                type[1](guess.length ? 'concept' : 'answer');
              })
              .catch(function () {
                if (!stopped) type[1]('answer');
              });
          });
        return function () {
          stopped = true;
        };
      },
      [sessionId, messageId]
    );

    /** 摘要不理想时换回整段原文（按需拉，不在打开弹窗时就传一大段）。 */
    function useRawText() {
      if (!messageId || !sessionId) return;
      if (rawHook[0]) {
        text[1](rawHook[0]);
        return;
      }
      loadingRaw[1](true);
      API.req('GET', '/session/' + encodeURIComponent(sessionId) + '/message/' + encodeURIComponent(messageId))
        .then(function (data) {
          var body = (data && data.text) || '';
          rawHook[1](body);
          text[1](body);
          loadingRaw[1](false);
        })
        .catch(function (err) {
          loadingRaw[1](false);
          error[1]((err && err.message) || '取原文失败');
        });
    }

    function submit() {
      if (!sessionId || (!messageId && !inboxDraft)) {
        error[1]('请从一条具体回答后的「存成笔记」进入，才能绑定并确认草稿');
        return;
      }
      var cid = collection[0] || initial;
      if (!cid && operation === 'create') {
        error[1]('还没有可用的资料库');
        return;
      }
      var body = String(text[0] || '').trim();
      if (!isDelete && operation !== 'patch' && !body) {
        error[1]('正文不能为空');
        return;
      }
      var tagsList = String(tags[0] || '')
        .split(',')
        .map(function (s) {
          return s.trim();
        })
        .filter(Boolean);
      busy[1](true);
      error[1](null);

      if (inboxDraft) {
        var binding = {
          session_id: inboxDraft.session_id || sessionId,
          message_id: inboxDraft.message_id || messageId || '',
          dedupe_key: inboxDraft.dedupe_key
        };
        var commitBody = Object.assign({}, binding, {
          draft_id: inboxDraft.draft_id,
          draft_hash: inboxDraft.draft_hash
        });
        var prepared;
        if (isDelete) {
          // 删除不需要先改内容：用户点「确认删除」就是最终决定。
          prepared = Promise.resolve(inboxDraft);
        } else {
          var payload;
          if (operation === 'append' || operation === 'patch') {
            payload = Object.assign({}, draftPayload);
            if (operation === 'append') {
              payload.body = body;
            } else {
              if (draftPayload.body !== undefined || body) payload.body = body;
              var nextTitle = String(title[0] || '').trim();
              if (nextTitle) payload.title = nextTitle;
              payload.type = type[0] || payload.type;
              payload.tags = tagsList;
              if (Array.isArray(draftPayload.sources)) payload.sources = sourcesHook[0];
            }
          } else if (operation === 'session_log') {
            payload = Object.assign({}, draftPayload, {
              note: Object.assign({}, draftPayload.note || {}, {
                title: String(title[0] || '').trim(),
                body: body,
                type: type[0] || 'session',
                tags: tagsList
              })
            });
            payload.sources = sourcesHook[0];
          } else {
            payload = {
              title: String(title[0] || '').trim() || firstLine(body, 60) || '未命名笔记',
              body: body,
              type: type[0] || (operation === 'capture' ? 'answer' : 'concept'),
              tags: tagsList,
              sources: sourcesHook[0],
              status: 'active'
            };
          }
          prepared = API.req('POST', '/note-drafts/' + encodeURIComponent(inboxDraft.draft_id), {
            ...binding,
            draft_hash: inboxDraft.draft_hash,
            payload: payload
          });
        }
        prepared
          .then(function (draft) {
            var current = draft || inboxDraft;
            return API.req(
              'POST',
              '/notes/commit',
              Object.assign({}, binding, { draft_id: current.draft_id, draft_hash: current.draft_hash })
            );
          })
          .then(function (data) {
            busy[1](false);
            var mid = inboxDraft.message_id || messageId;
            if (mid && data && data.note_id) {
              savedByMessage[String(sessionId) + '|' + String(mid)] = data.note_id;
              capKeys(savedByMessage, SAVED_MAX);
            }
            UI.notify(
              'ok',
              isDelete
                ? UI.t('agent.drafts.deleted', '已删除这条笔记')
                : data && data.duplicate_of
                  ? '这条已经存过了'
                  : UI.t('agent.drafts.committed', '草稿已确认保存')
            );
            emit();
            if (props.onDone) props.onDone(data);
          })
          .catch(function (err) {
            busy[1](false);
            error[1]((err && err.message) || '保存失败');
          });
        return;
      }

      var payload = {
        title: String(title[0] || '').trim() || firstLine(body, 60) || '未命名笔记',
        body: body,
        type: type[0] || 'concept',
        tags: tagsList,
        sources: sourcesHook[0],
        status: 'active'
      };
      var existingDraft = summaryHook[0] && summaryHook[0].draft_id ? summaryHook[0] : null;
      var key = (existingDraft && existingDraft.dedupe_key) || dedupeKey(sessionId, messageId);
      var binding = { session_id: sessionId, message_id: messageId, dedupe_key: key };
      var draftRequest = existingDraft
        ? API.req('POST', '/note-drafts/' + encodeURIComponent(existingDraft.draft_id), {
            ...binding,
            draft_hash: existingDraft.draft_hash,
            payload: payload
          })
        : API.req('POST', '/note-drafts', { ...binding, payload: payload });
      draftRequest
        .then(function (draft) {
          return API.req('POST', '/notes/commit', {
            ...binding,
            draft_id: draft.draft_id,
            draft_hash: draft.draft_hash
          });
        })
        .then(function (data) {
          busy[1](false);
          if (messageId && data && data.note_id) {
            savedByMessage[String(sessionId) + '|' + String(messageId)] = data.note_id;
            capKeys(savedByMessage, SAVED_MAX);
          }
          UI.notify('ok', data && data.duplicate_of ? '这条已经存过了' : '已存进知识管家');
          emit();
          if (props.onDone) props.onDone(data);
        })
        .catch(function (err) {
          busy[1](false);
          error[1](err && err.message ? err.message : '保存失败');
        });
    }

    var collOptions = collections.map(function (c) {
      return { value: c.id, label: c.name };
    });

    var summaryInfo = summaryHook[0] || null;
    var draftLabel = inboxDraft ? DRAFT_OPERATION_LABEL[operation] || operation : '';
    var originLabel = inboxDraft ? DRAFT_ORIGIN_LABEL[inboxDraft.origin] || inboxDraft.origin || '' : '';
    var sourceCount = (sourcesHook[0] || []).length;
    var bodyHint = inboxDraft
      ? UI.tmpl(
          UI.t('agent.drafts.dialogHint', '这份草稿来自 {origin} · {op}，带 {cites} 处引用；只有你点确认后才会写入正式库。'),
          { origin: originLabel || '未知来源', op: draftLabel, cites: sourceCount }
        )
      : summaryInfo
        ? UI.tmpl(
            UI.t('agent.summaryHint', '草稿（尚未保存）：已按「结论 + 要点 + 引用」整理（{cites} 处引用）；请检查后再点击保存。'),
            { cites: (summaryInfo.citations || []).length }
          )
        : messageId
          ? UI.t('agent.summaryLoading', '正在整理这条回答…')
          : UI.t('agent.bodyHint', '引用写成 slug p.N，点开可跳到原文对应页');

    var lineId = inboxDraft && (inboxDraft.line_id || (draftPayload.progress && draftPayload.progress.line_id));
    var metaBits = [];
    if (inboxDraft && originLabel) metaBits.push('来源 ' + originLabel);
    if (inboxDraft && draftLabel) metaBits.push(draftLabel);
    if (inboxDraft && operation !== 'create' && (inboxDraft.note_id || draftPayload.note_id)) {
      metaBits.push('笔记 ' + (inboxDraft.note_id || draftPayload.note_id) + (inboxDraft.base_rev ? ' @' + inboxDraft.base_rev : ''));
    }
    if (lineId) metaBits.push('学习线 ' + lineId);
    if (inboxDraft && inboxDraft.expires_at) metaBits.push('草稿到期 ' + new Date(inboxDraft.expires_at).toLocaleString());
    var deleteTarget = draftPayload.slug || (inboxDraft && inboxDraft.note_id) || (inboxDraft && inboxDraft.payload && inboxDraft.payload.note_id) || '';
    var noteIdLabel = (inboxDraft && (inboxDraft.note_id || draftPayload.note_id)) || '';

    // UI.Modal 自己会 portal 到 body 并带上 .kb-portal（--kb-* 变量随之外移），
    // 这里再包一层 .kb-root 只会留下一个空壳 div。
    return h(
      UI.Modal,
      {
        title: isDelete ? UI.t('agent.drafts.deleteTitle', '确认删除笔记') : inboxDraft ? UI.t('agent.drafts.dialogTitle', '待确认草稿') : '存进知识管家',
        width: 620,
        onClose: busy[0] ? noop : props.onClose,
        footer: h(
          'div',
          { className: 'kb-modal-actions' },
          // 摘要是「重新组织」过的草稿；不满意就一键换成整段原文。
          !inboxDraft && messageId && props.showUseRaw !== false
            ? h(
                UI.Btn,
                { size: 'sm', kind: 'ghost', loading: loadingRaw[0], onClick: useRawText },
                UI.t('agent.useRaw', '改用原文全文')
              )
            : null,
          h('span', { className: 'kba-foot-spacer' }),
          h(UI.Btn, { onClick: props.onClose, disabled: busy[0] }, UI.t('action.cancel', '取消')),
          h(
            UI.Btn,
            { kind: isDelete ? 'danger' : 'primary', icon: isDelete ? 'trash' : 'check', loading: busy[0], onClick: submit },
            isDelete ? UI.t('agent.drafts.deleteConfirm', '确认删除') : UI.t('agent.saveConfirm', '保存笔记')
          )
        )
      },
      h(
        'div',
        { className: 'kba-form' + (inboxDraft ? ' kba-draft-form' : '') },
        metaBits.length
          ? h('div', { className: 'kba-draft-meta', style: { fontSize: 12, opacity: 0.72, marginBottom: 10 } }, metaBits.join(' · '))
          : null,
        isDelete
          ? h(
              'div',
              { className: 'kba-draft-delete' },
              h('p', null, UI.t('agent.drafts.deleteWarn', '删除会从知识库里移除这条笔记；这是草稿提案，只有你点「确认删除」后才会生效。')),
              deleteTarget
                ? h('p', { className: 'kba-draft-target', style: { fontFamily: 'monospace', fontSize: 13 } }, '目标：' + deleteTarget)
                : null
            )
          : null,
        isDelete
          ? null
          : h(
              UI.Field,
              { label: operation === 'append' ? '追加内容（整篇正文）' : '标题' },
              h(UI.Input, { value: title[0], onChange: title[1], placeholder: operation === 'append' ? (noteIdLabel || '') : '一句话说清这条笔记在讲什么' })
            ),
        isDelete
          ? null
          : h(
              'div',
              { className: 'kba-form-row' },
              h(
                UI.Field,
                { label: '类型' },
                h(UI.Select, {
                  value: type[0],
                  onChange: type[1],
                  options: [
                    { value: 'concept', label: '概念' },
                    { value: 'answer', label: '问答' },
                    { value: 'plan', label: '计划' },
                    { value: 'speculation', label: '推测' },
                    { value: 'session', label: '会话记录' }
                  ]
                })
              ),
              h(
                UI.Field,
                { label: '资料库' },
                h(UI.Select, { value: collection[0] || '', onChange: collection[1], options: collOptions })
              )
            ),
        isDelete
          ? null
          : h(
              UI.Field,
              { label: '标签', hint: '逗号分隔，最多 4 个' },
              h(UI.Input, { value: tags[0], onChange: tags[1], placeholder: 'partimento, cadence' })
            ),
        isDelete
          ? null
          : h(
              UI.Field,
              { label: operation === 'patch' ? '正文（不需要修改可留空）' : '正文', hint: bodyHint },
              h(UI.Textarea, { value: text[0], onChange: text[1], rows: operation === 'delete' ? 2 : 12, placeholder: '把结论写清楚：现象、依据、可复核的引用' })
            ),
        error[0] ? h(UI.ErrorBox, { error: { message: error[0] } }) : null
      )
    );
  }

  // ---------- 面 A：输入框上方一行状态条 ----------
  // 视觉参照 dsh-bottom-info-bar：整行居中、13px、次要色、`·` 分隔、
  // 窄屏逐级隐藏次要字段而不是换成一堆卡片行。
  function BarAction(props) {
    var p = props || {};
    return h(
      'button',
      {
        type: 'button',
        className: 'kba-bar-act' + (p.active ? ' is-active' : '') + (p.className ? ' ' + p.className : ''),
        onClick: p.onClick,
        title: p.title || p.label,
        'aria-label': p.title || p.label,
        'aria-pressed': p.active ? 'true' : undefined,
        'aria-expanded': p.expanded ? 'true' : 'false'
      },
      h(UI.Icon, { name: p.icon, size: 13 }),
      h('span', { className: 'kba-bar-act-label' }, p.label)
    );
  }

  /** dock 右侧的「PDF 跳转 N」：0 时灰态，但仍可点开看空态/开关。 */
  function JumpButton(props) {
    var p = props || {};
    var total = Number(p.total) || 0;
    var label = UI.t('agent.jumps.button', 'PDF 跳转');
    var aria = UI.tmpl(UI.t('agent.jumps.buttonAria', '本对话 PDF 跳转 {n} 处'), { n: total });
    return h(
      'button',
      {
        type: 'button',
        className: 'kba-bar-act kba-jump-btn' + (p.active ? ' is-active' : '') + (total ? '' : ' is-empty'),
        title: aria,
        'aria-label': aria,
        'aria-haspopup': 'dialog',
        'aria-expanded': p.active ? 'true' : 'false',
        onClick: p.onClick
      },
      h(UI.Icon, { name: 'doc', size: 13 }),
      h('span', { className: 'kba-bar-act-label' }, label),
      h('b', { className: 'kba-jump-n' }, String(total))
    );
  }

  /** dock 右侧的「草稿 N」：Host agent / MCP 的待确认提案都收在这里。 */
  function DraftButton(props) {
    var p = props || {};
    var total = Number(p.total) || 0;
    var label = UI.t('agent.drafts.button', '草稿');
    var aria = UI.tmpl(UI.t('agent.drafts.buttonAria', '本对话待确认草稿 {n} 份'), { n: total });
    return h(
      'button',
      {
        type: 'button',
        className: 'kba-bar-act kba-draft-btn' + (p.active ? ' is-active' : '') + (total ? '' : ' is-empty'),
        title: aria,
        'aria-label': aria,
        'aria-haspopup': 'dialog',
        'aria-expanded': p.active ? 'true' : 'false',
        onClick: p.onClick
      },
      h(UI.Icon, { name: 'note', size: 13 }),
      h('span', { className: 'kba-bar-act-label' }, label),
      h('b', { className: 'kba-jump-n' }, String(total))
    );
  }

  /** dock 右侧的「学习」：显示 Host 学习绑定状态，点开可绑定/解除并跳学习面板。 */
  function LearnButton(props) {
    var p = props || {};
    var bound = !!p.bound;
    var label = UI.t('agent.learn.button', '学习');
    var aria = bound
      ? UI.t('agent.learn.boundAria', '已绑定学习线，查看学习状态')
      : UI.t('agent.learn.unboundAria', '尚未绑定学习线');
    return h(
      'button',
      {
        type: 'button',
        className: 'kba-bar-act kba-learn-btn' + (p.active ? ' is-active' : '') + (bound ? '' : ' is-empty'),
        title: aria,
        'aria-label': aria,
        'aria-haspopup': 'dialog',
        'aria-expanded': p.active ? 'true' : 'false',
        onClick: p.onClick
      },
      h(UI.Icon, { name: 'line', size: 13 }),
      h('span', { className: 'kba-bar-act-label' }, label),
      h('b', { className: 'kba-jump-n' }, bound ? '●' : '—')
    );
  }

  /** 学习绑定浮层：绑定/解除走 Host /learning/bind|unbind，状态复用 /session state 的 learning 字段。 */
  function LearnPopover(props) {
    var sessionId = props.sessionId;
    var anchorEl = props.anchorEl;
    var onClose = props.onClose;
    var learning = props.learning || null;
    var boxRef = React.useRef(null);
    var lineRef = React.useState('');
    var busyRef = React.useState(false);
    var errorRef = React.useState(null);
    var lineId = lineRef[0];
    var busy = busyRef[0];
    var error = errorRef[0];
    useDismiss(boxRef, { current: anchorEl }, onClose);

    var binding = null;
    if (learning) {
      var boundLine = learning.line_id || (learning.line && learning.line.line_id) || '';
      if (boundLine) {
        binding = {
          lineId: boundLine,
          source: learning.source || '',
          status: learning.status || '',
          currentConcept: learning.current_concept || null,
          currentDomain: learning.current_domain || null,
          progress: Array.isArray(learning.progress) ? learning.progress : [],
          candidates: Array.isArray(learning.candidates) ? learning.candidates : []
        };
      } else if (learning.status === 'needs_choice' && Array.isArray(learning.candidates)) {
        binding = { lineId: '', source: '', status: 'needs_choice', candidates: learning.candidates, progress: [] };
      }
    }

    function bind(line) {
      if (!line || busy) return;
      busyRef[1](true);
      errorRef[1](null);
      API.req('POST', '/learning/bind', { session_id: sessionId, line_id: line }).then(
        function () {
          busyRef[1](false);
          lineRef[1]('');
          UI.notify('ok', '已绑定学习线：' + line);
          loadState(sessionId);
        },
        function (err) {
          busyRef[1](false);
          errorRef[1]((err && err.message) || '绑定学习线失败');
        }
      );
    }

    function unbind() {
      if (busy) return;
      busyRef[1](true);
      errorRef[1](null);
      API.req('POST', '/learning/unbind', { session_id: sessionId }).then(
        function () {
          busyRef[1](false);
          UI.notify('ok', '已解除学习线绑定');
          loadState(sessionId);
        },
        function (err) {
          busyRef[1](false);
          errorRef[1]((err && err.message) || '解除绑定失败');
        }
      );
    }

    var body;
    if (!binding) {
      body = h(
        'div',
        { className: 'kba-pop-state is-empty' },
        h(UI.Icon, { name: 'line', size: 18 }),
        h(
          'span',
          null,
          UI.t(
            'agent.learn.empty',
            '本会话还没有绑定学习线。输入学习线 ID 绑定后，面板与训练事件会续到同一条线。'
          )
        )
      );
    } else if (binding.lineId) {
      body = h(
        'div',
        { className: 'kba-learn-body' },
        h(
          'div',
          { className: 'kba-learn-row' },
          h('span', { className: 'kba-learn-k' }, '学习线'),
          h('code', null, binding.lineId)
        ),
        binding.status ? h('div', { className: 'kba-learn-row' }, h('span', { className: 'kba-learn-k' }, '状态'), h('span', null, binding.status)) : null,
        binding.source ? h('div', { className: 'kba-learn-row' }, h('span', { className: 'kba-learn-k' }, '来源'), h('span', null, binding.source)) : null,
        binding.currentDomain
          ? h(
              'div',
              { className: 'kba-learn-row' },
              h('span', { className: 'kba-learn-k' }, '当前域'),
              h('span', null, binding.currentDomain.title || binding.currentDomain.domain_id || '')
            )
          : null,
        binding.currentConcept
          ? h(
              'div',
              { className: 'kba-learn-row' },
              h('span', { className: 'kba-learn-k' }, '当前知识点'),
              h('span', null, binding.currentConcept.title || binding.currentConcept.concept_id || '')
            )
          : null,
        binding.progress.length
          ? h(
              'div',
              { className: 'kba-learn-progress' },
              binding.progress.slice(0, 3).map(function (row, i) {
                return h(
                  'div',
                  { key: 'p-' + i, className: 'kba-learn-row' },
                  h('span', { className: 'kba-learn-k' }, row.scope_key || row.scope_type || '进度'),
                  h('span', null, String(Math.round(Number(row.effective_score || 0) * 100)) + '%')
                );
              })
            )
          : null,
        h(
          UI.Btn,
          { size: 'sm', kind: 'ghost', loading: busy, onClick: unbind },
          UI.t('agent.learn.unbind', '解除绑定')
        )
      );
    } else {
      body = h(
        'div',
        { className: 'kba-learn-body' },
        h(
          'div',
          { className: 'kba-pop-state is-empty' },
          h(UI.Icon, { name: 'line', size: 18 }),
          h('span', null, '这条会话有多个候选学习线，请明确选一条（平台不替你挑）。')
        ),
        (binding.candidates || []).map(function (candidate, i) {
          var id = candidate.line_id || (candidate.line && candidate.line.line_id) || '';
          return h(
            UI.Btn,
            {
              key: 'lc-' + i,
              size: 'sm',
              loading: busy,
              disabled: !id,
              onClick: function () {
                bind(id);
              }
            },
            id || '未知学习线'
          );
        })
      );
    }

    return h(
      'div',
      {
        className: 'kb-root kba-learn-pop',
        ref: boxRef,
        role: 'dialog',
        'aria-label': UI.t('agent.learn.title', '学习绑定'),
        style: overlayPosition(anchorEl, 380, 440)
      },
      h(
        'div',
        { className: 'kba-pop-head' },
        h(
          'div',
          { className: 'kba-pop-title' },
          h(UI.Icon, { name: 'line', size: 14 }),
          h('span', null, UI.t('agent.learn.title', '学习绑定'))
        ),
        h(
          UI.Btn,
          { size: 'sm', kind: 'ghost', icon: 'refresh', onClick: function () { loadState(sessionId); } },
          UI.t('agent.learn.refresh', '刷新')
        )
      ),
      h('div', { className: 'kba-pop-body' }, body),
      error ? h('div', { className: 'kba-pop-state is-error', role: 'alert' }, error) : null,
      h(
        'div',
        { className: 'kba-learn-bind' },
        h(UI.Input, {
          value: lineId,
          onChange: function (value) {
            lineRef[1](value);
          },
          placeholder: '学习线 ID（line_…）'
        }),
        h(UI.Btn, { size: 'sm', kind: 'primary', loading: busy, disabled: !lineId, onClick: function () { bind(lineId); } }, '绑定')
      ),
      h(
        'div',
        { className: 'kba-pop-foot' },
        h(
          UI.Btn,
          {
            size: 'sm',
            onClick: function () {
              openPanel('learning');
              onClose();
            }
          },
          UI.t('agent.learn.open', '打开学习面板')
        )
      )
    );
  }

  /** 待确认草稿列表：点一份 → 打开同一个 NoteDialog 预览/修改/确认。 */
  function DraftPopover(props) {
    var sessionId = props.sessionId;
    var anchorEl = props.anchorEl;
    var onClose = props.onClose;
    var onPick = props.onPick;
    var boxRef = React.useRef(null);
    var aliveRef = React.useRef(true);
    var rowsHook = React.useState([]);
    var loadingHook = React.useState(true);
    var errorHook = React.useState(null);
    var openingHook = React.useState('');
    var rows = rowsHook[0];
    var loading = loadingHook[0];
    var error = errorHook[0];
    var opening = openingHook[0];

    useDismiss(boxRef, { current: anchorEl }, onClose);

    function load() {
      if (!sessionId) return Promise.resolve(null);
      return API.req('GET', '/note-drafts?session_id=' + encodeURIComponent(sessionId) + '&limit=50')
        .then(function (res) {
          if (!aliveRef.current) return null;
          rowsHook[1]((res && res.drafts) || []);
          loadingHook[1](false);
          errorHook[1](null);
          return res;
        })
        .catch(function (err) {
          if (!aliveRef.current) return null;
          loadingHook[1](false);
          errorHook[1](err && err.message ? String(err.message) : String(err || ''));
          return null;
        });
    }

    React.useEffect(
      function () {
        aliveRef.current = true;
        load();
        return function () {
          aliveRef.current = false;
        };
      },
      [sessionId]
    );

    function open(row) {
      if (!row || opening) return;
      openingHook[1](row.draft_id);
      errorHook[1](null);
      API.req('GET', '/note-drafts/' + encodeURIComponent(row.draft_id) + '?session_id=' + encodeURIComponent(sessionId))
        .then(function (draft) {
          if (!aliveRef.current) return null;
          if (!draft || !draft.draft_id) throw new Error('草稿已过期或被移除');
          openingHook[1]('');
          onPick(draft);
          return null;
        })
        .catch(function (err) {
          if (!aliveRef.current) return;
          openingHook[1]('');
          errorHook[1]((err && err.message) || '读取草稿失败');
        });
    }

    var body = null;
    if (loading && !rows.length) {
      body = h('div', { className: 'kba-pop-state' }, h(UI.Loading, { text: UI.t('agent.drafts.loading', '正在读取待确认草稿…') }));
    } else if (error && !rows.length) {
      body = h(
        'div',
        { className: 'kba-pop-state is-error', role: 'alert' },
        h(UI.Icon, { name: 'warn', size: 14 }),
        h('span', null, UI.t('agent.drafts.loadFail', '草稿列表没能加载')),
        h(
          UI.Btn,
          {
            size: 'sm',
            onClick: function () {
              loadingHook[1](true);
              errorHook[1](null);
              load();
            }
          },
          UI.t('reader.retry', '重试')
        )
      );
    } else if (!rows.length) {
      body = h(
        'div',
        { className: 'kba-pop-state is-empty' },
        h(UI.Icon, { name: 'note', size: 18 }),
        h(
          'span',
          null,
          UI.t(
            'agent.drafts.empty',
            '本对话没有待确认草稿。Agent / MCP 想存笔记时会先放到这里，只有你点确认才会落库。'
          )
        )
      );
    } else {
      body = h(
        'div',
        { className: 'kba-draft-list', style: { display: 'flex', flexDirection: 'column', gap: 8 } },
        rows.map(function (row) {
          var op = DRAFT_OPERATION_LABEL[row.operation] || row.operation || '';
          var origin = DRAFT_ORIGIN_LABEL[row.origin] || row.origin || '';
          var preview = (row.payload && (row.payload.body_preview || row.payload.title)) || '';
          var isDelete = row.operation === 'delete';
          return h(
            'div',
            {
              className: 'kba-draft-row',
              key: row.draft_id,
              'data-draft-id': row.draft_id,
              style: { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid rgba(127,127,127,0.18)' }
            },
            h(
              'div',
              { className: 'kba-draft-row-main' },
              h(
                'div',
                { className: 'kba-draft-row-head' },
                h('b', null, op),
                origin ? h('span', { className: 'kba-draft-origin' }, origin) : null,
                isDelete ? h('span', { className: 'kba-draft-op is-danger' }, '删除') : null
              ),
              h('div', { className: 'kba-draft-row-preview', style: { fontSize: 12, opacity: 0.75, marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 300 } }, preview || '（无标题预览）')
            ),
            h(
              UI.Btn,
              { size: 'sm', kind: isDelete ? 'danger' : 'default', loading: opening === row.draft_id, onClick: function () { open(row); } },
              isDelete ? UI.t('agent.drafts.viewDelete', '确认删除') : UI.t('agent.drafts.view', '查看')
            )
          );
        })
      );
    }

    return h(
      'div',
      {
        className: 'kb-root kba-draft-pop',
        ref: boxRef,
        role: 'dialog',
        'aria-label': UI.tmpl(UI.t('agent.drafts.title', '待确认草稿 {n} 份'), { n: rows.length }),
        style: overlayPosition(anchorEl, 440, 480)
      },
      h(
        'div',
        { className: 'kba-pop-head' },
        h(
          'div',
          { className: 'kba-pop-title' },
          h(UI.Icon, { name: 'note', size: 14 }),
          h('span', null, UI.tmpl(UI.t('agent.drafts.title', '待确认草稿 {n} 份'), { n: rows.length }))
        ),
        h(
          UI.Btn,
          { size: 'sm', kind: 'ghost', icon: 'refresh', loading: loading, onClick: load, style: { marginLeft: 'auto' } },
          UI.t('agent.drafts.refresh', '刷新')
        )
      ),
      h('div', { className: 'kba-pop-body' }, body),
      h(
        'div',
        { className: 'kba-pop-foot' },
        h('span', { className: 'kba-draft-foot-hint' }, UI.t('agent.drafts.footHint', '只有点开并确认的那一份会写进正式库'))
      )
    );
  }

  function DockBar(props) {
    var sessionId = props && props.sessionId;
    var state = useSessionState(sessionId);
    var dialog = React.useState(false);
    var picked = React.useState(null);
    var scopeBusy = React.useState(false);
    // 四个浮层互斥：同一时刻只开一个（null | 'search' | 'jumps' | 'drafts' | 'learning'）。
    var panel = React.useState(null);
    var barRef = React.useRef(null);
    if (!sessionId) return null;

    var collections = (state && state.collections) || [];
    var cid = currentCollection(state);
    var col = null;
    for (var i = 0; i < collections.length; i += 1) {
      if (collections[i].id === cid) col = collections[i];
    }
    var scope = scopeOf(state);
    var scopeValue = scopeValueOf(state);
    var scopeOptions = [{ value: SCOPE_ALL, label: UI.t('agent.scopeAll', '全部资料库') }];
    for (var j = 0; j < collections.length; j += 1) {
      scopeOptions.push({ value: collections[j].id, label: collections[j].name });
    }
    // 选中的库可能已经不在列表里（被删/换个仓库）：补一项，别让下拉显示成「全部」。
    if (scope.mode === 'one' && scopeValue) {
      var known = false;
      for (var k = 0; k < scopeOptions.length; k += 1) {
        if (scopeOptions[k].value === scopeValue) known = true;
      }
      if (!known) scopeOptions.push({ value: scopeValue, label: scope.collection_name || scopeValue });
    }
    var notes = (state && state.notes) || { total: 0 };
    var activity = (state && state.activity) || {};
    var dot = indexDot({ collection: col });
    var jumpsInfo = (state && state.jumps) || {};
    var jumpTotal = Number(jumpsInfo.total) || 0;
    var draftsInfo = (state && state.drafts) || {};
    var draftPending = Number(draftsInfo.pending) || 0;
    var learning = (state && state.learning) || null;
    var learningBound = !!(learning && (learning.line_id || (learning.line && learning.line.line_id)));

    function togglePanel(name) {
      panel[1](panel[0] === name ? null : name);
    }

    var bits = [];
    // 资料库是**可选**的：选「全部资料库」时对话里的 kb_* 工具可跨库检索，
    // 选某一个库时宿主会把这个库当作硬范围（见 src/host/agent.js 的 scopeOf/target）。
    bits.push(
      h(
        'select',
        {
          key: 'scope',
          className: 'kba-scope',
          value: scopeValue,
          title: UI.t('agent.scopeTitle', '这个会话能查哪个资料库'),
          'aria-label': UI.t('agent.scopeTitle', '这个会话能查哪个资料库'),
          disabled: scopeBusy[0] || !collections.length,
          onChange: function (ev) {
            var value = ev.target.value;
            scopeBusy[1](true);
            var next =
              value === SCOPE_ALL
                ? { mode: 'all' }
                : {
                    mode: 'one',
                    collection: value,
                    collection_name: (function () {
                      for (var k = 0; k < collections.length; k += 1) {
                        if (collections[k].id === value) return collections[k].name;
                      }
                      return value;
                    })()
                  };
            saveScope(sessionId, state, next)
              .catch(function (err) {
                UI.notify('err', (err && err.message) || '切换资料库失败');
              })
              .then(function () {
                scopeBusy[1](false);
              });
          }
        },
        scopeOptions.map(function (opt) {
          return h('option', { key: opt.value, value: opt.value }, opt.label);
        })
      )
    );
    bits.push(
      h('span', { className: 'kba-bar-meta kba-bar-hide-md', key: 'notes' }, '笔记 ', h('b', null, String(notes.total || 0)))
    );
    if (activity.searches) {
      bits.push(
        h('span', { className: 'kba-bar-meta kba-bar-hide-lg', key: 'act' }, '本轮查了 ', h('b', null, String(activity.searches)), ' 次')
      );
    }

    return h(
      'div',
      { className: 'kb-root kba-bar', 'data-role': 'kb-bar' },
      h(
        'div',
        { className: 'kba-bar-inner', ref: barRef },
        h(
          'button',
          {
            type: 'button',
            className: 'kba-bar-lead',
            onClick: function () {
              openPanel();
            },
            title: UI.t('agent.open', '打开知识管家面板')
          },
          h(UI.Icon, { name: 'book', size: 13 }),
          h('span', { className: 'kba-bar-name' }, UI.t('label', '知识管家')),
          h('span', { className: 'kba-bar-dot' }, h(UI.StatusDot, { state: dot }))
        ),
        h('span', { className: 'kba-bar-body' }, bits),
        h(
          'span',
          { className: 'kba-bar-actions' },
          h(BarAction, {
            icon: 'search',
            label: UI.t('action.search', '搜索'),
            title: UI.t('agent.searchTitle', '在当前对话里搜索知识库'),
            active: panel[0] === 'search',
            expanded: panel[0] === 'search',
            onClick: function () {
              // 内联搜索：不打开面板、不切路由。
              togglePanel('search');
            }
          }),
          h(JumpButton, {
            total: jumpTotal,
            active: panel[0] === 'jumps',
            onClick: function () {
              togglePanel('jumps');
            }
          }),
          h(BarAction, {
            icon: 'note',
            label: UI.t('agent.saveNote', '存成笔记'),
            title: UI.t('agent.noteTitle', '把这次结论写成一条笔记'),
            onClick: function () {
              panel[1](null);
              picked[1](null);
              dialog[1](true);
            }
          }),
          h(DraftButton, {
            total: draftPending,
            active: panel[0] === 'drafts',
            onClick: function () {
              togglePanel('drafts');
            }
          }),
          h(LearnButton, {
            bound: learningBound,
            active: panel[0] === 'learning',
            onClick: function () {
              togglePanel('learning');
            }
          })
        )
      ),
      panel[0] === 'search'
        ? portal(
            h(InlineSearch, {
              key: 'kba-inline-search',
              sessionId: sessionId,
              anchorEl: barRef.current,
              onClose: function () {
                panel[1](null);
              }
            })
          )
        : null,
      panel[0] === 'jumps'
        ? portal(
            h(JumpPopover, {
              key: 'kba-jump-popover',
              sessionId: sessionId,
              anchorEl: barRef.current,
              onClose: function () {
                panel[1](null);
              }
            })
          )
        : null,
      panel[0] === 'drafts'
        ? portal(
            h(DraftPopover, {
              key: 'kba-draft-popover',
              sessionId: sessionId,
              anchorEl: barRef.current,
              onClose: function () {
                panel[1](null);
              },
              onPick: function (draft) {
                panel[1](null);
                picked[1](draft);
                dialog[1](true);
              }
            })
          )
        : null,
      panel[0] === 'learning'
        ? portal(
            h(LearnPopover, {
              key: 'kba-learn-popover',
              sessionId: sessionId,
              anchorEl: barRef.current,
              learning: learning,
              onClose: function () {
                panel[1](null);
              }
            })
          )
        : null,
      dialog[0]
        ? h(NoteDialog, {
            key: picked[0] ? picked[0].draft_id : 'kba-note-new',
            draft: picked[0],
            sessionId: sessionId,
            collection: cid,
            onClose: function () {
              dialog[1](false);
              picked[1](null);
            },
            onDone: function () {
              dialog[1](false);
              picked[1](null);
              loadState(sessionId);
            }
          })
        : null
    );
  }

  // ---------- 内联搜索（§3.2）：固定在 dock 上方，不切路由 ----------
  function InlineSearch(props) {
    var sessionId = props.sessionId;
    var anchorEl = props.anchorEl;
    var onClose = props.onClose;
    var inputRef = React.useRef(null);
    var boxRef = React.useRef(null);
    var aborter = React.useRef(null);
    var reqSeq = React.useRef(0);
    var queryHook = React.useState('');
    var resultsHook = React.useState([]);
    var loadingHook = React.useState(false);
    var errorHook = React.useState(null);
    var degradedHook = React.useState(false);
    var activeHook = React.useState(-1);
    var searchedHook = React.useState(false);
    var query = queryHook[0];
    var results = resultsHook[0];
    var loading = loadingHook[0];
    var error = errorHook[0];
    var degraded = degradedHook[0];
    var active = activeHook[0];
    var searched = searchedHook[0];

    useDismiss(boxRef, { current: anchorEl }, onClose);

    React.useEffect(function () {
      if (inputRef.current && typeof inputRef.current.focus === 'function') inputRef.current.focus();
      return function () {
        try {
          if (aborter.current && typeof aborter.current.abort === 'function') aborter.current.abort();
        } catch (err) {
          /* 已结束 */
        }
      };
    }, []);

    function searchNow(rawQuery) {
      var text = String(rawQuery || '').trim();
      reqSeq.current += 1;
      var seq = reqSeq.current;
      try {
        if (aborter.current && typeof aborter.current.abort === 'function') aborter.current.abort();
      } catch (err) {
        /* 已结束 */
      }
      if (!text) {
        resultsHook[1]([]);
        loadingHook[1](false);
        errorHook[1](null);
        degradedHook[1](false);
        searchedHook[1](false);
        activeHook[1](-1);
        return;
      }
      var ctl = null;
      try {
        if (typeof AbortController === 'function') ctl = new AbortController();
        else if (typeof window !== 'undefined' && typeof window.AbortController === 'function') ctl = new window.AbortController();
      } catch (err) {
        ctl = null;
      }
      aborter.current = ctl;
      loadingHook[1](true);
      errorHook[1](null);
      searchedHook[1](true);
      API.req(
        'GET',
        apiPath(sessionId, '/search') + API.qs({ q: text, k: 8 }),
        undefined,
        ctl ? { signal: ctl.signal } : undefined
      )
        .then(function (data) {
          if (seq !== reqSeq.current) return;
          var list = (data && data.results) || [];
          loadingHook[1](false);
          resultsHook[1](list);
          degradedHook[1](!!(data && data.degraded));
          activeHook[1](list.length ? 0 : -1);
        })
        .catch(function (err) {
          if (seq !== reqSeq.current) return;
          if (err && (err.name === 'AbortError' || err.code === 'aborted')) return;
          loadingHook[1](false);
          errorHook[1](err && err.message ? String(err.message) : String(err || ''));
        });
    }

    // 250ms 防抖；输入清空时立刻收起结果，不发请求。
    React.useEffect(
      function () {
        var text = String(query || '').trim();
        if (!text) {
          // 清空输入：把还在路上的请求也放弃，否则它的结果回来会重新填满列表。
          reqSeq.current += 1;
          try {
            if (aborter.current && typeof aborter.current.abort === 'function') aborter.current.abort();
          } catch (err) {
            /* 已结束 */
          }
          resultsHook[1]([]);
          loadingHook[1](false);
          errorHook[1](null);
          searchedHook[1](false);
          activeHook[1](-1);
          return undefined;
        }
        var timer = setTimeout(function () {
          searchNow(text);
        }, 250);
        return function () {
          clearTimeout(timer);
        };
      },
      [query, sessionId]
    );

    function openHit(hit) {
      if (!hit) return;
      // 先关浮层再开阅读器：阅读器是页面内浮层，不应叠在搜索框下面。
      openJump(
        { doc_id: hit.doc_id, book_page: hit.page, pdf_page: hit.pdf_page, title: hit.title, anchor: hit.anchor },
        onClose
      );
    }

    function onKeyDown(ev) {
      if (!ev) return;
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
        return;
      }
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (results.length) activeHook[1]((active + 1) % results.length);
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (results.length) activeHook[1]((active <= 0 ? results.length : active) - 1);
        return;
      }
      if (ev.key === 'Enter') {
        ev.preventDefault();
        if (results.length) openHit(results[active >= 0 ? active : 0]);
        else searchNow(query);
      }
    }

    var state = null;
    if (error) {
      state = h(
        'div',
        { className: 'kba-search-state is-error', role: 'alert' },
        h(UI.Icon, { name: 'warn', size: 14 }),
        h('span', null, UI.tmpl(UI.t('agent.searchFail', '搜索失败：{msg}'), { msg: error })),
        h(
          UI.Btn,
          {
            size: 'sm',
            onClick: function () {
              searchNow(query);
            }
          },
          UI.t('agent.searchRetry', '重试')
        )
      );
    } else if (loading && !results.length) {
      state = h(
        'div',
        { className: 'kba-search-state' },
        h(UI.Loading, { text: UI.t('agent.searchLoading', '正在搜索…') })
      );
    } else if (searched && !results.length) {
      state = h(
        'div',
        { className: 'kba-search-state is-empty' },
        h(UI.Icon, { name: 'search', size: 16 }),
        h('span', null, UI.t('agent.searchEmpty', '没有找到。试试更短的关键词，或切换资料库范围。'))
      );
    } else {
      state = h(
        'div',
        { className: 'kba-search-list', id: 'kba-search-list', role: 'listbox' },
        results.map(function (hit, idx) {
          var cite = hit.citation || (hit.slug ? '[[' + hit.slug + '#p' + (hit.page || 1) + ']]' : '');
          var pageText = jumpPageText({ book_page: hit.page, pdf_page: hit.pdf_page, anchor: hit.anchor });
          return h(
            'button',
            {
              type: 'button',
              key: 'kba-hit-' + (hit.doc_id || idx) + '-' + idx,
              id: 'kba-search-opt-' + idx,
              role: 'option',
              'aria-selected': idx === active ? 'true' : 'false',
              className: 'kba-search-hit' + (idx === active ? ' is-active' : ''),
              onMouseEnter: function () {
                activeHook[1](idx);
              },
              onClick: function () {
                openHit(hit);
              }
            },
            h(
              'span',
              { className: 'kba-search-hit-top' },
              cite ? h('span', { className: 'kba-cite' }, cite) : null,
              h('span', { className: 'kba-search-hit-title' }, jumpTitle(hit)),
              pageText ? h('span', { className: 'kba-search-hit-page' }, pageText) : null
            ),
            hit.heading ? h('span', { className: 'kba-search-hit-heading' }, truncate(hit.heading, 80)) : null,
            hit.snippet ? h('span', { className: 'kba-search-hit-snippet' }, truncate(hit.snippet, 160)) : null,
            hit.collection ? h('span', { className: 'kba-search-hit-col' }, '〔' + hit.collection + '〕') : null
          );
        }),
        degraded
          ? h(
              'div',
              { className: 'kba-search-degraded', role: 'status' },
              h(UI.Icon, { name: 'info', size: 12 }),
              h('span', null, UI.t('agent.searchDegraded', '跨库检索降级：结果可能不全'))
            )
          : null
      );
    }

    return h(
      'div',
      {
        className: 'kb-root kba-inline-search',
        ref: boxRef,
        role: 'dialog',
        'aria-label': UI.t('agent.searchAria', '在知识库中搜索'),
        style: overlayPosition(anchorEl, 560, 640)
      },
      h(
        'div',
        { className: 'kba-search-head' },
        h(UI.Icon, { name: 'search', size: 14 }),
        h('input', {
          ref: inputRef,
          className: 'kba-search-input',
          type: 'text',
          value: query,
          placeholder: UI.t('agent.searchPlaceholder', '搜索资料与笔记…'),
          'aria-label': UI.t('agent.searchAria', '在知识库中搜索'),
          'aria-controls': 'kba-search-list',
          'aria-expanded': results.length ? 'true' : 'false',
          'aria-activedescendant': active >= 0 && results[active] ? 'kba-search-opt-' + active : undefined,
          autoComplete: 'off',
          spellCheck: false,
          onChange: function (ev) {
            queryHook[1](ev.target.value);
          },
          onKeyDown: onKeyDown
        }),
        h(
          'button',
          {
            type: 'button',
            className: 'kba-search-close',
            onClick: onClose,
            title: UI.t('agent.searchClose', '关闭搜索'),
            'aria-label': UI.t('agent.searchClose', '关闭搜索')
          },
          h(UI.Icon, { name: 'close', size: 13 })
        )
      ),
      h('div', { className: 'kba-search-body' }, state),
      h(
        'div',
        { className: 'kba-search-foot' },
        h('span', { className: 'kba-search-hint' }, UI.t('agent.searchHint', 'Enter 搜索 · ↑↓ 选择 · Esc 关闭')),
        results.length
          ? h(
              'span',
              { className: 'kba-search-count' },
              UI.tmpl(UI.t('agent.searchResults', '{n} 条结果'), { n: results.length })
            )
          : null
      )
    );
  }

  // ---------- 跳转行（浮层与轮末行共用） ----------
  function JumpLine(props) {
    var jump = props.jump || {};
    var text = jumpPageText(jump);
    var title = jumpTitle(jump);
    var aria = UI.tmpl(UI.t('agent.jumps.rowAria', '打开《{title}》{page}'), { title: title, page: text });
    return h(
      'button',
      {
        type: 'button',
        className: 'kba-jump-row' + (props.compact ? ' is-compact' : ''),
        title: aria,
        'aria-label': aria,
        onClick: function (ev) {
          if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
          if (props.onOpen) props.onOpen(jump);
        }
      },
      h(
        'span',
        { className: 'kba-jump-row-top' },
        h('span', { className: 'kba-jump-row-title' }, title),
        text ? h('span', { className: 'kba-jump-row-page' }, text) : null
      ),
      !props.compact && jump.quote
        ? h('span', { className: 'kba-jump-row-quote' }, truncate(jump.quote, 120))
        : null
    );
  }

  // ---------- 跳转浮层（§3.3） ----------
  function JumpPopover(props) {
    var sessionId = props.sessionId;
    var anchorEl = props.anchorEl;
    var initialTurn = props.initialTurn;
    var onClose = props.onClose;
    var version = useJumpVersion();
    var boxRef = React.useRef(null);
    var aliveRef = React.useRef(true);
    var dataHook = React.useState(null);
    var loadingHook = React.useState(true);
    var errorHook = React.useState(null);
    var busyHook = React.useState(false);
    var data = dataHook[0];
    var loading = loadingHook[0];
    var error = errorHook[0];
    var busy = busyHook[0];

    useDismiss(boxRef, { current: anchorEl }, onClose);

    function load() {
      if (!sessionId) return Promise.resolve(null);
      return API.req('GET', apiPath(sessionId, '/jumps'))
        .then(function (res) {
          if (!aliveRef.current) return null;
          dataHook[1](res || { enabled: true, total: 0, turns: [] });
          loadingHook[1](false);
          errorHook[1](null);
          return res;
        })
        .catch(function (err) {
          if (!aliveRef.current) return null;
          loadingHook[1](false);
          errorHook[1](err && err.message ? String(err.message) : String(err || ''));
          return null;
        });
    }

    React.useEffect(
      function () {
        aliveRef.current = true;
        load();
        return function () {
          aliveRef.current = false;
        };
      },
      [sessionId, version]
    );

    function toggleEnabled(next) {
      var before = data ? data.enabled !== false : true;
      // 乐观更新：开关先动，失败回滚并提示。
      dataHook[1](Object.assign({}, data || { enabled: true, total: 0, turns: [] }, { enabled: next }));
      busyHook[1](true);
      API.req('POST', apiPath(sessionId, '/jumps/settings'), { enabled: next })
        .then(function () {
          if (!aliveRef.current) return null;
          emitJumps();
          return refreshState(sessionId);
        })
        .catch(function () {
          if (!aliveRef.current) return null;
          dataHook[1](Object.assign({}, data || { enabled: true, total: 0, turns: [] }, { enabled: before }));
          UI.notify('err', UI.t('agent.jumps.settingsFail', '开关没有保存，请重试'));
        })
        .then(function () {
          if (aliveRef.current) busyHook[1](false);
        });
    }

    function rescan() {
      if (busy) return;
      var turns = [];
      ((data && data.turns) || []).forEach(function (group) {
        if (group && group.turn !== undefined && group.turn !== null) turns.push(Number(group.turn));
      });
      // 当前正在进行的这一轮也扫一次：宿主按 turn 幂等，不会重复记。
      var cached = stateCache[sessionId] && stateCache[sessionId].data;
      var current = cached && cached.activity && Number(cached.activity.turn);
      if (current) turns.push(current);
      var seen = {};
      turns = turns.filter(function (turn) {
        if (!isFinite(turn) || turn <= 0 || seen[turn]) return false;
        seen[turn] = true;
        return true;
      });
      busyHook[1](true);
      runLimited(turns, 2, function (turn) {
        return API.req('POST', apiPath(sessionId, '/jumps/scan'), { turn: turn, force: true });
      })
        .then(function (failed) {
          if (!aliveRef.current) return null;
          emitJumps();
          return load().then(function () {
            return refreshState(sessionId);
          }).then(function () {
            if (failed) {
              UI.notify('warn', UI.tmpl(UI.t('agent.jumps.rescanPartial', '有 {n} 轮没扫描成功，稍后可再试'), { n: failed }));
            } else {
              UI.notify('info', UI.tmpl(UI.t('agent.jumps.rescanOk', '已重新扫描 {n} 轮'), { n: turns.length }));
            }
          });
        })
        .then(function () {
          if (aliveRef.current) busyHook[1](false);
        });
    }

    var enabled = !data || data.enabled !== false;
    var total = data && data.total !== undefined && data.total !== null ? Number(data.total) || 0 : 0;
    var groups = ((data && data.turns) || []).filter(function (group) {
      return group && group.jumps && group.jumps.length;
    });
    groups = groups.slice().sort(function (a, b) {
      var at = Number(a.turn) || 0;
      var bt = Number(b.turn) || 0;
      // 从某一轮点进来的（轮末行的「还有 N 页」）把那一轮排最上面。
      if (initialTurn !== undefined && initialTurn !== null) {
        if (at === Number(initialTurn)) return -1;
        if (bt === Number(initialTurn)) return 1;
      }
      return bt - at;
    });

    var body = null;
    if (loading && !data) {
      body = h('div', { className: 'kba-pop-state' }, h(UI.Loading, { text: UI.t('agent.jumps.loading', '正在读取跳转记录…') }));
    } else if (error && !data) {
      body = h(
        'div',
        { className: 'kba-pop-state is-error', role: 'alert' },
        h(UI.Icon, { name: 'warn', size: 14 }),
        h('span', null, UI.t('agent.jumps.loadFail', '跳转记录没能加载')),
        h(
          UI.Btn,
          {
            size: 'sm',
            onClick: function () {
              loadingHook[1](true);
              errorHook[1](null);
              load();
            }
          },
          UI.t('reader.retry', '重试')
        )
      );
    } else if (!enabled) {
      body = h(
        'div',
        { className: 'kba-pop-off' },
        h(UI.Icon, { name: 'info', size: 14 }),
        h('span', { className: 'kba-pop-off-text' }, UI.t('agent.jumps.off', '已关闭 · 不再维护本对话的跳转')),
        h(
          UI.Btn,
          {
            size: 'sm',
            kind: 'primary',
            disabled: busy,
            onClick: function () {
              toggleEnabled(true);
            }
          },
          UI.t('agent.jumps.enable', '开启')
        )
      );
    } else if (!groups.length) {
      body = h(
        'div',
        { className: 'kba-pop-state is-empty' },
        h(UI.Icon, { name: 'doc', size: 18 }),
        h(
          'span',
          null,
          UI.t(
            'agent.jumps.empty',
            '本对话还没有 PDF 跳转。提问涉及谱例/页码、且回答建议你回看时，会自动出现。'
          )
        )
      );
    } else {
      body = h(
        'div',
        { className: 'kba-pop-groups' },
        groups.map(function (group) {
          var turnNo = Number(group.turn) || 0;
          var head = turnNo > 0
            ? UI.tmpl(UI.t('agent.jumps.turn', '第 {n} 轮 · {m} 处'), { n: turnNo, m: group.jumps.length })
            : UI.tmpl(UI.t('agent.jumps.earlier', '更早的轮次 · {m} 处'), { m: group.jumps.length });
          return h(
            'div',
            { className: 'kba-pop-group', key: 'kba-turn-' + turnNo },
            h('div', { className: 'kba-pop-group-head' }, head),
            group.jumps.map(function (jump, idx) {
              return h(JumpLine, {
                key: 'kba-jump-' + turnNo + '-' + idx,
                jump: jump,
                onOpen: function (item) {
                  openJump(item, onClose);
                }
              });
            })
          );
        })
      );
    }

    return h(
      'div',
      {
        className: 'kb-root kba-jump-pop',
        ref: boxRef,
        role: 'dialog',
        'aria-label': UI.tmpl(UI.t('agent.jumps.title', '本对话 PDF 跳转 {n}'), { n: total }),
        style: overlayPosition(anchorEl, 420, 520)
      },
      h(
        'div',
        { className: 'kba-pop-head' },
        h(
          'div',
          { className: 'kba-pop-title' },
          h(UI.Icon, { name: 'doc', size: 14 }),
          h('span', null, UI.tmpl(UI.t('agent.jumps.title', '本对话 PDF 跳转 {n}'), { n: total }))
        ),
        h(
          'label',
          { className: 'kba-pop-switch' },
          h('span', { className: 'kba-pop-switch-label' }, UI.t('agent.jumps.maintain', '维护本对话')),
          h(UI.Switch, {
            checked: enabled,
            disabled: busy,
            onChange: function (next) {
              toggleEnabled(next);
            }
          })
        )
      ),
      h('div', { className: 'kba-pop-body' }, body),
      h(
        'div',
        { className: 'kba-pop-foot' },
        h(
          UI.Btn,
          {
            size: 'sm',
            icon: 'refresh',
            loading: busy,
            disabled: busy || !enabled,
            onClick: rescan
          },
          busy ? UI.t('agent.jumps.rescanning', '正在重新扫描…') : UI.t('agent.jumps.rescan', '重新扫描本对话')
        )
      )
    );
  }

  // ---------- 轮末建议回看行（§3.4，turnTail order 90） ----------
  function JumpRow(props) {
    var sessionId = props && props.sessionId;
    var turn = props && props.turn;
    var seq = props && props.seq;
    var version = useJumpVersion();
    var infoHook = React.useState(null);
    var popHook = React.useState(false);
    var moreRef = React.useRef(null);
    var info = infoHook[0];
    var pop = popHook[0];

    function loadTurn() {
      var turnNo = Number(turn);
      if (!sessionId || !isFinite(turnNo)) return Promise.resolve(null);
      return API.req('GET', apiPath(sessionId, '/jumps') + API.qs({ turn: turnNo }))
        .then(function (res) {
          if (!res || res.enabled === false) {
            infoHook[1]({ enabled: false, jumps: [] });
            return res;
          }
          var group = null;
          ((res.turns) || []).forEach(function (item) {
            if (item && Number(item.turn) === turnNo) group = item;
          });
          infoHook[1]({ enabled: true, jumps: (group && group.jumps) || [] });
          return res;
        })
        .catch(function () {
          // 读取失败保持上一份，避免每轮结束时闪一下又消失。
          return null;
        });
    }

    // 本轮结束 / 换轮后再扫：宿主侧回答刚写完，太早扫会漏掉最后的引用。
    // 轮末行在流式过程中就会挂上，第一次扫描可能只拿到半截回答（skipped
    // no-answer）或还没有可回看的页（scanned_at 为空），所以按退避重试几次；
    // 一旦拿到跳转或宿主确认扫过（scanned_at 有值）就停，避免每轮都扫三遍。
    React.useEffect(
      function () {
        if (!sessionId || turn === undefined || turn === null) return undefined;
        var alive = true;
        var timer = null;
        var delays = [500, 3000, 9000];
        function attempt(index) {
          if (!alive) return;
          timer = setTimeout(function () {
            API.req('POST', apiPath(sessionId, '/jumps/scan'), { turn: Number(turn) })
              .then(function (res) {
                if (!alive) return;
                // scan 成功：dock 的数字来自 /state，主动刷新一次。
                refreshState(sessionId);
                loadTurn();
                var ready = res && ((Array.isArray(res.jumps) && res.jumps.length > 0) || res.scanned_at);
                if (ready) return;
                if (index + 1 < delays.length) attempt(index + 1);
              })
              .catch(function () {
                /* 失败静默；还有下一次退避重试，或用户手动「重新扫描」再补 */
                if (alive && index + 1 < delays.length) attempt(index + 1);
              });
          }, delays[index]);
        }
        attempt(0);
        return function () {
          alive = false;
          if (timer) clearTimeout(timer);
        };
      },
      [sessionId, turn, seq]
    );

    React.useEffect(
      function () {
        loadTurn();
      },
      [sessionId, turn, seq, version]
    );

    if (!sessionId || turn === undefined || turn === null) return null;
    if (!info || info.enabled === false) return null;
    var jumps = info.jumps || [];
    if (!jumps.length) return null;
    var shown = jumps.slice(0, 2);
    var more = jumps.length - shown.length;

    return h(
      'div',
      { className: 'kb-root kba-jumps', role: 'note' },
      h(UI.Icon, { name: 'doc', size: 14 }),
      h(
        'span',
        { className: 'kba-jumps-title' },
        UI.tmpl(UI.t('agent.jumpRow.title', '本轮建议回看 {n} 页：'), { n: jumps.length })
      ),
      h(
        'div',
        { className: 'kba-jumps-list' },
        shown.map(function (jump, idx) {
          return h(JumpLine, {
            key: 'kba-row-jump-' + idx,
            jump: jump,
            compact: true,
            onOpen: function (item) {
              openJump(item);
            }
          });
        })
      ),
      more > 0
        ? h(
            'button',
            {
              type: 'button',
              className: 'kba-jumps-more',
              ref: moreRef,
              title: UI.tmpl(UI.t('agent.jumpRow.aria', '本轮建议回看 {n} 页，展开跳转列表'), { n: jumps.length }),
              'aria-label': UI.tmpl(UI.t('agent.jumpRow.aria', '本轮建议回看 {n} 页，展开跳转列表'), { n: jumps.length }),
              onClick: function () {
                popHook[1](true);
              }
            },
            UI.tmpl(UI.t('agent.jumps.more', '还有 {n} 页'), { n: more })
          )
        : null,
      pop
        ? h(JumpPopover, {
            sessionId: sessionId,
            anchorEl: moreRef.current,
            initialTurn: turn,
            onClose: function () {
              popHook[1](false);
            }
          })
        : null
    );
  }

  // ---------- 面 B：每条回答后的「存笔记」 ----------
  function SaveAction(props) {
    var sessionId = props && props.sessionId;
    var messageId = props && props.messageId;
    var opened = React.useState(false);
    if (!sessionId || !messageId) return null;
    var saved = savedByMessage[String(sessionId) + '|' + String(messageId)];
    useTick();

    return h(
      'span',
      { className: 'kb-root kba-msg-action' },
      h(
        'button',
        {
          type: 'button',
          className: 'kba-msg-btn' + (saved ? ' is-saved' : ''),
          title: saved
            ? UI.t('agent.savedTitle', '已存进知识管家')
            : UI.t('agent.saveTitle', '把这条回答存成笔记'),
          onClick: function () {
            opened[1](true);
          }
        },
        h(UI.Icon, { name: saved ? 'check' : 'note', size: 14 }),
        h('span', null, saved ? UI.t('agent.saved', '已存') : UI.t('agent.saveNote', '存成笔记'))
      ),
      opened[0]
        ? h(NoteDialog, {
            sessionId: sessionId,
            messageId: messageId,
            onClose: function () {
              opened[1](false);
            },
            onDone: function () {
              opened[1](false);
            }
          })
        : null
    );
  }

  // ---------- 面 C：一轮结束时的提示条 ----------
  function TurnSuggest(props) {
    var sessionId = props && props.sessionId;
    var state = useSessionState(sessionId);
    var gone = React.useState(false);
    var dialog = React.useState(false);
    if (!sessionId || gone[0]) return null;
    var activity = (state && state.activity) || {};
    var searches = activity.searches || 0;
    var cites = activity.cites || 0;
    if (searches < 2 && cites < 2) return null;

    return h(
      'div',
      { className: 'kb-root kba-turn' },
      h(UI.Icon, { name: 'info', size: 14 }),
      h(
        'span',
        { className: 'kba-turn-text' },
        UI.tmpl(UI.t('agent.turn.summary', '查了 {lookups} 次资料 · 引用了 {cites} 处原文 —— 值得留成一条笔记吗？'), {
          lookups: searches,
          cites: cites
        })
      ),
      h(
        UI.Btn,
        { size: 'sm', kind: 'primary', onClick: function () { dialog[1](true); } },
        UI.t('agent.saveNote', '存成笔记')
      ),
      h(
        UI.Btn,
        { size: 'sm', kind: 'ghost', onClick: function () { gone[1](true); } },
        UI.t('agent.notInterested', '不用了')
      ),
      dialog[0]
        ? h(NoteDialog, {
            sessionId: sessionId,
            messageId: props.messageId || props.message_id || props.assistantMessageId || '',
            onClose: function () {
              dialog[1](false);
            },
            onDone: function () {
              dialog[1](false);
              gone[1](true);
            }
          })
        : null
    );
  }

  // ---------- 注册 / 注销 ----------
  // turnTail / assistant-actions 的渲染参数只有 {turn,seq,openFile} / {messageId}，
  // 不一定带 sessionId；用槽位的 inject 显式补上（mnemon 等插件也这么做）。
  function slotInject(value) {
    if (typeof value === 'string' && value) return { sessionId: value };
    if (value && typeof value === 'object' && typeof value.sessionId === 'string' && value.sessionId) {
      return {
        sessionId: value.sessionId,
        messageId: value.messageId || value.message_id || value.assistantMessageId || ''
      };
    }
    return {};
  }

  function mount(ctx, flag) {
    var off = null;
    if (flag === 'dockBar') {
      // conversation.input.dock = 「对话框上方的整行插槽」（composer.dock 在输入框下方）。
      off = ctx.slots.inject('conversation.input.dock', function () {
        return ctx.slots.register(
          { name: 'conversation.input.dock', id: 'knowledge-butler-dock', order: 60, locale: 'knowledge-butler' },
          DockBar
        );
      });
    } else if (flag === 'saveAction') {
      off = ctx.slots.inject('conversation.chat.assistant-actions', function () {
        return ctx.slots.register(
          {
            name: 'conversation.chat.assistant-actions',
            id: 'knowledge-butler-save',
            order: 85,
            locale: 'knowledge-butler',
            inject: slotInject
          },
          SaveAction
        );
      });
    } else if (flag === 'turnSuggest') {
      // 同一个 turnTail 槽里挂两块：先「本轮建议回看」（order 90），
      // 再「存成笔记」提示（order 95）；卸的时候一起卸。
      off = ctx.slots.inject('conversation.chat.turnTail', function () {
        var offJumps = ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: 'knowledge-butler-jumps',
            order: 90,
            locale: 'knowledge-butler',
            inject: slotInject
          },
          JumpRow
        );
        var offTurn = ctx.slots.register(
          {
            name: 'conversation.chat.turnTail',
            id: 'knowledge-butler-turn',
            order: 95,
            locale: 'knowledge-butler',
            inject: slotInject
          },
          TurnSuggest
        );
        if (typeof offJumps !== 'function' && typeof offTurn !== 'function') return offTurn;
        return function () {
          [offJumps, offTurn].forEach(function (fn) {
            if (typeof fn === 'function') {
              try {
                fn();
              } catch (err) {
                /* ignore */
              }
            }
          });
        };
      });
    }
    return typeof off === 'function' ? off : noop;
  }

  function sync(ctx) {
    // P1-H6：agentAutoAttach 是「新对话默认带上知识管家」的总开关；
    // 关掉后三个面都不自动挂载（仍可被显式 refresh 打开）。
    var auto = settings.agentAutoAttach !== false;
    FLAGS.forEach(function (flag) {
      var want = auto && settings[flag] !== false;
      var have = typeof disposers[flag] === 'function';
      if (want && !have) {
        try {
          disposers[flag] = mount(ctx, flag);
        } catch (err) {
          /* 槽位不存在（新老版本 DSH 差异）→ 少一个面，不影响别的 */
        }
      } else if (!want && have) {
        try {
          disposers[flag]();
        } catch (err) {
          /* ignore */
        }
        delete disposers[flag];
      }
    });
  }

  function install(ctx) {
    hostCtx = ctx;
    // 布局服务不在 inject 常量里也能拿到：用 ctx.inject 声明一次依赖，
    // 服务可用时赋值、作用域销毁时清空（与 dsh-open-market 的写法一致）。
    try {
      if (ctx && typeof ctx.inject === 'function') {
        ctx.inject(['layout'], function (child) {
          layout = (child && child.layout) || null;
          try {
            child.effect(
              function () {
                return function () {
                  layout = null;
                };
              },
              'knowledge-butler: layout'
            );
          } catch (err) {
            /* 老版本 effect 签名不同：layout 留着也只是读不到 */
          }
        });
      }
    } catch (err) {
      layout = null;
    }
    if (UI && UI.ensureStyles) UI.ensureStyles();
    // P2-05：先挂载再按设置卸载会闪一下（默认值 true，服务端可能 false），
    // 这里等第一次设置到手再挂；卸载/失败前不挂任何面。
    var disposed = false;
    loadSettings(true).then(function () {
      if (disposed) return;
      sync(ctx);
    });
    var timer = setInterval(function () {
      loadSettings(false).then(function () {
        if (disposed) return;
        sync(ctx);
      });
    }, SETTINGS_TTL);
    return function () {
      disposed = true;
      clearInterval(timer);
      FLAGS.forEach(function (flag) {
        if (typeof disposers[flag] === 'function') {
          try {
            disposers[flag]();
          } catch (err) {
            /* ignore */
          }
        }
        delete disposers[flag];
      });
      listeners = [];
    };
  }

  return {
    install: install,
    refresh: function () {
      settingsAt = 0;
      return loadSettings(true);
    },
    // 跳转扫描成功后刷新 dock 数字；也供测试/宿主手动触发。
    refreshState: refreshState,
    useJumpVersion: useJumpVersion,
    _internals: {
      fnv: fnv,
      dedupeKey: dedupeKey,
      firstLine: firstLine,
      indexDot: indexDot,
      // P2-05 的轮询暂停只发生在 hook 里，导出给测试渲染一个探针组件用。
      useSessionState: useSessionState
    }
  };
})();
