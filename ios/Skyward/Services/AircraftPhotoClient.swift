import UIKit

/// A real photograph of an airframe, or a representative photo of its type.
struct AircraftPhoto: Equatable {
    enum Kind: String {
        case airframe
        case type
    }

    let url: URL
    let kind: Kind
    let source: String
    let photographer: String?
    let link: URL?
    let license: String?
}

/// Looks up a photo of the exact airframe on Planespotters (by ICAO hex, then
/// registration) and falls back to a Commons photo of the type. Both sources
/// are free and key-less, and both carry the credit the UI must show. This is
/// the same order and wording as the desktop backend's `photos.py`.
@MainActor
final class AircraftPhotoClient {
    static let shared = AircraftPhotoClient()

    private var photos: [String: AircraftPhoto] = [:]
    /// Recent misses, so reopenning the same sheet does not repeat three
    /// requests inside a minute, while a later open can still find one.
    private var misses: [String: Date] = [:]
    private let images = NSCache<NSURL, UIImage>()
    private let session: URLSession

    private init() {
        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 20
        config.requestCachePolicy = .returnCacheDataElseLoad
        session = URLSession(configuration: config)
        images.countLimit = 40
    }

    func photo(for aircraft: Aircraft) async -> AircraftPhoto? {
        if let cached = photos[aircraft.hex] { return cached }
        if let missed = misses[aircraft.hex], Date().timeIntervalSince(missed) < 120 { return nil }

        var found: AircraftPhoto?
        let hex = aircraft.hex.lowercased()
        if hex.count == 6, hex.allSatisfy(\.isHexDigit) {
            found = await planespotters(kind: "hex", value: hex)
        }
        if found == nil, let registration = aircraft.registration, !registration.isEmpty {
            found = await planespotters(kind: "reg", value: registration.uppercased())
        }
        if found == nil, let type = aircraft.typeName ?? aircraft.typeCode {
            found = await commons(type: type)
        }

        // Cache hits for the session. A miss may be a transient network or
        // rate-limit reply, so it is only remembered briefly; a later open can
        // try the sources again.
        if let found {
            photos[aircraft.hex] = found
        } else {
            if misses.count > 200 { misses.removeAll() }
            misses[aircraft.hex] = Date()
        }
        return found
    }

    func image(for photo: AircraftPhoto) async -> UIImage? {
        if let cached = images.object(forKey: photo.url as NSURL) { return cached }
        var request = URLRequest(url: photo.url)
        request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let image = UIImage(data: data)
        else { return nil }
        images.setObject(image, forKey: photo.url as NSURL)
        return image
    }

    // MARK: Sources

    private func planespotters(kind: String, value: String) async -> AircraftPhoto? {
        guard let encoded = value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let url = URL(string: "https://api.planespotters.net/pub/photos/\(kind)/\(encoded)"),
              let root = await json(url),
              let list = root["photos"] as? [[String: Any]],
              let first = list.first
        else { return nil }

        let large = first["thumbnail_large"] as? [String: Any]
        let small = first["thumbnail"] as? [String: Any]
        guard let source = (large?["src"] as? String) ?? (small?["src"] as? String),
              let photoURL = URL(string: source)
        else { return nil }

        return AircraftPhoto(
            url: photoURL,
            kind: .airframe,
            source: "Planespotters.net",
            photographer: strip(first["photographer"]),
            link: (first["link"] as? String).flatMap(URL.init(string:)),
            license: nil
        )
    }

    private func commons(type: String) async -> AircraftPhoto? {
        let term = type.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else { return nil }

        var components = URLComponents(string: "https://commons.wikimedia.org/w/api.php")
        components?.queryItems = [
            URLQueryItem(name: "action", value: "query"),
            URLQueryItem(name: "format", value: "json"),
            URLQueryItem(name: "formatversion", value: "2"),
            URLQueryItem(name: "generator", value: "search"),
            URLQueryItem(name: "gsrsearch", value: "filetype:bitmap \(term) aircraft"),
            URLQueryItem(name: "gsrnamespace", value: "6"),
            URLQueryItem(name: "gsrlimit", value: "4"),
            URLQueryItem(name: "prop", value: "imageinfo"),
            URLQueryItem(name: "iiprop", value: "url|extmetadata"),
            URLQueryItem(name: "iiurlwidth", value: "1000"),
        ]
        guard let url = components?.url, let root = await json(url),
              let query = root["query"] as? [String: Any],
              let pages = query["pages"] as? [[String: Any]]
        else { return nil }

        for page in pages {
            guard let info = (page["imageinfo"] as? [[String: Any]])?.first,
                  let source = (info["thumburl"] as? String) ?? (info["url"] as? String),
                  let photoURL = URL(string: source)
            else { continue }
            let ext = photoURL.pathExtension.lowercased()
            guard ["jpg", "jpeg", "png", "webp"].contains(ext) else { continue }

            let meta = info["extmetadata"] as? [String: Any]
            return AircraftPhoto(
                url: photoURL,
                kind: .type,
                source: "Wikimedia Commons",
                photographer: strip((meta?["Artist"] as? [String: Any])?["value"]),
                link: (info["descriptionurl"] as? String).flatMap(URL.init(string:)),
                license: strip((meta?["LicenseShortName"] as? [String: Any])?["value"])
            )
        }
        return nil
    }

    private func json(_ url: URL) async -> [String: Any]? {
        var request = URLRequest(url: url)
        request.setValue(Self.userAgent, forHTTPHeaderField: "User-Agent")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let object = try? JSONSerialization.jsonObject(with: data),
              let root = object as? [String: Any]
        else { return nil }
        return root
    }

    /// Commons metadata arrives as small HTML snippets.
    private func strip(_ value: Any?) -> String? {
        guard let text = value as? String else { return nil }
        let clean = text
            .replacingOccurrences(of: "<[^>]+>", with: "", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return nil }
        return String(clean.prefix(80))
    }

    /// Planespotters asks for a User-Agent with a way to reach the operator; the
    /// project's public site is that contact, exactly as the desktop backend.
    private static let userAgent = "Skyward/1.0 (iOS; +https://skyward.landonringeisen.workers.dev)"
}
