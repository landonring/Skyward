import CoreLocation
import Foundation
import WidgetKit

/// Publishes app state to the widget's App Group and asks WidgetKit to redraw.
/// Three kinds share this bridge: the overhead traffic widget, the tracked
/// flight, and the current ATC feed.
enum WidgetBridge {
    static let suite = "group.com.landonringeisen.skyward"
    static let trafficKey = "skyward.widget.traffic"
    static let flightKey = "skyward.widget.flight"
    static let atcKey = "skyward.widget.atc"
    static let updatedKey = "skyward.widget.updated"
    /// What each widget last drew, so an unchanged snapshot costs no reload.
    static let flightStateKey = "skyward.widget.flightState"
    static let atcStateKey = "skyward.widget.atcState"

    static let kind = "SkywardOverhead"
    static let flightKind = "SkywardFlight"
    static let atcKind = "SkywardATC"

    /// Up to six nearest contacts, already sorted by distance.
    static func publishOverhead(_ aircraft: [Aircraft], homeIdent: String?, reference: CLLocationCoordinate2D) {
        var contacts: [[String: Any]] = []
        for contact in aircraft.prefix(6) {
            var row: [String: Any] = [
                "callsign": contact.label,
                "phase": contact.phase,
                "onGround": contact.onGround,
                "kind": contact.kind.title,
                "hex": contact.hex,
            ]
            if let altitude = contact.altitude { row["altitudeFt"] = altitude }
            if let speed = contact.groundSpeed { row["speedKt"] = speed }
            if let track = contact.track { row["track"] = track }
            row["distanceNM"] = (contact.distance(to: reference) / 1852 * 10).rounded() / 10
            contacts.append(row)
        }

        var payload: [String: Any] = [
            "updatedAt": Date().timeIntervalSince1970,
            "contacts": contacts,
            // The widget fetches its own traffic around this point, so it has
            // to know where "overhead" is when the app is not running.
            "referenceLat": reference.latitude,
            "referenceLon": reference.longitude,
        ]
        if let homeIdent, !homeIdent.isEmpty { payload["homeIdent"] = homeIdent }

        guard let defaults = UserDefaults(suiteName: suite),
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else { return }

        defaults.set(json, forKey: trafficKey)
        defaults.set(Date().timeIntervalSince1970, forKey: updatedKey)
        // No reload here. A sweep runs every five seconds, and asking WidgetKit
        // to redraw on that cadence is what starves the Home Screen instance
        // for the rest of the day. The widget's timeline re-renders from this
        // snapshot every minute, and leaving the app reloads every kind once.
    }

    // MARK: My Flight

    static func publishFlight(_ flight: TrackedFlight?) {
        guard let defaults = UserDefaults(suiteName: suite) else { return }

        guard let flight else {
            defaults.removeObject(forKey: flightKey)
            defaults.removeObject(forKey: flightStateKey)
            reload(defaults, kind: flightKind, force: true)
            return
        }

        var payload: [String: Any] = [
            "flightNumber": flight.flightNumber,
            "callsign": flight.callsign,
            "airline": flight.airline,
            "phase": flight.phase,
            "onGround": flight.onGround,
            "updatedAt": flight.updatedAt.timeIntervalSince1970,
        ]
        if let origin = flight.origin?.code { payload["origin"] = origin }
        if let name = flight.origin?.name { payload["originName"] = name }
        if let destination = flight.destination?.code { payload["destination"] = destination }
        if let name = flight.destination?.name { payload["destinationName"] = name }
        if let altitude = flight.altitudeFt { payload["altitudeFt"] = altitude }
        if let speed = flight.speedKt { payload["speedKt"] = speed }
        if let heading = flight.heading { payload["heading"] = heading }
        if let progress = flight.progressPercent { payload["progress"] = progress }
        if let remaining = flight.remainingNM { payload["remainingNM"] = remaining }
        if let eta = flight.etaMinutes { payload["etaMinutes"] = eta }

        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else { return }

        // A stop followed by a new flight within a minute must not leave the
        // widget empty: the first snapshot after a clear always asks WidgetKit
        // to redraw. Otherwise only a change in what the widget actually shows
        // (phase, ground state, route) is worth a redraw; the twenty-second
        // altitude and progress polls are picked up by the timeline instead.
        let wasCleared = defaults.string(forKey: flightKey) == nil
        defaults.set(json, forKey: flightKey)
        defaults.set(Date().timeIntervalSince1970, forKey: updatedKey)

        let state = [
            flight.flightNumber,
            flight.phase,
            flight.onGround ? "ground" : "air",
            flight.origin?.code ?? "",
            flight.destination?.code ?? "",
        ].joined(separator: "|")
        let changed = defaults.string(forKey: flightStateKey) != state
        defaults.set(state, forKey: flightStateKey)
        guard wasCleared || changed else { return }
        reload(defaults, kind: flightKind, force: wasCleared)
    }

