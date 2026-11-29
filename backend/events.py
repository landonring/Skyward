"""events.py — notable live traffic events + the user's watchlist.

The radar is passive: it shows thousands of contacts but does not tell you when
something unusual happens. This module watches the same worldwide snapshot the
map uses and records a small, durable event log:

* ``emergency`` — a 7500/7600/7700 squawk, or the feed's emergency field.
* ``go_around`` — a low, descending approach that starts climbing again near a
  field. It is deliberately conservative and labelled "possible" in the UI.
* ``watch`` — an aircraft matching a callsign, registration, type, or hex on
  the local watchlist.

Events are kept in ``cache/events.db`` so a restart does not erase the last
few hours, and the watchlist lives there too. Everything is keyless and local.
"""
from __future__ import annotations

import math
import sqlite3
import threading
import time

from . import config

DB_PATH = config.CACHE_DIR / "events.db"
RETAIN_S = 7 * 86400
STALE_S = 45.0
GO_AROUND_DEDUPE_S = 20 * 60
EMERGENCY_DEDUPE_S = 30 * 60
WATCH_DEDUPE_S = 30 * 60
WATCH_MAX = 50

_lock = threading.Lock()
_conn = None
_recent = {}              # (kind, icao, ident-or-watch) -> last event epoch
_track = {}               # icao -> low-approach / ground state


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
        " ts REAL, kind TEXT, icao24 TEXT, callsign TEXT, registration TEXT,"
        " type TEXT, ident TEXT, airport_name TEXT, lat REAL, lon REAL,"
        " altitude_ft REAL, heading REAL, reason TEXT, source TEXT, meta TEXT)"
    )
    c.execute("CREATE INDEX IF NOT EXISTS ev_ts ON events (ts)")
    c.execute("CREATE INDEX IF NOT EXISTS ev_kind ON events (kind, ts)")
    c.execute("CREATE INDEX IF NOT EXISTS ev_icao ON events (icao24, ts)")
    c.execute(
        "CREATE TABLE IF NOT EXISTS watchlist ("
        " id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT, created REAL)"
    )
    c.execute("CREATE UNIQUE INDEX IF NOT EXISTS watch_value ON watchlist (value)")
    c.commit()
    _conn = c
    return c


def _clean(value, limit=80):
    return str(value or "").strip()[:limit]


def _norm(value):
    return "".join(_clean(value, 128).upper().split())


def _ft(a):
    value = a.get("geo_altitude")
    if value is None:
        value = a.get("baro_altitude")
    try:
        return float(value) * 3.28084
    except (TypeError, ValueError):
        return None


def _fpm(a):
    try:
        return float(a.get("vertical_rate")) * 196.850394
    except (TypeError, ValueError):
        return None


def _fresh(a, now):
    seen = a.get("_seen")
    try:
        seen = float(seen)
    except (TypeError, ValueError):
        seen = now
    return now - seen <= STALE_S


def _watch_rows():
    with _lock:
        try:
            return _db().execute(
                "SELECT id, value, created FROM watchlist ORDER BY created DESC"
            ).fetchall()
        except sqlite3.Error:
            return []


def watchlist():
    return [
        {"id": int(row[0]), "value": row[1], "created": row[2]}
        for row in _watch_rows()
    ]


def add_watch(value):
    value = _clean(value, 64).upper()
    if not value:
        return None
    with _lock:
        try:
            c = _db()
            c.execute(
                "INSERT OR IGNORE INTO watchlist (value, created) VALUES (?, ?)",
                (value, time.time()),
            )
            c.commit()
            row = c.execute(
                "SELECT id, value, created FROM watchlist WHERE value = ?", (value,)
            ).fetchone()
            if row:
                return {"id": int(row[0]), "value": row[1], "created": row[2]}
        except sqlite3.Error:
            pass
    return None


def remove_watch(watch_id):
    try:
        watch_id = int(watch_id)
    except (TypeError, ValueError):
        return False
    with _lock:
        try:
            c = _db()
            c.execute("DELETE FROM watchlist WHERE id = ?", (watch_id,))
            c.commit()
            return c.total_changes > 0
        except sqlite3.Error:
            return False


def _airport(lat, lon):
    """Nearest field within 8 nm, if the airport catalogue is ready."""
    try:
        from . import airportops
        return airportops.nearest_airport(lat, lon, 8.0)
    except Exception:  # noqa: BLE001 - detection is best effort
        return None


def _important(a, watches):
    """Return watch values matching this contact."""
    keys = {
        _norm(a.get("icao24")),
        _norm(a.get("callsign")),
        _norm(a.get("registration")),
        _norm(a.get("type")),
        _norm(a.get("icao_type")),
    }
    keys.discard("")
    out = []
    for _id, value, _created in watches:
        if _norm(value) in keys:
            out.append(value)
    return out


def _recently(kind, icao, key, now, window):
    k = (kind, icao, key)
    last = _recent.get(k)
    if last is not None and now - last < window:
        return True
    _recent[k] = now
    # Keep the in-memory dedupe map from growing forever.
    if len(_recent) > 5000:
        cutoff = now - max(GO_AROUND_DEDUPE_S, EMERGENCY_DEDUPE_S, WATCH_DEDUPE_S)
        for old, ts in list(_recent.items()):
            if ts < cutoff:
                _recent.pop(old, None)
    return False


