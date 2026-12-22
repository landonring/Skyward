import SwiftUI
import WidgetKit

// MARK: - Snapshot

/// The tracked flight as the app last wrote it. Missing data is an empty
/// widget, never a broken one.
struct FlightWidgetSnapshot: Decodable {
    let flightNumber: String
    let callsign: String?
    let airline: String?
    let origin: String?
    let originName: String?
    let destination: String?
    let destinationName: String?
    let altitudeFt: Int?
    let speedKt: Int?
    let heading: Double?
    let phase: String?
    let onGround: Bool?
    let progress: Int?
    let remainingNM: Double?
    let etaMinutes: Int?
    let updatedAt: Double?

    var route: String {
        "\(origin ?? "—") → \(destination ?? "—")"
    }

    var altitudeText: String {
        if onGround == true { return "GND" }
        guard let altitudeFt, altitudeFt > 0 else { return "—" }
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        return (formatter.string(from: NSNumber(value: altitudeFt)) ?? "\(altitudeFt)") + " ft"
    }

    var speedText: String {
        guard let speedKt else { return "—" }
        return "\(speedKt) kt"
    }

    var etaText: String? {
        guard let etaMinutes else { return nil }
        return "ETA \(etaMinutes)m"
    }

    var updatedDate: Date? {
        guard let updatedAt else { return nil }
        return Date(timeIntervalSince1970: updatedAt > 1_000_000_000_000 ? updatedAt / 1000 : updatedAt)
    }

    /// The app updates this snapshot every 20 seconds while it is running. Ten
    /// minutes without an update means the process is gone, so the widget says
    /// STALE instead of presenting an old position as live.
    var isFresh: Bool {
        guard let updatedDate else { return true }
        return Date().timeIntervalSince(updatedDate) < 10 * 60
    }

    var statusText: String {
        guard isFresh else { return "STALE" }
        if onGround == true { return "GND" }
        return (phase ?? "LIVE").uppercased()
    }

    static func load() -> FlightWidgetSnapshot? {
        guard let defaults = UserDefaults(suiteName: "group.com.landonringeisen.skyward"),
              let json = defaults.string(forKey: "skyward.widget.flight"),
              let data = json.data(using: .utf8)
        else { return nil }
        return try? JSONDecoder().decode(FlightWidgetSnapshot.self, from: data)
    }

    static let sample = FlightWidgetSnapshot(
        flightNumber: "AS123",
        callsign: "ASA123",
        airline: "Alaska Airlines",
        origin: "SFO",
        originName: "San Francisco",
        destination: "JFK",
        destinationName: "New York — John F. Kennedy",
        altitudeFt: 35000,
        speedKt: 452,
        heading: 78,
        phase: "LEVEL",
        onGround: false,
        progress: 62,
        remainingNM: 1010,
        etaMinutes: 138,
        updatedAt: Date().timeIntervalSince1970
    )
}

// MARK: - Timeline

struct FlightWidgetEntry: TimelineEntry {
    let date: Date
    /// Only the gallery and the placeholder use this. A real render reads the
    /// shared snapshot itself, so an entry built minutes ago can never put an
    /// old flight on the Home Screen.
    let preview: FlightWidgetSnapshot?
}

struct FlightWidgetProvider: TimelineProvider {
    func placeholder(in context: Context) -> FlightWidgetEntry {
        FlightWidgetEntry(date: Date(), preview: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (FlightWidgetEntry) -> Void) {
        completion(FlightWidgetEntry(date: Date(), preview: context.isPreview ? .sample : nil))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<FlightWidgetEntry>) -> Void) {
        // One entry a minute for the next five minutes. WidgetKit advances
        // these without spending a reload request, so the widget keeps reading
        // the current snapshot even while the app's reloads are throttled — the
        // Home Screen instance is the one that freezes when a reload is dropped.
        // The policy stays at five minutes, so the worst case is no staler than
        // the single-entry timeline this replaces.
        let now = Date()
        let entries = (0 ..< 5).map { minute in
            FlightWidgetEntry(date: now.addingTimeInterval(Double(minute) * 60), preview: nil)
        }
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(5 * 60))))
    }
}

// MARK: - Widget

