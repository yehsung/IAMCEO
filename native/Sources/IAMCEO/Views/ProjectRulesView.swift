import Foundation
import Observation
import SwiftUI

// 0.2.13: 대표 상시 규칙 보기·빼기. GET /api/projects/:id/rules 로 읽고 DELETE /api/projects/:id/rules/:rule 로 하나씩 뺀다.
// 규칙은 대표가 대화로 "앞으로는 늘 ~해"라고 하면 총괄(본사는 본사 AI)이 대표 원문을 근거로 남긴다. 여기서는 더하지 않는다.
// 들어오는 곳: 프로젝트 설정(프로젝트 › 고치기)의 '상시 규칙' 줄, Mac 왼쪽 프로젝트 줄의 오른쪽 클릭 메뉴, iPhone 의 프로젝트 메뉴와
// 설정 › 프로젝트의 ⋯ 메뉴. 옛 서버는 경로를 모른다(404 route_not_found): 프로젝트 설정의 줄은 숨기고, 메뉴로 연 화면은
// '서버를 업데이트하면 보입니다'를 보인다(오류로 다루지 않는다).
// 실시간 이벤트에 규칙 변경이 없어서 화면을 열 때와 다시 확인할 때(↻, iPhone 은 당겨서 새로 고침) 읽는다.

/// 살아 있는 상시 규칙 한 줄(shared/types.ts OwnerRule).
struct OwnerRule: Decodable, Sendable, Equatable, Identifiable {
    var id: String
    var text: String
    /// 근거가 된 대표 원문(서버가 한 줄로 펴고 500자에서 자른 것).
    var quote: String
    var sourceId: String?
    /// 대표가 그 말을 쓴 때. 모르면 nil.
    var sourceAt: String?
    /// 남긴 세션의 화면 이름(총괄·본사 AI).
    var addedBy: String
    var createdAt: String
    // 0.3.0 결정 기록(S9): 비서가 남긴 기록에만 있다. 0.3.1 에서 앱이 읽기 시작했다. 모르는 값은 nil(종류 nil = 규칙).
    /// "rule" 늘 지킬 규칙 · "decision" 이번에 정한 결정.
    var kind: String? = nil
    var reason: String? = nil
    /// 이 기록이 대신한 앞 기록 id.
    var supersedes: String? = nil
    /// 이 기록을 대신한 뒤 기록 id(지난 기록에만).
    var supersededBy: String? = nil
    // 0.3.1(R3): 모드가 켜진 프로젝트의 응답에만 있다. 모르는 sourceKind·endedAs 값은 nil.
    /// 근거 글의 종류: "message"·"decision"·"todo"·"goal".
    var sourceKind: String? = nil
    /// 대표가 앱에서 직접 쓴 기록.
    var ownerWritten: Bool = false
    /// 이 결정이 묶인 요청(`rq_…`).
    var requestId: String? = nil
    /// 지난 기록(past)에만: 뺀 때·뺀 이·끝난 까닭("superseded"·"removed"·"request_closed")·대표가 앱에서 뺐나.
    var removedAt: String? = nil
    var removedBy: String? = nil
    var endedAs: String? = nil
    var removedByOwner: Bool = false

    enum CodingKeys: String, CodingKey {
        case id, text, quote, sourceId, sourceAt, addedBy, createdAt
        case kind, reason, supersedes, supersededBy, sourceKind, ownerWritten, requestId, removedAt, removedBy, endedAs, removedByOwner
    }

