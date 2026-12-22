import Foundation

/// Worldwide state vectors from OpenSky.
///
/// The community ADS-B feeds answer one 250 NM circle at a time, so a view that
/// spans a continent or the whole globe would need hundreds of point queries.
/// OpenSky takes a bounding box (or the whole world) in a single request, which
/// is what makes a zoomed-out scope actually covered rather than sampled.
actor OpenSkyClient {
    static let shared = OpenSkyClient()

    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 45
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpAdditionalHeaders = [
            "User-Agent": "Skyward-iOS/1.0 (live ATC radar app)",
            "Accept": "application/json",
        ]
        return URLSession(configuration: configuration)
    }()

    /// Returns nil when the service refuses or fails, so the caller can fall
    /// back to the community feeds.
    func states(in region: WorldRegion) async -> [Aircraft]? {
        guard let url = Self.url(for: region) else { return nil }

        var request = URLRequest(url: url)
        request.timeoutInterval = 30
        guard let (data, response) = try? await session.data(for: request),
              let http = response as? HTTPURLResponse,
              (200 ..< 300).contains(http.statusCode),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let rows = root["states"] as? [[Any]]
        else { return nil }

        return rows.compactMap(Self.aircraft(from:))
    }

    static func url(for region: WorldRegion) -> URL? {
        var components = URLComponents(string: "https://opensky-network.org/api/states/all")
        let south = max(-85, region.latitude - region.latSpan / 2)
        let north = min(85, region.latitude + region.latSpan / 2)

        // A box that wraps the date line, or one that is essentially the whole
        // globe, is cheaper and simpler as an unbounded request.
        if region.lonSpan < 350, region.latSpan < 160 {
            let west = normalize(region.longitude - region.lonSpan / 2)
            let east = normalize(region.longitude + region.lonSpan / 2)
            if west < east {
                components?.queryItems = [
                    URLQueryItem(name: "lamin", value: String(format: "%.2f", south)),
                    URLQueryItem(name: "lomin", value: String(format: "%.2f", west)),
                    URLQueryItem(name: "lamax", value: String(format: "%.2f", north)),
                    URLQueryItem(name: "lomax", value: String(format: "%.2f", east)),
                ]
            }
        }
        return components?.url
    }

    /// OpenSky state vector: [icao24, callsign, country, time_position,
    /// last_contact, lon, lat, baro_altitude(m), on_ground, velocity(m/s),
    /// true_track, vertical_rate(m/s), sensors, geo_altitude, squawk, spi,
    /// position_source].
    private static func aircraft(from row: [Any]) -> Aircraft? {
        guard row.count >= 11,
              let hex = row[0] as? String,
              let longitude = row[5] as? Double,
              let latitude = row[6] as? Double
        else { return nil }

        let callsign = (row[1] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let onGround = (row[8] as? Bool) ?? false
        let altitudeMeters = row[7] as? Double
        let velocity = row[9] as? Double
        let track = row[10] as? Double
        let vertical = row.count > 11 ? row[11] as? Double : nil
        let squawk = row.count > 14 ? row[14] as? String : nil

        return Aircraft(
            hex: hex.lowercased(),
            callsign: callsign,
            altitude: onGround ? nil : altitudeMeters.map { Int(($0 * 3.28084).rounded()) },
            groundSpeed: velocity.map { Int(($0 * 1.94384).rounded()) },
            track: track,
            verticalRate: vertical.map { Int(($0 * 196.85).rounded()) },
            squawk: squawk,
            latitude: latitude,
            longitude: longitude,
            onGround: onGround
        )
    }

    private static func normalize(_ longitude: Double) -> Double {
        var value = longitude
        while value > 180 { value -= 360 }
        while value < -180 { value += 360 }
        return value
    }
}