def _record(kind, a, ident, airport_name, reason, now, meta=None):
    icao = _clean(a.get("icao24"), 16).lower()
    if not icao:
        return
    key = ident or ""
    window = {
        "emergency": EMERGENCY_DEDUPE_S,
        "go_around": GO_AROUND_DEDUPE_S,
        "watch": WATCH_DEDUPE_S,
    }.get(kind, GO_AROUND_DEDUPE_S)
    if _recently(kind, icao, key, now, window):
        return
    callsign = _clean(a.get("callsign"), 32)
    registration = _clean(a.get("registration"), 24)
    aircraft_type = _clean(a.get("type") or a.get("icao_type"), 24)
    lat = a.get("lat")
    lon = a.get("lon")
    try:
        lat = float(lat) if lat is not None else None
        lon = float(lon) if lon is not None else None
    except (TypeError, ValueError):
        lat = lon = None
    try:
        heading = float(a.get("true_track"))
    except (TypeError, ValueError):
        heading = None
    with _lock:
        try:
            _db().execute(
                "INSERT INTO events (ts, kind, icao24, callsign, registration,"
                " type, ident, airport_name, lat, lon, altitude_ft, heading,"
                " reason, source, meta) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    now, kind, icao, callsign, registration, aircraft_type,
                    _clean(ident, 12), _clean(airport_name, 120), lat, lon,
                    _ft(a), heading, reason, "Skyward live feed",
                    None if meta is None else str(meta),
                ),
            )
            _db().commit()
        except sqlite3.Error:
            pass


def observe(aircraft):
    """Scan one live snapshot for emergencies, go-arounds, and watch matches."""
    if not aircraft:
        return
    now = time.time()
    watches = _watch_rows()
    for a in aircraft:
        if not _fresh(a, now):
            continue
        icao = _clean(a.get("icao24"), 16).lower()
        if not icao:
            continue
        lat, lon = a.get("lat"), a.get("lon")
        if lat is None or lon is None:
            continue
        if not (-90 <= float(lat) <= 90 and -180 <= float(lon) <= 180):
            continue

        near = _airport(float(lat), float(lon))
        ident = near.get("ident") if near else ""
        airport_name = near.get("name") if near else ""

        # Emergency squawk: record the beginning of the event, not every sweep.
        emergency = _clean(a.get("emergency"), 80)
        squawk = _clean(a.get("squawk"), 8)
        if emergency or squawk in ("7500", "7600", "7700"):
            reason = "Squawk %s · %s" % (squawk or "—", emergency or "emergency")
            _record("emergency", a, ident, airport_name, reason, now)

        # Watchlist matches are intentionally exact: a user watching N123AB
        # should not be notified for every aircraft whose type starts with N.
        for value in _important(a, watches):
            _record(
                "watch", a, ident, airport_name,
                "Watched aircraft %s matched this contact" % value, now,
                meta=value,
            )

        alt = _ft(a)
        vs = _fpm(a)
        if alt is None:
            continue
        st = _track.get(icao) or {}
        was_ground = bool(st.get("ground"))
        low = st.get("low")
        ground = bool(a.get("on_ground"))
        if was_ground or ground:
            low = None
        if near and not ground:
            # A go-around is a low approach that reverses into a climb. Require
            # a genuinely low minimum, a real vertical-rate reversal, and at
            # least 20 seconds of observation; otherwise a single noisy
            # altitude sample at a busy field creates false alarms.
            if low is None and alt <= 2200 and vs is not None and vs <= -250:
                low = {
                    "alt": alt, "ts": now, "ident": ident, "name": airport_name,
                }
            elif low is not None:
                low["alt"] = min(low["alt"], alt)
                if (now - low["ts"] >= 20 and now - low["ts"] <= 150
                        and low["alt"] <= 2000 and alt <= 5000
                        and alt > low["alt"] + 700
                        and vs is not None and vs >= 700
                        and (not low.get("ident") or low["ident"] == ident)):
                    reason = (
                        "Possible go-around at %s — low approach then climbing "
                        "through %s ft" % (ident or "the field", format(int(alt), ","))
                    )
                    _record(
                        "go_around", a, ident or low.get("ident", ""),
                        airport_name or low.get("name", ""), reason, now,
                    )
                    low = None
            if low is not None and now - low["ts"] > 150:
                low = None
        else:
            low = None
        _track[icao] = {"ground": ground, "ts": now, "low": low}

    # Drop contacts that have not been seen for a while so the map stays small.
    for key, value in list(_track.items()):
        if now - value.get("ts", now) > 1800:
            _track.pop(key, None)


def recent(since=0.0, limit=100):
    try:
        since = float(since or 0.0)
    except (TypeError, ValueError):
        since = 0.0
    try:
        limit = max(1, min(int(limit or 100), 250))
    except (TypeError, ValueError):
        limit = 100
    with _lock:
        try:
            rows = _db().execute(
                "SELECT ts, kind, icao24, callsign, registration, type, ident,"
                " airport_name, lat, lon, altitude_ft, heading, reason, meta"
                " FROM events WHERE ts >= ? ORDER BY ts DESC LIMIT ?",
                (since, limit),
            ).fetchall()
        except sqlite3.Error:
            rows = []
    out = []
    for row in rows:
        out.append({
            "ts": row[0], "kind": row[1], "icao24": row[2],
            "callsign": row[3], "registration": row[4], "type": row[5],
            "ident": row[6], "airport_name": row[7], "lat": row[8],
            "lon": row[9], "altitude_ft": row[10], "heading": row[11],
            "reason": row[12], "meta": row[13],
        })
    return out


def prune():
    with _lock:
        try:
            c = _db()
            c.execute("DELETE FROM events WHERE ts < ?", (time.time() - RETAIN_S,))
            c.commit()
        except sqlite3.Error:
            pass
