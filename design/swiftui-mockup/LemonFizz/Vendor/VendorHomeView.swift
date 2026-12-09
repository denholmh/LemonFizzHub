import SwiftUI

struct VendorHomeView: View {
    @EnvironmentObject var store: AppStore

    private var nextShift: Shift? {
        store.myUpcomingShifts.first
    }

    private var latestAnnouncement: ChatMessage? {
        store.threads.first { $0.kind == .announcements }?.messages.last
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                header
                shiftCard
                announcementCard
                quickLinks
            }
            .padding(16)
        }
        .background(Theme.cream)
        .navigationTitle("Lemon Fizz")
        .navigationBarTitleDisplayMode(.inline)
    }

    private var header: some View {
        HStack(spacing: 12) {
            Avatar(initials: store.me.initials, size: 48)
            VStack(alignment: .leading, spacing: 2) {
                Text("Hi \(store.me.name.split(separator: " ").first.map(String.init) ?? "there") 👋")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(Theme.ink)
                Text(store.me.business)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
    }

    private var shiftCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(text: "Your next shift")

            if let shift = nextShift {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(shift.day.dayLabel)
                            .font(.title3.weight(.bold))
                            .foregroundStyle(Theme.ink)
                        Text("\(shift.shop.rawValue) · \(shift.timeLabel)")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if shift.swapRequested {
                        Pill(text: "Swap offered", color: Theme.fizz)
                    }
                }

                if shift.day.isToday {
                    if let checkedIn = shift.checkedInAt {
                        Label("Checked in at \(checkedIn.timeLabel)", systemImage: "checkmark.circle.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.leaf)
                    } else {
                        Button {
                            withAnimation {
                                store.checkIn(shift.id)
                            }
                        } label: {
                            Label("Tap to check in", systemImage: "hand.tap.fill")
                        }
                        .buttonStyle(LemonButtonStyle())
                    }
                }
            } else {
                Text("Nothing booked. Have a look at the open shifts.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .card()
    }

    private var announcementCard: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                SectionTitle(text: "From Claire")
                Spacer()
                Image(systemName: "megaphone.fill")
                    .foregroundStyle(Theme.zest)
            }
            if let message = latestAnnouncement {
                Text(message.text)
                    .font(.subheadline)
                    .foregroundStyle(Theme.ink)
                Text(message.sentAt.stampLabel)
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                Text("No announcements yet.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
        }
        .card()
    }

    private var quickLinks: some View {
        VStack(spacing: 12) {
            NavigationLink {
                KnowledgeBaseView()
            } label: {
                QuickLinkRow(icon: "book.fill", title: "Knowledge base", subtitle: "Opening, closing, till and policies")
            }
            .buttonStyle(.plain)

            NavigationLink {
                DirectoryView()
            } label: {
                QuickLinkRow(icon: "person.2.fill", title: "Vendor directory", subtitle: "Who's who across the three shops")
            }
            .buttonStyle(.plain)
        }
    }
}

struct QuickLinkRow: View {
    let icon: String
    let title: String
    let subtitle: String

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.title2)
                .foregroundStyle(Theme.zest)
                .frame(width: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.headline)
                    .foregroundStyle(Theme.ink)
                Text(subtitle)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            Spacer()
            Image(systemName: "chevron.right")
                .foregroundStyle(.secondary)
        }
        .card()
    }
}
