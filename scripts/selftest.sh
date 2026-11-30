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
  if [ -f "$ROOT/tests/e2e.py" ]; then
    echo "→ daemon 端到端自检（临时仓库，跑完即删）"
    "$PY" tests/e2e.py || rc=1
    echo
    if [ -f "$ROOT/tests/global_notes.py" ]; then
      echo "→ 全局笔记库自检（跨 store / drop / reset / rebuild）"
      "$PY" tests/global_notes.py || rc=1
      echo
    fi
    if [ -f "$ROOT/tests/notes_eval.py" ]; then
      echo "→ 笔记检索/写入/链接/claim 回归（P0–P3）"
      "$PY" tests/notes_eval.py || rc=1
      echo
    fi
    for name in note_text note_links note_claims; do
      if [ -f "$ROOT/tests/$name.py" ]; then
        echo "→ 笔记模块 $name"
        "$PY" "tests/$name.py" || rc=1
        echo
      fi
    done
  elif [ "$ONLY" = "--daemon" ]; then
    echo "✗ 找不到 tests/e2e.py：完整源码树才有端到端用例" >&2
    rc=1
  else
    echo "! 找不到 tests/e2e.py（精简安装包），跳过端到端自检"
    echo
  fi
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
