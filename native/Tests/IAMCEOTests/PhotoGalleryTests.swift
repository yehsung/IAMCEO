import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import IAMCEO

/// 0.5.1: 사진을 크게 본 채로 앞뒤 사진으로 넘기기. 묶음과 차례, 미리 받기, 확대한 채 끌 때의 판단.
@MainActor final class PhotoGalleryTests: XCTestCase {
    private func photo(_ id: String) -> Attachment { Attachment(id: id, name: "\(id).jpg", mime: "image/jpeg", url: "/files/\(id)/a.jpg", isImage: true) }
    private static func picture(_ width: Int, _ height: Int) -> CGImage {
        CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!.makeImage()!
    }

    // MARK: 묶음과 셈

    func testTheSetIsThePhotosInTheOrderShown() {
        let note = Attachment(id: "n", name: "a.txt", mime: "text/plain", url: "/files/n/a.txt")
        XCTAssertEqual(PhotoPaging.photos(in: [photo("c"), note, photo("a"), photo("b"), photo("a")]).map(\.id), ["c", "a", "b"])
        XCTAssertEqual(PhotoPaging.photos(in: [note]).count, 0)
    }

    func testOnlyThePhotoAndItsNeighboursAreHeld() {
        XCTAssertEqual(PhotoPaging.window(around: 4, count: 10), [4, 5, 3])
        XCTAssertEqual(PhotoPaging.window(around: 0, count: 10), [0, 1])
        XCTAssertEqual(PhotoPaging.window(around: 9, count: 10), [9, 8])
        XCTAssertEqual(PhotoPaging.window(around: 0, count: 1), [0])
        XCTAssertEqual(PhotoPaging.window(around: 0, count: 0), [])
    }

    func testThePageTurnsHalfway() {
        XCTAssertEqual(PhotoPaging.page(offset: 199, pitch: 400, count: 3), 0)
        XCTAssertEqual(PhotoPaging.page(offset: 201, pitch: 400, count: 3), 1)
        XCTAssertEqual(PhotoPaging.page(offset: -90, pitch: 400, count: 3), 0)
        XCTAssertEqual(PhotoPaging.page(offset: 1300, pitch: 400, count: 3), 2)
        XCTAssertEqual(PhotoPaging.page(offset: 10, pitch: 0, count: 3), 0)
    }

    /// 확대한 사진은 안쪽에서는 사진이 움직이고, 끄는 쪽 가장자리에 닿아 있을 때만 옆 사진으로 넘어간다.
    func testAZoomedPhotoTurnsOnlyAtItsEdge() {
        let view = CGSize(width: 400, height: 800), content = CGSize(width: 1000, height: 1200)
        func inside(_ dx: CGFloat, _ dy: CGFloat = 0, at x: CGFloat, content size: CGSize? = nil) -> Bool {
            PhotoPaging.movesInside(drag: CGPoint(x: dx, y: dy), offset: CGPoint(x: x, y: 0), content: size ?? content, view: view)
        }
        XCTAssertTrue(inside(-50, at: 300)); XCTAssertTrue(inside(50, at: 300))
        XCTAssertFalse(inside(-50, at: 600), "오른쪽 끝에서 왼쪽으로 끌면 다음 사진"); XCTAssertTrue(inside(50, at: 600))
        XCTAssertFalse(inside(50, at: 0), "왼쪽 끝에서 오른쪽으로 끌면 앞 사진"); XCTAssertTrue(inside(-50, at: 0))
        XCTAssertTrue(inside(10, 80, at: 0), "위아래로 끌면 넘기지 않는다")
        let narrow = CGSize(width: 300, height: 1600)
        XCTAssertFalse(inside(-50, at: 0, content: narrow), "확대해도 화면보다 좁은 사진은 바로 넘긴다"); XCTAssertFalse(inside(50, at: 0, content: narrow))
    }

