import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// 작은 글: Mac 은 웹 12.5, iPhone 은 보조 글 한 단계(13)로 모은다.
var smallFont: Font { isMac ? CEFont.meta : CEFont.note }

/// 보통 결재가 아닌 카드의 종류 이름.
func decisionKindLabel(_ decision: Decision) -> String? {
    decision.kind == "usage_limit" ? String(localized: "사용 한도") : decision.isToolPermission ? String(localized: "도구 승인") : nil
}

func confirmBarID(_ decisionID: String) -> String { "confirm-\(decisionID)" }

// MARK: - Small pieces

/// Web .ibx-more: a focus-coloured text toggle with a turning chevron; it brightens to ink on hover.
struct DisclosureLink: View {
    let title: String
    let expanded: Bool
    var accessibilityLabel: String? = nil
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                Image(systemName: "chevron.down").font(.ceSystem(size: 10, weight: .semibold))
                    .rotationEffect(.degrees(expanded ? 180 : 0))
            }
            .font(isMac ? .ceSystem(size: 13.5, weight: .semibold) : CEFont.note.weight(.semibold))
            .foregroundStyle(hovering ? CE.ink : CE.accent)
            .frame(minHeight: isMac ? 30 : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityLabel(accessibilityLabel ?? title)
    }
}

/// Decision images as the web's thumbnails (.ibx-thumb): one height (128, 112 on iPhone), each at its own shape,
/// radius 12 with a faint ring, side by side and scrolling sideways when there are many. A click opens the picture large; the others follow from there.
struct ImageStrip: View {
    let images: [Attachment]
    @State private var gallery = PhotoGallery()
    var body: some View {
        ScrollViewReader { strip in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 8) {
                    ForEach(images) { image in
                        if image.isImage {
                            DecisionThumb(attachment: image, gallery: gallery)
                        } else {
                            AttachmentPreview(attachment: image).frame(width: 260)
                        }
                    }
                }
            }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            // 크게 보며 넘긴 사진을 줄에서도 따라가, 닫으면 마지막에 본 사진이 보인다.
            .onChange(of: gallery.seen) { _, id in if let id { strip.scrollTo(id) } }
        }
        .photoGallery(gallery, items: images)
    }
}

