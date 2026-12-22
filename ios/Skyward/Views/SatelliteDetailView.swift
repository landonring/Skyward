import SwiftUI

/// The card that opens when a spacecraft marker is tapped: what it is, where it
/// is, and the orbit numbers the SGP4 propagation produced.
struct SatelliteDetailView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let satellite: Satellite

    /// Always render the freshest propagation for this NORAD number.
    private var live: Satellite {
        model.satellites.satellite(norad: satellite.norad) ?? satellite
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                header
                metrics
                orbitPanel
                footer
            }
            .padding(16)
        }
        .background(Theme.bg)
        .overlay(alignment: .topTrailing) {
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Theme.muted)
                    .frame(width: 28, height: 28)
                    .background(Circle().fill(Theme.panelHi))
            }
            .buttonStyle(PressableStyle())
            .padding(14)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Pill(text: live.group.label, tint: kindColor)
                Pill(text: live.orbit, tint: Theme.muted)
                Spacer(minLength: 0)
                HStack(spacing: 5) {
                    Image(systemName: "antenna.radiowaves.left.and.right")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Theme.violet)
                    LiveDot(color: Theme.violet, size: 6)
                    Text("ON DEVICE")
                        .font(.mono(8.5, .bold))
                        .tracking(1)
                        .foregroundStyle(Theme.violet)
                }
            }

            Text(live.name)
                .font(.mono(21, .bold))
                .foregroundStyle(Theme.ink)
                .lineLimit(2)
                .minimumScaleFactor(0.65)

            HStack(spacing: 8) {
                Text(live.kind.uppercased())
                    .font(.mono(10, .semibold))
                    .foregroundStyle(kindColor)
                Text("NORAD \(live.norad)")
                    .font(.mono(10))
                    .foregroundStyle(Theme.faint)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Theme.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    private var metrics: some View {
        LazyVGrid(
            columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
            spacing: 10
        ) {
            StatTile(label: "Altitude", value: String(format: "%.0f", live.altitudeKM), unit: "KM", tint: Theme.green)
            StatTile(label: "Velocity", value: String(format: "%.2f", live.velocityKPH / 1000), unit: "K KM/H", tint: Theme.cyan)
            StatTile(label: "Period", value: live.periodText, unit: nil)
            StatTile(label: "Inclination", value: String(format: "%.1f°", live.inclinationDegrees), unit: nil)
            StatTile(label: "Latitude", value: String(format: "%.2f°", live.latitude), unit: nil, tint: Theme.muted)
            StatTile(label: "Longitude", value: String(format: "%.2f°", live.longitude), unit: nil, tint: Theme.muted)
        }
    }

    private var orbitPanel: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 10) {
                MicroLabel(text: "propagation")
                Text(explanation)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var explanation: String {
        switch live.group {
        case .stations:
            return "Crewed outpost from CelesTrak's stations catalogue. The marker is live: the TLE is propagated with SGP4 on this phone every ten seconds."
        case .navigation:
            return "A navigation satellite in a half-day orbit. Deep-space SGP4 handles the resonance — the same elements the constellation broadcasts."
        case .bright:
            return "From CelesTrak's visual pass catalogue, the objects bright enough to spot by eye. Rocket bodies and debris are filtered out."
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Orbital elements: CelesTrak (public). Positions: SGP4 (WGS-72) propagated on device. Sub-point is geocentric — indicative, not for navigation.")
                .font(.system(size: 10.5))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)

            if let updated = model.satellites.updatedAt {
                Text("Elements cached \(Fmt.age(updated)) ago · 3 h cache")
                    .font(.mono(9.5))
                    .foregroundStyle(Theme.faint)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 4)
    }

    private var kindColor: Color {
        switch live.kind {
        case "Space station": return Theme.green
        case "Navigation": return Theme.cyan
        case "Weather": return Theme.amber
        case "Science", "Starlink", "OneWeb": return Theme.violet
        default: return Theme.muted
        }
    }
}
