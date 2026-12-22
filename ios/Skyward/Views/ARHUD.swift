import SwiftUI

// MARK: - Frame model

/// One aircraft already projected onto the camera view.
struct ARScreenTarget: Identifiable, Equatable {
    let id: String
    let aircraft: Aircraft
    let point: CGPoint
    let bearing: Double
    let distance: Double
    var isSelected = false
}

/// A projected target plus the label box that survived deconfliction. A nil
/// label rect still draws the target, just not its label.
struct ARMarker: Identifiable, Equatable {
    let target: ARScreenTarget
    let labelRect: CGRect?
    let labelAbove: Bool

    var id: String { target.id }
    var aircraft: Aircraft { target.aircraft }
}

struct ARHUDLine: Equatable {
    let elevation: Double
    let points: [CGPoint]
    let labelPoint: CGPoint?
}

struct ARNearest: Equatable {
    let aircraft: Aircraft
    let bearing: Double
    let distance: Double
}

/// One rendered camera frame: markers, the horizon, the pitch ladder and the
/// numbers under the scope.
struct ARHUDFrame: Equatable {
    var markers: [ARMarker] = []
    var horizon: [CGPoint] = []
    var pitchLines: [ARHUDLine] = []
    var heading: Double?
    var nearest: ARNearest?
    var inView = 0
    var total = 0
    var isTracking = false
    var updatedAge = -1
}

/// Published at camera rate, kept apart from the session's status so only the
/// overlay redraws while the camera is moving.
final class ARHUDStore: ObservableObject {
    @Published var frame = ARHUDFrame()
}

// MARK: - Label placement

enum ARHUDLayout {
    static let labelSize = CGSize(width: 132, height: 40)
    static let maxLabels = 18
    static let maxTargets = 30

    /// Places each label above or below its target, skipping labels that would
    /// collide with one already placed, the reticle, or the chrome.
    static func markers(
        from targets: [ARScreenTarget],
        size: CGSize,
        safeTop: CGFloat,
        safeBottom: CGFloat,
        selectedHex: String?
    ) -> [ARMarker] {
        guard size.width > 40, size.height > 120 else { return [] }

        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        let onScreen = targets.filter {
            $0.point.x.isFinite && $0.point.y.isFinite
                && $0.point.x > -36 && $0.point.x < size.width + 36
                && $0.point.y > -36 && $0.point.y < size.height + 36
        }

        let ordered = onScreen.sorted { first, second in
            if first.id == selectedHex { return true }
            if second.id == selectedHex { return false }
            let firstDistance = hypot(first.point.x - center.x, first.point.y - center.y)
            let secondDistance = hypot(second.point.x - center.x, second.point.y - center.y)
            if abs(firstDistance - secondDistance) < 1 {
                return first.distance < second.distance
            }
            return firstDistance < secondDistance
        }

        let top = max(safeTop + 60, 118)
        let bottom = min(size.height - safeBottom - 158, size.height - 150)
        let zone = CGRect(
            x: 8,
            y: top,
            width: max(0, size.width - 16),
            height: max(0, bottom - top)
        )

        var occupied: [CGRect] = [
            CGRect(x: center.x - 36, y: center.y - 36, width: 72, height: 72),
        ]
        var markers: [ARMarker] = []
        var labels = 0

        for target in ordered.prefix(maxTargets) {
            let selected = target.id == selectedHex
            var label: CGRect?
            var above = true

            if selected || labels < maxLabels {
                for candidate in candidates(for: target, in: zone) where zone.contains(candidate.rect) {
                    let padded = candidate.rect.insetBy(dx: -4, dy: -4)
                    guard !occupied.contains(where: { $0.intersects(padded) }) else { continue }
                    label = candidate.rect
                    above = candidate.above
                    occupied.append(padded)
                    labels += 1
                    break
                }
            }

            var item = target
            item.isSelected = selected
            markers.append(ARMarker(target: item, labelRect: label, labelAbove: above))
        }

        // Draw far contacts first so the nearest label and target sit on top.
        return markers.sorted { $0.target.distance > $1.target.distance }
    }

    private static func candidates(
        for target: ARScreenTarget,
        in zone: CGRect
    ) -> [(rect: CGRect, above: Bool)] {
        let gap: CGFloat = 17
        let height = labelSize.height
        var x = target.point.x - labelSize.width / 2
        x = min(max(x, zone.minX), max(zone.minX, zone.maxX - labelSize.width))

        func rect(y: CGFloat) -> CGRect {
            CGRect(x: x, y: y, width: labelSize.width, height: height)
        }

        return [
            (rect(y: target.point.y - gap - height), true),
            (rect(y: target.point.y + gap), false),
            (rect(y: target.point.y - gap - height * 2 - 8), true),
            (rect(y: target.point.y + gap + height + 8), false),
        ]
    }
}

// MARK: - Overlay

/// Everything drawn over the camera: horizon and pitch ladder, then targets,
/// then their labels. Deliberately free of ARKit so it can be rendered on its
/// own for layout checks.
struct ARHUDView: View {
    let frame: ARHUDFrame
    let units: DistanceUnit

