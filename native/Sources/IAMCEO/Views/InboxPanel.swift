import SwiftUI
#if os(macOS)
import AppKit
#endif

// 0.4.0 세 칸 화면의 결재함 칸: 하나만 펼치고 나머지는 한 줄이다. 여기에는 목록 셈과 칸에서만 쓰는 조각이 있고,
// 답하기·메모·링크는 InboxView 가 옛 화면과 함께 쓴다.

// MARK: - 목록 셈

/// One row of the open list: a single card, or a group placed at the position of its newest card.
struct InboxBlock: Identifiable {
    let id: String
    let group: String?
    let decisions: [Decision]
}

/// 목록을 정하는 값. 이것이 같으면 앞서 만든 목록을 다시 쓴다.
struct InboxListInput: Equatable {
    var decisions: [Decision] = []
    /// '더 불러오기'로 받은 지난 결재.
    var older: [Decision] = []
    var members: [Member] = []
    var notices: DeliveryNotices?
    /// 끝났어도 이번 방문 동안 제자리에 두는 결재.
    var kept: Set<String> = []
    /// 목록에서 사라졌지만 손대던 결재의 마지막 모습.
    var snapshots: [Decision] = []
    /// 서버가 '먼저 하고 있는 것'을 안다.
    var ahead = false
    /// 결재함 칸.
    var panel = false
    /// 오래 기다린 결재가 앞으로 오는 때가 시각에 달렸다.
    var minute = 0
}

struct InboxListModel {
    let open: [Decision]
    /// 열린 결재와 이번 방문 동안 제자리에 두는 결재.
    let live: [Decision]
    let blocks: [InboxBlock]
    /// 끝난 결재, 늦게 끝난 것부터.
    let done: [Decision]
    let panel: InboxPanelModel?

    /// 0.4.0: '먼저 하고 있는 것' 묶음의 열쇠. 서버의 묶음 이름과 겹치지 않는다.
    static let aheadGroup = "\u{0}ahead"

    /// 카드가 드는 묶음. 추천안으로 먼저 하고 있는 카드는 팀장이 지은 묶음보다 그쪽이 먼저다.
    static func group(_ decision: Decision, ahead: Bool, panel: Bool) -> String? {
        if decision.kind == "usage_limit" || panel && decision.needsOpening { return nil }
        if ahead, decision.startedAhead { return aheadGroup }
        return decision.group.flatMap { $0.isEmpty ? nil : $0 }
    }

    init(_ input: InboxListInput, seats: [String] = [], now: Date = Date()) {
        let known = Set(input.decisions.map(\.id))
        open = input.decisions.filter { $0.status == "open" }
        // A card someone was working on that vanished from the payload keeps its reviewed snapshot.
        let shown = input.decisions.filter { $0.status == "open" || input.kept.contains($0.id) } + input.snapshots.filter { !known.contains($0.id) }
        let sorted = UsageLimitInfo.prioritized(InboxHomePolicy.prioritized(shown, members: input.members, notices: input.notices, now: now))
        let live = Self.seated(sorted, seats: seats)
        self.live = live
        let groups = live.map { Self.group($0, ahead: input.ahead, panel: input.panel) }
        var placed = Set<String>()
        var out: [InboxBlock] = []
        for (decision, group) in zip(live, groups) {
            guard let group else { out.append(InboxBlock(id: decision.id, group: nil, decisions: [decision])); continue }
            guard placed.insert(group).inserted else { continue }
            // Keep the same waiting/blocking priority inside a group as between groups.
            out.append(InboxBlock(id: "group:\(group)", group: group, decisions: zip(live, groups).filter { $0.1 == group }.map { $0.0 }))
        }
        // 먼저 하고 있는 일은 답을 기다리며 멈춘 것이 아니다. 급한 카드 아래에 모은다.
        blocks = out.filter { $0.group != Self.aheadGroup } + out.filter { $0.group == Self.aheadGroup }
        let finished = input.decisions.filter { $0.status != "open" } + input.older.filter { !known.contains($0.id) }
        done = finished.map { ($0, $0.answeredAt ?? $0.closedAt ?? $0.createdAt) }.sorted { $0.1 > $1.1 }.map { $0.0 }
        panel = input.panel ? InboxPanelModel(blocks: blocks, open: open, done: done, members: input.members) : nil
    }

