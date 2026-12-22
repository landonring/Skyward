import CoreLocation
import Foundation

/// The bundled OurAirports dataset (large + medium fields and every small field
/// with an IATA code or scheduled service). Loaded once, searched in memory.
final class AirportStore {
    static let shared = AirportStore()

    private(set) var all: [Airport] = []
    private var byIdent: [String: Airport] = [:]
    private var searchBlobs: [(airport: Airport, blob: String)] = []

    private init() {
        load()
    }

    private func load() {
        guard let url = Bundle.main.url(forResource: "airports", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let list = try? JSONDecoder().decode([Airport].self, from: data)
        else { return }

        all = list
        byIdent = Dictionary(list.map { ($0.ident.uppercased(), $0) }, uniquingKeysWith: { first, _ in first })
        searchBlobs = list.map { airport in
            (airport, "\(airport.ident) \(airport.iata) \(airport.name) \(airport.city)".lowercased())
        }
    }

    func airport(_ ident: String) -> Airport? {
        byIdent[ident.uppercased()]
    }

    /// Ranked prefix/substring search: exact code first, then code prefix, then
    /// name and city matches, larger airports ahead of smaller ones.
    func search(_ query: String, near point: CLLocationCoordinate2D?, limit: Int = 40) -> [Airport] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard needle.count >= 1 else { return [] }

        var matches: [(score: Int, airport: Airport)] = []

        for entry in searchBlobs where entry.blob.contains(needle) {
            let airport = entry.airport
            let ident = airport.ident.lowercased()
            let iata = airport.iata.lowercased()
            let name = airport.name.lowercased()

            let score: Int
            if ident == needle || iata == needle {
                score = 0
            } else if ident.hasPrefix(needle) {
                score = 1
            } else if iata.hasPrefix(needle) {
                score = 2
            } else if name.hasPrefix(needle) {
                score = 3
            } else {
                score = 4
            }
            matches.append((score, airport))
        }

        matches.sort { lhs, rhs in
            if lhs.score != rhs.score { return lhs.score < rhs.score }
            if lhs.airport.size != rhs.airport.size { return lhs.airport.size < rhs.airport.size }
            if let point {
                return lhs.airport.distance(from: point) < rhs.airport.distance(from: point)
            }
            return lhs.airport.ident < rhs.airport.ident
        }

        return matches.prefix(limit).map(\.airport)
    }

    /// Closest fields to a point, biggest first inside a generous radius.
    func nearby(_ point: CLLocationCoordinate2D, limit: Int = 10, maxMeters: Double = 160_000) -> [Airport] {
        all
            .map { ($0, $0.distance(from: point)) }
            .filter { $0.1 <= maxMeters }
            .sorted { lhs, rhs in
                // Favour real airports: a large field 40 km away beats a strip next door.
                let lhsScore = lhs.1 + Double(lhs.0.size - 1) * 25_000
                let rhsScore = rhs.1 + Double(rhs.0.size - 1) * 25_000
                return lhsScore < rhsScore
            }
            .prefix(limit)
            .map(\.0)
    }
}
