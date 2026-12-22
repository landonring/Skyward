import CoreLocation
import Foundation
import simd

/// One live contact placed relative to the phone for the AR scope.
struct ARTarget: Identifiable, Equatable {
    let aircraft: Aircraft
    /// True bearing from the phone, degrees clockwise from north.
    let bearing: Double
    /// Degrees above the horizon. Negative means below it.
    let elevation: Double
    /// Straight-line ground distance in metres.
    let distance: Double

    var id: String { aircraft.hex }
}

struct ARTargetBatch {
    let targets: [ARTarget]
    let totalInRange: Int
}

/// The spherical maths behind the AR scope. Kept free of ARKit so it can be
/// reasoned about (and checked) on its own.
enum ARGeometry {
    /// How far the AR scope looks. Far enough for overflying jets, close enough
    /// that a marker means something when you point at it.
    static let rangeNM = 40.0
    static var rangeMeters: Double { rangeNM * 1852 }

    /// The direction the AR camera looks, in ARKit's gravity-and-heading world
    /// (-Z north, +X east). Already a true bearing.
    static func cameraBearing(transform: simd_float4x4) -> Double {
        let forward = -SIMD3<Float>(
            transform.columns.2.x,
            transform.columns.2.y,
            transform.columns.2.z
        )
        return HeadingService.normalize(
            atan2(Double(forward.x), Double(-forward.z)) * 180 / .pi
        )
    }

    /// Initial great-circle bearing from `origin` to `point`.
    static func bearing(
        from origin: CLLocationCoordinate2D,
        to point: CLLocationCoordinate2D
    ) -> Double {
        let lat1 = origin.latitude * .pi / 180
        let lat2 = point.latitude * .pi / 180
        let dLon = (point.longitude - origin.longitude) * .pi / 180

        let y = sin(dLon) * cos(lat2)
        let x = cos(lat1) * sin(lat2) - sin(lat1) * cos(lat2) * cos(dLon)
        return HeadingService.normalize(atan2(y, x) * 180 / .pi)
    }

    static func distance(
        from origin: CLLocationCoordinate2D,
        to point: CLLocationCoordinate2D
    ) -> Double {
        let lat1 = origin.latitude * .pi / 180
        let lat2 = point.latitude * .pi / 180
        let dLat = lat2 - lat1
        let dLon = (point.longitude - origin.longitude) * .pi / 180

        let a = sin(dLat / 2) * sin(dLat / 2)
            + cos(lat1) * cos(lat2) * sin(dLon / 2) * sin(dLon / 2)
        return 2 * 6_371_000 * atan2(sqrt(a), sqrt(max(0, 1 - a)))
    }

    /// The angle above the true horizon. Aircraft altitude and field elevation
    /// are both feet above mean sea level.
    static func elevation(
        altitudeFeet: Double,
        originFeet: Double,
        horizontalMeters: Double
    ) -> Double {
        guard horizontalMeters > 0.5 else { return 90 }
        let height = (altitudeFeet - originFeet) * 0.3048
        return atan2(height, horizontalMeters) * 180 / .pi
    }

    /// Dead-reckons a contact forward from its last reported position. ADS-B
    /// positions can be ten seconds old by the time they reach the phone, which
    /// at cruise is more than a kilometre — enough to miss by a hand's width
    /// in AR. Capped so a stale contact never flies across the sky.
    static func advanced(
        _ aircraft: Aircraft,
        seconds: Double
    ) -> (latitude: Double, longitude: Double, altitudeFeet: Double?) {
        let dt = min(max(seconds, 0), 30)
        let knots = min(max(Double(aircraft.groundSpeed ?? 0), 0), 700)
        let speed = knots * 0.514444
        let track = (aircraft.track ?? 0) * .pi / 180

        let latitude = aircraft.latitude + (speed * cos(track) * dt) / 111_320
        let lonScale = max(cos(aircraft.latitude * .pi / 180), 0.05)
        var longitude = aircraft.longitude + (speed * sin(track) * dt) / (111_320 * lonScale)
        while longitude > 180 { longitude -= 360 }
        while longitude < -180 { longitude += 360 }

        var altitude = aircraft.altitude.map(Double.init)
        if !aircraft.onGround, let base = altitude {
            let rate = min(max(Double(aircraft.verticalRate ?? 0), -6_000), 6_000)
            altitude = base + rate / 60 * dt
        }

        return (latitude, longitude, altitude)
    }

    /// Everything within the AR range, nearest first. `limit` bounds the work
    /// the camera has to project each frame; the count stays whole.
    static func targets(
        _ contacts: [Aircraft],
        origin: CLLocationCoordinate2D,
        originElevationFeet: Double,
        lastUpdate: Date?,
        now: Date = Date(),
        limit: Int = 90
    ) -> ARTargetBatch {
        let feedAge = lastUpdate.map { max(0, now.timeIntervalSince($0)) } ?? 0
        var inRange: [ARTarget] = []

        for aircraft in contacts {
            let age = feedAge + max(aircraft.seenPosition ?? 0, 0)
            let position = advanced(aircraft, seconds: age)
            let point = CLLocationCoordinate2D(
                latitude: position.latitude,
                longitude: position.longitude
            )
            let range = distance(from: origin, to: point)
            guard range <= rangeMeters, range > 12 else { continue }

            let altitude = position.altitudeFeet ?? originElevationFeet
            inRange.append(
                ARTarget(
                    aircraft: aircraft,
                    bearing: bearing(from: origin, to: point),
                    elevation: elevation(
                        altitudeFeet: aircraft.onGround ? originElevationFeet : altitude,
                        originFeet: originElevationFeet,
                        horizontalMeters: range
                    ),
                    distance: range
                )
            )
        }

        inRange.sort { $0.distance < $1.distance }
        return ARTargetBatch(
            targets: Array(inRange.prefix(limit)),
            totalInRange: inRange.count
        )
    }
}
