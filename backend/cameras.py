"""Airport camera catalogue.

Two providers, deliberately kept server-side so the browser sees one shape:

* A small, curated list of genuinely live airport video feeds (YouTube,
  ipcamlive and direct HLS). Every entry was checked against its public source;
  the view sector is approximate because most operators do not publish a lens
  heading.
* AviationWX's key-less weathercam API. It covers many more fields and does
  publish an approximate heading, but the images refresh every 1-15 minutes,
  so they are labelled "still" everywhere and are never presented as video.

AviationWX is cached here: its bulk endpoint is one request for every airport,
and camera pages must not fan out to it on every click.
"""
import asyncio
import json
import math
import time
from pathlib import Path

import httpx

_CURATED_PATH = Path(__file__).with_name("camera_feeds.json")
with _CURATED_PATH.open() as _f:
    _CURATED = json.load(_f)

_FAA_PATH = Path(__file__).with_name("faa_camera_feeds.json")
with _FAA_PATH.open() as _f:
    _FAA = json.load(_f)

_FAA_LATEST = "https://weathercams.faa.gov/api/cameras/%d/images/last/1"
_FAA_IMAGE_TTL = 300.0
_FAA_IMAGE_TIMEOUT = 10.0
_faa_images = {}
_faa_image_lock = asyncio.Lock()

_AVWX_BULK = "https://api.aviationwx.org/v1/weathercam/bulk"
_AVWX_ATTRIBUTION = "Weather data from AviationWX.org"
_AVWX_PAGE = "https://aviationwx.org/"
_AVWX_TTL = 180.0
_AVWX_TIMEOUT = 12.0

_cache = {"at": 0.0, "attempted": 0.0, "cameras": [], "error": None}
_lock = asyncio.Lock()
_FAIL_RETRY = 60.0


def _as_float(value):
    try:
        n = float(value)
    except (TypeError, ValueError):
        return None
    return n if math.isfinite(n) else None


def _as_int(value):
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _absolute(url):
    if not url:
        return None
    url = str(url)
    if url.startswith("http://") or url.startswith("https://"):
        return url
    return "https://api.aviationwx.org" + (url if url.startswith("/") else "/" + url)


def _aliases(*values):
    return {str(v).strip().upper() for v in values if v not in (None, "")}


def _curated_camera(raw):
    live = bool(raw.get("live", True))
    kind = str(raw.get("kind") or "youtube").lower()
    camera = {
        "id": str(raw.get("id") or ""),
        "ident": str(raw.get("ident") or "").upper(),
        "airport_name": raw.get("airport_name") or "",
        "name": raw.get("name") or "Airport camera",
        "lat": _as_float(raw.get("lat")),
        "lon": _as_float(raw.get("lon")),
        "heading": _as_float(raw.get("heading")),
        "fov": _as_float(raw.get("fov")) or 80.0,
        "range_km": _as_float(raw.get("range_km")) or 7.0,
        "kind": kind,
        "live": live,
        "provider": raw.get("provider") or "Airport camera",
        "provider_url": raw.get("provider_url"),
        "attribution": raw.get("attribution") or raw.get("provider") or "",
        "page_url": raw.get("page_url") or raw.get("watch_url"),
        "watch_url": raw.get("watch_url") or raw.get("page_url"),
        "embed_url": raw.get("embed_url"),
        "stream_url": raw.get("stream_url"),
        "image_url": raw.get("image_url"),
        "position_accuracy": raw.get("position_accuracy") or "approximate",
        "view_estimated": True,
        "view_note": raw.get("view_note") or "Camera view is approximate.",
        "delay_note": raw.get("delay_note"),
        "refresh_seconds": _as_int(raw.get("refresh_seconds")),
        "captured_at": None,
        "captured_at_iso": None,
        "aliases": sorted(_aliases(raw.get("ident"), *(raw.get("aliases") or []))),
    }
    if camera["lat"] is None or camera["lon"] is None:
        return None
    return camera


