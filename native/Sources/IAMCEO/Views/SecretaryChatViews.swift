import SwiftUI

// MARK: - 0.3.1 비서 대화 경험: 비서 칸의 화면 부품 (명세 §5 A1·A2·A5·A6·A7·A10)
//
// 모두 비서 모드의 비서 칸(대표 대화, scope owner)에서만 쓰인다. 모드가 꺼진 칸·팀 소식 칸·팀장 칸은 ChatView 의 0.3.0 모양 그대로다.
// - A1 받은 말풍선(ChatSecretaryRow): 내 말풍선의 짝. 왼쪽, 모서리 18·18·18·5, 최대 폭 Mac 620 / iPhone 85%, 안 여백 위 10·좌우 15·
//   아래 11, 글 15pt 줄높이 1.65(웹 .th-mine·.md 와 같다, 검토 app-ui-2). 종류 꼬리표 대신 완료는 초록 점, 막힘은 빨간 점 + '막힘'.
//   시각은 묶음 끝에만. 새 색 없이 지금 테마 토큰만.
// - A2 발바닥 설명(SecretaryReceiptExplanation). 문구 규칙은 Design/ReplyPresentation.swift 의 SecretaryReply.
// - A5 빠른 답 단추(ChatQuickReplies), A7 첫 만남(ChatSecretaryWelcome): 누르면 그 글이 대표 글로 보내진다(SecretaryQuickSend).
// - A6 머리 상태 줄: 0.4.0 부터 세 칸 화면의 머리(DeskHead)가 그린다.
// - A10 기억 칩: 비서 글의 memory('기록함: …') → 결정 기록 화면.

/// A1 수치 한곳(명세 §5 A1·A5). 웹에는 비서 말풍선이 없어, 내 말풍선(웹 .th-mine)의 짝으로 정한 값이다.
/// 글과 안 여백은 웹이 같은 비서 글을 그리는 .th-card .md(15px / 1.65)와 내 말풍선 .th-mine(안 여백 10 15 11)에 맞춘다:
/// 명세 A1 의 1.45·10/14 는 '보고 카드 본문과 같다'는 잘못된 근거에서 나온 값이라(카드 본문 MarkdownText 기본은 1.65) 웹보다 촘촘했다.
enum ChatBubbleMetrics {
    // 0.3.4: iPhone 은 메신저 모양이다. 테두리 없는 말풍선, 글 16 / 1.3, 모서리 18, 한 줄 높이 약 37, 묶음 안 2·묶음 사이 10(촘촘하게, 대표 12-23). Mac 은 웹 수치 그대로다.
    /// 같은 사람의 잇단 말풍선(한 묶음) 사이.
    static var groupGap: CGFloat { isMac ? 4 : 2 }
    /// 묶음 사이·말하는 쪽이 바뀌는 곳.
    static var betweenGroups: CGFloat { isMac ? 12 : 10 }
    /// Mac 최대 폭(내 말풍선과 같다).
    static let macMaxWidth: CGFloat = 620
    /// iPhone 최대 폭: 대화 칸 폭의 86%. 내 말풍선은 왼쪽을 이만큼(phoneMineInset) 비운다.
    static let phoneFraction: CGFloat = 0.86
    static let phoneMineInset: CGFloat = 72
    static var paddingTop: CGFloat { isMac ? 10 : 8 }
    static var paddingBottom: CGFloat { isMac ? 11 : 8 }
    static var paddingHorizontal: CGFloat { isMac ? 15 : 13 }
    static let textSize: CGFloat = 16
    static var lineHeight: CGFloat { isMac ? 1.65 : 1.3 }
    /// 모서리 18·18·18·5(꼬리는 왼쪽 아래, 말하는 쪽).
    static let radius: CGFloat = 18
    static let tail: CGFloat = 5
    /// 0.3.4: iPhone 비서 칸의 메신저 모양을 쓰는가(작업대처럼 평평한 줄 테마는 아니다).
    static var messenger: Bool { Self.messenger(desk: false) }
    /// `desk`: Mac 의 세 칸 화면인가(AppStore.panelDesk). 0.4.0: 그 화면도 메신저 모양이다. 보관함과 비서 모드가 아닌 프로젝트는 예전 그대로.
    static func messenger(desk: Bool) -> Bool { (!isMac || desk) && CE.style.bubble != .flat }
    /// 메신저 모양에서 이 간격(초)보다 떨어진 글 사이에 시각 한 줄을 둔다(글마다 달던 시각 대신).
    static let clockGap: TimeInterval = 30 * 60
    /// 메신저 모양의 받은 말풍선·카드 바탕(테두리 없음).
    static var messengerFill: Color { CE.style.id == .clean ? CE.palette.leadBubble : CE.wash.opacity(CE.style.dark ? 0.115 : 0.06) }
    /// 빠른 답 알약 높이.
    static let pillHeight: CGFloat = 32
    /// 비서 칸 첫 만남의 제안 셋.
    static func welcomeSuggestions(hq: Bool = false) -> [String] {
        hq ? [String(localized: "새 프로젝트 만들어 줘"), String(localized: "할 수 있는 일 알려 줘")] :
        [String(localized: "지금 상황 알려 줘"), String(localized: "진행 중인 일"), String(localized: "결재할 것 있어?")]
    }
}

