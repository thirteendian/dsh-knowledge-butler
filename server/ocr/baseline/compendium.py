#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build kb/books/compendium_zh.md from the ready-made Compendium_ZH.md.

The source markdown already carries the full Chinese text and page-boundary
comments `<!-- Original p. N -->`.  The PDF prints its own folio at the foot of
every numbered page (`Original p. N 中文`), including the chapter-opening pages
that are unnumbered.  This script therefore:

  * reads the printed folios from the PDF to get the exact book→PDF page map,
  * treats each `<!-- Original p. N -->` as the END of book page N,
  * converts the following block into book page (next printed folio),
  * turns `> 谱例N：...` / `> 图N：...` caption lines into 🎼 anchors,
  * writes frontmatter / appendix / meta so index + qa pick the book up.
"""
import json
import os
import re
import sys

import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import kbgen as K  # noqa: E402

SRC = os.path.join(ROOT, 'Compendium_ZH.md')
PDF = os.path.join(ROOT, 'original', 'B13_compendium_zh.pdf')
SLUG = 'compendium_zh'
META_DIR = os.path.join(ROOT, 'kb', 'work', 'meta')
META = os.path.join(META_DIR, SLUG + '.json')

TITLE = '即兴艺术汇编（Compendium Improvisation）：依据17、18世纪历史资料的即兴幻想'
AUTHOR = 'Markus Schwenkreis 编（巴塞尔古乐学院 Scripta 第 5 卷）'
YEAR = 2018

CAP_RE = re.compile(r'^(?:>\s*)?(谱例|图)\s*(\d+)\s*(?:[：:]\s*(.*))?$')
HEAD_RE = re.compile(r'^###\s+(.*)$')
PAGE_RE = re.compile(r'^<!--\s*Original p\.\s*(\d+)\s*-->$')
FOOT_RE = re.compile(r'Original\s*p\.\s*(\d+)')


def pdf_folios():
    doc = pymupdf.open(PDF)
    pdf_of, pdf_list = {}, {}
    for i in range(doc.page_count):
        t = doc[i].get_text() or ''
        m = FOOT_RE.findall(t)
        if m:
            n = int(m[-1])
            pdf_of.setdefault(n, i + 1)
            pdf_list.setdefault(n, []).append(i + 1)
    return doc.page_count, pdf_of, pdf_list


def load_segments():
    """Return [(page, pdf, [lines])] in reading order."""
    lines = open(SRC, encoding='utf-8').read().splitlines()
    _, pdf_of, pdf_list = pdf_folios()
    used = {}
    pre, blocks, cur = [], [], None
    started = False
    for l in lines:
        m = PAGE_RE.match(l.strip())
        if m:
            if not started:
                started = True
            else:
                blocks.append(cur)
            cur = []
        elif not started:
            pre.append(l)
        else:
            cur.append(l)
    if cur is not None:
        blocks.append(cur)

    marks = [int(m.group(1)) for l in lines
             if (m := PAGE_RE.match(l.strip()))]
    # a marker closes its page; the block that follows belongs to the NEXT
    # printed folio (unnumbered chapter openers have no marker at all)
    def take(n):
        lst = pdf_list.get(n) or []
        k = used.get(n, 0)
        used[n] = k + 1
        return lst[k] if k < len(lst) else pdf_of.get(n)

    segs = [(1, take(1), pre)]
    for i, lines_i in enumerate(blocks):
        nxt = marks[i + 1] if i + 1 < len(marks) else None
        if nxt is None:
            segs.append((None, 405, lines_i))
        else:
            segs.append((nxt, take(nxt), lines_i))
    return segs, marks


def offset_text(pairs):
    segs = []
    first = {}
    for p, pdf in pairs:
        if p and pdf and p not in first:
            first[p] = pdf
    for p, pdf in sorted(first.items()):
        d = p - pdf
        if segs and segs[-1][2] == d and p == segs[-1][1] + 1:
            segs[-1][1] = p
        else:
            segs.append([p, p, d])
    out = []
    for a, b, d in segs:
        sign = '+' if d >= 0 else '-'
        out.append(f'pdf {a - d}-{b - d}: book = pdf {sign} {abs(d)}')
    if not out:
        return 'book = pdf + ?'
    if len(out) > 6:
        return f'{out[0]}；……；{out[-1]}（共 {len(out)} 段，逐页见 index/page_map.csv）'
    return '；'.join(out)


def clean_title(s):
    s = (s or '').strip().strip('。．.').strip()
    s = re.sub(r'\s+', ' ', s)
    return s or '（无标题）'


def build():
    segs, marks = load_segments()
    pdf_pages, pdf_of, _ = pdf_folios()

    out = []
    anchors, chapters = [], []
    marks_used = 0
    unknown = 0
    counter = set()

    out += ['---',
            f'book: "{TITLE}"',
            f'author: "{AUTHOR}"',
            f'year: {YEAR}',
            f'slug: "{SLUG}"',
            'source_pdf: "original/B13_compendium_zh.pdf"',
            f'pdf_pages: {pdf_pages}',
            'book_pages: "1-408"',
            f'page_offset: "{offset_text([(p, pdf) for p, pdf, _ in segs])}"',
            '---', '',
            f'# {TITLE}', '',
            '> 阅读约定：`〔p.N〕` = 原书第 N 页；`🎼` 行为谱例位置说明，谱面内容未转写，需回原 PDF 查看。',
            '> 本书 PDF 页码与书页码并非固定差值，逐页换算见 frontmatter `page_offset` 与 `index/page_map.csv`。',
            '',
            '> 说明：本书谱例按每篇文章重新编号（每篇从 1 起），因此 `谱例 1` 会在不同文章中重复出现；'
            '`🎼` 行给出的是「本页所见谱例号 + 标题 + 书页/PDF 页」。', '']

    last_page = None
    for page, pdfp, raw in segs:
        texts = [t.strip() for t in raw if t.strip()]
        if page is None:
            marker = f'〔p.??/pdf.{pdfp}〕'
            unknown += 1
        elif page == last_page:
            marker = ''          # one printed page split over two PDF pages
            marks_used += 0
        else:
            marks_used += 1
            marker = f'〔p.{page}〕'
        last_page = page
        out.append('')
        first = False
        k = 0
        for idx, t in enumerate(texts, 1):
            y = idx / max(1, len(texts))
            hm = HEAD_RE.match(t)
            if hm:
                title = clean_title(hm.group(1))
                out.append(marker if not first else '')
                first = True
                out += ['', f'## {title}', '']
                if page:
                    chapters.append(dict(title=title, page=page, pdf=pdfp, y=y))
                continue
            cm = CAP_RE.match(t)
            if cm:
                kind, num, title = cm.group(1), cm.group(2), clean_title(cm.group(3))
                if page is None:
                    continue
                k += 1
                aid = f'p{page}-i{k}'
                while aid in counter:
                    k += 1
                    aid = f'p{page}-i{k}'
                counter.add(aid)
                display = f'谱例 {num}' if kind == '谱例' else f'Fig. {num}'
                head = display if display.startswith('谱例') else f'谱例 {display}'
                desc = '谱面未转写（谱例为排版或影印图，见原 PDF）'
                anchors.append(dict(kind='anchor', y=y, id=aid, display=display,
                                    title=title, page=page, pdf=pdfp,
                                    desc=desc, labels=[]))
                out.append(marker if not first else '')
                first = True
                out += ['', f'> 🎼 **{head}**｜{title}｜'
                            f'**书 p.{page} / PDF p.{pdfp}**｜{desc}', '']
                continue
            body = t[1:].strip() if t.startswith('>') else t
            for j, part in enumerate(K.split_para(body)):
                if not first:
                    out.append(marker + part)
                    first = True
                else:
                    out += ['', part]
        if not first:
            out.append(marker)

    out += ['', '## 附录：谱例总表', '',
            '| 例号 | 标题 | 书页 | PDF页 |', '|---|---|---|---|']
    for a in anchors:
        out.append(f'| {a["display"]} | {a["title"]} | {a["page"]} | {a["pdf"]} |')
    out.append('')

    md_path = os.path.join(ROOT, 'kb', 'books', SLUG + '.md')
    os.makedirs(os.path.dirname(md_path), exist_ok=True)
    open(md_path, 'w', encoding='utf-8').write('\n'.join(out))

    pages_csv = os.path.join(META_DIR, SLUG + '.pages.csv')
    os.makedirs(META_DIR, exist_ok=True)
    with open(pages_csv, 'w', encoding='utf-8') as f:
        f.write('book,pdf_page,half,book_page,source\n')
        for p, pdf, _ in segs:
            if p:
                f.write(f'{SLUG},{pdf},,{p},folio\n')

    meta = dict(slug=SLUG, title=TITLE, author=AUTHOR, year=YEAR,
                pdf_pages=pdf_pages, book_pages='1-408',
                offset=offset_text([(p, pdf) for p, pdf, _ in segs]),
                anchors=anchors, chapters=chapters,
                stats=dict(pages=marks_used, logical=marks_used, book_pages='1-408'),
                meta=dict(kind='ready-markdown', detections=len(pdf_of),
                          jumps=[]))
    json.dump(meta, open(META, 'w', encoding='utf-8'), ensure_ascii=False)
    print(f'compendium: pages {marks_used}, anchors {len(anchors)}, '
          f'unknown {unknown}, pdf {pdf_pages} -> {md_path}')


if __name__ == '__main__':
    build()
