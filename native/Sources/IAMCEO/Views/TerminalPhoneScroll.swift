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
    mutating func begin() { remainder = 0 }
    mutating func reset() { self = Self() }

    /// 손을 뗀 뒤 미끄러지는 한 걸음: 이번에 움직일 거리와 다음 속도. 멈출 때는 nil.
    static func coast(velocity: CGFloat, seconds: CGFloat) -> (distance: CGFloat, velocity: CGFloat)? {
        guard abs(velocity) >= 80 else { return nil }
        // UIScrollView 의 기본 감속(1ms 마다 0.998).
        return (velocity * seconds, velocity * pow(0.998, seconds * 1000))
    }
    /// 맨 아래로 돌릴 때 보낼 휠 횟수. 뒤에 ctrl+End 를 함께 보내므로 다 세지 않아도 된다.
    var returnLines: Int { min(above + 20, 200) }
    /// Claude Code 의 '맨 아래로'(ctrl+End). 쓰던 글이 있어도 글은 그대로다(2.1.357 실측).
    static let jumpToBottom = Data("\u{1b}[1;5F".utf8)
}
