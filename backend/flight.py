"""flight.py — resolve a passenger flight number to a live aircraft.

The airport dashboard already has route and airport data, but a flight number
is not a callsign: a passenger types ``AS123`` while the aircraft broadcasts
``ASA123``. adsbdb is a free, keyless route directory that accepts both forms
and returns the callsign, airline, and route. The live position comes from
Skyward's own worldwide feed first, then adsb.lol's callsign lookup when the
contact has not reached the local store yet.

The response is deliberately a snapshot: the browser polls it while following
one flight, and switches its ATC feed as the aircraft moves between airports.
"""
import asyncio
import math
import re
import time
import urllib.parse

import httpx

from . import airports, config, enrich, feeds, providers
from .opensky import client as opensky_client

_ADSBDB = "https://api.adsbdb.com/v0/callsign/{callsign}"
_ADSB_LOL = "https://api.adsb.lol/v2/callsign/{callsign}"
_ADSB_FI = "https://opendata.adsb.fi/api/v2/callsign/{callsign}"
_HEADERS = {"User-Agent": config.USER_AGENT, "Accept": "application/json"}
_FLIGHT_RE = re.compile(r"^[A-Za-z0-9]{2,8}$")

_ROUTE_TTL = 6 * 3600.0       # routes change slowly; keep the lookup cheap
_ROUTE_FAIL_TTL = 20.0        # a transient adsbdb miss should recover quickly
_LIVE_TTL = 5.0               # avoid hammering adsb.lol on a 10 s poll
_route_cache = {}             # normalized flight -> (fetched_at, route|None)
_live_cache = {}              # callsign -> (fetched_at, aircraft|None)


def normalize(value):
    return re.sub(r"[\s-]+", "", str(value or "")).upper()


def valid(value):
    return bool(_FLIGHT_RE.match(normalize(value)))


def _distance_nm(lat1, lon1, lat2, lon2):
    r = 3440.065
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return r * 2 * math.atan2(math.sqrt(h), math.sqrt(max(0.0, 1 - h)))


def _airport_ref(ap):
    if not ap:
        return None
    return {
        "ident": ap.get("icao_code") or ap.get("iata_code"),
        "icao": ap.get("icao_code"),
        "iata": ap.get("iata_code"),
        "name": ap.get("name"),
        "municipality": ap.get("municipality"),
        "country": ap.get("country_name") or ap.get("country_iso_name"),
        "lat": ap.get("latitude"),
        "lon": ap.get("longitude"),
    }


def _feed_airports():
    out = []
    for ap in feeds.catalog():
        lat, lon = ap.get("lat"), ap.get("lon")
        if lat is None or lon is None:
            continue
        out.append({
            "ident": ap.get("icao"),
            "name": ap.get("name"),
            "lat": lat,
            "lon": lon,
            "feeds": ap.get("feeds") or [],
        })
    return out


async def _get_json(url):
    try:
        async with httpx.AsyncClient(timeout=8.0, headers=_HEADERS,
                                     follow_redirects=True) as c:
            r = await c.get(url)
            if r.status_code != 200:
                return None
            return r.json()
    except Exception:  # noqa: BLE001 - a missing lookup is a normal answer
        return None


async def _route(flight):
    key = normalize(flight)
    hit = _route_cache.get(key)
    if hit:
        ttl = _ROUTE_TTL if hit[1] else _ROUTE_FAIL_TTL
        if time.time() - hit[0] < ttl:
            return hit[1]
    fr = None
    for attempt in range(2):
        data = await _get_json(_ADSBDB.format(
            callsign=urllib.parse.quote(key, safe="")))
        fr = ((data or {}).get("response") or {}).get("flightroute")
        if fr:
            break
        if attempt == 0:
            await asyncio.sleep(0.35)
    route = None
    if fr:
        route = {
            "flight_number": fr.get("callsign_iata") or key,
            "callsign": fr.get("callsign_icao") or fr.get("callsign"),
            "callsign_iata": fr.get("callsign_iata"),
            "airline": (fr.get("airline") or {}).get("name"),
            "airline_icao": (fr.get("airline") or {}).get("icao"),
            "origin": _airport_ref(fr.get("origin")),
            "destination": _airport_ref(fr.get("destination")),
        }
    _route_cache[key] = (time.time(), route)
    return route


def _candidates(flight, route):
    out = []
    for value in (flight, route and route.get("callsign"),
                  route and route.get("callsign_iata")):
        n = normalize(value)
        if n and n not in out:
            out.append(n)
    return out


def _local_live(candidates):
    wanted = set(candidates)
    for row in opensky_client.live_rows(max_age=360):
        if normalize(row.get("callsign")) in wanted:
            return row
    return None


