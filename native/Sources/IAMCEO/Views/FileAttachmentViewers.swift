import SwiftUI
import PDFKit
import QuickLook
import AVKit
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Attachments

/// One attachment in a message, decision or file. Loads only through the connected daemon with the access code in a header.
/// `compact` is the web chat look (.atv): a 208×148 cover thumbnail for a picture, a name · size chip for anything else.
struct AttachmentPreview: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    var compact = false
    init(attachment: Attachment, compact: Bool = false) { self.attachment = attachment; self.compact = compact }
    var body: some View {
        content.id(attachment.id + String(describing: store.api.map(ObjectIdentifier.init)))
    }
    @ViewBuilder private var content: some View {
        if compact {
            if attachment.isImage {
                AttachmentThumb(attachment: attachment, height: 148).frame(maxWidth: 208)
            } else {
                AttachmentChip(attachment: attachment)
            }
        } else {
            AttachmentView(attachment: attachment)
        }
    }
}

/// The captioned card a message or decision shows (the reader uses `AttachmentGroup`, `FileCard` and the viewers).
private struct AttachmentView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.displayScale) private var displayScale
    let attachment: Attachment
    @State private var data: Data?
    @State private var fileURL: URL?
    @State private var resource: FileResource?
    @State private var image: Image?
    @State private var pixelSize: CGSize = .zero
    @State private var loading = false
    @State private var error: String?
    @State private var showText = false
    @State private var quickLook: URL?

    private var kind: String { attachmentKind(attachment) }
    private var isTextual: Bool { attachment.mime.hasPrefix("text/") || attachment.mime.contains("json") }
    private var displayName: String { attachment.name.isEmpty ? String(localized: "이름 없는 첨부") : attachment.name }

    var body: some View {
        Group {
            if attachment.isImage { imageTile } else { fileCard }
        }
        .quickLookPreview($quickLook)
        .closesForNotification { quickLook = nil }
        .modifier(AttachmentActions(attachment: attachment))
        .task(id: attachment.id) { if attachment.isImage { await load() } }
    }

    // MARK: Image

    private var imageTile: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                if let fileURL { quickLook = fileURL } else { Task { await load() } }
            } label: { imageArea }
                .buttonStyle(.plain)
                .disabled(loading)
                .help(fileURL == nil ? "" : "크게 보기")
                .accessibilityLabel(fileURL == nil ? "\(displayName) 불러오기" : "\(displayName) 크게 보기")
            HStack(spacing: 6) {
                Text(displayName).lineLimit(1).truncationMode(.middle)
                Text(fileSizeText(attachment.size)).monospacedDigit().layoutPriority(1)
                Spacer(minLength: 4)
                if let fileURL {
                    ShareLink(item: fileURL) { Image(systemName: "square.and.arrow.up") }
                        .buttonStyle(.plain).foregroundStyle(CE.ink2)
                        .help("공유·저장")
                        .accessibilityLabel("\(displayName) 공유·저장")
                }
            }
            .font(CEFont.meta).foregroundStyle(CE.ink3)
            .padding(.horizontal, 2)
        }
        .padding(6)
        .fileInset()
        .frame(maxWidth: 420, alignment: .leading)
    }

    @ViewBuilder private var imageArea: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(6), style: .continuous)
        if let image {
            let scale = max(displayScale, 1)
            image.resizable().scaledToFit()
                .frame(maxWidth: pixelSize.width / scale, maxHeight: min(pixelSize.height / scale, 260))
                .clipShape(shape)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        } else {
            ZStack {
                shape.fill(CE.wash.opacity(0.04))
                if loading {
                    ProgressView().controlSize(.small)
                } else if let error {
                    VStack(spacing: 4) {
                        Image(systemName: "photo").foregroundStyle(CE.ink3)
                        Text(error).font(CEFont.meta).foregroundStyle(CE.ink3).multilineTextAlignment(.center)
                        if store.api != nil { Text("눌러서 다시 불러오기").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent) }
                    }
                    .padding(CESpace.m)
                } else if data != nil {
                    VStack(spacing: 4) {
                        Image(systemName: "photo").foregroundStyle(CE.ink3)
                        Text("여기서 그릴 수 없는 형식입니다 · 눌러서 열기").font(CEFont.meta).foregroundStyle(CE.ink3)
                    }
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: 120)
            .contentShape(Rectangle())
        }
    }

    // MARK: Other files

    private var fileCard: some View {
        VStack(alignment: .leading, spacing: CESpace.s) {
            HStack(spacing: 10) {
                Image(systemName: fileKindIcon(kind)).font(CEFont.rowTitle).foregroundStyle(CE.ink3).frame(width: 20)
                VStack(alignment: .leading, spacing: 2) {
                    Text(displayName).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.middle)
                    MetaText([fileSizeText(attachment.size), attachment.mime.isEmpty || attachment.mime == "application/octet-stream" ? nil : attachment.mime])
                }
                Spacer(minLength: 6)
                actions
            }
            if showText, let data {
                AttachmentTextBody(data: data)
                    .foregroundStyle(CE.ink2)
                    .padding(10)
                    .background(CE.isStandard ? Color.black.opacity(0.25) : CE.palette.codeBg, in: RoundedRectangle(cornerRadius: CERadius.r(6), style: .continuous))
            }
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(CEFont.meta).foregroundStyle(CE.attention)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(10)
        .fileInset()
        .frame(maxWidth: 420, alignment: .leading)
    }

    @ViewBuilder private var actions: some View {
        if loading {
            ProgressView().controlSize(.small)
        } else {
            HStack(spacing: 12) {
                if isTextual {
                    Button(showText ? "접기" : "텍스트 보기") {
                        if data == nil { Task { await load(); showText = data != nil } } else { showText.toggle() }
                    }
                }
                Button {
                    Task {
                        await load()
                        if let fileURL { quickLook = fileURL }
                    }
                } label: { Text("열기") }
                .help("원본을 받아 미리 봅니다")
                .accessibilityLabel("\(displayName) 열기")
                AttachmentShareButton(attachment: attachment)
            }
            .buttonStyle(.plain)
            .font(CEFont.meta.weight(.semibold))
            .foregroundStyle(CE.accent)
        }
    }

    // MARK: Loading (authenticated, same origin only)

    private func load() async {
        guard data == nil, !loading else { return }
        guard let api = store.api else {
            error = String(localized: "서버 연결 후 원본을 불러올 수 있습니다.")
            return
        }
        loading = true; defer { loading = false }
        do {
            let loaded = try await FileResources.attachment(attachment, api: api)
            guard store.stillCurrent(api), !Task.isCancelled else { return }
            let result = try await Task.detached(priority: .userInitiated) { try loaded.read() }.value
            guard store.stillCurrent(api), !Task.isCancelled else { return }
            resource = loaded
            let destination = loaded.url
            if attachment.isImage, let decoded = await PreviewImages.image(loaded, maxPixel: 1400) {
                guard store.stillCurrent(api), !Task.isCancelled else { return }
                image = Image(decorative: decoded, scale: 1); pixelSize = CGSize(width: decoded.width, height: decoded.height)
            }
            data = result; fileURL = destination; error = nil
        } catch { self.error = friendlyLoadError(error) }
    }
}

