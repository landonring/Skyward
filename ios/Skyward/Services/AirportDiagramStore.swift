import CoreLocation
import Foundation
import UIKit

// MARK: - Runways

/// One runway centreline from OurAirports, bundled in `runways.json`.
struct Runway {
    let leIdent: String
    let heIdent: String
    let le: CLLocationCoordinate2D
    let he: CLLocationCoordinate2D
    let lengthFt: Int
    let widthFt: Int

    /// Initial true bearing from the low-numbered end to the high end.
    var bearing: Double {
        let phi1 = le.latitude * .pi / 180
        let phi2 = he.latitude * .pi / 180
        let dLon = (he.longitude - le.longitude) * .pi / 180
        let y = sin(dLon) * cos(phi2)
        let x = cos(phi1) * sin(phi2) - sin(phi1) * cos(phi2) * cos(dLon)
        let degrees = atan2(y, x) * 180 / .pi
        return (degrees + 360).truncatingRemainder(dividingBy: 360)
    }

    /// The runway numbers, set a little in from each threshold. The text is
    /// turned so it reads along the pavement but never upside down.
    var endLabels: [(text: String, coordinate: CLLocationCoordinate2D, bearing: Double)] {
        var labels: [(String, CLLocationCoordinate2D, Double)] = []
        let inset = 0.16

        if !leIdent.isEmpty {
            labels.append((
                leIdent,
                CLLocationCoordinate2D(
                    latitude: le.latitude + (he.latitude - le.latitude) * inset,
                    longitude: le.longitude + (he.longitude - le.longitude) * inset
                ),
                Self.upright(bearing)
            ))
        }
        if !heIdent.isEmpty {
            labels.append((
                heIdent,
                CLLocationCoordinate2D(
                    latitude: he.latitude + (le.latitude - he.latitude) * inset,
                    longitude: he.longitude + (le.longitude - he.longitude) * inset
                ),
                Self.upright(bearing + 180)
            ))
        }
        return labels
    }

    private static func upright(_ bearing: Double) -> Double {
        var value = bearing.truncatingRemainder(dividingBy: 360)
        if value > 90 { value -= 180 }
        if value < -90 { value += 180 }
        return value
    }
}

/// Loads the bundled runway centreline file once. OurAirports is public domain
/// and the file is built by `ios/scripts/build-runways.py`.
final class RunwayStore {
    static let shared = RunwayStore()

    private var runways: [String: [Runway]] = [:]
    private var loaded = false

    func runways(for ident: String) -> [Runway] {
        loadIfNeeded()
        return runways[ident.uppercased()] ?? []
    }

    private func loadIfNeeded() {
        guard !loaded else { return }
        loaded = true
        guard let url = Bundle.main.url(forResource: "runways", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: [[Any]]]
        else { return }

        for (ident, rows) in root {
            var list: [Runway] = []
            list.reserveCapacity(rows.count)
            for row in rows {
                guard row.count >= 8,
                      let leIdent = row[0] as? String, let heIdent = row[1] as? String,
                      let leLat = (row[2] as? NSNumber)?.doubleValue,
                      let leLon = (row[3] as? NSNumber)?.doubleValue,
                      let heLat = (row[4] as? NSNumber)?.doubleValue,
                      let heLon = (row[5] as? NSNumber)?.doubleValue
                else { continue }
                list.append(
                    Runway(
                        leIdent: leIdent,
                        heIdent: heIdent,
                        le: CLLocationCoordinate2D(latitude: leLat, longitude: leLon),
                        he: CLLocationCoordinate2D(latitude: heLat, longitude: heLon),
                        lengthFt: (row[6] as? NSNumber)?.intValue ?? 0,
                        widthFt: (row[7] as? NSNumber)?.intValue ?? 0
                    )
                )
            }
            if !list.isEmpty { runways[ident.uppercased()] = list }
        }
    }
}

// MARK: - Thinning

