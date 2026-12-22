import MapKit

/// A dark raster basemap for night use.
///
/// Esri's World Dark Gray canvas is a keyless, near-black street map — the same
/// public ArcGIS tile service the desktop app already uses for its imagery
/// basemap. It replaces Apple's map content entirely so no bright roads or
/// labels bleed through; when it cannot be reached the scope falls back to the
/// muted Apple basemap it has always used.
final class NightTileOverlay: MKTileOverlay {
    init() {
        super.init(urlTemplate: Self.template)
        canReplaceMapContent = true
        tileSize = CGSize(width: 256, height: 256)
        minimumZ = 0
        maximumZ = 16
    }

    private static let template =
        "https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}"

    override func url(forTilePath path: MKTileOverlayPath) -> URL {
        // ArcGIS MapServer paths are z/y/x, not z/x/y.
        let url = "https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/\(path.z)/\(path.y)/\(path.x)"
        return URL(string: url) ?? super.url(forTilePath: path)
    }
}

enum TileLayer {
    /// Attribution is a condition of using these tiles; the scope renders it
    /// underneath the map whenever the night layer is showing.
    static let attribution = "Esri, HERE, Garmin, © OpenStreetMap contributors"

    private static var cached: Bool?

    /// Probe one tile so a dead network does not leave the scope black.
    static func nightTilesAvailable() async -> Bool {
        if let cached { return cached }
        guard let url = URL(string: "https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/3/3/2") else {
            return false
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 8
        request.setValue("Skyward-iOS/1.0", forHTTPHeaderField: "User-Agent")
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let ok = (response as? HTTPURLResponse).map { (200 ..< 300).contains($0.statusCode) } ?? false
            let result = ok && data.count > 500
            cached = result
            return result
        } catch {
            cached = false
            return false
        }
    }
}
