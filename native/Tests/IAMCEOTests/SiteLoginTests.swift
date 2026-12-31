import CoreGraphics
import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0 대화창에서 사이트 로그인: 모양 읽기, 비밀 값의 몸, 비우는 때, 다시 보내지 않기, 화면 보기, 견본 서버.
@MainActor
final class SiteLoginTests: XCTestCase {
    private let card = DecisionSiteLogin(origin: "https://go.example.kr", host: "go.example.kr", domain: "example.kr", reason: "자료 받기",
                                         fields: .init(id: true, password: true), state: .asked)
    private func state(_ phase: SiteLoginState.Phase = .ready, _ reason: SiteLoginState.Reason? = nil, attempt: String = "a1",
                       host: String = "go.example.kr", change: (inout SiteLoginState) -> Void = { _ in }) -> SiteLoginState {
        var value = SiteLoginState(id: "d", phase: phase, reason: reason, attempt: attempt, origin: "https://\(host)", host: host, domain: "example.kr",
                                   fields: .init(id: true, password: true))
        change(&value)
        return value
    }
    private func filled(_ server: FakeSiteLogin) async -> SiteLoginModel {
        let model = SiteLoginModel(id: "d", card: card)
        await model.refresh(server)
        model.loginID = " kim "; model.password = "pw-Fixture 1"
        return model
    }

    // MARK: 모양

