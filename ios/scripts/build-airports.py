#!/usr/bin/env python3
"""Build Skyward/Resources/airports.json for the iOS app.

Source is the OurAirports CSV that the desktop backend already caches at
backend/cache/airports.csv (public domain). We keep every large and medium
airport plus small fields that have an IATA code or scheduled service, which is
what a phone-sized airport picker actually needs.

Run from anywhere:
    python3 ios/scripts/build-airports.py
"""

import csv
import json
import pathlib

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "backend" / "cache" / "airports.csv"
OUT = ROOT / "ios" / "Skyward" / "Resources" / "airports.json"

TYPE_RANK = {"large_airport": 1, "medium_airport": 2, "small_airport": 3}


def main() -> None:
    if not SRC.exists():
        raise SystemExit(f"missing {SRC} — run the desktop backend once to cache it")

    rows = []
    with SRC.open(newline="", encoding="utf-8") as fh:
        for r in csv.DictReader(fh):
            size = TYPE_RANK.get((r.get("type") or "").strip())
            ident = (r.get("ident") or "").strip()
            if not size or not ident:
                continue
            try:
                lat = float(r["latitude_deg"])
                lon = float(r["longitude_deg"])
            except (KeyError, TypeError, ValueError):
                continue
            iata = (r.get("iata_code") or "").strip()
            scheduled = (r.get("scheduled_service") or "").strip().lower() == "yes"
            if size == 3 and not (iata or scheduled):
                continue
            elev = 0
            try:
                elev = int(float(r.get("elevation_ft") or 0))
            except ValueError:
                pass
            rows.append(
                {
                    "i": ident,
                    "a": iata,
                    "n": (r.get("name") or "").strip(),
                    "c": (r.get("municipality") or "").strip(),
                    "k": (r.get("iso_country") or "").strip(),
                    "lat": round(lat, 4),
                    "lon": round(lon, 4),
                    "e": elev,
                    "t": size,
                }
            )

    rows.sort(key=lambda a: (a["t"], a["i"]))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(rows, separators=(",", ":"), ensure_ascii=False) + "\n")
    print(f"{len(rows):,} airports -> {OUT.relative_to(ROOT)} ({OUT.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