    init(id: String, text: String, quote: String = "", sourceId: String? = nil, sourceAt: String? = nil, addedBy: String = "", createdAt: String = "",
         kind: String? = nil, reason: String? = nil, supersedes: String? = nil, supersededBy: String? = nil, sourceKind: String? = nil,
         ownerWritten: Bool = false, requestId: String? = nil, removedAt: String? = nil, removedBy: String? = nil, endedAs: String? = nil, removedByOwner: Bool = false) {
        self.id = id; self.text = text; self.quote = quote; self.sourceId = sourceId; self.sourceAt = sourceAt; self.addedBy = addedBy; self.createdAt = createdAt
        self.kind = kind; self.reason = reason; self.supersedes = supersedes; self.supersededBy = supersededBy; self.sourceKind = sourceKind
        self.ownerWritten = ownerWritten; self.requestId = requestId; self.removedAt = removedAt; self.removedBy = removedBy; self.endedAs = endedAs; self.removedByOwner = removedByOwner
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // id 와 글이 없으면 규칙이 아니다(그 원소만 버린다).
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        quote = c.lenient(String.self, forKey: .quote) ?? ""
        sourceId = c.lenient(String.self, forKey: .sourceId)
        sourceAt = c.lenient(String.self, forKey: .sourceAt)
        addedBy = c.lenient(String.self, forKey: .addedBy) ?? ""
        createdAt = c.lenient(String.self, forKey: .createdAt) ?? ""
        kind = c.lenient(String.self, forKey: .kind).flatMap { ["rule", "decision"].contains($0) ? $0 : nil }
        reason = c.lenient(String.self, forKey: .reason)
        supersedes = c.lenient(String.self, forKey: .supersedes)
        supersededBy = c.lenient(String.self, forKey: .supersededBy)
        sourceKind = c.lenient(String.self, forKey: .sourceKind).flatMap { ["message", "decision", "todo", "goal"].contains($0) ? $0 : nil }
        ownerWritten = c.lenient(Bool.self, forKey: .ownerWritten) ?? false
        requestId = c.lenient(String.self, forKey: .requestId)
        removedAt = c.lenient(String.self, forKey: .removedAt)
        removedBy = c.lenient(String.self, forKey: .removedBy)
        endedAs = c.lenient(String.self, forKey: .endedAs).flatMap { ["superseded", "removed", "request_closed"].contains($0) ? $0 : nil }
        removedByOwner = c.lenient(Bool.self, forKey: .removedByOwner) ?? false
    }
}

/// GET /api/projects/:id/rules.
struct OwnerRuleList: Decodable, Sendable, Equatable {
    var rules: [OwnerRule]
    /// 프로젝트마다 살아 있을 수 있는 규칙 수(30). 모르면 nil.
    var limit: Int?
    /// 0.3.1(R3): "decisions" 면 비서 모드가 켜진 프로젝트('결정 기록' 화면). 없으면(꺼짐·옛 서버) 지금 '상시 규칙' 화면.
    var mode: String? = nil
    /// 0.3.1(mode 일 때만): 지난 기록(대신됨·뺌) 전체 수.
    var pastCount: Int? = nil
    /// 0.3.1: ?history=1 일 때만. 지난 기록, 최근에 끝난 것부터. 없으면 빈 목록.
    var past: [OwnerRule] = []

    enum CodingKeys: String, CodingKey { case rules, limit, mode, pastCount, past }
    init(rules: [OwnerRule] = [], limit: Int? = nil, mode: String? = nil, pastCount: Int? = nil, past: [OwnerRule] = []) {
        self.rules = rules; self.limit = limit; self.mode = mode; self.pastCount = pastCount; self.past = past
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // 규칙 목록이 없으면 이 경로의 답이 아니다.
        rules = try c.requiredLossyArray(OwnerRule.self, forKey: .rules)
        limit = c.lenient(Int.self, forKey: .limit)
        mode = c.lenient(String.self, forKey: .mode)
        pastCount = c.lenient(Int.self, forKey: .pastCount)
        past = c.lenientArray(OwnerRule.self, forKey: .past) ?? []
    }

    /// 한도까지 찼다(총괄이 새 규칙을 남기지 못한다).
    var isFull: Bool { limit.map { $0 > 0 && rules.count >= $0 } ?? false }
    /// 0.3.1: '결정 기록' 화면으로 그릴 응답인가(모드가 켜진 프로젝트의 0.3.1+ 서버 응답).
    var isDecisionRecord: Bool { mode == "decisions" }
}

