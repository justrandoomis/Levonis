"""Loopback HTTP tests. Uses a fresh ephemeral port and random bearer token."""
import base64
from hashlib import sha256
import http.client
import json
import secrets
import socket
import threading
import time
import unittest
from unittest.mock import patch

from service import App, QUERY_LIMIT, uvicorn
from test_engine import pattern, convert


class Loopback(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.auth = "Bearer " + secrets.token_urlsafe(36)
        cls.app = App(cls.auth[7:])
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        cls.port = sock.getsockname()[1]
        config = uvicorn.Config(cls.app, log_level="critical", ws="none", lifespan="off",
                                access_log=False, proxy_headers=False)
        cls.server = uvicorn.Server(config)
        cls.thread = threading.Thread(target=cls.server.run, kwargs={"sockets": [sock]}, daemon=True)
        cls.thread.start()
        for _ in range(100):
            if cls.server.started:
                return
            time.sleep(.05)
        raise RuntimeError("loopback server did not start")

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True
        cls.thread.join(timeout=10)
        cls.app.pool.shutdown()

    def request(self, method, path, expected, data=b"", auth=None, **headers):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            headers["Authorization"] = self.auth if auth is None else auth
            conn.request(method, path, body=data, headers=headers)
            response = conn.getresponse()
            payload = response.read()
            self.assertEqual(response.status, expected)
            self.assertEqual(response.getheader("cache-control"), "no-store")
            if response.getheader("content-type") == "application/json":
                return json.loads(payload)
            return payload
        finally:
            conn.close()

    def test_access_checks(self):
        with self.assertRaises(ValueError):
            App("")
        self.request("GET", "/ready", 401, auth="Bearer wrong")
        self.request("GET", "/v1/search/demo", 405)
        self.request("POST", "/v1/features", 401, auth="")
        self.request("POST", "/v1/index/../", 404)
        self.request("POST", "/v1/search/cold", 409)
        self.request("POST", "/v1/features", 422, b"<svg/>")
        self.request("POST", "/v1/features", 422, b"https://invalid.local/")
        self.request("POST", "/v1/features", 415, b"anything", **{"Content-Encoding": "gzip"})
        self.request("POST", "/v1/index/oops", 400, b'{"entries": []}')
        self.request("POST", "/v1/search/demo", 413, **{"Content-Length": str(QUERY_LIMIT+1)})
        with patch("service.PER_MINUTE", 0):
            self.request("POST", "/v1/features", 429)

    def test_bound_concurrency_and_deadline(self):
        started, release = threading.Event(), threading.Event()

        def slow(body):
            started.set()
            release.wait(2)
            return b""

        with patch("service.PARALLEL", 1), patch("service.DEADLINE", .15), patch("service.make_blob", slow):
            try:
                self.request("POST", "/v1/features", 504, b"input")
                self.assertTrue(started.is_set())
                self.request("POST", "/v1/features", 429, b"input")
                self.request("GET", "/ready", 200)
            finally:
                release.set()
        for _ in range(100):
            if not self.app.active:
                break
            time.sleep(.01)
        self.assertEqual(self.app.active, 0)

    def test_end_to_end(self):
        body = convert(pattern())
        ident = sha256(body).hexdigest()
        blob = self.request("POST", "/v1/features", 200, body)
        data = base64.b64encode(blob).decode()
        batch = dict(total=1, entries=[dict(data=data, id=ident)], reset=True, final=True)
        self.request("POST", "/v1/index/demo", 200, json.dumps(batch).encode())
        ready = self.request("GET", "/ready", 200)
        self.assertEqual(ready["versions"], [{"version": "demo", "count": 1}])
        query = convert(pattern().resize((250, 245)), "JPEG", quality=70)
        result = self.request("POST", "/v1/search/demo", 200, query)
        item = result["candidates"][0]
        self.assertEqual(set(item), {"id", "score", "evidence"})
        self.assertEqual(item["id"], ident)
        self.assertGreater(item["evidence"]["inliers"], 5)
        self.assertEqual(self.app.store.ready(), ready)
        self.assertEqual(set(self.app.store.published["demo"].by_id), {ident})
