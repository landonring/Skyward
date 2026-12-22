import ActivityKit
import SwiftUI
import WidgetKit

/// Mirrors `Skyward/ATCLiveActivity.swift`. The app and the widget extension do
/// not share a module, so both declare the activity type with the same name and
/// the same fields; ActivityKit matches them by that shape.
struct ATCLiveActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var feedLabel: String
        var airportIdent: String
        var airportName: String
        var lastLine: String?
        /// Why the transcript is quiet, when waiting is not the whole story
        /// (Speech access denied, recogniser unavailable).
        var note: String?
        var listening: Bool
        var startedAt: Date
        /// Mirrors the app's freshness stamp; never displayed.
        var refreshedAt: Date?
    }

    var feedID: String
}

private enum Palette {
    static let green = Color(red: 0.239, green: 0.863, blue: 0.592)
    static let amber = Color(red: 0.965, green: 0.749, blue: 0.294)
    static let ink = Color(red: 0.933, green: 0.953, blue: 0.976)
    static let muted = Color(red: 0.576, green: 0.639, blue: 0.714)
    static let faint = Color(red: 0.369, green: 0.424, blue: 0.494)
    static let bg = Color(red: 0.035, green: 0.051, blue: 0.075)
}

private extension ATCLiveActivityAttributes.ContentState {
    /// Green once audio is flowing, amber while the stream is tuning in.
    var statusColor: Color { listening ? Palette.green : Palette.amber }
    var statusLabel: String { listening ? "LIVE" : "TUNING" }

    /// A three-letter feed tag that fits beside the airport code.
    var compactFeed: String {
        switch feedLabel.lowercased() {
        case "tower": return "TWR"
        case "ground": return "GND"
        case "approach": return "APP"
        case "departure": return "DEP"
        case "clearance": return "CLR"
        case "apron": return "APR"
        default: return String(feedLabel.prefix(3)).uppercased()
        }
    }
}

/// The waveform animates while audio is live. Live Activities pause
/// continuous effects after a moment, so this is an entry cue, not a meter;
/// the antenna glyph and amber tint carry the tuning state.
private struct ATCGlyph: View {
    var listening: Bool
    var size: CGFloat

    var body: some View {
        Image(systemName: listening ? "waveform" : "antenna.radiowaves.left.and.right")
            .font(.system(size: size, weight: .semibold))
            .foregroundStyle(listening ? Palette.green : Palette.amber)
            .symbolEffect(.variableColor.iterative, isActive: listening)
            .accessibilityLabel(listening ? "Live ATC audio" : "Tuning ATC audio")
    }
}

private struct FeedPill: View {
    let label: String

    var body: some View {
        Text(label.uppercased())
            .font(.system(size: 8.5, weight: .heavy, design: .monospaced))
            .tracking(0.7)
            .foregroundStyle(Palette.muted)
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(Capsule().fill(Palette.faint.opacity(0.18)))
            .lineLimit(1)
    }
}

private struct StatusLabel: View {
    let state: ATCLiveActivityAttributes.ContentState

    var body: some View {
        HStack(spacing: 4) {
            Circle()
                .fill(state.statusColor)
                .frame(width: 5, height: 5)
            Text(state.statusLabel)
                .font(.system(size: 9.5, weight: .heavy, design: .monospaced))
                .tracking(1)
                .foregroundStyle(state.statusColor)
                .lineLimit(1)
        }
        .fixedSize(horizontal: true, vertical: false)
    }
}

private struct SessionClock: View {
    let state: ATCLiveActivityAttributes.ContentState

    var body: some View {
        Text(state.startedAt, style: .timer)
            .font(.system(size: 12, weight: .semibold, design: .monospaced))
            .foregroundStyle(state.listening ? Palette.ink : Palette.muted)
            .monospacedDigit()
            .lineLimit(1)
    }
}

/// The newest transmission, tagged so the expanded island reads at a glance.
/// When the transcript cannot produce text, the note replaces the placeholder
/// instead of the card waiting forever.
private struct TranscriptLine: View {
    let state: ATCLiveActivityAttributes.ContentState

