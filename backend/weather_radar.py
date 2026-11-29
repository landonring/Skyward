"""Weather radar + aviation hazard overlays.

RainViewer's public, keyless radar manifest supplies the latest global
precipitation mosaic (personal/educational use; attribution is shown on the
map). AviationWeather.gov supplies SIGMET/AIRMET polygons and text. Both are
cached so a five-minute browser refresh does not hit the upstream every time.
"""
from __future__ import annotations

import asyncio
import time

import httpx

from . import config

RADAR_MANIFEST_URL = "https://api.rainviewer.com/public/weather-maps.json"
AIRSIGMET_URL = "https://aviationweather.gov/api/data/airsigmet"
ISIGMET_URL = "https://aviationweather.gov/api/data/isigmet"
RADAR_TTL = 300.0
ADVISORY_TTL = 300.0
_FAIL_TTL = 45.0
_HEADERS = {
    "User-Agent": config.USER_AGENT,
    "Accept": "application/json",
}

_radar_cache = {"at": 0.0, "data": None, "error": None}
_advisory_cache = {"at": 0.0, "data": None, "error": None}
_locks = {"radar": asyncio.Lock(), "advisories": asyncio.Lock()}


def _num(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _iso(epoch):
    try:
        return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(float(epoch)))
    except (TypeError, ValueError, OSError):
        return None


async def radar():
    """Latest RainViewer frame plus the XYZ tile template for MapLibre."""
    now = time.time()
    cached = _radar_cache
    if cached["data"] is not None and now - cached["at"] < RADAR_TTL:
        return cached["data"]
    if now - cached["at"] < _FAIL_TTL and cached["error"]:
        return cached["data"] or {
            "available": False, "source": "RainViewer", "error": cached["error"],
        }
    async with _locks["radar"]:
        now = time.time()
        if cached["data"] is not None and now - cached["at"] < RADAR_TTL:
            return cached["data"]
        try:
            async with httpx.AsyncClient(
                    timeout=httpx.Timeout(12.0, connect=6.0), headers=_HEADERS,
                    follow_redirects=True) as client:
                response = await client.get(RADAR_MANIFEST_URL)
                response.raise_for_status()
                raw = response.json()
            host = str(raw.get("host") or "https://tilecache.rainviewer.com").rstrip("/")
            past = ((raw.get("radar") or {}).get("past") or [])
            frames = []
            for item in past[-12:]:
                path = str(item.get("path") or "")
                stamp = _num(item.get("time"))
                if not path or stamp is None:
                    continue
                frames.append({
                    "time": stamp,
                    "iso": _iso(stamp),
                    "path": path,
                    "tile": "%s%s/256/{z}/{x}/{y}/2/1_1.png" % (host, path),
                })
            if not frames:
                raise RuntimeError("radar manifest had no frames")
            latest = frames[-1]
            data = {
                "available": True,
                "source": "RainViewer",
                "attribution": "Weather radar © RainViewer · rainviewer.com",
                "generated": _num(raw.get("generated")),
                "latest": latest["time"],
                "latest_iso": latest["iso"],
                "tile_template": latest["tile"],
                "frames": frames,
                "error": None,
            }
            cached.update(at=now, data=data, error=None)
            return data
        except Exception as exc:  # noqa: BLE001 - weather is optional
            message = str(exc) or type(exc).__name__
            # Keep the last good radar mosaic on screen instead of blinking it
            # off for a transient upstream hiccup.
            if cached["data"] and cached["data"].get("available"):
                data = dict(cached["data"])
                data["stale"] = True
                data["error"] = message
                return data
            data = {
                "available": False, "source": "RainViewer",
                "error": message, "frames": [],
            }
            cached.update(at=now, data=data, error=message)
            return data


def _advisory(row, kind):
    coords = []
    for point in row.get("coords") or ():
        if not isinstance(point, dict):
            continue
        lat, lon = _num(point.get("lat")), _num(point.get("lon"))
        if lat is not None and lon is not None:
            coords.append([lon, lat])
    if len(coords) >= 3 and coords[0] != coords[-1]:
        coords.append(coords[0])
    hazard = str(row.get("hazard") or row.get("airSigmetType") or kind).upper()
    label = "%s · %s" % (kind, hazard.title())
    if row.get("qualifier"):
        label += " · " + str(row.get("qualifier"))
    valid_to = _num(row.get("validTimeTo"))
    valid_from = _num(row.get("validTimeFrom"))
    return {
        "id": "%s-%s-%s" % (kind, row.get("icaoId") or "", row.get("seriesId") or ""),
        "kind": kind,
        "hazard": hazard,
        "severity": _num(row.get("severity")),
        "label": label,
        "raw": row.get("rawAirSigmet") or row.get("rawSigmet") or "",
        "valid_from": valid_from,
        "valid_to": valid_to,
        "valid_from_iso": _iso(valid_from),
        "valid_to_iso": _iso(valid_to),
        "coords": coords,
        "fir": row.get("firName") or row.get("icaoId"),
    }


async def advisories():
    """Active SIGMET/AIRMET entries with polygons where the source supplies them."""
    now = time.time()
    cached = _advisory_cache
    if cached["data"] is not None and now - cached["at"] < ADVISORY_TTL:
        return cached["data"]
    async with _locks["advisories"]:
        now = time.time()
        if cached["data"] is not None and now - cached["at"] < ADVISORY_TTL:
            return cached["data"]
        try:
            async with httpx.AsyncClient(
                    timeout=httpx.Timeout(18.0, connect=6.0), headers=_HEADERS,
                    follow_redirects=True) as client:
                responses = await asyncio.gather(
                    client.get(AIRSIGMET_URL, params={"format": "json"}),
                    client.get(ISIGMET_URL, params={"format": "json"}),
                    return_exceptions=True,
                )
            rows = []
            for kind, response in zip(("SIGMET", "SIGMET"), responses):
                if isinstance(response, Exception) or response.status_code != 200:
                    continue
                try:
                    payload = response.json()
                except Exception:  # noqa: BLE001
                    continue
                for row in payload if isinstance(payload, list) else ():
                    if isinstance(row, dict):
                        rows.append(_advisory(row, str(row.get("airSigmetType") or kind)))
            # AirSigmet calls include both SIGMET and AIRMET entries; keep the
            # source's own type when it names one.
            for row in rows:
                raw = row.get("raw", "").upper()
                if "AIRMET" in raw:
                    row["kind"] = "AIRMET"
                    row["label"] = "AIRMET · " + row["hazard"].title()
            active = []
            for row in rows:
                if row.get("valid_to") and row["valid_to"] < now - 60:
                    continue
                active.append(row)
            active.sort(key=lambda r: (r.get("valid_to") or 0, r.get("label") or ""))
            data = {
                "available": True,
                "source": "AviationWeather.gov",
                "advisories": active[:250],
                "count": len(active),
                "error": None,
            }
            cached.update(at=now, data=data, error=None)
            return data
        except Exception as exc:  # noqa: BLE001
            message = str(exc) or type(exc).__name__
            if cached["data"] and cached["data"].get("available"):
                data = dict(cached["data"])
                data["stale"] = True
                data["error"] = message
                return data
            data = {"available": False, "source": "AviationWeather.gov",
                    "advisories": [], "count": 0, "error": message}
            cached.update(at=now, data=data, error=message)
            return data
