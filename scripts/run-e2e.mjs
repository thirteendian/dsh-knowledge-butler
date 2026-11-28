#!/usr/bin/env node
/**
 * `npm run e2e` 的唯一入口。
 *
 * 以前 package.json 直接写 `python3 tests/e2e.py`：本机 `python3` 可能是 3.9.x、
 * 没有 PyMuPDF，端到端里 PDF 相关的用例会被静默跳过，脚本照样 exit 0 —— 假绿。
 * 这里强制用 setup.sh 建好的 venv 解释器：缺 venv 直接报错退出 1，不降级。
 *
 * 用法：
 *   npm run e2e
 *   npm run e2e -- --keep       # 参数原样透传给 tests/e2e.py
 */
import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PYTHON = path.join(ROOT, 'server', '.venv', 'bin', 'python');
const SCRIPT = path.join(ROOT, 'tests', 'e2e.py');

function die(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

if (!existsSync(PYTHON)) {
  die(`找不到 ${PYTHON}。先跑 bash scripts/setup.sh 建 venv（3.10+ 且带 PyMuPDF），不再退回系统 python3`);
}
try {
  accessSync(PYTHON, constants.X_OK);
} catch {
  die(`${PYTHON} 不可执行。删掉 server/.venv 后重跑 bash scripts/setup.sh`);
}
if (!existsSync(SCRIPT)) {
  die(`找不到 ${SCRIPT}：完整源码树才有端到端用例（发布包在 package.json files 里带了 tests/）`);
}

const result = spawnSync(PYTHON, [SCRIPT, ...process.argv.slice(2)], {
  cwd: ROOT,
  stdio: 'inherit'
});

if (result.error) die(`启动 ${PYTHON} 失败：${result.error.message}`);
if (result.signal) {
  console.error(`✗ tests/e2e.py 被信号 ${result.signal} 终止`);
  process.exit(1);
}
process.exit(result.status ?? 1);
