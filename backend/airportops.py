"""airportops.py — what is happening at one airport right now.

Two things live here:

1. A movement counter. The worldwide feed is swept every few seconds; when an
   aircraft crosses between airborne and on-ground near a field, that is a
   landing or a takeoff. Events are persisted in cache/movements.db so today's
   counts survive a restart. No paid flight-history API is involved, so the
   numbers are what *this tracker* actually saw — the UI says so.
2. The departures board. Live aircraft parked at (or climbing out of) the field
   whose filed rotation starts here, with their next stop looked up in hexdb,
   the airframe, and the photo the client fetches per row.
"""
import asyncio
import math
import sqlite3
import threading
import time

from . import config
from . import airports as airport_db
from . import enrich

DB_PATH = config.CACHE_DIR / "movements.db"
RETAIN_S = 3 * 86400          # keep three days of events
GROUND_NM = 5.0               # a transition this close to a field counts there
STALE_S = 120                 # ignore contacts the feed has not refreshed
CONFIRM_S = 8                 # a ground-state flip must persist this long
DEDUPE_S = 300                # same airframe, field and movement = one event
PROCESS_START = time.time()

_lock = threading.Lock()
_conn = None
_state = {}                   # icao24 -> {g, lat, lon, ts, pg, ps, plat, plon}
_grid = {}                    # 0.1° cell -> [airport record]
_grid_ready = False

_ops_cache = {}               # ident -> (ts, payload)
_OPS_TTL = 20


# ---- storage ---------------------------------------------------------------
def _db():
    global _conn
    if _conn is not None:
        return _conn
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB_PATH, check_same_thread=False)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    c.execute(
        "CREATE TABLE IF NOT EXISTS events ("
        " ts REAL, ident TEXT, kind TEXT, icao24 TEXT, callsign TEXT)"
    )
    c.execute("CREATE INDEX IF NOT EXISTS ev_ident ON events (ident, ts)")
    c.execute("CREATE INDEX IF NOT EXISTS ev_icao ON events (icao24, ts)")
    c.commit()
    _conn = c
    return c


def _insert(events):
    if not events:
        return
    now = time.time()
    with _lock:
        try:
            c = _db()
            # A feed that flickers on_ground, or an aircraft that leaves the
            # reception window and comes back, must not count twice.
            fresh = []
            for ev in events:
                ts, ident, kind, icao, _cs = ev
                dupe = c.execute(
                    "SELECT 1 FROM events WHERE icao24 = ? AND ident = ?"
                    " AND kind = ? AND ts >= ? LIMIT 1",
                    (icao, ident, kind, ts - DEDUPE_S)).fetchone()
                if not dupe:
                    fresh.append(ev)
            if fresh:
                c.executemany(
                    "INSERT INTO events (ts, ident, kind, icao24, callsign)"
                    " VALUES (?,?,?,?,?)", fresh)
            c.execute("DELETE FROM events WHERE ts < ?", (now - RETAIN_S,))
            c.commit()
        except sqlite3.Error:
            pass


def _midnight():
    lt = time.localtime()
    return time.mktime((lt.tm_year, lt.tm_mon, lt.tm_mday, 0, 0, 0, 0, 0, -1))


def today(ident):
    """Takeoffs / landings seen since local midnight."""
    ident = (ident or "").upper()
    since = _midnight()
    counts = {"takeoff": 0, "landing": 0}
    with _lock:
        try:
            rows = _db().execute(
                "SELECT kind, COUNT(*) FROM events WHERE ident = ? AND ts >= ?"
                " GROUP BY kind", (ident, since)).fetchall()
            for kind, n in rows:
                if kind in counts:
                    counts[kind] = n
        except sqlite3.Error:
            pass
    return {
        "takeoffs": counts["takeoff"],
        "landings": counts["landing"],
        "since": int(since),
        "tracking_since": int(PROCESS_START),
    }


def last_event(icao24):
    with _lock:
        try:
            row = _db().execute(
                "SELECT ts, ident, kind FROM events WHERE icao24 = ?"
                " ORDER BY ts DESC LIMIT 1", ((icao24 or "").lower(),)).fetchone()
        except sqlite3.Error:
            row = None
    if not row:
        return None
    return {"ts": row[0], "ident": row[1], "kind": row[2]}


# ---- nearest airport -------------------------------------------------------
def _build_grid():
    global _grid_ready
    if _grid_ready:
        return
    if not airport_db.is_loaded():
        return
    for a in airport_db._airports:
        if a.get("type") not in ("large_airport", "medium_airport",
                                 "small_airport", "heliport"):
            continue
        key = (math.floor(a["lat"] * 10), math.floor(a["lon"] * 10))
        _grid.setdefault(key, []).append(a)
    _grid_ready = True


def _nm(lat1, lon1, lat2, lon2):
    dx = (lon2 - lon1) * 60 * math.cos(math.radians((lat1 + lat2) / 2))
    dy = (lat2 - lat1) * 60
    return math.hypot(dx, dy)


