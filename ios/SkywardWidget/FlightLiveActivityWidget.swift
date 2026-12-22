import ActivityKit
import SwiftUI
import WidgetKit

/// Mirrors `Skyward/FlightLiveActivity.swift`. The app and the widget extension
/// do not share a module, so both declare the activity type with the same name
/// and shape.
struct FlightLiveActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var flightNumber: String
        var callsign: String
        var airline: String
        var originCode: String?
        var originName: String?
        var destinationCode: String?
        var destinationName: String?
        var altitudeFt: Int?
        var speedKt: Int?
        var heading: Double?
        var phase: String
        var onGround: Bool
        var progress: Int?
        var remainingNM: Double?
        var etaMinutes: Int?
        var updatedAt: Date
    }

    var flightID: String
}

private enum Palette {
    static let cyan = Color(red: 0.361, green: 0.784, blue: 0.941)
    static let green = Color(red: 0.239, green: 0.863, blue: 0.592)
    static let amber = Color(red: 0.965, green: 0.749, blue: 0.294)
    static let ink = Color(red: 0.933, green: 0.953, blue: 0.976)
    static let muted = Color(red: 0.576, green: 0.639, blue: 0.714)
    static let faint = Color(red: 0.369, green: 0.424, blue: 0.494)
    static let bg = Color(red: 0.027, green: 0.039, blue: 0.059)
}

private extension FlightLiveActivityAttributes.ContentState {
    var route: String {
        "\(originCode ?? "—") → \(destinationCode ?? "—")"
    }

    var altitudeText: String {
        if onGround { return "GND" }
        guard let altitudeFt, altitudeFt > 0 else { return "—" }
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        return (formatter.string(from: NSNumber(value: altitudeFt)) ?? "\(altitudeFt)") + " FT"
    }

    var speedText: String {
        guard let speedKt else { return "—" }
        return "\(speedKt) KT"
    }

    var remainingText: String? {
        guard let remainingNM else { return nil }
        return "\(Int(remainingNM.rounded())) NM TO RUN"
    }

    var etaText: String? {
        guard let etaMinutes else { return nil }
        return "ETA \(etaMinutes)M"
    }

    var phaseColor: Color {
        switch phase.uppercased() {
        case "CLIMBING": return Palette.green
        case "DESCENDING", "APPROACH": return Palette.amber
        case "AT GATE", "TAXIING", "ON GROUND": return Palette.muted
        default: return Palette.cyan
        }
    }
}

private struct FlightGlyph: View {
    var size: CGFloat

    var body: some View {
        Image(systemName: "airplane")
            .font(.system(size: size, weight: .semibold))
            .foregroundStyle(Palette.cyan)
            .accessibilityLabel("Flight")
    }
}

private struct PhaseBadge: View {
    let state: FlightLiveActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 4) {
            Circle()
                .fill(state.phaseColor)
                .frame(width: 5, height: 5)
            Text(state.phase.uppercased())
                .font(.system(size: 9, weight: .heavy, design: .monospaced))
                .tracking(0.8)
                .foregroundStyle(state.phaseColor)
                .lineLimit(1)
        }
        .fixedSize(horizontal: true, vertical: false)
    }
}

private struct ProgressTrack: View {
    let progress: Int?

    var body: some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(Palette.faint.opacity(0.25))
                Capsule()
                    .fill(Palette.cyan)
                    .frame(width: width(in: geometry.size.width))
            }
        }
        .frame(height: 4)
    }

    private func width(in total: CGFloat) -> CGFloat {
        guard total > 0 else { return 0 }
        guard let progress else { return 0 }
        let clamped = min(max(progress, 0), 100)
        return max(total * CGFloat(clamped) / 100, 3)
    }
}

private struct FlightSummary: View {
    let state: FlightLiveActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 6) {
            Text(state.originCode ?? "—")
                .font(.system(size: 12, weight: .heavy, design: .monospaced))
                .foregroundStyle(Palette.ink)
            Image(systemName: "arrow.right")
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(Palette.faint)
            Text(state.destinationCode ?? "—")
                .font(.system(size: 12, weight: .heavy, design: .monospaced))
                .foregroundStyle(Palette.ink)
            Spacer(minLength: 0)
            if let progress = state.progress {
                Text("\(progress)%")
                    .font(.system(size: 9, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Palette.muted)
            }
        }
    }
}

