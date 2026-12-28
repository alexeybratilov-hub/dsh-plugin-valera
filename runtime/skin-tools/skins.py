#!/usr/bin/env python3
"""Valera skin tools: convert imported stickers to idle visuals + 512x512 avatars.

Requires Pillow + numpy. Commands:
  prepare <src-image> <out-dir> <skin-id>
  frames  <frames-dir> <out-dir> <skin-id> <fps>
  unzip   <zip-file> <dest-dir>
Prints one JSON object to stdout.
"""
import sys, os, json, re, zipfile
try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass
from PIL import Image, ImageDraw
import numpy as np

MAX_FRAMES = 90
MAX_DURATION_MS = 5000
IDLE_BOX = 320
AVATAR_SIZE = 512
STATIC_EXTS = {'.png', '.jpg', '.jpeg'}
ANIMATED_RASTER = {'.gif', '.webp', '.apng'}
ALLOWED_EXTS = STATIC_EXTS | ANIMATED_RASTER | {'.tgs', '.webm'}
MAX_PACK_FILES = 200
MAX_FILE_BYTES = 20 * 1024 * 1024
MAX_ZIP_BYTES = 250 * 1024 * 1024
BG_COEF = np.array([
    [4.51148080e+01, 7.27193671e+01, 6.63674688e+01],
    [-7.87759340e-02, -1.14243739e-01, -1.00772150e-01],
    [-2.39514250e-03, -3.62642407e-03, -3.21901677e-03],
    [-9.44645715e-03, -1.40896136e-02, -1.24813983e-02],
    [1.54662293e-02, 2.13855615e-02, 1.89863575e-02],
])

def _bg():
    yy, xx = np.mgrid[0:AVATAR_SIZE, 0:AVATAR_SIZE]
    rr = np.sqrt((xx - 255.5) ** 2 + (yy - 255.5) ** 2)
    feats = np.stack([np.ones_like(rr), rr, xx - 255.5, yy - 255.5, rr * rr / 512.0], axis=-1)
    col = np.clip(feats @ BG_COEF, 0, 255).round().astype(np.uint8)
    return np.dstack([col, np.full((AVATAR_SIZE, AVATAR_SIZE), 255, np.uint8)]).astype(np.float32)

_BG = _bg()
_RING = Image.new('RGBA', (AVATAR_SIZE, AVATAR_SIZE), (0, 0, 0, 0))
ImageDraw.Draw(_RING).ellipse((10, 10, 502, 502), outline=(214, 193, 156, 160), width=5)
_RING_ARR = np.asarray(_RING).astype(np.float32)
_CLIP = Image.new('L', (AVATAR_SIZE, AVATAR_SIZE), 0)
ImageDraw.Draw(_CLIP).ellipse((6, 6, 505, 505), fill=255)
_CLIP_ARR = np.asarray(_CLIP).astype(np.float32) / 255.0

