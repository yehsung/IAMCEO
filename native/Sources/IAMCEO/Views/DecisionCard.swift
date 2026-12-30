import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Decision card (open)

struct DecisionCard: View {
    @Binding var review: DecisionReview
    /// Option card: "메모만 보내기" chosen. Free answers show the final bar as soon as text is entered.
    @Binding var memoOnly: Bool
    let latest: Decision?
    let asker: Member?
    let fileTitle: String?
    let wide: Bool
    let locked: Bool
    /// Fallback reason while final submission is locked; editing remains local.
    let lockHint: String?
    let busy: Bool
    let error: String?
    let flash: Bool
    let detailExpanded: Bool
    let canReopen: Bool
    let reopenBusy: Bool
    let reopenError: String?
    var onToggleDetail: () -> Void
    var onSubmit: () -> Void
    var onReviewLatest: () -> Void
    var onReopen: () -> Void
    var onOpenFile: (String) -> Void
    /// 0.2.7: 팀장이 고쳐 다시 올린 새 카드로(메모·첨부를 옮긴 뒤).
    var onOpenReplacement: (String) -> Void = { _ in }
    /// Called when the confirm bar appears because of the person's pick, "답 보내기" or memo-only choice.
    var onArm: () -> Void = {}
    /// 0.3.5 목록 결재의 남은 항목을 모두 보낸다(보통 답처럼 이 방문 동안 그 자리에 답한 모습으로 남긴다). 못 보냈으면 false.
    var onItemsClosing: (Bool) -> Void = { _ in }
    /// 확인 단추가 화면에 놓였다(이미 고른 카드를 펼친 때도). 결재함 칸이 Return 을 언제부터 받을지 안다.
    var onConfirmShown: () -> Void = {}
    /// 로그인 카드(사이트, GitHub)에서 로그인을 시작했다.
    var onSignIn: () -> Void = {}
    /// 결재함 칸: 윗줄을 누르면 다시 한 줄로 접는다.
    var onCollapse: (() -> Void)? = nil
    @FocusState private var memoFocused: Bool
    @State private var attachNotice = false
    /// '메모 남기기'를 눌러 메모칸을 열었다.
    @State private var memoWanted = false
    @State private var confirmShownAt: TimeInterval?
    @Environment(\.sidePanel) private var panel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(Router.self) private var router
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts

