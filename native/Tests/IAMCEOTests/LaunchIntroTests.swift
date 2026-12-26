import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.5.0: 앱에 들어갈 때의 짧은 움직임. 때와 모양의 셈(화면 없이).
final class LaunchIntroMathTests: XCTestCase {
    private let plan = LaunchIntroMath.Plan()

    func testReadyAppEntersInHalfASecondAndALateOneByTheLimit() {
        XCTAssertEqual(plan.hop + plan.flight, 0.5, accuracy: 0.001, "준비가 됐으면 0.5초")
        XCTAssertEqual(plan.latest + plan.flight, 0.9, accuracy: 0.001, "준비가 늦어도 0.9초에는 들어가 있다")
        XCTAssertEqual(LaunchIntroMath.move(at: 0.1, plan: plan, ready: true, head: true), .wait, "나타나는 것은 다 보인다")
        XCTAssertEqual(LaunchIntroMath.move(at: plan.hop, plan: plan, ready: true, head: true), .fly)
        XCTAssertEqual(LaunchIntroMath.move(at: 0.4, plan: plan, ready: false, head: true), .wait)
        XCTAssertEqual(LaunchIntroMath.move(at: plan.latest, plan: plan, ready: false, head: true), .fly, "준비를 끝없이 기다리지 않는다")
        XCTAssertLessThan(plan.hop + plan.opens, 0.36, "화면이 드러나면 움직임이 끝나기 전이라도 누를 수 있다")
        XCTAssertLessThan(LaunchIntroMath.cover(plan.opens / plan.flight), 0.4, "누를 수 있을 때는 누를 것이 보인다")
    }

    func testWithoutAHeadItFadesInPlace() {
        XCTAssertEqual(LaunchIntroMath.move(at: plan.hop, plan: plan, ready: true, head: false), .fade)
        XCTAssertEqual(LaunchIntroMath.move(at: plan.latest, plan: plan, ready: false, head: false), .fade)
        XCTAssertEqual(LaunchIntroMath.move(at: 0.1, plan: plan, ready: true, head: false), .wait)
    }

    func testOtherLengthsKeepTheirShape() {
        for length in [0.4, 0.5, 0.7] {
            let plan = LaunchIntroMath.Plan(length: length)
            XCTAssertEqual(plan.hop + plan.flight, length, accuracy: 0.001)
            XCTAssertGreaterThanOrEqual(plan.latest, plan.hop)
        }
        XCTAssertEqual(LaunchIntroMath.Plan(length: 2).limit, 2, "길게 늘여 볼 때도 뒤집히지 않는다")
    }

    func testTheFlightStartsAndEndsExactly() {
        XCTAssertEqual(LaunchIntroMath.path(0), 0); XCTAssertEqual(LaunchIntroMath.path(1), 1)
        XCTAssertEqual(LaunchIntroMath.scale(0, from: 2.56), 2.56, accuracy: 0.001); XCTAssertEqual(LaunchIntroMath.scale(1, from: 2.56), 1, accuracy: 0.0001)
        XCTAssertEqual(LaunchIntroMath.stretch(0, from: -0.1), -0.1); XCTAssertEqual(LaunchIntroMath.stretch(1, from: -0.1), 0)
        XCTAssertEqual(LaunchIntroMath.cover(0), 1); XCTAssertEqual(LaunchIntroMath.cover(1), 0)
        var before = -1.0
        for step in 0...100 { let now = LaunchIntroMath.path(Double(step) / 100); XCTAssertGreaterThan(now, before, "되돌아가지 않는다"); before = now }
    }

    /// 한 프레임(1/120초)에 튀는 곳이 없다.
    func testStandingNeverJumps() {
        var last = LaunchIntroMath.standing(0, plan: plan)
        XCTAssertEqual(last.shown, 0, "첫 프레임은 시작 화면과 같은 단색이다")
        for frame in 1...108 {
            let now = LaunchIntroMath.standing(Double(frame) / 120, plan: plan)
            XCTAssertLessThan(abs(now.scale - last.scale), 0.07); XCTAssertLessThan(abs(now.lift - last.lift), 0.03); XCTAssertLessThan(abs(now.stretch - last.stretch), 0.03)
            last = now
        }
        XCTAssertEqual(last, LaunchIntroMath.Pose(), "떠나지 못하면 반듯이 서서 기다린다")
        XCTAssertLessThan(LaunchIntroMath.standing(plan.hop, plan: plan).stretch, -0.05, "웅크렸다가 떠난다")
    }

