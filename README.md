<div align="center">

<img src="docs/img/icon.png" width="88" alt="Skyward">

# Skyward

**A live air-traffic workstation that runs on your own computer.**

Radar with a 3D tracking view, a 3D globe, 85,000+ airports, tower audio,
satellite passes and upcoming rocket launches — in one local app. No account,
no API keys, nothing uploaded.

<a href="https://github.com/landonring/Skyward/releases/latest"><img src="https://img.shields.io/github/v/release/landonring/Skyward?style=flat-square&color=2ea043&label=release" alt="Latest release"></a>
<img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-1f6feb?style=flat-square" alt="Platforms">
<img src="https://img.shields.io/badge/python-3.9%2B-3776ab?style=flat-square" alt="Python 3.9+">
<img src="https://img.shields.io/badge/license-AGPL--3.0-3ddc97?style=flat-square" alt="License: AGPL-3.0">

</div>

![Skyward radar scope](docs/img/radar.jpg)

## Install

**macOS** — one command, about a minute:

```bash
curl -fsSL https://github.com/landonring/Skyward/releases/latest/download/install.sh | bash
```

It puts `Skyward.app` in `/Applications`, checks the download against the
release's `SHA256SUMS`, and opens it. Because `curl` never quarantines the file,
there's no "unidentified developer" prompt. Updating later is the same command,
or **Settings → Check for updates** inside the app.

**Windows** — one command in PowerShell:

```powershell
irm https://github.com/landonring/Skyward/releases/latest/download/install-windows.ps1 | iex
```

It downloads `Skyward-windows.zip`, checks it against the release's
`SHA256SUMS`, installs it to `%LOCALAPPDATA%\Programs\Skyward`, adds Desktop and
Start Menu shortcuts, and opens it. No admin rights are needed. Updating later is
the same command, and your saved data stays.