    private var decision: Decision { review.decision }
    /// 세 칸 화면의 결재함 칸에 펼친 카드. 옛 Mac 화면과 iPhone 의 카드는 그대로다.
    private var desk: Bool { panel != nil }
    private var stale: Bool { !busy && review.isStale(comparedTo: latest) }
    /// 0.3.1(A13): 비서 모드에서 PM 이 물은 결재는 'PM'.
    private var whoName: String { let who = store.askerName(decision); return who.isEmpty ? String(localized: "담당자") : who }
    /// 0.3.4 승인 카드(도구 승인·터미널 확인 창): 대화 안 카드와 같은 속으로 그린다.
    private var permission: PermissionCardInfo? { PermissionCardInfo(decision) }
    private var free: Bool { decision.options.isEmpty }
    private var typed: Bool { !review.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    private var picked: DecisionOption? { decision.options.first { $0.k == review.choice } }
    private var showsConfirm: Bool {
        review.showsConfirmation(comparedTo: latest, memoOnly: memoOnly, busy: busy)
    }
    // 0.2.7: 결재 답 첨부. 보통 결재만 받는다(도구 승인·사용 한도 카드는 서버가 거절한다).
    private var takesAttachments: Bool { decision.kind == nil && store.serverTakesRevisions }
    private var attachmentKey: String { DecisionAnswerDraft.key(decision.id) }
    private var answerFiles: [Attachment] { takesAttachments ? drafts.files(for: attachmentKey) : [] }
    private var uploadingFiles: Bool { takesAttachments && !store.composerUploads.pending(for: attachmentKey, drafts: drafts).isEmpty }
    private var showsAttachmentChips: Bool {
        takesAttachments && (!answerFiles.isEmpty || uploadingFiles || !drafts.uploadFailures(for: attachmentKey).isEmpty)
    }
    /// 고른 선택지가 메모(또는 첨부)를 요구하는데 비었다(보내기를 막는다).
    private var noteMissing: Bool { review.noteMissing(hasAttachments: !answerFiles.isEmpty) }
    /// 답을 받는 이: 물은 팀장, 그 팀장이 명부에서 빠졌으면 총괄(서버 answerDecision 의 recipient = asker ?? conductor).
    private var answerRecipientID: String? {
        decision.memberId.flatMap { id in store.members.contains(where: { $0.id == id }) ? id : nil }
    }
    private func uploadContext() -> ComposerUploadContext? {
        attachNotice = true
        if let reason = ComposerAttachmentUploads.blockedReason(in: store, target: answerRecipientID) {
            store.composerUploads.reportRejection(reason); return nil
        }
        guard let project = store.selectedProjectID else {
            store.composerUploads.reportRejection(String(localized: "프로젝트를 고른 뒤 첨부해 주세요")); return nil
        }
        return ComposerUploadContext(projectID: project, targetMemberID: answerRecipientID, token: drafts.uploadToken(for: attachmentKey))
    }

    var body: some View {
        // 0.4.0 사이트 로그인, 0.5.0 GitHub 연결: 대화 속 카드와 같은 속. 숫자·엔터로 답하는 단축키와 메모 칸이 없어야 해서 갈라 그린다.
        let current = latest ?? decision
        if current.status == "open", current.isSignIn {
            Plate(padding: 0) {
                VStack(alignment: .leading, spacing: 12) {
                    if isMac { header } else { phoneHeader }
                    SignInCard(decision: current, lockReason: locked ? lockHint ?? String(localized: "프로젝트의 실행 연결을 확인해 주세요.") : nil)
                }
                .padding(.vertical, 16).padding(.horizontal, isMac ? wide ? 18 : 14 : 16)
            }
            .overlay { FlashRing(on: flash) }
            .onChange(of: signingIn(current)) { _, now in if now { onSignIn() } }
        } else { decisionBody }
    }

    /// 여기서 로그인을 시작했다. 끝난 뒤에도 카드가 그 자리에 남게 결재함에 알린다.
    private func signingIn(_ decision: Decision) -> Bool {
        if let site = decision.siteLogin { return store.siteLogins.model(decision.id, card: site).work != nil }
        return store.githubConnect.stage(decision.id) != .ready
    }

    private var decisionBody: some View {
        Group { if desk { deskCard } else { plateCard } }
            // Only transitions caused on screen arm a reveal; a card that appears already armed does not scroll.
            .onChange(of: showsConfirm) { _, shown in if shown { noteConfirm(); onArm() } }
            .onAppear { if showsConfirm { noteConfirm() } }
            // Clearing the answer also disarms a memo-only confirmation.
            .onChange(of: typed) { _, now in if !now && memoOnly { memoOnly = false } }
            .onChange(of: review.note) { _, _ in review.freeConfirmationCancelled = false }
    }

    private func noteConfirm() { confirmShownAt = ConfirmHold.now; onConfirmShown() }

    private var plateCard: some View {
        // Web .ibx-card: padding 16 18 (14 on iPhone), 12 between blocks.
        Plate(padding: 0) {
            stack
                .padding(.vertical, 16).padding(.horizontal, isMac ? wide ? 18 : 14 : 16)
                .animation(isMac ? CEMotion.fold : .easeOut(duration: 0.18), value: showsConfirm)
                .animation(isMac || reduceMotion ? nil : CEMotion.fold, value: memoOpen)
        }
        .overlay { FlashRing(on: flash) }
        .modifier(ApprovalKeyboardShortcuts(
            enabled: decision.kind != "usage_limit" && !decision.hasItems && !busy && !stale && !store.isArchive && decision.status == "open",
            chosen: review.choice ?? (memoOnly ? "\u{0}memo" : nil),
            onNumber: { number in
                if let permission {
                    guard !locked, let option = permission.option(number: number) else { return false }
                    review.choice = option.k; memoOnly = false
                    return true
                }
                guard decision.options.indices.contains(number - 1) else { return false }
                review.choice = decision.options[number - 1].k; memoOnly = false
                return true
            },
            onReturn: { if showsConfirm && !locked && !noteMissing && !uploadingFiles && ConfirmHold.accepts(shownAt: confirmShownAt) { onSubmit() } },
            onCancel: { review.choice = nil; memoOnly = false; review.freeConfirmationCancelled = true }))
    }

    /// 칸에서 카드 모양은 펼친 결재 하나뿐이다: 옅은 면과 선 하나, 그림자 없음.
    private var deskCard: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)
        return stack
            .padding(EdgeInsets(top: 15, leading: 18, bottom: 14, trailing: 18))
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.ceInsideGlass, true)
            .background { if CE.macClean { MacCardFill(shape: shape) } else { shape.fill(CE.wash.opacity(0.045)) } }
            .overlay { if !CE.borderless { shape.strokeBorder(CE.accent.opacity(0.55), lineWidth: max(1.5, CE.borderWidth)) } }
            .overlay { FlashRing(on: flash, radius: CERadius.card) }
    }
    /// 칸: 답 자리가 커지고 줄어드는 것을 아래 줄들과 한 움직임으로 묶는다. 카드에만 걸면 아래 줄이 먼저 뛴다.
    private func fold(_ change: () -> Void) {
        if desk, !reduceMotion { withAnimation(CEMotion.fold, change) } else { change() }
    }

    private var stack: some View {
        VStack(alignment: .leading, spacing: 12) {
            if decision.status == "open" {
                if desk {
                    VStack(alignment: .leading, spacing: 5) { deskHeader; if permission == nil { titleText } }
                } else if isMac {
                    header
                } else {
                    // iPhone: 누가·언제와 묻는 말을 한 묶음으로(대화 속 결재 카드와 같은 순서), 알림 줄은 그 아래.
                    VStack(alignment: .leading, spacing: 4) { phoneHeader; if permission == nil { titleText } }
                }
                if stale { staleNotice }
                reopenLine
                ProvisionalLine(decision: latest ?? decision, locked: locked || busy || stale) {
                    review.choice = (latest ?? decision).provisional?.choice
                    memoOnly = false
                    onSubmit()
                }
                if decision.replaces != nil {
                    Label("앞 카드를 대신합니다", systemImage: "arrow.triangle.2.circlepath")
                        .font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if isMac, !desk, permission == nil { titleText }
                // 결재함 칸(Mac)과 iPhone 의 결재함·결재 시트. 대화 카드와 같은 판정이다.
                let risk = (desk || !isMac) && permission == nil ? DecisionRisk.assess(decision) : nil
                // 깔끔: 배경이 근거 문장 하나뿐이면 같은 말을 두 줄로 적지 않는다(대화 카드와 같다). VoiceOver 는 둘 다 읽는다.
                let told = CE.borderless && InlineDecisionFold.evidenceIsWhole(decision, evidence: risk?.evidence)
                if told, let evidence = risk?.evidence {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill").font(isMac ? .ceSystem(size: 13) : CEFont.note).foregroundStyle(CE.attention).accessibilityLabel(InlineDecisionText.irreversible)
                        Text(verbatim: evidence).font(isMac ? .ceSystem(size: 14.5) : CEFont.body).foregroundStyle(CE.ink).lineSpacing(isMac ? CELeading.spacing(14.5, 1.55) : CELeading.body)
                            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine)
                    .layoutProbe("decision.card.warning")
                } else if risk != nil {
                    Label(InlineDecisionText.irreversible, systemImage: "exclamationmark.triangle")
                        .font(CEFont.secondary).foregroundStyle(CE.attention).fixedSize(horizontal: false, vertical: true)
                        .layoutProbe("decision.card.warning")
                }
                if !decision.shownDetail.isEmpty, permission == nil, !told {
                    ClampedDetail(text: decision.shownDetail, expanded: detailExpanded, lineHeight: desk ? 1.55 : nil, onToggle: onToggleDetail)
                        .environment(\.localFileAuthor, decision.memberId)
                }
                if !decision.images.isEmpty { ImageStrip(images: decision.images) }
                if let fileID = (latest ?? decision).fileId {
                    if desk {
                        InboxPanelFileRow(title: fileTitle, maker: store.file(id: fileID)?.who) { onOpenFile(fileID) }
                    } else { FileChip(title: fileTitle) { onOpenFile(fileID) } }
                }
                DecisionChangeLink(decision: latest ?? decision)
                DecisionTextCheckLine(decision: latest ?? decision)
                if let permission {
                    permissionArea(permission)
                } else if decision.kind == "usage_limit" {
                    usageLimitArea
                        // 0.2.8: 서버가 AI 계정 로그인을 아는지(단추를 보일지) 읽는다. 서버는 계정을 1분 동안 기억한다.
                        .task(id: store.api.map { ObjectIdentifier($0) }) { if !store.isDemo { await store.cliAccounts.attach(store.api) } }
                } else if decision.hasItems {
                    // 0.3.5 목록 결재: 항목마다 고르고 한 번에 보낸다. 일부만 보내면 카드의 판이 바뀌므로 지금 값으로 그린다.
                    DecisionItemsPanel(decision: latest ?? decision, lockReason: locked ? routerWriteBlockedReason : nil, session: router.inboxReview.items(decision.id), onClosing: onItemsClosing)
                } else if desk { deskAnswer } else { answerArea }
            } else {
                // The person reviewed the latest version and it is no longer open.
                AnsweredBody(decision: decision, asker: asker)
                if stale { staleNotice }
                resolvedFooter
            }
        }
    }

    /// 칸: 점과 이름, 오른쪽 끝에 시각. 이 줄을 누르면 카드가 다시 한 줄로 접힌다.
    private var deskHeader: some View {
        let waited = waitedLabel
        return Button { onCollapse?() } label: {
            HStack(spacing: 8) {
                StatusDot(tone: .attention, size: 7)
                Text([decisionKindLabel(decision), whoName].compactMap { $0 }.joined(separator: " · ")).foregroundStyle(CE.ink2).lineLimit(1)
                Spacer(minLength: 6)
                if let waited { Text(waited).foregroundStyle(CE.attention).fixedSize() } else {
                    RelativeTimeText(decision.createdAt).foregroundStyle(CE.ink3).fixedSize()
                }
            }
            .font(CEFont.secondary)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(onCollapse == nil || busy)
        .help("접기")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(headerAccessibilityLabel)
        .accessibilityValue(waited ?? "")
        .accessibilityHint("접기")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { onCollapse?() }
    }

    private var titleText: some View {
        // Web .ibx-title: 16.5 / 650, line height 1.4, -.015em.
        Text(decision.title)
            .font(desk ? .ceSystem(size: 17, weight: .semibold) : CEFont.title).tracking(-0.25)
            .lineSpacing(CELeading.spacing(16.5, isMac ? 1.4 : 1.3))
            .foregroundStyle(CE.ink)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
            .accessibilityAddTraits(.isHeader)
    }

    private var waitedLabel: String? {
        guard decision.status == "open" else { return nil }
        return HomeView.waitedLabel(decision, waitingSince: InboxHomePolicy.waitingStart(decision, members: store.members, notices: store.deliveryNotices))
    }

    /// 물은 이의 지금 상태. 사이트 로그인은 누가 요청했는지 보이지 않으므로 상태도 보이지 않는다.
    private var askerState: MemberStatusInfo? { decision.isSignIn ? nil : asker.map { MemberStatusInfo($0) } }

    private var headerAccessibilityLabel: String {
        [decisionKindLabel(decision), whoName, askerState?.label, relativeTime(decision.createdAt)].compactMap { $0 }.joined(separator: ", ")
    }

    /// iPhone: 'PM · 24분 전' 한 줄. 오래 기다린 카드만 시각 대신 '3시간째 기다림'을 색으로 보인다.
    private var phoneHeader: some View {
        let waited = waitedLabel
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text([decisionKindLabel(decision), whoName, waited == nil ? relativeTime(decision.createdAt) : nil].compactMap { $0 }.joined(separator: " · "))
                .foregroundStyle(CE.ink2).monospacedDigit().lineLimit(1)
            if let waited { Text(waited).foregroundStyle(CE.attention).lineLimit(1).fixedSize() }
            Spacer(minLength: 0)
        }
        .font(CEFont.note)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(headerAccessibilityLabel)
        .accessibilityValue(waited ?? "")
    }

    /// Quiet "who · time" line (Mac). The dot is the asker's CLI state (waiting, working, asleep…).
    private var header: some View {
        let state = askerState
        // Web .ibx-top: who 13 / 600 ink-1, time 12.5 ink-2 at the far end.
        return HStack(alignment: .center, spacing: 8) {
            if decision.kind == "usage_limit" { Tag(String(localized: "사용 한도"), tone: .attention) }
            if decision.isToolPermission { Tag(String(localized: "도구 승인"), tone: .attention) }
            StatusDot(tone: state?.tone ?? .attention)
            Text(whoName).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1)
            Spacer(minLength: 6)
            if let waited = waitedLabel { Tag(waited, tone: .attention) }
            Text(relativeTime(decision.createdAt)).font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2).fixedSize()
        }
        .help(state.map { "\(whoName) · \($0.label)" } ?? whoName)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(headerAccessibilityLabel)
    }

    @ViewBuilder private var reopenLine: some View {
        if let note = decision.reopenNote, !note.isEmpty {
            let last = decision.lastChoice.map { key in decision.options.first { $0.k == key }?.label ?? key }
            // Web .ibx-reopened: 13.5 at 1.45, danger.
            Label {
                Text(last.map { String(localized: "\(note) · 직전 답: \($0)") } ?? note)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            } icon: {
                Image(systemName: "arrow.uturn.backward.circle")
            }
            .font(CEFont.note).foregroundStyle(CE.danger)
        }
    }

    @ViewBuilder private var staleNotice: some View {
        if let next = latest?.replacedBy, latest?.status == "closed" {
            // 0.2.7: 팀장이 이 카드를 고쳐 다시 올렸다. 옛 카드에 답하지 않게 새 카드로 안내한다.
            InlineNotice(tone: .attention, icon: "arrow.triangle.2.circlepath", title: String(localized: "새 카드로 바뀌었습니다"),
                         detail: String(localized: "팀장이 이 카드를 고쳐 다시 올렸습니다. 새 카드에서 답해 주세요. 쓰던 메모와 첨부는 새 카드로 옮깁니다."),
                         actionTitle: String(localized: "새 카드 보기"), action: { onOpenReplacement(next) })
        } else {
            staleRefreshNotice
        }
    }

    private var staleRefreshNotice: some View {
        let detail = latest.map { String(localized: "지금은 '\(DecisionStateInfo($0).label)' 상태입니다. 선택은 지우고 메모는 남겼습니다.") }
            ?? (isMac ? String(localized: "더 불러올 수 없습니다. 결재된 항목이나 대화에서 확인하세요. 메모는 남겼습니다.")
                : String(localized: "더 불러올 수 없어요. 끝남이나 대화에서 확인해 주세요. 메모는 남겨 뒀어요."))
        let reopenable = latest.map { $0.status == "closed" && $0.closeKind != nil } ?? false
        return VStack(alignment: .leading, spacing: 6) {
            InlineNotice(tone: .attention, icon: "arrow.triangle.2.circlepath", title: String(localized: "결재 내용이 바뀌었습니다"), detail: detail,
                         actionTitle: latest == nil ? nil : String(localized: "최신 내용 검토"), action: latest == nil ? nil : onReviewLatest)
            if reopenable {
                Button(reopenBusy ? "여는 중" : "다시 열기", action: onReopen)
                    .ceSecondaryButton().ceCompactControl()
                    .disabled(!canReopen || reopenBusy)
                    .help("결재할 항목으로 돌아갑니다")
            }
            if let reopenError { ErrorLine(text: reopenError) }
        }
    }

    @ViewBuilder private var resolvedFooter: some View {
        HStack(spacing: 10) {
            Text(isMac ? String(localized: "결재된 항목으로 옮겨집니다") : String(localized: "끝남으로 옮겨져요")).font(smallFont).foregroundStyle(CE.ink2)
            Spacer(minLength: 0)
            if decision.status == "closed", decision.closeKind != nil {
                Button(reopenBusy ? "여는 중" : "다시 열기", action: onReopen)
                    .ceSecondaryButton().ceCompactControl()
                    .disabled(!canReopen || reopenBusy)
                    .help("결재할 항목으로 돌아갑니다")
            }
        }
        if let reopenError, !stale { ErrorLine(text: reopenError) }
    }

    // MARK: Usage limit notice

    private var usageLimitArea: some View {
        let info = UsageLimitInfo(decision, members: store.members)
        return VStack(alignment: .leading, spacing: 10) {
            if let resumes = info.resumesText {
                Text(resumes).font(smallFont).foregroundStyle(CE.ink2)
            }
            if !info.memberNames.isEmpty, !isMac {
                Text(info.memberNames.joined(separator: ", ")).font(CEFont.note).foregroundStyle(CE.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !info.memberNames.isEmpty {
                ChipFlow(spacing: 6) {
                    ForEach(Array(info.memberNames.enumerated()), id: \.offset) { _, name in
                        Tag(name, tone: .attention)
                    }
                }
            }
            if let warning = info.warning {
                Text(warning).font(CEFont.note).foregroundStyle(Tone.attention.color)
                    .fixedSize(horizontal: false, vertical: true)
            }
            // The server's options in order: other models first, then 'resume'. An older server sends only 'resume'.
            let buttons = UsageLimitInfo.buttons(decision)
            if !isMac {
                VStack(spacing: 8) { ForEach(buttons, id: \.choice) { button in usageLimitButton(button) } }
            } else if buttons.count == 1, let only = buttons.first {
                usageLimitButton(only)
            } else {
                // Same 8pt gap as the approval card's option list.
                ChipFlow(spacing: 8) {
                    ForEach(buttons, id: \.choice) { button in usageLimitButton(button) }
                }
            }
            // 0.2.8: 이 기기에서 바로 다른 계정으로 로그인한다. 서버가 그 CLI 의 한도로 멈춘 팀장을 새 계정으로 다시 열어 이어 가게 한다.
            // 옛 서버(로그인을 모른다)·샘플·보관함에는 보이지 않는다.
            // 앱에서 로그인할 수 있는 CLI 에만 낸다(Claude Code·Codex). Gemini 는 서버가 로그인을 다루지 않아 단추가 없다.
            if let cli = decision.usageLimit?.cli, RankSettingsCLI(cli: cli)?.signsInFromApp == true, store.cliAccounts.supported, !store.isDemo, !store.isArchive {
                VStack(alignment: .leading, spacing: 6) {
                    let login = Button { store.cliAccounts.requestedLogin = CLILoginTarget(cli: cli) } label: {
                        Label(String(localized: "다른 계정으로 로그인"), systemImage: "person.crop.circle.badge.checkmark")
                    }
                    Group { if isMac { login.ceSecondaryButton() } else { login.buttonStyle(DecisionPillStyle(filled: false)) } }
                    // 로그인은 결재 답과 따로다: 실행 엔진 연결 문제로 카드가 잠겨도 서버에 닿으면 로그인한다(다시 여는 것은 서버가 연결된 뒤에 한다).
                    .disabled(store.connectionStatus != .connected)
                    Text(String(localized: "로그인하면 한도로 멈춘 팀장을 새 계정으로 같은 대화에서 이어 갑니다."))
                        .font(smallFont).foregroundStyle(CE.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            if busy { ProgressView().controlSize(.small) }
            if let lockHint { Text(lockHint).font(smallFont).foregroundStyle(CE.ink2) }
            if let error { ErrorLine(text: error) }
        }
    }

    @ViewBuilder private func usageLimitButton(_ button: UsageLimitButton) -> some View {
        let press = {
            review.choice = button.choice
            memoOnly = false
            onSubmit()
        }
        if !isMac {
            Button(button.label, action: press).buttonStyle(DecisionPillStyle(filled: button.primary)).disabled(locked || busy || stale)
        } else if button.primary {
            Button(button.label, action: press).ceProminentButton().disabled(locked || busy || stale)
        } else {
            Button(button.label, action: press).ceSecondaryButton().disabled(locked || busy || stale)
        }
    }

    // MARK: 0.3.4 승인 카드

    private func permissionArea(_ card: PermissionCardInfo) -> some View {
        ToolPermissionPanel(decision: decision, card: card,
                            choice: Binding(get: { review.choice }, set: { review.choice = $0; memoOnly = false }), note: $review.note,
                            busy: busy, locked: locked || stale || store.isArchive, lockReason: locked ? routerWriteBlockedReason : nil,
                            message: error, confirmID: confirmBarID(decision.id)) { textOnly in
            if textOnly { review.choice = nil }
            memoOnly = textOnly
            onSubmit()
        }
    }

    // MARK: Answer area

    @ViewBuilder private var answerArea: some View {
        let typed = self.typed
        let picked = self.picked
        if !free { options(disabled: busy || stale || store.isArchive) }
        attachmentArea
        if isMac {
            // Web .ibx-memo: a 44pt .input (15px at 1.5, up to 160 tall) with a 44pt glass button beside it.
            HStack(alignment: .bottom, spacing: 8) {
                attachButton
                memoField.ceField(focused: memoFocused)
                if free && typed && review.freeConfirmationCancelled && !stale {
                    Button("답 확인") { review.freeConfirmationCancelled = false }.ceSecondaryButton().disabled(busy)
                } else if !free && typed && picked == nil && !memoOnly && !stale && !decision.isToolPermission {
                    // 도구 승인 카드는 허용·거절 가운데 하나를 고른다(메모만 보내면 서버가 거절로 본다).
                    Button("메모만 보내기") { memoOnly = true }
                        .ceSecondaryButton().controlSize(.regular).fixedSize()
                        .disabled(busy || store.isArchive)
                }
            }
        } else {
            if memoOpen {
                // iPhone: 선택지와 같은 폭의 한 칸. 클립은 칸 안 오른쪽에 둔다.
                HStack(alignment: .bottom, spacing: 0) {
                    memoField.textFieldStyle(.plain).font(CEFont.body).padding(.vertical, 15)
                    attachButton.padding(.vertical, 2)
                }
                .padding(.leading, 14).padding(.trailing, takesAttachments ? 4 : 14)
                .frame(minHeight: 48)
                .modifier(PhoneMemoWell(focused: memoFocused))
            } else { memoOpener }
            if !showsConfirm && !stale { phoneNextStep }
        }
        if showsConfirm {
            confirmBar
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: -4)))
        }
        answerTrouble
    }

    /// 0.2.7: 답에 붙일 첨부(대화 입력칸과 같은 칩). 많으면 줄 안에서 옆으로 넘긴다.
    @ViewBuilder private var attachmentArea: some View {
        if showsAttachmentChips {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) { DraftAttachmentChips(key: attachmentKey) }
            }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        }
        if attachNotice, let notice = store.composerUploads.notice {
            Text(notice).font(smallFont).foregroundStyle(CE.attention).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var confirmBar: some View {
        let quoted = picked?.label ?? (free ? plainOneLine(review.note) : nil)
        let files = answerFiles.count
        return ConfirmBar(
            quoted: desk && free ? nil : quoted,
            verb: free ? String(localized: "답 보내기") : quoted.map { String(localized: "\(particleRo($0)) 결정") } ?? String(localized: "메모만 보내기"),
            hint: noteMissing ? (takesAttachments ? String(localized: "이 선택지는 메모나 첨부가 있어야 보낼 수 있습니다") : String(localized: "이 선택지는 메모를 적어야 보낼 수 있습니다"))
                : DecisionSendNote.text(memo: picked != nil && typed, files: files, uploading: uploadingFiles),
            busy: busy,
            disabled: locked || noteMissing || uploadingFiles,
            stretch: !wide,
            desk: desk,
            onConfirm: onSubmit,
            onCancel: { fold { review.choice = nil; memoOnly = false; review.freeConfirmationCancelled = true } })
        .id(confirmBarID(decision.id))
    }

    /// 답하지 못하는 까닭과 보내지 못한 까닭.
    @ViewBuilder private var answerTrouble: some View {
        if locked, let reason = routerWriteBlockedReason { Text(reason).font(smallFont).foregroundStyle(CE.ink2) }
        if let error {
            ErrorLine(text: friendlyError(error))
            if showsConfirm { Button("다시 시도", action: onSubmit).ceSecondaryButton().disabled(locked || busy) }
        }
    }

    // MARK: 결재함 칸의 답 자리

    /// 선택지는 늘 원래 순서로 한 줄씩. 아래 줄 왼쪽은 메모 열기, 오른쪽은 고른 뒤에만 나타나는 확인.
    @ViewBuilder private var deskAnswer: some View {
        let numbers = !decision.needsOpening
        if !free {
            VStack(spacing: 6) {
                ForEach(Array(decision.options.enumerated()), id: \.offset) { index, option in
                    InboxPanelOption(option: option, number: numbers && index < 9 ? index + 1 : nil, recommended: option.k == decision.rec,
                                     picked: review.choice == option.k, wasLastChoice: decision.reopenNote != nil && decision.lastChoice == option.k) {
                        fold {
                            review.choice = review.choice == option.k ? nil : option.k
                            memoOnly = false
                        }
                    }
                    .disabled(busy || stale || store.isArchive)
                }
            }
        }
        attachmentArea
        if memoOpen {
            HStack(alignment: .bottom, spacing: 8) {
                attachButton
                memoField.ceField(focused: memoFocused)
            }
        }
        let extra = deskNextStep
        if !memoOpen || showsConfirm || extra != nil {
            HStack(alignment: .bottom, spacing: 8) {
                if !memoOpen { memoOpener }
                Spacer(minLength: 0)
                if showsConfirm {
                    confirmBar.transition(.opacity.animation(CEMotion.fade))
                } else if let extra {
                    Button(extra.title, action: extra.action).ceSecondaryButton().controlSize(.small).disabled(busy || store.isArchive)
                }
            }
            .frame(minHeight: 32)
        }
        answerTrouble
    }

    private var deskNextStep: (title: String, action: () -> Void)? {
        guard !stale, typed, !showsConfirm else { return nil }
        if free {
            guard review.freeConfirmationCancelled else { return nil }
            return (title: String(localized: "답 확인"), action: { fold { review.freeConfirmationCancelled = false } })
        }
        guard picked == nil else { return nil }
        return (title: String(localized: "메모만 보내기"), action: { fold { memoOnly = true } })
    }

    /// 메모칸은 눌러야 열린다. 쓰던 글이나 첨부가 있거나 메모가 꼭 있어야 하는 답이면 열려 있다.
    private var memoOpen: Bool {
        free || memoWanted || memoFocused || typed || showsAttachmentChips || review.noteRequired(hasAttachments: !answerFiles.isEmpty)
    }

    @ViewBuilder private var memoOpener: some View {
        if desk, CE.macClean {
            // 대화 카드의 '메모 남기기'와 같은 조용한 단추.
            Button("메모 남기기") { fold { memoWanted = true } }.buttonStyle(SecretaryPillStyle()).disabled(busy || stale || store.isArchive)
        } else { memoLink }
    }

    private var memoLink: some View {
        Button { fold { memoWanted = true } } label: {
            Label("메모 남기기", systemImage: "pencil")
                .font(isMac ? .ceSystem(size: 13, weight: .medium) : CEFont.note.weight(.medium)).foregroundStyle(CE.ink2)
                .frame(minHeight: isMac ? 32 : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy || stale || store.isArchive)
    }

    @ViewBuilder private var attachButton: some View {
        if takesAttachments {
            AttachmentPickerButton(context: uploadContext)
                .disabled(busy || stale || store.isArchive || !store.uiCanWrite)
        }
    }

    private var memoPrompt: String {
        if free { return String(localized: "답을 적어 주세요") }
        // 0.2.7: '메모 필요' 선택지도 첨부를 붙였으면 이미 보낼 수 있다(서버도 같다): 그때는 보통 메모칸 글로.
        if review.noteRequired(hasAttachments: !answerFiles.isEmpty) { return String(localized: "메모 (꼭 적어 주세요)") }
        return isMac ? String(localized: "메모 (선택) — 다른 생각이나 조건") : String(localized: "메모 남기기")
    }

    private var memoField: some View {
        TextField(memoPrompt, text: $review.note, prompt: isMac ? nil : Text(memoPrompt).foregroundStyle(CE.ink3), axis: .vertical)
            .lineLimit(1...6)
            .lineSpacing(CELeading.spacing(15, isMac ? 1.5 : 1.35))
            .focused($memoFocused)
            .onChange(of: memoFocused) { _, focused in router.inlineFieldFocused = focused }
            // 눌러서 연 칸은 바로 쓸 수 있게 한다.
            .onAppear { if memoWanted { memoFocused = true } }
            .onDisappear { if memoFocused { router.inlineFieldFocused = false } }
            .disabled(busy || store.isArchive)
            .onSubmit { if free && typed && !locked && !busy && !stale { memoOnly = true; review.freeConfirmationCancelled = false } }
            .accessibilityLabel(free ? "답" : "메모")
    }

    /// iPhone: 메모만 적었으면 '메모만 보내기'(누르면 확인 단추가 나온다). 고르기 전에는 아무것도 두지 않는다.
    @ViewBuilder private var phoneNextStep: some View {
        if free {
            if typed && review.freeConfirmationCancelled {
                Button("답 확인") { review.freeConfirmationCancelled = false }
                    .buttonStyle(DecisionPillStyle(filled: false)).disabled(busy)
            }
        } else if typed && !decision.isToolPermission {
            // 도구 승인 카드는 허용·거절 가운데 하나를 고른다(메모만 보내면 서버가 거절로 본다).
            Button("메모만 보내기") { memoOnly = true }
                .buttonStyle(DecisionPillStyle(filled: false)).disabled(busy || store.isArchive)
        }
    }

    private var routerWriteBlockedReason: String? { store.writeBlockedReason ?? lockHint }

    /// One column; three or fewer options sit side by side when each still gets about 200pt (web auto-fit grid).
    @ViewBuilder private func options(disabled: Bool) -> some View {
        let items = Array(decision.options.enumerated())
        if !isMac {
            VStack(spacing: 8) {
                ForEach(items, id: \.offset) { _, option in optionTile(option, disabled: disabled) }
            }
            .sensoryFeedback(.selection, trigger: review.choice)
        } else if items.count > 1 && items.count <= 3 {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: 8) {
                    ForEach(items, id: \.offset) { _, option in
                        optionTile(option, disabled: disabled)
                            .frame(minWidth: 200, idealWidth: 200, maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                VStack(spacing: 8) {
                    ForEach(items, id: \.offset) { _, option in optionTile(option, disabled: disabled) }
                }
            }
        } else {
            VStack(spacing: 8) {
                ForEach(items, id: \.offset) { _, option in optionTile(option, disabled: disabled) }
            }
        }
    }

    private func optionTile(_ option: DecisionOption, disabled: Bool) -> some View {
        OptionTile(option: option,
                   recommended: option.k == decision.rec,
                   picked: review.choice == option.k,
                   somethingPicked: review.choice != nil,
                   wasLastChoice: decision.reopenNote != nil && decision.lastChoice == option.k) {
            review.choice = review.choice == option.k ? nil : option.k
            memoOnly = false
        }
        .disabled(disabled)
    }
}

/// iPhone 메모칸의 바탕: 깔끔은 회색 카드 위의 흰 칸, 다른 테마는 `ceField` 와 같은 바탕과 선.
struct PhoneMemoWell: ViewModifier {
    let focused: Bool
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        content
            .background(CE.borderless ? CE.controlFill : CE.isStandard ? CE.bgDeep.opacity(0.5) : CE.surface, in: shape)
            .overlay {
                if !CE.borderless {
                    shape.strokeBorder(focused ? CE.accent.opacity(0.85) : CE.isStandard ? CE.wash.opacity(0.12) : CE.lineStrong,
                                       lineWidth: focused ? max(1.5, CE.borderWidth) : CE.borderWidth)
                }
            }
    }
}

/// iPhone: a 56pt row — the label, a quiet '추천' beside it, the description under it, a check at the end once picked.
/// 깔끔: a white row on a grey card (a grey row where there is no card, as in the answer sheet), no line; the rows that
/// were not picked step back to ink-2.
/// Mac, web option tile: quiet glass fill; the recommended one violet with a ring; the picked one deep violet with a
/// focus ring and a check. When another option is picked the recommended one steps back.
struct OptionTile: View {
    let option: DecisionOption
    let recommended: Bool
    let picked: Bool
    let somethingPicked: Bool
    let wasLastChoice: Bool
    var hint = String(localized: "고른 뒤 아래 확인 버튼을 눌러야 결정이 전달됩니다")
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.ceInsideGlass) private var insideCard
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        Button(action: action) {
            Group { if isMac { deskLabel } else { phoneLabel } }
                .background(fill, in: shape)
                .overlay { if !CE.borderless { shape.strokeBorder(stroke.color, lineWidth: stroke.width) } }
                .contentShape(shape)
                .animation(CEMotion.fade, value: picked)
        }
        .buttonStyle(OptionPressStyle())
        .onHover { hovering = $0 }
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityHint(hint)
    }

    private var phoneLabel: some View {
        let label = Text(option.label).font(.callout.weight(.semibold))
            .foregroundStyle(picked || (isEnabled && !somethingPicked) ? CE.ink : CE.ink2)
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
        // 깔끔: Mac 과 같이 추천은 알약, 나머지는 글.
        let pill = recommended && CE.borderless
        let notes = [recommended && !pill ? String(localized: "추천") : nil, wasLastChoice ? String(localized: "직전 답") : nil,
                     option.needsNote ? String(localized: "메모 필요") : nil].compactMap { $0 }.joined(separator: " · ")
        return HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                if notes.isEmpty, !pill {
                    label
                } else {
                    let note = HStack(alignment: .firstTextBaseline, spacing: 6) {
                        if pill { RecommendedPill() }
                        if !notes.isEmpty { Text(notes).font(CEFont.note).foregroundStyle(CE.ink2) }
                    }
                    // 이름이 길면 꼬리말을 아랫줄로 내린다.
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) { label; note.fixedSize() }
                        VStack(alignment: .leading, spacing: 2) { label; note }
                    }
                }
                if let desc = option.desc, !desc.isEmpty {
                    Text(desc).font(CEFont.note).foregroundStyle(CE.ink2)
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
            // 자리를 늘 비워 두어 고를 때 글이 다시 꺾이지 않는다.
            Image(systemName: "checkmark.circle.fill").font(.title3)
                .foregroundStyle(CE.borderless ? CE.accent : CE.onSelection)
                .opacity(picked ? 1 : 0)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
        .frame(maxWidth: .infinity, minHeight: 50, alignment: .leading)
    }

    private var deskLabel: some View {
        // Web .ibx-opt: min 48, padding 11 14, gap 3; label 15 / 600 at 1.4, description 13 at 1.5 ink-2.
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .center, spacing: 8) {
                Text(option.label).font(labelFont).foregroundStyle(isEnabled || picked ? CE.ink : CE.ink2)
                    .lineSpacing(CELeading.spacing(15, 1.4))
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                if CE.macClean {
                    // 결재함 칸의 선택지와 같다: 추천은 알약, 나머지는 글.
                    if recommended { RecommendedPill() }
                    let notes = [wasLastChoice ? String(localized: "직전 답") : nil, option.needsNote ? String(localized: "메모 필요") : nil].compactMap { $0 }.joined(separator: " · ")
                    if !notes.isEmpty { Text(notes).font(.ceSystem(size: 12)).foregroundStyle(CE.ink2) }
                } else {
                    if recommended { RecommendedBadge() }
                    if wasLastChoice { Tag(String(localized: "직전 답")) }
                    if option.needsNote { Tag(String(localized: "메모 필요")) }
                }
                Spacer(minLength: 0)
                if picked {
                    Image(systemName: "checkmark").font(.ceSystem(size: 13, weight: .bold)).foregroundStyle(CE.onSelection)
                        .accessibilityHidden(true)
                }
            }
            if let desc = option.desc, !desc.isEmpty {
                Text(desc).font(CEFont.secondary).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.spacing(13, 1.5))
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, minHeight: 48, maxHeight: .infinity, alignment: .topLeading)
    }

    private var labelFont: Font { .ceSystem(size: 15, weight: .semibold) }

    private var lit: Bool { hovering && isEnabled }
    private var fill: Color {
        // 깔끔: 카드 위에서는 흰 칸, 카드가 없는 흰 바탕(답 시트)에서는 옅은 회색 칸.
        if CE.macClean, picked { return CE.pickedFill }
        if CE.macClean, lit { return insideCard ? CE.optionHover : CE.wash.opacity(CE.style.dark ? 0.14 : 0.09) }
        if CE.borderless { return insideCard ? CE.controlFill : CE.wash.opacity(CE.style.dark ? 0.1 : 0.05) }
        if picked { return CE.violet.opacity(0.5) }
        if recommended && !somethingPicked { return CE.violet.opacity(lit ? 0.32 : 0.2) }
        return CE.wash.opacity(lit ? 0.11 : 0.06)
    }
    private var stroke: (color: Color, width: CGFloat) {
        if picked { return (CE.accent, 2) }
        if recommended { return somethingPicked ? (CE.violet.opacity(0.5), 1) : (CE.violet.opacity(0.9), 1.5) }
        return (CE.wash.opacity(0.14), 1)
    }
}

