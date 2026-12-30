import SwiftUI

// MARK: - 0.3.1 대화 안 결재 카드 + 다르게 답하기 (명세 §5 A4, ux-design U3, plan-reading-reanswer (2))
//
// 비서 칸에서 비서 글이 결재(decisionId)를 가리키고 그 결재가 열려 있으면, 말풍선 아래에 결재 카드를 그린다. 결재함의 답 부분을
// 그대로 쓴다: 선택지 단추(OptionTile, 권장은 채움), 고른 뒤 확인 막대(ConfirmBar)로 한 번 더 누르고, store.answerDecision 으로
// 비서를 거치지 않고 바로 답한다. 메모가 필요하면 '메모로 답하기'(시트, 결재함과 같은 메모 초안), '결재함에서 보기'.
// 답한 뒤에는 '답함: 파랑으로' 한 줄로 접힌다. 비서가 대표 말로 답한 카드는 '대표님 말로 답함' 꼬리표와, 새 서버
// (capabilities.decisionReanswer)이고 서버가 기간 안이라고 준 카드(reanswerableUntil)면 '다르게 답하기'(시트, POST /reanswer).
// 사용 한도 카드처럼 답하는 길이 다른 카드와, 화면에 없는(더 오래된) 결재는 예전 칩('결재함에서 답하기') 그대로다.
// 0.3.4: 도구 승인·터미널 확인 창 카드는 결재함과 같은 속(ToolPermissionPanel)으로 여기서 바로 답한다.
// 0.4.0: 사이트 로그인 카드(Decision.siteLogin)는 결재함과 같은 속(SiteLoginCard)을 그린다. 메모·선택지 단추는 두지 않는다.

/// 화면 글자 한곳.
enum InlineDecisionText {
    static var openInInbox: String { String(localized: "결재함에서 보기") }
    static var seeDetail: String { String(localized: "자세히 보기 · 메모 남기기") }
    static var otherAnswers: String { String(localized: "다른 답") }
    static func confirm(_ label: String) -> String { String(localized: "'\(label)'\(particleRo(label)) 결정") }
    static var answerWithMemo: String { String(localized: "메모 남기기") }
    /// 경고 한 줄. 모든 카드가 고른 뒤 확인 막대를 한 번 더 누르므로, 위험한 결재만 다르게 다룬다고 읽히는 말('고른 뒤 한 번 더 확인해요')은 쓰지 않는다.
    static var irreversible: String { String(localized: "되돌리기 어려운 결정일 수 있어요.") }
    static var byOwnerWordsHelp: String { String(localized: "비서가 대표님이 대화에서 한 말을 근거로 이 결재에 답했습니다") }
    static var byOwnerWords: String { String(localized: "대표님 말로 답함") }
    static var changedByOwner: String { String(localized: "대표님이 답을 바꿈") }
    static var answerDifferently: String { String(localized: "다르게 답하기") }
    static var closed: String { String(localized: "닫힌 결재") }
    static var memoOnly: String { String(localized: "메모만") }
    /// '답함: 파랑으로'.
    static func answered(_ label: String) -> String { String(localized: "답함: \(label)") }
    /// '앞 답(비서): A · 14:02'.
    static func previous(_ label: String, at: String) -> String {
        parseISODate(at) == nil ? String(localized: "앞 답(비서): \(label)") : String(localized: "앞 답(비서): \(label) · \(clockTime(at))")
    }
    /// 다르게 답하기 단추 옆의 결과 문장.
    static func reanswerConsequence(_ decision: Decision, who: String) -> String {
        // 서버가 물은 이에게 보내는 글(ANSWER_CHANGE_TAIL)과 같은 약속만 한다: 되돌리기가 아니라 새 답에 맞게 바로잡기, 이미 나간 것은 보고.
        decision.status == "delivered" ? String(localized: "\(who)에게 바뀐 답을 전하고, 앞 답으로 한 일은 새 답에 맞게 바로잡게 합니다(이미 나간 배포·발송은 보고합니다)")
                                       : String(localized: "아직 \(who)에게 들어가기 전이라 새 답만 전합니다")
    }
    /// 남은 시간(도움말).
    static func remaining(until: String?, now: Date = Date()) -> String? {
        guard let until = parseISODate(until) else { return nil }
        let hours = Int(until.timeIntervalSince(now) / 3600)
        return hours >= 1 ? String(localized: "\(hours)시간 안에 바꿀 수 있습니다") : String(localized: "곧 바꿀 수 없게 됩니다")
    }
    static var reanswerTitle: String { String(localized: "다르게 답하기") }
    /// 답 시트 머리의 부제(제목은 본문에 크게 나오므로 머리에는 누가 물었는지만).
    static func askedBy(_ who: String) -> String { String(localized: "\(who)\(particleIGa(who)) 물은 결재") }
    static var answerTitle: String { String(localized: "결재 답하기") }
    static func secretaryAnswer(_ label: String) -> String { String(localized: "비서가 전한 답: '\(label)'") }
    static func ownerQuote(_ quote: String, owner: String? = nil) -> String {
        // 이름은 틀에서만 바꾼다. 대표가 한 말 속의 '대표님'은 그대로 둔다.
        let mark = "%@"
        return OwnerName.calling(String(localized: "근거로 든 대표님 말: '\(mark)'"), owner).replacingOccurrences(of: mark, with: quote)
    }
    static func alreadyReceived(_ who: String) -> String { String(localized: "\(who)\(particleIGa(who)) 이미 받았습니다") }
    static var sameAnswer: String { String(localized: "지금 답과 같습니다. 다른 선택지나 메모를 골라 주세요.") }
    static var changedElsewhere: String { String(localized: "다른 곳에서 답이 먼저 바뀌었습니다. 결재함에서 지금 답을 확인해 주세요.") }
}

/// 되돌리기 어려운 결재(배포·삭제·외부 공개·발송 등)인지. 서버에 따로 표지가 없어 글로 본다(서버가 표지를 주면 그것을 따르게 바꾼다).
/// 낱말 조각으로 짐작하면 '라이브러리'·'비공개'·'결제 화면'·'push notification' 같은 평범한 결재에도 경고가 붙고, 그러면 진짜 위험한
/// 결재의 경고까지 지나치게 된다(0.3.1 검토). 그래서 좁게 본다.
/// - 분명한 표현('되돌릴 수 없'·'되돌리기 어렵'·irreversible·can't be undone 등): 제목·배경·선택지 어디든. 배경에서 찾았으면 카드가
///   배경을 그리지 않으므로 그 문장을 근거로 경고 옆에 보인다.
/// - 한국어 동작 낱말: 어간 + 하다 꼴('배포할까요'·'삭제하기'·'푸시해')은 제목·선택지에서, 어간만 쓴 꼴은 선택지의 끝 낱말('지금 배포')일
///   때만(배포·삭제·발송·출시. '카드 결제'·'앱 푸시'·'전체 공개'처럼 고르는 말이 되는 것은 뺀다).
/// - 영어 동작 낱말: 제목·선택지의 첫 낱말(명령형 'Deploy now')이고 바로 뒤가 명사 묶음('Push notifications'·'Release notes')이 아닐 때.
enum DecisionRisk {
    /// 판정 결과. evidence 는 배경(detail)에서 찾은 근거 문장(제목·선택지에서 찾았으면 화면에 이미 보이므로 nil).
    struct Finding: Equatable { var evidence: String? }

    /// 되돌릴 수 없다고 분명히 적은 말(소문자로 견준다). 낱말 목록은 '|' 로 나눈 한 줄(판정용, 화면 문구 아님).
    static let phrases = list("되돌릴 수 없|되돌리기 어렵|되돌리기 힘") + ["irreversible", "can't be undone", "cannot be undone",
                          "can not be undone", "hard to undo", "hard to take back", "can't take back", "cannot take back"]
    /// 한국어 동작 어간. 뒤에 하다 꼴(verbEndings)이 붙은 낱말일 때만 동작으로 본다.
    static let koreanStems = list("배포|삭제|푸시|발송|출시|결제|공개")
    static let verbEndings = list("하기|해|해요|해줘|해도|해야|해서|합니다|합시다|할게요|할까요|할지|하자|하고|한다|하면")
    /// '지우다'의 꼴(어간이 바뀌어 따로 둔다).
    static let eraseForms = list("지우기|지워|지워요|지워줘|지울까요|지울게요|지우자|지우고|지웁니다")
    /// 선택지 끝에 어간만 와도 동작으로 보는 것('지금 배포'·'바로 삭제').
    static let bareStems = list("배포|삭제|발송|출시")
    /// 영어 동작(첫 낱말)과, 바로 뒤에 오면 명사 묶음으로 보는 낱말.
    static let englishVerbs = ["deploy", "delete", "push", "publish", "release", "ship"]
    static let nounFollowers = ["notification", "notifications", "note", "notes", "alert", "alerts", "date", "dates", "schedule", "plan",
                                "checklist", "button", "copy", "candidate"]
    private static func list(_ words: String) -> [String] { words.split(separator: "|").map(String.init) }