/// 화면 글자. 시험이 같은 함수를 부른다.
enum ProjectRulesText {
    static let title = String(localized: "상시 규칙")
    static let intro = String(localized: "대화에서 정한 일하는 방식입니다. 이 프로젝트의 세션이 모두 늘 따릅니다.")
    static let emptyTitle = String(localized: "상시 규칙이 없습니다")
    static func emptyDetail(isHq: Bool) -> String {
        isHq ? String(localized: "대화에서 \"앞으로는 늘 ~해\"라고 하면 본사 AI가 여기에 남깁니다.")
             : String(localized: "대화에서 \"앞으로는 늘 ~해\"라고 하면 여기에 남습니다.")
    }
    static let unsupportedTitle = String(localized: "서버가 옛 버전이라 상시 규칙을 볼 수 없습니다")
    static let unsupportedDetail = String(localized: "서버를 업데이트하면 여기에서 보고 뺄 수 있습니다.")
    static let loadFailed = String(localized: "상시 규칙을 불러오지 못했습니다.")
    static let removeFailed = String(localized: "규칙을 빼지 못했습니다.")
    static let removed = String(localized: "규칙을 삭제했습니다. 팀은 다음 일부터 따르지 않습니다.")
    static let alreadyRemoved = String(localized: "다른 곳에서 이미 뺀 규칙입니다.")
    static let demo = String(localized: "샘플에서는 상시 규칙을 뺄 수 없습니다")
    static let refresh = String(localized: "상시 규칙 다시 확인")

    static func full(limit: Int) -> String {
        String(localized: "상시 규칙이 \(limit)개로 가득 찼습니다. 새 규칙을 남기려면 낡은 규칙을 먼저 빼세요.")
    }
    /// 근거 원문 줄. 원문이 없으면(옛 기록) 빈 글.
    static func quoteLine(_ rule: OwnerRule) -> String {
        rule.quote.isEmpty ? "" : String(localized: "대표 원문 “\(rule.quote)”")
    }
    /// 남긴 세션과 때: '총괄 남김 · 11월 20일'. 때는 대표가 말한 때(없으면 남긴 때).
    static func meta(_ rule: OwnerRule, now: Date = Date()) -> String {
        let when = relativeTime(rule.sourceAt ?? rule.createdAt, now: now)
        // 서버가 적는 '대표(Mac 앱)'은 한국어로만 저장된다. 영어 화면에서는 앱 글로 보인다.
        let who = rule.addedBy.isEmpty ? "" : AppLanguage.current == .en && rule.addedBy.hasPrefix("대표")
            ? String(localized: "대표님 남김") : String(localized: "\(rule.addedBy) 남김")
        return [who, when].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    /// 프로젝트 설정 줄의 요약.
    static func count(_ count: Int) -> String {
        count == 0 ? String(localized: "없음") : String(localized: "규칙 \(count)개")
    }
    static let confirmTitle = String(localized: "이 상시 규칙을 뺄까요?")
    static func confirmMessage(_ rule: OwnerRule) -> String {
        String(localized: "“\(rule.text)”\n팀은 다음 일부터 이 규칙을 따르지 않습니다. 다시 추가하려면 대화에서 말하면 됩니다.")
    }
}

/// 한 프로젝트의 상시 규칙 목록 상태. 연결이나 프로젝트가 바뀌면 앞의 목록을 지운다.
@MainActor @Observable final class ProjectRulesPanel {
    private(set) var list: OwnerRuleList?
    /// 서버가 이 경로를 모른다(옛 서버). 오류가 아니다.
    private(set) var unsupported = false
    private(set) var loading = false
    private(set) var error: String?
    private(set) var removing: String?
    private(set) var removeError: String?
    /// 마지막으로 뺀 결과(성공·이미 빠짐). 다른 규칙을 빼거나 연결·프로젝트가 바뀌면 지운다.
    private(set) var notice: String?
    private var token = 0
    private var owner: String?

    /// 이 서버·이 프로젝트에 붙인다. 바뀌었으면 앞의 것을 지우고 읽는다.
    /// history: 0.3.1 결정 기록(모드 켜진 프로젝트, capabilities.decisionRecord)이면 지난 기록(past)까지 읽는다(?history=1).
    func attach(_ api: APIClient?, projectID: String, history: Bool = false) async {
        let key = api.map { "\(ObjectIdentifier($0).hashValue)|\(projectID)" }
        if key != owner { reset(); owner = key }
        await load(api, projectID: projectID, history: history)
    }

