#!/usr/bin/env python3
"""catalogue / pdflink 单元测试（P13-A）。

用法：
  python3 tests/pdf_catalogue.py

纯标准库 + 系统已有的 PyMuPDF；临时仓库在测试结束时删除。
退出码 0 = 全绿。
"""

import csv
import io
import json
import os
import shutil
import sys
import tempfile
import tracemalloc
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

from server.kb import catalogue, ingest, pdflink, store as store_mod, util
from server.kb.errors import KBError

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


def eq(name, actual, expected):
    return check(name, actual == expected, {"actual": actual, "expected": expected})


def expect_error(name, func, code):
    try:
        func()
    except KBError as exc:
        return eq("%s 错误码" % name, exc.code, code)
    except Exception as exc:  # noqa: BLE001 - 不是契约错误
        return check(name, False, {"unexpected": repr(exc)})
    return check(name, False, "没有抛错")


def build_pdf():
    """3 页：2 页竖版单页 + 1 页横版左右两栏（模拟跨页扫描）。"""
    import fitz

    doc = fitz.open()
    for index in range(2):
        page = doc.new_page(width=595, height=842)
        page.insert_text(
            (72, 100),
            "Portrait page %d. This page has a text layer." % (index + 1),
            fontsize=12,
        )
    page = doc.new_page(width=842, height=595)
    page.insert_text((72, 120), "Left column text for spread detection.", fontsize=12)
    page.insert_text((470, 120), "Right column text for spread detection.", fontsize=12)
    doc.set_metadata({"title": "测试书"})
    data = doc.tobytes()
    doc.close()
    return data


def page_texts(path):
    import fitz

    doc = fitz.open(path)
    texts = [page.get_text() for page in doc]
    doc.close()
    return texts


