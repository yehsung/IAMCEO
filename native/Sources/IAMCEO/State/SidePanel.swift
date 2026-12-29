import CoreGraphics
import Foundation

/// 세 칸 화면의 오른쪽 칸. 단추 차례 그대로다.
enum SidePanel: String, CaseIterable, Identifiable, Sendable {
    case now, inbox, team, files, status

    var id: String { rawValue }
    var order: Int { Self.allCases.firstIndex(of: self) ?? 0 }
    /// 폭은 고정이다. 내용에 따라 최소 폭이 흔들리면 AppKit 의 제약 갱신이 되풀이되다 앱이 꺼진다.
    /// 모든 칸이 같다. 칸마다 다르면 단추를 누를 때마다 가운데 대화가 밀리고 줄이 다시 나뉜다.
    static let seat: CGFloat = 456
    var width: CGFloat { Self.seat }
    var title: String {
        switch self {
        case .now: String(localized: "지금")
        case .inbox: Destination.inbox.title
        case .team: Destination.team.title
        case .files: Destination.files.title
        case .status: String(localized: "상태")
        }
    }
    var icon: String {
        switch self {
        case .now: "checklist"
        case .status: "gauge.with.dots.needle.50percent"
        default: destination.icon
        }
    }
    /// 옛 화면 이름과 잇는다. 대화는 칸이 아니고, 상태는 옛 홈의 일부라 홈으로 답하지만 홈으로 가는 길은 지금 칸이다.
    var destination: Destination {
        switch self {
        case .now, .status: .home
        case .inbox: .inbox
        case .files: .files
        case .team: .team
        }
    }
    init?(_ destination: Destination) {
        guard let panel = Self.allCases.first(where: { $0.destination == destination }) else { return nil }
        self = panel
    }
}

/// '지금' 칸 안에서 연 한 겹.
enum NowRoute: Equatable, Sendable {
    case schedules(focus: String?)
    /// 끝난 요청.
    case finished
    /// 0.5.0: 요청 하나의 과정.
    case steps(requestID: String)
}

/// 오른쪽 칸이 대화 옆에 놓이는 꼴. 화면은 폭 숫자가 아니라 이 값만 본다.
struct DeskLayout: Equatable, Sendable {
    enum Mode: Equatable, Sendable { case closed, side, over }
    var mode: Mode
    /// 저절로 접음. 사람이 접은 것은 여기 넣지 않는다.
    var hidesSidebar: Bool
    /// 대화가 640 보다 넓은가(여백과 말풍선 폭의 두 계단).
    var roomy = true
    /// 위 막대가 좁다. 구분 단추에서 그림을 뺀다.
    var tight = false
    static let tightBar: CGFloat = 800
    /// 위 막대 왼쪽(아잉이와 지금 하는 일)의 폭. 대화 위의 빈 자리를 쓰되, 창을 끄는 동안 거듭 셈하지 않게 세 계단이다.
    var head: CGFloat = headSteps[0]
    static let headSteps: [CGFloat] = [280, 360, 460]

    /// 대화가 이보다 좁아지면 왼쪽 목록을 접는다.
    static let chatFloor: CGFloat = 512
    /// 이만큼 되면 되돌린다. 접는 문턱과 벌려 두어 경계에서 떨리지 않는다.
    static let chatReturn: CGFloat = 536
    static let roomyWidth: CGFloat = 640

    /// `keptByHand`: 저절로 접힌 목록을 사람이 다시 폈다. `wasHidden`: 같은 칸을 연 채 창만 끌 때의 앞 값.
    static func resolve(window: CGFloat, sidebar: CGFloat, panel: CGFloat?, hiddenByHand: Bool,
                        keptByHand: Bool, wasHidden: Bool) -> DeskLayout {
        func make(_ mode: Mode, hides: Bool) -> DeskLayout {
            let bar = window - (hides || hiddenByHand ? 0 : sidebar), chat = bar - (mode == .side ? panel ?? 0 : 0)
            // 구분 단추는 칸의 폭 안에 있다. 목록이 접히면 창 단추와 목록 단추가 이 막대로 온다.
            let room = bar - SidePanel.seat - 32 - (hides || hiddenByHand ? 120 : 0)
            return DeskLayout(mode: mode, hidesSidebar: hides, roomy: chat >= roomyWidth, tight: bar < tightBar,
                              head: headSteps.last { $0 <= room } ?? headSteps[0])
        }
        guard let panel else { return make(.closed, hides: false) }
        if hiddenByHand { return make(window - panel >= chatFloor ? .side : .over, hides: false) }
        let needed = wasHidden && !keptByHand ? chatReturn : chatFloor
        if window - sidebar - panel >= needed { return make(.side, hides: false) }
        if keptByHand { return make(.over, hides: false) }
        return make(window - panel >= chatFloor ? .side : .over, hides: true)
    }
}
