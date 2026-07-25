"""Aircraft & route enrichment via hexdb.io (free, no API key).

Results are cached in-memory for the process lifetime. Failures degrade
gracefully to `None` fields — enrichment is best-effort.
"""
import time
import httpx

from . import config

_aircraft_cache = {}   # icao24 -> (data, ts)
_route_cache = {}      # callsign -> (data, ts)
_TTL = 86400           # 24h; airframe/route data changes slowly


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
    data = await _get_json(config.HEXDB_AIRCRAFT_URL.format(hex=icao24))
    info = None
    if data:
        info = {
            "registration": data.get("Registration"),
            "type": data.get("Type"),
            "icao_type": data.get("ICAOTypeCode"),
            "manufacturer": data.get("Manufacturer"),
            "operator": data.get("RegisteredOwners"),
        }
    _aircraft_cache[icao24] = (info, time.time())
    return info


async def route_info(callsign):
    callsign = (callsign or "").strip().upper()
    if not callsign:
        return None
    hit = _route_cache.get(callsign)
    if hit and time.time() - hit[1] < _TTL:
        return hit[0]
    data = await _get_json(config.HEXDB_ROUTE_URL.format(callsign=callsign))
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
    _route_cache[callsign] = (info, time.time())
    return info


async def enrich(icao24, callsign):
    ac = await aircraft_info(icao24)
    rt = await route_info(callsign)
    return {"aircraft": ac, "route": rt}
