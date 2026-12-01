"""Vercel Python serverless entrypoint delegating /api/* routes to server.py."""

import os
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import server


def _resolve_api_path(request_handler, method: str) -> str:
    """Resolve the logical /api/* route even when Vercel rewrites self.path to /api/index.py."""
    parsed = urllib.parse.urlparse(request_handler.path)
    qs = urllib.parse.parse_qs(parsed.query)
    if qs.get('route'):
        return '/api/' + qs['route'][0].strip('/')

    if parsed.path in ('/api/index', '/api/index.py'):
        for header_name in ('x-vercel-original-url', 'x-forwarded-uri', 'x-invoke-path'):
            raw_val = request_handler.headers.get(header_name)
            if raw_val:
                hdr_path = urllib.parse.urlparse(raw_val).path
                if hdr_path.startswith('/api/') and hdr_path not in ('/api/index', '/api/index.py'):
                    return hdr_path
        if method == 'GET':
            return '/api/health'

    return parsed.path


class handler(BaseHTTPRequestHandler):
    """Vercel-compatible HTTP request handler for AuraLens Studio Lite API routes."""

    def end_headers(self):
        server.apply_common_headers(self)
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        path = _resolve_api_path(self, 'GET')
        if not server.handle_api_get(self, path):
            self.send_error(404, "Endpoint not found")

    def do_POST(self):
        path = _resolve_api_path(self, 'POST')
        if not server.handle_api_post(self, path):
            self.send_error(404, "Endpoint not found")
