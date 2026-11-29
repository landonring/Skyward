# Making Skyward public — for $0

The app has two halves:

| Feature | Cost to host | Notes |
|---|---|---|
| Map / radar / airport dashboards / airspace | **Free** — runs anywhere | Uses free ADS-B networks + public FAA/OSM/AviationWeather data |
| ATC transcript + AI chat (Whisper + Ollama) | **Needs your own CPU** | Won't run on typical free web tiers; degrades gracefully (just hidden) |

So there are two realistic zero-cost paths. Pick one.

---

## Option A — Cloudflare Tunnel (easiest, keeps ALL features)

Share the instance already running on your Mac. Everything works (Whisper + Ollama
run locally). The only catch: your Mac has to stay on.

```bash
brew install cloudflared
./start.sh                                   # terminal 1 — runs on localhost:8000
cloudflared tunnel --url http://localhost:8000   # terminal 2 — prints a public https URL
```

It prints something like `https://random-words.trycloudflare.com` — that link is
public, share it with anyone. Free, no account needed for a quick tunnel.

Set `PREFER_FREE_SOURCES=true` in `.env` first so visitors use the keyless ADS-B
networks (adsb.lol, airplanes.live) instead of your personal OpenSky key.

---

## Option B — Oracle Cloud "Always Free" VM (persistent, full features, free forever)

Oracle gives an ARM VM free forever — strong enough to run the app **and**
Ollama + Whisper 24/7 with its own public IP. The allowance is **2 OCPUs / 12 GB
RAM** (1,500 OCPU-hours + 9,000 GB-hours a month) since June 2026; the 4-core /
24 GB figure in older guides is gone.

Everything is scripted now — do the console steps in
[`deploy/oracle/README.md`](deploy/oracle/README.md) (create the A1 VM, open ports
80/443, point a domain at it), then from this machine:

```bash
./scripts/deploy.sh ubuntu@<vm-public-ip> skyward.example.com
```

That installs the venv, ffmpeg, a systemd service (restart on boot), the OS
firewall rules Oracle's images block by default, and Caddy for automatic HTTPS.
Without a domain it serves `http://<vm-public-ip>:8000` instead. Add `--ai` to
`deploy/oracle/setup.sh` if you also want Ollama installed on the VM.

Idle caveat: Oracle may reclaim an Always Free VM that stays under 20% CPU **and**
network **and** memory for seven days, so don't leave it empty for a week.

---

## Option C — Free container host (flight-tracking only, no AI)

Render / Railway / Fly.io free tiers run the `Dockerfile` in this repo. The AI
transcript/chat simply won't appear (no Ollama on those boxes) — the map, radar,
airport dashboards, and airspace all still work. Set `PREFER_FREE_SOURCES=true`.

```bash
docker build -t atc-scope .
docker run -p 8000:8000 -e PREFER_FREE_SOURCES=true atc-scope
```

---

## Before you go public — read this

- **Don't share your OpenSky key.** Set `PREFER_FREE_SOURCES=true`; visitors then
  use the free keyless ADS-B networks, which have no per-user limit.
- **LiveATC audio + transcription:** rebroadcasting LiveATC feeds to the public may
  violate their terms and can get an IP blocked. For a public site, consider
  disabling the audio/transcript features or keeping the site private/small.
- **The AI is per-listener heavy.** Whisper + Ollama use real CPU per active
  transcript; fine for a few users, not for a crowd on free hardware.
- **No login / rate limiting is built in.** For anything beyond a demo, put it
  behind Cloudflare and add basic access control.

---

## Shipping a tracker fix (backend/ or frontend/ change)

The downloadable tracker (`website/downloads/Skyward-mac.zip` / `-windows.zip`)
only updates for people who re-download it. The app checks
`https://skyward.landonringeisen.workers.dev/version.json` on boot and shows a
banner if a newer version is available — but that only helps if you actually bump
the version and republish. Checklist for any fix that should reach existing users:

1. Bump `__version__` in `backend/version.py`.
2. Run `./scripts/package-tracker.sh` — rebuilds both zips **and** regenerates
   `website/version.json` from that same version string.
3. Commit the version bump + rebuilt zips/`version.json`.
4. `cd cf && npx wrangler deploy` to publish `website/` (zips, version.json) and
   the worker.

Skipping step 2/4 means the fix ships in the zips but the version-check never
fires, so nobody gets notified.
