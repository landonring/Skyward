"""history.py — a rolling record of the traffic the tracker has seen.

One frame per minute, compressed, kept for a week: full fidelity for the last
day, then thinned to every tenth minute. Playback is a rewind of the airspace
(where everything was at a given moment), not a per-aircraft flight recorder,
so each frame only needs the contacts' position, altitude, track and callsign.

Frames are written whenever the API serves a fresh snapshot, plus a background
sample around home so a week of history exists even with no browser open.
"""
import asyncio
import json
import math
import sqlite3
import threading
import time
import zlib

from . import config

DB_PATH = config.CACHE_DIR / "history.db"
RETAIN_S = 7 * 24 * 3600      # a week of playback
FULL_S = 24 * 3600            # minute-by-minute for the last day
THIN_S = 600                  # beyond that, one frame per ten minutes
MIN_GAP_S = 55                # never store two frames closer than this
GAP_LIMIT_S = 45 * 60         # a frame older than this is no use for a seek
MAX_AIRCRAFT = 4000           # per frame — a worldwide tile sweep can be huge

_lock = threading.Lock()
_conn = None
_last_ts = 0.0
_last_bbox = None          # the last area a client asked about
_sampler = None


def _open():
    global _conn
    if _conn is not None:
        return _conn
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB_PATH, check_same_thread=False)
    c.execute("PRAGMA journal_mode=WAL")
    c.execute("PRAGMA synchronous=NORMAL")
    c.execute(
        "CREATE TABLE IF NOT EXISTS frames ("
        " ts INTEGER PRIMARY KEY, src TEXT,"
        " lamin REAL, lamax REAL, lomin REAL, lomax REAL,"
        " n INTEGER, data BLOB)"
    )
    c.commit()
    _conn = c
    return c


def _pack(aircraft):
    """Trim a snapshot down to what a replay needs."""
    out = []
    for a in aircraft[:MAX_AIRCRAFT]:
        lat, lon = a.get("lat"), a.get("lon")
        if lat is None or lon is None:
            continue
        alt = a.get("geo_altitude")
        if alt is None:
            alt = a.get("baro_altitude")
        trk = a.get("true_track")
        gs = a.get("velocity")
        out.append([
            (a.get("icao24") or "").lower(),
            round(lat, 4), round(lon, 4),
            None if alt is None else int(alt),
            None if trk is None else int(round(trk)) % 360,
            None if gs is None else int(round(gs)),
            (a.get("callsign") or "").strip(),
        ])
    return out


def _unpack(rows):
    out = []
    for r in rows:
        icao, lat, lon, alt, trk, gs, cs = r
        out.append({
            "icao24": icao, "callsign": cs, "lat": lat, "lon": lon,
            "baro_altitude": alt, "geo_altitude": alt,
            "true_track": trk, "velocity": gs,
            "on_ground": False, "playback": True,
        })
    return out


def _prune(c, now):
    c.execute("DELETE FROM frames WHERE ts < ?", (int(now - RETAIN_S),))
    c.execute("DELETE FROM frames WHERE ts < ? AND ts % ? != 0",
              (int(now - FULL_S), THIN_S))
    c.commit()


def record(aircraft, bbox=None, source=""):
    """Store a frame. Cheap to call on every request: it self-throttles."""
    global _last_ts, _last_bbox
    if not aircraft:
        return False
    if bbox:
        _last_bbox = bbox
    now = time.time()
    if now - _last_ts < MIN_GAP_S:
        return False
    rows = _pack(aircraft)
    if not rows:
        return False
    # The feed is worldwide now; cap one frame so a week of playback stays a
    # sane size on disk.
    if len(rows) > 4000:
        rows = rows[:4000]
    b = bbox or (None, None, None, None)
    blob = zlib.compress(
        json.dumps(rows, separators=(",", ":")).encode(), 6)
    with _lock:
        if now - _last_ts < MIN_GAP_S:      # another writer just won
            return False
        try:
            c = _open()
            c.execute(
                "INSERT OR REPLACE INTO frames"
                " (ts, src, lamin, lamax, lomin, lomax, n, data)"
                " VALUES (?,?,?,?,?,?,?,?)",
                (int(now), source or "", b[0], b[1], b[2], b[3],
                 len(rows), blob))
            _last_ts = now
            _prune(c, now)
        except sqlite3.Error:
            return False
    return True