def nearest_airport(lat, lon, max_nm=GROUND_NM):
    _build_grid()
    if not _grid_ready:
        return None
    fy, fx = math.floor(lat * 10), math.floor(lon * 10)
    best, best_d = None, max_nm
    for y in (fy - 1, fy, fy + 1):
        for x in (fx - 1, fx, fx + 1):
            for a in _grid.get((y, x), ()):
                d = _nm(lat, lon, a["lat"], a["lon"])
                if d < best_d:
                    best, best_d = a, d
    return best


# ---- live observation ------------------------------------------------------
def observe(aircraft):
    """Feed one worldwide sweep in; record ground/air transitions.

    A transition is only counted once the new state has survived a second
    sweep (CONFIRM_S). Receivers routinely emit a lone on_ground=True for an
    aircraft on short final, and counting those immediately inflates both the
    landing and the takeoff column. Stale rows (seen too long ago) are ignored
    so a contact that left coverage cannot invent a movement when it returns.
    """
    if not aircraft:
        return
    _build_grid()
    if not _grid_ready:
        return
    now = time.time()
    events = []
    for a in aircraft:
        icao = (a.get("icao24") or "").lower()
        lat, lon = a.get("lat"), a.get("lon")
        if not icao or lat is None or lon is None:
            continue
        if now - (a.get("_seen") or now) > STALE_S:
            continue
        ground = bool(a.get("on_ground"))
        st = _state.get(icao)
        if st is None:
            _state[icao] = {"g": ground, "lat": lat, "lon": lon, "ts": now,
                            "pg": None, "ps": 0.0, "plat": lat, "plon": lon}
            continue
        if st["g"] == ground:
            st.update(lat=lat, lon=lon, ts=now, pg=None, ps=0.0)
            continue
        # The ground state flipped. Hold it until it survives CONFIRM_S.
        if st["pg"] != ground:
            st.update(pg=ground, ps=now, plat=lat, plon=lon, ts=now)
            continue
        if now - st["ps"] < CONFIRM_S:
            continue
        ap = nearest_airport(st["plat"], st["plon"], GROUND_NM)
        if ap:
            events.append((
                st["ps"], ap["ident"].upper(),
                "landing" if ground else "takeoff", icao,
                (a.get("callsign") or "").strip(),
            ))
        st.update(g=ground, lat=lat, lon=lon, ts=now, pg=None, ps=0.0)
    # Forget contacts that have not been seen for a while.
    for k, v in list(_state.items()):
        if now - v["ts"] > 1800:
            _state.pop(k, None)
    _insert(events)


# ---- departures board ------------------------------------------------------
def _stops(route):
    return [s for s in str(route or "").split("-") if s]


def _next_stop(route, ident, on_ground):
    """The airport this flight is going to next, or None if it is arriving."""
    stops = _stops(route)
    if not stops or ident not in stops:
        return None
    i = stops.index(ident)
    if i + 1 < len(stops):
        return stops[i + 1]
    return None            # field is the last stop: this aircraft is arriving


async def _dest_info(ident):
    if not ident:
        return None
    rec = await airport_db.get_any(ident)
    if not rec:
        return {"ident": ident}
    return {
        "ident": rec["ident"],
        "iata": rec.get("iata") or "",
        "name": rec.get("name"),
        "city": rec.get("municipality"),
        "country": rec.get("country"),
        "lat": rec["lat"], "lon": rec["lon"],
    }


async def _candidate(a, d, ground):
    """Turn one live contact into a departures-board row, or None."""
    callsign = (a.get("callsign") or "").strip().upper()
    icao = (a.get("icao24") or "").lower()
    rt, alt, info = await asyncio.gather(
        enrich.route_info(callsign) if callsign else _none(),
        enrich.adsbdb_route(callsign) if callsign else _none(),
        enrich.aircraft_info(icao),
        return_exceptions=True)
    return {
        "a": a, "d": d, "ground": ground,
        "rt": None if isinstance(rt, Exception) else rt,
        "alt": None if isinstance(alt, Exception) else alt,
        "info": {} if isinstance(info, Exception) or not info else info,
    }, callsign, icao


async def _none():
    return None


