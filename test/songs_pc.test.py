import hashlib, http.server, importlib.util, json, os, sys, tempfile, threading, unittest
from pathlib import Path
T = Path(tempfile.mkdtemp()); (T / 'dl').mkdir()
os.environ.update(JARVIS_SONGS=str(T / 'Picks'), JARVIS_SONGS_HOME=str(T / 'home'), JARVIS_DOWNLOADS=str(T / 'dl'))
spec = importlib.util.spec_from_file_location('js', Path(__file__).parent.parent / 'deploy/pc/jarvis_songs.py'); js = importlib.util.module_from_spec(spec); spec.loader.exec_module(js)
js.time.sleep = lambda s: None
HOOK = 'https://discord.com/api/webhooks/1/abc-DEF_1'

class Songs(unittest.TestCase):
    def test_all(self):
        sent = []; answer = ['ok']; post = lambda u, p: (sent.append(p.name), answer[0])[1]
        st, seen = js.step(None, {}, post); self.assertIsNone(st)                       # no folder: nothing is decided
        js.FOLDER.mkdir(); (js.FOLDER / '1. Okay.mp3').write_bytes(b'one'); (js.FOLDER / 'a.part').write_bytes(b'x')
        st, seen = js.step(None, {}, post); self.assertEqual((sent, len(st['files'])), ([], 1))
        (js.FOLDER / 'جديد 一.mp3').write_bytes(b'two'); st, seen = js.step(st, seen, post); self.assertEqual(sent, [])   # may still be copying
        st, seen = js.step(st, seen, post); self.assertEqual(sent, [])                   # no link yet: kept for later
        (T / 'dl' / 'jarvis-songs-link (1).txt').write_text(HOOK + '\n'); st, seen = js.step(st, seen, post); self.assertEqual(sent, ['جديد 一.mp3'])
        self.assertEqual(list((T / 'dl').iterdir()), [])
        st, seen = js.step(js.load(), seen, post); self.assertEqual(len(sent), 1)        # after a restart: not again
        (js.FOLDER / 'renamed.mp3').write_bytes(b'two')
        for _ in range(2): st, seen = js.step(st, seen, post)
        self.assertEqual(len(sent), 1)                                                   # the same song under another name
        (js.FOLDER / 'big.mp3').write_bytes(b'0' * (js.LIMIT + 1)); (js.FOLDER / 'c.mp3').write_bytes(b'c'); answer[0] = 5.0
        for _ in range(3): st, seen = js.step(st, seen, post)
        self.assertEqual(set(sent[1:]), {'c.mp3'}); self.assertNotIn('c.mp3', st['files'])
        answer[0] = 'gone'; js.step(st, seen, post); self.assertIsNone(js.link())
        self.assertNotIn('abc-DEF', (T / 'home' / 'log.txt').read_text(encoding='utf-8'))
    def test_send(self):
        got = {}; codes = [200, 429, 404, 413, 500]
        class H(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                got.update(body=self.rfile.read(int(self.headers['Content-Length'])), path=self.path); b = b'{"retry_after": 7}'
                self.send_response(codes.pop(0)); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)
            def log_message(self, *a): pass
        s = http.server.HTTPServer(('127.0.0.1', 0), H); threading.Thread(target=s.serve_forever, daemon=True).start()
        f = T / 'Bëttr "0ff".mp3'; f.write_bytes(b'\x00\r\nsound'); u = f'http://127.0.0.1:{s.server_port}/x'
        self.assertEqual([js.send(u, f) for _ in range(5)], ['ok', 7.0, 'gone', 'no', 60.0]); self.assertEqual(js.send('http://127.0.0.1:1/x', f), 60.0)
        self.assertIn(b'\x00\r\nsound\r\n--', got['body']); self.assertIn('Bëttr'.encode(), got['body']); self.assertIn(b'filename="B_ttr _0ff_.mp3"', got['body']); s.shutdown()
        os.environ.pop('x', None)
unittest.main()
