import SwiftUI

// MARK: - 0.3.5 요청 항목 (시키신 일의 목록, 보내신 글과의 비교)
//
// 비서가 PM 에게 넘긴 요청 하나에서 대표가 시킨 일을 하나씩 세워, 하신 말과 결과를 나란히 보인다.
// - iPhone: 요청 카드의 '4가지 중 3 끝' 줄과 결재 카드의 '보기'가 시트로 연다. 요청판에서 펼친 줄에도 같은 목록이 있다.
// - Mac: 요청판에서 그 요청 줄을 펼친 자리.
// 항목을 모르는 서버(capabilities.requestItems 없음)나 서버가 셈을 싣지 않은 요청에는 아무것도 그리지 않는다.
// 항목 id·검사·거절 같은 안쪽 말은 화면에 쓰지 않는다.

/// 화면 글자 한곳(시험이 같은 함수를 부른다).
enum RequestItemsText {
    static var title: String { String(localized: "시키신 일") }
    static var loading: String { String(localized: "불러오는 중") }
    static var loadFailed: String { String(localized: "목록을 불러오지 못했습니다.") }
    static var ownerWords: String { String(localized: "하신 말") }
    static var result: String { String(localized: "결과") }
    static var toOriginal: String { String(localized: "원문으로 가기") }
    static var checkedByPM: String { String(localized: "PM이 확인") }
    static var view: String { String(localized: "보기") }
    static var comparison: String { String(localized: "보내신 글과 비교") }
    static var was: String { String(localized: "원래") }
    static var now: String { String(localized: "지금") }
    static var notInYours: String { String(localized: "보내신 글에 없던 문장이에요") }
    static var missing: String { String(localized: "빠졌어요") }
    static func skipped(_ count: Int) -> String { String(localized: "넘어간 말 \(count)") }
    static func moreDiffs(_ count: Int) -> String { String(localized: "\(count)곳 더 보기") }
    static func page(_ number: Int) -> String { String(localized: "\(number)쪽") }
    static func askedToChange(_ words: String) -> String { String(localized: "바꾸라고 하신 말: \(words)") }

    /// '4가지 중 3 끝'.
    static func count(total: Int, done: Int) -> String { String(localized: "\(total)가지 중 \(done) 끝") }
    /// 읽어 주는 셈: '네 가지 중 세 가지 끝'.
    static func spokenCount(total: Int, done: Int) -> String {
        done == 0 ? String(localized: "\(number(total)) 가지 중 끝난 것 없음") : String(localized: "\(number(total)) 가지 중 \(number(done)) 가지 끝")
    }

    static func differs(_ count: Int) -> String {
        count == 1 ? String(localized: "보내신 글과 한 곳 달라요") : String(localized: "보내신 글과 \(number(count)) 곳 달라요")
    }

    /// 요청 카드에 더하는 한 줄('보기'는 화면이 붙인다).
    static func line(_ line: RequestItemsLine) -> String {
        switch line {
        case .differs(let count): return differs(count)
        case .notDone(let count, let notes):
            let why = notes.map(plainOneLine).joined(separator: " · ")
            return why.isEmpty ? String(localized: "\(count)가지는 못 했어요") : String(localized: "\(count)가지는 못 했어요: \(why)")
        case .left(let names, let more):
            let list = names.map(itemName).joined(separator: ", ")
            return String(localized: "남은 것: \(more > 0 ? String(localized: "\(list) 외 \(more)") : list)")
        }
    }