private struct DecisionThumb: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    let gallery: PhotoGallery
    @State private var image: Image?
    @State private var pixelSize: CGSize = .zero
    @State private var fileURL: URL?
    /// 받아 둔 원본. 공용 캐시가 같은 그림을 다시 내려받지 않게 하고, 놓으면 임시 파일도 지워진다.
    @State private var resource: FileResource?
    @State private var loading = false
    @State private var failure: String?
    /// 눌러서 원본을 받다가 실패한 까닭. 그림 자리에는 적을 곳이 없다.
    @State private var originalFailure: String?
    @State private var hovering = false

    private var height: CGFloat { isMac ? 128 : 112 }
    private var name: String { attachment.name.isEmpty ? String(localized: "이름 없는 그림") : attachment.name }
    /// The image's own shape at the thumbnail height, kept within sensible bounds.
    private var width: CGFloat {
        guard pixelSize.width > 0, pixelSize.height > 0 else { return height }
        return min(max(height * pixelSize.width / pixelSize.height, 72), 360)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        Button {
            // iPhone 은 줄인 그림으로 바로 열고, 원본은 크게 보는 화면이 받는다.
            if !isMac || fileURL != nil { gallery.open(attachment.id) } else {
                Task {
                    await load(original: true)
                    if fileURL != nil { gallery.open(attachment.id) } else { originalFailure = failure }
                }
            }
        } label: {
            Group {
                if let image {
                    image.resizable().scaledToFill().frame(width: width, height: height)
                        .overlay { if loading { ProgressView().controlSize(.small).padding(8).background(.regularMaterial, in: Circle()) } }
                } else {
                    ZStack {
                        CE.wash.opacity(0.04)
                        if loading {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "photo").font(.ceSystem(size: 18)).foregroundStyle(CE.ink3)
                        }
                    }
                    .frame(width: height, height: height)
                }
            }
            .clipShape(shape)
            .overlay { if !CE.borderless { shape.strokeBorder(CE.wash.opacity(hovering ? 0.22 : 0.12)) } }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(isMac && loading)
        .onHover { hovering = $0 }
        .help(failure ?? String(localized: "\(name) 크게 보기"))
        .accessibilityLabel("\(name) 크게 보기")
        .originalFailureAlert($originalFailure)
        .closesForNotification { originalFailure = nil }
        .task(id: attachment.id) { await load() }
        // 작은 그림을 받지 못했어도 크게 보면서 받았을 수 있다.
        .onChange(of: gallery.isOpen) { _, open in if !open, image == nil { Task { await load() } } }
    }

    /// Same authenticated download as the attachment tiles; the original is kept in a temporary file for Quick Look.
    /// iPhone 은 줄인 그림만 먼저 받고, 누르면 원본을 받는다.
    private func load(original: Bool = false) async {
        guard fileURL == nil, !loading, original || image == nil else { return }
        guard let api = store.api else {
            failure = String(localized: "서버 연결 후 원본을 불러올 수 있습니다.")
            return
        }
        loading = true
        defer { loading = false }
        do {
            if !isMac, !original, let small = try await Thumbnails.shared.image(attachment, api: api, width: .chat, maxPixel: 900) {
                image = Image(decorative: small, scale: 1); pixelSize = CGSize(width: small.width, height: small.height)
                gallery.keep(attachment.id, picture: small)
                failure = nil
                return
            }
            // 카드가 다시 만들어질 때마다 원본을 새로 받아 새 임시 폴더에 쌓지 않도록, 한도가 있는 공용 캐시를 쓴다.
            let loaded = try await FileResources.attachment(attachment, api: api)
            // 디코드는 메인 밖에서 한다.
            let decoded = await PreviewImages.image(loaded, maxPixel: 900)
            if let decoded {
                image = Image(decorative: decoded, scale: 1); pixelSize = CGSize(width: decoded.width, height: decoded.height)
            }
            resource = loaded; fileURL = loaded.url
            gallery.keep(attachment.id, picture: decoded, file: loaded)
            failure = nil
        } catch {
            failure = friendlyLoadError(error, what: "첨부")
        }
    }
}

/// Web .ibx-file: "자료 보기: 제목" opens the file in 자료 (14 / 500 in the focus colour, white .05 well, ring .1).
struct FileChip: View {
    let title: String?
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
        Button(action: action) {
            HStack(spacing: 7) {
                Image(systemName: "doc.text").font(.ceSystem(size: 14, weight: .medium))
                Text(title.map { "자료 보기: \($0)" } ?? "자료 보기").lineLimit(1).truncationMode(.middle)
            }
            .font(isMac ? .ceSystem(size: 14, weight: .medium) : CEFont.body.weight(.medium)).foregroundStyle(CE.accent)
            .padding(.leading, 11).padding(.trailing, 14)
            .frame(minHeight: isMac ? 36 : 44)
            .background(CE.borderless ? CE.controlFill : CE.wash.opacity(hovering ? 0.09 : 0.05), in: shape)
            .overlay { if !CE.borderless { shape.strokeBorder(CE.wash.opacity(0.1)) } }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help("자료 화면에서 엽니다")
    }
}

struct FlashRing: View {
    let on: Bool
    var radius: CGFloat = CERadius.plate
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        // 깔끔: 테두리 대신 카드가 잠깐 짙어진다.
        Group { if CE.borderless { shape.fill(CE.wash.opacity(0.08)) } else { shape.strokeBorder(CE.accent, lineWidth: 2) } }
            .opacity(on ? 1 : 0)
            .animation(.easeOut(duration: 0.35), value: on)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// Shared with 홈 (the todo completion editor).
struct ErrorLine: View {
    let text: String
    var body: some View {
        // Web .ibx-error: 13.5 at 1.45, danger. Raw server/CLI text reads as plain Korean (friendlyError).
        Label(friendlyError(text), systemImage: "exclamationmark.circle")
            .font(CEFont.note).foregroundStyle(CE.danger).lineSpacing(CELeading.note)
            .fixedSize(horizontal: false, vertical: true)
    }
}
