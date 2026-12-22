"""FastAPI application: JSON API + static frontend (SPA) for the ATC scope."""
from fastapi import FastAPI, Query, HTTPException, Body, Request
from fastapi.responses import StreamingResponse, JSONResponse, FileResponse, Response, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.gzip import GZipMiddleware

import asyncio
import json
import re
import time
from urllib.parse import urlsplit

from . import config
from .opensky import client as opensky
from .version import __version__
from . import (
    enrich, airspace, feeds, airports, layout, transcribe, chat, acars, photos,
    history, news, ai, airportops, weather, weather_radar, flight, cameras,
    providers, satellites, events, launches, updates, records,
)

app = FastAPI(title="Skyward")
# The map is served every aircraft on the planet in one payload; gzip keeps
# that a few hundred KB instead of a few MB.
app.add_middleware(GZipMiddleware, minimum_size=2048)

FRONTEND_DIR = config.ROOT / "frontend"
INDEX = FRONTEND_DIR / "index.html"

_HEX_RE = re.compile(r"^[0-9a-fA-F]{6}$")
_IDENT_RE = re.compile(r"^[A-Za-z0-9_-]{1,12}$")


def _text(value, limit):
    """Coerce an optional request field to a bounded string."""
    return str(value or "").strip()[:limit]


def _bbox(lamin, lamax, lomin, lomax):
    """Validate a geographic rectangle, returning None when no bbox was sent."""
    if None in (lamin, lamax, lomin, lomax):
        return None
    if not (-90 <= lamin <= 90 and -90 <= lamax <= 90
            and -180 <= lomin <= 180 and -180 <= lomax <= 180):
        raise HTTPException(status_code=400, detail="invalid bounding box")
    if lomin > lomax:
        raise HTTPException(status_code=400, detail="bounding box crosses the antimeridian")
    # A collapsed box (zero-size map, mid-resize) is still a valid place to
    # look at: widen it a little instead of failing the whole request.
    if lamax - lamin < 0.02:
        mid = (lamin + lamax) / 2
        lamin, lamax = max(-90.0, mid - 0.01), min(90.0, mid + 0.01)
    if lomax - lomin < 0.02:
        mid = (lomin + lomax) / 2
        lomin, lomax = max(-180.0, mid - 0.01), min(180.0, mid + 0.01)
    return (lamin, lamax, lomin, lomax)


@app.middleware("http")
async def no_cache_static(request, call_next):
    """Never let the browser cache the app shell/assets — otherwise an updated
    build leaves stale JS running against a changed API."""
    resp = await call_next(request)
    p = request.url.path
    if p == "/" or p.startswith("/js") or p.startswith("/css") or not p.startswith("/api"):
        resp.headers["Cache-Control"] = "no-store, must-revalidate"
    return resp


# ---- status & config ------------------------------------------------------
@app.get("/api/news")
async def faa_news():
    """FAA system status (ground stops, delays, closures) + FAA headlines."""
    return await news.get()


@app.get("/api/ai")
async def ai_status():
    """Which AI provider is configured and where it points."""
    return ai.settings()


@app.get("/api/status")
async def status():
    s = opensky.status()
    s["version"] = __version__
    s["home"] = {
        "lat": config.HOME_LAT,
        "lon": config.HOME_LON,
        "radius_mi": config.NEAR_RADIUS_MI,
    }
    return s


# ---- orbital objects ------------------------------------------------------
@app.get("/api/satellites")
async def orbital_objects():
    """Space stations and satellites, positioned from the cached TLE catalog."""
    return await satellites.get()


@app.get("/api/satellites/passes")
async def orbital_passes(
    norad: int = Query(None), lat: float = Query(None), lon: float = Query(None),
    hours: float = Query(24), min_elevation: float = Query(10),
):
    """Visible passes for one spacecraft from the viewer's home position."""
    return await satellites.passes(norad, lat, lon, hours, min_elevation)


@app.get("/api/launches")
async def space_launches(limit: int = Query(12)):
    """The next scheduled rocket launches, soonest first."""
    return await launches.upcoming(max(1, min(int(limit), 30)))


# ---- live event log / watchlist ------------------------------------------
@app.get("/api/events")
async def live_events(since: float = Query(0), limit: int = Query(100)):
    return {"events": events.recent(since, limit)}


@app.get("/api/watchlist")
async def get_watchlist():
    return {"watchlist": events.watchlist()}


