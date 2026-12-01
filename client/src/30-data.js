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

  /**
   * 向量覆盖（每份资料自己的状态，daemon 按 doc 算好）。
   *
   * 为什么不能只写「已索引」：切块和算 embedding 是两步。新加的书、或者当年
   * 没有密钥时建的库，chunk 有、vec 没有——检索只能走关键词，可列表却挂着
   * 「已索引」，看起来一切正常。这里把两件事分开说，缺向量就明说「需补算」。
   */
  function docVectorStatus(doc) {
    var s = String((doc && doc.vector_status) || '').toLowerCase();
    var chunks = Number(doc && doc.chunks) || 0;
    var vectors = Number(doc && doc.vectors) || 0;
    if (s === 'empty' || s === 'partial') {
      return {
        text: '需补算',
        kind: 'warn',
        title:
          '向量只算了 ' + vectors + '/' + chunks + ' 块：检索目前只有关键词命中。补算只补缺失向量，不重新切块、不重读 PDF。'
      };
    }
    if (s === 'model_mismatch' || s === 'dim_mismatch') {
      return {
        text: '向量待重建',
        kind: 'warn',
        title: '向量是旧模型（或不同维度）算的，换过 embedding 模型后需要整库重建索引。'
      };
    }
    return null;
  }

  /** 正文从哪来：PDF 自带文本层 / OCR 识别 / 文本文件 / 还没有可用正文。 */
  function docTextSource(doc) {
    var src = String((doc && doc.text_source) || '');
    if (src === 'text_layer') {
      return {
        text: 'PDF 文本层',
        title:
          '这本 PDF 是排版生成的真文本（不是扫描图），直接抽文本建索引，' +
          '所以状态是「已索引」而不是「需 OCR」；它没走过本站 OCR 质检，' +
          '正文干不干净还没有结论。'
      };
    }
    if (src === 'scan_ocr') {
      return {
        text: '扫描件 OCR 文本层',
        warn: true,
        title:
          '这 PDF 每页是一张扫描图，正文来自扫描件里自带的那次 OCR 文本层（不是本站识别的）。' +
          '这种叠层能抽出几万字，但词序错乱、重复字、断词都很常见——' +
          '所以它虽然「已索引」，正文并不可信。勾选它点「批量 OCR」重做一遍才算过关。'
      };
    }
    if (src === 'ocr') {
      var ocr = (doc && doc.ocr) || {};
      var bits = ['正文由 OCR 识别'];
      if (typeof ocr.score === 'number') bits.push('质检 ' + Math.round(ocr.score * 100) / 100);
      if (ocr.passed === false) bits.push('质检未通过，建议复核');
      return { text: 'OCR', title: bits.join('，') };
    }
    return null;
  }

  /**
   * 文本脏到什么程度：OCR 质检分 + 引用解析率。
   *
   * 用户看到「已索引」会以为是干净的正文；实际上 OCR 过的书可能质检没过、
   * 正文里的编号引用也可能对不上锚点（那就按不了页引用）。列表把这两个数字
   * 直接摆出来，脏不脏一眼可见；没跑过质检的书明说「未质检」，别假装没问题。
   */
  function docQualityText(doc) {
    var q = doc && doc.quality;
    var anchors = Number((doc && doc.anchors) || 0) || 0;
    var src = String((doc && doc.text_source) || '');
    if (!q) {
      if (src === 'scan_ocr') {
        return {
          text: '待核 OCR',
          warn: true,
          title:
            '正文是扫描件自带的 OCR 叠层，没经过本站质检：词序和断字都可能不可靠，' +
            '按页取正文/按 p.N 引用前建议先重做一次 OCR。' +
            '勾选它点「批量 OCR」就会给出质检分与引用解析率。'
        };
      }
      if (src !== 'ocr' && src !== 'text_layer') return null;
      return {
        text: '未质检',
        warn: false,
        title:
          '这本书的正文来自 PDF 自带文本层，没走过本站 OCR 质检，' +
          '所以「正文有多脏 / 引用对得上多少」都还不知道。' +
          '勾选它走一次批量 OCR 就能拿到质检分与引用解析率。'
      };
    }
    var bits = [];
    var checks = Number(q.checks) || 0;
    var okChecks = Number(q.checks_ok) || 0;
    if (checks > 0) bits.push('质检 ' + okChecks + '/' + checks);
    else if (typeof q.score === 'number') bits.push('质检 ' + Math.round(q.score * 100) / 100);
    if (typeof q.citation_rate === 'number') {
      bits.push('引用 ' + (Math.round(q.citation_rate * 10) / 10) + '%');
    }
    if (!bits.length) bits.push('未质检');
    var dirty =
      q.passed === false ||
      (typeof q.citation_rate === 'number' && q.citation_rate < 95) ||
      (checks > 0 && okChecks < checks);
    var detail = [];
    if (checks > 0) detail.push('OCR 质检 ' + okChecks + '/' + checks + ' 项通过' + (q.summary ? '（' + q.summary + '）' : ''));
    else if (typeof q.score === 'number') detail.push('OCR 质检分 ' + q.score);
    if (typeof q.refs === 'number' && typeof q.resolved === 'number') {
      detail.push(
        '引用解析 ' + q.resolved + '/' + q.refs + ' 条' +
          (typeof q.citation_rate === 'number' ? '（' + q.citation_rate + '%）' : '')
      );
    }
    detail.push('锚点 ' + (typeof q.anchors === 'number' ? q.anchors : anchors) + ' 个');
    if (q.reviewed) detail.push('已人工复核');
    if (dirty) detail.push('存在未通过项：正文可能带噪声，引用/页码可能对不上');
    return { text: bits.join(' · '), warn: dirty, title: detail.join('；') };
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

  // 批次（两阶段 OCR）的客户端影子：只读 daemon 的状态，不做任务决策。
  // 自动打开会话也在这里：daemon 写回 stage1/2_session_id 后，客户端切过去。
  var OcrBatches = (function () {
    var rows = [];
    var subs = [];
    var timer = null;
    var host = null;
    var autoOpen = null;
    var opened = {};

    function emit() {
      subs.slice().forEach(function (fn) {
        try {
          fn(rows);
        } catch (err) {
          /* 单个订阅者出错不影响其它 */
        }
      });
    }

    function service() {
      if (!host) return null;
      try {
        if (typeof host.get === 'function') return host.get('uiWorkspace');
      } catch (err) {
        /* 未注入 uiWorkspace 时降级 */
      }
      return host.uiWorkspace || null;
    }

    function snapshotOf(name) {
      if (!host || typeof host.get !== 'function') return null;
      try {
        var svc = host.get(name);
        var source = svc && svc.list;
        return source && typeof source.getSnapshot === 'function' ? source.getSnapshot() : null;
      } catch (err) {
        return null;
      }
    }

    // Host 先 create、再 attach 到 workspace，客户端收到 api-session/added 时
    // workspace 成员关系可能还没跟上；等它出现在 workspace 会话列表里再切，
    // 否则 uiWorkspace 会落到「请选择工作目录」的空 draft。
    function sessionReady(sessionId) {
      var workspaces = snapshotOf('workspaces');
      if (workspaces && workspaces.items) {
        return workspaces.items.some(function (row) {
          return row && (row.sessionIds || []).indexOf(sessionId) >= 0;
        });
      }
      var sessions = snapshotOf('sessions');
      if (sessions && sessions.byId) return !!sessions.byId[sessionId];
      return true;
    }

    function openSession(sessionId, attempt) {
      var svc = service();
      if (!sessionId || !svc || typeof svc.openSession !== 'function') return false;
      if (!sessionReady(sessionId)) {
        if ((attempt || 0) < 20) {
          setTimeout(function () {
            openSession(sessionId, (attempt || 0) + 1);
          }, 250);
          return true;
        }
        return false;
      }
      try {
        svc.openSession(sessionId);
        return true;
      } catch (err) {
        return false;
      }
    }

    function maybeOpen() {
      if (autoOpen !== true) return;
      rows.forEach(function (row) {
        [['stage1', 'stage1_session_id'], ['stage2', 'stage2_session_id']].forEach(function (pair) {
          var key = row.id + ':' + pair[0];
          var sessionId = row[pair[1]];
          if (!sessionId || opened[key] === sessionId) return;
          if (openSession(sessionId)) opened[key] = sessionId;
        });
      });
    }

    function schedule(ms) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fetch, ms || 4000);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }

    function fetch() {
      timer = null;
      KBApi.req('GET', '/ocr/batches' + KBApi.qs({ active: 1 })).then(
        function (data) {
          rows = (data && data.batches) || [];
          emit();
          maybeOpen();
          schedule(4000);
        },
        function () {
          schedule(6000);
        }
      );
    }

    function ensure() {
      if (timer) return;
      fetch();
      if (autoOpen === null) {
        KBApi.req('GET', '/settings').then(
          function (data) {
            autoOpen = !data || data.ocrAutoOpen !== false;
            maybeOpen();
          },
          function () {
            autoOpen = true;
          }
        );
      }
    }

    return {
      setHost: function (next) {
        host = next;
      },
      subscribe: function (fn) {
        subs.push(fn);
        ensure();
        // 新订阅者先拿到当前快照：组件重挂（切视图回来）时不必等下一次轮询。
        if (rows.length) {
          try {
            fn(rows.slice());
          } catch (err) {
            /* 订阅者自己的问题，不影响别人 */
          }
        }
        return function () {
          var i = subs.indexOf(fn);
          if (i >= 0) subs.splice(i, 1);
        };
      },
      // 手动刷新：立刻拉一次（刚开完批次要马上看到进度，别等 4s 轮询）。
      refresh: function () {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        fetch();
      },
      cancel: function (batchId) {
        return KBApi.req('POST', '/ocr/batches/' + encodeURIComponent(batchId) + '/cancel', {}).then(function (result) {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
          fetch();
          return result;
        });
      },
      openSession: openSession,
      start: function (docIds, store, collection) {
        return KBApi.req('POST', '/ocr/batches', {
          doc_ids: docIds,
          store: store,
          collection: collection
        });
      }
    };
  })();

  function useOcrBatches() {
    var [snap, setSnap] = useState([]);
    useEffect(function () {
      return OcrBatches.subscribe(function (rows) {
        setSnap(rows.slice());
      });
    }, []);
    return snap;
  }

  // ---------- 待处理（阶段 2 搁置 / 待归档） ----------
  // 和 OcrBatches 分开：这里拉 all=1（要连 done 批次一起看，已完成的批次不能凭空消失），
  // 队列只看「还有书等人管」的批次；全部归档的 done 批次收进历史区。
  function pendingCounts(row) {
    return (row && row.counts) || {};
  }

  // 服务端给了 pending_count 就用它；老服务端没这个字段时按 parked + ocr_done 估。
  function pendingCountOf(row) {
    if (!row) return 0;
    var n = Number(row.pending_count);
    if (isFinite(n)) return Math.max(0, n);
    var counts = pendingCounts(row);
    return Math.max(0, (Number(counts.parked) || 0) + (Number(counts.ocr_done) || 0));
  }

  function pendingNeedsAttention(row) {
    if (!row) return false;
    if (row.state !== 'needs_human' && row.state !== 'done') return false;
    return pendingCountOf(row) > 0;
  }

  function pendingIsHistory(row) {
    if (!row || row.state !== 'done') return false;
    var counts = pendingCounts(row);
    var total = Number(row.count) || 0;
    var archived = Number(counts.archived) || 0;
    if (total > 0) return archived >= total;
    return !pendingNeedsAttention(row);
  }

  function pendingPageList(list) {
    if (!Array.isArray(list) || !list.length) return '—';
    var head = list.slice(0, 8).join(', ');
    return list.length > 8 ? head + ' … +' + (list.length - 8) : head;
  }

  // 服务端将来会给 verify.findings（[{id,title,reason,waivable}]）；老数据只有
  // missing_pages / duplicate_pages / nul / qa_passed 这些结构化字段。这里统一成
  // 一种 shape，UI 只认 id / title / reason / waivable，硬项 waivable=false。
  function pendingVerifyFindings(verify) {
    if (!verify) return [];
    if (Array.isArray(verify.findings) && verify.findings.length) {
      return verify.findings
        .filter(function (f) {
          return !!f;
        })
        .map(function (f, i) {
          // 以服务端的 waivable 为准：blocking 与 waivable 是两条独立的
          // 轴。旧代码把 blocking=true 一律当成不可豁免，导致 verify 明确
          // 标了 waivable=true 的软项（例如引用解析率）在 UI 里被禁用。
          var blocking = f.blocking === true;
          var waivable =
            typeof f.waivable === 'boolean' ? f.waivable : !blocking;
          return {
            id: String(f.id || f.code || 'finding-' + (i + 1)),
            title: String(
              f.title || f.message || f.code || t('pending.finding.unknown', '未命名的 finding')
            ),
            reason: String(f.reason || f.detail || ''),
            waivable: waivable,
            blocking: blocking
          };
        });
    }
    var out = [];
    var missing = Array.isArray(verify.missing_pages) ? verify.missing_pages : [];
    var extra = Array.isArray(verify.extra_pages) ? verify.extra_pages : [];
    var duplicate = Array.isArray(verify.duplicate_pages) ? verify.duplicate_pages : [];
    if (missing.length) {
      out.push({
        id: 'missing_pages',
        title: tmpl(t('pending.finding.missing', '缺页 {n} 页'), { n: missing.length }),
        reason: tmpl(t('pending.finding.missingReason', '页标记缺这些页：{list}'), {
          list: pendingPageList(missing)
        }),
        waivable: false,
        blocking: true
      });
    }
    if (extra.length) {
      out.push({
        id: 'extra_pages',
        title: tmpl(t('pending.finding.extra', '多出 {n} 页'), { n: extra.length }),
        reason: tmpl(t('pending.finding.extraReason', '页标记里多出：{list}'), {
          list: pendingPageList(extra)
        }),
        waivable: true,
        blocking: false
      });
    }
    if (duplicate.length) {
      out.push({
        id: 'duplicate_pages',
        title: tmpl(t('pending.finding.duplicate', '重复扫描 {n} 页'), { n: duplicate.length }),
        reason: tmpl(t('pending.finding.duplicateReason', '同一页出现多次：{list}'), {
          list: pendingPageList(duplicate)
        }),
        waivable: false,
        blocking: true
      });
    }
    if (verify.nul) {
      out.push({
        id: 'nul',
        title: t('pending.finding.nul', '正文含 NUL 字节'),
        reason: t('pending.finding.nulReason', 'NUL 会截断阅读器正文，先修再归档'),
        waivable: false,
        blocking: true
      });
    }
    if (verify.qa_passed === false) {
      out.push({
        id: 'qa',
        title: t('pending.finding.qa', 'QA 未通过'),
        reason: tmpl(t('pending.finding.qaReason', '质量检查没过（score {score}）'), {
          score:
            verify.qa_score === undefined || verify.qa_score === null ? '—' : verify.qa_score
        }),
        waivable: true,
        blocking: false
      });
    }
    if (!out.length && verify.ok === false) {
      out.push({
        id: 'verify',
        title: t('pending.finding.verify', '自检未通过'),
        reason: t('pending.finding.verifyReason', '自检 ok=false，但没有给出具体项'),
        waivable: false,
        blocking: true
      });
    }
    return out;
  }

  var PENDING_STATUS_ORDER = {
    parked: 0,
    ocr_done: 1,
    failed: 2,
    running: 3,
    pending: 4,
    archived: 5
  };

  var PENDING_STATUS_LABEL = {
    pending: ['pending.status.pending', '排队中'],
    running: ['pending.status.running', '识别中'],
    ocr_done: ['pending.status.ocr_done', '识别完成，待归档'],
    parked: ['pending.status.parked', '已搁置'],
    archived: ['pending.status.archived', '已归档'],
    failed: ['pending.status.failed', '识别失败']
  };

  function pendingStatusLabel(status) {
    var pair = PENDING_STATUS_LABEL[status];
    return pair ? t(pair[0], pair[1]) : String(status || '—');
  }

  function pendingStatusOrder(book) {
    var status = (book && book.status) || 'pending';
    return PENDING_STATUS_ORDER[status] === undefined ? 4 : PENDING_STATUS_ORDER[status];
  }

  function pendingCanRelease(book) {
    var status = (book && book.status) || '';
    return status === 'parked' || status === 'ocr_done' || status === 'failed';
  }

  // 列表 4s 一轮；批次详情（books / verify / park_reason）按 updated_at 缓存，
  // 批次没变就不重复拉，避免 4s 一次把每个批次详情都读一遍。
  var PendingQueue = (function () {
    var rows = [];
    var details = {};
    var detailStamp = {};
    var detailErrors = {};
    var detailBusy = {};
    var subs = [];
    var timer = null;
    var inFlight = false;
    var loaded = false;
    var error = null;
    var at = null;
    var count = 0;

    function snapshot() {
      return {
        rows: rows,
        details: details,
        detailErrors: detailErrors,
        pending_count: count,
        at: at,
        loaded: loaded,
        error: error
      };
    }

    function emit() {
      var snap = snapshot();
      subs.slice().forEach(function (fn) {
        try {
          fn(snap);
        } catch (err) {
          /* 单个订阅者出错不影响其它 */
        }
      });
    }

    function withKey(obj, key, value) {
      var next = Object.assign({}, obj);
      next[key] = value;
      return next;
    }

    function schedule(ms) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fetchList, ms || 4000);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }

    function refreshDetails() {
      rows.forEach(function (row) {
        if (!pendingNeedsAttention(row)) return;
        var stamp = String(row.updated_at || '');
        if (details[row.id] && detailStamp[row.id] === stamp) return;
        if (detailBusy[row.id]) return;
        detailBusy[row.id] = true;
        KBApi.req('GET', '/ocr/batches/' + encodeURIComponent(row.id)).then(
          function (data) {
            detailBusy[row.id] = false;
            detailErrors = withKey(detailErrors, row.id, null);
            detailStamp[row.id] = stamp;
            details = withKey(details, row.id, data);
            emit();
          },
          function (err) {
            detailBusy[row.id] = false;
            detailErrors = withKey(detailErrors, row.id, err);
            emit();
          }
        );
      });
    }

    function fetchList() {
      timer = null;
      if (inFlight) return;
      inFlight = true;
      KBApi.req('GET', '/ocr/batches' + KBApi.qs({ all: 1 })).then(
        function (data) {
          inFlight = false;
          rows = (data && data.batches) || [];
          loaded = true;
          error = null;
          at = new Date().toISOString();
          var sum = 0;
          rows.forEach(function (row) {
            if (pendingNeedsAttention(row)) sum += pendingCountOf(row);
          });
          var top = Number(data && data.pending_count);
          count = isFinite(top) ? Math.max(0, top) : sum;
          refreshDetails();
          emit();
          schedule(4000);
        },
        function (err) {
          inFlight = false;
          error = err;
          loaded = true;
          emit();
          schedule(6000);
        }
      );
    }

    function ensure() {
      if (timer || inFlight) return;
      fetchList();
    }

    function dropDetail(batchId) {
      if (!Object.prototype.hasOwnProperty.call(details, batchId)) return;
      var nextDetails = Object.assign({}, details);
      delete nextDetails[batchId];
      details = nextDetails;
      var nextStamps = Object.assign({}, detailStamp);
      delete nextStamps[batchId];
      detailStamp = nextStamps;
    }

    return {
      snapshot: snapshot,
      subscribe: function (fn) {
        subs.push(fn);
        ensure();
        if (loaded) {
          try {
            fn(snapshot());
          } catch (err) {
            /* 订阅者自己的问题 */
          }
        }
        return function () {
          var i = subs.indexOf(fn);
          if (i >= 0) subs.splice(i, 1);
        };
      },
      // 手动刷新：放行 / 归档 / 重开之后马上重拉，不等下一轮 4s。
      refresh: function () {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        fetchList();
      },
      detail: function (batchId) {
        return details[batchId] || null;
      },
      verify: function (batchId, docId) {
        return KBApi.req(
          'GET',
          '/ocr/batches/' +
            encodeURIComponent(batchId) +
            '/books/' +
            encodeURIComponent(docId) +
            '/verify'
        );
      },
      // 放行 = 一次 POST release（记理由与豁免项）再 POST archive；
      // archive 失败时打上 kbStage 标记，UI 才能说清「放行了但没归档」。
      release: function (batchId, docId, payload) {
        var p = payload || {};
        var base =
          '/ocr/batches/' +
          encodeURIComponent(batchId) +
          '/books/' +
          encodeURIComponent(docId);
        var body = {
          reason: String(p.reason || ''),
          waived: Array.isArray(p.waived) ? p.waived : [],
          by: String(p.by || '')
        };
        if (p.override) body.override = true;
        if (p.acknowledge) body.acknowledge = String(p.acknowledge);
        return KBApi.req('POST', base + '/release', body)
          .then(function (released) {
            return KBApi.req('POST', base + '/archive', {}).then(
              function (archived) {
                return { release: released, archive: archived };
              },
              function (err) {
                if (err) err.kbStage = 'archive';
                throw err;
              }
            );
          })
          .then(function (out) {
            dropDetail(batchId);
            PendingQueue.refresh();
            return out;
          });
      },
      reopen: function (batchId) {
        return KBApi.req(
          'POST',
          '/ocr/batches/' + encodeURIComponent(batchId) + '/stage2/reopen',
          {}
        ).then(function (result) {
          dropDetail(batchId);
          PendingQueue.refresh();
          return result;
        });
      }
    };
  })();

  function usePending() {
    var [snap, setSnap] = useState(PendingQueue.snapshot());
    useEffect(function () {
      return PendingQueue.subscribe(function (next) {
        setSnap(next);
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
          {
            className: KBUI.cls(
              'kbx-upload-state',
              u.state === 'failed' && 'is-err',
              u.state === 'needs_ocr' && 'is-warn'
            )
          },
          u.state === 'done'
            ? '已完成'
            : u.state === 'failed'
            ? '失败'
            : u.state === 'needs_ocr'
            ? u.message || '没有文本层，需要 OCR'
            : u.message || '处理中…'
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
        // 扫描件：上传时就告诉用户下一步是 OCR，并就地给按钮（省得回头去列表里找）。
        u.state === 'needs_ocr' && props.onOcr
          ? h(
              KBUI.Btn,
              {
                size: 'sm',
                kind: 'primary',
                icon: 'doc',
                onClick: function () {
                  props.onOcr(u);
                }
              },
              'OCR'
            )
          : null,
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
    // 删完要不要顺手重建 catalogue：只有它能让 00_INDEX.md 立刻反映删除。
    var [deleteRebuild, setDeleteRebuild] = useState(false);
    // 进度存在模块级的 OcrJobs 里：切视图、关面板再回来都还在
    var ocrMap = useOcrJobs();
    // 批量 OCR：勾选的是「这次一起处理」的书；批次本身由 daemon 管。
    var [checked, setChecked] = useState({});
    var [batchBusy, setBatchBusy] = useState(false);
    var [cancelBusy, setCancelBusy] = useState('');
    var batches = useOcrBatches();
    OcrBatches.setHost(props.host);

    var fileRef = useRef(null);
    var dragDepth = useRef(0);
    var timers = useRef([]);
    var uploadSeq = useRef(0);
    var alive = useAlive();

    // 补算向量：新加的书、或者当年没配密钥时建的库，常常「切了块没算 embedding」。
    // 以前只能去设置页点两次才补得上，这里直接在列表页补。
    var [backfillBusy, setBackfillBusy] = useState(false);
    // 补算/重建都跑在 daemon 里：订阅 40-shell 的同一份任务进度，跑完自动刷新列表。
    var indexJob =
      typeof KBShell !== 'undefined' && KBShell.useJobState ? KBShell.useJobState() : null;
    var indexJobDone = useRef('');
    useEffect(
      function () {
        var job = indexJob && indexJob.job;
        if (!job || !job.job_id) return;
        if (job.state !== 'done' && job.state !== 'failed') return;
        var key = job.job_id + ':' + job.state;
        if (indexJobDone.current === key) return;
        indexJobDone.current = key;
        invalidateDocsCache();
        docsState.reload();
      },
      [indexJob]
    );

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
    // 库级的向量覆盖（daemon 在列表响应里一并给出）：有没有缺、缺多少块、用的是哪个模型。
    var docsMeta = docsState.data || {};
    var vectorInfo = docsMeta.vectors || null;
    var embeddingInfo = docsMeta.embedding || null;
    var missingVectors = Number((vectorInfo && vectorInfo.missing_docs) || 0) || 0;
    var missingChunks = Number((vectorInfo && vectorInfo.missing_chunks) || 0) || 0;
    var mismatchVectors = Number((vectorInfo && vectorInfo.mismatch_docs) || 0) || 0;
    var noKey = !!(embeddingInfo && embeddingInfo.has_key === false);

    function startBackfill() {
      if (!collection || backfillBusy) return;
      setBackfillBusy(true);
      // has_key 是 daemon 内存里的状态：它重启过、宿主还没来得及补推时会是 false，
      // 但凭据其实还在。所以不拦人：先让它重新读一次密钥，再发起补算。
      var ready = noKey ? KBApi.req('POST', '/admin/key', {}).catch(function () { return null; }) : Promise.resolve(null);
      ready.then(function () {
        return KBApi.req('POST', '/admin/reindex', { mode: 'vectors', store: store, collection: collection });
      }).then(
        function (data) {
          if (!data || !data.job_id) throw new Error('服务端没有返回任务编号');
          if (KBShell && KBShell.jobs && typeof KBShell.jobs.start === 'function') {
            KBShell.jobs.start(data.job_id, '补算向量');
          }
          toast('info', '向量补算已在后台开始，跑完这份列表会自动刷新');
        },
        function (err) {
          toast('err', errText(err));
        }
      ).then(
        function () {
          setBackfillBusy(false);
        },
        function () {
          setBackfillBusy(false);
        }
      );
    }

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

    // 能走 OCR 的行：待 OCR 的、以及所有 PDF（已有文本层的书重跑一遍也合法——
    // 那是拿质检分的唯一途径）。md 不参与，列表里的勾选框也只在它们身上出现。
    var selectableDocs = filtered.filter(function (d) {
      return d.status === 'needs_ocr' || String(d.format || '').toLowerCase() !== 'md';
    });
    var allSelectableChecked =
      selectableDocs.length > 0 &&
      selectableDocs.every(function (d) {
        return !!checked[d.doc_id];
      });

    function toggleSelectAll(ev) {
      var on = !!(ev && ev.target && ev.target.checked);
      var next = Object.assign({}, checked);
      selectableDocs.forEach(function (d) {
        if (on) next[d.doc_id] = true;
        else delete next[d.doc_id];
      });
      setChecked(next);
    }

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
            // PDF 没有文本层时 daemon 会直接回 needs_ocr：这不是「已完成」，
            // 得在卡片上说清楚，用户才知道下一步要 OCR。
            if (res && res.status === 'needs_ocr') {
              patchUpload(key, {
                state: 'needs_ocr',
                docId: res && res.doc_id ? res.doc_id : null,
                progress: null,
                message: '没有文本层（扫描件），需要 OCR 后才能检索'
              });
              invalidateDocsCache();
              docsState.reload();
              return;
            }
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

    // 上传卡片上的「OCR」：直接对刚进来的这份资料起 OCR，并收回卡片
    // （列表里那一行会接着显示识别进度）。
    function startOcrFromUpload(u) {
      if (!u || !u.docId) return;
      dismissUpload(u.key);
      startOcr({ doc_id: u.docId, title: u.name });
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
      KBApi.req(
        'DELETE',
        '/docs/' + enc(target.doc_id) +
          KBApi.qs({
            store: store,
            collection: collection,
            rebuild_catalogue: deleteRebuild ? 1 : 0
          })
      ).then(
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
          // 重建过 catalogue 就给个明确回执，否则用户不知道目录文件已经刷新。
          toast(
            'ok',
            deleteRebuild
              ? t('data.delete.doneRebuilt', '已删除，catalogue 已重建')
              : t('data.delete.done', '已删除')
          );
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

    function toggleChecked(docId, on) {
      setChecked(function (prev) {
        var next = Object.assign({}, prev);
        if (on) next[docId] = true;
        else delete next[docId];
        return next;
      });
    }

    var checkedIds = Object.keys(checked);
    var checkedCount = checkedIds.length;

    function startBatch() {
      if (!checkedCount || batchBusy) return;
      setBatchBusy(true);
      OcrBatches.start(checkedIds, store, collection).then(
        function (data) {
          setBatchBusy(false);
          setChecked({});
          OcrBatches.refresh();
          var count = (data && (data.count || (data.books || []).length)) || checkedCount;
          toast('ok', '已开 OCR 批次（' + count + ' 本），阶段 1 会话马上创建');
        },
        function (err) {
          setBatchBusy(false);
          toast('err', errText(err));
        }
      );
    }

    function cancelBatch(row) {
      if (cancelBusy) return;
      setCancelBusy(row.id);
      OcrBatches.cancel(row.id).then(
        function () {
          setCancelBusy('');
          toast('info', '已取消批次 ' + row.id);
        },
        function (err) {
          setCancelBusy('');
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
                onOcr: startOcrFromUpload,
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
        h(
          KBUI.Btn,
          {
            size: 'sm',
            kind: checkedCount ? 'primary' : 'ghost',
            icon: 'text',
            disabled: !checkedCount || batchBusy,
            title:
              '先在左侧勾选要处理的 PDF，再点这里一起 OCR：没有文本层的生成正文，' +
              '已有文本层的重跑一遍并出质检分（阶段 1 调规则 → 批量识别 → 阶段 2 复核归档）',
            onClick: startBatch
          },
          checkedCount ? '批量 OCR（' + checkedCount + '）' : '批量 OCR'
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

    // 「需补算」提示条：把「缺向量」这件事从设置页搬到资料页，点一下就能补，
    // 不用先跳设置、再选资料库（那就是用户抱怨的两次跳转）。
    var vectorRunning = !!(indexJob && indexJob.job && (indexJob.job.state === 'running' || indexJob.job.state === 'queued'));
    var vectorBanner =
      missingVectors || mismatchVectors
        ? h(
            'div',
            { className: 'kbx-vectorbar' },
            h(
              'div',
              { className: 'kbx-vectorbar-text' },
              missingVectors
                ? h(
                    'div',
                    null,
                    h('strong', null, missingVectors + ' 份资料需补算向量'),
                    missingChunks ? h('span', { className: 'kbx-vectorbar-hint' }, '（共缺 ' + missingChunks + ' 块）') : null,
                    h('span', { className: 'kbx-vectorbar-hint' }, '只算缺失向量，不重新切块、不重读 PDF')
                  )
                : null,
              mismatchVectors
                ? h(
                    'div',
                    { className: 'kbx-vectorbar-hint' },
                    mismatchVectors + ' 份资料的向量是旧模型算的，需要整库重建（设置 → 重建索引）'
                  )
                : null
            ),
            missingVectors
              ? h(
                  KBUI.Btn,
                  {
                    kind: 'primary',
                    size: 'sm',
                    icon: 'refresh',
                    loading: backfillBusy,
                    disabled: vectorRunning,
                    title: '补算缺失的向量，不重新切块',
                    onClick: startBackfill
                  },
                  vectorRunning ? '补算中…' : '补算向量'
                )
              : null,
            missingVectors && noKey
              ? h('span', { className: 'kbx-vectorbar-hint' }, '服务还没拿到密钥，补算会先让它重新读取一次')
              : null
          )
        : null;

    var BATCH_STATE_LABEL = {
      stage1: '阶段 1 · 调规则',
      running: '批量 OCR 中',
      stage2: '阶段 2 · 复核归档',
      needs_human: '待人工',
      interrupted: '已中断，可重试'
    };
    // 批次进度条：整批跑在后台（阶段 1 调规则 → 识别 → 阶段 2 复核），
    // 进度按页数加权，跑一本厚书时不会一直停在 0。
    var batchBar = batches.length
      ? h(
          'div',
          { className: 'kbx-batchbar' },
          batches.map(function (row) {
            var sessionId = row.state === 'stage2' ? row.stage2_session_id : row.stage1_session_id;
            var counts = row.counts || {};
            var total = row.count || 0;
            var finished = Number.isFinite(row.finished)
              ? row.finished
              : (counts.archived || 0) + (counts.parked || 0) + (counts.ocr_done || 0);
            var pct = Number.isFinite(row.progress) ? Math.max(0, Math.min(100, row.progress)) : 0;
            var currentBook = row.current_book || null;
            var running = row.state !== 'done' && row.state !== 'cancelled' && row.state !== 'needs_human';
            var pageText = '';
            if (currentBook && currentBook.total > 0) {
              pageText = 'p.' + (currentBook.page || 1) + '/' + currentBook.total;
            } else if (currentBook && currentBook.page > 0) {
              pageText = 'p.' + currentBook.page;
            }
            var bookName = currentBook
              ? String(currentBook.title || currentBook.slug || currentBook.doc_id || '')
              : '';
            // 批次 state 在识别期间一直是 stage1，光看 state 会说「阶段 1 · 调规则」，
            // 其实这时候 worker 正在一页页识别——有 current_book 就说明在识别。
            var stateLabel = currentBook
              ? '识别中'
              : BATCH_STATE_LABEL[row.state] || row.state;
            if (!currentBook && row.state === 'stage2' && Number(row.stage2_round) > 1) {
              stateLabel = '阶段 2 · 第 ' + Number(row.stage2_round) + ' 轮复核';
            }
            return h(
              'div',
              { key: row.id, className: 'kbx-batchrow' },
              h('div', { className: 'kbx-batchhead' },
                h('span', { className: 'kbx-batchtitle' }, '批量 OCR'),
                h(KBUI.Tag, { kind: row.state === 'needs_human' ? 'warn' : null }, stateLabel),
                h('span', { className: 'kbx-batchmeta' },
                  total + ' 本 · 已完成 ' + finished + (counts.failed ? ' · 失败 ' + counts.failed : '')),
                h('span', { className: 'kbx-batchspacer' }),
                h('span', { className: 'kbx-batchpct' }, pct + '%'),
                h('span', { className: 'kbx-batchid kbx-mono' }, row.id)
              ),
              h(
                'div',
                {
                  className: 'kbx-progress kbx-progress--batch',
                  role: 'progressbar',
                  'aria-valuemin': 0,
                  'aria-valuemax': 100,
                  'aria-valuenow': pct,
                  'aria-label': '批量 OCR 进度'
                },
                h('div', {
                  className: KBUI.cls(
                    'kbx-progress-bar',
                    row.state === 'done' ? 'is-done' : running ? '' : 'is-warn'
                  ),
                  style: { width: pct + '%' }
                })
              ),
              currentBook || row.error
                ? h('div', { className: 'kbx-batchsub' },
                    currentBook
                      ? h('span', { className: 'kbx-batchnow', title: bookName },
                          '正在处理：' + bookName + (pageText ? ' · ' + pageText : ''))
                      : null,
                    row.error ? h('span', { className: 'kbx-batchmeta' }, row.error) : null
                  )
                : null,
              h('div', { className: 'kbx-batchactions' },
                row.state !== 'done' && row.state !== 'cancelled'
                  ? h(KBUI.Btn, {
                      size: 'sm',
                      kind: 'danger',
                      icon: 'close',
                      loading: cancelBusy === row.id,
                      title: '停掉 worker 与阶段会话；已跑完的书保留',
                      onClick: function () {
                        cancelBatch(row);
                      }
                    }, '取消批次')
                  : null,
                sessionId
                  ? h(KBUI.Btn, {
                      size: 'sm',
                      kind: 'ghost',
                      icon: 'doc',
                      onClick: function () {
                        OcrBatches.openSession(sessionId);
                      }
                    }, row.state === 'stage2' ? '打开阶段 2' : '打开阶段 1')
                  : h('span', { className: 'kbx-muted' }, '会话准备中…')
              )
            );
          })
        )
      : null;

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
          h(
            'div',
            { className: 'kbx-doc-cell kbx-doc-check', role: 'columnheader' },
            selectableDocs.length
              ? h('input', {
                  type: 'checkbox',
                  checked: allSelectableChecked,
                  title: '全选可 OCR 的 PDF（' + selectableDocs.length + ' 本）',
                  'aria-label': '全选可 OCR 的 PDF',
                  onChange: toggleSelectAll
                })
              : ''
          ),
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
          // 正文从哪来 + 向量算全没有：两件事分开标，避免「已索引」把缺向量盖住。
          var src = docTextSource(d);
          // 正文脏不脏：OCR 质检分 + 引用解析率（没跑过质检就明说「未质检」）。
          var qual = docQualityText(d);
          var vec = docVectorStatus(d);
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
              { className: 'kbx-doc-cell kbx-doc-check', role: 'cell' },
              d.status === 'needs_ocr' || String(d.format || '').toLowerCase() !== 'md'
                ? h('input', {
                    type: 'checkbox',
                    checked: !!checked[d.doc_id],
                    title: '勾选后一起批量 OCR',
                    onClick: function (ev) {
                      ev.stopPropagation();
                    },
                    onChange: function (ev) {
                      ev.stopPropagation();
                      toggleChecked(d.doc_id, ev.target.checked);
                    }
                  })
                : null
            ),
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
              { className: 'kbx-doc-cell kbx-doc-status', role: 'cell', 'data-label': '状态' },
              h(
                'span',
                { className: 'kbx-doc-status-line' },
                h(KBUI.Tag, st.kind ? { kind: st.kind } : null, st.text),
                src
                  ? h(
                      'span',
                      {
                        className: KBUI.cls('kbx-doc-src', src.warn && 'is-warn'),
                        title: src.title
                      },
                      src.text
                    )
                  : null
              ),
              qual
                ? h(
                    'span',
                    { className: KBUI.cls('kbx-doc-quality', qual.warn && 'is-warn'), title: qual.title },
                    qual.text
                  )
                : null,
              vec ? h('span', { className: 'kbx-doc-vec', title: vec.title }, h(KBUI.Tag, { kind: vec.kind }, vec.text)) : null
            ),
            h('div', { className: 'kbx-doc-cell kbx-doc-time', role: 'cell', 'data-label': '更新时间' }, fmtTime(d.updated_at)),
            h(
              'div',
              { className: 'kbx-doc-cell kbx-doc-actions', role: 'cell', 'data-label': '操作' },
              // 行内只保留「正在跑」的进度，不再放 OCR 按钮：跑哪几本由勾选 +
              // 工具条上的「批量 OCR」决定（单本也走这条路，入口只有一个）。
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
                : null,
              h(KBUI.Btn, {
                size: 'sm',
                kind: 'ghost',
                icon: 'trash',
                title: '永久删除（不可恢复）',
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
      vectorBanner,
      batchBar,
      dropzone,
      uploadsBlock,
      selectedBlock,
      listBody,
      loadMoreBlock,
      deleteTarget
        ? h(KBUI.Confirm, {
            title: '永久删除',
            desc: [
              h(
                'div',
                { key: 'text' },
                '「' +
                  (deleteTarget.title || deleteTarget.slug || deleteTarget.doc_id) +
                  '」会从资料列表永久删除：正文、PDF 原件、笔记与 OCR 产物都会直接从磁盘移除，无法恢复。'
              ),
              h(
                'div',
                { key: 'opt', className: 'kb-row kb-row-gap kb-delete-option' },
                h(KBUI.Switch, {
                  checked: deleteRebuild,
                  disabled: deleting,
                  onChange: function (next) {
                    setDeleteRebuild(next);
                  }
                }),
                h(
                  'div',
                  null,
                  h('div', null, t('data.delete.rebuild', '同时重建 catalogue')),
                  h(
                    'div',
                    { className: 'kb-muted' },
                    t('data.delete.rebuildHint', '让 catalogue/00_INDEX.md 等文件立刻反映这次删除')
                  )
                )
              )
            ],
            okText: '永久删除',
            cancelText: '取消',
            danger: true,
            loading: deleting,
            onCancel: function () {
              if (!deleting) setDeleteTarget(null);
            },
            onOk: doDelete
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
        title: title.trim(),
        body: body,
        type: type,
        tags: parseTags(tags)
      };
      KBApi.req('POST', '/notes', payload).then(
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
    var [typeFilter, setTypeFilter] = useState('');
    var [statusFilter, setStatusFilter] = useState('');
    var [selectedId, setSelectedId] = useState(null);
    var [detail, setDetail] = useState({ loading: false, error: null, data: null });
    var [mode, setMode] = useState('read');
    var [editTab, setEditTab] = useState('edit');
    var [draft, setDraft] = useState('');
    var [saving, setSaving] = useState(false);
    var [conflict, setConflict] = useState(false);
    var [creating, setCreating] = useState(false);
    var [clearing, setClearing] = useState(false);
    var [clearBusy, setClearBusy] = useState(false);
    var [deleteTarget, setDeleteTarget] = useState(null);
    var [deleting, setDeleting] = useState(false);
    var [citePreview, setCitePreview] = useState(null);

    var alive = useAlive();
    var detailSeq = useRef(0);

    function notesPath() {
      return '/notes' + KBApi.qs({
        type: typeFilter,
        status: statusFilter,
        q: q,
        limit: NOTE_PAGE_SIZE,
        offset: 0
      });
    }

    var notesState = KBUI.useAsync(
      function () {
        return KBApi.req('GET', notesPath());
      },
      [typeFilter, statusFilter, q, refreshTick]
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
      if (!p) return;
      pending.note = null;
      if (p.noteId) loadNote(p.noteId);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    function loadNote(noteId) {
      var seq = ++detailSeq.current;
      setSelectedId(noteId);
      setDetail({ loading: true, error: null, data: null });
      setMode('read');
      setConflict(false);
      setDeleteTarget(null);
      KBApi.req('GET', '/notes/' + enc(noteId)).then(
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
      KBApi.req('GET', '/notes/' + enc(noteId)).then(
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

    function deleteNote() {
      if (!deleteTarget || deleting) return;
      var target = deleteTarget;
      setDeleting(true);
      KBApi.req('DELETE', '/notes/' + enc(target.note_id), { base_rev: target.rev }).then(
        function () {
          if (!alive.current) return;
          setDeleting(false);
          setDeleteTarget(null);
          setSelectedId(null);
          setDetail({ loading: false, error: null, data: null });
          setMode('read');
          toast('ok', '笔记已删除，文件在回收站');
          notesState.reload();
        },
        function (err) {
          if (!alive.current) return;
          setDeleting(false);
          if (isConflict(err)) {
            setDeleteTarget(null);
            toast('err', '这条笔记已被修改，请刷新后重试');
            if (target.note_id) loadNote(target.note_id);
          } else {
            toast('err', errText(err));
          }
        }
      );
    }

    function onCiteClick(raw) {
      var cite = parseCite(raw);
      if (!cite) return;
      // 无页码、无标题锚点的 [[slug]] 优先当作笔记链接；找不到笔记再按资料 slug 查原文。
      if (!cite.page && !cite.heading && cite.slug) {
        KBApi.req('GET', '/notes/resolve?ref=' + enc(cite.slug)).then(
          function (data) {
            if (!alive.current) return;
            if (data && data.kind === 'note' && data.note_id) {
              loadNote(data.note_id);
            } else {
              setCitePreview({ slug: cite.slug, page: cite.page, heading: cite.heading });
            }
          },
          function () {
            // 不是笔记：保持原来的资料引用预览，由点击弹层去读原文。
            setCitePreview({ slug: cite.slug, page: cite.page, heading: cite.heading });
          }
        );
        return;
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
      h('div', { className: 'kbx-tool kbx-tool-narrow' }, h(KBUI.Select, { value: typeFilter, options: TYPE_OPTIONS, onChange: setTypeFilter })),
      h(
        'div',
        { className: 'kbx-tool kbx-tool-narrow' },
        h(KBUI.Select, {
          value: statusFilter,
          options: [
            { value: '', label: '默认（不含废弃）' },
            { value: 'active', label: 'active' },
            { value: 'open', label: 'open' },
            { value: 'conjecture', label: 'conjecture' },
            { value: 'refuted', label: 'refuted' },
            { value: 'superseded', label: 'superseded' },
            { value: 'archived', label: 'archived' }
          ],
          onChange: setStatusFilter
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
              notesState.reload();
            }
          },
          '刷新'
        ),
        h(
          KBUI.Btn,
          {
            size: 'sm',
            icon: 'trash',
            onClick: function () {
              setClearing(true);
            }
          },
          '清空'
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
      [typeFilter, statusFilter, q, refreshTick]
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
        title: q || typeFilter ? '没有匹配的笔记' : '还没有笔记',
        desc:
          q || typeFilter
            ? '换个关键词，或把筛选条件清空。'
            : '可以点「新建笔记」手写一条，也可以让 agent 用 kb_note_create 写入。',
        action:
          q || typeFilter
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
                  kind: 'ghost',
                  icon: 'trash',
                  title: '删除这条笔记',
                  onClick: function () {
                    setDeleteTarget(note);
                  }
                },
                '删除'
              ),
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
              onClose: function () {
                setCreating(false);
              },
              onCreated: onCreated
            })
          )
        : null,
      clearing
        ? h(KBUI.Confirm, {
            title: '清空全部笔记',
            desc:
              '会清空全局笔记库（所有资料库共用），旧笔记文件移到运行目录的回收站。此操作不可撤销。',
            danger: true,
            okText: '清空',
            loading: clearBusy,
            onCancel: function () {
              if (!clearBusy) setClearing(false);
            },
            onOk: function () {
              if (clearBusy) return;
              setClearBusy(true);
              KBApi.req('POST', '/notes/reset', { move_files: true })
                .then(function () {
                  setClearing(false);
                  setSelectedId(null);
                  setDetail({ loading: false, error: null, data: null });
                  toast('ok', '已清空全部笔记');
                  notesState.reload();
                })
                .catch(function (err) {
                  toast('err', (err && err.message) || '清空失败');
                })
                .then(function () {
                  setClearBusy(false);
                });
            }
          })
        : null,
      deleteTarget
        ? h(KBUI.Confirm, {
            title: '删除这条笔记',
            desc:
              '「' +
              (deleteTarget.title || deleteTarget.slug || deleteTarget.note_id) +
              '」会从列表、搜索索引和向量索引中移除；笔记文件移到运行目录的回收站。',
            danger: true,
            okText: '删除',
            loading: deleting,
            onCancel: function () {
              if (!deleting) setDeleteTarget(null);
            },
            onOk: deleteNote
          })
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
      var wantNotes = (targetValue || 'all') === 'notes';
      if (!collection && !wantNotes) return;
      var seq = ++reqSeq.current;
      lastQuery.current = text;
      setPreview({ loading: false, error: null, data: null, kind: null, meta: null });
      setState({ loading: true, error: null, data: null, term: text });
      var url = wantNotes
        ? '/notes/search' + KBApi.qs({ q: text, k: 8 })
        : '/collections/' +
          enc(collection) +
          '/search' +
          KBApi.qs({ store: store, q: text, k: 8, target: targetValue || 'all' });
      KBApi.req('GET', url).then(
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

    if (!collection && (target || 'all') !== 'notes') {
      return h(KBUI.Empty, {
        icon: 'folder',
        title: '还没有选择 collection',
        desc: '资料检索需要先选择一个 collection；切到「笔记」可以直接搜全局笔记。'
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
        (isNote ? '/notes/' : '/docs/') + enc(id) + (isNote ? '' : KBApi.qs({ store: store, collection: collection }))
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
          // 这个组件里状态 setter 是 setQ；`setQuery` 是「资料」屏那个兼容原生事件的包装，
          // 写在这里会 ReferenceError，整块搜索屏直接白屏（对话页「搜索」按钮就是为了它才被点开）。
          onChange: setQ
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

  // ---------- 待处理视图 ----------
  // 证据区自己拉一次 GET .../verify：列表里的 verify 可能是几分钟前的，
  // 放行前要看到最新的缺页 / 重复扫描；拉不到就退回列表里已有的结果。
  function PendingEvidence(props) {
    var batch = props.batch;
    var book = props.book;
    var res = KBUI.useAsync(
      function () {
        return PendingQueue.verify(batch.id, book.doc_id).then(
          function (data) {
            var record =
              data && data.verify ? data.verify : data && data.ok !== undefined ? data : null;
            if (!record) return book.verify || null;
            return record;
          },
          function (err) {
            if (book.verify) return book.verify;
            throw err;
          }
        );
      },
      [batch.id, String(book.doc_id || ''), String((book.verify && book.verify.checked_at) || '')]
    );

    var verify = res.data || null;
    var findings = pendingVerifyFindings(verify);
    var hard = findings.filter(function (f) {
      return !f.waivable;
    });
    var waivable = findings.filter(function (f) {
      return f.waivable;
    });

    function findingList(list) {
      if (!list.length) {
        return h('div', { className: 'kbx-muted' }, t('pending.evidence.none', '无'));
      }
      return h(
        'ul',
        { className: 'kbx-pending-findings' },
        list.map(function (f) {
          return h(
            'li',
            { key: f.id, className: 'kbx-pending-finding' },
            h('span', { className: 'kbx-pending-findingtitle' }, f.title),
            f.reason ? h('span', { className: 'kbx-pending-findingreason' }, f.reason) : null
          );
        })
      );
    }

    var body;
    if (res.loading) {
      body = h(KBUI.Loading, { text: t('pending.evidence.loading', '正在读取自检结果…') });
    } else if (res.error) {
      body = h(KBUI.ErrorBox, { error: res.error, onRetry: res.reload });
    } else if (!verify) {
      body = h('div', { className: 'kbx-muted' }, t('pending.book.verifyNone', '还没自检'));
    } else {
      body = h(
        'div',
        null,
        h(
          'div',
          { className: 'kbx-pending-evidencehead' },
          h(
            KBUI.Tag,
            { kind: verify.ok === false ? 'err' : 'brand' },
            verify.ok === false
              ? t('pending.book.verifyFail', '自检未通过')
              : t('pending.book.verifyOk', '自检通过')
          ),
          verify.checked_at
            ? h(
                'span',
                { className: 'kbx-muted kbx-mono' },
                tmpl(t('pending.evidence.checked', '自检时间：{time}'), {
                  time: fmtTime(verify.checked_at)
                })
              )
            : null,
          verify.expected_pages !== undefined
            ? h(
                'span',
                { className: 'kbx-muted' },
                tmpl(t('pending.evidence.pages', '页标记：{markers} / 期望 {expected}'), {
                  markers: verify.markers === undefined ? '—' : verify.markers,
                  expected: verify.expected_pages
                })
              )
            : null
        ),
        h(
          'div',
          { className: 'kbx-pending-evidencegroup' },
          h(
            'div',
            { className: 'kbx-pending-grouptitle' },
            t('pending.evidence.hardTitle', '硬项（必须修）')
          ),
          findingList(hard)
        ),
        h(
          'div',
          { className: 'kbx-pending-evidencegroup' },
          h(
            'div',
            { className: 'kbx-pending-grouptitle' },
            t('pending.evidence.waivableTitle', '可豁免项')
          ),
          findingList(waivable)
        ),
        findings.length
          ? null
          : h(
              'div',
              { className: 'kbx-pending-allgood' },
              t('pending.evidence.empty', '没有 finding：自检没有发现问题，直接归档即可。')
            )
      );
    }

    return h(
      'div',
      { className: 'kbx-pending-evidence' },
      h(
        'div',
        { className: 'kbx-pending-evidencebar' },
        h('span', { className: 'kbx-pending-label' }, t('pending.evidence.title', '自检证据')),
        h('span', { className: 'kbx-spacer' }),
        h(
          KBUI.Btn,
          { size: 'sm', kind: 'ghost', icon: 'refresh', loading: res.loading, onClick: res.reload },
          t('pending.evidence.retry', '重新读取')
        )
      ),
      body
    );
  }

  function Pending(props) {
    var snap = usePending();
    var rows = snap.rows || [];
    var details = snap.details || {};
    var detailErrors = snap.detailErrors || {};
    var attention = rows.filter(pendingNeedsAttention);
    var historyRows = rows.filter(pendingIsHistory);

    // 一次只开一个表单 / 一份证据：行数多的时候全开会把页面撑爆。
    var formKeyHook = useState(null);
    var formKey = formKeyHook[0];
    var setFormKey = formKeyHook[1];
    var reasonHook = useState('');
    var reason = reasonHook[0];
    var setReason = reasonHook[1];
    var byHook = useState(t('pending.release.byDefault', '本地用户'));
    var by = byHook[0];
    var setBy = byHook[1];
    var waivedHook = useState([]);
    var waived = waivedHook[0];
    var setWaived = waivedHook[1];
    var overrideHook = useState(false);
    var overrideOn = overrideHook[0];
    var setOverrideOn = overrideHook[1];
    var ackHook = useState('');
    var ack = ackHook[0];
    var setAck = ackHook[1];
    var formErrHook = useState('');
    var formErr = formErrHook[0];
    var setFormErr = formErrHook[1];
    var busyHook = useState(null);
    var busyKey = busyHook[0];
    var setBusyKey = busyHook[1];
    var evidenceHook = useState(null);
    var evidenceKey = evidenceHook[0];
    var setEvidenceKey = evidenceHook[1];
    var reopenHook = useState(null);
    var reopenBusy = reopenHook[0];
    var setReopenBusy = reopenHook[1];
    var historyHook = useState(false);
    var showHistory = historyHook[0];
    var setShowHistory = historyHook[1];

    useEffect(
      function () {
        OcrBatches.setHost(props.host);
      },
      [props.host]
    );

    function rowKey(batch, book) {
      return batch.id + '|' + String(book.doc_id || book.slug || '');
    }

    function bookTitle(book) {
      return String(book.title || book.slug || book.doc_id || '');
    }

    function openReleaseForm(batch, book) {
      setFormKey(rowKey(batch, book));
      setReason('');
      setBy(t('pending.release.byDefault', '本地用户'));
      setWaived([]);
      setOverrideOn(false);
      setAck('');
      setFormErr('');
    }

    function toggleWaived(id) {
      var next = waived.slice();
      var i = next.indexOf(id);
      if (i >= 0) next.splice(i, 1);
      else next.push(id);
      setWaived(next);
    }

    function submitRelease(batch, book) {
      var text = String(reason || '').trim();
      if (!text) {
        setFormErr(t('pending.release.reasonRequired', '请填写放行理由'));
        return;
      }
      var findings = pendingVerifyFindings(book.verify);
      var blocking = findings.filter(function (f) {
        return f.blocking;
      });
      var missing = blocking.filter(function (f) {
        return waived.indexOf(f.id) < 0;
      });
      if (missing.length) {
        setFormErr(
          tmpl(t('pending.release.missing', '还有 {n} 个阻塞项没有勾选：{list}'), {
            n: missing.length,
            list: missing
              .map(function (f) {
                return f.title;
              })
              .join('、')
          })
        );
        return;
      }
      var hard = blocking.filter(function (f) {
        return !f.waivable;
      });
      var hardSelected = hard.filter(function (f) {
        return waived.indexOf(f.id) >= 0;
      });
      var phrase = t('pending.release.ackPhrase', '我接受结构缺陷');
      if (hardSelected.length && String(ack || '').trim() !== phrase) {
        setFormErr(
          tmpl(t('pending.release.ackRequired', '接受结构硬项需要输入：{phrase}'), {
            phrase: phrase
          })
        );
        return;
      }
      var key = rowKey(batch, book);
      setFormErr('');
      setBusyKey(key);
      PendingQueue.release(batch.id, book.doc_id, {
        reason: text,
        waived: waived.slice(),
        by: String(by || '').trim() || t('pending.release.byDefault', '本地用户'),
        override: hardSelected.length > 0,
        acknowledge: hardSelected.length ? String(ack || '').trim() : ''
      }).then(
        function () {
          setBusyKey(null);
          setFormKey(null);
          setReason('');
          toast(
            'ok',
            tmpl(t('pending.release.ok', '已放行并归档：{title}'), { title: bookTitle(book) })
          );
        },
        function (err) {
          setBusyKey(null);
          var archiveStage = !!(err && err.kbStage === 'archive');
          var text2 = tmpl(
            t(
              archiveStage ? 'pending.release.archiveFail' : 'pending.release.fail',
              archiveStage ? '已放行，但归档失败：{msg}' : '放行失败：{msg}'
            ),
            { msg: (err && err.message) || String(err) }
          );
          setFormErr(text2);
          toast('err', text2);
        }
      );
    }

    function doReopen(batch) {
      if (batch.state !== 'done') return;
      setReopenBusy(batch.id);
      PendingQueue.reopen(batch.id).then(
        function () {
          setReopenBusy(null);
          toast(
            'ok',
            tmpl(t('pending.reopen.ok', '已重开阶段 2：{id}'), { id: batch.id })
          );
        },
        function (err) {
          setReopenBusy(null);
          toast(
            'err',
            tmpl(t('pending.reopen.fail', '重开阶段 2 失败：{msg}'), {
              msg: (err && err.message) || String(err)
            })
          );
        }
      );
    }

    function renderFindingCheck(finding) {
      var checked = waived.indexOf(finding.id) >= 0;
      var locked = !finding.waivable && !overrideOn;
      return h(
        'label',
        {
          key: finding.id,
          className: KBUI.cls('kbx-pending-check', locked && 'is-disabled'),
          title: finding.reason || ''
        },
        h('input', {
          type: 'checkbox',
          checked: checked,
          disabled: locked,
          onChange: function () {
            if (!locked) toggleWaived(finding.id);
          }
        }),
        h('span', { className: 'kbx-pending-checktext' }, finding.title),
        finding.reason
          ? h('span', { className: 'kbx-pending-checkreason kbx-muted' }, finding.reason)
          : null
      );
    }

    function renderReleaseForm(batch, book) {
      var findings = pendingVerifyFindings(book.verify);
      var blocking = findings.filter(function (f) {
        return f.blocking;
      });
      var hard = blocking.filter(function (f) {
        return !f.waivable;
      });
      var hardSelected = hard.filter(function (f) {
        return waived.indexOf(f.id) >= 0;
      });
      var missing = blocking.filter(function (f) {
        return waived.indexOf(f.id) < 0;
      });
      var phrase = t('pending.release.ackPhrase', '我接受结构缺陷');
      var ackOk = !hardSelected.length || String(ack || '').trim() === phrase;
      var ready = !!String(reason || '').trim() && !missing.length && ackOk;
      var key = rowKey(batch, book);

      function setOverride(on) {
        setOverrideOn(on);
        if (!on) {
          // 关掉 override 时把已勾选的硬项一并撤掉，避免留下看不见的豁免。
          setWaived(
            waived.filter(function (id) {
              var hit = findings.filter(function (f) {
                return f.id === id;
              })[0];
              return !hit || hit.waivable;
            })
          );
        }
      }

      return h(
        'div',
        { className: 'kbx-pending-form' },
        h(
          'div',
          { className: 'kbx-pending-formtitle' },
          tmpl(t('pending.release.title', '放行并归档：{title}'), { title: bookTitle(book) })
        ),
        h(
          'p',
          { className: 'kbx-pending-hint' },
          t(
            'pending.release.hint',
            '放行只针对这一次归档：理由与豁免项会记进批次事件；下次重开阶段 2 仍会重新自检。'
          )
        ),
        h(
          KBUI.Field,
          {
            label: t('pending.release.reason', '放行理由'),
            required: true,
            error: formErr || undefined
          },
          h(KBUI.Textarea, {
            value: reason,
            rows: 3,
            placeholder: t(
              'pending.release.reasonPlaceholder',
              '例如：缺页是原书装订问题，正文已人工看过'
            ),
            onChange: function (value) {
              setReason(value);
            }
          })
        ),
        h(
          KBUI.Field,
          { label: t('pending.release.by', '操作人') },
          h(KBUI.Input, {
            value: by,
            onChange: function (value) {
              setBy(value);
            }
          })
        ),
        findings.length
          ? h(
              'div',
              { className: 'kbx-pending-checks' },
              h(
                'div',
                { className: 'kbx-pending-grouptitle' },
                t('pending.release.waived', '勾选要豁免的 finding')
              ),
              findings.map(renderFindingCheck)
            )
          : h(
              'div',
              { className: 'kbx-muted' },
              t('pending.release.noWaivable', '没有可豁免的 finding')
            ),
        hard.length
          ? h(
              'div',
              { className: 'kbx-pending-override' },
              h(
                'label',
                { className: 'kbx-pending-check' },
                h('input', {
                  type: 'checkbox',
                  checked: overrideOn,
                  onChange: function (event) {
                    setOverride(!!event.target.checked);
                  }
                }),
                h(
                  'span',
                  { className: 'kbx-pending-checktext' },
                  t('pending.release.override', '仍要归档（接受结构缺陷）')
                )
              ),
              h(
                'p',
                { className: 'kbx-pending-hint' },
                t(
                  'pending.release.overrideHint',
                  '结构硬项默认不能放行；勾选后需逐条勾选硬项并输入确认语，归档会标记为“不完整”，原 PDF 与运行目录保留。'
                )
              ),
              overrideOn
                ? h(
                    KBUI.Field,
                    { label: t('pending.release.ack', '确认语') },
                    h(KBUI.Input, {
                      value: ack,
                      placeholder: phrase,
                      onChange: function (value) {
                        setAck(value);
                      }
                    })
                  )
                : null
            )
          : null,
        missing.length
          ? h(
              'div',
              { className: 'kbx-pending-formerr' },
              tmpl(t('pending.release.missing', '还有 {n} 个阻塞项没有勾选：{list}'), {
                n: missing.length,
                list: missing
                  .map(function (f) {
                    return f.title;
                  })
                  .join('、')
              })
            )
          : null,
        h(
          'div',
          { className: 'kbx-form-actions' },
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'ghost',
              disabled: busyKey === key,
              onClick: function () {
                setFormKey(null);
              }
            },
            t('pending.release.cancel', '取消放行')
          ),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'primary',
              icon: 'check',
              loading: busyKey === key,
              disabled: busyKey === key || !ready,
              onClick: function () {
                submitRelease(batch, book);
              }
            },
            busyKey === key
              ? t('pending.release.busy', '正在归档…')
              : t('pending.release.submit', '确认放行并归档')
          )
        )
      );
    }

    function renderBook(batch, book) {
      var key = rowKey(batch, book);
      var title = bookTitle(book);
      var status = book.status || 'pending';
      var verify = book.verify || null;
      var findings = pendingVerifyFindings(verify);
      var blocking = findings.filter(function (f) {
        return f.blocking;
      });
      var hard = findings.filter(function (f) {
        return !f.waivable;
      });
      var canRelease = pendingCanRelease(book);
      var evidenceOpen = evidenceKey === key;
      var formOpen = formKey === key;
      return h(
        'article',
        { key: key, className: KBUI.cls('kbx-pending-book', status === 'archived' && 'is-archived') },
        h(
          'div',
          { className: 'kbx-pending-bookhead' },
          h('span', { className: 'kbx-pending-booktitle', title: title }, title),
          h(
            KBUI.Tag,
            {
              kind:
                status === 'parked'
                  ? 'warn'
                  : status === 'failed'
                    ? 'err'
                    : status === 'ocr_done'
                      ? 'brand'
                      : null
            },
            pendingStatusLabel(status)
          ),
          verify
            ? h(
                KBUI.Tag,
                { kind: verify.ok === false ? 'err' : 'brand' },
                verify.ok === false
                  ? t('pending.book.verifyFail', '自检未通过')
                  : t('pending.book.verifyOk', '自检通过')
              )
            : h(KBUI.Tag, { kind: null }, t('pending.book.verifyNone', '还没自检')),
          h('span', { className: 'kbx-spacer' }),
          h('span', { className: 'kbx-pending-bookid kbx-mono' }, String(book.doc_id || ''))
        ),
        status === 'parked'
          ? h(
              'div',
              { className: 'kbx-pending-park' },
              h('span', { className: 'kbx-pending-label' }, t('pending.book.park', '搁置原因')),
              h(
                'span',
                { className: 'kbx-pending-parktext' },
                book.park_reason || t('pending.book.noPark', '没有记录原因')
              )
            )
          : null,
        blocking.length
          ? h(
              'div',
              { className: 'kbx-pending-blocking' },
              h(
                KBUI.Tag,
                { kind: hard.length ? 'err' : 'warn' },
                hard.length
                  ? t('pending.book.blocking', '硬项')
                  : t('pending.book.waivable', '可豁免')
              ),
              h(
                'span',
                { className: 'kbx-pending-blockingtext' },
                blocking
                  .map(function (f) {
                    return f.title;
                  })
                  .join(' · ') +
                  (blocking.length > 2
                    ? ' · ' + tmpl(t('pending.book.more', '还有 {n} 项'), { n: blocking.length - 2 })
                    : '')
              )
            )
          : null,
        h(
          'div',
          { className: 'kbx-pending-bookactions' },
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'ghost',
              icon: 'eye',
              onClick: function () {
                setEvidenceKey(evidenceOpen ? null : key);
              }
            },
            evidenceOpen
              ? t('pending.book.hideEvidence', '收起证据')
              : t('pending.book.evidence', '查看证据')
          ),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'primary',
              icon: 'check',
              disabled: !canRelease,
              title: canRelease
                ? undefined
                : status === 'archived'
                  ? t('pending.book.archived', '已归档')
                  : pendingStatusLabel(status),
              onClick: function () {
                if (formOpen) setFormKey(null);
                else openReleaseForm(batch, book);
              }
            },
            t('pending.book.release', '放行并归档')
          ),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'ghost',
              icon: 'refresh',
              disabled: batch.state !== 'done',
              title:
                batch.state !== 'done'
                  ? t('pending.reopen.onlyDone', '只有已完成（done）的批次可以重开阶段 2')
                  : undefined,
              loading: reopenBusy === batch.id,
              onClick: function () {
                doReopen(batch);
              }
            },
            t('pending.book.reopen', '重开阶段 2')
          ),
          batch.stage2_session_id
            ? h(
                KBUI.Btn,
                {
                  size: 'sm',
                  kind: 'ghost',
                  icon: 'external',
                  onClick: function () {
                    OcrBatches.openSession(batch.stage2_session_id);
                  }
                },
                t('pending.book.openStage2', '打开阶段 2')
              )
            : null
        ),
        evidenceOpen ? h(PendingEvidence, { batch: batch, book: book }) : null,
        formOpen ? renderReleaseForm(batch, book) : null
      );
    }

    function renderBatch(batch) {
      var detail = details[batch.id] || null;
      var detailErr = detailErrors[batch.id] || null;
      var books = (detail && detail.books) || [];
      var active = books
        .filter(function (b) {
          return b && b.status !== 'archived';
        })
        .sort(function (a, b) {
          return pendingStatusOrder(a) - pendingStatusOrder(b);
        });
      var archivedBooks = books.length - active.length;
      var counts = pendingCounts(batch);
      var stateLabel =
        batch.state === 'needs_human'
          ? t('pending.state.needs_human', '待人工')
          : t('pending.state.done', '已完成');
      return h(
        'section',
        { key: batch.id, className: 'kbx-pending-batch' },
        h(
          'header',
          { className: 'kbx-pending-batchhead' },
          h('span', { className: 'kbx-pending-batchtitle' }, t('pending.batch.detail', '批次详情')),
          h(KBUI.Tag, { kind: batch.state === 'needs_human' ? 'warn' : 'brand' }, stateLabel),
          h(
            'span',
            { className: 'kbx-pending-batchmeta' },
            tmpl(t('pending.batch.counts', '共 {total} 本 · 已归档 {archived} · 待处理 {pending}'), {
              total: batch.count || 0,
              archived: counts.archived || 0,
              pending: pendingCountOf(batch)
            }),
            counts.parked
              ? h(
                  'span',
                  { className: 'kbx-pending-batchpill' },
                  tmpl(t('pending.count.parked', '{n} 本搁置'), { n: counts.parked })
                )
              : null,
            counts.ocr_done
              ? h(
                  'span',
                  { className: 'kbx-pending-batchpill' },
                  tmpl(t('pending.count.ocrDone', '{n} 本待归档'), { n: counts.ocr_done })
                )
              : null
          ),
          h('span', { className: 'kbx-spacer' }),
          h('span', { className: 'kbx-pending-batchid kbx-mono' }, String(batch.id)),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'ghost',
              icon: 'refresh',
              onClick: function () {
                PendingQueue.refresh();
              }
            },
            t('pending.refresh', '刷新')
          )
        ),
        batch.error
          ? h(
              'div',
              { className: 'kbx-alert kbx-alert-danger' },
              h('div', { className: 'kbx-alert-body' }, String(batch.error))
            )
          : null,
        !detail && detailErr
          ? h(
              'div',
              { className: 'kbx-alert kbx-alert-danger' },
              h(
                'div',
                { className: 'kbx-alert-body' },
                tmpl(t('pending.detailFail', '读不到批次详情：{msg}'), {
                  msg: (detailErr && detailErr.message) || String(detailErr)
                })
              ),
              h(
                KBUI.Btn,
                {
                  size: 'sm',
                  kind: 'ghost',
                  icon: 'refresh',
                  onClick: function () {
                    PendingQueue.refresh();
                  }
                },
                t('action.retry', '重试')
              )
            )
          : null,
        !detail && !detailErr
          ? h(
              'div',
              { className: 'kbx-pending-loading kbx-muted' },
              t('pending.book.booksLoading', '正在读取书目…')
            )
          : null,
        active.map(function (book) {
          return renderBook(batch, book);
        }),
        archivedBooks > 0
          ? h(
              'div',
              { className: 'kbx-pending-archivednote kbx-muted' },
              tmpl(t('pending.batch.archived', '{n} 本已归档'), { n: archivedBooks })
            )
          : null,
        detail && !active.length
          ? h(
              'div',
              { className: 'kbx-pending-archivednote kbx-muted' },
              t('pending.book.allArchived', '这本书已经归档。')
            )
          : null
      );
    }

    var historyBlock = historyRows.length
      ? h(
          'section',
          { className: 'kbx-pending-history' },
          h(
            'button',
            {
              type: 'button',
              className: 'kbx-pending-historyhead',
              onClick: function () {
                setShowHistory(!showHistory);
              }
            },
            h(KBUI.Icon, { name: 'chevron', size: 14 }),
            h(
              'span',
              { className: 'kbx-pending-historytitle' },
              t('pending.history', '历史批次（已归档）')
            ),
            h(
              'span',
              { className: 'kbx-muted' },
              tmpl(t('pending.history.count', '{n} 个批次'), { n: historyRows.length })
            ),
            h('span', { className: 'kbx-spacer' }),
            h(
              'span',
              { className: 'kbx-muted' },
              showHistory
                ? t('pending.history.hide', '收起历史')
                : t('pending.history.show', '展开历史')
            )
          ),
          showHistory
            ? historyRows.map(function (batch) {
                var counts = pendingCounts(batch);
                return h(
                  'div',
                  { key: batch.id, className: 'kbx-pending-historyrow' },
                  h('span', { className: 'kbx-pending-batchid kbx-mono' }, String(batch.id)),
                  h(
                    'span',
                    { className: 'kbx-muted' },
                    tmpl(
                      t('pending.batch.counts', '共 {total} 本 · 已归档 {archived} · 待处理 {pending}'),
                      {
                        total: batch.count || 0,
                        archived: counts.archived || 0,
                        pending: pendingCountOf(batch)
                      }
                    )
                  ),
                  h(
                    'span',
                    { className: 'kbx-muted kbx-mono' },
                    fmtTime(batch.updated_at)
                  )
                );
              })
            : null
        )
      : null;

    return h(
      'div',
      { className: 'kbx kbx-pending' },
      h(
        'div',
        { className: 'kbx-pending-head' },
        h(
          'div',
          { className: 'kbx-pending-heading' },
          h('h2', { className: 'kbx-pending-title' }, t('pending.title', '待处理')),
          h(
            'p',
            { className: 'kbx-pending-sub' },
            t(
              'pending.subtitle',
              '阶段 2 搁置的书需要人给结论：放行并归档，或重开阶段 2 再跑一遍。'
            )
          )
        ),
        h(
          'div',
          { className: 'kbx-pending-headmeta' },
          snap.at
            ? h(
                'span',
                { className: 'kbx-muted kbx-mono' },
                tmpl(t('pending.updated', '更新于 {time}'), { time: fmtTime(snap.at) })
              )
            : null,
          h('span', { className: 'kbx-muted' }, t('pending.poll', '每 4 秒自动刷新')),
          h(
            KBUI.Btn,
            {
              size: 'sm',
              kind: 'ghost',
              icon: 'refresh',
              onClick: function () {
                PendingQueue.refresh();
              }
            },
            t('pending.refresh', '刷新')
          )
        )
      ),
      snap.error && !rows.length
        ? h(KBUI.ErrorBox, {
            error: snap.error,
            onRetry: function () {
              PendingQueue.refresh();
            }
          })
        : null,
      !snap.loaded && !rows.length ? h(KBUI.Loading, { text: t('state.loading', '加载中…') }) : null,
      snap.loaded && !attention.length
        ? h(KBUI.Empty, {
            icon: 'check',
            title: t('pending.empty', '没有待处理的批次'),
            desc: t(
              'pending.emptyDesc',
              '阶段 2 搁置（parked）或识别完成还没归档的书，会汇总到这里。'
            )
          })
        : null,
      attention.map(renderBatch),
      historyBlock
    );
  }

  // ---------- 学习（真实 daemon /learning/* API） ----------
  //
  // 这里只做「取数 + 表单 + 调用真实接口」，图谱本身仍是 client/src/47-learning.js
  // 的纯展示组件（KBLearning.Graph）。学习线与会话的绑定走 Host /learning/bind，
  // 由 46-agent.js 的 DockBar 负责；主面板按 daemon 的 /learning/resume 续学。

  var LEARNING_RELATION_OPTIONS = [
    { value: 'prerequisite', label: '前置（prerequisite）' },
    { value: 'part_of', label: '组成（part_of）' },
    { value: 'instantiates', label: '实例化（instantiates）' },
    { value: 'assesses', label: '测评（assesses）' },
    { value: 'trains_with', label: '联合训练（trains_with）' },
    { value: 'related', label: '相关（related）' }
  ];

  var LEARNING_KIND_OPTIONS = [
    { value: 'concept', label: '概念' },
    { value: 'skill', label: '技能' },
    { value: 'pattern', label: '范式 / pattern' },
    { value: 'work', label: '作品' }
  ];

  function learningStatusLabel(status) {
    var map = (typeof KBLearning !== 'undefined' && KBLearning.STATUS) || {};
    return map[status] || '未开始';
  }

  function learningChangeLabel(status) {
    var map = (typeof KBLearning !== 'undefined' && KBLearning.CHANGE_STATUS) || {};
    return map[status] || status || '待处理';
  }

  function learningErrorText(err) {
    if (!err) return '未知错误';
    if (err.code === 'network') return '连不上知识管家服务（offline），检查 daemon 后重试。';
    return errText(err);
  }

  function Learning(props) {
    var p = props || {};
    var store = p.store || p.storeId || p.store_id;
    var collection = p.collection || p.collectionId || p.collection_id || '';

    var [activeLineId, setActiveLineId] = useState(null);
    var [selectedDomainId, setSelectedDomainId] = useState(null);
    var [tick, setTick] = useState(0);

    var [domainTitle, setDomainTitle] = useState('');
    var [domainSlug, setDomainSlug] = useState('');
    var [conceptTitle, setConceptTitle] = useState('');
    var [conceptKind, setConceptKind] = useState('concept');
    var [edgeSource, setEdgeSource] = useState('');
    var [edgeTarget, setEdgeTarget] = useState('');
    var [edgeRelation, setEdgeRelation] = useState('prerequisite');
    var [memberConceptId, setMemberConceptId] = useState('');

    var [projectTitle, setProjectTitle] = useState('');
    var [projectDomain, setProjectDomain] = useState('');
    var [projectGoal, setProjectGoal] = useState('');

    var [formBusy, setFormBusy] = useState(false);
    var [formError, setFormError] = useState(null);

    var [trainTargets, setTrainTargets] = useState([]);
    var [trainDelta, setTrainDelta] = useState('0.1');
    var [trainNote, setTrainNote] = useState('');
    var [trainBusy, setTrainBusy] = useState(false);
    var [trainError, setTrainError] = useState(null);
    var [trainingResults, setTrainingResults] = useState([]);
    var [undoing, setUndoing] = useState('');

    function reload() {
      setTick(function (n) {
        return n + 1;
      });
    }

    var load = KBUI.useAsync(
      function () {
        var failures = [];
        function safe(promise, label, fallback) {
          return promise.catch(function (err) {
            failures.push({ label: label, error: err });
            return fallback;
          });
        }
        var resumeQs = KBApi.qs({ store: store, line_id: activeLineId || undefined });
        return Promise.all([
          safe(KBApi.req('GET', '/learning/domains' + KBApi.qs({ store: store })), '学习域', { domains: [] }),
          safe(KBApi.req('GET', '/learning/concepts' + KBApi.qs({ store: store })), '知识点', { concepts: [] }),
          safe(KBApi.req('GET', '/learning/resume' + resumeQs), '续学位置', { status: 'empty' }),
          safe(KBApi.req('GET', '/learning/events' + KBApi.qs({ store: store, limit: 20 })), '最近事件', { events: [] }),
          safe(KBApi.req('GET', '/learning/graph' + KBApi.qs({ store: store, max_nodes: 500 })), '图谱进度', {
            nodes: [],
            edges: [],
            domain_progress: []
          })
        ]).then(function (rows) {
          var resume = rows[2] && typeof rows[2] === 'object' ? rows[2] : { status: 'empty' };
          var lineId = resume.line && resume.line.line_id ? resume.line.line_id : '';
          var legacy = Promise.resolve(null);
          if (lineId && collection) {
            legacy = KBApi.req('GET', '/lines/' + enc(lineId) + KBApi.qs({ store: store, collection: collection })).catch(
              function () {
                return null;
              }
            );
          }
          return legacy.then(function (lineDetail) {
            return {
              domains: Array.isArray(rows[0] && rows[0].domains) ? rows[0].domains : [],
              concepts: Array.isArray(rows[1] && rows[1].concepts) ? rows[1].concepts : [],
              resume: resume,
              events: Array.isArray(rows[3] && rows[3].events) ? rows[3].events : [],
              progress: Array.isArray(rows[4] && rows[4].domain_progress) ? rows[4].domain_progress : [],
              graph: rows[4],
              lineDetail: lineDetail,
              failures: failures
            };
          });
        });
      },
      [store, collection, activeLineId, tick]
    );

    var data = load.data;
    var domains = (data && data.domains) || [];
    var concepts = (data && data.concepts) || [];
    var events = (data && data.events) || [];
    var progress = (data && data.progress) || [];
    var resume = (data && data.resume) || { status: 'empty' };
    var failures = (data && data.failures) || [];

    useEffect(
      function () {
        if (!data) return;
        var exists = false;
        for (var i = 0; i < domains.length; i += 1) {
          if (domains[i].domain_id === selectedDomainId) exists = true;
        }
        if (exists) return;
        var wanted = resume.line && resume.line.current_domain_id ? resume.line.current_domain_id : '';
        for (var j = 0; j < domains.length; j += 1) {
          if (domains[j].domain_id === wanted) {
            setSelectedDomainId(wanted);
            return;
          }
        }
        if (domains.length) setSelectedDomainId(domains[0].domain_id);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },
      [data]
    );

    useEffect(
      function () {
        if (!data) return;
        var withMembers = domains
          .filter(function (domain) {
            return concepts.some(function (concept) {
              return (concept.domains || []).some(function (item) {
                return item && item.domain_id === domain.domain_id;
              });
            });
          })
          .map(function (domain) {
            return domain.domain_id;
          });
        setTrainTargets(function (current) {
          var kept = current.filter(function (id) {
            return withMembers.indexOf(id) >= 0;
          });
          return kept.length ? kept : withMembers;
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },
      [data]
    );

    var progressById = useMemo(
      function () {
        var map = {};
        progress.forEach(function (row) {
          if (row && row.domain_id) map[row.domain_id] = row;
        });
        return map;
      },
      [data]
    );

    var graphDomains = useMemo(
      function () {
        if (typeof KBLearning === 'undefined' || !KBLearning.adaptDomains) return [];
        return KBLearning.adaptDomains({ domains: domains, concepts: concepts, progress: progress, events: events });
      },
      [data]
    );

    var pattern = useMemo(
      function () {
        if (typeof KBLearning === 'undefined' || !KBLearning.adaptPattern) {
          return { id: 'learning', title: '学习项目', description: '', meta: '' };
        }
        var title = data && data.lineDetail && data.lineDetail.title ? data.lineDetail.title : '';
        return KBLearning.adaptPattern({
          line: resume.line,
          domains: graphDomains,
          selectedDomainId: selectedDomainId,
          title: title
        });
      },
      [data, graphDomains, selectedDomainId]
    );

    var selectedDomain = useMemo(
      function () {
        for (var i = 0; i < domains.length; i += 1) {
          if (domains[i].domain_id === selectedDomainId) return domains[i];
        }
        return null;
      },
      [data, selectedDomainId]
    );

    var memberConcepts = useMemo(
      function () {
        if (!selectedDomainId) return [];
        return concepts.filter(function (concept) {
          return (concept.domains || []).some(function (item) {
            return item && item.domain_id === selectedDomainId;
          });
        });
      },
      [data, selectedDomainId]
    );

    var trainingData = useMemo(
      function () {
        if (!trainingResults.length || typeof KBLearning === 'undefined' || !KBLearning.adaptTraining) return null;
        return KBLearning.adaptTraining('联合训练结果', trainingResults);
      },
      [trainingResults]
    );

    function scoreOf(domainId) {
      var row = progressById[domainId];
      return row ? row.derived_score : null;
    }

    function titleOf(domainId) {
      for (var i = 0; i < domains.length; i += 1) {
        if (domains[i].domain_id === domainId) return domains[i].title || domainId;
      }
      return domainId;
    }

    function membersOf(domainId) {
      return concepts.filter(function (concept) {
        return (concept.domains || []).some(function (item) {
          return item && item.domain_id === domainId;
        });
      });
    }

    function withBusy(fn) {
      setFormBusy(true);
      setFormError(null);
      return Promise.resolve()
        .then(fn)
        .then(function () {
          setFormBusy(false);
          reload();
        })
        .catch(function (err) {
          setFormBusy(false);
          setFormError(err);
        });
    }

    function createDomain() {
      var title = String(domainTitle || '').trim();
      if (!title) {
        setFormError({ code: 'bad_request', message: '学习域名称不能为空。' });
        return;
      }
      var body = { title: title };
      if (String(domainSlug || '').trim()) body.slug = String(domainSlug).trim();
      withBusy(function () {
        return KBApi.req('POST', '/learning/domains', body).then(function (created) {
          setDomainTitle('');
          setDomainSlug('');
          if (created && created.domain_id) setSelectedDomainId(created.domain_id);
          toast('ok', '已新建学习域：' + (created && created.title ? created.title : title));
        });
      });
    }

    function createConcept() {
      var title = String(conceptTitle || '').trim();
      if (!title) {
        setFormError({ code: 'bad_request', message: '知识点名称不能为空。' });
        return;
      }
      if (!selectedDomainId) {
        setFormError({ code: 'bad_request', message: '先在左侧选择一个学习域。' });
        return;
      }
      withBusy(function () {
        return KBApi.req('POST', '/learning/concepts', {
          title: title,
          kind: conceptKind || 'concept',
          domain_ids: [selectedDomainId]
        }).then(function () {
          setConceptTitle('');
          toast('ok', '知识点已加入当前学习域');
        });
      });
    }

    function createEdge() {
      if (!edgeSource || !edgeTarget) {
        setFormError({ code: 'bad_request', message: '请选择关系的起点和终点知识点。' });
        return;
      }
      if (edgeSource === edgeTarget) {
        setFormError({ code: 'bad_request', message: '关系的起点和终点不能是同一个知识点。' });
        return;
      }
      withBusy(function () {
        return KBApi.req('POST', '/learning/edges', {
          source_concept_id: edgeSource,
          target_concept_id: edgeTarget,
          relation: edgeRelation
        }).then(function () {
          toast('ok', '关系已写入：' + edgeRelation);
        });
      });
    }

    function addMember() {
      if (!memberConceptId || !selectedDomainId) {
        setFormError({ code: 'bad_request', message: '选择知识点和当前学习域。' });
        return;
      }
      withBusy(function () {
        return KBApi.req('POST', '/learning/concepts/' + enc(memberConceptId) + '/domains', {
          domain_id: selectedDomainId
        }).then(function () {
          setMemberConceptId('');
          toast('ok', '知识点已加入当前学习域');
        });
      });
    }

    function createProject() {
      var title = String(projectTitle || '').trim();
      if (!title) {
        setFormError({ code: 'bad_request', message: '学习项目名称不能为空。' });
        return;
      }
      if (!collection) {
        setFormError({ code: 'bad_request', message: '面板还没有选择资料库，无法新建学习项目。' });
        return;
      }
      var domainId = projectDomain || selectedDomainId || '';
      if (!domainId) {
        setFormError({ code: 'bad_request', message: '先新建一个学习域，再创建学习项目。' });
        return;
      }
      withBusy(function () {
        return KBApi.req('POST', '/collections/' + enc(collection) + '/lines', {
          store: store,
          title: title,
          goal: String(projectGoal || ''),
          status: 'active'
        }).then(function (line) {
          if (!line || !line.line_id) throw new Error('服务端没有返回学习线 ID');
          var members = membersOf(domainId);
          return KBApi.req('PUT', '/learning/lines/' + enc(line.line_id), {
            status: 'active',
            current_domain_id: domainId,
            current_concept_id: members.length ? members[0].concept_id : undefined
          }).then(function () {
            setProjectTitle('');
            setProjectGoal('');
            setActiveLineId(line.line_id);
            setSelectedDomainId(domainId);
            toast('ok', '学习项目已创建：' + title);
          });
        });
      });
    }

    function chooseLine(lineId) {
      if (!lineId) return;
      setActiveLineId(lineId);
      setFormError(null);
    }

    function toggleTrainTarget(domainId) {
      setTrainTargets(function (current) {
        var at = current.indexOf(domainId);
        if (at >= 0) {
          return current.filter(function (id) {
            return id !== domainId;
          });
        }
        return current.concat([domainId]);
      });
    }

    function runTraining() {
      if (typeof KBLearning === 'undefined' || !KBLearning.statusFromScore) {
        setTrainError({ code: 'bad_request', message: '图谱适配器不可用，无法训练。' });
        return;
      }
      var value = Number(trainDelta);
      if (!isFinite(value) || value === 0 || value < -1 || value > 1) {
        setTrainError({ code: 'bad_request', message: '训练量必须在 [-1,1] 内且不为 0。' });
        return;
      }
      var targets = trainTargets.filter(function (id) {
        return membersOf(id).length > 0;
      });
      if (!targets.length) {
        setTrainError({ code: 'bad_request', message: '至少勾选一个含知识点的学习域。' });
        return;
      }
      var results = [];
      setTrainBusy(true);
      setTrainError(null);
      setTrainingResults([]);
      var chain = targets.reduce(function (promise, domainId) {
        return promise.then(function () {
          var members = membersOf(domainId);
          var concept = members[0];
          var before = scoreOf(domainId);
          return KBApi.req('POST', '/learning/trainings', {
            concept_id: concept.concept_id,
            delta: value,
            scope_type: 'domain',
            domain_id: domainId,
            line_id: resume.line && resume.line.line_id ? resume.line.line_id : undefined,
            kind: 'practice',
            evidence: {
              source: 'learning-ui',
              summary: String(trainNote || '').trim() || '联合训练：' + titleOf(domainId)
            },
            metadata: { ui: 'learning', domain_label: titleOf(domainId) }
          }).then(
            function (event) {
              var effect = event && Array.isArray(event.effects) ? event.effects[0] || {} : {};
              results.push({
                domainId: domainId,
                label: titleOf(domainId),
                from: KBLearning.percent(before),
                to: KBLearning.percent(effect.after_score),
                status: 'applied',
                eventId: event && event.event_id ? event.event_id : '',
                message: '已写入事件 ' + (event && event.event_id ? event.event_id : '') + '（原子）',
                evidence: (typeof KBLearning.evidenceFromRaw === 'function' ? KBLearning.evidenceFromRaw(event.evidence, event, 't') : [])
              });
            },
            function (err) {
              results.push({
                domainId: domainId,
                label: titleOf(domainId),
                from: KBLearning.percent(before),
                to: KBLearning.percent(before),
                status: 'failed',
                eventId: '',
                message: learningErrorText(err),
                evidence: []
              });
            }
          );
        });
      }, Promise.resolve());
      chain.then(function () {
        setTrainingResults(results.slice());
        setTrainBusy(false);
        reload();
      });
    }

    function undoChange(change) {
      if (!change || !change.eventId) return;
      setUndoing(change.eventId);
      KBApi.req('POST', '/learning/trainings/' + enc(change.eventId) + '/revert', {
        reason: 'learning-ui 撤销'
      }).then(
        function (event) {
          setUndoing('');
          setTrainingResults(function (current) {
            return current.map(function (row) {
              if (row.eventId !== change.eventId) return row;
              return Object.assign({}, row, {
                status: 'rolled_back',
                message: '已撤销，补偿事件 ' + (event && event.event_id ? event.event_id : ''),
                revertEventId: event && event.event_id ? event.event_id : ''
              });
            });
          });
          toast('ok', '已撤销：' + change.label);
          reload();
        },
        function (err) {
          setUndoing('');
          setTrainError(err);
        }
      );
    }

    function resolveDocId(slug) {
      if (!collection) return Promise.resolve('');
      return KBApi.req('GET', '/collections/' + enc(collection) + '/docs' + KBApi.qs({ store: store })).then(
        function (res) {
          var docs = Array.isArray(res && res.docs) ? res.docs : [];
          for (var i = 0; i < docs.length; i += 1) {
            if (String(docs[i].slug || '') === String(slug)) return docs[i].doc_id || docs[i].id || '';
          }
          return '';
        }
      );
    }

    function openEvidence(evidence) {
      if (!evidence) return;
      if (evidence.kind === 'note' && evidence.noteId) {
        openNoteNav(p, evidence.noteId);
        return;
      }
      if (evidence.docId || evidence.slug) {
        var open = function (docId) {
          if (!docId) {
            toast('warn', '找不到资料 ' + (evidence.slug || ''));
            return;
          }
          if (typeof KBReader !== 'undefined' && KBReader && typeof KBReader.open === 'function') {
            KBReader.open({
              docId: docId,
              page: evidence.bookPage ? Number(evidence.bookPage) : undefined,
              pdfPage: evidence.pdfPage ? Number(evidence.pdfPage) : undefined,
              title: evidence.title || evidence.label
            });
          }
        };
        if (evidence.docId) open(evidence.docId);
        else resolveDocId(evidence.slug).then(open);
        return;
      }
      toast('info', evidence.label || '这条证据没有可跳转的目标');
    }

    function evidenceButtons(list) {
      var rows = Array.isArray(list) ? list : [];
      if (!rows.length) return null;
      return h(
        'div',
        { className: 'kb-learning-evidence-links' },
        rows.slice(0, 6).map(function (evidence, i) {
          return h(
            'button',
            {
              key: 'ev-' + i,
              type: 'button',
              className: 'kb-learning-evidence-link',
              onClick: function () {
                openEvidence(evidence);
              },
              title: evidence.detail || ''
            },
            (evidence.kind === 'note' ? '笔记 · ' : evidence.kind === 'pdf' ? 'PDF · ' : '证据 · ') +
              (evidence.label || evidence.id || '')
          );
        })
      );
    }

    function renderResume() {
      var line = resume.line || null;
      var candidates = Array.isArray(resume.candidates) ? resume.candidates : [];
      var body = [];
      if (line && line.line_id) {
        var lineTitle = data && data.lineDetail && data.lineDetail.title ? data.lineDetail.title : '';
        body.push(
          h(
            'div',
            { className: 'kb-learning-resume-current' },
            h('strong', null, lineTitle || '学习线 ' + line.line_id),
            h('span', { className: 'kb-mono' }, line.line_id),
            h('span', null, '状态：' + (line.status || 'active')),
            resume.current_domain
              ? h('span', null, '当前域：' + (resume.current_domain.title || resume.current_domain.domain_id || ''))
              : null,
            resume.current_concept
              ? h('span', null, '当前知识点：' + (resume.current_concept.title || resume.current_concept.concept_id || ''))
              : null,
            h(
              KBUI.Btn,
              {
                size: 'sm',
                kind: 'ghost',
                onClick: function () {
                  setActiveLineId(null);
                }
              },
              '回到默认续学'
            )
          )
        );
      }
      if (resume.status === 'ambiguous') {
        body.push(
          h('p', { className: 'kb-learning-hint' }, '有多条活跃学习线，必须明确选择一条；平台不会替你挑。'),
          h(
            'div',
            { className: 'kb-learning-candidates' },
            candidates.map(function (candidate, i) {
              var id = candidate.line_id || (candidate.line && candidate.line.line_id) || '';
              return h(
                'button',
                {
                  key: 'cand-' + i,
                  type: 'button',
                  className: 'kb-learning-candidate' + (id === activeLineId ? ' is-active' : ''),
                  onClick: function () {
                    chooseLine(id);
                  }
                },
                h('strong', null, id || '未知学习线'),
                h('span', null, '状态：' + ((candidate.status || (candidate.line && candidate.line.status)) || 'active'))
              );
            })
          )
        );
      }
      if (resume.status === 'empty' || (!line && !candidates.length)) {
        body.push(
          h('p', { className: 'kb-learning-hint' }, '还没有可续学的学习线。新建一个学习项目，或直接创建学习域。'),
          h(
            'div',
            { className: 'kb-learning-inline-form' },
            KBUI.Input
              ? h(KBUI.Input, {
                  value: projectTitle,
                  onChange: function (value) {
                    setProjectTitle(value);
                  },
                  placeholder: '学习项目名称，例如：Partimento 入门'
                })
              : null,
            h(KBUI.Select, {
              value: projectDomain || selectedDomainId || '',
              options: domains.map(function (domain) {
                return { value: domain.domain_id, label: domain.title || domain.domain_id };
              }),
              onChange: function (value) {
                setProjectDomain(value);
              },
              placeholder: '初始学习域'
            }),
            KBUI.Input
              ? h(KBUI.Input, {
                  value: projectGoal,
                  onChange: function (value) {
                    setProjectGoal(value);
                  },
                  placeholder: '学习目标（可选）'
                })
              : null,
            h(
              KBUI.Btn,
              {
                kind: 'primary',
                loading: formBusy,
                disabled: !collection,
                onClick: createProject,
                title: collection ? '' : '面板还没有选择资料库'
              },
              '新建学习项目'
            )
          )
        );
      }
      if (!body.length) {
        body.push(h('p', { className: 'kb-learning-hint' }, '续学状态：' + (resume.status || 'unknown')));
      }
      return h(
        'section',
        { className: 'kb-learning-project', 'data-resume-status': resume.status || 'empty' },
        h('h3', null, '学习项目 / 续学'),
        body,
        evidenceButtons(
          (resume.recent_events || []).reduce(function (all, event) {
            return all.concat(typeof KBLearning !== 'undefined' ? KBLearning.evidenceFromRaw(event.evidence, event, 'r') : []);
          }, [])
        )
      );
    }

    function renderDomainsPanel() {
      return h(
        'section',
        { className: 'kb-learning-domains' },
        h('h3', null, '学习域'),
        domains.length
          ? h(
              'div',
              { className: 'kb-learning-domain-grid' },
              domains.map(function (domain) {
                var row = progressById[domain.domain_id];
                var members = membersOf(domain.domain_id);
                return h(
                  'button',
                  {
                    key: domain.domain_id,
                    type: 'button',
                    className:
                      'kb-learning-domain-card' + (domain.domain_id === selectedDomainId ? ' is-active' : ''),
                    'data-domain-id': domain.domain_id,
                    onClick: function () {
                      setSelectedDomainId(domain.domain_id);
                    }
                  },
                  h('strong', null, domain.title || domain.domain_id),
                  h('span', { className: 'kb-learning-domain-meta' }, (members.length ? members.length : 0) + ' 个知识点'),
                  h(
                    'span',
                    { className: 'kb-learning-domain-meta' },
                    row ? '派生进度 ' + KBLearning.percent(row.derived_score) : '暂无派生进度'
                  )
                );
              })
            )
          : h(KBUI.Empty, {
              icon: 'book',
              title: '还没有学习域',
              desc: '先创建学习域，再往里添加知识点、建关系和联合训练。'
            }),
        h(
          'div',
          { className: 'kb-learning-inline-form' },
          h(KBUI.Input, {
            value: domainTitle,
            onChange: function (value) {
              setDomainTitle(value);
            },
            placeholder: '新学习域名称'
          }),
          h(KBUI.Input, {
            value: domainSlug,
            onChange: function (value) {
              setDomainSlug(value);
            },
            placeholder: 'slug（可选）'
          }),
          h(KBUI.Btn, { kind: 'primary', loading: formBusy, onClick: createDomain }, '新建学习域')
        ),
        formError ? h('div', { className: 'kb-learning-banner kb-learning-banner-error', role: 'alert' }, learningErrorText(formError)) : null
      );
    }

    function renderGraph() {
      if (typeof KBLearning === 'undefined' || !KBLearning.Graph) {
        return h(KBUI.ErrorBox, { error: { code: 'internal', message: '图谱组件未打进构建（47-learning.js）' } });
      }
      return h(
        'section',
        { className: 'kb-learning-graph-section' },
        h(KBLearning.Graph, {
          data: { pattern: pattern, domains: graphDomains },
          title: '域学习图谱',
          subtitle: '节点是学习域，边来自当前 pattern；点击节点查看证据，点证据打开笔记或 PDF。',
          maxVisibleDomains: 6,
          onSelectDomain: function (domain) {
            if (domain && domain.id) setSelectedDomainId(domain.id);
          },
          onOpenNote: function (noteId) {
            openNoteNav(p, noteId);
          },
          onOpenCitation: function (evidence) {
            openEvidence(evidence);
          },
          onOpenPdf: function (evidence) {
            openEvidence(evidence);
          },
          onOpenEvidence: function (evidence) {
            openEvidence(evidence);
          }
        }),
        trainingData
          ? h(KBLearning.Graph, {
              data: { pattern: pattern, domains: graphDomains, training: trainingData },
              title: '最近一次联合训练',
              defaultExpanded: false,
              onOpenNote: function (noteId) {
                openNoteNav(p, noteId);
              },
              onOpenPdf: function (evidence) {
                openEvidence(evidence);
              },
              onOpenCitation: function (evidence) {
                openEvidence(evidence);
              },
              onOpenEvidence: function (evidence) {
                openEvidence(evidence);
              }
            })
          : null
      );
    }

    function renderConcepts() {
      if (!selectedDomain) {
        return h(KBUI.Empty, { icon: 'book', title: '先选择一个学习域' });
      }
      var allForMember = concepts.filter(function (concept) {
        return !(concept.domains || []).some(function (item) {
          return item && item.domain_id === selectedDomainId;
        });
      });
      var conceptOptions = concepts.map(function (concept) {
        return { value: concept.concept_id, label: concept.title || concept.concept_id };
      });
      return h(
        'section',
        { className: 'kb-learning-concepts' },
        h('h3', null, '域内容 · ' + (selectedDomain.title || selectedDomain.domain_id)),
        memberConcepts.length
          ? h(
              'ul',
              { className: 'kb-learning-concept-list' },
              memberConcepts.map(function (concept) {
                return h(
                  'li',
                  { key: concept.concept_id, 'data-concept-id': concept.concept_id },
                  h('strong', null, concept.title || concept.concept_id),
                  h('span', { className: 'kb-learning-concept-kind' }, concept.kind || 'concept'),
                  evidenceButtons(
                    typeof KBLearning !== 'undefined'
                      ? KBLearning.adaptDomain(selectedDomain, {
                          progress: progressById[selectedDomainId],
                          concepts: [concept],
                          events: []
                        }).evidence
                      : []
                  )
                );
              })
            )
          : h('p', { className: 'kb-learning-hint' }, '当前学习域还没有知识点。'),
        h(
          'div',
          { className: 'kb-learning-forms' },
          h(
            'div',
            { className: 'kb-learning-form' },
            h('h4', null, '新建知识点'),
            h(KBUI.Input, {
              value: conceptTitle,
              onChange: function (value) {
                setConceptTitle(value);
              },
              placeholder: '知识点名称'
            }),
            h(KBUI.Select, {
              value: conceptKind,
              options: LEARNING_KIND_OPTIONS,
              onChange: function (value) {
                setConceptKind(value);
              }
            }),
            h(KBUI.Btn, { kind: 'primary', loading: formBusy, onClick: createConcept }, '加入当前域')
          ),
          h(
            'div',
            { className: 'kb-learning-form' },
            h('h4', null, '编辑关系'),
            h(KBUI.Select, {
              value: edgeSource,
              options: conceptOptions,
              onChange: function (value) {
                setEdgeSource(value);
              },
              placeholder: '起点知识点'
            }),
            h(KBUI.Select, {
              value: edgeTarget,
              options: conceptOptions,
              onChange: function (value) {
                setEdgeTarget(value);
              },
              placeholder: '终点知识点'
            }),
            h(KBUI.Select, {
              value: edgeRelation,
              options: LEARNING_RELATION_OPTIONS,
              onChange: function (value) {
                setEdgeRelation(value);
              }
            }),
            h(KBUI.Btn, { loading: formBusy, onClick: createEdge }, '写入关系')
          ),
          h(
            'div',
            { className: 'kb-learning-form' },
            h('h4', null, '把已有知识点加入当前域'),
            h(KBUI.Select, {
              value: memberConceptId,
              options: allForMember.map(function (concept) {
                return { value: concept.concept_id, label: concept.title || concept.concept_id };
              }),
              onChange: function (value) {
                setMemberConceptId(value);
              },
              placeholder: allForMember.length ? '选择知识点' : '没有可加入的知识点'
            }),
            h(KBUI.Btn, { loading: formBusy, disabled: !allForMember.length, onClick: addMember }, '加入当前域')
          )
        )
      );
    }

    function renderTraining() {
      return h(
        'section',
        { className: 'kb-learning-training-form', 'data-training-status': trainingData ? trainingData.status : '' },
        h('h3', null, '联合训练'),
        h(
          'p',
          { className: 'kb-learning-hint' },
          '勾选多个学习域后逐域写入原子训练事件；每个域要么成功、要么失败，失败不改进度。'
        ),
        h(
          'div',
          { className: 'kb-learning-targets' },
          domains.map(function (domain) {
            var count = membersOf(domain.domain_id).length;
            return h(
              'label',
              {
                key: 'target-' + domain.domain_id,
                className: 'kb-learning-target' + (count ? '' : ' is-disabled'),
                'data-train-target': domain.domain_id
              },
              h('input', {
                type: 'checkbox',
                checked: trainTargets.indexOf(domain.domain_id) >= 0,
                disabled: !count,
                onChange: function () {
                  toggleTrainTarget(domain.domain_id);
                }
              }),
              h('span', null, (domain.title || domain.domain_id) + ' · ' + count + ' 个知识点')
            );
          })
        ),
        h(
          'div',
          { className: 'kb-learning-inline-form' },
          h('input', {
            className: 'kb-input',
            type: 'number',
            step: '0.05',
            min: '-1',
            max: '1',
            value: trainDelta,
            'aria-label': '训练量',
            onChange: function (event) {
              setTrainDelta(event.target.value);
            }
          }),
          h(KBUI.Input, {
            value: trainNote,
            onChange: function (value) {
              setTrainNote(value);
            },
            placeholder: '证据说明（写进每个事件）'
          }),
          h(
            KBUI.Btn,
            { kind: 'primary', loading: trainBusy, disabled: trainBusy, onClick: runTraining },
            '运行联合训练'
          )
        ),
        trainError
          ? h('div', { className: 'kb-learning-banner kb-learning-banner-error', role: 'alert' }, learningErrorText(trainError))
          : null,
        trainingResults.length
          ? h(
              'div',
              { className: 'kb-learning-training-results' },
              h('h4', null, '逐域结果'),
              trainingResults.map(function (change, i) {
                return h(
                  'div',
                  {
                    key: 'change-' + i,
                    className: 'kb-learning-change',
                    'data-change-domain': change.domainId,
                    'data-change-status': change.status
                  },
                  h('strong', null, change.label),
                  h('span', { className: 'kb-learning-change-status' }, learningChangeLabel(change.status)),
                  h('span', null, (change.from || '—') + ' → ' + (change.to || '—')),
                  change.eventId
                    ? h('code', { className: 'kb-learning-event-id' }, change.eventId)
                    : h('span', { className: 'kb-learning-hint' }, '无事件 ID（未写入）'),
                  h('span', { className: 'kb-learning-hint' }, change.message || ''),
                  change.status === 'applied' && change.eventId
                    ? h(
                        KBUI.Btn,
                        {
                          size: 'sm',
                          loading: undoing === change.eventId,
                          onClick: function () {
                            undoChange(change);
                          }
                        },
                        '撤销'
                      )
                    : null,
                  evidenceButtons(change.evidence)
                );
              })
            )
          : null
      );
    }

    function renderEvents() {
      if (!events.length) return null;
      return h(
        'section',
        { className: 'kb-learning-events' },
        h('h3', null, '最近训练事件'),
        h(
          'ul',
          { className: 'kb-learning-event-list' },
          events.slice(0, 12).map(function (event) {
            var row = typeof KBLearning !== 'undefined' ? KBLearning.adaptEvent(event) : { id: event.event_id, kind: event.kind };
            var evidence = typeof KBLearning !== 'undefined' ? KBLearning.evidenceFromRaw(event.evidence, event, 'e') : [];
            return h(
              'li',
              { key: row.id || 'event', 'data-event-id': row.id, className: 'kb-learning-event' },
              h('code', null, row.id || '—'),
              h('span', null, row.kind || ''),
              h('span', null, lessonTimestamp(row.occurredAt)),
              row.reversedBy ? h('span', { className: 'kb-learning-badge' }, '已撤销') : null,
              row.reverses ? h('span', { className: 'kb-learning-badge' }, '补偿事件') : null,
              evidenceButtons(evidence)
            );
          })
        )
      );
    }

    function lessonTimestamp(value) {
      if (!value) return '';
      try {
        return KBUI.fmtTime(value);
      } catch (e) {
        return String(value);
      }
    }

    var head = h(
      'div',
      { className: 'kb-view-head' },
      h('div', null, h('h2', null, '学习'), h('p', { className: 'kb-view-sub' }, '学习项目、领域图谱与跨域联合训练（真实 /learning API）')),
      h(
        'div',
        { className: 'kb-view-actions' },
        h(
          KBUI.Btn,
          {
            size: 'sm',
            kind: 'ghost',
            icon: 'refresh',
            onClick: reload
          },
          '刷新'
        )
      )
    );

    var banner = null;
    if (failures.length) {
      banner = h(
        'div',
        { className: 'kb-learning-banner kb-learning-banner-partial', role: 'status' },
        '部分数据加载失败：' +
          failures
            .map(function (item) {
              return item.label + '（' + learningErrorText(item.error) + '）';
            })
            .join('；') +
          '。页面其余部分仍可用。'
      );
    }

    if (load.loading && !data) {
      return h('div', { className: 'kb-learning-view' }, head, h(KBUI.Loading, { text: '加载学习数据…' }));
    }
    if (load.error) {
      return h(
        'div',
        { className: 'kb-learning-view' },
        head,
        h(KBUI.ErrorBox, { error: load.error, onRetry: reload }),
        h(
          'p',
          { className: 'kb-learning-hint' },
          load.error && load.error.code === 'network' ? '当前离线：daemon 不可达。' : '学习数据加载失败。'
        )
      );
    }
    if (!data || !domains.length) {
      return h(
        'div',
        { className: 'kb-learning-view' },
        head,
        banner,
        h(KBUI.Empty, {
          icon: 'book',
          title: '还没有学习域',
          desc: '先创建一个学习域；也可以先建学习项目，再往里加知识点。'
        }),
        renderResume(),
        renderDomainsPanel()
      );
    }

    return h(
      'div',
      { className: 'kb-learning-view', 'data-store': store || '', 'data-collection': collection || '' },
      head,
      banner,
      renderResume(),
      renderDomainsPanel(),
      renderGraph(),
      renderConcepts(),
      renderTraining(),
      renderEvents()
    );
  }

  // useOcrBatches 也要导出：面板顶栏要能显示「批量 OCR 47%」的常驻入口，
  // 否则用户切到别的页就看不到后台跑到哪了。
  return { Sources: Sources, Notes: Notes, Lines: Lines, Search: Search, Learning: Learning, OcrBatches: OcrBatches, useOcrBatches: useOcrBatches, Pending: Pending, PendingQueue: PendingQueue, usePending: usePending };
})();