/// The one place that decides which fields are "in view" at a given zoom. The
/// map badges and the ground diagrams must agree, or a field can show a tower
/// with no pavement under it.
enum AirportThinning {
    static func visible(
        center: CLLocationCoordinate2D,
        latSpan: Double,
        lonSpan: Double,
        excluding excluded: String? = nil,
        capLimit: Int? = nil
    ) -> [Airport] {
        let latSpan = abs(latSpan)
        let lonSpan = abs(lonSpan)
        guard latSpan > 0, lonSpan > 0 else { return [] }

        let maxSize: Int = latSpan > 25 ? 1 : (latSpan > 5 ? 2 : 3)
        let cap = capLimit ?? (latSpan > 25 ? 40 : 90)
        let latHalf = latSpan / 2 * 1.04
        let lonHalf = min(lonSpan, 360) / 2 * 1.04
        let cosLat = cos(center.latitude * .pi / 180)
        let excluded = excluded?.uppercased()

        var candidates: [(airport: Airport, score: Double)] = []
        candidates.reserveCapacity(64)

        for airport in AirportStore.shared.all {
            guard airport.size <= maxSize else { continue }
            if let excluded, airport.ident.uppercased() == excluded { continue }
            guard abs(airport.latitude - center.latitude) <= latHalf else { continue }
            if lonHalf < 180 {
                var delta = airport.longitude - center.longitude
                while delta > 180 { delta -= 360 }
                while delta < -180 { delta += 360 }
                guard abs(delta) <= lonHalf else { continue }
            }
            let dLat = airport.latitude - center.latitude
            let dLon = (airport.longitude - center.longitude) * cosLat
            candidates.append((airport, dLat * dLat + dLon * dLon))
        }

        // Hubs come first: at a regional zoom the cap must never drop an
        // in-view international field for a nearby grass strip.
        candidates.sort {
            if $0.airport.size != $1.airport.size { return $0.airport.size < $1.airport.size }
            return $0.score < $1.score
        }
        return candidates.prefix(cap).map(\.airport)
    }
}

// MARK: - Diagram geometry

struct DiagramPath {
    let points: [CLLocationCoordinate2D]
}

struct DiagramLabel: Identifiable {
    let id = UUID()
    let text: String
    let coordinate: CLLocationCoordinate2D
    let bearing: Double
}

/// Everything the map needs for one settled view. The token is the change
/// signal; MapKit geometry is only rebuilt when it moves.
struct AirportDiagramSnapshot: Equatable {
    var runways: [Runway] = []
    var taxiways: [DiagramPath] = []
    var labels: [DiagramLabel] = []
    var visible = false
    var token = 0

    static let empty = AirportDiagramSnapshot()

    static func == (lhs: AirportDiagramSnapshot, rhs: AirportDiagramSnapshot) -> Bool {
        lhs.token == rhs.token
    }
}

// MARK: - Taxiways

struct TaxiwayBox {
    let center: CLLocationCoordinate2D
    let latSpan: Double
    let lonSpan: Double

    var south: Double { center.latitude - latSpan / 2 }
    var north: Double { center.latitude + latSpan / 2 }
    var west: Double { center.longitude - lonSpan / 2 }
    var east: Double { center.longitude + lonSpan / 2 }

    var key: String {
        String(format: "%.3f_%.3f_%.3f_%.3f", south, west, north, east)
    }

    /// True when this box covers the other one; a small pan then reuses the
    /// taxiways already on screen instead of querying again.
    func contains(_ other: TaxiwayBox) -> Bool {
        other.south >= south && other.north <= north
            && other.west >= west && other.east <= east
    }
}

