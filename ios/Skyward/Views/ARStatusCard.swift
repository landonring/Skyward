import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

// MARK: - HUD layer

struct ARHUDLayer: View {
    @ObservedObject var store: ARHUDStore
    let units: DistanceUnit
    let onSelect: (CGPoint) -> Void

    var body: some View {
        ARHUDView(frame: store.frame, units: units)
            .ignoresSafeArea()
            .contentShape(Rectangle())
            .gesture(
                SpatialTapGesture()
                    .onEnded { value in onSelect(value.location) }
            )
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                "\(store.frame.inView) aircraft in view, \(store.frame.total) within \(ARFormat.range(units))"
            )
    }
}

// MARK: - Nearest card

struct ARStatusCard: View {
    @ObservedObject var store: ARHUDStore
    let units: DistanceUnit
    let origin: String
    let filtersOn: Bool
    let feedFailed: Bool
    let onSelect: (Aircraft) -> Void

    private var nearest: ARNearest? { store.frame.nearest }
    private var hasFeed: Bool { store.frame.updatedAge >= 0 }
    private var rangeText: String { ARFormat.range(units) }

    private var emptyTitle: String {
        if hasFeed { return "NO CONTACTS WITHIN \(rangeText)" }
        return feedFailed ? "LOCAL FEED UNAVAILABLE" : "WAITING FOR LIVE TRAFFIC"
    }

    private var emptyDetail: String {
        if hasFeed { return "Sweep the camera across the sky." }
        return feedFailed ? "Retrying around your position." : "ADS-B has not reported yet."
    }

    var body: some View {
        VStack(spacing: 7) {
            if let nearest {
                Button {
                    onSelect(nearest.aircraft)
                } label: {
                    HStack(spacing: 10) {
                        directionArrow(for: nearest)

                        VStack(alignment: .leading, spacing: 2) {
                            Text("NEAREST")
                                .font(.mono(6.5, .bold))
                                .tracking(1)
                                .foregroundStyle(Theme.faint)
                            Text(nearest.aircraft.label)
                                .font(.mono(12, .bold))
                                .foregroundStyle(Theme.ink)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 0)

                        VStack(alignment: .trailing, spacing: 2) {
                            Text(distance(nearest))
                                .font(.mono(11, .semibold))
                                .foregroundStyle(Theme.green)
                            Text(contactLine(nearest))
                                .font(.mono(7.5, .medium))
                                .foregroundStyle(Theme.faint)
                                .lineLimit(1)
                        }
                    }
                    .padding(.horizontal, 11)
                    .padding(.vertical, 9)
                    .arPanel()
                }
                .buttonStyle(PressableStyle())
                .accessibilityLabel(
                    "Nearest aircraft \(nearest.aircraft.label), \(distance(nearest)), \(contactLine(nearest))"
                )
            } else {
                HStack(spacing: 10) {
                    Image(systemName: "dot.radiowaves.left.and.right")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                        .frame(width: 30, height: 30)
                        .background(Circle().fill(Theme.panelHi))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(emptyTitle)
                            .font(.mono(8, .bold))
                            .tracking(0.5)
                            .foregroundStyle(Theme.muted)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                        Text(emptyDetail)
                            .font(.system(size: 10))
                            .foregroundStyle(Theme.faint)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 11)
                .padding(.vertical, 9)
                .arPanel()
            }

            HStack(spacing: 6) {
                Text("\(store.frame.inView) IN VIEW")
                    .foregroundStyle(Theme.muted)
                Text("·").foregroundStyle(Theme.faint.opacity(0.6))
                Text("\(store.frame.total) WITHIN \(rangeText)")
                    .foregroundStyle(Theme.faint)
                Text("·").foregroundStyle(Theme.faint.opacity(0.6))
                Text(origin)
                    .foregroundStyle(Theme.faint)
                if filtersOn {
                    Text("·").foregroundStyle(Theme.faint.opacity(0.6))
                    Text("FILTERS")
                        .foregroundStyle(Theme.green.opacity(0.8))
                }
                if feedFailed {
                    Text("·").foregroundStyle(Theme.faint.opacity(0.6))
                    Text("RETRYING")
                        .foregroundStyle(Theme.amber.opacity(0.85))
                }
                Spacer(minLength: 0)
                Text(hasFeed ? "ADS-B \(store.frame.updatedAge)s" : "ADS-B —")
                    .foregroundStyle(Theme.faint)
            }
            .font(.mono(6.5, .semibold))
            .tracking(0.4)
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            .padding(.horizontal, 4)
        }
    }

    private func directionArrow(for nearest: ARNearest) -> some View {
        let relative = HeadingService.shortestDelta(
            nearest.bearing - (store.frame.heading ?? nearest.bearing)
        )
        return Image(systemName: "location.north.fill")
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(Theme.green)
            .rotationEffect(.degrees(relative))
            .frame(width: 30, height: 30)
            .background(Circle().fill(Theme.green.opacity(0.11)))
            .overlay(Circle().strokeBorder(Theme.green.opacity(0.28), lineWidth: 1))
    }

    private func distance(_ nearest: ARNearest) -> String {
        "\(Fmt.distance(nearest.distance, units: units)) \(Fmt.distanceUnit(units))"
    }

    private func contactLine(_ nearest: ARNearest) -> String {
        let bearing = "\(Int(nearest.bearing.rounded()) % 360)°"
        let altitude = nearest.aircraft.onGround
            ? "GND"
            : (nearest.aircraft.altitude.map { "\($0.formatted()) FT" } ?? "—")
        return "\(bearing) · \(altitude)"
    }
}

// MARK: - Haptics

enum Haptics {
    static func select() {
        #if canImport(UIKit)
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        #endif
    }
}

// MARK: - Range copy

private enum ARFormat {
    /// The AR range in the user's chosen distance unit.
    static func range(_ units: DistanceUnit) -> String {
        "\(Fmt.distance(ARGeometry.rangeMeters, units: units)) \(Fmt.distanceUnit(units))"
    }
}
