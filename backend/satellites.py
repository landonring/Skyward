"""Spacecraft in orbit: CelesTrak TLEs propagated with SGP4.

The map is global, so orbital objects belong on it rather than on the local
radar scope. TLEs change slowly (a few times a day); positions do not, so the
catalog is cached and every API response propagates the cached elements to the
current instant. No key or account is required.
"""
from __future__ import annotations

import asyncio
import math
import re
import time
from datetime import datetime, timezone

import httpx

try:
    from sgp4.api import Satrec, WGS72
    from sgp4.propagation import gstime
except Exception:  # pragma: no cover - optional dependency guard
    Satrec = None
    WGS72 = None
    gstime = None

GROUPS = (
    # group, label, TLE endpoint
    ("stations", "Space station"),
    ("visual", "Bright satellite"),
    ("gps-ops", "Navigation"),
)
TLE_URL = "https://celestrak.org/NORAD/elements/gp.php?GROUP={group}&FORMAT=tle"
CACHE_SECONDS = 3 * 60 * 60     # CelesTrak updates these groups a few times a day
RETRY_SECONDS = 60              # do not hammer a failing upstream every poll
EARTH_RADIUS_KM = 6378.137
_DEG = 180.0 / math.pi
_DEBRIS_RE = re.compile(r"(?:^|\s)(?:R/B|DEB|AKM|MOTOR|ROCKET)(?:\s|$)")
# CelesTrak's "stations" group also contains docked modules, crew/cargo ships
# and CubeSats deployed from the outpost. One marker per crewed station is far
# more readable than a stack of identical positions; the rest of the catalogue
# is still represented by the visual + navigation groups.
_PRIMARY_STATIONS = {"ISS (ZARYA)", "CSS (TIANHE)", "TIANGONG"}

_catalog = []                   # [{"name", "kind", "group", "norad", "sat"}]
_catalog_at = 0.0
_last_try = 0.0
_last_error = None
_lock = None


def _sat_kind(name, group):
    n = name.upper()
    if group == "stations":
        return "Space station" if n in _PRIMARY_STATIONS else "Satellite"
    if group == "gps-ops":
        return "Navigation"
    if "STARLINK" in n:
        return "Starlink"
    if "ONEWEB" in n:
        return "OneWeb"
    if any(token in n for token in ("GPS", "NAVSTAR", "GLONASS", "GALILEO", "BEIDOU")):
        return "Navigation"
    if any(token in n for token in ("NOAA", "METEOR", "GOES", "HIMAWARI", "SUOMI", "FENGYUN")):
        return "Weather"
    if any(token in n for token in ("HUBBLE", "HST", "XMM", "CHANDRA", "SWIFT", "Fermi".upper())):
        return "Science"
    return "Satellite"


def _aliases(name):
    n = name.upper()
    if "CSS" in n or "TIANHE" in n:
        return ["TIANGONG", "TIANHE", "CSS"]
    if "ISS" in n or "ZARYA" in n:
        return ["ISS", "ZARYA"]
    return []


def _orbit_name(alt_km):
    if alt_km < 2000:
        return "LEO"
    if alt_km < 35000:
        return "MEO"
    return "GEO"


def _parse_tle(text, group):
    """Return usable TLE triples, skipping rocket bodies and debris."""
    lines = [ln.strip() for ln in (text or "").splitlines() if ln.strip()]
    out = []
    i = 0
    while i + 2 < len(lines):
        name = lines[i]
        l1, l2 = lines[i + 1], lines[i + 2]
        if name.startswith(("1 ", "2 ")) or not l1.startswith("1 ") or not l2.startswith("2 "):
            i += 1
            continue
        i += 3
        # The visual catalogue includes old rocket stages and breakup debris;
        # those are not satellites and would just add clutter.
        if _DEBRIS_RE.search(name.upper()):
            continue
        if group == "stations" and name.upper() not in _PRIMARY_STATIONS:
            continue
        try:
            norad = int(l1[2:7])
        except Exception:
            continue
        out.append((name, l1, l2, norad, group))
    return out


async def _fetch_group(client, group):
    r = await client.get(TLE_URL.format(group=group))
    r.raise_for_status()
    return r.text


