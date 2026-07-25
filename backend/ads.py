"""Admin-editable ad slot content — a small JSON file, no database needed.

Public GET /api/ads returns this so the site renders whatever the owner has
configured; empty/disabled slots fall back to a "want your ad here" placeholder
client-side. Admin-only POSTs update it.
"""
import json

from . import config

_FILE = config.CACHE_DIR / "ads.json"

_DEFAULT_SLOT = {"enabled": False, "sponsor": "", "text": "", "link": ""}

_DEFAULTS = {
    "slots": {
        "landing_footer": dict(_DEFAULT_SLOT),
    },
    "marquee": [],   # list of {sponsor, text, link}
}


def _load():
    if _FILE.exists():
        try:
            data = json.loads(_FILE.read_text())
            # backfill any new slot keys added since the file was written
            for k, v in _DEFAULTS["slots"].items():
                data.setdefault("slots", {}).setdefault(k, dict(v))
            data.setdefault("marquee", [])
            return data
        except Exception:  # noqa: BLE001
            pass
    return json.loads(json.dumps(_DEFAULTS))   # deep copy


def _save(data):
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    _FILE.write_text(json.dumps(data, indent=2))


def get_all():
    return _load()


def set_slot(slot_id, enabled, sponsor, text, link):
    data = _load()
    if slot_id not in data["slots"]:
        raise KeyError(slot_id)
    data["slots"][slot_id] = {
        "enabled": bool(enabled),
        "sponsor": (sponsor or "").strip()[:80],
        "text": (text or "").strip()[:160],
        "link": (link or "").strip()[:500],
    }
    _save(data)
    return data


def set_marquee(items):
    data = _load()
    cleaned = []
    for it in (items or [])[:30]:
        cleaned.append({
            "sponsor": (it.get("sponsor") or "").strip()[:80],
            "text": (it.get("text") or "").strip()[:160],
            "link": (it.get("link") or "").strip()[:500],
        })
    data["marquee"] = cleaned
    _save(data)
    return data
