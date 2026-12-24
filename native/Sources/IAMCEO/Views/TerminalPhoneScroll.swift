import CoreGraphics
import Foundation

// iPhone 터미널 스크롤의 계산. UIKit 없이 값만 다뤄 Mac 시험에서도 그대로 확인한다(LiveTerminalSurface.swift 가 쓴다).

/// 새 출력을 따라갈 때 바깥 화면의 세로 자리.
/// 전에는 출력이 올 때마다 커서 칸으로 가로·세로를 함께 옮겨, 폰보다 넓은 화면이 CLI 가 다시 그릴 때마다 왔다 갔다 했다.
/// 가로는 건드리지 않고, 커서가 이미 보이면 움직이지 않는다. 위로 가야 할 때는 CLI 가 그리는 도중일 수 있어 잠시 뒤에도 그대로일 때만 옮긴다.
enum TerminalFollow {
    enum Step: Equatable { case stay, move(CGFloat), settle(CGFloat) }
    /// 커서 아래로 함께 보일 줄 수(입력칸 밑의 상태 줄).
    static let trailingRows: CGFloat = 3
    static let settleDelay: Duration = .milliseconds(300)

    static func target(viewport: CGFloat, content: CGFloat, caretBottom: CGFloat, row: CGFloat) -> CGFloat {
        min(max(0, content - viewport), max(0, caretBottom + trailingRows * row - viewport))
    }
    /// 보기만 할 때 따라갈 줄. 폰보다 긴 화면에서 글이 있는 마지막 줄이 아래에 보이게 한다: CLI 가 커서를 숨겨 맨 위에 두면 빈 곳만 보였다.
    static func anchor(caretBottom: CGFloat, textBottom: CGFloat, row: CGFloat) -> CGFloat {
        textBottom > 0 ? max(row, textBottom - trailingRows * row) : caretBottom
    }
    static func step(offset: CGFloat, viewport: CGFloat, content: CGFloat, caretBottom: CGFloat, row: CGFloat) -> Step {
        let target = target(viewport: viewport, content: content, caretBottom: caretBottom, row: row)
        if offset > max(0, content - viewport) + 1 { return .move(target) }
        if target > offset + 1 { return .move(target) }
        if caretBottom - row < offset - 1 { return .settle(target) }
        return .stay
    }
    /// 따라가기가 데려갈 자리까지 내려와 있으면 맨 아래로 본다.
    static func isAtEnd(offset: CGFloat, viewport: CGFloat, content: CGFloat, caretBottom: CGFloat, row: CGFloat) -> Bool {
        offset >= target(viewport: viewport, content: content, caretBottom: caretBottom, row: row) - 1
    }
}

/// 글자 칸 수를 정하는 화면 크기. 키보드가 오르내리거나 안내 줄이 나타나도 그대로 둔다.
/// 칸 수가 바뀔 때마다 실제 터미널 크기가 바뀌어 CLI 가 화면 전체를 다시 그리기 때문이다. 가려진 줄은 바깥 화면을 끌어 본다.
struct TerminalHeldViewport {
    private(set) var size: CGSize = .zero
    /// 이만큼까지의 높이 차이는 안내 줄이 바뀐 것으로 보고 무시한다.
    static let slackRows: CGFloat = 4
    mutating func settle(_ viewport: CGSize, row: CGFloat, keyboardUp: Bool) -> CGSize {
        let slack = Self.slackRows * row
        if abs(viewport.width - size.width) > 1 || viewport.height > size.height + slack
            || (!keyboardUp && viewport.height < size.height - slack) { size = viewport }
        return size
    }
}

/// 한 손가락 끌기 하나를 보이는 자리(가로·세로)와 지난 내용의 줄로 나눈다.
/// 위를 볼 때는 화면의 위 끝까지 옮긴 뒤 남은 만큼이 지난 내용이고, 내려올 때는 지난 내용을 먼저 다 내린 뒤 화면을 옮긴다.
/// 전에는 바깥 화면·터미널 안쪽·휠이 손가락을 따로 가져가, 비스듬히 끌면 가로가 빠지고 위 끝에서는 손을 떼고 다시 끌어야 했다.
struct TerminalPan {
    enum Lock: Equatable { case none, vertical, horizontal }
    /// 보이는 자리의 왼쪽 위.
    var offset: CGPoint = .zero
    /// 지난 내용으로 올라간 줄과, 다음 줄까지 모자란 거리(0 이상, 한 줄 미만).
    private(set) var above = 0
    private(set) var remainder: CGFloat = 0
    private(set) var lock = Lock.none
    private var stray: CGFloat = 0
    /// 한쪽으로 끌 때 다른 쪽의 손떨림을 이만큼까지 무시한다.
    static let slack: CGFloat = 24

