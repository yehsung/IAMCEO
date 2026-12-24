import SwiftUI

// 0.4.0 비서 답 아래의 '원래 기록' 한 줄과, 그것을 지금 화면 위에서 여는 한 장.
// 대화 화면을 거치지 않고 여기서 다 읽을 수 있어야 한다: 누가 언제 쓴 것인지, 본문, 붙은 자료.

/// 비서 말풍선 아래 한 줄. 다른 접은 줄(결재·기록함)과 같은 모양이다.
struct RecordSourceLine: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let message: Message

    /// 이 글에 보일 근거. 그 기능이 없는 서버와 보관함에서는 비어 있다.
    static func sources(_ message: Message, store: AppStore) -> [MessageSource] {
        store.serverFeatures.recall && !store.isArchive ? message.sources ?? [] : []
    }

    var body: some View {
        let name = store.calling(RecordSourceText.line(message.sources ?? []))
        let open = { if let project = store.selectedProjectID { router.showRecordSources(of: message, projectID: project) } }
        Group {
            if ChatBubbleMetrics.messenger {
                Button(action: open) { ChatFoldedCardLabel(icon: "clock.arrow.circlepath", tint: CE.ink3, state: RecordSourceText.title, title: name) }
                    .buttonStyle(.plain)
            } else {
                ChatJumpChip(title: "\(RecordSourceText.title) · \(name)", action: open)
            }
        }
        .accessibilityLabel(Text(verbatim: "\(RecordSourceText.title), \(name)"))
        .help(RecordSourceText.help)
    }
}

/// 원래 기록 한 장. 여러 개면 위의 줄에서 고르고, 그 안의 자료와 결재도 이 장 안에서 연다.
struct RecordSourceSheet: View {
    @Environment(AppStore.self) private var store
    let projectID: String
    @State private var trail: RecordTrail
    @State private var model = RecordSourceModel()
    @State private var retry = 0

    init(selection: RecordSourceSelection) {
        projectID = selection.projectID
        _trail = State(initialValue: RecordTrail(sources: selection.sources))
    }