    static func irreversible(_ decision: Decision) -> Bool { assess(decision) != nil }

    static func assess(_ decision: Decision) -> Finding? {
        // 목록 결재는 되돌리기 어려운 항목마다 따로 표시한다.
        if decision.hasItems { return nil }
        let labels = decision.options.map(\.label)
        // 1) 분명한 표현: 제목·선택지면 근거 없이, 배경이면 그 문장을 근거로.
        if ([decision.title] + labels).contains(where: statesIrreversible) { return Finding(evidence: nil) }
        if let sentence = sentences(decision.detail).first(where: statesIrreversible) { return Finding(evidence: sentence) }
        // 2) 동작 낱말.
        if hasAction(decision.title, optionLabel: false) || labels.contains(where: { hasAction($0, optionLabel: true) }) {
            return Finding(evidence: nil)
        }
        return nil
    }

    static func statesIrreversible(_ text: String) -> Bool {
        let lower = text.lowercased().replacingOccurrences(of: "\u{2019}", with: "'")
        return phrases.contains { lower.contains($0) }
    }

    /// 글 하나에 되돌리기 어려운 동작 낱말이 있는가. optionLabel 이면 끝 낱말의 어간만 꼴도 본다.
    static func hasAction(_ text: String, optionLabel: Bool) -> Bool {
        let words = text.lowercased().split { $0.isWhitespace }.map { $0.trimmingCharacters(in: .punctuationCharacters.union(.symbols)) }
            .filter { !$0.isEmpty }
        guard !words.isEmpty else { return false }
        for word in words {
            if eraseForms.contains(word) { return true }
            for stem in koreanStems where word.hasPrefix(stem) && verbEndings.contains(String(word.dropFirst(stem.count))) { return true }
        }
        if optionLabel, let last = words.last, bareStems.contains(last) { return true }
        if words.count >= 2, words[0] == "go", words[1] == "live" { return true }
        if englishVerbs.contains(words[0]) { return words.count < 2 || !nounFollowers.contains(words[1]) }
        return false
    }

    /// 배경 글을 문장으로 나눈다(마침표·물음표·느낌표·줄바꿈). 근거로 보일 한 줄은 140자에서 자른다.
    static func sentences(_ text: String) -> [String] {
        var out: [String] = [], current = ""
        for character in text {
            if character.isNewline {
                out.append(current); current = ""
                continue
            }
            current.append(character)
            if ".!?。".contains(character) { out.append(current); current = "" }
        }
        out.append(current)
        return out.map { plainOneLine($0) }.filter { !$0.isEmpty }.map { $0.count > 140 ? String($0.prefix(139)) + "…" : $0 }
    }
}

extension Decision {
    /// R4: 비서가 대표 말로 답한 보통 결재이고, 서버가 준 '바꿀 수 있는 마지막 때'가 아직 오지 않았다(기간은 서버가 정한다).
    func canReanswer(now: Date = Date()) -> Bool {
        guard kind == nil, answeredBySecretary, status == "answered" || status == "delivered",
              let until = parseISODate(reanswerableUntil) else { return false }
        return until > now
    }
    /// 고른 선택지의 이름(없으면 메모, 둘 다 없으면 nil). 목록 결재는 답을 이으면 어느 항목의 답인지 알 수 없어 개수만 말한다(항목별 답은 DecisionItemsAnswered).
    var answerLabel: String? {
        if answeredItemCount > 0 { return String(localized: "항목 \(answeredItemCount)개") }
        if let choice {
            let label = options.first(where: { $0.k == choice })?.label ?? choice
            if !label.isEmpty { return plainOneLine(label) }
        }
        if let note = note?.trimmingCharacters(in: .whitespacesAndNewlines), !note.isEmpty { return plainOneLine(note) }
        return nil
    }
}

extension AppStore {
    /// R4 단추를 보일까: 새 서버(capabilities.decisionReanswer) + 쓸 수 있음 + 보관함 아님 + 카드가 조건에 맞음.
    func canReanswer(_ decision: Decision, now: Date = Date()) -> Bool {
        serverDecisionReanswer && canWrite && !isArchive && decision.canReanswer(now: now)
    }

    /// R4: 비서가 대표 말로 답한 결재를 대표가 다르게 다시 답한다(POST /api/decisions/:id/reanswer). 서버가 카드를 바꾸고
    /// 물은 이에게 바뀐 답을 전한다. 돌려받은 카드의 선택이 보낸 것과 다르면(같은 때 다른 답이 먼저 들어감) 실패로 본다.
    @discardableResult func reanswerDecision(_ decision: Decision, choice: String?, note: String?, fileIDs: [String] = []) async -> Bool {
        let cleaned = note.map(OwnerText.clean).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        let req = DecisionReanswerRequest(expectedVersion: decision.updatedAt, choice: choice, note: cleaned, fileIds: fileIDs.isEmpty ? nil : fileIDs)
        let result: Decision? = await mutate("decision:\(decision.id)") { api in
            try await api.send("/api/decisions/\(APIClient.segment(decision.id))/reanswer", body: req, contractVersion: strictWriteContract ? 2 : nil)
        }
        guard let result else { return false }
        if result.choice != choice {
            errorMessage = InlineDecisionText.changedElsewhere
            return false
        }
        return true
    }

    /// 0.3.4 승인 카드의 답. 보냈으면 nil, 아니면 화면에 보일 까닭. 화면 카드는 서버가 터미널에 누르고 창이 바뀐 것까지 본 뒤 답해 오래 걸린다.
    func answerToolPermission(_ decision: Decision, choice: String?, note: String?) async -> String? {
        let req = AnswerRequest(choice: choice, note: note.map(OwnerText.clean), batch: false, expectedVersion: decision.updatedAt)
        let outcome: (value: Decision?, error: Error?) = await perform("decision:\(decision.id)") { api in
            try await api.send("/api/decisions/\(APIClient.segment(decision.id))/answer", body: req, timeout: 60, contractVersion: strictWriteContract ? 2 : nil)
        }
        if outcome.value != nil { return nil }
        // 서버가 까닭을 밝힌 거절은 그 말 그대로. 답을 듣지 못했으면 갔는지 모르는 것이다.
        if let refusal = outcome.error as? APIError, refusal.status > 0 { return friendlyError(refusal.localizedDescription) }
        if outcome.error == nil, !canWrite, let errorMessage { return friendlyError(errorMessage) }
        return String(localized: "보낸 결과를 확인하지 못했습니다. 터미널을 확인해 주세요.")
    }

    /// 화면의 결재(지금 값). 결재함에서 더 불러온 끝난 카드는 store 에 없을 수 있다.
    func decision(id: String) -> Decision? { decisions.first { $0.id == id } }
}

