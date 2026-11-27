#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the French Basse Continue facsimile volumes (Fuzeau, 6 vols).

The volumes are pure scans.  Each PDF page is one facsimile sheet and usually
prints two original pages stacked vertically.  Every treatise starts with a
modern 3-line header (SURNAME (First name) / CAPS TITLE / City, Publisher,
Year.) which is the reliable delimiter.  A continuous volume folio is printed
at the bottom centre of each sheet: book page = PDF page + 15 (PDF 1 = cover).

Text is OCR'd with Tesseract (fra); Vision coordinates are not needed here.
"""

import argparse
import csv
import io
import json
import os
import re
import difflib
import subprocess
import sys
import unicodedata
from concurrent.futures import ProcessPoolExecutor
from multiprocessing import Manager

import numpy as np
import pymupdf
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FRBC = os.path.join(ROOT, 'original')
KB = os.path.join(ROOT, 'kb')
BOOKS = os.path.join(KB, 'books')
META = os.path.join(KB, 'work', 'meta')
PAGES = os.path.join(KB, 'work', 'pages_frbc')
TMP = os.path.join(KB, 'work', 'tmp_frbc')
TESS = '/opt/homebrew/bin/tesseract'

sys.path.insert(0, os.path.join(ROOT, 'tools'))
import kbgen  # noqa: E402


VOLS = [
    dict(n='I', slug='frbc200_v1', pdf='B14_frbc200_v1.pdf', pages=286,
         names=['ANONYMES', 'BARTOLOTTI', 'BOYVIN', 'BUTERNE', 'CARRE', 'CHARPENTIER',
                'CHAUMONT', "D'ANGLEBERT", 'DE LA BARRE', 'DELAIR', 'FLEURY', 'MARAIS',
                'NIVERS', 'PERRINE', 'SAINT-LAMBERT']),
    dict(n='II', slug='frbc200_v2', pdf='B15_frbc200_v2.pdf', pages=252,
         names=['CAMPION', 'CHERON', 'CLERAMBAULT', 'COUPERIN', 'DANDRIEU', 'DELAIR',
                'LECLAIR', 'RAMEAU']),
    dict(n='III', slug='frbc200_v3', pdf='B16_frbc200_v3.pdf', pages=266,
         names=['ANONYME', 'CAMPION', 'GERVAIS', 'MONDONVILLE', 'RAMEAU', 'DORNEL',
                'GOUDAL', 'MONTECLAIR', 'SERRE DE RIEUX', 'TRAVENOL', 'FORQUERAY',
                'GUILLEMAIN', 'PINGRE', 'TELEMAN', 'TELEMANN']),
    dict(n='IV', slug='frbc200_v4', pdf='B17_frbc200_v4.pdf', pages=273,
         names=['ALEMBERT', "D'ALEMBERT", 'BLAINVILLE', 'CORRETTE', 'DUBUGARRE',
                'GEMINIANI', 'LAPORTE']),
    dict(n='V', slug='frbc200_v5', pdf='B18_frbc200_v5.pdf', pages=202,
         names=['BETHISY', 'BIFERI', 'CLEMENT', 'DAUBRAI', 'GARNIER', 'GIUSTINI',
                'GONGELOT', "L'ABBE", 'LEBEUF', 'RAMEAU', 'ROUSSEAU', 'SIMON', 'TAPRAY']),
    dict(n='VI', slug='frbc200_v6', pdf='B19_frbc200_v6.pdf', pages=297,
         names=['ANONYMES', 'BENETZRIEDER', 'COUPERIN', 'FROESTLER', 'GOURNAY',
                'LANGLE', 'RADOLPHE', 'ROSSIER']),
]

AUTHOR_LINE = re.compile(r"^([A-ZÀ-ÖØ-Þ][A-ZÀ-ÖØ-Þ'’ .\-]{2,})\s*\(([^)]{2,40})\)\s*$")
CAP_RE = re.compile(r"^(?:ex\.?\s*([0-9IVXLC]+)|(planche|figure|exemple)\b\.?\s*([0-9IVXLC]*))", re.I)
FOLIO_RE = re.compile(r"^\s*(\d{1,4})\s*$")


def norm(t):
    t = (t.replace('\u00ad', '')
         .replace('\ufb01', 'fi').replace('\ufb02', 'fl')
         .replace('“', '"').replace('”', '"')
         .replace('’', "'"))
    t = re.sub(r'\s+', ' ', t).strip()
    return t


def norm_ascii(t):
    t = unicodedata.normalize('NFKD', t)
    t = ''.join(c for c in t if not unicodedata.combining(c))
    return t.replace('Œ', 'OE').replace('œ', 'oe').replace('ß', 'ss')


def page_image(doc, pno, out_png):
    """Largest embedded image (1-bit facsimile) or a 200 dpi render."""
    imgs = doc[pno - 1].get_images(full=True)
    best = None
    for x in imgs:
        try:
            info = doc.extract_image(x[0])
            im = Image.open(io.BytesIO(info['image']))
        except Exception:
            continue
        if im.width * im.height <= 800 * 1000:
            continue
        if best is None or im.width * im.height > best.width * best.height:
            best = im
    if best is None:
        pm = doc[pno - 1].get_pixmap(dpi=200)
        best = Image.frombytes('RGB', (pm.width, pm.height), pm.samples)
    rot = doc[pno - 1].rotation % 360
    if rot:
        best = best.rotate(-rot, expand=True)
    best = best.convert('L')
    best.save(out_png)
    return best


def ocr_tsv(png, outbase):
    subprocess.run([TESS, png, outbase, '-l', 'fra', '--psm', '3',
                    '-c', 'tessedit_create_tsv=1'],
                   capture_output=True)
    path = outbase + '.tsv'
    if not os.path.exists(path):
        return []
    lines = {}
    with open(path, encoding='utf-8', errors='ignore') as f:
        rd = csv.DictReader(f, delimiter='\t', quoting=csv.QUOTE_NONE)
        for r in rd:
            if r.get('level') != '5':
                continue
            t = norm(r.get('text') or '')
            if not t:
                continue
            k = (int(r['block_num']), int(r['par_num']), int(r['line_num']))
            lines.setdefault(k, []).append(r)
    out, W, H = [], None, None
    for k in sorted(lines):
        ws = lines[k]
        left = min(int(w['left']) for w in ws)
        top = min(int(w['top']) for w in ws)
        right = max(int(w['left']) + int(w['width']) for w in ws)
        bot = max(int(w['top']) + int(w['height']) for w in ws)
        W = max(W or 0, right)
        H = max(H or 0, bot)
        confs = []
        for w in ws:
            try:
                confs.append(float(w['conf']))
            except ValueError:
                pass
        out.append(dict(text=' '.join(w['text'] for w in ws),
                        block=k[0], par=k[1], line=k[2],
                        x=left, y=top, w=right - left, h=bot - top,
                        conf=(sum(confs) / len(confs) / 100.0) if confs else 0.0))
    try:
        os.unlink(path)
    except OSError:
        pass
    return out


def detect_header(lines, names):
    """Modern facsimile header: SURNAME (First name) / TITLE / City, Publisher, Year."""
    top = sorted((l for l in lines if l['y'] < 0.75 and l['h'] > 0.0075),
                 key=lambda l: l['y'])
    names = sorted((n.upper() for n in names), key=len, reverse=True)
    for i, l in enumerate(top):
        if l['y'] > 0.50:
            break
        t = re.sub(r'^[^A-Za-zÀ-ÿ]+', '', l['text'].strip())
        if not t:
            continue
        up = norm_ascii(t).upper()
        hit = next((n for n in names if up.startswith(n)), None)
        if not hit:
            for n in names:
                seg = up[:len(n) + 2]
                if len(seg) >= len(n) - 1 and difflib.SequenceMatcher(None, n, seg).ratio() >= 0.78:
                    hit = n
                    break
        if not hit:
            continue
        rest = t[len(hit):].strip(' .,;:-')
        first = ''
        m = re.match(r'^\(([^)]{2,40})\)\s*(.*)$', rest)
        if m:
            first, rest = m.group(1).strip(), m.group(2).strip()
        title = [rest] if len(rest) > 2 else []
        imprint = None
        if len(rest) > 90 and re.search(r'\b1[5-9]\d\d\b', rest):
            return dict(author=hit, first=first, title=rest.rstrip(' .'),
                        imprint='', texts=[l['text'].strip()], y=l['y'])
        texts = [t]
        for j in range(i + 1, min(i + 9, len(top))):
            tt = top[j]['text'].strip()
            if imprint is None and re.search(r'\b1[5-9]\d\d\b|s\.d\.', tt) and ',' in tt:
                imprint = tt
                texts.append(tt)
                break
            if len(tt) >= 6 and not re.match(r'^\d{1,4}$', tt):
                title.append(tt)
                texts.append(tt)
        if imprint and title:
            return dict(author=hit, first=first, title=' '.join(title), imprint=imprint,
                        texts=texts, y=l['y'])
    # fallback: a title+imprint single line (no modern surname line)
    for l in top:
        if l['y'] > 0.42 or l['h'] < 0.009:
            continue
        t = re.sub(r'^[^A-Za-zÀ-ÿ]+', '', l['text'].strip())
        if len(t) < 50 or not re.search(r'\b1[5-9]\d\d\b', t):
            continue
        letters = [c for c in t if c.isalpha()]
        if not letters:
            continue
        upper = sum(1 for c in letters if c.isupper()) / len(letters)
        if upper < 0.55:
            continue
        if not re.search(r'PREMIER|TRAITE|TRAITÉ|METHODE|MÉTHODE|LIVRE|NOUVEAU|PIECES|PIÈCES|REGLE|RÈGLE|ART\b', norm_ascii(t).upper()):
            continue
        return dict(author='', first='', title=t.rstrip(' .'), imprint='',
                    texts=[l['text'].strip()], y=l['y'])
    return None


def titlecase_caps(s):
    s = s.strip()
    if not s:
        return s
    words = []
    for w in s.split():
        if w.isupper() and len(w) > 1:
            words.append(w[0] + w[1:].lower())
        else:
            words.append(w)
    return ' '.join(words)


def caption_of(text):
    m = CAP_RE.match(text)
    if not m:
        return None
    if m.group(1):
        num = m.group(1)
        rest = text[m.end():].strip(' .,;:')
        return f'Ex. {num}', rest
    kind = m.group(2).lower()
    num = m.group(3)
    rest = text[m.end():].strip(' .,;:')
    if not num and len(rest) < 12:
        return None
    if kind == 'exemple':
        return ('Exemple' + (' ' + num if num else '')), rest
    if kind == 'planche':
        return ('Planche' + (' ' + num if num else '')), rest
    return ('Fig.' + (' ' + num if num else '')), rest


def page_records(doc, vol, pno):
    png = os.path.join(TMP, f'{vol["slug"]}_{pno:04d}.png')
    outbase = os.path.join(TMP, f'{vol["slug"]}_{pno:04d}')
    im = page_image(doc, pno, png)
    W, H = im.size
    small = kbgen.resize_long(im, 1600)
    staves = kbgen.detect_staves(small)
    regions = kbgen.merge_staves(staves)
    raw = ocr_tsv(png, outbase)
    try:
        os.unlink(png)
    except OSError:
        pass
    for l in raw:
        l['x'] /= W
        l['y'] /= H
        l['w'] /= W
        l['h'] /= H
    header = None if pno == 1 else detect_header(raw, vol['names'])
    book_page = None if pno == 1 else pno + 15
    return dict(vol=vol['slug'], pdf=pno, book_page=book_page,
                w=W, h=H, lines=raw, staves=staves,
                regions=[[r['x0'], r['y0'], r['x1'], r['y1'], r['systems']] for r in regions],
                header=header)


def load_transcript(rec):
    """Manual vision transcription, if one exists for this page."""
    p = os.path.join(ROOT, 'kb', 'work', 'ms_transcripts',
                     f"{rec['vol']}_{rec['book_page']}.md")
    if not os.path.exists(p):
        return None
    paras, buf = [], []
    for line in open(p, encoding='utf-8'):
        t = line.strip()
        if t.startswith('<!--'):
            continue
        if not t:
            if buf:
                paras.append(' '.join(buf))
                buf = []
            continue
        buf.append(t)
    if buf:
        paras.append(' '.join(buf))
    return paras


def build_page(rec):
    """Return markdown items and anchors for one page."""
    lines = rec['lines']
    H = 1.0
    header = rec['header']
    hdr_text = set()
    if header:
        hdr_text = {norm(x) for x in header.get('texts', [])}
    regions = rec['regions']
    tp = load_transcript(rec)
    if tp is not None:
        if tp:
            items = [(0.001, 'p',
                      '> 手稿页：人工校读转录（DP 视觉逐页校对；[?] 表示不确定，引用前请核对原 PDF）。')]
            for i, para in enumerate(tp):
                items.append((0.010 + i * 0.004, 'p', para))
            return items, header
        items = [(0.0, 'a', dict(id=f'p{rec["book_page"]}-full',
                                 display=f'p{rec["book_page"]}-full',
                                 title='整页谱', page=rec['book_page'], pdf=rec['pdf'],
                                 y=0.0, labels=[],
                                 desc='谱面未转写（手稿谱页，见原 PDF）'))]
        return items, header
    body, caps, items = [], [], []
    used = set()
    paras = {}
    for l in lines:
        t = l['text'].strip()
        if norm(t) in hdr_text:
            continue
        if not t:
            continue
        if FOLIO_RE.match(t) and l['y'] > 0.945:
            continue
        if l['y'] < 0.020 and l['h'] < 0.030:
            continue
        if l['h'] < 0.0035 or len(t) < 2 or l['conf'] < 0.15:
            continue
        cap = caption_of(t)
        if cap:
            caps.append((l, cap))
            used.add(id(l))
            continue
        letters = sum(c.isalpha() for c in t)
        ratio = letters / max(1, len(t))
        if letters < 3 and len(t) < 30:
            continue
        if ratio < 0.45 and len(t) < 60:
            continue
        if ratio < 0.60 and len(t) < 140:
            continue
        if '|' in t and ratio < 0.85:
            continue
        toks = t.split()
        if len(toks) >= 4 and len(t) < 130:
            bad = sum(1 for x in toks
                      if len(x) <= 2 or not re.search(r'[A-Za-zÀ-ÿ]', x)
                      or not re.search(r'[aeiouyàâäéèêëîïôöùûüÿœæ]', x.lower()))
            if bad / len(toks) > 0.5:
                continue
        if len(toks) >= 4:
            avg = sum(len(x) for x in toks) / len(toks)
            if avg < 3.0 and not any(len(x) >= 4 and x.islower() for x in toks):
                continue
        # running heads: repeated short top lines
        if l['y'] < 0.035 and len(t) < 70:
            continue
        paras.setdefault((l.get('block', -1), l.get('par', int(l['y'] * 1000))), []).append(l)
        used.add(id(l))
    if rec.get('deep'):
        # fused engines segment lines differently; rebuild paragraphs by y flow
        all_lines = sorted([l for k in paras for l in paras[k]],
                           key=lambda l: (l['y'], l['x']))
        paras, prev, gid = {}, None, 0
        for l in all_lines:
            if prev is None or (l['y'] - (prev['y'] + prev['h'])) > 0.012 \
                    or (l['y'] - prev['y']) > 0.06 \
                    or (l['x'] - prev['x'] > 0.03
                        and re.search(r'[.!?;:]\s*$', prev['text'])):
                gid += 1
            paras.setdefault(gid, []).append(l)
            prev = l
    # build paragraphs
    groups = []
    for k in sorted(paras, key=lambda k: min(x['y'] for x in paras[k])):
        ws = sorted(paras[k], key=lambda l: (l['y'], l['x']))
        text = ''
        for l in ws:
            t = l['text'].strip()
            if text.endswith('-') and not text.endswith('--'):
                text = text[:-1] + t
            else:
                text = (text + ' ' + t).strip()
        text = re.sub(r'\s+', ' ', text).strip()
        if len(text) < 3:
            continue
        groups.append((min(x['y'] for x in ws), text))
    items = [(y, 'p', t) for y, t in groups]
    # anchors
    ncap = 0
    for l, (disp, rest) in sorted(caps, key=lambda x: (x[0]['y'], x[0]['x'])):
        ncap += 1
        aid = f'p{rec["book_page"]}-i{ncap}' if rec['book_page'] else f'pdf{rec["pdf"]}-i{ncap}'
        title = rest if rest else '（无标题）'
        items.append((l['y'], 'a', dict(id=aid, display=disp, title=title,
                                        page=rec['book_page'], pdf=rec['pdf'],
                                        y=round(l['y'], 4), labels=[],
                                        desc='谱面未转写（影印谱例，见原 PDF）')))
    # whole page of music / facsimile
    body_chars = sum(len(t) for _, k, t in items if k == 'p')
    if body_chars < 40 and (caps or regions):
        ttl = '整页谱'
        if header:
            ttl = header['title'] or ttl
        elif caps:
            ttl = caps[0][1][0] + (' ' + caps[0][1][1] if caps[0][1][1] else '')
        items = [(0.0, 'a', dict(id=f'p{rec["book_page"]}-full', display=f'p{rec["book_page"]}-full',
                                 title=norm(ttl), page=rec['book_page'], pdf=rec['pdf'],
                                 y=0.0, labels=[],
                                 desc=f'谱面未转写（整页影印谱/图版，标题 {norm(ttl)}）'))]
    else:
        confs = [l['conf'] for l in lines if l['conf'] > 0]
        confs.sort()
        med = confs[len(confs) // 2] if confs else 1.0
        deep = rec.get('deep') or {}
        if deep.get('manuscript') and body_chars >= 80:
            # keep the draft, but say plainly that it is not reliable
            items.insert(0, (0.0, 'p',
                             '> 手稿页：自动识别草稿（词表匹配约 %d%%），仅供检索；引用前请核对原 PDF。'
                             % round(100 * deep.get('score_used', 0))))
        elif deep and deep.get('score_used', 0) >= 0.30 and body_chars >= 120:
            pass
        elif confs and (med < 0.42 or (med < 0.50 and body_chars < 700)):
            # handwriting / very poor facsimile: do not feed garbage into the KB
            keep = [it for it in items if it[1] == 'a']
            if not keep:
                keep = [(0.0, 'a', dict(id=f'p{rec["book_page"]}-full',
                                        display=f'p{rec["book_page"]}-full',
                                        title='整页影印', page=rec['book_page'], pdf=rec['pdf'],
                                        y=0.0, labels=[],
                                        desc='正文未转写（手稿或低质影印，OCR 可靠度低，见原 PDF）'))]
            items = keep
    return items, header


def assemble(vol, recs):
    recs = sorted(recs, key=lambda r: r['pdf'])
    title = f'Méthodes & Traités — Basse Continue, vol. {vol["n"]}（影印合集）'
    n = vol['pages']
    first, last = 17, n + 15
    L = ['---',
         f'book: {title}',
         'author: Jean Saint-Arroman（dir.）',
         'year: s.d.',
         f'slug: {vol["slug"]}',
         f'source_pdf: "original/{vol["pdf"]}"',
         f'pdf_pages: {n}',
         f'book_pages: "{first}-{last}"',
         'page_offset: "book = pdf + 15（pdf 1 为封面，无页码）"',
         '---', '',
         f'# {title}', '',
         '> 阅读约定：`〔p.N〕` = 原书第 N 页；`🎼` 行为谱例位置说明，谱面内容未转写，需回原 PDF 查看。',
         '> 本卷为 16–18 世纪影印合集：每页常上下并置两页原件，页标用本卷连续页码，原件页码见页眉。',
         '']
    anchors, chapters, stats = [], [], dict(pages=0, logical=0)
    appendix = ['', '## 谱例索引', '', '| 例号 | 标题 | 书页 | PDF页 |', '|---|---|---|---|']
    for rec in recs:
        if rec['pdf'] == 1:
            continue
        stats['pages'] += 1
        stats['logical'] += 1
        page = rec['book_page']
        items, header = build_page(rec)
        if header:
            disp_author = titlecase_caps(header['author'])
            if header.get('first'):
                disp_author += f' ({header["first"]})'
            head = (disp_author + ' — ') if disp_author else ''
            htitle = re.sub(r'\.\s+[A-ZÀ-Þ]{4,}$', '.', header['title'])
            if header.get('imprint'):
                chap = f'{head}{htitle}（{header["imprint"]}）'
            else:
                chap = f'{head}{header["title"]}'
            chapters.append(dict(title=chap, page=page))
            items.append((-1.0, 'h', '## ' + chap))
        L.append(f'〔p.{page}〕' if page else f'〔p.??/pdf.{rec["pdf"]}〕')
        L.append('')
        for y, kind, val in sorted(items, key=lambda x: (x[0], x[1])):
            if kind == 'h':
                L.append(val)
                L.append('')
            elif kind == 'p':
                L.append(re.sub(r'^#{1,6}\s*', '', val))
                L.append('')
            else:
                anchors.append(val)
                head = f'**谱例 {val["display"]}**' if not val['display'].startswith('谱例') else f'**{val["display"]}**'
                L.append(f'> 🎼 {head}｜{val["title"]}｜**书 p.{val["page"] or "??"} / PDF p.{val["pdf"]}**｜{val["desc"]}')
                L.append('')
                appendix.append(f'| {val["display"]} | {val["title"]} | {val["page"] or "??"} | {val["pdf"]} |')
    L += appendix
    md = '\n'.join(L).rstrip() + '\n'
    os.makedirs(BOOKS, exist_ok=True)
    with open(os.path.join(BOOKS, vol['slug'] + '.md'), 'w', encoding='utf-8') as f:
        f.write(md)
    os.makedirs(META, exist_ok=True)
    meta = dict(title=title, author='Jean Saint-Arroman（dir.）', year='s.d.',
                slug=vol['slug'], pdf_pages=n, book_pages=f'{first}-{last}',
                offset='book = pdf + 15（pdf 1 为封面，无页码）',
                stats=stats, anchors=anchors, chapters=chapters)
    with open(os.path.join(META, vol['slug'] + '.json'), 'w', encoding='utf-8') as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    with open(os.path.join(META, vol['slug'] + '.pages.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.writer(f)
        w.writerow(['book', 'pdf_page', 'half', 'book_page', 'source'])
        for rec in recs:
            if rec['pdf'] == 1:
                continue
            w.writerow([vol['slug'], rec['pdf'], '', rec['book_page'], 'formula'])
    print(f'{vol["slug"]}: {stats["pages"]} pages, {len(anchors)} anchors, {len(chapters)} chapters')


def _work(args):
    vol, pages, force = args
    d = os.path.join(PAGES, vol['slug'])
    os.makedirs(d, exist_ok=True)
    recs = []
    doc = None
    for p in pages:
        path = os.path.join(d, f'p{p:04d}.json')
        if os.path.exists(path) and not force:
            with open(path, encoding='utf-8') as f:
                recs.append(json.load(f))
            continue
        if doc is None:
            doc = pymupdf.open(os.path.join(FRBC, vol['pdf']))
        rec = page_records(doc, vol, p)
        with open(path, 'w', encoding='utf-8') as f:
            json.dump(rec, f, ensure_ascii=False)
        recs.append(rec)
    return recs


def run_vol(vol, force=False, sample=None, workers=8, rebuild=False):
    pages = list(range(2, vol['pages'] + 1))
    if sample:
        pages = [p for p in pages if p in sample]
    # reuse cached records for a full run
    d = os.path.join(PAGES, vol['slug'])
    have = set()
    if os.path.isdir(d):
        for fn in os.listdir(d):
            m = re.match(r'p(\d+)\.json$', fn)
            if m:
                have.add(int(m.group(1)))
    todo = [] if rebuild else [p for p in pages if force or p not in have]
    if not todo and not sample:
        rebuild = True
    chunks = [todo[i::workers] for i in range(workers)]
    chunks = [c for c in chunks if c]
    recs = []
    if rebuild:
        for p in pages:
            with open(os.path.join(d, f'p{p:04d}.json'), encoding='utf-8') as f:
                rec = json.load(f)
            rec['header'] = detect_header(rec['lines'], vol['names'])
            recs.append(rec)
    elif chunks:
        with ProcessPoolExecutor(max_workers=len(chunks)) as ex:
            for part in ex.map(_work, [(vol, c, force) for c in chunks]):
                recs += part
    if sample:
        got = {r['pdf']: r for r in recs if r['pdf'] in set(pages)}
        recs = [got[p] for p in pages if p in got]
    else:
        print(f'{vol["slug"]}: cached {len(have & set(pages))}, new {len(todo)}')
    assemble(vol, recs)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--volume', default='all')
    ap.add_argument('--sample', default='')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--rebuild', action='store_true')
    ap.add_argument('--workers', type=int, default=8)
    args = ap.parse_args()
    os.makedirs(TMP, exist_ok=True)
    vols = VOLS if args.volume == 'all' else [v for v in VOLS if v['slug'] == args.volume or v['n'] == args.volume]
    sample = set()
    if args.sample:
        for part in args.sample.split(','):
            if '-' in part:
                a, b = part.split('-')
                sample |= set(range(int(a), int(b) + 1))
            else:
                sample.add(int(part))
    for v in vols:
        run_vol(v, force=args.force, sample=sample or None, workers=args.workers,
                rebuild=args.rebuild)


if __name__ == '__main__':
    main()
