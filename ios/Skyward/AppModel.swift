import Combine
import CoreLocation
import Foundation
import SwiftUI

/// A request to move the radar camera, used when another screen says
/// "show me this on the radar".
struct MapFocus: Equatable {
    let latitude: Double
    let longitude: Double
    let meters: Double
    private let token = UUID()

    static func == (lhs: MapFocus, rhs: MapFocus) -> Bool {
        lhs.token == rhs.token
    }
}

/// Whether the scope is centred on the phone or on a chosen home field.
enum CenterMode: String {
    case me
    case home
}

@MainActor
final class AppModel: ObservableObject {
    enum Tab: String, Hashable {
        case radar
        case flight
        case airports
        case settings
    }

    @Published var tab: Tab {
        didSet {
            UserDefaults.standard.set(tab.rawValue, forKey: Keys.tab)
            if tab == .radar {
                startRadarPolling()
            } else {
                stopRadarPolling()
            }
        }
    }
    @Published private(set) var aircraft: [Aircraft] = []
    @Published private(set) var sourceName = "—"
    @Published private(set) var lastUpdate: Date?
    @Published private(set) var errorText: String?
    @Published private(set) var isLoading = false
    @Published var selectedHex: String?
    @Published var followHex: String?
    @Published var focus: MapFocus?
    @Published var selectedSatellite: Int?

    /// Empty means "no home field": the scope simply follows the phone.
    @Published var homeIdent: String {
        didSet { UserDefaults.standard.set(homeIdent, forKey: Keys.home) }
    }

    @Published var centerMode: CenterMode {
        didSet {
            UserDefaults.standard.set(centerMode.rawValue, forKey: Keys.center)
            followHex = nil
            aircraft = []
            if centerMode != .me {
                locatePending = false
                locateCloseUp = false
                endLocateRefine()
            }
            Task { await refresh() }
        }
    }

    /// The sweep radius follows the map zoom — pinch to widen the scope. There
    /// is no range picker on the map any more.
    @Published private(set) var radiusNM: Int = 50

    /// Merge a worldwide sample on top of the local sweep. On by default: the
    /// scope is meant to show every aircraft the app knows about, not a ring.
    @Published var worldMode: Bool {
        didSet {
            UserDefaults.standard.set(worldMode, forKey: Keys.world)
            // Turning the layer off or on invalidates what the last sweep
            // covered, or the next fetch would be skipped as "already loaded".
            resetWorldCoverage()
            if !worldMode {
                worldAircraft = []
                Task { await refresh() }
            } else {
                worldDirty = true
                sweepWorld()
            }
        }
    }

    /// The sampled worldwide layer, kept apart so the local sweep can refresh
    /// every few seconds without re-querying nine grid cells.
    @Published private(set) var worldAircraft: [Aircraft] = []

    @Published var units: DistanceUnit {
        didSet { UserDefaults.standard.set(units.rawValue, forKey: Keys.units) }
    }

    @Published var didOnboard: Bool {
        didSet { UserDefaults.standard.set(didOnboard, forKey: Keys.onboarded) }
    }

    @Published var mapAppearance: MapAppearance {
        didSet { UserDefaults.standard.set(mapAppearance.rawValue, forKey: Keys.appearance) }
    }

    @Published var showSatellites: Bool {
        didSet { UserDefaults.standard.set(showSatellites, forKey: Keys.satellites) }
    }

    @Published var satelliteGroups: Set<SatelliteGroup> {
        didSet { UserDefaults.standard.set(satelliteGroups.map(\.rawValue), forKey: Keys.satelliteGroups) }
    }

    /// Which contact categories and specific types the scope draws. A type
    /// selection narrows within the categories; no types means every type.
    @Published var kindFilters: Set<Aircraft.Kind> {
        didSet { UserDefaults.standard.set(kindFilters.map(\.rawValue), forKey: Keys.kindFilters) }
    }

    @Published var typeFilters: Set<AircraftTypeFilter> {
        didSet { UserDefaults.standard.set(typeFilters.map(\.rawValue), forKey: Keys.typeFilters) }
    }

    @Published private(set) var nightTilesReady = false
    @Published private(set) var userCoordinate: CLLocationCoordinate2D?
    @Published private(set) var locationDenied = false
    /// The AR scope's own 40 NM sweep. It follows the phone (or the home/scope
    /// origin when there is no fix), instead of inheriting whatever box the map
    /// happens to be showing.
    @Published private(set) var arAircraft: [Aircraft] = []
    @Published private(set) var arLastUpdate: Date?
    @Published private(set) var arFeedFailed = false
    @Published private(set) var arFeedVersion = 0
    @Published private(set) var trafficCenter = Airport.fallback.coordinate
    @Published private(set) var trafficSpanNM: Double = 50

    @Published private(set) var trackedFlight: TrackedFlight?
    @Published private(set) var flightError: String?
    @Published private(set) var flightLoading = false
    @Published private(set) var flightQuery = ""

    let airports = AirportStore.shared
    let location = LocationService()
    /// The phone's compass, shared by the map's top bar and the AR scope.
    let heading = HeadingService()
    let satellites = SatelliteStore()
    let atc = ATCFeedCatalog.shared

