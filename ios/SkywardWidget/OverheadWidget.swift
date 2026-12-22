import SwiftUI
import WidgetKit

// MARK: - Snapshot

/// One aircraft from the scope, as the app wrote it.
struct OverheadContact: Codable, Identifiable {
    let callsign: String
    let altitudeFt: Int?
    let speedKt: Int?
    let distanceNM: Double?
    let phase: String?
    let onGround: Bool?
    let kind: String?
    let hex: String?

    var id: String { hex ?? callsign }

    var altitudeText: String {
        if onGround == true { return "GND" }
        guard let altitudeFt, altitudeFt > 0 else { return "—" }
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        return (formatter.string(from: NSNumber(value: altitudeFt)) ?? "\(altitudeFt)") + " ft"
    }

    var distanceText: String {
        guard let distanceNM else { return "—" }
        return distanceNM < 10
            ? String(format: "%.1f NM", distanceNM)
            : String(format: "%.0f NM", distanceNM)
    }
}

struct OverheadSnapshot {
    let contacts: [OverheadContact]
    let homeIdent: String?
    let updatedAt: Date?
    /// Where the widget measures "overhead" from, so it can fetch fresh
    /// contacts itself instead of only replaying what the app last wrote.
    let referenceLatitude: Double?
    let referenceLongitude: Double?

    init(
        contacts: [OverheadContact],
        homeIdent: String?,
        updatedAt: Date?,
        referenceLatitude: Double? = nil,
        referenceLongitude: Double? = nil
    ) {
        self.contacts = contacts
        self.homeIdent = homeIdent
        self.updatedAt = updatedAt
        self.referenceLatitude = referenceLatitude
        self.referenceLongitude = referenceLongitude
    }

    static let empty = OverheadSnapshot(contacts: [], homeIdent: nil, updatedAt: nil)

    static let sample = OverheadSnapshot(
        contacts: [
            OverheadContact(callsign: "ASA123", altitudeFt: 12000, speedKt: 310, distanceNM: 4.2,
                            phase: "CLIMBING", onGround: false, kind: "AIRLINER", hex: "a1b2c3"),
            OverheadContact(callsign: "FDX908", altitudeFt: 34000, speedKt: 452, distanceNM: 11.6,
                            phase: "LEVEL", onGround: false, kind: "CARGO", hex: "a4b5c6"),
            OverheadContact(callsign: "N512TA", altitudeFt: 2400, speedKt: 96, distanceNM: 2.1,
                            phase: "DESCENDING", onGround: false, kind: "GA / PRIVATE", hex: "a7b8c9"),
            OverheadContact(callsign: "UAL755", altitudeFt: 0, speedKt: 14, distanceNM: 0.8,
                            phase: "TAXIING", onGround: true, kind: "AIRLINER", hex: "a9b0c1"),
        ],
        homeIdent: "KSFO",
        updatedAt: Date()
    )

    var updatedText: String {
        guard let updatedAt else { return "not synced" }
        let seconds = Int(Date().timeIntervalSince(updatedAt))
        if seconds < 90 { return "updated \(max(seconds, 0))s ago" }
        let minutes = seconds / 60
        if minutes < 90 { return "updated \(minutes)m ago" }
        return "updated \(minutes / 60)h ago"
    }

    /// Reads whatever the app last wrote. Missing or malformed data is an empty
    /// sky, never a broken widget.
    static func load() -> OverheadSnapshot {
        guard let defaults = UserDefaults(suiteName: "group.com.landonringeisen.skyward"),
              let json = defaults.string(forKey: "skyward.widget.traffic"),
              let data = json.data(using: .utf8)
        else { return .empty }

        struct Payload: Decodable {
            let contacts: [OverheadContact]?
            let homeIdent: String?
            let updatedAt: Double?
            let referenceLat: Double?
            let referenceLon: Double?
        }
        guard let payload = try? JSONDecoder().decode(Payload.self, from: data) else {
            return .empty
        }
        let when = payload.updatedAt.map { Date(timeIntervalSince1970: $0 > 1_000_000_000_000 ? $0 / 1000 : $0) }
        return OverheadSnapshot(
            contacts: payload.contacts ?? [],
            homeIdent: payload.homeIdent,
            updatedAt: when,
            referenceLatitude: payload.referenceLat,
            referenceLongitude: payload.referenceLon
        )
    }

    /// True when neither the app nor an earlier widget fetch has written for a
    /// while — the only case where the widget has to ask the feed itself.
    func isOlderThan(_ seconds: TimeInterval) -> Bool {
        guard let updatedAt else { return true }
        return Date().timeIntervalSince(updatedAt) > seconds
    }