async def _refresh():
    global _catalog, _catalog_at, _last_try, _last_error
    now = time.time()
    _last_try = now
    headers = {
        "User-Agent": "Skyward/1.0 (local flight map)",
        "Accept": "text/plain,*/*",
    }
    try:
        async with httpx.AsyncClient(timeout=25.0, headers=headers, follow_redirects=True) as client:
            texts = await asyncio.gather(
                *[_fetch_group(client, group) for group, _ in GROUPS],
                return_exceptions=True,
            )
        parsed = []
        errors = []
        for (group, _), text in zip(GROUPS, texts):
            if isinstance(text, Exception):
                errors.append(str(text))
                continue
            parsed.extend(_parse_tle(text, group))
        if not parsed:
            raise RuntimeError(errors[0] if errors else "no TLE data returned")

        seen = set()
        catalog = []
        for name, l1, l2, norad, group in parsed:
            if norad in seen:
                continue  # ISS and its docked modules can appear in both groups
            seen.add(norad)
            if Satrec is None:
                continue
            try:
                sat = Satrec.twoline2rv(l1, l2, WGS72)
            except Exception:
                continue
            catalog.append({
                "name": name,
                "kind": _sat_kind(name, group),
                "group": group,
                "norad": norad,
                "sat": sat,
            })
        if not catalog:
            raise RuntimeError(errors[0] if errors else "no usable TLE records")
        catalog.sort(key=lambda s: (0 if s["kind"] == "Space station" else 1, s["name"]))
        _catalog = catalog
        _catalog_at = now
        _last_error = "; ".join(errors) if errors else None
    except Exception as exc:
        _last_error = str(exc)
        # Keep the previous catalog (and its positions) on a failed refresh;
        # stale orbits are much better than an empty sky.
        if not _catalog:
            _catalog_at = 0


async def _ensure_catalog():
    global _lock
    now = time.time()
    if _catalog and now - _catalog_at < CACHE_SECONDS:
        return
    if now - _last_try < RETRY_SECONDS:
        return
    if _lock is None:
        _lock = asyncio.Lock()
    async with _lock:
        # Another request may have refreshed while this one waited.
        if _catalog and time.time() - _catalog_at < CACHE_SECONDS:
            return
        if time.time() - _last_try < RETRY_SECONDS:
            return
        await _refresh()


def _propagate(item, jd, fr):
    if Satrec is None:
        return None
    e, r, v = item["sat"].sgp4(jd, fr)
    if e != 0 or not r:
        return None
    # ECI -> Earth-fixed. The spherical latitude is plenty for a map marker;
    # the altitude is height above the mean Earth radius.
    theta = gstime(jd + fr)
    lon = (math.atan2(r[1], r[0]) - theta) * _DEG
    lon = (lon + 540.0) % 360.0 - 180.0
    lat = math.atan2(r[2], math.hypot(r[0], r[1])) * _DEG
    alt_km = math.sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]) - EARTH_RADIUS_KM
    speed_km_s = math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2])
    return {
        "lat": round(lat, 4),
        "lon": round(lon, 4),
        "altitude_m": round(alt_km * 1000.0),
        "velocity_mps": round(speed_km_s * 1000.0),
        "orbit": _orbit_name(alt_km),
        "period_min": round(2.0 * math.pi / item["sat"].no_kozai, 1),
        "inclination_deg": round(item["sat"].inclo * _DEG, 2),
    }


def _look_angles(item, epoch, observer_lat, observer_lon):
    """Elevation/azimuth of one satellite from a ground observer.

    Returns ``(elevation_deg, azimuth_deg)`` or None when SGP4 cannot
    propagate the object. The observer is treated as a sphere at sea level,
    which is accurate enough for a pass planner and avoids pulling in a
    geodesy dependency.
    """
    if Satrec is None or gstime is None:
        return None
    jd_whole = 2440587.5 + float(epoch) / 86400.0
    jd = int(jd_whole)
    fr = jd_whole - jd
    error, r, _v = item["sat"].sgp4(jd, fr)
    if error != 0 or not r:
        return None
    theta = gstime(jd + fr)
    lat = math.radians(float(observer_lat))
    lon = math.radians(float(observer_lon))
    cos_lat, sin_lat = math.cos(lat), math.sin(lat)
    cos_lon, sin_lon = math.cos(lon), math.sin(lon)
    # Rotate the satellite from ECI into ECEF, then subtract the observer's
    # ECEF position. Rotating the observer the other way looks tempting but
    # puts the observer on the wrong side of the Earth and stretches every
    # pass into a 40-minute visibility window.
    sat_x = r[0] * math.cos(theta) + r[1] * math.sin(theta)
    sat_y = -r[0] * math.sin(theta) + r[1] * math.cos(theta)
    sat_z = r[2]
    ox = EARTH_RADIUS_KM * cos_lat * cos_lon
    oy = EARTH_RADIUS_KM * cos_lat * sin_lon
    oz = EARTH_RADIUS_KM * sin_lat
    dx, dy, dz = sat_x - ox, sat_y - oy, sat_z - oz
    east = -sin_lon * dx + cos_lon * dy
    north = -sin_lat * cos_lon * dx - sin_lat * sin_lon * dy + cos_lat * dz
    up = cos_lat * cos_lon * dx + cos_lat * sin_lon * dy + sin_lat * dz
    distance = math.sqrt(dx * dx + dy * dy + dz * dz) or 1.0
    elevation = math.degrees(math.asin(max(-1.0, min(1.0, up / distance))))
    azimuth = math.degrees(math.atan2(east, north)) % 360.0
    return elevation, azimuth


