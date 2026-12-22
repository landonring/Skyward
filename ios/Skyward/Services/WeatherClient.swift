import Foundation

struct AirportWeather {
    let metar: Metar?
    let taf: String?
}

/// Keyless METAR/TAF from aviationweather.gov — the same public source the
/// desktop dashboard uses. No key, no account, nothing stored.
struct WeatherClient {
    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 12
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration)
    }()

    func weather(for ident: String) async -> AirportWeather {
        async let metar = metar(for: ident)
        async let taf = taf(for: ident)
        return await AirportWeather(metar: metar, taf: taf)
    }

    func metar(for ident: String) async -> Metar? {
        guard let url = URL(string: "https://aviationweather.gov/api/data/metar?ids=\(ident)&format=json&hours=2") else {
            return nil
        }
        guard let (data, _) = try? await session.data(from: url),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]],
              let row = rows.first
        else { return nil }

        return Metar(
            station: (row["icaoId"] as? String) ?? ident,
            raw: (row["rawOb"] as? String) ?? "",
            observed: Self.date(row["obsTime"]),
            temperature: Self.number(row["temp"]),
            dewpoint: Self.number(row["dewp"]),
            windDirection: Self.number(row["wdir"]).map { Int($0) },
            windSpeed: Self.number(row["wspd"]).map { Int($0) },
            gust: Self.number(row["wgst"]).map { Int($0) },
            visibility: Self.text(row["visib"]),
            altimeter: Self.number(row["altim"]),
            category: (row["fltCat"] as? String)
        )
    }

    func taf(for ident: String) async -> String? {
        guard let url = URL(string: "https://aviationweather.gov/api/data/taf?ids=\(ident)&format=json") else {
            return nil
        }
        guard let (data, _) = try? await session.data(from: url),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]],
              let raw = rows.first?["rawTAF"] as? String,
              !raw.isEmpty
        else { return nil }
        return raw
    }

    private static func date(_ any: Any?) -> Date? {
        guard let seconds = number(any) else { return nil }
        return Date(timeIntervalSince1970: seconds)
    }

    private static func text(_ any: Any?) -> String? {
        if let text = any as? String { return text }
        if let number = number(any) { return number.formatted() }
        return nil
    }

    private static func number(_ any: Any?) -> Double? {
        if let double = any as? Double { return double }
        if let int = any as? Int { return Double(int) }
        if let number = any as? NSNumber { return number.doubleValue }
        if let text = any as? String, let double = Double(text) { return double }
        return nil
    }
}
