#!/usr/bin/env node
/**
 * 把本机绝对路径写进 cordis.patch.yml（setup.sh 会调用；换机/改仓库名后重跑）。
 *
 * DSH 的 MCP 配置不会替我们展开相对路径，而插件装到哪个目录取决于用户把仓库放在哪。
 * 这个脚本做两步：
 *
 *   1. 从文件里已有的 `.../server/.venv/bin/python`、`.../server/mcp_server.py`
 *      反推「旧仓库根目录」，把它整段替换成当前根目录。这样不只 command/args/cwd，
 *      env、以后新增的 mcp 字段、任何绝对路径都会被一起搬过来。
 *   2. 再按字段兜底写一次 command / args / cwd / KB_RUNTIME_DIR（防止文件被手工
 *      改坏或从未同步过）。
 *
 * 写盘是原子的（同目录临时文件 + rename），DSH 不会读到半个 YAML。
 *
 * 用法：node scripts/sync-paths.mjs   （或 npm run paths）
 */
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'cordis.patch.yml');

const python = path.join(ROOT, 'server', '.venv', 'bin', 'python');
const server = path.join(ROOT, 'server', 'mcp_server.py');
const runtimeDir = process.env.KB_RUNTIME_DIR || path.join(os.homedir(), '.dsh', 'knowledge-butler');

if (!existsSync(FILE)) {
  console.error(`✗ 找不到 ${FILE}`);
  process.exit(1);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let text = await readFile(FILE, 'utf8');

// ---- 1. 反推旧根目录并整段替换 -------------------------------------------
const KNOWN = ['/server/.venv/bin/python', '/server/mcp_server.py'];
const roots = new Set();

for (const match of text.matchAll(/"(\/[^"\n]+)"/g)) {
  const value = match[1];
  for (const suffix of KNOWN) {
    if (value.endsWith(suffix)) {
      const root = value.slice(0, -suffix.length);
      if (root.startsWith('/')) roots.add(root);
    }
  }
}
// 没有引号的 YAML 标量也认（command/cwd 各一行）。
for (const match of text.matchAll(/^\s*(?:command|cwd):\s*([^\s"'#][^\n]*)$/gm)) {
  const value = match[1].trim();
  for (const suffix of KNOWN) {
    if (value.endsWith(suffix)) roots.add(value.slice(0, -suffix.length));
  }
}

let migrated = 0;
for (const oldRoot of roots) {
  if (!oldRoot || oldRoot === ROOT) continue;
  const re = new RegExp(`${escapeRegExp(oldRoot)}(?=/|$)`, 'g');
  const before = text;
  text = text.replace(re, ROOT);
  if (text !== before) {
    migrated += 1;
    console.log(`  旧根目录 → 当前根目录：${oldRoot}  →  ${ROOT}`);
  }
}

// ---- 2. 按字段兜底 -------------------------------------------------------
function replaceLine(key, value) {
  const quoted = JSON.stringify(value);
  const re = new RegExp(`^(\\s*)${key}:\\s*.*$`, 'm');
  if (re.test(text)) {
    text = text.replace(re, `$1${key}: ${quoted}`);
    return;
  }
  console.warn(`  ! cordis.patch.yml 里没有 ${key} 这一行，跳过`);
}

replaceLine('command', python);
replaceLine('cwd', ROOT);

// args 是列表，整段替换（目前只有一个参数）。
text = text.replace(
  /(^\s*args:\s*\n)(?:\s*-\s*.*\n)+/m,
  (_m, head) => `${head}          - ${JSON.stringify(server)}\n`
);

// env 里的 KB_RUNTIME_DIR
text = text.replace(
  /^(\s*)KB_RUNTIME_DIR:\s*.*$/m,
  (m, indent) => `${indent}KB_RUNTIME_DIR: ${JSON.stringify(runtimeDir)}`
);

// ---- 3. 原子写 -----------------------------------------------------------
const tmpFile = `${FILE}.tmp-${process.pid}`;
try {
  await writeFile(tmpFile, text, 'utf8');
  await rename(tmpFile, FILE);
} catch (err) {
  await unlink(tmpFile).catch(() => {});
  throw err;
}

const hasVenv = existsSync(python);
console.log(`✓ 已写入 ${FILE}${migrated ? `（搬了 ${migrated} 处旧根目录）` : ''}`);
console.log(`  python : ${python}${hasVenv ? '' : '  ← 还没有，先跑 bash scripts/setup.sh'}`);
console.log(`  server : ${server}`);
console.log(`  runtime: ${runtimeDir}`);
