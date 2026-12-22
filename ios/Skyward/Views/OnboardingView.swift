import SwiftUI

struct OnboardingView: View {
    @EnvironmentObject private var model: AppModel
    let onFinish: () -> Void

    @State private var showPicker = false
    @State private var awaitingLocation = false

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Theme.bg, Theme.bgDeep, Color(hex: 0x0B0A06)],
                startPoint: .top,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()

            RadialGradient(
                colors: [Theme.amber.opacity(0.16), .clear],
                center: .topTrailing,
                startRadius: 10,
                endRadius: 420
            )
            .ignoresSafeArea()

            VStack(alignment: .leading, spacing: 0) {
                Spacer(minLength: 24)

                BrandMark(size: 76)

                Text("SKYWARD")
                    .font(.mono(11, .bold))
                    .tracking(5)
                    .foregroundStyle(Theme.amber)
                    .padding(.top, 22)

                Text("Live air traffic,\nin your pocket.")
                    .font(.system(size: 38, weight: .heavy))
                    .tracking(-0.8)
                    .foregroundStyle(Theme.ink)
                    .padding(.top, 8)
                    .fixedSize(horizontal: false, vertical: true)

                Text("A radar scope for every aircraft overhead — centred on you, with no airport to pick first.")
                    .font(.system(size: 14.5))
                    .foregroundStyle(Theme.muted)
                    .padding(.top, 12)
                    .fixedSize(horizontal: false, vertical: true)

                VStack(alignment: .leading, spacing: 16) {
                    feature(icon: "location.fill", title: "Centred on you", detail: "The scope starts at your position. A home field is an optional shortcut.")
                    feature(icon: "antenna.radiowaves.left.and.right", title: "Aircraft and orbit", detail: "Live ADS-B contacts, plus the space stations and bright satellites overhead.")
                    feature(icon: "cloud.sun", title: "Airport briefings", detail: "METAR, TAF, ACARS and live ATC audio at 9,600 fields.")
                }
                .padding(.top, 30)

                Spacer(minLength: 24)

                VStack(spacing: 10) {
                    Button {
                        awaitingLocation = true
                        model.location.request()
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "location.fill")
                                .font(.system(size: 13, weight: .semibold))
                            Text(awaitingLocation ? "Finding you…" : "Use my location")
                                .font(.system(size: 15, weight: .semibold))
                        }
                        .foregroundStyle(Theme.bgDeep)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 16)
                        .background(
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .fill(Theme.amber)
                        )
                    }
                    .buttonStyle(PressableStyle())

                    HStack(spacing: 10) {
                        Button {
                            showPicker = true
                        } label: {
                            compactLabel("Pick a home field", icon: "mappin.and.ellipse")
                        }
                        .buttonStyle(PressableStyle())

                        Button {
                            finish()
                        } label: {
                            compactLabel("Skip for now", icon: "arrow.right")
                        }
                        .buttonStyle(PressableStyle())
                    }
                }

                Text(model.location.isDenied
                     ? "Location is off, so the scope starts at a default field. You can enable location or pick a field in Settings."
                     : "Your position is used on the phone to centre the scope. Only the area you are looking at is sent to the ADS-B network.")
                    .font(.system(size: 10.5))
                    .foregroundStyle(Theme.faint)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 14)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 26)
            .padding(.vertical, 22)
        }
        .interactiveDismissDisabled()
        .sheet(isPresented: $showPicker) {
            AirportPickerView(title: "Pick your field") { airport in
                model.setHome(airport)
                finish()
            }
            .environmentObject(model)
        }
        .onChange(of: model.userCoordinate?.latitude) { _, latitude in
            guard awaitingLocation, latitude != nil else { return }
            awaitingLocation = false
            model.centerMode = .me
            finish()
        }
    }

    private func compactLabel(_ title: String, icon: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .semibold))
            Text(title)
                .font(.system(size: 13, weight: .semibold))
                .lineLimit(1)
        }
        .foregroundStyle(Theme.ink)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 13)
        .background(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .fill(Theme.panelHi)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .strokeBorder(Theme.lineHi, lineWidth: 1)
        )
    }

    private func feature(icon: String, title: String, detail: String) -> some View {
        HStack(alignment: .top, spacing: 13) {
            Image(systemName: icon)
                .font(.system(size: 14, weight: .bold))
                .foregroundStyle(Theme.amber)
                .frame(width: 38, height: 38)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Theme.amber.opacity(0.11))
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(Theme.amber.opacity(0.26), lineWidth: 1)
                )

            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.system(size: 14.5, weight: .bold))
                    .foregroundStyle(Theme.ink)
                Text(detail)
                    .font(.system(size: 12.5))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func finish() {
        withAnimation(.easeInOut(duration: 0.25)) { onFinish() }
    }
}
