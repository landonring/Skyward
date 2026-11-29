"""weather.py — decoded airport weather from AviationWeather.gov.

METAR and TAF are public, keyless products. The airport dashboard asks for a
station's latest observation and forecast; a missing station (many small fields
never report) is a normal empty result, not an error.

Results are cached for five minutes. If a refresh fails, the last good report
is returned with a ``stale`` flag rather than blanking the weather card.
"""
import asyncio
import re
import time
from datetime import datetime, timezone

import httpx

from . import config

METAR_URL = "https://aviationweather.gov/api/data/metar"
TAF_URL = "https://aviationweather.gov/api/data/taf"
SOURCE = "AviationWeather.gov"
_TTL = 300.0
_FAIL_TTL = 60.0
_cache = {}          # station -> (fetched_at, payload)

_HEADERS = {"User-Agent": config.USER_AGENT, "Accept": "application/json"}
_STATION_RE = re.compile(r"^[A-Za-z0-9]{3,6}$")


def _iso(epoch):
    if epoch is None:
        return None
    try:
        return datetime.fromtimestamp(float(epoch), tz=timezone.utc).isoformat()
    except (TypeError, ValueError, OSError):
        return None


def _num(value):
    try:
        if value is None or value == "":
            return None
        return float(value)
    except (TypeError, ValueError):
        return None


def _ceiling(clouds):
    """Lowest broken/overcast layer, in feet AGL. A vertical visibility layer
    also defines a ceiling even though it is not a cloud deck."""
    bases = []
    for cloud in clouds or ():
        cover = str(cloud.get("cover") or "").upper()
        # Accept both the raw AWC shape (``base``) and the cleaned dashboard
        # shape (``base_ft``); the ceiling is computed after normalisation.
        base = _num(cloud.get("base", cloud.get("base_ft")))
        if cover in ("BKN", "OVC", "VV") and base is not None:
            bases.append(base)
    return int(min(bases)) if bases else None


def _clean_metar(row):
    clouds = []
    for cloud in row.get("clouds") or ():
        if not isinstance(cloud, dict):
            continue
        clouds.append({
            "cover": str(cloud.get("cover") or "").upper(),
            "base_ft": _num(cloud.get("base")),
            "type": cloud.get("type"),
        })
    altim_hpa = _num(row.get("altim"))
    return {
        "station": str(row.get("icaoId") or "").upper() or None,
        "name": row.get("name"),
        "observed_at": row.get("reportTime") or _iso(row.get("obsTime")),
        "observed_epoch": row.get("obsTime"),
        "temperature_c": _num(row.get("temp")),
        "dewpoint_c": _num(row.get("dewp")),
        "wind_dir": _num(row.get("wdir")),
        "wind_speed_kt": _num(row.get("wspd")),
        "wind_gust_kt": _num(row.get("wgst")),
        "visibility_sm": row.get("visib"),
        "weather": row.get("wxString"),
        "clouds": clouds,
        "ceiling_ft": _ceiling(clouds),
        "altimeter_hpa": altim_hpa,
        "altimeter_inhg": round(altim_hpa * 0.0295299830714, 2) if altim_hpa is not None else None,
        "flight_category": (row.get("fltCat") or "").upper() or None,
        "raw": row.get("rawOb"),
    }


def _clean_taf(row):
    if not row:
        return None
    periods = []
    for fcst in (row.get("fcsts") or ())[:6]:
        if not isinstance(fcst, dict):
            continue
        periods.append({
            "from": _iso(fcst.get("timeFrom")),
            "to": _iso(fcst.get("timeTo")),
            "change": fcst.get("fcstChange"),
            "wind_dir": _num(fcst.get("wdir")),
            "wind_speed_kt": _num(fcst.get("wspd")),
            "wind_gust_kt": _num(fcst.get("wgst")),
            "visibility_sm": fcst.get("visib"),
            "weather": fcst.get("wxString"),
            "clouds": [
                {"cover": c.get("cover"), "base_ft": _num(c.get("base"))}
                for c in (fcst.get("clouds") or ()) if isinstance(c, dict)
            ],
        })
    return {
        "raw": row.get("rawTAF"),
        "issue_time": row.get("issueTime"),
        "valid_from": _iso(row.get("validTimeFrom")),
        "valid_to": _iso(row.get("validTimeTo")),
        "periods": periods,
    }


async def _get_json(client, url, station):
    try:
        response = await client.get(url, params={"ids": station, "format": "json"})
        response.raise_for_status()
        data = response.json()
        return data if isinstance(data, list) else []
    except Exception:  # noqa: BLE001 - weather is an optional enhancement
        return []


def _unavailable(station, reason, stale=False, previous=None):
    payload = {
        "available": False,
        "station": station,
        "source": SOURCE,
        "reason": reason,
        "stale": stale,
        "fetched_at": int(time.time()),
    }
    if previous and previous.get("available"):
        payload.update(previous)
        payload.update({
            "available": True,
            "stale": True,
            "reason": reason,
            "fetched_at": int(time.time()),
        })
    return payload


async def get(station):
    """Latest decoded METAR + TAF for an ICAO (or station) code."""
    station = str(station or "").strip().upper()
    if not _STATION_RE.match(station):
        return _unavailable(station, "No weather station is mapped to this airport.")

    now = time.time()
    cached = _cache.get(station)
    if cached:
        age = now - cached[0]
        if age < (_TTL if cached[1].get("available") else _FAIL_TTL):
            return cached[1]

    previous = cached[1] if cached else None
    try:
        async with httpx.AsyncClient(
                timeout=httpx.Timeout(12.0, connect=6.0), headers=_HEADERS,
                follow_redirects=True) as client:
            metars, tafs = await asyncio.gather(
                _get_json(client, METAR_URL, station),
                _get_json(client, TAF_URL, station),
            )
    except Exception as exc:  # noqa: BLE001
        payload = _unavailable(station, "Weather service unavailable: %s" % (
            str(exc) or type(exc).__name__), stale=True, previous=previous)
        _cache[station] = (now, payload)
        return payload

    metar = _clean_metar(metars[0]) if metars else None
    if not metar or not metar.get("raw"):
        payload = _unavailable(
            station, "No METAR is currently available for this station.",
            stale=False, previous=previous)
        _cache[station] = (now, payload)
        return payload

    payload = {
        "available": True,
        "station": station,
        "source": SOURCE,
        "stale": False,
        "fetched_at": int(now),
        **metar,
        "taf": _clean_taf(tafs[0]) if tafs else None,
    }
    _cache[station] = (now, payload)
    return payload
