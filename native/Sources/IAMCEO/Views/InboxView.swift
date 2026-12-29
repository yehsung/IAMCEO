import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 결재함: "결재할 항목" and "결재된 항목".
// Picking an option never sends; the card's confirm bar does, carrying the reviewed version (`expectedVersion`).
// Cards answered during this visit stay in place as compact answered cards ("보냄 → 받음") until the person
// switches segment. Review drafts survive navigation. CLI approval windows (blocked members) are listed separately: they are
// terminal actions, not decisions, and answering a decision never means a todo was done.
// Look (Mac): the web inbox (glass segment pill, tinted glass cards, violet group frame, violet option tiles), kept compact.
// Look (iPhone, 0.3.4): the chat's decision card opened up — who and when, the question, the background, option rows, a memo
// row and one full-width button. 깔끔 draws it as one grey card with white rows and no lines.

enum InboxSegment: Hashable { case open, done }

/// Why answers are locked. All are global states, explained once rather than on every card.
private enum AnswerLock { case disconnected, runner }

/// A request to scroll a card's confirm bar into view; the nonce makes a repeat request for the same bar fire again.
private struct RevealRequest: Equatable {
    let target: String
    let nonce = UUID()
}

extension InboxReviewState {
    /// 탭 이동으로 결재함 방문이 끝났는가. 자료는 결재 카드의 파일을 보고 돌아오는 길이라 끝으로 치지 않고,
    /// 결재함이나 자료에서 그 밖의 탭으로 나가면 끝난 것이다.
    static func visitEnds(from old: Destination, to new: Destination) -> Bool {
        new != .inbox && new != .files && (old == .inbox || old == .files)
    }
    /// 방문이 끝날 때 부른다. 여기서 답한 카드, 손댔지만 다른 곳에서 이미 처리된 카드, 목록에서 사라진 카드를
    /// '결재할 항목'에서 치운다. 그러지 않으면 탭을 계속 올려 두는 Mac에서는 이런 카드가 하루 종일 쌓이고 치울 방법이 없다.
    /// 열린 카드의 선택·메모·펼침과 보내는 중인 카드는 건드리지 않는다. 메모 초안은 DraftStore에 남는다.
    /// `decisions`가 nil이면(아직 상태를 받지 못함) 여기서 답한 카드만 치운다.
    func settleVisit(decisions: [Decision]?) {
        var settled = answeredHere
        if let decisions {
            let status = Dictionary(decisions.map { ($0.id, $0.status) }, uniquingKeysWith: { first, _ in first })
            for id in engaged where !inFlight.contains(id) && status[id] != "open" { settled.insert(id) }
        }
        engaged.subtract(settled)
        forgetSettled(open: decisions.map { Set($0.filter { $0.status == "open" }.map(\.id)) })
        memoOnly.subtract(settled)
        for id in settled { cardErrors[id] = nil }
        answeredHere = []; batchArmed = [:]; keyGate = ApprovalKeyGate()
        // 결재함 칸: 끝난 카드는 펼쳐 두지 않는다.
        if let id = expandedID, let decisions, !inFlight.contains(id), !decisions.contains(where: { $0.id == id && $0.status == "open" }) { expandedID = nil }
    }
}

