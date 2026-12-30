import SwiftUI

// MARK: - 0.3.1 결정 기록 화면 (명세 §5 A9, R3, .pumasi 설계 plan-decision-record)
//
// 비서 모드가 켜진 프로젝트의 GET /api/projects/:id/rules 가 mode "decisions" 를 주면 상시 규칙 화면 대신 이 화면을 그린다.
// 아니면(모드 꺼짐·옛 서버) ProjectRulesView 의 상시 규칙 화면이 0.3.0 글자 그대로다.
// - 기록 한 줄: 결정/규칙 꼬리표·대표가 말한 날·고친 기록 꼬리표, 본문, 까닭, 근거('대표 원문 “…”' 또는 '대표님이 앱에서 직접 씀')와
//   원문 보기(대화 글·결재), 남긴 이·때, 앞 판 사슬('지난 판 n개 보기').
// - 고치기 = 대신하기(POST supersedes). 더는 따르지 않기(DELETE, 0.4.0 부터 이 이름: 기록은 지난 기록에 남는다). 더하기(POST). 쓰기는 새 서버(capabilities.decisionRecord)에서만.
// - 아래 '지난 기록 n개'(대신됨·따르지 않음·요청 끝남, 최근에 끝난 것부터, ?history=1).
// - 앱에서 고친 뒤 비서가 대화에서 따로 말하지 않는다(다음 봉투의 판 요약·지침에 반영된다, 명세 R3).

/// 결정 기록 화면 글자.
enum DecisionRecordText {
    static var title: String { String(localized: "결정 기록") }
    static var intro: String { String(localized: "대표님이 대화에서 정한 결정과 항상 지킬 규칙입니다. 비서와 PM, 팀장이 일할 때마다 확인합니다.") }
    static var fieldHint: String { String(localized: "대화에서 정하면 비서가 남깁니다. 여기서 직접 더하고 고칠 수 있습니다.") }
    static var emptyTitle: String { String(localized: "결정 기록이 없습니다") }
    static var emptyDetail: String { String(localized: "대화에서 정하면 비서가 여기에 남깁니다. 여기서 직접 더할 수도 있습니다.") }
    static var refresh: String { String(localized: "결정 기록 다시 확인") }
    static var add: String { String(localized: "기록 더하기") }
    static var decision: String { String(localized: "결정") }
    static var rule: String { String(localized: "규칙") }
    static var revised: String { String(localized: "고친 기록") }
    static var superseded: String { String(localized: "대신됨") }
    static var removed: String { String(localized: "따르지 않음") }
    static var requestClosed: String { String(localized: "요청 끝남") }
    static var ownerWritten: String { String(localized: "대표님이 앱에서 직접 씀") }
    static var showSource: String { String(localized: "원문 보기") }
    static var todoSource: String { String(localized: "할 일 완료 메모") }
    static var goalSource: String { String(localized: "프로젝트 목표") }
    static var edit: String { String(localized: "고치기") }
    static var remove: String { DecisionRetireText.stop }
    static var more: String { String(localized: "더 보기") }
    static var removedNotice: String { String(localized: "이제 이 기록을 따르지 않아요. 지난 기록에서 볼 수 있어요.") }
    static var alreadyRemoved: String { String(localized: "다른 곳에서 이미 따르지 않기로 한 기록이에요.") }
    static var saved: String { String(localized: "남겼습니다. 비서·PM·팀장에게 다음 일부터 알립니다.") }
    static var revisedNotice: String { String(localized: "고쳤습니다. 비서·PM·팀장에게 다음 일부터 알립니다.") }
    static var duplicate: String { String(localized: "같은 기록이 이미 있습니다.") }
    static var unchanged: String { String(localized: "앞 기록과 바뀐 것이 없습니다.") }
    static var changedElsewhere: String { String(localized: "다른 곳에서 먼저 바뀐 기록입니다. 목록을 다시 읽었습니다. 쓰던 글은 새 기록으로 남길 수 있습니다.") }
    static var maybeSaved: String { String(localized: "이미 반영되었을 수 있어 목록을 다시 읽었습니다.") }
    static var modeOff: String { String(localized: "비서가 없어 결정 기록을 쓸 수 없습니다.") }
    static var saveFailed: String { String(localized: "기록을 남기지 못했습니다.") }
    static var demo: String { String(localized: "샘플에서는 결정 기록을 바꿀 수 없습니다") }
    static var oldServer: String { String(localized: "서버를 업데이트하면 여기서 직접 더하고 고칠 수 있습니다.") }
    static var confirmTitle: String { String(localized: "이 기록을 더는 따르지 않을까요?") }
    static func confirmMessage(_ rule: OwnerRule) -> String {
        String(localized: "“\(rule.text)”\n비서와 팀이 다음 일부터 이 기록을 따르지 않아요. 기록은 남고, 이미 끝난 일과 코드는 그대로예요. 다시 따르려면 새 기록으로 남기면 돼요.")
    }
    static func full(limit: Int) -> String { String(localized: "가득 찼습니다(\(limit)개). 고치기로 대신하거나, 더는 따르지 않을 것을 골라 주세요.") }
    static func liveCount(_ count: Int, limit: Int?) -> String {
        limit.map { String(localized: "살아 있는 기록 \(count) / \($0)") } ?? String(localized: "살아 있는 기록 \(count)")
    }
    static func count(_ count: Int) -> String { count == 0 ? String(localized: "없음") : String(localized: "기록 \(count)개") }
    static func chain(_ count: Int) -> String { String(localized: "지난 판 \(count)개 보기") }
    static func pastTitle(_ count: Int) -> String { String(localized: "지난 기록 \(count)개") }
    static var chainCut: String { String(localized: "더 오래된 판은 프로젝트 내보내기에 남아 있습니다.") }
    static func reason(_ text: String) -> String { String(localized: "까닭: \(text)") }
    static func now(_ text: String) -> String { String(localized: "지금: \(text)") }