/// 0.4.0: 대화 화면 하나의 모양. ChatThread 가 한 번 정해 환경값으로 내려 준다(행마다 앱 상태를 읽지 않는다).
struct ChatLook: Equatable, Sendable {
    /// Mac 의 세 칸 화면(AppStore.panelDesk).
    var desk = false
    /// 대화가 640 보다 넓다(chatRoomy).
    var roomy = true
    /// 메신저 모양인가(비서 칸에서만 쓴다).
    var messenger: Bool { ChatBubbleMetrics.messenger(desk: desk) }
    /// Mac 메신저 모양의 수치를 쓰는가.
    private var mac: Bool { isMac && messenger }
    var groupGap: CGFloat { mac ? 2 : ChatBubbleMetrics.groupGap }
    var betweenGroups: CGFloat { mac ? 12 : ChatBubbleMetrics.betweenGroups }
    var paddingTop: CGFloat { mac ? 8 : ChatBubbleMetrics.paddingTop }
    var paddingBottom: CGFloat { mac ? 9 : ChatBubbleMetrics.paddingBottom }
    var paddingHorizontal: CGFloat { mac ? 14 : ChatBubbleMetrics.paddingHorizontal }
    var lineHeight: CGFloat { mac ? 1.5 : ChatBubbleMetrics.lineHeight }
    /// 잇단 말풍선이 맞닿는 모서리.
    var tail: CGFloat { mac ? 7 : ChatBubbleMetrics.tail }
    /// 말풍선과 카드의 최대 폭. iPhone 은 칸 폭의 비율만 쓴다.
    var maxWidth: CGFloat { mac ? (roomy ? 540 : 420) : isMac ? ChatBubbleMetrics.macMaxWidth : .infinity }
    /// 글자를 끌어서 고를 수 있는가. Mac 은 언제나 된다. iPhone 의 메신저 모양은 길게 눌러 고른다.
    var selectable: Bool { isMac || !messenger }
    /// 대화 좌우 여백. 세 칸 화면은 입력칸과 같은 선(글 폭 최대 800).
    var gutter: CGFloat { desk ? (roomy ? 40 : 20) : isMac ? 24 : 16 }
}
extension EnvironmentValues {
    @Entry var chatLook: ChatLook = ChatLook()
}

/// 받은 말풍선의 모양. 기본 테마는 18·18·18·5, 다른 테마는 그 테마의 말풍선 모서리(작업대는 작은 모서리).
enum ChatReceivedBubbleShape {
    static var shape: UnevenRoundedRectangle {
        let style = CE.style
        let r = style.isStandard ? ChatBubbleMetrics.radius : style.bubble == .flat ? style.controlRadius : style.bubbleRadius
        let tail = style.isStandard ? ChatBubbleMetrics.tail : min(ChatBubbleMetrics.tail, r)
        return UnevenRoundedRectangle(topLeadingRadius: r, bottomLeadingRadius: tail, bottomTrailingRadius: r, topTrailingRadius: r, style: .continuous)
    }
    /// 0.3.4 메신저 모양: 네 모서리가 둥글고, 잇단 말풍선이 맞닿는 왼쪽 모서리만 작다.
    static func joined(above: Bool, below: Bool, look: ChatLook = ChatLook()) -> UnevenRoundedRectangle {
        guard look.messenger else { return shape }
        let r = CE.style.isStandard ? ChatBubbleMetrics.radius : CE.style.bubbleRadius
        let small = min(look.tail, r)
        return UnevenRoundedRectangle(topLeadingRadius: above ? small : r, bottomLeadingRadius: below ? small : r,
                                      bottomTrailingRadius: r, topTrailingRadius: r, style: .continuous)
    }
}

