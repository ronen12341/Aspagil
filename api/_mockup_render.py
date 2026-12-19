# Pure numpy/Pillow port of cup-wrap-print mockup.py (v24, INK=0 true colours) + logo_flat.py logo mode.
import io, numpy as np
from PIL import Image, ImageFilter
_M = None
def _maps(path):
    global _M
    if _M is None:
        z = np.load(path)
        _M = {k: z[k].astype(np.float32) for k in z.files}
    return _M
WPT, HPT = 468.75, 235.5
K = (WPT / HPT) / (595.0 / 287.9)

def logo_flat(img, W=1000, HF=0.41, centres=(0.25, 0.75)):
    H = round(W * HPT / WPT)
    a = np.asarray(img.convert('RGBA')).astype(np.float32)
    rgb = a[..., :3] * (a[..., 3:] / 255) + 255 * (1 - a[..., 3:] / 255)
    ink = (rgb < 245).any(-1)
    if ink.any():
        ys, xs = np.where(ink); rgb = rgb[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    lg = Image.fromarray(rgb.round().astype(np.uint8), 'RGB')
    lw, lh = lg.size
    th = H * HF; tw = lw / lh * th * K
    maxw = W * 0.40
    if tw > maxw: th *= maxw / tw; tw = maxw
    lg = lg.resize((max(1, round(tw)), max(1, round(th))), Image.LANCZOS)
    flat = Image.new('RGB', (W, H), 'white')
    for c in centres:
        flat.paste(lg, (round(W * c - lg.width / 2), round(H * 0.5 - lg.height / 2)))
    return flat

def _bilinear(tex, x, y):
    h, w = tex.shape[:2]
    x = np.clip(x, 0, w - 1); y = np.clip(y, 0, h - 1)
    x0 = np.floor(x).astype(np.int32); y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1); y1 = np.minimum(y0 + 1, h - 1)
    fx = (x - x0)[..., None]; fy = (y - y0)[..., None]
    return (tex[y0, x0] * (1 - fx) * (1 - fy) + tex[y0, x1] * fx * (1 - fy) +
            tex[y1, x0] * (1 - fx) * fy + tex[y1, x1] * fx * fy)

def mockup(flat, maps_path, UC=0.25):
    M = _maps(maps_path)
    tex = flat.convert('RGB')
    tex = tex.resize((1000, int(1000 * tex.height / tex.width)), Image.BOX)
    tex = np.asarray(tex).astype(np.float32) / 255
    th, tw = tex.shape[:2]
    u = M['u'] - 0.25 + UC
    tw_img = _bilinear(tex, u * tw, M['v'] * th)
    tw_img = np.asarray(Image.fromarray(np.clip(tw_img * 255, 0, 255).round().astype(np.uint8)).filter(ImageFilter.GaussianBlur(0.5))).astype(np.float32) / 255
    mm = M['mm'][..., None]
    tw_img = 1.0 + (tw_img - 1.0) * mm
    newbody = M['white'] * tw_img
    al = M['alpha'][..., None]
    out = M['orig'] * (1 - al) + newbody * al
    out = np.clip(out, 0, 255).astype(np.uint8)
    res = Image.fromarray(out[:, 0:470])
    return res.resize((res.width * 2, res.height * 2), Image.LANCZOS)

def _is_full_design(rgb):
    h, w = rgb.shape[:2]
    if not (1.85 <= w / h <= 2.15): return False
    e = 3
    edges = [rgb[:e], rgb[-e:], rgb[:, :e], rgb[:, -e:]]
    inked = sum(((x < 235).any(-1)).mean() > 0.5 for x in edges)
    return inked >= 3

def make(img_bytes, maps_path):
    img = Image.open(io.BytesIO(img_bytes)); img.load()
    a = np.asarray(img.convert('RGBA')).astype(np.float32)
    rgb = a[..., :3] * (a[..., 3:] / 255) + 255 * (1 - a[..., 3:] / 255)
    flatimg = Image.fromarray(rgb.round().astype(np.uint8), 'RGB')
    if _is_full_design(rgb):      # full-bleed rectangular design (165x83 mm) -> whole flat, centre faces front
        flat = flatimg; UC = 0.5
    else:                          # logo -> house logo mode (twice, 41% height)
        flat = logo_flat(flatimg); UC = 0.25
    out = mockup(flat, maps_path, UC)
    b = io.BytesIO(); out.save(b, 'PNG'); return b.getvalue()
