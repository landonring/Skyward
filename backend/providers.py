"""Backup live-flight data sources.

When OpenSky fails or is rate-limited, fall back to free community ADS-B
networks (no API key required). They share the readsb / "re-api" JSON shape and
are queried by center point + radius, so we convert the bbox and normalize the
result into the same aircraft schema OpenSky produces (SI units: metres, m/s).
"""
import math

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
    r = int(min(250, math.ceil(math.hypot(d_lat_nm, d_lon_nm)) + 1))
    return round(clat, 4), round(clon, 4), max(1, r)


def _num(v):
    return v if isinstance(v, (int, float)) else None


def parse_readsb(items, bbox):
    out = []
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
        out.append({
            "icao24": (a.get("hex") or "").lower(),
            "callsign": (a.get("flight") or "").strip(),
            "origin_country": None,
            "lon": lon, "lat": lat,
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


async def fetch(bbox):
    """Try each backup provider until one returns aircraft.
    Returns (aircraft_list, source_name) or None."""
    if not bbox:
        return None
    clat, clon, r = _center_radius(bbox)
    headers = {"User-Agent": config.USER_AGENT}
    async with httpx.AsyncClient(timeout=12.0, headers=headers) as c:
        for p in PROVIDERS:
            try:
                url = p["url"].format(lat=clat, lon=clon, r=r)
                resp = await c.get(url)
                if resp.status_code != 200:
                    continue
                items = (resp.json() or {}).get("ac") or []
                parsed = parse_readsb(items, bbox)
                if parsed:
                    return parsed, p["name"]
            except Exception:  # noqa: BLE001
                continue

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
