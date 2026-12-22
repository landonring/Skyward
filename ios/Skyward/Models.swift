import CoreLocation
import Foundation

// MARK: - Aircraft

/// One live ADS-B contact. Decoded leniently from the point feeds, which use
/// slightly different shapes on each network.
struct Aircraft: Identifiable, Equatable {
    let hex: String
    let callsign: String
    let registration: String?
    let typeCode: String?
    let typeName: String?
    let altitude: Int?
    let groundSpeed: Int?
    let track: Double?
    let verticalRate: Int?
    let squawk: String?
    let latitude: Double
    let longitude: Double
    let onGround: Bool
    let seenPosition: Double?

    var id: String { hex }

    var coordinate: CLLocationCoordinate2D {
        .init(latitude: latitude, longitude: longitude)
    }

    var label: String {
        callsign.isEmpty ? (registration ?? hex.uppercased()) : callsign
    }

    /// Distance in metres to another point.
    func distance(to point: CLLocationCoordinate2D) -> Double {
        CLLocation(latitude: latitude, longitude: longitude)
            .distance(from: CLLocation(latitude: point.latitude, longitude: point.longitude))
    }

    var phase: String {
        if onGround { return "ON GROUND" }
        guard let rate = verticalRate else { return altitude == nil ? "UNKNOWN" : "LEVEL" }
        if rate > 600 { return "CLIMBING" }
        if rate < -600 { return "DESCENDING" }
        return "LEVEL"
    }

    // MARK: Kind heuristics
    //
    // Same spirit as the desktop scope: callsign prefixes and ICAO type codes,
    // never authoritative, just enough to colour the map.

    enum Kind: String, CaseIterable {
        case airliner
        case cargo
        case privateJet
        case helicopter
        case military
        case other

        var title: String {
            switch self {
            case .airliner: return "AIRLINER"
            case .cargo: return "CARGO"
            case .privateJet: return "GA / PRIVATE"
            case .helicopter: return "HELICOPTER"
            case .military: return "MILITARY"
            case .other: return "OTHER"
            }
        }
    }

    var kind: Kind {
        let cs = callsign.uppercased()
        let type = (typeCode ?? "").uppercased()

        if Self.militaryPrefixes.contains(where: { cs.hasPrefix($0) }) {
            return .military
        }
        if Self.helicopterTypes.contains(type) || type.hasPrefix("H47") || type.hasPrefix("H60") {
            return .helicopter
        }
        if Self.cargoPrefixes.contains(where: { cs.hasPrefix($0) }) {
            return .cargo
        }
        if Self.airlinerTypes.contains(where: { type.hasPrefix($0) }) {
            return .airliner
        }
        if cs.isEmpty { return .other }
        return .privateJet
    }

    private static let militaryPrefixes: [String] = [
        "RCH", "REACH", "CNV", "EVAC", "FORTE", "JAKE", "SPAR", "SAM", "IRON",
        "TITAN", "HOMER", "BOLT", "RAID", "BOXER", "MAGMA", "GOLD", "TEAL",
        "PYTHON", "SKULL", "VIPER", "TABOR", "DARK", "SPADE",
    ]

    private static let cargoPrefixes: [String] = [
        "FDX", "UPS", "GTI", "ATN", "CLX", "PAC", "SOO", "ABX", "CKS", "KAL",
        "NCA", "SRR", "BOX", "BCS", "QY",
    ]

    private static let helicopterTypes: Set<String> = [
        "R22", "R44", "R66", "B06", "B407", "B429", "B412", "B212", "EC35",
        "EC45", "EC55", "AS50", "AS55", "AS65", "A109", "A139", "A169", "S76",
        "S92", "UH60", "H125", "H130", "H145", "H135", "AW139", "MD52", "NH90",
    ]

