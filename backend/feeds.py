"""LiveATC feed catalog + a streaming audio proxy that fixes browser CORS.

Browsers can't reliably play the LiveATC streams directly (Cloudflare bot
challenge on d.liveatc.net + mixed content), so the frontend points its <audio>
element at /api/audio/<feed_id> and we proxy the bytes through.

Flow: GET d.liveatc.net/<mount> with realistic browser headers -> 302 to a
load-balanced s1-<region>.liveatc.net host -> stream the MP3 bytes. The balancer
occasionally routes to a node without the mount (404), so we retry a couple times.
Only feed ids present in the catalog are proxied, so this is not an open relay.
"""
import asyncio
import json
import time
from urllib.parse import urlsplit

import httpx

from . import config

_CATALOG_PATH = config.ROOT / "frontend" / "data" / "feeds.json"

with open(_CATALOG_PATH) as _f:
    CATALOG = json.load(_f)

VALID_FEED_IDS = {
    feed["id"] for airport in CATALOG for feed in airport.get("feeds", [])
}

_BROWSER_HEADERS = {
    "User-Agent": ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                   "AppleWebKit/537.36 (KHTML, like Gecko) "
                   "Chrome/126.0.0.0 Safari/537.36"),
    "Referer": "https://www.liveatc.net/",
    "Origin": "https://www.liveatc.net",
    "Accept": "audio/mpeg,audio/*,*/*",
    "Accept-Language": "en-US,en;q=0.9",
}

_SOURCE = "http://d.liveatc.net/{id}"

# LiveATC's balancer hands out an edge node chosen by geo-IP, and a network can
# drop the node it picks (it answers s1-bos here, which is blackholed), so
# following the redirect blindly fails every time. Remember the node that
# answered for each feed, keep a pool of nodes that work, and only ask the
# balancer when none of them answer.
_BALANCER = "https://d.liveatc.net/{id}?nocache={n}"
_NODE_TTL = 6 * 3600.0
# LiveATC's Icecast edge serves the mounts directly over plain HTTP. It is
# reachable from networks that drop the s1-* CDN nodes, so it is asked for every
# feed, first, and never dropped from the pool. It hangs up on long browser UAs
# and on Referer/Origin, so a bare UA is used for it.
_ICECAST = "audio.liveatc.net"
_PLAIN_UA = "Mozilla/5.0"
_PLAIN_HOSTS = frozenset({_ICECAST})   # plain HTTP, browser hotlink headers off
_SEED_HOSTS = (_ICECAST, "s1-fmt2.liveatc.net", "s1-lhr.liveatc.net")
_GOOD_HOSTS = {h: time.time() + _NODE_TTL for h in _SEED_HOSTS}  # host -> expiry
_FEED_HOST = {}       # feed_id -> (host, expiry)
_MAX_NODES = 3

# When LiveATC's stream host is unreachable, hammering it again on every click
# (audio element retry + probe + transcript ffmpeg) only deepens the problem —
# their edge null-routes busy clients and ffmpeg reconnects every 2s. Remember
# the failure for a while and answer from that memory instead.
_FAIL_BACKOFF = 90.0
_FAILED = {}          # feed_id -> (monotonic deadline, reason)
# Short connect timeout: when LiveATC's stream host is unreachable (its CDN
# drops traffic from some networks) there is nothing to wait for, and the
# browser is sitting on a silent <audio> element meanwhile.
_CONNECT_TIMEOUT = 3.5


def _reason(last):
    """Turn a low-level failure into something a listener can act on. httpx
    timeout exceptions often stringify to nothing, so check types first."""
    if isinstance(last, httpx.TimeoutException):
        return "LiveATC's stream host is unreachable from this network"
    if isinstance(last, httpx.ConnectError):
        return "LiveATC's stream host refused the connection from this network"
    text = "" if last is None else str(last)
    low = text.lower()
    if "no reachable node" in low:
        return "LiveATC's audio servers are unreachable from this network"
    if not text or "timed out" in low or "connect" in low or "no response" in low:
        return "LiveATC's stream host is unreachable from this network"
    if "404" in text:
        return "this feed is offline on LiveATC right now"
    if low.startswith("status "):
        return "LiveATC's stream host returned %s" % text.split(" ", 1)[1]
    return text


