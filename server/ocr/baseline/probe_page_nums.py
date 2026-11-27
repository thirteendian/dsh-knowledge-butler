import pymupdf, io, subprocess, tempfile, os, re, sys
from PIL import Image
OCR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'vision_ocr')

def page_image(doc, pi):
    p = doc[pi]
    imgs = p.get_images(full=True)
    best=None
    for im in imgs:
        try:
            info = doc.extract_image(im[0]); g=Image.open(io.BytesIO(info['image'])).convert('L')
        except Exception: continue
        if best is None or g.width*g.height>best.width*best.height: best=g
    if best is not None and best.width*best.height>800*1000 and best.width/best.height>0.4:
        return best
    pix = p.get_pixmap(dpi=200, alpha=False)
    return Image.frombytes('RGB',(pix.width,pix.height),pix.samples).convert('L')

def ocr(im):
    with tempfile.NamedTemporaryFile(suffix='.png', delete=False) as f:
        im.save(f.name); out=subprocess.run([OCR,f.name,'en-US'],capture_output=True,text=True).stdout
    os.unlink(f.name); return out

def nums(im):
    w,h=im.size; res=[]
    for (y0,y1) in [(0,0.13),(0.87,1)]:
        c=im.crop((0,int(h*y0),w,int(h*y1)))
        c=c.resize((c.width*3,c.height*3),Image.LANCZOS)
        for line in ocr(c).splitlines():
            parts=line.split('\t')
            if len(parts)<3: continue
            t=parts[2].strip()
            m=re.fullmatch(r'(\d{1,4})',t)
            if m and 1<=int(m.group(1))<=900: res.append((int(m.group(1)),y0))
            elif re.fullmatch(r'[ivxlcdm]{1,7}',t,re.I): res.append((t,y0))
    return res

book=sys.argv[1]; f=sys.argv[2]; doc=pymupdf.open(f); n=doc.page_count
for pi in [int(n*x) for x in (0.1,0.2,0.3,0.4,0.5,0.6,0.7,0.8,0.9)]:
    print(pi+1, nums(page_image(doc,pi)))
