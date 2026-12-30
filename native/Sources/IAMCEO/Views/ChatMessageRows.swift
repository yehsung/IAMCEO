import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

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
    /// 0.5.1: 이 글에 답장할 수 있다(ChatThread 가 정한다).
    var answerable = false
    var body: some View {
        if message.mine {
            if requestCards.isEmpty {
                ChatMineRow(message: message, isLatestProblem: isLatestProblem, showsTarget: showsTarget, hidesWaits: hidesWaits,
                            secretaryThread: secretaryThread, latestMine: latestMine, highlighted: highlighted, answerable: answerable)
            } else {
                // 비서가 따로 답하지 않은 요청: 요청을 만든 대표 글 아래에 붙인다.
                VStack(alignment: .leading, spacing: 6) {
                    ChatMineRow(message: message, isLatestProblem: isLatestProblem, showsTarget: showsTarget, hidesWaits: hidesWaits,
                                secretaryThread: secretaryThread, latestMine: latestMine, highlighted: highlighted, answerable: answerable)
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
                             highlighted: highlighted, answerable: answerable)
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
    /// 0.5.1: 메뉴에 '답장'을 둔다.
    var answerable = false
    @Environment(\.chatLook) private var look
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
        return SecretaryReply.receipt(message, name: store.isHqFront ? SecretaryCharacter.name : target.map(chatReplyName) ?? rankName("secretary"))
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
    private var messenger: Bool { secretaryThread && look.messenger }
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
            if CE.style.bubble != .flat { Spacer(minLength: isMac ? messenger ? 40 : 96 : messenger ? ChatBubbleMetrics.phoneMineInset : 40) }
            VStack(alignment: .trailing, spacing: 4) {
                if let scheduled = message.scheduled { ScheduledMark(message: message, scheduled: scheduled) }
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
            .frame(maxWidth: CE.style.bubble == .flat ? 720 : isMac && messenger ? look.maxWidth : 620, alignment: .trailing)
            if CE.style.bubble == .flat { Spacer(minLength: 0) }
        }
        // A footer with a reason line belongs to this bubble: keep clear air below it before the next message.
        .padding(.bottom, info != nil && (note != nil || !waits.isEmpty) || replyNote != nil ? 6 : 0)
    }

    /// Web .th-mine: gap 8, padding 10 15 11.
    private var bubble: some View {
        let shape = messenger ? ChatBubbleShape.messenger : ChatBubbleShape.shape
        return Group {
            // 0.5.1: 답장이면 원글을 위에 얹는다. 답장이 아닌 글은 예전 배치 그대로다.
            if let quote = message.quote {
                ChatReplyStack {
                    ChatReplyHead(quote: quote)
                    ChatReplyRule()
                    said
                }
            } else {
                said
            }
        }
        .foregroundStyle(CE.palette.onOwnerBubble)
        .tint(ChatPalette.bubbleLink)
        .padding(.horizontal, CESpace.scaled(messenger ? look.paddingHorizontal : 15))
        .padding(.top, CESpace.scaled(messenger ? look.paddingTop : 10)).padding(.bottom, CESpace.scaled(messenger ? look.paddingBottom : 11))
        .frame(maxWidth: CE.style.bubble == .flat ? .infinity : nil, alignment: .leading)
        .background(messenger ? store.secretaryCharacter?.bubble ?? ChatPalette.bubble : ChatPalette.bubble, in: shape)
        .overlay { if !messenger || (CE.style.bubble == .outline && !highlighted) { ChatOwnerBubbleEdge(shape: shape) } else if highlighted { shape.strokeBorder(CE.accent, lineWidth: 2).allowsHitTesting(false) } }
        .background { if !messenger, CE.style.elevation == .shadow { shape.fill(ChatPalette.bubble).shadow(color: CE.shadow.opacity(CE.style.dark ? 0.4 : 0.14), radius: 8, y: 3) } }
        .chatMessageMenu(message, reply: replyAction)
        .messengerMenu(message, text: message.body, shape: shape, active: messenger, reply: replyAction)
    }
    private var replyAction: (() -> Void)? {
        answerable ? { ChatReply.pick(message, store: store, router: router, reduceMotion: reduceMotion) } : nil
    }
    /// 받는 이, 쓴 글, 첨부.
    private var said: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let targetName {
                Text("\(targetName)에게").font(ChatFont.bubbleTo).foregroundStyle(ChatPalette.bubbleTo).lineLimit(1)
            }
            if !message.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                if let reply = ItemReplyQuote.parts(message.body) {
                    ItemReplyQuoteLine(name: reply.name, selectable: isMac || !messenger && replyAction == nil)
                    if !reply.body.isEmpty { ChatBodyText(text: reply.body, messenger: messenger) }
                } else {
                    ChatBodyText(text: message.body, messenger: messenger)
                }
            }
            if !message.attachments.isEmpty {
                ChatAttachments(items: message.attachments, onBubble: true, reply: replyAction)
            }
        }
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
                        if !store.isArchive, waits.contains(where: { $0.canSendNow(now: timeline.date) }) {
                            ChatSendNowButton(messageID: message.id).padding(.top, 4)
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
        .closesForNotification { explaining = false }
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
        .closesForNotification { explaining = false }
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
            Menu { cardMenu(reply: (author, replyTarget)) } label: { cardActionIcon("arrowshape.turn.up.left") } primaryAction: { answer(replyTarget) }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .help("\(store.displayName(author))에게 답하기 · 길게 누르면 복사")
            .accessibilityLabel("\(store.displayName(author))에게 답하기")
        } else if !isMac {
            Menu { cardMenu(reply: nil) } label: { cardActionIcon("ellipsis") }
                .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                .accessibilityLabel("복사")
        }
    }

    /// 팀 칸을 없앤 화면에서는 보는 칸을 바꾸지 않고 그 사람에게 바로 쓴다.
    private func answer(_ target: String?) {
        if store.roomsHidden, let target { router.writeDirectly(to: target); return }
        router.chatTarget = target
        router.focusComposer &+= 1
    }

    private func cardActionIcon(_ symbol: String) -> some View {
        Image(systemName: symbol).font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink2)
            .frame(width: isMac ? 22 : 32, height: isMac ? 22 : 32)
            .contentShape(Rectangle())
    }

    @ViewBuilder private func cardMenu(reply: (Member, String?)?) -> some View {
        if let reply {
            Button { answer(reply.1) } label: {
                Label("\(store.displayName(reply.0))에게 답하기", systemImage: "arrowshape.turn.up.left")
            }
        }
        if !message.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Button { copyToPasteboard(message.body) } label: { Label("본문 복사", systemImage: "doc.on.doc") }
        }
        if !message.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            Button { copyToPasteboard(message.title) } label: { Label("제목 복사", systemImage: "textformat") }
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
                    ChatJumpChip(title: correction.title) { router.openCorrection(correction.messageID) }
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
    /// 0.3.4: iPhone 비서 칸은 줄 없이 가운데 글자만(메시지 앱처럼).
    var plain = false
    var body: some View {
        if plain {
            // 고정폭 글꼴 대신 다른 작은 글과 같은 12, 숫자만 고정폭.
            Text(label).font(CE.macClean || !isMac ? CEFont.caption.monospacedDigit() : CEFont.tech(.caption2)).foregroundStyle(CE.ink3)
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

/// 떠나 있던 사이 온 글이 시작되는 자리. 날짜 줄과 같은 크기이고, 새 글이라는 것만 강조색으로 말한다.
struct ChatUnreadSeparator: View {
    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(CE.accent.opacity(0.35)).frame(height: 1)
            Text("여기부터 새 글").font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.accent).fixedSize()
            Rectangle().fill(CE.accent.opacity(0.35)).frame(height: 1)
        }
        .padding(.bottom, 2)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("여기부터 새 글")
        .accessibilityAddTraits(.isHeader)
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

/// Web delivery tones: 받음 ok, 보류 warn, 실패 danger, 전달 대기 / 보냄 muted.
func chatDeliveryColor(_ delivery: String?) -> Color {
    switch delivery {
    case "delivered": CE.success
    case "held": CE.warn
    case "failed": CE.danger
    default: CE.ink2
    }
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
