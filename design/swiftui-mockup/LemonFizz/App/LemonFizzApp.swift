import SwiftUI

@main
struct LemonFizzApp: App {
    @StateObject private var store = AppStore()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(store)
                .tint(Theme.leaf)
                .preferredColorScheme(.light)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var store: AppStore

    var body: some View {
        Group {
            if store.role == .vendor {
                VendorTabs()
            } else if store.role == .owner {
                OwnerTabs()
            } else {
                SignInView()
            }
        }
        .animation(.default, value: store.role)
    }
}

// MARK: - Sign in (magic link, simulated)

struct SignInView: View {
    @EnvironmentObject var store: AppStore
    @State private var email = "maya@example.com"
    @State private var linkSent = false

    var body: some View {
        ZStack {
            Theme.lemon.ignoresSafeArea()

            VStack(spacing: 24) {
                Spacer()

                VStack(spacing: 8) {
                    Text("🍋")
                        .font(.system(size: 72))
                    Text("Lemon Fizz")
                        .font(.system(size: 40, weight: .heavy, design: .rounded))
                        .foregroundStyle(Theme.ink)
                    Text("Vendor app")
                        .font(.title3.weight(.medium))
                        .foregroundStyle(Theme.ink.opacity(0.7))
                }

                Spacer()

                VStack(alignment: .leading, spacing: 14) {
                    if linkSent {
                        Label("Magic link sent", systemImage: "envelope.badge.fill")
                            .font(.headline)
                            .foregroundStyle(Theme.ink)
                        Text("We emailed a sign-in link to \(email). In this mockup, pick who opens it:")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)

                        Button("Open as Maya (vendor)") {
                            store.role = .vendor
                        }
                        .buttonStyle(LemonButtonStyle())

                        Button("Open as Claire (owner)") {
                            store.role = .owner
                        }
                        .buttonStyle(OutlineButtonStyle())

                        Button("Use a different email") {
                            linkSent = false
                        }
                        .font(.subheadline)
                        .frame(maxWidth: .infinity)
                    } else {
                        Text("Sign in")
                            .font(.title2.weight(.bold))
                            .foregroundStyle(Theme.ink)
                        Text("Use the email on your marketplace account. No password needed.")
                            .font(.subheadline)
                            .foregroundStyle(.secondary)

                        TextField("Email", text: $email)
                            .keyboardType(.emailAddress)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .padding(14)
                            .background(Theme.cream, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                        Button("Email me a magic link") {
                            withAnimation {
                                linkSent = true
                            }
                        }
                        .buttonStyle(LemonButtonStyle())
                        .disabled(email.isEmpty)
                    }
                }
                .padding(22)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .padding(.horizontal, 20)
                .padding(.bottom, 30)
            }
        }
    }
}

// MARK: - Tab bars

struct VendorTabs: View {
    @EnvironmentObject var store: AppStore

    var body: some View {
        TabView {
            NavigationStack {
                VendorHomeView()
            }
            .tabItem { Label("Home", systemImage: "house.fill") }

            NavigationStack {
                VendorShiftsView()
            }
            .tabItem { Label("Shifts", systemImage: "calendar") }
            .badge(store.openShiftsForMe.count)

            NavigationStack {
                MessagesView()
            }
            .tabItem { Label("Messages", systemImage: "bubble.left.and.bubble.right.fill") }

            NavigationStack {
                MoreView()
            }
            .tabItem { Label("More", systemImage: "ellipsis.circle.fill") }
        }
    }
}

struct OwnerTabs: View {
    @EnvironmentObject var store: AppStore

    var body: some View {
        TabView {
            NavigationStack {
                OwnerTodayView()
            }
            .tabItem { Label("Today", systemImage: "sun.max.fill") }

            NavigationStack {
                OwnerRosterView()
            }
            .tabItem { Label("Roster", systemImage: "calendar.badge.plus") }
            .badge(store.totalDraftCount)

            NavigationStack {
                MessagesView()
            }
            .tabItem { Label("Messages", systemImage: "bubble.left.and.bubble.right.fill") }

            NavigationStack {
                MoreView()
            }
            .tabItem { Label("More", systemImage: "ellipsis.circle.fill") }
        }
    }
}
