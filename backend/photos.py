"""Aircraft photos.

Two sources, both free and key-less, in order of quality:

1. Planespotters.net public photo API — a photo of the *exact airframe*
   (looked up by ICAO24 hex, falling back to registration). Free for
   non-commercial use; the response carries the photographer and a link back,
   which the UI must show.
2. Wikimedia Commons — a photo of the *aircraft type* when the airframe has no
   photo, with author and licence taken from the file metadata.

Everything is best-effort: any failure returns None and the UI falls back to
its silhouette. Results (including misses) are cached in memory with a TTL.
"""
import re
import time
import asyncio
import urllib.parse

import httpx

# Planespotters requires a User-Agent that carries a contact URL, and the
# Commons API asks for an identifying agent too. This is the project's own
# public site, i.e. a real way to reach the owner about the traffic.
_UA = "Skyward/1.0 (+https://skyward.landonringeisen.workers.dev)"

_TTL = 3 * 86400         # 72h — photos of an airframe rarely change
_MISS_TTL = 6 * 3600     # retry a miss sooner than a hit
_MAX_CACHE = 4000

_cache = {}              # cache key -> (photo dict | None, ts)

_HEX_RE = re.compile(r"^[0-9a-f]{6}$")


def _remember(key, value):
    _cache[key] = (value, time.time())
    if len(_cache) > _MAX_CACHE:
        cutoff = time.time() - _TTL
        for k, (_, ts) in list(_cache.items()):
            if ts < cutoff:
                del _cache[k]
        if len(_cache) > _MAX_CACHE:
            for k, _ in sorted(_cache.items(), key=lambda kv: kv[1][1])[:_MAX_CACHE // 4]:
                del _cache[k]


def _cached(key):
    hit = _cache.get(key)
    if not hit:
        return False, None
    value, ts = hit
    age = time.time() - ts
    if age < (_TTL if value else _MISS_TTL):
        return True, value
    return False, None


async def _get_json(url, params=None):
    try:
        async with httpx.AsyncClient(
            timeout=10.0,
            follow_redirects=True,
            headers={
                "User-Agent": _UA,
                "Accept": "application/json",
            },
        ) as c:
            r = await c.get(url, params=params)
            if r.status_code != 200:
                return None
            return r.json()
    except Exception:  # noqa: BLE001 - network/JSON errors are just "no photo"
        return None


def _strip(value):
    """Commons metadata values arrive as small HTML snippets."""
    text = re.sub(r"<[^>]+>", "", str(value or "")).strip()
    return re.sub(r"\s+", " ", text)


async def _planespotters(kind, key):
    """kind = 'hex' or 'reg'."""
    data = await _get_json(f"https://api.planespotters.net/pub/photos/{kind}/{key}")
    photo = None
    photos = (data or {}).get("photos") or []
    if photos:
        p = photos[0]
        src = ((p.get("thumbnail_large") or {}).get("src")
               or (p.get("thumbnail") or {}).get("src"))
        if src:
            photo = {
                "url": src,
                "kind": "airframe",
                "source": "Planespotters.net",
                "photographer": _strip(p.get("photographer")) or None,
                "link": p.get("link"),
                "license": None,
            }
    return photo


async def _commons_type(type_name):
    """A Commons photo of this aircraft type (e.g. 'Boeing 737-832')."""
    params = {
        "action": "query",
        "format": "json",
        "formatversion": "2",
        "generator": "search",
        "gsrsearch": f'filetype:bitmap {type_name} aircraft',
        "gsrnamespace": "6",
        "gsrlimit": "4",
        "prop": "imageinfo",
        "iiprop": "url|extmetadata",
        "iiurlwidth": "1000",
    }
    data = await _get_json("https://commons.wikimedia.org/w/api.php", params)
    pages = ((data or {}).get("query") or {}).get("pages") or []
    if isinstance(pages, dict):          # older formatversion=1 shape
        pages = list(pages.values())
    for page in pages:
        info = (page.get("imageinfo") or [{}])[0]
        src = info.get("thumburl") or info.get("url")
        if not src:
            continue
        path = urllib.parse.urlparse(src).path.lower()
        if not path.endswith((".jpg", ".jpeg", ".png", ".webp")):
            continue
        meta = info.get("extmetadata") or {}
        return {
            "url": src,
            "kind": "type",
            "source": "Wikimedia Commons",
            "photographer": _strip((meta.get("Artist") or {}).get("value")) or None,
            "link": info.get("descriptionurl"),
            "license": _strip((meta.get("LicenseShortName") or {}).get("value")) or None,
        }
    return None


def _type_queries(type_name, manufacturer):
    """Turn hexdb's terse type strings into usable Commons searches.

    hexdb reports e.g. type='757 204SF', manufacturer='Boeing'; searching for
    that verbatim finds nothing, so also try the family ('Boeing 757').
    """
    typ = (type_name or "").strip()
    make = (manufacturer or "").strip()
    queries = []
    if typ:
        queries.append(" ".join(x for x in (make, typ) if x))
        family = re.split(r"[\s-]", typ)[0]
        if family and family != typ:
            queries.append(" ".join(x for x in (make, family) if x))
    elif make:
        queries.append(make)
    seen, out = set(), []
    for q in queries:
        q = q.strip()
        if q and q.lower() not in seen:
            seen.add(q.lower())
            out.append(q)
    return out


async def for_aircraft(icao24, registration=None, type_name=None, manufacturer=None):
    """Return {'photo': dict|None, 'cached': bool} for one airframe."""
    hex6 = (icao24 or "").strip().lower()
    reg = (registration or "").strip().upper()
    typ = (type_name or "").strip()
    make = (manufacturer or "").strip()
    key = "|".join([hex6, reg, typ, make])

    hit, value = _cached(key)
    if hit:
        return {"photo": value, "cached": True}
    if not _HEX_RE.match(hex6) and not reg:
        return {"photo": None, "cached": False}

    photo = None
    try:
        if _HEX_RE.match(hex6):
            photo = await _planespotters("hex", hex6)
        if not photo and reg:
            photo = await _planespotters("reg", urllib.parse.quote(reg, safe=""))
        if not photo:
            for query in _type_queries(typ, make):
                photo = await _commons_type(query)
                if photo:
                    break
    except Exception:  # noqa: BLE001 - photos are decorative; never fail the panel
        photo = None

    _remember(key, photo)
    return {"photo": photo, "cached": False}
