import Foundation

enum DetailState: Equatable {
    case loading
    case loaded
    case failed
}

struct Fact: Hashable {
    let title: String
    let value: String
}

struct ListingDetails: Equatable {
    var subtitle: String?
    var description: String?
    var dateText: String?
    var facts: [Fact] = []
    var features: [String] = []
    var chips: [String] = []
}

struct Listing: Identifiable, Equatable {
    let token: String
    let title: String
    let price: String
    let highlight: String
    let location: String
    let district: String
    let topText: String
    var detailState: DetailState = .loading
    var details: ListingDetails?

    var id: String { token }
}

struct ListingsPage {
    let listings: [Listing]
    let nextPagination: Data?
    let hasMore: Bool
}

struct DivarCategory: Identifiable, Hashable {
    let slug: String
    let title: String

    var id: String { slug }

    /// شناسهٔ شهر اراک در سرویس دیوار
    static let arakCityID = "15"

    /// همهٔ دسته‌های بخش املاک دیوار (مطابق درخت دسته‌بندی خود دیوار)
    static let realEstate: [DivarCategory] = [
        .init(slug: "real-estate", title: "همهٔ آگهی‌های املاک"),
        .init(slug: "apartment-sell", title: "فروش آپارتمان"),
        .init(slug: "residential-sell", title: "همهٔ فروش مسکونی"),
        .init(slug: "house-villa-sell", title: "فروش خانه و ویلا"),
        .init(slug: "plot-old", title: "زمین و ملک کلنگی"),
        .init(slug: "apartment-rent", title: "اجارهٔ آپارتمان"),
        .init(slug: "residential-rent", title: "همهٔ اجارهٔ مسکونی"),
        .init(slug: "house-villa-rent", title: "اجارهٔ خانه و ویلا"),
        .init(slug: "commercial-sell", title: "فروش اداری و تجاری"),
        .init(slug: "office-sell", title: "دفتر کار، اتاق اداری، مطب"),
        .init(slug: "shop-sell", title: "مغازه و غرفه"),
        .init(slug: "industry-agriculture-business-sell", title: "صنعتی، کشاورزی، تجاری"),
        .init(slug: "commercial-rent", title: "اجارهٔ اداری و تجاری"),
        .init(slug: "office-rent", title: "اجارهٔ دفتر کار، اتاق اداری، مطب"),
        .init(slug: "shop-rent", title: "اجارهٔ مغازه و غرفه"),
        .init(slug: "industry-agriculture-business-rent", title: "اجارهٔ صنعتی، کشاورزی، تجاری"),
        .init(slug: "real-estate-services", title: "پروژه‌های ساخت‌وساز"),
        .init(slug: "partnership", title: "مشارکت در ساخت"),
        .init(slug: "presell", title: "پیش‌فروش"),
        .init(slug: "temporary-rent", title: "اجارهٔ کوتاه‌مدت"),
        .init(slug: "suite-apartment", title: "آپارتمان و سوئیت"),
        .init(slug: "villa", title: "ویلا و باغ"),
        .init(slug: "workspace", title: "دفتر کار و فضای آموزشی"),
    ]
}
