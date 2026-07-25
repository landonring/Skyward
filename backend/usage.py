"""Lightweight, in-memory usage tracking for the admin center.

Approximate by design: "active users" is a proxy based on distinct client IPs
seen in the last few minutes, not verified unique-visitor tracking (no
accounts, no analytics SDK — matches the project's privacy-first stance).
Everything resets on server restart; nothing is persisted to disk.
"""
import time

_START = time.time()
_last_seen = {}      # client_key -> last-seen unix ts
_total_requests = 0
_active_listeners = 0     # concurrent ATC transcript SSE streams

ACTIVE_WINDOW_SEC = 300   # a client counts as "active" if seen in the last 5 min


def touch(client_key):
    global _total_requests
    _total_requests += 1
    if client_key:
        _last_seen[client_key] = time.time()
        _gc()


def _gc():
    # Bound memory: drop entries far outside the active window.
    if len(_last_seen) < 5000:
        return
    cutoff = time.time() - ACTIVE_WINDOW_SEC * 4
    for k in [k for k, t in _last_seen.items() if t < cutoff]:
        del _last_seen[k]


def active_now():
    cutoff = time.time() - ACTIVE_WINDOW_SEC
    return sum(1 for t in _last_seen.values() if t >= cutoff)


def listener_start():
    global _active_listeners
    _active_listeners += 1


def listener_stop():
    global _active_listeners
    _active_listeners = max(0, _active_listeners - 1)


def stats():
    return {
        "active_now": active_now(),
        "active_listeners": _active_listeners,
        "total_requests": _total_requests,
        "uptime_seconds": int(time.time() - _START),
        "known_clients": len(_last_seen),
    }
