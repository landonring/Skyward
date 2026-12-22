import Foundation

/// One ACARS/VDL2 message downlinked by an aircraft.
///
/// The feed is a public volunteer receiver network: most airframes never
/// appear in it, so an empty list is the normal answer rather than a failure.
struct ACARSMessage: Identifiable, Equatable {
    let id: String
    let timestamp: Date?
    let label: String?
    let blockID: String?
    let tail: String?
    let flightNumber: String?
    let station: String?
    let sourceType: String?
    let text: String

    var labelMeaning: String {
        Self.meaning(for: label)
    }

    /// Whether the payload looks like readable language rather than raw
    /// encoded telemetry.
    var translatable: Bool {
        Self.looksLikeLanguage(text)
    }

    /// Common ACARS label codes -> what kind of message it is. Not exhaustive;
    /// unknown labels fall back to a generic description.
    static let labelMeanings: [String: String] = [
        "H1": "Free-text / general report",
        "SA": "Ground station log-on",
        "S1": "System log-on",
        "10": "Weather / wind request",
        "11": "Weather report",
        "80": "Position report",
        "B9": "Out/Off/On/In (OOOI) movement report",
        "B1": "Out report (pushback)",
        "B2": "Off report (takeoff)",
        "B3": "On report (landing)",
        "B4": "In report (at gate)",
        "5U": "Uplink message",
        "5Z": "Downlink message",
        "Q0": "Link test",
        "Q1": "Link established",
        "44": "Automated position/telemetry report",
        "A6": "Pre-departure clearance",
        "16": "ATIS / weather request",
        "RA": "Company request",
        "MA": "Media advisory / maintenance",
        "SQ": "Squitter / status",
    ]

    static func meaning(for label: String?) -> String {
        guard let label, !label.isEmpty else { return "ACARS report" }
        return labelMeanings[label.uppercased()] ?? "ACARS report"
    }

    /// Mirrors the web app's heuristic: enough letters to be prose, and either
    /// a space or short enough to be a phrase rather than a hex dump.
    static func looksLikeLanguage(_ text: String) -> Bool {
        guard text.count >= 6 else { return false }
        let letters = text.filter(\.isLetter).count
        guard Double(letters) / Double(text.count) > 0.35 else { return false }
        return text.contains(" ") || text.count < 40
    }

    init?(
        id: String,
        timestamp: Date?,
        label: String?,
        blockID: String?,
        tail: String?,
        flightNumber: String?,
        station: String?,
        sourceType: String?,
        text: String
    ) {
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !body.isEmpty else { return nil }
        self.id = id
        self.timestamp = timestamp
        self.label = Self.clean(label)
        self.blockID = Self.clean(blockID)
        self.tail = Self.clean(tail)
        self.flightNumber = Self.clean(flightNumber)
        self.station = Self.clean(station)
        self.sourceType = Self.clean(sourceType)
        self.text = body
    }

    /// Lenient decode of one feed row. Any field may be missing or null.
    init?(json: [String: Any]) {
        let airframe = json["airframe"] as? [String: Any] ?? [:]
        let flight = json["flight"] as? [String: Any] ?? [:]
        let station = json["station"] as? [String: Any] ?? [:]

        let rawID: String
        if let value = json["id"] as? String {
            rawID = value
        } else if let value = json["id"] as? Int {
            rawID = String(value)
        } else if let value = json["id"] as? NSNumber {
            rawID = value.stringValue
        } else {
            rawID = UUID().uuidString
        }

        self.init(
            id: rawID,
            timestamp: Self.date(json["timestamp"]),
            label: json["label"] as? String,
            blockID: Self.text(json["blockId"] ?? json["blockID"]),
            tail: Self.text(json["tail"]) ?? Self.text(airframe["tail"]),
            flightNumber: Self.text(json["flightNumber"]) ?? Self.text(flight["flight"]),
            station: Self.text(station["ident"]) ?? Self.text(json["station"]),
            sourceType: Self.text(json["sourceType"]),
            text: Self.text(json["text"]) ?? ""
        )
    }

    private static func clean(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (trimmed?.isEmpty ?? true) ? nil : trimmed
    }

    private static func text(_ any: Any?) -> String? {
        if let string = any as? String { return clean(string) }
        if let number = any as? NSNumber { return number.stringValue }
        return nil
    }

    private static func date(_ any: Any?) -> Date? {
        if let string = any as? String {
            let formatter = ISO8601DateFormatter()
            formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            if let date = formatter.date(from: string) { return date }
            formatter.formatOptions = [.withInternetDateTime]
            if let date = formatter.date(from: string) { return date }
            if let seconds = Double(string) { return Date(timeIntervalSince1970: seconds) }
            return nil
        }
        if let number = any as? NSNumber {
            let value = number.doubleValue
            return Date(timeIntervalSince1970: value > 100_000_000_000 ? value / 1000 : value)
        }
        return nil
    }
}

/// A fetch result that also says whether the feed answered at all, so the
/// panel can tell "nothing was heard" apart from "the service is down".
struct ACARSFeed {
    let messages: [ACARSMessage]
    let reachable: Bool
    let at: Date

    static let unavailable = ACARSFeed(messages: [], reachable: false, at: .init())
}

/// Looks up ACARS messages by Mode-S hex (the same `hex` the ADS-B feeds use).
actor ACARSClient {
    static let shared = ACARSClient()

    private struct Entry {
        let feed: ACARSFeed
    }

    private let ttl: TimeInterval = 45
    private var cache: [String: Entry] = [:]

    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 15
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration)
    }()

    /// Newest first, at most 25. Returns the previous result while the service
    /// is unreachable instead of blanking a panel the reader is looking at.
    func messages(for hex: String) async -> [ACARSMessage] {
        await feed(for: hex).messages
    }

    func feed(for hex: String) async -> ACARSFeed {
        let key = hex.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !key.isEmpty else {
            return ACARSFeed(messages: [], reachable: true, at: Date())
        }
        if let hit = cache[key], Date().timeIntervalSince(hit.feed.at) < ttl {
            return hit.feed
        }

        guard var components = URLComponents(string: "https://api.airframes.io/messages") else {
            return cache[key]?.feed ?? .unavailable
        }
        components.queryItems = [
            URLQueryItem(name: "icao", value: key),
            URLQueryItem(name: "limit", value: "25"),
        ]
        guard let url = components.url else {
            return cache[key]?.feed ?? .unavailable
        }

        var request = URLRequest(url: url)
        request.timeoutInterval = 10
        request.setValue("Skyward-iOS/1.0", forHTTPHeaderField: "User-Agent")
        request.setValue("application/json", forHTTPHeaderField: "Accept")

        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse,
                  (200..<300).contains(http.statusCode),
                  let rows = try JSONSerialization.jsonObject(with: data) as? [[String: Any]]
            else {
                return cache[key]?.feed ?? .unavailable
            }

            var messages = rows.compactMap(ACARSMessage.init(json:))
            messages.sort { lhs, rhs in
                (lhs.timestamp ?? .distantPast) > (rhs.timestamp ?? .distantPast)
            }
            let feed = ACARSFeed(
                messages: Array(messages.prefix(25)),
                reachable: true,
                at: Date()
            )
            cache[key] = Entry(feed: feed)
            return feed
        } catch {
            return cache[key]?.feed ?? .unavailable
        }
    }
}
