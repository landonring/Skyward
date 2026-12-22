import MapKit
import SwiftUI
import UIKit

/// A camera move requested by the app (range chips, "show on radar", follow).
struct CameraCommand: Equatable {
    let latitude: Double
    let longitude: Double
    let meters: Double
    let animated: Bool
    let token = UUID()

    static func == (lhs: CameraCommand, rhs: CameraCommand) -> Bool {
        lhs.token == rhs.token
    }
}

/// The scope itself: an MKMapView with a live range ring, one annotation view
/// per aircraft, the phone's own position, and — when enabled — a layer of
/// satellites propagated on the device.
///
/// The basemap is either a black CARTO raster tile layer (night) or Apple's
/// muted standard map (day / tile failure). Both keep the green scope language.
struct RadarMapView: UIViewRepresentable {
    let center: CLLocationCoordinate2D
    let rangeMeters: Double
    let aircraft: [Aircraft]
    let selectedHex: String?
    let home: Airport?
    let camera: CameraCommand?
    let followHex: String?
    let satellites: [Satellite]
    let selectedSatellite: Int?
    let nightTiles: Bool
    /// Glowing runway/taxiway pavement for the fields in view.
    let diagram: AirportDiagramSnapshot
    /// The range ring only means something on a local scope.
    let onSelect: (Aircraft) -> Void
    let onSelectSatellite: (Satellite) -> Void
    let onSelectAirport: (Airport) -> Void
    let onSpanChange: (Double) -> Void
    /// The visible box in degrees, so the worldwide sample can follow the map.
    let onViewportChange: (CLLocationCoordinate2D, Double, Double) -> Void