/// One Overpass request for every taxiway in the visible box — the same idea as
/// the desktop map, where OSM supplies the ground plan for all fields in view
/// at once. Responses are cached in memory and on disk per rounded box.
actor TaxiwayClient {
    static let shared = TaxiwayClient()

    private var memory: [String: [DiagramPath]] = [:]
    private var failedAt: [String: Date] = [:]
    /// A failed lookup is usually the shared service being down, not this box,
    /// so one outage pauses every box instead of firing a request per pan.
    private var outageUntil: Date?
    private var inFlight: [String: Task<(paths: [DiagramPath], ok: Bool), Never>] = [:]
    private let session: URLSession

    private init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 25
        config.timeoutIntervalForResource = 30
        config.requestCachePolicy = .returnCacheDataElseLoad
        session = URLSession(configuration: config)
        try? FileManager.default.createDirectory(at: Self.directory, withIntermediateDirectories: true)
    }

    func taxiways(in box: TaxiwayBox) async -> [DiagramPath] {
        let key = box.key
        if let hit = memory[key] { return hit }
        if let hit = Self.readDisk(key) {
            memory[key] = hit
            return hit
        }
        if let outageUntil, Date() < outageUntil { return [] }
        if let failed = failedAt[key], Date().timeIntervalSince(failed) < 90 { return [] }
        if let running = inFlight[key] { return await running.value.paths }

        let task = Task { await fetch(box) }
        inFlight[key] = task
        let result = await task.value
        inFlight[key] = nil

        guard result.ok else {
            failedAt[key] = Date()
            outageUntil = Date().addingTimeInterval(90)
            return []
        }
        // A successful empty answer (open water, no mapped taxiways) is data
        // too: remember it so the same box is not asked again.
        memory[key] = result.paths
        Self.writeDisk(key, result.paths)
        if memory.count > 8 { memory.removeAll() }
        return result.paths
    }

    private func fetch(_ box: TaxiwayBox) async -> (paths: [DiagramPath], ok: Bool) {
        let south = String(format: "%.5f", box.south)
        let west = String(format: "%.5f", box.west)
        let north = String(format: "%.5f", box.north)
        let east = String(format: "%.5f", box.east)
        let query = "[out:json][timeout:25];"
            + "way[\"aeroway\"~\"^(taxiway|taxilane)$\"](\(south),\(west),\(north),\(east));"
            + "out geom;"

        for host in [
            "https://overpass-api.de/api/interpreter",
            "https://overpass.kumi.systems/api/interpreter",
        ] {
            guard let url = URL(string: host) else { continue }
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
            request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
            let encoded = query.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
            request.httpBody = Data("data=\(encoded)".utf8)

            guard let (data, response) = try? await session.data(for: request),
                  (response as? HTTPURLResponse)?.statusCode == 200,
                  data.count < 8_000_000,
                  let object = try? JSONSerialization.jsonObject(with: data),
                  let root = object as? [String: Any],
                  let elements = root["elements"] as? [[String: Any]]
            else { continue }

            var paths: [DiagramPath] = []
            for element in elements where (element["type"] as? String) == "way" {
                guard let geometry = element["geometry"] as? [[String: Any]] else { continue }
                let points = geometry.compactMap { point -> CLLocationCoordinate2D? in
                    guard let lat = (point["lat"] as? NSNumber)?.doubleValue,
                          let lon = (point["lon"] as? NSNumber)?.doubleValue
                    else { return nil }
                    return .init(latitude: lat, longitude: lon)
                }
                if points.count >= 2 { paths.append(DiagramPath(points: points)) }
                if paths.count >= 4_000 { break }
            }
            return (paths, true)
        }
        return ([], false)
    }

    // MARK: Cache

    private static var directory: URL {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("airport-taxiways", isDirectory: true)
    }

    private static func readDisk(_ key: String) -> [DiagramPath]? {
        let file = directory.appendingPathComponent("\(key).json")
        guard let data = try? Data(contentsOf: file),
              let object = try? JSONSerialization.jsonObject(with: data),
              let raw = object as? [[[Double]]]
        else { return nil }
        return raw.compactMap { pairs -> DiagramPath? in
            let points = pairs.compactMap { pair -> CLLocationCoordinate2D? in
                guard pair.count == 2 else { return nil }
                return .init(latitude: pair[1], longitude: pair[0])
            }
            return points.count >= 2 ? DiagramPath(points: points) : nil
        }
    }

    private static func writeDisk(_ key: String, _ paths: [DiagramPath]) {
        let folder = directory
        let raw = paths.map { path in path.points.map { [$0.longitude, $0.latitude] } }
        guard let data = try? JSONSerialization.data(withJSONObject: raw) else { return }
        try? data.write(to: folder.appendingPathComponent("\(key).json"))
        prune(folder)
    }

    /// Keep the on-disk cache bounded: the newest twelve boxes are enough for
    /// the places a phone actually looks at in a session.
    private static func prune(_ folder: URL) {
        guard let files = try? FileManager.default.contentsOfDirectory(
            at: folder,
            includingPropertiesForKeys: [.contentModificationDateKey]
        ), files.count > 12 else { return }

        let sorted = files.sorted { a, b in
            let left = (try? a.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)
                ?? .distantPast
            let right = (try? b.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate)
                ?? .distantPast
            return left < right
        }
        for file in sorted.prefix(files.count - 12) {
            try? FileManager.default.removeItem(at: file)
        }
    }

    private static let userAgent = "Skyward/1.0 (iOS; +https://skyward.landonringeisen.workers.dev)"
}