def _iso_epoch(epoch):
    try:
        return datetime.fromtimestamp(float(epoch), tz=timezone.utc).isoformat()
    except (TypeError, ValueError, OSError):
        return None


def _find_item(norad=None):
    if norad is not None:
        value = str(norad).strip().upper()
        for item in _catalog:
            if str(item["norad"]) == value or item["name"].upper() == value:
                return item
        # Allow an alias such as ISS or TIANGONG.
        for item in _catalog:
            if value in [a.upper() for a in _aliases(item["name"])]:
                return item
    for item in _catalog:
        if item["kind"] == "Space station":
            return item
    return _catalog[0] if _catalog else None


def _compute_passes(item, lat, lon, hours, min_elevation, step):
    now = time.time()
    samples = []
    t = now
    end = now + hours * 3600.0
    while t <= end:
        angles = _look_angles(item, t, lat, lon)
        if angles is not None:
            samples.append((t, angles[0], angles[1]))
        t += step

    runs = []
    run = []
    for sample in samples:
        if sample[1] >= min_elevation:
            run.append(sample)
        elif run:
            runs.append(run)
            run = []
    if run:
        runs.append(run)

    passes = []
    for run in runs:
        peak = max(run, key=lambda s: s[1])
        # If a pass begins or ends inside the first/last sample, the sampled
        # boundary is a little conservative; it is still accurate to the step.
        start = run[0][0]
        finish = run[-1][0]
        passes.append({
            "start": int(start),
            "start_iso": _iso_epoch(start),
            "rise_azimuth": round(run[0][2], 1),
            "peak": int(peak[0]),
            "peak_iso": _iso_epoch(peak[0]),
            "max_elevation": round(peak[1], 1),
            "peak_azimuth": round(peak[2], 1),
            "end": int(finish),
            "end_iso": _iso_epoch(finish),
            "set_azimuth": round(run[-1][2], 1),
            "duration_sec": max(1, int(finish - start)),
        })
    return passes


async def passes(norad=None, lat=None, lon=None, hours=24, min_elevation=10, step=60):
    """Predict visible passes for one catalogued satellite.

    The browser supplies its home position. No network call is needed beyond
    the normal TLE refresh, so this works offline once the orbit catalog is
    cached.
    """
    await _ensure_catalog()
    item = _find_item(norad)
    if item is None:
        return {"available": False, "error": "satellite catalog is empty"}
    try:
        lat = float(lat)
        lon = float(lon)
    except (TypeError, ValueError):
        return {"available": False, "error": "observer latitude/longitude required"}
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return {"available": False, "error": "invalid observer position"}
    try:
        hours = max(1.0, min(float(hours or 24), 48.0))
        min_elevation = max(0.0, min(float(min_elevation or 10), 80.0))
        step = max(15, min(int(step or 60), 120))
    except (TypeError, ValueError):
        hours, min_elevation, step = 24.0, 10.0, 60
    found = _compute_passes(item, lat, lon, hours, min_elevation, step)
    return {
        "available": True,
        "satellite": item["name"],
        "norad_id": item["norad"],
        "kind": item["kind"],
        "observer": {"lat": lat, "lon": lon},
        "hours": hours,
        "min_elevation": min_elevation,
        "passes": found[:12],
        "source": "CelesTrak TLE · SGP4",
        "generated": int(time.time()),
    }


async def get():
    """Return the current position of every catalogued spacecraft."""
    await _ensure_catalog()
    now = time.time()
    jd_whole = 2440587.5 + now / 86400.0
    jd = int(jd_whole)
    fr = jd_whole - jd
    satellites = []
    for item in _catalog:
        pos = _propagate(item, jd, fr)
        if not pos:
            continue
        satellites.append({
            "id": str(item["norad"]),
            "norad_id": item["norad"],
            "name": item["name"],
            "aliases": _aliases(item["name"]),
            "kind": item["kind"],
            "group": item["group"],
            **pos,
        })
    satellites.sort(key=lambda s: (0 if s["kind"] == "Space station" else 1, s["name"]))
    age = int(now - _catalog_at) if _catalog_at else None
    return {
        "updated": int(_catalog_at) if _catalog_at else None,
        "count": len(satellites),
        "satellites": satellites,
        "source": "CelesTrak TLE · SGP4",
        "cache_age": age,
        "stale": bool(_last_error and _catalog),
        "error": _last_error,
    }
