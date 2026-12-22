import SwiftUI

struct SettingsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var showPicker = false
    @State private var locating = false

    private var version: String {
        let short = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0"
        let build = Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "1"
        return "\(short) (\(build))"
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                homePanel
                scopePanel
                mapPanel
                satellitePanel
                unitsPanel
                dataPanel
                aboutPanel
            }
            .padding(16)
            .padding(.bottom, 8)
        }
        .background(Theme.bg)
        .tint(Theme.amber)
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.large)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .sheet(isPresented: $showPicker) {
            AirportPickerView(title: "Home field") { airport in
                model.setHome(airport)
            }
            .environmentObject(model)
        }
    }

    // MARK: Home field (optional)

    private var homePanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 13) {
                HStack {
                    MicroLabel(text: "home field")
                    Spacer()
                    Pill(
                        text: model.hasHome ? "optional pin" : "not set",
                        tint: model.hasHome ? Theme.green : Theme.muted
                    )
                }

                if let home = model.home {
                    HStack(spacing: 12) {
                        Text(home.ident)
                            .font(.mono(22, .bold))
                            .foregroundStyle(Theme.green)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(home.name)
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                            Text(home.subtitle)
                                .font(.system(size: 11.5))
                                .foregroundStyle(Theme.faint)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        Button {
                            showPicker = true
                        } label: {
                            Text("Change")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(Theme.green)
                                .padding(.horizontal, 11)
                                .padding(.vertical, 7)
                                .background(
                                    Capsule().fill(Theme.green.opacity(0.13))
                                )
                        }
                        .buttonStyle(PressableStyle())
                    }

                    Text("A home field is a shortcut, not a lock: the scope follows your position unless you choose it here.")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.faint)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("No home field")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(Theme.ink)
                        Text("The radar centres on your position. Set a field only if you want a fixed scope.")
                            .font(.system(size: 11.5))
                            .foregroundStyle(Theme.faint)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                HStack(spacing: 9) {
                    Button {
                        showPicker = true
                    } label: {
                        secondaryLabel(model.hasHome ? "Change field" : "Choose a field", icon: "mappin.and.ellipse")
                    }
                    .buttonStyle(PressableStyle())

                    Button {
                        locating = true
                        Task {
                            await model.useNearestAirportToPhone()
                            locating = false
                        }
                    } label: {
                        secondaryLabel(
                            locating ? "Locating…" : (model.locationDenied ? "Location is off" : "Nearest to me"),
                            icon: "location.fill"
                        )
                    }
                    .buttonStyle(PressableStyle())
                }

                if model.hasHome {
                    Button {
                        model.clearHome()
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: "xmark.circle")
                                .font(.system(size: 11, weight: .semibold))
                            Text("Clear home field")
                                .font(.system(size: 12.5, weight: .semibold))
                        }
                        .foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(Theme.panelHi.opacity(0.6))
                        )
                    }
                    .buttonStyle(PressableStyle())
                }
            }
        }
    }

    // MARK: Scope

    private var scopePanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                MicroLabel(text: "scope centre")

                Picker("Centre", selection: $model.centerMode) {
                    Text("My position").tag(CenterMode.me)
                    Text("Home field").tag(CenterMode.home)
                }
                .pickerStyle(.segmented)
                .disabled(!model.hasHome)

                if !model.hasHome {
                    Text("Set a home field above to centre on one.")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.faint)
                } else if let home = model.home, model.centerMode == .home {
                    Text("Following \(home.ident) — \(home.name).")
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.faint)
                        .fixedSize(horizontal: false, vertical: true)
                }

                Toggle(isOn: $model.worldMode) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Worldwide traffic")
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.ink)
                        Text("Merges a global receiver grid on top of the local sweep.")
                            .font(.system(size: 10.5))
                            .foregroundStyle(Theme.faint)
                    }
                }
                .tint(Theme.green)
            }
        }
    }

    // MARK: Map

    private var mapPanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    MicroLabel(text: "map")
                    Spacer()
                    Pill(
                        text: nightTiles ? "night tiles" : "apple basemap",
                        tint: nightTiles ? Theme.green : Theme.muted
                    )
                }

                Picker("Appearance", selection: $model.mapAppearance) {
                    ForEach(MapAppearance.allCases) { appearance in
                        Text(appearance.label).tag(appearance)
                    }
                }
                .pickerStyle(.segmented)

                Text(nightTiles
                     ? "A black night chart from Esri's dark canvas, with attribution drawn on the scope. If the tile service cannot be reached the app falls back to Apple's muted basemap."
                     : "The muted Apple basemap the scope has always used. Choose Night for the black tile layer.")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var nightTiles: Bool {
        model.nightTilesReady && model.mapAppearance == .night
    }

    // MARK: Satellites

    private var satellitePanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    MicroLabel(text: "orbital layer")
                    Spacer()
                    Pill(
                        text: "\(model.satellites.satellites.count) objects",
                        tint: model.showSatellites ? Theme.violet : Theme.muted
                    )
                }

                Toggle(isOn: $model.showSatellites) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Show satellites")
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.ink)
                        Text("CelesTrak elements, SGP4 on this phone, cached for 3 hours.")
                            .font(.system(size: 10.5))
                            .foregroundStyle(Theme.faint)
                    }
                }
                .tint(Theme.green)

                if model.showSatellites {
                    Hairline()
                    ForEach(SatelliteGroup.allCases) { group in
                        Toggle(isOn: Binding(
                            get: { model.satelliteGroups.contains(group) },
                            set: { on in
                                if on {
                                    model.satelliteGroups.insert(group)
                                } else if model.satelliteGroups.count > 1 {
                                    model.satelliteGroups.remove(group)
                                }
                            }
                        )) {
                            HStack(spacing: 8) {
                                Text(group.title)
                                    .font(.system(size: 12.5))
                                    .foregroundStyle(Theme.ink)
                                Spacer(minLength: 0)
                                Text("\(model.satellites.count(in: group))")
                                    .font(.mono(10))
                                    .foregroundStyle(Theme.faint)
                            }
                        }
                        .tint(Theme.violet)
                    }
                }

                if let error = model.satellites.errorText {
                    Text(error)
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.amber)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    // MARK: Units

    private var unitsPanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                MicroLabel(text: "units")
                Picker("Distance", selection: $model.units) {
                    ForEach(DistanceUnit.allCases) { unit in
                        Text(unit == .nauticalMiles ? "Nautical miles" : "Kilometers")
                            .tag(unit)
                    }
                }
                .pickerStyle(.segmented)
                Text("Altitudes always show in feet, like the cockpit instrumentation.")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
            }
        }
    }

    // MARK: Data

    private var dataPanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                MicroLabel(text: "live data")

                VStack(spacing: 10) {
                    dataRow(label: "Feed", value: model.sourceName)
                    Hairline()
                    dataRow(label: "Refresh", value: "Every 5 s")
                    Hairline()
                    dataRow(label: "Contacts", value: "\(model.aircraft.count) on scope")
                    Hairline()
                    dataRow(label: "Last sync", value: Fmt.age(model.lastUpdate) + " ago")
                }

                Text("Positions come from the keyless community ADS-B networks adsb.lol and adsb.fi, with automatic failover. Weather comes from aviationweather.gov, ACARS from the volunteer Airframes feed, airport layouts from OpenStreetMap, orbits from CelesTrak, and ATC audio from LiveATC. Nothing is stored beyond caches, and there is no account.")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func dataRow(label: String, value: String) -> some View {
        HStack {
            Text(label)
                .font(.system(size: 13))
                .foregroundStyle(Theme.muted)
            Spacer(minLength: 8)
            Text(value)
                .font(.mono(11.5, .medium))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
        }
    }

    private func secondaryLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .semibold))
            Text(title)
                .font(.system(size: 12.5, weight: .semibold))
                .lineLimit(1)
        }
        .foregroundStyle(Theme.ink)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(Theme.panelHi)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    // MARK: About

    private var aboutPanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 13) {
                HStack(spacing: 12) {
                    BrandMark(size: 46)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Skyward")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Theme.ink)
                        Text("Live ATC radar · v\(version)")
                            .font(.mono(10.5))
                            .foregroundStyle(Theme.faint)
                    }
                    Spacer(minLength: 0)
                }

                Hairline()

                linkRow(title: "Skyward on the web", value: "skyward.landonringeisen.workers.dev", url: "https://skyward.landonringeisen.workers.dev")

                Hairline()

                Text("An independent project. Not affiliated with the FAA, NATS, LiveATC, CelesTrak or any air navigation service provider. ADS-B positions are community observations and are not for navigation.")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func linkRow(title: String, value: String, url: String) -> some View {
        Link(destination: URL(string: url)!) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Theme.ink)
                    Text(value)
                        .font(.mono(10.5))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Theme.faint)
            }
        }
    }
}

struct BrandMark: View {
    var size: CGFloat = 64
    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [Theme.amber, Theme.amberDeep],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
            Image(systemName: "airplane")
                .font(.system(size: size * 0.42, weight: .bold))
                .foregroundStyle(Theme.bgDeep)
                .rotationEffect(.degrees(45))
        }
        .frame(width: size, height: size)
    }
}
