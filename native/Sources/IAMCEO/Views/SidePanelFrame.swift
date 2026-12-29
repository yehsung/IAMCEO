import Observation
import SwiftUI

// 세 칸 화면(Mac)의 오른쪽 칸: 움직임, 틀, 칸 안에서 쓰는 부품, 위쪽 구분 단추.

/// 오른쪽 칸들의 자리. 0 제자리, 1 오른쪽 밖, -1 왼쪽 밖. 끊고 되돌려도 지금 자리에서 이어진다.
@MainActor @Observable final class PanelTrack {
    /// 틀의 폭. 자료를 열어 가장 넓어졌을 때까지 담는다. 틀은 늘 이 폭이고 보이는 만큼(edge)만 드러나, 넓어지고 좁아지는 동안 배치를 다시 하지 않는다.
    static let travel: CGFloat = DeskLayout.wideMax

    private(set) var shown: SidePanel
    private(set) var place: [SidePanel: CGFloat]
    /// 지금 그려야 하는 칸(고른 칸과 아직 나가는 중인 칸).
    private(set) var moving: Set<SidePanel> = []
    private(set) var isOpen: Bool
    /// 0 닫힘, 1 열림.
    private(set) var openness: CGFloat
    /// 보이는 바탕의 폭. 칸의 폭은 한 번에 바뀌고 이 값만 움직인다.
    private(set) var edge: CGFloat
    /// 가고 있는 폭. 목록이면 늘 같고, 자료 하나를 열면 넓다.
    private(set) var goal: CGFloat
    /// 칸 하나가 오가는 거리. 넓은 칸과 바뀔 때도 두 칸이 겹치지 않게 넓은 쪽을 쓴다.
    private(set) var stride: CGFloat
    /// 여닫는 중.
    private(set) var sliding = false
    /// 넓어지거나 좁아지는 중.
    private(set) var stretching = false
    /// 모든 움직임이 끝났다.
    @ObservationIgnored var ended: () -> Void = {}
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var openTurn = 0
    @ObservationIgnored private var stretchTurn = 0

    init(_ panel: SidePanel = .aing, open: Bool = true) {
        shown = panel; place = [panel: 0]; isOpen = open; openness = open ? 1 : 0
        edge = panel.width; goal = panel.width; stride = panel.width
    }

    var busy: Bool { sliding || stretching || !moving.isEmpty }

    /// 움직임 없이 놓는다.
    func jump(to panel: SidePanel, open: Bool, width: CGFloat = SidePanel.seat) {
        turn &+= 1; openTurn &+= 1
        settle(on: panel, width: width)
        isOpen = open; openness = open ? 1 : 0; sliding = false
        ended()
    }

    func follow(_ next: SidePanel, open: Bool, width: CGFloat = SidePanel.seat, reduce: Bool) {
        // 닫혀 있던 칸이 다른 내용으로 열리면 내용은 이미 바뀐 채 들어온다. 동작 줄이기도 바로 바꾼다.
        let still = reduce || (!isOpen && !sliding)
        if next != shown {
            if still { turn &+= 1; settle(on: next, width: width) } else { go(to: next, width: width) }
        } else if width != goal {
            if still { fit(width) } else { stretch(to: width) }
        }
        if open != isOpen { slide(open: open, reduce: reduce) } else if !busy { ended() }
    }

    /// 창 크기가 바뀌어 폭이 달라졌다. 움직이지 않고 바로 맞춘다. 이미 그 폭으로 가는 중이면 두고, 닫힌 칸은 열 때 맞춘다.
    func fit(_ width: CGFloat) {
        guard width != goal, isOpen || !sliding else { return }
        stretchTurn &+= 1
        goal = width; edge = width; stride = width; stretching = false
    }

    private func settle(on panel: SidePanel, width: CGFloat) {
        stretchTurn &+= 1
        shown = panel; place = [panel: 0]; moving = []; stretching = false
        edge = width; goal = width; stride = width
    }

    /// 같은 칸에서 목록과 자료 하나를 오간다. 대화의 폭은 이미 바뀌었고 칸의 바탕만 따라 움직인다.
    private func stretch(to width: CGFloat) {
        stretchTurn &+= 1
        let mine = stretchTurn
        goal = width; stretching = true
        CEMotion.afterDrawing { [weak self] in
            guard let self, mine == self.stretchTurn else { return }
            Self.markMove()
            withAnimation(CEMotion.panel) { self.edge = width } completion: { self.stretched(mine) }
            self.watch { self.stretched(mine) }
        }
    }

    private func stretched(_ mine: Int) {
        guard mine == stretchTurn, stretching else { return }
        stretching = false
        if !busy { ended() }
    }

