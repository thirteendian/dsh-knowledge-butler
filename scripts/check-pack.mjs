#!/usr/bin/env node
/**
 * 发布冒烟：把当前包真的 `npm pack` 出来、解包、import 一次。
 *
 * 背景：`package.json` 的 `files` 曾经漏掉 `src/`，而本机是 `link:` 安装，
 * 运行期完全看不出来；只有 bundle 安装/换机才会 `ERR_MODULE_NOT_FOUND`。
 * 这个脚本把这一步变成可执行的发布门禁。
 *
 * 用法：node scripts/check-pack.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-pack-'));

function fail(message) {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
}

function walk(dir, visit) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, visit);
    else visit(full);
  }
}

try {
  const packed = execFileSync('npm', ['pack', '--json', '--pack-destination', tmp], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    // 不用用户的 ~/.npm 缓存：本机曾出现过 root-owned cache，打包检查不该被它卡住。
    env: { ...process.env, npm_config_cache: path.join(tmp, 'npm-cache') }
  });
  const meta = JSON.parse(packed);
  if (!Array.isArray(meta) || !meta[0] || !meta[0].filename) {
    throw new Error(`npm pack --json 输出无法解析：${packed.slice(0, 500)}`);
  }
  const tarball = path.join(tmp, meta[0].filename);
  const unpack = path.join(tmp, 'unpack');
  fs.mkdirSync(unpack, { recursive: true });
  execFileSync('tar', ['-xzf', tarball, '-C', unpack], { stdio: 'ignore' });

  const pkg = path.join(unpack, 'package');
  const needed = ['index.js', 'src/host/settings.js', 'src/host/agent.js', 'client/index.js'];
  for (const rel of needed) {
    if (!fs.existsSync(path.join(pkg, rel))) fail(`打包件缺少 ${rel}`);
  }

  let venv = 0;
  let pyc = 0;
  let pycache = 0;
  walk(pkg, (file) => {
    if (file.split(path.sep).includes('.venv')) venv += 1;
    if (file.endsWith('.pyc')) pyc += 1;
    if (file.split(path.sep).includes('__pycache__')) pycache += 1;
  });
  if (venv) fail(`打包件里混进了 ${venv} 个 .venv 文件`);
  if (pyc) fail(`打包件里混进了 ${pyc} 个 .pyc`);
  if (pycache) fail(`打包件里混进了 ${pycache} 个 __pycache__ 文件`);

  // 真正 import 一次：这一步能抓到 `files` 漏目录、相对路径写错、包内缺文件。
  const mod = await import(pathToFileURL(path.join(pkg, 'index.js')).href);
  if (mod.name !== 'knowledge-butler' || typeof mod.apply !== 'function') {
    fail(`import 后导出不正确：name=${mod.name} apply=${typeof mod.apply}`);
  }

  if (!process.exitCode) {
    console.log(`✓ 打包件可 import（${meta[0].size || '?'} B，${meta[0].entryCount || '?'} 个文件）`);
  }
} catch (err) {
  fail(String(err && err.stack ? err.stack : err));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
