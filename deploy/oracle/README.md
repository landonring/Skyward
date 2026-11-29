# Running Skyward 24/7 on Oracle Cloud (free)

Oracle's Always Free tier is the only no-cost cloud that can run this app the way
it needs to run: one always-on process with an in-memory aircraft store,
background polling, a SQLite history file, and room for local Whisper.

**What you get (as of November 2026):** an Ampere A1 Arm VM with **2 OCPUs and
12 GB RAM** (1,500 OCPU-hours + 9,000 GB-hours per month), 200 GB of storage and
10 TB of egress a month, permanently free. The 4 OCPU / 24 GB figure quoted in
most guides was cut in June 2026.

---

## 1. Create the VM (Oracle console)

1. **Compute → Instances → Create instance.**
2. Image: **Ubuntu 24.04** (Canonical).
3. Shape: **Ampere → VM.Standard.A1.Flex**, **2 OCPUs / 12 GB**.
   If it reports "out of capacity", try another availability domain or retry later.
4. Paste your SSH public key (`~/.ssh/id_ed25519.pub`), or let the console
   generate a key pair and download the private key.
5. **Assign a public IPv4 address: yes.** Note the public IP.
6. Create the instance and wait for it to reach **Running**.

Keep it in your **home region** — Always Free compute only exists there, and the
home region can't be changed later.

## 2. Open the ports

**Both** firewalls have to allow traffic: Oracle's virtual one and the OS one.

- Console → **Networking → Virtual cloud networks → your VCN → Security Lists →
  Default Security List → Add Ingress Rules.**
  - `0.0.0.0/0`, TCP, destination port **80** (certificate + redirect)
  - `0.0.0.0/0`, TCP, destination port **443**
  - (`8000` instead of 80/443 only if you skip the domain step)
- The OS firewall (`iptables`) blocks those ports on Oracle's Ubuntu images by
  default; the setup script opens them for you.

## 3. Point a name at it

Create a DNS **A record** for e.g. `skyward.example.com` → the VM's public IP.
Any registrar works; DuckDNS and Cloudflare both have free options.
No domain? Skip this and run without HTTPS on port 8000.

## 4. Deploy from this machine

```bash
./scripts/deploy.sh ubuntu@<VM_PUBLIC_IP>
# or, with HTTPS:
./scripts/deploy.sh ubuntu@<VM_PUBLIC_IP> skyward.example.com
```

That rsyncs the app to `~/skyward` on the VM, then runs
`deploy/oracle/setup.sh`, which installs the venv and dependencies (including
local Whisper), opens the firewall, writes a `skyward` systemd unit, and — with
a domain — installs Caddy for automatic Let's Encrypt HTTPS.

First run takes a few minutes (Whisper's dependencies are large). It prints the
URL at the end.

## 5. Check it

```bash
curl -s https://skyward.example.com/api/status | head -c 200
ssh ubuntu@<IP> 'sudo journalctl -u skyward -n 50 --no-pager'
```

Radar, dashboard, playback, FAA news and the airport pages all work over HTTPS.
Playback history lives in `backend/cache/history.db` and survives restarts.

## Updating

Re-run the same command; the server keeps its `.env`, `.venv` and `cache/`:

```bash
./scripts/deploy.sh ubuntu@<IP> skyward.example.com
```

## AI features (optional)

The transcript runs on local Whisper with **no key at all**. Plain-English
explanations and the airport chat need a model, in one of two ways:

- **Paste any provider's key in Settings** (OpenAI, Anthropic, Google, Groq,
  OpenRouter, …) — stored in that browser only, never on the server.
- **Server-side:** put `AI_PROVIDER` / `AI_API_KEY` / `AI_MODEL` in
  `~/skyward/.env` and restart. Or run setup with `--ai` to install Ollama
  locally (a 12 GB VM handles `llama3.1:8b` comfortably):

  ```bash
  ssh ubuntu@<IP> 'cd skyward && bash deploy/oracle/setup.sh --domain skyward.example.com --ai'
  ```

## Things to know before sharing the link

- **Keep `PREFER_FREE_SOURCES=true`** (the default, written into `.env`) so
  visitors use the keyless ADS-B networks instead of your OpenSky credentials.
- **LiveATC audio + transcription:** rebroadcasting those feeds publicly may
  breach their terms and can get the IP blocked. For a public site, consider
  leaving audio out; it's per-listener CPU on top of that.
- There's no login or rate limiting. Put the domain behind Cloudflare (free) and
  add a shared password or IP allowlist if it's more than a demo.
- **Idle reclamation:** Oracle can reclaim an Always Free VM that stays under 20%
  CPU *and* network *and* memory (Arm) for seven days. A tracker that polls
  continuously is a poor candidate for that, but don't leave it idle and empty
  for a week right after creating it.
- **One uvicorn worker only.** Two would give each its own aircraft store and
  recorder.
- Egress: the worldwide feed is ~500 KB gzipped per poll per viewer. 10 TB/month
  is plenty for personal use, not for a crowd.

## Troubleshooting

| Symptom | Cause |
|---|---|
| Site unreachable, service running | OCI Security List missing the 80/443 ingress rule |
| Certificate never issued | DNS not pointing at the VM yet, or port 80 blocked |
| `address already in use` | An older `skyward` unit or a manual uvicorn is still running |
| Transcript never starts | `ffmpeg` missing, or the machine ran out of memory loading Whisper |
| "out of capacity" when creating | A1 capacity is tight — another AD, or retry later |
