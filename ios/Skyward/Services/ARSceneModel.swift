import ARKit
import AVFoundation
import Combine
import Foundation
import CoreGraphics
import SceneKit
import simd

// MARK: - Session

enum ARStatus: Equatable {
    case preparing
    case running
    case unavailable(ARUnavailableReason)
}

/// Owns the AR session and turns the live aircraft list into screen markers.
/// The HUD frame is published separately from the status so a settling camera
/// does not rebuild the whole screen.
final class ARSceneModel: NSObject, ObservableObject {
    @Published private(set) var status: ARStatus = .preparing
    @Published private(set) var cameraHeading: Double?
    @Published private(set) var isTracking = false
    let session = ARSession()
    let hud = ARHUDStore()

    weak var sceneView: ARSCNView?
    var selectedHex: String?

    private var targets: [ARTarget] = []
    private var totalInRange = 0
    private var ageSeconds = -1
    private var headingService: HeadingService?
    private var correction: Double = 0
    private var lastHeadingSample = -1
    private var running = false
    private var lastFrameAt: CFTimeInterval = 0
    private var lastHeadingAt: CFTimeInterval = 0
    private var lastTracking: Bool?

    func attach(heading: HeadingService) {
        headingService = heading
    }

    func setTargets(_ batch: ARTargetBatch, age: Int) {
        targets = batch.targets
        totalInRange = batch.totalInRange
        ageSeconds = age
    }

