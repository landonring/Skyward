"""Backup live-flight data sources.

When OpenSky fails or is rate-limited, fall back to free community ADS-B
networks (no API key required). They share the readsb / "re-api" JSON shape and
are queried by center point + radius, so we convert the bbox and normalize the
result into the same aircraft schema OpenSky produces (SI units: metres, m/s).
"""
import asyncio
import math
import re
import time

import httpx

from . import config

EMERGENCY_SQUAWKS = {"7500": "Hijack", "7600": "Radio failure", "7700": "General emergency"}

_FT_TO_M = 0.3048
_KT_TO_MS = 0.514444
_FPM_TO_MS = 0.00508

# Free, key-less ADS-B aggregators, tried in order. Easy to extend.
PROVIDERS = [
    {"name": "adsb.lol", "url": "https://api.adsb.lol/v2/point/{lat}/{lon}/{r}"},
    {"name": "airplanes.live", "url": "https://api.airplanes.live/v2/point/{lat}/{lon}/{r}"},
    {"name": "adsb.fi", "url": "https://opendata.adsb.fi/api/v2/lat/{lat}/lon/{lon}/dist/{r}"},
]

# Optional keyed provider (ADSBExchange via RapidAPI). Enabled only if a key is
# set in the environment — a 5th source for those who want it.
_ADSBX_KEY = config._get("ADSBEXCHANGE_RAPIDAPI_KEY", "").strip()


def _center_radius(bbox):
    clat = (bbox[0] + bbox[1]) / 2.0
    clon = (bbox[2] + bbox[3]) / 2.0
    d_lat_nm = (bbox[1] - bbox[0]) / 2.0 * 60.0
    d_lon_nm = (bbox[3] - bbox[2]) / 2.0 * 60.0 * math.cos(math.radians(clat))
    wanted = max(1, int(math.ceil(math.hypot(d_lat_nm, d_lon_nm)) + 1))
    # These community APIs cap point queries at 250 nm. Ask for the cap (and
    # label it in the UI) rather than sending an invalid request; big scopes
    # still show traffic in the central 250 nm.
    return round(clat, 4), round(clon, 4), min(250, wanted), wanted


def _num(v):
    return v if isinstance(v, (int, float)) else None


def parse_readsb(items, bbox):
    out = []
    now = time.time()
    for a in items or []:
        lat, lon = a.get("lat"), a.get("lon")
        if lat is None or lon is None:
            continue
        if bbox and not (bbox[0] <= lat <= bbox[1] and bbox[2] <= lon <= bbox[3]):
            continue
        ab = a.get("alt_baro")
        ground = ab == "ground"
        baro_m = 0.0 if ground else (_num(ab) * _FT_TO_M if _num(ab) is not None else None)
        ag = _num(a.get("alt_geom"))
        geo_m = 0.0 if ground else (ag * _FT_TO_M if ag is not None else None)
        gs = _num(a.get("gs"))
        vr = _num(a.get("baro_rate"))
        if vr is None:
            vr = _num(a.get("geom_rate"))
        sq = a.get("squawk")
        # The community feeds report age in seconds, not epoch timestamps.
        # Keep the real observation time so old positions cannot masquerade as
        # fresh just because the snapshot was received now.
        seen_pos = _num(a.get("seen_pos"))
        seen = _num(a.get("seen"))
        position_time = now - max(0.0, seen_pos) if seen_pos is not None else None
        last_contact = now - max(0.0, seen) if seen is not None else None
        out.append({
            "icao24": (a.get("hex") or "").lower(),
            "callsign": (a.get("flight") or "").strip(),
            # readsb exposes the ICAO type and the tail number; keeping them
            # makes rare types (and registrations) searchable in the UI.
            "type": (str(a.get("t") or "").strip().upper() or None),
            "registration": (str(a.get("r") or "").strip().upper() or None),
            "origin_country": None,
            "lon": lon, "lat": lat,
            "time_position": position_time,
            "last_contact": last_contact,
            "baro_altitude": baro_m, "geo_altitude": geo_m,
            "on_ground": ground,
            "velocity": gs * _KT_TO_MS if gs is not None else None,
            "true_track": _num(a.get("track")),
            "vertical_rate": vr * _FPM_TO_MS if vr is not None else None,
            "squawk": sq, "spi": False,
            "category": a.get("category"),
            "emergency": EMERGENCY_SQUAWKS.get(sq),
        })
    return out