    /// 보고 있는 동안에는 줄의 차례를 지킨다. 새로 온 것은 뒤에 붙는다.
    static func seated(_ decisions: [Decision], seats: [String]) -> [Decision] {
        guard !seats.isEmpty else { return decisions }
        let place = Dictionary(seats.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        return decisions.filter { place[$0.id] != nil }.sorted { place[$0.id]! < place[$1.id]! } + decisions.filter { place[$0.id] == nil }
    }
}

/// 화면 상태로 들고 있는 참조. 관찰하지 않는 보통 클래스라 그리는 도중에 바꿔도 화면을 다시 그리게 하지 않는다.
final class InboxListCache {
    private var input: InboxListInput?
    private var made: InboxListModel?
    private var seats: [String] = []
    /// `holdsOrder`: 결재함 칸을 보고 있다.
    func model(_ next: InboxListInput, holdsOrder: Bool = false) -> InboxListModel {
        if let made, input == next { return made }
        let model = InboxListModel(next, seats: holdsOrder ? seats : [])
        input = next; made = model; seats = model.live.map(\.id)
        return model
    }
}

// MARK: - 칸의 묶음

/// 칸에 놓이는 차례: 하나씩인 결재, 이름 있는 묶음, 먼저 하고 있는 것, 열어서 확인할 것, 결재한 항목.
struct InboxPanelModel {
    struct Row: Equatable {
        let id: String
        /// 열린 결재다(답했거나 닫힌 줄이 아니다).
        let open: Bool
        /// '열어서 확인할 것'에 놓였다.
        let apart: Bool
    }
    let singles: [Decision]
    let groups: [InboxBlock]
    let apart: [Decision]
    /// 승인 창 앞에 멈춘 직원(결재 카드로 답할 수 있는 직원은 뺀다).
    let approvals: [Member]
    let done: [Decision]
    /// 기다리는 수(구분 단추의 수와 같다).
    let count: Int
    let rows: [Row]

    init(blocks: [InboxBlock], open: [Decision], done: [Decision], members: [Member]) {
        let alone = blocks.filter { $0.decisions.count == 1 }.flatMap(\.decisions)
        let needing = Set(alone.filter(\.needsOpening).map(\.id))
        singles = alone.filter { !needing.contains($0.id) }
        apart = alone.filter { needing.contains($0.id) }
        groups = blocks.filter { $0.decisions.count > 1 }
        approvals = Self.approvals(open: open, members: members)
        let waiting = Set(blocks.flatMap(\.decisions).map(\.id))
        self.done = done.filter { !waiting.contains($0.id) }
        count = open.count + approvals.count
        rows = (singles + groups.flatMap(\.decisions)).map { Row(id: $0.id, open: $0.status == "open", apart: false) }
            + apart.map { Row(id: $0.id, open: $0.status == "open", apart: true) }
            + approvals.map { Row(id: Self.rowID($0), open: true, apart: true) }
    }

    /// 0.3.4: 승인 카드가 열린 직원은 그 카드로 답한다. '터미널에서 답하세요' 줄을 겹쳐 보이지 않는다.
    static func approvals(open: [Decision], members: [Member]) -> [Member] {
        let answerable = Set(open.filter { PermissionCardInfo($0) != nil }.compactMap(\.memberId))
        return InboxHomePolicy.approvals(members).filter { !answerable.contains($0.id) }
    }
    static func rowID(_ member: Member) -> String { "member:\(member.id)" }
}

enum InboxPanelRules {
    /// 처음 펼칠 결재. '열어서 확인할 것'은 다른 결재가 있으면 저절로 펼치지 않고, 하나만 기다리면 펼쳐 보인다
    /// (결재함을 열면 대화의 카드가 접히므로, 여기서도 접어 두면 내용이 아무 데도 보이지 않는다. 숫자와 Return 은 여전히 듣지 않는다).
    static func first(_ rows: [InboxPanelModel.Row]) -> String? {
        let open = rows.filter(\.open)
        return open.first { !$0.apart }?.id ?? (open.count == 1 ? open.first { !$0.id.hasPrefix("member:") }?.id : nil)
    }

