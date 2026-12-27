"""Sends new songs from one folder on this PC to Jarvis. Nothing to install: plain Python 3.

python jarvis_songs.py              runs here
python jarvis_songs.py --background runs without a window until the PC restarts
python jarvis_songs.py --stop       ends it

The first run only remembers what is in the folder: those songs are already in his library.
After that every new song is sent once. The secret link (from /library sync in Discord) stays on this PC.
"""
import hashlib, json, os, re, socket, subprocess, sys, time, urllib.error, urllib.request, uuid
from pathlib import Path

FOLDER = Path(os.environ.get('JARVIS_SONGS', Path.home() / 'Music' / "Slade's Picks"))
HOME = Path(os.environ.get('JARVIS_SONGS_HOME', Path(os.environ.get('LOCALAPPDATA', Path.home())) / 'JarvisSongs'))
DOWNLOADS = Path(os.environ.get('JARVIS_DOWNLOADS', Path.home() / 'Downloads'))
TYPES = {'.mp3', '.m4a', '.flac', '.wav', '.ogg', '.opus', '.aac'}
LINK = re.compile(r'^https://(?:[a-z]+\.)?discord(?:app)?\.com/api/(?:v\d+/)?webhooks/\d+/[\w-]+$')
LIMIT = 10 * 1024 * 1024 - 100_000          # what a server without boosts takes, with room for the form around it
EVERY = float(os.environ.get('JARVIS_SONGS_EVERY', 30))


def log(text):
    line = f'{time.strftime("%Y-%m-%d %H:%M:%S")}  {text}'
    HOME.mkdir(parents=True, exist_ok=True)
    f = HOME / 'log.txt'
    if f.exists() and f.stat().st_size > 300_000:
        f.replace(HOME / 'log.old.txt')
    with f.open('a', encoding='utf-8') as h:
        h.write(line + '\n')
    try:
        print(line, flush=True)
    except (OSError, UnicodeError, AttributeError, ValueError):
        pass                                  # pythonw has no window


def link():
    """The saved link. A newer file in Downloads replaces it and is moved out of there."""
    kept = HOME / 'link.txt'
    try:
        new = sorted(DOWNLOADS.glob('jarvis-songs-link*.txt'), key=lambda p: p.stat().st_mtime)
        if new:
            text = new[-1].read_text(encoding='utf-8').strip()
            if LINK.match(text):
                HOME.mkdir(parents=True, exist_ok=True)
                kept.write_text(text, encoding='utf-8')
                for p in new:
                    p.unlink()
                log('new link saved')
    except OSError as e:
        log(f'link: {e}')
    try:
        text = kept.read_text(encoding='utf-8').strip()
    except OSError:
        return None
    return text if LINK.match(text) else None


