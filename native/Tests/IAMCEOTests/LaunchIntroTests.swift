import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.5.0: 앱에 들어갈 때의 짧은 움직임. 때와 모양의 셈(화면 없이).
final class LaunchIntroMathTests: XCTestCase {
    private let plan = LaunchIntroMath.Plan()

    private func leaves(pressed: Double, shown: Double = 0.02, ready: Bool = true) -> Bool { LaunchIntroMath.leaves(pressed: pressed, shown: shown, plan: plan, ready: ready) }

    func testItLeavesAsSoonAsTheScreenIsThere() {
        XCTAssertEqual(plan.whole, 0.4, accuracy: 0.0001, "물들기 시작한 때부터 머리에 닿을 때까지")
        XCTAssertFalse(leaves(pressed: 0.29), "빨리 켜져도 누른 때부터 0.7초는 보인다")
        XCTAssertTrue(leaves(pressed: 0.301))
        XCTAssertTrue(leaves(pressed: 2), "켜지는 데 오래 걸렸으면 더 붙잡지 않는다")
        XCTAssertFalse(leaves(pressed: 2, ready: false))
    }
    func testALateAppStillEntersByTheLimit() {
        XCTAssertEqual(plan.latest + plan.whole, 0.9, accuracy: 0.001, "준비가 늦어도 첫 프레임에서 0.9초에는 들어가 있다")
        XCTAssertFalse(leaves(pressed: 2, shown: 0.45, ready: false))
        XCTAssertTrue(leaves(pressed: 2, shown: plan.latest, ready: false), "준비를 끝없이 기다리지 않는다")
        XCTAssertEqual(LaunchIntroMath.Plan(least: 2).limit, 2, "길게 늘여 볼 때도 뒤집히지 않는다")
    }
    func testThePressIsWhenTheProcessWasBornUnlessItWasThereBefore() {
        XCTAssertEqual(LaunchIntroMath.pressedAt(born: 10, window: 11.2, prewarmed: false), 10)
        XCTAssertEqual(LaunchIntroMath.pressedAt(born: 10, window: 11.2, prewarmed: true), 11.2, "시스템이 미리 데워 둔 앱")
        XCTAssertEqual(LaunchIntroMath.pressedAt(born: 10, window: 400, prewarmed: false), 400, "뒤에서 먼저 켜져 있던 앱")
        XCTAssertEqual(LaunchIntroMath.pressedAt(born: 12, window: 11.2, prewarmed: false), 11.2, "시계를 고친 때")
    }
    func testTheScreenShowsAsItFlies() {
        XCTAssertLessThan(plan.opens, 0.3, "화면이 드러나면 움직임이 끝나기 전이라도 누를 수 있다")
        XCTAssertLessThan(LaunchIntroMath.cover(LaunchIntroMath.flown(plan.opens, plan: plan)), 0.4, "누를 수 있을 때는 누를 것이 보인다")
        XCTAssertEqual(LaunchIntroMath.cover(LaunchIntroMath.flown(plan.tint, plan: plan)), 1, "물드는 동안은 덮여 있다")
    }

    /// 몸 전체가 고르게 물든다: 날기 전에 색이 다 차고, 섞이는 동안 몸이 비치지 않고, 글자는 화면이 드러나기 전에 사라져 있다.
    func testTheWholeBodyTakesTheColorBeforeItFlies() {
        XCTAssertEqual(LaunchIntroMath.color(0, plan: plan), 0); XCTAssertEqual(LaunchIntroMath.grey(0, plan: plan), 1); XCTAssertEqual(LaunchIntroMath.word(0, plan: plan), 1)
        XCTAssertEqual(LaunchIntroMath.color(plan.tint, plan: plan), 1); XCTAssertEqual(LaunchIntroMath.grey(plan.tint, plan: plan), 0, accuracy: 0.0001, "회색 조각이 남지 않는다")
        XCTAssertEqual(LaunchIntroMath.word(plan.tint, plan: plan), 0, accuracy: 0.0001)
        var last = 0.0
        for step in 0...120 {
            let t = plan.tint * Double(step) / 120, color = LaunchIntroMath.color(t, plan: plan), grey = LaunchIntroMath.grey(t, plan: plan)
            XCTAssertGreaterThanOrEqual(color, last, "되돌아가지 않는다"); last = color
            XCTAssertGreaterThan(1 - (1 - color) * (1 - grey), 0.985, "뒤가 비치지 않는다")
        }
    }