    /// 여기서 답한 뒤에 펼쳐 둘 결재. 답한 카드 다음의 열린 결재이고, 뒤에 없으면 앞에서 찾는다.
    /// 그사이 다른 것을 펼쳤으면 그대로 두고, 다른 곳에 쓰고 있거나 넘겨 보는 중이면 아무것도 펼치지 않는다.
    static func expansion(answering ids: Set<String>, expanded: String?, rows: [InboxPanelModel.Row], writing: Bool = false, scrolling: Bool = false) -> String? {
        guard let expanded, ids.contains(expanded) else { return expanded }
        guard !writing, !scrolling, let at = rows.firstIndex(where: { $0.id == expanded }) else { return nil }
        return (rows[(at + 1)...] + rows[..<at]).first { $0.open && !$0.apart && !ids.contains($0.id) }?.id
    }

    /// 위아래 화살표로 옮겨 갈 줄.
    static func step(from id: String?, by offset: Int, rows: [InboxPanelModel.Row]) -> String? {
        guard let id, let at = rows.firstIndex(where: { $0.id == id }) else { return offset > 0 ? rows.first?.id : rows.last?.id }
        return rows.indices.contains(at + offset) ? rows[at + offset].id : nil
    }

    /// 숫자와 Return 으로 답할 수 있는 결재인가.
    static func takesKeys(_ decision: Decision) -> Bool {
        decision.status == "open" && decision.kind == nil && decision.siteLogin == nil && !decision.hasItems && !decision.needsOpening && !decision.options.isEmpty
    }
    static func option(_ number: Int, in decision: Decision) -> DecisionOption? {
        takesKeys(decision) && decision.options.indices.contains(number - 1) ? decision.options[number - 1] : nil
    }
}

// MARK: - 줄 자리

/// 줄의 윗부분이 보이는가와 넘겨 보는 중인가. 그리는 데 쓰지 않아 관찰하지 않는다.
final class InboxPanelPlaces {
    var seen: Set<String> = []
    var hidden: Set<String> = []
    var scrolling = false
    /// 확인 단추가 나타난 때.
    var confirmShownAt: TimeInterval?
    func isOut(_ id: String) -> Bool { !seen.contains(id) || hidden.contains(id) }
}

/// 한 줄(또는 펼친 카드)의 자리: 제목이 보이는지가 바뀔 때만 알리고, 맨 위에서 12 떨어진 곳을 스크롤 자리로 둔다.
struct InboxPanelSeat: ViewModifier {
    let id: String
    let places: InboxPanelPlaces
    static func mark(_ id: String) -> String { "panel-top-\(id)" }
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: Bool.self) { proxy in
                guard let seen = proxy.bounds(of: .scrollView) else { return true }
                return seen.minY <= 0.5 && seen.maxY >= 60
            } action: { visible in
                places.seen.insert(id)
                if visible { places.hidden.remove(id) } else { places.hidden.insert(id) }
            }
            .overlay(alignment: .top) {
                Color.clear.frame(height: 1).alignmentGuide(.top) { _ in 12 }.id(Self.mark(id))
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
    }
}

/// 손으로 넘겨 보는 동안을 적는다.
struct InboxPanelScrollWatch: ViewModifier {
    let places: InboxPanelPlaces
    func body(content: Content) -> some View {
        if #available(macOS 15.0, iOS 18.0, *) {
            content.onScrollPhaseChange { _, phase in places.scrolling = phase == .tracking || phase == .interacting || phase == .decelerating }
        } else { content }
    }
}

// MARK: - 키보드

/// 결재가 받는 키. 숫자·Return·Esc·위아래 말고 눈에 보이는 글자는 모두 글이다(0, 쉼표, 빈칸도).
enum ApprovalKey: Equatable {
    case number(Int), text, confirm, cancel, next, previous

    init?(key: Character, characters: String, modifiers: EventModifiers) {
        let plain = modifiers.subtracting([.capsLock, .numericPad]).isEmpty
        switch key {
        case KeyEquivalent.return.character where plain: self = .confirm
        case KeyEquivalent.escape.character: self = .cancel
        case KeyEquivalent.downArrow.character: self = .next
        case KeyEquivalent.upArrow.character: self = .previous
        default:
            if plain, let number = ApprovalKeyboardShortcuts.optionNumber(characters, editing: false) { self = .number(number); return }
            guard modifiers.subtracting([.capsLock, .numericPad, .shift]).isEmpty, let scalar = characters.unicodeScalars.first,
                  scalar.properties.generalCategory != .control, !(0xF700...0xF8FF).contains(scalar.value) else { return nil }
            self = .text
        }
    }
}