    func start() {
        guard !running else { return }
        guard ARWorldTrackingConfiguration.isSupported else {
            status = .unavailable(.unsupported)
            return
        }

        running = true
        status = .preparing

        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            beginSession()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    guard let self else { return }
                    if granted {
                        self.beginSession()
                    } else {
                        self.running = false
                        self.status = .unavailable(.denied)
                    }
                }
            }
        default:
            running = false
            status = .unavailable(.denied)
        }
    }

    func retry() {
        running = false
        status = .preparing
        start()
    }

    func stop() {
        running = false
        session.pause()
    }

    func pause() {
        session.pause()
    }

    func resume() {
        guard running, case .running = status else { return }
        beginSession(reset: false)
    }

    /// Called when the app comes back from Settings or a system alert. If the
    /// camera was denied and is now allowed, start a fresh session instead of
    /// leaving the user on the dead-end screen.
    func handleBecameActive() {
        if case .unavailable(.denied) = status,
           AVCaptureDevice.authorizationStatus(for: .video) == .authorized {
            retry()
            return
        }
        resume()
    }

    /// The project has already been published; this is only used for hit
    /// testing, so it can stay a plain read of the latest frame.
    func aircraft(at point: CGPoint) -> Aircraft? {
        let markers = hud.frame.markers

        if let labelled = markers.first(where: {
            $0.labelRect?.insetBy(dx: -4, dy: -4).contains(point) ?? false
        }) {
            return labelled.aircraft
        }

        var best: (aircraft: Aircraft, distance: CGFloat)?
        for marker in markers {
            let distance = hypot(marker.target.point.x - point.x, marker.target.point.y - point.y)
            guard distance < 34 else { continue }
            if best == nil || distance < best!.distance {
                best = (marker.aircraft, distance)
            }
        }
        return best?.aircraft
    }

    private func beginSession(reset: Bool = true) {
        guard running else { return }

        let configuration = ARWorldTrackingConfiguration()
        // -Z points true north: the target bearing can be used directly without
        // a separate compass offset. The compass trims any residual error.
        configuration.worldAlignment = .gravityAndHeading
        configuration.planeDetection = []
        configuration.environmentTexturing = .none
        configuration.isAutoFocusEnabled = true

        session.delegate = self
        session.delegateQueue = .main
        session.run(
            configuration,
            options: reset ? [.resetTracking, .removeExistingAnchors] : []
        )
        status = .running
    }

    private func applyHeadingCorrection(cameraBearing: Double) {
        guard let headingService,
              headingService.sampleID != lastHeadingSample,
              let sample = headingService.trueSample,
              let accuracy = headingService.accuracy,
              accuracy >= 0, accuracy <= 25
        else { return }

        lastHeadingSample = headingService.sampleID
        let candidate = HeadingService.shortestDelta(sample - cameraBearing)

        // A large disagreement means the session's north is wrong, not that
        // the user turned; snap it. Otherwise trim smoothly.
        if abs(candidate) > 60 {
            correction = candidate
        } else {
            correction = HeadingService.shortestDelta(
                correction + HeadingService.shortestDelta(candidate - correction) * 0.18
            )
        }
    }

    private func project(
        arBearing: Double,
        elevation: Double,
        camera: ARCamera,
        viewport: CGSize
    ) -> CGPoint? {
        let bearing = arBearing * .pi / 180
        let pitch = elevation * .pi / 180
        let transform = camera.transform

        // ARKit's gravity-and-heading world: +X east, +Y up, -Z true north.
        let direction = SIMD3<Float>(
            Float(sin(bearing) * cos(pitch)),
            Float(sin(pitch)),
            Float(-cos(bearing) * cos(pitch))
        )
        let forward = -SIMD3<Float>(
            transform.columns.2.x,
            transform.columns.2.y,
            transform.columns.2.z
        )
        guard simd_dot(direction, forward) > 0.05 else { return nil }

        let origin = SIMD3<Float>(
            transform.columns.3.x,
            transform.columns.3.y,
            transform.columns.3.z
        )
        let world = origin + direction * 60

        // ARKit projects in the viewport's own units, so passing the view in
        // points returns points: the same space as the SwiftUI HUD.
        let projected = camera.projectPoint(
            world,
            orientation: .portrait,
            viewportSize: viewport
        )
        guard projected.x.isFinite, projected.y.isFinite else { return nil }
        return projected
    }

    private func line(
        arBearing: Double,
        elevation: Double,
        camera: ARCamera,
        viewport: CGSize,
        spread: Double,
        step: Double
    ) -> [CGPoint] {
        var points: [CGPoint] = []
        var offset = -spread
        while offset <= spread {
            if let point = project(
                arBearing: arBearing + offset,
                elevation: elevation,
                camera: camera,
                viewport: viewport
            ) {
                points.append(point)
            }
            offset += step
        }
        return points
    }

    private func handle(_ frame: ARFrame) {
        guard case .running = status, let view = sceneView else { return }
        let size = view.bounds.size
        guard size.width > 1, size.height > 1 else { return }

        // 30 fps is smooth enough for labels and leaves the camera its headroom.
        guard frame.timestamp - lastFrameAt >= 1.0 / 30.0 else { return }
        lastFrameAt = frame.timestamp

        let arCamera = frame.camera
        let cameraBearing = ARGeometry.cameraBearing(transform: arCamera.transform)
        applyHeadingCorrection(cameraBearing: cameraBearing)
        let heading = HeadingService.normalize(cameraBearing + correction)

        if frame.timestamp - lastHeadingAt > 0.12 {
            lastHeadingAt = frame.timestamp
            cameraHeading = heading
        }

        var tracking = false
        if case .normal = frame.camera.trackingState { tracking = true }
        if tracking != lastTracking {
            lastTracking = tracking
            isTracking = tracking
        }

        var screenTargets: [ARScreenTarget] = []
        for target in targets {
            let bearing = HeadingService.normalize(target.bearing - correction)
            guard let point = project(
                arBearing: bearing,
                elevation: target.elevation,
                camera: arCamera,
                viewport: size
            ) else { continue }
            guard point.x > -36, point.x < size.width + 36,
                  point.y > -36, point.y < size.height + 36
            else { continue }
            screenTargets.append(
                ARScreenTarget(
                    id: target.id,
                    aircraft: target.aircraft,
                    point: point,
                    bearing: target.bearing,
                    distance: target.distance
                )
            )
        }

        let markers = ARHUDLayout.markers(
            from: screenTargets,
            size: size,
            safeTop: view.safeAreaInsets.top,
            safeBottom: view.safeAreaInsets.bottom,
            selectedHex: selectedHex
        )

        let horizon = line(
            arBearing: cameraBearing,
            elevation: 0,
            camera: arCamera,
            viewport: size,
            spread: 82,
            step: 4
        )

        var pitchLines: [ARHUDLine] = []
        for elevation in [-20.0, -10.0, 10.0, 20.0] {
            let points = line(
                arBearing: cameraBearing,
                elevation: elevation,
                camera: arCamera,
                viewport: size,
                spread: 34,
                step: 5
            )
            let label = points.first {
                $0.x > 24 && $0.x < size.width * 0.46
                    && $0.y > view.safeAreaInsets.top + 62
                    && $0.y < size.height - 130
            }
            pitchLines.append(
                ARHUDLine(elevation: elevation, points: points, labelPoint: label)
            )
        }

        let nearest = targets.first.map {
            ARNearest(aircraft: $0.aircraft, bearing: $0.bearing, distance: $0.distance)
        }

        var next = ARHUDFrame()
        next.markers = markers
        next.horizon = horizon
        next.pitchLines = pitchLines
        next.heading = heading
        next.nearest = nearest
        next.inView = markers.filter {
            $0.target.point.x >= 0 && $0.target.point.x <= size.width
                && $0.target.point.y >= 0 && $0.target.point.y <= size.height
        }.count
        next.total = totalInRange
        next.isTracking = tracking
        next.updatedAge = ageSeconds
        hud.frame = next
    }
}

extension ARSceneModel: ARSessionDelegate {
    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        handle(frame)
    }

    func session(_ session: ARSession, didFailWithError error: Error) {
        running = false
        session.pause()
        status = .unavailable(.failed(error.localizedDescription))
    }

    func sessionWasInterrupted(_ session: ARSession) {
        // Keep the last frame up; the session resumes with the app.
    }

    func sessionInterruptionEnded(_ session: ARSession) {
        beginSession()
    }
}
