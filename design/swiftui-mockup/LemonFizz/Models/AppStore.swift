import SwiftUI

/// In-memory state for the mockup. In the real build this is the Postgres backend.
final class AppStore: ObservableObject {
    @Published var role: Role? = nil
    @Published var vendors: [Vendor]
    @Published var shifts: [Shift]
    @Published var threads: [ChatThread]
    @Published var articles: [Article]
    @Published var templates: [RosterTemplate]

    let meID: UUID

    init() {
        let seed = MockData.make()
        vendors = seed.vendors
        shifts = seed.shifts
        threads = seed.threads
        articles = seed.articles
        templates = seed.templates
        meID = seed.vendors[0].id
    }

    var today: Date { Date().startOfDay }

    // MARK: People

    var me: Vendor {
        vendors.first { $0.id == meID } ?? vendors[0]
    }

    func vendor(_ id: UUID?) -> Vendor? {
        guard let id = id else { return nil }
        return vendors.first { $0.id == id }
    }

    // MARK: Shifts

    private func inOrder(_ a: Shift, _ b: Shift) -> Bool {
        (a.day, a.startHour, a.shop.rawValue) < (b.day, b.startHour, b.shop.rawValue)
    }

    var myUpcomingShifts: [Shift] {
        shifts
            .filter { $0.vendorID == meID && $0.isPublished && $0.day >= today }
            .sorted(by: inOrder)
    }

    /// Open shifts, plus shifts another vendor has offered for swap, at my shops
    var openShiftsForMe: [Shift] {
        let myShops = me.shops
        return shifts
            .filter { shift in
                guard shift.isPublished, shift.day >= today, myShops.contains(shift.shop) else { return false }
                if shift.vendorID == nil { return true }
                return shift.swapRequested && shift.vendorID != meID
            }
            .sorted(by: inOrder)
    }

    func shifts(on day: Date, shop: Shop) -> [Shift] {
        shifts
            .filter { $0.shop == shop && $0.day == day }
            .sorted(by: inOrder)
    }

    var attentionShifts: [Shift] {
        let end = today.adding(days: 7)
        return shifts
            .filter { $0.day >= today && $0.day < end && ($0.vendorID == nil || $0.swapRequested) }
            .sorted(by: inOrder)
    }

    private func update(_ id: UUID, _ change: (inout Shift) -> Void) {
        guard let index = shifts.firstIndex(where: { $0.id == id }) else { return }
        change(&shifts[index])
    }

    func claim(_ id: UUID) {
        let mine = meID
        update(id) { shift in
            shift.vendorID = mine
            shift.swapRequested = false
            shift.checkedInAt = nil
        }
    }

    func drop(_ id: UUID) {
        update(id) { shift in
            shift.vendorID = nil
            shift.swapRequested = false
            shift.checkedInAt = nil
        }
    }

    func toggleSwap(_ id: UUID) {
        update(id) { shift in
            shift.swapRequested.toggle()
        }
    }

    func checkIn(_ id: UUID) {
        update(id) { shift in
            shift.checkedInAt = Date()
        }
    }

    func assign(_ id: UUID, to vendorID: UUID?) {
        update(id) { shift in
            shift.vendorID = vendorID
            shift.swapRequested = false
            shift.checkedInAt = nil
            shift.isPublished = false
        }
    }

    func removeShift(_ id: UUID) {
        shifts.removeAll { $0.id == id }
    }

    func addSlot(shop: Shop, day: Date, startHour: Int, endHour: Int, vendorID: UUID?) {
        shifts.append(
            Shift(shop: shop, day: day, startHour: startHour, endHour: endHour, vendorID: vendorID, isPublished: false)
        )
    }

    func draftCount(shop: Shop, day: Date) -> Int {
        shifts.filter { $0.shop == shop && $0.day == day && !$0.isPublished }.count
    }

    var totalDraftCount: Int {
        shifts.filter { !$0.isPublished && $0.day >= today }.count
    }

    func publish(shop: Shop, day: Date) {
        for index in shifts.indices where shifts[index].shop == shop && shifts[index].day == day {
            shifts[index].isPublished = true
        }
    }

    func publishAll() {
        for index in shifts.indices {
            shifts[index].isPublished = true
        }
    }

    /// Adds draft slots for the next four weeks wherever the template's slots don't exist yet
    @discardableResult
    func apply(_ template: RosterTemplate) -> Int {
        var added = 0
        for offset in 0..<28 {
            let day = today.adding(days: offset)
            guard day.weekdayNumber == template.weekday else { continue }
            for start in template.starts {
                let exists = shifts.contains { $0.shop == template.shop && $0.day == day && $0.startHour == start }
                if !exists {
                    shifts.append(
                        Shift(shop: template.shop, day: day, startHour: start, endHour: start + 3, isPublished: false)
                    )
                    added += 1
                }
            }
        }
        return added
    }

    // MARK: Messaging

    var visibleThreads: [ChatThread] {
        let isOwner = role == .owner
        let myShops = me.shops
        let mine = meID
        return threads.filter { thread in
            switch thread.kind {
            case .announcements:
                return true
            case .shopGroup:
                guard let shop = thread.shop else { return false }
                return isOwner || myShops.contains(shop)
            case .direct:
                if isOwner { return !thread.messages.isEmpty }
                return thread.vendorID == mine
            }
        }
    }

    func title(for thread: ChatThread) -> String {
        switch thread.kind {
        case .announcements:
            return "Announcements"
        case .shopGroup:
            return "\(thread.shop?.rawValue ?? "Shop") crew"
        case .direct:
            if role == .owner {
                return vendor(thread.vendorID)?.name ?? "Vendor"
            }
            return "Claire"
        }
    }

    func isMine(_ message: ChatMessage) -> Bool {
        if role == .owner { return message.senderID == nil }
        return message.senderID == meID
    }

    func senderName(_ message: ChatMessage) -> String {
        vendor(message.senderID)?.name ?? "Claire"
    }

    func canPost(in thread: ChatThread) -> Bool {
        thread.kind != .announcements || role == .owner
    }

    func send(_ text: String, to threadID: UUID) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let index = threads.firstIndex(where: { $0.id == threadID }) else { return }
        let sender: UUID? = role == .owner ? nil : meID
        threads[index].messages.append(ChatMessage(senderID: sender, text: trimmed, sentAt: Date()))

        // Demo nicety: Claire answers a vendor's direct message after a moment
        if role == .vendor && threads[index].kind == .direct {
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { [weak self] in
                guard let self = self, let again = self.threads.firstIndex(where: { $0.id == threadID }) else { return }
                self.threads[again].messages.append(
                    ChatMessage(senderID: nil, text: "Thanks, got it! I'll come back to you shortly 🍋", sentAt: Date())
                )
            }
        }
    }

    /// Owner broadcast: nil shop posts to Announcements, otherwise to that shop's group
    func broadcast(_ text: String, shop: Shop?) {
        let target = threads.first { thread in
            if let shop = shop {
                return thread.kind == .shopGroup && thread.shop == shop
            }
            return thread.kind == .announcements
        }
        if let target = target {
            send(text, to: target.id)
        }
    }

    func directThreadID(for vendorID: UUID) -> UUID? {
        threads.first { $0.kind == .direct && $0.vendorID == vendorID }?.id
    }

    // MARK: Knowledge base

    func saveArticle(_ id: UUID, body: String) {
        guard let index = articles.firstIndex(where: { $0.id == id }) else { return }
        articles[index].body = body
    }
}