    private static let airlinerTypes: [String] = [
        "A19", "A20", "A21", "A22", "A30", "A31", "A32", "A33", "A34", "A35",
        "A38", "A39", "B37", "B38", "B39", "B46", "B47", "B52", "B71", "B72",
        "B73", "B74", "B75", "B76", "B77", "B78", "E14", "E17", "E19", "E29",
        "CRJ", "E75", "E90", "MD8", "MD9", "MD90", "DC9", "AT4", "AT7", "DH8",
        "DH4", "SF3", "SU9", "RJ85", "RJ1H",
    ]

    // MARK: Decoding

    init?(json: [String: Any]) {
        guard let hex = (json["hex"] as? String)?.trimmingCharacters(in: .whitespaces).lowercased(),
              !hex.isEmpty,
              let lat = Self.number(json["lat"]),
              let lon = Self.number(json["lon"]),
              (-90...90).contains(lat), (-180...180).contains(lon)
        else { return nil }

        self.hex = hex
        self.latitude = lat
        self.longitude = lon
        self.callsign = (json["flight"] as? String ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        self.registration = Self.clean(json["r"] as? String)
        self.typeCode = Self.clean(json["t"] as? String)
        self.typeName = Self.clean(json["desc"] as? String)
        self.groundSpeed = Self.number(json["gs"]).map { Int($0.rounded()) }
        self.track = Self.number(json["track"])
        self.verticalRate = Self.number(json["baro_rate"] ?? json["geom_rate"]).map { Int($0.rounded()) }
        self.squawk = Self.clean(json["squawk"] as? String)
        self.seenPosition = Self.number(json["seen_pos"])

        let altRaw = json["alt_baro"] ?? json["alt_geom"]
        if let text = altRaw as? String, text.lowercased() == "ground" {
            self.onGround = true
            self.altitude = nil
        } else {
            self.onGround = (json["ground"] as? [String: Any]) != nil
            self.altitude = Self.number(altRaw).map { Int($0.rounded()) }
        }
    }

    init(
        hex: String,
        callsign: String,
        registration: String? = nil,
        typeCode: String? = nil,
        typeName: String? = nil,
        altitude: Int? = nil,
        groundSpeed: Int? = nil,
        track: Double? = nil,
        verticalRate: Int? = nil,
        squawk: String? = nil,
        latitude: Double,
        longitude: Double,
        onGround: Bool = false,
        seenPosition: Double? = nil
    ) {
        self.hex = hex
        self.callsign = callsign
        self.registration = registration
        self.typeCode = typeCode
        self.typeName = typeName
        self.altitude = altitude
        self.groundSpeed = groundSpeed
        self.track = track
        self.verticalRate = verticalRate
        self.squawk = squawk
        self.latitude = latitude
        self.longitude = longitude
        self.onGround = onGround
        self.seenPosition = seenPosition
    }

    private static func clean(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
        return (trimmed?.isEmpty ?? true) ? nil : trimmed
    }

    private static func number(_ any: Any?) -> Double? {
        if let double = any as? Double { return double }
        if let int = any as? Int { return Double(int) }
        if let number = any as? NSNumber { return number.doubleValue }
        if let text = any as? String, let double = Double(text) { return double }
        return nil
    }
}

/// The specific aircraft families the scope can be narrowed to. The ADS-B
/// feeds only sometimes carry a type code, so each family matches either the
/// code prefix or a phrase in the reported description.
enum AircraftTypeFilter: String, CaseIterable, Identifiable {
    case cessna172
    case cessna182
    case caravan
    case cirrus
    case piper
    case bonanza
    case kingAir
    case pc12
    case tbm
    case citation
    case learjet
    case gulfstream
    case challenger
    case a220
    case a320
    case a330
    case a350
    case a380
    case b737
    case b747
    case b757
    case b767
    case b777
    case b787
    case ejet
    case crj
    case atr
    case dash8
    case md80

    enum Group: String, CaseIterable, Identifiable {
        case airliner = "AIRLINERS"
        case regional = "REGIONAL"
        case business = "BUSINESS & GENERAL AVIATION"