/// 말풍선의 바탕. 보고 카드(ChatCardSurface)와 같은 판(웹 .th-card: 어두운 판 + 흰 .08 테두리 + 윗변 빛)을 말풍선 모양으로.
/// 다른 테마는 그 테마의 보고 카드 규칙(ChatThemedCard), 투명도 줄이기는 단색 판.
struct ChatReceivedSurface: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.chatLook) private var look
    var joinsAbove = false
    var joinsBelow = false
    func body(content: Content) -> some View {
        let shape = ChatReceivedBubbleShape.joined(above: joinsAbove, below: joinsBelow, look: look)
        if look.messenger {
            content
                .background(reduceTransparency ? CE.plateSolid : ChatBubbleMetrics.messengerFill, in: shape)
                .overlay { if contrast == .increased { shape.strokeBorder(CE.lineStrong) } }
        } else if !CE.isStandard {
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

/// 말풍선 폭: 칸 폭 × fraction 과 cap 가운데 작은 값을 넘지 않고, 짧은 글은 글 폭만큼(앞쪽 정렬). 행 자체는 칸 폭을 다 쓴다.
struct ChatBubbleWidth: Layout {
    var fraction: CGFloat = ChatBubbleMetrics.phoneFraction
    var cap: CGFloat = .infinity
    static func limit(width: CGFloat, fraction: CGFloat, cap: CGFloat) -> CGFloat { max(0, min(cap, width * fraction)) }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        let width = proposal.width ?? min(cap, 620)
        let size = child.sizeThatFits(ProposedViewSize(width: Self.limit(width: width, fraction: fraction, cap: cap), height: nil))
        return CGSize(width: proposal.width ?? size.width, height: size.height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let child = subviews.first else { return }
        child.place(at: bounds.origin, anchor: .topLeading,
                    proposal: ProposedViewSize(width: Self.limit(width: bounds.width, fraction: fraction, cap: cap), height: nil))
    }
}

/// 말풍선 속 글: 15pt, 줄높이 1.65(보고 카드 본문·내 말풍선과 같다). 목록·코드처럼 짜인 글은 MarkdownText, 한 문단은 글 폭만큼.
struct SecretaryBubbleText: View {
    let text: String
    var author: String?
    @Environment(\.chatLook) private var look
    @Environment(\.chatMenuHeld) private var menuHeld
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = ChatBubbleMetrics.textSize
    var body: some View {
        if ChatBodyText.isStructured(text) {
            MarkdownText(text: text, size: ChatBubbleMetrics.textSize, lineHeight: look.lineHeight)
                .foregroundStyle(CE.ink)
                .environment(\.markdownSelectable, look.selectable && !menuHeld)
                .environment(\.localFileAuthor, author)
        } else {
            Text(markdownInline(text))
                .font(.ceSystem(size: size))
                .lineSpacing(CELeading.spacing(size, look.lineHeight))
                .foregroundStyle(CE.ink)
                .fixedSize(horizontal: false, vertical: true)
                .chatSelectable(look.selectable && !menuHeld)
                .modifier(LocalFilePresentation())
                .environment(\.localFileAuthor, author)
        }
    }
}

/// A1: 비서 칸에서 비서가 쓴 글 하나. 제목과 본문이 다 있으면 말풍선 둘(짧은 제목 + 자세히), 그 아래 첨부·결재 칩·정정 칩·
/// 자료 칩·기억 칩(A10), 묶음 끝이면 시각. 복사: Mac 은 오른쪽 클릭 메뉴, iPhone 은 글을 길게 누르면 시스템 복사 메뉴.
struct ChatSecretaryRow: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.chatLook) private var look
    /// 0.5.0: 항목 시트를 여는 자리. 대화 화면 안에서만 있다.
    @Environment(ResultSheetHost.self) private var results: ResultSheetHost?
    let message: Message
    var groupEnd = true
    /// 0.3.4: 앞 말풍선과 한 묶음이다(iPhone 의 맞닿는 모서리).
    var joinsAbove = false
    /// 0.3.1(A3): 이 말풍선 아래에 붙일 대화 안 요청 카드(비서가 '맡겼어요'라고 답한 글).
    var requestCards: [OwnerRequest] = []
    /// 0.3.1(A4): 이 글의 결재 카드를 다 열린 카드로 그릴까. 같은 결재를 가리키는 비서 글이 여럿이면 가장 최근 글에만 카드를 그리고
    /// 앞 글은 '결재함에서 답하기' 칩으로 둔다(요청 카드처럼 결재 하나에 카드 하나, `decisionCardOwners`).
    var showsDecisionCard = true
    /// 글로 가기('답 보기'·'결과 보기'·'원문 보기')의 강조. 행 전체가 아니라 말풍선 모양에 그린다(칸 전체 폭·시각 글자를 덮지 않게).
    var highlighted = false
    /// 0.5.1: 메뉴에 '답장'을 둔다. 나뉜 말풍선 어느 것에서 골라도 이 글 전체에 대한 답장이다.
    var answerable = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// 말풍선에 넣을 글(제목·본문). 자동 보고 머리('(자동) ')는 떼고, 본문이 제목과 같으면 한 번만.
    /// `card`: 바로 아래에 그릴 결재 카드. 그 카드의 제목과 똑같은 말풍선은 뺀다(같은 제목을 두 번 읽지 않게). 비서가 덧붙인 말은 그대로 둔다.
    nonisolated static func parts(_ message: Message, card: Decision? = nil) -> [String] {
        let title = ChatReplyText.withoutAutoMark(message.title)
        var body = ChatReplyText.withoutAutoMark(message.body)
        if let choices = message.choices, !choices.isEmpty { body = ChatReplyText.withoutChoicesLine(body) }
        var out: [String] = []
        if !title.isEmpty { out.append(title) }
        if !body.isEmpty && body != title { out.append(body) }
        // 완료·막힘 표시는 첫 말풍선에 붙으므로 그 글은 빼지 않는다.
        guard let card, mark(message.kind) == nil else { return out }
        let asked = plainOneLine(ChatReplyText.withoutAutoMark(card.title))
        return asked.isEmpty ? out : out.filter { plainOneLine($0) != asked }
    }

    /// 말풍선 하나에 담을 것. 0.5.0: 제목으로 항목이 나뉜 긴 글은 앞 요약, 항목 카드, 맺음말로 나눈다. 묻는 말이 카드 안에 묻히지 않는다.
    struct Piece {
        let text: String
        var sections: MarkdownSections?
        /// 복사하고 공유할 글: 어느 조각에서든 나누기 전의 원문이다.
        let whole: String
    }
    /// `choices`: 답을 고르는 단추가 함께 온 글이다. 묻는 말을 알아보지 못했어도 마지막 문단을 카드 아래에 함께 보여, 단추만 남지 않게 한다.
    nonisolated static func pieces(_ text: String, split: Bool, choices: Bool = false) -> [Piece] {
        guard split, let sections = MarkdownSectionsCache.sections(text) else { return [Piece(text: text, whole: text)] }
        let end = sections.outro.isEmpty && choices ? sections.lastWords : sections.outro
        return (sections.lead.isEmpty ? [] : [Piece(text: sections.lead, whole: text)]) + [Piece(text: text, sections: sections, whole: text)]
            + (end.isEmpty ? [] : [Piece(text: end, whole: text)])
    }

    /// 종류 꼬리표 대신: 완료는 초록 점, 막힘은 빨간 점 + '막힘'. 그 밖(진행·알림·답변)은 없음.
    enum Mark: Equatable { case done, blocked }
    nonisolated static func mark(_ kind: String) -> Mark? {
        switch kind {
        case "완료": .done
        case "막힘": .blocked
        default: nil
        }
    }

    var body: some View {
        // 카드 정보를 읽는 일은 화면 글을 통째로 훑는다. 몸체 한 번에 한 번만 찾는다.
        let inline = inlineDecision
        let parts = Self.parts(message, card: inline).flatMap { Self.pieces($0, split: results != nil, choices: message.choices?.isEmpty == false) }
        VStack(alignment: .leading, spacing: look.groupGap) {
            ForEach(Array(parts.enumerated()), id: \.offset) { index, piece in
                bubble(piece, marked: index == 0, leads: index == 0, joinsAbove: index > 0 || joinsAbove, joinsBelow: index < parts.count - 1 || !groupEnd)
                    .modifier(ChatUnfoldFollower(order: index))
                    .layoutProbe("secretary.bubble.\(index)")
            }
            if !message.attachments.isEmpty {
                ChatAttachments(items: message.attachments, reply: replyAction).padding(.top, 2)
                    // 말풍선이 없는 글(사진만 보냄)이면 글로 가기 강조를 그릴 자리가 여기뿐이다.
                    .overlay { if parts.isEmpty, inline == nil { highlightRing } }.modifier(ChatUnfoldFollower(order: parts.count))
            }
            chips(showsCard: inline != nil)
            // 0.5.0: 비서가 쓰는 AI 가 바뀌었다는 글의 버튼.
            if message.secretaryAi != nil { SecretaryAiMessageButtons(messageID: message.id) }
            // 0.3.1(A4): 이 글이 가리키는 결재 카드(새 서버). 결재함에서 답하기 칩 자리를 대신한다.
            if let inline {
                InlineDecisionCard(decision: inline)
                    // 말풍선 없이 카드만 남은 글은 카드에 강조를 그린다.
                    .overlay { if highlighted, parts.isEmpty { RoundedRectangle(cornerRadius: ChatBubbleMetrics.radius, style: .continuous).strokeBorder(CE.accent, lineWidth: 2).allowsHitTesting(false) } }
                    .padding(.top, parts.isEmpty ? 0 : cardGap)
                    .modifier(ChatUnfoldFollower(order: parts.count))
            }
            // 0.3.1(A3): 맡긴 일의 진행 카드(그 자리에서 고쳐진다).
            ForEach(requestCards) { RequestProgressCard(request: $0).padding(.top, cardGap).modifier(ChatUnfoldFollower(order: parts.count)) }
            // 0.3.4: iPhone 은 글마다 시각을 달지 않는다(30분 넘게 떨어진 곳에 가운데 시각 한 줄, chatThreadRows).
            if groupEnd, !look.messenger { footer }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// 말풍선과 그 아래 카드 사이에 더 두는 틈. 메신저 모양은 묶음 간격(2)이 좁아 카드가 말풍선에 붙어 보인다.
    private var cardGap: CGFloat { look.messenger ? 6 : 2 }

    /// 0.3.1(A4): 말풍선 아래 결재 카드로 그릴 결재. 새 서버(capabilities.secretaryChat)이고 보관함이 아니고, 그 결재가 화면에 있고,
    /// 보통 결재(사용 한도·도구 승인은 답하는 길이 달라 칩 그대로)일 때만.
    static func showsInlineDecision(_ decision: Decision?, newServer: Bool, archive: Bool) -> Bool {
        guard newServer, !archive, let decision else { return false }
        return decision.answersInChat
    }
    /// 결재 id → 그 결재를 가리키는 가장 최근 비서 글 id(말풍선으로 그리는 글만, 화면 차례대로 본다). 결재 소식 뒤에 대표가 '결재할 것
    /// 있어?'를 눌러 비서가 같은 결재를 다시 이어도 선택지 카드는 하나다(카드마다 고른 것·확인이 따로 놀지 않게).
    static func decisionCardOwners(_ messages: [Message], bubbles: Set<String>) -> [String: String] {
        var owners: [String: String] = [:]
        for message in messages where bubbles.contains(message.id) {
            if let id = message.decisionId, !id.isEmpty { owners[id] = message.id }
        }
        return owners
    }
    private var inlineDecision: Decision? {
        guard showsDecisionCard, let id = message.decisionId else { return nil }
        let decision = store.decision(id: id)
        return Self.showsInlineDecision(decision, newServer: store.serverSecretaryChat, archive: store.isArchive) ? decision : nil
    }

    @ViewBuilder private func inside(_ piece: Piece, marked: Bool) -> some View {
        let mark = marked ? Self.mark(message.kind) : nil
        if let results, let sections = piece.sections {
            ResultItemCard(messageID: message.id, author: message.memberId, text: piece.text, sections: sections, host: results) {
                if let mark { markView(mark) }
            }
            .padding(.horizontal, 10).padding(.bottom, 10)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                if let mark { markView(mark) }
                SecretaryBubbleText(text: piece.text, author: message.memberId)
            }
            .padding(.horizontal, CESpace.scaled(look.paddingHorizontal))
            .padding(.top, CESpace.scaled(look.paddingTop))
            .padding(.bottom, CESpace.scaled(look.paddingBottom))
        }
    }
    @ViewBuilder private func bubble(_ piece: Piece, marked: Bool, leads: Bool, joinsAbove: Bool, joinsBelow: Bool) -> some View {
        let content = inside(piece, marked: marked)
        if CE.style.bubble == .flat {
            // 작업대(평평한 줄): 보고 카드처럼 윗선 하나만, 내 글과 같은 720 폭.
            content
                .frame(maxWidth: .infinity, alignment: .leading)
                .modifier(ChatReceivedSurface())
                .overlay { highlightRing }
                .chatMessageMenu(message, reply: replyAction)
                .messengerMenu(message, text: piece.whole, shape: ChatReceivedBubbleShape.shape, active: false, reply: replyAction)
                .frame(maxWidth: 720, alignment: .leading)
        } else {
            ChatBubbleWidth(fraction: ChatBubbleMetrics.phoneFraction, cap: look.maxWidth) {
                content
                    .modifier(ChatBubbleUnfold(part: .text, active: leads))
                    .modifier(ChatReceivedSurface(joinsAbove: joinsAbove, joinsBelow: joinsBelow))
                    .modifier(ChatBubbleUnfold(part: .plate, active: leads))
                    .overlay { highlightRing }
                    .chatMessageMenu(message, reply: replyAction)
                    .messengerMenu(message, text: piece.whole, shape: ChatReceivedBubbleShape.joined(above: joinsAbove, below: joinsBelow, look: look), active: look.messenger, reply: replyAction)
                    .layoutProbe("secretary.bubble.surface")
            }
        }
    }

    private var replyAction: (() -> Void)? {
        answerable ? { ChatReply.pick(message, store: store, router: router, reduceMotion: reduceMotion) } : nil
    }

    /// 글로 가기 강조(다른 행의 행 테두리와 같은 2pt accent). 말풍선 모양 그대로.
    @ViewBuilder private var highlightRing: some View {
        if highlighted {
            ChatReceivedBubbleShape.shape.strokeBorder(CE.accent, lineWidth: 2)
                .allowsHitTesting(false)
                .layoutProbe("secretary.bubble.highlight")
        }
    }

    @ViewBuilder private func markView(_ mark: Mark) -> some View {
        switch mark {
        case .done:
            StatusDot(tone: .success, size: 7)
                .alignmentGuide(.firstTextBaseline) { $0[.bottom] + 1 }
                .accessibilityLabel(messageKindLabel(message.kind))
        case .blocked:
            HStack(spacing: 5) {
                StatusDot(tone: .danger, size: 7)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] + 1 }
                Text("막힘").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.danger).fixedSize()
            }
            .accessibilityElement(children: .combine)
        }
    }

    /// 묶음 끝의 시각(웹 .th-foot 12.5 ink-2, 말풍선 가장자리에서 4 안). 툴팁은 날짜까지.
    private var footer: some View {
        Text(clockTime(message.at))
            .font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2)
            .help(parseISODate(message.at).map(koDateTime) ?? "")
            .padding(.leading, 4)
            .layoutProbe("secretary.bubble.time")
    }

    /// 보고 카드의 칩을 그대로(결재함에서 답하기·정정·자료) + 0.3.1 기억 칩.
    @ViewBuilder private func chips(showsCard: Bool) -> some View {
        let corrections = chatReportCorrections(message)
        // 0.5.0: AI 를 묻는 글은 버튼이 바로 아래에 있고, 기다린다는 글은 답할 것이 없다. 같은 한도의 카드로 가는 칩을 겹쳐 두지 않는다.
        let decisionChip = message.decisionId != nil && !showsCard && message.secretaryAi == nil
        let remembered = message.ownerMemory.flatMap(OwnerMemoryText.mark)
        if decisionChip || !corrections.isEmpty || message.memory != nil || remembered != nil {
            TeamWrapLayout(spacing: 8, lineSpacing: 8) {
                if decisionChip, let id = message.decisionId {
                    let decision = store.decisions.first { $0.id == id }
                    let link = chatDecisionLink(decision)
                    ChatJumpChip(title: store.isArchive ? String(localized: "결재 기록 보기") : link.title, prominent: !store.isArchive && link.open) { router.openDecision(id) }
                        .help(decision.map { DecisionStateInfo($0).label } ?? String(localized: "결재함에서 찾아 엽니다"))
                }
                ForEach(corrections, id: \.title) { correction in
                    ChatJumpChip(title: correction.title) { router.openCorrection(correction.messageID) }
                }
                if let memory = message.memory { memoryChip(memory) }
                if let remembered { ownerMemoryChip(remembered, note: message.ownerMemory?.isProjectNote == true) }
            }
            .padding(.top, 2)
        }
        if !chatReportFileIDs(message).isEmpty {
            FileChips(fileIDs: chatReportFileIDs(message)).padding(.top, 2)
        }
        if !RecordSourceLine.sources(message, store: store).isEmpty { RecordSourceLine(message: message).padding(.top, 2) }
    }

    /// A10: 그 턴에 비서가 남긴 결정 기록. 누르면 결정 기록(상시 규칙) 화면.
    private func memoryChip(_ memory: MessageMemory) -> some View {
        let open = { if let id = store.selectedProjectID { router.showProjectRules(id: id) } }
        return Group {
            if look.messenger {
                // 접은 결재·요청과 같은 한 줄: 판 없이 아이콘과 글만.
                Button(action: open) {
                    ChatFoldedCardLabel(icon: "bookmark.fill", tint: CE.ink3, state: String(localized: "기록함"), title: plainOneLine(memory.text))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Self.memoryTitle(memory))
            } else {
                ChatJumpChip(title: Self.memoryTitle(memory), action: open)
            }
        }
        .help("비서가 결정 기록에 남긴 것 · 결정 기록에서 보기")
    }
    /// 0.4.0: 대표에 대해 기억한 것이나 이 프로젝트에서 알아 둔 것(note). 누르면 둘이 함께 있는 기억 화면.
    private func ownerMemoryChip(_ mark: OwnerMemoryText.Mark, note: Bool) -> some View {
        let open = { router.showOwnerMemory() }
        return Group {
            if look.messenger {
                Button(action: open) { ChatFoldedCardLabel(icon: note ? "note.text" : "heart.text.square", tint: CE.ink3, state: mark.state, title: mark.text) }
                    .buttonStyle(.plain)
                    .accessibilityLabel(mark.title)
            } else {
                ChatJumpChip(title: mark.title, action: open)
            }
        }
        .help(note ? ProjectNotesText.title : store.calling(String(localized: "대표님에 대한 기억 보기")))
    }
    static func memoryTitle(_ memory: MessageMemory) -> String { String(localized: "기록함: \(plainOneLine(memory.text))") }
}