/// Mac: web accent badge (.badge[data-tone=accent]: 20 tall, 12 / 650): white text on the violet fill.
private struct RecommendedBadge: View {
    var body: some View {
        Text("추천")
            .font(.ceSystem(size: 12, weight: .semibold))
            .foregroundStyle(CE.onAccent)
            .padding(.horizontal, 7).frame(minWidth: 20, minHeight: 20)
            .background(CE.accentFill, in: CECapsule())
            .fixedSize()
    }
}

/// Quiet press feedback for option tiles: a touch brighter and a hair smaller. Disabled options keep their fill and
/// ring; only the label steps down to ink-2 (web .ibx-opt:disabled), so locked cards stay readable.
/// 깔끔: a white row cannot get brighter, so a press fades it.
struct OptionPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .brightness(configuration.isPressed && !CE.borderless ? 0.06 : 0)
            .opacity(configuration.isPressed && CE.borderless ? 0.7 : 1)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.985 : 1)
            .animation(.easeOut(duration: 0.09), value: configuration.isPressed)
    }
}

// MARK: - 열어서 확인할 것

extension Decision {
    /// 글을 다 읽고 답해야 하는 결재: 되돌리기 어려운 것, 명령 실행 승인, 사용 한도. 빠른 키와 묶음 답에서 뺀다.
    var needsOpening: Bool { isToolPermission || kind == "usage_limit" || DecisionRisk.irreversible(self) }
}

