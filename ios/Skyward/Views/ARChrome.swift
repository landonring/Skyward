import SwiftUI

/// One close control for every AR surface: large enough to hit while the phone
/// is moving, and identical in the live scope and the unavailable screen.
struct ARCloseButton: View {
    var size: CGFloat = 44
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .font(.system(size: 13, weight: .bold))
                .foregroundStyle(Theme.ink)
                .frame(width: size, height: size)
                .background(Circle().fill(Theme.panel.opacity(0.95)))
                .overlay(Circle().strokeBorder(Theme.line, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .accessibilityLabel("Close AR")
    }
}

extension View {
    /// The bordered dark panel used by the AR cards.
    func arPanel(
        cornerRadius: CGFloat = 14,
        fill: Color = Theme.panel.opacity(0.92)
    ) -> some View {
        background(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .fill(fill)
        )
        .overlay(
            RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }
}