/// A2: 비서 칸 발바닥 단어(전달됨·읽는 중·답함·읽음)를 눌렀을 때. 답했으면 '답 보기'로 그 답 글을 찾아 강조한다.
struct SecretaryReceiptExplanation: View {
    let receipt: SecretaryReceipt
    let onShowReply: (String) -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(receipt.label).font(CEFont.rowTitle)
                .foregroundStyle(receipt.step == .delivered ? CE.ink2 : receipt.step == .read ? CE.ink3 : receipt.tone.color)
            Text(receipt.explanation).font(CEFont.secondary).foregroundStyle(CE.ink2).ceLineHeight(13, 1.5)
            if let id = receipt.replyID {
                Button("답 보기") { onShowReply(id) }
                    .ceSecondaryButton().controlSize(.small)
                    .padding(.top, 4)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(width: 280, alignment: .leading)
        .padding(16)
        .presentationCompactAdaptation(.popover)
    }
}

/// A5·A7 의 보내기. 입력칸(ComposerBar)과 같은 길(store.sendMessage: 기기에 남긴 뒤 보내고, 접수되면 맨 아래로 따라간다).
/// 입력칸에 쓰던 글이 있으면 보내지 않는다: 그 길은 그 받는 이의 초안을 보낼 글로 바꾸므로 쓰던 글을 덮는다.
@MainActor enum SecretaryQuickSend {
    /// Mac 단축키 ⌥⌘1~3. 명세는 ⌘1~3 이지만 ⌘1~5 는 이미 '이동' 메뉴(홈·결재함·팀·대화·자료)라, 같은 키로 글이 나가지 않게 옵션을 더한다.
    static let shortcutModifiers: EventModifiers = [.command, .option]
    static func shortcutLabel(_ index: Int) -> String { "⌥⌘\(index + 1)" }

