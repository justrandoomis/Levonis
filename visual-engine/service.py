"""Authenticated, private CPU-only ASGI service. Launch a single process."""
import asyncio
import base64
from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import json
import os
import re
import threading
import time

import uvicorn

from vision import (PROCESSING, SETTINGS, LEGACY_SETTINGS, QUERY_LIMIT, SOURCE_LIMIT, BadImage, encode,
                    extract, unpack)
from matcher import Catalog

VERSION = re.compile(r"[A-Za-z0-9_-]{1,80}")
IDENT = re.compile(r"[a-f0-9]{64}")
BATCH_LIMIT = 8 * 1024**2
MAX_ENTRIES = int(os.getenv("VISUAL_MAX_ENTRIES", "8192"))
PARALLEL = int(os.getenv("VISUAL_CONCURRENCY", "2"))
PER_MINUTE = int(os.getenv("VISUAL_RPM", "180"))
DEADLINE = float(os.getenv("VISUAL_TIMEOUT", "6"))
BUILD_DEADLINE = float(os.getenv("VISUAL_BUILD_TIMEOUT", "60"))


class Conflict(Exception):
    pass


class IndexStore:
    def __init__(self):
        self.published = OrderedDict()
        self.stage = None
        self.writer = threading.Lock()

    def ready(self):
        return dict(ready=True, processing=PROCESSING, settings=SETTINGS,
                    compatible=[dict(processing="cv1", settings=LEGACY_SETTINGS)],
                    versions=[dict(version=v, count=len(c.ids)) for v, c in self.published.items()])

    def search(self, version, body):
        catalog = self.published.get(version)
        if catalog is None:
            raise Conflict()
        return catalog.search_image(body)

    def load(self, version, body, expires):
        try:
            obj = json.loads(body)
            if not isinstance(obj, dict):
                raise ValueError()
            total, reset, final, entries = (obj.get(k) for k in ("total", "reset", "final", "entries"))
            base = obj.get("base")
            if (type(total) is not int or not 1 <= total <= MAX_ENTRIES or
                    type(reset) is not bool or type(final) is not bool or
                    not isinstance(entries, list) or len(entries) > 512 or
                    (base is not None and (not isinstance(base, str) or not VERSION.fullmatch(base)))):
                raise ValueError()
            with self.writer:
                snapshot = self.published
                current = snapshot.get(version)
                incoming = {}
                for entry in entries:
                    if not isinstance(entry, dict) or not isinstance(entry.get("id"), str):
                        raise ValueError()
                    key = entry["id"]
                    if not IDENT.fullmatch(key):
                        raise ValueError()
                    if "data" in entry:
                        if not isinstance(entry["data"], str) or len(entry["data"]) > 175000:
                            raise ValueError()
                        incoming[key] = unpack(base64.b64decode(entry["data"], validate=True), key)
                    elif base and current and key in current.by_id:
                        incoming[key] = current.by_id[key]
                    elif base in snapshot and key in snapshot[base].by_id:
                        incoming[key] = snapshot[base].by_id[key]
                    else:
                        raise Conflict()
                if current:
                    if total != len(current.ids) or not incoming.keys() <= current.by_id.keys():
                        raise Conflict()
                    return dict(version=version, count=total, ready=True)
                if self.stage and self.stage[0] == version:
                    if self.stage[1] != total:
                        raise Conflict()
                    incoming = self.stage[2] | incoming
                elif not reset:
                    raise Conflict()
                if len(incoming) > total or (final and len(incoming) != total):
                    raise Conflict()
                if final:
                    candidate = Catalog(incoming)
                    updated = snapshot.copy()
                    updated[version] = candidate
                    while len(updated) > 2:
                        updated.popitem(last=False)
                if time.monotonic() >= expires:
                    raise TimeoutError()
                if final:
                    self.published = updated
                    self.stage = None
                else:
                    self.stage = (version, total, incoming)
                return dict(version=version, count=len(incoming), ready=final)
        except (RecursionError, UnicodeError):
            raise ValueError() from None


def make_blob(body):
    return encode(extract(body, SOURCE_LIMIT), hashlib.sha256(body).digest())