    static func state(_ state: RequestItemState) -> String {
        switch state {
        case .done: String(localized: "request.item.done", defaultValue: "완료")
        case .answered: String(localized: "request.item.answered", defaultValue: "답함")
        case .notDone: String(localized: "못 함")
        case .open, .unknown: String(localized: "request.item.open", defaultValue: "대기")
        }
    }
    /// 이름 옆의 상태: '완료', '완료 · PM이 확인', '못 함 · 메일 연결'(못 한 것만 누구인지 함께).
    static func stateLine(_ item: RequestItem) -> String {
        [state(item.state), item.via == "pm" && item.state != .open && item.state != .unknown ? checkedByPM : nil,
         item.state == .notDone && !item.members.isEmpty ? item.members.joined(separator: ", ") : nil].compactMap { $0 }.joined(separator: " · ")
    }
    static func name(_ item: RequestItem) -> String {
        let name = itemName(item.text)
        return name.isEmpty ? plainOneLine(item.quote ?? "") : name
    }
    /// 항목 이름 한 줄. 서버가 지은 첨부 이름('첨부한 그림 1')은 화면 언어로 바꾼다.
    static func itemName(_ text: String) -> String {
        let name = plainOneLine(text)
        guard let made = name.wholeMatch(of: #/첨부한 (그림|파일) ([0-9]{1,4})/#), let number = Int(made.2) else { return name }
        return made.1 == "그림" ? String(localized: "첨부한 그림 \(number)") : String(localized: "첨부한 파일 \(number)")
    }
    /// 넘어간 말의 까닭. 요청을 취소할 때 서버가 적은 것은 화면 언어로 바꾼다.
    static func skippedNote(_ note: String) -> String { note == "요청을 취소함" ? String(localized: "요청을 취소함") : note }
    /// 결과 자료의 이름. 이름을 아직 모르고 적힌 결과가 자료 id 뿐이면 id 대신 '자료 보기'.
    static func fileName(title: String?, answer: String?, file: String) -> String {
        if let title, !title.isEmpty { return title }
        return answer.flatMap { $0 == file ? nil : $0 } ?? String(localized: "자료 보기")
    }
    /// 결과 칸의 글: 어디를 보면 되는지, 없으면 답. 못 한 것의 note 는 까닭이라 따로 보인다.
    static func resultText(_ item: RequestItem) -> String? {
        guard item.state != .notDone else { return nil }
        return [item.ref, item.note].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
    }
    static func why(_ item: RequestItem) -> String? {
        guard item.state == .notDone, let note = item.note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty else { return nil }
        return note
    }
    /// 줄에 보인 까닭(`shown`)이 잘린 것이면 전문.
    static func fullWhy(_ item: RequestItem, shown: String?) -> String? {
        why(item).flatMap { plainOneLine($0).count > plainOneLine(shown ?? "").count ? $0 : nil }
    }
    /// 읽어 주기: '이름, 상태, 까닭'.
    static func accessibility(_ item: RequestItem) -> String { [name(item), stateLine(item), why(item)].compactMap { $0 }.joined(separator: ", ") }

    static func verdict(_ check: RequestTextCheck) -> String {
        switch check.compared {
        case .same: return String(localized: "같아요")
        case .different: return differs(check.unasked > 0 ? check.unasked : max(1, check.diffs.count))
        case .unknown:
            return check.reason == "few_letters" ? String(localized: "장표는 글자를 못 견줬어요") : String(localized: "글자를 못 견줬어요")
        }
    }

    /// 가지·곳 앞의 수. 한국어는 한·두·세…(열까지), 그 밖과 영어는 숫자.
    static func number(_ count: Int) -> String {
        let words = "한|두|세|네|다섯|여섯|일곱|여덟|아홉|열".split(separator: "|").map(String.init)
        return appUsesParticles && words.indices.contains(count - 1) ? words[count - 1] : "\(count)"
    }
}

extension AppStore {
    /// 항목을 모르는 서버에서는 요청의 항목 칸을 없는 것으로 다룬다(카드·요청판이 0.3.4 그대로다).
    func shownRequest(_ request: OwnerRequest) -> OwnerRequest { serverRequestItems ? request : request.withoutItems }
}

// MARK: - 요청 카드의 한 줄

/// 카드에 더하는 한 줄의 글. 다른 곳이면 끝에 '보기'를 강조색으로 붙인다. `count` 를 주면 그 셈을 앞에 진하게 둔다.
struct RequestItemsLineLabel: View {
    let line: RequestItemsLine?
    var count: RequestItemCounts? = nil