struct InboxView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    @Environment(\.ceWide) private var wide
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.sidePanel) private var panel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// 세 칸 화면의 결재함 칸. 아니면 옛 Mac 화면이나 iPhone 이다.
    private var desk: Bool { panel != nil }

    private var session: InboxReviewState { router.inboxReview }
    @State private var scrollViewport: CGFloat = 0
    @State private var restoringScroll = false
    @State private var scrollRestoreID = UUID()
    @State private var flashID: String?
    /// 목록 셈은 입력이 바뀔 때만 한다.
    @State private var listCache = InboxListCache()
    // 결재함 칸.
    @State private var places = InboxPanelPlaces()
    @State private var keysLive = false
    /// 남은 항목을 모두 보낸 목록 결재.
    @State private var closingItems: Set<String> = []
    /// 이번 방문에 아직 아무것도 펼치지 않았다.
    @State private var fresh = true
    /// 칸이 밀려 나가는 중이다. 정리는 다 나간 뒤에 한다(나가는 동안 줄이 바뀌지 않게).
    @State private var leaving = false
    /// 제목이 안 보일 때만 그 줄로 굴린다.
    @State private var bringRequest: RevealRequest?
    // Done view.
    @State private var olderDone: [Decision] = []
    /// Paging cursor for "더 불러오기": set only from loaded pages, never from deep-linked single fetches,
    /// so a deep link to an old decision cannot make the next page skip the decisions in between.
    @State private var olderCursor: String?
    @State private var olderExhausted = false
    @State private var loadingOlder = false
    @State private var olderError: String?
    @State private var reopening: Set<String> = []
    @State private var reopenErrors: [String: String] = [:]
    @State private var reopenedNotice: Decision?
    // Deep links and small affordances.
    @State private var linkMissing = false
    @State private var resolvingLink: String?
    @State private var copiedMember: String?
    /// Brings a card's confirm bar into view after it appears (it is added at the card's bottom,
    /// which on iPhone can sit under the tab bar or the keyboard).
    @State private var revealRequest: RevealRequest?

    var body: some View {
        // 'n시간째 기다림' 표시와 오래된 결재 우선 정렬, 'n분 전'이 늘 맞도록 1분마다, 그리고 상태를 받을 때마다 다시 그린다.
        // 칸에서는 시각 글자가 저마다 1분 시계를 보므로, 상관없는 상태가 왔을 때 다시 셈하지 않는다.
        let _ = desk ? () : followRelativeTimes(store, visible: tabVisible)
        ScrollViewReader { proxy in
            // 열린 결재와 카드 차례는 한 번 그릴 때 한 번만 셈해 아래로 넘긴다.
            let list = self.list
            Group { if let model = list.panel { panelScroll(model) } else { pageScroll(list) } }
            .onAppear { sync(); restoreScroll(proxy); handleLink(proxy); openFirst() }
            .onDisappear {
                router.inlineFieldFocused = false; scrollRestoreID = UUID()
                // iPhone: 다른 탭으로 갔을 때만(같은 탭 안에서 자료·팀원을 연 것은 제외).
                if !router.shows(.inbox) { settleVisit() }
            }
            .onChange(of: router.decisionID) { _, _ in handleLink(proxy) }
            .onChange(of: router.todosRequested, initial: true) { _, asked in if asked { showTodos(proxy) } }
            .onChange(of: watched) { _, _ in
                sync()
                finishItems()
                if router.decisionID != nil { handleLink(proxy) }
                openFirst()
            }
            .onChange(of: olderDone.count) { _, _ in if router.decisionID != nil { handleLink(proxy) } }
            // 두 목록을 오가는 것은 새로 연 것이 아니다. 접어 둔 결재를 저절로 펼치지 않는다.
            .onChange(of: session.segment) { _, _ in settleVisit(reopens: false) }
            // Mac은 탭을 계속 올려 두어 onDisappear가 오지 않는다. 결재함을 떠나면 방문이 끝난 것으로 본다.
            // 자료 열람(결재 카드의 파일을 보고 돌아오는 길)은 방문을 끝내지 않는다. 자료에서 다른 탭으로 가면 끝난다.
            // 세 칸 화면에서는 다른 칸으로 가거나 칸을 닫는 것이 떠나는 것이다.
            .onChange(of: router.reviewPlace) { old, new in
                if InboxReviewState.visitEnds(from: old, to: new) { if desk, tabVisible { leaving = true } else { settleVisit() } }
                if new == .inbox { if leaving { settleVisit() }; openFirst() }
            }
            .onChange(of: tabVisible) { _, visible in if !visible, leaving { settleVisit() } }
            .onChange(of: store.selectedProjectID) { _, _ in resetProject() }
            .onChange(of: drafts.namespace) { _, _ in resetProject() }
            .onChange(of: revealRequest) { _, request in
                guard let request else { return }
                scrollRestoreID = UUID(); restoringScroll = false
                Task { @MainActor in
                    // Wait for the bar's layout, then scroll only as far as needed (nil anchor): no jump when it is already visible.
                    try? await Task.sleep(for: .milliseconds(80))
                    withAnimation(desk ? CEMotion.use(CEMotion.panel, reduce: reduceMotion) : .easeOut(duration: 0.25)) { proxy.scrollTo(request.target) }
                }
            }
            .onChange(of: bringRequest) { _, request in
                guard let request else { return }
                Task { @MainActor in
                    // 접히고 펼쳐지는 움직임이 끝난 자리에서 본다.
                    try? await Task.sleep(for: .milliseconds(260))
                    guard bringRequest == request, !places.scrolling, places.isOut(request.target) else { return }
                    // 아직 그려지지 않은 지난 결재는 줄 이름으로 찾아간다.
                    glide { proxy.scrollTo(places.seen.contains(request.target) ? InboxPanelSeat.mark(request.target) : request.target, anchor: .top) }
                }
            }
        }
    }

    private func pageScroll(_ list: InboxListModel) -> some View {
        ScrollView {
            // Web .ibx: 22 between the pill and each section; cards inside a section are 10 apart.
            VStack(alignment: .leading, spacing: isMac ? 22 : 16) {
                // The segment pill scrolls with the list: nested top bars would overlap the shell's status strips.
                InboxSegmentBar(segment: Binding(get: { session.segment }, set: { session.segment = $0 }), openCount: store.todosInInbox ? store.secretaryBadge(for: .inbox) : list.open.count, doneCount: doneCount, stretch: !wide)
                #if os(iOS)
                if session.segment == .open, store.todosInInbox { InboxTodoJump() }
                #endif
                content(open: list.open, blocks: list.blocks)
            }
            .ceContentColumn()
        }
        .coordinateSpace(name: "inbox-scroll")
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { scrollViewport = $0 }
        .onPreferenceChange(InboxCardFrames.self) { frames in rememberScroll(frames) }
        .scrollDismissesKeyboard(.interactively)
        .refreshable { await store.refresh() }
        // iPhone: 답이 닿으면 성공, 못 닿으면 오류를 한 번 느끼게 한다. 방문이 끝나 비울 때는 울리지 않는다.
        .sensoryFeedback(.success, trigger: session.answeredHere.count) { old, new in new > old }
        .sensoryFeedback(.error, trigger: session.cardErrors.count) { old, new in new > old }
    }

    /// 할 일 알림으로 왔다: 결재 아래의 '할 일'이 보이게 내려간다.
    private func showTodos(_ proxy: ScrollViewProxy) {
        scrollRestoreID = UUID(); restoringScroll = false
        session.segment = .open
        Task { @MainActor in
            // 카드의 배치가 잡힌 뒤에.
            try? await Task.sleep(for: .milliseconds(200))
            guard router.todosRequested else { return }
            router.todosRequested = false
            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { proxy.scrollTo(Self.todosID, anchor: .top) }
        }
    }
    private static let todosID = "inbox-todos"

    private func rememberScroll(_ frames: [String: CGRect]) {
        guard !restoringScroll, router.shows(.inbox),
              (router.phonePaths[.inbox] ?? []).isEmpty, scrollViewport > 0 else { return }
        guard let first = frames.filter({ $0.value.maxY > 0 && $0.value.minY < scrollViewport })
            .min(by: { $0.value.minY < $1.value.minY }) else { return }
        session.scrollID = first.key
        session.scrollLocations[first.key] = InboxScrollLocation(top: first.value.minY, height: first.value.height)
    }

    private func restoreScroll(_ proxy: ScrollViewProxy) {
        let token = UUID(); scrollRestoreID = token
        guard router.decisionID == nil, !router.todosRequested, let id = session.scrollID, let location = session.scrollLocations[id] else {
            restoringScroll = false; return
        }
        restoringScroll = true
        let context = session.contextID
        Task { @MainActor in
            // Allow the restored cards and expanded details to lay out before aligning the saved point.
            try? await Task.sleep(for: .milliseconds(100))
            guard scrollRestoreID == token, session.contextID == context else { return }
            proxy.scrollTo(InboxCardGeometry.locationID(id), anchor: location.anchor(viewport: scrollViewport))
            try? await Task.sleep(for: .milliseconds(80))
            if scrollRestoreID == token { restoringScroll = false }
        }
    }

    // MARK: - Derived state

    private var list: InboxListModel {
        let kept = session.inFlight.union(session.answeredHere).union(session.engaged)
        return listCache.model(InboxListInput(
            decisions: store.decisions, older: olderDone, members: store.members, notices: store.deliveryNotices,
            // 칸에서 읽고 있던 결재가 다른 곳에서 끝나도 그 자리에서 사라지지 않고 답한 모습으로 남는다.
            kept: desk ? kept.union(session.expandedID.map { [$0] } ?? []) : kept,
            snapshots: session.engaged.sorted().compactMap { session.reviews[$0]?.decision },
            ahead: store.serverFeatures.provisionalDecisions, panel: desk, minute: MinuteClock.shared.minute), holdsOrder: desk && tabVisible)
    }
    /// 0.3.4: 승인 카드가 열린 직원은 그 카드로 답한다. '터미널에서 답하세요' 줄을 겹쳐 보이지 않는다.
    private func blockedMembers(_ open: [Decision]) -> [Member] { InboxPanelModel.approvals(open: open, members: store.members) }
    private var uncertainMembers: [Member] { store.members.filter { MemberStatusInfo.isUncertain($0) && !MemberStatusInfo.isNetworkPause($0.statusObservation?.error?.code) } }
    private var gateOpen: Bool { store.canWrite && store.projectConnectionOK == true }
    /// Why answers are impossible right now (nil = open). Every reason is global, so it is explained once:
    /// disconnection by the pinned StatusStrips, plus one notice above the list (disconnected / runner).
    private var answerLock: AnswerLock? {
        // F1: 기기에 남긴 마지막 상태를 보는 중이면 끊긴 것과 같다(메모는 남고, 연결되면 답할 수 있다).
        if store.showsOffline || store.lastSeen != nil { return .disconnected }
        if store.projectConnectionOK != true { return .runner }
        return nil
    }
    /// Fallback for the per-card lock explanation. Draft fields remain available while disconnected.
    private var lockHint: String? {
        if let notice = store.connectionNotice { return notice }
        guard answerLock != nil else { return nil }
        return String(localized: "연결 문제로 지금은 답할 수 없습니다")
    }
    /// 이것이 바뀌면 카드의 판을 맞춘다. 같은 상태의 배열은 저장소를 함께 써서 견주는 값이 거의 없다.
    private struct Watched: Equatable { var decisions: [Decision]; var project: String? }
    private var watched: Watched { Watched(decisions: store.decisions, project: store.selectedProjectID) }
    private func latest(_ id: String) -> Decision? { store.decisions.first { $0.id == id } }
    private func asker(_ decision: Decision) -> Member? { decision.memberId.flatMap { id in store.members.first { $0.id == id } } }

    /// 카드가 드는 묶음.
    private func batchGroup(_ decision: Decision) -> String? {
        InboxListModel.group(decision, ahead: store.serverFeatures.provisionalDecisions, panel: desk)
    }

    private var doneCount: Int { max(store.doneDecisionCount, list.done.count) }

    // MARK: - Layout

    @ViewBuilder private func content(open: [Decision], blocks: [InboxBlock]) -> some View {
        if !store.hasState {
            if store.isLoading {
                EmptyTile(loading: true, title: isMac ? String(localized: "결재를 불러오는 중입니다") : String(localized: "불러오는 중"))
            } else {
                emptyCard(icon: "tray", title: String(localized: "열린 프로젝트가 없습니다"), detail: isMac ? String(localized: "사이드바에서 프로젝트를 고르거나 새로 만드세요.") : String(localized: "위 제목을 눌러 프로젝트를 고르거나 새로 만드세요."))
            }
        } else if session.segment == .open {
            openView(open, blocks: blocks)
        } else {
            doneView
        }
    }

    // MARK: Open view

    private func openView(_ open: [Decision], blocks: [InboxBlock]) -> some View {
        let blocked = blockedMembers(open), uncertain = uncertainMembers
        return VStack(alignment: .leading, spacing: 22) {
            if hasOpenNotices(open, uncertain: uncertain) {
                openNotices(open, uncertain: uncertain)
            }
            if blocks.contains(where: { $0.decisions.first?.kind == "usage_limit" }) {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(blocks.filter { $0.decisions.first?.kind == "usage_limit" }) { block in
                        blockView(block).id(block.id)
                    }
                }
            }
            if !blocked.isEmpty { approvalSection(blocked) }
            let owns = store.todosInInbox
            if blocks.isEmpty && blocked.isEmpty && !(owns && store.hasOwnerTodos) {
                emptyCard(title: isMac ? String(localized: "결재할 항목이 없습니다") : String(localized: "기다리는 결재가 없어요"), detail: emptyDetail)
            }
            if blocks.contains(where: { $0.decisions.first?.kind != "usage_limit" }) {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(blocks.filter { $0.decisions.first?.kind != "usage_limit" }) { block in blockView(block).id(block.id) }
                }
            }
            #if os(iOS)
            // 0.5.0: 결재 다음이 할 일이고, 끝에 결정 기록(본사는 상시 규칙)으로 가는 한 줄.
            if owns {
                VStack(alignment: .leading, spacing: 0) {
                    HomeView(part: .owner)
                    if let project = store.selectedProjectID {
                        PhoneLinkRow(title: store.isHqFront ? ProjectRulesText.title : DecisionRecordText.title) { router.showProjectRules(id: project) }
                    }
                }
                .id(Self.todosID)
            }
            #endif
        }
    }

    private func openNotices(_ open: [Decision], uncertain: [Member]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            connectionNotice
            disconnectedNotice(open)
            if linkMissing { missingLinkNotice }
            if !uncertain.isEmpty {
                InlineNotice(tone: .neutral, icon: "questionmark.circle", title: String(localized: "상태 확인 불가 \(uncertain.count)명"),
                             detail: desk ? String(localized: "승인 창이 확인되지 않았습니다. 팀에서 상태 근거를 볼 수 있습니다.")
                                 : store.isHqFront ? String(localized: "승인 창이 확인되지 않았습니다. 상태 화면에서 근거를 볼 수 있습니다.")
                                 : String(localized: "승인 창이 확인되지 않았습니다. 팀 화면에서 상태 근거를 볼 수 있습니다."),
                             actionTitle: store.teamLink.title, action: { router.go(store.teamLink.destination) })
            }
        }
    }

    /// Notices above the open list, grouped so the section rhythm (22) does not open up between them.
    private func hasOpenNotices(_ open: [Decision], uncertain: [Member]) -> Bool {
        let runnerDown = store.connectionStatus == .connected && store.projectConnectionOK == false
        return runnerDown || (answerLock == .disconnected && !open.isEmpty) || linkMissing || !uncertain.isEmpty
    }

    /// Web .ibx-empty: the empty message on the same glass card as the list (title 16, body 14, 44 above and below).
    /// 깔끔: 비었다는 말만 바탕에 둔다(빈 카드를 그리지 않는다).
    @ViewBuilder private func emptyCard(icon: String? = nil, title: String, detail: String) -> some View {
        let tile = EmptyTile(icon: icon, title: title, detail: detail, framed: false)
            .padding(.vertical, isMac ? 4 : 12)
        if CE.borderless { tile } else { Plate(padding: 0) { tile } }
    }

    private var emptyDetail: String {
        if store.todosInInbox { return String(localized: "새 결재나 할 일이 생기면 여기에 보여요.") }
        if !isMac { return String(localized: "새 결재가 오면 여기에 보여요.") }
        guard store.members.contains(where: { $0.presentedStatus == "working" }) else { return String(localized: "새 결재가 오면 여기에 나타납니다.") }
        return store.projectIsHq == true ? String(localized: "본사 AI가 일하는 중입니다. 대화에서 상황을 볼 수 있습니다.") : String(localized: "팀원들이 일하는 중입니다. 대화나 팀에서 상황을 볼 수 있습니다.")
    }

    @ViewBuilder private var connectionNotice: some View {
        if store.connectionStatus == .connected, let connection = store.projectConnection, !connection.ok {
            InlineNotice(tone: .attention, icon: "bolt.horizontal.circle", title: String(localized: "지금은 결재에 답할 수 없습니다"),
                         detail: connection.ownerDetail ?? String(localized: "이 프로젝트의 실행 연결에 문제가 있습니다. 연결되면 답할 수 있습니다."),
                         actionTitle: connection.reason == "runner_off" ? store.teamLink.title : nil,
                         action: connection.reason == "runner_off" ? { router.go(store.teamLink.destination) } : nil)
        }
    }

    /// Once above the list (the pinned strip says the link dropped; this says what happens to the CEO's memos).
    @ViewBuilder private func disconnectedNotice(_ open: [Decision]) -> some View {
        if answerLock == .disconnected, !store.isRestarting, !open.isEmpty {
            InlineNotice(tone: .attention, icon: "wifi.slash", title: String(localized: "지금은 결재에 답할 수 없습니다"),
                         detail: String(localized: "쓰던 메모는 이 기기에 남아 있고, 다시 연결되면 보낼 수 있습니다."))
        }
    }

    private var missingLinkNotice: some View {
        InlineNotice(tone: .neutral, icon: "questionmark.circle", title: String(localized: "찾을 수 없는 결재입니다"),
                     detail: String(localized: "지워졌거나 다른 프로젝트의 결재일 수 있습니다."), actionTitle: String(localized: "닫기"), action: { linkMissing = false })
    }

    // MARK: Approval windows (CLI menus, not decisions)

    /// Web BlockedList: a "승인 대기 n" heading above the cards, then one approval card per stopped session.
    private func approvalSection(_ blocked: [Member]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("승인 대기").font(CEFont.section).tracking(-0.14).foregroundStyle(CE.ink)
                InboxCount(count: blocked.count)
            }
            .padding(.horizontal, 4)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            ForEach(blocked) { member in approvalCard(member) }
        }
    }

    /// Web .ibx-card.ibx-approval: the member row, then the approval window (or how to answer it in the terminal).
    private func approvalCard(_ member: Member) -> some View {
        Plate(padding: 0) {
            VStack(alignment: .leading, spacing: 12) {
                approvalHeader(member)
                CLIApprovalCard(member: member, fallback: String(localized: "여기서 답할 수 없는 창입니다. 화면을 보고 터미널에서 승인하거나 거절하세요."))
            }
            .padding(.vertical, 16).padding(.horizontal, isMac ? wide ? 18 : 14 : 16)
        }
        .overlay { if !CE.borderless { RoundedRectangle(cornerRadius: CERadius.plate, style: .continuous).strokeBorder(CE.approval.opacity(0.28)) } }
    }

    private func approvalHeader(_ member: Member) -> some View {
        let command = TerminalCommand.attach(memberID: member.id, bootstrap: store.bootstrap)
        let copied = copiedMember == member.id
        let now = plainOneLine(member.now)
        let readable = member.canReadCLIApproval
        return HStack(spacing: 6) {
            Button { router.openMember(member.id, from: panel) } label: {
                HStack(spacing: 10) {
                    // iPhone: '승인 대기' 제목 아래의 카드라 점과 '승인 창 앞'을 되풀이하지 않는다(읽어 주는 이름에는 남는다).
                    if isMac { StatusDot(tone: .approval) }
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(alignment: .firstTextBaseline, spacing: 7) {
                            Text(member.name).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                            if isMac { Text("승인 창 앞").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.approval).lineLimit(1).fixedSize() }
                        }
                        if !now.isEmpty { Text(now).font(smallFont).foregroundStyle(CE.ink2).lineLimit(1) }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.leading, 10).padding(.trailing, 6).padding(.vertical, 6)
                .frame(minHeight: isMac ? 44 : 52)
            }
            .buttonStyle(RowButtonStyle(radius: CERadius.control))
            .help(MemberStatusInfo(member).explanation)
            .accessibilityLabel(String(localized: "\(member.name), 승인 창 앞") + (now.isEmpty ? "" : ", \(now)"))
            .accessibilityHint("팀원 상세를 엽니다")
            Button { copyCommand(command, member: member.id) } label: {
                Image(systemName: copied ? "checkmark" : "doc.on.doc")
                    .font(.ceSystem(size: 13, weight: .medium))
                    .foregroundStyle(copied ? CE.success : CE.ink2)
                    .frame(width: isMac ? 32 : 44, height: isMac ? 32 : 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help("터미널 연결 명령 복사 · \(command)")
            .accessibilityLabel(copied ? "터미널 연결 명령 복사함" : "터미널 연결 명령 복사")
            // One filled button per card: when the window can be answered here, its confirm is the primary action.
            Group {
                if readable {
                    Button("터미널 열기") { router.openTerminal(member.id) }.ceSecondaryButton()
                } else {
                    Button("터미널 열기") { router.openTerminal(member.id) }.ceProminentButton()
                }
            }
            .ceCompactControl()
            .help(readable ? "CLI 화면을 터미널에서 직접 봅니다" : "여기서 답할 수 없는 창입니다. 화면을 보고 승인하거나 거절하세요.")
        }
        // Web .ibx-blocked__row: the row's hover fill bleeds 10 to the left and 6 above, so its text lines up with the card.
        .padding(.leading, -10).padding(.top, -6)
    }

    // MARK: Cards and groups

    @ViewBuilder private func blockView(_ block: InboxBlock) -> some View {
        if let group = block.group {
            groupView(group, cards: block.decisions)
        } else if let decision = block.decisions.first {
            cardView(decision).modifier(SignInAnnouncer(decision: latest(decision.id)))
        }
    }

    private func groupView(_ group: String, cards: [Decision]) -> some View {
        let single = cards.count < 2, ahead = group == InboxListModel.aheadGroup
        let targets = batchTargets(cards)
        let openInGroup = cards.filter { latest($0.id)?.status == "open" }.count
        let skipped = openInGroup - targets.count
        let busy = session.batchBusy.contains(group)
        let armed = !single && (busy || session.batchArmed[group] == targets.map(\.id)) && !(session.batchArmed[group] ?? []).isEmpty
        return GroupFrame(single: single, wide: wide) {
            if !single {
                VStack(alignment: .leading, spacing: 10) {
                    // Web .ibx-group__head: padding 2 4 2 8; name 14.5/650 at 1.35, the sub-line 12.5 ink-2.
                    HStack(alignment: .center, spacing: 12) {
                        VStack(alignment: .leading, spacing: 1) {
                            HStack(alignment: .firstTextBaseline, spacing: 5) {
                                Text(ahead ? String(localized: "먼저 하고 있는 것") : group).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                                Text("· \(cards.count)건").font(smallFont).foregroundStyle(CE.ink2).monospacedDigit().fixedSize()
                            }
                            if skipped > 0 && !targets.isEmpty {
                                Text("추천이 없거나 직접 고른 \(skipped)건은 따로 결정해 주세요")
                                    .font(smallFont).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityAddTraits(.isHeader)
                        Spacer(minLength: 6)
                        if !targets.isEmpty && !armed {
                            Button(ahead ? String(localized: "\(targets.count)개 모두 이대로") : String(localized: "이 묶음 추천대로")) { session.batchArmed[group] = targets.map(\.id); session.batchErrors[group] = nil }
                                .ceSecondaryButton().controlSize(.regular).fixedSize()
                                .disabled(!gateOpen || busy)
                        }
                    }
                    .padding(.leading, 8).padding(.trailing, 4).padding(.vertical, 2)
                    if armed {
                        // While sending, the armed cards are in flight and no longer targets; keep showing what was confirmed.
                        let armedIDs = session.batchArmed[group] ?? []
                        ConfirmBar(quoted: nil, verb: String(localized: "묶음 \(armedIDs.count)건 결정"), hint: String(localized: "각 결재의 추천대로 결정합니다"), busy: busy,
                                   disabled: !gateOpen, stretch: !wide,
                                   onConfirm: { Task { await runBatch(group, ids: armedIDs) } },
                                   onCancel: { session.batchArmed[group] = nil })
                            .padding(.leading, 8).padding(.trailing, 4).padding(.bottom, 2)
                            .transition(.opacity)
                    }
                    if let error = session.batchErrors[group] { ErrorLine(text: error).padding(.leading, 8).padding(.trailing, 4) }
                }
                .animation(isMac ? CEMotion.fold : .easeOut(duration: 0.18), value: armed)
            }
        } content: {
            ForEach(cards) { decision in cardView(decision).modifier(SignInAnnouncer(decision: latest(decision.id))) }
        }
    }

    @ViewBuilder private func cardView(_ shown: Decision) -> some View {
        let id = shown.id
        let current = latest(id)
        if let current, current.status != "open", !session.inFlight.contains(id) {
            // Web .ibx-card--answered: 13 above and below, 18 at the sides (14 on iPhone).
            Plate(padding: 0) {
                answeredStack(current)
                    .padding(.vertical, isMac ? 13 : 16).padding(.horizontal, isMac ? wide ? 18 : 14 : 16)
            }
            .overlay { FlashRing(on: flashID == id) }
            .id(id)
            .background(InboxCardGeometry(id: id))
        } else {
            DecisionCard(
                review: reviewBinding(shown),
                memoOnly: memoOnlyBinding(shown),
                latest: current,
                asker: asker(shown),
                // 0.2.7: 근거 자료가 새 판으로 바뀌면 서버가 열린 카드의 fileId 를 옮긴다(카드의 판은 그대로). 지금 값을 쓴다.
                fileTitle: (current ?? shown).fileId.flatMap { fileID in store.file(id: fileID)?.title },
                wide: wide,
                locked: !gateOpen,
                lockHint: lockHint,
                busy: session.inFlight.contains(id),
                error: session.cardErrors[id],
                flash: flashID == id,
                detailExpanded: session.expandedDetail.contains(id),
                canReopen: store.canWrite,
                reopenBusy: reopening.contains(id),
                reopenError: reopenErrors[id],
                onToggleDetail: { if session.expandedDetail.contains(id) { session.expandedDetail.remove(id) } else { session.expandedDetail.insert(id) } },
                onSubmit: { Task { await submit(id) } },
                onReviewLatest: { reviewLatest(id) },
                onReopen: { if let current { Task { await reopen(current, inPlace: true) } } },
                onOpenFile: { fileID in router.openFile(fileID, from: panel) },
                onOpenReplacement: { next in carryDraft(from: id, to: next); router.openDecision(next) },
                onArm: { revealRequest = RevealRequest(target: confirmBarID(id)) },
                onItemsClosing: { closing in
                    // 보내기 직전에 불린다. 서버가 받아 카드가 끝난 뒤에 다음 결재로 넘어간다(finishItems).
                    if closing { session.answeredHere.insert(id); closingItems.insert(id) } else { session.answeredHere.remove(id); closingItems.remove(id) }
                },
                onConfirmShown: { places.confirmShownAt = ConfirmHold.now },
                onSignIn: { session.engaged.insert(id) },
                onCollapse: desk ? { expand(nil) } : nil
            )
            .id(id)
            .background { if !desk { InboxCardGeometry(id: id) } }
        }
    }

    /// 이번 방문에 답했거나 다른 곳에서 끝난 카드.
    private func answeredStack(_ current: Decision) -> some View {
        let id = current.id
        return VStack(alignment: .leading, spacing: 8) {
            // 0.2.7: 고쳐 다시 올린 카드로 갈 때 이 카드에 쓰던 메모·첨부를 새 카드로 옮긴다.
            AnsweredBody(decision: current, asker: asker(current), onOpenReplacement: { next in carryDraft(from: id, to: next); router.openDecision(next) })
            if let error = session.cardErrors[id] {
                if PermissionCardInfo(current) == nil { ErrorLine(text: error) } else { PermissionNote(text: error) }
            }
            savedMemo(id)
            if current.status == "closed", current.closeKind != nil {
                reopenControl(busy: reopening.contains(id)) { Task { await reopen(current, inPlace: true) } }
                    .padding(.top, 2)
            }
            // 0.3.1(R4): 비서가 대표 말로 답한 카드는 기간 안에 한 번 '다르게 답하기'(새 서버만).
            if store.canReanswer(current) { DecisionReanswerControl(decision: current).padding(.top, 2) }
            if let error = reopenErrors[id] { ErrorLine(text: error) }
        }
    }

    // MARK: Done view

    private var doneView: some View {
        let list = self.list.done
        let moreAvailable = store.doneDecisionCount > list.count && store.api != nil && !olderExhausted
        return VStack(alignment: .leading, spacing: 10) {
            if linkMissing { missingLinkNotice }
            if let notice = reopenedNotice {
                InlineNotice(tone: .accent, icon: "arrow.uturn.backward.circle", title: String(localized: "다시 열었습니다"),
                             detail: "'\(notice.title)'",
                             actionTitle: isMac ? String(localized: "결재할 항목 보기") : String(localized: "기다림 보기"), action: { reopenedNotice = nil; router.decisionID = notice.id })
            }
            if list.isEmpty {
                emptyCard(title: isMac ? String(localized: "결재된 항목이 없습니다") : String(localized: "끝난 결재가 없어요"),
                          detail: isMac ? String(localized: "결정한 결재가 여기에 쌓입니다.") : String(localized: "답한 결재가 여기에 모여요."))
            } else {
                // Web .glass.ibx-done: padding 4 16; rows 12 above and below, a hairline between them.
                Plate(padding: 0) {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(list.enumerated()), id: \.element.id) { index, decision in
                            if index > 0 { Rectangle().fill(CE.line).frame(height: 1).padding(.horizontal, 16) }
                            doneRow(decision)
                        }
                    }
                    .padding(.vertical, 4)
                }
            }
            if moreAvailable {
                Button(loadingOlder ? "불러오는 중" : "더 불러오기") { Task { await loadOlder() } }
                    .ceGhostButton().controlSize(.regular)
                    .disabled(loadingOlder || store.connectionStatus != .connected)
                    .frame(maxWidth: .infinity)
            }
            if let olderError { ErrorLine(text: olderError) }
        }
    }

    /// Web ReopenButton: a glass button with its consequence written beside it (visible on iPhone too, not only on hover).
    private func reopenControl(busy: Bool, action: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Button(busy ? "여는 중" : "다시 열기", action: action)
                .ceSecondaryButton().controlSize(.regular).fixedSize()
                .disabled(!store.canWrite || busy)
                .accessibilityHint(isMac ? "" : String(localized: "기다림으로 돌아가요"))
            Text(isMac ? String(localized: "결재할 항목으로 돌아갑니다") : String(localized: "기다림으로 돌아가요"))
                .font(smallFont).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityHidden(!isMac)
        }
    }

    private func doneRow(_ decision: Decision) -> some View {
        let id = decision.id
        let expanded = session.expandedDone.contains(id)
        let hasMore = !decision.shownDetail.isEmpty || !decision.images.isEmpty || decision.fileId != nil
        let reopenable = decision.status == "closed" && decision.closeKind != nil, retirable = store.canRetire(decision)
        return VStack(alignment: .leading, spacing: 4) {
            AnsweredBody(decision: decision, asker: asker(decision))
            savedMemo(id)
            if reopenable {
                reopenControl(busy: reopening.contains(id)) { Task { await reopen(decision, inPlace: false) } }
                    .padding(.top, 6)
            }
            // 0.3.1(R4): 비서가 대표 말로 답한 카드의 '다르게 답하기'(새 서버, 기간 안, 한 번).
            if store.canReanswer(decision) { DecisionReanswerControl(decision: decision).padding(.top, 6) }
            if let error = reopenErrors[id] { ErrorLine(text: error) }
            if hasMore || retirable {
                TeamWrapLayout(spacing: 18, lineSpacing: 0) {
                    if hasMore {
                        DisclosureLink(title: expanded ? String(localized: "배경 접기") : String(localized: "배경 보기"), expanded: expanded,
                                       accessibilityLabel: expanded ? String(localized: "\(decision.title) 배경 접기") : String(localized: "\(decision.title) 배경 보기")) {
                            withAnimation(isMac ? CEMotion.use(CEMotion.fold, reduce: reduceMotion) : .easeOut(duration: 0.18)) {
                                if expanded { session.expandedDone.remove(id) } else { session.expandedDone.insert(id) }
                            }
                        }
                    }
                    // 0.4.0: 지난 답을 더는 따르지 않기. '더 불러오기'로 읽은 오래된 카드는 여기서 바꿔 끼운다.
                    if retirable {
                        DecisionRetireControl(decision: decision) { changed in
                            if let index = olderDone.firstIndex(where: { $0.id == changed.id }) { olderDone[index] = changed }
                        }
                    }
                }
            }
            if expanded && hasMore {
                doneBackground(decision)
            }
        }
        .padding(.vertical, 12)
        .padding(.horizontal, 16)
        .background(CE.accent.opacity(flashID == id && !CE.borderless ? 0.1 : 0))
        .overlay { FlashRing(on: flashID == id, radius: 6) }
        .animation(.easeOut(duration: 0.35), value: flashID == id)
        .id(id)
        .background(InboxCardGeometry(id: id))
    }

    private func doneBackground(_ decision: Decision) -> some View {
        // Web .ibx-done__bg: padding 12 14, radius 14, white .05; the detail at the card's 14.5 / 1.6.
        VStack(alignment: .leading, spacing: 10) {
            if !decision.shownDetail.isEmpty {
                MarkdownText(text: decision.shownDetail, size: isMac ? 14.5 : 15, lineHeight: isMac ? 1.6 : 1.45).foregroundStyle(isMac ? CE.ink : CE.ink2)
                    .environment(\.localFileAuthor, decision.memberId)
            }
            if !decision.images.isEmpty { ImageStrip(images: decision.images) }
            if let fileID = decision.fileId {
                FileChip(title: store.file(id: fileID)?.title) { router.openFile(fileID, from: panel) }
            }
        }
        // 깔끔: 카드 안에 상자를 하나 더 만들지 않고 글만 이어 둔다.
        .padding(.vertical, CE.borderless ? 2 : 12).padding(.horizontal, CE.borderless ? 0 : 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.wash.opacity(CE.borderless ? 0 : 0.05), in: RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous))
        .padding(.top, 2)
    }

    // MARK: - Review bindings

    private func makeReview(_ decision: Decision) -> DecisionReview {
        var review = DecisionReview(decision: decision)
        if let memo = drafts.memo(for: decision.id) { review.note = memo }
        // 칸에서는 아무것도 미리 골라 두지 않는다. 다시 열린 결재의 앞 답은 '직전 답' 표시로 보인다.
        if desk { review.choice = nil }
        return review
    }

    private func reviewBinding(_ decision: Decision) -> Binding<DecisionReview> {
        let id = decision.id
        return Binding(
            get: { session.reviews[id] ?? makeReview(decision) },
            set: { next in
                let previous = session.reviews[id] ?? makeReview(decision)
                session.reviews[id] = next
                if next.note != previous.note {
                    session.memoRevisions[id, default: 0] += 1
                    drafts.setMemo(next.note, for: id)
                }
                if next.note != previous.note || next.choice != previous.choice { session.engaged.insert(id) }
                // A different pick changes the group's batch targets: ask again.
                if next.choice != previous.choice, let group = batchGroup(decision) { session.batchArmed[group] = nil }
            })
    }

    private func memoOnlyBinding(_ decision: Decision) -> Binding<Bool> {
        let id = decision.id
        return Binding(
            get: { session.memoOnly.contains(id) },
            set: { value in
                if value { session.memoOnly.insert(id); session.engaged.insert(id) } else { session.memoOnly.remove(id) }
                if let group = batchGroup(decision) { session.batchArmed[group] = nil }
            })
    }

    /// Open cards in a group the batch may answer: valid recommendation, not changed since review,
    /// and the local pick is unset or equals the recommendation.
    private func batchTargets(_ cards: [Decision]) -> [Decision] {
        cards.compactMap { card -> Decision? in
            // 목록 결재(0.3.5)와 밖으로 내보내는 카드(0.4.0)는 묶어 보내지 않는다.
            guard let current = latest(card.id), current.takesBatchAnswer, !session.inFlight.contains(card.id), !session.memoOnly.contains(card.id) else { return nil }
            let review = session.reviews[card.id] ?? makeReview(current)
            guard !review.isStale(comparedTo: current) else { return nil }
            guard let rec = current.rec, let option = current.options.first(where: { $0.k == rec }) else { return nil }
            // 직전 답이 추천과 다른 카드는 한 장씩 답한다.
            if desk, current.reopenNote != nil, let last = current.lastChoice, last != rec, review.choice == nil { return nil }
            // 0.2.7: 첨부를 올리는 중인 카드는 묶어 보내지 않는다(끝난 첨부는 그 카드의 답과 함께 간다).
            if answerTakesAttachments(current), !store.composerUploads.pending(for: DecisionAnswerDraft.key(card.id), drafts: drafts).isEmpty { return nil }
            // 0.2.7: 메모(또는 첨부)가 있어야 하는 권장 선택지는 그것을 붙인 카드만 묶어 보낸다.
            if option.needsNote && review.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && answerFileIDs(current).isEmpty { return nil }
            return review.choice == nil || review.choice == rec ? review.decision : nil
        }
    }

    /// 0.2.7: 결재 답 첨부를 받는 카드(보통 결재, 새 서버). 도구 승인·사용 한도 카드는 서버가 거절한다.
    private func answerTakesAttachments(_ decision: Decision) -> Bool { decision.kind == nil && store.serverTakesRevisions }
    /// 0.2.7: 이 카드의 답에 실을 첨부(다 올린 것).
    private func answerFileIDs(_ decision: Decision) -> [String] {
        answerTakesAttachments(decision) ? drafts.files(for: DecisionAnswerDraft.key(decision.id)).map(\.id) : []
    }

    // MARK: - Sync with polling

    private func sync() {
        let byID = Dictionary(store.decisions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        for decision in store.decisions where decision.status == "open" && session.reviews[decision.id] == nil {
            session.reviews[decision.id] = makeReview(decision)
            restoreLastAnswerAttachments(decision)
        }
        for (id, review) in session.reviews where !session.inFlight.contains(id)
            && (review.isStale(comparedTo: byID[id]) || UsageLimitInfo.optionsChanged(review.decision, latest: byID[id])) {
            if review.decision.kind == "usage_limit", let current = byID[id], current.status == "open" {
                // This is a notice, with no approval choice or memo to preserve for review.
                session.reviews[id] = makeReview(current)
            } else if session.engaged.contains(id) && !session.answeredHere.contains(id) {
                // The person was working on this card: keep it, clear the pick, keep the memo, ask for review.
                if review.choice != nil { session.reviews[id]?.choice = nil }
                session.memoOnly.remove(id)
            } else if let current = byID[id], current.status == "open" {
                session.reviews[id] = makeReview(current)
                restoreLastAnswerAttachments(current)
            } else {
                session.reviews[id] = nil
            }
        }
        for (group, ids) in session.batchArmed where !session.batchBusy.contains(group) {
            let cards = list.live.filter { batchGroup($0) == group }
            if batchTargets(cards).map(\.id) != ids { session.batchArmed[group] = nil }
        }
    }

    /// 방문이 끝났다: 이미 처리된 카드를 '결재할 항목'에서 치운다(구획 전환, 결재함을 떠남).
    private func settleVisit(reopens: Bool = true) {
        leaving = false
        if reopens { fresh = true }
        session.settleVisit(decisions: store.hasState ? store.decisions : nil)
        sync()
    }

    private func resetProject() {
        session.contextID = UUID()
        router.inboxReview = InboxReviewState()
        olderDone = []; olderCursor = nil; olderExhausted = false; olderError = nil; loadingOlder = false
        reopening = []; reopenErrors = [:]; reopenedNotice = nil
        linkMissing = false; resolvingLink = nil; copiedMember = nil; revealRequest = nil; flashID = nil
        scrollRestoreID = UUID(); restoringScroll = false
        fresh = true; leaving = false; bringRequest = nil; closingItems = []
        session.inFlight = []; session.batchBusy = []; session.memoRevisions = [:]; session.segment = .open
        openFirst()
    }

    // MARK: - Actions

    private func submit(_ id: String) async {
        guard gateOpen, !session.inFlight.contains(id), let review = session.reviews[id] else { return }
        let current = latest(id)
        let note = review.note.trimmingCharacters(in: .whitespacesAndNewlines)
        let noteOnly = review.decision.kind != "usage_limit" && session.memoOnly.contains(id) && !review.decision.options.isEmpty
        // 0.2.7: 결재 답 첨부(보통 결재만). 올리는 중이면 보내지 않는다.
        let attachmentKey = DecisionAnswerDraft.key(id)
        let fileIDs = answerFileIDs(review.decision)
        if noteOnly {
            guard review.decision.status == "open", !review.isStale(comparedTo: current), !note.isEmpty else { return }
        } else {
            guard review.canSubmit(comparedTo: current, hasAttachments: !fileIDs.isEmpty) else { return }
        }
        guard review.decision.kind != nil || store.composerUploads.pending(for: attachmentKey, drafts: drafts).isEmpty else {
            session.cardErrors[id] = String(localized: "첨부를 올리는 중입니다. 끝난 뒤 보내 주세요."); return
        }
        let namespace = drafts.namespace
        let projectID = store.selectedProjectID
        let visit = session.visitID
        let context = session.contextID
        let memo = drafts.memo(for: id)
        let revision = session.memoRevisions[id, default: 0]
        guard session.beginSubmission(id) else { return }
        session.engaged.insert(id)
        session.cardErrors[id] = nil
        let ok: Bool
        var refusal: String?
        if let card = PermissionCardInfo(review.decision) {
            // 0.3.4 승인 카드: 고른 것과 상관없는 글은 싣지 않는다(화면 카드는 글이 터미널에 들어간다).
            let choice = noteOnly ? nil : review.choice
            refusal = await store.answerToolPermission(review.decision, choice: choice, note: card.note(for: choice, typed: note))
            ok = refusal == nil
        } else if review.decision.kind == "usage_limit" {
            ok = await store.answerUsageLimit(review.decision, choice: review.choice ?? UsageLimitInfo.resumeChoice)
        } else {
            ok = await store.answerDecision(review.decision, choice: noteOnly ? nil : review.choice, note: note.isEmpty ? nil : note, fileIDs: fileIDs)
        }
        guard session.contextID == context, drafts.namespace == namespace, store.selectedProjectID == projectID else { return }
        if ok, session.visitID == visit, session.memoRevisions[id, default: 0] == revision, drafts.memo(for: id) == memo {
            drafts.clearMemo(id)
        }
        if ok, !fileIDs.isEmpty, drafts.files(for: attachmentKey).map(\.id) == fileIDs { drafts.clear(attachmentKey) }
        fold {
            session.inFlight.remove(id)
            guard session.visitID == visit else { return }
            if ok {
                if review.decision.kind == "usage_limit", let current = latest(id), current.status == "open" {
                    // A resume attempt may leave the same card open with stillLimited=true.
                    session.reviews[id] = makeReview(current)
                    session.engaged.remove(id)
                    session.answeredHere.remove(id)
                } else {
                    session.answeredHere.insert(id)
                    moveOn(from: [id])
                }
                session.memoOnly.remove(id)
                if session.memoRevisions[id, default: 0] == revision { session.reviews[id]?.note = "" }
            } else {
                session.cardErrors[id] = refusal ?? (latest(id).map({ $0.status != "open" }) == true
                    ? String(localized: "이미 처리된 결재입니다. 내 요청의 수락은 확인하지 못해 메모를 남겼습니다.")
                    : store.errorMessage.map(friendlyError) ?? String(localized: "답변 결과를 확인하지 못했습니다. 내 메모는 남겼습니다."))
                if refusal != nil { session.reviews[id]?.choice = nil; session.memoOnly.remove(id) }
                sync()
            }
        }
    }

    private func runBatch(_ group: String, ids: [String]) async {
        let cards = list.live.filter { batchGroup($0) == group }
        let targets = batchTargets(cards)
        guard gateOpen, !session.batchBusy.contains(group), targets.map(\.id) == ids, !targets.isEmpty else { session.batchArmed[group] = nil; return }
        let namespace = drafts.namespace
        let projectID = store.selectedProjectID
        let visit = session.visitID
        let context = session.contextID
        let memos = ids.reduce(into: [String: String]()) { result, id in
            if let memo = drafts.memo(for: id) { result[id] = memo }
        }
        let revisions = session.memoRevisions
        var notes: [String: String] = [:]
        // 0.2.7: 카드에 붙인 첨부도 그 카드의 답과 함께 보낸다(메모처럼. 빼고 보내면 팀장은 첨부 없는 답을 받는다).
        var files: [String: [String]] = [:]
        for decision in targets {
            let memo = (session.reviews[decision.id]?.note ?? drafts.memo(for: decision.id) ?? decision.lastNote ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !memo.isEmpty { notes[decision.id] = memo }
            let attached = answerFileIDs(decision)
            if !attached.isEmpty { files[decision.id] = attached }
            if session.reviews[decision.id] == nil { session.reviews[decision.id] = makeReview(decision) }
        }
        session.batchBusy.insert(group)
        session.batchErrors[group] = nil
        for id in ids { session.inFlight.insert(id); session.engaged.insert(id); session.cardErrors[id] = nil }
        let results = await store.answerBatchResults(targets, notes: notes, files: files)
        guard session.contextID == context, drafts.namespace == namespace, store.selectedProjectID == projectID else { return }
        for id in ids {
            // A closed card is not proof that this device's request was accepted.
            if results[id] == .accepted, session.visitID == visit, session.memoRevisions[id, default: 0] == revisions[id, default: 0],
               drafts.memo(for: id) == memos[id] {
                drafts.clearMemo(id)
            }
            let attachmentKey = DecisionAnswerDraft.key(id)
            if results[id] == .accepted, let sent = files[id], drafts.files(for: attachmentKey).map(\.id) == sent { drafts.clear(attachmentKey) }
        }
        fold {
            for id in ids { session.inFlight.remove(id) }
            session.batchBusy.remove(group)
            guard session.visitID == visit else { return }
            for id in ids {
                switch results[id] ?? .notSent {
                case .accepted:
                    session.answeredHere.insert(id)
                    session.memoOnly.remove(id)
                    if session.memoRevisions[id, default: 0] == revisions[id, default: 0] { session.reviews[id]?.note = "" }
                case .conflict:
                    session.cardErrors[id] = String(localized: "다른 곳에서 바뀌었습니다. 내 메모는 남겼습니다. 최신 내용을 확인하세요.")
                case .unknown:
                    session.cardErrors[id] = String(localized: "답변 결과 확인 중입니다. 내 메모는 남겼습니다.")
                case .refused:
                    session.cardErrors[id] = String(localized: "답변을 반영하지 않았습니다. 내 메모는 남겼습니다.")
                case .notSent:
                    session.cardErrors[id] = String(localized: "보내지 않았습니다. 내 메모는 남겼습니다.")
                }
            }
            session.batchArmed[group] = nil
            let remaining = ids.filter { results[$0] != .accepted }.count
            if remaining > 0 { session.batchErrors[group] = String(localized: "\(remaining)건은 카드별 결과를 확인하세요. 메모는 남겼습니다.") }
            moveOn(from: Set(ids.filter { results[$0] == .accepted }))
            sync()
        }
    }

    @ViewBuilder private func savedMemo(_ id: String) -> some View {
        if let memo = drafts.memo(for: id), !memo.isEmpty {
            Text("내 메모 · 이 기기에 보관\n\(memo)")
                .font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.spacing(13.5, 1.5))
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
        }
    }

    /// 0.2.7: 팀장이 카드를 고쳐 다시 올렸다(replacedBy). 이 카드에 쓰던 메모와 첨부를 새 카드로 옮긴다.
    /// 새 카드에 이미 쓴 메모가 있으면 그 아래에 붙이고, 올리는 중이거나 실패한 첨부도 새 카드에서 끝나게 한다.
    private func carryDraft(from old: String, to new: String) {
        let memo = (session.reviews[old]?.note ?? drafts.memo(for: old) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !memo.isEmpty {
            let existing = session.reviews[new]?.note ?? drafts.memo(for: new) ?? ""
            let merged = DraftStore.mergedMemo(memo, into: existing)
            drafts.setMemo(merged, for: new)
            if session.reviews[new] != nil { session.reviews[new]?.note = merged }
            drafts.clearMemo(old)
        }
        drafts.carryAnswerFiles(from: old, to: new, uploads: store.composerUploads)
    }

    /// 0.2.7: 서버가 다시 연 카드(전달하지 못한 답)는 직전 답의 첨부를 돌려준다. 답 첨부 초안이 비었으면 그것으로 채운다
    /// (직전 메모를 메모칸에 되살리는 것과 같다. 앱은 답이 성공할 때 첨부 초안을 비웠다).
    private func restoreLastAnswerAttachments(_ decision: Decision) {
        guard decision.status == "open", answerTakesAttachments(decision), !decision.lastAnswerAttachments.isEmpty else { return }
        let key = DecisionAnswerDraft.key(decision.id)
        guard drafts.files(for: key).isEmpty, store.composerUploads.pending(for: key, drafts: drafts).isEmpty else { return }
        for file in decision.lastAnswerAttachments { drafts.addFile(file, for: key) }
    }

    private func reviewLatest(_ id: String) {
        guard let current = latest(id) else { return }
        if session.reviews[id] == nil { session.reviews[id] = makeReview(current) } else { session.reviews[id]?.reviewLatest(current) }
        // A server reopen brings back the previous note unless the person wrote their own.
        if drafts.memo(for: id) == nil, session.reviews[id]?.note.isEmpty == true { session.reviews[id]?.note = current.lastNote ?? "" }
        restoreLastAnswerAttachments(current)
        session.memoOnly.remove(id)
        session.cardErrors[id] = nil
    }

    private func reopen(_ decision: Decision, inPlace: Bool) async {
        guard store.canWrite, !reopening.contains(decision.id) else { return }
        reopening.insert(decision.id)
        reopenErrors[decision.id] = nil
        let context = session.contextID
        let ok = await store.reopenDecision(decision)
        guard session.contextID == context else { return }
        reopening.remove(decision.id)
        guard ok else {
            reopenErrors[decision.id] = store.errorMessage ?? String(localized: "다시 열지 못했습니다.")
            return
        }
        if inPlace, latest(decision.id)?.status == "open" {
            // The person asked for this change; show the reopened card right away.
            reviewLatest(decision.id)
        } else if !inPlace {
            reopenedNotice = decision
        }
    }

    private func loadOlder() async {
        guard let api = store.api, let projectID = store.selectedProjectID, !loadingOlder else { return }
        // Same key as the server (COALESCE(answered_at, created_at)). First page: below the payload's 50 newest done;
        // later pages: below the last page. Deep-linked decisions in olderDone never move the cursor.
        let before = olderCursor ?? store.decisions.filter { $0.status != "open" }.map(pagingKey).min()
        var path = "/api/projects/\(APIClient.segment(projectID))/decisions?status=done&limit=50"
        if let before { path += "&before=\(APIClient.segment(before))" }
        loadingOlder = true
        olderError = nil
        let context = session.contextID
        do {
            let page: [Decision] = try await api.request(path)
            guard session.contextID == context, store.selectedProjectID == projectID else { return }
            let known = Set(olderDone.map(\.id)).union(store.decisions.map(\.id))
            olderDone += page.filter { !known.contains($0.id) }
            if let oldest = page.map(pagingKey).min() { olderCursor = oldest }
            if page.count < 50 { olderExhausted = true }
        } catch {
            if session.contextID == context, store.selectedProjectID == projectID {
                olderError = friendlyLoadError(error, what: "지난 결재", verb: "불러오지")
            }
        }
        if session.contextID == context { loadingOlder = false }
    }

    private func pagingKey(_ decision: Decision) -> String { decision.answeredAt ?? decision.createdAt }

    private func copyCommand(_ command: String, member: String) {
        copyToPasteboard(command)
        copiedMember = member
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.6))
            if copiedMember == member { copiedMember = nil }
        }
    }

    // MARK: - Deep links

    private func handleLink(_ proxy: ScrollViewProxy) {
        guard let id = router.decisionID, store.hasState else { return }
        guard let decision = latest(id) ?? olderDone.first(where: { $0.id == id }) else { resolveMissingLink(id); return }
        router.decisionID = nil
        linkMissing = false
        if desk { showInPanel(decision); return }
        let target: InboxSegment = decision.status == "open" || session.answeredHere.contains(id) || session.engaged.contains(id) ? .open : .done
        if target == .done { session.expandedDone.insert(id) }
        if session.segment != target { session.segment = target }
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(160))
            withAnimation(.easeInOut(duration: 0.35)) { proxy.scrollTo(id, anchor: .center) }
            flashID = id
            try? await Task.sleep(for: .seconds(1.8))
            if flashID == id { flashID = nil }
        }
    }

    /// 기다리는 결재는 그 자리에서 펼치고, 끝난 결재는 '끝남'으로 넘겨 펼친다.
    private func showInPanel(_ decision: Decision) {
        let id = decision.id
        fresh = false
        if session.opensInPlace(decision) {
            let returning = session.segment != .open
            session.segment = .open
            // 이미 펼친 결재면 자리를 옮기지 않는다. '끝남'에서 넘어왔으면 목록이 맨 위에서 새로 시작하므로 그 결재를 보인다.
            if session.expandedID != id { expand(id) } else if returning { bringRequest = RevealRequest(target: id) }
        } else {
            session.segment = .done; fold { session.expandedDone = [id] }
            bringRequest = RevealRequest(target: id)
        }
        Task { @MainActor in
            flashID = id
            try? await Task.sleep(for: .seconds(1.8))
            if flashID == id { flashID = nil }
        }
    }

    /// The payload holds every open card and the 50 newest done ones; older links are fetched one by one.
    private func resolveMissingLink(_ id: String) {
        guard resolvingLink != id else { return }
        guard let api = store.api, let projectID = store.selectedProjectID else {
            linkMissing = true; router.decisionID = nil; return
        }
        resolvingLink = id
        let context = session.contextID
        Task { @MainActor in
            do {
                let found: Decision = try await api.request("/api/decisions/\(APIClient.segment(id))")
                guard session.contextID == context else { return }
                if resolvingLink == id { resolvingLink = nil }
                guard store.selectedProjectID == projectID, router.decisionID == id else { return }
                guard found.projectId.isEmpty || found.projectId == projectID else { linkMissing = true; router.decisionID = nil; return }
                // Open cards arrive with the next poll and are handled then.
                if found.status != "open", !olderDone.contains(where: { $0.id == id }) { olderDone.append(found) }
            } catch {
                guard session.contextID == context else { return }
                if resolvingLink == id { resolvingLink = nil }
                guard router.decisionID == id else { return }
                linkMissing = true; router.decisionID = nil
            }
        }
    }
}

