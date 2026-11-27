/**
 * 知识管家 · 界面文案
 *
 * 构建时整片拼进 client/index.js；apply() 里注册为 client locale 命名空间。
 * 目前界面正文以中文写在各视图里，这里至少保证侧栏标签与插件元信息可切换。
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
    'state.loading': '加载中…',
    'state.empty': '这里还没有内容',
    'state.noMatch': '未命中。库里没有足够相关的内容，不要编造。',
    'error.conflict': '这条内容已被修改，请刷新后重试',
    'error.daemonDown': '知识管家服务未就绪',
    'meta.title': '知识管家',
    'meta.description': '本地知识库：书目资料、Markdown 笔记、学习线，一个仓库管住，agent 也能查。'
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
    'state.loading': 'Loading…',
    'state.empty': 'Nothing here yet',
    'state.noMatch': 'No match. The library does not hold enough on this — do not invent.',
    'error.conflict': 'This was changed elsewhere. Refresh and try again.',
    'error.daemonDown': 'Knowledge Butler service is not ready',
    'meta.title': 'Knowledge Butler',
    'meta.description':
      'Local knowledge base: sources, Markdown notes and learning lines in one store, queryable by the agent too.'
  }
};
