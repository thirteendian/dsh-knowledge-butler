#!/usr/bin/env node
/**
 * 把本机绝对路径写进 cordis.patch.yml。
 *
 * DSH 的 MCP 配置不会替我们展开相对路径，而插件装到哪个目录取决于用户把仓库放在哪，
 * 所以在安装后跑一次这个脚本（npm run paths，setup.sh 也会调用）。
 *
 * 改的两处：
 *   command / args[0] / cwd —— 指向本仓库的 server/.venv/bin/python + mcp_server.py
 *   KB_RUNTIME_DIR          —— 指向 ~/.dsh/knowledge-butler
 */
import { readFile, writeFile } from 'node:fs/promises';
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

let text = await readFile(FILE, 'utf8');

function replaceLine(key, value, { unquote = true } = {}) {
  const quoted = JSON.stringify(value);
  const re = new RegExp(`^(\\s*)${key}:\\s*.*$`, 'm');
  if (re.test(text)) {
    text = text.replace(re, `$1${key}: ${quoted}`);
    return;
  }
  console.warn(`  ! cordis.patch.yml 里没有 ${key} 这一行，跳过`);
}

// command / cwd 是标量字段，直接替换
replaceLine('command', python);
replaceLine('cwd', ROOT);

// args 是列表，整段替换（目前只有一个参数）
text = text.replace(/(^\s*args:\s*\n)(?:\s*-\s*.*\n)+/m, (_m, head) => `${head}          - ${JSON.stringify(server)}\n`);

// env 里的 KB_RUNTIME_DIR
text = text.replace(/^(\s*)KB_RUNTIME_DIR:\s*.*$/m, (m, indent) => `${indent}KB_RUNTIME_DIR: ${JSON.stringify(runtimeDir)}`);

await writeFile(FILE, text, 'utf8');

const hasVenv = existsSync(python);
console.log(`✓ 已写入 ${FILE}`);
console.log(`  python : ${python}${hasVenv ? '' : '  ← 还没有，先跑 bash scripts/setup.sh'}`);
console.log(`  server : ${server}`);
console.log(`  runtime: ${runtimeDir}`);
