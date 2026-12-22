import SwiftUI

/// "My Flight": a passenger flight number resolved to a live aircraft, with the
/// rotation, progress and a jump back to the scope.
struct MyFlightView: View {
    @EnvironmentObject private var model: AppModel
    @State private var query = ""
    @FocusState private var focused: Bool

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                searchPanel

                if model.flightLoading {
                    loadingPanel
                } else {
                    // A failed lookup for another number keeps the current
                    // flight up, so the error has to be able to sit beside it.
                    if let error = model.flightError {
                        errorPanel(error)
                    }
                    if let flight = model.trackedFlight {
                        flightCard(flight)
                        if flight.route != nil { routePanel(flight) }
                        actions(flight)
                    } else if model.flightError == nil {
                        emptyPanel
                    }
                }

                note
            }
            .padding(16)
            .padding(.bottom, 8)
        }
        .background(Theme.bg)
        .onAppear {
            if query.isEmpty { query = model.flightQuery }
        }
        .onChange(of: model.flightQuery) { _, value in
            // Stopping or forgetting a flight clears the model's query; the
            // field should not keep showing a flight that is no longer saved.
            if value.isEmpty { query = "" }
        }
        .scrollDismissesKeyboard(.immediately)
        .navigationTitle("My Flight")
        .navigationBarTitleDisplayMode(.large)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
    }

    // MARK: Search

    private var searchPanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    MicroLabel(text: "flight number")
                    Spacer()
                    Pill(text: "live", tint: Theme.green)
                }

                HStack(spacing: 9) {
                    HStack(spacing: 8) {
                        Image(systemName: "airplane.departure")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Theme.faint)
                        TextField(
                            "",
                            text: $query,
                            prompt: Text("AS123 or ASA123").foregroundStyle(Theme.faint)
                        )
                        .font(.mono(15, .semibold))
                        .foregroundStyle(Theme.ink)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .focused($focused)
                        .submitLabel(.go)
                        .onSubmit { submit() }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 12)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Theme.panelHi)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(focused ? Theme.green.opacity(0.45) : Theme.line, lineWidth: 1)
                    )

                    Button(action: submit) {
                        Image(systemName: "arrow.right")
                            .font(.system(size: 14, weight: .bold))
                            .foregroundStyle(Theme.bgDeep)
                            .frame(width: 46, height: 44)
                            .background(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .fill(Theme.green)
                            )
                    }
                    .buttonStyle(PressableStyle())
                    .disabled(query.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityLabel("Track this flight")
                }

                Text("The airline code and the callsign both work. Routes come from the free adsbdb directory; positions from community ADS-B.")
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func submit() {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        focused = false
        Task { await model.trackFlight(text) }
    }

    // MARK: States

    private var loadingPanel: some View {
        SkyPanel {
            HStack(spacing: 10) {
                ProgressView().tint(Theme.green).scaleEffect(0.85)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Resolving \(model.flightQuery.uppercased())…")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.ink)
                    Text("Looking up the rotation, then the live contact.")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.faint)
                }
                Spacer(minLength: 0)
            }
        }
    }

    private func errorPanel(_ message: String) -> some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.amber)
                    MicroLabel(
                        text: model.trackedFlight == nil ? "not tracked" : "lookup failed",
                        color: Theme.amber
                    )
                }
                Text(message)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if model.trackedFlight == nil, model.hasSavedFlight {
                    Button("Forget saved flight") {
                        query = ""
                        model.stopTrackingFlight()
                    }
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Theme.amber)
                    .padding(.top, 2)
                }
            }
        }
    }

    private var emptyPanel: some View {
        SkyPanel {
            VStack(spacing: 10) {
                Image(systemName: "airplane.circle")
                    .font(.system(size: 30, weight: .light))
                    .foregroundStyle(Theme.faint)
                Text("Track a flight")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.ink)
                Text("Enter the number on your boarding pass. Skyward resolves it to the callsign the aircraft actually broadcasts and follows that contact live.")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.faint)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 18)
        }
    }

    // MARK: Flight

    private func flightCard(_ flight: TrackedFlight) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Pill(text: flight.phase, tint: phaseColor(flight.phase))
                if !flight.airline.isEmpty {
                    Text(flight.airline)
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.muted)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                HStack(spacing: 5) {
                    LiveDot(size: 6)
                    Text("LIVE")
                        .font(.mono(9, .bold))
                        .tracking(1)
                        .foregroundStyle(Theme.green)
                }
            }

            Text(flight.callsign)
                .font(.mono(30, .bold))
                .tracking(0.5)
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.6)

            HStack(spacing: 8) {
                if let registration = flight.registration {
                    Text(registration)
                        .font(.mono(12, .semibold))
                        .foregroundStyle(Theme.muted)
                }
                if let type = flight.typeCode {
                    Text(type)
                        .font(.mono(12, .semibold))
                        .foregroundStyle(Theme.cyan)
                }
                if let squawk = flight.squawk {
                    Text("SQ \(squawk)")
                        .font(.mono(10.5))
                        .foregroundStyle(Theme.faint)
                }
            }

            if let progress = flight.progressPercent {
                VStack(spacing: 6) {
                    GeometryReader { geometry in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Theme.panelHi)
                            Capsule()
                                .fill(Theme.green)
                                .frame(width: max(geometry.size.width * CGFloat(progress) / 100, 4))
                        }
                    }
                    .frame(height: 5)

                    HStack {
                        Text("\(progress)% of the leg")
                            .font(.mono(9.5))
                            .foregroundStyle(Theme.faint)
                        Spacer()
                        if let remaining = flight.remainingNM {
                            Text("\(Int(remaining)) NM to run")
                                .font(.mono(9.5))
                                .foregroundStyle(Theme.muted)
                        }
                        if let eta = flight.etaMinutes {
                            Text("· ETA \(eta)m")
                                .font(.mono(9.5))
                                .foregroundStyle(Theme.green)
                        }
                    }
                }
            }

            LazyVGrid(
                columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
                spacing: 10
            ) {
                StatTile(
                    label: "Altitude",
                    value: Fmt.altitude(flight.altitudeFt, onGround: flight.onGround),
                    unit: flight.onGround ? nil : "FT"
                )
                StatTile(label: "Ground speed", value: Fmt.int(flight.speedKt), unit: "KT")
                StatTile(label: "Vertical rate", value: Fmt.signed(flight.verticalFPM), unit: "FPM")
                StatTile(
                    label: "From \(model.referenceLabel)",
                    value: model.distanceText(Double(flight.distanceNM(from: model.referencePoint)) * 1852),
                    unit: nil,
                    tint: Theme.muted
                )
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [Theme.panel, Theme.bgDeep],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(Theme.green.opacity(0.22), lineWidth: 1)
        )
    }

    private func routePanel(_ flight: TrackedFlight) -> some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                MicroLabel(text: "rotation")
                HStack(alignment: .center, spacing: 10) {
                    endpoint(flight.origin, fallback: "Origin")
                    VStack(spacing: 3) {
                        Image(systemName: "arrow.right")
                            .font(.system(size: 12, weight: .bold))
                            .foregroundStyle(Theme.green)
                        Text("\(Fmt.int(flight.speedKt)) KT")
                            .font(.mono(8.5, .medium))
                            .foregroundStyle(Theme.faint)
                    }
                    .frame(width: 56)
                    endpoint(flight.destination, fallback: "Destination")
                }

                Text("Route from adsbdb. A directory route can be a different rotation of the same flight number, so treat the destination as a hint.")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func endpoint(_ airport: RouteAirport?, fallback: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(airport?.code ?? "—")
                .font(.mono(19, .bold))
                .foregroundStyle(airport == nil ? Theme.faint : Theme.ink)
                .lineLimit(1)
            Text(airport?.name ?? fallback)
                .font(.system(size: 10.5))
                .foregroundStyle(Theme.faint)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func actions(_ flight: TrackedFlight) -> some View {
        VStack(spacing: 10) {
            HStack(spacing: 10) {
                Button {
                    model.followTrackedFlight()
                } label: {
                    actionLabel("Follow on radar", icon: "scope", filled: true)
                }
                .buttonStyle(PressableStyle())

                Button {
                    model.stopTrackingFlight()
                    query = ""
                } label: {
                    actionLabel("Stop", icon: "xmark", filled: false)
                }
                .buttonStyle(PressableStyle())
            }

            if let ident = flight.destination?.ident ?? flight.origin?.ident {
                HStack(spacing: 9) {
                    ATCInlineButton(ident: ident)
                    Text("Live audio at \(ident)")
                        .font(.system(size: 11.5))
                        .foregroundStyle(Theme.faint)
                    Spacer(minLength: 0)
                }
            }
        }
    }

    private func actionLabel(_ title: String, icon: String, filled: Bool) -> some View {
        HStack(spacing: 7) {
            Image(systemName: icon)
                .font(.system(size: 12, weight: .semibold))
            Text(title)
                .font(.system(size: 13.5, weight: .semibold))
        }
        .foregroundStyle(filled ? Theme.bgDeep : Theme.ink)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(filled ? Theme.green : Theme.panelHi)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(filled ? .clear : Theme.lineHi, lineWidth: 1)
        )
    }

    private var note: some View {
        Text("Skyward is independent. Flight routes, positions and audio are public community and volunteer sources, and are not for operational use.")
            .font(.system(size: 10.5))
            .foregroundStyle(Theme.faint)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 4)
    }

    private func phaseColor(_ phase: String) -> Color {
        switch phase {
        case "CLIMBING": return Theme.green
        case "DESCENDING", "APPROACH": return Theme.amber
        case "AT GATE", "TAXIING": return Theme.cyan
        default: return Theme.muted
        }
    }
}
