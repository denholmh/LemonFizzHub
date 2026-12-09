import SwiftUI

struct MessagesView: View {
    @EnvironmentObject var store: AppStore
    @State private var showingBroadcast = false

    var body: some View {
        List {
            ForEach(store.visibleThreads) { thread in
                NavigationLink {
                    ChatView(threadID: thread.id)
                } label: {
                    ThreadRow(thread: thread)
                }
            }
        }
        .listStyle(.plain)
        .navigationTitle("Messages")
        .toolbar {
            if store.role == .owner {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showingBroadcast = true
                    } label: {
                        Label("Broadcast", systemImage: "megaphone.fill")
                    }
                }
            }
        }
        .sheet(isPresented: $showingBroadcast) {
            BroadcastSheet()
        }
    }
}

struct ThreadRow: View {
    @EnvironmentObject var store: AppStore
    let thread: ChatThread

    private var icon: String {
        switch thread.kind {
        case .announcements: return "megaphone.fill"
        case .shopGroup: return "person.3.fill"
        case .direct: return "person.fill"
        }
    }

    private var tint: Color {
        switch thread.kind {
        case .announcements: return Theme.lemon
        case .shopGroup: return Theme.fizz.opacity(0.6)
        case .direct: return Theme.leaf.opacity(0.35)
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Theme.ink)
                .frame(width: 44, height: 44)
                .background(tint, in: Circle())

            VStack(alignment: .leading, spacing: 3) {
                HStack {
                    Text(store.title(for: thread))
                        .font(.headline)
                        .foregroundStyle(Theme.ink)
                    Spacer()
                    if let last = thread.messages.last {
                        Text(last.sentAt.stampLabel)
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Text(thread.messages.last?.text ?? "No messages yet")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
        .padding(.vertical, 4)
    }
}

struct ChatView: View {
    @EnvironmentObject var store: AppStore
    let threadID: UUID
    @State private var draft = ""

    private var thread: ChatThread? {
        store.threads.first { $0.id == threadID }
    }

    private var messages: [ChatMessage] {
        thread?.messages ?? []
    }

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 10) {
                        ForEach(messages) { message in
                            MessageBubble(
                                message: message,
                                isMine: store.isMine(message),
                                senderName: store.senderName(message),
                                showSender: thread?.kind == .shopGroup
                            )
                            .id(message.id)
                        }
                    }
                    .padding(16)
                }
                .onAppear {
                    if let last = messages.last {
                        proxy.scrollTo(last.id, anchor: .bottom)
                    }
                }
                .onChange(of: messages.count) { _, _ in
                    if let last = messages.last {
                        withAnimation {
                            proxy.scrollTo(last.id, anchor: .bottom)
                        }
                    }
                }
            }

            Divider()
            composer
        }
        .background(Theme.cream)
        .navigationTitle(thread.map { store.title(for: $0) } ?? "Chat")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var composer: some View {
        if let thread = thread, store.canPost(in: thread) {
            HStack(spacing: 10) {
                TextField("Message", text: $draft, axis: .vertical)
                    .lineLimit(1...4)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 20, style: .continuous))

                Button {
                    store.send(draft, to: threadID)
                    draft = ""
                } label: {
                    Image(systemName: "arrow.up.circle.fill")
                        .font(.system(size: 32))
                        .foregroundStyle(draft.isEmpty ? Color.gray.opacity(0.4) : Theme.zest)
                }
                .disabled(draft.isEmpty)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .background(Theme.cream)
        } else {
            Text("Only Claire can post announcements. Message her directly to reply.")
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(14)
                .frame(maxWidth: .infinity)
                .background(Theme.cream)
        }
    }
}

struct MessageBubble: View {
    let message: ChatMessage
    let isMine: Bool
    let senderName: String
    let showSender: Bool

    var body: some View {
        HStack {
            if isMine {
                Spacer(minLength: 40)
            }
            VStack(alignment: isMine ? .trailing : .leading, spacing: 3) {
                if showSender && !isMine {
                    Text(senderName)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }
                Text(message.text)
                    .font(.body)
                    .foregroundStyle(Theme.ink)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        isMine ? Theme.lemon : Color.white,
                        in: RoundedRectangle(cornerRadius: 18, style: .continuous)
                    )
                Text(message.sentAt.stampLabel)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            if !isMine {
                Spacer(minLength: 40)
            }
        }
    }
}

// MARK: - Owner broadcast

struct BroadcastSheet: View {
    @EnvironmentObject var store: AppStore
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var audience = "All vendors"

    private var audiences: [String] {
        ["All vendors"] + Shop.allCases.map { $0.rawValue }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Send to") {
                    Picker("Audience", selection: $audience) {
                        ForEach(audiences, id: \.self) { name in
                            Text(name).tag(name)
                        }
                    }
                }
                Section("Message") {
                    TextEditor(text: $text)
                        .frame(minHeight: 140)
                }
                Section {
                    Text(audience == "All vendors"
                         ? "Posts to Announcements and notifies every vendor."
                         : "Posts to the \(audience) crew chat.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("Broadcast")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Send") {
                        store.broadcast(text, shop: Shop(rawValue: audience))
                        dismiss()
                    }
                    .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}
