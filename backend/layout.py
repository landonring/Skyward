"""Airport ground layout from OpenStreetMap (Overpass API).

Returns simplified aeroway geometry (runways, taxiways, aprons, terminals, …)
for rendering the green ATC-chart-style diagram. Cached to disk per airport.
"""
import json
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


def _query(lat, lon, radius=5000):
    return (
        "[out:json][timeout:25];"
        '(way["aeroway"](around:%d,%f,%f);'
        'relation["aeroway"="aerodrome"](around:%d,%f,%f););'
        "out geom;" % (radius, lat, lon, radius, lat, lon)
    )


async def _fetch_overpass(q):
    last = None
    async with httpx.AsyncClient(timeout=45.0,
                                 headers={"User-Agent": config.USER_AGENT}) as c:
        for host in config.OVERPASS_HOSTS:
            try:
                r = await c.post(host, data={"data": q})
                if r.status_code == 200:
                    return r.json()
                last = "status %s" % r.status_code
            except Exception as e:  # noqa: BLE001
                last = str(e)
    raise RuntimeError("Overpass unavailable (%s)" % last)


def _simplify(data):
    ways = []
    for el in data.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = el.get("tags", {})
        kind = tags.get("aeroway")
        if kind not in _KEEP:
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
    return ways


async def get_layout(ident):
    ident = (ident or "").strip().upper()
    cp = _cache_path(ident)
    if cp.exists():
        try:
            return json.loads(cp.read_text())
        except Exception:  # noqa: BLE001
            pass

    ap = await airport_db.get(ident)
    if not ap:
        return {"error": "unknown airport", "ways": []}

    try:
        raw = await _fetch_overpass(_query(ap["lat"], ap["lon"]))
        ways = _simplify(raw)
    except Exception as e:  # noqa: BLE001
        # Fall back to runway centerlines from OurAirports if OSM fails.
        ways = _runway_fallback(ap)
        result = {"center": [ap["lon"], ap["lat"]], "ways": ways,
                  "name": ap["name"], "ident": ident, "source": "ourairports",
                  "error": str(e)}
        return result

    # Add OurAirports runway centerlines if OSM had none (rare small fields).
    if not any(w["aeroway"] == "runway" for w in ways):
        ways = _runway_fallback(ap) + ways

    result = {"center": [ap["lon"], ap["lat"]], "ways": ways,
              "name": ap["name"], "ident": ident, "source": "osm"}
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
