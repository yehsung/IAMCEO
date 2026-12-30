import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.3.1 비서 대화 경험(명세 §5 A1·A2·A5·A6·A7·A10·A13). 모두 비서 모드의 비서 칸에서만 바뀌고, 모드가 꺼진 칸·옛 서버는 지금 그대로다.
/// 0.3.0 의 SecretaryModeTests(모드 판정·범위·팀 소식)를 넓힌다.
@MainActor
final class SecretaryChatTests: XCTestCase {
    private let mode = ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")
    private let roster = [Member(id: "pm", projectId: "p", name: "학습 웹 총괄", kind: "conductor"),
                          Member(id: "s", projectId: "p", name: "비서", kind: "secretary"),
                          Member(id: "w", projectId: "p", name: "화면", kind: "worker")]
    private let base = Date(timeIntervalSince1970: 1_800_000_000)
    private func iso(_ seconds: Double) -> String { SampleWorkspace.format(base.addingTimeInterval(seconds)) }

    private func message(_ id: String, at seconds: Double, mine: Bool = false, member: String? = nil, who: String = "", kind: String = "답변",
                         title: String = "", body: String = "", channel: String? = nil) -> Message {
        var value = Message(id: id, projectId: "p", at: iso(seconds), mine: mine, memberId: member, who: who, kind: kind, title: title, body: body)
        value.channel = channel
        if mine { value.delivery = "delivered" }
        return value
    }
    private func secretary(_ id: String, at seconds: Double, kind: String = "답변", title: String = "", body: String = "말") -> Message {
        message(id, at: seconds, member: "s", who: "비서", kind: kind, title: title, body: body)
    }
    private func reply(_ state: String, since: Double, doing: String? = nil, slow: Bool? = nil, readAt: Double? = nil, replyId: String? = nil) -> MessageReply {
        MessageReply(state: state, memberId: "s", since: iso(since), readAt: readAt.map(iso), replyId: replyId, doing: doing, slow: slow)
    }

    // MARK: A1 받은 말풍선

    func testOnlyTheSecretarysOwnWordsBecomeBubbles() {
        let ids: Set<String> = ["s"]
        XCTAssertTrue(AppStore.isSecretaryMessage(secretary("a", at: 0), secretaryIDs: ids, members: roster))
        XCTAssertFalse(AppStore.isSecretaryMessage(message("b", at: 0, mine: true), secretaryIDs: ids, members: roster), "내 글")
        XCTAssertFalse(AppStore.isSecretaryMessage(message("c", at: 0, member: "s", who: "비서", kind: "시스템"), secretaryIDs: ids, members: roster), "서버 시스템 글")
        // 모드를 켜기 전의 총괄 보고는 비서 칸(채널 없음)에 남아도 보고 카드 그대로다.
        XCTAssertFalse(AppStore.isSecretaryMessage(message("d", at: 0, member: "pm", who: "학습 웹 총괄", kind: "완료"), secretaryIDs: ids, members: roster))
        // 명부에서 빠진 앞 비서(CLI 를 바꿔 새로 띄움)의 글은 서버가 붙인 이름으로 안다.
        XCTAssertTrue(AppStore.isSecretaryMessage(message("e", at: 0, member: "old-s", who: "비서"), secretaryIDs: ids, members: roster))
        XCTAssertTrue(AppStore.isSecretaryMessage(message("f", at: 0, member: "old-s", who: "Assistant"), secretaryIDs: ids, members: roster))
        XCTAssertFalse(AppStore.isSecretaryMessage(message("g", at: 0, member: "old-pm", who: "결제 총괄"), secretaryIDs: ids, members: roster))
        // 명부에 있는 다른 직원이 이름이 '비서'여도 비서가 아니다.
        let named = roster + [Member(id: "w2", projectId: "p", name: "비서", kind: "worker")]
        XCTAssertFalse(AppStore.isSecretaryMessage(message("h", at: 0, member: "w2", who: "비서"), secretaryIDs: ids, members: named))
    }

    /// 표만 있는 글도 표로 그린다. 세지 않으면 `|` 글자가 그대로 보였다.
    func testATableAloneIsDrawnAsATable() {
        XCTAssertTrue(ChatBodyText.isStructured("| 이름 | 값 |\n|---|---:|\n| 가 | 1 |"))
        XCTAssertTrue(ChatBodyText.isStructured("정리했어요.\n이름 | 값\n--- | ---\n가 | 1"))
        XCTAssertFalse(ChatBodyText.isStructured("A | B 중에 골라 주세요"))
        XCTAssertFalse(ChatBodyText.isStructured("위 | 아래\n그다음 줄"))
        XCTAssertFalse(ChatBodyText.isStructured("첫 줄\n---\n둘째 줄"))
    }
    func testBubblePartsAndKindMarks() {
        // 제목과 본문이 다 있으면 말풍선 둘, 같으면 하나, 자동 보고 머리는 뗀다.
        XCTAssertEqual(ChatSecretaryRow.parts(secretary("a", at: 0, kind: "완료", title: "끝났어요", body: "README 에 한 줄 넣었어요.")),
                       ["끝났어요", "README 에 한 줄 넣었어요."])
        XCTAssertEqual(ChatSecretaryRow.parts(secretary("b", at: 0, title: "", body: "네, PM에게 맡겼어요.")), ["네, PM에게 맡겼어요."])
        XCTAssertEqual(ChatSecretaryRow.parts(secretary("c", at: 0, kind: "알림", title: "확인했어요", body: "(자동) 확인했어요")), ["확인했어요"])
        XCTAssertEqual(ChatSecretaryRow.parts(secretary("d", at: 0, title: "", body: "  ")), [])
        // 옛 앱용 '고를 것: …' 줄(서버 chat.secretary_choices_fallback)은 단추가 함께 보일 때만 숨긴다.
        var asked = secretary("e", at: 0, title: "", body: "어느 쪽을 고칠까요?\n고를 것: 결제 화면 · 로그인 화면")
        XCTAssertEqual(ChatSecretaryRow.parts(asked), ["어느 쪽을 고칠까요?\n고를 것: 결제 화면 · 로그인 화면"], "choices 없으면 그대로")
        asked.choices = ["결제 화면", "로그인 화면"]
        XCTAssertEqual(ChatSecretaryRow.parts(asked), ["어느 쪽을 고칠까요?"])
        var english = secretary("f", at: 0, title: "", body: "Which one?\nOptions: A · B")
        english.choices = ["A", "B"]
        XCTAssertEqual(ChatSecretaryRow.parts(english), ["Which one?"])
        // 종류 꼬리표 대신: 완료 초록 점, 막힘 빨간 점 + '막힘'. 진행·알림·답변은 없음.
        XCTAssertEqual(ChatSecretaryRow.mark("완료"), .done)
        XCTAssertEqual(ChatSecretaryRow.mark("막힘"), .blocked)
        for kind in ["답변", "진행", "알림", "질문"] { XCTAssertNil(ChatSecretaryRow.mark(kind), kind) }
    }

    func testBubbleGroupsUseFourAndTwelveAndTimeOnlyAtTheGroupEnd() {
        let rows = chatThreadRows([
            message("m1", at: 0, mine: true, body: "결제 화면 좀 손봐줘"),
            secretary("s1", at: 20), secretary("s2", at: 50), secretary("s3", at: 80),
            // 3분 넘게 떨어지면 다른 묶음.
            secretary("s4", at: 300),
            message("m2", at: 320, mine: true, body: "응"),
            secretary("s5", at: 330),
        ], bubbles: ["s1", "s2", "s3", "s4", "s5"])
        let messages: [(id: String, gap: CGFloat, bubble: Bool, end: Bool)] = rows.compactMap { row in
            if case .message(let message, let gap, let bubble, let end) = row { return (message.id, gap, bubble, end) }
            return nil
        }
        XCTAssertEqual(messages.map(\.id), ["m1", "s1", "s2", "s3", "s4", "m2", "s5"])
        let near = ChatBubbleMetrics.groupGap, far = ChatBubbleMetrics.betweenGroups
        XCTAssertEqual(messages.map(\.gap), [10, far, near, near, far, far, far], "Mac 은 같은 묶음 4·묶음 사이 12, iPhone 은 2·10(0.3.4)")
        XCTAssertEqual(messages.map(\.bubble), [false, true, true, true, true, false, true])
        XCTAssertEqual(messages.filter(\.bubble).map(\.end), [false, false, true, true, true], "시각은 묶음 끝에만")
        // 모드가 꺼진 칸(말풍선 없음)은 지금 간격 그대로(말하는 쪽이 바뀌면 16).
        let plain = chatThreadRows([message("m1", at: 0, mine: true, body: "a"), message("r1", at: 20, member: "pm", who: "총괄", kind: "완료", body: "b"),
                                    message("r2", at: 40, member: "pm", who: "총괄", kind: "완료", body: "c")])
        let gaps = plain.compactMap { row -> CGFloat? in if case .message(_, let gap, let bubble, let end) = row { XCTAssertFalse(bubble); XCTAssertTrue(end); return gap }; return nil }
        XCTAssertEqual(gaps, [10, 16, 10])
    }

