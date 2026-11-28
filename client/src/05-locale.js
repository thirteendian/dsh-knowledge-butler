/**
 * 知识管家 · 界面文案
 *
 * 构建时整片拼进 client/index.js；apply() 里注册为 client locale 命名空间。
 *
 * 约定（P1-H6）：
 *   - zh / en 两份字典必须同键（tests/client.mjs 会强制校验），en 下不允许出现中文；
 *   - 视图里可见的固定文案一律走 KB_I18N.t(key, fallback)，fallback 只在字典缺键时兜底；
 *   - 语言来源：显式 setLang > <html lang> > navigator.language，默认中文。
 */
var KB_LOCALE = {
  zh: {
    label: '知识管家',
    'panel.title': '知识管家',
    'nav.overview': '概览',
    'nav.sources': '资料',
    'nav.notes': '笔记',
    'nav.lines': '学习线',
    'nav.settings': '设置',
    'action.refresh': '刷新',
    'action.retry': '重试',
    'action.search': '搜索',
    'action.save': '保存',
    'action.cancel': '取消',
    'action.confirm': '确定',
    'action.upload': '上传资料',
    'action.newNote': '新建笔记',
    'action.close': '关闭',
    'action.loadMore': '加载更多',
    'state.loading': '加载中…',
    'state.empty': '这里还没有内容',
    'state.noMatch': '未命中。库里没有足够相关的内容，不要编造。',
    'state.remaining': '还有 {n} 条未显示',
    'error.conflict': '这条内容已被修改，请刷新后重试',
    'error.daemonDown': '知识管家服务未就绪',
    'meta.title': '知识管家',
    'meta.description': '本地知识库：书目资料、Markdown 笔记、学习线，一个仓库管住，agent 也能查。',

    'reader.title': '内嵌阅读器：{title}',
    'reader.untitled': '未命名资料',
    'reader.prev': '上一页',
    'reader.next': '下一页',
    'reader.prevTitle': '上一页（←）',
    'reader.nextTitle': '下一页（→）',
    'reader.pageLabel': '页码',
    'reader.pageOf': '第 {n} 页',
    'reader.pageCount': '共 {n} 页',
    'reader.mode.pdf': 'PDF',
    'reader.mode.page': '逐页',
    'reader.mode.pdfTitle': '整本 PDF，保留原版式',
    'reader.mode.pageTitle': '逐页位图，iframe 打不开时用',
    'reader.skim': '在 Skim 中打开',
    'reader.close': '关闭（Esc）',
    'reader.tabs': '打开的书籍',
    'reader.tab.page': '逐页',
    'reader.tab.close': '关闭标签',
    'reader.loading.page': '正在加载第 {n} 页…',
    'reader.loading.pdf': '正在加载 PDF 第 {n} 页…',
    'reader.loading.hint': '若长时间空白，可切到「逐页」模式。',
    'reader.fail.page': '这一页没能加载出来：可能页码超出范围，或服务端暂不支持逐页渲染。',
    'reader.fail.pdf': 'PDF 没能加载：服务不可达、已登出，或文件不存在（404）。',
    'reader.fail.network': '连不上知识管家服务（daemon 可能没启动）。',
    'reader.fail.timeout': 'PDF 加载超时（{ms} 毫秒没有响应）。',
    'reader.retry': '重试',
    'reader.switchPage': '切到逐页',
    'reader.invalidPage': '页码不合法，已回到原页码',
    'reader.skimOk': '已在 Skim 中打开第 {n} 页',
    'reader.skimFail': '在 Skim 中打开失败：{msg}',

    'agent.section': 'Agent 集成',
    'agent.saveNote': '存成笔记',
    'agent.notInterested': '不用了',
    'agent.open': '打开知识管家面板',
    'agent.searchTitle': '打开面板搜索知识库',
    'agent.noteTitle': '把这次结论写成一条笔记',
    'agent.panelTitle': '打开完整面板',
    'agent.panel': '面板',
    'agent.notOpened': '面板没有打开，请从左侧栏进入知识管家',
    'agent.saveTitle': '把这条回答存成笔记',
    'agent.savedTitle': '已存进知识管家',
    'agent.saved': '已存',
    'agent.turn.summary': '查了 {lookups} 次资料 · 引用了 {cites} 处原文 —— 值得留成一条笔记吗？',
    'agent.dock.title': '知识管家',
    'agent.save.title': '存成笔记',
    'agent.settings.title': 'Agent 集成',
    'agent.settings.desc': '控制 agent 侧的知识库工具与对话里的三个入口。',
    'agent.settings.status': '当前状态：{status}',
    'agent.settings.autoAttach': '自动挂载对话入口',
    'agent.settings.autoAttachHint': '关掉后需要 agent 主动调用 kb_note_save 才写笔记。',
    'agent.tools.label': '把知识库挂给每个 agent',
    'agent.tools.hint': '开启后，所有会话都能调用 kb_search / kb_get / kb_note_save / kb_jump 四个工具。',
    'agent.prompt.label': '在系统提示里提醒「先查库再回答」',
    'agent.prompt.hint': '让 agent 先检索再作答，而不是凭记忆编页码。',
    'agent.noteSuggest.label': '允许 agent 主动存笔记',
    'agent.noteSuggest.hint': '讨论出结论时，agent 可以把要点整理进知识库（正文带引用，不抄对话）。',
    'agent.dockBar.label': '在对话页显示状态条',
    'agent.dockBar.hint': '输入框上方一行：当前资料库、索引状态、学习线进度、最近笔记，以及「搜索 / 存笔记 / 面板」。',
    'agent.saveAction.label': '每条回答后给「存笔记」按钮',
    'agent.saveAction.hint': '点一下就能把这段回答整理成笔记，同一段重复点不会存第二份。',
    'agent.turnSuggest.label': '一轮结束时提示存笔记',
    'agent.turnSuggest.hint': '本轮查过资料或引用了原文时，在回答下方提示「值得留成笔记吗」。',
    'agent.settings.foot': '当前状态：{state}。改完立刻对新会话生效；已经在跑的会话在下一轮提示组装时生效。',
    'agent.settings.on': '已开启，新会话自动带上知识库能力',
    'agent.settings.off': '已关闭，agent 完全看不到知识库',
    'agent.settings.saved': '已保存',
    'agent.settings.saveFailed': '保存失败',

    'settings.title': '设置',
    'settings.subtitle': '仓库、资料库、密钥、模型与索引维护',
    'settings.mcp.title': 'MCP 工具源',
    'settings.mcp.ok': '配置就绪',
    'settings.mcp.warn': '未就绪',
    'settings.mcp.script': '服务脚本：{path}',
    'settings.mcp.python': 'Python：{path}',
    'settings.mcp.tools': 'agent 侧工具名形如 mcp__kb__kb_search。',
    'settings.mcp.hint':
      'MCP 由 DSH 按 cordis.patch.yml 启动。缺 kb_* 工具时：npm run setup 建 venv → npm run paths 写本机路径 → npm run paths:check 确认无旧路径 → 重启 DSH。',
    'settings.mcp.recheck': '重新检查'
  },
  en: {
    label: 'Knowledge Butler',
    'panel.title': 'Knowledge Butler',
    'nav.overview': 'Overview',
    'nav.sources': 'Sources',
    'nav.notes': 'Notes',
    'nav.lines': 'Lines',
    'nav.settings': 'Settings',
    'action.refresh': 'Refresh',
    'action.retry': 'Retry',
    'action.search': 'Search',
    'action.save': 'Save',
    'action.cancel': 'Cancel',
    'action.confirm': 'Confirm',
    'action.upload': 'Upload',
    'action.newNote': 'New note',
    'action.close': 'Close',
    'action.loadMore': 'Load more',
    'state.loading': 'Loading…',
    'state.empty': 'Nothing here yet',
    'state.noMatch': 'No match. The library does not hold enough on this — do not invent.',
    'state.remaining': '{n} more not shown',
    'error.conflict': 'This was changed elsewhere. Refresh and try again.',
    'error.daemonDown': 'Knowledge Butler service is not ready',
    'meta.title': 'Knowledge Butler',
    'meta.description':
      'Local knowledge base: sources, Markdown notes and learning lines in one store, queryable by the agent too.',

    'reader.title': 'Inline reader: {title}',
    'reader.untitled': 'Untitled source',
    'reader.prev': 'Previous page',
    'reader.next': 'Next page',
    'reader.prevTitle': 'Previous page (←)',
    'reader.nextTitle': 'Next page (→)',
    'reader.pageLabel': 'Page',
    'reader.pageOf': 'Page {n}',
    'reader.pageCount': '{n} pages',
    'reader.mode.pdf': 'PDF',
    'reader.mode.page': 'Page image',
    'reader.mode.pdfTitle': 'Whole PDF, original layout',
    'reader.mode.pageTitle': 'Page bitmaps, used when the iframe cannot render',
    'reader.skim': 'Open in Skim',
    'reader.close': 'Close (Esc)',
    'reader.tabs': 'Open books',
    'reader.tab.page': 'Page image',
    'reader.tab.close': 'Close tab',
    'reader.loading.page': 'Loading page {n}…',
    'reader.loading.pdf': 'Loading PDF page {n}…',
    'reader.loading.hint': 'If it stays blank, switch to the page-image mode.',
    'reader.fail.page': 'This page could not load: the page may be out of range, or the server cannot render pages.',
    'reader.fail.pdf': 'The PDF could not load: service unreachable, signed out, or file missing (404).',
    'reader.fail.network': 'Cannot reach Knowledge Butler (the daemon may be down).',
    'reader.fail.timeout': 'PDF load timed out (no response in {ms} ms).',
    'reader.retry': 'Retry',
    'reader.switchPage': 'Switch to page image',
    'reader.invalidPage': 'Invalid page number; reverted',
    'reader.skimOk': 'Opened page {n} in Skim',
    'reader.skimFail': 'Could not open in Skim: {msg}',

    'agent.section': 'Agent integration',
    'agent.saveNote': 'Save as note',
    'agent.notInterested': 'Not now',
    'agent.open': 'Open the Knowledge Butler panel',
    'agent.searchTitle': 'Open the panel to search the library',
    'agent.noteTitle': 'Turn this conclusion into a note',
    'agent.panelTitle': 'Open the full panel',
    'agent.panel': 'Panel',
    'agent.notOpened': 'The panel did not open; use the Knowledge Butler entry in the sidebar',
    'agent.saveTitle': 'Save this answer as a note',
    'agent.savedTitle': 'Saved to Knowledge Butler',
    'agent.saved': 'Saved',
    'agent.turn.summary': 'Looked things up {lookups} times · quoted {cites} passages — worth keeping as a note?',
    'agent.dock.title': 'Knowledge Butler',
    'agent.save.title': 'Save as note',
    'agent.settings.title': 'Agent integration',
    'agent.settings.desc': 'Controls the agent-side library tools and the three entry points in conversations.',
    'agent.settings.status': 'Current state: {status}',
    'agent.settings.autoAttach': 'Attach conversation entry points automatically',
    'agent.settings.autoAttachHint': 'When off, notes are only written when the agent calls kb_note_save.',
    'agent.tools.label': 'Attach the library to every agent',
    'agent.tools.hint': 'When on, every session can call kb_search / kb_get / kb_note_save / kb_jump.',
    'agent.prompt.label': 'Remind the agent to search before answering',
    'agent.prompt.hint': 'Makes the agent retrieve first on works, terms, examples and page numbers instead of guessing.',
    'agent.noteSuggest.label': 'Let the agent write notes',
    'agent.noteSuggest.hint': 'When a discussion reaches a conclusion the agent can turn it into a cited note.',
    'agent.dockBar.label': 'Show a status bar in conversations',
    'agent.dockBar.hint': 'One row above the composer: current collection, index state, line progress, recent notes, and search / save / panel.',
    'agent.saveAction.label': 'Offer "save as note" after each answer',
    'agent.saveAction.hint': 'One click turns the answer into a note; clicking again will not duplicate it.',
    'agent.turnSuggest.label': 'Suggest saving a note at the end of a turn',
    'agent.turnSuggest.hint': 'When this turn searched or quoted the library, offer to keep it as a note.',
    'agent.settings.foot': 'Current state: {state}. Changes apply to new sessions immediately; running sessions pick them up when the next prompt is assembled.',
    'agent.settings.on': 'on — new sessions carry the library tools',
    'agent.settings.off': 'off — agents cannot see the library',
    'agent.settings.saved': 'Saved',
    'agent.settings.saveFailed': 'Save failed',

    'settings.title': 'Settings',
    'settings.subtitle': 'Stores, collections, keys, models and index maintenance',
    'settings.mcp.title': 'MCP tool source',
    'settings.mcp.ok': 'configured',
    'settings.mcp.warn': 'not ready',
    'settings.mcp.script': 'Server script: {path}',
    'settings.mcp.python': 'Python: {path}',
    'settings.mcp.tools': 'Agent-side tool names look like mcp__kb__kb_search.',
    'settings.mcp.hint':
      'MCP is started by DSH from cordis.patch.yml. If the kb_* tools are missing: npm run setup to build the venv → npm run paths to write local paths → npm run paths:check → restart DSH.',
    'settings.mcp.recheck': 'Check again'
  }
};

