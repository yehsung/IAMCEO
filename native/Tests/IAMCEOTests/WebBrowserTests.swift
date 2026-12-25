import Foundation
import XCTest
@testable import IAMCEO

/// 0.5.0 웹 일에 쓸 브라우저 고르기: 모양 읽기와 보내기, 이름, 옛 서버, 견본 서버.
@MainActor
final class WebBrowserTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }

    func testChoiceTravelsBothWays() throws {
        for (json, choice) in [(#"{"kind":"own"}"#, WebBrowserChoice.own), (#"{"kind":"aside"}"#, .aside), (#"{"kind":"custom","name":"내 브라우저"}"#, .custom("내 브라우저"))] {
            XCTAssertEqual(try decode(WebBrowserChoice.self, json), choice)
            let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(SettingsPatchRequest(webBrowser: choice))) as? NSDictionary
            XCTAssertEqual(sent, ["webBrowser": try JSONSerialization.jsonObject(with: Data(json.utf8))] as NSDictionary)
        }
        XCTAssertEqual(try decode(WebBrowserChoice.self, #"{"kind":"newer","port":1}"#), .unknown)
        XCTAssertEqual(try decode(WebBrowserChoice.self, #"{"kind":"custom"}"#), .unknown, "이름이 없으면 고른 것으로 보지 않는다")
        XCTAssertNoThrow(try JSONEncoder().encode(WebBrowserChoice.unknown), "설정이 바뀌었는지 견주는 글자가 비지 않게 한다")
    }

    /// 옛 서버에는 칸이 없고, 모양이 틀려도 설정의 나머지를 읽는다. 고르기는 바로 저장하므로 설정 창의 저장에는 싣지 않는다.
    func testSettingsAndOldServers() throws {
        XCTAssertNil(try decode(Settings.self, "{}").webBrowser)
        let odd = try decode(Settings.self, #"{"webBrowser":7,"maxConcurrentTurns":9}"#)
        XCTAssertNil(odd.webBrowser); XCTAssertEqual(odd.maxConcurrentTurns, 9)
        XCTAssertFalse(ServerFeatures(try decode(CapabilityFlags.self, "{}")).webBrowserChoice)
        XCTAssertTrue(ServerFeatures(try decode(CapabilityFlags.self, #"{"webBrowserChoice":true}"#)).webBrowserChoice)
        let base = Settings(); var draft = base
        draft.webBrowser = .aside
        XCTAssertNil(AppStore.settingsPatch(base: base, draft: draft).webBrowser)
        XCTAssertEqual(try decode(WebBrowserInfo.self, "{}"), WebBrowserInfo())
    }

    func testNameRules() {
        XCTAssertEqual(WebBrowserChoice.savedName("  Claude in Chrome \n"), "Claude in Chrome")
        for bad in ["", "   ", "가\n나", "a\u{0007}b", "a\u{2028}b", "내 `Chrome`", "<b>", "a\u{202E}b", String(repeating: "가", count: 41)] { XCTAssertNil(WebBrowserChoice.savedName(bad)) }
        XCTAssertNotNil(WebBrowserChoice.savedName(String(repeating: "가", count: 40)))
    }

    /// 받은 만큼과 '새 판으로 바꾸는 중'은 따로 온다.
    func testProgressReadsEachPart() throws {
        func progress(_ json: String) throws -> SiteLoginState.Progress? {
            try decode(SiteLoginState.self, #"{"id":"d","phase":"preparing","attempt":"a","origin":"https://a.kr","host":"a.kr","domain":"a.kr","progress":\#(json)}"#).progress
        }
        XCTAssertEqual(try progress(#"{"percent":42}"#), SiteLoginState.Progress(percent: 42)); XCTAssertEqual(try progress(#"{"updating":true}"#), SiteLoginState.Progress(updating: true))
        XCTAssertEqual(try progress("{}"), SiteLoginState.Progress())
    }

    func testSampleSwitchesAndClears() async throws {
        let server = SampleServer(language: .ko); defer { server.shutdown() }
        let api = APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: server.session, liteStateEnabled: true)
        do { _ = try await api.webBrowser(); XCTFail("이 기능을 모르는 서버") } catch { XCTAssertEqual((error as? APIError)?.status, 404) }
        server.useWebBrowser("missing")
        let info = try await api.webBrowser()
        XCTAssertEqual(info, WebBrowserInfo(aside: false, logins: true))
        let cleared = try await api.clearSiteLogins()
        XCTAssertFalse(cleared.logins)
        let saved = try await api.patchSettings(request: SettingsPatchRequest(webBrowser: .custom("내 브라우저")), revision: 1)
        XCTAssertEqual(saved.settings.webBrowser, .custom("내 브라우저"))
    }
}