    /// 0.3.4: iPhone 비서 칸은 글마다 시각을 달지 않고, 날이 바뀌거나 30분 넘게 떨어진 곳에 시각 한 줄을 둔다. 끄면(다른 칸·Mac) 예전 그대로다.
    func testClockLinesReplaceTheTimeUnderEveryBubble() {
        let messages = [secretary("s1", at: 0), secretary("s2", at: 60), secretary("s3", at: 60 + 30 * 60), message("m1", at: 60 + 45 * 60, mine: true, body: "응")]
        func labels(_ clock: Bool) -> [String] {
            chatThreadRows(messages, bubbles: ["s1", "s2", "s3"], clock: clock).compactMap { if case .day(_, let label, _) = $0 { label } else { nil } }
        }
        // iPhone 은 어느 줄에나 날을 함께 적는다('오늘 오후 3:48').
        func moment(_ index: Int) -> String { isMac ? clockTime(messages[index].at) : parseISODate(messages[index].at).map { ScheduleText.clock($0) } ?? "" }
        let first = moment(0), third = moment(2)
        XCTAssertEqual(labels(true).count, labels(false).count + 1)
        XCTAssertTrue(labels(true)[0].hasSuffix(" " + first), labels(true)[0])
        XCTAssertTrue(labels(true).contains { $0 == third || $0.hasSuffix(" " + third) })
        XCTAssertFalse(labels(false).contains { $0.contains(first) })
        let ids = chatThreadRows(messages, bubbles: ["s1", "s2", "s3"], clock: true).map(\.id)
        XCTAssertEqual(Set(ids).count, ids.count, "행 id 는 겹치지 않는다")
    }

    /// 0.3.4: iPhone 비서 칸의 내 글 발바닥은 답을 기다리는 가장 최근 글과 문제가 있는 글에만 단다. 못 보낸 글은 언제나 보인다.
    func testFooterStaysForTheLatestUnansweredAndEveryProblem() {
        func shows(_ delivery: String?, _ step: SecretaryReceipt.Step?, latest: Bool, waits: Bool = false, noted: Bool = false) -> Bool {
            ChatMineRow.showsFooter(delivery: delivery, step: step, latest: latest, waits: waits, noted: noted)
        }
        XCTAssertTrue(shows("delivered", .delivered, latest: true))
        XCTAssertTrue(shows("delivered", .reading, latest: true))
        XCTAssertFalse(shows("delivered", .replied, latest: true), "답이 바로 아래에 있다")
        XCTAssertFalse(shows("delivered", .read, latest: false))
        for state in ["failed", "held", "queued", "delivering", nil] { XCTAssertTrue(shows(state, nil, latest: false), state ?? "없음") }
        XCTAssertTrue(shows("delivered", .read, latest: false, noted: true), "답하기 전에 멈춘 글")
        XCTAssertTrue(shows("sent", nil, latest: false, waits: true))
    }

    func testBubbleWidthIsCappedOnMacAndEightyFivePercentOnIPhone() {
        XCTAssertEqual(ChatBubbleWidth.limit(width: 832, fraction: ChatBubbleMetrics.phoneFraction, cap: ChatBubbleMetrics.macMaxWidth), 620)
        XCTAssertEqual(ChatBubbleWidth.limit(width: 370, fraction: ChatBubbleMetrics.phoneFraction, cap: .infinity), 318.2, accuracy: 0.01)
        XCTAssertEqual(ChatBubbleWidth.limit(width: 300, fraction: ChatBubbleMetrics.phoneFraction, cap: ChatBubbleMetrics.macMaxWidth), 258, accuracy: 0.01)
        // 웹 기준 수치: 같은 비서 글을 웹은 .th-card .md(15px / 1.65)로, 내 말풍선 .th-mine 은 안 여백 10 15 11 로 그린다(검토 app-ui-2:
        // 1.45·10/14 는 웹보다 촘촘했다). 내 말풍선(ChatBodyText)도 1.65 다.
        // 0.3.4: iPhone 은 메신저 모양을 촘촘하게: 16 / 1.3, 모서리 18, 안 여백 8 13 8.
        XCTAssertEqual(ChatBubbleMetrics.radius, 18); XCTAssertEqual(ChatBubbleMetrics.tail, 5)
        XCTAssertEqual(ChatBubbleMetrics.paddingTop, isMac ? 10 : 8); XCTAssertEqual(ChatBubbleMetrics.paddingBottom, isMac ? 11 : 8)
        XCTAssertEqual(ChatBubbleMetrics.paddingHorizontal, isMac ? 15 : 13)
        XCTAssertEqual(ChatBubbleMetrics.textSize, 16, "Mac 과 iPhone 의 대화 글은 같은 크기다"); XCTAssertEqual(ChatBubbleMetrics.lineHeight, isMac ? 1.65 : 1.3)
        XCTAssertEqual(ChatBubbleMetrics.groupGap, isMac ? 4 : 2); XCTAssertEqual(ChatBubbleMetrics.betweenGroups, isMac ? 12 : 10)
        XCTAssertEqual(ChatBubbleMetrics.pillHeight, 32)
    }

    #if os(macOS)
    /// 실제로 그린 말풍선: 긴 글은 620 에서 멈추고 짧은 글은 글 폭만큼, 시각은 묶음 끝에만.
    func testDrawnBubbleStopsAt620AndHugsShortText() async throws {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        store.state = ProjectState(project: Project(id: "p", secretary: mode), members: roster)
        func draw(_ message: Message, groupEnd: Bool) async throws -> [String: CGRect] {
            try await SecretaryProbe.frames(ChatSecretaryRow(message: message, groupEnd: groupEnd)
                .environment(store).environment(Router()).frame(width: 880).padding(0),
                size: CGSize(width: 900, height: 400), waitFor: ["secretary.bubble.surface"])
        }
        let long = try await draw(secretary("l", at: 0, body: String(repeating: "결제 완료 메일의 문구를 고치고 영수증 링크를 바꿨어요. ", count: 12)), groupEnd: true)
        let wide = try XCTUnwrap(long["secretary.bubble.surface"])
        // 긴 글은 620 안에서 줄을 바꾼다(글자 폭만큼 감싸므로 낱말 경계에서 620 보다 조금 좁을 수 있다).
        XCTAssertLessThanOrEqual(wide.width, 620.5, "Mac 최대 폭 620")
        XCTAssertGreaterThan(wide.width, 580)
        XCTAssertNotNil(long["secretary.bubble.time"], "묶음 끝은 시각")
        let short = try await draw(secretary("s", at: 0, body: "네, 맡겼어요."), groupEnd: false)
        let narrow = try XCTUnwrap(short["secretary.bubble.surface"])
        XCTAssertLessThan(narrow.width, 200, "짧은 글은 글 폭만큼")
        XCTAssertGreaterThanOrEqual(narrow.height, 15 + 21, "글 15pt + 안 여백 위 10·아래 11")
        XCTAssertNil(short["secretary.bubble.time"], "묶음 안의 말풍선은 시각 없음")
    }

