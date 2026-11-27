#!/usr/bin/env bash
# 知识管家 · 自检
#
# 不碰你真实的仓库：所有检查都在临时目录里跑一遍建库 → 入库 → 检索 → 写笔记 → 冲突 → 关停。
#
# 用法：
#   bash scripts/selftest.sh            # daemon 端到端 + MCP 桥
#   bash scripts/selftest.sh --daemon   # 只跑 daemon
#   bash scripts/selftest.sh --mcp      # 只跑 MCP 桥
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PY="$ROOT/server/.venv/bin/python"
if [ ! -x "$PY" ]; then
  PY="$(command -v python3 || true)"
fi
[ -n "$PY" ] || { echo "✗ 没有可用的 python3，先跑 bash scripts/setup.sh" >&2; exit 1; }

ONLY="${1:-all}"
rc=0

if [ "$ONLY" = "all" ] || [ "$ONLY" = "--daemon" ]; then
  echo "→ daemon 端到端自检（临时仓库，跑完即删）"
  "$PY" tests/e2e.py || rc=1
  echo
fi

if [ "$ONLY" = "all" ] || [ "$ONLY" = "--mcp" ]; then
  echo "→ MCP 桥自检"
  if "$PY" server/mcp_server.py --selftest; then :; else rc=1; fi
fi

if [ "$rc" -eq 0 ]; then
  echo "✔ 自检通过"
else
  echo "✗ 自检有失败项" >&2
fi
exit "$rc"
