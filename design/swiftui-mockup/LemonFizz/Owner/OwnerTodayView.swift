import SwiftUI

struct OwnerTodayView: View {
    @EnvironmentObject var store: AppStore

    private var todayShifts: [Shift] {
        store.shifts.filter { $0.day == store.today }
    }

    private var covered: Int {
        todayShifts.filter { $0.vendorID != nil }.count
    }

    private var checkedIn: Int {
        todayShifts.filter { $0.checkedInAt != nil }.count
    }

    private var openThisWeek: Int {
        store.attentionShifts.filter { $0.vendorID == nil }.count
    }

    private var swapsThisWeek: Int {
        store.attentionShifts.filter { $0.swapRequested }.count
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Morning, Claire ☀️")
                        .font(.title2.weight(.bold))
                        .foregroundStyle(Theme.ink)
                    Text(Date().formatted(.dateTime.weekday(.wide).day().month(.wide)))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }

                VStack(spacing: 12) {
                    HStack(spacing: 12) {
                        StatTile(title: "Covered today", value: "\(covered) of \(todayShifts.count)")
                        StatTile(title: "Checked in", value: "\(checkedIn)", tint: Theme.leaf)
                    }
                    HStack(spacing: 12) {
                        StatTile(title: "Open this week", value: "\(openThisWeek)", tint: openThisWeek > 0 ? Theme.alert : Theme.ink)
                        StatTile(title: "Swap offers", value: "\(swapsThisWeek)", tint: swapsThisWeek > 0 ? Theme.zest : Theme.ink)
                    }
                }

                SectionTitle(text: "Who's covering today")

                ForEach(Shop.allCases) { shop in
                    VStack(alignment: .leading, spacing: 12) {
                        Text(shop.rawValue)
                            .font(.headline)
                            .foregroundStyle(Theme.ink)
                        ForEach(store.shifts(on: store.today, shop: shop)) { shift in
                            CoverageRow(shift: shift)
                        }
                    }
                    .card()
                }

                if !store.attentionShifts.isEmpty {
                    SectionTitle(text: "Needs attention this week")
                    VStack(alignment: .leading, spacing: 12) {
                        ForEach(store.attentionShifts.prefix(8)) { shift in
                            HStack {
                                ShiftSummary(shift: shift)
                                Spacer()
                                if shift.vendorID == nil {
                                    Pill(text: "Open", color: Theme.alert)
                                } else {
                                    Pill(text: "Swap: \(store.vendor(shift.vendorID)?.name ?? "")", color: Theme.fizz)
                                }
                            }
                        }
                        if swapsThisWeek > 0 {
                            Text("\(swapsThisWeek) swap offers are waiting for another vendor to take them.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .card()
                }
            }
            .padding(16)
        }
        .background(Theme.cream)
        .navigationTitle("Today")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct CoverageRow: View {
    @EnvironmentObject var store: AppStore
    let shift: Shift

    var body: some View {
        HStack(spacing: 12) {
            if let vendor = store.vendor(shift.vendorID) {
                Avatar(initials: vendor.initials, size: 36)
                VStack(alignment: .leading, spacing: 2) {
                    Text(vendor.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.ink)
                    Text(shift.timeLabel)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if let checkedIn = shift.checkedInAt {
                    Pill(text: "In at \(checkedIn.timeLabel)", color: Theme.leaf)
                } else {
                    Pill(text: "Not checked in", color: Theme.lemon)
                }
            } else {
                Avatar(initials: "?", size: 36, color: Theme.alert.opacity(0.25))
                VStack(alignment: .leading, spacing: 2) {
                    Text("No one rostered")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.alert)
                    Text(shift.timeLabel)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Pill(text: "Gap", color: Theme.alert)
            }
        }
    }
}