@app.post("/api/watchlist")
async def add_watch(payload: dict = Body(...)):
    value = _text(payload.get("value"), 64)
    if not value:
        raise HTTPException(status_code=400, detail="watch value required")
    row = events.add_watch(value)
    if not row:
        raise HTTPException(status_code=400, detail="could not save watch")
    return row


@app.delete("/api/watchlist/{watch_id}")
async def delete_watch(watch_id: int):
    if not events.remove_watch(watch_id):
        raise HTTPException(status_code=404, detail="watch not found")
    return {"ok": True}


# ---- weather radar + hazard overlays -------------------------------------
@app.get("/api/weather")
async def weather_overlays():
    radar, advisories = await asyncio.gather(
        weather_radar.radar(), weather_radar.advisories(),
    )
    return {"radar": radar, "advisories": advisories}


# ---- live aircraft --------------------------------------------------------
@app.get("/api/states")
async def states(
    lamin: float = Query(None), lamax: float = Query(None),
    lomin: float = Query(None), lomax: float = Query(None),
):
    bbox = _bbox(lamin, lamax, lomin, lomax)
    data = await opensky.get_region(bbox)
    data["status"] = opensky.status()
    # Every fresh snapshot also feeds the playback recorder (it self-throttles).
    history.record(data.get("aircraft"), bbox, data.get("source") or "")
    return data


@app.get("/api/states/world")
async def states_world():
    """Every aircraft one feed can see, worldwide — the globe's wide view."""
    data = await opensky.get_world()
    history.record(data.get("aircraft"), None, data.get("source") or "")
    return data


@app.get("/api/global")
async def global_count():
    return await opensky.get_global_count()


@app.get("/api/emergencies/global")
async def emergencies_global():
    return await opensky.get_global_emergencies()


# ---- aircraft enrichment --------------------------------------------------
async def _route_coords(rt):
    """Attach airport coordinates to a route so the map can draw the trail from
    where the flight actually took off.

    hexdb reports the whole rotation, e.g. "KATL-KHSV-KATL", so every stop is
    returned: the client picks the one behind the aircraft rather than always
    assuming the first ident was the departure field. Best effort — idents may
    be IATA, private strips, or simply unknown."""
    if not rt:
        return rt
    idents = []
    raw = str(rt.get("route") or "")
    for part in raw.split("-"):
        ident = (part or "").strip().upper()
        if ident and ident not in idents:
            idents.append(ident)
    for key in ("origin", "destination"):
        ident = (rt.get(key) or "").strip().upper()
        if ident and ident not in idents:
            idents.append(ident)

    stops = []
    for ident in idents:
        try:
            ap = await airports.get(ident)
        except Exception:  # noqa: BLE001 - airport DB is optional here
            ap = None
        if ap:
            stops.append({
                "ident": ident,
                "lat": ap["lat"], "lon": ap["lon"],
                "name": ap.get("name"),
            })
            if ident == (rt.get("origin") or "").strip().upper():
                rt["origin_lat"], rt["origin_lon"] = ap["lat"], ap["lon"]
                rt["origin_name"] = ap.get("name")
            if ident == (rt.get("destination") or "").strip().upper():
                rt["destination_lat"], rt["destination_lon"] = ap["lat"], ap["lon"]
                rt["destination_name"] = ap.get("name")
    if stops:
        rt["stops"] = stops
    return rt


@app.get("/api/aircraft/type/{type_code}")
async def aircraft_by_type(type_code: str):
    """Live aircraft of one ICAO type (B742, A359, …), worldwide.

    The worldwide OpenSky feed does not carry type codes, so a type search is
    resolved against the community network instead of silently finding nothing.
    """
    code = _text(type_code, 4).upper()
    if not re.fullmatch(r"[A-Z0-9]{2,4}", code):
        raise HTTPException(status_code=400, detail="invalid aircraft type")
    return {"aircraft": await providers.lookup_type(code)}


@app.get("/api/aircraft/search")
async def aircraft_search(q: str = Query(""), limit: int = Query(8)):
    """Live aircraft by callsign, registration or ICAO24, worldwide.

    The map is a worldwide snapshot; this is the fallback that finds a contact
    the snapshot happens to be missing (most military traffic, and anything
    that joined since the last sweep).
    """
    return {"aircraft": await providers.search_aircraft(_text(q, 24), max(1, min(limit, 12)))}


