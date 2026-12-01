#!/usr/bin/env bash
# Task-5 学习功能验收入口：八场景 E2E + 全部非 OCR 测试 + build/paths 检查。
#
# 用法：scripts/accept-learning.sh [日志路径]
#   默认日志写到 /tmp/kb-accept-learning-<时间戳>.log，并同时输出到终端。
# 环境：必须使用 server/.venv/bin/python（PyMuPDF / 依赖都在里面）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PYTHON="${PYTHON:-$ROOT/server/.venv/bin/python}"
if [[ ! -x "$PYTHON" ]]; then
  echo "缺少 $PYTHON：先用 server/.venv 安装依赖再跑验收" >&2
  exit 2
fi

LOG="${1:-/tmp/kb-accept-learning-$(date +%Y%m%d-%H%M%S).log}"
mkdir -p "$(dirname "$LOG")"

{
  echo "== task-5 learning acceptance =="
  echo "repo:   $ROOT"
  echo "python: $PYTHON"
  echo "log:    $LOG"
  echo "time:   $(date -Iseconds)"
  echo

  echo "== 八场景 E2E（隔离临时 store / runtime，不碰真实库，不测 OCR）=="
  "$PYTHON" tests/test_learning_e2e.py
  echo

  echo "== 全部非 OCR 测试 + build:check + paths:check =="
  "$PYTHON" tests/test_final_acceptance.py --json "/tmp/kb-accept-learning-last.json"

  echo
  echo "== 完成：结果 JSON 在 /tmp/kb-accept-learning-last.json =="
} 2>&1 | tee -a "$LOG"
