import CoreLocation
import Foundation

/// The phone's compass. The scope's top bar reads what the phone is pointed
/// at, and the AR camera uses a true sample to trim its north reference.
///
/// Heading updates need location services to be enabled; true heading needs
/// authorisation. Until then the service simply has no value, and the UI shows
/// an empty instrument rather than inventing a direction.
final class HeadingService: NSObject, ObservableObject {
    /// Smoothed heading in degrees clockwise from north. True when the phone
    /// has a location fix, otherwise magnetic. Nil until the first sample.
    @Published private(set) var heading: Double?
    /// The last unsmoothed true sample, for the AR north correction.
    @Published private(set) var trueSample: Double?
    @Published private(set) var accuracy: Double?
    @Published private(set) var isTrueHeading = false
    /// Changes once per accepted sample, so consumers can apply each fix once.
    @Published private(set) var sampleID = 0

    private let manager = CLLocationManager()
    private var running = false

    override init() {
        super.init()
        manager.delegate = self
        // Fine enough for a degree readout, coarse enough not to wake the
        // compass for every fraction of a degree of hand shake.
        manager.headingFilter = 0.5
        manager.headingOrientation = .portrait
        // True heading needs location updates on this manager. A coarse fix is
        // plenty for magnetic declination, and a distance filter keeps it from
        // becoming a second full-rate location stream.
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        manager.distanceFilter = 1_000
    }

    var isAvailable: Bool { CLLocationManager.headingAvailable() }

    func start() {
        guard !running else { return }
        running = true
        // Never let a compass readout be the thing that throws up a location
        // prompt. The top-bar chip asks explicitly, and granting permission
        // starts heading updates from the delegate below.
        guard isAuthorized else {
            clear()
            return
        }
        manager.startUpdatingLocation()
        manager.startUpdatingHeading()
    }

    /// True when location access lets this service produce a true heading.
    var isAuthorized: Bool {
        manager.authorizationStatus == .authorizedWhenInUse
            || manager.authorizationStatus == .authorizedAlways
    }

    var isDenied: Bool {
        manager.authorizationStatus == .denied
            || manager.authorizationStatus == .restricted
    }

    func stop() {
        guard running else { return }
        running = false
        manager.stopUpdatingHeading()
        manager.stopUpdatingLocation()
        clear()
    }

    private func clear() {
        heading = nil
        trueSample = nil
        accuracy = nil
        isTrueHeading = false
    }

    private func accept(trueDegrees: Double, magneticDegrees: Double, accuracy: Double) {
        guard running, accuracy >= 0 else { return }

        let usesTrue = trueDegrees >= 0
        let value = usesTrue ? trueDegrees : magneticDegrees
        guard value.isFinite, value >= 0 else { return }

        let normalized = Self.normalize(value)
        if let current = heading {
            // A shortest-path blend: 359° to 1° must move two degrees, not 358.
            let delta = Self.shortestDelta(normalized - current)
            heading = Self.normalize(current + delta * 0.32)
        } else {
            heading = normalized
        }

        trueSample = usesTrue ? normalized : nil
        isTrueHeading = usesTrue
        self.accuracy = accuracy
        sampleID &+= 1
    }

    static func normalize(_ degrees: Double) -> Double {
        guard degrees.isFinite else { return 0 }
        let value = degrees.truncatingRemainder(dividingBy: 360)
        return value < 0 ? value + 360 : value
    }

    /// The signed shortest turn from 0 to `degrees`, in -180...180.
    static func shortestDelta(_ degrees: Double) -> Double {
        var value = normalize(degrees)
        if value > 180 { value -= 360 }
        return value
    }

    static func cardinal(_ heading: Double) -> String {
        let index = Int((normalize(heading) / 22.5).rounded()) % 16
        return cardinals[index]
    }

    private static let cardinals = [
        "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
        "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
    ]
}

extension HeadingService: CLLocationManagerDelegate {
    func locationManager(_ manager: CLLocationManager, didUpdateHeading newHeading: CLHeading) {
        // CLHeading is only valid for the callback; copy what is needed before
        // hopping to the main queue to publish.
        let trueDegrees = newHeading.trueHeading
        let magneticDegrees = newHeading.magneticHeading
        let accuracy = newHeading.headingAccuracy
        DispatchQueue.main.async { [weak self] in
            self?.accept(
                trueDegrees: trueDegrees,
                magneticDegrees: magneticDegrees,
                accuracy: accuracy
            )
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard running else {
            if !isAuthorized { clear() }
            return
        }
        guard isAuthorized else {
            clear()
            manager.stopUpdatingHeading()
            manager.stopUpdatingLocation()
            return
        }
        // The first start may have run before the user granted location; a
        // second start is what begins true heading updates.
        manager.startUpdatingLocation()
        manager.startUpdatingHeading()
    }

    func locationManagerShouldDisplayHeadingCalibration(_ manager: CLLocationManager) -> Bool {
        // A modal figure-eight prompt in the middle of the scope is worse than
        // a few degrees of error; the instrument shows what it has.
        false
    }
}
