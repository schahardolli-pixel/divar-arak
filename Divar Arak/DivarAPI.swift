import Foundation

enum DivarAPIError: LocalizedError {
    case badURL
    case http(Int)
    case invalidResponse
    case network

    var errorDescription: String? {
        switch self {
        case .badURL:
            return "آدرس سرویس دیوار نامعتبر است."
        case .http(let code):
            return "پاسخ سرور دیوار با خطای \(code) برگشت."
        case .invalidResponse:
            return "پاسخ دیوار قابل خواندن نبود."
        case .network:
            return "ارتباط با دیوار برقرار نشد. اتصال اینترنت را بررسی کنید."
        }
    }
}

struct DivarAPI {
    static let shared = DivarAPI()

    private let session: URLSession = {
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 25
        configuration.timeoutIntervalForResource = 40
        configuration.waitsForConnectivity = true
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        return URLSession(configuration: configuration)
    }()

    private let searchURL = URL(string: "https://api.divar.ir/v8/postlist/w/search")!
    private let postsBase = "https://api.divar.ir/v8/posts-v2/web/"

    /// دریافت یک صفحه از آگهی‌های یک دسته در شهر اراک
    func fetchPage(category: String, pagination: Data?) async throws -> ListingsPage {
        var body: [String: Any] = [
            "city_ids": [DivarCategory.arakCityID],
            "search_data": [
                "form_data": [
                    "data": [
                        "category": ["str": ["value": category]]
                    ]
                ]
            ]
        ]
        if let pagination, let paginationObject = try? JSONSerialization.jsonObject(with: pagination) {
            body["pagination_data"] = paginationObject
        }

        let data = try await post(url: searchURL, body: body)
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw DivarAPIError.invalidResponse
        }

        let widgets = root["list_widgets"] as? [[String: Any]] ?? []
        var listings: [Listing] = []

        for widget in widgets {
            guard (widget["widget_type"] as? String) == "POST_ROW",
                  let row = widget["data"] as? [String: Any],
                  let token = row["token"] as? String,
                  !token.isEmpty else { continue }

            let payload = (row["action"] as? [String: Any])?["payload"] as? [String: Any]
            let webInfo = payload?["web_info"] as? [String: Any]

            listings.append(
                Listing(
                    token: token,
                    title: (row["title"] as? String) ?? "",
                    price: (row["middle_description_text"] as? String) ?? "",
                    highlight: (row["red_text"] as? String) ?? "",
                    location: (row["bottom_description_text"] as? String) ?? "",
                    district: (webInfo?["district_persian"] as? String) ?? "",
                    topText: (row["top_description_text"] as? String) ?? ""
                )
            )
        }

        let paginationRoot = root["pagination"] as? [String: Any]
        let hasMore = (paginationRoot?["has_next_page"] as? Bool) ?? false
        var nextPagination: Data?
        if let next = paginationRoot?["data"], JSONSerialization.isValidJSONObject(next) {
            nextPagination = try? JSONSerialization.data(withJSONObject: next)
        }

