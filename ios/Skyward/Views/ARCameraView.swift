import ARKit
import SceneKit
import SwiftUI

// MARK: - Camera

/// The camera feed and ARKit tracking. Hit testing belongs to the SwiftUI HUD
/// above it, so this view never swallows a touch.
struct ARCameraView: UIViewRepresentable {
    let model: ARSceneModel

    func makeUIView(context: Context) -> ARSCNView {
        let view = ARSCNView(frame: .zero)
        view.session = model.session
        view.scene = SCNScene()
        view.backgroundColor = .black
        view.isUserInteractionEnabled = false
        view.automaticallyUpdatesLighting = false
        view.antialiasingMode = .none
        view.preferredFramesPerSecond = 60
        model.sceneView = view
        return view
    }

    func updateUIView(_ view: ARSCNView, context: Context) {
        if view.session !== model.session {
            view.session = model.session
        }
        model.sceneView = view
    }
}
