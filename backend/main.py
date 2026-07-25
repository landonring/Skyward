"""FastAPI application: JSON API + static frontend (SPA) for the ATC scope."""
from fastapi import FastAPI, Query, HTTPException, Body, Depends, Response, Request
from fastapi.responses import StreamingResponse, JSONResponse, FileResponse
from fastapi.staticfiles import StaticFiles

import json
import secrets

from . import config
from .opensky import client as opensky
from . import (
    enrich, airspace, feeds, airports, layout, transcribe, chat, acars,
    keys, usage, admin, ads, votes,
)

VOTER_COOKIE = "skyward_voter"

app = FastAPI(title="Skyward")

FRONTEND_DIR = config.ROOT / "frontend"
INDEX = FRONTEND_DIR / "index.html"
LANDING = FRONTEND_DIR / "landing.html"
ADMIN_PAGE = FRONTEND_DIR / "admin.html"


@app.middleware("http")
async def no_cache_static(request, call_next):
    """Never let the browser cache the app shell/assets — otherwise an updated
    build leaves stale JS running against a changed API. Also feeds the
    admin center's lightweight, approximate usage counter."""
    usage.touch(request.client.host if request.client else None)
    resp = await call_next(request)
    p = request.url.path
    if p == "/" or p.startswith("/js") or p.startswith("/css") or not p.startswith("/api"):
        resp.headers["Cache-Control"] = "no-store, must-revalidate"
    return resp


# ---- status & config ------------------------------------------------------
@app.get("/api/status")
async def status():
    s = opensky.status()
    s["home"] = {
        "lat": config.HOME_LAT,
        "lon": config.HOME_LON,
        "radius_mi": config.NEAR_RADIUS_MI,
    }
    return s


# ---- live aircraft --------------------------------------------------------
@app.get("/api/states")
async def states(
    lamin: float = Query(None), lamax: float = Query(None),
    lomin: float = Query(None), lomax: float = Query(None),
):
    bbox = None
    if None not in (lamin, lamax, lomin, lomax):
        bbox = (lamin, lamax, lomin, lomax)
    data = await opensky.get_region(bbox)
    data["status"] = opensky.status()
    return data


@app.get("/api/global")
async def global_count():
    return await opensky.get_global_count()


@app.get("/api/emergencies/global")
async def emergencies_global():
    return await opensky.get_global_emergencies()


# ---- aircraft enrichment --------------------------------------------------
@app.get("/api/aircraft/{icao24}")
async def aircraft(icao24: str, callsign: str = Query("")):
    return await enrich.enrich(icao24, callsign)


@app.get("/api/acars/{icao24}")
async def acars_messages(icao24: str):
    return {"messages": await acars.for_aircraft(icao24)}


@app.post("/api/acars/translate")
async def acars_translate(payload: dict = Body(...)):
    mid = payload.get("id")
    if not mid:
        raise HTTPException(status_code=400, detail="missing id")
    explanation = await acars.translate(
        mid, payload.get("label"), payload.get("text") or "",
        api_key=payload.get("ollama_api_key") or None,
    )
    return {"explanation": explanation}


# ---- airports -------------------------------------------------------------
@app.get("/api/airports/search")
async def airport_search(q: str = Query(""), limit: int = Query(12)):
    results = await airports.search(q, min(limit, 25))
    # Flag airports that have curated LiveATC feeds.
    feed_map = {a["icao"].upper(): a for a in feeds.catalog()}
    for r in results:
        r["has_feeds"] = r["ident"].upper() in feed_map or r.get("icao", "").upper() in feed_map
    return results


@app.get("/api/airport/{ident}")
async def airport_detail(ident: str):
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


@app.get("/api/airport/{ident}/layout")
async def airport_layout(ident: str):
    return await layout.get_layout(ident)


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
        raise HTTPException(status_code=502, detail=str(e))
    return StreamingResponse(gen, media_type="audio/mpeg")


# ---- live ATC transcription (Whisper) + explanation (Skyward Bot) ---------
@app.get("/api/transcribe/capability")
async def transcribe_capability(key: str = Query(None)):
    return await transcribe.capability(api_key=key or None)


@app.get("/api/transcribe/{feed_id}")
async def transcribe_feed(feed_id: str, key: str = Query(None)):
    if feed_id not in feeds.VALID_FEED_IDS:
        raise HTTPException(status_code=404, detail="Unknown feed id")

    async def event_gen():
        try:
            async for ev in transcribe.stream(feed_id, api_key=key or None):
                yield "data: " + json.dumps(ev) + "\n\n"
        except Exception as e:  # noqa: BLE001
            yield "data: " + json.dumps({"type": "error", "message": str(e)}) + "\n\n"

    return StreamingResponse(event_gen(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache", "X-Accel-Buffering": "no", "Connection": "keep-alive",
    })


