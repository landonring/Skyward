"""LiveATC feed catalog + a streaming audio proxy that fixes browser CORS.

Browsers can't reliably play the LiveATC streams directly (Cloudflare bot
challenge on d.liveatc.net + mixed content), so the frontend points its <audio>
element at /api/audio/<feed_id> and we proxy the bytes through.

Flow: GET d.liveatc.net/<mount> with realistic browser headers -> 302 to a
load-balanced s1-<region>.liveatc.net host -> stream the MP3 bytes. The balancer
occasionally routes to a node without the mount (404), so we retry a couple times.
Only feed ids present in the catalog are proxied, so this is not an open relay.
"""
import json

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
_MAX_ATTEMPTS = 3


def catalog():
    return CATALOG


async def stream(feed_id):
    """Async generator yielding audio bytes. Raises RuntimeError if the feed
    can't be reached (offline or all balancer nodes 404)."""
    url = _SOURCE.format(id=feed_id)
    last = None
    for _ in range(_MAX_ATTEMPTS):
        client = httpx.AsyncClient(
            timeout=httpx.Timeout(12.0, read=None),
            follow_redirects=True,
            headers=_BROWSER_HEADERS,
        )
        try:
            req = client.build_request("GET", url)
            resp = await client.send(req, stream=True)
            if resp.status_code != 200:
                last = "status %s" % resp.status_code
                await resp.aclose()
                await client.aclose()
                continue

            async def _gen(resp=resp, client=client):
                try:
                    async for chunk in resp.aiter_bytes(chunk_size=8192):
                        yield chunk
                finally:
                    await resp.aclose()
                    await client.aclose()

            return _gen()
        except Exception as e:  # noqa: BLE001
            last = str(e)
            await client.aclose()
            continue
    raise RuntimeError(
        "Feed '%s' unavailable (%s). It may be offline right now." % (feed_id, last)
    )