@app.get("/api/aircraft/{icao24}")
async def aircraft(icao24: str, callsign: str = Query("")):
    if not _HEX_RE.match(icao24 or ""):
        raise HTTPException(status_code=400, detail="invalid ICAO24 hex code")
    info = await enrich.enrich(icao24.lower(), _text(callsign, 12))
    await _route_coords((info or {}).get("route"))
    return info


@app.get("/api/flight/{flight_number}")
async def flight_lookup(flight_number: str):
    """Resolve a passenger flight number to a live aircraft and its ATC feed."""
    if not flight.valid(flight_number):
        raise HTTPException(status_code=400, detail="invalid flight number")
    return await flight.lookup(flight_number)


@app.get("/api/aircraft/{icao24}/records")
async def aircraft_records(
    icao24: str,
    registration: str = Query(""),
    type: str = Query(""),
    manufacturer: str = Query(""),
):
    """Public airframe records: FAA registry, NTSB cases, FAA and EASA ADs."""
    if not _HEX_RE.match(icao24 or ""):
        raise HTTPException(status_code=400, detail="invalid ICAO24 hex code")
    return await records.for_aircraft(
        icao24.lower(),
        registration=_text(registration, 16),
        type_name=_text(type, 40),
        manufacturer=_text(manufacturer, 40),
    )


@app.get("/api/aircraft/{icao24}/photo")
async def aircraft_photo(
    icao24: str,
    type: str = Query(""),
    registration: str = Query(""),
    manufacturer: str = Query(""),
):
    """A photo of this airframe (Planespotters), else of its type (Commons)."""
    if not _HEX_RE.match(icao24 or ""):
        raise HTTPException(status_code=400, detail="invalid ICAO24 hex code")
    return await photos.for_aircraft(
        icao24.lower(),
        registration=_text(registration, 16),
        type_name=_text(type, 40),
        manufacturer=_text(manufacturer, 30),
    )


@app.get("/api/acars/{icao24}")
async def acars_messages(icao24: str):
    if not _HEX_RE.match(icao24 or ""):
        raise HTTPException(status_code=400, detail="invalid ICAO24 hex code")
    return {"messages": await acars.for_aircraft(icao24.lower())}


@app.post("/api/acars/translate")
async def acars_translate(payload: dict = Body(...)):
    mid = _text(payload.get("id"), 120)
    if not mid:
        raise HTTPException(status_code=400, detail="missing id")
    explanation = await acars.translate(
        mid, _text(payload.get("label"), 12), _text(payload.get("text"), 4000),
        api_key=_text(payload.get("ollama_api_key"), 500) or None,
    )
    return {"explanation": explanation}


# ---- airports -------------------------------------------------------------
@app.get("/api/airports/search")
async def airport_search(q: str = Query(""), limit: int = Query(12)):
    results = await airports.search(_text(q, 64), max(1, min(limit, 25)))
    # Flag airports that have curated LiveATC feeds.
    feed_map = {a["icao"].upper(): a for a in feeds.catalog()}
    for r in results:
        r["has_feeds"] = r["ident"].upper() in feed_map or r.get("icao", "").upper() in feed_map
    return results


@app.get("/api/airports/nearby")
async def airports_nearby(
    lamin: float = Query(...), lamax: float = Query(...),
    lomin: float = Query(...), lomax: float = Query(...),
    limit: int = Query(400),
):
    box = _bbox(lamin, lamax, lomin, lomax)
    return await airports.nearby(box[0], box[1], box[2], box[3],
                                 max(1, min(limit, 800)))


@app.get("/api/airport/{ident}")
async def airport_detail(ident: str):
    if not _IDENT_RE.match(ident or ""):
        raise HTTPException(status_code=400, detail="invalid airport ident")
    rec = await airports.get(ident)
    if not rec:
        raise HTTPException(status_code=404, detail="Unknown airport")
    # Attach curated ATC feeds if we have them for this airport.
    key = ident.upper()
    for ap in feeds.catalog():
        if ap["icao"].upper() == key:
            rec["feeds"] = ap.get("feeds", [])
            break
    rec.setdefault("feeds", [])
    return rec