        var id: String { rawValue }
    }

    var id: String { rawValue }

    var group: Group {
        switch self {
        case .a220, .a320, .a330, .a350, .a380, .b737, .b747, .b757, .b767, .b777, .b787:
            return .airliner
        case .ejet, .crj, .atr, .dash8, .md80:
            return .regional
        default:
            return .business
        }
    }

    var title: String {
        switch self {
        case .cessna172: return "Cessna 172"
        case .cessna182: return "Cessna 182"
        case .caravan: return "Caravan"
        case .cirrus: return "Cirrus"
        case .piper: return "Piper"
        case .bonanza: return "Bonanza"
        case .kingAir: return "King Air"
        case .pc12: return "PC-12"
        case .tbm: return "TBM"
        case .citation: return "Citation"
        case .learjet: return "Learjet"
        case .gulfstream: return "Gulfstream"
        case .challenger: return "Challenger"
        case .a220: return "A220"
        case .a320: return "A320 family"
        case .a330: return "A330"
        case .a350: return "A350"
        case .a380: return "A380"
        case .b737: return "737"
        case .b747: return "747"
        case .b757: return "757"
        case .b767: return "767"
        case .b777: return "777"
        case .b787: return "787"
        case .ejet: return "E-Jet / ERJ"
        case .crj: return "CRJ"
        case .atr: return "ATR"
        case .dash8: return "Dash 8"
        case .md80: return "MD-80 / DC-9"
        }
    }

    func matches(_ aircraft: Aircraft) -> Bool {
        let code = (aircraft.typeCode ?? "")
            .uppercased()
            .replacingOccurrences(of: "-", with: "")
            .replacingOccurrences(of: " ", with: "")
        let name = (aircraft.typeName ?? "").lowercased()
        if !code.isEmpty, prefixes.contains(where: { code.hasPrefix($0) }) { return true }
        if !name.isEmpty, names.contains(where: { name.contains($0) }) { return true }
        return false
    }

    private var prefixes: [String] {
        switch self {
        case .cessna172: return ["C172"]
        case .cessna182: return ["C182"]
        case .caravan: return ["C208"]
        case .cirrus: return ["SR20", "SR22", "S22T"]
        case .piper: return ["PA28", "PA32", "PA34", "PA44", "PA46", "PA24"]
        case .bonanza: return ["BE35", "BE36", "BE55", "BE58", "B36T"]
        case .kingAir: return ["BE9", "BE10", "BE20", "BE30", "B200", "B300", "B350", "C90"]
        case .pc12: return ["PC12"]
        case .tbm: return ["TBM"]
        case .citation: return ["C25", "C50", "C51", "C52", "C55", "C56", "C68", "C70", "C75"]
        case .learjet: return ["LJ", "LEAR"]
        case .gulfstream: return ["GLF", "G150", "G280", "GIV", "GV", "GVI", "GA5C", "GA6C", "GA7C", "GALX"]
        case .challenger: return ["CL30", "CL35", "CL60", "CL64", "CL65", "CH30", "CH35", "CH60"]
        case .a220: return ["A220", "BCS1", "BCS3"]
        case .a320: return ["A318", "A319", "A320", "A321", "A19N", "A20N", "A21N"]
        case .a330: return ["A330", "A332", "A333", "A337", "A338", "A339"]
        case .a350: return ["A350", "A351", "A359", "A35K"]
        case .a380: return ["A380", "A388"]
        case .b737: return ["B73", "B37", "B38", "B39", "B3XM"]
        case .b747: return ["B74", "747"]
        case .b757: return ["B75", "757"]
        case .b767: return ["B76", "767"]
        case .b777: return ["B77", "777"]
        case .b787: return ["B78", "B79", "787"]
        case .ejet: return ["E17", "E19", "E75", "E90", "E95", "E29", "ERJ"]
        case .crj: return ["CRJ"]
        case .atr: return ["AT4", "AT7", "ATR"]
        case .dash8: return ["DH8", "DH4", "DHC8", "Q40"]
        case .md80: return ["MD8", "MD9", "DC9"]
        }
    }

