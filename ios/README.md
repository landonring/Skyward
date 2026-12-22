# Skyward for iPhone

A native SwiftUI radar for live air traffic, built from the same idea as the
desktop app: a dark scope, live ADS-B contacts, and airport briefings.

The desktop app in `frontend/`, `backend/` and `launcher/` is untouched — this
is a standalone iOS project and shares no runtime code with it.

## What it does

- **Radar** — a muted dark map centered on your home field, with a range ring
  (25/50/100/200 NM), every live contact drawn as a heading-rotated aircraft,
  and a HUD showing contact count, feed source and update age. Pulls every 5 s.
- **Contacts** — tap any aircraft (or open the traffic list and search a
  callsign, registration or type) for altitude, ground speed, track, vertical
  rate, squawk and distance. "Follow on radar" tracks it as it moves.
- **Airports** — search 9,620 fields offline, see what's nearby, and open a
  dashboard with METAR, TAF, flight category and the nearest 12 movements on
  the field.
- **Settings** — home field, units, data-source status, about.

No account, no key, no tracking. Positions come from the keyless community
ADS-B networks (`adsb.lol`, falling back to `adsb.fi`); weather from
`aviationweather.gov`; airport data from OurAirports (public domain).

## Build and run

Requires Xcode 16 or newer and iOS 17+ on the device.

```bash
open ios/Skyward.xcodeproj
```

Pick an iPhone simulator or your device and press Run. From the command line:

```bash
cd ios
xcodebuild -project Skyward.xcodeproj -scheme Skyward \
  -destination 'platform=iOS Simulator,name=iPhone 16 Pro' build
```

Running on a physical iPhone needs a signing team: select the **Skyward**
target → Signing & Capabilities → choose your team (bundle id
`com.landonringeisen.skyward`).

## Layout

```
Skyward/
  SkywardApp.swift          app entry
  AppModel.swift            home field, live-traffic loop, settings
  Models.swift              Aircraft / Airport / Metar
  DesignSystem.swift        palette, panels, stat tiles, formatters
  Services/
    TrafficClient.swift     ADS-B fetch with network failover
    AirportStore.swift      bundled airport search + nearby
    WeatherClient.swift     METAR + TAF
    LocationService.swift   nearest-field lookup
  Views/
    RootView.swift          tab shell + onboarding gate
    RadarView.swift         HUD, range chips, follow bar
    RadarMapView.swift      MKMapView scope: annotations + range ring
    TrafficSheet.swift      searchable contact list
    AircraftDetailView.swift
    AirportsView.swift      search + nearby directory
    AirportDetailView.swift METAR/TAF + live movements
    AirportPickerView.swift
    SettingsView.swift
    OnboardingView.swift
  Resources/airports.json   generated, see below
```

## Regenerating the airport dataset

`airports.json` is generated from the OurAirports CSV the desktop backend
caches:

```bash
python3 ios/scripts/build-airports.py
```
