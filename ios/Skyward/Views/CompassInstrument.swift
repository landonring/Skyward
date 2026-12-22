import SwiftUI
import UIKit

/// A small aviation-style heading instrument: a compass card that turns under
/// a fixed lubber line, with the numeric heading beside it.
struct CompassInstrument: View {
    let heading: Double?
    let isTrue: Bool
    var compact = false
    var emptyText = "NO COMPASS"

    private var normalized: Double? {
        guard let heading, heading.isFinite else { return nil }
        return HeadingService.normalize(heading)
    }

    private var rounded: Int? {
        guard let normalized else { return nil }
        return Int(normalized.rounded()) % 360
    }

    private var accessibilityLabel: String {
        if let rounded, let normalized {
            return "Heading \(rounded) degrees, \(HeadingService.cardinal(normalized))"
        }
        switch emptyText {
        case "CALIBRATING": return "Compass calibrating"
        case "ALIGNING": return "Compass aligning"
        case "TAP TO ENABLE", "ENABLE LOCATION": return "Compass needs location access"
        default: return "Compass unavailable"
        }
    }

    var body: some View {
        HStack(spacing: compact ? 7 : 9) {
            CompassDial(heading: normalized)
                .frame(width: compact ? 24 : 30, height: compact ? 24 : 30)
                .opacity(normalized == nil ? 0.55 : 1)

            VStack(alignment: .leading, spacing: compact ? 0 : 1) {
                HStack(spacing: 4) {
                    Text("HDG")
                        .font(.mono(compact ? 6.5 : 7.5, .bold))
                        .tracking(1.0)
                    if normalized != nil {
                        Text(isTrue ? "TRUE" : "MAG")
                            .font(.mono(5.5, .bold))
                            .tracking(0.5)
                            .foregroundStyle(Theme.green.opacity(0.8))
                    }
                }
                .foregroundStyle(Theme.faint)

                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(rounded.map { String(format: "%03d", $0) } ?? "---")
                        .font(.mono(compact ? 13 : 15, .semibold))
                        .monospacedDigit()
                        .foregroundStyle(normalized == nil ? Theme.faint : Theme.ink)

                    if let normalized {
                        Text("°")
                            .font(.mono(compact ? 9.5 : 10.5, .medium))
                            .foregroundStyle(Theme.muted)
                        Text(HeadingService.cardinal(normalized))
                            .font(.mono(compact ? 8 : 9, .bold))
                            .tracking(0.4)
                            .foregroundStyle(Theme.green)
                    } else {
                        Text(emptyText)
                            .font(.mono(compact ? 6.5 : 7.5, .semibold))
                            .tracking(0.5)
                            .foregroundStyle(Theme.faint)
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityLabel)
    }
}

/// The rotating compass card. A green needle points north, the ticks turn with
/// it, and a fixed lubber mark at the top is the direction the phone faces.
private struct CompassDial: View {
    let heading: Double?

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            let radius = side / 2
            let turn = -(heading ?? 0)

            ZStack {
                Circle()
                    .fill(Theme.bgDeep.opacity(0.72))
                Circle()
                    .strokeBorder(Theme.lineHi, lineWidth: 1)

                ForEach(0..<12, id: \.self) { index in
                    Capsule()
                        .fill(index % 3 == 0 ? Theme.muted.opacity(0.8) : Theme.lineHi)
                        .frame(
                            width: index % 3 == 0 ? 1.4 : 1,
                            height: index % 3 == 0 ? radius * 0.30 : radius * 0.18
                        )
                        .offset(y: -radius + (index % 3 == 0 ? radius * 0.18 : radius * 0.12))
                        .rotationEffect(.degrees(Double(index) * 30 + turn))
                }

                // North half of the needle.
                Capsule()
                    .fill(Theme.green)
                    .frame(width: max(1.4, side * 0.05), height: radius * 0.62)
                    .offset(y: -radius * 0.31)
                    .rotationEffect(.degrees(turn))
                    .shadow(color: Theme.green.opacity(0.55), radius: 2)

                // South half, deliberately quiet.
                Capsule()
                    .fill(Theme.faint.opacity(0.8))
                    .frame(width: 1, height: radius * 0.46)
                    .offset(y: radius * 0.23)
                    .rotationEffect(.degrees(turn))

                Circle()
                    .fill(Theme.ink)
                    .frame(width: max(2.4, side * 0.09), height: max(2.4, side * 0.09))

                Image(systemName: "arrowtriangle.down.fill")
                    .font(.system(size: max(4, side * 0.16), weight: .bold))
                    .foregroundStyle(Theme.ink)
                    .offset(y: -radius)
            }
            .frame(width: geo.size.width, height: geo.size.height)
        }
    }
}

