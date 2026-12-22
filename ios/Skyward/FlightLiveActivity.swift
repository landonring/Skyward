import ActivityKit
import Foundation

/// The Live Activity that follows a flight tracked in My Flight, so the
/// Dynamic Island and Lock Screen show the leg while the app is elsewhere.
///
/// The widget extension declares the same type in
/// `SkywardWidget/FlightLiveActivityWidget.swift`; keep the fields in step.
struct FlightLiveActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var flightNumber: String
        var callsign: String
        var airline: String
        var originCode: String?
        var originName: String?
        var destinationCode: String?
        var destinationName: String?
        var altitudeFt: Int?
        var speedKt: Int?
        var heading: Double?
        var phase: String
        var onGround: Bool
        var progress: Int?
        var remainingNM: Double?
        var etaMinutes: Int?
        var updatedAt: Date

        init(flight: TrackedFlight) {
            flightNumber = flight.flightNumber
            callsign = flight.callsign
            airline = flight.airline
            originCode = flight.origin?.code
            originName = flight.origin?.name
            destinationCode = flight.destination?.code
            destinationName = flight.destination?.name
            altitudeFt = flight.altitudeFt
            speedKt = flight.speedKt
            heading = flight.heading
            phase = flight.phase
            onGround = flight.onGround
            progress = flight.progressPercent
            remainingNM = flight.remainingNM
            etaMinutes = flight.etaMinutes
            updatedAt = flight.updatedAt
        }
    }

    var flightID: String
}

@MainActor
enum FlightLiveActivity {
    /// The flight loop refreshes every 20 seconds; ten minutes without one
    /// means the process is gone and the card should dim.
    private static let staleAfter: TimeInterval = 10 * 60

    private static var current: FlightLiveActivityAttributes.ContentState?

    /// The flight this process has already requested a card for. A card the
    /// person dismissed must not be recreated every refresh.
    private static var launchedFor: String?

    private static var pushTask: Task<Void, Never>?
    private static var generation = 0
    private static var ending = 0

    /// Called whenever the tracked flight changes: a new flight, a fresh 20 s
    /// sample, or nil when tracking stops.
    static func sync(_ flight: TrackedFlight?) {
        guard let flight else {
            end()
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

        let state = FlightLiveActivityAttributes.ContentState(flight: flight)

        if ending == 0,
           Activity<FlightLiveActivityAttributes>.activities.contains(where: {
               $0.attributes.flightID == flight.flightNumber
                   && ($0.activityState == .active || $0.activityState == .stale)
           }) {
            current = state
            push()
            return
        }

        // A dismissed card stays dismissed until tracking is started again.
        if launchedFor == flight.flightNumber {
            current = state
            return
        }

        end()
        current = state
        launchedFor = flight.flightNumber
        _ = try? Activity.request(
            attributes: FlightLiveActivityAttributes(flightID: flight.flightNumber),
            content: content(for: state)
        )
    }

    static func end() {
        current = nil
        launchedFor = nil
        generation += 1
        pushTask?.cancel()
        pushTask = nil

        let activities = Activity<FlightLiveActivityAttributes>.activities
        guard !activities.isEmpty else { return }
        ending += 1
        Task {
            for activity in activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            ending -= 1
        }
    }

    /// A flight card cannot have live data behind it in a new process.
    static func endOrphans() {
        end()
    }

    private static func push() {
        guard pushTask == nil, current != nil else { return }
        generation += 1
        let token = generation
        pushTask = Task {
                            while token == generation,
                      let latest = current,
                      let activity = Activity<FlightLiveActivityAttributes>.activities.first(where: {
                          $0.attributes.flightID == latest.flightNumber
                              && ($0.activityState == .active || $0.activityState == .stale)
                      }) {
                await activity.update(content(for: latest))
                if current == latest { break }
            }
            if token == generation { pushTask = nil }
        }
    }

    private static func content(
        for state: FlightLiveActivityAttributes.ContentState
    ) -> ActivityContent<FlightLiveActivityAttributes.ContentState> {
        ActivityContent(state: state, staleDate: Date().addingTimeInterval(staleAfter))
    }
}
