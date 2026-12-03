#!/usr/bin/env python3
"""Build the social posting queue from the Yapstats schedule.

Input: a folder holding rows.json (date, time, type, files, caption) and the source PNGs.
Output: OUT/queue.json plus OUT/media/<id>/ig-NN.jpg (4:5 for Instagram) and tt-NN.jpg (9:16 for TikTok).
Times in rows.json are UK local time; queue.json stores UTC ISO times.
"""
import json, os, sys
from datetime import datetime
from zoneinfo import ZoneInfo
from PIL import Image

SRC, OUT = sys.argv[1], sys.argv[2]
UK = ZoneInfo('Europe/London')
IG_MAX = 10  # Instagram API: carousels hold at most 10 items


def ig_pick(n, kind):
    """Which slide indexes Instagram gets. Slideshows over 10 follow the kit's shape:
    intro, N people, divider, N reveal cards, awards, closing slide -> drop the N reveal cards."""
    if n <= IG_MAX:
        return list(range(n))
    if kind == 'slideshow' and (n - 4) % 2 == 0:
        people = (n - 4) // 2
        keep = list(range(people + 2)) + [n - 2, n - 1]
        if len(keep) <= IG_MAX:
            return keep
    return list(range(IG_MAX - 1)) + [n - 1]


def edge_colour(im):
    """Median colour of the left and right edge columns, so side padding blends in."""
    w, h = im.size
    px = [im.getpixel((x, y)) for x in (0, 1, w - 2, w - 1) for y in range(0, h, 8)]
    return tuple(sorted(p[i] for p in px)[len(px) // 2] for i in range(3))


def ig_image(im):
    """Instagram feed images must be 4:5 to 1.91:1 and at most 1440 wide. Pad taller images to 4:5."""
    w, h = im.size
    if w / h < 0.8:
        H = 1350
        scaled = im.resize((round(w * H / h), H), Image.LANCZOS)
        canvas = Image.new('RGB', (1080, H), edge_colour(im))
        canvas.paste(scaled, ((1080 - scaled.width) // 2, 0))
        return canvas
    if w > 1440:
        return im.resize((1440, round(h * 1440 / w)), Image.LANCZOS)
    return im


def save(im, path):
    im.save(path, 'JPEG', quality=90, optimize=True, progressive=False)
    assert os.path.getsize(path) < 8_000_000, path


rows = json.load(open(os.path.join(SRC, 'rows.json')))
queue = []
for r in rows:
    pid = f"{r['date']}-{r['time'].replace(':', '')}"
    at = datetime.fromisoformat(f"{r['date']}T{r['time']}").replace(tzinfo=UK).astimezone(ZoneInfo('UTC'))
    folder = os.path.join(OUT, 'media', pid)
    os.makedirs(folder, exist_ok=True)
    kind = r['type'].split(' ')[0]
    images = [Image.open(os.path.join(SRC, f)).convert('RGB') for f in r['files']]
    tt, ig = [], []
    for i, im in enumerate(images, 1):
        name = f'tt-{i:02d}.jpg'
        save(im if im.width <= 1080 else im.resize((1080, round(im.height * 1080 / im.width)), Image.LANCZOS), os.path.join(folder, name))
        tt.append(f'media/{pid}/{name}')
    for j, i in enumerate(ig_pick(len(images), kind), 1):
        name = f'ig-{j:02d}.jpg'
        save(ig_image(images[i]), os.path.join(folder, name))
        ig.append(f'media/{pid}/{name}')
    caption = r['caption'].replace(' / ', '\n\n').strip()
    first = caption.split('\n')[0]
    title = first if len(first) <= 90 else first[:89].rsplit(' ', 1)[0] + '…'
    no_ai = all('/ye-' in f for f in r['files'])  # year-end slides are code-drawn cards, no AI images
    queue.append({'id': pid, 'at': at.strftime('%Y-%m-%dT%H:%M:%SZ'), 'type': r['type'], 'ai': False,  # AI label turned off on both platforms by Mohamed, 3 Dec 2026
                  'ig': {'media': ig, 'caption': caption[:2200]},
                  'tt': {'media': tt, 'title': title, 'description': caption[:4000]}})

queue.sort(key=lambda q: q['at'])
json.dump({'version': 1, 'posts': queue}, open(os.path.join(OUT, 'queue.json'), 'w'), ensure_ascii=False, indent=1)
print(len(queue), 'posts', sum(len(q['ig']['media']) for q in queue), 'ig images', sum(len(q['tt']['media']) for q in queue), 'tt images')
