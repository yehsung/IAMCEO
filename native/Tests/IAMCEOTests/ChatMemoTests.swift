import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0 가운데 대화: 기억해 둔 셈이 새로 한 셈과 같은지, Mac 의 메신저 모양·한 줄 입력칸이 제 화면에서만 켜지는지.
@MainActor final class ChatMemoTests: XCTestCase {
    private var stores: [AppStore] = []
    override func tearDown() async throws { for store in stores { store.prepareForReplacement() }; stores = [] }
    private func desk(recall: Bool = false) -> (AppStore, Router) {
        let store = DeskFixture.store(recall: recall)
        stores.append(store)
        return (store, DeskFixture.router(store))
    }

    private let base = Date(timeIntervalSince1970: 1_800_000_000)
    private func iso(_ seconds: Double) -> String { SampleWorkspace.format(base.addingTimeInterval(seconds)) }
    private func mine(_ id: String, at seconds: Double, reply: MessageReply? = nil) -> Message {
        var value = Message(id: id, projectId: "p", at: iso(seconds), mine: true, who: "나", kind: "나", body: id)
        value.delivery = "delivered"; value.reply = reply
        return value
    }
    private func theirs(_ id: String, at seconds: Double, member: String = "s", title: String = "", body: String = "말", decision: String? = nil) -> Message {
        var value = Message(id: id, projectId: "p", at: iso(seconds), mine: false, memberId: member, who: "비서", kind: "답변", title: title, body: body)
        value.decisionId = decision
        return value
    }
    private func decision(_ id: String, title: String, kind: String? = nil, status: String = "open", options: [String] = []) -> Decision {
        Decision(id: id, projectId: "p", kind: kind, title: title, options: options.map { DecisionOption(k: $0, label: $0) }, status: status, updatedAt: "1")
    }
    private func input(_ messages: [Message], decisions: [Decision] = [], requests: [OwnerRequest] = []) -> ChatRowInput {
        ChatRowInput(messages: ChatThreadContent(items: messages), members: DeskFixture.roster, secretaryIDs: ["s"], requests: requests, decisions: decisions,
                     secretaryThread: true, messenger: true, look: ChatLook(desk: true), day: base)
    }
    private func outline(_ rows: [ChatThreadRow]) -> [String] {
        rows.map { row in
            switch row {
            case .day(let id, let label, let gap): "\(id)|\(label)|\(gap)"
            case .unread(let gap): "unread|\(gap)"
            case .message(let message, let gap, let bubble, let end): "\(message.id)|\(message.body)|\(gap)|\(bubble)|\(end)"
            }
        }
    }

    // MARK: 기억

    func testRowMemoMatchesAFreshResult() {
        let memo = ChatRowMemo()
        var messages = [mine("m1", at: 0), theirs("s1", at: 10), theirs("s2", at: 20)]
        func check(_ value: ChatRowInput, builds: Int, _ why: String) {
            let kept = memo.plan(for: value), fresh = ChatRowPlan(value)
            XCTAssertEqual(outline(kept.rows), outline(fresh.rows), why)
            XCTAssertEqual(kept.replies, fresh.replies, why); XCTAssertEqual(kept.bubbles, fresh.bubbles, why)
            XCTAssertEqual(kept.decisionCards, fresh.decisionCards, why); XCTAssertEqual(kept.latestMine, fresh.latestMine, why)
            XCTAssertEqual(kept.requestCards.mapValues { $0.map(\.id) }, fresh.requestCards.mapValues { $0.map(\.id) }, why)
            XCTAssertEqual(memo.builds, builds, why)
        }
        check(input(messages), builds: 1, "처음")
        check(input(messages), builds: 1, "같은 재료는 다시 셈하지 않는다")
        messages[2].body = "고친 말"
        check(input(messages), builds: 2, "글이 고쳐짐")
        messages.append(mine("m2", at: 30, reply: MessageReply(state: "working", memberId: "s", since: iso(31))))
        check(input(messages), builds: 3, "새 글")
        messages[3].delivery = "failed"
        check(input(messages), builds: 4, "전달 상태")
        var request = OwnerRequest(id: "r", projectId: "p", sourceMessageIds: ["m1"], summary: "일", stage: .inProgress)
        check(input(messages, requests: [request]), builds: 5, "요청")
        request.stage = .done
        check(input(messages, requests: [request]), builds: 6, "요청 단계")
        var tomorrow = input(messages, requests: [request]); tomorrow.day = base.addingTimeInterval(86_400)
        check(tomorrow, builds: 7, "날이 바뀌면 '오늘'이 바뀐다")
    }

