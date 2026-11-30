/**
 * 知识管家 · 共享层（KBApi / KBUI）
 *
 * 这一片被构建脚本拼进 client/index.js，同一作用域里已有 `React`。
 * 只依赖 React 与浏览器全局，禁止 import。
 */
var KBApi = (function () {
  'use strict';

  var BASE = '/api/knowledge-butler';

  function makeError(payload, status) {
    var err = new Error(
      (payload && payload.error && payload.error.message) || '请求失败（HTTP ' + status + '）'
    );
    err.code = (payload && payload.error && payload.error.code) || 'internal';
    err.status = status;
    err.detail = (payload && payload.error && payload.error.detail) || null;
    return err;
  }

  async function parse(res) {
    var text = await res.text();
    var payload = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch (e) {
        if (!res.ok) throw makeError({ error: { code: 'bad_response', message: text.slice(0, 200) } }, res.status);
        throw makeError(
          { error: { code: 'bad_response', message: '服务端返回了非 JSON 内容' } },
          res.status
        );
      }
    }
    if (!res.ok) throw makeError(payload, res.status);
    if (payload && payload.ok === false) {
      var e2 = makeError(payload, res.status);
      throw e2;
    }
    return payload && Object.prototype.hasOwnProperty.call(payload, 'data') ? payload.data : payload;
  }

  /** req('GET', '/health') → Promise<data>；失败 throw Error（带 .code） */
  async function req(method, path, body, options) {
    var opts = options || {};
    var init = { method: method, headers: {}, cache: 'no-store' };
    if (body !== undefined && body !== null) {
      if (typeof body === 'string' || body instanceof Blob || body instanceof ArrayBuffer) {
        init.body = body;
        init.headers['content-type'] = 'application/octet-stream';
      } else {
        init.body = JSON.stringify(body);
        init.headers['content-type'] = 'application/json';
      }
    }
    if (opts.headers) {
      Object.keys(opts.headers).forEach(function (k) {
        init.headers[k] = opts.headers[k];
      });
    }
    if (opts.signal) init.signal = opts.signal;
    var res;
    try {
      res = await fetch(BASE + path, init);
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      var netErr = new Error('连不上知识管家服务（daemon 可能没启动）');
      netErr.code = 'network';
      throw netErr;
    }
    return parse(res);
  }

  function qs(params) {
    var parts = [];
    Object.keys(params || {}).forEach(function (k) {
      var v = params[k];
      if (v === undefined || v === null || v === '') return;
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
    });
    return parts.length ? '?' + parts.join('&') : '';
  }

  return { req: req, qs: qs, base: BASE };
})();

