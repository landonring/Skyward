import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

// MARK: - Palette
//
// Mirrors the desktop scope in frontend/css/style.css: near-black page, thin
// hairlines, one green accent, cyan for data, amber for caution.

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity
        )
    }
}

enum Theme {
    // Near-black, high-contrast palette tuned to read like a native aviation
    // instrument: neutral dark surfaces, bold white type, warm amber controls
    // and green kept for live status.
    static let bg = Color(hex: 0x050607)
    static let bgDeep = Color(hex: 0x020304)
    static let scopeTint = Color(hex: 0x061410)
    static let panel = Color(hex: 0x111316)
    static let panelHi = Color(hex: 0x1B1E23)
    static let line = Color(hex: 0x24282F)
    static let lineHi = Color(hex: 0x363C46)
    static let ink = Color(hex: 0xF5F7FA)
    static let muted = Color(hex: 0x9AA3AE)
    static let faint = Color(hex: 0x67717E)
    static let green = Color(hex: 0x3DDC97)
    static let cyan = Color(hex: 0x5CC8F0)
    static let amber = Color(hex: 0xF5B301)
    static let amberDeep = Color(hex: 0xD99A00)
    static let red = Color(hex: 0xFF6B6B)
    static let violet = Color(hex: 0xB49CF5)
}

extension Font {
    static func mono(_ size: CGFloat, _ weight: Font.Weight = .regular) -> Font {
        .system(size: size, weight: weight, design: .monospaced)
    }
}

// MARK: - Small building blocks

/// The tracked all-caps mono caption used for every label in the app.
struct MicroLabel: View {
    let text: String
    var color: Color = Theme.faint
    var size: CGFloat = 10

    var body: some View {
        Text(text.uppercased())
            .font(.mono(size, .semibold))
            .tracking(size * 0.13)
            .foregroundStyle(color)
            .lineLimit(1)
    }
}

struct Hairline: View {
    var color: Color = Theme.line

    var body: some View {
        Rectangle()
            .fill(color)
            .frame(height: 1)
    }
}

/// Bordered card used for every grouped block of content.
struct SkyPanel<Content: View>: View {
    var padding: CGFloat = 18
    var radius: CGFloat = 22
    private let content: Content

    init(padding: CGFloat = 18, radius: CGFloat = 22, @ViewBuilder content: () -> Content) {
        self.padding = padding
        self.radius = radius
        self.content = content()
    }

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .fill(
                        LinearGradient(
                            colors: [Color(hex: 0x16191E), Theme.panel],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )
            )
            .overlay(
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(Theme.line.opacity(0.9), lineWidth: 1)
            )
    }
}

struct Pill: View {
    let text: String
    var tint: Color = Theme.green
    var filled: Bool = false

    var body: some View {
        Text(text.uppercased())
            .font(.mono(9.5, .bold))
            .tracking(0.9)
            .foregroundStyle(filled ? Theme.bgDeep : tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(
                Capsule().fill(filled ? tint : tint.opacity(0.14))
            )
            .overlay(
                Capsule().strokeBorder(filled ? .clear : tint.opacity(0.35), lineWidth: 1)
            )
    }
}

struct StatTile: View {
    let label: String
    let value: String
    var unit: String? = nil
    var tint: Color = Theme.ink

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            MicroLabel(text: label)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(value)
                    .font(.system(size: 21, weight: .bold, design: .rounded))
                    .foregroundStyle(tint)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                if let unit {
                    Text(unit)
                        .font(.mono(9.5, .semibold))
                        .foregroundStyle(Theme.faint)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 13)
        .background(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .fill(Theme.panelHi.opacity(0.62))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }
}

/// Green dot that pulses — used for anything that is genuinely live.
struct LiveDot: View {
    var color: Color = Theme.green
    var size: CGFloat = 7
    @State private var on = false