/// 대화 안 결재 카드. 비서 칸 말풍선 아래.
struct InlineDecisionCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    let decision: Decision
    /// 0.3.4: 모아 보는 시트에서는 말풍선 폭이 아니라 시트 폭을 다 쓴다.
    var wide = false
    /// 전체 글을 보러 연 시트: 승인 카드의 글을 다 펼쳐서 연다.
    var showsAll = false
    /// 카드가 끝났다(답했거나 다른 곳에서 닫힘). 보내지 못한 까닭을 보이는 동안에는 부르지 않는다.
    var onFinished: (() -> Void)?
    @State private var choice: String?
    @State private var busy = false
    @State private var error: String?
    /// 0.3.4: iPhone 에서 접은 답한 카드를 펼쳤다.
    @State private var unfolded = false
    /// 확인 단추가 나타난 때(Return 은 막 나타난 잠깐 동안 받지 않는다).
    @State private var confirmShownAt: TimeInterval?
    /// 접힐 때 줄이 160 넘게 바뀌는 카드.
    @State private var tall = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(decision: Decision, wide: Bool = false, showsAll: Bool = false, choice: String? = nil, onFinished: (() -> Void)? = nil) {
        self.decision = decision; self.wide = wide; self.showsAll = showsAll; self.onFinished = onFinished
        _choice = State(initialValue: choice)
    }

    /// 답했거나 닫힌 카드는 iPhone 에서 한 줄로 접는다. 방금 보낸 승인 답이 막혔으면 그 까닭을 보여야 하므로 접지 않는다.
    private var messenger: Bool { ChatBubbleMetrics.messenger(desk: store.panelDesk) }
    /// Mac 의 세 칸 화면. 보관함과 비서 모드가 아닌 프로젝트의 카드는 예전 그대로다.
    private var desk: Bool { isMac && store.panelDesk }
    /// 결재함 칸이 보이는 동안 열린 결재는 한 줄로 줄인다. 고른 것과 메모는 남는다. 보내는 중이거나 시트 안의 카드는 줄이지 않는다.
    private var folded: Bool { InlineDecisionFold.applies(decision, panelShows: router.foldsInlineDecisions, wide: wide, busy: busy || decision.hasItems && router.inboxReview.items(decision.id).busy) }
    private var foldable: Bool { messenger && decision.status != "open" && (permission == nil || error == nil) }
    private var who: String { let name = store.askerName(decision); return name.isEmpty ? String(localized: "담당자") : name }
    private var picked: DecisionOption? { decision.options.first { $0.k == choice } }
    private var permission: PermissionCardInfo? { PermissionCardInfo(decision) }
    /// 로그인 카드는 단추 자리만 바뀐다. 대화 안 승인 카드는 키가 커서, 단계가 바뀌거나 답한 뒤 접힐 때 높이를 움직이면 목록이 프레임마다 다시 배치한다. 한 번에 바꾼다.
    private var steady: Bool { decision.isToolPermission && !wide || decision.isSignIn }
    private var finished: Bool { decision.status != "open" && !busy && error == nil }
    private var memo: String { drafts.memo(for: decision.id)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
    private func noteMissing(_ option: DecisionOption) -> Bool { option.needsNote && memo.isEmpty && answerFiles.ids.isEmpty }
    private var lockReason: String? {
        if store.isArchive { return nil }
        return store.uiCanWrite ? nil : (store.writeBlockedReason ?? String(localized: "프로젝트의 실행 연결을 확인해 주세요."))
    }

    var body: some View {
        let messenger = self.messenger, folded = self.folded
        let open = decision.status == "open"
        let permission = self.permission
        let shape = RoundedRectangle(cornerRadius: messenger ? ChatBubbleMetrics.radius : CERadius.r(14), style: .continuous)
        // 높이를 크게 바꾸는 접힘은 한 번에 한다(목록이 프레임마다 다시 배치하지 않게).
        let motion: Animation? = steady || isMac && (tall || reduceMotion) ? nil : isMac ? CEMotion.fold : .snappy(duration: 0.32)
        Group {
            if folded {
                InlineDecisionFoldedLine(title: decision.title, opened: router.shownDecisionID == decision.id) { router.openDecision(decision.id) }
            } else if decision.isSignIn, !open, !decision.signedIn {
                SignInSkippedRow(decision: decision)
            } else if foldable, !unfolded, !decision.signedIn {
                // 0.3.4: 답했거나 닫힌 카드는 한 줄로 접는다. 누르면 펼쳐 '다르게 답하기'와 결재함 길을 보인다.
                Button { unfolded = true } label: {
                    ChatFoldedCardLabel(icon: decision.status == "closed" ? "xmark.circle" : "checkmark.circle.fill",
                                        tint: decision.status == "closed" ? CE.ink3 : CE.success, state: summaryLine, title: decision.title, chevron: "chevron.down")
                }
                .buttonStyle(.plain)
            } else {
                Group {
                    if decision.isSignIn { SignInCard(decision: decision, lockReason: lockReason) } else if !open { answeredBody } else if let permission { permissionBody(permission) } else if desk { deskBody } else if messenger { phoneBody } else { openBody }
                }
                    .padding(.horizontal, 14).padding(.vertical, messenger ? 13 : 12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // Mac 깔끔: 카드 안의 입력칸은 바탕 색으로 칠한다(카드 색이면 밝게에서 보이지 않는다).
                    .transformEnvironment(\.ceInsideGlass) { if CE.macClean, messenger { $0 = true } }
                    .background(messenger ? ChatBubbleMetrics.messengerFill : open ? CE.violet.opacity(0.08) : CE.wash.opacity(0.04), in: shape)
                    .overlay { if !messenger { shape.strokeBorder(open ? CE.violet.opacity(0.45) : CE.wash.opacity(0.09)) } }
                    .modifier(ApprovalKeyboardShortcuts(active: takesKeys, borrowsFocus: true, enabled: !busy && lockReason == nil, chosen: choice, onNumber: { number in
                        guard let option = InboxPanelRules.option(number, in: decision) else { return false }
                        choice = option.k; error = nil
                        return true
                    }, onReturn: confirmByKey, onCancel: { choice = nil }))
                    .onGeometryChange(for: Bool.self) { $0.size.height > 204 } action: { tall = $0 }
            }
        }
        .modifier(SignInAnnouncer(decision: folded ? nil : decision))
        // 칸이 열리고 닫힐 때는 폭과 같은 순간에 움직임 없이 바뀐다.
        .transaction(value: folded) { $0.animation = nil }
        .modifier(InlineDecisionWidth(full: wide))
        .animation(motion, value: decision.status)
        .animation(steady || isMac && reduceMotion ? nil : isMac ? CEMotion.fold : .snappy(duration: 0.28), value: choice)
        .sensoryFeedback(.success, trigger: decision.status) { old, new in old == "open" && new != "open" }
        .sensoryFeedback(.error, trigger: error) { old, new in old == nil && new != nil }
        // 카드가 바뀌었으면(다시 열림·고쳐 올림) 고른 것을 지운다.
        .onChange(of: decision.updatedAt) { _, _ in choice = nil; unfolded = false }
        .onChange(of: choice) { old, now in if old == nil, now != nil { confirmShownAt = ConfirmHold.now } }
        .onChange(of: finished) { _, done in if done { onFinished?() } }
        .layoutProbe("decision.inline.\(decision.id)")
    }

    // MARK: 0.3.4 승인 카드(도구 승인·터미널 확인 창)

    private func permissionBody(_ card: PermissionCardInfo) -> some View {
        ToolPermissionPanel(decision: decision, card: card, who: who, choice: $choice,
                            note: Binding(get: { drafts.memo(for: decision.id) ?? "" }, set: { drafts.setMemo($0, for: decision.id) }),
                            busy: busy, locked: lockReason != nil || store.isArchive, lockReason: lockReason, message: error,
                            inChat: !wide, startsUnfolded: showsAll) { textOnly in
            Task { await submitPermission(card, choice: textOnly ? nil : choice) }
        }
        .onChange(of: choice) { _, now in if now != nil { error = nil } }
    }

    private func submitPermission(_ card: PermissionCardInfo, choice sent: String?) async {
        guard !busy else { return }
        busy = true; error = nil
        let refusal = await store.answerToolPermission(decision, choice: sent, note: card.note(for: sent, typed: drafts.memo(for: decision.id) ?? ""))
        busy = false; choice = nil; error = refusal
        if refusal == nil { drafts.clearMemo(decision.id) }
    }

    /// 숫자로 고르고 Return 으로 확인한다. 카드를 눌러 골랐을 때만 받고, 되돌리기 어려운 결재와 명령 승인에는 없다.
    private var takesKeys: Bool { desk && !wide && !store.isArchive && InboxPanelRules.takesKeys(decision) }
    private func confirmByKey() {
        guard let picked, !noteMissing(picked), !answerFiles.uploading, ConfirmHold.accepts(shownAt: confirmShownAt) else { return }
        Task { await submit(picked) }
    }

    /// 답 시트를 연다(iPhone·Mac 카드 공통).
    private func openSheet() { router.decisionSheet = DecisionSheetSelection(decision: decision, mode: .answer) }

    // MARK: 열린 카드(iPhone 비서 칸)

    /// 메모가 있어야 하는 선택지는 답 시트에서 적는다. 나머지는 이 자리에서 한 번 더 누르면 보낸다.
    private func pick(_ option: DecisionOption) {
        error = nil
        if noteMissing(option) { openSheet() } else { choice = option.k }
    }
    /// 0.4.0: 추천안으로 먼저 진행. '이대로 좋아요'는 그 답을 바로 보낸다(쓰던 메모도 함께).
    private var provisionalLine: some View {
        ProvisionalLine(decision: decision, locked: busy || lockReason != nil) {
            guard let option = decision.options.first(where: { $0.k == decision.provisional?.choice }) else { return }
            Task { await submit(option) }
        }
    }
    /// 배경의 첫 문장 하나.
    private var gist: String? { DecisionRisk.sentences(decision.shownDetail).first }

    /// 0.3.4: 묻는 말, 까닭 한 줄, 큰 단추 둘. 나머지 선택지·메모는 '다른 답', 배경 전체는 글을 누르면 열린다.
    @ViewBuilder private var phoneBody: some View {
        VStack(alignment: .leading, spacing: 11) {
            Button(action: openSheet) {
                VStack(alignment: .leading, spacing: 4) {
                    if wide { Text(who).font(.footnote).foregroundStyle(CE.ink2).lineLimit(1) }
                    Text(decision.title).font(.callout.weight(.semibold)).foregroundStyle(CE.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    // 되돌리기 어려운 까닭이 배경에 적혀 있으면 그 문장 하나로 말한다(같은 말을 두 번 하지 않는다).
                    let risk = DecisionRisk.assess(decision)
                    if let line = risk?.evidence ?? gist {
                        (risk?.evidence == nil ? Text(line) : Text(Image(systemName: "exclamationmark.triangle.fill")).font(.caption2).foregroundStyle(CE.attention) + Text(" \(line)"))
                            .font(.footnote).foregroundStyle(CE.ink2).lineLimit(3)
                    }
                    if let risk {
                        if risk.evidence == nil {
                            Text(InlineDecisionText.irreversible).font(.footnote).foregroundStyle(CE.attention).layoutProbe("decision.inline.warning")
                        }
                    }
                }
                .multilineTextAlignment(.leading)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(InlineDecisionText.seeDetail)
            .layoutProbe("decision.inline.detail")
            DecisionEvidenceLine(decision: decision, action: openSheet)
            provisionalLine
            DecisionChangeLink(decision: decision)
            DecisionTextCheckLine(decision: decision)
            Group {
                if let picked { VStack(spacing: 8) { phoneConfirm(picked) } } else { phoneChoices }
            }
            .transition(.blurReplace)
            .disabled(busy || lockReason != nil || store.isArchive)
            if let lockReason { Text(lockReason).font(CEFont.meta).foregroundStyle(CE.ink2) }
            if let error { ErrorLine(text: error) }
        }
        .sensoryFeedback(.selection, trigger: choice)
    }

    @ViewBuilder private var phoneChoices: some View {
        let items = decision.options
        let best = items.first { $0.k == decision.rec }
        let rest = items.filter { $0.k != best?.k }
        if decision.hasItems {
            // 0.3.5 목록 결재: 말풍선 안에서는 무엇을 묻는지 한 줄씩 보이고, 고르기는 답 시트에서 한다.
            if decision.answeredItemCount > 0 { Text(DecisionItemsText.progress(decision)).font(.footnote).foregroundStyle(CE.ink2).frame(maxWidth: .infinity, alignment: .leading) }
            Button(action: openSheet) { DecisionItemsOutline(decision: decision).contentShape(Rectangle()) }.buttonStyle(.plain)
            Button(DecisionItemsText.choose(decision), action: openSheet).buttonStyle(DecisionPillStyle(filled: true))
                .layoutProbe("decision.inline.items")
        } else if items.isEmpty {
            Button(InlineDecisionText.answerWithMemo, action: openSheet).buttonStyle(DecisionPillStyle(filled: true))
        } else if let best {
            // 글이 짧으면 나란히(추천이 오른쪽), 길면 추천을 위에 두고 쌓는다.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { secondary(rest).fixedSize(horizontal: false, vertical: true); choiceButton(best, filled: true) }
                    .lineLimit(1).environment(\.decisionPillFits, true)
                VStack(spacing: 8) { choiceButton(best, filled: true); secondary(rest) }
            }
        } else if items.count <= 3 {
            // 권장이 없으면 어느 하나를 앞세우지 않는다.
            VStack(spacing: 8) { ForEach(items, id: \.k) { choiceButton($0, filled: false) } }
        } else {
            VStack(spacing: 8) {
                ForEach(items.prefix(2), id: \.k) { choiceButton($0, filled: false) }
                otherMenu(Array(items.dropFirst(2)))
            }
        }
    }

    @ViewBuilder private func secondary(_ rest: [DecisionOption]) -> some View {
        if rest.count == 1, let other = rest.first { choiceButton(other, filled: false) } else { otherMenu(rest) }
    }

    private func choiceButton(_ option: DecisionOption, filled: Bool) -> some View {
        Button { pick(option) } label: { Text(option.label) }
            .buttonStyle(DecisionPillStyle(filled: filled))
            .accessibilityValue(filled ? String(localized: "추천") : "")
            .accessibilityHint("고른 뒤 아래 확인 버튼을 눌러야 결정이 전달됩니다")
            .layoutProbe("decision.inline.option.\(option.k)")
    }

    private func otherMenu(_ options: [DecisionOption]) -> some View {
        Menu {
            ForEach(options, id: \.k) { option in
                Button { pick(option) } label: {
                    Text(option.label)
                    if let desc = option.desc, !desc.isEmpty { Text(desc) }
                }
            }
            Divider()
            Button(action: openSheet) { Label(InlineDecisionText.answerWithMemo, systemImage: "square.and.pencil") }
        } label: { Text(InlineDecisionText.otherAnswers) }
        .menuOrder(.fixed)
        .buttonStyle(DecisionPillStyle(filled: false))
        .layoutProbe("decision.inline.other")
    }

    /// 두 번째 단계: 같은 자리의 단추가 '…로 결정'과 '취소'로 바뀐다. 처음 누름에는 아무것도 보내지 않는다.
    @ViewBuilder private func phoneConfirm(_ option: DecisionOption) -> some View {
        HeldConfirmButton { Task { await submit(option) } } label: {
            if busy { CEButtonSpinner() }
            else { Text(InlineDecisionText.confirm(option.label)) }
        }
        .buttonStyle(DecisionPillStyle(filled: true))
        .layoutProbe("decision.inline.confirm")
        Button("취소") { choice = nil }.buttonStyle(DecisionPillStyle(filled: false))
        if let hint = answerFiles.hint(memo: !memo.isEmpty, needsNote: option.needsNote, picked: true) { Text(hint).font(.footnote).foregroundStyle(CE.ink2) }
    }

    // MARK: 열린 카드(Mac 세 칸 화면)

    /// 묻는 말, 배경 두세 줄, 원래 순서의 선택지. 아래 줄은 메모로 답하기와 결재함 칸에서 다 보기.
    @ViewBuilder private var deskBody: some View {
        let risk = DecisionRisk.assess(decision)
        VStack(alignment: .leading, spacing: 11) {
            VStack(alignment: .leading, spacing: 4) {
                if wide { Text(who).font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1) }
                Text(decision.title).font(.ceSystem(size: 15, weight: .semibold)).foregroundStyle(CE.ink)
                    .lineSpacing(CELeading.spacing(15, 1.4)).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                let lead = InlineDecisionFold.lead(decision, without: risk?.evidence)
                if !lead.isEmpty {
                    Text(lead).font(.ceSystem(size: 13.5)).foregroundStyle(CE.ink2).lineSpacing(CELeading.spacing(13.5, 1.5)).lineLimit(3)
                        .layoutProbe("decision.inline.lead")
                }
            }
            if let evidence = risk?.evidence, CE.macClean {
                // iPhone 카드와 같다: 근거 문장이 이미 되돌리기 어렵다고 말하므로 같은 말을 두 번 적지 않는다. VoiceOver 는 둘 다 읽는다.
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill").font(.ceSystem(size: 12)).foregroundStyle(CE.attention).accessibilityLabel(InlineDecisionText.irreversible)
                    Text(verbatim: evidence).font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary)
                        .fixedSize(horizontal: false, vertical: true).layoutProbe("decision.inline.warning.evidence")
                }
                .accessibilityElement(children: .combine)
                .layoutProbe("decision.inline.warning")
            } else if let risk {
                VStack(alignment: .leading, spacing: 3) {
                    Label(InlineDecisionText.irreversible, systemImage: "exclamationmark.triangle").font(CEFont.secondary).foregroundStyle(CE.attention)
                        .fixedSize(horizontal: false, vertical: true)
                    if let evidence = risk.evidence {
                        Text(verbatim: "“\(evidence)”").font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta)
                            .fixedSize(horizontal: false, vertical: true).layoutProbe("decision.inline.warning.evidence")
                    }
                }
                .accessibilityElement(children: .combine)
                .layoutProbe("decision.inline.warning")
            }
            DecisionEvidenceLine(decision: decision, action: openSheet)
            provisionalLine
            DecisionChangeLink(decision: decision)
            DecisionTextCheckLine(decision: decision)
            if decision.hasItems {
                DecisionItemsPanel(decision: decision, lockReason: lockReason, session: router.inboxReview.items(decision.id)).padding(.top, 4)
            } else {
                if !decision.options.isEmpty { deskOptions }
                if let picked {
                    confirm(picked).frame(maxWidth: .infinity, alignment: .trailing)
                }
                if let lockReason { Text(lockReason).font(CEFont.meta).foregroundStyle(CE.ink2) }
            }
            if let error { ErrorLine(text: error) }
            HStack(spacing: 8) {
                if !decision.hasItems {
                    Button(InlineDecisionText.answerWithMemo, action: openSheet).modifier(MemoAnswerButton()).disabled(busy || lockReason != nil || store.isArchive)
                }
                Spacer(minLength: 0)
                Button { router.openDecision(decision.id) } label: {
                    HStack(spacing: 5) { Text("자세히 보기"); Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)) }.contentShape(Rectangle())
                }
                .layoutProbe("decision.inline.detail")
            }
            .buttonStyle(.plain).font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.ink2)
        }
    }

    /// 설명이 있거나 많으면 한 줄씩, 짧으면 같은 폭으로 나란히.
    @ViewBuilder private var deskOptions: some View {
        let items = decision.options
        let rows = VStack(spacing: 6) {
            ForEach(items, id: \.k) { option in
                InboxPanelOption(option: option, number: nil, recommended: option.k == decision.rec, picked: option.k == choice, wasLastChoice: false) { toggle(option) }
                    .layoutProbe("decision.inline.option.\(option.k)")
            }
        }
        Group {
            if items.count > 3 || items.contains(where: { $0.needsNote || !($0.desc ?? "").isEmpty }) { rows } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) {
                        ForEach(items, id: \.k) { option in
                            InlineDecisionPill(label: option.label, recommended: option.k == decision.rec, picked: option.k == choice, somethingPicked: choice != nil) { toggle(option) }
                                .layoutProbe("decision.inline.option.\(option.k)")
                        }
                    }
                    rows
                }
            }
        }
        .disabled(busy || lockReason != nil || store.isArchive)
    }

    private func toggle(_ option: DecisionOption) { choice = option.k == choice ? nil : option.k; error = nil }

    // MARK: 열린 카드(Mac)

    @ViewBuilder private var openBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                StatusDot(tone: .attention, size: 7)
                Text(who).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1)
                Text(String(localized: "결재")).font(CEFont.meta).foregroundStyle(CE.ink2)
                Spacer(minLength: 4)
                Text(relativeTime(decision.createdAt)).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2).fixedSize()
            }
            Text(decision.title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                .lineSpacing(CELeading.spacing(14.5, 1.4))
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let risk = DecisionRisk.assess(decision) {
                VStack(alignment: .leading, spacing: 3) {
                    Label(InlineDecisionText.irreversible, systemImage: "exclamationmark.triangle")
                        .font(CEFont.secondary).foregroundStyle(CE.attention).lineSpacing(CELeading.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    // 배경 문장에서 찾은 근거(카드는 배경을 그리지 않아, 없으면 까닭 없는 경고로 보인다).
                    if let evidence = risk.evidence {
                        Text(verbatim: "“\(evidence)”")
                            .font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta)
                            .fixedSize(horizontal: false, vertical: true)
                            .layoutProbe("decision.inline.warning.evidence")
                    }
                }
                .accessibilityElement(children: .combine)
                .layoutProbe("decision.inline.warning")
            }
            DecisionEvidenceLine(decision: decision, action: openSheet)
            provisionalLine
            DecisionChangeLink(decision: decision)
            DecisionTextCheckLine(decision: decision)
            if decision.hasItems {
                if let gist { Text(gist).font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary).lineLimit(3) }
                DecisionItemsPanel(decision: decision, lockReason: lockReason, session: router.inboxReview.items(decision.id)).padding(.top, 6)
                Button(InlineDecisionText.openInInbox) { router.openDecision(decision.id) }.ceGhostButton().controlSize(.small)
            } else {
                if !decision.options.isEmpty { options }
                if let picked { confirm(picked) }
                actions
                if let lockReason { Text(lockReason).font(CEFont.meta).foregroundStyle(CE.ink2) }
            }
            if let error { ErrorLine(text: error) }
        }
    }

    /// Mac 은 단추 한 줄(넘치면 줄바꿈), iPhone 은 둘이면 가로, 셋 이상이면 세로로 꽉 찬 단추(누를 자리 44).
    @ViewBuilder private var options: some View {
        let items = decision.options
        #if os(macOS)
        TeamWrapLayout(spacing: 8, lineSpacing: 8) { ForEach(items, id: \.k) { optionButton($0) } }
        #else
        if items.count <= 2 {
            HStack(spacing: 8) { ForEach(items, id: \.k) { optionButton($0).frame(maxWidth: .infinity) } }
        } else {
            VStack(spacing: 8) { ForEach(items, id: \.k) { optionButton($0).frame(maxWidth: .infinity) } }
        }
        #endif
    }

    private func optionButton(_ option: DecisionOption) -> some View {
        DecisionOptionChip(option: option, recommended: option.k == decision.rec, selected: option.k == choice, somethingPicked: choice != nil) {
            choice = option.k == choice ? nil : option.k; error = nil
        }
        .disabled(busy || lockReason != nil || store.isArchive)
        .layoutProbe("decision.inline.option.\(option.k)")
    }

    /// 결재함과 같은 두 번째 단계(처음 누름에는 아무것도 보내지 않는다). 메모가 있어야 하는 선택지는 메모로 답하기로 보낸다.
    private func confirm(_ option: DecisionOption) -> some View {
        let files = answerFiles
        let needsNote = noteMissing(option)
        return ConfirmBar(
            quoted: option.label,
            verb: String(localized: "\(particleRo(option.label)) 결정"),
            hint: files.hint(memo: !memo.isEmpty, needsNote: option.needsNote, picked: true),
            busy: busy,
            disabled: needsNote || files.uploading || lockReason != nil,
            stretch: !isMac,
            desk: desk,
            onConfirm: { Task { await submit(option) } },
            onCancel: { choice = nil })
        .transition(.opacity)
        .layoutProbe("decision.inline.confirm")
    }

    @ViewBuilder private var actions: some View {
        if messenger {
            // 0.3.4: iPhone 은 결재함으로 나가지 않는다. 배경·선택지 설명·메모가 다 있는 답 시트 하나로 연다.
            Button(InlineDecisionText.seeDetail) { router.decisionSheet = DecisionSheetSelection(decision: decision, mode: .answer) }
                .ceGhostButton().controlSize(.small)
                .disabled(busy)
                .layoutProbe("decision.inline.detail")
        } else { deskActions }
    }

    private var deskActions: some View {
        TeamWrapLayout(spacing: 8, lineSpacing: 8) {
            Button(InlineDecisionText.answerWithMemo) { router.decisionSheet = DecisionSheetSelection(decision: decision, mode: .answer) }
                .ceSecondaryButton().controlSize(.small)
                .disabled(busy || lockReason != nil || store.isArchive)
            Button(InlineDecisionText.openInInbox) { router.openDecision(decision.id) }
                .ceGhostButton().controlSize(.small)
        }
    }

    /// 결재함에서 붙여 둔 첨부. 여기서 답해도 함께 간다.
    private var answerFiles: DecisionAnswerFiles { DecisionAnswerFiles(decision, store: store, drafts: drafts) }

    private func submit(_ option: DecisionOption) async {
        guard !busy else { return }
        let files = answerFiles
        guard !files.uploading else { error = DecisionAnswerFiles.uploadingRefusal; return }
        busy = true; error = nil
        let note = memo
        let ok = await store.answerDecision(decision, choice: option.k, note: note.isEmpty ? nil : note, fileIDs: files.ids)
        busy = false
        if ok {
            files.clearSent(decision.id, drafts: drafts)
            if !note.isEmpty, drafts.memo(for: decision.id)?.trimmingCharacters(in: .whitespacesAndNewlines) == note { drafts.clearMemo(decision.id) }
            choice = nil
        } else {
            error = store.decision(id: decision.id).map { $0.status != "open" } == true
                ? String(localized: "이미 처리된 결재입니다. 내 요청의 수락은 확인하지 못해 메모를 남겼습니다.")
                : store.errorMessage.map(friendlyError) ?? String(localized: "답변 결과를 확인하지 못했습니다. 내 메모는 남겼습니다.")
        }
    }

    // MARK: 답한 카드(접힘)

    @ViewBuilder private var answeredBody: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: decision.status == "closed" ? "xmark.circle" : "checkmark.circle.fill")
                    .font(.ceSystem(size: 12, weight: .semibold))
                    .foregroundStyle(decision.status == "closed" ? CE.ink3 : CE.success)
                Text(summaryLine).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    // 접힌 줄을 눌러 펼쳤듯이, 같은 줄을 다시 눌러도 접힌다.
                    .contentShape(Rectangle())
                    .onTapGesture { if foldable { unfolded = false } }
                Button(InlineDecisionText.openInInbox) { router.openDecision(decision.id) }
                    .buttonStyle(.plain).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent).fixedSize()
                if foldable { foldButton }
            }
            Text(decision.title).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            DecisionChangeLink(decision: decision)
            if decision.answeredItemCount > 0 { DecisionItemsAnswered(items: decision.items) }
            if decision.hasReanswerableItem { DecisionItemsChangeButton(decision: decision) }
            // 승인 카드는 왜 닫혔는지(화면이 바뀜·시간이 지남 등)를 보인다. 방금 보낸 답이 막혔으면 그 까닭이 먼저다.
            if permission != nil, let why = error ?? (decision.status == "closed" ? decision.closeReason : nil) { PermissionNote(text: why) }
            if decision.answeredBySecretary {
                Tag(store.calling(InlineDecisionText.byOwnerWords), icon: "text.bubble")
                    .help(store.calling(InlineDecisionText.byOwnerWordsHelp))
                    .layoutProbe("decision.inline.secretaryTag")
            } else if let previous = decision.previousAnswer {
                HStack(spacing: 8) {
                    Tag(store.calling(InlineDecisionText.changedByOwner), icon: "arrow.triangle.2.circlepath")
                    Text(InlineDecisionText.previous(previousLabel(previous), at: previous.answeredAt)).font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
                }
            }
            if store.canReanswer(decision) {
                DecisionReanswerControl(decision: decision)
                    .padding(.top, 2)
            }
        }
    }

    /// 펼친 카드를 다시 한 줄로 접는다. 보이는 것은 화살표뿐이고 누르는 자리는 44.
    private var foldButton: some View {
        Button { unfolded = false } label: {
            Image(systemName: "chevron.up").font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink2)
                .frame(width: 28, height: 28).background(CE.wash.opacity(0.08), in: Circle())
                .contentShape(Rectangle().inset(by: -8))
        }
        .buttonStyle(.plain)
        .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
        .accessibilityLabel("접기")
        .layoutProbe("decision.inline.fold")
    }

    private var summaryLine: String {
        if decision.status == "closed" { return permission == nil ? InlineDecisionText.closed : PermissionCardInfo.closedLabel(decision) }
        return decision.answerLabel.map(InlineDecisionText.answered) ?? InlineDecisionText.answered(InlineDecisionText.memoOnly)
    }

    private func previousLabel(_ previous: DecisionPreviousAnswer) -> String {
        if let choice = previous.choice { return decision.options.first { $0.k == choice }?.label ?? choice }
        return previous.note.map(plainOneLine) ?? InlineDecisionText.memoOnly
    }
}