    func testPullingDownCloses() {
        XCTAssertTrue(PhotoPaging.closes(pull: 150, speed: 0)); XCTAssertTrue(PhotoPaging.closes(pull: 30, speed: 1200))
        XCTAssertFalse(PhotoPaging.closes(pull: 60, speed: 100)); XCTAssertFalse(PhotoPaging.closes(pull: -20, speed: 1200))
        XCTAssertFalse(PhotoPaging.closes(pull: 150, speed: -600), "도로 올리며 놓으면 닫지 않는다")
    }

    func testTheReducedPictureAndTheOriginalSitInTheSamePlace() {
        let view = CGSize(width: 402, height: 874), small = CGSize(width: 675, height: 900), original = CGSize(width: 3024, height: 4032)
        XCTAssertTrue(PhotoPaging.sameShape(small, original))
        XCTAssertEqual(PhotoPaging.fitted(small, in: view).height, PhotoPaging.fitted(original, in: view).height, accuracy: 0.5)
        XCTAssertFalse(PhotoPaging.sameShape(small, CGSize(width: 4032, height: 3024)))
        XCTAssertEqual(PhotoPaging.fitted(.zero, in: view), .zero)
    }

    func testZoomReachesTheOriginalsPixelsAndLongPagesFillTheWidth() {
        let view = CGSize(width: 400, height: 800)
        let page = PhotoPaging.fitted(CGSize(width: 1200, height: 9600), in: view)
        XCTAssertEqual(page.width * PhotoPaging.tapZoom(fitted: page, view: view), view.width, accuracy: 1)
        XCTAssertEqual(PhotoPaging.tapZoom(fitted: view, view: view), 2)
        XCTAssertEqual(PhotoPaging.deepestZoom(fitted: CGSize(width: 400, height: 300), pixels: CGSize(width: 200, height: 150), view: view, scale: 3), 3)
        XCTAssertEqual(PhotoPaging.deepestZoom(fitted: CGSize(width: 400, height: 300), pixels: CGSize(width: 4000, height: 3000), view: view, scale: 3), 4000 * 2 / 1200, accuracy: 0.01)
    }

    func testBigPhotosAreDecodedWithinAMemoryLimit() {
        XCTAssertEqual(PhotoPaging.decodeSide(width: 1290, height: 2796), 2796)
        let side = Double(PhotoPaging.decodeSide(width: 12_000, height: 9_000))
        XCTAssertLessThanOrEqual(side * side * 0.75, 12_000_000)
        XCTAssertEqual(PhotoPaging.decodeSide(width: 1200, height: 9_000), 9_000, "긴 화면 사진은 줄이지 않는다")
    }