    func makeUIView(context: Context) -> MKMapView {
        let map = ScopeMapView()
        map.delegate = context.coordinator
        map.mapType = .mutedStandard
        map.overrideUserInterfaceStyle = .dark
        map.pointOfInterestFilter = .excludingAll
        map.showsCompass = false
        map.showsScale = false
        // The location dot is the default scope centre now, not a home field.
        map.showsUserLocation = true
        map.showsBuildings = false
        map.showsTraffic = false
        map.isPitchEnabled = false
        map.isRotateEnabled = true

        map.setRegion(
            MKCoordinateRegion(
                center: center,
                latitudinalMeters: max(rangeMeters * 2.4, 6_000),
                longitudinalMeters: max(rangeMeters * 2.4, 6_000)
            ),
            animated: false
        )
        context.coordinator.appliedCameraToken = camera?.token
        context.coordinator.desiredRegion = MKCoordinateRegion(
            center: center,
            latitudinalMeters: max(rangeMeters * 2.4, 6_000),
            longitudinalMeters: max(rangeMeters * 2.4, 6_000)
        )
        // MKMapView ignores a region set before it has a frame and then keeps
        // its default world view; this is the first moment the scope is real.
        map.onFirstLayout = { [weak map, weak coordinator = context.coordinator] in
            guard let map, let coordinator, let region = coordinator.desiredRegion else { return }
            map.setRegion(region, animated: false)
        }
        context.coordinator.syncTiles(on: map)
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.syncTiles(on: map)
        context.coordinator.syncAircraft(on: map)
        context.coordinator.syncSatellites(on: map)
        context.coordinator.syncHome(on: map)
        context.coordinator.syncAirports(on: map)
        context.coordinator.syncDiagram(on: map)
        context.coordinator.applyCamera(on: map)
    }

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    final class Coordinator: NSObject, MKMapViewDelegate {
        var parent: RadarMapView
        var appliedCameraToken: UUID?
        var appliedTiles = false
        var appliedTileAvailability = false
        private var tileOverlay: NightTileOverlay?
        private var annotations: [String: AircraftAnnotation] = [:]
        private var satelliteAnnotations: [Int: SatelliteAnnotation] = [:]
        private var airportAnnotations: [String: AirportAnnotation] = [:]
        private var airportSyncKey = ""
        private var homeAnnotation: HomeAnnotation?
        private var appliedDiagramToken: Int?
        private var diagramOverlays: [MKOverlay] = []
        private var diagramStyles: [ObjectIdentifier: DiagramStyle] = [:]
        private var runwayLabels: [RunwayLabelAnnotation] = []

        enum DiagramStyle {
            case runwayGlow
            case runwayHalo
            case runwayCore
            case taxiGlow
            case taxiCore
        }

        init(parent: RadarMapView) {
            self.parent = parent
        }

        // MARK: Sync

        func syncTiles(on map: MKMapView) {
            let wantsTiles = parent.nightTiles
            guard wantsTiles != appliedTiles else { return }
            appliedTiles = wantsTiles

            if let existing = tileOverlay {
                map.removeOverlay(existing)
                tileOverlay = nil
            }
            guard wantsTiles else { return }

            let overlay = NightTileOverlay()
            tileOverlay = overlay
            map.insertOverlay(overlay, at: 0, level: .aboveRoads)
        }

        func syncAircraft(on map: MKMapView) {
            let wanted = parent.aircraft
            let wantedHexes = Set(wanted.map(\.hex))

            for (hex, annotation) in annotations where !wantedHexes.contains(hex) {
                map.removeAnnotation(annotation)
                annotations.removeValue(forKey: hex)
            }

            for aircraft in wanted {
                if let existing = annotations[aircraft.hex] {
                    existing.coordinate = aircraft.coordinate
                    if let view = map.view(for: existing) as? AircraftAnnotationView {
                        view.configure(with: aircraft, selected: aircraft.hex == parent.selectedHex)
                    }
                } else {
                    let annotation = AircraftAnnotation(aircraft: aircraft)
                    annotations[aircraft.hex] = annotation
                    map.addAnnotation(annotation)
                }
            }

            if let selected = parent.selectedHex, let annotation = annotations[selected],
               let view = map.view(for: annotation) as? AircraftAnnotationView {
                view.configure(with: annotation.aircraft, selected: true)
            }
        }

        func syncSatellites(on map: MKMapView) {
            let wanted = parent.satellites
            let wantedIDs = Set(wanted.map(\.norad))

            for (norad, annotation) in satelliteAnnotations where !wantedIDs.contains(norad) {
                map.removeAnnotation(annotation)
                satelliteAnnotations.removeValue(forKey: norad)
            }

            for satellite in wanted {
                if let existing = satelliteAnnotations[satellite.norad] {
                    existing.coordinate = satellite.coordinate
                    if let view = map.view(for: existing) as? SatelliteAnnotationView {
                        view.configure(with: satellite, selected: satellite.norad == parent.selectedSatellite)
                    }
                } else {
                    let annotation = SatelliteAnnotation(satellite: satellite)
                    satelliteAnnotations[satellite.norad] = annotation
                    map.addAnnotation(annotation)
                }
            }
        }

        func syncHome(on map: MKMapView) {
            guard let home = parent.home else {
                if let existing = homeAnnotation {
                    map.removeAnnotation(existing)
                    homeAnnotation = nil
                }
                return
            }
            if let existing = homeAnnotation, existing.airport.ident == home.ident {
                existing.coordinate = home.coordinate
                (map.view(for: existing) as? HomeAnnotationView)?.configure(airport: home)
                return
            }
            if let existing = homeAnnotation {
                map.removeAnnotation(existing)
            }
            let annotation = HomeAnnotation(airport: home)
            homeAnnotation = annotation
            map.addAnnotation(annotation)
        }

        /// Every field in view gets a marker, thinned by zoom so a world view
        /// shows the large hubs instead of every grass strip. Rebuilt only when
        /// the camera settles, not on each five-second aircraft update.
        func syncAirports(on map: MKMapView) {
            let region = map.region
            let latSpan = abs(region.span.latitudeDelta)
            let lonSpan = abs(region.span.longitudeDelta)
            let center = region.center
            let homeIdent = parent.home?.ident ?? ""
            let key = String(
                format: "%.3f,%.3f,%.3f,%.3f,%@",
                center.latitude, center.longitude, latSpan, lonSpan, homeIdent
            )
            guard key != airportSyncKey else { return }
            airportSyncKey = key

            // Shared with the ground-diagram layer so a field can never have a
            // tower badge but no pavement under it.
            let wanted = AirportThinning.visible(
                center: center,
                latSpan: latSpan,
                lonSpan: lonSpan,
                excluding: homeIdent.isEmpty ? nil : homeIdent
            )
            let wantedIdents = Set(wanted.map(\.ident))

            for (ident, annotation) in airportAnnotations where !wantedIdents.contains(ident) {
                map.removeAnnotation(annotation)
                airportAnnotations.removeValue(forKey: ident)
            }

            for airport in wanted where airportAnnotations[airport.ident] == nil {
                let annotation = AirportAnnotation(airport: airport)
                airportAnnotations[airport.ident] = annotation
                map.addAnnotation(annotation)
            }
        }

        /// Rebuilds the glowing ground plan when the settled view changes.
        func syncDiagram(on map: MKMapView) {
            guard appliedDiagramToken != parent.diagram.token else { return }
            appliedDiagramToken = parent.diagram.token

            if !diagramOverlays.isEmpty {
                map.removeOverlays(diagramOverlays)
                diagramOverlays.removeAll()
            }
            diagramStyles.removeAll()
            if !runwayLabels.isEmpty {
                runwayLabels.forEach { map.removeAnnotation($0) }
                runwayLabels.removeAll()
            }

            let diagram = parent.diagram
            guard diagram.visible else { return }

            let runwayLines = diagram.runways.compactMap { runway -> MKPolyline? in
                var coordinates = [runway.le, runway.he]
                return MKPolyline(coordinates: &coordinates, count: 2)
            }
            let taxiLines = diagram.taxiways.compactMap { path -> MKPolyline? in
                guard path.points.count >= 2 else { return nil }
                var coordinates = path.points
                return MKPolyline(coordinates: &coordinates, count: coordinates.count)
            }

            add(style: .taxiGlow, lines: taxiLines, to: map)
            add(style: .taxiCore, lines: taxiLines, to: map)
            add(style: .runwayGlow, lines: runwayLines, to: map)
            add(style: .runwayHalo, lines: runwayLines, to: map)
            add(style: .runwayCore, lines: runwayLines, to: map)

            for label in diagram.labels {
                let annotation = RunwayLabelAnnotation(label: label)
                runwayLabels.append(annotation)
                map.addAnnotation(annotation)
            }
            updateRunwayHeadings(on: map)
        }

        /// One overlay per stroke pass, so all the pavement in the view costs
        /// five overlays instead of one per centreline.
        private func add(style: DiagramStyle, lines: [MKPolyline], to map: MKMapView) {
            guard !lines.isEmpty else { return }
            let multi = MKMultiPolyline(lines)
            diagramStyles[ObjectIdentifier(multi)] = style
            diagramOverlays.append(multi)
            map.addOverlay(multi, level: .aboveLabels)
        }

        /// The map can be rotated, so runway numbers are re-aligned to the
        /// screen heading whenever the camera turns.
        func updateRunwayHeadings(on map: MKMapView) {
            guard !runwayLabels.isEmpty else { return }
            let heading = map.camera.heading
            for annotation in runwayLabels {
                (map.view(for: annotation) as? RunwayLabelView)?
                    .setHeading(annotation.label.bearing - heading)
            }
        }

        /// The region the scope is meant to be showing. MKMapView drops a
        /// region set before it has a frame and then settles on its default
        /// world view, so this is kept around and re-applied when the map
        /// reports that it ended up somewhere else.
        var desiredRegion: MKCoordinateRegion?
        private var cameraRetries = 0
        private var didReportViewport = false

        func applyCamera(on map: MKMapView) {
            guard let camera = parent.camera else { return }
            guard camera.token != appliedCameraToken else { return }
            appliedCameraToken = camera.token
            cameraRetries = 0

            // Scope cameras stay wide, but the locate button deliberately asks
            // for a close-up. Keep a small floor for MapKit's own limit rather
            // than clamping that request back out to the old 6 km scope view.
            let meters = max(camera.meters, 300)
            let region = MKCoordinateRegion(
                center: CLLocationCoordinate2D(latitude: camera.latitude, longitude: camera.longitude),
                latitudinalMeters: meters,
                longitudinalMeters: meters
            )
            desiredRegion = region
            map.setRegion(region, animated: camera.animated)
        }

        // MARK: Delegate

        func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
            if annotation is MKUserLocation {
                return nil   // the default blue location dot
            }

            if let aircraft = annotation as? AircraftAnnotation {
                let identifier = "aircraft"
                let view = mapView.dequeueReusableAnnotationView(withIdentifier: identifier) as? AircraftAnnotationView
                    ?? AircraftAnnotationView(annotation: aircraft, reuseIdentifier: identifier)
                view.annotation = aircraft
                view.configure(with: aircraft.aircraft, selected: aircraft.hex == parent.selectedHex)
                return view
            }

            if let satellite = annotation as? SatelliteAnnotation {
                let identifier = "satellite"
                let view = mapView.dequeueReusableAnnotationView(withIdentifier: identifier) as? SatelliteAnnotationView
                    ?? SatelliteAnnotationView(annotation: satellite, reuseIdentifier: identifier)
                view.annotation = satellite
                view.configure(with: satellite.satellite, selected: satellite.norad == parent.selectedSatellite)
                return view
            }

            if let home = annotation as? HomeAnnotation {
                let identifier = "home"
                let view = mapView.dequeueReusableAnnotationView(withIdentifier: identifier) as? HomeAnnotationView
                    ?? HomeAnnotationView(annotation: home, reuseIdentifier: identifier)
                view.annotation = home
                view.configure(airport: home.airport)
                return view
            }

            if let label = annotation as? RunwayLabelAnnotation {
                let identifier = "runway-label"
                let view = mapView.dequeueReusableAnnotationView(withIdentifier: identifier) as? RunwayLabelView
                    ?? RunwayLabelView(annotation: label, reuseIdentifier: identifier)
                view.annotation = label
                view.configure(
                    text: label.label.text,
                    heading: label.label.bearing - mapView.camera.heading
                )
                return view
            }

            if let airport = annotation as? AirportAnnotation {
                let identifier = "airport"
                let view = mapView.dequeueReusableAnnotationView(withIdentifier: identifier) as? AirportAnnotationView
                    ?? AirportAnnotationView(annotation: airport, reuseIdentifier: identifier)
                view.annotation = airport
                let span = abs(mapView.region.span.latitudeDelta)
                let showsLabel: Bool
                switch airport.airport.size {
                case 1: showsLabel = span < 25
                case 2: showsLabel = span < 6
                default: showsLabel = span < 1.6
                }
                view.configure(airport: airport.airport, showsLabel: showsLabel)
                return view
            }

            return nil
        }

