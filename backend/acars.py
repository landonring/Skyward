"""ACARS message lookup, keyed by aircraft Mode-S hex (matches OpenSky's icao24).

Sourced from a public global feed of ACARS/VDL2 messages contributed by a
volunteer receiver network. Coverage is real-world sparse (most aircraft never
appear), so an empty result is the normal/expected case, not an error.

Many ACARS payloads are structured telemetry (position reports, engine data)
rather than human language — `label_meaning` explains what kind of message it
is either way, and `translatable` flags the ones worth sending to Skyward Bot
for a plain-English gloss (see translate() below).
"""
import re
import time
import httpx

from . import config

_BASE = "https://api.airframes.io/messages"
_cache = {}          # icao24 (lower) -> (messages, fetched_at)
_translate_cache = {}   # message id -> explanation text
_TTL = 45            # seconds; avoid hammering on repeated panel opens
_MAX_MSG_CACHE = 2000
_MAX_TRANSLATE = 500

# Common ACARS label codes -> what kind of message it is. Not exhaustive —
# unknown labels just fall back to a generic description.
LABEL_MEANINGS = {
    "H1": "Free-text / general report",
    "SA": "Ground station log-on",
    "S1": "System log-on",
    "10": "Weather / wind request",
    "11": "Weather report",
    "80": "Position report",
    "B9": "Out/Off/On/In (OOOI) movement report",
    "B1": "Out report (pushback)",
    "B2": "Off report (takeoff)",
    "B3": "On report (landing)",
    "B4": "In report (at gate)",
    "5U": "Uplink message",
    "5Z": "Downlink message",
    "Q0": "Link test",
    "Q1": "Link established",
    "44": "Automated position/telemetry report",
    "A6": "Pre-departure clearance",
    "16": "ATIS / weather request",
    "RA": "Company request",
    "MA": "Media advisory / maintenance",
    "SQ": "Squitter / status",
}


def _clean(msg):
    airframe = msg.get("airframe") or {}
    flight = msg.get("flight") or {}
    text = (msg.get("text") or "").strip()
    label = msg.get("label")
    return {
        "id": msg.get("id"),
        "timestamp": msg.get("timestamp"),
        "label": label,
        "label_meaning": LABEL_MEANINGS.get((label or "").upper(), "ACARS report"),
        "block_id": msg.get("blockId"),
        "tail": msg.get("tail") or airframe.get("tail"),
        "flight_number": msg.get("flightNumber") or flight.get("flight"),
        "station": (msg.get("station") or {}).get("ident"),
        "source_type": msg.get("sourceType"),
        "text": text,
        "translatable": _looks_like_language(text),
    }


def _looks_like_language(text):
    """Heuristic: is this readable-ish text worth an AI gloss, or raw encoded
    telemetry (binary-looking bytes, dense punctuation) that isn't language?"""
    if not text or len(text) < 6:
        return False
    letters = sum(1 for c in text if c.isalpha())
    spaces = text.count(" ")
    return letters / len(text) > 0.35 and (spaces >= 1 or len(text) < 40)


async def for_aircraft(icao24):
    icao24 = (icao24 or "").strip().upper()
    if not icao24:
        return []
    now = time.time()
    hit = _cache.get(icao24)
    if hit and now - hit[1] < _TTL:
        return hit[0]
    try:
        async with httpx.AsyncClient(timeout=10.0, headers={"User-Agent": config.USER_AGENT}) as c:
            r = await c.get(_BASE, params={"icao": icao24, "limit": 25})
            r.raise_for_status()
            raw = r.json()
    except Exception:  # noqa: BLE001
        return _cache.get(icao24, ([], 0))[0]
    msgs = [_clean(m) for m in raw if isinstance(m, dict)]
    msgs = [m for m in msgs if m["text"]]
    msgs.sort(key=lambda m: m.get("timestamp") or "", reverse=True)
    _cache[icao24] = (msgs, now)
    if len(_cache) > _MAX_MSG_CACHE:
        for k, _ in sorted(_cache.items(), key=lambda kv: kv[1][1])[:len(_cache) - _MAX_MSG_CACHE]:
            del _cache[k]
    return msgs


_SYSTEM = (
    "You explain ACARS aircraft datalink messages for a beginner in ONE short "
    "sentence, plain English. If the text is clearly encoded telemetry/binary "
    "data rather than readable content, say so plainly instead of guessing."
)


async def translate(message_id, label, text, api_key=None):
    key = str(message_id)
    if key in _translate_cache:
        return _translate_cache[key]
    if api_key:
        host, model, headers = "https://ollama.com", "gpt-oss:20b", {"Authorization": "Bearer %s" % api_key}
    else:
        host, model, headers = config.OLLAMA_HOST, config.OLLAMA_MODEL, config.OLLAMA_HEADERS
    prompt = (
        _SYSTEM + "\n\nLabel: " + (label or "unknown") +
        " (" + LABEL_MEANINGS.get((label or "").upper(), "ACARS report") + ")" +
        "\nMessage text: " + text + "\n\nExplanation:"
    )
    try:
        async with httpx.AsyncClient(timeout=25.0, headers=headers) as c:
            r = await c.post(host + "/api/generate", json={
                "model": model, "prompt": prompt, "stream": False,
                "options": {"temperature": 0.2},
            })
            r.raise_for_status()
            out = r.json().get("response", "").strip() or "No explanation available."
    except Exception as e:  # noqa: BLE001
        out = "Skyward Bot is unavailable right now."
    if len(_translate_cache) >= _MAX_TRANSLATE:
        _translate_cache.clear()
    _translate_cache[key] = out
    return out
