import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.5.0: 가만히 있지 않는 아잉이. 움직임은 미리 셈해 레이어에 한 번 걸고, 형편에 따라 바뀐다.
@MainActor final class AingLifeTests: XCTestCase {
    private func status(_ kind: SecretaryStatus.Kind, generic: Bool = false) -> SecretaryStatus { SecretaryStatus(kind: kind, text: "글", generic: generic) }

    func testMoodFollowsTheStatus() {
        XCTAssertEqual(AingLife.mood(status(.working), worried: false), .working)
        XCTAssertEqual(AingLife.mood(status(.working), worried: false, writing: true), .writing, "비서가 답을 쓰는 중이면 더 부지런하다")
        XCTAssertEqual(AingLife.mood(status(.waitsForMe), worried: false), .waiting)
        XCTAssertEqual(AingLife.mood(status(.stuck), worried: false), .worried)
        XCTAssertEqual(AingLife.mood(status(.idle), worried: true), .worried, "걱정하는 얼굴로 통통 뛰지 않는다")
        XCTAssertEqual(AingLife.mood(status(.idle, generic: true), worried: false), .calm)
        XCTAssertEqual(AingLife.mood(status(.idle, generic: true), worried: false, dozing: true), .sleepy)
        XCTAssertEqual(AingLife.mood(status(.idle), worried: false, dozing: true), .calm, "맡은 요청이 남아 있으면 졸지 않는다")
        XCTAssertEqual(AingLife.mood(status(.working), worried: false, dozing: true), .working)
        // 다른 일이 이어지는 동안에도 막힌 일이 있으면 걱정을 섞는다. 답을 쓰거나 내 답을 기다릴 때는 그 모습이 먼저다.
        XCTAssertEqual(AingLife.mood(status(.working), worried: false, blocked: true), .troubled)
        XCTAssertEqual(AingLife.mood(status(.idle), worried: false, dozing: true, blocked: true), .troubled)
        XCTAssertEqual(AingLife.mood(status(.working), worried: false, writing: true, blocked: true), .writing)
        XCTAssertEqual(AingLife.mood(status(.waitsForMe), worried: false, blocked: true), .waiting)
        XCTAssertEqual(AingLife.mood(status(.stuck), worried: false, blocked: true), .worried)
    }

    /// 걱정하는 얼굴은 같은 시계에서 나온다: 머리와 큰 자리의 얼굴이 같고, 다음에 바뀔 때를 알고 기다린다.
    func testTheTroubledFaceTurnsOnOneClock() {
        let round = AingLife.fretRound
        XCTAssertTrue(AingLife.isFretting(at: round * 3)); XCTAssertTrue(AingLife.isFretting(at: round * 3 + AingLife.frets - 0.1))
        XCTAssertFalse(AingLife.isFretting(at: round * 3 + AingLife.frets + 0.1)); XCTAssertFalse(AingLife.isFretting(at: round * 4 - 0.1))
        for start in stride(from: 100.0, to: 140, by: 0.7) {
            let turn = start + AingLife.untilFretTurns(at: start)
            XCTAssertGreaterThan(turn, start); XCTAssertNotEqual(AingLife.isFretting(at: turn + 0.02), AingLife.isFretting(at: start), "\(start)")
        }
    }

    func testItCheersOnlyWhenRealWorkEndsWell() {
        XCTAssertTrue(AingLife.cheers(from: .working, to: .idle, worked: 60))
        XCTAssertFalse(AingLife.cheers(from: .working, to: .idle, worked: 2), "잠깐 읽은 것에는 뛰지 않는다")
        XCTAssertFalse(AingLife.cheers(from: .working, to: .stuck, worked: 60)); XCTAssertFalse(AingLife.cheers(from: .waitsForMe, to: .idle, worked: 60))
    }

