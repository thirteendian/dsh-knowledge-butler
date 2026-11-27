#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Batch OCR / text-layer extraction and KB markdown generation.

Stages:
  extract   PDF -> kb/work/pages/<slug>/pNNNN.json
  build     page JSON -> kb/books/<slug>.md (+ appendix)
  index     -> kb/index/EXAMPLES.md, page_map.csv, notation_index.jsonl, 00_INDEX.md
  qa        -> kb/qa/<slug>.report.md
  all       extract + build + index + qa

Only Apple Vision OCR (tools/vision_ocr) or the PDF's native text layer is used.
"""
import argparse
import csv
import glob
import hashlib
import io
import json
import os
import re
import statistics
import subprocess
import sys
import tempfile
import time
from collections import Counter, defaultdict
from multiprocessing import Pool

import numpy as np
import pymupdf
from PIL import Image, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KB = os.path.join(ROOT, 'kb')
PAGES = os.path.join(KB, 'work', 'pages')
OCR_BIN = os.path.join(ROOT, 'tools', 'vision_ocr')
TMP = os.path.join(KB, 'work', 'tmp')
os.makedirs(TMP, exist_ok=True)

# --------------------------------------------------------------------------
# Book table.  img: scan | render | partimento | text
# --------------------------------------------------------------------------
BOOKS = {
    'gjerdingen_galant_2007': dict(
        file='original/B01_gjerdingen_galant_2007.pdf',
        title='Music in the Galant Style', author='Robert O. Gjerdingen', year=2007,
        publisher='Oxford University Press', img='scan', lang='en-US,de-DE,it-IT,fr-FR',
        prior=-13, num_zone='top', book_pages='1-514', chapter_re=r'^(Chapter|CHAPTER)\s+\d+'),
    'baragwanath_solfeggio_2020': dict(
        file='original/B02_baragwanath_solfeggio_2020.pdf',
        title='The Solfeggio Tradition: A Forgotten Art of Melody in the Long Eighteenth Century',
        author='Nicholas Baragwanath', year=2020,
        publisher='Oxford University Press', img='text', lang='en-US',
        prior=-21, book_pages='1-410', chapter_re=r'^(Chapter|CHAPTER)\s+\d+'),
    'schubert_modal_2007': dict(
        file='original/B03_schubert_modal_2007.pdf',
        title='Modal Counterpoint, Renaissance Style', author='Peter Schubert', year=2007,
        publisher="Oxford University Press", img='render', lang='en-US,de-DE,fr-FR',
        prior=-20, num_zone='both', book_pages='1-356', chapter_re=r'^(Chapter|CHAPTER)\s+\d+',
        dpi=190, orient_retry=True),
    'gregorian_melodic_function': dict(
        file='original/B04_gregorian_melodic_function.pdf',
        title='Melodic Function and Modal Process in Gregorian Chant',
        author='Richard Porterfield', year=2014,
        publisher='City University of New York (PhD dissertation)', img='text', lang='en-US',
        prior=-19, book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER)\s+\d+'),
    'jeppesen_counterpoint_1992': dict(
        file='original/B05_jeppesen_counterpoint_1992.pdf',
        title='Counterpoint: The Polyphonic Vocal Style of the Sixteenth Century',
        author='Knud Jeppesen', year=1992, publisher='Dover Publications',
        img='scan', lang='en-US,de-DE,it-IT',
        prior=-20, num_zone='both', book_pages='1-304', chapter_re=r'^(Chapter|CHAPTER)\s+\d+'),
    'gauldin_16c_counterpoint_2013': dict(
        file='original/B06_gauldin_16c_counterpoint_2013.pdf',
        title='A Practical Approach to Sixteenth-Century Counterpoint',
        author='Robert Gauldin', year=2013, publisher='Waveland Press',
        img='scan', lang='en-US',
        prior=-9, num_zone='both', book_pages='1-313', chapter_re=r'^(Chapter|CHAPTER)\s+\d+'),
    'jeppesen_palestrina_2012': dict(
        file='original/B07_jeppesen_palestrina_2012.pdf',
        title='The Style of Palestrina and the Dissonance', author='Knud Jeppesen', year=2012,
        publisher='Dover Publications', img='scan', lang='en-US,de-DE,it-IT',
        prior=-12, num_zone='top', book_pages='1-306', chapter_re=r'^(Chapter|CHAPTER|[IVX]+\.)\s*'),
    'handel_zh': dict(
        file='original/B08_handel_zh.pdf',
        title='索尔费吉、低音与赋格：亨德尔的写作练习',
        author='路德维希·霍尔特迈尔、约翰内斯·门克、费利克斯·迪尔加滕 编',
        year=2011, publisher='Florian Noetzel（中译本）', img='text', lang='zh-Hans,en-US',
        prior=-1, book_pages='2-313', chapter_re=r'^(第[一二三四五六七八九十]+[章部])',
        zh=True),
    'partimento_art': dict(
        file='original/B09_partimento_art.pdf',
        title='The Art of Partimento: History, Theory, and Practice', author='Giorgio Sanguinetti',
        year=2012, publisher='Oxford University Press', img='partimento', lang='en-US,it-IT,de-DE',
        prior=None, book_pages='1-384', chapter_re=r'^(Chapter|CHAPTER)\s+\d+'),
    'schubert_improvising_2015': dict(
        file='original/B10_schubert_improvising_2015.pdf',
        title='Improvising Early Music', author='Dirk Moelants (ed.); Peter Schubert et al.',
        year=2015, publisher='Leuven University Press', img='text', lang='en-US',
        prior=-1, book_pages='1-136', chapter_re=r'^(Chapter|CHAPTER)\s+\d+'),
    'renwick_langloz_2001': dict(
        file='original/B11_renwick_langloz_2001.pdf',
        title='The Langloz Manuscript: Fugal Improvisation through Figured Bass',
        author='William Renwick', year=2001, publisher='Oxford University Press',
        img='scan', lang='en-US,de-DE', prior=None, num_zone='bottom-center', book_pages='1-?',
        chapter_re=r'^(Chapter|CHAPTER|PART|Part)\s+'),
    'handel_continuo_1990': dict(
        file='original/B12_handel_continuo_1990.pdf',
        title='Continuo Playing According to Handel: His Figured Bass Exercises',
        author='George Frideric Handel; David Ledbetter (ed.)', year=1990,
        publisher='Oxford University Press', img='render', lang='en-US', whole_page='auto',
        prior=-7, num_zone='top', book_pages='1-106', chapter_re=r'^(Chapter|CHAPTER|Part|PART)\s+', dpi=160),
}
IDMAP = {}
try:
    _imp = os.path.join(ROOT, 'kb', 'work', 'id_map.json')
    if os.path.exists(_imp):
        IDMAP = json.load(open(_imp, encoding='utf-8'))
except Exception:
    pass


def book_id(slug):
    return (IDMAP.get(slug) or {}).get('id', '')


ORDER = ['gjerdingen_galant_2007','baragwanath_solfeggio_2020','schubert_modal_2007','gregorian_melodic_function','jeppesen_counterpoint_1992','gauldin_16c_counterpoint_2013','jeppesen_palestrina_2012','handel_zh','partimento_art','schubert_improvising_2015','renwick_langloz_2001','handel_continuo_1990','compendium_zh'] + [f'frbc200_v{i}' for i in range(1,7)] + list(BOOKS.keys() - set(['gjerdingen_galant_2007','baragwanath_solfeggio_2020','schubert_modal_2007','gregorian_melodic_function','jeppesen_counterpoint_1992','gauldin_16c_counterpoint_2013','jeppesen_palestrina_2012','handel_zh','partimento_art','schubert_improvising_2015','renwick_langloz_2001','handel_continuo_1990']))


# --------------------------------------------------------------------------
# small helpers
# --------------------------------------------------------------------------
def split_para(t, limit=1000):
    if len(t) <= 1400:
        return [t]
    parts = []
    while len(t) > 1400:
        cut = max(t.rfind('。', 0, limit), t.rfind('. ', 0, limit),
                  t.rfind('！', 0, limit), t.rfind('？', 0, limit))
        if cut < 400:
            cut = limit
        parts.append(t[:cut + 1].strip())
        t = t[cut + 1:].strip()
    if t:
        parts.append(t)
    return parts


def norm_text(s):
    s = re.sub(r'[\ue000-\uf8ff]', '', s)  # Symbol 字体私用区（Greek/music 符号），无检索价值
    s = s.replace('\u00ad', '').replace('\ufb01', 'fi').replace('\ufb02', 'fl')
    s = s.replace('“', '"').replace('”', '"').replace('‘', "'").replace('’', "'")
    s = re.sub(r'\s+', ' ', s)
    return s.strip()


def is_cjk(s):
    return bool(re.search(r'[\u4e00-\u9fff]', s))


def ocr_image(im, lang):
    fd, path = tempfile.mkstemp(suffix='.png', dir=TMP)
    os.close(fd)
    try:
        im.save(path)
        out = subprocess.run([OCR_BIN, path, lang], capture_output=True, text=True).stdout
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    lines = []
    for raw in out.splitlines():
        parts = raw.split('\t')
        if len(parts) < 3:
            continue
        try:
            x, y, w, h = [float(v) for v in parts[0].split(',')]
            conf = float(parts[1])
        except ValueError:
            continue
        text = norm_text('\t'.join(parts[2:]))
        if text:
            lines.append(dict(text=text, x=x, y=y, w=w, h=h, conf=conf))
    lines.sort(key=lambda l: (l['y'], l['x']))
    return lines


def max_run(row):
    d = np.diff(np.concatenate(([0], row.astype(np.int8), [0])))
    starts = np.where(d == 1)[0]
    ends = np.where(d == -1)[0]
    return int((ends - starts).max()) if len(starts) else 0


def _maxrun_gap(row, gap):
    idx = np.where(row)[0]
    if not len(idx):
        return 0
    best = 1
    s = p = idx[0]
    for x in idx[1:]:
        if x - p <= gap:
            p = x
        else:
            best = max(best, p - s + 1)
            s = p = x
    return max(best, p - s + 1)


def detect_staves(im):
    """Detect five-line staves; tolerant of dashed/light scan lines."""
    a = np.array(im.convert('L'))
    H, W = a.shape
    ink = a < 215
    gap = max(12, int(0.012 * W))
    cand = []
    for y in range(H):
        row = ink[y]
        if row.mean() < 0.08:
            continue
        if _maxrun_gap(row, gap) > 0.25 * W:
            cand.append(y)
    clusters = []
    s = p = None
    for y in cand:
        if s is None:
            s = p = y
        elif y - p <= 1:
            p = y
        else:
            clusters.append((s, p))
            s = p = y
    if s is not None:
        clusters.append((s, p))
    clusters = [c for c in clusters if c[1] - c[0] <= 10]
    groups = []
    for i in range(len(clusters) - 4):
        g = clusters[i:i + 5]
        cs = [(a0 + b0) / 2 for a0, b0 in g]
        d = np.diff(cs)
        if d.min() > 2 and d.max() <= 2.8 * d.min() and 6 <= d.mean() <= 40:
            groups.append(dict(y0=g[0][0], y1=g[-1][1], gap=float(d.mean()), lines=[c[0] for c in g]))
    out = []
    kept = []
    for g in groups:
        if any(not (g['y1'] < o['y0'] or g['y0'] > o['y1']) for o in kept):
            continue
        kept.append(g)
        rows = []
        for y in range(g['y0'], g['y1'] + 1):
            if ink[y].any():
                rows.append(y)
        xs = []
        for y in g['lines']:
            idx = np.where(ink[y])[0]
            if len(idx):
                xs += [int(idx.min()), int(idx.max())]
        x0 = min(xs) if xs else 0
        x1 = max(xs) if xs else W
        out.append([x0 / W, g['y0'] / H, x1 / W, g['y1'] / H, round(g['gap'], 1)])
    return out


def merge_staves(staves):
    """Merge staves into example regions. Returns list of dict(y0,y1,staves=[...])."""
    if not staves:
        return []
    st = sorted(staves, key=lambda s: s[1])
    heights = [s[3] - s[1] for s in st]
    med_h = statistics.median(heights)
    regions = []
    cur = dict(y0=st[0][1], y1=st[0][3], x0=st[0][0], x1=st[0][2], staves=[st[0]])
    for s in st[1:]:
        gap = s[1] - cur['y1']
        if gap < 3.0 * med_h:
            cur['y1'] = max(cur['y1'], s[3])
            cur['x0'] = min(cur['x0'], s[0])
            cur['x1'] = max(cur['x1'], s[2])
            cur['staves'].append(s)
        else:
            regions.append(cur)
            cur = dict(y0=s[1], y1=s[3], x0=s[0], x1=s[2], staves=[s])
    regions.append(cur)
    # number of systems: group staves in region the same way
    for r in regions:
        systems = 1
        for a, b in zip(r['staves'], r['staves'][1:]):
            if b[1] - a[3] >= 3.0 * med_h:
                systems += 1
        r['systems'] = systems
    return regions


def content_bbox(im):
    """Trim black scan borders; returns (x0,y0,x1,y1) pixels."""
    g = np.array(im.convert('L'))
    H, W = g.shape
    white = g > 195
    cf = white.mean(axis=0)
    rf = white.mean(axis=1)
    cols = np.where(cf > 0.15)[0]
    rows = np.where(rf > 0.15)[0]
    if not len(cols) or not len(rows):
        return (0, 0, W, H)
    return (int(cols.min()), int(rows.min()), int(cols.max()) + 1, int(rows.max()) + 1)


def resize_long(im, long_side):
    w, h = im.size
    s = long_side / max(w, h)
    if abs(s - 1) < 0.03:
        return im
    return im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.LANCZOS)


def to_gray(im):
    if im.mode == 'L':
        return im
    return im.convert('RGB')


def remove_red(im):
    """Whiten red-pen annotations (R - max(G,B) > 40)."""
    a = np.array(im.convert('RGB')).astype(np.int16)
    r, g, b = a[:, :, 0], a[:, :, 1], a[:, :, 2]
    mask = (r - np.maximum(g, b)) > 40
    if mask.mean() < 0.001:
        return im
    a[mask] = 255
    return Image.fromarray(a.astype(np.uint8))


# --------------------------------------------------------------------------
# page images
# --------------------------------------------------------------------------
def pick_embedded(doc, page):
    best = None
    for im in page.get_images(full=True):
        try:
            info = doc.extract_image(im[0])
            g = Image.open(io.BytesIO(info['image']))
        except Exception:
            continue
        w, h = g.size
        if w < 900 or h < 1200 or w * h < 1_200_000:
            continue
        ar = w / h
        if not (0.35 < ar < 1.25) and not (w > h and 1.25 <= ar < 2.3):
            continue
        if best is None or w * h > best[0] * best[1]:
            best = (w, h, g)
    return best[2] if best else None


def render_pix(page, dpi):
    pix = page.get_pixmap(dpi=dpi, alpha=False)
    return Image.frombytes('RGB', (pix.width, pix.height), pix.samples)


def split_halves(im):
    """Detect two book pages on a spread scan (dark background); return (left, right)."""
    g = np.array(im.convert('L'))
    white = g > 195
    H, W = g.shape
    cf = white.mean(axis=0)
    rf = white.mean(axis=1)
    cols = np.where(cf > 0.15)[0]
    rows = np.where(rf > 0.15)[0]
    if not len(cols) or not len(rows):
        return None
    x0, x1 = int(cols.min()), int(cols.max()) + 1
    y0, y1 = int(rows.min()), int(rows.max()) + 1
    if x1 - x0 < 0.5 * W:
        return None
    # darkest column near the middle is the gutter
    a0 = int(x0 + 0.35 * (x1 - x0))
    a1 = int(x0 + 0.65 * (x1 - x0))
    band = white[:, a0:a1]
    bcf = band.mean(axis=0)
    gx = a0 + int(np.argmin(bcf))
    if bcf.min() > 0.35:
        gx = (x0 + x1) // 2
    halves = []
    for a, b in ((x0, gx), (gx, x1)):
        sub = im.crop((max(0, a - 4), max(0, y0 - 4), min(W, b + 4), min(H, y1 + 4)))
        cx0, cy0, cx1, cy1 = content_bbox(sub)
        sub = sub.crop((cx0, cy0, cx1, cy1))
        if sub.width < 0.3 * W:
            return None
        halves.append(sub)
    return halves[0], halves[1]


def strip_numbers(im, lang='en-US'):
    """OCR top 10% + bottom 8% of the content box for folio numbers."""
    x0, y0, x1, y1 = content_bbox(im)
    ch = y1 - y0
    top = im.crop((x0, y0, x1, y0 + int(0.10 * ch)))
    bot = im.crop((x0, y1 - int(0.08 * ch), x1, y1))
    w = max(top.width, bot.width)
    gap = max(20, int(0.02 * ch))
    canvas = Image.new('L', (w, top.height + gap + bot.height), 255)
    canvas.paste(top.convert('L'), (0, 0))
    canvas.paste(bot.convert('L'), (0, top.height + gap))
    scale = 3
    cw, chh = canvas.size
    if cw * scale > 3600:
        scale = max(1.5, 3600 / cw)
    canvas = canvas.resize((int(cw * scale), int(chh * scale)), Image.LANCZOS)
    split = (top.height + gap / 2) / canvas.height
    out = []
    for l in ocr_image(canvas, lang):
        t = l['text'].strip()
        m = re.fullmatch(r'(\d{1,4})', t)
        if not m:
            continue
        n = int(m.group(1))
        if not (1 <= n <= 900):
            continue
        out.append((n, 'top' if l['y'] < split else 'bottom', round(l['conf'], 2)))
    return out


def native_folio(lines):
    out = []
    if not lines:
        return out
    for l in lines[:4]:
        t = l['text'].strip()
        m = re.fullmatch(r'(\d{1,4})', t)
        if m and 1 <= int(m.group(1)) <= 900:
            out.append((int(m.group(1)), 'top', 1.0, round(l['x'], 2)))
    for l in lines[-5:]:
        t = l['text'].strip()
        m = re.fullmatch(r'(\d{1,4})', t)
        if m and 1 <= int(m.group(1)) <= 900:
            out.append((int(m.group(1)), 'bottom', 1.0, round(l['x'], 2)))
        m = re.search(r'Original\s*p\.?\s*(\d{1,4})', t, re.I)
        if m and 1 <= int(m.group(1)) <= 900:
            out.append((int(m.group(1)), 'footer', 1.0, round(l['x'], 2)))
    return out


def page_records(doc, pi, cfg):
    page = doc[pi]
    pdf_page = pi + 1
    kind = cfg['img']
    if kind == 'text':
        d = page.get_text('dict')
        H = page.rect.height or 1
        W = page.rect.width or 1
        lines = []
        for bi, block in enumerate(d.get('blocks', [])):
            if block.get('type') != 0:
                continue
            for line in block.get('lines', []):
                spans = line.get('spans', [])
                text = norm_text(''.join(s.get('text', '') for s in spans))
                if not text:
                    continue
                x0, y0, x1, y1 = line['bbox']
                size = max((s.get('size', 0) for s in spans), default=0)
                lines.append(dict(text=text, x=x0 / W, y=y0 / H, w=(x1 - x0) / W,
                                  h=(y1 - y0) / H, conf=1.0, size=size / H, b=bi))
        lines.sort(key=lambda l: (round(l['y'], 4), l['x']))
        imgs = [dict(x=a[0] / W, y=a[1] / H, w=(a[2] - a[0]) / W, h=(a[3] - a[1]) / H)
                for a in (i['bbox'] for i in page.get_image_info())]
        return [dict(pdf_page=pdf_page, half=None, lines=lines, staves=[], images=imgs,
                     rotated=False, w=int(W), h=int(H),
                     num_candidates=native_folio(lines))]

    if kind == 'spread':
        im = pick_embedded(doc, page) or render_pix(page, 130)
        if getattr(page, 'rotation', 0):
            im = im.rotate(-page.rotation, expand=True)
        halves = split_halves(im)
        if not halves and im.width > im.height * 1.1:
            W, H = im.size
            halves = [im.crop((0, 0, W // 2, H)), im.crop((W // 2, 0, W, H))]
        if not halves:
            halves = [im.convert('L')]
        lines, staves = [], []
        n = len(halves)
        for hi, sub in enumerate(halves):
            sub = resize_long(sub.convert('L'), 2100)
            ls = ocr_image(sub, cfg['lang'])
            for l in ls:
                l = dict(l)
                l['y'] = l['y'] / n + hi / n
                l['h'] = l['h'] / n
                l['half'] = hi
                lines.append(l)
        lines.sort(key=lambda l: (round(l['y'], 4), l['x']))
        return [dict(pdf_page=pdf_page, half=None, lines=lines, staves=[], images=[],
                     rotated=False, w=int(im.width), h=int(im.height),
                     num_candidates=[(pdf_page, 'spread', 1.0)], book_page=pdf_page)]

    if kind == 'partimento':
        im = pick_embedded(doc, page) or render_pix(page, 130)
        halves = split_halves(im)
        if not halves:
            W, H = im.size
            out = []
            for half in ('L', 'R'):
                bp = 2 * pdf_page - (16 if half == 'L' else 15)
                out.append(dict(pdf_page=pdf_page, half=half, lines=[], staves=[], images=[],
                                rotated=False, w=int(W), h=int(H),
                                num_candidates=[(bp, 'formula', 1.0)], book_page=bp))
            return out
        recs = []
        for half, sub in zip(('L', 'R'), halves):
            sub = resize_long(sub.convert('L'), 2400)
            staves = detect_staves(sub)
            lines = ocr_image(sub, cfg['lang'])
            bp = 2 * pdf_page - (16 if half == 'L' else 15)
            recs.append(dict(pdf_page=pdf_page, half=half, lines=lines, staves=staves,
                             rotated=False, w=sub.width, h=sub.height,
                             num_candidates=[(bp, 'formula', 1.0)], book_page=bp))
        return recs

    if kind == 'render':
        im = render_pix(page, cfg.get('dpi', 180))
        im = resize_long(to_gray(im), 2200)
        lines = ocr_image(im, cfg['lang'])
        staves = detect_staves(im)
        nums = [] if cfg.get('prior') is not None else strip_numbers(im, cfg.get('num_zone', 'both'))
        rec = dict(pdf_page=pdf_page, half=None, lines=lines, staves=staves, rotated=False,
                   w=im.width, h=im.height, num_candidates=nums)
        # orientation retry: score page whose caption did not survive upright OCR
        if cfg.get('orient_retry'):
            has_cap = any(CAPTION_RE.match(l['text']) for l in lines)
            chars = sum(len(l['text']) for l in lines)
            if not has_cap or chars < 450:
                rim = resize_long(im.rotate(-90, expand=True), 2200)
                rlines = ocr_image(rim, cfg['lang'])
                rchars = sum(len(l['text']) for l in rlines)
                rcap = any(CAPTION_RE.match(l['text']) for l in rlines)
                score0 = (1000 if has_cap else 0) + chars
                score1 = (1000 if rcap else 0) + rchars
                if score1 > score0 * 1.15:
                    fixed = []
                    for l in rlines:
                        t = l['text']
                        if re.match(r'^[a-zA-Z]{0,2}ample\s+[IVXLC0-9]', t):
                            l = dict(l, text=re.sub(r'^[a-zA-Z]{0,2}ample', 'Example', t))
                        fixed.append(l)
                    rlines = [l for l in fixed
                              if caption_match(l['text']) or len(l['text']) > 80
                              or l['h'] > 0.02]
                    rec.update(lines=rlines, staves=detect_staves(rim), rotated=True,
                               w=rim.width, h=rim.height)
        return [rec]

    # scan
    im = pick_embedded(doc, page)
    if im is not None:
        probe = np.array(im.convert('L'))
        if probe.mean() < 80 or probe.mean() > 252:
            im = None
    if im is None:
        im = render_pix(page, cfg.get('dpi', 200))
    im = remove_red(im)
    im = resize_long(to_gray(im).convert('L'), 2200)
    lines = ocr_image(im, cfg['lang'])
    staves = detect_staves(im)
    nums = [] if cfg.get('prior') is not None else strip_numbers(im, cfg.get('num_zone', 'both'))
    return [dict(pdf_page=pdf_page, half=None, lines=lines, staves=staves, rotated=False,
                 w=im.width, h=im.height, num_candidates=nums)]


CAPTION_RE = re.compile(
    r'^(EXS?\.|EX\.|EXAMPLES?|EXAMPLE|Examples?|Example|Ex\.|FIGURES?|FIGURE|Figures?|Figure|Fig\.|ESEMPIO|Esempio|Beispiel|Beyspiel|Exempel|Figur|Tavola|Tableau|Planche|谱例|No\.)\s*'
    r'([0-9]+(?:\s*[.\-–]\s*[0-9]+)?|[IVXLC]+(?:\s*[.\-–]\s*[0-9]+)?|I[oO])([a-zA-Z])?', re.IGNORECASE)

# 行内题注：[Example 6, f. 28v/f. 1v]（Charpentier 等双语对照谱例）
INLINE_CAP_RE = re.compile(
    r'\[\s*(Examples?|Exemples?|EXAMPLES?|EXEMPLE|Example|Exemple|Figures?|Figure|Fig\.?)\s*'
    r'([0-9]{1,3}|[A-Z])(?:\s*[.\-–]\s*([0-9]{1,3}))?'
    r'\s*,?\s*([^\]]{0,200})\]')


# --------------------------------------------------------------------------
# folio numbers
# --------------------------------------------------------------------------
def strip_numbers(im, zone='both', lang='en-US'):
    x0, y0, x1, y1 = content_bbox(im)
    H, W = y1 - y0, x1 - x0
    bands = []
    if zone in ('top', 'both'):
        bands.append(('top', im.crop((x0, y0 + int(0.02 * H), x1, y0 + int(0.13 * H)))))
    if zone in ('bottom', 'both'):
        bands.append(('bottom', im.crop((x0, y0 + int(0.84 * H), x1, y0 + int(0.94 * H)))))
    if zone == 'bottom-center':
        bands.append(('bottom', im.crop((x0 + int(0.26 * W), y0 + int(0.84 * H),
                                         x0 + int(0.74 * W), y0 + int(0.94 * H)))))
    out = []
    for z, b in bands:
        b = b.convert('L')
        scale = 4 if zone == 'bottom-center' else 3
        b = b.resize((int(b.width * scale), int(b.height * scale)), Image.LANCZOS)
        if b.width > 3600:
            f = 3600 / b.width
            b = b.resize((int(b.width * f), int(b.height * f)), Image.LANCZOS)
        for l in ocr_image(b, lang):
            t = l['text'].strip()
            m = re.fullmatch(r'(\d{1,4})', t)
            if m:
                n = int(m.group(1))
                if 1 <= n <= 900:
                    out.append((n, z, round(l['conf'], 2), round(l['x'], 2)))
    if not out:
        out = folio_fallback(im, zone, lang)
    return out


def native_folio(lines):
    out = []
    for l in lines:
        t = l['text'].strip()
        t = re.sub(r'(?<=[0-9])\.I(?![A-Za-z0-9])', '.1', t)
        t = re.sub(r'(?<=[0-9])\.I(?=[0-9])', '.1', t)
        if not re.fullmatch(r'\d{1,4}', t):
            continue
        if l['y'] < 0.13 or l['y'] + l['h'] > 0.85:
            if l['w'] < 0.25:
                out.append((int(t), 'top' if l['y'] < 0.5 else 'bottom', 1.0, round(l['x'], 2)))
    # 页眉/页脚里夹着页码的版式（如 "2  Massimiliano Guido" / "Introduction  3"）
    for l in lines:
        if not (l['y'] < 0.13 or l['y'] + l['h'] > 0.85):
            continue
        t = l['text'].strip()
        m = re.match(r'^(\d{1,4})\s+[A-ZÀ-Þ]', t) or re.search(r'[A-Za-zÀ-ÿ].*?\s(\d{1,4})$', t)
        if m and 1 <= int(m.group(1)) <= 900:
            out.append((int(m.group(1)), 'top' if l['y'] < 0.5 else 'bottom', 0.6, round(l['x'], 2)))
    return out


def build_page_map(cfg, recs):
    """Assign book_page to every record.  recs sorted by (pdf_page, half)."""
    if cfg['img'] == 'partimento':
        for r in recs:
            bp = r.get('book_page')
            r['book_page'] = bp if (bp and bp >= 1) else None
        return recs, dict(kind='formula', offset=None, jumps=[])

    prior = cfg.get('prior')
    candidates = {}
    for r in recs:
        key = (r['pdf_page'], r.get('half'))
        cands = list(r.get('num_candidates') or [])
        # keep only plausible candidates
        good = []
        for c in cands:
            n = c[0]
            d = n - r['pdf_page']
            if prior is not None:
                if abs(d - prior) <= 4:
                    good.append(c)
                elif not good:
                    pass
            else:
                good.append(c)
        if good:
            # prefer bottom zone, then highest confidence
            good.sort(key=lambda c: (c[1] != 'bottom', -c[2]))
            candidates[key] = good[0][0]
        else:
            candidates[key] = None

    # detected (pdf, book)
    det = [(p, n) for (p, h), n in candidates.items() if n and h is None]
    det.sort()
    # collapse duplicate pdf pages
    dmap = {}
    for p, n in det:
        dmap.setdefault(p, []).append(n)
    det = [(p, Counter(v).most_common(1)[0][0]) for p, v in sorted(dmap.items())]
    if prior is None and len(det) >= 5:
        ds = [n - p for p, n in det]
        keep = []
        for i, (p, n) in enumerate(det):
            nb = [ds[j] for j in range(max(0, i - 3), min(len(ds), i + 4)) if j != i]
            nb.sort()
            med = nb[len(nb) // 2] if nb else ds[i]
            if abs(ds[i] - med) <= 3:
                keep.append((p, n))
            else:
                candidates[(p, None)] = None
        det = keep

    segs = []
    if det:
        cur = det[0][1] - det[0][0]
        start = det[0][0]
        for p, n in det[1:]:
            d = n - p
            if abs(d - cur) >= 2:
                segs.append((start, p - 1, cur))
                start = p
                cur = d
        segs.append((start, det[-1][0], cur))
        # drop tiny one-page segments sandwiched between equal offsets
        if len(segs) >= 3:
            keep = [segs[0]]
            for i in range(1, len(segs) - 1):
                a, b, c = segs[i - 1], segs[i], segs[i + 1]
                if b[1] - b[0] <= 1 and abs(a[2] - c[2]) <= 0:
                    continue
                keep.append(b)
            keep.append(segs[-1])
            segs = keep

    def offset_for(p):
        if not segs:
            return prior
        for a, b, d in segs:
            if a <= p <= b:
                return d
        if p < segs[0][0]:
            return segs[0][2] if p >= segs[0][0] - 6 else prior
        return segs[-1][2]

    jumps = [(a, d) for a, b, d in segs[1:]]
    for r in recs:
        p = r['pdf_page']
        n = candidates.get((p, r.get('half')))
        d = offset_for(p)
        if n:
            r['book_page'] = n
            r['page_source'] = 'folio'
        elif d is not None:
            bp = p + d
            r['book_page'] = bp if bp >= 1 else None
            r['page_source'] = 'offset' if bp >= 1 else 'unknown'
        else:
            r['book_page'] = None
            r['page_source'] = 'unknown'
    # enforce strictly increasing book pages (unnumbered pages inherit previous+1)
    recs.sort(key=lambda r: (r['pdf_page'], {'L': 0, 'R': 1, None: 0}.get(r.get('half'), 0)))
    prev = None
    for r in recs:
        bp = r['book_page']
        if bp is not None and prev is not None and bp <= prev:
            bp = prev + 1
            r['book_page'] = bp
            r['page_source'] = 'offset'
        if bp is not None:
            prev = bp
    return recs, dict(kind='folio', segs=segs, jumps=jumps, detections=len(det), prior=prior)


# --------------------------------------------------------------------------
# layout: filtering, captions, anchors, paragraphs
# --------------------------------------------------------------------------
CAP_KNOWN = re.compile(
    r'^(ROMANESCA|PRINNER|FENAROLI|MONTE|CADENCE|CADENZA.*|Tritto|RULE OF THE OCTAVE|'
    r'[A-Z][A-Z0-9 .·&\'\-/]{3,})$')

PAGE_RE = re.compile(r'^(\d{1,4})$')


def header_footer_keys(recs):
    cnt = Counter()
    N = max(1, len(recs))
    for r in recs:
        seen = set()
        for l in r['lines']:
            if (l['y'] < 0.15 or l['y'] + l['h'] > 0.85) and l['h'] < 0.030:
                k = re.sub(r'\d+', '#', l['text'].lower()).strip()
                if len(k) > 3 and k not in seen:
                    seen.add(k)
                    cnt[k] += 1
    return {k for k, v in cnt.items() if v >= 4 and v > 0.06 * N}


def is_pagenum(l):
    t = l['text'].strip()
    if not PAGE_RE.match(t):
        return False
    return l['w'] < 0.25 and (l['y'] < 0.13 or l['y'] + l['h'] > 0.85)


def caption_match(text):
    if not text:
        return None
    first = text.lstrip()[:1]
    if first.islower():
        return None
    m = CAPTION_RE.match(text.strip())
    if not m:
        return None
    if len(text) > 220:
        return None
    # 正文里的“Example 1.1 shows …”是指代句，不是题注
    if re.match(r'^[a-zà-ÿ]{2,}', text.strip()[m.end():].strip()):
        return None
    return m


def norm_caption(text, m):
    prefix = m.group(1).upper().rstrip('.')
    num = re.sub(r'\s+', '', m.group(2)).replace('–', '-')
    if num in ('Io', 'IO', 'l0', '1O', 'lo'):   # OCR：Ex. Io = Ex. 10
        num = '10'
    letter = (m.group(3) or '').lower()
    if num == 'I' and letter == 'o':            # Ex. Io 被拆成 I + o
        num, letter = '10', ''
    if prefix in ('EX', 'EXS', 'EXAMPLE', 'EXAMPLES'):
        display, ident = f'Ex. {num}{letter}', f'ex-{num}{letter}'
    elif prefix in ('FIG', 'FIGURE'):
        display, ident = f'Fig. {num}{letter}', f'fig-{num}{letter}'
    elif prefix == '谱例':
        display, ident = f'谱例 {num}{letter}', f'ex-{num}{letter}'
    elif prefix == 'NO':
        display, ident = f'No. {num}{letter}', f'no-{num}{letter}'
    else:
        display, ident = f'Ex. {num}{letter}', f'ex-{num}{letter}'
    rest = text.strip()[m.end():]
    rest = re.sub(r'^[\s:：.．,，;；\-–—]+', '', rest).strip()
    return display, ident, rest


def clean_title(s, limit=180):
    s = norm_text(s).replace('|', '/').replace('｜', '/')
    if s.count('(') != s.count(')') and '(' in s:
        s = s[:s.rfind('(')].rstrip(' ,;:-–—')
    s = re.sub(r'\s+', ' ', s).strip(' .,;:')
    s = s.replace('myt.', 'mvt.').replace('oppotunity', 'opportunity')
    if len(s) > limit:
        s = s[:limit].rstrip() + '…'
    return s or '（无标题）'


def join_text(parts):
    out = ''
    for t in parts:
        if not out:
            out = t
        elif is_cjk(out[-1:]) or is_cjk(t[:1]):
            out += t
        elif out.endswith('-') and (t[:1].islower() or t[:1].isupper()):
            out = out[:-1] + t
        else:
            out += ' ' + t
    return out


def render_page(rec, cfg, hfkeys, anchor_counter):
    H = 1.0
    lines = [dict(l) for l in rec['lines']]
    book_page = rec.get('book_page')
    pdf_page = rec['pdf_page']
    staves = rec.get('staves') or []
    if cfg.get('img') == 'spread':
        staves = []          # 跨页扫描：谱线与正文同页，按整页保留文本
    regions = merge_staves(staves) if staves else []

    drop = set()
    anchors = []
    labels_dropped = 0
    med_h = statistics.median([l['h'] for l in lines]) if lines else 0.02

    if cfg.get('whole_page') == 'auto' and not staves:
        digit_re = re.compile(r'[0-9#b♭♯\s|.]+')
        digs = [l for l in lines if digit_re.fullmatch(l['text'].strip() or '') and 0.004 < l['w'] < 0.6]
        prose = sum(len(l['text']) for l in lines
                    if not digit_re.fullmatch(l['text'].strip() or ''))
        has_long = any(len(l['text'].strip()) >= 120 for l in lines)
        if (len(digs) >= 6 and prose < 500) or not has_long:
            staves = [(0.0, 0.0, 1.0, 1.0, 20.0)]
            regions = merge_staves(staves)
    whole_page = bool(regions) and all(r['y1'] - r['y0'] > 0.85 for r in regions)
    if whole_page:
        title = '（无标题）'
        cand = [l for l in lines if 0.02 < l['y'] < 0.55 and len(l['text']) < 70
                and l['h'] > 1.25 * med_h and not is_pagenum(l)
                and l['text'].strip()[:1].isupper() and l.get('conf', 1) >= 0.55
                and re.sub(r'\d+', '#', l['text'].lower()).strip() not in hfkeys]
        if cand:
            title = max(cand, key=lambda l: l['h'])['text'].strip()
        no = [l for l in lines if re.match(r'^No\.?\s*\d+', l['text'].strip())]
        if no:
            t0 = no[0]['text'].strip()
            extra = title if (title != '（无标题）' and title != t0
                              and not re.match(r'^No\.?\s*\d+', title)) else ''
            title = t0 + ((' · ' + extra) if extra else '')
        ident = f'p{book_page}-full' if book_page else f'pdf{pdf_page}-full'
        anchor = dict(kind='anchor', y=0.0, id=ident, display=ident, title=clean_title(title),
                      page=book_page, pdf=pdf_page,
                      desc='谱面未转写（整页谱，标题 ' + clean_title(title) + '）', labels=[])
        return ([], [anchor], [],
                dict(dropped_in_staff=len(lines)))

    if not regions:
        normal = [l for l in lines if 0.006 <= l['h'] <= 0.030 and l['conf'] >= 0.6
                  and len(l['text'].strip()) >= 12]
        chars_all = sum(len(l['text']) for l in lines)
        if len(normal) < 2 and chars_all < 240:
            return [], [], [], dict(dropped_in_staff=len(lines))

    # ---- example regions: caption, labels, drop ----
    used_caption = set()
    for reg in regions:
        cap_m = None
        cap_i = None
        title_i = None
        for i, l in enumerate(lines):
            if i in drop:
                continue
            if l['y'] + l['h'] <= reg['y0'] + 0.012 and l['y'] + l['h'] >= reg['y0'] - 0.22:
                m = caption_match(l['text'])
                if m and (cap_i is None or l['y'] > lines[cap_i]['y']):
                    cap_m, cap_i = m, i
        if cap_i is None:
            for i, l in enumerate(lines):
                if i in drop:
                    continue
                if l['y'] + l['h'] <= reg['y0'] + 0.012 and l['y'] + l['h'] >= reg['y0'] - 0.075:
                    t = l['text'].strip()
                    kk = re.sub(r'\d+', '#', t.lower()).strip()
                    if (t[:1].isupper() and len(t) < 80 and l['w'] < 0.62
                            and 0.006 <= l['h'] <= 0.030 and l['conf'] >= 0.6
                            and not re.search(r'[.!?。！？,;:\-–—]$', t)
                            and not is_pagenum(l) and kk not in hfkeys
                            and not re.fullmatch(r'[\d\W]+', t)):
                        if title_i is None or l['y'] > lines[title_i]['y']:
                            title_i = i
        whole = (reg['y1'] - reg['y0']) > 0.55 or (reg['y0'] < 0.16 and reg['y1'] > 0.78)
        if cap_m is not None:
            disp, ident, title = norm_caption(lines[cap_i]['text'], cap_m)
            if not title:
                cy, cx, ch = lines[cap_i]['y'], lines[cap_i]['x'], lines[cap_i]['h']
                best = None
                for k, l in enumerate(lines):
                    if k == cap_i or k in drop:
                        continue
                    t = l['text'].strip()
                    if not t or len(t) >= 160 or l['w'] >= 0.95:
                        continue
                    if capture := None:
                        pass
                    if (abs(l['y'] - cy) < 1.2 * ch and l['x'] > cx + 0.015
                            and t[:1].isupper() and not caption_match(t)
                            and not CAP_KNOWN.match(t) and not is_pagenum(l)
                            and not re.fullmatch(r'[\d\W]+', t)):
                        if best is None or abs(l['y'] - cy) < abs(lines[best]['y'] - cy):
                            best = k
                if best is None:
                    j = None
                    for k in range(cap_i - 1, max(-1, cap_i - 4), -1):
                        if k in drop or not lines[k]['text'].strip():
                            continue
                        if lines[k]['y'] + lines[k]['h'] <= cy + 0.004:
                            j = k
                            break
                    if j is None:
                        j = cap_i + 1
                        while j < len(lines) and (j in drop or not lines[j]['text'].strip()):
                            j += 1
                    best = j
                if best is not None and best < len(lines):
                    t = lines[best]['text'].strip()
                    if (len(t) < 160 and lines[best]['w'] < 0.95 and lines[best]['y'] < reg['y0']
                            and not re.search(r'[.!?。！？]$', t) and not caption_match(t)
                            and not re.fullmatch(r'[\d\W]+', t)):
                        title = t
                        used_caption.add(best)
            if title == '（无标题）' and ident.startswith('no-'):
                for j in range(cap_i - 1, max(-1, cap_i - 4), -1):
                    t = lines[j]['text'].strip()
                    if t and len(t) < 60 and not is_pagenum(lines[j]):
                        title = t
                        break
        elif title_i is not None:
            t = lines[title_i]['text'].strip()
            base = f'p{book_page}' if book_page else f'pdf{pdf_page}'
            disp = ident = f'{base}-i{len(anchors) + 1}'
            title = t
        elif whole:
            ident = f'p{book_page}-full' if book_page else f'pdf{pdf_page}-full'
            disp, title = ident, '（无标题）'
            cand = [l for l in lines if l['h'] > 1.15 * med_h and len(l['text']) < 90]
            if cand:
                title = max(cand, key=lambda l: l['h'])['text']
        else:
            base = f'p{book_page}' if book_page else f'pdf{pdf_page}'
            ident = disp = f'{base}-i{len(anchors) + 1}'
            title = '（无标题）'
        # labels inside staff area
        labs = []
        for li, l in enumerate(lines):
            if li == cap_i or li in used_caption:
                continue
            if l['y'] < reg['y0'] - 0.130 or l['y'] > reg['y1'] + 0.030:
                continue
            t = l['text'].strip()
            if (l['conf'] >= 0.7 and t and 3 <= len(t) <= 40 and CAP_KNOWN.match(t)
                    and l['y'] <= reg['y1'] + 0.095
                    and '..' not in t and '…' not in t
                    and re.sub(r'\d+', '#', t.lower()).strip() not in hfkeys):
                if t not in labs:
                    labs.append(t)
        if cap_i is not None:
            drop.add(cap_i)
        if title_i is not None:
            drop.add(title_i)
        drop |= used_caption
        for i, l in enumerate(lines):
            if i == cap_i or i in used_caption:
                continue
            in_zone = reg['y0'] - 0.030 <= l['y'] <= reg['y1'] + 0.020
            is_label = ((l['y'] >= reg['y0'] - 0.130 and l['y'] < reg['y0'] - 0.030)
                        or (l['y'] > reg['y1'] + 0.020 and l['y'] <= reg['y1'] + 0.095)) and \
                       CAP_KNOWN.match(l['text'].strip() or '') and len(l['text']) <= 40
            if in_zone or is_label:
                drop.add(i)
                labels_dropped += 1
        nst = len(reg['staves'])
        if whole:
            desc = '谱面未转写（整页谱'
        else:
            desc = f'谱面未转写（{reg["systems"]} 行谱，{nst} 谱表'
        if labs:
            desc += '，标注 ' + ' → '.join(labs)
        desc += '）'
        anchor = dict(kind='anchor', y=lines[cap_i]['y'] if cap_i is not None else reg['y0'],
                      id=ident, display=disp, title=clean_title(title), page=book_page,
                      pdf=pdf_page, desc=desc, labels=labs)
        anchor_counter[ident] = anchor_counter.get(ident, 0) + 1
        if anchor_counter[ident] > 1:
            k = anchor_counter[ident]
            while f'{ident}-{k}' in {a['id'] for a in anchors}:
                k += 1
            anchor_counter[ident] = k
            anchor['id'] = f'{ident}-{k}'
        anchors.append(anchor)

    # ---- captions outside any staff region (text books, Chinese book) ----
    if True:
        for i, l in enumerate(lines):
            if i in drop:
                continue
            m = caption_match(l['text'])
            if not m:
                continue
            disp, ident, title = norm_caption(l['text'], m)
            if not title and not cfg.get('zh'):
                j = i + 1
                while j < len(lines) and (j in drop or not lines[j]['text'].strip()):
                    j += 1
                if j < len(lines):
                    t = lines[j]['text'].strip()
                    if (len(t) < 160 and t[:1].isupper()
                            and not re.search(r'[.!?。！？]$', t) and not caption_match(t)):
                        title = t
                        used_caption.add(j)
            drop.add(i)
            anchor = dict(kind='anchor', y=l['y'], id=ident, display=disp,
                          title=clean_title(title), page=book_page, pdf=pdf_page,
                          desc='谱面未转写（谱面未做结构化转录）', labels=[])
            anchor_counter[ident] = anchor_counter.get(ident, 0) + 1
            if anchor_counter[ident] > 1:
                k = anchor_counter[ident]
                while f'{ident}-{k}' in {a['id'] for a in anchors}:
                    k += 1
                anchor_counter[ident] = k
                anchor['id'] = f'{ident}-{k}'
            anchors.append(anchor)
    drop |= used_caption

    # ---- 行内题注（双语对照版：[Example 6, f. 28v/f. 1v]）----
    seen_inline = set()
    for i, l in enumerate(lines):
        if i in drop:
            continue
        for m in INLINE_CAP_RE.finditer(l['text']):
            head, num, num2 = m.group(1), m.group(2), m.group(3)
            rest = (m.group(4) or '').strip(' ,;.')
            is_fig = head.lower().startswith('fig')
            disp = f'Fig. {num}' if is_fig else f'Ex. {num}'
            ident = f'{"fig" if is_fig else "ex"}-{num.lower()}'
            if num2:
                ident += f'-{num2}'
            key = (ident, book_page)
            if key in seen_inline:
                continue
            seen_inline.add(key)
            anchors.append(dict(kind='anchor', y=l['y'], id=ident, display=disp,
                                title=clean_title(rest), page=book_page, pdf=pdf_page,
                                desc='谱面未转写（原书行内谱例）', labels=[]))

    # ---- basic filters ----
    body = []
    footnotes = []
    for i, l in enumerate(lines):
        if i in drop:
            continue
        t = l['text'].strip()
        if not t:
            continue
        t = INLINE_CAP_RE.sub('', t).strip()
        if not t:
            continue
        if is_pagenum(l):
            continue
        if caption_match(t):
            continue
        if (l['y'] < 0.055 or l['y'] + l['h'] > 0.955) and l['h'] < 0.80 * med_h:
            continue
        if (l['y'] + l['h'] < 0.050 and l['h'] < 1.30 * med_h
                and len(t) < 90 and not re.search(r'[.!?。！？]\s*$', t)):
            continue
        if cfg['img'] != 'text' and l['h'] > 2.25 * med_h:
            continue
        if re.search(r'[\u0400-\u04FF\u0370-\u03FF]', t):
            continue
        if (l['y'] < 0.045 and l['w'] < 0.62 and l['h'] < 0.022
                and not re.search(r'[.!?。！？]\s*$', t)
                and (t.isupper() or l['y'] + l['h'] < 0.042)):
            continue
        k = re.sub(r'\d+', '#', t.lower()).strip()
        if (l['y'] < 0.15 or l['y'] + l['h'] > 0.85) and k in hfkeys:
            continue
        if l['w'] < 0.20 and re.fullmatch(r'[\d\s#b♭♯@®©Oo°.,:;•\-–—()\[\]]+', t):
            continue
        if cfg.get('zh'):
            if t in ('中文',) or re.match(r'^Original\s*p\.', t):
                continue
            if not is_cjk(t) and len(t) < 26 and len(t.split()) <= 3:
                continue
            if re.fullmatch(r'[\dIVXivx.\-–—\s]+', t):
                continue
        # footnote
        if (l['y'] > 0.78 and l['h'] < 0.80 * med_h
                and re.match(r'^(\d{1,2}|\*)\s+', t)):
            footnotes.append(l)
            continue
        body.append(l)

    # ---- score page: drop leftover staff junk ----
    chars = sum(len(l['text']) for l in body)
    if regions and chars < 60:
        body = []

    # ---- headings / paragraphs ----
    sizes = [l.get('size', l['h']) for l in body]
    med_s = statistics.median(sizes) if sizes else 0.02
    gaps = []
    for a, b in zip(body, body[1:]):
        g = b['y'] - (a['y'] + a['h'])
        if 0 < g < 0.2:
            gaps.append(g)
    med_gap = statistics.median(gaps) if gaps else 0.6 * med_s
    thr = max(1.55 * med_gap, 0.45 * med_s)

    items = []
    cur = []
    headings = []

    def flush(end_y):
        nonlocal cur
        if not cur:
            return
        txt = join_text([x['text'] for x in cur])
        y = cur[0]['y']
        # merge heading + following subtitle line
        if items and items[-1]['kind'] == 'heading' and end_y - (cur[-1]['y'] + cur[-1]['h']) < 0.006:
            pass
        items.append(dict(kind='para', y=y, text=txt))
        cur = []

    normal_n = sum(1 for x in lines if 0.006 <= x['h'] <= 0.030)
    has_prose = any(len(x['text'].strip()) >= 100 for x in lines)
    for idx, l in enumerate(body):
        size = l.get('size', l['h'])
        t = l['text'].strip()
        hthr = 1.25 if cfg['img'] == 'text' else 1.45
        is_head = ((normal_n >= 3 and (book_page is not None or has_prose))
                   and size > hthr * med_s and len(t) < 90 and len(t.split()) <= 12
                   and t[:1].isupper()
                   and not re.search(r'[.!?。！？,;:]$', t) and not caption_match(t))
        if (not is_head and cfg['img'] == 'text' and t.isupper()
                and not re.search(r'[\u4e00-\u9fff]', t)
                and sum(1 for c in t if c.isalpha()) >= 3
                and 3 < len(t) < 80 and len(t.split()) <= 10
                and t[:1].isalpha() and not is_pagenum(l)):
            is_head = True
        if is_head:
            flush(l['y'])
            if (items and items[-1]['kind'] == 'heading' and l['y'] - items[-1]['y'] < 0.05
                    and len(t) < 70 and len(items[-1]['text']) < 60
                    and not re.search(r'[。.!?！？]$', t)):
                prev = items[-1]
                prev['text'] = prev['text'] + (' · ' if prev['text'].lower().startswith(('chapter', 'part')) else ' ') + t
                prev['y'] = min(prev['y'], l['y'])
            else:
                items.append(dict(kind='heading', y=l['y'], text=t))
            headings.append(t)
            continue
        if cur:
            prev = cur[-1]
            if ('b' in l and 'b' in prev and l['b'] != prev['b']
                    and (re.search(r'[.!?。！？:：]\s*$', prev['text'])
                         or l['x'] > prev['x'] + 0.012)):
                flush(l['y'])
        if cur:
            prev = cur[-1]
            gap = l['y'] - (prev['y'] + prev['h'])
            ends = re.search(r'[.!?。！？:："”]\s*$', prev['text'])
            short = prev['w'] < 0.55
            indent = l['x'] > prev['x'] + 0.012
            if gap > thr or (ends and short) or (ends and indent and gap > 0.001):
                flush(l['y'])
        cur.append(l)
    flush(1.0)

    for f in footnotes:
        m = re.match(r'^(\d{1,2}|\*)\s+(.*)$', f['text'])
        num, txt = (m.group(1), m.group(2)) if m else ('*', f['text'])
        items.append(dict(kind='footnote', y=f['y'], num=num, text=txt))

    items.sort(key=lambda x: x['y'])
    if book_page is None and not any(len(x['text'].strip()) >= 100 for x in lines):
        anchors = []
    return items, anchors, headings, dict(dropped_in_staff=labels_dropped)


def fmt_page_marker(bp, pdf):
    return f'〔p.{bp}〕' if bp else f'〔p.??/pdf.{pdf}〕'


def anchor_line(a):
    bp = f'p.{a["page"]}' if a['page'] else 'p.??'
    lab = a['display'] if a['display'].startswith('谱例') else f'谱例 {a["display"]}'
    return (f'> 🎼 **{lab}**｜{a["title"]}｜'
            f'**书 {bp} / PDF p.{a["pdf"]}**｜{a["desc"]}')


# --------------------------------------------------------------------------
# book assembly
# --------------------------------------------------------------------------
def offset_text(cfg, meta):
    if cfg['img'] == 'spread':
        return 'book = pdf（跨页扫描：一页含原书左右两页，正文先左页后右页）'
    if cfg['img'] == 'partimento':
        return 'book_left = 2*pdf - 16; book_right = 2*pdf - 15'
    prior = cfg.get('prior')
    segs = meta.get('segs') or []
    if segs and len(segs) > 1:
        parts = []
        for i, (a, b, d) in enumerate(segs):
            sign = '+' if d >= 0 else '-'
            parts.append(f'pdf {a}-{b}: book = pdf {sign} {abs(d)}')
        return '; '.join(parts)
    if segs:
        d = segs[0][2]
        return 'book = pdf' if d == 0 else f'book = pdf {"+" if d >= 0 else "-"} {abs(d)}'
    if prior is not None:
        return 'book = pdf' if prior == 0 else f'book = pdf {"+" if prior >= 0 else "-"} {abs(prior)}'
    return 'book = pdf + ?'


def assemble(slug, cfg, recs, meta, pdf_pages):
    recs.sort(key=lambda r: (r['pdf_page'], {'L': 0, 'R': 1, None: 0}.get(r.get('half'), 0)))
    hf = header_footer_keys(recs)
    counter = {}
    pages = []; all_anchors = []; chapters = []
    for r in recs:
        items, anchors, heads, st = render_page(r, cfg, hf, counter)
        all_anchors += anchors
        for h in heads:
            if h and (not chapters or chapters[-1]['title'] != h):
                chapters.append(dict(title=h, page=r.get('book_page'), pdf=r['pdf_page'], y=items[0]['y'] if items else 0))
        merged = [dict(kind=i['kind'], y=i['y'], item=i) for i in items]
        merged += [dict(kind='anchor', y=a['y'], item=a) for a in anchors]
        merged.sort(key=lambda x: x['y'])
        pages.append(dict(rec=r, items=merged))

    seen_ids = set()
    for a in all_anchors:
        if a['id'] in seen_ids:
            k = 2
            while f"{a['id']}-{k}" in seen_ids:
                k += 1
            a['id'] = f"{a['id']}-{k}"
        seen_ids.add(a['id'])

    bps = [r['book_page'] for r in recs if r.get('book_page')]
    book_pages = f'{min(bps)}-{max(bps)}' if bps else cfg.get('book_pages', '1-?')
    title = cfg['title']
    out = []
    out.append('---')
    out.append(f'book: "{title}"')
    out.append(f'author: "{cfg["author"]}"')
    out.append(f'year: {cfg["year"]}')
    out.append(f'slug: "{slug}"')
    out.append(f'source_pdf: "{cfg["file"]}"')
    out.append(f'pdf_pages: {pdf_pages}')
    out.append(f'book_pages: "{book_pages}"')
    out.append(f'page_offset: "{offset_text(cfg, meta)}"')
    out.append('---')
    out.append('')
    out.append(f'# {title}')
    out.append('')
    out.append('> 阅读约定：`〔p.N〕` = 原书第 N 页；`🎼` 行为谱例位置说明，谱面内容未转写，需回原 PDF 查看。')
    if cfg['img'] == 'spread':
        out.append('> 本卷为跨页扫描：一个 PDF 页含原书左右两页，页标与「书 p.N」均指 PDF 页码（正文先左页后右页）；回查原件时按 PDF 页码定位。')
    out.append('> PDF 页码 = 书页码 − 常数，见 frontmatter `page_offset`；页码未知时标为 `p.??/pdf.N`。')
    out.append('')

    for pg in pages:
        r = pg['rec']
        marker = fmt_page_marker(r.get('book_page'), r['pdf_page'])
        if not pg['items']:
            out.append(marker)
            continue
        first = True
        for m in pg['items']:
            it = m['item']
            if it['kind'] == 'para':
                parts = split_para(it['text'])
                if first:
                    out.append(marker + parts[0])
                else:
                    out.append(parts[0])
                for extra in parts[1:]:
                    out.append('')
                    out.append(extra)
            else:
                if first:
                    out.append(marker)
                    out.append('')
                if it['kind'] == 'heading':
                    out.append('## ' + it['text'])
                elif it['kind'] == 'footnote':
                    out.append(f'> 注{it["num"]}：{it["text"]}')
                elif it['kind'] == 'anchor':
                    out.append(anchor_line(it))
            first = False
            out.append('')
        if first:
            out.append(marker)
            out.append('')

    out.append('## 附录：谱例页码索引')
    out.append('')
    out.append('| 例号 | 标题 | 书页 | PDF页 |')
    out.append('|---|---|---|---|')
    seen = set()
    for a in sorted(all_anchors, key=lambda a: (a['pdf'], a['y'])):
        if a['id'] in seen:
            continue
        seen.add(a['id'])
        t = a['title'].replace('|', '/').replace('｜', '/')
        page = a['page'] if a['page'] else '??'
        out.append(f'| {a["display"]} | {t} | {page} | {a["pdf"]} |')
    out.append('')
    md = '\n'.join(out)
    md = re.sub(r'\n{4,}', '\n\n\n', md)
    path = os.path.join(KB, 'books', slug + '.md')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as f:
        f.write(md)
    return path, all_anchors, chapters, dict(pages=len(pages), logical=len(recs), book_pages=book_pages)


# --------------------------------------------------------------------------
# extraction driver
# --------------------------------------------------------------------------
_W = {}


def _init_worker(slug):
    cfg = BOOKS[slug]
    _W['slug'] = slug
    _W['cfg'] = cfg
    _W['doc'] = pymupdf.open(os.path.join(ROOT, cfg['file']))


def _extract_one(task):
    slug, pi = task
    cfg = _W['cfg']
    t0 = time.time()
    recs = page_records(_W['doc'], pi - 1, cfg)
    d = os.path.join(PAGES, slug)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, f'p{pi:04d}.json'), 'w', encoding='utf-8') as f:
        json.dump(recs, f, ensure_ascii=False)
    return pi, len(recs), round(time.time() - t0, 2), sum(len(r['lines']) for r in recs)


def extract(slugs, only=None, workers=6, force=False):
    tasks = []
    for slug in slugs:
        d = os.path.join(PAGES, slug)
        os.makedirs(d, exist_ok=True)
        doc = pymupdf.open(os.path.join(ROOT, BOOKS[slug]['file']))
        for pi in range(1, doc.page_count + 1):
            if only and pi not in only:
                continue
            if not force and os.path.exists(os.path.join(d, f'p{pi:04d}.json')):
                continue
            tasks.append((slug, pi))
    if not tasks:
        print('nothing to extract')
        return
    print(f'extract: {len(tasks)} pages, {workers} workers')
    t0 = time.time()
    done = 0
    for slug in slugs:
        sub = [t for t in tasks if t[0] == slug]
        if not sub:
            continue
        print(f'  {slug}: {len(sub)} pages')
        with Pool(workers, initializer=_init_worker, initargs=(slug,)) as pool:
            for pi, n, sec, nl in pool.imap_unordered(_extract_one, sub, chunksize=2):
                done += 1
                if done % 25 == 0 or done == len(tasks):
                    el = time.time() - t0
                    print(f'    {done}/{len(tasks)}  {el:6.1f}s  {el/done:.2f}s/page', flush=True)
    print(f'extract done in {time.time()-t0:.1f}s')


# --------------------------------------------------------------------------
# build / index / qa
# --------------------------------------------------------------------------
META = os.path.join(KB, 'work', 'meta')


def load_recs(slug):
    d = os.path.join(PAGES, slug)
    recs = []
    for fn in sorted(glob.glob(os.path.join(d, 'p*.json'))):
        with open(fn, encoding='utf-8') as f:
            recs += json.load(f)
    recs.sort(key=lambda r: (r['pdf_page'], {'L': 0, 'R': 1, None: 0}.get(r.get('half'), 0)))
    return recs


def build(slugs):
    os.makedirs(META, exist_ok=True)
    for slug in slugs:
        cfg = BOOKS[slug]
        recs = load_recs(slug)
        if not recs:
            print('skip (no pages):', slug)
            continue
        doc = pymupdf.open(os.path.join(ROOT, cfg['file']))
        recs, meta = build_page_map(cfg, recs)
        path, anchors, chapters, stats = assemble(slug, cfg, recs, meta, doc.page_count)
        # page map
        rows = []
        for r in recs:
            rows.append(dict(book=slug, pdf_page=r['pdf_page'], half=r.get('half') or '',
                             book_page=r.get('book_page') or '', source=r.get('page_source', '')))
        with open(os.path.join(META, slug + '.pages.csv'), 'w', newline='', encoding='utf-8') as f:
            w = csv.DictWriter(f, fieldnames=['book', 'pdf_page', 'half', 'book_page', 'source'])
            w.writeheader(); w.writerows(rows)
        out = dict(slug=slug, title=cfg['title'], author=cfg['author'], year=cfg['year'],
                   pdf_pages=doc.page_count, book_pages=stats['book_pages'],
                   offset=offset_text(cfg, meta), anchors=anchors, chapters=chapters,
                   stats=stats, meta=dict(kind=meta.get('kind'), segs=meta.get('segs'),
                                          jumps=meta.get('jumps'), detections=meta.get('detections')))
        with open(os.path.join(META, slug + '.json'), 'w', encoding='utf-8') as f:
            json.dump(out, f, ensure_ascii=False, indent=1)
        print(f'build {slug}: {stats["pages"]}/{stats["logical"]} pages, {len(anchors)} anchors -> {os.path.relpath(path, ROOT)}')


def load_meta(slugs=None):
    out = []
    for fn in sorted(glob.glob(os.path.join(META, '*.json'))):
        with open(fn, encoding='utf-8') as f:
            m = json.load(f)
        if slugs and m['slug'] not in slugs:
            continue
        out.append(m)
    out.sort(key=lambda m: ORDER.index(m['slug']) if m['slug'] in ORDER else 99)
    return out


def write_index(slugs=None):
    metas = load_meta(slugs)
    # EXAMPLES.md
    lines = ['# 全库谱例总表', '',
             '> 用法：先按例号定位到书，再看「书页 / PDF页」。谱面本身未转写，需回原 PDF 查看。',
             '> 例号写法：`Ex. 3.6`、`Fig. 12`、`谱例 10.3`、`p48-full`（整页谱）。', '']
    for m in metas:
        lines.append(f'## {book_id(m["slug"]) or ""} · {m["title"]}（`{m["slug"]}`）')
        lines.append('')
        lines.append('| 例号 | 标题 | 书页 | PDF页 |')
        lines.append('|---|---|---|---|')
        for a in sorted(m['anchors'], key=lambda a: (a['pdf'], a['y'])):
            lines.append(f'| {a["display"]} | {a["title"]} | {a["page"] or "??"} | {a["pdf"]} |')
        lines.append('')
    with open(os.path.join(KB, 'index', 'EXAMPLES.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    # page_map.csv (merge)
    rows = []
    for m in metas:
        p = os.path.join(META, m['slug'] + '.pages.csv')
        if os.path.exists(p):
            with open(p, encoding='utf-8') as f:
                rows += list(csv.DictReader(f))
    with open(os.path.join(KB, 'index', 'page_map.csv'), 'w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=['book', 'pdf_page', 'half', 'book_page', 'source'])
        w.writeheader(); w.writerows(rows)
    # notation_index.jsonl
    with open(os.path.join(KB, 'index', 'notation_index.jsonl'), 'w', encoding='utf-8') as f:
        for m in metas:
            for a in m['anchors']:
                f.write(json.dumps(dict(book=m['slug'], id=a['id'], display=a['display'],
                                        title=a['title'], book_page=a['page'], pdf_page=a['pdf'],
                                        labels=a.get('labels', []), desc=a['desc']),
                                   ensure_ascii=False) + '\n')
    # 00_INDEX.md
    L = ['# Partimento 知识库总索引', '',
         f'本库收录 {len(metas)} 本 16–18 世纪 partimento / 对位 / 索尔费吉 / 通奏低音教学文献的全文转录（谱面未转写，仅保留谱例位置）。',
         '检索结果只带文件名和片段时，靠正文里的 `〔p.N〕` 与 `🎼` 行还原页码和例号。', '',
         '## 怎么用', '',
         '1. 问「某本书讲了什么」→ 先看下表选书，再读 `books/<slug>.md`。',
         '2. 引用与回查：每本书有固定 ID（B01–B41）。回答时用「B05 · 书 p.123」这种写法；原件在 `original/` 下，文件名以同一 ID 开头，例如 `original/B05_jeppesen_counterpoint_1992.pdf`。',
         '3. 问「例 9.2 在哪页」→ 查 `index/EXAMPLES.md`。',
         '4. 问「PDF 第 N 页是书第几页」→ 查 `index/page_map.csv` 或本书 frontmatter 的 `page_offset`。',
         '5. 问「某术语出现在哪」→ 在 `books/` 全文检索，注意谱例只保留位置，不含音符。', '',
         '## 导入 Cherry Studio 建议', '',
         f'- 导入 `books/` 下 {len(metas)} 个 .md，再加 `00_INDEX.md` 与 `index/EXAMPLES.md`；`index/page_map.csv` 与 `qa/` 是校验用，不必入向量库。',
         '- 分块建议 800–1200 字、重叠 100–150 字；正文段落已控制在 1400 字以内，`〔p.N〕` 与 `🎼` 行会随所在片段一起被检索到。',
         '- 谱面本身没有转写：问「这个例子怎么弹」时，模型只能给出位置与上下文，需要回原 PDF 看谱。',
         '- `handel_zh.md` 与 `compendium_zh.md` 为中文正文；`frbc200_v1`–`v6` 为法文影印合集；新增 22 本含英文、意大利文、法文、德文（见书目表「书名」与 slug）。检索时中英意法德术语（partimento、basse continue、solfeggio、cadence、Satzlehre）都可命中。','',
         '## 已知边界', '',
         '- 谱例只记录「有谱、在第几页、标题/标注」，不含音符、罗马数字与数字低音。',
         '- OCR 书（gjerdingen、partimento、jpal、hc 等）个别术语/人名会有识别错误；引用页码以 `书 p.X / PDF p.Y` 为准。',
         '- 质检里 partimento_art（91.5%）与 schubert_improvising（88.3%）的引用解析率偏低：前者的例号在正文中有 `9.2b`、`9-44`、`Example 9` 等多种写法且图版多无谱表，后者大量 `ex. 50` 指向其他著作的脚注引用；不影响正文检索。',
         '- renwick 的书页有天然缺口（书 p.23、33–34 为章节扉页/图版），页标因此不连续。',
         '- compendium 的谱例按每篇文章重新编号（每篇从 1 起），因此 `index/EXAMPLES.md` 里同一「谱例 1」会出现多次，需连标题/书页一起看；该书页码因无页码插页而非固定差值，逐页换算见 `index/page_map.csv`。', '',
         '- `frbc200_v1`–`v6` 是 Éditions Fuzeau 的六卷影印合集（Basse continue, France 1600–1800）：每页常上下并置两页原件，页标用本卷连续页码（book = pdf + 15），原件页码见页眉；17 世纪铜版字体 OCR 有明显误识（u/v、长 s、Theorbe→Ibeorbe），多栏题献页会串行；整页谱/图版只留 `p{N}-full` 锚点。', '',
         '- frbc 各卷的引用解析率多为 N/A：影印件的谱例题注常为无编号的 `EXEMPLE.`/`Planche`，且大量整页锚点；`Ex.` 引用因此多无法对应到锚点，不影响按书页检索。', '',        '- 低置信度页已做增强 OCR（Vision fr-FR + Tesseract fra 逐行按词表命中率择优）：约 250 页铜版/旧体印刷页的平均词表命中率由 0.58 提到 0.70。63 页法文手稿（Clérambault、Pingré、Anonymes 等）已由视觉模型逐页人工校读，正文替换为转录稿，页首标注「手稿页：人工校读转录」；`[?]` 表示原稿不清，引用前仍建议核对原 PDF（`original/B14…B19`）。', '',
         '- 新增 22 本（B20–B41）中 14 本为左右跨页扫描：书页标=PDF 页，一页含原书左右两页（frontmatter 的 page_offset 会写明）；其余为单页扫描或有文字层。',
         '- 引用解析率低于 95% 的书：`charpentier_treatise_2020`（86.2%，行内 `[Example 6, f. 28v/f. 1v]` 类题注已补抓）、`guido_historical_improvisation_2017`（88.3%）、`manfredini_regole_2013`（80.0%，余下引用多为转引 Marpurg 等他人著作的 example 19/22 与字母例，书内无对应锚点；另有 2 个谱例题注 OCR 失败）、`schubert_modal_2007`（94.3%，正文阿拉伯例号 vs 题注 OCR 罗马数字）；这些书的谱例多用 `Example`/`Esempio` 无编号、编号不连续或罗马/阿拉伯混写，正文引用无法一一对应，按书页检索不受影响。',
         '- 手稿页（frbc 第 1–3 卷 63 页）已改为人工校读转录；OCR 草稿仍保留在 `kb/work/`，正文不再使用草稿。', '',
         '## 书目与页码换算', '',
         '| ID | slug | 书名 | 年份 | 书页 | 页码换算 | 谱例数 | 原件 |',
         '|---|---|---|---|---|---|---|---|']
    for m in metas:
        bid = book_id(m['slug'])
        src = f'`original/{bid}_{m["slug"]}.pdf`' if bid else ''
        if m['slug'] == 'compendium_zh' and bid:
            src = f'`original/{bid}_compendium_zh.pdf`'
        if m['slug'].startswith('frbc200_') and bid:
            src = f'`original/{bid}_{m["slug"]}.pdf`'
        L.append(f'| {bid} | `{m["slug"]}` | {m["title"]} | {m["year"]} | {m["book_pages"]} | {m["offset"]} | {len(m["anchors"])} | {src} |')
    L += ['', '## 标题索引（自动识别，含小节与表格标题，仅供导航）', '']
    for m in metas:
        L.append(f'### {m["title"]}（`{m["slug"]}`）')
        L.append('')
        seen = set()
        n = 0
        for c in m['chapters']:
            t = c['title'].strip()
            if m['slug'].startswith('frbc200_'):
                t = re.sub(r'（.*$', '', t).strip(' .,;:').strip()
                t = re.sub(r'\s+', ' ', t)[:90]
            if (not t or t in seen or len(t) < 6 or (t.isupper() and not m['slug'].startswith('frbc200_'))
                    or re.search(r'\d{2,}', t) or re.search(r'[,;:\-–]$', t)
                    or re.match(r'(ISBN|Printed|Copyright|Library of Congress)', t)):
                continue
            seen.add(t)
            n += 1
            if n > 15:
                break
            pg = c['page'] if c['page'] else '??'
            L.append(f'- 书 p.{pg} · {t}')
        L.append('')
    with open(os.path.join(KB, '00_INDEX.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(L))
    print(f'index: {len(metas)} books, {sum(len(m["anchors"]) for m in metas)} anchors')


REF_RE = re.compile(r'(?i:(?:see |cf\. |见)?\s*(?:ex\.|exs?\.|example|examples|fig\.|figure|谱例)\s*)'
                    r'(\d+|[IVXLC]+)\s*(?:([.\-–])\s*(\d+))?'
                    r'(?:\(?([a-zA-Z])\)?)?(?![A-Za-z])')


ROMAN = {'I': 1, 'II': 2, 'III': 3, 'IV': 4, 'V': 5, 'VI': 6, 'VII': 7, 'VIII': 8,
         'IX': 9, 'X': 10, 'XI': 11, 'XII': 12, 'XIII': 13, 'XIV': 14, 'XV': 15}


def _roman_first(num, sep, second):
    if not second or num.upper() not in ROMAN or second.upper() in ROMAN:
        return num, sep, second
    return str(ROMAN[num.upper()]), sep, second


def ref_ids(text):
    out = []
    for m in REF_RE.finditer(text):
        head = m.group(0).lower()
        num = m.group(1)
        if m.group(3):
            sep = m.group(2)
            num, sep, second = _roman_first(num, sep, m.group(3))
            num += ('.' if sep in '.–' else '-') + second
        letter = (m.group(4) or '').strip('()').lower()
        ident = ('fig-' if re.search(r'fig', head, re.I) else 'ex-') + num + letter
        out.append((m.group(0).strip(), ident))
    return out


def canon_ref(ident):
    m = re.match(r'^(ex|fig|no)-(.+?)([a-zA-Z])?$', ident)
    if not m:
        return ident
    parts = [x for x in re.split(r'[.\-–]', m.group(2)) if x]
    return (m.group(1), tuple(parts))


def qa_book(m, md_path):
    text = open(md_path, encoding='utf-8').read() if os.path.exists(md_path) else ''
    body = '\n'.join(l for l in text.splitlines() if not l.startswith('> 🎼'))
    body = re.sub(r'(?<=[0-9])\.I(?![A-Za-z0-9])', '.1', body)
    body = re.sub(r'(?i)\b(figure|example)\s+I\b', r'\1 1', body)
    ids = {a['id'] for a in m['anchors']}
    base = set(ids)
    refs = ref_ids(body)
    has_fig = any(i.startswith('fig-') for i in ids)
    has_num = any(re.match(r'^(ex|fig)-', i) for i in ids)
    # page-id books (e.g. compendium) still carry 谱例 N / Fig. N in the display
    disp_nums = set()
    for a in m['anchors']:
        d0 = a.get('display') or ''
        dm = re.match(r'^谱例\s*(\d+)$', d0) or re.match(r'^Ex\.\s*(\d+)$', d0)
        if dm:
            disp_nums.add(('ex', (dm.group(1),)))
        fm = re.match(r'^Fig\.\s*(\d+)$', d0)
        if fm:
            disp_nums.add(('fig', (fm.group(1),)))
    has_num = has_num or bool(disp_nums)
    n_fig_ref = sum(1 for r in refs if r[1].startswith('fig-'))
    n_fig_id = sum(1 for i in ids if i.startswith('fig-'))
    if n_fig_id < max(5, 0.2 * n_fig_ref):
        refs = [r for r in refs if not r[1].startswith('fig-')]
    if not has_num:
        rate = None
        resolved = []
    else:
        cmap = {}
        for i in ids:
            cmap.setdefault(canon_ref(i), set()).add(i)
        title_nos = set()
        for a in m['anchors']:
            tm = re.match(r'No\.?\s*(\d+)', a.get('title') or '')
            if tm:
                title_nos.add(('no', (tm.group(1),)))
        parts = {}
        for i in ids:
            c0 = canon_ref(i)
            if isinstance(c0, tuple):
                parts.setdefault(c0[0], []).append(len(c0[1]))
        multi = {k for k, v in parts.items() if v and min(v) > 1}
        refs = [r for r in refs
                if not (isinstance(canon_ref(r[1]), tuple) and canon_ref(r[1])[0] in multi
                        and len(canon_ref(r[1])[1]) == 1)]
        resolved = []
        for r in refs:
            if r[1] in base:
                resolved.append(r); continue
            c = canon_ref(r[1])
            if c in cmap:
                resolved.append(r); continue
            if c in disp_nums:
                resolved.append(r); continue
            if isinstance(c, tuple) and c[0] == 'ex':
                if ('no', c[1]) in title_nos or ('no', c[1]) in cmap:
                    resolved.append(r)
        rate = len(resolved) / len(refs) * 100 if refs else 100.0
    # page markers
    marks = [int(x) for x in re.findall(r'〔p\.(\d+)〕', text)]
    unknown = len(re.findall(r'〔p\.\?\?/pdf\.\d+〕', text))
    jumps = [(a, b) for a, b in zip(marks, marks[1:]) if b != a + 1]
    cap_mentions = len(re.findall(r'\b(?:EX\.|Ex\.|EXAMPLE|Example|谱例)\s*\d', body))
    noise = 0
    for l in text.splitlines():
        short = len(l) < 80
        if re.search(r'==+', l) or 'e • le' in l:
            noise += 1
        elif short and re.fullmatch(r'[\d#b♭♯\s]+', l):
            noise += 1
        elif short and re.search(r'\b[a-z]{1,2}\.[a-z]{1,2}\b', l) \
                and not re.search(r'\b(?:n\.d\.|n\.p\.|i\.e\.|e\.g\.|op\.|cf\.|'
                                  r'ed\.|vol\.|pp?\.|fol\.|ms\.|loc\.)', l):
            noise += 1
    allowed = re.compile(r"[A-Za-zÀ-ÿ0-9\s'’\"“”«»\-.,;:!?()\[\]/&·—–…〔〕🎼｜*#|+_=@`<>]|"
                         r"[\u4e00-\u9fff]|[\u3000-\u303f]|[\uff00-\uffef]|"
                         r"[\u2000-\u206f]|[\u2190-\u21ff]|[\u2460-\u24ff]|[\u2032-\u2033]")
    chars = [c for c in text if not c.isspace()]
    bad = sum(1 for c in chars if not allowed.match(c))
    return dict(rate=rate, refs=len(refs), resolved=len(resolved),
                unresolved=[r[0] for r in refs if r not in resolved][:40],
                marks=len(marks), unknown=unknown, jumps=jumps[:60],
                cap_mentions=cap_mentions, anchors=len(m['anchors']),
                noise=noise, bad_rate=bad / max(1, len(chars)) * 100,
                chars=len(text))


def write_qa(slugs=None):
    metas = load_meta(slugs)
    os.makedirs(os.path.join(KB, 'qa'), exist_ok=True)
    total_rows = 0
    summary = ['# 全库质检汇总', '', '| 书 | 页标 | 锚点 | 引用解析率 | 未知页码 | 噪声行 | 异常字符率 |',
               '|---|---|---|---|---|---|---|']
    for m in metas:
        md_path = os.path.join(KB, 'books', m['slug'] + '.md')
        q = qa_book(m, md_path)
        total_rows += len({a['id'] for a in m['anchors']})
        L = [f'# 质检报告 · {m["title"]}', '',
             f'- slug: `{m["slug"]}`', f'- 页数（PDF）: {m["pdf_pages"]}',
             f'- 书页范围: {m["book_pages"]}', f'- 页码换算: {m["offset"]}',
             f'- 处理页数: {m["stats"]["pages"]} / 逻辑页 {m["stats"]["logical"]}',
             f'- 谱例锚点: {len(m["anchors"])}', '',
             '## 1. 页数守恒', '',
             f'- 页标数: {q["marks"]}；未知页码页标: {q["unknown"]}；逻辑页: {m["stats"]["logical"]}',
             '', '## 2. 页码单调', '',
             f'- 跳变/缺口数: {len(q["jumps"])}']
        for a, b in q['jumps'][:30]:
            L.append(f'  - p.{a} → p.{b}')
        L += ['', '## 3. 引用解析率（硬指标 ≥95%）', '',
              (f'- 正文引用: {q["refs"]}；解析成功: {q["resolved"]}；'
               + ('解析率: **不适用**（本书谱例无编号）' if q["rate"] is None else f'解析率: **{q["rate"]:.1f}%**'))]
        if q['unresolved']:
            L.append('- 未解析（前 40）: ' + '；'.join(q['unresolved']))
        L += ['', '## 4. 锚点密度', '',
              f'- 锚点 {q["anchors"]}；正文 `EX./Example/谱例` 提及 {q["cap_mentions"]}；'
              f'锚点/100 页 {q["anchors"]/max(1,m["pdf_pages"])*100:.1f}']
        L += ['', '## 5. 噪声残留', '', f'- 可疑行: {q["noise"]}', '',
              '## 6. 字符异常率', '',
              f'- 异常字符占比: {q["bad_rate"]:.3f}%（正常应 <0.5%）', '']
        with open(os.path.join(KB, 'qa', m['slug'] + '.report.md'), 'w', encoding='utf-8') as f:
            f.write('\n'.join(L))
        summary.append(f'| `{m["slug"]}` | {q["marks"]} | {q["anchors"]} | '
                       + ('N/A' if q["rate"] is None else f'{q["rate"]:.1f}%') + ' | '
                       + f'{q["unknown"]} | {q["noise"]} | {q["bad_rate"]:.3f}% |')
    summary += ['', f'附录表行数合计: {total_rows}；notation_index.jsonl 行数: '
                     f'{sum(1 for _ in open(os.path.join(KB, "index", "notation_index.jsonl"), encoding="utf-8"))}']
    with open(os.path.join(KB, 'qa', '00_summary.report.md'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(summary) + '\n')
    print('qa written')


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------
def parse_pages(s):
    out = set()
    for part in s.split(','):
        part = part.strip()
        if not part:
            continue
        if '-' in part:
            a, b = part.split('-')
            out |= set(range(int(a), int(b) + 1))
        else:
            out.add(int(part))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('stage', choices=['extract', 'build', 'index', 'qa', 'all'])
    ap.add_argument('--books', default='all')
    ap.add_argument('--pages', default='')
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    slugs = [s for s in ORDER if s in BOOKS] if a.books == 'all' else [s.strip() for s in a.books.split(',') if s.strip()]
    only = parse_pages(a.pages) if a.pages else None
    if a.stage in ('extract', 'all'):
        extract(slugs, only, a.workers, a.force)
    if a.stage in ('build', 'all'):
        build(slugs)
    if a.stage in ('index', 'all'):
        write_index()
    if a.stage in ('qa', 'all'):
        write_qa()


# ---- 22 books added 2026-11 (IDs B20-B41) ----
NEW_BOOKS = {
    'falsobordone_bradshaw_1978': dict(
        file='original/B20_falsobordone_bradshaw_1978.pdf',
        title='The Falsobordone: A Study in Renaissance and Baroque Music', author='Murray C. Bradshaw', year=1978,
        publisher='Musicological Studies & Documents 34; American Institute of Musicology / Hänssler-Verlag, 1978', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'charpentier_treatise_2020': dict(
        file='original/B21_charpentier_treatise_2020.pdf',
        title='A Case for Charpentier: Treatise on Accompaniment and Composition', author='Marc-Antoine Charpentier; translated and edited by Carla E. Williams', year=2020,
        publisher='Indiana University Press, Bloomington, 2020 (Historical Performance series); ISBN 978-0-253-05161-5', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'counterpoint_partimento_2015': dict(
        file='original/B22_counterpoint_partimento_2015.pdf',
        title='Counterpoint and Partimento: Methods of Teaching Composition in Late Eighteenth-Century Naples', author='Peter van Tour', year=2015,
        publisher='Studia Musicologica Upsaliensia, Nova Series 25; Acta Universitatis Upsaliensis, Uppsala 2015; ISBN 978-91-554-9197-0', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'leo_schule_aerts_2023': dict(
        file='original/B23_leo_schule_aerts_2023.pdf',
        title='Die ‚Schule\' des Leonardo Leo (1694–1744): Studien zur Musikausbildung in Neapel im 18. Jahrhundert', author='Hans Aerts', year=2023,
        publisher='Schriften der Hochschule für Musik Freiburg, Band 11; Georg Olms Verlag, Baden-Baden 2023; ISBN 978-3-487-16311-6', img='spread', lang='de-DE,en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Kapitel|KAPITEL|Teil|TEIL|Abschnitt|ABSCHNITT)\s*'),
    'gasparini_practical_harmonist_1963': dict(
        file='original/B24_gasparini_practical_harmonist_1963.pdf', prior=-14,
        title='The Practical Harmonist at the Harpsichord', author='Francesco Gasparini; translated by Frank S. Stillings, edited by David L. Burrows', year=1963,
        publisher='Yale School of Music, New Haven, 1963 (copyright 1963; Library of Congress card 63-20104)', img='scan', lang='en-US',
        num_zone='both', book_pages='1-102', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'paisiello_regole_2008': dict(
        file='original/B25_paisiello_regole_2008.pdf',
        title='Regole per bene accompagnare il partimento o sia il basso fondamentale sopra il Cembalo', author='Giovanni Paisiello; hrsg. von Ludwig Holtmeier, Johannes Menke und Felix Diergarten', year=2008,
        publisher='Praxis und Theorie des Partimentospiels, Band 1; Quellenkataloge zur Musikgeschichte 43; Florian Noetzel Verlag, Wilhelm', img='spread', lang='de-DE,en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Kapitel|KAPITEL|Teil|TEIL|Abschnitt|ABSCHNITT)\s*'),
    'nuti_basso_continuo_2007': dict(
        file='original/B26_nuti_basso_continuo_2007.pdf',
        title='The Performance of Italian Basso Continuo: Style in Keyboard Accompaniment in the Seventeenth and Eighteenth Centuries', author='Giulia Nuti', year=2007,
        publisher='Ashgate Publishing, Aldershot, 2007 (Routledge 2016); ISBN 978-0-7546-0567-6 (hbk)', img='text', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'heinichen_basso_continuo_2012': dict(
        file='original/B27_heinichen_basso_continuo_2012.pdf',
        title='Johann David Heinichen\'s Gründliche Anweisung (1711): Comprehensive Instruction on Basso Continuo, with Historical Biographies', author='Johann David Heinichen; translation by Benedikt Brilmayer and Casey Mongoven', year=2012,
        publisher='Harmonologia: Studies in Music Theory No. 17; Pendragon Press, Hillsdale NY, 2012', img='text', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'hexachords_pike_1998': dict(
        file='original/B28_hexachords_pike_1998.pdf',
        title='Hexachords in Late-Renaissance Music', author='Lionel Pike', year=1998,
        publisher='Ashgate Publishing, Aldershot/Brookfield, 1998; ISBN 1-85928-455-8', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'ijzerman_harmony_2019': dict(
        file='original/B29_ijzerman_harmony_2019.pdf',
        title='Harmony, Counterpoint, Partimento: A New Method Inspired by Old Masters', author='Job IJzerman', year=2018,
        publisher='Oxford University Press, New York, 2018; ISBN 978-0-19-069500-2 (hbk), 978-0-19-069501-9 (pbk)', img='text', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'bach_precepts_1994': dict(
        file='original/B30_bach_precepts_1994.pdf',
        title='J.S. Bach\'s Precepts and Principles for Playing the Thorough-Bass or Accompanying in Four Parts (Leipzig, 1738)', author='Johann Sebastian Bach; translation, facsimile, introduction and explanatory notes by Pamela L. Poulin', year=1994,
        publisher='Early Music Series 16; Clarendon Press, Oxford, 1994', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'improvvisazione_santucci_1982': dict(
        file='original/B31_improvvisazione_santucci_1982.pdf',
        title='L\'improvvisazione nella musica', author='Pellegrino Santucci', year=1982,
        publisher='Cappella Musicale S. Maria dei Servi, Bologna, novembre 1982', img='spread', lang='it-IT,en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Capitolo|CAPITOLO|Parte|PARTE|Lezione|LEZIONE|Libro|LIBRO)\s*'),
    'improvisation_renaissance_2015': dict(
        file='original/B32_improvisation_renaissance_2015.pdf',
        title='L\'Improvisation polyphonique à la Renaissance', author='Philippe Canguilhem', year=2015,
        publisher='Classiques Garnier, Paris, 2015 (Arts de la Renaissance européenne); ISBN 978-2-8124-5119-5', img='spread', lang='fr-FR,en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapitre|CHAPITRE|Partie|PARTIE|Leçon|LEÇON|Livre|LIVRE)\s*'),
    'didattica_partimento_2020': dict(
        file='original/B33_didattica_partimento_2020.pdf',
        title='La didattica del partimento: studi di storia delle teorie musicali', author='Rosa Cafiero', year=2020,
        publisher='Teorie musicali 6; Libreria Musicale Italiana, Lucca, 2020; ISBN 978-88-5543-032-6', img='spread', lang='it-IT,en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Capitolo|CAPITOLO|Parte|PARTE|Lezione|LEZIONE|Libro|LIBRO)\s*'),
    'guido_historical_improvisation_2017': dict(
        file='original/B34_guido_historical_improvisation_2017.pdf',
        title='Studies in Historical Improvisation: From Cantare super Librum to Partimenti', author='Massimiliano Guido (ed.)', year=2017,
        publisher='Routledge, Abingdon/New York, 2017', img='text', lang='en-US', prior=-17, num_zone='both', book_pages='1-219', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'basse_continue_bourmayan_1993': dict(
        file='original/B35_basse_continue_bourmayan_1993.pdf',
        title='Méthode pour apprendre la pratique de la Basse Continue au Clavecin à l\'usage des amateurs', author='L. Bourmayan & J. Frisch', year=1993,
        publisher='Ateliers Éditions du Cornet, 1993 (书名页 © 1993)', img='spread', lang='fr-FR,en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapitre|CHAPITRE|Partie|PARTIE|Leçon|LEÇON|Livre|LIVRE)\s*'),
    'musical_improvisation_baroque_2019': dict(
        file='original/B36_musical_improvisation_baroque_2019.pdf',
        title='Musical Improvisation in the Baroque Era', author='Fulvia Morabito (ed.)', year=2019,
        publisher='Speculum Musicae 33; Brepols, Turnhout, 2019 (Publications du Centro Studi Opera Omnia Luigi Boccherini); ISBN 978-2-503', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'rudimenti_vignali_2021': dict(
        file='original/B37_rudimenti_vignali_2021.pdf',
        title='Rudimenti di Musica per Accompagnare del Sig.r Maestro Vignali, A. 1789 D.', author='Gabriele Vignali (author); Sean Curtice and Lydia Carlisi (eds. and translators)', year=2021,
        publisher='Music Theory & Analysis 8/1 (April 2021): 165–205; Leuven University Press; DOI 10.11116/MTA.8.1.9', img='text', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'paisiello_partimenti_2022': dict(
        file='original/B38_paisiello_partimenti_2022.pdf',
        title='The Partimenti of Giovanni Paisiello: Pedagogy and Practice', author='Nicoleta Paraschivescu; translated by Chris Walton', year=2022,
        publisher='Eastman Studies in Music 184; University of Rochester Press, Rochester NY, 2022; ISBN 978-1-64825-036-1', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'manfredini_regole_2013': dict(
        file='original/B39_manfredini_regole_2013.pdf',
        title='Regole armoniche', author='Vincenzo Manfredini; annotated English translation by Robert Zappulla, ed. Massimiliano Sala', year=2013,
        publisher='Musical Treatises I; Brepols, Turnhout, 2013 (Centro Studi Opera Omnia Luigi Boccherini); ISBN 978-2-503-54883-8', img='spread', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'williams_acciaccatura_1968': dict(
        file='original/B40_williams_acciaccatura_1968.pdf',
        title='The Harpsichord Acciaccatura: Theory and Practice in Harmony, 1650–1750', author='Peter Williams', year=1968,
        publisher='The Musical Quarterly 54/4 (October 1968): 503–523; Oxford University Press; JSTOR stable 741071', img='text', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
    'solfeggiare_guide': dict(
        file='original/B41_solfeggiare_guide.pdf',
        title='How to Solfeggiare the Eighteenth-Century Way: A Summary Guide in Ten Lessons', author='未署名', year='s.d.',
        publisher='无出版信息（单独流传的 25 页教学导读，无 ISBN、无版权页）', img='text', lang='en-US',
        prior=None, num_zone='both', book_pages='1-?', chapter_re=r'^(Chapter|CHAPTER|PART|Part|BOOK|Book)\s+'),
}
BOOKS.update(NEW_BOOKS)
ORDER = ['gjerdingen_galant_2007','baragwanath_solfeggio_2020','schubert_modal_2007','gregorian_melodic_function','jeppesen_counterpoint_1992','gauldin_16c_counterpoint_2013','jeppesen_palestrina_2012','handel_zh','partimento_art','schubert_improvising_2015','renwick_langloz_2001','handel_continuo_1990','compendium_zh'] + [f'frbc200_v{i}' for i in range(1,7)] + list(NEW_BOOKS)


if __name__ == '__main__':
    main()


def folio_fallback(im, zone='top', lang='en-US'):
    """Find small isolated digit clusters in the margin band and OCR them inverted."""
    g = np.array(im.convert('L'))
    H, W = g.shape
    bands = []
    if zone in ('top', 'both'):
        bands.append(('top', int(0.01 * H), int(0.10 * H)))
    if zone in ('bottom', 'both', 'bottom-center'):
        bands.append(('bottom', int(0.84 * H), int(0.94 * H)))
    out = []
    for z, ya, yb in bands:
        ink = g[ya:yb] < 160
        for y in range(ink.shape[0]):
            row = ink[y]
            if row.any() and max_run(row) > 0.20 * W:
                ink[y, :] = False
        proj = ink.sum(axis=0)
        cols = np.where(proj > 0)[0]
        if not len(cols):
            continue
        runs = []
        s = p = cols[0]
        for x in cols[1:]:
            if x - p > 10:
                runs.append((s, p)); s = x
            p = x
        runs.append((s, p))
        for a, b in runs:
            sub = ink[:, a:b + 1]
            ys = np.where(sub.any(axis=1))[0]
            if not len(ys):
                continue
            y0, y1 = ys.min(), ys.max()
            h, w = y1 - y0 + 1, b - a + 1
            if not (0.006 * H <= h <= 0.040 * H):
                continue
            if not (0.6 * h <= w <= 3.8 * h):
                continue
            cx = (a + b) / 2 / W
            if not (cx < 0.30 or 0.34 < cx < 0.66 or cx > 0.70):
                continue
            crop = im.crop((max(0, a - 10), max(0, ya + y0 - 10),
                            min(W, b + 11), min(H, ya + y1 + 11)))
            scale = min(9.0, max(6.0, 70.0 / max(1, h)))
            crop = crop.convert('L').resize((int(crop.width * scale), int(crop.height * scale)), Image.LANCZOS)
            crop = ImageOps.invert(crop)
            for l in ocr_image(crop, lang):
                t = l['text'].strip()
                m = re.fullmatch(r'(\d{1,4})', t)
                if m and 1 <= int(m.group(1)) <= 900:
                    out.append((int(m.group(1)), z, round(l['conf'], 2), round(cx, 2)))
                    break
    return out
