import AVFoundation
import Combine
import SwiftUI

// MARK: - Playback state

enum ATCPlaybackState: Equatable {
    case idle
    case connecting
    case playing
    case failed(String)

    var isBusy: Bool {
        switch self {
        case .connecting, .playing: return true
        case .idle, .failed: return false
        }
    }
}

// MARK: - Player

/// One live audio stream at a time, owned by the app rather than a screen, so
/// closing the player sheet (or leaving the airport dashboard) keeps listening.
///
/// Streams come from LiveATC's public mounts. Their edge balancer answers on
/// `d.liveatc.net` and redirects to a regional node; some networks drop that
/// node, so a failed start retries once against the plain Icecast edge.
@MainActor
final class ATCPlayer: ObservableObject {
    static let shared = ATCPlayer()

    @Published private(set) var current: ATCFeed?
    @Published private(set) var airportIdent: String?
    @Published private(set) var state: ATCPlaybackState = .idle

    @Published var volume: Double = 0.85 {
        didSet { streamer.volume = Float(volume) }
    }

    /// Icecast is not something AVPlayer can play, so the audio path is a
    /// URLSession feeding an AudioQueue decoder.
    private let streamer = IcecastStreamer()

    /// Live speech-to-text of the feed that is playing.
    let transcriber = ATCTranscriber()

    private var watchdog: Task<Void, Never>?

    /// 0 = balancer (https), 1 = Icecast edge (plain http).
    private var attempt = 0
    private var edgeRetried = false
    private var feedID: String?
    private var currentAirport: ATCAirport?
    private var cancellables = Set<AnyCancellable>()
    /// Reconnects after a dropout, so a live feed that briefly dies resumes.
    private var dropoutReconnects = 0
    /// Session start, used by the ATC widget's timer.
    private var playbackStartedAt: Date?
    /// Keeps the widget's updatedAt fresh while audio is live, so a snapshot
    /// left behind by a force-quit can be recognised as stale.
    private var widgetHeartbeat: Task<Void, Never>?
    /// Whether audio was live when the system interrupted the session.
    private var wasPlayingBeforeInterruption = false