    func reset() {
        token &+= 1
        list = nil; unsupported = false; loading = false; error = nil; removing = nil; removeError = nil; notice = nil
    }

    /// 옛 서버(경로 없음)의 답인가. 이 경로가 있는 서버의 404(없는 프로젝트·보관한 프로젝트·없는 규칙)와
    /// 샘플이 빼기를 받지 않는 501(sample_unsupported, 까닭을 보인다)은 아니다.
    static func isUnsupported(_ failure: APIError) -> Bool {
        guard [404, 405, 501].contains(failure.status) else { return false }
        return !["project_not_found", "project_archived", "rule_not_found", "sample_unsupported"].contains(failure.code ?? "")
    }

    /// 다시 읽는 동안에도 마지막 목록은 그대로 둔다.
    func load(_ api: APIClient?, projectID: String, history: Bool = false) async {
        guard let api else { return }
        token &+= 1
        let mine = token
        loading = true
        defer { if mine == token { loading = false } }
        do {
            let result: OwnerRuleList = try await api.request("/api/projects/\(APIClient.segment(projectID))/rules" + (history ? "?history=1" : ""))
            guard mine == token else { return }
            list = result; unsupported = false; error = nil
        } catch let failure as APIError where Self.isUnsupported(failure) {
            guard mine == token else { return }
            list = nil; unsupported = true; error = nil
        } catch is CancellationError {
        } catch {
            guard mine == token, !Task.isCancelled else { return }
            self.error = Self.message(error, fallback: ProjectRulesText.loadFailed)
        }
    }

    /// 하나를 뺀다. 뺀 뒤(이미 빠졌어도) 목록을 다시 읽는다. 뺐거나 이미 빠져 있었으면 true.
    /// removedText·alreadyText·history: 0.3.1 결정 기록 화면이 자기 글과 지난 기록 읽기로 바꾼다(상시 규칙 화면은 기본값 그대로).
    @discardableResult func remove(_ rule: OwnerRule, api: APIClient?, projectID: String, removedText: String = ProjectRulesText.removed,
                                   alreadyText: String = ProjectRulesText.alreadyRemoved, history: Bool = false) async -> Bool {
        guard let api, removing == nil else { return false }
        let mine = token
        removing = rule.id; removeError = nil; notice = nil
        // 뺀 뒤 다시 읽기(load)가 token 을 올리므로 token 이 아니라 이 규칙으로 푼다. 연결이 바뀌면 reset 이 이미 비웠다.
        defer { if removing == rule.id { removing = nil } }
        do {
            struct Result: Decodable, Sendable { let notified: Int? }
            let _: Result = try await api.request("/api/projects/\(APIClient.segment(projectID))/rules/\(APIClient.segment(rule.id))", method: "DELETE")
            guard mine == token else { return true }
            list?.rules.removeAll { $0.id == rule.id }
            notice = removedText
            await load(api, projectID: projectID, history: history)
            return true
        } catch let failure as APIError where failure.code == "rule_not_found" {
            // 다른 기기나 총괄이 먼저 뺐다. 목록만 맞춘다.
            guard mine == token else { return true }
            list?.rules.removeAll { $0.id == rule.id }
            notice = alreadyText
            await load(api, projectID: projectID, history: history)
            return true
        } catch let failure as APIError where Self.isUnsupported(failure) {
            // 읽은 뒤 서버가 옛 판으로 돌아갔다.
            guard mine == token else { return false }
            list = nil; unsupported = true
            return false
        } catch is CancellationError {
            return false
        } catch {
            guard mine == token, !Task.isCancelled else { return false }
            removeError = Self.message(error, fallback: ProjectRulesText.removeFailed)
            return false
        }
    }

    /// 0.3.1 결정 기록 화면이 쓰기(더하기·고치기) 결과를 같은 알림 자리에 보인다.
    func setNotice(_ text: String?) { notice = text; removeError = nil }