    private func go(to next: SidePanel, width: CGFloat) {
        let old = shown
        stride = busy ? max(stride, goal, width) : max(goal, width)
        stretchTurn &+= 1; stretching = false
        goal = width
        // 나가던 칸으로 되돌아가면 지금 자리에서 그대로 돌아온다.
        let returning = moving.contains(next)
        let side: CGFloat = returning ? (place[next] ?? 1) : next.order > old.order ? 1 : -1
        turn &+= 1
        let mine = turn
        shown = next
        moving.formUnion([old, next])
        if !returning {
            place[next] = side
            // 들어올 쪽으로 이미 나가던 칸은 바로 치운다. 두 칸의 글이 같은 자리를 지나며 겹치지 않게.
            for panel in moving where panel != next && panel != old && place[panel] == side { moving.remove(panel) }
            if old != next, place[old] == side { moving.remove(old) }
        }
        CEMotion.afterDrawing { [weak self] in
            guard let self, mine == self.turn else { return }
            Self.markMove()
            withAnimation(CEMotion.panel) {
                self.edge = width
                self.place[next] = 0
                // 제자리에 있거나 제자리로 오던 칸만 반대쪽으로 내보낸다. 이미 나가던 칸은 가던 대로 둔다.
                for panel in self.moving where panel != next && (self.place[panel] ?? 0) == 0 { self.place[panel] = side > 0 ? -1 : 1 }
            } completion: { self.arrived(mine) }
            self.watch { self.arrived(mine) }
        }
    }

    private func arrived(_ mine: Int) {
        guard mine == turn, !moving.isEmpty else { return }
        moving = []
        if !busy { ended() }
    }

    private func slide(open: Bool, reduce: Bool) {
        openTurn &+= 1
        let mine = openTurn
        isOpen = open; sliding = true
        CEMotion.afterDrawing { [weak self] in
            guard let self, mine == self.openTurn else { return }
            Self.markMove()
            withAnimation(CEMotion.use(CEMotion.panel, reduce: reduce)) { self.openness = open ? 1 : 0 } completion: { self.stopped(mine) }
            self.watch { self.stopped(mine) }
        }
    }

    private func stopped(_ mine: Int) {
        guard mine == openTurn, sliding else { return }
        sliding = false
        if !busy { ended() }
    }

    /// 움직임이 시작된 때를 재는 장치에 알린다(견본에서만).
    private static func markMove() {
        #if DEBUG && os(macOS)
        MotionMeter.shared.moved()
        #endif
    }

    /// 창이 가려져 움직임이 끝났다는 말이 오지 않아도 마친다.
    private func watch(_ finish: @escaping @MainActor @Sendable () -> Void) {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(700))
            finish()
        }
    }
}

// MARK: - 칸 안의 부품

/// 카드로 나눈 칸(Mac 깔끔)의 여백. 다른 테마는 선으로 나눈 지금 모양이라 칸 가장자리 여백(18) 하나뿐이다.
enum PanelCardMetrics {
    /// 칸 가장자리에서 카드까지.
    static func edge(_ panel: SidePanel?) -> CGFloat { !CE.macClean ? 18 : 12 }
    /// 카드 가장자리에서 글까지.
    static func inset(_ panel: SidePanel?) -> CGFloat { !CE.macClean ? 0 : 16 }
    static func bottom(_ panel: SidePanel?) -> CGFloat { 8 }
    /// 묶음과 묶음 사이. 묶음이 스스로 위에 갖는다(빈 묶음의 자리가 벌어지지 않게).
    static let gap: CGFloat = 10
    /// 카드 속 줄의 앞자리(점·그림)와 거기서 글까지.
    static let lead: CGFloat = 16
    static let leadGap: CGFloat = 8
}

private struct PanelEdgePadding: ViewModifier {
    @Environment(\.sidePanel) private var panel
    func body(content: Content) -> some View { content.padding(.horizontal, PanelCardMetrics.edge(panel)) }
}

private struct PanelInsetPadding: ViewModifier {
    @Environment(\.sidePanel) private var panel
    func body(content: Content) -> some View { content.padding(.horizontal, PanelCardMetrics.inset(panel)) }
}

/// 칸의 카드 한 장(Mac 깔끔). 단색 면 하나뿐이라 스크롤할 때 더 칠하는 것이 없다. 수백 줄이 될 수 있는 목록은 이것으로 감싸지 않는다.
private struct PanelCard: ViewModifier {
    @Environment(\.sidePanel) private var panel
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, PanelCardMetrics.inset(panel)).padding(.bottom, PanelCardMetrics.bottom(panel))
            .frame(maxWidth: .infinity, alignment: .leading)
            .background { MacCardFill(shape: RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)) }
            .environment(\.ceInsideGlass, true)
    }
}