    func testDecodingKeepsUnknownValuesReadable() throws {
        let json = #"{"id":"d","phase":"dancing","reason":"new_reason","attempt":"a","origin":"https://go.example.kr","host":"go.example.kr","domain":"example.kr","fields":{"id":true},"viewOnly":"new_kind","wrong":0}"#
        let value = try JSONDecoder().decode(SiteLoginState.self, from: Data(json.utf8))
        XCTAssertEqual(value.phase, .unknown); XCTAssertEqual(value.reason, .unknown); XCTAssertEqual(value.viewOnly, .unknown)
        XCTAssertEqual(value.fields, SiteLoginFields(id: true, password: false))
        XCTAssertEqual(SiteLoginStage.of(card: card, state: value, asking: false), .page, "모르는 단계에서는 비밀번호 칸을 보이지 않는다")
        XCTAssertThrowsError(try JSONDecoder().decode(DecisionSiteLogin.self, from: Data(#"{"reason":"주소 없음"}"#.utf8)), "주소가 없으면 로그인 카드가 아니다")
    }

    func testServerFeaturesDefaultOff() throws {
        let old = ServerFeatures(try JSONDecoder().decode(CapabilityFlags.self, from: Data("{}".utf8)))
        XCTAssertFalse(old.siteLogin); XCTAssertFalse(old.siteLoginView)
        let new = ServerFeatures(try JSONDecoder().decode(CapabilityFlags.self, from: Data(#"{"siteLogin":true,"siteLoginView":true}"#.utf8)))
        XCTAssertTrue(new.siteLogin); XCTAssertTrue(new.siteLoginView)
    }

    func testSecretTravelsOutsideTheHead() throws {
        let secret = "비밀 \"번호\"\\1", body = try SiteLoginBody.join(SiteLoginSubmitHead(attempt: "a1", origin: "https://go.example.kr", kind: .password, id: "kim", confirmNew: true), Data(secret.utf8))
        let cut = try XCTUnwrap(body.firstIndex(of: 0x0A))
        XCTAssertEqual(String(decoding: body[body.index(after: cut)...], as: UTF8.self), secret)
        XCTAssertEqual(String(decoding: body[..<cut], as: UTF8.self), #"{"attempt":"a1","confirmNew":true,"id":"kim","kind":"password","origin":"https://go.example.kr"}"#)
        XCTAssertFalse(SiteLoginBody.accepts("")); XCTAssertFalse(SiteLoginBody.accepts("a\nb")); XCTAssertFalse(SiteLoginBody.accepts(String(repeating: "a", count: 4_097)))
        XCTAssertTrue(SiteLoginBody.accepts("한글 pw!"))
    }

    func testInputsMatchTheServerShape() throws {
        func object(_ input: SiteLoginInput) throws -> NSDictionary { try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(input)) as? NSDictionary) }
        XCTAssertEqual(try object(.tap(x: 0.5, y: 0.25)), ["kind": "tap", "x": 0.5, "y": 0.25])
        XCTAssertEqual(try object(.scroll(x: 0.5, y: 0.5, dy: -1)), ["kind": "scroll", "x": 0.5, "y": 0.5, "dy": -1])
        XCTAssertEqual(try object(.key(.tab)), ["kind": "key", "key": "tab"])
        XCTAssertEqual(try object(.answer(false)), ["kind": "answer", "ok": false])
    }

    func testAddressEmphasizesTheRealDomain() {
        let trick = SiteLoginAddress.parts(host: "login.go.example.kr.other.com", domain: "other.com")
        XCTAssertEqual(trick.lead, "login.go.example.kr."); XCTAssertEqual(trick.domain, "other.com")
        XCTAssertEqual(SiteLoginAddress.parts(host: "example.kr", domain: "example.kr").lead, "")
        XCTAssertEqual(SiteLoginAddress.parts(host: "badexample.kr", domain: "example.kr").domain, "badexample.kr", "끝 글자만 같은 주소를 나누지 않는다")
    }

    // MARK: 넣기

    func testSubmitSendsOnceAndErases() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        await server.answer(.success(state(.sending, attempt: "a2")))
        await model.submit(server)
        let sent = await server.submits
        XCTAssertEqual(sent.map(\.head), [SiteLoginSubmitHead(attempt: "a1", origin: "https://go.example.kr", kind: .password, id: "kim")])
        XCTAssertEqual(sent.map(\.secret), ["pw-Fixture 1"])
        XCTAssertEqual(model.password, ""); XCTAssertEqual(model.loginID, " kim ", "틀렸을 때 다시 쓰게 아이디는 남긴다")
        XCTAssertEqual(model.stage, .working); XCTAssertEqual(model.pollSeconds, 1); XCTAssertFalse(model.canSubmit)
        await model.submit(server)
        let again = await server.submits.count
        XCTAssertEqual(again, 1)
    }

    func testWrongPasswordShowsTheFieldsAgain() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        await server.answer(.success(state(.sending, attempt: "a2"))); await model.submit(server)
        await server.set(state(.ready, .wrong, attempt: "a2") { $0.wrong = 2; $0.lockWarning = true })
        await model.refresh(server)
        XCTAssertEqual(model.stage, .form); XCTAssertEqual(model.line?.tone, .failure); XCTAssertNotNil(model.line?.detail)
        XCTAssertFalse(model.canSubmit, "비밀번호는 비어 있다"); XCTAssertNil(model.pollSeconds)
        await server.set(state(.ended, .tooMany, attempt: "a3")); await model.refresh(server)
        XCTAssertEqual(model.stage, .page, "세 번 틀리면 칸을 거둔다")
    }

    func testLostAnswerIsAskedNotResent() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        await server.answer(.failure(URLError(.networkConnectionLost)))
        await model.submit(server)
        XCTAssertEqual(model.stage, .working); XCTAssertEqual(model.password, "pw-Fixture 1"); XCTAssertFalse(model.canSubmit)
        // 차례가 그대로다: 서버는 받지 않았다.
        await model.refresh(server)
        XCTAssertEqual(model.notice, .notSent); XCTAssertEqual(model.stage, .form); XCTAssertEqual(model.password, "pw-Fixture 1"); XCTAssertTrue(model.canSubmit)
        // 차례가 바뀌었다: 받은 것이므로 비우고 서버의 상태를 보인다.
        await server.answer(.failure(APIError(status: 502, message: "Bad gateway")))
        await model.submit(server)
        await server.set(state(.checking, attempt: "a2")); await model.refresh(server)
        XCTAssertEqual(model.password, ""); XCTAssertNil(model.notice); XCTAssertEqual(model.stage, .working)
        let count = await server.submits.count
        XCTAssertEqual(count, 2, "대표가 누른 두 번뿐이다")
    }

    func testBusyBrowserKeepsWhatWasTyped() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        await server.answer(.failure(APIError(status: 409, message: "", code: "site_login_busy")))
        await server.set(state { $0.busy = .init(project: "다른 일") })
        await model.submit(server)
        XCTAssertEqual(model.password, "pw-Fixture 1"); XCTAssertFalse(model.canSubmit); XCTAssertEqual(model.pollSeconds, 5)
        XCTAssertEqual(model.line?.text, SiteLoginText.busy("다른 일"))
        await server.set(state()); await model.refresh(server)
        XCTAssertTrue(model.canSubmit)
        let count = await server.submits.count
        XCTAssertEqual(count, 1, "비어도 저절로 넣지 않는다")
    }

    /// Mac 이 전용 브라우저를 받는 동안: 칸을 그리지 않고, 모습을 저절로 다시 묻고, 다 받으면 칸이 나온다.
    func testPreparingShowsProgressWithoutFields() async throws {
        let json = #"{"id":"d","phase":"preparing","attempt":"a1","origin":"https://go.example.kr","host":"go.example.kr","domain":"example.kr","fields":{"id":true,"password":true},"wrong":0,"progress":{"percent":42}}"#
        let server = FakeSiteLogin(try JSONDecoder().decode(SiteLoginState.self, from: Data(json.utf8))), model = await filled(server)
        XCTAssertEqual(model.stage, .preparing); XCTAssertFalse(model.canSubmit); XCTAssertEqual(model.pollSeconds, 2)
        XCTAssertEqual(model.line?.tone, .working); XCTAssertTrue(model.line?.text.contains("42%") == true)
        await model.submit(server)
        let sent = await server.submits
        XCTAssertTrue(sent.isEmpty)
        await server.set(state(.preparing, .noSpace)); await model.refresh(server)
        XCTAssertEqual(model.line?.tone, .warning); XCTAssertTrue(model.line?.text.contains("3GB") == true); XCTAssertEqual(model.pollSeconds, 10)
        await server.set(state(attempt: "a2")); await model.refresh(server)
        XCTAssertEqual(model.stage, .form); XCTAssertNil(model.pollSeconds)
    }

    /// Aside 를 골랐는데 그 Mac 에 없다: 칸을 그리지 않고, 저절로 바꾸지 않는다.
    func testMissingAsideOffersTheSwitch() async {
        let server = FakeSiteLogin(state(.preparing, .noAside) { $0.browser = .aside }), model = await filled(server)
        XCTAssertEqual(model.stage, .preparing); XCTAssertTrue(model.asideMissing); XCTAssertFalse(model.canSubmit); XCTAssertEqual(model.pollSeconds, 10)
        XCTAssertEqual(model.line?.tone, .warning); XCTAssertTrue(model.line?.text.contains("Aside") == true)
        model.report("바꾸지 못함")
        XCTAssertEqual(model.line?.detail, "바꾸지 못함", "누른 것이 안 된 까닭도 보인다")
        await server.set(state(attempt: "a2")); await model.refresh(server)
        XCTAssertEqual(model.browser, .own); XCTAssertEqual(model.stage, .form); XCTAssertFalse(model.asideMissing)
    }

    /// 다 받은 뒤 화면을 여는 동안과, 받을 것이 없는 Aside 에서는 받는 중이라고 말하지 않는다.
    func testOpeningThePageIsNotADownload() async {
        for next in [state(.preparing) { $0.progress = .init(percent: 100) }, state(.preparing) { $0.browser = .aside; $0.progress = .init(percent: 40) }] {
            let model = SiteLoginModel(id: "d", card: card)
            await model.refresh(FakeSiteLogin(next))
            XCTAssertEqual(model.line?.text, "로그인 화면을 여는 중이에요"); XCTAssertEqual(model.stage, .preparing)
        }
    }

    /// 직접 정한 브라우저: 서버가 넣을 수 없으므로 상태를 읽기 전에도 칸을 보이지 않고, 누르면 그대로 끝난다.
    func testChosenBrowserIsSignedInByHand() async {
        var mine = card
        mine.browser = .custom("내 브라우저")
        let server = FakeSiteLogin(state { $0.browser = .custom("내 브라우저") }), model = SiteLoginModel(id: "d", card: mine)
        model.loginID = "kim"; model.password = "pw"
        XCTAssertEqual(model.stage, .byHand); XCTAssertFalse(model.canSubmit)
        XCTAssertEqual(model.line?.text, "Mac의 내 브라우저에서 로그인한 뒤 '로그인했어요'를 눌러 주세요")
        await model.refresh(server)
        XCTAssertEqual(model.stage, .byHand); XCTAssertNil(model.pollSeconds)
        await server.set(state(.done)); await model.check(server)
        let checks = await server.checks, sent = await server.submits
        XCTAssertEqual(checks, [false]); XCTAssertTrue(sent.isEmpty); XCTAssertEqual(model.stage, .done)
    }

    /// 카드의 글은 고른 브라우저에 맞는 말만 한다.
    func testWordsFollowTheChosenBrowser() async {
        XCTAssertFalse(SiteLoginText.promise(.own).contains("Aside")); XCTAssertTrue(SiteLoginText.promise(.own).contains("저장하지 않고"))
        XCTAssertFalse(SiteLoginText.promise(.aside).contains("저장하지 않"), "Aside 가 저장하지 않는다고 말하지 않는다")
        XCTAssertTrue(SiteLoginText.viewOnly(.insecure, .aside).contains("Aside")); XCTAssertFalse(SiteLoginText.viewOnly(.insecure).contains("Aside"))
        let server = FakeSiteLogin(state { $0.browser = .aside }), model = SiteLoginModel(id: "d", card: card)
        await model.show(server)
        XCTAssertEqual(model.stage, .form); XCTAssertTrue(model.line?.text.contains("Aside") == true)
        let own = FakeSiteLogin(state()), other = SiteLoginModel(id: "d", card: card)
        await other.show(own)
        XCTAssertTrue(other.line?.text.contains("Google Chrome for Testing") == true)
    }

    func testAnotherAddressErasesAndIsNotSent() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        await server.answer(.failure(APIError(status: 409, message: "", code: "site_login_moved")))
        await server.set(state(.ready, .moved, attempt: "a2", host: "login.example.kr"))
        await model.submit(server)
        XCTAssertEqual(model.password, ""); XCTAssertEqual(model.host, "login.example.kr"); XCTAssertEqual(model.notice, .moved)
        // 상태를 읽기 전에 누른 때에도, 보던 주소와 다르면 보내지 않는다.
        let early = SiteLoginModel(id: "d", card: card)
        early.loginID = "kim"; early.password = "pw"
        await early.submit(server)
        XCTAssertEqual(early.password, ""); XCTAssertEqual(early.notice, .moved)
        let count = await server.submits.count
        XCTAssertEqual(count, 1)
    }

