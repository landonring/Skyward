import AudioToolbox
import AVFoundation
import Foundation

/// Plays a LiveATC Icecast mount.
///
/// AVPlayer cannot play these mounts: Icecast answers with `Connection: Close`,
/// no Content-Length and no chunking, and AVFoundation gives up with
/// `-1005` "network connection lost" — reproducible outside the app as well, so
/// it is the transport, not the address. URLSession reads the same mount
/// perfectly, so the bytes are parsed with AudioFileStream and handed to an
/// AudioQueue, which decodes MP3 itself.
final class IcecastStreamer: NSObject {
    enum Event {
        case playing
        case failed(String)
    }

    /// Delivered on the main thread.
    var onEvent: ((Event) -> Void)?

    /// Decoded PCM for the transcriber. Only produced while someone is listening,
    /// and delivered on the streamer's own queue.
    var onPCM: ((AVAudioPCMBuffer) -> Void)?

    private(set) var isRunning = false

    var volume: Float = 1 {
        didSet {
            stateQueue.async { [weak self] in
                guard let self, let queue = self.audioQueue else { return }
                AudioQueueSetParameter(queue, kAudioQueueParam_Volume, self.volume)
            }
        }
    }

    // Audio packet parsing and pumping must not queue behind map rendering.
    private let stateQueue = DispatchQueue(label: "skyward.icecast", qos: .userInteractive)
    /// Transcription audio is decoded here, away from the playback queue.
    private let pcmQueue = DispatchQueue(label: "skyward.icecast.pcm", qos: .utility)
    private var session: URLSession?
    private var task: URLSessionDataTask?
    private var fileStream: AudioFileStreamID?
    private var audioQueue: AudioQueueRef?
    private var format = AudioStreamBasicDescription()
    private var hasFormat = false
    private var freeBuffers: [AudioQueueBufferRef] = []
    private var packets: [(Data, AudioStreamPacketDescription?)] = []
    private let bufferCount = 4
    private let bufferCapacity: UInt32 = 32 * 1024
    private var stopping = true
    private var converter: AVAudioConverter?
    private var pcmFormat: AVAudioFormat?
    private var lastDataAt: Date?
    private var stallTimer: DispatchSourceTimer?

    private static func peakLevel(_ buffer: AVAudioPCMBuffer) -> Int {
        guard let samples = buffer.int16ChannelData?[0] else { return 0 }
        let count = Int(buffer.frameLength)
        guard count > 0 else { return 0 }

        var peak = 0
        for index in 0..<count {
            let value = abs(Int(samples[index]))
            if value > peak { peak = value }
        }
        return peak
    }

    // MARK: Control

    func start(url: URL) {
        stop()
        stateQueue.async { [weak self] in
            guard let self else { return }
            self.stopping = false

            var streamID: AudioFileStreamID?
            let status = AudioFileStreamOpen(
                Unmanaged.passUnretained(self).toOpaque(),
                propertyCallback,
                packetCallback,
                kAudioFileMP3Type,
                &streamID
            )
            guard status == noErr, let streamID else {
                self.emit(.failed("Could not open the audio parser."))
                return
            }
            self.fileStream = streamID

            let configuration = URLSessionConfiguration.ephemeral
            configuration.timeoutIntervalForRequest = 20
            configuration.timeoutIntervalForResource = 24 * 3600
            configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
            configuration.httpAdditionalHeaders = [
                "User-Agent": "Skyward-iOS/1.0 (live ATC radar app)",
                "Accept": "audio/mpeg,audio/*,*/*",
                "Icy-MetaData": "0",
            ]
            let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
            self.session = session

            var request = URLRequest(url: url)
            request.timeoutInterval = 20
            let task = session.dataTask(with: request)
            self.task = task
            self.lastDataAt = Date()
            self.startStallWatch()
            task.resume()
        }
    }