// MARK: - 결재함 칸

private extension InboxView {
    /// iPhone 의 결재함처럼 위에 '기다림'과 '끝남'이 있고 그 아래가 목록이다.
    func panelScroll(_ model: InboxPanelModel) -> some View {
        let waiting = store.secretaryBadge(for: .inbox)
        return VStack(spacing: 0) {
            CESegmentPill(selection: Binding(get: { session.segment }, set: { session.segment = $0 }),
                          items: [(.open, waiting > 0 ? String(localized: "기다림 \(waiting)") : String(localized: "기다림")), (.done, String(localized: "끝남"))])
                .panelEdge().padding(.top, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) { panelContent(model) }
                    .panelEdge().padding(.top, 14).padding(.bottom, 24)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            // 두 목록은 저마다 맨 위에서 시작한다.
            .id(session.segment)
            .overlay(alignment: .top) { PanelCeiling() }
        }
        .modifier(InboxPanelScrollWatch(places: places))
        .modifier(InboxPanelKeys(live: $keysLive, inMemo: { router.inlineFieldFocused }) { press($0) })
        // 막힌 뒤에 답이 생겼으면 마우스로 고른 것이다.
        .onChange(of: session.pickedAnswer) { _, now in if now != nil, session.keyGate.blocked { session.keyGate.release() } }
    }