    private init() {
        streamer.volume = Float(volume)

        let transcriber = self.transcriber
        streamer.onPCM = { buffer in
            transcriber.append(buffer)
        }

        streamer.onEvent = { [weak self] event in
            Task { @MainActor in
                guard let self else { return }
                switch event {
                case .playing:
                    self.watchdog?.cancel()
                    self.dropoutReconnects = 0
                    if self.state != .playing { self.state = .playing }
                    self.transcriber.start()
                    ATCLiveActivity.live()
                    self.publishWidgetState()
                    self.startWidgetHeartbeat()
                case .failed(let reason):
                    // A stream that has already played dropped out; that is a
                    // reconnect, not a failed first start.
                    if self.state == .playing {
                        self.recover(reason: reason)
                    } else {
                        self.retryOrFail(reason: reason)
                    }
                    self.publishWidgetState()
                }
            }
        }

        // The Dynamic Island shows the newest transmission as it is committed.
        transcriber.$lines
            .receive(on: DispatchQueue.main)
            .sink { lines in
                guard let text = lines.last?.text else { return }
                ATCLiveActivity.line(text)
            }
            .store(in: &cancellables)

        // If the transcript cannot run, the island says why instead of waiting.
        transcriber.$status
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { status in
                ATCLiveActivity.transcription(status)
            }
            .store(in: &cancellables)

        // A call, Siri or another app can take the audio session away; the
        // stream, and the panel's claim that it is live, have to follow.
        NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] note in
                Task { @MainActor in self?.handleInterruption(note) }
            }
            .store(in: &cancellables)

        NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] note in
                Task { @MainActor in self?.handleRouteChange(note) }
            }
            .store(in: &cancellables)

        NotificationCenter.default.publisher(for: AVAudioSession.mediaServicesWereResetNotification)
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                Task { @MainActor in self?.resumeAfterAudioReset() }
            }
            .store(in: &cancellables)
    }

    var isPlaying: Bool {
        state == .playing
    }

    func isPlaying(feed: ATCFeed, at ident: String) -> Bool {
        current?.id == feed.id && airportIdent == ident.uppercased() && state == .playing
    }

    func isActive(at ident: String) -> Bool {
        airportIdent == ident.uppercased() && current != nil && (state != .idle || streamer.isRunning)
    }

    // MARK: Controls

    func play(feed: ATCFeed, airport: ATCAirport) {
        // Listening on purpose ends any resume the interruption left pending,
        // including the same-feed early return below.
        wasPlayingBeforeInterruption = false
        if current?.id == feed.id, airportIdent == airport.ident {
            if state == .playing { return }
            resume()
            return
        }
        teardown(clearSelection: true)
        current = feed
        airportIdent = airport.ident
        currentAirport = airport
        feedID = feed.id
        transcriber.context = Self.transcriptionContext(feed: feed, airport: airport)
        ATCLiveActivity.start(feed: feed, airport: airport)
        attempt = 0
        playbackStartedAt = Date()
        activateSession()
        startStream()
        publishWidgetState()
    }

    func pause() {
        guard current != nil else { return }
        // A deliberate pause ends any pending resume-after-interruption.
        wasPlayingBeforeInterruption = false
        watchdog?.cancel()
        streamer.stop()
        transcriber.stop()
        state = .idle
        playbackStartedAt = nil
        widgetHeartbeat?.cancel()
        widgetHeartbeat = nil
        ATCLiveActivity.end()
        publishWidgetState()
    }

    /// A live mount cannot be resumed mid-stream; listening again reconnects.
    func resume() {
        guard let current else { return }
        attempt = 0
        edgeRetried = false
        dropoutReconnects = 0
        playbackStartedAt = Date()
        activateSession()
        if let airport = currentAirport {
            ATCLiveActivity.start(feed: current, airport: airport)
        }
        startStream()
        publishWidgetState()
    }

    func stop() {
        wasPlayingBeforeInterruption = false
        teardown(clearSelection: true)
        ATCLiveActivity.end()
        deactivateSession()
        publishWidgetState()
    }

    /// The field's own names plus the words a tower or ground feed repeats, so
    /// the recogniser has something to fit the radio calls to.
    private static func transcriptionContext(feed: ATCFeed, airport: ATCAirport) -> [String] {
        [
            airport.ident,
            airport.name,
            feed.label,
            "tower", "ground", "clearance", "approach", "departure",
            "cleared for takeoff", "cleared to land", "line up and wait",
            "hold short", "runway", "taxi", "wind", "knots", "heavy",
            "maintain", "descend", "climb", "heading", "squawk",
            "contact", "monitor", "traffic", "requesting", "expect"
        ]
    }

    // MARK: Stream lifecycle

    private func startStream() {
        guard let feedID, let url = streamURL(feedID: feedID, attempt: attempt) else { return }
        state = .connecting
        armConnectWatchdog()
        streamer.start(url: url)
    }

    /// The Icecast edge is asked first: it serves the mount over plain HTTP and
    /// streams reliably. LiveATC's geo balancer is the fallback, though it
    /// answers 403 for clients that do not look like a browser.
    private func streamURL(feedID: String, attempt: Int) -> URL? {
        if attempt == 0 {
            return URL(string: "http://audio.liveatc.net/\(feedID)")
        }
        return URL(string: "https://d.liveatc.net/\(feedID)")
    }

    /// A silent, stalled connection is indistinguishable from "buffering…" in
    /// the UI, so treat 12 seconds of nothing as a failure worth retrying.
    private func armConnectWatchdog() {
        watchdog?.cancel()
        watchdog = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 16_000_000_000)
            guard !Task.isCancelled else { return }
            await MainActor.run {
                guard let self, self.state == .connecting else { return }
                self.retryOrFail(reason: "LiveATC did not start streaming from this network.")
            }
        }
    }

    private func retryOrFail(reason: String?) {
        // Only a stream that is still trying to connect may retry. A failure
        // event queued behind a pause must not put the speaker back on.
        guard state == .connecting else { return }
        guard feedID != nil else { return }
        // A live mount can fail its first item load while the edge is warming
        // up, so try the same address once more before changing hosts.
        if attempt == 0, !edgeRetried {
            edgeRetried = true
            startStream()
            return
        }
        if attempt == 0 {
            attempt = 1
            edgeRetried = false
            startStream()
            return
        }
        fail(reason)
    }

    /// Reconnects to the same mount after a dropout. LiveATC's edge drops idle
    /// or congested listeners, and the mount is live, so listening resumes at
    /// the current moment rather than where it stopped.
    private func recover(reason: String?) {
        guard feedID != nil else { return }
        guard dropoutReconnects < 4 else {
            fail(reason)
            return
        }
        dropoutReconnects += 1
        watchdog?.cancel()
        streamer.stop()
        state = .connecting
        ATCLiveActivity.connecting()
        publishWidgetState()
        watchdog = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard !Task.isCancelled else { return }
            await MainActor.run {
                guard let self, self.state == .connecting, self.current != nil else { return }
                self.attempt = 0
                self.edgeRetried = false
                self.startStream()
            }
        }
    }

    private func fail(_ reason: String?) {
        watchdog?.cancel()
        streamer.stop()
        transcriber.stop()
        ATCLiveActivity.end()
        playbackStartedAt = nil
        widgetHeartbeat?.cancel()
        widgetHeartbeat = nil
        let text = (reason?.isEmpty == false ? reason! : "LiveATC's stream host is unreachable from this network.")
        state = .failed(text)
        publishWidgetState()
    }

    private func teardown(clearSelection: Bool) {
        watchdog?.cancel()
        watchdog = nil
        streamer.stop()
        transcriber.stop()
        transcriber.reset()
        attempt = 0
        edgeRetried = false
        dropoutReconnects = 0
        playbackStartedAt = nil
        widgetHeartbeat?.cancel()
        widgetHeartbeat = nil
        if clearSelection {
            current = nil
            airportIdent = nil
            feedID = nil
            state = .idle
        }
    }

    // MARK: Widget

    /// The ATC widget mirrors whichever feed the app owns, or clears itself
    /// when nothing is playing.
    private func publishWidgetState(refresh: Bool = true) {
        // The widget is for audio that is live or about to be. A paused or
        // failed feed has no live audio behind it, so it clears rather than
        // showing a station that sounds like it is still playing.
        guard let current, let airportIdent,
              state == .playing || state == .connecting else {
            WidgetBridge.publishATC(ident: nil)
            return
        }
        WidgetBridge.publishATC(
            ident: airportIdent,
            airportName: currentAirport?.name ?? airportIdent,
            feedLabel: current.label,
            listening: state == .playing,
            startedAt: playbackStartedAt,
            refresh: refresh
        )
    }

    private func startWidgetHeartbeat() {
        widgetHeartbeat?.cancel()
        widgetHeartbeat = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                guard !Task.isCancelled, let self else { return }
                guard self.state == .playing else { return }
                // No WidgetKit reload here: the widget's own timeline reads
                // this snapshot. Reloading every minute would spend its budget.
                self.publishWidgetState(refresh: false)
            }
        }
    }

    // MARK: System audio events

    private func handleInterruption(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw)
        else { return }

        switch type {
        case .began:
            // A duplicate begin must not erase a resume already pending. A call
            // silences the output but the streamer keeps reading; stop it
            // cleanly so the stall watchdog cannot reconnect into a session
            // that is muted for the length of the call.
            guard state == .playing || state == .connecting else { break }
            pause()
            wasPlayingBeforeInterruption = true
        case .ended:
            // Resume only a stream this interruption itself paused, and only
            // when the system says the session may be taken back.
            guard wasPlayingBeforeInterruption, state == .idle, current != nil else { return }
            wasPlayingBeforeInterruption = false
            let rawOptions = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            guard AVAudioSession.InterruptionOptions(rawValue: rawOptions).contains(.shouldResume)
            else { return }
            activateSession()
            // The queue is left stopped by the interruption; a clean reconnect
            // (and a fresh recogniser session) is more reliable than resuming.
            resume()
        @unknown default:
            break
        }
    }

    /// Unplugging headphones must not put tower audio on the speaker.
    private func handleRouteChange(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
              AVAudioSession.RouteChangeReason(rawValue: raw) == .oldDeviceUnavailable,
              state == .playing || state == .connecting
        else { return }
        pause()
    }

    private func resumeAfterAudioReset() {
        guard state == .playing || state == .connecting else { return }
        resume()
    }

    // MARK: Audio session

    private func activateSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.mixWithOthers])
        try? session.setActive(true)
    }

    private func deactivateSession() {
        try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
    }
}

