import XCTest

/// 비서 대화의 긴 승인 카드를 실제로 누른다(샘플 앱, --long-approval). 고치기 전(0.3.4)과 뒤의 화면을 모두 다룬다.
/// 화면 사진은 환경 변수 APPROVE_SHOTS 폴더에 남긴다.
final class ApproveUITests: XCTestCase {
    /// 누른 뒤 다음 단추가 보이기까지. 멈추면 XCTest 가 앱이 조용해지기를 1~2분 기다리므로 크게 넘는다.
    let limit: TimeInterval = 8
    let readFirst = "전체 내용 보고 결정", decide = "'허용'으로 결정"

    func shot(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["APPROVE_SHOTS"] else { return }
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(folder)/\(name).png"))
    }
    func launch(_ screen: String, _ extra: [String] = []) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(ko)", "--demo", "--secretary-preview", "--secretary-first", "--long-approval", "--screen", screen] + extra
        app.launch()
        XCTAssertTrue(app.buttons["허용"].waitForExistence(timeout: 25), "긴 승인 카드의 허용 단추")
        sleep(2)
        return app
    }
    /// 단추를 누르고 확인 단계가 보일 때까지의 시간.
    @discardableResult func press(_ app: XCUIApplication, _ label: String, then next: [String], _ name: String) -> String {
        let start = Date()
        app.buttons[label].tap()
        var found: String?
        while found == nil, Date().timeIntervalSince(start) < 90 { found = next.first { app.buttons[$0].exists } }
        let took = Date().timeIntervalSince(start)
        print("[승인 누르기] \(name) '\(label)' → \(found ?? "없음") \(String(format: "%.1f", took))초")
        shot(name)
        XCTAssertNotNil(found, "확인 단추가 나오지 않았다")
        XCTAssertLessThan(took, limit, "누른 뒤 화면이 멈췄다")
        return found ?? ""
    }
    func cancelWorks(_ app: XCUIApplication, _ name: String) {
        let start = Date()
        app.buttons["취소"].firstMatch.tap()
        XCTAssertTrue(app.buttons["허용"].waitForExistence(timeout: 5), "취소하면 처음 단추로 돌아온다")
        XCTAssertLessThan(Date().timeIntervalSince(start), limit, "취소가 멈췄다"); shot(name)
    }
    func gone(_ app: XCUIApplication, _ label: String) -> Bool {
        let end = Date().addingTimeInterval(10)
        while Date() < end { if !app.buttons[label].exists { return true }; usleep(200_000) }
        return false
    }

    /// 답한 뒤 전체 글 시트가 저절로 닫히고, 그 뒤에 있던 대화의 접힌 카드가 눌리는 자리에 나온다.
    func returnsToTheChat(_ app: XCUIApplication, _ title: XCUIElement) {
        let end = Date().addingTimeInterval(10)
        while Date() < end, title.exists { usleep(200_000) }
        XCTAssertFalse(title.exists, "답한 뒤에도 시트가 남아 있다")
        let folded = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "터미널이 답을 기다립니다")).firstMatch
        XCTAssertTrue(folded.waitForExistence(timeout: 5) && folded.isHittable, "대화의 답한 카드가 보인다")
    }

    /// 허용 → 취소 → 허용 → (새 화면은 전체 글 시트에서) 결정 → 시트가 닫히고 대화까지.
    func testChatAllowToTheEnd() {
        let app = launch("chat"); shot("chat-1")
        press(app, "허용", then: [readFirst, decide], "chat-2-allow"); cancelWorks(app, "chat-3-cancel")
        let step = press(app, "허용", then: [readFirst, decide], "chat-4-allow")
        let sheet = app.navigationBars["결재 답하기"]
        if step == readFirst {
            press(app, readFirst, then: [decide], "chat-5-sheet")
            XCTAssertTrue(sheet.exists, "전체 글 시트의 제목")
            // 시트의 확인 단추는 펼친 글 아래에 있다.
            for _ in 0..<8 where !app.buttons[decide].isHittable { app.swipeUp() }
            shot("chat-6-sheet-end")
        }
        app.buttons[decide].firstMatch.tap()
        XCTAssertTrue(gone(app, decide), "답한 뒤 확인 단추가 사라진다")
        if step == readFirst { returnsToTheChat(app, sheet) }
        sleep(1); shot("chat-7-answered")
    }
    func testChatAllowWithALongHistory() {
        let app = launch("chat", ["--long-approval-history", "150"])
        press(app, "허용", then: [readFirst, decide], "long-1-allow"); cancelWorks(app, "long-2-cancel")
    }
    func testChatAllowWithBigText() {
        let app = launch("chat", ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXL"])
        press(app, "허용", then: [readFirst, decide], "big-1-allow"); cancelWorks(app, "big-2-cancel")
    }
    /// 새 화면만: 카드 안에서 끝까지 넘겨 보면 그 자리에서 허용할 수 있다.
    func testReadInPlaceThenAllow() throws {
        let app = launch("chat")
        guard press(app, "허용", then: [readFirst, decide], "read-1-allow") == readFirst else { throw XCTSkip("고치기 전 화면: 글을 다 펼친다") }
        let full = app.buttons["전체 보기"]; XCTAssertTrue(full.exists)
        // '전체 보기'는 로그 칸 오른쪽 아래에 있다. 그 왼쪽 위에서 위로 끈다.
        let from = full.coordinate(withNormalizedOffset: CGVector(dx: -1.2, dy: -0.5)), to = full.coordinate(withNormalizedOffset: CGVector(dx: -1.2, dy: -5))
        for _ in 0..<20 where !app.buttons[decide].exists { from.press(forDuration: 0.02, thenDragTo: to) }
        shot("read-2-end"); XCTAssertTrue(app.buttons[decide].exists, "끝까지 보면 허용할 수 있다")
        app.buttons[decide].tap(); XCTAssertTrue(gone(app, decide)); sleep(1); shot("read-3-answered")
        // 답한 카드는 한 줄로 접힌다. 눌러 펼치고, 다시 접고, 또 펼칠 수 있다.
        let folded = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "터미널이 답을 기다립니다")).firstMatch, fold = app.buttons["접기"]
        for round in 1...2 {
            XCTAssertTrue(folded.waitForExistence(timeout: 5), "접힌 카드 \(round)"); folded.tap()
            XCTAssertTrue(fold.waitForExistence(timeout: 5) && fold.isHittable, "펼치면 접기 단추가 보인다"); shot("fold-\(round)-open")
            fold.tap(); XCTAssertTrue(gone(app, "접기"), "누르면 다시 접힌다"); shot("fold-\(round)-closed")
        }
    }
    /// 빠른 답: 보이는 자리를 손가락으로 누르면 그 글이 보내지고 단추가 물러난다(0.3.4 는 보이기만 하고 눌리지 않았다).
    func testQuickReplySends() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(ko)", "--demo", "--secretary-preview", "--secretary-first", "--screen", "chat"]
        app.launch()
        let pill = app.buttons["결제 화면"]
        XCTAssertTrue(pill.waitForExistence(timeout: 25), "빠른 답 단추"); sleep(2); shot("quick-1")
        // tap() 은 누를 자리를 스스로 찾으므로, 보이는 한가운데를 그대로 누른다.
        let at = pill.frame
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.midX, dy: at.midY)).tap()
        XCTAssertTrue(gone(app, "결제 화면"), "누르면 단추가 물러난다"); sleep(1); shot("quick-2-sent")
        let sent = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "결제 화면"))
        XCTAssertTrue(sent.allElementsBoundByIndex.contains { $0.frame.midX > app.frame.midX }, "보낸 글이 오른쪽 말풍선에 있다")
    }
    /// 견줌: 거절은 글을 펼치지 않는다.
    func testChatDenyIsTheControl() {
        let app = launch("chat"); press(app, "거절", then: ["'거절'로 결정"], "deny-1"); cancelWorks(app, "deny-2-cancel")
    }
    /// 견줌: 결재함은 예전처럼 그 자리에서 펼친다.
    func testInboxIsUnchanged() {
        let app = launch("inbox", ["--open", "d-perm-long"]); shot("inbox-1")
        press(app, "허용", then: [decide], "inbox-2-allow")
    }
}
