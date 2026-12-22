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

## Shipping a release

Installed copies update from **GitHub releases**, not from the website. A release
is a tag plus exactly five assets:

| Asset | Purpose |
|---|---|
| `Skyward-X.Y.Z.zip` | The signed Mac app; archive root is `Skyward.app`. |
| `Skyward-windows.zip` | The Windows package; archive root is `Skyward/`. |
| `SHA256SUMS` | `shasum -a 256` output for both zips. The installers and the in-app updater both refuse to continue without a matching entry. |
| `install.sh` | The Mac installer. Re-upload it **every** release, even unchanged — it's served from the release it installs, so a stale copy ships old URLs. |
| `install-windows.ps1` | The Windows installer. Re-upload it **every** release too. |

```bash
# 1. bump the version
$EDITOR backend/version.py          # __version__ = "1.1.1"

# 2. build + verify locally
./build.sh
dist/install.sh dist/Skyward-1.1.1.zip --prefix /tmp/skyward-test --no-launch

# 3. commit, tag, publish
git commit -am "Release 1.1.1"
git tag v1.1.1 && git push origin main --tags
```

Build and publish by hand — there is no CI, the app is built on this Mac:

```bash
gh release create v1.1.1 dist/Skyward-1.1.1.zip dist/Skyward-windows.zip \
  dist/SHA256SUMS dist/install.sh dist/install-windows.ps1
```

No `gh`? Use GitHub → **Releases → Draft a new release**, create the tag
`v1.1.1`, and attach those five files from `dist/`.

Two things that bite: the tag must be the version from `backend/version.py`
(`v1.1.1`, not a name — the updater compares it numerically), and **no new tag
means no update prompt**, no matter how many builds you upload.

The website's own downloads (`scripts/package-tracker.sh` → `website/downloads/`)
are a separate, optional distribution path; they don't drive the updater.
