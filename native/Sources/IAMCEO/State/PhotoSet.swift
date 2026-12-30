import CoreGraphics
import Foundation
import ImageIO

// 0.5.1 사진 크게 보기: 한 카드·한 메시지·한 자료의 사진을 보이는 차례대로 넘겨 본다.
// 여기는 화면 없는 셈과 받기이고, 화면은 Views/PhotoGallery.swift(묶음)와 Views/PhotoViewer.swift(iPhone)에 있다.

/// 묶음, 넘기기, 확대의 셈.
enum PhotoPaging {
    /// 크게 볼 묶음: 사진만, 보이는 차례 그대로.
    static func photos(in items: [Attachment]) -> [Attachment] {
        var seen: Set<String> = []
        return items.filter { $0.isImage && seen.insert($0.id).inserted }
    }

    /// 원본을 쥘 자리: 지금 사진, 다음, 앞. 이 차례로 받는다.
    static func window(around index: Int, count: Int) -> [Int] {
        [index, index + 1, index - 1].filter { (0..<max(count, 0)).contains($0) }
    }

    /// 반을 넘게 끌면 그 사진이 지금 사진이다.
    static func page(offset: CGFloat, pitch: CGFloat, count: Int) -> Int {
        guard pitch > 0, count > 0 else { return 0 }
        return min(max(Int((offset / pitch).rounded()), 0), count - 1)
    }

    /// 확대한 사진 위에서 끌 때 사진 안을 움직이는가. 아니면(그쪽 가장자리에 닿아 있으면) 옆 사진으로 넘긴다.
    static func movesInside(drag: CGPoint, offset: CGPoint, content: CGSize, view: CGSize) -> Bool {
        guard abs(drag.x) > abs(drag.y) else { return true }
        let last = content.width - view.width
        return drag.x > 0 ? offset.x > 1 && last > 1 : offset.x < last - 1
    }

    /// 아래로 끌다 놓았을 때 닫는가.
    static func closes(pull: CGFloat, speed: CGFloat) -> Bool { pull > 0 && speed > -200 && (pull > 120 || speed > 900) }

    /// 화면에 다 들어오는 가장 큰 크기. 줄인 그림과 원본이 같은 자리에 놓이게 픽셀 수는 보지 않는다.
    static func fitted(_ picture: CGSize, in view: CGSize) -> CGSize {
        guard picture.width > 0, picture.height > 0, view.width > 0, view.height > 0 else { return .zero }
        let scale = min(view.width / picture.width, view.height / picture.height)
        return CGSize(width: picture.width * scale, height: picture.height * scale)
    }

    /// 줄인 그림과 원본의 모양이 같은가(줄일 때의 반올림은 넘어간다). 같으면 자리를 다시 잡지 않는다.
    static func sameShape(_ a: CGSize, _ b: CGSize) -> Bool {
        guard a.width > 0, a.height > 0, b.width > 0, b.height > 0 else { return false }
        return abs((a.width / a.height) / (b.width / b.height) - 1) < 0.02
    }

    /// 두 번 눌렀을 때의 확대: 화면을 채우되 적어도 두 배.
    static func tapZoom(fitted: CGSize, view: CGSize) -> CGFloat {
        guard fitted.width > 0, fitted.height > 0 else { return 1 }
        return min(max(view.width / fitted.width, view.height / fitted.height, 2), 8)
    }

    /// 가장 크게: 원본의 한 점이 화면의 두 점이 될 때까지. 작은 그림도 세 배, 긴 화면 사진도 폭을 채울 때까지는 된다.
    static func deepestZoom(fitted: CGSize, pixels: CGSize, view: CGSize, scale: CGFloat) -> CGFloat {
        guard fitted.width > 0 else { return 1 }
        return min(max(3, tapZoom(fitted: fitted, view: view), pixels.width * 2 / (fitted.width * max(scale, 1))), 12)
    }

    /// 푼 그림이 차지할 메모리를 묶는다(한 장에 많아야 약 48MB). 긴 화면 사진은 폭을 지키려고 변이 아니라 넓이로 잰다.
    static func decodeSide(width: Int, height: Int, area: Double = 12_000_000, side: Int = 16_000) -> Int {
        let longest = max(width, height)
        guard width > 0, height > 0 else { return side }
        return max(1, min(Int(Double(longest) * min(1, (area / (Double(width) * Double(height))).squareRoot())), side))
    }
}

/// 원본 파일을 크게 볼 만큼 푼다. 메인 밖에서, 그릴 준비까지 끝낸다.
enum PhotoDecoder {
    private struct Decoded: @unchecked Sendable { let image: CGImage? }
    static func picture(_ file: URL) async -> CGImage? {
        await Task.detached(priority: .userInitiated) { Decoded(image: decode(file)) }.value.image
    }
    static func decode(_ file: URL) -> CGImage? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let facts = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = facts[kCGImagePropertyPixelWidth] as? Int, let height = facts[kCGImagePropertyPixelHeight] as? Int else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: PhotoPaging.decodeSide(width: width, height: height),
        ] as CFDictionary)
    }
}