@app.get("/api/airport/{ident}/ops")
async def airport_ops(ident: str):
    """Today's movements, live ground traffic and the departures board."""
    if not _IDENT_RE.match(ident or ""):
        raise HTTPException(status_code=400, detail="invalid airport ident")
    rec = await airports.get(ident)
    if not rec:
        raise HTTPException(status_code=404, detail="Unknown airport")
    key = ident.upper()
    for ap in feeds.catalog():
        if ap["icao"].upper() == key:
            rec["feeds"] = ap.get("feeds", [])
            break
    rec.setdefault("feeds", [])
    return await airportops.ops(rec)


@app.get("/api/airport/{ident}/dashboard")
async def airport_dashboard(ident: str):
    """Weather, FAA status and tracked movement totals for one airport.

    The live traffic board itself is classified in the browser from the
    all-aircraft feed; this route deliberately does not touch the slower OSM
    layout or the enrichment-heavy departures board. Weather and NAS status
    are both cached upstream, so this stays cheap enough for periodic refresh.
    """
    if not _IDENT_RE.match(ident or ""):
        raise HTTPException(status_code=400, detail="invalid airport ident")
    rec = await airports.get(ident)
    if not rec:
        raise HTTPException(status_code=404, detail="Unknown airport")

    station = (rec.get("icao") or rec.get("ident") or "").strip().upper()
    us_only = (rec.get("country") or "").upper() != "US"
    if us_only:
        # Don't make an international field wait on the US-only FAA feed.
        weather_result = await weather.get(station)
        news_result = {
            "updated": None, "alerts": [], "errors": [], "fetched_at": None,
        }
    else:
        weather_result, news_result = await asyncio.gather(
            weather.get(station), news.get(), return_exceptions=True)
    if isinstance(weather_result, Exception):
        weather_result = weather._unavailable(
            station, "Weather service unavailable: %s" % weather_result)
    if isinstance(news_result, Exception):
        news_result = {
            "updated": None, "alerts": [], "errors": [
                "NAS status: %s" % news_result],
            "fetched_at": None,
        }

    codes = {str(v).strip().upper() for v in (
        rec.get("ident"), rec.get("icao"), rec.get("iata")) if v}
    alerts = [a for a in (news_result.get("alerts") or [])
              if str(a.get("airport") or "").strip().upper() in codes]
    nas_errors = [e for e in (news_result.get("errors") or [])
                  if str(e).startswith("NAS status")]

    return {
        "ident": rec["ident"],
        "updated": int(time.time()),
        "stats": airportops.today(rec["ident"]),
        "weather": weather_result,
        "faa": {
            "us_only": us_only,
            "alerts": alerts,
            "updated": news_result.get("updated"),
            "fetched_at": news_result.get("fetched_at"),
            "available": not nas_errors,
            "stale": bool(nas_errors and alerts),
            "errors": nas_errors,
        },
    }


@app.get("/api/airport/{ident}/layout")
async def airport_layout(ident: str):
    if not _IDENT_RE.match(ident or ""):
        raise HTTPException(status_code=400, detail="invalid airport ident")
    return await layout.get_layout(ident)


# ---- airport cameras ------------------------------------------------------
@app.get("/api/faa/cameras/{camera_id}/image")
async def faa_camera_image(camera_id: int):
    """Redirect to the newest frame for a catalogued FAA weather camera."""
    if not cameras.has_faa_camera(camera_id):
        raise HTTPException(status_code=404, detail="camera not found")
    try:
        url = await cameras.faa_latest_image(camera_id)
    except Exception:  # noqa: BLE001 - source outage should not break the app
        raise HTTPException(status_code=502, detail="FAA camera image unavailable")
    return RedirectResponse(url, status_code=307,
                            headers={"Cache-Control": "public, max-age=300"})


@app.get("/api/cameras")
async def camera_catalog(live: bool = False):
    """Every airport camera Skyward knows about, live video first.

    `?live=true` returns only the curated live-video feeds, without waiting
    for the broader AviationWX weathercam snapshot.
    """
    rows = cameras.live_catalog() if live else await cameras.catalog()
    return {
        "updated": int(time.time()),
        "cameras": rows,
        "counts": cameras.status(),
    }


@app.get("/api/airport/{ident}/cameras")
async def airport_cameras(ident: str):
    if not _IDENT_RE.match(ident or ""):
        raise HTTPException(status_code=400, detail="invalid airport ident")
    rows = await cameras.for_airport(ident)
    return {
        "ident": ident.upper(),
        "cameras": rows,
        "counts": cameras.status(),
    }


