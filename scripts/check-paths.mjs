#!/usr/bin/env node
/**
 * 校验 cordis.patch.yml 里的绝对路径是否都指向「当前仓库 / 当前机器」。
 *
 * 背景：MCP 配置用的是绝对路径，而 `failOnStartupError: false` —— 换机、改目录名、
 * clone 到别处后如果忘了跑 `npm run paths`，MCP 会静默缺席，看起来像「插件能开但
 * kb_* 工具没了」。这个脚本把这一步变成可执行的检查。
 *
 * 检查内容：
 *   - command = <repo>/server/.venv/bin/python，args[0] = <repo>/server/mcp_server.py，
 *     cwd = <repo>，env.KB_RUNTIME_DIR 是绝对路径；
 *   - 文件里不再有别的绝对路径（旧仓库根目录、别的机器路径都会被抓出来）；
 *   - venv 还没建只警告（先跑 setup 是正常流程），server 文件缺了才算失败。
 *
 * 用法：node scripts/check-paths.mjs  （npm run paths:check）
 * 退出码：0 通过；1 有旧路径 / 缺字段 / 文件缺失。
 */
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'cordis.patch.yml');
const python = path.join(ROOT, 'server', '.venv', 'bin', 'python');
const server = path.join(ROOT, 'server', 'mcp_server.py');
const runtimeDir = process.env.KB_RUNTIME_DIR || path.join(os.homedir(), '.dsh', 'knowledge-butler');

const problems = [];
const notes = [];

if (!existsSync(FILE)) {
  console.error(`✗ 找不到 ${FILE}`);
  process.exit(1);
}

const text = readFileSync(FILE, 'utf8');

function scalar(raw) {
  const value = raw.trim();
  if (value.startsWith('"') && value.endsWith('"')) {
    try {
      return JSON.parse(value);
    } catch {
      return value.slice(1, -1);
    }
  }
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value.replace(/\s+#.*$/, '').trim();
}

function field(name) {
  const re = new RegExp(`^\\s*${name}:\\s*(.+)$`, 'm');
  const match = re.exec(text);
  return match ? scalar(match[1]) : null;
}

// ---- 关键字段 ------------------------------------------------------------
const command = field('command');
const cwd = field('cwd');
if (command === null) problems.push('缺少 command 字段');
else if (command !== python) problems.push(`command 不是当前仓库的 venv python：${command}（应为 ${python}）`);

if (cwd === null) problems.push('缺少 cwd 字段');
else if (cwd !== ROOT) problems.push(`cwd 不是当前仓库根目录：${cwd}（应为 ${ROOT}）`);

const argsBlock = /^\s*args:\s*\n((?:\s*-\s*[^\n]*\n)+)/m.exec(text);
if (!argsBlock) {
  problems.push('缺少 args 列表');
} else {
  const args = [...argsBlock[1].matchAll(/^\s*-\s*(.+)$/gm)].map((m) => scalar(m[1]));
  if (args[0] !== server) problems.push(`args[0] 不是当前仓库的 mcp_server.py：${args[0] ?? '（空）'}（应为 ${server}）`);
}

const runtime = /^\s*KB_RUNTIME_DIR:\s*(.+)$/m.exec(text);
if (!runtime) {
  problems.push('env 里缺少 KB_RUNTIME_DIR');
} else {
  const value = scalar(runtime[1]);
  if (!path.isAbsolute(value)) problems.push(`KB_RUNTIME_DIR 必须是绝对路径：${value}`);
  else if (value !== runtimeDir) problems.push(`KB_RUNTIME_DIR 与当前运行目录不一致：${value}（应为 ${runtimeDir}）`);
  if (path.isAbsolute(value) && (value === ROOT || value.startsWith(ROOT + path.sep))) {
    notes.push(`KB_RUNTIME_DIR 在仓库目录里（${value}）：挪仓库/重装会连带库一起搬，建议放 ~/.dsh 下`);
  }
}

// ---- 扫描所有绝对路径 ----------------------------------------------------
const known = new Set([python, server, ROOT, runtimeDir]);
const occurrences = [];
text.split('\n').forEach((line, index) => {
  if (/^\s*#/.test(line)) return; // 注释里的示例路径不算
  // 负向后顾：跳过 npm 作用域名（@local/dsh-knowledge-butler 里的 /dsh-…）。
  for (const match of line.matchAll(/(?<![\w@])(\/[^\s"'#]+)/g)) {
    occurrences.push({ line: index + 1, value: match[1] });
  }
});
const scanned = occurrences.length;

// 从「已知后缀但指向别处」的路径反推旧仓库根目录，让 cwd 之类的裸路径也能报得具体。
const staleRoots = new Set();
for (const { value } of occurrences) {
  for (const suffix of ['/server/.venv/bin/python', '/server/mcp_server.py']) {
    if (value.endsWith(suffix) && value !== python && value !== server) {
      staleRoots.add(value.slice(0, -suffix.length));
    }
  }
}

for (const { line, value } of occurrences) {
  if (known.has(value)) continue;
  if (staleRoots.has(value)) {
    problems.push(`第 ${line} 行残留旧仓库根目录：${value}（跑 npm run paths）`);
  } else if (value.endsWith('/server/.venv/bin/python') || value.endsWith('/server/mcp_server.py')) {
    problems.push(`第 ${line} 行残留旧仓库路径：${value}（跑 npm run paths）`);
  } else if (value.startsWith(ROOT + path.sep)) {
    if (!existsSync(value)) problems.push(`第 ${line} 行：${value} 不存在`);
  } else if (value.startsWith(runtimeDir + path.sep)) {
    // 运行目录下的其它文件（jobs/logs 等）允许出现。
  } else {
    problems.push(`第 ${line} 行：绝对路径不在本仓库或运行目录下：${value}`);
  }
}

// ---- 文件存在性 ----------------------------------------------------------
if (!existsSync(server)) problems.push(`找不到 ${server}`);
if (!existsSync(python)) notes.push('server/.venv/bin/python 还不存在：先跑 bash scripts/setup.sh（MCP 才会起来）');
if (!existsSync(ROOT)) problems.push(`仓库根目录不存在：${ROOT}`);

for (const note of notes) console.warn(`  ! ${note}`);
if (problems.length) {
  for (const problem of problems) console.error(`✗ ${problem}`);
  console.error(`\n✗ 路径检查未通过（扫描 ${scanned} 处绝对路径）。修正后重跑：npm run paths`);
  process.exit(1);
}

console.log(`✓ 路径检查通过：command / args / cwd / KB_RUNTIME_DIR 都指向当前仓库（扫描 ${scanned} 处绝对路径）`);