        return ListingsPage(
            listings: listings,
            nextPagination: nextPagination,
            hasMore: hasMore && nextPagination != nil
        )
    }

    /// دریافت متن کامل، توضیحات و مشخصات یک آگهی
    func fetchDetails(token: String) async throws -> ListingDetails {
        guard let url = URL(string: postsBase + token) else { throw DivarAPIError.badURL }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let data = try await perform(request)
        guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw DivarAPIError.invalidResponse
        }
        return DivarAPI.parseDetails(root)
    }

    // MARK: - Networking

    private func post(url: URL, body: [String: Any]) async throws -> Data {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        return try await perform(request)
    }

    private func perform(_ request: URLRequest) async throws -> Data {
        do {
            let (data, response) = try await session.data(for: request)
            if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                throw DivarAPIError.http(http.statusCode)
            }
            return data
        } catch let error as DivarAPIError {
            throw error
        } catch {
            throw DivarAPIError.network
        }
    }

    // MARK: - Parsing

    private static func parseDetails(_ root: [String: Any]) -> ListingDetails {
        var details = ListingDetails()
        let sections = root["sections"] as? [[String: Any]] ?? []

        func widgets(in section: [String: Any]) -> [[String: Any]] {
            section["widgets"] as? [[String: Any]] ?? []
        }

        func clean(_ value: Any?) -> String {
            ((value as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        }

        func addFact(_ rawTitle: Any?, _ rawValue: Any?) {
            let title = clean(rawTitle)
            let value = clean(rawValue)
            guard !title.isEmpty, !value.isEmpty else { return }
            let fact = Fact(title: title, value: value)
            if !details.facts.contains(fact) {
                details.facts.append(fact)
            }
        }

        func addFeature(_ rawTitle: Any?) {
            let title = clean(rawTitle)
            guard !title.isEmpty, !details.features.contains(title) else { return }
            details.features.append(title)
        }

        func addChip(_ rawText: Any?) {
            let text = clean(rawText)
            guard !text.isEmpty, !details.chips.contains(text) else { return }
            details.chips.append(text)
        }

        func collectFacts(from list: [[String: Any]]?) {
            for widget in list ?? [] {
                let type = widget["widget_type"] as? String ?? ""
                let data = widget["data"] as? [String: Any] ?? [:]

                switch type {
                case "UNEXPANDABLE_ROW":
                    addFact(data["title"], data["value"])
                case "GROUP_INFO_ROW":
                    for item in (data["items"] as? [[String: Any]] ?? []) {
                        addFact(item["title"], item["value"])
                    }
                case "FEATURE_ROW":
                    addFeature(data["title"])
                case "GROUP_FEATURE_ROW":
                    for item in (data["items"] as? [[String: Any]] ?? []) {
                        addFeature(item["title"])
                    }
                case "WRAPPER_ROW":
                    let chips = (data["chip_list"] as? [String: Any])?["chips"] as? [[String: Any]] ?? []
                    for chip in chips {
                        addChip(chip["text"])
                    }
                case "SELECTOR_ROW":
                    // محتوای «سایر ویژگی‌ها و امکانات» داخل یک صفحهٔ مودال است
                    let payload = (data["action"] as? [String: Any])?["payload"] as? [String: Any]
                    let modalPage = payload?["modal_page"] as? [String: Any]
                    collectFacts(from: modalPage?["widget_list"] as? [[String: Any]])
                default:
                    break
                }
            }
        }

        for section in sections {
            let name = section["section_name"] as? String ?? ""
            let items = widgets(in: section)

            switch name {
            case "TITLE":
                for widget in items {
                    let type = widget["widget_type"] as? String ?? ""
                    let data = widget["data"] as? [String: Any] ?? [:]
                    if type == "EXPANDABLE_SECTION" {
                        let subtitle = clean(data["title"])
                        if !subtitle.isEmpty {
                            details.subtitle = subtitle
                        }
                        var dates: [String] = []
                        for inner in (data["widget_list"] as? [[String: Any]] ?? []) {
                            if (inner["widget_type"] as? String) == "DESCRIPTION_ROW",
                               let innerData = inner["data"] as? [String: Any],
                               let text = innerData["text"] as? String,
                               !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                dates.append(text)
                            }
                        }
                        if !dates.isEmpty {
                            details.dateText = dates.joined(separator: "\n")
                        }
                    }
                }
            case "DESCRIPTION":
                var parts: [String] = []
                for widget in items where (widget["widget_type"] as? String) == "DESCRIPTION_ROW" {
                    if let data = widget["data"] as? [String: Any],
                       let text = data["text"] as? String,
                       !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        parts.append(text)
                    }
                }
                if !parts.isEmpty {
                    details.description = parts.joined(separator: "\n\n")
                }
            default:
                collectFacts(from: items)
            }
        }

        return details
    }
}