/// 확인 단추 옆의 글: 답과 함께 가는 것.
enum DecisionSendNote {
    static func text(memo: Bool, files: Int, uploading: Bool) -> String? {
        if uploading { return String(localized: "첨부를 올리는 중입니다") }
        if files > 0 { return memo ? String(localized: "메모와 첨부 \(files)개도 함께 보냅니다") : String(localized: "첨부 \(files)개도 함께 보냅니다") }
        return memo ? String(localized: "메모도 함께 보냅니다") : nil
    }
}

/// 대화 속 결재 카드를 한 줄로 줄이는 규칙과 카드에 보일 배경 글.
enum InlineDecisionFold {
    static func applies(_ decision: Decision, panelShows: Bool, wide: Bool = false, busy: Bool = false) -> Bool {
        panelShows && !wide && !busy && decision.status == "open"
    }
    /// 배경의 앞부분. 경고에 따로 적는 문장은 뺀다. 줄 수는 화면이 자른다.
    static func lead(_ decision: Decision, without evidence: String? = nil) -> String {
        DecisionRisk.sentences(decision.shownDetail).filter { $0 != evidence }.prefix(4).joined(separator: " ")
    }
    /// 배경이 경고의 근거 문장 하나뿐이다. 이때만 경고와 배경을 한 줄로 합친다(다른 문장이 있으면 배경을 줄이지 않는다).
    static func evidenceIsWhole(_ decision: Decision, evidence: String?) -> Bool {
        evidence.map { $0 == decision.shownDetail.trimmingCharacters(in: .whitespacesAndNewlines) } ?? false
    }
}