// MARK: - Reader viewers (web components/viewers)

private extension Attachment {
    var displayName: String { name.isEmpty ? String(localized: "이름 없는 첨부") : name }
}

/// One attachment's original, fetched through the connected daemon (access code in a header, same origin only) into a
/// temporary file; pictures are also decoded at preview size.
@MainActor @Observable private final class AttachmentFile {
    let attachment: Attachment
    private(set) var url: URL?
    private(set) var image: Image?
    private(set) var pixelSize: CGSize = .zero
    private(set) var loading = false
    private(set) var progress: Double?
    private var resource: FileResource?
    var error: String?

    init(_ attachment: Attachment) { self.attachment = attachment }

    /// `ready`: 칸이 자리 잡은 뒤에 보인다(읽는 칸에서 연 큰 원본).
    func load(_ store: AppStore, maxPixel: Int = 1400, ready: ContinuousClock.Instant? = nil) async {
        guard !loading else { return }
        guard let api = store.api else {
            error = String(localized: "서버 연결 후 원본을 불러올 수 있습니다.")
            return
        }
        // 며칠 켜 둔 앱에서는 시스템이 오래된 임시 파일을 지웠을 수 있다. 파일이 없으면 다시 받는다.
        if let resource, resource.api === api, FileManager.default.fileExists(atPath: resource.url.path) { return }
        let project = store.selectedProjectID
        loading = true; progress = nil; defer { loading = false }
        do {
            let trackProgress = attachment.mime == "application/pdf" || attachment.mime.hasPrefix("video/") || attachment.mime.hasPrefix("audio/")
                || ["pdf", "mp4", "mov", "m4v", "webm"].contains((attachment.name as NSString).pathExtension.lowercased())
            let report: @Sendable (Double?) -> Void = { [weak self] value in Task { @MainActor in self?.progress = value } }
            let result = try await FileResources.attachment(attachment, api: api, progress: trackProgress ? report : nil)
            guard store.stillCurrent(api, project: project), !Task.isCancelled else { return }
            if attachment.isImage, let decoded = await PreviewImages.image(result, maxPixel: maxPixel) {
                guard store.stillCurrent(api, project: project), !Task.isCancelled else { return }
                image = Image(decorative: decoded, scale: 1); pixelSize = CGSize(width: decoded.width, height: decoded.height)
            }
            await ReaderEntrance.put(ready) { resource = result; url = result.url; error = nil }
        } catch {
            if store.stillCurrent(api, project: project), !Task.isCancelled { self.error = friendlyLoadError(error, what: "파일", verb: "받지") }
        }
    }
}

/// Pictures shown together: Quick Look pages through all of them with the arrow keys (web ImageViewer 이전/다음).
@MainActor @Observable private final class GalleryState {
    var urls: [String: URL] = [:]
    var selected: URL?
}

/// Web .atv[data-large] (a document's attachments, the extras under other viewers): pictures as 320×220 cover tiles
/// (two to a row on iPhone, one alone at full width), every other file as a name · size chip.
struct AttachmentGroup: View {
    @Environment(\.ceWide) private var wide
    let items: [Attachment]
    @State private var gallery = GalleryState()

    var body: some View {
        let images = items.filter(\.isImage)
        let files = items.filter { !$0.isImage }
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                if !images.isEmpty {
                    LazyVGrid(columns: columns(images.count), alignment: .leading, spacing: 8) {
                        ForEach(images) { image in
                            AttachmentThumb(attachment: image, height: tileHeight(images.count), gallery: gallery)
                        }
                    }
                }
                if !files.isEmpty {
                    ChipFlow(spacing: 8) {
                        ForEach(files) { AttachmentChip(attachment: $0) }
                    }
                }
            }
            .quickLookPreview($gallery.selected, in: images.compactMap { gallery.urls[$0.id] })
            .closesForNotification { gallery.selected = nil }
        }
    }

    private func columns(_ count: Int) -> [GridItem] {
        if wide { return [GridItem(.adaptive(minimum: 240, maximum: 320), spacing: 8, alignment: .top)] }
        return count == 1 ? [GridItem(.flexible())] : [GridItem(.flexible(), spacing: 8), GridItem(.flexible())]
    }

    private func tileHeight(_ count: Int) -> CGFloat { wide ? 220 : count == 1 ? 200 : 124 }
}

