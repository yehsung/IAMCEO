import SwiftUI
import ImageIO
import QuickLook
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - 대화
//
// The project conversation (총괄) plus one thread per 팀장, after the web thread (Thread.tsx / thread.css):
// my words are violet bubbles on the right, team reports are glass cards, server notices are centred pills.
// Delivery stays honest and compact: "시간  전달 대기 / 보냄 / 보류 / 받음 / 실패". "받음" is never "done"; what a label
// means is a tooltip (Mac) or a tap popover, never a standing line of text.
// Mac: AppShell docks the shared ComposerBar under this screen, bound to `router.chatTarget`, so no composer here.
// iOS: the composer is inline at the bottom; the recipient is picked by chips. (The recipients column is the wide
// layout, which only Mac reaches: the iOS app is iPhone-only and iPad is not supported.)

struct ChatView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.ceWide) private var wide
    @Environment(\.requestColumnShown) private var columnShown

    var body: some View {
        if !store.hasState {
            ChatPlaceholder()
        } else if wide {
            // Column width + divider = 231pt: AppShell offsets the docked Mac composer by exactly this much.
            HStack(spacing: 0) {
                ChatRecipientList()
                    .frame(width: 230)
                Rectangle().fill(CE.line).frame(width: 1)
                VStack(spacing: 0) {
                    ChatThreadHeader()
                    ChatThread()
                    #if os(macOS)
                    // 0.3.1(A5): 비서 칸의 빠른 답 단추. 대화 아래, 붙어 있는 입력칸 바로 위(없으면 높이 0).
                    ChatQuickReplies()
                    #endif
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                #if os(iOS)
                .ceBar(.bottom) { ChatInlineComposer() }
                #endif
                // 0.3.1(A8): Mac 요청판 칸(300pt). 펼쳤고 들어갈 폭일 때만(AppShell 이 정해 내려 준다). 칸을 여닫아 대화 폭이 바뀌면
                // 대화가 맨 아래에 붙어 있을 때 다시 맞춘다(ChatConversation 의 크기 바뀜 갈래, critic A12).
                if columnShown {
                    Rectangle().fill(CE.line).frame(width: 1)
                    RequestBoardColumn()
                }
            }
        } else {
            let scope = ChatScope(store: store, router: router)
            // 0.3.4: iPhone 비서 칸은 칩 줄 없이(피클처럼 위쪽 제목 한 줄만).
            let bare = !isMac && scope.mode != nil && scope.isProjectThread && !store.isArchive
            // 두 갈래는 서로 다른 화면이다. 한 화면 안에서 칩 줄만 넣었다 빼면 대화 목록의 배치가 끝없이 돌아 앱이 굳는다
            // (iPhone 시험 testSecretaryModeDrawsTheOwnerThreadAndTeamNewsApart, 12-23).
            Group {
                if bare {
                    VStack(spacing: 0) { ChatCompactNotes(); ChatThread() }
                } else {
                    VStack(spacing: 0) { ChatRecipientChips(); ChatCompactNotes(); ChatThread() }
                }
            }
            #if os(iOS)
            .ceBar(.bottom) { ChatInlineComposer() }
            // The recipient's detail link lives in the nav bar (AppShell leaves the trailing slot empty on Chat).
            .toolbar {
                // 0.3.4: 비서 칸(bare)의 머리(메뉴·아잉이·결재)는 AppShell.secretaryHeader 가 그린다.
                if !bare, !store.isArchive, let member = scope.currentMember {
                    ToolbarItem(placement: .topBarTrailing) {
                        let title = member.kind == "worker" ? String(localized: "\(member.name) 팀원 보기") : String(localized: "\(chatLeadLabel(member)) 보기")
                        Button { router.openMember(member.id) } label: { Image(systemName: "person.crop.circle") }
                            .help(title)
                            .accessibilityLabel(title)
                    }
                }
            }
            #endif
        }
    }
}

// MARK: - Message rows

/// One thread entry: my bubble, a centred system pill, or a team report card.
struct ChatMessageRow: View {
    let message: Message
    /// This is my latest message to its target and its delivery is failed/held, so it still needs me.
    var isLatestProblem = false
    /// "{대상}에게" on my bubbles. Off inside one member's thread, where every bubble goes to that member.
    var showsTarget = true
    /// Z(0.2.6): the reply line at the bottom of the thread speaks for this message, so its footer drops the wait line.
    var hidesWaits = false
    /// 0.3.1(A1·A2): 비서 모드의 비서 칸(대표 대화). 내 글 발바닥이 '전달됨 → 읽는 중 → 답함'이 된다.
    var secretaryThread = false
    /// 0.3.1(A1): 비서 칸에서 비서가 쓴 글이라 받은 말풍선으로 그린다.
    var bubble = false
    /// 0.3.1(A1): 같은 사람의 잇단 말풍선 묶음의 마지막(시각은 여기에만).
    var groupEnd = true
    /// 0.3.1(A3): 이 글 아래에 붙일 대화 안 요청 카드(비서 칸, 새 서버). 다른 칸은 비어 있어 지금 그대로다.
    var requestCards: [OwnerRequest] = []
    /// 0.3.1(A4): 비서 말풍선이 결재 카드를 다 열린 카드로 그릴까(같은 결재는 가장 최근 비서 글에만).
    var showsDecisionCard = true
    /// 0.3.1: 글로 가기 강조. 비서 말풍선은 말풍선 모양에 그리고(ChatSecretaryRow), 다른 행은 행 테두리(rowView)다.
    var highlighted = false
    /// 0.3.4: 앞 말풍선과 한 묶음(iPhone 의 맞닿는 모서리).
    var joinsAbove = false
    /// 0.3.4: 내 글 가운데 가장 최근 글. iPhone 비서 칸은 이 글(과 문제가 있는 글)에만 전달 상태를 단다.
    var latestMine = true
    var body: some View {
        if message.mine {
            if requestCards.isEmpty {
                ChatMineRow(message: message, isLatestProblem: isLatestProblem, showsTarget: showsTarget, hidesWaits: hidesWaits,
                            secretaryThread: secretaryThread, latestMine: latestMine, highlighted: highlighted)
            } else {
                // 비서가 따로 답하지 않은 요청: 요청을 만든 대표 글 아래에 붙인다.
                VStack(alignment: .leading, spacing: 6) {
                    ChatMineRow(message: message, isLatestProblem: isLatestProblem, showsTarget: showsTarget, hidesWaits: hidesWaits,
                                secretaryThread: secretaryThread, latestMine: latestMine, highlighted: highlighted)
                    ForEach(requestCards) { RequestProgressCard(request: $0) }
                }
            }
        } else if message.kind == "시스템" {
            if requestCards.isEmpty {
                ChatSystemRow(message: message)
            } else {
                // 비서가 말 없이 턴을 끝내 서버가 남긴 확인 글('비서가 PM에게 요청을 넘겼습니다')이 요청의 답 글이면 그 아래에 붙인다.
                // 여기서 카드를 버리면 PM 이 일을 시작해 목록을 다시 읽는 그때 카드가 대화에서 사라졌다(검토 app-state-1).
                VStack(alignment: .leading, spacing: 6) {
                    ChatSystemRow(message: message)
                    ForEach(requestCards) { RequestProgressCard(request: $0) }
                }
            }
        } else if bubble {
            ChatSecretaryRow(message: message, groupEnd: groupEnd, joinsAbove: joinsAbove, requestCards: requestCards, showsDecisionCard: showsDecisionCard,
                             highlighted: highlighted)
        } else {
            ChatReportRow(message: message)
        }
    }
}

/// My message: violet bubble on the right (radius 18 18 5 18), then "time  delivery" and at most one action.
struct ChatMineRow: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let message: Message
    var isLatestProblem = false
    var showsTarget = true
    var hidesWaits = false
    /// 0.3.1(A2): 비서 칸. 받음(delivered) 뒤의 단어가 전달됨 → 읽는 중 → 답함이 된다(다른 칸은 '받음' 그대로).
    var secretaryThread = false
    /// 0.3.4: 내 글 가운데 가장 최근 글(iPhone 비서 칸의 발바닥은 이 글에만).
    var latestMine = true
    /// 글로 가기 강조. 메신저 모양이면 말풍선에 그린다(그 밖은 행 테두리).
    var highlighted = false
    @State private var explaining = false
    @State private var resending = false
    @State private var resendError: String?

    private var info: DeliveryInfo? { DeliveryInfo(message.delivery) }
    private var waits: [ChatDeliveryWait] { hidesWaits ? [] : ChatDeliveryWait.lines(message, target: target) }
    /// Z(0.2.6): "읽었지만 답하지 않았습니다" / "답하기 전에 멈췄습니다" under the bubble (the server's reply state).
    private var replyNote: String? { store.isArchive ? nil : ChatReplyBoard.footnote(message.reply, secretary: secretaryThread) }
    /// 0.3.1(A2): 비서 칸의 발바닥 단계(전달됨·읽는 중·답함·읽음). 없으면 지금의 전달 단어.
    private var receipt: SecretaryReceipt? {
        guard secretaryThread, !store.isArchive else { return nil }
        return SecretaryReply.receipt(message, name: target.map(chatReplyName) ?? rankName("secretary"))
    }
    private var note: String? {
        let value = message.deliveryNote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return value.isEmpty ? nil : plainDeliveryNote(value, code: message.deliveryCode)
    }
    /// Who the message waits on: the targeted member, or the lead for a project message (0.3.0 비서 모드: the 비서).
    private var target: Member? {
        if let id = message.targetMemberId { return store.members.first { $0.id == id } }
        return store.frontMember
    }
    private var targetName: String? { Self.targetName(message, showsTarget: showsTarget, members: store.members) }
    /// 내 글 위의 받는 이 꼬리표('{이름}에게')에 쓸 이름. 받는 이를 고르지 않은 글이나 꼬리표를 끈 칸(한 직원의 대화)이면 nil.
    static func targetName(_ message: Message, showsTarget: Bool, members: [Member]) -> String? {
        guard showsTarget, message.targetMemberId != nil || message.targetName != nil else { return nil }
        if let name = message.targetName, !name.isEmpty { return name }
        return message.targetMemberId.flatMap { id in members.first { $0.id == id }?.name } ?? String(localized: "명부에 없는 대상")
    }
    /// Why a resend cannot go out right now (shown as the button's tooltip, not as a line).
    private var lockReason: String? {
        if let notice = store.connectionNotice { return notice }
        if store.showsOffline { return String(localized: "서버에 연결되지 않아 지금은 다시 보낼 수 없습니다") }
        if store.connectionStatus != .connected { return String(localized: "잠시 연결을 확인하는 중") }
        if let connection = store.projectConnection, !connection.ok {
            return connection.ownerDetail ?? String(localized: "이 프로젝트의 실행 연결에 문제가 있어 지금은 다시 보낼 수 없습니다")
        }
        if store.isSending(projectID: message.projectId, targetMemberID: message.targetMemberId) { return String(localized: "보내는 중입니다") }
        return nil
    }

    /// 0.3.4: iPhone 비서 칸의 메신저 모양(테두리·그림자 없는 말풍선, 발바닥은 필요한 글에만).
    private var messenger: Bool { secretaryThread && ChatBubbleMetrics.messenger }
    /// 메신저 모양에서 발바닥을 달 글: 아직 답이 없는 가장 최근 글, 그리고 못 보냈거나 기다리는 까닭·멈춘 까닭이 있는 글.
    static func showsFooter(delivery: String?, step: SecretaryReceipt.Step?, latest: Bool, waits: Bool, noted: Bool) -> Bool {
        if waits || noted || !["sent", "delivered"].contains(delivery ?? "") { return true }
        return latest && step != .replied
    }
    private var footed: Bool {
        // 답 줄이 이 글을 맡고 있으면('아잉이에게 보내는 중'·'읽는 중') 같은 말을 말풍선 아래에 또 달지 않는다.
        if messenger, hidesWaits, replyNote == nil, !["failed", "held"].contains(message.delivery ?? "") { return false }
        return !messenger || Self.showsFooter(delivery: message.delivery, step: receipt?.step, latest: latestMine, waits: !waits.isEmpty, noted: replyNote != nil)
    }

    var body: some View {
        HStack(spacing: 0) {
            // 작업대 (flat): my message is a full-width block at the leading edge like the report lines, not a bubble on
            // the right.
            if CE.style.bubble != .flat { Spacer(minLength: isMac ? 96 : messenger ? ChatBubbleMetrics.phoneMineInset : 40) }
            VStack(alignment: .trailing, spacing: 4) {
                bubble
                if footed { footer }
                if let resendError {
                    Text(resendError)
                        .font(CEFont.secondary).foregroundStyle(CE.danger)
                        .ceLineHeight(13, 1.45)
                        .multilineTextAlignment(.trailing)
                        .lineLimit(3)
                        .padding(.trailing, 4)
                }
            }
            .frame(maxWidth: CE.style.bubble == .flat ? 720 : 620, alignment: .trailing)
            if CE.style.bubble == .flat { Spacer(minLength: 0) }
        }
        // A footer with a reason line belongs to this bubble: keep clear air below it before the next message.
        .padding(.bottom, info != nil && (note != nil || !waits.isEmpty) || replyNote != nil ? 6 : 0)
    }

    /// Web .th-mine: gap 8, padding 10 15 11.
    private var bubble: some View {
        let shape = messenger ? ChatBubbleShape.messenger : ChatBubbleShape.shape
        return VStack(alignment: .leading, spacing: 8) {
            if let targetName {
                Text("\(targetName)에게").font(ChatFont.bubbleTo).foregroundStyle(ChatPalette.bubbleTo).lineLimit(1)
            }
            if !message.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                ChatBodyText(text: message.body, messenger: messenger)
            }
            if !message.attachments.isEmpty {
                ChatAttachments(items: message.attachments, onBubble: true)
            }
        }
        .foregroundStyle(CE.palette.onOwnerBubble)
        .tint(ChatPalette.bubbleLink)
        .padding(.horizontal, CESpace.scaled(messenger ? ChatBubbleMetrics.paddingHorizontal : 15))
        .padding(.top, CESpace.scaled(messenger ? ChatBubbleMetrics.paddingTop : 10)).padding(.bottom, CESpace.scaled(messenger ? ChatBubbleMetrics.paddingBottom : 11))
        .frame(maxWidth: CE.style.bubble == .flat ? .infinity : nil, alignment: .leading)
        .background(messenger ? store.secretaryCharacter?.bubble ?? ChatPalette.bubble : ChatPalette.bubble, in: shape)
        .overlay { if !messenger || (CE.style.bubble == .outline && !highlighted) { ChatOwnerBubbleEdge(shape: shape) } else if highlighted { shape.strokeBorder(CE.accent, lineWidth: 2).allowsHitTesting(false) } }
        .background { if !messenger, CE.style.elevation == .shadow { shape.fill(ChatPalette.bubble).shadow(color: CE.shadow.opacity(CE.style.dark ? 0.4 : 0.14), radius: 8, y: 3) } }
        .chatMessageMenu(message)
        .messengerMenu(message, text: message.body, shape: shape, active: messenger)
    }

    /// Web .th-foot: 12.5 / 1.4 in ink-2, column gap 8, 4 in from the bubble's edge; the time's tooltip is the full date.
    /// One clean line (time · state · action); the reason, when there is one, sits on its own quiet line under it
    /// instead of wrapping the state and the action across two lines.
    private var footer: some View {
        VStack(alignment: .trailing, spacing: 1) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(clockTime(message.at)).monospacedDigit().foregroundStyle(CE.ink2).fixedSize()
                    .help(parseISODate(message.at).map(koDateTime) ?? "")
                if let receipt { receiptLabel(receipt) } else if let info { deliveryLabel(info) }
                if !store.isArchive, message.delivery == "failed" {
                    resendButton
                } else if !store.isArchive, message.delivery == "held", isLatestProblem, let target {
                    heldAction(target)
                }
            }
            if !waits.isEmpty {
                TimelineView(.periodic(from: .now, by: 60)) { timeline in
                    VStack(alignment: .trailing, spacing: 1) {
                        ForEach(Array(waits.enumerated()), id: \.offset) { _, wait in
                            Text(wait.label(now: timeline.date) ?? "")
                                .foregroundStyle(waitReasonTone(wait.reason).color)
                                .multilineTextAlignment(.trailing)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .frame(maxWidth: 360, alignment: .trailing)
                }
            }
            if info != nil, let note {
                Text(note)
                    .foregroundStyle(chatDeliveryColor(message.delivery).opacity(0.8))
                    .multilineTextAlignment(.trailing)
                    .lineLimit(2)
                    .lineSpacing(CELeading.meta)
                    .frame(maxWidth: 360, alignment: .trailing)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let replyNote {
                // Quiet: a fact about the past turn, not something to fix.
                Text(replyNote)
                    .foregroundStyle(CE.ink3)
                    .multilineTextAlignment(.trailing)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityLabel(replyNote)
            }
        }
        .font(CEFont.meta)
        .padding(.trailing, 4)
    }

    /// The state word; tap (or hover on Mac) tells what it means.
    private func deliveryLabel(_ info: DeliveryInfo) -> some View {
        Button { explaining = true } label: {
            Text(info.label)
                .foregroundStyle(chatDeliveryColor(message.delivery))
                .lineLimit(1)
                .fixedSize()
                .quietHitArea()
        }
        .buttonStyle(.plain)
        .help(info.explanation)
        .popover(isPresented: $explaining, arrowEdge: .bottom) {
            ChatDeliveryExplanation(info: info, note: note, color: chatDeliveryColor(message.delivery))
        }
        .accessibilityLabel("전달 상태: \(info.label)\(note.map { ", \($0)" } ?? "")")
        .accessibilityHint("뜻 보기")
    }

    /// 0.3.1(A2): 비서 칸의 단계 단어. 글꼴·간격은 전달 단어와 같고(웹 .th-foot), 누르면 뜻과 (답했으면) '답 보기'.
    private func receiptLabel(_ receipt: SecretaryReceipt) -> some View {
        Button { explaining = true } label: {
            Text(receipt.label)
                .foregroundStyle(receipt.step == .delivered ? CE.ink2 : receipt.step == .read ? CE.ink3 : receipt.tone.color)
                .lineLimit(1)
                .fixedSize()
                .quietHitArea()
        }
        .buttonStyle(.plain)
        .help(receipt.explanation)
        .popover(isPresented: $explaining, arrowEdge: .bottom) {
            SecretaryReceiptExplanation(receipt: receipt) { id in
                explaining = false
                router.chatMessageID = id
            }
        }
        .accessibilityLabel("전달 상태: \(receipt.label)")
        .accessibilityHint("뜻 보기")
    }

    private var resendButton: some View {
        let locked = !store.uiCanWrite
        // Another send is in flight (the store de-duplicates per project): wait for it instead of failing.
        let busy = store.isSending(projectID: message.projectId, targetMemberID: message.targetMemberId) && !resending
        return Button { Task { await resend() } } label: {
            // Web .th-retry: 13 / 600 in ink-1, 0 4 padding, underlined.
            HStack(spacing: 4) {
                if resending { ProgressView().controlSize(.mini) }
                Text(resending ? "보내는 중" : "다시 보내기").underline(!resending)
            }
            .font(ChatFont.footerAction)
            .foregroundStyle(locked || busy ? CE.ink3 : CE.ink)
            .padding(.horizontal, 4)
            .frame(minHeight: isMac ? 24 : nil)
            .quietHitArea()
        }
        .buttonStyle(.plain)
        .disabled(locked || busy || resending)
        .fixedSize()
        .help(lockReason ?? String(localized: "같은 글·대상·첨부로 다시 보냅니다."))
    }

    /// A held delivery waits on something only the CEO can clear; point at the place to clear it.
    @ViewBuilder private func heldAction(_ member: Member) -> some View {
        if MemberStatusInfo(member).tone == .approval {
            ChatFooterLink(title: String(localized: "터미널 열기")) { router.openTerminal(member.id) }
                .help("승인 창을 터미널에서 처리하면 보류된 글이 다시 전달됩니다.")
        } else {
            ChatFooterLink(title: member.kind == "worker" ? String(localized: "팀원 보기") : String(localized: "\(store.rankTitle(member)) 보기")) { router.openMember(member.id) }
        }
    }

    private func resend() async {
        resending = true
        resendError = nil
        let ok = await store.resend(message)
        resending = false
        if !ok { resendError = String(localized: "다시 보내지 못했습니다") + (store.errorMessage.map { ": \(friendlyError($0))" } ?? ".") }
    }
}

/// Server notices ("{name} 오류: …", "{name}에게 전달하지 못했습니다: …") as a quiet centred pill.
struct ChatSystemRow: View {
    let message: Message
    var body: some View {
        let title = message.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let detail = message.body.trimmingCharacters(in: .whitespacesAndNewlines)
        // Server notices often end in a raw provider message ("… 오류: Claude Code can't use …"): say it plainly.
        let text = [title, detail == title ? "" : detail].filter { !$0.isEmpty }.map(Self.plain).joined(separator: " · ")
        // Web .th-system: 13 / 1.5, padding 6 14, radius 12, at most 620 wide; the time is 12 in ink-3.
        Text(line(text))
            .font(CEFont.secondary)
            .ceLineHeight(13, 1.5)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 14).padding(.vertical, 6)
            .background(ChatPalette.systemFill, in: RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous))
            .help(parseISODate(message.at).map(koDateTime) ?? "")
            .frame(maxWidth: 620)
            .frame(maxWidth: .infinity)
            .textSelection(.enabled)
    }

    /// "{이름} 오류: <raw>" keeps the name and maps the raw part; other notices pass through.
    static func plain(_ text: String) -> String {
        // 0.2.6 Y: 영어 화면의 서버 글은 "{이름} error: …"(server.text.chat.member_error). 한국어 화면의 판정은 예전 그대로다.
        let english = AppLanguage.current == .en ? text.range(of: " error: ") : nil
        guard let range = text.range(of: "오류: ") ?? english ?? text.range(of: "): ") else { return friendlyError(text) }
        return String(text[..<range.upperBound]) + friendlyError(String(text[range.upperBound...]))
    }

    private func line(_ text: String) -> AttributedString {
        var main = AttributedString(text)
        main.swiftUI.foregroundColor = CE.ink2
        var time = AttributedString("  " + clockTime(message.at))
        time.swiftUI.foregroundColor = CE.ink3
        time.swiftUI.font = CEFont.caption.monospacedDigit()
        return main + time
    }
}