    func testCalmNeedsTwoQuietFramesInARow() {
        var calm = LaunchCalm()
        calm.tick(placed: false, gap: 0.008, frame: 0.0083); calm.tick(placed: false, gap: 0.008, frame: 0.0083)
        XCTAssertFalse(calm.settled, "보일 것이 오기 전에는 아니다")
        calm.tick(placed: true, gap: 0.008, frame: 0.0083); XCTAssertFalse(calm.settled)
        calm.tick(placed: true, gap: 0.120, frame: 0.0083); calm.tick(placed: true, gap: 0.0167, frame: 0.0167); XCTAssertFalse(calm.settled, "밀린 프레임이 있으면 다시 센다")
        calm.tick(placed: true, gap: 0.0167, frame: 0.0167); XCTAssertTrue(calm.settled)
    }
}

/// 켤 때 주 스레드 밖에서 미리 읽은 것을 쓰는 규칙.
@MainActor final class LaunchAheadTests: XCTestCase {
    private let server = "http://100.64.0.1:7878"
    private func offline() throws -> (OfflineStateStore, URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("iamceo-launch-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return (OfflineStateStore(directory: root), root.appendingPathComponent("last-seen.json"))
    }
    private func snapshot() -> LastSeenSnapshot { LastSeenSnapshot(namespace: server, savedAt: Date(), serverID: nil, bootstrap: Bootstrap(projects: [ProjectSummary(id: "p")]), state: nil) }

    func testReadsTheSameStateOffTheMainThread() async throws {
        let (offline, _) = try offline()
        await offline.saveLastSeen(snapshot())
        let read = await offline.readLastSeenAhead(namespace: server)
        let kept = try XCTUnwrap(read)
        XCTAssertEqual(offline.adopt(kept)?.bootstrap.projects.map(\.id), ["p"])
    }
    func testLeavingTheServerWhileReadingDoesNotBringItBack() async throws {
        let (offline, _) = try offline()
        await offline.saveLastSeen(snapshot())
        let read = await offline.readLastSeenAhead(namespace: server)
        offline.clearLastSeen()
        XCTAssertNil(offline.adopt(try XCTUnwrap(read)))
    }
    func testAnotherServersStateIsRemovedOnlyWhenUsed() async throws {
        let (offline, file) = try offline()
        await offline.saveLastSeen(snapshot())
        let read = await offline.readLastSeenAhead(namespace: "http://100.64.0.2:7878")
        let other = try XCTUnwrap(read)
        XCTAssertNil(other.snapshot)
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "읽기만 해서는 지우지 않는다")
        XCTAssertNil(offline.adopt(other))
        XCTAssertFalse(FileManager.default.fileExists(atPath: file.path))
    }
    func testReadsAheadOnlyTheTextTheFirstScreenShows() {
        var state = ProjectState()
        state.messages = (0..<40).map { Message(id: "m\($0)", mine: $0 % 2 == 0, title: "제목 \($0)", body: "(자동) 글 \($0) **굵게** `코드`") }
        let shown = LaunchText.shown(state)
        XCTAssertEqual(shown.first, "제목 39", "맨 아래 글부터")
        XCTAssertTrue(shown.contains("글 39 **굵게** `코드`"), "말풍선이 그리는 글 그대로")
        XCTAssertEqual(shown.count, LaunchText.count * 2)
        LaunchText.read(state, style: CE.style)
        XCTAssertEqual(markdownInline("글 39 **굵게** `코드`"), markdownInlineUncached("글 39 **굵게** `코드`"), "미리 셈한 것과 그 자리에서 셈한 것이 같다")
    }
}

#if os(iOS)
/// 진짜 창에 덮개를 올려 본다.
@MainActor final class LaunchIntroViewTests: XCTestCase {
    private var defaults: UserDefaults!
    private var window: UIWindow!
    override func setUp() async throws {
        let name = "launch-intro-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: name)
        addTeardownBlock { UserDefaults().removePersistentDomain(forName: name) }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
    }
    override func tearDown() async throws { window.isHidden = true; window = nil }