async def _adsb_lol_live(candidates):
    now = time.time()
    for candidate in candidates:
        hit = _live_cache.get(candidate)
        if hit and now - hit[0] < _LIVE_TTL:
            if hit[1]:
                return hit[1]
            continue
        live = None
        for template in (_ADSB_LOL, _ADSB_FI):
            data = await _get_json(template.format(
                callsign=urllib.parse.quote(candidate, safe="")))
            items = (data or {}).get("ac") or []
            if items and isinstance(items[0], dict):
                raw = items[0]
                parsed = providers.parse_readsb([raw], None)
                if parsed:
                    live = parsed[0]
                    live["registration"] = raw.get("r")
                    live["type"] = raw.get("t")
                    live["operator"] = raw.get("ownOp")
                    break
        _live_cache[candidate] = (now, live)
        if live:
            return live
    return None


async def _details(live):
    """Fill missing airframe fields without making the panel wait forever."""
    if live.get("registration") and live.get("type"):
        return
    try:
        info = await asyncio.wait_for(
            enrich.aircraft_info(live.get("icao24")), timeout=4.0)
    except Exception:  # noqa: BLE001 - optional enrichment
        info = None
    if info:
        for key in ("registration", "type", "operator", "manufacturer"):
            if not live.get(key) and info.get(key):
                live[key] = info[key]


def _feed_for_ident(ident):
    ident = normalize(ident)
    for ap in feeds.catalog():
        if normalize(ap.get("icao")) == ident:
            return ap
    return None


def _choose_feed(feed_list, on_ground):
    if not feed_list:
        return None
    if on_ground:
        order = ("ground", "tower", "apron", "approach", "departure")
    else:
        order = ("approach", "departure", "tower", "ground", "apron")
    for want in order:
        for feed in feed_list:
            if want in str(feed.get("label") or "").lower():
                return feed
    return feed_list[0]


def _phase(live, origin, destination):
    alt_ft = None
    if live.get("geo_altitude") is not None:
        alt_ft = live["geo_altitude"] * 3.28084
    elif live.get("baro_altitude") is not None:
        alt_ft = live["baro_altitude"] * 3.28084
    speed_kt = (live.get("velocity") or 0) * 1.94384
    vs_fpm = (live.get("vertical_rate") or 0) * 196.8504
    dist_dest = None
    dist_origin = None
    if destination and destination.get("lat") is not None and destination.get("lon") is not None:
        dist_dest = _distance_nm(live["lat"], live["lon"],
                                 destination["lat"], destination["lon"])
    if origin and origin.get("lat") is not None and origin.get("lon") is not None:
        dist_origin = _distance_nm(live["lat"], live["lon"],
                                   origin["lat"], origin["lon"])
    if live.get("on_ground"):
        return ("AT GATE" if speed_kt < 5 else "TAXIING"), alt_ft, dist_dest, dist_origin
    if vs_fpm > 350:
        return "CLIMBING", alt_ft, dist_dest, dist_origin
    if vs_fpm < -350:
        if dist_dest is not None and dist_dest < 35:
            return "APPROACH", alt_ft, dist_dest, dist_origin
        return "DESCENDING", alt_ft, dist_dest, dist_origin
    if dist_dest is not None and dist_dest < 12 and (alt_ft or 0) < 10000:
        return "APPROACH", alt_ft, dist_dest, dist_origin
    if dist_origin is not None and dist_origin < 15 and (alt_ft or 0) < 10000:
        return "DEPARTING", alt_ft, dist_dest, dist_origin
    return "CRUISE", alt_ft, dist_dest, dist_origin


def _route_plausible(lat, lon, route):
    """Whether the directory route could be the leg this aircraft is flying.

    adsbdb's callsign route is a great hint, but it can be a previous rotation
    for the same flight number. A contact hundreds of miles off the direct
    corridor should not get a confident progress bar or ETA.
    """
    if not route:
        return None
    o, d = route.get("origin") or {}, route.get("destination") or {}
    if None in (o.get("lat"), o.get("lon"), d.get("lat"), d.get("lon")):
        return None
    total = _distance_nm(o["lat"], o["lon"], d["lat"], d["lon"])
    if total < 1:
        return None
    via = (_distance_nm(o["lat"], o["lon"], lat, lon)
           + _distance_nm(lat, lon, d["lat"], d["lon"]))
    return (via - total) <= max(120.0, total * 0.30)


def _airport_feeds(ident):
    ap = _feed_for_ident(ident)
    return (ap or {}).get("feeds") or []