/// A team report: glass card with kind badge, who, time, title, markdown body, attachments and jump chips.
struct ChatReportRow: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let message: Message

    /// One-line automatic reports repeat the title as the body; draw it once.
    private var showsBody: Bool {
        func strip(_ value: String) -> String {
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            return (trimmed.hasPrefix("(자동) ") ? String(trimmed.dropFirst(5)) : trimmed).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let body = strip(message.body)
        return !body.isEmpty && body != strip(message.title)
    }

    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    if !message.kind.isEmpty { Tag(messageKindLabel(message.kind), tone: messageKindTone(message.kind)) }
                    // 0.3.1(A13): 비서 모드 팀 소식 칸의 PM 글은 'PM'.
                    Text(store.senderName(message)).font(ChatFont.who).foregroundStyle(CE.ink).lineLimit(1)
                    Spacer(minLength: 6)
                    Text(clockTime(message.at)).font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit()
                        .help(parseISODate(message.at).map(koDateTime) ?? "")
                    cardActions
                }
                if !message.title.isEmpty {
                    // Web .th-card__title: 15.5 / 650, line height 1.4, −.012em.
                    Text(message.title)
                        .font(ChatFont.cardTitle).tracking(-0.19).foregroundStyle(CE.ink)
                        .ceLineHeight(15.5, 1.4)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                }
                if showsBody {
                    // 0.2.13: 보고 속 상대 경로 링크는 이 보고를 쓴 팀장의 폴더에서 먼저 찾는다(worktree 에서 일한 팀장).
                    MarkdownText(text: message.body).foregroundStyle(CE.ink)
                        .environment(\.localFileAuthor, message.memberId)
                }
                if !message.attachments.isEmpty {
                    ChatAttachments(items: message.attachments)
                }
                jumps
            }
            .padding(.top, CESpace.scaled(13)).padding(.horizontal, CESpace.scaled(16)).padding(.bottom, CESpace.scaled(14))
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.ceInsideGlass, true)
            .modifier(ChatCardSurface())
            .chatMessageMenu(message)
            .frame(maxWidth: 720, alignment: .leading)
            Spacer(minLength: 0)
        }
    }

    /// The member who wrote this report, when the composer can address them (not on the roster any more: none).
    private var author: Member? {
        message.memberId.flatMap { id in store.members.first { $0.id == id } }
    }

    /// "답하기" points the composer at the author and focuses it, so a report can be answered without hunting for the
    /// recipient. iPhone also gets copy here (a long press is text selection, not a menu).
    @ViewBuilder private var cardActions: some View {
        let replyTarget: String?? = {
            guard let author else { return Optional<String?>.none }
            // A worker's own thread; the lead's reports are answered in the project conversation. 0.3.0 비서 모드: the 비서's
            // in the 비서 thread, the PM's on 팀 소식 (its folded composer opens).
            return Optional<String?>.some(store.chatTarget(forMember: author))
        }()
        let canReply = !store.isArchive && replyTarget != nil && router.chatTarget != replyTarget!
        if canReply, let author, let replyTarget {
            // Tap answers the author; a long press (or right click) offers copy.
            Menu { cardMenu(reply: (author, replyTarget)) } label: { cardActionIcon("arrowshape.turn.up.left") } primaryAction: {
                router.chatTarget = replyTarget
                router.focusComposer &+= 1
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .help("\(store.displayName(author))에게 답하기 · 길게 누르면 복사")
            .accessibilityLabel("\(store.displayName(author))에게 답하기")
        } else if !isMac {
            Menu { cardMenu(reply: nil) } label: { cardActionIcon("ellipsis") }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel("복사")
        }
    }

    private func cardActionIcon(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink2)
            .frame(width: isMac ? 22 : 32, height: isMac ? 22 : 32)
            .contentShape(Rectangle())
    }

    @ViewBuilder private func cardMenu(reply: (Member, String?)?) -> some View {
        if let reply {
            Button { router.chatTarget = reply.1; router.focusComposer &+= 1 } label: {
                Label("\(store.displayName(reply.0))에게 답하기", systemImage: "arrowshape.turn.up.left")
            }
        }
        if !message.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Button { chatCopy(message.body) } label: { Label("본문 복사", systemImage: "doc.on.doc") }
        }
        if !message.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Button { chatCopy(message.title) } label: { Label("제목 복사", systemImage: "textformat") }
        }
    }

    /// Web .th-jumps: chips wrap onto new lines with an 8pt gap, directly in the card's 8pt rhythm.
    @ViewBuilder private var jumps: some View {
        // 0.3.1(A8): 팀 소식의 요청 기록 글이면 '요청판에서 보기'(그 요청을 펼친다). 비서 모드·보관함 아님에서만.
        let request = store.projectSecretary != nil && !store.isArchive ? Self.requestRecordID(message) : nil
        if message.decisionId != nil || !chatReportCorrections(message).isEmpty || request != nil {
            TeamWrapLayout(spacing: 8, lineSpacing: 8) {
                decisionJump
                ForEach(chatReportCorrections(message), id: \.title) { correction in
                    ChatJumpChip(title: correction.title) { router.chatMessageID = correction.messageID }
                }
                if let request {
                    ChatJumpChip(title: String(localized: "요청판에서 보기")) { router.openRequestBoard(focus: request) }
                        .layoutProbe("request.recordChip")
                }
            }
        }
        if !chatReportFileIDs(message).isEmpty {
            FileChips(fileIDs: chatReportFileIDs(message))
        }
    }

    /// 0.3.1(A8): 서버가 남긴 요청 기록 글(chat.request_record·chat.request_cancel_record)의 요청 id(값 id).
    static func requestRecordID(_ message: Message) -> String? {
        guard ["chat.request_record", "chat.request_cancel_record"].contains(message.textCode ?? ""),
              case .text(let id)? = message.textParams?["id"], !id.isEmpty else { return nil }
        return id
    }

    /// Web wording: 결재함에서 답하기 (open, highlighted) · 답함: {선택지 | 메모} · 답한 결재 보기 · 닫힌 결재 보기 ·
    /// 결재함에서 보기 (not loaded here). Whether the answer reached the asker is the tooltip.
    @ViewBuilder private var decisionJump: some View {
        if let id = message.decisionId {
            let decision = store.decisions.first { $0.id == id }
            let link = chatDecisionLink(decision)
            ChatJumpChip(title: store.isArchive ? String(localized: "결재 기록 보기") : link.title, prominent: !store.isArchive && link.open) { router.openDecision(id) }
                .help(decision.map { DecisionStateInfo($0).label } ?? String(localized: "결재함에서 찾아 엽니다"))
        }
    }

}

/// A new day reads as a break: the thread puts 20 above it (10 for the first one) and it keeps 2 under itself, so
/// the next row sits 12 below. 12 semibold: bold 11.5 Hangul looks blotchy.
struct ChatDaySeparator: View {
    let label: String
    /// 0.3.4: iPhone 비서 칸은 줄 없이 가운데 글자만(피클·메시지 앱처럼).
    var plain = false
    var body: some View {
        if plain {
            Text(label).font(CEFont.tech(.caption2)).foregroundStyle(CE.ink3)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 2)
                .accessibilityAddTraits(.isHeader)
        } else { ruled }
    }
    private var ruled: some View {
        HStack(spacing: 10) {
            Rectangle().fill(CE.line).frame(height: 1)
            Text(label).font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.ink3).fixedSize()
            Rectangle().fill(CE.line).frame(height: 1)
        }
        .padding(.bottom, 2)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isHeader)
    }
}

// MARK: - Reply lines (Z 0.2.6)

/// Under the last message: who is on my latest words, one line per recipient (the server's `Message.reply`).
/// While the recipient's turn carries my message, a received-side bubble with three moving dots ("결제 총괄이 답을 쓰는 중…",
/// after a minute "… 읽고 일하는 중 · 3분째"). While it waits (earlier work, waking, checking) or is stopped (approval, usage
/// limit, error), the same bubble holds one status dot and the line says why, in the tone that says who can clear it.
/// The minute count refreshes every 30 seconds; nothing here polls the server.
private struct ChatReplyIndicators: View {
    let messages: [Message]
    let names: [String: String]
    /// 0.3.1(A2): 비서 칸(대표 대화)의 답 줄인가. 비서가 하는 일(doing)·경과 초·[멈추기]를 그린다(SecretaryReply).
    var secretaryThread = false
    /// 30초 주기의 시작점. 몸체를 다시 계산할 때마다 새로 만들지 않게 한 번만 정한다(예전 `from: .now` 는 스크롤 프레임마다 새로 생겼다).
    static let epoch = Date()
    var body: some View {
        // 비서 칸은 '· 12초'를 세므로 1초마다, 다른 칸은 지금처럼 30초마다 다시 그린다(이 줄만 다시 그린다).
        TimelineView(.periodic(from: Self.epoch, by: secretaryThread ? 1 : 30)) { timeline in
            VStack(alignment: .leading, spacing: 8) {
                ForEach(ChatReplyBoard.statuses(messages, names: names, now: timeline.date, secretary: secretaryThread)) { status in
                    ChatReplyLine(status: status, secretaryThread: secretaryThread)
                        .modifier(ChatArrivalEffect(arriving: true, mine: false, done: {}))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private struct ChatReplyLine: View {
    @Environment(AppStore.self) private var store
    let status: ChatReplyStatus
    var secretaryThread = false
    /// 0.3.1(A2): 지금 보이는 문구의 갈래. 일반 문구(읽는 중·생각하는 중)로 바뀔 때는 1초 동안 앞 문구(`previous`)를 그대로 둔다.
    @State private var shownPhase: String?
    @State private var previous: ChatReplyStatus?
    @State private var stopping = false
    /// 보일 줄: 일반 문구로 바뀌는 1초 동안만 앞 값, 그 밖에는 늘 지금 값(경과 초가 바뀐다). 모드가 꺼진 칸은 늦추는 일이 없어 늘 지금 값이다.
    private var display: ChatReplyStatus {
        guard status.holdsPrevious, let previous, let shownPhase, shownPhase != status.phase else { return status }
        return previous
    }
    /// 메신저 모양에서 점 옆에 글까지 보일 줄: 오래 걸림, 막힘. 지금 하는 일은 머리의 아잉이 밑에 나온다(SecretaryStatusHeader).
    static func showsLabel(_ line: ChatReplyStatus) -> Bool {
        line.canStop || ![.neutral, .live].contains(line.tone)
    }

    var body: some View {
        if secretaryThread, ChatBubbleMetrics.messenger { messengerBody } else { deskBody }
    }

    /// 0.3.4 iPhone: 답이 올 자리에 답과 같은 모양의 말풍선으로 기다린다.
    private var messengerBody: some View {
        let line = display
        let calm = [.neutral, .live].contains(line.tone)
        return HStack(spacing: 8) {
            HStack(spacing: 9) {
                if calm { ChatTypingDots() } else { StatusDot(tone: line.tone, size: 8) }
                if Self.showsLabel(line) {
                    Text(line.label).font(CEFont.tech(.footnote)).foregroundStyle(CE.ink2).lineLimit(2)
                        .contentTransition(.numericText()).transition(.opacity)
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 37)
            .modifier(ChatReceivedSurface())
            if line.canStop { stopButton(line) }
            Spacer(minLength: 0)
        }
        .animation(.snappy(duration: 0.28), value: Self.showsLabel(line) ? line.phase : "")
        .modifier(ReplyLineBehavior(line: line, status: status, shownPhase: $shownPhase, previous: $previous))
    }

    private var deskBody: some View {
        let line = display
        return HStack(alignment: .center, spacing: 10) {
            // 0.3.4: 비서 칸은 이 프로젝트의 아잉이가 답을 쓰고 있다.
            if secretaryThread, let character = store.secretaryCharacter {
                SecretaryAvatar(character: character, mood: line.typing || line.tone == .neutral || line.tone == .live ? .calm : .worried,
                                size: 36, lively: line.typing).padding(.trailing, -4)
            }
            ChatReplyBubble(typing: line.typing, tone: line.tone)
            Text(line.label)
                .font(CEFont.meta)
                .foregroundStyle(line.tone == .neutral || line.tone == .live ? CE.ink2 : line.tone.color)
                .ceLineHeight(12.5, 1.4)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(line.accessibilityLabel)
            if line.canStop { stopButton(line) }
            Spacer(minLength: 0)
        }
        .padding(.leading, 2)
        .modifier(ReplyLineBehavior(line: line, status: status, shownPhase: $shownPhase, previous: $previous))
    }

    /// 두 모양이 같이 쓰는 읽어 주기와 '일반 문구는 1초 늦게' 규칙.
    private struct ReplyLineBehavior: ViewModifier {
        let line: ChatReplyStatus
        let status: ChatReplyStatus
        @Binding var shownPhase: String?
        @Binding var previous: ChatReplyStatus?
        func body(content: Content) -> some View {
        content
        .accessibilityElement(children: line.canStop ? .contain : .ignore)
        .accessibilityLabel(line.accessibilityLabel)
        .accessibilityAddTraits(.updatesFrequently)
        .onAppear { if shownPhase == nil { shownPhase = status.phase; previous = status } }
        .onChange(of: status) { _, now in
            // 늦추지 않는 문구(구체 상태·다른 칸)와 이미 보이는 갈래는 바로 따라간다.
            if !now.holdsPrevious || now.phase == shownPhase { shownPhase = now.phase; previous = now }
        }
        .task(id: status.phase) {
            // 일반 문구(읽는 중·생각하는 중)로 바뀔 때만 1초 뒤에. 그 사이 구체 상태가 오면 이 기다림은 버려지고 구체 문구가 바로 보인다.
            guard status.holdsPrevious, previous != nil, shownPhase != status.phase else { return }
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            shownPhase = status.phase; previous = status
        }
        }
    }

    /// 45초 넘게 움직임이 없는 비서 턴을 멈춘다(POST /api/members/:id/interrupt, 팀 화면의 '중단'과 같은 길).
    @ViewBuilder private func stopButton(_ line: ChatReplyStatus) -> some View {
        if let member = store.members.first(where: { $0.id.utf8.elementsEqual(line.memberID.utf8) }), !store.isArchive {
            Button {
                Task {
                    stopping = true
                    _ = await store.memberAction(member, action: "interrupt")
                    stopping = false
                }
            } label: {
                HStack(spacing: 4) {
                    if stopping { ProgressView().controlSize(.mini) }
                    Text(stopping ? String(localized: "멈추는 중") : String(localized: "멈추기"))
                }
            }
            .ceSecondaryButton()
            .controlSize(.small)
            .fixedSize()
            .disabled(stopping || !store.uiCanWrite)
            .help("비서가 하던 턴을 멈춥니다. 다시 보내면 이어서 읽습니다.")
        }
    }
}

/// A small received-side bubble (radius 15 15 15 5: the tail points at the speaker, mirroring my bubble's 18 18 5 18) on the
/// report card's plate. Reduce Transparency: the solid plate.
private struct ChatReplyBubble: View {
    let typing: Bool
    let tone: Tone
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    var body: some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 15, bottomLeadingRadius: 5, bottomTrailingRadius: 15, topTrailingRadius: 15, style: .continuous)
        Group {
            if typing { ChatTypingDots() } else { StatusDot(tone: tone, size: 7) }
        }
        .frame(width: 46, height: 30)
        .background(reduceTransparency ? CE.plateSolid : ChatPalette.cardFill, in: shape)
        .overlay { shape.strokeBorder(reduceTransparency ? CE.lineStrong : CE.isStandard ? CE.wash.opacity(0.08) : CE.line, lineWidth: CE.borderWidth) }
        .accessibilityHidden(true)
    }
}

/// Three dots that rise and brighten in turn. Reduce Motion (and a tab that is not on screen) keeps them still.
/// 0.3.1 검토(app-ui-3): 예전에는 onAppear 에서 상태를 켜고 `.repeatForever` 애니메이션을 달았다. 처음 보일 때 부모 배치가 움직이면
/// (답 줄이 꼬리에 붙고 맨 아래 따라가기가 여러 번 도는 때) 그 위치 이동까지 영원히 되풀이하는 애니메이션에 담겨, iPhone 에서 점 하나가
/// 말풍선 밖 약 48pt 아래에서 깜박였다. 이제 애니메이션 없이 시각에서 바로 셈해 그린다(부모 위치는 늘 지금 배치 그대로다).
struct ChatTypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ceMoves) private var moves
    /// 한 번 오르고 내리는 데 걸리는 시간(0.45초씩), 점 사이의 늦음.
    static let period: Double = 0.9
    static let stagger: Double = 0.15

    /// 그 시각의 점 하나의 들림(0 = 쉼, 1 = 가장 높고 밝음). easeInOut 으로 0.45초 오르고 0.45초 내린다.
    static func lift(at time: TimeInterval, index: Int) -> Double {
        guard time.isFinite else { return 0 }
        var phase = (time - Double(index) * stagger).truncatingRemainder(dividingBy: period)
        if phase < 0 { phase += period }
        let half = period / 2
        let x = phase < half ? phase / half : (period - phase) / half
        return x * x * (3 - 2 * x)
    }

    var body: some View {
        let moving = ChatReplyBoard.dotsMove(reduceMotion: reduceMotion, tabVisible: moves)
        TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !moving)) { context in
            let time = context.date.timeIntervalSinceReferenceDate
            HStack(spacing: 4) {
                ForEach(0..<3, id: \.self) { index in
                    let lift = moving ? Self.lift(at: time, index: index) : nil
                    Circle().fill(CE.ink2).frame(width: 6, height: 6)
                        .opacity(lift.map { 0.3 + 0.7 * $0 } ?? 0.75)
                        .offset(y: lift.map { -2 * $0 } ?? 0)
                }
            }
        }
    }
}

// MARK: - Thread

/// 0.2.9: 대화의 첫 쪽을 받기 전에 프로젝트 상태의 최근 글을 먼저 보일지.
/// - 최근 글이 하나도 없으면 보일 것이 없다('불러오는 중'으로 기다린다).
/// - 특정 글의 앞뒤를 보는 중, 보관한 대화, 마지막으로 본 상태, 최근 글만 주는 옛 서버는 저마다 정해진 글이 있다.
/// - 첫 쪽을 이미 받았거나, 서버 기록이 바뀌었거나, 끊긴 사이의 글을 이어 받는 중이면 그 기록이 화면의 주인이다.
enum ChatPreview {
    static func shows(recentCount: Int, showingContext: Bool, archive: Bool, lastSeen: Bool, pagingUnsupported: Bool,
                      historyInitialized: Bool, storeChanged: Bool, bridging: Bool) -> Bool {
        guard recentCount > 0, !showingContext, !archive, !lastSeen, !pagingUnsupported else { return false }
        return !historyInitialized && !storeChanged && !bridging
    }
}

/// 보일 글이 아직 없을 때의 '불러오는 중'. 빈 대화로 읽히지 않게 화면 위쪽 가운데에 크게 둔다(예전에는 맨 위의 작은 한 줄이었다).
private struct ChatLoadingNotice: View {
    var body: some View {
        VStack(spacing: 12) {
            ProgressView().controlSize(.regular)
            Text("대화를 불러오는 중…").font(CEFont.secondary).foregroundStyle(CE.ink2)
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 88).padding(.bottom, 24)
        .accessibilityElement(children: .combine)
    }
}

private struct ChatThread: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        // 0.3.0: 비서 모드를 켜고 끄면 같은 받는 이라도 범위(대표 대화·팀 소식 ↔ 프로젝트 대화)가 바뀐다. 그때 대화를 새로 열어 기록을 다시 켠다.
        // 모드가 꺼진 열쇠는 지금 그대로다.
        let mode = scope.mode == nil ? "" : "|secretary"
        let key = Data("\(drafts.namespace)|\(drafts.connectionGeneration)|\(scope.threadKey)|\(store.isArchive)\(mode)".utf8).base64EncodedString()
        ChatConversation(scopeID: key, targetMemberID: router.chatTarget, projectID: store.selectedProjectID,
                         namespace: drafts.namespace).id(key)
            // 0.3.1(A3): 비서 칸(새 서버)이면 대화 안 요청 카드가 쓸 요청판 목록을 읽는다(요약이 바뀔 때만).
            .modifier(RequestCardFeed(active: scope.mode != nil && scope.isProjectThread && store.serverSecretaryChat && !store.isArchive))
    }
}