    var body: some View {
        Text(text).monospacedDigit().multilineTextAlignment(.leading)
    }
    private var text: AttributedString {
        var out = AttributedString()
        if let count {
            var head = AttributedString(RequestItemsText.count(total: count.total, done: count.done))
            head.foregroundColor = CE.ink
            out.append(head)
        }
        guard let line else { return out }
        var words = AttributedString((count == nil ? "" : " · ") + RequestItemsText.line(line))
        words.foregroundColor = CE.ink2
        out.append(words)
        if case .differs = line {
            var view = AttributedString(" · ")
            view.foregroundColor = CE.ink3
            var link = AttributedString(RequestItemsText.view)
            link.foregroundColor = CE.accent
            view.append(link)
            out.append(view)
        }
        return out
    }
}

/// 결재 카드의 한 줄: '보내신 글과 두 곳 달라요 · 보기'. 같거나 견주지 못했으면 아무것도 그리지 않는다.
struct DecisionTextCheckLine: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let decision: Decision
    /// 시트 안에서는 그 시트를 먼저 닫아야 목록을 열 수 있다. nil 이면 바로 연다.
    var onView: ((String) -> Void)? = nil

    static func diffs(_ decision: Decision, on server: Bool) -> Int? {
        guard server, let check = decision.textCheck, check.compared, check.diffs > 0 else { return nil }
        return check.diffs
    }

    var body: some View {
        if let diffs = Self.diffs(decision, on: store.serverRequestItems) {
            if let request = decision.textCheck?.requestId, !request.isEmpty {
                Button { if let onView { onView(request) } else { router.openRequestItems(projectID: decision.projectId, requestID: request) } } label: {
                    RequestItemsLineLabel(line: .differs(diffs)).fixedSize(horizontal: false, vertical: true).quietHitArea()
                }
                .buttonStyle(.plain)
                .font(isMac ? CEFont.secondary : .footnote)
                .layoutProbe("decision.textCheck.\(decision.id)")
            } else {
                Text(RequestItemsText.differs(diffs)).font(isMac ? CEFont.secondary : .footnote).foregroundStyle(CE.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutProbe("decision.textCheck.\(decision.id)")
            }
        }
    }
}

// MARK: - 목록

/// 항목 목록을 읽어 그린다(시트와 요청판에서 펼친 줄이 같이 쓴다). 요청판을 다시 읽을 때 같은 계기로 다시 읽는다.
struct RequestItemsList: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let projectID: String
    let requestID: String
    @Environment(\.sidePanel) private var side
    /// 요청판의 펼친 줄 안이면 '시키신 일' 머리를 붙인다(시트는 제목이 이미 말한다).
    var titled = true
    /// 요청판에서 여럿 시킨 요청의 줄을 펼쳤을 때, 그 요청의 모든 일. 목록이 오기 전에 대신 보이고(비었으면 '불러오는 중'), 온 뒤에는 상태와 목록에 없는 일을 여기서 더한다:
    /// 목록의 줄과 펼친 내용이 다른 말을 하지 않는다. 다른 화면은 주지 않는다.
    var tasks: [RequestBoardLine] = []
    /// 펼친 줄의 일. 하신 말과 결과가 맨 앞에 오고, 나머지는 '함께 시킨 일' 아래에 둔다.
    var own: String? = nil
    @State private var panel = RequestItemsPanel()
    @State private var retry = 0