# The community APIs cap one point query at 250 nm. A wide view therefore gets
# a grid of overlapping discs instead of a single circle around its centre —
# otherwise a continental or globe view only ever showed the middle of itself.
_MAX_RADIUS_NM = 250

# These community networks ask for roughly one request per second per client.
# Firing a 45-disc grid at once gets the tail of it throttled — which is what
# leaves whole swathes of a zoomed-out map empty — so every request waits its
# turn per host, and discs are spread across the hosts round-robin.
_RATE_PER_HOST = 1.05
_host_last = {}
_host_locks = {}


async def _gate(name):
    """Space requests to one provider; concurrent callers queue on its lock."""
    lock = _host_locks.get(name)
    if lock is None:
        lock = _host_locks[name] = asyncio.Lock()
    async with lock:
        wait = _host_last.get(name, 0.0) + _RATE_PER_HOST - time.time()
        if wait > 0:
            await asyncio.sleep(wait)
        _host_last[name] = time.time()
MAX_TILES = 90          # discs covering one wide view without gaps
_TILE_CONCURRENCY = 6   # per-host gates below keep the real rate polite
_TILE_TTL = 75.0        # a disc stays usable this long
_TILE_REFRESH = 12      # max discs re-queried per fetch once the view is warm
_TILE_MAX = 700         # cached discs kept (LRU)

# Recent discs, keyed by (lat, lon, radius). A wide view is dozens of 250 nm
# queries; keeping them means panning/zooming and the 20 s poll reuse the work
# instead of re-buying the whole grid — which is what kept the traffic from
# filling in.
_tile_cache = {}        # key -> (fetched_at, [aircraft], source)
_tile_order = []        # keys, oldest use first (LRU trim)

# Busiest airspace on the planet, used for the worldwide fallback when OpenSky
# (the only source that can answer "everything at once") is unavailable.
# Every populated corner of the planet, one 250 nm disc each. The map is fed by
# sweeping this list continuously, so a plane is loaded whether or not it is on
# screen — panning never triggers a fetch.
WORLD_CENTERS = [
    # North America
    (47.4, -122.3),   # Seattle / Pacific NW
    (37.7, -122.4),   # San Francisco
    (34.0, -118.2),   # Los Angeles
    (32.8, -96.8),    # Dallas
    (29.9, -95.3),    # Houston
    (41.9, -87.6),    # Chicago
    (40.7, -74.0),    # New York
    (33.6, -84.4),    # Atlanta
    (25.8, -80.3),    # Miami
    (39.9, -105.0),   # Denver
    (45.5, -73.6),    # Montreal
    (49.2, -123.2),   # Vancouver
    (19.4, -99.1),    # Mexico City
    (18.5, -69.9),    # Dominican Republic / Caribbean
    (9.0, -79.5),     # Panama
    # South America
    (-23.4, -46.5),   # São Paulo
    (-34.8, -58.5),   # Buenos Aires
    (-12.0, -77.0),   # Lima
    (4.7, -74.1),     # Bogotá
    (-33.4, -70.8),   # Santiago
    # Europe
    (51.5, -0.1),     # London
    (50.0, 8.6),      # Frankfurt
    (48.9, 2.4),      # Paris
    (40.4, -3.7),     # Madrid
    (41.9, 12.5),     # Rome
    (52.3, 4.8),      # Amsterdam
    (59.3, 18.1),     # Stockholm
    (55.8, 37.6),     # Moscow
    (45.5, 9.2),      # Milan
    (41.0, 29.0),     # Istanbul
    # Middle East / Africa
    (25.2, 55.3),     # Dubai
    (24.7, 46.7),     # Riyadh
    (30.1, 31.4),     # Cairo
    (6.5, 3.4),       # Lagos
    (-1.3, 36.8),     # Nairobi
    (-26.1, 28.2),    # Johannesburg
    (-33.9, 18.4),    # Cape Town
    # Asia
    (19.1, 72.9),     # Mumbai
    (28.6, 77.2),     # Delhi
    (13.1, 80.3),     # Chennai
    (22.5, 88.4),     # Kolkata
    (1.4, 103.9),     # Singapore
    (13.9, 100.6),    # Bangkok
    (22.3, 114.2),    # Hong Kong
    (31.2, 121.5),    # Shanghai
    (35.7, 139.8),    # Tokyo
    (37.5, 127.0),    # Seoul
    (25.1, 121.6),    # Taipei
    (14.5, 121.0),    # Manila
    # Oceania
    (-33.9, 151.2),   # Sydney
    (-27.4, 153.0),   # Brisbane
    (-37.8, 144.9),   # Melbourne
    (-31.9, 115.9),   # Perth
]


