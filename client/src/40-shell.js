var KBShell = (function () { 'use strict';

  /**
   * 知识管家 · 面板外壳（导航 / 概览 / 设置）
   *
   * 构建时被整片拼进 client/index.js 的 factory 作用域，可直接用全局 React、KBUI、KBApi。
   * 只负责：路由外壳、概览屏、设置屏（仓库 / 密钥 / 模型 / 维护）。
   * 资料、笔记、学习线、搜索由 KBViews（30-data.js）提供，缺失时降级为占位。
   */

  var h = React.createElement;

  /**
   * 从别处（对话页的「搜索」按钮）要求面板切到某个路由。
   *
   * 面板不一定已经挂载：`requestRoute` 会把请求记在 pending 里，
   * App 自己的 effect 订阅 listener 并在挂载时取走，所以「先点按钮、后面板才打开」
   * 也能落到搜索页。
   */
  var routeRequest = { pending: null, listeners: [] };
  function requestRoute(name) {
    if (!name) return;
    routeRequest.pending = String(name);
    for (var i = 0; i < routeRequest.listeners.length; i += 1) {
      try {
        routeRequest.listeners[i](routeRequest.pending);
      } catch (err) {
        /* 单个订阅者出错不影响别人 */
      }
    }
  }
  function consumeRoute() {
    var value = routeRequest.pending;
    routeRequest.pending = null;
    return value;
  }
  function onRouteRequest(fn) {
    if (typeof fn !== 'function') return function () {};
    routeRequest.listeners.push(fn);
    return function () {
      var index = routeRequest.listeners.indexOf(fn);
      if (index >= 0) routeRequest.listeners.splice(index, 1);
    };
  }

  // ---------- 常量 / 小工具 ----------

  var NAV = [
    { key: 'overview', label: '概览', icon: 'book' },
    { key: 'pending', label: '待处理', icon: 'clock' },
    { key: 'sources', label: '资料', icon: 'doc' },
    { key: 'notes', label: '笔记', icon: 'note' },
    { key: 'lines', label: '学习线', icon: 'line' },
    { key: 'learning', label: '学习', labelEn: 'Learning', icon: 'line' },
    { key: 'settings', label: '设置', icon: 'gear' }
  ];

  // 新增路由若还没有对应 i18n 键，按 <html lang> 给一个英文后备，避免 en 界面混进中文。
  function navLabel(item) {
    var fallback = item.label;
    try {
      var attr =
        typeof document !== 'undefined' && document && document.documentElement
          ? String(document.documentElement.getAttribute('lang') || '').toLowerCase()
          : '';
      if (attr.indexOf('en') === 0 && item.labelEn) fallback = item.labelEn;
    } catch (err) {
      /* 非浏览器环境保持中文 */
    }
    return t('nav.' + item.key, fallback);
  }

  var VIEW_LABEL = { Sources: '资料', Notes: '笔记', Lines: '学习线', Learning: '学习', Pending: '待处理', Search: '搜索' };
  var ROUTE_TITLE = {
    overview: '概览',
    pending: '待处理',
    sources: '资料',
    notes: '笔记',
    lines: '学习线',
    learning: '学习',
    settings: '设置',
    search: '搜索'
  };

  var DEGRADED_LABEL = {
    'no-embedding': '未配置向量模型，检索降级',
    rerank: '重排不可用',
    stale_index: '索引已过期',
    no_match: '无命中'
  };

  // 顶部 collection 下拉里的「新建」哨兵值；选中它跳设置页并展开新建表单。
  var NEW_COLLECTION_VALUE = '__kb_new_collection__';
  var COLLECTION_NAME_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

  function cx() {
    var out = [];
    for (var i = 0; i < arguments.length; i += 1) {
      if (arguments[i]) out.push(arguments[i]);
    }
    return out.join(' ');
  }

  function t(key, fallback) {
    // P1-H6：以前这里固定读 KB_LOCALE.zh，切到 en 也还是中文；
    // 统一走 KB_I18N（05-locale.js），按 <html lang>/navigator 选词典。
    try {
      if (typeof KB_I18N !== 'undefined' && KB_I18N && typeof KB_I18N.t === 'function') {
        return KB_I18N.t(key, fallback);
      }
    } catch (e) {
      /* 忽略：locale 只是可选增强 */
    }
    try {
      if (typeof KB_LOCALE !== 'undefined' && KB_LOCALE && KB_LOCALE.zh && KB_LOCALE.zh[key]) {
        return KB_LOCALE.zh[key];
      }
    } catch (e) {
      /* 忽略：locale 只是可选增强 */
    }
    return fallback;
  }

  function tmpl(text, vars) {
    try {
      if (typeof KB_I18N !== 'undefined' && KB_I18N && typeof KB_I18N.fmt === 'function') {
        return KB_I18N.fmt(text, vars);
      }
    } catch (e) {
      /* 忽略 */
    }
    var out = String(text === undefined || text === null ? '' : text);
    if (!vars) return out;
    Object.keys(vars).forEach(function (name) {
      out = out.split('{' + name + '}').join(String(vars[name]));
    });
    return out;
  }

  function errText(err) {
    if (!err) return '未知错误';
    var msg = err.message || String(err);
    return msg;
  }

  function toError(value) {
    if (!value) return new Error('操作失败');
    if (value instanceof Error) return value;
    if (typeof value === 'string') return new Error(value);
    var err = new Error(value.message || value.code || '操作失败');
    if (value.code) err.code = value.code;
    if (value.detail) err.detail = value.detail;
    return err;
  }

  function findById(list, id) {
    if (!list || !id) return null;
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].store_id === id) return list[i];
    }
    return null;
  }

  function findCollection(list, id) {
    if (!list || !id) return null;
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].collection_id === id) return list[i];
    }
    return null;
  }

  function fmtUptime(sec) {
    if (typeof sec !== 'number' || !isFinite(sec) || sec < 0) return '—';
    var rest = Math.floor(sec);
    var days = Math.floor(rest / 86400);
    rest -= days * 86400;
    var hours = Math.floor(rest / 3600);
    rest -= hours * 3600;
    var mins = Math.floor(rest / 60);
    if (days) return days + ' 天 ' + hours + ' 小时';
    if (hours) return hours + ' 小时 ' + mins + ' 分';
    if (mins) return mins + ' 分';
    return Math.max(1, rest) + ' 秒';
  }

  function fmtCount(n) {
    if (n === undefined || n === null || n === '') return '—';
    return String(n);
  }

  function daemonMeta(state) {
    if (state === 'ready') return { text: '运行中', dot: 'ready', kind: null };
    if (state === 'degraded') return { text: '部分降级', dot: 'degraded', kind: 'warn' };
    if (state === 'starting') return { text: '连接中', dot: 'degraded', kind: null };
    return { text: '未启动', dot: 'down', kind: 'warn' };
  }

  function indexMeta(status) {
    if (status === 'ok') return { dot: 'ready', text: '索引正常', kind: null };
    if (status === 'stale') return { dot: 'stale', text: '索引过期', kind: 'warn' };
    if (status === 'missing') return { dot: 'down', text: '未建索引', kind: 'err' };
    return { dot: 'idle', text: '索引未知', kind: null };
  }

  /**
   * 向量覆盖率文案：daemon 新字段 chunks / vectors{count,dim,status} / needs_embedding。
   * 老 daemon 没有这些字段时返回 null，界面不显示覆盖率行。
   */
  function vectorMeta(c) {
    if (!c) return null;
    var v = c.vectors && typeof c.vectors === 'object' ? c.vectors : null;
    var chunks = typeof c.chunks === 'number' ? c.chunks : null;
    var count = v && typeof v.count === 'number' ? v.count : null;
    if (!v && chunks === null) return null;
    var status = (v && v.status) || (count === 0 ? 'empty' : 'ok');
    if (count === null) count = 0;
    var needs =
      c.needs_embedding === true ||
      (c.needs_embedding === undefined && status !== 'ok');
    var total = chunks === null ? count : chunks;
    var text;
    if (status === 'missing') {
      text = '向量未建立';
    } else if (needs && status === 'dim_mismatch') {
      text = '向量 ' + count + '/' + total + ' · 维度不匹配';
    } else if (needs && status === 'partial') {
      text = '向量 ' + count + '/' + total + ' · 部分缺失';
    } else if (needs) {
      text = '向量 ' + count + '/' + total + ' · 关键词模式';
    } else {
      text = '向量 ' + count + '/' + total;
    }
    return { text: text, needs: !!needs, status: status, count: count, total: total, dim: v ? v.dim : null };
  }

  // 无密钥时 vectors 补算任务会正常完成，但 result 里标记 skipped=no_embedding。
  function jobSkippedNoEmbedding(job) {
    var cols = job && job.result && job.result.collections;
    if (!cols || typeof cols.length !== 'number') return false;
    for (var i = 0; i < cols.length; i += 1) {
      if (cols[i] && cols[i].skipped === 'no_embedding') return true;
    }
    return false;
  }

  function viewComponent(name) {
    if (typeof KBViews === 'undefined' || !KBViews) return null;
    var comp = KBViews[name];
    return typeof comp === 'function' ? comp : null;
  }

  // ---------- 索引任务追踪 ----------
  //
  // 重建/补算跑在 daemon 的线程里，面板只是订阅者。所以：
  //   - 轮询计时器放在模块作用域，不跟组件生命周期绑死（切到别的视图也继续追）；
  //   - 面板重新挂载时用 restore() 从 GET /jobs?state=running,queued 把在跑的任务捡回来，
  //     进度接着显示，而不是像以前那样「一切走就消失」。
  var KBJobs = (function () {
    var subs = [];
    var state = { job: null, label: '重建索引' };
    var timer = null;
    var onDone = null;

    function emit() {
      var snap = state;
      for (var i = 0; i < subs.length; i += 1) {
        try {
          subs[i](snap);
        } catch (e) {
          /* 订阅者自己炸了不该影响追踪 */
        }
      }
    }

    function set(next) {
      state = { job: next.job || null, label: next.label || state.label };
      emit();
    }

    function stopTimer() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }

    function labelOf(job) {
      var meta = (job && job.meta) || {};
      return meta.mode === 'vectors' ? '补算向量' : '重建索引';
    }

    function active(job) {
      return !!job && (job.state === 'running' || job.state === 'queued');
    }

    function schedule(jobId, delay) {
      stopTimer();
      timer = setTimeout(function () {
        poll(jobId);
      }, delay);
    }

    function poll(jobId) {
      if (!state.job || state.job.job_id !== jobId) return;
      KBApi.req('GET', '/jobs/' + encodeURIComponent(jobId)).then(
        function (job) {
          if (!state.job || state.job.job_id !== jobId) return;
          var label = state.label;
          set({ job: job, label: label });
          if (job && (job.state === 'done' || job.state === 'failed')) {
            stopTimer();
            if (job.state === 'done') {
              if (jobSkippedNoEmbedding(job)) {
                KBUI.notify('warn', '没有可用密钥，向量补算被跳过；请先配置密钥。');
              } else {
                KBUI.notify('ok', label === '补算向量' ? '向量补算完成' : '索引重建完成');
              }
            } else {
              KBUI.notify('err', (job.error && job.error.message) || '任务失败');
            }
            if (onDone) {
              try {
                onDone();
              } catch (e) {
                /* 刷新失败不影响任务结果 */
              }
            }
            return;
          }
          schedule(jobId, 900);
        },
        function () {
          // 网络抖一下不该让进度条停掉：稍后再试。
          if (state.job && state.job.job_id === jobId) schedule(jobId, 2000);
        }
      );
    }

    function start(jobId, label, initial) {
      if (!jobId) return;
      stopTimer();
      set({
        job:
          initial || {
            job_id: jobId,
            state: 'queued',
            progress: 0,
            total: 0,
            message: '任务已提交，等待进度…',
          },
        label: label || '重建索引',
      });
      poll(jobId);
    }

    function dismiss() {
      stopTimer();
      set({ job: null, label: state.label });
    }

    function restore(scope) {
      if (active(state.job)) return; // 已经在追了，不要重复接管
      KBApi.req('GET', '/jobs?state=running,queued').then(
        function (data) {
          if (active(state.job)) return;
          var rows = (data && data.jobs) || [];
          var hit = null;
          for (var i = 0; i < rows.length; i += 1) {
            var job = rows[i];
            var meta = (job && job.meta) || {};
            if (job && job.kind && job.kind !== 'reindex') continue;
            if (scope && scope.store && meta.store && meta.store !== scope.store) continue;
            if (scope && scope.collection) {
              var cols = meta.collections || (meta.collection ? [meta.collection] : []);
              if (cols.length && cols.indexOf(scope.collection) === -1) continue;
            }
            hit = job;
            break;
          }
          if (hit) start(hit.job_id, labelOf(hit), hit);
        },
        function () {
          /* 拉不到活动任务就当没有 */
        }
      );
    }

    function subscribe(fn) {
      subs.push(fn);
      fn(state);
      return function () {
        var i = subs.indexOf(fn);
        if (i >= 0) subs.splice(i, 1);
      };
    }

    return {
      start: start,
      restore: restore,
      dismiss: dismiss,
      subscribe: subscribe,
      current: function () {
        return state;
      },
      active: function () {
        return active(state.job);
      },
      setDoneHandler: function (fn) {
        onDone = fn;
      },
    };
  })();

  // 订阅当前索引任务；组件重新挂载时拿到的是同一份状态，不是新起一份。
  function useJobState() {
    var hook = React.useState(KBJobs.current());
    var setState = hook[1];
    React.useEffect(function () {
      return KBJobs.subscribe(setState);
    }, []);
    return hook[0];
  }

  // 任务卡里的「进度 / 总量」：重建与补算都按块计，带上单位才看得懂。
  function jobCountText(job) {
    if (!job) return '';
    var meta = job.meta || {};
    var unit = meta.mode ? ' 块' : ' 项';
    if (job.total > 0) return (job.progress || 0) + ' / ' + job.total + unit;
    return job.progress ? String(job.progress) + unit : '';
  }

  // ---------- 数据获取 ----------

  /**
   * 极简 useAsync：带请求序号，避免切换 store/collection 时旧响应覆盖新数据。
   * fn 返回 Promise；deps 变化或 reload() 时重新拉取。
   */
  function useFetch(fn, deps) {
    var stateHook = React.useState(function () {
      return { data: null, error: null, loading: true };
    });
    var state = stateHook[0];
    var setState = stateHook[1];
    var seq = React.useRef(0);
    var tickHook = React.useState(0);
    var tick = tickHook[0];
    var setTick = tickHook[1];

    React.useEffect(function () {
      var id = seq.current + 1;
      seq.current = id;
      setState(function (prev) {
        return { data: prev.data, error: null, loading: true };
      });
      Promise.resolve()
        .then(fn)
        .then(
          function (data) {
            if (id !== seq.current) return;
            setState({ data: data === undefined ? null : data, error: null, loading: false });
          },
          function (err) {
            if (id !== seq.current) return;
            setState(function (prev) {
              return { data: prev.data, error: err || new Error('请求失败'), loading: false };
            });
          }
        );
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tick].concat(deps || []));

    var reload = React.useCallback(function () {
      setTick(function (n) {
        return n + 1;
      });
    }, []);

    return { data: state.data, error: state.error, loading: state.loading, reload: reload };
  }

  // ---------- 通用小部件 ----------

  function MenuGlyph() {
    return h(
      'svg',
      {
        width: 16,
        height: 16,
        viewBox: '0 0 18 18',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        'aria-hidden': 'true',
        focusable: 'false'
      },
      h('path', { d: 'M2.5 4.5h13M2.5 9h13M2.5 13.5h13' })
    );
  }

  function ViewPlaceholder(props) {
    var UI = KBUI;
    return h(UI.Empty, {
      icon: 'book',
      title: VIEW_LABEL[props.name] + '视图尚未就绪',
      desc:
        '数据视图由 30-data.js 的 KBViews 提供；当前构建缺少 KBViews.' +
        props.name +
        '，概览与设置不受影响。',
      action: h(UI.Btn, { onClick: function () { props.onNavigate('overview'); } }, '返回概览')
    });
  }

  function DaemonPanel(props) {
    var UI = KBUI;
    var starting = props.state === 'starting';
    return h(
      'div',
      { className: 'kb-screen' },
      h(
        UI.Card,
        {
          title: starting ? '正在连接本地服务' : '本地服务未就绪',
          extra: h(UI.Tag, { kind: starting ? null : 'warn' }, starting ? '连接中' : '未启动')
        },
        h(
          'div',
          { className: 'kb-row kb-row-gap' },
          h(UI.StatusDot, { state: starting ? 'degraded' : 'down' }),
          h('span', null, starting ? '正在等待知识管家 daemon 响应…' : '知识管家 daemon 没有响应。')
        ),
        h(
          'p',
          { className: 'kb-muted' },
          '资料、笔记与搜索需要本地 daemon。若它正在启动，通常几秒内恢复；否则请在设置中重试连接，或查看 daemon 日志。'
        ),
        props.error ? h(UI.ErrorBox, { error: props.error, onRetry: props.onRetry }) : null,
        h(
          'div',
          { className: 'kb-row kb-row-gap' },
          h(UI.Btn, { kind: 'primary', icon: 'refresh', onClick: props.onRetry, loading: props.retrying }, '重试连接'),
          h(UI.Btn, { onClick: function () { props.onNavigate('settings'); } }, '打开设置')
        )
      )
    );
  }

  // ---------- 概览 ----------

  function OverviewScreen(props) {
    var UI = KBUI;
    var tracked = useJobState();
    var health = props.health;
    var healthData = health.data || {};

    // 回到概览时也把还在跑的任务接上：否则「关掉面板再打开」只能靠进设置页才发现进度。
    React.useEffect(function () {
      KBJobs.restore({ store: props.store });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.store]);

    var meta = daemonMeta(props.daemonState);
    var stores = props.stores || [];
    var collections = props.collections || [];
    var collRes = props.collectionsRes;
    var degraded = healthData.degraded || [];
    var notesRes = KBUI.useAsync(function () {
      return KBApi.req('GET', '/notes' + KBApi.qs({ limit: 1 }));
    }, [props.store]);

    var defaultStore = null;
    for (var i = 0; i < stores.length; i += 1) {
      if (stores[i] && stores[i].is_default) {
        defaultStore = stores[i];
        break;
      }
    }

    var docs = 0;
    var notes = 0;
    var lines = 0;
    var okCount = 0;
    collections.forEach(function (c) {
      if (!c) return;
      docs += c.docs || 0;
      lines += c.lines || 0;
      if (c.index_status === 'ok') okCount += 1;
    });
    notes = (notesRes.data && notesRes.data.index && notesRes.data.index.notes) || 0;
    var statuses = collections.map(function (c) { return c && c.index_status; });
    var aggIndex = !collections.length
      ? null
      : statuses.indexOf('missing') >= 0
        ? 'missing'
        : statuses.indexOf('stale') >= 0
          ? 'stale'
          : 'ok';
    var aggMeta = indexMeta(aggIndex);

    var vectorMissing = [];
    collections.forEach(function (c) {
      if (c && c.needs_embedding === true) vectorMissing.push(c);
    });
    var hasKey = props.hasKey === true;
    var vectorNotice = null;
    if (hasKey && vectorMissing.length) {
      var firstMissing = vectorMissing[0];
      vectorNotice = h(
        'button',
        {
          type: 'button',
          className: 'kb-note kb-note-warn kb-note-link',
          onClick: function () {
            if (props.onOpenCollectionSettings) {
              props.onOpenCollectionSettings(firstMissing.collection_id);
            } else if (props.onNavigate) {
              props.onNavigate('settings');
            }
          }
        },
        h(
          'span',
          { className: 'kb-note-link-strong' },
          '有 ' + vectorMissing.length + ' 个资料库还没有向量'
        ),
        h(
          'span',
          { className: 'kb-muted' },
          '点这里补算：只算缺失向量，不重新切块、不重读 PDF'
        ),
        h(UI.Icon, { name: 'arrow' })
      );
    }

    // --- 服务状态 ---
    var statusBody;
    if (health.loading && !health.data) {
      statusBody = h(UI.Loading, { text: '读取服务状态…' });
    } else if (health.error && !health.data) {
      statusBody = h(
        'div',
        { className: 'kb-stack' },
        h(UI.ErrorBox, { error: health.error, onRetry: props.onRefresh }),
        h('p', { className: 'kb-muted' }, '连不上面板代理。请确认插件已启用，然后重试。')
      );
    } else {
      statusBody = h(
        'div',
        { className: 'kb-stack' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(UI.StatusDot, { state: meta.dot }, meta.text),
          healthData.version ? h(UI.Tag, null, 'v' + healthData.version) : null,
          healthData.pid ? h(UI.Tag, null, 'PID ' + healthData.pid) : null,
          props.daemonState !== 'ready' && props.daemonState !== 'degraded'
            ? h(UI.Btn, { size: 'sm', icon: 'refresh', onClick: props.onRefresh, loading: health.loading }, '重试')
            : null
        ),
        h(UI.KV, {
          items: [
            ['版本', healthData.version || '—'],
            ['运行时长', fmtUptime(healthData.uptime_s)],
            ['运行目录', h('span', { className: 'kb-mono' }, healthData.runtime_dir || '—')],
            [
              '默认仓库',
              defaultStore
                ? h(
                    'span',
                    null,
                    defaultStore.name || defaultStore.store_id,
                    h('span', { className: 'kb-mono kb-inline-block' }, ' ' + (defaultStore.path || ''))
                  )
                : healthData.default_store || '—'
            ]
          ]
        }),
        degraded.length
          ? h(
              'div',
              { className: 'kb-row kb-row-wrap kb-row-gap' },
              h('span', { className: 'kb-muted' }, '降级项：'),
              degraded.map(function (code, idx) {
                return h(UI.Tag, { kind: 'warn', key: idx }, DEGRADED_LABEL[code] || String(code));
              })
            )
          : null,
        health.error ? h(UI.ErrorBox, { error: health.error, onRetry: props.onRefresh }) : null
      );
    }

    var statusCard = h(
      UI.Card,
      {
        title: '服务状态',
        extra: h(UI.Tag, { kind: meta.kind }, meta.text)
      },
      statusBody
    );

    // --- 统计 ---
    var stats = h(
      'div',
      { className: 'kb-stats' },
      statTile('资料', collRes.error ? '—' : fmtCount(docs), '当前仓库合计'),
      statTile('笔记', collRes.error ? '—' : fmtCount(notes), '含学习线会话笔记'),
      statTile('学习线', collRes.error ? '—' : fmtCount(lines), '当前仓库合计'),
      statTile(
        '索引',
        collRes.error ? '—' : collections.length ? okCount + ' / ' + collections.length : '—',
        aggMeta.text,
        collRes.error ? null : aggMeta.dot
      )
    );

    // --- collection 列表 ---
    var collCard;
    if (collRes.loading && !collections.length) {
      collCard = h(UI.Card, { title: '资料库' }, h(UI.Loading, { text: '读取 collection…' }));
    } else if (collRes.error) {
      collCard = h(
        UI.Card,
        { title: '资料库' },
        h(UI.ErrorBox, { error: collRes.error, onRetry: collRes.reload })
      );
    } else if (!collections.length) {
      collCard = h(
        UI.Card,
        {
          title: '资料库',
          desc: props.currentStore ? props.currentStore.name : '未选择仓库'
        },
        h(UI.Empty, {
          icon: 'folder',
          title: '还没有 collection',
          desc: '在仓库里新建或加入一个 collection，就可以导入资料、写笔记了。',
          action: h(UI.Btn, { onClick: function () { props.onNavigate('settings'); } }, '去设置仓库')
        })
      );
    } else {
      collCard = h(
        UI.Card,
        {
          title: '资料库',
          desc: props.currentStore ? props.currentStore.name : '',
          extra: h(
            UI.Btn,
            { size: 'sm', kind: 'ghost', onClick: function () { props.onNavigate('settings'); } },
            '管理仓库'
          )
        },
        h(
          'div',
          null,
          collections.map(function (c) {
            var im = indexMeta(c.index_status);
            return h(
              'div',
              { className: 'kb-coll-row', key: c.collection_id },
              h(
                'div',
                { className: 'kb-coll-main' },
                h(
                  'div',
                  { className: 'kb-row kb-row-wrap kb-row-gap' },
                  h('span', { className: 'kb-coll-name' }, c.name || c.collection_id),
                  h(UI.StatusDot, { state: im.dot }, im.text),
                  c.embedding && c.embedding.model
                    ? h(
                        UI.Tag,
                        null,
                        c.embedding.model + (c.embedding.dim ? ' · ' + c.embedding.dim + ' 维' : '')
                      )
                    : null
                ),
                c.description ? h('div', { className: 'kb-coll-desc' }, c.description) : null,
                h(
                  'div',
                  { className: 'kb-coll-meta' },
                  h('span', null, '资料 ' + (c.docs || 0)),
                  h('span', null, '学习线 ' + (c.lines || 0)),
                  h(
                    'span',
                    null,
                    c.last_indexed_at ? '上次索引 ' + UI.fmtTime(c.last_indexed_at) : '尚未索引'
                  )
                )
              ),
              h(
                UI.Btn,
                {
                  size: 'sm',
                  onClick: function () {
                    props.onOpenCollection(c.collection_id);
                  }
                },
                '查看资料'
              )
            );
          })
        )
      );
    }

    // --- 快捷入口 ---
    var quickCard = h(
      UI.Card,
      { title: '快捷操作' },
      h(
        'div',
        { className: 'kb-quick-grid' },
        quickTile('去导入资料', '拖入 md / pdf，自动切块并建立索引', function () { props.onNavigate('sources'); }),
        quickTile('去写笔记', '把想法写进当前 collection', function () { props.onNavigate('notes'); }),
        quickTile('查看学习线', '按学习线继续推进', function () { props.onNavigate('lines'); }),
        quickTile('仓库与密钥', '新建 / 加入仓库、配置 API Key', function () { props.onNavigate('settings'); })
      )
    );

    // --- 正在跑的索引任务 ---
    // daemon 在后台算，这里只是把进度显示出来：切走、关掉面板再回来都还在。
    var runNotice = null;
    if (tracked.job && (tracked.job.state === 'running' || tracked.job.state === 'queued')) {
      var runningJob = tracked.job;
      var runPct =
        runningJob.total > 0
          ? Math.min(
              100,
              Math.max(0, Math.round(((runningJob.progress || 0) / runningJob.total) * 100))
            )
          : 0;
      runNotice = h(
        'div',
        { className: 'kb-note kb-stack kb-run-note' },
        h(
          'div',
          { className: 'kb-row kb-row-between kb-row-wrap' },
          h(
            'span',
            null,
            (tracked.label || '索引任务') +
              '正在进行 · ' +
              (runPct > 0 ? runPct + '%' : '准备中')
          ),
          h('span', { className: 'kb-muted' }, jobCountText(runningJob))
        ),
        h(
          'div',
          { className: 'kb-progress' },
          h('div', { className: 'kb-progress-bar', style: { width: runPct + '%' } })
        ),
        runningJob.message ? h('div', { className: 'kb-muted' }, runningJob.message) : null,
        h(
          'div',
          { className: 'kb-form-actions' },
          h(
            UI.Btn,
            { size: 'sm', kind: 'ghost', onClick: function () { props.onNavigate('settings'); } },
            '去设置里看详情'
          )
        )
      );
    }

    return h(
      'div',
      { className: 'kb-screen' },
      h(
        'div',
        { className: 'kb-screen-head' },
        h(
          'div',
          null,
          h('h2', { className: 'kb-screen-title' }, '概览'),
          h('p', { className: 'kb-screen-sub' }, '本地知识库的运行状态与内容概览')
        ),
        h(
          UI.Btn,
          {
            size: 'sm',
            icon: 'refresh',
            onClick: props.onRefresh,
            loading: health.loading && !health.data
          },
          '刷新'
        )
      ),
      statusCard,
      stats,
      vectorNotice,
      runNotice,
      collCard,
      quickCard
    );
  }

  function statTile(label, value, note, dot) {
    return h(
      'div',
      { className: 'kb-stat', key: label },
      h(
        'div',
        { className: 'kb-stat-label' },
        dot ? h('span', { className: cx('kb-dot', 'kb-dot-' + dot) }) : null,
        label
      ),
      h('div', { className: 'kb-stat-num' }, value),
      h('div', { className: 'kb-stat-note' }, note)
    );
  }

  function quickTile(title, desc, onClick) {
    return h(
      'button',
      { type: 'button', className: 'kb-quick', onClick: onClick },
      h('span', { className: 'kb-quick-title' }, title),
      h('span', { className: 'kb-quick-desc' }, desc)
    );
  }

  // ---------- 设置 · 仓库 ----------

  function StoresSection(props) {
    var UI = KBUI;
    var modeHook = React.useState(null);
    var mode = modeHook[0];
    var setMode = modeHook[1];

    var createPathHook = React.useState('');
    var createPath = createPathHook[0];
    var setCreatePath = createPathHook[1];
    var createNameHook = React.useState('');
    var createName = createNameHook[0];
    var setCreateName = createNameHook[1];
    var createColsHook = React.useState('');
    var createCols = createColsHook[0];
    var setCreateCols = createColsHook[1];

    var joinPathHook = React.useState('');
    var joinPath = joinPathHook[0];
    var setJoinPath = joinPathHook[1];
    var inspectHook = React.useState(null);
    var inspect = inspectHook[0];
    var setInspect = inspectHook[1];
    var inspectErrHook = React.useState(null);
    var inspectErr = inspectErrHook[0];
    var setInspectErr = inspectErrHook[1];
    var inspectBusyHook = React.useState(false);
    var inspectBusy = inspectBusyHook[0];
    var setInspectBusy = inspectBusyHook[1];

    var modalHook = React.useState(null);
    var modal = modalHook[0];
    var setModal = modalHook[1];
    var relocatePathHook = React.useState('');
    var relocatePath = relocatePathHook[0];
    var setRelocatePath = relocatePathHook[1];
    var modalErrHook = React.useState(null);
    var modalErr = modalErrHook[0];
    var setModalErr = modalErrHook[1];

    var busyHook = React.useState(null);
    var busy = busyHook[0];
    var setBusy = busyHook[1];
    var errHook = React.useState(null);
    var err = errHook[0];
    var setErr = errHook[1];

    // 系统目录选择框：pick 记录哪个入口正在弹框，pickErr 只挂在该入口下方。
    var pickHook = React.useState(null);
    var pick = pickHook[0];
    var setPick = pickHook[1];
    var pickErrHook = React.useState(null);
    var pickErr = pickErrHook[0];
    var setPickErr = pickErrHook[1];

    var stores = props.stores || [];
    var storesRes = props.storesRes;

    function resetForm() {
      setMode(null);
      setErr(null);
      setInspect(null);
      setInspectErr(null);
      setPickErr(null);
    }

    // 三处路径输入共用：弹系统目录选择框，成功后回填并清错，取消静默。
    async function chooseDir(kind) {
      setPick(kind);
      setPickErr(null);
      try {
        var data = await KBApi.req('POST', '/pick-dir', {});
        var path = data && data.path;
        if (!path) {
          setPickErr({ kind: kind, text: '未能取得目录路径，请手动输入' });
          return;
        }
        if (kind === 'create') {
          setCreatePath(path);
          setErr(null);
        } else if (kind === 'join') {
          setJoinPath(path);
          setInspect(null);
          setInspectErr(null);
        } else if (kind === 'relocate') {
          setRelocatePath(path);
          setModalErr(null);
        }
      } catch (e) {
        if (e && e.code === 'cancelled') return;
        if (e && e.code === 'picker_unavailable') {
          setPickErr({ kind: kind, text: '未能打开系统目录选择框，请手动输入路径' });
          return;
        }
        setPickErr({ kind: kind, text: errText(e) });
      } finally {
        setPick(null);
      }
    }

    function pickButton(kind) {
      return h(
        UI.Btn,
        {
          icon: 'folder',
          onClick: function () { chooseDir(kind); },
          loading: pick === kind,
          disabled: pick !== null && pick !== kind
        },
        '选择目录…'
      );
    }

    function pickNote(kind) {
      if (!pickErr || pickErr.kind !== kind) return null;
      return h('div', { className: 'kb-pick-err' }, pickErr.text);
    }

    async function doCreate() {
      var path = createPath.trim();
      if (!path) {
        setErr(new Error('请填写仓库路径'));
        return;
      }
      setBusy('create');
      setErr(null);
      try {
        var body = { path: path };
        if (createName.trim()) body.name = createName.trim();
        var names = createCols
          .split(/[,，\s]+/)
          .map(function (s) { return s.trim(); })
          .filter(Boolean);
        if (names.length) body.collections = names;
        var data = await KBApi.req('POST', '/stores/create', body);
        UI.notify('ok', '仓库「' + ((data && data.name) || path) + '」已创建');
        setCreatePath('');
        setCreateName('');
        setCreateCols('');
        setMode(null);
        if (data && data.store_id && props.onSelectStore) props.onSelectStore(data.store_id);
        props.onRefresh();
      } catch (e) {
        setErr(e);
        UI.notify('err', errText(e));
      } finally {
        setBusy(null);
      }
    }

    async function doInspect() {
      var path = joinPath.trim();
      if (!path) {
        setInspectErr(new Error('请先填写仓库路径'));
        return;
      }
      setInspectBusy(true);
      setInspectErr(null);
      setInspect(null);
      try {
        var data = await KBApi.req('POST', '/stores/inspect', { path: path });
        setInspect(data);
      } catch (e) {
        setInspectErr(e);
      } finally {
        setInspectBusy(false);
      }
    }

    async function doJoin() {
      var path = joinPath.trim();
      if (!path) {
        setErr(new Error('请填写仓库路径'));
        return;
      }
      setBusy('join');
      setErr(null);
      try {
        var data = await KBApi.req('POST', '/stores/join', { path: path });
        UI.notify('ok', '仓库「' + ((data && data.name) || path) + '」已加入');
        setMode(null);
        setInspect(null);
        if (data && data.store_id && props.onSelectStore) props.onSelectStore(data.store_id);
        props.onRefresh();
      } catch (e) {
        setErr(e);
        UI.notify('err', errText(e));
      } finally {
        setBusy(null);
      }
    }

    async function doRelocate() {
      if (!modal || !modal.store) return;
      var path = relocatePath.trim();
      if (!path) {
        setModalErr(new Error('请填写新路径'));
        return;
      }
      setBusy('relocate');
      setModalErr(null);
      try {
        await KBApi.req('POST', '/stores/relocate', { store_id: modal.store.store_id, path: path });
        UI.notify('ok', '已重新定位「' + (modal.store.name || modal.store.store_id) + '」');
        setModal(null);
        props.onRefresh();
      } catch (e) {
        setModalErr(e);
      } finally {
        setBusy(null);
      }
    }

    async function doRemove(store) {
      if (!store) return;
      setBusy('remove');
      setErr(null);
      try {
        await KBApi.req('DELETE', '/stores/' + encodeURIComponent(store.store_id));
        UI.notify('ok', '已取消注册「' + (store.name || store.store_id) + '」，文件没有被删除');
        setModal(null);
        props.onRefresh();
      } catch (e) {
        setModal(null);
        setErr(e);
        UI.notify('err', errText(e));
      } finally {
        setBusy(null);
      }
    }

    // --- 列表 ---
    var listBody;
    if (storesRes.loading && !stores.length) {
      listBody = h(UI.Loading, { text: '读取仓库…' });
    } else if (storesRes.error) {
      listBody = h(UI.ErrorBox, { error: storesRes.error, onRetry: storesRes.reload });
    } else if (!stores.length) {
      listBody = h(UI.Empty, {
        icon: 'folder',
        title: '还没有登记仓库',
        desc: '新建一个仓库，或把已有的知识管家仓库加入进来。',
        action: h(
          'div',
          { className: 'kb-row kb-row-gap' },
          h(UI.Btn, { kind: 'primary', icon: 'plus', onClick: function () { setMode('create'); } }, '新建仓库'),
          h(UI.Btn, { icon: 'folder', onClick: function () { setMode('join'); } }, '加入仓库')
        )
      });
    } else {
      listBody = h(
        'div',
        { className: 'kb-store-list' },
        stores.map(function (s) {
          var isDefault = !!s.is_default;
          return h(
            'div',
            { className: 'kb-store-row', key: s.store_id },
            h(
              'div',
              { className: 'kb-store-main' },
              h(
                'div',
                { className: 'kb-row kb-row-wrap kb-row-gap' },
                h('span', { className: 'kb-store-name' }, s.name || s.store_id),
                isDefault ? h(UI.Tag, { kind: 'brand' }, '默认') : null,
                s.exists === false ? h(UI.Tag, { kind: 'err' }, '路径不存在') : null
              ),
              h('div', { className: 'kb-mono' }, s.path || '—'),
              h(
                'div',
                { className: 'kb-coll-meta' },
                h('span', null, (s.collections_count || 0) + ' 个 collection'),
                s.last_opened ? h('span', null, '上次打开 ' + UI.fmtTime(s.last_opened)) : null
              )
            ),
            h(
              'div',
              { className: 'kb-row kb-row-gap' },
              h(
                UI.Btn,
                {
                  size: 'sm',
                  onClick: function () {
                    setModal({ kind: 'relocate', store: s });
                    setRelocatePath(s.path || '');
                    setModalErr(null);
                  }
                },
                '重新定位'
              ),
              h(
                UI.Btn,
                {
                  size: 'sm',
                  kind: 'danger',
                  onClick: function () {
                    setModal({ kind: 'remove', store: s });
                  }
                },
                '取消注册'
              )
            )
          );
        })
      );
    }

    // --- 新建表单 ---
    var createForm =
      mode === 'create'
        ? h(
            'div',
            { className: 'kb-subform' },
            h('div', { className: 'kb-subform-title' }, '新建仓库'),
            h(
              'p',
              { className: 'kb-muted' },
              '会在目标目录写入 .kb-butler.json 与 .kb-butler/ 索引目录；已有内容的目录请先确认。'
            ),
            h(
              'div',
              { className: 'kb-form-grid' },
              h(
                UI.Field,
                { label: '仓库路径', required: true, hint: '绝对路径，目录不存在时会创建' },
                h(
                  'div',
                  null,
                  h(
                    'div',
                    { className: 'kb-path-row' },
                    h(
                      'div',
                      { className: 'kb-path-input' },
                      h(UI.Input, {
                        value: createPath,
                        onChange: setCreatePath,
                        placeholder: '/Users/you/KnowledgeButler',
                        onEnter: doCreate
                      })
                    ),
                    pickButton('create')
                  ),
                  pickNote('create')
                )
              ),
              h(
                UI.Field,
                { label: '名称', hint: '留空则使用目录名' },
                h(UI.Input, {
                  value: createName,
                  onChange: setCreateName,
                  placeholder: '我的知识库',
                  onEnter: doCreate
                })
              )
            ),
            h(
              UI.Field,
              { label: '初始 collection', hint: '可选，多个用逗号分隔，例如 baroque, garage' },
              h(UI.Input, {
                value: createCols,
                onChange: setCreateCols,
                placeholder: 'baroque',
                onEnter: doCreate
              })
            ),
            err ? h(UI.ErrorBox, { error: err, onRetry: doCreate }) : null,
            h(
              'div',
              { className: 'kb-form-actions' },
              h(UI.Btn, { onClick: resetForm, disabled: busy === 'create' }, '取消'),
              h(UI.Btn, { kind: 'primary', onClick: doCreate, loading: busy === 'create' }, '创建仓库')
            )
          )
        : null;

    // --- 加入表单 ---
    var inspectPanel = null;
    if (inspect) {
      var collectionNames = (inspect.collections || [])
        .map(function (c) { return (c && (c.name || c.id)) || ''; })
        .filter(Boolean);
      inspectPanel = h(
        'div',
        { className: 'kb-inspect' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          inspect.valid
            ? h(UI.Tag, { kind: 'brand' }, '目录校验通过')
            : h(UI.Tag, { kind: 'err' }, '不是合法仓库'),
          inspect.exists === false ? h(UI.Tag, { kind: 'err' }, '目录不存在') : null,
          inspect.writable === false ? h(UI.Tag, { kind: 'warn' }, '目录不可写') : null
        ),
        h(UI.KV, {
          items: [
            ['路径', h('span', { className: 'kb-mono' }, inspect.path || joinPath)],
            ['名称', inspect.name || '—'],
            ['格式版本', inspect.format_version || '—'],
            [
              'collections',
              (inspect.collections || []).length
                ? (inspect.collections || []).length + ' 个：' + collectionNames.join('、')
                : '—'
            ]
          ]
        }),
        inspect.valid
          ? h(
              UI.Btn,
              { kind: 'primary', onClick: doJoin, loading: busy === 'join' },
              '加入这个仓库'
            )
          : h(
              'div',
              { className: 'kb-row kb-row-wrap kb-row-gap' },
              h(
                UI.Btn,
                {
                  onClick: function () {
                    setMode('create');
                    setCreatePath(joinPath);
                    setErr(null);
                  }
                },
                '改为新建仓库'
              ),
              h(
                'span',
                { className: 'kb-muted' },
                '该目录缺少合法的 .kb-butler.json（或格式版本不兼容），不能直接加入。'
              )
            )
      );
    }

    var joinForm =
      mode === 'join'
        ? h(
            'div',
            { className: 'kb-subform' },
            h('div', { className: 'kb-subform-title' }, '加入已有仓库'),
            h(UI.Field, {
              label: '仓库路径',
              required: true,
              hint: '先校验目录再注册；只读校验，不改动目录内容'
            }, h(
              'div',
              null,
              h(
                'div',
                { className: 'kb-path-row' },
                h(
                  'div',
                  { className: 'kb-path-input' },
                  h(UI.Input, {
                    value: joinPath,
                    onChange: setJoinPath,
                    placeholder: '/Users/you/KnowledgeButler',
                    onEnter: doInspect
                  })
                ),
                pickButton('join')
              ),
              pickNote('join')
            )),
            h(
              'div',
              { className: 'kb-row kb-row-gap' },
              h(UI.Btn, { onClick: doInspect, loading: inspectBusy, icon: 'search' }, '校验目录'),
              h(UI.Btn, { kind: 'ghost', onClick: resetForm }, '取消')
            ),
            inspectErr ? h(UI.ErrorBox, { error: inspectErr, onRetry: doInspect }) : null,
            inspectPanel,
            err ? h(UI.ErrorBox, { error: err, onRetry: doJoin }) : null
          )
        : null;

    return h(
      UI.Card,
      {
        title: '仓库',
        desc: '资料与笔记实际存放的目录。取消注册只会从列表移除，不会删除磁盘上的文件。',
        extra: h(
          'div',
          { className: 'kb-row kb-row-gap' },
          h(
            UI.Btn,
            { size: 'sm', icon: 'plus', onClick: function () { setMode('create'); setErr(null); } },
            '新建仓库'
          ),
          h(
            UI.Btn,
            {
              size: 'sm',
              icon: 'folder',
              onClick: function () {
                setMode('join');
                setErr(null);
                setInspect(null);
                setInspectErr(null);
              }
            },
            '加入仓库'
          )
        )
      },
      listBody,
      createForm,
      joinForm,
      modal && modal.kind === 'remove'
        ? h(UI.Confirm, {
            title: '取消注册仓库',
            desc:
              '将把「' +
              (modal.store.name || modal.store.store_id) +
              '」从仓库列表移除。只取消注册，不删除磁盘上的任何文件；之后可以重新「加入」这个目录。',
            okText: '取消注册',
            cancelText: '保留',
            danger: true,
            loading: busy === 'remove',
            onOk: function () { doRemove(modal.store); },
            onCancel: function () { if (busy !== 'remove') setModal(null); }
          })
        : null,
      modal && modal.kind === 'relocate'
        ? h(
            UI.Modal,
            {
              title: '重新定位仓库',
              width: 480,
              onClose: function () { if (busy !== 'relocate') setModal(null); },
              footer: h(
                'div',
                { className: 'kb-row kb-row-gap kb-row-end' },
                h(UI.Btn, { onClick: function () { setModal(null); }, disabled: busy === 'relocate' }, '取消'),
                h(
                  UI.Btn,
                  { kind: 'primary', onClick: doRelocate, loading: busy === 'relocate' },
                  '保存新路径'
                )
              )
            },
            h(
              'p',
              { className: 'kb-muted' },
              '只更新登记路径，store_id 保持不变；旧路径不再登记，磁盘文件不受影响。'
            ),
            h(UI.Field, { label: '新路径', required: true, hint: '可直接点「选择目录…」重新选目录' }, h(
              'div',
              null,
              h(
                'div',
                { className: 'kb-path-row' },
                h(
                  'div',
                  { className: 'kb-path-input' },
                  h(UI.Input, {
                    value: relocatePath,
                    onChange: setRelocatePath,
                    placeholder: '/Users/you/KnowledgeButler',
                    onEnter: doRelocate
                  })
                ),
                pickButton('relocate')
              ),
              pickNote('relocate')
            )),
            modalErr ? h(UI.ErrorBox, { error: modalErr }) : null
          )
        : null
    );
  }

  // ---------- 设置 · 资料库 ----------

  function CollectionsSection(props) {
    var UI = KBUI;
    var colls = props.collections || [];
    var collRes = props.collRes || { loading: false, error: null, reload: function () {} };
    var storeId = props.store || null;

    var formHook = React.useState(null);
    var form = formHook[0];
    var setForm = formHook[1];
    var nameHook = React.useState('');
    var name = nameHook[0];
    var setName = nameHook[1];
    var descHook = React.useState('');
    var desc = descHook[0];
    var setDesc = descHook[1];
    var nameErrHook = React.useState(null);
    var nameErr = nameErrHook[0];
    var setNameErr = nameErrHook[1];
    var errHook = React.useState(null);
    var err = errHook[0];
    var setErr = errHook[1];
    var busyHook = React.useState(false);
    var busy = busyHook[0];
    var setBusy = busyHook[1];
    // 删除确认：不弹系统对话框，就地显示一行确认条
    var delHook = React.useState(null);
    var delTarget = delHook[0];
    var setDelTarget = delHook[1];
    var delBusyHook = React.useState(false);
    var delBusy = delBusyHook[0];
    var setDelBusy = delBusyHook[1];

    var editing = !!(form && form.mode === 'edit');

    function openCreate() {
      setForm({ mode: 'create' });
      setName('');
      setDesc('');
      setNameErr(null);
      setErr(null);
    }

    async function removeCollection(c) {
      setDelBusy(true);
      try {
        await KBApi.req(
          'DELETE',
          '/collections/' + encodeURIComponent(c.collection_id) + KBApi.qs({ store: storeId })
        );
        UI.notify('ok', '已删除资料库 ' + (c.name || c.collection_id) + '（原件与笔记已从磁盘移除）');
        setDelTarget(null);
        // 顶部选择会自动回退到第一个资料库（currentCollection 的兜底），不用手动清
        props.onRefresh();
      } catch (e) {
        UI.notify('err', (e && e.message) || '删除失败');
      } finally {
        setDelBusy(false);
      }
    }

    function openEdit(c) {
      setForm({ mode: 'edit', collection: c });
      setName((c && c.name) || '');
      setDesc((c && c.description) || '');
      setNameErr(null);
      setErr(null);
    }

    function closeForm() {
      if (busy) return;
      setForm(null);
      setErr(null);
      setNameErr(null);
    }

    // 顶部下拉选中「＋ 新建资料库…」后跳到这里：展开表单，并消费 token 防止再次进入时重复展开。
    React.useEffect(
      function () {
        if (!props.collectionCreateToken) return;
        if (!storeId) return;
        openCreate();
        if (props.onAutoCreateConsumed) props.onAutoCreateConsumed();
      },
      [props.collectionCreateToken]
    );

    async function submit() {
      var v = name.trim();
      if (!v) {
        setNameErr('请填写资料库名称');
        return;
      }
      if (!COLLECTION_NAME_RE.test(v)) {
        setNameErr('名称只能用小写字母、数字和连字符，例如 latin');
        return;
      }
      if (!storeId) {
        setErr(new Error('请先选择一个仓库'));
        return;
      }
      setNameErr(null);
      setErr(null);
      setBusy(true);
      try {
        if (editing) {
          await KBApi.req(
            'PATCH',
            '/collections/' + encodeURIComponent(form.collection.collection_id),
            { store: storeId, name: v, description: desc.trim() }
          );
          UI.notify('ok', '已更新资料库 ' + v);
        } else {
          var body = { store: storeId, name: v };
          if (desc.trim()) body.description = desc.trim();
          var data = await KBApi.req('POST', '/collections', body);
          UI.notify('ok', '已创建资料库 ' + v + '（独立索引，与其他资料库互不混检）');
          if (data && data.collection_id && props.onSelectCollection) {
            props.onSelectCollection(data.collection_id);
          }
        }
        setForm(null);
        setName('');
        setDesc('');
        props.onRefresh();
      } catch (e) {
        if (e && e.code === 'conflict') {
          setNameErr('该名称已被占用，换一个名称，或直接编辑已有的资料库');
        } else {
          setErr(e);
        }
      } finally {
        setBusy(false);
      }
    }

    var listBody;
    if (!storeId) {
      listBody = h(UI.Empty, {
        icon: 'folder',
        title: '还没有选择仓库',
        desc: '资料库（collection）隶属于仓库；先创建或加入一个仓库，再来管理资料库。'
      });
    } else if (collRes.loading && !colls.length) {
      listBody = h(UI.Loading, { text: '读取资料库…' });
    } else if (collRes.error) {
      listBody = h(UI.ErrorBox, { error: collRes.error, onRetry: collRes.reload });
    } else if (!colls.length) {
      listBody = h(UI.Empty, {
        icon: 'book',
        title: '还没有资料库',
        desc: '每个资料库有独立索引，检索互不混检；建议按主题创建，例如 latin、baroque。',
        action: h(UI.Btn, { kind: 'primary', icon: 'plus', onClick: openCreate }, '新建资料库')
      });
    } else {
      listBody = h(
        'div',
        { className: 'kb-coll-list' },
        colls.map(function (c) {
          var meta = indexMeta(c.index_status);
          var docs = c.docs_count != null ? c.docs_count : c.docs;
          return h(
            'div',
            { className: 'kb-coll-row', key: c.collection_id },
            h(
              'div',
              { className: 'kb-coll-main' },
              h(
                'div',
                { className: 'kb-row kb-row-wrap kb-row-gap' },
                h('span', { className: 'kb-coll-name' }, c.name || c.collection_id),
                h(UI.Tag, { kind: meta.kind }, meta.text)
              ),
              h('div', { className: 'kb-coll-desc' }, c.description ? c.description : '未填写描述'),
              h(
                'div',
                { className: 'kb-coll-meta' },
                h('span', null, '资料 ' + (docs != null ? docs : '—')),
                c.last_indexed_at ? h('span', null, '上次索引 ' + UI.fmtTime(c.last_indexed_at)) : null
              )
            ),
            h(
              'div',
              { className: 'kb-row kb-row-gap' },
              h(UI.Btn, { size: 'sm', icon: 'edit', onClick: function () { openEdit(c); } }, '编辑'),
              h(
                UI.Btn,
                {
                  size: 'sm',
                  onClick: function () {
                    if (props.onOpenCollection) props.onOpenCollection(c.collection_id);
                  }
                },
                '打开'
              ),
              h(
                UI.Btn,
                {
                  size: 'sm',
                  kind: 'danger',
                  icon: 'trash',
                  // 只剩一个资料库时不允许删：仓库至少要有一个
                  disabled: colls.length <= 1,
                  title: colls.length <= 1 ? '这是最后一个资料库，不能删除' : '永久删除这个资料库',
                  onClick: function () { setDelTarget(c); }
                },
                '删除'
              )
            ),
            delTarget && delTarget.collection_id === c.collection_id
              ? h(
                  'div',
                  { className: 'kb-coll-confirm' },
                  h(
                    'span',
                    null,
                    '删除后整个资料库（含 PDF 原件、笔记与索引）会从磁盘永久删除，无法恢复。确定？'
                  ),
                  h(
                    'div',
                    { className: 'kb-row kb-row-gap' },
                    h(
                      UI.Btn,
                      { size: 'sm', kind: 'danger', loading: delBusy, onClick: function () { removeCollection(c); } },
                      '永久删除'
                    ),
                    h(UI.Btn, { size: 'sm', onClick: function () { setDelTarget(null); } }, '取消')
                  )
                )
              : null
          );
        })
      );
    }

    var formPanel = form
      ? h(
          'div',
          { className: 'kb-subform' },
          h(
            'div',
            { className: 'kb-subform-title' },
            editing
              ? '编辑资料库 · ' +
                  ((form.collection && (form.collection.name || form.collection.collection_id)) || '')
              : '新建资料库'
          ),
          h(
            'div',
            { className: 'kb-form-grid' },
            h(
              UI.Field,
              { label: '名称', required: true, hint: '小写字母/数字/连字符，例如 latin', error: nameErr },
              h(UI.Input, {
                value: name,
                onChange: function (v) { setName(v); setNameErr(null); },
                placeholder: 'latin',
                onEnter: submit,
                disabled: busy
              })
            )
          ),
          h(
            UI.Field,
            { label: '描述', hint: '可选，一句话说明这个资料库的内容' },
            h(UI.Textarea, {
              value: desc,
              onChange: setDesc,
              rows: 2,
              placeholder: '例如：拉丁语语法与阅读材料',
              disabled: busy
            })
          ),
          err ? h(UI.ErrorBox, { error: err, onRetry: submit }) : null,
          h(
            'div',
            { className: 'kb-form-actions' },
            h(UI.Btn, { onClick: closeForm, disabled: busy }, '取消'),
            h(
              UI.Btn,
              { kind: 'primary', onClick: submit, loading: busy },
              editing ? '保存修改' : '创建资料库'
            )
          )
        )
      : null;

    return h(
      UI.Card,
      {
        title: '资料库',
        desc: '资料库（collection）是知识库的最小检索单元：每个资料库独立建索引，检索互不混检。',
        extra: h(
          UI.Btn,
          { size: 'sm', icon: 'plus', onClick: openCreate, disabled: !storeId },
          '新建资料库'
        )
      },
      listBody,
      formPanel
    );
  }

  // ---------- 设置 · 密钥 ----------

  function CredentialSection(props) {
    var UI = KBUI;
    var cred = useFetch(function () {
      return KBApi.req('GET', '/credential');
    }, [props.refreshTick]);

    var draftHook = React.useState('');
    var draft = draftHook[0];
    var setDraft = draftHook[1];
    var revealHook = React.useState(false);
    var reveal = revealHook[0];
    var setReveal = revealHook[1];
    var busyHook = React.useState(null);
    var busy = busyHook[0];
    var setBusy = busyHook[1];
    var errHook = React.useState(null);
    var err = errHook[0];
    var setErr = errHook[1];
    var testHook = React.useState(null);
    var test = testHook[0];
    var setTest = testHook[1];
    var confirmHook = React.useState(false);
    var confirmClear = confirmHook[0];
    var setConfirmClear = confirmHook[1];

    var data = cred.data || {};
    var configured = !!data.configured;
    var masked = data.masked || '';
    var credError = cred.error;
    var unsupported =
      credError &&
      (credError.code === 'not_found' ||
        credError.code === 'unsupported' ||
        credError.status === 404 ||
        credError.status === 501);

    async function save() {
      var value = draft.trim();
      if (!value) {
        setErr(new Error('请先粘贴新的 API Key'));
        return;
      }
      setBusy('save');
      setErr(null);
      try {
        await KBApi.req('POST', '/credential', { value: value });
        await KBApi.req('POST', '/admin/key', {});
        setDraft('');
        setReveal(false);
        setTest(null);
        UI.notify('ok', '密钥已保存，daemon 已重新读取');
        cred.reload();
      } catch (e) {
        setErr(e);
        UI.notify('err', errText(e));
      } finally {
        setBusy(null);
      }
    }

    async function clearCredential() {
      setBusy('clear');
      setErr(null);
      try {
        await KBApi.req('DELETE', '/credential');
        setDraft('');
        setTest(null);
        setConfirmClear(false);
        UI.notify('ok', '已清除密钥');
        cred.reload();
      } catch (e) {
        setConfirmClear(false);
        setErr(e);
        UI.notify('err', errText(e));
      } finally {
        setBusy(null);
      }
    }

    async function runTest() {
      setBusy('test');
      setTest(null);
      setErr(null);
      try {
        var result = await KBApi.req('POST', '/provider/test', {});
        setTest({ ok: true, data: result || {} });
      } catch (e) {
        setTest({ ok: false, error: e });
      } finally {
        setBusy(null);
      }
    }

    var statusBody;
    if (unsupported) {
      statusBody = h(
        'div',
        { className: 'kb-note' },
        '当前 DSH 版本不支持从面板读写密钥。请在 DSH 的凭据管理中配置 SILICONFLOW_API_KEY，然后刷新面板。'
      );
    } else if (cred.loading && !cred.data) {
      statusBody = h(UI.Loading, { text: '读取密钥状态…' });
    } else if (credError && !cred.data) {
      statusBody = h(UI.ErrorBox, {
        error: credError,
        onRetry: cred.reload
      });
    } else {
      statusBody = h(
        'div',
        { className: 'kb-stack' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(UI.StatusDot, { state: configured ? 'ready' : 'down' }, configured ? '已配置' : '未配置'),
          configured
            ? h('span', { className: 'kb-code' }, masked || '已配置（掩码不可用）')
            : h('span', { className: 'kb-muted' }, '还没有 SILICONFLOW_API_KEY')
        ),
        h(UI.Field, {
          label: 'API Key',
          hint: '输入框始终为空；保存成功后立即清空，面板任何地方都不回显明文。'
        }, h(
          'div',
          { className: 'kb-secret-row' },
          h(UI.Input, {
            value: draft,
            onChange: setDraft,
            type: reveal ? 'text' : 'password',
            placeholder: masked ? masked : '粘贴新的 API Key',
            autoComplete: 'new-password',
            spellCheck: false,
            onEnter: save
          }),
          h(
            UI.Btn,
            {
              size: 'sm',
              kind: 'ghost',
              icon: reveal ? 'eyeoff' : 'eye',
              title: reveal ? '隐藏草稿' : '显示草稿',
              onClick: function () { setReveal(!reveal); }
            },
            reveal ? '隐藏' : '显示'
          )
        )),
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(
            UI.Btn,
            { kind: 'primary', onClick: save, loading: busy === 'save', disabled: !draft.trim() },
            '保存密钥'
          ),
          h(
            UI.Btn,
            { onClick: runTest, loading: busy === 'test' },
            '测试连接'
          ),
          configured
            ? h(
                UI.Btn,
                { kind: 'danger', onClick: function () { setConfirmClear(true); } },
                '清除密钥'
              )
            : null
        ),
        err ? h(UI.ErrorBox, { error: err, onRetry: save }) : null
      );
    }

    var testBody = null;
    if (test && test.ok) {
      var td = test.data || {};
      var emb = td.embedding || null;
      var rer = td.rerank || null;
      testBody = h(
        'div',
        { className: 'kb-test-result' },
        h(
          'div',
          { className: 'kb-row kb-row-gap' },
          h(UI.Icon, { name: 'check', size: 14 }),
          h('span', null, '连接可用')
        ),
        h(UI.KV, {
          items: [
            [
              'Embedding',
              emb
                ? (emb.model || '—') +
                  (emb.dim ? ' · ' + emb.dim + ' 维' : '') +
                  (typeof emb.ms === 'number' ? ' · ' + emb.ms + ' ms' : '')
                : '未返回'
            ],
            [
              'Rerank',
              rer
                ? (rer.model || '—') +
                  (typeof rer.ms === 'number' ? ' · ' + rer.ms + ' ms' : '') +
                  (typeof rer.top_score === 'number' ? ' · top ' + rer.top_score : '')
                : '未启用'
            ]
          ]
        })
      );
    } else if (test && !test.ok) {
      testBody = h(
        'div',
        { className: 'kb-stack' },
        h(UI.ErrorBox, { error: toError(test.error), onRetry: runTest }),
        test.error && test.error.code === 'missing_credentials'
          ? h('p', { className: 'kb-muted' }, '没有可用的 API Key：请先保存密钥再测试。')
          : null
      );
    }

    return h(
      UI.Card,
      {
        title: '密钥',
        desc: '硅基流动 API Key 只保存在 DSH 凭据库与 daemon 内存中；面板不回显明文，也不写入浏览器存储。'
      },
      statusBody,
      testBody,
      confirmClear
        ? h(UI.Confirm, {
            title: '清除 API Key',
            desc: '清除后向量检索与重排会降级为纯关键词检索，直到重新配置密钥。确定清除吗？',
            okText: '清除',
            cancelText: '取消',
            danger: true,
            loading: busy === 'clear',
            onOk: clearCredential,
            onCancel: function () { if (busy !== 'clear') setConfirmClear(false); }
          })
        : null
    );
  }

  // ---------- 设置 · 模型 ----------

  // 把 provider 返回的 id 列表与当前值合成 Select 选项；当前值不在列表里时补一项，
  // 这样换了 provider 或列表拉取不完整时，下拉也不会把已保存的模型显示成空。
  function modelOptions(ids, current) {
    var out = [];
    var seen = {};
    var list = ids || [];
    var i;
    for (i = 0; i < list.length; i += 1) {
      var id = list[i];
      if (!id || seen[id]) continue;
      seen[id] = true;
      out.push({ value: id, label: id });
    }
    if (current && !seen[current]) {
      out.unshift({ value: current, label: current + '（未在列表中）' });
    }
    return out;
  }

  function ModelsSection(props) {
    var UI = KBUI;
    var collection = props.currentCollection || null;
    var collectionId = collection ? collection.collection_id : null;
    var store = props.store || null;

    // 下拉草稿：null 表示跟随 collection 已保存的值；切换 collection 时重置。
    var embHook = React.useState(null);
    var embSel = embHook[0];
    var setEmbSel = embHook[1];
    var rerHook = React.useState(null);
    var rerSel = rerHook[0];
    var setRerSel = rerHook[1];
    var rerOnHook = React.useState(null);
    var rerOn = rerOnHook[0];
    var setRerOn = rerOnHook[1];

    // 模型列表：点「重新获取」时带 ?force=1 绕过 daemon 缓存。
    var forceHook = React.useState(0);
    var forceTick = forceHook[0];
    var setForceTick = forceHook[1];

    var probeHook = React.useState(null);
    var probe = probeHook[0];
    var setProbe = probeHook[1];
    var probeErrHook = React.useState(null);
    var probeErr = probeErrHook[0];
    var setProbeErr = probeErrHook[1];
    var probeBusyHook = React.useState(false);
    var probeBusy = probeBusyHook[0];
    var setProbeBusy = probeBusyHook[1];

    var saveBusyHook = React.useState(false);
    var saveBusy = saveBusyHook[0];
    var setSaveBusy = saveBusyHook[1];
    var saveErrHook = React.useState(null);
    var saveErr = saveErrHook[0];
    var setSaveErr = saveErrHook[1];

    // 保存返回 rebuild_required 时置 true：卡片内出现「索引已过期」与重建入口。
    var rebuildHook = React.useState(false);
    var rebuildRequired = rebuildHook[0];
    var setRebuildRequired = rebuildHook[1];
    var rebuildBusyHook = React.useState(false);
    var rebuildBusy = rebuildBusyHook[0];
    var setRebuildBusy = rebuildBusyHook[1];

    // 任务状态来自模块级追踪器：切视图/关面板回来还是同一条任务、同一个进度。
    var tracked = useJobState();
    var job = tracked.job;
    var jobLabel = tracked.label;
    var jobErrHook = React.useState(null);
    var jobErr = jobErrHook[0];
    var setJobErr = jobErrHook[1];

    var models = useFetch(
      function () {
        return KBApi.req('GET', '/provider/models' + (forceTick ? '?force=1' : ''));
      },
      [props.refreshTick, forceTick]
    );

    var data = models.data || {};
    var embIds = data.embedding || [];
    var rerIds = data.rerank || [];

    var currentEmb =
      collection && collection.embedding && collection.embedding.model
        ? collection.embedding.model
        : null;
    var currentDim =
      collection && collection.embedding && collection.embedding.dim
        ? collection.embedding.dim
        : null;
    var currentRer =
      collection && collection.rerank && collection.rerank.model
        ? collection.rerank.model
        : null;
    var currentRerOn = !(collection && collection.rerank && collection.rerank.enabled === false);

    var vectorInfo = vectorMeta(collection);
    var vectorMissing = !!(vectorInfo && vectorInfo.needs);
    var hasKey = props.hasKey;

    var embValue = embSel !== null ? embSel : currentEmb || '';
    var rerValue = rerSel !== null ? rerSel : currentRer || rerIds[0] || '';
    var rerEnabled = rerOn !== null ? rerOn : currentRerOn;

    var onRefreshRef = React.useRef(props.onRefresh);
    onRefreshRef.current = props.onRefresh;

    // 切换资料库：丢弃草稿、探针结果与上一条任务，回到新资料库已保存的模型。
    React.useEffect(
      function () {
        setEmbSel(null);
        setRerSel(null);
        setRerOn(null);
        setProbe(null);
        setProbeErr(null);
        setSaveErr(null);
        setRebuildRequired(false);
        setJobErr(null);
      },
      [collectionId]
    );

    // 面板重新挂载（切视图 / 关掉再打开）时，把还在跑的索引任务捡回来继续显示进度。
    React.useEffect(
      function () {
        KBJobs.restore({ store: store, collection: collectionId });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },
      [collectionId, store]
    );

    async function runProbe() {
      if (!embValue || probeBusy) return;
      setProbeBusy(true);
      setProbeErr(null);
      try {
        var probed = await KBApi.req('POST', '/provider/probe', {
          embedding: embValue,
          rerank: rerEnabled ? rerValue || null : null
        });
        setProbe(probed || {});
      } catch (e) {
        setProbe(null);
        setProbeErr(e);
      } finally {
        setProbeBusy(false);
      }
    }

    async function saveModels() {
      if (!collectionId || saveBusy) return;
      setSaveBusy(true);
      setSaveErr(null);
      try {
        // 先探针拿维度：PATCH 需要 embedding.dim，拿不到就不写，避免把模型写坏。
        var probed = await KBApi.req('POST', '/provider/probe', {
          embedding: embValue || null,
          rerank: rerEnabled ? rerValue || null : null
        });
        var emb = probed && probed.embedding ? probed.embedding : null;
        if (!emb || !emb.model || !emb.dim) {
          throw new Error('探针没有返回向量模型与维度，已中止保存');
        }
        setProbe(probed);
        var saved = await KBApi.req('PATCH', '/collections/' + encodeURIComponent(collectionId), {
          store: store,
          embedding: { model: emb.model, dim: emb.dim },
          rerank: { model: rerEnabled ? rerValue || null : null, enabled: !!rerEnabled }
        });
        UI.notify('ok', '已更新模型：' + emb.model + '（' + emb.dim + ' 维）');
        setRebuildRequired(!!(saved && saved.rebuild_required));
        if (props.onRefresh) props.onRefresh();
      } catch (e) {
        setSaveErr(e);
      } finally {
        setSaveBusy(false);
      }
    }

    async function startRebuild() {
      if (!collectionId || rebuildBusy) return;
      setRebuildBusy(true);
      setJobErr(null);
      try {
        var created = await KBApi.req('POST', '/admin/reindex', {
          store: store,
          collection: collectionId
        });
        if (!created || !created.job_id) throw new Error('服务端没有返回任务编号');
        KBJobs.start(created.job_id, '重建索引');
        setRebuildRequired(false);
      } catch (e) {
        setJobErr(e);
        UI.notify('err', errText(e));
      } finally {
        setRebuildBusy(false);
      }
    }

    // 关键词模式建的库：只补缺失向量，不重新切块、不重读 PDF。
    async function startBackfill() {
      if (!collectionId || rebuildBusy) return;
      setRebuildBusy(true);
      setJobErr(null);
      try {
        var created = await KBApi.req('POST', '/admin/reindex', {
          store: store,
          collection: collectionId,
          mode: 'vectors'
        });
        if (!created || !created.job_id) throw new Error('服务端没有返回任务编号');
        KBJobs.start(created.job_id, '补算向量');
      } catch (e) {
        setJobErr(e);
        UI.notify('err', errText(e));
      } finally {
        setRebuildBusy(false);
      }
    }

    var probeBody = null;
    if (probe && probe.embedding) {
      var probePieces = [];
      if (probe.embedding.model || embValue) probePieces.push(probe.embedding.model || embValue);
      if (probe.embedding.dim) probePieces.push(probe.embedding.dim + ' 维');
      if (probe.embedding.ms != null) probePieces.push(probe.embedding.ms + 'ms');
      probeBody = h(
        'div',
        { className: 'kb-test-result' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(UI.StatusDot, { state: 'ready' }, '向量探针：' + probePieces.join(' · ')),
          probe.rerank
            ? h(
                UI.Tag,
                { kind: probe.rerank.ok === false ? 'warn' : null },
                '重排：' +
                  (probe.rerank.model || rerValue) +
                  (probe.rerank.ms != null ? ' · ' + probe.rerank.ms + 'ms' : '') +
                  (typeof probe.rerank.top_score === 'number'
                    ? ' · top ' + probe.rerank.top_score.toFixed(3)
                    : '')
              )
            : null
        )
      );
    } else if (probeErr) {
      probeBody = h(UI.ErrorBox, { error: toError(probeErr), onRetry: runProbe });
    }

    var rebuildBody = null;
    if (rebuildRequired) {
      rebuildBody = h(
        'div',
        { className: 'kb-note kb-note-warn kb-stack' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(UI.Tag, { kind: 'warn' }, '索引已过期'),
          h(
            'span',
            null,
            '向量模型已切换：需要重建索引后新的向量才会生效（daemon 已把该资料库标为 stale）。'
          )
        ),
        h(
          'div',
          { className: 'kb-form-actions' },
          h(
            UI.Btn,
            {
              kind: 'primary',
              icon: 'refresh',
              size: 'sm',
              loading: rebuildBusy,
              disabled: !props.daemonReady || rebuildBusy,
              title: props.daemonReady ? '为当前资料库重建向量索引' : '服务未就绪',
              onClick: startRebuild
            },
            '重建索引'
          )
        )
      );
    }

    // 换了模型但库还没有向量（关键词模式）：优先提示补算而不是重建（rebuildRequired 时上面的提示更合适）。
    var vectorBody = null;
    if (!rebuildRequired && vectorMissing) {
      vectorBody = h(
        'div',
        { className: 'kb-note kb-note-warn kb-stack' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(UI.Tag, { kind: 'warn' }, '关键词模式'),
          h(
            'span',
            null,
            '当前资料库还没有向量（关键词模式），补算后检索才会用上 embedding。' +
              (vectorInfo.total ? '（向量 ' + vectorInfo.count + '/' + vectorInfo.total + '）' : '')
          )
        ),
        h(
          'div',
          { className: 'kb-form-actions' },
          h(
            UI.Btn,
            {
              kind: 'primary',
              icon: 'refresh',
              size: 'sm',
              loading: rebuildBusy,
              disabled: !props.daemonReady || rebuildBusy || hasKey === false,
              title:
                hasKey === false
                  ? '先配置密钥'
                  : props.daemonReady
                    ? '只补算缺失向量：不重新切块、不重读 PDF，速度快'
                    : '服务未就绪',
              onClick: startBackfill
            },
            '补算向量'
          )
        )
      );
    }

    var jobBody = null;
    if (job) {
      var pct =
        job.total > 0
          ? Math.min(100, Math.max(0, Math.round(((job.progress || 0) / job.total) * 100)))
          : job.state === 'done'
            ? 100
            : 0;
      var stateText =
        job.state === 'done'
          ? '已完成'
          : job.state === 'failed'
            ? '失败'
            : job.state === 'running'
              ? '进行中'
              : '排队中';
      jobBody = h(
        'div',
        { className: 'kb-job' },
        h(
          'div',
          { className: 'kb-row kb-row-between' },
          h('span', { className: 'kb-job-state' }, jobLabel + ' · ' + stateText),
          h('span', { className: 'kb-muted' }, jobCountText(job))
        ),
        h(
          'div',
          { className: 'kb-progress' },
          h('div', {
            className: cx('kb-progress-bar', job.state === 'failed' && 'kb-progress-bar-err'),
            style: { width: pct + '%' }
          })
        ),
        job.message ? h('div', { className: 'kb-muted' }, job.message) : null,
        job.state === 'failed' && job.error ? h(UI.ErrorBox, { error: toError(job.error) }) : null,
        job.state === 'done' || job.state === 'failed'
          ? h(
              'div',
              { className: 'kb-form-actions' },
              h(UI.Btn, { size: 'sm', kind: 'ghost', onClick: KBJobs.dismiss }, '收起')
            )
          : null
      );
    }

    var reloadModels = function () {
      setForceTick(function (n) {
        return n + 1;
      });
    };

    var body;
    if (!collectionId) {
      body = h(UI.Empty, {
        icon: 'folder',
        title: '先选择一个资料库',
        desc: '模型按资料库保存；先在「资料库」区块新建或打开一个资料库。'
      });
    } else if (models.loading && !models.data) {
      body = h(UI.Loading, { text: '读取模型列表…' });
    } else if (models.error) {
      body = h(
        'div',
        { className: 'kb-stack' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(UI.Tag, { kind: 'warn' }, '未配置'),
          h(
            'span',
            { className: 'kb-muted' },
            '缺少密钥或 provider 不可用' + (models.error.code ? '（' + models.error.code + '）' : '')
          ),
          h(
            UI.Btn,
            { size: 'sm', icon: 'refresh', loading: models.loading, onClick: reloadModels },
            '重新获取'
          )
        ),
        h(
          'p',
          { className: 'kb-muted' },
          '模型列表需要可用的 API Key：请先在上方「密钥」区块保存密钥，再点「重新获取」。'
        )
      );
    } else {
      body = h(
        'div',
        { className: 'kb-stack' },
        h(
          'p',
          { className: 'kb-muted' },
          '当前资料库：' +
            (collection.name || collectionId) +
            (currentEmb
              ? ' · 已保存模型 ' + currentEmb + (currentDim ? '（' + currentDim + ' 维）' : '')
              : ' · 尚未保存模型')
        ),
        h(
          'div',
          { className: 'kb-model-block' },
          h('div', { className: 'kb-model-label' }, '向量模型（Embedding）'),
          h(
            UI.Field,
            {
              label: '模型',
              hint:
                data.source === 'provider'
                  ? '列表来自硅基流动 /v1/models。'
                  : '列表为 daemon 内置默认值（未能从 provider 拉取）。'
            },
            h(
              'div',
              { className: 'kb-row kb-row-gap kb-row-wrap' },
              h(
                'div',
                { className: 'kb-model-select' },
                h(UI.Select, {
                  value: embValue,
                  placeholder: '选择向量模型',
                  options: modelOptions(embIds, currentEmb),
                  onChange: function (v) {
                    setEmbSel(v);
                    setProbe(null);
                    setProbeErr(null);
                  }
                })
              ),
              h(
                UI.Btn,
                {
                  size: 'sm',
                  icon: 'check',
                  loading: probeBusy,
                  disabled: !embValue || probeBusy,
                  onClick: runProbe
                },
                '测一下'
              )
            )
          ),
          probeBody
        ),
        h(
          'div',
          { className: 'kb-model-block' },
          h('div', { className: 'kb-model-label' }, '重排模型（Rerank）'),
          h(
            UI.Field,
            { label: '模型', hint: '重排失败会自动退回 RRF 排序，不影响检索可用性。' },
            h(UI.Select, {
              value: rerValue,
              placeholder: '选择重排模型',
              options: modelOptions(rerIds, currentRer),
              onChange: function (v) {
                setRerSel(v);
                setProbe(null);
              }
            })
          ),
          h(
            'label',
            { className: 'kb-switch-row' },
            h(UI.Switch, {
              checked: rerEnabled,
              onChange: function (v) {
                setRerOn(v);
                setProbe(null);
              }
            }),
            h('span', null, '启用重排'),
            h('span', { className: 'kb-muted' }, '关闭后只做向量 + 关键词检索。')
          )
        ),
        h(
          'div',
          { className: 'kb-form-actions' },
          h(
            UI.Btn,
            { size: 'sm', icon: 'refresh', loading: models.loading, onClick: reloadModels },
            '重新获取模型列表'
          ),
          h(
            UI.Btn,
            {
              kind: 'primary',
              loading: saveBusy,
              disabled: !embValue || saveBusy || !props.daemonReady,
              title: props.daemonReady ? '探测维度后保存到当前资料库' : '服务未就绪',
              onClick: saveModels
            },
            '保存模型设置'
          )
        ),
        saveErr ? h(UI.ErrorBox, { error: toError(saveErr), onRetry: saveModels }) : null,
        rebuildBody,
        vectorBody,
        jobBody,
        jobErr
          ? h(UI.ErrorBox, {
              error: jobErr,
              onRetry: function () {
                setJobErr(null);
              }
            })
          : null
      );
    }

    return h(
      UI.Card,
      { title: '模型', desc: '每个资料库可以用不同的向量模型；换模型后需要重建索引' },
      body
    );
  }

  // ---------- 设置 · 维护 ----------

  // 字节数给人看：KB/MB 两位有效数字，够判断「谁占地方」。
  function fmtBytes(value) {
    var v = Number(value) || 0;
    if (v < 1024) return v + ' B';
    var units = ['KB', 'MB', 'GB', 'TB'];
    var i = -1;
    while (v >= 1024 && i < units.length - 1) {
      v = v / 1024;
      i += 1;
    }
    return (v >= 100 || i < 1 ? Math.round(v) : v.toFixed(1)) + ' ' + units[i];
  }

  // 存储：谁在占空间、能清掉多少。删除资料本身是就地永久删除，这里只清缓存与旧回收站。
  function StorageSection(props) {
    var UI = KBUI;
    var storage = useFetch(
      function () {
        if (!props.daemonReady) return null;
        return KBApi.req(
          'GET',
          '/storage' + (props.store ? KBApi.qs({ store: props.store }) : '')
        );
      },
      [props.store, props.refreshTick, props.daemonReady]
    );
    var busyHook = React.useState(null);
    var busy = busyHook[0];
    var setBusy = busyHook[1];
    var errHook = React.useState(null);
    var err = errHook[0];
    var setErr = errHook[1];
    var confirmHook = React.useState(null);
    var confirm = confirmHook[0];
    var setConfirm = confirmHook[1];

    var usage = storage.data || null;

    function prune(emptyTrash) {
      setConfirm(null);
      setBusy(emptyTrash ? 'empty' : 'prune');
      setErr(null);
      var body = {};
      if (props.store) body.store = props.store;
      if (emptyTrash) body.empty_trash = true;
      KBApi.req('POST', '/storage/prune', body).then(
        function (res) {
          setBusy(null);
          var freed = (res && res.freed_bytes) || 0;
          if (freed > 0) {
            UI.notify(
              'ok',
              tmpl(t('storage.freed', '已释放 {size}'), { size: fmtBytes(freed) })
            );
          } else {
            UI.notify('warn', t('storage.nothing', '没有可清理的空间'));
          }
          storage.reload();
          if (props.onRefresh) props.onRefresh();
        },
        function (e) {
          setBusy(null);
          setErr(e);
          UI.notify('err', errText(e));
        }
      );
    }

    var rows = usage
      ? [
          ['originals', t('storage.originals', 'PDF 原件')],
          ['sources', t('storage.sources', '正文')],
          ['notes', t('storage.notes', '笔记')],
          ['catalogue', t('storage.catalogue', 'catalogue 目录')],
          ['index', t('storage.index', '索引与向量')],
          ['ocr', t('storage.ocr', 'OCR 中间产物')],
          ['trash', t('storage.trash', '旧回收站（遗留）')]
        ].map(function (row) {
          return [row[1], fmtBytes(usage[row[0]])];
        })
      : [];

    var body = null;
    if (!props.daemonReady) {
      body = h('p', { className: 'kb-muted' }, t('state.daemonDown', '知识管家服务未就绪'));
    } else if (storage.error) {
      body = h(
        'div',
        { className: 'kb-stack' },
        h(UI.ErrorBox, { error: toError(storage.error), onRetry: storage.reload }),
        err ? h(UI.ErrorBox, { error: toError(err) }) : null
      );
    } else if (!usage) {
      body = h(UI.Loading, null);
    } else {
      body = h(
        'div',
        { className: 'kb-stack' },
        h(UI.KV, {
          items: [
            [t('storage.total', '合计'), h('strong', null, fmtBytes(usage.total))]
          ].concat(rows)
        }),
        err ? h(UI.ErrorBox, { error: toError(err) }) : null,
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(
            UI.Btn,
            {
              kind: 'primary',
              icon: 'trash',
              loading: busy === 'prune',
              disabled: !props.daemonReady || busy !== null,
              title: t('storage.pruneHint', '清 14 天前的旧回收站条目、嵌入缓存、OCR 页图；PDF 原件与正文不会被动。'),
              onClick: function () {
                setConfirm('prune');
              }
            },
            t('storage.prune', '清理可回收空间')
          ),
          h(
            UI.Btn,
            {
              kind: 'ghost',
              icon: 'trash',
              loading: busy === 'empty',
              disabled: !props.daemonReady || busy !== null || !usage.trash,
              title: t('storage.emptyTrashHint', '旧版本删除留下的文件会被永久删除，无法恢复。'),
              onClick: function () {
                setConfirm('empty');
              }
            },
            t('storage.emptyTrash', '清空旧回收站')
          ),
          h(
            UI.Btn,
            {
              icon: 'refresh',
              loading: storage.loading,
              onClick: function () {
                storage.reload();
              }
            },
            t('storage.refresh', '刷新用量')
          )
        )
      );
    }

    return h(
      'div',
      { className: 'kb-stack' },
      h(
        UI.Card,
        {
          title: t('storage.title', '存储与回收站'),
          desc: t('storage.desc', '回收站里的书 14 天后才会被自动清理；想立刻腾出空间就手动清空。')
        },
        body
      ),
      confirm === 'prune'
        ? h(UI.Confirm, {
            title: t('storage.confirmPrune', '清理可回收空间'),
            desc: t('storage.confirmPruneDesc', '会删除 14 天前的回收站条目、嵌入缓存与 OCR 页图；PDF 原件与正文不受影响。'),
            okText: t('storage.prune', '清理可回收空间'),
            loading: busy === 'prune',
            onCancel: function () {
              setConfirm(null);
            },
            onOk: function () {
              prune(false);
            }
          })
        : null,
      confirm === 'empty'
        ? h(UI.Confirm, {
            title: t('storage.confirmEmpty', '清空回收站'),
            desc: t('storage.confirmEmptyDesc', '回收站里的文件会被永久删除，之后无法恢复。'),
            okText: t('storage.emptyTrash', '清空回收站'),
            danger: true,
            loading: busy === 'empty',
            onCancel: function () {
              setConfirm(null);
            },
            onOk: function () {
              prune(true);
            }
          })
        : null
    );
  }

  function MaintenanceSection(props) {
    var UI = KBUI;
    // 与「模型」区块共用同一条任务：谁都能看到进度，切走再回来也还在。
    var tracked = useJobState();
    var job = tracked.job;
    var jobErrHook = React.useState(null);
    var jobErr = jobErrHook[0];
    var setJobErr = jobErrHook[1];
    var jobLabel = tracked.label;
    var confirmHook = React.useState(null);
    var confirmScope = confirmHook[0];
    var setConfirmScope = confirmHook[1];
    var busyHook = React.useState(null);
    var busy = busyHook[0];
    var setBusy = busyHook[1];
    var errHook = React.useState(null);
    var err = errHook[0];
    var setErr = errHook[1];

    // 从别的视图回来时，把还在跑的任务接上。
    React.useEffect(function () {
      KBJobs.restore({ store: props.store });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.store]);

    async function startReindex(scope, mode) {
      setBusy(scope);
      setErr(null);
      setJobErr(null);
      var runMode = mode === 'vectors' ? 'vectors' : 'full';
      try {
        var body = { mode: runMode };
        if (props.store) body.store = props.store;
        if (scope === 'collection' && props.collection) body.collection = props.collection;
        var data = await KBApi.req('POST', '/admin/reindex', body);
        if (!data || !data.job_id) throw new Error('服务端没有返回任务编号');
        KBJobs.start(data.job_id, runMode === 'vectors' ? '补算向量' : '重建索引');
        setConfirmScope(null);
      } catch (e) {
        setConfirmScope(null);
        setErr(e);
        UI.notify('err', errText(e));
      } finally {
        setBusy(null);
      }
    }

    async function reloadStores() {
      setBusy('reload');
      setErr(null);
      try {
        await KBApi.req('POST', '/admin/reload', {});
        // P2-02：目录重建后 pdfinfo 缓存（页数 / 书页→PDF 映射 / page_offset）
        // 全部作废，否则阅读器还按旧映射跳页。
        try {
          if (typeof KBReader !== 'undefined' && KBReader && typeof KBReader.invalidate === 'function') {
            KBReader.invalidate();
          }
        } catch (e) {
          /* 阅读器未安装时忽略 */
        }
        UI.notify('ok', '仓库登记已重新加载');
        if (props.onRefresh) props.onRefresh();
      } catch (e) {
        setErr(e);
        UI.notify('err', errText(e));
      } finally {
        setBusy(null);
      }
    }

    var collectionName =
      props.currentCollection && props.currentCollection.name
        ? props.currentCollection.name
        : props.collection || '当前 collection';
    var storeName =
      props.currentStore && (props.currentStore.name || props.currentStore.store_id)
        ? props.currentStore.name || props.currentStore.store_id
        : props.store || '当前仓库';

    var jobBody = null;
    if (job) {
      var pct =
        job.total > 0
          ? Math.min(100, Math.max(0, Math.round(((job.progress || 0) / job.total) * 100)))
          : job.state === 'done'
            ? 100
            : 0;
      var stateText =
        job.state === 'done'
          ? '已完成'
          : job.state === 'failed'
            ? '失败'
            : job.state === 'running'
              ? '进行中'
              : '排队中';
      jobBody = h(
        'div',
        { className: 'kb-job' },
        h(
          'div',
          { className: 'kb-row kb-row-between' },
          h('span', { className: 'kb-job-state' }, jobLabel + ' · ' + stateText),
          h(
            'span',
            { className: 'kb-muted' },
            job.total > 0
              ? (job.progress || 0) + ' / ' + job.total
              : job.progress
                ? String(job.progress) + ' 项'
                : ''
          )
        ),
        h(
          'div',
          { className: 'kb-progress' },
          h('div', {
            className: cx('kb-progress-bar', job.state === 'failed' && 'kb-progress-bar-err'),
            style: { width: pct + '%' }
          })
        ),
        job.message ? h('div', { className: 'kb-muted' }, job.message) : null,
        job.state === 'failed' && job.error ? h(UI.ErrorBox, { error: toError(job.error) }) : null
      );
    }

    var indexRows = (props.collections || []).map(function (c) {
      var im = indexMeta(c.index_status);
      var vm = vectorMeta(c);
      return h(
        'div',
        { className: 'kb-index-row', key: c.collection_id },
        h(
          'div',
          { className: 'kb-index-main' },
          h(
            'div',
            { className: 'kb-row kb-row-wrap kb-row-gap' },
            h('span', { className: 'kb-coll-name' }, c.name || c.collection_id),
            h(UI.StatusDot, { state: im.dot }, im.text),
            c.embedding && c.embedding.model
              ? h(UI.Tag, null, c.embedding.model + (c.embedding.dim ? ' · ' + c.embedding.dim + ' 维' : ''))
              : null
          ),
          h(
            'div',
            { className: 'kb-coll-meta' },
            vm
              ? h(
                  'span',
                  { className: cx('kb-vector-meta', vm.needs && 'kb-vector-meta-warn') },
                  vm.text
                )
              : null,
            h(
              'span',
              null,
              c.last_indexed_at ? '上次索引 ' + UI.fmtTime(c.last_indexed_at) : '尚未索引'
            )
          )
        ),
        h(
          'div',
          { className: 'kb-index-actions' },
          vm && vm.needs
            ? h(
                UI.Btn,
                {
                  size: 'sm',
                  kind: 'primary',
                  icon: 'refresh',
                  disabled: !props.daemonReady || busy !== null || props.hasKey === false,
                  title:
                    props.hasKey === false
                      ? '先配置密钥'
                      : props.daemonReady
                        ? '只补算缺失向量：不重新切块、不重读 PDF，速度快'
                        : '服务未就绪',
                  onClick: function () {
                    setConfirmScope({
                      scope: 'collection',
                      mode: 'vectors',
                      collectionId: c.collection_id,
                      collectionName: c.name
                    });
                  }
                },
                '补算向量'
              )
            : null,
          h(
            UI.Btn,
            {
              size: 'sm',
              disabled: !props.daemonReady || busy !== null,
              title: props.daemonReady ? '重新切块并重算：换 embedding 模型后使用' : '服务未就绪',
              onClick: function () {
                setConfirmScope({
                  scope: 'collection',
                  mode: 'full',
                  collectionId: c.collection_id,
                  collectionName: c.name
                });
              }
            },
            '重建'
          )
        )
      );
    });

    return h(
      UI.Card,
      { title: '维护', desc: '索引重建会消耗 embedding 配额；重建期间检索可能降级。' },
      h(
        'div',
        { className: 'kb-stack' },
        h('div', { className: 'kb-model-label' }, '当前仓库的索引状态'),
        indexRows.length
          ? h('div', { className: 'kb-index-list' }, indexRows)
          : h('p', { className: 'kb-muted' }, '还没有 collection，先创建仓库与 collection。'),
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h(
            UI.Btn,
            {
              kind: 'primary',
              icon: 'refresh',
              disabled: !props.daemonReady || !props.collection || busy !== null,
              title: props.daemonReady ? '重新切块并重算当前 collection 的索引' : '服务未就绪',
              onClick: function () {
                setConfirmScope({
                  scope: 'collection',
                  mode: 'full',
                  collectionId: props.collection,
                  collectionName: collectionName
                });
              }
            },
            '重建当前 collection'
          ),
          h(
            UI.Btn,
            {
              icon: 'refresh',
              disabled: !props.daemonReady || !props.store || busy !== null,
              onClick: function () {
                setConfirmScope({ scope: 'store', mode: 'full', collectionName: null });
              }
            },
            '重建整个仓库'
          ),
          h(
            UI.Btn,
            { icon: 'refresh', loading: busy === 'reload', onClick: reloadStores },
            '重新加载仓库登记'
          )
        ),
        err ? h(UI.ErrorBox, { error: err }) : null,
        jobBody,
        jobErr ? h(UI.ErrorBox, { error: jobErr, onRetry: function () { setJobErr(null); } }) : null,
        confirmScope
          ? h(UI.Confirm, {
              title:
                confirmScope.scope === 'store'
                  ? '重建整个仓库的索引'
                  : confirmScope.mode === 'vectors'
                    ? '补算缺失向量'
                    : '重建 collection 索引',
              desc:
                confirmScope.scope === 'store'
                  ? '将为仓库「' + storeName + '」内所有 collection 重新切块并重算向量索引，耗时会随资料量增长；期间检索可能降级。'
                  : confirmScope.mode === 'vectors'
                    ? '只为「' + confirmScope.collectionName + '」中缺少向量的文档补算向量：不重新切块、不重读 PDF，速度快；需要可用的 API Key。'
                    : '将为「' + confirmScope.collectionName + '」重新切块并重算向量索引（换 embedding 模型时用）；期间该 collection 的检索可能降级。',
              okText: confirmScope.mode === 'vectors' ? '开始补算' : '开始重建',
              cancelText: '取消',
              loading: busy !== null,
              onOk: function () {
                startReindex(
                  confirmScope.scope === 'store' ? 'store' : 'collection',
                  confirmScope.mode === 'vectors' ? 'vectors' : 'full'
                );
              },
              onCancel: function () {
                if (busy === null) setConfirmScope(null);
              }
            })
          : null
      )
    );
  }

  // ---------- 设置 ----------

  function SettingsScreen(props) {
    return h(
      'div',
      { className: 'kb-screen' },
      h(
        'div',
        { className: 'kb-screen-head' },
        h(
          'div',
          null,
          h('h2', { className: 'kb-screen-title' }, t('settings.title', '设置')),
          h('p', { className: 'kb-screen-sub' }, t('settings.subtitle', '仓库、资料库、密钥、模型与索引维护'))
        )
      ),
      h(StoresSection, props),
      h(CollectionsSection, props),
      h(CredentialSection, props),
      h(McpSection, props),
      h(ModelsSection, props),
      h(AgentSection, props),
      h(MaintenanceSection, props),
      h(StorageSection, props)
    );
  }

  // ---------- MCP 工具源状态（P1-R2） ----------
  //
  // MCP server 由 DSH 按 cordis.patch.yml 启动，插件自己起不了也杀不掉，
  // 所以这里只展示 Host 能诚实报告的就绪信息（脚本/Python 是否在位、
  // /ping 的 python_error），并给出修复顺序。不要写成「MCP 已连接」。
  function McpSection(props) {
    var UI = KBUI;
    var ping = useFetch(function () {
      return KBApi.req('GET', '/ping');
    }, [props.refreshTick]);
    var data = ping.data || {};
    var mcp = data.mcp || null;
    var pythonError = data.python_error || null;
    var ready = !!(mcp && mcp.ready) && !pythonError;

    var facts = [];
    if (mcp && mcp.script) {
      facts.push(tmpl(t('settings.mcp.script', '服务脚本：{path}'), { path: mcp.script }));
    }
    if (mcp && mcp.python) {
      facts.push(tmpl(t('settings.mcp.python', 'Python：{path}'), { path: mcp.python }));
    }

    var problems = [];
    if (pythonError) problems.push(String(pythonError));
    if (mcp && mcp.error) problems.push(String(mcp.error));

    return h(
      UI.Section,
      {
        title: t('settings.mcp.title', 'MCP 工具源'),
        desc: t('settings.mcp.tools', 'agent 侧工具名形如 mcp__kb__kb_search。')
      },
      h(
        'div',
        { className: 'kb-row kb-row-between' },
        h(
          'span',
          { className: 'kb-row' },
          h(UI.StatusDot, { state: ready ? 'ready' : 'down' }),
          h(
            'span',
            { style: { marginLeft: 8 } },
            ready ? t('settings.mcp.ok', '配置就绪') : t('settings.mcp.warn', '未就绪')
          )
        ),
        h(
          UI.Btn,
          { size: 'sm', icon: 'refresh', onClick: function () { ping.reload(); } },
          t('settings.mcp.recheck', '重新检查')
        )
      ),
      facts.length
        ? h(
            'div',
            { className: 'kb-muted', style: { marginTop: 8 } },
            facts.map(function (line, i) {
              return h('div', { key: 'mcp-fact-' + i }, line);
            })
          )
        : null,
      problems.length
        ? h(
            'div',
            { className: 'kb-error', role: 'alert', style: { marginTop: 8 } },
            h(UI.Icon, { name: 'warn', size: 15 }),
            h(
              'div',
              { className: 'kb-error-body' },
              problems.map(function (line, i) {
                return h('div', { key: 'mcp-problem-' + i, className: 'kb-error-msg' }, line);
              })
            )
          )
        : null,
      h(
        'p',
        { className: 'kb-muted', style: { marginTop: 8 } },
        t(
          'settings.mcp.hint',
          'MCP 由 DSH 按 cordis.patch.yml 启动。缺 kb_* 工具时：npm run setup 建 venv → npm run paths 写本机路径 → npm run paths:check 确认无旧路径 → 重启 DSH。'
        )
      )
    );
  }

  // ---------- Agent 集成（全局开关） ----------
  //
  // 关掉 = 所有会话都不再挂知识库提示与工具；开着 = 每个新建/既有会话
  // 都带「先查库」的意识。这是全局设置：DSH 的系统提示段没法按会话卸载，
  // 所以这里不做单会话开关（要关就整体关掉）。
  function AgentSection(props) {
    var UI = KBUI;
    var fetched = useFetch(
      function () {
        return KBApi.req('GET', '/settings');
      },
      [props.refreshTick]
    );
    var data = fetched.data || {};
    var busyHook = React.useState(null);
    var busy = busyHook[0];
    var setBusy = busyHook[1];

    function save(patch) {
      setBusy(Object.keys(patch)[0]);
      KBApi.req('POST', '/settings', patch)
        .then(function () {
          UI.notify('ok', t('agent.settings.saved', '已保存'));
          fetched.reload();
        })
        .catch(function (err) {
          UI.notify(
            'err',
            err && err.message ? err.message : t('agent.settings.saveFailed', '保存失败')
          );
        })
        .then(function () {
          setBusy(null);
        });
    }

    // P1-H6：这些行以前写死中文，切到 en 还是中文；现在统一走 t()。
    // agentAutoAttach 是三个对话入口的总开关（46-agent.js 的 sync() 会读它）。
    var rows = [
      {
        key: 'agentAutoAttach',
        label: t('agent.settings.autoAttach', '自动挂载对话入口'),
        hint: t(
          'agent.settings.autoAttachHint',
          '总开关：关掉后输入框状态条、回答后的「存笔记」按钮、轮末提示都不再挂载。'
        )
      },
      {
        key: 'agentTools',
        label: t('agent.tools.label', '把知识库挂给每个 agent'),
        hint: t(
          'agent.tools.hint',
          '开启后，所有会话可调用 kb_search / kb_get / kb_jump / kb_note_save / kb_note_append / kb_note_patch 六个工具；笔记工具只生成草稿。'
        )
      },
      {
        key: 'agentPrompt',
        label: t('agent.prompt.label', '在系统提示里提醒「先查库再回答」'),
        hint: t(
          'agent.prompt.hint',
          '让 agent 在涉及书目、术语、谱例、页码的问题上先检索，而不是凭记忆作答。'
        )
      },
      {
        key: 'noteSuggest',
        label: t('agent.noteSuggest.label', '允许 agent 提议保存笔记草稿'),
        hint: t(
          'agent.noteSuggest.hint',
          '讨论出结论时，agent 可以整理草稿并请你确认；只有你在 UI 点击「保存笔记」才会正式写入。'
        )
      },
      {
        key: 'dockBar',
        label: t('agent.dockBar.label', '在对话页显示状态条'),
        hint: t(
          'agent.dockBar.hint',
          '输入框上方一行：当前资料库、索引状态、学习线进度、最近笔记，以及「搜索 / 存笔记 / 面板」。'
        )
      },
      {
        key: 'saveAction',
        label: t('agent.saveAction.label', '每条回答后给「存笔记」按钮'),
        hint: t('agent.saveAction.hint', '点一下就能把这段回答整理成笔记，同一段重复点不会存第二份。')
      },
      {
        key: 'turnSuggest',
        label: t('agent.turnSuggest.label', '一轮结束时提示存笔记'),
        hint: t('agent.turnSuggest.hint', '本轮查过资料或引用了原文时，在回答下方提示「值得留成笔记吗」。')
      },
      {
        key: 'ocrAgent',
        label: t('ocr.agent.label', '自动开 OCR 阶段会话'),
        hint: t(
          'ocr.agent.hint',
          '批量 OCR 时自动创建阶段 1（调规则）与阶段 2（复核归档）两个 harness 会话；关掉则只建批次，等人手动处理。'
        )
      },
      {
        key: 'ocrAutoOpen',
        label: t('ocr.autoOpen.label', '会话建好自动切过去'),
        hint: t('ocr.autoOpen.hint', '阶段会话创建后，面板自动跳到该会话，方便看着它跑。')
      },
      {
        key: 'ocrAllowCodeEdit',
        label: t('ocr.codeEdit.label', '允许阶段 1 修改 OCR 代码'),
        hint: t(
          'ocr.codeEdit.hint',
          '只允许改 server/ocr/** 与 tests/ocr_core.py；daemon 验收门会再核一遍白名单与测试。关掉则阶段 1 只读诊断。'
        )
      },
      {
        key: 'ocrTeam',
        label: t('ocr.team.label', 'OCR 阶段会话启用 Agent Teams'),
        hint: t(
          'ocr.team.hint',
          '阶段 1/2 会话默认打开团队协作：可以把侦察、复核拆成共享任务分给子代理。阶段 2 的子代理同样没有 bash/网络；关掉则两个阶段都单会话执行。'
        )
      }
    ];

    return h(
      UI.Section,
      {
        title: t('agent.settings.title', 'Agent 集成'),
        desc: t(
          'agent.settings.desc',
          '知识管家与每个新建 agent / 对话的关系（全局设置，关掉即彻底下线）'
        )
      },
      h(
        'div',
        { className: 'kb-agent-rows' },
        rows.map(function (row) {
          return h(
            'label',
            { key: row.key, className: 'kb-switch-row' },
            h(UI.Switch, {
              checked: data[row.key] !== false,
              disabled: busy === row.key,
              onChange: function (v) {
                var patch = {};
                patch[row.key] = !!v;
                save(patch);
              }
            }),
            h('span', { className: 'kb-agent-label' }, row.label),
            h('span', { className: 'kb-muted' }, row.hint)
          );
        })
      ),
      h(
        'p',
        { className: 'kb-muted kb-agent-foot' },
        tmpl(
          t(
            'agent.settings.foot',
            '当前状态：{state}。改完立刻对新会话生效；已经在跑的会话在下一轮提示组装时生效。'
          ),
          {
            state:
              data.agentTools === false
                ? t('agent.settings.off', '已关闭，agent 完全看不到知识库')
                : t('agent.settings.on', '已开启，新会话自动带上知识库能力')
          }
        )
      )
    );
  }

  // ---------- 搜索（KBViews.Search 缺失时的降级实现） ----------

  function SearchFallback(props) {
    var UI = KBUI;
    var inputRef = React.useRef(null);
    var queryHook = React.useState('');
    var query = queryHook[0];
    var setQuery = queryHook[1];
    var debouncedHook = React.useState('');
    var debounced = debouncedHook[0];
    var setDebounced = debouncedHook[1];

    React.useEffect(function () {
      if (!props.autoFocus) return;
      var node = inputRef.current;
      if (node && typeof node.focus === 'function') node.focus();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [props.focusToken, props.autoFocus]);

    React.useEffect(function () {
      var timer = setTimeout(function () {
        setDebounced(query.trim());
      }, 260);
      return function () {
        clearTimeout(timer);
      };
    }, [query]);

    var results = useFetch(
      function () {
        if (!props.collection || !debounced) return Promise.resolve(null);
        return KBApi.req(
          'GET',
          '/collections/' + encodeURIComponent(props.collection) + '/search' +
            KBApi.qs({ store: props.store || undefined, q: debounced, k: 8 })
        );
      },
      [props.store, props.collection, debounced]
    );

    var data = results.data;
    var body;
    if (!props.collection) {
      body = h(UI.Empty, {
        icon: 'search',
        title: '先选择一个 collection',
        desc: '搜索只在当前 collection 内进行。',
        action: h(UI.Btn, { onClick: function () { props.onNavigate('settings'); } }, '去设置')
      });
    } else if (!debounced) {
      body = h(
        'p',
        { className: 'kb-muted' },
        '输入关键词开始搜索；结果会带上资料/笔记标识与 citation。'
      );
    } else if (results.loading && !data) {
      body = h(UI.Loading, { text: '搜索中…' });
    } else if (results.error) {
      body = h(UI.ErrorBox, { error: results.error, onRetry: results.reload });
    } else if (!data || !data.results || !data.results.length) {
      body = h(UI.Empty, {
        icon: 'search',
        title: '未命中',
        desc: '库里没有足够相关的内容，不要编造。可以换个关键词，或先导入资料。'
      });
    } else {
      var degraded = data.degraded || [];
      body = h(
        'div',
        { className: 'kb-stack' },
        h(
          'div',
          { className: 'kb-row kb-row-wrap kb-row-gap' },
          h('span', { className: 'kb-muted' }, data.results.length + ' 条结果'),
          typeof data.elapsed_ms === 'number'
            ? h('span', { className: 'kb-muted' }, data.elapsed_ms + ' ms')
            : null,
          degraded.map(function (code, idx) {
            if (code === 'no_match') return null;
            return h(UI.Tag, { kind: 'warn', key: 'deg-' + idx }, DEGRADED_LABEL[code] || String(code));
          })
        ),
        h(
          'div',
          { className: 'kb-stack' },
          data.results.map(function (r, idx) {
            var kind = r.kind === 'note' ? 'note' : 'source';
            return h(
              'div',
              { className: 'kb-search-result', key: (r.doc_id || r.slug || 'r') + '-' + idx },
              h(
                'div',
                { className: 'kb-row kb-row-wrap kb-row-gap' },
                h(UI.Tag, { kind: kind === 'note' ? 'brand' : null }, kind === 'note' ? '笔记' : '资料'),
                h('span', { className: 'kb-result-title' }, r.title || r.slug || '未命名'),
                typeof r.score === 'number'
                  ? h('span', { className: 'kb-muted' }, '得分 ' + r.score.toFixed(3))
                  : null,
                r.page ? h('span', { className: 'kb-muted' }, 'p.' + r.page) : null
              ),
              r.heading ? h('div', { className: 'kb-muted' }, r.heading) : null,
              r.snippet ? h('div', { className: 'kb-snippet' }, r.snippet) : null,
              r.citation ? h('div', null, h('code', { className: 'kb-code' }, r.citation)) : null
            );
          })
        )
      );
    }

    return h(
      'div',
      { className: 'kb-screen' },
      h(
        'div',
        { className: 'kb-screen-head' },
        h(
          'div',
          null,
          h('h2', { className: 'kb-screen-title' }, '搜索'),
          h('p', { className: 'kb-screen-sub' }, '在当前 collection 内检索资料与笔记')
        ),
        h(UI.Btn, { size: 'sm', onClick: function () { props.onNavigate('overview'); } }, '返回概览')
      ),
      h(
        UI.Card,
        null,
        h(
          'div',
          { className: 'kb-search-box' },
          h('span', { className: 'kb-search-icon' }, h(UI.Icon, { name: 'search', size: 15 })),
          h('input', {
            ref: inputRef,
            className: 'kb-input kb-search-input',
            value: query,
            placeholder: '输入关键词，回车立即搜索（⌘K / Ctrl+K 打开）',
            autoComplete: 'off',
            spellCheck: false,
            onChange: function (ev) { setQuery(ev.target.value); },
            onKeyDown: function (ev) {
              if (ev.key === 'Enter') {
                setDebounced(query.trim());
              }
            }
          })
        )
      ),
      h(UI.Card, null, body)
    );
  }

  function SearchScreen(props) {
    var Comp = viewComponent('Search');
    if (Comp) return h(Comp, props);
    return h(SearchFallback, props);
  }

  // ---------- 外壳 ----------

  function App(rawProps) {
    var UI = KBUI;
    var props = rawProps || {};

    React.useEffect(function () {
      if (UI && typeof UI.ensureStyles === 'function') UI.ensureStyles();
    }, []);

    // OCR 批次：面板常驻订阅，会话建好后即使不在「资料」页也能自动切过去。
    // （注意别写 KBData —— 那个名字从没定义过，typeof 一定是 undefined，订阅会静默失效。）
    React.useEffect(function () {
      if (typeof KBViews === 'undefined' || !KBViews.OcrBatches) return undefined;
      KBViews.OcrBatches.setHost(props.host);
      return KBViews.OcrBatches.subscribe(function () {});
    }, [props.host]);

    var routeHook = React.useState('overview');
    var route = routeHook[0];
    var setRoute = routeHook[1];

    // 后台批量 OCR 跑的时候顶栏常驻一个进度入口：不管在资料页还是笔记页都看得见。
    var batchHook = KBViews.useOcrBatches();
    // 待处理徽标：数量取自 /ocr/batches?all=1 的 pending_count；订阅常驻，
    // 切到别的页也知道「还有几本书等人给结论」。
    var pendingHook =
      typeof KBViews.usePending === 'function' ? KBViews.usePending() : null;
    var pendingCount = pendingHook ? Number(pendingHook.pending_count) || 0 : 0;
    var activeBatch = null;
    for (var bi = 0; bi < batchHook.length; bi += 1) {
      if (batchHook[bi].state === 'stage1' || batchHook[bi].state === 'running' || batchHook[bi].state === 'stage2') {
        activeBatch = batchHook[bi];
        break;
      }
    }

    var storeHook = React.useState(null);
    var selectedStoreId = storeHook[0];
    var setSelectedStoreId = storeHook[1];

    var collHook = React.useState(null);
    var selectedCollectionId = collHook[0];
    var setSelectedCollectionId = collHook[1];

    var tickHook = React.useState(0);
    var refreshTick = tickHook[0];
    var setTick = tickHook[1];

    var collapseHook = React.useState(false);
    var navCollapsed = collapseHook[0];
    var setNavCollapsed = collapseHook[1];

    // 窄屏（<900px）下导航默认收成图标条，点按钮以抽屉形式展开；与桌面折叠状态互不影响。
    var drawerHook = React.useState(false);
    var navDrawer = drawerHook[0];
    var setNavDrawer = drawerHook[1];

    var focusHook = React.useState(0);
    var focusToken = focusHook[0];
    var setFocusToken = focusHook[1];

    // 对话页的「搜索」按钮靠 requestRoute 把面板切到搜索页；按钮可能先于挂载被点，
    // 所以挂载时既取一次 pending，也订阅之后的新请求。
    React.useEffect(function () {
      function applyRoute(name) {
        if (!name) return;
        // 从对话页点「搜索」是把人送到搜索框：顺带把焦点令牌加一（SearchScreen 自己聚焦）。
        if (name === 'search') {
          setFocusToken(function (n) {
            return n + 1;
          });
        }
        setRoute(String(name));
      }
      var pending = consumeRoute();
      if (pending) applyRoute(pending);
      return onRouteRequest(applyRoute);
    }, []);

    // 顶部下拉选中「＋ 新建资料库…」时累加；设置页消费后清零，避免再次进入设置时重复展开。
    var createTokenHook = React.useState(0);
    var collectionCreateToken = createTokenHook[0];
    var setCollectionCreateToken = createTokenHook[1];

    var refresh = React.useCallback(function () {
      setTick(function (n) {
        return n + 1;
      });
    }, []);

    // 索引任务完成时统一刷新一次：不管当时停在哪个视图，数据都跟着更新。
    React.useEffect(function () {
      KBJobs.setDoneHandler(refresh);
      return function () {
        KBJobs.setDoneHandler(null);
      };
    }, [refresh]);

    var selectStore = React.useCallback(function (id) {
      setSelectedStoreId(id);
      setSelectedCollectionId(null);
    }, []);

    var health = useFetch(function () {
      return KBApi.req('GET', '/health');
    }, [refreshTick]);

    var storesRes = useFetch(function () {
      return KBApi.req('GET', '/stores');
    }, [refreshTick]);

    var healthData = health.data || {};
    var daemonState = health.error
      ? 'down'
      : healthData.daemon_state || (health.loading ? 'starting' : 'down');
    var daemonReady = daemonState === 'ready' || daemonState === 'degraded';
    var hasKey = typeof healthData.has_key === 'boolean' ? healthData.has_key : null;

    var stores = (storesRes.data && storesRes.data.stores) || [];
    var currentStore = findById(stores, selectedStoreId);
    if (!currentStore) {
      for (var si = 0; si < stores.length; si += 1) {
        if (stores[si] && stores[si].is_default) {
          currentStore = stores[si];
          break;
        }
      }
    }
    if (!currentStore) currentStore = stores[0] || null;
    var storeId = currentStore ? currentStore.store_id : null;

    var collRes = useFetch(function () {
      if (!storeId) return Promise.resolve({ collections: [] });
      return KBApi.req('GET', '/stores/' + encodeURIComponent(storeId) + '/collections');
    }, [storeId, refreshTick]);

    var collections = (collRes.data && collRes.data.collections) || [];
    var currentCollection = findCollection(collections, selectedCollectionId) || collections[0] || null;
    var collectionId = currentCollection ? currentCollection.collection_id : null;

    // 引用即入口：正文里任何 `[[C011#p49]]` 渲染出的 .kb-cite，点一下就在
    // 内嵌阅读器里打开对应 PDF 页（没有 PDF 时退回按页预览弹层）。
    // 用捕获阶段拦下来，免得各视图自己的点击逻辑再弹一次。
    // 注意：必须放在 collectionId 解析之后，否则 useEffect 的依赖在首帧
    // 读到的是 undefined，之后也不会重新绑定（var 提升的经典坑）。
    React.useEffect(function () {
      // 按 slug 找 doc → 交给阅读器；找不到就说清楚，别静默。
      function openCitationDoc(slug, page, heading) {
        var query =
          '/collections/' +
          encodeURIComponent(collectionId || '') +
          '/docs' +
          (selectedStoreId ? '?store=' + encodeURIComponent(selectedStoreId) : '');
        KBApi.req('GET', query)
          .then(function (data) {
            var docs = (data && data.docs) || [];
            var doc = null;
            var wanted = String(slug || '').toLowerCase();
            // 精确命中优先，其次大小写不敏感、再退到前缀匹配（老笔记里写的是
            // 缩写或大小写不一致时也能打开，而不是直接说"不在资料库"）。
            for (var i = 0; i < docs.length; i += 1) {
              if (docs[i].slug === slug) {
                doc = docs[i];
                break;
              }
            }
            if (!doc && wanted) {
              for (var j = 0; j < docs.length; j += 1) {
                if (String(docs[j].slug || '').toLowerCase() === wanted) {
                  doc = docs[j];
                  break;
                }
              }
            }
            if (!doc && wanted) {
              for (var k = 0; k < docs.length; k += 1) {
                if (String(docs[k].slug || '').toLowerCase().indexOf(wanted) === 0) {
                  doc = docs[k];
                  break;
                }
              }
            }
            if (!doc) {
              KBUI.notify('err', '引用指向的资料 ' + slug + ' 不在当前资料库');
              return;
            }
            // 页码优先；只给了 heading 就从头开始（阅读器里能自己翻）。
            var target = page > 0 ? page : 1;
            KBReader.open({
              docId: doc.doc_id,
              page: target,
              pages: doc.pages || 0,
              title: doc.title || doc.slug || slug
            });
          })
          .catch(function (err) {
            KBUI.notify('err', (err && err.message) || '打开引用失败');
          });
      }

      function citationNode(target) {
        var node = target;
        var depth = 0;
        while (node && node !== document.body && depth < 8) {
          if (node.tagName === 'A' && node.classList && node.classList.contains('kb-cite')) return node;
          node = node.parentNode;
          depth += 1;
        }
        return null;
      }

      function onClick(event) {
        var node = citationNode(event.target);
        if (!node || typeof KBReader === 'undefined' || !KBReader || !KBReader.open) return;
        var cite = node.getAttribute('data-cite') || '';
        var slug = cite;
        var page = 0;
        var heading = '';
        var hash = cite.indexOf('#');
        if (hash >= 0) {
          slug = cite.slice(0, hash);
          var rest = cite.slice(hash + 1);
          var match = /^p\.?(\d+)/.exec(rest);
          if (match) page = parseInt(match[1], 10) || 0;
          else heading = rest;
        }
        if (!slug) return;
        event.preventDefault();
        event.stopPropagation();
        openCitationDoc(slug, page, heading);
      }

      document.addEventListener('click', onClick, true);
      return function () {
        document.removeEventListener('click', onClick, true);
      };
    }, [collectionId, selectedStoreId]);

    var openSearch = React.useCallback(function () {
      setFocusToken(function (n) {
        return n + 1;
      });
      setRoute('search');
    }, []);

    var openCollection = React.useCallback(function (cid) {
      setSelectedCollectionId(cid);
      setRoute('sources');
    }, []);

    // 概览的「补算向量」提示：跳设置页并选中有待补算的资料库。
    var openCollectionSettings = React.useCallback(function (cid) {
      setSelectedCollectionId(cid);
      setRoute('settings');
    }, []);

    var selectCollection = React.useCallback(function (cid) {
      setSelectedCollectionId(cid);
    }, []);

    // 服务未就绪时自动重试（每 6 秒一次，直到 ready/degraded）
    React.useEffect(function () {
      if (daemonState === 'ready' || daemonState === 'degraded') return undefined;
      var timer = setTimeout(function () {
        health.reload();
      }, 6000);
      return function () {
        clearTimeout(timer);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [daemonState, health.loading, health.reload]);

    // ⌘K / Ctrl+K 打开搜索；Esc 从搜索返回概览
    React.useEffect(function () {
      if (typeof window === 'undefined' || !window.addEventListener) return undefined;
      function onKey(ev) {
        if ((ev.metaKey || ev.ctrlKey) && (ev.key === 'k' || ev.key === 'K')) {
          ev.preventDefault();
          openSearch();
        } else if (ev.key === 'Escape' && route === 'search') {
          setRoute('overview');
        }
      }
      window.addEventListener('keydown', onKey);
      return function () {
        window.removeEventListener('keydown', onKey);
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [route]);

    var viewProps = {
      store: storeId,
      storeId: storeId,
      store_id: storeId,
      collection: collectionId,
      collectionId: collectionId,
      collection_id: collectionId,
      storeName: currentStore ? currentStore.name : null,
      collectionName: currentCollection ? currentCollection.name : null,
      stores: stores,
      collections: collections,
      onNavigate: setRoute,
      onRefresh: refresh,
      refreshTick: refreshTick,
      autoFocus: route === 'search',
      focusToken: focusToken,
      daemonState: daemonState,
      host: props.host
    };

    var content;
    if (route === 'settings') {
      var settingsProps = {
        stores: stores,
        storesRes: storesRes,
        collections: collections,
        currentCollection: currentCollection,
        currentStore: currentStore,
        store: storeId,
        collection: collectionId,
        daemonState: daemonState,
        daemonReady: daemonReady,
        hasKey: hasKey,
        onRefresh: refresh,
        refreshTick: refreshTick,
        onSelectStore: selectStore,
        onSelectCollection: selectCollection,
        onNavigate: setRoute,
        onOpenCollection: openCollection,
        collRes: collRes,
        collectionCreateToken: collectionCreateToken,
        onAutoCreateConsumed: function () { setCollectionCreateToken(0); }
      };
      content = h(SettingsScreen, settingsProps);
    } else if (route === 'search') {
      content = daemonReady
        ? h(SearchScreen, viewProps)
        : h(DaemonPanel, {
            state: daemonState,
            error: health.error,
            retrying: health.loading,
            onRetry: refresh,
            onNavigate: setRoute
          });
    } else if (route === 'overview') {
      content = h(OverviewScreen, {
        health: health,
        stores: stores,
        storesRes: storesRes,
        collections: collections,
        collectionsRes: collRes,
        currentStore: currentStore,
        currentCollection: currentCollection,
        daemonState: daemonState,
        hasKey: hasKey,
        onNavigate: setRoute,
        onRefresh: refresh,
        onOpenCollection: openCollection,
        onOpenCollectionSettings: openCollectionSettings
      });
    } else {
      var viewName =
        route === 'sources'
          ? 'Sources'
          : route === 'notes'
            ? 'Notes'
            : route === 'lines'
              ? 'Lines'
              : route === 'learning'
                ? 'Learning'
              : route === 'pending'
                ? 'Pending'
                : null;
      var ViewComp = viewName ? viewComponent(viewName) : null;
      content = !daemonReady
        ? h(DaemonPanel, {
            state: daemonState,
            error: health.error,
            retrying: health.loading,
            onRetry: refresh,
            onNavigate: setRoute
          })
        : ViewComp
          ? h(ViewComp, viewProps)
          : h(ViewPlaceholder, { name: viewName, onNavigate: setRoute });
    }

    var meta = daemonMeta(daemonState);
    var title =
      route === 'pending' ? t('nav.pending', '待处理') : ROUTE_TITLE[route] || '知识管家';

    var navItems = NAV.map(function (item) {
      var active = route === item.key;
      return h(
        'button',
        {
          type: 'button',
          key: item.key,
          className: cx('kb-nav-item', active && 'kb-nav-active'),
          onClick: function () {
            setRoute(item.key);
            setNavDrawer(false);
          },
          title: navLabel(item),
          'aria-label': navLabel(item),
          'aria-current': active ? 'page' : undefined
        },
        h(UI.Icon, { name: item.icon, size: 17 }),
        h('span', { className: 'kb-nav-label' }, navLabel(item)),
        item.key === 'pending' && pendingCount > 0
          ? h(
              'span',
              {
                className: 'kb-nav-badge',
                title: tmpl(t('pending.badge', '{n} 本待处理'), { n: pendingCount }),
                'aria-label': tmpl(t('pending.badge', '{n} 本待处理'), { n: pendingCount })
              },
              pendingCount > 99 ? '99+' : String(pendingCount)
            )
          : null
      );
    });

    var collectionOptions = collections.map(function (c) {
      return { value: c.collection_id, label: c.name || c.collection_id };
    });
    var collectionSelectOptions = collections.length
      ? collectionOptions
      : [{ value: '', label: storeId ? '暂无资料库' : '无 collection' }];
    if (storeId) {
      collectionSelectOptions = collectionSelectOptions.concat([
        { value: NEW_COLLECTION_VALUE, label: '＋ 新建资料库…' }
      ]);
    }
    function onCollectionSelect(v) {
      if (v === NEW_COLLECTION_VALUE) {
        setRoute('settings');
        setCollectionCreateToken(function (n) { return n + 1; });
        return;
      }
      setSelectedCollectionId(v || null);
    }
    var storeOptions = stores.map(function (s) {
      return { value: s.store_id, label: s.name || s.store_id };
    });

    return h(
      'div',
      {
        className: cx(
          'kb-root',
          'kb-shell',
          navCollapsed && 'kb-shell--collapsed',
          navDrawer && 'kb-shell--drawer'
        )
      },
      h(
        'header',
        { className: 'kb-topbar' },
        h(
          'button',
          {
            type: 'button',
            className: 'kb-nav-toggle',
            onClick: function () {
              setNavCollapsed(!navCollapsed);
              setNavDrawer(!navDrawer);
            },
            title: '切换导航',
            'aria-label': '切换导航',
            'aria-expanded': navCollapsed ? 'false' : 'true'
          },
          h(MenuGlyph)
        ),
        h('div', { className: 'kb-topbar-title' }, title),
        h('div', { className: 'kb-topbar-spacer' }),
        activeBatch
          ? h(
              'button',
              {
                type: 'button',
                className: 'kb-batchpill',
                title:
                  '批量 OCR：' +
                  (activeBatch.count || 0) +
                  ' 本，已完成 ' +
                  (Number.isFinite(activeBatch.finished) ? activeBatch.finished : 0) +
                  (activeBatch.current_book
                    ? '；正在处理 ' + (activeBatch.current_book.title || activeBatch.current_book.slug || '')
                    : '') +
                  '（点击看资料页详情）',
                onClick: function () {
                  setRoute('sources');
                }
              },
              h('span', { className: 'kb-batchpill-label' }, '批量 OCR'),
              h('span', { className: 'kb-batchpill-track' },
                h('span', {
                  className: 'kb-batchpill-fill',
                  style: { width: Math.max(0, Math.min(100, Number(activeBatch.progress) || 0)) + '%' }
                })
              ),
              h('span', { className: 'kb-batchpill-pct' },
                Math.max(0, Math.min(100, Number(activeBatch.progress) || 0)) + '%')
            )
          : null,
        stores.length > 1
          ? h(
              'label',
              { className: 'kb-topbar-field' },
              h('span', { className: 'kb-vh' }, '仓库'),
              h(UI.Select, {
                value: storeId || '',
                options: storeOptions,
                onChange: selectStore
              })
            )
          : null,
        h(
          'label',
          { className: 'kb-topbar-field kb-topbar-field-coll' },
          h('span', { className: 'kb-vh' }, '资料库'),
          h(UI.Select, {
            value: collectionId || '',
            options: collectionSelectOptions,
            onChange: onCollectionSelect
          })
        ),
        h(
          UI.Btn,
          {
            size: 'sm',
            icon: 'refresh',
            title: '刷新',
            onClick: refresh,
            loading: (health.loading && !health.data) || (collRes.loading && !collRes.data)
          },
          '刷新'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'kb-search-trigger',
            onClick: openSearch,
            title: '搜索（⌘K / Ctrl+K）',
            'aria-label': '打开搜索'
          },
          h(UI.Icon, { name: 'search', size: 14 }),
          h('span', { className: 'kb-search-trigger-label' }, '搜索'),
          h('kbd', { className: 'kb-kbd' }, '⌘K')
        )
      ),
      h(
        'div',
        { className: 'kb-shell-body' },
        h(
          'nav',
          { className: 'kb-nav', 'aria-label': '知识管家导航' },
          navItems,
          h(
            'div',
            { className: 'kb-nav-foot' },
            h(
              'div',
              { className: 'kb-row kb-row-gap' },
              h(UI.StatusDot, { state: meta.dot }),
              h('span', { className: 'kb-nav-foot-text' }, meta.text)
            ),
            h(
              'div',
              { className: 'kb-nav-foot-text kb-nav-ver' },
              healthData.version ? 'v' + healthData.version : ''
            )
          )
        ),
        h('main', { className: 'kb-content' }, h('div', { className: 'kb-content-inner' }, content))
      )
    );
  }

  // requestRoute 供对话页的「搜索」按钮使用（见 46-agent.js 的 openPanel）。
  // jobs / useJobState 供资料页复用同一份索引任务进度（补算向量后要显示「补算中…」，
  // 并在跑完后自动刷新列表）——KBJobs 在这个闭包里，不导出就拿不到。
  return { App: App, requestRoute: requestRoute, jobs: KBJobs, useJobState: useJobState };
})();
