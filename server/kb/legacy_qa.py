"""把 partimento_kb 旧 OCR 质检报告登记成知识管家现在认识的 ``meta.ocr``。

旧库的正文（``partimento_kb/kb/books/<slug>.md``）与现在
``<collection>/sources/<slug>.md`` 是同一份字节；旧库只有一份 markdown
质检报告，没有 ``meta.ocr.qa.checks``。这个模块只做**只读解析 + 幂等补记**：

- 解析 ``qa/<slug>.report.md`` 的六节数字；
- 与 ``qa/00_summary.report.md`` 的汇总表交叉核对；
- 正文 sha256 不一致时跳过（不能把别的正文的分数贴过来）；
- 已有本站 OCR 记录（带 ``run_dir``）的资料默认跳过，``--force`` 才覆盖。

用法::

    python3 -m server.kb.legacy_qa --store ~/KnowledgeButler \
        --collection baroque --legacy partimento_kb/kb --dry-run

    python3 -m server.kb.legacy_qa --store ~/KnowledgeButler \
        --collection baroque --legacy partimento_kb/kb
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Optional

from . import store as store_mod
from . import util


LEGACY_SOURCE = "partimento_kb-legacy"
CHECK_LABELS = {
    "page_conservation": "页数守恒",
    "page_monotonic": "页码单调",
    "reference_resolution": "引用解析率",
    "anchor_density": "锚点密度",
    "noise_residue": "噪声残留",
    "abnormal_chars": "异常字符率",
}


class LegacyQaError(RuntimeError):
    pass


def _number(text: str) -> Optional[float]:
    text = (text or "").replace(",", "").strip()
    match = re.search(r"-?\d+(?:\.\d+)?", text)
    return float(match.group(0)) if match else None


def _section(text: str, number: int) -> str:
    match = re.search(
        rf"^##\s+{number}\..*?(?=^##\s+\d+\.|\Z)",
        text,
        flags=re.M | re.S,
    )
    return match.group(0) if match else ""


def _match_number(text: str, pattern: str) -> Optional[float]:
    match = re.search(pattern, text or "")
    if not match:
        return None
    return _number(match.group(1))


def parse_report(text: str, slug: str) -> dict[str, Any]:
    """解析单本旧质检报告；缺字段时返回 None，不猜。"""
    found_slug = re.search(r"-\s*slug:\s*`([^`]+)`", text)
    if found_slug and found_slug.group(1) != slug:
        raise LegacyQaError(f"报告 slug 不符：期望 {slug}，实际 {found_slug.group(1)}")

    s1, s2, s3, s4, s5, s6 = (_section(text, i) for i in range(1, 7))
    pdf_pages = _match_number(text, r"页数（PDF）:\s*([\d,]+)")
    logical_pages = _match_number(s1, r"逻辑页:\s*([\d,]+)")
    known_markers = _match_number(s1, r"页标数:\s*([\d,]+)")
    unknown_pages = _match_number(s1, r"未知页码页标:\s*([\d,]+)")
    jumps = _match_number(s2, r"跳变/缺口数:\s*([\d,]+)")
    refs = _match_number(s3, r"正文引用:\s*([\d,]+)")
    resolved = _match_number(s3, r"解析成功:\s*([\d,]+)")
    anchors = _match_number(text, r"谱例锚点:\s*([\d,]+)")
    mentions = _match_number(s4, r"正文\s*`?EX\./Example/谱例`?\s*提及\s*([\d,]+)")
    noise = _match_number(s5, r"可疑行:\s*([\d,]+)")
    abnormal = _match_number(s6, r"异常字符占比:\s*([\d.]+)%")

    rate: Optional[float] = None
    rate_match = re.search(r"解析率:\s*\*\*([\d.]+)%\*\*", s3)
    if rate_match:
        rate = float(rate_match.group(1))
    elif "不适用" not in s3:
        # 既没有数字，也没有明确“不适用”，说明报告格式变了，不能硬猜。
        raise LegacyQaError("引用解析率既不是数字也不是“不适用”")

    missing = [
        name
        for name, value in (
            ("pdf_pages", pdf_pages),
            ("logical_pages", logical_pages),
            ("known_markers", known_markers),
            ("unknown_pages", unknown_pages),
            ("jumps", jumps),
            ("anchors", anchors),
            ("mentions", mentions),
            ("noise", noise),
            ("abnormal", abnormal),
        )
        if value is None
    ]
    if missing:
        raise LegacyQaError("缺少字段：" + ", ".join(missing))
    if refs is None or resolved is None:
        if rate is not None:
            raise LegacyQaError("有解析率但没有引用/解析条数")
        refs, resolved = 0.0, 0.0

    return {
        "slug": slug,
        "pdf_pages": int(pdf_pages),
        "logical_pages": int(logical_pages),
        "known_markers": int(known_markers),
        "unknown_pages": int(unknown_pages),
        "jumps": int(jumps),
        "refs": int(refs),
        "resolved": int(resolved),
        "rate": rate,
        "anchors": int(anchors),
        "mentions": int(mentions),
        "noise": int(noise),
        "abnormal": float(abnormal),
    }


def _check(check_id: str, ok: bool, value: Any, threshold: Any, detail: str) -> dict:
    return {
        "id": check_id,
        "name": check_id,
        "label": CHECK_LABELS[check_id],
        "ok": bool(ok),
        "value": value,
        "threshold": threshold,
        "detail": detail,
    }


def build_ocr_meta(parsed: dict[str, Any], *, chars: int, report_path: str, book_path: str) -> dict:
    """把旧报告映射成 ``server.kb.service._ocr_quality`` 读得懂的结构。"""
    markers = parsed["known_markers"] + parsed["unknown_pages"]
    expected = parsed["logical_pages"]
    page_ok = markers == expected
    checks = [
        _check(
            "page_conservation",
            page_ok,
            markers,
            expected,
            "页标 %d（已知 %d + 未知 %d）/ 预期书页 %d"
            % (markers, parsed["known_markers"], parsed["unknown_pages"], expected),
        ),
        _check(
            "page_monotonic",
            parsed["jumps"] == 0,
            parsed["jumps"],
            0,
            "旧报告记录跳变/缺口 %d 处" % parsed["jumps"],
        ),
    ]

    rate = parsed["rate"]
    if rate is None:
        checks.append(
            _check(
                "reference_resolution",
                True,
                None,
                ">=95%",
                "本书谱例无编号，旧报告标记为不适用",
            )
        )
    else:
        checks.append(
            _check(
                "reference_resolution",
                rate >= 95.0,
                rate,
                ">=95%",
                "正文引用 %d 条，解析 %d 条" % (parsed["refs"], parsed["resolved"]),
            )
        )

    if parsed["mentions"] > 0:
        deviation = abs(parsed["anchors"] - parsed["mentions"]) / parsed["mentions"] * 100.0
        density_ok = deviation <= 30.0
        density_value = round(deviation, 2)
        density_detail = "锚点 %d，正文提及 %d，偏差 %.1f%%" % (
            parsed["anchors"],
            parsed["mentions"],
            deviation,
        )
    else:
        density_ok = True
        density_value = 0.0
        density_detail = "正文没有编号提及，锚点密度不参与判定"
    checks.append(
        _check("anchor_density", density_ok, density_value, "<=30%", density_detail)
    )
    checks.append(
        _check(
            "noise_residue",
            parsed["noise"] <= 9,
            parsed["noise"],
            "<=9 行",
            "旧报告可疑行 %d" % parsed["noise"],
        )
    )
    checks.append(
        _check(
            "abnormal_chars",
            parsed["abnormal"] < 0.5,
            parsed["abnormal"],
            "<0.5%",
            "旧报告异常字符占比 %.3f%%" % parsed["abnormal"],
        )
    )

    ok_count = sum(1 for check in checks if check["ok"])
    score = round(ok_count / len(checks), 3)
    passed = ok_count == len(checks)
    return {
        "run_dir": None,
        "pages": expected,
        "reviewed": False,
        "passed": passed,
        "score": score,
        "quality": LEGACY_SOURCE,
        "qa": {
            "checks": checks,
            "passed": passed,
            "score": score,
            "summary": "%d/%d 项通过" % (ok_count, len(checks)),
            "stats": {
                "pdf_pages": parsed["pdf_pages"],
                "markers": markers,
                "unknown_pages": parsed["unknown_pages"],
                "anchors": parsed["anchors"],
                "refs": parsed["refs"],
                "resolved": parsed["resolved"],
                "jumps": parsed["jumps"],
                "noise": parsed["noise"],
                "bad_chars": int(round(chars * parsed["abnormal"] / 100.0)),
                "chars": chars,
                "legacy_rate": rate,
            },
            "generated_at": None,
            "md_path": None,
        },
        "legacy": {
            "source": LEGACY_SOURCE,
            "report": report_path,
            "book": book_path,
        },
    }


def _sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def _summary_rows(path: Path) -> dict[str, dict]:
    """解析 00_summary.report.md，用于交叉核对。"""
    if not path.is_file():
        return {}
    rows: dict[str, dict] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.startswith("| `"):
            continue
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if len(cells) < 7:
            continue
        slug = cells[0].strip("`")
        rows[slug] = {
            "markers": _number(cells[1]),
            "anchors": _number(cells[2]),
            "rate": _number(cells[3]) if "%" in cells[3] else None,
            "unknown_pages": _number(cells[4]),
            "noise": _number(cells[5]),
            "abnormal": _number(cells[6]),
        }
    return rows


def _warn_if_summary_differs(parsed: dict, summary: dict) -> list[str]:
    warnings = []
    for key, value in (
        ("anchors", parsed["anchors"]),
        ("unknown_pages", parsed["unknown_pages"]),
        ("noise", parsed["noise"]),
        ("abnormal", parsed["abnormal"]),
    ):
        expected = summary.get(key)
        if expected is not None and abs(float(expected) - float(value)) > 1e-9:
            warnings.append(
                "汇总表 %s=%s，单本报告=%s" % (key, expected, value)
            )
    return warnings


def import_legacy(
    store_path: str,
    collection_selector: str,
    legacy_root: str,
    *,
    dry_run: bool = False,
    force: bool = False,
) -> dict:
    legacy_root = Path(legacy_root).expanduser().resolve()
    books_dir = legacy_root / "books"
    qa_dir = legacy_root / "qa"
    if not books_dir.is_dir() or not qa_dir.is_dir():
        raise LegacyQaError("旧库目录不完整：需要 books/ 与 qa/")

    store = store_mod.Store.open(store_path)
    if store is None:
        raise LegacyQaError("仓库不存在：%s" % store_path)
    collection = store.get_collection(collection_selector)
    if collection is None:
        raise LegacyQaError("找不到 collection：%s" % collection_selector)

    summary = _summary_rows(qa_dir / "00_summary.report.md")
    results = []
    for report_path in sorted(qa_dir.glob("*.report.md")):
        if report_path.name.startswith("00_"):
            continue
        slug = report_path.name[: -len(".report.md")]
        doc = collection.db.doc_by_slug(slug)
        row = {
            "slug": slug,
            "status": "skip",
            "reason": None,
            "score": None,
            "citation_rate": None,
        }
        if not doc:
            row["reason"] = "资料库没有这个 slug"
            results.append(row)
            continue
        book_path = books_dir / (slug + ".md")
        source_path = doc.get("source_path") or ""
        if not book_path.is_file() or not source_path or not os.path.isfile(source_path):
            row["reason"] = "找不到旧正文或当前正文"
            results.append(row)
            continue
        if _sha256(str(book_path)) != _sha256(source_path):
            row["reason"] = "正文与旧库不一致，拒绝贴分"
            results.append(row)
            continue

        meta = json.loads(doc.get("meta_json") or "{}")
        existing = meta.get("ocr") if isinstance(meta.get("ocr"), dict) else None
        if existing and existing.get("run_dir") and not force:
            row["reason"] = "已有本站 OCR 记录（--force 才覆盖）"
            results.append(row)
            continue

        try:
            parsed = parse_report(report_path.read_text(encoding="utf-8"), slug)
        except LegacyQaError as exc:
            row["reason"] = str(exc)
            results.append(row)
            continue
        warnings = _warn_if_summary_differs(parsed, summary.get(slug, {}))
        ocr = build_ocr_meta(
            parsed,
            chars=int(doc.get("chars") or 0),
            report_path=str(report_path),
            book_path=str(book_path),
        )
        ocr["qa"]["generated_at"] = datetime.fromtimestamp(
            report_path.stat().st_mtime
        ).astimezone().isoformat(timespec="seconds")
        ocr["qa"]["md_path"] = str(book_path)

        row.update(
            {
                "status": "would-write" if dry_run else "written",
                "score": ocr["score"],
                "checks": "%d/%d"
                % (
                    sum(1 for check in ocr["qa"]["checks"] if check["ok"]),
                    len(ocr["qa"]["checks"]),
                ),
                "citation_rate": ocr["qa"]["stats"].get("legacy_rate"),
                "warnings": warnings,
            }
        )
        if not dry_run:
            meta["ocr"] = ocr
            collection.db.set_doc_meta(doc["doc_id"], meta)
        results.append(row)

    return {
        "store": store.path,
        "collection": collection.collection_id,
        "legacy_root": str(legacy_root),
        "dry_run": dry_run,
        "results": results,
        "written": sum(1 for row in results if row["status"] == "written"),
        "would_write": sum(1 for row in results if row["status"] == "would-write"),
        "skipped": sum(1 for row in results if row["status"] == "skip"),
    }


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store", default="~/KnowledgeButler")
    parser.add_argument("--collection", default="baroque")
    parser.add_argument("--legacy", default="partimento_kb/kb")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--force", action="store_true")
    parser.add_argument("--json", action="store_true", help="输出完整 JSON")
    args = parser.parse_args(argv)
    try:
        result = import_legacy(
            args.store,
            args.collection,
            args.legacy,
            dry_run=args.dry_run,
            force=args.force,
        )
    except LegacyQaError as exc:
        print("失败：%s" % exc, file=sys.stderr)
        return 2

    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(
            "store=%s collection=%s dry_run=%s written=%d would_write=%d skipped=%d"
            % (
                result["store"],
                result["collection"],
                result["dry_run"],
                result["written"],
                result["would_write"],
                result["skipped"],
            )
        )
        for row in result["results"]:
            detail = row.get("reason") or (
                "score=%s checks=%s citation=%s"
                % (row.get("score"), row.get("checks"), row.get("citation_rate"))
            )
            print("  %-42s %-12s %s" % (row["slug"], row["status"], detail))
            for warning in row.get("warnings") or []:
                print("      ! %s" % warning)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