/// The displayed interval is staged separately so the public scroll adapter captures the position at application time.
private struct ChatConversation: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let scopeID: String
    let targetMemberID: String?
    let projectID: String?
    let namespace: String
    @State private var anchor: ChatScrollAnchor
    @State private var historyOwnerID = UUID()
    @State private var focus = ChatMessageFocus()
    @State private var displayed: [Message] = []
    @State private var queued: [Message]?
    @State private var pinned = true
    @State private var started = false
    @State private var restoring: ChatHistoryAnchor?
    @State private var reading: ChatVisibleAnchor?
    @State private var viewportHeight: CGFloat = 0
    @State private var top: CGFloat?
    @State private var intentUsed = false
    @State private var wasInteracting = false
    @State private var dragging = false
    @State private var isVisible = false
    @State private var autoPaused = false
    @State private var lastLoad: ChatHistoryLoad = .initial
    @State private var followID: String?
    @State private var positionError = false
    @State private var scrollRevision = UUID()
    /// 0.2.9: 지금 화면의 글이 프로젝트 상태의 최근 글(미리 보기)에서 왔다. 이 대화의 첫 쪽이 오면 내린다.
    @State private var presentedPreview = false
    /// 0.3.1: 빈 화면 감시·읽던 자리 감시의 상태 상자(참조라 바꿔도 몸체를 다시 계산하지 않는다).
    @State private var blankWatch = ChatBlankWatch()
    /// 0.3.4: 방금 도착해 떠오를 글.
    @State private var arrivals = ChatArrivals()
    @State private var glideRoom = false
    @State private var settledPillSpace: CGFloat = 0
    @ScaledMetric(relativeTo: .subheadline) private var pillRow: CGFloat = 48
    @Environment(DraftStore.self) private var drafts
    @State private var glideRoomTask: Task<Void, Never>?
    /// 대화를 연 뒤 자리를 잡았는가. 여는 동안에는 움직임 없이 바로 맨 아래에 붙인다.
    @State private var settled = false
    /// 0.3.2: 목록을 새로 만들 때 올린다(rebuildList).
    @State private var listGeneration = 0
    /// Mac 은 방문한 탭을 투명하게 겹쳐 둔다(onDisappear·onAppear 가 오지 않는다). 다시 보일 때 따라잡는다.
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.scenePhase) private var scenePhase
    private static let bottomID = "chat-thread-bottom"
    #if DEBUG
    /// `--chat-probe`(시험은 환경 변수 IAMCEO_CHAT_PROBE): 위치 보고마다 보이는 글 행 수·맨 아래 표시·빈 화면 판정을 한 줄로 남긴다(바뀔 때만).
    private static let probing = LaunchOptions.arguments.contains("--chat-probe") || ProcessInfo.processInfo.environment["IAMCEO_CHAT_PROBE"] != nil
    #endif

    init(scopeID: String, targetMemberID: String?, projectID: String?, namespace: String) {
        self.scopeID = scopeID
        self.targetMemberID = targetMemberID; self.projectID = projectID; self.namespace = namespace
        _anchor = State(initialValue: ChatScrollAnchor(scope: scopeID))
    }

    private var scope: ChatScope { ChatScope(store: store, router: router) }
    /// Z(0.2.6): my messages the bottom reply lines speak for (one per recipient; none in the archive).
    private var replyMessageIDs: Set<String> {
        store.isArchive ? [] : Set(ChatReplyBoard.statuses(displayed, names: replyNames).map(\.messageID))
    }
    /// The recipient as the reply line names it: the lead by its rank-bearing label ("결제 총괄"), a staff member by name
    /// (its rank when the name is empty).
    private var replyNames: [String: String] {
        // 0.3.1(A13): 비서 모드의 PM 은 'PM'('PM이 답을 쓰는 중…'). 모드가 꺼졌으면 chatReplyName 그대로다.
        Dictionary(store.members.map { ($0.id, store.replyName($0)) }, uniquingKeysWith: { first, _ in first })
    }
    private var history: ChatHistory? {
        guard let history = store.history,
              history.key.projectID == projectID, history.key.namespace == namespace,
              ChatHistoryKey.scopeBytes(history.key.scope) == ChatHistoryKey.scopeBytes(
                ChatHistoryKey.normalizedScope(targetMemberID: targetMemberID, members: store.members, secretary: store.projectSecretary)) else { return nil }
        return history
    }
    private var notificationAnchor: String? {
        guard router.chatMessageID == store.notificationMessageID else { return nil }
        return router.chatMessageID
    }
    private var baseItems: [Message] {
        if notificationAnchor != nil { return store.historyMessages }
        // F1: 마지막으로 본 상태에는 그 상태에 든 최근 글만 있다.
        if store.lastSeen != nil || (!store.isArchive && store.pagingSupport == .unsupported) { return scope.messages }
        if previewing { return previewItems }
        return history?.items ?? []
    }
    /// 미리 보기의 글: 프로젝트 상태의 최근 글에, 첫 쪽을 받기 전 이 대화에 이미 놓인 글(방금 보낸 글 등)을 더한다.
    /// 더하지 않으면 미리 보기 동안 보낸 글이 첫 쪽이 올 때까지 보이지 않는다.
    private var previewItems: [Message] {
        let recent = scope.messages
        guard let history, let first = recent.first else { return recent }
        // 최근 글보다 앞선 글의 갱신(옛 글의 전달 상태 등)은 더하지 않는다. 앞뒤 없이 옛 글 하나만 끼어든다.
        let placed = (history.items + history.arrivals).filter { !ChatHistory.ordered($0, first) }
        guard !placed.isEmpty else { return recent }
        var rows = Dictionary(recent.map { (Data($0.id.utf8), $0) }, uniquingKeysWith: { _, new in new })
        for row in placed { rows[Data(row.id.utf8)] = row }
        return rows.values.sorted(by: ChatHistory.ordered)
    }
    /// 0.2.9: 이 대화의 첫 쪽을 아직 받지 못한 동안에는 프로젝트 상태에 든 최근 글을 먼저 보인다. 프로젝트를 열거나 앱을 다시 열 때
    /// 첫 쪽이 올 때까지 대화가 빈 화면이던 것을 없앤다(멀리서 붙은 폰은 그 시간이 몇 초다). 첫 쪽이 오면 그 기록으로 바꾼다.
    private var previewing: Bool {
        // 이 화면이 이미 대화 기록을 보이고 있으면 미리 보기로 돌아가지 않는다(다른 창이 다른 대화를 열어 이 대화의 기록이 잠시 비는 때에
        // 읽던 자리를 잃지 않게, 예전처럼 그대로 둔다).
        guard !started || presentedPreview else { return false }
        return ChatPreview.shows(recentCount: scope.messages.count, showingContext: showingContext, archive: store.isArchive,
                          lastSeen: store.lastSeen != nil, pagingUnsupported: store.pagingSupport == .unsupported,
                          historyInitialized: history?.initialized == true, storeChanged: history?.storeChanged == true,
                          bridging: history?.isBridging == true)
    }
    /// 0.3.4: 보내기를 누른 바로 그때 그리는 내 글(iPhone 비서 칸). 서버 글과 id 가 같아, 확인이 오면 제자리에서 바뀐다.
    private var echo: Message? {
        guard ChatBubbleMetrics.messenger, !showingContext, store.isSecretaryThread(targetMemberID) else { return nil }
        return store.sendingEcho(to: targetMemberID)
    }
    private var items: [Message] {
        guard let context = focus.context else {
            let base = baseItems
            guard let echo, !base.contains(where: { $0.id.utf8.elementsEqual(echo.id.utf8) }) else { return base }
            return base + [echo]
        }
        let updates = Dictionary(baseItems.map { (Data($0.id.utf8), $0) }, uniquingKeysWith: { _, new in new })
        return context.map { updates[Data($0.id.utf8)] ?? $0 }
    }
    private var showingContext: Bool { focus.context != nil || notificationAnchor != nil }
    private var loaded: Bool { store.lastSeen != nil || (!store.isArchive && store.pagingSupport == .unsupported)
        || history?.initialized == true || showingContext || previewing }
    private var canPage: Bool {
        store.connectionStatus == .connected && !showingContext && !focus.loading
            && history?.hasOlder == true && history?.loading == nil && history?.isBridging == false
            && history?.storeChanged == false && !anchor.isPreservingPosition
    }
    /// 0.3.1: 행을 그릴 때 함께 넘기는 값. 한 번 셈해 모든 행이 같이 쓴다.
    private var rowContext: ChatRowContext {
        let secretaryThread = scope.mode != nil && scope.isProjectThread
        // 0.3.1(A1): 비서 칸에서 받은 말풍선으로 그릴 글(비서가 쓴 글). 다른 칸은 비어 있어 지금 그대로다.
        var bubbles = Set<String>()
        if secretaryThread {
            let ids = store.secretaryMemberIDs, members = store.members
            bubbles = Set(displayed.filter { AppStore.isSecretaryMessage($0, secretaryIDs: ids, members: members) }.map(\.id))
        }
        // 0.3.1(A3): 대화 안 요청 카드. 새 서버(capabilities.secretaryChat)의 비서 칸만, 보관함은 빼고.
        var cards: [String: [OwnerRequest]] = [:]
        if secretaryThread && store.serverSecretaryChat && !store.isArchive {
            cards = RequestCardPlacement.anchors(store.requestBoard.all.map(store.shownRequest), shown: Set(displayed.map(\.id)))
        }
        // 0.3.1(A4): 결재 하나에 카드 하나. 같은 결재를 가리키는 비서 글 가운데 가장 최근 글만 다 열린 카드를 그린다.
        let decisionCards = Set(ChatSecretaryRow.decisionCardOwners(displayed, bubbles: bubbles).values)
        return ChatRowContext(replies: replyMessageIDs, unresolved: scope.unresolvedIDs,
                              showsTarget: ChatHistoryKey.showsTargets(in: scope.historyScope),
                              secretaryThread: secretaryThread, bubbles: bubbles, requestCards: cards, decisionCards: decisionCards,
                              messenger: secretaryThread && ChatBubbleMetrics.messenger, latestMine: displayed.last(where: \.mine)?.id)
    }

    /// 행 하나(날짜 구분 줄 또는 글). 강조 테두리, 위치 보고, scroll id,
    /// 행 위 간격(위치 보고 밖이라 되돌리기는 행 자체에 닿는다). 간격·줄 높이·글자는 0.3.0 과 같다.
    @ViewBuilder private func rowView(_ row: ChatThreadRow, context: ChatRowContext) -> some View {
        switch row {
        case .day(_, let label, let gap): ChatDaySeparator(label: label, plain: context.messenger).padding(.top, CESpace.scaled(gap))
        case .message(let message, let gap, let bubble, let groupEnd):
            let highlighted = anchor.highlightedMessageID?.utf8.elementsEqual(message.id.utf8) == true
            ChatMessageRow(message: message, isLatestProblem: context.unresolved.contains(message.id),
                           showsTarget: context.showsTarget,
                           hidesWaits: context.replies.contains(message.id),
                           secretaryThread: context.secretaryThread, bubble: bubble, groupEnd: groupEnd,
                           requestCards: context.requestCards[message.id] ?? [],
                           showsDecisionCard: message.decisionId.map { _ in context.decisionCards.contains(message.id) } ?? true,
                           highlighted: highlighted, joinsAbove: bubble && gap == ChatBubbleMetrics.groupGap,
                           latestMine: context.latestMine.map { $0.utf8.elementsEqual(message.id.utf8) } ?? true)
                .overlay {
                    // 비서 말풍선은 말풍선 모양에 강조를 그린다(행은 칸 전체 폭이고 묶음 끝 시각이 테두리 아래에 깔렸다, 검토 app-ui-10).
                    if highlighted && !(bubble && !message.mine && message.kind != "시스템") && !(context.messenger && message.mine) {
                        RoundedRectangle(cornerRadius: CERadius.card).strokeBorder(CE.accent, lineWidth: 2)
                            .allowsHitTesting(false)
                    }
                }
                // 0.3.4: 방금 도착한 글은 말하는 쪽에서 떠오른다. 위치 보고(chatScrollRow) 안쪽이라 배치는 처음부터 끝난 값이다.
                .modifier(ChatArrivalEffect(arriving: arrivals.contains(message.id), mine: message.mine) { arrivals.finish(message.id) })
                .chatScrollRow(id: row.id, coordinateSpace: scopeID)
                .id(row.id)
                // Roomier themes (말랑, 또렷) widen the gaps; never under the web's 10.
                .padding(.top, CESpace.scaled(gap))
        }
    }

    var body: some View {
        ScrollViewReader { proxy in
            // 빠른 답을 고르는 일은 가볍지 않다. 몸체 한 번에 한 번만 셈해 아래 네 곳이 같이 쓴다.
            let pillSpace = self.pillSpace
            ScrollView {
                // Gaps are per row (see `chatThreadRows`): 10 like the web .th-list, 16 where the speaker side changes,
                // 6 between my bubbles sent within two minutes. The padding sits outside each row's measured frame
                // and scroll id, so anchoring and restoring still land on the row itself.
                let context = rowContext
                let rows = chatThreadRows(displayed, bubbles: context.bubbles, clock: context.messenger)
                LazyVStack(alignment: .leading, spacing: 0) {
                    historyControls
                        .chatScrollRow(id: "history-top", coordinateSpace: scopeID)
                    if displayed.isEmpty && loaded {
                        if context.secretaryThread && !store.isArchive {
                            // 0.3.1(A7): 비서 칸의 첫 만남. 한 줄 설명과 제안 단추 셋(누르면 대표 글로 보낸다).
                            ChatSecretaryWelcome(targetMemberID: targetMemberID)
                                .padding(.top, 10)
                        } else {
                            ChatEmpty(title: String(localized: "아직 대화가 없습니다"), detail: emptyDetail)
                                .padding(.top, 10)
                        }
                    }
                    ForEach(rows) { row in rowView(row, context: context) }
                    // 0.3.2: 답 줄·아래 여백·맨 아래 표시도 글과 같은 LazyVStack 에 둔다. 밖에 두면 그 자리는 목록이 어림한 높이로 정해져, 어림이 어긋난
                    // 문서에서는 맨 아래로 굴려도 글이 없는 빈 자리였다(iPhone 첫 열기·탭 돌아오기, 12-22). 0.3.1 처럼 맨 아래 글들을 밖의 VStack 으로
                    // 나누면 앞쪽 글이 그 뒤에 겹친다(라이브 DB 사본 72~397pt). 안에 두면 늘 마지막 글 바로 아래다.
                    if !context.replies.isEmpty {
                        ChatReplyIndicators(messages: displayed, names: replyNames, secretaryThread: context.secretaryThread)
                            .chatScrollRow(id: ChatThreadLayout.replyLineRow, coordinateSpace: scopeID)
                            .id(ChatThreadLayout.replyLineID)
                            .padding(.top, 12)
                    }
                    // The web's 44pt bottom keeps the last line clear of the composer's fade; the marker after it is the true end
                    // of the content, so scrolling to it shows that bottom space too.
                    Color.clear.frame(height: 1).id(Self.bottomID)
                        .chatScrollRow(id: "history-bottom", coordinateSpace: scopeID)
                        .accessibilityHidden(true)
                        .padding(.top, context.messenger ? 10 + pillSpace : CEContentColumn.bottomSpace)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background { ChatScrollHostProbe(anchor: anchor, scope: scopeID).frame(width: 0, height: 0) }
                // The one content column (880 with 24 gutters, so cards and bubbles line up with the docked composer).
                // 새 글이 붙는 동안의 빈 자리는 LazyVStack 밖의 여백이다. 안에 조건부 행으로 두면 목록의 배치가 끝없이 돌아 앱이 굳는다(12-23 시험).
                .ceContentColumn(top: 14, bottom: context.messenger && needsGlideRoom(pillSpace: pillSpace) ? 72 : 0)
            }
            .modifier(ChatThreadBottomAnchor())
            .chatScrollAnchoring(anchor, scope: scopeID)
            .id(listGeneration)
            .background(GeometryReader { geometry in
                Color.clear.onAppear { viewportHeight = geometry.size.height }
                    .onChange(of: geometry.size) { old, size in
                        viewportHeight = size.height
                        // 0.3.1(F4): 대화 칸 크기가 바뀌었다(높이: 위쪽 메모 띠·입력칸·키보드, 너비: Mac 요청판 칸 여닫기·창 크기).
                        // 너비가 바뀌면 모든 행이 줄바꿈을 다시 해 LazyVStack 어림이 흔들린다(critic A12). 붙어 있으면 다시 맨 아래로.
                        if ChatThreadLayout.resized(from: old, to: size) { refit(proxy) }
                    }
            })
            .onPreferenceChange(ChatMessageFramesKey.self) { frames in
                MainActor.assumeIsolated { observe(frames, proxy: proxy) }
            }
            #if os(iOS)
            .scrollDismissesKeyboard(.interactively)
            #endif
            .overlay(alignment: .bottom) {
                ZStack {
                    if !displayed.isEmpty && (!pinned || showingContext) {
                        jumpButton(proxy).padding(.bottom, pillSpace).transition(reduceMotion || isMac ? .opacity : .scale(scale: 0.7, anchor: .bottom).combined(with: .opacity))
                    }
                }
                .animation(isMac ? nil : .snappy(duration: 0.26), value: pinned)
            }
            .overlay(alignment: .top) { focusNotice }
            .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { _ in
                if !dragging { dragging = true; wasInteracting = false }
            }.onEnded { _ in dragging = false; wasInteracting = false })
            .onAppear {
                isVisible = true
                // 0.3.1(F3): iPhone 은 탭을 바꾸면 onDisappear·onAppear 가 온다. 숨어 있는 동안 버려진 따라가기를 다시 한다.
                if started { catchUp(proxy) }
            }
            .onChange(of: tabVisible) { _, visible in if visible { catchUp(proxy) } }
            .onChange(of: router.latestChatRequest) { _, _ in if isVisible, started { jump(proxy) } }
            .onChange(of: scenePhase) { _, phase in if phase == .active { catchUp(proxy) } }
            .task(id: store.connectionStatus) {
                await store.activateHistory(ownerID: historyOwnerID, targetMemberID: targetMemberID)
            }
            #if os(iOS)
            .task(id: secretaryNoticeKey) { await clearSecretaryNotices() }
            #endif
            .task(id: router.chatMessageID.map { Data($0.utf8) }) { await openMessage() }
            .onChange(of: focus.revision) { _, _ in showFocusedMessage(proxy) }
            .onDisappear {
                isVisible = false
                scrollRevision = UUID()
                blankWatch.cancelAll()
                savePosition()
                anchor.cancelPreservation()
                anchor.clearHighlight(); focus.clear()
                store.deactivateHistory(ownerID: historyOwnerID)
            }
            .onChange(of: ChatThreadContent(items: items), initial: true) { _, content in
                present(content.items, proxy: proxy)
            }
            .task(id: started) {
                settled = false
                guard started, (try? await Task.sleep(for: .milliseconds(700))) != nil else { return }
                settled = true
            }
            .onChange(of: pillSpace, initial: true) { _, space in
                // 글을 쓰기 시작하거나 지워 빠른 답이 물러나고 돌아올 때도 목록이 부드럽게 따라간다.
                settledPillSpace = space
                guard started, loaded, pinned, isVisible, !anchor.isInteracting, !blankWatch.gliding else { return }
                if settled, !reduceMotion { blankWatch.beginGlide(); holdGlideRoom() }
                followBottomSoon(proxy, animation: reduceMotion || !settled ? nil : ChatThreadLayout.glide)
            }
            .onChange(of: echo?.id) { _, id in
                // 어디를 읽고 있었든 보낸 글이 보이는 맨 아래로 간다(보낸 글이 접수됐을 때와 같은 길).
                guard id != nil, started, loaded else { return }
                followID = id
                store.leaveNotificationAnchor()
                glide(to: items, when: isVisible)
                displayed = items; queued = nil
                jump(proxy)
            }
            .onChange(of: loaded) { _, value in
                if value { present(items, proxy: proxy) }
            }
            .onChange(of: previewing) { _, value in
                // 첫 쪽이 와 미리 보기가 끝났다. 글이 같아 목록이 바뀌지 않아도 표시는 내려야 한다.
                if !value { present(items, proxy: proxy) }
            }
            .onChange(of: anchor.isPreservingPosition) { _, preserving in
                if !preserving, let queued { self.queued = nil; present(queued, proxy: proxy) }
            }
            // 이 값은 스크롤하는 동안 매 프레임 바뀐다. 필요한 때(자리를 못 찾아 기다리는 중)에만 읽어, 스크롤이 몸체를 다시 계산시키지 않게 한다.
            .onChange(of: positionError ? anchor.visibleAnchor : nil) { _, visible in
                if positionError, visible != nil, anchor.hostFound, let queued {
                    positionError = false; self.queued = nil; present(queued, proxy: proxy)
                }
            }
            .onChange(of: anchor.isInteracting) { _, interacting in
                if !interacting { wasInteracting = false }
            }
            .onChange(of: history?.error) { _, error in
                if error != nil { autoPaused = true; chatAnnounce(String(localized: "대화를 불러오지 못했습니다. 다시 불러오기를 눌러 주세요.")) }
            }
            .onChange(of: history?.loading, initial: true) { _, request in
                if let request { lastLoad = request.kind }
            }
            .onReceive(NotificationCenter.default.publisher(for: ComposerAcceptedMessage.notification)) { note in
                guard let sent = note.object as? ComposerAcceptedMessage,
                      sent.namespace == store.writeNamespace, sent.projectID == store.selectedProjectID,
                      scope.showsSent(to: sent.targetMemberID) else { return }
                followID = sent.messageID
                store.leaveNotificationAnchor(); router.chatMessageID = nil
                focus.clear(); glide(to: baseItems, when: isVisible && started)
                displayed = baseItems
                jump(proxy)
            }
        }
    }

    /// Web .th-older: centred, gap 4, padding 4 0 12 (the 2 here + the first row's 10). Status lines are 13 like
    /// .th-older__error (errors in danger); paging is a ghost .gbtn--s, recovery actions a glass .gbtn--s.
    @ViewBuilder private var historyControls: some View {
        VStack(spacing: 4) {
            if store.isArchive { Tag(String(localized: "보관한 대화 · 읽기 전용"), tone: .dim) }
            if let notice = router.navigationNotice { Text(notice).foregroundStyle(CE.attention) }
            if showingContext {
                Text("해당 글의 앞뒤를 보고 있습니다").foregroundStyle(CE.ink2)
                Button("최신 대화로") { returnToLatest() }
                    .ceSecondaryButton()
            } else if let notice = store.connectionNotice {
                Text(notice).foregroundStyle(CE.ink2)
            } else if store.lastSeen != nil {
                // F1: 기기에 남긴 최근 글만 보인다. 연결되면 이전 글도 불러온다.
                Text("마지막으로 본 대화입니다. 연결되면 이전 글도 불러옵니다").foregroundStyle(CE.attention)
            } else if store.showsOffline {
                Text("연결이 끊겼습니다. 다시 연결하면 이전 글을 불러올 수 있습니다").foregroundStyle(CE.attention)
            } else if history?.storeChanged == true {
                Text("서버의 대화 기록이 변경되었습니다").foregroundStyle(CE.attention)
                Button("최신 대화부터 다시 보기") {
                    anchor.cancelPreservation(); started = false; displayed = []; queued = nil
                    Task { await store.restartHistoryFromLatest() }
                }.ceSecondaryButton()
            } else if history?.isBridging == true {
                Text(history?.error == nil ? "새 대화를 이어 받는 중입니다" : "새 대화를 이어 받지 못했습니다")
                    .foregroundStyle(history?.error == nil ? CE.ink2 : CE.danger)
                if history?.loading != nil { ProgressView().controlSize(.small) }
                else {
                    Button(history?.error == nil ? "동기화 계속" : "다시 동기화") { Task { await store.continueHistoryBridge() } }
                        .ceSecondaryButton()
                }
            } else if store.pagingSupport == .unsupported && !store.isArchive {
                Text("이 서버는 최근 대화만 보여줍니다").foregroundStyle(CE.ink3)
            } else if previewing {
                // 최근 글은 이미 보인다. 이 대화의 첫 쪽(이전 글 포함)을 받는 중이다.
                if history?.error != nil {
                    Text("대화를 불러오지 못했습니다").foregroundStyle(CE.danger)
                    Button("다시 불러오기") { Task { await store.refreshHistory() } }.ceSecondaryButton()
                } else { ProgressView("이전 글을 불러오는 중…").controlSize(.small) }
            } else if !loaded {
                if history?.error != nil {
                    Text("대화를 불러오지 못했습니다").foregroundStyle(CE.danger)
                    Button("다시 불러오기") { Task { await store.refreshHistory() } }.ceSecondaryButton()
                } else { ChatLoadingNotice() }
            } else if history?.loading?.kind == .older {
                ProgressView("이전 글을 불러오는 중…").controlSize(.small)
            } else if history?.error != nil {
                Text(lastLoad == .older ? "이전 글을 불러오지 못했습니다" : "새 대화를 불러오지 못했습니다").foregroundStyle(CE.danger)
                if lastLoad == .older {
                    Button("다시 불러오기") { loadOlder() }.ceGhostButton().disabled(!canPage)
                } else {
                    Button("다시 동기화") { Task { await store.refreshHistory() } }.ceSecondaryButton()
                        .disabled(history?.loading != nil)
                }
            } else if history?.hasOlder == true {
                Button("이전 글 불러오기") { loadOlder() }.ceGhostButton().disabled(!canPage)
                    .accessibilityHint("이전 글 100개를 불러옵니다")
            } else if !displayed.isEmpty {
                Text("대화의 처음입니다").foregroundStyle(CE.ink3)
            }
            if positionError {
                Text("읽던 위치를 확인하지 못했습니다. 이전 글은 잠시 뒤 다시 불러오세요.").foregroundStyle(CE.attention)
            }
        }
        .font(CEFont.secondary)
        .lineSpacing(CELeading.secondary)
        .multilineTextAlignment(.center)
        .controlSize(.small)
        .frame(maxWidth: .infinity)
        .padding(.top, 4).padding(.bottom, 2)
        .accessibilityElement(children: .contain)
    }

    @ViewBuilder private var focusNotice: some View {
        if focus.loading {
            ProgressView("해당 글을 찾는 중…").controlSize(.small)
                .padding(12).background(CE.plateSolid)
        } else if let error = focus.error {
            VStack(spacing: 4) {
                InlineNotice(tone: .attention, title: error, actionTitle: String(localized: "다시 불러오기"),
                             action: { Task { await openMessage() } })
                Button("최신 대화로") { returnToLatest() }.ceGhostButton()
            }
            .padding(12).background(CE.plateSolid)
        }
    }

    private var emptyDetail: String {
        if store.isArchive { return String(localized: "보관된 기록은 여기서 읽을 수 있습니다.") }
        if scope.isTeamThread { return String(localized: "PM과 팀장이 남긴 소식이 여기에 모입니다.") }
        if let member = scope.recipient { return String(localized: "\(member.name)에게 보낸 지시와 보고가 여기에 이어집니다.") }
        return String(localized: "아래 입력칸에 지시를 적으면 여기에 이어집니다.")
    }

    private func loadOlder() {
        guard canPage else { return }
        guard anchor.hostFound, anchor.visibleAnchor != nil else { positionError = true; return }
        positionError = false; autoPaused = false; intentUsed = true
        chatAnnounce(String(localized: "이전 글을 불러오는 중입니다"))
        Task { await store.loadOlderMessages() }
    }

    private func openMessage() async {
        scrollRevision = UUID()
        guard let id = router.chatMessageID, let projectID else {
            focus.clear(); anchor.clearHighlight()
            presentReset()
            return
        }
        anchor.cancelPreservation(); anchor.clearHighlight()
        queued = nil; restoring = nil; reading = nil; followID = nil; positionError = false; pinned = false
        let key = ChatHistoryKey(namespace: namespace, connectionGeneration: history?.key.connectionGeneration ?? UUID(),
                                 projectID: projectID,
                                 scope: ChatHistoryKey.normalizedScope(targetMemberID: targetMemberID, members: store.members,
                                                                       secretary: store.projectSecretary),
                                 archived: store.isArchive)
        let api = store.api
        let navigationRevision = router.navigationRevision, projectRevision = router.projectResetRevision
        let destination = await focus.open(id, key: key, available: baseItems, members: store.members, secretary: store.projectSecretary) {
            guard let api else { throw APIError(status: 404, message: String(localized: "대화를 찾을 수 없습니다.")) }
            return try await api.chatMessagesAround(projectID: projectID, messageID: id, archived: key.archived)
        }
        guard let destination, !Task.isCancelled, isVisible, store.stillCurrent(api),
              store.selectedProjectID?.utf8.elementsEqual(projectID.utf8) == true, store.isArchive == key.archived,
              router.navigationRevision == navigationRevision, router.projectResetRevision == projectRevision,
              router.chatMessageID?.utf8.elementsEqual(id.utf8) == true,
              router.chatTarget.map({ Data($0.utf8) }) == targetMemberID.map({ Data($0.utf8) }) else { return }
        switch destination {
        case .member(let memberID): router.openChat(memberID)
        case .project, .owner: router.openChat(nil)
        case .team:
            guard let pm = store.secretaryPMID else { return }
            router.openChat(pm)
        case .unknown: return
        }
        router.chatMessageID = id
    }

    private func presentReset() {
        anchor.cancelPreservation(); queued = nil; restoring = nil; reading = nil; started = false
    }

    private func showFocusedMessage(_ proxy: ScrollViewProxy) {
        guard isVisible else { return }
        guard let id = focus.messageID else { present(items, proxy: proxy); return }
        guard router.chatMessageID?.utf8.elementsEqual(id.utf8) == true else { return }
        anchor.cancelPreservation(); queued = nil; reading = nil; positionError = false
        displayed = items; started = true; pinned = false
        let rowID = chatMessageRowID(id), revision = focus.revision
        beginRestoring(ChatHistoryAnchor(messageID: rowID, offset: 0), proxy: proxy)
        Task { @MainActor in
            await Task.yield()
            guard isVisible, focus.revision == revision, focus.messageID?.utf8.elementsEqual(id.utf8) == true else { return }
            roll(proxy, to: rowID, .top)
        }
    }

    private func present(_ incoming: [Message], proxy: ScrollViewProxy) {
        guard loaded else { return }
        guard !focus.loading else { return }
        // 0.2.9: 최근 글을 먼저 보이다가 이 대화의 첫 쪽이 왔다.
        let handoff = presentedPreview && !previewing
        if !previewing { presentedPreview = false }
        // An explicit destination owns the first layout even when the normal history arrives first.
        if !started, router.chatMessageID != nil, focus.messageID == nil, focus.error == nil {
            displayed = incoming
            return
        }
        if !started {
            // started 를 켜기 전에 읽는다: 이미 기록을 보이는 화면은 미리 보기로 돌아가지 않으므로(previewing), 켠 뒤에 읽으면 늘 거짓이다.
            presentedPreview = previewing
            started = true; displayed = incoming
            if let id = notificationAnchor {
                pinned = false; beginRestoring(ChatHistoryAnchor(messageID: chatMessageRowID(id), offset: 0), proxy: proxy)
            } else if let saved = history?.anchor, history?.pinnedToBottom == false, contains(row: saved.messageID) {
                pinned = false; beginRestoring(saved, proxy: proxy)
            } else {
                // 0.3.1(F6): 저장된 읽던 행이 지금 대화에 없으면(첫 쪽 200개 밖으로 밀려남) 그 행을 기다리지 않고 맨 아래에서 연다.
                // 예전에는 되돌리기가 끝나지 않아 붙어 있음·읽던 자리·저장이 영영 멈췄다.
                pinned = true
            }
            let revision = scrollRevision
            Task { @MainActor in
                await Task.yield()
                guard isVisible, scrollRevision == revision else { return }
                if let restoring { roll(proxy, to: restoring.messageID, .top) }
                else { followBottom(proxy); recheckBlankSoon(proxy) }
            }
            return
        }
        guard ChatThreadContent(items: displayed) != ChatThreadContent(items: incoming) else { return }
        // 맨 아래에 머문 채 첫 쪽을 받으면 자리 보존 없이 그대로 바꾼다. 미리 보기의 첫 배치가 아직 자리를 잡는 중일 수 있어,
        // 앞쪽에 글이 늘어도 '읽던 자리'를 따지지 않는다(읽던 자리는 맨 아래다).
        // 손으로 넘기는 중이면 목록을 새로 만들지 않고 아래 '읽던 자리 지키기' 길로 바꾼다.
        if handoff, pinned, !anchor.isPreservingPosition, !anchor.isInteracting {
            displayed = incoming; queued = nil
            // 0.3.2: 앞쪽에 글이 한꺼번에 늘어 목록이 빈 채 굳는 일이 있었다. 맨 아래에 있으니 새 목록으로 바꿔 그린다.
            rebuildList(proxy)
            return
        }
        queued = incoming
        guard !anchor.isPreservingPosition else { return }
        let hasPrepend = displayed.first.flatMap { first in incoming.first.map { ChatHistory.ordered($0, first) } } ?? false
        if hasPrepend || (!pinned && !displayed.isEmpty) {
            if anchor.prepend(scope: scopeID, mutation: {
                if let queued {
                    let count = max(0, queued.count - displayed.count)
                    displayed = queued; self.queued = nil
                    if hasPrepend && count > 0 { chatAnnounce(String(localized: "이전 글 \(count)개를 불러왔습니다")) }
                }
            }) { return }
            // Keep the old viewport rather than applying a page without a proven host/anchor.
            positionError = true
            return
        }
        let following = pinned || followID.map({ id in incoming.contains { $0.id == id } }) == true
        glide(to: incoming, when: following && !handoff)
        displayed = incoming; queued = nil
        if pinned || followID.map({ id in incoming.contains { $0.id == id } }) == true {
            followID = nil
            followBottomSoon(proxy, animation: blankWatch.gliding ? ChatThreadLayout.glide : nil)
        }
    }

    /// 0.3.4: 맨 아래에 있을 때 새 글이 붙으면 앞 글들이 부드럽게 밀려 올라간다. 그동안(`gliding`)은 위치 보고마다 바로 맞추는 길을 쉬게 하고,
    /// 끝나면 한 번 움직임 없이 정확히 맞춘다. 화면이 안 보이거나 동작 줄이기면 예전처럼 바로 맞춘다.
    /// 새 글이 붙는 순간의 여유. 빠른 답 줄이 물러나며 아래 여백이 먼저 줄면, 맨 아래에 붙어 있던 목록이 그만큼 밀려 내려갔다가 다시 올라왔다.
    /// 맨 아래 표시 뒤에 빈 자리를 잠깐 두면 밀리지 않는다. 따라가기는 표시까지만 굴리므로 이 자리는 보이지 않는다.
    private func needsGlideRoom(pillSpace: CGFloat) -> Bool {
        glideRoom || (started && (echo != nil || settled && (pillSpace != settledPillSpace || items.last?.id != displayed.last?.id)))
    }
    /// 입력칸 위에 떠 있는 빠른 답 줄의 자리(없으면 0).
    private var pillSpace: CGFloat {
        ChatBubbleMetrics.messenger && ChatQuickReplies.offer(store: store, router: router, drafts: drafts) != nil ? pillRow : 0
    }
    private func holdGlideRoom() {
        glideRoom = true; glideRoomTask?.cancel()
        glideRoomTask = Task { @MainActor in
            try? await Task.sleep(for: ChatThreadLayout.glideTime + .milliseconds(150))
            if !Task.isCancelled { glideRoom = false }
        }
    }

    private func glide(to incoming: [Message], when following: Bool) {
        let added = following && isVisible && tabVisible && scenePhase == .active ? ChatArrivals.appended(old: displayed, new: incoming) : []
        guard !added.isEmpty else { return }
        arrivals.mark(added)
        guard !reduceMotion, !anchor.isInteracting else { return }
        blankWatch.beginGlide()
        if !isMac { holdGlideRoom() }
    }

    private func observe(_ frames: [String: CGRect], proxy: ScrollViewProxy) {
        blankWatch.frames = frames
        guard started, viewportHeight > 0 else { return }
        #if DEBUG
        if Self.probing { probe(frames) }
        #endif
        if anchor.isInteracting && !wasInteracting { intentUsed = false }
        wasInteracting = anchor.isInteracting
        // 되돌리는 사이 사람이 넘기기 시작했으면 그 사람이 고른 자리가 맞다. 손을 뗀 뒤 튕겨 돌아가지 않게 되돌리기를 그친다.
        if let target = restoring, anchor.isInteracting { finishRestoring(target) }
        if let restoring {
            // 0.3.2: 한 번 맞추면 그 위의 어림한 높이가 실제로 바뀌며 행이 다시 밀려난다. 다음 위치 보고에서 제자리인 것을 볼 때까지 맞춘다.
            guard let frame = frames[restoring.messageID] else {
                if blankWatch.restoreMoves > 0, blankWatch.restoreMoves < ChatThreadLayout.restoreMoveLimit, !anchor.isInteracting {
                    blankWatch.restoreMoves += 1
                    roll(proxy, to: restoring.messageID, .top)
                }
                return
            }
            if !anchor.isInteracting {
                let delta = frame.minY - CGFloat(restoring.offset)
                let moved = abs(delta) > 0.5 ? anchor.adjustOffset(by: delta) : 0
                blankWatch.restoreMoves += 1
                if abs(moved) > 0.5, blankWatch.restoreMoves < ChatThreadLayout.restoreMoveLimit { return }
                finishRestoring(restoring)
            }
            return
        }
        if let nextTop = frames["history-top"]?.minY {
            if let top, nextTop > top + 1, anchor.isInteracting, !intentUsed, !autoPaused,
               nextTop >= -480, canPage { loadOlder() }
            top = nextTop
        }
        if !anchor.isInteracting, !anchor.isPreservingPosition, !pinned,
           let reading, let frame = frames[reading.messageID], abs(frame.minY - reading.top) > 0.5, blankWatch.holds.allows() {
            if abs(anchor.adjustOffset(by: frame.minY - reading.top)) > 0.01 { return }
        }
        // 한 번의 보고에서 맨 아래로 맞출 까닭이 여럿이어도 끝에서 한 번만 굴린다.
        var follow = false
        if !anchor.isPreservingPosition {
            if let bottom = frames["history-bottom"] {
                let nearBottom = bottom.maxY <= viewportHeight + 80
                // During content growth retain the prior pin; real user scrolling may unpin it.
                if anchor.isInteracting || nearBottom { pinned = nearBottom }
                if pinned && !nearBottom && !anchor.isInteracting && !blankWatch.gliding { follow = true }
            } else if anchor.isInteracting { pinned = false }
            // 0.3.2: 맨 아래 표시도 LazyVStack 안이라 화면에서 멀면 위치가 없다. 붙어 있었으면(내용이 크게 늘었다) 따라간다.
            else if pinned && !blankWatch.gliding { follow = true }
            reading = ChatScrollAnchor.firstVisible(frames: frames, viewportHeight: viewportHeight)
            if let reading { blankWatch.lastReading = reading }
            savePositionCalmly()
        }
        // 0.3.1(F7): 답 줄이 한 줄 → 두 줄('… · 12분째')로 바뀌면 붙어 있을 때 다시 맞춘다(80pt 여유 안이라 위 길은 타지 않는다).
        let line = frames[ChatThreadLayout.replyLineRow]?.height
        if let line, let old = blankWatch.replyLineHeight, abs(old - line) > 0.5,
           pinned, !blankWatch.gliding, !anchor.isInteracting, !anchor.isPreservingPosition { follow = true }
        blankWatch.replyLineHeight = line
        // 0.3.1(검토 app-state-3): 같은 마지막 글 행의 높이가 바뀌어도(말풍선 아래 요청 카드가 목록을 읽은 뒤 붙음·결재 카드가 커짐·확인
        // 막대) 붙어 있으면 다시 맞춘다. 카드 한 장(약 75pt)은 80pt '붙어 있음' 여유 안이라 위 길이 따라가지 않아 카드 아래쪽이 입력칸
        // 밑에 남았다. 새 글이 와 마지막 행이 바뀐 것은 목록을 바꾼 자리(followBottomSoon)가 맡는다.
        if let last = displayed.last {
            let id = chatMessageRowID(last.id)
            let height = frames[id]?.height
            if let height, let old = blankWatch.lastRow, old.id == id, abs(old.height - height) > 0.5,
               pinned, !blankWatch.gliding, !anchor.isInteracting, !anchor.isPreservingPosition { follow = true }
            blankWatch.lastRow = height.map { (id, $0) }
        } else {
            blankWatch.lastRow = nil
        }
        if follow {
            // 되풀이가 길어지면 바로 굴리지 않고, 보고가 그친 다음 한 번만 맞춘다(ChatFollow).
            switch blankWatch.follows.next() {
            case .now: followBottom(proxy)
            case .settle: recheckBlankSoon(proxy, settling: true)
            case .rest: break
            }
        }
        watchBlank(frames, proxy: proxy)
    }

    // MARK: 0.3.1 맨 아래 따라가기·빈 화면 감시 (plan-chat-blank F2~F6)

    private func contains(row id: String) -> Bool {
        displayed.contains { chatMessageRowID($0.id).utf8.elementsEqual(id.utf8) }
    }

    /// 맨 아래 따라가기의 첫 목표: 답 줄이 있으면 답 줄, 없으면 마지막 글 행.
    private var lastRowTarget: String? {
        guard let last = displayed.last else { return nil }
        return replyMessageIDs.isEmpty ? chatMessageRowID(last.id) : ChatThreadLayout.replyLineID
    }

    /// F2: 맨 아래 따라가기는 모두 이 길이다. 마지막 실제 행(답 줄이 있으면 답 줄)으로 굴린 뒤 맨 아래 표시로 굴려 아래 여백까지
    /// 보인다. 바깥 표시로만 굴리면 LazyVStack 의 어림이 클 때 행이 없는 빈 꼬리에 멈췄다(11-25 시험 고침 C 와 같은 차례). 지금 배치로
    /// 바로 굴린다(위치 보고·크기 변화 안에서 부른다). 애니메이션은 '맨 아래로' 단추만.
    private func followBottom(_ proxy: ScrollViewProxy, animation: Animation? = nil) {
        withAnimation(animation) {
            if let target = lastRowTarget { roll(proxy, to: target, .bottom, animated: animation != nil) }
            roll(proxy, to: Self.bottomID, .bottom, animated: animation != nil)
        }
    }

    /// 이 화면이 하는 스크롤은 모두 여기를 지난다. 우리가 움직인 것이라고 먼저 알려, 상태 막대 두드리기·VoiceOver 스크롤과 가른다(ChatOutsideScroll).
    private func roll(_ proxy: ScrollViewProxy, to id: String, _ point: UnitPoint, animated: Bool = false) {
        anchor.appWillScroll(for: animated ? ChatThreadLayout.glideTime + .milliseconds(120) : .milliseconds(150))
        proxy.scrollTo(id, anchor: point)
    }

    #if os(iOS)
    /// 0.3.4: 비서 대화를 보는 동안(앱이 앞에 있고 글이 늘 때마다) 그 대화의 알림을 알림 센터에서 지운다.
    private var secretaryNoticeKey: String {
        guard scenePhase == .active, store.isSecretaryThread(targetMemberID), let id = store.secretaryMember?.id else { return "" }
        return id + ":" + (store.messages.last?.id ?? "")
    }
    private func clearSecretaryNotices() async {
        guard !secretaryNoticeKey.isEmpty, let server = store.serverID, let project = store.selectedProjectID, let member = store.secretaryMember?.id else { return }
        await DeliveredChatNotifications.clear(serverID: server, projectID: project, memberID: member)
    }
    #endif
    /// 방금 목록(displayed)을 바꾼 자리에서 부른다: 새 행이 배치된 다음 차례에 따라간다. 화면이 안 보이거나(isVisible) 그 사이
    /// 자리가 바뀌었으면(scrollRevision) 하지 않는다(다시 보일 때 catchUp 이 맡는다). 그 뒤 높이가 더 바뀌면 observe 가 다시 붙인다.
    private func followBottomSoon(_ proxy: ScrollViewProxy, animation: Animation? = nil) {
        let revision = scrollRevision
        Task { @MainActor in
            await Task.yield()
            guard isVisible, scrollRevision == revision else { return }
            followBottom(proxy, animation: animation)
            recheckBlankSoon(proxy)
        }
    }

    /// 0.3.2: 맨 아래로 굴린 뒤 정말 마지막 글이 보이는지 한 번 확인한다. SwiftUI 는 한 프레임에 위치가 여러 번 바뀌면 마지막 보고를 빠뜨려,
    /// 화면은 비었는데 가진 위치에는 글이 보인다고 남는다(12-22 시험 창 사진: 답 줄만 보임). 1pt 움직였다 돌아와 새 위치를 받은 다음 본다.
    /// 잇달아 불리면 마지막 한 번만 돈다. `settling` 은 맨 아래 맞추기가 제한에 걸린 뒤의 마무리다: 보고가 그칠 때까지 기다렸다 한 번 한다.
    private func recheckBlankSoon(_ proxy: ScrollViewProxy, settling: Bool = false) {
        let revision = scrollRevision, watch = blankWatch
        watch.settle?.cancel()
        watch.settle = Task { @MainActor in
            // 새 글을 따라 올라가는 중이면 다 올라간 뒤에 본다.
            try? await Task.sleep(for: watch.gliding ? ChatThreadLayout.glideTime : settling ? ChatBurst.quiet : ChatThreadLayout.blankRecheck)
            // 새 확인이 이 확인을 밀어냈으면 움직임은 아직 진행 중이다: 끝내지 않는다(놓쳐도 glideUntil 이 저절로 끝낸다).
            guard !Task.isCancelled else { return }
            watch.endGlide()
            guard scrollRevision == revision, blankWatchActive, pinned, !showingContext else { return }
            if settling { watch.follows.settle() }
            anchor.adjustOffset(by: isMac ? -1 : -0.5)
            try? await Task.sleep(for: .milliseconds(40))
            guard !Task.isCancelled, scrollRevision == revision, blankWatchActive, pinned, !showingContext else { return }
            followBottom(proxy)
            try? await Task.sleep(for: .milliseconds(40))
            guard !Task.isCancelled, scrollRevision == revision else { return }
            watchBlank(watch.frames, proxy: proxy)
        }
    }

    /// F3: 다시 보일 때(iPhone 탭 onAppear, Mac ceTabVisible, 앱이 앞으로) 따라잡는다. 숨어 있는 동안에도 기록은 실시간 글을 받아
    /// 목록이 바뀌었는데, 그때의 따라가기는 버려졌다. 붙어 있었으면 남은 갱신을 넣고 맨 아래로. 붙어 있지 않으면 빈 화면 감시가 맡는다.
    private func catchUp(_ proxy: ScrollViewProxy) {
        guard started, isVisible, !showingContext, !focus.loading, restoring == nil, !anchor.isPreservingPosition, pinned else { return }
        followBottom(proxy)
        if let queued { displayed = queued; self.queued = nil }
        followBottomSoon(proxy)
    }

    /// F4: 대화 칸 크기가 바뀌면(높이·너비) 붙어 있을 때 다시 맨 아래로.
    private func refit(_ proxy: ScrollViewProxy) {
        // 새 글을 따라 올라가는 중이면 그 움직임을 끊지 않는다(다 올라간 뒤 recheckBlankSoon 이 정확히 맞춘다).
        guard !blankWatch.gliding else { return }
        guard started, pinned, isVisible, !anchor.isInteracting, !anchor.isPreservingPosition, restoring == nil else { return }
        followBottom(proxy)
        // 줄바꿈이 다시 된 다음 배치에서 한 번 더(너비가 바뀌면 행 높이가 한 차례 늦게 바뀐다).
        followBottomSoon(proxy)
    }

    /// 빈 화면 감시를 해도 되는 때: 목록이 자리를 잡았고, 되돌리기·앞에 붙이기·초점 찾기·사용자 스크롤 중이 아니고, 보인다.
    private var blankWatchActive: Bool {
        loaded && started && restoring == nil && !focus.loading && !anchor.isPreservingPosition && !anchor.isInteracting
            && isVisible && tabVisible && viewportHeight > 0 && !blankWatch.gliding
    }

    private func isBlankNow(_ frames: [String: CGRect]) -> Bool {
        ChatThreadLayout.isBlank(frames: frames, viewportHeight: viewportHeight, hasRows: !displayed.isEmpty)
            || (pinned && !showingContext && ChatThreadLayout.lostLatest(frames: frames, viewportHeight: viewportHeight, lastRow: displayed.last.map { chatMessageRowID($0.id) }))
    }

    /// F5(안전망): 보이는 자리에 글 행·답 줄이 하나도 없으면 150ms 뒤 그때의 최신 위치로 다시 보고, 그래도 비었으면
    /// 읽던 자리 → 맨 아래 → 최신으로 차례로 스스로 고친다(한 빈 화면 동안 최대 6번, 갈수록 오래 기다린다). 행이 다시 보이거나, 사용자가 잡거나,
    /// 목록이 바뀌면 처음부터 센다.
    private func watchBlank(_ frames: [String: CGRect], proxy: ScrollViewProxy) {
        let watch = blankWatch
        let content = "\(displayed.count)|\(displayed.last?.id ?? "")"
        if watch.content != content { watch.content = content; watch.heal.reset(); watch.pinnedWrites.reset(); watch.follows.reset() }
        if anchor.isInteracting { watch.heal.reset(); watch.follows.reset(); watch.cancel(); return }
        guard blankWatchActive else { watch.cancel(); return }
        guard isBlankNow(frames) else { watch.heal.reset(); watch.cancel(); return }
        guard watch.pending == nil, !watch.heal.exhausted else { return }
        watch.pending = Task { @MainActor in
            while !Task.isCancelled {
                try? await Task.sleep(for: watch.heal.wait)
                guard !Task.isCancelled else { return }
                // 되돌리기·사용자 스크롤 등으로 감시할 때가 아니면 멈춘다(횟수는 그대로: 같은 빈 화면이 이어지면 다음 차례부터).
                guard blankWatchActive else { watch.pending = nil; return }
                let blank = isBlankNow(watch.frames)
                guard let action = watch.heal.next(blank: blank, pinned: pinned, hasReading: watch.lastReading != nil) else {
                    if blank {
                        ChatBlankWatch.log.notice("빈 화면 고치기를 멈춤 rows=\(displayed.count, privacy: .public) pinned=\(pinned, privacy: .public) \(ChatBlankWatch.platform, privacy: .public)")
                    }
                    watch.pending = nil
                    return
                }
                ChatBlankWatch.log.notice("빈 화면 고치기 \(watch.heal.attempts, privacy: .public)/\(ChatBlankHeal.limit, privacy: .public) \(String(describing: action), privacy: .public) rows=\(displayed.count, privacy: .public) pinned=\(pinned, privacy: .public) \(ChatBlankWatch.platform, privacy: .public)")
                heal(action, proxy: proxy)
            }
        }
    }

    private func heal(_ action: ChatBlankHeal.Action, proxy: ScrollViewProxy) {
        switch action {
        case .followBottom:
            resettle(proxy)
        case .rebuild:
            rebuildList(proxy)
        case .restoreReading:
            guard let reading = blankWatch.lastReading, contains(row: reading.messageID) else { followBottom(proxy); return }
            beginRestoring(ChatHistoryAnchor(messageID: reading.messageID, offset: Double(reading.top)), proxy: proxy)
            roll(proxy, to: reading.messageID, .top)
        case .jumpToLatest:
            jump(proxy)
        }
    }

    /// 0.3.2: 맨 아래에 붙은 채 옛 글·빈 자리에 멈춘 목록을 다시 앉힌다. followBottom 은 마지막 글 → 맨 아래 표시로 한 번에 굴려, 어림이 틀린
    /// 문서에서는 이미 '맨 아래'라 움직이지 않는다. 마지막 글로 먼저 가서 그 행을 배치시킨 다음 차례에 맨 아래로 간다.
    private func resettle(_ proxy: ScrollViewProxy) {
        let revision = scrollRevision
        Task { @MainActor in
            if let target = lastRowTarget { roll(proxy, to: target, .bottom) }
            try? await Task.sleep(for: .milliseconds(40))
            guard isVisible, scrollRevision == revision, !anchor.isInteracting, pinned else { return }
            roll(proxy, to: Self.bottomID, .bottom)
        }
    }

    /// 0.3.2: 목록(ScrollView)을 새로 만든다. LazyVStack 은 앞쪽에 글이 한꺼번에 늘면 아무 행도 배치하지 않은 채 굳어 굴려도 돌아오지 않는 일이 있다
    /// (50개 → 160개, 12-22 Mac 시험). 새 목록은 처음부터 맨 아래에서 배치한다. 붙어 있지 않았으면 읽던 자리로 되돌린다.
    private func rebuildList(_ proxy: ScrollViewProxy) {
        listGeneration += 1
        blankWatch.frames = [:]
        blankWatch.pinnedWrites.reset()
        if !pinned, let reading = blankWatch.lastReading, contains(row: reading.messageID) {
            let revision = scrollRevision
            beginRestoring(ChatHistoryAnchor(messageID: reading.messageID, offset: Double(reading.top)), proxy: proxy)
            Task { @MainActor in
                await Task.yield()
                guard isVisible, scrollRevision == revision else { return }
                roll(proxy, to: reading.messageID, .top)
            }
        } else {
            pinned = true
            followBottomSoon(proxy)
        }
    }

    private func finishRestoring(_ target: ChatHistoryAnchor) {
        restoring = nil
        if let id = focus.messageID, target.messageID == chatMessageRowID(id) { anchor.highlight(messageID: id) }
    }

    /// F6: 읽던 자리(저장된 자리·알림·글 링크 초점·빈 화면 고치기)로 되돌린다. 그 행의 위치가 보고될 때까지 그쪽으로
    /// 한 화면씩 움직이고(restoreTries 번까지), 그래도 그대로면 되돌리기를 풀어 observe 가 다시 돈다(예전에는 영영 멈췄다).
    private func beginRestoring(_ target: ChatHistoryAnchor, proxy: ScrollViewProxy) {
        restoring = target
        let watch = blankWatch
        watch.restoreMoves = 0
        watch.restoreTask?.cancel()
        watch.restoreTask = Task { @MainActor in
            // 0.3.2: 멀리 있는 행은 어림 때문에 한 번에 닿지 않는다(iOS 26.4 는 두 행 아래에서 멈췄고, 같은 scrollTo 를 다시 불러도 움직이지 않았다).
            // 보이는 행과의 앞뒤를 보고 그쪽으로 한 화면씩 움직여 닿는다.
            for _ in 0..<ChatThreadLayout.restoreTries {
                try? await Task.sleep(for: ChatThreadLayout.restoreWatch)
                guard !Task.isCancelled, restoring?.messageID.utf8.elementsEqual(target.messageID.utf8) == true else { return }
                guard watch.frames[target.messageID] == nil, !anchor.isInteracting else { continue }
                let step = ChatThreadLayout.stepToward(target.messageID, rows: displayed.map { chatMessageRowID($0.id) }, frames: watch.frames, viewportHeight: viewportHeight)
                if step == 0 || abs(anchor.adjustOffset(by: step)) < 1 { roll(proxy, to: target.messageID, .center) }
            }
            // 맞춘 뒤 위치가 더 바뀌지 않아 보고가 그친 것은 제자리다.
            if watch.frames[target.messageID] != nil { finishRestoring(target); observe(watch.frames, proxy: proxy); return }
            ChatBlankWatch.log.notice("읽던 자리 되돌리기를 풂(행 위치 보고 없음) rows=\(displayed.count, privacy: .public) \(ChatBlankWatch.platform, privacy: .public)")
            restoring = nil
            watch.restoreTask = nil
            observe(watch.frames, proxy: proxy)
        }
    }

    #if DEBUG
    private func probe(_ frames: [String: CGRect]) {
        let visible = frames.filter { id, frame in id.hasPrefix("m:") && frame.height > 0 && frame.maxY > 0 && frame.minY < viewportHeight }.count
        let line = "visibleRows=\(visible) bottomMaxY=\(Int(frames["history-bottom"]?.maxY ?? -1)) viewport=\(Int(viewportHeight)) "
            + "pinned=\(pinned ? 1 : 0) blank=\(isBlankNow(frames) ? 1 : 0) rows=\(displayed.count)"
        guard line != blankWatch.lastProbe else { return }
        blankWatch.lastProbe = line
        NSLog("[CHATPROBE] %@", line)
    }
    #endif

    /// 손으로 넘기는 동안에는 읽던 자리를 남기지 않고 멈춘 뒤 한 번 남긴다. 이 쓰기는 대화 기록을 읽는 화면을 모두 다시 계산시켜, 매 프레임
    /// 하면 스크롤이 끊긴다. '맨 아래에 붙어 있음'이 바뀐 것은 안 읽은 글 셈에 쓰이므로 바로 남긴다.
    private func savePositionCalmly() {
        guard anchor.isInteracting, history?.pinnedToBottom == pinned else { savePosition(); return }
        guard blankWatch.save == nil else { return }
        let watch = blankWatch
        watch.save = Task { @MainActor in
            repeat { try? await Task.sleep(for: .milliseconds(120)) } while anchor.isInteracting && !Task.isCancelled
            watch.save = nil
            guard !Task.isCancelled, isVisible else { return }
            savePosition()
        }
    }
    private func savePosition() {
        // 미리 보기 동안의 자리는 남기지 않는다(아직 이 대화의 기록이 아니다).
        guard !showingContext, !focus.loading, history != nil, restoring == nil, !previewing else { return }
        let value = reading.map { ChatHistoryAnchor(messageID: $0.messageID, offset: Double($0.top)) }
        // 맨 아래에 붙어 있을 때도 남긴다: 이 쓰기가 화면을 다시 계산시켜 막 바꾼 목록이 자리를 잡는다. 빼면 iPhone 에서 큰 글자의 긴 대화를
        // 처음 열 때 빈 화면으로 굳었다(12-22, 뺀 판 12번 중 6번, 0.3.2 는 12번 중 0번).
        if history?.anchor != value || history?.pinnedToBottom != pinned {
            // 화면보다 짧은 대화는 다시 계산할 때 위치가 한 번 튀었다 돌아온다. 붙어 있는 동안 그 두 값을 번갈아 쓰면 쓰기 → 계산 → 튐 → 쓰기로
            // 끝없이 돌아 앱이 굳었다(12-23 시험). 같은 두 값이 되풀이되면 그만 쓴다.
            if pinned, history?.pinnedToBottom == true, blankWatch.flips(to: value) || !blankWatch.pinnedWrites.allows() { return }
            store.setHistoryReadingPosition(value, pinned: pinned)
        }
    }

    private func jump(_ proxy: ScrollViewProxy) {
        scrollRevision = UUID()
        anchor.cancelPreservation(); restoring = nil; reading = nil; pinned = true
        anchor.clearHighlight()
        if router.chatMessageID != nil { router.chatMessageID = nil; focus.clear() }
        let changed = queued != nil
        if let queued { displayed = queued; self.queued = nil }
        store.setHistoryReadingPosition(nil, pinned: true)
        let animation: Animation? = reduceMotion ? nil : .easeOut(duration: 0.2)
        // 남은 갱신을 넣었으면 새 행이 배치된 다음 차례에, 아니면 바로 굴린다.
        // 0.3.4: 방금 보낸 글이 붙었으면(gliding) 배치된 다음 차례에 부드럽게 따라 올라간다.
        if blankWatch.gliding { followBottomSoon(proxy, animation: ChatThreadLayout.glide) }
        else if changed { followBottomSoon(proxy, animation: animation) } else { followBottom(proxy, animation: animation) }
    }

    private func returnToLatest() {
        anchor.cancelPreservation(); queued = nil; restoring = nil; reading = nil
        anchor.clearHighlight(); focus.clear()
        store.leaveNotificationAnchor(); router.chatMessageID = nil
        store.setHistoryReadingPosition(nil, pinned: true)
        pinned = true; started = false
    }

    /// Web .th-down: a .gbtn--s (32, 13.5 / 600, padding 0 14), glass at rest and the violet primary when new posts
    /// arrived, sitting about 16 above the composer.
    @ViewBuilder private func jumpButton(_ proxy: ScrollViewProxy) -> some View {
        let count = history?.isBridging == true ? 0 : history?.unreadCount ?? 0
        let action = {
            if showingContext { returnToLatest() }
            jump(proxy)
        }
        let label = HStack(spacing: 6) {
            Image(systemName: "arrow.down").font(.ceSystem(size: 11, weight: .semibold))
            Text(count > 0 ? "새 글 \(count)개" : "맨 아래로").monospacedDigit()
        }
        Group {
            if !isMac, scope.mode != nil, scope.isProjectThread {
                Button(action: action) { label.font(.subheadline.weight(.semibold)) }
                    .systemGlassButton(prominent: count > 0).buttonBorderShape(.capsule).tint(count > 0 ? CE.borderless ? CE.accentFill : CE.violet : nil)
            } else if count > 0 {
                Button(action: action) { label }.ceProminentButton()
            } else {
                Button(action: action) { label }.ceSecondaryButton()
            }
        }
        .controlSize(.small)
        .padding(.bottom, 16)
        .accessibilityLabel(count > 0 ? "새 글 \(count)개, 맨 아래로 이동" : "맨 아래로 이동")
    }
}

