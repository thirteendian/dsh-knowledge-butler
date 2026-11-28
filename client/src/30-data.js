/**
 * 知识管家 · 资料 / 笔记 / 学习线 / 搜索 视图
 *
 * 构建脚本把 client/src/*.js 按序拼进一个浏览器模块；这里直接使用同一作用域里的
 * React / KBApi / KBUI / KBMarkdown，不 import、不 export。
 *
 * 依赖（由 20-common.js 提供）：KBApi.req / KBApi.qs / KBUI.* / KBUI.useAsync
 * 依赖（由 10-markdown.js 提供）：KBMarkdown.render
 */
var KBViews = (function () {
  'use strict';

  var h = React.createElement;
  var useState = React.useState;
  var useEffect = React.useEffect;
  var useMemo = React.useMemo;
  var useRef = React.useRef;

  /**
   * 跨视图的一次性跳转请求：只保留笔记跳转。
   * 资料正文统一用 DocPreview 弹层查看，不再跳回「资料」阅读区。
   */
  var pending = { note: null };

  // ---------- 文案映射 ----------
  var TYPE_LABELS = {
    concept: '概念',
    session: '会话',
    plan: '计划',
    speculation: '猜想',
    answer: '回答'
  };

  var TYPE_OPTIONS = [
    { value: '', label: '全部类型' },
    { value: 'concept', label: '概念' },
    { value: 'session', label: '会话' },
    { value: 'plan', label: '计划' },
    { value: 'speculation', label: '猜想' },
    { value: 'answer', label: '回答' }
  ];

  var ERROR_TEXT = {
    missing_credentials: '尚未配置模型 API Key，检索只能走关键词。',
    provider_error: '模型服务调用失败，请稍后重试。',
    stale_index: '索引已过期，请到「设置」重建索引。',
    no_match: '未命中。',
    not_found: '内容不存在，可能已被删除。',
    conflict: '内容已被修改，请刷新后重试。',
    too_large: '文件太大了（上限 200MB）。',
    unsupported_type: '不支持这种文件（支持 .md / .markdown / .txt / .pdf）。',
    unsupported_filter: '不支持这个筛选条件。',
    invalid_store: '仓库不可用，请到「设置」检查。',
    invalid_collection: 'collection 不可用，请换一个再试。',
    path_escape: '路径不合法。',
    db_busy: '数据库忙，请稍后重试。',
    interrupted: '任务被中断。',
    bad_request: '请求参数有误。',
    network: '连不上知识管家服务（daemon 可能没启动）。',
    internal: '服务内部错误，请查看 daemon 日志。'
  };

  // 视图里也要能取词条：20-common 的 KBUI 暴露了 t / tmpl（P1-H6），
  // 取不到时退回中文文案，保证老宿主上不会显示成键名。
  function t(key, fallback) {
    try {
      if (KBUI && typeof KBUI.t === 'function') return KBUI.t(key, fallback);
    } catch (e) {
      /* 忽略 */
    }
    return fallback;
  }

  function tmpl(text, vars) {
    try {
      if (KBUI && typeof KBUI.tmpl === 'function') return KBUI.tmpl(text, vars);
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

  // P2-06：列表窗口大小。服务端目前忽略 limit/offset，客户端必须自己分页，
  // 并且把「还有多少没显示」说清楚——静默截断比慢更糟。
  var DOC_PAGE_SIZE = 80;
  var NOTE_PAGE_SIZE = 50;
  var LINE_PAGE_SIZE = 50;

  // ---------- 小工具 ----------
  function enc(value) {
    return encodeURIComponent(String(value === undefined || value === null ? '' : value));
  }

  function esc(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(kind, text) {
    if (typeof KBUI !== 'undefined' && KBUI && typeof KBUI.notify === 'function') {
      KBUI.notify(kind, text);
    }
  }

  function fmtTime(iso) {
    return KBUI.fmtTime(iso);
  }

  function fmtNum(n) {
    return KBUI.fmtNum(n);
  }

  function typeLabel(type) {
    if (!type) return '未分类';
    return TYPE_LABELS[type] || String(type);
  }

  function typeTagKind(type) {
    if (type === 'speculation') return 'warn';
    if (type === 'plan') return 'brand';
    return null;
  }

  function docStatus(status) {
    var s = String(status || '').toLowerCase();
    if (s === 'indexed' || s === 'ok' || s === 'ready' || s === 'done') {
      return { text: '已索引', kind: 'brand' };
    }
    if (s === 'needs_ocr') return { text: '需 OCR', kind: 'warn' };
    if (s === 'queued' || s === 'pending' || s === 'running' || s === 'processing' || s === 'indexing') {
      return { text: '处理中', kind: 'warn' };
    }
    if (s === 'error' || s === 'failed') return { text: '失败', kind: 'err' };
    if (s === 'stale') return { text: '待重建', kind: 'warn' };
    if (s === 'missing' || s === 'absent') return { text: '缺失', kind: 'err' };
    return { text: status ? String(status) : '未知', kind: null };
  }

  function lineStatus(status) {
    var s = String(status || '').toLowerCase();
    if (s === 'active') return { text: '进行中', kind: 'brand' };
    if (s === 'paused') return { text: '暂停', kind: 'warn' };
    if (s === 'done' || s === 'completed') return { text: '已完成', kind: null };
    if (s === 'archived') return { text: '已归档', kind: null };
    return { text: status ? String(status) : '未设置', kind: null };
  }

  function errText(err) {
    if (!err) return '操作失败，请重试。';
    if (typeof err === 'string') return err;
    if (err.code && ERROR_TEXT[err.code]) return ERROR_TEXT[err.code];
    if (err.message) return err.message;
    return '操作失败，请重试。';
  }

  function warnText(value) {
    if (value === undefined || value === null || value === '') return '';
    if (typeof value === 'string') return value;
    if (value.message) return String(value.message);
    return String(value);
  }

  function isConflict(err) {
    return !!err && (err.code === 'conflict' || err.status === 409);
  }

  function mdRender(source) {
    var text = source === undefined || source === null ? '' : String(source);
    if (!text.trim()) return '';
    try {
      if (typeof KBMarkdown !== 'undefined' && KBMarkdown && typeof KBMarkdown.render === 'function') {
        return KBMarkdown.render(text);
      }
    } catch (err) {
      // 渲染器异常时退回纯文本，至少让用户看到内容。
      return '<p>' + esc(text) + '</p>';
    }
    return '<p>' + esc(text) + '</p>';
  }

  /** 解析 `C011#p49` / `C011#p49-51` / `[[C011#p49]]` / `note_xxx` / `slug#heading` */
  function parseCite(raw) {
    var s = String(raw === undefined || raw === null ? '' : raw).trim();
    if (!s) return null;
    if (s.slice(0, 2) === '[[' && s.slice(-2) === ']]') s = s.slice(2, -2).trim();
    var hash = s.indexOf('#');
    var slug = hash >= 0 ? s.slice(0, hash) : s;
    var frag = hash >= 0 ? s.slice(hash + 1) : '';
    var page = null;
    var heading = null;
    var m = frag.match(/^p\.?\s*(\d+)/i);
    if (m) page = parseInt(m[1], 10);
    else if (frag) heading = frag;
    return { raw: s, slug: slug, page: page, heading: heading };
  }

  function citeLabel(cite) {
    if (!cite) return '';
    var c = typeof cite === 'string' ? parseCite(cite) : cite;
    if (!c) return '';
    if (c.page !== null && c.page !== undefined) return c.slug + ' · p.' + c.page;
    if (c.heading) return c.slug + ' · ' + c.heading;
    return c.slug;
  }

  function firstNumber(text) {
    var m = String(text === undefined || text === null ? '' : text).match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
  }

  function today() {
    var d = new Date();
    function p(n) {
      return n < 10 ? '0' + n : String(n);
    }
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function parseTags(input) {
    return String(input === undefined || input === null ? '' : input)
      .split(/[,\s，、]+/)
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);
  }

  function countOf(value) {
    if (Array.isArray(value)) return value.length;
    if (typeof value === 'number' && isFinite(value)) return value;
    return 0;
  }

  function copyText(text) {
    var value = String(text === undefined || text === null ? '' : text);
    if (!value) return Promise.resolve(false);
    if (typeof navigator !== 'undefined' && navigator && navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(value).then(
        function () {
          return true;
        },
        function () {
          return false;
        }
      );
    }
    return Promise.resolve(false);
  }

  function copyCitation(citation) {
    var text = String(citation || '').trim();
    if (!text) return;
    copyText(text).then(function (ok) {
      if (ok) toast('ok', '已复制引用 ' + text);
      else toast('warn', '复制失败，请手动选择：' + text);
    });
  }

  function useAlive() {
    var ref = useRef(true);
    useEffect(function () {
      ref.current = true;
      return function () {
        ref.current = false;
      };
    }, []);
    return ref;
  }

  /**
   * OCR 任务追踪器（模块级，不跟组件生命周期绑死）。
   *
   * 为什么要这么写：OCR 跑在 daemon 的后台线程里，但「进度」如果只存在组件的
   * state 里，切个视图再回来就什么都不剩了 —— 用户会以为任务没开始。
   * 所以这里把 doc_id → {jobId, state, progress…} 存在模块作用域，并用
   * `GET /jobs?state=running,queued&kind=ocr` 在挂载时「捡回」已经在跑的任务。
   */
  var OcrJobs = (function () {
    var jobs = {};
    var subs = [];
    var pollTimer = null;
    var onDone = null;

    function emit() {
      subs.slice().forEach(function (fn) {
        try {
          fn(jobs);
        } catch (err) {
          /* 单个订阅者出错不影响其它 */
        }
      });
    }

    function subscribe(fn) {
      subs.push(fn);
      return function () {
        var i = subs.indexOf(fn);
        if (i >= 0) subs.splice(i, 1);
      };
    }

    function isActive(job) {
      return !!job && (job.state === 'queued' || job.state === 'starting' || job.state === 'running');
    }

    function put(docId, patch) {
      jobs[docId] = Object.assign({}, jobs[docId] || {}, patch);
      emit();
    }

    function drop(docId) {
      if (!jobs[docId]) return;
      delete jobs[docId];
      emit();
    }

    function activeDocIds() {
      return Object.keys(jobs).filter(function (docId) {
        return isActive(jobs[docId]);
      });
    }

    function schedule(ms) {
      if (pollTimer) clearTimeout(pollTimer);
      if (!activeDocIds().length) {
        pollTimer = null;
        return;
      }
      pollTimer = setTimeout(function () {
        pollTimer = null;
        tick();
      }, ms);
    }

    function settle(docId, job) {
      var state = String((job && job.state) || '');
      if (state === 'done') {
        drop(docId);
        if (typeof onDone === 'function') onDone(docId, 'done');
        return true;
      }
      if (state === 'failed' || state === 'cancelled' || state === 'interrupted') {
        var msg = (job && job.error && job.error.message) || 'OCR 中断了，可以重试';
        drop(docId);
        if (typeof onDone === 'function') onDone(docId, 'failed', msg);
        return true;
      }
      return false;
    }

    function tick() {
      var ids = activeDocIds();
      if (!ids.length) return;
      ids.forEach(function (docId) {
        var job = jobs[docId];
        KBApi.req('GET', '/jobs/' + enc(job.jobId)).then(
          function (data) {
            if (!jobs[docId] || jobs[docId].jobId !== job.jobId) return;
            if (settle(docId, data)) {
              schedule(900);
              return;
            }
            put(docId, {
              state: String((data && data.state) || 'running'),
              progress: Number(data && data.progress) || 0,
              total: Number(data && data.total) || jobs[docId].total || 0,
              message: (data && data.message) || jobs[docId].message
            });
            schedule(900);
          },
          function () {
            // 网络抖动：保留条目、慢一点重试，别让进度条凭空消失
            if (!jobs[docId] || jobs[docId].jobId !== job.jobId) return;
            schedule(2500);
          }
        );
      });
    }

    function start(docId, jobId, total) {
      put(docId, { jobId: jobId, state: 'queued', progress: 0, total: total || 0, message: '已排队' });
      tick();
    }

    // 面板重新挂载时调用：把 daemon 里还在跑的 OCR 任务捡回来
    function restore() {
      KBApi.req('GET', '/jobs' + KBApi.qs({ state: 'running,queued', kind: 'ocr' })).then(
        function (data) {
          var list = (data && data.jobs) || [];
          list.forEach(function (job) {
            var meta = (job && job.meta) || {};
            var docId = meta.doc_id;
            var jobId = job && (job.job_id || job.id);
            if (!docId || !jobId) return;
            if (jobs[docId] && jobs[docId].jobId === jobId) return;
            put(docId, {
              jobId: jobId,
              state: String(job.state || 'running'),
              progress: Number(job.progress) || 0,
              total: Number(job.total) || 0,
              message: job.message || 'OCR 进行中'
            });
          });
          if (activeDocIds().length) tick();
        },
        function () {
          /* 没有任务或接口不支持时静默 */
        }
      );
    }

    return {
      start: start,
      restore: restore,
      subscribe: subscribe,
      get: function (docId) {
        return jobs[docId] || null;
      },
      setDoneHandler: function (fn) {
        onDone = fn;
      }
    };
  })();

  // 订阅 OCR 任务表：任何一条进度变化都会让用到它的组件重渲染
  function useOcrJobs() {
    var [snap, setSnap] = useState({});
    useEffect(function () {
      return OcrJobs.subscribe(function (jobs) {
        setSnap(Object.assign({}, jobs));
      });
    }, []);
    return snap;
  }

  function scrollHeadingIntoView(container, heading) {
    if (!container || !heading) return false;
    var nodes = container.querySelectorAll('.kb-md h1, .kb-md h2, .kb-md h3, .kb-md h4, .kb-md h5, .kb-md h6');
    var want = String(heading).replace(/\s+/g, ' ').trim().toLowerCase();
    var target = null;
    var i;
    for (i = 0; i < nodes.length; i += 1) {
      var text = String(nodes[i].textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (text === want) {
        target = nodes[i];
        break;
      }
    }
    if (!target) {
      for (i = 0; i < nodes.length; i += 1) {
        var id = String(nodes[i].id || '').toLowerCase();
        if (id && (id === want || id === want.replace(/\s+/g, '-'))) {
          target = nodes[i];
          break;
        }
      }
    }
    if (!target) {
      for (i = 0; i < nodes.length; i += 1) {
        var loose = String(nodes[i].textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (loose.indexOf(want) >= 0) {
          target = nodes[i];
          break;
        }
      }
    }
    if (!target) return false;
    var cRect = container.getBoundingClientRect();
    var tRect = target.getBoundingClientRect();
    container.scrollTop = container.scrollTop + (tRect.top - cRect.top) - 12;
    target.classList.add('kbx-heading-hit');
    setTimeout(function () {
      target.classList.remove('kbx-heading-hit');
    }, 1800);
    return true;
  }

  function goTo(props, view) {
    if (props && typeof props.onNavigate === 'function') {
      try {
        props.onNavigate(view);
        return true;
      } catch (err) {
        return false;
      }
    }
    return false;
  }

  function openNoteNav(props, noteId) {
    pending.note = { noteId: noteId };
    return goTo(props, 'notes');
  }

  // 资料列表缓存：引用只带 slug 时，先按 slug 找到 doc_id 再取正文。
  var DOCS_CACHE = { key: '', at: 0, docs: null };
  var DOCS_CACHE_TTL = 30000;

  function docsCacheKey(store, collection) {
    return String(store || '') + '|' + String(collection || '');
  }

  function invalidateDocsCache() {
    DOCS_CACHE = { key: '', at: 0, docs: null };
  }

  function loadDocsForLookup(store, collection) {
    var key = docsCacheKey(store, collection);
    if (DOCS_CACHE.key === key && DOCS_CACHE.docs && Date.now() - DOCS_CACHE.at < DOCS_CACHE_TTL) {
      return Promise.resolve(DOCS_CACHE.docs);
    }
    return KBApi.req('GET', '/collections/' + enc(collection) + '/docs' + KBApi.qs({ store: store })).then(
      function (res) {
        var docs = (res && res.docs) || [];
        DOCS_CACHE = { key: key, at: Date.now(), docs: docs };
        return docs;
      }
    );
  }

  /**
   * 旧 daemon 不支持 page/pages：正文是整篇时，按 〔p.N〕 标记切出目标页。
   * 找不到标记返回 found:false，由调用方决定是否显示整篇并提示。
   */
  function slicePageBody(source, page) {
    var text = String(source === undefined || source === null ? '' : source);
    var re = /〔\s*p\.?\s*(\d+)(?:\s*[-–—~]\s*(\d+))?\s*〕/g;
    var marks = [];
    var m;
    while ((m = re.exec(text))) {
      var from = parseInt(m[1], 10);
      var to = m[2] ? parseInt(m[2], 10) : from;
      if (isFinite(from) && isFinite(to)) marks.push({ index: m.index, from: from, to: to });
    }
    for (var i = 0; i < marks.length; i += 1) {
      if (page >= marks[i].from && page <= marks[i].to) {
        var end = i + 1 < marks.length ? marks[i + 1].index : text.length;
        return { found: true, body: text.slice(marks[i].index, end).trim() };
      }
    }
    return { found: false, body: text };
  }

  // ---------- 通用小组件 ----------
  function MarkdownBody(props) {
    var html = useMemo(
      function () {
        return mdRender(props.source);
      },
      [props.source]
    );
    if (!html) {
      return h('div', { className: 'kbx-muted kbx-pad' }, props.empty || '（正文为空）');
    }
    return h('div', {
      className: KBUI.cls('kb-md', props.className),
      onClick: props.onClick,
      dangerouslySetInnerHTML: { __html: html }
    });
  }

  /**
   * 资料原文预览弹层。
   * - 新 daemon：GET /docs/{id}?page=N&pages=1 直接返回该页；
   * - 旧 daemon 没有 page 字段：取整篇，在客户端按 〔p.N〕 切片；
   * - 只给 slug 时先查 /collections/{id}/docs 找到 doc_id。
   */
  function DocPreview(props) {
    var p = props || {};
    var open = !!p.open;
    var [state, setState] = useState({ loading: false, error: null, data: null, meta: null, body: '', warn: '' });
    var seq = useRef(0);
    var alive = useAlive();
    var bodyRef = useRef(null);

    useEffect(
      function () {
        if (!open) return;
        if (!p.collection) {
          setState({
            loading: false,
            error: { code: 'bad_request', message: '还没有选择 collection，无法查看原文。' },
            data: null,
            meta: null,
            body: '',
            warn: ''
          });
          return;
        }
        var my = (seq.current += 1);
        var wantPage = p.page !== undefined && p.page !== null && p.page !== '' ? parseInt(p.page, 10) : null;
        if (wantPage !== null && (!isFinite(wantPage) || wantPage < 1)) wantPage = null;
        setState({ loading: true, error: null, data: null, meta: null, body: '', warn: '' });

        function fail(err) {
          if (!alive.current || my !== seq.current) return;
          setState({
            loading: false,
            error: err || { code: 'internal', message: '读取原文失败，请重试。' },
            data: null,
            meta: null,
            body: '',
            warn: ''
          });
        }

        function loadNote(noteId) {
          KBApi.req('GET', '/notes/' + enc(noteId) + KBApi.qs({ store: p.store, collection: p.collection })).then(
            function (data) {
              if (!alive.current || my !== seq.current) return;
              if (!data) {
                fail({ code: 'not_found', message: '这条笔记不存在，可能已被删除。' });
                return;
              }
              var fm = data.frontmatter || {};
              setState({
                loading: false,
                error: null,
                data: data,
                meta: {
                  kind: 'note',
                  noteId: data.note_id || noteId,
                  slug: data.slug || '',
                  title: data.title || p.title || '',
                  type: data.type || fm.type || '',
                  line: data.line || fm.line || '',
                  rev: data.rev !== undefined && data.rev !== null ? data.rev : fm.rev
                },
                body: data.body === undefined || data.body === null ? '' : String(data.body),
                warn: data.error ? warnText(data.error) : ''
              });
            },
            fail
          );
        }

        function loadDoc(docId) {
          var query = { store: p.store, collection: p.collection };
          if (wantPage !== null) {
            query.page = wantPage;
            query.pages = 1;
          }
          KBApi.req('GET', '/docs/' + enc(docId) + KBApi.qs(query)).then(
            function (data) {
              if (!alive.current || my !== seq.current) return;
              if (!data) {
                fail({ code: 'not_found', message: '这份资料不存在，可能已被删除。' });
                return;
              }
              var body = data.body === undefined || data.body === null ? '' : String(data.body);
              var warn = '';
              if (wantPage !== null && (data.page === undefined || data.page === null)) {
                var sliced = slicePageBody(body, wantPage);
                if (sliced.found) body = sliced.body;
                else if (body) warn = '未找到第 ' + wantPage + ' 页标记，已显示整篇内容。';
              }
              if (data.error) {
                if (!body) {
                  fail({ code: data.error.code || 'internal', message: warnText(data.error) });
                  return;
                }
                warn = warn || warnText(data.error);
              }
              setState({
                loading: false,
                error: null,
                data: data,
                meta: {
                  docId: data.doc_id || docId,
                  slug: data.slug || p.slug || '',
                  title: data.title || p.title || '',
                  format: data.format || '',
                  pages: data.pages || 0,
                  page: data.page !== undefined && data.page !== null ? data.page : wantPage,
                  heading: p.heading || '',
                  truncated: !!data.truncated
                },
                body: body,
                warn: warn
              });
            },
            fail
          );
        }

        if (p.kind === 'note' || p.noteId) {
          if (!p.noteId) {
            fail({ code: 'bad_request', message: '没有指定要查看的笔记。' });
            return;
          }
          loadNote(p.noteId);
          return;
        }
        if (p.docId) {
          loadDoc(p.docId);
          return;
        }
        if (!p.slug) {
          fail({ code: 'bad_request', message: '没有指定要查看的资料。' });
          return;
        }
        loadDocsForLookup(p.store, p.collection).then(
          function (docs) {
            if (!alive.current || my !== seq.current) return;
            var found = null;
            for (var i = 0; i < docs.length; i += 1) {
              if (String(docs[i].slug || '') === String(p.slug)) {
                found = docs[i];
                break;
              }
            }
            if (!found) {
              var missing = '引用指向的资料 ' + p.slug + ' 不在当前资料库';
              toast('warn', missing);
              fail({ code: 'not_found', message: missing + '。' });
              return;
            }
            loadDoc(found.doc_id);
          },
          function (err) {
            fail(err);
          }
        );
      },
      [open, p.docId, p.noteId, p.kind, p.slug, p.page, p.heading, p.collection, p.store]
    );

    useEffect(
      function () {
        if (!open || !state.data || !p.heading || !bodyRef.current) return;
        scrollHeadingIntoView(bodyRef.current, p.heading);
      },
      [open, state.data, p.heading]
    );

    if (!open) return null;

    var meta = state.meta || {};
    var title = meta.title ? '原文 · ' + meta.title : '查看原文';
    var body;
    if (state.loading) {
      body = h(KBUI.Loading, { text: '正在读取原文…' });
    } else if (state.error) {
      body = h(KBUI.ErrorBox, {
        error: state.error,
        onRetry: function () {
          // 通过重新挂载弹层重试：本组件内递增一个 token 也会触发 effect，这里改用外部关闭再开。
          if (p.onRetry) p.onRetry();
        }
      });
    } else {
      body = h(
        'div',
        { className: 'kbx-doc-preview' },
        h(
          'div',
          { className: 'kbx-meta-row' },
          meta.kind === 'note'
            ? [
                meta.slug ? h('span', { key: 'slug', className: 'kbx-mono' }, meta.slug) : null,
                meta.type ? h('span', { key: 'type', className: 'kbx-meta-chip' }, typeLabel(meta.type)) : null,
                meta.line ? h('span', { key: 'line', className: 'kbx-meta-chip' }, '学习线 ' + meta.line) : null,
                meta.rev !== undefined && meta.rev !== null
                  ? h('span', { key: 'rev', className: 'kbx-muted' }, 'rev ' + meta.rev)
                  : null
              ]
            : [
                meta.slug ? h('span', { key: 'slug', className: 'kbx-mono' }, meta.slug) : null,
                meta.format
                  ? h('span', { key: 'format', className: 'kbx-meta-chip' }, String(meta.format).toUpperCase())
                  : null,
                meta.pages ? h('span', { key: 'pages', className: 'kbx-meta-chip' }, meta.pages + ' 页') : null,
                meta.page !== undefined && meta.page !== null && meta.page !== ''
                  ? h('span', { key: 'page', className: 'kbx-meta-chip' }, 'p.' + meta.page)
                  : null,
                meta.heading ? h('span', { key: 'heading', className: 'kbx-muted' }, meta.heading) : null
              ]
        ),
        state.warn ? h('div', { className: 'kbx-hint' }, state.warn) : null,
        meta.truncated
          ? h('div', { className: 'kbx-hint' }, '正文较长，这里只返回了可预览的部分；更完整的内容请用检索定位。')
          : null,
        h(
          'div',
          { className: 'kbx-preview-body', ref: bodyRef },
          h(MarkdownBody, {
            source: state.body,
            className: 'kbx-preview-md',
            empty: meta.kind === 'note' ? '这条笔记没有正文。' : '这份资料没有可显示的正文。'
          })
        )
      );
    }

    return h(
      KBUI.Modal,
      {
        title: title,
        width: 900,
        onClose: p.onClose,
        footer: h(
          'div',
          { className: 'kbx-preview-foot' },
          h(
            'span',
            { className: 'kbx-muted' },
            meta.kind === 'note'
              ? '笔记原文预览'
              : meta.page !== undefined && meta.page !== null && meta.page !== ''
                ? '第 ' + meta.page + ' 页'
                : 'Markdown 原文预览'
          ),
          h(
            'div',
            { className: 'kbx-actions' },
            meta.page !== undefined && meta.page !== null && meta.page !== '' && meta.pages
              ? h('span', { className: 'kbx-muted' }, '共 ' + meta.pages + ' 页')
              : null,
            h(KBUI.Btn, { size: 'sm', onClick: p.onClose }, '关闭')
          )
        )
      },
      body
    );
  }

  function CiteChip(props) {
    return h(
      'button',
      {
        type: 'button',
        className: 'kbx-cite-chip',
        title: props.title || '打开引用 ' + props.cite,
        onClick: function (ev) {
          ev.stopPropagation();
          if (props.onClick) props.onClick(props.cite);
        }
      },
      h(KBUI.Icon, { name: 'external', size: 11 }),
      h('span', null, props.label || props.cite)
    );
  }

  function Snippet(props) {
    var text = String(props.text === undefined || props.text === null ? '' : props.text);
    var parts = text.split(/(〔p\.?\d+(?:-\d+)?〕)/g);
    return h(
      'p',
      { className: 'kbx-snippet' },
      parts.map(function (part, i) {
        if (/^〔p/.test(part)) {
          return h('span', { key: i, className: 'kbx-pagemark' }, part);
        }
        return part;
      })
    );
  }

  function ScoreBar(props) {
    var score = Number(props.score);
    if (!isFinite(score)) return null;
    var pct = Math.max(0, Math.min(100, Math.round(score * 100)));
    return h(
      'div',
      { className: 'kbx-score', title: '相似度 ' + score.toFixed(3) },
      h('div', { className: 'kbx-score-track' }, h('div', { className: 'kbx-score-bar', style: { width: pct + '%' } })),
      h('span', { className: 'kbx-score-num' }, score.toFixed(2))
    );
  }

  function UploadRow(props) {
    var u = props.item;
    var pct = typeof u.progress === 'number' ? Math.max(0, Math.min(100, u.progress)) : null;
    var busy = u.state === 'uploading' || u.state === 'processing';
    return h(
      'div',
      { className: 'kbx-upload' },
      h(
        'div',
        { className: 'kbx-upload-main' },
        h('span', { className: 'kbx-upload-name', title: u.name }, u.name),
        h(
          'span',
          { className: KBUI.cls('kbx-upload-state', u.state === 'failed' && 'is-err') },
          u.state === 'done' ? '已完成' : u.state === 'failed' ? '失败' : u.message || '处理中…'
        ),
        pct !== null && busy ? h('span', { className: 'kbx-muted' }, pct + '%') : null
      ),
      busy
        ? h(
            'div',
            { className: 'kbx-progress' },
            pct !== null
              ? h('div', { className: 'kbx-progress-bar', style: { width: pct + '%' } })
              : h('div', { className: 'kbx-progress-bar kbx-progress-bar-indet' })
          )
        : null,
      u.error ? h('div', { className: 'kbx-upload-error' }, u.error) : null,
      h(
        'div',
        { className: 'kbx-upload-actions' },
        u.state === 'failed' && u.file
          ? h(
              KBUI.Btn,
              {
                size: 'sm',
                icon: 'refresh',
                onClick: function () {
                  props.onRetry(u);
                }
              },
              '重试'
            )
          : null,
        !busy
          ? h(KBUI.Btn, {
              size: 'sm',
              kind: 'ghost',
              icon: 'close',
              title: '移除这条上传记录',
              onClick: function () {
                props.onDismiss(u.key);
              }
            })
          : null
      )
    );
  }

  // ================================================================
  // 资料
  // ================================================================
  function Sources(props) {
    var collection = props.collection || props.collectionId || props.collection_id || '';
    var store = props.store || props.storeId || props.store_id;
    var refreshTick = props.refreshTick;

    var [q, setQ] = useState('');
    // 输入组件既可能给字符串（KBUI.Input），也可能给原生事件（测试/旧宿主）；
    // 统一收敛成字符串，避免 q.trim 在事件对象上炸掉。
    function setQuery(value) {
      if (typeof value === 'string') setQ(value);
      else if (value && value.target && typeof value.target.value === 'string') setQ(value.target.value);
      else setQ('');
    }
    var [format, setFormat] = useState('');
    var [sort, setSort] = useState('updated');
    var [selectedId, setSelectedId] = useState(null);
    var [uploads, setUploads] = useState([]);
    var [dragActive, setDragActive] = useState(false);
    var [deleteTarget, setDeleteTarget] = useState(null);
    var [deleting, setDeleting] = useState(false);
    // PDF 没有文本层时（status=needs_ocr）要显式起一个 OCR 任务：
    // 这是唯一需要用户点头的动作 —— 一本几百页的书要跑几十秒到几分钟。
    var [ocrTarget, setOcrTarget] = useState(null);
    // 进度存在模块级的 OcrJobs 里：切视图、关面板再回来都还在
    var ocrMap = useOcrJobs();

    var fileRef = useRef(null);
    var dragDepth = useRef(0);
    var timers = useRef([]);
    var uploadSeq = useRef(0);
    var alive = useAlive();

    function docsPath() {
      // P2-06：把分页意图告诉服务端（limit/offset 是契约里预留的查询参数，
      // 老 daemon 会忽略；客户端另有窗口兜底，绝不静默少显示）。
      return (
        '/collections/' +
        enc(collection) +
        '/docs' +
        KBApi.qs({ store: store, limit: DOC_PAGE_SIZE, offset: 0 })
      );
    }

    var docsState = KBUI.useAsync(
      function () {
        if (!collection) return Promise.resolve({ docs: [], total: 0 });
        return KBApi.req('GET', docsPath());
      },
      [collection, store, refreshTick]
    );

    var allDocs = (docsState.data && docsState.data.docs) || [];

    // P2-06 列表窗口：先画一屏，剩下的用「加载更多」增量展开。
    var [docShown, setDocShown] = useState(DOC_PAGE_SIZE);
    useEffect(
      function () {
        setDocShown(DOC_PAGE_SIZE);
      },
      [collection, store, q, format, sort, refreshTick]
    );

    var formats = useMemo(
      function () {
        var seen = {};
        var list = [];
        allDocs.forEach(function (d) {
          var f = d.format ? String(d.format).toLowerCase() : '';
          if (f && !seen[f]) {
            seen[f] = true;
            list.push(f);
          }
        });
        return list;
      },
      [allDocs]
    );

    var formatOptions = useMemo(
      function () {
        return [{ value: '', label: '全部格式' }].concat(
          formats.map(function (f) {
            return { value: f, label: f.toUpperCase() };
          })
        );
      },
      [formats]
    );

    var counts = useMemo(
      function () {
        var indexed = 0;
        var failed = 0;
        var sources = 0;
        var notes = 0;
        allDocs.forEach(function (d) {
          // P2-14：doc 表里同时有资料与笔记（kind=note），
          // 拿 allDocs.length 当「资料数」会把笔记算进去。
          if (String(d.kind || '').toLowerCase() === 'note') notes += 1;
          else sources += 1;
          var st = docStatus(d.status || '');
          if (st.text === '已索引') indexed += 1;
          else if (st.text === '失败' || st.text === '缺失') failed += 1;
        });
        return {
          total: allDocs.length,
          sources: sources,
          notes: notes,
          indexed: indexed,
          failed: failed,
          pending: Math.max(0, allDocs.length - indexed - failed)
        };
      },
      [allDocs]
    );

    var filtered = useMemo(
      function () {
        var term = q.trim().toLowerCase();
        var list = allDocs.filter(function (d) {
          if (format && String(d.format || '').toLowerCase() !== format) return false;
          if (!term) return true;
          var title = String(d.title || '').toLowerCase();
          var slug = String(d.slug || '').toLowerCase();
          return title.indexOf(term) >= 0 || slug.indexOf(term) >= 0;
        });
        list.sort(function (a, b) {
          if (sort === 'title') {
            return String(a.title || a.slug || '').localeCompare(String(b.title || b.slug || ''), 'zh-Hans-CN');
          }
          if (sort === 'pages') return (b.pages || 0) - (a.pages || 0);
          if (sort === 'chars') return (b.chars || 0) - (a.chars || 0);
          return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
        });
        return list;
      },
      [allDocs, q, format, sort]
    );

    var shownDocs = filtered.slice(0, docShown);

    var selectedDoc = useMemo(
      function () {
        if (!selectedId) return null;
        for (var i = 0; i < allDocs.length; i += 1) {
          if (allDocs[i].doc_id === selectedId) return allDocs[i];
        }
        return null;
      },
      [allDocs, selectedId]
    );

    useEffect(function () {
      return function () {
        timers.current.forEach(function (t) {
          clearTimeout(t);
        });
      };
    }, []);

    if (!collection) {
      return h(KBUI.Empty, {
        icon: 'folder',
        title: '还没有选择 collection',
        desc: '先在顶部选择一个 collection，再管理资料。'
      });
    }

    function patchUpload(key, patch) {
      setUploads(function (prev) {
        return prev.map(function (u) {
          return u.key === key ? Object.assign({}, u, patch) : u;
        });
      });
    }

    function dismissUpload(key) {
      setUploads(function (prev) {
        return prev.filter(function (u) {
          return u.key !== key;
        });
      });
    }

    function schedule(fn, ms) {
      var id = setTimeout(fn, ms);
      timers.current.push(id);
      return id;
    }

    function pollJob(key, jobId) {
      var tries = 0;
      function tick() {
        if (!alive.current) return;
        KBApi.req('GET', '/jobs/' + enc(jobId)).then(
          function (job) {
            if (!alive.current || !job) return;
            var pct = job.total ? Math.min(100, Math.round(((job.progress || 0) / job.total) * 100)) : null;
            if (job.state === 'done') {
              patchUpload(key, {
                state: 'done',
                progress: 100,
                message: job.message || '索引完成',
                docId: (job.result && job.result.doc_id) || null
              });
              invalidateDocsCache();
              docsState.reload();
              return;
            }
            if (job.state === 'failed') {
              patchUpload(key, { state: 'failed', error: job.error || job.message || '处理失败' });
              return;
            }
            patchUpload(key, { state: 'processing', progress: pct, message: job.message || '正在切分与索引…' });
            tries += 1;
            if (tries <= 300) schedule(tick, 900);
            else patchUpload(key, { state: 'failed', error: '任务超时，请到「设置」查看索引状态。' });
          },
          function (err) {
            if (!alive.current) return;
            patchUpload(key, { state: 'failed', error: errText(err) });
          }
        );
      }
      schedule(tick, 500);
    }

    function startUpload(files) {
      var list = [];
      for (var i = 0; i < files.length; i += 1) list.push(files[i]);
      list.forEach(function (file) {
        var key = 'up-' + (uploadSeq.current += 1);
        setUploads(function (prev) {
          return prev.concat([
            {
              key: key,
              name: file.name,
              size: file.size,
              state: 'uploading',
              progress: null,
              message: '正在上传…',
              error: null,
              file: file,
              docId: null
            }
          ]);
        });
        KBApi.req(
          'POST',
          '/collections/' + enc(collection) + '/upload' + KBApi.qs({ store: store }),
          file,
          { headers: { 'x-kb-filename': file.name } }
        ).then(
          function (res) {
            if (!alive.current) return;
            patchUpload(key, {
              state: 'processing',
              docId: res && res.doc_id ? res.doc_id : null,
              message: '已接收，等待索引…'
            });
            if (res && res.job_id) pollJob(key, res.job_id);
            else {
              patchUpload(key, { state: 'done', progress: 100, message: '已完成' });
              invalidateDocsCache();
              docsState.reload();
            }
          },
          function (err) {
            if (!alive.current) return;
            patchUpload(key, { state: 'failed', error: errText(err), progress: null });
          }
        );
      });
    }

    function retryUpload(u) {
      dismissUpload(u.key);
      if (u.file) startUpload([u.file]);
    }

    function handleFiles(files) {
      if (!files || !files.length) return;
      startUpload(files);
    }

    function onDrop(ev) {
      ev.preventDefault();
      dragDepth.current = 0;
      setDragActive(false);
      var dt = ev.dataTransfer;
      if (dt && dt.files) handleFiles(dt.files);
    }

    function onDragEnter(ev) {
      ev.preventDefault();
      dragDepth.current += 1;
      setDragActive(true);
    }

    function onDragLeave(ev) {
      ev.preventDefault();
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragActive(false);
    }

    function onDragOver(ev) {
      ev.preventDefault();
    }

    function doDelete() {
      if (!deleteTarget) return;
      var target = deleteTarget;
      setDeleting(true);
      KBApi.req('DELETE', '/docs/' + enc(target.doc_id) + KBApi.qs({ store: store, collection: collection })).then(
        function () {
          if (!alive.current) return;
          setDeleting(false);
          setDeleteTarget(null);
          if (selectedId === target.doc_id) setSelectedId(null);
          invalidateDocsCache();
          // P2-02：删掉的资料如果还开在阅读器里，pdfinfo 缓存（页数/映射）也要作废。
          try {
            if (typeof KBReader !== 'undefined' && KBReader && typeof KBReader.invalidate === 'function') {
              KBReader.invalidate(target.doc_id);
            }
          } catch (e) {
            /* 阅读器未安装时忽略 */
          }
          toast('ok', '已移到回收站');
          docsState.reload();
        },
        function (err) {
          if (!alive.current) return;
          setDeleting(false);
          toast('err', errText(err));
        }
      );
    }

    function startOcr(doc) {
      if (!doc) return;
      var docId = doc.doc_id;
      setOcrTarget(null);
      KBApi.req('POST', '/docs/' + enc(docId) + '/ocr', { store: store, collection: collection }).then(
        function (data) {
          if (!data || !data.job_id) {
            // 已经建过索引：没什么可做的
            toast('info', '这份资料已经建好索引了，不需要再 OCR');
            docsState.reload();
            return;
          }
          OcrJobs.start(docId, data.job_id, doc.pages);
          toast('info', 'OCR 已在后台开始，可以切到别的视图，回来还能看到进度');
        },
        function (err) {
          toast('err', errText(err));
        }
      );
    }

    // 任务完成时刷新列表；换资料库时把 daemon 里还在跑的 OCR 捡回来
    useEffect(
      function () {
        OcrJobs.setDoneHandler(function (docId, state, message) {
          invalidateDocsCache();
          docsState.reload();
          if (state === 'done') toast('ok', 'OCR 完成，已建立索引');
          else toast('err', message || 'OCR 没跑完，可以重试');
        });
        return function () {
          OcrJobs.setDoneHandler(null);
        };
      },
      [docsState.reload]
    );

    useEffect(
      function () {
        if (!collection) return;
        OcrJobs.restore();
      },
      [collection, store]
    );

    function openSearch() {
      if (typeof props.onOpenSearch === 'function') {
        props.onOpenSearch();
        return;
      }
      goTo(props, 'search');
    }

    function selectRow(doc) {
      if (!doc) return;
      setSelectedId(doc.doc_id);
    }

    // ---------- 渲染片段 ----------
    var uploadsBlock =
      uploads.length > 0
        ? h(
            'div',
            { className: 'kbx-uploads' },
            uploads.map(function (u) {
              return h(UploadRow, {
                key: u.key,
                item: u,
                onRetry: retryUpload,
                onDismiss: dismissUpload
              });
            })
          )
        : null;

    var dropzone = h(
      'div',
      {
        className: KBUI.cls('kbx-drop', dragActive && 'kbx-drop-active'),
        onDragEnter: onDragEnter,
        onDragLeave: onDragLeave,
        onDragOver: onDragOver,
        onDrop: onDrop
      },
      h('span', { className: 'kbx-drop-icon' }, h(KBUI.Icon, { name: 'upload', size: 18 })),
      h(
        'div',
        { className: 'kbx-drop-text' },
        h('div', null, '把 .md / .markdown / .txt / .pdf 拖到这里，支持多文件'),
        h('div', { className: 'kbx-muted' }, '单个文件上限 200MB；同名文件会自动加后缀。')
      ),
      h(
        KBUI.Btn,
        {
          size: 'sm',
          icon: 'upload',
          onClick: function () {
            if (fileRef.current) fileRef.current.click();
          }
        },
        '选择文件'
      ),
      h('input', {
        type: 'file',
        ref: fileRef,
        multiple: true,
        accept: '.md,.markdown,.txt,.pdf',
        style: { display: 'none' },
        onChange: function (ev) {
          var files = ev.target.files;
          handleFiles(files);
          ev.target.value = '';
        }
      })
    );

    var toolbar = h(
      'div',
      { className: 'kbx-toolbar' },
      h(
        'div',
        { className: 'kbx-tool' },
        h(KBUI.Input, {
          value: q,
          placeholder: '搜索标题 / slug',
          onChange: setQuery
        })
      ),
      h(
        'div',
        { className: 'kbx-tool kbx-tool-narrow' },
        h(KBUI.Select, { value: format, options: formatOptions, onChange: setFormat })
      ),
      h(
        'div',
        { className: 'kbx-tool kbx-tool-narrow' },
        h(KBUI.Select, {
          value: sort,
          options: [
            { value: 'updated', label: '按更新时间' },
            { value: 'title', label: '按标题' },
            { value: 'pages', label: '按页数' },
            { value: 'chars', label: '按字符数' }
          ],
          onChange: setSort
        })
      ),
      h(
        'div',
        { className: 'kbx-actions' },
        h(
          KBUI.Btn,
          {
            size: 'sm',
            icon: 'refresh',
            onClick: function () {
              invalidateDocsCache();
              docsState.reload();
            }
          },
          '刷新'
        ),
        props.onOpenSearch || typeof props.onNavigate === 'function'
          ? h(KBUI.Btn, { size: 'sm', icon: 'search', onClick: openSearch }, '全局搜索')
          : null,
        h(
          KBUI.Btn,
          {
            size: 'sm',
            kind: 'primary',
            icon: 'upload',
            onClick: function () {
              if (fileRef.current) fileRef.current.click();
            }
          },
          '上传资料'
        )
      )
    );

    var statsLine = h(
      'div',
      { className: 'kbx-doc-stats' },
      // P2-14：/docs 里资料与笔记都算一行，不能拿总行数冒充「资料数」。
      h('span', null, counts.sources + ' 份资料'),
      counts.notes ? h('span', { className: 'kbx-muted' }, '· ' + counts.notes + ' 条笔记') : null,
      h('span', { className: 'kbx-doc-stat-dot' }, '·'),
      h('span', null, '已索引 ' + counts.indexed),
      h('span', { className: 'kbx-doc-stat-dot' }, '·'),
      h('span', null, '待处理 ' + counts.pending),
      counts.failed ? h('span', { className: 'kbx-doc-stat-failed' }, '· 失败 ' + counts.failed) : null,
      q || format ? h('span', { className: 'kbx-muted' }, '· 当前筛选 ' + filtered.length + ' 条') : null
    );

    var selectedBlock = selectedDoc
      ? h(
          'div',
          { className: 'kbx-selected' },
          h('span', { className: 'kbx-selected-icon' }, h(KBUI.Icon, { name: 'doc', size: 15 })),
          h(
            'div',
            { className: 'kbx-selected-main' },
            h('div', { className: 'kbx-selected-title', title: selectedDoc.title || selectedDoc.slug }, selectedDoc.title || selectedDoc.slug || selectedDoc.doc_id),
            h(
              'div',
              { className: 'kbx-selected-meta' },
              h('span', { className: 'kbx-mono' }, selectedDoc.slug || '—'),
              h('span', null, String(selectedDoc.format || 'md').toUpperCase()),
              h('span', null, (selectedDoc.pages || 0) + ' 页'),
              h('span', null, fmtNum(selectedDoc.chars) + ' 字符'),
              h('span', null, '更新于 ' + fmtTime(selectedDoc.updated_at))
            )
          ),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'ghost',
              icon: 'close',
              title: '取消选中',
              onClick: function () {
                setSelectedId(null);
              }
            }
          )
        )
      : null;

    var listBody;
    if (docsState.loading && !docsState.data) {
      listBody = h(KBUI.Loading, { text: '正在读取资料列表…' });
    } else if (docsState.error) {
      listBody = h(KBUI.ErrorBox, { error: docsState.error, onRetry: docsState.reload });
    } else if (!allDocs.length) {
      listBody = h(KBUI.Empty, {
        icon: 'book',
        title: '还没有资料',
        desc: '把 md / txt / pdf 拖进上面的区域，或点「上传资料」。',
        action: h(
          KBUI.Btn,
          {
            size: 'sm',
            icon: 'upload',
            onClick: function () {
              if (fileRef.current) fileRef.current.click();
            }
          },
          '选择文件'
        )
      });
    } else if (!filtered.length) {
      listBody = h(KBUI.Empty, {
        icon: 'filter',
        title: '没有匹配的资料',
        desc: '换个关键词或格式筛选试试。'
      });
    } else {
      listBody = h(
        'div',
        { className: 'kbx-doc-table', role: 'table', 'aria-label': '资料列表' },
        h(
          'div',
          { className: 'kbx-doc-thead', role: 'row' },
          h('div', { className: 'kbx-doc-cell kbx-doc-titlecell', role: 'columnheader' }, '标题'),
          h('div', { className: 'kbx-doc-cell', role: 'columnheader' }, 'slug'),
          h('div', { className: 'kbx-doc-cell', role: 'columnheader' }, '格式'),
          h('div', { className: 'kbx-doc-cell', role: 'columnheader' }, '页数'),
          h('div', { className: 'kbx-doc-cell', role: 'columnheader' }, '字符数'),
          h('div', { className: 'kbx-doc-cell', role: 'columnheader' }, '状态'),
          h('div', { className: 'kbx-doc-cell', role: 'columnheader' }, '更新时间'),
          h('div', { className: 'kbx-doc-cell kbx-doc-actions', role: 'columnheader' }, '操作')
        ),
        shownDocs.map(function (d) {
          var st = docStatus(d.status);
          var ocr = ocrMap[d.doc_id] || null;
          return h(
            'div',
            {
              key: d.doc_id,
              className: KBUI.cls('kbx-doc-row', selectedId === d.doc_id && 'kbx-doc-row-active'),
              role: 'row',
              tabIndex: 0,
              'aria-selected': selectedId === d.doc_id,
              onClick: function () {
                selectRow(d);
              },
              onKeyDown: function (ev) {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  selectRow(d);
                }
              }
            },
            h(
              'div',
              { className: 'kbx-doc-cell kbx-doc-titlecell', role: 'cell', 'data-label': '标题' },
              h('div', { className: 'kbx-doc-title', title: d.title || d.slug }, d.title || d.slug || d.doc_id),
              h(
                'div',
                { className: 'kbx-doc-subtags' },
                d.duplicate_of ? h(KBUI.Tag, { kind: 'warn' }, '重复 · 同 ' + d.duplicate_of) : null,
                d.line_id ? h(KBUI.Tag, null, '学习线 ' + d.line_id) : null
              )
            ),
            h('div', { className: 'kbx-doc-cell kbx-mono', role: 'cell', 'data-label': 'slug', title: d.slug || '' }, d.slug || '—'),
            h('div', { className: 'kbx-doc-cell', role: 'cell', 'data-label': '格式' }, String(d.format || 'md').toUpperCase()),
            h('div', { className: 'kbx-doc-cell', role: 'cell', 'data-label': '页数' }, d.pages ? d.pages + ' 页' : '—'),
            h('div', { className: 'kbx-doc-cell', role: 'cell', 'data-label': '字符数' }, d.chars ? fmtNum(d.chars) + ' 字' : '—'),
            h(
              'div',
              { className: 'kbx-doc-cell', role: 'cell', 'data-label': '状态' },
              h(KBUI.Tag, st.kind ? { kind: st.kind } : null, st.text)
            ),
            h('div', { className: 'kbx-doc-cell kbx-doc-time', role: 'cell', 'data-label': '更新时间' }, fmtTime(d.updated_at)),
            h(
              'div',
              { className: 'kbx-doc-cell kbx-doc-actions', role: 'cell', 'data-label': '操作' },
              d.status === 'needs_ocr' && ocr
                ? h(
                    'span',
                    { className: 'kbx-doc-ocr-run', title: ocr.message || 'OCR 进行中' },
                    h(KBUI.Icon, { name: 'refresh', size: 13 }),
                    h(
                      'span',
                      null,
                      ocr.total
                        ? 'OCR ' + ocr.progress + '/' + ocr.total
                        : ocr.state === 'queued'
                          ? 'OCR 排队中'
                          : 'OCR 准备中'
                    )
                  )
                : d.status === 'needs_ocr'
                  ? h(KBUI.Btn, {
                      size: 'sm',
                      kind: 'primary',
                      icon: 'text',
                      title: '这份 PDF 没有文本层，跑一次 OCR 生成可检索正文（可以在后台跑，切走也不会停）',
                      onClick: function (ev) {
                        ev.stopPropagation();
                        setOcrTarget(d);
                      }
                    }, 'OCR')
                  : null,
              h(KBUI.Btn, {
                size: 'sm',
                kind: 'ghost',
                icon: 'trash',
                title: '移到回收站',
                onClick: function (ev) {
                  ev.stopPropagation();
                  setDeleteTarget(d);
                }
              })
            )
          );
        })
      );
    }

    var docsRemaining = Math.max(0, filtered.length - shownDocs.length);
    var loadMoreBlock = docsRemaining
      ? h(
          'div',
          { className: 'kbx-loadmore' },
          h('span', { className: 'kbx-muted' }, tmpl(t('state.remaining', '还有 {n} 条未显示'), { n: docsRemaining })),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              icon: 'arrow',
              onClick: function () {
                setDocShown(docShown + DOC_PAGE_SIZE);
              }
            },
            t('action.loadMore', '加载更多')
          )
        )
      : null;

    return h(
      'div',
      { className: 'kbx kbx-sources' },
      toolbar,
      statsLine,
      dropzone,
      uploadsBlock,
      selectedBlock,
      listBody,
      loadMoreBlock,
      deleteTarget
        ? h(KBUI.Confirm, {
            title: '移到回收站',
            desc:
              '「' +
              (deleteTarget.title || deleteTarget.slug || deleteTarget.doc_id) +
              '」将从资料列表移除，文件会被移到仓库的 .kb-butler/trash/，需要时可以恢复。',
            okText: '移到回收站',
            cancelText: '取消',
            danger: true,
            loading: deleting,
            onCancel: function () {
              if (!deleting) setDeleteTarget(null);
            },
            onOk: doDelete
          })
        : null,
      ocrTarget
        ? h(KBUI.Confirm, {
            title: '开始 OCR',
            desc:
              '「' +
              (ocrTarget.title || ocrTarget.slug || ocrTarget.doc_id) +
              '」没有文本层（扫描件），需要 OCR 才能检索。' +
              (ocrTarget.pages ? '共 ' + ocrTarget.pages + ' 页，' : '') +
              '识别在后台进行，可以切走继续别的工作，回来能看到进度；整理好的正文会替换原来的「需 OCR」状态。',
            okText: '开始 OCR',
            cancelText: '取消',
            loading: false,
            onCancel: function () {
              setOcrTarget(null);
            },
            onOk: function () {
              startOcr(ocrTarget);
            }
          })
        : null
    );
  }

  // ================================================================
  // 笔记
  // ================================================================
  function NewNoteForm(props) {
    var [title, setTitle] = useState('');
    var [type, setType] = useState('concept');
    var [line, setLine] = useState('');
    var [tags, setTags] = useState('');
    var [body, setBody] = useState('');
    var [saving, setSaving] = useState(false);

    function submit() {
      if (!title.trim()) {
        toast('warn', '标题不能为空');
        return;
      }
      setSaving(true);
      var payload = {
        store: props.store,
        title: title.trim(),
        body: body,
        type: type,
        line: line || undefined,
        tags: parseTags(tags)
      };
      KBApi.req('POST', '/collections/' + enc(props.collection) + '/notes', payload).then(
        function (res) {
          setSaving(false);
          props.onCreated(res);
        },
        function (err) {
          setSaving(false);
          toast('err', errText(err));
        }
      );
    }

    return h(
      'div',
      { className: 'kbx-new-note' },
      h(
        KBUI.Field,
        { label: '标题', required: true },
        h(KBUI.Input, { value: title, placeholder: '例：半终止里的 4-3 延留', onChange: setTitle })
      ),
      h(
        'div',
        { className: 'kbx-form-row' },
        h(
          KBUI.Field,
          { label: '类型' },
          h(KBUI.Select, { value: type, options: TYPE_OPTIONS.slice(1), onChange: setType })
        ),
        h(
          KBUI.Field,
          { label: '学习线' },
          h(KBUI.Select, {
            value: line,
            placeholder: '不归档到学习线',
            options: props.lineOptions || [],
            onChange: setLine
          })
        )
      ),
      h(
        KBUI.Field,
        { label: '标签', hint: '用逗号或空格分隔，例如 cadence, suspension' },
        h(KBUI.Input, { value: tags, placeholder: 'cadence, suspension', onChange: setTags })
      ),
      h(
        KBUI.Field,
        { label: '正文' },
        h(KBUI.Textarea, { value: body, rows: 10, placeholder: '用 Markdown 写；引用写成 [[C011#p49]]。', onChange: setBody })
      ),
      h(
        'div',
        { className: 'kbx-form-actions' },
        h(KBUI.Btn, { onClick: props.onClose, disabled: saving }, '取消'),
        h(KBUI.Btn, { kind: 'primary', loading: saving, onClick: submit }, '创建笔记')
      )
    );
  }

  function Notes(props) {
    var collection = props.collection || props.collectionId || props.collection_id || '';
    var store = props.store || props.storeId || props.store_id;
    var refreshTick = props.refreshTick;

    var [qInput, setQInput] = useState('');
    var [q, setQ] = useState('');
    var [lineFilter, setLineFilter] = useState('');
    var [typeFilter, setTypeFilter] = useState('');
    var [selectedId, setSelectedId] = useState(null);
    var [detail, setDetail] = useState({ loading: false, error: null, data: null });
    var [mode, setMode] = useState('read');
    var [editTab, setEditTab] = useState('edit');
    var [draft, setDraft] = useState('');
    var [saving, setSaving] = useState(false);
    var [conflict, setConflict] = useState(false);
    var [creating, setCreating] = useState(false);
    var [citePreview, setCitePreview] = useState(null);

    var alive = useAlive();
    var detailSeq = useRef(0);

    function notesPath() {
      return (
        '/collections/' +
        enc(collection) +
        '/notes' +
        KBApi.qs({ store: store, line: lineFilter, type: typeFilter, q: q, limit: NOTE_PAGE_SIZE, offset: 0 })
      );
    }

    var notesState = KBUI.useAsync(
      function () {
        if (!collection) return Promise.resolve({ notes: [], total: 0 });
        return KBApi.req('GET', notesPath());
      },
      [collection, store, lineFilter, typeFilter, q, refreshTick]
    );

    var linesState = KBUI.useAsync(
      function () {
        if (!collection) return Promise.resolve({ lines: [] });
        return KBApi.req(
          'GET',
          '/collections/' + enc(collection) + '/lines' + KBApi.qs({ store: store, limit: LINE_PAGE_SIZE, offset: 0 })
        );
      },
      [collection, store, refreshTick]
    );

    useEffect(function () {
      var id = setTimeout(function () {
        setQ(qInput.trim());
      }, 300);
      return function () {
        clearTimeout(id);
      };
    }, [qInput]);

    // 搜索 / 引用记录的待打开笔记
    useEffect(function () {
      var p = pending.note;
      if (!p || !collection) return;
      pending.note = null;
      if (p.noteId) loadNote(p.noteId);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (!collection) {
      return h(KBUI.Empty, {
        icon: 'folder',
        title: '还没有选择 collection',
        desc: '先在顶部选择一个 collection，再查看笔记。'
      });
    }

    var lineList = (linesState.data && linesState.data.lines) || [];
    var lineFilterOptions = [{ value: '', label: '全部学习线' }].concat(
      lineList.map(function (l) {
        return { value: l.line_id, label: l.title || l.line_id };
      })
    );
    var lineFormOptions = lineList.map(function (l) {
      return { value: l.line_id, label: l.title || l.line_id };
    });

    function loadNote(noteId) {
      var seq = ++detailSeq.current;
      setSelectedId(noteId);
      setDetail({ loading: true, error: null, data: null });
      setMode('read');
      setConflict(false);
      KBApi.req('GET', '/notes/' + enc(noteId) + KBApi.qs({ store: store, collection: collection })).then(
        function (data) {
          if (alive.current && seq === detailSeq.current) setDetail({ loading: false, error: null, data: data });
        },
        function (err) {
          if (alive.current && seq === detailSeq.current) setDetail({ loading: false, error: err, data: null });
        }
      );
    }

    function beginEdit() {
      if (!detail.data) return;
      setDraft(detail.data.body || '');
      setEditTab('edit');
      setMode('edit');
      setConflict(false);
    }

    function cancelEdit() {
      setMode('read');
      setConflict(false);
    }

    function saveNote() {
      if (!detail.data) return;
      setSaving(true);
      setConflict(false);
      KBApi.req('PATCH', '/notes/' + enc(detail.data.note_id), {
        store: store,
        body: draft,
        base_rev: detail.data.rev
      }).then(
        function (res) {
          if (!alive.current) return;
          setSaving(false);
          var next = Object.assign({}, detail.data, { body: draft, rev: res && res.rev !== undefined ? res.rev : detail.data.rev + 1 });
          setDetail({ loading: false, error: null, data: next });
          setMode('read');
          toast('ok', '已保存（rev ' + next.rev + '）');
          notesState.reload();
        },
        function (err) {
          if (!alive.current) return;
          setSaving(false);
          if (isConflict(err)) setConflict(true);
          else toast('err', errText(err));
        }
      );
    }

    function refreshAfterConflict() {
      if (!detail.data) return;
      var noteId = detail.data.note_id;
      KBApi.req('GET', '/notes/' + enc(noteId) + KBApi.qs({ store: store, collection: collection })).then(
        function (data) {
          if (!alive.current) return;
          setDetail({ loading: false, error: null, data: data });
          setConflict(false);
          toast('ok', '已载入最新版本 rev ' + data.rev + '，你的修改仍在编辑框里。');
          notesState.reload();
        },
        function (err) {
          toast('err', errText(err));
        }
      );
    }

    function onCiteClick(raw) {
      var cite = parseCite(raw);
      if (!cite) return;
      // 无页码、无标题锚点的 [[slug]] 优先当作笔记链接；找不到笔记再按资料 slug 查原文。
      if (!cite.page && !cite.heading && cite.slug) {
        var list = (notesState.data && notesState.data.notes) || [];
        for (var i = 0; i < list.length; i += 1) {
          if (list[i].slug === cite.slug || list[i].note_id === cite.slug) {
            loadNote(list[i].note_id);
            return;
          }
        }
      }
      setCitePreview({ slug: cite.slug, page: cite.page, heading: cite.heading });
    }

    function onMarkdownClick(ev) {
      var node = ev.target;
      while (node && node !== ev.currentTarget) {
        if (node.classList && node.classList.contains('kb-cite')) {
          var raw = node.getAttribute('data-cite');
          ev.preventDefault();
          if (raw) onCiteClick(raw);
          return;
        }
        node = node.parentNode;
      }
    }

    function onCreated(res) {
      setCreating(false);
      toast('ok', '已创建笔记');
      notesState.reload();
      if (res && res.note_id) loadNote(res.note_id);
    }

    // ---------- 渲染片段 ----------
    var toolbar = h(
      'div',
      { className: 'kbx-toolbar' },
      h(
        'div',
        { className: 'kbx-tool' },
        h(KBUI.Input, {
          value: qInput,
          placeholder: '搜索笔记标题 / 正文',
          onChange: setQInput,
          onEnter: function () {
            setQ(qInput.trim());
          }
        })
      ),
      h('div', { className: 'kbx-tool kbx-tool-narrow' }, h(KBUI.Select, { value: lineFilter, options: lineFilterOptions, onChange: setLineFilter })),
      h('div', { className: 'kbx-tool kbx-tool-narrow' }, h(KBUI.Select, { value: typeFilter, options: TYPE_OPTIONS, onChange: setTypeFilter })),
      h(
        'div',
        { className: 'kbx-actions' },
        h(
          KBUI.Btn,
          {
            size: 'sm',
            icon: 'refresh',
            onClick: function () {
              notesState.reload();
            }
          },
          '刷新'
        ),
        h(
          KBUI.Btn,
          {
            size: 'sm',
            kind: 'primary',
            icon: 'plus',
            onClick: function () {
              setCreating(true);
            }
          },
          '新建笔记'
        )
      )
    );

    var allNotes = (notesState.data && notesState.data.notes) || [];
    // P2-06：笔记列表窗口，超出部分用「加载更多」展开。
    var [noteShown, setNoteShown] = useState(NOTE_PAGE_SIZE);
    useEffect(
      function () {
        setNoteShown(NOTE_PAGE_SIZE);
      },
      [collection, store, lineFilter, typeFilter, q, refreshTick]
    );
    var shownNotes = allNotes.slice(0, noteShown);
    var listBody;
    if (notesState.loading && !notesState.data) {
      listBody = h(KBUI.Loading, { text: '正在读取笔记…' });
    } else if (notesState.error) {
      listBody = h(KBUI.ErrorBox, { error: notesState.error, onRetry: notesState.reload });
    } else if (!allNotes.length) {
      listBody = h(KBUI.Empty, {
        icon: 'note',
        title: q || lineFilter || typeFilter ? '没有匹配的笔记' : '还没有笔记',
        desc:
          q || lineFilter || typeFilter
            ? '换个关键词，或把筛选条件清空。'
            : '可以点「新建笔记」手写一条，也可以让 agent 用 kb_note_create 写入。',
        action:
          q || lineFilter || typeFilter
            ? null
            : h(
                KBUI.Btn,
                {
                  size: 'sm',
                  icon: 'plus',
                  onClick: function () {
                    setCreating(true);
                  }
                },
                '新建笔记'
              )
      });
    } else {
      listBody = h(
        'div',
        { className: 'kbx-list' },
        shownNotes.map(function (n) {
          var tags = Array.isArray(n.tags) ? n.tags : [];
          return h(
            'div',
            {
              key: n.note_id,
              className: KBUI.cls('kbx-row', selectedId === n.note_id && 'kbx-row-active'),
              role: 'button',
              tabIndex: 0,
              onClick: function () {
                loadNote(n.note_id);
              },
              onKeyDown: function (ev) {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  loadNote(n.note_id);
                }
              }
            },
            h('div', { className: 'kbx-row-title', title: n.title || n.slug }, n.title || n.slug || n.note_id),
            h(
              'div',
              { className: 'kbx-row-meta' },
              n.line ? h('span', { className: 'kbx-mono' }, n.line) : null,
              h('span', null, typeLabel(n.type)),
              n.rev !== undefined ? h('span', null, 'rev ' + n.rev) : null,
              h('span', { className: 'kbx-row-time' }, fmtTime(n.updated_at))
            ),
            tags.length
              ? h(
                  'div',
                  { className: 'kbx-row-tags' },
                  tags.slice(0, 4).map(function (t, i) {
                    return h(KBUI.Tag, { key: i }, '#' + t);
                  })
                )
              : null
          );
        })
      );
    }

    var reader;
    if (!selectedId) {
      reader = h(KBUI.Empty, {
        icon: 'note',
        title: '选择一条笔记',
        desc: '阅读模式按 GitHub 风格渲染 Markdown；「编辑」会切到等宽字体编辑框 + 预览。'
      });
    } else if (detail.loading) {
      reader = h(KBUI.Loading, { text: '正在读取笔记…' });
    } else if (detail.error) {
      reader = h(KBUI.ErrorBox, {
        error: detail.error,
        onRetry: function () {
          if (selectedId) loadNote(selectedId);
        }
      });
    } else if (detail.data && mode === 'edit') {
      reader = h(
        'div',
        { className: 'kbx-note-edit' },
        h(
          'div',
          { className: 'kbx-reader-head' },
          h(
            'div',
            { className: 'kbx-reader-top' },
            h('div', { className: 'kbx-reader-title' }, '编辑：' + (detail.data.title || detail.data.slug)),
            h(
              'div',
              { className: 'kbx-actions' },
              h('span', { className: 'kbx-muted' }, 'base_rev ' + detail.data.rev),
              h(KBUI.Btn, { size: 'sm', onClick: cancelEdit, disabled: saving }, '取消'),
              h(KBUI.Btn, { size: 'sm', kind: 'primary', icon: 'check', loading: saving, onClick: saveNote }, '保存')
            )
          )
        ),
        h(
          'div',
          { className: 'kbx-reader-body' },
          h(KBUI.Tabs, {
            tabs: [
              { key: 'edit', label: '编辑' },
              { key: 'preview', label: '预览' }
            ],
            active: editTab,
            onChange: setEditTab
          }),
          editTab === 'edit'
            ? h(KBUI.Textarea, { value: draft, rows: 20, className: 'kbx-editor', onChange: setDraft })
            : h(
                'div',
                { className: 'kbx-preview' },
                h(MarkdownBody, { source: draft, onClick: onMarkdownClick, empty: '（还没有内容）' })
              ),
          conflict
            ? h(
                'div',
                { className: 'kbx-alert kbx-alert-danger', role: 'alert' },
                h(
                  'div',
                  { className: 'kbx-alert-body' },
                  h('strong', null, '这条笔记已被修改，请刷新后重试'),
                  h(
                    'div',
                    { className: 'kbx-muted' },
                    '服务器上的版本比你的 base_rev 新。刷新会载入最新内容，你在编辑框里的修改会保留，可以再次保存覆盖。'
                  )
                ),
                h(KBUI.Btn, { size: 'sm', icon: 'refresh', onClick: refreshAfterConflict }, '刷新')
              )
            : null
        )
      );
    } else if (detail.data) {
      var note = detail.data;
      var fm = note.frontmatter || {};
      var noteTags = Array.isArray(fm.tags) ? fm.tags : Array.isArray(note.tags) ? note.tags : [];
      var sources = Array.isArray(fm.sources) ? fm.sources : [];
      var rev = note.rev !== undefined && note.rev !== null ? note.rev : fm.rev;
      reader = h(
        'div',
        { className: 'kbx-note' },
        h(
          'div',
          { className: 'kbx-reader-head' },
          h(
            'div',
            { className: 'kbx-reader-top' },
            h('div', { className: 'kbx-reader-title', title: note.title || note.slug }, note.title || note.slug || note.note_id),
            h(
              'div',
              { className: 'kbx-actions' },
              h(KBUI.Btn, { size: 'sm', icon: 'edit', onClick: beginEdit }, '编辑'),
              h(
                KBUI.Btn,
                {
                  size: 'sm',
                  icon: 'refresh',
                  onClick: function () {
                    loadNote(note.note_id);
                  }
                },
                '刷新'
              )
            )
          ),
          h(
            'div',
            { className: 'kbx-meta-row' },
            note.line || fm.line ? h('span', { className: 'kbx-meta-chip' }, '学习线 ' + (note.line || fm.line)) : null,
            h('span', { className: 'kbx-meta-chip' }, typeLabel(note.type || fm.type)),
            rev !== undefined ? h('span', { className: 'kbx-meta-chip' }, 'rev ' + rev) : null,
            h('span', { className: 'kbx-muted' }, '创建 ' + fmtTime(fm.created || note.created_at)),
            h('span', { className: 'kbx-muted' }, '更新 ' + fmtTime(fm.updated || note.updated_at))
          ),
          noteTags.length
            ? h(
                'div',
                { className: 'kbx-chip-row' },
                noteTags.map(function (t, i) {
                  return h(KBUI.Tag, { key: i }, '#' + t);
                })
              )
            : null,
          sources.length
            ? h(
                'div',
                { className: 'kbx-chip-row' },
                h('span', { className: 'kbx-muted' }, '来源'),
                sources.map(function (s, i) {
                  var c = parseCite(s);
                  return h(CiteChip, {
                    key: i,
                    cite: s,
                    label: citeLabel(c) || String(s),
                    onClick: onCiteClick
                  });
                })
              )
            : null
        ),
        h(
          'div',
          { className: 'kbx-reader-body' },
          h(MarkdownBody, {
            source: note.body,
            onClick: onMarkdownClick,
            empty: '这条笔记还没有正文。'
          })
        )
      );
    }

    var notesRemaining = Math.max(0, allNotes.length - shownNotes.length);
    var notesLoadMore = notesRemaining
      ? h(
          'div',
          { className: 'kbx-loadmore' },
          h('span', { className: 'kbx-muted' }, tmpl(t('state.remaining', '还有 {n} 条未显示'), { n: notesRemaining })),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              icon: 'arrow',
              onClick: function () {
                setNoteShown(noteShown + NOTE_PAGE_SIZE);
              }
            },
            t('action.loadMore', '加载更多')
          )
        )
      : null;

    return h(
      'div',
      { className: 'kbx kbx-notes' },
      toolbar,
      h(
        'div',
        { className: 'kbx-split' },
        h('div', { className: 'kbx-pane kbx-listpane' }, listBody, notesLoadMore),
        h('div', { className: 'kbx-pane kbx-reader' }, reader)
      ),
      creating
        ? h(
            KBUI.Modal,
            {
              title: '新建笔记',
              width: 640,
              onClose: function () {
                setCreating(false);
              }
            },
            h(NewNoteForm, {
              collection: collection,
              store: store,
              lineOptions: lineFormOptions,
              onClose: function () {
                setCreating(false);
              },
              onCreated: onCreated
            })
          )
        : null,
      citePreview
        ? h(DocPreview, {
            open: true,
            store: store,
            collection: collection,
            slug: citePreview.slug,
            page: citePreview.page,
            heading: citePreview.heading,
            onClose: function () {
              setCitePreview(null);
            }
          })
        : null
    );
  }

  // ================================================================
  // 学习线
  // ================================================================
  function AppendForm(props) {
    var [kind, setKind] = useState('open_question');
    var [text, setText] = useState('');
    var [date, setDate] = useState(today());
    var [busy, setBusy] = useState(false);

    var PLACEHOLDER = {
      open_question: '还没弄明白的问题',
      next_action: '下一步要做的事',
      mastered: '已经掌握的主题'
    };

    function submit() {
      var value = text.trim();
      if (!value) {
        toast('warn', '请先填写内容');
        return;
      }
      var patch;
      var okText;
      if (kind === 'open_question') {
        patch = { open_questions: [{ question: value, since: date || today() }] };
        okText = '已追加待解决问题';
      } else if (kind === 'next_action') {
        var action = { action: value };
        if (date) action.due = date;
        patch = { next_actions: [action] };
        okText = '已追加下一步';
      } else {
        patch = { mastered: [{ topic: value, date: date || today() }] };
        okText = '已追加已掌握主题';
      }
      var p = props.onAppend(patch, okText);
      if (p && typeof p.then === 'function') {
        setBusy(true);
        p.then(
          function () {
            setBusy(false);
            setText('');
          },
          function () {
            setBusy(false);
          }
        );
      }
    }

    return h(
      'div',
      { className: 'kbx-append' },
      h(KBUI.Tabs, {
        tabs: [
          { key: 'open_question', label: '待解决' },
          { key: 'next_action', label: '下一步' },
          { key: 'mastered', label: '已掌握' }
        ],
        active: kind,
        onChange: setKind
      }),
      h(
        'div',
        { className: 'kbx-append-row' },
        h(
          'div',
          { className: 'kbx-append-text' },
          h(KBUI.Input, {
            value: text,
            placeholder: PLACEHOLDER[kind],
            onChange: setText,
            onEnter: submit
          })
        ),
        h('div', { className: 'kbx-append-date' }, h(KBUI.Input, { value: date, type: 'date', onChange: setDate })),
        h(KBUI.Btn, { kind: 'primary', size: 'sm', loading: busy || !!props.saving, onClick: submit }, '追加')
      ),
      h(
        'div',
        { className: 'kbx-muted kbx-append-hint' },
        kind === 'open_question'
          ? '记录卡住的问题；since 是它出现的日期。'
          : kind === 'next_action'
          ? '写具体动作（带书名和页码），due 可以留空。'
          : '只记录真正能复述、能应用的主题。'
      )
    );
  }

  function Lines(props) {
    var collection = props.collection || props.collectionId || props.collection_id || '';
    var store = props.store || props.storeId || props.store_id;
    var refreshTick = props.refreshTick;

    var [selectedId, setSelectedId] = useState(null);
    var [line, setLine] = useState(null);
    var [loading, setLoading] = useState(false);
    var [error, setError] = useState(null);
    var [conflict, setConflict] = useState(false);
    var [saving, setSaving] = useState(false);
    var [docPreview, setDocPreview] = useState(null);

    var alive = useAlive();
    var seq = useRef(0);

    var linesState = KBUI.useAsync(
      function () {
        if (!collection) return Promise.resolve({ lines: [] });
        return KBApi.req(
          'GET',
          '/collections/' + enc(collection) + '/lines' + KBApi.qs({ store: store, limit: LINE_PAGE_SIZE, offset: 0 })
        );
      },
      [collection, store, refreshTick]
    );

    // P2-06：学习线列表窗口，超出部分用「加载更多」展开。
    var [lineShown, setLineShown] = useState(LINE_PAGE_SIZE);
    useEffect(
      function () {
        setLineShown(LINE_PAGE_SIZE);
      },
      [collection, store, refreshTick]
    );

    if (!collection) {
      return h(KBUI.Empty, {
        icon: 'folder',
        title: '还没有选择 collection',
        desc: '先在顶部选择一个 collection，再查看学习线。'
      });
    }

    function loadLine(lineId) {
      var my = ++seq.current;
      setSelectedId(lineId);
      setLoading(true);
      setError(null);
      setConflict(false);
      KBApi.req('GET', '/lines/' + enc(lineId) + KBApi.qs({ store: store, collection: collection })).then(
        function (data) {
          if (!alive.current || my !== seq.current) return;
          setLine(data);
          setLoading(false);
        },
        function (err) {
          if (!alive.current || my !== seq.current) return;
          setError(err);
          setLoading(false);
        }
      );
    }

    function closeDetail() {
      seq.current += 1;
      setSelectedId(null);
      setLine(null);
      setError(null);
      setConflict(false);
    }

    function patchLine(patch, okText) {
      if (!line) return Promise.reject(new Error('没有选中的学习线'));
      setSaving(true);
      setConflict(false);
      return KBApi.req('PATCH', '/lines/' + enc(line.line_id), {
        store: store,
        collection: collection,
        rev: line.rev,
        patch: patch
      }).then(
        function (data) {
          if (alive.current) {
            setSaving(false);
            setLine(data);
            toast('ok', okText || '已更新');
            linesState.reload();
          }
        },
        function (err) {
          if (!alive.current) return Promise.reject(err);
          setSaving(false);
          if (isConflict(err)) {
            setConflict(true);
          } else {
            toast('err', errText(err));
          }
          return Promise.reject(err);
        }
      );
    }

    function openCurrent(current) {
      if (!current) return;
      setDocPreview({
        docId: current.doc_id || null,
        slug: current.slug || null,
        page: current.page,
        heading: current.heading || null
      });
    }

    // ---------- 详情 ----------
    var detailView = null;
    if (selectedId) {
      if (loading && !line) {
        detailView = h(KBUI.Loading, { text: '正在读取学习线…' });
      } else if (error) {
        detailView = h(KBUI.ErrorBox, {
          error: error,
          onRetry: function () {
            loadLine(selectedId);
          }
        });
      } else if (line) {
        var st = lineStatus(line.status);
        var current = line.current;
        var milestones = line.milestones || [];
        var doneCount = milestones.filter(function (m) {
          return m && m.done;
        }).length;
        detailView = h(
          'div',
          { className: 'kbx-line-detail' },
          conflict
            ? h(
                'div',
                { className: 'kbx-alert kbx-alert-danger', role: 'alert' },
                h(
                  'div',
                  { className: 'kbx-alert-body' },
                  h('strong', null, '这条学习线已被修改，请刷新后重试'),
                  h('div', { className: 'kbx-muted' }, '你刚才的追加没有保存。刷新会载入最新 rev，然后可以再次提交。')
                ),
                h(
                  KBUI.Btn,
                  {
                    size: 'sm',
                    icon: 'refresh',
                    onClick: function () {
                      loadLine(line.line_id);
                    }
                  },
                  '刷新'
                )
              )
            : null,
          h(
            'div',
            { className: 'kbx-reader-head' },
            h(
              'div',
              { className: 'kbx-reader-top' },
              h(
                'div',
                { className: 'kbx-actions' },
                h(KBUI.Btn, { size: 'sm', icon: 'back', onClick: closeDetail }, '返回'),
                h('div', { className: 'kbx-reader-title' }, line.title || line.line_id),
                h(KBUI.Tag, st.kind ? { kind: st.kind } : null, st.text),
                h('span', { className: 'kbx-meta-chip' }, 'rev ' + (line.rev !== undefined ? line.rev : '—'))
              ),
              h(
                'div',
                { className: 'kbx-actions' },
                h(
                  KBUI.Btn,
                  {
                    size: 'sm',
                    icon: 'refresh',
                    onClick: function () {
                      loadLine(line.line_id);
                    }
                  },
                  '刷新'
                )
              )
            ),
            h(
              'div',
              { className: 'kbx-meta-row' },
              h('span', { className: 'kbx-mono' }, line.line_id || ''),
              line.collection ? h('span', { className: 'kbx-muted' }, 'collection ' + line.collection) : null,
              h('span', { className: 'kbx-muted' }, '更新 ' + fmtTime(line.updated_at))
            )
          ),
          h(
            'div',
            { className: 'kbx-reader-body' },
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '目标'),
              line.goal
                ? h('p', { className: 'kbx-text' }, line.goal)
                : h('p', { className: 'kbx-muted' }, '还没有写目标。')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '当前进度'),
              current
                ? h(
                    'div',
                    { className: 'kbx-current' },
                    h(
                      'div',
                      { className: 'kbx-current-main' },
                      h(
                        'div',
                        null,
                        h('span', { className: 'kbx-mono' }, current.slug || current.doc_id || ''),
                        current.page !== undefined && current.page !== null
                          ? h('span', { className: 'kbx-meta-chip' }, 'p.' + current.page)
                          : null
                      ),
                      current.heading ? h('div', { className: 'kbx-muted' }, current.heading) : null
                    ),
                    h(KBUI.Btn, { size: 'sm', icon: 'external', onClick: function () { openCurrent(current); } }, '打开资料')
                  )
                : h('p', { className: 'kbx-muted' }, '还没有设置当前进度。')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '待解决的问题'),
              (line.open_questions || []).length
                ? h(
                    'ul',
                    { className: 'kbx-items' },
                    (line.open_questions || []).map(function (q, i) {
                      return h(
                        'li',
                        { key: i, className: 'kbx-item' },
                        h('div', { className: 'kbx-item-main' }, q.question || q.topic || String(q)),
                        q.since ? h('div', { className: 'kbx-item-sub' }, 'since ' + q.since) : null
                      );
                    })
                  )
                : h('p', { className: 'kbx-muted' }, '暂无')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '下一步'),
              (line.next_actions || []).length
                ? h(
                    'ul',
                    { className: 'kbx-items' },
                    (line.next_actions || []).map(function (a, i) {
                      return h(
                        'li',
                        { key: i, className: 'kbx-item' },
                        h('div', { className: 'kbx-item-main' }, a.action || String(a)),
                        a.due ? h('div', { className: 'kbx-item-sub' }, 'due ' + a.due) : null
                      );
                    })
                  )
                : h('p', { className: 'kbx-muted' }, '暂无')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '已掌握'),
              (line.mastered || []).length
                ? h(
                    'ul',
                    { className: 'kbx-items' },
                    (line.mastered || []).map(function (m, i) {
                      return h(
                        'li',
                        { key: i, className: 'kbx-item' },
                        h('div', { className: 'kbx-item-main' }, m.topic || String(m)),
                        h(
                          'div',
                          { className: 'kbx-item-sub' },
                          [m.date ? 'date ' + m.date : null, m.note_id ? 'note ' + m.note_id : null]
                            .filter(Boolean)
                            .join(' · ')
                        )
                      );
                    })
                  )
                : h('p', { className: 'kbx-muted' }, '暂无')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '复习队列'),
              (line.review_queue || []).length
                ? h(
                    'ul',
                    { className: 'kbx-items' },
                    (line.review_queue || []).map(function (r, i) {
                      return h(
                        'li',
                        { key: i, className: 'kbx-item' },
                        h('div', { className: 'kbx-item-main' }, r.topic || String(r)),
                        h(
                          'div',
                          { className: 'kbx-item-sub' },
                          r.due ? 'due ' + r.due : '',
                          r.source ? ' · ' + r.source : ''
                        )
                      );
                    })
                  )
                : h('p', { className: 'kbx-muted' }, '暂无')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h(
                'h4',
                { className: 'kbx-block-title' },
                '里程碑',
                h('span', { className: 'kbx-muted kbx-block-note' }, '完成 ' + doneCount + ' / ' + milestones.length)
              ),
              milestones.length
                ? h(
                    'div',
                    { className: 'kbx-milestones' },
                    milestones.map(function (m, i) {
                      return h(
                        'div',
                        { key: i, className: KBUI.cls('kbx-milestone', m.done && 'kbx-milestone-done') },
                        h(KBUI.Icon, { name: m.done ? 'check' : 'clock', size: 14 }),
                        h('span', null, m.title || String(m))
                      );
                    })
                  )
                : h('p', { className: 'kbx-muted' }, '暂无')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '会话记录'),
              (line.sessions || []).length
                ? h(
                    'ul',
                    { className: 'kbx-items' },
                    (line.sessions || []).map(function (s, i) {
                      return h(
                        'li',
                        { key: i, className: 'kbx-item' },
                        h(
                          'div',
                          { className: 'kbx-session' },
                          h('div', { className: 'kbx-item-main' }, s.summary || '（没有写摘要）'),
                          h('div', { className: 'kbx-item-sub' }, s.date || '')
                        ),
                        s.note_id
                          ? h(CiteChip, {
                              cite: s.note_id,
                              label: s.note_id,
                              title: '打开这条会话笔记',
                              onClick: function (raw) {
                                if (!openNoteNav(props, raw)) {
                                  toast('ok', '已记下笔记 ' + raw + '，打开「笔记」视图即可查看。');
                                }
                              }
                            })
                          : null
                      );
                    })
                  )
                : h('p', { className: 'kbx-muted' }, '暂无')
            ),
            h(
              'section',
              { className: 'kbx-block' },
              h('h4', { className: 'kbx-block-title' }, '追加记录'),
              h(AppendForm, { saving: saving, onAppend: patchLine })
            )
          )
        );
      }
    }

    // ---------- 列表 ----------
    var listView;
    if (linesState.loading && !linesState.data) {
      listView = h(KBUI.Loading, { text: '正在读取学习线…' });
    } else if (linesState.error) {
      listView = h(KBUI.ErrorBox, { error: linesState.error, onRetry: linesState.reload });
    } else {
      var allLines = (linesState.data && linesState.data.lines) || [];
      var shownLines = allLines.slice(0, lineShown);
      if (!allLines.length) {
        listView = h(KBUI.Empty, {
          icon: 'line',
          title: '还没有学习线',
          desc: '学习线由 agent 或 MCP 的 kb_line_create 创建；创建后会显示目标、当前进度和下一步。'
        });
      } else {
        listView = h(
          'div',
          { className: 'kbx-line-grid' },
          shownLines.map(function (l) {
            var st = lineStatus(l.status);
            var cur = l.current || null;
            return h(
              'div',
              {
                key: l.line_id,
                className: KBUI.cls('kbx-line-card', selectedId === l.line_id && 'kbx-line-card-active'),
                role: 'button',
                tabIndex: 0,
                onClick: function () {
                  loadLine(l.line_id);
                },
                onKeyDown: function (ev) {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    loadLine(l.line_id);
                  }
                }
              },
              h(
                'div',
                { className: 'kbx-line-head' },
                h('div', { className: 'kbx-line-title' }, l.title || l.line_id),
                h(KBUI.Tag, st.kind ? { kind: st.kind } : null, st.text)
              ),
              cur
                ? h(
                    'div',
                    { className: 'kbx-line-current' },
                    h('span', { className: 'kbx-mono' }, cur.slug || cur.doc_id || ''),
                    cur.page !== undefined && cur.page !== null ? h('span', { className: 'kbx-meta-chip' }, 'p.' + cur.page) : null
                  )
                : h('div', { className: 'kbx-muted' }, '还没有设置当前进度'),
              h(
                'div',
                { className: 'kbx-line-counts' },
                h('span', null, '下一步 ' + countOf(l.next_actions) + ' 条'),
                l.mastered_count !== undefined ? h('span', null, '已掌握 ' + l.mastered_count) : null,
                l.open_questions_count !== undefined ? h('span', null, '待解决 ' + l.open_questions_count) : null
              ),
              h('div', { className: 'kbx-line-foot' }, fmtTime(l.updated_at))
            );
          })
        );
      }
    }

    var lineRemaining = Math.max(0, ((linesState.data && linesState.data.lines) || []).length - lineShown);
    var lineLoadMore = lineRemaining
      ? h(
          'div',
          { className: 'kbx-loadmore' },
          h('span', { className: 'kbx-muted' }, tmpl(t('state.remaining', '还有 {n} 条未显示'), { n: lineRemaining })),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              icon: 'arrow',
              onClick: function () {
                setLineShown(lineShown + LINE_PAGE_SIZE);
              }
            },
            t('action.loadMore', '加载更多')
          )
        )
      : null;

    return h(
      'div',
      { className: 'kbx kbx-lines' },
      selectedId
        ? detailView
        : h(
            'div',
            null,
            h(
              'div',
              { className: 'kbx-toolbar kbx-toolbar-plain' },
              h(
                'div',
                { className: 'kbx-toolbar-title' },
                h('h3', { className: 'kbx-title' }, '学习线'),
                h('span', { className: 'kbx-muted' }, '目标、当前进度、下一步；不显示推算出来的百分比。')
              ),
              h(
                'div',
                { className: 'kbx-actions' },
                h(
                  KBUI.Btn,
                  {
                    size: 'sm',
                    icon: 'refresh',
                    onClick: function () {
                      linesState.reload();
                    }
                  },
                  '刷新'
                )
              )
            ),
            listView,
            lineLoadMore
          ),
      docPreview
        ? h(DocPreview, {
            open: true,
            store: store,
            collection: collection,
            docId: docPreview.docId,
            slug: docPreview.slug,
            page: docPreview.page,
            heading: docPreview.heading,
            onClose: function () {
              setDocPreview(null);
            }
          })
        : null
    );
  }

  // ================================================================
  // 搜索
  // ================================================================
  function Search(props) {
    var collection = props.collection || props.collectionId || props.collection_id || '';
    var store = props.store || props.storeId || props.store_id;

    var [q, setQ] = useState('');
    var [target, setTarget] = useState('all');
    var [state, setState] = useState({ loading: false, error: null, data: null, term: '' });
    var [preview, setPreview] = useState({ loading: false, error: null, data: null, kind: null, meta: null });
    var [docPreview, setDocPreview] = useState(null);

    var reqSeq = useRef(0);
    var lastQuery = useRef('');
    var rootRef = useRef(null);
    var alive = useAlive();

    useEffect(function () {
      if (!props.autoFocus || !rootRef.current) return;
      var input = rootRef.current.querySelector('.kbx-search-form input');
      if (input && typeof input.focus === 'function') input.focus();
    }, [props.autoFocus, props.focusToken]);

    function runSearch(term, targetValue) {
      var text = String(term === undefined || term === null ? '' : term).trim();
      if (!text) {
        toast('warn', '请输入搜索词');
        return;
      }
      if (!collection) return;
      var seq = ++reqSeq.current;
      lastQuery.current = text;
      setPreview({ loading: false, error: null, data: null, kind: null, meta: null });
      setState({ loading: true, error: null, data: null, term: text });
      KBApi.req(
        'GET',
        '/collections/' +
          enc(collection) +
          '/search' +
          KBApi.qs({ store: store, q: text, k: 8, target: targetValue || 'all' })
      ).then(
        function (data) {
          if (!alive.current || seq !== reqSeq.current) return;
          setState({ loading: false, error: null, data: data, term: text });
        },
        function (err) {
          if (!alive.current || seq !== reqSeq.current) return;
          if (err && err.code === 'no_match') {
            setState({ loading: false, error: null, data: { results: [] }, term: text });
            return;
          }
          setState({ loading: false, error: err, data: null, term: text });
        }
      );
    }

    if (!collection) {
      return h(KBUI.Empty, {
        icon: 'folder',
        title: '还没有选择 collection',
        desc: '先在顶部选择一个 collection，再搜索。'
      });
    }

    function changeTarget(value) {
      setTarget(value);
      if (lastQuery.current) runSearch(lastQuery.current, value);
    }

    function openResult(result) {
      if (!result) return;
      var isNote = result.kind === 'note';
      var id = isNote ? result.note_id || result.doc_id : result.doc_id;
      if (!id) return;
      setPreview({ loading: true, error: null, data: null, kind: result.kind, meta: result });
      KBApi.req(
        'GET',
        (isNote ? '/notes/' : '/docs/') + enc(id) + KBApi.qs({ store: store, collection: collection })
      ).then(
        function (data) {
          if (!alive.current) return;
          setPreview({ loading: false, error: null, data: data, kind: result.kind, meta: result });
        },
        function (err) {
          if (!alive.current) return;
          setPreview({ loading: false, error: err, data: null, kind: result.kind, meta: result });
        }
      );
    }

    function openInView(result) {
      if (result.kind === 'note') {
        if (!openNoteNav(props, result.note_id || result.doc_id)) {
          openResult(result);
        }
        return;
      }
      openDocPreview(result);
    }

    function openDocPreview(result) {
      setDocPreview({
        kind: 'doc',
        docId: result.doc_id || null,
        slug: result.slug || null,
        page: result.page,
        heading: result.heading || null,
        title: result.title || ''
      });
    }

    function openNotePreview(result) {
      setDocPreview({
        kind: 'note',
        noteId: result.note_id || result.doc_id || null,
        slug: result.slug || null,
        heading: result.heading || null,
        title: result.title || ''
      });
    }

    var results = (state.data && state.data.results) || [];
    var degraded = (state.data && state.data.degraded) || [];

    var head = h(
      'div',
      { className: 'kbx-search-head' },
      h(
        'form',
        {
          className: 'kbx-search-form',
          onSubmit: function (ev) {
            ev.preventDefault();
            runSearch(q, target);
          }
        },
        h(KBUI.Input, {
          value: q,
          placeholder: '搜索资料与笔记，回车执行，例如：半终止 延留',
          onChange: setQuery
        }),
        h(
          KBUI.Btn,
          {
            kind: 'primary',
            icon: 'search',
            onClick: function () {
              runSearch(q, target);
            }
          },
          '搜索'
        )
      ),
      h(KBUI.Tabs, {
        tabs: [
          { key: 'all', label: '全部' },
          { key: 'sources', label: '资料' },
          { key: 'notes', label: '笔记' }
        ],
        active: target,
        onChange: changeTarget
      })
    );

    var body;
    if (preview.loading) {
      body = h(
        'div',
        { className: 'kbx-preview' },
        h(
          'div',
          { className: 'kbx-toolbar kbx-toolbar-plain' },
          h(KBUI.Btn, {
            size: 'sm',
            icon: 'back',
            onClick: function () {
              setPreview({ loading: false, error: null, data: null, kind: null, meta: null });
            }
          }, '返回结果')
        ),
        h(KBUI.Loading, { text: '正在打开…' })
      );
    } else if (state.loading) {
      body = h(KBUI.Loading, { text: '正在检索…' });
    } else if (state.error) {
      body = h(KBUI.ErrorBox, {
        error: state.error,
        onRetry: function () {
          runSearch(state.term || q, target);
        }
      });
    } else if (preview.data) {
      var pdata = preview.data;
      var meta = preview.meta || {};
      var isNotePreview = preview.kind === 'note';
      var pfm = pdata.frontmatter || {};
      body = h(
        'div',
        { className: 'kbx-preview' },
        h(
          'div',
          { className: 'kbx-reader-head' },
          h(
            'div',
            { className: 'kbx-reader-top' },
            h(
              'div',
              { className: 'kbx-actions' },
              h(
                KBUI.Btn,
                {
                  size: 'sm',
                  icon: 'back',
                  onClick: function () {
                    setPreview({ loading: false, error: null, data: null, kind: null, meta: null });
                  }
                },
                '返回结果'
              ),
              h('div', { className: 'kbx-reader-title' }, pdata.title || pdata.slug || pdata.note_id),
              meta.citation
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'kbx-cite-badge',
                      title: '复制引用',
                      onClick: function () {
                        copyCitation(meta.citation);
                      }
                    },
                    meta.citation
                  )
                : null,
              h(KBUI.Tag, null, isNotePreview ? '笔记' : '资料')
            ),
            h(
              'div',
              { className: 'kbx-actions' },
              isNotePreview
                ? h(KBUI.Btn, {
                    size: 'sm',
                    icon: 'external',
                    onClick: function () {
                      openInView(meta);
                    }
                  }, '在「笔记」中打开')
                : h(KBUI.Btn, {
                    size: 'sm',
                    icon: 'external',
                    onClick: function () {
                      openDocPreview(meta);
                    }
                  }, '查看原文')
            )
          ),
          h(
            'div',
            { className: 'kbx-meta-row' },
            h('span', { className: 'kbx-mono' }, pdata.slug || meta.slug || ''),
            !isNotePreview && pdata.pages ? h('span', { className: 'kbx-meta-chip' }, pdata.pages + ' 页') : null,
            meta.page !== undefined && meta.page !== null ? h('span', { className: 'kbx-meta-chip' }, 'p.' + meta.page) : null,
            meta.heading ? h('span', { className: 'kbx-muted' }, meta.heading) : null,
            isNotePreview && (pfm.line || pdata.line)
              ? h('span', { className: 'kbx-meta-chip' }, '学习线 ' + (pfm.line || pdata.line))
              : null,
            isNotePreview ? h('span', { className: 'kbx-muted' }, typeLabel(pfm.type || pdata.type)) : null
          ),
          pdata.truncated
            ? h('div', { className: 'kbx-hint' }, '正文较长，这里只返回了前 12000 个字符。')
            : null
        ),
        h(
          'div',
          { className: 'kbx-reader-body' },
          h(MarkdownBody, {
            source: pdata.body,
            onClick: function (ev) {
              var node = ev.target;
              while (node && node !== ev.currentTarget) {
                if (node.classList && node.classList.contains('kb-cite')) {
                  var raw = node.getAttribute('data-cite');
                  ev.preventDefault();
                  var cite = parseCite(raw);
                  if (cite) setDocPreview({ slug: cite.slug, page: cite.page, heading: cite.heading });
                  return;
                }
                node = node.parentNode;
              }
            },
            empty: '这份内容没有可显示的正文。'
          })
        )
      );
    } else if (state.data && !results.length) {
      body = h(KBUI.Empty, {
        icon: 'search',
        title: '未命中',
        desc: '库里没有足够相关的内容，不要编造。换个关键词，或先把更多资料入库。'
      });
    } else if (state.data) {
      body = h(
        'div',
        { className: 'kbx-results' },
        h(
          'div',
          { className: 'kbx-search-meta' },
          h('span', null, '「' + (state.data.query || state.term) + '」命中 ' + results.length + ' 条'),
          state.data.elapsed_ms !== undefined
            ? h('span', { className: 'kbx-muted' }, '· ' + Math.round(state.data.elapsed_ms) + ' ms')
            : null,
          state.data.truncated ? h('span', { className: 'kbx-muted' }, '· 结果已截断') : null
        ),
        degraded.length
          ? h(
              'div',
              { className: 'kbx-hint kbx-hint-list' },
              degraded.map(function (d, i) {
                var text =
                  d === 'no-embedding'
                    ? '未配置向量模型，本次是关键词检索。'
                    : d === 'rerank'
                    ? '重排不可用，按原始分数排序。'
                    : d === 'stale_index'
                    ? '索引已过期，建议到「设置」重建。'
                    : d === 'no_match'
                    ? '未命中。'
                    : String(d);
                return h('div', { key: i }, text);
              })
            )
          : null,
        results.map(function (r, index) {
          var label = r.citation || citeLabel(parseCite((r.slug || '') + (r.page !== undefined && r.page !== null ? '#' + 'p' + r.page : ''))) || '';
          return h(
            'div',
            {
              key: (r.doc_id || r.slug || 'r') + '-' + index,
              className: 'kbx-result',
              role: 'button',
              tabIndex: 0,
              onClick: function () {
                openResult(r);
              },
              onKeyDown: function (ev) {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  openResult(r);
                }
              }
            },
            h(
              'div',
              { className: 'kbx-result-head' },
              label
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'kbx-cite-badge',
                      title: '复制引用',
                      onClick: function (ev) {
                        ev.stopPropagation();
                        copyCitation(label);
                      }
                    },
                    label
                  )
                : null,
              h(KBUI.Tag, r.kind === 'note' ? { kind: 'brand' } : null, r.kind === 'note' ? '笔记' : '资料'),
              h('span', { className: 'kbx-result-title' }, r.title || r.slug || '（无标题）'),
              h('span', { className: 'kbx-spacer' }),
              r.page !== undefined && r.page !== null ? h('span', { className: 'kbx-meta-chip' }, 'p.' + r.page) : null,
              r.heading ? h('span', { className: 'kbx-muted' }, r.heading) : null
            ),
            h(
              'div',
              { className: 'kbx-result-sub' },
              h('span', { className: 'kbx-mono' }, r.slug || ''),
              r.truncated ? h('span', { className: 'kbx-muted' }, '片段已截断') : null
            ),
            h(Snippet, { text: r.snippet }),
            h(
              'div',
              { className: 'kbx-result-foot' },
              h(ScoreBar, { score: r.score }),
              h(
                'div',
                { className: 'kbx-actions' },
                h(
                  KBUI.Btn,
                  {
                    size: 'sm',
                    icon: 'external',
                    onClick: function (ev) {
                      ev.stopPropagation();
                      openResult(r);
                    }
                  },
                  '预览'
                ),
                h(
                  KBUI.Btn,
                  {
                    size: 'sm',
                    kind: 'ghost',
                    onClick: function (ev) {
                      ev.stopPropagation();
                      if (r.kind === 'note') openNotePreview(r);
                      else openDocPreview(r);
                    }
                  },
                  '查看原文'
                )
              )
            )
          );
        })
      );
    } else {
      body = h(KBUI.Empty, {
        icon: 'search',
        title: '搜索整个知识库',
        desc: '输入关键词后回车。资料按页、笔记按标题返回引用；没有命中时不会编造。'
      });
    }

    return h(
      'div',
      { className: 'kbx kbx-search', ref: rootRef },
      head,
      body,
      docPreview
        ? h(DocPreview, {
            open: true,
            store: store,
            collection: collection,
            docId: docPreview.docId,
            noteId: docPreview.noteId,
            kind: docPreview.kind,
            slug: docPreview.slug,
            page: docPreview.page,
            heading: docPreview.heading,
            title: docPreview.title,
            onClose: function () {
              setDocPreview(null);
            }
          })
        : null
    );
  }

  return { Sources: Sources, Notes: Notes, Lines: Lines, Search: Search };
})();
