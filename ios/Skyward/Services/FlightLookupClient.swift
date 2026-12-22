import CoreLocation
import Foundation

// MARK: - Route

struct RouteAirport: Equatable, Identifiable {
    let ident: String
    let iata: String
    let name: String
    let city: String
    let country: String
    let latitude: Double?
    let longitude: Double?

    var id: String { ident }

    var code: String { iata.isEmpty ? ident : iata }

    var coordinate: CLLocationCoordinate2D? {
        guard let latitude, let longitude else { return nil }
        return .init(latitude: latitude, longitude: longitude)
    }

    var subtitle: String {
        [city, country].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

struct FlightRoute: Equatable {
    let flightNumber: String
    let callsign: String
    let airline: String
    let origin: RouteAirport?
    let destination: RouteAirport?
}

/// One flight being tracked: the directory route plus the live position.
struct TrackedFlight: Equatable {
    let flightNumber: String
    let callsign: String
    let registration: String?
    let typeCode: String?
    let airline: String
    let route: FlightRoute?
    let latitude: Double
    let longitude: Double
    let altitudeFt: Int?
    let speedKt: Int?
    let heading: Double?
    let verticalFPM: Int?
    let onGround: Bool
    let squawk: String?
    let phase: String
    let progressPercent: Int?
    let remainingNM: Double?
    let etaMinutes: Int?
    let source: String
    let updatedAt: Date

    var coordinate: CLLocationCoordinate2D { .init(latitude: latitude, longitude: longitude) }

    var origin: RouteAirport? { route?.origin }
    var destination: RouteAirport? { route?.destination }

    var routeText: String {
        let origin = route?.origin?.code ?? "—"
        let destination = route?.destination?.code ?? "—"
        return "\(origin) → \(destination)"
    }

    func distanceNM(from point: CLLocationCoordinate2D) -> Double {
        CLLocation(latitude: latitude, longitude: longitude).distance(from: CLLocation(latitude: point.latitude, longitude: point.longitude)) / 1852
    }
}

enum FlightError: LocalizedError {
    case invalid
    case notFound
    case noLiveContact

    var errorDescription: String? {
        switch self {
        case .invalid: return "Enter a flight number like AS123 or ASA123."
        case .notFound: return "That flight number could not be resolved."
        case .noLiveContact: return "No live ADS-B contact for this flight right now."
        }
    }
}

// MARK: - Client

/// Resolve a passenger flight number to a live aircraft.
///
/// A passenger types `AS123`; the aircraft broadcasts `ASA123`. adsbdb's free
/// route directory accepts both and returns the callsign and rotation; the live
/// position comes from the same community ADS-B networks the scope uses.
actor FlightLookupClient {
    private let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForRequest = 10
        configuration.timeoutIntervalForResource = 16
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpAdditionalHeaders = [
            "User-Agent": "Skyward-iOS/1.0 (live ATC radar app)",
            "Accept": "application/json",
        ]
        return URLSession(configuration: configuration)
    }()

    private var routeCache: [String: (Date, FlightRoute?)] = [:]
    private static let routeTTL: TimeInterval = 6 * 3600

    func track(_ number: String) async throws -> TrackedFlight {
        let key = Self.normalize(number)
        guard key.count >= 2, key.count <= 8, key.allSatisfy({ $0.isLetter || $0.isNumber }) else {
            throw FlightError.invalid
        }

        let route = await self.route(for: key)
        let candidates = Self.candidates(key, route)
        guard let contact = await self.live(candidates: candidates) else {
            throw route == nil ? FlightError.notFound : FlightError.noLiveContact
        }
        let live = contact.aircraft

        var resolvedRoute = route
        if resolvedRoute == nil {
            resolvedRoute = await self.route(for: live.callsign)
        }
        let phase = Self.phase(live, origin: resolvedRoute?.origin, destination: resolvedRoute?.destination)
        let progress = Self.progress(live, route: resolvedRoute)
        let remaining = resolvedRoute?.destination?.coordinate.map { Self.distanceNM(live.coordinate, $0) }
        let eta = remaining.flatMap { nm -> Int? in
            guard let speed = live.groundSpeed, speed > 40, nm > 1 else { return nil }
            return max(0, Int((nm / Double(speed) * 60).rounded()))
        }

        return TrackedFlight(
            flightNumber: key,
            callsign: live.callsign.isEmpty ? key : live.callsign,
            registration: live.registration,
            typeCode: live.typeCode,
            airline: resolvedRoute?.airline ?? "",
            route: resolvedRoute,
            latitude: live.latitude,
            longitude: live.longitude,
            altitudeFt: live.altitude,
            speedKt: live.groundSpeed,
            heading: live.track,
            verticalFPM: live.verticalRate,
            onGround: live.onGround,
            squawk: live.squawk,
            phase: phase,
            progressPercent: progress,
            remainingNM: remaining.map { ($0 * 10).rounded() / 10 },
            etaMinutes: eta,
            source: contact.source,
            updatedAt: Date()
        )
    }

    private func live(candidates: [String]) async -> (aircraft: Aircraft, callsign: String, source: String)? {
        var lastFound: (Aircraft, String, String)?
        for candidate in candidates {
            if let contact = await Self.adsb(
                templates: ["https://api.adsb.lol/v2/callsign/%@", "https://opendata.adsb.fi/api/v2/callsign/%@"],
                callsign: candidate,
                source: "adsb.lol",
                secondarySource: "adsb.fi",
                session: session
            ) {
                lastFound = contact
                break
            }
        }
        return lastFound
    }

    private static func adsb(
        templates: [String],
        callsign: String,
        source: String,
        secondarySource: String,
        session: URLSession
    ) async -> (Aircraft, String, String)? {
        for (index, template) in templates.enumerated() {
            guard let encoded = callsign.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
                  let url = URL(string: String(format: template, encoded))
            else { continue }
            var request = URLRequest(url: url)
            request.timeoutInterval = 10
            guard let (data, response) = try? await session.data(for: request),
                  let http = response as? HTTPURLResponse,
                  (200 ..< 300).contains(http.statusCode),
                  let object = try? JSONSerialization.jsonObject(with: data),
                  let root = object as? [String: Any],
                  let rows = root["ac"] as? [[String: Any]],
                  let first = rows.first,
                  let aircraft = Aircraft(json: first)
            else { continue }
            return (aircraft, callsign, index == 0 ? source : secondarySource)
        }
        return nil
    }

    // MARK: Route

    private func route(for key: String) async -> FlightRoute? {
        if let hit = routeCache[key], Date().timeIntervalSince(hit.0) < Self.routeTTL {
            return hit.1
        }
        guard let encoded = key.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let url = URL(string: "https://api.adsbdb.com/v0/callsign/\(encoded)")
        else { return nil }

        var request = URLRequest(url: url)
        request.timeoutInterval = 10
        var resolved: FlightRoute?
        if let (data, response) = try? await session.data(for: request),
           let http = response as? HTTPURLResponse,
           (200 ..< 300).contains(http.statusCode),
           let object = try? JSONSerialization.jsonObject(with: data),
           let root = object as? [String: Any],
           let body = root["response"] as? [String: Any],
           let flight = body["flightroute"] as? [String: Any] {
            let airline = (flight["airline"] as? [String: Any])?["name"] as? String ?? ""
            resolved = FlightRoute(
                flightNumber: flight["callsign_iata"] as? String ?? key,
                callsign: (flight["callsign_icao"] as? String) ?? (flight["callsign"] as? String) ?? key,
                airline: airline,
                origin: Self.airport(flight["origin"]),
                destination: Self.airport(flight["destination"])
            )
        }
        routeCache[key] = (Date(), resolved)
        return resolved
    }

    private static func airport(_ any: Any?) -> RouteAirport? {
        guard let row = any as? [String: Any] else { return nil }
        let ident = (row["icao_code"] as? String) ?? (row["ident"] as? String) ?? ""
        guard !ident.isEmpty else { return nil }
        return RouteAirport(
            ident: ident,
            iata: (row["iata_code"] as? String) ?? "",
            name: (row["name"] as? String) ?? ident,
            city: (row["municipality"] as? String) ?? "",
            country: (row["country_name"] as? String) ?? "",
            latitude: number(row["latitude"]),
            longitude: number(row["longitude"])
        )
    }

    // MARK: Helpers

    static func normalize(_ value: String) -> String {
        value
            .uppercased()
            .filter { !$0.isWhitespace && $0 != "-" }
    }

    private static func candidates(_ key: String, _ route: FlightRoute?) -> [String] {
        var out: [String] = []
        for value in [key, route?.callsign ?? "", route?.flightNumber ?? ""] {
            let normalized = normalize(value)
            if !normalized.isEmpty, !out.contains(normalized) { out.append(normalized) }
        }
        return out
    }

    private static func phase(_ live: Aircraft, origin: RouteAirport?, destination: RouteAirport?) -> String {
        let distanceToDestination = destination?.coordinate.map { distanceNM(live.coordinate, $0) }
        let distanceFromOrigin = origin?.coordinate.map { distanceNM(live.coordinate, $0) }
        if live.onGround { return (live.groundSpeed ?? 0) < 5 ? "AT GATE" : "TAXIING" }
        if let rate = live.verticalRate {
            if rate > 350 { return "CLIMBING" }
            if rate < -350 {
                if let distanceToDestination, distanceToDestination < 35 { return "APPROACH" }
                return "DESCENDING"
            }
        }
        if let distanceToDestination, distanceToDestination < 12, (live.altitude ?? 0) < 10000 { return "APPROACH" }
        if let distanceFromOrigin, distanceFromOrigin < 15, (live.altitude ?? 0) < 10000 { return "DEPARTING" }
        return "CRUISE"
    }

    private static func progress(_ live: Aircraft, route: FlightRoute?) -> Int? {
        guard let origin = route?.origin?.coordinate, let destination = route?.destination?.coordinate else { return nil }
        let total = distanceNM(origin, destination)
        guard total > 1 else { return nil }
        let flown = distanceNM(origin, live.coordinate)
        return max(0, min(100, Int((flown / total * 100).rounded())))
    }

    static func distanceNM(_ a: CLLocationCoordinate2D, _ b: CLLocationCoordinate2D) -> Double {
        CLLocation(latitude: a.latitude, longitude: a.longitude)
            .distance(from: CLLocation(latitude: b.latitude, longitude: b.longitude)) / 1852
    }

    private static func number(_ any: Any?) -> Double? {
        if let double = any as? Double { return double }
        if let int = any as? Int { return Double(int) }
        if let number = any as? NSNumber { return number.doubleValue }
        if let text = any as? String, let double = Double(text) { return double }
        return nil
    }
}
