import Foundation

/// The orbital catalogue plus the positions it produces right now.
///
/// TLEs change a few times a day, so the element sets are cached on disk for
/// three hours and every marker is propagated on the phone with the bundled
/// SGP4 port. Nothing here talks to a keyed service: the catalogues are
/// CelesTrak's public groups, the same ones the web app uses.
@MainActor
final class SatelliteStore: ObservableObject {
    @Published private(set) var satellites: [Satellite] = []
    @Published private(set) var updatedAt: Date?
    @Published private(set) var errorText: String?
    @Published private(set) var isLoading = false

    static let cacheLifetime: TimeInterval = 3 * 60 * 60

    private struct Entry {
        let name: String
        let norad: Int
        let group: SatelliteGroup
        let sgp4: SGP4
    }

    private var catalog: [Entry] = []
    private var catalogDate: Date?
    private var lastAttempt: Date?
    private let cacheURL: URL

    private static let base = "https://celestrak.org/NORAD/elements/gp.php?GROUP=%@&FORMAT=tle"
    private static let stationNames: Set<String> = ["ISS (ZARYA)", "CSS (TIANHE)", "TIANGONG"]
    private static let debrisTokens = ["R/B", "DEB", "AKM", "MOTOR", "ROCKET"]

    init() {
        let directory = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        cacheURL = directory.appendingPathComponent("skyward-tle.json")
        loadCache()
        if !catalog.isEmpty { propagateAll() }
    }

    var isEmpty: Bool { satellites.isEmpty }

    func satellites(in groups: Set<SatelliteGroup>) -> [Satellite] {
        satellites.filter { groups.contains($0.group) }
    }

    func satellite(norad: Int) -> Satellite? {
        satellites.first { $0.norad == norad }
    }

    func count(in group: SatelliteGroup) -> Int {
        satellites.reduce(0) { $0 + ($1.group == group ? 1 : 0) }
    }

    // MARK: Refresh

    /// Fetch when the catalogue is missing or older than three hours.
    func refreshIfNeeded() async {
        guard !isLoading else { return }
        if catalog.isEmpty || Date().timeIntervalSince(catalogDate ?? .distantPast) > Self.cacheLifetime {
            await refresh()
        } else {
            propagateAll()
        }
    }

    func refresh() async {
        guard !isLoading else { return }
        // A failed fetch is not worth hammering: retry at most once a minute.
        if let lastAttempt, Date().timeIntervalSince(lastAttempt) < 60 { return }
        lastAttempt = Date()
        isLoading = true
        defer { isLoading = false }

        var texts: [SatelliteGroup: String] = [:]
        var failures: [String] = []

        await withTaskGroup(of: (SatelliteGroup, Result<String, Error>).self) { taskGroup in
            for catalogue in SatelliteGroup.allCases {
                taskGroup.addTask { (catalogue, await Self.fetch(catalogue)) }
            }
            for await (catalogue, result) in taskGroup {
                switch result {
                case .success(let text): texts[catalogue] = text
                case .failure(let error): failures.append(Self.describe(error))
                }
            }
        }

        var parsed: [Entry] = []
        var seen = Set<Int>()
        for group in SatelliteGroup.allCases {
            guard let text = texts[group] else { continue }
            for line in Self.parse(text, group: group) {
                guard !seen.contains(line.norad), let sgp4 = SGP4(line1: line.l1, line2: line.l2) else { continue }
                seen.insert(line.norad)
                parsed.append(Entry(name: line.name, norad: line.norad, group: group, sgp4: sgp4))
            }
        }

        guard !parsed.isEmpty else {
            errorText = failures.first ?? "CelesTrak returned no usable elements"
            if !catalog.isEmpty { propagateAll() }
            return
        }

        parsed.sort { lhs, rhs in
            if lhs.group != rhs.group { return lhs.group == .stations }
            return lhs.name < rhs.name
        }
        catalog = parsed
        catalogDate = Date()
        errorText = failures.isEmpty ? nil : failures.joined(separator: " · ")
        saveCache(texts: texts)
        propagateAll()
    }

    /// Move every marker to "now". Cheap enough to run every few seconds.
    func propagateAll() {
        guard !catalog.isEmpty else { return }
        let now = Date()
        let jd = SGP4.julianDate(from: now)
        let theta = SGP4.gstime(julianDate: jd)
        var output: [Satellite] = []
        output.reserveCapacity(catalog.count)

        for entry in catalog {
            guard let state = entry.sgp4.propagate(julianDate: jd) else { continue }
            let point = state.subPoint(gstime: theta)
            let altitudeKm = state.altitudeKilometres
            output.append(
                Satellite(
                    norad: entry.norad,
                    name: entry.name,
                    kind: Self.kind(name: entry.name, group: entry.group),
                    group: entry.group,
                    latitude: point.latitude * 180 / .pi,
                    longitude: point.longitude * 180 / .pi,
                    altitudeMeters: altitudeKm * 1000,
                    velocityMPS: state.speedKilometresPerSecond * 1000,
                    orbit: Self.orbitName(altitudeKm),
                    periodMinutes: entry.sgp4.periodMinutes,
                    inclinationDegrees: entry.sgp4.inclinationRadians * 180 / .pi
                )
            )
        }

        output.sort { lhs, rhs in
            if lhs.kind != rhs.kind {
                if lhs.kind == "Space station" { return true }
                if rhs.kind == "Space station" { return false }
            }
            if lhs.group != rhs.group { return lhs.group == .stations }
            return lhs.name < rhs.name
        }
        satellites = output
        updatedAt = catalogDate
    }

