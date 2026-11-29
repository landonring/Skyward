"""Upcoming space launches, from Launch Library 2 (The Space Devs).

Keyless and free. A launch date rarely moves inside ten minutes, so the
schedule is cached; the browser counts down locally from `net_unix` and only
re-fetches the list occasionally. Nothing here blocks the aircraft feed — a
schedule outage must leave the radar alone.
"""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone

import httpx

from . import config

URL = "https://ll.thespacedevs.com/2.2.0/launch/upcoming/"
CACHE_SECONDS = 600.0     # a schedule that old is still accurate enough
RETRY_SECONDS = 60.0      # do not hammer a failing upstream on every panel view
_CACHE_LIMIT = 30

_cache = {"rows": [], "at": 0.0, "tried": 0.0, "error": None}
_lock = None


def _dict(value):
    """Upstream nests these as objects in `mode=detailed` but the list-shaped
    responses use URLs and strings in the same slots; never assume either."""
    return value if isinstance(value, dict) else {}


def _num(value):
    try:
        out = float(value)
    except (TypeError, ValueError):
        return None
    return out if out == out else None


def _epoch(iso):
    """Parse the ISO `net` stamp into unix seconds (the frontend counts down)."""
    if not iso:
        return None
    try:
        text = str(iso).replace("Z", "+00:00")
        return int(datetime.fromisoformat(text).timestamp())
    except (TypeError, ValueError, OSError):
        return None


def _country(location):
    country = location.get("country") if isinstance(location, dict) else None
    if isinstance(country, list) and country:
        first = country[0]
        if isinstance(first, dict):
            return first.get("name")
    if isinstance(country, dict):
        return country.get("name")
    # Detailed mode drops the country object and keeps only the ISO-3 code.
    code = location.get("country_code") if isinstance(location, dict) else None
    return code or None


def _row(r):
    """One launch, flattened to the fields the sidebar actually shows."""
    pad = _dict(r.get("pad"))
    location = _dict(pad.get("location"))
    rocket = _dict(_dict(r.get("rocket")).get("configuration"))
    provider = _dict(r.get("launch_service_provider"))
    mission = _dict(r.get("mission"))
    status = _dict(r.get("status"))
    net = r.get("net")
    webcasts = []
    for vid in r.get("vidURLs") or []:
        if isinstance(vid, dict) and vid.get("url"):
            webcasts.append({
                "url": vid.get("url"),
                "title": vid.get("title") or vid.get("source") or "Live stream",
                "source": vid.get("source"),
                "image": vid.get("feature_image"),
                "live": bool(vid.get("live")),
            })
    info_urls = [u.get("url") for u in (r.get("infoURLs") or [])
                 if isinstance(u, dict) and u.get("url")]
    # `image` is a plain URL in detailed mode and an object in some list modes.
    image = r.get("image")
    if isinstance(image, dict):
        image_url = image.get("image_url")
        image_thumb = image.get("thumbnail_url") or image_url
    elif isinstance(image, str):
        image_url = image_thumb = image
    else:
        image_url = image_thumb = None
    orbit = _dict(mission.get("orbit"))
    return {
        "id": r.get("id"),
        "name": r.get("name"),
        "net": net,
        "net_unix": _epoch(net),
        "status": status.get("abbrev") or status.get("name"),
        "status_name": status.get("name"),
        "provider": provider.get("name"),
        "provider_abbrev": provider.get("abbrev"),
        "rocket": rocket.get("full_name") or rocket.get("name"),
        "pad": pad.get("name"),
        "pad_abbrev": pad.get("abbrev"),
        "location": location.get("name"),
        "country": _country(location),
        "lat": _num(pad.get("latitude")),
        "lon": _num(pad.get("longitude")),
        "orbit": orbit.get("abbrev"),
        "orbit_name": orbit.get("name"),
        "mission_name": mission.get("name"),
        "mission_type": mission.get("type"),
        "description": (mission.get("description") or "")[:600] or None,
        "probability": r.get("probability"),
        "window_start": _epoch(r.get("window_start")),
        "window_end": _epoch(r.get("window_end")),
        "webcast": webcasts[0]["url"] if webcasts else None,
        "webcast_live": bool(r.get("webcast_live")),
        "webcasts": webcasts,
        "url": r.get("url"),
        "info_url": info_urls[0] if info_urls else None,
        "image": image_url,
        "image_thumb": image_thumb,
        "stream_image": next((w.get("image") for w in webcasts if w.get("image")), None),
    }


async def _refresh():
    headers = {"User-Agent": config.USER_AGENT, "Accept": "application/json"}
    params = {"limit": _CACHE_LIMIT, "mode": "detailed", "hide_recent_previous": "true"}
    async with httpx.AsyncClient(timeout=20.0, headers=headers,
                                 follow_redirects=True) as client:
        resp = await client.get(URL, params=params)
        resp.raise_for_status()
        payload = resp.json() or {}
    rows = [_row(r) for r in (payload.get("results") or []) if isinstance(r, dict)]
    rows = [r for r in rows if r.get("net_unix") or r.get("net")]
    rows.sort(key=lambda r: (r.get("net_unix") or 0, r.get("name") or ""))
    if not rows:
        raise RuntimeError("no scheduled launches returned")
    _cache.update({"rows": rows, "at": time.time(), "error": None})


def _payload(limit):
    rows = _cache["rows"]
    return {
        "available": bool(rows),
        "launches": rows[:limit],
        "count": len(rows),
        "source": "Launch Library 2 · thespacedevs",
        "updated": int(_cache["at"]) if _cache["at"] else None,
        "error": _cache["error"],
    }


async def upcoming(limit=12):
    """The next launches, soonest first. Never raises."""
    global _lock
    now = time.time()
    if _cache["rows"] and now - _cache["at"] < CACHE_SECONDS:
        return _payload(limit)
    if now - _cache["tried"] >= RETRY_SECONDS:
        if _lock is None:
            _lock = asyncio.Lock()
        async with _lock:
            now = time.time()
            if _cache["rows"] and now - _cache["at"] < CACHE_SECONDS:
                return _payload(limit)
            if now - _cache["tried"] >= RETRY_SECONDS:
                _cache["tried"] = now
                try:
                    await _refresh()
                except Exception as exc:  # noqa: BLE001 - keep the last schedule
                    _cache["error"] = str(exc)
    return _payload(limit)