        func mapView(_ mapView: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
            if let style = diagramStyles[ObjectIdentifier(overlay)],
               let multi = overlay as? MKMultiPolyline {
                let renderer = MKMultiPolylineRenderer(multiPolyline: multi)
                switch style {
                case .taxiGlow:
                    renderer.strokeColor = UIColor(Theme.green).withAlphaComponent(0.10)
                    renderer.lineWidth = 6
                case .taxiCore:
                    renderer.strokeColor = UIColor(Theme.green).withAlphaComponent(0.55)
                    renderer.lineWidth = 1.3
                case .runwayGlow:
                    renderer.strokeColor = UIColor(Theme.green).withAlphaComponent(0.10)
                    renderer.lineWidth = 13
                case .runwayHalo:
                    renderer.strokeColor = UIColor(Theme.green).withAlphaComponent(0.22)
                    renderer.lineWidth = 7
                case .runwayCore:
                    renderer.strokeColor = UIColor(red: 0.92, green: 1, blue: 0.95, alpha: 0.95)
                    renderer.lineWidth = 2.6
                }
                renderer.lineCap = .round
                renderer.lineJoin = .round
                return renderer
            }

            if let tiles = overlay as? MKTileOverlay {
                let renderer = MKTileOverlayRenderer(tileOverlay: tiles)
                return renderer
            }
            return MKOverlayRenderer(overlay: overlay)
        }

