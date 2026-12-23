import Foundation

@MainActor
final class ListingsViewModel: ObservableObject {
    @Published private(set) var listings: [Listing] = []
    @Published private(set) var selectedCategory: DivarCategory = DivarCategory.realEstate[0]
    @Published private(set) var isInitialLoading = false
    @Published private(set) var isLoadingMore = false
    @Published private(set) var hasMore = false
    @Published private(set) var errorMessage: String?

    private let api = DivarAPI.shared
    private var nextPagination: Data?
    private var generation = 0
    private var didStart = false
    private var detailsTask: Task<Void, Never>?

    func startIfNeeded() async {
        guard !didStart else { return }
        didStart = true
        await reload()
    }

    func select(_ category: DivarCategory) async {
        guard category != selectedCategory else { return }
        selectedCategory = category
        didStart = true
        await reload()
    }

    func reload() async {
        generation += 1
        let currentGeneration = generation
        detailsTask?.cancel()
        detailsTask = nil
        nextPagination = nil
        hasMore = false
        errorMessage = nil
        listings = []
        isInitialLoading = true
        await loadPage(generation: currentGeneration, initial: true)
        if currentGeneration == generation {
            isInitialLoading = false
        }
    }

    func loadMoreIfNeeded(current: Listing) async {
        guard current.id == listings.last?.id,
              hasMore,
              !isLoadingMore,
              !isInitialLoading else { return }
        await loadPage(generation: generation, initial: false)
    }

    func retryDetails(for token: String) {
        guard let index = listings.firstIndex(where: { $0.token == token }) else { return }
        listings[index].detailState = .loading
        startDetailsLoading(for: [token], generation: generation)
    }

    // MARK: - Loading

    private func loadPage(generation currentGeneration: Int, initial: Bool) async {
        if !initial {
            isLoadingMore = true
        }
        defer {
            if currentGeneration == generation {
                isLoadingMore = false
            }
        }

        let category = selectedCategory.slug
        let pagination = initial ? nil : nextPagination

        do {
            let page = try await api.fetchPage(category: category, pagination: pagination)
            guard currentGeneration == generation else { return }

            errorMessage = nil
            nextPagination = page.nextPagination
            hasMore = page.hasMore && !page.listings.isEmpty

            let existing = Set(listings.map(\.token))
            let fresh = page.listings.filter { !existing.contains($0.token) }
            if fresh.isEmpty {
                hasMore = false
            } else {
                listings.append(contentsOf: fresh)
                startDetailsLoading(for: fresh.map(\.token), generation: currentGeneration)
            }
        } catch {
            guard currentGeneration == generation else { return }
            errorMessage = (error as? LocalizedError)?.errorDescription
                ?? "خطا در دریافت آگهی‌ها."
        }
    }

    private func startDetailsLoading(for tokens: [String], generation: Int) {
        guard !tokens.isEmpty else { return }

        detailsTask = Task { [api] in
            await withTaskGroup(of: (String, ListingDetails?).self) { group in
                var iterator = tokens.makeIterator()
                let maxConcurrent = 6

                for _ in 0..<maxConcurrent {
                    guard let token = iterator.next() else { break }
                    group.addTask {
                        (token, try? await api.fetchDetails(token: token))
                    }
                }

                while let (token, details) = await group.next() {
                    await MainActor.run {
                        self.applyDetails(token: token, details: details, generation: generation)
                    }
                    guard !Task.isCancelled else {
                        group.cancelAll()
                        break
                    }
                    if let next = iterator.next() {
                        group.addTask {
                            (next, try? await api.fetchDetails(token: next))
                        }
                    }
                }
            }
        }
    }

    private func applyDetails(token: String, details: ListingDetails?, generation: Int) {
        guard generation == self.generation,
              let index = listings.firstIndex(where: { $0.token == token }) else { return }

        if let details {
            listings[index].details = details
            listings[index].detailState = .loaded
        } else {
            listings[index].detailState = .failed
        }
    }
}
