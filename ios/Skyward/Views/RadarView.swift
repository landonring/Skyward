import MapKit
import SwiftUI
import UIKit

/// The scope. Top bar and no range chips: the map itself is the control —
/// pinch to widen the sweep, and the radius follows the zoom.
struct RadarView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.openURL) private var openURL

    @State private var showTraffic = false
    @State private var showFilters = false
    @State private var showAR = false
    @State private var cameraCommand: CameraCommand?
    @State private var didCenter = false
    @State private var selectedAirport: Airport?
    @StateObject private var diagrams = AirportDiagramStore()

    private var detailBinding: Binding<Aircraft?> {
        Binding(
            get: { model.selectedAircraft },
            set: { model.selectedHex = $0?.hex }
        )
    }

    private var satelliteBinding: Binding<Satellite?> {
        Binding(
            get: { model.selectedSatelliteObject },
            set: { model.selectedSatellite = $0?.norad }
        )
    }

    /// Night tiles when the appearance says so and the tile service answers.
    private var nightTiles: Bool {
        model.nightTilesReady && model.mapAppearance == .night
    }

    var body: some View {
        ZStack(alignment: .top) {
            RadarMapView(
                center: model.referencePoint,
                rangeMeters: model.meters(for: model.radiusNM),
                aircraft: model.sortedAircraft,
                selectedHex: model.selectedHex,
                home: model.home,
                camera: cameraCommand,
                followHex: model.followHex,
                satellites: model.visibleSatellites,
                selectedSatellite: model.selectedSatellite,
                nightTiles: nightTiles,
                diagram: diagrams.snapshot,
                onSelect: { aircraft in
                    model.selectedHex = aircraft.hex
                },
                onSelectSatellite: { satellite in
                    model.selectedSatellite = satellite.norad
                },
                onSelectAirport: { airport in
                    selectedAirport = airport
                },
                onSpanChange: { span in
                    model.updateMapSpan(nanometers: span)
                },
                onViewportChange: { center, latSpan, lonSpan in
                    model.updateViewport(center: center, latSpan: latSpan, lonSpan: lonSpan)
                    // Building the ground plan publishes state; defer it out of
                    // the map delegate callback so it never lands mid-update.
                    Task { @MainActor in
                        diagrams.update(center: center, latSpan: latSpan, lonSpan: lonSpan)
                    }
                }
            )
            .ignoresSafeArea()

            VStack(spacing: 8) {
                MapTopBar {
                    showAR = true
                }
                if model.showSatellites {
                    satelliteFilters
                }
                if let followed = model.followedAircraft {
                    followBar(followed)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 14)
            .padding(.top, 6)

            bottomBar
        }
        .background(Theme.bgDeep)
        .toolbar(.hidden, for: .navigationBar)
        .sheet(item: detailBinding) { aircraft in
            AircraftSheetView(aircraft: aircraft)
                .environmentObject(model)
                .presentationDetents([.fraction(0.62), .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(Theme.bg)
        }
        .sheet(item: satelliteBinding) { satellite in
            SatelliteDetailView(satellite: satellite)
                .environmentObject(model)
                .presentationDetents([.fraction(0.55), .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(Theme.bg)
        }
        // Every airport marker on the scope opens the same dashboard the
        // airport list uses: weather, nearby traffic and its ATC feeds.
        .sheet(item: $selectedAirport) { airport in
            NavigationStack {
                AirportDetailView(airport: airport)
                    .environmentObject(model)
                    .toolbar {
                        ToolbarItem(placement: .topBarLeading) {
                            Button("Done") { selectedAirport = nil }
                                .font(.system(size: 15, weight: .semibold))
                        }
                    }
            }
            .presentationDetents([.large])
            .presentationDragIndicator(.visible)
            .presentationBackground(Theme.bg)
        }
        .sheet(isPresented: $showFilters) {
            FiltersSheet()
                .environmentObject(model)
        }
        .fullScreenCover(isPresented: $showAR) {
            ARRadarView()
                .environmentObject(model)
        }
        .onAppear {
            if !didCenter {
                didCenter = true
                centerOnScope(animated: false)
            }
        }

        .onChange(of: model.focus) { _, focus in
            guard let focus else { return }
            cameraCommand = CameraCommand(
                latitude: focus.latitude,
                longitude: focus.longitude,
                meters: focus.meters,
                animated: true
            )
            model.focus = nil
        }
        .onChange(of: model.worldMode) { _, _ in
            Task { await model.refresh() }
        }
        .onChange(of: model.aircraft) { _, _ in
            guard let followed = model.followedAircraft else { return }
            cameraCommand = CameraCommand(
                latitude: followed.latitude,
                longitude: followed.longitude,
                meters: 110_000,
                animated: true
            )
        }
    }

    // MARK: Satellite filters

    /// Station / bright / navigation filters, shown while the orbital layer is up.
    private var satelliteFilters: some View {
        HStack(spacing: 7) {
            Image(systemName: "antenna.radiowaves.left.and.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(Theme.violet)

            ForEach(SatelliteGroup.allCases) { group in
                let on = model.satelliteGroups.contains(group)
                Button {
                    if on {
                        if model.satelliteGroups.count > 1 {
                            model.satelliteGroups.remove(group)
                        }
                    } else {
                        model.satelliteGroups.insert(group)
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(group.label)
                            .font(.mono(8.5, .bold))
                            .tracking(0.7)
                        Text("\(model.satellites.count(in: group))")
                            .font(.mono(8, .medium))
                            .foregroundStyle(on ? Theme.bgDeep.opacity(0.7) : Theme.faint)
                    }
                    .foregroundStyle(on ? Theme.bgDeep : Theme.muted)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 5)
                    .background(
                        Capsule().fill(on ? Theme.amber : Theme.panelHi)
                    )
                    .overlay(
                        Capsule().strokeBorder(on ? .clear : Theme.line, lineWidth: 1)
                    )
                }
                .buttonStyle(PressableStyle())
                .accessibilityLabel("\(group.title) layer")
            }

            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Capsule().fill(Theme.panel.opacity(0.94)))
        .overlay(Capsule().strokeBorder(Theme.line, lineWidth: 1))
    }

    private func followBar(_ aircraft: Aircraft) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "scope")
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(Theme.amber)
            Text("Following \(aircraft.label)")
                .font(.system(size: 12.5, weight: .bold))
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
            Spacer(minLength: 0)
            Button {
                model.stopFollowing()
                centerOnScope()
            } label: {
                Text("STOP")
                    .font(.mono(9.5, .bold))
                    .foregroundStyle(Theme.amber)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(Capsule().fill(Theme.amber.opacity(0.14)))
            }
            .buttonStyle(PressableStyle())
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(
            Capsule().fill(Theme.panel.opacity(0.96))
        )
        .overlay(Capsule().strokeBorder(Theme.amber.opacity(0.4), lineWidth: 1))
    }

    // MARK: Bottom

    private var bottomBar: some View {
        VStack {
            Spacer(minLength: 0)
            HStack(alignment: .bottom, spacing: 10) {
                VStack(alignment: .leading, spacing: 6) {
                    if nightTiles {
                        Text(TileLayer.attribution)
                            .font(.mono(7.5, .medium))
                            .foregroundStyle(Theme.faint.opacity(0.9))
                            .padding(.horizontal, 5)
                            .padding(.vertical, 2)
                            .background(Theme.bgDeep.opacity(0.65))
                            .clipShape(RoundedRectangle(cornerRadius: 3, style: .continuous))
                    }
                    statusChip
                }
                Spacer(minLength: 0)

                VStack(spacing: 9) {
                    circleButton(
                        icon: model.hasActiveFilters
                            ? "line.3.horizontal.decrease.circle.fill"
                            : "line.3.horizontal.decrease.circle",
                        hint: "Traffic filters",
                        tint: model.hasActiveFilters ? Theme.amber : Theme.ink
                    ) {
                        showFilters = true
                    }
                    circleButton(icon: "list.bullet", hint: "Traffic list") {
                        showTraffic = true
                    }
                    circleButton(
                        icon: "antenna.radiowaves.left.and.right",
                        hint: "Satellite layer",
                        tint: model.showSatellites ? Theme.amber : Theme.ink
                    ) {
                        model.showSatellites.toggle()
                        if !model.showSatellites { model.selectedSatellite = nil }
                    }
                    circleButton(
                        icon: "location.fill",
                        hint: "Center and zoom on my position",
                        tint: model.centerMode == .me && model.userCoordinate != nil ? Theme.cyan : Theme.ink
                    ) {
                        if model.locationDenied,
                           let settings = URL(string: UIApplication.openSettingsURLString) {
                            openURL(settings)
                        } else {
                            model.locateMe()
                        }
                    }
                }
                .sheet(isPresented: $showTraffic) {
                    TrafficSheet()
                        .environmentObject(model)
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
        }
    }

    private var statusChip: some View {
        HStack(spacing: 7) {
            Circle()
                .fill(model.errorText == nil ? Theme.green : Theme.amber)
                .frame(width: 6, height: 6)

            Text("\(model.contactCount)")
                .font(.system(size: 15, weight: .bold, design: .rounded))
                .foregroundStyle(Theme.ink)
                .contentTransition(.numericText())

            Text("CONTACTS")
                .font(.mono(8, .bold))
                .tracking(0.7)
                .foregroundStyle(Theme.faint)

            if model.worldMode {
                Text(model.isSweepingWorld ? "SCANNING" : "WORLD")
                    .font(.mono(7.5, .bold))
                    .tracking(0.6)
                    .foregroundStyle(Theme.violet)
            } else if model.errorText != nil {
                Text("RETRYING")
                    .font(.mono(7.5, .bold))
                    .tracking(0.6)
                    .foregroundStyle(Theme.amber)
            } else {
                Text(model.sourceName.uppercased())
                    .font(.mono(7.5, .medium))
                    .foregroundStyle(Theme.faint)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(Capsule().fill(Theme.panel.opacity(0.94)))
        .overlay(Capsule().strokeBorder(Theme.line, lineWidth: 1))
    }

    private func circleButton(icon: String, hint: String, tint: Color = Theme.ink, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 48, height: 48)
                .background(Circle().fill(Theme.panel.opacity(0.96)))
                .overlay(Circle().strokeBorder(Theme.line, lineWidth: 1))
                .shadow(color: .black.opacity(0.35), radius: 8, y: 3)
        }
        .buttonStyle(PressableStyle())
        .accessibilityLabel(hint)
    }

    // MARK: Camera

    private func centerOnScope(animated: Bool = true) {
        let center = model.scopeCenter
        cameraCommand = CameraCommand(
            latitude: center.latitude,
            longitude: center.longitude,
            meters: max(model.meters(for: model.radiusNM) * 2.4, 6_000),
            animated: animated
        )
    }
}