    static func message(_ error: Error, fallback: String) -> String {
        if let failure = error as? APIError, !failure.message.isEmpty { return failure.localizedDescription }
        if error is URLError { return String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") }
        return fallback
    }
}

/// 상시 규칙 창(Mac 시트·iPhone 시트 같은 모양).
struct ProjectRulesView: View {
    let projectID: String
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var panel = ProjectRulesPanel()
    @State private var confirming: OwnerRule?
    /// 0.3.1 결정 기록의 편집 창(같은 시트 안에서 바꿔 끼운다). 편집 중이면 닫기·Esc 가 편집만 닫는다.
    @State private var editor: DecisionRecordDraft?

    private var project: ProjectSummary? { store.projects.first { $0.id == projectID } }
    private var isHq: Bool { project?.isHq == true || projectID == "hq" }
    private var canRemove: Bool { !store.isDemo && store.connectionStatus == .connected && panel.removing == nil }
    /// 0.3.1(A9): 응답이 mode "decisions" 면 결정 기록 화면. 첫 읽기 전에는 이 프로젝트가 비서 모드인지(새 서버)로 제목만 정한다.
    private var isRecord: Bool { panel.list.map(\.isDecisionRecord) ?? (!panel.unsupported && store.decisionRecordMode(projectID)) }
    /// 지난 기록까지 읽을까(새 서버 + 결정 기록).
    private var wantsHistory: Bool { store.serverDecisionRecord && isRecord }

    var body: some View {
        CESheet(isRecord ? DecisionRecordText.title : ProjectRulesText.title, subtitle: isMac || projectID != store.selectedProjectID ? project?.name : nil,
                icon: isRecord ? "checklist" : "list.bullet.clipboard", width: 560,
                onClose: isRecord ? { if editor != nil { editor = nil } else { dismiss() } } : nil) {
            if let list = panel.list, list.isDecisionRecord {
                DecisionRecordContent(projectID: projectID, panel: panel, list: list, editor: $editor, history: wantsHistory)
            } else {
                VStack(alignment: .leading, spacing: CESpace.s) {
                    header
                    content
                }
            }
        }
        .task(id: reloadKey) { await panel.attach(store.api, projectID: projectID, history: wantsHistory) }
        // 처음 읽은 답이 결정 기록이면(메뉴가 모드를 몰랐을 때) 지난 기록까지 다시 읽는다.
        .onChange(of: wantsHistory) { _, wants in if wants { Task { await panel.load(store.api, projectID: projectID, history: true) } } }
        // 비서·PM·다른 기기가 기록을 바꾸면(Project.secretary.recordRevision) 열린 화면이 다시 읽는다. 고른 프로젝트만 안다.
        .onChange(of: projectID == store.selectedProjectID ? store.recordRevision : nil) { old, new in
            if old != nil || new != nil { Task { await panel.load(store.api, projectID: projectID, history: wantsHistory) } }
        }
        #if os(iOS)
        .refreshable { await panel.load(store.api, projectID: projectID, history: wantsHistory) }
        #endif
        .confirmationDialog(ProjectRulesText.confirmTitle, isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible, presenting: confirming) { rule in
            Button("빼기", role: .destructive) { Task { await panel.remove(rule, api: store.api, projectID: projectID) } }
            Button("취소", role: .cancel) {}
        } message: { rule in
            Text(ProjectRulesText.confirmMessage(rule))
        }
    }

    /// 연결이 바뀌면 다시 읽는다.
    private var reloadKey: String { "\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none")|\(projectID)" }

    /// 한 줄 설명과 다시 확인(↻).
    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(ProjectRulesText.intro).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if !panel.unsupported {
                SettingsRefreshButton(label: ProjectRulesText.refresh, busy: panel.loading) { Task { await panel.load(store.api, projectID: projectID) } }
                    .disabled(store.api == nil)
            }
        }
        .padding(.bottom, 4)
    }

