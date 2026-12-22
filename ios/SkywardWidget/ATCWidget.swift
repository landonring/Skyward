import SwiftUI
import WidgetKit

// MARK: - Snapshot

/// The feed the app is listening to, as published by ATCPlayer.
struct ATCWidgetSnapshot: Decodable {
    let ident: String
    let airportName: String?
    let feedLabel: String
    let listening: Bool?
    let startedAt: Double?
    let updatedAt: Double?

    var isListening: Bool { listening == true }

    var updatedDate: Date? {
        guard let updatedAt else { return nil }
        return Date(timeIntervalSince1970: updatedAt > 1_000_000_000_000 ? updatedAt / 1000 : updatedAt)
    }

    /// While a feed plays, the app keeps updatedAt fresh. If the process is
    /// force-quit that stops, and the widget must not keep claiming LIVE with
    /// a timer for audio that is no longer playing.
    var isFresh: Bool {
        guard let updatedDate else { return true }
        return Date().timeIntervalSince(updatedDate) < 7 * 60
    }

    var isLive: Bool { isListening && isFresh }

    var statusLabel: String {
        if isLive { return "LIVE" }
        return isListening ? "STALE" : "TUNING"
    }

    var startedDate: Date? {
        guard let startedAt else { return nil }
        return Date(timeIntervalSince1970: startedAt > 1_000_000_000_000 ? startedAt / 1000 : startedAt)
    }

    static func load() -> ATCWidgetSnapshot? {
        guard let defaults = UserDefaults(suiteName: "group.com.landonringeisen.skyward"),
              let json = defaults.string(forKey: "skyward.widget.atc"),
              let data = json.data(using: .utf8)
        else { return nil }
        return try? JSONDecoder().decode(ATCWidgetSnapshot.self, from: data)
    }

    static let sample = ATCWidgetSnapshot(
        ident: "KJFK",
        airportName: "New York — John F. Kennedy",
        feedLabel: "Tower",
        listening: true,
        startedAt: Date().addingTimeInterval(-142).timeIntervalSince1970,
        updatedAt: Date().timeIntervalSince1970
    )
}

// MARK: - Timeline

struct ATCWidgetEntry: TimelineEntry {
    let date: Date
    /// Only the gallery and the placeholder use this. A real render reads the
    /// shared snapshot itself, so an entry built minutes ago can never put a
    /// stopped feed back on the Home Screen.
    let preview: ATCWidgetSnapshot?
}

struct ATCWidgetProvider: TimelineProvider {
    func placeholder(in context: Context) -> ATCWidgetEntry {
        ATCWidgetEntry(date: Date(), preview: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (ATCWidgetEntry) -> Void) {
        completion(ATCWidgetEntry(date: Date(), preview: context.isPreview ? .sample : nil))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<ATCWidgetEntry>) -> Void) {
        // One entry a minute for the next five minutes. WidgetKit advances
        // these without spending a reload request, so a live feed's timer and
        // freshness keep moving even when the app's reloads are throttled — and
        // the Home Screen instance is the one that freezes when one is dropped.
        // The policy stays at five minutes, so the worst case is no staler than
        // the single-entry timeline this replaces.
        let now = Date()
        let entries = (0 ..< 5).map { minute in
            ATCWidgetEntry(date: now.addingTimeInterval(Double(minute) * 60), preview: nil)
        }
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(5 * 60))))
    }
}

// MARK: - Widget

struct ATCWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SkywardATC", provider: ATCWidgetProvider()) { entry in
            ATCWidgetView(entry: entry)
        }
        .configurationDisplayName("ATC audio")
        .description("The tower or ground feed you are listening to in Skyward.")
        .supportedFamilies([
            .systemSmall,
            .systemMedium,
            .accessoryCircular,
            .accessoryRectangular,
            .accessoryInline,
        ])
    }
}

