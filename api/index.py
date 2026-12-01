"""Vercel Python serverless entrypoint delegating /api/* routes to server.py."""

import os
import sys
import urllib.parse
from http.server import BaseHTTPRequestHandler

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import server


class handler(BaseHTTPRequestHandler):
    """Vercel-compatible HTTP request handler for AuraLens Studio Lite API routes."""

    def end_headers(self):
        server.apply_common_headers(self)
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if not server.handle_api_get(self, path):
            self.send_error(404, "Endpoint not found")

    def do_POST(self):
        path = urllib.parse.urlparse(self.path).path
        if not server.handle_api_post(self, path):
            self.send_error(404, "Endpoint not found")
