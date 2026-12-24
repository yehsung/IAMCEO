import XCTest
import SwiftUI
import SwiftTerm
@testable import IAMCEO

/// iPhone 터미널의 끌기·따라가기·크기 계산. 계산은 UIKit 없이 값만 다뤄 Mac 에서도 확인한다.
@MainActor final class TerminalPhoneScrollTests: XCTestCase {
    private let row: CGFloat = 14, viewport: CGFloat = 500
    private var content: CGFloat { 50 * row }

    private func step(_ offset: CGFloat, caretRow: Int, viewport: CGFloat? = nil) -> TerminalFollow.Step {
        TerminalFollow.step(offset: offset, viewport: viewport ?? self.viewport, content: content, caretBottom: CGFloat(caretRow + 1) * row, row: row)
    }

    func testFollowingStaysStillWhileTheCaretMovesInsideTheVisibleRows() {
        // 첫 그림: 커서가 화면 아래에 있으면 한 번 내려간다.
        guard case .move(let first) = step(0, caretRow: 46) else { return XCTFail("커서가 가려져 있으면 옮긴다") }
        XCTAssertEqual(first, content - viewport)
        // CLI 는 한 번 그릴 때 커서를 위아래로 옮긴다. 보이는 줄 안이면 그때마다 움직이지 않는다.
        for caret in [46, 30, 45, 20, 47, 38, 46] { XCTAssertEqual(step(first, caretRow: caret), .stay, "caret row \(caret)") }
        // 가려진 위쪽으로 갔을 때는 바로 튀지 않고 잠시 뒤 확인한다.
        guard case .settle = step(first, caretRow: 3) else { return XCTFail("위로는 바로 옮기지 않는다") }
    }

    func testFollowingKeepsTheInputRowsVisibleWhenTheKeyboardCoversTheScreen() {
        guard case .move(let y) = step(content - viewport, caretRow: 46, viewport: 220) else { return XCTFail() }
        XCTAssertEqual(y, content - 220, "입력칸과 그 아래 상태 줄이 키보드 위에 보인다")
        XCTAssertTrue(TerminalFollow.isAtEnd(offset: y, viewport: 220, content: content, caretBottom: 47 * row, row: row))
        XCTAssertFalse(TerminalFollow.isAtEnd(offset: y - 3 * row, viewport: 220, content: content, caretBottom: 47 * row, row: row))
        // 키보드가 내려가 화면이 커지면 남는 만큼 돌아온다.
        XCTAssertEqual(step(y, caretRow: 46), .move(content - viewport))
        // 새 세션처럼 글이 위쪽에만 있으면 빈 아래로 내려가지 않는다.
        XCTAssertEqual(step(0, caretRow: 4), .stay)
    }

    func testGridSizeIgnoresTheKeyboardAndSmallBarChanges() {
        var held = TerminalHeldViewport(), sizes: [CGSize] = []
        func settle(_ height: CGFloat, width: CGFloat = 358, keyboardUp: Bool = false) {
            let size = held.settle(CGSize(width: width, height: height), row: row, keyboardUp: keyboardUp)
            if sizes.last != size { sizes.append(size) }
        }
        settle(560)
        // 입력 시작: 아래 안내가 바뀌고 키보드가 올라온다. 내리고 다시 올린다.
        settle(548); settle(230, keyboardUp: true); settle(212, keyboardUp: true); settle(230, keyboardUp: true)
        settle(548); settle(560); settle(230, keyboardUp: true); settle(575)
        XCTAssertEqual(sizes, [CGSize(width: 358, height: 560)], "키보드와 안내 줄로는 터미널 크기가 바뀌지 않는다")
        settle(330, width: 780)
        XCTAssertEqual(sizes.count, 2, "기기를 돌리면 한 번 바뀐다")
        settle(700, width: 780); settle(400, width: 780)
        XCTAssertEqual(sizes.count, 4, "키보드가 없는데 크게 달라지면 따른다")
    }

    func testDraggingTurnsIntoOneWheelLinePerRowAndRemembersHowFarUp() {
        var drag = TerminalWheelDrag()
        drag.begin()
        XCTAssertEqual(drag.lines(moved: 10, row: row), 0)
        XCTAssertEqual(drag.lines(moved: 10, row: row), 1)
        XCTAssertEqual(drag.lines(moved: 36, row: row), 3)
        XCTAssertEqual(drag.above, 4)
        XCTAssertEqual(drag.lines(moved: -3 * row, row: row), -3)
        XCTAssertEqual(drag.above, 1)
        _ = drag.lines(moved: -10 * row, row: row)
        XCTAssertEqual(drag.above, 0, "맨 아래 밑으로는 세지 않는다")
        XCTAssertEqual(drag.lines(moved: 5, row: 0), 0)
        _ = drag.lines(moved: 5_000 * row, row: row)
        XCTAssertEqual(drag.returnLines, 2_000)
    }