    /// 꼬리표: 결정 / 규칙(종류가 없으면 규칙).
    static func kind(_ record: OwnerRule) -> String { record.kind == "decision" ? decision : rule }
    /// 대표가 말한 날(없으면 남긴 날).
    static func day(_ rule: OwnerRule) -> String {
        guard let date = parseISODate(rule.sourceAt ?? rule.createdAt) else { return "" }
        return appFormatted(date, ko: "M월 d일", en: "MMMd")
    }
    /// 근거 줄: 대표가 앱에서 쓴 기록은 그 말, 아니면 대표 원문.
    static func source(_ rule: OwnerRule) -> String {
        if rule.ownerWritten { return ownerWritten }
        return ProjectRulesText.quoteLine(rule)
    }
    /// 남긴 이. 대표가 앱에서 쓴 기록은 '대표님이 기록'(서버 이름은 한국어로만 저장되므로 앱 글로).
    static func who(_ rule: OwnerRule) -> String {
        rule.ownerWritten || rule.addedBy.hasPrefix("대표") ? String(localized: "대표님이 기록")
            : rule.addedBy.isEmpty ? "" : String(localized: "\(rule.addedBy)\(subjectParticle(rule.addedBy)) 기록")
    }
    /// 남긴 이·때: '비서가 기록 · 2시간 전'.
    static func meta(_ rule: OwnerRule, now: Date = Date()) -> String {
        [who(rule), relativeTime(rule.createdAt, now: now)].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    /// iPhone 줄의 첫 줄 하나: '결정 · 12월 3일 · 고친 기록 · 비서가 기록'. 대표가 앱에서 쓴 기록은 근거 줄이 이미 말하므로 남긴 이를 뺀다.
    static func headline(_ rule: OwnerRule, live: Bool) -> String {
        [live ? kind(rule) : superseded, day(rule), live && rule.supersedes != nil ? revised : "", rule.ownerWritten ? "" : who(rule)]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }
    /// 지난 기록 줄의 끝난 까닭.
    static func ended(_ rule: OwnerRule) -> String {
        switch rule.endedAs {
        case "superseded": superseded
        case "request_closed": requestClosed
        default: removed
        }
    }
    /// 지난 기록 줄의 그만둔 이·때: '대표님이 그만 따르기로 함 · 3일 전' / '비서가 그만 따르게 함 · …'. '정함'이라고 하면 그 결정을 내린 이로 읽힌다.
    static func endedMeta(_ rule: OwnerRule, now: Date = Date()) -> String {
        var who = ""
        if rule.endedAs != "superseded" && rule.endedAs != "request_closed" {
            let owner = String(localized: "대표님이 그만 따르기로 함")
            if rule.removedByOwner { who = owner }
            else if let by = rule.removedBy, !by.isEmpty { who = by.hasPrefix("대표") ? owner : String(localized: "\(by)\(subjectParticle(by)) 그만 따르게 함") }
        }
        return [who, relativeTime(rule.removedAt ?? rule.createdAt, now: now)].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

extension ProjectRulesText {
    /// 메뉴 이름. 비서 모드(새 서버)면 '결정 기록…', 아니면 '상시 규칙…'(0.2.13 그대로).
    static var rulesMenu: String { String(localized: "상시 규칙…") }
    static var recordMenu: String { String(localized: "결정 기록…") }
}

extension RequestBoardText {
    static var menu: String { String(localized: "요청판…") }
}

extension AppStore {
    /// 0.3.1: 그 프로젝트의 규칙 화면이 결정 기록일까(메뉴 이름·첫 읽기 전 제목에만 쓴다. 화면은 응답의 mode 로 가른다).
    /// 새 서버(capabilities.decisionRecord)이고, 고른 프로젝트면 지금 모드, 아니면 프로젝트 목록의 secretaryMode.
    func decisionRecordMode(_ projectID: String) -> Bool {
        guard serverDecisionRecord else { return false }
        if projectID == selectedProjectID, stateProjectID == projectID { return projectSecretary != nil }
        return projects.first { $0.id == projectID }?.secretaryMode == true
    }
}

/// 편집 창의 글(더하기·고치기). 고치기는 앞 기록을 대신한다(supersedes).
struct DecisionRecordDraft: Equatable {
    var text = ""
    var kind = "decision"
    var reason = ""
    /// 고치기: 대신할 앞 기록.
    var replacing: OwnerRule?

    static let limit = 300
    /// 줄바꿈은 공백으로, 앞뒤 공백 없이(서버도 한 줄로 편다).
    static func oneLine(_ text: String) -> String {
        text.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ")
    }
    static func editing(_ rule: OwnerRule) -> DecisionRecordDraft {
        DecisionRecordDraft(text: rule.text, kind: rule.kind ?? "rule", reason: rule.reason ?? "", replacing: rule)
    }
    /// 고치기인데 본문·종류·까닭이 앞 기록과 같다(서버도 rule_unchanged 로 거절한다).
    var unchanged: Bool {
        guard let replacing else { return false }
        return Self.oneLine(text) == Self.oneLine(replacing.text) && kind == (replacing.kind ?? "rule")
            && Self.oneLine(reason) == Self.oneLine(replacing.reason ?? "")
    }
    var canSave: Bool {
        let body = Self.oneLine(text)
        return !body.isEmpty && body.count <= Self.limit && Self.oneLine(reason).count <= Self.limit && !unchanged
    }
    /// 보낼 몸. 빈 까닭·대신할 기록이 없으면 칸을 보내지 않는다(서버 strictObject).
    var request: OwnerRuleWriteRequest {
        let why = Self.oneLine(reason)
        return OwnerRuleWriteRequest(text: Self.oneLine(text), kind: kind, reason: why.isEmpty ? nil : why, supersedes: replacing?.id)
    }
}

/// 앞 판 사슬: 이 기록이 대신한 기록을 지난 기록(past)에서 따라간다. 끊기거나(200개 창 밖) 같은 id 를 두 번 만나면 멈춘다.
enum DecisionRecordChain {
    static func earlier(_ rule: OwnerRule, past: [OwnerRule]) -> (rules: [OwnerRule], cut: Bool) {
        let byID = Dictionary(past.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var out: [OwnerRule] = [], seen: Set<String> = [rule.id]
        var next = rule.supersedes
        while let id = next {
            guard seen.insert(id).inserted else { return (out, false) }
            guard let found = byID[id] else { return (out, true) }
            out.append(found)
            next = found.supersedes
        }
        return (out, false)
    }
}

/// 결정 기록 본문(ProjectRulesView 의 시트 안).
struct DecisionRecordContent: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let projectID: String
    let panel: ProjectRulesPanel
    let list: OwnerRuleList
    @Binding var editor: DecisionRecordDraft?
    let history: Bool
    @State private var confirming: OwnerRule?
    @State private var saving = false
    @State private var saveError: String?
    @State private var uncertainSave = false
    @State private var chains: Set<String> = []
    @State private var showPast = false

    private var canWrite: Bool { store.serverDecisionRecord && !store.isDemo && store.connectionStatus == .connected && !isArchived }
    private var isArchived: Bool { store.projects.first { $0.id == projectID } == nil || (projectID == store.selectedProjectID && store.isArchive) }
    private var canRemove: Bool { !store.isDemo && store.connectionStatus == .connected && panel.removing == nil && !isArchived }
    /// 최근에 남긴 것을 위로(대표가 방금 정한 것을 바로 확인).
    private var live: [OwnerRule] { list.rules.sorted { $0.createdAt > $1.createdAt } }
    private var past: [OwnerRule] { list.past.sorted { ($0.removedAt ?? $0.createdAt) > ($1.removedAt ?? $1.createdAt) } }

    var body: some View {
        VStack(alignment: .leading, spacing: CESpace.s) {
            if let draft = editor {
                DecisionRecordEditor(draft: Binding(get: { editor ?? draft }, set: { editor = $0 }), live: list.rules, saving: saving,
                                     error: saveError, onCancel: { editor = nil; saveError = nil }, onSave: { Task { await save() } })
            } else {
                header
                notices
                if list.rules.isEmpty {
                    EmptyTile(icon: "checklist", title: DecisionRecordText.emptyTitle, detail: DecisionRecordText.emptyDetail)
                } else {
                    ForEach(live) { row($0) }
                }
                pastSection
            }
        }
        .confirmationDialog(DecisionRecordText.confirmTitle, isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible, presenting: confirming) { rule in
            // 지우는 일이 아니라 빨간 단추로 두지 않는다.
            Button(DecisionRecordText.remove) {
                Task { await panel.remove(rule, api: store.api, projectID: projectID, removedText: DecisionRecordText.removedNotice,
                                          alreadyText: DecisionRecordText.alreadyRemoved, history: history) }
            }
            Button("취소", role: .cancel) {}
        } message: { rule in
            Text(DecisionRecordText.confirmMessage(rule))
        }
        .layoutProbe("record.content")
    }

    // MARK: 머리

    /// iPhone 은 당겨서 새로 고치므로 다시 확인 단추를 두지 않고(VoiceOver 동작으로 남긴다), 설명은 기록이 있을 때만 보인다
    /// (없으면 빈 화면 글이 같은 말을 한다).
    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            if isMac || !list.rules.isEmpty {
                Text(store.calling(DecisionRecordText.intro)).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                Text(DecisionRecordText.liveCount(list.rules.count, limit: list.limit))
                    .font(isMac ? CEFont.meta : CEFont.secondary).monospacedDigit().foregroundStyle(list.isFull ? CE.attention : CE.ink2)
                    #if os(iOS)
                    .accessibilityAction(named: Text(DecisionRecordText.refresh)) { reload() }
                    #endif
                Spacer(minLength: 8)
                #if os(macOS)
                SettingsRefreshButton(label: DecisionRecordText.refresh, busy: panel.loading) { reload() }
                    .disabled(store.api == nil)
                #endif
                if store.serverDecisionRecord {
                    Button { editor = DecisionRecordDraft(); saveError = nil; panel.setNotice(nil) } label: {
                        Label(DecisionRecordText.add, systemImage: "plus")
                    }
                    .ceSecondaryButton().ceCompactControl()
                    .frame(minHeight: isMac ? nil : 44)
                    .disabled(!canWrite || list.isFull)
                    .help(addHelp)
                    .layoutProbe("record.add")
                }
            }
        }
        .padding(.bottom, 4)
    }

    private func reload() { Task { await panel.load(store.api, projectID: projectID, history: history) } }

    private var addHelp: String {
        if store.isDemo { return DecisionRecordText.demo }
        if list.isFull, let limit = list.limit { return DecisionRecordText.full(limit: limit) }
        return DecisionRecordText.add
    }

    @ViewBuilder private var notices: some View {
        if store.isDemo { InlineNotice(tone: .accent, icon: "eye", title: DecisionRecordText.demo) }
        if !store.serverDecisionRecord { InlineNotice(tone: .neutral, icon: "arrow.up.circle", title: DecisionRecordText.oldServer) }
        if let notice = panel.notice { InlineNotice(tone: .success, icon: "checkmark.circle", title: notice) }
        if let problem = panel.removeError { InlineNotice(tone: .danger, title: problem) }
        if let error = panel.error { InlineNotice(tone: .danger, title: error) }
        if list.isFull, let limit = list.limit { InlineNotice(tone: .attention, title: DecisionRecordText.full(limit: limit)) }
    }

    // MARK: 기록 한 줄

    private func row(_ rule: OwnerRule) -> some View {
        let chain = DecisionRecordChain.earlier(rule, past: list.past)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 10) {
                recordBody(rule, live: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                actions(rule)
            }
            if rule.supersedes != nil && (!chain.rules.isEmpty || chain.cut) {
                DisclosureButton(title: DecisionRecordText.chain(chain.rules.count), expanded: chains.contains(rule.id)) {
                    withAnimation(.easeOut(duration: 0.18)) {
                        if chains.contains(rule.id) { chains.remove(rule.id) } else { chains.insert(rule.id) }
                    }
                }
                if chains.contains(rule.id) {
                    ForEach(chain.rules) { earlier in
                        recordBody(earlier, live: false)
                            .padding(.leading, isMac ? 12 : 0).padding(.vertical, isMac ? 0 : 4)
                            .overlay(alignment: .leading) { if isMac { Rectangle().fill(CE.line).frame(width: 2) } }
                    }
                    if chain.cut { Text(DecisionRecordText.chainCut).font(isMac ? CEFont.caption : CEFont.secondary).foregroundStyle(quiet) }
                }
            }
        }
        .padding(.horizontal, isMac ? 14 : 16).padding(.vertical, isMac ? 12 : 14)
        .modifier(ListRowPlate())
        .contextMenu { menuItems(rule) }
        .accessibilityElement(children: .contain)
        .accessibilityActions { menuItems(rule) }
        .layoutProbe("record.row.\(rule.id)")
    }