# ---- playback -------------------------------------------------------------
@app.get("/api/playback/timeline")
async def playback_timeline(seconds: int = Query(86400)):
    """Recorded frame times for the last 1 h / 12 h / 24 h / 7 d."""
    return history.timeline(seconds)


@app.get("/api/playback/frame")
async def playback_frame(
    ts: int = Query(...),
    lamin: float = Query(None), lamax: float = Query(None),
    lomin: float = Query(None), lomax: float = Query(None),
):
    bbox = _bbox(lamin, lamax, lomin, lomax)
    return history.frame(ts, bbox)


@app.get("/api/playback/status")
async def playback_status():
    return history.stats()


@app.on_event("startup")
async def _start_history_sampler():
    # Keeps a rolling week of traffic around home even with no browser open.
    history.start_sampler()
    asyncio.create_task(_live_feed_loop())
    asyncio.create_task(_warm_airport_db())


async def _warm_airport_db():
    """Load the airport catalogue at boot.

    The movement counter maps every ground/air transition to a field, so it
    needs the catalogue even when nobody has opened an airport yet — otherwise
    today's takeoff/landing counts would start only at the first search.
    """
    try:
        await airports.ensure_loaded()
    except Exception:  # noqa: BLE001 - downloads retry when a request needs them
        pass


async def _live_feed_loop():
    """Keep the whole-world picture fresh, forever, in the background.

    No request ever waits on this: the map reads whatever is in the store and a
    sweep replaces it when it lands. That is what makes every plane always
    loaded instead of arriving when you pan over it.
    """
    await asyncio.sleep(0.5)
    while True:
        source = None
        try:
            source = await opensky.refresh_live()
        except Exception:  # noqa: BLE001 - a feed hiccup must not kill the loop
            source = None
        # OpenSky's worldwide call is one request: ~85 s apart fits the 4,000
        # daily credits, and the anonymous fallback pool gets a much slower
        # cadence (it is only 400 credits). A free sweep already took a minute.
        if (source or "").startswith("OpenSky"):
            await asyncio.sleep(90 if opensky._live.get("auth") else 240)
        else:
            await asyncio.sleep(5)


# ---- restricted airspace --------------------------------------------------
@app.get("/api/airspace/sua")
async def sua():
    return await airspace.get_sua()


@app.get("/api/airspace/tfr")
async def tfr():
    return await airspace.get_tfr()


# ---- ATC audio ------------------------------------------------------------
@app.get("/api/feeds")
async def feed_catalog():
    return feeds.catalog()


@app.get("/api/audio/{feed_id}")
async def audio(feed_id: str):
    if feed_id not in feeds.VALID_FEED_IDS:
        raise HTTPException(status_code=404, detail="Unknown feed id")
    try:
        gen = await feeds.stream(feed_id)
    except RuntimeError as e:
        # 404 when the feed itself is offline on LiveATC, 503 when the stream
        # host can't be reached at all — "Bad Gateway" told the listener nothing
        # and pointed the browser console at a proxy problem that didn't exist.
        detail = str(e)
        code = 404 if "offline on LiveATC" in detail else 503
        raise HTTPException(status_code=code, detail=detail)
    return StreamingResponse(gen, media_type="audio/mpeg")


@app.get("/api/audio/{feed_id}/probe")
async def audio_probe(feed_id: str):
    """Is this feed reachable right now? Lets the player explain a silent
    stream instead of showing 'buffering…' forever."""
    if feed_id not in feeds.VALID_FEED_IDS:
        raise HTTPException(status_code=404, detail="Unknown feed id")
    return await feeds.probe(feed_id)


# ---- live ATC transcription (Whisper) + explanation (Skyward Bot) ---------
# The visitor's Skyward Bot key is sent in the POST body, never in the URL —
# query strings end up in server access logs and proxy logs.
@app.post("/api/transcribe/capability")
async def transcribe_capability(payload: dict = Body(None)):
    key = _text((payload or {}).get("key"), 500)
    return await transcribe.capability(api_key=key or None)


@app.post("/api/transcribe/{feed_id}")
async def transcribe_feed(feed_id: str, payload: dict = Body(None)):
    if feed_id not in feeds.VALID_FEED_IDS:
        raise HTTPException(status_code=404, detail="Unknown feed id")
    key = _text((payload or {}).get("key"), 500)

    async def event_gen():
        try:
            async for ev in transcribe.stream(feed_id, api_key=key or None):
                yield "data: " + json.dumps(ev) + "\n\n"
        except Exception as e:  # noqa: BLE001
            yield "data: " + json.dumps({"type": "error", "message": str(e)}) + "\n\n"

    return StreamingResponse(event_gen(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive",
    })


