# Skyward

A local, self-hosted **radar scope + ATC radio + airport charts**, styled like a
real air-traffic display. Three views, one URL each:

- **`/radar`** — a PPI radar scope centered on you. Aircraft appear as blips with
  data tags (`CALLSIGN / FLxxx spd`), range rings, a rotating sweep, and leader
  vectors. Click a contact for details + track history in the side panel.
- **`/dashboard`** — a clean command center: planes near you, contacts in range,
  total airborne worldwide, active TFRs, live emergencies, and sky stats.
- **`/airport/<ICAO>`** — a green ATC-chart **ground diagram** of any of 85,000+
  airports (runways, taxiways, aprons, terminals from OpenStreetMap), with live
  on-ground traffic and the airport's ATC audio feeds.

Everything runs on your Mac. No API keys required to start.

![radar scope](docs/preview.png)

## Features

- **Radar scope** (HTML canvas PPI) with range rings, sweep, altitude-colored
  blips, velocity leaders, and selectable range (50/100/200/400 nm).
- **Live aircraft** from the OpenSky Network, **dead-reckoned between polls** so
  motion stays smooth even on the anonymous (slow) tier.
- **Every airport** — searchable global database (OurAirports, 85k) in the top nav.
- **Green airport ground charts** rendered from OpenStreetMap aeroway geometry
  via Overpass, cached per airport.
- **Restricted airspace, with the "why"** — FAA Special Use Airspace + TFRs, each
  with its reason (shown on the dashboard).
- **Live ATC audio** — pick Tower/Ground/Apron on an airport, listen (LiveATC,
  proxied through the local server to defeat CORS/Cloudflare).
- **Live transcript + AI explanation (fully local)** — while you listen, the audio
  is transcribed by **Whisper** and each transmission is labeled **PILOT vs
  CONTROLLER**, gets a beginner-friendly plain-English explanation from a local
  **Ollama** model, and the addressed aircraft is highlighted **blue** on the
  scope/chart. No API keys, nothing leaves your machine.
- **Live ground traffic** — aircraft taxiing/parked/on runways shown on the
  airport chart (zoomable/pannable), color-coded ground vs airborne.
- **Click any contact** for altitude, speed, heading, squawk, track history, and
  best-effort **registration / type / route** (via hexdb.io).

## Transcription setup (optional, local)

The transcript uses **ffmpeg** + **faster-whisper** + **Ollama**, all local:

```bash
brew install ffmpeg ollama            # if not already
python3 -m pip install --user faster-whisper
ollama pull llama3.1:8b               # or set OLLAMA_MODEL in .env
```

Then just play an airport's ATC feed — the transcript drawer opens automatically.
Whisper downloads its model (`base.en`) on first use. For better accuracy on the
noisy ATC audio, set `WHISPER_MODEL=small.en` in `.env` (slower, larger).

## Quick start

```bash
./start.sh
```

That installs dependencies on first run, starts the server, and opens
`http://127.0.0.1:8000` in your browser. Allow the location prompt so
"near you" and the initial camera work.

Manual alternative:

```bash
python3 -m pip install -r requirements.txt
python3 -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

## Anonymous vs. authenticated (important)

Out of the box it runs **anonymous** against OpenSky, which is limited to
~400 credits/day (a coarse refresh). For smooth, frequent live tracking, make a
free account and add API-client credentials:

1. Sign up at <https://opensky-network.org/> → Account → **API clients** → create one.
2. `cp .env.example .env` and set `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET`.
3. Restart. The banner will switch to **LIVE / authenticated** and poll every 15s.

All tunables (poll interval, home location, radius, ports) live in `.env`.

## How it works

```
backend/  FastAPI server (+ SPA fallback for /radar, /dashboard, /airport/*)
  opensky.py   OpenSky client: OAuth token, rate-limited + cached state polling
  airports.py  OurAirports global DB (85k) — search + lookup, cached to disk
  layout.py    Overpass (OSM) airport ground geometry, cached per airport
  airspace.py  FAA SUA (ArcGIS GeoJSON) + TFR (tfrapi JSON + geometry XML)
  feeds.py     LiveATC catalog + audio streaming proxy
  enrich.py    hexdb.io aircraft/route lookup
  main.py      API routes + serves the frontend
frontend/  vanilla-JS SPA
  js/data.js        shared store: geolocation, region-of-interest polling
  js/radar.js       PPI radar scope (canvas)
  js/dashboard.js   metrics / emergencies / TFRs
  js/airportview.js green ground-chart renderer (canvas)
  js/router.js      path-based routing
  data/feeds.json   curated LiveATC airport/feed catalog
```

A single **server-side cache** backs all browser refreshes, so many UI updates
map to few upstream OpenSky calls — that's what keeps you inside the credit budget.
The global airport DB (~16 MB) and each airport's OSM layout are cached to
`backend/cache/` on first use.

## Notes & limitations

- **Restricted airspace is US (FAA).** OpenSky aircraft coverage is global.
- **ATC feeds** are a curated list of major airports. To add more, find the
  stream id on <https://liveatc.net> (e.g. `kbos_twr`) and add it to
  `frontend/data/feeds.json`. A feed that's offline right now returns a 502.
- **Enrichment** (registration/type/route) is best-effort; small GA aircraft
  are often absent from the free database.
- Aircraft that report no position, and GA aircraft OpenSky filters, won't appear.
- For personal, non-commercial use. Respect OpenSky, FAA, LiveATC, and hexdb terms.

## Roadmap (planned next)

- Live ATC **speech-to-text** transcription (local Whisper).
- Optional SQLite **history** (flight tracks, past emergencies).
- Aircraft-**entering-restricted-airspace** alerting.
- Your own **RTL-SDR** feed for truly-offline local ADS-B + airband.