    /// 1초마다 도는 답 줄은 추린 글만 본다. 추린 글로 셈한 줄이 전체로 셈한 줄과 같아야 한다.
    func testReplyFeedGivesTheSameLines() {
        let states = ["queued", "behind", "waking", "checking", "blocked", "delivered", "working", "replied", "no_reply", "stopped", "other"]
        let members = ["s", "w", "pm"]
        var seed: UInt64 = 7
        func next(_ limit: Int) -> Int { seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407; return Int((seed >> 33) % UInt64(limit)) }
        for round in 0..<300 {
            let messages = (0..<(1 + next(14))).map { index -> Message in
                let at = Double(index * 10), member = members[next(3)]
                if next(3) == 0 { return theirs("t\(index)", at: at + Double(next(40)), member: member) }
                return mine("m\(index)", at: at, reply: next(5) == 0 ? nil : MessageReply(state: states[next(states.count)], memberId: member, since: iso(at + Double(next(20)))))
            }
            let now = base.addingTimeInterval(400), kept = ChatReplyFeed.relevant(messages)
            XCTAssertEqual(ChatReplyBoard.statuses(kept, names: [:], now: now, secretary: true), ChatReplyBoard.statuses(messages, names: [:], now: now, secretary: true), "\(round)")
            XCTAssertLessThanOrEqual(kept.count, messages.count)
        }
        XCTAssertTrue(ChatReplyFeed.relevant([mine("a", at: 0, reply: MessageReply(state: "working", memberId: "s", since: iso(0))),
                                              mine("b", at: 5, reply: MessageReply(state: "replied", memberId: "s", since: iso(5)))]).isEmpty, "다 끝났으면 볼 글이 없다")
    }

    // MARK: 간격과 겹친 제목

    func testCardsGetALittleMoreRoomAndTheTitleIsSaidOnce() {
        let asked = decision("d", title: "예약금을 얼마로 할까요?")
        let same = theirs("s1", at: 10, title: "예약금을 얼마로 할까요?", body: "예약금을 얼마로 할까요?", decision: "d")
        XCTAssertEqual(ChatSecretaryRow.parts(same, card: asked), [], "카드의 제목과 같은 말풍선은 뺀다")
        XCTAssertEqual(ChatSecretaryRow.parts(same).count, 1, "카드가 없으면 그대로")
        XCTAssertEqual(ChatSecretaryRow.parts(theirs("x", at: 0, title: "예약금을 얼마로 할까요?", body: "만 원이 가장 많아요.", decision: "d"), card: asked), ["만 원이 가장 많아요."], "덧붙인 말은 남긴다")
        XCTAssertEqual(ChatSecretaryRow.parts(theirs("y", at: 0, body: "예약금을 정해 주세요", decision: "d"), card: asked), ["예약금을 정해 주세요"], "다른 글은 줄이지 않는다")

        let rows = ChatRowPlan(input([theirs("s0", at: 0), same, theirs("s2", at: 20), theirs("s3", at: 30)], decisions: [asked])).rows
        let gaps = rows.compactMap { row -> CGFloat? in if case .message(_, let gap, _, _) = row { gap } else { nil } }
        let look = ChatLook(desk: true)
        XCTAssertEqual(gaps, [10, 8, 8, look.groupGap], "카드 앞뒤만 넓다")
        guard ChatBubbleMetrics.messenger(desk: true) else { return }
        XCTAssertLessThan(look.groupGap, 8)
    }

    // MARK: 메신저 모양

