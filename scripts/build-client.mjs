#!/usr/bin/env node
/**
 * 把 client/src/ 下的片段 + locale 拼成一个可直接被 DSH 客户端加载的模块文件。
 *
 * 为什么需要这一步：DSH 的客户端插件产物必须是单个 `window.__ModuleLoader__.load(...)`
 * 模块，且不能 import 任何东西（只能 require('react') 之类由宿主注入）。为了让几个人能并行
 * 改不同文件，这里在源码层拆片、构建时拼接。
 *
 * 用法：node scripts/build-client.mjs [--check]
 *   --check  真校验：重新生成产物，和仓库里的 client/index.js 逐字比较（只允许头部
 *            生成时间不同），并确认所有源片段/CSS 都在、生成物能过 `node --check`。
 *            不写文件；任何一处不一致都退出非 0。
 *
 * 为什么 --check 必须真比较：以前它只看「能不能生成」+ 5 条正则，缺片段是 warn、
 * 缺 CSS 直接 continue、还从不打开 client/index.js，于是源码改了没重新构建它照样
 * 打印 ✓ —— 假绿比没有检查更危险。现在缺片段/缺 CSS/内容不一致都是硬失败。
 */
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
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
  ['46-agent.js', 'KBAgentUI（对话页：状态条 / 存笔记 / turn 提示）'],
  ['47-learning.js', 'KBLearning（学习域图谱 / 联合训练展示）']
];

const CSS_PARTS = ['20-common.css', '30-data.css', '40-shell.css', '45-reader.css', '46-agent.css', '47-learning.css'];

const PANEL_ID = 'knowledge-butler';
const NS = 'knowledge-butler';

/**
 * 头部白名单：生成时间每天都在变，只允许这一行不同。
 * 别的差异（源片段、CSS、包装代码）一律算「产物过期」。
 */
const HEADER_ALLOWED = [/^ \* 生成时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/m];
const STAMP_PLACEHOLDER = ' * 生成时间：<build-time>';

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

