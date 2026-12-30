import Foundation
import XCTest
@testable import IAMCEO

/// 멈췄을 때 스스로 닫는 판단. 멀쩡한 앱을 닫지 않는 것이 먼저다.
final class StuckJudgeTests: XCTestCase {
    private typealias Sample = StuckJudge.Sample
    /// 2초마다 본 것을 차례로 넣고 나온 판단을 돌려준다.
    private func run(seconds: Int, from start: Double = 100, step: Double = 2, _ sample: (Double) -> Sample) -> [StuckJudge.Verdict] {
        var judge = StuckJudge()
        return stride(from: 0, through: Double(seconds), by: step).map { judge.take(sample(start + $0)) }
    }
    private func closes(_ verdicts: [StuckJudge.Verdict]) -> Bool {
        verdicts.contains { if case .hopeless = $0 { true } else { false } }
    }

    func testSpinningMainThreadIsClosedOnlyAfterTwentySeconds() {
        let spin = { (t: Double) in Sample(uptime: t, beats: 7, idle: false, cpu: t) }
        let verdicts = run(seconds: 20, spin)
        XCTAssertFalse(closes(Array(verdicts.dropLast())))
        XCTAssertEqual(verdicts.last, .hopeless(seconds: 20, cpuShare: 1))
        XCTAssertEqual(verdicts[1], .fine)
        XCTAssertEqual(verdicts[2], .stuck(seconds: 4, cpuShare: 1))
    }

    func testAnyAnswerStartsTheCountAgain() {
        // 18초를 헛돌다 한 번 답하고 또 18초: 큰 자료를 잇달아 여는 느림이다.
        XCTAssertFalse(closes(run(seconds: 36) { Sample(uptime: $0, beats: $0 < 118 ? 1 : 2, idle: false, cpu: $0) }))
    }

    func testWaitingWithoutCPUIsNeverClosed() {
        let verdicts = run(seconds: 600) { Sample(uptime: $0, beats: 1, idle: false, cpu: 3) }
        XCTAssertFalse(closes(verdicts))
        XCTAssertEqual(verdicts.last, .stuck(seconds: 600, cpuShare: 0))
        XCTAssertFalse(closes(run(seconds: 600) { Sample(uptime: $0, beats: 1, idle: false, cpu: $0 * 0.7) }))
    }

    func testIdleAppIsFine() {
        XCTAssertEqual(Set(run(seconds: 600) { Sample(uptime: $0, beats: 1, idle: true, cpu: 3) }.map { "\($0)" }), ["fine"])
    }

    func testDebuggerIsNeverClosed() {
        XCTAssertEqual(Set(run(seconds: 600) { Sample(uptime: $0, beats: 1, idle: false, cpu: $0, debugged: true) }.map { "\($0)" }), ["fine"])
    }

    func testPausedAppStartsOver() {
        // 앱이 통째로 멈춰 있다 깨어났다(뒤로 감, 잠듦). 지켜보는 쪽도 함께 쉬었다.
        var judge = StuckJudge()
        _ = judge.take(Sample(uptime: 100, beats: 1, idle: false, cpu: 0))
        _ = judge.take(Sample(uptime: 102, beats: 1, idle: false, cpu: 2))
        XCTAssertEqual(judge.take(Sample(uptime: 700, beats: 1, idle: false, cpu: 600)), .fine)
        XCTAssertEqual(judge.take(Sample(uptime: 702, beats: 1, idle: false, cpu: 602)), .fine)
    }

    func testUnreadableCPUDoesNotClose() {
        XCTAssertFalse(closes(run(seconds: 60) { Sample(uptime: $0, beats: 1, idle: false, cpu: $0 < 110 ? $0 : 0) }))
    }
}