def load():
    try:
        return json.loads((HOME / 'sent.json').read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return None


def save(state):
    HOME.mkdir(parents=True, exist_ok=True)
    t = HOME / 'sent.tmp'
    t.write_text(json.dumps(state, ensure_ascii=False), encoding='utf-8')
    t.replace(HOME / 'sent.json')


def songs():
    """{relative path: [size, time]}. None when the folder is away: that must not look like an empty folder."""
    if not FOLDER.is_dir():
        return None
    out = {}
    for p in FOLDER.rglob('*'):
        try:
            if p.suffix.lower() in TYPES and p.is_file():
                s = p.stat()
                out[str(p.relative_to(FOLDER))] = [s.st_size, int(s.st_mtime)]
        except OSError:
            pass
    return out


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        while b := f.read(1 << 20):
            h.update(b)
    return h.hexdigest()


def send(url, path):
    """'ok', 'gone' (the link was switched off), 'no' (this file will never go) or seconds to wait."""
    mark = uuid.uuid4().hex
    safe = re.sub(r'[^A-Za-z0-9 ._()-]', '_', path.stem)[:80] or 'song'
    head = json.dumps({'content': path.name[:1900], 'allowed_mentions': {'parse': []}}, ensure_ascii=False)
    body = b''.join([
        f'--{mark}\r\nContent-Disposition: form-data; name="payload_json"\r\nContent-Type: application/json\r\n\r\n{head}\r\n'.encode(),
        f'--{mark}\r\nContent-Disposition: form-data; name="files[0]"; filename="{safe}{path.suffix.lower()}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode(),
        path.read_bytes(), f'\r\n--{mark}--\r\n'.encode()])
    q = urllib.request.Request(url + '?wait=true', data=body, method='POST', headers={
        'Content-Type': f'multipart/form-data; boundary={mark}', 'User-Agent': 'JarvisSongs (https://github.com/yousefimam1-cmyk/jarvis, 1)'})
    try:
        with urllib.request.urlopen(q, timeout=180):
            return 'ok'
    except urllib.error.HTTPError as e:
        if e.code == 429:
            try:
                return max(2.0, float(json.loads(e.read()).get('retry_after', 30)))
            except (ValueError, AttributeError):
                return 30.0
        if e.code in (401, 403, 404):
            return 'gone'
        if 400 <= e.code < 500:
            log(f'Discord refused it ({e.code})')
            return 'no'
        return 60.0
    except (urllib.error.URLError, OSError):
        return 60.0                           # no internet: later


def step(state, before, post=send):
    """One look at the folder. Returns (state, what is there now)."""
    now = songs()
    if now is None:
        return state, before
    if state is None:
        state = {'files': now, 'hashes': []}
        save(state)
        log(f'watching {FOLDER}: {len(now)} songs are there already, new ones will be sent')
        return state, now
    url = None
    for name, stamp in sorted(now.items()):
        if state['files'].get(name) == stamp or before.get(name) != stamp or not stamp[0]:
            continue                          # known, or still being copied
        path = FOLDER / name
        if stamp[0] > LIMIT:
            log(f'too big for Discord (10 MB): {name}')
            state['files'][name] = stamp
            save(state)
            continue
        try:
            h = digest(path)
            if h not in state['hashes']:
                url = url or link()
                if not url:
                    if not state.get('asked'):  # once, not every half minute
                        log('no link yet: run /library sync in Discord and leave the file in Downloads')
                        state['asked'] = True
                    break
                r = post(url, path)
                state.pop('asked', None)
                if r == 'gone':
                    log('the link was switched off: run /library sync in Discord again')
                    (HOME / 'link.txt').unlink(missing_ok=True)
                    break
                if isinstance(r, float):
                    log(f'could not send now, trying again: {name}')
                    time.sleep(min(r, 120))
                    break
                if r == 'ok':
                    state['hashes'].append(h)
                    log(f'sent: {name}')
                    time.sleep(2)
        except OSError as e:
            log(f'{name}: {e}')               # still open in another program: next time
            continue
        state['files'][name] = stamp
        save(state)
    return state, now


def main():
    one = socket.socket()                     # a second copy would send everything twice
    try:
        one.bind(('127.0.0.1', 47653))
    except OSError:
        print('already running')
        return
    (HOME / 'stop').unlink(missing_ok=True)
    link()
    state, before = load(), {}
    while not (HOME / 'stop').exists():
        try:
            state, before = step(state, before)
        except Exception as e:                # never die quietly in the background
            log(f'error: {type(e).__name__}: {e}')
        end = time.monotonic() + EVERY
        while time.monotonic() < end and not (HOME / 'stop').exists():
            time.sleep(min(1, EVERY))
    (HOME / 'stop').unlink(missing_ok=True)
    log('stopped')


def running():
    with socket.socket() as one:
        try:
            one.bind(('127.0.0.1', 47653))
            return False
        except OSError:
            return True


def background():
    if running():
        print('already running')
    else:
        quiet = Path(sys.executable).with_name('pythonw.exe')
        flags = {'creationflags': subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == 'nt' else {'start_new_session': True}
        subprocess.Popen([str(quiet if quiet.exists() else sys.executable), str(Path(__file__).resolve())], close_fds=True, cwd=str(Path.home()),
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **flags)
        time.sleep(4)
    ok = running()
    try:
        sys.stdout.reconfigure(errors='replace')
        print('\n'.join((HOME / 'log.txt').read_text(encoding='utf-8').splitlines()[-6:]))
    except (OSError, AttributeError):
        pass
    print('DONE Jarvis songs is on' if ok else 'FAILED it did not start')
    return 0 if ok else 1


def stop():
    if running():
        (HOME / 'stop').touch()
        for _ in range(20):
            time.sleep(1)
            if not running():
                break
    print('FAILED it is still running' if running() else 'DONE Jarvis songs is off')


if __name__ == '__main__':
    sys.exit(background() if '--background' in sys.argv else stop() if '--stop' in sys.argv else main())
