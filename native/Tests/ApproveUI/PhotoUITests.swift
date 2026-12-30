import XCTest

/// 0.5.1: 사진을 크게 본 채로 손가락으로 밀어 옆 사진을 본다(샘플 앱, --photo-decision). 화면 사진은 APPROVE_SHOTS 폴더에 남긴다.
/// 돌리기: SIM=<UDID> bash native/Tests/ApproveUI/run.sh new ui PhotoUITests
final class PhotoUITests: XCTestCase {
    func shot(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["APPROVE_SHOTS"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(folder)/photo-\(name).png"))
    }
    func launch(_ screen: String, _ extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(ko)", "--demo", "--secretary-preview", "--secretary-first", "--photo-decision", "--screen", screen] + extra
        app.launch()
        return app
    }
    func thumb(_ app: XCUIApplication, _ number: Int) -> XCUIElement { app.buttons["card-\(number).jpg 크게 보기"].firstMatch }
    func photo(_ app: XCUIApplication, _ name: String) -> XCUIElement { app.images[name].firstMatch }
    func waitFor(_ element: XCUIElement, _ value: String, _ why: String) {
        let done = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == true AND value BEGINSWITH %@", value), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [done], timeout: 8), .completed, why)
    }
    func waitGone(_ element: XCUIElement, _ why: String) {
        let done = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        XCTAssertEqual(XCTWaiter.wait(for: [done], timeout: 8), .completed, why)
    }
    /// 천천히 밀다가 멈춘다. 두 사진이 함께 보이는 때를 옆에서 찍는다.
    func slide(_ app: XCUIApplication, from: CGFloat, to: CGFloat, y: CGFloat = 0.5, hold: TimeInterval = 0.1) {
        app.coordinate(withNormalizedOffset: CGVector(dx: from, dy: y))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: to, dy: y)), withVelocity: .default, thenHoldForDuration: hold)
    }

    func testSwipingThroughADecisionsPhotos() {
        let app = launch("inbox", ["--open", "d-sec-photos"])
        XCTAssertTrue(thumb(app, 1).waitForExistence(timeout: 25)); sleep(2); shot("1-card")
        thumb(app, 1).tap()
        waitFor(photo(app, "card-1.jpg"), "사진 5장 중 1번째", "누른 사진이 크게 열린다"); sleep(1); shot("2-open")
        app.swipeRight(); sleep(1); waitFor(photo(app, "card-1.jpg"), "사진 5장 중 1번째", "첫 사진 앞으로는 넘어가지 않는다"); shot("2-first")
        // 손가락을 멈춘 채 둔다: 두 사진이 함께 보이는 때는 화면 녹화에서 본다.
        slide(app, from: 0.8, to: 0.4, hold: 2); sleep(1)
        app.swipeRight(); waitFor(photo(app, "card-1.jpg"), "사진 5장 중 1번째", "첫 사진으로")
        app.swipeLeft(velocity: .slow); waitFor(photo(app, "card-2.jpg"), "사진 5장 중 2번째", "밀면 다음 사진"); sleep(1); shot("3-next")
        app.swipeRight(); waitFor(photo(app, "card-1.jpg"), "사진 5장 중 1번째", "거꾸로 밀면 앞 사진")
        for number in 2...5 { app.swipeLeft(velocity: .fast); waitFor(photo(app, "card-\(number).jpg"), "사진 5장 중 \(number)번째", "\(number)번째로 이어서") }
        app.swipeLeft(); waitFor(photo(app, "card-5.jpg"), "사진 5장 중 5번째", "마지막에서는 더 넘어가지 않는다"); shot("4-last")
        app.swipeDown(velocity: .fast); waitGone(photo(app, "card-5.jpg"), "아래로 끌면 닫힌다"); sleep(1); shot("5-closed")
        XCTAssertTrue(thumb(app, 5).isHittable, "닫으면 마지막에 본 사진이 줄에 보인다")
    }

    func testAZoomedPhotoMovesInsideFirst() {
        let app = launch("inbox", ["--open", "d-sec-photos"])
        XCTAssertTrue(thumb(app, 2).waitForExistence(timeout: 25)); sleep(2); thumb(app, 2).tap()
        let second = photo(app, "card-2.jpg"); waitFor(second, "사진 5장 중 2번째", "크게 열림"); sleep(1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).doubleTap(); sleep(1); shot("zoom-1-in")
        slide(app, from: 0.6, to: 0.45); sleep(1); waitFor(second, "사진 5장 중 2번째", "확대한 채 끌면 사진 안을 움직인다"); shot("zoom-2-moved")
        for _ in 0..<3 { slide(app, from: 0.9, to: 0.1); sleep(1); if !second.exists { break } }
        waitFor(photo(app, "card-3.jpg"), "사진 5장 중 3번째", "가장자리에 닿으면 다음 사진"); shot("zoom-3-next")
        app.swipeRight(); waitFor(second, "사진 5장 중 2번째", "앞 사진"); sleep(1); shot("zoom-4-back-to-fit")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).doubleTap(); sleep(1)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).doubleTap(); sleep(1); shot("zoom-5-out")
        app.buttons["닫기"].firstMatch.tap(); waitGone(second, "닫기 버튼")
    }

    func testOnePhotoAlone() {
        let app = launch("inbox", ["--open", "d-sec-photos", "--photo-count", "1"])
        XCTAssertTrue(thumb(app, 1).waitForExistence(timeout: 25)); sleep(2); thumb(app, 1).tap()
        let only = photo(app, "card-1.jpg"); XCTAssertTrue(only.waitForExistence(timeout: 8)); sleep(1)
        app.swipeLeft(); sleep(1); XCTAssertTrue(only.exists); XCTAssertEqual(only.value as? String ?? "", "", "한 장뿐이면 몇 번째인지 말하지 않는다"); shot("one")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap(); sleep(1)
        XCTAssertFalse(app.buttons["닫기"].exists, "한 번 누르면 버튼이 숨는다"); shot("one-bare")
        app.swipeDown(velocity: .fast); waitGone(only, "아래로 끌면 닫힌다")
    }

    /// 자판이 올라온 대화에서 열어도 자판이 사진을 가리지 않는다.
    func testOpeningWhileTyping() {
        let app = launch("chat")
        XCTAssertTrue(thumb(app, 1).waitForExistence(timeout: 25)); sleep(2)
        let field = app.textViews.firstMatch; XCTAssertTrue(field.waitForExistence(timeout: 5)); field.tap(); sleep(2); shot("typing-1")
        guard let seen = (1...3).map({ thumb(app, $0) }).first(where: { $0.isHittable }) else { return XCTFail("눌러 볼 사진이 보이지 않는다") }
        seen.tap(); sleep(2); shot("typing-2-open")
        XCTAssertFalse(app.keyboards.firstMatch.exists && app.keyboards.firstMatch.isHittable, "자판이 내려간다")
        app.buttons["닫기"].firstMatch.tap(); sleep(1); shot("typing-3-closed")
    }

    func testChatPhotosShareAndClose() {
        let app = launch("chat")
        XCTAssertTrue(thumb(app, 1).waitForExistence(timeout: 25)); sleep(2); shot("chat-1")
        thumb(app, 1).tap(); waitFor(photo(app, "card-1.jpg"), "사진 4장 중 1번째", "글 파일은 넘기는 차례에 들지 않는다")
        for _ in 0..<3 { app.swipeLeft(); usleep(600_000) }
        waitFor(photo(app, "moving.gif"), "사진 4장 중 4번째", "GIF 까지"); sleep(1); shot("chat-2-gif-a"); usleep(900_000); shot("chat-3-gif-b")
        let share = app.buttons["공유·저장"].firstMatch; XCTAssertTrue(share.isEnabled); share.tap(); sleep(3); shot("chat-4-share")
    }

    func testAMissingPhotoSaysWhy() {
        let app = launch("inbox", ["--open", "d-sec-photos", "--photo-missing"])
        XCTAssertTrue(thumb(app, 1).waitForExistence(timeout: 25)); sleep(2); thumb(app, 1).tap()
        for number in 2...6 { app.swipeLeft(velocity: .fast); waitFor(photo(app, "card-\(number).jpg"), "사진 6장 중 \(number)번째", "\(number)번째") }
        waitFor(photo(app, "card-6.jpg"), "사진 6장 중 6번째. ", "까닭을 읽는다"); shot("missing")
        app.swipeRight(); waitFor(photo(app, "card-5.jpg"), "사진 6장 중 5번째", "받지 못한 사진에서도 넘어간다")
    }

    func testTheFilesPhotos() {
        let app = launch("files", ["--open", "f-sec-photos"])
        XCTAssertTrue(thumb(app, 2).waitForExistence(timeout: 25)); sleep(2); shot("file-1")
        thumb(app, 2).tap(); waitFor(photo(app, "card-2.jpg"), "사진 3장 중 2번째", "자료의 사진")
        app.swipeLeft(); waitFor(photo(app, "card-3.jpg"), "사진 3장 중 3번째", "자료에서도 넘어간다"); sleep(1); shot("file-2")
    }
}
