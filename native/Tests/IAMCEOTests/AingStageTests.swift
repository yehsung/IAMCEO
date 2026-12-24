import CoreGraphics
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
        XCTAssertEqual(tall.center, CGPoint(x: 201, y: 132)); XCTAssertEqual(tall.disc, 128); XCTAssertEqual(tall.avatar, 100)
        XCTAssertEqual(tall.under, 212)
        for layout in [tall, AingStageLayout(size: CGSize(width: 375, height: 667), top: 20, bottom: 0)] {
            XCTAssertEqual(layout.avatar / layout.disc, SecretaryOrbAvatar.share, accuracy: 0.004, "머리의 원이 커져 그대로 이 원이 된다")
        }
        let small = AingStageLayout(size: CGSize(width: 375, height: 667), top: 20, bottom: 0)
        XCTAssertTrue(small.compact); XCTAssertEqual(small.disc, 108); XCTAssertEqual(small.avatar, 84)
        let large = AingStageLayout(size: screen, top: 62, bottom: 34, largeText: true)
        XCTAssertEqual(large.disc, 108); XCTAssertEqual(large.center, CGPoint(x: 201, y: 122))
    }
}