    /// 지난 기록·보조 글의 색. iPhone 은 회색 면 위에서도 또렷하게 한 단계 진하다.
    private var quiet: Color { isMac ? CE.ink3 : CE.ink2 }

    @ViewBuilder private func recordBody(_ rule: OwnerRule, live: Bool) -> some View {
        if isMac { macRecordBody(rule, live: live) } else { phoneRecordBody(rule, live: live) }
    }

    /// iPhone: 회색 한 줄(종류·날·남긴 이), 본문, 까닭, 근거. 꼬리표와 '까닭:' 머리말은 쓰지 않는다(머리말은 VoiceOver 만 읽는다).
    private func phoneRecordBody(_ rule: OwnerRule, live: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(store.calling(DecisionRecordText.headline(rule, live: live))).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2)
                .fixedSize(horizontal: false, vertical: true)
            Text(rule.text).font(live ? CEFont.rowTitle : CEFont.body).foregroundStyle(live ? CE.ink : CE.ink2)
                .lineSpacing(CELeading.body)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let why = rule.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty {
                Text(why).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel(DecisionRecordText.reason(why))
            }
            sourceLine(rule, live: live)
        }
    }

    /// Mac: 꼬리표 줄·본문·까닭·근거·남긴 이. 지난 판(live false)은 ink3 로 옅게, 꼬리표는 '대신됨'.
    private func macRecordBody(_ rule: OwnerRule, live: Bool) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 6) { tags(rule, live: live) }
                VStack(alignment: .leading, spacing: 4) { tags(rule, live: live) }
            }
            Text(rule.text).font(live ? CEFont.rowTitle : CEFont.body).foregroundStyle(live ? CE.ink : CE.ink3)
                .lineSpacing(CELeading.body)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let why = rule.reason?.trimmingCharacters(in: .whitespacesAndNewlines), !why.isEmpty {
                Text(DecisionRecordText.reason(why)).font(CEFont.note).foregroundStyle(live ? CE.ink2 : CE.ink3).lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            sourceLine(rule, live: live)
            let meta = store.calling(DecisionRecordText.meta(rule))
            if !meta.isEmpty { Text(meta).font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1) }
        }
    }

    @ViewBuilder private func tags(_ rule: OwnerRule, live: Bool) -> some View {
        if live { Tag(DecisionRecordText.kind(rule), tone: rule.kind == "decision" ? .accent : .neutral) }
        else { Tag(DecisionRecordText.superseded, tone: .dim) }
        let day = DecisionRecordText.day(rule)
        if !day.isEmpty { Text(day).font(CEFont.caption).foregroundStyle(CE.ink3).monospacedDigit() }
        if live, rule.supersedes != nil { Tag(DecisionRecordText.revised, icon: "arrow.triangle.2.circlepath") }
    }

    @ViewBuilder private func sourceLine(_ rule: OwnerRule, live: Bool) -> some View {
        let text = rule.ownerWritten ? store.calling(DecisionRecordText.ownerWritten) : DecisionRecordText.source(rule)
        let kindNote = rule.ownerWritten ? nil : rule.sourceKind == "todo" ? DecisionRecordText.todoSource : rule.sourceKind == "goal" ? DecisionRecordText.goalSource : nil
        if !text.isEmpty || kindNote != nil {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text([kindNote, text.isEmpty ? nil : text].compactMap { $0 }.joined(separator: " · "))
                    .font(isMac ? CEFont.meta : CEFont.secondary).foregroundStyle(live ? CE.ink2 : quiet).lineSpacing(CELeading.meta)
                    .lineLimit(isMac ? 3 : nil)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .help(rule.quote)
                if sourceTarget(rule) != nil {
                    Spacer(minLength: 4)
                    Button { openSource(rule) } label: {
                        // iPhone 누를 자리는 44 로 넓히되 줄 높이는 글 높이 그대로(44 틀을 주면 줄이 44pt 가 되어 왼쪽 근거 글이 단추 기준선까지
                        // 내려가고 제목 아래에 빈 띠가 생겼다, 검토 app-ui-16).
                        Text("\(DecisionRecordText.showSource) ›").font((isMac ? CEFont.meta : CEFont.secondary).weight(.semibold)).foregroundStyle(CE.accent)
                            .quietHitArea()
                    }
                    .buttonStyle(.plain).fixedSize()
                    .layoutProbe("record.source.\(rule.id)")
                }
            }
        }
    }

    /// 원문 보기가 갈 곳: 대화 글(비서 칸·팀 소식으로 ChatMessageFocus 가 옮긴다) 또는 결재. 고른 프로젝트 안에서만, 보관함은 없다.
    static func sourceTarget(_ rule: OwnerRule, selected: Bool, archive: Bool) -> RecordSource? {
        guard selected, !archive, !rule.ownerWritten, let id = rule.sourceId, !id.isEmpty else { return nil }
        switch rule.sourceKind {
        case "message": return .message(id)
        case "decision": return .decision(id)
        default: return nil
        }
    }
    enum RecordSource: Equatable { case message(String), decision(String) }
    private func sourceTarget(_ rule: OwnerRule) -> RecordSource? {
        Self.sourceTarget(rule, selected: projectID == store.selectedProjectID, archive: store.isArchive)
    }
    private func openSource(_ rule: OwnerRule) {
        guard let target = sourceTarget(rule) else { return }
        router.projectRules = nil; router.projectManagement = nil
        switch target {
        case .message(let id): router.openChat(nil, messageID: id)
        case .decision(let id): router.openDecision(id)
        }
    }

    /// Mac 은 작은 단추 둘, iPhone 은 ⋯ 메뉴 하나(좁은 폭에서 본문 줄이 짧아지지 않게).
    @ViewBuilder private func actions(_ rule: OwnerRule) -> some View {
        #if os(macOS)
        VStack(alignment: .trailing, spacing: 6) {
            if store.serverDecisionRecord {
                Button(DecisionRecordText.edit) { editor = .editing(rule); saveError = nil; panel.setNotice(nil) }
                    .ceSecondaryButton().ceCompactControl().fixedSize()
                    .disabled(!canWrite)
                    .accessibilityLabel("\(rule.text) \(DecisionRecordText.edit)")
            }
            Button { confirming = rule } label: {
                HStack(spacing: 6) {
                    if panel.removing == rule.id { ProgressView().controlSize(.small) }
                    Text(DecisionRecordText.remove).foregroundStyle(canRemove ? CE.ink : CE.ink3)
                }
            }
            .ceSecondaryButton().ceCompactControl().fixedSize()
            .disabled(!canRemove)
            .accessibilityLabel("\(rule.text) \(DecisionRecordText.remove)")
        }
        #else
        Menu { menuItems(rule) } label: {
            Image(systemName: "ellipsis").font(.ceSystem(size: 15, weight: .semibold)).foregroundStyle(CE.ink2)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        // 44pt 누를 자리가 판의 안 여백으로 나가, 점 셋이 첫 줄과 오른쪽 글 끝에 맞는다.
        .padding(.top, -13).padding(.trailing, -14).padding(.bottom, -13)
        .accessibilityLabel(DecisionRecordText.more)
        #endif
    }

    @ViewBuilder private func menuItems(_ rule: OwnerRule) -> some View {
        if store.serverDecisionRecord {
            Button(DecisionRecordText.edit) { editor = .editing(rule); saveError = nil; panel.setNotice(nil) }.disabled(!canWrite)
        }
        if sourceTarget(rule) != nil { Button(DecisionRecordText.showSource) { openSource(rule) } }
        Button(DecisionRecordText.remove) { confirming = rule }.disabled(!canRemove)
    }

    // MARK: 지난 기록

    @ViewBuilder private var pastSection: some View {
        let count = max(list.pastCount ?? 0, list.past.count)
        if count > 0 {
            DisclosureButton(title: DecisionRecordText.pastTitle(count), expanded: showPast) {
                withAnimation(.easeOut(duration: 0.18)) { showPast.toggle() }
                if showPast && list.past.isEmpty && store.serverDecisionRecord {
                    Task { await panel.load(store.api, projectID: projectID, history: true) }
                }
            }
            .padding(.top, 4)
            if showPast {
                ForEach(past) { rule in
                    VStack(alignment: .leading, spacing: 4) {
                        if isMac {
                            HStack(spacing: 6) {
                                Tag(DecisionRecordText.ended(rule), tone: .dim)
                                Text(store.calling(DecisionRecordText.endedMeta(rule))).font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
                            }
                        } else {
                            Text([DecisionRecordText.ended(rule), store.calling(DecisionRecordText.endedMeta(rule))].filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2)
                        }
                        Text(rule.text).font(CEFont.body).foregroundStyle(quiet).lineSpacing(CELeading.body)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        if rule.endedAs == "superseded", let next = rule.supersededBy, let current = list.rules.first(where: { $0.id == next }) {
                            Text(DecisionRecordText.now(current.text)).font(isMac ? CEFont.caption : CEFont.secondary).foregroundStyle(quiet).lineLimit(2)
                        }
                    }
                    // 깔끔: 지난 기록은 판 없이 간격으로만 나눈다(살아 있는 기록만 회색 판이다).
                    .padding(.horizontal, isMac ? 14 : 16).padding(.vertical, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(CE.borderless ? .clear : CE.wash.opacity(0.025), in: RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous))
                }
            }
        }
    }

    // MARK: 저장

    private func save() async {
        guard let draft = editor, draft.canSave, !saving, let api = store.api else { return }
        saving = true; saveError = nil
        defer { saving = false }
        let outcome = await DecisionRecordWriter.save(draft, api: api, projectID: projectID, uncertain: uncertainSave, limit: list.limit)
        uncertainSave = false
        switch outcome {
        case .saved(let revised):
            editor = nil
            panel.setNotice(revised ? DecisionRecordText.revisedNotice : DecisionRecordText.saved)
            await panel.load(api, projectID: projectID, history: history)
        case .maybeSaved:
            editor = nil; panel.setNotice(DecisionRecordText.maybeSaved)
            await panel.load(api, projectID: projectID, history: history)
        case .refused(let message, let dropReplacing, let reload):
            saveError = message
            if dropReplacing { editor?.replacing = nil }
            if reload { await panel.load(api, projectID: projectID, history: history) }
        case .modeOff:
            editor = nil; panel.setNotice(nil)
            await panel.load(api, projectID: projectID, history: false)
        case .uncertain(let message):
            uncertainSave = true
            saveError = message
        case .cancelled: break
        }
    }
}

