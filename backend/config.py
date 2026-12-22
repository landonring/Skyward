"""Configuration loaded from environment variables (with sane defaults).

All values can be overridden in a `.env` file at the project root or via real
environment variables. Nothing here is required to run in anonymous mode.
"""
import os
from pathlib import Path

# ---- .env loading (tiny, dependency-free) --------------------------------
ROOT = Path(__file__).resolve().parent.parent
_ENV_FILE = ROOT / ".env"
if _ENV_FILE.exists():
    for _line in _ENV_FILE.read_text().splitlines():
        _line = _line.strip()
        if not _line or _line.startswith("#") or "=" not in _line:
            continue
        _k, _v = _line.split("=", 1)
        os.environ.setdefault(_k.strip(), _v.strip().strip('"').strip("'"))


def _get(name, default):
    return os.environ.get(name, default)


def _get_int(name, default):
    try:
        return int(os.environ.get(name, default))
    except (TypeError, ValueError):
        return default


def _get_float(name, default):
    try:
        return float(os.environ.get(name, default))
    except (TypeError, ValueError):
        return default


# ---- OpenSky credentials (optional) --------------------------------------
# Create an API client at https://opensky-network.org/ -> Account -> API clients
OPENSKY_CLIENT_ID = _get("OPENSKY_CLIENT_ID", "").strip()
OPENSKY_CLIENT_SECRET = _get("OPENSKY_CLIENT_SECRET", "").strip()
IS_AUTHENTICATED = bool(OPENSKY_CLIENT_ID and OPENSKY_CLIENT_SECRET)

# ---- Map basemaps (optional) ---------------------------------------------
# Public "pk.*" Mapbox token for the vector basemaps. It is public by design
# (the browser needs it) and is handed to the page at /config.js, so it can
# live in .env instead of being committed to the frontend sources. Restrict the
# token by URL in the Mapbox dashboard. Empty = free OpenFreeMap styles only.
MAPBOX_TOKEN = _get("MAPBOX_TOKEN", "").strip()

# ---- Polling / rate limiting ---------------------------------------------
# Client-facing refresh cadence. The app promises a visible traffic update at
# least every ten seconds; the worldwide feed is still paced by its own
# upstream budget below (OpenSky credits / free-network allowance).
_DEFAULT_INTERVAL = 10
POLL_INTERVAL = _get_int("POLL_INTERVAL", _DEFAULT_INTERVAL)

# Prefer the free, key-less ADS-B networks (adsb.lol / airplanes.live / adsb.fi)
# so the OpenSky credit budget lasts — and so viewport refreshes can stay fast.
# Set PREFER_FREE_SOURCES=0 in .env to put OpenSky first again.
PREFER_FREE_SOURCES = _get("PREFER_FREE_SOURCES", "1").lower() in ("1", "true", "yes")

# How often to refresh the global "planes in the sky" total (expensive: 4 credits).
GLOBAL_INTERVAL = _get_int("GLOBAL_INTERVAL", 900 if not IS_AUTHENTICATED else 300)

# Worldwide traffic snapshot for the globe's zoomed-out view. One upstream call
# covers the whole planet (4 OpenSky credits), so it refreshes on its own slow
# clock rather than with the viewport.
WORLD_INTERVAL = _get_int("WORLD_INTERVAL", 300 if IS_AUTHENTICATED else 600)

# Free community ADS-B networks cost nothing per request, so a viewport fed by
# them can refresh much sooner than an OpenSky-backed one.
FREE_SOURCE_INTERVAL = _get_int("FREE_SOURCE_INTERVAL", 10)

# ---- Home location (optional; browser geolocation overrides this) ---------
HOME_LAT = _get_float("HOME_LAT", None)
HOME_LON = _get_float("HOME_LON", None)
NEAR_RADIUS_MI = _get_float("NEAR_RADIUS_MI", 50.0)

# ---- Airspace refresh -----------------------------------------------------
TFR_INTERVAL = _get_int("TFR_INTERVAL", 3600)        # 1 hour
SUA_INTERVAL = _get_int("SUA_INTERVAL", 86400)       # 1 day

