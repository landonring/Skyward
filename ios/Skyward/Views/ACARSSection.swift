import SwiftUI

/// The ACARS datalink panel on an aircraft's detail screen.
///
/// Messages are sparse in the real world — plenty of airframes never appear —
/// so the empty state explains that instead of looking like a broken feature.
struct ACARSSection: View {
    let hex: String

    @State private var phase: Phase = .loading
    @State private var expanded: Set<String> = []

    private enum Phase {
        case loading
        case ready([ACARSMessage])
        case unavailable
    }

    var body: some View {
        SkyPanel {
            VStack(alignment: .leading, spacing: 12) {
                header
                switch phase {
                case .loading:
                    loadingState
                case .unavailable:
                    unavailableState
                case .ready(let messages):
                    if messages.isEmpty {
                        emptyState
                    } else {
                        VStack(spacing: 9) {
                            ForEach(messages) { message in
                                row(message)
                            }
                        }
                    }
                }
            }
        }
        .task(id: hex) { await load() }
    }

    // MARK: Header

    private var header: some View {
        HStack(spacing: 8) {
            MicroLabel(text: "acars")
            Spacer(minLength: 0)
            if case .ready(let messages) = phase, !messages.isEmpty {
                Text("\(messages.count) message\(messages.count == 1 ? "" : "s")")
                    .font(.mono(9.5, .semibold))
                    .foregroundStyle(Theme.faint)
            }
            Pill(text: "datalink", tint: Theme.cyan)
        }
    }

    // MARK: States

    private var loadingState: some View {
        HStack(spacing: 8) {
            ProgressView()
                .tint(Theme.green)
                .scaleEffect(0.8)
            Text("Listening for ACARS…")
                .font(.system(size: 12.5))
                .foregroundStyle(Theme.faint)
        }
        .padding(.vertical, 4)
    }

    private var unavailableState: some View {
        Text("ACARS unavailable.")
            .font(.system(size: 12.5))
            .foregroundStyle(Theme.amber)
            .padding(.vertical, 4)
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("No ACARS traffic seen recently for this aircraft.")
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Text("Datalink coverage comes from volunteer receivers and is sparse — most aircraft never appear here.")
                .font(.system(size: 10.5))
                .foregroundStyle(Theme.faint)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
    }

    // MARK: Row

    private func row(_ message: ACARSMessage) -> some View {
        let isLong = message.text.count > 400
        let isExpanded = expanded.contains(message.id)
        let body = isLong && !isExpanded
            ? String(message.text.prefix(400)) + "…"
            : message.text

        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(Fmt.age(message.timestamp))
                    .font(.mono(9.5, .semibold))
                    .foregroundStyle(Theme.faint)

                if let label = message.label {
                    Pill(text: label, tint: Theme.cyan)
                }

                if let station = message.station {
                    Text("· \(station)")
                        .font(.mono(9.5))
                        .foregroundStyle(Theme.faint)
                        .lineLimit(1)
                }

                Spacer(minLength: 0)

                if !message.translatable {
                    Image(systemName: "waveform")
                        .font(.system(size: 9, weight: .semibold))
                        .foregroundStyle(Theme.lineHi)
                }
            }

            Text(message.labelMeaning)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(Theme.muted)
                .lineLimit(1)

            Text(body)
                .font(.mono(10.5))
                .foregroundStyle(message.translatable ? Theme.ink : Theme.muted)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)

            if isLong {
                Button {
                    if isExpanded {
                        expanded.remove(message.id)
                    } else {
                        expanded.insert(message.id)
                    }
                } label: {
                    Text(isExpanded ? "Show less" : "Show full message")
                        .font(.mono(9.5, .semibold))
                        .foregroundStyle(Theme.green)
                }
                .buttonStyle(PressableStyle())
            }

            if !message.translatable {
                Text("Encoded telemetry — not plain text.")
                    .font(.system(size: 9.5))
                    .foregroundStyle(Theme.faint)
            }
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .fill(Theme.bgDeep)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 11, style: .continuous)
                .strokeBorder(Theme.line, lineWidth: 1)
        )
    }

    // MARK: Load

    private func load() async {
        phase = .loading
        let feed = await ACARSClient.shared.feed(for: hex)
        guard !Task.isCancelled else { return }
        phase = feed.reachable ? .ready(feed.messages) : .unavailable
    }
}