/// 대화 목록은 맨 아래(최신 글)에서 시작하고, 화면보다 짧은 대화는 입력칸 쪽(아래)에 붙는다.
/// '내용이 커질 때 아래를 붙잡는' 역할(.sizeChanges)은 쓰지 않는다. iOS 26 의 LazyVStack 은 그 역할 아래에서 첫 페이지가
/// '불러오는 중' 줄 자리에 한꺼번에 들어올 때 행 높이 어림이 실제와 어긋나면, 맨 아래에 머문 채 보이는 자리에 행을 하나도 그리지
/// 않았다(0.2.5 iPhone 영어 샘플의 빈 대화 화면. 글 높이에 따라 나서 한국어도 큰 글자에서 같았다. ChatThreadScrollTests).
/// 맨 아래에 붙어 있을 때 새 글을 따라가는 일은 이 화면이 스스로 한다(present·observe 의 scrollTo, 앞에 붙일 때는 ChatScrollAnchor).
/// 역할을 나눌 수 없는 iOS 17 과 Mac 은 예전 그대로다. Mac 도 11-25 에 빈 화면이 재현됐지만(보류 대화, 1440×920), 0.3.1 의
/// 실제 높이 꼬리·따라가기·빈 화면 고치기로 ChatThreadScrollTests 가 통과해 Mac 의 역할 나누기(plan-chat-blank F8)는 넣지 않았다.
/// 다시 나면 아래 `#if os(iOS)` 갈래를 `#available(iOS 18, macOS 15, *)` 로 넓힌다.
private struct ChatThreadBottomAnchor: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        if #available(iOS 18, *) {
            content
                .defaultScrollAnchor(.bottom, for: .initialOffset)
                .defaultScrollAnchor(.bottom, for: .alignment)
        } else {
            content.defaultScrollAnchor(.bottom)
        }
        #else
        content.defaultScrollAnchor(.bottom)
        #endif
    }
}