    /// 물들지 않고 바로 걷을 때(누르기, 알림·링크, 동작 줄이기)도 글자가 먼저 사라지고, 전체 길이는 그대로다.
    func testTheWordIsGoneBeforeAQuickUncover() {
        for duration in [0.1, 0.12, LaunchIntroMath.quiet] {
            for step in 0...200 {
                let t = duration * Double(step) / 200
                if LaunchIntroMath.coverLeft(t, of: duration, waits: true) < 0.97 { XCTAssertEqual(LaunchIntroMath.wordLeft(t), 0, "덮개가 비칠 때 글자가 남지 않는다") }
            }
            for waits in [true, false] {
                XCTAssertEqual(LaunchIntroMath.coverLeft(0, of: duration, waits: waits), 1); XCTAssertEqual(LaunchIntroMath.coverLeft(duration, of: duration, waits: waits), 0, accuracy: 0.0001)
                let opens = LaunchIntroMath.quickOpens(duration, waits: waits)
                XCTAssertLessThan(opens, duration * 0.6); XCTAssertLessThan(LaunchIntroMath.coverLeft(opens, of: duration, waits: waits), 0.4, "누를 수 있을 때는 누를 것이 보인다")
            }
            XCTAssertLessThan(LaunchIntroMath.coverLeft(0.01, of: duration, waits: false), 1, "글자가 이미 없으면 바로 걷힌다")
        }
    }

    func testTheFlightStartsAndEndsExactly() {
        XCTAssertEqual(LaunchIntroMath.path(0), 0); XCTAssertEqual(LaunchIntroMath.path(1), 1)
        XCTAssertEqual(LaunchIntroMath.scale(0, from: 5.8), 5.8, accuracy: 0.001); XCTAssertEqual(LaunchIntroMath.scale(1, from: 5.8), 1, accuracy: 0.0001)
        XCTAssertEqual(LaunchIntroMath.stretch(0, from: -0.1), -0.1); XCTAssertEqual(LaunchIntroMath.stretch(1, from: -0.1), 0)
        XCTAssertEqual(LaunchIntroMath.cover(0), 1); XCTAssertEqual(LaunchIntroMath.cover(1), 0)
        var before = -1.0
        for step in 0...100 { let now = LaunchIntroMath.path(Double(step) / 100); XCTAssertGreaterThan(now, before, "되돌아가지 않는다"); before = now }
    }

    /// 시작 화면의 그림에서 이어받아, 한 프레임(1/120초)에 튀는 곳 없이 숨 쉬다 웅크려 떠난다.
    func testStandingContinuesTheLaunchScreen() {
        XCTAssertEqual(LaunchIntroMath.standing(0), LaunchIntroMath.Pose(), "첫 프레임은 시작 화면의 그림 그대로다")
        XCTAssertLessThan(abs(LaunchIntroMath.standing(0.05).stretch) * LaunchIntroMath.big, 0.15, "시스템이 그림을 바꿔 끼우는 동안에는 멈춘 듯하다")
        var last = 0.0
        for frame in 1...108 {
            let now = LaunchIntroMath.standing(Double(frame) / 120).stretch
            XCTAssertLessThan(abs(now - last), 0.001); XCTAssertLessThanOrEqual(now, 0.0251); XCTAssertGreaterThanOrEqual(now, 0)
            last = now
        }
        XCTAssertGreaterThan(LaunchIntroMath.standing(0.4).stretch, 0.01, "기다리는 동안 살아 있어 보인다")
    }
    func testLeavingStartsFromTheBreathAndCrouchesAtTheEndOfTheTint() {
        for start in [0, 0.025] {
            XCTAssertEqual(LaunchIntroMath.leaving(0, from: start, plan: plan), start, accuracy: 0.0001)
            XCTAssertEqual(LaunchIntroMath.leaving(plan.tint, from: start, plan: plan), LaunchIntroMath.crouched, accuracy: 0.0001)
            XCTAssertEqual(LaunchIntroMath.leaving(plan.whole, from: start, plan: plan), 0, accuracy: 0.0001)
            var last = start
            for step in 1...100 {
                let now = LaunchIntroMath.leaving(plan.whole * Double(step) / 100, from: start, plan: plan)
                XCTAssertLessThan(abs(now - last), 0.04); last = now
            }
        }
        XCTAssertEqual(LaunchIntroMath.flown(plan.tint, plan: plan), 0, "물드는 동안은 제자리다")
        XCTAssertEqual(LaunchIntroMath.flown(plan.whole, plan: plan), 1, accuracy: 0.0001)
    }