// MARK: - Player screen

struct ATCPlayerView: View {
    @ObservedObject private var player = ATCPlayer.shared
    @Environment(\.dismiss) private var dismiss

    let ident: String
    @State private var selectedID: String?

    private var airport: ATCAirport? {
        ATCFeedCatalog.shared.airport(for: ident)
    }

    private var feeds: [ATCFeed] {
        airport?.feeds ?? []
    }

    private var selectedFeed: ATCFeed? {
        if let selectedID, let match = feeds.first(where: { $0.id == selectedID }) { return match }
        if let current = player.current, player.airportIdent == airport?.ident,
           feeds.contains(where: { $0.id == current.id }) {
            return current
        }
        return feeds.first
    }

    private var playingThisFeed: Bool {
        guard let airport, let selectedFeed else { return false }
        return player.isPlaying(feed: selectedFeed, at: airport.ident)
    }

    private var activeHere: Bool {
        guard let airport else { return false }
        return player.isActive(at: airport.ident)
    }

    var body: some View {
        ZStack {
            Theme.bg.ignoresSafeArea()

            if let airport {
                ScrollView {
                    VStack(spacing: 14) {
                        header(airport)
                        if feeds.isEmpty {
                            emptyState
                        } else {
                            feedPicker
                            transportPanel(airport)
                            ATCTranscriptPanel(transcriber: player.transcriber)
                            footer
                        }
                    }
                    .padding(16)
                    .padding(.bottom, 20)
                }
            } else {
                VStack(spacing: 14) {
                    header(nil)
                    emptyState
                    Spacer(minLength: 0)
                }
                .padding(16)
            }
        }
        .presentationBackground(Theme.bg)
        .onAppear {
            if selectedID == nil {
                if player.airportIdent == airport?.ident, let current = player.current {
                    selectedID = current.id
                } else {
                    selectedID = feeds.first?.id
                }
            }
        }
    }