/// Compare all rendered fields, including delivery and attachment changes, without adding model-wide equality.
struct ChatThreadContent: Equatable {
    let items: [Message]
    static func == (lhs: Self, rhs: Self) -> Bool {
        guard lhs.items.count == rhs.items.count else { return false }
        return zip(lhs.items, rhs.items).allSatisfy { a, b in
            guard a.id.utf8.elementsEqual(b.id.utf8) && a.projectId == b.projectId && a.at == b.at && a.mine == b.mine
                && a.memberId == b.memberId && a.who == b.who && a.kind == b.kind && a.title == b.title
                && a.body == b.body && a.targetMemberId == b.targetMemberId && a.targetName == b.targetName
                && a.decisionId == b.decisionId && a.fileId == b.fileId && a.delivery == b.delivery && a.deliveryNote == b.deliveryNote
                && a.reply == b.reply else { return false }
            // 0.3.1: 비서 글의 빠른 답·기억 칩은 나중에 붙을 수 있다(그 턴에 결정을 남기면 서버가 고친다).
            guard a.choices == b.choices && a.memory == b.memory && a.replyTo == b.replyTo else { return false }
            guard a.fileIds.map({ Data($0.utf8) }) == b.fileIds.map({ Data($0.utf8) })
                && a.supersedes.map({ Data($0.utf8) }) == b.supersedes.map({ Data($0.utf8) })
                && a.supersededBy.map({ Data($0.utf8) }) == b.supersededBy.map({ Data($0.utf8) })
                && a.deliveryInfo?.count == b.deliveryInfo?.count else { return false }
            guard zip(a.deliveryInfo ?? [], b.deliveryInfo ?? []).allSatisfy({ x, y in
                x.deliveryId == y.deliveryId && x.memberId == y.memberId && x.waitReason == y.waitReason
                    && x.waitingSince == y.waitingSince && x.runLimit?.used == y.runLimit?.used && x.runLimit?.limit == y.runLimit?.limit
                    && x.runLimit?.scope == y.runLimit?.scope
            }) else { return false }
            return a.attachments.count == b.attachments.count && zip(a.attachments, b.attachments).allSatisfy { x, y in
                x.id == y.id && x.name == y.name && x.mime == y.mime && x.size == y.size
                    && x.url == y.url && x.path == y.path && x.isImage == y.isImage
            }
        }
    }
}