/// Web .atv-thumb / .vw-gallery__item: a cover-cropped picture on a dark well, radius 12, a ring that brightens on
/// hover. A click opens Quick Look.
private struct AttachmentThumb: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    /// Fixed tile height; nil = the web gallery's 4:3 tile.
    var height: CGFloat?
    /// Shared with the other pictures so Quick Look pages through them; nil = this picture alone.
    var gallery: GalleryState?
    @State private var source: AttachmentFile
    @State private var preview: URL?
    @State private var waited = false
    @State private var hovering = false

    init(attachment: Attachment, height: CGFloat?, gallery: GalleryState? = nil) {
        self.attachment = attachment
        self.height = height
        self.gallery = gallery
        _source = State(initialValue: AttachmentFile(attachment))
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        Button { open() } label: {
            well(shape)
                .overlay {
                    if let image = source.image {
                        image.resizable().scaledToFill().modifier(PictureReveal(active: waited))
                    } else if source.loading {
                        ProgressView().controlSize(.small)
                    } else {
                        VStack(spacing: 4) {
                            Image(systemName: "photo").foregroundStyle(CE.ink3)
                            Text(source.error ?? attachment.displayName)
                                .font(CEFont.caption).foregroundStyle(CE.ink2)
                                .lineSpacing(CELeading.spacing(12, 1.35))
                                .lineLimit(2).multilineTextAlignment(.center)
                        }
                        .padding(10)
                    }
                }
                .clipShape(shape)
                .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(hovering ? 0.28 : 0.1))) }
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(source.loading)
        .ceHover($hovering)
        .help(attachment.displayName)
        .accessibilityLabel(source.url == nil ? "\(attachment.displayName) 불러오기" : "\(attachment.displayName) 크게 보기")
        .quickLookPreview($preview)
        .closesForNotification { preview = nil }
        .modifier(AttachmentActions(attachment: attachment))
        .task(id: attachment.id) { await fetch() }
    }

    @ViewBuilder private func well(_ shape: RoundedRectangle) -> some View {
        if let height {
            shape.fill(CE.setupWell()).frame(maxWidth: .infinity).frame(height: height)
        } else {
            shape.fill(CE.setupWell()).aspectRatio(4 / 3, contentMode: .fit).frame(maxWidth: .infinity)
        }
    }

    private func fetch() async {
        // 이미 받아 둔 사진은 바로 보인다. 기다린 사진만 흐린 데서 선명해진다.
        let began = ContinuousClock.now
        let watch = Task { try? await Task.sleep(until: began + .milliseconds(120)); if !Task.isCancelled { waited = true } }
        await source.load(store, maxPixel: 1000)
        watch.cancel()
        if let url = source.url { gallery?.urls[attachment.id] = url }
    }

    private func open() {
        guard let url = source.url else { Task { await fetch() }; return }
        if let gallery { gallery.selected = url } else { preview = url }
    }
}

/// 기다린 사진이 흐린 색에서 선명해진다. 다 되면 흐림이 0 이라 더 그리는 것이 없다.
private struct PictureReveal: ViewModifier {
    let active: Bool
    @State private var sharp = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func body(content: Content) -> some View {
        let soft = active && !sharp
        content.blur(radius: soft && !reduceMotion ? 16 : 0).opacity(soft ? 0.3 : 1)
            .onAppear { withAnimation(.easeOut(duration: 0.38)) { sharp = true } }
    }
}

/// Web .atv-file: name and size on a quiet rounded chip that lightens on hover. A click opens the original in Quick
/// Look; the context menu saves or shares it.
struct AttachmentChip: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    @State private var source: AttachmentFile
    @State private var preview: URL?
    @State private var hovering = false

    init(attachment: Attachment) {
        self.attachment = attachment
        _source = State(initialValue: AttachmentFile(attachment))
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        Button { Task { await open() } } label: {
            HStack(spacing: 10) {
                Image(systemName: fileKindIcon(attachmentKind(attachment)))
                    .font(.ceSystem(size: 12, weight: .medium)).foregroundStyle(CE.ink3)
                Text(attachment.displayName)
                    .font(isMac ? .ceSystem(size: 13.5, weight: .medium) : CEFont.note.weight(.medium))
                    .foregroundStyle(CE.ink).lineLimit(1).truncationMode(.middle)
                if source.loading {
                    ProgressView().controlSize(.mini)
                } else if source.error != nil {
                    Text("받지 못함").font(sizeFont).foregroundStyle(CE.danger)
                } else {
                    Text(fileSizeText(attachment.size)).font(sizeFont).foregroundStyle(CE.ink2).monospacedDigit()
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 6)
            .frame(minHeight: isMac ? 36 : 44)
            .background(CE.wash.opacity(hovering ? 0.13 : 0.07), in: shape)
            .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(0.1))) }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .ceHover($hovering)
        .help(source.error ?? String(localized: "\(attachment.displayName) 미리 보기"))
        .accessibilityLabel("\(attachment.displayName) \(fileSizeText(attachment.size)) 열기")
        .quickLookPreview($preview)
        .closesForNotification { preview = nil }
        .modifier(AttachmentActions(attachment: attachment))
    }

    private var sizeFont: Font { isMac ? .ceSystem(size: 12.5) : CEFont.meta }

    private func open() async {
        await source.load(store)
        if let url = source.url { preview = url }
    }
}

/// Web .vw-gallery: several pictures in a grid of 4:3 cover tiles (170 minimum), paged through in Quick Look.
struct ImageGallery: View {
    @Environment(\.ceWide) private var wide
    let attachments: [Attachment]
    @State private var gallery = GalleryState()

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: wide ? 170 : 140), spacing: 8, alignment: .top)], alignment: .leading, spacing: 8) {
            ForEach(attachments) { AttachmentThumb(attachment: $0, height: nil, gallery: gallery) }
        }
        .quickLookPreview($gallery.selected, in: attachments.compactMap { gallery.urls[$0.id] })
        .closesForNotification { gallery.selected = nil }
    }
}

/// Web .vw-gallery[data-single]: one picture centred on a dark full-width tile, up to about 68% of the view tall, then
/// a bar with its name · size and 받기 / 공유.
struct SingleImage: View {
    @Environment(AppStore.self) private var store
    @Environment(\.readerViewport) private var viewport
    @Environment(\.displayScale) private var displayScale
    let attachment: Attachment
    @State private var source: AttachmentFile
    @State private var preview: URL?
    @State private var hovering = false
    @State private var width: CGFloat = 0

