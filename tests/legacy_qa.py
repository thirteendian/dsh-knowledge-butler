#!/usr/bin/env python3
"""旧 partimento_kb 质检报告 → meta.ocr 的解析契约测试。"""

from __future__ import annotations

import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from server.kb.legacy_qa import (  # noqa: E402
    LegacyQaError,
    build_ocr_meta,
    parse_report,
)


CHECKS = [0]
FAILED = [0]


def check(name, fn):
    CHECKS[0] += 1
    try:
        fn()
        print("PASS %s" % name)
    except Exception as exc:  # noqa: BLE001
        FAILED[0] += 1
        print("FAIL %s: %s" % (name, exc))


SAMPLE = """# 质检报告 · Sample Book

- slug: `sample_book`
- 页数（PDF）: 12
- 书页范围: 1-10
- 页码换算: book = pdf - 2
- 处理页数: 10 / 逻辑页 10
- 谱例锚点: 8

## 1. 页数守恒

- 页标数: 10；未知页码页标: 0；逻辑页: 10

## 2. 页码单调

- 跳变/缺口数: 0

## 3. 引用解析率（硬指标 ≥95%）

- 正文引用: 20；解析成功: 19；解析率: **95.0%**

## 4. 锚点密度

- 锚点 8；正文 `EX./Example/谱例` 提及 20；锚点/100 页 66.7

## 5. 噪声残留

- 可疑行: 2

## 6. 字符异常率

- 异常字符占比: 0.012%（正常应 <0.5%）
"""


def test_parse_numbers():
    parsed = parse_report(SAMPLE, "sample_book")
    assert parsed["pdf_pages"] == 12
    assert parsed["logical_pages"] == 10
    assert parsed["known_markers"] == 10
    assert parsed["refs"] == 20
    assert parsed["resolved"] == 19
    assert parsed["rate"] == 95.0
    assert parsed["anchors"] == 8
    assert parsed["mentions"] == 20
    assert parsed["noise"] == 2


def test_slug_mismatch_rejected():
    try:
        parse_report(SAMPLE, "other_book")
    except LegacyQaError as exc:
        assert "slug" in str(exc)
        return
    raise AssertionError("slug 不符却没有报错")


def test_build_six_checks_and_score():
    parsed = parse_report(SAMPLE, "sample_book")
    meta = build_ocr_meta(
        parsed, chars=10000, report_path="qa/sample_book.report.md", book_path="books/sample_book.md"
    )
    qa = meta["qa"]
    assert len(qa["checks"]) == 6
    by_id = {check["id"]: check for check in qa["checks"]}
    assert by_id["page_conservation"]["ok"] is True
    assert by_id["page_monotonic"]["ok"] is True
    assert by_id["reference_resolution"]["ok"] is True
    assert by_id["reference_resolution"]["value"] == 95.0
    # 8 vs 20 -> 60% 偏差，按现在插件阈值应失败。
    assert by_id["anchor_density"]["ok"] is False
    assert by_id["noise_residue"]["ok"] is True
    assert by_id["abnormal_chars"]["ok"] is True
    assert qa["score"] == 0.833
    assert qa["summary"] == "5/6 项通过"
    assert meta["reviewed"] is False
    assert meta["quality"] == "partimento_kb-legacy"


def test_not_applicable_reference():
    text = SAMPLE.replace(
        "- 正文引用: 20；解析成功: 19；解析率: **95.0%**",
        "- 正文引用: 0；解析成功: 0；解析率: **不适用**（本书谱例无编号）",
    )
    parsed = parse_report(text, "sample_book")
    meta = build_ocr_meta(
        parsed, chars=10000, report_path="qa/sample_book.report.md", book_path="books/sample_book.md"
    )
    check = next(c for c in meta["qa"]["checks"] if c["id"] == "reference_resolution")
    assert check["ok"] is True
    assert check["value"] is None
    assert meta["qa"]["stats"]["legacy_rate"] is None


def test_page_count_mismatch_fails():
    text = SAMPLE.replace("- 页标数: 10；", "- 页标数: 9；")
    parsed = parse_report(text, "sample_book")
    meta = build_ocr_meta(
        parsed, chars=10000, report_path="qa/sample_book.report.md", book_path="books/sample_book.md"
    )
    check = next(c for c in meta["qa"]["checks"] if c["id"] == "page_conservation")
    assert check["ok"] is False
    assert check["value"] == 9


def main():
    check("解析六节数字", test_parse_numbers)
    check("slug 不符拒绝", test_slug_mismatch_rejected)
    check("生成六项检查与分数", test_build_six_checks_and_score)
    check("无编号谱例的引用项不判失败", test_not_applicable_reference)
    check("页标数不符判失败", test_page_count_mismatch_fails)
    print("\n%d checks, %d failed" % (CHECKS[0], FAILED[0]))
    return 0 if FAILED[0] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
