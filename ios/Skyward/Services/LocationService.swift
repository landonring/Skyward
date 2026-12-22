import CoreLocation
import Foundation

final class LocationService: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var coordinate: CLLocationCoordinate2D?
    @Published private(set) var status: CLAuthorizationStatus = .notDetermined

    private let manager = CLLocationManager()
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

    /// The map's locate button has a short window to find the same precise fix
    /// MapKit draws its user dot from.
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
        manager.desiredAccuracy = wantsCloseUp ? kCLLocationAccuracyBest : kCLLocationAccuracyKilometer
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        status = manager.authorizationStatus
        if status == .authorizedWhenInUse || status == .authorizedAlways {
            applyAccuracy()
            manager.startUpdatingLocation()
        } else {
            // A revoked permission must not leave the scope anchored to the
            // last fix.
            coordinate = nil
            manager.stopUpdatingLocation()
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let location = locations.last, location.horizontalAccuracy >= 0 else { return }
        coordinate = location.coordinate
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