/// Web empty state (.empty): centred 16 / 600 title at −.01em and a 14 line at the body's 1.55, no icon.
private struct ChatEmpty: View {
    let title: String
    let detail: String
    var body: some View {
        VStack(spacing: 8) {
            Text(title).font(ChatFont.emptyTitle).tracking(-0.16).foregroundStyle(CE.ink)
                .multilineTextAlignment(.center)
            Text(detail).font(ChatFont.emptyBody).foregroundStyle(CE.ink2)
                .ceLineHeight(14, 1.55)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, CESpace.l).padding(.vertical, isMac ? 64 : 48)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

/// A thread row and the space above it.
enum ChatThreadRow: Identifiable {
    case day(id: String, label: String, gap: CGFloat)
    /// `bubble`: 0.3.1 비서 칸의 받은 말풍선. `groupEnd`: 같은 사람의 잇단 말풍선 묶음의 마지막(시각을 단다).
    case message(Message, gap: CGFloat, bubble: Bool = false, groupEnd: Bool = true)
    var id: String {
        switch self {
        case .day(let id, _, _): id
        case .message(let message, _, _, _): chatMessageRowID(message.id)
        }
    }
}

/// 0.3.1: 행 하나를 그릴 때 함께 넘기는 값.
/// 비서 칸 표지(secretaryThread)는 0.3.1 비서 말풍선·읽는 중(A2)이 쓰는 자리다.
private struct ChatRowContext {
    /// 답 줄이 대신 말하는 내 글(그 글 발바닥의 대기 사유를 뺀다).
    var replies: Set<String>
    /// 아직 풀리지 않은 보류·실패 전달(가장 최근 문제 글).
    var unresolved: Set<String>
    var showsTarget: Bool
    /// 비서 모드의 비서 칸(대표 대화)인가.
    var secretaryThread: Bool
    /// 0.3.1(A1): 받은 말풍선으로 그릴 비서 글. 비서 칸이 아니면 비어 있다.
    var bubbles: Set<String> = []
    /// 0.3.1(A3): 글 id → 그 글 아래에 붙일 요청 카드. 비서 칸·새 서버가 아니면 비어 있다.
    var requestCards: [String: [OwnerRequest]] = [:]
    /// 0.3.1(A4): 결재 카드를 다 열린 카드로 그릴 비서 글(같은 결재를 가리키는 글 가운데 가장 최근 것).
    var decisionCards: Set<String> = []
    /// 0.3.4: iPhone 비서 칸의 메신저 모양.
    var messenger = false
    /// 내 글 가운데 가장 최근 글.
    var latestMine: String?
}

/// Which side of the thread a message sits on (my bubbles, report cards, centred system pills).
/// 0.3.1: `bubble` 은 비서 칸의 받은 말풍선(chatThreadRows 가 정한다, chatSide 는 돌려주지 않는다).
enum ChatSide { case mine, report, system, bubble }
func chatSide(_ message: Message) -> ChatSide {
    message.mine ? .mine : message.kind == "시스템" ? .system : .report
}

/// Swift String identity folds canonically equivalent IDs; the server's BINARY IDs must remain distinct.
private func chatMessageRowID(_ id: String) -> String { "m:" + Data(id.utf8).base64EncodedString() }

@MainActor private func chatAnnounce(_ text: String) {
    #if os(macOS)
    NSAccessibility.post(element: NSApp as Any, notification: .announcementRequested,
                         userInfo: [.announcement: text, .priority: NSAccessibilityPriorityLevel.medium.rawValue])
    #else
    UIAccessibility.post(notification: .announcement, argument: text)
    #endif
}

/// Chronological rows with a day separator whenever the calendar day changes (rows only show a clock time).
/// Spacing reads in turns: 10 between rows (web .th-list), 16 where the side changes (mine ↔ report ↔ system),
/// 6 between two of my bubbles sent less than two minutes apart; 20 above a day separator (10 for the first).
/// 0.3.1(A1) 비서 칸: `bubbles`(비서 글)는 받은 말풍선이다. 같은 사람의 잇단 말풍선(2분 안, 같은 날)은 한 묶음으로 4 간격,
/// 묶음 사이·말하는 쪽이 바뀌는 곳은 12(메신저 묶기). 시각은 묶음의 마지막 말풍선에만 단다(groupEnd).
/// 0.3.4 `clock`(iPhone 비서 칸): 글마다 시각을 다는 대신, 날이 바뀌거나 30분 넘게 떨어진 곳에 가운데 시각 한 줄('오늘 14:20'·'15:05').
@MainActor func chatThreadRows(_ messages: [Message], bubbles: Set<String> = [], clock: Bool = false) -> [ChatThreadRow] {
    var rows: [ChatThreadRow] = []
    rows.reserveCapacity(messages.count + 4)
    var lastDay: String?
    var used = Set<String>()
    var previous: (side: ChatSide, date: Date?)?
    var afterDay = false
    let calendar = Calendar.current
    // 이어지는 글은 대개 같은 날이다. 날짜 구성요소 계산은 날이 바뀔 때만 한다.
    var lastDaySpan: DateInterval?
    for message in messages {
        let date = ChatDates.parse(message.at)
        if let date, let span = lastDaySpan, date >= span.start, date < span.end {
            // 직전 글과 같은 날: 구분선 없음.
        } else if let date {
            lastDaySpan = calendar.dateInterval(of: .day, for: date)
            let parts = calendar.dateComponents([.year, .month, .day], from: date)
            let day = "day:\(parts.year ?? 0)-\(parts.month ?? 0)-\(parts.day ?? 0)"
            if day != lastDay {
                let id = used.contains(day) ? "\(day)#\(rows.count)" : day
                used.insert(day)
                rows.append(.day(id: id, label: clock ? "\(ChatDates.dayLabel(date)) \(clockTime(message.at))" : ChatDates.dayLabel(date), gap: rows.isEmpty ? 10 : 20))
                lastDay = day
                afterDay = true
            }
        }
        if clock, !afterDay, let before = previous?.date, let date, date.timeIntervalSince(before) >= ChatBubbleMetrics.clockGap {
            rows.append(.day(id: "time:\(chatMessageRowID(message.id))", label: clockTime(message.at), gap: 18))
            afterDay = true
        }
        let bubble = !bubbles.isEmpty && bubbles.contains(message.id)
        let side = bubble ? .bubble : chatSide(message)
        let gap: CGFloat
        if afterDay || previous == nil {
            gap = 10
        } else if side == .bubble, previous?.side == .bubble, let before = previous?.date, let date, abs(date.timeIntervalSince(before)) < 120 {
            gap = ChatBubbleMetrics.groupGap
        } else if side == .bubble || previous?.side == .bubble {
            gap = ChatBubbleMetrics.betweenGroups
        } else if let previous, previous.side != side {
            gap = 16
        } else if side == .mine, let before = previous?.date, let date, abs(date.timeIntervalSince(before)) < 120 {
            gap = 6
        } else {
            gap = 10
        }
        // 이 말풍선이 앞 말풍선 묶음에 이어지면 앞 말풍선은 묶음 끝이 아니다(시각을 떼어 낸다).
        if side == .bubble, gap == ChatBubbleMetrics.groupGap, case .message(let last, let lastGap, true, true)? = rows.last {
            rows[rows.count - 1] = .message(last, gap: lastGap, bubble: true, groupEnd: false)
        }
        rows.append(.message(message, gap: gap, bubble: bubble, groupEnd: true))
        previous = (side, date)
        afterDay = false
    }
    return rows
}

@MainActor private enum ChatDates {
    // 대화 본문은 스크롤 프레임마다 다시 계산된다. 글마다 한 번만 파싱하도록 공용 캐시를 쓴다.
    static func parse(_ value: String) -> Date? { parseISODate(value) }
    static func dayLabel(_ date: Date, now: Date = Date()) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return String(localized: "오늘") }
        if calendar.isDateInYesterday(date) { return String(localized: "어제") }
        if AppLanguage.current == .en {
            return appFormatted(date, ko: "", en: calendar.component(.year, from: date) == calendar.component(.year, from: now) ? "EEEMMMd" : "yEEEMMMd")
        }
        let weekdays = ["일", "월", "화", "수", "목", "금", "토"]
        let parts = calendar.dateComponents([.year, .month, .day, .weekday], from: date)
        let weekday = weekdays[max(0, min(6, (parts.weekday ?? 1) - 1))]
        let day = "\(parts.month ?? 0)월 \(parts.day ?? 0)일 (\(weekday))"
        return parts.year == calendar.component(.year, from: now) ? day : "\(parts.year ?? 0)년 \(day)"
    }
}

// MARK: - Recipients

/// Wide (Mac; iPad is not supported): recipients column in the web sidebar-row style. Selection is the shared
/// composer target.
private struct ChatRecipientList: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        let problems = scope.deliveryProblems
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                row(nil, scope: scope, problems: problems)
                // 0.3.0 비서 모드: 비서(기본 칸) 아래에 팀 소식(PM·팀장의 글) 한 줄.
                if let pm = scope.pm { teamRow(pm, scope: scope, problems: problems) }
                if !scope.workers.isEmpty {
                    // Web .pj-heading: padding 14 12 6, 12 / 600 in ink-3.
                    Text("팀장")
                        .font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.ink3)
                        .padding(.horizontal, 12).padding(.top, 14).padding(.bottom, 6)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(scope.workers) { member in
                        row(member, scope: scope, problems: problems)
                    }
                } else if store.projectIsHq != true {
                    Text("팀장이 아직 없습니다")
                        .font(CEFont.meta).foregroundStyle(CE.ink3)
                        .padding(.horizontal, 12).padding(.top, 12)
                }
            }
            .padding(.horizontal, 8).padding(.vertical, 10)
        }
        .scrollIndicators(.never)
        .background(CE.isStandard ? CE.glassTint.opacity(0.22) : CE.palette.sidebar.opacity(0.6))
    }

    private func row(_ member: Member?, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isSelected(member)
        let problem = problems[member?.id ?? "chief"]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: member?.id)
        let detail = member ?? scope.front
        // Web .pj: min height 48, padding 7 12, radius 13, gap 10; name 14.5 / 600 at −.01em over a 12 sub-line, 1 apart.
        return Button { router.chatTarget = member?.id } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(member?.name ?? scope.threadTitle).font(CEFont.rowTitle).tracking(-0.15).foregroundStyle(CE.ink).lineLimit(1)
                        if draft { ChatDraftMark() }
                    }
                    subtitle(member, scope: scope)
                }
                Spacer(minLength: 4)
                if let problem { ChatProblemMark(kind: problem) }
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        }
        .buttonStyle(RowButtonStyle(selected: selected, radius: CERadius.r(13)))
        .contextMenu {
            if !store.isArchive, let detail {
                Button(detail.kind == "worker" ? "팀원 보기" : "\(store.rankTitle(detail)) 보기") { router.openMember(detail.id) }
                if detail.status == "blocked" { Button("터미널 열기") { router.openTerminal(detail.id) } }
            }
        }
        .accessibilityLabel(scope.accessibilityText(member, problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// 0.3.0 비서 모드: '팀 소식' 줄. 다른 줄과 같은 모양(48pt, 이름 + 'PM · 상태' 한 줄)이고, 고르면 받는 이는 PM 이다(입력칸은 접혀 있다).
    private func teamRow(_ pm: Member, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isTeamThread
        let problem = problems[pm.id]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: pm.id)
        let info = MemberStatusInfo(pm)
        return Button { router.chatTarget = pm.id } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(SecretaryText.teamNews).font(CEFont.rowTitle).tracking(-0.15).foregroundStyle(CE.ink).lineLimit(1)
                        if draft { ChatDraftMark() }
                    }
                    HStack(spacing: 5) {
                        StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                        Text("\(store.rankTitle(pm)) · \(info.label)")
                            .font(CEFont.caption).foregroundStyle(CE.ink2).lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                if let problem { ChatProblemMark(kind: problem) }
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        }
        .buttonStyle(RowButtonStyle(selected: selected, radius: CERadius.r(13)))
        .contextMenu {
            if !store.isArchive {
                Button("\(store.rankTitle(pm)) 보기") { router.openMember(pm.id) }
                if pm.status == "blocked" { Button("터미널 열기") { router.openTerminal(pm.id) } }
            }
        }
        .help("PM과 팀장이 남긴 소식")
        .accessibilityLabel(scope.teamAccessibilityText(problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// One quiet line, like the web project rows: status (dot carries the colour) or "총괄 · status".
    /// 0.3.0 비서 모드: the row is already named "비서", so the line is the status alone.
    @ViewBuilder private func subtitle(_ member: Member?, scope: ChatScope) -> some View {
        if let shown = member ?? scope.front {
            let info = MemberStatusInfo(shown)
            HStack(spacing: 5) {
                StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                Text(member == nil && scope.mode == nil ? "\(scope.leadTitle) · \(info.label)" : info.label)
                    .font(CEFont.caption).foregroundStyle(CE.ink2).lineLimit(1)
            }
        } else if scope.mode != nil {
            Text("비서를 띄우는 중입니다").font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
        } else {
            Text("총괄이 아직 없습니다").font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
        }
    }
}

#if os(iOS)
extension AppStore {
    /// 0.3.4: 비서 대화 밖(팀 소식·팀장 칸)에 대표가 볼 것이 있는가: 전달하지 못한 글이나 쓰던 글. 왼쪽 위 메뉴에 점을 단다.
    func teamThreadsNeedLook(router: Router, drafts: DraftStore) -> Bool {
        let scope = ChatScope(store: self, router: router)
        let others = scope.workers.map(\.id) + [scope.pm?.id].compactMap { $0 }
        return !Set(scope.deliveryProblems.keys).isDisjoint(with: others)
            || others.contains { chatHasDraft(drafts, project: selectedProjectID, target: $0) }
    }
}
#endif

/// iPhone: horizontal recipient chips under the navigation bar (selected = violet drop, like the web sidebar row).
private struct ChatRecipientChips: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    private static let projectChipID = "chat-recipient-project"
    private static let teamChipID = "chat-recipient-team"

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        let problems = scope.deliveryProblems
        let selectedID = scope.isProjectThread ? Self.projectChipID : scope.isTeamThread ? Self.teamChipID : (router.chatTarget ?? Self.projectChipID)
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    chip(nil, scope: scope, problems: problems)
                    // 0.3.0 비서 모드: 비서 칩 다음에 팀 소식 칩.
                    if let pm = scope.pm { teamChip(pm, scope: scope, problems: problems) }
                    ForEach(scope.workers) { member in
                        chip(member, scope: scope, problems: problems)
                    }
                }
                .padding(.horizontal, CESpace.l)
            }
            .onAppear { proxy.scrollTo(selectedID, anchor: .center) }
            .onChange(of: selectedID) { _, id in
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(id, anchor: .center) }
            }
        }
        .overlay(alignment: .bottom) { if !CE.borderless { Rectangle().fill(CE.line).frame(height: 1) } }
        .sensoryFeedback(.selection, trigger: selectedID)
    }

    private func chip(_ member: Member?, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isSelected(member)
        let problem = problems[member?.id ?? "chief"]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: member?.id)
        return Button { router.chatTarget = member?.id } label: {
            HStack(spacing: 6) {
                if let member = member ?? scope.front {
                    let info = MemberStatusInfo(member)
                    StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                }
                Text(member?.name ?? scope.threadTitle).font(CEFont.meta.weight(.semibold)).lineLimit(1)
                if draft { ChatDraftMark() }
                if let problem { ChatProblemMark(kind: problem) }
            }
            .foregroundStyle(selected ? CE.ink : CE.ink2)
            .padding(.horizontal, 13)
            .frame(height: 34)
            .background { ChatSelectionFill(shape: CECapsule(), selected: selected, rest: 0.06) }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(member?.id ?? Self.projectChipID)
        .accessibilityLabel(scope.accessibilityText(member, problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// 0.3.0 비서 모드: '팀 소식' 칩. 다른 칩과 같은 모양(34pt 캡슐, PM 의 상태 점)이다.
    private func teamChip(_ pm: Member, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isTeamThread
        let problem = problems[pm.id]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: pm.id)
        let info = MemberStatusInfo(pm)
        return Button { router.chatTarget = pm.id } label: {
            HStack(spacing: 6) {
                StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                Text(SecretaryText.teamNews).font(CEFont.meta.weight(.semibold)).lineLimit(1)
                if draft { ChatDraftMark() }
                if let problem { ChatProblemMark(kind: problem) }
            }
            .foregroundStyle(selected ? CE.ink : CE.ink2)
            .padding(.horizontal, 13)
            .frame(height: 34)
            .background { ChatSelectionFill(shape: CECapsule(), selected: selected, rest: 0.06) }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(Self.teamChipID)
        .accessibilityLabel(scope.teamAccessibilityText(problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// MARK: - Headers

/// Wide: one row. Who the thread is with and their CLI state, the one note that changes what sending does (with the
/// action that clears it), and the detail link. Everything is single-line: this sits outside the scroll view.
private struct ChatThreadHeader: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(Router.self) private var router

    var body: some View {
        // 상태 배지의 도움말('n분째').
        let _ = followRelativeTimes(store, visible: tabVisible)
        let scope = ChatScope(store: store, router: router)
        let note = store.isArchive ? nil : scope.runnerOffNote ?? scope.currentMember.flatMap { scope.note(for: $0, wide: true) }
        HStack(spacing: 10) {
            identity(scope)
            if let note { ChatNoteCapsule(note: note).layoutPriority(-1) }
            Spacer(minLength: CESpace.s)
            action(scope)
        }
        // 24 on Mac, the thread column's gutter, so the title lines up with the cards under it.
        .padding(.horizontal, isMac ? 24 : CESpace.l)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .overlay(alignment: .bottom) { Rectangle().fill(CE.line).frame(height: 1) }
    }

    /// Web .shell__title: 17 / 650 at −.015em.
    private func title(_ text: String) -> some View {
        Text(text).font(CEFont.pageTitle).tracking(-0.25).foregroundStyle(CE.ink).lineLimit(1)
    }

    @ViewBuilder private func identity(_ scope: ChatScope) -> some View {
        if let member = scope.recipient {
            title(member.name)
                .help(member.role.isEmpty ? rankName(member.kind) : member.role)
            statusBadge(member)
            if member.queuedCount > 0 {
                Text("대기열 \(member.queuedCount)").font(CEFont.meta).foregroundStyle(CE.ink3).monospacedDigit().fixedSize()
                    .help("먼저 보낸 글 \(member.queuedCount)건이 차례를 기다립니다")
            }
        } else if scope.missingTarget {
            title(String(localized: "명부에 없는 대화 상대"))
                .help("이 대상에게는 보낼 수 없습니다")
        } else if scope.isTeamThread {
            // 0.3.0 비서 모드: 팀 소식(PM·팀장의 글). PM 의 상태를 곁에 둔다.
            title(SecretaryText.teamNews)
                .help("PM과 팀장이 남긴 소식")
            if let pm = scope.pm {
                Text(store.rankTitle(pm)).font(CEFont.meta).foregroundStyle(CE.ink3).fixedSize()
                statusBadge(pm)
            }
        } else if scope.mode != nil {
            // 0.3.0 비서 모드: 비서와의 대화(대표 대화). 제목이 이미 '비서'다.
            // 0.3.1(A6): 이름 아래 상태 줄(12.5 ink2 한 줄, '요청 2건 진행 중 · 막힘 1 · 결재 1'). 누르면 요청판. 옛 서버면 없다.
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 10) {
                    if let character = store.secretaryCharacter {
                        let look = store.secretaryLook
                        SecretaryAvatar(character: character, mood: look.mood, size: 30, lively: look.lively)
                    }
                    title(scope.threadTitle)
                        .help("비서와 나누는 대화")
                    if let front = scope.front { statusBadge(front) }
                }
                if let headline = store.secretaryHeadline { ChatSecretaryHeadline(text: headline) }
            }
        } else {
            title(scope.threadTitle)
                .help("모든 보고와 지시")
            if let lead = scope.lead {
                Text(scope.leadTitle).font(CEFont.meta).foregroundStyle(CE.ink3).fixedSize()
                statusBadge(lead)
            }
        }
    }

    private func statusBadge(_ member: Member) -> some View {
        StatusBadge(member: member).help(MemberStatusInfo(member).explanation)
    }

    @ViewBuilder private func action(_ scope: ChatScope) -> some View {
        if store.isArchive {
            Tag(String(localized: "읽기 전용"), tone: .dim)
        } else if scope.missingTarget {
            Button("프로젝트 대화로") { router.chatTarget = nil }.ceSecondaryButton().controlSize(.small)
        } else {
            // 0.3.1(A8): 비서 모드면 '요청판 n'(칸 여닫기, 좁으면 시트). 요청은 프로젝트 단위라 비서·팀 소식·팀장 칸 모두에 둔다.
            if scope.mode != nil { RequestBoardHeaderButton() }
            if let member = scope.currentMember {
                Button(member.kind == "worker" ? "팀원 보기" : "\(store.rankTitle(member)) 보기") { router.openMember(member.id) }
                    .ceSecondaryButton().controlSize(.small)
            }
        }
    }
}

/// iPhone: only the notes that change what sending does. The detail link is in the nav bar, so a healthy thread
/// spends no height here.
private struct ChatCompactNotes: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        let note = scope.currentMember.flatMap { scope.note(for: $0, wide: false) }
        let runner = scope.runnerOffNote
        if !store.isArchive && (note != nil || scope.missingTarget || runner != nil) {
            VStack(alignment: .leading, spacing: 6) {
                if scope.missingTarget {
                    ChatNoteStrip(note: ChatNote(tone: .attention, icon: "person.crop.circle.badge.questionmark",
                                                 text: String(localized: "명부에 없는 대화 상대 · 보낼 수 없습니다"),
                                                 actionTitle: String(localized: "프로젝트 대화로"), action: { router.chatTarget = nil }))
                }
                if let runner { ChatNoteStrip(note: runner) }
                if let note { ChatNoteStrip(note: note) }
            }
            .padding(.horizontal, CESpace.l).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

// MARK: - iOS inline composer

#if os(iOS)
/// The recipient is the selected chip/row and the composer's placeholder ("{대상}에게 …"), so no extra target line.
/// 0.3.0 비서 모드: on 팀 소식 the composer is folded to 'PM에게 직접 말하기' (the emergency exit) until opened.
private struct ChatInlineComposer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        @Bindable var router = router
        let team = store.isTeamTarget(router.chatTarget)
        Group {
            if team && !router.teamComposerOpen {
                ChatTeamComposerFold()
                    .padding(.horizontal, CESpace.m).padding(.top, 2).padding(.bottom, CESpace.s)
            } else {
                // 팀 소식 칸에서 PM 에게 보낸 글은 그 칸에 바로 보인다(서버: 모드에서 PM·팀장을 고른 대표 글은 channel 'team').
                // 그래서 보낸 뒤의 동작은 다른 칸과 같다. 펼친 입력칸은 다른 칸으로 갈 때 접힌다(Router.chatTarget).
                // 0.3.1(A5): 비서 칸의 빠른 답 단추를 입력칸 바로 위에(가로로 넘기는 한 줄, 높이 36). 없으면 높이 0.
                // 0.3.4: 빠른 답은 입력칸 위에 떠 있고 높이를 차지하지 않는다(그 자리는 목록이 남긴다, ChatConversation.pillSpace).
                // 입력칸 띠의 높이에 넣으면, 보내며 줄이 물러나는 순간 시스템이 목록을 그만큼 끌어내렸다가 다시 올렸다.
                ComposerBar(target: $router.chatTarget, showsTargetPicker: false, respondsToFocusRequests: router.destination == .chat,
                            autoFocus: team)
                    .overlay(alignment: .top) {
                        ChatQuickReplies().fixedSize(horizontal: false, vertical: true).alignmentGuide(.top) { $0[.bottom] }
                    }
                    .padding(.horizontal, store.isSecretaryThread(router.chatTarget) ? 16 : CESpace.m).padding(.top, 6).padding(.bottom, CESpace.s)
                    .animation(.snappy(duration: 0.3), value: store.sendingEcho(to: router.chatTarget)?.id ?? store.messages.last?.id)
                    // 비서 대화는 유리 입력줄이 대화 위에 떠 있다(어두운 바닥을 깔지 않는다).
                    .background { if !store.isSecretaryThread(router.chatTarget) { ComposerFloor() } }
            }
        }
        .animation(.easeOut(duration: 0.18), value: router.teamComposerOpen)
        // '답하기'·'지시'가 PM 을 고르면 접힌 입력칸을 편다.
        .onChange(of: router.focusComposer) { _, _ in
            if store.isTeamTarget(router.chatTarget), router.destination == .chat { router.teamComposerOpen = true }
        }
    }
}
#endif

/// 0.3.0 비서 모드: 팀 소식 칸의 접힌 입력칸. iPhone 의 접힌 입력칸(결재함·자료)과 같은 40pt 유리 캡슐 하나이고, 누르면 PM 에게 직접 쓰는
/// 입력칸이 열린다(비상구: 보통은 비서에게 말하면 비서가 PM 에게 넘긴다). PM 에게 쓰던 글이 있으면 그렇게 말하고 점을 단다.
struct ChatTeamComposerFold: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts

    var body: some View {
        let target = store.secretaryPMID
        let key = DraftStore.key(project: store.selectedProjectID, target: target)
        let hasDraft = !drafts.text(for: key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !drafts.files(for: key).isEmpty
        let title = hasDraft ? String(localized: "PM에게 쓰던 글") : SecretaryText.pmDirect
        HStack {
            Spacer(minLength: 0)
            Button { router.teamComposerOpen = true } label: {
                HStack(spacing: 7) {
                    Image(systemName: "square.and.pencil").font(.ceSystem(size: 14, weight: .semibold))
                    Text(title).font(CEFont.secondary.weight(.semibold)).lineLimit(1)
                    if hasDraft { Circle().fill(CE.accent).frame(width: 6, height: 6) }
                }
                .foregroundStyle(CE.ink)
                .padding(.horizontal, 16).frame(height: 40)
                .glassPanel(CECapsule())
                .frame(minHeight: 44)
                .contentShape(CECapsule())
            }
            .buttonStyle(.plain)
            .disabled(target == nil)
            .help("비서를 거치지 않고 PM에게 바로 보냅니다")
            .accessibilityLabel(title)
            .accessibilityHint("비서를 거치지 않고 PM에게 바로 보냅니다")
        }
    }
}

// MARK: - Placeholder (no project state yet)

private struct ChatPlaceholder: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        VStack(spacing: CESpace.m) {
            if store.isLoading {
                ProgressView().controlSize(.small)
                Text("대화를 불러오는 중입니다").font(ChatFont.emptyBody).foregroundStyle(CE.ink2)
            } else if store.bootstrap != nil && store.projects.isEmpty {
                ChatEmpty(title: String(localized: "아직 프로젝트가 없습니다"), detail: String(localized: "새 프로젝트를 만들면 총괄과 대화할 수 있습니다."))
                Button("새 프로젝트") { router.showNewProject = true }
                    .ceProminentButton()
                    .disabled(!store.canWrite)
            } else {
                ChatEmpty(title: String(localized: "대화를 불러오지 못했습니다"),
                          detail: store.connectionStatus == .connected ? String(localized: "잠시 뒤 다시 동기화하세요.") : String(localized: "서버 연결을 확인한 뒤 다시 연결하세요."))
                if store.connectionStatus == .connected {
                    Button("지금 동기화") { Task { await store.refresh() } }.ceSecondaryButton()
                }
            }
        }
        .frame(maxWidth: 420)
        .padding(CESpace.xxl)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Shared helpers

struct ChatDeliveryWait {
    let reason: String
    var since: String?
    var used: Int?
    var limit: Int?
    /// 0.3.0: "worktree" 면 작업본 팀장 동시 상한(runLimit.scope).
    var scope: String?

    func label(now: Date = Date()) -> String? {
        waitReasonLabel(reason, since: since, used: used, limit: limit, scope: scope, now: now)
    }

    static func lines(_ message: Message, target: Member?) -> [Self] {
        // A later wake must not relabel an already sent/received or failed message as still waiting.
        guard message.mine, !["sent", "delivered", "failed"].contains(message.delivery ?? "") else { return [] }
        let pending = ["queued", "held", "delivering"].contains(message.delivery ?? "")
        var lines = (message.deliveryInfo ?? []).filter { info in
            target.map { $0.id.utf8.elementsEqual(info.memberId.utf8) } ?? true
        }.compactMap { info -> Self? in
            guard let reason = info.waitReason, !reason.isEmpty else { return nil }
            return Self(reason: reason, since: info.waitingSince, used: info.runLimit?.used, limit: info.runLimit?.limit, scope: info.runLimit?.scope)
        }
        if pending, let phase = target?.lifecycleState?.phase, ["starting", "starting_unknown", "reconnecting"].contains(phase),
           !lines.contains(where: { $0.reason == "waking" }) {
            lines.append(Self(reason: "waking"))
        }
        return lines
    }
}

func chatReportFileIDs(_ message: Message) -> [String] {
    var seen = Set<Data>()
    return (message.fileIds + (message.fileId.map { [$0] } ?? [])).filter {
        !$0.isEmpty && seen.insert(Data($0.utf8)).inserted
    }
}

func chatReportCorrections(_ message: Message) -> [(title: String, messageID: String)] {
    var links: [(title: String, messageID: String)] = []
    if let id = message.supersededBy, !id.isEmpty, !id.utf8.elementsEqual(message.id.utf8) {
        links.append((String(localized: "정정됨 · 최신 보고 보기"), id))
    }
    if let id = message.supersedes, !id.isEmpty, !id.utf8.elementsEqual(message.id.utf8) {
        links.append((String(localized: "앞 보고 정정"), id))
    }
    return links
}

/// Recipient facts derived from the store and the shared composer target.
@MainActor private struct ChatScope {
    let store: AppStore
    let router: Router

    var lead: Member? { store.members.first { $0.kind == "conductor" || $0.kind == "root" } }
    var workers: [Member] { store.members.filter { $0.kind == "worker" } }
    /// 0.3.0: 켜진 비서 모드. nil 이면 이 화면은 지금 그대로다.
    var mode: ProjectSecretary? { store.projectSecretary }
    /// 0.3.0: 팀 소식 칸의 PM. 모드가 꺼졌으면 nil.
    var pm: Member? { store.secretaryPMID.flatMap { id in store.members.first { $0.id == id } } }
    /// The member a message with no target goes to: the lead, or (0.3.0 비서 모드) the 비서.
    var front: Member? { store.frontMember }
    /// nil (or the lead's own id) = the project conversation with the lead.
    /// 0.3.0 비서 모드: nil (or the 비서's id) = the 비서 conversation (대표 대화). The PM's id is the 팀 소식 thread.
    var isProjectThread: Bool {
        // 쪽 기록 범위와 같은 규칙(ChatHistoryKey.normalizedScope)이라 칸과 기록이 어긋나지 않는다.
        if mode != nil { return historyScope == .owner }
        return router.chatTarget == nil || router.chatTarget == lead?.id
    }
    /// 0.3.0: 팀 소식 칸(PM·팀장의 글). 입력칸은 접혀 있고 'PM에게 직접 말하기'로 편다.
    var isTeamThread: Bool { store.isTeamTarget(router.chatTarget) }
    var recipient: Member? {
        guard !isProjectThread, !isTeamThread, let id = router.chatTarget else { return nil }
        return store.members.first { $0.id == id }
    }
    var currentMember: Member? { isProjectThread ? front : isTeamThread ? pm : recipient }
    var missingTarget: Bool { !isProjectThread && !isTeamThread && recipient == nil }
    var leadTitle: String { lead.map { rankName($0.kind) } ?? String(localized: "총괄") }
    /// The all-messages thread: "본사 대화" on HQ, "프로젝트 대화" elsewhere. 0.3.0 비서 모드: the 비서's thread, "비서".
    var threadTitle: String {
        if mode != nil { return SecretaryCharacter.name }
        return store.projectIsHq == true ? String(localized: "본사 대화") : String(localized: "프로젝트 대화")
    }
    var threadKey: String { DraftStore.key(project: store.selectedProjectID, target: isProjectThread ? nil : router.chatTarget) }
    /// 0.3.0: 이 칸의 쪽 기록 범위(모드가 꺼졌으면 지금 그대로 project·member).
    var historyScope: MessageScope {
        ChatHistoryKey.normalizedScope(targetMemberID: router.chatTarget, members: store.members, secretary: mode)
    }

    /// Project thread = everything; a member thread = their reports and what I sent them.
    /// 0.3.0 비서 모드: the 비서 thread = 대표 대화 (no channel), 팀 소식 = channel 'team'.
    var messages: [Message] {
        if mode != nil {
            let scope = historyScope
            return store.messages.filter { scope.includes($0) }
        }
        guard !isProjectThread, let id = router.chatTarget else { return store.messages }
        return store.messages.filter { $0.memberId == id || $0.targetMemberId == id }
    }

    func isSelected(_ member: Member?) -> Bool {
        guard let member else { return isProjectThread }
        return router.chatTarget == member.id
    }
    /// 방금 받은(서버가 접수한) 내 글이 이 칸에 놓이는가: 그 글을 따라 맨 아래로 간다. 모드가 꺼졌으면 지금 그대로
    /// (프로젝트 대화는 모든 글, 그 밖은 같은 받는 이). 0.3.0 비서 모드에서는 서버의 채널과 같은 규칙이다: 받는 이 없음·비서는 대표 대화,
    /// PM·팀장을 고른 비상구 글은 channel 'team' 이라 팀 소식이고, 팀장에게 보낸 것은 그 팀장 칸에도 놓인다.
    func showsSent(to target: String?) -> Bool {
        guard let mode else { return isProjectThread || target == router.chatTarget }
        return ChatHistoryKey.sent(to: target, shows: historyScope, members: store.members, secretary: mode)
    }
    /// 0.3.0: 팀 소식 줄의 읽어 주기: '팀 소식, PM 대기, …'.
    func teamAccessibilityText(problem: String?, draft: Bool) -> String {
        var parts = [SecretaryText.teamNews]
        if let pm { parts.append("\(store.rankTitle(pm)) \(MemberStatusInfo(pm).label)") }
        if problem == "failed" { parts.append(String(localized: "전달 실패한 글 있음")) } else if problem == "held" { parts.append(String(localized: "보류된 전달 있음")) }
        if draft { parts.append(String(localized: "쓰던 글 있음")) }
        return parts.joined(separator: ", ")
    }

    /// Target key ("chief" for the project conversation) → "failed" / "held", only while that is my latest message there.
    var deliveryProblems: [String: String] {
        var map: [String: String] = [:]
        for message in unresolvedDeliveries(store.messages, status: "held") { map[message.targetMemberId ?? "chief"] = "held" }
        for message in unresolvedDeliveries(store.messages, status: "failed") { map[message.targetMemberId ?? "chief"] = "failed" }
        return map
    }
    var unresolvedIDs: Set<String> {
        Set((unresolvedDeliveries(store.messages, status: "failed") + unresolvedDeliveries(store.messages, status: "held")).map(\.id))
    }

    /// What sending to this member will do right now, with the one action that unblocks it. Short on purpose: the
    /// full reason is the tooltip, the member detail and the status explanation. 잠듦 / 안 보임 need no note (sending
    /// wakes or reopens the session; the status badge's tooltip says so).
    func note(for member: Member, wide: Bool) -> ChatNote? {
        let router = router
        let id = member.id
        let detailTitle = member.kind == "worker" ? String(localized: "팀원 보기") : String(localized: "\(store.rankTitle(member)) 보기")
        if MemberStatusInfo.isUncertain(member) {
            let info = MemberStatusInfo(member)
            return ChatNote(tone: info.tone, icon: info.icon, text: info.label,
                            actionTitle: wide ? nil : detailTitle, action: wide ? nil : { router.openMember(id) })
        }
        if MemberStatusInfo(member).tone == .approval {
            return ChatNote(tone: .approval, icon: "hand.raised.fill",
                            text: String(localized: "승인 창 앞 · 처리할 때까지 보낸 글은 보류됩니다"),
                            actionTitle: String(localized: "터미널 열기"), action: { router.openTerminal(id) })
        }
        if member.status == "error" {
            let error = member.lastError?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return ChatNote(tone: .danger, icon: "exclamationmark.triangle.fill",
                            text: error.isEmpty ? String(localized: "오류 · 일을 시작하거나 이어 가다 실패했습니다") : String(localized: "오류: \(friendlyError(error, code: member.errorTextCode))"),
                            actionTitle: wide ? nil : detailTitle, action: wide ? nil : { router.openMember(id) })
        }
        if let backend = member.backend, backend != "core" {
            return ChatNote(tone: .attention, icon: "arrow.triangle.2.circlepath",
                            text: String(localized: "이전 실행기 세션 · 새 세션으로 이어가야 합니다"),
                            actionTitle: wide ? nil : detailTitle, action: wide ? nil : { router.openMember(id) })
        }
        if member.origin == "manual" {
            return ChatNote(tone: .neutral, icon: "terminal",
                            text: String(localized: "직접 띄운 세션 · 그 세션이 wait를 부를 때 전달됩니다"))
        }
        if member.status == "waiting" {
            let open = newestFirst(store.decisions.filter { $0.status == "open" && $0.memberId == id })
            let decisionID = open.first?.id
            return ChatNote(tone: .attention, icon: "hourglass",
                            text: open.isEmpty ? String(localized: "답을 기다리는 결재가 있습니다") : String(localized: "답하지 않은 결재 \(open.count)건"),
                            actionTitle: String(localized: "결재함으로"), action: { if let decisionID { router.openDecision(decisionID) } else { router.go(.inbox) } })
        }
        return nil
    }

    /// The composer footer already shows the connection detail; this adds the way out for a stopped runner.
    var runnerOffNote: ChatNote? {
        guard let connection = store.projectConnection, !connection.ok, connection.reason == "runner_off" else { return nil }
        let router = router
        return ChatNote(tone: .attention, icon: "power",
                        text: mode != nil ? String(localized: "비서가 꺼져 있어 지금은 보낼 수 없습니다 · 쓰던 글은 남아 있습니다")
                            : String(localized: "총괄이 꺼져 있어 지금은 보낼 수 없습니다 · 쓰던 글은 남아 있습니다"),
                        actionTitle: String(localized: "팀 화면으로"), action: { router.go(.team) })
    }

    func accessibilityText(_ member: Member?, problem: String?, draft: Bool) -> String {
        var parts = [member?.name ?? threadTitle]
        if let member {
            parts.append(MemberStatusInfo(member).label)
        } else if mode != nil {
            // 0.3.0: 줄 이름이 이미 '비서'다.
            if let front { parts.append(MemberStatusInfo(front).label) }
        } else if let lead {
            parts.append("\(rankName(lead.kind)) \(MemberStatusInfo(lead).label)")
        }
        if problem == "failed" { parts.append(String(localized: "전달 실패한 글 있음")) } else if problem == "held" { parts.append(String(localized: "보류된 전달 있음")) }
        if draft { parts.append(String(localized: "쓰던 글 있음")) }
        return parts.joined(separator: ", ")
    }
}

private struct ChatNote {
    let tone: Tone
    let icon: String
    let text: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var actionColor: Color { tone == .neutral || tone == .dim ? CE.accent : tone.color }
}

/// Wide header: the note inline as a tinted capsule. Single line (truncates; full text on hover and to VoiceOver),
/// so the header's height never depends on its width.
private struct ChatNoteCapsule: View {
    let note: ChatNote
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: note.icon).foregroundStyle(note.tone.color)
            Text(note.text).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.tail)
            if let title = note.actionTitle, let action = note.action {
                Button(title, action: action)
                    .buttonStyle(.plain)
                    .font(CEFont.meta.weight(.semibold))
                    .foregroundStyle(note.actionColor)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .font(CEFont.meta)
        .padding(.horizontal, 10)
        .frame(height: 26)
        .background(note.tone.color.opacity(0.1), in: CECapsule())
        .overlay { if !CE.borderless { CECapsule().strokeBorder(note.tone.color.opacity(0.22)) } }
        .help(note.text)
    }
}