    @ViewBuilder func panelContent(_ model: InboxPanelModel) -> some View {
        if !store.hasState {
            EmptyTile(icon: store.isLoading ? nil : "tray", loading: store.isLoading,
                      title: store.isLoading ? String(localized: "결재를 불러오는 중입니다") : String(localized: "열린 프로젝트가 없습니다"), framed: false)
                .padding(.top, 48)
        } else if session.segment == .done {
            panelDone(model)
        } else {
            let uncertain = uncertainMembers, open = list.open
            if hasOpenNotices(open, uncertain: uncertain) { openNotices(open, uncertain: uncertain).padding(.bottom, 14) }
            if model.rows.isEmpty, !store.hasOwnerTodos {
                EmptyTile(title: String(localized: "기다리는 결재가 없어요"), detail: String(localized: "새 결재나 할 일이 생기면 여기에 보여요."), framed: false)
                    .frame(maxWidth: .infinity).padding(.top, 56).padding(.bottom, 40)
                    .transition(.opacity.animation(CEMotion.fade))
            } else if !model.rows.isEmpty {
                ForEach(model.singles) { panelRow($0, apart: false) }
                ForEach(model.groups) { panelGroup($0) }
                // 되돌리기 어려운 것과 승인 창은 한 번에 답할 수 없다. iPhone 처럼 따로 이름 붙이지 않고 같은 묶음의 끝에 둔다.
                if !model.groups.isEmpty, !model.apart.isEmpty || !model.approvals.isEmpty { Color.clear.frame(height: 10) }
                ForEach(model.apart) { panelRow($0, apart: true) }
                ForEach(model.approvals) { panelApproval($0) }
                panelKeys
            }
            // iPhone 과 같은 차례: 결재 다음이 할 일이다.
            HomeView(part: .owner).id(Self.todosID)
            #if os(macOS)
            DeskRulesRow().padding(.top, 4)
            #endif
        }
    }