    var body: some View {
        Group {
            if let result = panel.result {
                RequestItemsContent(result: result.adding(tasks.compactMap(\.task)), titled: titled, tasks: tasks, own: own, fileTitle: { store.file(id: $0)?.title }) { go($0) }
            } else if let error = panel.error {
                VStack(alignment: .leading, spacing: 12) {
                    if !tasks.isEmpty { waiting }
                    InlineNotice(tone: .attention, title: RequestItemsText.loadFailed, detail: error, actionTitle: String(localized: "다시 시도"),
                                 action: { retry += 1 }, wrapsAction: true)
                }
            } else if !tasks.isEmpty {
                waiting
            } else if store.connectionStatus != .connected {
                Text("연결되면 불러옵니다").font(CEFont.secondary).foregroundStyle(CE.ink2).frame(minHeight: 28)
            } else {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(RequestItemsText.loading).font(CEFont.secondary).foregroundStyle(CE.ink2)
                }
                .frame(minHeight: 28)
                .accessibilityElement(children: .combine)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task(id: "\(projectID)|\(requestID)|\(store.requestBoardReloadKey ?? "-")|\(store.connectionStatus == .connected)|\(retry)") {
            guard let api = store.api, store.connectionStatus == .connected else { return }
            await panel.load(api, projectID: projectID, requestID: requestID)
        }
    }

    private var waiting: some View { RequestTaskRows(rows: tasks.filter { $0.id != own }) }

    private func go(_ target: RequestItemsTarget) {
        router.leaveRequestItems()
        switch target {
        case .message(let id): store.openRequestJump(.ownerMessage(id), router: router)
        case .decision(let id): router.openDecision(id)
        case .file(let id): router.openFile(id, from: side)
        }
    }
}

/// 목록에서 갈 수 있는 곳.
enum RequestItemsTarget: Equatable { case message(String), decision(String), file(String) }

/// 읽은 목록 하나. 줄 사이는 빈틈으로만 나눈다(요청판의 판 안에서도, 시트에서도 같은 모양).
struct RequestItemsContent: View {
    let result: RequestItemsResult
    var titled = true
    /// 요청판에서 펼친 요청의 모든 일. 답이 없는 일의 상태를 여기서 읽는다. 비어 있으면 전과 같다.
    var tasks: [RequestBoardLine] = []
    /// 펼친 줄의 일. 이름은 줄에 이미 있어 하신 말과 결과만 맨 앞에 둔다.
    var own: String? = nil
    var fileTitle: (String) -> String? = { _ in nil }
    let onGo: (RequestItemsTarget) -> Void
    @State private var opened: Set<String> = []
    @State private var showsSkipped = false
    @State private var allDiffs: Set<Int> = []
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var fold: Animation { CEMotion.use(CEMotion.fold, reduce: isMac && reduceMotion) }

    private var small: Font { isMac ? CEFont.caption : CEFont.secondary }
    private var plain: Font { isMac ? CEFont.meta : CEFont.body }
    private var plainLeading: CGFloat { isMac ? CELeading.meta : CELeading.body }
    /// 처음에 보이는 다른 곳의 수.
    private static let shownDiffs = 5