def main():
    tmp = tempfile.mkdtemp(prefix="kb-pdf-catalogue-")
    try:
        store, collections = store_mod.create_store(
            os.path.join(tmp, "store"), "测试仓库", ["测试合集"]
        )
        col = collections[0]
        check("create_store 返回 collection", col.name == "测试合集", col.name)

        data = build_pdf()
        result = pdflink.ingest_pdf(col, "测试 书.pdf", data)
        eq("ingest_pdf pages", result.get("pages"), 3)
        eq("ingest_pdf sha", result.get("sha256"), util.sha256_bytes(data))
        eq("ingest_pdf duplicate", result.get("duplicate"), False)
        eq("ingest_pdf pdf.pages", result.get("pdf", {}).get("pages"), 3)
        eq("ingest_pdf pdf.spread", result.get("pdf", {}).get("spread"), False)
        pdf_path = util.safe_join(col.path, result["rel_path"])
        check("ingest_pdf 文件落盘", os.path.isfile(pdf_path), pdf_path)
        check(
            "ingest_pdf 文件名被清洗",
            result["rel_path"].startswith("originals/")
            and " " not in result["name"],
            result["rel_path"],
        )

        meta = pdflink.pdf_meta(pdf_path)
        eq("pdf_meta pages", meta.get("pages"), 3)
        eq("pdf_meta encrypted", meta.get("encrypted"), False)
        eq("pdf_meta has_text_layer", meta.get("has_text_layer"), True)
        eq("pdf_meta title", meta.get("title"), "测试书")
        eq("pdf_meta rotation", meta.get("rotation"), 0)
        sizes = {(item["width"], item["height"]): item["count"] for item in meta["page_sizes"]}
        eq("pdf_meta page_sizes", sizes, {(595.0, 842.0): 2, (842.0, 595.0): 1})

        whole = pdflink.detect_spread(pdf_path)
        eq("detect_spread 整本竖版", whole.get("spread"), False)
        check("detect_spread 有 confidence", 0.0 <= whole.get("confidence", -1) <= 1.0, whole)
        check("detect_spread 有 reason", bool(whole.get("reason")), whole)
        spread_page = pdflink.detect_spread(pdf_path, [3])
        eq("detect_spread 横版双栏", spread_page.get("spread"), True)
        check("detect_spread 横版 confidence", spread_page.get("confidence", 0) >= 0.5, spread_page)
        eq("detect_spread 指定竖版页", pdflink.detect_spread(pdf_path, [1, 2]).get("spread"), False)

        # 先插 doc_a（PDF + meta anchors），再验证 sha 去重能返回 doc_id。
        doc_a = util.new_id("doc", 8)
        meta_a = {
            "pdf": result["pdf"],
            "qa": {"score": 92.5},
            "anchors": [
                {
                    "kind": "谱例",
                    "label": "Ex. 1",
                    "title": "Allemande",
                    "book_page": 13,
                    "pdf_page": 13,
                },
                {"label": "Figure 2", "book_page": 2, "pdf_page": 3},
            ],
        }
        ingest._insert_doc_row(
            col,
            doc_a,
            "alpha_pdf",
            "巴赫教程",
            result["rel_path"],
            "upload.pdf",
            "pdf",
            result["sha256"],
            1234,
            result["pages"],
            "ready",
            meta_a,
        )

        duplicate = pdflink.ingest_pdf(col, "另一个名字.pdf", data)
        eq("ingest_pdf 二次去重 duplicate", duplicate.get("duplicate"), True)
        eq("ingest_pdf 二次去重 doc_id", duplicate.get("doc_id"), doc_a)
        eq("ingest_pdf 二次去重 rel_path", duplicate.get("rel_path"), result["rel_path"])
        eq("ingest_pdf originals 只有一个文件", len(os.listdir(os.path.join(col.path, "originals"))), 1)

        info = pdflink.doc_pdf_info(col, col.db.doc(doc_a))
        eq("doc_pdf_info rel_path", info.get("rel_path"), result["rel_path"])
        check("doc_pdf_info abspath", os.path.isfile(info.get("abspath") or ""), info.get("abspath"))
        eq("doc_pdf_info pages", info.get("pages"), 3)
        eq("doc_pdf_info spread", info.get("spread"), False)
        eq("doc_pdf_info page_offset.kind", info["page_offset"].get("kind"), "same")
        eq("doc_pdf_info book_pages", info.get("book_pages"), None)
        eq("doc_pdf_info exists", info.get("exists"), True)

        # ---- attach_pdf：老语料补关联（外部引用 / 复制入库） ------------------
        outside = os.path.join(tmp, "outside")
        os.makedirs(outside, exist_ok=True)
        import fitz

        second = fitz.open()
        page = second.new_page(width=595, height=842)
        page.insert_text((72, 100), "Second book, one page only.", fontsize=12)
        second.set_metadata({"title": "第二本"})
        data_b = second.tobytes()
        second.close()
        src_b = os.path.join(outside, "第二本 原件.pdf")
        with open(src_b, "wb") as handle:
            handle.write(data_b)
        sha_b = util.sha256_bytes(data_b)

        # 造一份"从 PDF 入库"的资料：行上的 sha256 就是 PDF 的 sha256，
        # rel_path 指向 OCR 出来的 md，meta.pdf 只记外部路径。
        doc_b = util.new_id("doc", 8)
        ingest._insert_doc_row(
            col,
            doc_b,
            "beta_pdf",
            "第二本教程",
            "extracted/beta_pdf.md",
            None,
            "pdf",
            sha_b,
            100,
            1,
            "ready",
            {"pdf": {"source_path": src_b, "name": os.path.basename(src_b), "bytes": len(data_b), "pages": 1}},
        )

        external = pdflink.attach_pdf(col, col.db.doc(doc_b), src_b, copy=False)
        eq("attach 外部引用 source_path", external.get("source_path"), src_b)
        eq("attach 外部引用 exists", external.get("exists"), True)
        eq("attach 外部引用不复制", len(os.listdir(os.path.join(col.path, "originals"))), 1)
        external_info = pdflink.doc_pdf_info(col, col.db.doc(doc_b))
        eq("attach 外部引用 external", external_info.get("external"), True)
        eq("attach 外部引用展示名", external_info.get("rel_path"), os.path.basename(src_b))

        copied = pdflink.attach_pdf(col, col.db.doc(doc_b), src_b, copy=True)
        check(
            "attach 复制后 rel_path 指向 originals/",
            str(copied.get("rel_path") or "").startswith("originals/"),
            copied.get("rel_path"),
        )
        eq("attach 复制后 exists", copied.get("exists"), True)
        check(
            "attach 复制后文件存在",
            os.path.isfile(util.safe_join(col.path, copied["rel_path"])),
            copied.get("rel_path"),
        )
        eq("attach 复制后 originals 多一个", len(os.listdir(os.path.join(col.path, "originals"))), 2)
        check("attach 复制后不再记 source_path", not copied.get("source_path"), copied)
        copied_info = pdflink.doc_pdf_info(col, col.db.doc(doc_b))
        eq("attach 复制后 external", copied_info.get("external"), False)
        eq("attach 复制后 rel_path", copied_info.get("rel_path"), copied.get("rel_path"))
        copied_meta = pdflink.doc_meta(col.db.doc(doc_b))
        eq(
            "attach 复制后 meta.pdf.rel_path 指向新副本",
            (copied_meta.get("pdf") or {}).get("rel_path"),
            copied.get("rel_path"),
        )

        # 同一份字节再走一次去重：行 sha256 命中 doc_b，必须返回 originals/ 下的
        # 规范路径（曾经因为 doc_pdf_info 的外部分支返回裸文件名，把 meta 写成
        # 仓库根下一个不存在的文件）。
        again = pdflink.ingest_pdf(col, os.path.basename(src_b), data_b)
        eq("attach 后去重 doc_id", again.get("doc_id"), doc_b)
        check(
            "attach 后去重 rel_path 规范",
            str(again.get("rel_path") or "").startswith("originals/"),
            again.get("rel_path"),
        )
        eq("attach 后去重不再多复制", len(os.listdir(os.path.join(col.path, "originals"))), 2)

        # 后面的 catalogue / rebuild 检查都按 3 份资料、1 个 PDF 计数：这里用完就清掉。
        try:
            os.remove(util.safe_join(col.path, copied["rel_path"]))
        except OSError:
            pass
        col.db.delete_doc(doc_b)
        eq("清理后 originals 回到 1 个", len(os.listdir(os.path.join(col.path, "originals"))), 1)

        offset = pdflink.normalize_page_offset("book = pdf + 15（pdf 1 为封面，无页码）")
        eq("normalize offset kind", offset["kind"], "offset")
        eq("normalize offset delta", offset["delta"], 15)
        eq("normalize offset spread", offset["spread"], False)
        eq("normalize 空值", pdflink.normalize_page_offset(None)["kind"], "same")
        eq("normalize 纯 same", pdflink.normalize_page_offset("book = pdf")["kind"], "same")
        span = pdflink.normalize_page_offset(
            "book = pdf（跨页扫描：一页含原书左右两页，正文先左页后右页）"
        )
        eq("normalize spread kind", span["kind"], "spread")
        eq("normalize spread 标记", span["spread"], True)
        eq(
            "normalize 两段同 delta",
            pdflink.normalize_page_offset(
                "pdf 19-26: book = pdf - 17; pdf 30-165: book = pdf - 17"
            )["delta"],
            -17,
        )
        eq(
            "normalize 分段不同 delta",
            pdflink.normalize_page_offset(
                "pdf 76-80: book = pdf - 11; pdf 81-100: book = pdf - 18; pdf 101-101: book = pdf - 14"
            )["kind"],
            "unknown",
        )
        eq(
            "normalize 全角加号",
            pdflink.normalize_page_offset("book = pdf ＋ 15")["delta"],
            15,
        )
        eq("normalize 垃圾文本", pdflink.normalize_page_offset("见页首说明")["kind"], "unknown")
        eq("normalize dict 幂等", pdflink.normalize_page_offset(offset), offset)
        eq("normalize spread 公式", pdflink.normalize_page_offset(
            "book_left = 2*pdf - 16; book_right = 2*pdf - 15"
        )["kind"], "spread")

        same_info = {"pages": 71, "spread": False, "page_offset": pdflink.normalize_page_offset("book = pdf")}
        eq("book_page_to_pdf same", pdflink.book_page_to_pdf(same_info, 13), 13)
        eq("book_page_to_pdf same 越界", pdflink.book_page_to_pdf(same_info, 72), None)
        plus_info = {"pages": 71, "spread": False, "page_offset": pdflink.normalize_page_offset("book = pdf + 15")}
        eq("book_page_to_pdf offset", pdflink.book_page_to_pdf(plus_info, 30), 15)
        eq("book_page_to_pdf offset 负页", pdflink.book_page_to_pdf(plus_info, 13), None)
        minus_info = {"pages": 80, "spread": False, "page_offset": pdflink.normalize_page_offset("book = pdf - 20")}
        eq("book_page_to_pdf 负 delta", pdflink.book_page_to_pdf(minus_info, 13), 33)
        eq(
            "book_page_to_pdf unknown",
            pdflink.book_page_to_pdf(
                {"pages": 80, "spread": False, "page_offset": pdflink.normalize_page_offset("分段")},
                13,
            ),
            None,
        )
        spread_same = {
            "pages": 71,
            "spread": True,
            "book_pages": [1, 71],
            "page_offset": span,
        }
        eq("book_page_to_pdf spread 同页", pdflink.book_page_to_pdf(spread_same, 13), 13)
        spread_half = {
            "pages": 100,
            "spread": True,
            "book_pages": [1, 200],
            "page_offset": span,
        }
        eq("book_page_to_pdf spread 折半", pdflink.book_page_to_pdf(spread_half, 42), 21)
        spread_far = {
            "pages": 200,
            "spread": True,
            "book_pages": [1, 385],
            "page_offset": span,
        }
        eq("book_page_to_pdf spread 非线性不猜", pdflink.book_page_to_pdf(spread_far, 13), None)
        eq(
            "book_page_to_pdf spread 缺 book_pages",
            pdflink.book_page_to_pdf(
                {"pages": 71, "spread": True, "page_offset": span}, 13
            ),
            None,
        )
        eq("book_page_to_pdf 非数字", pdflink.book_page_to_pdf(same_info, "x"), None)

        # ---- P0：pdf_page_to_book 反向映射 --------------------------------
        eq("pdf_page_to_book same", pdflink.pdf_page_to_book(same_info, 13), 13)
        eq("pdf_page_to_book offset", pdflink.pdf_page_to_book(plus_info, 15), 30)
        eq("pdf_page_to_book 非数字", pdflink.pdf_page_to_book(same_info, "x"), None)
        eq("pdf_page_to_book 坏 info", pdflink.pdf_page_to_book(None, 13), None)
        eq("pdf_page_to_book 非正页", pdflink.pdf_page_to_book(same_info, 0), None)
        eq("pdf_page_to_book 超 PDF 页数", pdflink.pdf_page_to_book(same_info, 72), None)
        eq(
            "pdf_page_to_book unknown 不猜",
            pdflink.pdf_page_to_book(
                {
                    "pages": 80,
                    "spread": False,
                    "page_offset": pdflink.normalize_page_offset("分段"),
                },
                13,
            ),
            None,
        )

        mapped_rev = {
            "pages": 120,
            "spread": False,
            "book_pages": [1, 100],
            "page_offset": pdflink.normalize_page_offset("book = pdf + 15"),
            "book_to_pdf": {"12": 100, 13: 101},
        }
        eq("pdf_page_to_book 映射 str 键", pdflink.pdf_page_to_book(mapped_rev, 100), 12)
        eq("pdf_page_to_book 映射 int 键", pdflink.pdf_page_to_book(mapped_rev, 101), 13)
        eq(
            "pdf_page_to_book 映射未命中走 offset",
            pdflink.pdf_page_to_book(mapped_rev, 50),
            65,
        )
        dup_rev = {
            "pages": 71,
            "spread": False,
            "page_offset": pdflink.normalize_page_offset("book = pdf"),
            "book_to_pdf": {"5": 13, "6": 13},
        }
        eq("pdf_page_to_book 映射多解不猜", pdflink.pdf_page_to_book(dup_rev, 13), None)

        eq("pdf_page_to_book spread 同页", pdflink.pdf_page_to_book(spread_same, 13), 13)
        eq(
            "pdf_page_to_book spread 双页多解不猜",
            pdflink.pdf_page_to_book(spread_half, 21),
            None,
        )
        eq(
            "pdf_page_to_book spread 非线性不猜",
            pdflink.pdf_page_to_book(spread_far, 13),
            None,
        )
        eq(
            "pdf_page_to_book spread 缺 book_pages",
            pdflink.pdf_page_to_book(
                {"pages": 71, "spread": True, "page_offset": span}, 13
            ),
            None,
        )
        spread_edge = {
            "pages": 100,
            "spread": True,
            "book_pages": [1, 199],
            "page_offset": span,
        }
        eq(
            "pdf_page_to_book spread 越界候选剔除",
            pdflink.pdf_page_to_book(spread_edge, 100),
            199,
        )

        # ---- P1-R4：老书 page_offset.raw 分段公式兜底 ----------------------
        bach_raw = (
            "pdf 5-53: book = 2 × pdf - 8；"
            "pdf 54-78: book = 2 × pdf - 10；"
            "pdf 79-164: book = 2 × pdf + 116"
        )
        bach_info = {
            "pages": 164,
            "spread": True,
            "book_pages": [2, 444],
            "page_offset": pdflink.normalize_page_offset(bach_raw),
        }
        eq("R4 公式 kind=unknown", bach_info["page_offset"]["kind"], "unknown")
        eq(
            "pdf_page_to_book 分段公式不反推",
            pdflink.pdf_page_to_book(bach_info, 28),
            None,
        )
        for book_page, pdf_page in (
            (48, 28),
            (49, 28),
            (50, 29),
            (51, 29),
            (96, 52),
            (97, 52),
            (98, 53),
            (99, 54),
            (100, 55),
            (146, 78),
            (444, 164),
        ):
            eq(
                "R4 分段公式 p%d→pdf%d" % (book_page, pdf_page),
                pdflink.book_page_to_pdf(bach_info, book_page),
                pdf_page,
            )
        eq("R4 公式范围外不猜", pdflink.book_page_to_pdf(bach_info, 446), None)
        eq("R4 公式负页不猜", pdflink.book_page_to_pdf(bach_info, 1), None)
        mapped = dict(bach_info)
        mapped["book_to_pdf"] = {"99": 99}
        eq("R4 映射命中优先于公式", pdflink.book_page_to_pdf(mapped, 99), 99)
        truncated_raw = (
            "pdf 8-18: book = pdf - 7；……；"
            "pdf 381-404: book = pdf + 4（共 16 段，逐页见 index/page_map.csv）"
        )
        truncated_info = {
            "pages": 406,
            "spread": True,
            "book_pages": [1, 406],
            "page_offset": pdflink.normalize_page_offset(truncated_raw),
        }
        eq("R4 截断 raw 不猜 p8", pdflink.book_page_to_pdf(truncated_info, 8), None)
        eq("R4 截断 raw 不猜 p400", pdflink.book_page_to_pdf(truncated_info, 400), None)
        precepts_info = {
            "pages": 71,
            "spread": True,
            "book_pages": [1, 71],
            "page_offset": pdflink.normalize_page_offset(
                "book = pdf（跨页扫描：一页含原书左右两页，正文先左页后右页）"
            ),
        }
        eq("R4 不回退 bach_precepts_1994 p48", pdflink.book_page_to_pdf(precepts_info, 48), 48)
        eq("R4 不回退 bach_precepts_1994 p51", pdflink.book_page_to_pdf(precepts_info, 51), 51)

        # ---- P1-D5：copy=true 走流式复制，内存不随文件线性增长 --------------
        big_src = os.path.join(tmp, "big-stream.bin")
        with open(big_src, "wb") as handle:
            block = b"0123456789abcdef" * 65536  # 1MiB
            for _ in range(32):
                handle.write(block)
        big_dst = os.path.join(tmp, "big-stream-copy.bin")
        tracemalloc.start()
        try:
            pdflink._stream_copy(big_src, big_dst)
            _current, peak = tracemalloc.get_traced_memory()
        finally:
            tracemalloc.stop()
        eq("D5 流式复制大小一致", os.path.getsize(big_dst), 32 * 1024 * 1024)
        eq(
            "D5 流式复制内容一致",
            util.sha256_file(big_dst),
            util.sha256_file(big_src),
        )
        check(
            "D5 流式复制峰值内存与文件大小无关",
            peak < 8 * 1024 * 1024,
            {"peak": peak},
        )
        expect_error(
            "D5 非 PDF 路径校验报 bad_request",
            lambda: pdflink._validate_pdf_path(big_src, "big-stream.pdf"),
            "bad_request",
        )
        kept = pdflink._ingest_pdf_from_path(col, "streamed.pdf", src_b)
        eq("D5 路径入库新文件 doc_id 为 None", kept.get("doc_id"), None)
        check(
            "D5 路径入库落到 originals/",
            str(kept.get("rel_path") or "").startswith("originals/"),
            kept.get("rel_path"),
        )
        try:
            os.remove(util.safe_join(col.path, kept["rel_path"]))
        except OSError:
            pass

        # 纯 markdown 书：锚点回退解析正文 🎼 行。
        doc_b = util.new_id("doc", 8)
        md_b = (
            "# Beta\n\n"
            "> 🎼 **谱例 Ex. 10**｜practice in 4 3｜**书 p.13 / PDF p.13**｜谱面未转写\n\n"
            "> 🎼 **Ex. 2**｜**书 p.?? / PDF p.31**｜谱面未转写\n\n"
            "> 🎼 阅读约定：书页与 PDF 页的对应见页首说明。\n"
        )
        md_b_path = os.path.join(col.sources_dir, "beta_md.md")
        util.atomic_write_text(md_b_path, md_b, mode=0o600, backup=False)
        ingest._insert_doc_row(
            col,
            doc_b,
            "beta_md",
            "Markdown 书",
            "sources/beta_md.md",
            "beta.md",
            "md",
            util.sha256_text(md_b),
            len(md_b),
            4,
            "ready",
            {},
        )

        # meta anchors 优先于正文；正文里的 Md Only 不应被采用。
        doc_c = util.new_id("doc", 8)
        md_c = "> 🎼 **Md Only**｜**书 p.1 / PDF p.2**\n"
        util.atomic_write_text(
            os.path.join(col.sources_dir, "gamma_meta.md"),
            md_c,
            mode=0o600,
            backup=False,
        )
        ingest._insert_doc_row(
            col,
            doc_c,
            "gamma_meta",
            "Meta 优先",
            "sources/gamma_meta.md",
            "gamma.md",
            "md",
            util.sha256_text(md_c),
            len(md_c),
            2,
            "ready",
            {
                # meta_json 里的 anchors 有时是 OCR 直接写进去的 JSON 字符串。
                "anchors": json.dumps(
                    [{"kind": "图", "label": "Meta Only", "book_page": 5, "pdf_page": 6}],
                    ensure_ascii=False,
                )
            },
        )

        live_all = catalogue.anchors(col)
        eq("anchors 现场扫描总数", len(live_all), 5)
        eq("anchors doc_id 过滤", len(catalogue.anchors(col, doc_id=doc_b)), 2)
        eq("anchors q 过滤 label", len(catalogue.anchors(col, q="Ex. 10")), 1)
        eq("anchors q 过滤 kind", len(catalogue.anchors(col, q="谱例")), 2)
        eq("anchors q 大小写", len(catalogue.anchors(col, q="ex. 10")), 1)
        eq("anchors q 页码", len(catalogue.anchors(col, q="PDF 31")), 1)
        eq("anchors 未知 doc_id", len(catalogue.anchors(col, doc_id="doc_missing")), 0)
        meta_priority = catalogue.anchors(col, doc_id=doc_c)
        eq("anchors meta 优先条数", len(meta_priority), 1)
        eq("anchors meta 优先 label", meta_priority[0].get("label"), "Meta Only")
        eq("anchors meta 优先 kind", meta_priority[0].get("kind"), "图")

        # 没重建前读文件应 404。
        expect_error("read 重建前 not_found", lambda: catalogue.read(col, "sources.json"), "not_found")
        expect_error(
            "read 路径穿越",
            lambda: catalogue.read(col, "../00_INDEX.md"),
            "path_escape",
        )
        expect_error("read 反斜杠", lambda: catalogue.read(col, "..\\00_INDEX.md"), "path_escape")
        expect_error("read 隐藏文件", lambda: catalogue.read(col, ".hidden"), "path_escape")
        expect_error("read 未知文件", lambda: catalogue.read(col, "other.json"), "not_found")

        rebuilt = catalogue.rebuild(col)
        files = rebuilt.get("files") or {}
        for key, name in (
            ("index_md", "00_INDEX.md"),
            ("sources", "sources.json"),
            ("anchors", "anchors.jsonl"),
            ("page_map", "page_map.csv"),
        ):
            eq("rebuild files.%s" % key, files.get(key), "catalogue/%s" % name)
            check(
                "rebuild 生成 %s" % name,
                os.path.isfile(os.path.join(col.path, "catalogue", name)),
            )
        eq("rebuild counts.sources", rebuilt.get("counts", {}).get("sources"), 3)
        eq("rebuild counts.anchors", rebuilt.get("counts", {}).get("anchors"), 5)
        eq("rebuild counts.pages", rebuilt.get("counts", {}).get("pages"), 3)
        for top in ("index_md", "sources", "anchors", "page_map"):
            eq("rebuild 顶层 %s" % top, rebuilt.get(top), files.get(top))
        eq(
            "read 接受 rebuild 返回的相对路径",
            catalogue.read(col, rebuilt["index_md"])[1],
            "text/markdown",
        )

        index_bytes, index_type = catalogue.read(col)
        eq("read 默认 00_INDEX.md 类型", index_type, "text/markdown")
        index_text = index_bytes.decode("utf-8")
        check("index 含 slug", "alpha_pdf" in index_text and "beta_md" in index_text, index_text[:200])
        check("index 含题名", "巴赫教程" in index_text, index_text[:200])
        check("index 含锚点索引", "## 锚点索引" in index_text, index_text[:200])
        check("index 含 QA", "92.5" in index_text, index_text[:200])
        check("index 不倾倒锚点明细", "Ex. 10" not in index_text, index_text[:200])

        sources_bytes, sources_type = catalogue.read(col, "sources.json")
        eq("read sources 类型", sources_type, "application/json")
        sources = json.loads(sources_bytes.decode("utf-8"))
        eq("sources 条数", len(sources), 3)
        by_slug = {item["slug"]: item for item in sources}
        check("sources alpha 存在", "alpha_pdf" in by_slug, sorted(by_slug))
        alpha = by_slug["alpha_pdf"]
        required = {"doc_id", "slug", "title", "pages", "chars", "anchors", "qa", "sha256", "status"}
        eq("sources 字段齐全", set(alpha), required)
        eq("sources alpha pages", alpha.get("pages"), 3)
        eq("sources alpha anchors", alpha.get("anchors"), 2)
        eq("sources alpha qa", alpha.get("qa"), {"score": 92.5})
        eq("sources alpha sha", alpha.get("sha256"), result["sha256"])
        eq("sources alpha status", alpha.get("status"), "ready")
        eq("sources md pages", by_slug["beta_md"].get("pages"), 4)

        anchors_bytes, anchors_type = catalogue.read(col, "anchors.jsonl")
        eq("read anchors 类型", anchors_type, "application/json")
        lines = [line for line in anchors_bytes.decode("utf-8").splitlines() if line.strip()]
        eq("anchors.jsonl 行数", len(lines), 5)
        records = [json.loads(line) for line in lines]
        expected_keys = {
            "doc_id", "slug", "kind", "label", "title", "book_page", "pdf_page"
        }
        check("anchors.jsonl 每行字段", all(set(item) == expected_keys for item in records), records[:1])
        check("anchors.jsonl 含未知书页", any(item.get("book_page") is None for item in records), records)
        eq("anchors 缓存后总数", len(catalogue.anchors(col)), 5)
        eq("anchors 缓存后 doc_id", len(catalogue.anchors(col, doc_id=doc_a)), 2)
        eq("anchors 缓存后 q", len(catalogue.anchors(col, q="Ex. 10")), 1)
        eq("anchors 缓存后 meta", catalogue.anchors(col, doc_id=doc_c)[0].get("label"), "Meta Only")

        page_bytes, page_type = catalogue.read(col, "page_map.csv")
        eq("read page_map 类型", page_type, "text/csv")
        rows = list(csv.reader(io.StringIO(page_bytes.decode("utf-8"))))
        eq("page_map 表头", rows[0], ["slug", "pdf_page", "book_page", "offset"])
        eq("page_map 行数", len(rows) - 1, 3)
        eq("page_map 第 1 行", rows[1], ["alpha_pdf", "1", "1", "0"])
        eq("page_map 第 3 行", rows[3], ["alpha_pdf", "3", "3", "0"])

        # 幂等：数据文件字节一致，索引只忽略自动生成时间行。
        first = {
            name: catalogue.read(col, name)[0]
            for name in ("sources.json", "anchors.jsonl", "page_map.csv")
        }
        first_index = index_text
        catalogue.rebuild(col)
        for name, payload in first.items():
            eq("rebuild 幂等 %s" % name, catalogue.read(col, name)[0], payload)
        second_index = catalogue.read(col)[0].decode("utf-8")

        def strip_generated(text):
            return "\n".join(
                line for line in text.splitlines() if not line.startswith("> 自动生成于")
            )

        eq("rebuild 幂等 00_INDEX.md", strip_generated(second_index), strip_generated(first_index))

        # 无 PDF 的 md 不应有 page_map，但仍出现在 sources/index。
        check("md 无 PDF 不在 page_map", all(row[0] == "alpha_pdf" for row in rows[1:]), rows)
        expect_error(
            "md 文档 doc_pdf_info not_found",
            lambda: pdflink.doc_pdf_info(col, col.db.doc(doc_b)),
            "not_found",
        )

        # 页面文本层与 cleaned PDF 文件名（只做一次轻量核对）。
        texts = page_texts(pdf_path)
        check("PDF 文字层可读", all("text" in text.lower() for text in texts), texts)
    except Exception:  # noqa: BLE001 - 打印完整堆栈后仍走汇总
        traceback.print_exc()
        FAILS.append("未捕获异常")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    print("\n%d 项检查，%d 项失败" % (CHECKS[0], len(FAILS)))
    if FAILS:
        for item in FAILS:
            print("  ✗ %s" % item)
        return 1
    print("全部通过")
    return 0


if __name__ == "__main__":
    sys.exit(main())