def _faa_camera(raw):
    camera = {
        "id": str(raw.get("id") or ""),
        "ident": str(raw.get("ident") or "").upper(),
        "airport_name": raw.get("airport_name") or "",
        "name": raw.get("name") or "Weather camera",
        "lat": _as_float(raw.get("lat")),
        "lon": _as_float(raw.get("lon")),
        "heading": _as_float(raw.get("heading")),
        "fov": _as_float(raw.get("fov")) or 70.0,
        "range_km": _as_float(raw.get("range_km")) or 8.0,
        "kind": "image",
        "live": False,
        "provider": raw.get("provider") or "FAA WeatherCams",
        "provider_url": raw.get("provider_url"),
        "attribution": raw.get("attribution") or "FAA Aviation Weather Camera Program",
        "page_url": raw.get("page_url") or raw.get("watch_url"),
        "watch_url": raw.get("watch_url") or raw.get("page_url"),
        "embed_url": None,
        "stream_url": None,
        "image_url": raw.get("image_url"),
        "position_accuracy": raw.get("position_accuracy") or "site",
        "view_estimated": True,
        "view_note": raw.get("view_note") or "Still weather camera at the field.",
        "delay_note": None,
        "refresh_seconds": max(15, min(_as_int(raw.get("refresh_seconds")) or 600, 15 * 60)),
        "captured_at": None,
        "captured_at_iso": None,
        "aliases": sorted(_aliases(raw.get("ident"), *(raw.get("aliases") or []))),
    }
    if camera["lat"] is None or camera["lon"] is None or not camera["image_url"]:
        return None
    return camera


_FAA_CAMERAS = [cam for cam in (_faa_camera(raw) for raw in _FAA) if cam]
_FAA_IDS = {int(cam["id"].split(":", 1)[1]) for cam in _FAA_CAMERAS}


def has_faa_camera(camera_id):
    return camera_id in _FAA_IDS


def _avwx_camera(airport, webcam, airport_id, aliases, airport_name, page_url, display_ident):
    image_url = _absolute(webcam.get("image_url"))
    images = webcam.get("images") or []
    # Prefer a 1080 JPEG for the viewer when the source offers one.
    hi = None
    for img in images:
        if str(img.get("variant")) == "1080" and str(img.get("format")) == "jpg":
            hi = _absolute(img.get("url"))
            break
    heading = _as_float(webcam.get("approximate_heading"))
    if heading is not None:
        heading %= 360.0
    captured = _as_int(webcam.get("captured_at"))
    refresh = _as_int(webcam.get("refresh_seconds")) or 60
    index = _as_int(webcam.get("index")) or 0
    name = str(webcam.get("name") or "Weather camera").strip()
    return {
        "id": "avwx:%s:%d" % (airport_id, index),
        "ident": display_ident,
        "airport_name": airport_name,
        "name": name,
        "lat": _as_float(airport.get("lat")),
        "lon": _as_float(airport.get("lon")),
        "heading": heading,
        "fov": 70.0,
        "range_km": 8.0,
        "kind": "image",
        "live": False,
        "provider": "AviationWX",
        "provider_url": _AVWX_PAGE,
        "attribution": _AVWX_ATTRIBUTION,
        "page_url": page_url,
        "watch_url": page_url,
        "embed_url": None,
        "stream_url": None,
        "image_url": hi or image_url,
        "position_accuracy": "airport",
        "view_estimated": True,
        "view_note": "Still weather camera at the field; position and view sector are approximate.",
        "delay_note": None,
        "refresh_seconds": max(15, min(refresh, 15 * 60)),
        "captured_at": captured,
        "captured_at_iso": webcam.get("captured_at_iso"),
        "aliases": sorted(aliases),
    }


async def faa_latest_image(camera_id):
    """Resolve the newest FAA frame for a camera, cached briefly server-side."""
    now = time.time()
    hit = _faa_images.get(camera_id)
    if hit and now - hit[0] < _FAA_IMAGE_TTL:
        return hit[1]
    async with _faa_image_lock:
        hit = _faa_images.get(camera_id)
        now = time.time()
        if hit and now - hit[0] < _FAA_IMAGE_TTL:
            return hit[1]
        url = _FAA_LATEST % camera_id
        async with httpx.AsyncClient(timeout=_FAA_IMAGE_TIMEOUT, follow_redirects=True,
                                     headers={"User-Agent": "Skyward/1.0",
                                              "Accept": "application/json",
                                              "Referer": "https://weathercams.faa.gov/"}) as client:
            res = await client.get(url)
            res.raise_for_status()
            payload = res.json().get("payload") or []
        rows = sorted(
            (row for row in payload if row.get("imageUri")),
            key=lambda row: str(row.get("imageDatetime") or ""), reverse=True,
        )
        image_url = rows[0]["imageUri"] if rows else None
        if not image_url or not str(image_url).startswith(("http://", "https://")):
            raise ValueError("no FAA image available")
        _faa_images[camera_id] = (now, image_url)
        return image_url