// MARK: - Confirm bar (second step; nothing is sent on the first tap)

/// 선택지를 누른 바로 그 자리에 확인 단추가 나타나므로, 막 나타난 아주 잠깐만 누름을 받지 않는다. 그동안에도 흐리게 하지 않는다.
enum ConfirmHold {
    static let seconds: TimeInterval = 0.35
    static var now: TimeInterval { ProcessInfo.processInfo.systemUptime }
    static func accepts(shownAt: TimeInterval?, now: TimeInterval = ConfirmHold.now) -> Bool {
        shownAt.map { now - $0 >= seconds } ?? true
    }
}

/// 두 번째 누름을 받는 단추.
struct HeldConfirmButton<Label: View>: View {
    let action: () -> Void
    @ViewBuilder let label: Label
    @State private var shownAt: TimeInterval?
    var body: some View {
        Button { if ConfirmHold.accepts(shownAt: shownAt) { action() } } label: { label }
            .onAppear { shownAt = ConfirmHold.now }
    }
}

struct ConfirmBar: View {
    let quoted: String?
    let verb: String
    let hint: String?
    let busy: Bool
    let disabled: Bool
    /// Narrow Mac window: the confirm button takes the row's width. iPhone always does, as the chat card's 50pt pill.
    let stretch: Bool
    /// 세 칸 화면: 오른쪽 끝에 '취소' 다음 확인(높이 32). 인용 부호 없이 '…으로 결정'.
    var desk = false
    var onConfirm: () -> Void
    var onCancel: () -> Void

