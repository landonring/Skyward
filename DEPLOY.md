# Making Skyward public — for $0

The app has two halves:

| Feature | Cost to host | Notes |
|---|---|---|
| Map / radar / airport charts / airspace | **Free** — runs anywhere | Uses free ADS-B networks + public FAA/OSM data |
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

Oracle gives an ARM VM (4 cores / 24 GB RAM) free forever — strong enough to run
the app **and** Ollama + Whisper 24/7 with its own public IP.

1. Create an Always-Free **Ampere (ARM) VM**, Ubuntu, open port 8000 in the
   security list.
2. On the VM:
   ```bash
   sudo apt update && sudo apt install -y python3-pip ffmpeg
   curl -fsSL https://ollama.com/install.sh | sh && ollama pull llama3.1:8b
   git clone <your repo> && cd atc-site
   pip3 install -r requirements.txt faster-whisper
   printf 'HOST=0.0.0.0\nPREFER_FREE_SOURCES=true\n' > .env
   python3 -m uvicorn backend.main:app --host 0.0.0.0 --port 8000
   ```
3. Visit `http://<vm-public-ip>:8000`. Add a free domain + Cloudflare in front for
   HTTPS if you like.

---

## Option C — Free container host (flight-tracking only, no AI)

Render / Railway / Fly.io free tiers run the `Dockerfile` in this repo. The AI
transcript/chat simply won't appear (no Ollama on those boxes) — the map, radar,
airport charts, and airspace all still work. Set `PREFER_FREE_SOURCES=true`.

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
