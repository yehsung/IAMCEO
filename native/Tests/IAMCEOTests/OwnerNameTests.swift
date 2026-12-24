import XCTest
@testable import IAMCEO

/// 0.4.0 비서가 대표를 부르는 이름. 규칙과 서버 문장은 서버 시험과 같은 사례(tests/fixtures/owner-address.json)로 본다.
final class OwnerNameTests: XCTestCase {
    func testSharedNameRules() throws {
        let cases = try ScheduleModelTests.shared("owner-address.json")
        XCTAssertEqual(cases["max"] as? Int, OwnerName.limit)
        for one in try XCTUnwrap(cases["accepted"] as? [[String: String]]) { XCTAssertEqual(OwnerName.saved(one["in"] ?? ""), one["out"], one["in"] ?? "") }
        for one in try XCTUnwrap(cases["reset"] as? [String]) { XCTAssertEqual(OwnerName.saved(one), "", "빈 글자는 처음 값으로 되돌린다") }
        for one in try XCTUnwrap(cases["rejected"] as? [[String: String]]) { XCTAssertNil(OwnerName.saved(one["in"] ?? ""), one["why"] ?? "") }
    }

    /// 서버 문장: 저장된 이름이 없으면 앞과 같고, 있으면 이름과 조사가 서버가 그린 것과 같다.
    func testSharedServerTexts() throws {
        let cases = try ScheduleModelTests.shared("owner-address.json")
        for one in try XCTUnwrap(cases["texts"] as? [[String: Any]]) {
            let code = try XCTUnwrap(one["code"] as? String)
            let params = (one["params"] as? [String: String] ?? [:]).mapValues { ServerTextParam.text($0) }
            XCTAssertEqual(ServerText.render(ServerTextRef(code: code, params: params), language: .ko), one["initial"] as? String, code)
            for (name, text) in try XCTUnwrap(one["named"] as? [String: String]) {
                let named = params.merging(["ownerAddress": .text(name)]) { $1 }
                XCTAssertEqual(ServerText.render(ServerTextRef(code: code, params: named), language: .ko), text, "\(code) \(name)")
            }
        }
    }

    func testNameRulesWithoutTheSharedFile() {
        XCTAssertEqual(OwnerName.saved("  대장님 "), "대장님")
        XCTAssertEqual(OwnerName.saved("O\u{2019}Neil"), "O'Neil")
        XCTAssertEqual(OwnerName.saved("대표님"), ""); XCTAssertEqual(OwnerName.saved("   "), "")
        for bad in ["가나다라마바사아자차카타파", "123", "대장😀", "[대장]", "대장  님", "대장\n님", "비서", "본사 AI", "pm", "\u{3164}"] {
            XCTAssertNil(OwnerName.saved(bad), bad)
        }
    }

    /// 이름을 바꾸지 않았으면 받은 글 그대로다.
    func testDefaultLeavesEveryTextAsItWas() {
        for text in ["대표님이 답을 바꿈", "대표님 말로 답함", InlineDecisionText.ownerQuote("대표님 일정 정리해 줘"), "Answered from your words", ""] {
            XCTAssertEqual(OwnerName.calling(text, nil), text); XCTAssertEqual(OwnerName.calling(text, ""), text)
        }
        XCTAssertEqual(InlineDecisionText.ownerQuote("대표님 일정 정리해 줘"), "근거로 든 대표님 말: '대표님 일정 정리해 줘'")
        XCTAssertEqual(OwnerNameText.greeting(""), "안녕하세요, 대표님. 무엇을 도와드릴까요?")
    }

    func testNameTakesTheRightParticle() {
        XCTAssertEqual(OwnerName.calling("대표님이 답을 바꿈", "민수"), "민수가 답을 바꿈")
        XCTAssertEqual(OwnerName.calling("대표님이 답을 바꿈", "대장"), "대장이 답을 바꿈")
        XCTAssertEqual(OwnerName.calling("대표님을 부르고 대표님은 대표님으로 남는다", "민수"), "민수를 부르고 민수는 민수로 남는다")
        XCTAssertEqual(OwnerName.calling("켜면 대표님 말은 비서가 받아", "Alex"), "켜면 Alex 말은 비서가 받아")
        XCTAssertEqual(InlineDecisionText.ownerQuote("대표님 일정 정리해 줘", owner: "대장"), "근거로 든 대장 말: '대표님 일정 정리해 줘'", "한 말 속의 글자는 바꾸지 않는다")
        XCTAssertEqual(OwnerNameText.greeting("대장"), "안녕하세요, 대장. 무엇을 도와드릴까요?")
    }

    @MainActor func testSavingAndResetting() async throws {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let deadline = ContinuousClock.now + .seconds(15)
        while !(store.connectionStatus == .connected && store.canWrite && store.writeRevisions?.settings != nil), ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertNil(store.ownerName)
        let failure = await store.saveOwnerName("대장")
        XCTAssertNil(failure)
        XCTAssertEqual(store.ownerName, "대장")
        XCTAssertEqual(store.calling("대표님이 뺌"), "대장이 뺌")
        XCTAssertEqual(store.bootstrap?.settings.permissionMode, store.reviewedSettings?.permissionMode, "다른 설정은 그대로다")
        let undone = await store.saveOwnerName("")
        XCTAssertNil(undone)
        XCTAssertNil(store.ownerName); XCTAssertEqual(store.calling("대표님이 뺌"), "대표님이 뺌")
    }

    @MainActor func testSettingsNoticeTheName() {
        var draft = Settings()
        XCTAssertEqual(SettingsView.signature(draft), SettingsView.signature(Settings()))
        draft.ownerAddress = "대장"
        XCTAssertNotEqual(SettingsView.signature(draft), SettingsView.signature(Settings()))
        XCTAssertTrue(SettingsView.generalEdited(draft, Settings()))
        draft.ownerAddress = ""
        XCTAssertFalse(SettingsView.generalEdited(draft, Settings()), "비워 둔 것은 바뀐 것이 아니다")
    }
}
