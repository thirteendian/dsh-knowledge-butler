#!/usr/bin/env python3
"""OCR 子进程 worker。

daemon 不直接 import ``server.ocr`` 跑长任务：阶段 1 可能刚改过 ``server/ocr/*.py``，
而 daemon 的模块缓存不会自动失效。每次动作 spawn 一个新进程，天然拿到最新代码，
也把崩溃/超时隔离在子进程里。

协议（stdout，一行一个 JSON）：

    {"type": "event",   "event": "start", "action": "run", ...}
    {"type": "progress","phase": "batch", "page": 12, "percent": 8.1, ...}
    {"type": "result",  "ok": true,  "action": "run", "data": {...}}
    {"type": "result",  "ok": false, "action": "run", "error": {"code","message","detail"}}

退出码：0 成功；2 参数错误；3 OcrError；4 未预期异常；130 被信号取消。

用法（daemon 用 ``python -m server.ocr.worker`` 或直接脚本路径）：

    python3 server/ocr/worker.py prepare --pdf book.pdf --run-dir runs/x --collection latin
    python3 server/ocr/worker.py sample  --pdf book.pdf --run-dir runs/x --collection latin --pages 1,2,30
    python3 server/ocr/worker.py run     --pdf book.pdf --run-dir runs/x --collection latin
    python3 server/ocr/worker.py batch   --pdf book.pdf --run-dir runs/x --collection latin
    python3 server/ocr/worker.py assemble --pdf book.pdf --run-dir runs/x --collection latin
    python3 server/ocr/worker.py qa      --pdf book.pdf --run-dir runs/x --collection latin
    python3 server/ocr/worker.py status  --pdf book.pdf --run-dir runs/x --collection latin
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import traceback
from typing import Any, Dict, List, Optional

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server.ocr import OcrError, Run  # noqa: E402
from server.ocr import engines  # noqa: E402

_CANCELLED = False


def _emit(payload: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, default=str) + "\n")
    sys.stdout.flush()


def _on_signal(signum, _frame) -> None:
    global _CANCELLED
    _CANCELLED = True
    try:
        engines.cancel_active()
    except Exception:
        pass
    _emit({"type": "event", "event": "cancelled", "signal": int(signum)})
    # 给 batch 的当前页一点时间收尾；再硬退。
    raise SystemExit(130)


def _read_plan(path: str) -> Optional[Dict[str, Any]]:
    if not path or not os.path.isfile(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError) as exc:
        raise OcrError("bad_plan", f"plan 读不出来: {path}: {exc}", {"plan": path}) from exc
    if not isinstance(data, dict):
        raise OcrError("bad_plan", f"plan 不是对象: {path}", {"plan": path})
    return data


def _parse_pages(raw: Optional[str]) -> Optional[List[int]]:
    if not raw:
        return None
    pages: List[int] = []
    for part in str(raw).replace(" ", "").split(","):
        if not part:
            continue
        try:
            pages.append(int(part))
        except ValueError as exc:
            raise OcrError("bad_pages", f"页码不是整数: {part!r}", {"pages": raw}) from exc
    return sorted(set(pages)) or None


def _strip_md(result: Dict[str, Any]) -> Dict[str, Any]:
    """assemble 的 md 可能几百 KB，JSONL 里不回传正文，只回路径与统计。"""
    if not isinstance(result, dict):
        return result
    out = dict(result)
    out.pop("md", None)
    return out


def _build_run(args: argparse.Namespace) -> Run:
    return Run(
        args.collection,
        args.pdf,
        args.run_dir,
        engine=getattr(args, "engine", "auto") or "auto",
        timeout=getattr(args, "timeout", 60.0) or 60.0,
    )


def _plan_for(args: argparse.Namespace, run: Run,
              prepare_if_missing: bool = True) -> Dict[str, Any]:
    plan_path = args.plan or os.path.join(args.run_dir, "plan.json")
    plan = _read_plan(plan_path)
    if plan is None and prepare_if_missing:
        _emit({"type": "event", "event": "prepare", "reason": "plan missing"})
        prepared = run.prepare()
        plan = prepared["plan"]
    if plan is None:
        raise OcrError("plan_missing", f"没有 plan: {plan_path}", {"plan": plan_path})
    return plan


def _progress(payload: Dict[str, Any]) -> None:
    _emit(dict(payload, type="progress"))


def cmd_prepare(args: argparse.Namespace) -> Dict[str, Any]:
    with _build_run(args) as run:
        prepared = run.prepare()
    return {
        "action": "prepare",
        "run_dir": args.run_dir,
        "pdf": args.pdf,
        "collection": args.collection,
        "data": prepared,
    }


def cmd_sample(args: argparse.Namespace) -> Dict[str, Any]:
    pages = _parse_pages(args.pages)
    with _build_run(args) as run:
        plan = _plan_for(args, run)
        sampled = run.sample(plan, pages=pages)
    return {
        "action": "sample",
        "run_dir": args.run_dir,
        "pdf": args.pdf,
        "collection": args.collection,
        "data": sampled,
    }


def cmd_batch(args: argparse.Namespace) -> Dict[str, Any]:
    pages = _parse_pages(args.pages)
    with _build_run(args) as run:
        plan = _plan_for(args, run)
        result = run.batch(plan, on_progress=_progress, pages=pages)
    return {
        "action": "batch",
        "run_dir": args.run_dir,
        "pdf": args.pdf,
        "collection": args.collection,
        "data": result,
    }


def cmd_assemble(args: argparse.Namespace) -> Dict[str, Any]:
    with _build_run(args) as run:
        plan = _plan_for(args, run)
        assembled = run.assemble(plan)
        report = None if args.no_qa else run.qa()
    return {
        "action": "assemble",
        "run_dir": args.run_dir,
        "pdf": args.pdf,
        "collection": args.collection,
        "data": {"assemble": _strip_md(assembled), "qa": report},
    }


def cmd_qa(args: argparse.Namespace) -> Dict[str, Any]:
    with _build_run(args) as run:
        report = run.qa()
    return {
        "action": "qa",
        "run_dir": args.run_dir,
        "pdf": args.pdf,
        "collection": args.collection,
        "data": report,
    }


def cmd_status(args: argparse.Namespace) -> Dict[str, Any]:
    with _build_run(args) as run:
        plan = _plan_for(args, run, prepare_if_missing=False)
        info = run.resume_info(plan)
    return {
        "action": "status",
        "run_dir": args.run_dir,
        "pdf": args.pdf,
        "collection": args.collection,
        "data": info,
    }


def cmd_run(args: argparse.Namespace) -> Dict[str, Any]:
    """完整一本：prepare（缺则）→ batch → assemble → qa。"""
    with _build_run(args) as run:
        plan = _plan_for(args, run)
        batch_result = run.batch(plan, on_progress=_progress)
        assembled = run.assemble(plan)
        report = run.qa()
    return {
        "action": "run",
        "run_dir": args.run_dir,
        "pdf": args.pdf,
        "collection": args.collection,
        "data": {
            "batch": batch_result,
            "assemble": _strip_md(assembled),
            "qa": report,
        },
        # 面板/批次管理器要的摘要
        "summary": {
            "ok": bool(report.get("passed")),
            "score": report.get("score"),
            "pdf_pages": batch_result.get("pdf_total"),
            "processed": batch_result.get("processed"),
            "failed_pages": batch_result.get("failed"),
            "md_path": assembled.get("md_path"),
            "pages": len(assembled.get("page_map") or []),
        },
    }


COMMANDS = {
    "prepare": cmd_prepare,
    "sample": cmd_sample,
    "batch": cmd_batch,
    "assemble": cmd_assemble,
    "qa": cmd_qa,
    "status": cmd_status,
    "run": cmd_run,
}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Knowledge Butler OCR worker")
    parser.add_argument("action", choices=sorted(COMMANDS))
    parser.add_argument("--pdf", required=True)
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--collection", required=True)
    parser.add_argument("--plan", default=None)
    parser.add_argument("--pages", default=None)
    parser.add_argument("--engine", default="auto")
    parser.add_argument("--timeout", type=float, default=60.0)
    parser.add_argument("--no-qa", action="store_true")
    return parser


def main(argv: Optional[List[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    signal.signal(signal.SIGTERM, _on_signal)
    signal.signal(signal.SIGINT, _on_signal)
    _emit({
        "type": "event",
        "event": "start",
        "action": args.action,
        "pdf": args.pdf,
        "run_dir": args.run_dir,
        "collection": args.collection,
        "pid": os.getpid(),
    })
    try:
        payload = COMMANDS[args.action](args)
        _emit({"type": "result", "ok": True, **payload})
        return 0
    except OcrError as exc:
        _emit({
            "type": "result",
            "ok": False,
            "action": args.action,
            "error": exc.as_dict(),
        })
        return 3
    except engines.EngineError as exc:  # EngineUnavailable / EngineFailed / PageTimeout
        _emit({
            "type": "result",
            "ok": False,
            "action": args.action,
            "error": exc.as_dict(),
        })
        return 3
    except SystemExit:
        raise
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        _emit({
            "type": "result",
            "ok": False,
            "action": args.action,
            "error": {
                "code": "internal",
                "message": str(exc),
                "detail": {"type": type(exc).__name__},
            },
        })
        return 4


if __name__ == "__main__":
    raise SystemExit(main())
