import SwiftUI

/// The scope's traffic filters: the four desktop categories plus specific
/// aircraft families, with live counts for the contacts currently in view.
struct FiltersSheet: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss

    private var contacts: [Aircraft] { model.aircraftInView }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    categories
                    ForEach(AircraftTypeFilter.Group.allCases) { group in
                        typeSection(group)
                    }
                    note
                }
                .padding(16)
            }
            .background(Theme.bg)
            .navigationTitle("Filters")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bg, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("Show all") { model.showAllAircraft() }
                        .font(.system(size: 13, weight: .semibold))
                        .disabled(!model.hasActiveFilters)
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                        .font(.system(size: 15, weight: .semibold))
                }
            }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
        .presentationBackground(Theme.bg)
    }

    private var categories: some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionTitle("CATEGORY", detail: "\(contacts.count) IN VIEW")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 8)], spacing: 8) {
                ForEach(Aircraft.Kind.allCases, id: \.self) { kind in
                    let on = model.kindFilters.contains(kind)
                    let count = model.filterCount(kind: kind)
                    chip(label: kind.title, count: count, on: on, tint: kind.tint) {
                        model.toggleKind(kind)
                    }
                }
            }
        }
    }

    private func typeSection(_ group: AircraftTypeFilter.Group) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            sectionTitle(
                group.rawValue,
                detail: model.typeFilters.isEmpty ? "ALL TYPES" : "\(model.typeFilters.count) SELECTED"
            )
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 118), spacing: 8)], spacing: 8) {
                ForEach(AircraftTypeFilter.allCases.filter { $0.group == group }) { filter in
                    let on = model.typeFilters.contains(filter)
                    let count = model.filterCount(type: filter)
                    chip(label: filter.title, count: count, on: on, tint: Theme.cyan) {
                        model.toggleType(filter)
                    }
                }
            }
        }
    }

    private func chip(
        label: String,
        count: Int,
        on: Bool,
        tint: Color,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(label)
                    .font(.mono(9.5, .bold))
                    .tracking(0.4)
                    .lineLimit(1)
                    .minimumScaleFactor(0.72)
                Spacer(minLength: 0)
                Text("\(count)")
                    .font(.mono(9, .medium))
                    .foregroundStyle(on ? Theme.bgDeep.opacity(0.62) : Theme.faint)
            }
            .foregroundStyle(on ? Theme.bgDeep : (count == 0 ? Theme.faint : Theme.muted))
            .padding(.horizontal, 9)
            .padding(.vertical, 8)
            .background(Capsule().fill(on ? tint : Theme.panelHi))
            .overlay(Capsule().strokeBorder(on ? .clear : Theme.line, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .accessibilityLabel("\(label), \(count) in view, \(on ? "on" : "off")")
    }

    private func sectionTitle(_ title: String, detail: String) -> some View {
        HStack(alignment: .firstTextBaseline) {
            MicroLabel(text: title)
            Spacer(minLength: 0)
            Text(detail)
                .font(.mono(8.5, .bold))
                .foregroundStyle(Theme.faint)
        }
    }

    private var note: some View {
        Text("Categories and types are read from callsigns and ADS-B type codes, so they are a guide, not a registry. Counts cover the contacts inside the current map view and respect the other filter you have on. Pick any type to narrow the scope to it; categories still apply.")
            .font(.system(size: 10.5))
            .foregroundStyle(Theme.faint)
            .fixedSize(horizontal: false, vertical: true)
    }

}
