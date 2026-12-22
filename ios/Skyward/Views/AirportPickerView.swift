import SwiftUI

struct AirportPickerView: View {
    @EnvironmentObject private var model: AppModel
    @Environment(\.dismiss) private var dismiss
    var title: String = "Choose a field"
    let onSelect: (Airport) -> Void

    @State private var query = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(spacing: 9) {
                    if results.isEmpty {
                        Text(query.isEmpty ? "No fields nearby." : "No airport matches “\(query)”.")
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.faint)
                            .padding(.vertical, 50)
                            .frame(maxWidth: .infinity)
                    } else {
                        ForEach(results) { airport in
                            Button {
                                onSelect(airport)
                                dismiss()
                            } label: {
                                AirportRow(airport: airport, reference: model.scopeCenter)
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
                prompt: "Airport code, name or city"
            )
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Cancel") { dismiss() }
                        .font(.system(size: 15, weight: .semibold))
                }
            }
            .toolbarBackground(Theme.bg, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
        }
        .presentationBackground(Theme.bg)
    }

    private var results: [Airport] {
        let needle = query.trimmingCharacters(in: .whitespaces)
        if needle.isEmpty {
            return model.airports.nearby(model.scopeCenter, limit: 30)
        }
        return Array(model.airports.search(needle, near: model.scopeCenter, limit: 60))
    }
}