/// 크게 보기 한 번. 지금 사진의 원본을 먼저, 다 되면 바로 앞뒤 것을 받는다. 그보다 먼 것은 놓고 받던 것도 멈춘다.
@MainActor @Observable final class PhotoSet {
    struct Page {
        var picture: CGImage?
        /// 원본을 푼 그림이다(아니면 줄인 그림).
        var sharp = false
        /// 쥐고 있는 동안 임시 파일이 지워지지 않는다.
        var file: FileResource?
        var failure: String?
        /// 원본은 받았지만 그릴 수 없는 형식.
        var unsupported = false
        var done: Bool { sharp || unsupported || failure != nil }
    }

    let photos: [Attachment]
    private(set) var index: Int
    private(set) var pages: [Int: Page] = [:]
    @ObservationIgnored private var loads: [Int: Task<Void, Never>] = [:]
    @ObservationIgnored private let small: @MainActor (Attachment) async -> CGImage?
    @ObservationIgnored private let original: @MainActor (Attachment) async throws -> FileResource
    @ObservationIgnored private let decode: @MainActor (URL) async -> CGImage?

    /// `held`: 부르는 화면이 이미 보이고 있는 그림. 첫 프레임부터 보인다.
    init(photos: [Attachment], first: String, held: [String: CGImage] = [:],
         small: @escaping @MainActor (Attachment) async -> CGImage?,
         original: @escaping @MainActor (Attachment) async throws -> FileResource,
         decode: @escaping @MainActor (URL) async -> CGImage? = { await PhotoDecoder.picture($0) }) {
        self.photos = photos; self.small = small; self.original = original; self.decode = decode
        self.held = held
        index = photos.firstIndex { $0.id == first } ?? 0
        for place in PhotoPaging.window(around: index, count: photos.count) { pages[place] = Page(picture: held[photos[place].id]) }
    }
    @ObservationIgnored private let held: [String: CGImage]

    var current: Page? { pages[index] }
    var photo: Attachment? { photos.indices.contains(index) ? photos[index] : nil }

    func start() { fill() }

    func move(to next: Int) {
        guard next != index, photos.indices.contains(next) else { return }
        index = next
        // 미리 받다가 실패한 사진은 그 사진을 볼 때 한 번 더 받는다.
        if pages[next]?.failure != nil { pages[next]?.failure = nil }
        fill()
    }

    func retry() {
        guard current?.failure != nil else { return }
        pages[index]?.failure = nil
        fill()
    }

    func stop() {
        loads.values.forEach { $0.cancel() }
        loads = [:]
    }

    private func fill() {
        let near = PhotoPaging.window(around: index, count: photos.count)
        for place in Array(loads.keys) where !near.contains(place) { loads.removeValue(forKey: place)?.cancel() }
        for place in Array(pages.keys) where !near.contains(place) { pages[place] = nil }
        for place in near where pages[place] == nil { pages[place] = Page(picture: held[photos[place].id]) }
        for place in near where pages[place]?.picture == nil && pages[place]?.done == false { showSmall(place) }
        load(index)
        guard current?.done == true else { return }
        near.dropFirst().forEach(load)
    }

    private func showSmall(_ place: Int) {
        let photo = photos[place]
        Task { [weak self, small] in
            guard let image = await small(photo), let self, self.pages[place] != nil, self.pages[place]?.picture == nil else { return }
            self.pages[place]?.picture = image
        }
    }

    private func load(_ place: Int) {
        guard loads[place] == nil, pages[place]?.done == false else { return }
        let photo = photos[place]
        loads[place] = Task { [weak self, original, decode] in
            var file: FileResource?, picture: CGImage?, failure: String?
            do {
                // 시작하기도 전에 지나친 사진은 묻지 않는다.
                try Task.checkCancellation()
                let received = try await original(photo)
                try Task.checkCancellation()
                file = received
                picture = await decode(received.url)
            } catch { failure = friendlyLoadError(error, what: "첨부") }
            guard !Task.isCancelled, let self, self.pages[place] != nil else { return }
            self.loads[place] = nil
            self.pages[place]?.file = file
            self.pages[place]?.failure = failure
            if let picture { self.pages[place]?.picture = picture; self.pages[place]?.sharp = true } else if failure == nil { self.pages[place]?.unsupported = true }
            // 지금 사진이 끝났으면 앞뒤로 넘어간다.
            self.fill()
        }
    }
}
