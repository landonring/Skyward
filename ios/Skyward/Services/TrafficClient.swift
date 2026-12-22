import Foundation

struct TrafficSnapshot {
    let aircraft: [Aircraft]
    let source: String
    let at: Date
}

enum TrafficError: LocalizedError {
    case unreachable
    case undecodable

    var errorDescription: String? {
        switch self {
        case .unreachable: return "Live traffic feed unreachable"
        case .undecodable: return "The feed returned an unexpected response"
        }
    }
}

/// Fetches a radius of live ADS-B contacts, trying the keyless community
/// networks in order (the same fallback chain the desktop backend uses).
actor TrafficClient {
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

    private var preferredSource = 0

    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 12
        configuration.timeoutIntervalForResource = 20
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpAdditionalHeaders = [
            "User-Agent": "Skyward-iOS/1.0 (live ATC radar app)",
            "Accept": "application/json",
        ]
        return URLSession(configuration: configuration)
    }()

    func traffic(around latitude: Double, longitude: Double, radiusNM: Int) async throws -> TrafficSnapshot {
        let radius = min(max(radiusNM, 5), 250)
        var lastError: Error = TrafficError.unreachable

        for offset in 0..<sources.count {
            let index = (preferredSource + offset) % sources.count
            let source = sources[index]
            do {
                var request = URLRequest(url: source.url(latitude, longitude, radius))
                request.timeoutInterval = 12
                let (data, response) = try await session.data(for: request)
                guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
                    lastError = TrafficError.unreachable
                    continue
                }
                let aircraft = try Self.decode(data)
                preferredSource = index
                return TrafficSnapshot(aircraft: aircraft, source: source.name, at: Date())
            } catch {
                lastError = error
            }
        }

        throw lastError
    }

    private static func decode(_ data: Data) throws -> [Aircraft] {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw TrafficError.undecodable
        }
        let rows = (root["ac"] as? [[String: Any]]) ?? (root["aircraft"] as? [[String: Any]]) ?? []
        return rows.compactMap(Aircraft.init(json:))
    }
}
