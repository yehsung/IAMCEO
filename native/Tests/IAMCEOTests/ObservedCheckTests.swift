import Foundation
import Observation
import XCTest
@testable import IAMCEO

/// 지켜볼 값과, 확인할 때마다 읽은 것.
@MainActor @Observable private final class CheckProbe {
    var a = 0
    var b = 0
    @ObservationIgnored var hidden = 0
    @ObservationIgnored var seen: [String] = []
}

/// 짧은 기다림과 30초 기다림을 시험이 따로 깨운다.
@MainActor private final class CheckPauses {
    let settle = ManualPause(), fallback = ManualPause()
    func makeCheck() -> ObservedCheck {
        ObservedCheck(pause: { duration in
            if duration < .seconds(1) { try await self.settle.pause(duration) } else { try await self.fallback.pause(duration) }
        })
    }
}

/// 0.4.0(C7): 0.5초마다 돌던 점검 대신 바뀔 때만 확인한다. 관찰은 한 번 울리고 끝나므로, 확인할 때마다 다시 걸리는지를 본다.
@MainActor final class ObservedCheckTests: XCTestCase {
    /// 바뀐 값이 확인을 부를 만큼 기다렸다가, 부르지 않았는지 본다.
    private func quiet() async { try? await Task.sleep(for: .milliseconds(100)) }

    func testManyChangesMakeOneCheckAndEveryCheckWatchesAgain() async {
        let probe = CheckProbe(), pauses = CheckPauses(), check = pauses.makeCheck()
        check.start { probe.seen.append("\(probe.a)") }
        XCTAssertTrue(check.isRunning)
        await pollUntil("첫 확인") { pauses.fallback.waiting == 1 }
        XCTAssertEqual(probe.seen, ["0"])
        for round in 1...3 {
            probe.a = round * 10
            await pollUntil("바뀜 \(round)") { pauses.settle.waiting == 1 }
            // 확인은 조금 뒤에 하고, 그 사이의 변화는 그 한 번이 읽는다.
            XCTAssertEqual(probe.seen.count, round)
            probe.a += 1; probe.a += 1
            await quiet()
            XCTAssertEqual(pauses.settle.waiting, 1)
            pauses.settle.fire()
            await pollUntil("확인 \(round)") { probe.seen.count == round + 1 }
            XCTAssertEqual(probe.seen.last, "\(round * 10 + 2)")
        }
        await quiet()
        XCTAssertEqual(pauses.settle.waiting, 0, "바뀌지 않으면 아무 일도 하지 않는다")
        XCTAssertEqual(pauses.settle.requested, Array(repeating: .milliseconds(250), count: 3),
                       "0.5초마다 돌 때의 평균 늦음(0.25초)보다 늦지 않다")
        XCTAssertEqual(pauses.fallback.requested, [.seconds(30)])
        check.stop()
    }

    func testTheWatchedValuesFollowThePathTheLastCheckTook() async {
        let probe = CheckProbe(), pauses = CheckPauses(), check = pauses.makeCheck()
        check.start { probe.seen.append(probe.a == 0 ? "-" : "\(probe.b)") }
        await pollUntil("첫 확인") { probe.seen == ["-"] }
        probe.b = 1
        await quiet()
        XCTAssertEqual(pauses.settle.waiting, 0, "읽지 않은 값은 지켜보지 않는다")
        probe.a = 1
        await pollUntil("바뀜") { pauses.settle.waiting == 1 }
        pauses.settle.fire()
        await pollUntil("확인") { probe.seen == ["-", "1"] }
        probe.b = 2
        await pollUntil("새로 읽은 값의 바뀜") { pauses.settle.waiting == 1 }
        pauses.settle.fire()
        await pollUntil("확인") { probe.seen == ["-", "1", "2"] }
        check.stop()
    }

    /// 관찰이 놓친 것(여기서는 관찰하지 않는 값)은 30초 확인이 읽는다. Mac 이 잠들었다 깨면 이 기다림이 먼저 끝난다.
    func testTheThirtySecondCheckCatchesWhatWatchingMissedAndKeepsWatching() async {
        let probe = CheckProbe(), pauses = CheckPauses(), check = pauses.makeCheck()
        check.start { _ = probe.a; probe.seen.append("\(probe.hidden)") }
        await pollUntil("첫 확인") { pauses.fallback.waiting == 1 }
        for round in 1...3 {
            probe.hidden = round
            await quiet()
            XCTAssertEqual(pauses.settle.waiting, 0)
            pauses.fallback.fire()
            await pollUntil("30초 확인 \(round)") { probe.seen.count == round + 1 && pauses.fallback.waiting == 1 }
            XCTAssertEqual(probe.seen.last, "\(round)")
        }
        // 30초 확인을 여러 번 지나도 관찰은 그대로 하나 걸려 있다.
        probe.a = 1
        await pollUntil("바뀜") { pauses.settle.waiting == 1 }
        await quiet()
        XCTAssertEqual(pauses.settle.requested.count, 1)
        pauses.settle.fire()
        await pollUntil("확인") { probe.seen.count == 5 }
        check.stop()
    }

    func testAskingAgainWatchesWhatTheNextCheckReads() async {
        let probe = CheckProbe(), pauses = CheckPauses(), check = pauses.makeCheck()
        check.again()
        XCTAssertEqual(pauses.settle.waiting, 0, "시작하기 전에는 아무 일도 없다")
        check.start { probe.seen.append(probe.hidden == 0 ? "-" : "\(probe.b)") }
        await pollUntil("첫 확인") { probe.seen == ["-"] }
        probe.hidden = 1
        check.again(); check.again()
        await pollUntil("다시") { pauses.settle.waiting == 1 }
        pauses.settle.fire()
        await pollUntil("확인") { probe.seen == ["-", "0"] }
        probe.b = 7
        await pollUntil("바뀜") { pauses.settle.waiting == 1 }
        pauses.settle.fire()
        await pollUntil("확인") { probe.seen == ["-", "0", "7"] }
        check.stop()
    }

    func testStoppingEndsEveryWaitAndStartingAgainWatchesOnce() async {
        let probe = CheckProbe(), pauses = CheckPauses(), check = pauses.makeCheck()
        check.start { probe.seen.append("\(probe.a)") }
        await pollUntil("첫 확인") { pauses.fallback.waiting == 1 }
        probe.a = 1
        await pollUntil("바뀜") { pauses.settle.waiting == 1 }
        check.stop()
        XCTAssertFalse(check.isRunning)
        await pollUntil("멈춤") { pauses.settle.waiting == 0 && pauses.fallback.waiting == 0 }
        probe.a = 2; check.again()
        await quiet()
        XCTAssertEqual(probe.seen, ["0"])
        XCTAssertEqual(pauses.settle.waiting, 0)
        check.start { probe.seen.append("다시 \(probe.a)") }
        await pollUntil("다시 시작") { pauses.fallback.waiting == 1 }
        XCTAssertEqual(probe.seen, ["0", "다시 2"])
        probe.a = 3
        await pollUntil("바뀜") { pauses.settle.waiting == 1 }
        pauses.settle.fire()
        await pollUntil("확인") { probe.seen == ["0", "다시 2", "다시 3"] }
        check.stop()
    }
}
