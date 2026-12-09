import SwiftUI

struct VendorShiftsView: View {
    @EnvironmentObject var store: AppStore
    @State private var showingOpen = false

    var body: some View {
        VStack(spacing: 0) {
            Picker("View", selection: $showingOpen) {
                Text("My shifts").tag(false)
                Text("Open shifts (\(store.openShiftsForMe.count))").tag(true)
            }
            .pickerStyle(.segmented)
            .padding(16)

            if showingOpen {
                openList
            } else {
                myList
            }
        }
        .background(Theme.cream)
        .navigationTitle("Shifts")
    }

    private var myList: some View {
        Group {
            if store.myUpcomingShifts.isEmpty {
                ContentUnavailableView(
                    "No shifts booked",
                    systemImage: "calendar",
                    description: Text("Claim one from the open shifts tab.")
                )
            } else {
                List {
                    ForEach(store.myUpcomingShifts) { shift in
                        MyShiftRow(shift: shift)
                    }
                }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
            }
        }
    }

    private var openList: some View {
        Group {
            if store.openShiftsForMe.isEmpty {
                ContentUnavailableView(
                    "Nothing open right now",
                    systemImage: "checkmark.circle",
                    description: Text("Every slot at your shops is covered.")
                )
            } else {
                List {
                    Section {
                        ForEach(store.openShiftsForMe) { shift in
                            OpenShiftRow(shift: shift)
                        }
                    } footer: {
                        Text("Showing open and swap-offered shifts at \(store.me.shops.map { $0.rawValue }.joined(separator: " and ")).")
                    }
                }
                .listStyle(.insetGrouped)
                .scrollContentBackground(.hidden)
            }
        }
    }
}

struct ShiftSummary: View {
    let shift: Shift

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(shift.day.dayLabel)
                .font(.headline)
                .foregroundStyle(Theme.ink)
            Text("\(shift.shop.rawValue) · \(shift.timeLabel)")
                .font(.subheadline)
                .foregroundStyle(.secondary)
        }
    }
}

struct MyShiftRow: View {
    @EnvironmentObject var store: AppStore
    let shift: Shift
    @State private var confirmingDrop = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                ShiftSummary(shift: shift)
                Spacer()
                if shift.checkedInAt != nil {
                    Pill(text: "Checked in", color: Theme.leaf)
                } else if shift.swapRequested {
                    Pill(text: "Swap offered", color: Theme.fizz)
                }
                Menu {
                    Button(shift.swapRequested ? "Cancel swap offer" : "Offer for swap") {
                        store.toggleSwap(shift.id)
                    }
                    Button("Drop shift", role: .destructive) {
                        confirmingDrop = true
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                        .font(.title3)
                }
            }

            if shift.day.isToday && shift.checkedInAt == nil {
                Button("Check in") {
                    withAnimation {
                        store.checkIn(shift.id)
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(Theme.zest)
            }
        }
        .padding(.vertical, 4)
        .confirmationDialog("Drop this shift?", isPresented: $confirmingDrop, titleVisibility: .visible) {
            Button("Drop shift", role: .destructive) {
                withAnimation {
                    store.drop(shift.id)
                }
            }
        } message: {
            Text("It goes back to open shifts and Claire is notified.")
        }
    }
}

struct OpenShiftRow: View {
    @EnvironmentObject var store: AppStore
    let shift: Shift

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                ShiftSummary(shift: shift)
                if let offeredBy = store.vendor(shift.vendorID) {
                    Text("Swap offered by \(offeredBy.name)")
                        .font(.caption)
                        .foregroundStyle(Theme.zest)
                }
            }
            Spacer()
            Button(shift.vendorID == nil ? "Claim" : "Take") {
                withAnimation {
                    store.claim(shift.id)
                }
            }
            .buttonStyle(.borderedProminent)
            .tint(Theme.leaf)
        }
        .padding(.vertical, 4)
    }
}
