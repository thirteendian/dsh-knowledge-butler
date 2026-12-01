/* 由 scripts/build-client.mjs 生成，请勿直接编辑。
 * 源文件：client/src/*.js + client/src/*.css + locale/*.json
 * 生成时间：2026-12-01 21:56:18
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-knowledge-butler',
  factory: function (require) {
    var React = require('react');
    var __KB_CSS__ = "/* ---- 20-common.css ---- */\n/* 知识管家 · 共享样式\n * 颜色一律走 DSH 设计变量（--dsw-alias-*），第二个参数是浅色兜底；\n * 深色模式由宿主替换变量值，插件内不写 prefers-color-scheme。\n */\n\n/* 变量定义在 .kb-root 与 .kb-portal 上：弹窗/toast 会被 portal 到 document.body，\n * 落在 .kb-root 之外，不共用这一份就会「白底白字」（P16 面 B 保存按钮事故）。 */\n.kb-root,\n.kb-portal {\n  --kb-fg: var(--dsw-alias-label-primary, #1a1a1a);\n  --kb-fg-2: var(--dsw-alias-label-secondary, #4d4d4d);\n  --kb-fg-3: var(--dsw-alias-label-tertiary, #808080);\n  --kb-bg: var(--dsw-alias-bg-base, #ffffff);\n  --kb-bg-1: var(--dsw-alias-bg-layer-1, #ffffff);\n  --kb-bg-2: var(--dsw-alias-bg-layer-2, #f5f5f5);\n  --kb-bg-3: var(--dsw-alias-bg-layer-3, #f0f0f0);\n  --kb-border: var(--dsw-alias-border-l1, #e6e6e6);\n  --kb-border-2: var(--dsw-alias-border-l2, #d9d9d9);\n  --kb-brand: var(--dsw-alias-brand-primary, #1476ff);\n  --kb-hover: var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04));\n  --kb-danger: var(--dsw-alias-state-error-primary, #e02128);\n  --kb-success: var(--dsw-alias-state-success-primary, #0d9458);\n  --kb-warn: var(--dsw-alias-state-warn-primary, #ff7500);\n  --kb-code-bg: var(--dsw-alias-markdown-code-block, var(--kb-bg-2));\n  --kb-inline-code: var(--dsw-alias-markdown-inline-code, var(--kb-bg-2));\n  --kb-radius: 12px;\n  --kb-radius-sm: 8px;\n  --kb-gap: 16px;\n}\n.kb-root {\n  display: flex;\n  flex-direction: column;\n  height: 100%;\n  min-height: 0;\n  color: var(--kb-fg);\n  background: var(--kb-bg);\n  font-size: 13px;\n  line-height: 1.6;\n  box-sizing: border-box;\n}\n.kb-portal {\n  color: var(--kb-fg);\n  font-size: 13px;\n  line-height: 1.6;\n  box-sizing: border-box;\n}\n.kb-root *,\n.kb-root *::before,\n.kb-root *::after,\n.kb-portal *,\n.kb-portal *::before,\n.kb-portal *::after {\n  box-sizing: border-box;\n}\n\n/* ---------- 按钮 ---------- */\n.kb-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  height: 30px;\n  padding: 0 12px;\n  border-radius: var(--kb-radius-sm);\n  border: 1px solid var(--kb-border-2);\n  background: transparent;\n  color: var(--kb-fg);\n  font-size: 13px;\n  font-family: inherit;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;\n}\n.kb-btn:hover:not(:disabled) {\n  background: var(--kb-hover);\n}\n.kb-btn:disabled {\n  opacity: 0.5;\n  cursor: not-allowed;\n}\n.kb-btn-primary {\n  background: var(--kb-brand);\n  border-color: var(--kb-brand);\n  color: var(--dsw-alias-label-primary-foreground, #ffffff);\n}\n.kb-btn-primary:hover:not(:disabled) {\n  filter: brightness(1.06);\n  background: var(--kb-brand);\n}\n.kb-btn-danger {\n  border-color: var(--kb-danger);\n  color: var(--kb-danger);\n}\n.kb-btn-ghost {\n  border-color: transparent;\n  padding: 0 8px;\n}\n.kb-btn-sm {\n  height: 24px;\n  padding: 0 8px;\n  font-size: 12px;\n}\n.kb-icon-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 26px;\n  height: 26px;\n  border: none;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--kb-fg-2);\n  cursor: pointer;\n  padding: 0;\n}\n.kb-icon-btn:hover {\n  background: var(--kb-hover);\n  color: var(--kb-fg);\n}\n.kb-icon {\n  flex: none;\n  display: block;\n}\n\n/* ---------- 表单 ---------- */\n.kb-input,\n.kb-textarea,\n.kb-select {\n  width: 100%;\n  border: 1px solid var(--kb-border-2);\n  border-radius: var(--kb-radius-sm);\n  background: var(--kb-bg-1);\n  color: var(--kb-fg);\n  font-family: inherit;\n  font-size: 13px;\n  padding: 0 10px;\n  height: 30px;\n  outline: none;\n  transition: border-color 0.12s ease;\n}\n.kb-textarea {\n  height: auto;\n  padding: 8px 10px;\n  line-height: 1.65;\n  resize: vertical;\n  font-family: var(--kb-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);\n  font-size: 12.5px;\n}\n.kb-input:focus,\n.kb-textarea:focus,\n.kb-select:focus {\n  border-color: var(--kb-brand);\n}\n.kb-input::placeholder,\n.kb-textarea::placeholder {\n  color: var(--kb-fg-3);\n}\n.kb-select {\n  cursor: pointer;\n}\n.kb-field {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  margin-bottom: 14px;\n}\n.kb-field-label {\n  display: flex;\n  align-items: baseline;\n  gap: 6px;\n  font-size: 12.5px;\n  color: var(--kb-fg-2);\n  font-weight: 500;\n}\n.kb-field-hint {\n  color: var(--kb-fg-3);\n  font-weight: 400;\n  font-size: 12px;\n}\n.kb-req {\n  color: var(--kb-danger);\n}\n.kb-field-error {\n  color: var(--kb-danger);\n  font-size: 12px;\n}\n.kb-switch {\n  width: 34px;\n  height: 20px;\n  border-radius: 10px;\n  border: 1px solid var(--kb-border-2);\n  background: var(--kb-bg-3);\n  padding: 0;\n  position: relative;\n  cursor: pointer;\n}\n.kb-switch-on {\n  background: var(--kb-brand);\n  border-color: var(--kb-brand);\n}\n.kb-switch-dot {\n  position: absolute;\n  top: 2px;\n  left: 2px;\n  width: 14px;\n  height: 14px;\n  border-radius: 50%;\n  background: var(--kb-bg-1);\n  transition: transform 0.15s ease;\n}\n.kb-switch-on .kb-switch-dot {\n  transform: translateX(14px);\n}\n\n/* ---------- 容器 ---------- */\n.kb-card {\n  border: 1px solid var(--kb-border);\n  border-radius: var(--kb-radius);\n  background: var(--kb-bg-1);\n  margin-bottom: var(--kb-gap);\n  overflow: hidden;\n}\n.kb-card-head {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  padding: 12px 16px;\n  border-bottom: 1px solid var(--kb-border);\n  flex-wrap: wrap;\n}\n.kb-card-title {\n  font-size: 13.5px;\n  font-weight: 600;\n  color: var(--kb-fg);\n}\n.kb-card-desc {\n  color: var(--kb-fg-3);\n  font-size: 12px;\n}\n.kb-card-extra {\n  margin-left: auto;\n  display: flex;\n  gap: 8px;\n  align-items: center;\n}\n.kb-card-body {\n  padding: 16px;\n}\n.kb-card-dense .kb-card-body {\n  padding: 0;\n}\n.kb-section {\n  margin-bottom: 22px;\n}\n.kb-section-head {\n  display: flex;\n  align-items: flex-end;\n  justify-content: space-between;\n  gap: 12px;\n  margin-bottom: 12px;\n}\n.kb-section-title {\n  margin: 0;\n  font-size: 14px;\n  font-weight: 600;\n}\n.kb-section-desc {\n  margin: 2px 0 0;\n  color: var(--kb-fg-3);\n  font-size: 12px;\n}\n.kb-section-actions {\n  display: flex;\n  gap: 8px;\n}\n\n/* ---------- 状态 ---------- */\n.kb-empty {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 8px;\n  padding: 44px 24px;\n  color: var(--kb-fg-3);\n  text-align: center;\n}\n.kb-empty-title {\n  font-size: 13px;\n  color: var(--kb-fg-2);\n}\n.kb-empty-desc {\n  font-size: 12px;\n  max-width: 420px;\n}\n.kb-loading {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  color: var(--kb-fg-3);\n  padding: 18px 4px;\n  font-size: 12.5px;\n}\n.kb-spin {\n  width: 12px;\n  height: 12px;\n  border-radius: 50%;\n  border: 1.6px solid var(--kb-border-2);\n  border-top-color: var(--kb-brand);\n  display: inline-block;\n  animation: kb-spin 0.7s linear infinite;\n  flex: none;\n}\n@keyframes kb-spin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n.kb-error {\n  display: flex;\n  align-items: flex-start;\n  gap: 10px;\n  border: 1px solid var(--kb-danger);\n  border-radius: var(--kb-radius-sm);\n  padding: 10px 12px;\n  color: var(--kb-fg);\n  background: var(--kb-bg-1);\n  margin-bottom: 12px;\n}\n.kb-error .kb-icon {\n  color: var(--kb-danger);\n  margin-top: 2px;\n}\n.kb-error-body {\n  flex: 1;\n  min-width: 0;\n}\n.kb-error-msg {\n  font-size: 12.5px;\n}\n.kb-error-code {\n  font-family: var(--kb-mono, ui-monospace, Menlo, monospace);\n  font-size: 11px;\n  color: var(--kb-fg-3);\n  margin-top: 2px;\n}\n.kb-dot-wrap {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 12px;\n  color: var(--kb-fg-2);\n}\n.kb-dot {\n  width: 7px;\n  height: 7px;\n  border-radius: 50%;\n  background: var(--kb-fg-3);\n}\n.kb-dot-ready {\n  background: var(--kb-success);\n}\n.kb-dot-degraded,\n.kb-dot-stale {\n  background: var(--kb-warn);\n}\n.kb-dot-down,\n.kb-dot-error {\n  background: var(--kb-danger);\n}\n\n/* ---------- 标签 / 键值 / 页签 ---------- */\n.kb-tag {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 20px;\n  padding: 0 7px;\n  border-radius: 4px;\n  background: var(--kb-bg-3);\n  color: var(--kb-fg-2);\n  font-size: 11.5px;\n  white-space: nowrap;\n}\n.kb-tag-brand {\n  background: transparent;\n  color: var(--kb-brand);\n  border: 1px solid var(--kb-brand);\n}\n.kb-tag-warn {\n  color: var(--kb-warn);\n  border: 1px solid var(--kb-warn);\n  background: transparent;\n}\n.kb-tag-err {\n  color: var(--kb-danger);\n  border: 1px solid var(--kb-danger);\n  background: transparent;\n}\n.kb-kv {\n  margin: 0;\n  display: grid;\n  grid-template-columns: minmax(88px, max-content) 1fr;\n  gap: 6px 14px;\n  font-size: 12.5px;\n}\n.kb-kv-row {\n  display: contents;\n}\n.kb-kv dt {\n  color: var(--kb-fg-3);\n  white-space: nowrap;\n}\n.kb-kv dd {\n  margin: 0;\n  color: var(--kb-fg);\n  min-width: 0;\n  word-break: break-word;\n}\n.kb-tabs {\n  display: flex;\n  gap: 2px;\n  border-bottom: 1px solid var(--kb-border);\n  margin-bottom: 14px;\n  overflow-x: auto;\n}\n.kb-tab {\n  border: none;\n  background: transparent;\n  color: var(--kb-fg-2);\n  font-family: inherit;\n  font-size: 13px;\n  padding: 8px 12px;\n  cursor: pointer;\n  border-bottom: 2px solid transparent;\n  white-space: nowrap;\n}\n.kb-tab:hover {\n  color: var(--kb-fg);\n}\n.kb-tab-active {\n  color: var(--kb-brand);\n  border-bottom-color: var(--kb-brand);\n}\n.kb-tab-count {\n  margin-left: 5px;\n  font-size: 11px;\n  color: var(--kb-fg-3);\n}\n\n/* ---------- 弹层 ---------- */\n.kb-modal-mask {\n  position: fixed;\n  inset: 0;\n  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.4));\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  z-index: 9000;\n  padding: 24px;\n}\n.kb-modal {\n  max-width: 92vw;\n  max-height: 86vh;\n  display: flex;\n  flex-direction: column;\n  background: var(--kb-bg-1);\n  color: var(--kb-fg);\n  border: 1px solid var(--kb-border);\n  border-radius: var(--kb-radius);\n  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.18);\n}\n.kb-modal-head {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  padding: 12px 16px;\n  border-bottom: 1px solid var(--kb-border);\n}\n.kb-modal-title {\n  font-size: 13.5px;\n  font-weight: 600;\n  flex: 1;\n}\n.kb-modal-body {\n  padding: 16px;\n  overflow: auto;\n}\n.kb-modal-foot {\n  padding: 12px 16px;\n  border-top: 1px solid var(--kb-border);\n}\n.kb-modal-actions {\n  display: flex;\n  justify-content: flex-end;\n  gap: 8px;\n}\n.kb-confirm-desc {\n  color: var(--kb-fg-2);\n  font-size: 13px;\n  line-height: 1.7;\n}\n\n/* ---------- toast ---------- */\n.kb-toast-host {\n  position: fixed;\n  right: 20px;\n  bottom: 20px;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  z-index: 9500;\n  pointer-events: none;\n}\n.kb-toast {\n  max-width: 380px;\n  padding: 9px 14px;\n  border-radius: var(--kb-radius-sm, 8px);\n  background: var(--dsw-alias-bg-elevated, #2b2b2b);\n  color: var(--dsw-alias-label-primary-foreground, #ffffff);\n  font-size: 12.5px;\n  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.2);\n  opacity: 1;\n  transform: translateY(0);\n  transition: opacity 0.22s ease, transform 0.22s ease;\n}\n.kb-toast-err {\n  background: var(--dsw-alias-state-error-primary, #e02128);\n}\n.kb-toast-out {\n  opacity: 0;\n  transform: translateY(6px);\n}\n\n/* ---------- Markdown 阅读区（对齐 GitHub 排版） ---------- */\n.kb-md {\n  color: var(--kb-fg);\n  font-size: 14px;\n  line-height: 1.75;\n  word-wrap: break-word;\n  max-width: 100%;\n  overflow-wrap: break-word;\n}\n.kb-md > *:first-child {\n  margin-top: 0;\n}\n.kb-md > *:last-child {\n  margin-bottom: 0;\n}\n.kb-md h1,\n.kb-md h2,\n.kb-md h3,\n.kb-md h4,\n.kb-md h5,\n.kb-md h6 {\n  margin: 1.4em 0 0.6em;\n  font-weight: 600;\n  line-height: 1.35;\n  scroll-margin-top: 60px;\n}\n.kb-md h1 {\n  font-size: 1.7em;\n  padding-bottom: 0.25em;\n  border-bottom: 1px solid var(--kb-border);\n}\n.kb-md h2 {\n  font-size: 1.4em;\n  padding-bottom: 0.22em;\n  border-bottom: 1px solid var(--kb-border);\n}\n.kb-md h3 {\n  font-size: 1.18em;\n}\n.kb-md h4 {\n  font-size: 1.02em;\n}\n.kb-md h5,\n.kb-md h6 {\n  font-size: 0.95em;\n  color: var(--kb-fg-2);\n}\n.kb-md p {\n  margin: 0.75em 0;\n}\n.kb-md a {\n  color: var(--dsw-alias-link, var(--kb-brand));\n  text-decoration: none;\n}\n.kb-md a:hover {\n  text-decoration: underline;\n}\n.kb-md strong {\n  font-weight: 600;\n}\n.kb-md ul,\n.kb-md ol {\n  margin: 0.7em 0;\n  padding-left: 1.6em;\n}\n.kb-md li {\n  margin: 0.24em 0;\n}\n.kb-md li > ul,\n.kb-md li > ol {\n  margin: 0.2em 0;\n}\n.kb-md li.task-list-item {\n  list-style: none;\n  margin-left: -1.35em;\n}\n.kb-md li.task-list-item input {\n  margin-right: 6px;\n  vertical-align: middle;\n  accent-color: var(--kb-brand);\n  width: 13px;\n  height: 13px;\n}\n.kb-md ul.contains-task-list,\n.kb-md ol.contains-task-list {\n  list-style: none;\n  padding-left: 1.1em;\n}\n.kb-md blockquote {\n  margin: 0.8em 0;\n  padding: 0.1em 1em;\n  color: var(--kb-fg-2);\n  border-left: 3px solid var(--kb-border-2);\n  background: transparent;\n}\n.kb-md code {\n  font-family: var(--kb-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);\n  font-size: 0.86em;\n  background: var(--kb-inline-code);\n  padding: 0.15em 0.36em;\n  border-radius: 4px;\n}\n.kb-md pre {\n  margin: 0.9em 0;\n  padding: 12px 14px;\n  background: var(--kb-code-bg);\n  border-radius: var(--kb-radius-sm);\n  overflow-x: auto;\n  line-height: 1.55;\n}\n.kb-md pre code {\n  background: transparent;\n  padding: 0;\n  font-size: 12.5px;\n  border-radius: 0;\n}\n.kb-md table {\n  display: block;\n  width: max-content;\n  max-width: 100%;\n  overflow: auto;\n  border-collapse: collapse;\n  margin: 0.9em 0;\n  font-size: 13px;\n}\n.kb-md th,\n.kb-md td {\n  border: 1px solid var(--kb-border-2);\n  padding: 6px 11px;\n}\n.kb-md th {\n  background: var(--kb-bg-2);\n  font-weight: 600;\n}\n.kb-md tr:nth-child(2n) td {\n  background: var(--kb-bg-2);\n}\n.kb-md hr {\n  height: 1px;\n  border: 0;\n  background: var(--kb-border);\n  margin: 1.6em 0;\n}\n.kb-md img {\n  max-width: 100%;\n  border-radius: 6px;\n}\n.kb-md .kb-cite {\n  display: inline-flex;\n  align-items: center;\n  height: 18px;\n  padding: 0 6px;\n  border-radius: 4px;\n  border: 1px solid var(--kb-border-2);\n  background: var(--kb-bg-2);\n  color: var(--kb-fg-2);\n  font-size: 11.5px;\n  font-family: var(--kb-mono, ui-monospace, Menlo, monospace);\n  vertical-align: 1px;\n  text-decoration: none;\n  cursor: pointer;\n}\n.kb-md .kb-cite:hover {\n  color: var(--kb-brand);\n  border-color: var(--kb-brand);\n  text-decoration: none;\n}\n.kb-md .kb-pagemark {\n  display: inline-block;\n  font-size: 10.5px;\n  font-family: var(--kb-mono, ui-monospace, Menlo, monospace);\n  color: var(--kb-fg-3);\n  border: 1px dashed var(--kb-border-2);\n  border-radius: 4px;\n  padding: 0 4px;\n  margin: 0 2px;\n  vertical-align: 1px;\n  user-select: none;\n}\n.kb-md .kb-footnote {\n  font-size: 12px;\n  color: var(--kb-fg-2);\n}\n\n/* ---- 30-data.css ---- */\n/* 30-data.css —— 资料 / 笔记 / 学习线 / 搜索 视图布局\n * 只负责布局与卡片样式；Markdown 排版由 20-common.css 的 .kb-md 提供。\n * 所有颜色都走 CSS 变量并带 fallback，深色模式随 DSH 变量自动切换。\n */\n\n.kbx {\n  --kbx-fg: var(--kb-fg, var(--dsw-alias-label-primary, #1a1a1a));\n  --kbx-fg-2: var(--kb-fg-2, var(--dsw-alias-label-secondary, #4d4d4d));\n  --kbx-fg-3: var(--kb-fg-3, var(--dsw-alias-label-tertiary, #808080));\n  --kbx-bg-1: var(--kb-bg-1, var(--dsw-alias-bg-layer-1, #ffffff));\n  --kbx-bg-2: var(--kb-bg-2, var(--dsw-alias-bg-layer-2, #f5f5f5));\n  --kbx-bg-3: var(--kb-bg-3, var(--dsw-alias-bg-layer-3, #ededed));\n  --kbx-border: var(--kb-border, var(--dsw-alias-border-l1, #e6e6e6));\n  --kbx-border-2: var(--kb-border-2, var(--dsw-alias-border-l2, #d9d9d9));\n  --kbx-brand: var(--kb-brand, var(--dsw-alias-brand-primary, #1476ff));\n  --kbx-danger: var(--kb-danger, var(--dsw-alias-state-error-primary, #e02128));\n  --kbx-success: var(--kb-success, var(--dsw-alias-state-success-primary, #0d9458));\n  --kbx-warn: var(--kb-warn, var(--dsw-alias-state-warn-primary, #ff7500));\n  --kbx-hover: var(--kb-hover, rgba(0, 0, 0, 0.045));\n  --kbx-mono: var(--kb-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, \"Liberation Mono\", monospace);\n\n  min-width: 0;\n  font-size: 13px;\n  line-height: 1.6;\n  color: var(--kbx-fg);\n  overflow-x: hidden;\n}\n\n.kbx *,\n.kbx *::before,\n.kbx *::after {\n  box-sizing: border-box;\n}\n\n/* 四个视图的根容器，统一允许收缩，避免窄屏把父级撑宽 */\n.kbx-sources,\n.kbx-notes,\n.kbx-lines,\n.kbx-search,\n.kbx-pending {\n  min-width: 0;\n}\n\n/* ---------- 工具条 ---------- */\n\n.kbx-toolbar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  margin-bottom: 12px;\n}\n\n.kbx-tool {\n  flex: 1 1 170px;\n  min-width: 140px;\n}\n\n.kbx-tool-narrow {\n  flex: 0 0 136px;\n}\n\n.kbx-toolbar-plain {\n  align-items: flex-start;\n}\n\n.kbx-toolbar-title {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  flex: 1 1 240px;\n  min-width: 0;\n}\n\n.kbx-title {\n  margin: 0;\n  font-size: 15px;\n  font-weight: 600;\n  line-height: 1.4;\n}\n\n.kbx-toolbar-title .kbx-muted {\n  font-size: 12px;\n}\n\n.kbx-actions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.kbx-toolbar .kb-input,\n.kbx-toolbar .kb-select {\n  height: 30px;\n}\n\n.kbx-spacer {\n  flex: 1 1 auto;\n  min-width: 0;\n}\n\n.kbx-muted {\n  color: var(--kbx-fg-3);\n}\n\n.kbx-mono {\n  font-family: var(--kbx-mono);\n  font-size: 11.5px;\n}\n\n.kbx-pad {\n  padding: 12px 4px;\n}\n\n.kbx-hint {\n  margin: 8px 0 0;\n  padding: 8px 10px;\n  border-radius: 8px;\n  background: var(--kbx-bg-2);\n  color: var(--kbx-fg-2);\n  font-size: 12px;\n  line-height: 1.6;\n}\n\n.kbx-hint-list {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  margin: 0 0 10px;\n  padding: 0;\n  font-size: 12px;\n}\n\n/* ---------- 上传 ---------- */\n\n.kbx-drop {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n  margin-bottom: 12px;\n  padding: 12px 14px;\n  border: 1px dashed var(--kbx-border-2);\n  border-radius: 10px;\n  background: var(--kbx-bg-1);\n}\n\n.kbx-drop-active {\n  border-color: var(--kbx-brand);\n  background: var(--kbx-hover);\n}\n\n.kbx-drop-icon {\n  display: flex;\n  flex: none;\n  color: var(--kbx-brand);\n}\n\n.kbx-drop-text {\n  flex: 1 1 auto;\n  min-width: 0;\n  font-size: 12.5px;\n  line-height: 1.5;\n}\n\n.kbx-drop-text .kbx-muted {\n  font-size: 11.5px;\n}\n\n.kbx-uploads {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-bottom: 12px;\n}\n\n.kbx-upload {\n  padding: 10px 12px;\n  border: 1px solid var(--kbx-border);\n  border-radius: 10px;\n  background: var(--kbx-bg-1);\n}\n\n.kbx-upload-main {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  font-size: 12.5px;\n}\n\n.kbx-upload-name {\n  min-width: 0;\n  max-width: 100%;\n  overflow: hidden;\n  font-weight: 600;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbx-upload-state {\n  color: var(--kbx-fg-3);\n  font-size: 12px;\n}\n\n.kbx-upload-state.is-err {\n  color: var(--kbx-danger);\n}\n\n.kbx-upload-state.is-warn {\n  color: var(--kbx-warn);\n}\n\n.kbx-upload-error {\n  margin-top: 4px;\n  color: var(--kbx-danger);\n  font-size: 12px;\n  overflow-wrap: anywhere;\n}\n\n.kbx-upload-actions {\n  display: flex;\n  gap: 8px;\n  margin-top: 6px;\n}\n\n.kbx-progress {\n  height: 5px;\n  margin-top: 8px;\n  overflow: hidden;\n  border-radius: 3px;\n  background: var(--kbx-bg-3);\n}\n\n.kbx-progress-bar {\n  height: 100%;\n  border-radius: 3px;\n  background: var(--kbx-brand);\n  transition: width 0.2s ease;\n}\n\n.kbx-progress-bar.is-done {\n  background: var(--kbx-success);\n}\n\n.kbx-progress-bar.is-warn {\n  background: var(--kbx-warn);\n}\n\n.kbx-progress-bar-indet {\n  width: 35%;\n  animation: kbx-indet 1.1s ease-in-out infinite;\n}\n\n@keyframes kbx-indet {\n  0% {\n    transform: translateX(-100%);\n  }\n  100% {\n    transform: translateX(300%);\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .kbx-progress-bar-indet {\n    width: 100%;\n    opacity: 0.5;\n    animation: none;\n  }\n}\n\n/* ---------- 左右分栏 ---------- */\n\n.kbx-split {\n  display: grid;\n  grid-template-columns: minmax(260px, 340px) minmax(0, 1fr);\n  gap: 16px;\n  align-items: start;\n}\n\n.kbx-notes .kbx-split {\n  grid-template-columns: minmax(250px, 320px) minmax(0, 1fr);\n}\n\n.kbx-pane {\n  min-width: 0;\n  overflow: hidden;\n  border: 1px solid var(--kbx-border);\n  border-radius: 12px;\n  background: var(--kbx-bg-1);\n}\n\n.kbx-listpane {\n  display: flex;\n  flex-direction: column;\n}\n\n.kbx-list {\n  max-height: 62vh;\n  overflow-x: hidden;\n  overflow-y: auto;\n}\n\n.kbx-reader {\n  min-height: 240px;\n}\n\n.kbx-reader-inner,\n.kbx-note,\n.kbx-note-edit,\n.kbx-line-detail {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n}\n\n.kbx-line-detail {\n  overflow: hidden;\n  border: 1px solid var(--kbx-border);\n  border-radius: 12px;\n  background: var(--kbx-bg-1);\n}\n\n/* ---------- 列表行 ---------- */\n\n.kbx-row {\n  padding: 10px 12px;\n  border-bottom: 1px solid var(--kbx-border);\n  cursor: pointer;\n  outline: none;\n}\n\n.kbx-row:last-child {\n  border-bottom: none;\n}\n\n.kbx-row:hover {\n  background: var(--kbx-hover);\n}\n\n.kbx-row:focus-visible {\n  box-shadow: inset 0 0 0 2px var(--kbx-brand);\n}\n\n.kbx-row-active {\n  background: var(--kbx-hover);\n  box-shadow: inset 3px 0 0 var(--kbx-brand);\n}\n\n.kbx-row-top {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n}\n\n.kbx-row-title {\n  display: -webkit-box;\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  font-weight: 600;\n  font-size: 13px;\n  line-height: 1.45;\n  -webkit-box-orient: vertical;\n  -webkit-line-clamp: 2;\n}\n\n.kbx-row-actions {\n  flex: none;\n  opacity: 0;\n  transition: opacity 0.12s ease;\n}\n\n.kbx-row:hover .kbx-row-actions,\n.kbx-row:focus-within .kbx-row-actions,\n.kbx-row-active .kbx-row-actions {\n  opacity: 1;\n}\n\n.kbx-row-meta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 4px 8px;\n  margin-top: 4px;\n  color: var(--kbx-fg-3);\n  font-size: 11.5px;\n}\n\n.kbx-row-time {\n  margin-left: auto;\n}\n\n.kbx-row-tags {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n  margin-top: 6px;\n}\n\n/* ---------- 阅读器 ---------- */\n\n.kbx-reader-head {\n  padding: 12px 16px;\n  border-bottom: 1px solid var(--kbx-border);\n  background: var(--kbx-bg-1);\n}\n\n.kbx-reader-top {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 10px;\n}\n\n.kbx-reader-title {\n  min-width: 0;\n  font-weight: 600;\n  font-size: 15px;\n  line-height: 1.45;\n  overflow-wrap: anywhere;\n}\n\n.kbx-meta-row {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px 10px;\n  margin-top: 8px;\n  color: var(--kbx-fg-3);\n  font-size: 11.5px;\n}\n\n.kbx-meta-chip {\n  display: inline-flex;\n  align-items: center;\n  height: 20px;\n  padding: 0 6px;\n  overflow: hidden;\n  border-radius: 4px;\n  background: var(--kbx-bg-2);\n  color: var(--kbx-fg-2);\n  font-family: var(--kbx-mono);\n  font-size: 11px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbx-page-jump {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  margin-left: auto;\n}\n\n.kbx-page-jump .kb-input {\n  width: 72px;\n  height: 24px;\n  padding: 0 6px;\n  font-size: 12px;\n}\n\n.kbx-page-jump .kbx-page-input {\n  width: 72px;\n  height: 24px;\n}\n\n.kbx-page-jump .kb-btn {\n  height: 24px;\n}\n\n.kbx-page-jump .kbx-muted {\n  font-size: 11.5px;\n  white-space: nowrap;\n}\n\n.kbx-reader-body {\n  min-width: 0;\n  max-height: 62vh;\n  padding: 16px 20px 24px;\n  overflow-x: hidden;\n  overflow-y: auto;\n}\n\n/* 阅读行宽：GitHub 风格正文最大宽度，但不改 .kb-md 自身排版 */\n.kbx-reader-body .kb-md {\n  max-width: 860px;\n}\n\n.kbx-reader-body .kb-md > :first-child {\n  margin-top: 0;\n}\n\n.kbx-reader-body .kb-md > :last-child {\n  margin-bottom: 0;\n}\n\n/* ---------- 引用 chip ---------- */\n\n.kbx-chip-row {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  margin-top: 8px;\n  font-size: 12px;\n}\n\n.kbx-cite-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  max-width: 100%;\n  height: 22px;\n  padding: 0 7px;\n  overflow: hidden;\n  border: 1px solid var(--kbx-border-2);\n  border-radius: 4px;\n  background: transparent;\n  color: var(--kbx-fg-2);\n  font-family: var(--kbx-mono);\n  font-size: 11px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  cursor: pointer;\n}\n\n.kbx-cite-chip:hover {\n  border-color: var(--kbx-brand);\n  color: var(--kbx-brand);\n}\n\n/* ---------- 笔记编辑 ---------- */\n\n.kbx-note-edit .kb-tabs {\n  padding: 0 16px;\n  border-bottom: 1px solid var(--kbx-border);\n}\n\n.kbx-editor {\n  min-height: 46vh;\n}\n\n.kbx-preview {\n  padding: 4px 0 12px;\n}\n\n.kbx-form-row {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 0 12px;\n}\n\n.kbx-form-actions {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n  margin-top: 8px;\n}\n\n.kbx-new-note {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n}\n\n.kbx-alert {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 10px;\n  margin: 10px 0;\n  padding: 10px 12px;\n  border: 1px solid var(--kbx-border-2);\n  border-radius: 8px;\n  background: var(--kbx-bg-1);\n  font-size: 12.5px;\n  line-height: 1.6;\n}\n\n.kbx-alert-danger {\n  border-color: var(--kbx-danger);\n}\n\n.kbx-alert-body {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  gap: 2px;\n  min-width: 0;\n}\n\n.kbx-line-detail > .kbx-alert,\n.kbx-reader-inner > .kbx-alert {\n  margin: 12px 16px 0;\n}\n\n/* ---------- 学习线 ---------- */\n\n.kbx-line-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 12px;\n}\n\n.kbx-line-card {\n  min-width: 0;\n  padding: 14px;\n  border: 1px solid var(--kbx-border);\n  border-radius: 12px;\n  background: var(--kbx-bg-1);\n  cursor: pointer;\n  outline: none;\n}\n\n.kbx-line-card:hover {\n  border-color: var(--kbx-border-2);\n}\n\n.kbx-line-card:focus-visible {\n  box-shadow: 0 0 0 2px var(--kbx-brand);\n}\n\n.kbx-line-card-active {\n  border-color: var(--kbx-brand);\n}\n\n.kbx-line-head {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.kbx-line-title {\n  min-width: 0;\n  font-weight: 600;\n  font-size: 14px;\n  line-height: 1.4;\n  overflow-wrap: anywhere;\n}\n\n.kbx-line-current {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  margin-top: 8px;\n  font-size: 12px;\n}\n\n.kbx-line-counts {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px 12px;\n  margin-top: 10px;\n  color: var(--kbx-fg-2);\n  font-size: 12px;\n}\n\n.kbx-line-foot {\n  margin-top: 8px;\n  color: var(--kbx-fg-3);\n  font-size: 11.5px;\n}\n\n.kbx-block {\n  padding: 12px 0 4px;\n  border-top: 1px solid var(--kbx-border);\n}\n\n.kbx-block:first-child {\n  padding-top: 0;\n  border-top: none;\n}\n\n.kbx-block-title {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: baseline;\n  gap: 8px;\n  margin: 0 0 8px;\n  font-weight: 600;\n  font-size: 13px;\n}\n\n.kbx-block-note {\n  color: var(--kbx-fg-3);\n  font-weight: 400;\n  font-size: 11.5px;\n}\n\n.kbx-text {\n  margin: 0;\n  font-size: 13px;\n  line-height: 1.7;\n  overflow-wrap: anywhere;\n  white-space: pre-wrap;\n}\n\n.kbx-items {\n  margin: 0;\n  padding: 0;\n  list-style: none;\n}\n\n.kbx-item {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 7px 0;\n  border-bottom: 1px dashed var(--kbx-border);\n}\n\n.kbx-item:last-child {\n  border-bottom: none;\n}\n\n.kbx-item-main {\n  flex: 1 1 auto;\n  min-width: 0;\n  font-size: 12.5px;\n  line-height: 1.6;\n  overflow-wrap: anywhere;\n}\n\n.kbx-item-sub {\n  flex: none;\n  color: var(--kbx-fg-3);\n  font-size: 11px;\n  white-space: nowrap;\n}\n\n.kbx-current {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 10px 12px;\n  border: 1px solid var(--kbx-border);\n  border-radius: 8px;\n  background: var(--kbx-bg-2);\n}\n\n.kbx-current-main {\n  min-width: 0;\n}\n\n.kbx-milestones {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.kbx-milestone {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  color: var(--kbx-fg-2);\n  font-size: 12.5px;\n}\n\n.kbx-milestone .kb-icon {\n  flex: none;\n  color: var(--kbx-fg-3);\n}\n\n.kbx-milestone-done {\n  color: var(--kbx-fg);\n}\n\n.kbx-milestone-done .kb-icon {\n  color: var(--kbx-success);\n}\n\n.kbx-session {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n/* ---------- 学习线追加 ---------- */\n\n.kbx-append {\n  margin-top: 4px;\n}\n\n.kbx-append .kb-tabs {\n  margin-bottom: 10px;\n}\n\n.kbx-append-row {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.kbx-append-text {\n  flex: 1 1 240px;\n  min-width: 160px;\n}\n\n.kbx-append-date {\n  flex: 0 0 154px;\n}\n\n.kbx-append-date .kb-input {\n  height: 30px;\n}\n\n.kbx-append-hint {\n  margin-top: 6px;\n  font-size: 11.5px;\n}\n\n/* ---------- 搜索 ---------- */\n\n.kbx-search-head {\n  margin-bottom: 14px;\n}\n\n.kbx-search-form {\n  display: flex;\n  gap: 8px;\n  margin-bottom: 10px;\n}\n\n.kbx-search-form .kb-input {\n  flex: 1 1 auto;\n  height: 34px;\n}\n\n.kbx-search-form .kb-btn {\n  height: 34px;\n}\n\n.kbx-search-meta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  margin-bottom: 10px;\n  color: var(--kbx-fg-2);\n  font-size: 12px;\n}\n\n.kbx-results {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n\n.kbx-result {\n  min-width: 0;\n  padding: 12px 14px;\n  border: 1px solid var(--kbx-border);\n  border-radius: 12px;\n  background: var(--kbx-bg-1);\n  cursor: pointer;\n  outline: none;\n}\n\n.kbx-result:hover {\n  border-color: var(--kbx-border-2);\n}\n\n.kbx-result:focus-visible {\n  box-shadow: 0 0 0 2px var(--kbx-brand);\n}\n\n.kbx-result-head {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n}\n\n.kbx-result-title {\n  min-width: 0;\n  font-weight: 600;\n  font-size: 13.5px;\n  overflow-wrap: anywhere;\n}\n\n.kbx-result-sub {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  margin-top: 4px;\n  color: var(--kbx-fg-3);\n  font-size: 11.5px;\n}\n\n.kbx-snippet {\n  margin: 8px 0 0;\n  color: var(--kbx-fg-2);\n  font-size: 12.5px;\n  line-height: 1.7;\n  overflow-wrap: anywhere;\n  white-space: pre-wrap;\n}\n\n.kbx-result-foot {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px 12px;\n  margin-top: 10px;\n}\n\n.kbx-cite-badge {\n  display: inline-flex;\n  align-items: center;\n  height: 22px;\n  padding: 0 8px;\n  border: 1px solid var(--kbx-border-2);\n  border-radius: 4px;\n  background: var(--kbx-bg-2);\n  color: var(--kbx-fg-2);\n  font-family: var(--kbx-mono);\n  font-size: 11px;\n  white-space: nowrap;\n  cursor: pointer;\n}\n\n.kbx-cite-badge:hover {\n  border-color: var(--kbx-brand);\n  color: var(--kbx-brand);\n}\n\n.kbx-pagemark {\n  display: inline-block;\n  padding: 0 4px;\n  margin: 0 2px;\n  border: 1px dashed var(--kbx-border-2);\n  border-radius: 4px;\n  color: var(--kbx-fg-3);\n  font-family: var(--kbx-mono);\n  font-size: 10.5px;\n  vertical-align: 1px;\n}\n\n.kb-md .kb-pagemark.kbx-pagemark-hit {\n  border-style: solid;\n  border-color: var(--kbx-brand);\n  background: var(--kbx-hover);\n  color: var(--kbx-brand);\n}\n\n.kb-md h1.kbx-heading-hit,\n.kb-md h2.kbx-heading-hit,\n.kb-md h3.kbx-heading-hit,\n.kb-md h4.kbx-heading-hit,\n.kb-md h5.kbx-heading-hit,\n.kb-md h6.kbx-heading-hit {\n  background: var(--kbx-hover);\n  border-radius: var(--kbx-radius-sm, 4px);\n  box-shadow: 0 0 0 4px var(--kbx-hover);\n}\n\n.kbx-score {\n  display: flex;\n  flex: 1 1 200px;\n  align-items: center;\n  gap: 8px;\n  min-width: 180px;\n  max-width: 320px;\n}\n\n.kbx-score-track {\n  flex: 1 1 auto;\n  height: 4px;\n  overflow: hidden;\n  border-radius: 2px;\n  background: var(--kbx-bg-3);\n}\n\n.kbx-score-bar {\n  height: 100%;\n  border-radius: 2px;\n  background: var(--kbx-brand);\n}\n\n.kbx-score-num {\n  flex: none;\n  color: var(--kbx-fg-3);\n  font-family: var(--kbx-mono);\n  font-size: 11px;\n}\n\n.kbx-preview {\n  overflow: hidden;\n  border: 1px solid var(--kbx-border);\n  border-radius: 12px;\n  background: var(--kbx-bg-1);\n}\n\n.kbx-preview .kbx-reader-body {\n  max-height: 58vh;\n}\n\n/* ---------- 资料管理列表 ---------- */\n\n.kbx-doc-stats {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  margin: -2px 0 10px;\n  color: var(--kbx-fg-2);\n  font-size: 12px;\n}\n\n.kbx-doc-stat-dot {\n  color: var(--kbx-fg-3);\n}\n\n.kbx-doc-stat-failed {\n  color: var(--kbx-danger);\n}\n\n.kbx-doc-table {\n  overflow: hidden;\n  border: 1px solid var(--kbx-border);\n  border-radius: 12px;\n  background: var(--kbx-bg-1);\n}\n\n.kbx-doc-thead,\n.kbx-doc-row {\n  display: grid;\n  grid-template-columns:\n    28px\n    minmax(0, 2.4fr)\n    minmax(0, 1.3fr)\n    64px\n    70px\n    86px\n    132px\n    118px\n    minmax(44px, auto);\n  align-items: center;\n  gap: 10px;\n}\n\n.kbx-doc-check {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 0;\n}\n\n.kbx-doc-check input {\n  margin: 0;\n  cursor: pointer;\n}\n\n.kbx-batchbar {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin: 10px 0;\n  padding: 10px 12px;\n  border: 1px solid var(--kbx-border);\n  border-radius: 10px;\n  background: var(--kbx-bg-1);\n}\n\n.kbx-batchrow {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.kbx-batchrow + .kbx-batchrow {\n  margin-top: 10px;\n  padding-top: 10px;\n  border-top: 1px dashed var(--kbx-border);\n}\n\n.kbx-batchmain {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n  min-width: 0;\n}\n\n.kbx-batchhead {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n  min-width: 0;\n}\n\n.kbx-batchtitle {\n  font-weight: 600;\n  color: var(--kbx-fg);\n}\n\n.kbx-batchspacer {\n  flex: 1 1 auto;\n}\n\n.kbx-batchpct {\n  color: var(--kbx-fg-2);\n  font-size: 12px;\n  font-variant-numeric: tabular-nums;\n}\n\n.kbx-batchid {\n  color: var(--kbx-fg-3);\n  font-size: 11px;\n}\n\n.kbx-batchsub {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n  min-width: 0;\n  color: var(--kbx-fg-3);\n  font-size: 12px;\n}\n\n.kbx-batchnow {\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbx-progress--batch {\n  height: 6px;\n  margin-top: 2px;\n  border-radius: 999px;\n}\n\n.kbx-batchmeta {\n  color: var(--kbx-fg-3);\n  font-size: 12px;\n}\n\n.kbx-batchactions {\n  flex: 0 0 auto;\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n}\n\n.kbx-doc-thead {\n  padding: 8px 12px;\n  border-bottom: 1px solid var(--kbx-border);\n  background: var(--kbx-bg-2);\n  color: var(--kbx-fg-3);\n  font-size: 11.5px;\n  font-weight: 600;\n  white-space: nowrap;\n}\n\n.kbx-doc-row {\n  padding: 9px 12px;\n  border-bottom: 1px solid var(--kbx-border);\n  outline: none;\n  cursor: pointer;\n}\n\n.kbx-doc-row:last-child {\n  border-bottom: none;\n}\n\n.kbx-doc-row:hover {\n  background: var(--kbx-hover);\n}\n\n.kbx-doc-row:focus-visible {\n  box-shadow: inset 0 0 0 2px var(--kbx-brand);\n}\n\n.kbx-doc-row-active {\n  background: var(--kbx-bg-2);\n  box-shadow: inset 3px 0 0 var(--kbx-brand);\n}\n\n.kbx-doc-cell {\n  min-width: 0;\n  overflow: hidden;\n  color: var(--kbx-fg-2);\n  font-size: 12.5px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbx-doc-titlecell {\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n}\n\n.kbx-doc-title {\n  overflow: hidden;\n  color: var(--kbx-fg);\n  font-size: 13px;\n  font-weight: 600;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbx-doc-subtags {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n}\n\n/* 状态列：第一行「已索引 / 需 OCR」+ 正文来源（PDF 文本层 / OCR），\n * 第二行才是向量覆盖（需补算 / 向量待重建）。两件事分开，才不会互相盖住。 */\n.kbx-doc-status {\n  display: flex;\n  flex-direction: column;\n  align-items: flex-start;\n  gap: 3px;\n  white-space: normal;\n}\n\n.kbx-doc-status-line {\n  display: flex;\n  align-items: center;\n  gap: 5px;\n  flex-wrap: wrap;\n}\n\n.kbx-doc-src {\n  color: var(--kbx-fg-3);\n  font-size: 11px;\n  white-space: nowrap;\n}\n\n/* 来源不可信（扫描件自带的 OCR 叠层）用 warn 色，别和「真文本层」长一样。 */\n.kbx-doc-src.is-warn {\n  color: var(--kbx-warn);\n}\n\n/* 文本质量：OCR 质检分 + 引用解析率；有未通过项时走 warn 色。 */\n.kbx-doc-quality {\n  width: 100%;\n  color: var(--kbx-fg-3);\n  font-size: 11px;\n  line-height: 1.35;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.kbx-doc-quality.is-warn {\n  color: var(--kbx-warn);\n}\n\n.kbx-doc-vec {\n  display: inline-flex;\n}\n\n.kbx-vectorbar {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  flex-wrap: wrap;\n  margin: 0 0 10px;\n  padding: 9px 12px;\n  border: 1px solid var(--kbx-border);\n  border-left: 3px solid var(--kbx-warn);\n  border-radius: 8px;\n  background: var(--kbx-bg-2);\n  font-size: 12.5px;\n}\n\n.kbx-vectorbar-text {\n  flex: 1 1 220px;\n  min-width: 0;\n  color: var(--kbx-fg-2);\n}\n\n.kbx-vectorbar-text strong {\n  color: var(--kbx-fg);\n  font-weight: 600;\n}\n\n.kbx-vectorbar-hint {\n  margin-left: 6px;\n  color: var(--kbx-fg-3);\n  font-size: 12px;\n}\n\n.kbx-doc-time {\n  color: var(--kbx-fg-3);\n  font-size: 12px;\n}\n\n.kbx-doc-actions {\n  display: flex;\n  justify-content: flex-end;\n  align-items: center;\n  gap: 6px;\n}\n\n/* OCR 进行中：只占一行文字 + 转圈，避免按钮区跳动 */\n.kbx-doc-ocr-run {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 0 6px;\n  height: 22px;\n  border-radius: 6px;\n  background: var(--kb-bg-2);\n  color: var(--kb-fg-2);\n  font-size: 12px;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n\n.kbx-doc-ocr-run svg {\n  animation: kbx-spin 1.1s linear infinite;\n}\n\n@keyframes kbx-spin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n\n.kbx-selected {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  margin: 0 0 10px;\n  padding: 10px 12px;\n  border: 1px solid var(--kbx-border);\n  border-radius: 10px;\n  background: var(--kbx-bg-2);\n}\n\n.kbx-selected-icon {\n  display: inline-flex;\n  flex: none;\n  color: var(--kbx-fg-3);\n}\n\n.kbx-selected-main {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  gap: 2px;\n  min-width: 0;\n}\n\n.kbx-selected-title {\n  overflow: hidden;\n  color: var(--kbx-fg);\n  font-size: 13px;\n  font-weight: 600;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbx-selected-meta {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px 10px;\n  color: var(--kbx-fg-3);\n  font-size: 12px;\n}\n\n/* ---------- 原文预览弹层 ---------- */\n\n.kbx-doc-preview {\n  min-width: 0;\n}\n\n.kbx-preview-body {\n  max-height: 60vh;\n  margin-top: 8px;\n  padding: 2px 2px 12px;\n  overflow-x: hidden;\n  overflow-y: auto;\n}\n\n.kbx-preview-body .kb-md {\n  max-width: 860px;\n  margin: 0 auto;\n}\n\n.kbx-preview-foot {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n}\n\n/* ---------- 窄屏 ---------- */\n\n@media (max-width: 900px) {\n  .kbx-split,\n  .kbx-notes .kbx-split {\n    grid-template-columns: minmax(0, 1fr);\n  }\n\n  .kbx-list {\n    max-height: none;\n  }\n\n  .kbx-reader-body {\n    max-height: none;\n  }\n\n  .kbx-line-grid {\n    grid-template-columns: minmax(0, 1fr);\n  }\n\n  .kbx-row-actions {\n    opacity: 1;\n  }\n\n  .kbx-form-row {\n    grid-template-columns: minmax(0, 1fr);\n  }\n\n  .kbx-page-jump {\n    margin-left: 0;\n  }\n\n  .kbx-doc-thead {\n    display: none;\n  }\n\n  .kbx-doc-row {\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n    gap: 6px 12px;\n    padding: 12px;\n  }\n\n  .kbx-doc-titlecell {\n    grid-column: 1 / -1;\n  }\n\n  .kbx-doc-cell {\n    overflow: visible;\n    white-space: normal;\n  }\n\n  .kbx-doc-cell::before {\n    content: attr(data-label) \"：\";\n    margin-right: 4px;\n    color: var(--kbx-fg-3);\n    font-size: 11.5px;\n  }\n\n  .kbx-doc-titlecell::before,\n  .kbx-doc-actions::before {\n    display: none;\n  }\n\n  .kbx-doc-actions {\n    justify-content: flex-start;\n  }\n}\n\n@media (max-width: 640px) {\n  .kbx-tool {\n    flex: 1 1 100%;\n  }\n\n  .kbx-tool-narrow {\n    flex: 1 1 calc(50% - 4px);\n  }\n\n  .kbx-toolbar .kbx-actions {\n    width: 100%;\n    justify-content: flex-end;\n  }\n\n  .kbx-search-form {\n    flex-wrap: wrap;\n  }\n\n  .kbx-search-form .kb-btn {\n    flex: 1 1 100%;\n  }\n\n  .kbx-upload-name {\n    width: 100%;\n  }\n\n  .kbx-append-date {\n    flex: 1 1 100%;\n  }\n\n  .kbx-reader-body {\n    padding: 12px 14px 20px;\n  }\n\n  .kbx-reader-head {\n    padding: 10px 12px;\n  }\n\n  .kbx-doc-row {\n    grid-template-columns: minmax(0, 1fr);\n  }\n\n  .kbx-doc-titlecell {\n    grid-column: auto;\n  }\n\n  .kbx-selected {\n    align-items: flex-start;\n  }\n\n  .kbx-preview-body {\n    max-height: none;\n  }\n\n  .kbx-preview-foot {\n    flex-wrap: wrap;\n  }\n}\n\n/* P2-06：列表窗口的「加载更多」条 —— 明说还剩多少条，不做静默截断 */\n.kbx-loadmore {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  gap: 10px;\n  padding: 10px 12px 14px;\n}\n\n/* 删除确认框里的「顺带重建总索引」开关：和说明文案分行，不挤成一行 */\n.kb-delete-option {\n  margin-top: 12px;\n  align-items: flex-start;\n}\n\n.kb-delete-option > div {\n  min-width: 0;\n  line-height: 1.6;\n}\n\n/* ---------- 待处理：阶段 2 搁置 / 待归档 ---------- */\n.kbx-pending {\n  padding: 0 2px 24px;\n}\n\n.kbx-pending-head {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 10px;\n  margin-bottom: 12px;\n}\n\n.kbx-pending-heading {\n  min-width: 0;\n  flex: 1 1 260px;\n}\n\n.kbx-pending-title {\n  margin: 0;\n  font-size: 15px;\n  font-weight: 600;\n  line-height: 1.4;\n  color: var(--kbx-fg);\n}\n\n.kbx-pending-sub {\n  margin: 2px 0 0;\n  color: var(--kbx-fg-2);\n  font-size: 12.5px;\n}\n\n.kbx-pending-headmeta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  font-size: 12px;\n}\n\n.kbx-pending-batch {\n  border: 1px solid var(--kbx-border);\n  border-radius: 10px;\n  padding: 10px 12px 4px;\n  margin-bottom: 12px;\n}\n\n.kbx-pending-batchhead {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  padding-bottom: 8px;\n  border-bottom: 1px solid var(--kbx-border);\n  margin-bottom: 8px;\n}\n\n.kbx-pending-batchtitle {\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--kbx-fg);\n}\n\n.kbx-pending-batchmeta {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  font-size: 12px;\n  color: var(--kbx-fg-2);\n}\n\n.kbx-pending-batchpill {\n  padding: 0 6px;\n  border: 1px solid var(--kbx-border-2);\n  border-radius: 999px;\n  font-size: 11.5px;\n  color: var(--kbx-fg-2);\n}\n\n.kbx-pending-batchid {\n  color: var(--kbx-fg-3);\n}\n\n.kbx-pending-loading {\n  padding: 6px 2px 10px;\n  font-size: 12.5px;\n}\n\n.kbx-pending-book {\n  border: 1px solid var(--kbx-border);\n  border-radius: 8px;\n  padding: 8px 10px;\n  margin: 0 0 8px;\n}\n\n.kbx-pending-book.is-archived {\n  border-style: dashed;\n}\n\n.kbx-pending-bookhead {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n}\n\n.kbx-pending-booktitle {\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--kbx-fg);\n  min-width: 0;\n  max-width: 100%;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbx-pending-bookid {\n  color: var(--kbx-fg-3);\n}\n\n.kbx-pending-park,\n.kbx-pending-blocking {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: baseline;\n  gap: 6px;\n  margin-top: 6px;\n  font-size: 12.5px;\n  color: var(--kbx-fg-2);\n}\n\n.kbx-pending-blocking {\n  align-items: center;\n  color: var(--kbx-danger);\n}\n\n.kbx-pending-parktext,\n.kbx-pending-blockingtext {\n  min-width: 0;\n  overflow-wrap: anywhere;\n}\n\n.kbx-pending-label {\n  flex: 0 0 auto;\n  font-size: 12px;\n  color: var(--kbx-fg-3);\n}\n\n.kbx-pending-bookactions {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 6px;\n  margin-top: 8px;\n}\n\n.kbx-pending-evidence,\n.kbx-pending-form {\n  margin-top: 8px;\n  padding: 8px 10px;\n  border: 1px solid var(--kbx-border-2);\n  border-radius: 8px;\n}\n\n.kbx-pending-evidencebar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  margin-bottom: 6px;\n}\n\n.kbx-pending-evidencehead {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  margin-bottom: 6px;\n  font-size: 12px;\n}\n\n.kbx-pending-evidencegroup {\n  margin-top: 6px;\n}\n\n.kbx-pending-grouptitle {\n  margin: 4px 0 2px;\n  font-size: 12px;\n  font-weight: 600;\n  color: var(--kbx-fg-2);\n}\n\n.kbx-pending-findings {\n  margin: 0;\n  padding-left: 18px;\n  font-size: 12.5px;\n}\n\n.kbx-pending-finding {\n  margin: 2px 0;\n}\n\n.kbx-pending-findingtitle {\n  font-weight: 600;\n}\n\n.kbx-pending-findingreason {\n  display: block;\n  font-size: 12px;\n  color: var(--kbx-fg-2);\n}\n\n.kbx-pending-allgood {\n  font-size: 12.5px;\n  color: var(--kbx-success);\n}\n\n.kbx-pending-formtitle {\n  margin-bottom: 2px;\n  font-size: 13px;\n  font-weight: 600;\n}\n\n.kbx-pending-hint {\n  margin: 0 0 8px;\n  font-size: 12px;\n  color: var(--kbx-fg-2);\n}\n\n.kbx-pending-checks {\n  margin: 8px 0;\n}\n\n.kbx-pending-override {\n  margin: 10px 0;\n  padding: 10px 12px;\n  border: 1px dashed var(--kbx-warn);\n  border-radius: 8px;\n}\n\n.kbx-pending-formerr {\n  margin: 8px 0;\n  color: var(--kbx-danger);\n  font-size: 12px;\n}\n\n.kbx-pending-check {\n  display: flex;\n  align-items: baseline;\n  gap: 6px;\n  min-width: 0;\n  font-size: 12.5px;\n}\n\n.kbx-pending-check input[type=\"checkbox\"] {\n  flex: 0 0 auto;\n  margin: 0;\n  accent-color: var(--kbx-brand);\n}\n\n.kbx-pending-check.is-disabled {\n  color: var(--kbx-fg-3);\n}\n\n.kbx-pending-checktext {\n  flex: 0 0 auto;\n  font-weight: 600;\n}\n\n.kbx-pending-checkreason {\n  min-width: 0;\n  font-size: 12px;\n  overflow-wrap: anywhere;\n}\n\n.kbx-pending-archivednote {\n  padding: 2px 2px 10px;\n  font-size: 12px;\n}\n\n.kbx-pending-history {\n  margin-top: 16px;\n  border: 1px solid var(--kbx-border);\n  border-radius: 10px;\n  overflow: hidden;\n}\n\n.kbx-pending-historyhead {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 8px;\n  width: 100%;\n  padding: 8px 12px;\n  border: 0;\n  border-bottom: 1px solid var(--kbx-border);\n  font: inherit;\n  font-size: 12.5px;\n  text-align: left;\n  color: var(--kbx-fg-2);\n  cursor: pointer;\n}\n\n.kbx-pending-historytitle {\n  font-weight: 600;\n  color: var(--kbx-fg);\n}\n\n.kbx-pending-historyrow {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 10px;\n  padding: 6px 12px;\n  border-bottom: 1px solid var(--kbx-border);\n  font-size: 12.5px;\n}\n\n.kbx-pending-historyrow:last-child {\n  border-bottom: 0;\n}\n\n/* 导航徽标：nav 在 .kb-shell 作用域里，只能用 --sh-* 变量；badge 只描边，不铺底色 */\n.kb-nav-badge {\n  flex: 0 0 auto;\n  min-width: 18px;\n  height: 18px;\n  padding: 0 5px;\n  border: 1px solid var(--sh-warn, #d97706);\n  border-radius: 999px;\n  color: var(--sh-warn, #d97706);\n  font-size: 11px;\n  font-weight: 600;\n  line-height: 16px;\n  text-align: center;\n  font-variant-numeric: tabular-nums;\n}\n\n/* ---- 40-shell.css ---- */\n/* 知识管家 · 面板外壳布局\n * 依赖 20-common.css 在 .kb-root 上定义的 --kb-* 变量；这里只做结构、间距与响应式。\n * 颜色一律经 var()（fallback 也走设计 token），深色模式由 DSH 变量自动切换。\n */\n\n.kb-shell {\n  --sh-fg: var(--kb-fg, var(--dsw-alias-label-primary, #1a1a1a));\n  --sh-fg2: var(--kb-fg-2, var(--dsw-alias-label-secondary, #4d4d4d));\n  --sh-fg3: var(--kb-fg-3, var(--dsw-alias-label-tertiary, #808080));\n  --sh-bg: var(--kb-bg, var(--dsw-alias-bg-base, #ffffff));\n  --sh-bg1: var(--kb-bg-1, var(--dsw-alias-bg-layer-1, #ffffff));\n  --sh-bg2: var(--kb-bg-2, var(--dsw-alias-bg-layer-2, #f5f5f5));\n  --sh-bg3: var(--kb-bg-3, var(--dsw-alias-bg-layer-3, #f0f0f0));\n  --sh-border: var(--kb-border, var(--dsw-alias-border-l1, #e6e6e6));\n  --sh-border2: var(--kb-border-2, var(--dsw-alias-border-l2, #d9d9d9));\n  --sh-brand: var(--kb-brand, var(--dsw-alias-brand-primary, #1476ff));\n  --sh-danger: var(--kb-danger, var(--dsw-alias-state-error-primary, #e02128));\n  --sh-success: var(--kb-success, var(--dsw-alias-state-success-primary, #0d9458));\n  --sh-warn: var(--kb-warn, var(--dsw-alias-state-warn-primary, #d97706));\n  --sh-hover: var(--kb-hover, var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04)));\n  --sh-mono: ui-monospace, SFMono-Regular, \"SF Mono\", Menlo, Consolas, monospace;\n  overflow: hidden;\n}\n\n/* ---------- 顶部条 ---------- */\n\n.kb-topbar {\n  position: sticky;\n  top: 0;\n  z-index: 20;\n  flex: 0 0 52px;\n  height: 52px;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 0 12px;\n  border-bottom: 1px solid var(--sh-border);\n  background: var(--sh-bg);\n}\n\n.kb-topbar-title {\n  font-size: 14px;\n  font-weight: 600;\n  color: var(--sh-fg);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  max-width: 180px;\n}\n\n.kb-topbar-spacer {\n  flex: 1 1 auto;\n  min-width: 8px;\n}\n\n/* 后台批量 OCR 的顶栏入口：一条细进度 + 百分比，点开回资料页。 */\n.kb-batchpill {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  height: 28px;\n  padding: 0 10px;\n  border: 1px solid var(--kb-border-2);\n  border-radius: 999px;\n  background: transparent;\n  color: var(--kb-fg);\n  font-size: 12px;\n  cursor: pointer;\n}\n\n.kb-batchpill:hover {\n  background: var(--kb-hover);\n}\n\n.kb-batchpill-label {\n  flex: 0 0 auto;\n  color: var(--kb-fg-2);\n}\n\n.kb-batchpill-track {\n  position: relative;\n  display: inline-block;\n  width: 64px;\n  height: 5px;\n  border-radius: 999px;\n  background: var(--kb-bg-3);\n  overflow: hidden;\n}\n\n.kb-batchpill-fill {\n  position: absolute;\n  inset: 0 auto 0 0;\n  height: 100%;\n  border-radius: 999px;\n  background: var(--kb-brand);\n  transition: width 0.4s ease;\n}\n\n.kb-batchpill-pct {\n  flex: 0 0 auto;\n  color: var(--kb-fg-2);\n  font-variant-numeric: tabular-nums;\n}\n\n@media (max-width: 900px) {\n  .kb-batchpill-track {\n    width: 40px;\n  }\n}\n\n.kb-topbar-field {\n  display: flex;\n  align-items: center;\n  min-width: 0;\n  flex: 0 1 auto;\n}\n\n.kb-topbar-field .kb-select {\n  width: auto;\n  min-width: 118px;\n  max-width: 176px;\n}\n\n.kb-topbar-field-coll .kb-select {\n  min-width: 136px;\n  max-width: 220px;\n}\n\n.kb-nav-toggle {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex: 0 0 auto;\n  width: 28px;\n  height: 28px;\n  padding: 0;\n  border: 0;\n  border-radius: 7px;\n  background: transparent;\n  color: var(--sh-fg2);\n  cursor: pointer;\n}\n\n.kb-nav-toggle:hover {\n  background: var(--sh-hover);\n  color: var(--sh-fg);\n}\n\n.kb-nav-toggle:focus-visible,\n.kb-search-trigger:focus-visible,\n.kb-nav-item:focus-visible,\n.kb-quick:focus-visible {\n  outline: 2px solid var(--sh-brand);\n  outline-offset: 1px;\n}\n\n.kb-search-trigger {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  flex: 0 0 auto;\n  height: 28px;\n  padding: 0 9px;\n  border: 1px solid var(--sh-border2);\n  border-radius: 7px;\n  background: var(--sh-bg1);\n  color: var(--sh-fg3);\n  font: inherit;\n  font-size: 12px;\n  cursor: pointer;\n}\n\n.kb-search-trigger:hover {\n  background: var(--sh-hover);\n  color: var(--sh-fg2);\n}\n\n.kb-kbd {\n  font-family: var(--sh-mono);\n  font-size: 10.5px;\n  line-height: 1.5;\n  padding: 0 4px;\n  border: 1px solid var(--sh-border2);\n  border-radius: 4px;\n  color: var(--sh-fg3);\n  background: var(--sh-bg2);\n}\n\n.kb-vh {\n  position: absolute;\n  width: 1px;\n  height: 1px;\n  padding: 0;\n  margin: -1px;\n  overflow: hidden;\n  clip: rect(0 0 0 0);\n  white-space: nowrap;\n  border: 0;\n}\n\n/* ---------- 主体 / 导航 ---------- */\n\n.kb-shell-body {\n  position: relative;\n  display: flex;\n  flex: 1 1 auto;\n  min-height: 0;\n}\n\n.kb-nav {\n  flex: 0 0 188px;\n  width: 188px;\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  padding: 8px 8px 10px;\n  border-right: 1px solid var(--sh-border);\n  background: var(--sh-bg);\n  overflow-y: auto;\n}\n\n.kb-nav-item {\n  display: flex;\n  align-items: center;\n  gap: 9px;\n  width: 100%;\n  height: 32px;\n  padding: 0 10px;\n  border: 0;\n  border-radius: var(--kb-radius-sm, 8px);\n  background: transparent;\n  color: var(--sh-fg2);\n  font: inherit;\n  font-size: 13px;\n  text-align: left;\n  cursor: pointer;\n}\n\n.kb-nav-item:hover {\n  background: var(--sh-hover);\n  color: var(--sh-fg);\n}\n\n.kb-nav-active {\n  background: var(--sh-hover);\n  color: var(--sh-brand);\n  font-weight: 600;\n}\n\n.kb-nav-label {\n  flex: 1 1 auto;\n  min-width: 0;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.kb-nav-foot {\n  margin-top: auto;\n  padding: 10px 10px 0;\n  border-top: 1px solid var(--sh-border);\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  font-size: 11.5px;\n  color: var(--sh-fg3);\n}\n\n.kb-nav-foot-text {\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.kb-nav-ver {\n  font-family: var(--sh-mono);\n  font-size: 10.5px;\n  opacity: 0.85;\n}\n\n.kb-content {\n  flex: 1 1 auto;\n  min-width: 0;\n  overflow-y: auto;\n  overflow-x: hidden;\n  background: var(--sh-bg);\n}\n\n.kb-content-inner {\n  max-width: 1040px;\n  margin: 0 auto;\n  padding: 20px 24px 40px;\n}\n\n/* ---------- 屏头 / 通用行 ---------- */\n\n.kb-screen {\n  display: flex;\n  flex-direction: column;\n  min-width: 0;\n}\n\n.kb-screen-head {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n  margin-bottom: 14px;\n}\n\n.kb-screen-title {\n  margin: 0;\n  font-size: 17px;\n  font-weight: 600;\n  line-height: 1.4;\n  color: var(--sh-fg);\n}\n\n.kb-screen-sub {\n  margin: 3px 0 0;\n  font-size: 12.5px;\n  color: var(--sh-fg3);\n}\n\n.kb-row {\n  display: flex;\n  align-items: center;\n  min-width: 0;\n}\n\n.kb-row-gap {\n  gap: 8px;\n}\n\n.kb-row-wrap {\n  flex-wrap: wrap;\n}\n\n.kb-row-between {\n  justify-content: space-between;\n}\n\n.kb-row-end {\n  justify-content: flex-end;\n}\n\n.kb-stack {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  min-width: 0;\n}\n\n.kb-muted {\n  margin: 6px 0;\n  font-size: 12.5px;\n  line-height: 1.65;\n  color: var(--sh-fg3);\n}\n\n.kb-inline-block {\n  display: inline-block;\n  margin-left: 6px;\n}\n\n.kb-mono {\n  font-family: var(--sh-mono);\n  font-size: 11.5px;\n  line-height: 1.6;\n  color: var(--sh-fg2);\n  word-break: break-all;\n}\n\n.kb-code {\n  font-family: var(--sh-mono);\n  font-size: 12px;\n  padding: 2px 6px;\n  border-radius: 6px;\n  background: var(--kb-inline-code, var(--sh-bg2));\n  color: var(--sh-fg2);\n  word-break: break-all;\n}\n\n/* ---------- 概览：统计 ---------- */\n\n.kb-stats {\n  display: grid;\n  grid-template-columns: repeat(4, minmax(0, 1fr));\n  gap: 12px;\n  margin-bottom: 16px;\n}\n\n.kb-stat {\n  min-width: 0;\n  padding: 12px 14px;\n  border: 1px solid var(--sh-border);\n  border-radius: var(--kb-radius, 12px);\n  background: var(--sh-bg1);\n}\n\n.kb-stat-label {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 12px;\n  color: var(--sh-fg3);\n}\n\n.kb-stat-num {\n  margin-top: 4px;\n  font-size: 22px;\n  font-weight: 600;\n  line-height: 1.3;\n  color: var(--sh-fg);\n  font-variant-numeric: tabular-nums;\n}\n\n.kb-stat-note {\n  margin-top: 2px;\n  font-size: 11.5px;\n  color: var(--sh-fg3);\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n/* ---------- 概览：collection 行 / 快捷卡片 ---------- */\n\n.kb-coll-row,\n.kb-store-row {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 12px 0;\n  border-top: 1px solid var(--sh-border);\n}\n\n.kb-coll-row:first-child,\n.kb-store-row:first-child {\n  padding-top: 0;\n  border-top: 0;\n}\n\n.kb-store-list {\n  display: flex;\n  flex-direction: column;\n}\n\n.kb-coll-main,\n.kb-store-main,\n.kb-index-main {\n  flex: 1 1 auto;\n  min-width: 0;\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.kb-coll-name,\n.kb-store-name {\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--sh-fg);\n  word-break: break-all;\n}\n\n.kb-coll-desc {\n  font-size: 12.5px;\n  line-height: 1.6;\n  color: var(--sh-fg2);\n}\n\n.kb-coll-meta {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px 12px;\n  font-size: 11.5px;\n  color: var(--sh-fg3);\n}\n\n.kb-quick-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 10px;\n}\n\n.kb-quick {\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n  padding: 12px 14px;\n  border: 1px solid var(--sh-border);\n  border-radius: 10px;\n  background: var(--sh-bg1);\n  color: var(--sh-fg);\n  font: inherit;\n  text-align: left;\n  cursor: pointer;\n}\n\n.kb-quick:hover {\n  background: var(--sh-hover);\n  border-color: var(--sh-border2);\n}\n\n.kb-quick-title {\n  font-size: 13px;\n  font-weight: 600;\n}\n\n.kb-quick-desc {\n  font-size: 11.5px;\n  line-height: 1.55;\n  color: var(--sh-fg3);\n}\n\n/* ---------- 设置：表单 / 校验结果 ---------- */\n\n.kb-subform {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  margin-top: 14px;\n  padding: 14px;\n  border: 1px dashed var(--sh-border2);\n  border-radius: 10px;\n  background: var(--sh-bg2);\n}\n\n.kb-subform-title {\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--sh-fg);\n}\n\n.kb-form-grid {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 12px;\n}\n\n.kb-form-actions {\n  display: flex;\n  flex-wrap: wrap;\n  justify-content: flex-end;\n  gap: 8px;\n}\n\n/* 路径输入 + 「选择目录…」按钮；选择框不可用时的提示挂在该行下方 */\n.kb-path-row {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n}\n\n.kb-path-row .kb-path-input {\n  flex: 1 1 auto;\n  min-width: 0;\n}\n\n.kb-path-row > .kb-btn {\n  flex: 0 0 auto;\n  white-space: nowrap;\n}\n\n.kb-pick-err {\n  margin-top: 6px;\n  font-size: 12px;\n  line-height: 1.6;\n  color: var(--sh-danger);\n}\n\n.kb-coll-list {\n  display: flex;\n  flex-direction: column;\n}\n\n.kb-inspect {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 12px;\n  border: 1px solid var(--sh-border);\n  border-radius: 10px;\n  background: var(--sh-bg1);\n}\n\n.kb-note {\n  padding: 10px 12px;\n  border: 1px solid var(--sh-border2);\n  border-radius: var(--kb-radius-sm, 8px);\n  background: var(--sh-bg2);\n  font-size: 12.5px;\n  line-height: 1.65;\n  color: var(--sh-fg2);\n}\n\n.kb-secret-row {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.kb-secret-row .kb-input {\n  flex: 1 1 auto;\n  width: auto;\n  min-width: 0;\n}\n\n.kb-test-result {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-top: 10px;\n  padding: 12px;\n  border: 1px solid var(--sh-border);\n  border-radius: 10px;\n  background: var(--sh-bg2);\n}\n\n.kb-model-block {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.kb-model-label {\n  font-size: 12px;\n  font-weight: 600;\n  color: var(--sh-fg3);\n}\n\n.kb-model-select {\n  flex: 1 1 240px;\n  min-width: 0;\n}\n\n/* 换模型后的「索引已过期」提示：左侧色条强调，不新造颜色 */\n.kb-note-warn {\n  border-color: var(--kb-warn, var(--dsw-alias-state-warn-primary, #d97706));\n  border-left-width: 3px;\n}\n\n/* 概览里的「任务进行中」提示条：跟警告条区分开，用品牌色左边线。 */\n.kb-run-note {\n  border-left: 3px solid var(--kb-brand, var(--dsw-alias-brand-primary, #1476ff));\n}\n\n.kb-run-note .kb-form-actions {\n  margin-top: 2px;\n}\n.kb-switch-row {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n  cursor: pointer;\n  user-select: none;\n}\n\n/* 概览的「还有资料库没有向量」提示：整块可点，键盘可达 */\n.kb-note-link {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n  width: 100%;\n  font-family: inherit;\n  font-size: 12.5px;\n  text-align: left;\n  cursor: pointer;\n}\n\n.kb-note-link:hover {\n  border-color: var(--sh-warn);\n}\n\n.kb-note-link-strong {\n  font-weight: 600;\n  color: var(--sh-warn);\n}\n\n/* ---------- 设置：索引维护 ---------- */\n\n.kb-index-list {\n  border: 1px solid var(--sh-border);\n  border-radius: 10px;\n  overflow: hidden;\n}\n\n.kb-index-row {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 10px 12px;\n  border-top: 1px solid var(--sh-border);\n}\n\n.kb-index-row:first-child {\n  border-top: 0;\n}\n\n.kb-index-actions {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  justify-content: flex-end;\n  gap: 8px;\n}\n\n/* 向量覆盖率：缺向量时用 warn 色提示（颜色只走变量） */\n.kb-vector-meta {\n  color: var(--sh-fg3);\n}\n\n.kb-vector-meta-warn {\n  color: var(--sh-warn);\n}\n\n.kb-job {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-top: 10px;\n  padding: 12px;\n  border: 1px solid var(--sh-border);\n  border-radius: 10px;\n  background: var(--sh-bg2);\n}\n\n.kb-job-state {\n  font-size: 12.5px;\n  font-weight: 600;\n  color: var(--sh-fg);\n}\n\n.kb-progress {\n  height: 6px;\n  border-radius: 999px;\n  background: var(--sh-bg3);\n  overflow: hidden;\n}\n\n.kb-progress-bar {\n  height: 100%;\n  min-width: 2px;\n  border-radius: 999px;\n  background: var(--sh-brand);\n  transition: width 0.25s ease;\n}\n\n.kb-progress-bar-err {\n  background: var(--sh-danger);\n}\n\n/* ---------- 搜索 ---------- */\n\n.kb-search-box {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.kb-search-icon {\n  display: inline-flex;\n  flex: 0 0 auto;\n  color: var(--sh-fg3);\n}\n\n.kb-search-input {\n  flex: 1 1 auto;\n  min-width: 0;\n  height: 34px;\n}\n\n.kb-search-result {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n  padding: 12px;\n  border: 1px solid var(--sh-border);\n  border-radius: 10px;\n  background: var(--sh-bg1);\n}\n\n.kb-result-title {\n  font-size: 13px;\n  font-weight: 600;\n  color: var(--sh-fg);\n  word-break: break-word;\n}\n\n.kb-snippet {\n  font-size: 12.5px;\n  line-height: 1.65;\n  color: var(--sh-fg2);\n  word-break: break-word;\n}\n\n/* ---------- 响应式 ---------- */\n\n/* 桌面：手动折叠为图标条 */\n@media (min-width: 900px) {\n  .kb-shell--collapsed .kb-nav {\n    flex-basis: 56px;\n    width: 56px;\n    padding: 8px 6px;\n  }\n\n  .kb-shell--collapsed .kb-nav-item {\n    justify-content: center;\n    padding: 0;\n  }\n\n  .kb-shell--collapsed .kb-nav-label,\n  .kb-shell--collapsed .kb-nav-foot-text {\n    display: none;\n  }\n}\n\n/* 窄屏：导航固定为图标条；kb-shell--drawer 时以抽屉形式覆盖展开 */\n@media (max-width: 899px) {\n  .kb-nav {\n    flex: 0 0 56px;\n    width: 56px;\n    padding: 8px 6px;\n  }\n\n  .kb-nav-item {\n    justify-content: center;\n    padding: 0;\n  }\n\n  .kb-nav-label {\n    display: none;\n  }\n\n  .kb-nav-foot {\n    display: none;\n  }\n\n  .kb-shell--drawer .kb-nav {\n    position: absolute;\n    top: 0;\n    bottom: 0;\n    left: 0;\n    z-index: 30;\n    width: 188px;\n    flex-basis: 188px;\n    padding: 8px;\n    border-right: 1px solid var(--sh-border);\n    background: var(--sh-bg1);\n    box-shadow: 6px 0 20px var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.18));\n    overflow-y: auto;\n  }\n\n  .kb-shell--drawer .kb-nav-item {\n    justify-content: flex-start;\n    padding: 0 10px;\n  }\n\n  .kb-shell--drawer .kb-nav-label {\n    display: inline;\n  }\n\n  .kb-shell--drawer .kb-nav-foot {\n    display: flex;\n  }\n\n  .kb-content-inner {\n    padding: 16px 14px 32px;\n  }\n\n  .kb-topbar-title {\n    max-width: 120px;\n  }\n}\n\n@media (max-width: 720px) {\n  .kb-stats {\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n  }\n\n  .kb-quick-grid,\n  .kb-form-grid {\n    grid-template-columns: minmax(0, 1fr);\n  }\n}\n\n/* 更窄：顶栏换行成两行 */\n@media (max-width: 640px) {\n  .kb-topbar {\n    flex-wrap: wrap;\n    flex-basis: auto;\n    height: auto;\n    min-height: 52px;\n    padding: 6px 10px;\n    row-gap: 6px;\n  }\n\n  .kb-topbar-title {\n    max-width: 100px;\n  }\n\n  .kb-topbar-field:not(.kb-topbar-field-coll) {\n    display: none;\n  }\n\n  .kb-topbar-field-coll .kb-select {\n    min-width: 108px;\n    max-width: 150px;\n  }\n\n  .kb-search-trigger-label,\n  .kb-kbd {\n    display: none;\n  }\n\n  .kb-search-trigger {\n    padding: 0 7px;\n  }\n\n  .kb-screen-title {\n    font-size: 16px;\n  }\n}\n\n/* ---------- Agent 集成 ---------- */\n.kb-agent-rows {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n.kb-agent-rows .kb-switch-row {\n  align-items: flex-start;\n  gap: 10px;\n}\n.kb-agent-label {\n  font-weight: 500;\n  color: var(--kb-fg);\n}\n.kb-agent-foot {\n  margin: 12px 0 0;\n  line-height: 1.6;\n}\n\n/* 资料库删除的就地确认条：不用系统对话框，也不整屏遮罩 */\n.kb-coll-confirm {\n  margin-top: 8px;\n  padding: 10px 12px;\n  border: 1px solid var(--kb-danger-border, var(--dsw-alias-state-error-primary, #d93026));\n  border-radius: var(--kb-radius-sm, 8px);\n  background: var(--kb-danger-bg, rgba(217, 48, 38, 0.06));\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  font-size: 12.5px;\n  line-height: 1.5;\n  color: var(--kb-fg, var(--dsw-alias-label-primary, #1f2328));\n}\n\n/* ---- 45-reader.css ---- */\n/* 知识管家 · 内嵌阅读器（P12）\n * 颜色一律走 .kb-root 提供的 --kb-* / 宿主 --dsw-alias-*，只有 PDF 纸面用 #fff；\n * 类名前缀 kbr-，避免和外壳、30-data 的样式互串。\n */\n\n/* ---------- 遮罩与面板 ---------- */\n.kbr-overlay {\n  position: fixed;\n  inset: 0;\n  z-index: 2147483000;\n  display: flex;\n  flex-direction: row;\n  align-items: center;\n  justify-content: center;\n  padding: 24px;\n  background: var(--dsw-alias-bg-mask-1, rgba(0, 0, 0, 0.45));\n}\n\n.kbr-panel {\n  display: flex;\n  flex-direction: column;\n  width: 100%;\n  max-width: 1180px;\n  height: 100%;\n  max-height: 92vh;\n  min-height: 0;\n  overflow: hidden;\n  background: var(--kb-bg-1);\n  color: var(--kb-fg);\n  border: 1px solid var(--kb-border);\n  border-radius: var(--kb-radius);\n  box-shadow: 0 18px 60px rgba(0, 0, 0, 0.24);\n}\n\n/* ---------- 顶部工具条 ---------- */\n.kbr-bar {\n  flex: none;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  flex-wrap: wrap;\n  padding: 8px 12px;\n  border-bottom: 1px solid var(--kb-border);\n  background: var(--kb-bg-1);\n}\n\n.kbr-bar-title {\n  flex: 1 1 320px;\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  min-width: 0;\n  color: var(--kb-fg-2);\n}\n\n.kbr-bar-name {\n  max-width: 46vw;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  color: var(--kb-fg);\n  font-size: 13px;\n  font-weight: 600;\n}\n\n.kbr-bar-page {\n  flex: none;\n  padding: 1px 8px;\n  border: 1px solid var(--kb-border);\n  border-radius: 999px;\n  background: var(--kb-bg-2);\n  color: var(--kb-fg-2);\n  font-size: 12px;\n  font-variant-numeric: tabular-nums;\n}\n\n.kbr-bar-tools {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 6px;\n  flex-wrap: wrap;\n}\n\n/* ---------- 页码输入 ---------- */\n.kbr-page-jump {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  color: var(--kb-fg-3);\n  font-size: 12px;\n  white-space: nowrap;\n}\n\n.kbr-page-jump > .kbr-page-input.kb-input {\n  width: 56px;\n  height: 24px;\n  padding: 0 4px;\n  text-align: center;\n  font-size: 12px;\n  font-variant-numeric: tabular-nums;\n}\n\n.kbr-total {\n  font-variant-numeric: tabular-nums;\n}\n\n/* ---------- 阅读模式切换 ---------- */\n.kbr-seg {\n  flex: none;\n  display: inline-flex;\n  overflow: hidden;\n  border: 1px solid var(--kb-border-2);\n  border-radius: var(--kb-radius-sm);\n  background: var(--kb-bg-2);\n}\n\n.kbr-seg-btn {\n  height: 24px;\n  padding: 0 9px;\n  border: 0;\n  background: transparent;\n  color: var(--kb-fg-2);\n  font-family: inherit;\n  font-size: 12px;\n  cursor: pointer;\n}\n\n.kbr-seg-btn:hover {\n  background: var(--kb-hover);\n  color: var(--kb-fg);\n}\n\n.kbr-seg-on,\n.kbr-seg-on:hover {\n  background: var(--kb-brand);\n  color: var(--dsw-alias-label-primary-foreground, #ffffff);\n}\n\n.kbr-close {\n  flex: none;\n}\n\n/* ---------- 标签栏 ---------- */\n.kbr-tabs {\n  flex: none;\n  display: flex;\n  align-items: flex-end;\n  gap: 2px;\n  padding: 6px 8px 0;\n  overflow-x: auto;\n  overflow-y: hidden;\n  background: var(--kb-bg-2);\n  border-bottom: 1px solid var(--kb-border);\n  scrollbar-width: thin;\n}\n\n.kbr-tab {\n  position: relative;\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  max-width: 230px;\n  padding: 5px 6px 5px 10px;\n  border: 1px solid transparent;\n  border-bottom: 0;\n  border-radius: 8px 8px 0 0;\n  background: transparent;\n  color: var(--kb-fg-2);\n  font-size: 12px;\n  cursor: pointer;\n  user-select: none;\n}\n\n.kbr-tab:hover {\n  background: var(--kb-hover);\n  color: var(--kb-fg);\n}\n\n.kbr-tab-active {\n  background: var(--kb-bg-1);\n  border-color: var(--kb-border);\n  color: var(--kb-fg);\n}\n\n.kbr-tab-active::after {\n  content: '';\n  position: absolute;\n  top: -1px;\n  left: 8px;\n  right: 8px;\n  height: 2px;\n  border-radius: 2px;\n  background: var(--kb-brand);\n}\n\n.kbr-tab-title {\n  max-width: 160px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.kbr-tab-chip {\n  flex: none;\n  padding: 0 4px;\n  border-radius: 4px;\n  background: var(--kb-bg-3);\n  color: var(--kb-fg-3);\n  font-size: 10px;\n  line-height: 16px;\n}\n\n.kbr-tab-close {\n  flex: none;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 18px;\n  height: 18px;\n  padding: 0;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  color: var(--kb-fg-3);\n  cursor: pointer;\n}\n\n.kbr-tab-close:hover {\n  background: var(--kb-hover);\n  color: var(--kb-fg);\n}\n\n/* ---------- 阅读区 ---------- */\n.kbr-view {\n  position: relative;\n  flex: 1 1 auto;\n  min-height: 0;\n  background: var(--kb-bg-3);\n}\n\n.kbr-view-pdf {\n  display: flex;\n}\n\n.kbr-frame {\n  display: block;\n  width: 100%;\n  height: 100%;\n  border: 0;\n  background: #fff;\n}\n\n.kbr-view-page {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  overflow: auto;\n  padding: 16px;\n}\n\n.kbr-page-img {\n  display: block;\n  max-width: 100%;\n  height: auto;\n  border: 1px solid var(--kb-border);\n  border-radius: 2px;\n  background: #fff;\n  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);\n}\n\n.kbr-page-wrap {\n  position: relative;\n  display: inline-block;\n  max-width: 100%;\n}\n\n.kbr-anno-layer {\n  position: absolute;\n  inset: 0;\n  pointer-events: none;\n}\n\n.kbr-anno {\n  position: absolute;\n  display: block;\n  border: 1px solid rgba(236, 111, 26, 0.62);\n  background: rgba(236, 111, 26, 0.08);\n  border-radius: 2px;\n  box-sizing: border-box;\n}\n\n.kbr-anno-header,\n.kbr-anno-footer {\n  border-color: rgba(64, 128, 255, 0.5);\n  background: rgba(64, 128, 255, 0.07);\n}\n\n.kbr-anno-caption {\n  border-color: rgba(24, 160, 88, 0.55);\n  background: rgba(24, 160, 88, 0.07);\n}\n\n.kbr-anno-score {\n  border-color: rgba(215, 55, 95, 0.58);\n  background: rgba(215, 55, 95, 0.06);\n}\n\n/* ---------- 加载与失败 ---------- */\n.kbr-loading {\n  position: absolute;\n  inset: 0;\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  padding: 24px;\n  background: var(--kb-bg-2);\n  color: var(--kb-fg-2);\n  text-align: center;\n}\n\n.kbr-loading-hint {\n  font-size: 12px;\n  color: var(--kb-fg-3);\n}\n\n.kbr-fail {\n  max-width: 440px;\n  margin: auto;\n  padding: 20px;\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 10px;\n  color: var(--kb-fg-2);\n  text-align: center;\n}\n\n.kbr-fail-text {\n  line-height: 1.7;\n}\n\n/* ---------- 焦点与窄屏 ---------- */\n.kbr-tab:focus-visible,\n.kbr-tab-close:focus-visible,\n.kbr-seg-btn:focus-visible {\n  outline: 2px solid var(--kb-brand);\n  outline-offset: -2px;\n}\n\n@media (max-width: 900px) {\n  .kbr-bar-name {\n    max-width: 30vw;\n  }\n}\n\n@media (max-width: 720px) {\n  .kbr-overlay {\n    padding: 0;\n  }\n\n  .kbr-panel {\n    height: 100%;\n    max-height: none;\n    border: 0;\n    border-radius: 0;\n    box-shadow: none;\n  }\n\n  .kbr-bar {\n    gap: 6px;\n    padding: 6px 8px;\n  }\n\n  .kbr-bar-title {\n    flex-basis: 100%;\n  }\n\n  .kbr-bar-name {\n    max-width: 62vw;\n  }\n\n  .kbr-bar-tools {\n    width: 100%;\n    justify-content: flex-start;\n  }\n}\n\n@media (max-width: 640px) {\n  .kbr-bar-page {\n    display: none;\n  }\n\n  .kbr-nav-btn,\n  .kbr-skim-btn {\n    padding: 0 6px;\n  }\n\n  /* 只留图标，给页码输入和省空间让位 */\n  .kbr-nav-btn > span:last-child,\n  .kbr-skim-btn > span:last-child {\n    display: none;\n  }\n\n  .kbr-tab-title {\n    max-width: 110px;\n  }\n\n  .kbr-view-page {\n    padding: 8px;\n  }\n}\n\n/* ---- 46-agent.css ---- */\n/* 知识管家 · 对话页集成（P16-UI）\n * 三个面的样式都在 .kb-root 之内，因此 --kb-* 变量可用；\n * 尺寸都按「一行 / 一条」控制，避免挤压输入框与消息流。 */\n\n/* ---------- 面 A：输入框上方的一行状态条 ----------\n * 版式参照 dsh-bottom-info-bar：占对话内容宽度、居中、小字号、次要色、\n * `·` 分隔、数字加粗；常态一行，窄屏逐级收起次要字段（lg → md → sm），\n * 只在按钮区保留图标。刻意不加边框/底色，避免与底部插件叠成两层卡片。 */\n.kba-bar {\n  /* .kb-root 默认是「整屏面板」：这里必须抹平，否则会在输入框上方刷一块底色 */\n  display: block;\n  height: auto;\n  min-height: 0;\n  background: transparent;\n  width: var(--dsh-chat-content-width, 100%);\n  max-width: 100%;\n  margin: 0 auto;\n  padding: 0;\n  font-size: var(--dsh-content-font-size-secondary, 12px);\n  line-height: 18px;\n  color: var(--kb-fg-3);\n  font-variant-numeric: tabular-nums;\n  user-select: none;\n  -webkit-user-select: none;\n}\n.kba-bar-inner {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  flex-wrap: wrap;\n  column-gap: 8px;\n  row-gap: 2px;\n  min-width: 0;\n  padding: 4px 2px 2px;\n}\n.kba-bar-lead {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  flex: 0 0 auto;\n  height: 20px;\n  margin-left: 0;\n  padding: 0 4px 0 2px;\n  border: 0;\n  border-radius: 6px;\n  background: none;\n  color: var(--kb-fg-2);\n  font: inherit;\n  cursor: pointer;\n}\n.kba-bar-lead:hover {\n  background: var(--kb-hover);\n  color: var(--kb-fg);\n}\n.kba-bar-name {\n  font-weight: 600;\n}\n.kba-bar-dot {\n  display: inline-flex;\n  align-items: center;\n}\n.kba-bar-body {\n  display: inline-flex;\n  align-items: center;\n  /* 整行居中：body 不抢占剩余宽度，三组按内容宽度并排后整体居中 */\n  flex: 0 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  white-space: nowrap;\n}\n.kba-bar-chip {\n  padding: 0 6px;\n  border-radius: 999px;\n  border: 1px solid var(--kb-border);\n  background: var(--kb-bg-2);\n  color: var(--kb-fg-2);\n  max-width: 150px;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  flex: 0 0 auto;\n}\n\n/* 资料库选择：状态条里的一枚「小下拉」，保留 chip 的外观，\n * 但把原生 select 的箭头/内边距压到和旁边文字一样高。 */\n.kba-scope {\n  height: 20px;\n  max-width: 180px;\n  padding: 0 18px 0 8px;\n  border: 1px solid var(--kb-border);\n  border-radius: 999px;\n  background-color: var(--kb-bg-2);\n  color: var(--kb-fg-2);\n  font: inherit;\n  font-size: inherit;\n  line-height: 18px;\n  cursor: pointer;\n  flex: 0 0 auto;\n  appearance: none;\n  -webkit-appearance: none;\n  /* 自绘箭头：不要依赖 --kb-bg-2 做底色，选中项菜单由系统画 */\n  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%),\n    linear-gradient(135deg, currentColor 50%, transparent 50%);\n  background-position: right 8px center, right 5px center;\n  background-size: 4px 4px, 4px 4px;\n  background-repeat: no-repeat;\n  text-overflow: ellipsis;\n}\n.kba-scope:hover {\n  color: var(--kb-fg);\n  border-color: var(--kb-border-2);\n}\n.kba-scope:disabled {\n  opacity: 0.55;\n  cursor: default;\n}\n.kba-bar-chip[data-empty='true'] {\n  color: var(--kb-fg-3);\n}\n.kba-bar-meta {\n  white-space: nowrap;\n  flex: 0 0 auto;\n}\n.kba-bar-meta::before {\n  /* 分隔符跟着字段一起隐藏：窄屏收起某段时不会留下悬空的 `·` */\n  content: '·';\n  margin: 0 6px;\n  opacity: 0.7;\n}\n.kba-bar-meta b {\n  color: var(--kb-fg-2);\n  font-weight: 600;\n}\n.kba-bar-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  flex: 0 0 auto;\n  /* 居中版式下不再把按钮推到最右侧，只留一点比 column-gap 更大的间隔 */\n  margin-left: 6px;\n}\n.kba-bar-act {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 20px;\n  padding: 0 6px;\n  border: 1px solid transparent;\n  border-radius: 6px;\n  background: none;\n  color: var(--kb-fg-3);\n  font: inherit;\n  cursor: pointer;\n}\n.kba-bar-act:hover {\n  border-color: var(--kb-border);\n  background: var(--kb-bg-1);\n  color: var(--kb-fg);\n}\n.kba-bar-act-label {\n  display: inline;\n}\n@media (max-width: 1080px) {\n  .kba-bar-hide-lg {\n    display: none;\n  }\n}\n@media (max-width: 860px) {\n  .kba-bar-hide-md {\n    display: none;\n  }\n}\n@media (max-width: 680px) {\n  .kba-bar-act-label {\n    display: none;\n  }\n  .kba-bar-act {\n    padding: 0 4px;\n  }\n}\n@media (max-width: 560px) {\n  .kba-bar-hide-sm {\n    display: none;\n  }\n}\n\n/* ---------- 面 B：每条回答后的按钮 ---------- */\n.kba-msg-action {\n  display: inline-flex;\n  align-items: center;\n}\n.kba-msg-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 24px;\n  padding: 0 8px;\n  border-radius: 8px;\n  border: 1px solid transparent;\n  background: none;\n  color: var(--kb-fg-3);\n  font-size: 12px;\n  line-height: 1;\n  cursor: pointer;\n}\n.kba-msg-btn:hover {\n  border-color: var(--kb-border);\n  background: var(--kb-bg-2);\n  color: var(--kb-fg);\n}\n.kba-msg-btn.is-saved {\n  color: var(--kb-success);\n}\n\n/* ---------- 面 C：turn 尾提示条 ---------- */\n.kba-turn {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin: 6px 0 2px;\n  padding: 6px 10px;\n  border: 1px solid var(--kb-border);\n  border-left: 3px solid var(--kb-brand);\n  border-radius: 10px;\n  background: var(--kb-bg-1);\n  font-size: 12px;\n  color: var(--kb-fg-2);\n}\n.kba-turn-text {\n  flex: 1 1 auto;\n  min-width: 0;\n}\n\n/* ---------- 存笔记弹窗 ---------- */\n.kba-form {\n  display: flex;\n  flex-direction: column;\n  gap: 12px;\n}\n.kba-form-row {\n  display: grid;\n  grid-template-columns: 1fr 1fr;\n  gap: 12px;\n}\n/* 底栏：「改用原文」靠左，「取消 / 保存笔记」靠右。 */\n.kba-foot-spacer {\n  flex: 1 1 auto;\n}\n@media (max-width: 560px) {\n  .kba-form-row {\n    grid-template-columns: 1fr;\n  }\n}\n\n/* ---------- Dock 右侧：搜索 / PDF 跳转 / 存成笔记 ---------- */\n.kba-bar-act.is-active,\n.kba-bar-act[aria-expanded='true'] {\n  border-color: var(--kb-border);\n  background: var(--kb-bg-2);\n  color: var(--kb-fg);\n}\n.kba-jump-btn .kba-jump-n {\n  font-variant-numeric: tabular-nums;\n  font-weight: 600;\n  color: var(--kb-brand);\n}\n/* 0 条时仍然是可点的按钮（用来打开浮层看空态），只是弱化。 */\n.kba-jump-btn.is-empty {\n  opacity: 0.6;\n}\n.kba-jump-btn.is-empty .kba-jump-n {\n  color: var(--kb-fg-3);\n}\n\n/* ---------- 内联搜索（§3.2） ---------- */\n.kba-inline-search {\n  position: fixed;\n  z-index: 80;\n  display: flex;\n  flex-direction: column;\n  max-height: 60vh;\n  border: 1px solid var(--kb-border);\n  border-radius: 12px;\n  background: var(--kb-bg-1);\n  overflow: hidden;\n}\n.kba-search-head {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 8px 10px;\n  border-bottom: 1px solid var(--kb-border);\n  color: var(--kb-fg-3);\n}\n.kba-search-input {\n  flex: 1 1 auto;\n  min-width: 0;\n  height: 26px;\n  padding: 0;\n  border: none;\n  outline: none;\n  background: transparent;\n  color: var(--kb-fg);\n  font: inherit;\n  font-size: 13px;\n}\n.kba-search-close {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 22px;\n  height: 22px;\n  padding: 0;\n  border: 1px solid transparent;\n  border-radius: 6px;\n  background: none;\n  color: var(--kb-fg-3);\n  cursor: pointer;\n}\n.kba-search-close:hover {\n  border-color: var(--kb-border);\n  background: var(--kb-bg-2);\n  color: var(--kb-fg);\n}\n.kba-search-body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: auto;\n}\n.kba-search-list {\n  display: flex;\n  flex-direction: column;\n  padding: 4px;\n}\n.kba-search-hit {\n  display: flex;\n  flex-direction: column;\n  gap: 3px;\n  padding: 7px 8px;\n  border: none;\n  border-radius: 8px;\n  background: none;\n  color: var(--kb-fg-2);\n  font: inherit;\n  text-align: left;\n  cursor: pointer;\n}\n.kba-search-hit.is-active,\n.kba-search-hit:hover {\n  background: var(--kb-hover);\n  color: var(--kb-fg);\n}\n.kba-search-hit-top {\n  display: flex;\n  align-items: baseline;\n  gap: 8px;\n  min-width: 0;\n}\n.kba-search-hit .kba-cite {\n  flex: none;\n  font-family: var(--kb-mono, monospace);\n  font-size: 11px;\n  color: var(--kb-fg-3);\n}\n.kba-search-hit-title {\n  flex: 0 1 auto;\n  min-width: 0;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  font-weight: 600;\n  font-size: 12.5px;\n}\n.kba-search-hit-page {\n  flex: none;\n  font-size: 11px;\n  color: var(--kb-fg-3);\n}\n.kba-search-hit-heading,\n.kba-search-hit-snippet {\n  overflow: hidden;\n  display: -webkit-box;\n  -webkit-box-orient: vertical;\n  -webkit-line-clamp: 2;\n  font-size: 12px;\n  line-height: 1.5;\n  color: var(--kb-fg-2);\n}\n.kba-search-hit-snippet {\n  color: var(--kb-fg-3);\n}\n.kba-search-hit-col {\n  font-size: 11px;\n  color: var(--kb-fg-3);\n}\n.kba-search-state {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 18px 12px;\n  font-size: 12px;\n  color: var(--kb-fg-3);\n}\n.kba-search-state.is-empty,\n.kba-search-state.is-error {\n  align-items: flex-start;\n}\n.kba-search-state.is-error {\n  color: var(--kb-fg-2);\n}\n.kba-search-degraded {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  padding: 6px 10px;\n  border-top: 1px solid var(--kb-border);\n  font-size: 11px;\n  color: var(--kb-fg-3);\n}\n.kba-search-foot {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 6px 10px;\n  border-top: 1px solid var(--kb-border);\n  font-size: 11px;\n  color: var(--kb-fg-3);\n}\n\n/* ---------- 跳转浮层（§3.3） ---------- */\n.kba-jump-pop {\n  position: fixed;\n  z-index: 79;\n  display: flex;\n  flex-direction: column;\n  max-height: 50vh;\n  border: 1px solid var(--kb-border);\n  border-radius: 12px;\n  background: var(--kb-bg-1);\n  overflow: hidden;\n}\n.kba-pop-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 10px 12px;\n  border-bottom: 1px solid var(--kb-border);\n}\n.kba-pop-title {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 12.5px;\n  font-weight: 600;\n  color: var(--kb-fg);\n}\n.kba-pop-switch {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 11px;\n  color: var(--kb-fg-3);\n}\n.kba-pop-body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: auto;\n}\n.kba-pop-state {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 20px 12px;\n  font-size: 12px;\n  color: var(--kb-fg-3);\n}\n.kba-pop-off {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  padding: 16px 12px;\n  font-size: 12px;\n  color: var(--kb-fg-2);\n}\n.kba-pop-off-text {\n  flex: 1 1 auto;\n  min-width: 0;\n}\n.kba-pop-groups {\n  display: flex;\n  flex-direction: column;\n  padding: 4px;\n}\n.kba-pop-group-head {\n  padding: 8px 8px 4px;\n  font-size: 11px;\n  font-weight: 600;\n  color: var(--kb-fg-3);\n}\n.kba-pop-foot {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  padding: 6px 8px;\n  border-top: 1px solid var(--kb-border);\n}\n\n/* ---------- 跳转行（浮层 / 轮末行共用） ---------- */\n.kba-jump-row {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  width: 100%;\n  padding: 7px 8px;\n  border: none;\n  border-radius: 8px;\n  background: none;\n  color: var(--kb-fg-2);\n  font: inherit;\n  font-size: 12px;\n  text-align: left;\n  cursor: pointer;\n}\n.kba-jump-row:hover {\n  background: var(--kb-hover);\n  color: var(--kb-fg);\n}\n.kba-jump-row.is-compact {\n  display: inline-flex;\n  flex-direction: row;\n  align-items: baseline;\n  gap: 8px;\n  width: auto;\n  padding: 1px 4px;\n  border-radius: 6px;\n}\n.kba-jump-row-top {\n  display: flex;\n  align-items: baseline;\n  gap: 8px;\n  min-width: 0;\n}\n.kba-jump-row-title {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n  max-width: 14em;\n  color: var(--kb-fg-3);\n}\n.kba-jump-row-page {\n  flex: none;\n  font-variant-numeric: tabular-nums;\n}\n.kba-jump-row-quote {\n  overflow: hidden;\n  display: -webkit-box;\n  -webkit-box-orient: vertical;\n  -webkit-line-clamp: 2;\n  font-size: 11px;\n  line-height: 1.5;\n  color: var(--kb-fg-3);\n}\n\n/* ---------- 轮末建议回看行（§3.4） ---------- */\n.kba-jumps {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: baseline;\n  gap: 4px 6px;\n  margin: 6px 0 2px;\n  padding: 6px 10px;\n  border: 1px solid var(--kb-border);\n  border-left: 3px solid var(--kb-brand);\n  border-radius: 10px;\n  background: var(--kb-bg-1);\n  font-size: 12px;\n  color: var(--kb-fg-2);\n}\n.kba-jumps-title {\n  font-weight: 600;\n  color: var(--kb-fg-2);\n}\n.kba-jumps-list {\n  display: inline-flex;\n  flex-wrap: wrap;\n  align-items: baseline;\n  gap: 2px 4px;\n  min-width: 0;\n}\n.kba-jumps-more {\n  padding: 1px 6px;\n  border: 1px solid var(--kb-border);\n  border-radius: 6px;\n  background: none;\n  color: var(--kb-fg-3);\n  font: inherit;\n  font-size: 11px;\n  cursor: pointer;\n}\n.kba-jumps-more:hover {\n  background: var(--kb-bg-2);\n  color: var(--kb-fg);\n}\n\n/* 窄屏：内联搜索和跳转浮层都落成底部抽屉（§3.6）。 */\n@media (max-width: 680px) {\n  .kba-inline-search,\n  .kba-jump-pop {\n    left: 8px !important;\n    right: 8px !important;\n    bottom: 8px !important;\n    width: auto !important;\n    transform: none !important;\n    max-height: 62vh;\n  }\n}\n\n/* ---- 47-learning.css ---- */\n/* 知识管家 · 独立学习脉络图。颜色只取现有 KB / DSH 主题变量。 */\n.kb-learning {\n  --kb-learning-fg: var(--kb-fg, var(--dsw-alias-label-primary, #1a1a1a));\n  --kb-learning-fg-2: var(--kb-fg-2, var(--dsw-alias-label-secondary, #4d4d4d));\n  --kb-learning-fg-3: var(--kb-fg-3, var(--dsw-alias-label-tertiary, #808080));\n  --kb-learning-bg: var(--kb-bg-1, var(--dsw-alias-bg-layer-1, #ffffff));\n  --kb-learning-bg-2: var(--kb-bg-2, var(--dsw-alias-bg-layer-2, #f5f5f5));\n  --kb-learning-border: var(--kb-border, var(--dsw-alias-border-l1, #e6e6e6));\n  --kb-learning-border-2: var(--kb-border-2, var(--dsw-alias-border-l2, #d9d9d9));\n  --kb-learning-brand: var(--kb-brand, var(--dsw-alias-brand-primary, #1476ff));\n  --kb-learning-success: var(--kb-success, var(--dsw-alias-state-success-primary, #0d9458));\n  --kb-learning-warning: var(--kb-warn, var(--dsw-alias-state-warn-primary, #ff7500));\n  --kb-learning-danger: var(--kb-danger, var(--dsw-alias-state-error-primary, #e02128));\n  --kb-learning-hover: var(--kb-hover, var(--dsw-alias-interactive-bg-hover, rgba(0, 0, 0, 0.04)));\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  width: 100%;\n  min-width: 0;\n  color: var(--kb-learning-fg);\n  font-size: 13px;\n  line-height: 1.55;\n}\n.kb-learning,\n.kb-learning *,\n.kb-learning *::before,\n.kb-learning *::after {\n  box-sizing: border-box;\n}\n.kb-learning h2,\n.kb-learning h3,\n.kb-learning p {\n  margin: 0;\n}\n.kb-learning h2 {\n  font-size: 16px;\n  line-height: 1.4;\n}\n.kb-learning h3 {\n  font-size: 13px;\n  line-height: 1.45;\n}\n.kb-learning button {\n  font: inherit;\n}\n.kb-learning-header {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n}\n.kb-learning-heading {\n  min-width: 0;\n}\n.kb-learning-heading p {\n  margin-top: 4px;\n  color: var(--kb-learning-fg-2);\n}\n.kb-learning-expand {\n  flex: none;\n  min-height: 32px;\n}\n.kb-learning-legend {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 8px 16px;\n  color: var(--kb-learning-fg-2);\n  font-size: 12px;\n}\n.kb-learning-legend-statuses,\n.kb-learning-legend-relations {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 7px;\n}\n.kb-learning-badge {\n  display: inline-flex;\n  align-items: center;\n  flex: none;\n  min-height: 22px;\n  padding: 1px 7px;\n  border: 1px solid var(--kb-learning-border-2);\n  border-radius: 999px;\n  color: var(--kb-learning-fg-2);\n  background: var(--kb-learning-bg);\n  font-size: 11px;\n  line-height: 1.3;\n  white-space: nowrap;\n}\n.kb-learning-status-learning .kb-learning-badge,\n.kb-learning-badge.kb-learning-status-learning {\n  color: var(--kb-learning-brand);\n  border-color: var(--kb-learning-brand);\n}\n.kb-learning-status-review .kb-learning-badge,\n.kb-learning-badge.kb-learning-status-review {\n  color: var(--kb-learning-warning);\n  border-color: var(--kb-learning-warning);\n}\n.kb-learning-status-mastered .kb-learning-badge,\n.kb-learning-badge.kb-learning-status-mastered {\n  color: var(--kb-learning-success);\n  border-color: var(--kb-learning-success);\n}\n.kb-learning-line-sample {\n  display: inline-block;\n  width: 28px;\n  border-top: 2px solid var(--kb-learning-border-2);\n}\n.kb-learning-line-derived {\n  border-top-style: dashed;\n}\n.kb-learning-fold-note {\n  padding: 7px 10px;\n  border-left: 3px solid var(--kb-learning-brand);\n  color: var(--kb-learning-fg-2);\n  background: var(--kb-learning-bg-2);\n}\n.kb-learning-stage {\n  position: relative;\n  width: 100%;\n  height: 620px;\n  min-height: 480px;\n  overflow: hidden;\n  border: 1px solid var(--kb-learning-border);\n  border-radius: var(--kb-radius, 12px);\n  background: var(--kb-learning-bg);\n}\n.kb-learning-edges {\n  position: absolute;\n  inset: 0;\n  z-index: 0;\n  width: 100%;\n  height: 100%;\n  pointer-events: none;\n}\n.kb-learning-edge {\n  stroke: var(--kb-learning-border-2);\n  stroke-width: 1.5;\n}\n.kb-learning-edge-derived {\n  stroke-dasharray: 8 6;\n}\n.kb-learning-edge-selected {\n  stroke: var(--kb-learning-brand);\n  stroke-width: 2.5;\n}\n.kb-learning-edge-label {\n  position: absolute;\n  z-index: 1;\n  max-width: 150px;\n  padding: 2px 6px;\n  transform: translate(-50%, -50%);\n  border: 1px solid var(--kb-learning-border);\n  border-radius: 5px;\n  color: var(--kb-learning-fg-2);\n  background: var(--kb-learning-bg);\n  font-size: 11px;\n  line-height: 1.35;\n  text-align: center;\n  pointer-events: none;\n}\n.kb-learning-pattern,\n.kb-learning-node {\n  position: absolute;\n  z-index: 2;\n  transform: translate(-50%, -50%);\n  border: 1px solid var(--kb-learning-border-2);\n  color: var(--kb-learning-fg);\n  background: var(--kb-learning-bg);\n  text-align: left;\n}\n.kb-learning-pattern {\n  left: 50%;\n  top: 50%;\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  width: 238px;\n  min-height: 132px;\n  padding: 16px;\n  border: 2px solid var(--kb-learning-brand);\n  border-radius: var(--kb-radius, 12px);\n}\n.kb-learning-pattern-kind {\n  color: var(--kb-learning-brand);\n  font-family: var(--kb-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);\n  font-size: 11px;\n}\n.kb-learning-pattern-description,\n.kb-learning-pattern-meta {\n  color: var(--kb-learning-fg-2);\n  font-size: 12px;\n  overflow-wrap: anywhere;\n}\n.kb-learning-pattern-meta {\n  color: var(--kb-learning-fg-3);\n}\n.kb-learning-node {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  width: 196px;\n  min-height: 112px;\n  padding: 12px;\n  border-left-width: 4px;\n  border-radius: var(--kb-radius-sm, 8px);\n  cursor: pointer;\n  transition: border-color 0.12s ease, box-shadow 0.12s ease, background 0.12s ease;\n}\n.kb-learning-node.kb-learning-status-learning {\n  border-left-color: var(--kb-learning-brand);\n}\n.kb-learning-node.kb-learning-status-review {\n  border-left-color: var(--kb-learning-warning);\n}\n.kb-learning-node.kb-learning-status-mastered {\n  border-left-color: var(--kb-learning-success);\n}\n.kb-learning-node-selected {\n  border-color: var(--kb-learning-brand);\n  box-shadow: 0 0 0 2px var(--kb-learning-brand);\n}\n.kb-learning-node-top {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 7px;\n}\n.kb-learning-node-top strong {\n  min-width: 0;\n  overflow-wrap: anywhere;\n}\n.kb-learning-node-relation,\n.kb-learning-node-progress {\n  color: var(--kb-learning-fg-2);\n  font-size: 11px;\n  overflow-wrap: anywhere;\n}\n.kb-learning-node-progress {\n  color: var(--kb-learning-fg-3);\n}\n.kb-learning-is-actionable {\n  cursor: pointer;\n}\n.kb-learning-is-actionable:hover {\n  background: var(--kb-learning-hover);\n}\n.kb-learning button:focus-visible,\n.kb-learning-is-actionable:focus-visible {\n  outline: 3px solid var(--kb-learning-brand);\n  outline-offset: 3px;\n}\n.kb-learning-stage-expanded {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));\n  gap: 12px;\n  height: auto;\n  min-height: 0;\n  padding: 16px;\n  overflow: visible;\n}\n.kb-learning-stage-expanded .kb-learning-pattern,\n.kb-learning-stage-expanded .kb-learning-node {\n  position: relative;\n  left: auto;\n  top: auto;\n  transform: none;\n  width: 100%;\n  max-width: none;\n}\n.kb-learning-stage-expanded .kb-learning-pattern {\n  grid-column: 1 / -1;\n  justify-self: center;\n  width: min(100%, 420px);\n}\n.kb-learning-detail,\n.kb-learning-training {\n  padding: 14px;\n  border: 1px solid var(--kb-learning-border);\n  border-radius: var(--kb-radius, 12px);\n  background: var(--kb-learning-bg);\n}\n.kb-learning-detail-head,\n.kb-learning-change-head {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n.kb-learning-detail-head {\n  justify-content: space-between;\n}\n.kb-learning-detail-meta,\n.kb-learning-detail-summary,\n.kb-learning-detail-empty {\n  margin-top: 6px !important;\n  color: var(--kb-learning-fg-2);\n}\n.kb-learning-detail-summary {\n  color: var(--kb-learning-fg);\n}\n.kb-learning-evidence-list,\n.kb-learning-change-list {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin: 12px 0 0;\n  padding: 0;\n  list-style: none;\n}\n.kb-learning-evidence {\n  display: grid;\n  grid-template-columns: auto minmax(0, 1fr);\n  gap: 2px 10px;\n  width: 100%;\n  min-height: 42px;\n  padding: 9px 10px;\n  border: 1px solid var(--kb-learning-border);\n  border-radius: var(--kb-radius-sm, 8px);\n  color: var(--kb-learning-fg);\n  background: var(--kb-learning-bg);\n  text-align: left;\n}\n.kb-learning-evidence-kind {\n  grid-row: span 2;\n  align-self: center;\n  color: var(--kb-learning-brand);\n  font-size: 11px;\n  white-space: nowrap;\n}\n.kb-learning-evidence-label {\n  min-width: 0;\n  overflow-wrap: anywhere;\n}\n.kb-learning-evidence-detail {\n  min-width: 0;\n  color: var(--kb-learning-fg-2);\n  font-size: 12px;\n  overflow-wrap: anywhere;\n}\n.kb-learning-training-partial {\n  border-left: 4px solid var(--kb-learning-warning);\n}\n.kb-learning-training-failed,\n.kb-learning-training-rolled_back {\n  border-left: 4px solid var(--kb-learning-danger);\n}\n.kb-learning-training-complete {\n  border-left: 4px solid var(--kb-learning-success);\n}\n.kb-learning-training-summary {\n  margin-top: 4px !important;\n  color: var(--kb-learning-fg-2);\n}\n.kb-learning-change {\n  padding: 10px;\n  border: 1px solid var(--kb-learning-border);\n  border-radius: var(--kb-radius-sm, 8px);\n}\n.kb-learning-change-head strong {\n  margin-right: auto;\n}\n.kb-learning-change-transition {\n  color: var(--kb-learning-fg-2);\n}\n.kb-learning-change-status {\n  font-weight: 600;\n  white-space: nowrap;\n}\n.kb-learning-change-failed {\n  border-color: var(--kb-learning-danger);\n}\n.kb-learning-change-failed .kb-learning-change-status {\n  color: var(--kb-learning-danger);\n}\n.kb-learning-change-rolled_back {\n  border-style: dashed;\n  border-color: var(--kb-learning-warning);\n}\n.kb-learning-change-rolled_back .kb-learning-change-status {\n  color: var(--kb-learning-warning);\n}\n.kb-learning-change-applied .kb-learning-change-status {\n  color: var(--kb-learning-success);\n}\n.kb-learning-change-message {\n  margin-top: 6px !important;\n  color: var(--kb-learning-fg-2);\n  overflow-wrap: anywhere;\n}\n.kb-learning-empty {\n  padding: 32px 18px;\n  border: 1px dashed var(--kb-learning-border-2);\n  border-radius: var(--kb-radius, 12px);\n  color: var(--kb-learning-fg-2);\n  background: var(--kb-learning-bg);\n  text-align: center;\n}\n.kb-learning-empty p {\n  margin-top: 6px;\n}\n\n/* 基本移动布局：图变为线性卡片，关系类型仍保留在每个节点内。 */\n@media (max-width: 640px) {\n  .kb-learning-header {\n    flex-direction: column;\n  }\n  .kb-learning-expand {\n    width: 100%;\n    min-height: 40px;\n  }\n  .kb-learning-stage,\n  .kb-learning-stage-expanded {\n    display: grid;\n    grid-template-columns: 1fr;\n    gap: 12px;\n    height: auto;\n    min-height: 0;\n    padding: 12px;\n    overflow: visible;\n  }\n  .kb-learning-edges,\n  .kb-learning-edge-label {\n    display: none;\n  }\n  .kb-learning-pattern,\n  .kb-learning-node,\n  .kb-learning-stage-expanded .kb-learning-pattern,\n  .kb-learning-stage-expanded .kb-learning-node {\n    position: relative;\n    left: auto !important;\n    top: auto !important;\n    transform: none;\n    width: 100%;\n    max-width: none;\n    min-height: 44px;\n  }\n  .kb-learning-pattern,\n  .kb-learning-stage-expanded .kb-learning-pattern {\n    grid-column: 1;\n    justify-self: stretch;\n  }\n  .kb-learning-evidence {\n    grid-template-columns: 1fr;\n  }\n  .kb-learning-evidence-kind {\n    grid-row: auto;\n  }\n  .kb-learning-change-head strong {\n    flex-basis: 100%;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  .kb-learning *,\n  .kb-learning *::before,\n  .kb-learning *::after {\n    scroll-behavior: auto !important;\n    transition: none !important;\n  }\n}\n\n/* ---------- 学习视图（KBViews.Learning） ---------- */\n\n.kb-learning-view {\n  display: flex;\n  flex-direction: column;\n  gap: 18px;\n}\n\n.kb-learning-project,\n.kb-learning-domains,\n.kb-learning-graph-section,\n.kb-learning-concepts,\n.kb-learning-training-form,\n.kb-learning-events {\n  padding: 16px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.22));\n  border-radius: 12px;\n  background: var(--dsw-alias-bg-l1, transparent);\n}\n\n.kb-learning-view h3 {\n  margin: 0 0 10px;\n  font-size: 15px;\n}\n\n.kb-learning-hint {\n  margin: 6px 0;\n  font-size: 12px;\n  color: var(--dsw-alias-label-tertiary, rgba(127, 127, 127, 0.85));\n}\n\n.kb-learning-banner {\n  padding: 8px 12px;\n  border-radius: 8px;\n  font-size: 12px;\n  line-height: 1.6;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));\n}\n\n.kb-learning-banner-error {\n  border-color: var(--dsw-alias-danger, #d33);\n}\n\n.kb-learning-banner-partial {\n  border-color: var(--dsw-alias-warning, #d97706);\n}\n\n.kb-learning-inline-form {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  align-items: center;\n  margin-top: 10px;\n}\n\n.kb-learning-domain-grid {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));\n  gap: 10px;\n}\n\n.kb-learning-domain-card {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  padding: 12px;\n  text-align: left;\n  border-radius: 10px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));\n  background: transparent;\n  color: inherit;\n  cursor: pointer;\n}\n\n.kb-learning-domain-card.is-active,\n.kb-learning-domain-card:focus-visible {\n  border-color: var(--dsw-alias-brand, #2563eb);\n  outline: none;\n}\n\n.kb-learning-domain-meta {\n  font-size: 12px;\n  color: var(--dsw-alias-label-tertiary, rgba(127, 127, 127, 0.85));\n}\n\n.kb-learning-forms {\n  display: grid;\n  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));\n  gap: 12px;\n  margin-top: 12px;\n}\n\n.kb-learning-form {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding: 10px;\n  border-radius: 10px;\n  border: 1px dashed var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));\n}\n\n.kb-learning-form h4 {\n  margin: 0;\n  font-size: 13px;\n}\n\n.kb-learning-concept-list,\n.kb-learning-event-list {\n  margin: 0;\n  padding: 0;\n  list-style: none;\n}\n\n.kb-learning-concept-list li,\n.kb-learning-event-list li {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  align-items: center;\n  padding: 6px 0;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  font-size: 13px;\n}\n\n.kb-learning-concept-kind,\n.kb-learning-change-status,\n.kb-learning-badge {\n  font-size: 11px;\n  padding: 1px 6px;\n  border-radius: 999px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.28));\n}\n\n.kb-learning-targets {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.kb-learning-target {\n  display: inline-flex;\n  gap: 6px;\n  align-items: center;\n  padding: 4px 8px;\n  border-radius: 8px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));\n  font-size: 12px;\n}\n\n.kb-learning-target.is-disabled {\n  opacity: 0.55;\n}\n\n.kb-learning-training-results {\n  margin-top: 12px;\n}\n\n.kb-learning-change {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n  align-items: center;\n  padding: 8px 0;\n  border-bottom: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.16));\n  font-size: 13px;\n}\n\n.kb-learning-change[data-change-status='failed'] {\n  color: var(--dsw-alias-danger, #d33);\n}\n\n.kb-learning-change[data-change-status='rolled_back'] {\n  color: var(--dsw-alias-label-tertiary, rgba(127, 127, 127, 0.85));\n}\n\n.kb-learning-event-id,\n.kb-learning-event code {\n  font-family: var(--dsw-font-mono, ui-monospace, monospace);\n  font-size: 11px;\n}\n\n.kb-learning-evidence-links {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n\n.kb-learning-evidence-link {\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.28));\n  background: transparent;\n  color: inherit;\n  border-radius: 999px;\n  padding: 2px 8px;\n  font-size: 11px;\n  cursor: pointer;\n}\n\n.kb-learning-evidence-link:focus-visible,\n.kb-learning-candidate:focus-visible {\n  outline: 2px solid var(--dsw-alias-brand, #2563eb);\n  outline-offset: 1px;\n}\n\n.kb-learning-resume-current {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 10px;\n  align-items: center;\n  font-size: 13px;\n}\n\n.kb-learning-candidates {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.kb-learning-candidate {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n  padding: 8px 10px;\n  border-radius: 8px;\n  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.24));\n  background: transparent;\n  color: inherit;\n  cursor: pointer;\n  text-align: left;\n  font-size: 12px;\n}\n\n.kb-learning-candidate.is-active {\n  border-color: var(--dsw-alias-brand, #2563eb);\n}\n\n@media (max-width: 640px) {\n  .kb-learning-forms,\n  .kb-learning-domain-grid {\n    grid-template-columns: 1fr;\n  }\n  .kb-learning-inline-form {\n    flex-direction: column;\n    align-items: stretch;\n  }\n}\n";

    /* ---- 05-locale.js · KB_LOCALE（界面文案：中文 / 英文） ---- */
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
    'nav.pending': '待处理',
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
    'agent.searchTitle': '在当前对话里搜索知识库',
    'agent.noteTitle': '把这次结论写成一条笔记',
    'agent.panelTitle': '打开完整面板',
    'agent.panel': '面板',
    'agent.notOpened': '面板没有打开，请从左侧栏进入知识管家',
    'agent.saveTitle': '把这条回答存成笔记',
    'agent.savedTitle': '已存进知识管家',
    'agent.saved': '已存',
    'agent.scopeAll': '全部资料库',
    'agent.scopeTitle': '这个会话能查哪个资料库',
    'agent.summaryHint': '草稿（尚未保存）：已按「结论 + 要点 + 引用」整理（{cites} 处引用）；请检查后再点击保存。',
    'agent.summaryLoading': '正在整理这条回答…',
    'agent.bodyHint': '引用写成 slug p.N，点开可跳到原文对应页',
    'agent.useRaw': '改用原文全文',
    'agent.saveConfirm': '保存笔记',
    // 待确认草稿收件箱（Host agent / MCP 提案）
    'agent.drafts.button': '草稿',
    'agent.drafts.buttonAria': '本对话待确认草稿 {n} 份',
    'agent.drafts.title': '待确认草稿 {n} 份',
    'agent.drafts.loading': '正在读取待确认草稿…',
    'agent.drafts.loadFail': '草稿列表没能加载',
    'agent.drafts.empty': '本对话没有待确认草稿。Agent / MCP 想存笔记时会先放到这里，只有你点确认才会落库。',
    'agent.drafts.refresh': '刷新',
    'agent.drafts.view': '查看',
    'agent.drafts.viewDelete': '确认删除',
    'agent.drafts.footHint': '只有点开并确认的那一份会写进正式库',
    'agent.drafts.dialogTitle': '待确认草稿',
    'agent.drafts.dialogHint': '这份草稿来自 {origin} · {op}，带 {cites} 处引用；只有你点确认后才会写入正式库。',
    'agent.drafts.deleteTitle': '确认删除笔记',
    'agent.drafts.deleteWarn': '删除会从知识库里移除这条笔记；这是草稿提案，只有你点「确认删除」后才会生效。',
    'agent.drafts.deleteConfirm': '确认删除',
    'agent.drafts.deleted': '已删除这条笔记',
    'agent.drafts.committed': '草稿已确认保存',
    'agent.turn.summary': '查了 {lookups} 次资料 · 引用了 {cites} 处原文 —— 值得留成一条笔记吗？',
    // 内联搜索（docs/FEASIBILITY-PDF-JUMP.md §3.2）
    'agent.searchPlaceholder': '搜索资料与笔记…',
    'agent.searchHint': 'Enter 搜索 · ↑↓ 选择 · Esc 关闭',
    'agent.searchLoading': '正在搜索…',
    'agent.searchEmpty': '没有找到。试试更短的关键词，或切换资料库范围。',
    'agent.searchFail': '搜索失败：{msg}',
    'agent.searchRetry': '重试',
    'agent.searchDegraded': '跨库检索降级：结果可能不全',
    'agent.searchResults': '{n} 条结果',
    'agent.searchAria': '在知识库中搜索',
    'agent.searchClose': '关闭搜索',
    // PDF 跳转浮层与轮末提示条（§3.3 / §3.4）
    'agent.jumps.button': 'PDF 跳转',
    'agent.jumps.buttonAria': '本对话 PDF 跳转 {n} 处',
    'agent.jumps.title': '本对话 PDF 跳转 {n}',
    'agent.jumps.maintain': '维护本对话',
    'agent.jumps.empty': '本对话还没有 PDF 跳转。提问涉及谱例/页码、且回答建议你回看时，会自动出现。',
    'agent.jumps.off': '已关闭 · 不再维护本对话的跳转',
    'agent.jumps.enable': '开启',
    'agent.jumps.rescan': '重新扫描本对话',
    'agent.jumps.rescanning': '正在重新扫描…',
    'agent.jumps.rescanOk': '已重新扫描 {n} 轮',
    'agent.jumps.rescanPartial': '有 {n} 轮没扫描成功，稍后可再试',
    'agent.jumps.settingsFail': '开关没有保存，请重试',
    'agent.jumps.loadFail': '跳转记录没能加载',
    'agent.jumps.loading': '正在读取跳转记录…',
    'agent.jumps.turn': '第 {n} 轮 · {m} 处',
    'agent.jumps.earlier': '更早的轮次 · {m} 处',
    'agent.jumps.bookPage': '书 p.{book} → PDF {pdf}',
    'agent.jumps.pdfOnly': 'PDF p.{pdf}（书页不确定）',
    'agent.jumps.pageOnly': 'p.{book}（PDF 页不确定）',
    'agent.jumps.more': '还有 {n} 页',
    'agent.jumps.rowAria': '打开《{title}》{page}',
    'agent.jumps.close': '关闭 PDF 跳转',
    'agent.jumpRow.title': '本轮建议回看 {n} 页：',
    'agent.jumpRow.aria': '本轮建议回看 {n} 页，展开跳转列表',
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
    'agent.dockBar.hint': '输入框上方一行：资料库选择、索引状态、最近笔记，以及「搜索 / PDF 跳转 / 存笔记」。',
    'agent.saveAction.label': '每条回答后给「存笔记」按钮',
    'agent.saveAction.hint': '点一下就能把这段回答整理成笔记，同一段重复点不会存第二份。',
    'agent.turnSuggest.label': '一轮结束时提示存笔记',
    'agent.turnSuggest.hint': '本轮查过资料或引用了原文时，在回答下方提示「值得留成笔记吗」。',
    'ocr.agent.label': '自动开 OCR 阶段会话',
    'ocr.agent.hint': '批量 OCR 时自动创建阶段 1（调规则）与阶段 2（复核归档）两个 harness 会话；关掉则只建批次，等人手动处理。',
    'ocr.autoOpen.label': '会话建好自动切过去',
    'ocr.autoOpen.hint': '阶段会话创建后，面板自动跳到该会话，方便看着它跑。',
    'ocr.codeEdit.label': '允许阶段 1 修改 OCR 代码',
    'ocr.codeEdit.hint': '阶段 1 会话在固定 OCR 工作区里运行，开启后只对这个会话额外授权仓库写；只允许改 server/ocr/** 与 tests/ocr_core.py，daemon 验收门会再核一遍白名单与测试。关掉则阶段 1 只读诊断。',
    'ocr.team.label': 'OCR 阶段会话启用 Agent Teams',
    'ocr.team.hint': '阶段 1/2 会话默认打开团队协作：可以把侦察、复核拆成共享任务分给子代理。阶段 2 的子代理同样没有 bash/网络；关掉则两个阶段都单会话执行。',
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
    'settings.mcp.recheck': '重新检查',
    'storage.title': '存储',
    'storage.desc': '删除资料时文件是就地永久删除，这里只显示占用量，并负责清缓存（嵌入缓存、OCR 页图）与旧版本遗留的回收站。',
    'storage.total': '合计',
    'storage.originals': 'PDF 原件',
    'storage.sources': '正文',
    'storage.notes': '笔记',
    'storage.catalogue': 'catalogue 目录',
    'storage.index': '索引与向量',
    'storage.ocr': 'OCR 中间产物',
    'storage.trash': '旧回收站（遗留）',
    'storage.refresh': '刷新用量',
    'storage.prune': '清理可回收空间',
    'storage.pruneHint': '清 14 天前的旧回收站条目、嵌入缓存、OCR 页图；PDF 原件与正文不会被动。',
    'storage.emptyTrash': '清空旧回收站',
    'storage.emptyTrashHint': '旧版本删除留下的文件会被永久删除，无法恢复。',
    'storage.confirmPrune': '清理可回收空间',
    'storage.confirmPruneDesc': '会删除 14 天前的旧回收站条目、嵌入缓存与 OCR 页图；PDF 原件与正文不受影响。',
    'storage.confirmEmpty': '清空旧回收站',
    'storage.confirmEmptyDesc': '旧版本删除留下的文件会被永久删除，之后无法恢复。',
    'storage.freed': '已释放 {size}',
    'storage.nothing': '没有可清理的空间',
    'storage.loadFailed': '读不到存储用量',
    'data.delete.rebuild': '同时重建 catalogue',
    'data.delete.rebuildHint': '让 catalogue/00_INDEX.md 等文件立刻反映这次删除',
    'data.delete.done': '已删除',
    'data.delete.doneRebuilt': '已删除，catalogue 已重建',

    'pending.title': '待处理',
    'pending.subtitle': '阶段 2 搁置的书需要人给结论：放行并归档，或重开阶段 2 再跑一遍。',
    'pending.empty': '没有待处理的批次',
    'pending.emptyDesc': '阶段 2 搁置（parked）或识别完成还没归档的书，会汇总到这里。',
    'pending.history': '历史批次（已归档）',
    'pending.historyEmpty': '还没有全部归档的批次。',
    'pending.batch.pending': '{n} 本待处理',
    'pending.batch.archived': '{n} 本已归档',
    'pending.batch.counts': '共 {total} 本 · 已归档 {archived} · 待处理 {pending}',
    'pending.batch.detail': '批次详情',
    'pending.book.park': '搁置原因',
    'pending.book.noPark': '没有记录原因',
    'pending.book.verify': '自检',
    'pending.book.verifyOk': '自检通过',
    'pending.book.verifyFail': '自检未通过',
    'pending.book.verifyNone': '还没自检',
    'pending.book.blocking': '硬项',
    'pending.book.waivable': '可豁免',
    'pending.book.more': '还有 {n} 项',
    'pending.book.evidence': '查看证据',
    'pending.book.hideEvidence': '收起证据',
    'pending.book.release': '放行并归档',
    'pending.book.reopen': '重开阶段 2',
    'pending.book.openStage2': '打开阶段 2',
    'pending.book.archived': '已归档',
    'pending.book.reload': '重新自检',
    'pending.book.booksLoading': '正在读取书目…',
    'pending.book.allArchived': '这本书已经归档。',
    'pending.state.needs_human': '待人工',
    'pending.state.done': '已完成',
    'pending.state.other': '{state}',
    'pending.status.pending': '排队中',
    'pending.status.running': '识别中',
    'pending.status.ocr_done': '识别完成，待归档',
    'pending.status.parked': '已搁置',
    'pending.status.archived': '已归档',
    'pending.status.failed': '识别失败',
    'pending.evidence.title': '自检证据',
    'pending.evidence.loading': '正在读取自检结果…',
    'pending.evidence.empty': '没有 finding：自检没有发现问题，直接归档即可。',
    'pending.evidence.fail': '读不到自检结果：{msg}',
    'pending.evidence.pages': '页标记：{markers} / 期望 {expected}',
    'pending.evidence.missing': '缺页：{list}',
    'pending.evidence.extra': '多页：{list}',
    'pending.evidence.nul': '正文含 NUL 字节',
    'pending.evidence.duplicate': '重复扫描：{list}',
    'pending.evidence.qa': 'QA：{score}',
    'pending.evidence.checked': '自检时间：{time}',
    'pending.evidence.hardTitle': '硬项（必须修）',
    'pending.evidence.waivableTitle': '可豁免项',
    'pending.evidence.none': '无',
    'pending.release.title': '放行并归档：{title}',
    'pending.release.hint': '放行只针对这一次归档：理由与豁免项会记进批次事件；下次重开阶段 2 仍会重新自检。',
    'pending.release.reason': '放行理由',
    'pending.release.reasonPlaceholder': '例如：缺页是原书装订问题，正文已人工看过',
    'pending.release.reasonRequired': '请填写放行理由',
    'pending.release.by': '操作人',
    'pending.release.byDefault': '本地用户',
    'pending.release.waived': '勾选要豁免的 finding',
    'pending.release.missing': '还有 {n} 个阻塞项没有勾选：{list}',
    'pending.release.override': '仍要归档（接受结构缺陷）',
    'pending.release.overrideHint': '结构硬项默认不能放行；勾选后需逐条勾选硬项并输入确认语，归档会标记为“不完整”，原 PDF 与运行目录保留。',
    'pending.release.ack': '确认语',
    'pending.release.ackPhrase': '我接受结构缺陷',
    'pending.release.ackRequired': '接受结构硬项需要输入：{phrase}',
    'pending.release.noWaivable': '没有可豁免的 finding',
    'pending.release.hard': '硬项不能豁免：{title}（{reason}）',
    'pending.release.submit': '确认放行并归档',
    'pending.release.cancel': '取消放行',
    'pending.release.ok': '已放行并归档：{title}',
    'pending.release.archiveFail': '已放行，但归档失败：{msg}',
    'pending.release.fail': '放行失败：{msg}',
    'pending.reopen.ok': '已重开阶段 2：{id}',
    'pending.reopen.fail': '重开阶段 2 失败：{msg}',
    'pending.reopen.busy': '正在重开…',
    'pending.release.busy': '正在归档…',
    'pending.finding.missing': '缺页 {n} 页',
    'pending.finding.missingReason': '页标记缺这些页：{list}',
    'pending.finding.extra': '多出 {n} 页',
    'pending.finding.extraReason': '页标记里多出：{list}',
    'pending.finding.nul': '正文含 NUL 字节',
    'pending.finding.nulReason': 'NUL 会截断阅读器正文，先修再归档',
    'pending.finding.duplicate': '重复扫描 {n} 页',
    'pending.finding.duplicateReason': '同一页出现多次：{list}',
    'pending.finding.qa': 'QA 未通过',
    'pending.finding.qaReason': '质量检查没过（score {score}）',
    'pending.finding.verify': '自检未通过',
    'pending.finding.verifyReason': '自检 ok=false，但没有给出具体项',
    'pending.finding.unknown': '未命名的 finding',
    'pending.history.count': '{n} 个批次',
    'pending.history.show': '展开历史',
    'pending.history.hide': '收起历史',
    'pending.reopen.onlyDone': '只有已完成（done）的批次可以重开阶段 2',
    'pending.evidence.retry': '重新读取',
    'pending.badge': '{n} 本待处理',
    'pending.updated': '更新于 {time}',
    'pending.poll': '每 4 秒自动刷新',
    'pending.refresh': '刷新',
    'pending.detailFail': '读不到批次详情：{msg}',
    'pending.count.parked': '{n} 本搁置',
    'pending.count.ocrDone': '{n} 本待归档'
  },
  en: {
    label: 'Knowledge Butler',
    'panel.title': 'Knowledge Butler',
    'nav.overview': 'Overview',
    'nav.pending': 'Pending',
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
    'agent.searchTitle': 'Search the library from this conversation',
    'agent.noteTitle': 'Turn this conclusion into a note',
    'agent.panelTitle': 'Open the full panel',
    'agent.panel': 'Panel',
    'agent.notOpened': 'The panel did not open; use the Knowledge Butler entry in the sidebar',
    'agent.saveTitle': 'Save this answer as a note',
    'agent.savedTitle': 'Saved to Knowledge Butler',
    'agent.saved': 'Saved',
    'agent.scopeAll': 'All collections',
    'agent.scopeTitle': 'Which collection this conversation may use',
    'agent.summaryHint': 'Draft (not saved yet): condensed into “conclusion + points + citations” ({cites} citations); review it, then click save.',
    'agent.summaryLoading': 'Condensing this answer…',
    'agent.bodyHint': 'Cite as slug p.N so the page opens on click',
    'agent.useRaw': 'Use the full answer',
    'agent.saveConfirm': 'Save note',
    // Pending draft inbox (Host agent / MCP proposals)
    'agent.drafts.button': 'Drafts',
    'agent.drafts.buttonAria': '{n} pending drafts in this conversation',
    'agent.drafts.title': '{n} pending drafts',
    'agent.drafts.loading': 'Loading pending drafts…',
    'agent.drafts.loadFail': 'The draft list could not load',
    'agent.drafts.empty': 'No pending drafts in this conversation. When the agent or MCP wants to save a note it lands here first; it is written only after you confirm.',
    'agent.drafts.refresh': 'Refresh',
    'agent.drafts.view': 'Review',
    'agent.drafts.viewDelete': 'Confirm delete',
    'agent.drafts.footHint': 'Only the draft you open and confirm is written to the library',
    'agent.drafts.dialogTitle': 'Pending draft',
    'agent.drafts.dialogHint': 'This draft comes from {origin} · {op} with {cites} citations; it is written to the library only after you confirm.',
    'agent.drafts.deleteTitle': 'Confirm note deletion',
    'agent.drafts.deleteWarn': 'Deleting removes this note from the library. This is a draft proposal; nothing happens until you click “Confirm delete”.',
    'agent.drafts.deleteConfirm': 'Confirm delete',
    'agent.drafts.deleted': 'Note deleted',
    'agent.drafts.committed': 'Draft confirmed and saved',
    'agent.turn.summary': 'Looked things up {lookups} times · quoted {cites} passages — worth keeping as a note?',
    // Inline search (docs/FEASIBILITY-PDF-JUMP.md §3.2)
    'agent.searchPlaceholder': 'Search sources and notes…',
    'agent.searchHint': 'Enter to search · ↑↓ to select · Esc to close',
    'agent.searchLoading': 'Searching…',
    'agent.searchEmpty': 'Nothing found. Try a shorter keyword or another collection scope.',
    'agent.searchFail': 'Search failed: {msg}',
    'agent.searchRetry': 'Retry',
    'agent.searchDegraded': 'Cross-collection search degraded; results may be incomplete',
    'agent.searchResults': '{n} results',
    'agent.searchAria': 'Search the knowledge library',
    'agent.searchClose': 'Close search',
    // PDF jump popover and turn-tail row (§3.3 / §3.4)
    'agent.jumps.button': 'PDF jumps',
    'agent.jumps.buttonAria': '{n} PDF jumps in this conversation',
    'agent.jumps.title': 'PDF jumps in this conversation: {n}',
    'agent.jumps.maintain': 'Track this conversation',
    'agent.jumps.empty': 'No PDF jumps yet. When a question touches a page or example and the answer suggests looking back, jumps appear here automatically.',
    'agent.jumps.off': 'Off · jumps are no longer tracked for this conversation',
    'agent.jumps.enable': 'Turn on',
    'agent.jumps.rescan': 'Rescan this conversation',
    'agent.jumps.rescanning': 'Rescanning…',
    'agent.jumps.rescanOk': 'Rescanned {n} turns',
    'agent.jumps.rescanPartial': '{n} turns could not be scanned; try again later',
    'agent.jumps.settingsFail': 'The switch was not saved; please retry',
    'agent.jumps.loadFail': 'Could not load jump records',
    'agent.jumps.loading': 'Loading jump records…',
    'agent.jumps.turn': 'Turn {n} · {m}',
    'agent.jumps.earlier': 'Earlier turns · {m}',
    'agent.jumps.bookPage': 'book p.{book} → PDF {pdf}',
    'agent.jumps.pdfOnly': 'PDF p.{pdf} (book page uncertain)',
    'agent.jumps.pageOnly': 'p.{book} (PDF page uncertain)',
    'agent.jumps.more': '{n} more pages',
    'agent.jumps.rowAria': 'Open “{title}” {page}',
    'agent.jumps.close': 'Close PDF jumps',
    'agent.jumpRow.title': 'Worth revisiting this turn: {n} pages',
    'agent.jumpRow.aria': 'This turn suggests revisiting {n} pages; open the jump list',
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
    'agent.dockBar.hint': 'One row above the composer: collection picker, index state, recent notes, and search / PDF jumps / save.',
    'agent.saveAction.label': 'Offer "save as note" after each answer',
    'agent.saveAction.hint': 'One click turns the answer into a note; clicking again will not duplicate it.',
    'agent.turnSuggest.label': 'Suggest saving a note at the end of a turn',
    'agent.turnSuggest.hint': 'When this turn searched or quoted the library, offer to keep it as a note.',
    'ocr.agent.label': 'Open OCR stage sessions automatically',
    'ocr.agent.hint': 'Create stage 1 (rule tuning) and stage 2 (review/archive) harness sessions for a batch. Off means batches wait for you.',
    'ocr.autoOpen.label': 'Jump to the new session',
    'ocr.autoOpen.hint': 'When a stage session is created, switch the panel to it so you can watch it work.',
    'ocr.codeEdit.label': 'Let stage 1 edit OCR code',
    'ocr.codeEdit.hint': 'The stage 1 session runs in the fixed OCR workspace; enabling this grants repo write to that session only. Only server/ocr/** and tests/ocr_core.py are allowed, and the daemon gate re-checks the allowlist and tests. Off makes stage 1 read-only.',
    'ocr.team.label': 'Enable Agent Teams for OCR stage sessions',
    'ocr.team.hint': 'Stage 1/2 sessions start with Agent Teams on, so scouting and review can be split into shared tasks for subagents. Stage 2 subagents also have no bash/network; off keeps both stages single-agent.',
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
    'settings.mcp.recheck': 'Check again',
    'storage.title': 'Storage',
    'storage.desc': 'Deleting a book removes its files right away; this section shows disk usage and clears caches (embedding cache, OCR page images) plus any trash left by older versions.',
    'storage.total': 'Total',
    'storage.originals': 'PDF originals',
    'storage.sources': 'Sources',
    'storage.notes': 'Notes',
    'storage.catalogue': 'Catalogue files',
    'storage.index': 'Index and vectors',
    'storage.ocr': 'OCR scratch',
    'storage.trash': 'Legacy trash',
    'storage.refresh': 'Refresh usage',
    'storage.prune': 'Prune reclaimable space',
    'storage.pruneHint': 'Purges legacy trash entries older than 14 days, the embedding cache and OCR page images; originals and sources are untouched.',
    'storage.emptyTrash': 'Empty legacy trash',
    'storage.emptyTrashHint': 'Files left in the trash by older versions are deleted for good.',
    'storage.confirmPrune': 'Prune reclaimable space',
    'storage.confirmPruneDesc': 'Deletes legacy trash entries older than 14 days, the embedding cache and OCR page images; PDF originals and sources are untouched.',
    'storage.confirmEmpty': 'Empty legacy trash',
    'storage.confirmEmptyDesc': 'Files left in the trash by older versions are deleted for good and cannot be recovered.',
    'storage.freed': 'Freed {size}',
    'storage.nothing': 'Nothing to reclaim',
    'storage.loadFailed': 'Could not read storage usage',
    'data.delete.rebuild': 'Also rebuild the catalogue',
    'data.delete.rebuildHint': 'Lets catalogue/00_INDEX.md and friends reflect this removal right away',
    'data.delete.done': 'Deleted',
    'data.delete.doneRebuilt': 'Deleted; catalogue rebuilt',

    'pending.title': 'Pending',
    'pending.subtitle': 'Books parked by stage 2 need a human decision: release and archive, or reopen stage 2 and run it again.',
    'pending.empty': 'Nothing waiting for you',
    'pending.emptyDesc': 'Batches with parked books, or books whose OCR finished but are not archived yet, show up here.',
    'pending.history': 'History (archived)',
    'pending.historyEmpty': 'No fully archived batches yet.',
    'pending.batch.pending': '{n} waiting',
    'pending.batch.archived': '{n} archived',
    'pending.batch.counts': '{total} books · {archived} archived · {pending} waiting',
    'pending.batch.detail': 'Batch details',
    'pending.book.park': 'Park reason',
    'pending.book.noPark': 'No reason recorded',
    'pending.book.verify': 'Self-check',
    'pending.book.verifyOk': 'Self-check passed',
    'pending.book.verifyFail': 'Self-check failed',
    'pending.book.verifyNone': 'Not checked yet',
    'pending.book.blocking': 'Blocking',
    'pending.book.waivable': 'Waivable',
    'pending.book.more': '{n} more',
    'pending.book.evidence': 'View evidence',
    'pending.book.hideEvidence': 'Hide evidence',
    'pending.book.release': 'Release and archive',
    'pending.book.reopen': 'Reopen stage 2',
    'pending.book.openStage2': 'Open stage 2',
    'pending.book.archived': 'Archived',
    'pending.book.reload': 'Re-run self-check',
    'pending.book.booksLoading': 'Reading books…',
    'pending.book.allArchived': 'This book is already archived.',
    'pending.state.needs_human': 'Needs a human',
    'pending.state.done': 'Done',
    'pending.state.other': '{state}',
    'pending.status.pending': 'Queued',
    'pending.status.running': 'OCR running',
    'pending.status.ocr_done': 'OCR done, awaiting archive',
    'pending.status.parked': 'Parked',
    'pending.status.archived': 'Archived',
    'pending.status.failed': 'OCR failed',
    'pending.evidence.title': 'Self-check evidence',
    'pending.evidence.loading': 'Reading the self-check…',
    'pending.evidence.empty': 'No findings: the self-check is clean, archive it.',
    'pending.evidence.fail': 'Could not read the self-check: {msg}',
    'pending.evidence.pages': 'Page markers: {markers} / expected {expected}',
    'pending.evidence.missing': 'Missing pages: {list}',
    'pending.evidence.extra': 'Extra pages: {list}',
    'pending.evidence.nul': 'Body contains NUL bytes',
    'pending.evidence.duplicate': 'Duplicate scans: {list}',
    'pending.evidence.qa': 'QA: {score}',
    'pending.evidence.checked': 'Checked at {time}',
    'pending.evidence.hardTitle': 'Blocking (must fix)',
    'pending.evidence.waivableTitle': 'Waivable',
    'pending.evidence.none': 'None',
    'pending.release.title': 'Release and archive: {title}',
    'pending.release.hint': 'A release only covers this archive: the reason and waivers are recorded in the batch events. Reopening stage 2 runs the self-check again.',
    'pending.release.reason': 'Release reason',
    'pending.release.reasonPlaceholder': 'e.g. missing pages come from the binding; body checked by hand',
    'pending.release.reasonRequired': 'Please write a reason',
    'pending.release.by': 'Operator',
    'pending.release.byDefault': 'Local user',
    'pending.release.waived': 'Findings to waive',
    'pending.release.missing': '{n} blocking findings are not selected: {list}',
    'pending.release.override': 'Archive anyway (accept structural defects)',
    'pending.release.overrideHint': 'Structural defects are blocked by default. Tick each defect and type the confirmation; the archive will be marked incomplete and the original PDF/run directory are kept.',
    'pending.release.ack': 'Confirmation',
    'pending.release.ackPhrase': 'I accept structural defects',
    'pending.release.ackRequired': 'Type the confirmation to accept structural defects: {phrase}',
    'pending.release.noWaivable': 'No waivable findings',
    'pending.release.hard': 'Blocking findings cannot be waived: {title} ({reason})',
    'pending.release.submit': 'Release and archive',
    'pending.release.cancel': 'Cancel',
    'pending.release.ok': 'Released and archived: {title}',
    'pending.release.archiveFail': 'Released, but archiving failed: {msg}',
    'pending.release.fail': 'Release failed: {msg}',
    'pending.reopen.ok': 'Stage 2 reopened: {id}',
    'pending.reopen.fail': 'Could not reopen stage 2: {msg}',
    'pending.reopen.busy': 'Reopening…',
    'pending.release.busy': 'Archiving…',
    'pending.finding.missing': '{n} missing pages',
    'pending.finding.missingReason': 'Page markers are missing: {list}',
    'pending.finding.extra': '{n} extra pages',
    'pending.finding.extraReason': 'Extra page markers: {list}',
    'pending.finding.nul': 'Body contains NUL bytes',
    'pending.finding.nulReason': 'NUL bytes truncate the reader text; fix before archiving',
    'pending.finding.duplicate': '{n} duplicate scans',
    'pending.finding.duplicateReason': 'These pages appear more than once: {list}',
    'pending.finding.qa': 'QA failed',
    'pending.finding.qaReason': 'Quality check failed (score {score})',
    'pending.finding.verify': 'Self-check failed',
    'pending.finding.verifyReason': 'Self-check returned ok=false without details',
    'pending.finding.unknown': 'Unnamed finding',
    'pending.history.count': '{n} batches',
    'pending.history.show': 'Show history',
    'pending.history.hide': 'Hide history',
    'pending.reopen.onlyDone': 'Only a done batch can reopen stage 2',
    'pending.evidence.retry': 'Read again',
    'pending.badge': '{n} waiting',
    'pending.updated': 'Updated {time}',
    'pending.poll': 'Refreshes every 4s',
    'pending.refresh': 'Refresh',
    'pending.detailFail': 'Could not read batch details: {msg}',
    'pending.count.parked': '{n} parked',
    'pending.count.ocrDone': '{n} to archive'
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


    /* ---- 10-markdown.js · KBMarkdown（Markdown → HTML） ---- */
/* 10-markdown.js — 知识管家笔记 Markdown 渲染器（GFM 子集）
 *
 * 纯函数，无依赖，不访问 DOM / window / fetch。
 *   KBMarkdown.render(markdown)     -> 完整 HTML 字符串
 *   KBMarkdown.renderInline(text)   -> 行内 HTML 字符串（不包 <p>）
 *
 * 安全约定：文档里的原始 HTML 永远不作为标签执行，所有用户文本都先做
 * & < > " 转义；链接/图片地址只允许 http(s)、mailto 和相对路径。
 *
 * 知识管家扩展：
 *   [[C011#p49]] / [[C011#p49-51]] / [[slug#Some Heading]] / [[note_id]]
 *   〔p.49〕
 */
var KBMarkdown = (function () {
  'use strict';

  var HARD_BREAK = '\uE000';
  var PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
  var BLANK_RE = /^[ \t]*$/;
  var ASCII_ALNUM_RE = /[A-Za-z0-9]/;
  var SLUG_FILTER = null;

  /* ---------------------------------------------------------------- utils */

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function isSpaceChar(ch) {
    return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
  }

  function isAsciiAlnum(ch) {
    return !!ch && ASCII_ALNUM_RE.test(ch);
  }

  function countRun(s, index, ch) {
    var j = index;
    while (s.charAt(j) === ch) j++;
    return j - index;
  }

  function countChar(s, ch) {
    var total = 0;
    for (var i = 0; i < s.length; i++) if (s.charAt(i) === ch) total++;
    return total;
  }

  function countLeadingSpaces(line) {
    var i = 0;
    while (i < line.length && (line.charAt(i) === ' ' || line.charAt(i) === '\t')) i++;
    return i;
  }

  function unescapeMd(value) {
    var s = String(value == null ? '' : value);
    var out = '';
    var i = 0;
    while (i < s.length) {
      if (s.charAt(i) === '\\' && i + 1 < s.length && PUNCT.indexOf(s.charAt(i + 1)) >= 0) {
        out += s.charAt(i + 1);
        i += 2;
      } else {
        out += s.charAt(i);
        i++;
      }
    }
    return out;
  }

  function plainLabel(label) {
    var t = String(label == null ? '' : label)
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^\[\]]+)\]\]/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/[*_~]/g, '');
    return unescapeMd(t);
  }

  function normalizeRefId(label) {
    return unescapeMd(String(label == null ? '' : label))
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  /* ------------------------------------------------------------ slug / id */

  function slugify(text) {
    var t = String(text == null ? '' : text).toLowerCase();
    t = t
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[\[([^\[\]]+)\]\]/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/[*_~]/g, '')
      .replace(/<[^>]*>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (SLUG_FILTER === null) {
      try {
        SLUG_FILTER = new RegExp('[^\\p{L}\\p{N}\\s_-]', 'gu');
      } catch (err) {
        SLUG_FILTER = /[^A-Za-z0-9_\s-]/g;
      }
    }
    t = t.replace(SLUG_FILTER, '').trim().replace(/\s+/g, '-');
    return t || 'section';
  }

  function uniqueSlug(ctx, text) {
    var base = slugify(text);
    var seen = ctx.slugs;
    if (seen[base] === undefined) {
      seen[base] = 0;
      return base;
    }
    seen[base] += 1;
    return base + '-' + seen[base];
  }

  function makeHeading(level, text, ctx) {
    var id = uniqueSlug(ctx, plainLabel(text));
    return '<h' + level + ' id="' + esc(id) + '">' +
      renderInlineRaw(text, { refs: ctx.refs }, 0) +
      '</h' + level + '>';
  }

  /* -------------------------------------------------------------- URL safety */

  function safeUrl(raw) {
    var u = String(raw == null ? '' : raw).trim();
    if (u === '') return '';
    // Control characters could hide a scheme from a naive check; reject them.
    if (/[\u0000-\u001F\u007F]/.test(u)) return null;
    // Protocol-relative URLs are not allowed. Browsers treat a backslash like
    // a slash in special schemes, so "/\\evil.com" or "\\/evil.com" would
    // resolve to a foreign origin; normalise the first two characters.
    if (u.slice(0, 2).replace(/\\/g, '/') === '//') return null;
    var m = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(u);
    if (m) {
      var scheme = m[1].toLowerCase();
      if (scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return null;
    }
    return u;
  }

  /* ------------------------------------------------------------- inline text */

  function isInlineSpecial(s, j, opts) {
    var ch = s.charAt(j);
    if (ch === '\\' || ch === '`' || ch === '*' || ch === '_' || ch === '〔' || ch === HARD_BREAK) return true;
    if (ch === '[') return true;
    if (ch === '!' && s.charAt(j + 1) === '[') return true;
    if (ch === '~' && s.charAt(j + 1) === '~') return true;
    if (ch === '<' && !opts.noLinks) return true;
    if (ch === 'h' && !opts.noLinks &&
        (s.indexOf('http://', j) === j || s.indexOf('https://', j) === j)) return true;
    return false;
  }

  /* ---------------- 前瞻扫描预算（P1-H1：未闭合标记的 O(n²)） ----------------
   * 未闭合的 `~~` / `[` / `[a](` 以前会一路扫到串尾：一个 20k 长的
   * 「~~a~~a…」串里每个候选都把剩下的全部字符扫一遍，整体退化成 O(n²)
   * （实测 20k 输入 3.5s / 2.3s）。现在每个候选最多向前看 SCAN_WINDOW
   * 个字符，一次 renderInlineRaw 的前瞻总量另有 SCAN_BUDGET；预算用尽
   * 后剩下的候选直接按字面文本处理（bail）。正常文档里构造长度远小于
   * 窗口，渲染结果一个字符都不变。
   */
  var SCAN_WINDOW = 4096;
  var SCAN_BUDGET = 200000;

  function newScan() {
    return { left: SCAN_BUDGET };
  }

  /** 还能继续往后看吗？同时按窗口与总预算记账，超了让调用方 bail。 */
  function scanCan(scan, origin, at) {
    if (!scan) return true;
    if (at - origin >= SCAN_WINDOW) return false;
    if (scan.left <= 0) return false;
    scan.left -= 1;
    return true;
  }

  function findCodeClose(s, from, runLength, scan, origin) {
    var i = from;
    var start = origin === undefined ? from : origin;
    while (i < s.length) {
      if (!scanCan(scan, start, i)) return -1;
      if (s.charAt(i) === '`') {
        var run = countRun(s, i, '`');
        if (run === runLength) return i;
        i += run;
      } else {
        i++;
      }
    }
    return -1;
  }

  function renderInlineRaw(text, opts, depth) {
    var s = String(text == null ? '' : text);
    opts = opts || {};
    if (depth > 16) return esc(s);

    // 每次顶层 renderInlineRaw 一份前瞻预算；嵌套调用（标签文字）各自重新记账，
    // 而嵌套只会在外层构造解析成功后才发生，所以总量仍然有界。
    var scan = newScan();
    var out = [];
    var i = 0;
    var n = s.length;

    while (i < n) {
      var c = s.charAt(i);

      if (c === HARD_BREAK) {
        out.push('<br>');
        i++;
        continue;
      }

      if (c === '\\') {
        var escapedCh = s.charAt(i + 1);
        if (escapedCh && PUNCT.indexOf(escapedCh) >= 0) {
          out.push(esc(escapedCh));
          i += 2;
          continue;
        }
        out.push('\\');
        i++;
        continue;
      }

      if (c === '`') {
        var runLength = countRun(s, i, '`');
        var codeClose = findCodeClose(s, i + runLength, runLength, scan, i);
        if (codeClose >= 0) {
          var code = s.slice(i + runLength, codeClose)
            .split(HARD_BREAK).join(' ')
            .replace(/\n/g, ' ');
          if (code.length > 2 && code.charAt(0) === ' ' &&
              code.charAt(code.length - 1) === ' ' && /[^ ]/.test(code)) {
            code = code.slice(1, -1);
          }
          out.push('<code>' + esc(code) + '</code>');
          i = codeClose + runLength;
          continue;
        }
        out.push(esc(s.slice(i, i + runLength)));
        i += runLength;
        continue;
      }

      if (c === '!' && s.charAt(i + 1) === '[') {
        var image = parseLinkOrImage(s, i, true, opts, depth, scan);
        if (image) {
          out.push(image.html);
          i = image.next;
          continue;
        }
        var refImage = parseReferenceLinkOrImage(s, i, true, opts, depth, scan);
        if (refImage) {
          out.push(refImage.html);
          i = refImage.next;
          continue;
        }
      }

      if (c === '[') {
        if (s.charAt(i + 1) === '[' && !opts.noLinks) {
          var citation = parseCitation(s, i, scan);
          if (citation) {
            out.push(citation.html);
            i = citation.next;
            continue;
          }
        }
        if (!opts.noLinks) {
          var link = parseLinkOrImage(s, i, false, opts, depth, scan);
          if (link) {
            out.push(link.html);
            i = link.next;
            continue;
          }
          var refLink = parseReferenceLinkOrImage(s, i, false, opts, depth, scan);
          if (refLink) {
            out.push(refLink.html);
            i = refLink.next;
            continue;
          }
        }
      }

      if (c === '<' && !opts.noLinks) {
        var autolink = parseAutolink(s, i);
        if (autolink) {
          out.push(autolink.html);
          i = autolink.next;
          continue;
        }
      }

      if (!opts.noLinks && c === 'h' &&
          (s.indexOf('http://', i) === i || s.indexOf('https://', i) === i)) {
        var bare = parseBareUrl(s, i);
        if (bare) {
          out.push(bare.html);
          i = bare.next;
          continue;
        }
      }

      if (c === '~' && s.charAt(i + 1) === '~') {
        var strike = parseStrike(s, i, opts, depth, scan);
        if (strike) {
          out.push(strike.html);
          i = strike.next;
          continue;
        }
      }

      if (c === '*' || c === '_') {
        var emphasis = parseEmphasis(s, i, opts, depth, scan);
        if (emphasis) {
          out.push(emphasis.html);
          i = emphasis.next;
          continue;
        }
      }

      if (c === '〔') {
        var pagemark = parsePagemark(s, i);
        if (pagemark) {
          out.push(pagemark.html);
          i = pagemark.next;
          continue;
        }
      }

      // Plain text run (starts with the current char, so always makes progress).
      var j = i + 1;
      while (j < n && !isInlineSpecial(s, j, opts)) j++;
      out.push(esc(s.slice(i, j)));
      i = j;
    }

    return out.join('');
  }

  function parsePagemark(s, i) {
    // 只在近处找一个字：不让一串 `〔` 把 indexOf 变成 O(n²)。
    var close = -1;
    var hi = Math.min(s.length, i + 41);
    for (var k = i + 1; k < hi; k++) {
      if (s.charAt(k) === '〕') {
        close = k;
        break;
      }
    }
    if (close < 0) return null;
    var inner = s.slice(i + 1, close);
    var m = /^p\.(\d+)(?:[ \t]*[-–][ \t]*(\d+))?$/.exec(inner);
    if (!m) return null;
    var page = m[2] ? m[1] + '-' + m[2] : m[1];
    var label = m[2] ? 'pp.' + m[1] + '–' + m[2] : 'p.' + m[1];
    return {
      html: '<span class="kb-pagemark" data-page="' + esc(page) + '">' + esc(label) + '</span>',
      next: close + 1
    };
  }

  function citationLabel(target) {
    var hash = target.indexOf('#');
    if (hash <= 0) return target;
    var base = target.slice(0, hash).trim();
    var frag = target.slice(hash + 1).trim();
    var pm = /^p(\d+)(?:-(\d+))?$/i.exec(frag);
    if (pm) {
      if (pm[2]) return base + ' · pp.' + pm[1] + '–' + pm[2];
      return base + ' · p.' + pm[1];
    }
    return base + ' · ' + frag;
  }

  function parseCitation(s, i, scan) {
    var end = -1;
    for (var j = i + 2; j < s.length; j++) {
      if (!scanCan(scan, i, j)) return null;
      var ch = s.charAt(j);
      if (ch === '\n' || ch === '[') return null;
      if (ch === ']') {
        if (s.charAt(j + 1) === ']') {
          end = j;
          break;
        }
        return null;
      }
    }
    if (end <= i + 2) return null;
    var target = s.slice(i + 2, end).trim();
    if (!target) return null;
    return {
      html: '<a class="kb-cite" data-cite="' + esc(target) + '" href="#">' +
        esc(citationLabel(target)) + '</a>',
      next: end + 2
    };
  }

  function parseAutolink(s, i) {
    var end = s.indexOf('>', i + 1);
    if (end < 0 || end - i > 2048) return null;
    var inner = s.slice(i + 1, end);
    if (!inner || /[\s<>]/.test(inner)) return null;

    if (/^[A-Za-z][A-Za-z0-9+.-]{1,31}:/.test(inner)) {
      var safe = safeUrl(inner);
      if (safe === null) {
        return { html: esc(s.slice(i, end + 1)), next: end + 1 };
      }
      return {
        html: '<a href="' + esc(safe) + '">' + esc(inner) + '</a>',
        next: end + 1
      };
    }

    if (/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(inner)) {
      return {
        html: '<a href="mailto:' + esc(inner) + '">' + esc(inner) + '</a>',
        next: end + 1
      };
    }

    return null;
  }

  function parseBareUrl(s, i) {
    var j = i;
    while (j < s.length) {
      var ch = s.charAt(j);
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' ||
          ch === '<' || ch === '>' || ch === '`') break;
      j++;
    }
    var raw = s.slice(i, j);
    var url = raw;
    for (;;) {
      var last = url.charAt(url.length - 1);
      if (last === '.' || last === ',' || last === ';' || last === ':' ||
          last === '!' || last === '?' || last === '\'' || last === '"') {
        url = url.slice(0, -1);
        continue;
      }
      if (last === ')' && countChar(url, '(') < countChar(url, ')')) {
        url = url.slice(0, -1);
        continue;
      }
      if (last === ']' && countChar(url, '[') < countChar(url, ']')) {
        url = url.slice(0, -1);
        continue;
      }
      break;
    }
    if (!/^https?:\/\//i.test(url)) return null;
    var safe = safeUrl(url);
    if (safe === null) return null;
    return {
      html: '<a href="' + esc(safe) + '">' + esc(url) + '</a>',
      next: i + url.length
    };
  }

  function findEmphasisClose(s, from, ch, need, scan, origin) {
    var i = from;
    var n = s.length;
    var start = origin === undefined ? from : origin;
    while (i < n) {
      if (!scanCan(scan, start, i)) return -1;
      var c = s.charAt(i);
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i, '`');
        var close = findCodeClose(s, i + run, run, scan, start);
        i = close >= 0 ? close + run : i + run;
        continue;
      }
      if (c !== ch) {
        i++;
        continue;
      }
      var markerRun = countRun(s, i, ch);
      var start = i + markerRun - need;
      var prev = i > 0 ? s.charAt(i - 1) : '';
      var next = s.charAt(i + markerRun);
      if (markerRun >= need && start >= from && prev !== '' && !isSpaceChar(prev)) {
        if (!(ch === '_' && next && isAsciiAlnum(next))) return start;
      }
      i += markerRun;
    }
    return -1;
  }

  function parseEmphasis(s, i, opts, depth, scan) {
    var ch = s.charAt(i);
    var run = countRun(s, i, ch);
    var after = s.charAt(i + run);
    var before = i > 0 ? s.charAt(i - 1) : '';
    if (!after || isSpaceChar(after)) return null;
    if (ch === '_' && isAsciiAlnum(before)) return null;

    if (run >= 2) {
      var strongClose = findEmphasisClose(s, i + 2, ch, 2, scan, i);
      if (strongClose >= 0) {
        var strongText = s.slice(i + 2, strongClose);
        if (strongText && !/^[ \t]|[ \t]$/.test(strongText)) {
          return {
            html: '<strong>' + renderInlineRaw(strongText, opts, depth + 1) + '</strong>',
            next: strongClose + 2
          };
        }
      }
    }

    var emClose = findEmphasisClose(s, i + 1, ch, 1, scan, i);
    if (emClose >= 0) {
      var emText = s.slice(i + 1, emClose);
      if (emText && !/^[ \t]|[ \t]$/.test(emText)) {
        return {
          html: '<em>' + renderInlineRaw(emText, opts, depth + 1) + '</em>',
          next: emClose + 1
        };
      }
    }

    return null;
  }

  function parseStrike(s, i, opts, depth, scan) {
    if (s.charAt(i) !== '~' || s.charAt(i + 1) !== '~') return null;
    var after = s.charAt(i + 2);
    if (!after || isSpaceChar(after)) return null;

    var i2 = i + 2;
    var n = s.length;
    while (i2 < n) {
      if (!scanCan(scan, i, i2)) return null;
      var c = s.charAt(i2);
      if (c === '\\') {
        i2 += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i2, '`');
        var codeClose = findCodeClose(s, i2 + run, run, scan, i);
        i2 = codeClose >= 0 ? codeClose + run : i2 + run;
        continue;
      }
      if (c === '~' && s.charAt(i2 + 1) === '~') {
        var prev = s.charAt(i2 - 1);
        if (prev && !isSpaceChar(prev)) {
          var text = s.slice(i + 2, i2);
          if (text) {
            return {
              html: '<del>' + renderInlineRaw(text, opts, depth + 1) + '</del>',
              next: i2 + 2
            };
          }
        }
        var tildeRun = countRun(s, i2, '~');
        i2 += tildeRun;
        continue;
      }
      i2++;
    }
    return null;
  }

  function findLabelEnd(s, from, scan, origin) {
    var depth = 0;
    var i = from;
    var start = origin === undefined ? from : origin;
    while (i < s.length) {
      if (!scanCan(scan, start, i)) return -1;
      var c = s.charAt(i);
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i, '`');
        var close = findCodeClose(s, i + run, run, scan, start);
        i = close >= 0 ? close + run : i + run;
        continue;
      }
      if (c === '[') {
        depth++;
        i++;
        continue;
      }
      if (c === ']') {
        if (depth === 0) return i;
        depth--;
        i++;
        continue;
      }
      i++;
    }
    return -1;
  }

  function findParenEnd(s, open, scan, origin) {
    var depth = 0;
    var quote = '';
    var i = open;
    var start = origin === undefined ? open : origin;
    while (i < s.length) {
      if (!scanCan(scan, start, i)) return -1;
      var c = s.charAt(i);
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (quote) {
        if (c === quote) quote = '';
        i++;
        continue;
      }
      if (c === '"' || c === '\'') {
        quote = c;
        i++;
        continue;
      }
      if (c === '(') {
        depth++;
        i++;
        continue;
      }
      if (c === ')') {
        depth--;
        if (depth === 0) return i;
        i++;
        continue;
      }
      i++;
    }
    return -1;
  }

  function parseTarget(inner) {
    var s = String(inner == null ? '' : inner).trim();
    var url = '';
    var rest = '';

    if (!s) return { url: '', title: '' };

    if (s.charAt(0) === '<') {
      var gt = s.indexOf('>', 1);
      if (gt < 0) return null;
      url = s.slice(1, gt);
      rest = s.slice(gt + 1).trim();
    } else {
      var i = 0;
      var depth = 0;
      var out = '';
      while (i < s.length) {
        var c = s.charAt(i);
        if (c === '\\' && i + 1 < s.length) {
          out += c + s.charAt(i + 1);
          i += 2;
          continue;
        }
        if (c === '(') {
          depth++;
          out += c;
          i++;
          continue;
        }
        if (c === ')') {
          if (depth === 0) break;
          depth--;
          out += c;
          i++;
          continue;
        }
        if (depth === 0 && isSpaceChar(c)) break;
        out += c;
        i++;
      }
      url = out;
      rest = s.slice(i).trim();
    }

    var title = '';
    if (rest) {
      var first = rest.charAt(0);
      var last = rest.charAt(rest.length - 1);
      if ((first === '"' || first === '\'') && last === first) {
        title = rest.slice(1, -1);
      } else if (first === '(' && last === ')') {
        title = rest.slice(1, -1);
      } else {
        return null;
      }
    }

    return {
      url: unescapeMd(url),
      title: unescapeMd(title).replace(/\s+/g, ' ').trim()
    };
  }

  // Reference-style links: [text][id], [text][], [text] and their image forms.
  // Definitions are collected once per document (see collectReferences).
  function parseReferenceLinkOrImage(s, i, isImage, opts, depth, scan) {
    var refs = opts && opts.refs;
    if (!refs) return null;
    if (!isImage && opts.noLinks) return null;

    var labelStart = isImage ? i + 2 : i + 1;
    var labelEnd = findLabelEnd(s, labelStart, scan, i);
    if (labelEnd < 0) return null;

    var label = s.slice(labelStart, labelEnd);
    var next = labelEnd + 1;
    var end = next;
    var refLabel = null;

    if (s.charAt(next) === '[') {
      var refEnd = findLabelEnd(s, next + 1, scan, i);
      if (refEnd < 0) return null;
      var explicit = s.slice(next + 1, refEnd);
      refLabel = explicit.trim() ? explicit : label;
      end = refEnd + 1;
    } else {
      // Shortcut form: [id] / ![id]. It only becomes a link if the id exists.
      refLabel = label;
    }

    var key = normalizeRefId(refLabel);
    if (!key || !Object.prototype.hasOwnProperty.call(refs, key)) return null;
    var ref = refs[key];
    var safe = safeUrl(ref.url);
    if (safe === null) return null;

    // The label itself must not contain a nested link.
    var title = ref.title ? ' title="' + esc(ref.title) + '"' : '';
    if (isImage) {
      var alt = plainLabel(label).replace(/\s+/g, ' ').trim();
      return {
        html: '<img src="' + esc(safe) + '" alt="' + esc(alt) + '"' + title + '>',
        next: end
      };
    }

    var labelHtml = renderInlineRaw(label,
      { noLinks: true, refs: refs }, depth + 1);
    return {
      html: '<a href="' + esc(safe) + '"' + title + '>' + labelHtml + '</a>',
      next: end
    };
  }

  function parseLinkOrImage(s, i, isImage, opts, depth, scan) {
    var labelStart = isImage ? i + 2 : i + 1;
    var labelEnd = findLabelEnd(s, labelStart, scan, i);
    if (labelEnd < 0) return null;
    if (s.charAt(labelEnd + 1) !== '(') return null;
    var open = labelEnd + 1;
    var close = findParenEnd(s, open, scan, i);
    if (close < 0) return null;

    var raw = s.slice(i, close + 1);
    var target = parseTarget(s.slice(open + 1, close));
    if (!target) return null;

    var safe = safeUrl(target.url);
    if (safe === null) {
      return { html: esc(raw), next: close + 1 };
    }

    var label = s.slice(labelStart, labelEnd);
    var title = target.title ? ' title="' + esc(target.title) + '"' : '';

    if (isImage) {
      var alt = plainLabel(label).replace(/\s+/g, ' ').trim();
      return {
        html: '<img src="' + esc(safe) + '" alt="' + esc(alt) + '"' + title + '>',
        next: close + 1
      };
    }

    var labelHtml = renderInlineRaw(label,
      { noLinks: true, refs: opts.refs }, depth + 1);
    return {
      html: '<a href="' + esc(safe) + '"' + title + '>' + labelHtml + '</a>',
      next: close + 1
    };
  }

  /* ------------------------------------------------------------ block helpers */

  function isThematicBreak(line) {
    var m = /^ {0,3}(.*)$/.exec(line);
    if (!m) return false;
    var t = m[1].trim();
    if (t.length < 3) return false;
    if (/^(\*[ \t]*){3,}$/.test(t)) return true;
    if (/^(-[ \t]*){3,}$/.test(t)) return true;
    if (/^(_[ \t]*){3,}$/.test(t)) return true;
    return false;
  }

  function matchListMarker(line) {
    var m = /^( {0,3})([-+*]|(\d{1,9})([.)]))([ \t]+|$)(.*)$/.exec(line);
    if (!m) return null;
    var spaces = m[5];
    var rest = m[6];
    var pad;
    if (spaces.length >= 1 && spaces.length <= 4) {
      pad = spaces.length;
    } else {
      pad = 1;
      if (spaces.length > 4) rest = spaces.slice(1) + rest;
    }
    var bullet = m[3] === undefined;
    return {
      indent: m[1].length,
      marker: m[2],
      ordered: !bullet,
      bullet: bullet ? m[2] : '',
      delim: bullet ? '' : m[4],
      start: bullet ? 1 : parseInt(m[3], 10),
      content: rest,
      contentIndent: m[1].length + m[2].length + pad
    };
  }

  function isBlockStartLine(line) {
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) return true;
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) return true;
    if (/^ {0,3}>/.test(line)) return true;
    if (isThematicBreak(line)) return true;
    var m = matchListMarker(line);
    if (m) return !m.ordered || m.start === 1;
    return false;
  }

  // Lazy continuation only makes sense after a paragraph-ish line: a heading,
  // fence, thematic break, nested quote or code line ends the quoted block.
  function canLazyQuoteContinuation(last) {
    if (BLANK_RE.test(last)) return false;
    if (/^ {0,3}(`{3,}|~{3,})/.test(last)) return false;
    if (/^ {0,3}#{1,6}(?:[ \t]|$)/.test(last)) return false;
    if (/^ {0,3}>/.test(last)) return false;
    if (/^ {0,3}=+[ \t]*$/.test(last)) return false;
    if (/^ {4}/.test(last)) return false;
    return !isThematicBreak(last);
  }

  /* --------------------------------------------------------------- tables */

  function splitTableRow(line) {
    var s = String(line == null ? '' : line).trim();
    if (!s) return [];
    if (s.charAt(0) === '|') s = s.slice(1);
    if (s.length > 0 && s.charAt(s.length - 1) === '|') {
      var backslashes = 0;
      var k = s.length - 2;
      while (k >= 0 && s.charAt(k) === '\\') {
        backslashes++;
        k--;
      }
      if (backslashes % 2 === 0) s = s.slice(0, -1);
    }

    var cells = [];
    var buf = '';
    var i = 0;
    while (i < s.length) {
      var c = s.charAt(i);
      if (c === '\\' && i + 1 < s.length) {
        buf += c + s.charAt(i + 1);
        i += 2;
        continue;
      }
      if (c === '`') {
        var run = countRun(s, i, '`');
        var codeClose = findCodeClose(s, i + run, run);
        if (codeClose >= 0) {
          buf += s.slice(i, codeClose + run);
          i = codeClose + run;
          continue;
        }
        buf += s.slice(i, i + run);
        i += run;
        continue;
      }
      if (c === '|') {
        cells.push(buf.trim());
        buf = '';
        i++;
        continue;
      }
      buf += c;
      i++;
    }
    cells.push(buf.trim());
    return cells;
  }

  function parseTableDelims(line) {
    if (String(line).indexOf('|') < 0) return null;
    if (!/^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/.test(line)) return null;
    var cells = splitTableRow(line);
    if (!cells.length) return null;
    var aligns = [];
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      if (!/^:?-+:?$/.test(cell)) return null;
      var left = cell.charAt(0) === ':';
      var right = cell.charAt(cell.length - 1) === ':';
      aligns.push(left && right ? 'center' : left ? 'left' : right ? 'right' : '');
    }
    return aligns;
  }

  function isTableHeaderAt(lines, i) {
    if (i + 1 >= lines.length) return false;
    if (String(lines[i]).indexOf('|') < 0) return false;
    var aligns = parseTableDelims(lines[i + 1]);
    if (!aligns) return false;
    var header = splitTableRow(lines[i]);
    return header.length > 0 && header.length === aligns.length;
  }

  function alignAttr(align) {
    return align ? ' style="text-align:' + align + '"' : '';
  }

  function renderTable(lines, i, ctx) {
    var header = splitTableRow(lines[i]);
    var aligns = parseTableDelims(lines[i + 1]);
    if (!aligns || header.length === 0 || header.length !== aligns.length) return null;

    var rows = [];
    var j = i + 2;
    while (j < lines.length) {
      var line = lines[j];
      if (BLANK_RE.test(line)) break;
      if (isBlockStartLine(line)) break;
      rows.push(splitTableRow(line));
      j++;
    }

    var headerHtml = '<tr>';
    for (var h = 0; h < header.length; h++) {
      headerHtml += '<th' + alignAttr(aligns[h]) + '>' +
        renderInlineRaw(header[h], { refs: ctx.refs }, 0) + '</th>';
    }
    headerHtml += '</tr>';

    var bodyRows = [];
    for (var r = 0; r < rows.length; r++) {
      var cells = rows[r].slice(0, header.length);
      while (cells.length < header.length) cells.push('');
      var rowHtml = '<tr>';
      for (var c = 0; c < cells.length; c++) {
        rowHtml += '<td' + alignAttr(aligns[c]) + '>' +
          renderInlineRaw(cells[c], { refs: ctx.refs }, 0) + '</td>';
      }
      rowHtml += '</tr>';
      bodyRows.push(rowHtml);
    }

    var html = '<table>\n<thead>\n' + headerHtml + '\n</thead>';
    if (bodyRows.length) {
      html += '\n<tbody>\n' + bodyRows.join('\n') + '\n</tbody>';
    }
    html += '\n</table>';
    return { html: html, next: j };
  }

  /* ---------------------------------------------------------------- lists */

  function renderList(lines, start, ctx, depth) {
    var first = matchListMarker(lines[start]);
    var ordered = first.ordered;
    var bulletChar = first.bullet;
    var delim = first.delim;
    var listIndent = first.indent;
    var startNumber = first.start;
    var items = [];
    var loose = false;
    var i = start;

    while (i < lines.length) {
      var marker = matchListMarker(lines[i]);
      if (!marker || marker.indent !== listIndent || marker.ordered !== ordered) break;
      if (ordered ? marker.delim !== delim : marker.bullet !== bulletChar) break;

      var itemLines = [marker.content];
      var contentIndent = marker.contentIndent;
      i++;
      var blankRun = 0;
      var blankInside = false;

      while (i < lines.length) {
        var line = lines[i];
        if (BLANK_RE.test(line)) {
          itemLines.push('');
          blankRun++;
          i++;
          continue;
        }

        var nextMarker = matchListMarker(line);
        if (nextMarker && nextMarker.indent === listIndent) break;

        var lead = countLeadingSpaces(line);
        if (lead > listIndent && lead >= 2) {
          if (blankRun > 0) blankInside = true;
          itemLines.push(line.slice(Math.min(lead, contentIndent)));
          blankRun = 0;
          i++;
          continue;
        }

        if (blankRun === 0 && !isBlockStartLine(line)) {
          itemLines.push(line.replace(/^[ \t]+/, ''));
          i++;
          continue;
        }
        break;
      }

      var following = i < lines.length ? matchListMarker(lines[i]) : null;
      var continues = !!following &&
        following.indent === listIndent &&
        following.ordered === ordered &&
        (ordered ? following.delim === delim : following.bullet === bulletChar);

      if (blankRun > 0 && continues) loose = true;
      if (blankInside) loose = true;

      while (itemLines.length && BLANK_RE.test(itemLines[itemLines.length - 1])) itemLines.pop();
      while (itemLines.length && BLANK_RE.test(itemLines[0])) itemLines.shift();

      var task = null;
      if (itemLines.length) {
        var taskMatch = /^\[([ xX])\](?:[ \t]+|$)/.exec(itemLines[0]);
        if (taskMatch) {
          task = taskMatch[1].toLowerCase() === 'x';
          itemLines[0] = itemLines[0].slice(taskMatch[0].length);
        }
      }

      items.push({ lines: itemLines, task: task });
      if (!continues) break;
    }

    var hasTask = false;
    for (var t = 0; t < items.length; t++) {
      if (items[t].task !== null) hasTask = true;
    }

    var tag = ordered ? 'ol' : 'ul';
    var open = '<' + tag +
      (hasTask ? ' class="contains-task-list"' : '') +
      (ordered && startNumber !== 1 ? ' start="' + startNumber + '"' : '') + '>';
    var html = [open];

    for (var k = 0; k < items.length; k++) {
      var item = items[k];
      var body = renderBlocks(item.lines, ctx, !loose, depth + 1);
      var liClass = '';
      if (item.task !== null) {
        liClass = ' class="task-list-item"';
        var box = '<input class="task-list-item-checkbox" type="checkbox" disabled' +
          (item.task ? ' checked' : '') + '> ';
        if (body.indexOf('<p>') === 0) {
          body = '<p>' + box + body.slice(3);
        } else {
          body = box + body;
        }
      }
      html.push('<li' + liClass + '>' + body + '</li>');
    }

    html.push('</' + tag + '>');
    return { html: html.join('\n'), next: i };
  }

  /* --------------------------------------------------------------- blocks */

  function isClosingFence(line, fenceChar, fenceLen) {
    var m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    return !!m && m[1].charAt(0) === fenceChar && m[1].length >= fenceLen;
  }

  // CommonMark strips up to the opening fence's indentation from each content
  // line, so an indented fence keeps GitHub's code alignment.
  function stripFenceIndent(line, count) {
    var n = 0;
    while (n < count && line.charAt(n) === ' ') n++;
    return line.slice(n);
  }

  // A reference definition is only recognised at the start of a line, outside
  // fenced/indented code. The line itself is removed from the rendered output.
  function parseReferenceDefinition(line) {
    var m = /^ {0,3}\[([^\[\]]+)\]:[ \t]*(.*?)[ \t]*$/.exec(line);
    if (!m) return null;
    var id = m[1];
    // Footnote definitions are intentionally left as plain text (VSCode does
    // not render them by default), never as link-reference definitions.
    if (!id || id.charAt(0) === '^') return null;
    if (!m[2]) return null;
    var target = parseTarget(m[2]);
    if (!target || target.url === '') return null;
    return { id: normalizeRefId(id), url: target.url, title: target.title };
  }

  function collectReferences(lines) {
    var refs = Object.create(null);
    var fenceChar = '';
    var fenceLen = 0;

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (fenceChar) {
        if (isClosingFence(line, fenceChar, fenceLen)) fenceChar = '';
        continue;
      }
      var fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence && !(fence[1].charAt(0) === '`' && fence[2].indexOf('`') >= 0)) {
        fenceChar = fence[1].charAt(0);
        fenceLen = fence[1].length;
        continue;
      }
      if (/^ {4}/.test(line)) continue;

      var def = parseReferenceDefinition(line);
      if (!def) continue;
      lines[i] = '';
      var safe = safeUrl(def.url);
      if (safe && def.id && !Object.prototype.hasOwnProperty.call(refs, def.id)) {
        refs[def.id] = { url: safe, title: def.title };
      }
    }
    return refs;
  }

  function codeHtml(codeLines) {
    if (!codeLines.length) return '';
    return esc(codeLines.join('\n')) + '\n';
  }

  function languageClass(info) {
    if (!info) return '';
    var lang = info.split(/[ \t]+/)[0];
    if (!lang) return '';
    return ' class="language-' + esc(lang) + '"';
  }

  function joinParagraph(paragraphLines) {
    var parts = [];
    for (var k = 0; k < paragraphLines.length; k++) {
      var raw = paragraphLines[k];
      if (k === paragraphLines.length - 1) {
        parts.push(raw.replace(/[ \t]+$/, ''));
        break;
      }
      var hard = false;
      var backslashes = /\\+$/.exec(raw);
      if (backslashes && backslashes[0].length % 2 === 1) {
        raw = raw.slice(0, -1);
        hard = true;
      } else {
        var trail = /[ \t]+$/.exec(raw);
        if (trail && trail[0].replace(/[^ ]/g, '').length >= 2) hard = true;
      }
      parts.push(raw.replace(/[ \t]+$/, '') + (hard ? HARD_BREAK : ' '));
    }
    return parts.join('');
  }

  function renderBlocks(lines, ctx, tight, depth) {
    if (depth > 60) return '<p>' + esc(lines.join('\n')) + '</p>';

    var out = [];
    var i = 0;

    while (i < lines.length) {
      var line = lines[i];
      if (BLANK_RE.test(line)) {
        i++;
        continue;
      }

      // Fenced code block (``` or ~~~), unclosed runs to end of input.
      var fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fenceMatch && !(fenceMatch[1].charAt(0) === '`' && fenceMatch[2].indexOf('`') >= 0)) {
      var fenceChar = fenceMatch[1].charAt(0);
      var fenceLen = fenceMatch[1].length;
      var info = fenceMatch[2].trim();
      var fenceIndent = fenceMatch[0].length - fenceMatch[0].replace(/^ +/, '').length;
      var codeLines = [];
      i++;
      while (i < lines.length) {
        if (isClosingFence(lines[i], fenceChar, fenceLen)) {
          i++;
          break;
        }
        codeLines.push(stripFenceIndent(lines[i], fenceIndent));
        i++;
      }
        out.push('<pre><code' + languageClass(info) + '>' +
          codeHtml(codeLines) + '</code></pre>');
        continue;
      }

      // ATX heading
      var headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
      if (headingMatch) {
        var level = headingMatch[1].length;
        var headingText = headingMatch[2] == null ? '' : headingMatch[2];
        headingText = headingText.replace(/[ \t]+#+[ \t]*$/, '').trim();
        out.push(makeHeading(level, headingText, ctx));
        i++;
        continue;
      }

      // Thematic break
      if (isThematicBreak(line)) {
        out.push('<hr>');
        i++;
        continue;
      }

      // Blockquote (nested; supports lazy paragraph continuation).
      if (/^ {0,3}>/.test(line)) {
        var quoteLines = [];
        while (i < lines.length) {
          var quoteMatch = /^ {0,3}>[ \t]?(.*)$/.exec(lines[i]);
          if (quoteMatch) {
            quoteLines.push(quoteMatch[1]);
            i++;
            continue;
          }
          var q = lines[i];
          if (!BLANK_RE.test(q) && quoteLines.length > 0 &&
              canLazyQuoteContinuation(quoteLines[quoteLines.length - 1]) &&
              !isBlockStartLine(q)) {
            quoteLines.push(q);
            i++;
            continue;
          }
          break;
        }
        var quoteHtml = renderBlocks(quoteLines, ctx, false, depth + 1);
        out.push(quoteHtml
          ? '<blockquote>\n' + quoteHtml + '\n</blockquote>'
          : '<blockquote></blockquote>');
        continue;
      }

      // List
      if (matchListMarker(line)) {
        var listResult = renderList(lines, i, ctx, depth);
        out.push(listResult.html);
        i = listResult.next;
        continue;
      }

      // Indented code block
      if (/^ {4}/.test(line)) {
        var indentedLines = [];
        while (i < lines.length) {
          if (/^ {4}/.test(lines[i])) {
            indentedLines.push(lines[i].slice(4));
            i++;
          } else if (BLANK_RE.test(lines[i])) {
            indentedLines.push('');
            i++;
          } else {
            break;
          }
        }
        while (indentedLines.length && BLANK_RE.test(indentedLines[indentedLines.length - 1])) {
          indentedLines.pop();
        }
        out.push('<pre><code>' + codeHtml(indentedLines) + '</code></pre>');
        continue;
      }

      // GFM table
      if (isTableHeaderAt(lines, i)) {
        var table = renderTable(lines, i, ctx);
        if (table) {
          out.push(table.html);
          i = table.next;
          continue;
        }
      }

      // Paragraph, possibly promoted to a setext heading.
      var paragraph = [];
      var setextLevel = 0;
      while (i < lines.length) {
        var pLine = lines[i];
        if (BLANK_RE.test(pLine)) break;
        if (paragraph.length > 0) {
          var setextMatch = /^ {0,3}(=+|-+)[ \t]*$/.exec(pLine);
          if (setextMatch) {
            setextLevel = setextMatch[1].charAt(0) === '=' ? 1 : 2;
            i++;
            break;
          }
          if (isBlockStartLine(pLine)) break;
          if (isTableHeaderAt(lines, i)) break;
        }
        paragraph.push(pLine);
        i++;
      }

      if (!paragraph.length) {
        i++;
        continue;
      }

      if (setextLevel) {
        out.push(makeHeading(setextLevel,
          paragraph.map(function (p) { return p.replace(/[ \t]+$/, ''); }).join(' '),
          ctx));
      } else {
        var paragraphHtml = renderInlineRaw(joinParagraph(paragraph),
          { refs: ctx.refs }, 0);
        out.push(tight ? paragraphHtml : '<p>' + paragraphHtml + '</p>');
      }
    }

    return out.join('\n');
  }

  /* ------------------------------------------------------------ public API */

  /* ------------------------------------------------- 引用链接点击兜底（P2-08）
   * 引用渲染成 `<a class="kb-cite" ... href="#">`：浏览器默认行为是跳回页首，
   * 把滚动位置和阅读状态一起打乱（各视图虽然都自己处理了点击，但总有没挂
   * 处理器的地方，例如正文预览）。这里在 document 捕获阶段兜一次底：只
   * preventDefault，不 stopPropagation，视图自己的跳转照常执行。
   */
  var citeClickGuard = false;

  function guardCiteClicks() {
    if (citeClickGuard) return;
    if (typeof document === 'undefined' || !document ||
        typeof document.addEventListener !== 'function') return;
    citeClickGuard = true;
    document.addEventListener('click', function (ev) {
      var node = ev && ev.target;
      var steps = 0;
      while (node && steps < 12) {
        if (node.classList && typeof node.classList.contains === 'function' &&
            node.classList.contains('kb-cite')) {
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          return;
        }
        node = node.parentNode;
        steps += 1;
      }
    }, true);
  }

  function render(markdown) {
    guardCiteClicks();
    var src = markdown == null ? '' : String(markdown);
    src = src.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    src = src.split(HARD_BREAK).join('').replace(/\u0000/g, '');
    if (!src.trim()) return '';
    var lines = src.split('\n');
    var refs = collectReferences(lines);
    var ctx = { slugs: Object.create(null), refs: refs };
    return renderBlocks(lines, ctx, false, 0);
  }

  function renderInline(text) {
    guardCiteClicks();
    var src = text == null ? '' : String(text);
    src = src.replace(/\r\n?/g, '\n').split(HARD_BREAK).join('');
    return renderInlineRaw(src, {}, 0);
  }

  return {
    render: render,
    renderInline: renderInline
  };
})();


    /* ---- 20-common.js · KBApi / KBUI（共享层） ---- */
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


    /* ---- 30-data.js · KBViews（资料 / 笔记 / 学习线 / 搜索） ---- */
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


    /* ---- 40-shell.js · KBShell（面板外壳 / 概览 / 设置） ---- */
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


    /* ---- 45-reader.js · KBReader（内嵌 PDF 阅读器） ---- */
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


    /* ---- 46-agent.js · KBAgentUI（对话页：状态条 / 存笔记 / turn 提示） ---- */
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


    /* ---- 47-learning.js · KBLearning（学习域图谱 / 联合训练展示） ---- */