/** 把生成时间换成占位符，让「只在时间上不同」的两个产物比较起来是相等的。 */
function normalizeBundle(text) {
  let out = String(text || '');
  for (const re of HEADER_ALLOWED) out = out.replace(re, STAMP_PLACEHOLDER);
  return out;
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function kbOf(text) {
  return (Buffer.byteLength(text, 'utf8') / 1024).toFixed(1);
}

function firstDiff(a, b) {
  const max = Math.min(a.length, b.length);
  for (let i = 0; i < max; i += 1) if (a[i] !== b[i]) return i;
  return max;
}

function fail(lines) {
  console.error('\n构建校验失败：');
  for (const line of lines) console.error('  ✗ ' + line);
  process.exit(1);
}

/**
 * 生成产物：任何缺片段 / 缺 CSS / 片段违规都是硬失败，不再用占位实现糊过去。
 * 返回 { output, jsCount, cssCount }。
 */
async function generate() {
  const problems = [];
  const fragments = [];

  const jsChunks = [];
  for (const [file, label] of JS_PARTS) {
    const source = await readOptional(file);
    if (source === null) {
      problems.push(`缺少源片段 client/src/${file}（${label}）`);
      continue;
    }
    problems.push(...checkPart(file, source));
    const marker = `    /* ---- ${file} · ${label} ---- */`;
    fragments.push(marker);
    jsChunks.push(`${marker}\n${source.replace(/\/\/# sourceMappingURL=.*$/m, '')}`);
  }

  const cssChunks = [];
  for (const file of CSS_PARTS) {
    const source = await readOptional(file);
    if (source === null) {
      problems.push(`缺少样式片段 client/src/${file}（缺了界面会掉样式，不能静默跳过）`);
      continue;
    }
    const marker = `/* ---- ${file} ---- */`;
    fragments.push(marker);
    cssChunks.push(`${marker}\n${source}`);
  }

  if (problems.length) fail(problems);

  // 注意：不要转义注释结尾。JSON.stringify 已经把它安全地放进 JS 字符串字面量里，
  // 而把 "*/" 改成 "* /" 会让每一段注释都失去结尾，后面整片 CSS 被当成注释吞掉。
  const css = cssChunks.join('\n');

  const header = WRAPPER_HEAD.replace('__BUILD_TIME__', buildTime()).replace('__CSS__', JSON.stringify(css));
  const tail = WRAPPER_TAIL.replace('__PANEL_ID__', PANEL_ID).replace('__NS__', NS);
  const output = `${header}\n${jsChunks.join('\n\n')}\n${tail}`;

  return { output, fragments, jsCount: JS_PARTS.length, cssCount: CSS_PARTS.length };
}

/** 产物自检：片段标记齐全 + 通过 `node --check`。返回问题列表（空 = 通过）。 */
async function inspectBundle(output, fragments, label) {
  const problems = [];
  for (const marker of fragments) {
    if (output.indexOf(marker) < 0) problems.push(`${label} 缺少片段标记：${marker.trim()}`);
  }
  for (const needle of [
    "id: '@local/dsh-knowledge-butler'",
    'var KB_PANEL_ID = ',
    'ctx.slots.inject(\'shell.overlay\'',
    'ctx.locale.register(KB_NS, KB_LOCALE)'
  ]) {
    if (output.indexOf(needle) < 0) problems.push(`${label} 缺少关键代码：${needle}`);
  }

  const tmp = path.join(os.tmpdir(), `kb-client-check-${process.pid}.js`);
  try {
    await writeFile(tmp, output, 'utf8');
    const res = spawnSync(process.execPath, ['--check', tmp], { encoding: 'utf8' });
    if (res.status !== 0) {
      const detail = String(res.stderr || res.stdout || '').trim().split('\n').slice(0, 6).join('\n');
      problems.push(`${label} 不是合法的 JavaScript（node --check 失败）：\n${detail}`);
    }
  } finally {
    await rm(tmp, { force: true });
  }
  return problems;
}

async function main() {
  const checkOnly = process.argv.includes('--check');
  const { output, fragments, jsCount, cssCount } = await generate();

  // 新产物自己先过一遍：片段齐全 + 能解析。
  const selfProblems = await inspectBundle(output, fragments, '生成物');
  if (selfProblems.length) fail(selfProblems);

  if (checkOnly) {
    if (!existsSync(OUT)) {
      fail([`client/index.js 不存在，先跑 node scripts/build-client.mjs（当前源码可以生成约 ${kbOf(output)} KB）`]);
    }
    const existing = await readFile(OUT, 'utf8');
    const problems = [];

    // 1) 片段标记：存量产物里必须每一片都在（混装/旧产物立刻暴露）。
    for (const marker of fragments) {
      if (existing.indexOf(marker) < 0) problems.push(`client/index.js 缺少片段：${marker.trim()}`);
    }

    // 2) 内容：除了生成时间那一行，必须逐字相同。
    const a = normalizeBundle(existing);
    const b = normalizeBundle(output);
    if (a !== b) {
      const at = firstDiff(a, b);
      const where = a.slice(Math.max(0, at - 60), at + 60).replace(/\n/g, '⏎');
      problems.push(
        `client/index.js 过期：与源码重新生成的结果不一致（约第 ${at} 字符起不同）` +
          `\n      仓库 ${kbOf(existing)} KB / sha256 ${sha256(a).slice(0, 12)}…` +
          `\n      源码 ${kbOf(output)} KB / sha256 ${sha256(b).slice(0, 12)}…` +
          `\n      现场：…${where}…`
      );
    }

    // 3) 存量产物自己也得是合法 JS（手改坏、拼接残留都能抓到）。
    problems.push(...(await inspectBundle(existing, [], 'client/index.js')));

    if (problems.length) fail(problems);
    console.log(
      `✓ client/index.js 与源码一致（${jsCount} 个 JS 片段 / ${cssCount} 个 CSS，${kbOf(output)} KB，` +
        `sha256 ${sha256(normalizeBundle(output)).slice(0, 12)}…）`
    );
    return;
  }

  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, output, 'utf8');

  // 写完再验一次磁盘上的真文件：确保落盘内容确实可解析（而不是内存里那份）。
  const written = await readFile(OUT, 'utf8');
  const problems = await inspectBundle(written, fragments, 'client/index.js');
  if (problems.length) fail(problems);

  console.log(
    `✓ client/index.js 已生成（${kbOf(written)} KB，${jsCount} 个 JS 片段 / ${cssCount} 个 CSS，` +
      `sha256 ${sha256(normalizeBundle(written)).slice(0, 12)}…）`
  );
}

main().catch((err) => {
  console.error('构建失败：', err);
  process.exit(1);
});