# ---- Server ---------------------------------------------------------------
HOST = _get("HOST", "127.0.0.1")
PORT = _get_int("PORT", 8000)

# ---- Endpoints ------------------------------------------------------------
OPENSKY_STATES_URL = "https://opensky-network.org/api/states/all"
OPENSKY_TOKEN_URL = (
    "https://auth.opensky-network.org/auth/realms/opensky-network/"
    "protocol/openid-connect/token"
)
# FAA Special Use Airspace (prohibited/restricted/MOA/warning) as GeoJSON.
FAA_SUA_URL = (
    "https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/"
    "Special_Use_Airspace/FeatureServer/0/query"
)
# FAA TFR list (JSON API) + per-TFR geometry XML.
FAA_TFR_LIST_URL = "https://tfr.faa.gov/tfrapi/exportTfrList"
FAA_TFR_XML_TMPL = "https://tfr.faa.gov/download/detail_{id}.xml"
FAA_TFR_PAGE_TMPL = "https://tfr.faa.gov/tfr3/?page=detail_{id}"

# hexdb.io — free, no-key aircraft & route enrichment.
HEXDB_AIRCRAFT_URL = "https://hexdb.io/api/v1/aircraft/{hex}"
HEXDB_ROUTE_URL = "https://hexdb.io/api/v1/route/icao/{callsign}"

# OurAirports — public-domain global airport + runway database.
OURAIRPORTS_AIRPORTS = "https://davidmegginson.github.io/ourairports-data/airports.csv"
OURAIRPORTS_RUNWAYS = "https://davidmegginson.github.io/ourairports-data/runways.csv"

# Overpass API (OSM) — detailed airport ground geometry. Mirrors, tried in order.
OVERPASS_HOSTS = [
    # The French mirror answers fast and reliably; the main instance and its
    # siblings are kept as fallbacks because their timeouts and queues vary
    # by the hour, and one slow host can use up the whole fetch budget.
    "https://overpass.openstreetmap.fr/api/interpreter",
    "https://overpass-api.de/api/interpreter",
    "https://z.overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

CACHE_DIR = ROOT / "backend" / "cache"

# ---- Transcription (local Whisper) + explanation ("Skyward Bot") ----------
# "Skyward Bot" is powered by Ollama — either a local install, or Ollama's
# hosted cloud API if OLLAMA_API_KEY is set (no local install required then).
OLLAMA_API_KEY = _get("OLLAMA_API_KEY", "").strip()
_default_ollama_host = "https://ollama.com" if OLLAMA_API_KEY else "http://localhost:11434"
OLLAMA_HOST = _get("OLLAMA_HOST", _default_ollama_host)
_default_ollama_model = "gpt-oss:20b" if OLLAMA_API_KEY else "llama3.1:8b"
OLLAMA_MODEL = _get("OLLAMA_MODEL", _default_ollama_model)
OLLAMA_HEADERS = {"Authorization": "Bearer %s" % OLLAMA_API_KEY} if OLLAMA_API_KEY else {}
# ---- AI provider (any of them) -------------------------------------------
# AI_PROVIDER: openai | anthropic | google | groq | openrouter | mistral |
#              deepseek | xai | together | lmstudio | ollama | auto
# Left empty, the provider is guessed from the key: sk-ant- → Anthropic,
# AIza → Google, gsk_ → Groq, sk-or- → OpenRouter, sk- → OpenAI, none → Ollama.
# AI_BASE_URL points at any OpenAI-compatible endpoint of your own.
AI_PROVIDER = _get("AI_PROVIDER", "").strip()
AI_API_KEY = _get("AI_API_KEY", _get("OPENAI_API_KEY", "")).strip()
AI_MODEL = _get("AI_MODEL", "").strip()
AI_BASE_URL = _get("AI_BASE_URL", "").strip()

WHISPER_MODEL = _get("WHISPER_MODEL", "base.en")      # tiny.en/base.en/small.en
TRANSCRIBE_WINDOW_SEC = _get_int("TRANSCRIBE_WINDOW_SEC", 10)

USER_AGENT = "LocalATC-CommandCenter/1.0 (personal use)"