/// '제목 · 오른쪽에 열림'. 누르면 결재함 칸에서 그 결재를 펼친다.
private struct InlineDecisionFoldedLine: View {
    let title: String
    /// 칸에서 이 결재를 펼쳐 두었다.
    let opened: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "sidebar.right").font(.ceSystem(size: 12, weight: .medium)).foregroundStyle(CE.accent).accessibilityHidden(true)
                Text(title).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.tail)
                Text(opened ? String(localized: "오른쪽에 열림") : InlineDecisionText.openInInbox).fontWeight(.medium).foregroundStyle(CE.accent).lineLimit(1).fixedSize()
            }
            .font(.ceSystem(size: 13))
            .padding(.leading, 6).frame(minHeight: 32).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .layoutProbe("decision.inline.folded")
    }
}

/// 카드 아래 줄의 '메모 남기기': Mac 깔끔은 조용한 단추(28), 다른 테마는 글.
private struct MemoAnswerButton: ViewModifier {
    func body(content: Content) -> some View {
        if CE.macClean { content.buttonStyle(SecretaryPillStyle()) } else { content }
    }
}

/// 나란히 놓는 짧은 선택지(높이 36). 추천은 이름 옆에 적고 채운다. 다른 것을 고르면 고른 것만 채운다.
/// Mac 깔끔은 채우지 않는다: 추천은 알약, 고른 것은 한 단계 밝은 면과 체크, 채운 단추는 '…로 결정' 하나뿐이다.
struct InlineDecisionPill: View {
    let label: String
    let recommended: Bool
    let picked: Bool
    let somethingPicked: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var enabled
    @State private var hovering = false
    static func filled(picked: Bool, recommended: Bool, somethingPicked: Bool, clean: Bool) -> Bool {
        !clean && (picked || recommended && !somethingPicked)
    }
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
        let clean = CE.macClean
        let filled = Self.filled(picked: picked, recommended: recommended, somethingPicked: somethingPicked, clean: clean)
        Button(action: action) {
            HStack(spacing: 6) {
                if picked { Image(systemName: "checkmark").font(.ceSystem(size: 11, weight: .bold)).accessibilityHidden(true) }
                Text(label).font(.ceSystem(size: 14, weight: .semibold))
                if recommended { if clean { RecommendedPill() } else { Text("추천").font(.ceSystem(size: 12)).opacity(0.85) } }
            }
            .lineLimit(1).fixedSize()
            .foregroundStyle(filled ? CE.onAccent : CE.ink)
            .padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 36)
            .background(filled ? CE.accentFill : clean ? picked ? CE.pickedFill : hovering ? CE.optionHover : CE.controlFill : CE.wash.opacity(hovering ? 0.14 : 0.08), in: shape)
            .overlay { if !CE.isStandard, !CE.borderless, !filled { shape.strokeBorder(CE.line, lineWidth: CE.borderWidth) } }
            .opacity(enabled ? 1 : 0.5)
            .contentShape(shape)
            .animation(CEMotion.fade, value: picked)
        }
        .buttonStyle(OptionPressStyle())
        .ceHover($hovering)
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityHint("고른 뒤 아래 확인 버튼을 눌러야 결정이 전달됩니다")
    }
}

