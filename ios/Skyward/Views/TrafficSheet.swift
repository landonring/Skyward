import SwiftUI

struct TrafficSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 8) {
                    if filtered.isEmpty {
                        emptyState
                    } else {
                        ForEach(filtered) { aircraft in
                            NavigationLink {
                                AircraftDetailView(aircraft: aircraft)
                            } label: {
                                TrafficRow(aircraft: aircraft)
                            }
                            .buttonStyle(PressableStyle())
                        }
                    }
                }
                .padding(14)
            }
            .background(Theme.bg)
            .scrollDismissesKeyboard(.immediately)
            .searchable(
                text: $query,
                placement: .navigationBarDrawer(displayMode: .always),
                prompt: "Callsign, registration or type"
            )
            .navigationTitle("Live traffic")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .font(.system(size: 15, weight: .semibold))
                }
            }
            .toolbarBackground(Theme.bg, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.bg)
    }

    private var emptyState: some View {
        VStack(spacing: 8) {
            Image(systemName: "airplane.circle")
                .font(.system(size: 30, weight: .light))
                .foregroundStyle(Theme.faint)
            Text(query.isEmpty ? "No contacts on the scope" : "Nothing matches “\(query)”")
                .font(.system(size: 14, weight: .medium))
                .foregroundStyle(Theme.muted)
            Text(query.isEmpty ? "Widen the range or move to a busier field." : "Try a callsign like DAL123 or an airport area.")
                .font(.system(size: 12))
                .foregroundStyle(Theme.faint)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 60)
    }

    private var filtered: [Aircraft] {
        let list = model.listAircraft
        let needle = query.trimmingCharacters(in: .whitespaces).lowercased()
        guard !needle.isEmpty else { return list }
        return list.filter { aircraft in
            aircraft.label.lowercased().contains(needle)
                || (aircraft.registration ?? "").lowercased().contains(needle)
                || (aircraft.typeCode ?? "").lowercased().contains(needle)
                || (aircraft.typeName ?? "").lowercased().contains(needle)
        }
    }
}

struct TrafficRow: View {
    @EnvironmentObject private var model: AppModel
    let aircraft: Aircraft

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(aircraft.label)
                    .font(.mono(14, .semibold))
                    .foregroundStyle(Theme.ink)
                    .lineLimit(1)
                HStack(spacing: 6) {
                    MicroLabel(text: aircraft.kind.title, color: kindColor, size: 8.5)
                    if let type = aircraft.typeCode {
                        Text(type)
                            .font(.mono(9, .medium))
                            .foregroundStyle(Theme.faint)
                    }
                }
            }

            Spacer(minLength: 0)

            VStack(alignment: .trailing, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(Fmt.altitude(aircraft.altitude, onGround: aircraft.onGround))
                        .font(.mono(13, .semibold))
                        .foregroundStyle(aircraft.onGround ? Theme.amber : Theme.ink)
                    Text(aircraft.onGround ? "" : "FT")
                        .font(.mono(8, .medium))
                        .foregroundStyle(Theme.faint)
                }
                Text("\(Fmt.int(aircraft.groundSpeed)) KT · \(model.distanceText(aircraft.distance(to: model.referencePoint)))")
                    .font(.mono(9.5))
                    .foregroundStyle(Theme.faint)
            }

            Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Theme.faint)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .fill(Theme.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    private var kindColor: Color { aircraft.kind.quietTint }
}