/// 결정 기록 쓰기의 결과(화면이 할 일). 시험이 서버 답마다 본다.
enum DecisionRecordSaveOutcome: Equatable {
    /// 남겼다(revised: 앞 기록을 대신했다). 편집 창을 닫고 다시 읽는다.
    case saved(revised: Bool)
    /// 앞서 답을 못 받은 저장이 실제로는 들어갔다(같은 글·이미 대신됨). 편집 창을 닫고 다시 읽는다.
    case maybeSaved
    /// 서버가 거절했다. 편집 창은 열어 둔다(dropReplacing: 대신할 기록이 사라져 새 기록으로 바꾼다).
    case refused(message: String, dropReplacing: Bool, reload: Bool)
    /// 모드가 꺼졌다: 상시 규칙 화면으로 돌아간다.
    case modeOff
    /// 답을 못 받았다(들어갔을 수도 있다). 다시 누르면 서버 검사가 중복을 막는다.
    case uncertain(message: String)
    case cancelled
}

/// POST /api/projects/:id/rules(더하기·고치기). 서버 글은 '상시 규칙' 낱말이라 앱 글로 바꿔 보인다.
@MainActor enum DecisionRecordWriter {
    static func save(_ draft: DecisionRecordDraft, api: APIClient, projectID: String, uncertain: Bool, limit: Int?) async -> DecisionRecordSaveOutcome {
        do {
            let _: OwnerRuleWriteResult = try await api.send("/api/projects/\(APIClient.segment(projectID))/rules", method: "POST", body: draft.request)
            return .saved(revised: draft.replacing != nil)
        } catch let failure as APIError {
            switch failure.code {
            case "rule_duplicate" where uncertain, "rule_not_found" where uncertain: return .maybeSaved
            case "rule_duplicate": return .refused(message: DecisionRecordText.duplicate, dropReplacing: false, reload: false)
            case "rule_limit": return .refused(message: DecisionRecordText.full(limit: limit ?? 30), dropReplacing: false, reload: false)
            case "rule_unchanged": return .refused(message: DecisionRecordText.unchanged, dropReplacing: false, reload: false)
            // 대신할 기록이 다른 곳(비서·다른 기기)에서 먼저 바뀌었다: 쓰던 글은 두고 새 기록으로 남기게 바꾼다.
            case "rule_not_found": return .refused(message: DecisionRecordText.changedElsewhere, dropReplacing: true, reload: true)
            case "secretary_mode_off": return .modeOff
            default: return .refused(message: ProjectRulesPanel.message(failure, fallback: DecisionRecordText.saveFailed), dropReplacing: false, reload: false)
            }
        } catch is CancellationError {
            return .cancelled
        } catch {
            return .uncertain(message: ProjectRulesPanel.message(error, fallback: DecisionRecordText.saveFailed))
        }
    }
}