/**
 * 轻量 i18n：按当前语言取词，带 {name} 占位替换与订阅。
 * 视图里统一用 KBUI.t()（见 20-common.js），不要直接读 KB_LOCALE。
 */
var KB_I18N = (function () {
  'use strict';

  var lang = null;
  var listeners = [];

  function isDict(dict, key) {
    return !!dict && Object.prototype.hasOwnProperty.call(dict, key);
  }

  function detect() {
    if (lang === 'zh' || lang === 'en') return lang;
    try {
      if (typeof document !== 'undefined' && document && document.documentElement) {
        var attr = String(document.documentElement.getAttribute('lang') || '').toLowerCase();
        if (attr.indexOf('en') === 0) return 'en';
        if (attr.indexOf('zh') === 0) return 'zh';
      }
      if (typeof navigator !== 'undefined' && navigator && navigator.language) {
        return String(navigator.language).toLowerCase().indexOf('en') === 0 ? 'en' : 'zh';
      }
    } catch (err) {
      /* 非浏览器环境：默认中文 */
    }
    return 'zh';
  }

  function dict(code) {
    return code === 'en' ? KB_LOCALE.en : KB_LOCALE.zh;
  }

  function t(key, fallback) {
    var code = detect();
    var d = dict(code);
    if (isDict(d, key)) return d[key];
    // en 缺键时绝不回落到中文，避免英文界面混进中文：
    var zh = dict('zh');
    if (code !== 'zh' && isDict(zh, key)) return fallback !== undefined ? fallback : key;
    if (isDict(zh, key)) return zh[key];
    return fallback !== undefined ? fallback : key;
  }

  /** 占位替换：fmt('第 {n} 页', {n: 3}) */
  function fmt(text, vars) {
    var out = String(text === undefined || text === null ? '' : text);
    if (!vars) return out;
    Object.keys(vars).forEach(function (name) {
      out = out.split('{' + name + '}').join(String(vars[name]));
    });
    return out;
  }

  function setLang(code) {
    var next = String(code || '').toLowerCase().indexOf('en') === 0 ? 'en' : 'zh';
    if (next === lang) return lang;
    lang = next;
    listeners.slice().forEach(function (fn) {
      try {
        fn(lang);
      } catch (err) {
        /* 单个订阅者失败不影响其他 */
      }
    });
    return lang;
  }

  function onChange(fn) {
    if (typeof fn !== 'function') return function () {};
    listeners.push(fn);
    return function () {
      var at = listeners.indexOf(fn);
      if (at >= 0) listeners.splice(at, 1);
    };
  }

  return { t: t, fmt: fmt, setLang: setLang, getLang: detect, onChange: onChange, dict: dict };
})();
