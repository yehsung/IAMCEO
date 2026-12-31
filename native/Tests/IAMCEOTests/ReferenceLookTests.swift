import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.5.0: 촘촘한 '지금 일' 줄, 새 결과, 대화의 시각 줄, 머리 뒤의 흐림, 일하는 아잉이의 노트북.
@MainActor final class ReferenceLookTests: XCTestCase {
    private func request(_ id: String, _ stage: OwnerRequestStage, lead: String? = "답장 문구", note: String? = nil, counts: RequestItemCounts? = nil) -> OwnerRequest {
        var one = OwnerRequest(); one.id = id; one.stage = stage; one.summary = "환불 답장"; one.closeNote = note; one.itemCounts = counts
        one.createdAt = "2026-12-28T01:00:00Z"; one.stageAt = "2026-12-28T02:00:00Z"
        if let lead { var link = OwnerRequestLink(); link.memberId = "m1"; link.memberName = lead; link.delivered = true; one.links = [link] }
        return one
    }

    func testOneLineSaysWhoHowFarAndWhat() {
        let counts = RequestItemCounts(total: 5, done: 3, notDone: 0, open: 2)
        XCTAssertEqual(RequestBoardText.line(request("a", .inProgress, counts: counts), doing: "초안 다듬는 중"), "답장 문구 · 3/5 · 초안 다듬는 중")
        XCTAssertEqual(RequestBoardText.line(request("a", .inProgress)), "답장 문구")
        XCTAssertEqual(RequestBoardText.line(request("a", .assigned)), "배정 · 답장 문구")
        XCTAssertEqual(RequestBoardText.line(request("a", .accepted, lead: nil)), "PM 확인", "'PM 확인 · PM' 처럼 겹치지 않는다")
        XCTAssertEqual(RequestBoardText.line(request("a", .blocked, note: "비밀번호가 없음")), "답장 문구", "막힌 까닭은 아래에 따로 다 보인다")
        XCTAssertEqual(RequestBoardText.line(request("a", .done, note: "세 개를\n올렸어요", counts: counts)), "답장 문구 · 세 개를 올렸어요")
    }

    func testEveryStateHasItsOwnMark() {
        XCTAssertEqual(StatusMarkKind.of(request("a", .received)), .waiting)
        XCTAssertEqual(StatusMarkKind.of(request("a", .blocked)), .blocked)
        XCTAssertEqual(StatusMarkKind.of(request("a", .dropped)), .dropped)
        XCTAssertEqual(StatusMarkKind.of(request("a", .done)), .done)
        XCTAssertEqual(StatusMarkKind.of(request("a", .done), fresh: true), .fresh)
        let shares = [OwnerRequestStage.accepted, .assigned, .inProgress, .reported].compactMap { stage -> Double? in
            if case .progress(let share) = StatusMarkKind.of(request("a", stage)) { share } else { nil }
        }
        XCTAssertEqual(shares.count, 4); XCTAssertEqual(shares, shares.sorted(), "단계가 나아갈수록 더 찬다"); XCTAssertLessThan(shares[3], 1)
    }

    func testFinishedWorkStaysNewUntilItWasSeen() throws {
        let name = "ReferenceLookTests.\(UUID().uuidString)", defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let closed = [request("new", .done), request("old", .done), request("gone", .dropped)]
        XCTAssertNil(RequestSeen.load(namespace: "s", projectID: "p", defaults: defaults))
        func shown(_ section: RequestBoardLine.Section, seen: Set<String>?) -> [String] { RequestBoardLine.lines(OwnerRequestList(closed: closed), seen: seen).filter { $0.section == section }.map(\.id) }
        XCTAssertTrue(shown(.fresh, seen: nil).isEmpty, "처음 여는 프로젝트의 지난 일은 새 결과가 아니다")
        RequestSeen.save(["old"], namespace: "s", projectID: "p", defaults: defaults)
        let seen = RequestSeen.load(namespace: "s", projectID: "p", defaults: defaults)
        XCTAssertEqual(shown(.fresh, seen: seen), ["new"]); XCTAssertEqual(shown(.finished, seen: seen), ["old", "gone"], "취소한 일은 새 결과가 아니다")
        XCTAssertNil(RequestSeen.load(namespace: "s", projectID: "q", defaults: defaults)); XCTAssertNil(RequestSeen.load(namespace: "t", projectID: "p", defaults: defaults))
        RequestSeen.save(["new", "old"], namespace: "s", projectID: "p", defaults: defaults)
        XCTAssertTrue(shown(.fresh, seen: RequestSeen.load(namespace: "s", projectID: "p", defaults: defaults)).isEmpty)
        XCTAssertNil(RequestSeen.load(namespace: "s", projectID: "p", defaults: nil), "견본은 남기지 않는다")
    }

