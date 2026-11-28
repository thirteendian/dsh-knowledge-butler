#!/usr/bin/env node
/**
 * 发布冒烟：把当前包真的 `npm pack` 出来、解包、import 一次。
 *
 * 背景：`package.json` 的 `files` 曾经漏掉 `src/`，而本机是 `link:` 安装，
 * 运行期完全看不出来；只有 bundle 安装/换机才会 `ERR_MODULE_NOT_FOUND`。
 * 这个脚本把这一步变成可执行的发布门禁。
 *
 * 除了 import 一次，还检查：
 *   - 解包后的 `bash -n scripts/setup.sh`（P1-R1：打包件里 setup 曾经必失败）；
 *   - `tests/` 确实在包里（setup 的自检要跑 tests/e2e.py）；
 *   - 把 tests/ 删掉后的精简包，setup 只提示跳过、不失败（用假 python，
 *     不建真 venv、不联网装依赖）。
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
  for (const rel of ['scripts/setup.sh', 'scripts/selftest.sh', 'scripts/sync-paths.mjs', 'scripts/check-paths.mjs']) {
    if (!fs.existsSync(path.join(pkg, rel))) fail(`打包件缺少 ${rel}`);
  }
  for (const rel of ['tests/e2e.py', 'tests/golden/queries.jsonl']) {
    if (!fs.existsSync(path.join(pkg, rel))) {
      fail(`打包件缺少 ${rel}：setup.sh 的自检要跑 tests/e2e.py，package.json files 里应列出 tests/*.py、tests/golden`);
    }
  }

  // 解包后先做 shell 语法检查：换行/权限/打包截断的问题在这里暴露，不用真跑 setup。
  for (const rel of ['scripts/setup.sh', 'scripts/selftest.sh']) {
    try {
      execFileSync('bash', ['-n', path.join(pkg, rel)], { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      fail(`bash -n ${rel} 失败：${String(err.stderr || err.message).trim()}`);
    }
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

  // P1-R1 回归：把 tests/ 删掉模拟「精简安装包」，setup 必须提示跳过而不是失败。
  // 用假 python 替代真解释器：它只回答 setup 的探测，不建真 venv、不装依赖。
  const cut = path.join(tmp, 'no-tests');
  fs.cpSync(pkg, cut, { recursive: true });
  fs.rmSync(path.join(cut, 'tests'), { recursive: true, force: true });
  const stub = path.join(tmp, 'stub-python');
  fs.writeFileSync(
    stub,
    `#!/usr/bin/env bash
case "$*" in
  *fitz*) exit 1 ;;
esac
if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then
  mkdir -p "$4/bin" && printf '#!/usr/bin/env bash\\nexit 0\\n' > "$4/bin/python" && chmod +x "$4/bin/python"
  exit 0
fi
if [ "$1" = "-V" ] || [ "$1" = "--version" ]; then echo "Python 3.12.0（打包冒烟桩）"; exit 0; fi
cat >/dev/null 2>&1 || true
exit 0
`,
    { mode: 0o755 }
  );
  fs.chmodSync(stub, 0o755);
  try {
    const out = execFileSync('bash', ['scripts/setup.sh'], {
      cwd: cut,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHON: stub, KB_RUNTIME_DIR: path.join(tmp, 'runtime') }
    });
    if (!out.includes('跳过端到端自检')) {
      fail('tests/ 缺失时 setup.sh 没有走「跳过端到端自检」分支');
    }
  } catch (err) {
    fail(`tests/ 缺失时 setup.sh 失败（应只跳过自检）：${String(err.stderr || err.message).trim()}`);
  }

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