    init(attachment: Attachment) {
        self.attachment = attachment
        _source = State(initialValue: AttachmentFile(attachment))
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            Button {
                if let url = source.url { preview = url } else { Task { await source.load(store, maxPixel: 2400) } }
            } label: {
                ZStack {
                    if let image = source.image {
                        let size = fitted
                        image.resizable().scaledToFit().frame(width: size.width, height: size.height)
                    } else if source.loading {
                        ProgressView().controlSize(.small)
                    } else {
                        VStack(spacing: 6) {
                            Image(systemName: "photo").font(.ceSystem(size: 18)).foregroundStyle(CE.ink3)
                            if let error = source.error {
                                Text(error).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                                    .multilineTextAlignment(.center)
                                    .fixedSize(horizontal: false, vertical: true)
                                if store.api != nil { Text("눌러서 다시 불러오기").font(CEFont.note.weight(.semibold)).foregroundStyle(CE.accent) }
                            }
                        }
                        .padding(CESpace.l)
                    }
                }
                .frame(maxWidth: .infinity, minHeight: 120)
                .background(CE.setupWell())
                .clipShape(shape)
                .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(hovering ? 0.28 : 0.1))) }
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .disabled(source.loading)
            .ceHover($hovering)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { value in
                if abs(width - value) > 0.5 { width = value }
            }
            .help(source.url == nil ? "" : "크게 보기")
            .accessibilityLabel(source.url == nil ? "\(attachment.displayName) 불러오기" : "\(attachment.displayName) 크게 보기")
            ViewerBar(text: "\(attachment.displayName) · \(fileSizeText(attachment.size))") {
                SaveButton(attachment: attachment, name: attachment.name)
                if let url = source.url {
                    ShareLink(item: url) { Text("공유") }
                        .buttonStyle(ViewerButtonStyle())
                        .accessibilityLabel("\(attachment.displayName) 공유")
                }
            }
        }
        .quickLookPreview($preview)
        .closesForNotification { preview = nil }
        .modifier(AttachmentActions(attachment: attachment))
        .task(id: attachment.id) { await source.load(store, maxPixel: 2400) }
    }

    /// Natural size (never upscaled), narrowed to the tile and capped at min(68% of the view, 720).
    private var fitted: CGSize {
        let scale = max(displayScale, 1)
        let natural = CGSize(width: source.pixelSize.width / scale, height: source.pixelSize.height / scale)
        guard natural.width > 0, natural.height > 0 else { return .zero }
        let cap = viewportLimit(viewport, 0.85, cap: 720)
        var w = width > 0 ? min(natural.width, width) : natural.width
        var h = w * natural.height / natural.width
        if h > cap { h = cap; w = h * natural.width / natural.height }
        return CGSize(width: w, height: h)
    }
}

/// 글 첨부를 펼친 본문. 글자로 바꾸고 나누는 일은 메인 밖에서 하고, 아주 긴 Text 하나는 제대로 그려지지 않으므로 조각마다 Text 하나로 그린다.
struct AttachmentTextBody: View {
    let data: Data
    var spacing: CGFloat = 0
    @State private var chunks: [String]?
    @State private var cut = false
    var body: some View {
        VStack(alignment: .leading, spacing: spacing) {
            if let chunks {
                ForEach(Array(chunks.enumerated()), id: \.offset) { _, chunk in
                    Text(chunk).font(CEFont.mono).lineSpacing(spacing)
                        .textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if cut {
                    Text("앞 10만 자만 보입니다. 전체는 ‘열기’에서 보세요.").font(CEFont.meta).foregroundStyle(CE.ink2)
                        .fixedSize(horizontal: false, vertical: true).padding(.top, 8)
                }
            } else { ProgressView().controlSize(.small) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: data.count) {
            let source = data
            let made = await Task.detached(priority: .userInitiated) { (AttachmentText.chunks(source), AttachmentText.isCut(source)) }.value
            if !Task.isCancelled { (chunks, cut) = made }
        }
    }
}

enum AttachmentText {
    /// 펼쳐 보이는 글자 수. 나머지는 '열기'로 본다.
    static let limit = 100_000
    /// 한 줄이 아주 긴 글(줄바꿈 없는 JSON)도 한 조각이 이보다 길지 않게 나눈다.
    static let chunkLimit = 8_000
    static func isCut(_ data: Data) -> Bool { data.count > limit && String(decoding: data, as: UTF8.self).count > limit }
    static func chunks(_ data: Data) -> [String] {
        let text = String(String(decoding: data, as: UTF8.self).prefix(limit))
        // 200줄 조각은 자료 미리보기와 같은 규칙이다. 그 줄 수 한도(5,000줄)에 걸리지 않게 줄을 직접 묶는다.
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        return stride(from: 0, to: lines.count, by: LocalTextPreview.chunkLines).flatMap { start -> [String] in
            let part = lines[start..<min(start + LocalTextPreview.chunkLines, lines.count)]
            // 빈 줄로 끝나는 조각도 그 줄의 높이를 지킨다.
            var rest = Substring(part.joined(separator: "\n") + (part.last?.isEmpty == true ? " " : ""))
            var pieces: [String] = []
            while rest.count > chunkLimit {
                let head = rest.prefix(chunkLimit)
                // 될 수 있으면 줄 끝에서 자른다.
                if let end = head.lastIndex(of: "\n") { pieces.append(String(rest[..<end])); rest = rest[rest.index(after: end)...] }
                else { pieces.append(String(head)); rest = rest[head.endIndex...] }
            }
            pieces.append(String(rest))
            return pieces
        }
    }
}

/// Web .vw-card: name (wraps to two lines) and size · type on a quiet card, the actions on the right as .vw-btn.
struct FileCard: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    @State private var source: AttachmentFile
    @State private var preview: URL?
    @State private var text: Data?
    @State private var showText = false

    init(attachment: Attachment) {
        self.attachment = attachment
        _source = State(initialValue: AttachmentFile(attachment))
    }

    private var isTextual: Bool { attachment.mime.hasPrefix("text/") || attachment.mime.contains("json") }
    private var meta: String {
        let mime = attachment.mime.isEmpty || attachment.mime == "application/octet-stream" ? nil : attachment.mime
        return [fileSizeText(attachment.size), mime].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        VStack(alignment: .leading, spacing: 10) {
            // 이름이 140pt 도 못 받으면(iPhone, 큰 글자, 단추 넷) 단추를 이름 아래로 내린다.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 12) {
                    title.frame(minWidth: 140, idealWidth: 140, maxWidth: .infinity, alignment: .leading)
                    if source.loading { ProgressView().controlSize(.small) }
                    HStack(spacing: 6) { actions }.fixedSize().disabled(source.loading)
                }
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 12) {
                        title.frame(maxWidth: .infinity, alignment: .leading)
                        if source.loading { ProgressView().controlSize(.small) }
                    }
                    ChipFlow(spacing: 6) { actions }.disabled(source.loading)
                }
            }
            if showText, let text {
                AttachmentTextBody(data: text, spacing: CELeading.spacing(12.5, 1.5))
                    .foregroundStyle(CE.ink2)
                    .padding(12)
                    .recessed(radius: 10, opacity: 0.55)
            }
            if let error = source.error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(CEFont.note).foregroundStyle(CE.danger)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(CE.wash.opacity(0.05), in: shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.line)) }
        .quickLookPreview($preview)
        .closesForNotification { preview = nil }
        .modifier(AttachmentActions(attachment: attachment))
    }

    private var title: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(attachment.displayName)
                .font(CEFont.rowTitle).foregroundStyle(CE.ink)
                .lineSpacing(CELeading.spacing(14.5, 1.35))
                .lineLimit(2).truncationMode(.middle)
                .fixedSize(horizontal: false, vertical: true)
            Text(meta).font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit().lineLimit(1)
        }
    }

    @ViewBuilder private var actions: some View {
        if isTextual {
            Button(showText ? "접기" : "텍스트 보기") { Task { await toggleText() } }
                .buttonStyle(ViewerButtonStyle(on: showText))
        }
        Button("열기") { Task { await open() } }
            .buttonStyle(ViewerButtonStyle())
            .help("원본을 받아 미리 봅니다")
            .accessibilityLabel("\(attachment.displayName) 열기")
        SaveButton(attachment: attachment, name: attachment.name)
        AttachmentShareButton(attachment: attachment)
    }

    private func open() async {
        await source.load(store)
        if let url = source.url { preview = url }
    }

    private func toggleText() async {
        if showText { showText = false; return }
        await source.load(store)
        if text == nil, let url = source.url {
            text = await Task.detached(priority: .userInitiated) { try? Data(contentsOf: url) }.value
        }
        showText = text != nil
    }
}