    /// Writes the widget's own fetch back to the shared group. Every entry reads
    /// the group at render time, so this is what they and the next timeline
    /// show; the app overwrites it on its next sweep with the same shape.
    func store() {
        guard let defaults = UserDefaults(suiteName: "group.com.landonringeisen.skyward"),
              let contactsData = try? JSONEncoder().encode(contacts),
              let contactsJSON = try? JSONSerialization.jsonObject(with: contactsData)
        else { return }

        let when = (updatedAt ?? Date()).timeIntervalSince1970
        var payload: [String: Any] = [
            "updatedAt": when,
            "contacts": contactsJSON,
        ]
        if let homeIdent { payload["homeIdent"] = homeIdent }
        if let referenceLatitude { payload["referenceLat"] = referenceLatitude }
        if let referenceLongitude { payload["referenceLon"] = referenceLongitude }

        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else { return }

        defaults.set(json, forKey: "skyward.widget.traffic")
        defaults.set(when, forKey: "skyward.widget.updated")
    }
}

// MARK: - Live feed

/// The widget's own traffic source. The app publishes where to look; this reads
/// the same keyless community feed the app uses so a Home Screen glance does
/// not depend on the app having swept recently.
enum OverheadFeed {
    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        // A widget extension is killed when its timeline takes too long, so the
        // feed gets a short leash: a slow answer is worth less than a widget
        // that keeps rendering.
        configuration.timeoutIntervalForRequest = 5
        configuration.timeoutIntervalForResource = 6
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpAdditionalHeaders = [
            "User-Agent": "Skyward-iOS/1.0 (live ATC radar app)",
            "Accept": "application/json",
        ]
        return URLSession(configuration: configuration)
    }()

    static func snapshot(around latitude: Double, longitude: Double, fallback: OverheadSnapshot) async -> OverheadSnapshot {
        let urlString = String(
            format: "https://api.adsb.lol/v2/point/%.3f/%.3f/40",
            latitude, longitude
        )
        guard let url = URL(string: urlString) else { return fallback }

        var request = URLRequest(url: url)
        request.timeoutInterval = 5

        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse,
              (200 ..< 300).contains(http.statusCode),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = root["ac"] as? [[String: Any]]
        else { return fallback }

        let contacts: [OverheadContact] = rows.compactMap { row in
            guard let planeLat = number(row["lat"]), let planeLon = number(row["lon"]) else { return nil }
            let hex = (row["hex"] as? String)?.lowercased()
            let flight = (row["flight"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let callsign = flight.isEmpty ? (hex ?? "—").uppercased() : flight.uppercased()
            let onGround = (row["alt_baro"] as? String)?.lowercased() == "ground"
            let vertical = number(row["baro_rate"]) ?? number(row["geom_rate"]) ?? 0
            let phase: String
            if onGround {
                phase = "GROUND"
            } else if vertical > 200 {
                phase = "CLIMBING"
            } else if vertical < -200 {
                phase = "DESCENDING"
            } else {
                phase = "LEVEL"
            }
            let distance = distanceNM(
                fromLat: latitude, fromLon: longitude,
                toLat: planeLat, toLon: planeLon
            )
            return OverheadContact(
                callsign: callsign,
                altitudeFt: number(row["alt_baro"]).map { Int($0.rounded()) },
                speedKt: number(row["gs"]).map { Int($0.rounded()) },
                distanceNM: (distance * 10).rounded() / 10,
                phase: phase,
                onGround: onGround,
                kind: row["t"] as? String,
                hex: hex
            )
        }
        .sorted { ($0.distanceNM ?? .greatestFiniteMagnitude) < ($1.distanceNM ?? .greatestFiniteMagnitude) }

        // An empty answer is not worth replacing the last known list with.
        guard !contacts.isEmpty else { return fallback }

        return OverheadSnapshot(
            contacts: Array(contacts.prefix(10)),
            homeIdent: fallback.homeIdent,
            updatedAt: Date(),
            referenceLatitude: latitude,
            referenceLongitude: longitude
        )
    }

    private static func number(_ value: Any?) -> Double? {
        if let double = value as? Double { return double }
        if let int = value as? Int { return Double(int) }
        if let number = value as? NSNumber { return number.doubleValue }
        if let string = value as? String { return Double(string) }
        return nil
    }

    private static func distanceNM(
        fromLat: Double, fromLon: Double,
        toLat: Double, toLon: Double
    ) -> Double {
        let radiusNM = 3440.065
        let lat1 = fromLat * .pi / 180
        let lat2 = toLat * .pi / 180
        let dLat = (toLat - fromLat) * .pi / 180
        let dLon = (toLon - fromLon) * .pi / 180
        let a = sin(dLat / 2) * sin(dLat / 2)
            + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return radiusNM * 2 * atan2(sqrt(a), sqrt(1 - a))
    }
}

// MARK: - Timeline

struct OverheadEntry: TimelineEntry {
    let date: Date
    /// Only the gallery and the placeholder use this. A real render reads the
    /// shared group itself, so an entry built minutes ago can never put an old
    /// list of traffic on the Home Screen.
    let preview: OverheadSnapshot?
}

struct OverheadProvider: TimelineProvider {
    /// The app publishes every few seconds while it is open, so a recent
    /// snapshot needs no fetch at all; only a cold widget asks the feed, and it
    /// does so inside the timeline window WidgetKit actually allows.
    private static let fetchAfter: TimeInterval = 3 * 60
    private static let refreshAfter: TimeInterval = 5 * 60

    func placeholder(in context: Context) -> OverheadEntry {
        OverheadEntry(date: Date(), preview: .sample)
    }

    func getSnapshot(in context: Context, completion: @escaping (OverheadEntry) -> Void) {
        completion(OverheadEntry(date: Date(), preview: context.isPreview ? .sample : nil))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<OverheadEntry>) -> Void) {
        let stored = OverheadSnapshot.load()
        let now = Date()

        // One entry a minute for the next five minutes: WidgetKit advances these
        // without spending a reload request, so a Home Screen instance keeps
        // reading the shared group even while the app's reloads are throttled.
        // The policy stays at five minutes, so the worst case is no staler than
        // the single-entry timeline this replaces.
        func finish() {
            let entries = (0 ..< 5).map { minute in
                OverheadEntry(date: now.addingTimeInterval(Double(minute) * 60), preview: nil)
            }
            completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(Self.refreshAfter))))
        }

        guard let latitude = stored.referenceLatitude,
              let longitude = stored.referenceLongitude,
              stored.isOlderThan(Self.fetchAfter)
        else {
            finish()
            return
        }

        Task {
            let fresh = await OverheadFeed.snapshot(around: latitude, longitude: longitude, fallback: stored)
            // The app writes this key every five seconds. If it published while
            // the fetch was in flight its snapshot is newer than this answer, so
            // leave the app's copy alone.
            if OverheadSnapshot.load().updatedAt == stored.updatedAt {
                fresh.store()
            }
            finish()
        }
    }
}