// MARK: - Store

/// Builds the ground diagrams for the settled view: runways and runway numbers
/// for every field on screen, plus taxiways for the whole visible box from one
/// cached Overpass query.
@MainActor
final class AirportDiagramStore: ObservableObject {
    @Published private(set) var snapshot = AirportDiagramSnapshot.empty

    private var token = 0
    private var runways: [Runway] = []
    private var labels: [DiagramLabel] = []
    private var taxiways: [DiagramPath] = []
    private var taxiBox: TaxiwayBox?
    private var taxiTask: Task<Void, Never>?

    func update(center: CLLocationCoordinate2D, latSpan: Double, lonSpan: Double) {
        let span = abs(latSpan)
        let lon = abs(lonSpan)

        guard span > 0, lon > 0, span <= 4.6 else {
            taxiTask?.cancel()
            taxiTask = nil
            taxiBox = nil
            if snapshot.visible {
                runways = []
                labels = []
                taxiways = []
                publish(visible: false)
            }
            return
        }

        // Same set as the map badges (no smaller cap), so a tower always has
        // pavement under it.
        let airports = AirportThinning.visible(
            center: center,
            latSpan: span,
            lonSpan: lon
        )

        var nextRunways: [Runway] = []
        var nextLabels: [DiagramLabel] = []

        for airport in airports {
            let list = RunwayStore.shared.runways(for: airport.ident)
            nextRunways.append(contentsOf: list)

            // Numbers are only legible once the field fills a useful part of
            // the screen. Medium+ fields get them first; the small strips join
            // at an airport-close zoom.
            let labelled = span <= 1.1 || (span <= 1.9 && airport.size <= 2)
            if labelled, list.count <= 6, nextLabels.count < 160 {
                for runway in list {
                    for end in runway.endLabels {
                        nextLabels.append(
                            DiagramLabel(
                                text: end.text,
                                coordinate: end.coordinate,
                                bearing: end.bearing
                            )
                        )
                    }
                }
            }
        }

        runways = nextRunways
        labels = nextLabels
        loadTaxiways(center: center, latSpan: span, lonSpan: lon, span: span)
        publish(visible: true)
    }

    private func loadTaxiways(
        center: CLLocationCoordinate2D,
        latSpan: Double,
        lonSpan: Double,
        span: Double
    ) {
        guard span <= 2.4, lonSpan <= 60 else {
            taxiTask?.cancel()
            taxiTask = nil
            taxiBox = nil
            if !taxiways.isEmpty {
                taxiways = []
                publish(visible: true)
            }
            return
        }

        let box = TaxiwayBox(center: center, latSpan: latSpan, lonSpan: lonSpan)
        if let cached = taxiBox, cached.contains(box), !taxiways.isEmpty { return }
        if taxiBox?.key == box.key, taxiTask != nil { return }
        taxiBox = box
        taxiTask?.cancel()
        taxiTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 500_000_000)
            guard !Task.isCancelled else { return }
            let paths = await TaxiwayClient.shared.taxiways(in: box)
            guard !Task.isCancelled, let self else { return }
            self.taxiways = paths
            // Clear the in-flight marker so a transient failure or a later pan
            // can retry this box once the client's cooldown expires.
            self.taxiTask = nil
            self.publish(visible: true)
        }
    }

    private func publish(visible: Bool) {
        token += 1
        snapshot = AirportDiagramSnapshot(
            runways: runways,
            taxiways: taxiways,
            labels: labels,
            visible: visible,
            token: token
        )
    }
}
