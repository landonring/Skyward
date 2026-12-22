import CoreLocation
import SwiftUI

struct AirportsView: View {
    @EnvironmentObject private var model: AppModel
    @State private var query = ""
    @FocusState private var searchFocused: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: 16) {
                searchField

                if query.trimmingCharacters(in: .whitespaces).isEmpty {
                    homePanel
                    nearbySection
                } else {
                    resultsSection
                }
            }
            .padding(16)
        }
        .background(Theme.bg)
        .scrollDismissesKeyboard(.immediately)
        .navigationTitle("Airports")
        .navigationBarTitleDisplayMode(.large)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
    }

    // MARK: Search field

    private var searchField: some View {
        HStack(spacing: 9) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.faint)
            TextField(
                "",
                text: $query,
                prompt: Text("Airport code, name or city").foregroundStyle(Theme.faint)
            )
            .font(.system(size: 15))
            .foregroundStyle(Theme.ink)
            .textInputAutocapitalization(.characters)
            .autocorrectionDisabled()
            .focused($searchFocused)
            .submitLabel(.search)

            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.system(size: 14))
                        .foregroundStyle(Theme.faint)
                }
                .buttonStyle(PressableStyle())
            }
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Theme.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(searchFocused ? Theme.amber.opacity(0.55) : Theme.line, lineWidth: 1)
        )
    }

    // MARK: Home field

    private var homePanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                MicroLabel(text: model.hasHome ? "your home field" : "your scope")
                Spacer()
                Pill(
                    text: model.hasHome ? "radar shortcut" : "following you",
                    tint: model.hasHome ? Theme.amber : Theme.cyan
                )
            }

            if let home = model.home {
                HStack(alignment: .center, spacing: 12) {
                    ICAOTitleTiles(text: home.ident, tileSize: 30, fontSize: 16)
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
                }
            } else {
                Text("No home field — the radar centres on your position. Pick any field below to pin one.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            HStack(spacing: 9) {
                Button {
                    Task { await model.useNearestAirportToPhone() }
                } label: {
                    secondaryLabel("Use my location", icon: "location.fill")
                }
                .buttonStyle(PressableStyle())

                if let home = model.home {
                    NavigationLink {
                        AirportDetailView(airport: home)
                    } label: {
                        secondaryLabel("Open dashboard", icon: "rectangle.grid.2x2")
                    }
                    .buttonStyle(PressableStyle())
                } else {
                    Button {
                        model.locateMe(closeUp: false)
                    } label: {
                        secondaryLabel("Center on me", icon: "scope")
                    }
                    .buttonStyle(PressableStyle())
                }
            }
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

    private func secondaryLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .semibold))
            Text(title)
                .font(.system(size: 12.5, weight: .semibold))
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

    // MARK: Sections

    private var nearbySection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                MicroLabel(text: "nearby fields")
                Spacer()
                Text("\(Fmt.distanceUnit(model.units))")
                    .font(.mono(9.5, .semibold))
                    .foregroundStyle(Theme.faint)
            }
            ForEach(model.airports.nearby(model.scopeCenter, limit: 14)) { airport in
                NavigationLink {
                    AirportDetailView(airport: airport)
                } label: {
                    AirportRow(airport: airport, reference: model.scopeCenter)
                }
                .buttonStyle(PressableStyle())
            }
        }
    }

    private var searchResults: [Airport] {
        model.airports.search(query, near: model.scopeCenter, limit: 40)
    }

    private var resultsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                MicroLabel(text: "\(searchResults.count) results")
                Spacer()
            }
            if searchResults.isEmpty {
                Text("No airport matches “\(query)”.")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.faint)
                    .padding(.vertical, 30)
                    .frame(maxWidth: .infinity)
            } else {
                ForEach(searchResults) { airport in
                    NavigationLink {
                        AirportDetailView(airport: airport)
                    }                     label: {
                        AirportRow(airport: airport, reference: model.scopeCenter)
                    }
                    .buttonStyle(PressableStyle())
                }
            }
        }
    }
}

struct AirportRow: View {
    @EnvironmentObject private var model: AppModel
    let airport: Airport
    let reference: CLLocationCoordinate2D

    var body: some View {
        HStack(spacing: 12) {
            VStack(spacing: 2) {
                Text(airport.ident)
                    .font(.system(size: 14, weight: .heavy))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
                if !airport.iata.isEmpty {
                    Text(airport.iata)
                        .font(.mono(9, .bold))
                        .foregroundStyle(Theme.amber)
                }
            }
            .frame(width: 58, height: 42)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Theme.panelHi)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Theme.line, lineWidth: 1)
            )

            VStack(alignment: .leading, spacing: 3) {
                Text(airport.name)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                Text(airport.subtitle)
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)

            Text(model.distanceText(airport.distance(from: reference)))
                .font(.mono(10.5, .semibold))
                .foregroundStyle(Theme.muted)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Theme.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }
}