    /// 비서 말풍선 글의 줄 간격은 내 말풍선(ChatBodyText, 웹 .md 1.65)과 같다. 세 줄 답이 왼쪽만 촘촘하지 않다(검토 app-ui-2).
    func testBubbleTextLinesAreAsRoomyAsMyBubble() {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let text = "환불 답장 초안을 다듬었어요\n절반은 배송 지연이에요\n내일 아침에 다시 알려 드릴게요"
        // 비서 칸의 두 말풍선은 같은 글이다: 세 칸 화면(1.5)과 옛 화면(1.65) 모두.
        for look in [ChatLook(), ChatLook(desk: true)] {
            func height<V: View>(_ view: V) -> CGFloat {
                NSHostingView(rootView: view.environment(store).environment(Router()).environment(\.chatLook, look).frame(width: 500)).fittingSize.height
            }
            let secretary = height(SecretaryBubbleText(text: text))
            XCTAssertEqual(secretary, height(ChatBodyText(text: text, messenger: true)), accuracy: 0.5)
            XCTAssertGreaterThan(secretary, height(Text(text).font(.system(size: ChatBubbleMetrics.textSize)).fixedSize(horizontal: false, vertical: true)) + 2 * 4, "줄 사이 둘에 4pt 넘게 더한다")
        }
    }

    /// 글로 가기('답 보기'·'결과 보기')의 강조는 비서 말풍선 모양에 그린다. 칸 전체 폭으로 그려 묶음 끝 시각을 덮지 않는다(검토 app-ui-10).
    func testJumpHighlightHugsTheBubble() async throws {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        store.state = ProjectState(project: Project(id: "p", secretary: mode), members: roster)
        let frames = try await SecretaryProbe.frames(ChatSecretaryRow(message: secretary("h", at: 0, body: "네, 맡겼어요."), groupEnd: true, highlighted: true)
            .environment(store).environment(Router()).frame(width: 880),
            size: CGSize(width: 900, height: 300), waitFor: ["secretary.bubble.highlight", "secretary.bubble.surface", "secretary.bubble.time"])
        let ring = try XCTUnwrap(frames["secretary.bubble.highlight"]), surface = try XCTUnwrap(frames["secretary.bubble.surface"])
        let time = try XCTUnwrap(frames["secretary.bubble.time"])
        XCTAssertEqual(ring.width, surface.width, accuracy: 0.5, "말풍선 폭(칸 전체 880 이 아니다)")
        XCTAssertEqual(ring.height, surface.height, accuracy: 0.5)
        XCTAssertLessThan(ring.width, 300)
        XCTAssertGreaterThanOrEqual(time.minY, ring.maxY, "시각 글자는 테두리 밖")
        let plain = try await SecretaryProbe.frames(ChatSecretaryRow(message: secretary("h", at: 0, body: "네, 맡겼어요."), groupEnd: true)
            .environment(store).environment(Router()).frame(width: 880),
            size: CGSize(width: 900, height: 300), waitFor: ["secretary.bubble.surface"])
        XCTAssertNil(plain["secretary.bubble.highlight"])
    }

    /// 비서가 말 없이 턴을 끝내 서버가 남긴 확인 글(kind 시스템)이 요청의 답 글이면, 요청 카드는 그 시스템 글 아래에 그린다.
    /// 예전에는 시스템 행이 카드를 버려, PM 이 일을 시작해 목록을 다시 읽는 순간 카드가 대화에서 사라졌다(검토 app-state-1).
    func testRequestCardUnderAServerSystemNoteIsDrawn() async throws {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        store.state = ProjectState(project: Project(id: "p", secretary: mode), members: roster)
        let ack = message("msg_delegation_ack_1", at: 5, kind: "시스템", body: "비서가 PM에게 요청을 넘겼습니다")
        let request = OwnerRequest(id: "rq_ack", projectId: "p", sourceMessageIds: ["o1"], summary: "로그인 화면 보기", stage: .inProgress,
                                   stageAt: iso(10), createdAt: iso(0), updatedAt: iso(10))
        let anchors = RequestCardPlacement.anchors([{ var value = request; value.replyMessageId = ack.id; return value }()], shown: ["o1", ack.id])
        XCTAssertEqual(anchors[ack.id]?.map(\.id), ["rq_ack"], "답 글(시스템 확인 글)이 보이면 그 아래")
        let frames = try await SecretaryProbe.frames(ChatMessageRow(message: ack, secretaryThread: true, requestCards: anchors[ack.id] ?? [])
            .environment(store).environment(Router()).frame(width: 880),
            size: CGSize(width: 900, height: 400), waitFor: ["request.card.rq_ack"])
        XCTAssertNotNil(frames["request.card.rq_ack"])
    }

    /// 빠른 답·첫 만남 알약은 높이를 묶지 않는다: 글자가 커지면(iPhone Dynamic Type) 알약도 커진다. Mac 은 32(검토 app-ui-11).
    func testPillsGrowWithTheirText() {
        func height<V: View>(_ label: V) -> CGFloat {
            NSHostingView(rootView: Button {} label: { label }.buttonStyle(SecretaryPillStyle())).fittingSize.height
        }
        XCTAssertEqual(height(Text("결제 화면")), 32, accuracy: 0.5, "Mac 기본 32")
        XCTAssertGreaterThanOrEqual(height(Text("결제 화면").font(.system(size: 40))), 40, "큰 글자는 알약 밖으로 넘치지 않는다")
    }
    #endif

    // MARK: A2 읽는 중·하는 일

    func testFooterStepsReadDeliveredReadingReplied() {
        var sent = message("m", at: 0, mine: true, body: "결제 화면 좀 손봐줘")
        sent.reply = reply("delivered", since: 0)
        XCTAssertEqual(SecretaryReply.receipt(sent, name: "비서")?.label, "전달됨")
        XCTAssertEqual(SecretaryReply.receipt(sent, name: "비서")?.explanation, "비서에게 전달됐습니다. 곧 읽기 시작합니다.")
        sent.reply = reply("working", since: 2, readAt: 2)
        let reading = SecretaryReply.receipt(sent, name: "비서")
        XCTAssertEqual(reading?.label, "읽는 중"); XCTAssertEqual(reading?.step, .reading); XCTAssertEqual(reading?.tone, .live)
        XCTAssertEqual(reading?.explanation, "비서가 이 글을 읽기 시작했습니다(\(koTime(base.addingTimeInterval(2))))")
        // 턴 도중 막힘(승인 창 등)도 '읽는 중'.
        sent.reply = MessageReply(state: "blocked", memberId: "s", since: iso(3), reason: "approval")
        XCTAssertEqual(SecretaryReply.receipt(sent, name: "비서")?.label, "읽는 중")
        sent.reply = reply("replied", since: 9, readAt: 2, replyId: "s1")
        let replied = SecretaryReply.receipt(sent, name: "비서")
        XCTAssertEqual(replied?.label, "답함"); XCTAssertEqual(replied?.replyID, "s1"); XCTAssertEqual(replied?.tone, .success)
        sent.reply = reply("no_reply", since: 9, readAt: 2)
        XCTAssertEqual(SecretaryReply.receipt(sent, name: "비서")?.label, "읽음")
        sent.reply = reply("stopped", since: 9)
        XCTAssertEqual(SecretaryReply.receipt(sent, name: "비서")?.label, "전달됨")
        XCTAssertEqual(ChatReplyBoard.footnote(sent.reply, secretary: true), "멈췄어요. 다시 보내 주시면 이어서 읽을게요")
        XCTAssertEqual(ChatReplyBoard.footnote(sent.reply), "답하기 전에 멈췄습니다", "다른 칸은 그대로")
        // 받음 전(보내는 중·보류·실패)이나 답 상태가 없으면 지금의 전달 단어를 쓴다.
        sent.reply = nil
        XCTAssertNil(SecretaryReply.receipt(sent, name: "비서"))
        sent.reply = reply("replied", since: 9); sent.delivery = "held"
        XCTAssertNil(SecretaryReply.receipt(sent, name: "비서"))
        // 옛 서버(0.3.0): readAt·replyId 가 없어도 세 단계는 보인다('답 보기'만 빠진다).
        sent.delivery = "delivered"
        XCTAssertEqual(SecretaryReply.receipt(sent, name: "비서")?.label, "답함")
        XCTAssertNil(SecretaryReply.receipt(sent, name: "비서")?.replyID)
    }