def _clip(rows, bbox):
    """Keep only the contacts inside the rectangle that was asked for."""
    if not bbox:
        return rows
    lamin, lamax, lomin, lomax = bbox
    return [a for a in rows
            if lamin <= a["lat"] <= lamax and lomin <= a["lon"] <= lomax]


def _cache_put(key, rows, source):
    _tile_cache[key] = (time.time(), rows, source)
    try:
        _tile_order.remove(key)
    except ValueError:
        pass
    _tile_order.append(key)
    while len(_tile_order) > _TILE_MAX:
        old = _tile_order.pop(0)
        _tile_cache.pop(old, None)


def _tile_grid(bbox, radius_nm=_MAX_RADIUS_NM, max_tiles=MAX_TILES):
    """Overlapping circle centres that cover `bbox`, at most `max_tiles` of
    them. With too large an area the spacing is widened so the whole view is
    still sampled evenly rather than only its middle."""
    lamin, lamax, lomin, lomax = bbox
    lamin, lamax = max(-85.0, lamin), min(85.0, lamax)
    if lamax <= lamin or lomax <= lomin:
        return []
    step_lat = radius_nm / 60.0 * 1.35          # ~30% overlap between discs
    mid = (lamin + lamax) / 2.0
    coslat = max(0.2, math.cos(math.radians(mid)))
    for _ in range(12):
        step_lon = step_lat / coslat
        n_lat = max(1, math.ceil((lamax - lamin) / step_lat))
        n_lon = max(1, math.ceil((lomax - lomin) / step_lon))
        if n_lat * n_lon <= max_tiles:
            break
        step_lat *= 1.22
    n_lat = min(n_lat, max_tiles)
    n_lon = min(n_lon, max(1, max_tiles // n_lat))
    lats = [min(85.0, max(-85.0, lamin + step_lat * (i + 0.5))) for i in range(n_lat)]
    lons = [lomin + step_lon * (j + 0.5) for j in range(n_lon)]
    return [(round(la, 4), round(lo, 4)) for la in lats for lo in lons]


# adsb.lol allows ~500 requests/day without a key. The disc sweep is only a
# fallback for when OpenSky's worldwide call is unavailable, so it must not be
# allowed to burn the whole daily budget in a few minutes.
_DAILY_BUDGET = 420
_usage_day = time.strftime("%Y-%m-%d")
_usage_count = 0


def budget_left():
    global _usage_day, _usage_count
    today = time.strftime("%Y-%m-%d")
    if today != _usage_day:
        _usage_day, _usage_count = today, 0
    return max(0, _DAILY_BUDGET - _usage_count)


def _spend(n=1):
    global _usage_count
    _usage_count += n


async def _fetch_point(c, lat, lon, r, bbox, prefer=None, force=False, max_age=_TILE_TTL):
    """One point query: the provider that last worked first, then the rest."""
    key = (round(lat, 2), round(lon, 2), int(r))
    hit = _tile_cache.get(key)
    if not force and hit and time.time() - hit[0] < max_age:
        return _clip(hit[1], bbox), hit[2]
    if budget_left() <= 0:
        return None
    order = list(PROVIDERS)
    if prefer:
        order.sort(key=lambda p: 0 if p["name"] == prefer else 1)
    for p in order:
        try:
            url = p["url"].format(lat=lat, lon=lon, r=r)
            await _gate(p["name"])
            _spend()
            resp = await c.get(url)
            if resp.status_code == 429:
                # One retry behind the rate gate: the disc would otherwise drop
                # out of the merged picture and leave a hole in the view.
                await _gate(p["name"])
                resp = await c.get(url)
            if resp.status_code != 200:
                continue
            # Store the disc unclipped: the same disc serves many viewports.
            payload = resp.json() or {}
            # adsb.lol and airplanes.live use "ac"; adsb.fi uses "aircraft".
            parsed = parse_readsb(payload.get("ac") or payload.get("aircraft") or [], None)
            if parsed:
                _cache_put(key, parsed, p["name"])
                return _clip(parsed, bbox), p["name"]
        except Exception:  # noqa: BLE001
            continue
    # An intermittent community API must not erase the last good regional
    # picture. The rows still carry their real position times, so the client
    # ages them correctly instead of treating them as fresh.
    if hit:
        return _clip(hit[1], bbox), hit[2]
    return None


async def _tiled(c, centres, bbox, state, on_partial=None, force=False, max_age=_TILE_TTL):
    """Query several centres concurrently and merge by ICAO24.

    Warm discs are served from cache; only the stalest few are re-queried, so
    a big view stays complete while the request rate stays polite. `on_partial`
    is handed the merge after each disc, so the screen fills in as the grid
    completes instead of arriving in one lump (or looking patchy meanwhile).
    """
    sem = asyncio.Semaphore(_TILE_CONCURRENCY)
    merged = {}
    now = time.time()
    last_push = [0.0]

    def push(force=False):
        if not on_partial:
            return
        if not force and time.time() - last_push[0] < 1.2:
            return
        last_push[0] = time.time()
        try:
            on_partial(_clip(list(merged.values()), bbox))
        except Exception:  # noqa: BLE001
            pass

    warm, stale = [], []
    for pt in centres:
        key = (round(pt[0], 2), round(pt[1], 2), _MAX_RADIUS_NM)
        hit = _tile_cache.get(key)
        if not force and hit and now - hit[0] < max_age:
            warm.append(hit)
        else:
            stale.append((pt, now - hit[0] if hit else 1e9))

    # Uncached discs first, and within those the ones nearest the centre of the
    # view: it fills outward from what you are looking at instead of growing
    # stripes from one edge.
    if bbox:
        clat = (bbox[0] + bbox[1]) / 2.0
        clon = (bbox[2] + bbox[3]) / 2.0
        stale.sort(key=lambda t: (-t[1], (t[0][0] - clat) ** 2 + (t[0][1] - clon) ** 2))
    else:
        stale.sort(key=lambda t: -t[1])

    # A cold view fetches everything it needs; a warm one refreshes the oldest
    # slice and keeps the rest from cache.
    if warm:
        stale = stale[:_TILE_REFRESH]

    async def one(pt, idx):
        async with sem:
            # Spread the grid over the hosts so no single one sees a burst.
            prefer = PROVIDERS[idx % len(PROVIDERS)]["name"]
            res = await _fetch_point(c, pt[0], pt[1], _MAX_RADIUS_NM, bbox, prefer, force=force, max_age=max_age)
            if res:
                state["provider"] = res[1]
                for a in res[0]:
                    merged[a["icao24"]] = a
                push()

    # Cached discs are already good data — put them on screen immediately.
    for _, rows, _src in warm:
        for a in rows:
            merged.setdefault(a["icao24"], a)
    push(force=True)

    await asyncio.gather(*(one(pt, i) for i, (pt, _) in enumerate(stale)), return_exceptions=True)

    for pt, _age in stale:
        hit = _tile_cache.get((round(pt[0], 2), round(pt[1], 2), _MAX_RADIUS_NM))
        if hit:
            for a in hit[1]:
                merged.setdefault(a["icao24"], a)

    merged = {k: v for k, v in merged.items() if v["lat"] is not None}
    out = _clip(list(merged.values()), bbox)
    if not out:
        return None
    return out, state.get("provider") or PROVIDERS[0]["name"]


# ---- military aircraft ----------------------------------------------------
# Civilian aggregators leave a lot of this traffic out: a tanker over the North
# Sea or a Typhoon out of Coningsby is not on an airline route, so a worldwide
# sweep can look complete while the aircraft the user is looking for is simply
# absent. One register call returns every military airframe the network can
# see, anywhere on the planet.
_MIL_URLS = (
    "https://api.adsb.lol/v2/mil",
    "https://api.airplanes.live/v2/mil",
)
_MIL_TTL = 240.0        # the register changes slowly; one call per 4 min
_mil = {"at": 0.0, "rows": [], "source": None}
_mil_lock = None


def _host_gate(url):
    """Share a provider's rate gate with its other calls."""
    host = url.split("/")[2].lower()
    for p in PROVIDERS:
        if p["name"] in host:
            return p["name"]
    return host


async def fetch_military(max_age=_MIL_TTL):
    """Military contacts worldwide, cached. Returns (rows, source) or None.

    Rows are flagged `military` so the live store can keep them a little longer
    than a civil contact: the register is refreshed every few minutes, and a
    fighter that only transmits once a minute must not blink off the map.
    """
    global _mil_lock
    now = time.time()
    if _mil["rows"] and now - _mil["at"] < max_age:
        return _mil["rows"], _mil["source"]
    if budget_left() <= 0:
        return (_mil["rows"], _mil["source"]) if _mil["rows"] else None
    if _mil_lock is None:
        _mil_lock = asyncio.Lock()
    async with _mil_lock:
        now = time.time()
        if _mil["rows"] and now - _mil["at"] < max_age:
            return _mil["rows"], _mil["source"]
        headers = {"User-Agent": config.USER_AGENT}
        async with httpx.AsyncClient(timeout=15.0, headers=headers) as c:
            for url in _MIL_URLS:
                try:
                    await _gate(_host_gate(url))
                    _spend()
                    resp = await c.get(url)
                    if resp.status_code != 200:
                        continue
                    payload = resp.json() or {}
                    rows = parse_readsb(
                        payload.get("ac") or payload.get("aircraft") or [], None)
                except Exception:  # noqa: BLE001 - keep the last good register
                    continue
                if not rows:
                    continue
                for a in rows:
                    a["military"] = True
                _mil.update({"at": time.time(), "rows": rows, "source": url.split("/")[2]})
                return rows, _mil["source"]
        if _mil["rows"]:
            return _mil["rows"], _mil["source"]
    return None


async def search_aircraft(query, limit=8):
    """Find a live aircraft by callsign, registration or ICAO24, anywhere.

    The map is fed from a worldwide snapshot, which is a moment in time: a
    contact that joined since the last sweep — or one the worldwide call omits
    altogether — would otherwise read as "no matches". A local miss therefore
    falls through to the live network's own callsign / registration / hex
    lookup, and those rows come back flagged `remote` so the caller can pin
    them into the map.
    """
    needle = re.sub(r"\s+", "", str(query or "")).upper()
    if len(needle) < 3:
        return []

    def clean(row, remote):
        out = {k: v for k, v in row.items() if k != "_seen"}
        out["remote"] = remote
        return out

    from .opensky import client as opensky

    found = {}
    for a in opensky.live_rows(max_age=900):
        cs = (a.get("callsign") or "").upper()
        reg = (a.get("registration") or "").upper()
        hexl = (a.get("icao24") or "").lower()
        if needle in cs or needle in reg or hexl.startswith(needle.lower()):
            found[a["icao24"]] = clean(a, False)
    if len(found) >= limit:
        return _rank(found.values(), needle)[:limit]

    targets = []
    if re.fullmatch(r"[0-9A-F]{6}", needle):
        targets.append(("hex", needle.lower()))
    if re.fullmatch(r"[A-Z0-9]{2,8}", needle):
        targets.append(("callsign", needle))
    if re.fullmatch(r"[A-Z0-9-]{3,10}", needle):
        targets.append(("reg", needle))

    headers = {"User-Agent": config.USER_AGENT}
    async with httpx.AsyncClient(timeout=10.0, headers=headers) as c:
        for kind, value in targets:
            if len(found) >= limit or budget_left() <= 0:
                break
            try:
                await _gate("adsb.lol")
                _spend()
                resp = await c.get("https://api.adsb.lol/v2/%s/%s" % (kind, value))
                if resp.status_code != 200:
                    continue
                payload = resp.json() or {}
                rows = parse_readsb(payload.get("ac") or payload.get("aircraft") or [], None)
            except Exception:  # noqa: BLE001 - a lookup failure is just no result
                continue
            for a in rows:
                if a["icao24"] and a["icao24"] not in found:
                    found[a["icao24"]] = clean(a, True)
    return _rank(found.values(), needle)[:limit]


def _rank(rows, needle):
    """Exact and prefix matches first, so a cap never drops the best hit."""
    def key(a):
        cs = (a.get("callsign") or "").upper()
        reg = (a.get("registration") or "").upper()
        if cs == needle or reg == needle:
            return (0, cs)
        if cs.startswith(needle):
            return (1, cs)
        if reg.startswith(needle):
            return (2, cs)
        return (3, cs)
    return sorted(rows, key=key)


async def lookup_type(code):
    """Live aircraft of one ICAO type, worldwide, from the community network.

    OpenSky's worldwide snapshot does not include aircraft type codes, so this
    is what lets a search like B742 find the rare airframe instead of reporting
    no matches merely because its callsign is unknown.
    """
    code = str(code or "").strip().upper()
    if not code or len(code) > 4:
        return []
    if budget_left() <= 0:
        return []
    url = "https://api.adsb.lol/v2/type/" + code
    headers = {"User-Agent": config.USER_AGENT}
    try:
        await _gate("adsb.lol")
        _spend()
        async with httpx.AsyncClient(timeout=10.0, headers=headers) as c:
            r = await c.get(url)
            if r.status_code != 200:
                return []
            payload = r.json() or {}
            return parse_readsb(payload.get("ac") or payload.get("aircraft") or [], None)
    except Exception:  # noqa: BLE001 - a lookup failure is just no result
        return []


async def fetch(bbox, on_partial=None, force=False, max_age=_TILE_TTL, timeout=12.0, prefer=None):
    """Aircraft inside `bbox` from the free networks.

    A box that fits one 250 nm circle costs one request; anything wider is
    covered by a grid of discs so every part of the view is populated.
    `on_partial` receives the growing merge so the caller can serve it live.
    Returns (aircraft_list, source_name) or None."""
    if not bbox:
        return None
    clat, clon, r, wanted = _center_radius(bbox)
    headers = {"User-Agent": config.USER_AGENT}
    async with httpx.AsyncClient(timeout=timeout, headers=headers) as c:
        state = {}
        if wanted <= _MAX_RADIUS_NM:
            res = await _fetch_point(c, clat, clon, r, bbox, prefer=prefer, force=force, max_age=max_age)
            if res:
                return res
        else:
            centres = _tile_grid(bbox)
            res = await _tiled(c, centres, bbox, state, on_partial, force=force, max_age=max_age)
            if res:
                return res[0], "%s · %d tiles" % (res[1], len(centres))

        # Optional 5th source: ADSBExchange (RapidAPI) if a key is configured.
        if _ADSBX_KEY:
            try:
                url = ("https://adsbexchange-com1.p.rapidapi.com/v2/lat/%s/lon/%s/dist/%s/"
                       % (clat, clon, r))
                resp = await c.get(url, headers={
                    "X-RapidAPI-Key": _ADSBX_KEY,
                    "X-RapidAPI-Host": "adsbexchange-com1.p.rapidapi.com",
                })
                if resp.status_code == 200:
                    parsed = parse_readsb((resp.json() or {}).get("ac") or [], bbox)
                    if parsed:
                        return parsed, "adsbexchange"
            except Exception:  # noqa: BLE001
                pass
    return None


async def fetch_world(on_partial=None):
    """Best-effort planet-wide sample from the free networks: every populated
    region, queried concurrently and merged. Used when OpenSky's single
    worldwide call is unavailable."""
    bbox = (-85.0, 85.0, -180.0, 180.0)
    headers = {"User-Agent": config.USER_AGENT}
    async with httpx.AsyncClient(timeout=20.0, headers=headers) as c:
        res = await _tiled(c, WORLD_CENTERS, bbox, {}, on_partial=on_partial)
        if not res:
            return None
        return res[0], "%s · %d regions" % (res[1], len(WORLD_CENTERS))