    // MARK: Catalogue fetch + parse

    private static func fetch(_ group: SatelliteGroup) async -> Result<String, Error> {
        guard let url = URL(string: String(format: base, group.catalogue)) else {
            return .failure(SatelliteError.badURL)
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 25
        request.setValue("Skyward-iOS/1.0 (live ATC radar app)", forHTTPHeaderField: "User-Agent")
        request.setValue("text/plain,*/*", forHTTPHeaderField: "Accept")
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, (200 ..< 300).contains(http.statusCode) else {
                return .failure(SatelliteError.unreachable)
            }
            guard let text = String(data: data, encoding: .utf8), text.contains("1 ") else {
                return .failure(SatelliteError.unreachable)
            }
            return .success(text)
        } catch {
            return .failure(error)
        }
    }

    private struct Line {
        let name: String
        let l1: String
        let l2: String
        let norad: Int
    }

    private static func parse(_ text: String, group: SatelliteGroup) -> [Line] {
        // CelesTrak serves CRLF, and Swift treats "\r\n" as one grapheme, so
        // splitting on "\n"/"\r" characters would leave the file as a single
        // line. `isNewline` matches the combined cluster.
        let lines = text
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }

        var output: [Line] = []
        var index = 0
        while index + 2 < lines.count {
            let name = lines[index]
            let l1 = lines[index + 1]
            let l2 = lines[index + 2]
            guard !name.hasPrefix("1 "), !name.hasPrefix("2 "),
                  l1.hasPrefix("1 "), l2.hasPrefix("2 ")
            else {
                index += 1
                continue
            }
            index += 3

            let upper = name.uppercased()
            if debrisTokens.contains(where: { upper.contains($0) }) { continue }
            if group == .stations, !stationNames.contains(upper) { continue }
            guard let norad = Int(l1.dropFirst(2).prefix(5).trimmingCharacters(in: .whitespaces)) else {
                continue
            }
            output.append(Line(name: name, l1: l1, l2: l2, norad: norad))
        }
        return output
    }

    // MARK: Classification

    private static func kind(name: String, group: SatelliteGroup) -> String {
        let upper = name.uppercased()
        if group == .stations { return stationNames.contains(upper) ? "Space station" : "Satellite" }
        if group == .navigation { return "Navigation" }
        if upper.contains("STARLINK") { return "Starlink" }
        if upper.contains("ONEWEB") { return "OneWeb" }
        if ["GPS", "NAVSTAR", "GLONASS", "GALILEO", "BEIDOU"].contains(where: { upper.contains($0) }) {
            return "Navigation"
        }
        if ["NOAA", "METEOR", "GOES", "HIMAWARI", "SUOMI", "FENGYUN"].contains(where: { upper.contains($0) }) {
            return "Weather"
        }
        if ["HUBBLE", "HST", "XMM", "CHANDRA", "SWIFT", "FERMI"].contains(where: { upper.contains($0) }) {
            return "Science"
        }
        return "Satellite"
    }

    private static func orbitName(_ altitudeKm: Double) -> String {
        if altitudeKm < 2000 { return "LEO" }
        if altitudeKm < 35000 { return "MEO" }
        return "GEO"
    }

    private static func describe(_ error: Error) -> String {
        if let error = error as? SatelliteError { return error.message }
        return "CelesTrak unreachable"
    }

    // MARK: Disk cache

    private struct CacheFile: Codable {
        let fetchedAt: Double
        let groups: [String: String]
    }

    private func loadCache() {
        guard let data = try? Data(contentsOf: cacheURL),
              let file = try? JSONDecoder().decode(CacheFile.self, from: data)
        else { return }

        var entries: [Entry] = []
        var seen = Set<Int>()
        for group in SatelliteGroup.allCases {
            guard let text = file.groups[group.catalogue] else { continue }
            for line in Self.parse(text, group: group) {
                guard !seen.contains(line.norad), let sgp4 = SGP4(line1: line.l1, line2: line.l2) else { continue }
                seen.insert(line.norad)
                entries.append(Entry(name: line.name, norad: line.norad, group: group, sgp4: sgp4))
            }
        }
        entries.sort { lhs, rhs in
            if lhs.group != rhs.group { return lhs.group == .stations }
            return lhs.name < rhs.name
        }
        catalog = entries
        catalogDate = Date(timeIntervalSince1970: file.fetchedAt)
    }

    private func saveCache(texts: [SatelliteGroup: String]) {
        var groups: [String: String] = [:]
        for group in SatelliteGroup.allCases {
            if let text = texts[group] { groups[group.catalogue] = text }
        }
        let file = CacheFile(fetchedAt: (catalogDate ?? Date()).timeIntervalSince1970, groups: groups)
        guard let data = try? JSONEncoder().encode(file) else { return }
        try? data.write(to: cacheURL, options: .atomic)
    }
}

enum SatelliteError: Error {
    case badURL
    case unreachable

    var message: String {
        switch self {
        case .badURL: return "CelesTrak catalogue URL is invalid"
        case .unreachable: return "CelesTrak unreachable"
        }
    }
}