    /// 키로 답할 수 있을 때만 보이는 안내. 자리는 늘 있어 목록이 밀리지 않는다.
    var panelKeys: some View {
        let live = keysLive && !router.inlineFieldFocused
        return InboxKeyHint(options: keyCard?.options.count, blocked: session.keyGate.blocked)
            .opacity(live ? 1 : 0).animation(CEMotion.fade, value: live)
            .frame(maxWidth: .infinity, minHeight: 28, alignment: .trailing)
            .panelInset()
    }

    /// 결재 하나: 펼쳤으면 카드, 아니면 한 줄.
    func panelRow(_ decision: Decision, apart: Bool) -> some View {
        let id = decision.id, current = latest(id) ?? decision
        let expanded = session.expandedID == id
        return VStack(spacing: 0) {
            if !expanded {
                InboxPanelDecisionRow(decision: current, who: store.askerName(current), waited: panelWaited(current), apart: apart) { expand(id) }
                    .id(id)
                    .overlay { FlashRing(on: flashID == id, radius: CERadius.row) }
                    .transition(.opacity.animation(CEMotion.fade))
            } else if current.status != "open", latest(id) != nil, !session.inFlight.contains(id) {
                panelOpened(id: id, name: current.title) { answeredStack(current) }
            } else {
                cardView(decision).padding(.vertical, 4)
                    .transition(.opacity.animation(CEMotion.fade))
            }
        }
        .modifier(SignInAnnouncer(decision: expanded ? current : nil))
        .modifier(InboxPanelSeat(id: id, places: places))
    }

