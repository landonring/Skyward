#!/usr/bin/env python3
"""Build Skyward's FAA WeatherCams catalogue.

Fetches the public FAA camera-site list, matches each site to an airport in
OurAirports by code and distance, and writes one still camera per airport.
Run this when the FAA catalogue changes; no API key is required.
"""
from __future__ import annotations

import csv
import json
import math
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
AIRPORTS = ROOT / "backend" / "cache" / "airports.csv"
OUT = ROOT / "backend" / "faa_camera_feeds.json"
SITES_URL = "https://weathercams.faa.gov/api/sites"
MAX_DISTANCE_KM = 5.0


def distance_km(lat1, lon1, lat2, lon2):
    return math.hypot(
        (lat1 - lat2) * 111.32,
        (lon1 - lon2) * 111.32 * math.cos(math.radians((lat1 + lat2) / 2)),
    )


def fetch_sites():
    request = urllib.request.Request(
        SITES_URL,
        headers={
            "User-Agent": "Mozilla/5.0 Skyward airport-camera catalogue",
            "Accept": "application/json",
            "Referer": "https://weathercams.faa.gov/",
        },
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response).get("payload") or []


def load_airports():
    by_code = {}
    with AIRPORTS.open(newline="", encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
            for key in ("ident", "icao_code", "gps_code", "local_code"):
                value = (row.get(key) or "").strip().upper()
                if value:
                    by_code.setdefault(value, []).append(row)
    return by_code


def clean_attribution(value):
    if not value:
        return "FAA Aviation Weather Camera Program"
    text = str(value)
    for marker in ("<a ", "<p>", "<br"):
        text = text.split(marker, 1)[0]
    return text.strip() or "FAA Aviation Weather Camera Program"


def main():
    by_code = load_airports()
    best = {}
    for site in fetch_sites():
        if not site.get("siteActive") or site.get("siteInMaintenance"):
            continue
        cameras = [
            camera for camera in (site.get("cameras") or [])
            if not camera.get("cameraInMaintenance")
            and not camera.get("cameraOutOfOrder")
            and camera.get("cameraLastSuccess")
        ]
        if not cameras:
            continue

        site_lat, site_lon = float(site["latitude"]), float(site["longitude"])
        candidates = []
        seen = set()
        for code in ((site.get("icao") or "").strip().upper(),
                     (site.get("siteIdentifier") or "").strip().upper()):
            for airport in by_code.get(code, []):
                if airport["ident"] in seen:
                    continue
                seen.add(airport["ident"])
                dist = distance_km(
                    site_lat, site_lon,
                    float(airport["latitude_deg"]), float(airport["longitude_deg"]),
                )
                if dist <= MAX_DISTANCE_KM:
                    candidates.append((dist, airport, code))
        if not candidates:
            continue

        dist, airport, matched_code = min(candidates, key=lambda row: row[0])
        candidate = {"site": site, "airport": airport, "cameras": cameras, "dist": dist}
        previous = best.get(airport["ident"])

        def quality(row):
            return (
                row["dist"] <= 5.0,
                bool(row["site"].get("validated")),
                len(row["cameras"]),
                max(cam.get("cameraLastSuccess", "") for cam in row["cameras"]),
            )

        if previous is None or quality(candidate) > quality(previous):
            best[airport["ident"]] = candidate

    rows = []
    for airport_ident in sorted(best):
        entry = best[airport_ident]
        site, airport = entry["site"], entry["airport"]
        camera = min(
            entry["cameras"],
            key=lambda cam: (cam.get("displayOrder", 999), cam.get("cameraId", 0)),
        )
        aliases = {
            airport_ident.upper(),
            (airport.get("icao_code") or "").upper(),
            (airport.get("gps_code") or "").upper(),
            (airport.get("local_code") or "").upper(),
            (airport.get("iata_code") or "").upper(),
            (site.get("icao") or "").upper(),
            (site.get("siteIdentifier") or "").upper(),
        }
        direction = str(camera.get("cameraName") or "Weather camera").strip()
        bearing = camera.get("cameraBearing")
        rows.append({
            "id": f"faa:{camera['cameraId']}",
            "ident": airport_ident,
            "airport_name": airport.get("name") or site.get("siteName") or airport_ident,
            "name": f"{site.get('siteName') or airport_ident} · {direction}",
            "lat": float(site["latitude"]),
            "lon": float(site["longitude"]),
            "heading": float(bearing) if bearing is not None else None,
            "fov": float(camera.get("mapWedgeAngle") or 70),
            "range_km": 8.0,
            "kind": "image",
            "live": False,
            "provider": "FAA WeatherCams",
            "provider_url": "https://weathercams.faa.gov/",
            "attribution": clean_attribution(site.get("attribution")),
            "page_url": f"https://weathercams.faa.gov/cameraSite/{site['siteId']}",
            "watch_url": f"https://weathercams.faa.gov/cameraSite/{site['siteId']}",
            "image_url": f"/api/faa/cameras/{camera['cameraId']}/image",
            "refresh_seconds": 600,
            "position_accuracy": "site",
            "view_note": "Still weather camera at the field; position and view direction are approximate.",
            "aliases": sorted(alias for alias in aliases if alias),
        })

    OUT.write_text(json.dumps(rows, indent=2) + "\n", encoding="utf-8")
    print(f"wrote {len(rows)} airports to {OUT}")


if __name__ == "__main__":
    main()