    var body: some View {
        Circle()
            .fill(color)
            .frame(width: size, height: size)
            .shadow(color: color.opacity(on ? 0.75 : 0.2), radius: on ? 5 : 2)
            .opacity(on ? 1 : 0.55)
            .animation(.easeInOut(duration: 1.1).repeatForever(autoreverses: true), value: on)
            .onAppear { on = true }
    }
}

struct PressableStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .opacity(configuration.isPressed ? 0.65 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

// MARK: - Formatting

enum Fmt {
    static func distance(_ meters: Double?, units: DistanceUnit) -> String {
        guard let meters, meters.isFinite else { return "—" }
        switch units {
        case .nauticalMiles:
            let nm = meters / 1852
            return nm < 10 ? String(format: "%.1f", nm) : String(format: "%.0f", nm)
        case .kilometers:
            let km = meters / 1000
            return km < 10 ? String(format: "%.1f", km) : String(format: "%.0f", km)
        }
    }

    static func distanceUnit(_ units: DistanceUnit) -> String {
        units == .nauticalMiles ? "NM" : "KM"
    }

    static func altitude(_ feet: Int?, onGround: Bool) -> String {
        if onGround { return "GND" }
        guard let feet else { return "—" }
        return feet.formatted()
    }

    static func int(_ value: Int?) -> String {
        value?.formatted() ?? "—"
    }

    static func signed(_ value: Int?) -> String {
        guard let value else { return "—" }
        let sign = value > 0 ? "+" : ""
        return sign + value.formatted()
    }

    static func age(_ date: Date?) -> String {
        guard let date else { return "—" }
        let seconds = Int(Date().timeIntervalSince(date))
        if seconds < 2 { return "now" }
        if seconds < 60 { return "\(seconds)s" }
        return "\(seconds / 60)m"
    }

    static func heading(_ degrees: Double?) -> String {
        guard let degrees else { return "—" }
        return String(format: "%03.0f°", degrees.truncatingRemainder(dividingBy: 360))
    }

    static func track(_ degrees: Double?) -> Double {
        degrees ?? 0
    }
}

enum DistanceUnit: String, CaseIterable, Identifiable {
    case nauticalMiles
    case kilometers

    var id: String { rawValue }
    var label: String { self == .nauticalMiles ? "NM" : "KM" }
}

// MARK: - Traffic colors

extension Aircraft.Kind {
    /// Traffic color used by map glyphs, AR targets and filter chips.
    var tint: Color {
        switch self {
        case .airliner: return Theme.cyan
        case .cargo: return Theme.violet
        case .privateJet: return Theme.ink
        case .helicopter: return Theme.amber
        case .military: return Theme.red
        case .other: return Theme.faint
        }
    }

    /// Private jets sit quieter in text-heavy cards.
    var quietTint: Color {
        self == .privateJet ? Theme.muted : tint
    }

#if canImport(UIKit)
    var uiTint: UIColor { UIColor(tint) }

    /// The map dims private jets slightly so airline traffic leads.
    var mapTint: UIColor {
        self == .privateJet ? UIColor(Theme.ink).withAlphaComponent(0.8) : uiTint
    }
#endif
}

// MARK: - Aviation display components

/// One big tile per character of an airport code, like an airport sign board.
struct ICAOTitleTiles: View {
    let text: String
    var tileSize: CGFloat = 46
    var fontSize: CGFloat = 30
    var tint: Color = Theme.ink

    var body: some View {
        HStack(spacing: 6) {
            ForEach(Array(text.uppercased().enumerated()), id: \.offset) { _, character in
                Text(String(character))
                    .font(.system(size: fontSize, weight: .heavy))
                    .foregroundStyle(tint)
                    .frame(width: tileSize, height: tileSize * 1.06)
                    .background(
                        RoundedRectangle(cornerRadius: tileSize * 0.22, style: .continuous)
                            .fill(
                                LinearGradient(
                                    colors: [Color(hex: 0x23272D), Color(hex: 0x16191D)],
                                    startPoint: .top,
                                    endPoint: .bottom
                                )
                            )
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: tileSize * 0.22, style: .continuous)
                            .strokeBorder(Theme.lineHi.opacity(0.7), lineWidth: 1)
                    )
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text.uppercased())
    }
}

/// A compact, stylised airport control tower drawn with vector shapes.
struct TowerMark: View {
    var height: CGFloat = 96
    var tint: Color = Theme.ink

    var body: some View {
        let bodyWidth = height * 0.34
        VStack(spacing: 0) {
            Rectangle()
                .fill(Theme.faint.opacity(0.85))
                .frame(width: 2, height: height * 0.10)

            RoundedRectangle(cornerRadius: 3, style: .continuous)
                .fill(tint.opacity(0.92))
                .frame(width: bodyWidth * 0.76, height: height * 0.075)
                .padding(.bottom, 1)

            RoundedRectangle(cornerRadius: 4, style: .continuous)
                .fill(Color(hex: 0x2A2F37))
                .frame(width: bodyWidth, height: height * 0.20)
                .overlay(
                    HStack(spacing: 2.5) {
                        ForEach(0..<3, id: \.self) { _ in
                            RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                                .fill(Color(hex: 0xEEF3F9).opacity(0.9))
                                .frame(height: height * 0.105)
                        }
                    }
                    .padding(.horizontal, 4)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                        .strokeBorder(Theme.line, lineWidth: 1)
                )

            TowerShaftShape()
                .fill(
                    LinearGradient(
                        colors: [Color(hex: 0x30353E), Color(hex: 0x191C21)],
                        startPoint: .leading,
                        endPoint: .trailing
                    )
                )
                .frame(width: bodyWidth * 0.72, height: height * 0.55)

            RoundedRectangle(cornerRadius: 3, style: .continuous)
                .fill(Color(hex: 0x22262C))
                .frame(width: bodyWidth * 1.15, height: height * 0.06)
                .overlay(
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .strokeBorder(Theme.line, lineWidth: 1)
                )
        }
        .frame(width: bodyWidth * 1.3, height: height, alignment: .bottom)
        .accessibilityHidden(true)
    }
}

private struct TowerShaftShape: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let inset = rect.width * 0.16
        path.move(to: CGPoint(x: rect.minX + inset, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX - inset, y: rect.minY))
        path.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
        path.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
        path.closeSubpath()
        return path
    }
}