    var body: some View {
        VStack(alignment: .leading, spacing: isMac ? 12 : 16) {
            if let item = result.items.first(where: { $0.id == own }) {
                let why = RequestItemsText.fullWhy(item, shown: tasks.first { $0.id == own }.flatMap(RequestTaskText.reason))
                if why != nil || hasWords(item) {
                    VStack(alignment: .leading, spacing: isMac ? 4 : 5) {
                        if let why { reason(why) }
                        words(item)
                    }
                    .layoutProbe("request.item.\(item.id)")
                }
            }
            head
            ForEach(result.items.filter { $0.id != own }) { row($0) }
            if !result.skipped.isEmpty { skipped }
            if !result.texts.isEmpty { comparison }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var head: some View {
        let total = result.items.count, titled = titled || !tasks.isEmpty
        let count = tasks.isEmpty && total > 1 ? RequestItemsText.count(total: total, done: result.doneCount) : nil
        if titled || count != nil {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if titled { Text(tasks.isEmpty ? RequestItemsText.title : RequestTaskText.together).font(small.weight(isMac ? .semibold : .regular)).foregroundStyle(isMac ? CE.ink3 : CE.ink2) }
                if let count { Text(count).font(small).monospacedDigit().foregroundStyle(CE.ink2) }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel([titled ? tasks.isEmpty ? RequestItemsText.title : RequestTaskText.together : nil, count == nil ? nil : RequestItemsText.spokenCount(total: total, done: result.doneCount)]
                .compactMap { $0 }.joined(separator: ", "))
            .accessibilityAddTraits(.isHeader)
        }
    }

    // MARK: 줄

    private func row(_ item: RequestItem) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: isMac ? 7 : 9) {
            stateIcon(item)
            VStack(alignment: .leading, spacing: isMac ? 4 : 5) {
                VStack(alignment: .leading, spacing: 2) {
                    title(item)
                    if let why = RequestItemsText.why(item) { reason(why) }
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(open(item).map { [RequestItemsText.name(item), RequestTaskText.state($0), RequestItemsText.why(item)].compactMap { $0 }.joined(separator: ", ") } ?? RequestItemsText.accessibility(item))
                words(item)
            }
        }
        .layoutProbe("request.item.\(item.id)")
    }

    private func reason(_ why: String) -> some View {
        Text(why).font(plain).foregroundStyle(CE.ink2).lineSpacing(plainLeading).fixedSize(horizontal: false, vertical: true)
    }

    /// 하신 말과 결과, 원문으로 가기.
    @ViewBuilder private func words(_ item: RequestItem) -> some View {
        pairs(item)
        if opened.contains(item.id) || (item.quote ?? "").isEmpty, let source = item.source {
            link(RequestItemsText.toOriginal) {
                switch source {
                case .message(let id): onGo(.message(id))
                case .decision(let id): onGo(.decision(id))
                }
            }
        }
    }
    private func hasWords(_ item: RequestItem) -> Bool {
        !(item.quote ?? "").isEmpty || item.source != nil || item.refFileId != nil || RequestItemsText.resultText(item) != nil
    }

    /// 답이 없는 일이나 못 한 채 미룬 일이면 목록의 줄. 막힘·보류·하는 중은 줄만 안다.
    static func open(_ item: RequestItem, in tasks: [RequestBoardLine]) -> RequestBoardLine? {
        tasks.first { $0.id == item.id && ([.open, .unknown].contains(item.state) || (item.state == .notDone && $0.status == .held)) }
    }
    private func open(_ item: RequestItem) -> RequestBoardLine? { Self.open(item, in: tasks) }

    /// 이름과 상태. 한 줄에 다 들어가면 상태를 오른쪽 끝에, 아니면 이름 아래에.
    private func title(_ item: RequestItem) -> some View {
        let name = Text(RequestItemsText.name(item)).font(isMac ? CEFont.secondary.weight(.semibold) : CEFont.rowTitle).foregroundStyle(CE.ink)
        let state = Text(open(item).map(RequestTaskText.state) ?? RequestItemsText.stateLine(item)).font(small).foregroundStyle(item.state == .notDone && open(item) == nil ? CE.danger : CE.ink2)
        return ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: 10) { name.lineLimit(1); Spacer(minLength: 0); state.lineLimit(1) }
            VStack(alignment: .leading, spacing: 2) {
                name.fixedSize(horizontal: false, vertical: true)
                state.fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// 하신 말과 결과를 나란히. 큰 글자에서는 이름표를 글 위에 둔다.
    @ViewBuilder private func pairs(_ item: RequestItem) -> some View {
        let quote = item.quote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let answer = RequestItemsText.resultText(item)
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 4) {
                if !quote.isEmpty { label(RequestItemsText.ownerWords); words(item, quote) }
                if answer != nil || item.refFileId != nil { label(RequestItemsText.result); outcome(item, answer) }
            }
        } else {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 8, verticalSpacing: isMac ? 3 : 4) {
                if !quote.isEmpty { GridRow { label(RequestItemsText.ownerWords); words(item, quote) } }
                if answer != nil || item.refFileId != nil { GridRow { label(RequestItemsText.result); outcome(item, answer) } }
            }
        }
    }

    private func label(_ text: String) -> some View {
        // 두 이름표 가운데 긴 쪽만큼 자리를 잡는다: 하신 말이 없는 항목의 결과도 다른 항목과 같은 자리에서 시작한다.
        ZStack(alignment: .leading) {
            if !typeSize.isAccessibilitySize {
                ForEach([RequestItemsText.ownerWords, RequestItemsText.result], id: \.self) { Text($0).hidden().accessibilityHidden(true) }
            }
            Text(text).foregroundStyle(CE.ink3)
        }
        .font(small).fixedSize()
    }