    func testNewSiteAsksForTheAddressFirst() async {
        let server = FakeSiteLogin(state { $0.newSite = true }), model = await filled(server)
        await model.submit(server)
        var sent = await server.submits
        XCTAssertTrue(sent.isEmpty); XCTAssertTrue(model.confirming)
        await server.answer(.success(state(.sending, attempt: "a2") { $0.newSite = true }))
        await model.submit(server, confirmed: true)
        sent = await server.submits
        XCTAssertEqual(sent.first?.head.confirmNew, true); XCTAssertFalse(model.confirming)
    }

    func testCodeStep() async {
        let server = FakeSiteLogin(state(.code)), model = SiteLoginModel(id: "d", card: card)
        await model.refresh(server)
        XCTAssertEqual(model.stage, .code)
        model.code = "123456 "
        await server.answer(.success(state(.sending, attempt: "a2")))
        await model.submit(server)
        let sent = await server.submits
        XCTAssertEqual(sent.map(\.head), [SiteLoginSubmitHead(attempt: "a1", origin: "https://go.example.kr", kind: .code)]); XCTAssertEqual(sent.map(\.secret), ["123456"])
        XCTAssertEqual(model.code, "")
    }

    /// 번호를 물으며 처음 보는 주소로 넘어갔다: 카드에서 확인한 주소가 아니므로 한 번 더 묻는다.
    func testCodeOnAnotherAddressAsksFirst() async {
        let server = FakeSiteLogin(state(.code, host: "otp.other.com") { $0.newSite = true; $0.domain = "other.com" }), model = SiteLoginModel(id: "d", card: card)
        await model.refresh(server)
        XCTAssertEqual(model.line?.text, "로그인 화면이 다른 주소로 넘어갔어요. 위 주소가 맞는지 확인해 주세요")
        model.code = "123456"
        await model.submit(server)
        var sent = await server.submits
        XCTAssertTrue(sent.isEmpty); XCTAssertTrue(model.confirming)
        await model.refresh(server)
        XCTAssertTrue(model.confirming, "상태를 다시 읽어도 묻던 것이 남는다"); XCTAssertEqual(model.code, "123456")
        await server.answer(.success(state(.sending, attempt: "a2", host: "otp.other.com")))
        await model.submit(server, confirmed: true)
        sent = await server.submits
        XCTAssertEqual(sent.map(\.head.confirmNew), [true]); XCTAssertFalse(model.confirming)
    }