/// 결재에 붙은 근거(그림·자료)가 있다는 한 줄. 누르면 답 시트에서 본다. 대화 카드에는 그림을 직접 그리지 않는다(받는 동안 목록 높이가 흔들린다).
struct DecisionEvidenceLine: View {
    let decision: Decision
    let action: () -> Void

    /// '그림 3 · 첨부 1개 · 자료 1'. 붙은 것이 없으면 nil.
    static func text(_ decision: Decision) -> String? {
        let pictures = decision.images.filter(\.isImage).count, others = decision.images.count - pictures
        let parts = [pictures > 0 ? String(localized: "그림 \(pictures)") : nil,
                     others > 0 ? String(localized: "첨부 \(others)개") : nil,
                     decision.fileId != nil ? String(localized: "자료 \(1)") : nil].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    var body: some View {
        if let text = Self.text(decision) {
            Button(action: action) {
                HStack(spacing: 5) {
                    Label(text, systemImage: "paperclip").foregroundStyle(CE.macClean ? CE.ink2 : CE.accent)
                        .fixedSize(horizontal: false, vertical: true)
                    if CE.macClean { Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true) }
                }
                .quietHitArea()
            }
            .buttonStyle(.plain)
            .font(isMac ? CEFont.secondary : .footnote)
            .accessibilityHint(InlineDecisionText.seeDetail)
            .layoutProbe("decision.inline.evidence")
        }
    }
}

