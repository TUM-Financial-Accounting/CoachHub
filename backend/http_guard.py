"""
Checks that must run before FastAPI reads a request body.

- Size: a request larger than the limit is refused while it streams in, so an
  unauthenticated client cannot fill memory or temp disk before the 401.
- Cross-site writes: a state-changing request that is authenticated by the
  cookie alone (the frontend always sends a Bearer header) must come from one
  of our own origins. Browsers send Origin on every cross-site POST/PUT/DELETE.
- Headers: nosniff, no framing, no referrer; uploads are served sandboxed.
"""
import json
from typing import Iterable

from fastapi import HTTPException

MB = 1024 * 1024
UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


class BodyTooLarge(HTTPException):
    # An HTTPException, so FastAPI re-raises it from body parsing instead of turning it into a 400.
    def __init__(self):
        super().__init__(status_code=413, detail="Request body too large")


def _header_map(scope) -> dict:
    return {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}


async def _reply(send, status: int, detail: str, headers: Iterable = ()) -> None:
    body = json.dumps({"detail": detail}).encode("utf-8")
    await send({
        "type": "http.response.start",
        "status": status,
        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()), *headers],
    })
    await send({"type": "http.response.body", "body": body})


class RequestGuard:
    def __init__(self, app, *, allowed_origins: list, frontend_origins: list, body_limit: int, upload_limit: int, upload_prefix: str):
        self.app = app
        self.allowed_origins = {o.rstrip("/") for o in allowed_origins}
        self.frame_ancestors = " ".join(sorted({o.rstrip("/") for o in frontend_origins}))
        self.body_limit = body_limit
        self.upload_limit = upload_limit
        self.upload_prefix = upload_prefix

    def _security_headers(self, path: str) -> list:
        headers = [
            (b"x-content-type-options", b"nosniff"),
            (b"referrer-policy", b"no-referrer"),
        ]
        if path.startswith(self.upload_prefix):
            # The app shows uploaded PDFs in its own iframes; nothing else may frame them, and nothing in them runs.
            csp = f"sandbox allow-same-origin; default-src 'none'; img-src 'self'; media-src 'self'; frame-ancestors {self.frame_ancestors}"
            headers.append((b"content-security-policy", csp.encode("latin-1")))
        elif not path.startswith(("/docs", "/redoc")):
            headers += [
                (b"x-frame-options", b"DENY"),
                (b"content-security-policy", b"default-src 'none'; frame-ancestors 'none'"),
            ]
        return headers

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        method = scope["method"]
        path = scope["path"]
        headers = _header_map(scope)
        extra = self._security_headers(path)

        if method in UNSAFE and "access_token=" in headers.get("cookie", "") and not headers.get("authorization", "").startswith("Bearer "):
            origin = (headers.get("origin") or "").rstrip("/")
            if origin and origin not in self.allowed_origins:
                await _reply(send, 403, "Cross-site request refused", extra)
                return

        limit = self.upload_limit if path == "/upload" else self.body_limit
        length = headers.get("content-length", "")
        if length.isdigit() and int(length) > limit:
            await _reply(send, 413, "Request body too large", extra)
            return

        received = 0
        started = False

        async def limited_receive():
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise BodyTooLarge()
            return message

        async def send_with_headers(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
                present = {k.lower() for k, _ in message.get("headers", [])}
                message = {**message, "headers": [*message.get("headers", []), *[h for h in extra if h[0] not in present]]}
            await send(message)

        try:
            await self.app(scope, limited_receive, send_with_headers)
        except BodyTooLarge:
            if started:
                raise
            await _reply(send, 413, "Request body too large", extra)
