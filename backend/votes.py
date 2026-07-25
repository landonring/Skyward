"""'Do you want a Skyward iOS app?' vote counter — a small JSON file, no
database needed (matches the ads.py pattern).

One vote per visitor is enforced with a random id stored in a long-lived
cookie (see main.py) — not bulletproof against someone clearing cookies, but
enough to stop accidental double-clicks and casual re-voting.
"""
import json

from . import config

_FILE = config.CACHE_DIR / "votes.json"
GOAL = 500

_DEFAULTS = {"voter_ids": []}


def _load():
    if _FILE.exists():
        try:
            data = json.loads(_FILE.read_text())
            data.setdefault("voter_ids", [])
            return data
        except Exception:  # noqa: BLE001
            pass
    return json.loads(json.dumps(_DEFAULTS))


def _save(data):
    config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    _FILE.write_text(json.dumps(data, indent=2))


def status(voter_id):
    data = _load()
    count = len(data["voter_ids"])
    return {
        "count": count,
        "goal": GOAL,
        "voted": bool(voter_id) and voter_id in data["voter_ids"],
    }


def cast(voter_id):
    if not voter_id:
        raise ValueError("missing voter id")
    data = _load()
    if voter_id not in data["voter_ids"]:
        data["voter_ids"].append(voter_id)
        _save(data)
    count = len(data["voter_ids"])
    return {"count": count, "goal": GOAL, "voted": True}