/// 숫자로 고르고 Return 으로 결정하는 키의 빗장. 대화에 쓰려던 글('1000', '시간은 2')이 결재로 들어가지 않게 한다.
struct ApprovalKeyGate: Equatable {
    enum Answer: Equatable {
        case pick(Int)
        /// 앞서 숫자로 고른 것이 글의 일부였다. 고른 것을 되돌린다.
        case undo(Int)
        case hold
    }
    /// 글로 보고 키를 멈췄다. 마우스로 고르거나 Esc 를 누르거나 다른 결재로 가면 풀린다.
    private(set) var blocked = false
    private var typed: Int?
    private var typedAt: TimeInterval = 0
    private var releasedAt: TimeInterval?

    mutating func number(_ number: Int, now: TimeInterval = ConfirmHold.now) -> Answer {
        if blocked { return .hold }
        // 바로 이어진 숫자는 다시 고른 것이 아니라 '12' 같은 글이다.
        if typed != nil, now - typedAt < ConfirmHold.seconds { return text() }
        typed = number; typedAt = now
        return .pick(number)
    }
    mutating func text() -> Answer {
        blocked = true
        defer { typed = nil }
        return typed.map(Answer.undo) ?? .hold
    }
    mutating func release(now: TimeInterval = ConfirmHold.now) {
        self = ApprovalKeyGate()
        releasedAt = now
    }
    func confirms(now: TimeInterval = ConfirmHold.now) -> Bool { !blocked && ConfirmHold.accepts(shownAt: releasedAt, now: now) }
}

/// 칸을 한 번 누르거나 Tab 으로 들어오면 키를 받는다. 글을 쓰는 중에는 아무 키도 가로채지 않는다.
struct InboxPanelKeys: ViewModifier {
    @Binding var live: Bool
    /// 칸 안의 메모나 글칸에 쓰는 중이다.
    let inMemo: () -> Bool
    let press: (ApprovalKey) -> Bool
    #if os(macOS)
    @FocusState private var focused: Bool
    static var writing: Bool { (NSApp.keyWindow?.firstResponder as? NSTextView)?.isEditable == true }

    func body(content: Content) -> some View {
        content
            .focusable().focused($focused).focusEffectDisabled()
            .simultaneousGesture(TapGesture().onEnded {
                // Let a clicked text field become first responder first. 대화 입력칸에 있던 커서는 칸을 누르면 이리로 온다.
                Task { @MainActor in
                    await Task.yield()
                    if !(Self.writing && inMemo()) { focused = true }
                }
            })
            .onChange(of: focused) { _, now in live = now }
            .onKeyPress(phases: [.down, .repeat]) { event in
                guard !Self.writing, let key = ApprovalKey(event) else { return .ignored }
                if event.phase == .repeat, !key.repeats { return .handled }
                return press(key) ? .handled : .ignored
            }
    }
    #else
    static var writing: Bool { false }
    func body(content: Content) -> some View { content }
    #endif
}

#if os(macOS)
extension ApprovalKey {
    init?(_ event: KeyPress) { self.init(key: event.key.character, characters: event.characters, modifiers: event.modifiers) }
    /// 누르고 있을 때 이어지는 키. 숫자와 Return 은 처음 누름만 받는다(앞 결재에서 누르고 있던 Return 이 다음 결재까지 보내지 않게).
    var repeats: Bool { self == .next || self == .previous || self == .text }
}
#endif

/// 자판 모양의 작은 칸.
struct InboxKeyCap: View {
    let text: String
    var size: CGFloat = 20
    var width: CGFloat?
    /// 고른 선택지 위: 면이 밝아 ink2 로는 읽기 어렵다.
    var strong = false
    var body: some View {
        Text(verbatim: text)
            .font(.ceSystem(size: size > 20 ? 12 : 11, weight: .medium)).monospacedDigit().foregroundStyle(strong ? CE.ink : CE.ink2)
            .frame(width: width ?? size, height: size)
            .background(CE.wash.opacity(0.08), in: RoundedRectangle(cornerRadius: CERadius.r(size > 20 ? 6 : 5), style: .continuous))
    }
}

