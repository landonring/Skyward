"""Global airport database (OurAirports, public domain).

Downloads airports.csv + runways.csv once to backend/cache/, parses them into
memory, and serves search + lookup. ~85k airports. Lazy-loaded on first use.
"""
import csv
import time
import asyncio
import httpx

from . import config

_airports = []      # list of dicts
_by_ident = {}      # ident -> dict
_runways = {}       # ident -> [runway dicts]
_loaded = False
_lock = asyncio.Lock()
_retry_at = 0.0
_load_error = None


async def _download(url, dest):
    if dest.exists() and dest.stat().st_size > 1000:
        return
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    async with httpx.AsyncClient(timeout=60.0, follow_redirects=True,
                                 headers={"User-Agent": config.USER_AGENT}) as c:
        r = await c.get(url)
        r.raise_for_status()
        dest.write_bytes(r.content)


def _f(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _parse():
    global _airports, _by_ident, _runways
    ap_path = config.CACHE_DIR / "airports.csv"
    rw_path = config.CACHE_DIR / "runways.csv"

    airports = []
    by_ident = {}
    with open(ap_path, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            lat, lon = _f(row.get("latitude_deg")), _f(row.get("longitude_deg"))
            ident = (row.get("ident") or "").strip()
            if lat is None or lon is None or not ident:
                continue
            rec = {
                "ident": ident,
                "type": row.get("type"),
                "name": row.get("name"),
                "lat": lat, "lon": lon,
                "elevation_ft": _f(row.get("elevation_ft")),
                "country": row.get("iso_country"),
                "region": row.get("iso_region"),
                "municipality": row.get("municipality"),
                "icao": (row.get("icao_code") or ident).strip(),
                "iata": (row.get("iata_code") or "").strip(),
                "gps": (row.get("gps_code") or "").strip(),
                "local": (row.get("local_code") or "").strip(),
            }
            airports.append(rec)
            by_ident[ident.upper()] = rec

    runways = {}
    with open(rw_path, newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            ident = (row.get("airport_ident") or "").strip().upper()
            if not ident or row.get("closed") == "1":
                continue
            le = (_f(row.get("le_latitude_deg")), _f(row.get("le_longitude_deg")))
            he = (_f(row.get("he_latitude_deg")), _f(row.get("he_longitude_deg")))
            runways.setdefault(ident, []).append({
                "le_ident": row.get("le_ident"), "he_ident": row.get("he_ident"),
                "le": le if None not in le else None,
                "he": he if None not in he else None,
                "length_ft": _f(row.get("length_ft")),
                "width_ft": _f(row.get("width_ft")),
                "surface": row.get("surface"),
                "heading": _f(row.get("le_heading_degT")),
            })

    _airports, _by_ident, _runways = airports, by_ident, runways


async def ensure_loaded():
    global _loaded, _retry_at, _load_error
    if _loaded:
        return
    if time.time() < _retry_at:
        raise RuntimeError(_load_error or "airport database unavailable")
    async with _lock:
        if _loaded:
            return
        try:
            await asyncio.gather(
                _download(config.OURAIRPORTS_AIRPORTS, config.CACHE_DIR / "airports.csv"),
                _download(config.OURAIRPORTS_RUNWAYS, config.CACHE_DIR / "runways.csv"),
            )
            await asyncio.get_running_loop().run_in_executor(None, _parse)
            _loaded = True
            _retry_at = 0.0
            _load_error = None
        except Exception as e:  # noqa: BLE001
            _retry_at = time.time() + 60
            _load_error = "airport database download failed: %s" % e
            raise


# Rank: bigger airports and better ident matches first.
_TYPE_RANK = {
    "large_airport": 0, "medium_airport": 1, "small_airport": 2,
    "seaplane_base": 3, "heliport": 4, "closed": 9, "balloonport": 5,
}


async def search(q, limit=12):
    await ensure_loaded()
    q = (q or "").strip().lower()
    if not q:
        return []
    out = []
    for a in _airports:
        ident = a["ident"].lower()
        icao = (a["icao"] or "").lower()
        iata = (a["iata"] or "").lower()
        name = (a["name"] or "").lower()
        muni = (a["municipality"] or "").lower()
        score = None
        if q == ident or q == icao or q == iata:
            score = 0
        elif ident.startswith(q) or icao.startswith(q) or iata == q:
            score = 1
        elif name.startswith(q) or muni.startswith(q):
            score = 2
        elif q in name or q in muni:
            score = 3
        if score is None:
            continue
        out.append((score, _TYPE_RANK.get(a["type"], 6), a))
    out.sort(key=lambda t: (t[0], t[1], a_len(t[2])))
    return [a for _, _, a in out[:limit]]


def a_len(a):
    return len(a["name"] or "")


async def nearby(lamin, lamax, lomin, lomax, limit=400):
    await ensure_loaded()
    out = [a for a in _airports
           if a["type"] != "closed" and lamin <= a["lat"] <= lamax and lomin <= a["lon"] <= lomax]
    out.sort(key=lambda a: _TYPE_RANK.get(a["type"], 6))
    return out[:limit]


def _distance_nm(lat1, lon1, lat2, lon2):
    """Great-circle distance in nautical miles."""
    import math
    r = 3440.065
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(h), math.sqrt(max(0.0, 1 - h)))


async def nearest(lat, lon, limit=8, max_nm=350):
    """Closest fields to a live position, with their distance in nm.

    Used by the flight tracker to answer "which airport is this aircraft at or
    approaching?" without pulling the full airport list into the browser.
    """
    await ensure_loaded()
    if lat is None or lon is None:
        return []
    out = []
    for a in _airports:
        if a.get("type") == "closed" or a.get("lat") is None or a.get("lon") is None:
            continue
        d = _distance_nm(lat, lon, a["lat"], a["lon"])
        if d <= max_nm:
            out.append((d, a))
    out.sort(key=lambda item: (item[0], _TYPE_RANK.get(item[1]["type"], 6)))
    return [dict(a, distance_nm=round(d, 1)) for d, a in out[:max(1, limit)]]


def is_loaded():
    return _loaded


async def get(ident):
    await ensure_loaded()
    a = _by_ident.get((ident or "").strip().upper())
    if not a:
        return None
    rec = dict(a)
    rec["runways"] = _runways.get(a["ident"].upper(), [])
    return rec


async def get_any(code):
    """Look a field up by ICAO ident or IATA code (routes use both)."""
    await ensure_loaded()
    code = (code or "").strip().upper()
    if not code:
        return None
    a = _by_ident.get(code)
    if not a:
        for rec in _airports:
            if (rec.get("iata") or "").upper() == code:
                a = rec
                break
    if not a:
        return None
    out = dict(a)
    out["runways"] = _runways.get(a["ident"].upper(), [])
    return out


async def count():
    await ensure_loaded()
    return len(_airports)