extension View {
    /// 칸의 목록을 감싸는 좌우 여백.
    func panelEdge() -> some View { modifier(PanelEdgePadding()) }
    /// 카드 밖(바탕 위)의 글을 카드 속 글과 같은 줄에서 시작하게 한다. 다른 테마에서는 0.
    func panelInset() -> some View { modifier(PanelInsetPadding()) }
    /// Mac 깔끔에서만 카드로 감싼다. 다른 테마에서는 아무것도 바꾸지 않는다.
    @ViewBuilder func panelCard() -> some View { if CE.macClean { modifier(PanelCard()) } else { self } }
}

extension View {
    /// 카드 속 줄의 앞자리(Mac 깔끔): 점과 그림이 모두 폭 16 가운데, 제목 첫 줄 높이에 온다. 글까지는 `PanelCardMetrics.leadGap`.
    func panelLead() -> some View { frame(width: PanelCardMetrics.lead).alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 } }
}

/// 긴 목록에서 그 줄이 첫 줄인지 끝 줄인지.
struct PanelListPlace: Equatable {
    var first: Bool
    var last: Bool
    init(first: Bool, last: Bool) { self.first = first; self.last = last }
    init(_ index: Int, of count: Int) { first = index == 0; last = index == count - 1 }
}

/// 수백 줄이 될 수 있는 목록의 카드(Mac 깔끔). 긴 카드 하나를 칠하지 않고 줄마다 제 면을 그린다. 첫 줄 위와 끝 줄 아래만 둥글다.
struct PanelListFace: View {
    @Environment(\.colorSchemeContrast) private var contrast
    let place: PanelListPlace
    var body: some View {
        let top = place.first ? CERadius.card : 0, bottom = place.last ? CERadius.card : 0
        let shape = UnevenRoundedRectangle(topLeadingRadius: top, bottomLeadingRadius: bottom, bottomTrailingRadius: bottom, topTrailingRadius: top, style: .continuous)
        shape.fill(CE.panelCardFill)
            .overlay { if contrast == .increased { shape.strokeBorder(CE.lineStrong) } }
            // 줄 높이가 소수로 떨어져도 이음매가 보이지 않게 아래 줄과 1 겹친다.
            .padding(.bottom, place.last ? 0 : -1)
            .allowsHitTesting(false)
    }
}

/// 카드 여백과 줄의 면을 함께. 자리가 없으면(카드 하나에 든 줄, 다른 테마) 아무것도 바꾸지 않는다.
struct PanelListRow: ViewModifier {
    @Environment(\.sidePanel) private var panel
    let place: PanelListPlace?
    func body(content: Content) -> some View {
        if let place {
            content
                .padding(.horizontal, PanelCardMetrics.inset(panel))
                .padding(.top, place.first ? 6 : 0).padding(.bottom, place.last ? 6 : 0)
                .background { PanelListFace(place: place) }
                .environment(\.ceInsideGlass, true)
        } else { content }
    }
}

/// 첫 화면의 목록이 칸 위에서 칼로 자른 듯 끊기지 않게 하는 바탕색 한 장(Mac 깔끔).
struct PanelCeiling: View {
    var body: some View {
        if CE.macClean {
            LinearGradient(colors: [CE.panelFill, CE.panelFill.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 16)
                .allowsHitTesting(false).accessibilityHidden(true)
        }
    }
}

private struct SidePanelAim: Equatable {
    var open: String?
    var jumps: Int
}

/// 칸 안에서 목록 → 하나 → 뒤로. 목록은 지우지 않는다(자리와 찾던 글이 남는다).
/// `open` 은 연 것의 id, 없으면 nil. 다른 칸에서 바로 열려 들어올 때는 칸이 이미 밀려 들어오므로 안쪽은 움직이지 않는다.
struct SidePanelStack<Root: View, Detail: View>: View {
    @Environment(\.sidePanel) private var panel
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(PanelTrack.self) private var track: PanelTrack?
    @Environment(\.panelWide) private var wide
    @Environment(Router.self) private var router: Router?
    private let open: String?
    private let ceiling: Bool
    private let root: () -> Root
    private let detail: (String) -> Detail
    /// 그려 둔 상세. 나가는 동안에도 남는다.
    @State private var held: String?
    /// 0 목록, 1 상세.
    @State private var depth: CGFloat
    @State private var moving = false
    @State private var turn = 0

