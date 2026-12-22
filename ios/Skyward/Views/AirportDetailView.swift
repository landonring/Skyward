import SwiftUI

struct AirportDetailView: View {
    @EnvironmentObject private var model: AppModel
    let airport: Airport

    @State private var weather: AirportWeather?
    @State private var traffic: [Aircraft] = []
    @State private var weatherLoading = true
    @State private var trafficLoading = true
    @State private var trafficError: String?
    @State private var showTaf = false
    @State private var showMetar = false
    @State private var didSetHome = false

    private let weatherClient = WeatherClient()
    private let trafficClient = TrafficClient()

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                header
                weatherPanel
                trafficPanel
                sourceNote
            }
            .padding(16)
        }
        .background(Theme.bg)
        .navigationTitle(airport.ident)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    model.setHome(airport)
                    didSetHome = true
                } label: {
                    Text(didSetHome ? "Home ✓" : "Set home")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Theme.amber)
                }
            }
        }
        .task { await loadWeather() }
        .task { await loadTrafficLoop() }
    }

    // MARK: Header

    private var header: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                ICAOTitleTiles(text: airport.ident, tileSize: 44, fontSize: 30)
                Spacer(minLength: 8)
                TowerMark(height: 92)
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    if !airport.iata.isEmpty {
                        Text(airport.iata)
                            .font(.mono(10.5, .bold))
                            .tracking(0.8)
                            .foregroundStyle(Theme.bgDeep)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(Capsule().fill(Theme.amber))
                    }
                    Text("\(airport.subtitle) · \(airport.elevation.formatted()) FT")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.muted)
                        .lineLimit(1)
                }
                Text(airport.name)
                    .font(.system(size: 26, weight: .bold))
                    .tracking(-0.4)
                    .foregroundStyle(Theme.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 9) {
                Button {
                    model.showOnRadar(airport)
                } label: {
                    primaryLabel("Show on radar", icon: "dot.radiowaves.left.and.right")
                }
                .buttonStyle(PressableStyle())

                Button {
                    model.followHex = nil
                    model.setHome(airport)
                } label: {
                    secondaryLabel("Home field", icon: "house")
                }
                .buttonStyle(PressableStyle())
            }

            ATCInlineButton(ident: airport.ident)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [Color(hex: 0x181B20), Theme.panel],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    private func primaryLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .bold))
            Text(title)
                .font(.system(size: 13, weight: .bold))
        }
        .foregroundStyle(Theme.bgDeep)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 11)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Theme.amber)
        )
    }

    private func secondaryLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .semibold))
            Text(title)
                .font(.system(size: 13, weight: .semibold))
        }
        .foregroundStyle(Theme.ink)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 11)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(Theme.panelHi)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    // MARK: Weather

    private var weatherPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let metar = weather?.metar {
                weatherHero(metar)

                LazyVGrid(
                    columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                    spacing: 10
                ) {
                    windCard(metar)
                    visibilityCard(metar)
                    pressureCard(metar)
                    flightRulesCard(metar)
                }

                if !metar.raw.isEmpty {
                    DisclosureGroup(isExpanded: $showMetar) {
                        Text(metar.raw)
                            .font(.mono(10.5))
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 8)
                    } label: {
                        MicroLabel(text: "raw METAR", color: Theme.faint)
                    }
                    .tint(Theme.faint)
                }

                if let taf = weather?.taf {
                    DisclosureGroup(isExpanded: $showTaf) {
                        Text(taf)
                            .font(.mono(10.5))
                            .foregroundStyle(Theme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 8)
                    } label: {
                        MicroLabel(text: "forecast · TAF", color: Theme.amber)
                    }
                    .tint(Theme.faint)
                }
            } else if weatherLoading {
                HStack(spacing: 8) {
                    ProgressView().tint(Theme.amber).scaleEffect(0.8)
                    Text("Fetching the latest observation…")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.faint)
                }
                .padding(.vertical, 18)
            } else {
                HStack(spacing: 9) {
                    Image(systemName: "cloud.slash")
                        .foregroundStyle(Theme.faint)
                    Text("No METAR available for this field.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.faint)
                }
                .padding(.vertical, 18)
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(Theme.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    private func weatherHero(_ metar: Metar) -> some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(temperatureHero(metar))
                        .font(.system(size: 52, weight: .bold, design: .rounded))
                        .tracking(-1.5)
                        .foregroundStyle(Theme.ink)
                    if let celsius = metar.temperature {
                        Text("\(Int(celsius.rounded()))°C")
                            .font(.mono(11, .semibold))
                            .foregroundStyle(Theme.faint)
                    }
                }
                Text(conditionText(metar))
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Text("METAR · observed \(Fmt.age(metar.observed)) ago")
                    .font(.mono(9, .semibold))
                    .tracking(0.5)
                    .foregroundStyle(Theme.faint)
            }
            Spacer(minLength: 0)
            if let category = FlightCategory.from(metar.category) {
                Pill(text: category.rawValue, tint: categoryColor(category), filled: true)
            } else if weatherLoading {
                Pill(text: "loading", tint: Theme.faint)
            }
        }
    }

    private func windCard(_ metar: Metar) -> some View {
        InfoCard(title: "Wind", icon: "wind") {
            HStack(spacing: 10) {
                WindCompassDial(direction: metar.windDirection, speed: metar.windSpeed, size: 78)
                VStack(alignment: .leading, spacing: 4) {
                    Text(metar.windSpeed.map { "\($0) kt" } ?? "Calm")
                        .font(.system(size: 20, weight: .bold, design: .rounded))
                        .foregroundStyle(Theme.ink)
                    Text(windFromText(metar.windDirection))
                        .font(.system(size: 10.5))
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    if let gust = metar.gust {
                        Text("Gusts \(gust) kt")
                            .font(.mono(9.5, .semibold))
                            .foregroundStyle(Theme.amber)
                    }
                }
                Spacer(minLength: 0)
            }
        }
    }

    private func visibilityCard(_ metar: Metar) -> some View {
        InfoCard(title: "Visibility", icon: "eye") {
            VStack(alignment: .leading, spacing: 6) {
                Text(metar.visibility.map { "\($0) mi" } ?? "—")
                    .font(.system(size: 26, weight: .bold, design: .rounded))
                    .foregroundStyle(Theme.ink)
                    .minimumScaleFactor(0.7)
                    .lineLimit(1)
                Text(visibilityNote(metar.visibility))
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func pressureCard(_ metar: Metar) -> some View {
        InfoCard(title: "Pressure", icon: "gauge.with.dots.needle.50percent") {
            VStack(alignment: .leading, spacing: 6) {
                Text(metar.altimeterText)
                    .font(.system(size: 22, weight: .bold, design: .rounded))
                    .foregroundStyle(Theme.ink)
                    .minimumScaleFactor(0.65)
                    .lineLimit(1)
                Text("The altimeter setting")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.muted)
            }
        }
    }

    private func flightRulesCard(_ metar: Metar) -> some View {
        InfoCard(title: "Flight rules", icon: "airplane") {
            VStack(alignment: .leading, spacing: 6) {
                Text(metar.category?.uppercased() ?? "—")
                    .font(.system(size: 26, weight: .bold, design: .rounded))
                    .foregroundStyle(categoryColor(FlightCategory.from(metar.category)))
                Text(flightRulesNote(metar.category))
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: Weather copy helpers

    private func temperatureHero(_ metar: Metar) -> String {
        guard let celsius = metar.temperature else { return "—" }
        let fahrenheit = (celsius * 9 / 5) + 32
        return "\(Int(fahrenheit.rounded()))°"
    }

    private func windFromText(_ direction: Int?) -> String {
        guard let direction else { return "Variable wind" }
        let points = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
        let normalized = ((direction % 360) + 360) % 360
        let index = Int((Double(normalized) / 45.0).rounded()) % 8
        return "From the \(points[index])"
    }

    private func visibilityNote(_ raw: String?) -> String {
        guard let raw else { return "Not reported" }
        let value = Double(raw.replacingOccurrences(of: "+", with: "")) ?? 0
        if raw.contains("+") || value >= 7 { return "Perfectly clear view" }
        if value >= 4 { return "Good visibility" }
        if value >= 2 { return "Moderate visibility" }
        return "Reduced visibility"
    }

    private func flightRulesNote(_ raw: String?) -> String {
        switch FlightCategory.from(raw) {
        case .vfr: return "Clear for visual flying"
        case .mvfr: return "Marginal visual conditions"
        case .ifr: return "Instrument conditions"
        case .lifr: return "Low instrument conditions"
        case nil: return "Category not reported"
        }
    }

    private func conditionText(_ metar: Metar) -> String {
        // Pull a present-weather group out of the raw report (e.g. -RA, BR,
        // TSRA) so the headline uses real observation data, not a guess.
        if let code = presentWeather(metar.raw) {
            let heavy = code.hasPrefix("+")
            let light = code.hasPrefix("-")
            let words: [(key: String, label: String)] = [
                ("TS", "Thunderstorm"), ("SH", "Showers"), ("RA", "Rain"), ("DZ", "Drizzle"),
                ("SN", "Snow"), ("SG", "Snow grains"), ("PL", "Ice pellets"), ("GR", "Hail"),
                ("FG", "Fog"), ("BR", "Mist"), ("HZ", "Haze"), ("FU", "Smoke"),
                ("DU", "Dust"), ("SA", "Sand"), ("SQ", "Squalls"), ("FC", "Funnel cloud"),
            ]
            let label = words.first { code.contains($0.key) }?.label ?? "Weather"
            if heavy { return "Heavy \(label.lowercased())" }
            if light { return "Light \(label.lowercased())" }
            return label
        }
        let raw = metar.raw.uppercased()
        if raw.contains("CAVOK") || raw.contains(" CLR ") || raw.contains(" SKC ") || raw.contains(" NSC ") || raw.contains(" NCD ") {
            return "Clear skies"
        }
        if raw.contains(" OVC ") || raw.contains(" BKN ") { return "Cloudy" }
        if raw.contains(" SCT ") || raw.contains(" FEW ") { return "Partly cloudy" }
        return "Fair conditions"
    }

    private func presentWeather(_ raw: String) -> String? {
        let pattern = "^-?(VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?(DZ|RA|SN|SG|IC|PL|GR|GS|UP|BR|FG|FU|VA|DU|SA|HZ|PY|PO|SQ|FC|SS|DS)+$"
        for token in raw.uppercased().split(separator: " ") {
            let text = String(token)
            if text.range(of: pattern, options: .regularExpression) != nil { return text }
        }
        return nil
    }

    private func categoryColor(_ category: FlightCategory?) -> Color {
        switch category {
        case .vfr: return Theme.green
        case .mvfr: return Theme.cyan
        case .ifr: return Theme.amber
        case .lifr: return Theme.red
        case nil: return Theme.muted
        }
    }

    // MARK: Traffic

    private var trafficPanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    MicroLabel(text: "live traffic")
                    Spacer()
                    if trafficLoading && traffic.isEmpty {
                        Pill(text: "linking", tint: Theme.cyan)
                    } else {
                        Text(traffic.count > 12 ? "nearest 12 of \(traffic.count)" : "\(traffic.count) contacts")
                            .font(.mono(9.5, .semibold))
                            .foregroundStyle(Theme.faint)
                    }
                }

                if let trafficError {
                    Text(trafficError)
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.amber)
                } else if traffic.isEmpty {
                    Text(trafficLoading ? "Listening for ADS-B…" : "Nothing on the board right now.")
                        .font(.system(size: 12.5))
                        .foregroundStyle(Theme.faint)
                        .padding(.vertical, 4)
                } else {
                    VStack(spacing: 0) {
                        ForEach(traffic.prefix(12)) { aircraft in
                            NavigationLink {
                                AircraftDetailView(aircraft: aircraft)
                            } label: {
                                trafficRow(aircraft)
                            }
                            .buttonStyle(PressableStyle())
                            if aircraft.id != traffic.prefix(12).last?.id {
                                Hairline()
                            }
                        }
                    }
                }
            }
        }
    }

    private func trafficRow(_ aircraft: Aircraft) -> some View {
        HStack(spacing: 10) {
            Text(aircraft.label)
                .font(.mono(12.5, .semibold))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
                .frame(width: 78, alignment: .leading)
            Text(aircraft.phase)
                .font(.mono(8.5, .semibold))
                .foregroundStyle(Theme.faint)
                .lineLimit(1)
            Spacer(minLength: 0)
            Text(aircraft.onGround ? "GND" : "\(Fmt.altitude(aircraft.altitude, onGround: false)) FT")
                .font(.mono(10.5))
                .foregroundStyle(Theme.muted)
            Text(model.distanceText(aircraft.distance(to: airport.coordinate)))
                .font(.mono(10.5))
                .foregroundStyle(Theme.faint)
                .frame(width: 52, alignment: .trailing)
            Image(systemName: "chevron.right")
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(Theme.lineHi)
        }
        .padding(.vertical, 11)
        .contentShape(Rectangle())
    }

    private var sourceNote: some View {
        Text("Traffic within 45 NM of the field, straight from community ADS-B receivers. METAR and TAF from aviationweather.gov.")
            .font(.system(size: 10.5))
            .foregroundStyle(Theme.faint)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 4)
    }

    // MARK: Loading

    private func loadWeather() async {
        weatherLoading = true
        weather = await weatherClient.weather(for: airport.ident)
        weatherLoading = false
    }

    private func loadTrafficLoop() async {
        while !Task.isCancelled {
            trafficLoading = traffic.isEmpty
            do {
                let snapshot = try await trafficClient.traffic(
                    around: airport.latitude,
                    longitude: airport.longitude,
                    radiusNM: 45
                )
                let sorted = snapshot.aircraft.sorted {
                    $0.distance(to: airport.coordinate) < $1.distance(to: airport.coordinate)
                }
                traffic = sorted
                trafficError = nil
            } catch {
                trafficError = "Live traffic unavailable right now."
            }
            trafficLoading = false
            try? await Task.sleep(nanoseconds: 10_000_000_000)
        }
    }
}
