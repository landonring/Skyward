import CoreLocation
import Foundation

/// The part of the world the map is showing.
struct WorldRegion: Equatable {
    let latitude: Double
    let longitude: Double
    let latSpan: Double
    let lonSpan: Double

    /// A copy of the box grown by a fraction of its span. Sweeps record this so
    /// a small nudge inside the area they cover does not refetch.
    func expanded(by fraction: Double) -> WorldRegion {
        WorldRegion(
            latitude: latitude,
            longitude: longitude,
            latSpan: min(latSpan * (1 + fraction), 170),
            lonSpan: min(lonSpan * (1 + fraction), 360)
        )
    }

    /// True when this box already covers `other`. Longitude is compared with
    /// wrap-around, and a whole-globe box covers everything.
    func contains(_ other: WorldRegion) -> Bool {
        let latHalf = latSpan / 2
        let otherLatHalf = other.latSpan / 2
        guard latitude - latHalf <= other.latitude - otherLatHalf,
              latitude + latHalf >= other.latitude + otherLatHalf else { return false }

        if lonSpan >= 360 { return true }
        if other.lonSpan >= 360 { return false }

        var delta = other.longitude - longitude
        while delta > 180 { delta -= 360 }
        while delta < -180 { delta += 360 }
        return abs(delta) + other.lonSpan / 2 <= lonSpan / 2
    }
}

/// Worldwide traffic, sampled.
///
/// The community feeds answer one radius at a time (250 NM maximum), so a whole
/// world view is built from a grid of point queries. The grid is derived from
/// the map's visible region, so the cells follow the screen instead of sitting
/// in a fixed nine-cell block around the centre. Contacts are deduplicated by
/// hex, so an aircraft seen by two cells is drawn once.
actor WorldTrafficClient {
    static let shared = WorldTrafficClient()
    static let maxRadiusNM = 250

    private struct Source {
        let name: String
        let url: (Double, Double, Int) -> URL
    }

    private let sources: [Source] = [
        Source(name: "adsb.lol", url: { lat, lon, radius in
            URL(string: "https://api.adsb.lol/v2/point/\(String(format: "%.3f", lat))/\(String(format: "%.3f", lon))/\(radius)")!
        }),
        Source(name: "adsb.fi", url: { lat, lon, radius in
            URL(string: "https://opendata.adsb.fi/api/v2/lat/\(String(format: "%.3f", lat))/lon/\(String(format: "%.3f", lon))/dist/\(radius)")!
        }),
    ]

    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 14
        configuration.timeoutIntervalForResource = 22
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpAdditionalHeaders = [
            "User-Agent": "Skyward-iOS/1.0 (live ATC radar app)",
            "Accept": "application/json",
        ]
        return URLSession(configuration: configuration)
    }()

    struct Sample {
        let aircraft: [Aircraft]
        let cells: Int
        let failed: Int
        let source: String
    }

    /// Sample the visible region. Cell count is capped so a zoomed-out map does
    /// not turn into hundreds of requests against a free service; the cells are
    /// spaced evenly over what is actually on screen either way.
    func traffic(region: WorldRegion) async -> Sample {
        let points = Self.grid(for: region)

        var collected: [String: Aircraft] = [:]
        var failed = 0
        var sourceUsed = sources[0].name
        var completed = 0

        // One cell at a time with a short gap: simultaneous point queries are a
        // burst to a free community service, and throttled cells come back
        // empty. The whole sweep is cached by the caller for a minute.
        for (index, point) in points.enumerated() {
            if index > 0 {
                try? await Task.sleep(nanoseconds: 250_000_000)
            }
            guard let (_, aircraft, source) = await fetchCell(point) else {
                failed += 1
                continue
            }
            completed += 1
            sourceUsed = source
            for contact in aircraft {
                collected[contact.hex] = contact
            }
        }

        let list = collected.values.sorted { $0.label < $1.label }
        return Sample(aircraft: list, cells: completed, failed: failed, source: sourceUsed)
    }

    /// Evenly spaced cell centres covering the visible lat/lon box. A receiver
    /// reaches 250 NM, so cells are spaced 1.5× that apart to keep a small
    /// overlap between neighbours.
    static func grid(for region: WorldRegion) -> [CLLocationCoordinate2D] {
        let cellDegrees = 250.0 / 60 * 1.5
        let latHalf = max(min(region.latSpan, 160), 0.3) / 2
        let lonHalf = max(min(region.lonSpan, 360), 0.3) / 2

        var rows = max(1, Int((latHalf * 2 / cellDegrees).rounded(.up)))
        var cols = max(1, Int((lonHalf * 2 / cellDegrees).rounded(.up)))

        let cap = 25
        while rows * cols > cap {
            if rows >= cols, rows > 1 {
                rows -= 1
            } else if cols > 1 {
                cols -= 1
            } else {
                break
            }
        }

        var points: [CLLocationCoordinate2D] = []
        for row in 0..<rows {
            let latFraction = rows == 1 ? 0.5 : Double(row) / Double(rows - 1)
            let latitude = max(-84, min(84, region.latitude - latHalf + latFraction * latHalf * 2))
            for column in 0..<cols {
                let lonFraction = cols == 1 ? 0.5 : Double(column) / Double(cols - 1)
                let longitude = Self.wrap(region.longitude - lonHalf + lonFraction * lonHalf * 2)
                points.append(.init(latitude: latitude, longitude: longitude))
            }
        }
        return points
    }

    private func fetchCell(_ point: CLLocationCoordinate2D, radiusNM: Int = 250) async -> (Int, [Aircraft], String)? {
        for source in sources {
            var request = URLRequest(url: source.url(point.latitude, point.longitude, radiusNM))
            request.timeoutInterval = 14
            guard let (data, response) = try? await session.data(for: request) else { continue }
            guard let http = response as? HTTPURLResponse, (200 ..< 300).contains(http.statusCode) else { continue }
            guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
            let rows = (root["ac"] as? [[String: Any]]) ?? (root["aircraft"] as? [[String: Any]]) ?? []
            let contacts = rows.compactMap(Aircraft.init(json:))
            return (0, contacts, source.name)
        }
        return nil
    }

    private static func wrap(_ longitude: Double) -> Double {
        var value = longitude
        while value > 180 { value -= 360 }
        while value < -180 { value += 360 }
        return value
    }
}