        func mapView(_ mapView: MKMapView, didSelect annotation: MKAnnotation) {
            defer { mapView.deselectAnnotation(annotation, animated: false) }

            if let aircraft = annotation as? AircraftAnnotation {
                parent.onSelect(aircraft.aircraft)
                return
            }
            if let satellite = annotation as? SatelliteAnnotation {
                parent.onSelectSatellite(satellite.satellite)
                return
            }
            if let airport = annotation as? AirportAnnotation {
                parent.onSelectAirport(airport.airport)
                return
            }
            if let home = annotation as? HomeAnnotation {
                parent.onSelectAirport(home.airport)
            }
        }

        func mapViewDidChangeVisibleRegion(_ mapView: MKMapView) {
            updateRunwayHeadings(on: mapView)
        }

        func mapView(_ mapView: MKMapView, regionDidChangeAnimated animated: Bool) {
            // If the scope landed far wider than the camera asked for, the
            // region was dropped mid-layout — put it back a couple of times.
            if let desired = desiredRegion {
                let current = abs(mapView.region.span.latitudeDelta)
                let wanted = abs(desired.span.latitudeDelta)
                if current > wanted * 2.5, cameraRetries < 4 {
                    cameraRetries += 1
                    mapView.setRegion(desired, animated: false)
                    return
                }
                if current <= wanted * 2.5 {
                    desiredRegion = nil
                }
            }

            let region = mapView.region
            let spanNM = region.span.latitudeDelta * 60
            parent.onSpanChange(spanNM)
            syncAirports(on: mapView)
            updateRunwayHeadings(on: mapView)

            // The very first report can be the map's default world view, before
            // the camera has been applied; sampling that box would sweep the
            // wrong hemisphere. The next report is the real one.
            if !didReportViewport, let camera = parent.camera {
                didReportViewport = true
                if spanNM > camera.meters / 1852 * 3 { return }
            }
            parent.onViewportChange(region.center, region.span.latitudeDelta, region.span.longitudeDelta)
        }
    }
}

// MARK: - Map view

/// MKMapView silently discards a region applied while its bounds are still
/// zero, which is the state SwiftUI hands it on the first update. Reporting the
/// first real layout lets the scope apply its camera at a usable moment.
final class ScopeMapView: MKMapView {
    var onFirstLayout: (() -> Void)?
    private var laidOut = false