def catalog():
    return CATALOG


def _cooling(feed_id):
    """Return the cached failure reason while this feed is backing off."""
    hit = _FAILED.get(feed_id)
    if not hit:
        return None
    until, reason = hit
    if time.monotonic() >= until:
        _FAILED.pop(feed_id, None)
        return None
    return reason


def blocked_reason(feed_id):
    """Reason string if this feed is known-unreachable right now, else None.
    Callers (e.g. the transcriber) use it to avoid opening a second upstream
    connection to the same dead host."""
    return _cooling(feed_id)


def _remember(feed_id, host):
    exp = time.time() + _NODE_TTL
    _GOOD_HOSTS[host] = exp
    _FEED_HOST[feed_id] = (host, exp)


def _forget(host):
    if host in _PLAIN_HOSTS:
        return          # the Icecast edge is our fallback; keep asking it
    _GOOD_HOSTS.pop(host, None)
    for fid, (h, _exp) in list(_FEED_HOST.items()):
        if h == host:
            _FEED_HOST.pop(fid, None)


def _url(host, feed_id):
    scheme = "http" if host in _PLAIN_HOSTS else "https"
    return "%s://%s/%s" % (scheme, host, feed_id)


def _known_hosts(feed_id):
    """Hosts worth trying for this feed: its own node first, then the Icecast
    edge, then any other node that has worked recently."""
    now = time.time()
    out = []
    hit = _FEED_HOST.get(feed_id)
    if hit and hit[1] > now:
        out.append(hit[0])
    if _ICECAST not in out:
        out.append(_ICECAST)
    for host, exp in sorted(_GOOD_HOSTS.items(), key=lambda kv: -kv[1]):
        if exp > now and host not in out:
            out.append(host)
    return out


def _client(read_timeout, host=""):
    headers = dict(_BROWSER_HEADERS)
    if host in _PLAIN_HOSTS:
        # This edge drops the connection for the full Chrome UA (and for any
        # Referer/Origin) that the Cloudflare front wants; a bare UA streams.
        headers = {"User-Agent": _PLAIN_UA, "Accept": "audio/mpeg,*/*"}
    return httpx.AsyncClient(
        timeout=httpx.Timeout(_CONNECT_TIMEOUT, read=read_timeout),
        follow_redirects=False,
        headers=headers,
    )


async def _try_host(host, feed_id, read_timeout):
    """GET one node's stream. Returns (resp, client, status, host) and closes
    the client unless a live stream is handed back."""
    client = _client(read_timeout, host)
    keep = False
    code = 0
    try:
        resp = await client.send(
            client.build_request("GET", _url(host, feed_id)),
            stream=True)
        if resp.status_code == 200:
            keep = True
            return resp, client, 200, host
        code = resp.status_code
        await resp.aclose()
    except Exception:  # noqa: BLE001 - this node is not usable, drop it
        _forget(host)
    finally:
        if not keep:
            await client.aclose()
    return None, None, code, host


