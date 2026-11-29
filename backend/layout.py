"""Airport ground layout from OpenStreetMap (Overpass API).

Returns simplified aeroway geometry (runways, taxiways, aprons, terminals, …)
for rendering the green ATC-chart-style diagram. Cached to disk per airport.
"""
import json
import shutil
import subprocess
import time
import asyncio
import httpx

from . import config
from . import airports as airport_db

# aeroway kinds we render (others ignored).
_KEEP = {
    "runway", "taxiway", "taxilane", "apron", "terminal", "aerodrome",
    "stopway", "helipad", "parking_position", "holding_position", "gate",
}


def _cache_path(ident):
    return config.CACHE_DIR / ("layout_%s.json" % ident.upper())


# One lock per airport prevents a burst of panel opens from launching the same
# slow Overpass query several times. Failed/fallback results are cached briefly
# so an Overpass outage doesn't cost every visitor a timeout.
_locks = {}
_fallback = {}       # ident -> (fetched_at, result)
_FALLBACK_TTL = 300


def _lock_for(ident):
    lock = _locks.get(ident)
    if lock is None:
        lock = _locks[ident] = asyncio.Lock()
    return lock


def _query(lat, lon, radius=5000):
    return (
        "[out:json][timeout:25];"
        '(way["aeroway"](around:%d,%f,%f);'
        'node["aeroway"~"gate|parking_position"](around:%d,%f,%f);'
        'relation["aeroway"="aerodrome"](around:%d,%f,%f););'
        "out geom;" % (radius, lat, lon, radius, lat, lon, radius, lat, lon)
    )


def _curl_post(host, q):
    """POST an Overpass query with curl.

    Some Python builds (macOS system Python ships LibreSSL) cannot negotiate
    TLS with the Overpass hosts at all — they answer the handshake with an
    SSL alert while curl on the same machine works fine. Using curl first is
    also the only way to get gates on those installs without shipping a
    custom OpenSSL.
    """
    curl = shutil.which("curl")
    if not curl:
        return None
    try:
        p = subprocess.run(
            [curl, "-sS", "--max-time", "115", "-X", "POST", host,
             "-H", "User-Agent: " + config.USER_AGENT,
             "--data-urlencode", "data=" + q],
            capture_output=True, timeout=125)
        if p.returncode == 0 and p.stdout:
            return json.loads(p.stdout)
    except Exception:  # noqa: BLE001 - fall through to httpx
        return None
    return None


async def _fetch_overpass(q):
    last = None
    # Big hubs take the main instance half a minute to index; a short read
    # timeout turns that into a bogus "Overpass unavailable" and a gate-less
    # field. The result is cached to disk, so waiting once is worth it.
    loop = asyncio.get_running_loop()
    for host in config.OVERPASS_HOSTS:
        data = await loop.run_in_executor(None, _curl_post, host, q)
        if data:
            return data
        try:
            async with httpx.AsyncClient(
                    timeout=httpx.Timeout(60.0, connect=8.0),
                    headers={"User-Agent": config.USER_AGENT}) as c:
                r = await c.post(host, data={"data": q})
                if r.status_code == 200:
                    return r.json()
                last = "status %s" % r.status_code
        except Exception as e:  # noqa: BLE001
            last = str(e)
    raise RuntimeError("Overpass unavailable (%s)" % (last or "no response"))


def _simplify(data):
    ways, gates = [], []
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        kind = tags.get("aeroway")
        if el.get("type") == "node":
            # Gates and stand positions are nodes, not ways: keep them as points
            # so the scope can label where each aircraft is parked.
            if kind in ("gate", "parking_position") and el.get("lat") is not None:
                gates.append({
                    "kind": kind,
                    "ref": tags.get("ref") or tags.get("name") or "",
                    "terminal": tags.get("terminal") or tags.get("concourse"),
                    "lat": el["lat"], "lon": el["lon"],
                })
            continue
        if el.get("type") != "way" or kind not in _KEEP:
            continue
        geom = el.get("geometry") or []
        coords = [[p["lon"], p["lat"]] for p in geom]
        if len(coords) < 2:
            continue
        ways.append({
            "aeroway": kind,
            "ref": tags.get("ref"),
            "name": tags.get("name"),
            "surface": tags.get("surface"),
            "coords": coords,
        })
    gates.sort(key=lambda g: (g["ref"] or "zzz", g["kind"]))
    return ways, gates[:1200]


async def get_layout(ident):
    ident = (ident or "").strip().upper()
    cp = _cache_path(ident)

    def read_disk():
        if not cp.exists():
            return None
        try:
            return json.loads(cp.read_text())
        except Exception:  # noqa: BLE001
            return None

    cached = read_disk()
    # Layouts written before gates were collected have no version marker and
    # no gate list; refetch those so every field gets the new geometry.
    if cached is not None and cached.get("v") == 2:
        return cached

    ap = await airport_db.get(ident)
    if not ap:
        return {"error": "unknown airport", "ways": []}

    async with _lock_for(ident):
        # Re-check after waiting: another request may have filled the cache.
        cached = read_disk()
        if cached is not None and cached.get("v") == 2:
            return cached
        fb = _fallback.get(ident)
        if fb and time.time() - fb[0] < _FALLBACK_TTL:
            return fb[1]

        try:
            raw = await asyncio.wait_for(
                _fetch_overpass(_query(ap["lat"], ap["lon"])), timeout=150.0
            )
            ways, gates = _simplify(raw)
        except Exception as e:  # noqa: BLE001
            # Fall back to runway centerlines from OurAirports if OSM fails.
            ways, gates = _runway_fallback(ap), []
            result = {"v": 2, "center": [ap["lon"], ap["lat"]], "ways": ways,
                      "gates": gates,
                      "name": ap["name"], "ident": ident, "source": "ourairports",
                      "error": str(e)}
            _fallback[ident] = (time.time(), result)
            return result

        # Add OurAirports runway centerlines if OSM had none (rare small fields).
        if not any(w["aeroway"] == "runway" for w in ways):
            ways = _runway_fallback(ap) + ways

        result = {"v": 2, "center": [ap["lon"], ap["lat"]], "ways": ways,
                  "gates": gates,
                  "name": ap["name"], "ident": ident, "source": "osm"}
        _fallback.pop(ident, None)
        config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
        try:
            cp.write_text(json.dumps(result))
        except Exception:  # noqa: BLE001
            pass
        return result


def _runway_fallback(ap):
    ways = []
    for rw in ap.get("runways", []):
        if rw.get("le") and rw.get("he"):
            le, he = rw["le"], rw["he"]
            ways.append({
                "aeroway": "runway",
                "ref": "%s/%s" % (rw.get("le_ident") or "", rw.get("he_ident") or ""),
                "name": None, "surface": rw.get("surface"),
                "coords": [[le[1], le[0]], [he[1], he[0]]],
            })
    return ways