    /// 머리 하나와 화면을 채운 단추가 있는 화면 위에 덮는다.
    private func show(_ store: AppStore, _ intro: LaunchIntro, head: Bool = true, tapped: @escaping () -> Void = {}) {
        let screen = ZStack(alignment: .top) {
            Button("아래 단추", action: tapped).frame(maxWidth: .infinity, maxHeight: .infinity)
            if head { Color.red.frame(width: 44, height: 44).modifier(LaunchHeadSpot(intro: intro)) }
        }
        window.rootViewController = UIHostingController(rootView: screen.modifier(LaunchIntroHost(intro: intro)).environment(store))
        window.isHidden = false
        window.layoutIfNeeded()
    }
    private func store() -> AppStore {
        let store = AppStore(persistCredentials: false, restoreCredentials: false, offline: OfflineStateStore(persist: false))
        store.bootstrap = Bootstrap(projects: [ProjectSummary(id: "p")])
        return store
    }
    private func cover() -> LaunchIntroView? {
        func find(_ view: UIView) -> LaunchIntroView? { view as? LaunchIntroView ?? view.subviews.lazy.compactMap(find).first }
        return find(window)
    }
    private func wait(_ seconds: Double = 3, until done: () -> Bool) async {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end, !done() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    func testFliesToTheHeadThenLeavesNothingBehind() async {
        let intro = LaunchIntro(shows: true, defaults: defaults), began = Date()
        show(store(), intro)
        XCTAssertTrue(intro.hidesHead, "날아오는 동안 머리에 아잉이가 둘이 되지 않는다")
        await wait { intro.head != nil && self.cover()?.phase == .flying }
        XCTAssertEqual(cover()?.phase, .flying)
        await wait { !intro.shown }
        XCTAssertFalse(intro.shown); XCTAssertFalse(intro.hidesHead)
        XCTAssertLessThan(Date().timeIntervalSince(began), 2, "부하가 있어도 오래 머물지 않는다")
        await wait { self.cover() == nil }
        XCTAssertNil(cover(), "덮개가 남지 않는다")
    }
    /// 날아오는 동안 머리의 아잉이는 서서 기다리고(딴짓이나 눈 깜박임 도중에 바뀌지 않게), 닿은 뒤에 움직이기 시작한다.
    func testTheHeadWaitsStillUntilItLands() async {
        final class Seen { var moves: [Bool] = []; var soft: [Bool] = [] }
        struct Probe: View {
            let seen: Seen
            @Environment(\.ceMoves) private var moves
            @Environment(\.aingStartsSoftly) private var soft
            var body: some View { let _ = { seen.moves.append(moves); seen.soft.append(soft) }(); Color.red.frame(width: 44, height: 44) }
        }
        let intro = LaunchIntro(shows: true, defaults: defaults), seen = Seen()
        window.rootViewController = UIHostingController(rootView: Probe(seen: seen).modifier(LaunchHeadSpot(intro: intro)).modifier(LaunchIntroHost(intro: intro)).environment(store()))
        window.isHidden = false
        window.layoutIfNeeded()
        XCTAssertEqual(seen.moves.last, false)
        await wait { !intro.shown && seen.moves.last == true }
        XCTAssertEqual(seen.moves.last, true); XCTAssertEqual(seen.soft.last, true, "선 자세에서 이어 간다")
        XCTAssertFalse(LaunchIntro(shows: false, defaults: defaults).greeted, "움직임 없이 켠 때는 평소처럼")
    }
    func testFadesWithoutAHead() async {
        let intro = LaunchIntro(shows: true, defaults: defaults)
        show(store(), intro, head: false)
        await wait { self.cover()?.phase == .fading }
        XCTAssertEqual(cover()?.phase, .fading)
        await wait { !intro.shown }
        XCTAssertFalse(intro.shown)
    }
    func testTouchesStopHereUntilTheScreenShowsThenReachIt() async throws {
        let intro = LaunchIntro(shows: true, defaults: defaults)
        show(store(), intro)
        let middle = CGPoint(x: window.bounds.midX, y: window.bounds.midY)
        XCTAssertTrue(window.hitTest(middle, with: nil) is LaunchIntroView, "아직 보이지 않는 단추는 눌리지 않는다")
        await wait { self.cover()?.phase == .flying }
        await wait { self.cover()?.blocksTouches != true }
        XCTAssertTrue(intro.shown, "움직임이 끝나기 전에 누를 수 있다")
        XCTAssertFalse(window.hitTest(middle, with: nil) is LaunchIntroView)
        XCTAssertNotNil(window.hitTest(middle, with: nil))
    }
    /// 기다리는 동안에도 날아가는 동안에도, 누르면 짧게 끝난다. 끝날 때까지 머리의 아잉이는 감춰 둔다(둘로 보이지 않게).
    func testATouchEntersAtOnce() async throws {
        for phase in [LaunchIntroView.Phase.waiting, .flying] {
            let intro = LaunchIntro(shows: true, defaults: defaults)
            show(store(), intro)
            await wait { intro.head != nil && self.cover()?.phase == phase }
            let view = try XCTUnwrap(cover())
            view.touchesBegan([], with: nil)
            let touched = Date()
            XCTAssertEqual(view.phase, .flying); XCTAssertTrue(intro.hidesHead); XCTAssertTrue(intro.shown, "앞 움직임이 바뀌었다고 끝난 것이 아니다")
            await wait(1) { !intro.shown }
            XCTAssertFalse(intro.shown); XCTAssertFalse(intro.hidesHead)
            XCTAssertLessThan(Date().timeIntervalSince(touched), 0.5)
        }
    }
    func testATouchWithoutAHeadFades() async throws {
        let intro = LaunchIntro(shows: true, defaults: defaults)
        show(store(), intro, head: false)
        await wait { self.cover() != nil }
        let view = try XCTUnwrap(cover())
        view.touchesBegan([], with: nil)
        XCTAssertEqual(view.phase, .fading)
        await wait(1) { !intro.shown }
        XCTAssertFalse(intro.shown)
    }
    /// 움직임이 끝났다는 알림이 오지 않아도(레이어의 움직임이 멈춤) 덮개에 갇히지 않는다.
    func testTheCoverLeavesEvenIfTheAnimationNeverEnds() async throws {
        let intro = LaunchIntro(shows: true, defaults: defaults)
        show(store(), intro)
        await wait { self.cover() != nil }
        try XCTUnwrap(cover()).layer.speed = 0
        await wait(2.5) { !intro.shown }
        XCTAssertFalse(intro.shown); XCTAssertFalse(intro.hidesHead)
    }
    func testOpeningALinkUncoversItsScreen() async {
        let intro = LaunchIntro(shows: true, defaults: defaults), store = store()
        show(store, intro)
        store.pendingGlance = .inbox
        await wait(1) { !intro.shown }
        XCTAssertFalse(intro.shown)
    }
    func testNoIntroForReducedMotionOrReaders() {
        XCTAssertTrue(LaunchIntro.allows(reduceMotion: false, voiceOver: false, switchControl: false))
        XCTAssertFalse(LaunchIntro.allows(reduceMotion: true, voiceOver: false, switchControl: false))
        XCTAssertFalse(LaunchIntro.allows(reduceMotion: false, voiceOver: true, switchControl: false))
        XCTAssertFalse(LaunchIntro.allows(reduceMotion: false, voiceOver: false, switchControl: true))
        let intro = LaunchIntro(shows: false, defaults: defaults)
        XCTAssertFalse(intro.shown); XCTAssertFalse(intro.hidesHead)
    }
    func testRemembersTheCharacterForTheNextLaunch() {
        XCTAssertEqual(LaunchIntro(shows: true, defaults: defaults).character, .aing, "처음이면 보라 아잉이")
        LaunchIntro(shows: true, defaults: defaults).remember(.santa)
        LaunchIntro(shows: true, defaults: defaults).remember(nil)
        XCTAssertEqual(LaunchIntro(shows: true, defaults: defaults).character, .santa, "비서 틀이 아닌 화면을 봐도 지우지 않는다")
    }
}
#endif