/// '1 – 3 고르기  ↩ 결정하기  ↓ 다음 결재'. 키를 받는 동안에만 보인다(눌러도 안 되는 키를 적어 두지 않는다).
/// 글을 쳐서 멈춰 있으면 그 자리에 'esc 를 누르면 다시 고를 수 있다'고 적는다.
struct InboxKeyHint: View {
    /// 펼친 결재의 선택지 수. 숫자로 고를 수 없는 결재면 nil.
    let options: Int?
    var blocked = false
    var body: some View {
        HStack(spacing: 12) {
            if options != nil, blocked {
                HStack(spacing: 5) { InboxKeyCap(text: "esc", width: 30); Text("키로 다시 고르기") }
            } else if let options {
                HStack(spacing: 5) {
                    InboxKeyCap(text: "1")
                    if options > 1 { Text(verbatim: "–"); InboxKeyCap(text: "\(min(options, 9))") }
                    Text("고르기")
                }
                HStack(spacing: 5) { InboxKeyCap(text: "↩"); Text("결정하기") }
            }
            HStack(spacing: 5) { InboxKeyCap(text: "↓"); Text("다음 결재") }
        }
        .font(.ceSystem(size: 12.5)).foregroundStyle(CE.ink3)
        .lineLimit(1).fixedSize()
        .accessibilityHidden(true)
    }
}

// MARK: - 조각

/// '추천' 알약(Mac 깔끔). 추천은 이 알약으로만 알린다: 줄을 채우면 이미 고른 것처럼 보이고, 되돌리기 어려운 답을 잘못 누르기 쉽다.
struct RecommendedPill: View {
    var body: some View {
        Text("추천").font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink)
            .padding(.horizontal, 8).frame(height: 18)
            .background(CE.chipFill, in: CECapsule())
            .fixedSize()
    }
}

/// 선택지 한 줄: 번호, 이름과 '추천', 설명, 고르면 체크. 고르기 전에는 추천도 같은 면이다.
struct InboxPanelOption: View {
    let option: DecisionOption
    /// 숫자 키로 고를 수 있을 때만.
    let number: Int?
    let recommended: Bool
    let picked: Bool
    let wasLastChoice: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
        let pill = recommended && CE.macClean
        let notes = [recommended && !pill ? String(localized: "추천") : nil, wasLastChoice ? String(localized: "직전 답") : nil,
                     option.needsNote ? String(localized: "메모 필요") : nil].compactMap { $0 }.joined(separator: " · ")
        Button(action: action) {
            HStack(spacing: 12) {
                if let number { InboxKeyCap(text: "\(number)", size: 22, strong: picked && CE.macClean).accessibilityHidden(true) }
                VStack(alignment: .leading, spacing: 2) {
                    let name = Text(option.label).font(.ceSystem(size: 14.5, weight: .semibold)).foregroundStyle(isEnabled || picked ? CE.ink : CE.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    if notes.isEmpty, !pill { name } else {
                        let note = HStack(spacing: 6) {
                            if pill { RecommendedPill() }
                            if !notes.isEmpty { Text(notes).font(.ceSystem(size: 12)).foregroundStyle(CE.ink2) }
                        }
                        // 이름이 길면 꼬리말을 아랫줄로 내린다.
                        ViewThatFits(in: .horizontal) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) { name; note.fixedSize() }
                            VStack(alignment: .leading, spacing: 2) { name; note }
                        }
                    }
                    if let desc = option.desc, !desc.isEmpty {
                        Text(desc).font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                // 자리를 늘 비워 두어 고를 때 글이 다시 꺾이지 않는다.
                Image(systemName: "checkmark").font(.ceSystem(size: 13, weight: .bold))
                    .foregroundStyle(CE.isStandard ? CE.onSelection : CE.accent)
                    .opacity(picked ? 1 : 0)
                    .accessibilityHidden(true)
            }
            .padding(.leading, 12).padding(.trailing, 14).padding(.vertical, 8)
            .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
            .background(fill, in: shape)
            .overlay { if !CE.isStandard, !CE.borderless { shape.strokeBorder(picked ? CE.selectionLine : CE.line, lineWidth: CE.borderWidth) } }
            .contentShape(shape)
            .animation(CEMotion.fade, value: picked)
        }
        .buttonStyle(OptionPressStyle())
        .ceHover($hovering)
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityHint("고른 뒤 아래 확인 버튼을 눌러야 결정이 전달됩니다")
    }

    private var fill: Color {
        if picked { return CE.isStandard ? CE.violet.opacity(0.36) : CE.pickedFill }
        if CE.borderless { return hovering && isEnabled ? CE.optionHover : CE.controlFill }
        return CE.wash.opacity(hovering && isEnabled ? 0.085 : 0.05)
    }
}

