"""Serve the Leaflet map and run Bellus YOLOE on request."""

import argparse
import json
import subprocess
import sys
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from urllib.parse import urlsplit


HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent
WEIGHTS = HERE / 'models' / 'yoloe-26s-seg.pt'
API_PATH = '/api/detections'
PUBLIC_FILES = {
    '/index.html',
    '/index-tif.html',
    '/style.css',
    '/js/common.js',
    '/js/detection.js',
    '/js/detection-worker.js',
    '/js/spectral.js',
    '/data/bellus-browser.json',
    '/data/bellus-detection-input.png',
    '/data/bellus-yoloe26s.onnx',
    '/data/bellus-road-orthophoto.png',
    '/data/bellus-road-orthophoto.tif',
    '/data/detections.geojson',
}


def run_detection():
    with TemporaryDirectory(prefix='bellus-yoloe-') as output:
        subprocess.run(
            [sys.executable, str(HERE / 'bellus_detection.py'),
             '--model', str(WEIGHTS), '--output', output, '--no-publish'],
            cwd=HERE, check=True, timeout=300,
        )
        result, = Path(output).glob('*/detections.geojson')
        return result.read_bytes()


class MapHandler(SimpleHTTPRequestHandler):
    detection_lock = Lock()

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PROJECT), **kwargs)

    def send_head(self):
        path = urlsplit(self.path).path
        if path == '/':
            self.path = '/index.html'
        elif path not in PUBLIC_FILES:
            self.send_error(HTTPStatus.NOT_FOUND)
            return None
        return super().send_head()

    def send_json(self, status, body, content_type='application/json'):
        self.send_response(status)
        self.send_header('Content-Type', f'{content_type}; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_detection_error(self, status, message):
        body = json.dumps({'error': message}, ensure_ascii=False).encode('utf-8')
        self.send_json(status, body)

    def do_POST(self):
        if urlsplit(self.path).path != API_PATH:
            self.send_error(HTTPStatus.NOT_FOUND)
            return
        if self.headers.get_content_type() != 'application/json':
            self.send_detection_error(HTTPStatus.UNSUPPORTED_MEDIA_TYPE, 'Yêu cầu phải dùng application/json.')
            return
        if not WEIGHTS.is_file():
            self.send_detection_error(HTTPStatus.SERVICE_UNAVAILABLE, 'Thiếu trọng số YOLOE trong detection/models/.')
            return
        if not self.detection_lock.acquire(blocking=False):
            self.send_detection_error(HTTPStatus.CONFLICT, 'YOLOE đang xử lý một lượt khác. Hãy thử lại sau.')
            return
        try:
            result = run_detection()
        except subprocess.TimeoutExpired:
            self.send_detection_error(HTTPStatus.GATEWAY_TIMEOUT, 'YOLOE chạy quá 5 phút. Hãy thử lại.')
        except (subprocess.CalledProcessError, ValueError, OSError) as exc:
            self.log_error('YOLOE: %s', exc)
            self.send_detection_error(HTTPStatus.INTERNAL_SERVER_ERROR, 'YOLOE chạy thất bại. Xem lỗi trong terminal của máy chủ.')
        else:
            self.send_json(HTTPStatus.OK, result, 'application/geo+json')
        finally:
            self.detection_lock.release()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bind', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=5500)
    args = parser.parse_args()
    with ThreadingHTTPServer((args.bind, args.port), MapHandler) as server:
        print(f'Leaflet + YOLOE: http://{args.bind}:{server.server_port}', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
