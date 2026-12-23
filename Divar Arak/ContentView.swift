import SwiftUI

struct ContentView: View {
    @StateObject private var viewModel = ListingsViewModel()

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                CategoryStrip(selection: viewModel.selectedCategory) { category in
                    Task { await viewModel.select(category) }
                }

                listContent
            }
            .background(Color(.systemGroupedBackground))
            .navigationTitle("املاک اراک")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        Task { await viewModel.reload() }
                    } label: {
                        Image(systemName: "arrow.clockwise")
                    }
                    .accessibilityLabel("به‌روزرسانی")
                    .disabled(viewModel.isInitialLoading)
                }
            }
        }
        .environment(\.layoutDirection, .rightToLeft)
        .tint(.red)
        .task { await viewModel.startIfNeeded() }
    }

    private var listContent: some View {
        ScrollView {
            LazyVStack(spacing: 12) {
                ForEach(viewModel.listings) { listing in
                    ListingRowView(listing: listing) {
                        viewModel.retryDetails(for: listing.token)
                    }
                    .task {
                        await viewModel.loadMoreIfNeeded(current: listing)
                    }
                }

                footer
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
        }
        .refreshable {
            await viewModel.reload()
        }
        .overlay {
            if viewModel.listings.isEmpty {
                emptyState
            }
        }
    }

    @ViewBuilder
    private var emptyState: some View {
        if viewModel.isInitialLoading {
            ProgressView("در حال دریافت آگهی‌ها…")
                .padding(24)
        } else if let message = viewModel.errorMessage {
            ContentUnavailableView {
                Label("خطا در دریافت آگهی‌ها", systemImage: "wifi.exclamationmark")
            } description: {
                Text(message)
            } actions: {
                Button("تلاش دوباره") {
                    Task { await viewModel.reload() }
                }
                .buttonStyle(.borderedProminent)
            }
        } else {
            ContentUnavailableView {
                Label("آگهی‌ای پیدا نشد", systemImage: "text.magnifyingglass")
            } description: {
                Text("در این دسته‌بندی فعلاً آگهی‌ای در اراک ثبت نشده است.")
            }
        }
    }

    @ViewBuilder
    private var footer: some View {
        if viewModel.isLoadingMore {
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.small)
                Text("در حال دریافت آگهی‌های بیشتر…")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .padding(.vertical, 16)
        } else if let message = viewModel.errorMessage, !viewModel.listings.isEmpty {
            VStack(spacing: 8) {
                Text(message)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button("تلاش دوباره") {
                    Task { await viewModel.reload() }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }
            .padding(.vertical, 12)
        } else if !viewModel.hasMore, !viewModel.listings.isEmpty {
            Text("انتهای آگهی‌های این دسته‌بندی")
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.vertical, 16)
        }
    }
}

struct CategoryStrip: View {
    let selection: DivarCategory
    let onSelect: (DivarCategory) -> Void

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(DivarCategory.realEstate) { category in
                    let isSelected = category == selection
                    Button {
                        onSelect(category)
                    } label: {
                        Text(category.title)
                            .font(.footnote.weight(isSelected ? .semibold : .regular))
                            .foregroundStyle(isSelected ? Color.white : Color.primary)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .background(
                                Capsule()
                                    .fill(isSelected ? Color.red : Color(.secondarySystemGroupedBackground))
                            )
                            .overlay(
                                Capsule()
                                    .strokeBorder(Color(.separator).opacity(isSelected ? 0 : 0.3), lineWidth: 0.5)
                            )
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
        }
        .background(Color(.systemGroupedBackground))
    }
}

#Preview {
    ContentView()
}
