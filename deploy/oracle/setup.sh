#!/usr/bin/env bash
# Skyward — Oracle Cloud "Always Free" VM setup.
#
# Run this ON the VM, from the directory the repo was copied into:
#   bash deploy/oracle/setup.sh                      # http://<ip>:8000
#   bash deploy/oracle/setup.sh --domain sky.example.com   # HTTPS via Caddy
#   bash deploy/oracle/setup.sh --domain sky.example.com --ai   # + local Ollama
#
# Idempotent: safe to re-run after an update. It installs the Python venv, a
# systemd unit (restart on boot/crash), the firewall ports Oracle's images
# block by default, and optionally Caddy for automatic HTTPS certificates.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SERVICE="skyward"
PORT="8000"
DOMAIN=""
WITH_AI=0

usage() {
  sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) DOMAIN="${2:-}"; shift 2 ;;
    --ai) WITH_AI=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [ -n "$DOMAIN" ] && ! printf '%s' "$DOMAIN" | grep -Eq '^[a-z0-9.-]+\.[a-z]{2,}$'; then
  echo "That doesn't look like a domain: $DOMAIN" >&2
  exit 1
fi

echo "==> Skyward setup in ${APP_DIR}"
echo "    mode: $([ -n "$DOMAIN" ] && echo "https://${DOMAIN} (Caddy)" || echo "http://<this-ip>:${PORT}")"

echo "==> Installing system packages"
# DEBIAN_FRONTEND keeps iptables-persistent from stopping to ask whether to
# save the current rules — this script is meant to run unattended.
sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  python3-pip python3-venv ffmpeg curl rsync iptables-persistent

echo "==> Opening firewall ports"
# Oracle's Ubuntu images ship iptables rules that drop inbound traffic even when
# the OCI Security List allows it — the step everyone misses. OCI's Security
# List must allow 80/443 too (or 8000 for the no-domain mode).
if [ -n "$DOMAIN" ]; then
  PORTS=("80" "443")
else
  PORTS=("$PORT")
fi
if command -v ufw >/dev/null 2>&1 && sudo ufw status | grep -q "Status: active"; then
  for p in "${PORTS[@]}"; do sudo ufw allow "${p}/tcp"; done
else
  for p in "${PORTS[@]}"; do
    sudo iptables -C INPUT -p tcp --dport "$p" -j ACCEPT 2>/dev/null ||
      sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport "$p" -j ACCEPT
  done
  sudo netfilter-persistent save >/dev/null 2>&1 || true
fi

echo "==> Python virtualenv + dependencies"
cd "$APP_DIR"
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
fi
.venv/bin/python -m pip install -q --upgrade pip
# faster-whisper is in requirements.txt: local speech-to-text needs no key.
.venv/bin/python -m pip install -q -r requirements.txt

if [ ! -f .env ]; then
  echo "==> Writing default .env"
  cat > .env <<'EOF'
# Skyward server settings — edit freely, then: sudo systemctl restart skyward
# Public hosting: keep the free keyless ADS-B networks so visitors don't burn
# your personal OpenSky quota.
PREFER_FREE_SOURCES=true
# Optional: your own OpenSky API client (4000 credits/day) instead of the pool
# OPENSKY_CLIENT_ID=
# OPENSKY_CLIENT_SECRET=
# Optional: any AI provider for explanations — or paste a key in Settings.
# AI_PROVIDER=openai
# AI_API_KEY=
# AI_MODEL=
EOF
fi

if [ "$WITH_AI" = "1" ]; then
  echo "==> Installing Ollama (local AI, no key needed)"
  if ! command -v ollama >/dev/null 2>&1; then
    curl -fsSL https://ollama.com/install.sh | sh
  fi
  MODEL="${OLLAMA_MODEL:-llama3.1:8b}"
  (ollama pull "$MODEL" >>/tmp/ollama-pull.log 2>&1 &) ||
    echo "    (model pull scheduled in the background — see /tmp/ollama-pull.log)"
fi

echo "==> Installing systemd service"
BIND="0.0.0.0"
[ -n "$DOMAIN" ] && BIND="127.0.0.1"      # Caddy proxies to localhost
sudo tee "/etc/systemd/system/${SERVICE}.service" >/dev/null <<EOF
[Unit]
Description=Skyward live ATC scope
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$(whoami)
WorkingDirectory=${APP_DIR}
Environment=PYTHONUNBUFFERED=1
ExecStart=${APP_DIR}/.venv/bin/python -m uvicorn backend.main:app --host ${BIND} --port ${PORT} --proxy-headers --forwarded-allow-ips=127.0.0.1
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE" >/dev/null
sudo systemctl restart "$SERVICE"

if [ -n "$DOMAIN" ]; then
  echo "==> Installing Caddy (automatic HTTPS)"
  if ! command -v caddy >/dev/null 2>&1; then
    sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https gnupg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' |
      sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' |
      sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
    sudo apt-get update -y
    sudo apt-get install -y caddy
  fi

  sudo tee /etc/caddy/Caddyfile >/dev/null <<EOF
${DOMAIN} {
	# flush_interval -1 keeps the LiveATC audio proxy actually streaming:
	# with default buffering Caddy holds chunks back and the player stalls.
	reverse_proxy 127.0.0.1:${PORT} {
		flush_interval -1
	}
}
EOF

  sudo systemctl enable caddy >/dev/null
  sudo systemctl restart caddy
fi

echo ""
echo "==> Done."
sleep 2
sudo systemctl is-active "$SERVICE" | sed 's/^/    skyward: /'
[ -n "$DOMAIN" ] && sudo systemctl is-active caddy | sed 's/^/    caddy:   /'
if [ -n "$DOMAIN" ]; then
  echo "    URL:  https://${DOMAIN}"
  echo "    Note: DNS must already point at this VM, and port 80 must be open"
  echo "          for the certificate to be issued."
else
  echo "    URL:  http://$(curl -s -m 5 ifconfig.me || echo '<this-ip>'):${PORT}"
fi
echo "    Logs: sudo journalctl -u ${SERVICE} -f"