    var body: some View {
        // Web .ibx-confirm: hint 13 at 1.45 ink-2; a 44pt primary (gbtn--m) and a 44pt ghost 취소.
        VStack(alignment: desk ? .trailing : .leading, spacing: isMac ? 6 : 8) {
            if let hint {
                Text(hint).font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 2)
            }
            HStack(spacing: isMac ? 8 : 4) {
                if desk { Button("취소", action: onCancel).ceSecondaryButton().disabled(busy).fixedSize() }
                Group { if isMac { confirm.ceProminentButton() } else { confirm.buttonStyle(DecisionPillStyle(filled: true)) } }
                    .disabled(busy || disabled)
                if !desk { Button("취소", action: onCancel).ceGhostButton().disabled(busy).fixedSize() }
                if isMac && !stretch && !desk { Spacer(minLength: 0) }
            }
            .controlSize(desk ? .small : .regular)
        }
    }

    private var confirm: some View {
        HeldConfirmButton {
            guard !busy, !disabled else { return }
            onConfirm()
        } label: {
            // 보내는 동안에도 단추의 폭은 그대로다.
            ZStack {
                words.opacity(busy ? 0 : 1).accessibilityHidden(busy)
                if busy {
                    HStack(spacing: 6) {
                        Group { if isMac { ProgressView() } else { CEButtonSpinner() } }.controlSize(.small)
                        Text("보내는 중").lineLimit(1)
                    }
                }
            }
            .frame(maxWidth: isMac && stretch ? .infinity : nil)
        }
    }

    /// A long quote truncates; the verb always stays visible.
    /// 영어는 동사가 앞에 온다("Go with 'A'"). 한국어는 예전 그대로 인용 뒤에 동사("'A'로 결정").
    private var words: some View {
        HStack(spacing: 0) {
            let shown = quoted.map { desk ? $0 : "'\($0)'" }
            if AppLanguage.current == .en {
                Text(verb).lineLimit(1).fixedSize()
                if let shown { Text(verbatim: " \(shown)").lineLimit(1).truncationMode(.tail) }
            } else {
                if let shown { Text(verbatim: shown).lineLimit(1).truncationMode(.tail) }
                Text(verb).lineLimit(1).fixedSize()
            }
        }
    }
}

