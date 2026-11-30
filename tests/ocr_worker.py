#!/usr/bin/env python3
"""OCR worker 子进程契约测试。

用法：
  python3 tests/ocr_worker.py

覆盖：
  - prepare 的 JSONL 协议与 plan 落盘
  - run 完整一本（prepare → batch → assemble → qa）
  - sample 指定页
  - status 断点信息
  - 参数/PDF 错误时的退出码与 error JSON
  - 结果里不回传 md 正文（只回路径）

只用标准库 + PyMuPDF；PDF 现造在临时目录，结束后删除。
退出码 0 = 全绿。
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TMP = None
FAILS = []
CHECKS = [0]


def check(name, condition, detail=None):
    CHECKS[0] += 1
    if condition:
        print("PASS %s" % name)
        return True
    message = "FAIL %s" % name
    if detail is not None:
        message += "：%r" % (detail,)
    print(message)
    FAILS.append(message)
    return False


def make_text_pdf(path, pages=6):
    import fitz

    doc = fitz.open()
    doc.set_metadata({"title": "Worker Test Book", "author": "T. Author"})
    for idx in range(1, pages + 1):
        page = doc.new_page(width=595, height=842)
        page.insert_text((72, 90), "Worker Test Book", fontsize=18)
        for k in range(6):
            page.insert_text(
                (72, 140 + k * 24),
                "Line %d on page %d of the worker contract test." % (k + 1, idx),
                fontsize=11,
            )
        page.insert_text((285, 800), "p.%d" % idx, fontsize=9)
    doc.save(path)
    doc.close()


def run_worker(action, pdf, run_dir, extra=None, expect=0):
    cmd = [
        sys.executable, "-m", "server.ocr.worker", action,
        "--pdf", pdf, "--run-dir", run_dir, "--collection", "test",
    ]
    cmd.extend(extra or [])
    proc = subprocess.run(
        cmd, cwd=ROOT, capture_output=True, text=True, timeout=180,
    )
    lines = []
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            lines.append(json.loads(line))
        except ValueError:
            print("BAD JSONL: %r" % (line[:200],))
    results = [x for x in lines if x.get("type") == "result"]
    check("%s 有 result" % action, bool(results), {"stdout": proc.stdout[-800:],
                                                   "stderr": proc.stderr[-800:]})
    result = results[-1] if results else {}
    check("%s 退出码 %d" % (action, expect), proc.returncode == expect,
          {"code": proc.returncode, "stderr": proc.stderr[-800:]})
    if expect == 0:
        check("%s ok" % action, result.get("ok") is True, result.get("error"))
    else:
        check("%s 有 error" % action, bool(result.get("error")), result)
    return result, lines


def main():
    global TMP
    if not os.environ.get("KB_SKIP_OCR_WORKER"):
        try:
            import fitz  # noqa: F401
        except ImportError:
            print("SKIP 缺少 PyMuPDF")
            return 0
    TMP = tempfile.mkdtemp(prefix="kb-ocr-worker-")
    try:
        pdf = os.path.join(TMP, "book.pdf")
        make_text_pdf(pdf)
        run_dir = os.path.join(TMP, "run1")
        os.makedirs(run_dir)

        prep, _ = run_worker("prepare", pdf, run_dir)
        data = prep.get("data") or {}
        plan = data.get("plan") or {}
        check("prepare plan.version", plan.get("version") == 1, plan)
        check("prepare plan.pdf_pages", plan.get("pdf_pages") == 6, plan)
        check("prepare 写 plan.json",
              os.path.isfile(os.path.join(run_dir, "plan.json")))
        check("prepare 写 profile.json",
              os.path.isfile(os.path.join(run_dir, "profile.json")))
        check("prepare 写 inventory.json",
              os.path.isfile(os.path.join(run_dir, "inventory.json")))

        sample, _ = run_worker("sample", pdf, run_dir,
                               ["--pages", "1,3,6"])
        sdata = sample.get("data") or {}
        pages = [r.get("page") for r in (sdata.get("results") or [])]
        check("sample 指定页", pages == [1, 3, 6], pages)
        check("sample 有 metrics", isinstance(sdata.get("metrics"), dict), sdata)

        full, lines = run_worker("run", pdf, run_dir)
        fdata = full.get("data") or {}
        summary = full.get("summary") or {}
        check("run batch 全覆盖",
              (fdata.get("batch") or {}).get("processed") == 6,
              (fdata.get("batch") or {}).get("processed"))
        check("run qa 有六项",
              len((fdata.get("qa") or {}).get("checks") or []) >= 6,
              fdata.get("qa"))
        check("run summary.md_path", bool(summary.get("md_path")), summary)
        check("run 不回传 md 正文", "md" not in (fdata.get("assemble") or {}),
              list((fdata.get("assemble") or {}).keys()))
        for name in ("book.md", "page_map.csv", "anchors.json",
                     "assemble.json", "qa.json"):
            check("run 产出 %s" % name,
                  os.path.isfile(os.path.join(run_dir, name)), name)
        progress = [x for x in lines if x.get("type") == "progress"]
        check("run 有 batch 进度", bool(progress), len(progress))

        status, _ = run_worker("status", pdf, run_dir)
        st = status.get("data") or {}
        check("status 无待办页", not (st.get("pending") or []),
              {"pending": st.get("pending"), "done": st.get("done")})

        bad, _ = run_worker("run", os.path.join(TMP, "nope.pdf"),
                            os.path.join(TMP, "run2"), expect=3)
        check("缺 PDF 错误码", (bad.get("error") or {}).get("code") == "pdf_missing",
              bad.get("error"))

        bad2, _ = run_worker("sample", pdf, run_dir, ["--pages", "x"], expect=3)
        check("坏页码错误码", (bad2.get("error") or {}).get("code") == "bad_pages",
              bad2.get("error"))
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
    print("\n%d checks, %d failed" % (CHECKS[0], len(FAILS)))
    if FAILS:
        for f in FAILS:
            print("  -", f)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
