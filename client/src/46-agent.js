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

  function openPanel() {
    try {
      if (hostCtx && hostCtx.layout && typeof hostCtx.layout.selectPanel === 'function') {
        hostCtx.layout.selectPanel('knowledge-butler');
        return true;
      }
    } catch (err) {
      /* 布局服务不可用时退化为什么都不做 */
    }
    return false;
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

  function dedupeKey(sessionId, messageId, collection) {
    return 'msg-' + fnv(String(sessionId) + '|' + String(messageId) + '|' + String(collection || ''));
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
  function NoteDialog(props) {
    var sessionId = props.sessionId;
    var messageId = props.messageId;
    var state = useSessionState(sessionId);
    var collections = (state && state.collections) || [];
    var initial = currentCollection(state, props.collection);

    var text = React.useState('');
    var title = React.useState(props.title || '');
    var type = React.useState('concept');
    var collection = React.useState(initial);
    var tags = React.useState('');
    var busy = React.useState(false);
    var error = React.useState(null);

    React.useEffect(
      function () {
        if (!collection[0] && initial) collection[1](initial);
      },
      [initial]
    );

    // 取消息正文：只有点了某条回答的按钮才需要
    React.useEffect(
      function () {
        if (!messageId || !sessionId) return undefined;
        var stopped = false;
        API.req('GET', '/session/' + encodeURIComponent(sessionId) + '/message/' + encodeURIComponent(messageId))
          .then(function (data) {
            if (stopped) return;
            var body = (data && data.text) || '';
            text[1](body);
            if (!title[0] && body) title[1](firstLine(body, 60));
            var guess = tagsFrom(body);
            if (guess.length) tags[1](guess.join(', '));
            if (guess.length) type[1]('concept');
            else type[1]('answer');
          })
          .catch(function () {
            if (!stopped) type[1]('answer');
          });
        return function () {
          stopped = true;
        };
      },
      [sessionId, messageId]
    );

    function submit() {
      var cid = collection[0] || initial;
      if (!cid) {
        error[1]('还没有可用的资料库');
        return;
      }
      var body = String(text[0] || '').trim();
      if (!body) {
        error[1]('正文不能为空');
        return;
      }
      busy[1](true);
      error[1](null);
      var payload = {
        title: String(title[0] || '').trim() || firstLine(body, 60) || '未命名笔记',
        body: body,
        type: type[0] || 'concept',
        tags: String(tags[0] || '')
          .split(',')
          .map(function (s) {
            return s.trim();
          })
          .filter(Boolean)
      };
      if (messageId) payload.dedupe_key = dedupeKey(sessionId, messageId, cid);
      API.req('POST', '/collections/' + encodeURIComponent(cid) + '/notes' + API.qs({ store: state && state.store && state.store.store_id }), payload)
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
      return { value: c.id, label: c.name + '（' + (c.notes || 0) + ' 篇笔记）' };
    });

    return portal(
      h(
        'div',
        { className: 'kb-root' },
        h(
          UI.Modal,
          {
            title: '存进知识管家',
            width: 620,
            onClose: busy[0] ? noop : props.onClose,
            footer: h(
              'div',
              { className: 'kb-modal-actions' },
              h(UI.Btn, { onClick: props.onClose, disabled: busy[0] }, '取消'),
              h(UI.Btn, { kind: 'primary', loading: busy[0], onClick: submit }, '保存')
            )
          },
          h(
            'div',
            { className: 'kba-form' },
            h(
              UI.Field,
              { label: '标题' },
              h(UI.Input, { value: title[0], onChange: title[1], placeholder: '一句话说清这条笔记在讲什么' })
            ),
            h(
              'div',
              { className: 'kba-form-row' },
              h(UI.Field, { label: '类型' }, h(UI.Select, {
                value: type[0],
                onChange: type[1],
                options: [
                  { value: 'concept', label: '概念' },
                  { value: 'answer', label: '问答' },
                  { value: 'plan', label: '计划' },
                  { value: 'speculation', label: '推测' }
                ]
              })),
              h(UI.Field, { label: '资料库' }, h(UI.Select, { value: collection[0] || '', onChange: collection[1], options: collOptions }))
            ),
            h(UI.Field, { label: '标签', hint: '逗号分隔，最多 4 个' }, h(UI.Input, { value: tags[0], onChange: tags[1], placeholder: 'partimento, cadence' })),
            h(
              UI.Field,
              { label: '正文', hint: '引用写成 slug p.N，点开可跳到原文对应页' },
              h(UI.Textarea, { value: text[0], onChange: text[1], rows: 12, placeholder: '把结论写清楚：现象、依据、可复核的引用' })
            ),
            error[0] ? h(UI.ErrorBox, { error: { message: error[0] } }) : null
          )
        )
      )
    );
  }

  // ---------- 面 A：输入框上方一行状态条 ----------
  // 视觉参照 dsh-bottom-info-bar：整行居中、13px、次要色、`·` 分隔、
  // 窄屏逐级隐藏次要字段而不是换成一堆卡片行。
  function BarAction(props) {
    return h(
      'button',
      {
        type: 'button',
        className: 'kba-bar-act',
        onClick: props.onClick,
        title: props.title || props.label,
        'aria-label': props.title || props.label
      },
      h(UI.Icon, { name: props.icon, size: 13 }),
      h('span', { className: 'kba-bar-act-label' }, props.label)
    );
  }

  function DockBar(props) {
    var sessionId = props && props.sessionId;
    var state = useSessionState(sessionId);
    var dialog = React.useState(false);
    if (!sessionId) return null;

    var collections = (state && state.collections) || [];
    var cid = currentCollection(state);
    var col = null;
    for (var i = 0; i < collections.length; i += 1) {
      if (collections[i].id === cid) col = collections[i];
    }
    var line = state && state.line;
    var notes = (state && state.notes) || { total: 0 };
    var activity = (state && state.activity) || {};
    var dot = indexDot({ collection: col });

    var bits = [];
    if (col) bits.push(h('span', { className: 'kba-bar-chip', key: 'col' }, col.name));
    else bits.push(h('span', { className: 'kba-bar-chip', key: 'col', 'data-empty': 'true' }, '未连接'));
    if (line) {
      bits.push(
        h(
          'span',
          { className: 'kba-bar-meta kba-bar-hide-sm', key: 'line', title: line.title || '' },
          '掌握 ',
          h('b', null, String(line.mastered || 0)),
          ' · 待解 ',
          h('b', null, String(line.open || 0))
        )
      );
    }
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
        { className: 'kba-bar-inner' },
        h(
          'button',
          {
            type: 'button',
            className: 'kba-bar-lead',
            onClick: openPanel,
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
            title: UI.t('agent.searchTitle', '打开面板搜索知识库'),
            onClick: function () {
              if (!openPanel()) UI.notify('info', UI.t('agent.notOpened', '面板没有打开，请从左侧栏进入知识管家'));
            }
          }),
          h(BarAction, {
            icon: 'note',
            label: UI.t('agent.saveNote', '存成笔记'),
            title: UI.t('agent.noteTitle', '把这次结论写成一条笔记'),
            onClick: function () {
              dialog[1](true);
            }
          }),
          h(BarAction, {
            icon: 'external',
            label: UI.t('agent.panel', '面板'),
            title: UI.t('agent.panelTitle', '打开完整面板'),
            onClick: openPanel
          })
        )
      ),
      dialog[0]
        ? h(NoteDialog, {
            sessionId: sessionId,
            collection: cid,
            onClose: function () {
              dialog[1](false);
            },
            onDone: function () {
              dialog[1](false);
              loadState(sessionId);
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
          { name: 'conversation.chat.assistant-actions', id: 'knowledge-butler-save', order: 85, locale: 'knowledge-butler' },
          SaveAction
        );
      });
    } else if (flag === 'turnSuggest') {
      off = ctx.slots.inject('conversation.chat.turnTail', function () {
        return ctx.slots.register(
          { name: 'conversation.chat.turnTail', id: 'knowledge-butler-turn', order: 95, locale: 'knowledge-butler' },
          TurnSuggest
        );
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