final class StuckLedgerTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let place = StuckPlace(project: "p1", tab: "files", file: "f1")
    private func note(at: Date, place: StuckPlace?, closed: Bool = false) -> StuckNote {
        StuckNote(at: at, place: place, screen: "files>file:video", moving: place == nil, seconds: 8, cpuPercent: 99, closed: closed)
    }

    func testCleanEndDoesNothing() {
        var ledger = StuckLedger()
        let opened = ledger.open(now: now)
        XCTAssertEqual(opened.plan, StuckLedger.Plan())
        XCTAssertNil(opened.ended)
        XCTAssertEqual(ledger, StuckLedger())
    }

    func testForcedQuitWhileStuckReturnsQuietly() {
        var ledger = StuckLedger(note: note(at: now - 20, place: place))
        let opened = ledger.open(now: now)
        XCTAssertEqual(opened.plan, StuckLedger.Plan(place: place, tells: false))
        XCTAssertNil(ledger.note)
        XCTAssertTrue(ledger.mayClose(now: now))
        XCTAssertEqual(ledger.open(now: now).plan, StuckLedger.Plan(), "한 번만 돌려놓는다")
    }

    func testSecondFreezeStartsPlainAndIsNotClosedAgain() {
        var ledger = StuckLedger(note: note(at: now - 300, place: place, closed: true))
        XCTAssertEqual(ledger.open(now: now - 290).plan, StuckLedger.Plan(place: place, tells: true))
        XCTAssertFalse(ledger.mayClose(now: now))
        ledger.note = note(at: now - 5, place: place)
        XCTAssertEqual(ledger.open(now: now).plan, StuckLedger.Plan())
        XCTAssertFalse(ledger.mayClose(now: now + 3000))
        XCTAssertTrue(ledger.mayClose(now: now + 3400))
    }

    func testFreezeWhileMovingAndOldFreezeStartPlain() {
        var moving = StuckLedger(note: note(at: now - 20, place: nil, closed: true))
        XCTAssertEqual(moving.open(now: now).plan, StuckLedger.Plan(place: nil, tells: true))
        var old = StuckLedger(note: note(at: now - 7200, place: place))
        XCTAssertNil(old.open(now: now).plan.place)
    }

    func testClockSetBackDoesNotBlockForever() {
        XCTAssertTrue(StuckLedger(closedAt: now + 86_400).mayClose(now: now))
    }
}

final class StuckRecordTests: XCTestCase {
    func testScreenNamesCarryKindsOnly() {
        XCTAssertEqual(StuckScreen.name(tab: .files, fileKind: "video", detail: true, over: nil), "files>file:video")
        XCTAssertEqual(StuckScreen.name(tab: .files, fileKind: "비밀 보고서", detail: true, over: "settings"), "files>file:other+settings")
        XCTAssertEqual(StuckScreen.name(tab: .chat, fileKind: nil, detail: true, over: nil), "chat>detail")
        XCTAssertEqual(StuckScreen.name(tab: .chat, fileKind: nil, detail: false, over: nil), "chat")
    }

    func testStacksKeepAddressesInOrder() {
        let json = #"{"callStackPerThread":true,"callStacks":[{"threadAttributed":true,"callStackRootFrames":[{"binaryUUID":"A","binaryName":"IAMCEO","address":4096,"offsetIntoBinaryTextSegment":16,"sampleCount":1,"subFrames":[{"binaryUUID":"B","binaryName":"UIKitCore","address":8192,"offsetIntoBinaryTextSegment":32,"sampleCount":3},{"binaryUUID":"A","binaryName":"IAMCEO","address":4112,"offsetIntoBinaryTextSegment":48}]}]},{"callStackRootFrames":[]}]}"#
        var writer = StuckStackWriter()
        writer.add(json: Data(json.utf8))
        XCTAssertEqual(writer.stacks, [StuckRecord.Stack(blamed: true, frames: ["0 0 0x1000 +0x10", "1 1 0x2000 +0x20 x3", "1 0 0x1010 +0x30"])])
        XCTAssertEqual(writer.images, [.init(uuid: "A", name: "IAMCEO"), .init(uuid: "B", name: "UIKitCore")])
        writer.add(json: Data("not json".utf8))
        XCTAssertEqual(writer.stacks.count, 1)
    }

    func testVeryDeepStackIsCutNotCrashed() {
        var writer = StuckStackWriter()
        writer.add([0], blamed: false, frame: { _ in .init(uuid: "A") }, children: { [$0 + 1] })
        XCTAssertEqual(writer.stacks.first?.frames.count, StuckStackWriter.mostLines)
    }

    func testFilesRoundTripAndKeepOnlyTheLatest() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("iamceo-stuck-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: directory) }
        let files = StuckFiles(directory: directory), at = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertEqual(files.ledger(), StuckLedger())
        XCTAssertFalse(FileManager.default.fileExists(atPath: files.recordsURL.path))
        let ledger = StuckLedger(note: StuckNote(at: at, place: StuckPlace(project: "p1", tab: "chat"), screen: "chat", moving: false, seconds: 21, cpuPercent: 100, closed: true), closedAt: at)
        files.save(ledger)
        XCTAssertEqual(files.ledger(), ledger)
        for second in 0..<12 {
            files.add(StuckRecord(kind: "stuck", at: at, app: "1", build: "2", system: "27", device: "", screen: "chat", seconds: second))
        }
        XCTAssertEqual(files.records().map(\.seconds), Array(2..<12))
        XCTAssertFalse(try String(contentsOf: files.recordsURL, encoding: .utf8).contains("p1"), "프로젝트는 공유하는 기록에 없다")
        XCTAssertEqual(try URL(fileURLWithPath: directory.path).resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup, true, "기기 백업으로도 나가지 않는다")
    }
}