    func testReplyLineSaysWhatTheSecretaryIsDoingWithSeconds() {
        func line(_ reply: MessageReply, at seconds: Double) -> ChatReplyStatus {
            ChatReplyBoard.status("m", reply: reply, name: "비서", now: base.addingTimeInterval(seconds), secretary: true)
        }
        XCTAssertEqual(line(reply("delivered", since: 0), at: 1).label, "비서에게 전달됨")
        XCTAssertFalse(line(reply("delivered", since: 0), at: 1).typing, "턴 시작 전에는 멈춘 점 하나")
        XCTAssertEqual(line(reply("working", since: 0), at: 3).label, "비서가 읽는 중…")
        XCTAssertTrue(line(reply("working", since: 0), at: 3).typing)
        XCTAssertEqual(line(reply("working", since: 0, doing: "thinking"), at: 3).label, "비서가 생각하는 중…")
        XCTAssertEqual(line(reply("working", since: 0, doing: "checking"), at: 3).label, "진행판을 보는 중…")
        XCTAssertEqual(line(reply("working", since: 0, doing: "handing"), at: 3).label, "PM에게 넘기는 중…")
        XCTAssertEqual(line(reply("working", since: 0, doing: "deciding"), at: 3).label, "결재에 답하는 중…")
        XCTAssertEqual(line(reply("working", since: 0, doing: "recording"), at: 3).label, "결정을 적는 중…")
        // 모르는 하는 일은 '읽는 중'.
        XCTAssertEqual(line(reply("working", since: 0, doing: "dreaming"), at: 3).label, "비서가 읽는 중…")
        // 10초가 넘으면 '· 12초', 1분이 넘으면 '· N분째'(일반 문구는 지금처럼 '읽고 일하는 중').
        XCTAssertEqual(line(reply("working", since: 0, doing: "checking"), at: 12).label, "진행판을 보는 중 · 12초")
        XCTAssertEqual(line(reply("working", since: 0), at: 12).label, "비서가 읽는 중 · 12초")
        XCTAssertEqual(line(reply("working", since: 0), at: 75).label, "비서가 읽고 일하는 중 · 1분째")
        XCTAssertEqual(line(reply("working", since: 0, doing: "handing"), at: 130).label, "PM에게 넘기는 중 · 2분째")
        // 일반 문구만 1초 늦게(앞 문구 유지), 구체 문구는 바로.
        XCTAssertTrue(line(reply("working", since: 0), at: 3).holdsPrevious)
        XCTAssertTrue(line(reply("working", since: 0, doing: "thinking"), at: 3).holdsPrevious)
        XCTAssertFalse(line(reply("working", since: 0, doing: "checking"), at: 3).holdsPrevious)
        // 경과 초가 바뀌어도 갈래는 같다(갈래가 바뀔 때만 늦춤을 따진다).
        XCTAssertEqual(line(reply("working", since: 0, doing: "checking"), at: 3).phase, line(reply("working", since: 0, doing: "checking"), at: 40).phase)
        XCTAssertNotEqual(line(reply("working", since: 0, doing: "checking"), at: 3).phase, line(reply("working", since: 0), at: 3).phase)
        // 받음 전·막힘은 지금 문구.
        XCTAssertEqual(line(MessageReply(state: "blocked", memberId: "s", since: iso(0), reason: "approval"), at: 3).label, "비서가 승인 창 앞에서 기다리는 중")
    }

    func testSlowTurnSaysItIsTakingAWhileAndOffersStop() {
        let slow = ChatReplyBoard.status("m", reply: reply("working", since: 0, doing: "checking", slow: true), name: "비서",
                                         now: base.addingTimeInterval(52), secretary: true)
        XCTAssertEqual(slow.label, "오래 걸리고 있어요 · 52초")
        XCTAssertTrue(slow.canStop)
        XCTAssertFalse(slow.typing)
        XCTAssertEqual(slow.tone, .attention)
        XCTAssertEqual(ChatReplyBoard.status("m", reply: reply("working", since: 0, slow: true), name: "비서",
                                             now: base.addingTimeInterval(130), secretary: true).label, "오래 걸리고 있어요 · 2분째")
        XCTAssertFalse(ChatReplyBoard.status("m", reply: reply("working", since: 0, doing: "checking"), name: "비서",
                                             now: base.addingTimeInterval(52), secretary: true).canStop, "움직이는 턴에는 멈추기 없음")
    }

    /// 모드가 꺼진 칸(또는 비서 칸이 아닌 칸)은 새 칸(doing·slow)이 와도 0.3.0 문구·점 그대로다.
    func testOtherThreadsKeepTheirLinesEvenWithTheNewFields() {
        var sent = message("m", at: 0, mine: true, body: "a")
        sent.reply = MessageReply(state: "working", memberId: "pm", since: iso(0), readAt: iso(0), doing: "checking", slow: true)
        let rows = ChatReplyBoard.statuses([sent], names: ["pm": "결제 총괄"], now: base.addingTimeInterval(20))
        XCTAssertEqual(rows.map(\.label), ["결제 총괄이 답을 쓰는 중…"])
        XCTAssertEqual(rows.first?.typing, true)
        XCTAssertEqual(rows.first?.canStop, false)
        XCTAssertEqual(rows.first?.holdsPrevious, false)
        sent.reply = MessageReply(state: "delivered", memberId: "pm", since: iso(0))
        XCTAssertEqual(ChatReplyBoard.statuses([sent], names: ["pm": "결제 총괄"], now: base).map(\.label), ["결제 총괄이 읽는 중…"])
        XCTAssertEqual(ChatReplyBoard.statuses([sent], names: ["pm": "결제 총괄"], now: base).first?.typing, true, "모드 꺼짐은 받음에도 움직이는 점")
    }