async def departures(rec, limit=8):
    from .opensky import client as opensky

    ident = rec["ident"].upper()
    lat, lon = rec["lat"], rec["lon"]
    # Only contacts refreshed recently: a frozen row from an old sweep is not
    # evidence that an aircraft is still sitting at the gate.
    live = opensky.live_rows(max_age=STALE_S)

    pool = []
    on_ground_now = 0
    inbound = 0
    for a in live:
        alat, alon = a.get("lat"), a.get("lon")
        if alat is None or alon is None:
            continue
        d = _nm(lat, lon, alat, alon)
        ground = bool(a.get("on_ground"))
        if ground and d <= 4.5:
            on_ground_now += 1
        alt = a.get("geo_altitude")
        if alt is None:
            alt = a.get("baro_altitude")
        # Inbound: low, close and descending toward the field.
        if (not ground and d <= 30 and alt is not None and alt < 3600
                and (a.get("vertical_rate") or 0) < -1 and d > 2.0):
            inbound += 1
        if ground and d <= 4.5:
            pool.append((a, d, alt, ground))
        elif (not ground and d <= 12 and alt is not None and alt < 3800
              and (a.get("vertical_rate") or 0) > 0.5):
            # Climbing away from the field: the just-departed rows.
            pool.append((a, d, alt, ground))
    # Closest to the field first; the board is short.
    pool.sort(key=lambda t: t[1])
    pool = pool[:16]

    enriched = await asyncio.gather(
        *[_candidate(a, d, g) for a, d, _alt, g in pool],
        return_exceptions=True)

    rows, dests = [], []
    now = time.time()
    seen_callsigns = set()
    for item in enriched:
        if isinstance(item, Exception) or not item:
            continue
        row, callsign, icao = item
        if not callsign or callsign in seen_callsigns:
            continue
        a, ground, d = row["a"], row["ground"], row["d"]
        rt = row["rt"] or {}
        alt = row.get("alt") or {}
        alt_origin = str(alt.get("origin") or "").upper()
        alt_dest = str(alt.get("destination") or "").upper()
        # adsbdb resolves the legs this callsign is flying *now*; the hexdb
        # route is often the airframe's old rotation. Prefer the live leg.
        if alt_origin == ident and alt_dest and alt_dest != ident:
            dest_ident = alt_dest
        else:
            dest_ident = _next_stop(rt.get("route"), ident, ground)
        if dest_ident == ident:
            dest_ident = None
        # adsbdb knows this callsign is flying *into* the field: it is an
        # arrival parked on a stand, not a departure.
        if ground and alt.get("destination") == ident and not dest_ident:
            continue
        # A parked aircraft that just landed here is an arrival, not a
        # departure waiting to happen.
        ev = last_event(icao)
        if (ground and ev and ev["ident"] == ident and ev["kind"] == "landing"
                and now - ev["ts"] < 2700):
            continue
        seen_callsigns.add(callsign)
        info = row["info"] or {}
        operator = info.get("operator") or (row.get("alt") or {}).get("airline")
        status = "AT GATE"
        since = None
        if not ground:
            status = "DEPARTED"
            if ev and ev["ident"] == ident and ev["kind"] == "takeoff":
                since = int(now - ev["ts"])
        else:
            spd = a.get("velocity")
            if spd is not None and spd > 1.2:
                status = "TAXIING"
        rows.append({
            "icao24": icao,
            "callsign": callsign,
            "lat": a.get("lat"), "lon": a.get("lon"),
            "on_ground": ground,
            "altitude_ft": None if a.get("baro_altitude") is None
            else round((a.get("geo_altitude") or a.get("baro_altitude")) * 3.28084),
            "speed_kt": None if a.get("velocity") is None else round(a.get("velocity") * 1.94384),
            "status": status,
            "since_s": since,
            "destination": dest_ident,
            "dest_hint": alt or None,
            "registration": info.get("registration"),
            "type": info.get("type"),
            "operator": operator,
            "distance_nm": round(d, 1),
        })
        dests.append(dest_ident)

    infos = await asyncio.gather(*[_dest_info(d) for d in dests],
                                  return_exceptions=True)
    for row, info in zip(rows, infos):
        row["dest"] = None if isinstance(info, Exception) else info
        hint = row.pop("dest_hint", None) or {}
        if row["dest"] is None and hint.get("destination"):
            row["dest"] = {"ident": hint["destination"]}
        if row["dest"] is not None and hint.get("destination") == row.get("destination"):
            if not row["dest"].get("iata"):
                row["dest"]["iata"] = hint.get("destination_iata")
            if not row["dest"].get("name"):
                row["dest"]["name"] = hint.get("destination_name")
            if not row["dest"].get("city"):
                row["dest"]["city"] = hint.get("destination_city")

    # The board is about what is leaving: taxiing first, then at the gate,
    # then the ones already off. Within a status, a known destination leads.
    def rank(r):
        state = 0 if r["status"] == "TAXIING" else 1 if r["status"] == "AT GATE" else 2
        return (state, 0 if r.get("dest") else 1,
                r["since_s"] if r["since_s"] is not None else 10 ** 6)
    rows.sort(key=rank)
    return rows[:limit], on_ground_now, inbound


async def ops(rec):
    """Everything the airport sidebar needs, cached briefly."""
    ident = rec["ident"].upper()
    hit = _ops_cache.get(ident)
    if hit and time.time() - hit[0] < _OPS_TTL:
        return hit[1]
    rows, on_ground, inbound = await departures(rec)
    payload = {
        "ident": ident,
        "airport": rec,
        "stats": today(ident),
        "on_ground": on_ground,
        "inbound": inbound,
        "departures": rows,
        "updated": int(time.time()),
    }
    _ops_cache[ident] = (time.time(), payload)
    return payload