    /// 펼친 줄(답한 결재, 끝난 결재, 승인 창). 맨 아래 '접기'로 다시 한 줄이 된다.
    func panelOpened<Inside: View>(id: String, name: String?, @ViewBuilder _ inside: () -> Inside) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)
        return VStack(alignment: .leading, spacing: 8) {
            inside()
            DisclosureLink(title: String(localized: "접기"), expanded: true, accessibilityLabel: name.map { "\($0), \(String(localized: "접기"))" }) { closePanelRow(id) }
        }
            .padding(EdgeInsets(top: 13, leading: 18, bottom: 14, trailing: 18))
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.ceInsideGlass, true)
            .background { if CE.macClean { MacCardFill(shape: shape) } else { shape.fill(CE.wash.opacity(0.045)) } }
            .overlay { if !CE.borderless { shape.strokeBorder(CE.line, lineWidth: CE.borderWidth) } }
            .overlay { FlashRing(on: flashID == id, radius: CERadius.card) }
            .id(id)
            .padding(.vertical, 4)
            .transition(.opacity.animation(CEMotion.fade))
    }

    func closePanelRow(_ id: String) {
        fold { if session.expandedID == id { session.expandedID = nil }; session.expandedDone.remove(id) }
    }

    func panelWaited(_ decision: Decision) -> String? {
        guard decision.status == "open" else { return nil }
        return HomeView.waitedLabel(decision, waitingSince: InboxHomePolicy.waitingStart(decision, members: store.members, notices: store.deliveryNotices))
    }

    /// 묶음은 이름과 수만. 틀이 없고, 오른쪽 단추 하나로 추천대로 모두 답한다(한 번 더 확인).
    @ViewBuilder func panelGroup(_ block: InboxBlock) -> some View {
        let group = block.group ?? "", ahead = block.group == InboxListModel.aheadGroup
        let targets = batchTargets(block.decisions)
        let busy = session.batchBusy.contains(group)
        let armedIDs = session.batchArmed[group] ?? []
        let armed = !armedIDs.isEmpty && (busy || armedIDs == targets.map(\.id))
        let offers = !targets.isEmpty && !armed && gateOpen && !store.isArchive
        let skipped = block.decisions.filter { latest($0.id)?.status == "open" }.count - targets.count
        SidePanelSection(ahead ? String(localized: "먼저 하고 있는 것") : group, count: block.decisions.count,
                         actionTitle: !offers ? nil : ahead ? String(localized: "\(targets.count)개 모두 이대로") : String(localized: "추천대로 모두 결정"), boxed: false,
                         action: { fold { session.batchArmed[group] = targets.map(\.id); session.batchErrors[group] = nil } }) {
            if armed {
                VStack(alignment: .trailing, spacing: 4) {
                    if skipped > 0, !busy {
                        Text("추천이 없거나 직접 고른 \(skipped)건은 따로 결정해 주세요").font(CEFont.meta).foregroundStyle(CE.ink2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    ConfirmBar(quoted: nil, verb: String(localized: "묶음 \(armedIDs.count)건 결정"), hint: String(localized: "각 결재의 추천대로 결정합니다"), busy: busy,
                               disabled: !gateOpen, stretch: false, desk: true,
                               onConfirm: { Task { await runBatch(group, ids: armedIDs) } },
                               onCancel: { fold { session.batchArmed[group] = nil } })
                }
                .frame(maxWidth: .infinity, alignment: .trailing)
                .padding(.vertical, 6)
                .transition(.opacity.animation(CEMotion.fade))
            }
            if let error = session.batchErrors[group] { ErrorLine(text: error).padding(.vertical, 4) }
            ForEach(block.decisions) { panelRow($0, apart: false) }
        }
    }

    /// 승인 창 앞에 멈춘 직원. 펼치면 창의 글과 터미널로 가는 길이 나온다.
    func panelApproval(_ member: Member) -> some View {
        let id = InboxPanelModel.rowID(member), now = plainOneLine(member.now)
        return VStack(spacing: 0) {
            if session.expandedID == id {
                panelOpened(id: id, name: member.name) {
                    approvalHeader(member)
                    CLIApprovalCard(member: member, session: session.approval("\(store.selectedProjectID ?? "")/\(member.id)"), fallback: String(localized: "여기서 답할 수 없는 창입니다. 화면을 보고 터미널에서 승인하거나 거절하세요."))
                }
            } else {
                SidePanelRow(plate: true, help: MemberStatusInfo(member).explanation, action: { expand(id) }) {
                    HStack(spacing: 10) {
                        Image(systemName: "terminal").font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.approval).frame(width: 18).accessibilityHidden(true)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(member.name).font(.ceSystem(size: 15, weight: .semibold)).foregroundStyle(CE.ink).lineLimit(1)
                            (Text("승인 창 앞").foregroundStyle(CE.approval) + Text(verbatim: now.isEmpty ? "" : " · \(now)").foregroundStyle(CE.ink2))
                                .font(CEFont.secondary).lineLimit(1)
                        }
                    }
                }
                .id(id)
                .transition(.opacity.animation(CEMotion.fade))
            }
        }
        .modifier(InboxPanelSeat(id: id, places: places))
    }

    /// '끝남': 답한 결재.
    @ViewBuilder func panelDone(_ model: InboxPanelModel) -> some View {
        if linkMissing { missingLinkNotice.padding(.bottom, 8) }
        if let notice = reopenedNotice {
            InlineNotice(tone: .accent, icon: "arrow.uturn.backward.circle", title: String(localized: "다시 열었습니다"), detail: "'\(notice.title)'",
                         actionTitle: String(localized: "결재할 항목 보기"), action: { reopenedNotice = nil; router.decisionID = notice.id })
                .padding(.bottom, 8)
        }
        if model.done.isEmpty, reopenedNotice == nil {
            EmptyTile(title: String(localized: "끝난 결재가 없어요"), detail: String(localized: "답한 결재가 여기에 모여요."), framed: false)
                .frame(maxWidth: .infinity).padding(.top, 56).padding(.bottom, 40)
        }
        LazyVStack(alignment: .leading, spacing: 0) { ForEach(model.done) { panelDoneRow($0) } }
        if store.doneDecisionCount > list.done.count, store.api != nil, !olderExhausted {
            Button(loadingOlder ? "불러오는 중" : "더 불러오기") { Task { await loadOlder() } }
                .ceGhostButton().controlSize(.small)
                .disabled(loadingOlder || store.connectionStatus != .connected)
                .frame(maxWidth: .infinity).padding(.top, 8)
        }
        if let olderError { ErrorLine(text: olderError) }
    }

    func panelDoneRow(_ decision: Decision) -> some View {
        let id = decision.id
        return VStack(spacing: 0) {
            if session.expandedDone.contains(id) {
                panelOpened(id: id, name: decision.title) {
                    AnsweredBody(decision: decision, asker: asker(decision))
                    savedMemo(id)
                    if decision.status == "closed", decision.closeKind != nil {
                        reopenControl(busy: reopening.contains(id)) { Task { await reopen(decision, inPlace: false) } }
                    }
                    if store.canReanswer(decision) { DecisionReanswerControl(decision: decision) }
                    if store.canRetire(decision) {
                        DecisionRetireControl(decision: decision) { changed in
                            if let index = olderDone.firstIndex(where: { $0.id == changed.id }) { olderDone[index] = changed }
                        }
                    }
                    if let error = reopenErrors[id] { ErrorLine(text: error) }
                    if !decision.shownDetail.isEmpty || !decision.images.isEmpty || decision.fileId != nil { doneBackground(decision) }
                }
            } else {
                InboxPanelDecisionRow(decision: decision, who: store.askerName(decision), waited: nil, apart: false) {
                    fold { session.expandedDone = [id] }
                    bringRequest = RevealRequest(target: id)
                }
                .id(id)
                .transition(.opacity.animation(CEMotion.fade))
            }
        }
        .modifier(InboxPanelSeat(id: id, places: places))
    }

    // MARK: 펼치기와 키

    /// 칸 안에서 접히고 펼쳐지는 것은 한 번의 움직임으로 한다. 옛 화면과 '동작 줄이기'는 바로 바뀐다.
    func fold(_ change: () -> Void) {
        if desk, tabVisible, !reduceMotion { withAnimation(CEMotion.fold, change) } else { change() }
    }
    func glide(_ change: () -> Void) {
        if reduceMotion { change() } else { withAnimation(CEMotion.panel, change) }
    }

    func expand(_ id: String?) {
        guard session.expandedID != id else { return }
        fresh = false
        places.confirmShownAt = nil; session.keyGate.release()
        fold { session.expandedID = id }
        // 위의 카드가 접히면서 펼친 제목이 밀려 올라갈 수 있다.
        if let id { bringRequest = RevealRequest(target: id) }
    }

    /// 칸을 처음 볼 때 맨 앞 결재를 펼쳐 둔다. 사람이 접었거나 다른 것을 펼쳤으면 건드리지 않는다.
    func openFirst() {
        guard desk, fresh, store.hasState, router.shows(.inbox), router.decisionID == nil else { return }
        fresh = false
        if session.expandedID == nil { session.expandedID = InboxPanelRules.first(list.panel?.rows ?? []) }
    }

    /// 답한 카드를 접고 다음 결재를 펼친다. 전에 골라 둔 것이 있어도 비워 둔 채 연다(메모는 남는다).
    func moveOn(from ids: Set<String>) {
        guard desk, let expanded = session.expandedID, ids.contains(expanded) else { return }
        let next = InboxPanelRules.expansion(answering: ids, expanded: expanded, rows: list.panel?.rows ?? [],
                                             writing: InboxPanelKeys.writing && !router.inlineFieldFocused, scrolling: places.scrolling)
        places.confirmShownAt = nil; session.keyGate.release()
        if let next { session.dropPick(next) }
        session.expandedID = next
        if let next { bringRequest = RevealRequest(target: next) }
    }

    /// 목록 결재의 남은 항목을 모두 보냈고 카드가 끝났다.
    func finishItems() {
        for id in closingItems where latest(id)?.status != "open" {
            closingItems.remove(id)
            fold { moveOn(from: [id]) }
        }
    }

    /// 숫자와 Return 을 받는 결재: 펼쳐 둔 열린 결재 하나. 되돌리기 어려운 결재와 명령 승인에는 키가 없다.
    var keyCard: Decision? {
        guard !store.isArchive, let id = session.expandedID, let card = latest(id), InboxPanelRules.takesKeys(card), !session.inFlight.contains(id),
              session.reviews[id].map({ !$0.isStale(comparedTo: card) }) ?? true else { return nil }
        return card
    }

    func press(_ key: ApprovalKey) -> Bool {
        guard session.segment == .open else { return false }
        switch key {
        case .next, .previous:
            guard let id = InboxPanelRules.step(from: session.expandedID, by: key == .next ? 1 : -1, rows: list.panel?.rows ?? []) else { return false }
            expand(id)
            return true
        case .number(let number):
            guard let card = keyCard else { return false }
            guard let option = InboxPanelRules.option(number, in: card) else { stopKeys(session.keyGate.text(), card); return false }
            switch session.keyGate.number(number) {
            case .pick:
                fold { reviewBinding(card).wrappedValue.choice = option.k; session.memoOnly.remove(card.id) }
            case let answer: stopKeys(answer, card)
            }
            return true
        case .text:
            guard let card = keyCard else { return false }
            stopKeys(session.keyGate.text(), card)
            return false
        case .confirm:
            guard let card = keyCard, let review = session.reviews[card.id],
                  review.showsConfirmation(comparedTo: card, memoOnly: session.memoOnly.contains(card.id)) else { return false }
            if gateOpen, session.keyGate.confirms(), ConfirmHold.accepts(shownAt: places.confirmShownAt) { Task { await submit(card.id) } }
            return true
        case .cancel:
            var cancelled = false
            fold { cancelled = session.cancelPick() }
            return cancelled
        }
    }

    /// 대화에 쓰려던 글일 수 있다. 다시 고를 때까지 Return 으로 결정하지 않는다.
    func stopKeys(_ answer: ApprovalKeyGate.Answer, _ card: Decision) {
        if case .undo = answer { fold { session.dropPick(card.id) } }
    }
}