    /// A mount can stay connected while it stops sending: the socket is open,
    /// the queue drains, and the panel keeps claiming LIVE over silence. Nine
    /// silent seconds is a dead stream, not a pause in the radio.
    private func startStallWatch() {
        stallTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: stateQueue)
        timer.schedule(deadline: .now() + 5, repeating: 2)
        timer.setEventHandler { [weak self] in self?.checkStall() }
        stallTimer = timer
        timer.resume()
    }

    private func checkStall() {
        guard !stopping, isRunning, let last = lastDataAt else { return }
        guard Date().timeIntervalSince(last) > 9 else { return }
        lastDataAt = nil
        stallTimer?.cancel()
        stallTimer = nil
        emit(.failed("The stream stalled."))
    }

    func stop() {
        stateQueue.async { [weak self] in
            guard let self else { return }
            self.stopping = true
            self.stallTimer?.cancel()
            self.stallTimer = nil
            self.lastDataAt = nil
            self.task?.cancel()
            self.task = nil
            self.session?.invalidateAndCancel()
            self.session = nil

            // Disposed asynchronously: these callbacks hop onto this same serial
            // queue, so a synchronous dispose would deadlock it.
            if let queue = self.audioQueue {
                self.audioQueue = nil
                AudioQueueStop(queue, false)
                AudioQueueDispose(queue, false)
            }

            if let stream = self.fileStream { AudioFileStreamClose(stream) }
            self.fileStream = nil
            self.freeBuffers = []
            self.packets = []
            self.hasFormat = false
            self.isRunning = false
        }
    }

    // MARK: AudioFileStream callbacks

    fileprivate func handleProperty(_ property: AudioFileStreamPropertyID) {
        guard let stream = fileStream else { return }
        guard property == kAudioFileStreamProperty_DataFormat else { return }

        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard AudioFileStreamGetProperty(stream, property, &size, &format) == noErr else { return }
        prepareQueue()
    }

    fileprivate func handlePackets(
        numberBytes: Int,
        count: Int,
        data: UnsafeRawPointer,
        descriptions: UnsafeMutablePointer<AudioStreamPacketDescription>?
    ) {
        let bytes = Data(bytes: data, count: numberBytes)
        var fresh: [(Data, AudioStreamPacketDescription?)] = []

        if let descriptions, count > 0 {
            for index in 0..<count {
                let description = descriptions[index]
                let start = Int(description.mStartOffset)
                let length = Int(description.mDataByteSize)
                guard start >= 0, length > 0, start + length <= bytes.count else { continue }
                fresh.append((
                    bytes.subdata(in: start..<(start + length)),
                    AudioStreamPacketDescription(
                        mStartOffset: 0,
                        mVariableFramesInPacket: description.mVariableFramesInPacket,
                        mDataByteSize: description.mDataByteSize
                    )
                ))
            }
        } else if !bytes.isEmpty {
            fresh.append((bytes, nil))
        }

        packets.append(contentsOf: fresh)
        feedPCM(fresh)
        pump()
    }

    private func prepareQueue() {
        guard audioQueue == nil, format.mSampleRate > 0 else { return }

        var description = format
        let status = AudioQueueNewOutput(
            &description,
            outputCallback,
            Unmanaged.passUnretained(self).toOpaque(),
            nil,
            nil,
            0,
            &audioQueue
        )
        guard status == noErr, let queue = audioQueue else {
            emit(.failed("Audio output could not be created."))
            return
        }

        hasFormat = true
        AudioQueueSetParameter(queue, kAudioQueueParam_Volume, volume)

        // A 16 kHz mono PCM copy of the same packets feeds the transcriber.
        if let source = AVAudioFormat(streamDescription: &format),
           let target = AVAudioFormat(
               commonFormat: .pcmFormatInt16,
               sampleRate: 16_000,
               channels: 1,
               interleaved: true
           ) {
            pcmFormat = target
            converter = AVAudioConverter(from: source, to: target)
        }

        freeBuffers = []
        for _ in 0..<bufferCount {
            var buffer: AudioQueueBufferRef?
            if AudioQueueAllocateBuffer(queue, bufferCapacity, &buffer) == noErr, let buffer {
                freeBuffers.append(buffer)
            }
        }
        pump()
    }

    /// Decodes the same MP3 packets to PCM for the recogniser. Skipped entirely
    /// when no transcript is wanted, and done on a queue of its own: the
    /// conversion is heavier than pumping audio buffers, and doing it inline
    /// starved the queue enough to be audible as stutter on the live feed.
    private func feedPCM(_ fresh: [(Data, AudioStreamPacketDescription?)]) {
        guard let converter, let pcmFormat, let onPCM, !fresh.isEmpty else { return }
        pcmQueue.async {
            guard let pcm = Self.decodePCM(fresh, converter: converter, format: pcmFormat) else { return }
            // An ATC feed is mostly hiss between transmissions, and a recogniser
            // fed silence invents words. Only forward audio that has some level.
            guard Self.peakLevel(pcm) > 600 else { return }
            onPCM(pcm)
        }
    }

    private static func decodePCM(
        _ fresh: [(Data, AudioStreamPacketDescription?)],
        converter: AVAudioConverter,
        format: AVAudioFormat
    ) -> AVAudioPCMBuffer? {
        let totalBytes = fresh.reduce(0) { $0 + $1.0.count }
        let largest = fresh.map { $0.0.count }.max() ?? 0
        guard totalBytes > 0, largest > 0 else { return nil }
        let compressed = AVAudioCompressedBuffer(
            format: converter.inputFormat,
            packetCapacity: AVAudioPacketCount(fresh.count),
            maximumPacketSize: largest
        )

        var offset = 0
        for (index, packet) in fresh.enumerated() {
            packet.0.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else { return }
                memcpy(compressed.data.advanced(by: offset), base, packet.0.count)
            }
            if let descriptions = compressed.packetDescriptions {
                descriptions[index] = AudioStreamPacketDescription(
                    mStartOffset: Int64(offset),
                    mVariableFramesInPacket: packet.1?.mVariableFramesInPacket ?? 0,
                    mDataByteSize: UInt32(packet.0.count)
                )
            }
            offset += packet.0.count
        }
        compressed.byteLength = UInt32(offset)
        compressed.packetCount = AVAudioPacketCount(fresh.count)

        guard let pcm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16_384) else { return nil }

        var supplied = false
        var conversionError: NSError?
        let status = converter.convert(to: pcm, error: &conversionError) { _, outStatus in
            if supplied {
                outStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            outStatus.pointee = .haveData
            return compressed
        }

        guard status != .error, pcm.frameLength > 0 else { return nil }
        return pcm
    }

    /// Fills every free buffer from the parsed packet queue.
    private func pump() {
        guard hasFormat, let queue = audioQueue else { return }

        while !freeBuffers.isEmpty, !packets.isEmpty {
            let buffer = freeBuffers.removeFirst()
            var payload: [UInt8] = []
            var descriptions: [AudioStreamPacketDescription] = []
            var usesDescriptions = true

            while let next = packets.first {
                if payload.count + next.0.count > Int(bufferCapacity) {
                    if payload.isEmpty {
                        // A single oversized packet would stall the queue; drop it.
                        packets.removeFirst()
                        continue
                    }
                    break
                }
                let offset = Int64(payload.count)
                payload.append(contentsOf: next.0)
                if let description = next.1 {
                    var copy = description
                    copy.mStartOffset = offset
                    descriptions.append(copy)
                } else {
                    usesDescriptions = false
                }
                packets.removeFirst()
            }

            guard !payload.isEmpty else { break }

            payload.withUnsafeBytes { raw in
                if let base = raw.baseAddress {
                    memcpy(buffer.pointee.mAudioData, base, payload.count)
                }
            }
            buffer.pointee.mAudioDataByteSize = UInt32(payload.count)

            if usesDescriptions, !descriptions.isEmpty {
                _ = descriptions.withUnsafeBufferPointer { pointer in
                    AudioQueueEnqueueBuffer(queue, buffer, UInt32(pointer.count), pointer.baseAddress)
                }
            } else {
                AudioQueueEnqueueBuffer(queue, buffer, 0, nil)
            }

            if !isRunning {
                isRunning = true
                guard AudioQueueStart(queue, nil) == noErr else {
                    isRunning = false
                    emit(.failed("Audio output could not start."))
                    return
                }
                emit(.playing)
            }
        }
    }

    fileprivate func bufferFinished(_ buffer: AudioQueueBufferRef) {
        stateQueue.async { [weak self] in
            guard let self, self.audioQueue != nil else { return }
            self.freeBuffers.append(buffer)
            self.pump()
        }
    }

    private func emit(_ event: Event) {
        let callback = onEvent
        DispatchQueue.main.async { callback?(event) }
    }
}

