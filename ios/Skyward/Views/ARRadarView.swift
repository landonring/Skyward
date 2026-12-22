import Combine
import CoreLocation
import SwiftUI
import UIKit

// MARK: - Screen

/// The camera view of the sky: live aircraft in the direction the iPhone is
/// pointed, with heading, range and the nearest contact always on screen.
struct ARRadarView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    @StateObject private var session = ARSceneModel()
    @State private var selected: Aircraft?
    @State private var originName = "FROM YOU"

    private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    var body: some View {
        ZStack {
            Theme.bgDeep.ignoresSafeArea()

            if model.locationDenied {
                ARUnavailableView(
                    reason: .location,
                    primaryTitle: primaryTitle(for: .location),
                    onPrimary: primaryAction(for: .location),
                    onClose: { dismiss() }
                )
                .transition(.opacity)
            } else {
                switch session.status {
                case .unavailable(let reason):
                    ARUnavailableView(
                        reason: reason,
                        primaryTitle: primaryTitle(for: reason),
                        onPrimary: primaryAction(for: reason),
                        onClose: { dismiss() }
                    )
                    .transition(.opacity)

                case .preparing:
                    preparing

                case .running:
                    if model.userCoordinate == nil {
                        locating
                    } else {
                        ARCameraView(model: session)
                            .ignoresSafeArea()

                        cameraShade

                        ARHUDLayer(store: session.hud, units: model.units) { point in
                            if let aircraft = session.aircraft(at: point) {
                                selected = aircraft
                                Haptics.select()
                            }
                        }
                        chrome
                    }
                }
            }
        }
        .animation(.easeInOut(duration: 0.25), value: session.status)
        .background(Theme.bgDeep)
        .statusBar(hidden: true)
        .onAppear {
            session.attach(heading: model.heading)
            session.selectedHex = selected?.hex
            rebuildTargets()
            // A blocked location has no true north to align to, so the scope
            // shows the Settings dead end instead of a camera.
            if !model.locationDenied {
                session.start()
            }
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            model.location.endPreciseUpdates()
            model.stopARFeed()
            session.stop()
        }
        .onReceive(ticker) { _ in
            rebuildTargets()
        }
        .onChange(of: session.status) { _, status in
            switch status {
            case .running:
                UIApplication.shared.isIdleTimerDisabled = true
                model.location.beginPreciseUpdates()
                // Ask for location only once AR is actually going to show a sky;
                // an unsupported or camera-denied phone should not get a prompt.
                if model.userCoordinate == nil, !model.locationDenied {
                    model.requestLocation()
                }
                startARFeedIfPossible()
            case .unavailable:
                UIApplication.shared.isIdleTimerDisabled = false
                model.location.endPreciseUpdates()
                model.stopARFeed()
            case .preparing:
                break
            }
        }
        .onChange(of: model.locationDenied) { _, blocked in
            if blocked {
                session.stop()
                model.stopARFeed()
                model.location.endPreciseUpdates()
                UIApplication.shared.isIdleTimerDisabled = false
            } else {
                session.attach(heading: model.heading)
                session.start()
            }
        }
        .onChange(of: model.aircraft) { _, _ in
            rebuildTargets()
        }
        .onChange(of: model.arFeedVersion) { _, _ in
            rebuildTargets()
        }
        .onChange(of: model.kindFilters) { _, _ in
            rebuildTargets()
        }
        .onChange(of: model.typeFilters) { _, _ in
            rebuildTargets()
        }
        .onChange(of: originKey) { _, _ in
            rebuildTargets()
            startARFeedIfPossible()
        }
        .onChange(of: selected?.hex) { _, hex in
            session.selectedHex = hex
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                // Do not wake the camera behind the location dead end.
                if !model.locationDenied {
                    session.handleBecameActive()
                }
                if case .running = session.status, !model.locationDenied {
                    UIApplication.shared.isIdleTimerDisabled = true
                    model.location.beginPreciseUpdates()
                    startARFeedIfPossible()
                }
            case .inactive, .background:
                session.pause()
                UIApplication.shared.isIdleTimerDisabled = false
                model.location.endPreciseUpdates()
                model.stopARFeed()
            @unknown default:
                break
            }
        }
        .sheet(item: $selected) { aircraft in
            AircraftSheetView(aircraft: aircraft)
                .environmentObject(model)
                .presentationDetents([.fraction(0.62), .large])
                .presentationDragIndicator(.visible)
                .presentationBackground(Theme.bg)
        }
    }

    // MARK: Chrome

    private var cameraShade: some View {
        ZStack {
            Theme.scopeTint.opacity(0.16)
            RadialGradient(
                colors: [.clear, Theme.bgDeep.opacity(0.42)],
                center: .center,
                startRadius: 140,
                endRadius: 500
            )
            LinearGradient(
                colors: [
                    Theme.bgDeep.opacity(0.82),
                    .clear,
                    .clear,
                    Theme.bgDeep.opacity(0.88),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }

    private var chrome: some View {
        VStack(spacing: 0) {
            topBar
            Spacer(minLength: 0)
            bottomBar
        }
        .padding(.horizontal, 14)
        .padding(.top, 4)
        .padding(.bottom, 8)
    }

    private var topBar: some View {
        HStack(spacing: 9) {
            ARCloseButton { dismiss() }

            HStack(spacing: 5) {
                LiveDot(
                    color: session.cameraHeading != nil ? Theme.green : Theme.amber,
                    size: 5
                )
                Text("AR SCOPE")
                    .font(.mono(9.5, .bold))
                    .tracking(1.6)
                    .foregroundStyle(Theme.ink)
                Text(session.cameraHeading == nil ? "ALIGNING" : "LIVE")
                    .font(.mono(6.5, .bold))
                    .tracking(0.7)
                    .foregroundStyle(session.cameraHeading == nil ? Theme.amber : Theme.green)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 8)
            .frame(minHeight: 44)
            .background(Capsule().fill(Theme.panel.opacity(0.85)))
            .overlay(Capsule().strokeBorder(Theme.line, lineWidth: 1))

            Spacer(minLength: 0)

            CompassInstrument(
                heading: session.cameraHeading,
                isTrue: true,
                compact: true,
                emptyText: "ALIGNING"
            )
            .padding(.horizontal, 9)
            .padding(.vertical, 6)
            .frame(minHeight: 44)
            .background(Capsule().fill(Theme.panel.opacity(0.92)))
            .overlay(Capsule().strokeBorder(Theme.line, lineWidth: 1))
        }
    }

    private var bottomBar: some View {
        ARStatusCard(
            store: session.hud,
            units: model.units,
            origin: originName,
            filtersOn: model.hasActiveFilters,
            feedFailed: model.arFeedFailed,
            onSelect: { aircraft in
                selected = aircraft
                Haptics.select()
            }
        )
    }

    private var preparing: some View {
        sessionMessage(
            title: "STARTING AR SESSION",
            detail: "Hold the phone upright and point at the horizon."
        )
    }

    private var locating: some View {
        sessionMessage(
            title: "WAITING FOR GPS",
            detail: "AR places traffic from where you are.\nWaiting for a location fix."
        )
    }

    private func sessionMessage(title: String, detail: String) -> some View {
        ZStack {
            Theme.bgDeep.opacity(0.92).ignoresSafeArea()

            VStack(spacing: 12) {
                ProgressView()
                    .tint(Theme.green)
                    .scaleEffect(1.1)
                Text(title)
                    .font(.mono(8.5, .bold))
                    .tracking(1.5)
                    .foregroundStyle(Theme.muted)
                Text(detail)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.faint)
                    .multilineTextAlignment(.center)
            }

            VStack {
                HStack {
                    ARCloseButton { dismiss() }
                    Spacer()
                }
                Spacer()
            }
            .padding(.horizontal, 14)
            .padding(.top, 4)
        }
    }

    private func startARFeedIfPossible() {
        guard case .running = session.status,
              !model.locationDenied,
              model.userCoordinate != nil
        else { return }
        model.startARFeed(around: arOrigin.coordinate)
    }

    // MARK: Data

    private var arOrigin: (coordinate: CLLocationCoordinate2D, elevationFeet: Double, name: String) {
        if let coordinate = model.userCoordinate {
            return (coordinate, (model.location.altitude ?? 0) / 0.3048, "FROM YOU")
        }
        if let home = model.home {
            return (home.coordinate, Double(home.elevation), "FROM \(home.ident)")
        }
        return (model.scopeCenter, 0, "FROM SCOPE")
    }

    /// Restart the local sweep only when the sky moves to a new place. Two
    /// decimals is about a kilometre, which is below the AR's bearing error.
    private var originKey: String {
        let coordinate = arOrigin.coordinate
        return String(format: "%.2f,%.2f", coordinate.latitude, coordinate.longitude)
    }

    private func rebuildTargets() {
        let origin = arOrigin
        originName = origin.name

        let contacts = model.arContacts.filter { model.passesFilters($0) }
        let batch = ARGeometry.targets(
            contacts,
            origin: origin.coordinate,
            originElevationFeet: origin.elevationFeet,
            lastUpdate: model.arFeedDate
        )
        let age = model.arFeedDate.map { Int(Date().timeIntervalSince($0)) }
        session.setTargets(batch, age: max(-1, age ?? -1))
    }

    // MARK: Unavailable actions

    private func primaryTitle(for reason: ARUnavailableReason) -> String? {
        switch reason {
        case .denied: return "Open Camera Settings"
        case .location: return "Open Location Settings"
        case .failed: return "Try Again"
        case .unsupported: return nil
        }
    }

    private func primaryAction(for reason: ARUnavailableReason) -> (() -> Void)? {
        switch reason {
        case .denied, .location:
            return { openSettings() }
        case .failed:
            return { session.retry() }
        case .unsupported:
            return nil
        }
    }

    private func openSettings() {
        guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
        openURL(url)
    }
}