extension EnvironmentValues {
    @Entry var decisionPillFits = false
}

/// 카드 폭을 다 쓰는 단추(40). 채움은 강조색, 아니면 카드보다 한 단계 밝은(어두운 바탕은 옅은) 면.
struct DecisionPillStyle: ButtonStyle {
    let filled: Bool
    @Environment(\.isEnabled) private var enabled
    /// 나란히 놓을 수 있는지 재는 갈래: 글이 한 줄에 다 들어갈 때만 그 배치를 고른다.
    @Environment(\.decisionPillFits) private var oneLine
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .multilineTextAlignment(.center).lineLimit(oneLine ? 1 : 2)
            .fixedSize(horizontal: oneLine, vertical: false)
            .padding(.horizontal, 14).padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 40)
            .foregroundStyle(filled || !enabled && CE.borderless ? CE.filledInk(enabled: enabled) : CE.ink)
            .background(filled || !enabled && CE.borderless ? CE.filledFill(enabled: enabled) : CE.style.dark ? CE.wash.opacity(0.1) : CE.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .opacity(enabled && configuration.isPressed ? 0.7 : CE.filledOpacity(enabled: enabled, dimmed: 0.45))
            .scaleEffect(configuration.isPressed && !(isMac && reduceMotion) ? 0.98 : 1)
            .animation(.spring(duration: 0.25), value: configuration.isPressed)
            // 보이는 높이는 40, 누르는 자리는 44.
            .contentShape(Rectangle().inset(by: -2))
    }
}

/// 카드 폭: 받은 말풍선과 같은 규칙.
private struct InlineDecisionWidth: ViewModifier {
    var full = false
    func body(content: Content) -> some View {
        if full {
            content.frame(maxWidth: .infinity, alignment: .leading)
        } else if CE.style.bubble == .flat {
            content.frame(maxWidth: 720, alignment: .leading)
        } else {
            ChatBubbleWidth(fraction: ChatBubbleMetrics.phoneFraction, cap: isMac ? ChatBubbleMetrics.macMaxWidth : .infinity) { content }
        }
    }
}