    private let traffic = TrafficClient()
    private var arTask: Task<Void, Never>?
    private let world = WorldTrafficClient()
    private let flightClient = FlightLookupClient()
    private var loop: Task<Void, Never>?
    private var satelliteLoop: Task<Void, Never>?
    private var flightLoop: Task<Void, Never>?
    private var restoringFlight = false
    private var cancellables = Set<AnyCancellable>()
    private var didCenterOnUser = false
    /// A locate tap made before the phone had a fix. The next fix should still
    /// perform the close-up instead of being treated as the first launch centre.
    private var locatePending = false
    /// Whether the pending/direct locate is the map's close-up or the wider
    /// centre used from the Airports screen.
    private var locateCloseUp = false
    /// A short best-accuracy window after locate, so the 500 m camera uses the
    /// same precise fix as the map's own user dot rather than the radar's
    /// kilometre-accuracy centre.
    private var locateRefining = false
    private var locateRefineTask: Task<Void, Never>?
    /// The first world-sized region report is MapKit's layout default; later
    /// ones are a real zoom-out and must be allowed to widen the sweep.
    private var hasAcceptedMapSpan = false
    private var radiusRefresh: Task<Void, Never>?
    /// True while the visible box is being fetched, which the chip shows so an
    /// empty scope reads as "loading this area" rather than "no traffic".
    @Published private(set) var isSweepingWorld = false
    private var worldDirty = true
    private var lastWorldStart: Date?
    /// The box the last sweep actually covered. Moving outside it is a new
    /// area, not a refresh, so it fetches immediately. A global sweep covers
    /// everything, but zooming back in still has to densify.
    private var lastWorldRegion: WorldRegion?
    private var lastWorldWasWide = false
    /// The last sweep came back empty (water, or the feeds are down), so the
    /// retry uses a short cadence instead of a full one.
    private var lastWorldEmpty = false

    /// The map's visible box, reported by the scope. Published so a pan redraws
    /// the map and the chip from the new box at once, instead of waiting for
    /// the next traffic refresh to publish.
    @Published private var viewport: WorldRegion?

    private enum Keys {
        static let home = "skyward.home"
        static let center = "skyward.center"
        static let radius = "skyward.radius"
        static let world = "skyward.world"
        static let units = "skyward.units"
        static let onboarded = "skyward.onboarded"
        static let tab = "skyward.tab"
        static let appearance = "skyward.appearance"
        static let satellites = "skyward.satellites"
        static let satelliteGroups = "skyward.satelliteGroups"
        static let kindFilters = "skyward.kindFilters"
        static let typeFilters = "skyward.typeFilters"
        static let flight = "skyward.flightNumber"
    }

    static let radiusBounds = 8 ... 250

    /// The locate button is a close-up, not just a recenter: close enough to
    /// put the phone's own block under the dot instead of the whole region.
    static let locateMeters: Double = 500

    init() {
        let defaults = UserDefaults.standard
        homeIdent = defaults.string(forKey: Keys.home) ?? ""
        centerMode = CenterMode(rawValue: defaults.string(forKey: Keys.center) ?? "") ?? .me
        radiusNM = min(max(defaults.object(forKey: Keys.radius) as? Int ?? 50, 8), 250)
        worldMode = defaults.object(forKey: Keys.world) == nil ? true : defaults.bool(forKey: Keys.world)
        units = DistanceUnit(rawValue: defaults.string(forKey: Keys.units) ?? "") ?? .nauticalMiles
        didOnboard = defaults.bool(forKey: Keys.onboarded)
        tab = Tab(rawValue: defaults.string(forKey: Keys.tab) ?? "") ?? .radar
        mapAppearance = MapAppearance(rawValue: defaults.string(forKey: Keys.appearance) ?? "") ?? .night
        showSatellites = defaults.bool(forKey: Keys.satellites)
        let storedGroups = defaults.stringArray(forKey: Keys.satelliteGroups)
        satelliteGroups = Set((storedGroups ?? ["stations", "bright"]).compactMap(SatelliteGroup.init(rawValue:)))
        let storedKinds = defaults.stringArray(forKey: Keys.kindFilters)
        kindFilters = Set((storedKinds ?? Aircraft.Kind.allCases.map(\.rawValue))
            .compactMap(Aircraft.Kind.init(rawValue:)))
        let storedTypes = defaults.stringArray(forKey: Keys.typeFilters)
        typeFilters = Set((storedTypes ?? []).compactMap(AircraftTypeFilter.init(rawValue:)))
        flightQuery = defaults.string(forKey: Keys.flight) ?? ""

        location.$coordinate
            .receive(on: RunLoop.main)
            .sink { [weak self] coordinate in
                guard let self else { return }
                self.userCoordinate = coordinate
                self.locationDidUpdate()
            }
            .store(in: &cancellables)

        location.$status
            .receive(on: RunLoop.main)
            .sink { [weak self] status in
                self?.locationDenied = status == .denied || status == .restricted
            }
            .store(in: &cancellables)

        // Activity cards and the ATC widget cannot have live audio or a live
        // flight behind them in a new process; clear the ghosts before the
        // first screen appears. The flight widget keeps its last snapshot until
        // the saved flight resolves again.
        ATCLiveActivity.endOrphans()
        FlightLiveActivity.endOrphans()
        WidgetBridge.publishATC(ident: nil)
    }