// MARK: - URLSession

extension IcecastStreamer: URLSessionDataDelegate {
    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            return
        }
        guard (200 ..< 300).contains(http.statusCode) else {
            completionHandler(.cancel)
            stateQueue.async { [weak self] in
                guard let self, !self.stopping, dataTask === self.task else { return }
                self.emit(.failed("LiveATC answered \(http.statusCode)."))
            }
            return
        }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        stateQueue.async { [weak self] in
            // A superseded session's last bytes must not be parsed into the new
            // stream: the identities are what tell a reconnect's tail apart.
            guard let self, !self.stopping, dataTask === self.task, let stream = self.fileStream else { return }
            self.lastDataAt = Date()
            data.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else { return }
                _ = AudioFileStreamParseBytes(stream, UInt32(data.count), base, [])
            }
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error else { return }
        stateQueue.async { [weak self] in
            // `start()` stops the previous stream before opening the next one;
            // the cancelled task's error arrives late, and reporting it as a
            // failure would knock the new session into a reconnect loop.
            guard let self, !self.stopping, task === self.task else { return }
            self.task = nil
            self.emit(.failed(error.localizedDescription))
        }
    }
}

// MARK: - C callbacks

private let propertyCallback: AudioFileStream_PropertyListenerProc = { userData, _, property, _ in
    Unmanaged<IcecastStreamer>.fromOpaque(userData)
        .takeUnretainedValue()
        .handleProperty(property)
}

private let packetCallback: AudioFileStream_PacketsProc = {
    userData, numberBytes, numberPackets, inputData, descriptions in
    Unmanaged<IcecastStreamer>.fromOpaque(userData)
        .takeUnretainedValue()
        .handlePackets(
            numberBytes: Int(numberBytes),
            count: Int(numberPackets),
            data: inputData,
            descriptions: descriptions
        )
}

private let outputCallback: AudioQueueOutputCallback = { userData, _, buffer in
    guard let userData else { return }
    Unmanaged<IcecastStreamer>.fromOpaque(userData)
        .takeUnretainedValue()
        .bufferFinished(buffer)
}
