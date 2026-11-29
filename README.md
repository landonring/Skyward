# Skyward

**A live air-traffic workstation that runs on your own computer.** Radar, a 3D
globe, 85,000+ airports, tower audio, satellite passes and upcoming rocket
launches — one local app, no account, no API keys needed.

![Skyward](docs/img/hero.png)

```
macOS · Windows · Linux      Python 3.9+      nothing leaves your machine
```

## Run it

### macOS app

```bash
curl -fsSL https://github.com/landonring/Skyward/releases/latest/download/install.sh | bash
```

Installs `Skyward.app` into `/Applications` (or `~/Applications` when that isn't
writable), checks the download against the release's `SHA256SUMS`, and opens it.
Because `curl` doesn't quarantine the file, there's no Gatekeeper prompt.

```bash
# updating later is the same one-liner, or Settings → Check for updates
curl -fsSL https://github.com/landonring/Skyward/releases/latest/download/install.sh | bash -s -- --uninstall         # remove the app, keep data
curl -fsSL https://github.com/landonring/Skyward/releases/latest/download/install.sh | bash -s -- --uninstall --purge # remove app + data
curl -fsSL https://github.com/landonring/Skyward/releases/latest/download/install.sh | bash -s -- --prefix ~/Apps     # install elsewhere
```

### Any platform, from source

```bash
git clone https://github.com/landonring/Skyward.git
cd Skyward
./skyward
```

That's the whole install. On first run it checks Python, creates a private
environment in `.venv`, installs the dependencies (a few minutes), starts the
server and opens **http://127.0.0.1:8000/radar** in your browser. Every run after
that starts in a second or two. Press `Ctrl-C` in the terminal to stop.

**Windows:** double-click `Skyward.bat` (or run it from a command prompt). It does
the same thing — first run installs, then it opens the app and keeps a console
window open while Skyward is running.

If the app is already running, `./skyward` just opens the existing one. If port
8000 is busy it moves to the next free port by itself, and prints the URL it
used.

> Requirements: Python 3.9 or newer and an internet connection. On macOS and
> Windows the official python.org installer is fine. No Homebrew, no Node, no
> database, no Docker.