/**
 * 知识管家 · 独立学习脉络图（展示层）
 *
 * 依赖：构建作用域里的 React；KBUI 仅用于可选的文案翻译。
 * 边界：不读取 KBApi、不请求网络、不修改学习线。所有数据与打开动作都由 props 注入。
 * 集成：KBLearning.Graph；DTO 与回调见 docs/LEARNING-UI.md。
 */
var KBLearning = (function () {
  'use strict';

  var h = React.createElement;
  var useState = React.useState;
  var useRef = React.useRef;
  var STATUS = {
    not_started: '未开始',
    learning: '学习中',
    review: '待复习',
    mastered: '已掌握'
  };
  var TRAINING_STATUS = {
    complete: '联合训练已完成',
    partial: '联合训练部分完成',
    failed: '联合训练未应用',
    rolled_back: '联合训练已回滚',
    pending: '联合训练待确认'
  };
  var CHANGE_STATUS = {
    applied: '已应用',
    failed: '应用失败',
    rolled_back: '已回滚',
    pending: '待确认',
    skipped: '未执行'
  };
  var EVIDENCE_KIND = {
    training: '训练证据',
    note: '笔记',
    citation: '引用',
    pdf: 'PDF'
  };

  function T(key, fallback) {
    if (typeof KBUI !== 'undefined' && KBUI && typeof KBUI.t === 'function') {
      return KBUI.t(key, fallback);
    }
    return fallback;
  }

  function text(value, fallback) {
    if (value === undefined || value === null || value === '') return fallback || '';
    return String(value);
  }

  function array(value) {
    return Array.isArray(value) ? value : [];
  }

  function token(value, fallback) {
    var normalized = text(value, fallback || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    return normalized || fallback || '';
  }

  function status(value) {
    var key = token(value, 'not_started');
    if (key === 'in_progress' || key === 'active') key = 'learning';
    if (key === 'needs_review' || key === 'due_review') key = 'review';
    if (key === 'done' || key === 'complete') key = 'mastered';
    return STATUS[key] ? key : 'not_started';
  }

  function statusText(value) {
    var key = status(value);
    return STATUS[key] || text(value, STATUS.not_started);
  }

  function changeStatus(value) {
    var key = token(value, 'pending');
    return CHANGE_STATUS[key] ? key : 'pending';
  }

  function trainingStatus(value) {
    var key = token(value, 'pending');
    if (key === 'success' || key === 'applied') key = 'complete';
    if (key === 'partial_failure' || key === 'partially_applied') key = 'partial';
    if (key === 'rollback' || key === 'reverted') key = 'rolled_back';
    return TRAINING_STATUS[key] ? key : 'pending';
  }

  function evidenceKind(value) {
    var key = token(value, 'training');
    if (key === 'reference' || key === 'citation_pdf') key = 'citation';
    if (key === 'score' || key === 'example') key = 'pdf';
    return EVIDENCE_KIND[key] ? key : 'training';
  }

  function normalizePattern(raw) {
    var source = raw && typeof raw === 'object' ? raw : {};
    return Object.assign({}, source, {
      id: text(source.id, 'pattern'),
      title: text(source.title, T('learning.pattern.untitled', '未命名 practical pattern')),
      description: text(source.description, ''),
      meta: text(source.meta, '')
    });
  }

  function normalizeRelation(raw) {
    var source = raw && typeof raw === 'object' ? raw : {};
    if (typeof raw === 'string') source = { type: raw, label: raw };
    var type = token(source.type, 'direct');
    return {
      type: type,
      label: text(source.label, type === 'derived' ? '派生关联' : '直接训练')
    };
  }

  function normalizeEvidence(raw, index) {
    var source = raw && typeof raw === 'object' ? raw : {};
    var kind = evidenceKind(source.kind);
    return Object.assign({}, source, {
      id: text(source.id, 'evidence-' + (index + 1)),
      kind: kind,
      label: text(source.label, EVIDENCE_KIND[kind]),
      detail: text(source.detail, '')
    });
  }

  function normalizeDomains(rawDomains) {
    var used = {};
    return array(rawDomains).map(function (raw, index) {
      var source = raw && typeof raw === 'object' ? raw : {};
      var baseId = text(source.id, 'domain-' + (index + 1));
      var id = baseId;
      var suffix = 2;
      while (used[id]) {
        id = baseId + '-' + suffix;
        suffix += 1;
      }
      used[id] = true;
      var progressSource = token(source.progressSource, 'direct') === 'derived' ? 'derived' : 'direct';
      return Object.assign({}, source, {
        id: id,
        label: text(source.label, T('learning.domain.untitled', '未命名学习域') + ' ' + (index + 1)),
        status: status(source.status),
        summary: text(source.summary, ''),
        progressSource: progressSource,
        progressLabel: text(source.progressLabel, ''),
        relation: normalizeRelation(source.relation),
        evidence: array(source.evidence).map(normalizeEvidence)
      });
    });
  }

  function normalizeTraining(raw, domains) {
    if (!raw || typeof raw !== 'object') return null;
    var overall = trainingStatus(raw.status);
    var changes = array(raw.changes).map(function (rawChange, index) {
      var source = rawChange && typeof rawChange === 'object' ? rawChange : {};
      var domainId = text(source.domainId, '');
      var domain = domains.find(function (item) { return item.id === domainId; });
      return Object.assign({}, source, {
        id: text(source.id, 'change-' + (index + 1)),
        domainId: domainId,
        label: text(source.label, domain ? domain.label : T('learning.domain.unknown', '未知学习域')),
        from: source.from === undefined || source.from === null ? '' : status(source.from),
        to: source.to === undefined || source.to === null ? '' : status(source.to),
        status: changeStatus(source.status),
        message: text(source.message, '')
      });
    });
    return Object.assign({}, raw, {
      title: text(raw.title, T('learning.training.title', '联合训练结果')),
      status: overall,
      summary: text(raw.summary, TRAINING_STATUS[overall]),
      changes: changes
    });
  }

  function StatusBadge(props) {
    var value = status(props.status);
    return h(
      'span',
      { className: 'kb-learning-badge kb-learning-status-' + value },
      T('learning.status.' + value, STATUS[value])
    );
  }

  function progressText(domain) {
    var base = domain.progressSource === 'derived'
      ? T('learning.progress.derived', '派生进度')
      : T('learning.progress.direct', '直接训练进度');
    return domain.progressLabel ? base + ' · ' + domain.progressLabel : base;
  }

  function positionAt(index, count) {
    var angle = (-90 + index * 360 / Math.max(count, 1)) * Math.PI / 180;
    return {
      x: 500 + Math.cos(angle) * 350,
      y: 310 + Math.sin(angle) * 220
    };
  }

  function nodeStyle(position, expanded) {
    if (expanded) return undefined;
    return {
      left: position.x / 10 + '%',
      top: position.y / 6.2 + '%'
    };
  }

  function renderLegend() {
    return h(
      'div',
      { className: 'kb-learning-legend', 'aria-label': T('learning.legend', '图例') },
      h(
        'div',
        { className: 'kb-learning-legend-statuses' },
        Object.keys(STATUS).map(function (key) {
          return h(StatusBadge, { key: key, status: key });
        })
      ),
      h(
        'div',
        { className: 'kb-learning-legend-relations' },
        h('span', { className: 'kb-learning-line-sample kb-learning-line-direct', 'aria-hidden': 'true' }),
        h('span', null, T('learning.relation.direct', '直接关系')),
        h('span', { className: 'kb-learning-line-sample kb-learning-line-derived', 'aria-hidden': 'true' }),
        h('span', null, T('learning.relation.derived', '派生关系'))
      )
    );
  }

  function renderPattern(pattern, onSelectPattern) {
    var children = [
      h('span', { key: 'kind', className: 'kb-learning-pattern-kind' }, 'practical pattern'),
      h('strong', { key: 'title' }, pattern.title),
      pattern.description ? h('span', { key: 'description', className: 'kb-learning-pattern-description' }, pattern.description) : null,
      pattern.meta ? h('span', { key: 'meta', className: 'kb-learning-pattern-meta' }, pattern.meta) : null
    ];
    var className = 'kb-learning-pattern';
    if (typeof onSelectPattern === 'function') {
      return h(
        'button',
        {
          type: 'button',
          className: className + ' kb-learning-is-actionable',
          'data-pattern-id': pattern.id,
          onClick: function () { onSelectPattern(pattern); }
        },
        children
      );
    }
    return h('div', { className: className, 'data-pattern-id': pattern.id }, children);
  }

  function renderEvidence(props, pattern, domain) {
    var evidence = domain.evidence;
    return h(
      'section',
      {
        className: 'kb-learning-detail',
        'aria-label': domain.label + ' · ' + T('learning.evidence.title', '训练证据'),
        'aria-live': 'polite'
      },
      h(
        'div',
        { className: 'kb-learning-detail-head' },
        h('h3', null, domain.label + ' · ' + T('learning.evidence.title', '训练证据')),
        h(StatusBadge, { status: domain.status })
      ),
      h('p', { className: 'kb-learning-detail-meta' }, progressText(domain) + ' · ' + domain.relation.label),
      domain.summary ? h('p', { className: 'kb-learning-detail-summary' }, domain.summary) : null,
      evidence.length ? h(
        'ul',
        { className: 'kb-learning-evidence-list' },
        evidence.map(function (item) {
          var callback = null;
          if (item.kind === 'note' && typeof props.onOpenNote === 'function') callback = props.onOpenNote;
          else if (item.kind === 'citation' && typeof props.onOpenCitation === 'function') callback = props.onOpenCitation;
          else if (item.kind === 'pdf' && typeof props.onOpenPdf === 'function') callback = props.onOpenPdf;
          else if (typeof props.onOpenEvidence === 'function') callback = props.onOpenEvidence;
          var context = { pattern: pattern, domain: domain, kind: item.kind };
          var content = [
            h('span', { key: 'kind', className: 'kb-learning-evidence-kind' }, T('learning.evidence.' + item.kind, EVIDENCE_KIND[item.kind])),
            h('span', { key: 'label', className: 'kb-learning-evidence-label' }, item.label),
            item.detail ? h('span', { key: 'detail', className: 'kb-learning-evidence-detail' }, item.detail) : null
          ];
          return h(
            'li',
            { key: item.id },
            callback ? h(
              'button',
              {
                type: 'button',
                className: 'kb-learning-evidence kb-learning-is-actionable',
                'data-evidence-id': item.id,
                'data-evidence-kind': item.kind,
                onClick: function () { callback(item, context); }
              },
              content
            ) : h(
              'div',
              {
                className: 'kb-learning-evidence',
                'data-evidence-id': item.id,
                'data-evidence-kind': item.kind
              },
              content
            )
          );
        })
      ) : h('p', { className: 'kb-learning-detail-empty' }, T('learning.evidence.empty', '这个学习域还没有训练证据。'))
    );
  }

  function renderTraining(training) {
    if (!training) return null;
    return h(
      'section',
      {
        className: 'kb-learning-training kb-learning-training-' + training.status,
        'data-training-status': training.status,
        'aria-label': training.title,
        'aria-live': 'polite'
      },
      h('h3', null, training.title),
      h('p', { className: 'kb-learning-training-summary', role: 'status' }, training.summary),
      training.changes.length ? h(
        'ul',
        { className: 'kb-learning-change-list' },
        training.changes.map(function (change) {
          var transition = change.from && change.to
            ? statusText(change.from) + (change.to !== change.from ? ' → ' + statusText(change.to) : '')
            : (change.from || change.to
              ? statusText(change.from || change.to)
              : T('learning.training.no_transition', '状态未变化'));
          return h(
            'li',
            {
              key: change.id,
              className: 'kb-learning-change kb-learning-change-' + change.status,
              'data-change-domain': change.domainId,
              'data-change-status': change.status
            },
            h(
              'div',
              { className: 'kb-learning-change-head' },
              h('strong', null, change.label),
              h('span', { className: 'kb-learning-change-transition' }, transition),
              h('span', { className: 'kb-learning-change-status' }, T('learning.change.' + change.status, CHANGE_STATUS[change.status]))
            ),
            change.message ? h('p', { className: 'kb-learning-change-message' }, change.message) : null
          );
        })
      ) : null
    );
  }

  function renderEmpty(props, pattern) {
    var title = props.title || T('learning.title', '学习脉络');
    var message = props.emptyMessage || (pattern
      ? T('learning.empty.domains', '这个 practical pattern 还没有关联学习域。')
      : T('learning.empty', '还没有可显示的学习脉络。'));
    return h(
      'section',
      { className: 'kb-learning ' + text(props.className, ''), 'aria-label': title },
      h('div', { className: 'kb-learning-empty', role: 'status' },
        h('h2', null, pattern ? pattern.title : title),
        h('p', null, message)
      )
    );
  }

  // ---------- 真实 API DTO 适配（纯函数，便于测试） ----------
  //
  // daemon 的 /learning/* DTO（Domain / Concept / DomainProgress / TrainingEvent）
  // 在这里收敛成 Graph 的展示 DTO；网络请求与撤销动作在 30-data.js 的视图里，
  // 组件本身仍然不读 KBApi、不发请求。

  var LEVEL_TO_STATUS = {
    unassessed: 'not_started',
    introduced: 'learning',
    developing: 'learning',
    practicing: 'review',
    secure: 'mastered',
    mastered: 'mastered'
  };
  var RELATION_LABEL = {
    part_of: '组成关系',
    prerequisite: '前置关系',
    related: '相关关系',
    instantiates: '实例化',
    assesses: '测评',
    trains_with: '联合训练'
  };

  function percent(score) {
    var number = Number(score);
    if (!isFinite(number)) return '—';
    return Math.round(Math.max(0, Math.min(1, number)) * 100) + '%';
  }

  function statusFromScore(score, level) {
    var key = token(level, '');
    if (LEVEL_TO_STATUS[key]) return LEVEL_TO_STATUS[key];
    var number = Number(score);
    if (!isFinite(number)) return 'not_started';
    if (number >= 0.95) return 'mastered';
    if (number >= 0.75) return 'review';
    if (number >= 0.25) return 'learning';
    return 'not_started';
  }

  function relationLabel(type) {
    var key = token(type, '');
    return RELATION_LABEL[key] || text(type, '直接训练');
  }

  function baseEvidence(kind, id, label, detail, extra) {
    return Object.assign({ id: id, kind: kind, label: label, detail: detail }, extra || {});
  }

  /** 训练事件 evidence JSON → 可点击的笔记/PDF/引用/训练证据。 */
  function evidenceFromRaw(raw, event, index) {
    if (!raw) return [];
    if (Array.isArray(raw)) {
      var collected = [];
      raw.forEach(function (item, i) {
        collected = collected.concat(evidenceFromRaw(item, event, index + '-' + i));
      });
      return collected;
    }
    var eventId = event && event.event_id ? event.event_id : 'event';
    var kind = event && event.kind ? event.kind : 'training';
    if (typeof raw === 'string') {
      return [baseEvidence('training', 'evt-' + eventId + '-' + index, raw, eventId)];
    }
    if (typeof raw !== 'object') return [];
    var noteId = raw.note_id || raw.noteId;
    var docId = raw.doc_id || raw.docId || raw.document_id;
    var slug = raw.slug || raw.doc_slug;
    var bookPage = raw.book_page || raw.bookPage || raw.page;
    var pdfPage = raw.pdf_page || raw.pdfPage;
    if (noteId) {
      return [baseEvidence('note', 'note-' + noteId + '-' + eventId, text(raw.label, '笔记 ' + noteId), text(raw.detail, raw.title || raw.quote || ''), {
        noteId: String(noteId),
        eventId: eventId
      })];
    }
    if (docId || slug) {
      var page = text(bookPage, '') || text(pdfPage, '');
      var evidenceKind = page ? 'pdf' : 'citation';
      return [baseEvidence(evidenceKind, 'doc-' + (docId || slug) + '-' + eventId, text(raw.label, text(raw.title, slug || docId)), text(raw.detail, page ? '书页 ' + page : ''), {
        docId: docId ? String(docId) : '',
        slug: slug ? String(slug) : '',
        bookPage: bookPage || '',
        pdfPage: pdfPage || '',
        title: text(raw.title, ''),
        eventId: eventId
      })];
    }
    var summary = raw.summary || raw.quote || raw.text || raw.detail;
    if (!summary) return [];
    return [baseEvidence('training', 'evt-' + eventId + '-' + index, String(summary), kind + ' · ' + eventId)];
  }

  function conceptEvidence(concept) {
    var metadata = concept && concept.metadata && typeof concept.metadata === 'object' ? concept.metadata : {};
    var out = evidenceFromRaw(metadata.evidence, { event_id: concept.concept_id, kind: 'concept' }, 'c');
    if (metadata.sources && metadata.sources.length) {
      array(metadata.sources).forEach(function (source, index) {
        out = out.concat(evidenceFromRaw({ slug: String(source).split('#')[0], label: String(source), book_page: String(source).indexOf('#p') >= 0 ? String(source).split('#p')[1] : '' }, { event_id: concept.concept_id, kind: 'citation' }, 's' + index));
      });
    }
    if (metadata.note_id || metadata.doc_id || metadata.slug) {
      out = out.concat(evidenceFromRaw(metadata, { event_id: concept.concept_id, kind: 'concept' }, 'm'));
    }
    return out;
  }

  function domainEvents(events, domainId) {
    return array(events).filter(function (event) {
      var source = event && event.source && typeof event.source === 'object' ? event.source : {};
      return source.domain_id === domainId;
    });
  }

  function adaptEvent(event) {
    var source = event && event.source && typeof event.source === 'object' ? event.source : {};
    var evidence = evidenceFromRaw(event && event.evidence, event, 'e');
    return {
      id: text(event && event.event_id, ''),
      kind: text(event && event.kind, 'practice'),
      conceptId: text(event && event.concept_id, ''),
      domainId: text(source.domain_id, ''),
      lineId: text(source.line_id, ''),
      occurredAt: text(event && (event.occurred_at || event.created_at), ''),
      reversedBy: text(event && event.reversed_by, ''),
      reverses: text(event && event.reverses_event_id, ''),
      evidence: evidence
    };
  }

  /**
   * 领域 DTO + 派生进度 + 成员概念 + 事件 → Graph 的 domain DTO。
   * progress 来自 GET /learning/domains/{id}/progress 或 graph.domain_progress。
   */
  function adaptDomain(domain, options) {
    var opts = options || {};
    var source = domain && typeof domain === 'object' ? domain : {};
    var progress = opts.progress && typeof opts.progress === 'object' ? opts.progress : null;
    var concepts = array(opts.concepts);
    var events = domainEvents(opts.events, source.domain_id);
    var score = progress ? progress.derived_score : null;
    var evidence = [];
    concepts.forEach(function (concept) {
      var items = conceptEvidence(concept);
      if (!items.length) {
        items = [baseEvidence('training', 'concept-' + text(concept.concept_id, ''), text(concept.title, '知识点'), text(concept.kind, 'concept'))];
      }
      evidence = evidence.concat(items);
    });
    events.forEach(function (event) {
      evidence = evidence.concat(evidenceFromRaw(event.evidence, event, 'd'));
    });
    var status = statusFromScore(score);
    return {
      id: text(source.domain_id, ''),
      label: text(source.title, text(source.slug, '未命名学习域')),
      status: status,
      progressSource: 'derived',
      progressLabel: percent(score) + ' · ' + concepts.length + ' 个知识点',
      summary: text(source.summary, concepts.length ? concepts.map(function (c) { return text(c.title, ''); }).filter(Boolean).slice(0, 3).join(' / ') : ''),
      relation: { type: 'derived', label: '域派生进度' },
      evidence: evidence.slice(0, 12)
    };
  }

  function adaptDomains(input) {
    var opts = input || {};
    var allConcepts = array(opts.concepts);
    var progressById = {};
    array(opts.progress).forEach(function (row) {
      if (row && row.domain_id) progressById[row.domain_id] = row;
    });
    return array(opts.domains)
      .map(function (domain) {
        var domainId = text(domain && domain.domain_id, '');
        var concepts = allConcepts.filter(function (concept) {
          return array(concept.domains).some(function (item) { return item && item.domain_id === domainId; });
        });
        return adaptDomain(domain, { progress: progressById[domainId], concepts: concepts, events: opts.events });
      })
      .filter(function (domain) { return !!domain.id; });
  }

  function adaptPattern(input) {
    var opts = input || {};
    var line = opts.line && typeof opts.line === 'object' ? opts.line : null;
    var domains = array(opts.domains);
    var selected = null;
    for (var i = 0; i < domains.length; i += 1) {
      if (domains[i].id === opts.selectedDomainId) selected = domains[i];
    }
    if (!selected && domains.length) selected = domains[0];
    var title = opts.title || (selected ? selected.label : '学习项目');
    var description = opts.description || (selected && selected.summary ? selected.summary : '');
    var meta = '';
    if (line && line.line_id) {
      meta = '学习线 ' + line.line_id + ' · ' + text(line.status, 'active');
      if (line.last_active_at) meta += ' · 最近 ' + text(line.last_active_at, '');
      if (!title) title = '学习线 ' + line.line_id;
    }
    return {
      id: line && line.line_id ? line.line_id : (selected ? 'domain:' + selected.id : 'learning'),
      title: title,
      description: description,
      meta: meta
    };
  }

  /** 联合训练逐域结果 → Graph 的 training DTO。失败与部分失败都保留原始 message。 */
  function adaptTraining(title, results) {
    var rows = array(results);
    var changes = rows.map(function (row, index) {
      var item = row && typeof row === 'object' ? row : {};
      return {
        id: text(item.id, 'change-' + (index + 1)),
        domainId: text(item.domainId, ''),
        label: text(item.label, text(item.domainId, '未知学习域')),
        // from/to 由调用方给可读文本（如「25%」「学习中」）；这里不再二次归一化，
        // 否则真实 API 的百分比会被当成未知状态。
        from: text(item.from, '—'),
        to: text(item.to, '—'),
        status: changeStatus(item.status),
        message: text(item.message, ''),
        eventId: text(item.eventId, ''),
        evidence: array(item.evidence)
      };
    });
    var applied = changes.filter(function (change) { return change.status === 'applied'; }).length;
    var failed = changes.filter(function (change) { return change.status === 'failed'; }).length;
    var overall = failed === 0 ? (changes.length ? 'complete' : 'failed') : applied === 0 ? 'failed' : 'partial';
    var summary;
    if (overall === 'complete') summary = '联合训练已完成：' + applied + ' 个学习域各写入 1 条原子训练事件。';
    else if (overall === 'partial') summary = '联合训练部分完成：' + applied + ' 个学习域已写入，' + failed + ' 个失败；失败域没有改进度。';
    else summary = '联合训练未应用：所有学习域都失败了，进度没有变化。';
    return {
      title: text(title, '联合训练结果'),
      status: overall,
      summary: summary,
      changes: changes
    };
  }

  /**
   * 公开组件。domain/evidence 回调接收保留原字段的规范化 DTO；组件自身不发请求。
   */
  function Graph(props) {
    props = props || {};
    var expandedState = useState(!!props.defaultExpanded);
    var expanded = expandedState[0];
    var setExpanded = expandedState[1];
    var selectedState = useState(null);
    var selectedId = selectedState[0];
    var setSelectedId = selectedState[1];
    var domainRefs = useRef([]);

    if (!props.data || !props.data.pattern || !array(props.data.domains).length) {
      return renderEmpty(props, props.data && props.data.pattern ? normalizePattern(props.data.pattern) : null);
    }

    var pattern = normalizePattern(props.data.pattern);
    var domains = normalizeDomains(props.data.domains);
    var training = normalizeTraining(props.data.training, domains);
    var requestedMax = parseInt(props.maxVisibleDomains, 10);
    var maxVisible = isFinite(requestedMax) && requestedMax > 0 ? Math.max(3, requestedMax) : 6;
    var visible = expanded ? domains : domains.slice(0, maxVisible);
    var selected = visible.find(function (domain) { return domain.id === selectedId; }) || visible[0];
    var positions = visible.map(function (_, index) { return positionAt(index, visible.length); });
    domainRefs.current = domainRefs.current.slice(0, visible.length);

    function selectDomain(domain, index) {
      setSelectedId(domain.id);
      if (typeof props.onSelectDomain === 'function') {
        props.onSelectDomain(domain, { pattern: pattern, index: index });
      }
    }

    function onDomainKeyDown(event, index) {
      var next = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % visible.length;
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + visible.length) % visible.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = visible.length - 1;
      if (next < 0) return;
      event.preventDefault();
      var target = domainRefs.current[next];
      if (target && typeof target.focus === 'function') target.focus();
    }

    var title = props.title || T('learning.title', '学习脉络');
    var subtitle = props.subtitle || pattern.description || T('learning.subtitle', '以 practical pattern 连接学习域，区分直接训练与派生进度。');
    var stageClass = 'kb-learning-stage' + (expanded ? ' kb-learning-stage-expanded' : '');
    var rootClass = 'kb-learning ' + text(props.className, '');

    return h(
      'section',
      { className: rootClass, 'aria-label': title },
      h(
        'header',
        { className: 'kb-learning-header' },
        h('div', { className: 'kb-learning-heading' },
          h('h2', null, title),
          h('p', null, subtitle)
        ),
        domains.length > maxVisible ? h(
          'button',
          {
            type: 'button',
            className: 'kb-btn kb-btn-sm kb-learning-expand',
            'aria-expanded': expanded,
            onClick: function () { setExpanded(!expanded); }
          },
          expanded
            ? T('learning.collapse', '折叠学习域') + ' · ' + maxVisible + '/' + domains.length
            : T('learning.expand', '展开全部学习域') + ' · ' + domains.length
        ) : null
      ),
      renderLegend(),
      domains.length > maxVisible && !expanded ? h(
        'p',
        { className: 'kb-learning-fold-note', role: 'status' },
        T('learning.fold_note', '大数据量已折叠，仅显示部分学习域。') + ' ' + visible.length + '/' + domains.length
      ) : null,
      h(
        'div',
        {
          className: stageClass,
          role: 'group',
          'aria-label': T('learning.graph.group', '学习脉络图：Tab 选择节点，方向键在学习域之间移动')
        },
        renderPattern(pattern, props.onSelectPattern),
        !expanded ? h(
          'svg',
          { className: 'kb-learning-edges', viewBox: '0 0 1000 620', 'aria-hidden': 'true', focusable: 'false' },
          visible.map(function (domain, index) {
            var point = positions[index];
            var derived = domain.progressSource === 'derived' || domain.relation.type === 'derived';
            return h('line', {
              key: domain.id,
              x1: 500,
              y1: 310,
              x2: point.x,
              y2: point.y,
              className: 'kb-learning-edge ' + (derived ? 'kb-learning-edge-derived' : 'kb-learning-edge-direct') + (selected.id === domain.id ? ' kb-learning-edge-selected' : ''),
              'data-relation-type': domain.relation.type,
              vectorEffect: 'non-scaling-stroke'
            });
          })
        ) : null,
        !expanded ? visible.map(function (domain, index) {
          var point = positions[index];
          return h(
            'span',
            {
              key: 'label-' + domain.id,
              className: 'kb-learning-edge-label',
              style: { left: (500 + (point.x - 500) * 0.58) / 10 + '%', top: (310 + (point.y - 310) * 0.58) / 6.2 + '%' }
            },
            domain.relation.label
          );
        }) : null,
        visible.map(function (domain, index) {
          return h(
            'button',
            {
              key: domain.id,
              type: 'button',
              ref: function (node) { domainRefs.current[index] = node; },
              className: 'kb-learning-node kb-learning-status-' + domain.status + (selected.id === domain.id ? ' kb-learning-node-selected' : ''),
              style: nodeStyle(positions[index], expanded),
              'data-domain-id': domain.id,
              'data-progress-source': domain.progressSource,
              'aria-pressed': selected.id === domain.id,
              'aria-label': domain.label + '，' + statusText(domain.status) + '，' + progressText(domain) + '，' + domain.relation.label,
              onClick: function () { selectDomain(domain, index); },
              onKeyDown: function (event) { onDomainKeyDown(event, index); }
            },
            h('span', { className: 'kb-learning-node-top' },
              h('strong', null, domain.label),
              h(StatusBadge, { status: domain.status })
            ),
            h('span', { className: 'kb-learning-node-relation' }, domain.relation.label),
            h('span', { className: 'kb-learning-node-progress' }, progressText(domain))
          );
        })
      ),
      renderEvidence(props, pattern, selected),
      renderTraining(training)
    );
  }

  return {
    Graph: Graph,
    // 真实 API DTO 适配：30-data.js 的 KBViews.Learning 调这些纯函数再渲染 Graph。
    adaptDomains: adaptDomains,
    adaptDomain: adaptDomain,
    adaptPattern: adaptPattern,
    adaptTraining: adaptTraining,
    adaptEvent: adaptEvent,
    statusFromScore: statusFromScore,
    percent: percent,
    relationLabel: relationLabel,
    evidenceFromRaw: evidenceFromRaw,
    STATUS: Object.assign({}, STATUS),
    TRAINING_STATUS: Object.assign({}, TRAINING_STATUS),
    CHANGE_STATUS: Object.assign({}, CHANGE_STATUS)
  };
})();


    // ---------- 侧栏图标（20x20 线性书本，currentColor） ----------
    function SidebarIcon(props) {
      var size = (props && typeof props.size === 'number' && props.size > 0 ? props.size : 20);
      var active = !!(props && props.active);
      return React.createElement(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 20 20',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
          style: { opacity: active ? 1 : 0.82 }
        },
        React.createElement('path', { d: 'M3 4.2h4.6c.9 0 1.6.7 1.6 1.6v10.1c0-.7-.6-1.3-1.3-1.3H3z' }),
        React.createElement('path', { d: 'M17 4.2h-4.6c-.9 0-1.6.7-1.6 1.6v10.1c0-.7.6-1.3 1.3-1.3H17z' }),
        React.createElement('path', { d: 'M10 5.8v10.1' })
      );
    }

    var KB_PANEL_ID = 'knowledge-butler';
    var KB_NS = 'knowledge-butler';

    function apply(ctx) {
      if (typeof KBUI !== 'undefined' && KBUI.ensureStyles) KBUI.ensureStyles();
      ctx.effect(function () {
        return ctx.locale.register(KB_NS, KB_LOCALE);
      }, 'knowledge-butler: dictionaries');
      var t = ctx.locale.bind(KB_NS);

      ctx.slots.inject('main', function () {
        return ctx.slots.register(
          {
            name: 'main',
            key: KB_PANEL_ID,
            locale: KB_NS,
            inject: function () {
              return { host: ctx };
            }
          },
          function (props) {
            return React.createElement(KBShell.App, Object.assign({}, props, { host: ctx }));
          }
        );
      });

      ctx.slots.inject('sidebar.panellist', function () {
        return ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: KB_PANEL_ID,
            order: 40,
            locale: KB_NS,
            label: function () {
              return t('label');
            }
          },
          function (props) {
            return React.createElement(SidebarIcon, {
              size: props && props.size,
              active: props && props.active
            });
          }
        );
      });

      // 对话页集成（状态条 / 存笔记 / turn 提示）：按设置项动态注册，关掉即注销槽位。
      ctx.effect(function () {
        if (typeof KBAgentUI === 'undefined' || !KBAgentUI.install) return function () {};
        return KBAgentUI.install(ctx);
      }, 'knowledge-butler: conversation surfaces');

      // 内嵌 PDF 阅读器：挂在 shell.overlay 上，所以面板关着也能开（引用跳转不受导航影响）。
      ctx.slots.inject('shell.overlay', function () {
        return ctx.slots.register(
          { name: 'shell.overlay', id: KB_PANEL_ID + '-reader', locale: KB_NS },
          function (props) {
            return React.createElement(KBReader.Overlay, Object.assign({}, props, { host: ctx }));
          }
        );
      });
    }

    return { name: 'knowledge-butler', inject: ['slots', 'locale'], apply: apply };
  }
});