    #if os(iOS)
    func testCalmNeedsTwoQuietFramesInARow() {
        var calm = LaunchCalm()
        calm.tick(placed: false, gap: 0.008, frame: 0.0083); calm.tick(placed: false, gap: 0.008, frame: 0.0083)
        XCTAssertFalse(calm.settled, "보일 것이 오기 전에는 아니다")
        calm.tick(placed: true, gap: 0.008, frame: 0.0083); XCTAssertFalse(calm.settled)
        calm.tick(placed: true, gap: 0.120, frame: 0.0083); calm.tick(placed: true, gap: 0.0167, frame: 0.0167); XCTAssertFalse(calm.settled, "밀린 프레임이 있으면 다시 센다")
        calm.tick(placed: true, gap: 0.0167, frame: 0.0167); XCTAssertTrue(calm.settled)
    }
    #endif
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
    private let plan = LaunchIntroMath.Plan()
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
    /// 앱의 첫 프레임은 시스템 시작 화면과 한 픽셀도 다르지 않다. 폭이 홀수 픽셀인 iPhone(393pt, 375pt)에서는 한가운데가 픽셀 사이에 온다.
    func testTheFirstFrameIsTheLaunchScreen() throws {
        XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "UILaunchStoryboardName") as? String, "LaunchScreen")
        // 그림 묶음(Assets.car)에 넣으면 앱을 업데이트한 사람의 시작 화면에 그림이 나오지 않는다. 시스템이 앞 판의 묶음을 기억하고 있어서다.
        for name in ["LaunchGlow", "LaunchShadow@3x", "LaunchStars@3x", "LaunchAing@3x", "LaunchWord@3x"] { XCTAssertNotNil(Bundle.main.url(forResource: name, withExtension: "png"), name) }
        window.isHidden = false
        for size in [(320, 568), (375, 667), (375, 812), (390, 844), (393, 852), (402, 874), (414, 896), (420, 912), (430, 932), (440, 956), (852, 393), (1024, 1366)] {
            let frame = CGRect(x: 0, y: 0, width: size.0, height: size.1)
            let system = try XCTUnwrap(UIStoryboard(name: "LaunchScreen", bundle: .main).instantiateInitialViewController()?.view)
            let app = LaunchIntroView(store: store(), plan: LaunchIntroMath.Plan(), intro: LaunchIntro(shows: true, defaults: defaults))
            for view in [system, app] { view.frame = frame; view.layoutIfNeeded() }
            // 창에 붙기 전, 움직임과 테마 바탕이 걸리기 전의 모습.
            let scale = window.screen.scale, first = try pixels(system, scale), second = try pixels(app, scale), low = CGPoint(x: frame.midX, y: frame.maxY - 72), high = CGPoint(x: frame.midX - 80, y: max(108, frame.midY - 220))
            let firstWord = try pixels(system, scale, at: low), secondWord = try pixels(app, scale, at: low), firstStars = try pixels(system, scale, at: high), secondStars = try pixels(app, scale, at: high)
            for view in [system, app] { window.addSubview(view); view.setNeedsLayout(); view.layoutIfNeeded() }
            defer { system.removeFromSuperview(); app.removeFromSuperview() }
            let pictures = system.subviews.compactMap { $0 as? UIImageView }
            XCTAssertEqual(pictures.count, 5); XCTAssertTrue(pictures.allSatisfy { $0.image != nil })
            XCTAssertEqual(pictures.map(\.frame), [app.glowSeat.frame, app.shadowSeat.frame, app.starsSeat.frame, app.seat.frame, app.wordSeat.frame], "\(size)")
            // 화면의 픽셀에 맞추느라 3분의 1pt 까지는 달라질 수 있다.
            for (picture, wanted) in zip(pictures, [LaunchIntroMath.glow.size, LaunchIntroMath.shadow.size, LaunchIntroMath.stars.size, CGSize(width: LaunchIntroMath.big, height: LaunchIntroMath.big), LaunchIntroMath.word]) {
                XCTAssertEqual(picture.frame.width, wanted.width, accuracy: 0.5); XCTAssertEqual(picture.frame.height, wanted.height, accuracy: 0.5)
            }
            XCTAssertEqual(size.1 - Int(pictures[4].frame.midY.rounded()), 72)
            XCTAssertGreaterThan(Set(first[(first.count / 2 - 1000)..<(first.count / 2)]).count, 32, "아잉이가 그려졌다")
            let most = first == second ? 0 : zip(first, second).lazy.map { abs(Int($0) - Int($1)) }.max() ?? 255
            XCTAssertLessThanOrEqual(most, 6, "\(size)")
            XCTAssertGreaterThan(firstWord.max() ?? 0, 180, "글자가 그려졌다")
            XCTAssertLessThanOrEqual(zip(firstWord, secondWord).lazy.map { abs(Int($0) - Int($1)) }.max() ?? 255, 6, "글자 \(size)")
            XCTAssertGreaterThan(firstStars.enumerated().lazy.filter { $0.offset % 4 != 3 }.map(\.element).max() ?? 0, 90, "별이 그려졌다")
            XCTAssertLessThanOrEqual(zip(firstStars, secondStars).lazy.map { abs(Int($0) - Int($1)) }.max() ?? 255, 6, "빛과 별 \(size)")
        }
    }
    /// 움직임을 걸지 않은 첫 모습. 아잉이가 있는 가운데나 글자가 있는 아래쪽(`at`)만 본다.
    private func pixels(_ view: UIView, _ scale: CGFloat, at spot: CGPoint? = nil) throws -> [UInt8] {
        let middle = spot ?? CGPoint(x: view.bounds.midX, y: view.bounds.midY), side = 216 * scale, width = Int(side)
        var bytes = [UInt8](repeating: 0, count: width * width * 4)
        let context = try XCTUnwrap(CGContext(data: &bytes, width: width, height: width, bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: side); context.scaleBy(x: scale, y: -scale)
        context.translateBy(x: -((middle.x - 108) * scale).rounded() / scale, y: -((middle.y - 108) * scale).rounded() / scale)
        view.layer.render(in: context)
        return bytes
    }

    /// 맞춘 값은 그림에서 잰 것이다: 색 있는 아잉이의 두 눈이 회색 아잉이의 두 눈에 1pt 남짓 안으로 겹친다. 그림을 바꾸면 여기서 알린다.
    func testTheFitPutsTheEyesTogether() throws {
        let side = 384
        func alpha(_ name: String) throws -> [UInt8] {
            let image = try XCTUnwrap(UIImage(named: name)?.cgImage, name)
            var bytes = [UInt8](repeating: 0, count: side * side * 4)
            let context = try XCTUnwrap(CGContext(data: &bytes, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
            return stride(from: 3, to: bytes.count, by: 4).map { bytes[$0] }
        }
        /// 감은 눈 그림이 덮는 자리의 가운데(왼쪽, 오른쪽). 단위는 그림 한 변.
        func eyes(_ character: SecretaryCharacter) throws -> [CGPoint] {
            let map = try alpha(character.image() + "-eyes")
            return [0..<(side / 2), (side / 2)..<side].map { columns in
                var low = CGPoint(x: side, y: side), high = CGPoint.zero
                for y in 0..<side { for x in columns where map[y * side + x] > 40 { low = CGPoint(x: min(low.x, CGFloat(x)), y: min(low.y, CGFloat(y))); high = CGPoint(x: max(high.x, CGFloat(x)), y: max(high.y, CGFloat(y))) } }
                return CGPoint(x: (low.x + high.x) / 2 / CGFloat(side), y: (low.y + high.y) / 2 / CGFloat(side))
            }
        }
        let grey = try eyes(.aing)
        for character in SecretaryCharacter.allCases {
            let fit = LaunchIntroMath.fit(character)
            for (eye, goal) in zip(try eyes(character), grey) {
                XCTAssertEqual(((eye.x - 0.5) * fit.scale + 0.5 + fit.x) * LaunchIntroMath.big, goal.x * LaunchIntroMath.big, accuracy: 1.2, "\(character)")
                XCTAssertEqual(((eye.y - 0.5) * fit.scale + 0.5 + fit.y) * LaunchIntroMath.big, goal.y * LaunchIntroMath.big, accuracy: 1.2, "\(character) (개발 아잉이는 두 눈의 높이가 조금 다르다)")
            }
        }
    }

    /// 물든 빛은 회색 빛과 모양이 같고 색만 다르다. 캐릭터마다 색이 다르다.
    func testTheLightTakesTheColorAndKeepsItsShape() throws {
        func bytes(_ image: CGImage) throws -> [UInt8] {
            var bytes = [UInt8](repeating: 0, count: image.width * image.height * 4)
            let context = try XCTUnwrap(CGContext(data: &bytes, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: image.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            return bytes
        }
        let plain = try bytes(try XCTUnwrap(LaunchArt.image("LaunchGlow"))), gold = try bytes(try XCTUnwrap(LaunchArt.tinted("LaunchGlow", LaunchIntroMath.tone(.gold))))
        XCTAssertEqual(plain.count, gold.count)
        for at in stride(from: 3, to: plain.count, by: 4 * 97) { XCTAssertLessThanOrEqual(abs(Int(plain[at]) - Int(gold[at])), 1) }
        let middle = (346 * 644 + 322) * 4
        XCTAssertGreaterThan(Int(gold[middle]), Int(gold[middle + 2]) + 15, "노란 빛"); XCTAssertEqual(Int(plain[middle + 3]), 43, accuracy: 2, "가장 밝은 곳도 은은하다")
        let tones = SecretaryCharacter.allCases.map { LaunchIntroMath.tone($0) }
        XCTAssertFalse(tones.indices.contains { tones[..<$0].contains(tones[$0]) })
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
            // 준비가 끝난 앱은 몇 프레임 만에 떠난다. 기다리는 모습은 띄우자마자 본다.
            if phase == .waiting { if intro.head == nil { intro.placeHead(CGPoint(x: 100, y: 40)) } } else { await wait { self.cover()?.phase == phase } }
            let view = try XCTUnwrap(cover())
            view.touchesBegan([], with: nil)
            let touched = Date()
            XCTAssertEqual(view.phase, .flying); XCTAssertTrue(intro.hidesHead); XCTAssertTrue(intro.shown, "앞 움직임이 바뀌었다고 끝난 것이 아니다")
            await wait(1) { !intro.shown }
            XCTAssertFalse(intro.shown); XCTAssertFalse(intro.hidesHead)
            XCTAssertLessThan(Date().timeIntervalSince(touched), 0.5)
        }
    }
    /// 진짜 레이어에서: 덮개가 비치는 동안 글자가 보이지 않는다(누르기, 머리 없이 누르기, 물들지 않는 켜기).
    func testTheWordNeverLiesOverTheScreen() async throws {
        for (name, quiet, head) in [("누르기", false, true), ("머리 없음", false, false), ("알림·링크", true, true)] {
            let intro = LaunchIntro(shows: true, quiet: quiet, defaults: defaults)
            show(store(), intro, head: head)
            let view = try XCTUnwrap(cover(), name)
            XCTAssertEqual(view.covering.word, 1, name)
            if !quiet { if head, intro.head == nil { intro.placeHead(CGPoint(x: 100, y: 40)) }; view.touchesBegan([], with: nil) }
            var clear = 0
            let end = Date().addingTimeInterval(1.5)
            while Date() < end, intro.shown {
                let word = view.covering.word, shade = view.covering.cover
                if shade < 0.95 { clear += 1; XCTAssertLessThan(word, 0.01, "\(name) 덮개 \(shade)") }
                try? await Task.sleep(for: .milliseconds(3))
            }
            XCTAssertGreaterThan(clear, 0, name); XCTAssertFalse(intro.shown, name)
        }
    }
    /// 물드는 동안 머리의 자리가 바뀌거나 잠깐 사라져도(첫 화면이 다시 놓임) 새 자리로 바로 간다. 물든 뒤에도 없으면 그 자리에서 걷는다.
    func testTheHeadMayMoveWhileTheColorComesIn() async throws {
        for back in [true, false] {
            let intro = LaunchIntro(shows: true, defaults: defaults)
            show(store(), intro)
            await wait { self.cover()?.phase == .flying }
            let view = try XCTUnwrap(cover())
            intro.placeHead(nil)
            XCTAssertEqual(view.phase, .flying, "잠깐 사라진 것으로 그만두지 않는다")
            if back { intro.placeHead(CGPoint(x: 120, y: 90)); XCTAssertEqual(view.phase, .flying) } else { await wait(1) { view.phase == .fading || !intro.shown }; XCTAssertEqual(view.phase, .fading) }
            await wait(1.5) { !intro.shown }
            XCTAssertFalse(intro.shown); XCTAssertFalse(intro.hidesHead)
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
        let intro = LaunchIntro(shows: true, defaults: defaults), store = store(), router = Router()
        store.registerRouter(router)
        router.destination = .chat
        show(store, intro)
        store.pendingGlance = .inbox
        XCTAssertFalse(store.launchArrived(nil))
        router.destination = .inbox
        XCTAssertTrue(store.launchArrived(nil))
        await wait(1) { !intro.shown }
        XCTAssertFalse(intro.shown)
    }
    /// 링크로 켰으면 그 화면으로 옮긴 뒤에 걷는다. 끝내 옮기지 못해도 갇히지 않는다.
    func testALinkLaunchWaitsForItsScreen() async {
        for moves in [true, false] {
            let intro = LaunchIntro(shows: true, defaults: defaults), store = store(), router = Router()
            store.registerRouter(router)
            router.destination = .chat
            intro.cut(to: .inbox)
            XCTAssertFalse(store.launchArrived(.inbox)); XCTAssertTrue(store.launchArrived(.chat)); XCTAssertTrue(store.launchArrived(nil))
            show(store, intro)
            await wait(0.3) { false }
            XCTAssertEqual(cover()?.phase, .waiting, "지난 화면을 먼저 보이지 않는다")
            if moves { router.destination = .inbox; XCTAssertTrue(store.launchArrived(.inbox)); await wait(0.4) { self.cover()?.phase != .waiting }; XCTAssertNotEqual(cover()?.phase, .waiting) }
            await wait(2) { !intro.shown }
            XCTAssertFalse(intro.shown)
        }
    }
    /// 동작 줄이기·읽어 주기·알림: 시작 화면의 아잉이는 이어받되 물들거나 날지 않는다.
    func testQuietLaunchesFadeAtOnce() async {
        let cutEarly = LaunchIntro(shows: true, defaults: defaults)
        cutEarly.cut()
        XCTAssertTrue(cutEarly.shown, "창이 생기기 전에 알림으로 켜진 것을 알아도 아잉이가 툭 사라지지 않는다")
        for intro in [LaunchIntro(shows: true, quiet: true, defaults: defaults), cutEarly] {
            let began = Date()
            show(store(), intro)
            XCTAssertFalse(intro.hidesHead, "머리의 아잉이는 제자리에 있다")
            await wait { self.cover()?.phase == .fading || !intro.shown }
            XCTAssertLessThan(Date().timeIntervalSince(began), 0.6, "내용이 놓였으면 기다리지 않는다")
            await wait(1.5) { !intro.shown }
            XCTAssertFalse(intro.shown)
            XCTAssertLessThan(Date().timeIntervalSince(began), 1.2)
        }
    }
    /// 내용이 놓이기 전에는 아잉이를 걷지 않는다. 먼저 걷으면 그동안 아무것도 없는 화면이 보인다.
    func testAQuietLaunchKeepsAingUntilTheContentIsThere() async {
        let intro = LaunchIntro(shows: true, quiet: true, defaults: defaults), store = store()
        store.bootstrap = nil; store.credentialRestore = .reading
        show(store, intro)
        await wait(0.3) { false }
        XCTAssertEqual(cover()?.phase, .waiting)
        store.bootstrap = Bootstrap(projects: [ProjectSummary(id: "p")])
        await wait(0.4) { self.cover()?.phase != .waiting }
        XCTAssertNotEqual(cover()?.phase, .waiting)
        await wait(1) { !intro.shown }
        XCTAssertFalse(intro.shown)
        // 끝내 놓이지 않아도 갇히지 않는다.
        let stuck = LaunchIntro(shows: true, quiet: true, defaults: defaults), empty = self.store()
        empty.bootstrap = nil; empty.credentialRestore = .reading
        show(empty, stuck)
        await wait(2.5) { !stuck.shown }
        XCTAssertFalse(stuck.shown)
    }
    func testNoFlightForReducedMotionOrReaders() {
        XCTAssertTrue(LaunchIntro.allows(reduceMotion: false, voiceOver: false, switchControl: false))
        XCTAssertFalse(LaunchIntro.allows(reduceMotion: true, voiceOver: false, switchControl: false))
        XCTAssertFalse(LaunchIntro.allows(reduceMotion: false, voiceOver: true, switchControl: false))
        XCTAssertFalse(LaunchIntro.allows(reduceMotion: false, voiceOver: false, switchControl: true))
        let intro = LaunchIntro(shows: false, defaults: defaults)
        XCTAssertFalse(intro.shown); XCTAssertFalse(intro.hidesHead)
    }
    func testRemembersTheCharacterForTheNextLaunch() {
        XCTAssertEqual(LaunchIntro.remembered(defaults), .aing, "처음이면 보라 아잉이")
        LaunchIntro(shows: true, defaults: defaults).remember(.santa)
        LaunchIntro(shows: true, defaults: defaults).remember(nil)
        XCTAssertEqual(LaunchIntro.remembered(defaults), .santa, "비서 틀이 아닌 화면을 봐도 지우지 않는다")
    }
}
#endif
