import SwiftUI

// 0.5.1 목록의 줄(RequestBoardLine)에 쓰는 글과, 펼쳤을 때의 '함께 시킨 일'.
// 하나만 시킨 요청의 글은 전과 같은 RequestBoardText 가 갖는다. 보류만 여기 것을 쓴다.

/// 화면 글자 한곳(시험이 같은 함수를 부른다).
enum RequestTaskText {
    static var together: String { String(localized: "함께 시킨 일") }
    static var rest: String { String(localized: "더 확인할 말이 남았어요") }
    static func left(_ count: Int) -> String { String(localized: "남은 일 \(count)개") }
    static func leftMore(_ count: Int) -> String { String(localized: "남은 일 \(count)개 더") }
    static func doing(_ who: String) -> String { String(localized: "하는 중 · \(who)") }
    /// '결제 화면', 둘이면 '결제 화면 외 1'. 이름을 모르면 닫힌 팀장이다.
    static func crew(_ names: [String]) -> String? {
        guard let first = names.first else { return nil }
        let lead = first.isEmpty ? RequestBoardText.closedLead : first
        return names.count > 1 ? String(localized: "\(lead) 외 \(names.count - 1)") : lead
    }

    // MARK: 줄의 조각

    /// 첫째 줄.
    static func name(_ line: RequestBoardLine) -> String {
        switch line.part {
        case .whole, .rest: return line.request.summary
        case .task(let task): return RequestItemsText.itemName(task.text)
        case .loose(let block):
            // 막혔을 수 있는 일의 이름을 둘까지.
            let names = block.taskIds.compactMap { id in line.request.tasks?.first { $0.id == id } }.prefix(2).map { RequestItemsText.itemName($0.text) }
            guard !names.isEmpty else { return line.request.summary }
            let more = block.taskIds.count - names.count, list = names.joined(separator: ", ")
            return more > 0 ? String(localized: "\(list) 외 \(more)") : list
        }
    }
    /// 상태 한 마디(읽어 주기, 꼬리표, '함께 시킨 일').
    static func status(_ line: RequestBoardLine) -> String {
        switch line.status {
        case .step(let stage): RequestBoardText.stage(stage)
        case .doing: String(localized: "하는 중")
        case .blocked: RequestBoardText.stage(.blocked)
        case .failed: RequestItemsText.state(.notDone)
        case .held: RequestBoardText.sectionHeld
        case .done, .toldDone, .unconfirmed: RequestBoardText.stage(.done)
        case .cancelled: RequestBoardText.stage(.dropped)
        }
    }
    /// 담당.
    static func who(_ line: RequestBoardLine) -> String? {
        switch line.part {
        case .whole: RequestBoardText.assignee(line.request)
        case .rest: nil
        case .loose(let block): text(block.by)
        case .task(let task):
            line.status == .doing ? crew(line.doers) : crew(task.members.map(\.name)) ?? (line.section == .blocked ? text(task.blocked?.by) : nil)
        }
    }
    /// 상태와 담당 말고 더 할 말: 결과 한 줄, 보류의 이유, 어느 일이 막혔는지.
    static func detail(_ line: RequestBoardLine) -> String? {
        switch line.part {
        case .rest: return rest
        case .loose(let block):
            return switch block.taskIds.count {
            case 0: String(localized: "어느 일이 막혔는지 아직 몰라요")
            case 1: String(localized: "이 일이 막혔을 수 있어요")
            default: String(localized: "이 중 하나가 막혔어요")
            }
        case .whole, .task: break
        }
        let close = RequestBoardText.closeText(line.request).flatMap(text)
        switch line.status {
        case .held: return line.hold.map { hold($0, doers: line.doers) }
        case .done: return line.isPart ? text(line.task?.note) : close
        case .toldDone: return [String(localized: "PM이 끝났다고 했어요"), close].compactMap { $0 }.joined(separator: " · ")
        case .unconfirmed: return String(localized: "확인된 결과가 없어요")
        case .cancelled: return close
        case .step, .doing, .blocked, .failed: return nil
        }
    }
    /// 막힌 까닭, 못 한 까닭. 막힌 채 보류한 일도 까닭이 숨지 않는다.
    static func reason(_ line: RequestBoardLine) -> String? {
        let why: String? = switch line.status {
        case .held: line.hold?.blocked?.why
        case .blocked where line.part == .whole: RequestBoardText.closeText(line.request)
        case .blocked: line.looseBlock?.why ?? line.task?.blocked?.why
        case .failed: line.task?.blocked?.why ?? line.task?.why
        case .step, .doing, .done, .toldDone, .unconfirmed, .cancelled: nil
        }
        return why.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// 둘째 줄. 절 제목이 말하는 상태는 되풀이하지 않는다. `doing`: 하는 이가 적어 둔 '지금 하는 일'(AppStore.doing).
    static func note(_ line: RequestBoardLine, doing: String? = nil) -> String {
        if line.part == .whole, line.status != .held { return RequestBoardText.line(line.request, doing: doing) }
        if line.part == .rest { return rest }
        let who = who(line), detail = detail(line)
        let parts: [String?] = switch line.status {
        case .step(.received), .step(.accepted): [status(line)]
        case .step(.assigned), .step(.reported): [status(line), who]
        case .step: [who ?? status(line)]
        case .doing: [who, doing]
        case .blocked: line.looseBlock == nil ? [who] : [detail, who]
        case .failed: [status(line), who]
        case .held, .toldDone, .unconfirmed: [detail]
        case .done: [who, detail]
        case .cancelled: [status(line), detail]
        }
        return parts.compactMap { $0 }.joined(separator: " · ")
    }

    /// 보류의 이유. 이유가 앞, 정해진 말이 뒤다. `doers`: 보류했는데 아직 그 일을 붙들고 있는 이.
    static func hold(_ hold: RequestHold, doers: [String] = []) -> String {
        [text(hold.text), crew(doers).map { String(localized: "아직 하던 일이 안 멈췄어요 · \($0)") } ?? until(hold)].compactMap { $0 }.joined(separator: " · ")
    }
    private static func until(_ hold: RequestHold) -> String {
        switch hold.by {
        case .owner: return String(localized: "나중에 하기로 했어요")
        case .after: if let name = text(hold.after) { return String(localized: "\(name)의 일이 끝나면 시작해요") }
        case .until:
            if let date = hold.until.flatMap(day) {
                let day = appFormatted(date, ko: "M월 d일", en: "MMMd")
                return String(localized: "\(day)까지 기다려요")
            }
            if let date = parseISODate(hold.until) {
                let time = appFormatted(date, ko: "M월 d일 HH:mm", en: "MMMdjmm")
                return String(localized: "\(time)에 시작해요")
            }
        case .wait: break
        }
        return String(localized: "기다리는 중")
    }
    /// 'YYYY-MM-DD' 면 이 기기의 그날.
    private static func day(_ value: String) -> Date? {
        guard value.wholeMatch(of: #/[0-9]{4}-[0-9]{2}-[0-9]{2}/#) != nil else { return nil }
        let parts = value.split(separator: "-").compactMap { Int($0) }
        return Calendar(identifier: .gregorian).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    /// 오른쪽의 시간: 열린 일은 'n분째', 끝난 일은 끝난 때.
    static func age(_ line: RequestBoardLine, now: Date) -> String {
        if line.part == .whole, line.status != .held { return RequestBoardText.age(line.request, now: now) }
        return line.section.isEnded ? relativeTime(line.since, now: now) : RelativeTimeStyle.waiting.text(line.since, now: now)
    }

    /// 읽어 주기. 줄마다 한 번에 '이름, 상태, 담당, 시간, 까닭'.
    static func spoken(_ line: RequestBoardLine, doing: String? = nil, now: Date) -> String {
        let fresh = line.section == .fresh ? RequestBoardText.sectionFresh : nil
        if line.part == .whole, line.status != .held {
            return [fresh, RequestBoardText.accessibility(line.request, now: now), doing].compactMap { $0 }.joined(separator: ". ")
        }
        return [fresh, name(line), status(line), who(line), age(line, now: now), detail(line), reason(line)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }
    /// '함께 시킨 일'에서 이름 옆의 상태.
    static func state(_ line: RequestBoardLine) -> String {
        line.status == .doing ? who(line).map(doing) ?? status(line) : status(line)
    }

    private static func text(_ value: String?) -> String? {
        let line = plainOneLine(value ?? "")
        return line.isEmpty ? nil : line
    }
}

/// 펼쳤을 때 같은 요청의 다른 일. 이름과 상태만 있고 누를 수 없다.
struct RequestTaskRows: View {
    @Environment(\.sidePanel) private var panel
    let rows: [RequestBoardLine]
    /// 요청판의 펼친 내용과 같은 크기: Mac 시트만 작다.
    private var small: Bool { isMac && panel == nil }

    var body: some View {
        VStack(alignment: .leading, spacing: small ? 6 : 8) {
            Text(RequestTaskText.together).font(small ? CEFont.caption.weight(.semibold) : CEFont.secondary).foregroundStyle(small ? CE.ink3 : CE.ink2)
                .accessibilityAddTraits(.isHeader)
            ForEach(rows) { row in
                let name = Text(RequestTaskText.name(row)).font(small ? CEFont.meta : CEFont.body).foregroundStyle(CE.ink)
                let state = Text(RequestTaskText.state(row)).font(small ? CEFont.caption : CEFont.secondary).foregroundStyle(CE.ink2)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .firstTextBaseline, spacing: 10) { name.lineLimit(1); Spacer(minLength: 0); state.lineLimit(1) }
                    VStack(alignment: .leading, spacing: 2) {
                        name.fixedSize(horizontal: false, vertical: true)
                        state.fixedSize(horizontal: false, vertical: true)
                    }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel([RequestTaskText.name(row), RequestTaskText.state(row)].joined(separator: ", "))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 직원이 턴 사이에 잠깐 쉬는 동안은 '하는 중'을 붙들어 줄이 들썩이지 않는다(RequestBoardLine.steady).
struct RequestLineHold<Content: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let line: RequestBoardLine
    @ViewBuilder let content: (RequestBoardLine) -> Content
    @State private var kept: [String] = []

    private static var pause: Duration { .milliseconds(1500) }

    var body: some View {
        content(line.doers.isEmpty ? line.steady(kept) : line)
            .task(id: line.doers) {
                guard line.doers.isEmpty else { kept = line.doers; return }
                guard !kept.isEmpty else { return }
                do { try await Task.sleep(for: Self.pause) } catch { return }
                withAnimation(CEMotion.use(CEMotion.change, reduce: reduceMotion)) { kept = [] }
            }
            // 가려진 동안의 바뀜은 다시 보일 때 움직임 없이 놓인다.
            .onDisappear { kept = [] }
    }
}