// MARK: - Widget

struct OverheadWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "SkywardOverhead", provider: OverheadProvider()) { entry in
            OverheadWidgetView(entry: entry)
                .containerBackground(for: .widget) {
                    LinearGradient(
                        colors: [Color(red: 0.027, green: 0.039, blue: 0.059),
                                 Color(red: 0.051, green: 0.071, blue: 0.098)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                }
        }
        .configurationDisplayName("Traffic overhead")
        .description("The closest aircraft on your Skyward scope, straight from the app.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

struct OverheadWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: OverheadEntry

    /// Read at render time: the app rewrites this snapshot every five seconds,
    /// and WidgetKit can render an entry minutes after it was built.
    private var snapshot: OverheadSnapshot { entry.preview ?? .load() }

    private let green = Color(red: 0.239, green: 0.863, blue: 0.592)
    private let ink = Color(red: 0.933, green: 0.953, blue: 0.976)
    private let muted = Color(red: 0.576, green: 0.639, blue: 0.714)
    private let faint = Color(red: 0.369, green: 0.424, blue: 0.494)

    private var limit: Int {
        switch family {
        case .systemLarge: return 8
        case .systemMedium: return 4
        default: return 2
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: family == .systemSmall ? 4 : 6) {
            header
            if snapshot.contacts.isEmpty {
                empty
            } else {
                VStack(spacing: family == .systemSmall ? 3 : 5) {
                    ForEach(snapshot.contacts.prefix(limit)) { contact in
                        row(contact)
                    }
                }
                Spacer(minLength: 0)
            }
            // The age is the honesty line: it shows a glance is current, and
            // tells a frozen Home Screen instance apart from a stale feed.
            Text(snapshot.updatedText.uppercased())
                .font(.system(size: 8, weight: .medium, design: .monospaced))
                .foregroundStyle(faint)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text("OVERHEAD")
                .font(.system(size: 9, weight: .bold, design: .monospaced))
                .tracking(1.2)
                .foregroundStyle(green)
            if let home = snapshot.homeIdent {
                Text(home)
                    .font(.system(size: 8, weight: .semibold, design: .monospaced))
                    .foregroundStyle(faint)
            }
            Spacer(minLength: 0)
            Text("\(snapshot.contacts.count)")
                .font(.system(size: 13, weight: .semibold, design: .monospaced))
                .foregroundStyle(ink)
        }
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("No traffic overhead")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(ink)
            Text("Open Skyward to sync the scope.")
                .font(.system(size: 10))
                .foregroundStyle(faint)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private func row(_ contact: OverheadContact) -> some View {
        HStack(spacing: 6) {
            Text(contact.callsign)
                .font(.system(size: family == .systemSmall ? 11 : 12, weight: .semibold, design: .monospaced))
                .foregroundStyle(ink)
                .lineLimit(1)
                .frame(width: family == .systemSmall ? 54 : 68, alignment: .leading)

            Text(contact.altitudeText)
                .font(.system(size: family == .systemSmall ? 9 : 10, weight: .medium, design: .monospaced))
                .foregroundStyle(contact.onGround == true ? Color(red: 0.961, green: 0.753, blue: 0.29) : muted)
                .lineLimit(1)

            Spacer(minLength: 0)

            Text(contact.distanceText)
                .font(.system(size: family == .systemSmall ? 9 : 10, weight: .semibold, design: .monospaced))
                .foregroundStyle(green)
                .lineLimit(1)
        }
    }
}