    /// `ceiling`: 목록이 칸 위 끝에서 스러지게 한다. 머리가 고정인 칸은 스스로 한다.
    init(open: String?, ceiling: Bool = true, @ViewBuilder root: @escaping () -> Root, @ViewBuilder detail: @escaping (String) -> Detail) {
        self.open = open; self.ceiling = ceiling; self.root = root; self.detail = detail
        _held = State(initialValue: open)
        _depth = State(initialValue: open == nil ? 0 : 1)
    }

    var body: some View {
        // 목록은 늘 같은 폭으로 오른쪽에 붙어 있고, 연 것만 넓은 폭에 놓인다. 여닫는 동안 어느 쪽도 다시 배치하지 않는다.
        let list = panel?.width ?? SidePanel.inbox.width, width = wide ?? list
        let inside = open != nil
        let rootDrawn = !inside || moving
        ZStack(alignment: .trailing) {
            root()
                .frame(maxWidth: wide == nil ? .infinity : list, maxHeight: .infinity)
                .environment(\.ceTabVisible, tabVisible && rootDrawn)
                .overlay(alignment: .top) { if ceiling { PanelCeiling() } }
                .ceSlide(reduceMotion ? 0 : -0.3 * width * depth)
                .opacity(rootDrawn ? reduceMotion ? Double(1 - depth) : 1 : 0)
                .allowsHitTesting(!inside)
                .disabled(inside && !moving)
                .accessibilityHidden(inside)
            if let id = open ?? held {
                detail(id).id(id)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    // 뒤의 목록이 비치지 않게 칸의 바탕을 함께 민다.
                    .background { SidePanelSurface() }
                    .ceSlide(reduceMotion ? 0 : (1 - depth) * width)
                    .opacity(reduceMotion ? Double(depth) : 1)
                    .allowsHitTesting(inside)
                    .accessibilityHidden(!inside)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .trailing)
        .onChange(of: SidePanelAim(open: open, jumps: router?.panelJumps ?? 0)) { old, next in
            if old.jumps != next.jumps { jump(to: next.open) } else { change(from: old.open, to: next.open) }
        }
    }

    /// 이 칸이 제자리에 보이고 있을 때만 안쪽이 민다.
    private var settled: Bool {
        guard let track else { return tabVisible }
        return track.isOpen && !track.busy && track.shown == panel
    }

    /// 프로젝트가 바뀌었다. 앞 프로젝트의 상세를 밀어내지 않고 바로 치운다.
    private func jump(to next: String?) {
        turn &+= 1
        held = next; depth = next == nil ? 0 : 1; moving = false
    }

    private func change(from old: String?, to next: String?) {
        turn &+= 1
        let mine = turn
        if let next { held = next }
        // 하나에서 다른 하나로: 자리는 그대로고 내용만 바뀐다.
        if old != nil, next != nil { depth = 1; moving = false; return }
        moving = true
        let end: CGFloat = next == nil ? 0 : 1
        CEMotion.afterDrawing {
            guard mine == turn else { return }
            guard settled else { depth = end; finish(mine, end: end); return }
            withAnimation(CEMotion.use(CEMotion.panel, reduce: reduceMotion)) { depth = end } completion: { finish(mine, end: end) }
            // 창이 가려져 움직임이 끝났다는 말이 오지 않아도 마친다. 나간 상세가 화면 밖에 살아 있지 않게.
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(700))
                finish(mine, end: end)
            }
        }
    }

    private func finish(_ mine: Int, end: CGFloat) {
        guard mine == turn else { return }
        moving = false
        if end == 0 { held = nil }
    }
}

