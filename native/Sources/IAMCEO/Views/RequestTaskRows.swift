import SwiftUI

// 0.5.1 시킨 일 하나에 한 줄. 진행 중 목록(iPhone 아잉이 화면, Mac 비서 칸과 시트)에서만 쓴다.
// 글꼴·색·그림은 목록의 줄(RequestBoardRow)과 같다. 왼쪽 그림이 상태를 말한다: 점선 원은 아직, 반 찬 원은 하는 중, 체크는 끝, 느낌표는 못 함.
// 하는 중과 못 함만 이름 아래에 누구·까닭을 적는다.

/// 화면 글자 한곳(시험이 같은 함수를 부른다).
enum RequestTaskText {
    static func doing(_ who: String) -> String { String(localized: "하는 중 · \(who)") }
    static func failed(_ why: String?) -> String { why.map { String(localized: "못 함 · \($0)") } ?? RequestItemsText.state(.notDone) }
    static func crew(_ first: String, others: Int) -> String { others > 0 ? String(localized: "\(first) 외 \(others)") : first }
    /// 접은 줄. 숨은 것이 모두 끝난 일이면 그렇게 말하고, 아니면 얼마나 끝났는지 함께 적는다: '4개 더 보기 · 8가지 중 2 끝'. `all` 은 이 요청의 모든 줄.
    static func more(_ hidden: [RequestTaskRow], of all: [RequestTaskRow]) -> String {
        if hidden.allSatisfy({ $0.state == .done }) { return String(localized: "끝난 일 \(hidden.count)개 보기") }
        let more = String(localized: "\(hidden.count)개 더 보기"), done = all.filter { $0.state == .done }.count
        return done == 0 ? more : more + " · " + RequestItemsText.count(total: all.filter { !$0.isRest }.count, done: done)
    }
    /// 아무도 하고 있지 않을 때 일 줄 아래에 적는 단계: 'PM 확인', '마무리 중 · 결제 화면'. 다 끝났는데 진행 중에 남은 까닭을 말한다. 말할 단계가 아니면 nil.
    static func stage(_ request: OwnerRequest, rows: [RequestTaskRow]) -> String? {
        guard !rows.contains(where: { if case .doing = $0.state { true } else { false } }) else { return nil }
        switch request.stage {
        case .received, .accepted, .assigned, .reported:
            return [RequestBoardText.stage(request.stage), request.links.isEmpty ? nil : RequestBoardText.assignee(request)].compactMap { $0 }.joined(separator: " · ")
        case .inProgress, .blocked, .done, .dropped, .unknown: return nil
        }
    }
    static func left(_ count: Int) -> String { String(localized: "남은 일 \(count)개") }
    static func leftMore(_ count: Int) -> String { String(localized: "남은 일 \(count)개 더") }
    static var rest: String { String(localized: "더 확인할 말이 남았어요") }

    /// 이름 아래의 둘째 줄.
    static func note(_ row: RequestTaskRow) -> String? {
        switch row.state {
        case .waiting, .done: nil
        case .doing(let who): doing(who)
        case .failed(let why): failed(why)
        }
    }
    /// 읽어 주기: '이름, 하는 중, 결제 화면'.
    static func spoken(_ row: RequestTaskRow) -> String {
        if row.isRest { return row.name }
        let parts: [String?] = switch row.state {
        case .waiting: [RequestItemsText.state(.open)]
        case .doing(let who): [String(localized: "하는 중"), who]
        case .done: [RequestItemsText.state(.done)]
        case .failed(let why): [RequestItemsText.state(.notDone), why]
        }
        return ([row.name] + parts.compactMap { $0 }).joined(separator: ", ")
    }
    /// 한 요청의 일을 한 번에 읽어 주는 글: 단계, 셈, 걸린 시간, 막힌 까닭, 그리고 보이는 줄마다 하나.
    static func spoken(_ request: OwnerRequest, rows: [RequestTaskRow], now: Date) -> String {
        let differs: String? = if case .differs(let count)? = request.itemsLine { RequestItemsText.differs(count) } else { nil }
        return ([RequestBoardText.stage(request.stage), request.taskCounts.map { RequestItemsText.spokenCount(total: $0.total, done: $0.done) },
                 RequestBoardText.elapsed(request, now: now), differs, RequestBoardText.closeLine(request), RequestBoardText.amended(request)].compactMap { $0 } + rows.map(spoken))
            .joined(separator: ". ")
    }
}