/// R4 '다르게 답하기' 단추와 그 결과 문장(웹 ReopenButton 모양: 단추 옆에 무엇이 되는지). 대화 카드·결재함이 같이 쓴다.
struct DecisionReanswerControl: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let decision: Decision

    var body: some View {
        let who = store.answerReceiver(decision)
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Button(InlineDecisionText.answerDifferently) { router.decisionSheet = DecisionSheetSelection(decision: decision, mode: .reanswer) }
                .ceSecondaryButton().controlSize(.small).fixedSize()
                .disabled(!store.canWrite)
                .help(InlineDecisionText.remaining(until: decision.reanswerableUntil) ?? "")
                .layoutProbe("decision.reanswer.button")
            Text(InlineDecisionText.reanswerConsequence(decision, who: who))
                .font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// 결재 답 시트: 대화 안 결재 카드의 '메모로 답하기'(answer)와 비서가 답한 결재의 '다르게 답하기'(reanswer).
/// 결재함 카드처럼 선택지(OptionTile)·메모·확인 막대(ConfirmBar)로 답한다. 시트 위 시트를 띄우지 않는다.
struct DecisionAnswerSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    @Environment(\.dismiss) private var dismiss
    let selection: DecisionSheetSelection
    @State private var choice: String?
    @State private var note = ""
    @State private var memoOnly = false
    @State private var busy = false
    @State private var error: String?
    @State private var loaded = false
    @State private var attachNotice = false
    /// 0.3.5: 이 시트를 닫은 뒤 열 요청의 항목 목록.
    @State private var itemsAfterClose: String?
    /// 이 시트를 닫은 뒤 열 근거 자료.
    @State private var fileAfterClose: String?
    /// 0.3.5 목록 결재: 고르는 자리(본문)와 보내기 줄(아래 붙박이)이 같이 보는 상태.
    @State private var itemSession = DecisionItemsSession()
    @Environment(Router.self) private var router

    private var decision: Decision { store.decision(id: selection.decision.id) ?? selection.decision }
    private var reanswer: Bool { selection.mode == .reanswer }
    private var who: String { let name = store.askerName(decision); return name.isEmpty ? String(localized: "담당자") : name }
    private var picked: DecisionOption? { decision.options.first { $0.k == choice } }
    private var typed: Bool { !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// 답할 수 없게 바뀌었다(답 시트인데 이미 답함, 다시 답하기인데 기간이 지남 등).
    private var stale: Bool { reanswer ? !decision.canReanswer() : decision.status != "open" && !decision.hasReanswerableItem }
    /// 선택지나 글로 답하는 보통 결재.
    private var answersPlain: Bool { !decision.hasItems && (reanswer || PermissionCardInfo(decision) == nil) }
    private var answersItems: Bool { decision.hasItems && !stale && !reanswer }
    private var files: DecisionAnswerFiles { DecisionAnswerFiles(decision, store: store, drafts: drafts) }
    private var recipientID: String? { decision.memberId.flatMap { id in store.members.contains { $0.id == id } ? id : nil } }
    /// 팀장이 이 카드를 고쳐 다시 올렸고, 새 카드를 이미 받았다.
    private var replacement: Decision? {
        guard !reanswer, decision.status == "closed" else { return nil }
        return decision.replacedBy.flatMap { store.decision(id: $0) }
    }
    private var sameAsNow: Bool {
        reanswer && files.ids.isEmpty && choice == decision.choice && note.trimmingCharacters(in: .whitespacesAndNewlines) == (decision.note ?? "")
    }

    var body: some View {
        // 제목은 본문에 크게 나오므로 머리 부제에는 누가 물었는지만 둔다(제목이 두 번 나오지 않게).
        CESheet(reanswer ? InlineDecisionText.reanswerTitle : InlineDecisionText.answerTitle, subtitle: decision.isSignIn ? store.askerName(decision) : InlineDecisionText.askedBy(who),
                icon: reanswer ? "arrow.triangle.2.circlepath" : "checkmark.seal", width: 600, showsFooter: answersItems ? !itemSession.picks(decision, drafts).nothingToSend : answersPlain && showsConfirm) {
            // 승인 카드: 대화 안 카드 그대로 답한다. 대화에서 전체 글을 보러 온 시트는 답하면 닫혀 대화로 돌아가고, 알림에서 연 시트는 답한 카드를 그대로 보인다.
            if !reanswer, PermissionCardInfo(decision) != nil || decision.isSignIn {
                InlineDecisionCard(decision: decision, wide: true, showsAll: selection.showsAll, choice: selection.choice,
                                   onFinished: selection.showsAll ? { dismiss() } : nil)
            } else { form }
        } footer: {
            if answersItems {
                DecisionItemsSendBar(decision: decision, session: itemSession, pinned: true, onDone: { dismiss() })
            } else {
                // 글이 길거나 키보드가 올라와도 보내기 단추가 늘 보이게 아래에 붙박는다.
                VStack(alignment: isMac ? .trailing : .leading, spacing: 8) {
                    if let error { ErrorLine(text: error) }
                    confirmBar
                }
                .frame(maxWidth: .infinity, alignment: isMac ? .trailing : .leading)
                // 시트의 아래 줄 앞에는 빈칸과 간격 8이 있다(DecisionItemsSendBar 와 같다).
                .padding(.leading, isMac ? 0 : -8)
                .layoutPriority(1)
            }
        }
        #if os(iOS)
        .presentationDetents([.large])
        #endif
        .onAppear {
            guard !loaded else { return }
            loaded = true
            if !reanswer { note = drafts.memo(for: decision.id) ?? "" }
        }
        .onDisappear {
            if let file = fileAfterClose {
                fileAfterClose = nil
                // '결재 N' 시트에서 열었으면 그 시트도 닫아야 자료가 보인다.
                router.leaveRequestItems(); router.openFile(file)
                return
            }
            guard let request = itemsAfterClose else { return }
            itemsAfterClose = nil
            router.openRequestItems(projectID: decision.projectId, requestID: request)
        }
        // 다시 답하기의 메모는 초안으로 남지 않는다.
        .holdsForNotification(reanswer && typed)
        .layoutProbe("decision.sheet.\(selection.mode.rawValue)")
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 12) {
            if reanswer { reanswerNotice }
            if stale, let next = replacement {
                InlineNotice(tone: .attention, icon: "arrow.triangle.2.circlepath", title: String(localized: "새 카드로 바뀌었습니다"),
                             detail: String(localized: "팀장이 이 카드를 고쳐 다시 올렸습니다. 새 카드에서 답해 주세요. 쓰던 메모와 첨부는 새 카드로 옮깁니다."),
                             actionTitle: String(localized: "새 카드 보기"), action: {
                                 drafts.carryAnswer(from: decision.id, to: next.id, uploads: store.composerUploads)
                                 router.decisionSheet = DecisionSheetSelection(decision: next, mode: .answer)
                             }, actionDisabled: busy)
            } else if stale {
                InlineNotice(tone: .attention, icon: "arrow.triangle.2.circlepath", title: String(localized: "결재 내용이 바뀌었습니다"),
                             detail: decision.hasItems ? String(localized: "지금은 '\(DecisionStateInfo(decision).label)' 상태입니다.")
                                : String(localized: "지금은 '\(DecisionStateInfo(decision).label)' 상태입니다. 선택은 지우고 메모는 남겼습니다."))
            }
            Text(decision.title).font(CEFont.title).foregroundStyle(CE.ink)
                .lineSpacing(CELeading.spacing(16.5, 1.4))
                .fixedSize(horizontal: false, vertical: true)
            if !decision.shownDetail.isEmpty {
                MarkdownText(text: decision.shownDetail, size: 14.5, lineHeight: 1.6).foregroundStyle(CE.ink)
                    .environment(\.localFileAuthor, decision.memberId)
            }
            // 결재함 카드와 같은 근거 그림과 자료.
            if !decision.images.isEmpty { ImageStrip(images: decision.images).layoutProbe("decision.sheet.images") }
            if let file = decision.fileId {
                FileChip(title: store.file(id: file)?.title) { fileAfterClose = file; dismiss() }
                    // 다시 답하기의 메모는 초안으로 남지 않는다. 쓰던 글이 있으면 시트를 닫지 않는다.
                    .disabled(busy || (reanswer && typed))
                    .layoutProbe("decision.sheet.file")
            }
            if !reanswer {
                ProvisionalLine(decision: decision, locked: busy || stale) {
                    choice = decision.provisional?.choice; memoOnly = false
                    Task { await submit() }
                }
            }
            DecisionChangeLink(decision: decision)
            // 닫히는 시트 위에는 다른 시트를 띄울 수 없어, 이 시트가 다 닫힌 뒤에 연다.
            if !reanswer { DecisionTextCheckLine(decision: decision) { itemsAfterClose = $0; dismiss() } }
            if decision.hasItems {
                if stale { DecisionItemsAnswered(items: decision.items) } else { DecisionItemsPanel(decision: decision, session: itemSession, showsSend: false) }
            } else { answerForm }
        }
    }

    /// 보통 결재의 선택지·메모·확인 막대.
    private var answerForm: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !decision.options.isEmpty {
                VStack(spacing: 8) {
                    ForEach(decision.options, id: \.k) { option in
                        OptionTile(option: option, recommended: option.k == decision.rec, picked: choice == option.k,
                                   somethingPicked: choice != nil, wasLastChoice: reanswer && decision.choice == option.k) {
                            choice = choice == option.k ? nil : option.k; memoOnly = false
                        }
                        .disabled(busy || stale)
                    }
                }
            }
            TextField(decision.options.isEmpty ? "답을 적어 주세요" : isMac ? "메모 (선택) — 다른 생각이나 조건" : "메모 남기기", text: $note, axis: .vertical)
                .lineLimit(2...6)
                .lineSpacing(CELeading.spacing(15, 1.5))
                .ceField()
                .disabled(busy)
                .onChange(of: note) { _, value in if !reanswer { drafts.setMemo(value, for: decision.id) }; error = nil }
                .accessibilityLabel(decision.options.isEmpty ? "답" : "메모")
            if files.takes { attachments }
            if !decision.options.isEmpty && typed && picked == nil && !memoOnly {
                Button(reanswer ? String(localized: "메모로 바꾸기") : String(localized: "메모만 보내기")) { memoOnly = true }
                    .ceSecondaryButton().controlSize(.regular).fixedSize()
                    .disabled(busy || stale)
            }
            if sameAsNow && choice != nil { Text(InlineDecisionText.sameAnswer).font(CEFont.meta).foregroundStyle(CE.ink2) }
            if let error, !showsConfirm { ErrorLine(text: error) }
        }
    }

    /// 결재함 카드와 같은 첨부 단추와 칩.
    @ViewBuilder private var attachments: some View {
        ChipFlow(spacing: 6) {
            AttachmentPickerButton(context: uploadContext).disabled(stale || store.isArchive || !store.uiCanWrite)
            DraftAttachmentChips(key: DecisionAnswerDraft.key(decision.id))
        }
        .disabled(busy)
        if attachNotice, let notice = store.composerUploads.notice {
            Text(notice).font(CEFont.meta).foregroundStyle(CE.attention).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func uploadContext() -> ComposerUploadContext? {
        attachNotice = true
        if let reason = ComposerAttachmentUploads.blockedReason(in: store, target: recipientID) {
            store.composerUploads.reportRejection(reason); return nil
        }
        guard let project = store.selectedProjectID else {
            store.composerUploads.reportRejection(String(localized: "프로젝트를 고른 뒤 첨부해 주세요")); return nil
        }
        return ComposerUploadContext(projectID: project, targetMemberID: recipientID, token: drafts.uploadToken(for: DecisionAnswerDraft.key(decision.id)))
    }

    @ViewBuilder private var reanswerNotice: some View {
        let label = decision.answerLabel ?? InlineDecisionText.memoOnly
        let quote = decision.answerQuote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let received = decision.status == "delivered" ? InlineDecisionText.alreadyReceived(who) : nil
        let detail = [quote.isEmpty ? nil : InlineDecisionText.ownerQuote(plainOneLine(quote), owner: store.ownerName), received].compactMap { $0 }.joined(separator: "\n")
        InlineNotice(tone: .accent, icon: "text.bubble", title: InlineDecisionText.secretaryAnswer(label), detail: detail.isEmpty ? nil : detail)
    }

    private var showsConfirm: Bool {
        guard !stale, !sameAsNow else { return false }
        if decision.options.isEmpty { return typed }
        return picked != nil || (memoOnly && typed)
    }

    private var confirmBar: some View {
        let quoted = picked?.label ?? (decision.options.isEmpty ? plainOneLine(note) : nil)
        let files = self.files
        let needsNote = picked?.needsNote == true && !typed && files.ids.isEmpty
        let verb: String
        if reanswer { verb = quoted.map { String(localized: "\(particleRo($0)) 바꾸기") } ?? String(localized: "메모로 바꾸기") }
        else if decision.options.isEmpty { verb = String(localized: "답 보내기") }
        else { verb = quoted.map { String(localized: "\(particleRo($0)) 결정") } ?? String(localized: "메모만 보내기") }
        return ConfirmBar(quoted: quoted, verb: verb,
                          hint: files.hint(memo: typed, needsNote: picked?.needsNote == true, picked: picked != nil),
                          busy: busy, disabled: needsNote || files.uploading || !store.uiCanWrite, stretch: !isMac, desk: isMac,
                          onConfirm: { Task { await submit() } },
                          onCancel: { choice = nil; memoOnly = false })
    }

    private func submit() async {
        guard !busy else { return }
        let files = self.files
        guard !files.uploading else { error = DecisionAnswerFiles.uploadingRefusal; return }
        busy = true; error = nil
        let text = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let sendChoice = decision.options.isEmpty ? nil : (memoOnly && picked == nil ? nil : choice)
        let ok: Bool
        if reanswer {
            ok = await store.reanswerDecision(decision, choice: sendChoice, note: text.isEmpty ? nil : text, fileIDs: files.ids)
        } else {
            ok = await store.answerDecision(decision, choice: sendChoice, note: text.isEmpty ? nil : text, fileIDs: files.ids)
        }
        busy = false
        if ok {
            files.clearSent(decision.id, drafts: drafts)
            if !reanswer, drafts.memo(for: decision.id)?.trimmingCharacters(in: .whitespacesAndNewlines) == text { drafts.clearMemo(decision.id) }
            dismiss()
        } else {
            error = store.errorMessage.map(friendlyError) ?? String(localized: "답변 결과를 확인하지 못했습니다. 내 메모는 남겼습니다.")
        }
    }
}