async def _fetch_avwx():
    async with httpx.AsyncClient(timeout=_AVWX_TIMEOUT, follow_redirects=True) as client:
        res = await client.get(_AVWX_BULK, headers={"Accept": "application/json"})
        res.raise_for_status()
        payload = res.json()
    out = []
    for airport in payload.get("airports") or []:
        webcams = airport.get("webcams") or []
        if not webcams:
            continue
        airport_id = str(airport.get("id") or "").strip().lower()
        aliases = _aliases(airport.get("icao"), airport.get("faa"), airport.get("iata"), airport_id)
        airport_name = airport.get("name") or airport_id.upper()
        display_ident = str(
            airport.get("icao") or airport.get("faa") or airport_id.upper()
        ).upper()
        page_url = airport.get("url") or "https://%s.aviationwx.org/" % airport_id
        for webcam in webcams:
            cam = _avwx_camera(
                airport, webcam, airport_id, aliases, airport_name, page_url, display_ident
            )
            if cam and cam.get("lat") is not None and cam.get("lon") is not None:
                out.append(cam)
    return out


async def _refresh_avwx():
    """Refresh the shared AviationWX snapshot; keep the last good copy on error."""
    global _cache
    async with _lock:
        now = time.time()
        if _cache["cameras"] and now - _cache["at"] < _AVWX_TTL:
            return
        # If AviationWX is down, retry on a slow clock instead of asking again
        # on every airport the user opens (and keep serving a previous good
        # snapshot while it recovers).
        if _cache.get("error") and now - _cache.get("attempted", 0.0) < _FAIL_RETRY:
            return
        _cache["attempted"] = now
        try:
            rows = await _fetch_avwx()
            _cache = {
                "at": time.time(), "attempted": now,
                "cameras": rows, "error": None,
            }
        except Exception as exc:  # noqa: BLE001 - curated cams must still work
            _cache = {
                "at": _cache.get("at") or 0.0,
                "attempted": now,
                "cameras": _cache.get("cameras") or [],
                "error": str(exc) or "AviationWX unavailable",
            }


def curated_catalog():
    """Every hand-checked camera, whether live video or a refreshing still."""
    rows = [cam for cam in (_curated_camera(c) for c in _CURATED) if cam]
    rows.sort(key=lambda c: (c.get("airport_name") or "", c.get("name") or ""))
    return rows


def live_catalog():
    """Curated live video feeds only; no AviationWX request or wait."""
    return [cam for cam in curated_catalog() if cam.get("live")]


async def catalog():
    """All known cameras, live video first, then still weathercams."""
    await _refresh_avwx()
    curated = curated_catalog()
    still = sorted(
        _cache.get("cameras") or [],
        key=lambda c: (c.get("airport_name") or "", c.get("name") or ""),
    )
    return ([cam for cam in curated if cam.get("live")]
            + [cam for cam in curated if not cam.get("live")]
            + _FAA_CAMERAS + still)


async def for_airport(ident):
    """Cameras whose airport aliases include `ident` (ICAO, FAA, IATA or id)."""
    key = str(ident or "").strip().upper()
    if not key:
        return []
    rows = await catalog()
    return [c for c in rows if key in {str(a).upper() for a in (c.get("aliases") or [])}]


async def for_radius(lat, lon, radius_km):
    rows = await catalog()
    out = []
    for c in rows:
        clat, clon = _as_float(c.get("lat")), _as_float(c.get("lon"))
        if clat is None or clon is None:
            continue
        # Equirectangular is more than accurate enough for a radius filter.
        dy = (clat - lat) * 111.32
        dx = (clon - lon) * 111.32 * math.cos(math.radians(lat))
        if math.hypot(dx, dy) <= radius_km:
            out.append(c)
    return out


def status():
    live_count = sum(1 for cam in _CURATED if cam.get("live", True))
    still_count = len(_CURATED) - live_count
    return {
        "live": live_count,
        "faa": len(_FAA_CAMERAS),
        "still": still_count + len(_FAA_CAMERAS) + len(_cache.get("cameras") or []),
        "aviationwx_error": _cache.get("error"),
        "aviationwx_age": round(time.time() - _cache["at"], 1) if _cache.get("at") else None,
    }