    // MARK: ATC

    /// Nil ident clears the ATC widget, e.g. when playback stops or the app is
    /// relaunched with no audio behind the last card.
    static func publishATC(
        ident: String?,
        airportName: String? = nil,
        feedLabel: String? = nil,
        listening: Bool = false,
        startedAt: Date? = nil,
        refresh: Bool = true
    ) {
        guard let defaults = UserDefaults(suiteName: suite) else { return }

        guard let ident, let feedLabel else {
            let hadSnapshot = defaults.string(forKey: atcKey) != nil
            defaults.removeObject(forKey: atcKey)
            defaults.removeObject(forKey: atcStateKey)
            guard hadSnapshot, refresh else { return }
            reload(defaults, kind: atcKind, force: true)
            return
        }

        var payload: [String: Any] = [
            "ident": ident,
            "airportName": airportName ?? ident,
            "feedLabel": feedLabel,
            "listening": listening,
            "updatedAt": Date().timeIntervalSince1970,
        ]
        if let startedAt {
            payload["startedAt"] = startedAt.timeIntervalSince1970
        }

        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8)
        else { return }

        defaults.set(json, forKey: atcKey)
        defaults.set(Date().timeIntervalSince1970, forKey: updatedKey)
        // Playback only changes state a few times per session (connecting,
        // live, stop), so every real change has to reach the widget; the shared
        // throttle would leave a freshly live feed on "TUNING" until the next
        // timeline refresh. The heartbeat passes refresh:false purely to keep
        // updatedAt fresh and must not spend a reload on each tick.
        let state = "\(ident)|\(feedLabel)|\(listening)|\(startedAt?.timeIntervalSince1970 ?? 0)"
        let changed = defaults.string(forKey: atcStateKey) != state
        defaults.set(state, forKey: atcStateKey)
        if refresh, changed {
            reload(defaults, kind: atcKind, force: true)
        }
    }

    static func clear() {
        guard let defaults = UserDefaults(suiteName: suite) else { return }
        defaults.removeObject(forKey: trafficKey)
        defaults.set(Date().timeIntervalSince1970, forKey: updatedKey)
        reload(defaults, kind: kind, force: true)
    }

    /// WidgetKit drops reload requests that arrive faster than its own budget,
    /// and a request every five-second sweep is ignored for most of the day.
    /// Each widget's timeline now re-renders itself minute by minute from the
    /// shared group, so a reload only has to cover the moment data changes.
    private static func reload(
        _ defaults: UserDefaults,
        kind: String,
        force: Bool = false,
        minimum: TimeInterval = 60,
        floor: TimeInterval = 5
    ) {
        let key = "skyward.widget.reloadAt." + kind
        let now = Date().timeIntervalSince1970
        let last = defaults.double(forKey: key)
        // Even a forced reload keeps a floor: a burst of state changes must not
        // become a burst of WidgetKit requests.
        guard now - last >= (force ? floor : minimum) else { return }
        defaults.set(now, forKey: key)
        WidgetCenter.shared.reloadTimelines(ofKind: kind)
    }

    /// Redraws every widget once. WidgetKit does not redraw a Home Screen
    /// instance while its app is open, so leaving the foreground is the moment
    /// that timeline has to be current; the Lock Screen and StandBy copies get
    /// the same request for free.
    static func refreshAll() {
        guard let defaults = UserDefaults(suiteName: suite) else { return }
        let now = Date().timeIntervalSince1970
        let key = "skyward.widget.reloadAt.all"
        // Back-to-back app switches should not each cost a full refresh.
        guard now - defaults.double(forKey: key) >= 2 else { return }
        defaults.set(now, forKey: key)
        for kind in [kind, flightKind, atcKind] {
            defaults.set(now, forKey: "skyward.widget.reloadAt." + kind)
        }
        // Every kind in one call: a Home Screen instance can outlive the kind
        // string it was created with, and a per-kind request would never reach
        // that archive.
        WidgetCenter.shared.reloadAllTimelines()
    }
}
