import SwiftUI

/// Shift-first roster building, as per the plan:
/// pick a shop and a date → see that day's slots → assign or leave open → publish.
struct OwnerRosterView: View {
    @EnvironmentObject var store: AppStore
    @State private var shop: Shop = .mountBarker
    @State private var day: Date = Date().startOfDay
    @State private var showingAdd = false
    @State private var showingTemplates = false

    private var days: [Date] {
        (0..<28).map { store.today.adding(days: $0) }
    }

    private var slots: [Shift] {
        store.shifts(on: day, shop: shop)
    }

    private var drafts: Int {
        store.draftCount(shop: shop, day: day)
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker("Shop", selection: $shop) {
                ForEach(Shop.allCases) { shop in
                    Text(shop.rawValue).tag(shop)
                }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16)
            .padding(.top, 12)

            dayStrip

            List {
                Section {
                    if slots.isEmpty {
                        Text("No slots yet for this day. Add one, or apply a template.")
                            .foregroundStyle(.secondary)
                    }
                    ForEach(slots) { slot in
                        RosterSlotRow(shift: slot)
                    }
                    Button {
                        showingAdd = true
                    } label: {
                        Label("Add slot", systemImage: "plus.circle.fill")
                    }
                } header: {
                    Text("\(shop.rawValue) · \(day.dayLabel)")
                } footer: {
                    Text("Unassigned slots show to vendors as open shifts once published.")
                }
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)

            if drafts > 0 {
                Button("Publish \(drafts) change\(drafts == 1 ? "" : "s") for \(day.dayLabel)") {
                    withAnimation {
                        store.publish(shop: shop, day: day)
                    }
                }
                .buttonStyle(LemonButtonStyle())
                .padding(.horizontal, 16)
                .padding(.bottom, 12)
            }
        }
        .background(Theme.cream)
        .navigationTitle("Roster")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button {
                        showingTemplates = true
                    } label: {
                        Label("Recurring templates", systemImage: "repeat")
                    }
                    Button {
                        withAnimation {
                            store.publishAll()
                        }
                    } label: {
                        Label("Publish everything (\(store.totalDraftCount))", systemImage: "paperplane.fill")
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
            }
        }
        .sheet(isPresented: $showingAdd) {
            AddSlotSheet(shop: shop, day: day)
        }
        .sheet(isPresented: $showingTemplates) {
            TemplatesSheet()
        }
    }

    private var dayStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(days, id: \.self) { date in
                    DayChip(
                        date: date,
                        isSelected: date == day,
                        filled: store.shifts(on: date, shop: shop).filter { $0.vendorID != nil }.count,
                        total: store.shifts(on: date, shop: shop).count,
                        hasDrafts: store.draftCount(shop: shop, day: date) > 0
                    )
                    .onTapGesture {
                        withAnimation {
                            day = date
                        }
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
        }
    }
}

struct DayChip: View {
    let date: Date
    let isSelected: Bool
    let filled: Int
    let total: Int
    let hasDrafts: Bool

    var body: some View {
        VStack(spacing: 4) {
            Text(date.weekdayShort)
                .font(.caption)
                .foregroundStyle(Theme.ink.opacity(0.7))
            Text(date.dayNumber)
                .font(.title3.weight(.bold))
                .foregroundStyle(Theme.ink)
            Text("\(filled)/\(total)")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(total > 0 && filled < total ? Theme.alert : Theme.leaf)
            Circle()
                .fill(hasDrafts ? Theme.zest : Color.clear)
                .frame(width: 6, height: 6)
        }
        .frame(width: 54)
        .padding(.vertical, 8)
        .background(
            isSelected ? Theme.lemon : Color.white,
            in: RoundedRectangle(cornerRadius: 14, style: .continuous)
        )
    }
}

struct RosterSlotRow: View {
    @EnvironmentObject var store: AppStore
    let shift: Shift

    private var eligible: [Vendor] {
        store.vendors.filter { $0.shops.contains(shift.shop) }
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                Text(shift.timeLabel)
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                if let vendor = store.vendor(shift.vendorID) {
                    Text("\(vendor.name) · \(vendor.business)")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } else {
                    Text("Open for vendors to claim")
                        .font(.subheadline)
                        .foregroundStyle(Theme.alert)
                }
            }
            Spacer()
            if !shift.isPublished {
                Pill(text: "Draft", color: Theme.zest)
            } else if shift.swapRequested {
                Pill(text: "Swap offered", color: Theme.fizz)
            }
            Menu {
                Section("Assign to") {
                    ForEach(eligible) { vendor in
                        Button(vendor.name) {
                            store.assign(shift.id, to: vendor.id)
                        }
                    }
                }
                Button("Leave open to claim") {
                    store.assign(shift.id, to: nil)
                }
                Button("Remove slot", role: .destructive) {
                    withAnimation {
                        store.removeShift(shift.id)
                    }
                }
            } label: {
                Image(systemName: "person.crop.circle.badge.plus")
                    .font(.title2)
            }
        }
        .padding(.vertical, 4)
    }
}

struct AddSlotSheet: View {
    @EnvironmentObject var store: AppStore
    @Environment(\.dismiss) private var dismiss
    let shop: Shop
    let day: Date
    @State private var startHour = 10
    @State private var length = 3
    @State private var vendorID: UUID? = nil

    private var eligible: [Vendor] {
        store.vendors.filter { $0.shops.contains(shop) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("\(shop.rawValue) · \(day.dayLabel)") {
                    Stepper("Starts \(hourLabel(startHour))", value: $startHour, in: 7...18)
                    Stepper("Length \(length) hour\(length == 1 ? "" : "s")", value: $length, in: 1...8)
                    LabeledContent("Slot", value: "\(hourLabel(startHour))–\(hourLabel(startHour + length))")
                }
                Section("Who") {
                    Picker("Vendor", selection: $vendorID) {
                        Text("Open for claiming").tag(UUID?.none)
                        ForEach(eligible) { vendor in
                            Text(vendor.name).tag(UUID?.some(vendor.id))
                        }
                    }
                }
            }
            .navigationTitle("Add slot")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add") {
                        store.addSlot(shop: shop, day: day, startHour: startHour, endHour: startHour + length, vendorID: vendorID)
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}

struct TemplatesSheet: View {
    @EnvironmentObject var store: AppStore
    @Environment(\.dismiss) private var dismiss
    @State private var result: String? = nil

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(store.templates) { template in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(template.name)
                                    .font(.subheadline.weight(.semibold))
                                Text(template.starts.map { "\(hourLabel($0))–\(hourLabel($0 + 3))" }.joined(separator: ", "))
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            }
                            Spacer()
                            Button("Apply") {
                                let added = store.apply(template)
                                result = added == 0
                                    ? "Those slots already exist for the next four weeks."
                                    : "Added \(added) draft slots. Review and publish when ready."
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(Theme.leaf)
                        }
                    }
                } header: {
                    Text("Recurring templates")
                } footer: {
                    Text(result ?? "Applying a template fills the next four weeks with draft slots.")
                }
            }
            .navigationTitle("Templates")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        dismiss()
                    }
                }
            }
        }
        .presentationDetents([.medium, .large])
    }
}