    /// 지금 누를 수 없는 까닭. nil 이면 보낼 수 있다.
    static func blockReason(store: AppStore, target: String?) -> String? {
        let drafts = store.drafts
        let key = DraftStore.key(project: store.selectedProjectID, target: target)
        if !drafts.text(for: key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !drafts.files(for: key).isEmpty
            // 다른 글에 답장하려던 중이면 단추의 글이 그 답장으로 나간다.
            || ChatReply.shown(in: store, key: key) != nil {
            return String(localized: "입력칸에 쓰던 글이 있습니다. 그 글을 보내거나 지운 뒤 누르세요.")
        }
        // 입력칸의 보내기 막힘(ComposerBar.sendBlockReason)과 같은 까닭·같은 말. 글이 비었다는 까닭만 뺀다(보낼 글은 단추의 글).
        if let target, !store.members.contains(where: { $0.id == target }) { return String(localized: "명부에서 빠진 대상입니다. 보낼 대상을 바꿔 주세요.") }
        // 연결이나 앞 글의 접수를 기다리는 중이면 입력칸처럼 맡겨 둔다(차례가 오면 보낸다).
        if queues(store: store, target: target) { return nil }
        guard store.canWrite else { return store.writeBlockedReason ?? String(localized: "최신 상태를 확인한 뒤 보내 주세요.") }
        guard let project = store.selectedProjectID else { return String(localized: "프로젝트를 고른 뒤 보내 주세요.") }
        if store.isSending(projectID: project, targetMemberID: target) { return String(localized: "앞선 글을 보내는 중입니다. 끝난 뒤 다시 보내 주세요.") }
        if !store.uiCanWrite { return store.writeBlockedReason ?? String(localized: "프로젝트의 실행 연결을 확인해 주세요.") }
        return nil
    }

    static func queues(store: AppStore, target: String?) -> Bool {
        store.waitsForConnection || store.waitsForReceipt(targetMemberID: target)
    }

    /// 그 비서 글에 이미 답했다: 뒤이어 맡겨 둔 글이나 보내고 결과를 확인하는 글이 있다. 둘 다 아직 대화 목록에는 없어, 단추를 그대로 두면
    /// 서로 반대되는 답을 둘 다 맡길 수 있다. 기기 시계가 서버와 어긋나도 같은 단추의 답이 대기열에 있으면 답한 것으로 본다.
    static func answered(_ message: Message, choices: [String], store: AppStore, target: String?) -> Bool {
        let asked = parseISODate(message.at) ?? .distantPast
        if store.queuedMessages.contains(where: { $0.targetMemberID == target && ($0.createdAt >= asked || choices.contains($0.text)) }) { return true }
        let key = DraftStore.key(project: store.selectedProjectID, target: target)
        return store.submissions?.messages(namespace: store.writeNamespace).contains { attempt in
            guard attempt.draft.key == key else { return false }
            switch attempt.status {
            case .checking: return attempt.sentAt.map { $0 >= asked } ?? false
            // 접수됐지만 다음 상태를 받기 전이라 목록에 아직 없는 글. 두 시각 모두 서버가 적은 것이다.
            case .accepted: return attempt.message.flatMap { parseISODate($0.at) }.map { $0 > asked } ?? false
            default: return false
            }
        } ?? false
    }

    /// 막혔으면 까닭을 입력칸 안내 자리에 보인다(단추는 끄지 않는다. 눌러도 아무 일이 없으면 고장으로 보인다).
    @discardableResult static func send(_ text: String, store: AppStore, target: String?) async -> Bool {
        if let reason = blockReason(store: store, target: target) {
            store.explainMessageSendBlock(reason, targetMemberID: target)
            return false
        }
        guard let project = store.selectedProjectID else { return false }
        store.clearBlockedSendNotice(targetMemberID: target)
        let drafts = store.drafts
        let key = DraftStore.key(project: project, target: target)
        if queues(store: store, target: target) {
            // 같은 답을 거듭 눌러도 한 번만 맡는다.
            if store.queuedMessages.contains(where: { $0.targetMemberID == target && $0.text == text }) {
                store.explainMessageSendBlock(String(localized: "이미 보낼 글에 넣어 두었습니다."), targetMemberID: target)
                return false
            }
            drafts.setText(text, for: key)
            guard store.queueMessage(targetMemberID: target) else {
                // 맡지 못했으면 까닭은 안내에 있다. 누른 단추의 글을 쓰던 글처럼 남기지 않는다.
                drafts.setText("", for: key)
                return false
            }
            return true
        }
        drafts.setText(text, for: key)
        let snapshot = drafts.snapshot(for: key)
        let ok = await store.sendMessage(text: text, targetMemberID: target)
        guard ok else { return false }
        // 입력칸이 보낸 것과 같게 '접수됨'을 알린다(대화가 그 글을 따라 맨 아래로 간다).
        if let accepted = store.submissions?.messages(namespace: snapshot.namespace).first(where: {
            let sent = $0.handoffDraft ?? $0.draft
            return sent.key == snapshot.key && sent.generation == snapshot.generation && sent.revision == snapshot.revision && $0.status == .accepted
        }) {
            NotificationCenter.default.post(name: ComposerAcceptedMessage.notification,
                                            object: ComposerAcceptedMessage(namespace: snapshot.namespace, projectID: project,
                                                                            targetMemberID: target, messageID: accepted.id))
        }
        return true
    }
}

/// 알약 단추(빠른 답·첫 만남 제안). 웹 칩처럼 흰 .07 바탕(누름 .17·올림 .13)에 흰 .1 테두리, 13.5 semibold. 높이 Mac 28·iPhone 36.
struct SecretaryPillStyle: ButtonStyle {
    /// 지금은 보낼 수 없다: 흐리게 보이되 누르면 까닭을 알린다.
    var dimmed = false
    func makeBody(configuration: Configuration) -> some View {
        SecretaryPillBody(label: configuration.label, pressed: configuration.isPressed, dimmed: dimmed)
    }
}

/// 빠른 답: iPhone 은 시스템 글래스 단추, Mac 은 지금의 알약.
private struct QuickReplyButton: ViewModifier {
    let dimmed: Bool
    func body(content: Content) -> some View {
        #if os(iOS)
        content.buttonStyle(SecretaryPillStyle(dimmed: dimmed))
        #else
        content.buttonStyle(SecretaryPillStyle(dimmed: dimmed))
        #endif
    }
}

/// Mac 은 옅은 면, iPhone 은 리퀴드 글래스.
private struct SecretaryPillSurface: ViewModifier {
    let pressed: Bool
    let hovering: Bool
    func body(content: Content) -> some View {
        #if os(iOS)
        content.liquidGlass(CECapsule())
        #else
        content.background(CE.macClean ? CE.quietFill : CE.wash.opacity(pressed ? 0.17 : hovering ? 0.13 : 0.07), in: CECapsule())
            .background { if CE.macClean, pressed || hovering { CECapsule().fill(CE.wash.opacity(pressed ? 0.08 : 0.05)) } }
            .overlay { if !CE.macClean { CECapsule().strokeBorder(CE.wash.opacity(0.1)) } }
        #endif
    }
}

private struct SecretaryPillBody<Label: View>: View {
    let label: Label
    let pressed: Bool
    var dimmed = false
    @State private var hovering = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let shape = CECapsule()
        label
            .font(ChatFont.chip)
            .foregroundStyle(enabled && !dimmed ? CE.ink : CE.ink3)
            // iPhone 글자는 Dynamic Type 으로 커진다: 높이를 묶지 않고 아래 한도만 둔다(큰 글자에서 글이 알약 밖으로 넘치지 않게, 검토
            // app-ui-11). 손쉬운 사용 크기에서는 두 줄까지. Mac 글자는 고정이라 그대로다.
            .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
            .padding(.horizontal, 14)
            .padding(.vertical, isMac ? 0 : 6)
            .frame(minHeight: ChatBubbleMetrics.pillHeight)
            .modifier(SecretaryPillSurface(pressed: pressed, hovering: hovering))
            .contentShape(shape)
            // iPhone: 보이는 알약은 32, 누를 자리는 44.
            .padding(.vertical, isMac ? 0 : 6)
            .contentShape(Rectangle())
            .scaleEffect(pressed && !isMac ? 0.95 : 1)
            .animation(isMac ? CEMotion.press : .spring(duration: 0.25, bounce: 0.3), value: pressed)
            .ceHover($hovering)
    }
}

