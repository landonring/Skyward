import CoreLocation
import Foundation

// MARK: - Models

/// One listenable LiveATC mount, e.g. `kjfk_twr` / "Tower".
struct ATCFeed: Identifiable, Equatable, Hashable {
    let id: String
    let label: String
}

/// A field that has at least one catalogued ATC feed.
struct ATCAirport: Identifiable, Equatable {
    let ident: String
    let name: String
    let latitude: Double
    let longitude: Double
    let feeds: [ATCFeed]

    var id: String { ident }

    var coordinate: CLLocationCoordinate2D {
        .init(latitude: latitude, longitude: longitude)
    }

    /// Great-circle distance in nautical miles (haversine, no MapKit needed).
    func distanceNM(to point: CLLocationCoordinate2D) -> Double {
        let radiusNM = 3440.065
        let lat1 = latitude * .pi / 180
        let lat2 = point.latitude * .pi / 180
        let dLat = (point.latitude - latitude) * .pi / 180
        let dLon = (point.longitude - longitude) * .pi / 180
        let a = sin(dLat / 2) * sin(dLat / 2)
            + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return radiusNM * 2 * atan2(sqrt(a), sqrt(max(0, 1 - a)))
    }
}

// MARK: - Catalog

/// The LiveATC feed list that ships with the app (copied from the desktop
/// app's `frontend/data/feeds.json`). Decoded once; every lookup is in memory.
final class ATCFeedCatalog {
    static let shared = ATCFeedCatalog()

    /// Only fields that actually carry at least one feed.
    private(set) var airports: [ATCAirport] = []

    private var byIdent: [String: ATCAirport] = [:]

    private init() {
        load()
    }

    private func load() {
        guard let url = Bundle.main.url(forResource: "atc-feeds", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let rows = try? JSONDecoder().decode([Row].self, from: data)
        else { return }

        var parsed: [ATCAirport] = []
        parsed.reserveCapacity(rows.count)
        for row in rows {
            let ident = row.icao.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
            guard !ident.isEmpty else { continue }
            let feeds = row.feeds.compactMap { feed -> ATCFeed? in
                let id = feed.id.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !id.isEmpty else { return nil }
                let label = (feed.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                return ATCFeed(id: id, label: label.isEmpty ? "Feed" : label)
            }
            guard !feeds.isEmpty else { continue }
            parsed.append(
                ATCAirport(
                    ident: ident,
                    name: row.name ?? ident,
                    latitude: row.lat ?? 0,
                    longitude: row.lon ?? 0,
                    feeds: feeds
                )
            )
        }

        parsed.sort { $0.ident < $1.ident }
        airports = parsed
        byIdent = Dictionary(parsed.map { ($0.ident, $0) }, uniquingKeysWith: { first, _ in first })
    }

    /// Feeds for a field. Case-insensitive ICAO, and tolerant of an IATA code
    /// being passed in when the app only knows that (a few carriers' hubs).
    func feeds(for ident: String) -> [ATCFeed] {
        airport(for: ident)?.feeds ?? []
    }

    func airport(for ident: String) -> ATCAirport? {
        let key = ident.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !key.isEmpty else { return nil }
        if let hit = byIdent[key] { return hit }
        // Some fields are only catalogued by their ICAO code; try the common
        // IATA→ICAO pairing for US fields (K + code) as a best effort.
        if key.count == 3, let hit = byIdent["K" + key] { return hit }
        return nil
    }

    /// Closest catalogued field to a position, with no distance cap: a
    /// listener 300 NM from a feed may still want it when nothing else exists.
    func nearest(latitude: Double, longitude: Double) -> ATCAirport? {
        let point = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
        return airports
            .map { ($0, $0.distanceNM(to: point)) }
            .min { $0.1 < $1.1 }?
            .0
    }

    // MARK: Decoding

    private struct Row: Decodable {
        let icao: String
        let name: String?
        let lat: Double?
        let lon: Double?
        let feeds: [FeedRow]
    }

    private struct FeedRow: Decodable {
        let id: String
        let label: String?
    }
}
