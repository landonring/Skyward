"""Aircraft & route enrichment via hexdb.io (free, no API key).

Results are cached in-memory for the process lifetime. Failures degrade
gracefully to `None` fields — enrichment is best-effort.
"""
import time
import asyncio
import urllib.parse
import httpx

from . import config

_aircraft_cache = {}   # icao24 -> (data, ts)
_route_cache = {}      # callsign -> (data, ts)
_adsb_cache = {}       # callsign -> (data, ts) — second route source
_TTL = 86400           # 24h; airframe/route data changes slowly
_MAX_CACHE = 5000


def _remember(cache, key, value):
    cache[key] = (value, time.time())
    if len(cache) > _MAX_CACHE:
        # Drop expired entries first, then the oldest quarter if the working
        # set is genuinely huge (busy scopes can see thousands of hexes/day).
        cutoff = time.time() - _TTL
        for k, (_, ts) in list(cache.items()):
            if ts < cutoff:
                del cache[k]
        if len(cache) > _MAX_CACHE:
            for k, _ in sorted(cache.items(), key=lambda kv: kv[1][1])[:_MAX_CACHE // 4]:
                del cache[k]


async def _get_json(url):
    async with httpx.AsyncClient(
        timeout=10.0, headers={"User-Agent": config.USER_AGENT}
    ) as c:
        r = await c.get(url)
        if r.status_code != 200:
            return None
        try:
            return r.json()
        except Exception:  # noqa: BLE001
            return None


async def aircraft_info(icao24):
    icao24 = (icao24 or "").lower().strip()
    if not icao24:
        return None
    hit = _aircraft_cache.get(icao24)
    if hit and time.time() - hit[1] < _TTL:
        return hit[0]
    data = await _get_json(config.HEXDB_AIRCRAFT_URL.format(
        hex=urllib.parse.quote(icao24, safe="")))
    info = None
    if data:
        info = {
            "registration": data.get("Registration"),
            "type": data.get("Type"),
            "icao_type": data.get("ICAOTypeCode"),
            "manufacturer": data.get("Manufacturer"),
            "operator": data.get("RegisteredOwners"),
        }
    _remember(_aircraft_cache, icao24, info)
    return info


async def route_info(callsign):
    callsign = (callsign or "").strip().upper()
    if not callsign:
        return None
    hit = _route_cache.get(callsign)
    if hit and time.time() - hit[1] < _TTL:
        return hit[0]
    data = await _get_json(config.HEXDB_ROUTE_URL.format(
        callsign=urllib.parse.quote(callsign, safe="")))
    info = None
    # hexdb returns { "route": "KSFO-KJFK", "callsign": ..., "flightno": ... }
    if data and data.get("route"):
        parts = str(data["route"]).split("-")
        info = {
            "route": data.get("route"),
            "origin": parts[0] if parts else None,
            "destination": parts[-1] if len(parts) > 1 else None,
            "flight_number": data.get("flightno"),
        }
    _remember(_route_cache, callsign, info)
    return info


async def adsbdb_route(callsign):
    """Route from adsbdb.com (free, keyless).

    hexdb's route table is often an old rotation for the callsign; adsbdb is
    more current for the leg being flown, so it is tried when hexdb does not
    name this field. Returns {origin, destination, airline} or None.
    """
    callsign = (callsign or "").strip().upper()
    if not callsign:
        return None
    hit = _adsb_cache.get(callsign)
    if hit and time.time() - hit[1] < _TTL:
        return hit[0]
    info = None
    try:
        async with httpx.AsyncClient(
                timeout=8.0, headers={"User-Agent": config.USER_AGENT}) as c:
            r = await c.get("https://api.adsbdb.com/v0/callsign/%s" % callsign)
            if r.status_code == 200:
                fr = ((r.json() or {}).get("response") or {}).get("flightroute") or {}
                o, d = fr.get("origin") or {}, fr.get("destination") or {}
                if o.get("icao_code") and d.get("icao_code"):
                    info = {
                        "origin": o["icao_code"], "destination": d["icao_code"],
                        "origin_name": o.get("name"), "destination_name": d.get("name"),
                        "destination_city": d.get("municipality"),
                        "destination_iata": d.get("iata_code"),
                        "airline": (fr.get("airline") or {}).get("name"),
                    }
    except Exception:  # noqa: BLE001 - a missing route is not an error
        info = None
    _remember(_adsb_cache, callsign, info)
    return info


async def enrich(icao24, callsign):
    # The two lookups are independent; don't make the panel wait for them in
    # series (and never let one failure cancel the other).
    ac, rt = await asyncio.gather(
        aircraft_info(icao24), route_info(callsign), return_exceptions=True
    )
    if isinstance(ac, Exception):
        ac = None
    if isinstance(rt, Exception):
        rt = None
    return {"aircraft": ac, "route": rt}