    func testItTalksOnlyForAMessageThatJustArrived() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let old = AingSaid(projectID: "p", id: "a", at: now.addingTimeInterval(-300))
        XCTAssertTrue(AingLife.speaks(old: old, new: AingSaid(projectID: "p", id: "b", at: now.addingTimeInterval(-1)), now: now))
        XCTAssertTrue(AingLife.speaks(old: AingSaid(projectID: "p"), new: AingSaid(projectID: "p", id: "b", at: now), now: now), "내 글 다음에 온 답")
        XCTAssertFalse(AingLife.speaks(old: old, new: old, now: now))
        XCTAssertFalse(AingLife.speaks(old: old, new: AingSaid(projectID: "q", id: "b", at: now), now: now), "프로젝트를 바꾼 것이다")
        XCTAssertFalse(AingLife.speaks(old: AingSaid(projectID: "p"), new: AingSaid(projectID: "p", id: "b", at: now.addingTimeInterval(-600)), now: now), "지난 글을 불러왔다")
    }

    /// 되풀이의 처음과 끝이 이어지고, 1분이 넘고, 쉬는 사이가 고르지 않고, 작다.
    func testLoopsAreSeamlessLongAndSmall() {
        for mood in AingMood.allCases {
            let breath = AingLife.breathing(mood), play = AingLife.playing(mood)
            XCTAssertEqual(breath.keys.first?.pose, AingLife.standing); XCTAssertEqual(breath.keys.last?.pose.tall ?? 0, AingLife.standing.tall, accuracy: 0.0001)
            XCTAssertEqual(play.keys.first?.pose, .still); XCTAssertEqual(play.keys.last?.pose, .still)
            XCTAssertGreaterThan(play.period, 60, mood.rawValue); XCTAssertEqual(play.keys.last?.at, play.period)
            XCTAssertEqual(play.keys.map(\.at), play.keys.map(\.at).sorted())
            for key in play.keys {
                XCTAssertLessThan(abs(key.pose.tilt), 0.17, "기울기는 10도 아래"); XCTAssertLessThan(key.pose.y, 0.07); XCTAssertLessThan(abs(key.pose.x), 0.05)
                XCTAssertLessThan(abs(key.pose.tall - 1), 0.07); XCTAssertEqual(key.pose.wide * key.pose.tall, 1, accuracy: 0.02)
            }
            // 쉬는 사이(자세가 그대로인 틈)의 길이가 저마다 다르다.
            let rests = zip(play.keys, play.keys.dropFirst()).map { $1.at - $0.at }.filter { $0 > 1 }
            XCTAssertGreaterThan(rests.count, 4); XCTAssertGreaterThan((rests.max() ?? 0) - (rests.min() ?? 0), 1)
        }
        XCTAssertEqual(AingLife.playing(.calm), AingLife.playing(.calm), "켤 때마다 같다: 머리와 큰 자리의 아잉이가 같은 짓을 한다")
        XCTAssertGreaterThan(AingLife.pace(.sleepy).period, AingLife.pace(.calm).period); XCTAssertLessThan(AingLife.pace(.writing).period, AingLife.pace(.working).period)
    }

    func testPoseIsReadFromTheSharedClock() {
        let track = AingTrack(period: 2, keys: [.init(at: 0, pose: .still), .init(at: 1, pose: AingPose(y: 0.1)), .init(at: 2, pose: .still)])
        XCTAssertEqual(track.pose(at: 0.5).y, 0.05, accuracy: 0.0001); XCTAssertEqual(track.pose(at: 100.5).y, 0.05, accuracy: 0.0001)
        XCTAssertEqual(track.pose(at: 2).y, 0); XCTAssertEqual(AingTrack.phase(-0.5, period: 2), 1.5); XCTAssertEqual(AingTrack.phase(1, period: 0), 0)
        // 발끝이 기준점이다: 기울고 늘어나도 발끝은 제자리다.
        let moved = AingPose(x: 0.1, y: 0.2, tilt: 0.1, wide: 0.9, tall: 1.1).transform(size: 100)
        XCTAssertEqual(moved.m41, 10, accuracy: 0.001); XCTAssertEqual(moved.m42, -20, accuracy: 0.001)
    }

    func testOneShotsStartAndEndStandingStill() {
        for act in AingAct.allCases {
            XCTAssertEqual(act.gesture.pose(at: 0), .still, act.rawValue); XCTAssertEqual(act.gesture.pose(at: 1), .still, act.rawValue)
            XCTAssertLessThan(act.gesture.length, 2)
            XCTAssertEqual(act.gesture.points.map(\.at), act.gesture.points.map(\.at).sorted())
        }
    }

    /// 3~7초마다 고르지 않게, 가끔 두 번. 감긴 시간은 0.12초.
    func testBlinksComeIrregularlyAndSometimesTwice() {
        let blinks = AingLife.blinks, gaps = zip(blinks.starts, blinks.starts.dropFirst()).map { $1 - $0 }
        let doubles = gaps.filter { $0 < 0.5 }, singles = gaps.filter { $0 >= 0.5 }
        XCTAssertFalse(doubles.isEmpty); XCTAssertLessThan(doubles.count, singles.count / 2)
        XCTAssertTrue(singles.allSatisfy { (3...7.01).contains($0) }, "\(singles)")
        XCTAssertGreaterThan((singles.max() ?? 0) - (singles.min() ?? 0), 2)
        XCTAssertGreaterThan(blinks.period, 60); XCTAssertEqual(AingLife.shut, 0.12)
        let keys = AingLife.blinkKeys
        XCTAssertEqual(keys.map(\.at), keys.map(\.at).sorted()); XCTAssertEqual(keys.first?.shown, 0); XCTAssertEqual(keys.last?.shown, 0)
        XCTAssertEqual(keys.filter { $0.shown == 1 }.count, blinks.starts.count * 2)
    }

    #if os(iOS)
    private func dressed(eyes: Bool = true, size: CGFloat = 40) throws -> AingLifeView {
        let view = AingLifeView(frame: CGRect(x: 0, y: 0, width: size, height: size))
        view.dress(face: try XCTUnwrap(LayerFaces.image(named: "aing-calm", size: size, scale: 2)),
                   eyes: eyes ? try XCTUnwrap(LayerFaces.image(named: SecretaryCharacter.aing.closedEyes(), size: size, scale: 2)) : nil, size: size)
        return view
    }

    func testLayersRunByThemselvesOnlyWhileSeen() throws {
        let view = try dressed()
        view.live(.calm, moving: true)
        XCTAssertNil(view.breather.animation(forKey: AingLifeView.loop), "창 밖에서는 걸지 않는다")
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 80, height: 80))
        window.addSubview(view)
        for part in [view.breather, view.player, view.eyes] {
            let loop = try XCTUnwrap(part.animation(forKey: AingLifeView.loop))
            XCTAssertEqual(loop.repeatCount, .infinity); XCTAssertFalse(loop.isRemovedOnCompletion)
        }
        XCTAssertEqual(view.breather.animation(forKey: AingLifeView.loop)?.preferredFrameRateRange.maximum, 20, "늘 떠 있는 머리의 아잉이는 드물게 그린다")
        XCTAssertEqual(AingLifeView.pace(106).maximum, 30, "쉬는 화면이 높은 주사율을 붙들지 않는다")
        // 눈은 그림과 같은 레이어 안에 있어 숨과 짓을 함께 따른다.
        XCTAssertTrue(view.eyes.superlayer === view.face.superlayer); XCTAssertEqual(view.eyes.frame, view.face.frame)
        view.live(.calm, moving: false)
        for part in [view.breather, view.player, view.eyes] { XCTAssertNil(part.animation(forKey: AingLifeView.loop), "덮이면 멈춘다") }
        view.live(.calm, moving: true)
        NotificationCenter.default.post(name: UIApplication.didEnterBackgroundNotification, object: nil)
        XCTAssertNil(view.breather.animation(forKey: AingLifeView.loop), "앱이 뒤로 가면 멈춘다")
        NotificationCenter.default.post(name: UIApplication.willEnterForegroundNotification, object: nil)
        XCTAssertNotNil(view.breather.animation(forKey: AingLifeView.loop))
        view.removeFromSuperview()
        XCTAssertNil(view.breather.animation(forKey: AingLifeView.loop))
    }

    /// 앱을 켤 때 날아온 아잉이는 선 자세로 닿는다. 머리의 것은 시계의 자세로 건너뛰지 않고 거기서 이어 간다.
    func testTheHeadStartsFromStandingAfterTheLaunchFlight() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 80, height: 80))
        let flown = try dressed(), swapped = try dressed()
        for view in [flown, swapped] { window.addSubview(view); view.live(.calm, moving: false) }
        flown.live(.calm, moving: true, softly: true)
        let blend = try XCTUnwrap(flown.breather.animation(forKey: AingLifeView.blend) as? CABasicAnimation)
        XCTAssertEqual((blend.fromValue as? NSValue)?.caTransform3DValue.m22 ?? 0, AingLife.standing.tall, accuracy: 0.0001)
        XCTAssertGreaterThan(try XCTUnwrap(flown.breather.animation(forKey: AingLifeView.loop)).beginTime, blend.beginTime, "되풀이는 넘어간 다음부터")
        swapped.live(.calm, moving: true)
        XCTAssertNil(swapped.breather.animation(forKey: AingLifeView.blend), "머리와 큰 아잉이가 자리를 바꿀 때는 하던 자세를 바로 잇는다")
    }

    func testSleepingKeepsTheEyesShutAndNoEyesMeansNoBlink() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 80, height: 80))
        let view = try dressed()
        window.addSubview(view)
        view.live(.sleepy, moving: true)
        XCTAssertEqual(view.eyes.opacity, 1); XCTAssertNil(view.eyes.animation(forKey: AingLifeView.loop))
        view.live(.calm, moving: true)
        XCTAssertEqual(view.eyes.opacity, 0); XCTAssertNotNil(view.eyes.animation(forKey: AingLifeView.loop))
        let blind = try dressed(eyes: false)
        window.addSubview(blind)
        blind.live(.calm, moving: true)
        XCTAssertNil(blind.eyes.animation(forKey: AingLifeView.loop)); XCTAssertNotNil(blind.breather.animation(forKey: AingLifeView.loop), "숨은 쉰다")
        blind.live(.sleepy, moving: true)
        XCTAssertEqual(blind.eyes.opacity, 0)
    }

    func testACuePlaysOnceAndTheFirstOneIsOld() throws {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 80, height: 80))
        let view = try dressed()
        window.addSubview(view)
        view.live(.calm, moving: true)
        view.follow(AingCue(act: .happy, id: 3))
        XCTAssertNil(view.actor.animation(forKey: AingLifeView.act), "화면을 새로 그릴 때 지난 짓을 되풀이하지 않는다")
        view.follow(AingCue(act: .touched, id: 4))
        XCTAssertEqual(view.actor.animation(forKey: AingLifeView.act)?.duration ?? 0, AingGesture.touched.length, accuracy: 0.001)
        view.actor.removeAllAnimations()
        view.follow(AingCue(act: .touched, id: 4))
        XCTAssertNil(view.actor.animation(forKey: AingLifeView.act))
        view.live(.calm, moving: false)
        view.follow(AingCue(act: .happy, id: 5))
        XCTAssertNil(view.actor.animation(forKey: AingLifeView.act), "가려진 동안에는 하지 않는다")
    }

    /// 감은 눈은 캐릭터와 표정마다 있고, 원래 그림과 크기가 같다.
    func testEveryCharacterHasClosedEyesThatFit() throws {
        for character in SecretaryCharacter.allCases {
            for mood in [SecretaryCharacter.Mood.calm, .worried] {
                let face = try XCTUnwrap(UIImage(named: character.image(mood))?.cgImage), eyes = try XCTUnwrap(UIImage(named: character.closedEyes(mood))?.cgImage, character.rawValue)
                XCTAssertEqual(eyes.width, face.width); XCTAssertEqual(eyes.height, face.height)
            }
        }
        XCTAssertNil(LayerFaces.image(named: "없는 그림", size: 40, scale: 2)); XCTAssertNil(LayerFaces.image(named: "없는 그림", size: 40, scale: 2))
    }
    #endif
}
