#!/usr/bin/env node
/**
 * 把 client/src/ 下的片段 + locale 拼成一个可直接被 DSH 客户端加载的模块文件。
 *
 * 为什么需要这一步：DSH 的客户端插件产物必须是单个 `window.__ModuleLoader__.load(...)`
 * 模块，且不能 import 任何东西（只能 require('react') 之类由宿主注入）。为了让几个人能并行
 * 改不同文件，这里在源码层拆片、构建时拼接。
 *
 * 用法：node scripts/build-client.mjs [--check]
 *   --check  只校验能否生成，不写文件
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'client', 'src');
const OUT = path.join(ROOT, 'client', 'index.js');

const JS_PARTS = [
  ['05-locale.js', 'KB_LOCALE（界面文案：中文 / 英文）'],
  ['10-markdown.js', 'KBMarkdown（Markdown → HTML）'],
  ['20-common.js', 'KBApi / KBUI（共享层）'],
  ['30-data.js', 'KBViews（资料 / 笔记 / 学习线 / 搜索）'],
  ['40-shell.js', 'KBShell（面板外壳 / 概览 / 设置）'],
  ['45-reader.js', 'KBReader（内嵌 PDF 阅读器）'],
  ['46-agent.js', 'KBAgentUI（对话页：状态条 / 存笔记 / turn 提示）']
];

const CSS_PARTS = ['20-common.css', '30-data.css', '40-shell.css', '45-reader.css', '46-agent.css'];

const PLACEHOLDER = {
  '05-locale.js':
    "var KB_LOCALE = { zh: { label: '知识管家' }, en: { label: 'Knowledge Butler' } };\n",
  '10-markdown.js':
    "var KBMarkdown = (function () { 'use strict'; function esc(s){return String(s).replace(/[&<>\"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;'}[c];});} function render(md){return '<p>'+esc(md||'')+'</p>';} return { render: render, renderInline: esc }; })();\n",
  '30-data.js':
    "var KBViews = (function () { 'use strict'; function Stub(props){ return React.createElement('div',{className:'kb-empty'},'视图尚未构建'); } return { Sources: Stub, Notes: Stub, Lines: Stub, Search: Stub }; })();\n",
  '40-shell.js':
    "var KBShell = (function () { 'use strict'; function App(){ return React.createElement('div',{className:'kb-root'},'知识管家正在加载…'); } return { App: App }; })();\n",
  '46-agent.js':
    "var KBAgentUI = (function () { 'use strict'; return { install: function () { return function () {}; }, refresh: function () {} }; })();\n",
  '45-reader.js':
    "var KBReader = (function () { 'use strict'; function Overlay(){ return null; } return { open: function(){}, close: function(){}, setMode: function(){}, Overlay: Overlay }; })();\n"
};

const PANEL_ID = 'knowledge-butler';
const NS = 'knowledge-butler';

async function readOptional(file) {
  const full = path.join(SRC, file);
  if (!existsSync(full)) return null;
  return readFile(full, 'utf8');
}

function checkPart(file, source) {
  const problems = [];
  if (/\bimport\s|\bexport\s/.test(source)) {
    problems.push(`${file}: 片段里不能有 import/export（模块外壳由构建脚本包）`);
  }
  if (/window\.__ModuleLoader__/.test(source)) {
    problems.push(`${file}: 片段里不要再调 window.__ModuleLoader__`);
  }
  if (/\balert\s*\(|\bconfirm\s*\(/.test(source)) {
    problems.push(`${file}: 禁止 alert/confirm，用 KBUI.notify / KBUI.Confirm`);
  }
  if (/localhost:\d|127\.0\.0\.1:\d/.test(source)) {
    problems.push(`${file}: 前端不许直连 daemon 端口，只能 fetch('/api/knowledge-butler/...')`);
  }
  if (/localStorage\.setItem\(\s*['"`][^'"`]*key/i.test(source)) {
    problems.push(`${file}: 不许把密钥写进 localStorage`);
  }
  return problems;
}

const WRAPPER_HEAD = `/* 由 scripts/build-client.mjs 生成，请勿直接编辑。
 * 源文件：client/src/*.js + client/src/*.css + locale/*.json
 * 生成时间：__BUILD_TIME__
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-knowledge-butler',
  factory: function (require) {
    var React = require('react');
    var __KB_CSS__ = __CSS__;
`;

const WRAPPER_TAIL = `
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

    var KB_PANEL_ID = '__PANEL_ID__';
    var KB_NS = '__NS__';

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
`;

function buildTime() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const problems = [];

  // ---- JS ----
  const jsChunks = [];
  for (const [file, label] of JS_PARTS) {
    const source = await readOptional(file);
    if (source === null) {
      console.warn(`  ! 缺少 ${file}（${label}），用占位实现代替`);
      jsChunks.push(`    /* ---- ${file}（占位：尚未实现） ---- */\n${PLACEHOLDER[file]}`);
      continue;
    }
    problems.push(...checkPart(file, source));
    jsChunks.push(`    /* ---- ${file} · ${label} ---- */\n${source.replace(/\/\/# sourceMappingURL=.*$/m, '')}`);
  }

  // ---- CSS ----
  const cssChunks = [];
  for (const file of CSS_PARTS) {
    const source = await readOptional(file);
    if (source === null) continue;
    cssChunks.push(`/* ---- ${file} ---- */\n${source}`);
  }
  // 注意：不要转义注释结尾。JSON.stringify 已经把它安全地放进 JS 字符串字面量里，
  // 而把 "*/" 改成 "* /" 会让每一段注释都失去结尾，后面整片 CSS 被当成注释吞掉。
  const css = cssChunks.join('\n');

  const header = WRAPPER_HEAD.replace('__BUILD_TIME__', buildTime())
    .replace('__CSS__', JSON.stringify(css));

  const tail = WRAPPER_TAIL.replace('__PANEL_ID__', PANEL_ID).replace('__NS__', NS);

  const output = `${header}\n${jsChunks.join('\n\n')}\n${tail}`;

  if (problems.length) {
    console.error('\n构建前检查发现问题：');
    for (const p of problems) console.error('  ✗ ' + p);
    if (checkOnly) process.exit(1);
    console.error('（以上问题不阻止构建，但请修复）');
  }

  const kb = (Buffer.byteLength(output, 'utf8') / 1024).toFixed(1);
  if (checkOnly) {
    console.log(`✓ 可以生成 client/index.js（约 ${kb} KB）`);
    return;
  }
  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, output, 'utf8');
  console.log(`✓ client/index.js 已生成（${kb} KB，${JS_PARTS.length} 个 JS 片段 / ${cssChunks.length} 个 CSS）`);
}

main().catch((err) => {
  console.error('构建失败：', err);
  process.exit(1);
});