    override func layoutSubviews() {
        super.layoutSubviews()
        guard !laidOut, bounds.width > 0, bounds.height > 0 else { return }
        laidOut = true
        onFirstLayout?()
    }
}

// MARK: - Annotations

final class AircraftAnnotation: NSObject, MKAnnotation {
    let hex: String
    let aircraft: Aircraft
    @objc dynamic var coordinate: CLLocationCoordinate2D

    init(aircraft: Aircraft) {
        self.hex = aircraft.hex
        self.aircraft = aircraft
        self.coordinate = aircraft.coordinate
    }
}

final class SatelliteAnnotation: NSObject, MKAnnotation {
    let norad: Int
    let satellite: Satellite
    @objc dynamic var coordinate: CLLocationCoordinate2D

    init(satellite: Satellite) {
        self.norad = satellite.norad
        self.satellite = satellite
        self.coordinate = satellite.coordinate
    }
}

final class HomeAnnotation: NSObject, MKAnnotation {
    let airport: Airport
    @objc dynamic var coordinate: CLLocationCoordinate2D

    init(airport: Airport) {
        self.airport = airport
        self.coordinate = airport.coordinate
    }
}

/// A field on the scope. Every airport in view gets one so a tap can open its
/// weather, traffic and ATC audio.
final class AirportAnnotation: NSObject, MKAnnotation {
    let airport: Airport
    @objc dynamic var coordinate: CLLocationCoordinate2D

    init(airport: Airport) {
        self.airport = airport
        self.coordinate = airport.coordinate
    }
}

// MARK: - Annotation views

final class AircraftAnnotationView: MKAnnotationView {
    private let glyph = UIImageView()
    /// The main rotor, drawn separately so it can turn around the hub without
    /// turning the fuselage. Empty for every other kind.
    private let rotor = UIImageView()
    private let label = UILabel()
    private let plate = UIView()

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        collisionMode = .none
        displayPriority = .required
        canShowCallout = false
        isEnabled = true

        plate.backgroundColor = UIColor(Theme.bgDeep).withAlphaComponent(0.32)
        plate.layer.cornerRadius = 11
        plate.layer.cornerCurve = .continuous
        plate.frame = CGRect(x: 0, y: 0, width: 22, height: 22)
        addSubview(plate)

        // A drawn silhouette, not an SF Symbol: the shape says airliner, cargo,
        // jet, helicopter or military at a glance, and its nose points up so
        // the track rotation reads correctly.
        glyph.contentMode = .center
        glyph.frame = CGRect(x: 0, y: 0, width: 22, height: 22)
        addSubview(glyph)

        rotor.contentMode = .center
        rotor.isHidden = true
        glyph.addSubview(rotor)

        label.font = .monospacedSystemFont(ofSize: 8, weight: .semibold)
        label.textAlignment = .center
        label.backgroundColor = UIColor(Theme.bgDeep).withAlphaComponent(0.75)
        label.layer.cornerRadius = 3
        label.layer.cornerCurve = .continuous
        label.clipsToBounds = true
        label.frame = CGRect(x: -26, y: 22, width: 74, height: 12)
        addSubview(label)

        frame = CGRect(x: 0, y: 0, width: 22, height: 22)
        centerOffset = .zero
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private var configured: Aircraft?
    private var configuredSelected = false

    func configure(with aircraft: Aircraft, selected: Bool) {
        // A scope can hold thousands of contacts; most of them did not move
        // between sweeps, so skip the shadow and transform work for those.
        if configured == aircraft, configuredSelected == selected {
            // MapKit can pull a marker's layer and put it back without asking
            // for a reconfigure; a parked helicopter must pick its rotor up.
            if aircraft.kind == .helicopter, rotor.layer.animation(forKey: "spin") == nil {
                updateRotor(spinning: true, tint: aircraft.kind.mapTint)
            }
            return
        }
        configured = aircraft
        configuredSelected = selected

        let tint = aircraft.kind.mapTint
        let spins = aircraft.kind == .helicopter
        glyph.image = AircraftGlyph.image(for: aircraft.kind, tint: tint, spinningRotor: spins)
        glyph.transform = CGAffineTransform(rotationAngle: CGFloat((aircraft.track ?? 0) * .pi / 180))
        updateRotor(spinning: spins, tint: tint)
        glyph.layer.shadowColor = tint.cgColor
        glyph.layer.shadowOpacity = selected ? 0.9 : 0.35
        glyph.layer.shadowRadius = selected ? 5 : 2
        glyph.layer.shadowOffset = .zero

        plate.transform = CGAffineTransform(scaleX: selected ? 1.25 : 1, y: selected ? 1.25 : 1)

        label.text = aircraft.label
        label.textColor = selected ? UIColor(Theme.green) : UIColor(Theme.muted)
        label.isHidden = !selected
        label.sizeToFit()
        label.frame.size.height = 12
        label.frame.size.width = min(max(label.frame.width + 6, 24), 76)
        label.center = CGPoint(x: 11, y: 28)

        zPriority = selected ? .max : .defaultUnselected
        centerOffset = .zero
    }