    /// 하신 말은 두 줄까지. 누르면 전부와 원문으로 가기가 나온다.
    private func words(_ item: RequestItem, _ quote: String) -> some View {
        let open = opened.contains(item.id)
        return Button {
            withAnimation(fold) { if open { opened.remove(item.id) } else { opened.insert(item.id) } }
        } label: {
            Text(quote).font(plain).foregroundStyle(CE.ink2).lineSpacing(plainLeading).multilineTextAlignment(.leading)
                .lineLimit(open ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .quietHitArea(6)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: "\(RequestItemsText.ownerWords): \(quote)"))
        .accessibilityHint(open ? RequestBoardText.collapse : RequestBoardText.expand)
    }

    /// 자료면 바로 열고, 주소면 그 주소로, 아니면 글로 보인다.
    @ViewBuilder private func outcome(_ item: RequestItem, _ answer: String?) -> some View {
        if let file = item.refFileId, !file.isEmpty {
            fileLink(RequestItemsText.fileName(title: fileTitle(file), answer: answer, file: file), file)
        } else if let answer {
            if let url = Self.webURL(answer) {
                Link(destination: url) {
                    Text(answer).font(plain).foregroundStyle(CE.accent).lineLimit(2).truncationMode(.middle).multilineTextAlignment(.leading).quietHitArea(6)
                }
            } else {
                Text(answer).font(plain).foregroundStyle(CE.ink2).lineSpacing(plainLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .textSelection(.enabled)
            }
        }
    }

    static func webURL(_ text: String) -> URL? {
        guard !text.contains(where: \.isWhitespace), let url = URL(string: text), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else { return nil }
        return url
    }

    private func fileLink(_ title: String, _ id: String) -> some View {
        Button { onGo(.file(id)) } label: {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(title).lineLimit(2).multilineTextAlignment(.leading)
                Image(systemName: "chevron.right").font(.ceSystem(size: 9.5, weight: .semibold)).accessibilityHidden(true)
            }
            .font(plain).foregroundStyle(CE.accent).quietHitArea(6)
        }
        .buttonStyle(.plain)
        .help("자료 화면에서 엽니다")
    }