/// The decision's background as the web draws it (.md.ibx-detail: full markdown at 14.5 / 1.6, tables and headings
/// included). Only a really long text is cut, at about twelve lines with a soft fade, and the line height is the same
/// open or closed so nothing jumps when it opens.
private struct ClampedDetail: View {
    let text: String
    let expanded: Bool
    /// nil 이면 화면마다의 줄 높이.
    var lineHeight: Double? = nil
    let onToggle: () -> Void
    @State private var fullHeight: CGFloat = 0

    /// About twelve lines at 14.5 / 1.6.
    private let limit: CGFloat = 280
    /// A text only a few lines over the limit is shown whole: cutting it would save almost nothing.
    private var clamps: Bool { fullHeight > limit + 70 }
    private var cut: Bool { clamps && !expanded }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            MarkdownText(text: text, size: isMac ? 14.5 : 15, lineHeight: lineHeight ?? (isMac ? 1.6 : 1.45)).foregroundStyle(isMac ? CE.ink : CE.ink2)
                .fixedSize(horizontal: false, vertical: true)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                .frame(maxHeight: cut ? limit : nil, alignment: .top)
                .clipped()
                .mask {
                    if cut {
                        LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 1 - 28 / limit),
                                               .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom)
                    } else {
                        Rectangle()
                    }
                }
            if clamps {
                DisclosureLink(title: expanded ? String(localized: "접기") : String(localized: "더 보기"), expanded: expanded, action: onToggle)
            }
        }
    }
}

