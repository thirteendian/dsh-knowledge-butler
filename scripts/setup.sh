#!/usr/bin/env bash
# 知识管家 · 一次性环境准备
#
# 做这几件事：
#   1. 建 server/.venv（--system-site-packages，好让 PyMuPDF / sqlite3 从系统继承，离线可用）；
#   2. 检查 Python 的 SQLite 是否带 FTS5 + trigram（缺了检索会退化）；
#   3. 检查 PyMuPDF（PDF 抽取用，没有也能跑，只是 PDF 不能入库）；
#   4. 把本机绝对路径写进 cordis.patch.yml（DSH 的 MCP 配置要绝对路径）并校验没有旧路径残留；
#   5. 跑一遍自检（发布包里带 tests/；精简安装缺 tests/ 时只提示、不算失败）。
#
# 用法：bash scripts/setup.sh
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

say() { printf '\033[1;36m%s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

# ---------- 1. 找 python ----------
PY=""
for cand in "${PYTHON:-}" "$(command -v python3.11 || true)" "$(command -v python3 || true)" \
  /Library/Frameworks/Python.framework/Versions/3.11/bin/python3 /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
  [ -n "$cand" ] || continue
  if "$cand" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)' 2>/dev/null; then
    PY="$cand"
    break
  fi
done
[ -n "$PY" ] || die "没找到 Python 3.10+。装了之后重跑：PYTHON=/path/to/python3 bash scripts/setup.sh"
say "使用 Python：${PY}（$("$PY" -V 2>&1)）"

# ---------- 2. venv ----------
VENV="$ROOT/server/.venv"
if [ -x "$VENV/bin/python" ]; then
  say "venv 已存在：$VENV"
else
  say "创建 venv（--system-site-packages，便于复用系统里的 PyMuPDF）…"
  "$PY" -m venv --system-site-packages "$VENV" || die "创建 venv 失败"
fi
VPY="$VENV/bin/python"

# ---------- 3. sqlite 能力 ----------
say "检查 SQLite 能力…"
"$VPY" - <<'PY' || die "SQLite 缺少 FTS5，检索无法工作"
import sqlite3
con = sqlite3.connect(":memory:")
print("  sqlite", sqlite3.sqlite_version)
con.execute("CREATE VIRTUAL TABLE t USING fts5(x)")
print("  ✓ FTS5")
try:
    con.execute("CREATE VIRTUAL TABLE t2 USING fts5(x, tokenize='trigram')")
    print("  ✓ trigram tokenizer")
except sqlite3.OperationalError as exc:
    print("  ! trigram 不可用（中文子串检索会退化）：", exc)
PY

# ---------- 4. PyMuPDF ----------
say "检查 PyMuPDF…"
if "$VPY" -c 'import fitz' >/dev/null 2>&1; then
  say "  ✓ PyMuPDF 可用（PDF 可入库）"
else
  warn "系统里没有 PyMuPDF，尝试装进 venv（离线环境可忽略：PDF 暂不入库）…"
  "$VPY" -m pip install --quiet --disable-pip-version-check pymupdf || warn "PyMuPDF 安装失败，PDF 抽取将不可用"
fi

# ---------- 5. MCP 配置里的绝对路径 ----------
if command -v node >/dev/null 2>&1; then
  node "$ROOT/scripts/sync-paths.mjs" || die "写入 cordis.patch.yml 绝对路径失败"
  node "$ROOT/scripts/check-paths.mjs" \
    || warn "cordis.patch.yml 里还有对不上的绝对路径，MCP 可能起不来；修好后重跑 npm run paths"
else
  warn "没找到 node，跳过 cordis.patch.yml 路径同步；请手动把 command/args/cwd 改成 $ROOT 下的绝对路径"
fi

# ---------- 6. 自检 ----------
# 发布包里有 tests/（package.json files）；如果用户只拷了运行文件，缺的只是测试，
# 不该让整个环境准备失败——主程序仍然可用。
if [ ! -f "$ROOT/tests/e2e.py" ]; then
  warn "没有 tests/e2e.py（精简安装包），跳过端到端自检；主程序不受影响"
  say "环境就绪。重载 DSH（或重启）后打开左侧图标「知识管家」。"
  exit 0
fi
say "跑一遍自检…"
if bash "$ROOT/scripts/selftest.sh"; then
  say "环境就绪。重载 DSH（或重启）后打开左侧图标「知识管家」。"
else
  warn "自检没全过，先把上面报的问题解决。"
  exit 1
fi
