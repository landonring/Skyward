import SwiftUI

// MARK: - Camera unavailable

/// The designed dead end for a phone without a camera, a denied permission or
/// a stopped session. Still part of the scope, not an alert.
struct ARUnavailableView: View {
    let reason: ARUnavailableReason
    let primaryTitle: String?
    var onPrimary: (() -> Void)?
    let onClose: () -> Void

    private var title: String {
        switch reason {
        case .unsupported: return "AR needs an iPhone camera"
        case .denied: return "Camera access is off"
        case .location: return "AR needs your location"
        case .failed: return "The AR session stopped"
        }
    }

    private var message: String {
        switch reason {
        case .unsupported:
            #if targetEnvironment(simulator)
            return "The iOS Simulator has no camera or motion tracking. Open Skyward on your iPhone to line live traffic up with the sky."
            #else
            return "World tracking needs a camera and motion sensors. The radar still shows every contact."
            #endif
        case .denied:
            return "Skyward uses the camera to show the sky behind the traffic. Turn on Camera for Skyward in Settings, then come back."
        case .location:
            return "The sky is aligned to true north from where you are. Turn on Location for Skyward in Settings, then come back to see traffic over the horizon."
        case .failed(let detail):
            return detail.isEmpty
                ? "The camera could not start. Close this screen and try again."
                : detail
        }
    }

    var body: some View {
        ZStack {
            field
            VStack(spacing: 0) {
                header
                Spacer(minLength: 18)
                illustration
                    .padding(.bottom, 26)
                Text(title)
                    .font(.system(size: 24, weight: .bold))
                    .foregroundStyle(Theme.ink)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                Text(message)
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.muted)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 10)
                    .padding(.horizontal, 8)
                Spacer(minLength: 24)
                if let primaryTitle, let onPrimary {
                    Button(action: onPrimary) {
                        Text(primaryTitle)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.bgDeep)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 15)
                            .background(
                                RoundedRectangle(cornerRadius: 14, style: .continuous)
                                    .fill(Theme.green)
                            )
                    }
                    .buttonStyle(PressableStyle())
                }
                Button(action: onClose) {
                    Text("Back to the radar")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 13)
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(PressableStyle())

                Text("SKYWARD AR · CAMERA + COMPASS")
                    .font(.mono(6.5, .semibold))
                    .tracking(1.2)
                    .foregroundStyle(Theme.faint)
                    .padding(.top, 4)
            }
            .padding(.horizontal, 24)
            .padding(.top, 6)
            .padding(.bottom, 10)
        }
        .background(Theme.bg)
    }

    private var header: some View {
        HStack(spacing: 10) {
            ARCloseButton(action: onClose)

            Text("AR SCOPE")
                .font(.mono(10, .bold))
                .tracking(1.8)
                .foregroundStyle(Theme.ink)

            Spacer(minLength: 0)

            Pill(text: "Offline", tint: Theme.amber)
        }
    }

    private var field: some View {
        ZStack {
            Theme.bg

            RadialGradient(
                colors: [Theme.green.opacity(0.12), .clear],
                center: .top,
                startRadius: 10,
                endRadius: 420
            )

            Canvas { context, size in
                var grid = Path()
                let step: CGFloat = 36
                var x: CGFloat = 0
                while x < size.width {
                    grid.move(to: CGPoint(x: x, y: 0))
                    grid.addLine(to: CGPoint(x: x, y: size.height))
                    x += step
                }
                var y: CGFloat = 0
                while y < size.height {
                    grid.move(to: CGPoint(x: 0, y: y))
                    grid.addLine(to: CGPoint(x: size.width, y: y))
                    y += step
                }
                context.stroke(grid, with: .color(Theme.line.opacity(0.18)), lineWidth: 0.5)
            }

            LinearGradient(
                colors: [.clear, Theme.bgDeep.opacity(0.85)],
                startPoint: .top,
                endPoint: .bottom
            )
        }
        .ignoresSafeArea()
    }

    private var illustration: some View {
        ZStack {
            Circle()
                .strokeBorder(Theme.green.opacity(0.10), lineWidth: 1)
                .frame(width: 168, height: 168)
            Circle()
                .strokeBorder(Theme.green.opacity(0.20), lineWidth: 1)
                .frame(width: 116, height: 116)

            ForEach(0..<24, id: \.self) { index in
                Capsule()
                    .fill(index % 3 == 0 ? Theme.green.opacity(0.4) : Theme.lineHi)
                    .frame(width: index % 3 == 0 ? 1.4 : 1, height: index % 3 == 0 ? 7 : 4)
                    .offset(y: -82)
                    .rotationEffect(.degrees(Double(index) * 15))
            }

            Rectangle()
                .fill(Theme.green.opacity(0.28))
                .frame(width: 210, height: 1)

            Image(systemName: "airplane")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(Theme.cyan)
                .rotationEffect(.degrees(-24))
                .offset(x: 34, y: -26)

            VStack(spacing: 4) {
                Image(systemName: "viewfinder")
                    .font(.system(size: 30, weight: .light))
                    .foregroundStyle(Theme.green)
                Text("POINT AT THE SKY")
                    .font(.mono(6, .bold))
                    .tracking(1)
                    .foregroundStyle(Theme.green.opacity(0.7))
            }
            .shadow(color: Theme.green.opacity(0.45), radius: 12)
        }
        .frame(width: 220, height: 180)
    }
}
