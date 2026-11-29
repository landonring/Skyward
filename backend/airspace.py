"""Restricted airspace: FAA Special Use Airspace (SUA) + Temporary Flight
Restrictions (TFRs), with the *reason* each exists.

SUA comes back as reliable GeoJSON polygons from the FAA ArcGIS service.
TFRs are scraped from tfr.faa.gov: metadata is always available; geometry is
best-effort (FAA's per-TFR XML is inconsistent), degrading to a list entry with
a link to the official graphic.
"""
import re
import time
import asyncio
import httpx

from . import config

_TYPE_LABEL = {
    "P": "Prohibited Area", "R": "Restricted Area", "W": "Warning Area",
    "A": "Alert Area", "M": "Military Operations Area (MOA)", "D": "Danger Area",
    "N": "National Security Area",
}

_cache = {
    "sua": {"data": None, "ts": 0.0, "retry_at": 0.0},
    "tfr": {"data": None, "ts": 0.0, "retry_at": 0.0},
}
_locks = {name: asyncio.Lock() for name in _cache}


def _client():
    return httpx.AsyncClient(
        timeout=30.0, follow_redirects=True,
        headers={"User-Agent": config.USER_AGENT},
    )


# ----------------------------------------------------------------------------
# Special Use Airspace
# ----------------------------------------------------------------------------
async def _fetch_sua():
    features = []
    offset = 0
    page = 2000
    async with _client() as c:
        for _ in range(10):  # hard cap: 20k features
            params = {
                "where": "TYPE_CODE IN ('P','R','W','A','M','N')",
                "outFields": ("NAME,TYPE_CODE,CLASS,UPPER_DESC,LOWER_DESC,"
                              "REMARKS,CONT_AGENT,TIMESOFUSE,CITY,STATE"),
                "returnGeometry": "true",
                "outSR": "4326",
                "f": "geojson",
                "resultOffset": offset,
                "resultRecordCount": page,
            }
            r = await c.get(config.FAA_SUA_URL, params=params)
            r.raise_for_status()
            gj = r.json()
            feats = gj.get("features", [])
            for f in feats:
                p = f.get("properties", {})
                tc = (p.get("TYPE_CODE") or "").strip()
                features.append({
                    "type": "Feature",
                    "geometry": f.get("geometry"),
                    "properties": {
                        "category": "sua",
                        "name": p.get("NAME"),
                        "type_code": tc,
                        "type_label": _TYPE_LABEL.get(tc, p.get("CLASS") or "Special Use Airspace"),
                        "why": _sua_why(p),
                        "lower": p.get("LOWER_DESC"),
                        "upper": p.get("UPPER_DESC"),
                        "controlling_agency": p.get("CONT_AGENT"),
                        "times_of_use": p.get("TIMESOFUSE"),
                        "location": ", ".join(x for x in [p.get("CITY"), p.get("STATE")] if x),
                    },
                })
            if not gj.get("properties", {}).get("exceededTransferLimit") and len(feats) < page:
                break
            offset += page
    return {"type": "FeatureCollection", "features": features}


def _sua_why(p):
    tc = (p.get("TYPE_CODE") or "").strip()
    base = {
        "P": "Flight prohibited for security/national reasons.",
        "R": "Restricted: hazards to aircraft such as artillery, missiles, or military activity.",
        "W": "Warning area over international waters; hazardous military activity.",
        "A": "Alert area: high volume of pilot training or unusual aerial activity.",
        "M": "Military Operations Area: military training separated from civil traffic.",
        "N": "National Security Area; voluntary avoidance requested.",
    }.get(tc, "Special use airspace.")
    remarks = (p.get("REMARKS") or "").strip()
    if remarks and remarks.upper() not in ("NONE", "N/A"):
        base += " " + remarks
    return base


# ----------------------------------------------------------------------------
# Temporary Flight Restrictions
# ----------------------------------------------------------------------------
async def _fetch_tfr_list():
    """Fetch the FAA TFR JSON list (notam_id, type, facility, state, ...)."""
    async with _client() as c:
        r = await c.get(config.FAA_TFR_LIST_URL)
        r.raise_for_status()
        items = r.json()
    rows = []
    for t in items:
        notam = t.get("notam_id", "")
        tid = notam.replace("/", "_")
        rows.append({
            "id": tid,
            "notam": notam,
            "type": t.get("type", "TFR"),
            "description": t.get("description", ""),
            "state": t.get("state", ""),
            "facility": t.get("facility", ""),
            "url": config.FAA_TFR_PAGE_TMPL.format(id=tid),
            "xml": config.FAA_TFR_XML_TMPL.format(id=tid),
        })
    return rows