    mutating func begin(toward d: CGVector) {
        stray = 0
        lock = abs(d.dx) < 0.35 * abs(d.dy) ? .vertical : abs(d.dy) < 0.35 * abs(d.dx) ? .horizontal : .none
    }
    /// 손을 뗀 뒤의 속도에서 무시하던 쪽을 뺀다.
    func locked(_ v: CGVector) -> CGVector {
        CGVector(dx: lock == .vertical ? 0 : v.dx, dy: lock == .horizontal ? 0 : v.dy)
    }
    mutating func setPast(_ lines: Int) { above = max(0, lines); remainder = 0 }
    /// 터미널이 지금 보이는 자리(맨 아래에서 올라간 거리)에 맞춘다. 새 출력이 지난 줄을 늘려도 보던 자리에서 이어 끈다.
    mutating func setPast(depth: CGFloat, row: CGFloat) {
        guard row > 0 else { return }
        let lines = max(0, depth) / row
        above = Int((lines + 0.01).rounded(.down))
        let rest = (lines - CGFloat(above)) * row
        remainder = rest < 0.01 * row ? 0 : rest
    }
    /// 고른 글자의 끝(칸)을 손가락으로 잡았는가. 손끝이 칸보다 커서 화면에서 28pt 까지 잡은 것으로 본다.
    static func grabs(_ point: CGPoint, cell: CGSize, zoom: CGFloat, ends: [(col: Int, row: Int)]) -> Bool {
        let reach = 28 / max(zoom, 0.1)
        return ends.contains {
            abs(point.x - CGFloat($0.col) * cell.width) <= reach && abs(point.y - (CGFloat($0.row) + 0.5) * cell.height) <= reach
        }
    }
    /// 끄는 동안 지난 줄이 늘었다(+)거나 지워졌다(−). 보던 줄과 줄 사이 거리를 그대로 두어, 새 출력이 이어져도 끈 만큼만 움직인다.
    mutating func grow(_ lines: Int, past: Int) {
        above = min(max(0, above + lines), max(0, past))
        if above >= past { remainder = 0 }
    }
    /// d: 손가락이 움직인 만큼(오른쪽·아래가 +). past: 볼 수 있는 지난 줄 수(CLI 만 아는 경우는 nil). 돌려주는 값은 지난 내용 쪽(+)으로 넘길 줄 수.
    mutating func move(_ d: CGVector, limit: CGPoint, row: CGFloat, past: Int?) -> Int {
        guard row > 0, d.dx.isFinite, d.dy.isFinite else { return 0 }
        var dx = d.dx, dy = d.dy
        switch lock {
        case .vertical: stray += dx; if abs(stray) > Self.slack { lock = .none } else { dx = 0 }
        case .horizontal: stray += dy; if abs(stray) > Self.slack { lock = .none } else { dy = 0 }
        case .none: break
        }
        offset.x = min(max(0, offset.x - dx), max(0, limit.x))
        let before = above
        if dy > 0 {
            let screen = min(max(0, offset.y), dy)
            offset.y -= screen; remainder += dy - screen
        } else if dy < 0 {
            let back = min(CGFloat(above) * row + remainder, -dy)
            remainder -= back
            offset.y = min(max(0, limit.y), offset.y - dy - back)
        }
        while remainder >= row, past.map({ above < $0 }) ?? true { above += 1; remainder -= row }
        while remainder < 0, above > 0 { above -= 1; remainder += row }
        if let past, above >= past { above = past; remainder = 0 }
        return above - before
    }
}