    /// 넣던 중에 서버가 다시 켜지면 말없이 빈 칸을 보이지 않는다.
    func testRestartWhileSendingIsExplained() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        await server.answer(.success(state(.sending, attempt: "a2"))); await model.submit(server)
        await server.set(state(attempt: "b1")); await model.refresh(server)
        XCTAssertEqual(model.stage, .form); XCTAssertEqual(model.notice, .reset); XCTAssertNotNil(model.line)
        // 비밀번호를 넣은 뒤였으면 서버가 '확인하지 못함'을 준다.
        await server.answer(.success(state(.sending, attempt: "b2"))); model.password = "pw"; await model.submit(server)
        await server.set(state(.unsure, .unclear, attempt: "c1")); await model.refresh(server)
        XCTAssertEqual(model.stage, .unsure); XCTAssertNil(model.notice)
    }

    func testLinesFitTheMoment() async {
        let server = FakeSiteLogin(state(.ready, .wrong) { $0.fields = .init(id: true, password: false) }), model = SiteLoginModel(id: "d", card: card)
        await model.refresh(server)
        XCTAssertEqual(model.line?.text, "다음으로 넘어가지 않았어요. 아이디를 확인해 주세요")
        await server.set(state { $0.viewOnly = .insecure }); await model.refresh(server)
        XCTAssertEqual(model.stage, .page); XCTAssertEqual(model.line?.text, SiteLoginText.viewOnly(.insecure))
        await server.set(state(.unsure, .codeLocked)); await model.refresh(server)
        XCTAssertEqual(model.stage, .unsure); XCTAssertEqual(model.line?.tone, .warning)
        await server.set(state()); await model.show(server)
        XCTAssertEqual(model.notice, .opened); XCTAssertNotNil(model.line)
        // 세 번을 넘겨 거절되면 이유를 보인다.
        model.loginID = "kim"; model.password = "pw"
        await server.answer(.failure(APIError(status: 409, message: "", code: "site_login_too_many")))
        await model.submit(server)
        XCTAssertEqual(model.password, ""); XCTAssertEqual(model.line?.tone, .failure)
    }

    // MARK: 비우는 때

    func testLeavingErasesSecrets() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        model.leftApp()
        XCTAssertEqual(model.password, ""); XCTAssertEqual(model.notice, .cleared); XCTAssertEqual(model.loginID, " kim ")
        // 지운 것만 말한다: 아이디는 남아 있다.
        XCTAssertEqual(model.line?.text, String(localized: "화면을 벗어나서 보안을 위해 비밀번호를 지웠어요. 다시 입력해 주세요"))
        model.password = "a"; XCTAssertNil(model.notice)
        model.hideDelay = .milliseconds(20)
        // 목록이 카드를 잠깐 떼었다 붙인 때에는 남는다.
        model.appeared(); model.disappeared(); model.appeared()
        try? await Task.sleep(for: .milliseconds(60))
        XCTAssertEqual(model.password, "a")
        model.disappeared()
        _ = await pollUntil("카드가 사라지면 지운다") { model.password.isEmpty }
        model.password = "b"
        await server.set(state(.done)); await model.refresh(server)
        XCTAssertEqual(model.password, ""); XCTAssertEqual(model.loginID, ""); XCTAssertEqual(model.stage, .done)
    }

    func testLeavingTheCodeCardSaysTheCodeWasErased() async {
        let server = FakeSiteLogin(state(.code)), model = await filled(server)
        model.code = "123456"; model.leftApp()
        XCTAssertEqual(model.stage, .code); XCTAssertEqual(model.code, "")
        XCTAssertEqual(model.line?.text, String(localized: "화면을 벗어나서 보안을 위해 인증번호를 지웠어요. 다시 입력해 주세요"))
    }

    func testAnotherServerForgetsEverything() {
        let desk = SiteLoginDesk(), model = desk.model("d", card: card)
        model.loginID = "kim"; model.password = "pw"
        XCTAssertTrue(desk.model("d", card: card) === model)
        desk.reset()
        XCTAssertEqual(model.password, ""); XCTAssertEqual(model.loginID, ""); XCTAssertFalse(desk.model("d", card: card) === model)
    }

    /// 서버가 상태 조회를 거절했으면(4xx) 확인하는 중인 카드라도 더 묻지 않는다. 카드가 바뀌거나 다시 읽히면 잇는다.
    func testRefusedReadStopsAsking() async {
        var checking = card; checking.state = .checking
        let server = FakeSiteLogin(state(.checking)), model = SiteLoginModel(id: "d", card: checking)
        await server.failRead(APIError(status: 404, message: "없음"))
        XCTAssertEqual(model.pollSeconds, 1)
        await model.refresh(server)
        XCTAssertNil(model.pollSeconds)
        await server.failRead(APIError(status: 503, message: "잠시"))
        await model.refresh(server)
        XCTAssertNil(model.pollSeconds)
        var moved = checking; moved.reason = "다른 자료"
        model.adopt(moved)
        XCTAssertNotNil(model.pollSeconds)
        await server.failRead(nil); await model.refresh(server)
        XCTAssertFalse(model.refused); XCTAssertEqual(model.pollSeconds, 1)
    }

    func testUnsureNeedsTheOwnersWord() async {
        let server = FakeSiteLogin(state(.unsure, .unclear)), model = SiteLoginModel(id: "d", card: card)
        await model.refresh(server)
        XCTAssertEqual(model.stage, .unsure); XCTAssertEqual(model.line?.text, SiteLoginText.unclear)
        await server.set(state(.done)); await model.check(server, sure: true)
        let checks = await server.checks
        XCTAssertEqual(checks, [true]); XCTAssertEqual(model.stage, .done)
    }

    // MARK: 화면 보기

    /// 화면이 뜨는 동안 먼저 오는 작은 크기로는 사이트를 열지 않는다.
    func testSmallSizesWhileOpeningAreNotUsed() {
        for size in [CGSize(width: 153.7, height: 0), CGSize(width: 186, height: 126), CGSize(width: 148, height: 34), CGSize(width: 402, height: 0)] { XCTAssertFalse(SiteLoginGeometry.usable(size), "\(size)") }
        for size in [CGSize(width: 402, height: 599), CGSize(width: 320, height: 330), CGSize(width: 402, height: 240), CGSize(width: 900, height: 560)] { XCTAssertTrue(SiteLoginGeometry.usable(size), "\(size)") }
    }
    func testPictureGeometry() {
        let image = CGSize(width: 780, height: 1_200), box = CGSize(width: 390, height: 600)
        let whole = SiteLoginGeometry.frame(image: image, box: box, fitsHeight: false)
        XCTAssertEqual(whole, CGRect(x: 0, y: 0, width: 390, height: 600))
        XCTAssertEqual(SiteLoginGeometry.ratio(of: CGPoint(x: 195, y: 150), in: whole), CGPoint(x: 0.5, y: 0.25))
        // 키보드가 올라와 자리가 줄면 누른 칸이 보이게 올리고, 그림 끝을 넘지 않는다.
        let small = CGSize(width: 390, height: 300)
        XCTAssertEqual(SiteLoginGeometry.frame(image: image, box: small, fitsHeight: false, focusY: 0.6).minY, -210, accuracy: 0.01)
        XCTAssertEqual(SiteLoginGeometry.frame(image: image, box: small, fitsHeight: false, focusY: 0.95).minY, -300, accuracy: 0.01)
        XCTAssertEqual(SiteLoginGeometry.frame(image: image, box: small, fitsHeight: false, focusY: 0.1).minY, 0, accuracy: 0.01)
        let desk = SiteLoginGeometry.frame(image: image, box: CGSize(width: 900, height: 600), fitsHeight: true)
        XCTAssertEqual(desk, CGRect(x: 255, y: 0, width: 390, height: 600))
        XCTAssertNil(SiteLoginGeometry.ratio(of: CGPoint(x: 10, y: 10), in: desk), "그림 밖은 누르지 않는다")
    }

    func testViewerEntersOnlyIntoTheRightField() async {
        let server = FakeSiteLogin(state()), viewer = SiteLoginViewer(model: SiteLoginModel(id: "d", card: card))
        await server.show(SiteLoginFrame(seq: 1, origin: "https://go.example.kr", host: "go.example.kr", domain: "example.kr", secure: true))
        let run = Task { await viewer.run(server, width: 100, height: 5_000) }
        defer { run.cancel() }
        _ = await pollUntil("화면이 열린다") { viewer.link == .live }
        let size = await server.size
        XCTAssertEqual(size, [320, 1_600], "서버가 받는 크기로 맞춘다")
        viewer.text = "pw"; await viewer.enter(server)
        XCTAssertEqual(viewer.hint, .needsField)
        await server.show(SiteLoginFrame(seq: 2, origin: "https://go.example.kr", host: "go.example.kr", focus: .init(origin: "https://id.example.com", password: false)))
        _ = await pollUntil("초점") { viewer.frame?.seq == 2 }
        await viewer.enter(server)
        XCTAssertEqual(viewer.hint, .needsPassword); XCTAssertEqual(viewer.address, "https://id.example.com")
        viewer.hidden = false
        XCTAssertEqual(viewer.text, "", "보이게 바꾸면 적던 것을 지운다")
        viewer.text = "홍길동"; await viewer.enter(server)
        var texts = await server.texts
        XCTAssertEqual(texts.map(\.head), [SiteLoginTextHead(origin: "https://id.example.com", hidden: false)]); XCTAssertEqual(texts.map(\.secret), ["홍길동"])
        XCTAssertEqual(viewer.text, "")
        await server.show(SiteLoginFrame(seq: 3, origin: "https://go.example.kr", host: "go.example.kr", focus: .init(origin: "https://go.example.kr", password: true)))
        _ = await pollUntil("비밀번호 칸") { viewer.frame?.seq == 3 }
        XCTAssertTrue(viewer.hidden, "비밀번호 칸을 누르면 다시 가린다"); XCTAssertFalse(viewer.canReveal)
        // 답을 듣지 못하면 다시 넣지 않고 화면을 보게 한다.
        await server.failText(URLError(.timedOut)); viewer.text = "pw"; await viewer.enter(server)
        texts = await server.texts
        XCTAssertEqual(texts.count, 2); XCTAssertEqual(viewer.hint, .uncertain); XCTAssertEqual(viewer.text, "")
    }

    /// '다시 시작'은 앞 화면의 그림과 번호를 버린다. 남으면 옛 그림을 보며 새 화면을 누른다.
    func testViewerRestartForgetsTheOldPicture() async {
        let server = FakeSiteLogin(state()), viewer = SiteLoginViewer(model: SiteLoginModel(id: "d", card: card))
        await server.show(SiteLoginFrame(seq: 40, origin: "https://go.example.kr", host: "go.example.kr"))
        let run = Task { await viewer.run(server, width: 390, height: 600) }
        _ = await pollUntil("앞 화면") { viewer.frame?.seq == 40 }
        run.cancel(); await run.value
        viewer.restart()
        XCTAssertNil(viewer.frame); XCTAssertNil(viewer.picture); XCTAssertEqual(viewer.link, .opening)
        await server.show(SiteLoginFrame(seq: 1, origin: "https://go.example.kr", host: "go.example.kr"))
        let again = Task { await viewer.run(server, width: 390, height: 600) }
        defer { again.cancel() }
        _ = await pollUntil("새 화면의 첫 그림") { viewer.frame?.seq == 1 }
    }

    /// 화면 보기에서도 처음 보는 주소는 한 번 묻고, 적던 것은 남긴다.
    func testViewerAsksForANewAddress() async {
        let server = FakeSiteLogin(state()), viewer = SiteLoginViewer(model: SiteLoginModel(id: "d", card: card)), origin = "https://id.other.com"
        await server.show(SiteLoginFrame(seq: 1, origin: origin, host: "id.other.com", focus: .init(origin: origin, password: true)))
        let run = Task { await viewer.run(server, width: 390, height: 600) }
        defer { run.cancel() }
        _ = await pollUntil("화면") { viewer.link == .live && viewer.frame != nil }
        await server.failText(APIError(status: 409, message: "", code: "site_login_confirm_new"))
        viewer.text = "pw"; await viewer.enter(server)
        XCTAssertEqual(viewer.confirming, origin); XCTAssertEqual(viewer.text, "pw"); XCTAssertNil(viewer.hint)
        await server.failText(nil)
        await viewer.enter(server, confirmed: origin)
        let texts = await server.texts
        XCTAssertEqual(texts.map(\.head.confirmNew), [nil, true]); XCTAssertNil(viewer.confirming); XCTAssertEqual(viewer.text, "")
    }

    func testViewerStopsWhenAnotherDeviceTakesOver() async {
        let server = FakeSiteLogin(state()), viewer = SiteLoginViewer(model: SiteLoginModel(id: "d", card: card))
        await server.failFrame(APIError(status: 403, message: "", code: "site_login_not_viewing"))
        await viewer.run(server, width: 390, height: 600)
        XCTAssertEqual(viewer.link, .elsewhere)
        await viewer.run(server, width: 390, height: 600)
        var views = await server.views
        XCTAssertEqual(views, 1, "저절로 되찾지 않는다")
        await server.failFrame(APIError(status: 409, message: "닫힘", code: "site_login_gone"))
        viewer.restart(); await viewer.run(server, width: 390, height: 600)
        views = await server.views
        XCTAssertEqual(views, 2); XCTAssertEqual(viewer.link, .ended("시간이 지나 화면을 닫았어요. 다시 시작해 주세요"))
    }

    /// 닫힌 화면에는 '다시 시작' 하나만 남는다: 입력칸과 키를 그리지 않고, 적던 글도 남기지 않는다.
    func testAClosedViewerTakesNoInput() async {
        let server = FakeSiteLogin(state()), viewer = SiteLoginViewer(model: SiteLoginModel(id: "d", card: card))
        XCTAssertFalse(viewer.closed)
        await server.show(SiteLoginFrame(seq: 1, origin: "https://go.example.kr", host: "go.example.kr"))
        let run = Task { await viewer.run(server, width: 390, height: 600) }
        _ = await pollUntil("화면") { viewer.link == .live }
        XCTAssertFalse(viewer.closed)
        viewer.text = "pw"
        await server.failFrame(APIError(status: 409, message: "", code: "site_login_gone"))
        await run.value
        XCTAssertTrue(viewer.closed); XCTAssertEqual(viewer.text, ""); XCTAssertFalse(viewer.canEnter)
        viewer.restart()
        XCTAssertFalse(viewer.closed)
        // 다른 까닭은 서버의 글 그대로다.
        let other = APIError(status: 409, message: "", code: "site_login_no_answer")
        XCTAssertEqual(SiteLoginText.ended(other), other.localizedDescription)
    }

    /// 아이디 칸을 눌렀는데 가려져 있으면 적기 전에 눈 버튼부터 알린다. 가린 글은 여전히 비밀번호 칸에만 간다.
    func testThePromptTellsToRevealBeforeAnIDField() async {
        let server = FakeSiteLogin(state()), viewer = SiteLoginViewer(model: SiteLoginModel(id: "d", card: card)), origin = "https://go.example.kr"
        XCTAssertEqual(viewer.prompt, "비밀번호 칸을 누른 뒤 입력"); XCTAssertFalse(viewer.needsReveal)
        await server.show(SiteLoginFrame(seq: 1, origin: origin, host: "go.example.kr", focus: .init(origin: origin, password: false)))
        let run = Task { await viewer.run(server, width: 390, height: 600) }
        defer { run.cancel() }
        _ = await pollUntil("아이디 칸") { viewer.frame?.seq == 1 }
        XCTAssertTrue(viewer.needsReveal); XCTAssertEqual(viewer.prompt, "눈 버튼을 누른 뒤 입력")
        viewer.hidden = false
        XCTAssertFalse(viewer.needsReveal); XCTAssertEqual(viewer.prompt, "칸을 누른 뒤 여기에 입력")
        await server.show(SiteLoginFrame(seq: 2, origin: origin, host: "go.example.kr", focus: .init(origin: origin, password: true)))
        _ = await pollUntil("비밀번호 칸") { viewer.frame?.seq == 2 }
        XCTAssertFalse(viewer.needsReveal); XCTAssertEqual(viewer.prompt, "비밀번호 칸을 누른 뒤 입력")
    }

    // MARK: 닫힌 까닭

    private func closed(_ change: (inout [String: Any]) -> Void = { _ in }) throws -> Decision {
        var value: [String: Any] = ["id": "d", "projectId": "p", "who": "PM", "title": "사이트 로그인", "status": "closed", "textLang": "ko",
                                    "closeReason": "사이트에서 이 브라우저의 로그인을 막아 닫았어요", "closeReasonText": ["code": "card.site_login_refused"],
                                    "siteLogin": ["origin": "https://go.example.kr", "host": "go.example.kr", "domain": "example.kr", "reason": "자료 받기",
                                                  "fields": ["id": true, "password": true], "state": "closed"]]
        change(&value)
        return try JSONDecoder().decode(Decision.self, from: JSONSerialization.data(withJSONObject: value))
    }

    func testTheClosedCardSaysWhy() throws {
        XCTAssertEqual(SiteLoginText.closeReason(try closed()), "사이트에서 이 브라우저의 로그인을 막아 닫았어요")
        // 까닭의 코드를 주지 않는 옛 서버, 빈 까닭, 대표가 '로그인하지 않기'를 고른 카드는 지금 글을 쓴다.
        XCTAssertNil(SiteLoginText.closeReason(try closed { $0["closeReasonText"] = nil }))
        XCTAssertNil(SiteLoginText.closeReason(try closed { $0["closeReason"] = " " }))
        XCTAssertNil(SiteLoginText.closeReason(try closed { $0["status"] = "delivered" }))
    }

    /// 누르자마자 막혔다는 답을 들으면 닫힌 카드가 오기 전에도 까닭을 안다.
    func testARefusedSiteIsRememberedUntilTheCardCloses() async {
        let server = FakeSiteLogin(state()), model = await filled(server)
        XCTAssertFalse(model.blockedBySite)
        await server.answer(.failure(APIError(status: 409, message: "", code: "site_login_refused")))
        await model.submit(server)
        XCTAssertTrue(model.blockedBySite)
        XCTAssertEqual(SiteLoginText.refusedBySite, "사이트에서 이 브라우저의 로그인을 막아 닫았어요")
    }

    // MARK: 견본 서버

    private func sample(_ kinds: [SampleSiteLogin.Kind]) throws -> (SampleServer, APIClient) {
        let server = SampleServer(language: .ko)
        server.siteLoginKinds = kinds
        server.seedSecretaryProject()
        return (server, APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: server.session, liteStateEnabled: true))
    }

    func testSampleShowsEveryState() async throws {
        let kinds = SampleSiteLogin.kinds("all"), (server, api) = try sample(kinds)
        defer { server.shutdown() }
        let project: ProjectState = try await api.request("/api/projects/\(SampleSecretaryWorkspace.projectID)/state")
        let cards = project.decisions.filter { $0.siteLogin != nil }
        XCTAssertEqual(cards.count, kinds.count)
        for kind in kinds {
            let id = SampleSiteLogin.decisionID(kind), decision = try XCTUnwrap(cards.first { $0.id == id }), card = try XCTUnwrap(decision.siteLogin)
            XCTAssertTrue(decision.answersInChat)
            let model = SiteLoginModel(id: id, card: card)
            await model.refresh(api)
            let wanted: SiteLoginStage = switch kind {
            case .ready, .new, .idonly, .password, .wrong, .wrong2, .expired, .failed, .busy, .moved, .long, .lost, .codeflow, .manual, .aside: .form
            case .locked, .keypad, .captcha, .noform, .asideinsecure: .page
            case .preparing, .updating, .nospace, .nointernet, .nobrowser, .noaside: .preparing
            case .byhand: .byHand
            case .sending, .checking: .working
            case .code, .wrongcode: .code
            case .unsure, .stillout, .change, .blocked: .unsure
            case .view: .viewing
            case .done: .done
            case .skipped: .closed
            }
            XCTAssertEqual(model.stage, wanted, kind.rawValue)
        }
    }

    func testSampleSignsInThroughTheCode() async throws {
        let (server, api) = try sample([.codeflow]); defer { server.shutdown() }
        let id = SampleSiteLogin.decisionID(.codeflow), model = SiteLoginModel(id: id, card: card)
        await model.refresh(api)
        model.loginID = "kim"; model.password = "pw"
        await model.submit(api); XCTAssertEqual(model.stage, .working)
        await model.refresh(api); await model.refresh(api)
        XCTAssertEqual(model.stage, .code)
        model.code = "000000"; await model.submit(api)
        for _ in 0..<4 { await model.refresh(api) }
        XCTAssertEqual(model.stage, .done)
        let decision: Decision = try await api.request("/api/decisions/\(id)")
        XCTAssertEqual(decision.status, "delivered"); XCTAssertEqual(decision.siteLogin?.state, .done)
    }

    func testSampleLostConnection() async throws {
        let (server, api) = try sample([.lost]); defer { server.shutdown() }
        let model = SiteLoginModel(id: SampleSiteLogin.decisionID(.lost), card: card)
        await model.refresh(api)
        model.loginID = "kim"; model.password = "pw"
        await model.submit(api)
        XCTAssertEqual(model.line?.text, SiteLoginText.asking)
        await model.refresh(api)
        XCTAssertEqual(model.notice, .notSent); XCTAssertEqual(model.password, "pw")
    }

    func testSamplePicture() async throws {
        let (server, api) = try sample([.view]); defer { server.shutdown() }
        let id = SampleSiteLogin.decisionID(.view), start = try await api.viewSiteLogin(id: id, width: 390, height: 640)
        XCTAssertEqual(start.state.phase, .view)
        let first = try await api.siteLoginFrame(id: id, key: start.key, after: 0), frame = try XCTUnwrap(first)
        XCTAssertGreaterThan(Data(base64Encoded: frame.image)?.count ?? 0, 1_000)
        let same = try await api.siteLoginFrame(id: id, key: start.key, after: frame.seq)
        XCTAssertNil(same)
        try await api.siteLoginInput(id: id, key: start.key, input: .tap(x: 0.5, y: 0.38))
        let next = try await api.siteLoginFrame(id: id, key: start.key, after: frame.seq)
        XCTAssertEqual(next?.focus?.password, true)
        do { _ = try await api.siteLoginFrame(id: id, key: "other", after: 0); XCTFail("다른 기기의 번호는 거절한다") } catch { XCTAssertEqual((error as? APIError)?.code, "site_login_not_viewing") }
    }
}