async def read(receive, limit):
    data = bytearray()
    while True:
        event = await receive()
        if event["type"] != "http.request":
            raise ConnectionError()
        if len(data) + len(event["body"]) > limit:
            raise OverflowError()
        data.extend(event["body"])
        if not event.get("more_body"):
            return bytes(data)


async def reply(send, code, value=None, elapsed=None):
    if isinstance(value, bytes):
        payload, content_type = value, b"application/octet-stream"
    else:
        payload = json.dumps(value or {"error": code}, separators=(",", ":"), allow_nan=False).encode()
        content_type = b"application/json"
    headers = [(b"cache-control", b"no-store"), (b"content-type", content_type),
               (b"content-length", str(len(payload)).encode())]
    if elapsed is not None:
        headers.append((b"server-timing", f"cpu;dur={elapsed:.2f}".encode()))
    await send(dict(type="http.response.start", status=code, headers=headers))
    await send(dict(type="http.response.body", body=payload))


class App:
    def __init__(self, token):
        if len(token) < 32 or not token.isascii() or not token.isprintable() or token.strip() != token:
            raise ValueError("VISUAL_TOKEN must contain at least 32 printable ASCII characters")
        self.auth = b"Bearer " + token.encode()
        self.store = IndexStore()
        self.pool = ThreadPoolExecutor(PARALLEL)
        self.active = 0
        self.arrivals = deque()

    def release(self, job=None):
        self.active -= 1
        if job is not None and not job.cancelled():
            # Consume late exceptions even after an HTTP deadline or disconnect.
            job.exception()

    async def __call__(self, scope, receive, send):
        headers = dict(scope["headers"])
        if not hmac.compare_digest(headers.get(b"authorization", b""), self.auth):
            return await reply(send, 401)
        path = scope["path"].split("/")
        if scope["method"] == "GET" and scope["path"] == "/ready":
            return await reply(send, 200, self.store.ready())
        if scope["method"] != "POST":
            return await reply(send, 405)
        build = False
        if scope["path"] == "/v1/features":
            limit, function, args = SOURCE_LIMIT, make_blob, ()
        elif len(path) == 4 and path[1] == "v1" and VERSION.fullmatch(path[3]):
            if path[2] == "index":
                build = True
                limit, function, args = BATCH_LIMIT, self.store.load, (path[3],)
            elif path[2] == "search":
                limit, function, args = QUERY_LIMIT, self.store.search, (path[3],)
            else:
                return await reply(send, 404)
        else:
            return await reply(send, 404)
        if b"content-encoding" in headers:
            return await reply(send, 415)
        now = time.monotonic()
        while self.arrivals and self.arrivals[0] < now - 60:
            self.arrivals.popleft()
        if self.active >= PARALLEL or len(self.arrivals) >= PER_MINUTE:
            return await reply(send, 429)
        self.arrivals.append(now)
        self.active += 1
        job = None
        try:
            async with asyncio.timeout(DEADLINE):
                if int(headers.get(b"content-length", b"0")) > limit:
                    raise OverflowError()
                body = await read(receive, limit)
            timeout = BUILD_DEADLINE if build else DEADLINE
            start = time.monotonic()
            params = (*args, body, start+timeout) if build else (*args, body)
            job = asyncio.get_running_loop().run_in_executor(self.pool, function, *params)
            # Keep the slot reserved if the client times out inside a native codec.
            job.add_done_callback(self.release)
            result = await asyncio.wait_for(asyncio.shield(job), timeout)
            return await reply(send, 200, result, (time.monotonic()-start)*1000)
        except BadImage:
            code = 422
        except OverflowError:
            code = 413
        except ValueError:
            code = 400
        except Conflict:
            code = 409
        except TimeoutError:
            code = 504
        except ConnectionError:
            return
        except Exception:
            code = 500
        finally:
            if job is None:
                self.release()
        await reply(send, code)


if __name__ == "__main__":
    application = App(os.getenv("VISUAL_TOKEN", ""))
    uvicorn.run(application, host=os.getenv("VISUAL_HOST", "127.0.0.1"),
                port=int(os.getenv("VISUAL_PORT", "8099")), workers=1,
                access_log=False, log_level="critical", ws="none", lifespan="off",
                proxy_headers=False, timeout_keep_alive=3, limit_concurrency=32)