/// An answer must refer to the exact content the person reviewed, even while polling updates the store.
struct DecisionReview {
    private(set) var decision: Decision
    var choice: String?
    var note: String
    var freeConfirmationCancelled = false

    init(decision: Decision) {
        self.decision = decision
        choice = decision.options.contains(where: { $0.k == decision.lastChoice }) ? decision.lastChoice : nil
        note = decision.lastNote ?? ""
    }
    func isStale(comparedTo latest: Decision?) -> Bool {
        guard let latest else { return true }
        return latest.id != decision.id || latest.updatedAt != decision.updatedAt || latest.status != decision.status
    }
    func showsConfirmation(comparedTo latest: Decision?, memoOnly: Bool, busy: Bool = false) -> Bool {
        guard decision.kind != "usage_limit", decision.status == "open", busy || !isStale(comparedTo: latest) else { return false }
        let typed = !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return decision.options.contains { $0.k == choice }
            || (typed && (memoOnly || (decision.options.isEmpty && !freeConfirmationCancelled)))
    }
    /// hasAttachments: 이 답에 실을 첨부가 있다(결재 답 첨부. 메모가 있어야 하는 선택지는 첨부로도 답이 된다, 서버와 같다).
    func canSubmit(comparedTo latest: Decision?, hasAttachments: Bool = false) -> Bool {
        guard decision.status == "open", !isStale(comparedTo: latest) else { return false }
        if decision.kind == "usage_limit" { return UsageLimitInfo.accepts(decision, choice: choice) }
        if decision.options.isEmpty { return !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
        guard decision.options.contains(where: { $0.k == choice }) else { return false }
        // 0.2.7: '메모에 적음' 같은 선택지는 메모(또는 첨부)가 있어야 보낸다(서버도 400 으로 막는다).
        return !noteMissing(hasAttachments: hasAttachments)
    }
    /// 0.2.7: 고른 선택지가 메모를 요구하고 첨부도 없다(메모칸이 '메모 (꼭 적어 주세요)'). 첨부가 있으면 이미 보낼 수 있다.
    func noteRequired(hasAttachments: Bool = false) -> Bool {
        decision.options.first(where: { $0.k == choice })?.needsNote == true && !hasAttachments
    }
    /// 0.2.7: 고른 선택지가 메모를 요구하는데 메모도 첨부도 없다.
    func noteMissing(hasAttachments: Bool = false) -> Bool {
        noteRequired(hasAttachments: hasAttachments) && note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
    mutating func reviewLatest(_ latest: Decision) {
        guard latest.id == decision.id else { return }
        decision = latest
        choice = nil
        freeConfirmationCancelled = false
        // The person's draft is deliberately retained; refreshed server notes cannot replace it.
    }
}

/// Local card focus only. A text editor keeps every character and Return/Escape it handles.
struct ApprovalKeyboardShortcuts: ViewModifier {
    /// 끄면 아무 키도 붙이지 않는다(되돌리기 어려운 결재, 명령 승인).
    var active = true
    /// 세 칸 화면의 대화 카드: 빈 입력칸에 커서가 있으면 눌렀을 때 빌려 온다. 글을 치면 커서와 그 글을 돌려준다.
    var borrowsFocus = false
    let enabled: Bool
    /// 지금 고른 답. 막힌 뒤에 이 값이 생기면 마우스로 고른 것이다.
    var chosen: String? = nil
    let onNumber: (Int) -> Bool
    let onReturn: () -> Void
    let onCancel: () -> Void
    #if os(macOS)
    @FocusState private var focused: Bool
    @State private var gate = ApprovalKeyGate()
    @State private var lender = ComposerLender()
    private var editing: Bool {
        (NSApp.keyWindow?.firstResponder as? NSTextView)?.isEditable == true
    }
    #endif

    func body(content: Content) -> some View {
        #if os(macOS)
        if active { keyed(content) } else { content }
        #else
        content
        #endif
    }

    #if os(macOS)
    private func keyed(_ content: Content) -> some View {
        content
            .focusable().focused($focused)
            .simultaneousGesture(TapGesture().onEnded {
                // Let a clicked text field become first responder before deciding to focus its enclosing card.
                Task { @MainActor in
                    await Task.yield()
                    if !editing || borrowsFocus && lender.borrow() { focused = true }
                }
            })
            .onChange(of: chosen) { _, now in if now != nil, gate.blocked { gate.release() } }
            .onKeyPress(phases: [.down, .repeat]) { press in
                guard enabled, !editing, let key = ApprovalKey(press) else { return .ignored }
                if press.phase == .repeat, !key.repeats { return .handled }
                return take(key)
            }
    }

    private func take(_ key: ApprovalKey) -> KeyPress.Result {
        switch key {
        case .number(let number):
            switch gate.number(number) {
            // 없는 번호면 그 숫자는 글이다.
            case .pick: if !onNumber(number) { _ = gate.text(); return stop(.hold) }
            case .hold: break
            case let answer: return stop(answer)
            }
        case .text: return stop(gate.text())
        case .confirm: if gate.confirms() { onReturn() }
        case .cancel: gate.release(); onCancel()
        case .next, .previous: return .ignored
        }
        return .handled
    }

    /// 대화에 쓰려던 글일 수 있다. 숫자로 고른 것을 되돌리고, 다시 고를 때까지 Return 으로 결정하지 않는다.
    private func stop(_ answer: ApprovalKeyGate.Answer) -> KeyPress.Result {
        var digit: Int?
        if case .undo(let number) = answer { digit = number; onCancel() }
        guard lender.giveBack(typed: digit) else { return .ignored }
        gate = ApprovalKeyGate()
        return .handled
    }
    #endif

    static func optionNumber(_ characters: String, editing: Bool) -> Int? {
        guard !editing, characters.count == 1, let number = Int(characters), (1...9).contains(number) else { return nil }
        return number
    }
}

#if os(macOS)
/// 대화 입력칸에서 빌려 온 커서. 쓰던 글이 있거나 한글을 조합하는 중이면 빌리지 않는다.
@MainActor final class ComposerLender {
    private weak var editor: MacComposerTextView.Editor?

    static func lends(text: String, composing: Bool) -> Bool { text.isEmpty && !composing }

    func borrow() -> Bool {
        guard let editor = NSApp.keyWindow?.firstResponder as? MacComposerTextView.Editor,
              Self.lends(text: editor.string, composing: editor.hasMarkedText()) else { return false }
        self.editor = editor
        return true
    }
    /// 커서와 지금 친 글자를 입력칸에 돌려준다. `typed`: 글의 앞머리였던 숫자.
    func giveBack(typed: Int?) -> Bool {
        guard let editor, let window = editor.window, editor.isEditable, window.makeFirstResponder(editor) else { return false }
        self.editor = nil
        if let typed { editor.insertText("\(typed)", replacementRange: NSRange(location: NSNotFound, length: 0)) }
        if let event = NSApp.currentEvent, event.type == .keyDown { editor.keyDown(with: event) }
        return true
    }
}
#endif