Optional extras: `ffmpeg` for live ATC transcripts (`brew install ffmpeg`);
[Ollama](https://ollama.com) for the local plain-English explanations.

## What you get

**Traffic**
- A real PPI radar scope drawn from live ADS-B: sweep, range rings, 50/100/200/400 NM
  ranges, altitude-coloured blips, leader vectors and data tags.
- A 3D globe with every aircraft one feed can see, worldwide — pan anywhere and
  the traffic is already there.
- Click any contact for altitude, speed, heading, vertical rate, squawk, live
  track history, photo, registration, type and best-effort route.
- Military and government traffic from the keyless military register, merged into
  the same picture and flagged.
- Emergencies, restricted airspace (FAA SUA), TFRs, weather radar and a traffic
  dashboard with the numbers that matter.
- Playback: scrub back through up to a week of recorded traffic.

**Airports**
- Search 85,000+ airports by ICAO, IATA or name.
- An operations board per airport: arrivals, departures, aircraft on the ground,
  gate occupancy inferred from OpenStreetMap, runways, METAR/TAF and FAA delays.
- Ground charts with live aircraft placed on the apron and taxiways.

**Radio and AI**
- Listen to Tower / Ground / Apron audio, proxied through the local server.
- Optional live transcript that labels pilot vs. controller and explains each
  transmission in plain English, using a local Whisper model and Ollama.

**Space**
- Satellites and the ISS positioned from fresh TLEs, with visible-pass times for
  your location.
- The next rocket launches, soonest first, with a live countdown.
- Launch pads drawn on the globe. Click a pad (or a launch in the side panel) for
  the mission sheet: vehicle, pad, orbit, weather probability, launch window,
  the mission timeline, and a link to the webcast when one is published.

**Everywhere**
- Installable as an app (PWA) from the browser's install button.
- Works on the local network too: `HOST=0.0.0.0 ./skyward` if you want to open it
  from a phone or tablet on the same Wi-Fi.

## Updates

The app checks GitHub for a newer release 10 seconds after launch and every six
hours after that, and **Settings → Check for updates** asks on demand. When one
is available, a banner offers **Install**: it downloads the release, verifies the
zip's SHA-256 against the release's `SHA256SUMS`, checks the bundle's signature,
then swaps the app in place and reopens it. Your data lives outside the bundle,
so settings and recorded history survive.

In a folder checkout there's no bundle to replace, so the banner links to the
release page instead. Only a new tag (`v1.2.3`) counts as a release — rebuilding
the same version never triggers a prompt.

## Configuration

Everything works with no configuration. `.env` is optional and only unlocks
nicer behaviour — copy `.env.example` to `.env`:

| Variable | What it does |
|---|---|
| `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET` | Free [OpenSky](https://opensky-network.org) account. Anonymous access is rate-limited to a coarse refresh; an account polls every ~15 s. |
| `POLL_INTERVAL`, `GLOBAL_INTERVAL` | How often to poll, in seconds. |
| `HOME_LAT`, `HOME_LON`, `NEAR_RADIUS_MI` | Default map centre instead of asking the browser for your location. |
| `HOST`, `PORT` | Where the server listens (default `127.0.0.1:8000`). |
| `MAPBOX_TOKEN` | Optional public `pk.*` token for Mapbox basemaps. Without it the map uses the free OpenFreeMap styles. |

`.env` is git-ignored. Nothing in it is sent to anyone but the data provider it
belongs to.

## How it works

```
backend/      FastAPI server — API routes, caching, upstream providers
  opensky.py      live aircraft: worldwide sweeps, military register, aging
  providers.py    keyless ADS-B fallbacks, callsign / tail / hex search
  airports.py     85k airport database (OurAirports), cached to disk
  layout.py       OSM ground geometry per airport (Overpass), cached
  weather.py      METAR / TAF
  airspace.py     FAA SUA + TFRs
  feeds.py        LiveATC catalogue and audio proxy
  transcribe.py   Whisper transcript + plain-English explanations
  satellites.py   TLE catalogue and pass prediction
  launches.py     Launch Library 2 client (countdowns, webcasts, timelines)
  updates.py      GitHub release check + verified in-place app updates
  history.py      rolling playback recorder
  main.py         API routes + serves the frontend
frontend/     the app itself — vanilla JS, no build step
  js/radar.js     side panel, mission sheet, contact details
  js/mapgl.js     MapLibre globe: aircraft, airports, launch pads, satellites
  js/launches.js  launch board + countdowns
  js/data.js      shared live store
website/      the separate marketing site (deployed to Cloudflare)
```

One server-side cache backs every browser, so a dozen open tabs still cost a
single upstream request. The airport database and each airport's ground geometry
are cached in `backend/cache/` on first use; that folder is safe to delete.

## Data sources

Skyward is a viewer, not a data provider. Thanks to the services that make it
possible:

- **Live aircraft** — [OpenSky Network](https://opensky-network.org),
  [adsb.lol](https://adsb.lol), [airplanes.live](https://airplanes.live),
  [adsb.fi](https://adsb.fi)
- **Airports** — [OurAirports](https://ourairports.com) ·
  **Ground geometry** — [OpenStreetMap](https://www.openstreetmap.org) via Overpass
- **Weather** — [AviationWeather.gov](https://aviationweather.gov),
  [RainViewer](https://www.rainviewer.com) radar tiles
- **Airspace and status** — FAA SUA/TFR feeds, FAA NAS status
- **Audio** — [LiveATC.net](https://www.liveatc.net) streams
- **Aircraft data and photos** — hexdb.io, adsbdb.com, Planespotters,
  Wikimedia Commons
- **Space** — [Launch Library 2](https://thespacedevs.com/llapi) (The Space Devs),
  [CelesTrak](https://celestrak.org) TLEs
- **Basemaps** — Mapbox (optional token) or OpenFreeMap; Esri/Maxar satellite imagery

Each provider keeps its own terms of use; Skyward is not affiliated with or
endorsed by any of them.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `python3: command not found` | Install Python 3.9+ from python.org and reopen the terminal. |
| Install failed halfway | Delete `.venv` and run `./skyward` again. |
| Port already in use | It moves on automatically; or pick one: `PORT=9000 ./skyward`. |
| Map is empty | Wait for the first worldwide sweep (up to a minute on the anonymous tier). Adding OpenSky credentials in `.env` makes it much faster. |
| A contact never appears | Not every aircraft broadcasts ADS-B. Military and MLAT-only traffic can be visible to other networks but missing here. |
| ATC audio won't play | Some feeds are offline at LiveATC; the player says so. Try another airport or feed. |
| No transcript | Needs `ffmpeg` and the optional speech-to-text package; the drawer tells you what is missing. |
| Stale UI after an update | Hard-reload the tab (the service worker caches the app shell). |

## License

Skyward is **source-available, not open source**. You can download it, run it,
and change it for yourself. You **cannot** redistribute it — no reposts, public
forks, repackaged builds, app-store uploads, bundled copies or selling it, and
you can't host it as a service for other people.

Read [LICENSE](LICENSE) for the exact terms.

## Disclaimer

Skyward is informational and educational. It is **not** an operational tool: do
not use it for navigation, flight planning or air-traffic control. Feeds can be
delayed, incomplete or wrong, and coverage depends entirely on which aircraft
are broadcasting.
