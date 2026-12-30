import SwiftUI
import QuickLook

/// 함께 보이는 사진 묶음(한 카드·한 메시지·한 자료). 하나를 누르면 크게 열리고, 그 자리에서 앞뒤 사진으로 넘긴다.
/// iPhone 은 PhotoViewer, Mac 은 Quick Look 의 화살표를 쓴다.
@MainActor @Observable final class PhotoGallery {
    struct Opening: Identifiable, Equatable { let id: String }

    /// 마지막으로 크게 본 사진. 가로로 늘어선 줄이 이 사진이 보이게 움직인다.
    private(set) var seen: String?
    /// iPhone 에서 크게 연 사진.
    fileprivate(set) var opening: Opening?
    /// Mac 의 Quick Look 이 보고 있는 파일.
    fileprivate var selected: URL?
    /// 받아 둔 원본. 쥐고 있는 동안 임시 파일이 지워지지 않는다.
    fileprivate private(set) var files: [String: FileResource] = [:]
    /// 작은 칸이 이미 보이고 있는 그림. 크게 열자마자 보인다.
    @ObservationIgnored fileprivate private(set) var held: [String: CGImage] = [:]

    var isOpen: Bool { opening != nil || selected != nil }

    /// 작은 칸이 받은 것을 알려 둔다.
    func keep(_ id: String, picture: CGImage?, file: FileResource? = nil) {
        if let picture { held[id] = picture }
        if let file, files[id] !== file { files[id] = file }
    }

    /// Mac 은 이 사진의 원본을 받아 둔 뒤에 부른다.
    func open(_ id: String) {
        if isMac { selected = files[id]?.url } else { set(Opening(id: id)) }
        seen = id
    }

    func close() {
        selected = nil
        if opening != nil { set(nil) }
    }

    fileprivate func see(_ id: String) { if seen != id { seen = id } }

    /// 나타나고 사라지는 움직임은 PhotoViewer 가 스스로 그린다.
    private func set(_ next: Opening?) {
        var still = Transaction(); still.disablesAnimations = true
        withTransaction(still) { opening = next }
    }
}

extension View {
    /// 사진 묶음을 크게 여는 자리. 묶음 바깥에 한 번만 붙인다. 사진이 아닌 첨부는 넘기는 차례에 들지 않는다.
    func photoGallery(_ gallery: PhotoGallery, items: [Attachment]) -> some View {
        modifier(PhotoGalleryPresenter(gallery: gallery, photos: PhotoPaging.photos(in: items)))
    }
}

private struct PhotoGalleryPresenter: ViewModifier {
    @Environment(AppStore.self) private var store
    @Bindable var gallery: PhotoGallery
    let photos: [Attachment]

    #if os(iOS)
    func body(content: Content) -> some View {
        content
            .fullScreenCover(item: $gallery.opening) { opening in
                PhotoViewer(set: set(from: opening.id), onSee: gallery.see) { gallery.close() }
            }
            .closesForNotification { gallery.close() }
    }

    private func set(from id: String) -> PhotoSet {
        let store = store, files = gallery.files
        return PhotoSet(photos: photos, first: id, held: gallery.held, small: { photo in
            guard let api = store.api else { return nil }
            return try? await Thumbnails.shared.image(photo, api: api, width: .chat, maxPixel: 900)
        }, original: { photo in
            if let file = files[photo.id], FileManager.default.fileExists(atPath: file.url.path) { return file }
            guard let api = store.api else { throw APIError(status: 0, message: String(localized: "서버 연결 후 원본을 불러올 수 있습니다.")) }
            // 진행률을 받는 길은 넘겨 버린 사진의 받기를 함께 멈춘다.
            return try await FileResources.attachment(photo, api: api, progress: { _ in })
        })
    }
    #else
    func body(content: Content) -> some View {
        content
            .quickLookPreview($gallery.selected, in: photos.compactMap { gallery.files[$0.id]?.url })
            .closesForNotification { gallery.close() }
            .onChange(of: gallery.selected) { _, url in
                if let url, let photo = photos.first(where: { gallery.files[$0.id]?.url == url }) { gallery.see(photo.id) }
            }
            // 화면 밖이라 아직 받지 않은 사진도 화살표로 넘길 수 있게, 연 사진에서 가까운 것부터 하나씩 받는다.
            .task(id: gallery.isOpen) {
                guard gallery.isOpen, let start = photos.firstIndex(where: { $0.id == gallery.seen }) else { return }
                for place in photos.indices.sorted(by: { abs($0 - start) < abs($1 - start) }) where gallery.files[photos[place].id] == nil {
                    guard !Task.isCancelled, let api = store.api else { return }
                    if let file = try? await FileResources.attachment(photos[place], api: api), !Task.isCancelled {
                        gallery.keep(photos[place].id, picture: nil, file: file)
                    }
                }
            }
    }
    #endif
}