    /// A helicopter's blades turn at a constant rate; the animation is created
    /// once per marker and left running while the view is on screen.
    private func updateRotor(spinning: Bool, tint: UIColor) {
        guard spinning else {
            rotor.isHidden = true
            rotor.layer.removeAnimation(forKey: "spin")
            return
        }

        let layout = AircraftGlyph.rotorLayout(size: 22)
        let thickness = AircraftGlyph.rotorThickness(diameter: layout.diameter)
        rotor.image = AircraftGlyph.rotor(tint: tint, diameter: layout.diameter)
        rotor.frame = CGRect(
            x: 11 - layout.diameter / 2,
            y: 11 + layout.offset.y - thickness / 2,
            width: layout.diameter,
            height: thickness
        )
        rotor.isHidden = false

        guard rotor.layer.animation(forKey: "spin") == nil else { return }
        let spin = CABasicAnimation(keyPath: "transform.rotation.z")
        spin.fromValue = 0
        spin.toValue = Double.pi * 2
        spin.duration = 0.5
        spin.repeatCount = .infinity
        spin.isRemovedOnCompletion = false
        spin.timingFunction = CAMediaTimingFunction(name: .linear)
        rotor.layer.add(spin, forKey: "spin")
    }
}

/// A control tower: a wide glass cab on a tapered shaft with an antenna, so a
/// field reads as a field rather than one more runway bar.
final class AirportAnnotationView: MKAnnotationView {
    private let tower = TowerGlyph()
    private let label = UILabel()

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        collisionMode = .none
        // Required, not low: MapKit otherwise drops these behind the hundreds
        // of aircraft the scope can hold, and an airport that is not drawn
        // cannot be tapped.
        displayPriority = .required
        // Traffic wins a tap in a crowded metro; the field is still selectable
        // wherever a plane is not sitting on top of it.
        zPriority = .min
        canShowCallout = false
        isEnabled = true
        frame = CGRect(x: 0, y: 0, width: 22, height: 22)

        tower.frame = CGRect(x: 0, y: 0, width: 22, height: 22)
        addSubview(tower)

        label.font = .monospacedSystemFont(ofSize: 7.5, weight: .bold)
        label.textAlignment = .center
        label.backgroundColor = UIColor(Theme.bgDeep).withAlphaComponent(0.78)
        label.textColor = UIColor(Theme.cyan).withAlphaComponent(0.9)
        label.layer.cornerRadius = 2.5
        label.clipsToBounds = true
        label.frame = CGRect(x: 0, y: 22, width: 22, height: 11)
        label.isHidden = true
        addSubview(label)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(airport: Airport, showsLabel: Bool) {
        label.text = airport.ident
        label.isHidden = !showsLabel
        if showsLabel {
            label.sizeToFit()
            label.frame.size = CGSize(width: min(max(label.frame.width + 6, 22), 56), height: 11)
            label.center = CGPoint(x: 11, y: 27)
        }
        accessibilityLabel = airport.ident
    }
}