extension InboxReviewState {
    /// 펼친 결재에 고른 답(선택지, 또는 '메모만 보내기').
    var pickedAnswer: String? {
        guard let id = expandedID else { return nil }
        return reviews[id]?.choice ?? (memoOnly.contains(id) ? "\u{0}memo" : nil)
    }
    /// 고른 것만 비운다. 메모와 첨부는 남는다.
    func dropPick(_ id: String) {
        if reviews[id]?.choice != nil { reviews[id]?.choice = nil }
        memoOnly.remove(id)
    }
    /// Esc 의 첫 누름: 펼친 결재에서 고른 것을 취소하고 멈춘 키를 푼다. 할 일이 없었으면 false.
    func cancelPick() -> Bool {
        guard let id = expandedID, !inFlight.contains(id), keyGate.blocked || pickedAnswer != nil else { return false }
        keyGate.release()
        dropPick(id)
        return true
    }
    /// 링크로 온 결재를 기다리는 목록에서 펼칠 것인가. 끝난 결재는 '끝남'에서 보인다.
    func opensInPlace(_ decision: Decision) -> Bool {
        decision.status == "open" || answeredHere.contains(decision.id) || engaged.contains(decision.id) || expandedID == decision.id
    }
}

#if os(iOS)
/// 결재와 할 일이 함께 있으면 '결재 2 · 할 일 1'. 할 일은 결재 카드 아래라 첫 화면에 안 보일 수 있어, 누르면 거기로 내려간다.
private struct InboxTodoJump: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        let decisions = store.navBadge(for: .inbox), mine = store.statusBadge
        if decisions > 0, mine > 0 {
            // 오류 난 팀장이나 전하지 못한 글이 섞이면 아래 카드의 제목과 같이 '확인할 것'이다.
            let todos = store.todos.filter { !$0.done }.count == mine
            Button { router.todosRequested = true } label: {
                HStack(spacing: 5) {
                    Text(verbatim: [SecretaryHomeText.pending(decisions), todos ? String(localized: "할 일 \(mine)") : String(localized: "확인할 것 \(mine)")].joined(separator: " · ")).monospacedDigit()
                    Image(systemName: "chevron.down").font(.caption2.weight(.bold)).accessibilityHidden(true)
                }
                .font(CEFont.secondary.weight(.medium)).foregroundStyle(CE.ink2)
                .padding(.horizontal, 4)
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.vertical, -12)
            .accessibilityHint(todos ? "할 일로 내려갑니다" : "확인할 것으로 내려갑니다")
        }
    }
}
#endif

