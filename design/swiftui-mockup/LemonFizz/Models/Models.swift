import Foundation

enum Role {
    case vendor
    case owner
}

enum Shop: String, CaseIterable, Identifiable, Hashable {
    case mountBarker = "Mount Barker"
    case blackwood = "Blackwood"
    case christiesBeach = "Christies Beach"

    var id: String { rawValue }
}

/// Plan tier names are invented for the mockup.
enum PlanTier: String, CaseIterable, Hashable {
    case starter = "Starter"
    case standard = "Standard"
    case premium = "Premium"
}

struct Vendor: Identifiable, Hashable {
    let id: UUID
    var name: String
    var business: String
    var craft: String
    var email: String
    var phone: String
    var shops: [Shop]
    var tier: PlanTier

    var initials: String {
        let parts = name.split(separator: " ")
        let letters = parts.prefix(2).compactMap { $0.first }
        return String(letters)
    }
}

struct Shift: Identifiable, Hashable {
    let id = UUID()
    var shop: Shop
    var day: Date
    var startHour: Int
    var endHour: Int
    var vendorID: UUID? = nil
    var isPublished: Bool = true
    var swapRequested: Bool = false
    var checkedInAt: Date? = nil

    var timeLabel: String {
        "\(hourLabel(startHour))–\(hourLabel(endHour))"
    }
}

struct ChatMessage: Identifiable, Hashable {
    let id = UUID()
    /// nil means the owner (Claire)
    var senderID: UUID?
    var text: String
    var sentAt: Date
}

struct ChatThread: Identifiable {
    enum Kind {
        case announcements
        case shopGroup
        case direct
    }

    let id = UUID()
    var kind: Kind
    var shop: Shop? = nil
    var vendorID: UUID? = nil
    var messages: [ChatMessage] = []
}

struct Article: Identifiable {
    let id = UUID()
    var title: String
    var category: String
    var icon: String
    var body: String
}

struct RosterTemplate: Identifiable {
    let id = UUID()
    var name: String
    var shop: Shop
    /// Calendar weekday: 1 = Sunday ... 7 = Saturday
    var weekday: Int
    /// Start hour of each three-hour slot
    var starts: [Int]
}