/// iPhone: the note as a tinted strip under the chips. At most two lines (it sits outside the scroll view).
private struct ChatNoteStrip: View {
    let note: ChatNote
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: CESpace.s) {
            Image(systemName: note.icon).foregroundStyle(note.tone.color)
            Text(note.text).foregroundStyle(CE.ink2)
                .lineLimit(2)
                .lineSpacing(CELeading.meta)
                .help(note.text)
            Spacer(minLength: 6)
            if let title = note.actionTitle, let action = note.action {
                Button(title, action: action)
                    .buttonStyle(.plain)
                    .font(CEFont.meta.weight(.semibold))
                    .foregroundStyle(note.actionColor)
                    .padding(.vertical, isMac ? 0 : 6)
                    .contentShape(Rectangle())
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
        .font(CEFont.meta)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(note.tone.color.opacity(0.1), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
        .overlay { if !CE.borderless { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).strokeBorder(note.tone.color.opacity(0.22)) } }
    }
}

/// Web .th-link: rounded chip with a chevron (13.5 / 600 at 1.35, padding 6 12 6 14, radius 12); the open-decision
/// chip is the violet one. 36 tall on Mac (the web chip step), 44 on iPhone.
struct ChatJumpChip: View {
    let title: String
    var prominent = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).lineLimit(2).ceLineHeight(13.5, 1.35)
                Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)).opacity(0.6)
            }
            .font(ChatFont.chip)
            .padding(.leading, 14).padding(.trailing, 12).padding(.vertical, 6)
            .frame(minHeight: isMac ? 36 : 44)
        }
        .buttonStyle(ChatJumpStyle(prominent: prominent))
    }
}

struct ChatJumpStyle: ButtonStyle {
    var prominent = false
    func makeBody(configuration: Configuration) -> some View {
        ChatJumpBody(label: configuration.label, pressed: configuration.isPressed, prominent: prominent)
    }
}

struct ChatJumpBody<Label: View>: View {
    let label: Label
    let pressed: Bool
    let prominent: Bool
    @State private var hovering = false
    /// Web: white .07 → .13 on hover; the open one violet .34 → .48. 120ms linear.
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        let fill = prominent ? (pressed ? 0.54 : hovering ? 0.48 : 0.34) : (pressed ? 0.17 : hovering ? 0.13 : 0.07)
        label
            .contentShape(shape)
            .foregroundStyle(prominent && CE.borderless ? CE.onAccent : CE.ink)
            .background(prominent ? CE.borderless ? CE.accentFill.opacity(pressed ? 0.8 : 1) : CE.violet.opacity(fill) : CE.wash.opacity(fill), in: shape)
            .overlay { if !CE.borderless { shape.strokeBorder(prominent ? CE.violet.opacity(0.8) : CE.wash.opacity(0.1)) } }
            .animation(.linear(duration: 0.12), value: hovering)
            .onHover { hovering = $0 }
    }
}

/// Small text action in my bubble's footer ("터미널 열기", "팀원 보기"), same as "다시 보내기" (web .th-retry).
private struct ChatFooterLink: View {
    let title: String
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).underline()
                .font(ChatFont.footerAction)
                .foregroundStyle(CE.ink)
                .padding(.horizontal, 4)
                .frame(minHeight: isMac ? 24 : nil)
                .quietHitArea()
        }
        .buttonStyle(.plain)
        .fixedSize()
    }
}

/// Web `.pj[aria-current]`: violet gradient (.32 → .2) with a bright top edge; otherwise a plain white fill.
private struct ChatSelectionFill<S: InsettableShape>: View {
    let shape: S
    let selected: Bool
    var rest: Double = 0
    var body: some View {
        if selected && !CE.isStandard {
            ThemedSelection(shape: shape)
        } else if selected {
            shape
                .fill(LinearGradient(colors: [CE.violet.opacity(0.34), CE.violet.opacity(0.2)], startPoint: .top, endPoint: .bottom))
                .overlay { shape.strokeBorder(ChatPalette.selectionRim, lineWidth: 1) }
        } else if rest > 0 {
            shape.fill(CE.wash.opacity(rest))
        } else {
            Color.clear
        }
    }
}

/// What a delivery label means, on tap (popover on every device) — never a standing line in the thread. A short
/// paragraph that is read, so 13 at 1.5 rather than a meta line.
private struct ChatDeliveryExplanation: View {
    let info: DeliveryInfo
    let note: String?
    let color: Color
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(info.label).font(CEFont.rowTitle).foregroundStyle(color)
            if let note { Text(note).font(CEFont.secondary).foregroundStyle(CE.ink).ceLineHeight(13, 1.5) }
            if !info.explanation.isEmpty {
                Text(info.explanation).font(CEFont.secondary).foregroundStyle(CE.ink2).ceLineHeight(13, 1.5)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(width: 280, alignment: .leading)
        .padding(16)
        .presentationCompactAdaptation(.popover)
    }
}

private struct ChatDraftMark: View {
    var body: some View {
        Image(systemName: "pencil")
            .font(.ceSystem(size: 9, weight: .bold))
            .foregroundStyle(CE.ink3)
            .help("쓰던 글이 있습니다")
            .accessibilityLabel("쓰던 글 있음")
    }
}

private struct ChatProblemMark: View {
    let kind: String
    var body: some View {
        let failed = kind == "failed"
        Image(systemName: failed ? "exclamationmark.circle.fill" : "pause.circle.fill")
            .font(.ceSystem(size: 12))
            .foregroundStyle(failed ? CE.danger : CE.warn)
            .help(failed ? "전달 실패한 글이 있습니다" : "보류된 전달이 있습니다")
            .accessibilityLabel(failed ? "전달 실패한 글 있음" : "보류된 전달 있음")
    }
}

