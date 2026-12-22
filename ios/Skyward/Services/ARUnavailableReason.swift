import Foundation

/// Why the AR scope cannot show a live camera sky.
enum ARUnavailableReason: Equatable {
    case unsupported
    case denied
    case location
    case failed(String)
}