    func testMessengerKeepsSelection() {
        let desk = ChatLook(desk: true), old = ChatLook(desk: false)
        guard CE.style.bubble != .flat else { return }
        XCTAssertTrue(desk.messenger)
        XCTAssertEqual(old.messenger, !isMac, "iPhone 은 그대로, Mac 의 옛 화면은 메신저 모양이 아니다")
        XCTAssertEqual(desk.selectable, isMac, "Mac 은 글자를 끌어서 고른다")
        #if os(macOS)
        XCTAssertTrue(old.selectable)
        XCTAssertEqual(desk.maxWidth, 480); XCTAssertEqual(ChatLook(desk: true, roomy: false).maxWidth, 400)
        XCTAssertEqual(desk.gutter, 40); XCTAssertEqual(ChatLook(desk: true, roomy: false).gutter, 20)
        XCTAssertEqual([desk.groupGap, desk.betweenGroups, desk.paddingTop, desk.paddingBottom, desk.paddingHorizontal, desk.tail], [2, 12, 8, 9, 14, 7])
        XCTAssertEqual(desk.lineHeight, 1.5)
        #else
        XCTAssertEqual(desk, ChatLook(desk: true))
        XCTAssertEqual([desk.groupGap, desk.betweenGroups, desk.paddingTop, desk.tail], [old.groupGap, old.betweenGroups, old.paddingTop, old.tail])
        #endif
    }

    func testArchivedSecretaryProjectKeepsItsLook() {
        let (store, _) = desk()
        XCTAssertEqual(ChatLook(desk: store.panelDesk).messenger, ChatBubbleMetrics.messenger(desk: true))
        // 보관함과 옛 화면은 panelDesk 가 거짓이다(RouterPanelTests). 그때의 값은 0.4.0 과 같다.
        let old = ChatLook(desk: false)
        XCTAssertEqual(old.groupGap, ChatBubbleMetrics.groupGap); XCTAssertEqual(old.betweenGroups, ChatBubbleMetrics.betweenGroups)
        XCTAssertEqual(old.lineHeight, ChatBubbleMetrics.lineHeight); XCTAssertEqual(old.paddingHorizontal, ChatBubbleMetrics.paddingHorizontal)
        XCTAssertEqual(old.maxWidth, isMac ? ChatBubbleMetrics.macMaxWidth : .infinity); XCTAssertEqual(old.gutter, isMac ? 24 : 16)
        store.allowsPanels = false
        XCTAssertFalse(store.panelDesk)
        XCTAssertEqual(ComposerBar.slim(in: store, target: nil), !isMac)
    }

    /// 두 줄 카드의 둘째 줄은 셈을 되풀이하지 않는다. 남은 것의 이름은 목록에만, 못 한 것과 다른 곳은 카드에도 보인다.
    func testRequestCardLines() {
        var request = OwnerRequest(id: "r", projectId: "p", summary: "문자 다듬기", stage: .accepted, stageAt: iso(0), createdAt: iso(0), updatedAt: iso(0))
        request.itemCounts = RequestItemCounts(total: 3, done: 2, notDone: 0, open: 1)
        let now = base.addingTimeInterval(120)
        XCTAssertTrue(RequestCardText.statusLine(request, now: now).hasPrefix(RequestItemsText.count(total: 3, done: 2)))
        XCTAssertFalse(RequestCardText.statusLine(request, now: now, counted: false).contains(RequestItemsText.count(total: 3, done: 2)))
        XCTAssertFalse(RequestCardText.needsLook(.left(names: ["가"], more: 0)))
        XCTAssertTrue(RequestCardText.needsLook(.differs(1))); XCTAssertTrue(RequestCardText.needsLook(.notDone(count: 1, notes: [])))
    }

    // MARK: 입력칸

    func testSlimComposerOnTheMacDesk() {
        let (store, _) = desk(recall: true)
        XCTAssertTrue(ComposerBar.slim(in: store, target: nil))
        XCTAssertFalse(ComposerBar.slim(in: store, target: "w"), "팀장에게 직접 쓸 때는 받는 이가 보인다")
        DeskFixture.choose("plain", in: store)
        XCTAssertFalse(ComposerBar.slim(in: store, target: nil), "비서 모드가 아닌 프로젝트")
    }

    func testReplyToggleIsOffAndSkipsIrreversible() {
        let plain = decision("a", title: "예약금을 얼마로 할까요?", options: ["만 원", "이만 원"])
        let danger = decision("b", title: "되돌릴 수 없는 정리를 할까요?"), command = decision("c", title: "명령", kind: "tool_permission")
        let done = decision("d", title: "끝난 것", status: "answered"), all = [plain, danger, command, done]
        XCTAssertEqual(ViewedDecision.open(expanded: "a", decisions: all)?.id, "a")
        for id in ["b", "c", "d", "없음"] { XCTAssertNil(ViewedDecision.open(expanded: id, decisions: all), id) }
        XCTAssertNil(ViewedDecision.open(expanded: nil, decisions: all))
        let (store, router) = desk()
        router.showPanel(.inbox); router.inboxReview.expandedID = "a"
        XCTAssertTrue(store.decisionReplies.picks.isEmpty, "펼치기만 해서는 켜지지 않는다")
        XCTAssertTrue(DecisionReplies.Pick(plain, fileID: nil).matches(plain))
    }

