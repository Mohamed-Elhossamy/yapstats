#!/usr/bin/env python3
"""Add the schedule's video posts to the social queue.

Usage: add_videos.py ROWS_JSON SRC_DIR QUEUE_DIR
ROWS_JSON: [{date, time, file, caption}] from SCHEDULE.md (times are UK local time).
SRC_DIR: folder the 'file' paths are relative to.
Each video is remuxed (no re-encode) with the moov atom first and no edit list, as Instagram Reels requires,
to QUEUE_DIR/media/<id>/video.mp4. Existing video posts in queue.json are replaced; image posts are kept.
"""
import json, os, subprocess, sys
from datetime import datetime
from zoneinfo import ZoneInfo

ROWS, SRC, OUT = sys.argv[1:4]
UK, UTC = ZoneInfo('Europe/London'), ZoneInfo('UTC')

qpath = os.path.join(OUT, 'queue.json')
queue = json.load(open(qpath))
posts = [p for p in queue['posts'] if p['type'] != 'video']
for r in json.load(open(ROWS)):
    pid = f"{r['date']}-{r['time'].replace(':', '')}"
    at = datetime.fromisoformat(f"{r['date']}T{r['time']}").replace(tzinfo=UK).astimezone(UTC)
    rel = f'media/{pid}/video.mp4'
    dest = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', os.path.join(SRC, r['file']), '-map', '0:v:0', '-map', '0:a?',
                    '-c', 'copy', '-map_metadata', '-1', '-use_editlist', '0', '-movflags', '+faststart', dest], check=True)
    assert os.path.getsize(dest) < 100_000_000, dest
    caption = r['caption'].replace(' / ', '\n\n').strip()
    first = caption.split('\n')[0]
    title = first if len(first) <= 90 else first[:89].rsplit(' ', 1)[0] + '…'
    posts.append({'id': pid, 'at': at.strftime('%Y-%m-%dT%H:%M:%SZ'), 'type': 'video', 'ai': False, 'source': r['file'],
                  'ig': {'video': rel, 'caption': caption[:2200]},
                  'tt': {'video': rel, 'title': title, 'description': caption[:4000]}})

posts.sort(key=lambda p: (p['at'], p['id']))
queue['posts'] = posts
json.dump(queue, open(qpath, 'w'), ensure_ascii=False, indent=1)
print(len(posts), 'posts,', sum(p['type'] == 'video' for p in posts), 'videos')
