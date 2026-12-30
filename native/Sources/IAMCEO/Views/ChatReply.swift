import SwiftUI

// MARK: - 0.5.1 대화의 한 글에 답장하기
//
// 말풍선을 길게 눌러(Mac 은 오른쪽 클릭) '답장'을 고르면 입력칸 위에 띠가 서고(ChatReplyBand), 보낸 내 말풍선 안 윗부분에 누구의 어떤 글에 답했는지
// 보인다(ChatReplyHead). 그 부분을 누르면 원글로 간다. 관계는 원글의 id 하나로만 보내고(SendMessageRequest.replyToMessageId), 본문에는 아무것도
// 붙이지 않는다: 본문은 대표가 한 말이라 결재 근거와 기억이 그대로 쓴다. '이 항목으로 대화'(ItemReply)와는 다른 길이고, 한 입력칸에 함께 서지 않는다.

enum ChatReply {
    /// 이 글을 고를 수 있는가: 서버에 닿은 글만. 대화가 되는 곳인가(새 서버·비서 대화·보관 아님)는 ChatThread 가 가리고, 지금 보내는 중인
    /// 말풍선도 거기서 뺀다. 보고 카드와 시스템 줄은 다른 행이 그려 여기에 오지 않는다.
    static func accepts(_ message: Message) -> Bool {
        !message.id.isEmpty && message.kind != "시스템" && !message.isTeamChannel && message.secretaryAi == nil
            && (message.mine || message.memberId != nil) && !["checking", "failed"].contains(message.delivery ?? "")
    }

    /// 고른 글에서 띠에 적을 것. 서버가 읽을 때 만드는 요약(Message.quote)과 같은 규칙이라, 접수된 뒤에도 말풍선의 글이 바뀌지 않는다.
    static func draft(for message: Message) -> DraftReply {
        let text = ChatReplyText.preview(title: message.title, body: message.body, mine: message.mine, choices: message.choices?.isEmpty == false)
        guard text.isEmpty, let file = message.attachments.first else { return DraftReply(messageID: message.id, mine: message.mine, preview: text) }
        let kind: MessageQuote.Kind = file.isImage ? .photo : chatAttachmentKind(file) == "video" ? .video : .file
        return DraftReply(messageID: message.id, mine: message.mine, kind: kind, preview: kind == .file ? ChatReplyText.clipped(ChatReplyText.oneLine(file.name)) : "")
    }

    // MARK: 문구

    static func title(mine: Bool) -> String { mine ? String(localized: "나에게 답장") : String(localized: "\(SecretaryCharacter.name)에게 답장") }
    static func line(kind: MessageQuote.Kind, preview: String, gone: Bool = false) -> String {
        if gone { return String(localized: "지난 메시지입니다") }
        if !preview.isEmpty { return preview }
        switch kind {
        case .photo: return String(localized: "사진")
        case .video: return String(localized: "영상")
        case .file: return String(localized: "파일")
        case .text: return "…"
        }
    }

    // MARK: 고르기

    /// 이 입력칸에 보일 띠. 답장을 모르는 서버라고 확인됐을 때만 숨긴다. 연결 없이 켰거나 다시 붙는 동안에는 아직 모르므로 그대로 보인다.
    /// 보내는 길(sendMessage·queueMessage)도 이 값을 싣는다: 보이는 띠와 나가는 답장이 늘 같다.
    @MainActor static func shown(in store: AppStore, key: String) -> DraftReply? {
        store.knowsServerFeatures && !store.serverFeatures.messageReplies ? nil : store.drafts.reply(for: key)
    }

    /// 자판이 메뉴와 겹쳐 올라오지 않게 메뉴가 닫힌 뒤 커서를 둔다. SwiftUI 의 메뉴는 닫힌 때를 알려 주지 않아 시간으로 기다린다.
    private static let menuClose: Duration = isMac ? .zero : .milliseconds(350)

    /// 쓰던 글은 그대로 두고 띠만 세운다. '이 항목으로 대화'와 결재 답은 거둔다: 둘이 함께 서면 무엇에 대한 말인지 다시 모호해진다.
    @MainActor static func pick(_ message: Message, store: AppStore, router: Router, reduceMotion: Bool) {
        let project = store.selectedProjectID, target = router.chatTarget
        let key = DraftStore.key(project: project, target: target), reply = draft(for: message)
        // 결재 답이 나가는 중이면 그 초안은 답의 것이다.
        guard !store.decisionReplies.busy.contains(key) else { return }
        withAnimation(CEMotion.use(CEMotion.fade, reduce: reduceMotion)) {
            store.itemReplies.marks[key] = nil
            store.decisionReplies.picks[key] = nil
            store.drafts.setReply(reply, for: key)
            // 팀 칸이 없는 화면에서 팀장에게 직접 쓰던 중이면 이 대화로 되돌린다.
            if store.roomsHidden, router.directTarget != nil { router.directTarget = nil }
        }
        Task { @MainActor in
            @MainActor func stands() -> Bool {
                store.selectedProjectID == project && router.chatTarget == target && store.drafts.reply(for: key)?.messageID == reply.messageID
            }
            try? await Task.sleep(for: menuClose)
            guard stands() else { return }
            router.focusComposer &+= 1
            // 입력칸으로 옮긴 커서를 읽는 말에 묻히지 않게 조금 뒤에 읽는다.
            try? await Task.sleep(for: .milliseconds(500))
            if stands() { chatAnnounce(title(mine: reply.mine)) }
        }
    }
}