    @ViewBuilder private var content: some View {
        if store.isDemo { InlineNotice(tone: .accent, icon: "eye", title: ProjectRulesText.demo) }
        if let notice = panel.notice { InlineNotice(tone: .success, icon: "checkmark.circle", title: notice) }
        if let problem = panel.removeError { InlineNotice(tone: .danger, title: problem) }
        if panel.unsupported {
            InlineNotice(tone: .neutral, icon: "arrow.up.circle", title: ProjectRulesText.unsupportedTitle, detail: ProjectRulesText.unsupportedDetail)
        } else if let list = panel.list {
            if let error = panel.error { InlineNotice(tone: .danger, title: error) }
            if list.isFull, let limit = list.limit { InlineNotice(tone: .attention, title: ProjectRulesText.full(limit: limit)) }
            if list.rules.isEmpty {
                EmptyTile(icon: "list.bullet.clipboard", title: ProjectRulesText.emptyTitle, detail: ProjectRulesText.emptyDetail(isHq: isHq))
            } else {
                ForEach(list.rules) { rule in row(rule) }
            }
        } else if let error = panel.error {
            InlineNotice(tone: .danger, title: ProjectRulesText.loadFailed, detail: error,
                         actionTitle: String(localized: "다시 시도"), action: { Task { await panel.load(store.api, projectID: projectID) } })
        } else {
            EmptyTile(loading: true, title: String(localized: "불러오는 중"))
        }
    }

    /// 규칙 한 줄: 규칙 글(14.5/600), 그 아래 대표 원문(12.5 ink-2)과 남긴 세션·때(12 ink-3), 오른쪽에 빼기.
    /// 보관함 줄과 같은 옅은 판 위에 둔다.
    private func row(_ rule: OwnerRule) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        let quote = ProjectRulesText.quoteLine(rule)
        let meta = ProjectRulesText.meta(rule)
        return HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 5) {
                Text(rule.text).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                    .lineSpacing(CELeading.body)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                if !quote.isEmpty {
                    Text(quote).font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta)
                        .lineLimit(isMac ? 3 : nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .help(rule.quote)
                }
                if !meta.isEmpty {
                    Text(meta).font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button { confirming = rule } label: {
                HStack(spacing: 6) {
                    if panel.removing == rule.id { ProgressView().controlSize(.small) }
                    Text(panel.removing == rule.id ? "빼는 중" : "빼기").foregroundStyle(canRemove ? CE.danger : CE.ink3)
                }
            }
            .ceSecondaryButton()
            .ceCompactControl()
            .fixedSize()
            .disabled(!canRemove)
            .accessibilityLabel("\(rule.text) 빼기")
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(CE.wash.opacity(0.04), in: shape)
        .overlay { shape.strokeBorder(CE.wash.opacity(0.09)) }
        .accessibilityElement(children: .contain)
    }
}

/// 프로젝트 설정 창의 '상시 규칙' 줄: 몇 개인지와 '보기…'. 옛 서버(경로 없음)면 그리지 않는다.
struct ProjectRulesField: View {
    let projectID: String
    @Environment(AppStore.self) private var store
    @State private var panel = ProjectRulesPanel()
    @State private var showRules = false

    /// 0.3.1(A9): 비서 모드 프로젝트(새 서버)면 '결정 기록'.
    private var record: Bool { panel.list?.isDecisionRecord == true }

    var body: some View {
        Group {
            if !panel.unsupported {
                SetupField(record ? DecisionRecordText.title : ProjectRulesText.title,
                           hint: record ? DecisionRecordText.fieldHint : ProjectRulesText.emptyDetail(isHq: projectID == "hq" || store.projects.first { $0.id == projectID }?.isHq == true)) {
                    HStack(spacing: 10) {
                        Text(summary).font(SetupFont.value).foregroundStyle(panel.list == nil ? CE.ink2 : CE.ink)
                        Spacer(minLength: 8)
                        Button("보기…") { showRules = true }.ceSecondaryButton()
                            .accessibilityLabel(record ? DecisionRecordText.title : ProjectRulesText.title)
                    }
                }
            }
        }
        .task(id: store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "none") { await panel.attach(store.api, projectID: projectID) }
        // 창에서 뺐으면 닫을 때 다시 센다.
        .sheet(isPresented: $showRules, onDismiss: { Task { await panel.load(store.api, projectID: projectID) } }) {
            ProjectRulesView(projectID: projectID)
        }
    }

    private var summary: String {
        if let list = panel.list { return list.isDecisionRecord ? DecisionRecordText.count(list.rules.count) : ProjectRulesText.count(list.rules.count) }
        if panel.error != nil { return String(localized: "확인하지 못함") }
        return String(localized: "불러오는 중")
    }
}