    private func drag(_ pan: inout TerminalPan, _ dx: CGFloat, _ dy: CGFloat, times: Int = 1, limit: CGPoint, past: Int? = nil) -> Int {
        (0..<times).reduce(0) { sum, _ in sum + pan.move(CGVector(dx: dx, dy: dy), limit: limit, row: row, past: past) }
    }

    /// 화면의 위 끝을 지나면 손을 떼지 않고 지난 내용으로 이어지고, 같은 만큼 되돌리면 제자리다.
    func testOneDragMovesTheScreenThenEarlierOutputAndComesBack() {
        let limit = CGPoint(x: 1_070, y: 1_150)
        var pan = TerminalPan(); pan.offset = CGPoint(x: 300, y: 1_150); pan.begin(toward: CGVector(dx: 0, dy: 10))
        XCTAssertEqual(drag(&pan, 0, 10, times: 115, limit: limit), 0, "화면 안에서는 지난 내용을 넘기지 않는다")
        XCTAssertEqual(pan.offset, CGPoint(x: 300, y: 0))
        XCTAssertEqual(drag(&pan, 0, 10, times: 85, limit: limit), 60)
        XCTAssertEqual(drag(&pan, 0, -10, times: 200, limit: limit), -60)
        XCTAssertEqual(pan.offset.y, 1_150, accuracy: 0.01); XCTAssertEqual(pan.above, 0)
    }

    func testDiagonalDragMovesBothWaysButAShakyVerticalDragDoesNotSlideSideways() {
        let limit = CGPoint(x: 1_070, y: 1_150)
        var pan = TerminalPan(); pan.offset = CGPoint(x: 300, y: 1_150); pan.begin(toward: CGVector(dx: 5, dy: 5))
        _ = drag(&pan, 5, 5, times: 20, limit: limit)
        XCTAssertEqual(pan.offset, CGPoint(x: 200, y: 1_050))
        pan.begin(toward: CGVector(dx: 1, dy: 10))
        for i in 0..<40 { _ = drag(&pan, i.isMultiple(of: 2) ? 2 : -2, 10, limit: limit) }
        XCTAssertEqual(pan.offset.x, 200)
        _ = drag(&pan, 10, 0, times: 5, limit: limit)
        XCTAssertLessThan(pan.offset.x, 200, "마음먹고 옆으로 끌면 따라간다")
    }

    func testDraggingStopsAtTheOldestLineWithoutStoringUpDistance() {
        var pan = TerminalPan(); pan.begin(toward: CGVector(dx: 0, dy: 1))
        XCTAssertEqual(drag(&pan, 0, 10, times: 1_000, limit: .zero, past: 300), 300)
        XCTAssertEqual(drag(&pan, 0, -row, limit: .zero, past: 300), -1, "한 줄 내리면 바로 움직인다")
        pan.setPast(0)
        XCTAssertEqual(drag(&pan, 0, 500, limit: .zero, past: 0), 0); XCTAssertEqual(pan.remainder, 0)
    }

    /// CLI 는 맨 위에 닿았다고 알려 주지 않는다. 화면이 그대로인 것으로 알아챈다.
    func testWheelEdgeForgetsLinesTheCLIDidNotScroll() {
        var edge = TerminalWheelEdge()
        edge.sending(over: "bottom", above: 0)
        XCTAssertEqual(edge.settle(above: 5, up: true), 0, "올라간 적이 없다")
        edge.sending(over: "bottom", above: 0)
        edge.painted("top", above: 5)
        XCTAssertEqual(edge.settle(above: 5, up: true), 5)
        edge.sending(over: "top", above: 5)
        XCTAssertEqual(edge.settle(above: 40, up: true), 5)
        XCTAssertEqual(edge.settle(above: 40, up: false), 0)
        XCTAssertFalse(edge.awaitsLatePaint)
    }