    // MARK: Derived state

    /// Nil when the user never picked a home field — that is a supported state.
    var home: Airport? {
        homeIdent.isEmpty ? nil : airports.airport(homeIdent)
    }

    var hasHome: Bool { home != nil }

    /// Where the scope centres on the next sweep: the phone, or the home field.
    var scopeCenter: CLLocationCoordinate2D {
        switch centerMode {
        case .home:
            return home?.coordinate ?? userCoordinate ?? trafficCenter
        case .me:
            return userCoordinate ?? home?.coordinate ?? trafficCenter
        }
    }

    /// Where distances are measured from, in the HUD and the detail sheets.
    var referencePoint: CLLocationCoordinate2D { trafficCenter }

    var referenceLabel: String {
        if centerMode == .home, let home { return home.ident }
        return "you"
    }

    var scopeTitle: String {
        if centerMode == .home, let home { return home.ident }
        return userCoordinate == nil ? "SCOPE" : "YOU"
    }

    var scopeSubtitle: String {
        if centerMode == .home, let home { return home.name }
        if userCoordinate != nil {
            return home.map { "Home field \($0.ident)" } ?? "Following your position"
        }
        if let home { return home.name }
        return "No home field — pick one any time"
    }

    var selectedAircraft: Aircraft? {
        guard let selectedHex else { return nil }
        return aircraft.first { $0.hex == selectedHex }
    }

    var followedAircraft: Aircraft? {
        guard let followHex else { return nil }
        return aircraft.first { $0.hex == followHex }
    }

    var selectedSatelliteObject: Satellite? {
        guard let selectedSatellite else { return nil }
        return satellites.satellite(norad: selectedSatellite)
    }

    /// True when a flight is remembered for the next launch. Distinct from a
    /// non-empty search field: a normal failed lookup clears this, a launch
    /// that could not reach the feeds preserves it.
    var hasSavedFlight: Bool {
        UserDefaults.standard.bool(forKey: "skyward.tracked")
    }

    var visibleSatellites: [Satellite] {
        guard showSatellites else { return [] }
        let list = satellites.satellites(in: satelliteGroups)
        // On a tight scope the orbital catalogue just looks like dots racing
        // across the map, so only the crewed stations stay until you zoom out.
        if trafficSpanNM < 400 {
            return list.filter { $0.kind == "Space station" }
        }
        return list
    }

    /// The most contacts the scope will draw, and count, at once. Above the
    /// feeds' ~7,000 worldwide contacts, so a full view keeps all of them.
    static let contactBudget = 9_000

    /// How many contacts are on screen right now. Aircraft that have panned
    /// out of the visible box — or that the filters exclude — are not counted
    /// and not drawn, so the chip always matches what the scope is showing.
    var contactCount: Int {
        guard viewport != nil else {
            return min(aircraft.filter(passesFilters).count, Self.contactBudget)
        }
        var count = 0
        for contact in aircraft where isInViewport(contact) && passesFilters(contact) {
            count += 1
            if count == Self.contactBudget { break }
        }
        return count
    }

    /// Contacts inside the visible box, before any filtering. The filter sheet
    /// uses this for its live counts.
    var aircraftInView: [Aircraft] {
        guard viewport != nil else { return aircraft }
        return aircraft.filter(isInViewport)
    }

    var hasActiveFilters: Bool {
        kindFilters.count < Aircraft.Kind.allCases.count || !typeFilters.isEmpty
    }

    func passesFilters(_ aircraft: Aircraft) -> Bool {
        passesKindFilters(aircraft) && passesTypeFilters(aircraft)
    }

    private func passesKindFilters(_ aircraft: Aircraft) -> Bool {
        kindFilters.contains(aircraft.kind)
    }

    private func passesTypeFilters(_ aircraft: Aircraft) -> Bool {
        typeFilters.isEmpty || typeFilters.contains { $0.matches(aircraft) }
    }

    /// A category chip's count still respects the chosen types, so the sheet
    /// never promises traffic the scope would drop.
    func filterCount(kind: Aircraft.Kind) -> Int {
        aircraftInView.filter { $0.kind == kind && passesTypeFilters($0) }.count
    }

    /// A type chip's count still respects the chosen categories.
    func filterCount(type: AircraftTypeFilter) -> Int {
        aircraftInView.filter { passesKindFilters($0) && type.matches($0) }.count
    }

    /// Turning the last category off restores every category: an empty scope is
    /// never what someone meant by tapping one chip.
    func toggleKind(_ kind: Aircraft.Kind) {
        if kindFilters.contains(kind) {
            if kindFilters.count > 1 {
                kindFilters.remove(kind)
            } else {
                kindFilters = Set(Aircraft.Kind.allCases)
            }
        } else {
            kindFilters.insert(kind)
        }
    }

