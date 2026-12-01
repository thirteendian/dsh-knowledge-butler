#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Task-5 验收执行器：真实运行全部非 OCR 测试 + build:check + paths:check。

设计原则：
  - 每条命令都真实 subprocess 执行，记录命令、退出码、耗时、断言计数；
  - 任一非零退出、或应有的断言计数解析不到，都判验收失败；
  - 不写业务库/真实 profile；本脚本只读仓库、只写临时目录（测试自己建）；
  - OCR 测试与需要真实书库的 PDF 跳转检查明确列进 ``not_run`` 及原因；
  - 真实 DSH 浏览器里的视觉/鼠标点击不在本脚本范围，由 lead 在宿主验收。

用法：
  server/.venv/bin/python tests/test_final_acceptance.py
  server/.venv/bin/python tests/test_final_acceptance.py --only learning_e2e
  server/.venv/bin/python tests/test_final_acceptance.py --json /tmp/accept.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENV_PYTHON = ROOT / "server" / ".venv" / "bin" / "python"
PYTHON = str(VENV_PYTHON) if VENV_PYTHON.exists() else sys.executable
NODE = shutil.which("node") or "node"
NPM = shutil.which("npm") or "npm"


def py(*parts):
    return [PYTHON] + list(parts)


def node(*parts):
    return [NODE] + list(parts)


# (name, 命令, 断言计数正则；None 表示该命令无断言计数, 超时秒)
SUITES = [
    ("learning_e2e", py("tests/test_learning_e2e.py"), r"Ran (\d+) tests", 300),
    ("e2e", py("tests/e2e.py"), r"全部 (\d+) 项通过", 300),
    ("global_notes", py("tests/global_notes.py"), r"Ran (\d+) tests", 120),
    ("notes_eval", py("tests/notes_eval.py"), r"Ran (\d+) tests", 120),
    ("mcp_selftest_py", py("server/mcp_server.py", "--selftest"), r"结果：(\d+)/(\d+) PASS", 120),
    ("mcp_selftest", py("tests/mcp_selftest.py"), r"Ran (\d+) tests", 300),
    ("legacy_qa", py("tests/legacy_qa.py"), r"(\d+) checks, 0 failed", 120),
    ("pdf_catalogue", py("tests/pdf_catalogue.py"), r"(\d+) 项检查，0 项失败", 180),
    ("jobs_quota", py("tests/jobs_quota.py"), r"(\d+) 项检查，0 项失败", 180),
    ("eval_search", py("tests/eval_search.py", "--no-key"), r"结果：(PASS)", 180),
    ("learning", py("tests/test_learning.py"), r"Ran (\d+) tests", 120),
    ("learning_model", py("tests/test_learning_model.py"), r"Ran (\d+) tests", 120),
    ("learning_api", py("tests/test_learning_api.py"), r"Ran (\d+) tests", 300),
    ("retrieval_contract", py("tests/test_retrieval_contract.py"), r"Ran (\d+) tests", 120),
    ("cross_collection", py("tests/cross_collection.py"), r"Ran (\d+) tests", 180),
    ("node_host.mjs", node("tests/host.mjs"), r"全部 (\d+) 项通过", 300),
    ("node_client.mjs", node("tests/client.mjs"), r"客户端装配 (\d+) 通过 / 0 失败", 180),
    ("node_reader.mjs", node("tests/reader.mjs"), r"(\d+) 项通过，0 项失败", 120),
    ("node_note_drafts.mjs", node("tests/note_drafts.mjs"), r"全部 (\d+) 项通过", 120),
    ("node_draft_inbox.mjs", node("tests/draft_inbox.mjs"), r"草稿收件箱 (\d+) 通过 / 0 失败", 180),
    ("node_learning_ui.mjs", node("tests/learning_ui.mjs"), r"学习 UI 契约 (\d+) 通过 / 0 失败", 120),
    ("node_test_learning_ui.js", node("tests/test_learning_ui.js"), r"(\d+) passed, 0 failed", 120),
    ("node_learning_host.mjs", node("tests/learning_host.mjs"), r"\[learning\] (\d+)/(\d+) 通过", 180),
    ("node_jumps.mjs", node("tests/jumps.mjs"), r"\[jumps\] (\d+) passed, 0 failed", 120),
]

COMMANDS = [
    ("build:check", [NPM, "run", "build:check"]),
    ("paths:check", [NPM, "run", "paths:check"]),
]

# 明确不跑的东西：OCR 不在本任务范围；真实书库检查会碰业务数据。
NOT_RUN = [
    ("tests/ocr_core.py", "OCR 不在 task-5 验收范围（brief 明确排除）"),
    ("tests/ocr_worker.py", "OCR 不在 task-5 验收范围"),
    ("tests/ocr_batches.py", "OCR 不在 task-5 验收范围"),
    ("tests/ocr_host.mjs", "OCR 不在 task-5 验收范围"),
    ("scripts/check-pdf-jump.mjs", "需要真实业务书库，brief 禁止触碰真实库"),
    (
        "live DSH browser visual/click",
        "真实 DSH 浏览器里的视觉/鼠标点击由 lead 在宿主验收；本脚本不起浏览器，也不冒充点击",
    ),
]


