import UIKit

/// Top-down aircraft images for the scope, drawn once per kind and tint.
///
/// A generic SF Symbol makes every contact look the same; these silhouettes
/// differ by kind (airliner, cargo, jet, helicopter, military) so the shape
/// carries information alongside the colour. The image is rendered with a
/// dark halo so it stays legible over both the night tiles and the day map.
enum AircraftGlyph {
    /// The coordinate space the paths are authored in.
    private static let design: CGFloat = 26
    private static var cache: [String: UIImage] = [:]

    /// `spinningRotor` leaves the main rotor out of the silhouette so a marker
    /// can draw the blades itself and turn them around the hub.
    static func image(
        for kind: Aircraft.Kind,
        tint: UIColor,
        size: CGFloat = 22,
        spinningRotor: Bool = false
    ) -> UIImage {
        let key = "\(kind.rawValue)|\(Int(size.rounded()))|\(spinningRotor)|\(components(tint))"
        if let cached = cache[key] { return cached }
        let image = draw(kind: kind, tint: tint, size: size, spinningRotor: spinningRotor)
        cache[key] = image
        return image
    }

    // MARK: Rotor

    /// Hub centre in the 26-unit design box, and the rotor's span there.
    static let rotorHub = CGPoint(x: 13, y: 9.775)
    static let rotorSpan: CGFloat = 22

    /// Where a marker of `size` points puts the rotor: its diameter and its
    /// offset from the marker's centre.
    static func rotorLayout(size: CGFloat) -> (diameter: CGFloat, offset: CGPoint) {
        let scale = size / design
        return (
            rotorSpan * scale,
            CGPoint(x: 0, y: (rotorHub.y - design / 2) * scale)
        )
    }

    /// How deep the main rotor bar is at a given span; the marker needs it to
    /// place the separately drawn rotor over the hub.
    static func rotorThickness(diameter: CGFloat) -> CGFloat {
        max(3.5, diameter * 0.19)
    }

    /// The main rotor by itself, centred in its own image, so an image view can
    /// spin it without turning the fuselage.
    static func rotor(tint: UIColor, diameter: CGFloat) -> UIImage {
        let key = "rotor|\(Int(diameter.rounded()))|\(components(tint))"
        if let cached = cache[key] { return cached }

        let thickness = rotorThickness(diameter: diameter)
        let format = UIGraphicsImageRendererFormat()
        format.opaque = false
        format.scale = UIScreen.main.scale
        let renderer = UIGraphicsImageRenderer(
            size: CGSize(width: diameter, height: thickness),
            format: format
        )

        let image = renderer.image { _ in
            let blade = UIBezierPath(
                roundedRect: CGRect(
                    x: 0.7,
                    y: thickness / 2 - thickness * 0.20,
                    width: diameter - 1.4,
                    height: thickness * 0.40
                ),
                cornerRadius: thickness * 0.20
            )
            UIColor(red: 0.016, green: 0.027, blue: 0.043, alpha: 0.85).setStroke()
            blade.lineWidth = 1.3
            blade.lineJoinStyle = .round
            blade.stroke()

            tint.setFill()
            blade.fill()
        }
        cache[key] = image
        return image
    }

    // MARK: Rendering

    private static func draw(
        kind: Aircraft.Kind,
        tint: UIColor,
        size: CGFloat,
        spinningRotor: Bool
    ) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.opaque = false
        format.scale = UIScreen.main.scale
        let renderer = UIGraphicsImageRenderer(
            size: CGSize(width: size, height: size),
            format: format
        )

