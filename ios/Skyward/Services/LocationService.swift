import CoreLocation
import Foundation

final class LocationService: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var coordinate: CLLocationCoordinate2D?
    /// Metres above sea level, used by AR to place aircraft at the right
    /// height above the phone's horizon.
    @Published private(set) var altitude: Double?
    @Published private(set) var status: CLAuthorizationStatus = .notDetermined

    private let manager = CLLocationManager()
    /// Set while the AR scope is open, so a permission granted mid-session
    /// starts delivering the tighter fix instead of the radar's coarse one.
    private var wantsPrecise = false
    /// A short, best-accuracy refinement after the map's locate tap. The map
    /// dot uses the system's precise fix, so a kilometre-accuracy centre would
    /// visibly miss it at the close-up zoom.
    private var wantsCloseUp = false

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
        status = manager.authorizationStatus
        if status == .authorizedWhenInUse || status == .authorizedAlways {
            manager.startUpdatingLocation()
        }
    }

    var isDenied: Bool {
        status == .denied || status == .restricted
    }

    func request() {
        manager.requestWhenInUseAuthorization()
    }

    /// AR points at nearby aircraft, where a kilometre of position error is
    /// several degrees of bearing error. Ask for a tighter fix only while the
    /// AR scope is open, then put the radar's cheaper setting back.
    func beginPreciseUpdates() {
        wantsPrecise = true
        guard status == .authorizedWhenInUse || status == .authorizedAlways else { return }
        applyAccuracy()
        manager.startUpdatingLocation()
    }

    func endPreciseUpdates() {
        wantsPrecise = false
        applyAccuracy()
    }

    /// The map's locate button has a short window to find the same precise fix
    /// MapKit draws its user dot from. Highest accuracy wins if AR is also open.
    func beginCloseUpUpdates() {
        wantsCloseUp = true
        guard status == .authorizedWhenInUse || status == .authorizedAlways else { return }
        applyAccuracy()
        manager.startUpdatingLocation()
    }

    func endCloseUpUpdates() {
        wantsCloseUp = false
        applyAccuracy()
    }

    private func applyAccuracy() {
        if wantsCloseUp {
            manager.desiredAccuracy = kCLLocationAccuracyBest
        } else if wantsPrecise {
            manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        } else {
            manager.desiredAccuracy = kCLLocationAccuracyKilometer
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        status = manager.authorizationStatus
        if status == .authorizedWhenInUse || status == .authorizedAlways {
            applyAccuracy()
            manager.startUpdatingLocation()
        } else {
            // A revoked permission must not leave the scope (or the AR sky)
            // anchored to the last fix.
            coordinate = nil
            altitude = nil
            manager.stopUpdatingLocation()
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last, location.horizontalAccuracy >= 0 else { return }
        coordinate = location.coordinate
        if location.verticalAccuracy >= 0 {
            altitude = location.altitude
        }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