/// 한 겹의 머리: ‹ 돌아갈 곳 | 가운데 제목 | 단추들. 칸 안에서는 ⌘[ 로도 돌아간다.
struct SidePanelBar<Trailing: View>: View {
    @Environment(Router.self) private var router
    @Environment(\.sidePanel) private var panel
    private let back: String
    private let title: String
    private let onBack: () -> Void
    private let trailing: Trailing
    init(back: String, title: String, onBack: @escaping () -> Void, @ViewBuilder trailing: () -> Trailing) {
        self.back = back; self.title = title; self.onBack = onBack; self.trailing = trailing()
    }
    var body: some View {
        HStack(spacing: 10) {
            Button(action: onBack) {
                HStack(spacing: 4) {
                    Image(systemName: "chevron.left").font(.ceSystem(size: 12, weight: .semibold))
                    Text(back).font(.ceSystem(size: 13.5, weight: .medium)).lineLimit(1)
                }
                .padding(.horizontal, 8).frame(height: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
            .foregroundStyle(CE.ink2)
            .fixedSize()
            .accessibilityLabel("\(back), \(String(localized: "뒤로"))")
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.tail)
                .help(title)
                .accessibilityAddTraits(.isHeader)
                .layoutPriority(1)
            // 양옆이 남는 폭을 똑같이 나눠 제목이 가운데 온다. 제목이 길면 단추 앞에서 줄인다.
            HStack(spacing: 10) { trailing }.fixedSize().frame(maxWidth: .infinity, alignment: .trailing)
        }
        .padding(.leading, 8).padding(.trailing, 14)
        .frame(height: 44)
        .overlay(alignment: .bottom) { if !CE.macClean { Rectangle().fill(CE.line).frame(height: 1) } }
        .background {
            if let panel {
                Button("뒤로", action: onBack).keyboardShortcut("[", modifiers: .command).disabled(!(router.panelOpen && router.panel == panel)).hidden()
            }
        }
    }
}

extension SidePanelBar where Trailing == EmptyView {
    init(back: String, title: String, onBack: @escaping () -> Void) { self.init(back: back, title: title, onBack: onBack) { EmptyView() } }
}

/// 칸 안의 묶음: 제목과 수, 오른쪽 단추. Mac 깔끔은 카드 하나 안에 머리와 줄이 든다.
/// `boxed: false` 는 머리만 바탕 위에 두고 줄이 저마다 카드가 된다(`SidePanelRow(plate:)`). 다른 테마는 카드 없이 선으로 나눈다.
struct SidePanelSection<Content: View>: View {
    private let title: String
    private let count: Int?
    private let actionTitle: String?
    private let action: (() -> Void)?
    /// 단추가 다른 곳으로 간다('모두 보기'). 하는 단추('추천대로 모두 결정')에는 › 를 붙이지 않는다.
    private let leads: Bool
    private let boxed: Bool
    private let content: Content
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sidePanel) private var panel
    init(_ title: String, count: Int? = nil, actionTitle: String? = nil, leads: Bool = false, boxed: Bool = true, action: (() -> Void)? = nil,
         @ViewBuilder content: () -> Content) {
        self.title = title; self.count = count; self.actionTitle = actionTitle; self.leads = leads; self.boxed = boxed; self.action = action
        self.content = content()
    }
    var body: some View { if CE.macClean { clean } else { lined } }

    @ViewBuilder private var clean: some View {
        let inset = PanelCardMetrics.inset(panel)
        Group {
            if boxed {
                VStack(alignment: .leading, spacing: 0) { cleanHead.padding(.top, 10).padding(.bottom, 2); content }.panelCard()
            } else {
                VStack(alignment: .leading, spacing: 0) { cleanHead.padding(.top, 10).padding(.bottom, 4).padding(.horizontal, inset); content }
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.top, PanelCardMetrics.gap)
    }

    private var cleanHead: some View {
        PanelHead(title: title, count: count) {
            if let actionTitle, let action {
                if leads { PanelLeadButton(title: actionTitle, action: action) } else { Button(actionTitle, action: action).ceGhostButton().controlSize(.mini) }
            }
        }
    }

    private var lined: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 7) {
                HStack(spacing: 7) {
                    Text(title).font(.ceSystem(size: 13, weight: .semibold)).foregroundStyle(CE.ink2)
                    if let count {
                        Text(verbatim: "\(count)").font(.ceSystem(size: 13)).monospacedDigit().foregroundStyle(CE.ink3)
                            .ceRoll(count)
                            .animation(reduceMotion ? nil : CEMotion.change, value: count)
                    }
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                if let actionTitle, let action {
                    Button(actionTitle, action: action).ceGhostButton().controlSize(.mini)
                }
            }
            .padding(.top, 18).padding(.bottom, 4)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 카드의 머리(Mac 깔끔): 제목 15/600(iPhone 의 카드 제목과 같다), 수, 오른쪽 끝에 단추.
struct PanelHead<Trailing: View>: View {
    let title: String
    var count: Int?
    var meta: String?
    @ViewBuilder var trailing: Trailing
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        HStack(spacing: 7) {
            HStack(spacing: 7) {
                Text(title).font(CEFont.section).foregroundStyle(CE.ink).lineLimit(1)
                if let count {
                    Text(verbatim: "\(count)").font(.ceSystem(size: 15)).monospacedDigit().foregroundStyle(CE.ink3)
                        .ceRoll(count)
                        .animation(reduceMotion ? nil : CEMotion.change, value: count)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            if let meta, !meta.isEmpty { Text(meta).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink3).lineLimit(1) }
            Spacer(minLength: 8)
            trailing
        }
        .frame(minHeight: 28)
    }
}

/// 카드 머리의 '모두 보기 ›': 다른 곳으로 간다. 글 끝이 카드 속 글 끝과 맞고, 올리면 옅은 면이 글보다 8 넓게 뜬다.
struct PanelLeadButton: View {
    let title: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Text(title).font(.ceSystem(size: 13, weight: .medium)).lineLimit(1)
                Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)).accessibilityHidden(true)
            }
            .foregroundStyle(CE.ink2)
            .padding(.horizontal, 8).frame(height: 26)
        }
        .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
        .fixedSize()
        .padding(.trailing, -8)
    }
}

