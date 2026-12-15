"""
Per-process sliding-window limits for the authentication routes.

In memory, like the token blacklist: limits are per worker and reset on a
restart. That is enough to stop online guessing and mass sign-ups from one
client; several workers would need a shared store.
"""
import threading
import time
from collections import defaultdict, deque

_hits: dict = defaultdict(deque)
_lock = threading.Lock()


def hit(key: str, limit: int, window_seconds: int) -> bool:
    """Records an attempt; False once `limit` attempts fall inside the window."""
    now = time.monotonic()
    with _lock:
        q = _hits[key]
        while q and now - q[0] > window_seconds:
            q.popleft()
        if len(q) >= limit:
            return False
        q.append(now)
        return True


def reset() -> None:
    with _lock:
        _hits.clear()