    func testTheOriginalIsDecodedOffTheFile() async throws {
        let data = NSMutableData()
        let target = try XCTUnwrap(CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(target, Self.picture(1600, 900), [kCGImagePropertyOrientation: 6] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(target))
        let file = try FileResource(api: nil, data: data as Data, name: "a.jpg"), text = try FileResource(api: nil, data: Data("그림이 아님".utf8), name: "a.jpg")
        let shown = await PhotoDecoder.picture(file.url), none = await PhotoDecoder.picture(text.url)
        XCTAssertEqual(shown?.width, 900); XCTAssertEqual(shown?.height, 1600, "사진의 방향을 지킨다"); XCTAssertNil(none)
    }

    // MARK: 받기

    /// 원본 받기를 하나씩 끝내 준다.
    @MainActor private final class Desk {
        var asked: [String] = [], stopped: [String] = [], waiting: [String: CheckedContinuation<Void, Never>] = [:], broken: Set<String> = [], undrawable: Set<String> = []
        func original(_ photo: Attachment) async throws -> FileResource {
            asked.append(photo.id)
            await withCheckedContinuation { waiting[photo.id] = $0 }
            if Task.isCancelled { stopped.append(photo.id); throw CancellationError() }
            if broken.contains(photo.id) { throw APIError(status: 404, message: "") }
            return try FileResource(api: nil, data: Data(photo.id.utf8), name: photo.name)
        }
        func finish(_ id: String) async { await pollUntil(id) { self.waiting[id] != nil }; waiting.removeValue(forKey: id)?.resume() }
    }
    private func set(_ desk: Desk, first: String, held: [String: CGImage] = [:]) -> PhotoSet {
        PhotoSet(photos: (0..<10).map { photo("p\($0)") }, first: first, held: held, small: { _ in Self.picture(9, 12) }, original: desk.original,
                 decode: { url in desk.undrawable.contains(url.deletingPathExtension().lastPathComponent) ? nil : Self.picture(90, 120) })
    }

    func testTheOpenedPhotoComesFirstAndThenOnlyItsNeighbours() async {
        let desk = Desk(), small = Self.picture(6, 8), photos = set(desk, first: "p4", held: ["p4": small])
        XCTAssertTrue(photos.current?.picture === small, "누른 사진은 첫 프레임부터 보인다")
        photos.start()
        await pollUntil { desk.asked == ["p4"] }
        await pollUntil { photos.pages[5]?.picture != nil && photos.pages[3]?.picture != nil }
        XCTAssertEqual(desk.asked, ["p4"], "앞뒤는 지금 사진 뒤에 받는다")
        await desk.finish("p4")
        await pollUntil { desk.asked.count == 3 }
        XCTAssertEqual(photos.current?.sharp, true); XCTAssertEqual(photos.current?.picture?.width, 90)
        await desk.finish("p5"); await desk.finish("p3")
        await pollUntil { photos.pages[5]?.sharp == true && photos.pages[3]?.sharp == true }
        XCTAssertEqual(desk.asked, ["p4", "p5", "p3"], "열 장 가운데 셋만 받는다"); XCTAssertEqual(photos.pages.count, 3)
        photos.move(to: 5)
        await pollUntil { desk.asked.last == "p6" }
        XCTAssertEqual(Swift.Set(photos.pages.keys), [4, 5, 6], "멀어진 사진은 놓는다"); XCTAssertEqual(desk.asked.count, 4)
        await desk.finish("p6"); photos.stop()
    }

    func testSkimmingStopsWhatWasLeftBehind() async {
        let desk = Desk(), photos = set(desk, first: "p0")
        photos.start()
        await pollUntil { desk.asked == ["p0"] }
        for place in 1...4 { photos.move(to: place) }
        await pollUntil { desk.asked.contains("p4") }
        for id in desk.asked where id != "p4" { await desk.finish(id) }
        await pollUntil { desk.stopped.contains("p0") }
        XCTAssertNil(photos.pages[0]); XCTAssertFalse(photos.pages[4]?.done ?? true)
        await desk.finish("p4")
        await pollUntil { photos.current?.sharp == true }
        await pollUntil { desk.waiting["p5"] != nil }
        photos.stop()
        for id in Array(desk.waiting.keys) { await desk.finish(id) }
    }

    func testAPhotoThatFailedSaysWhyAndIsFetchedAgain() async {
        let desk = Desk(), photos = set(desk, first: "p0")
        desk.broken = ["p0"]; photos.start(); await desk.finish("p0")
        await pollUntil { photos.current?.failure != nil }
        XCTAssertEqual(photos.current?.sharp, false); XCTAssertNil(photos.current?.file, "받지 못했으면 공유할 것이 없다")
        desk.broken = []; photos.retry()
        XCTAssertNil(photos.current?.failure)
        await desk.finish("p0")
        await pollUntil { photos.current?.sharp == true }
        XCTAssertNotNil(photos.current?.file)
        photos.stop(); for id in Array(desk.waiting.keys) { await desk.finish(id) }
    }

    func testAFormatThatCannotBeDrawnCanStillBeOpened() async {
        let desk = Desk(), photos = set(desk, first: "p9")
        desk.undrawable = ["p9"]; photos.start(); await desk.finish("p9")
        await pollUntil { photos.current?.unsupported == true }
        XCTAssertNotNil(photos.current?.file); XCTAssertNil(photos.current?.failure)
        photos.stop(); for id in Array(desk.waiting.keys) { await desk.finish(id) }
    }

    // MARK: 묶음을 여닫기

    func testTheStripFollowsTheLastPhotoSeen() throws {
        let gallery = PhotoGallery(), file = try FileResource(api: nil, data: Data("a".utf8), name: "a.jpg")
        gallery.keep("a", picture: nil, file: file)
        gallery.open("a")
        XCTAssertTrue(gallery.isOpen); XCTAssertEqual(gallery.seen, "a")
        gallery.close()
        XCTAssertFalse(gallery.isOpen); XCTAssertEqual(gallery.seen, "a", "닫은 뒤에도 본 자리를 안다")
    }

    #if os(iOS)
    // MARK: iPhone 화면

    private func page(_ picture: CGImage?, sharp: Bool = false, failure: String? = nil) -> PhotoSet.Page { PhotoSet.Page(picture: picture, sharp: sharp, failure: failure) }
    private func pager(_ count: Int, at index: Int) -> PhotoPagerView {
        let view = PhotoPagerView(photos: (0..<count).map { photo("p\($0)") }, index: index)
        view.frame = CGRect(x: 0, y: 0, width: 400, height: 800)
        return view
    }

    func testOnlyNearbyPhotosAreOnScreen() {
        let view = pager(10, at: 4); var moved: [Int] = []
        view.actions.move = { moved.append($0) }
        view.show([3: page(Self.picture(30, 40)), 4: page(Self.picture(30, 40)), 5: page(nil)]); view.layoutIfNeeded()
        XCTAssertEqual(Swift.Set(view.frames.keys), [3, 4, 5]); XCTAssertEqual(view.scroll.contentOffset.x, 420 * 4); XCTAssertEqual(moved, [], "자리를 잡는 것은 넘긴 것이 아니다")
        view.scroll.contentOffset.x = 420 * 4 + 230
        XCTAssertEqual(moved, [5]); XCTAssertEqual(view.accessibilityValue, String(localized: "사진 \(10)장 중 \(6)번째"))
        view.show([4: page(Self.picture(30, 40)), 5: page(Self.picture(30, 40)), 6: page(nil)])
        XCTAssertEqual(Swift.Set(view.frames.keys), [4, 5, 6])
        // VoiceOver 는 넘기자마자 '몇 번째'를 읽는다.
        XCTAssertTrue(view.step(-1)); XCTAssertEqual(moved, [5, 4]); XCTAssertEqual(view.accessibilityValue, String(localized: "사진 \(10)장 중 \(5)번째")); XCTAssertTrue(view.accessibilityTraits.contains(.adjustable))
    }

    func testTheOriginalSharpensInPlace() throws {
        let view = pager(1, at: 0)
        view.show([0: page(Self.picture(675, 900))]); view.layoutIfNeeded()
        let only = try XCTUnwrap(view.frames[0]); only.layoutIfNeeded()
        let before = only.picture.frame
        XCTAssertEqual(before.width, 400, accuracy: 0.5); XCTAssertEqual(before.midY, 400, accuracy: 0.5)
        only.zoomScale = 2.5; only.contentOffset = CGPoint(x: 120, y: 60); only.layoutIfNeeded()
        let zoomed = only.picture.frame, spot = only.contentOffset
        view.show([0: page(Self.picture(3024, 4032), sharp: true)]); only.layoutIfNeeded()
        XCTAssertEqual(only.picture.frame, zoomed); XCTAssertEqual(only.contentOffset, spot); XCTAssertEqual(only.zoomScale, 2.5, accuracy: 0.01)
        XCTAssertFalse(view.accessibilityTraits.contains(.adjustable), "한 장뿐이면 넘길 것이 없다"); XCTAssertEqual(view.accessibilityValue, "")
        only.zoomOut(); XCTAssertFalse(only.zoomed)
    }

    func testAFailedPhotoOffersToTryAgain() throws {
        let view = pager(2, at: 0); var asked = 0
        view.actions.retry = { asked += 1 }
        view.show([0: page(nil, failure: "받지 못함"), 1: page(nil)]); view.layoutIfNeeded()
        XCTAssertTrue(try XCTUnwrap(view.accessibilityValue).hasSuffix("받지 못함"))
        let action = try XCTUnwrap(view.accessibilityCustomActions?.first)
        XCTAssertEqual(action.name, String(localized: "다시 불러오기")); XCTAssertEqual(action.actionHandler?(action), true); XCTAssertEqual(asked, 1)
    }
    #endif
}