    private func link(_ title: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).font(small.weight(.semibold)).foregroundStyle(CE.accent).quietHitArea() }
            .buttonStyle(.plain)
    }

    private func stateIcon(_ item: RequestItem) -> some View {
        let (name, color): (String, Color) = switch open(item)?.status {
        case .doing?: ("circle.lefthalf.filled", CE.live)
        case .blocked?: ("exclamationmark.circle.fill", CE.danger)
        case .held?: ("pause.circle", CE.warn)
        case .cancelled?: ("minus.circle", CE.ink3)
        default:
            switch item.state {
            case .done: ("checkmark.circle.fill", iconColor(item.state))
            case .answered: ("text.bubble.fill", iconColor(item.state))
            case .notDone: ("xmark.circle.fill", iconColor(item.state))
            case .open, .unknown: ("circle", iconColor(item.state))
            }
        }
        return Image(systemName: name).font(isMac ? CEFont.secondary : CEFont.rowTitle).foregroundStyle(color)
            .frame(minWidth: isMac ? 15 : 18).accessibilityHidden(true)
    }
    private func iconColor(_ state: RequestItemState) -> Color {
        switch state {
        case .done, .answered: CE.success
        case .notDone: CE.danger
        case .open, .unknown: CE.ink3
        }
    }

    // MARK: 넘어간 말

    private var skipped: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(fold) { showsSkipped.toggle() } } label: {
                HStack(spacing: 5) {
                    Text(RequestItemsText.skipped(result.skipped.count)).monospacedDigit()
                    Image(systemName: "chevron.down").font(.ceSystem(size: 9.5, weight: .semibold)).rotationEffect(.degrees(showsSkipped ? 180 : 0))
                }
                .font(small).foregroundStyle(CE.ink2).quietHitArea()
            }
            .buttonStyle(.plain)
            .accessibilityLabel(RequestItemsText.skipped(result.skipped.count))
            .accessibilityHint(showsSkipped ? RequestBoardText.collapse : RequestBoardText.expand)
            .layoutProbe("request.items.skipped")
            if showsSkipped {
                ForEach(Array(result.skipped.enumerated()), id: \.offset) { _, words in
                    VStack(alignment: .leading, spacing: 2) {
                        Text(words.quote).font(plain).foregroundStyle(CE.ink2).lineSpacing(plainLeading)
                        if let note = words.note, !note.isEmpty { Text(RequestItemsText.skippedNote(note)).font(small).foregroundStyle(CE.ink3) }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    // MARK: 보내신 글과 비교

    private var comparison: some View {
        VStack(alignment: .leading, spacing: isMac ? 8 : 10) {
            Text(RequestItemsText.comparison).font(isMac ? CEFont.caption.weight(.semibold) : CEFont.section).foregroundStyle(isMac ? CE.ink3 : CE.ink)
                .accessibilityAddTraits(.isHeader)
            ForEach(Array(result.texts.enumerated()), id: \.offset) { index, check in text(check, index) }
        }
        .padding(.top, isMac ? 2 : 4)
        .layoutProbe("request.items.comparison")
    }

    private func text(_ check: RequestTextCheck, _ index: Int) -> some View {
        let all = allDiffs.contains(index) || check.diffs.count <= Self.shownDiffs + 1
        return VStack(alignment: .leading, spacing: isMac ? 8 : 10) {
            VStack(alignment: .leading, spacing: 2) {
                let name = check.fileName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if let file = check.fileId, !file.isEmpty { fileLink(name.isEmpty ? fileTitle(file) ?? RequestItemsText.view : name, file) }
                else if !name.isEmpty { Text(name).font(plain).foregroundStyle(CE.ink) }
                Text(RequestItemsText.verdict(check)).font(plain).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(Array((all ? check.diffs : Array(check.diffs.prefix(Self.shownDiffs))).enumerated()), id: \.offset) { _, diff in difference(diff) }
            if !all { link(RequestItemsText.moreDiffs(check.diffs.count - Self.shownDiffs)) { allDiffs.insert(index) } }
        }
    }

    private func difference(_ diff: RequestTextCheck.Diff) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            if let page = diff.page { Text(RequestItemsText.page(page)).font(small).monospacedDigit().foregroundStyle(CE.ink3) }
            let was = side(diff.was ?? RequestItemsText.notInYours, plainWords: diff.was != nil)
            let now = side(diff.now ?? RequestItemsText.missing, plainWords: diff.now != nil)
            if typeSize.isAccessibilitySize {
                label(RequestItemsText.was); was
                label(RequestItemsText.now); now
            } else {
                Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 8, verticalSpacing: 3) {
                    GridRow { label(RequestItemsText.was); was }
                    GridRow { label(RequestItemsText.now); now }
                }
            }
            if let words = diff.ownerWords, !words.isEmpty {
                Text(RequestItemsText.askedToChange(words)).font(small).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, isMac ? 9 : 12).padding(.vertical, isMac ? 7 : 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.wash.opacity(0.05), in: RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous))
        .accessibilityElement(children: .combine)
    }

    /// 원래·지금의 글. 글이 없는 쪽은 '빠졌어요'처럼 말로 적고 옅게 그린다.
    private func side(_ text: String, plainWords: Bool) -> some View {
        Text(text).font(plain).foregroundStyle(plainWords ? CE.ink : CE.ink2).lineSpacing(plainLeading)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
    }
}

/// 요청 항목 시트(iPhone).
struct RequestItemsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let selection: RequestItemsSelection

    var body: some View {
        CESheet(RequestItemsText.title, subtitle: store.requestBoard.request(selection.requestID)?.summary, icon: "checklist", width: 560) {
            RequestItemsList(projectID: selection.projectID, requestID: selection.requestID, titled: false)
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
        // 모드가 꺼지면(다른 기기에서 끔) 시트를 닫는다.
        .onChange(of: store.projectSecretary == nil) { _, off in if off { router.requestItems = nil } }
        .layoutProbe("request.items.sheet")
    }
}