def timeline(seconds=86400):
    """Frame times for the slider, oldest first."""
    now = time.time()
    want = max(300, min(int(seconds or 86400), RETAIN_S))
    since = int(now - want)
    with _lock:
        try:
            c = _open()
            rows = c.execute(
                "SELECT ts, n FROM frames WHERE ts >= ? ORDER BY ts",
                (since,)).fetchall()
        except sqlite3.Error:
            rows = []
    frames = [{"ts": r[0], "n": r[1]} for r in rows]
    # A week at one frame a minute is 10 080 entries — more than a slider (or a
    # player) needs, so subsample to a still-smooth ~1 200.
    if len(frames) > 1200:
        step = len(frames) / 1200.0
        frames = [frames[int(i * step)] for i in range(1200)]
    return {
        "now": int(now),
        "from": since,
        "frames": frames,
        "count": len(frames),
        "first": frames[0]["ts"] if frames else None,
        "last": frames[-1]["ts"] if frames else None,
    }


def frame(ts, bbox=None):
    """The frame at (or just before) `ts`, preferring one covering `bbox`."""
    ts = int(ts)
    with _lock:
        try:
            c = _open()
            row = None
            if bbox:
                row = c.execute(
                    "SELECT ts, src, data FROM frames WHERE ts <= ?"
                    " AND lomin <= ? AND lomax >= ? AND lamin <= ? AND lamax >= ?"
                    " ORDER BY ts DESC LIMIT 1",
                    (ts, bbox[3], bbox[2], bbox[1], bbox[0])).fetchone()
            if row is None:
                row = c.execute(
                    "SELECT ts, src, data FROM frames WHERE ts <= ?"
                    " ORDER BY ts DESC LIMIT 1", (ts,)).fetchone()
            if row is None:
                row = c.execute(
                    "SELECT ts, src, data FROM frames ORDER BY ts LIMIT 1"
                ).fetchone()
        except sqlite3.Error:
            row = None
    if row is None:
        return {"ts": None, "gap": None, "source": None, "count": 0,
                "aircraft": [], "empty": True}
    try:
        rows = json.loads(zlib.decompress(row[2]))
    except (zlib.error, ValueError):
        rows = []
    return {
        "ts": row[0],
        "gap": ts - row[0],
        "source": row[1] or "",
        "count": len(rows),
        "aircraft": _unpack(rows),
        "empty": not rows,
        "stale": (ts - row[0]) > GAP_LIMIT_S,
    }


def stats():
    with _lock:
        try:
            c = _open()
            n, lo, hi = c.execute(
                "SELECT COUNT(*), MIN(ts), MAX(ts) FROM frames").fetchone()
        except sqlite3.Error:
            n, lo, hi = 0, None, None
    return {
        "frames": n or 0, "from": lo, "to": hi,
        "retention_hours": RETAIN_S // 3600,
        "db_mb": round(DB_PATH.stat().st_size / 1048576, 1) if DB_PATH.exists() else 0,
    }


# ---- background sampling -------------------------------------------------
def _home_bbox(radius_nm=70):
    lat, lon = config.HOME_LAT, config.HOME_LON
    if lat is None or lon is None:
        return None
    dlat = radius_nm / 60.0
    dlon = dlat / max(0.15, math.cos(math.radians(lat)))
    return (max(-89.0, lat - dlat), min(89.0, lat + dlat),
            max(-179.0, lon - dlon), min(179.0, lon + dlon))


async def _sampler_loop():
    """Record around home every couple of minutes, browser or not."""
    from . import providers
    await asyncio.sleep(45)
    while True:
        try:
            # Home if configured, otherwise keep recording the area the app was
            # last watching — a week of history should not depend on one .env key.
            bbox = _home_bbox() or _last_bbox
            if bbox:
                res = await providers.fetch(bbox)
                if res:
                    record(res[0], bbox, res[1])
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 — a missed sample is not fatal
            pass
        await asyncio.sleep(120)


def start_sampler():
    global _sampler
    if _sampler is not None and not _sampler.done():
        return
    _sampler = asyncio.create_task(_sampler_loop())