# FAA TFR XML encodes vertices as <geoLat>48.375N</geoLat><geoLong>119.175W</geoLong>
# (decimal degrees + hemisphere), in ring order — including circles (polygonized).
_GEOLAT_RE = re.compile(r"<geoLat>\s*([\d.]+)\s*([NS])", re.IGNORECASE)
_GEOLONG_RE = re.compile(r"<geoLong>\s*([\d.]+)\s*([EW])", re.IGNORECASE)


def _extract_ring(xml_text):
    """Return a list of [lon, lat] pairs from the TFR XML, best effort."""
    lats = [(float(v), h) for v, h in _GEOLAT_RE.findall(xml_text)]
    lons = [(float(v), h) for v, h in _GEOLONG_RE.findall(xml_text)]
    n = min(len(lats), len(lons))
    ring = []
    for i in range(n):
        la = lats[i][0] * (-1 if lats[i][1].upper() == "S" else 1)
        lo = lons[i][0] * (-1 if lons[i][1].upper() == "W" else 1)
        if -90 <= la <= 90 and -180 <= lo <= 180:
            ring.append([lo, la])
    return ring


async def _fetch_tfr_geometry(c, tfr):
    try:
        r = await c.get(tfr["xml"])
        if r.status_code != 200:
            return None
        ring = _extract_ring(r.text)
    except Exception:  # noqa: BLE001
        return None
    if not ring:
        return None
    if len(ring) >= 3:
        if ring[0] != ring[-1]:
            ring = ring + [ring[0]]
        geom = {"type": "Polygon", "coordinates": [ring]}
    else:
        geom = {"type": "Point", "coordinates": ring[0]}
    return geom


async def _fetch_tfr():
    rows = await _fetch_tfr_list()
    features = []
    async with _client() as c:
        # Limit concurrent geometry fetches to be polite to the FAA server.
        sem = asyncio.Semaphore(6)

        async def one(t):
            async with sem:
                geom = await _fetch_tfr_geometry(c, t)
            return t, geom

        results = await asyncio.gather(*[one(t) for t in rows], return_exceptions=True)
    for res in results:
        if isinstance(res, Exception):
            continue
        t, geom = res
        why = t["type"]
        if t["description"]:
            why = "%s — %s" % (t["type"], t["description"])
        features.append({
            "type": "Feature",
            "geometry": geom,  # may be None -> list-only entry
            "properties": {
                "category": "tfr",
                "name": t["notam"],
                "type_label": "Temporary Flight Restriction",
                "why": why,
                "state": t["state"],
                "url": t["url"],
            },
        })
    return {"type": "FeatureCollection", "features": features}


# ----------------------------------------------------------------------------
# Cached accessors
# ----------------------------------------------------------------------------
async def _cached(name, ttl, fetch):
    c = _cache[name]
    now = time.time()
    if c["data"] is not None and now - c["ts"] <= ttl:
        return c["data"]
    if now < c["retry_at"]:
        return c["data"] or {"type": "FeatureCollection", "features": []}

    async with _locks[name]:
        # Re-check after waiting for another request's refresh.
        now = time.time()
        if c["data"] is not None and now - c["ts"] <= ttl:
            return c["data"]
        if now < c["retry_at"]:
            return c["data"] or {"type": "FeatureCollection", "features": []}
        try:
            c["data"] = await fetch()
            c["ts"] = time.time()
            c["retry_at"] = 0.0
        except Exception as e:  # noqa: BLE001
            c["retry_at"] = now + 300   # don't hammer a failing FAA feed
            if c["data"] is None:
                c["data"] = {"type": "FeatureCollection", "features": [], "error": str(e)}
        return c["data"]


async def get_sua():
    return await _cached("sua", config.SUA_INTERVAL, _fetch_sua)


async def get_tfr():
    return await _cached("tfr", config.TFR_INTERVAL, _fetch_tfr)