    var body: some View {
        let connected = store.connectionStatus == .connected
        CESheet(RecordSourceText.title, width: 640, scrolls: false) {
            VStack(alignment: .leading, spacing: 10) {
                if trail.canGoBack { backButton } else if trail.sources.count > 1 { picker }
                content
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            #if os(macOS)
            .frame(height: 540)
            #endif
        }
        .environment(trail)
        .task(id: "\(trail.current?.kind.rawValue ?? "")|\(trail.current?.id ?? "")|\(connected)|\(retry)") {
            guard let source = trail.current else { return }
            await model.load(source, projectID: projectID, service: store.api)
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
    }

    private var backButton: some View {
        Button { trail.back() } label: {
            Label("뒤로", systemImage: "chevron.left").font(CEFont.note.weight(.semibold)).foregroundStyle(CE.accent)
                .frame(minHeight: isMac ? 28 : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var picker: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(trail.sources, id: \.self) { source in
                    let picked = trail.root == source
                    Button { trail.pick(source) } label: {
                        Label(store.calling(RecordSourceText.name(source)), systemImage: RecordSourceText.icon(source))
                            .font(CEFont.note).lineLimit(1).truncationMode(.tail)
                            .padding(.horizontal, 12).frame(minHeight: isMac ? 30 : 44).frame(maxWidth: 240)
                    }
                    .buttonStyle(ChatJumpStyle(prominent: picked))
                    .accessibilityAddTraits(picked ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
        .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var content: some View {
        switch model.phase {
        case .loading: ProgressView().controlSize(.small).frame(maxWidth: .infinity, minHeight: 88)
        case .gone: CompactEmpty(icon: "eye.slash", title: RecordSourceText.goneTitle, detail: RecordSourceText.goneDetail)
        case .failed(let reason): InlineNotice(title: reason, actionTitle: String(localized: "다시 시도")) { retry += 1 }
        case .ready(.file(let file)):
            // 자료 화면은 스스로 스크롤하고 제 여백이 있다.
            FileReader(file: file).padding(.horizontal, isMac ? -22 : -16)
        case .ready(let record):
            ScrollView {
                RecordBody(record: record)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 4).padding(.bottom, 24)
            }
            .scrollBounceBehavior(.basedOnSize)
            // 다른 기록으로 바꾸면 맨 위부터 읽는다.
            .id(trail.current)
        }
    }
}

/// 자료가 아닌 기록의 본문.
private struct RecordBody: View {
    @Environment(AppStore.self) private var store
    @Environment(RecordTrail.self) private var trail
    let record: RecordContent

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch record {
            case .message(let message): messageBody(message)
            // 열어 둔 사이 답하면 지금 값으로 바뀐다.
            case .decision(let decision): decisionBody(store.decision(id: decision.id) ?? decision)
            case .rule(let rule): ruleBody(rule)
            case .request(let request): requestBody(request)
            case .note(let note): noteBody(note)
            case .file: EmptyView()
            }
        }
    }

    // MARK: 대화 글

    @ViewBuilder private func messageBody(_ message: Message) -> some View {
        let who = message.mine ? store.calling(String(localized: "대표님 말")) : store.senderName(message)
        meta([who, message.mine || message.kind.isEmpty ? "" : messageKindLabel(message.kind), time(message.at)])
        if !message.title.isEmpty {
            Text(message.title).font(CEFont.title).foregroundStyle(CE.ink).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
        if !message.body.isEmpty {
            // 대표가 쓴 글은 쓴 그대로 보인다.
            if message.mine { plain(message.body) } else {
                MarkdownText(text: message.body, omitTitle: message.title).foregroundStyle(CE.ink).environment(\.localFileAuthor, message.memberId)
            }
        }
        if !message.attachments.isEmpty { ChatAttachments(items: message.attachments) }
        let files = chatReportFileIDs(message)
        if !files.isEmpty { FileChips(fileIDs: files) }
        if let id = message.decisionId, !id.isEmpty {
            LinkChip(icon: "checkmark.seal", label: String(localized: "결재"), title: store.decision(id: id)?.title ?? String(localized: "결재 보기"),
                     help: String(localized: "결재 보기")) { trail.open(.decision, id) }
        }
    }

    // MARK: 결재

    @ViewBuilder private func decisionBody(_ decision: Decision) -> some View {
        if decision.status == "open" {
            meta([store.askerName(decision), time(decision.createdAt)])
            Text(decision.title).font(CEFont.title).foregroundStyle(CE.ink).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            Text("아직 답을 기다리는 결재예요").font(CEFont.note).foregroundStyle(CE.ink2)
            ForEach(decision.hasItems ? [] : decision.options, id: \.k) { option in
                VStack(alignment: .leading, spacing: 2) {
                    Text(option.label).font(CEFont.body).foregroundStyle(CE.ink)
                    if let detail = option.desc, !detail.isEmpty { Text(detail).font(CEFont.note).foregroundStyle(CE.ink2) }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            if decision.hasItems { DecisionItemsAnswered(items: decision.items) }
        } else {
            AnsweredBody(decision: decision, asker: store.members.first { $0.id == decision.memberId }) { trail.open(.decision, $0) }
        }
        if !decision.shownDetail.isEmpty {
            section(String(localized: "물은 내용")) { MarkdownText(text: decision.shownDetail, size: 14, lineHeight: 1.6).foregroundStyle(CE.ink).environment(\.localFileAuthor, decision.memberId) }
        }
        if !decision.images.isEmpty { ChatAttachments(items: decision.images) }
        if let file = decision.fileId, !file.isEmpty { FileChips(fileIDs: [file]) }
        if let source = decision.answerSourceMessageId, !source.isEmpty { ownerWords(source) }
    }

    // MARK: 결정 · 요청 · 알아 둘 것

    @ViewBuilder private func ruleBody(_ rule: OwnerRule) -> some View {
        meta([DecisionRecordText.kind(rule), DecisionRecordText.who(rule), time(rule.createdAt)])
        headline(rule.text)
        if rule.removedAt != nil {
            // 지난 결정이다. 언제 끝났는지까지 말해야 지금 것으로 읽지 않는다.
            Text([DecisionRecordText.ended(rule), time(rule.removedAt ?? "")].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(CEFont.note).foregroundStyle(CE.attention)
            if let next = rule.supersededBy, !next.isEmpty {
                LinkChip(icon: "bookmark", label: String(localized: "record.source.rule", defaultValue: "결정"), title: String(localized: "새로 정한 것 보기"), help: String(localized: "새로 정한 것 보기")) { trail.open(.rule, next) }
            }
        }
        if let reason = rule.reason, !reason.isEmpty { Text(DecisionRecordText.reason(reason)).font(CEFont.body).foregroundStyle(CE.ink2).textSelection(.enabled) }
        if !rule.ownerWritten { said(rule.quote) }
        if let source = rule.sourceId, !source.isEmpty {
            if rule.sourceKind == "message" { ownerWords(source) }
            else if rule.sourceKind == "decision" {
                LinkChip(icon: "checkmark.seal", label: String(localized: "결재"), title: String(localized: "결재 보기"), help: String(localized: "결재 보기")) { trail.open(.decision, source) }
            }
        }
    }

    @ViewBuilder private func requestBody(_ request: OwnerRequest) -> some View {
        HStack(spacing: 8) {
            Tag(RequestBoardText.stage(request.stage), tone: RequestBoardText.tone(request.stage))
            meta([RequestBoardText.assignee(request), time(request.createdAt)])
        }
        headline(request.summary)
        if let note = request.closeNote, !note.isEmpty { Text(note).font(CEFont.body).foregroundStyle(CE.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true) }
        said(request.quote)
        ChipFlow(spacing: 8) {
            if let result = request.resultMessageId, !result.isEmpty {
                LinkChip(icon: "text.bubble", label: String(localized: "보고"), title: RequestBoardText.showResult, help: RequestBoardText.showResult) { trail.open(.message, result) }
            }
            if let source = request.sourceMessageIds.first { ownerWords(source) }
        }
    }

    @ViewBuilder private func noteBody(_ note: ProjectNote) -> some View {
        meta([String(localized: "알아 둘 것"), time(note.createdAt)])
        headline(note.text)
        said(note.quote)
        if let source = note.messageId, !source.isEmpty { ownerWords(source) }
    }

    // MARK: 조각

    private func time(_ value: String) -> String { parseISODate(value).map(koDateTime) ?? "" }
    private func meta(_ parts: [String]) -> some View {
        Text(store.calling(parts.filter { !$0.isEmpty }.joined(separator: " · "))).font(CEFont.note).foregroundStyle(CE.ink2).monospacedDigit()
            .fixedSize(horizontal: false, vertical: true)
    }
    private func headline(_ text: String) -> some View {
        Text(verbatim: text).font(CEFont.title).foregroundStyle(CE.ink).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }
    private func plain(_ text: String) -> some View {
        Text(verbatim: text).font(CEFont.body).foregroundStyle(CE.ink).ceLineHeight(15, 1.6).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(CEFont.note.weight(.semibold)).foregroundStyle(CE.ink2).accessibilityAddTraits(.isHeader)
            content()
        }
        .padding(.top, 6)
    }
    /// 근거가 된 대표의 말 그대로.
    @ViewBuilder private func said(_ quote: String) -> some View {
        if !quote.isEmpty { section(String(localized: "이렇게 말씀하셨어요")) { plain(quote) } }
    }
    private func ownerWords(_ messageID: String) -> some View {
        let title = store.calling(String(localized: "대표님 글 보기"))
        return LinkChip(icon: "bubble.left", label: String(localized: "대화"), title: title, help: title) { trail.open(.message, messageID) }
    }
}