    /// 세 칸 화면에서 방금 보낸 글로 가도 오른쪽의 상세는 닫히지 않는다.
    func testOpeningTheSentMessageKeepsTheDetail() {
        let (_, router) = desk()
        router.showPanel(.status); router.memberID = "w"
        ComposerAcceptedMessage(namespace: "n", projectID: "p", targetMemberID: nil, messageID: "m").open(in: router)
        XCTAssertEqual(router.memberID, "w")
    }

    #if os(macOS)
    func testComposerHeightMemoMatches() {
        let texts = ["", "한 줄", "하나\n둘", "하나\n", String(repeating: "길게 이어지는 글입니다. ", count: 12), String(repeating: "줄\n", count: 40)]
        for _ in 0..<2 {
            for text in texts {
                for width in [220, 480, 700] as [CGFloat] {
                    XCTAssertEqual(MacComposerTextView.measuredSize(text: text, proposedWidth: width),
                                   CGSize(width: width, height: MacComposerTextView.freshHeight(text: text, width: width)), "\(text.prefix(8)) \(width)")
                }
            }
        }
        XCTAssertEqual(MacComposerTextView.measuredSize(text: texts[5], proposedWidth: 480).height, 154, "일곱 줄에서 멈춘다")
    }

    private struct Host: View {
        let intake: MacAttachmentIntake
        @State var target: String?
        var body: some View { ComposerBar(target: $target).environment(intake).frame(width: 600) }
    }
    private func composer(_ store: AppStore, _ router: Router, intake: MacAttachmentIntake) -> NSWindow {
        let window = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 640, height: 240), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: Host(intake: intake).environment(store).environment(router).environment(store.drafts))
        window.contentView?.layoutSubtreeIfNeeded()
        return window
    }
    private func editor(in view: NSView?) -> MacComposerTextView.Editor? {
        guard let view else { return nil }
        if let editor = view as? MacComposerTextView.Editor { return editor }
        return view.subviews.lazy.compactMap { self.editor(in: $0) }.first
    }

    /// 조합 중인 한글은 칸을 여닫고 바꿔도 그대로다(입력칸을 다시 만들지 않는다).
    func testCompositionSurvivesPanelChanges() async throws {
        let (store, router) = desk()
        let window = composer(store, router, intake: MacAttachmentIntake())
        defer { window.contentView = nil; window.close() }
        let first = try XCTUnwrap(editor(in: window.contentView))
        first.setMarkedText("한", selectedRange: NSRange(location: 1, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
        for step in [{ router.showPanel(.inbox) }, { router.closePanel() }, { router.showPanel(.files) }, { router.showPanel(.now) }] {
            step()
            try await Task.sleep(for: .milliseconds(30))
            window.contentView?.layoutSubtreeIfNeeded()
            XCTAssertTrue(editor(in: window.contentView) === first)
            XCTAssertTrue(first.hasMarkedText()); XCTAssertEqual(first.string, "한")
        }
    }

    /// 현황 칸에서 팀장 상세를 연 동안에도 첨부를 받는다. 칸이 대화를 덮은 때만 거절한다.
    func testDropWorksWhileAMemberDetailIsOpen() async throws {
        let (store, router) = desk()
        router.showPanel(.status); router.memberID = "w"
        let window = composer(store, router, intake: MacAttachmentIntake())
        defer { window.contentView = nil; window.close() }
        let first = try XCTUnwrap(editor(in: window.contentView))
        XCTAssertNotEqual(first.rejectionReason?(), String(localized: "구성원 상세를 닫은 뒤 첨부해 주세요"))
        let ready = await pollUntil("첨부를 받을 준비", timeout: .seconds(3)) { first.canReceive?() == true }
        XCTAssertTrue(ready)
        XCTAssertEqual(MacAttachmentPolicy(archived: false, connected: true, writable: true, missingTarget: false, panelCovers: true).reason, DeskText.attachLater)
    }
    #endif
}