    var body: some View {
        Canvas { context, size in
            drawHorizon(in: &context, size: size)
            drawPitchLadder(in: &context)
            for marker in frame.markers {
                drawTarget(marker, in: &context)
            }
            for marker in frame.markers {
                drawLabel(marker, in: &context)
            }
            drawReticle(in: &context, size: size)
        }
    }

    // MARK: Horizon

    private func drawHorizon(in context: inout GraphicsContext, size: CGSize) {
        guard frame.horizon.count > 1 else { return }

        var path = Path()
        path.move(to: frame.horizon[0])
        for point in frame.horizon.dropFirst() {
            path.addLine(to: point)
        }

        // Dark underlay first: the camera can be a bright, blown-out sky.
        context.stroke(
            path,
            with: .color(Theme.bgDeep.opacity(0.42)),
            style: StrokeStyle(lineWidth: 4)
        )
        context.stroke(
            path,
            with: .color(Theme.green.opacity(0.11)),
            style: StrokeStyle(lineWidth: 6)
        )
        context.stroke(
            path,
            with: .color(Theme.green.opacity(0.45)),
            style: StrokeStyle(lineWidth: 1.1)
        )

        // A short gap at the centre reads as a HUD horizon, not a stray line.
        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        let horizonY = frame.horizon.min { abs($0.x - center.x) < abs($1.x - center.x) }?.y
        if let horizonY, abs(horizonY - center.y) < 8 {
            context.stroke(
                Path { path in
                    path.move(to: CGPoint(x: center.x - 26, y: horizonY))
                    path.addLine(to: CGPoint(x: center.x + 26, y: horizonY))
                },
                with: .color(Theme.bgDeep.opacity(0.85)),
                style: StrokeStyle(lineWidth: 3)
            )
        }
    }

    private func drawPitchLadder(in context: inout GraphicsContext) {
        for line in frame.pitchLines where line.points.count > 1 {
            var path = Path()
            path.move(to: line.points[0])
            for point in line.points.dropFirst() {
                path.addLine(to: point)
            }
            let positive = line.elevation > 0
            context.stroke(
                path,
                with: .color(Theme.bgDeep.opacity(0.24)),
                style: StrokeStyle(lineWidth: 2.4)
            )
            context.stroke(
                path,
                with: .color(Theme.green.opacity(positive ? 0.24 : 0.16)),
                style: StrokeStyle(lineWidth: 1, dash: [3, 6])
            )

            if let label = line.labelPoint {
                let text = positive
                    ? "+\(Int(line.elevation))"
                    : "\(Int(line.elevation))"
                context.draw(
                    Text(text)
                        .font(.mono(7, .semibold))
                        .foregroundColor(Theme.green.opacity(0.34)),
                    at: label,
                    anchor: .trailing
                )
            }
        }
    }

    // MARK: Reticle

    private func drawReticle(in context: inout GraphicsContext, size: CGSize) {
        let center = CGPoint(x: size.width / 2, y: size.height / 2)
        let radius: CGFloat = 15
        let arm: CGFloat = 6
        let color = Theme.green.opacity(frame.isTracking ? 0.5 : 0.28)
        let bracket = brackets(at: center, radius: radius, arm: arm)
        context.stroke(bracket, with: .color(Theme.bgDeep.opacity(0.55)), lineWidth: 2.8)
        context.stroke(bracket, with: .color(color), lineWidth: 1.1)

        context.fill(
            Path(ellipseIn: CGRect(x: center.x - 1.3, y: center.y - 1.3, width: 2.6, height: 2.6)),
            with: .color(color)
        )

        // A quiet tick either side of the reticle marks the horizon direction.
        context.stroke(
            Path { path in
                path.move(to: CGPoint(x: center.x - radius - 9, y: center.y))
                path.addLine(to: CGPoint(x: center.x - radius - 3, y: center.y))
                path.move(to: CGPoint(x: center.x + radius + 3, y: center.y))
                path.addLine(to: CGPoint(x: center.x + radius + 9, y: center.y))
            },
            with: .color(color.opacity(0.7)),
            lineWidth: 1
        )
    }

    // MARK: Targets

