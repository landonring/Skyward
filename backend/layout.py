"""Airport ground layout from OpenStreetMap (Overpass API).

Returns simplified aeroway geometry (runways, taxiways, aprons, terminals, …)
for the 2D chart diagram and the data-driven 3D airport generator. The 3D
generator also reads optional tags: width, height, heading/direction and
aircraft (gates), plus hangars and control towers when OSM has them.
Cached to disk per airport.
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
    "hangar", "tower",
}

LAYOUT_VERSION = 3
_READABLE_VERSIONS = (2, 3)


def _cache_path(ident):
    return config.CACHE_DIR / ("layout_%s.json" % ident.upper())


# One lock per airport prevents a burst of panel opens from launching the same
# slow Overpass query several times. Failed/fallback results are cached briefly
# so an Overpass outage doesn't cost every visitor a timeout.
_locks = {}
_fallback = {}       # ident -> (fetched_at, result)
_FALLBACK_TTL = 300
_refreshing = set()  # idents whose old v2 cache is being refreshed in background
_bg_tasks = set()


def _lock_for(ident):
    lock = _locks.get(ident)
    if lock is None:
        lock = _locks[ident] = asyncio.Lock()
    return lock


async def _refresh_old_cache(ident):
    """Refetch an old-version cache in the background so new layout fields
    (terminals, hangars, towers, hold bars) arrive without blocking the first
    response. Failures are silent: the old cache stays valid."""
    try:
        ap = await airport_db.get(ident)
        if not ap:
            return
        async with _lock_for(ident):
            cp = _cache_path(ident)
            try:
                cur = json.loads(cp.read_text()) if cp.exists() else None
            except Exception:  # noqa: BLE001
                cur = None
            if cur is not None and cur.get("v") == LAYOUT_VERSION:
                return
            raw = await asyncio.wait_for(
                _fetch_overpass(_query(ap["lat"], ap["lon"])), timeout=150.0
            )
            ways, gates = _simplify(raw)
            if not any(w["aeroway"] == "runway" for w in ways):
                ways = _runway_fallback(ap) + ways
            result = {"v": LAYOUT_VERSION, "center": [ap["lon"], ap["lat"]], "ways": ways,
                      "gates": gates, "name": ap["name"], "ident": ident, "source": "osm"}
            config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
            cp.write_text(json.dumps(result))
    except Exception:  # noqa: BLE001
        pass
    finally:
        _refreshing.discard(ident)


def _schedule_refresh(ident):
    if ident in _refreshing:
        return
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        return
    _refreshing.add(ident)
    task = loop.create_task(_refresh_old_cache(ident))
    _bg_tasks.add(task)
    task.add_done_callback(_bg_tasks.discard)


def _query(lat, lon, radius=5000):
    return (
        "[out:json][timeout:25];"
        '(way["aeroway"](around:%d,%f,%f);'
        'way["building"~"^(terminal|hangar)$"](around:%d,%f,%f);'
        'way["man_made"="tower"]["tower:type"="control"](around:%d,%f,%f);'
        'node["aeroway"~"gate|parking_position|holding_position|tower"](around:%d,%f,%f);'
        'node["man_made"="tower"]["tower:type"="control"](around:%d,%f,%f);'
        'relation["aeroway"="aerodrome"](around:%d,%f,%f););'
        "out geom;" % ((radius, lat, lon) * 6)
    )


def _extra_tags(tags):
    """Optional 3D-generator hints, kept only when OSM has them."""
    extra = {}
    for src, dst in (("width", "width"), ("height", "height"),
                     ("building:levels", "levels"), ("levels", "levels")):
        v = tags.get(src)
        if v:
            extra[dst] = v
    heading = tags.get("heading") or tags.get("direction")
    if heading:
        extra["heading"] = heading
    aircraft = (tags.get("aircraft") or tags.get("max_aircraft")
                or tags.get("aircraft:size") or tags.get("size"))
    if aircraft:
        extra["aircraft"] = aircraft
    return extra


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


def _kind(tags):
    """Map OSM tags to one layout kind (aeroway, terminal/hangar building,
    or a control tower)."""
    kind = tags.get("aeroway")
    if tags.get("man_made") == "tower" and tags.get("tower:type") == "control":
        return "tower"
    if kind in _KEEP:
        return kind
    bld = tags.get("building")
    if bld in ("terminal", "hangar"):
        return bld
    return kind


def _simplify(data):
    ways, gates = [], []
    for el in data.get("elements", []):
        tags = el.get("tags", {})
        kind = _kind(tags)
        if el.get("type") == "node":
            # Gates and stand positions are nodes: keep them as points so the
            # scope can label where each aircraft is parked. Holding-position
            # and control-tower nodes become single-point layout features.
            if el.get("lat") is None:
                continue
            if kind in ("gate", "parking_position"):
                g = {
                    "kind": kind,
                    "ref": tags.get("ref") or tags.get("name") or "",
                    "terminal": tags.get("terminal") or tags.get("concourse"),
                    "lat": el["lat"], "lon": el["lon"],
                }
                g.update(_extra_tags(tags))
                gates.append(g)
            elif kind in ("holding_position", "tower"):
                w = {
                    "aeroway": kind,
                    "ref": tags.get("ref"),
                    "name": tags.get("name"),
                    "surface": None,
                    "coords": [[el["lon"], el["lat"]]],
                }
                w.update(_extra_tags(tags))
                ways.append(w)
            continue
        if el.get("type") != "way" or kind not in _KEEP:
            continue
        geom = el.get("geometry") or []
        coords = [[p["lon"], p["lat"]] for p in geom]
        if len(coords) < 2:
            continue
        w = {
            "aeroway": kind,
            "ref": tags.get("ref"),
            "name": tags.get("name"),
            "surface": tags.get("surface"),
            "coords": coords,
        }
        w.update(_extra_tags(tags))
        ways.append(w)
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
    # no gate list; refetch those so every field gets the new geometry. Older
    # v2 layouts stay readable (the 3D generator derives what they lack).
    if cached is not None and cached.get("v") in _READABLE_VERSIONS:
        if cached.get("v") != LAYOUT_VERSION:
            _schedule_refresh(ident)
        return cached

    ap = await airport_db.get(ident)
    if not ap:
        return {"error": "unknown airport", "ways": []}

    async with _lock_for(ident):
        # Re-check after waiting: another request may have filled the cache.
        cached = read_disk()
        if cached is not None and cached.get("v") in _READABLE_VERSIONS:
            if cached.get("v") != LAYOUT_VERSION:
                _schedule_refresh(ident)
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
            result = {"v": LAYOUT_VERSION, "center": [ap["lon"], ap["lat"]], "ways": ways,
                      "gates": gates,
                      "name": ap["name"], "ident": ident, "source": "ourairports",
                      "error": str(e)}
            _fallback[ident] = (time.time(), result)
            return result

        # Add OurAirports runway centerlines if OSM had none (rare small fields).
        if not any(w["aeroway"] == "runway" for w in ways):
            ways = _runway_fallback(ap) + ways

        result = {"v": LAYOUT_VERSION, "center": [ap["lon"], ap["lat"]], "ways": ways,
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