Prefer a plain zip? Download `Skyward-windows.zip` from
[Releases](https://github.com/landonring/Skyward/releases), unzip it, and
double-click `Skyward.bat`. Python 3.9 or newer is required; the launcher opens
the download page if it is missing.

**Any platform, from source:**

```bash
git clone https://github.com/landonring/Skyward.git
cd Skyward
./skyward
```

That one command checks Python, creates a private environment in `.venv`,
installs the dependencies, picks a free port and opens
**http://127.0.0.1:8000/radar**. Press `Ctrl-C` to stop.

> **Requirements:** Python 3.9 or newer and an internet connection. No Homebrew,
> Node, Docker or database. `ffmpeg` is optional (live ATC transcripts), and
> [Ollama](https://ollama.com) is optional (plain-English explanations).

## Screenshots

| Radar scope | 3D globe |
|---|---|
| ![Radar scope with live contacts](docs/img/radar.jpg) | ![Worldwide traffic on the globe](docs/img/globe.jpg) |
| **A real PPI scope** — sweep, range rings, altitude-coloured blips, leader vectors and data tags, with the next launches in the side panel. | **The whole sky at once** — every aircraft a feed can see, worldwide, with launch pads and satellites on the same globe. |

| Dashboard | Airport operations |
|---|---|
| ![Traffic dashboard](docs/img/dashboard.jpg) | ![KATL airport dashboard](docs/img/airport.jpg) |
| **The picture at a glance** — nearby traffic, airborne totals, emergencies, TFRs and FAA status. | **Any of 85,000+ airports** — arrivals, departures, gates, METAR/TAF, delays, runways and ATC audio. |

### On your phone

Skyward on iPhone: radar, the worldwide view, airport diagrams, tower audio and
live transcripts. The desktop app also runs in a phone browser — see **Everywhere**
below.

| Radar | The world | Airport diagram | Tower audio |
|---|---|---|---|
| ![Skyward radar on iPhone](docs/img/mobile-radar.png) | ![Worldwide traffic on iPhone](docs/img/mobile-world.png) | ![Airport diagram with live aircraft on iPhone](docs/img/mobile-airport.png) | ![Tower audio and live transcript on iPhone](docs/img/mobile-audio.png) |
| **Live radar** — contacts, range ring and feed status. | **The world** — thousands of aircraft on a dark globe. | **Airport diagrams** — live aircraft on runways and taxiways. | **Tower audio** — listen and follow the live transcript. |

## What you get

**Traffic**
- A radar scope drawn from live ADS-B: 50/100/200/400 NM ranges, sweep, range
  rings, altitude colours, climb/descent arrows and velocity leaders.
- A 3D globe with worldwide traffic, airport layers, satellites and launch pads.
- Click any contact for altitude, speed, heading, vertical rate, squawk, flight
  path, photo, registration, type and best-effort route.
- Military and government aircraft merged in from the keyless military register
  and flagged as such.
- Emergencies, restricted airspace (FAA SUA), TFRs, weather radar, and a
  playback scrubber covering up to a week of recorded traffic.

**Airports**
- Search 85,000+ fields by ICAO, IATA or name.
- Live operations: inbound, taxiing, at gates, departing and on the ground,
  inferred from ADS-B and OpenStreetMap stands — labelled as inferred, never as
  an official airline assignment.
- Weather, FAA delays, runways and ground charts with aircraft placed on the
  apron.

**Radio and AI**
- Tower / Ground / Apron audio, proxied through the local server.
- Optional live transcript that labels pilot vs. controller and explains each
  transmission in plain English, using a local Whisper model and Ollama.

**Space**
- Satellites and the ISS from fresh TLEs, with visible-pass times for your
  location.
- The next rocket launches with live countdowns.
- Launch pads on the globe; click one for the mission sheet — vehicle, pad,
  orbit, weather probability, launch window, timeline and webcast link.

**Everywhere**
- Installable as an app (PWA) from the browser's install button.
- Reachable from your phone on the same Wi-Fi: `HOST=0.0.0.0 ./skyward`.

## Updates

The app asks GitHub for the newest release 10 seconds after launch and every six
hours after that; **Settings → Check for updates** asks on demand. When a newer
version exists, a banner offers **Install**: Skyward downloads the release,
verifies the zip's SHA-256 against the release's `SHA256SUMS`, verifies the
bundle's signature, swaps itself in place and reopens. Your data lives outside
the bundle, so settings and recorded history survive.

Folder checkouts have no bundle to replace, so they're pointed at the release
page instead. On Windows, run the PowerShell install command again to update;
your saved data stays. Only a new tag (`v1.2.3`) counts — rebuilding the same
version never prompts.

## Configuration

Everything works with no configuration. `.env` is optional; copy
`.env.example` to `.env` to change anything:

| Variable | What it does |
|---|---|
| `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET` | Free [OpenSky](https://opensky-network.org) account. Anonymous access is rate-limited to a coarse refresh; an account polls every ~15 s. |
| `POLL_INTERVAL`, `GLOBAL_INTERVAL` | Poll cadence in seconds. |
| `HOME_LAT`, `HOME_LON`, `NEAR_RADIUS_MI` | Default map centre instead of asking the browser for your location. |
| `HOST`, `PORT` | Where the server listens (default `127.0.0.1:8000`). |
| `MAPBOX_TOKEN` | Optional public `pk.*` token for Mapbox basemaps; without it the map uses the free OpenFreeMap styles. |

`.env` is git-ignored. Nothing in it goes anywhere except the provider it belongs
to.

## How it works

```
backend/      FastAPI server — API routes, caching, upstream providers
  opensky.py      worldwide sweeps, military register, contact aging
  providers.py    keyless ADS-B fallbacks, callsign / tail / hex search
  airports.py     85k airport database (OurAirports), cached to disk
  layout.py       airport ground geometry from OpenStreetMap, cached
  weather.py      METAR / TAF          airspace.py   FAA SUA + TFRs
  feeds.py        LiveATC catalogue and audio proxy
  transcribe.py   Whisper transcript + plain-English explanations
  satellites.py   TLE catalogue and pass prediction
  launches.py     Launch Library 2 client (countdowns, webcasts, timelines)
  history.py      rolling playback recorder
  updates.py      GitHub release check + verified in-place updates
  main.py         API routes + serves the frontend
frontend/     the app itself — vanilla JS, no build step
  js/radar.js     side panel, mission sheet, contact details
  js/mapgl.js     MapLibre globe: aircraft, airports, launch pads, satellites
  js/launches.js  launch board and countdowns
  js/data.js      shared live store
install.sh    the installer shipped with every release
build.sh      builds the signed app, zip, SHA256SUMS and release assets
```

One server-side cache backs every browser, so ten open tabs still cost a single
upstream request. The airport database and each airport's ground geometry are
cached in `backend/cache/` on first use — that folder is safe to delete.

## Data sources

Skyward is a viewer, not a data provider. Thanks to:

- **Live aircraft** — [OpenSky Network](https://opensky-network.org),
  [adsb.lol](https://adsb.lol), [airplanes.live](https://airplanes.live),
  [adsb.fi](https://adsb.fi)
- **Airports** — [OurAirports](https://ourairports.com); **ground geometry** —
  [OpenStreetMap](https://www.openstreetmap.org) via Overpass
- **Weather** — [AviationWeather.gov](https://aviationweather.gov),
  [RainViewer](https://www.rainviewer.com) radar tiles
- **Airspace and status** — FAA SUA/TFR feeds, FAA NAS status
- **Audio** — [LiveATC.net](https://www.liveatc.net)
- **Aircraft data and photos** — hexdb.io, adsbdb.com, Planespotters,
  Wikimedia Commons
- **Space** — [Launch Library 2](https://thespacedevs.com/llapi) (The Space Devs),
  [CelesTrak](https://celestrak.org) TLEs
- **Basemaps** — Mapbox (optional token) or OpenFreeMap; Esri/Maxar imagery

Each provider keeps its own terms of use; Skyward is not affiliated with or
endorsed by any of them.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `python3: command not found` | Install Python 3.9+ from python.org and reopen the terminal. |
| Install failed halfway | Delete `.venv` and run `./skyward` again. |
| Port already in use | It moves on automatically; or pick one: `PORT=9000 ./skyward`. |
| Map is empty | Wait for the first worldwide sweep (up to a minute on the anonymous tier). OpenSky credentials in `.env` make it much faster. |
| A contact never appears | Not every aircraft broadcasts ADS-B. Military and MLAT-only traffic can be visible to other networks but missing here. |
| ATC audio won't play | Some feeds are offline at LiveATC; the player says so. Try another airport or feed. |
| No transcript | Needs `ffmpeg` and the optional speech-to-text package; the drawer says what's missing. |
| Stale UI after an update | Hard-reload the tab — the service worker caches the app shell. |

## License

Skyward is free software under the **GNU Affero General Public License,
version 3** (AGPL-3.0-only). You may run it, study it, change it and share it
under the terms of that license. If you run a modified copy as a network
service, the AGPL requires you to offer users the source code of your modified
version. See [LICENSE](LICENSE) for the full license text.

Copyright © 2026 Blue Hour Studio.

## Credits and third-party work

- **3D aircraft models** — `frontend/models/*.glb` are lightweight A320, A350,
  A380, B737 and B787 models by **amvlab** (Copyright © 2026 amvlab), used
  under **CC BY 4.0**. Source: <https://github.com/amvlab/aircraft-models>.
- **three.js** (r160, MIT) renders the 3D models; **MapLibre GL JS** (BSD-3-Clause)
  draws the map. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Disclaimer

Skyward is informational and educational. It is **not** an operational tool: do
not use it for navigation, flight planning or air-traffic control. Feeds can be
delayed, incomplete or wrong, and coverage depends entirely on which aircraft are
broadcasting.
