#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Deep OCR pass for low-confidence pages of the Fuzeau Basse Continue volumes.

For each selected page we
  1. extract the facsimile image (or render), rotate it upright,
  2. enhance it (autocontrast, median denoise, unsharp),
  3. run Apple Vision (fr-FR) and Tesseract (fra) on the enhanced image,
  4. score both by the share of letters that fall on in-vocabulary words
     (lexicon built from high-confidence pages of the same corpus),
  5. keep the better engine, line by line where both cover a line,
  6. write the chosen lines back into the cached page record and remember
     the deep-OCR metadata.

Manuscript chapters are marked so the builder can keep the text with a
visible warning instead of dropping it.

Usage:
    python3 tools/deep_ocr.py --volume v4 --pages 33 34
    python3 tools/deep_ocr.py --all --workers 6
"""
import argparse
import json
import os
import re
import statistics
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor

import pymupdf
from PIL import Image, ImageFilter, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))
import frbc  # noqa: E402

VOCAB = os.path.join(ROOT, 'kb', 'work', 'frbc_vocab.json')
CACHE = os.path.join(ROOT, 'kb', 'work', 'pages_frbc')
TMP = os.path.join(ROOT, 'kb', 'work', 'tmp_frbc', 'deep')
VISION = os.path.join(ROOT, 'tools', 'vision_ocr')

WORD_RE = re.compile(r"[a-zA-Zà-ÿ]{3,}")


def load_vocab():
    with open(VOCAB, encoding='utf-8') as f:
        return set(json.load(f))


def score_lines(lines, vocab):
    hit = tot = 0
    for l in lines:
        for w in WORD_RE.findall(l['text'].lower()):
            n = len(w)
            tot += n
            if w in vocab or (len(w) > 3 and w[:-1] in vocab):
                hit += n
    return (hit / tot) if tot else 0.0


def enhance(png, out_png):
    im = Image.open(png).convert('L')
    im = ImageOps.autocontrast(im)
    im = im.filter(ImageFilter.MedianFilter(3))
    im = im.filter(ImageFilter.UnsharpMask(2, 150, 3))
    if im.width < 2400:
        k = 2400 / im.width
        im = im.resize((int(im.width * k), int(im.height * k)), Image.LANCZOS)
    im.save(out_png)
    return out_png


def vision_lines(png):
    try:
        p = subprocess.run([VISION, png, 'fr-FR'], capture_output=True, text=True)
    except OSError:
        return []
    out = []
    for raw in p.stdout.splitlines():
        parts = raw.split('\t')
        if len(parts) < 3:
            continue
        try:
            x, y, w, h = [float(v) for v in parts[0].split(',')]
            conf = float(parts[1])
        except ValueError:
            continue
        t = frbc.norm('\t'.join(parts[2:]).strip().strip('"').strip())
        if t and conf >= 0.15:
            out.append(dict(text=t, x=x, y=y, w=w, h=h, conf=conf))
    out.sort(key=lambda l: (l['y'], l['x']))
    for i, l in enumerate(out):
        l['block'], l['par'] = 0, i
    return out


def fuse(vl, tl, vocab):
    """Line-level choice: keep the higher lexical score per y-band."""
    def band(l, H):
        return (l['y'] + l['h'] / 2) / H

    if not vl:
        return tl, 'tess'
    if not tl:
        return vl, 'vision'
    H = max([l['y'] + l['h'] for l in vl + tl]) or 1
    out = []
    used = set()
    for v in vl:
        b = band(v, H)
        cands = [i for i, t in enumerate(tl)
                 if i not in used and abs(band(t, H) - b) < 0.012]
        if not cands:
            out.append(v)
            continue
        i = min(cands, key=lambda k: abs(band(tl[k], H) - b))
        used.add(i)
        sv = score_lines([v], vocab)
        st = score_lines([tl[i]], vocab)
        out.append(v if sv >= st else tl[i])
    for i, t in enumerate(tl):
        if i not in used:
            out.append(t)
    return out, 'fused'


def process(vol, pno, vocab, names, ms_ranges):
    slug = vol['slug']
    rec_path = os.path.join(CACHE, slug, f'p{pno:04d}.json')
    if not os.path.exists(rec_path):
        return None
    with open(rec_path, encoding='utf-8') as f:
        rec = json.load(f)
    lines = rec.get('lines') or []
    confs = [l['conf'] for l in lines if l.get('conf', 0) > 0]
    med = statistics.median(confs) if confs else 0.0
    alpha = sum(len(w) for l in lines for w in WORD_RE.findall(l['text']))
    page = rec.get('book_page')
    is_ms = any(a <= (page or 0) <= b for a, b in ms_ranges)
    old_score = score_lines(lines, vocab)
    if not (is_ms or (alpha > 600 and (old_score < 0.75 or med < 0.50))):
        return None

    os.makedirs(TMP, exist_ok=True)
    base = os.path.join(TMP, f'{slug}_{pno:04d}')
    raw = base + '.png'
    enh = base + '_e.png'
    doc = pymupdf.open(os.path.join(frbc.FRBC, vol['pdf']))
    try:
        frbc.page_image(doc, pno, raw)
    finally:
        doc.close()
    enhance(raw, enh)

    tl = frbc.ocr_tsv(enh, base + '_t')
    W, H = Image.open(enh).size
    for l in tl:
        l['x'], l['y'], l['w'], l['h'] = (l['x'] / W, l['y'] / H,
                                          l['w'] / W, l['h'] / H)
    vl = vision_lines(enh)
    use, engine = fuse(vl, tl, vocab)
    if not use:
        use, engine = lines, 'old'
    sv, st = score_lines(vl, vocab), score_lines(tl, vocab)
    sc = score_lines(use, vocab)

    rec['lines'] = use
    rec['deep'] = dict(engine=engine, score_vision=round(sv, 3),
                       score_tess=round(st, 3), score_used=round(sc, 3),
                       med_old=round(med, 3), manuscript=is_ms)
    rec['header'] = frbc.detect_header(use, names)
    with open(rec_path, 'w', encoding='utf-8') as f:
        json.dump(rec, f, ensure_ascii=False)
    return dict(slug=slug, pno=pno, page=page, engine=engine,
                sv=round(sv, 3), st=round(st, 3), sc=round(sc, 3),
                ms=is_ms, old=round(old_score, 3))


def chunk_job(args):
    vol, pages, ms_ranges = args
    vocab = load_vocab()
    out = []
    for p in pages:
        try:
            r = process(vol, p, vocab, vol['names'], ms_ranges)
        except Exception as e:  # keep going, report
            out.append(dict(slug=vol['slug'], pno=p, error=str(e)))
            continue
        if r:
            out.append(r)
    return out


def ms_ranges_for(slug):
    """Manuscript page ranges from the current chapter list (title contains Ms)."""
    path = os.path.join(frbc.META, slug + '.json')
    if not os.path.exists(path):
        return []
    with open(path, encoding='utf-8') as f:
        meta = json.load(f)
    ch = meta.get('chapters') or []
    out = []
    for i, c in enumerate(ch):
        title = (c.get('title') or '') + ' ' + (c.get('author') or '')
        if re.search(r'\bMs\b|Manuscrit|manuscrit', title):
            a = c.get('page') or 0
            b = (ch[i + 1].get('page') if i + 1 < len(ch) else None) or (meta.get('last_page') or a + 12)
            out.append((a, b))
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--volume', default=None, help='v1..v6 or slug')
    ap.add_argument('--all', action='store_true')
    ap.add_argument('--pages', nargs='*', type=int, default=None, help='PDF pages')
    ap.add_argument('--workers', type=int, default=6)
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args()

    sel = args.volume
    if sel and re.fullmatch(r'v?[1-6]', sel):
        sel = frbc.VOLS[int(sel[-1]) - 1]['slug']
    vols = [v for v in frbc.VOLS
            if args.all or sel in (v['n'], v['slug'], v['n'].lower())]
    if not vols:
        sys.exit('no volume selected')
    for v in vols:
        slug = v['slug']
        ms = ms_ranges_for(slug)
        if args.pages:
            pages = args.pages
        else:
            pages = []
            for p in range(2, v['pages'] + 1):
                rp = os.path.join(CACHE, slug, f'p{p:04d}.json')
                if not os.path.exists(rp):
                    continue
                with open(rp, encoding='utf-8') as f:
                    r = json.load(f)
                if args.force or not r.get('deep'):
                    pages.append(p)
        if not pages:
            continue
        print(f'{slug}: {len(pages)} pages, manuscript ranges {ms}', flush=True)
        n = max(1, args.workers)
        chunks = [pages[i::n] for i in range(n)]
        jobs = [(v, c, ms) for c in chunks if c]
        done = 0
        with ProcessPoolExecutor(max_workers=n) as ex:
            for res in ex.map(chunk_job, jobs):
                for r in res:
                    done += 1
                    if 'error' in r:
                        print('ERR', r, flush=True)
                    else:
                        print(f"  p{r['pno']} -> p{r['page']} {r['engine']} "
                              f"v={r['sv']} t={r['st']} used={r['sc']} ms={r['ms']}", flush=True)
        print(f'{slug}: {done} pages processed', flush=True)


if __name__ == '__main__':
    main()