/// 칸 안의 한 줄(최소 54, 현황은 44). 아래에 구분선 하나. Mac 깔끔은 선이 없고, `plate` 면 줄 하나가 카드 하나다.
struct SidePanelRow<Label: View>: View {
    @Environment(\.sidePanel) private var panel
    private let minHeight: CGFloat
    private let chevron: Bool
    private let plate: Bool
    private let help: String?
    private let action: () -> Void
    private let label: Label
    init(minHeight: CGFloat = 54, chevron: Bool = true, plate: Bool = false, help: String? = nil, action: @escaping () -> Void, @ViewBuilder label: () -> Label) {
        self.minHeight = minHeight; self.chevron = chevron; self.plate = plate; self.help = help; self.action = action; self.label = label()
    }
    var body: some View {
        let clean = CE.macClean, card = clean && plate
        Button(action: action) {
            HStack(spacing: 10) {
                label.frame(maxWidth: .infinity, alignment: .leading)
                if chevron {
                    Image(systemName: "chevron.right").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(CE.ink3)
                        .accessibilityHidden(true)
                }
            }
            .padding(.vertical, 7).padding(.horizontal, card ? PanelCardMetrics.inset(panel) : 8)
            .frame(minHeight: card ? max(58, minHeight) : minHeight)
        }
        .buttonStyle(RowButtonStyle(radius: card ? CERadius.card : clean ? CERadius.control : CERadius.row))
        .background { if card { MacCardFill(shape: RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)) } }
        // 마우스를 올린 면은 글보다 8 넓게, 글은 묶음 제목과 같은 자리에.
        .padding(.horizontal, card ? 0 : -8)
        .padding(.vertical, card ? 4 : 0)
        .overlay(alignment: .bottom) { if !clean { Rectangle().fill(CE.line).frame(height: 1) } }
        .help(help ?? "")
    }
}

/// 판 하나가 통째로 눌리는 줄에 마우스를 올리면 옅게 뜬다(Mac). iPhone 에서는 아무것도 바꾸지 않는다.
struct PanelPlateHover: ViewModifier {
    var radius: CGFloat = CERadius.card
    @State private var hovering = false
    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .overlay { RoundedRectangle(cornerRadius: radius, style: .continuous).fill(CE.wash.opacity(hovering ? 0.05 : 0)).allowsHitTesting(false) }
            .ceHover($hovering)
        #else
        content
        #endif
    }
}

