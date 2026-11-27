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

  // 标签状态：{docId, page, title, mode:'pdf'|'page', pages}
  var tabs = [];
  var activeIndex = -1;
  var lastMode = 'pdf';
  var listeners = [];
  var infoLoading = {};
  var infoPages = {};
  // 书页 → PDF 页的逐页映射（老语料里不少书是分段偏移，没这张表跳不准）。
  var infoPdfMap = {};

  function pdfPageOf(docId, bookPage) {
    var map = infoPdfMap[String(docId)];
    if (map) {
      var hit = map[String(bookPage)];
      if (hit !== undefined && hit !== null) {
        var n = toInt(hit, 0);
        if (n > 0) return n;
      }
    }
    return bookPage;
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
    if (!err) return '服务没有响应';
    if (typeof err === 'string') return err;
    if (err.message) return String(err.message);
    return String(err);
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

  function pdfUrl(docId, page) {
    // 每次翻页都换 src（Overlay 里 key 含 docId+page 强制重建），
    // 因为 Chrome 内置 PDF 阅读器只在首次加载时解析 #page 片段。
    // 片段里的页码必须是 PDF 页码，书页要靠 book_to_pdf 换算。
    var pdfPage = pdfPageOf(docId, page);
    return apiBase() + '/docs/' + enc(docId) + '/pdf#page=' + pdfPage + '&view=FitH&toolbar=1';
  }

  function pageUrl(docId, page) {
    return apiBase() + '/docs/' + enc(docId) + '/page.png?n=' + page + '&dpi=' + DEFAULT_DPI;
  }

  // ---------- 页数（逐页模式显示「共 N 页」） ----------

  function loadInfo(docId) {
    var key = String(docId);
    if (!key || infoLoading[key] || infoPages[key]) return;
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
        if (data && data.book_to_pdf && !infoPdfMap[key]) {
          infoPdfMap[key] = data.book_to_pdf;
          mapArrived = true;
        }
        if (pages < 1) {
          if (mapArrived) emit();
          return;
        }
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
      cb({ docId: tab.docId, page: tab.page, title: tab.title, mode: tab.mode });
    } catch (e) {
      /* shell 回调失败不影响阅读 */
    }
  }

  /**
   * 打开/激活一本书。
   * @param {{docId: string, page?: number, title?: string, mode?: string, pages?: number}} target
   */
  function open(target) {
    var src = target || {};
    var docId = src.docId !== undefined && src.docId !== null ? String(src.docId) : '';
    if (!docId) {
      notify('warn', '没有指定要打开的资料');
      return null;
    }
    var page = normalizePage(src.page);
    var mode = src.mode === 'page' || src.mode === 'pdf' ? src.mode : lastMode;
    var title = src.title !== undefined && src.title !== null ? String(src.title) : '';
    var pages = src.pages !== undefined && src.pages !== null ? toInt(src.pages, 0) : 0;
    var idx = indexOfDoc(docId);
    var tab;

    if (idx >= 0) {
      tab = tabs[idx];
      if (title) tab.title = title;
      tab.mode = mode;
      activeIndex = idx;
    } else {
      tab = {
        docId: docId,
        page: page,
        title: title || FALLBACK_TITLE,
        mode: mode,
        pages: pages > 0 ? pages : 0
      };
      tabs.push(tab);
      activeIndex = tabs.length - 1;
    }

    // 已知总页数时先夹住，避免 iframe 停在一个不存在的页上。
    var cap = totalPages(tab);
    if (cap > 0 && page > cap) page = cap;
    tab.page = page;
    if (pages > 0) tab.pages = pages;
    if (cap > 0 && tab.page > cap) tab.page = cap;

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
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      // 捕获阶段先于外壳的 Esc（例如搜索页会退回概览），避免关阅读器时顺带翻页。
      if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
      else if (typeof ev.stopPropagation === 'function') ev.stopPropagation();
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

    var tab = activeTab();
    var hasTabs = tabs.length > 0;
    var viewKey = tab ? String(tab.docId) + '|' + tab.page + '|' + tab.mode : '';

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

    // 激活标签或翻页后，页码输入框回到当前页，同时重置加载态。
    React.useEffect(
      function () {
        setPageDraft(tab ? String(tab.page) : '');
        setLoaded('');
        setFailed('');
      },
      [viewKey]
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
    var elementKey = key + '|' + retryToken + (mode === 'pdf' ? '|p' + pdfPageOf(docId, page) : '');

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
        h('span', { className: 'kbr-bar-page' }, '第 ' + page + ' 页' + (total > 0 ? ' / ' + total : ''))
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
            title: '上一页（←）',
            disabled: page <= 1,
            onClick: function () {
              stepBy(-1);
            }
          },
          '上一页'
        ),
        h(
          'label',
          { className: 'kbr-page-jump', title: '输入页码后回车跳转' },
          h('span', { className: 'kb-vh' }, '页码'),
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
            title: '下一页（→）',
            disabled: total > 0 && page >= total,
            onClick: function () {
              stepBy(1);
            }
          },
          '下一页'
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
              title: '整本 PDF，保留原版式',
              onClick: function () {
                setMode('pdf');
              }
            },
            'PDF'
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'kbr-seg-btn' + (mode === 'page' ? ' kbr-seg-on' : ''),
              'aria-pressed': mode === 'page' ? 'true' : 'false',
              title: '逐页位图，iframe 打不开时用',
              onClick: function () {
                setMode('page');
              }
            },
            '逐页'
          )
        ),
        h(
          UI.Btn,
          {
            size: 'sm',
            icon: 'external',
            className: 'kbr-skim-btn',
            title: '在 Skim 中打开当前页',
            onClick: openInSkim
          },
          '在 Skim 中打开'
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'kb-icon-btn kbr-close',
            title: '关闭（Esc）',
            'aria-label': '关闭当前标签',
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
      { className: 'kbr-tabs', role: 'tablist', 'aria-label': '打开的书籍' },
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
          item.mode === 'page' ? h('span', { className: 'kbr-tab-chip' }, '逐页') : null,
          h(
            'button',
            {
              type: 'button',
              className: 'kbr-tab-close',
              title: '关闭标签',
              'aria-label': '关闭 ' + (item.title || '标签'),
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
      view = h(
        'div',
        { className: 'kbr-view kbr-view-page' },
        failed === key
          ? null
          : h('img', {
              key: 'kbr-img-' + elementKey,
              className: 'kbr-page-img',
              src: pageUrl(docId, page),
              alt: '《' + title + '》第 ' + page + ' 页',
              onLoad: markLoaded,
              onError: markFailed
            }),
        loaded !== key && failed !== key
          ? h(
              'div',
              { className: 'kbr-loading' },
              h(UI.Loading, { text: '正在加载第 ' + page + ' 页…' })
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
                '这一页没能加载出来：可能页码超出范围，或服务端暂不支持逐页渲染。'
              ),
              h(UI.Btn, { size: 'sm', icon: 'refresh', onClick: reloadView }, '重试')
            )
          : null
      );
    } else {
      view = h(
        'div',
        { className: 'kbr-view kbr-view-pdf' },
        h('iframe', {
          key: 'kbr-pdf-' + elementKey,
          className: 'kbr-frame',
          src: pdfUrl(docId, page),
          title: title + ' · 第 ' + page + ' 页',
          onLoad: markLoaded
        }),
        loaded !== key
          ? h(
              'div',
              { className: 'kbr-loading kbr-loading-pdf' },
              h(UI.Loading, { text: '正在加载 PDF 第 ' + page + ' 页…' }),
              h('span', { className: 'kbr-loading-hint' }, '若长时间空白，可切到「逐页」模式。')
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
        'aria-label': '内嵌阅读器：' + title
      },
      h('div', { className: 'kbr-panel' }, toolbar, tabBar, view)
    );
  }

  return {
    open: open,
    close: close,
    setMode: setMode,
    Overlay: Overlay,
    // 由 shell 注入（可选）：每次 open 成功后回调，可用来展开面板 / 切路由。
    __onOpen: null
  };
})();
