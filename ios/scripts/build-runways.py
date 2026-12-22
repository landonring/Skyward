#!/usr/bin/env python3
"""Build Skyward/Resources/runways.json for the iOS airport diagram.

Source is OurAirports runways.csv, which the desktop backend already caches at
backend/cache/runways.csv (public domain). The diagram draws these centre lines
immediately and offline; OpenStreetMap only adds taxiways and aprons on top.

Only airports present in airports.json are kept, so the file stays small.

Run from anywhere:
    python3 ios/scripts/build-runways.py
"""

import csv
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "backend" / "cache" / "runways.csv"
AIRPORTS = ROOT / "ios" / "Skyward" / "Resources" / "airports.json"
OUT = ROOT / "ios" / "Skyward" / "Resources" / "runways.json"


def number(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f"missing {SRC} — run the desktop backend once to cache it")

    wanted = {row["i"] for row in json.loads(AIRPORTS.read_text())}
    out = {}

    with SRC.open(newline="", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            ident = (r.get("airport_ident") or "").strip().upper()
            if ident not in wanted:
                continue
            if (r.get("closed") or "0").strip() not in ("0", ""):
                continue
            le_lat = number(r.get("le_latitude_deg"))
            le_lon = number(r.get("le_longitude_deg"))
            he_lat = number(r.get("he_latitude_deg"))
            he_lon = number(r.get("he_longitude_deg"))
            if None in (le_lat, le_lon, he_lat, he_lon):
                continue
            le = (r.get("le_ident") or "").strip()
            he = (r.get("he_ident") or "").strip()
            length = number(r.get("length_ft")) or 0
            width = number(r.get("width_ft")) or 0
            out.setdefault(ident, []).append([
                le,
                he,
                round(le_lat, 5),
                round(le_lon, 5),
                round(he_lat, 5),
                round(he_lon, 5),
                int(length),
                int(width),
            ])

    OUT.write_text(json.dumps(out, separators=(",", ":")))
    total = sum(len(v) for v in out.values())
    print(f"{OUT} — {len(out)} airports, {total} runways, {OUT.stat().st_size / 1_048_576:.2f} MB")


if __name__ == "__main__":
    main()