def make_avatar(frame):
    frame = frame.convert('RGBA')
    w, h = frame.size
    scale = min(480.0 / max(1, w), 480.0 / max(1, h))
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    canvas = Image.new('RGBA', (AVATAR_SIZE, AVATAR_SIZE), (0, 0, 0, 0))
    canvas.alpha_composite(frame.resize((nw, nh), Image.LANCZOS), ((AVATAR_SIZE - nw) // 2, (AVATAR_SIZE - nh) // 2))
    arr = np.asarray(canvas).astype(np.float32)
    arr[..., 3] *= _CLIP_ARR
    out = _BG.copy()
    rm = _RING_ARR[..., 3] > 0
    out[rm, 0:3] = _RING_ARR[rm, 0:3]
    out[rm, 3] = _RING_ARR[rm, 3]
    a = arr[..., 3:4] / 255.0
    out[..., :3] = out[..., :3] * (1 - a) + arr[..., :3] * a
    out[..., 3] = out[..., 3] * (1 - a[..., 0]) + arr[..., 3]
    return Image.fromarray(np.clip(out, 0, 255).round().astype(np.uint8), 'RGBA')

def fit_frame(frame, box=IDLE_BOX):
    frame = frame.convert('RGBA')
    w, h = frame.size
    scale = min(box / max(1, w), box / max(1, h))
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    out = Image.new('RGBA', (box, box), (0, 0, 0, 0))
    out.alpha_composite(frame.resize((nw, nh), Image.LANCZOS), ((box - nw) // 2, (box - nh) // 2))
    return out

def read_frames(src):
    im = Image.open(src)
    n = getattr(im, 'n_frames', 1) or 1
    frames, durs = [], []
    total = 0
    for i in range(n):
        im.seek(i)
        frames.append(im.convert('RGBA'))
        dur = int(im.info.get('duration') or 0)
        if dur <= 0:
            dur = 80 if n > 1 else 0
        if dur > 1000:
            dur = 1000
        durs.append(dur)
        total += dur
        if len(frames) >= MAX_FRAMES or (n > 1 and total >= MAX_DURATION_MS):
            break
    return frames, durs

def write_skin(out_dir, skin_id, frames, durs):
    os.makedirs(os.path.join(out_dir, 'avatars'), exist_ok=True)
    os.makedirs(os.path.join(out_dir, 'images'), exist_ok=True)
    mid = frames[(len(frames) - 1) // 2]
    avatar_rel = 'avatars/' + skin_id + '.png'
    make_avatar(mid).save(os.path.join(out_dir, avatar_rel), 'PNG', optimize=True)
    animated = len(frames) > 1
    if animated:
        idle = [fit_frame(f) for f in frames]
        image_rel = 'images/' + skin_id + '.webp'
        try:
            idle[0].save(os.path.join(out_dir, image_rel), 'WEBP', save_all=True, append_images=idle[1:],
                         duration=durs, loop=0, quality=70, method=4, minimize_size=True,
                         background=(0, 0, 0, 0))
        except Exception:
            # fallback: GIF via adaptive palette (transparency index 0 is not required for display in Chromium
            # but will be lost; use WebP lossless as a second attempt)
            idle[0].save(os.path.join(out_dir, image_rel), 'WEBP', save_all=True, append_images=idle[1:],
                         duration=durs, loop=0, lossless=True, method=3, minimize_size=True,
                         background=(0, 0, 0, 0))
        duration = sum(durs)
    else:
        image_rel = 'images/' + skin_id + '.png'
        fit_frame(frames[0]).save(os.path.join(out_dir, image_rel), 'PNG', optimize=True)
        duration = 3000
    return {'ok': True, 'skinId': skin_id, 'animated': animated, 'image': image_rel, 'avatar': avatar_rel,
            'durationMs': int(duration), 'width': IDLE_BOX, 'height': IDLE_BOX, 'frames': len(frames)}

def cmd_prepare(src, out_dir, skin_id):
    frames, durs = read_frames(src)
    return write_skin(out_dir, skin_id, frames, durs)

def cmd_frames(frames_dir, out_dir, skin_id, fps):
    names = sorted(f for f in os.listdir(frames_dir) if f.lower().endswith('.png'))
    if not names:
        raise ValueError('no rendered frames')
    frames = [Image.open(os.path.join(frames_dir, n)).convert('RGBA') for n in names]
    dur = max(20, int(round(1000.0 / max(1.0, float(fps)))))
    return write_skin(out_dir, skin_id, frames[:MAX_FRAMES], [dur] * min(len(frames), MAX_FRAMES))

def safe_zip_name(name):
    n = str(name or '').replace('\\', '/')
    if '\x00' in n or n.startswith('/') or re.match(r'^[A-Za-z]:', n):
        return ''
    parts = [p for p in n.split('/') if p not in ('', '.')]
    if not parts or any(p == '..' for p in parts):
        return ''
    base = parts[-1]
    if base.startswith('.') or parts[0] == '__MACOSX':
        return ''
    ext = os.path.splitext(base)[1].lower()
    if ext not in ALLOWED_EXTS:
        return ''
    safe = re.sub(r'[^\w.\-() ]+', '_', base, flags=re.UNICODE).strip(' .') or ('file' + ext)
    return ext, safe

def cmd_unzip(zip_path, dest_dir):
    os.makedirs(dest_dir, exist_ok=True)
    files, warnings = [], []
    total = 0
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            parsed = safe_zip_name(info.filename)
            if not parsed:
                continue
            ext, safe = parsed
            if info.file_size > MAX_FILE_BYTES:
                warnings.append('слишком большой файл: ' + safe); continue
            if len(files) >= MAX_PACK_FILES:
                warnings.append('в архиве больше 200 стикеров — оставшиеся пропущены'); break
            idx = len(files) + 1
            out_name = '%03d_%s' % (idx, safe)
            try:
                with zf.open(info) as srcf:
                    data = srcf.read(MAX_FILE_BYTES + 1)
                if len(data) > MAX_FILE_BYTES:
                    warnings.append('слишком большой файл: ' + safe); continue
                total += len(data)  # считаем реально прочитанные байты, а не заявленный размер из заголовка
                if total > MAX_ZIP_BYTES:
                    warnings.append('архив превышает лимит 250 МБ — оставшиеся файлы пропущены'); break
                with open(os.path.join(dest_dir, out_name), 'wb') as dst:
                    dst.write(data)
                files.append({'file': out_name, 'original': safe, 'size': len(data)})
            except Exception as exc:
                warnings.append('пропущен ' + safe + ': ' + str(exc)[:120])
    return {'ok': True, 'files': files, 'warnings': warnings}

def main():
    try:
        cmd = sys.argv[1]
        if cmd == 'prepare':
            res = cmd_prepare(sys.argv[2], sys.argv[3], sys.argv[4])
        elif cmd == 'frames':
            res = cmd_frames(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5])
        elif cmd == 'unzip':
            res = cmd_unzip(sys.argv[2], sys.argv[3])
        else:
            raise ValueError('unknown command')
        print(json.dumps(res, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)[:500]}, ensure_ascii=False))
        sys.exit(1)

if __name__ == '__main__':
    main()
