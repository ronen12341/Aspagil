# GET /api/mockup?src=<https image url>  -> PNG mockup of an Aspagil 9oz cup (same as cup-wrap-print mockup.py, true colours)
import os, sys, urllib.request, urllib.parse
from http.server import BaseHTTPRequestHandler
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import _mockup_render as R
MAPS = os.path.join(HERE, '_mockup_maps.npz')
MAX = 15 * 1024 * 1024

class handler(BaseHTTPRequestHandler):
    def _err(self, code, msg):
        self.send_response(code); self.send_header('Content-Type', 'text/plain; charset=utf-8'); self.end_headers()
        self.wfile.write(msg.encode())

    def do_GET(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        src = (q.get('src') or [''])[0]
        p = urllib.parse.urlparse(src)
        if p.scheme != 'https' or not p.netloc:
            return self._err(400, 'src must be an https URL')
        try:
            req = urllib.request.Request(src, headers={'User-Agent': 'aspagil-mockup/1.0'})
            with urllib.request.urlopen(req, timeout=15) as r:
                data = r.read(MAX + 1)
            if len(data) > MAX:
                return self._err(413, 'image too large')
            png = R.make(data, MAPS)
        except Exception as e:
            return self._err(422, 'could not build mockup: %s' % type(e).__name__)
        self.send_response(200)
        self.send_header('Content-Type', 'image/png')
        self.send_header('Content-Length', str(len(png)))
        self.send_header('Cache-Control', 'public, max-age=86400')
        self.end_headers()
        self.wfile.write(png)
