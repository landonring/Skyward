import SwiftUI
import UIKit

struct AircraftSheetView: View {
    @Environment(\.dismiss) private var dismiss
    let aircraft: Aircraft

    var body: some View {
        NavigationStack {
            AircraftDetailView(aircraft: aircraft)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("Done") { dismiss() }
                            .font(.system(size: 15, weight: .semibold))
                    }
                }
        }
    }
}

struct AircraftDetailView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    let aircraft: Aircraft

    @State private var photo: AircraftPhoto?
    @State private var photoImage: UIImage?
    @State private var photoLoading = true

    /// Always show the freshest position we have for this hex.
    private var live: Aircraft {
        model.aircraft.first { $0.hex == aircraft.hex } ?? aircraft
    }

    private var isFollowing: Bool {
        model.followHex == live.hex
    }

    private var distance: Double {
        live.distance(to: model.referencePoint)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                header
                photoPanel
                metrics
                actions
                ACARSSection(hex: live.hex)
                telemetryNote
            }
            .padding(16)
        }
        .background(Theme.bg)
        .task(id: live.hex) { await loadPhoto() }
        .navigationTitle(live.label)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bg, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 10) {
                headerText
            }

            // The same silhouette the scope draws, large enough to read. A
            // helicopter's blades turn here too, over the hub the body draws.
            ZStack {
                Image(uiImage: AircraftGlyph.image(
                    for: live.kind,
                    tint: UIColor(kindColor),
                    size: 54,
                    spinningRotor: live.kind == .helicopter
                ))
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .frame(width: 54, height: 54)

                if live.kind == .helicopter {
                    SpinningRotor(tint: kindColor, size: 54)
                }
            }
            .frame(width: 54, height: 54)
            .rotationEffect(.degrees(live.track ?? 0))
            .shadow(color: kindColor.opacity(0.35), radius: 10)
            .accessibilityHidden(true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [Color(hex: 0x181B20), Theme.panel],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
        )
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    // MARK: Photo

    /// A real photograph of the airframe from Planespotters, else a representative
    /// photo of the type from Commons. Both carry the credit line below it.
    @ViewBuilder
    private var photoPanel: some View {
        if let photoImage {
            VStack(alignment: .leading, spacing: 0) {
                Image(uiImage: photoImage)
                    .resizable()
                    .scaledToFill()
                    .frame(maxWidth: .infinity)
                    .frame(height: 190)
                    .clipped()
                    .overlay(alignment: .topLeading) {
                        if photo?.kind == .type {
                            Pill(text: "type photo", tint: Theme.amber)
                                .padding(10)
                        }
                    }

                HStack(spacing: 6) {
                    Image(systemName: "camera")
                        .font(.system(size: 9, weight: .semibold))
                    if let photographer = photo?.photographer {
                        Text(photographer)
                            .lineLimit(1)
                    }
                    Text(photo?.source ?? "")
                    Spacer(minLength: 0)
                    if let license = photo?.license, !license.isEmpty {
                        Text(license)
                            .lineLimit(1)
                    }
                    if let link = photo?.link {
                        Link(destination: link) {
                            Image(systemName: "arrow.up.right.square")
                                .font(.system(size: 10, weight: .semibold))
                        }
                        .foregroundStyle(Theme.cyan)
                    }
                }
                .font(.system(size: 9.5))
                .foregroundStyle(Theme.faint)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(Theme.panelHi)
            }
            .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(Theme.line, lineWidth: 1)
            )
        } else if photoLoading {
            HStack(spacing: 8) {
                ProgressView()
                    .tint(Theme.cyan)
                    .scaleEffect(0.7)
                Text("SEARCHING AIRFRAME PHOTO")
                    .font(.mono(9, .bold))
                    .tracking(0.8)
                    .foregroundStyle(Theme.faint)
                Spacer(minLength: 0)
            }
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(Theme.panel)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(Theme.line, lineWidth: 1)
            )
        }
    }

    private func loadPhoto() async {
        photoLoading = true
        photoImage = nil
        photo = nil

        let client = AircraftPhotoClient.shared
        guard let found = await client.photo(for: live) else {
            photoLoading = false
            return
        }
        guard !Task.isCancelled else { return }
        photo = found
        if let image = await client.image(for: found) {
            guard !Task.isCancelled else { return }
            photoImage = image
        }
        photoLoading = false
    }

    private var headerText: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Pill(text: live.kind.title, tint: kindColor)
                Pill(text: live.phase, tint: live.onGround ? Theme.amber : Theme.muted)
                Spacer(minLength: 0)
                HStack(spacing: 5) {
                    LiveDot(size: 6)
                    Text("LIVE")
                        .font(.mono(9, .bold))
                        .tracking(1)
                        .foregroundStyle(Theme.green)
                }
            }

            Text(live.label)
                .font(.system(size: 34, weight: .heavy))
                .tracking(-0.5)
                .foregroundStyle(Theme.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.55)

            HStack(spacing: 8) {
                if let registration = live.registration {
                    Text(registration)
                        .font(.mono(12, .semibold))
                        .foregroundStyle(Theme.muted)
                }
                if let type = live.typeCode {
                    Text(type)
                        .font(.mono(12, .semibold))
                        .foregroundStyle(Theme.cyan)
                }
                if let name = live.typeName {
                    Text(name.capitalized)
                        .font(.system(size: 12))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(1)
                }
            }
        }
    }

    private var metrics: some View {
        LazyVGrid(
            columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)],
            spacing: 10
        ) {
            StatTile(
                label: "Altitude",
                value: Fmt.altitude(live.altitude, onGround: live.onGround),
                unit: live.onGround ? nil : "FT"
            )
            StatTile(
                label: "Ground speed",
                value: Fmt.int(live.groundSpeed),
                unit: "KT"
            )
            StatTile(
                label: "Track",
                value: Fmt.heading(live.track),
                unit: "MAG"
            )
            StatTile(
                label: "Vertical rate",
                value: Fmt.signed(live.verticalRate),
                unit: "FPM",
                tint: verticalRateColor
            )
            StatTile(
                label: "Squawk",
                value: live.squawk ?? "—",
                unit: nil
            )
            StatTile(
                label: "From \(model.referenceLabel)",
                value: Fmt.distance(distance, units: model.units),
                unit: Fmt.distanceUnit(model.units),
                tint: Theme.muted
            )
        }
    }

    private var actions: some View {
        VStack(spacing: 10) {
            HStack(spacing: 10) {
                Button {
                    if isFollowing {
                        model.stopFollowing()
                    } else {
                        model.follow(live)
                        dismiss()
                    }
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "scope")
                            .font(.system(size: 13, weight: .semibold))
                        Text(isFollowing ? "Following" : "Follow on radar")
                            .font(.system(size: 14, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(isFollowing ? Theme.green : Theme.amber)
                    )
                    .foregroundStyle(Theme.bgDeep)
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(isFollowing ? .clear : Color.clear, lineWidth: 1)
                    )
                }
                .buttonStyle(PressableStyle())

                Button {
                    model.focus = MapFocus(
                        latitude: live.latitude,
                        longitude: live.longitude,
                        meters: 45_000
                    )
                    model.tab = .radar
                    dismiss()
                } label: {
                    HStack(spacing: 7) {
                        Image(systemName: "mappin.and.ellipse")
                            .font(.system(size: 13, weight: .semibold))
                        Text("Center")
                            .font(.system(size: 14, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 14)
                    .background(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(Theme.panelHi)
                    )
                    .foregroundStyle(Theme.ink)
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(Theme.line, lineWidth: 1)
                    )
                }
                .buttonStyle(PressableStyle())
            }
        }
    }

    private var telemetryNote: some View {
        VStack(alignment: .leading, spacing: 6) {
            MicroLabel(text: "telemetry")
            HStack(spacing: 12) {
                Text("HEX \(live.hex.uppercased())")
                Text("\(String(format: "%.4f", live.latitude)), \(String(format: "%.4f", live.longitude))")
            }
            .font(.mono(10))
            .foregroundStyle(Theme.faint)

            Text("Community ADS-B observations. Positions and altitudes are indicative — never for navigation.")
                .font(.system(size: 10.5))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, 2)
    }

    private var kindColor: Color { live.kind.quietTint }

    private var verticalRateColor: Color {
        guard let rate = live.verticalRate else { return Theme.ink }
        if rate > 600 { return Theme.green }
        if rate < -600 { return Theme.amber }
        return Theme.ink
    }
}

/// The turning main rotor for the detail header: the silhouette leaves the
/// blades out when it is drawn for a spinning marker, so this is the rotor.
private struct SpinningRotor: View {
    let tint: Color
    let size: CGFloat
    @State private var angle = 0.0

    private var layout: (diameter: CGFloat, offset: CGPoint) {
        AircraftGlyph.rotorLayout(size: size)
    }

    var body: some View {
        Image(uiImage: AircraftGlyph.rotor(tint: UIColor(tint), diameter: layout.diameter))
            .rotationEffect(.degrees(angle))
            .offset(y: layout.offset.y)
            .onAppear {
                withAnimation(.linear(duration: 0.5).repeatForever(autoreverses: false)) {
                    angle = 360
                }
            }
    }
}
