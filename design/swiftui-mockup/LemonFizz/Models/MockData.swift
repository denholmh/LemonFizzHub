import Foundation

/// Everything in here is invented sample data so the mockup feels live.
/// Vendor names and procedures are NOT real.
enum MockData {
    struct Seed {
        var vendors: [Vendor] = []
        var shifts: [Shift] = []
        var threads: [ChatThread] = []
        var articles: [Article] = []
        var templates: [RosterTemplate] = []
    }

    static func make() -> Seed {
        var seed = Seed()
        let today = Date().startOfDay
        let mb = Shop.mountBarker
        let bw = Shop.blackwood
        let cb = Shop.christiesBeach

        // MARK: Vendors

        seed.vendors = [
            vendor("Maya Thompson", "Wattle & Clay", "Ceramics", [mb, bw], .standard, 1),
            vendor("Jo Parker", "Hills Honey Co", "Honey & beeswax", [mb], .premium, 2),
            vendor("Sam Whitlock", "Driftline Studio", "Art prints", [cb, bw], .standard, 3),
            vendor("Priya Nair", "Saltbush Soap", "Skincare", [mb, bw, cb], .premium, 4),
            vendor("Tom Riedel", "Stringybark Timber", "Woodwork", [mb], .starter, 5),
            vendor("Elise Moreau", "Little Wren Candles", "Candles", [bw, cb], .standard, 6),
            vendor("Hannah Lutz", "Onkaparinga Knits", "Knitwear", [mb, cb], .starter, 7),
            vendor("Ravi Desai", "Fleurieu Fudge", "Gourmet treats", [cb], .standard, 8),
            vendor("Bec Carmody", "Bluegum Jewellery", "Jewellery", [mb, bw], .premium, 9),
            vendor("Nate Okafor", "Pressed Petal Co", "Cards & stationery", [bw], .starter, 10),
            vendor("Lucy Hartmann", "Copper Kettle Tea", "Tea blends", [mb, bw, cb], .standard, 11),
            vendor("Dan Fisher", "Seaglass & Twine", "Homewares", [cb, mb], .starter, 12)
        ]

        let me = seed.vendors[0]

        // MARK: Shifts — two slots per shop per day, yesterday to two weeks out

        let slotHours: [[Int]] = [[10, 13], [13, 16]]
        for offset in -1...13 {
            let day = today.adding(days: offset)
            for (shopIndex, shop) in Shop.allCases.enumerated() {
                let pool = seed.vendors.filter { $0.shops.contains(shop) }
                for (slotIndex, hours) in slotHours.enumerated() {
                    let n = offset + 1 + slotIndex + shopIndex
                    var shift = Shift(shop: shop, day: day, startHour: hours[0], endHour: hours[1])
                    if n % 5 != 4 && !pool.isEmpty {
                        shift.vendorID = pool[(n * 3 + slotIndex) % pool.count].id
                    }
                    // Days more than a week out are still drafts for Claire to publish
                    shift.isPublished = offset < 7
                    if offset == 0 && shift.vendorID != nil && slotIndex == 0 && shopIndex != 2 {
                        let seconds = TimeInterval(hours[0] * 3600 - 420)
                        shift.checkedInAt = day.addingTimeInterval(seconds)
                    }
                    if offset > 0 && offset < 7 && n % 7 == 3 && shift.vendorID != nil {
                        shift.swapRequested = true
                    }
                    seed.shifts.append(shift)
                }
            }
        }

        // Make sure the demo vendor has a sensible set of shifts
        give(&seed.shifts, to: me.id, shop: mb, day: today, startHour: 10)
        give(&seed.shifts, to: me.id, shop: bw, day: today.adding(days: 2), startHour: 13)
        give(&seed.shifts, to: me.id, shop: mb, day: today.adding(days: 5), startHour: 10)

        // MARK: Messages

        let hour: TimeInterval = 3600
        let now = Date()

        var announcements = ChatThread(kind: .announcements)
        announcements.messages = [
            ChatMessage(senderID: nil, text: "Welcome to the new Lemon Fizz vendor app! Shifts, messages and shop info are all in one place now.", sentAt: now.addingTimeInterval(-72 * hour)),
            ChatMessage(senderID: nil, text: "Christmas trading hours start next week. Extra open shifts are up for all three shops, claim what suits you.", sentAt: now.addingTimeInterval(-26 * hour)),
            ChatMessage(senderID: nil, text: "Reminder: please restock before the weekend. Saturdays have been huge.", sentAt: now.addingTimeInterval(-3 * hour))
        ]
        seed.threads.append(announcements)

        for (shopIndex, shop) in Shop.allCases.enumerated() {
            var group = ChatThread(kind: .shopGroup, shop: shop)
            let pool = seed.vendors.filter { $0.shops.contains(shop) }
            if pool.count >= 2 {
                let base = -Double(20 + shopIndex * 4) * hour
                group.messages = [
                    ChatMessage(senderID: pool[0].id, text: "Till roll is running low at \(shop.rawValue), I've left a note on the counter.", sentAt: now.addingTimeInterval(base)),
                    ChatMessage(senderID: nil, text: "Thanks! More arriving tomorrow morning.", sentAt: now.addingTimeInterval(base + hour)),
                    ChatMessage(senderID: pool[1].id, text: "Can anyone cover the last hour on Friday? Happy to trade.", sentAt: now.addingTimeInterval(base + 5 * hour))
                ]
            }
            seed.threads.append(group)
        }

        for (index, v) in seed.vendors.enumerated() {
            var direct = ChatThread(kind: .direct, vendorID: v.id)
            if index == 0 {
                direct.messages = [
                    ChatMessage(senderID: v.id, text: "Hi Claire, is there room for a second shelf at Blackwood?", sentAt: now.addingTimeInterval(-30 * hour)),
                    ChatMessage(senderID: nil, text: "Should be! I'll measure up on Thursday and let you know.", sentAt: now.addingTimeInterval(-29 * hour)),
                    ChatMessage(senderID: v.id, text: "Amazing, thank you 🍋", sentAt: now.addingTimeInterval(-29 * hour + 300))
                ]
            } else if index < 5 {
                direct.messages = [
                    ChatMessage(senderID: v.id, text: "Dropping off new stock for \(v.business) this week, what day suits?", sentAt: now.addingTimeInterval(-Double(index * 9) * hour)),
                    ChatMessage(senderID: nil, text: "Any day before 3pm works.", sentAt: now.addingTimeInterval(-Double(index * 9) * hour + 1800))
                ]
            }
            seed.threads.append(direct)
        }

        // MARK: Knowledge base — sample procedures only

        seed.articles = [
            Article(title: "Opening the shop", category: "Procedures", icon: "sunrise.fill",
                    body: "1. Unlock and switch on lights and music.\n2. Turn the sign to Open and put the A-frame out.\n3. Count the till float and note it in the app.\n4. Quick tidy of the front tables.\n5. Tap Check in so Claire knows you're on."),
            Article(title: "Closing the shop", category: "Procedures", icon: "moon.stars.fill",
                    body: "1. Bring in the A-frame and turn the sign.\n2. Run the end-of-day till report.\n3. Count the float back to the starting amount.\n4. Lights, music and heater off.\n5. Lock up and check the door."),
            Article(title: "Using the till", category: "Procedures", icon: "creditcard.fill",
                    body: "Scan or search for the product, check the vendor name matches the tag, then take payment. Card is preferred. For refunds, message Claire first."),
            Article(title: "Restocking your shelf", category: "Vendors", icon: "shippingbox.fill",
                    body: "Bring stock already tagged and priced. Update your quantities in your marketplace dashboard, then let Claire know what you've dropped off."),
            Article(title: "Swapping a shift", category: "Vendors", icon: "arrow.triangle.2.circlepath",
                    body: "Open the shift and choose Offer for swap. Other vendors at that shop will see it under Open shifts. It stays yours until someone takes it."),
            Article(title: "Incidents and accidents", category: "Policies", icon: "cross.case.fill",
                    body: "Make sure everyone is safe first. Call 000 for emergencies. Then message Claire directly with what happened and when.")
        ]

        // MARK: Roster templates

        seed.templates = [
            RosterTemplate(name: "Every Saturday · Blackwood · 2 slots", shop: bw, weekday: 7, starts: [10, 13]),
            RosterTemplate(name: "Every Saturday · Mount Barker · 2 slots", shop: mb, weekday: 7, starts: [10, 13]),
            RosterTemplate(name: "Every Sunday · Christies Beach · 2 slots", shop: cb, weekday: 1, starts: [10, 13]),
            RosterTemplate(name: "Every Wednesday morning · Mount Barker", shop: mb, weekday: 4, starts: [10])
        ]

        return seed
    }

    // MARK: Helpers

    private static func vendor(_ name: String, _ business: String, _ craft: String, _ shops: [Shop], _ tier: PlanTier, _ n: Int) -> Vendor {
        let first = name.split(separator: " ").first.map(String.init) ?? "vendor"
        let suffix = n < 10 ? "0\(n)" : "\(n)"
        return Vendor(
            id: UUID(),
            name: name,
            business: business,
            craft: craft,
            email: "\(first.lowercased())@example.com",
            phone: "0400 000 0\(suffix)",
            shops: shops,
            tier: tier
        )
    }

    private static func give(_ shifts: inout [Shift], to vendorID: UUID, shop: Shop, day: Date, startHour: Int) {
        guard let index = shifts.firstIndex(where: { $0.shop == shop && $0.day == day && $0.startHour == startHour }) else { return }
        shifts[index].vendorID = vendorID
        shifts[index].swapRequested = false
        shifts[index].checkedInAt = nil
        shifts[index].isPublished = true
    }
}