extension RequestTaskRow {
    var mark: StatusMarkKind {
        switch state { case .waiting: .waiting; case .doing: .progress(0.5); case .done: .fresh; case .failed: .blocked }
    }
    fileprivate var hasFailed: Bool { if case .failed = state { true } else { false } }
}

/// 한 요청의 일 줄들. 누르는 일은 밖(목록의 줄)이 맡는다.
struct RequestTaskRows<Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let rows: [RequestTaskRow]
    /// 이름과 까닭을 줄이지 않는다(펼친 줄).
    var full = false
    /// 첫 줄 오른쪽의 시간과 펼침 표시.
    @ViewBuilder let trailing: Trailing

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(rows) { line($0, first: $0.id == rows.first?.id).transition(.opacity) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // 첫 줄은 자리만 비워 두고 진짜는 여기 한 번 그린다. 차례가 바뀌어도 시간과 펼침 표시는 제자리에 있다.
        .overlay(alignment: .topTrailing) {
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Text(verbatim: " ").font(CEFont.rowTitle)
                trailing
            }
        }
        .multilineTextAlignment(.leading)
    }

    private func line(_ row: RequestTaskRow, first: Bool) -> some View {
        HStack(alignment: .top, spacing: 12) {
            StatusMark(kind: row.mark)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(row.name).font(CEFont.rowTitle).foregroundStyle(row.state == .done || row.isRest ? CE.ink2 : CE.ink)
                        .lineLimit(full ? nil : 2)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if first { trailing.hidden() }
                }
                if let note = RequestTaskText.note(row) {
                    Text(note).font(CEFont.secondary).foregroundStyle(row.hasFailed ? CE.danger : CE.ink2)
                        .lineLimit(full ? nil : typeSize.isAccessibilitySize ? 3 : row.hasFailed ? 2 : 1)
                        .fixedSize(horizontal: false, vertical: true)
                        .transition(.opacity)
                }
            }
        }
    }
}

/// '4개 더 보기 · 8가지 중 2 끝' · '끝난 일 3개 보기' · '접기'. 누를 자리는 iPhone 44, Mac 28.
struct RequestTaskFoldButton: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    /// RequestTaskText.more.
    let title: String
    let open: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Text(open ? RequestBoardText.collapse : title).monospacedDigit().multilineTextAlignment(.leading)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Image(systemName: "chevron.down").font(.ceSystem(size: isMac ? 10 : 11, weight: .semibold)).foregroundStyle(CE.ink3)
                    .rotationEffect(.degrees(open ? 180 : 0))
            }
            .font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2)
            .frame(minHeight: isMac ? 28 : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(open ? RequestBoardText.collapse : title)
        .accessibilityAddTraits(.isButton)
    }
}

/// 바뀐 줄을 부드럽게 넘긴다. 직원이 턴 사이에 잠깐 쉬는 동안은 '하는 중'을 붙들어 목록이 들썩이지 않는다(RequestTaskRow.steady).
/// 일이 하나인 요청은 늘 빈 목록이라 아무 일도 하지 않는다.
struct RequestTaskHold<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let rows: [RequestTaskRow]
    @ViewBuilder let content: ([RequestTaskRow]) -> Content
    @State private var shown: [RequestTaskRow]?

    private static var pause: Duration { .milliseconds(1500) }

    var body: some View {
        content(shown ?? rows)
            .task(id: rows) {
                guard let before = shown else { shown = rows; return }
                let next = RequestTaskRow.carry(rows, after: before), calm = RequestTaskRow.steady(next, after: before)
                show(calm)
                guard calm != next else { return }
                do { try await Task.sleep(for: Self.pause) } catch { return }
                show(next)
            }
            // 가려진 동안의 바뀜은 다시 보일 때 움직임 없이 놓인다.
            .onDisappear { shown = nil }
    }
    private func show(_ next: [RequestTaskRow]) {
        guard shown != next else { return }
        withAnimation(CEMotion.use(CEMotion.change, reduce: reduceMotion)) { shown = next }
    }
}