/// 정해 둔 답을 주고 받은 것을 적어 두는 서버. 시험 안의 지어낸 값만 다룬다.
private actor FakeSiteLogin: SiteLoginService {
    struct Submit: Sendable { let head: SiteLoginSubmitHead; let secret: String }
    struct Text: Sendable { let head: SiteLoginTextHead; let secret: String }
    private var now: SiteLoginState
    private var reply: Result<SiteLoginState, any Error>?
    private var frame: SiteLoginFrame?
    private var frameError: (any Error)?
    private var textError: (any Error)?
    private var readError: (any Error)?
    private(set) var reads = 0
    private(set) var submits: [Submit] = []
    private(set) var checks: [Bool] = []
    private(set) var texts: [Text] = []
    private(set) var size: [Int] = []
    private(set) var views = 0

    init(_ state: SiteLoginState) { now = state }
    func set(_ state: SiteLoginState) { now = state }
    func answer(_ result: Result<SiteLoginState, any Error>) { reply = result; if case .success(let next) = result { now = next } }
    func show(_ next: SiteLoginFrame) { frame = next }
    func failFrame(_ error: any Error) { frameError = error }
    func failText(_ error: (any Error)?) { textError = error }

    func failRead(_ error: (any Error)?) { readError = error }
    func siteLogin(id: String) async throws -> SiteLoginState {
        reads += 1
        if let readError { throw readError }
        return now
    }
    func submitSiteLogin(id: String, head: SiteLoginSubmitHead, secret: Data) async throws -> SiteLoginState {
        submits.append(Submit(head: head, secret: String(decoding: secret, as: UTF8.self)))
        return try reply?.get() ?? now
    }
    func checkSiteLogin(id: String, sure: Bool) async throws -> SiteLoginState { checks.append(sure); return now }
    func showSiteLogin(id: String) async throws -> SiteLoginState { now }
    func stopSiteLogin(id: String) async throws -> SiteLoginState { now }
    func viewSiteLogin(id: String, width: Int, height: Int) async throws -> SiteLoginViewStart {
        views += 1; size = [width, height]
        return SiteLoginViewStart(state: now, key: "k")
    }
    func siteLoginFrame(id: String, key: String, after: Int) async throws -> SiteLoginFrame? {
        if let frameError { throw frameError }
        return frame.flatMap { $0.seq > after ? $0 : nil }
    }
    func siteLoginInput(id: String, key: String, input: SiteLoginInput) async throws {}
    func siteLoginText(id: String, key: String, head: SiteLoginTextHead, secret: Data) async throws {
        texts.append(Text(head: head, secret: String(decoding: secret, as: UTF8.self)))
        if let textError { throw textError }
    }
}
