"""Runtime API key management — set from the Settings page, no terminal needed.

Keys are written to the project's `.env` (so they persist across restarts) AND
applied to the live `config` module immediately, so the app picks them up
without a restart. Secrets are never echoed back to the client — only a
configured/not-configured status (with a last-4 hint) is returned.
"""
import re

from . import config

_ENV_FILE = config.ROOT / ".env"

_MANAGED_KEYS = (
    "OPENSKY_CLIENT_ID", "OPENSKY_CLIENT_SECRET", "OLLAMA_API_KEY",
)


def _read_env_lines():
    if _ENV_FILE.exists():
        return _ENV_FILE.read_text().splitlines()
    return []


def _upsert_env(values):
    """values: dict of KEY -> new string value (only changed keys included)."""
    lines = _read_env_lines()
    seen = set()
    out = []
    for line in lines:
        m = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if m and m.group(1) in values:
            key = m.group(1)
            out.append("%s=%s" % (key, values[key]))
            seen.add(key)
        else:
            out.append(line)
    for key, val in values.items():
        if key not in seen:
            out.append("%s=%s" % (key, val))
    _ENV_FILE.write_text("\n".join(out) + "\n")


def _mask(val):
    if not val:
        return None
    return "•" * max(0, len(val) - 4) + val[-4:] if len(val) > 4 else "•" * len(val)


def status():
    return {
        "opensky_configured": bool(config.OPENSKY_CLIENT_ID and config.OPENSKY_CLIENT_SECRET),
        "opensky_hint": _mask(config.OPENSKY_CLIENT_ID),
        "ollama_configured": bool(config.OLLAMA_API_KEY),
        "ollama_hint": _mask(config.OLLAMA_API_KEY),
        "ollama_host": config.OLLAMA_HOST,
    }


def apply(opensky_client_id=None, opensky_client_secret=None, ollama_api_key=None):
    """Apply any provided (non-empty) keys — blank/omitted fields are left
    untouched so a user can update just one key at a time."""
    to_write = {}

    if opensky_client_id and opensky_client_secret:
        opensky_client_id = opensky_client_id.strip()
        opensky_client_secret = opensky_client_secret.strip()
        config.OPENSKY_CLIENT_ID = opensky_client_id
        config.OPENSKY_CLIENT_SECRET = opensky_client_secret
        config.IS_AUTHENTICATED = True
        # Only bump the poll interval if it was still the anonymous default —
        # respects an explicit POLL_INTERVAL override in .env.
        if config.POLL_INTERVAL == 60:
            config.POLL_INTERVAL = 15
        to_write["OPENSKY_CLIENT_ID"] = opensky_client_id
        to_write["OPENSKY_CLIENT_SECRET"] = opensky_client_secret
        to_write["POLL_INTERVAL"] = str(config.POLL_INTERVAL)
        # force the OpenSky client to fetch a fresh token with the new creds
        from .opensky import client as _osclient
        _osclient._token = None
        _osclient._token_expiry = 0.0

    if ollama_api_key:
        ollama_api_key = ollama_api_key.strip()
        config.OLLAMA_API_KEY = ollama_api_key
        config.OLLAMA_HEADERS = {"Authorization": "Bearer %s" % ollama_api_key}
        # Switch to the hosted API unless the user already customized the host.
        if config.OLLAMA_HOST in ("http://localhost:11434", "https://ollama.com"):
            config.OLLAMA_HOST = "https://ollama.com"
            to_write["OLLAMA_HOST"] = config.OLLAMA_HOST
        if config.OLLAMA_MODEL in ("llama3.1:8b", "gpt-oss:20b"):
            config.OLLAMA_MODEL = "gpt-oss:20b"
            to_write["OLLAMA_MODEL"] = config.OLLAMA_MODEL
        to_write["OLLAMA_API_KEY"] = ollama_api_key

    if to_write:
        _upsert_env(to_write)

    return status()