var KBUI = (function () {
  'use strict';

  var e = React.createElement;
  var h = React.createElement;

  // ---------- i18n ----------
  var I18N = typeof KB_I18N === 'undefined' ? null : KB_I18N;

  function t(key, fallback) {
    if (I18N && typeof I18N.t === 'function') return I18N.t(key, fallback);
    return fallback === undefined ? key : fallback;
  }

  function tmpl(text, vars) {
    if (I18N && typeof I18N.fmt === 'function') return I18N.fmt(text, vars);
    var out = String(text === undefined || text === null ? '' : text);
    if (!vars) return out;
    Object.keys(vars).forEach(function (name) {
      out = out.split('{' + name + '}').join(String(vars[name]));
    });
    return out;
  }

  // ---------- 样式注入 ----------
  // P1-H6：样式片段热更新后必须替换旧 <style>，不能因为 id 命中就一直用旧 CSS。
  var stylesInjected = false;
  var CSS_ATTR = 'data-kb-css';

  function kbCssText() {
    return (typeof __KB_CSS__ === 'string' ? __KB_CSS__ : '') + '';
  }

  function cssSignature(text) {
    var hash = 0x811c9dc5;
    for (var i = 0; i < text.length; i += 1) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return ('0000000' + hash.toString(16)).slice(-8) + ':' + text.length;
  }

  function ensureStyles() {
    if (typeof document === 'undefined' || !document || !document.head) return;
    var text = kbCssText();
    var sig = cssSignature(text);
    var existing =
      typeof document.getElementById === 'function' ? document.getElementById('kb-styles') : null;
    if (existing) {
      var old = typeof existing.getAttribute === 'function' ? existing.getAttribute(CSS_ATTR) : null;
      if (old !== sig) {
        existing.textContent = text;
        if (typeof existing.setAttribute === 'function') existing.setAttribute(CSS_ATTR, sig);
      }
      stylesInjected = true;
      return;
    }
    // 已经注入过、但这套 document 不支持按 id 查（测试 / 极简 DOM）：不要重复插。
    if (stylesInjected) return;
    var style = document.createElement('style');
    style.id = 'kb-styles';
    style.textContent = text;
    if (typeof style.setAttribute === 'function') style.setAttribute(CSS_ATTR, sig);
    document.head.appendChild(style);
    stylesInjected = true;
  }

  function cls() {
    var out = [];
    for (var i = 0; i < arguments.length; i += 1) {
      var a = arguments[i];
      if (!a) continue;
      if (typeof a === 'string') out.push(a);
      else if (Array.isArray(a))
        a.forEach(function (x) {
          if (x) out.push(x);
        });
    }
    return out.join(' ');
  }

  function fmtTime(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    function p(n) {
      return n < 10 ? '0' + n : String(n);
    }
    return (
      d.getFullYear() +
      '-' +
      p(d.getMonth() + 1) +
      '-' +
      p(d.getDate()) +
      ' ' +
      p(d.getHours()) +
      ':' +
      p(d.getMinutes())
    );
  }

  function fmtNum(n) {
    if (n === undefined || n === null || n === '') return '—';
    if (typeof n !== 'number') return String(n);
    return n >= 10000 ? (n / 10000).toFixed(1) + ' 万' : String(n);
  }

  // ---------- 轻量 toast（自建 DOM，不依赖宿主渲染） ----------
  var toastHost = null;
  function toastEl() {
    if (typeof document === 'undefined') return null;
    if (!toastHost) {
      toastHost = document.createElement('div');
      // 和弹窗一样挂在 body 上，必须带 kb-portal 才能拿到 --kb-* 变量。
      toastHost.className = 'kb-toast-host kb-portal';
      document.body.appendChild(toastHost);
    }
    return toastHost;
  }
  function notify(kind, text) {
    ensureStyles();
    var host = toastEl();
    if (!host) return;
    var item = document.createElement('div');
    item.className = 'kb-toast kb-toast-' + (kind === 'err' ? 'err' : kind === 'warn' ? 'warn' : 'ok');
    item.setAttribute('role', 'status');
    item.textContent = String(text);
    host.appendChild(item);
    setTimeout(function () {
      item.classList.add('kb-toast-out');
      setTimeout(function () {
        if (item.parentNode) item.parentNode.removeChild(item);
      }, 240);
    }, kind === 'err' ? 5200 : 3000);
  }

  // ---------- 图标（线性，currentColor） ----------
  var ICONS = {
    plus: 'M9 3v12M3 9h12',
    minus: 'M3 9h12',
    edit: 'M12.8 2.7l3.5 3.5L6.8 15.7l-4 .5.5-4z',
    trash: 'M2.5 4.5h13M5.5 4.5V3h7v1.5M4.5 4.5l.8 11h8.4l.8-11M7.5 7.5v5M10.5 7.5v5',
    search: 'M8 1.8a6.2 6.2 0 104.9 10l3.3 3.3',
    refresh: 'M16 9a7 7 0 01-7 7 7 7 0 01-6.3-4M2 9a7 7 0 0111.7-5.4L16 6M2 9V4m0 5h5',
    close: 'M4 4l10 10M14 4L4 14',
    upload: 'M9 12V2.5M5.5 6L9 2.5 12.5 6M2.5 12v3.5h13V12',
    doc: 'M4 1.5h6l4 4V16.5H4zM10 1.5V5.5h4',
    note: 'M3 2.5h12v13H3zM6 6h6M6 9h6M6 12h3.5',
    line: 'M2.5 14.5l4-5 3 2.5 5-7',
    gear: 'M9 6.2A2.8 2.8 0 109 11.8 2.8 2.8 0 009 6.2zM9 1.5v2M9 14.5v2M1.5 9h2M14.5 9h2M3.7 3.7l1.4 1.4M12.9 12.9l1.4 1.4M14.3 3.7l-1.4 1.4M5.1 12.9l-1.4 1.4',
    chevron: 'M6 4l5 5-5 5',
    back: 'M12 4L7 9l5 5',
    key: 'M9.5 2.5a4 4 0 100 8 4 4 0 000-8zM6.8 9.7L2 14.5v1.5h2v-1.5h1.5V13',
    eye: 'M1.5 9S4.5 3.5 9 3.5 16.5 9 16.5 9 13.5 14.5 9 14.5 1.5 9 1.5 9zM9 6.7a2.3 2.3 0 100 4.6 2.3 2.3 0 000-4.6z',
    eyeoff: 'M3 3l12 12M1.5 9S4.5 3.5 9 3.5c1 0 1.9.3 2.7.7M16.5 9S13.5 14.5 9 14.5c-1 0-1.9-.3-2.6-.7',
    check: 'M3 9.5l4 4 8-8',
    info: 'M9 2.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM9 8v4.5M9 5.6v.1',
    warn: 'M9 2.5l7 12.5H2zM9 7v4M9 12.4v.1',
    book: 'M2.5 3.5h5a1.5 1.5 0 011.5 1.5v9a1.2 1.2 0 00-1.2-1.2H2.5zM15.5 3.5h-5A1.5 1.5 0 009 5v9a1.2 1.2 0 011.2-1.2h5.3z',
    folder: 'M2 4.5h5l1.5 2H16v9H2z',
    clock: 'M9 2.5a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM9 5.5V9l3 1.8',
    filter: 'M2 3.5h14l-5.5 6.5v5l-3 1.5v-6.5z',
    dots: 'M4 9h.1M9 9h.1M14 9h.1',
    external: 'M7 2.5H2.5v13h13V11M11 2.5h4.5V7M15.5 2.5L8 10',
    arrow: 'M2.5 9h13M10.5 4l5 5-5 5'
  };

  function Icon(props) {
    var name = (props && props.name) || 'info';
    var size = (props && props.size) || 16;
    var d = ICONS[name] || ICONS.info;
    var filled = name === 'dots';
    return h(
      'svg',
      {
        className: cls('kb-icon', props && props.className),
        width: size,
        height: size,
        viewBox: '0 0 18 18',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: filled ? 2.4 : 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false'
      },
      h('path', { d: d })
    );
  }

  // ---------- 基础控件 ----------
  function Btn(props) {
    var p = props || {};
    var kind = p.kind || 'default';
    return h(
      'button',
      {
        type: p.type || 'button',
        className: cls('kb-btn', 'kb-btn-' + kind, p.size === 'sm' && 'kb-btn-sm', p.className),
        onClick: p.disabled || p.loading ? undefined : p.onClick,
        disabled: !!p.disabled || !!p.loading,
        title: p.title
      },
      p.loading ? h('span', { className: 'kb-spin' }) : null,
      p.icon ? h(Icon, { name: p.icon, size: p.size === 'sm' ? 13 : 15 }) : null,
      p.children === undefined ? null : h('span', null, p.children)
    );
  }

  function Input(props) {
    var p = props || {};
    return h('input', {
      className: cls('kb-input', p.className),
      value: p.value === undefined || p.value === null ? '' : p.value,
      placeholder: p.placeholder,
      type: p.type || 'text',
      disabled: p.disabled,
      autoComplete: p.autoComplete,
      spellCheck: p.spellCheck === undefined ? false : p.spellCheck,
      onChange: function (ev) {
        if (p.onChange) p.onChange(ev.target.value, ev);
      },
      onKeyDown: function (ev) {
        if (ev.key === 'Enter' && p.onEnter) {
          ev.preventDefault();
          p.onEnter(ev);
        }
      },
      onBlur: p.onBlur,
      onFocus: p.onFocus
    });
  }

  function Textarea(props) {
    var p = props || {};
    return h('textarea', {
      className: cls('kb-textarea', p.className),
      value: p.value === undefined || p.value === null ? '' : p.value,
      placeholder: p.placeholder,
      rows: p.rows || 8,
      disabled: p.disabled,
      spellCheck: false,
      onChange: function (ev) {
        if (p.onChange) p.onChange(ev.target.value, ev);
      },
      onKeyDown: p.onKeyDown
    });
  }

  function Select(props) {
    var p = props || {};
    var options = p.options || [];
    return h(
      'select',
      {
        className: cls('kb-select', p.className),
        value: p.value === undefined || p.value === null ? '' : p.value,
        disabled: p.disabled,
        onChange: function (ev) {
          if (p.onChange) p.onChange(ev.target.value, ev);
        }
      },
      p.placeholder ? h('option', { value: '' }, p.placeholder) : null,
      options.map(function (o, i) {
        var value = o && o.value !== undefined ? o.value : o;
        var label = o && o.label !== undefined ? o.label : value;
        return h('option', { key: i, value: value }, label);
      })
    );
  }

  function Switch(props) {
    var p = props || {};
    return h(
      'button',
      {
        type: 'button',
        role: 'switch',
        'aria-checked': p.checked ? 'true' : 'false',
        className: cls('kb-switch', p.checked && 'kb-switch-on'),
        onClick: function () {
          if (p.onChange) p.onChange(!p.checked);
        },
        disabled: p.disabled
      },
      h('span', { className: 'kb-switch-dot' })
    );
  }

  function Field(props) {
    var p = props || {};
    return h(
      'label',
      { className: cls('kb-field', p.className) },
      p.label
        ? h(
            'span',
            { className: 'kb-field-label' },
            p.label,
            p.required ? h('span', { className: 'kb-req' }, '*') : null,
            p.hint ? h('span', { className: 'kb-field-hint' }, p.hint) : null
          )
        : null,
      h('span', { className: 'kb-field-body' }, p.children),
      p.error ? h('span', { className: 'kb-field-error' }, p.error) : null
    );
  }

  function Card(props) {
    var p = props || {};
    return h(
      'section',
      { className: cls('kb-card', p.dense && 'kb-card-dense', p.className) },
      p.title || p.extra
        ? h(
            'header',
            { className: 'kb-card-head' },
            h('div', { className: 'kb-card-title' }, p.title),
            p.desc ? h('div', { className: 'kb-card-desc' }, p.desc) : null,
            p.extra ? h('div', { className: 'kb-card-extra' }, p.extra) : null
          )
        : null,
      h('div', { className: 'kb-card-body' }, p.children)
    );
  }

  function Section(props) {
    var p = props || {};
    return h(
      'div',
      { className: cls('kb-section', p.className) },
      p.title || p.actions
        ? h(
            'div',
            { className: 'kb-section-head' },
            h(
              'div',
              null,
              h('h3', { className: 'kb-section-title' }, p.title),
              p.desc ? h('p', { className: 'kb-section-desc' }, p.desc) : null
            ),
            p.actions ? h('div', { className: 'kb-section-actions' }, p.actions) : null
          )
        : null,
      p.children
    );
  }

  function Empty(props) {
    var p = props || {};
    return h(
      'div',
      { className: 'kb-empty' },
      h(Icon, { name: p.icon || 'book', size: 26 }),
      h('div', { className: 'kb-empty-title' }, p.title || t('state.empty', '这里还没有内容')),
      p.desc ? h('div', { className: 'kb-empty-desc' }, p.desc) : null,
      p.action ? h('div', { className: 'kb-empty-action' }, p.action) : null
    );
  }

  function Loading(props) {
    var p = props || {};
    return h(
      'div',
      { className: 'kb-loading' },
      h('span', { className: 'kb-spin' }),
      h('span', null, p.text || t('state.loading', '加载中…'))
    );
  }

  function ErrorBox(props) {
    var p = props || {};
    var err = p.error;
    var code = err && err.code ? err.code : null;
    var msg = err && err.message ? err.message : String(err || '未知错误');
    return h(
      'div',
      { className: 'kb-error', role: 'alert' },
      h(Icon, { name: 'warn', size: 15 }),
      h(
        'div',
        { className: 'kb-error-body' },
        h('div', { className: 'kb-error-msg' }, msg),
        code ? h('div', { className: 'kb-error-code' }, code) : null
      ),
      p.onRetry
        ? h(Btn, { size: 'sm', onClick: p.onRetry, icon: 'refresh' }, t('action.retry', '重试'))
        : null
    );
  }

  // P2-07：Modal 的焦点陷阱 / 焦点还原 / 滚动锁 / aria-labelledby，
  // 以及遮罩"按下与松开都在遮罩上"才关闭（避免拖选文本时误关）。
  // P1-H5：Modal 打开数要能被阅读器读到，Esc 才有正确优先级。
  var openModals = 0;
  var modalSeq = 0;

  function activeModals() {
    return openModals;
  }

  var FOCUSABLE =
    'a[href],area[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),iframe,object,embed,[tabindex]:not([tabindex="-1"]),[contenteditable="true"]';

  function focusables(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    var list = root.querySelectorAll(FOCUSABLE);
    return Array.prototype.filter.call(list, function (node) {
      return !!(node && node.offsetParent !== null && !node.disabled);
    });
  }

  var ReactDOM = null;
  function portalToBody(node) {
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

  function Modal(props) {
    var p = props || {};
    var titleIdRef = React.useRef(null);
    if (titleIdRef && titleIdRef.current === null) {
      modalSeq += 1;
      titleIdRef.current = 'kb-modal-title-' + modalSeq;
    }
    var titleId = (titleIdRef && titleIdRef.current) || 'kb-modal-title';
    var dialogRef = React.useRef(null);
    var downOnMaskRef = React.useRef(false);
    // 弹窗挂在 document.body 上，而调用方一般传内联箭头函数：若直接写进 effect 依赖，
    // 父组件每敲一个字都会重跑 effect → 焦点被抢回第一个可聚焦元素（输入框根本没法用）。
    // 这里只保存最新的 onClose，effect 本身只跑一次。
    var onCloseRef = React.useRef(p.onClose);
    onCloseRef.current = p.onClose;

    React.useEffect(function () {
      openModals += 1;
      var previous = typeof document !== 'undefined' ? document.activeElement : null;
      var body = typeof document !== 'undefined' && document ? document.body : null;
      var prevOverflow = body && body.style ? body.style.overflow : '';
      if (body && body.style) body.style.overflow = 'hidden';

      // 初始焦点：优先第一个可聚焦子元素，退化为对话框本身。
      var dialog = dialogRef && dialogRef.current;
      var first = focusables(dialog)[0];
      try {
        if (first && typeof first.focus === 'function') first.focus();
        else if (dialog && typeof dialog.focus === 'function') dialog.focus();
      } catch (err) {
        /* 不能聚焦就保持原焦点 */
      }

      function onKey(ev) {
        if (!ev) return;
        if (ev.key === 'Escape') {
          if (onCloseRef.current) {
            ev.preventDefault();
            onCloseRef.current();
          }
          return;
        }
        if (ev.key !== 'Tab') return;
        var nodes = focusables(dialogRef && dialogRef.current);
        if (!nodes.length) return;
        var firstNode = nodes[0];
        var lastNode = nodes[nodes.length - 1];
        var current = typeof document !== 'undefined' ? document.activeElement : null;
        if (ev.shiftKey) {
          if (current === firstNode || !current || !dialogRef.current.contains(current)) {
            ev.preventDefault();
            lastNode.focus();
          }
        } else if (current === lastNode) {
          ev.preventDefault();
          firstNode.focus();
        }
      }

      document.addEventListener('keydown', onKey, true);
      return function () {
        document.removeEventListener('keydown', onKey, true);
        openModals = Math.max(0, openModals - 1);
        if (body && body.style) body.style.overflow = prevOverflow;
        try {
          if (previous && typeof previous.focus === 'function' && document.contains(previous)) previous.focus();
        } catch (err) {
          /* 原焦点节点已不存在 */
        }
      };
    }, []);

    var dialog = h(
      'div',
      {
        className: cls('kb-modal', p.className),
        style: { width: p.width || 520 },
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': titleId,
        tabIndex: -1,
        ref: dialogRef
      },
      h(
        'div',
        { className: 'kb-modal-head' },
        h('div', { className: 'kb-modal-title', id: titleId }, p.title),
        h(
          'button',
          {
            type: 'button',
            className: 'kb-icon-btn',
            onClick: function () {
              if (onCloseRef.current) onCloseRef.current();
            },
            'aria-label': t('action.close', '关闭')
          },
          h(Icon, { name: 'close', size: 14 })
        )
      ),
      h('div', { className: 'kb-modal-body' }, p.children),
      p.footer ? h('div', { className: 'kb-modal-foot' }, p.footer) : null
    );

    return portalToBody(
      h(
        'div',
        {
          // kb-portal：把 --kb-* 变量一起带出 .kb-root（见 20-common.css）。
          // 少了它，弹窗里的 primary 按钮背景是 undefined、白字等于隐形。
          className: 'kb-modal-mask kb-portal',
          onMouseDown: function (ev) {
            downOnMaskRef.current = ev.target === ev.currentTarget;
          },
          onClick: function (ev) {
            // P2-07：不在 mousedown 里直接关，必须按下与松开都落在遮罩上。
            var bothOnMask = downOnMaskRef.current && ev.target === ev.currentTarget;
            downOnMaskRef.current = false;
            if (bothOnMask && onCloseRef.current) onCloseRef.current();
          }
        },
        dialog
      )
    );
  }

  function Confirm(props) {
    var p = props || {};
    return h(Modal, {
      title: p.title || '确认操作',
      onClose: p.onCancel,
      width: p.width || 420,
      footer: h(
        'div',
        { className: 'kb-modal-actions' },
        h(Btn, { onClick: p.onCancel }, p.cancelText || t('action.cancel', '取消')),
        h(
          Btn,
          { kind: p.danger ? 'danger' : 'primary', onClick: p.onOk, loading: p.loading },
          p.okText || t('action.confirm', '确定')
        )
      )
    }, h('div', { className: 'kb-confirm-desc' }, p.desc));
  }

  function Tabs(props) {
    var p = props || {};
    return h(
      'div',
      { className: 'kb-tabs', role: 'tablist' },
      (p.tabs || []).map(function (tab) {
        return h(
          'button',
          {
            key: tab.key,
            type: 'button',
            role: 'tab',
            'aria-selected': p.active === tab.key ? 'true' : 'false',
            className: cls('kb-tab', p.active === tab.key && 'kb-tab-active'),
            onClick: function () {
              if (p.onChange) p.onChange(tab.key);
            }
          },
          tab.label,
          tab.count !== undefined && tab.count !== null
            ? h('span', { className: 'kb-tab-count' }, String(tab.count))
            : null
        );
      })
    );
  }

  function Tag(props) {
    var p = props || {};
    return h('span', { className: cls('kb-tag', p.kind && 'kb-tag-' + p.kind) }, p.children);
  }

  function KV(props) {
    var p = props || {};
    var items = p.items || [];
    return h(
      'dl',
      { className: cls('kb-kv', p.className) },
      items.map(function (item, i) {
        var k = Array.isArray(item) ? item[0] : item.k;
        var v = Array.isArray(item) ? item[1] : item.v;
        return h(
          'div',
          { className: 'kb-kv-row', key: i },
          h('dt', null, k),
          h('dd', null, v === undefined || v === null || v === '' ? '—' : v)
        );
      })
    );
  }

  function StatusDot(props) {
    var p = props || {};
    var state = p.state || 'idle';
    return h(
      'span',
      { className: cls('kb-dot-wrap') },
      h('span', { className: cls('kb-dot', 'kb-dot-' + state) }),
      p.children ? h('span', { className: 'kb-dot-text' }, p.children) : null
    );
  }

  // ---------- hooks ----------
  function useAsync(fn, deps) {
    var state = React.useState({ data: undefined, error: null, loading: true });
    var setState = state[1];
    var value = state[0];
    var tick = React.useState(0);
    var reload = React.useCallback(function () {
      setState(function (s) {
        return { data: s.data, error: null, loading: true };
      });
      tick[1](function (n) {
        return n + 1;
      });
    }, []);
    React.useEffect(
      function () {
        var alive = true;
        setState(function (s) {
          return { data: s.data, error: null, loading: true };
        });
        Promise.resolve()
          .then(fn)
          .then(function (data) {
            if (alive) setState({ data: data, error: null, loading: false });
          })
          .catch(function (err) {
            if (alive) setState(function (s) { return { data: s.data, error: err, loading: false }; });
          });
        return function () {
          alive = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },
      [tick[0]].concat(deps || [])
    );
    return { data: value.data, error: value.error, loading: value.loading, reload: reload };
  }

  function useToast() {
    return { notify: notify };
  }

  return {
    t: t,
    tmpl: tmpl,
    activeModals: activeModals,
    ensureStyles: ensureStyles,
    Icon: Icon,
    Btn: Btn,
    Input: Input,
    Textarea: Textarea,
    Select: Select,
    Switch: Switch,
    Field: Field,
    Card: Card,
    Section: Section,
    Empty: Empty,
    Loading: Loading,
    ErrorBox: ErrorBox,
    Modal: Modal,
    Confirm: Confirm,
    Tabs: Tabs,
    Tag: Tag,
    KV: KV,
    StatusDot: StatusDot,
    useAsync: useAsync,
    useToast: useToast,
    notify: notify,
    fmtTime: fmtTime,
    fmtNum: fmtNum,
    cls: cls
  };
})();
