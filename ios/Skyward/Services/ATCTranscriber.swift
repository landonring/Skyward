import AVFoundation
import Foundation
import Speech

/// Live speech-to-text for the ATC stream.
///
/// `IcecastStreamer` decodes the audio that is playing and hands it over in
/// bursts — one burst per transmission, because the streamer drops the hiss
/// between them. Each burst gets its own recognition session, which is what
/// makes the text usable: an endless session of radio audio never finalises, so
/// the service keeps rewriting the same growing guess. ATC radio is narrowband
/// and full of phraseology, so this is an aid, not a record — the panel says so.
@MainActor
final class ATCTranscriber: ObservableObject {
    struct Line: Identifiable {
        let id = UUID()
        let at: Date
        let text: String
    }

    enum Status: Equatable {
        case idle
        case requesting
        case listening
        case denied
        case unavailable
        case failed(String)
    }

    @Published private(set) var status: Status = .idle
    @Published private(set) var lines: [Line] = []
    @Published private(set) var partial: String = ""

    /// Words the feed is likely to carry: the field itself and the phraseology
    /// tower and ground use. Helps the recogniser settle callsigns and fixes.
    var context: [String] = []

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var token = 0
    private var wantsAudio = false
    private var lastAudioAt: Date?
    private var utteranceStartedAt: Date?
    private var closingSince: Date?
    private var ticker: Timer?

    /// Silence that ends a transmission.
    private let gapLimit: TimeInterval = 1.1
    /// Longest request to keep open, short of the service's own session limit.
    private let utteranceLimit: TimeInterval = 25
    /// How long a closed session may take to hand back its final result.
    private let closingLimit: TimeInterval = 4

    private let endOfUtteranceCodes: Set<Int> = [203, 216, 1101, 1107, 1110]

    // MARK: Control

    func start() {
        wantsAudio = true
        guard status != .listening, status != .requesting else { return }

        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            beginListening()
        case .notDetermined:
            status = .requesting
            SFSpeechRecognizer.requestAuthorization { [weak self] authorization in
                Task { @MainActor in
                    guard let self, self.wantsAudio else { return }
                    if authorization == .authorized {
                        self.beginListening()
                    } else {
                        self.status = .denied
                    }
                }
            }
        default:
            status = .denied
        }
    }

    /// Drops the transcript when the player moves to another feed; the lines
    /// on screen belonged to a different airport.
    func reset() {
        lines = []
        partial = ""
    }

    func stop() {
        wantsAudio = false
        token += 1
        request?.endAudio()
        task?.cancel()
        request = nil
        task = nil
        partial = ""
        lastAudioAt = nil
        utteranceStartedAt = nil
        closingSince = nil
        stopTicker()
        status = .idle
    }

    /// Called with decoded audio from the stream. Safe to call from any queue.
    nonisolated func append(_ buffer: AVAudioPCMBuffer) {
        Task { @MainActor [weak self] in
            guard let self, self.status == .listening else { return }

            if self.request == nil {
                // Dropping the start of a transmission is worse than waiting for
                // the previous one to finalise, but not by much; the cap keeps
                // the wait short.
                guard self.task == nil else { return }
                self.startUtterance()
            }

            self.lastAudioAt = Date()
            self.request?.append(buffer)
        }
    }

    // MARK: Sessions

    private func beginListening() {
        guard recognizer != nil else {
            status = .unavailable
            return
        }
        status = .listening
        startTicker()
    }

    private func startUtterance() {
        guard let recognizer else {
            status = .unavailable
            return
        }
        guard recognizer.isAvailable || recognizer.supportsOnDeviceRecognition else {
            // Offline with no local model: stay listening, the next burst can
            // still be transcribed if the service comes back.
            return
        }

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.taskHint = .dictation
        if !context.isEmpty {
            request.contextualStrings = context
        }
        // Apple's service is markedly better than the on-device model on 8 kHz
        // radio audio; fall back to the device when there is no network.
        if !recognizer.isAvailable && recognizer.supportsOnDeviceRecognition {
            request.requiresOnDeviceRecognition = true
        }

        token += 1
        let current = token

        self.request = request
        utteranceStartedAt = Date()
        closingSince = nil

        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            Task { @MainActor in
                self?.handle(token: current, result: result, error: error)
            }
        }
    }

    private func handle(
        token current: Int,
        result: SFSpeechRecognitionResult?,
        error: Error?
    ) {
        guard current == token, status == .listening else { return }

        if let result {
            let text = result.bestTranscription.formattedString
                .trimmingCharacters(in: .whitespacesAndNewlines)

            if result.isFinal {
                if !text.isEmpty { partial = text }
                commitPartial()
                finishSession()
                return
            }

            partial = text
        }

        if let error {
            let nsError = error as NSError

            if endOfUtteranceCodes.contains(nsError.code)
                || nsError.domain == "kAFAssistantErrorDomain" {
                // Nothing was said, or the service closed the session.
                commitPartial()
                finishSession()
                return
            }

            // A dropped recognition session is not a reason to stop transcribing:
            // drop the unfinished guess and pick up with the next transmission
            // instead of freezing the panel on an error.
            task?.cancel()
            finishSession()
        }
    }

    /// Ends the request but keeps the session's final result coming back.
    private func closeSession() {
        request?.endAudio()
        request = nil
        closingSince = Date()
    }

    private func finishSession() {
        request = nil
        task = nil
        utteranceStartedAt = nil
        closingSince = nil
        partial = ""
    }

    /// Folds whatever was heard into the transcript, skipping a re-heard repeat.
    private func commitPartial() {
        let text = partial.trimmingCharacters(in: .whitespacesAndNewlines)
        partial = ""
        guard text.count > 3 else { return }

        if let last = lines.last {
            if last.text == text { return }
            if text.hasPrefix(last.text) {
                lines[lines.count - 1] = Line(at: last.at, text: text)
                return
            }
            if last.text.hasPrefix(text) { return }

            let shared = min(12, min(last.text.count, text.count))
            if shared >= 12, text.lowercased().hasPrefix(last.text.lowercased().prefix(shared)) {
                return
            }
        }

        lines.append(Line(at: Date(), text: text))
        if lines.count > 60 { lines.removeFirst() }
    }

    // MARK: Ticker

    private func startTicker() {
        guard ticker == nil else { return }
        ticker = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.tick() }
        }
    }

    private func stopTicker() {
        ticker?.invalidate()
        ticker = nil
    }

    private func tick() {
        guard status == .listening else { return }
        let now = Date()

        if let request {
            let idle = lastAudioAt.map { now.timeIntervalSince($0) } ?? 0
            let long = utteranceStartedAt.map { now.timeIntervalSince($0) } ?? 0
            if idle > gapLimit || long > utteranceLimit {
                request.endAudio()
                self.request = nil
                closingSince = now
            }
            return
        }

        // A closed session that never reports back would block every later
        // transmission.
        if let closingSince, now.timeIntervalSince(closingSince) > closingLimit {
            task?.cancel()
            finishSession()
        }
    }
}
