import SwiftUI

// MARK: - More tab

struct MoreView: View {
    @EnvironmentObject var store: AppStore

    private var isOwner: Bool {
        store.role == .owner
    }

    var body: some View {
        List {
            Section {
                HStack(spacing: 12) {
                    Avatar(initials: isOwner ? "C" : store.me.initials, size: 52)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(isOwner ? "Claire" : store.me.name)
                            .font(.headline)
                        Text(isOwner ? "Owner · Lemon Fizz Collective" : store.me.business)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                    }
                }
                .padding(.vertical, 4)
            }

            Section {
                NavigationLink {
                    DirectoryView()
                } label: {
                    Label("Vendor directory", systemImage: "person.2.fill")
                }
                NavigationLink {
                    KnowledgeBaseView()
                } label: {
                    Label("Knowledge base", systemImage: "book.fill")
                }
            }

            Section("Mockup controls") {
                Button(isOwner ? "Switch to vendor view (Maya)" : "Switch to owner view (Claire)") {
                    store.role = isOwner ? .vendor : .owner
                }
                Button("Sign out", role: .destructive) {
                    store.role = nil
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(Theme.cream)
        .navigationTitle("More")
    }
}

// MARK: - Directory

struct DirectoryView: View {
    @EnvironmentObject var store: AppStore
    @State private var query = ""

    private var results: [Vendor] {
        let sorted = store.vendors.sorted { $0.business < $1.business }
        if query.isEmpty { return sorted }
        return sorted.filter { vendor in
            vendor.business.localizedCaseInsensitiveContains(query)
                || vendor.name.localizedCaseInsensitiveContains(query)
                || vendor.craft.localizedCaseInsensitiveContains(query)
        }
    }

    var body: some View {
        List {
            ForEach(results) { vendor in
                NavigationLink {
                    VendorDetailView(vendorID: vendor.id)
                } label: {
                    HStack(spacing: 12) {
                        Avatar(initials: vendor.initials)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(vendor.business)
                                .font(.headline)
                            Text("\(vendor.name) · \(vendor.craft)")
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                    }
                }
            }
        }
        .listStyle(.plain)
        .searchable(text: $query, prompt: "Search makers, crafts")
        .navigationTitle("Directory")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct VendorDetailView: View {
    @EnvironmentObject var store: AppStore
    let vendorID: UUID

    var body: some View {
        List {
            if let vendor = store.vendor(vendorID) {
                Section {
                    VStack(spacing: 10) {
                        Avatar(initials: vendor.initials, size: 76)
                        Text(vendor.business)
                            .font(.title2.weight(.bold))
                        Text("\(vendor.name) · \(vendor.craft)")
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 8)
                }

                Section("Stocked at") {
                    ForEach(vendor.shops) { shop in
                        Label(shop.rawValue, systemImage: "mappin.circle.fill")
                    }
                }

                if store.role == .owner {
                    Section("Owner only") {
                        LabeledContent("Email", value: vendor.email)
                        LabeledContent("Phone", value: vendor.phone)
                        LabeledContent("Plan", value: vendor.tier.rawValue)
                        if let threadID = store.directThreadID(for: vendor.id) {
                            NavigationLink("Message \(vendor.name)") {
                                ChatView(threadID: threadID)
                            }
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationBarTitleDisplayMode(.inline)
    }
}

// MARK: - Knowledge base

struct KnowledgeBaseView: View {
    @EnvironmentObject var store: AppStore

    private var categories: [String] {
        var seen: [String] = []
        for article in store.articles where !seen.contains(article.category) {
            seen.append(article.category)
        }
        return seen
    }

    var body: some View {
        List {
            ForEach(categories, id: \.self) { category in
                Section(category) {
                    ForEach(store.articles.filter { $0.category == category }) { article in
                        NavigationLink {
                            ArticleView(articleID: article.id)
                        } label: {
                            Label(article.title, systemImage: article.icon)
                        }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .navigationTitle("Knowledge base")
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct ArticleView: View {
    @EnvironmentObject var store: AppStore
    let articleID: UUID
    @State private var isEditing = false
    @State private var draft = ""

    private var article: Article? {
        store.articles.first { $0.id == articleID }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if let article = article {
                    Label(article.category, systemImage: article.icon)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.zest)
                    Text(article.title)
                        .font(.title.weight(.bold))
                        .foregroundStyle(Theme.ink)

                    if isEditing {
                        TextEditor(text: $draft)
                            .frame(minHeight: 280)
                            .padding(8)
                            .background(Color.white, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    } else {
                        Text(article.body)
                            .font(.body)
                            .foregroundStyle(Theme.ink)
                            .lineSpacing(6)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(20)
        }
        .background(Theme.cream)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if store.role == .owner {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(isEditing ? "Save" : "Edit") {
                        if isEditing {
                            store.saveArticle(articleID, body: draft)
                        } else {
                            draft = article?.body ?? ""
                        }
                        isEditing.toggle()
                    }
                }
            }
        }
    }
}