/// 휠을 보낸 CLI 가 끝에서 멈췄는지. 보낸 뒤에도 화면이 그대로면 끝이다. 모르면 올린 줄을 실제보다 많이 세어, 내려올 때 그만큼 헛끈다.
struct TerminalWheelEdge {
    private var text: String?
    private var reached = 0
    private var moved = false
    /// 끝이라고 보고 버린 줄 수. 화면이 늦게라도 움직이면 되살린다.
    private var dropped: Int?
    var awaitsLatePaint: Bool { dropped != nil }
    static let wait: Duration = .milliseconds(700)
    /// 읽기 연결로 보낸 휠은 서버와 CLI 를 거쳐 보기 연결의 화면으로 돌아온다.
    static let readingWait: Duration = .milliseconds(1800)
    /// 버린 뒤 늦은 화면을 기다리는 시간.
    static let lateWait: Duration = .seconds(2)
    /// 휠을 보내기 직전의 화면(맨 아래에서 처음 올릴 때만 새로 기억한다).
    mutating func sending(over current: @autoclosure () -> String, above: Int) {
        if text == nil || above == 0 { text = current(); reached = 0 }
        moved = false; dropped = nil
    }
    /// 버린 줄을 되살려야 하면 그 줄 수를 돌려준다.
    @discardableResult mutating func painted(_ current: String, above: Int) -> Int? {
        guard text != nil, current != text else { return nil }
        let late = dropped
        text = current; reached = late ?? above; moved = true; dropped = nil
        return late
    }
    /// 잠시 지난 뒤에 볼 올린 줄 수.
    mutating func settle(above: Int, up: Bool) -> Int {
        let kept = moved ? above : up ? min(above, reached) : 0
        dropped = up && kept < above ? above : nil
        return kept
    }
    mutating func forgetLatePaint() { dropped = nil }
    mutating func reset() { self = Self() }
}

/// 화면을 스스로 넘기는 CLI(전체 화면 Claude Code)에서 손가락 끌기를 마우스 휠로 바꾼다.
/// SwiftTerm 의 iPhone 뷰는 끌기를 마우스 누른 채 움직이기로 보내, 그런 CLI 에서는 아무것도 넘어가지 않았다(2.1.357 실측).
struct TerminalWheelDrag {
    /// CLI 화면을 맨 아래에서 올려 본 줄 수. CLI 가 맨 위에서 멈춘 것은 알 수 없어 실제보다 클 수 있다.
    private(set) var above = 0
    private var remainder: CGFloat = 0

    /// 손가락이 움직인 거리(아래로 +)를 넘길 줄 수로 바꾼다. + 는 지난 내용 쪽.
    mutating func lines(moved distance: CGFloat, row: CGFloat) -> Int {
        guard row > 0, distance.isFinite else { return 0 }
        remainder += distance
        let lines = Int((remainder / row).rounded(.towardZero))
        remainder -= CGFloat(lines) * row
        above = max(0, above + lines)
        return lines
    }
    mutating func setAbove(_ lines: Int) { above = max(0, lines); remainder = 0 }
    mutating func begin() { remainder = 0 }
    mutating func reset() { self = Self() }

    /// 손을 뗀 뒤 미끄러지는 한 걸음: 이번에 움직일 거리와 다음 속도. 멈출 때는 nil.
    static func coast(velocity: CGFloat, seconds: CGFloat) -> (distance: CGFloat, velocity: CGFloat)? {
        guard abs(velocity) >= 80 else { return nil }
        // UIScrollView 의 기본 감속(1ms 마다 0.998).
        return (velocity * seconds, velocity * pow(0.998, seconds * 1000))
    }
    /// 맨 아래로 돌릴 때 보낼 휠 횟수. 뒤에 ctrl+End 를 함께 보내지만, 그 키를 모르는 CLI 는 휠로만 내려간다.
    var returnLines: Int { Self.returnLines(above: above) }
    static func returnLines(above: Int) -> Int { min(above + 20, 2_000) }
    /// CLI 가 알아듣는 휠(SGR 64 위·65 아래). column·row 는 0부터.
    static func wheel(_ lines: Int, column: Int, row: Int) -> Data {
        Data(String(repeating: "\u{1b}[<\(lines > 0 ? 64 : 65);\(column + 1);\(row + 1)M", count: abs(lines)).utf8)
    }
    /// Claude Code 의 '맨 아래로'(ctrl+End). 쓰던 글이 있어도 글은 그대로다(2.1.357 실측).
    static let jumpToBottom = Data("\u{1b}[1;5F".utf8)
}