def parse_count(pattern, output):
    if pattern is None:
        return ""
    match = re.search(pattern, output)
    if not match:
        return ""
    groups = [group for group in match.groups() if group is not None]
    return "/".join(groups)


def run_command(name, command, pattern, timeout, env, verbose):
    started = time.time()
    try:
        proc = subprocess.run(
            command,
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            timeout=timeout,
            env=env,
        )
        output = (proc.stdout or "") + (proc.stderr or "")
        code = proc.returncode
    except subprocess.TimeoutExpired as exc:
        output = "%s\n%s" % (exc.stdout or "", exc.stderr or "")
        code = "timeout"
    elapsed = round(time.time() - started, 2)
    count = parse_count(pattern, output)
    skipped = re.search(r"skipped=\d+", output)
    ok = code == 0 and (pattern is None or bool(count)) and not skipped
    record = {
        "name": name,
        "command": " ".join(command),
        "exit": code,
        "seconds": elapsed,
        "assertions": count or "unparsed",
        "skipped": bool(skipped),
        "ok": ok,
    }
    if verbose or not ok:
        tail = "\n".join(output.strip().splitlines()[-25:])
        record["tail"] = tail
    return record, output


def check_repository():
    """只读的仓库状态证据：分支、dirty 数量、四个交付文件是否存在。"""
    evidence = {}
    for key, command in (
        ("branch", ["git", "rev-parse", "--abbrev-ref", "HEAD"]),
        ("dirty_files", ["git", "status", "--porcelain"]),
    ):
        proc = subprocess.run(
            command, cwd=str(ROOT), capture_output=True, text=True, timeout=30
        )
        evidence[key] = (
            proc.stdout.strip().count("\n") + 1
            if key == "dirty_files" and proc.stdout.strip()
            else proc.stdout.strip()
        )
    evidence["deliverables"] = {
        rel: (ROOT / rel).is_file()
        for rel in (
            "tests/test_learning_e2e.py",
            "tests/test_final_acceptance.py",
            "scripts/accept-learning.sh",
            "docs/ACCEPTANCE.md",
        )
    }
    return evidence


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--only", action="append", default=None, help="只跑指定 suite")
    parser.add_argument("--json", default=None, help="把结果写成 JSON（建议 /tmp）")
    parser.add_argument("--verbose", action="store_true", help="打印每个 suite 的尾部")
    args = parser.parse_args()

    env = dict(os.environ)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env.pop("SILICONFLOW_API_KEY", None)

    selected = [item for item in SUITES if not args.only or item[0] in args.only]
    if not selected:
        print("没有匹配的 suite：%s" % args.only)
        return 2
    commands = [item for item in COMMANDS if not args.only]

    print("== final acceptance ==")
    print("python: %s" % PYTHON)
    print("node:   %s" % NODE)
    print("cwd:    %s" % ROOT)
    print()

    results = []
    for name, command, pattern, timeout in selected:
        record, _output = run_command(
            name, command, pattern, timeout, env, args.verbose
        )
        results.append(record)
        print(
            "[%s] %-24s exit=%-7s %6.2fs  assertions=%s"
            % (
                "PASS" if record["ok"] else "FAIL",
                name,
                record["exit"],
                record["seconds"],
                record["assertions"],
            )
        )
        if not record["ok"]:
            print(record.get("tail", ""))

    for name, command in commands:
        record, output = run_command(name, command, None, 300, env, args.verbose)
        results.append(record)
        print(
            "[%s] %-24s exit=%-7s %6.2fs"
            % (
                "PASS" if record["ok"] else "FAIL",
                name,
                record["exit"],
                record["seconds"],
            )
        )
        if not record["ok"]:
            print("\n".join(output.strip().splitlines()[-30:]))

    repository = check_repository()
    failed = [item for item in results if not item["ok"]]
    print()
    print("== summary ==")
    print("suites: %d run, %d passed, %d failed" % (
        len(results), len(results) - len(failed), len(failed)
    ))
    print("repository: branch=%s dirty=%s" % (
        repository["branch"], repository["dirty_files"]
    ))
    print("deliverables: %s" % json.dumps(repository["deliverables"], ensure_ascii=False))
    print("not_run:")
    for name, reason in NOT_RUN:
        print("  - %s：%s" % (name, reason))
    if failed:
        print()
        print("FAILED: %s" % ", ".join(item["name"] for item in failed))

    payload = {
        "ok": not failed,
        "python": PYTHON,
        "node": NODE,
        "results": results,
        "repository": repository,
        "not_run": [{"name": name, "reason": reason} for name, reason in NOT_RUN],
    }
    if args.json:
        with open(args.json, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, ensure_ascii=False, indent=2)
        print("json: %s" % args.json)
    return 0 if not failed else 1


if __name__ == "__main__":
    raise SystemExit(main())