    /// 재현: 연결이 느려 화면이 판정보다 늦게 움직이면, 올려 본 줄을 0 으로 알고 1.5초 뒤 맨 아래로 돌아갔다.
    func testAScreenThatMovesAfterTheCheckBringsTheLinesBack() {
        var edge = TerminalWheelEdge()
        edge.sending(over: "bottom", above: 0)
        XCTAssertEqual(edge.settle(above: 30, up: true), 0)
        XCTAssertTrue(edge.awaitsLatePaint)
        XCTAssertNil(edge.painted("bottom", above: 0), "그대로인 화면은 움직인 것이 아니다")
        XCTAssertEqual(edge.painted("earlier", above: 0), 30)
        XCTAssertNil(edge.painted("other", above: 30), "한 번만 되살린다")
        XCTAssertEqual(edge.settle(above: 30, up: true), 30)
        edge.sending(over: "bottom", above: 0); _ = edge.settle(above: 30, up: true); edge.forgetLatePaint()
        XCTAssertNil(edge.painted("new output", above: 0), "한참 뒤의 새 출력은 휠 때문이 아니다")
    }

    /// 재현: 새 줄이 이어지면 최신 쪽으로 끌어도 제자리였고, 지난 쪽으로는 한 줄씩 튀었다.
    func testNewLinesWhileDraggingDoNotChangeHowFarTheTextMoves() {
        for step in [CGFloat(-0.7), -1.5, 0.7, 1.5] { // 1초에 60번, 2초 동안. 새 줄은 1초에 10개.
            var pan = TerminalPan(), total = 300
            pan.setPast(depth: 100 * row, row: row); pan.begin(toward: CGVector(dx: 0, dy: step))
            // 붙들고 보는 글의 자리(맨 처음 줄부터 센 줄).
            func place() -> CGFloat { CGFloat(total - pan.above) * row - pan.remainder }
            let start = place()
            for tick in 0..<120 {
                if tick.isMultiple(of: 6) { total += 1; pan.grow(1, past: total) }
                _ = pan.move(CGVector(dx: 0, dy: step), limit: .zero, row: row, past: total)
            }
            XCTAssertEqual(start - place(), 120 * step, accuracy: 0.01)
        }
        var pan = TerminalPan(); pan.setPast(depth: 3.5 * row, row: row)
        pan.grow(-10, past: 0)
        XCTAssertEqual(pan.above, 0); XCTAssertEqual(pan.remainder, 0, "지난 줄이 지워지면 맨 아래다")
    }

    /// 고른 글자의 끝을 잡은 끌기만 고른 곳을 넓힌다. 나머지는 화면을 옮긴다.
    func testOnlyADragFromTheEndOfASelectionExtendsIt() {
        let cell = CGSize(width: 7, height: 14), ends = [(col: 10, row: 20), (col: 16, row: 20)]
        XCTAssertTrue(TerminalPan.grabs(CGPoint(x: 120, y: 290), cell: cell, zoom: 1, ends: ends))
        XCTAssertFalse(TerminalPan.grabs(CGPoint(x: 220, y: 290), cell: cell, zoom: 1, ends: ends))
        XCTAssertFalse(TerminalPan.grabs(CGPoint(x: 90, y: 340), cell: cell, zoom: 1, ends: ends))
        XCTAssertFalse(TerminalPan.grabs(CGPoint(x: 135, y: 290), cell: cell, zoom: 3, ends: ends), "확대하면 손끝이 덮는 칸이 준다")
    }

    func testRestoringHistoryWaitsForAPauseButNotForever() {
        let start = ContinuousClock.now
        var resume = TerminalHistoryResume(above: 12, now: start)
        XCTAssertFalse(resume.complete(now: start + .milliseconds(100)))
        resume.received(now: start + .milliseconds(100))
        XCTAssertFalse(resume.complete(now: start + .milliseconds(200)))
        XCTAssertTrue(resume.complete(now: start + .milliseconds(250)))
        resume.received(now: start + .milliseconds(990))
        XCTAssertTrue(resume.complete(now: start + .seconds(1)), "출력이 끊이지 않는 CLI 도 1초면 돌아간다")
    }

    /// 재현: 폰보다 긴 터미널에서 CLI 가 커서를 숨겨 맨 위에 두면, 글은 아래에만 있는데 빈 곳이 보였다.
    func testObservingStartsAtTheLastLineWithText() {
        let caret = TerminalFollow.anchor(caretBottom: row, textBottom: 50 * row, row: row)
        XCTAssertEqual(TerminalFollow.target(viewport: viewport, content: content, caretBottom: caret, row: row), content - viewport)
        XCTAssertEqual(TerminalFollow.anchor(caretBottom: row, textBottom: 0, row: row), row, "빈 화면이면 커서를 따른다")
    }