struct ATCWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: ATCWidgetEntry

    private let green = Color(red: 0.239, green: 0.863, blue: 0.592)
    private let amber = Color(red: 0.965, green: 0.749, blue: 0.294)
    private let ink = Color(red: 0.933, green: 0.953, blue: 0.976)
    private let muted = Color(red: 0.576, green: 0.639, blue: 0.714)
    private let faint = Color(red: 0.369, green: 0.424, blue: 0.494)

    /// Read at render time: the app rewrites this snapshot through playback
    /// changes, and WidgetKit can render an entry minutes after it was built.
    private var snapshot: ATCWidgetSnapshot? {
        entry.preview ?? ATCWidgetSnapshot.load()
    }

    private var statusColor: Color {
        snapshot?.isLive == true ? green : amber
    }

    var body: some View {
        content
            .containerBackground(for: .widget) { background }
            .widgetURL(url)
    }

    private var url: URL? {
        if let ident = snapshot?.ident {
            return URL(string: "skyward://atc/\(ident)")
        }
        return URL(string: "skyward://airports")
    }

    @ViewBuilder
    private var content: some View {
        if let snapshot {
            switch family {
            case .systemMedium:
                medium(snapshot)
            case .accessoryCircular:
                circular(snapshot)
            case .accessoryRectangular:
                rectangular(snapshot)
            case .accessoryInline:
                inline(snapshot)
            default:
                small(snapshot)
            }
        } else {
            empty
        }
    }

    @ViewBuilder
    private var background: some View {
        switch family {
        case .accessoryCircular:
            AccessoryWidgetBackground()
        case .accessoryRectangular, .accessoryInline:
            Color.clear
        default:
            LinearGradient(
                colors: [Color(red: 0.027, green: 0.039, blue: 0.059),
                         Color(red: 0.051, green: 0.071, blue: 0.098)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
        }
    }

    // MARK: System families

    private func small(_ snapshot: ATCWidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text("ATC")
                    .font(.system(size: 8.5, weight: .heavy, design: .monospaced))
                    .tracking(1.2)
                    .foregroundStyle(green)
                Spacer(minLength: 0)
                statusPill(snapshot, size: 8)
            }

            Text(snapshot.ident)
                .font(.system(size: 24, weight: .heavy, design: .monospaced))
                .foregroundStyle(ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)

            Text(snapshot.feedLabel.uppercased())
                .font(.system(size: 9, weight: .heavy, design: .monospaced))
                .tracking(0.7)
                .foregroundStyle(muted)
                .lineLimit(1)

            Text(snapshot.airportName ?? snapshot.ident)
                .font(.system(size: 9.5, weight: .medium))
                .foregroundStyle(faint)
                .lineLimit(1)

            Spacer(minLength: 2)

            timer(snapshot, size: 13)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func medium(_ snapshot: ATCWidgetSnapshot) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 5) {
                    Text("ATC")
                        .font(.system(size: 8.5, weight: .heavy, design: .monospaced))
                        .tracking(1.2)
                        .foregroundStyle(green)
                    statusPill(snapshot, size: 8)
                }

                Text(snapshot.ident)
                    .font(.system(size: 28, weight: .heavy, design: .monospaced))
                    .foregroundStyle(ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)

                Text(snapshot.feedLabel.uppercased())
                    .font(.system(size: 9.5, weight: .heavy, design: .monospaced))
                    .tracking(0.7)
                    .foregroundStyle(muted)
                    .lineLimit(1)

                Text(snapshot.airportName ?? snapshot.ident)
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(faint)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)

            VStack(alignment: .trailing, spacing: 5) {
                ZStack {
                    Circle()
                        .fill(statusColor.opacity(0.14))
                        .frame(width: 44, height: 44)
                    Image(systemName: "waveform")
                        .font(.system(size: 20, weight: .semibold))
                        .foregroundStyle(statusColor)
                }
                timer(snapshot, size: 11)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
    }

    private func statusPill(_ snapshot: ATCWidgetSnapshot, size: CGFloat) -> some View {
        HStack(spacing: 3) {
            Circle()
                .fill(snapshot.isLive ? green : amber)
                .frame(width: 4, height: 4)
            Text(snapshot.statusLabel)
                .font(.system(size: size, weight: .heavy, design: .monospaced))
                .tracking(0.8)
                .foregroundStyle(snapshot.isLive ? green : amber)
        }
        .lineLimit(1)
    }

    @ViewBuilder
    private func timer(_ snapshot: ATCWidgetSnapshot, size: CGFloat) -> some View {
        if snapshot.isLive, let started = snapshot.startedDate {
            Text(started, style: .timer)
                .font(.system(size: size, weight: .semibold, design: .monospaced))
                .foregroundStyle(ink)
                .monospacedDigit()
                .lineLimit(1)
        } else {
            Text(snapshot.isListening ? "TAP TO RECONNECT" : "CONNECTING…")
                .font(.system(size: max(size - 4, 8), weight: .semibold, design: .monospaced))
                .foregroundStyle(amber)
                .lineLimit(1)
        }
    }

    // MARK: Accessory families

    private func rectangular(_ snapshot: ATCWidgetSnapshot) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "waveform")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(snapshot.isLive ? green : amber)
                .widgetAccentable()

            VStack(alignment: .leading, spacing: 0) {
                Text(snapshot.ident)
                    .font(.system(size: 12, weight: .heavy, design: .monospaced))
                    .lineLimit(1)
                Text(snapshot.feedLabel.uppercased())
                    .font(.system(size: 9, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }

            Spacer(minLength: 0)

            if snapshot.isLive, let started = snapshot.startedDate {
                Text(started, style: .timer)
                    .font(.system(size: 9, weight: .semibold, design: .monospaced))
                    .monospacedDigit()
            } else {
                Text(snapshot.statusLabel)
                    .font(.system(size: 8, weight: .heavy, design: .monospaced))
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func circular(_ snapshot: ATCWidgetSnapshot) -> some View {
        VStack(spacing: 0) {
            Image(systemName: "waveform")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(snapshot.isLive ? green : amber)
            Text(snapshot.ident)
                .font(.system(size: 9, weight: .heavy, design: .monospaced))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
    }

    private func inline(_ snapshot: ATCWidgetSnapshot) -> some View {
        Text("ATC \(snapshot.ident) \(snapshot.feedLabel) \(snapshot.statusLabel)")
    }

    // MARK: Empty

    @ViewBuilder
    private var empty: some View {
        switch family {
        case .accessoryCircular:
            Image(systemName: "waveform")
                .font(.system(size: 15, weight: .semibold))
        case .accessoryInline:
            Text("No ATC feed playing")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text("ATC")
                    .font(.system(size: 10, weight: .heavy, design: .monospaced))
                Text("No feed playing")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.secondary)
            }
        default:
            VStack(alignment: .leading, spacing: 4) {
                Text("ATC")
                    .font(.system(size: 8.5, weight: .heavy, design: .monospaced))
                    .tracking(1.2)
                    .foregroundStyle(green)
                Spacer(minLength: 0)
                Image(systemName: "waveform")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(faint)
                Text("No feed playing")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(ink)
                Text("Open Skyward and tune a tower or ground feed.")
                    .font(.system(size: 9.5, weight: .medium))
                    .foregroundStyle(faint)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}