    func toggleType(_ type: AircraftTypeFilter) {
        if typeFilters.contains(type) {
            typeFilters.remove(type)
        } else {
            typeFilters.insert(type)
        }
    }

    func showAllAircraft() {
        kindFilters = Set(Aircraft.Kind.allCases)
        typeFilters = []
    }

    /// Everything the app has, closest first. There is no distance cut-off any
    /// more: an aircraft fetched from a receiver 2,000 NM away still belongs on
    /// a zoomed-out scope.
    var contactsInRange: [Aircraft] {
        nearest(aircraft, to: trafficCenter)
    }

    /// The traffic list keeps every contact the app holds, nearest first, so a
    /// callsign search still finds an aircraft that is outside the visible box.
    /// The map stays viewport-scoped; this list does not.
    var listAircraft: [Aircraft] {
        nearest(aircraft.filter(passesFilters), to: mapCenter, limit: 600)
    }

    /// Where the map is actually looking. Panning moves the viewport away from
    /// the sweep centre, and the contacts drawn have to follow the screen — not
    /// the home field — or a pan to another continent shows an empty scope.
    var mapCenter: CLLocationCoordinate2D {
        if let viewport {
            return .init(latitude: viewport.latitude, longitude: viewport.longitude)
        }
        return trafficCenter
    }

    /// What the map draws: every contact inside the visible box, nearest to the
    /// map's centre first. Panning swaps the scope over to the new area — the
    /// aircraft left behind are dropped from the list instead of lingering off
    /// screen — and the budget is high enough that a world view keeps all of
    /// the ~7,000 contacts the feeds return instead of thinning them to a
    /// sample.
    var sortedAircraft: [Aircraft] {
        let list = nearest(aircraft.filter { isInViewport($0) && passesFilters($0) }, to: mapCenter)
        let budget = Self.contactBudget
        guard list.count > budget else { return list }
        return Array(list.prefix(budget))
    }

    /// Orders contacts by distance from a point without allocating a CLLocation
    /// per comparison — this runs over thousands of contacts on every redraw —
    /// optionally keeping only the nearest `limit`.
    private func nearest(
        _ contacts: [Aircraft],
        to point: CLLocationCoordinate2D,
        limit: Int? = nil
    ) -> [Aircraft] {
        let cosLat = cos(point.latitude * .pi / 180)
        let sorted = contacts.map { contact -> (Aircraft, Double) in
            let dLat = contact.latitude - point.latitude
            let dLon = (contact.longitude - point.longitude) * cosLat
            return (contact, dLat * dLat + dLon * dLon)
        }
        .sorted { $0.1 < $1.1 }
        .map(\.0)

        guard let limit, sorted.count > limit else { return sorted }
        return Array(sorted.prefix(limit))
    }

    /// Whether a contact falls inside the map's visible box. Longitude is
    /// compared with wrap-around so a view straddling the date line is not
    /// empty on one side.
    /// The last sweep's coverage no longer applies — a different world mode, or
    /// a fresh layer being switched on.
    private func resetWorldCoverage() {
        lastWorldRegion = nil
        lastWorldStart = nil
        lastWorldEmpty = false
        lastWorldWasWide = false
    }

    private func isInViewport(_ contact: Aircraft) -> Bool {
        guard let viewport else { return true }

        // A small pad keeps markers near the edge — and the corners of a
        // rotated map — from being culled while they are still on screen.
        let latHalf = min(viewport.latSpan, 170) / 2 * 1.16
        guard contact.latitude >= viewport.latitude - latHalf,
              contact.latitude <= viewport.latitude + latHalf else { return false }

        let lonHalf = min(viewport.lonSpan, 360) / 2 * 1.16
        if lonHalf >= 180 { return true }

        var delta = contact.longitude - viewport.longitude
        while delta > 180 { delta -= 360 }
        while delta < -180 { delta += 360 }
        return abs(delta) <= lonHalf
    }

    /// True when the scope is showing more than a large region, which is where
    /// point-query sampling stops being useful and a worldwide source is used.
    var isWideView: Bool {
        guard let viewport else { return false }
        return viewport.latSpan > 40 || viewport.lonSpan > 60
    }

    var staleAfter: Date {
        lastUpdate?.addingTimeInterval(20) ?? .distantPast
    }

    /// The local sweep refreshes every few seconds; the worldwide grid runs on
    /// its own slower cadence in the background, so this stays short.
    var refreshInterval: UInt64 { 5_000_000_000 }

    // MARK: Live loop

    func start() {
        heading.start()

        if tab == .radar {
            startRadarPolling()
        }

        if UserDefaults.standard.bool(forKey: "skyward.tracked") {
            if let flight = trackedFlight {
                if flightLoop == nil { startFlightLoop(flight.flightNumber) }
            } else if !flightQuery.isEmpty, !restoringFlight, flightLoop == nil {
                // The process was relaunched while a flight was being tracked:
                // resolve it again so My Flight, the widget and the Live
                // Activity all come back without a manual search.
                restoringFlight = true
                let query = flightQuery
                Task {
                    await trackFlight(query)
                    restoringFlight = false
                }
            }
        }
    }