    // MARK: Header

    private func header(_ airport: ATCAirport?) -> some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Image(systemName: "headphones")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Theme.amber)
                    Text(airport?.ident ?? ident.uppercased())
                        .font(.system(size: 22, weight: .heavy))
                        .tracking(0.2)
                        .foregroundStyle(Theme.ink)
                }
                Text(airport?.name ?? "Live ATC audio")
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
                    .lineLimit(2)
            }

            Spacer(minLength: 0)

            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Theme.muted)
                    .frame(width: 30, height: 30)
                    .background(Circle().fill(Theme.panelHi))
                    .overlay(Circle().strokeBorder(Theme.line, lineWidth: 1))
            }
            .buttonStyle(PressableStyle())
            .accessibilityLabel("Close")
        }
    }

    // MARK: Feed picker

    private var feedPicker: some View {
        VStack(alignment: .leading, spacing: 8) {
            MicroLabel(text: "\(feeds.count) feeds · tap to choose")
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 7) {
                    ForEach(feeds) { feed in
                        feedChip(feed)
                    }
                }
                .padding(.vertical, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func feedChip(_ feed: ATCFeed) -> some View {
        let selected = selectedFeed?.id == feed.id
        let live = player.current?.id == feed.id && player.airportIdent == airport?.ident && player.state == .playing
        return Button {
            selectedID = feed.id
        } label: {
            HStack(spacing: 5) {
                if live {
                    Circle()
                        .fill(Theme.bgDeep)
                        .frame(width: 5, height: 5)
                }
                Text(feed.label)
                    .font(.mono(10.5, .semibold))
                    .tracking(0.6)
            }
            .foregroundStyle(selected ? Theme.bgDeep : Theme.muted)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Capsule().fill(selected ? Theme.amber : Theme.panelHi))
            .overlay(
                Capsule().strokeBorder(selected ? .clear : Theme.line, lineWidth: 1)
            )
        }
        .buttonStyle(PressableStyle())
    }

    // MARK: Transport

    private func transportPanel(_ airport: ATCAirport) -> some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 9) {
                    statusDot
                    Text(statusText)
                        .font(.mono(10.5, .semibold))
                        .tracking(0.5)
                        .foregroundStyle(statusTint)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                    if playingThisFeed {
                        EqualizerBars(color: Theme.green, animated: true)
                    }
                }

                Button {
                    if playingThisFeed || (activeHere && player.state == .connecting) {
                        player.stop()
                    } else if let selectedFeed {
                        player.play(feed: selectedFeed, airport: airport)
                    }
                } label: {
                    HStack(spacing: 9) {
                        Image(systemName: playingThisFeed ? "stop.fill" : "play.fill")
                            .font(.system(size: 14, weight: .bold))
                        Text(playingThisFeed ? "Stop" : (player.state == .connecting && activeHere ? "Connecting…" : "Listen live"))
                            .font(.system(size: 15, weight: .semibold))
                    }
                    .foregroundStyle(Theme.bgDeep)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 15)
                    .background(
                        RoundedRectangle(cornerRadius: 15, style: .continuous)
                            .fill(Theme.amber)
                    )
                }
                .buttonStyle(PressableStyle())
                .disabled(selectedFeed == nil)

                HStack(spacing: 10) {
                    Image(systemName: "speaker.fill")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                    Slider(value: $player.volume, in: 0...1)
                        .tint(Theme.amber)
                    Image(systemName: "speaker.wave.3.fill")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Theme.faint)
                    Text("\(Int(player.volume * 100))%")
                        .font(.mono(9.5, .medium))
                        .foregroundStyle(Theme.faint)
                        .frame(width: 32, alignment: .trailing)
                }

                Hairline()

                VStack(alignment: .leading, spacing: 5) {
                    MicroLabel(text: "selected")
                    HStack(spacing: 8) {
                        Text(selectedFeed?.label ?? "—")
                            .font(.mono(12, .semibold))
                            .foregroundStyle(Theme.ink)
                        Text(selectedFeed?.id ?? "")
                            .font(.mono(9.5))
                            .foregroundStyle(Theme.faint)
                            .lineLimit(1)
                        Spacer(minLength: 0)
                        Pill(text: "liveatc", tint: Theme.muted)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var statusDot: some View {
        switch player.state {
        case .playing:
            LiveDotPulse(color: Theme.green)
        case .connecting:
            LiveDotPulse(color: Theme.cyan)
        case .failed:
            Circle().fill(Theme.red).frame(width: 7, height: 7)
        case .idle:
            Circle().fill(Theme.faint).frame(width: 7, height: 7)
        }
    }

    private var statusText: String {
        guard activeHere else {
            // Audio can be live at another field; saying READY there makes the
            // panel look broken when sound is already coming out of the phone.
            if player.state == .playing, let other = player.airportIdent {
                return "LIVE · \(other)"
            }
            return feeds.isEmpty ? "NO FEED" : "READY"
        }
        switch player.state {
        case .playing: return "LIVE · \(player.current?.label.uppercased() ?? "")"
        case .connecting: return "CONNECTING"
        case .failed(let reason): return reason.uppercased()
        case .idle: return "PAUSED"
        }
    }

    private var statusTint: Color {
        switch player.state {
        case .playing: return Theme.green
        case .connecting: return Theme.cyan
        case .failed: return Theme.red
        case .idle: return Theme.faint
        }
    }

    // MARK: Empty + footer

    private var emptyState: some View {
        SkyPanel {
            VStack(spacing: 9) {
                Image(systemName: "antenna.radiowaves.left.and.right.slash")
                    .font(.system(size: 26, weight: .light))
                    .foregroundStyle(Theme.faint)
                Text(feeds.isEmpty
                     ? "No live ATC audio catalogued for this field."
                     : "Pick a feed to start listening.")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 18)
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            Link(destination: URL(string: "https://www.liveatc.net/")!) {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.up.right")
                        .font(.system(size: 9, weight: .bold))
                    Text("LiveATC.net")
                        .font(.mono(10, .semibold))
                        .tracking(0.8)
                }
                .foregroundStyle(Theme.cyan)
            }

            Text("This is a public feed relayed by LiveATC. Skyward is independent and not affiliated with LiveATC, any airport, or any air navigation service provider.")
                .font(.system(size: 10.5))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
    }
}

// MARK: - Transcript

/// Readable text of what is being said on the feed that is playing. Kept to the
/// last few transmissions so the panel stays glanceable.
struct ATCTranscriptPanel: View {
    @ObservedObject var transcriber: ATCTranscriber

    private static let clock: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateFormat = "HH:mm:ss"
        return formatter
    }()

    var body: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 6) {
                    Image(systemName: "text.bubble")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(Theme.amber)
                    Text("TRANSCRIPT")
                        .font(.mono(9.5, .bold))
                        .tracking(1)
                        .foregroundStyle(Theme.faint)
                    Spacer(minLength: 0)
                    statusBadge
                }

                content

                Text("Automatic transcription. Approximate — not for operational use.")
                    .font(.system(size: 9.5))
                    .foregroundStyle(Theme.faint)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    @ViewBuilder
    private var statusBadge: some View {
        switch transcriber.status {
        case .listening:
            Pill(text: "listening", tint: Theme.green)
        case .requesting:
            Pill(text: "permission", tint: Theme.amber)
        case .denied:
            Pill(text: "off", tint: Theme.amber)
        case .unavailable:
            Pill(text: "unavailable", tint: Theme.amber)
        case .failed:
            Pill(text: "error", tint: Theme.amber)
        case .idle:
            Pill(text: "idle", tint: Theme.muted)
        }
    }

    @ViewBuilder
    private var content: some View {
        switch transcriber.status {
        case .listening:
            transcript
        case .requesting:
            note("Waiting for speech recognition permission…")
        case .denied:
            VStack(alignment: .leading, spacing: 8) {
                note("Speech recognition is off for Skyward, so the audio cannot be transcribed.")
                Button {
                    guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
                    UIApplication.shared.open(url)
                } label: {
                    Text("Open Settings")
                        .font(.mono(10, .bold))
                        .foregroundStyle(Theme.green)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 6)
                        .background(Capsule().fill(Theme.green.opacity(0.12)))
                }
                .buttonStyle(PressableStyle())
            }
        case .unavailable:
            note("On-device recognition is not available for this language on this device.")
        case .failed(let message):
            note(message.isEmpty ? "The transcript stopped." : message)
        case .idle:
            note("Transcription starts when a feed is playing.")
        }

        if !transcriber.lines.isEmpty, transcriber.status != .listening {
            transcript
        }
    }

    private var transcript: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(transcriber.lines.suffix(6))) { line in
                HStack(alignment: .top, spacing: 8) {
                    Text(Self.clock.string(from: line.at))
                        .font(.mono(9, .medium))
                        .foregroundStyle(Theme.faint)
                    Text(line.text)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if !transcriber.partial.isEmpty {
                HStack(alignment: .top, spacing: 8) {
                    Text("live")
                        .font(.mono(9, .medium))
                        .foregroundStyle(Theme.green.opacity(0.7))
                    Text(transcriber.partial)
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.green)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if transcriber.lines.isEmpty, transcriber.partial.isEmpty {
                note("Listening for the first transmission…")
            }
        }
    }

    private func note(_ text: String) -> some View {
        Text(text)
            .font(.system(size: 12))
            .foregroundStyle(Theme.muted)
            .fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Inline entry point

/// Compact "ATC audio" control for the airport dashboard. Audio keeps playing
/// after the sheet closes; the button reflects that.
struct ATCInlineButton: View {
    let ident: String

    @ObservedObject private var player = ATCPlayer.shared
    @State private var show = false

    private var hasFeeds: Bool {
        !ATCFeedCatalog.shared.feeds(for: ident).isEmpty
    }

    private var liveHere: Bool {
        player.airportIdent == ident.uppercased() && player.state == .playing
    }

    var body: some View {
        Button {
            show = true
        } label: {
            HStack(spacing: 7) {
                if liveHere {
                    EqualizerBars(color: Theme.amber, animated: true)
                } else {
                    Image(systemName: "headphones")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.amber)
                }
                Text(liveHere ? "ATC audio live" : "ATC audio")
                    .font(.system(size: 13, weight: .bold))
                    .lineLimit(1)
            }
            .foregroundStyle(liveHere ? Theme.amber : (hasFeeds ? Theme.ink : Theme.faint))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 11)
            .background(
                RoundedRectangle(cornerRadius: 13, style: .continuous)
                    .fill(liveHere ? Theme.amber.opacity(0.12) : Theme.panelHi)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 13, style: .continuous)
                    .strokeBorder(liveHere ? Theme.amber.opacity(0.4) : Theme.line, lineWidth: 1)
            )
        }
        .buttonStyle(PressableStyle())
        .disabled(!hasFeeds)
        .accessibilityLabel(hasFeeds ? "Live ATC audio" : "No live ATC audio catalogued for this field")
        .sheet(isPresented: $show) {
            ATCPlayerView(ident: ident)
                .presentationDetents([.large])
                .presentationDragIndicator(.hidden)
        }
    }
}

// MARK: - Small indicators

private struct LiveDotPulse: View {
    var color: Color
    @State private var on = false

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: 7, height: 7)
            .opacity(on ? 1 : 0.4)
            .animation(.easeInOut(duration: 1).repeatForever(autoreverses: true), value: on)
            .onAppear { on = true }
    }
}

/// Three bars that rise and fall like a level meter.
struct EqualizerBars: View {
    var color: Color = Theme.green
    var animated: Bool = true
    @State private var phase = false

    var body: some View {
        HStack(alignment: .bottom, spacing: 1.5) {
            bar(height: phase ? 9 : 4)
            bar(height: phase ? 13 : 7)
            bar(height: phase ? 6 : 11)
        }
        .frame(height: 13)
        .onAppear {
            guard animated else { return }
            withAnimation(.easeInOut(duration: 0.45).repeatForever(autoreverses: true)) {
                phase = true
            }
        }
    }

    private func bar(height: CGFloat) -> some View {
        RoundedRectangle(cornerRadius: 1)
            .fill(color)
            .frame(width: 2, height: height)
    }
}