async def _race_hosts(hosts, feed_id, read_timeout, budget=6.0):
    """Race the known nodes and keep whichever answers first.

    Trying them one after another meant one hung edge cost the listener the
    whole connect timeout before the working node was even asked — several
    silent seconds every time audio started. Racing starts playback as soon as
    any node responds, and the losers are cancelled (and their sockets closed).
    """
    if not hosts:
        return None, None, 0, None
    loop = asyncio.get_running_loop()
    tasks = {asyncio.create_task(_try_host(h, feed_id, read_timeout)): h for h in hosts}
    pending = set(tasks)
    deadline = loop.time() + budget
    best = 0
    try:
        while pending:
            left = deadline - loop.time()
            if left <= 0:
                break
            done, pending = await asyncio.wait(
                pending, timeout=left, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                resp, client, code, host = t.result()
                if resp is not None:
                    for p in pending:
                        p.cancel()
                    await asyncio.gather(*pending, return_exceptions=True)
                    return resp, client, 200, host
                best = code or best
    finally:
        for p in pending:
            p.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
    return None, None, best, None


async def _open(feed_id, read_timeout=30.0):
    """Open the stream on the first node that answers.

    Returns (resp, client, status). On failure resp/client are None and status
    is the last HTTP code seen (404 means the mount is offline, 0 means no node
    was reachable at all). Known-good nodes are tried before the balancer,
    which is asked repeatedly because each call may return a different host."""
    last_code = 0
    resp, client, code, host = await _race_hosts(_known_hosts(feed_id), feed_id, read_timeout)
    if resp is not None:
        _remember(feed_id, host)
        return resp, client, 200
    if code in (404, 410):
        # A reachable node says the mount doesn't exist; every edge carries the
        # same mounts, so asking the balancer again would only add ten seconds
        # of "connecting…" before the same answer.
        return None, None, code
    if code:
        last_code = code

    for _ in range(_MAX_NODES):
        client = _client(read_timeout)
        try:
            hop = await client.get(_BALANCER.format(id=feed_id, n=int(time.time() * 1000)))
            loc = hop.headers.get("location") or ""
            if not loc:
                await client.aclose()
                continue
            parts = urlsplit(loc)
            host = parts.hostname or ""
            path = parts.path + (("?" + parts.query) if parts.query else "")
            if not host:
                await client.aclose()
                continue
            resp = await client.send(
                client.build_request("GET", "https://%s%s" % (host, path)),
                stream=True)
            if resp.status_code == 200:
                _remember(feed_id, host)
                return resp, client, 200
            last_code = resp.status_code
            await resp.aclose()
        except Exception:  # noqa: BLE001 - try the balancer again for a new node
            pass
        await client.aclose()
    return None, None, last_code


async def stream(feed_id):
    """Async generator yielding audio bytes. Raises RuntimeError if the feed
    can't be reached (offline or no reachable node)."""
    cold = _cooling(feed_id)
    if cold:
        raise RuntimeError("Feed '%s' unavailable: %s" % (feed_id, cold))

    resp, client, code = await _open(feed_id)
    if resp is None:
        reason = _reason("status %s" % code) if code in (404, 410) \
            else _reason("no reachable node")
        _FAILED[feed_id] = (time.monotonic() + _FAIL_BACKOFF, reason)
        raise RuntimeError("Feed '%s' unavailable: %s" % (feed_id, reason))

    async def _gen(resp=resp, client=client):
        try:
            # Raw network chunks, not aiter_bytes(8192): that one buffers until
            # 8 KB have arrived, and these mounts only run at a few kB/s — the
            # listener sat in silence for ten seconds before audio began.
            async for chunk in resp.aiter_raw():
                yield chunk
        finally:
            await resp.aclose()
            await client.aclose()

    return _gen()


async def probe(feed_id):
    """Quick reachability check for one feed: no streaming, just a verdict the
    player can show instead of a silent 'buffering…'."""
    cold = _cooling(feed_id)
    if cold:
        return {"ok": False, "reason": cold, "cached": True}
    resp, client, code = await _open(feed_id, read_timeout=8.0)
    if resp is None:
        reason = _reason("status %s" % code) if code in (404, 410) \
            else _reason("no reachable node")
        _FAILED[feed_id] = (time.monotonic() + _FAIL_BACKOFF, reason)
        return {"ok": False, "reason": reason}
    await resp.aclose()
    await client.aclose()
    _FAILED.pop(feed_id, None)
    return {"ok": True, "reason": None}