    private func drawTarget(_ marker: ARMarker, in context: inout GraphicsContext) {
        let target = marker.target
        let point = target.point
        let color = target.aircraft.kind.tint
        let selected = target.isSelected

        // A soft dark disc lets the target read against a white sky.
        context.fill(
            Path(ellipseIn: CGRect(x: point.x - 10, y: point.y - 10, width: 20, height: 20)),
            with: .color(Theme.bgDeep.opacity(0.34))
        )

        if target.aircraft.onGround {
            let rect = CGRect(x: point.x - 4, y: point.y - 4, width: 8, height: 8)
            context.stroke(
                Path { path in path.addRect(rect) },
                with: .color(color.opacity(0.9)),
                lineWidth: selected ? 1.6 : 1
            )
        } else {
            let radius: CGFloat = 6.5
            context.stroke(
                Path(ellipseIn: CGRect(
                    x: point.x - radius,
                    y: point.y - radius,
                    width: radius * 2,
                    height: radius * 2
                )),
                with: .color(color.opacity(0.9)),
                lineWidth: selected ? 1.8 : 1.1
            )
        }

        context.fill(
            Path(ellipseIn: CGRect(x: point.x - 1.6, y: point.y - 1.6, width: 3.2, height: 3.2)),
            with: .color(color)
        )

        // Four ticks around the target.
        let inner: CGFloat = 9
        let outer: CGFloat = 12.5
        var ticks = Path()
        for (dx, dy) in [(0.0, -1.0), (0.0, 1.0), (-1.0, 0.0), (1.0, 0.0)] {
            ticks.move(to: CGPoint(x: point.x + dx * inner, y: point.y + dy * inner))
            ticks.addLine(to: CGPoint(x: point.x + dx * outer, y: point.y + dy * outer))
        }
        context.stroke(ticks, with: .color(Theme.bgDeep.opacity(0.55)), lineWidth: 2.4)
        context.stroke(ticks, with: .color(color.opacity(0.9)), lineWidth: 1)

        if selected {
            let corners = brackets(at: point, radius: 15, arm: 5)
            context.stroke(corners, with: .color(Theme.bgDeep.opacity(0.6)), lineWidth: 3)
            context.stroke(corners, with: .color(Theme.green), lineWidth: 1.3)
        }
    }

    private func brackets(at center: CGPoint, radius: CGFloat, arm: CGFloat) -> Path {
        var path = Path()
        let corners: [(CGPoint, CGFloat, CGFloat)] = [
            (CGPoint(x: center.x - radius, y: center.y - radius), 1, 1),
            (CGPoint(x: center.x + radius, y: center.y - radius), -1, 1),
            (CGPoint(x: center.x - radius, y: center.y + radius), 1, -1),
            (CGPoint(x: center.x + radius, y: center.y + radius), -1, -1),
        ]
        for (corner, dx, dy) in corners {
            path.move(to: corner)
            path.addLine(to: CGPoint(x: corner.x + arm * dx, y: corner.y))
            path.move(to: corner)
            path.addLine(to: CGPoint(x: corner.x, y: corner.y + arm * dy))
        }
        return path
    }

    // MARK: Labels

    private func drawLabel(_ marker: ARMarker, in context: inout GraphicsContext) {
        guard let rect = marker.labelRect else { return }

        let target = marker.target
        let aircraft = target.aircraft
        let color = aircraft.kind.tint
        let selected = target.isSelected

        let anchorY = marker.labelAbove ? rect.maxY : rect.minY
        let startY = target.point.y + (marker.labelAbove ? -10 : 10)
        let leader = Path { path in
            path.move(to: CGPoint(x: target.point.x, y: startY))
            path.addLine(to: CGPoint(x: rect.midX, y: anchorY))
        }
        context.stroke(leader, with: .color(color.opacity(0.45)), lineWidth: 1)

        let panel = Path(roundedRect: rect, cornerRadius: 7)
        context.fill(
            panel,
            with: .color((selected ? Theme.panel : Theme.bgDeep).opacity(0.93))
        )
        context.stroke(
            panel,
            with: .color(selected ? Theme.green : color.opacity(0.55)),
            lineWidth: selected ? 1.4 : 1
        )
        context.fill(
            Path(roundedRect: CGRect(
                x: rect.minX + 1,
                y: rect.minY + 1,
                width: 2,
                height: rect.height - 2
            ), cornerRadius: 1),
            with: .color(color)
        )

        let callsign = aircraft.label
        context.draw(
            Text(callsign)
                .font(.mono(11, .bold))
                .foregroundColor(Theme.ink),
            at: CGPoint(x: rect.minX + 8, y: rect.minY + 5),
            anchor: .topLeading
        )

        let altitude = aircraft.onGround
            ? "GND"
            : (aircraft.altitude.map { "\($0.formatted()) FT" } ?? "—")
        let type = aircraft.typeCode.map { $0.uppercased() } ?? "—"
        context.draw(
            Text("\(type) · \(altitude)")
                .font(.mono(8.5, .medium))
                .foregroundColor(Theme.muted),
            at: CGPoint(x: rect.minX + 8, y: rect.minY + 22),
            anchor: .topLeading
        )

        let distance = "\(Fmt.distance(target.distance, units: units)) \(Fmt.distanceUnit(units))"
        context.draw(
            Text(distance)
                .font(.mono(8.5, .semibold))
                .foregroundColor(color.opacity(0.95)),
            at: CGPoint(x: rect.maxX - 7, y: rect.minY + 5),
            anchor: .topTrailing
        )

        context.draw(
            Text("\(Int(target.bearing.rounded()) % 360)°")
                .font(.mono(7.5, .medium))
                .foregroundColor(Theme.faint),
            at: CGPoint(x: rect.maxX - 7, y: rect.minY + 22),
            anchor: .topTrailing
        )
    }
}
