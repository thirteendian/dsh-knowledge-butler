/**
 * 知识管家 · 内嵌阅读器（P12）
 *
 * 用途：在面板里整本打开 PDF（同源 iframe + #page=N），支持多标签；
 *      宿主或 CSP 挡住 iframe 时，可切到「逐页」模式用单页位图兜底，
 *      也可以用「在 Skim 中打开」把当前页交给本机 Skim。
 * 依赖：20-common.js 的 KBUI / KBApi 与构建时同作用域的全局 React。
 * 约定：标签状态挂在模块级，任何视图都能调用 KBReader.open；
 *      Overlay 由 KBShell 常驻渲染，没有标签时返回 null。
 */
var KBReader = (function () {
  'use strict';

  var h = React.createElement;
  var UI = KBUI;

  var FALLBACK_BASE = '/api/knowledge-butler';
  var DEFAULT_DPI = 150;
  var FALLBACK_TITLE = '未命名资料';
  // P1-H3：iframe 对 404/断网也会触发 load，光靠 onLoad 分不出失败，
  // 所以挂 iframe 前先用 Range 探测一次（8000ms 超时）。
  var PDF_PROBE_TIMEOUT = 8000;

  // 标签状态：{docId, page, title, mode:'pdf'|'page', pages}
  var tabs = [];
  var activeIndex = -1;
  var lastMode = 'pdf';
  var listeners = [];
  var infoLoading = {};
  var infoPages = {};
  // 书页 → PDF 页的逐页映射（老语料里不少书是分段偏移，没这张表跳不准）。
  var infoPdfMap = {};
  // P2-03：每本书都会往这三个表里写一条，长会话里会一直涨；只保留最近 64 本。
  var INFO_CACHE_MAX = 64;

  function capInfo(obj) {
    if (!obj) return obj;
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length - INFO_CACHE_MAX; i += 1) delete obj[keys[i]];
    return obj;
  }
  // 没有 book_to_pdf 时用 page_offset 兜底：{kind:'same'|'offset'|'unknown'|'spread', delta}
  var infoOffset = {};
  // 跨页扫描的页数关系（span vs pages），用来判断「书页=PDF 页」还是 ceil(book/2)
  var infoSpread = {};
  // P2-03：pdfinfo 缓存按文档数设上限，长会话翻很多本书也不会无限涨。
  var MAX_INFO_DOCS = 200;

  function touchInfo(key) {
    var known = Object.prototype.hasOwnProperty.call(infoPages, key);
    if (known) return;
    var keys = Object.keys(infoPages);
    if (keys.length < MAX_INFO_DOCS) return;
    var drop = keys[0];
    delete infoPages[drop];
    delete infoPdfMap[drop];
    delete infoOffset[drop];
    delete infoSpread[drop];
  }

  /**
   * 书页 → PDF 页。
   *
   * 第三个参数 explicit 是**调用方已经知道答案**的 PDF 页码（例如跳转记录里的
   * pdf_page，或书页映射缺失时用户直接给的 PDF 页）。显式值优先于任何映射，
   * 非法值（<=0 / 非数字）一律忽略，回落到映射逻辑。
   */
  function pdfPageOf(docId, bookPage, explicit) {
    var forced = toInt(explicit, 0);
    if (forced > 0) return forced;
    var key = String(docId);
    var page = normalizePage(bookPage);
    // 1) 逐页映射最准；命不中继续走 page_offset（与服务端 book_page_to_pdf 同序），
    //    不能在这里把书页直接当 PDF 页返回。
    var map = infoPdfMap[key];
    if (map) {
      var hit = map[String(page)];
      if (hit !== undefined && hit !== null) {
        var n = toInt(hit, 0);
        if (n > 0) return n;
      }
    }
    // 2) page_offset：delta 约定是「书页 - PDF 页」，所以 pdf = book - delta。
    var offset = infoOffset[key] || { kind: 'same' };
    var kind = offset.kind || 'same';
    if (kind === 'offset') {
      var pdfPage = page - toInt(offset.delta, 0);
      return pdfPage >= 1 ? pdfPage : null;
    }
    if (kind === 'same') return page;
    if (kind === 'unknown') {
      // 分段公式（book = a*pdf + b）客户端不解析：绝不猜。
      return null;
    }
    // 3) spread：按书页跨度与 PDF 页数的关系判断（与服务端一致）。
    if (kind === 'spread' || offset.spread) {
      var meta = infoSpread[key];
      if (meta) {
        var pages = toInt(meta.pages, 0);
        var range = meta.bookRange;
        if (pages > 0 && range && range.length === 2) {
          var span = toInt(range[1], 0) - toInt(range[0], 0) + 1;
          if (span <= pages * 1.2) return page;
          if (Math.abs(span - pages * 2) <= Math.max(1, Math.round(pages * 0.02))) {
            return Math.ceil(page / 2);
          }
        }
      }
      return null;
    }
    return null;
  }

  // ---------- 小工具 ----------

  function apiBase() {
    if (typeof KBApi !== 'undefined' && KBApi && KBApi.base) {
      return String(KBApi.base).replace(/\/+$/, '');
    }
    return FALLBACK_BASE;
  }

  function enc(value) {
    return encodeURIComponent(String(value === undefined || value === null ? '' : value));
  }

  function errText(err) {
    if (!err) return UI.t('reader.fail.network', '服务没有响应');
    if (typeof err === 'string') return err;
    if (err.message) return String(err.message);
    return String(err);
  }

  /** 文案：优先字典，缺键用中文兜底（en 字典由 05-locale.js 保证同键）。 */
  function T(key, fallback) {
    return UI && typeof UI.t === 'function' ? UI.t(key, fallback) : fallback;
  }

  function TPL(text, vars) {
    return UI && typeof UI.tmpl === 'function' ? UI.tmpl(text, vars) : text;
  }

  function notify(kind, text) {
    try {
      if (UI && typeof UI.notify === 'function') UI.notify(kind, text);
    } catch (e) {
      /* 提示失败不影响阅读 */
    }
  }

  function toInt(value, fallback) {
    var n = parseInt(value, 10);
    if (!isFinite(n)) n = fallback;
    return n;
  }

  function normalizePage(value) {
    var n = toInt(value, 1);
    return n < 1 ? 1 : n;
  }

  function indexOfDoc(docId) {
    var key = String(docId);
    for (var i = 0; i < tabs.length; i += 1) {
      if (String(tabs[i].docId) === key) return i;
    }
    return -1;
  }

  function activeTab() {
    return tabs[activeIndex] || null;
  }

  function totalPages(tab) {
    if (!tab) return 0;
    if (tab.pages > 0) return tab.pages;
    var known = infoPages[String(tab.docId)];
    return known > 0 ? known : 0;
  }

  function emit() {
    var snapshot = listeners.slice();
    for (var i = 0; i < snapshot.length; i += 1) {
      try {
        snapshot[i]();
      } catch (e) {
        /* 单个订阅者出错不阻塞其它订阅者 */
      }
    }
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.push(fn);
    return function () {
      var i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    };
  }

  // ---------- 地址 ----------

  function pdfUrl(docId, page, explicit) {
    // 每次翻页都换 src（Overlay 里 key 含 docId+page 强制重建），
    // 因为 Chrome 内置 PDF 阅读器只在首次加载时解析 #page 片段。
    // 片段里的页码必须是 PDF 页码，书页要靠 book_to_pdf 换算。
    var pdfPage = pdfPageOf(docId, page, explicit);
    var fragment = pdfPage ? '#page=' + pdfPage + '&view=FitH&toolbar=1' : '';
    return apiBase() + '/docs/' + enc(docId) + '/pdf' + fragment;
  }

  function pageUrl(docId, page) {
    return apiBase() + '/docs/' + enc(docId) + '/page.png?n=' + page + '&dpi=' + DEFAULT_DPI;
  }

  // ---------- 页数（逐页模式显示「共 N 页」） ----------

  function loadInfo(docId, force) {
    var key = String(docId);
    if (!key) return;
    if (infoLoading[key]) return;
    if (!force && infoPages[key]) return;
    var pending;
    try {
      pending = KBApi.req('GET', '/docs/' + enc(key) + '/pdfinfo');
    } catch (e) {
      return;
    }
    infoLoading[key] = true;
    Promise.resolve(pending).then(
      function (data) {
        infoLoading[key] = false;
        var pages = data && data.pages !== undefined && data.pages !== null ? toInt(data.pages, 0) : 0;
        // 书页总数可能大于 PDF 页数（跨页扫描一本书页占半页扫描）。
        var bookRange = data && data.book_pages;
        if (bookRange && bookRange.length === 2) {
          var last = toInt(bookRange[1], 0);
          if (last > pages) pages = last;
        }
        // 逐页映射是异步到手的，到手的这一刻必须重渲染一次：拿到映射之前
        // iframe 里放的是书页号，映射之后同一书页要换成 PDF 页码，不重渲染
        // 就会一直停错页（点 p.49 落到 PDF 第 49 页而不是第 32 页）。
        var mapArrived = false;
        if (data && data.book_to_pdf && (force || !infoPdfMap[key])) {
          infoPdfMap[key] = data.book_to_pdf;
          mapArrived = true;
        }
        if (data && data.page_offset) infoOffset[key] = data.page_offset;
        capInfo(infoPages);
        capInfo(infoPdfMap);
        capInfo(infoOffset);
        if (data) {
          infoSpread[key] = {
            spread: !!data.spread || !!(data.page_offset && data.page_offset.spread),
            pages: pages,
            bookRange: data.book_pages
          };
        }
        if (force) delete infoPages[key];
        if (pages < 1) {
          if (mapArrived) emit();
          return;
        }
        touchInfo(key);
        infoPages[key] = pages;
        var changed = false;
        for (var i = 0; i < tabs.length; i += 1) {
          if (String(tabs[i].docId) === key && tabs[i].pages !== pages) {
            tabs[i].pages = pages;
            if (tabs[i].page > pages) tabs[i].page = pages;
            changed = true;
          }
        }
        if (changed || mapArrived) emit();
      },
      function () {
        infoLoading[key] = false;
      }
    );
  }

  /**
   * P2-02：目录/索引重建后 page_offset 与页数都可能变，缓存必须作废。
   * 不传 docId 表示整库作废（从设置页「重新加载仓库」回来时用）。
   */
  function invalidate(docId) {
    if (docId === undefined || docId === null || docId === '') {
      infoLoading = {};
      infoPages = {};
      infoPdfMap = {};
      infoOffset = {};
      for (var i = 0; i < tabs.length; i += 1) tabs[i].pages = 0;
      emit();
      return;
    }
    var key = String(docId);
    delete infoLoading[key];
    delete infoPages[key];
    delete infoPdfMap[key];
    delete infoOffset[key];
    for (var j = 0; j < tabs.length; j += 1) {
      if (String(tabs[j].docId) === key) tabs[j].pages = 0;
    }
    emit();
  }

  // ---------- 标签操作 ----------

  function fireOpen(tab) {
    var cb = null;
    try {
      cb = KBReader.__onOpen;
    } catch (e) {
      cb = null;
    }
    if (typeof cb !== 'function') return;
    try {
      cb({ docId: tab.docId, page: tab.page, pdfPage: tab.pdfPage || undefined, title: tab.title, mode: tab.mode });
    } catch (e) {
      /* shell 回调失败不影响阅读 */
    }
  }

  /**
   * 打开/激活一本书。
   * @param {{docId: string, page?: number, pdfPage?: number, title?: string, mode?: string, pages?: number}} target
   */
  function open(target) {
    var src = target || {};
    var docId = src.docId !== undefined && src.docId !== null ? String(src.docId) : '';
    if (!docId) {
      notify('warn', '没有指定要打开的资料');
      return null;
    }
    // 显式 PDF 页码（跳转记录里的 pdf_page）：优先于 book_to_pdf 映射，
    // 这样即使映射还没到手 / 这本书根本没有映射，也能直接落到正确的 PDF 页。
    var explicitPdf = toInt(src.pdfPage, 0);
    if (explicitPdf < 1) explicitPdf = 0;
    // 只给 pdfPage、没给 page 时，把 PDF 页码当作展示/翻页用的当前页；
    // 逐页模式仍然用书页号请求 page.png（换算交给服务端）。
    var hasPage = src.page !== undefined && src.page !== null && String(src.page) !== '';
    var page = normalizePage(hasPage ? src.page : explicitPdf || 1);
    var mode = src.mode === 'page' || src.mode === 'pdf' ? src.mode : lastMode;
    var title = src.title !== undefined && src.title !== null ? String(src.title) : '';
    var pages = src.pages !== undefined && src.pages !== null ? toInt(src.pages, 0) : 0;
    var idx = indexOfDoc(docId);
    var tab;

    if (idx >= 0) {
      tab = tabs[idx];
      if (title) tab.title = title;
      tab.mode = mode;
      // 再次打开同一本书：带上显式 PDF 页就更新，没带就清掉旧值回到映射，
      // 这样「不传 pdfPage 的调用」行为和以前完全一致。
      tab.pdfPage = explicitPdf;
      activeIndex = idx;
    } else {
      tab = {
        docId: docId,
        page: page,
        title: title || FALLBACK_TITLE,
        mode: mode,
        pages: pages > 0 ? pages : 0,
        pdfPage: explicitPdf
      };
      tabs.push(tab);
      activeIndex = tabs.length - 1;
    }

    // 已知总页数时先夹住，避免 iframe 停在一个不存在的页上。
    // 只在调用方给了书页时才夹；只给 pdfPage 时 page 是「借来展示」的 PDF 页，
    // 拿书页总数去夹可能反而改小（PDF 145 / 书 200 页这种跨页书）。
    var cap = totalPages(tab);
    if (cap > 0 && hasPage && page > cap) page = cap;
    tab.page = page;
    if (pages > 0) tab.pages = pages;
    if (cap > 0 && hasPage && tab.page > cap) tab.page = cap;

    lastMode = mode;
    emit();
    loadInfo(docId);
    fireOpen(tab);

    return {
      docId: tab.docId,
      page: tab.page,
      title: tab.title,
      mode: tab.mode,
      pages: totalPages(tab)
    };
  }

  /** 关闭指定标签；不传 docId 时关闭当前标签。 */
  function close(docId) {
    var idx;
    if (docId === undefined || docId === null || docId === '') {
      idx = activeIndex;
    } else {
      idx = indexOfDoc(docId);
    }
    if (idx < 0 || idx >= tabs.length) return false;

    tabs.splice(idx, 1);
    if (!tabs.length) {
      activeIndex = -1;
    } else if (idx < activeIndex) {
      activeIndex -= 1;
    } else if (idx === activeIndex) {
      activeIndex = Math.min(idx, tabs.length - 1);
    }
    emit();
    return true;
  }

  function activate(idx) {
    if (idx < 0 || idx >= tabs.length) return;
    if (idx === activeIndex) return;
    activeIndex = idx;
    emit();
  }

  /** 切换当前标签的阅读模式，并记住给下一次 open 使用。 */
  function setMode(mode) {
    if (mode !== 'pdf' && mode !== 'page') return false;
    lastMode = mode;
    var tab = activeTab();
    if (!tab) return false;
    if (tab.mode === mode) return true;
    tab.mode = mode;
    emit();
    return true;
  }

  function jumpTo(page) {
    var tab = activeTab();
    if (!tab) return;
    var next = normalizePage(page);
    var cap = totalPages(tab);
    if (cap > 0 && next > cap) next = cap;
    if (next === tab.page) return;
    tab.page = next;
    // explicit pdfPage 只属于 open(jump) 的初始定位；翻页后必须按新书页重算，
    // 否则 iframe 的 #page 会一直停在旧 PDF 页，annotations 也会错位。
    tab.pdfPage = 0;
    emit();
  }

  function stepBy(delta) {
    var tab = activeTab();
    if (!tab) return;
    jumpTo(tab.page + delta);
  }

  // ---------- 外部打开（Skim） ----------

  function openInSkim() {
    var tab = activeTab();
    if (!tab) return;
    var docId = tab.docId;
    var page = tab.page;
    var pending;
    try {
      pending = KBApi.req('POST', '/open-external', { doc_id: docId, page: page, app: 'skim' });
    } catch (e) {
      pending = Promise.reject(e);
    }
    Promise.resolve(pending).then(
      function () {
        notify('ok', '已在 Skim 中打开第 ' + page + ' 页');
      },
      function (err) {
        notify('warn', '在 Skim 中打开失败：' + errText(err));
      }
    );
  }

  // ---------- 键盘（window 捕获阶段，Esc 优先于外壳） ----------

  function isEditableTarget(target) {
    if (!target) return false;
    var tag = target.tagName ? String(target.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!target.isContentEditable;
  }

  function onKeyDown(ev) {
    if (!ev || !tabs.length) return;
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return;

    if (ev.key === 'Escape') {
      // P1-H5：Modal 打开时 Esc 先关 Modal。阅读器在 window 捕获阶段，
      // 这里必须让事件继续走到 document 上 Modal 的处理器，不能吞掉。
      var modals = 0;
      try {
        modals = UI && typeof UI.activeModals === 'function' ? UI.activeModals() : 0;
      } catch (e) {
        modals = 0;
      }
      if (modals > 0) return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      // 捕获阶段先于外壳的 Esc（例如搜索页会退回概览），避免关阅读器时顺带翻页。
      // 只 stopPropagation，不用 stopImmediatePropagation：同一节点上还挂着别的
      // 监听器（外壳 Esc、Modal），immediate 会一并吞掉。
      if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
      close();
      return;
    }

    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    // 页码输入框里左右键留给光标移动。
    if (isEditableTarget(ev.target)) return;
    if (typeof ev.preventDefault === 'function') ev.preventDefault();
    // 阅读器打开时不要让外壳同时响应左右键（例如切页/切条目）。
    if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
    stepBy(ev.key === 'ArrowRight' ? 1 : -1);
  }

  // ---------- Overlay 组件 ----------

  function Overlay(props) {
    var versionHook = React.useState(0);
    var version = versionHook[0];
    var setVersion = versionHook[1];

    var draftHook = React.useState('');
    var pageDraft = draftHook[0];
    var setPageDraft = draftHook[1];

    var loadedHook = React.useState('');
    var loaded = loadedHook[0];
    var setLoaded = loadedHook[1];

    var failedHook = React.useState('');
    var failed = failedHook[0];
    var setFailed = failedHook[1];

    var retryHook = React.useState(0);
    var retryToken = retryHook[0];
    var setRetryToken = retryHook[1];

    var probeHook = React.useState(null);
    var probe = probeHook[0];
    var setProbe = probeHook[1];

    // P2-2：逐页模式的页级标注（页眉/页脚/题注/谱例/人工补的图注）。
    var annosHook = React.useState([]);
    var annos = annosHook[0];
    var setAnnos = annosHook[1];

    var tab = activeTab();
    var hasTabs = tabs.length > 0;
    // 显式 PDF 页码也进 viewKey：同一书页重新 open({pdfPage}) 时要重置加载态并重建 iframe。
    var viewKey = tab
      ? String(tab.docId) + '|' + tab.page + '|' + tab.mode + '|p' + (tab.pdfPage || 0)
      : '';
    var pagePdf = tab && tab.mode === 'page'
      ? pdfPageOf(String(tab.docId), tab.page, tab.pdfPage)
      : 0;

    React.useEffect(function () {
      return subscribe(function () {
        setVersion(function (n) {
          return n + 1;
        });
      });
    }, []);

    React.useEffect(function () {
      if (UI && typeof UI.ensureStyles === 'function') UI.ensureStyles();
    }, []);

    React.useEffect(function () {
      setAnnos([]);
      if (!tab || tab.mode !== 'page' || !pagePdf) return undefined;
      var docId = String(tab.docId);
      var cancelled = false;
      KBApi.req('GET', '/docs/' + enc(docId) + '/annotations?pdf_page=' + encodeURIComponent(pagePdf))
        .then(function (data) {
          if (cancelled) return;
          var rows = data && Array.isArray(data.annotations) ? data.annotations : [];
          setAnnos(rows);
        }, function () {
          if (!cancelled) setAnnos([]);
        });
      return function () {
        cancelled = true;
      };
    }, [tab && tab.docId, tab && tab.mode, pagePdf]);

    // 激活标签或翻页后，页码输入框回到当前页，同时重置加载态。
    React.useEffect(
      function () {
        setPageDraft(tab ? String(tab.page) : '');
        setLoaded('');
        setFailed('');
      },
      [viewKey]
    );

    // P2-02：目录重建后 invalidate() 会清掉缓存并发 emit（只增 version）。
    // 所以 version 也必须进依赖，否则重渲染了却没人再去问一次 pdfinfo；
    // 命中缓存时 loadInfo 自己会早退，翻页/切标签不会多发请求。
    React.useEffect(
      function () {
        if (!tab) return;
        loadInfo(String(tab.docId));
      },
      [viewKey, retryToken, version]
    );

    // P1-H3：PDF 模式先探测再挂 iframe；探测失败给出失败态与「切到逐页」。
    React.useEffect(
      function () {
        if (!tab) return undefined;
        if (tab.mode !== 'pdf') return undefined;
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') return undefined;
        var doc = String(tab.docId);
        var at = tab.page;
        var probeKey = viewKey + '|' + retryToken;
        var cancelled = false;
        var timedOut = false;
        var timer = null;
        var ctl = null;
        try {
          if (typeof window.AbortController === 'function') ctl = new window.AbortController();
          else if (typeof AbortController === 'function') ctl = new AbortController();
        } catch (e) {
          ctl = null;
        }
        setProbe({ key: probeKey, status: 'pending', message: '' });
        timer = setTimeout(function () {
          timedOut = true;
          if (ctl && typeof ctl.abort === 'function') {
            try {
              ctl.abort();
            } catch (e) {
              /* 已结束 */
            }
          }
        }, PDF_PROBE_TIMEOUT);
        var opts = {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
          credentials: 'same-origin',
          cache: 'no-store'
        };
        if (ctl) opts.signal = ctl.signal;
        Promise.resolve()
          .then(function () {
            return window.fetch(pdfUrl(doc, at, tab.pdfPage), opts);
          })
          .then(
            function (res) {
              if (timer) clearTimeout(timer);
              if (cancelled) return;
              var status = res && res.status !== undefined && res.status !== null ? toInt(res.status, 0) : 0;
              if (status >= 200 && status < 400) {
                setProbe({ key: probeKey, status: 'ok', message: '' });
                return;
              }
              setProbe({ key: probeKey, status: 'error', message: 'HTTP ' + status });
            },
            function (err) {
              if (timer) clearTimeout(timer);
              if (cancelled) return;
              var msg = timedOut
                ? TPL(T('reader.fail.timeout', 'PDF 加载超时（{ms} 毫秒没有响应）。'), {
                    ms: PDF_PROBE_TIMEOUT
                  })
                : errText(err);
              setProbe({ key: probeKey, status: 'error', message: msg });
            }
          );
        return function () {
          cancelled = true;
          if (timer) clearTimeout(timer);
          if (ctl && typeof ctl.abort === 'function') {
            try {
              ctl.abort();
            } catch (e) {
              /* 已结束 */
            }
          }
        };
      },
      [viewKey, retryToken]
    );

    React.useEffect(
      function () {
        if (!hasTabs) return undefined;
        if (typeof window === 'undefined' || !window.addEventListener) return undefined;
        window.addEventListener('keydown', onKeyDown, true);
        return function () {
          window.removeEventListener('keydown', onKeyDown, true);
        };
      },
      [hasTabs]
    );

    if (!tab) return null;

    var docId = String(tab.docId);
    var page = tab.page;
    var mode = tab.mode === 'page' ? 'page' : 'pdf';
    var total = totalPages(tab);
    var title = tab.title || FALLBACK_TITLE;
    var key = docId + '|' + page + '|' + mode;
    // PDF 模式下把「换算后的 PDF 页码」也放进重建键：映射到达后同一书页的
    // PDF 页码会变，而 Chrome 只在 iframe 首次加载时解析 #page 片段，
    // 光改 src 不会重新跳页，必须换 key 让它真正重建。
    var elementKey =
      key + '|' + retryToken + (mode === 'pdf' ? '|p' + String(pdfPageOf(docId, page, tab.pdfPage)) : '');

    function markLoaded() {
      setLoaded(key);
      setFailed('');
    }

    function markFailed() {
      setFailed(key);
      setLoaded('');
    }

    function reloadView() {
      setRetryToken(function (n) {
        return n + 1;
      });
      setLoaded('');
      setFailed('');
    }

    function commitPage(quiet) {
      if (activeTab() !== tab) return;
      var text = String(pageDraft === undefined || pageDraft === null ? '' : pageDraft).trim();
      var next = parseInt(text, 10);
      if (!isFinite(next) || next < 1) {
        if (!quiet) notify('warn', '请输入大于 0 的页码');
        setPageDraft(String(page));
        return;
      }
      if (total > 0 && next > total) {
        if (!quiet) notify('warn', '页码超出范围（共 ' + total + ' 页）');
        next = total;
      }
      setPageDraft(String(next));
      if (next !== page) jumpTo(next);
    }

    var toolbar = h(
      'div',
      { className: 'kbr-bar' },
      h(
        'div',
        { className: 'kbr-bar-title' },
        h(UI.Icon, { name: 'book', size: 16 }),
        h('span', { className: 'kbr-bar-name', title: title }, title),
        h(
          'span',
          { className: 'kbr-bar-page' },
          TPL(T('reader.pageOf', '第 {n} 页'), { n: page }) + (total > 0 ? ' / ' + total : '')
        )
      ),
      h(
        'div',
        { className: 'kbr-bar-tools' },
        h(
          UI.Btn,
          {
            size: 'sm',
            icon: 'back',
            className: 'kbr-nav-btn',
            title: T('reader.prevTitle', '上一页（←）'),
            disabled: page <= 1,
            onClick: function () {
              stepBy(-1);
            }
          },
          T('reader.prev', '上一页')
        ),
        h(
          'label',
          { className: 'kbr-page-jump', title: T('reader.pageLabel', '页码') },
          h('span', { className: 'kb-vh' }, T('reader.pageLabel', '页码')),
          h(UI.Input, {
            className: 'kbr-page-input',
            value: pageDraft,
            placeholder: String(page),
            autoComplete: 'off',
            onChange: function (value) {
              setPageDraft(String(value).replace(/[^0-9]/g, '').slice(0, 5));
            },
            onEnter: function () {
              commitPage(false);
            },
            onBlur: function () {
              commitPage(true);
            }
          }),
          h('span', { className: 'kbr-total' }, total > 0 ? '共 ' + total + ' 页' : '页')
        ),
        h(
          UI.Btn,
          {
            size: 'sm',
            icon: 'chevron',
            className: 'kbr-nav-btn',
            title: T('reader.nextTitle', '下一页（→）'),
            disabled: total > 0 && page >= total,
            onClick: function () {
              stepBy(1);
            }
          },
          T('reader.next', '下一页')
        ),
        h(
          'div',
          { className: 'kbr-seg', role: 'group', 'aria-label': '阅读模式' },
          h(
            'button',
            {
              type: 'button',
              className: 'kbr-seg-btn' + (mode === 'pdf' ? ' kbr-seg-on' : ''),
              'aria-pressed': mode === 'pdf' ? 'true' : 'false',
              title: T('reader.mode.pdfTitle', '整本 PDF，保留原版式'),
              onClick: function () {
                setMode('pdf');
              }
            },
            T('reader.mode.pdf', 'PDF')
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'kbr-seg-btn' + (mode === 'page' ? ' kbr-seg-on' : ''),
              'aria-pressed': mode === 'page' ? 'true' : 'false',
              title: T('reader.mode.pageTitle', '逐页位图，iframe 打不开时用'),
              onClick: function () {
                setMode('page');
              }
            },
            T('reader.mode.page', '逐页')
          )
        ),
        h(
          UI.Btn,
          {
            size: 'sm',
            icon: 'external',
            className: 'kbr-skim-btn',
            title: T('reader.skim', '在 Skim 中打开'),
            onClick: openInSkim
          },
          T('reader.skim', '在 Skim 中打开')
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'kb-icon-btn kbr-close',
            title: T('reader.close', '关闭（Esc）'),
            'aria-label': T('reader.close', '关闭（Esc）'),
            onClick: function () {
              close();
            }
          },
          h(UI.Icon, { name: 'close', size: 14 })
        )
      )
    );

    var tabBar = h(
      'div',
      { className: 'kbr-tabs', role: 'tablist', 'aria-label': T('reader.tabs', '打开的书籍') },
      tabs.map(function (item, idx) {
        var active = idx === activeIndex;
        return h(
          'div',
          {
            key: 'kbr-tab-' + item.docId,
            className: 'kbr-tab' + (active ? ' kbr-tab-active' : ''),
            role: 'tab',
            'aria-selected': active ? 'true' : 'false',
            tabIndex: active ? 0 : -1,
            title: item.title || item.docId,
            onClick: function () {
              activate(idx);
            },
            onKeyDown: function (ev) {
              if (ev.key === 'Enter' || ev.key === ' ') {
                ev.preventDefault();
                activate(idx);
              }
            }
          },
          h('span', { className: 'kbr-tab-title' }, item.title || FALLBACK_TITLE),
          item.mode === 'page'
            ? h('span', { className: 'kbr-tab-chip' }, T('reader.tab.page', '逐页'))
            : null,
          h(
            'button',
            {
              type: 'button',
              className: 'kbr-tab-close',
              title: T('reader.tab.close', '关闭标签'),
              'aria-label': T('reader.tab.close', '关闭标签') + ' ' + (item.title || ''),
              onClick: function (ev) {
                if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
                close(item.docId);
              }
            },
            h(UI.Icon, { name: 'close', size: 11 })
          )
        );
      })
    );

    var view;
    if (mode === 'page') {
      function pct(value) {
        var number = parseFloat(value);
        return isFinite(number) ? Math.max(0, Math.min(1, number)) : 0;
      }
      var boxes = annos.map(function (anno, idx) {
        var bbox = Array.isArray(anno.bbox) ? anno.bbox : null;
        if (!bbox || bbox.length !== 4) return null;
        return h('span', {
          key: 'kbr-anno-' + (anno.id || idx),
          className: 'kbr-anno kbr-anno-' + String(anno.kind || 'text').replace(/[^a-z0-9_-]/gi, ''),
          style: {
            left: (pct(bbox[0]) * 100) + '%',
            top: (pct(bbox[1]) * 100) + '%',
            width: (pct(bbox[2]) * 100) + '%',
            height: (pct(bbox[3]) * 100) + '%'
          },
          title: anno.text || anno.kind || ''
        });
      });
      view = h(
        'div',
        { className: 'kbr-view kbr-view-page' },
        failed === key
          ? null
          : h(
              'div',
              { className: 'kbr-page-wrap' },
              h('img', {
                key: 'kbr-img-' + elementKey,
                className: 'kbr-page-img',
                src: pageUrl(docId, page),
                alt: '《' + title + '》第 ' + page + ' 页',
                onLoad: markLoaded,
                onError: markFailed
              }),
              boxes.length
                ? h('span', { className: 'kbr-anno-layer' }, boxes)
                : null
            ),
        loaded !== key && failed !== key
          ? h(
              'div',
              { className: 'kbr-loading' },
              h(UI.Loading, {
                text: TPL(T('reader.loading.page', '正在加载第 {n} 页…'), { n: page })
              })
            )
          : null,
        failed === key
          ? h(
              'div',
              { className: 'kbr-fail' },
              h(UI.Icon, { name: 'warn', size: 16 }),
              h(
                'span',
                { className: 'kbr-fail-text' },
                T(
                  'reader.fail.page',
                  '这一页没能加载出来：可能页码超出范围，或服务端暂不支持逐页渲染。'
                )
              ),
              h(UI.Btn, { size: 'sm', icon: 'refresh', onClick: reloadView }, T('reader.retry', '重试'))
            )
          : null
      );
    } else {
      var probeForView = viewKey + '|' + retryToken;
      var probeFailed = probe && probe.key === probeForView && probe.status === 'error';
      var pdfFailed = failed === key || probeFailed;
      view = h(
        'div',
        { className: 'kbr-view kbr-view-pdf' },
        pdfFailed
          ? null
          : h('iframe', {
              key: 'kbr-pdf-' + elementKey,
              className: 'kbr-frame',
              src: pdfUrl(docId, page, tab.pdfPage),
              title: title + ' · ' + TPL(T('reader.pageOf', '第 {n} 页'), { n: page }),
              onLoad: markLoaded,
              onError: markFailed
            }),
        pdfFailed
          ? h(
              'div',
              { className: 'kbr-fail' },
              h(UI.Icon, { name: 'warn', size: 16 }),
              h(
                'span',
                { className: 'kbr-fail-text' },
                T(
                  'reader.fail.pdf',
                  'PDF 没能加载：服务不可达、已登出，或文件不存在（404）。'
                ) + (probeFailed && probe.message ? '（' + probe.message + '）' : '')
              ),
              h(UI.Btn, { size: 'sm', icon: 'refresh', onClick: reloadView }, T('reader.retry', '重试')),
              h(
                UI.Btn,
                {
                  size: 'sm',
                  onClick: function () {
                    setMode('page');
                  }
                },
                T('reader.switchPage', '切到逐页')
              )
            )
          : null,
        !pdfFailed && loaded !== key
          ? h(
              'div',
              { className: 'kbr-loading kbr-loading-pdf' },
              h(UI.Loading, {
                text: TPL(T('reader.loading.pdf', '正在加载 PDF 第 {n} 页…'), { n: page })
              }),
              h(
                'span',
                { className: 'kbr-loading-hint' },
                T('reader.loading.hint', '若长时间空白，可切到「逐页」模式。')
              )
            )
          : null
      );
    }

    return h(
      'div',
      {
        className: 'kb-root kbr-overlay',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': TPL(T('reader.title', '内嵌阅读器：{title}'), { title: title })
      },
      h('div', { className: 'kbr-panel' }, toolbar, tabBar, view)
    );
  }

  return {
    open: open,
    close: close,
    setMode: setMode,
    invalidate: invalidate,
    Overlay: Overlay,
    // 由 shell 注入（可选）：每次 open 成功后回调，可用来展开面板 / 切路由。
    __onOpen: null
  };
})();