/// Web PdfViewer: a bar (name · size, 열기, 받기), then the pages in a frame min(78% of the view, 900) tall on #2a2838.
struct PDFBlock: View {
    @Environment(AppStore.self) private var store
    @Environment(\.readerViewport) private var viewport
    @Environment(\.readerReady) private var ready
    let attachment: Attachment
    @State private var source: AttachmentFile
    @State private var preview: URL?

    init(attachment: Attachment) {
        self.attachment = attachment
        _source = State(initialValue: AttachmentFile(attachment))
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            ViewerBar(text: "\(attachment.displayName) · \(fileSizeText(attachment.size))") {
                if let url = source.url {
                    Button("열기") { preview = url }
                        .buttonStyle(ViewerButtonStyle())
                        .help("Quick Look으로 엽니다")
                }
                SaveButton(attachment: attachment, name: attachment.name)
            }
            if let url = source.url {
                PDFPreview(url: url)
                    .frame(maxWidth: .infinity)
                    .frame(height: viewportLimit(viewport, 0.95, cap: 900, floor: 360))
                    .background(CE.isStandard ? Color(hex: 0x2A2838) : CE.surfaceAlt)
                    .clipShape(shape)
                    .overlay { shape.strokeBorder(CE.setupRim(CE.line)) }
                    .accessibilityLabel("\(attachment.displayName) 미리보기")
            } else if let error = source.error {
                HStack(spacing: 10) {
                    ViewerNote(text: error, bad: true)
                    if store.api != nil {
                        Button("다시 시도") { Task { await source.load(store) } }.buttonStyle(ViewerButtonStyle())
                    }
                }
            } else {
                FileDownloadStatus(title: String(localized: "PDF를 받는 중입니다"), progress: source.progress)
            }
        }
        .quickLookPreview($preview)
        .closesForNotification { preview = nil }
        .modifier(AttachmentActions(attachment: attachment))
        .task(id: attachment.id) { await source.load(store, ready: ready) }
    }
}

// Reference AVKit's native classes directly: the SwiftUI overlay's player metadata can fail to initialize on macOS.
#if os(macOS)
@MainActor
struct MediaPlayerView: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> AVPlayerView {
        let view = AVPlayerView()
        view.controlsStyle = .inline
        view.player = player
        return view
    }

    func updateNSView(_ view: AVPlayerView, context: Context) {
        if view.player !== player {
            view.player?.pause()
            view.player = player
        }
    }

    static func dismantleNSView(_ view: AVPlayerView, coordinator: ()) {
        view.player?.pause()
        view.player = nil
    }
}
#else
@MainActor
struct MediaPlayerView: UIViewControllerRepresentable {
    let player: AVPlayer

    func makeUIViewController(context: Context) -> AVPlayerViewController {
        let controller = AVPlayerViewController()
        controller.showsPlaybackControls = true
        controller.player = player
        return controller
    }

    func updateUIViewController(_ controller: AVPlayerViewController, context: Context) {
        if controller.player !== player {
            controller.player?.pause()
            controller.player = player
        }
    }