    private var names: [String] {
        switch self {
        case .cessna172: return ["cessna 172", "skyhawk", "c172"]
        case .cessna182: return ["cessna 182", "skylane", "c182"]
        case .caravan: return ["caravan", "c208"]
        case .cirrus: return ["cirrus", "sr22"]
        case .piper: return ["piper", "cherokee", "archer", "seneca", "saratoga"]
        case .bonanza: return ["bonanza", "baron"]
        case .kingAir: return ["king air"]
        case .pc12: return ["pc-12", "pilatus pc"]
        case .tbm: return ["tbm"]
        case .citation: return ["citation", "mustang"]
        case .learjet: return ["learjet", "lear jet"]
        case .gulfstream: return ["gulfstream"]
        case .challenger: return ["challenger"]
        case .a220: return ["airbus a220", "a220"]
        case .a320: return ["airbus a32", "a320", "a319", "a321"]
        case .a330: return ["airbus a330", "a330"]
        case .a350: return ["airbus a350", "a350"]
        case .a380: return ["airbus a380", "a380"]
        case .b737: return ["boeing 737", "737"]
        case .b747: return ["boeing 747", "747"]
        case .b757: return ["boeing 757", "757"]
        case .b767: return ["boeing 767", "767"]
        case .b777: return ["boeing 777", "777"]
        case .b787: return ["boeing 787", "dreamliner", "787"]
        case .ejet: return ["embraer 1", "embraer e", "e-jet", "erj"]
        case .crj: return ["crj", "regional jet"]
        case .atr: return ["atr "]
        case .dash8: return ["dash 8", "dash-8", "dhc-8", "q400"]
        case .md80: return ["md-80", "md-8", "dc-9", "md-90"]
        }
    }
}

// MARK: - Airport

struct Airport: Identifiable, Hashable {
    let ident: String
    let iata: String
    let name: String
    let city: String
    let country: String
    let latitude: Double
    let longitude: Double
    let elevation: Int
    /// 1 = large, 2 = medium, 3 = small (OurAirports types).
    let size: Int

    var id: String { ident }

    var coordinate: CLLocationCoordinate2D {
        .init(latitude: latitude, longitude: longitude)
    }

    var code: String { iata.isEmpty ? ident : iata }

    var subtitle: String {
        [city, country].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    func distance(from point: CLLocationCoordinate2D) -> Double {
        CLLocation(latitude: latitude, longitude: longitude)
            .distance(from: CLLocation(latitude: point.latitude, longitude: point.longitude))
    }

    static let fallback = Airport(
        ident: "KSFO",
        iata: "SFO",
        name: "San Francisco International",
        city: "San Francisco",
        country: "US",
        latitude: 37.6188,
        longitude: -122.3750,
        elevation: 13,
        size: 1
    )
}

extension Airport: Decodable {
    private enum CodingKeys: String, CodingKey {
        case ident = "i"
        case iata = "a"
        case name = "n"
        case city = "c"
        case country = "k"
        case latitude = "lat"
        case longitude = "lon"
        case elevation = "e"
        case size = "t"
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        ident = try container.decode(String.self, forKey: .ident)
        iata = (try? container.decode(String.self, forKey: .iata)) ?? ""
        name = (try? container.decode(String.self, forKey: .name)) ?? ident
        city = (try? container.decode(String.self, forKey: .city)) ?? ""
        country = (try? container.decode(String.self, forKey: .country)) ?? ""
        latitude = try container.decode(Double.self, forKey: .latitude)
        longitude = try container.decode(Double.self, forKey: .longitude)
        elevation = (try? container.decode(Int.self, forKey: .elevation)) ?? 0
        size = (try? container.decode(Int.self, forKey: .size)) ?? 3
    }
}

// MARK: - Weather

struct Metar {
    let station: String
    let raw: String
    let observed: Date?
    let temperature: Double?
    let dewpoint: Double?
    let windDirection: Int?
    let windSpeed: Int?
    let gust: Int?
    let visibility: String?
    let altimeter: Double?
    let category: String?

