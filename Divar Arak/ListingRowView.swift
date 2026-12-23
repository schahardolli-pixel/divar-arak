import SwiftUI

struct ListingRowView: View {
    let listing: Listing
    let onRetryDetails: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 10) {
            header

            switch listing.detailState {
            case .loading:
                detailsPlaceholder
            case .failed:
                detailsError
            case .loaded:
                if let details = listing.details {
                    detailsContent(details)
                }
            }

            chipsView
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(Color(.secondarySystemGroupedBackground))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(Color(.separator).opacity(0.25), lineWidth: 0.5)
        )
    }

    // MARK: - Header

    private var header: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Text(listing.title)
                .font(.headline)
                .foregroundStyle(.primary)
                .multilineTextAlignment(.trailing)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .trailing)

            HStack(alignment: .center, spacing: 8) {
                if !listing.price.isEmpty {
                    Text(listing.price)
                        .font(.title3.weight(.bold))
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.trailing)
                }
                if !listing.highlight.isEmpty {
                    Text(listing.highlight)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.red)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(Color.red.opacity(0.12)))
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)

            if !listing.topText.isEmpty {
                Text(listing.topText)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }

            if !listing.location.isEmpty {
                Label {
                    Text(listing.location)
                } icon: {
                    Image(systemName: "mappin.and.ellipse")
                        .foregroundStyle(.secondary)
                }
                .font(.footnote)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    // MARK: - Details

    private func detailsContent(_ details: ListingDetails) -> some View {
        VStack(alignment: .trailing, spacing: 10) {
            if let subtitle = details.subtitle, !subtitle.isEmpty {
                Text(subtitle)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }

            if let description = details.description, !description.isEmpty {
                Text(description)
                    .font(.subheadline)
                    .foregroundStyle(.primary)
                    .lineSpacing(4)
                    .multilineTextAlignment(.trailing)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(Color(.tertiarySystemGroupedBackground))
                    )
            }

            if !details.facts.isEmpty {
                VStack(spacing: 0) {
                    ForEach(Array(details.facts.enumerated()), id: \.offset) { index, fact in
                        factRow(fact)
                        if index < details.facts.count - 1 {
                            Divider()
                        }
                    }
                }
                .padding(.horizontal, 12)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color(.tertiarySystemGroupedBackground))
                )
            }

            if !details.features.isEmpty {
                VStack(alignment: .trailing, spacing: 4) {
                    Text("امکانات")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Text(details.features.joined(separator: "، "))
                        .font(.footnote)
                        .foregroundStyle(.primary)
                        .multilineTextAlignment(.trailing)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(Color(.tertiarySystemGroupedBackground))
                )
            }

            if let dateText = details.dateText, !dateText.isEmpty {
                Text(dateText)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    private func factRow(_ fact: Fact) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(fact.title)
                .font(.footnote)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.trailing)

            Spacer(minLength: 8)

            Text(fact.value)
                .font(.footnote.weight(.medium))
                .foregroundStyle(.primary)
                .multilineTextAlignment(.trailing)
                .textSelection(.enabled)
        }
        .padding(.vertical, 8)
    }

    // MARK: - Loading states

    private var detailsPlaceholder: some View {
        HStack(spacing: 8) {
            Spacer()
            Text("در حال خواندن توضیحات و مشخصات…")
                .font(.caption)
                .foregroundStyle(.secondary)
            ProgressView()
                .controlSize(.small)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.vertical, 4)
    }

    private var detailsError: some View {
        HStack(spacing: 10) {
            Spacer()
            Text("دریافت توضیحات ممکن نشد")
                .font(.caption)
                .foregroundStyle(.secondary)
            Button("تلاش دوباره", action: onRetryDetails)
                .font(.caption.weight(.semibold))
                .buttonStyle(.bordered)
                .controlSize(.mini)
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    // MARK: - Chips

    @ViewBuilder
    private var chipsView: some View {
        if let chips = listing.details?.chips, !chips.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(chips, id: \.self) { chip in
                        Text(chip)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(Capsule().fill(Color(.tertiarySystemFill)))
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
}
