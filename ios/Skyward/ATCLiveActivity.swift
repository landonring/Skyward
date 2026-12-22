import ActivityKit
import Foundation

/// The Live Activity that keeps the feed you are listening to in the Dynamic
/// Island and on the Lock Screen.
///
/// The widget extension declares the same type in
/// `SkywardWidget/ATCLiveActivityWidget.swift`. An app and its widget are
/// separate modules, so the attribute type is declared on both sides with the
/// same name and shape — keep the two in step.
struct ATCLiveActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var feedLabel: String
        var airportIdent: String
        var airportName: String
        var lastLine: String?
        /// Why the transcript is quiet, when waiting is not the whole story
        /// (Speech access denied, recogniser unavailable).
        var note: String?
        var listening: Bool
        var startedAt: Date
        /// Stamped on each push so a heartbeat is new content to the system,
        /// not only a stale-date refresh. Never displayed.
        var refreshedAt: Date?
    }

    var feedID: String
}

@MainActor
enum ATCLiveActivity {
    /// A tuning card resolves in seconds, so it goes stale quickly. A live card
    /// is refreshed every few minutes while audio plays; if the process is
    /// killed, the card dims within that window instead of claiming LIVE for
    /// hours.
    private static let tuningStaleAfter: TimeInterval = 90
    private static let liveStaleAfter: TimeInterval = 15 * 60
    private static let heartbeatInterval: UInt64 = 5 * 60 * 1_000_000_000

    /// The state this process last pushed. It is the source of truth for
    /// updates, so two updates in quick succession cannot read an older state
    /// and overwrite each other's change.
    private static var current: ATCLiveActivityAttributes.ContentState?

    /// A single writer at a time, always sending the newest snapshot. The
    /// generation invalidates a writer that was cancelled by `end()`: a stale
    /// task may finish its in-flight update, but it can no longer clear the
    /// reference owned by a newer writer.
    private static var pushTask: Task<Void, Never>?
    private static var generation = 0

    /// Number of in-flight teardowns. A card being ended still reports
    /// `.active`, so it must not be reused until every end has finished.
    private static var ending = 0

    /// Keeps a live card fresh without user-visible changes.
    private static var heartbeat: Task<Void, Never>?
    private static var heartbeatID = 0

    /// Starts (or restarts) the activity for a feed. Called when a stream is
    /// picked, before the audio has connected, so the island shows the attempt.
    static func start(feed: ATCFeed, airport: ATCAirport) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }

        let state = ATCLiveActivityAttributes.ContentState(
            feedLabel: feed.label,
            airportIdent: airport.ident,
            airportName: airport.name,
            lastLine: nil,
            note: nil,
            listening: false,
            startedAt: Date(),
            refreshedAt: nil
        )

        // Resuming the same feed keeps the existing card in place instead of
        // blinking it out and back in. A card that is ending or dismissed
        // cannot be revived, so those are replaced instead.
        if ending == 0,
           Activity<ATCLiveActivityAttributes>.activities.contains(where: {
               $0.attributes.feedID == feed.id && $0.activityState == .active
           }) {
            current = state
            stopHeartbeat()
            push()
            return
        }

        end()
        current = state
        _ = try? Activity.request(
            attributes: ATCLiveActivityAttributes(feedID: feed.id),
            content: content(for: state)
        )
    }

    /// The newest transmitted line, shown under the expanded island.
    static func line(_ text: String) {
        update { state in
            state.lastLine = text
            state.note = nil
        }
    }

    /// Explains a transcript that cannot arrive, e.g. Speech access denied, so
    /// the island does not claim to be waiting for a transmission forever.
    static func transcription(_ status: ATCTranscriber.Status) {
        let note: String?
        switch status {
        case .denied:
            note = "Transcription off — allow Speech access in Settings."
        case .unavailable:
            note = "Transcription isn't available on this device."
        case .idle, .requesting, .listening, .failed:
            note = nil
        }
        update { $0.note = note }
    }

    static func connecting() {
        update { $0.listening = false }
    }

    static func live() {
        update { $0.listening = true }
    }

    static func end() {
        current = nil
        stopHeartbeat()
        generation += 1
        pushTask?.cancel()
        pushTask = nil

        let activities = Activity<ATCLiveActivityAttributes>.activities
        guard !activities.isEmpty else { return }
        ending += 1
        Task {
            for activity in activities {
                await activity.end(nil, dismissalPolicy: .immediate)
            }
            ending -= 1
        }
    }

    /// Audio cannot survive the app being terminated, so a card present when
    /// this process first touches the player is left over from a previous run.
    static func endOrphans() {
        end()
    }

    private static var activeActivity: Activity<ATCLiveActivityAttributes>? {
        Activity<ATCLiveActivityAttributes>.activities.first {
            $0.activityState == .active || $0.activityState == .stale
        }
    }

    private static func update(
        _ change: (inout ATCLiveActivityAttributes.ContentState) -> Void
    ) {
        guard let activity = activeActivity else { return }
        var state = current ?? activity.content.state
        change(&state)
        guard state != current else { return }
        current = state
        if state.listening { startHeartbeat() } else { stopHeartbeat() }
        push()
    }

    private static func push() {
        guard pushTask == nil, current != nil else { return }
        generation += 1
        let token = generation
        pushTask = Task {
            while token == generation,
                  let latest = current,
                  let activity = activeActivity {
                await activity.update(content(for: latest))
                // Nothing newer arrived while the update was in flight.
                if current == latest { break }
            }
            if token == generation { pushTask = nil }
        }
    }

    private static func startHeartbeat() {
        guard heartbeat == nil else { return }
        heartbeatID += 1
        let token = heartbeatID
        heartbeat = Task {
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: heartbeatInterval)
                guard !Task.isCancelled, current?.listening == true else { break }
                // A real content change, so a writer that is mid-update notices
                // the tick instead of swallowing it when it finishes.
                if var tick = current {
                    tick.refreshedAt = Date()
                    current = tick
                }
                push()
            }
            if token == heartbeatID { heartbeat = nil }
        }
    }

    private static func stopHeartbeat() {
        heartbeatID += 1
        heartbeat?.cancel()
        heartbeat = nil
    }

    private static func content(
        for state: ATCLiveActivityAttributes.ContentState
    ) -> ActivityContent<ATCLiveActivityAttributes.ContentState> {
        var fresh = state
        fresh.refreshedAt = Date()
        return ActivityContent(state: fresh, staleDate: staleDate(for: state))
    }

    private static func staleDate(
        for state: ATCLiveActivityAttributes.ContentState
    ) -> Date? {
        state.listening
            ? Date().addingTimeInterval(liveStaleAfter)
            : Date().addingTimeInterval(tuningStaleAfter)
    }
}