# ---- in-app API key setup (Settings page — no terminal needed) ------------
# Flight data already has multiple free, keyless backup sources, so the only
# key a visitor to a hosted instance needs is their own Skyward Bot key — that
# stays in their browser and rides along per-request (see routes above).
# This endpoint remains for the OWNER of a self-hosted instance to set a
# server-wide OpenSky key once, from Settings, without touching a terminal.
@app.get("/api/settings/keys")
async def keys_status():
    return keys.status()


@app.post("/api/settings/keys")
async def keys_apply(payload: dict = Body(...)):
    return keys.apply(
        opensky_client_id=payload.get("opensky_client_id"),
        opensky_client_secret=payload.get("opensky_client_secret"),
    )


# ---- ask-the-AI about the live airport (Skyward Bot) -----------------------
@app.post("/api/chat")
async def chat_ask(payload: dict = Body(...)):
    q = (payload.get("question") or "").strip()
    if not q:
        raise HTTPException(status_code=400, detail="empty question")
    answer = await chat.ask(q, payload.get("context") or "", api_key=payload.get("ollama_api_key") or None)
    return {"answer": answer}


# ---- "want an iOS app?" vote --------------------------------------------
@app.get("/api/votes")
async def votes_status(request: Request):
    return votes.status(request.cookies.get(VOTER_COOKIE))


@app.post("/api/votes")
async def votes_cast(request: Request, response: Response):
    voter_id = request.cookies.get(VOTER_COOKIE)
    if not voter_id:
        voter_id = secrets.token_hex(16)
    result = votes.cast(voter_id)
    response.set_cookie(
        VOTER_COOKIE, voter_id, httponly=True, samesite="lax", max_age=60 * 60 * 24 * 3650,
    )
    return result


# ---- ad slots (public read; admin write below) -----------------------------
@app.get("/api/ads")
async def ads_public():
    return ads.get_all()


# ---- admin center (owner-only) ---------------------------------------------
@app.get("/api/admin/enabled")
async def admin_enabled():
    return {"enabled": admin.enabled()}


@app.post("/api/admin/login")
async def admin_login(payload: dict = Body(...), response: Response = None):
    if not admin.enabled():
        raise HTTPException(status_code=503, detail="Admin login is not configured (set ADMIN_PASSWORD).")
    if not admin.check_password(payload.get("password")):
        raise HTTPException(status_code=401, detail="Wrong password")
    token = admin.create_session()
    response.set_cookie(
        admin.COOKIE_NAME, token, httponly=True, samesite="lax", max_age=60 * 60 * 12,
    )
    return {"ok": True}


@app.post("/api/admin/logout")
async def admin_logout(request: Request, response: Response):
    admin.destroy_session(request.cookies.get(admin.COOKIE_NAME))
    response.delete_cookie(admin.COOKIE_NAME)
    return {"ok": True}


@app.get("/api/admin/stats")
async def admin_stats(_=Depends(admin.require_admin)):
    st = usage.stats()
    st["opensky"] = opensky.status()
    return st


@app.post("/api/admin/ads/slot/{slot_id}")
async def admin_set_ad_slot(slot_id: str, payload: dict = Body(...), _=Depends(admin.require_admin)):
    try:
        return ads.set_slot(
            slot_id, payload.get("enabled", False), payload.get("sponsor", ""),
            payload.get("text", ""), payload.get("link", ""),
        )
    except KeyError:
        raise HTTPException(status_code=404, detail="Unknown ad slot")


@app.post("/api/admin/ads/marquee")
async def admin_set_marquee(payload: dict = Body(...), _=Depends(admin.require_admin)):
    return ads.set_marquee(payload.get("items") or [])


@app.get("/admin")
async def admin_page():
    return FileResponse(str(ADMIN_PAGE))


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


# ---- marketing landing page (root) ----------------------------------------
@app.get("/")
async def landing():
    return FileResponse(str(LANDING))


# ---- static assets + SPA fallback ----------------------------------------
app.mount("/css", StaticFiles(directory=str(FRONTEND_DIR / "css")), name="css")
app.mount("/js", StaticFiles(directory=str(FRONTEND_DIR / "js")), name="js")
app.mount("/data", StaticFiles(directory=str(FRONTEND_DIR / "data")), name="data")


@app.get("/{full_path:path}")
async def spa(full_path: str):
    # Any non-API, non-asset path renders the single-page app (client router
    # handles /radar, /dashboard, /airport/KJFK, ...).
    return FileResponse(str(INDEX))