    static func dismantleUIViewController(_ controller: AVPlayerViewController, coordinator: ()) {
        controller.player?.pause()
        controller.player = nil
    }
}
#endif

/// Web MediaViewer: video full width up to min(68% of the view, 720) on black, or an audio strip, then a bar with the
/// name · size and 받기.
struct MediaBlock: View {
    @Environment(AppStore.self) private var store
    @Environment(\.readerViewport) private var viewport
    @Environment(\.readerReady) private var ready
    let attachment: Attachment
    let video: Bool
    @State private var source: AttachmentFile
    @State private var player: AVPlayer?
    @State private var audio: AudioModel?
    @State private var aspect: CGFloat = 16 / 9
    @State private var unplayable = false
    @State private var width: CGFloat = 0

    init(attachment: Attachment, video: Bool) {
        self.attachment = attachment
        self.video = video
        _source = State(initialValue: AttachmentFile(attachment))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if unplayable {
                ViewerNote(text: String(localized: "여기서 재생할 수 없는 형식입니다. 받아서 열어 주세요."), bad: true)
            } else if let player, video {
                MediaPlayerView(player: player)
                    .frame(maxWidth: .infinity)
                    .frame(height: videoHeight)
                    .background(Color.black)
                    .clipShape(RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous))
                    .accessibilityLabel("\(attachment.displayName) 영상")
            } else if let audio {
                AudioStrip(model: audio, name: attachment.displayName)
            } else if let error = source.error {
                HStack(spacing: 10) {
                    ViewerNote(text: error, bad: true)
                    if store.api != nil {
                        Button("다시 시도") { Task { await prepare() } }.buttonStyle(ViewerButtonStyle())
                    }
                }
            } else {
                FileDownloadStatus(title: video ? String(localized: "영상을 받는 중입니다") : String(localized: "오디오를 받는 중입니다"), progress: source.progress)
            }
            ViewerBar(text: "\(attachment.displayName) · \(fileSizeText(attachment.size))") {
                SaveButton(attachment: attachment, name: attachment.name)
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { value in
            if abs(width - value) > 0.5 { width = value }
        }
        .task(id: attachment.id) { await prepare() }
        .onDisappear { MediaSound.finish(player); audio?.stop() }
        .onAppear { if let player { MediaSound.track(player) }; if let audio { MediaSound.track(audio.player) } }
        .modifier(AttachmentActions(attachment: attachment))
    }

    private var videoHeight: CGFloat {
        let cap = viewportLimit(viewport, 0.85, cap: 720)
        guard width > 0, aspect > 0 else { return min(cap, 360) }
        return min(cap, width / aspect)
    }

    private func prepare() async {
        await source.load(store, ready: ready)
        guard let url = source.url else { return }
        let asset = AVURLAsset(url: url)
        if let playable = try? await asset.load(.isPlayable), !playable { unplayable = true; return }
        if video {
            if let track = try? await asset.loadTracks(withMediaType: .video).first,
               let loaded = try? await track.load(.naturalSize, .preferredTransform) {
                let rect = CGRect(origin: .zero, size: loaded.0).applying(loaded.1)
                if rect.width != 0, rect.height != 0 { aspect = abs(rect.width / rect.height) }
            }
            if player == nil { let made = AVPlayer(url: url); MediaSound.track(made); player = made }
        } else if audio == nil {
            audio = AudioModel(url: url)
        }
    }
}

/// Inline audio player state (play/pause, position, length).
@MainActor @Observable private final class AudioModel {
    let player: AVPlayer
    var playing = false
    var position: Double = 0
    var duration: Double = 0
    @ObservationIgnored private var observer: Any?

    init(url: URL) {
        player = AVPlayer(url: url)
        MediaSound.track(player)
        // Also fires when playback starts, stops or jumps, so `playing` follows the end of the track.
        observer = player.addPeriodicTimeObserver(forInterval: CMTime(seconds: 0.25, preferredTimescale: 600), queue: .main) { [weak self] time in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.position = time.seconds.isFinite ? time.seconds : 0
                self.playing = self.player.rate != 0
            }
        }
        Task { [weak self] in
            let seconds = (try? await AVURLAsset(url: url).load(.duration))?.seconds ?? 0
            self?.duration = seconds.isFinite ? seconds : 0
        }
    }

    func toggle() {
        if playing {
            player.pause()
            playing = false
        } else {
            if duration > 0, position >= duration - 0.05 { seek(to: 0) }
            player.play()
            playing = true
        }
    }

    func seek(to seconds: Double) {
        player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600))
        position = seconds
    }

    func stop() {
        MediaSound.finish(player)
        playing = false
    }
}

/// Web <audio controls>: one 48pt strip with play/pause, the position and the time.
private struct AudioStrip: View {
    let model: AudioModel
    let name: String

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        HStack(spacing: 10) {
            Button { model.toggle() } label: {
                Image(systemName: model.playing ? "pause.fill" : "play.fill")
                    .font(.ceSystem(size: 13, weight: .semibold))
                    .foregroundStyle(CE.ink)
                    .frame(width: 32, height: 32)
                    .background(CE.wash.opacity(0.1), in: Circle())
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(model.playing ? "\(name) 일시 정지" : "\(name) 재생")
            Slider(value: Binding(get: { model.position }, set: { model.seek(to: $0) }), in: 0...max(model.duration, 0.1))
                .tint(CE.accent)
                .controlSize(.small)
                .accessibilityLabel("재생 위치")
            Text("\(clock(model.position)) / \(clock(model.duration))")
                .font(isMac ? .ceSystem(size: 13) : CEFont.secondary).foregroundStyle(CE.ink2).monospacedDigit()
                .fixedSize()
        }
        .padding(.leading, 2).padding(.trailing, 14)
        .frame(minHeight: 48)
        .background(CE.wash.opacity(0.05), in: shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.line)) }
    }

    private func clock(_ seconds: Double) -> String {
        let total = Int(seconds.rounded(.down))
        return String(format: "%d:%02d", total / 60, total % 60)
    }
}

