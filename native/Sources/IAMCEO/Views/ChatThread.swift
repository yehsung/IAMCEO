import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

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

struct ChatThread: View {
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
    /// 0.5.0: 열어 둔 결과 항목의 시트.
    @State private var results = ResultSheetHost()
    /// 0.5.1: 답장 말풍선에서 원글을 눌렀다.
    @State private var replyHost = ChatReplyHost()
    /// 원글로 가는 중이면 그 글. 닿으면 잠깐 밝힌다.
    @State private var quoteTarget: String?
    /// 0.5.0: 위를 읽는 중에 온 새 글 가운데 화면에 들어온 마지막 글(ChatNewMessages).
    @State private var seenNew: String?
    /// 0.5.0: 맨 아래에서 위로 넘겨, 떠 있는 빠른 답이 지나가는 글을 가리게 됐다(iPhone). 그동안 빠른 답이 물러난다.
    @State private var liftedFromReplies = false
    /// 0.4.0: 글 목록에서 셈한 행. 재료가 같으면 다시 셈하지 않는다.
    @State private var rowMemo = ChatRowMemo()
    @Environment(\.chatRoomy) private var roomy
    /// 0.3.4: 방금 도착해 떠오를 글.
    @State private var arrivals = ChatArrivals()
    @State private var glideRoom = false
    @State private var settledPillSpace: CGFloat = 0
    @ScaledMetric(relativeTo: .subheadline) private var pillRow: CGFloat = 48
    @Environment(DraftStore.self) private var drafts
    @State private var glideRoomTask: Task<Void, Never>?
    /// 대화를 연 뒤 자리를 잡았는가. 여는 동안에는 움직임 없이 바로 맨 아래에 붙인다.
    @State private var settled = false
    /// 앞서 이 대화를 떠날 때의 마지막 글과 돌아온 때('여기부터 새 글' 줄). 다음에 떠났다 돌아올 때 새로 정한다.
    @State private var readMark: ChatReadMark?
    @State private var presence = ChatPresence()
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
    private var look: ChatLook { ChatLook(desk: store.panelDesk, roomy: roomy) }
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
    /// 0.3.4: 보내기를 누른 바로 그때 그리는 내 글(메신저 모양의 비서 칸). 서버 글과 id 가 같아, 확인이 오면 제자리에서 바뀐다.
    /// 0.4.0: 답을 못 받아 '확인 중'인 글은 Mac 을 포함한 어느 대화에서나 그린다(입력칸에서도 대화에서도 사라져 잃은 것처럼 보이지 않게).
    private var echo: Message? {
        guard !showingContext, let echo = store.sendingEcho(to: targetMemberID) else { return nil }
        if echo.delivery == "checking" { return echo }
        return ChatBubbleMetrics.messenger(desk: store.panelDesk) && store.isSecretaryThread(targetMemberID) ? echo : nil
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
    /// 행을 셈할 재료. 몸체를 다시 계산할 때마다 만들지만 견주기만 하고, 셈은 달라졌을 때만 한다.
    private var rowInput: ChatRowInput {
        let secretaryThread = scope.isSecretaryThread, look = self.look
        // 0.3.1(A3): 대화 안 요청 카드. 새 서버(capabilities.secretaryChat)의 비서 칸만, 보관함은 빼고.
        let cards = scope.mode != nil && secretaryThread && store.serverSecretaryChat && !store.isArchive
        let messenger = secretaryThread && look.messenger
        return ChatRowInput(messages: ChatThreadContent(items: displayed), members: secretaryThread ? store.members : [],
                            secretaryIDs: secretaryThread ? store.secretaryMemberIDs : [], requests: cards ? store.requestBoard.all.map(store.shownRequest) : [],
                            decisions: messenger && store.serverSecretaryChat && !store.isArchive ? store.decisions.filter(\.answersInChat) : [],
                            secretaryThread: secretaryThread, archive: store.isArchive, messenger: messenger, look: look,
                            day: Calendar.current.startOfDay(for: Date()), readMark: readMark)
    }
    private var rowPlan: ChatRowPlan { rowMemo.plan(for: rowInput) }
    /// 0.3.1: 행을 그릴 때 함께 넘기는 값. 한 번 셈해 모든 행이 같이 쓴다.
    private func rowContext(_ plan: ChatRowPlan) -> ChatRowContext {
        ChatRowContext(replies: plan.replies, unresolved: scope.unresolvedIDs,
                       showsTarget: ChatHistoryKey.showsTargets(in: scope.historyScope),
                       secretaryThread: plan.secretaryThread, requestCards: plan.requestCards, decisionCards: plan.decisionCards,
                       messenger: plan.messenger, look: plan.look, latestMine: plan.latestMine,
                       answerable: plan.secretaryThread && store.serverFeatures.messageReplies && !store.isArchive && store.projectArchived != true,
                       sending: echo?.id)
    }

    /// 행 하나(날짜 구분 줄 또는 글). 강조 테두리, 위치 보고, scroll id,
    /// 행 위 간격(위치 보고 밖이라 되돌리기는 행 자체에 닿는다). 간격·줄 높이·글자는 0.3.0 과 같다.
    @ViewBuilder private func rowView(_ row: ChatThreadRow, context: ChatRowContext) -> some View {
        switch row {
        case .day(_, let label, let gap): ChatDaySeparator(label: label, plain: context.messenger).padding(.top, CESpace.scaled(gap))
        case .unread(let gap): ChatUnreadSeparator().padding(.top, CESpace.scaled(gap))
        case .message(let message, let gap, let bubble, let groupEnd):
            let highlighted = anchor.highlightedMessageID?.utf8.elementsEqual(message.id.utf8) == true
            ChatMessageRow(message: message, isLatestProblem: context.unresolved.contains(message.id),
                           showsTarget: context.showsTarget,
                           hidesWaits: context.replies.contains(message.id),
                           secretaryThread: context.secretaryThread, bubble: bubble, groupEnd: groupEnd,
                           requestCards: context.requestCards[message.id] ?? [],
                           showsDecisionCard: message.decisionId.map { _ in context.decisionCards.contains(message.id) } ?? true,
                           highlighted: highlighted, joinsAbove: bubble && gap == context.look.groupGap,
                           latestMine: context.latestMine.map { $0.utf8.elementsEqual(message.id.utf8) } ?? true,
                           answerable: context.answerable && ChatReply.accepts(message) && context.sending?.utf8.elementsEqual(message.id.utf8) != true)
                .overlay {
                    // 비서 말풍선은 말풍선 모양에 강조를 그린다(행은 칸 전체 폭이고 묶음 끝 시각이 테두리 아래에 깔렸다, 검토 app-ui-10).
                    if highlighted && !(bubble && !message.mine && message.kind != "시스템") && !(context.messenger && message.mine) {
                        RoundedRectangle(cornerRadius: CERadius.card).strokeBorder(CE.accent, lineWidth: 2)
                            .allowsHitTesting(false)
                    }
                }
                // 0.3.4: 방금 도착한 글은 말하는 쪽에서 떠오른다. 위치 보고(chatScrollRow) 안쪽이라 배치는 처음부터 끝난 값이다.
                .modifier(ChatArrivalEffect(id: message.id, mine: message.mine, unfolds: !isMac && bubble && !message.mine && context.messenger && CE.style.bubble != .flat, in: arrivals))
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
                let plan = rowPlan
                let context = rowContext(plan)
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
                    ForEach(plan.rows) { row in rowView(row, context: context) }
                    // 0.3.2: 답 줄·아래 여백·맨 아래 표시도 글과 같은 LazyVStack 에 둔다. 밖에 두면 그 자리는 목록이 어림한 높이로 정해져, 어림이 어긋난
                    // 문서에서는 맨 아래로 굴려도 글이 없는 빈 자리였다(iPhone 첫 열기·탭 돌아오기, 12-22). 0.3.1 처럼 맨 아래 글들을 밖의 VStack 으로
                    // 나누면 앞쪽 글이 그 뒤에 겹친다(라이브 DB 사본 72~397pt). 안에 두면 늘 마지막 글 바로 아래다.
                    if !context.replies.isEmpty {
                        ChatReplyIndicators(messages: plan.replyMessages, names: replyNames, secretaryThread: context.secretaryThread)
                            .chatScrollRow(id: ChatThreadLayout.replyLineRow, coordinateSpace: scopeID)
                            .id(ChatThreadLayout.replyLineID)
                            .padding(.top, 12)
                    }
                    // The web's 44pt bottom keeps the last line clear of the composer's fade; the marker after it is the true end
                    // of the content, so scrolling to it shows that bottom space too.
                    Color.clear.frame(height: 1).id(Self.bottomID)
                        .chatScrollRow(id: "history-bottom", coordinateSpace: scopeID)
                        .accessibilityHidden(true)
                        .padding(.top, context.messenger ? (isMac ? 30 : 10) + pillSpace : CEContentColumn.bottomSpace)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background { ChatScrollHostProbe(anchor: anchor, scope: scopeID).frame(width: 0, height: 0) }
                // The one content column (880 with 24 gutters, so cards and bubbles line up with the docked composer).
                // 새 글이 붙는 동안의 빈 자리는 LazyVStack 밖의 여백이다. 안에 조건부 행으로 두면 목록의 배치가 끝없이 돌아 앱이 굳는다(12-23 시험).
                // 0.4.0: 세 칸 화면은 여백 40(좁으면 20). 글 폭은 입력칸과 같이 많아야 800 이다. 다른 화면은 ceContentColumn 과 같은 값이다.
                .padding(.horizontal, look.gutter)
                .padding(.top, 14).padding(.bottom, !isMac && context.messenger && needsGlideRoom(pillSpace: pillSpace) ? 72 : 0)
                .frame(maxWidth: 880)
                .frame(maxWidth: .infinity)
            }
            .environment(\.chatLook, look)
            .environment(replyHost)
            .modifier(ChatThreadBottomAnchor())
            .chatScrollAnchoring(anchor, scope: scopeID)
            .id(listGeneration)
            .background(GeometryReader { geometry in
                Color.clear.onAppear { if viewportHeight != geometry.size.height { viewportHeight = geometry.size.height } }
                    .onChange(of: geometry.size) { old, size in
                        if viewportHeight != size.height { viewportHeight = size.height }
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
            #if os(macOS)
            .overlay(alignment: .bottom) { DeskReplyFade() }
            #endif
            .overlay(alignment: .bottom) {
                ZStack {
                    if !displayed.isEmpty && (!pinned || showingContext) {
                        // 빠른 답은 이 단추가 보이는 동안 물러나 있다(repliesAway). 그 자리를 띄우지 않는다.
                        jumpButton(proxy).transition(reduceMotion || isMac ? .opacity : .scale(scale: 0.7, anchor: .bottom).combined(with: .opacity))
                    }
                }
                .animation(isMac ? CEMotion.use(CEMotion.fade, reduce: reduceMotion) : .snappy(duration: 0.26), value: pinned)
            }
            #if os(iOS)
            // 빠른 답: 입력칸 바로 위, 목록이 남겨 둔 자리(pillSpace)에 뜬다. 목록 안이라 손가락이 닿는다.
            .overlay(alignment: .bottom) {
                ChatQuickReplies().fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 16)
                    .animation(.snappy(duration: 0.3), value: store.sendingEcho(to: targetMemberID)?.id ?? store.messages.last?.id)
                    // 목록이 남기는 자리(pillSpace)는 그대로다. 높이를 바꾸지 않고 보이기만 바꾼다.
                    .opacity(repliesAway ? 0 : 1).allowsHitTesting(!repliesAway).accessibilityHidden(repliesAway)
                    .animation(CEMotion.use(CEMotion.fade, reduce: reduceMotion), value: repliesAway)
            }
            #endif
            .overlay(alignment: .top) { focusNotice }
            .modifier(ResultSheets(host: results))
            #if DEBUG
            .task(id: started) { await playSample() }
            #endif
            .simultaneousGesture(DragGesture(minimumDistance: 8).onChanged { _ in
                if !dragging { dragging = true; wasInteracting = false }
            }.onEnded { _ in dragging = false; wasInteracting = false })
            .onAppear {
                isVisible = true
                // 0.3.1(F3): iPhone 은 탭을 바꾸면 onDisappear·onAppear 가 온다. 숨어 있는 동안 버려진 따라가기를 다시 한다.
                presenceChanged(presence.update(shown: true, tabVisible: tabVisible))
                if started { catchUp(proxy) }
            }
            .onChange(of: tabVisible) { _, visible in
                presenceChanged(presence.update(tabVisible: visible))
                if visible { catchUp(proxy) }
            }
            .onChange(of: router.latestChatRequest) { _, _ in if isVisible, started { jump(proxy) } }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background { presenceChanged(presence.update(background: true)) }
                guard phase == .active else { return }
                presenceChanged(presence.update(background: false))
                catchUp(proxy)
            }
            .task(id: store.connectionStatus) {
                await store.activateHistory(ownerID: historyOwnerID, targetMemberID: targetMemberID)
            }
            #if os(iOS)
            .task(id: secretaryNoticeKey) { await clearSecretaryNotices() }
            #endif
            .task(id: router.chatMessageID.map { Data($0.utf8) }) { await openMessage() }
            .onChange(of: focus.revision) { _, _ in showFocusedMessage(proxy) }
            .onChange(of: replyHost.jump) { _, jump in if let jump { open(original: jump.messageID, proxy: proxy) } }
            .onDisappear {
                presenceChanged(presence.update(shown: false))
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
                // 결과를 모르게 된 대기열 글은 대표가 방금 누른 것이 아니다. 읽던 자리를 옮기지 않는다.
                guard id != nil, echo?.delivery == "queued", started, loaded else { return }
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

    private func presenceChanged(_ change: ChatPresence.Change?) {
        switch change {
        case .left?: leaveReadMark()
        case .returned?: takeReadMark()
        case nil: break
        }
    }
    /// 보고 있던 비서 대화를 떠난다(앱이 뒤로 가거나, 다른 탭이나 다른 화면으로). 여기까지 온 글을 적어 둔다.
    private func leaveReadMark() {
        guard started, let projectID, scope.isSecretaryThread, !store.isArchive, !showingContext,
              let id = displayed.last(where: { $0.delivery != "checking" })?.id else { return }
        ChatReadMark.save(id, namespace: namespace, projectID: projectID, defaults: store.navigationDefaults)
    }
    private func takeReadMark() {
        guard let projectID, scope.isSecretaryThread, !store.isArchive else { readMark = nil; return }
        readMark = ChatReadMark.load(namespace: namespace, projectID: projectID, defaults: store.navigationDefaults).map { ChatReadMark(messageID: $0, returnedAt: Date()) }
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
        if store.roomsHidden {
            // 팀 칸이 없는 화면: 다른 칸의 글은 한 장으로 열고 대화는 읽던 자리로 둔다.
            switch destination {
            case .member, .team: router.chatMessageID = nil; router.showRecord(messageID: id); return
            case .project, .owner, .unknown: break
            }
        }
        switch destination {
        case .member(let memberID): router.openChat(memberID, messageID: id)
        case .project, .owner: router.openChat(nil, messageID: id)
        case .team:
            guard let pm = store.secretaryPMID else { return }
            router.openChat(pm, messageID: id)
        case .unknown: return
        }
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
        glideRoom || (started && (echo?.delivery == "queued" || settled && (pillSpace != settledPillSpace || items.last?.id != displayed.last?.id)))
    }
    /// 입력칸 위에 떠 있는 빠른 답 줄의 자리(없으면 0).
    private var pillSpace: CGFloat {
        // Mac 의 빠른 답은 목록 밖의 줄이다. 여기서 쓰던 글을 읽지 않아야 글자를 칠 때마다 대화가 다시 셈해지지 않는다.
        !isMac && ChatBubbleMetrics.messenger && ChatQuickReplies.offer(store: store, router: router, drafts: drafts) != nil ? pillRow : 0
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
        if wasInteracting != anchor.isInteracting { wasInteracting = anchor.isInteracting }
        noteLifted(frames)
        // 0.4.0: 오른쪽 칸을 여닫아 줄바꿈이 다시 됐다. 위의 어림이 크게 바뀌어 읽던 행이 화면 밖으로 나갔으면 그 행으로 되돌린다
        // (행이 아직 보이면 아래의 '읽던 자리 지키기'가 맞춘다).
        let width = frames.values.map(\.width).max() ?? 0
        let rewrapped = blankWatch.rowWidth > 0 && width > 0 && abs(blankWatch.rowWidth - width) > 0.5
        if width > 0 { blankWatch.rowWidth = width }
        if isMac, rewrapped, !pinned, restoring == nil, !anchor.isInteracting, !anchor.isPreservingPosition,
           let reading, frames[reading.messageID] == nil, contains(row: reading.messageID) {
            beginRestoring(ChatHistoryAnchor(messageID: reading.messageID, offset: Double(reading.top)), proxy: proxy)
            let revision = scrollRevision
            Task { @MainActor in
                await Task.yield()
                guard isVisible, scrollRevision == revision, restoring != nil else { return }
                roll(proxy, to: reading.messageID, .top)
            }
            return
        }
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
                // 새 글 알약이나 답장의 원글로 온 자리가 이미 맨 아래일 수 있다. 위치 보고가 더 오지 않을 수 있어, 붙어 있는지와 읽던 자리를 바로 아래에서 정한다.
                let chosen = [seenNew, quoteTarget].contains { $0.map(chatMessageRowID) == restoring.messageID }
                finishRestoring(restoring)
                guard abs(moved) <= 0.5, chosen else { return }
            } else { return }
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
                if anchor.isInteracting || nearBottom, pinned != nearBottom { pinned = nearBottom }
                if pinned && !nearBottom && !anchor.isInteracting && !blankWatch.gliding { follow = true }
            } else if anchor.isInteracting { if pinned { pinned = false } }
            // 0.3.2: 맨 아래 표시도 LazyVStack 안이라 화면에서 멀면 위치가 없다. 붙어 있었으면(내용이 크게 늘었다) 따라간다.
            else if pinned && !blankWatch.gliding { follow = true }
            let seen = ChatScrollAnchor.firstVisible(frames: frames, viewportHeight: viewportHeight)
            if reading != seen { reading = seen }
            if let reading { blankWatch.lastReading = reading }
            savePositionCalmly()
            noteSeen(frames)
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
        return rowPlan.replies.isEmpty ? chatMessageRowID(last.id) : ChatThreadLayout.replyLineID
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
        if let id = quoteTarget, target.messageID == chatMessageRowID(id) { anchor.highlight(messageID: id, duration: Self.quoteGlow); announceOriginal(id) }
        else if let id = focus.messageID, target.messageID == chatMessageRowID(id) { anchor.highlight(messageID: id) }
        quoteTarget = nil
    }

    /// F6: 읽던 자리(저장된 자리·알림·글 링크 초점·빈 화면 고치기)로 되돌린다. 그 행의 위치가 보고될 때까지 그쪽으로
    /// 한 화면씩 움직이고(restoreTries 번까지), 그래도 그대로면 되돌리기를 풀어 observe 가 다시 돈다(예전에는 영영 멈췄다).
    private func beginRestoring(_ target: ChatHistoryAnchor, proxy: ScrollViewProxy) {
        restoring = target; quoteTarget = nil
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

    /// 0.5.0: 새 글 알약을 눌렀다. 그 글의 첫머리로 간다(알림에서 연 글과 같은 길). 맨 아래에 붙이지 않고, 강조도 하지 않는다.
    private func open(new id: String, proxy: ScrollViewProxy) {
        let rowID = chatMessageRowID(id)
        scrollRevision = UUID()
        anchor.cancelPreservation(); anchor.clearHighlight(); reading = nil; followID = nil; positionError = false
        if let queued { displayed = queued; self.queued = nil }
        guard contains(row: rowID) else { jump(proxy); return }
        pinned = false; seenNew = id
        let revision = scrollRevision
        beginRestoring(ChatHistoryAnchor(messageID: rowID, offset: 0), proxy: proxy)
        Task { @MainActor in
            await Task.yield()
            guard isVisible, scrollRevision == revision else { return }
            roll(proxy, to: rowID, .top)
        }
    }

    private static let quoteGlow: Duration = .seconds(1)
    /// 테두리가 밝아지는 것은 눈으로만 보인다. 화면을 읽어 주는 도구에는 원래 글을 말해 준다.
    private func announceOriginal(_ id: String) {
        guard let said = store.state?.messages.first(where: { $0.id == id }) else { return }
        chatAnnounce(String(localized: "원래 글: \(chatSelectionText(title: said.mine ? "" : said.title, body: said.body))"))
    }
    /// 0.5.1: 답장 말풍선에서 누른 원글로 간다. 다 보이면 움직이지 않고 밝히기만 한다. 목록에 없는 옛 글은 글 링크와 같은 길(앞뒤 글 보기)로 연다:
    /// 쪽을 이어 불러오면 긴 대화가 느려지고 목록이 흔들린다.
    private func open(original id: String, proxy: ScrollViewProxy) {
        let rowID = chatMessageRowID(id)
        guard contains(row: rowID) else {
            guard store.connectionStatus == .connected else {
                router.navigationNotice = String(localized: "연결이 끊겨 예전 글을 불러오지 못했습니다. 연결되면 다시 눌러 주세요.")
                return
            }
            router.openChat(router.chatTarget, messageID: id)
            return
        }
        if ChatThreadLayout.showsWhole(blankWatch.frames[rowID], viewportHeight: viewportHeight) {
            anchor.highlight(messageID: id, duration: Self.quoteGlow)
            announceOriginal(id)
            return
        }
        scrollRevision = UUID()
        anchor.cancelPreservation(); anchor.clearHighlight(); reading = nil; followID = nil; positionError = false
        if let queued { displayed = queued; self.queued = nil }
        pinned = false
        let revision = scrollRevision
        beginRestoring(ChatHistoryAnchor(messageID: rowID, offset: 0), proxy: proxy)
        quoteTarget = id
        Task { @MainActor in
            await Task.yield()
            guard isVisible, scrollRevision == revision else { return }
            roll(proxy, to: rowID, .top)
        }
    }

    /// 새 글이 화면에 들어왔으면 알약에서 뺀다. 새 글이 있을 때만 셈한다.
    private func noteSeen(_ frames: [String: CGRect]) {
        guard !pinned, let unread = history?.unreadCount, unread > 0, scope.isSecretaryThread, !showingContext else { return }
        if let seen = ChatNewMessages.seen(ChatNewMessages.fresh(baseItems, unread: unread, seen: seenNew), frames: frames, viewportHeight: viewportHeight) { seenNew = seen }
    }

    private var repliesAway: Bool { !pinned || liftedFromReplies || showingContext }
    /// 맨 아래에 붙은 채 내용이 늘어 잠깐 밀린 것은 세지 않는다. 사람이 넘긴 만큼은 손을 떼도 그대로 둔다.
    private func noteLifted(_ frames: [String: CGRect]) {
        guard !isMac else { return }
        let away = frames["history-bottom"].map { $0.maxY > viewportHeight + 24 } ?? true
        let lifted = away && (liftedFromReplies || anchor.isInteracting || !pinned)
        if liftedFromReplies != lifted { liftedFromReplies = lifted }
    }

    #if DEBUG
    /// 화면 견본: `--result-card open` 은 첫 항목을 열고, `--unread-pill` 은 위로 넘긴 뒤 새 글을 받는다. `--reply-sample band` 는 답장 띠를 세운다.
    private func playSample() async {
        if started, store.isDemo, scope.isSecretaryThread, SampleReply.band, let message = displayed.last(where: { $0.id == SampleReply.lastID }) {
            ChatReply.pick(message, store: store, router: router, reduceMotion: true)
        }
        guard started, store.isDemo, scope.isSecretaryThread, SampleResultCard.opens || SampleResultCard.unread,
              (try? await Task.sleep(for: .milliseconds(1500))) != nil else { return }
        if SampleResultCard.opens, let message = displayed.first(where: { $0.id == SampleResultCard.messageID }), let sections = MarkdownSectionsCache.sections(message.body) {
            results.shown = ResultSheetItem(messageID: message.id, author: message.memberId, text: message.body, sections: sections, index: 0)
        }
        guard SampleResultCard.unread, !displayed.contains(where: { $0.id == SampleResultCard.unreadID }) else { return }
        // 손으로 넘긴 것이 아니라서 읽던 자리로 되돌아가거나 다시 붙을 수 있다. 떠난 채로 멈출 때까지 넘긴다.
        for _ in 0..<6 {
            pinned = false; reading = nil
            anchor.adjustOffset(by: -600)
            guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
            if !pinned { break }
        }
        guard (try? await Task.sleep(for: .milliseconds(800))) != nil else { return }
        store.sampleServer?.postNewSample()
    }
    #endif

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
        let secretary = scope.isSecretaryThread && !showingContext
        let unread = history?.isBridging == true ? 0 : history?.unreadCount ?? 0
        // 끝에 덧그리는 내 글(echo)은 안 읽은 글 수에 들지 않으므로 뺀 목록에서 센다.
        let fresh = secretary ? ChatNewMessages.fresh(baseItems, unread: unread, seen: seenNew) : []
        let count = secretary ? fresh.count { !$0.mine } : unread
        let new = ChatNewMessages.first(fresh)
        let action = {
            if showingContext { returnToLatest() }
            jump(proxy)
        }
        let label = HStack(spacing: 6) {
            Image(systemName: "arrow.down").font(.ceSystem(size: 11, weight: .semibold))
            Text(count > 0 ? "새 글 \(count)개" : "맨 아래로").monospacedDigit()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(count > 0 ? "새 글 \(count)개, 맨 아래로 이동" : "맨 아래로 이동")
        Group {
            if let new {
                ChatNewMessagePill(line: ChatNewMessages.line(new), character: store.shownCharacter) { open(new: new.id, proxy: proxy) }
            } else if !isMac, scope.isSecretaryThread {
                let press = Button(action: action) { label.font(.subheadline.weight(.semibold)).padding(.horizontal, count > 0 ? 0 : 14) }
                if count > 0 {
                    press.systemGlassButton(prominent: true).buttonBorderShape(.capsule).tint(CE.borderless ? CE.accentFill : CE.violet)
                } else {
                    // 0.5.0: 유리는 뒤의 글이 비쳐 겹쳐 읽혔다.
                    press.buttonStyle(ChatFloatingPillStyle())
                }
            } else if count > 0 {
                Button(action: action) { label }.ceProminentButton()
            } else if CE.macClean {
                Button(action: action) { label }.buttonStyle(MacRaisedButtonStyle())
            } else {
                Button(action: action) { label }.ceSecondaryButton()
            }
        }
        .controlSize(.small)
        .padding(.bottom, 16)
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
            guard a.choices == b.choices && a.memory == b.memory && a.ownerMemory == b.ownerMemory && a.sources == b.sources && a.replyTo == b.replyTo && a.quote == b.quote else { return false }
            guard a.fileIds.map({ Data($0.utf8) }) == b.fileIds.map({ Data($0.utf8) })
                && a.supersedes.map({ Data($0.utf8) }) == b.supersedes.map({ Data($0.utf8) })
                && a.supersededBy.map({ Data($0.utf8) }) == b.supersededBy.map({ Data($0.utf8) })
                && a.deliveryInfo?.count == b.deliveryInfo?.count else { return false }
            guard zip(a.deliveryInfo ?? [], b.deliveryInfo ?? []).allSatisfy({ x, y in
                x.deliveryId == y.deliveryId && x.memberId == y.memberId && x.waitReason == y.waitReason
                    && x.waitingSince == y.waitingSince && x.runLimit?.used == y.runLimit?.used && x.runLimit?.limit == y.runLimit?.limit
                    && x.runLimit?.scope == y.runLimit?.scope && x.interject == y.interject
            }) else { return false }
            return a.attachments.count == b.attachments.count && zip(a.attachments, b.attachments).allSatisfy { x, y in
                x.id == y.id && x.name == y.name && x.mime == y.mime && x.size == y.size
                    && x.url == y.url && x.path == y.path && x.isImage == y.isImage
            }
        }
    }
}

/// Web empty state (.empty): centred 16 / 600 title at −.01em and a 14 line at the body's 1.55, no icon.
struct ChatEmpty: View {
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
    /// 떠나 있던 사이 온 글이 시작되는 자리.
    case unread(gap: CGFloat)
    var id: String {
        switch self {
        case .unread: "unread"
        case .day(let id, _, _): id
        case .message(let message, _, _, _): chatMessageRowID(message.id)
        }
    }
}

/// 0.4.0: 행을 정하는 재료. 이것이 같으면 행도 같다.
struct ChatRowInput: Equatable {
    var messages = ChatThreadContent(items: [])
    /// 비서 칸에서만 채운다(비서가 쓴 글을 가른다).
    var members: [Member] = []
    var secretaryIDs: Set<String> = []
    /// 대화 안 요청 카드로 그릴 요청.
    var requests: [OwnerRequest] = []
    /// 대화 안에서 답하는 결재(메신저 모양에서만). 카드의 제목과 같은 말풍선을 뺄 때 본다.
    var decisions: [Decision] = []
    var secretaryThread = false
    var archive = false
    var messenger = false
    var look = ChatLook()
    /// 날짜 줄의 '오늘'·'어제'가 바뀌는 날.
    var day = Date.distantPast
    /// 떠날 때 마지막으로 있던 글. 그 뒤에 온 비서 글 앞에 '여기부터 새 글' 줄을 둔다.
    var readMark: ChatReadMark?
}

/// 행과, 행을 그릴 때 함께 쓰는 값.
@MainActor struct ChatRowPlan {
    let rows: [ChatThreadRow]
    /// 답 줄이 대신 말하는 내 글, 답 줄을 셈할 글.
    let replies: Set<String>
    let replyMessages: [Message]
    /// 0.3.1(A1): 비서 칸에서 받은 말풍선으로 그릴 글(비서가 쓴 글). 다른 칸은 비어 있다.
    let bubbles: Set<String>
    let requestCards: [String: [OwnerRequest]]
    let decisionCards: Set<String>
    let latestMine: String?
    let secretaryThread: Bool
    let messenger: Bool
    let look: ChatLook

    init(_ input: ChatRowInput) {
        let messages = input.messages.items
        secretaryThread = input.secretaryThread; messenger = input.messenger; look = input.look
        replyMessages = input.archive ? [] : ChatReplyFeed.relevant(messages)
        replies = Set(ChatReplyBoard.statuses(replyMessages, names: [:]).map(\.messageID))
        let bubbles = input.secretaryThread
            ? Set(messages.filter { AppStore.isSecretaryMessage($0, secretaryIDs: input.secretaryIDs, members: input.members) }.map(\.id)) : []
        self.bubbles = bubbles
        let cards = input.requests.isEmpty ? [:] : RequestCardPlacement.anchors(input.requests, shown: Set(messages.map(\.id)))
        requestCards = cards
        // 0.3.1(A4): 결재 하나에 카드 하나. 같은 결재를 가리키는 비서 글 가운데 가장 최근 글만 다 열린 카드를 그린다.
        let owners = Set(ChatSecretaryRow.decisionCardOwners(messages, bubbles: bubbles).values)
        decisionCards = owners
        latestMine = messages.last(where: \.mine)?.id
        var spacing = ChatCardSpacing()
        if input.messenger {
            let decisions = Dictionary(input.decisions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
            for message in messages {
                let decision = owners.contains(message.id) ? message.decisionId.flatMap { decisions[$0] } : nil
                if decision != nil || cards[message.id] != nil { spacing.ends.insert(message.id) }
                if let decision, ChatSecretaryRow.parts(message, card: decision).isEmpty { spacing.starts.insert(message.id) }
            }
        }
        rows = chatThreadRows(messages, bubbles: bubbles, clock: input.messenger, look: input.look, cards: spacing,
                              unread: input.readMark?.firstNew(in: messages, bubbles: bubbles))
    }
}

/// 카드로 끝나는 글과 카드로 시작하는 글(말풍선 없이 카드만 남은 글). 메신저 모양에서 카드 앞뒤에 틈을 더 둔다.
struct ChatCardSpacing: Equatable {
    var starts: Set<String> = []
    var ends: Set<String> = []
}

/// 마지막 재료와 그 셈. 참조라 바꿔도 몸체를 다시 계산하지 않는다.
@MainActor final class ChatRowMemo {
    private var key: ChatRowInput?
    private var cached: ChatRowPlan?
    private(set) var builds = 0
    func plan(for input: ChatRowInput) -> ChatRowPlan {
        if let cached, key == input { return cached }
        let plan = ChatRowPlan(input)
        key = input; cached = plan; builds += 1
        return plan
    }
}

/// 이 대화를 보고 있는가. 떠날 때와 돌아올 때를 한 번씩만 알린다. 다른 탭에 있거나 앱이 뒤에 있는 동안에도 목록은 새 글을 받으므로,
/// 이미 떠난 뒤의 신호(다른 탭에서 화면을 끔, 숨은 탭의 onDisappear)로 그때의 마지막 글을 '본 글'로 적지 않는다.
struct ChatPresence: Equatable {
    enum Change { case left, returned }
    private var shown = false, tabVisible = true, background = false
    private var here: Bool { shown && tabVisible && !background }

    mutating func update(shown: Bool? = nil, tabVisible: Bool? = nil, background: Bool? = nil) -> Change? {
        let before = here
        if let shown { self.shown = shown }
        if let tabVisible { self.tabVisible = tabVisible }
        if let background { self.background = background }
        return here == before ? nil : here ? .returned : .left
    }
}

/// 비서 대화를 떠날 때 마지막으로 있던 글(프로젝트마다 하나, 기기에 남긴다). 돌아왔을 때 그 뒤에 비서 글이 둘 이상 와 있으면 그 자리에 줄을 긋는다.
/// 한 개뿐이면 맨 아래에 바로 보이므로 긋지 않는다. 보고 있는 동안 온 글은 세지 않는다. 여는 자리는 맨 아래 그대로다.
struct ChatReadMark: Equatable {
    let messageID: String
    let returnedAt: Date

    func firstNew(in messages: [Message], bubbles: Set<String>) -> String? {
        guard !bubbles.isEmpty, let mark = messages.lastIndex(where: { $0.id.utf8.elementsEqual(messageID.utf8) }) else { return nil }
        var first: String?, count = 0
        for message in messages[messages.index(after: mark)...] {
            guard let date = parseISODate(message.at), date <= returnedAt else { break }
            // 그 사이 다른 기기에서 답했으면 거기까지는 읽은 것이다.
            if message.mine { first = nil; count = 0 }
            else if bubbles.contains(message.id) { first = first ?? message.id; count += 1 }
        }
        return count >= 2 ? first : nil
    }

    private static let defaultsKey = "iamceo.chat.readMarks.v1"
    private static func key(_ namespace: String, _ projectID: String) -> String { "\(namespace)|\(projectID)" }
    static func save(_ id: String, namespace: String, projectID: String, defaults: UserDefaults?) {
        guard let defaults else { return }
        var marks = defaults.dictionary(forKey: defaultsKey) as? [String: String] ?? [:]
        guard marks[key(namespace, projectID)] != id else { return }
        marks[key(namespace, projectID)] = id
        defaults.set(marks, forKey: defaultsKey)
    }
    static func load(namespace: String, projectID: String, defaults: UserDefaults?) -> String? {
        (defaults?.dictionary(forKey: defaultsKey) as? [String: String])?[key(namespace, projectID)]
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
    /// 0.3.1(A3): 글 id → 그 글 아래에 붙일 요청 카드. 비서 칸·새 서버가 아니면 비어 있다.
    var requestCards: [String: [OwnerRequest]] = [:]
    /// 0.3.1(A4): 결재 카드를 다 열린 카드로 그릴 비서 글(같은 결재를 가리키는 글 가운데 가장 최근 것).
    var decisionCards: Set<String> = []
    /// 0.3.4: 비서 칸의 메신저 모양(iPhone, 0.4.0 Mac 의 세 칸 화면).
    var messenger = false
    var look = ChatLook()
    /// 내 글 가운데 가장 최근 글.
    var latestMine: String?
    /// 0.5.1: 이 대화의 글에 답장할 수 있다. `sending`: 아직 서버로 가는 중이라 답장할 수 없는 내 글.
    var answerable = false
    var sending: String?
}

/// Which side of the thread a message sits on (my bubbles, report cards, centred system pills).
/// 0.3.1: `bubble` 은 비서 칸의 받은 말풍선(chatThreadRows 가 정한다, chatSide 는 돌려주지 않는다).
enum ChatSide { case mine, report, system, bubble }
func chatSide(_ message: Message) -> ChatSide {
    message.mine ? .mine : message.kind == "시스템" ? .system : .report
}

/// Swift String identity folds canonically equivalent IDs; the server's BINARY IDs must remain distinct.
func chatMessageRowID(_ id: String) -> String { "m:" + Data(id.utf8).base64EncodedString() }

@MainActor func chatAnnounce(_ text: String) {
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
/// 0.3.4 `clock`(iPhone 비서 칸): 글마다 시각을 다는 대신, 날이 바뀌거나 30분 넘게 떨어진 곳에 가운데 시각 한 줄(Mac '오늘 14:20'·'15:05', iPhone '오늘 오후 2:20').
/// `unread`: 이 글 앞에 '여기부터 새 글' 줄을 둔다(ChatReadMark).
/// 0.4.0 `look`: Mac 의 세 칸 화면은 같은 사람 2·바뀌는 곳 12. `cards`: 카드 앞뒤는 2분 안이라도 틈을 더 둔다.
@MainActor func chatThreadRows(_ messages: [Message], bubbles: Set<String> = [], clock: Bool = false, look: ChatLook = ChatLook(),
                               cards: ChatCardSpacing = ChatCardSpacing(), unread: String? = nil) -> [ChatThreadRow] {
    // Mac 의 메신저 모양.
    let tight = isMac && clock
    let twelve = clock && !isMac && ScheduleText.twelveHour
    func moment(_ date: Date, _ at: String, day: Bool) -> String {
        if !isMac { return ChatDates.moment(date, twelve: twelve) }
        return day ? "\(ChatDates.dayLabel(date)) \(clockTime(at))" : clockTime(at)
    }
    var rows: [ChatThreadRow] = []
    rows.reserveCapacity(messages.count + 4)
    var lastDay: String?
    var used = Set<String>()
    var previous: (side: ChatSide, date: Date?)?
    var previousCard = false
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
                rows.append(.day(id: id, label: clock ? moment(date, message.at, day: true) : ChatDates.dayLabel(date), gap: rows.isEmpty ? 10 : 20))
                lastDay = day
                afterDay = true
            }
        }
        if clock, !afterDay, let before = previous?.date, let date, date.timeIntervalSince(before) >= ChatBubbleMetrics.clockGap {
            rows.append(.day(id: "time:\(chatMessageRowID(message.id))", label: moment(date, message.at, day: false), gap: 18))
            afterDay = true
        }
        if let unread, message.id == unread {
            rows.append(.unread(gap: rows.isEmpty ? 10 : 16))
            afterDay = true
        }
        let bubble = !bubbles.isEmpty && bubbles.contains(message.id)
        let side = bubble ? .bubble : chatSide(message)
        let gap: CGFloat
        if afterDay || previous == nil {
            gap = 10
        } else if side == .bubble, previous?.side == .bubble, let before = previous?.date, let date, abs(date.timeIntervalSince(before)) < 120 {
            gap = previousCard || cards.starts.contains(message.id) ? min(8, look.betweenGroups) : look.groupGap
        } else if side == .bubble || previous?.side == .bubble {
            gap = look.betweenGroups
        } else if let previous, previous.side != side {
            gap = tight ? look.betweenGroups : 16
        } else if side == .mine, let before = previous?.date, let date, abs(date.timeIntervalSince(before)) < 120 {
            gap = tight ? previousCard ? 8 : look.groupGap : 6
        } else {
            gap = tight ? look.betweenGroups : 10
        }
        // 이 말풍선이 앞 말풍선 묶음에 이어지면 앞 말풍선은 묶음 끝이 아니다(시각을 떼어 낸다).
        if side == .bubble, gap == look.groupGap, case .message(let last, let lastGap, true, true)? = rows.last {
            rows[rows.count - 1] = .message(last, gap: lastGap, bubble: true, groupEnd: false)
        }
        rows.append(.message(message, gap: gap, bubble: bubble, groupEnd: true))
        previous = (side, date)
        previousCard = cards.ends.contains(message.id)
        afterDay = false
    }
    return rows
}

@MainActor enum ChatDates {
    /// iPhone 비서 칸의 시각 줄: '오늘 오후 3:48'·'어제 오전 9:05'·'12월 24일 오후 3:48'. 12·24시간은 기기 설정을 따른다.
    static func moment(_ date: Date, now: Date = Date(), twelve: Bool = ScheduleText.twelveHour, zone: TimeZone = .autoupdatingCurrent) -> String {
        let hour = ScheduleText.clock(date, zone: zone, twelve: twelve), calendar = Calendar.schedule(zone)
        switch calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0 {
        case 0: return String(localized: "오늘 \(hour)")
        case 1: return String(localized: "어제 \(hour)")
        default:
            let old = calendar.component(.year, from: date) != calendar.component(.year, from: now)
            let format = AppLanguage.current == .ko ? (old ? "yyyy년 M월 d일" : "M월 d일") : (old ? "MMM d, yyyy" : "MMM d")
            return "\(ISODateCache.shared.zoned(date, format: format, language: .current, zone: zone)) \(hour)"
        }
    }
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