struct FlightLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: FlightLiveActivityAttributes.self) { context in
            FlightLockScreenCard(context: context)
                .activityBackgroundTint(Palette.bg)
                .activitySystemActionForegroundColor(Palette.cyan)
                .widgetURL(URL(string: "skyward://flight"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HStack(spacing: 8) {
                        ZStack {
                            Circle()
                                .fill(Palette.cyan.opacity(0.14))
                                .frame(width: 30, height: 30)
                            FlightGlyph(size: 14)
                        }
                        VStack(alignment: .leading, spacing: 1) {
                            Text(context.state.flightNumber)
                                .font(.system(size: 15, weight: .heavy, design: .monospaced))
                                .foregroundStyle(Palette.ink)
                            Text(context.state.airline.uppercased())
                                .font(.system(size: 8.5, weight: .heavy, design: .monospaced))
                                .tracking(0.6)
                                .foregroundStyle(Palette.muted)
                                .lineLimit(1)
                        }
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    VStack(alignment: .trailing, spacing: 2) {
                        PhaseBadge(state: context.state)
                        Text(context.state.altitudeText)
                            .font(.system(size: 12, weight: .semibold, design: .monospaced))
                            .foregroundStyle(Palette.ink)
                            .lineLimit(1)
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 5) {
                        FlightSummary(state: context.state)
                        ProgressTrack(progress: context.state.progress)
                        HStack(spacing: 8) {
                            Text(context.state.speedText)
                                .font(.system(size: 9, weight: .medium, design: .monospaced))
                                .foregroundStyle(Palette.muted)
                            if let remaining = context.state.remainingText {
                                Text(remaining)
                                    .font(.system(size: 9, weight: .medium, design: .monospaced))
                                    .foregroundStyle(Palette.faint)
                            }
                            Spacer(minLength: 0)
                            if let eta = context.state.etaText {
                                Text(eta)
                                    .font(.system(size: 9, weight: .semibold, design: .monospaced))
                                    .foregroundStyle(Palette.cyan)
                            }
                        }
                    }
                    .padding(.top, 1)
                }
            } compactLeading: {
                FlightGlyph(size: 13)
            } compactTrailing: {
                HStack(spacing: 3) {
                    Circle()
                        .fill(context.state.phaseColor)
                        .frame(width: 4, height: 4)
                    Text(context.state.flightNumber)
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(Palette.ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                }
                .accessibilityLabel("\(context.state.flightNumber), \(context.state.phase)")
            } minimal: {
                FlightGlyph(size: 12)
            }
            .keylineTint(Palette.cyan)
            .widgetURL(URL(string: "skyward://flight"))
        }
    }
}

private struct FlightLockScreenCard: View {
    let context: ActivityViewContext<FlightLiveActivityAttributes>

    private var state: FlightLiveActivityAttributes.ContentState { context.state }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                ZStack {
                    Circle()
                        .fill(Palette.cyan.opacity(0.14))
                        .frame(width: 34, height: 34)
                    FlightGlyph(size: 15)
                }

                VStack(alignment: .leading, spacing: 2) {
                    Text(state.flightNumber)
                        .font(.system(size: 16, weight: .heavy, design: .monospaced))
                        .foregroundStyle(Palette.ink)
                    Text(state.airline)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(Palette.faint)
                        .lineLimit(1)
                }

                Spacer(minLength: 8)

                VStack(alignment: .trailing, spacing: 3) {
                    PhaseBadge(state: state)
                    Text(state.altitudeText)
                        .font(.system(size: 12, weight: .semibold, design: .monospaced))
                        .foregroundStyle(Palette.ink)
                }
            }

            FlightSummary(state: state)
            ProgressTrack(progress: state.progress)

            HStack(spacing: 8) {
                Text(state.speedText)
                    .font(.system(size: 10, weight: .medium, design: .monospaced))
                    .foregroundStyle(Palette.muted)
                if let remaining = state.remainingText {
                    Text(remaining)
                        .font(.system(size: 10, weight: .medium, design: .monospaced))
                        .foregroundStyle(Palette.faint)
                }
                Spacer(minLength: 0)
                if let eta = state.etaText {
                    Text(eta)
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .foregroundStyle(Palette.cyan)
                }
            }

            HStack(spacing: 6) {
                Text("UPDATED")
                    .font(.system(size: 8, weight: .bold, design: .monospaced))
                    .tracking(0.8)
                    .foregroundStyle(Palette.faint)
                Text(state.updatedAt, style: .relative)
                    .font(.system(size: 9, weight: .medium, design: .monospaced))
                    .foregroundStyle(Palette.faint)
                Spacer(minLength: 0)
                Text(state.route)
                    .font(.system(size: 9, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Palette.muted)
            }
        }
        .padding(16)
        .accessibilityElement(children: .combine)
    }
}