/// 펼침 단추(작은 글 + 꺾쇠).
private struct DisclosureButton: View {
    let title: String
    let expanded: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Text(title)
                Image(systemName: "chevron.down").font(.ceSystem(size: 9.5, weight: .semibold))
                    .rotationEffect(.degrees(expanded ? 180 : 0))
            }
            .font((isMac ? CEFont.meta : CEFont.secondary).weight(.semibold)).foregroundStyle(CE.ink2)
            .frame(minHeight: isMac ? 24 : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(expanded ? RequestBoardText.collapse : RequestBoardText.expand)
    }
}

/// 편집 창(더하기·고치기). 시트 위에 시트를 띄우지 않고 같은 시트 안에서 본문을 바꿔 끼운다.
struct DecisionRecordEditor: View {
    @Binding var draft: DecisionRecordDraft
    let live: [OwnerRule]
    let saving: Bool
    let error: String?
    let onCancel: () -> Void
    let onSave: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let replacing = draft.replacing {
                VStack(alignment: .leading, spacing: 4) {
                    if isMac {
                        Text(String(localized: "대신할 기록")).font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.ink3)
                        HStack(spacing: 6) {
                            Tag(DecisionRecordText.kind(replacing), tone: replacing.kind == "decision" ? .accent : .neutral)
                            Text(DecisionRecordText.day(replacing)).font(CEFont.caption).foregroundStyle(CE.ink3)
                        }
                    } else {
                        Text([String(localized: "대신할 기록"), DecisionRecordText.kind(replacing), DecisionRecordText.day(replacing)].filter { !$0.isEmpty }.joined(separator: " · "))
                            .font(CEFont.secondary).foregroundStyle(CE.ink2)
                    }
                    Text(replacing.text).font(isMac ? CEFont.note : CEFont.body).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, isMac ? 12 : 16).padding(.vertical, isMac ? 10 : 14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(CE.borderless ? CE.palette.leadBubble : CE.wash.opacity(0.04),
                            in: RoundedRectangle(cornerRadius: !isMac && CE.borderless ? CERadius.card : CERadius.control, style: .continuous))
            } else if !live.isEmpty {
                Menu {
                    Button(String(localized: "새 기록으로 남기기")) { draft.replacing = nil }
                    ForEach(live) { rule in
                        Button(plainOneLine(rule.text)) { draft.replacing = rule; draft.kind = rule.kind ?? "rule" }
                    }
                } label: {
                    Text(String(localized: "대신할 기록 고르기(선택)")).font((isMac ? CEFont.meta : CEFont.secondary).weight(.semibold))
                        .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                }
                .fixedSize()
            }
            Picker(String(localized: "종류"), selection: $draft.kind) {
                Text(String(localized: "결정 — 이번 일에서 정한 것")).tag("decision")
                Text(String(localized: "규칙 — 앞으로 늘 지킬 방식")).tag("rule")
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            field(String(localized: "기록 한 줄"), text: $draft.text, lines: 2...6)
                .focused($focused)
            field(String(localized: "까닭(선택)"), text: $draft.reason, lines: 1...4)
            Text(String(localized: "저장하면 비서·PM·팀장에게 다음 일부터 알립니다."))
                .font(isMac ? CEFont.meta : CEFont.secondary).foregroundStyle(CE.ink2)
            if let error { ErrorLine(text: error) }
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button("취소", action: onCancel).ceGhostButton().keyboardShortcut(.cancelAction)
                Button { onSave() } label: {
                    HStack(spacing: 6) {
                        if saving { ProgressView().controlSize(.small) }
                        Text(saving ? String(localized: "저장하는 중") : String(localized: "저장"))
                    }
                }
                .ceProminentButton()
                .disabled(!draft.canSave || saving)
                .keyboardShortcut(.defaultAction)
                .layoutProbe("record.save")
            }
        }
        .onAppear { focused = true }
        .layoutProbe("record.editor")
    }

    private func field(_ title: String, text: Binding<String>, lines: ClosedRange<Int>) -> some View {
        VStack(alignment: .leading, spacing: isMac ? 4 : 6) {
            HStack {
                Text(title).font((isMac ? CEFont.caption : CEFont.secondary).weight(.semibold)).foregroundStyle(isMac ? CE.ink3 : CE.ink2)
                Spacer(minLength: 4)
                let count = DecisionRecordDraft.oneLine(text.wrappedValue).count
                // iPhone 은 한도가 가까울 때만 글자 수를 보인다.
                if isMac || count > DecisionRecordDraft.limit - 50 {
                    Text("\(count)/\(DecisionRecordDraft.limit)").font(isMac ? CEFont.caption : CEFont.secondary).monospacedDigit()
                        .foregroundStyle(count > DecisionRecordDraft.limit ? CE.danger : isMac ? CE.ink3 : CE.ink2)
                }
            }
            // iPhone: 칸 이름이 바로 위에 있어 빈 칸에 같은 글을 또 쓰지 않는다(접근성 이름은 그대로).
            TextField(title, text: Binding(get: { text.wrappedValue }, set: { text.wrappedValue = $0.replacingOccurrences(of: "\n", with: " ") }),
                      prompt: isMac ? nil : Text(verbatim: " "), axis: .vertical)
                .lineLimit(lines)
                .lineSpacing(CELeading.spacing(15, 1.5))
                .ceField()
                #if os(iOS)
                .submitLabel(.done)
                #endif
        }
    }
}