    func testCoastingSlowsDownAndEnds() {
        var velocity: CGFloat = 2_000, distance: CGFloat = 0, steps = 0
        while let step = TerminalWheelDrag.coast(velocity: velocity, seconds: 0.016) {
            XCTAssertLessThan(step.velocity, velocity)
            velocity = step.velocity; distance += step.distance; steps += 1
            if steps > 500 { return XCTFail("멈추지 않는다") }
        }
        XCTAssertEqual(distance, 980, accuracy: 60)
        XCTAssertNil(TerminalWheelDrag.coast(velocity: 20, seconds: 0.016))
    }

    /// 재현: 전체 화면 CLI 는 지난 줄을 남기지 않는다. 주 화면 CLI 는 붙을 때 받은 줄이 쌓여 넘길 수 있다.
    func testAlternateScreenKeepsNoHistoryButTheMainScreenDoes() {
        final class Sink: TerminalDelegate { var sent: [UInt8] = []; func send(source: SwiftTerm.Terminal, data: ArraySlice<UInt8>) { sent += data } }
        let sink = Sink()
        let lines = (1...200).map { "line \($0)\r\n" }.joined()
        let main = SwiftTerm.Terminal(delegate: sink, options: TerminalOptions(cols: 52, rows: 36, scrollback: 5000))
        main.feed(text: "\u{1b}[?1049l" + lines)
        XCTAssertGreaterThan(main.getTopVisibleRow(), 150)
        XCTAssertFalse(main.isCurrentBufferAlternate)

        let full = SwiftTerm.Terminal(delegate: sink, options: TerminalOptions(cols: 52, rows: 36, scrollback: 5000))
        full.feed(text: "\u{1b}[?1049h\u{1b}[?1000h\u{1b}[?1002h\u{1b}[?1003h\u{1b}[?1006h" + lines)
        XCTAssertTrue(full.isCurrentBufferAlternate)
        XCTAssertEqual(full.getTopVisibleRow(), 0, "끌어 올려도 볼 줄이 없다")
        XCTAssertNotEqual(full.mouseMode, .off)
        // 그런 CLI 가 알아듣는 휠 한 칸(위 64, 아래 65).
        for button in [4, 5] {
            full.sendEvent(buttonFlags: full.encodeButton(button: button, release: false, shift: false, meta: false, control: false), x: 9, y: 4)
        }
        XCTAssertEqual(String(decoding: sink.sent, as: UTF8.self), "\u{1b}[<64;10;5M\u{1b}[<65;10;5M")
    }

    func testEndingInputPutsAScrolledCLIBackAtTheBottomOnce() async {
        var sent: [Data] = []
        let client = TerminalStreamClient(messageSender: { if case .data(let bytes) = $0 { sent.append(bytes) } })
        defer { client.dispose() }
        client.accept(.ready(mode: .control, cols: 52, rows: 36, expiresAt: nil))
        await client.returnCLIToBottom()
        XCTAssertTrue(sent.isEmpty, "올려 보지 않았으면 아무 키도 보내지 않는다")
        client.cliScrolledUp = true
        await client.returnCLIToBottom(limit: .seconds(5))
        await client.returnCLIToBottom()
        XCTAssertEqual(sent, [Data("\u{1b}[1;5F".utf8)])
        client.accept(.closed(reason: "lease_ended", message: nil)); client.cliScrolledUp = true
        await client.returnCLIToBottom()
        XCTAssertEqual(sent.count, 1); XCTAssertFalse(client.cliScrolledUp)
    }

    func testEndingInputDoesNotWaitForAStalledConnection() async {
        let (stalled, release) = AsyncStream.makeStream(of: Void.self)
        let client = TerminalStreamClient(messageSender: { _ in for await _ in stalled {} })
        defer { release.finish(); client.dispose() }
        client.accept(.ready(mode: .control, cols: 52, rows: 36, expiresAt: nil))
        client.cliScrolledUp = true
        let start = ContinuousClock.now
        // 고치기 전에는 여기서 돌아오지 않았다. 시험까지 멈추지 않게 3초 뒤에는 보내기를 풀어 준다.
        let rescue = Task { try? await Task.sleep(for: .seconds(3)); release.finish() }
        await client.returnCLIToBottom(limit: .milliseconds(200))
        rescue.cancel()
        XCTAssertLessThan(ContinuousClock.now - start, .seconds(2), "보내기가 멈춰 있어도 제한 시간에 돌아온다")
    }
}