    var windText: String {
        guard let speed = windSpeed else { return "CALM" }
        let direction = windDirection.map { String(format: "%03d°", $0) } ?? "VRB"
        let gustText = gust.map { " G\($0)KT" } ?? ""
        return "\(direction) @ \(speed)KT\(gustText)"
    }

    var temperatureText: String {
        guard let temperature else { return "—" }
        return String(format: "%.0f°C", temperature)
    }

    var dewpointText: String {
        guard let dewpoint else { return "—" }
        return String(format: "%.0f°C", dewpoint)
    }

    var altimeterText: String {
        guard let altimeter else { return "—" }
        return String(format: "%.2f inHg", altimeter * 0.02953)
    }
}

/// Everything a flight-category chip needs.
enum FlightCategory: String {
    case vfr = "VFR"
    case mvfr = "MVFR"
    case ifr = "IFR"
    case lifr = "LIFR"

    static func from(_ raw: String?) -> FlightCategory? {
        guard let raw else { return nil }
        switch raw.uppercased() {
        case "VFR": return .vfr
        case "MVFR": return .mvfr
        case "IFR": return .ifr
        case "LIFR": return .lifr
        default: return nil
        }
    }
}

// MARK: - Satellites

/// The three CelesTrak catalogues the scope shows, which double as the layer's
/// filters: crewed stations, the bright visual pass list, and navigation.
enum SatelliteGroup: String, CaseIterable, Identifiable {
    case stations
    case bright
    case navigation

    var id: String { rawValue }

    /// CelesTrak GP catalogue name.
    var catalogue: String {
        switch self {
        case .stations: return "stations"
        case .bright: return "visual"
        case .navigation: return "gps-ops"
        }
    }

    var label: String {
        switch self {
        case .stations: return "STATION"
        case .bright: return "BRIGHT"
        case .navigation: return "NAV"
        }
    }

    var title: String {
        switch self {
        case .stations: return "Space stations"
        case .bright: return "Bright satellites"
        case .navigation: return "Navigation"
        }
    }
}

/// One propagating spacecraft: a catalogue entry plus its position right now.
struct Satellite: Identifiable, Equatable {
    let norad: Int
    let name: String
    /// Human class from the catalogue name (Space station, Starlink, Navigation…).
    let kind: String
    let group: SatelliteGroup
    let latitude: Double
    let longitude: Double
    let altitudeMeters: Double
    let velocityMPS: Double
    let orbit: String
    let periodMinutes: Double
    let inclinationDegrees: Double

    var id: Int { norad }

    var coordinate: CLLocationCoordinate2D {
        .init(latitude: latitude, longitude: longitude)
    }

    var altitudeKM: Double { altitudeMeters / 1000 }

    var velocityKPH: Double { velocityMPS * 3.6 }

    var altitudeText: String {
        orbit == "GEO"
            ? String(format: "%.0f km", altitudeKM)
            : String(format: "%.0f km", altitudeKM)
    }

    var periodText: String {
        periodMinutes >= 120
            ? String(format: "%.1f h", periodMinutes / 60)
            : String(format: "%.0f min", periodMinutes)
    }
}

// MARK: - Map appearance

/// Night keeps the black tile layer; Day uses the muted Apple basemap (the
/// app's original style). This is the scope's appearance setting.
enum MapAppearance: String, CaseIterable, Identifiable {
    case night
    case day

    var id: String { rawValue }

    var label: String {
        switch self {
        case .night: return "Night"
        case .day: return "Day"
        }
    }
}