struct FlightWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SkywardFlight", provider: FlightWidgetProvider()) { entry in
            FlightWidgetView(entry: entry)
        }
        .configurationDisplayName("My Flight")
        .description("The flight you are tracking in Skyward, with its route and progress.")
        .supportedFamilies([
            .systemSmall,
            .systemMedium,
            .accessoryCircular,
            .accessoryRectangular,
            .accessoryInline,
        ])
    }
}

struct FlightWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: FlightWidgetEntry

    private let cyan = Color(red: 0.361, green: 0.784, blue: 0.941)
    private let green = Color(red: 0.239, green: 0.863, blue: 0.592)
    private let amber = Color(red: 0.965, green: 0.749, blue: 0.294)
    private let ink = Color(red: 0.933, green: 0.953, blue: 0.976)
    private let muted = Color(red: 0.576, green: 0.639, blue: 0.714)
    private let faint = Color(red: 0.369, green: 0.424, blue: 0.494)

    var body: some View {
        content
            .containerBackground(for: .widget) { background }
            .widgetURL(URL(string: "skyward://flight"))
    }

    /// Read at render time: the app writes this snapshot every twenty seconds,
    /// and WidgetKit can render an entry minutes after it was built.
    private var flight: FlightWidgetSnapshot? {
        entry.preview ?? FlightWidgetSnapshot.load()
    }

    @ViewBuilder
    private var content: some View {
        if let flight {
            switch family {
            case .systemMedium:
                medium(flight)
            case .accessoryCircular:
                circular(flight)
            case .accessoryRectangular:
                rectangular(flight)
            case .accessoryInline:
                inline(flight)
            default:
                small(flight)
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

    private func small(_ flight: FlightWidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text("MY FLIGHT")
                    .font(.system(size: 8, weight: .heavy, design: .monospaced))
                    .tracking(1)
                    .foregroundStyle(green)
                Spacer(minLength: 0)
                status(flight, size: 8)
            }

            Text(flight.flightNumber)
                .font(.system(size: 21, weight: .heavy, design: .monospaced))
                .foregroundStyle(ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)

            Text(flight.route)
                .font(.system(size: 10, weight: .semibold, design: .monospaced))
                .foregroundStyle(muted)
                .lineLimit(1)

            Spacer(minLength: 2)

            progressBar(flight)

            HStack(spacing: 4) {
                Text(flight.altitudeText)
                    .font(.system(size: 8.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(muted)
                    .lineLimit(1)
                Spacer(minLength: 0)
                Text(flight.speedText)
                    .font(.system(size: 8.5, weight: .medium, design: .monospaced))
                    .foregroundStyle(muted)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func medium(_ flight: FlightWidgetSnapshot) -> some View {
        VStack(spacing: 6) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        Text("MY FLIGHT")
                            .font(.system(size: 8.5, weight: .heavy, design: .monospaced))
                            .tracking(1.1)
                            .foregroundStyle(green)
                        status(flight, size: 8)
                    }

                    Text(flight.flightNumber)
                        .font(.system(size: 25, weight: .heavy, design: .monospaced))
                        .foregroundStyle(ink)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)

                    Text(flight.airline ?? flight.callsign ?? "—")
                        .font(.system(size: 9.5, weight: .medium, design: .monospaced))
                        .foregroundStyle(muted)
                        .lineLimit(1)
                }

                Spacer(minLength: 0)

                Image(systemName: "airplane")
                    .font(.system(size: 30, weight: .semibold))
                    .foregroundStyle(cyan)
                    // SF Symbol points east; heading 0 is north.
                    .rotationEffect(.degrees((flight.heading ?? 90) - 90))
                    .padding(.top, 4)
                    .accessibilityHidden(true)
            }

            HStack(spacing: 6) {
                Text(flight.origin ?? "—")
                    .font(.system(size: 12, weight: .heavy, design: .monospaced))
                    .foregroundStyle(ink)
                Image(systemName: "arrow.right")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(faint)
                Text(flight.destination ?? "—")
                    .font(.system(size: 12, weight: .heavy, design: .monospaced))
                    .foregroundStyle(ink)
                Spacer(minLength: 0)
                if let progress = flight.progress {
                    Text("\(progress)%")
                        .font(.system(size: 9, weight: .semibold, design: .monospaced))
                        .foregroundStyle(muted)
                }
                if let remaining = flight.remainingNM {
                    Text("\(Int(remaining.rounded())) NM")
                        .font(.system(size: 9, weight: .medium, design: .monospaced))
                        .foregroundStyle(faint)
                }
            }

            progressBar(flight)

            HStack(spacing: 6) {
                Text(flight.altitudeText)
                Text("·")
                Text(flight.speedText)
                Spacer(minLength: 0)
                if let eta = flight.etaText {
                    Text(eta).foregroundStyle(cyan)
                }
            }
            .font(.system(size: 9, weight: .medium, design: .monospaced))
            .foregroundStyle(muted)
            .lineLimit(1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func status(_ flight: FlightWidgetSnapshot, size: CGFloat) -> some View {
        Text(flight.statusText)
            .font(.system(size: size, weight: .heavy, design: .monospaced))
            .tracking(0.8)
            .foregroundStyle(flight.isFresh && flight.onGround != true ? green : amber)
            .lineLimit(1)
    }

    private func progressBar(_ flight: FlightWidgetSnapshot) -> some View {
        GeometryReader { geometry in
            ZStack(alignment: .leading) {
                Capsule().fill(faint.opacity(0.25))
                Capsule()
                    .fill(cyan)
                    .frame(width: barWidth(flight, total: geometry.size.width))
            }
        }
        .frame(height: 4)
    }

    private func barWidth(_ flight: FlightWidgetSnapshot, total: CGFloat) -> CGFloat {
        guard total > 0, let progress = flight.progress else { return 0 }
        return max(total * CGFloat(min(max(progress, 0), 100)) / 100, 3)
    }

    // MARK: Accessory families

    private func rectangular(_ flight: FlightWidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 5) {
                Text(flight.flightNumber)
                    .font(.system(size: 12, weight: .heavy, design: .monospaced))
                    .widgetAccentable()
                Text(flight.route)
                    .font(.system(size: 9, weight: .semibold, design: .monospaced))
                    .foregroundStyle(.secondary)
            }
            HStack(spacing: 4) {
                Text(flight.altitudeText)
                Text("·")
                Text(flight.statusText)
                if let progress = flight.progress {
                    Text("·")
                    Text("\(progress)%")
                }
            }
            .font(.system(size: 9, weight: .medium, design: .monospaced))
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func circular(_ flight: FlightWidgetSnapshot) -> some View {
        Gauge(
            value: Double(min(max(flight.progress ?? 0, 0), 100)),
            in: 0 ... 100
        ) {
            Image(systemName: "airplane")
        } currentValueLabel: {
            Text(flight.flightNumber)
                .font(.system(size: 8.5, weight: .bold, design: .monospaced))
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .gaugeStyle(.accessoryCircularCapacity)
        .tint(cyan)
    }

    private func inline(_ flight: FlightWidgetSnapshot) -> some View {
        Text(
            flight.isFresh
                ? "\(flight.flightNumber) \(flight.route) \(flight.altitudeText)"
                : "\(flight.flightNumber) \(flight.route) stale"
        )
    }

    // MARK: Empty

    @ViewBuilder
    private var empty: some View {
        switch family {
        case .accessoryCircular:
            Image(systemName: "airplane")
                .font(.system(size: 17, weight: .semibold))
        case .accessoryInline:
            Text("No flight tracked")
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text("MY FLIGHT")
                    .font(.system(size: 10, weight: .heavy, design: .monospaced))
                Text("Track a flight in Skyward")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.secondary)
            }
        default:
            VStack(alignment: .leading, spacing: 4) {
                Text("MY FLIGHT")
                    .font(.system(size: 8.5, weight: .heavy, design: .monospaced))
                    .tracking(1.1)
                    .foregroundStyle(green)
                Spacer(minLength: 0)
                Image(systemName: "airplane")
                    .font(.system(size: 22, weight: .semibold))
                    .foregroundStyle(faint)
                Text("Track a flight")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(ink)
                Text("Open My Flight to follow a leg.")
                    .font(.system(size: 9.5, weight: .medium))
                    .foregroundStyle(faint)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}