    func testSecretaryLinesHaveEnglish() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: root.appendingPathComponent("Resources/Shared/Localizable.xcstrings")))
        let strings = try XCTUnwrap((object as? [String: Any])?["strings"] as? [String: [String: Any]])
        func english(_ key: String) throws -> String {
            let localizations = try XCTUnwrap(strings[key]?["localizations"] as? [String: Any], key)
            let unit = try XCTUnwrap((localizations["en"] as? [String: Any])?["stringUnit"] as? [String: Any], key)
            return try XCTUnwrap(unit["value"] as? String, key)
        }
        XCTAssertEqual(String(format: try english("%@%@ 생각하는 중"), "Assistant", ""), "Assistant is thinking")
        XCTAssertEqual(String(format: try english("%@%@ 읽는 중"), "Assistant", ""), "Assistant is reading")
        XCTAssertEqual(String(format: try english("%@ · %lld초"), try english("진행판을 보는 중"), 12), "Checking the board · 12 s")
        XCTAssertEqual(String(format: try english("%@ · %lld초"), try english("오래 걸리고 있어요"), 52), "Taking a while · 52 s")
        XCTAssertEqual(String(format: try english("%@에게 전달됨"), "Assistant"), "Delivered to Assistant")
        // 머리 상태 줄은 한 꼴로 짧게(내비 부제 한 줄에 다 들어가게, 검토 app-ui-12).
        let headline = [String(format: try english("요청 %lld건 진행 중"), 1), String(format: try english("막힘 %lld"), 1),
                        String(format: try english("결재 %lld"), 1)].joined(separator: " · ")
        XCTAssertEqual(headline, "In progress 1 · Blocked 1 · Decisions 1")
        XCTAssertEqual(String(format: try english("요청 막힘 %lld"), 2), "Blocked 2")
        XCTAssertEqual(try english("%@에게 말하기"), "Message %@")
        for key in ["전달됨", "읽는 중", "답함", "읽음", "PM에게 넘기는 중", "결재에 답하는 중", "결정을 적는 중", "멈추기", "비서 준비 중", "대기 중",
                    "요청 %lld건 진행 중", "막힘 %lld", "요청 막힘 %lld", "결재 %lld", "기록함: %@", "지금 상황 알려 줘", "진행 중인 일", "결재할 것 있어?",
                    "멈췄어요. 다시 보내 주시면 이어서 읽을게요", "답 보기"] {
            XCTAssertFalse(SourceLiterals.hasHangul(try english(key)), key)
        }
    }

    // MARK: A5 빠른 답

    func testQuickRepliesShowOnlyForTheLatestSecretaryWordsWithNothingFromMeAfter() {
        let isSecretary: (Message) -> Bool = { AppStore.isSecretaryMessage($0, secretaryIDs: ["s"], members: self.roster) }
        var asked = secretary("s1", at: 10, body: "어느 쪽을 고칠까요?")
        asked.choices = ["결제 화면", " 결제 완료 메일 ", "결제 화면", "", "알아서 해 줘", "넷째"]
        let picked = SecretaryQuickReplies.choices([message("m1", at: 0, mine: true, body: "고쳐 줘"), asked], isSecretary: isSecretary)
        XCTAssertEqual(picked?.messageID, "s1")
        XCTAssertEqual(picked?.choices, ["결제 화면", "결제 완료 메일", "알아서 해 줘"], "빈 것·겹친 것은 빼고 세 개까지")
        // 그 뒤 서버 알림이 와도 그대로, 내가 답하면 사라진다.
        XCTAssertNotNil(SecretaryQuickReplies.choices([asked, message("x", at: 20, kind: "시스템", body: "알림")], isSecretary: isSecretary))
        XCTAssertNil(SecretaryQuickReplies.choices([asked, message("m2", at: 20, mine: true, body: "결제 화면")], isSecretary: isSecretary))
        // 가장 최근 비서 글에 단추가 없으면 앞 글의 단추를 되살리지 않는다.
        XCTAssertNil(SecretaryQuickReplies.choices([asked, secretary("s2", at: 30, body: "맡겼어요")], isSecretary: isSecretary))
        // 옛 서버(choices 없음)·빈 대화.
        XCTAssertNil(SecretaryQuickReplies.choices([secretary("s3", at: 0)], isSecretary: isSecretary))
        XCTAssertNil(SecretaryQuickReplies.choices([], isSecretary: isSecretary))
    }

    func testQuickReplyShortcutsDoNotTakeTheTabKeys() {
        // ⌘1~5 는 '이동' 메뉴(홈·결재함·팀·대화·자료)다. 빠른 답은 ⌥⌘1~3(같은 키로 글이 나가지 않게).
        XCTAssertEqual(SecretaryQuickSend.shortcutModifiers, [.command, .option])
        XCTAssertEqual(SecretaryQuickSend.shortcutLabel(0), "⌥⌘1")
    }

    // MARK: A6 머리 상태 줄

    func testHeadlineSaysRequestsBlockedAndDecisions() {
        XCTAssertEqual(SecretaryHeadline.text(summary: OwnerRequestSummary(open: 3, blocked: 1), openDecisions: 1, preparing: false),
                       "요청 2건 진행 중 · 막힘 1 · 결재 1")
        XCTAssertEqual(SecretaryHeadline.text(summary: OwnerRequestSummary(open: 2), openDecisions: 0, preparing: false), "요청 2건 진행 중")
        XCTAssertEqual(SecretaryHeadline.text(summary: OwnerRequestSummary(open: 1, blocked: 1), openDecisions: 0, preparing: false), "요청 막힘 1")
        XCTAssertEqual(SecretaryHeadline.text(summary: nil, openDecisions: 2, preparing: false), "결재 2")
        XCTAssertEqual(SecretaryHeadline.text(summary: OwnerRequestSummary(), openDecisions: 0, preparing: false), "대기 중")
        XCTAssertEqual(SecretaryHeadline.text(summary: nil, openDecisions: 0, preparing: false), "대기 중")
        // 막힌 수가 열린 수보다 크게 와도 음수가 되지 않는다.
        XCTAssertEqual(SecretaryHeadline.text(summary: OwnerRequestSummary(open: 1, blocked: 3), openDecisions: 0, preparing: false), "요청 막힘 1")
        XCTAssertEqual(SecretaryHeadline.text(summary: OwnerRequestSummary(open: 2), openDecisions: 1, preparing: true), "비서 준비 중")
    }

    func testHeadlineNeedsTheModeAndTheNewServer() throws {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        var decision = Decision(id: "d", projectId: "p", memberId: "pm", who: "학습 웹 총괄", title: "배포 시점")
        decision.status = "open"
        var project = Project(id: "p")
        store.state = ProjectState(project: project, members: roster, decisions: [decision])
        store.serverSecretaryChat = true
        XCTAssertNil(store.secretaryHeadline, "모드 꺼짐: 줄 없음")
        project.secretary = mode
        project.secretary?.requests = OwnerRequestSummary(open: 2, blocked: 1, updatedAt: iso(0))
        store.state?.project = project
        XCTAssertEqual(store.secretaryHeadline, isMac ? "요청 1건 진행 중 · 막힘 1 · 결재 1" : "요청 1건 진행 중 · 막힘 1", "iPhone 은 옆의 '결재 1' 단추가 말한다(0.3.4)")
        store.serverSecretaryChat = false
        XCTAssertNil(store.secretaryHeadline, "옛 서버(0.3.0): 줄 없음")
        store.serverSecretaryChat = true
        // 비서를 아직 띄우지 않았거나 여는 중이면 '비서 준비 중'.
        store.state?.members = roster.filter { $0.kind != "secretary" }
        XCTAssertEqual(store.secretaryHeadline, "비서 준비 중")
        var opening = roster[1]; opening.lifecycleState = MemberLifecycleState(operationId: "op", phase: "starting")
        store.state?.members = [roster[0], opening, roster[2]]
        XCTAssertEqual(store.secretaryHeadline, "비서 준비 중")
        // 비서 칸만(팀 소식·팀장 칸은 아니다).
        XCTAssertTrue(store.isSecretaryThread(nil))
        XCTAssertTrue(store.isSecretaryThread("s"))
        XCTAssertFalse(store.isSecretaryThread("pm"))
        XCTAssertFalse(store.isSecretaryThread("w"))
    }

    // MARK: A7 첫 만남

    /// 비서 칸의 입력칸 안내는 받는 이(비서)를 말한다. 팀장을 고른 칸·모드 꺼진 프로젝트는 예전 그대로(검토 app-ui-8).
    func testComposerPlaceholderNamesTheAssistantInItsThread() {
        func text(secretary: Bool, recipient: String? = nil, namesLead: Bool = false, missing: Bool = false, hq: Bool = false) -> String {
            ComposerBar.placeholder(missingTarget: missing, hq: hq, secretaryThread: secretary, recipientName: recipient, namesLead: namesLead,
                                    leadName: secretary ? "비서" : "총괄", projectName: "고객 문의 자동화").text
        }
        XCTAssertEqual(text(secretary: true), "아잉이에게 말하기")
        XCTAssertEqual(text(secretary: true, namesLead: true), "아잉이에게 말하기")
        XCTAssertEqual(ComposerBar.placeholder(missingTarget: false, hq: false, secretaryThread: true, recipientName: nil, namesLead: false,
                                               leadName: "비서", projectName: "고객 문의 자동화").project, isMac ? "고객 문의 자동화" : nil, "iPhone 은 바로 위 제목 줄이 프로젝트 이름이다(0.3.4)")
        XCTAssertEqual(text(secretary: false), "지시나 질문", "모드 꺼짐: 0.3.0 그대로")
        XCTAssertEqual(text(secretary: false, namesLead: true), "총괄에게 지시나 질문")
        XCTAssertEqual(text(secretary: false, recipient: "화면"), "화면에게 직접 지시", "팀장을 고른 칸은 그대로")
        XCTAssertEqual(text(secretary: true, missing: true), "명부에 없는 대상에게는 보낼 수 없습니다")
        // 판정은 모드가 켜졌고 받는 이가 비서 칸일 때만.
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        store.state = ProjectState(project: Project(id: "p"), members: roster)
        XCTAssertFalse(store.isSecretaryThread(nil), "모드 꺼짐")
        store.state = ProjectState(project: Project(id: "p", secretary: mode), members: roster)
        XCTAssertTrue(store.isSecretaryThread(nil))
        XCTAssertTrue(store.isSecretaryThread("s"))
        XCTAssertFalse(store.isSecretaryThread("w"), "팀장 칸")
        XCTAssertFalse(store.isSecretaryThread("pm"), "팀 소식 칸")
    }

    /// 답 줄의 움직이는 점: 애니메이션 상태가 아니라 시각에서 셈한다(처음 보일 때 부모 위치 이동이 되풀이 애니메이션에 담겨 iPhone 에서
    /// 점 하나가 말풍선 밖으로 빠졌다, 검토 app-ui-3). 0~1 사이, 0.9초마다 되풀이, 점마다 0.15초 늦다.
    func testTypingDotsAreComputedFromTheClock() {
        for index in 0..<3 {
            for step in 0..<40 {
                let value = ChatTypingDots.lift(at: 1000 + Double(step) * 0.05, index: index)
                XCTAssertGreaterThanOrEqual(value, 0); XCTAssertLessThanOrEqual(value, 1)
            }
        }
        XCTAssertEqual(ChatTypingDots.lift(at: 900, index: 0), 0, accuracy: 0.001, "주기의 시작은 쉼")
        XCTAssertEqual(ChatTypingDots.lift(at: 900.45, index: 0), 1, accuracy: 0.001, "반 주기에 가장 높다")
        XCTAssertEqual(ChatTypingDots.lift(at: 900.45 + 0.15, index: 1), 1, accuracy: 0.001, "다음 점은 0.15초 늦게")
        XCTAssertEqual(ChatTypingDots.lift(at: 900.2, index: 0), ChatTypingDots.lift(at: 901.1, index: 0), accuracy: 0.001, "0.9초마다 되풀이")
        XCTAssertEqual(ChatTypingDots.lift(at: .nan, index: 0), 0)
    }

    /// 움직임을 레이어에 맡긴 뒤에도 모양은 그대로다: 앞에서 SwiftUI 로 그리던 식(-2pt, 0.3~1, 발끝을 붙인 1.03×0.96, 크기의 5% 들림)과 같다.
    func testLayerMotionKeepsTheOldShape() {
        for index in 0..<3 {
            let lifts = LayerMotion.dotLifts(index)
            XCTAssertEqual(lifts.first!, lifts.last!, accuracy: 0.001, "이음매가 없다")
            XCTAssertGreaterThan(lifts.max()!, 0.97); XCTAssertLessThan(lifts.min()!, 0.03)
        }
        XCTAssertEqual(LayerMotion.dotRise(1), 2); XCTAssertEqual(LayerMotion.dotLight(0), 0.3, accuracy: 0.001); XCTAssertEqual(LayerMotion.dotLight(1), 1, accuracy: 0.001)
        XCTAssertEqual(LayerMotion.breathLifts.first!, 0, accuracy: 0.001); XCTAssertEqual(LayerMotion.breathLifts[LayerMotion.steps / 2], 1, accuracy: 0.001)
        XCTAssertEqual(LayerMotion.faceScale(0).width, 1.03, accuracy: 0.0001); XCTAssertEqual(LayerMotion.faceScale(0).height, 0.96, accuracy: 0.0001)
        XCTAssertEqual(LayerMotion.faceScale(1).width, 1, accuracy: 0.0001); XCTAssertEqual(LayerMotion.faceRise(1, size: 40), 2, accuracy: 0.0001)
    }

    #if os(macOS)
    /// 창에 들어가면 움직임이 걸리고, 색만 바뀌면 끊기지 않으며, 창에서 빠지면 걷힌다.
    func testLayerMotionRunsOnlyInAWindow() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 60, height: 40), styleMask: .borderless, backing: .buffered, defer: true)
        window.isReleasedWhenClosed = false
        let view = LayerMotionView(frame: NSRect(x: 0, y: 0, width: 26, height: 6))
        view.show(.dots(CGColor(gray: 1, alpha: 1)))
        XCTAssertEqual(view.parts.count, 3)
        XCTAssertTrue(view.parts.allSatisfy { $0.animation(forKey: LayerMotionView.key) == nil })
        window.contentView?.addSubview(view)
        XCTAssertTrue(view.parts.allSatisfy { $0.animation(forKey: LayerMotionView.key)?.repeatCount == .infinity })
        let before = view.parts
        view.show(.dots(CGColor(gray: 0.5, alpha: 1)))
        XCTAssertTrue(zip(before, view.parts).allSatisfy { $0 === $1 })
        view.removeFromSuperview()
        XCTAssertTrue(view.parts.allSatisfy { $0.animation(forKey: LayerMotionView.key) == nil })
    }
    #endif

    func testWelcomeOffersThreeSuggestionsThatSendAsMyWords() {
        XCTAssertEqual(ChatBubbleMetrics.welcomeSuggestions(), ["지금 상황 알려 줘", "진행 중인 일", "결재할 것 있어?"])
    }

    // MARK: A10 기억 칩

    func testMemoryChipReadsTheRuleAndOldServersHaveNone() throws {
        let decoded = try JSONDecoder().decode(Message.self, from: Data(#"""
        {"id":"s1","memberId":"s","who":"비서","kind":"답변","body":"알겠어요","memory":{"ruleId":"r_1","text":"커밋 메시지는\n한국어로"},"choices":["네","아니요"],"replyTo":"m1"}
        """#.utf8))
        let memory = try XCTUnwrap(decoded.memory)
        XCTAssertEqual(ChatSecretaryRow.memoryTitle(memory), "기록함: 커밋 메시지는 한국어로")
        XCTAssertEqual(decoded.choices, ["네", "아니요"])
        XCTAssertEqual(decoded.replyTo, "m1")
        // 옛 서버: 칸이 없다. 모양이 어긋나도 글은 그대로 읽힌다.
        let old = try JSONDecoder().decode(Message.self, from: Data(#"{"id":"s2","memberId":"s","kind":"알림","title":"확인했어요"}"#.utf8))
        XCTAssertNil(old.memory); XCTAssertNil(old.choices); XCTAssertNil(old.replyTo)
        let odd = try JSONDecoder().decode(Message.self, from: Data(#"{"id":"s3","body":"말","memory":{"ruleId":5},"choices":"네"}"#.utf8))
        XCTAssertNil(odd.memory); XCTAssertNil(odd.choices); XCTAssertEqual(odd.body, "말")
    }

    // MARK: A13 PM 이름

    func testPMIsCalledPMOnlyInTheModeAndOnlyWhereThePMSpeaks() throws {
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        var asked = Decision(id: "d", projectId: "p", memberId: "pm", who: "학습 웹 총괄", title: "배포 시점")
        asked.status = "open"
        let byWorker = Decision(id: "d2", projectId: "p", memberId: "w", who: "화면", title: "색")
        let teamPost = message("t", at: 0, member: "pm", who: "학습 웹 총괄", kind: "완료", body: "끝", channel: "team")
        let oldPost = message("o", at: 0, member: "pm", who: "학습 웹 총괄", kind: "완료", body: "끝")
        store.state = ProjectState(project: Project(id: "p"), members: roster, decisions: [asked, byWorker])
        // 모드 꺼짐: 저장된 이름 그대로.
        XCTAssertEqual(store.displayName(roster[0]), "학습 웹 총괄")
        XCTAssertEqual(store.senderName(teamPost), "학습 웹 총괄")
        XCTAssertEqual(store.askerName(asked), "학습 웹 총괄")
        XCTAssertEqual(store.replyName(roster[0]), "학습 웹 총괄")
        store.state?.project.secretary = mode
        XCTAssertEqual(store.displayName(roster[0]), "PM")
        XCTAssertEqual(store.displayName(roster[2]), "화면")
        XCTAssertEqual(store.displayName(roster[1]), "아잉이"); XCTAssertEqual(store.rankTitle(roster[1]), "비서", "역할 이름은 그대로")
        XCTAssertEqual(store.senderName(message("sb", at: 0, member: roster[1].id, who: "비서", kind: "답변", body: "네")), "아잉이")
        XCTAssertEqual(store.senderName(teamPost), "PM", "팀 소식 칸의 PM 글")
        XCTAssertEqual(store.senderName(oldPost), "학습 웹 총괄", "모드 켜기 전 총괄 글(채널 없음)은 그 이름 그대로")
        XCTAssertEqual(store.askerName(asked), "PM")
        XCTAssertEqual(store.askerName(byWorker), "화면")
        var signIn = byWorker
        signIn.siteLogin = DecisionSiteLogin(origin: "https://go.example.kr", host: "go.example.kr", domain: "example.kr")
        XCTAssertEqual(store.askerName(signIn), "사이트 로그인", "누가 요청했는지 보이지 않는다")
        XCTAssertEqual(store.answerReceiver(signIn), "담당자"); XCTAssertEqual(store.answerReceiver(byWorker), "화면")
        XCTAssertEqual(store.replyName(roster[0]), "PM")
        XCTAssertEqual(ChatReplyBoard.label(MessageReply(state: "working", memberId: "pm", since: iso(0)), name: store.replyName(roster[0]), now: base),
                       "PM이 답을 쓰는 중…")
        // 저장된 이름은 바꾸지 않는다.
        XCTAssertEqual(store.members.first { $0.id == "pm" }?.name, "학습 웹 총괄")
    }

    func testParticleAfterPMOnlyForExactlyPM() {
        XCTAssertEqual(subjectParticle("PM"), "이")
        XCTAssertEqual(objectParticle("PM"), "을")
        // 'PM'으로 끝나는 다른 이름(모드 꺼진 프로젝트의 팀장 등)은 예전 규칙 그대로(critic D2).
        XCTAssertEqual(subjectParticle("결제 PM"), "가")
        XCTAssertEqual(subjectParticle("API"), "가")
        XCTAssertEqual(subjectParticle("결제 총괄"), "이")
    }

    // MARK: 샘플 서버의 비서 모드 견본

    func testSampleSecretaryProjectCarriesEveryKindOfSecretaryWords() async throws {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let server = try XCTUnwrap(store.sampleServer)
        server.deliveryDelay = .milliseconds(30); server.replyDelay = .seconds(600)
        server.seedSecretaryProject()
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil) }, timeout: .seconds(15))
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ !(store.state?.project.id == SampleSecretaryWorkspace.projectID && store.canWrite) }, timeout: .seconds(15))
        XCTAssertEqual(store.projectSecretary?.memberId, SampleSecretaryWorkspace.secretaryID)
        // 이 서버는 기능 조회 뒤에 견본을 넣었으므로 표지를 직접 켠다(실제 서버는 처음부터 싣는다).
        store.serverSecretaryChat = true
        XCTAssertEqual(store.secretaryHeadline, isMac ? "요청 1건 진행 중 · 막힘 1 · 결재 1" : "요청 1건 진행 중 · 막힘 1", "iPhone 은 옆의 '결재 1' 단추가 말한다(0.3.4)")
        // A13: 팀 소식의 PM 글·결재는 'PM'.
        let pm = try XCTUnwrap(store.members.first { $0.id == SampleSecretaryWorkspace.pmID })
        XCTAssertEqual(pm.name, "문의 자동화 총괄")
        XCTAssertEqual(store.displayName(pm), "PM")
        XCTAssertEqual(store.askerName(try XCTUnwrap(store.decisions.first { $0.id == SampleSecretaryWorkspace.openDecisionID })), "PM")
        XCTAssertEqual(store.senderName(try XCTUnwrap(store.messages.first { $0.id == "sa-t1" })), "PM")
        // A1·A5·A10: 비서 글은 말풍선, 마지막 비서 글에 빠른 답, 결정을 남긴 턴의 글에 기억 칩.
        let owner = store.messages.filter { MessageScope.owner.includes($0) }
        let ids = store.secretaryMemberIDs
        let bubbles = owner.filter { AppStore.isSecretaryMessage($0, secretaryIDs: ids, members: store.members) }
        XCTAssertEqual(Set(bubbles.map(\.kind)), ["답변", "완료", "막힘", "알림"])
        XCTAssertEqual(owner.first { $0.id == "sa-d2" }?.memory?.ruleId, SampleSecretaryWorkspace.ruleID)
        XCTAssertEqual(owner.first { $0.id == "sa-e1" }?.decisionId, SampleSecretaryWorkspace.openDecisionID)
        XCTAssertEqual(owner.first { $0.id == "sa-b1" }?.reply?.replyId, "sa-b2")
        XCTAssertNotNil(owner.first { $0.id == "sa-b1" }?.reply?.readAt)
        let offer = SecretaryQuickReplies.choices(owner) { AppStore.isSecretaryMessage($0, secretaryIDs: ids, members: store.members) }
        XCTAssertEqual(offer?.messageID, SampleSecretaryWorkspace.choicesMessageID)
        XCTAssertEqual(offer?.choices.count, 3)
        XCTAssertEqual(store.decisions.first { $0.id == SampleSecretaryWorkspace.answeredDecisionID }?.answeredBySecretary, true)

        // 요청판(요청판 담당이 쓰는 견본): 열린 둘(하나는 막힘)·끝난 하나, 요청 카드를 잇는 칸.
        let requests = try sampleJSON(server, "/api/projects/\(SampleSecretaryWorkspace.projectID)/requests", as: OwnerRequestList.self)
        XCTAssertEqual(requests.open.map(\.stage), [.inProgress, .blocked])
        XCTAssertEqual(requests.closed.map(\.stage), [.done])
        XCTAssertEqual(requests.closed.first?.replyMessageId, "sa-b2")
        XCTAssertEqual(requests.closed.first?.resultMessageId, "sa-b3")
        XCTAssertNotNil(requests.open.first?.amendedAt)
        // 쪽 읽기: 대표 대화(채널 없음)와 팀 소식(channel team)이 나뉜다.
        let ownerPage = try sampleJSON(server, "/api/projects/\(SampleSecretaryWorkspace.projectID)/messages/page?scope=owner", as: MessagePage.self)
        XCTAssertEqual(ownerPage.scope, .owner)
        XCTAssertTrue(ownerPage.items.allSatisfy { $0.channel == nil })
        let teamPage = try sampleJSON(server, "/api/projects/\(SampleSecretaryWorkspace.projectID)/messages/page?scope=team", as: MessagePage.self)
        XCTAssertEqual(teamPage.items.map(\.id), ["sa-t1", "sa-t2", "sa-t3"])

        // A5: 빠른 답을 누르면 대표 글로 보내지고, 비서가 읽는 동안 하는 일이 실리고, 단추는 사라진다.
        XCTAssertNil(SecretaryQuickSend.blockReason(store: store, target: nil))
        let sent = await SecretaryQuickSend.send("결제 화면", store: store, target: nil)
        XCTAssertTrue(sent)
        await pollUntil("비서가 읽는 중") { store.messages.first { $0.mine && $0.body == "결제 화면" }?.reply?.state == "working" }
        let reading = try XCTUnwrap(store.messages.first { $0.mine && $0.body == "결제 화면" })
        XCTAssertEqual(reading.reply?.memberId, SampleSecretaryWorkspace.secretaryID)
        XCTAssertNotNil(reading.reply?.readAt)
        XCTAssertTrue(["thinking", "checking"].contains(reading.reply?.doing ?? ""))
        XCTAssertNil(reading.channel, "비서에게 보낸 글은 대표 대화")
        let after = store.messages.filter { MessageScope.owner.includes($0) }
        XCTAssertNil(SecretaryQuickReplies.choices(after) { AppStore.isSecretaryMessage($0, secretaryIDs: ids, members: store.members) })
        server.acknowledgeNow(messageID: reading.id)
        await pollUntil("비서가 답함") { store.messages.first { $0.mine && $0.body == "결제 화면" }?.reply?.state == "replied" }
        let answered = try XCTUnwrap(store.messages.first { $0.mine && $0.body == "결제 화면" })
        let answer = try XCTUnwrap(store.messages.first { $0.id == answered.reply?.replyId })
        XCTAssertEqual(answer.kind, "답변")
        XCTAssertEqual(answer.replyTo, answered.id)
        XCTAssertEqual(SecretaryReply.receipt(answered, name: "비서")?.label, "답함")
    }

    /// 입력칸에 쓰던 글이 있으면 빠른 답·첫 만남 단추는 보내지 않는다(그 길은 초안을 보낼 글로 바꾸므로 쓰던 글을 덮는다).
    func testQuickSendNeverOverwritesADraft() async throws {
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let server = try XCTUnwrap(store.sampleServer)
        server.seedSecretaryProject()
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil) }, timeout: .seconds(15))
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ !(store.state?.project.id == SampleSecretaryWorkspace.projectID && store.canWrite) }, timeout: .seconds(15))
        let key = DraftStore.key(project: store.selectedProjectID, target: nil)
        store.drafts.setText("쓰던 글", for: key)
        XCTAssertNotNil(SecretaryQuickSend.blockReason(store: store, target: nil))
        let sent = await SecretaryQuickSend.send("결제 화면", store: store, target: nil)
        XCTAssertFalse(sent)
        XCTAssertEqual(store.drafts.text(for: key), "쓰던 글")
        XCTAssertFalse(store.messages.contains { $0.mine && $0.body == "결제 화면" })
    }

    func testSampleWorkingEndingCarriesDoingAndSlow() throws {
        let server = SampleServer(language: .ko)
        defer { server.shutdown() }
        server.seedSecretaryProject(ending: .working(doing: nil, seconds: 52, slow: true))
        let page = try sampleJSON(server, "/api/projects/\(SampleSecretaryWorkspace.projectID)/messages/page?scope=owner", as: MessagePage.self)
        let last = try XCTUnwrap(page.items.last)
        XCTAssertTrue(last.mine)
        XCTAssertEqual(last.reply?.state, "working")
        XCTAssertEqual(last.reply?.slow, true)
        let line = ChatReplyBoard.statuses(page.items, names: ["m-sec": "비서"], now: Date(), secretary: true)
        XCTAssertEqual(line.first?.canStop, true)
        XCTAssertTrue(line.first?.label.hasPrefix("오래 걸리고 있어요 · ") == true)
        // 영어 견본도 같은 모양이다.
        let english = SampleServer(language: .en)
        defer { english.shutdown() }
        english.seedSecretaryProject(ending: .working(doing: "checking", seconds: 12, slow: false))
        let englishPage = try sampleJSON(english, "/api/projects/\(SampleSecretaryWorkspace.projectID)/messages/page?scope=owner", as: MessagePage.self)
        XCTAssertEqual(englishPage.items.last?.reply?.doing, "checking")
        XCTAssertFalse(englishPage.items.contains { SourceLiterals.hasHangul($0.body + $0.title) })
    }

    // MARK: 실제 대화 화면(ChatView)

    /// 대화 화면을 실제 창에 띄운다. 글 행 위치(ChatMessageFramesKey)와 layoutProbe 자리를 함께 모은다.
    private func openChat(_ store: AppStore, router: Router, size: CGSize) -> (screen: ChatScreen, probes: ChatFrames) {
        let frames = ChatFrames(), probes = ChatFrames()
        let view = ChatView()
            .environment(store).environment(router).environment(store.drafts)
            .environment(\.layoutProbes, true)
            .preferredColorScheme(.dark)
            .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value } }
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }
        return (ChatScreen(window: HostWindow(view, size: size), frames: frames), probes)
    }

    /// 샘플 비서 프로젝트의 비서 칸: 맨 아래 빠른 답 말풍선이 보이고, 입력칸 위 알약 셋(Mac 28 높이), 머리 상태 줄.
    /// 입력칸에 쓰기 시작하면 알약이 사라진다. 옛 서버(표지 없음)면 머리 줄이 없다.
    func testSecretaryThreadDrawsBubblesQuickRepliesAndHeadline() async throws {
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let store = AppStore(demo: true)
        defer { store.prepareForReplacement() }
        let server = try XCTUnwrap(store.sampleServer)
        server.seedSecretaryProject()
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil) }, timeout: .seconds(15))
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ !(store.state?.project.id == SampleSecretaryWorkspace.projectID && store.canWrite) }, timeout: .seconds(15))
        store.serverSecretaryChat = true
        let router = Router(destination: .chat)
        store.registerRouter(router)
        let (screen, probes) = openChat(store, router: router, size: size)
        defer { screen.window.close() }
        await screen.assertStaysDrawn(lastRowID: ChatScrollProbe.rowID(SampleSecretaryWorkspace.choicesMessageID), "비서 칸")
        let pills = await pollUntil("빠른 답 알약 셋") {
            screen.window.layout()
            return (0..<3).allSatisfy { probes.value["secretary.pill.\($0)"] != nil }
        }
        XCTAssertTrue(pills)
        for index in 0..<3 {
            let pill = try XCTUnwrap(probes.value["secretary.pill.\(index)"])
            XCTAssertEqual(pill.height, isMac ? 32 : 44, accuracy: 0.5, "알약 높이(iPhone 은 시스템 단추 44)")
        }
        XCTAssertNotNil(probes.value["secretary.bubble.surface"], "받은 말풍선")
        // 0.4.0: Mac 의 머리 줄은 세 칸 화면의 머리(DeskHead)로 옮겼다. 그리는 곳이 달라져 여기서는 그 줄의 재료만 본다.
        XCTAssertNotNil(store.secretaryHeadline, "머리 상태 줄")
        // 입력칸에 쓰기 시작하면 알약이 사라진다(누르면 쓰던 글을 덮게 되므로).
        store.drafts.setText("결제 완료 메일 문구도", for: DraftStore.key(project: store.selectedProjectID, target: nil))
        let gone = await pollUntil("알약이 사라짐") {
            screen.window.layout()
            return probes.value["secretary.pill.0"] == nil
        }
        XCTAssertTrue(gone)
        // 옛 서버(표지 없음): 머리 줄이 없다.
        store.serverSecretaryChat = false
        XCTAssertNil(store.secretaryHeadline)
    }

    /// 비서 칸이 비었으면 첫 만남(설명 한 줄 + 제안 셋), 모드가 꺼진 빈 대화는 예전 빈 화면 그대로.
    func testEmptySecretaryThreadShowsTheWelcomeOnlyInTheMode() async throws {
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.pagingSupport = .unsupported
        store.selectedProjectID = "p"
        store.state = ProjectState(project: Project(id: "p", name: "학습 웹", runnerEnabled: true, secretary: mode), members: roster)
        let router = Router(destination: .chat)
        store.registerRouter(router)
        let (screen, probes) = openChat(store, router: router, size: size)
        defer { screen.window.close() }
        let welcome = await pollUntil("첫 만남") {
            screen.window.layout()
            return probes.value["secretary.welcome"] != nil
        }
        XCTAssertTrue(welcome)
        store.state?.project.secretary = nil
        let plain = await pollUntil("모드 꺼짐은 예전 빈 화면") {
            screen.window.layout()
            return probes.value["secretary.welcome"] == nil
        }
        XCTAssertTrue(plain)
    }

    private func sampleJSON<T: Decodable>(_ server: SampleServer, _ path: String, as type: T.Type) throws -> T {
        var request = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + path)))
        request.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
        let reply = server.reply(to: request, body: nil)
        XCTAssertEqual(reply.status, 200, path)
        return try JSONDecoder().decode(T.self, from: reply.body)
    }
}

#if os(macOS)
/// 실제 창에 띄워 layoutProbe 자리를 모은다(PreReleaseCheckTests 의 방식).
@MainActor
enum SecretaryProbe {
    final class Box { var value: [String: CGRect] = [:] }
    static func frames<V: View>(_ view: V, size: CGSize, waitFor ids: [String]) async throws -> [String: CGRect] {
        let box = Box()
        let hosting = NSHostingView(rootView: view.environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { box.value = value } })
        let window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = hosting
        window.orderFront(nil)
        defer { window.orderOut(nil); window.contentView = nil }
        let seen = await pollUntil("자리 \(ids)", timeout: .seconds(8)) {
            hosting.layoutSubtreeIfNeeded()
            return ids.allSatisfy { box.value[$0].map { $0.width > 0 } ?? false }
        }
        guard seen else { throw TestDeadlineError.expired }
        hosting.layoutSubtreeIfNeeded()
        try await Task.sleep(for: .milliseconds(50))
        hosting.layoutSubtreeIfNeeded()
        return box.value
    }
}
#endif