/// 받기 (web DownloadLink): the original fetched with the access code in a header, then the Mac save panel (iPhone:
/// the system share sheet, including Save to Files). Without an attachment it saves the given text instead.
struct SaveButton: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment?
    var text: String? = nil
    let name: String
    var label = String(localized: "받기")
    @State private var busy = false
    @State private var failure: String?
    @State private var shareResource: FileResource?
    @State private var progress: Double?

    var body: some View {
        Button { Task { await save() } } label: { Text(busy ? progress.map { String(localized: "받는 중 \(Int($0 * 100))%") } ?? String(localized: "받는 중") : label) }
            .buttonStyle(ViewerButtonStyle())
            .disabled(busy || unavailable != nil)
            .help(unavailable ?? (isMac ? String(localized: "원본을 내려받아 저장합니다") : String(localized: "원본을 열어 저장하거나 공유합니다")))
            .accessibilityLabel("\(name) \(label)")
            .modifier(ResourceSharing(resource: $shareResource))
            .alert("받지 못했습니다", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
                Button(String(localized: "alert.ok", defaultValue: "확인"), role: .cancel) {}
            } message: {
                Text(failure ?? "")
            }
    }

    private var unavailable: String? {
        guard attachment != nil, store.api == nil else { return nil }
        return String(localized: "서버에 연결되면 받을 수 있습니다.")
    }

    private func save() async {
        busy = true; progress = nil
        defer { busy = false }
        let api = store.api, project = store.selectedProjectID
        do {
            let resource: FileResource
            if let attachment {
                guard let api else { return }
                resource = try await FileResources.attachment(attachment, api: api, progress: { value in
                    Task { @MainActor in progress = value }
                })
            } else { resource = try FileResource(api: api, data: Data((text ?? "").utf8), name: name) }
            guard store.stillCurrent(api, project: project) else { return }
            #if os(macOS)
            try await saveWithPanel(resource.read(), name: name)
            #else
            shareResource = resource
            #endif
        } catch {
            if (error as? CocoaError)?.code == .userCancelled || error is CancellationError { return }
            failure = friendlyLoadError(error, what: "파일", verb: "받지")
        }
    }
}

#if os(macOS)
/// Mac 받기: the save panel, like a browser download.
@MainActor func saveWithPanel(_ data: Data, name: String) async throws {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = name.isEmpty ? "attachment" : URL(fileURLWithPath: name).lastPathComponent
    panel.canCreateDirectories = true
    let response = await withCheckedContinuation { (continuation: CheckedContinuation<NSApplication.ModalResponse, Never>) in
        panel.begin { continuation.resume(returning: $0) }
    }
    guard response == .OK, let url = panel.url else { return }
    try data.write(to: url, options: .atomic)
}
#endif

/// Web .vw-bar: the viewer's facts on the left (13 at 1.4, ink-2, tabular), its .vw-btn actions on the right; when
/// both do not fit on one line the actions wrap under the text (gap 6 12).
struct ViewerBar<Actions: View>: View {
    let text: String
    @ViewBuilder var actions: Actions

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 12) {
                label.fixedSize()
                Spacer(minLength: 0)
                HStack(spacing: 6) { actions }.fixedSize()
            }
            VStack(alignment: .leading, spacing: 6) {
                label.fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 6) { actions }.fixedSize()
            }
        }
    }

    private var label: some View {
        Text(text)
            .font(isMac ? .ceSystem(size: 13) : CEFont.secondary).foregroundStyle(CE.ink2).monospacedDigit()
            .lineSpacing(CELeading.spacing(13, 1.4))
    }
}

/// Web .vw-note: a loading or failure line in a viewer (14 at 1.5, ink-2; failures in the danger colour).
struct ViewerNote: View {
    let text: String
    var bad = false
    var loading = false
    /// A failure the viewer can try again from the same place (A-78).
    var retry: (() -> Void)? = nil
    @Environment(\.readerReady) private var ready
    /// 칸에서 금방 읽히는 본문에는 '읽는 중'을 비치지 않는다.
    @State private var late = false

    var body: some View {
        HStack(spacing: 8) {
            if loading { ProgressView().controlSize(.small) }
            Text(text)
                .font(isMac ? .ceSystem(size: 14) : CEFont.note)
                .foregroundStyle(bad ? CE.danger : CE.ink2)
                .lineSpacing(CELeading.spacing(14, 1.5))
                .fixedSize(horizontal: false, vertical: true)
            if let retry {
                Spacer(minLength: 8)
                Button("다시 시도", action: retry).buttonStyle(ViewerButtonStyle()).fixedSize()
            }
        }
        .padding(.vertical, 14).padding(.horizontal, 2)
        .opacity(loading && ready != nil && !late ? 0 : 1)
        .accessibilityElement(children: .combine)
        .task(id: loading) {
            guard loading, ready != nil else { return }
            do { try await Task.sleep(for: ReaderEntrance.length) } catch { return }
            withAnimation(CEMotion.fade) { late = true }
        }
    }
}

/// Mirrors the server's fileKindOf for an attachment name/mime.
private func attachmentKind(_ attachment: Attachment) -> String {
    let ext = (attachment.name as NSString).pathExtension.lowercased()
    let mime = attachment.mime.lowercased()
    if ["md", "markdown"].contains(ext) { return "document" }
    if ["html", "htm"].contains(ext) { return "artifact" }
    if ext == "pdf" || mime == "application/pdf" { return "pdf" }
    if ["csv", "tsv"].contains(ext) { return "table" }
    if codeExtensions.contains(ext) { return "code" }
    if ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "heic", "heif", "tif", "tiff"].contains(ext) || mime.hasPrefix("image/") { return "image" }
    if ["mp4", "mov", "webm", "m4v", "mkv", "avi"].contains(ext) || mime.hasPrefix("video/") { return "video" }
    if ["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"].contains(ext) || mime.hasPrefix("audio/") { return "audio" }
    if mime == "text/html" { return "artifact" }
    if mime == "text/csv" || mime == "text/tab-separated-values" { return "table" }
    if mime.hasPrefix("text/") || mime == "application/json" { return "code" }
    return "file"
}