/// Drawn rather than an SF Symbol so the tower keeps its shape over the black
/// tiles and the pale day basemap alike.
final class TowerGlyph: UIView {
    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = .clear
        isOpaque = false
        isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func draw(_ rect: CGRect) {
        let w = rect.width
        let h = rect.height
        let body = UIColor(Theme.cyan)
        let dark = UIColor(Theme.bgDeep)

        // Soft plate so the tower reads over imagery as well as black tiles.
        dark.withAlphaComponent(0.30).setFill()
        UIBezierPath(ovalIn: CGRect(x: 0, y: 0, width: w, height: h)).fill()

        // Antenna and beacon.
        let mast = UIBezierPath()
        mast.move(to: CGPoint(x: w / 2, y: h * 0.10))
        mast.addLine(to: CGPoint(x: w / 2, y: h * 0.29))
        dark.withAlphaComponent(0.9).setStroke()
        mast.lineWidth = 2.2
        mast.stroke()
        body.setStroke()
        mast.lineWidth = 1.1
        mast.stroke()
        body.setFill()
        UIBezierPath(ovalIn: CGRect(x: w / 2 - 1.1, y: h * 0.075, width: 2.2, height: 2.2)).fill()

        // Cab with a dark glass band.
        let cab = UIBezierPath(
            roundedRect: CGRect(x: w * 0.23, y: h * 0.26, width: w * 0.54, height: h * 0.23),
            cornerRadius: 2
        )
        body.withAlphaComponent(0.95).setFill()
        cab.fill()
        dark.withAlphaComponent(0.85).setStroke()
        cab.lineWidth = 1.2
        cab.stroke()

        let glass = UIBezierPath(
            roundedRect: CGRect(x: w * 0.30, y: h * 0.31, width: w * 0.40, height: h * 0.13),
            cornerRadius: 1
        )
        dark.withAlphaComponent(0.55).setFill()
        glass.fill()

        // Tapered shaft.
        let shaft = UIBezierPath()
        shaft.move(to: CGPoint(x: w * 0.40, y: h * 0.49))
        shaft.addLine(to: CGPoint(x: w * 0.60, y: h * 0.49))
        shaft.addLine(to: CGPoint(x: w * 0.56, y: h * 0.82))
        shaft.addLine(to: CGPoint(x: w * 0.44, y: h * 0.82))
        shaft.close()
        body.withAlphaComponent(0.82).setFill()
        shaft.fill()
        dark.withAlphaComponent(0.85).setStroke()
        shaft.lineWidth = 1.2
        shaft.stroke()

        // Base.
        let base = UIBezierPath(
            roundedRect: CGRect(x: w * 0.32, y: h * 0.81, width: w * 0.36, height: h * 0.09),
            cornerRadius: 1
        )
        body.withAlphaComponent(0.68).setFill()
        base.fill()
    }
}

/// A runway number sitting on the pavement. Its view is turned to the runway's
/// bearing, so the text reads along the strip rather than across the map.
final class RunwayLabelAnnotation: NSObject, MKAnnotation {
    let label: DiagramLabel
    @objc dynamic var coordinate: CLLocationCoordinate2D

    init(label: DiagramLabel) {
        self.label = label
        self.coordinate = label.coordinate
    }
}

final class RunwayLabelView: MKAnnotationView {
    private let label = UILabel()

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        collisionMode = .none
        displayPriority = .required
        canShowCallout = false
        isEnabled = false
        label.numberOfLines = 1
        label.textAlignment = .center
        addSubview(label)
        frame = CGRect(x: 0, y: 0, width: 24, height: 12)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(text: String, heading: Double) {
        let attributes: [NSAttributedString.Key: Any] = [
            .font: UIFont.monospacedSystemFont(ofSize: 9.5, weight: .bold),
            .foregroundColor: UIColor.white,
            .strokeColor: UIColor(Theme.bgDeep),
            .strokeWidth: -3.2,
        ]
        label.attributedText = NSAttributedString(string: text, attributes: attributes)
        label.sizeToFit()
        let width = max(label.frame.width + 4, 18)
        let height = label.frame.height + 2
        frame = CGRect(x: 0, y: 0, width: width, height: height)
        label.frame = CGRect(x: 0, y: 0, width: width, height: height)
        setHeading(heading)
    }

    func setHeading(_ degrees: Double) {
        transform = CGAffineTransform(rotationAngle: CGFloat(degrees) * .pi / 180)
    }
}

final class SatelliteAnnotationView: MKAnnotationView {
    private let ring = UIView()
    private let core = UIView()
    private let label = UILabel()

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        collisionMode = .none
        displayPriority = .required
        canShowCallout = false
        isEnabled = true
        frame = CGRect(x: 0, y: 0, width: 20, height: 20)

        ring.frame = CGRect(x: 0, y: 0, width: 20, height: 20)
        ring.layer.cornerRadius = 10
        ring.layer.borderWidth = 1
        ring.backgroundColor = UIColor(Theme.bgDeep).withAlphaComponent(0.55)
        addSubview(ring)

        // A drawn diamond rather than an SF Symbol: a satellite glyph is not in
        // every symbol set, and a missing symbol left an empty ring.
        core.frame = CGRect(x: 6.5, y: 6.5, width: 7, height: 7)
        core.transform = CGAffineTransform(rotationAngle: .pi / 4)
        core.layer.cornerRadius = 1.5
        addSubview(core)