    func testTheTimeLineSpeaksLikeAPerson() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "Asia/Seoul")), now = try XCTUnwrap(parseISODate("2026-12-28T09:00:00Z"))
        func text(_ iso: String, _ twelve: Bool = true) throws -> String { ChatDates.moment(try XCTUnwrap(parseISODate(iso)), now: now, twelve: twelve, zone: zone) }
        XCTAssertEqual(try text("2026-12-28T06:48:00Z"), "오늘 오후 3:48")
        XCTAssertEqual(try text("2026-12-28T06:48:00Z", false), "오늘 15:48")
        XCTAssertEqual(try text("2026-12-27T00:05:00Z"), "어제 오전 9:05")
        XCTAssertEqual(try text("2026-12-24T06:48:00Z"), "12월 24일 오후 3:48")
        XCTAssertEqual(try text("2025-12-24T06:48:00Z"), "2025년 12월 24일 오후 3:48")
    }

    #if os(iOS)
    func testTheHeadBlursWholeUntilTheStatusLineThenLetsGo() {
        XCTAssertEqual(SecretaryTopFade.blur.last?.1, 0); XCTAssertEqual(SecretaryTopFade.soft.last?.1, 0, "아래 끝에 선이 보이지 않는다")
        XCTAssertEqual(SecretaryTopFade.blur.first { $0.0 > 0.7 }?.1, 1)
        for stops in [SecretaryTopFade.blur, SecretaryTopFade.soft, SecretaryTopFade.solid] { XCTAssertEqual(stops.map(\.1), stops.map(\.1).sorted(by: >)) }
        XCTAssertLessThan(SecretaryTopFade.soft[0].1, 1, "맨 위까지 다 덮으면 검은 띠로 보인다")
    }
    #endif

    func testTheTeamAtWorkIsNotTheSecretaryAnswering() throws {
        func member(_ kind: String, _ status: String) throws -> Member {
            try JSONDecoder().decode(Member.self, from: Data(#"{"id":"\#(kind)","projectId":"p","name":"이름","kind":"\#(kind)","status":"\#(status)"}"#.utf8))
        }
        XCTAssertTrue(SecretaryStatus.isBusy(try member("lead", "working"))); XCTAssertFalse(SecretaryStatus.isBusy(try member("lead", "idle")))
        XCTAssertFalse(SecretaryStatus.isBusy(try member("secretary", "working")))
    }

    #if os(iOS)
    func testTheHeadBlurHoldsItsStrengthAndLetsGoOffscreen() async throws {
        /// 멈춰 둔 움직임이 실제로 걸려 있나. 움직임이 꺼진 때 걸면 하나도 없이 끝까지 흐려진다.
        func holds(_ layer: CALayer) -> Bool { layer.animationKeys()?.isEmpty == false || (layer.sublayers ?? []).contains(where: holds) }
        let view = EdgeBlurView(), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        view.frame = CGRect(x: 0, y: 0, width: 100, height: 50)
        window.isHidden = false; defer { window.isHidden = true }
        view.dark = true
        XCTAssertNil(view.animator, "창 밖에서는 걸지 않는다")
        UIView.performWithoutAnimation { window.addSubview(view) }
        try await Task.sleep(for: .milliseconds(50))
        let first = try XCTUnwrap(view.animator)
        XCTAssertEqual(first.fractionComplete, EdgeBlurView.strength, accuracy: 0.001); XCTAssertTrue(holds(view.layer))
        view.dark = true; XCTAssertTrue(view.animator === first, "그대로면 다시 걸지 않는다")
        view.dark = false; XCTAssertFalse(view.animator === first)
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        XCTAssertEqual(try XCTUnwrap(view.animator).fractionComplete, EdgeBlurView.strength, accuracy: 0.001, "앱에 돌아와도 흐린 만큼은 같다")
        view.removeFromSuperview(); XCTAssertNil(view.animator)
    }

    func testTheLaptopStaysBelowEveryFace() throws {
        let image = try XCTUnwrap(AingLaptop.image(size: 100, scale: 1))
        XCTAssertEqual(image.width, 100); XCTAssertTrue(AingLaptop.image(size: 100, scale: 1) === image, "크기마다 한 번만 그린다")
        var pixels = [UInt8](repeating: 0, count: 100 * 100 * 4)
        let context = try XCTUnwrap(CGContext(data: &pixels, width: 100, height: 100, bitsPerComponent: 8, bytesPerRow: 400, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(image, in: CGRect(x: 0, y: 0, width: 100, height: 100))
        func alpha(_ x: Int, _ y: Int) -> UInt8 { pixels[(y * 100 + x) * 4 + 3] }
        XCTAssertGreaterThan(alpha(50, 72), 250)
        for y in 0..<54 { for x in 0..<100 { XCTAssertEqual(alpha(x, y), 0, "입과 눈을 가리지 않는다 \(x),\(y)") } }
    }

    func testTheLaptopComesAndGoesWithoutStoppingTheBody() throws {
        let view = AingLifeView(frame: CGRect(x: 0, y: 0, width: 40, height: 40)), window = UIWindow(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        let face = try XCTUnwrap(LayerFaces.image(named: SecretaryCharacter.aing.image(), size: 40, scale: 2)), laptop = try XCTUnwrap(AingLaptop.image(size: 40, scale: 2))
        view.dress(face: face, eyes: nil, size: 40); view.work(on: laptop)
        XCTAssertEqual(view.laptop.opacity, 1); XCTAssertNil(view.laptop.animation(forKey: "rise"), "새로 나타난 아잉이는 처음부터 들고 있다")
        window.addSubview(view); view.live(.working, moving: true)
        view.work(on: nil)
        XCTAssertEqual(view.laptop.opacity, 0); XCTAssertNotNil(view.laptop.animation(forKey: "fade"))
        view.work(on: laptop)
        XCTAssertEqual(view.laptop.opacity, 1); XCTAssertNotNil(view.laptop.animation(forKey: "rise"))
        XCTAssertNotNil(view.breather.animation(forKey: AingLifeView.loop), "하던 숨은 그대로다")
        XCTAssertTrue(view.laptop.superlayer === view.actor, "몸이 움직여도 노트북은 제자리에 있다")
        view.removeFromSuperview()
    }
    #endif
}