private let codeExtensions: Set<String> = ["json", "jsonl", "ndjson", "txt", "log", "yaml", "yml", "toml", "xml", "ini", "conf", "sh", "bash", "zsh", "js", "jsx", "mjs", "cjs", "ts", "tsx", "py", "rb", "go", "rs", "java", "kt", "swift", "c", "h", "cc", "cpp", "hpp", "cs", "php", "sql", "css", "scss", "diff", "patch"]

/// The attachment is the file itself (web `matches`): images by flag, everything else by name/mime.
func attachmentMatches(_ attachment: Attachment, kind: String) -> Bool {
    kind == "image" ? attachment.isImage : attachmentKind(attachment) == kind
}

#if os(macOS)
private struct PDFPreview: NSViewRepresentable {
    let url: URL
    func makeNSView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.backgroundColor = .clear
        view.document = PDFDocument(url: url)
        return view
    }
    func updateNSView(_ nsView: PDFView, context: Context) {}
}
#else
private struct PDFPreview: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView()
        view.autoScales = true
        view.displayMode = .singlePageContinuous
        view.backgroundColor = .clear
        view.document = PDFDocument(url: url)
        return view
    }
    func updateUIView(_ uiView: PDFView, context: Context) {}
}
#endif

private struct FileDownloadStatus: View {
    let title: String
    let progress: Double?
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let progress {
                ProgressView(value: progress).accessibilityLabel(title)
                Text("\(title) · \(Int(progress * 100))%").font(CEFont.meta)
            } else { ViewerNote(text: title, loading: true) }
        }
    }
}

/// Menu visibility never depends on whether the bytes have already arrived.
private struct AttachmentActions: ViewModifier {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    @State private var resource: FileResource?
    @State private var sharing: FileResource?
    @State private var preview: URL?
    @State private var failure: String?
    @State private var busy = false
    @State private var progress: Double?
    func body(content: Content) -> some View {
        content.contextMenu {
            Button("열기") { Task { await perform(share: false, save: false) } }
            Button("공유") { Task { await perform(share: true, save: false) } }
            Button("저장") { Task { await perform(share: true, save: true) } }
            Button("이름 복사") { copyToPasteboard(attachment.displayName) }
        }
        .overlay(alignment: .bottomLeading) {
            if busy { FileDownloadStatus(title: String(localized: "파일을 받는 중입니다"), progress: progress).padding(8).background(CE.bg) }
        }
        .quickLookPreview($preview)
        .closesForNotification { preview = nil }
        .modifier(ResourceSharing(resource: $sharing))
        .alert("파일을 받지 못했습니다", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button(String(localized: "alert.ok", defaultValue: "확인"), role: .cancel) {}
        } message: { Text(failure ?? "") }
    }
    private func perform(share: Bool, save: Bool) async {
        guard !busy, let api = store.api else { return }
        busy = true; progress = nil; defer { busy = false }
        let project = store.selectedProjectID
        do {
            let loaded = try await FileResources.attachment(attachment, api: api, progress: { value in
                Task { @MainActor in progress = value }
            })
            guard store.stillCurrent(api, project: project) else { return }
            resource = loaded
            #if os(macOS)
            if save { try await saveWithPanel(loaded.read(), name: attachment.name); return }
            #endif
            if share { sharing = loaded } else { preview = loaded.url }
        } catch { failure = friendlyLoadError(error, what: "파일", verb: "받지") }
    }
}

private struct AttachmentShareButton: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    @State private var sharing: FileResource?
    @State private var failure: String?
    @State private var busy = false
    @State private var progress: Double?
    var body: some View {
        Button(busy ? progress.map { "받는 중 \(Int($0 * 100))%" } ?? "받는 중" : "공유") {
            Task {
                guard let api = store.api else { return }
                let project = store.selectedProjectID
                busy = true; progress = nil; defer { busy = false }
                do {
                    let loaded = try await FileResources.attachment(attachment, api: api, progress: { value in
                        Task { @MainActor in progress = value }
                    })
                    guard store.stillCurrent(api, project: project) else { return }
                    sharing = loaded
                } catch { failure = friendlyLoadError(error, what: "파일", verb: "받지") }
            }
        }
        .buttonStyle(ViewerButtonStyle()).disabled(busy || store.api == nil)
        .modifier(ResourceSharing(resource: $sharing))
        .alert("파일을 받지 못했습니다", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button(String(localized: "alert.ok", defaultValue: "확인"), role: .cancel) {}
        } message: { Text(failure ?? "") }
    }
}

struct ResourceSharing: ViewModifier {
    @Environment(AppStore.self) private var store
    @Binding var resource: FileResource?
    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { resource != nil }, set: { if !$0 { resource = nil } })) {
            if let resource { FileActivitySheet(url: resource.url) }
        }
        .closesForNotification { resource = nil }
        .onChange(of: store.api.map(ObjectIdentifier.init)) { _, _ in resource = nil }
        .onChange(of: store.selectedProjectID) { _, _ in resource = nil }
    }
}
#if os(iOS)
private struct FileActivitySheet: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = controller.view
        controller.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
        return controller
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
#else
private struct FileActivitySheet: View {
    @Environment(\.dismiss) private var dismiss
    let url: URL
    // Mac 시트는 닫는 버튼(Esc)이 없으면 창 전체를 막은 채 닫을 수 없다.
    var body: some View {
        CESheet(String(localized: "공유"), subtitle: url.lastPathComponent, icon: "square.and.arrow.up", width: 360) {
            ShareLink(item: url) { Label("공유", systemImage: "square.and.arrow.up") }
        } footer: {
            Button("닫기") { dismiss() }.ceSecondaryButton()
        }
    }
}
#endif
