import SwiftUI

// 0.4.0 지난 결재의 답을 더는 따르지 않기(POST /api/decisions/:id/retire). 표시만 바꾼다: 답과 기록, 끝난 일과 코드는 그대로다.
// 코드 되돌리기(RestoreView)와 헷갈리지 않게 '되돌리기'라고 부르지 않는다. 결정 기록은 DecisionRecordView 의 같은 이름 단추가 한다.

enum DecisionRetireText {
    static var stop: String { String(localized: "더는 따르지 않기") }
    static var resume: String { String(localized: "다시 따르기") }
    static var confirm: String { String(localized: "이 답을 더는 따르지 않을까요?") }
    static var confirmDetail: String { String(localized: "비서와 팀이 앞으로 이 답을 근거로 일하지 않아요. 기록은 남고, 이미 끝난 일과 코드는 그대로예요.") }
    static var failed: String { String(localized: "바꾸지 못했어요. 다시 눌러 주세요.") }
    static func kept(_ count: Int) -> String { String(localized: "이 답과 이어진 결정 기록 \(count)개는 계속 따라요. 바꾸려면 결정 기록을 열어 주세요.") }
    static func state(_ decision: Decision) -> String? {
        guard let at = decision.retiredAt else { return nil }
        let day = parseISODate(at).map { appFormatted($0, ko: "M월 d일", en: "MMMd") }
        return [String(localized: "지금은 따르지 않아요"), day].compactMap { $0 }.joined(separator: " · ")
    }
}

/// 서버의 답: 바뀐 카드와, 그 답과 이어졌지만 아직 따르는 결정 기록. 기록은 함께 끝나지 않는다.
struct DecisionRetireResult: Decodable, Sendable {
    let decision: Decision
    let keptRules: Int
    private struct Kept: Decodable { var keptRules: [Rule]?; struct Rule: Decodable { var id: String } }
    init(from decoder: any Decoder) throws {
        decision = try Decision(from: decoder)
        keptRules = (try? Kept(from: decoder))?.keptRules?.count ?? 0
    }
}

extension Decision {
    /// 답이 남아 있어 따를 것이 있는 결재인가(서버의 decision-retire.ts 와 같다). 한 번 하고 끝나는 카드(사용 한도, 도구 승인, 반영·올리기)는 아니다.
    var holdsAnswer: Bool {
        kind == nil && change == nil && (status == "answered" || status == "delivered" || status == "closed" && closeKind == "decided")
    }
}

extension AppStore {
    /// 지난 기록을 찾는 비서가 있는 프로젝트에만 있다.
    var usesRetire: Bool { serverFeatures.recall && projectSecretary != nil && !isArchive }
    func canRetire(_ decision: Decision) -> Bool { usesRetire && decision.projectId == selectedProjectID && decision.holdsAnswer }

    /// 바뀐 카드. 실패하면 nil 이고 까닭은 errorMessage 에 있다.
    func retireDecision(_ decision: Decision, retired: Bool) async -> DecisionRetireResult? {
        await mutate("decision:\(decision.id)") { try await $0.retireDecision(id: decision.id, retired: retired) }
    }
}

/// 답한 카드의 '지금은 따르지 않아요' 한 줄.
struct DecisionRetiredLine: View {
    @Environment(AppStore.self) private var store
    let decision: Decision
    var body: some View {
        if store.usesRetire, let text = DecisionRetireText.state(decision) {
            Label(text, systemImage: "bookmark.slash").font(CEFont.note).foregroundStyle(CE.attention).monospacedDigit()
                .fixedSize(horizontal: false, vertical: true).padding(.top, 2)
        }
    }
}

/// '더는 따르지 않기'와 '다시 따르기'. 지난 결재마다 붙으므로 글자만 있는 조용한 단추다. 부르는 쪽이 store.canRetire 를 먼저 본다.
struct DecisionRetireControl: View {
    @Environment(AppStore.self) private var store
    let decision: Decision
    /// 받아 둔 목록 밖의 오래된 카드는 스스로 새로 읽히지 않는다. 바뀐 카드를 부른 쪽에 준다.
    var onChange: (Decision) -> Void = { _ in }
    @State private var asking = false
    @State private var busy = false
    @State private var problem: String?
    /// 방금 따르지 않기로 한 답과 이어진 결정 기록 수.
    @State private var kept = 0

    var body: some View {
        let retired = decision.retiredAt != nil, name = retired ? DecisionRetireText.resume : DecisionRetireText.stop
        VStack(alignment: .leading, spacing: 4) {
            Button { if retired { change(to: false) } else { asking = true } } label: {
                HStack(spacing: 6) {
                    Text(name).font(CEFont.note.weight(.semibold)).foregroundStyle(CE.ink2)
                    if busy { ProgressView().controlSize(.small) }
                }
                .frame(minHeight: isMac ? 30 : 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(busy || !store.canWrite)
            .accessibilityLabel("\(decision.title) \(name)")
            .confirmationDialog(DecisionRetireText.confirm, isPresented: $asking, titleVisibility: .visible) {
                Button(DecisionRetireText.stop) { change(to: true) }
                Button("취소", role: .cancel) {}
            } message: { Text(DecisionRetireText.confirmDetail) }
            if retired, kept > 0 { Text(DecisionRetireText.kept(kept)).font(CEFont.note).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true) }
            if let problem { ErrorLine(text: problem) }
        }
    }

    private func change(to retired: Bool) {
        guard !busy else { return }
        busy = true; problem = nil
        Task {
            if let changed = await store.retireDecision(decision, retired: retired) { kept = changed.keptRules; onChange(changed.decision) }
            else { problem = store.errorMessage ?? DecisionRetireText.failed }
            busy = false
        }
    }
}