    // A note wins over an older transmission: if Speech access is revoked, the
    // island must explain the silence instead of showing a stale call.
    private var text: String {
        state.note ?? state.lastLine ?? "Listening for the next transmission…"
    }
    private var textColor: Color {
        if state.note != nil { return Palette.amber }
        return state.lastLine != nil ? Palette.ink : Palette.faint
    }
    private var tag: String { state.note != nil ? "NOTE" : "ATC" }
    private var tagColor: Color { state.note != nil ? Palette.amber : Palette.green }

    var body: some View {
        HStack(alignment: .top, spacing: 7) {
            Text(tag)
                .font(.system(size: 8, weight: .heavy, design: .monospaced))
                .tracking(0.9)
                .foregroundStyle(tagColor)
                .padding(.horizontal, 5)
                .padding(.vertical, 2.5)
                .background(Capsule().fill(tagColor.opacity(0.14)))
                .padding(.top, 0.5)

            Text(text)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(textColor)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.top, 1)
        .accessibilityElement(children: .combine)
    }
}

/// Badge, field, feed and name. The island and Lock Screen share it; only the
/// badge and code sizes change with the presentation.
private struct SessionIdentity: View {
    let state: ATCLiveActivityAttributes.ContentState
    var badge: CGFloat = 30
    var identSize: CGFloat = 14
    var glyphSize: CGFloat = 14

    var body: some View {
        HStack(spacing: 9) {
            ZStack {
                Circle()
                    .fill(state.statusColor.opacity(0.14))
                    .frame(width: badge, height: badge)
                ATCGlyph(listening: state.listening, size: glyphSize)
            }

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    Text(state.airportIdent)
                        .font(.system(size: identSize, weight: .heavy, design: .monospaced))
                        .foregroundStyle(Palette.ink)
                    FeedPill(label: state.feedLabel)
                }
                Text(state.airportName)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(Palette.faint)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
        }
    }
}

private struct ExpandedTrailing: View {
    let state: ATCLiveActivityAttributes.ContentState

    var body: some View {
        VStack(alignment: .trailing, spacing: 3) {
            StatusLabel(state: state)
            SessionClock(state: state)
        }
    }
}

private func feedURL(_ state: ATCLiveActivityAttributes.ContentState) -> URL? {
    URL(string: "skyward://atc/\(state.airportIdent)")
}

struct ATCLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ATCLiveActivityAttributes.self) { context in
            LockScreenCard(context: context)
                .activityBackgroundTint(Palette.bg)
                .activitySystemActionForegroundColor(Palette.green)
                .widgetURL(feedURL(context.state))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    SessionIdentity(state: context.state)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    ExpandedTrailing(state: context.state)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    TranscriptLine(state: context.state)
                }
            } compactLeading: {
                ATCGlyph(listening: context.state.listening, size: 13)
            } compactTrailing: {
                HStack(spacing: 3) {
                    Circle()
                        .fill(context.state.statusColor)
                        .frame(width: 4, height: 4)
                    Text(context.state.airportIdent)
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(context.state.listening ? Palette.ink : Palette.muted)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                    Text(context.state.compactFeed)
                        .font(.system(size: 8, weight: .heavy, design: .monospaced))
                        .foregroundStyle(Palette.muted)
                        .lineLimit(1)
                }
                .accessibilityLabel("\(context.state.airportIdent) \(context.state.feedLabel)")
            } minimal: {
                ATCGlyph(listening: context.state.listening, size: 12)
            }
            .keylineTint(context.state.listening ? Palette.green : Palette.amber)
            .widgetURL(feedURL(context.state))
        }
    }
}

private struct LockScreenCard: View {
    let context: ActivityViewContext<ATCLiveActivityAttributes>

    private var state: ATCLiveActivityAttributes.ContentState { context.state }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            HStack(spacing: 10) {
                SessionIdentity(
                    state: state,
                    badge: 34,
                    identSize: 15,
                    glyphSize: 15
                )

                Spacer(minLength: 8)

                VStack(alignment: .trailing, spacing: 3) {
                    StatusLabel(state: state)
                    SessionClock(state: state)
                }
            }

            Rectangle()
                .fill(Palette.faint.opacity(0.22))
                .frame(height: 1)

            TranscriptLine(state: state)
        }
        .padding(16)
    }
}