/// A5: 가장 최근 비서 글에 빠른 답(choices)이 있고 그 뒤 대표 글이 없을 때만, 입력칸 바로 위에 알약 단추. 누르면 그 글이 대표 글로 보내지고
/// (보낸 글이 비서 글 뒤에 놓이니) 단추는 사라진다. 대표가 입력칸에 쓰기 시작해도 사라진다. Mac 한 줄(넘치면 줄바꿈)·⌥⌘1~3, iPhone 가로로 넘기는 한 줄.
struct ChatQuickReplies: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    @Environment(\.chatRoomy) private var roomy
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var sending = false

    /// 지금 띄울 빠른 답. 비서 칸이 아니거나, 쓰던 글이 있거나, 보관한 대화면 nil.
    private var offer: (messageID: String, choices: [String])? { Self.offer(store: store, router: router, drafts: drafts) }
    /// 목록(ChatConversation)도 같은 판단으로 이 줄의 자리를 남긴다.
    static func offer(store: AppStore, router: Router, drafts: DraftStore) -> (messageID: String, choices: [String])? {
        // 방금 보낸 글이 이미 떠 있으면 단추는 바로 물러난다.
        guard !store.isArchive, store.isSecretaryThread(router.chatTarget), (isMac && !store.panelDesk) || store.sendingEcho(to: router.chatTarget) == nil else { return nil }
        let key = DraftStore.key(project: store.selectedProjectID, target: router.chatTarget)
        guard !drafts.hasContent(for: key) else { return nil }
        // 0.5.0: 한 항목에 답을 쓰려는 중이다.
        // 0.5.1: 다른 글에 답장을 쓰려는 중이어도 같다.
        guard store.itemReplies.marks[key] == nil, ChatReply.shown(in: store, key: key) == nil else { return nil }
        // 0.5.0: 어느 AI 로 답할지 묻는 동안은 그 버튼만 둔다(한 번에 하나만 묻는다).
        if store.secretaryAiSwitch?.state == .asking { return nil }
        let ids = store.secretaryMemberIDs, members = store.members
        // 본사의 글에는 칸(channel)이 없어 모두 이 대화의 글이다.
        let thread = store.messages.filter { MessageScope.owner.includes($0) }
        guard let offer = SecretaryQuickReplies.choices(thread, isSecretary: { AppStore.isSecretaryMessage($0, secretaryIDs: ids, members: members) }),
              let asked = thread.last(where: { $0.id == offer.messageID }),
              !SecretaryQuickSend.answered(asked, choices: offer.choices, store: store, target: router.chatTarget) else { return nil }
        return offer
    }

    var body: some View {
        let offer = self.offer
        #if os(macOS)
        // 제자리에서 스러진다. 대화의 높이는 한 번에 바뀐다.
        Group { row(offer) }.animation(store.panelDesk ? CEMotion.use(CEMotion.fade, reduce: reduceMotion) : nil, value: offer?.messageID)
        #else
        row(offer)
        #endif
    }

    #if os(macOS)
    private var gutter: CGFloat { ChatLook(desk: store.panelDesk, roomy: roomy).gutter }
    #endif

    @ViewBuilder private func row(_ offer: (messageID: String, choices: [String])?) -> some View {
        if let offer {
            let blocked = SecretaryQuickSend.blockReason(store: store, target: router.chatTarget)
            Group {
                #if os(macOS)
                TeamWrapLayout(spacing: 8, lineSpacing: 6) { pills(offer.choices, blocked: blocked) }
                    .frame(maxWidth: 880 - gutter * 2, alignment: .leading)
                    .padding(.horizontal, gutter).padding(.top, 8).padding(.bottom, store.panelDesk ? 28 : 2)
                    .frame(maxWidth: .infinity)
                #else
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) { pills(offer.choices, blocked: blocked) }.glassGroup(spacing: 6)
                }
                .scrollClipDisabled()
                #endif
            }
            .id(offer.messageID)
            .onChange(of: blocked) { _, now in if now == nil { store.clearBlockedSendNotice(targetMemberID: router.chatTarget) } }
            .transition(isMac ? .opacity : .move(edge: .bottom).combined(with: .opacity))
            #if DEBUG
            // 화면 견본: `--say <글>` 은 5초 뒤 그 글을 보낸다(샘플에서만, 움직임을 녹화할 때).
            .task {
                guard store.isDemo, let at = LaunchOptions.arguments.firstIndex(of: "--say"), LaunchOptions.arguments.indices.contains(at + 1) else { return }
                try? await Task.sleep(for: .seconds(5))
                if !Task.isCancelled { Task { await SecretaryQuickSend.send(LaunchOptions.arguments[at + 1], store: store, target: router.chatTarget) } }
            }
            #endif
            .accessibilityElement(children: .contain)
            .accessibilityLabel("빠른 답")
            .sensoryFeedback(.impact(weight: .light), trigger: sending) { _, now in now }
        }
    }

    @ViewBuilder private func pills(_ choices: [String], blocked: String?) -> some View {
        ForEach(Array(choices.enumerated()), id: \.offset) { index, choice in
            Button {
                guard !sending else { return }
                sending = true
                Task {
                    await SecretaryQuickSend.send(choice, store: store, target: router.chatTarget)
                    sending = false
                }
            } label: { Text(choice) }
            .modifier(QuickReplyButton(dimmed: blocked != nil))
            .layoutProbe("secretary.pill.\(index)")
            .disabled(sending)
            .keyboardShortcut(KeyEquivalent(Character("\(index + 1)")), modifiers: SecretaryQuickSend.shortcutModifiers)
            .help(blocked ?? (isMac ? String(localized: "\(choice) 보내기 · \(SecretaryQuickSend.shortcutLabel(index))") : String(localized: "\(choice) 보내기")))
            .accessibilityHint(blocked ?? String(localized: "이 말을 비서에게 보냅니다"))
        }
    }
}