/// 원글로 가 달라는 부탁. 행은 쓰기만 하고 대화 화면(ChatConversation)이 읽는다. 누를 때마다 새 값이라 같은 원글도 다시 간다.
@MainActor @Observable final class ChatReplyHost {
    struct Jump: Equatable {
        let id = UUID()
        let messageID: String
    }
    var jump: Jump?
}

// MARK: - 입력칸 위의 띠

/// 누구의 어떤 글에 답장하는지와 그만두기. 바탕과 테두리는 없다(입력칸의 판을 그대로 쓴다).
struct ChatReplyBand: View {
    let reply: DraftReply
    let cancel: () -> Void
    var body: some View {
        let title = ChatReply.title(mine: reply.mine), line = ChatReply.line(kind: reply.kind, preview: reply.preview)
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(ChatFont.bubbleTo).foregroundStyle(CE.ink)
                Text(line).font(CEFont.meta).foregroundStyle(CE.ink2)
            }
            .lineLimit(1).truncationMode(.tail)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("\(title), \(line)")
            Spacer(minLength: 0)
            Button(action: cancel) {
                Image(systemName: "xmark").font(.ceSystem(size: 10, weight: .bold))
            }
            .buttonStyle(ChipRemoveStyle())
            .contentShape(Rectangle().inset(by: isMac ? 0 : -8))
            .help("답장 그만두기")
            .accessibilityLabel("답장 그만두기")
        }
        .padding(.leading, 8)
        .frame(minHeight: isMac ? 36 : 44)
        .layoutProbe("composer.reply")
    }
}

// MARK: - 말풍선 안의 원글

/// 내 말풍선 안 윗부분: 누구에게 답했는지, 원글 한 줄. 누르면 원글로 간다. 원글이 사라졌거나 갈 자리가 없는 곳에서는 글일 뿐이다.
struct ChatReplyHead: View {
    @Environment(ChatReplyHost.self) private var host: ChatReplyHost?
    let quote: MessageQuote
    var body: some View {
        let title = ChatReply.title(mine: quote.mine), line = ChatReply.line(kind: quote.kind, preview: quote.preview, gone: quote.gone)
        let label = VStack(alignment: .leading, spacing: 2) {
            Text(title).font(ChatFont.bubbleTo).foregroundStyle(CE.palette.onOwnerBubble)
            Text(line).font(CEFont.meta).foregroundStyle(ChatPalette.bubbleTo)
        }
        .lineLimit(1).truncationMode(.tail)
        Group {
            if let host, !quote.gone {
                Button { host.jump = ChatReplyHost.Jump(messageID: quote.messageId) } label: {
                    label.contentShape(Rectangle().inset(by: isMac ? -2 : -7))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(title), \(line)")
                .accessibilityHint("원래 글 보기")
            } else {
                label.accessibilityElement(children: .ignore).accessibilityLabel("\(title), \(line)")
            }
        }
        .layoutProbe("mine.reply")
    }
}

/// 원글과 답장 사이의 가는 선.
struct ChatReplyRule: View {
    var body: some View {
        Rectangle().fill(CE.palette.onOwnerBubble.opacity(0.22)).frame(height: 1).padding(.vertical, 7)
            .accessibilityHidden(true)
            .layoutProbe("mine.reply.rule")
    }
}

/// 원글·선·답장을 위에서 아래로 쌓는다. 폭은 원글과 답장 가운데 긴 쪽이고, 선이 그 폭을 채운다. VStack 에 선을 그냥 넣으면 '응' 한 글자도 말풍선의
/// 최대 폭으로 늘어난다.
struct ChatReplyStack: Layout {
    /// 말풍선의 폭. `limit` 은 받은 폭(정해지지 않았으면 nil).
    static func width(head: CGFloat, content: CGFloat, limit: CGFloat?) -> CGFloat {
        max(content, min(head, limit ?? .infinity))
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard subviews.count == 3 else { return .zero }
        let sizes = measure(proposal.width, subviews)
        return CGSize(width: sizes.width, height: sizes.head + sizes.rule + sizes.content)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 3 else { return }
        let sizes = measure(proposal.width, subviews)
        var y = bounds.minY
        // 답장은 잴 때와 같은 폭을 준다. 잰 폭을 다시 주면 반올림 때문에 줄이 한 번 더 바뀔 수 있다.
        for (view, height, width) in [(subviews[0], sizes.head, sizes.width), (subviews[1], sizes.rule, sizes.width), (subviews[2], sizes.content, proposal.width)] {
            view.place(at: CGPoint(x: bounds.minX, y: y), anchor: .topLeading, proposal: ProposedViewSize(width: width, height: height))
            y += height
        }
    }
    private func measure(_ limit: CGFloat?, _ subviews: Subviews) -> (width: CGFloat, head: CGFloat, rule: CGFloat, content: CGFloat) {
        let content = subviews[2].sizeThatFits(ProposedViewSize(width: limit, height: nil))
        let width = Self.width(head: subviews[0].sizeThatFits(.unspecified).width, content: content.width, limit: limit)
        let fitted = ProposedViewSize(width: width, height: nil)
        return (width, subviews[0].sizeThatFits(fitted).height, subviews[1].sizeThatFits(fitted).height, content.height)
    }
}