/// Short single-paragraph messages hug their text (bubble width follows content); structured ones use MarkdownText.
/// Both read as the web .md in my bubble: 15 at 1.65 (Dynamic Type on iPhone, like MarkdownText).
struct ChatBodyText: View {
    let text: String
    /// 0.3.4: iPhone 비서 칸은 비서 말풍선과 같은 글(16 / 1.4).
    var messenger = false
    @ScaledMetric(relativeTo: .subheadline) private var webSize: CGFloat = 15
    @ScaledMetric(relativeTo: .subheadline) private var messengerSize: CGFloat = ChatBubbleMetrics.textSize
    private var size: CGFloat { messenger ? messengerSize : webSize }
    private var lineHeight: CGFloat { messenger ? ChatBubbleMetrics.lineHeight : 1.65 }
    var body: some View {
        if Self.isStructured(text) {
            MarkdownText(text: text, size: messenger ? ChatBubbleMetrics.textSize : 15, lineHeight: lineHeight).environment(\.markdownOnAccent, true).environment(\.markdownSelectable, !messenger)
        } else {
            Text(Self.inline(text))
                .font(.ceSystem(size: size))
                .lineSpacing(CELeading.spacing(size, lineHeight))
                .fixedSize(horizontal: false, vertical: true)
                .chatSelectable(!messenger)
                .modifier(LocalFilePresentation())
        }
    }
    static func isStructured(_ text: String) -> Bool {
        for raw in text.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("```") || line.hasPrefix("# ") || line.hasPrefix("## ") || line.hasPrefix("### ")
                || line.hasPrefix("- ") || line.hasPrefix("* ") || line.hasPrefix("• ") { return true }
            if let dot = line.firstIndex(of: "."), !line[..<dot].isEmpty, line[..<dot].allSatisfy(\.isNumber),
               line[line.index(after: dot)...].hasPrefix(" ") { return true }
        }
        return false
    }
    /// Inline markdown on the violet bubble: `code` sits on a dark chip (web .th-mine .md code rgb(9 7 19 / .35)),
    /// since the shared faint white chip disappears on violet.
    static func inline(_ value: String) -> AttributedString {
        var result = markdownInline(value)
        for run in result.runs where run.inlinePresentationIntent?.contains(.code) == true {
            result[run.range].backgroundColor = ChatPalette.bubbleCode
            if run.link == nil { result[run.range].foregroundColor = CE.palette.onOwnerBubble }
        }
        return result
    }
}

/// Web thread colours that are not foundation tokens.
/// The theme supplies these (`ThemePalette.ownerBubble` …); the default theme's values are the web's below.
enum ChatPalette {
    /// .th-mine background rgb(72 50 176 / .9).
    static var bubble: Color { CE.palette.ownerBubble }
    /// The "<이름>에게" line on my bubble (#DAD2FF).
    static var bubbleTo: Color { CE.palette.ownerMuted }
    static var bubbleLink: Color { CE.isStandard ? Color(hex: 0xE6DFFF) : CE.palette.onOwnerBubble }
    /// .th-mine .md code background rgb(9 7 19 / .35).
    static var bubbleCode: Color { CE.style.id == .clean ? CE.style.dark ? Color.white.opacity(0.14) : Color.black.opacity(0.08) : CE.palette.ownerCode }
    /// .th-card background rgb(15 11 32 / .72): a dark plate, not glass (hundreds of rows scroll).
    static var cardFill: Color { CE.palette.leadBubble }
    /// Bright top edge + faint ring (inset 0 1px .5px -.5px white .4, inset 0 0 0 1px white .07).
    static let bubbleRim = LinearGradient(stops: [
        .init(color: CE.wash.opacity(0.4), location: 0),
        .init(color: CE.wash.opacity(0.08), location: 0.22),
        .init(color: CE.wash.opacity(0.07), location: 1),
    ], startPoint: .top, endPoint: .bottom)
    static let selectionRim = LinearGradient(stops: [
        .init(color: CE.wash.opacity(0.42), location: 0),
        .init(color: CE.wash.opacity(0.06), location: 0.3),
        .init(color: CE.wash.opacity(0.05), location: 1),
    ], startPoint: .top, endPoint: .bottom)
    /// .th-system background rgb(15 11 32 / .66).
    static var systemFill: Color { CE.isStandard ? Color(red: 15 / 255, green: 11 / 255, blue: 32 / 255).opacity(0.66) : CE.chipBg }
}

private enum ChatBubbleShape {
    /// 0.3.4 iPhone 비서 칸: 네 모서리가 둥글다.
    static var messenger: UnevenRoundedRectangle {
        let r = CE.style.isStandard ? ChatBubbleMetrics.radius : CE.style.bubbleRadius
        return UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: r, bottomTrailingRadius: r, topTrailingRadius: r, style: .continuous)
    }
    /// Web radius 18 18 5 18: the tail corner points at the sender (bottom right). Themes: their bubble radius; the flat
    /// style (작업대) is a block with the theme's small corner.
    static var shape: UnevenRoundedRectangle {
        let style = CE.style
        let r = style.isStandard ? 18 : style.bubble == .flat ? style.controlRadius : style.bubbleRadius
        let tail = style.isStandard ? 5 : min(5, r)
        return UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: r, bottomTrailingRadius: tail, topTrailingRadius: r, style: .continuous)
    }
}

enum ChatFont {
    #if os(macOS)
    static var cardTitle: Font { CEFont.heading(15.5) }
    static var who: Font { .ceSystem(size: 13.5, weight: .semibold) }
    static var chip: Font { .ceSystem(size: 13.5, weight: .semibold) }
    static var bubbleTo: Font { .ceSystem(size: 12.5, weight: .semibold) }
    static var emptyTitle: Font { .ceSystem(size: 16, weight: .semibold) }
    static var emptyBody: Font { .ceSystem(size: 14) }
    /// .th-retry 13 / 600.
    static var footerAction: Font { .ceSystem(size: 13, weight: .semibold) }
    /// .atv-file 13.5, name 550.
    static var fileName: Font { .ceSystem(size: 13.5, weight: .medium) }
    #else
    static var cardTitle: Font { .callout.weight(.semibold) }
    static var who: Font { .footnote.weight(.semibold) }
    static var chip: Font { .footnote.weight(.semibold) }
    static var bubbleTo: Font { .caption.weight(.semibold) }
    static var emptyTitle: Font { .callout.weight(.semibold) }
    static var emptyBody: Font { .subheadline }
    static var footerAction: Font { .footnote.weight(.semibold) }
    static var fileName: Font { .footnote.weight(.medium) }
    #endif
}

/// Web .th-card: radius 18, a dark plate rgb(15 11 32 / .72) with a 1pt white .08 ring and a half-point white .42
/// highlight along the top edge. No glass, rim gradient or blurred shadow: hundreds of these scroll.
/// Reduce Transparency: the solid plate.
private struct ChatCardSurface: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CE.isStandard ? CERadius.card : CE.style.bubbleRadius, style: .continuous)
        if !CE.isStandard {
            ChatThemedCard(content: content, shape: shape)
        } else if reduceTransparency {
            content.background(CE.plateSolid, in: shape).overlay { shape.strokeBorder(CE.lineStrong) }
        } else {
            content
                .background(ChatPalette.cardFill, in: shape)
                .overlay {
                    ZStack {
                        shape.strokeBorder(CE.wash.opacity(0.08), lineWidth: 1)
                        shape.strokeBorder(CE.wash.opacity(0.42), lineWidth: 0.5)
                            .mask(alignment: .top) {
                                LinearGradient(colors: [.white, CE.wash.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 8)
                            }
                    }
                    .allowsHitTesting(false)
                }
        }
    }
}

extension View {
    /// Mac: right-click a bubble or card to copy its text without drag-selecting a long report; the full date is
    /// the last (inert) line. iPhone keeps the text's own long-press selection.
    @ViewBuilder func chatMessageMenu(_ message: Message) -> some View {
        #if os(macOS)
        self.contextMenu {
            if !message.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button("본문 복사") { chatCopy(message.body) }
            }
            if !message.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button("제목 복사") { chatCopy(message.title) }
            }
            if let date = parseISODate(message.at) {
                Divider()
                Text(koDateTime(date))
            }
        }
        #else
        self
        #endif
    }

    /// 0.3.4: iPhone 비서 대화의 말풍선을 길게 누르면 시스템 메뉴(복사·공유·보낸 때). 말풍선 모양 그대로 떠오른다.
    @ViewBuilder func messengerMenu<S: Shape>(_ message: Message, text: String, shape: S, active: Bool) -> some View {
        #if os(iOS)
        if active {
            contentShape(.contextMenuPreview, shape).contextMenu {
                if let date = parseISODate(message.at) { Section(koDateTime(date)) { messengerActions(text) } } else { messengerActions(text) }
            }
        } else { self }
        #else
        self
        #endif
    }
    #if os(iOS)
    @ViewBuilder private func messengerActions(_ text: String) -> some View {
        if !text.isEmpty {
            Button { chatCopy(text) } label: { Label("복사", systemImage: "doc.on.doc") }
            ShareLink(item: text) { Label("공유", systemImage: "square.and.arrow.up") }
        }
    }
    #endif

    /// 글을 끌어 고를 수 있게 할까. 메신저 말풍선은 길게 누르기를 메뉴가 쓴다.
    @ViewBuilder func chatSelectable(_ on: Bool) -> some View {
        if on { textSelection(.enabled) } else { textSelection(.disabled) }
    }
}

@MainActor func chatCopy(_ text: String) {
    #if os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #else
    UIPasteboard.general.string = text
    #endif
}

// MARK: - Attachments (web .atv)

/// Web .atv: 208×148 image thumbnails and file chips in one wrapping row, 8 apart. A fixed thumbnail size, so nothing
/// below moves while an image loads. `onBubble` keeps the chip text readable on my violet bubble.
/// 글·카드에 붙은 첨부 묶음. 대화 글·보고 카드, 그리고 결재된 카드의 답 첨부(0.2.7)가 같이 쓴다.
struct ChatAttachments: View {
    let items: [Attachment]
    var onBubble = false
    var body: some View {
        TeamWrapLayout(spacing: 8, lineSpacing: 8) {
            ForEach(items) { ChatAttachmentItem(attachment: $0, onBubble: onBubble) }
        }
    }
}

/// One attachment. Loads only through the connected daemon (the API client sends the access code); opens in Quick
/// Look. The name is the tooltip and the accessibility label; share and 텍스트 보기 are in the context menu.
private struct ChatAttachmentItem: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    var onBubble = false
    @State private var data: Data?
    @State private var fileURL: URL?
    /// 받아 둔 원본. 공용 캐시가 같은 첨부를 다시 내려받지 않게 하고, 놓으면 임시 파일도 지워진다.
    @State private var resource: FileResource?
    @State private var image: Image?
    @State private var loading = false
    @State private var error: String?
    @State private var showText = false
    @State private var quickLook: URL?
    @State private var hovering = false

    private static let thumbSize = CGSize(width: 208, height: 148)
    private var displayName: String { attachment.name.isEmpty ? String(localized: "이름 없는 첨부") : attachment.name }
    private var isTextual: Bool { attachment.mime.hasPrefix("text/") || attachment.mime.contains("json") }
    private var sizeText: String { chatFileSize(attachment.size) }

    var body: some View {
        Group {
            if attachment.isImage { thumbnail } else { fileChip }
        }
        .quickLookPreview($quickLook)
        .task(id: attachment.id) { if attachment.isImage { await load() } }
    }

    // MARK: Image (web .atv-thumb)

    private var thumbnail: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        return Button {
            if let fileURL { quickLook = fileURL } else { Task { await load() } }
        } label: {
            ZStack {
                CE.bgDeep.opacity(0.5)
                if let image {
                    image.resizable().scaledToFill()
                        .frame(width: Self.thumbSize.width, height: Self.thumbSize.height)
                        .clipped()
                } else if loading {
                    ProgressView().controlSize(.small)
                } else if let error {
                    VStack(spacing: 4) {
                        Image(systemName: "photo").foregroundStyle(CE.ink3)
                        Text(error).font(CEFont.caption).foregroundStyle(CE.ink2)
                            .multilineTextAlignment(.center).lineLimit(3).lineSpacing(2)
                        if store.api != nil {
                            Text("눌러서 다시 불러오기").font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.ink)
                        }
                    }
                    .padding(10)
                } else if resource != nil {
                    VStack(spacing: 4) {
                        Image(systemName: "photo").foregroundStyle(CE.ink3)
                        Text("여기서 그릴 수 없는 형식 · 눌러서 열기").font(CEFont.caption).foregroundStyle(CE.ink2)
                            .multilineTextAlignment(.center).lineSpacing(2)
                    }
                    .padding(10)
                }
            }
            .frame(width: Self.thumbSize.width, height: Self.thumbSize.height)
            .clipShape(shape)
            .overlay { shape.strokeBorder(CE.wash.opacity(hovering ? 0.28 : 0.1), lineWidth: 1) }
            .contentShape(shape)
            .animation(.linear(duration: 0.12), value: hovering)
        }
        .buttonStyle(.plain)
        .disabled(loading)
        .onHover { hovering = $0 }
        .help(fileURL == nil ? displayName : String(localized: "\(displayName) · 크게 보기"))
        .accessibilityLabel(fileURL == nil ? "\(displayName) 불러오기" : "\(displayName) 크게 보기")
        .contextMenu {
            if let fileURL {
                Button("크게 보기") { quickLook = fileURL }
                ShareLink("공유·저장", item: fileURL)
            }
        }
    }

    // MARK: Other files (web .atv-file)

    /// 13.5 at 1.35, padding 6 14, radius 12, white .07 (hover .13) with a white .1 ring; name 550, size 12.5 ink-2.
    private var fileChip: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        return VStack(alignment: .leading, spacing: 6) {
            Button { openFile() } label: {
                HStack(spacing: 10) {
                    Group {
                        if loading { ProgressView().controlSize(.mini) }
                        else { Image(systemName: fileKindIcon(chatAttachmentKind(attachment))).font(.ceSystem(size: 13)) }
                    }
                    .foregroundStyle(onBubble ? ChatPalette.bubbleTo : CE.ink2)
                    .frame(width: 16)
                    Text(displayName).font(ChatFont.fileName)
                        .foregroundStyle(onBubble ? CE.palette.onOwnerBubble : CE.ink)
                        .lineLimit(1).truncationMode(.middle)
                    Text(sizeText).font(CEFont.meta).monospacedDigit()
                        .foregroundStyle(onBubble ? ChatPalette.bubbleTo : CE.ink2)
                        .fixedSize()
                }
                .padding(.horizontal, 14).padding(.vertical, 6)
                .frame(minHeight: isMac ? 36 : 44)
                .background(CE.wash.opacity(hovering ? 0.13 : 0.07), in: shape)
                .overlay { shape.strokeBorder(CE.wash.opacity(0.1), lineWidth: 1) }
                .contentShape(shape)
                .animation(.linear(duration: 0.12), value: hovering)
            }
            .buttonStyle(.plain)
            .disabled(loading)
            .onHover { hovering = $0 }
            .help("\(displayName) · 원본을 받아 미리 봅니다")
            .accessibilityLabel("\(displayName) 열기")
            .accessibilityValue(sizeText)
            .contextMenu {
                Button("열기") { openFile() }
                if isTextual {
                    Button(showText ? "텍스트 접기" : "텍스트 보기") {
                        if data == nil { Task { await load(); showText = data != nil } } else { showText.toggle() }
                    }
                }
                if let fileURL { ShareLink("공유·저장", item: fileURL) }
            }
            if showText, let data, let content = String(data: data, encoding: .utf8) {
                Text(String(content.prefix(100_000)))
                    .font(CEFont.mono).foregroundStyle(onBubble ? CE.palette.onOwnerBubble : CE.ink2)
                    .lineSpacing(CELeading.spacing(12.5, 1.55))
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .background(onBubble ? ChatPalette.bubbleCode : CE.bgDeep.opacity(0.5),
                                in: RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous))
            }
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(CEFont.caption).foregroundStyle(onBubble ? ChatPalette.bubbleTo : CE.attention)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 320, alignment: .leading)
            }
        }
    }

    private func openFile() {
        if let fileURL { quickLook = fileURL; return }
        Task {
            await load()
            if let fileURL { quickLook = fileURL }
        }
    }

    // MARK: Loading (authenticated, same origin only)

    private func load() async {
        guard resource == nil, !loading else { return }
        guard let api = store.api else {
            error = String(localized: "서버 연결 후 원본을 불러올 수 있습니다.")
            return
        }
        loading = true; defer { loading = false }
        do {
            // 행이 다시 만들어질 때마다 원본을 새로 받아 새 임시 폴더에 쌓지 않도록, 한도가 있는 공용 캐시를 쓴다.
            let loaded = try await FileResources.attachment(attachment, api: api)
            // A thumbnail only needs ~2× its 208×148 box: decode small (off the main thread) so a thread of screenshots stays light.
            if attachment.isImage { image = await PreviewImages.image(loaded, maxPixel: 720).map { Image(decorative: $0, scale: 1) } }
            // 원본 바이트는 글자로 펼쳐 볼 파일만 쥔다. 그림은 캐시의 파일과 축소본만 쓴다.
            if isTextual { data = try loaded.read() }
            resource = loaded; fileURL = loaded.url; error = nil
        } catch { self.error = friendlyLoadError(error, what: "첨부", verb: "받지") }
    }
}

/// The server's file kind for an attachment's icon (images are drawn as thumbnails, so never asked here).
private func chatAttachmentKind(_ attachment: Attachment) -> String {
    let ext = (attachment.name as NSString).pathExtension.lowercased()
    let mime = attachment.mime.lowercased()
    if ["md", "markdown"].contains(ext) { return "document" }
    if ["html", "htm"].contains(ext) || mime == "text/html" { return "artifact" }
    if ext == "pdf" || mime == "application/pdf" { return "pdf" }
    if ["csv", "tsv"].contains(ext) || mime == "text/csv" || mime == "text/tab-separated-values" { return "table" }
    if ["mp4", "mov", "webm", "m4v", "mkv", "avi"].contains(ext) || mime.hasPrefix("video/") { return "video" }
    if ["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"].contains(ext) || mime.hasPrefix("audio/") { return "audio" }
    if mime.hasPrefix("text/") || mime.contains("json") { return "code" }
    return "file"
}

/// Web formatBytes: "512 B", "48 KB", "2.3 MB".
private func chatFileSize(_ size: Int) -> String {
    if size < 1024 { return "\(size) B" }
    if size < 1024 * 1024 { return "\(Int((Double(size) / 1024).rounded())) KB" }
    return String(format: "%.1f MB", Double(size) / (1024 * 1024))
}

/// Web delivery tones: 받음 ok, 보류 warn, 실패 danger, 전달 대기 / 보냄 muted.
private func chatDeliveryColor(_ delivery: String?) -> Color {
    switch delivery {
    case "delivered": CE.success
    case "held": CE.warn
    case "failed": CE.danger
    default: CE.ink2
    }
}

/// Link text for a report's decision (web decisionLinkText) and whether it is the open, highlighted one.
func chatDecisionLink(_ decision: Decision?) -> (title: String, open: Bool) {
    guard let decision else { return (String(localized: "결재함에서 보기"), false) }
    switch decision.status {
    case "open": return (String(localized: "결재함에서 답하기"), true)
    case "closed": return (String(localized: "닫힌 결재 보기"), false)
    default:
        let chosen = decision.hasItems ? decision.answerLabel : decision.options.first { $0.k == decision.choice }?.label
        let label = (chosen ?? decision.note)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (label.isEmpty ? String(localized: "답한 결재 보기") : String(localized: "답함: \(plainOneLine(label))"), false)
    }
}

@MainActor private func chatHasDraft(_ drafts: DraftStore, project: String?, target: String?) -> Bool {
    drafts.hasContent(for: DraftStore.key(project: project, target: target))
}

/// Z(0.2.6): who the reply line at the bottom of the thread names (a staff member by name, its rank when the name is empty).
func chatReplyName(_ member: Member) -> String {
    member.kind == "worker" ? (member.name.isEmpty ? rankName(member.kind) : member.name) : chatLeadLabel(member)
}

/// "결제 총괄" stays as is; a lead whose name does not say its rank gets it as a prefix ("총괄 하나"). The server names a lead in the
/// report language it had then ("X 총괄" / "X Lead", server/text.ts DEFAULT_NAMES), which can differ from the app language: a name
/// that says the rank in either language stays as is, so English never reads "Lead check 총괄" (nor Korean "총괄 check Lead").
func chatLeadLabel(_ lead: Member) -> String {
    let rank = rankName(lead.kind)
    if lead.name.isEmpty { return rank }
    // 0.3.0: 비서의 이름은 그대로 쓴다('<프로젝트> 비서'/'<Project> Assistant', server/text.ts secretaryName).
    let ranks = [rank] + (lead.kind == "conductor" ? ["총괄", "Lead"] : lead.kind == "root" ? ["본사 AI", "HQ AI"]
        : lead.kind == "secretary" ? ["비서", "Assistant"] : [])
    return ranks.contains { lead.name.contains($0) } ? lead.name : "\(rank) \(lead.name)"
}

/// The edge of my bubble: the default theme's lit rim; 말랑·서리 유리 none (the fill is the bubble); 작업대 an accent bar at the
/// leading edge of the block; 또렷 an accent ring.
private struct ChatOwnerBubbleEdge<S: InsettableShape>: View {
    let shape: S
    var body: some View {
        let style = CE.style
        Group {
            if style.isStandard {
                shape.strokeBorder(ChatPalette.bubbleRim, lineWidth: 1)
            } else if style.bubble == .flat {
                HStack(spacing: 0) {
                    Rectangle().fill(CE.accent).frame(width: 3)
                    Spacer(minLength: 0)
                }
                .clipShape(shape)
            } else if style.bubble == .outline {
                shape.strokeBorder(CE.accent, lineWidth: style.borderWidth)
            }
        }
        .allowsHitTesting(false)
    }
}

/// A report card in the themes other than the default, by the theme's message style:
/// - bubble (서리 유리, 말랑): the lead bubble colour; a line and soft shadow, or (flat 말랑) the colour alone;
/// - flat (작업대): no plate, a hairline across the top;
/// - outline (또렷): the lead bubble colour inside the theme's 2pt line.
struct ChatThemedCard<Content: View, S: InsettableShape>: View {
    let content: Content
    let shape: S
    var body: some View {
        let style = CE.style
        switch style.bubble {
        case .flat:
            content
                .overlay(alignment: .top) { Rectangle().fill(CE.line).frame(height: style.borderWidth) }
        case .outline:
            content
                .background(ChatPalette.cardFill, in: shape)
                .overlay { shape.strokeBorder(CE.line, lineWidth: style.borderWidth) }
        case .bubble:
            content
                .background(ChatPalette.cardFill, in: shape)
                .overlay { if style.elevation != .flat { shape.strokeBorder(CE.line, lineWidth: style.borderWidth) } }
                .background {
                    if style.elevation == .shadow {
                        shape.fill(ChatPalette.cardFill).shadow(color: CE.shadow.opacity(style.dark ? 0.4 : 0.08), radius: 10, y: 3)
                    }
                }
        }
    }
}