        label.font = .monospacedSystemFont(ofSize: 7.5, weight: .bold)
        label.textAlignment = .center
        label.backgroundColor = UIColor(Theme.bgDeep).withAlphaComponent(0.8)
        label.layer.cornerRadius = 3
        label.clipsToBounds = true
        label.frame = CGRect(x: 0, y: 21, width: 20, height: 11)
        addSubview(label)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(with satellite: Satellite, selected: Bool) {
        let tint = Self.color(for: satellite)
        core.backgroundColor = tint
        core.transform = CGAffineTransform(scaleX: selected ? 1.4 : 1, y: selected ? 1.4 : 1)
            .rotated(by: .pi / 4)
        ring.layer.borderColor = tint.withAlphaComponent(selected ? 0.95 : 0.5).cgColor
        ring.transform = CGAffineTransform(scaleX: selected ? 1.2 : 1, y: selected ? 1.2 : 1)

        label.text = satellite.name
        label.textColor = tint
        label.isHidden = !(selected || satellite.kind == "Space station")
        label.sizeToFit()
        label.frame.size.height = 11
        label.frame.size.width = min(max(label.frame.width + 6, 20), 90)
        label.center = CGPoint(x: 10, y: 27)

        zPriority = selected ? .max : .defaultSelected
    }

    private static func color(for satellite: Satellite) -> UIColor {
        switch satellite.kind {
        case "Space station": return UIColor(Theme.green)
        case "Navigation": return UIColor(Theme.cyan)
        case "Starlink", "OneWeb": return UIColor(Theme.violet)
        case "Weather": return UIColor(Theme.amber)
        case "Science": return UIColor(Theme.violet)
        default: return UIColor(Theme.muted)
        }
    }
}

final class HomeAnnotationView: MKAnnotationView {
    private let ring = UIView()
    private let dot = UIView()
    private let label = UILabel()
    /// Soft halo under the field marker, so the home airport reads as a beacon
    /// on the scope instead of one more ring.
    private let glow = CAGradientLayer()

    override init(annotation: MKAnnotation?, reuseIdentifier: String?) {
        super.init(annotation: annotation, reuseIdentifier: reuseIdentifier)
        backgroundColor = .clear
        collisionMode = .none
        displayPriority = .required
        canShowCallout = false
        isEnabled = true
        frame = CGRect(x: 0, y: 0, width: 18, height: 32)

        ring.frame = CGRect(x: 0, y: 0, width: 18, height: 18)
        ring.layer.cornerRadius = 9
        ring.layer.borderWidth = 1
        addSubview(ring)

        dot.frame = CGRect(x: 6.5, y: 6.5, width: 5, height: 5)
        dot.layer.cornerRadius = 2.5
        addSubview(dot)

        label.font = .monospacedSystemFont(ofSize: 8, weight: .bold)
        label.textAlignment = .center
        label.backgroundColor = UIColor(Theme.bgDeep).withAlphaComponent(0.8)
        label.layer.cornerRadius = 3
        label.layer.cornerCurve = .continuous
        label.clipsToBounds = true
        label.frame = CGRect(x: 0, y: 20, width: 18, height: 12)
        addSubview(label)

        // A radial green halo centred on the ring. It sits below every subview
        // and is not interactive, so taps still go to the map.
        glow.type = .radial
        glow.startPoint = CGPoint(x: 0.5, y: 0.5)
        glow.endPoint = CGPoint(x: 1, y: 1)
        glow.locations = [0, 0.42, 1]
        glow.colors = [
            UIColor(Theme.green).withAlphaComponent(0.46).cgColor,
            UIColor(Theme.green).withAlphaComponent(0.15).cgColor,
            UIColor.clear.cgColor,
        ]
        glow.frame = CGRect(x: -27, y: -27, width: 72, height: 72)
        layer.insertSublayer(glow, at: 0)

        ring.backgroundColor = UIColor(Theme.green).withAlphaComponent(0.10)
        ring.layer.borderColor = UIColor(Theme.green).withAlphaComponent(0.85).cgColor
        dot.backgroundColor = UIColor(Theme.green)
        label.textColor = UIColor(Theme.green)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(airport: Airport) {
        label.text = airport.ident
        label.sizeToFit()
        label.frame.size = CGSize(width: max(label.frame.width + 8, 28), height: 12)
        label.center = CGPoint(x: 9, y: 26)
        startPulse()
    }

    /// A slow breathing halo: the field is the one thing on the scope that is
    /// not moving, so it can afford to draw the eye.
    private func startPulse() {
        guard glow.animation(forKey: "pulse") == nil else { return }

        let scale = CABasicAnimation(keyPath: "transform.scale")
        scale.fromValue = 0.86
        scale.toValue = 1.14
        scale.duration = 2.4
        scale.autoreverses = true
        scale.repeatCount = .infinity
        scale.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)

        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = 0.5
        fade.toValue = 1.0
        fade.duration = 2.4
        fade.autoreverses = true
        fade.repeatCount = .infinity
        fade.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)

        glow.add(scale, forKey: "pulse")
        glow.add(fade, forKey: "pulseFade")
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        glow.removeAllAnimations()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            glow.removeAllAnimations()
        } else {
            startPulse()
        }
    }
}