async def _context(live, route):
    lat, lon = live.get("lat"), live.get("lon")
    if lat is None or lon is None:
        return {"nearby": [], "atc": None}
    # Pull a wide list first: dense cities can have dozens of heliports closer
    # than the nearest airline field, and those are filtered below.
    nearby = await airports.nearest(lat, lon, limit=80, max_nm=250)
    # Nearby means places a passenger would recognise, not every helipad or
    # seaplane base in the database.
    nearby = [a for a in nearby if a.get("type") not in
              ("heliport", "seaplane_base", "balloonport", "ultralight", "closed")]
    # Show the fields a passenger would recognise before a nearby grass strip.
    type_rank = {"large_airport": 0, "medium_airport": 1, "small_airport": 2}
    nearby.sort(key=lambda a: (type_rank.get(a.get("type"), 3),
                               a.get("distance_nm") or 9999))
    nearby = nearby[:4]
    feed_airports = _feed_airports()
    for ap in feed_airports:
        ap["distance_nm"] = round(_distance_nm(lat, lon, ap["lat"], ap["lon"]), 1)
    feed_airports.sort(key=lambda ap: ap["distance_nm"])

    origin = route.get("origin") if route else None
    destination = route.get("destination") if route else None
    on_ground = bool(live.get("on_ground"))
    atc = next((ap for ap in feed_airports if ap["distance_nm"] <= 120), None)
    role = "nearest"
    if not atc and destination:
        d = _feed_for_ident(destination.get("icao") or destination.get("ident"))
        if d:
            d_nm = _distance_nm(lat, lon, d["lat"], d["lon"])
            if d_nm <= 200:
                atc = dict(d)
                atc["distance_nm"] = round(d_nm, 1)
                role = "arrival"
    if not atc and origin:
        d = _feed_for_ident(origin.get("icao") or origin.get("ident"))
        if d:
            d_nm = _distance_nm(lat, lon, d["lat"], d["lon"])
            if d_nm <= 200:
                atc = dict(d)
                atc["distance_nm"] = round(d_nm, 1)
                role = "departure"
    if atc:
        atc["role"] = role
        atc["selected_feed"] = _choose_feed(atc.get("feeds") or [], on_ground)
    return {"nearby": nearby, "atc": atc}


async def lookup(flight):
    flight = normalize(flight)
    route = await _route(flight)
    candidates = _candidates(flight, route)
    live = _local_live(candidates)
    source = "Skyward live feed" if live else ""
    if not live:
        live = await _adsb_lol_live(candidates)
        source = "adsb.lol" if live else ""
    if not route and live:
        route = await _route(live.get("callsign") or flight)
        candidates = _candidates(flight, route)

    if not live:
        return {
            "flight": flight,
            "found": False,
            "route": route,
            "error": None if route else "Flight number not found.",
            "message": ("No live ADS-B contact for this flight right now."
                        if route else "That flight number could not be resolved."),
            "updated": int(time.time()),
        }

    live = dict(live)
    route = dict(route) if route else route
    await _details(live)
    position = {
        "lat": live.get("lat"),
        "lon": live.get("lon"),
        "on_ground": bool(live.get("on_ground")),
        "altitude_ft": (live["geo_altitude"] * 3.28084 if live.get("geo_altitude") is not None
                        else (live["baro_altitude"] * 3.28084 if live.get("baro_altitude") is not None else None)),
        "speed_kt": (live.get("velocity") * 1.94384 if live.get("velocity") is not None else None),
        "heading": live.get("true_track"),
        "vertical_fpm": (live.get("vertical_rate") * 196.8504
                         if live.get("vertical_rate") is not None else None),
        "squawk": live.get("squawk"),
        "source": source or "live ADS-B",
    }
    phase, alt_ft, dist_dest, dist_origin = _phase(live, route and route.get("origin"),
                                                   route and route.get("destination"))
    route_progress = None
    remaining_nm = dist_dest
    eta_min = None
    route_plausible = _route_plausible(position["lat"], position["lon"], route)
    if route is not None and route_plausible is False:
        # Don't show a confident destination for a directory route that clearly
        # belongs to another rotation of this flight number.
        route["stale"] = True
        remaining_nm = None
        dist_dest = None
    if route and route.get("origin") and route.get("destination"):
        o, d = route["origin"], route["destination"]
        if route_plausible is not False and None not in (o.get("lat"), o.get("lon"), d.get("lat"), d.get("lon")):
            total = _distance_nm(o["lat"], o["lon"], d["lat"], d["lon"])
            if total > 1:
                route_progress = max(0, min(100, round(
                    _distance_nm(o["lat"], o["lon"], position["lat"], position["lon"])
                    / total * 100)))
    if remaining_nm is not None and position["speed_kt"] and position["speed_kt"] > 40:
        eta_min = max(0, round(remaining_nm / position["speed_kt"] * 60))
    ctx = await _context(live, route)
    return {
        "flight": flight,
        "found": True,
        "route": route,
        "aircraft": {
            "icao24": live.get("icao24"),
            "callsign": normalize(live.get("callsign")),
            "registration": live.get("registration"),
            "type": live.get("type"),
            "operator": live.get("operator"),
        },
        "position": position,
        "phase": phase,
        "progress_pct": route_progress,
        "remaining_nm": round(remaining_nm, 1) if remaining_nm is not None else None,
        "eta_min": eta_min,
        "nearby_airports": ctx["nearby"],
        "atc": ctx["atc"],
        "updated": int(time.time()),
        "message": None,
    }