/// 펼친 결재에 붙은 자료 한 줄: 제목과 만든 이. 누르면 자료 칸에서 열린다.
struct InboxPanelFileRow: View {
    let title: String?
    let maker: String?
    let action: () -> Void
    @State private var hovering = false
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.row, style: .continuous)
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: "doc.text").font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.ink2)
                Text(title ?? String(localized: "자료 보기")).font(.ceSystem(size: 13.5, weight: .medium)).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.middle)
                if let maker, !maker.isEmpty { Text(maker).font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1).fixedSize() }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(CE.ink3)
            }
            .padding(.horizontal, 12).frame(minHeight: 38)
            .background(CE.borderless ? CE.controlFill : CE.wash.opacity(hovering ? 0.085 : 0.05), in: shape)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .ceHover($hovering)
        .accessibilityLabel(title.map { String(localized: "자료 보기: \($0)") } ?? String(localized: "자료 보기"))
    }
}

/// 접힌 결재 한 줄: 제목과 '추천 · 담당 · 시각'. '열어서 확인할 것'은 왜 따로 있는지를 먼저 적는다.
struct InboxPanelDecisionRow: View {
    let decision: Decision
    let who: String
    /// 오래 기다렸으면 시각 대신 '3시간째 기다림'.
    let waited: String?
    let apart: Bool
    let action: () -> Void

    var body: some View {
        let _ = MinuteClock.shared.minute
        let open = decision.status == "open"
        SidePanelRow(plate: true, action: action) {
            HStack(spacing: 10) {
                mark(open: open).frame(width: apart && open ? 18 : 9)
                VStack(alignment: .leading, spacing: 2) {
                    Text(decision.title).font(.ceSystem(size: 14.5, weight: .semibold)).foregroundStyle(open ? CE.ink : CE.ink2).lineLimit(1)
                    detail(open: open).font(CEFont.secondary).monospacedDigit().lineLimit(1)
                }
            }
        }
    }

    @ViewBuilder private func mark(open: Bool) -> some View {
        if !open {
            Image(systemName: decision.status == "closed" ? "xmark.circle" : "checkmark.circle.fill").font(.ceSystem(size: 13, weight: .semibold))
                .foregroundStyle(decision.status == "closed" ? CE.ink3 : CE.success).accessibilityHidden(true)
        } else if apart {
            Image(systemName: decision.isToolPermission ? "terminal" : decision.kind == "usage_limit" ? "gauge.with.dots.needle.67percent" : "exclamationmark.triangle")
                .font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.attention).accessibilityHidden(true)
        } else { StatusDot(tone: .attention, size: 7) }
    }

    private func detail(open: Bool) -> Text {
        let time = open ? decision.createdAt : decision.answeredAt ?? decision.closedAt ?? decision.createdAt
        let tail = [who, open && waited != nil ? nil : relativeTime(time)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        let head: String?
        if !open {
            head = decision.status == "closed" ? InlineDecisionText.closed : InlineDecisionText.answered(decision.answerLabel ?? InlineDecisionText.memoOnly)
        } else if apart {
            head = decisionKindLabel(decision) ?? String(localized: "되돌리기 어려움")
        } else {
            head = decision.options.first { $0.k == decision.rec }.map { String(localized: "추천: \($0.label)") }
        }
        var line = Text(verbatim: "")
        if let head { line = Text(verbatim: head).foregroundStyle(open && apart ? CE.attention : CE.ink2) + Text(verbatim: tail.isEmpty ? "" : " · ").foregroundStyle(CE.ink2) }
        line = line + Text(verbatim: tail).foregroundStyle(CE.ink2)
        if open, let waited { line = line + Text(verbatim: tail.isEmpty ? waited : " · \(waited)").foregroundStyle(CE.attention) }
        return line
    }
}

/// '결재한 항목 14 ›'. 누르면 그 아래로 펼친다.
struct InboxPanelDoneHead: View {
    let count: Int
    let expanded: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text("결재한 항목 \(count)").font(.ceSystem(size: 13, weight: .medium)).monospacedDigit()
                Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)).rotationEffect(.degrees(expanded ? 90 : 0))
            }
            .foregroundStyle(CE.ink2)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(expanded ? String(localized: "펼쳐짐") : String(localized: "접힘"))
    }
}