/// Wind compass: dashed ring, cardinal marks, a marker at the wind source and
/// the speed in the middle.
struct WindCompassDial: View {
    var direction: Int?
    var speed: Int?
    var size: CGFloat = 78

    var body: some View {
        ZStack {
            Circle()
                .fill(Theme.bgDeep.opacity(0.55))
            Circle()
                .strokeBorder(Theme.lineHi, style: StrokeStyle(lineWidth: 1, dash: [1.5, 3.5]))

            Text("N").font(.mono(size * 0.105, .bold)).foregroundStyle(Theme.muted)
                .offset(y: -size * 0.32)
            Text("E").font(.mono(size * 0.09, .semibold)).foregroundStyle(Theme.faint)
                .offset(x: size * 0.32)
            Text("S").font(.mono(size * 0.09, .semibold)).foregroundStyle(Theme.faint)
                .offset(y: size * 0.32)
            Text("W").font(.mono(size * 0.09, .semibold)).foregroundStyle(Theme.faint)
                .offset(x: -size * 0.32)

            if let direction {
                Image(systemName: "location.north.fill")
                    .font(.system(size: size * 0.17, weight: .bold))
                    .foregroundStyle(Theme.amber)
                    .rotationEffect(.degrees(Double(direction)))
                    .offset(y: -size * 0.23)
            }

            VStack(spacing: 0) {
                Text(speed.map(String.init) ?? "—")
                    .font(.system(size: size * 0.30, weight: .bold, design: .rounded))
                    .foregroundStyle(Theme.ink)
                Text("kt")
                    .font(.mono(size * 0.11, .semibold))
                    .foregroundStyle(Theme.faint)
            }
        }
        .frame(width: size, height: size)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(speed.map { "Wind \($0) knots" } ?? "Wind calm")
    }
}

/// Small high-contrast card used in the weather grid.
struct InfoCard<Content: View>: View {
    let title: String
    var icon: String? = nil
    private let content: Content

    init(title: String, icon: String? = nil, @ViewBuilder content: () -> Content) {
        self.title = title
        self.icon = icon
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                if let icon {
                    Image(systemName: icon)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(Theme.muted)
                }
                Text(title.uppercased())
                    .font(.mono(9, .bold))
                    .tracking(1.0)
                    .foregroundStyle(Theme.muted)
                Spacer(minLength: 0)
            }
            content
            Spacer(minLength: 0)
        }
        .padding(14)
        .frame(maxWidth: .infinity, minHeight: 128, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Theme.panelHi.opacity(0.55))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }
}
