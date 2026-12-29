import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0: 아잉이 화면이 퍼지는 셈(화면 없이).
final class AingStageMathTests: XCTestCase {
    private let screen = CGSize(width: 402, height: 874)
    private let head = CGPoint(x: 201, y: 84)

    func testReachCoversTheFarthestCorner() {
        let reach = AingStageMath.reach(center: head, in: screen)
        XCTAssertEqual(reach, 817, accuracy: 1)
        for corner in [CGPoint.zero, CGPoint(x: 402, y: 0), CGPoint(x: 0, y: 874), CGPoint(x: 402, y: 874)] {
            XCTAssertGreaterThan(reach, hypot(corner.x - head.x, corner.y - head.y), "어느 귀퉁이도 원 밖에 남지 않는다")
        }
        XCTAssertGreaterThan(AingStageMath.reach(center: CGPoint(x: 40, y: 800), in: screen), hypot(362, 800), "머리가 어디에 있어도 같다")
    }

    func testCircleStartsAtTheHeadAndEndsFullSize() {
        let reach = AingStageMath.reach(center: head, in: screen)
        XCTAssertEqual(AingStageMath.scale(0, reach: reach) * reach, 28, accuracy: 0.001)
        XCTAssertEqual(AingStageMath.scale(0, reach: reach), 0.034, accuracy: 0.001)
        XCTAssertEqual(AingStageMath.scale(1, reach: reach), 1, accuracy: 0.0001)
        XCTAssertEqual(AingStageMath.scale(0.5, reach: reach) * reach, (28 + reach) / 2, accuracy: 0.001, "진행값과 반지름은 곧게 이어진다")
        XCTAssertEqual(AingStageMath.scale(0, reach: 10), 1, "아주 작은 화면에서도 뒤집히지 않는다")
    }

    func testFingerMovesTheProgressAndDecidesTheEnd() {
        XCTAssertEqual(AingStageMath.closing(moved: 0, width: 402), 1)
        XCTAssertEqual(AingStageMath.closing(moved: 201, width: 402), 0.5)
        XCTAssertEqual(AingStageMath.closing(moved: -50, width: 402), 1, "왼쪽으로 밀어도 넘치지 않는다")
        XCTAssertEqual(AingStageMath.closing(moved: 900, width: 402), 0)
        XCTAssertEqual(AingStageMath.closing(moved: 10, width: 0), 1)
        XCTAssertFalse(AingStageMath.closes(projected: 134, width: 402))
        XCTAssertTrue(AingStageMath.closes(projected: 135, width: 402))
        XCTAssertFalse(AingStageMath.closes(projected: 10, width: 0))
    }

    func testRampsAndTrimmedEnds() {
        XCTAssertEqual(AingStageMath.ramp(0.45, 0.45, 0.85), 0)
        XCTAssertEqual(AingStageMath.ramp(0.65, 0.45, 0.85), 0.5, accuracy: 0.0001)
        XCTAssertEqual(AingStageMath.ramp(1, 0.45, 0.85), 1)
        XCTAssertEqual(AingStageMath.ramp(0.3, 0.5, 0.5), 0); XCTAssertEqual(AingStageMath.ramp(0.5, 0.5, 0.5), 1)
        // 정한 시간이 다 된 스프링(튀지 않음)에 남은 몫: (1 + 2π)·e^(-2π). 그때 이미 끝에 가 있어야 마지막에 튀지 않는다.
        let left = (1 + 2 * Double.pi) * exp(-2 * Double.pi)
        XCTAssertEqual(AingStageMath.trimmed(left), 0); XCTAssertEqual(AingStageMath.trimmed(1 - left), 1)
        XCTAssertEqual(AingStageMath.trimmed(0.5), 0.5, accuracy: 0.0001)
        XCTAssertEqual(AingStageMath.between(46, 80, 0), 46); XCTAssertEqual(AingStageMath.between(46, 80, 1), 80)
    }

    func testLayoutKeepsOneArrivalPlace() {
        let tall = AingStageLayout(size: screen, top: 62, bottom: 34)
        XCTAssertEqual(tall.center, CGPoint(x: 201, y: 132)); XCTAssertEqual(tall.disc, 136); XCTAssertEqual(tall.avatar, 106)
        XCTAssertEqual(tall.under, 200)
        let small = AingStageLayout(size: CGSize(width: 375, height: 667), top: 20, bottom: 0)
        for layout in [tall, small] {
            XCTAssertEqual(layout.avatar / layout.disc, SecretaryOrbAvatar.share, accuracy: 0.004, "머리의 원이 커져 그대로 이 원이 된다")
            // 연필은 원에 겹치되 아잉이의 얼굴까지 들어오지 않는다.
            let far = hypot(layout.pencilOffset, layout.pencilOffset), edge = layout.disc / 2
            XCTAssertLessThan(far - layout.pencil / 2, edge, "원에 겹친다"); XCTAssertGreaterThan(far + layout.pencil / 2, edge, "원 밖으로 나온다")
            XCTAssertGreaterThan(far, edge, "겹치는 쪽이 반보다 작다")
        }
        XCTAssertTrue(small.compact); XCTAssertEqual(small.disc, 108); XCTAssertEqual(small.avatar, 84)
        let large = AingStageLayout(size: screen, top: 62, bottom: 34, largeText: true)
        XCTAssertEqual(large.disc, 108); XCTAssertEqual(large.center, CGPoint(x: 201, y: 118))
    }