/// The live heading chip on the map. While the compass has no sample it is a
/// button that asks for the location permission true heading needs.
struct LiveCompassChip: View {
    @ObservedObject var heading: HeadingService
    var onTapWhenEmpty: () -> Void

    /// Only an unauthorized compass has something to ask for. Once permission
    /// exists, "CALIBRATING" is passive; tapping a request that is already
    /// granted would do nothing.
    private var isActionable: Bool {
        heading.heading == nil && heading.isAvailable && !heading.isAuthorized
    }

    private var emptyText: String {
        guard heading.isAvailable else { return "NO COMPASS" }
        guard heading.heading == nil else { return "" }
        if heading.isAuthorized { return "CALIBRATING" }
        return heading.isDenied ? "ENABLE LOCATION" : "TAP TO ENABLE"
    }

    var body: some View {
        if isActionable {
            Button(action: onTapWhenEmpty) { chip }
                .buttonStyle(PressableStyle())
                .accessibilityHint(
                    heading.isDenied ? "Opens Settings" : "Tap to enable the compass"
                )
        } else {
            chip
        }
    }

    private var chip: some View {
        CompassInstrument(
            heading: heading.heading,
            isTrue: heading.isTrueHeading,
            emptyText: emptyText
        )
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .frame(minHeight: 44)
            .background(Capsule().fill(Theme.panel.opacity(0.94)))
            .overlay(
                Capsule().strokeBorder(
                    heading.heading == nil ? Theme.line : Theme.green.opacity(0.22),
                    lineWidth: 1
                )
            )
    }
}

/// The map's top instrument bar: where the phone is pointed, and the way into
/// the AR scope.
struct MapTopBar: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.openURL) private var openURL
    let onAR: () -> Void

    var body: some View {
        HStack(spacing: 8) {
            LiveCompassChip(heading: model.heading) {
                if model.locationDenied,
                   let settings = URL(string: UIApplication.openSettingsURLString) {
                    openURL(settings)
                } else {
                    model.requestLocation()
                }
            }

            Spacer(minLength: 0)

            Button(action: onAR) {
                HStack(spacing: 8) {
                    Image(systemName: "viewfinder")
                        .font(.system(size: 15, weight: .bold))
                        .foregroundStyle(Theme.amber)

                    VStack(alignment: .leading, spacing: 1) {
                        Text("AR")
                            .font(.mono(10, .bold))
                            .tracking(1.3)
                            .foregroundStyle(Theme.ink)
                        Text("SKY VIEW")
                            .font(.mono(5.5, .semibold))
                            .tracking(0.7)
                            .foregroundStyle(Theme.faint)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .frame(minHeight: 44)
                .background(Capsule().fill(Theme.panel.opacity(0.94)))
                .overlay(Capsule().strokeBorder(Theme.amber.opacity(0.42), lineWidth: 1))
            }
            .buttonStyle(PressableStyle())
            .accessibilityLabel("Open AR sky view")
            .accessibilityHint("Point your iPhone at the sky to see nearby aircraft")
        }
    }
}
