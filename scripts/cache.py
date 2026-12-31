"""Refresh or check the offline resource index. No third-party packages needed."""
import hashlib
import json
import sys
from pathlib import Path

WEB = Path(__file__).resolve().parents[1] / 'web'
SHELL = (
    'index.html', 'app.js', 'app.css', 'zip.js', 'worker.js', 'rules.js',
    'manifest.webmanifest', 'icon-180_v4.png', 'icon-192_v4.png',
    'icon-512_v4.png', 'press.webp',
)
START = '// Begin generated cache index'
END = '// End generated cache index'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def update():
    hashes = {name: sha((WEB / name).read_bytes()) for name in SHELL}
    path = WEB / 'sw.js'
    current = path.read_text(encoding='utf-8')
    before, rest = current.split(START)
    _, after = rest.split(END)
    listing = json.dumps(hashes, indent=2)
    revision = sha((before + listing + after).encode('utf-8'))[:16]
    section = f"\nconst version = prefix + '{revision}';\nconst assets = {listing};\n"
    generated = before + START + section + END + after
    if '--check' in sys.argv:
        if generated != current:
            raise SystemExit('Cache index is out of date. Run python3 scripts/cache.py')
    else:
        path.write_text(generated, encoding='utf-8')
    print(f'Cache {revision} · {len(SHELL)} static files')


if __name__ == '__main__':
    update()