        return renderer.image { _ in
            let scale = size / design
            let shapes = paths(for: kind, spinningRotor: spinningRotor).map { path -> UIBezierPath in
                let copy = path.copy() as! UIBezierPath
                copy.apply(CGAffineTransform(scaleX: scale, y: scale))
                return copy
            }

            // Halo first, then the tinted fill: a dark edge separates a bright
            // marker from bright map labels and from other aircraft.
            UIColor(red: 0.016, green: 0.027, blue: 0.043, alpha: 0.85).setStroke()
            for path in shapes {
                path.lineWidth = 2.2 * scale
                path.lineJoinStyle = .round
                path.stroke()
            }

            tint.setFill()
            for path in shapes { path.fill() }
        }
    }

    private static func components(_ color: UIColor) -> String {
        var red: CGFloat = 0
        var green: CGFloat = 0
        var blue: CGFloat = 0
        var alpha: CGFloat = 0
        color.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
        return String(format: "%.2f-%.2f-%.2f-%.2f", red, green, blue, alpha)
    }

    // MARK: Shapes

    private static func paths(for kind: Aircraft.Kind, spinningRotor: Bool) -> [UIBezierPath] {
        switch kind {
        case .helicopter:
            return helicopter(spinningRotor: spinningRotor)
        case .military:
            return military()
        case .privateJet:
            return jet()
        case .cargo:
            return airliner(fuselage: 4.4, span: 24, engines: true)
        case .airliner:
            return airliner(fuselage: 3.6, span: 22, engines: false)
        case .other:
            return airliner(fuselage: 3.2, span: 19, engines: false)
        }
    }

    private static func airliner(fuselage: CGFloat, span: CGFloat, engines: Bool) -> [UIBezierPath] {
        let half = fuselage / 2

        let body = UIBezierPath(
            roundedRect: CGRect(x: 13 - half, y: 2.2, width: fuselage, height: 21.6),
            cornerRadius: half
        )

        let leftWing = UIBezierPath()
        leftWing.move(to: CGPoint(x: 13 - half + 0.15, y: 8.8))
        leftWing.addLine(to: CGPoint(x: 13 - span / 2, y: 16.4))
        leftWing.addLine(to: CGPoint(x: 13 - span / 2 + 1.5, y: 18.2))
        leftWing.addLine(to: CGPoint(x: 13 - half + 0.15, y: 15.9))
        leftWing.close()

        let leftTail = UIBezierPath()
        leftTail.move(to: CGPoint(x: 13 - half, y: 20.2))
        leftTail.addLine(to: CGPoint(x: 13 - 4.8, y: 23.2))
        leftTail.addLine(to: CGPoint(x: 13 - 4.0, y: 24.3))
        leftTail.addLine(to: CGPoint(x: 13 - half, y: 22.6))
        leftTail.close()

        var shapes = [body, leftWing, mirrored(leftWing), leftTail, mirrored(leftTail)]

        if engines {
            for x in [6.5, 9.2] {
                shapes.append(UIBezierPath(
                    roundedRect: CGRect(x: x, y: 14.2, width: 1.6, height: 2.6),
                    cornerRadius: 0.8
                ))
                shapes.append(UIBezierPath(
                    roundedRect: CGRect(x: 26 - x - 1.6, y: 14.2, width: 1.6, height: 2.6),
                    cornerRadius: 0.8
                ))
            }
        }

        return shapes
    }

    private static func jet() -> [UIBezierPath] {
        let half: CGFloat = 1.6
        let body = UIBezierPath(
            roundedRect: CGRect(x: 13 - half, y: 3.0, width: 3.2, height: 20.2),
            cornerRadius: half
        )

        let leftWing = UIBezierPath()
        leftWing.move(to: CGPoint(x: 13 - half, y: 9.2))
        leftWing.addLine(to: CGPoint(x: 5.0, y: 17.2))
        leftWing.addLine(to: CGPoint(x: 5.8, y: 18.6))
        leftWing.addLine(to: CGPoint(x: 13 - half, y: 16.0))
        leftWing.close()

        let leftTail = UIBezierPath()
        leftTail.move(to: CGPoint(x: 13 - half, y: 20.8))
        leftTail.addLine(to: CGPoint(x: 8.8, y: 22.6))
        leftTail.addLine(to: CGPoint(x: 9.2, y: 23.6))
        leftTail.addLine(to: CGPoint(x: 13 - half, y: 22.8))
        leftTail.close()

        let tTail = UIBezierPath(
            roundedRect: CGRect(x: 9.4, y: 23.0, width: 7.2, height: 0.9),
            cornerRadius: 0.45
        )

        return [body, leftWing, mirrored(leftWing), leftTail, mirrored(leftTail), tTail]
    }

    private static func helicopter(spinningRotor: Bool) -> [UIBezierPath] {
        let body = UIBezierPath(
            roundedRect: CGRect(x: 10.3, y: 6.6, width: 5.4, height: 11.6),
            cornerRadius: 2.7
        )
        let boom = UIBezierPath(
            roundedRect: CGRect(x: 12.35, y: 15.0, width: 1.3, height: 8.6),
            cornerRadius: 0.65
        )
        let rotor = UIBezierPath(
            roundedRect: CGRect(x: 2.0, y: 9.2, width: rotorSpan, height: 1.15),
            cornerRadius: 0.575
        )
        let hub = UIBezierPath(ovalIn: CGRect(x: 11.5, y: 8.7, width: 3.0, height: 3.0))
        let tailRotor = UIBezierPath(
            roundedRect: CGRect(x: 10.4, y: 22.6, width: 5.2, height: 0.85),
            cornerRadius: 0.425
        )
        // The marker spins its own blades over this hub.
        if spinningRotor { return [body, boom, hub, tailRotor] }
        return [body, boom, rotor, hub, tailRotor]
    }

    private static func military() -> [UIBezierPath] {
        let path = UIBezierPath()
        path.move(to: CGPoint(x: 13, y: 2.2))
        path.addLine(to: CGPoint(x: 21.0, y: 18.9))
        path.addLine(to: CGPoint(x: 15.2, y: 17.0))
        path.addLine(to: CGPoint(x: 14.4, y: 23.5))
        path.addLine(to: CGPoint(x: 11.6, y: 23.5))
        path.addLine(to: CGPoint(x: 10.8, y: 17.0))
        path.addLine(to: CGPoint(x: 5.0, y: 18.9))
        path.close()
        return [path]
    }

    private static func mirrored(_ path: UIBezierPath) -> UIBezierPath {
        let copy = path.copy() as! UIBezierPath
        copy.apply(CGAffineTransform(translationX: 26, y: 0).scaledBy(x: -1, y: 1))
        return copy
    }
}