    /// 출렁임은 늘어난 만큼 좁아지고, 한 번 반쯤에서 멎는다. 글자에는 걸지 않는다(이름과 목록은 자리만 따라온다).
    func testJellyKeepsItsVolumeAndStopsAfterOneAndAHalf() {
        XCTAssertEqual(AingJelly.wave(0), 0); XCTAssertEqual(AingJelly.wave(AingJelly.length), 0); XCTAssertEqual(AingJelly.wave(9), 0); XCTAssertEqual(AingJelly.wave(-1), 0)
        let values = (0...860).map { AingJelly.wave(Double($0) / 1000) }
        XCTAssertLessThan(zip(values, values.dropFirst()).map { abs($1 - $0) }.max() ?? 1, 0.016, "한 순간에 튀는 곳이 없다")
        // 눌림 → 튀어 오름 → 아주 조금 눌림. 갈수록 작아진다.
        let peaks = AingJelly.beats.dropFirst(2).map { abs($0.value) }
        XCTAssertEqual(peaks, peaks.sorted(by: >)); XCTAssertEqual(peaks.filter { $0 > 0.2 }.count, 2)
        for amount in [AingJelly.orb, -AingJelly.orb, AingJelly.figure, -AingJelly.figure] {
            let size = AingJelly.squash(amount)
            XCTAssertEqual(size.width * size.height, 1, accuracy: 0.016, "부피가 거의 그대로다"); XCTAssertEqual(size.height > 1, amount > 0)
        }
        XCTAssertEqual(AingJelly.beats.last?.at, AingJelly.length)
    }

    #if os(iOS)
    /// 원과 아잉이는 같은 진행값을 같은 식으로 읽는다. 끝에서는 정확히 제자리다.
    func testHoleAndFlightArriveExactly() {
        let rect = CGRect(origin: .zero, size: screen)
        XCTAssertEqual(AingStageHole(progress: 0, start: head).path(in: rect).boundingRect, CGRect(x: 173, y: 56, width: 56, height: 56))
        XCTAssertEqual(AingStageHole(progress: 0.99, start: head).path(in: rect).boundingRect, rect, "다 펼치면 자르지 않는 것과 같다")
        let flight = AingStageFlight(progress: 0, small: 0.5, shift: CGSize(width: 10, height: -40)), size = CGSize(width: 100, height: 100)
        let centre = CGPoint(x: 50, y: 50)
        XCTAssertEqual(centre.applying(flight.effectValue(size: size)), CGPoint(x: 60, y: 10))
        var landed = flight; landed.animatableData = 1
        XCTAssertEqual(CGPoint(x: 0, y: 0).applying(landed.effectValue(size: size)), .zero)
        // 출렁임은 발끝을 붙인 채이고, 닫을 때는 세기가 줄어 어디서 끼어들어도 이어진다.
        let pressed = AingJellyEffect(state: AingJellyState(time: 0.34), strength: 0.05).effectValue(size: size)
        XCTAssertEqual(CGPoint(x: 50, y: 100).applying(pressed).y, 100, accuracy: 0.001); XCTAssertEqual(CGPoint(x: 50, y: 0).applying(pressed).y, 5, accuracy: 0.001)
        XCTAssertEqual(AingJellyEffect(state: AingJellyState(time: 0.34, amount: 0), strength: 0.05).effectValue(size: size), ProjectionTransform())
        // 손가락을 따라갈 때 원은 바로, 글은 카드와 함께 보이며 단추는 거의 다 펼쳤을 때만 보인다.
        XCTAssertEqual(AingStageState(1), .open); XCTAssertEqual(AingStageState(0), .closed)
        let half = AingStageState(0.5)
        XCTAssertEqual(half.skin, 1); XCTAssertEqual(half.name, 1); XCTAssertEqual(half.list, 1); XCTAssertEqual(half.chrome, 0)
        // 카드 안의 글은 카드와 같은 배율이고 늘 아잉이 원 바로 아래에서 시작한다. 다 펼치면 제자리다.
        let layout = AingStageLayout(size: screen, top: 62, bottom: 34)
        var unfold = AingStageUnfold(progress: 0, start: head, layout: layout)
        XCTAssertEqual(CGPoint(x: layout.center.x, y: layout.under).applying(unfold.effectValue(size: screen)).y, head.y + AingStageMath.seed, accuracy: 0.001)
        XCTAssertEqual(CGPoint(x: 0, y: 0).applying(unfold.effectValue(size: screen)).x, head.x - AingStageMath.seed, accuracy: 0.001)
        unfold.animatableData = 1
        XCTAssertEqual(unfold.effectValue(size: screen), ProjectionTransform())
        XCTAssertEqual(AingStageMath.corner(0), AingStageMath.seed); XCTAssertEqual(AingStageMath.corner(1), 0)
    }
    #endif
}