    func stop() {
        heading.stop()
        stopRadarPolling()
        arTask?.cancel()
        arTask = nil
        flightLoop?.cancel()
        flightLoop = nil
    }

    /// The radar's five-second traffic sweep and satellite propagation are
    /// tab-scoped; the compass is not. Leaving the radar for another tab stops
    /// the network work without blanking the map top bar's heading.
    private func startRadarPolling() {
        if loop == nil {
            if aircraft.isEmpty { Task { await refresh() } }
            loop = Task { [weak self] in
                while !Task.isCancelled {
                    let interval = self?.refreshInterval ?? 5_000_000_000
                    try? await Task.sleep(nanoseconds: interval)
                    guard !Task.isCancelled else { return }
                    await self?.refresh()
                }
            }
        }

        if satelliteLoop == nil {
            Task {
                await satellites.refreshIfNeeded()
                nightTilesReady = await TileLayer.nightTilesAvailable()
            }
            satelliteLoop = Task { [weak self] in
                var ticks = 0
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 10_000_000_000)
                    guard !Task.isCancelled else { return }
                    guard let self else { return }
                    if self.showSatellites { self.satellites.propagateAll() }
                    ticks += 1
                    if ticks % 30 == 0 { await self.satellites.refreshIfNeeded() }
                    // The catalogue is fetched on this task's first pass above.
                }
            }
        }
    }

    private func stopRadarPolling() {
        loop?.cancel()
        loop = nil
        satelliteLoop?.cancel()
        satelliteLoop = nil
    }

    // MARK: AR feed

    /// The AR's own local sweep. The map's feed is deliberately not substituted:
    /// it may be around a home field or a different radius, and a fresh map
    /// timestamp must not make a waiting local sweep look live.
    var arContacts: [Aircraft] { arAircraft }

    /// The timestamp behind the AR's own data, for the card's ADS-B age.
    var arFeedDate: Date? { arLastUpdate }

    /// Refresh only while the AR scope is open. The map may be centered on a
    /// home field or zoomed under 40 NM, so its feed is not a substitute for a
    /// sweep around the sky the user is actually pointing at.
    func startARFeed(around coordinate: CLLocationCoordinate2D) {
        arTask?.cancel()
        arAircraft = []
        arLastUpdate = nil
        arFeedFailed = false
        arFeedVersion &+= 1

        let latitude = coordinate.latitude
        let longitude = coordinate.longitude
        arTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                do {
                    let snapshot = try await self.traffic.traffic(
                        around: latitude,
                        longitude: longitude,
                        radiusNM: Int(ARGeometry.rangeNM)
                    )
                    guard !Task.isCancelled else { return }
                    self.arAircraft = snapshot.aircraft
                    self.arLastUpdate = snapshot.at
                    self.arFeedFailed = false
                    self.arFeedVersion &+= 1
                } catch {
                    // Keep the last good sweep; the card shows its age and that
                    // the local feed is retrying.
                    self.arFeedFailed = true
                    self.arFeedVersion &+= 1
                }
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
    }

    func stopARFeed() {
        arTask?.cancel()
        arTask = nil
        arAircraft = []
        arLastUpdate = nil
        arFeedFailed = false
        arFeedVersion &+= 1
    }

    func refresh() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }

        let center = scopeCenter
        trafficCenter = center

        do {
            let snapshot = try await traffic.traffic(
                around: center.latitude,
                longitude: center.longitude,
                radiusNM: radiusNM
            )
            aircraft = merge(local: snapshot.aircraft, world: worldAircraft)
            sourceName = snapshot.source
            lastUpdate = snapshot.at
            errorText = nil
            publishWidget()
        } catch {
            errorText = (error as? LocalizedError)?.errorDescription ?? "Live traffic unavailable"
        }

        sweepWorld()
    }

    /// Samples the visible region in the background, so the per-cell sweep never
    /// delays the five-second local refresh. A sweep only starts when the map
    /// has actually moved or the last one is stale.
    private func sweepWorld() {
        guard worldMode, !isSweepingWorld, worldDirty else { return }
        let wide = isWideView

        let region: WorldRegion
        if let viewport {
            region = viewport
        } else {
            let center = scopeCenter
            region = WorldRegion(
                latitude: center.latitude,
                longitude: center.longitude,
                latSpan: 12,
                lonSpan: 24
            )
        }

        // A wide sweep is one metered OpenSky request, so the same view refreshes
        // slowly; a regional sweep is a handful of free community cells and can
        // follow the map. Moving outside the box the last sweep covered is a new
        // area rather than a refresh, so it fetches straight away — that is what
        // makes a pan load the aircraft there and drop the ones left behind.
        // Zooming in from a world view is a densify, not a refresh of the same
        // view: a globe-sized cache covers the box but holds only the sparse
        // global points, so it must not wait out the wide cadence.
        let narrowing = lastWorldWasWide && !wide
        let now = Date()
        if let started = lastWorldStart {
            let covered = (lastWorldRegion?.contains(region) ?? false) && !narrowing
            if covered {
                // A repeat of the same view waits; an empty result waits less,
                // so a feed outage recovers without hammering the sources.
                let gap: TimeInterval = lastWorldEmpty ? 30 : (wide ? 300 : 20)
                if now.timeIntervalSince(started) < gap { return }
            } else if now.timeIntervalSince(started) < 2.5 {
                // Debounce a drag that is still moving.
                return
            }
        }

        // What this sweep will actually cover: a wide view asks for the whole
        // globe, a regional one only for its own box.
        let coveredRegion = wide
            ? WorldRegion(latitude: 0, longitude: 0, latSpan: 170, lonSpan: 360)
            : region.expanded(by: 0.25)

        isSweepingWorld = true
        worldDirty = false
        lastWorldStart = Date()
        lastWorldWasWide = wide
        // Record the coverage when the sweep starts, so a viewport report that
        // arrives while it runs does not queue a duplicate sweep of the same box.
        lastWorldRegion = coveredRegion

        Task { [weak self] in
            guard let self else { return }
            let contacts = await self.fetchWorld(region: region, wide: wide)

            await MainActor.run {
                self.isSweepingWorld = false

                guard !contacts.isEmpty else {
                    // Nothing there — open water, or the feeds are down. Keep
                    // the area marked and retry on the short empty cadence
                    // instead of sweeping on every refresh tick.
                    self.lastWorldEmpty = true
                    self.worldDirty = true
                    return
                }

                self.lastWorldEmpty = false
                self.worldAircraft = contacts
                self.aircraft = self.merge(local: self.aircraft, world: contacts)
                self.publishWidget()

                // The map moved again while this sweep was running; load that
                // area now rather than waiting for the next refresh tick.
                if self.worldDirty { self.sweepWorld() }
            }
        }
    }

    /// One sweep's worth of contacts for a region. A wide view asks OpenSky for
    /// every state vector it holds — one request covers the whole globe, so a
    /// pan draws aircraft already in hand — and merges a community grid over
    /// the visible box, because those feeds are denser than the global list in
    /// most of the world. A regional view is just the grid.
    private func fetchWorld(region: WorldRegion, wide: Bool) async -> [Aircraft] {
        if wide {
            let globe = WorldRegion(latitude: 0, longitude: 0, latSpan: 170, lonSpan: 360)
            let global = await OpenSkyClient.shared.states(in: globe) ?? []
            let regional = await world.traffic(region: region).aircraft
            // The grid result is already part of the merge, so an empty global
            // list must not trigger the same grid sweep a second time.
            return combined(global, regional)
        }
        return await world.traffic(region: region).aircraft
    }

    /// Primary contacts win over duplicates seen by both sources.
    private func combined(_ primary: [Aircraft], _ secondary: [Aircraft]) -> [Aircraft] {
        guard !secondary.isEmpty else { return primary }
        var byHex: [String: Aircraft] = [:]
        for contact in secondary { byHex[contact.hex] = contact }
        for contact in primary { byHex[contact.hex] = contact }
        return Array(byHex.values)
    }

    /// Local contacts win: they come from a tighter radius and a fresher poll.
    private func merge(local: [Aircraft], world: [Aircraft]) -> [Aircraft] {
        guard !world.isEmpty else { return local }
        var byHex: [String: Aircraft] = [:]
        for contact in world { byHex[contact.hex] = contact }
        for contact in local { byHex[contact.hex] = contact }
        return Array(byHex.values)
    }

    /// The map reports its visible span. That is now what drives the sweep:
    /// zooming out asks the feeds for a wider radius, and the fetch is debounced
    /// so a pinch does not fire a request for every frame.
    /// The scope reports what it is showing; the worldwide sample is built from
    /// that box, so panning or pinching moves the sample with the screen.
    func updateViewport(center: CLLocationCoordinate2D, latSpan: Double, lonSpan: Double) {
        guard latSpan.isFinite, lonSpan.isFinite, latSpan > 0, lonSpan > 0 else { return }
        let next = WorldRegion(
            latitude: center.latitude,
            longitude: center.longitude,
            latSpan: latSpan,
            lonSpan: lonSpan
        )
        // This arrives from an MKMapView delegate callback, which can run inside
        // a SwiftUI update; publishing from there is undefined behaviour. Apply
        // the box on the next main-queue turn.
        Task { @MainActor [weak self] in
            self?.applyViewport(next)
        }
    }

    /// Takes a new visible box: redraws the scope from it and starts a fetch
    /// when it is outside the area the last sweep covered.
    private func applyViewport(_ next: WorldRegion) {
        let current = viewport
        guard current != next else { return }
        viewport = next

        guard let current else {
            // The first report is the real scope. A sweep that already covered
            // it needs no second pass.
            if !(lastWorldRegion?.contains(next) ?? false) {
                worldDirty = true
                sweepWorld()
            }
            return
        }

        // Coverage, not gesture distance, decides whether this is a new area:
        // several small nudges that leave the last swept box must still load.
        // The distance and zoom checks stay as a fast path for decisive moves.
        let narrowing = lastWorldWasWide && !isWideView
        let uncovered = narrowing || !(lastWorldRegion?.contains(next) ?? false)
        let moved = abs(next.latitude - current.latitude) > max(next.latSpan * 0.35, 0.25)
            || abs(next.longitude - current.longitude) > max(next.lonSpan * 0.35, 0.25)
        let rescaled = next.latSpan > current.latSpan * 1.5 || next.latSpan < current.latSpan / 1.5

        if uncovered || moved || rescaled {
            worldDirty = true
            // Start the fetch as soon as the map settles instead of waiting for
            // the next five-second sweep; the sweep itself debounces a drag.
            sweepWorld()
        }
    }

    func updateMapSpan(nanometers: Double) {
        guard nanometers.isFinite, nanometers > 0 else { return }
        // Reported from an MKMapView delegate callback, which can run inside a
        // SwiftUI update; publish on the next main-queue turn instead.
        Task { @MainActor [weak self] in
            self?.applyMapSpan(nanometers)
        }
    }

    private func applyMapSpan(_ nanometers: Double) {
        // MKMapView reports its default world region while the first camera is
        // still settling. Ignore only the first genuinely world-sized report;
        // once a real span exists, a user zoom-out (including from the 500 m
        // locate close-up) must widen the sweep instead of leaving it at 8 NM.
        if !hasAcceptedMapSpan, nanometers > 9_000 {
            return
        }
        hasAcceptedMapSpan = true
        trafficSpanNM = nanometers

        let desired = min(max(Int((nanometers * 0.7).rounded()), AppModel.radiusBounds.lowerBound), AppModel.radiusBounds.upperBound)
        guard abs(desired - radiusNM) > max(6, radiusNM / 3) else { return }
        radiusNM = desired
        UserDefaults.standard.set(desired, forKey: Keys.radius)

        radiusRefresh?.cancel()
        radiusRefresh = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 700_000_000)
            guard !Task.isCancelled else { return }
            await self?.refresh()
        }
    }

    // MARK: Location

    func requestLocation() {
        location.request()
    }

    func locationDidUpdate() {
        guard centerMode == .me, let coordinate = userCoordinate else { return }
        if locatePending {
            locatePending = false
            didCenterOnUser = true
            if locateCloseUp {
                // The permission prompt can outlast the first accuracy window;
                // restart it now that a fix is actually available.
                beginLocateRefine()
                setLocateRadius()
                focus = cameraFocus(on: coordinate, closeUp: true)
            } else {
                focus = cameraFocus(on: coordinate)
            }
            Task { await refresh() }
            return
        }
        if locateRefining {
            // The precise fix MapKit uses for its dot: recenter the close-up on
            // it rather than leaving the coarse radar coordinate in the middle.
            focus = cameraFocus(on: coordinate, closeUp: true)
            return
        }
        if !didCenterOnUser {
            didCenterOnUser = true
            focus = cameraFocus(on: coordinate)
            Task { await refresh() }
        }
    }

    /// Centre the scope on the phone. The map's locate button asks for the
    /// close-up; the Airports shortcut keeps the previous wide centre.
    func locateMe(closeUp: Bool = true) {
        let hasFix = userCoordinate != nil
        locateCloseUp = closeUp
        if closeUp {
            if hasFix { setLocateRadius() }
            beginLocateRefine()
        } else {
            endLocateRefine()
        }
        centerMode = .me
        didCenterOnUser = true
        if let coordinate = userCoordinate {
            locatePending = false
            focus = cameraFocus(on: coordinate, closeUp: closeUp)
        } else {
            locatePending = true
            location.request()
        }
    }

    /// The close-up is only as good as its fix. Spend a short window on the
    /// best accuracy Core Location can give, then return to the radar setting.
    private func beginLocateRefine() {
        locateRefining = true
        locateRefineTask?.cancel()
        location.beginCloseUpUpdates()
        locateRefineTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled, let self else { return }
            self.locateRefining = false
            self.location.endCloseUpUpdates()
        }
    }

    private func endLocateRefine() {
        locateRefining = false
        locateRefineTask?.cancel()
        locateRefineTask = nil
        location.endCloseUpUpdates()
    }

    /// The map cannot zoom closer than the 8 NM sweep, so align the feed before
    /// the locate camera reports its span and avoid a stale-radius fetch.
    private func setLocateRadius() {
        let closeRadius = Self.radiusBounds.lowerBound
        guard radiusNM != closeRadius else { return }
        radiusNM = closeRadius
        UserDefaults.standard.set(closeRadius, forKey: Keys.radius)
    }

    /// A camera that matches the current scope: world mode must not snap back
    /// to a 50 NM view when a location fix arrives. The locate button opts into
    /// a close-up instead of this wider, mode-aware view.
    private func cameraFocus(on coordinate: CLLocationCoordinate2D, closeUp: Bool = false) -> MapFocus {
        MapFocus(
            latitude: coordinate.latitude,
            longitude: coordinate.longitude,
            meters: closeUp
                ? Self.locateMeters
                : (worldMode ? 9_000_000 : max(meters(for: radiusNM) * 2.4, 6_000))
        )
    }

    // MARK: Actions

    func setHome(_ airport: Airport?) {
        homeIdent = airport?.ident ?? ""
        followHex = nil
        selectedHex = nil
        aircraft = []
        lastUpdate = nil
        if let airport {
            centerMode = .home
            focus = MapFocus(
                latitude: airport.latitude,
                longitude: airport.longitude,
                meters: meters(for: radiusNM) * 2.4
            )
        } else {
            centerMode = .me
        }
        Task { await refresh() }
    }

    func clearHome() {
        setHome(nil)
    }

    func useNearestAirportToPhone() async {
        location.request()
        // Give Core Location a moment on a cold start before giving up.
        if userCoordinate == nil {
            try? await Task.sleep(nanoseconds: 1_500_000_000)
        }
        guard let coordinate = userCoordinate ?? location.coordinate,
              let nearest = airports.nearby(coordinate, limit: 1).first
        else { return }
        setHome(nearest)
    }

    func showOnRadar(_ airport: Airport) {
        tab = .radar
        centerMode = .home
        focus = MapFocus(
            latitude: airport.latitude,
            longitude: airport.longitude,
            meters: meters(for: 50) * 2.4
        )
    }

    func follow(_ aircraft: Aircraft) {
        followHex = aircraft.hex
        tab = .radar
        focus = MapFocus(
            latitude: aircraft.latitude,
            longitude: aircraft.longitude,
            meters: 110_000
        )
        publishWidget()
    }

    func stopFollowing() {
        followHex = nil
        publishWidget()
    }

    func meters(for range: Int) -> Double {
        Double(range) * 1852
    }

    func distanceText(_ meters: Double?) -> String {
        "\(Fmt.distance(meters, units: units)) \(Fmt.distanceUnit(units))"
    }

    // MARK: My Flight

    func trackFlight(_ number: String) async {
        let query = number.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return }
        flightQuery = query
        flightLoading = true
        flightError = nil
        defer { flightLoading = false }

        do {
            let tracked = try await flightClient.track(query)
            trackedFlight = tracked
            UserDefaults.standard.set(true, forKey: "skyward.tracked")
            UserDefaults.standard.set(tracked.flightNumber, forKey: Keys.flight)
            startFlightLoop(tracked.flightNumber)
            flightDidChange()
            publishWidget()
        } catch {
            flightError = (error as? LocalizedError)?.errorDescription ?? "Flight lookup failed."

            // A saved flight is not wrong just because this launch could not
            // reach the feeds. Keep it (and its widget snapshot) so the next
            // launch can resume instead of quietly forgetting the flight.
            if restoringFlight, UserDefaults.standard.bool(forKey: "skyward.tracked") {
                return
            }

            // A miss on a new number must not stop the flight already being
            // tracked; put its number back in the field and leave its card up.
            if let existing = trackedFlight {
                flightQuery = existing.flightNumber
                return
            }

            trackedFlight = nil
            UserDefaults.standard.set(false, forKey: "skyward.tracked")
            UserDefaults.standard.removeObject(forKey: Keys.flight)
            flightLoop?.cancel()
            flightLoop = nil
            flightDidChange()
            publishWidget()
        }
    }

    func stopTrackingFlight() {
        flightLoop?.cancel()
        flightLoop = nil
        trackedFlight = nil
        flightQuery = ""
        flightError = nil
        flightLoading = false
        UserDefaults.standard.set(false, forKey: "skyward.tracked")
        UserDefaults.standard.removeObject(forKey: Keys.flight)
        flightDidChange()
        publishWidget()
    }

    func followTrackedFlight() {
        guard let flight = trackedFlight else { return }
        followHex = nil
        tab = .radar
        focus = MapFocus(latitude: flight.latitude, longitude: flight.longitude, meters: 110_000)
    }

    private func startFlightLoop(_ query: String) {
        flightLoop?.cancel()
        flightLoop = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 20_000_000_000)
                guard !Task.isCancelled, let self else { return }
                guard let tracked = try? await self.flightClient.track(query) else { continue }
                await MainActor.run {
                    self.trackedFlight = tracked
                    self.flightError = nil
                    self.flightDidChange()
                    self.publishWidget()
                }
            }
        }
    }

    // MARK: Widget + Live Activity

    /// Keeps the My Flight Live Activity and Home Screen widget on the same
    /// flight as the My Flight screen, including the nil that clears them.
    private func flightDidChange() {
        FlightLiveActivity.sync(trackedFlight)
        if let flight = trackedFlight {
            WidgetBridge.publishFlight(flight)
        } else if !UserDefaults.standard.bool(forKey: "skyward.tracked") {
            WidgetBridge.publishFlight(nil)
        }
    }

    // MARK: Widget snapshot

    /// What the widget shows: the nearest few contacts on the scope, which is
    /// what "planes flying overhead" means to someone glancing at a Home Screen.
    func publishWidget() {
        // Airborne first: a Home Screen list of ramp vehicles at the home field
        // is not what "planes flying overhead" means.
        let airborne = contactsInRange.filter { !$0.onGround }
        let list = airborne.isEmpty ? contactsInRange : airborne
        WidgetBridge.publishOverhead(
            Array(list.prefix(6)),
            homeIdent: homeIdent,
            reference: referencePoint
        )
    }
}