# ---- ask-the-AI about the live airport (Skyward Bot) -----------------------
@app.post("/api/chat")
async def chat_ask(payload: dict = Body(...)):
    q = _text(payload.get("question"), 2000)
    if not q:
        raise HTTPException(status_code=400, detail="empty question")
    return await chat.ask(
        q, _text(payload.get("context"), 12000),
        api_key=_text(payload.get("ollama_api_key"), 500) or None,
    )


# Note: the old runtime key-setup and local vote endpoints were removed.
# Keys are configured in .env (owner) or kept in the visitor's browser and
# sent per-request; votes/ads/bug-reports/admin live on the deployed website
# (Cloudflare Worker, see cf/src/admin.ts) — not on the local tracker.
# Settings' "report a bug" posts cross-origin straight to that site.


# ---- updates --------------------------------------------------------------
@app.get("/api/update")
async def update_check(force: int = Query(0)):
    """Is a newer Skyward release available? Cached for 10 minutes."""
    return await updates.check(bool(force))


@app.post("/api/update/install")
async def update_install(request: Request):
    """Download, verify and swap in the newest release (macOS app only)."""
    # A page on another site must not be able to trigger a bundle swap on the
    # user's machine just because the local server is running.
    origin = request.headers.get("origin")
    if origin and urlsplit(origin).netloc != request.headers.get("host", ""):
        raise HTTPException(status_code=403, detail="cross-origin update blocked")
    return await updates.install()


@app.get("/api/health")
async def health():
    return JSONResponse({"ok": True})


@app.get("/favicon.ico")
@app.get("/favicon.svg")
async def favicon():
    return FileResponse(str(FRONTEND_DIR / "favicon.svg"), media_type="image/svg+xml")


@app.get("/robots.txt")
async def robots():
    return FileResponse(str(FRONTEND_DIR / "robots.txt"), media_type="text/plain")


# ---- installable app (PWA) ------------------------------------------------
@app.get("/manifest.webmanifest")
async def manifest():
    return FileResponse(
        str(FRONTEND_DIR / "manifest.webmanifest"),
        media_type="application/manifest+json",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/sw.js")
async def service_worker():
    """The worker must live at the origin root to control the whole app."""
    return FileResponse(
        str(FRONTEND_DIR / "sw.js"),
        media_type="application/javascript",
        headers={
            "Cache-Control": "no-cache, must-revalidate",
            "Service-Worker-Allowed": "/",
        },
    )


# ---- static assets + SPA fallback ----------------------------------------
# The marketing site (landing page) now lives separately in
# website/, deployed to Cloudflare — this backend only serves the tracker
# app itself, so "/" renders the radar SPA directly (see spa() below).
@app.get("/config.js")
async def config_js():
    """Runtime config for the browser.

    Holds no secrets: the Mapbox token is a public (pk.*) token and is served
    from .env so it never has to be committed to the frontend sources.
    """
    body = "window.SKYWARD_MAPBOX_TOKEN = %s;\n" % json.dumps(config.MAPBOX_TOKEN)
    return Response(body, media_type="application/javascript",
                    headers={"Cache-Control": "no-store"})


app.mount("/css", StaticFiles(directory=str(FRONTEND_DIR / "css")), name="css")
app.mount("/js", StaticFiles(directory=str(FRONTEND_DIR / "js")), name="js")
app.mount("/data", StaticFiles(directory=str(FRONTEND_DIR / "data")), name="data")
app.mount("/icons", StaticFiles(directory=str(FRONTEND_DIR / "icons")), name="icons")


@app.get("/trainer")
@app.get("/trainer/")
@app.get("/trainer/{rest:path}")
async def trainer_removed(rest: str = ""):
    """The radio trainer has been removed; don't let old links hit the SPA."""
    raise HTTPException(status_code=404, detail="Not found")


@app.get("/{full_path:path}")
async def spa(full_path: str):
    # Unknown API paths must 404 as JSON — never fall through to the SPA shell
    # (that would return HTML with a 200 and confuse API clients).
    if full_path == "api" or full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="Not found")
    # Any other non-API, non-asset path renders the single-page app (client
    # router handles /radar, /dashboard, /airport/KJFK, ...).
    return FileResponse(str(INDEX))