/// 칸의 바탕. 대화 위를 지나갈 때 글이 비치지 않게 창 배경의 같은 자리를 깔고 그 위에 아주 옅은 면을 얹는다.
/// Mac 깔끔은 왼쪽 목록과 같은 단색 한 장이다. 가운데 대화만 창 바탕에 놓여 세 칸의 층이 갈린다.
struct SidePanelSurface: View {
    var body: some View {
        ZStack {
            if CE.macClean {
                CE.panelFill
            } else {
                #if os(macOS)
                BackdropSlice()
                #else
                CE.bg
                #endif
                CE.wash.opacity(0.022)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

#if os(macOS)
// MARK: - 틀

/// 바탕이 밀리는 만큼만 보인다. 위아래로는 자르지 않는다.
private struct PanelEdge: Shape {
    var visible: CGFloat
    var animatableData: CGFloat {
        get { visible }
        set { visible = newValue }
    }
    func path(in rect: CGRect) -> Path { Path(CGRect(x: rect.maxX - visible, y: rect.minY - 200, width: visible, height: rect.height + 400)) }
}

/// 오른쪽 칸 하나. 다섯 칸을 겹쳐 두고 고른 것만 보인다. 숨은 칸은 지우지 않는다(스크롤 자리, 쓰던 메모, 고른 답).
struct SidePanelFrame: View {
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let track: PanelTrack
    /// 대화 위를 덮는다.
    let over: Bool
    /// 자료 하나를 열었을 때의 폭. 열기 전에도 같은 값이라 여는 순간 자료 화면을 다시 배치하지 않는다.
    let wide: CGFloat
    @State private var built: Set<SidePanel> = []

    var body: some View {
        let showing = track.isOpen || track.sliding
        let edge = track.edge
        ZStack(alignment: .trailing) {
            // 빈 곳을 눌러도 아래의 대화가 눌리지 않는다.
            // Mac 깔끔은 창 위끝까지 칠해, 왼쪽 목록처럼 구분 단추도 이 칸의 것으로 보인다.
            SidePanelSurface().ignoresSafeArea(edges: CE.macClean ? .top : [])
            Color.clear.frame(width: track.goal).contentShape(Rectangle()).onTapGesture {}
                .accessibilityHidden(true)
            ForEach(SidePanel.allCases.filter { built.contains($0) || $0 == track.shown }) { slot($0, showing: showing) }
        }
        .frame(width: PanelTrack.travel)
        .frame(maxHeight: .infinity)
        .clipShape(PanelEdge(visible: edge))
        .overlay(alignment: .leading) {
            Rectangle().fill(CE.line).frame(width: 1).ceSlide(PanelTrack.travel - edge)
                .ignoresSafeArea(edges: CE.macClean ? .top : [])
                .allowsHitTesting(false).accessibilityHidden(true)
        }
        .environment(\.panelMoving, track.busy)
        .environment(track)
        .ceSlide(reduceMotion ? 0 : (1 - track.openness) * edge)
        .opacity(!showing ? 0 : reduceMotion ? Double(track.openness) : 1)
        .allowsHitTesting(track.isOpen)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(over && track.isOpen ? .isModal : [])
        .accessibilityHidden(!track.isOpen)
        .onChange(of: track.shown, initial: true) { _, panel in built.insert(panel) }
        .task {
            // 나머지 칸은 화면이 자리 잡은 뒤 하나씩 만든다. 그 사이 누른 칸은 위에서 먼저 만든다.
            do {
                try await Task.sleep(for: .milliseconds(900))
                for panel in SidePanel.allCases where !built.contains(panel) {
                    while track.busy { try await Task.sleep(for: .milliseconds(100)) }
                    built.insert(panel)
                    try await Task.sleep(for: .milliseconds(200))
                }
            } catch {}
        }
        .onAppear {
            router.panelsAttached = true
            track.ended = { [weak router] in
                router?.finishLeavingDetail()
                #if DEBUG
                MotionMeter.shared.end()
                #endif
            }
        }
        .onDisappear { router.panelsAttached = false; router.finishLeavingDetail() }
    }

    private func slot(_ panel: SidePanel, showing: Bool) -> some View {
        let drawn = showing && (panel == track.shown || track.moving.contains(panel))
        let active = track.isOpen && panel == track.shown
        return SidePanelContent(panel: panel)
            .frame(width: panel.reads ? wide : panel.width)
            .frame(maxHeight: .infinity)
            // 넘긴 글이 위 막대(창 끝)까지 올라가지 않는다. 가운데 대화와 같은 자리에서 잘린다.
            .clipped()
            .environment(\.sidePanel, panel)
            .environment(\.panelWide, panel.reads ? wide : nil)
            .environment(\.ceTabVisible, drawn)
            .ceSlide((track.place[panel] ?? 0) * track.stride)
            .opacity(drawn ? 1 : 0)
            .allowsHitTesting(active)
            .disabled(!drawn)
            .accessibilityHidden(!active)
            .zIndex(active ? 1 : 0)
    }
}

private struct SidePanelContent: View {
    let panel: SidePanel
    var body: some View {
        switch panel {
        case .aing: NowPanel()
        case .inbox: InboxView()
        case .files: FilesView()
        case .team: TeamPanel()
        case .status: StatusPanel()
        }
    }
}

// MARK: - 구분 단추

/// 창의 오른쪽 위, 칸의 머리 자리: 비서 · 결재함 · 팀 · 자료 · 상태. iPhone 의 아래 막대와 같은 차례, 같은 그림, 같은 이름이고
/// 그림 아래에 이름이 온다. 그 옆에 칸 닫기(닫혀 있으면 열기).
struct PanelSwitcher: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovered: SidePanel?

    /// 막대가 좁아 단추 사이를 줄인다.
    var tight = false
    /// 다섯을 더하고 칸 닫기까지 놓아도 칸의 폭(SidePanel.seat) 안이다. 높이는 창 막대(52) 안에 드는 가장 큰 값이다.
    private var cell: CGSize { CGSize(width: tight ? 64 : 74, height: 42) }

    var body: some View {
        HStack(spacing: 6) {
            HStack(spacing: 0) { ForEach(SidePanel.allCases) { segment($0) } }
                .background(alignment: .leading) { thumb }
                .padding(2)
                .background(CE.switchTrack, in: CECapsule())
                .overlay { if !CE.isStandard && !CE.borderless { CECapsule().strokeBorder(CE.line, lineWidth: CE.borderWidth) } }
                .accessibilityElement(children: .contain)
            toggle
        }
        .fixedSize()
    }

    @ViewBuilder private var thumb: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(cell.height / 2), style: .continuous)
        Group {
            if CE.isStandard || CE.macClean { shape.fill(CE.switchThumb) } else { ThemedSelection(shape: shape) }
        }
        .frame(width: cell.width, height: cell.height)
        .offset(x: CGFloat(router.panel.order) * cell.width)
        .opacity(router.panelOpen ? 1 : 0)
        .animation(reduceMotion ? nil : CEMotion.change, value: router.panel)
        .animation(CEMotion.fade, value: router.panelOpen)
        .accessibilityHidden(true)
    }

    private func segment(_ panel: SidePanel) -> some View {
        let selected = router.panelOpen && router.panel == panel
        let badge = PanelBadge(panel, store: store)
        let hint = [panel.title, badge.spoken].compactMap { $0 }.joined(separator: " · ") + " (⌘\(panel.order + 1))"
        return Button { router.tapPanel(panel) } label: {
            VStack(spacing: 1) {
                mark(panel).frame(width: 30, height: 23)
                    .overlay(alignment: .topTrailing) { count(badge) }
                Text(panel.title).font(.ceSystem(size: 11, weight: selected ? .semibold : .medium)).padding(.horizontal, 4)
            }
            .lineLimit(1).minimumScaleFactor(0.8)
            .foregroundStyle(selected || hovered == panel ? CE.ink : CE.ink2)
            .frame(width: cell.width, height: cell.height)
            .contentShape(Rectangle())
            .animation(reduceMotion ? nil : CEMotion.change, value: badge.count)
        }
        .buttonStyle(.plain)
        .onHover { inside in
            if inside { hovered = panel } else if hovered == panel { withAnimation(CEMotion.hoverOut) { hovered = nil } }
        }
        .help(hint)
        .accessibilityLabel(badge.spoken.map { "\(panel.title), \($0)" } ?? panel.title)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    /// iPhone 의 막대처럼 채운 그림이다. 비서는 그 프로젝트의 얼굴이다.
    @ViewBuilder private func mark(_ panel: SidePanel) -> some View {
        if panel == .aing {
            SecretaryAvatar(character: store.shownCharacter, size: 23)
        } else {
            Image(systemName: panel.icon).symbolVariant(panel == .status ? .none : .fill).font(.ceSystem(size: 16.5, weight: .medium))
        }
    }

    /// 수는 빨간 동그라미, 수가 없는 표시는 점.
    @ViewBuilder private func count(_ badge: PanelBadge) -> some View {
        if badge.count > 0 {
            Text(verbatim: badge.count > 99 ? "99+" : "\(badge.count)").font(.system(size: 10.5, weight: .bold)).monospacedDigit().foregroundStyle(.white)
                .ceRoll(badge.count)
                .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
                .background(Self.badgeFill, in: Capsule())
                .fixedSize()
                .offset(x: 6, y: -2)
        } else if badge.dot {
            Circle().fill(badge.danger ? CE.danger : CE.attention).frame(width: 7, height: 7).offset(x: 0, y: 1)
        }
    }
    /// iPhone 탭의 배지와 같은 시스템 빨강.
    private static let badgeFill = Color(nsColor: .systemRed)

    private var toggle: some View {
        let title = DeskText.toggle(open: router.panelOpen)
        return Button { router.togglePanel() } label: {
            Image(systemName: "sidebar.right").font(.ceSystem(size: 13.5, weight: .medium))
                .foregroundStyle(router.panelOpen ? CE.ink : CE.ink2)
                .frame(width: 30, height: 30)
                .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
        .help("\(title) (⌥⌘0)")
        .accessibilityLabel(title)
    }
}

/// 구분 단추에 다는 표시. iPhone 의 탭 배지와 같은 셈이다: 답하거나 할 것은 모두 결재함에서 세고, 전하지 못한 말은 팀에 점으로 알린다.
struct PanelBadge: Equatable {
    var count = 0
    var dot = false
    var danger = false
    var spoken: String?

    @MainActor init(_ panel: SidePanel, store: AppStore) {
        switch panel {
        case .inbox:
            count = store.secretaryBadge(for: .inbox)
            let mine = store.statusBadge
            let parts = [store.navBadgeHelp(for: .inbox), mine > 0 ? String(localized: "할 일 \(mine)") : nil].compactMap { $0 }
            spoken = parts.isEmpty ? nil : parts.joined(separator: ", ")
        case .team:
            dot = store.navBadge(for: .team) > 0
            danger = store.navBadgeDanger(for: .team)
            spoken = store.navBadgeHelp(for: .team)
        case .aing, .files, .status: break
        }
    }
}
#endif