/// A7: 비서 칸이 비었을 때(모드를 켠 직후) 가운데 한 줄 설명과 제안 단추 셋. 누르면 대표 글로 보내진다(빠른 답과 같은 단추·같은 길).
struct ChatSecretaryWelcome: View {
    @Environment(AppStore.self) private var store
    let targetMemberID: String?
    @State private var sending = false

    var body: some View {
        let blocked = SecretaryQuickSend.blockReason(store: store, target: targetMemberID)
        let hq = store.isHqFront
        VStack(spacing: 16) {
            if let character = store.secretaryCharacter {
                // iPhone 은 머리에 큰 아잉이가 이미 있다.
                if isMac { SecretaryAvatar(character: character, size: 120, lively: true) }
                Text(hq ? "안녕하세요, 본사 아잉이예요" : "안녕하세요, 아잉이예요").font(CEFont.pageTitle).foregroundStyle(CE.ink)
            }
            // 웹 빈 화면(.empty)의 본문 줄과 같은 14 / 1.55.
            Text(hq ? "새 프로젝트를 만들거나, 프로젝트와 상관없는 일을 맡겨 보세요."
                 : "할 일이나 궁금한 것을 편하게 말씀해 주세요. 일은 제가 PM에게 맡기고, 진행과 결재를 여기서 알려 드릴게요.")
                .font(ChatFont.emptyBody).foregroundStyle(CE.ink2)
                .ceLineHeight(14, 1.55)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { suggestions(blocked: blocked) }
                VStack(spacing: 8) { suggestions(blocked: blocked) }
            }
        }
        .padding(.horizontal, CESpace.l).padding(.vertical, isMac ? 64 : 48)
        .frame(maxWidth: .infinity)
        .layoutProbe("secretary.welcome")
        .sensoryFeedback(.impact(weight: .light), trigger: sending) { _, now in now }
        .onChange(of: blocked) { _, now in if now == nil { store.clearBlockedSendNotice(targetMemberID: targetMemberID) } }
    }

    @ViewBuilder private func suggestions(blocked: String?) -> some View {
        ForEach(ChatBubbleMetrics.welcomeSuggestions(hq: store.isHqFront), id: \.self) { text in
            Button {
                guard !sending else { return }
                sending = true
                Task {
                    await SecretaryQuickSend.send(text, store: store, target: targetMemberID)
                    sending = false
                }
            } label: { Text(text) }
            .buttonStyle(SecretaryPillStyle(dimmed: blocked != nil))
            .disabled(sending)
            .help(blocked ?? String(localized: "\(text) 보내기"))
            .accessibilityHint(blocked ?? String(localized: "이 말을 비서에게 보냅니다"))
        }
    }
}