/// Web segment pill: thin glass capsule; the active half is a violet drop with a ring that slides between halves.
private struct InboxSegmentBar: View {
    @Binding var segment: InboxSegment
    let openCount: Int
    let doneCount: Int
    let stretch: Bool
    @Namespace private var drop
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        #if os(iOS)
        // 기다리는 수만 붙인다. 끝난 수는 할 일이 아니다.
        CESegmentPill(selection: $segment, items: [(.open, openCount > 0 ? String(localized: "기다림 \(openCount)") : String(localized: "기다림")), (.done, String(localized: "끝남"))], stretch: stretch)
        #else
        pill
        #endif
    }

    private var pill: some View {
        HStack(spacing: 2) {
            InboxSegmentItem(title: String(localized: "결재할 항목"), count: openCount, highlightCount: true, selected: segment == .open,
                             stretch: stretch, drop: drop) { segment = .open }
            InboxSegmentItem(title: String(localized: "결재된 항목"), count: doneCount, highlightCount: false, selected: segment == .done,
                             stretch: stretch, drop: drop) { segment = .done }
        }
        // Scoped to the pill: only the drop slides; the list below swaps without animating every card.
        .animation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.82), value: segment)
        .padding(3)
        .cardPill()
        .fixedSize(horizontal: !stretch, vertical: false)
        .frame(maxWidth: stretch ? .infinity : nil, alignment: .leading)
    }
}

/// One half of the segment pill (web .ibx-seg__item: 44 tall on the web, 13.5 / 600, ink-2 that brightens on hover).
/// Pending decisions show their count as an accent bubble so they read at a glance; the done count stays plain.
private struct InboxSegmentItem: View {
    let title: String
    let count: Int
    let highlightCount: Bool
    let selected: Bool
    let stretch: Bool
    let drop: Namespace.ID
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                if highlightCount && count > 0 {
                    InboxCount(count: count, accent: true)
                } else {
                    Text("\(count)").fontWeight(.bold).monospacedDigit()
                }
            }
            .font(segmentFont)
            .foregroundStyle(selected ? CE.onSelection : hovering ? CE.ink : CE.ink2)
            .lineLimit(1)
            .padding(.horizontal, stretch ? 8 : 14)
            .frame(maxWidth: stretch ? .infinity : nil, minHeight: isMac ? 40 : 44)
            .background {
                if selected {
                    CECapsule().fill(CE.borderless ? CE.style.dark ? CE.wash.opacity(0.16) : CE.bg : CE.selectionFill)
                        .overlay { CECapsule().strokeBorder(CE.selectionLine, lineWidth: CE.borderWidth) }
                        .shadow(color: CE.isStandard ? CE.violet.opacity(0.45) : .clear, radius: 10, y: 2)
                        .matchedGeometryEffect(id: "drop", in: drop)
                }
            }
            .contentShape(CECapsule())
            .animation(.linear(duration: 0.12), value: hovering)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityLabel("\(title) \(count)건")
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    private var segmentFont: Font {
        #if os(macOS)
        .ceSystem(size: 13.5, weight: .semibold)
        #else
        CEFont.rowTitle
        #endif
    }
}

/// Web .ibx-count: a 20pt bubble, 12 / 650. Neutral is white .12 with ink digits; accent is the accent fill with white.
/// 깔끔: the neutral count is a plain grey number.
private struct InboxCount: View {
    let count: Int
    var accent = false
    private var plain: Bool { CE.borderless && !accent }
    var body: some View {
        Text("\(count)")
            .font(isMac ? .ceSystem(size: 12, weight: .semibold) : CEFont.caption.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(accent ? CE.onAccent : plain ? CE.ink2 : CE.ink)
            .padding(.horizontal, plain ? 0 : 6)
            .frame(minWidth: plain ? nil : 20, minHeight: 20)
            .background(accent ? CE.accentFill : CE.wash.opacity(plain ? 0 : 0.12), in: CECapsule())
            .fixedSize()
    }
}

/// Group container (web .ibx-group): violet tint with a violet ring. Its tree is the same for one card and several so
/// a card never remounts (and loses its memo focus) when a second card joins; only the header and tint appear.
/// 깔끔: no box around the cards, only the header above them.
private struct GroupFrame<Header: View, Content: View>: View {
    let single: Bool
    let wide: Bool
    @ViewBuilder var header: Header
    @ViewBuilder var content: Content
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(wide ? 26 : 24), style: .continuous)
        VStack(alignment: .leading, spacing: 10) {
            header
            content
        }
        .padding(single || CE.borderless ? 0 : (wide ? 10 : 8))
        .background(CE.violet.opacity(single || CE.borderless ? 0 : 0.1), in: shape)
        .overlay { shape.strokeBorder(CE.violet.opacity(single || CE.borderless ? 0 : 0.3)) }
    }
}

/// Save the intra-card offset as well as the ID; a tall review returns to the paragraph being read.
struct InboxScrollLocation {
    let top: CGFloat
    let height: CGFloat
    func anchor(viewport: CGFloat) -> UnitPoint {
        // Restore through a one-point marker at the card's top. Unlike the whole card, its alignment
        // remains defined even when the card height equals the viewport or spans several screens.
        guard viewport > 1 else { return .top }
        return UnitPoint(x: 0, y: top / (viewport - 1))
    }
}

private struct InboxCardFrames: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, latest in latest })
    }
}

private struct InboxCardGeometry: View {
    let id: String
    static func locationID(_ id: String) -> String { "scroll-location-\(id)" }
    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                Color.clear.frame(width: 1, height: 1).id(Self.locationID(id))
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .preference(key: InboxCardFrames.self, value: [id: geometry.frame(in: .named("inbox-scroll"))])
        }
        .allowsHitTesting(false)
    }
}
