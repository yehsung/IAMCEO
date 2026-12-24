import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.3.1 비서 화면(명세 §5 A3·A4·A8·A9·A11·A12): 대화 안 요청 카드, 대화 안 결재 카드와 다르게 답하기, 요청판(Mac 칸·시트),
/// 결정 기록 화면, Mac 받아쓰기 단추, Mac 로컬 알림. 모두 비서 모드 프로젝트·새 서버에서만 보이고, 모드 꺼짐·옛 서버는 0.3.0 그대로다.
@MainActor
final class SecretaryScreensTests: XCTestCase {
    private let base = Date(timeIntervalSince1970: 1_800_000_000)
    private func iso(_ seconds: Double) -> String { SampleWorkspace.format(base.addingTimeInterval(seconds)) }

    private func request(_ id: String, stage: OwnerRequestStage, created: Double = 0, closed: Double? = nil, reply: String? = nil,
                         source: String = "m1", links: [OwnerRequestLink] = [], closeNote: String? = nil, result: String? = nil) -> OwnerRequest {
        var value = OwnerRequest(id: id, projectId: "p", sourceMessageIds: [source], summary: "요약 \(id)", stage: stage, stageAt: iso(created),
                                 createdAt: iso(created), updatedAt: iso(created), closedAt: closed.map(iso), closeNote: closeNote, links: links)
        value.replyMessageId = reply
        value.resultMessageId = result
        return value
    }
    private func link(_ member: String, name: String?, delivered: Bool = true, kind: String? = nil, report: String? = nil) -> OwnerRequestLink {
        OwnerRequestLink(deliveryId: "dl_\(member)", memberId: member, memberName: name, createdAt: iso(10), delivered: delivered,
                         reportedKind: kind, reportedAt: kind == nil ? nil : iso(60), reportMessageId: report)
    }

    // MARK: A3 대화 안 요청 카드

    func testRequestCardWordsFollowTheStageAndTheServerClock() {
        let now = base.addingTimeInterval(12 * 60 + 5)
        // 단계 꼬리표와 색(요청판과 같은 낱말).
        XCTAssertEqual(OwnerRequestStage.allStages.map(RequestBoardText.stage),
                       ["넘김", "PM 확인", "배정", "진행 중", "마무리 중", "끝남", "막힘", "취소됨", "진행 중"])
        XCTAssertEqual(RequestBoardText.tone(.blocked), .danger)
        XCTAssertEqual(RequestBoardText.tone(.done), .success)
        XCTAssertEqual(RequestBoardText.tone(.inProgress), .live)
        // 둘째 줄: 누가 무엇을 하는 중 · 걸린 시간(서버 createdAt 으로).
        let working = request("rq1", stage: .inProgress, links: [link("w", name: "답장 문구")])
        XCTAssertEqual(RequestCardText.statusLine(working, now: now), "답장 문구가 일하는 중 · 12분째", "담당 이름 뒤에 이/가(검토 app-ui-15)")
        let pair = request("rq1b", stage: .inProgress, links: [link("a", name: "결제"), link("b", name: "화면")])
        XCTAssertEqual(RequestCardText.statusLine(pair, now: now), "결제 외 1이 일하는 중 · 12분째", "숫자로 끝나면 읽은 소리의 받침(일)")
        XCTAssertEqual(RequestCardText.subject("PM"), "이")
        XCTAssertEqual(RequestCardText.subject("메일 연결"), "이")
        XCTAssertEqual(RequestCardText.subject("A 외 2"), "가")
        XCTAssertEqual(RequestCardText.statusLine(request("rq2", stage: .received), now: now), "PM에게 넘김 · 12분째")
        XCTAssertEqual(RequestCardText.statusLine(request("rq3", stage: .accepted), now: base.addingTimeInterval(20)), "PM이 살피는 중 · 방금")
        XCTAssertEqual(RequestCardText.statusLine(request("rq4", stage: .assigned, links: [link("w", name: "결제", delivered: false)]), now: now),
                       "결제에게 맡김 · 12분째")
        // 담당이 둘이면 'A 외 1', 닫힌 팀장은 '닫힌 팀장', 링크가 없으면 'PM'(저장 이름이 아니다, critic A10).
        XCTAssertEqual(RequestBoardText.assignee(request("rq5", stage: .inProgress, links: [link("a", name: "결제"), link("b", name: "화면"), link("a", name: "결제")])), "결제 외 1")
        XCTAssertEqual(RequestBoardText.assignee(request("rq6", stage: .inProgress, links: [link("a", name: nil)])), "닫힌 팀장")
        XCTAssertEqual(RequestBoardText.assignee(request("rq7", stage: .received)), "PM")
        // 끝난 요청은 끝난 때까지 걸린 시간, 끝 한 줄과 결과 글.
        let done = request("rq8", stage: .done, closed: 80 * 60, closeNote: "README 에 한 줄 넣음", result: "m-result")
        XCTAssertEqual(RequestCardText.statusLine(done, now: now.addingTimeInterval(9999)), "끝났어요 · 1시간 20분 걸림")
        XCTAssertEqual(RequestBoardText.closeLine(done), "끝: README 에 한 줄 넣음")
        XCTAssertEqual(done.resultMessageID, "m-result")
        // 막힘: 까닭(대표가 할 일)과, 0.3.0 서버(resultMessageId 없음)면 막힘을 보고한 팀장 글이 결과다.
        let blocked = request("rq9", stage: .blocked, links: [link("m", name: "메일", kind: "막힘", report: "m-report")], closeNote: "앱 비밀번호를 넣어 주세요")
        XCTAssertEqual(RequestBoardText.closeLine(blocked), "막힌 까닭: 앱 비밀번호를 넣어 주세요")
        // VoiceOver 는 카드·줄의 안쪽 글을 지우고 한 줄만 읽으므로, 막힌 까닭(대표가 할 일)·끝 한 줄·조건 바뀜도 그 한 줄에 든다(검토 app-ui-4).
        XCTAssertEqual(RequestBoardText.accessibility(blocked, now: now), "요청: 요약 rq9. 막힘. 메일 · 12분째. 막힌 까닭: 앱 비밀번호를 넣어 주세요")
        XCTAssertTrue(RequestBoardText.accessibility(done, now: now).hasSuffix(". 끝: README 에 한 줄 넣음"))
        XCTAssertEqual(blocked.resultMessageID, "m-report")
        XCTAssertEqual(RequestCardText.statusLine(blocked, now: now), "막혔어요 · 12분째")
        // 다시 맡겨져 진행 중이 되면 옛 막힘 글은 숨긴다. 열린 요청에는 결과가 없다.
        var resumed = blocked; resumed.stage = .inProgress
        XCTAssertNil(RequestBoardText.closeLine(resumed))
        XCTAssertNil(resumed.resultMessageID)
        // 조건을 덧붙였으면 '조건 바뀜 hh:mm'.
        var amended = working; amended.amendedAt = iso(300)
        XCTAssertEqual(RequestBoardText.amended(amended), "조건 바뀜 \(clockTime(iso(300)))")
        XCTAssertTrue(RequestBoardText.accessibility(amended, now: now).hasSuffix(". 조건 바뀜 \(clockTime(iso(300)))"))
        XCTAssertEqual(RequestBoardText.accessibility(working, now: now), "요청: 요약 rq1. 진행 중. 답장 문구 · 12분째", "없는 줄은 뺀다")
        XCTAssertNil(RequestBoardText.amended(working))
        // 다섯 칸 걸음.
        XCTAssertEqual(request("a", stage: .received).stepIndex, 0)
        XCTAssertEqual(request("a", stage: .accepted).stepIndex, 1)
        XCTAssertEqual(request("a", stage: .assigned).stepIndex, 2)
        XCTAssertEqual(request("a", stage: .reported).stepIndex, 3)
        XCTAssertEqual(request("a", stage: .done).stepIndex, 4)
        XCTAssertEqual(request("a", stage: .blocked).stepIndex, 1, "링크 없는 막힘은 PM 확인 칸")
        XCTAssertEqual(blocked.stepIndex, 3, "팀장에게 간 뒤 막힘은 진행 칸")
    }

    func testRequestCardSitsUnderTheHandOffReplyOrElseUnderMyMessage() {
        let withReply = request("rq1", stage: .inProgress, created: 10, reply: "s1", source: "o1")
        let noReply = request("rq2", stage: .received, created: 20, reply: nil, source: "o2")
        let offPage = request("rq3", stage: .received, created: 30, reply: "s-old", source: "o-old")
        let anchors = RequestCardPlacement.anchors([noReply, withReply, offPage], shown: ["o1", "s1", "o2"])
        XCTAssertEqual(anchors["s1"]?.map(\.id), ["rq1"], "비서가 '맡겼어요'라고 답한 글 아래")
        XCTAssertNil(anchors["o1"], "답 글이 보이면 대표 글에는 붙이지 않는다(요청 하나에 카드 하나)")
        XCTAssertEqual(anchors["o2"]?.map(\.id), ["rq2"], "답 글이 없으면 요청을 만든 대표 글 아래")
        XCTAssertFalse(anchors.values.flatMap { $0 }.contains { $0.id == "rq3" }, "두 글이 다 화면에 없으면 붙이지 않는다")
        // 단계가 바뀌어도 자리는 같다(그 자리에서 고친다).
        var moved = withReply; moved.stage = .done; moved.closedAt = iso(500)
        XCTAssertEqual(RequestCardPlacement.anchors([noReply, moved], shown: ["o1", "s1", "o2"])["s1"]?.first?.stage, .done)
    }

    /// 샘플 비서 칸: 맡김 말풍선 아래 요청 카드가 있고, 단계가 바뀌면 새 글 없이 같은 카드가 고쳐진다(결과 보기가 생긴다).
    /// 옛 서버(capabilities.secretaryChat 없음)면 카드가 없다.
    func testRequestCardIsEditedInPlaceWhenTheStageMoves() async throws {
        let (store, server, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        let (window, probes) = openChat(store, router: router)
        defer { window.close() }
        router.chatMessageID = "sa-a2"
        let card = await pollUntil("맡김 말풍선 아래 요청 카드", timeout: .seconds(15)) {
            window.layout(); return probes.value["request.card.rq_sample2"] != nil
        }
        XCTAssertTrue(card)
        XCTAssertNil(probes.value["request.card.result.rq_sample2"], "진행 중에는 결과 보기가 없다")
        let messages = store.messages.count
        server.moveOwnerRequest("rq_sample2", to: "done", closeNote: "환불 답장 초안 3개를 다듬었어요", resultMessageID: "sa-a2")
        let moved = await pollUntil("같은 카드가 끝으로 고쳐짐", timeout: .seconds(15)) {
            window.layout()
            guard store.requestBoard.request("rq_sample2")?.stage == .done else { return false }
            // 0.3.4: iPhone 은 끝난 카드를 한 줄(누를 자리 44)로 접는다. Mac 은 '결과 보기'가 붙는다.
            if isMac { return probes.value["request.card.result.rq_sample2"] != nil }
            return probes.value["request.card.rq_sample2"].map { $0.height >= 43.5 && $0.height < 60 } == true
        }
        XCTAssertTrue(moved)
        XCTAssertNotNil(probes.value["request.card.rq_sample2"], "카드는 그 자리에 하나")
        XCTAssertEqual(store.messages.count, messages, "단계가 바뀌어도 새 글을 쓰지 않는다")
        // 옛 서버: 카드가 없다.
        store.serverSecretaryChat = false
        let gone = await pollUntil("옛 서버면 카드 없음") { window.layout(); return probes.value["request.card.rq_sample2"] == nil }
        XCTAssertTrue(gone)
    }

    // MARK: A4 대화 안 결재 카드

    func testInlineDecisionCardNeedsTheNewServerAndAnOrdinaryCard() {
        let open = Decision(id: "d", projectId: "p", title: "배포 시점", status: "open")
        XCTAssertTrue(ChatSecretaryRow.showsInlineDecision(open, newServer: true, archive: false))
        XCTAssertFalse(ChatSecretaryRow.showsInlineDecision(open, newServer: false, archive: false), "옛 서버는 예전 칩")
        XCTAssertFalse(ChatSecretaryRow.showsInlineDecision(open, newServer: true, archive: true), "보관함은 예전 칩")
        XCTAssertFalse(ChatSecretaryRow.showsInlineDecision(nil, newServer: true, archive: false), "화면에 없는 결재는 예전 칩")
        var limit = open; limit.kind = "usage_limit"
        XCTAssertFalse(ChatSecretaryRow.showsInlineDecision(limit, newServer: true, archive: false), "사용 한도 카드는 답하는 길이 달라 칩")
        var tool = open; tool.kind = "tool_permission"
        XCTAssertFalse(ChatSecretaryRow.showsInlineDecision(tool, newServer: true, archive: false))
        // 되돌리기 어려운 결재는 경고 한 줄. 분명한 표현이나 동작 낱말(하다 꼴·선택지 끝 낱말·영어 첫 낱말)만 본다.
        func risky(_ title: String, detail: String = "", options: [String] = []) -> Bool {
            DecisionRisk.irreversible(Decision(id: "x", title: title, detail: detail,
                                               options: options.enumerated().map { DecisionOption(k: "\($0.offset)", label: $0.element) }))
        }
        XCTAssertTrue(risky("Deploy to production?"))
        XCTAssertTrue(risky("지금 배포할까요?"))
        XCTAssertTrue(risky("옛 로그를 어떻게 할까요?", options: ["전부 삭제", "남겨 두기"]), "선택지 끝 낱말")
        XCTAssertTrue(risky("main 에 푸시해도 될까요?"))
        XCTAssertTrue(risky("결제 수단 정리", options: ["오래된 카드 지우기", "그대로"]))
        XCTAssertTrue(risky("Next step", options: ["Publish the post", "Wait"]))
        XCTAssertTrue(risky("이전 기록", detail: "This cannot be undone."))
        XCTAssertTrue(risky("언제 켤까요?", detail: "고객에게 바로 나가 되돌리기 어렵습니다."))
        XCTAssertFalse(risky("답장 말투를 어떻게 할까요?", options: ["짧게"]))
        XCTAssertFalse(risky("Delivery wording"), "delivery 의 live 같은 조각은 아니다")
        // 낱말 조각·명사 묶음은 걸리지 않는다(검토 app-ui-1: 평범한 결재마다 경고가 붙으면 진짜 위험한 결재의 경고도 지나친다).
        XCTAssertFalse(risky("차트 라이브러리를 무엇으로 할까요?", options: ["Recharts", "Chart.js"]))
        XCTAssertFalse(risky("결제 화면 버튼 색", options: ["보라", "파랑"]))
        XCTAssertFalse(risky("어느 화면부터 고칠까요?", options: ["결제 화면", "설정 화면"]))
        XCTAssertFalse(risky("푸시 알림 문구"))
        XCTAssertFalse(risky("비공개로 둘까요?", options: ["비공개", "팀만"]))
        XCTAssertFalse(risky("결제 수단", options: ["카드 결제", "계좌 이체"]), "고르는 말이 되는 '결제'는 끝 낱말이어도 아니다")
        XCTAssertFalse(risky("알림 채널", options: ["이메일", "앱 푸시"]))
        XCTAssertFalse(risky("release notes 문구"))
        XCTAssertFalse(risky("Push notification copy", options: ["Short", "Long"]))
        XCTAssertFalse(risky("배포 시점 안내 글", detail: "다음 주 공지에 쓸 문장입니다."), "명사로 쓴 '배포'는 아니다")
        // 근거: 배경에서 찾으면 그 문장(카드가 배경을 그리지 않으므로 경고 옆에 보인다), 제목·선택지면 없음.
        XCTAssertEqual(DecisionRisk.assess(Decision(id: "x", title: "언제 켤까요?", detail: "자동 답장은 고객에게 바로 나갑니다. 한번 나가면 되돌릴 수 없어요!\n천천히 정하세요."))?.evidence,
                       "한번 나가면 되돌릴 수 없어요!")
        XCTAssertEqual(DecisionRisk.assess(Decision(id: "x", title: "지금 배포할까요?", detail: "새 화면을 올립니다.")), DecisionRisk.Finding(evidence: nil))
        XCTAssertEqual(DecisionRisk.assess(Decision(id: "x", title: "되돌릴 수 없는 정리", detail: "되돌리기 어렵습니다.")), DecisionRisk.Finding(evidence: nil),
                       "제목에 이미 보이면 근거를 또 싣지 않는다")
        XCTAssertEqual(InlineDecisionText.irreversible, "되돌리기 어려운 결정일 수 있어요.", "모든 카드가 두 단계라, 위험한 결재만 확인한다고 읽히는 말은 없다(app-ui-5)")
        // 답한 카드의 한 줄.
        var answered = Decision(id: "d", options: [DecisionOption(k: "a", label: "파랑으로")], status: "answered")
        answered.choice = "a"
        XCTAssertEqual(answered.answerLabel.map(InlineDecisionText.answered), "답함: 파랑으로")
        var memoOnly = Decision(id: "d", status: "answered"); memoOnly.note = "  다음 주에\n다시  "
        XCTAssertEqual(memoOnly.answerLabel, "다음 주에 다시")
    }

    /// 같은 결재를 가리키는 비서 글이 여럿이면(결재 소식 뒤 '결재할 것 있어?'에 비서가 같은 결재를 다시 이음) 선택지 카드는 가장 최근
    /// 글에만 그린다. 앞 글은 '결재함에서 답하기' 칩이다(카드마다 고른 것·확인이 따로 놀지 않게, 검토 app-ui-6·app-state-6).
    func testOneOpenDecisionGetsOneCardOnTheLatestSecretaryWords() {
        func words(_ id: String, decision: String?) -> Message {
            var value = Message(id: id, projectId: "p", at: iso(0), memberId: "s", who: "비서", kind: "알림", body: "결재 소식")
            value.decisionId = decision
            return value
        }
        let messages = [words("n1", decision: "d1"), words("n2", decision: nil), words("n3", decision: "d2"), words("n4", decision: "d1"),
                        words("pm", decision: "d2")]
        let owners = ChatSecretaryRow.decisionCardOwners(messages, bubbles: ["n1", "n2", "n3", "n4"])
        XCTAssertEqual(owners, ["d1": "n4", "d2": "n3"], "가장 최근 비서 말풍선만. 말풍선이 아닌 글(팀장 글 등)은 세지 않는다")
        XCTAssertTrue(ChatSecretaryRow.decisionCardOwners([], bubbles: []).isEmpty)
    }

    /// 샘플 비서 칸의 알림 말풍선 아래 결재 카드: 선택지 단추 셋·경고 한 줄. 답하면 카드가 '답함' 한 줄로 접힌다.
    func testInlineDecisionCardShowsChoicesAndFoldsAfterTheAnswer() async throws {
        let (store, _, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        let (window, probes) = openChat(store, router: router)
        defer { window.close() }
        let id = SampleSecretaryWorkspace.openDecisionID
        router.chatMessageID = "sa-e1"
        // Mac 은 선택지 셋을 모두, iPhone(0.3.4)은 추천 답과 '다른 답' 둘을 보인다.
        #if os(macOS)
        let buttons = ["option.a", "option.b", "option.c"]
        #else
        let buttons = ["option.a", "other"]
        #endif
        let shown = await pollUntil("결재 카드와 단추", timeout: .seconds(15)) {
            window.layout()
            return probes.value["decision.inline.\(id)"] != nil && buttons.allSatisfy { probes.value["decision.inline.\($0)"] != nil }
        }
        XCTAssertTrue(shown)
        #if os(macOS)
        XCTAssertNotNil(probes.value["decision.inline.warning"], "되돌리기 어려운 결재는 경고 한 줄")
        XCTAssertNotNil(probes.value["decision.inline.warning.evidence"], "근거는 배경 문장: 카드에 보인다")
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(probes.value["decision.inline.option.a"]).height, 32)
        #else
        // 되돌리기 어려운 까닭은 묻는 말 아래 한 줄이다. 단추는 보이는 높이 40(누르는 자리는 44).
        XCTAssertNotNil(probes.value["decision.inline.detail"])
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(probes.value["decision.inline.option.a"]).height, 40)
        #endif
        // 카드의 확인 단추와 같은 길(store.answerDecision)로 답한다.
        let decision = try XCTUnwrap(store.decision(id: id))
        let answered = await store.answerDecision(decision, choice: "a", note: nil)
        XCTAssertTrue(answered)
        let folded = await pollUntil("답한 뒤 접힘", timeout: .seconds(10)) {
            window.layout()
            return store.decision(id: id)?.status != "open" && probes.value["decision.inline.option.a"] == nil && probes.value["decision.inline.\(id)"] != nil
        }
        XCTAssertTrue(folded)
        // 옛 서버(표지 없음)면 카드 대신 예전 칩.
        store.serverSecretaryChat = false
        let chip = await pollUntil("옛 서버는 칩") { window.layout(); return probes.value["decision.inline.\(id)"] == nil }
        XCTAssertTrue(chip)
    }

    /// 결재에 붙은 그림과 자료: 대화 카드는 있다는 한 줄, 답 시트는 결재함처럼 그림과 자료 칩을 보인다.
    func testDecisionEvidenceShowsOnTheChatCardAndInTheAnswerSheet() async throws {
        let picture = Attachment(id: "i1", name: "시안.png", mime: "image/png", isImage: true)
        var card = Decision(id: "evidence", projectId: "p", title: "어느 시안으로 할까요", detail: "두 안을 견주어 보았습니다.",
                            options: [DecisionOption(k: "a", label: "첫 안"), DecisionOption(k: "b", label: "둘째 안")], fileId: "f1",
                            images: [picture, Attachment(id: "i2", name: "표.pdf", mime: "application/pdf")])
        XCTAssertEqual(DecisionEvidenceLine.text(card), "그림 1 · 첨부 1개 · 자료 1")
        let (store, _, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        func probed(_ view: some View) -> (HostWindow, ChatFrames) {
            let probes = ChatFrames()
            let window = HostWindow(view.environment(store).environment(router).environment(store.drafts).environment(\.layoutProbes, true)
                .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }, size: CGSize(width: 640, height: 874))
            return (window, probes)
        }
        #if os(macOS)
        // 자리는 Mac 시트에서 잰다(iPhone 시트는 NavigationStack 안이다). 본문은 두 기기가 같다.
        for mode in [DecisionSheetMode.answer, .reanswer] {
            let (sheet, probes) = probed(DecisionAnswerSheet(selection: DecisionSheetSelection(decision: card, mode: mode)))
            let shown = await pollUntil("답 시트의 근거") { sheet.layout(); return probes.value["decision.sheet.images"] != nil && probes.value["decision.sheet.file"] != nil }
            XCTAssertTrue(shown); sheet.close()
        }
        #endif
        let (chat, probes) = probed(ScrollView { InlineDecisionCard(decision: card, wide: true).padding() })
        let line = await pollUntil("대화 카드의 한 줄") { chat.layout(); return probes.value["decision.inline.evidence"] != nil }
        XCTAssertTrue(line); chat.close()
        // 붙은 것이 없으면 줄도 없다.
        card.images = []; card.fileId = nil
        XCTAssertNil(DecisionEvidenceLine.text(card))
    }

    // MARK: A4·R4 다르게 답하기

    func testAnswerDifferentlyNeedsTheCapabilityAndTheServersWindow() throws {
        let now = base
        var card = Decision(id: "d", projectId: "p", options: [DecisionOption(k: "a", label: "A"), DecisionOption(k: "b", label: "B")], status: "delivered")
        card.choice = "a"; card.answeredBy = "secretary"; card.reanswerableUntil = iso(3600)
        XCTAssertTrue(card.canReanswer(now: now))
        var late = card; late.reanswerableUntil = iso(-1)
        XCTAssertFalse(late.canReanswer(now: now), "기간이 지났다(서버 값)")
        var noWindow = card; noWindow.reanswerableUntil = nil
        XCTAssertFalse(noWindow.canReanswer(now: now), "옛 서버는 기간을 싣지 않는다")
        var owner = card; owner.answeredBy = nil
        XCTAssertFalse(owner.canReanswer(now: now), "대표가 답한 카드(또는 이미 바꾼 카드)는 아니다")
        var open = card; open.status = "open"
        XCTAssertFalse(open.canReanswer(now: now))
        var closed = card; closed.status = "closed"
        XCTAssertFalse(closed.canReanswer(now: now))
        var tool = card; tool.kind = "tool_permission"
        XCTAssertFalse(tool.canReanswer(now: now))
        // 앱 쪽 갈래: 새 서버(capabilities.decisionReanswer) + 쓸 수 있음 + 보관함 아님.
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        XCTAssertFalse(store.canReanswer(card, now: now), "표지 없음(옛 서버)·연결 전")
        // 결과 문장: 전달 전이면 새 답만, 받았으면 서버가 물은 이에게 시키는 일(ANSWER_CHANGE_TAIL)만큼만 약속한다(검토 app-ui-14).
        XCTAssertEqual(InlineDecisionText.reanswerConsequence(card, who: "PM"),
                       "PM에게 바뀐 답을 전하고, 앞 답으로 한 일은 새 답에 맞게 바로잡게 합니다(이미 나간 배포·발송은 보고합니다)")
        XCTAssertFalse(InlineDecisionText.reanswerConsequence(card, who: "PM").contains("되돌리게"))
        // 답 시트 머리 부제는 제목이 아니라 물은 이(제목은 본문에 한 번만, 검토 app-ui-7).
        XCTAssertEqual(InlineDecisionText.askedBy("PM"), "PM이 물은 결재")
        XCTAssertEqual(InlineDecisionText.askedBy("메일 연결"), "메일 연결이 물은 결재")
        var queued = card; queued.status = "answered"
        XCTAssertEqual(InlineDecisionText.reanswerConsequence(queued, who: "PM"), "아직 PM에게 들어가기 전이라 새 답만 전합니다")
        // 몸: 없는 칸은 보내지 않는다(서버 strict).
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(DecisionReanswerRequest(expectedVersion: "v1", choice: "b"))) as? [String: Any]
        XCTAssertEqual(body?.keys.sorted(), ["choice", "expectedVersion"])
    }

    /// 샘플: 지난 결재의 답을 더는 따르지 않다가 다시 따른다. 답과 기록은 그대로고, 찾기를 모르는 서버에는 단추가 없다.
    func testStopFollowingAnAnswerOnTheSample() async throws {
        let (store, server, _) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        server.seedSecretaryProject(records: true)
        let id = SampleSecretaryWorkspace.answeredDecisionID
        let card = try XCTUnwrap(store.decision(id: id))
        store.serverFeatures = ServerFeatures()
        XCTAssertFalse(store.canRetire(card))
        store.serverFeatures = ServerFeatures(recall: true)
        XCTAssertTrue(store.canRetire(card)); XCTAssertNil(DecisionRetireText.state(card))
        let stopped = await store.retireDecision(card, retired: true)
        XCTAssertNotNil(stopped?.retiredAt); XCTAssertEqual(stopped?.choice, card.choice); XCTAssertEqual(stopped?.status, card.status)
        let request = try XCTUnwrap(server.requests.last { $0.url?.path == "/api/decisions/\(id)/retire" })
        XCTAssertEqual(request.httpMethod, "POST")
        try await waitWhile({ store.decision(id: id)?.retiredAt == nil })
        let now = try XCTUnwrap(store.decision(id: id))
        let again = await store.retireDecision(now, retired: false)
        XCTAssertNotNil(again); XCTAssertNil(again?.retiredAt)
    }

    /// 샘플: 비서가 대표 말로 답한 결재를 다르게 답하면 카드가 대표 답이 되고 앞 답이 남는다. 같은 카드를 또 바꾸면 거절된다.
    func testAnswerDifferentlyChangesTheCardOnceOnTheSample() async throws {
        let (store, server, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        let id = SampleSecretaryWorkspace.answeredDecisionID
        let card = try XCTUnwrap(store.decision(id: id))
        XCTAssertTrue(store.canReanswer(card), "비서가 답한 카드, 서버가 준 기간 안, 새 서버")
        // 시트가 열린다(대화 카드·결재함이 같은 시트).
        router.decisionSheet = DecisionSheetSelection(decision: card, mode: .reanswer)
        XCTAssertEqual(router.decisionSheet?.id, "\(id):reanswer")
        let changed = await store.reanswerDecision(card, choice: "b", note: nil)
        XCTAssertTrue(changed)
        // 몸의 expectedVersion 이 카드 판과 맞아야 샘플 서버(실제 서버와 같은 검사)가 받는다.
        let request = try XCTUnwrap(server.requests.last { $0.url?.path == "/api/decisions/\(id)/reanswer" })
        XCTAssertEqual(request.httpMethod, "POST")
        try await waitWhile({ store.decision(id: id)?.choice != "b" })
        let after = try XCTUnwrap(store.decision(id: id))
        XCTAssertFalse(after.answeredBySecretary)
        XCTAssertEqual(after.previousAnswer?.choice, "a")
        XCTAssertFalse(store.canReanswer(after), "한 번만")
        // 또 바꾸려 하면 서버가 거절한다(앱은 단추를 숨기지만, 낡은 화면에서 눌러도 바뀌지 않는다).
        let again = await store.reanswerDecision(card, choice: "a", note: nil)
        XCTAssertFalse(again)
        // 프로젝트를 바꾸거나 다른 시트를 열면 닫힌다.
        router.closeSheets()
        XCTAssertNil(router.decisionSheet)
    }

    // MARK: A8 요청판

    func testRequestBoardStartsFoldedAndOpensAColumnOnlyWhenItFits() {
        let mac = Router(destination: .chat, usesPhoneNavigation: false)
        XCTAssertFalse(mac.requestBoardOpen, "기본 접힘")
        XCTAssertFalse(mac.requestBoardSheet)
        // 들어갈 폭이면 칸, 아니면 시트.
        mac.requestColumnFits = true
        mac.openRequestBoard(focus: "rq1")
        XCTAssertTrue(mac.requestBoardOpen); XCTAssertFalse(mac.requestBoardSheet)
        XCTAssertEqual(mac.requestBoardFocusID, "rq1")
        mac.toggleRequestBoard()
        XCTAssertFalse(mac.requestBoardOpen, "머리 단추로 접는다")
        mac.requestColumnFits = false
        mac.openRequestBoard()
        XCTAssertFalse(mac.requestBoardOpen); XCTAssertTrue(mac.requestBoardSheet, "좁으면 시트")
        mac.requestBoardSheet = false
        mac.toggleRequestBoard()
        XCTAssertTrue(mac.requestBoardSheet)
        // 다른 탭에서 열면(메뉴) 시트. 프로젝트를 바꾸면 시트·펼칠 요청을 지운다.
        mac.requestBoardSheet = false; mac.requestColumnFits = true; mac.destination = .home
        mac.openRequestBoard(focus: "rq2")
        XCTAssertTrue(mac.requestBoardSheet)
        mac.resetForProjectChange()
        XCTAssertFalse(mac.requestBoardSheet); XCTAssertNil(mac.requestBoardFocusID)
        // iPhone 은 늘 시트.
        let phone = Router(destination: .chat, usesPhoneNavigation: true)
        phone.requestColumnFits = true
        phone.openRequestBoard()
        XCTAssertTrue(phone.requestBoardSheet); XCTAssertFalse(phone.requestBoardOpen)
        phone.closeSheets()
        XCTAssertFalse(phone.requestBoardSheet)
        // 칸이 보이는 조건(입력칸 비킴과 같은 판정 한곳): 1132 이상, 대화 탭, 모드 켜짐, 보관함 아님, 펼침.
        XCTAssertTrue(RequestBoardLayout.columnShown(onChat: true, modeOn: true, archive: false, open: true, detailWidth: 1132))
        XCTAssertFalse(RequestBoardLayout.columnShown(onChat: true, modeOn: true, archive: false, open: true, detailWidth: 1131))
        XCTAssertFalse(RequestBoardLayout.columnShown(onChat: true, modeOn: true, archive: false, open: false, detailWidth: 1600))
        XCTAssertFalse(RequestBoardLayout.columnShown(onChat: true, modeOn: false, archive: false, open: true, detailWidth: 1600))
        XCTAssertFalse(RequestBoardLayout.columnShown(onChat: true, modeOn: true, archive: true, open: true, detailWidth: 1600))
        XCTAssertFalse(RequestBoardLayout.columnShown(onChat: false, modeOn: true, archive: false, open: true, detailWidth: 1600))
    }

    func testBoardSectionsJumpsAndTexts() {
        let list = OwnerRequestList(
            open: [request("old", stage: .inProgress, created: 10), request("blockedNew", stage: .blocked, created: 50),
                   request("new", stage: .received, created: 40), request("blockedOld", stage: .blocked, created: 5)],
            closed: [request("c1", stage: .done, created: 1, closed: 90), request("c2", stage: .dropped, created: 2, closed: 80)])
        let parts = RequestBoardSections.split(list)
        XCTAssertEqual(parts.blocked.map(\.id), ["blockedOld", "blockedNew"], "막힘은 오래된 것부터")
        XCTAssertEqual(parts.open.map(\.id), ["new", "old"], "진행 중은 새것부터")
        XCTAssertEqual(parts.closed.map(\.id), ["c1", "c2"], "끝난 요청은 서버 차례")
        // 갈 수 있는 글만 단추가 된다.
        var full = request("j", stage: .done, closed: 60, result: "res"); full.recordMessageId = "rec"
        XCTAssertEqual(full.jumpTargets, [.ownerMessage("m1"), .teamRecord("rec"), .result("res")])
        XCTAssertEqual(request("j2", stage: .inProgress).jumpTargets, [.ownerMessage("m1")])
        XCTAssertEqual(RequestBoardText.linkState(link("w", name: "a", delivered: false)), "지시 보냄")
        XCTAssertEqual(RequestBoardText.linkState(link("w", name: "a")), "받아서 일하는 중")
        XCTAssertEqual(RequestBoardText.buttonHelp(OwnerRequestSummary(open: 3, blocked: 1)), "비서가 PM에게 넘긴 요청 3건 · 막힘 1")
        XCTAssertEqual(RequestBoardText.buttonHelp(nil), "비서가 PM에게 넘긴 요청", "옛 서버는 수 없이")
        XCTAssertEqual(RequestBoardText.elapsed(request("e", stage: .done, created: 0, closed: 3 * 86400), now: base), "3일 걸림")
        // 팀 소식의 요청 기록 글(서버 글 코드 + 값 id)은 '요청판에서 보기' 칩으로 그 요청을 연다. 다른 글은 아니다.
        var record = Message(id: "r", projectId: "p", at: iso(0), memberId: "pm", kind: "진행", title: "요청: 환불 모으기")
        record.textCode = "chat.request_record"; record.textParams = ["id": .text("rq_1"), "summary": .text("환불 모으기")]
        XCTAssertEqual(ChatReportRow.requestRecordID(record), "rq_1")
        record.textCode = "chat.request_cancel_record"
        XCTAssertEqual(ChatReportRow.requestRecordID(record), "rq_1")
        record.textCode = "chat.pm_assigned"
        XCTAssertNil(ChatReportRow.requestRecordID(record))
    }

    /// 요청판 목록은 열쇠가 바뀔 때만 읽고(대화 카드·칸·시트가 같은 열쇠로 불러도 한 번), 실패해도 마지막 목록을 두며,
    /// 옛 서버(경로 없음)는 '지원 안 함', 없는 프로젝트는 오류다.
    func testBoardPanelReadsOncePerKeyAndKeepsTheLastList() async throws {
        final class Box: @unchecked Sendable {
            let lock = NSLock(); var status = 200; var body = #"{"open":[{"id":"rq1","stage":"in_progress","summary":"하나"}],"closed":[]}"#
            var cancels = false
            func reply() -> (Int, String) { lock.withLock { (status, body) } }
            func set(_ status: Int, _ body: String) { lock.withLock { self.status = status; self.body = body } }
            func cancel(_ value: Bool) { lock.withLock { cancels = value } }
            var cancelling: Bool { lock.withLock { cancels } }
        }
        let box = Box()
        let network = try IsolatedTestNetwork { request in
            XCTAssertTrue(["/api/projects/p/requests", "/api/projects/q/requests"].contains(request.url?.path ?? ""))
            if box.cancelling { throw URLError(.cancelled) }
            let (status, body) = box.reply()
            return IsolatedTestHTTPReply(status: status, data: Data(body.utf8))
        }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient()
        let panel = RequestBoardPanel()
        await panel.sync(api, projectID: "p", key: "k1")
        await panel.sync(api, projectID: "p", key: "k1")
        XCTAssertEqual(network.requests.count, 1, "같은 열쇠는 한 번만 읽는다")
        XCTAssertEqual(panel.list?.open.map(\.id), ["rq1"])
        box.set(500, #"{"error":"서버 오류","code":"internal_error"}"#)
        await panel.sync(api, projectID: "p", key: "k2")
        XCTAssertEqual(panel.list?.open.map(\.id), ["rq1"], "다시 읽기에 실패해도 마지막 목록은 그대로")
        XCTAssertNotNil(panel.error)
        // 실패한 열쇠는 다음 계기에 다시 읽는다.
        box.set(200, #"{"open":[],"closed":[{"id":"rq1","stage":"done","summary":"하나"}]}"#)
        await panel.sync(api, projectID: "p", key: "k2")
        XCTAssertEqual(panel.list?.closed.map(\.id), ["rq1"])
        XCTAssertNil(panel.error)
        // 옛 서버.
        box.set(404, #"{"error":"없는 경로입니다","code":"route_not_found"}"#)
        await panel.sync(api, projectID: "p", key: "k3")
        XCTAssertTrue(panel.unsupported)
        XCTAssertFalse(RequestBoardPanel.isUnsupported(APIError(status: 404, message: "프로젝트를 찾을 수 없습니다", code: "project_not_found")))
        // 읽기가 취소되면(다시 읽기 열쇠가 읽는 도중 바뀜) URLSession 은 URLError(.cancelled) 를 던진다. 오류 안내를 띄우지 않고
        // 마지막 목록을 두며, 같은 열쇠로 다음에 다시 읽는다(검토 app-state-4).
        box.set(200, #"{"open":[{"id":"rq2","stage":"received","summary":"둘"}],"closed":[]}"#)
        await panel.sync(api, projectID: "p", key: "k4", force: true)
        XCTAssertEqual(panel.list?.open.map(\.id), ["rq2"])
        box.cancel(true)
        await panel.sync(api, projectID: "p", key: "k5")
        XCTAssertNil(panel.error, "취소는 '서버에 연결하지 못했습니다'가 아니다")
        XCTAssertFalse(panel.unsupported)
        XCTAssertEqual(panel.list?.open.map(\.id), ["rq2"])
        box.cancel(false)
        let before = network.requests.count
        await panel.sync(api, projectID: "p", key: "k5")
        XCTAssertEqual(network.requests.count, before + 1, "취소된 열쇠는 다음 계기에 다시 읽는다")
        XCTAssertTrue(RequestBoardPanel.isCancellation(URLError(.cancelled)))
        XCTAssertTrue(RequestBoardPanel.isCancellation(CancellationError()))
        XCTAssertFalse(RequestBoardPanel.isCancellation(URLError(.timedOut)))
        // 프로젝트를 바꾼 직후: 앞 프로젝트 목록은 새 프로젝트의 것이 아니다(목록·칸은 그리지 않고 0.25초 기다리지 않는다, app-state-5).
        XCTAssertTrue(panel.showsList(for: api, projectID: "p"))
        XCTAssertFalse(panel.showsList(for: api, projectID: "q"))
        XCTAssertFalse(panel.showsList(for: network.makeAPIClient(), projectID: "p"), "다른 서버 연결")
        // 다른 프로젝트(또는 서버)로 붙으면 비운다.
        box.set(200, #"{"open":[],"closed":[]}"#)
        await panel.sync(api, projectID: "q", key: "k3")
        XCTAssertFalse(panel.unsupported)
        XCTAssertEqual(panel.list, OwnerRequestList())
    }

    /// Mac: 요청판 칸(300pt)을 열고 닫아 대화 폭이 바뀌어도 맨 아래 글이 보인다(critic A12). 칸이 없으면 칸 자리도 없다.
    func testOpeningAndClosingTheColumnKeepsTheBottomDrawn() async throws {
        #if os(macOS)
        let (store, _, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        let toggle = ColumnToggle()
        let frames = ChatFrames(), probes = ChatFrames()
        let view = ColumnHost(toggle: toggle)
            .environment(store).environment(router).environment(store.drafts)
            .environment(\.layoutProbes, true)
            .preferredColorScheme(.dark)
            .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value } }
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }
        let window = HostWindow(view, size: CGSize(width: 1440, height: 900))
        defer { window.close() }
        let screen = ChatScreen(window: window, frames: frames)
        let last = ChatScrollProbe.rowID(SampleSecretaryWorkspace.choicesMessageID)
        await screen.assertStaysDrawn(lastRowID: last, "칸 닫힘")
        XCTAssertNil(probes.value["request.column"])
        XCTAssertNotNil(probes.value["request.headerButton"], "머리 줄의 '요청판' 단추")
        toggle.shown = true
        let column = await pollUntil("요청판 칸") { window.layout(); return probes.value["request.column"] != nil }
        XCTAssertTrue(column)
        XCTAssertEqual(try XCTUnwrap(probes.value["request.column"]).width, RequestBoardLayout.columnWidth, accuracy: 0.5)
        await screen.assertStaysDrawn(lastRowID: last, "칸 연 뒤")
        let rows = await pollUntil("요청판 줄") { window.layout(); return probes.value["request.row.rq_sample3"] != nil }
        XCTAssertTrue(rows)
        toggle.shown = false
        await screen.assertStaysDrawn(lastRowID: last, "칸 닫은 뒤")
        #else
        throw XCTSkip("Mac 칸")
        #endif
    }

    /// 맨 아래에 붙어 있는데 마지막 비서 말풍선 아래에 요청 카드가 늦게 붙거나 커지면(목록을 읽은 뒤·단계가 바뀐 뒤) 카드까지 보이게
    /// 다시 맞춘다. 카드는 80pt '붙어 있음' 여유 안에서 커지는 일이 많아 예전에는 따라가지 않았다(검토 app-state-3). Mac 은 스크롤 뷰의
    /// 맨 아래 고정(defaultScrollAnchor)이 크기 바뀜도 맡지만, iPhone 은 그 고정을 처음 위치·정렬에만 쓰므로 ChatThread.swift 의 observe 가 맡는다.
    func testCardAddedUnderTheLastBubbleKeepsTheThreadPinned() async throws {
        let (store, server, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let frames = ChatFrames(), probes = ChatFrames()
        let view = ChatView()
            .environment(store).environment(router).environment(store.drafts)
            .environment(\.layoutProbes, true)
            .preferredColorScheme(.dark)
            .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value } }
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }
        let window = HostWindow(view, size: size)
        defer { window.close() }
        let screen = ChatScreen(window: window, frames: frames)
        let lastID = SampleSecretaryWorkspace.choicesMessageID
        let last = ChatScrollProbe.rowID(lastID)
        await screen.assertStaysDrawn(lastRowID: last, "처음")
        // 그 카드의 말풍선은 화면 위쪽이라 그려지지 않을 수 있다(LazyVStack). 목록을 읽은 것만 본다.
        let cards = await pollUntil("요청 목록을 읽음", timeout: .seconds(10)) { window.layout(); return store.requestBoard.request("rq_sample2") != nil }
        XCTAssertTrue(cards)
        func bottomGap() -> CGFloat? {
            window.layout()
            guard let viewport = window.chatViewport(), let bottom = frames.value["history-bottom"]?.maxY else { return nil }
            return bottom - viewport
        }
        // 붙어 있을 때의 차이(Mac 0, iPhone 은 입력칸이 덮는 아래 여백만큼 음수)를 기준으로 잰다.
        var baseline: CGFloat?
        let settled = await pollUntil("맨 아래에 붙어 멈춤") {
            let gap = bottomGap()
            defer { baseline = gap }
            return gap != nil && baseline != nil && abs(gap! - baseline!) < 0.5 && gap! <= 2
        }
        XCTAssertTrue(settled)
        let pinnedGap = try XCTUnwrap(baseline)
        let before = try XCTUnwrap(frames.value[last]?.height)
        // 요청의 답 글을 마지막 말풍선으로 옮긴다: 목록을 다시 읽은 뒤 그 말풍선 아래에 카드가 붙어 행이 커진다(새 글은 없다).
        server.moveOwnerRequest("rq_sample2", to: "in_progress", replyMessageID: lastID)
        let grown = await pollUntil("마지막 행이 커짐", timeout: .seconds(10)) { window.layout(); return (frames.value[last]?.height ?? 0) > before + 20 }
        XCTAssertTrue(grown)
        let pinned = await pollUntil("카드까지 보이게 다시 맞춤", timeout: .seconds(3)) { (bottomGap() ?? 99) <= pinnedGap + 2 }
        XCTAssertTrue(pinned, "맨 아래 표시가 붙어 있던 자리로 돌아온다(차이 \(bottomGap() ?? -1), 기준 \(pinnedGap))")
        // 같은 카드가 끝으로 고쳐지면 Mac 은 끝 한 줄과 '결과 보기'만큼(80pt 여유보다 작게) 커지고, iPhone 은 한 줄로 접혀 작아진다(0.3.4). 그래도 다시 붙는다.
        let card = try XCTUnwrap(frames.value[last]?.height)
        server.moveOwnerRequest("rq_sample2", to: "done", closeNote: "환불 답장 초안 3개를 다듬었어요", resultMessageID: "sa-a2")
        let again = await pollUntil("카드가 끝으로 고쳐짐", timeout: .seconds(10)) { window.layout(); return abs((frames.value[last]?.height ?? card) - card) > 10 }
        XCTAssertTrue(again)
        if isMac { XCTAssertLessThan(abs((frames.value[last]?.height ?? card) - card), 80, "이 시험의 전제: '붙어 있음' 여유 안에서 커짐") }
        XCTAssertEqual((frames.value[last]?.height ?? card) > card, isMac, "Mac 은 커지고 iPhone 은 접힌다")
        let repinned = await pollUntil("다시 맞춤", timeout: .seconds(3)) { (bottomGap() ?? 99) <= pinnedGap + 2 }
        XCTAssertTrue(repinned, "여유 안에서 커져도 카드 아래까지 보인다(차이 \(bottomGap() ?? -1), 기준 \(pinnedGap))")
    }

    // MARK: A9 결정 기록

    func testRecordScreenFollowsTheResponseModeAndMenusFollowTheServer() throws {
        let plain = try JSONDecoder().decode(OwnerRuleList.self, from: Data(#"{"rules":[{"id":"r1","text":"헤드리스로만","kind":"decision"}],"limit":30}"#.utf8))
        XCTAssertFalse(plain.isDecisionRecord, "0.3.0 서버·모드 꺼짐: 상시 규칙 화면 그대로")
        let record = try JSONDecoder().decode(OwnerRuleList.self, from: Data(#"{"rules":[],"limit":30,"mode":"decisions","pastCount":2}"#.utf8))
        XCTAssertTrue(record.isDecisionRecord)
        // 메뉴 이름: 새 서버이고 그 프로젝트가 비서 모드일 때만 '결정 기록…'.
        let store = AppStore(session: try IsolatedTestNetwork().session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.selectedProjectID = "p"
        store.state = ProjectState(project: Project(id: "p", secretary: ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")))
        XCTAssertFalse(store.decisionRecordMode("p"), "옛 서버(표지 없음)는 '상시 규칙…'")
        store.serverDecisionRecord = true
        XCTAssertTrue(store.decisionRecordMode("p"))
        store.state?.project.secretary = nil
        XCTAssertFalse(store.decisionRecordMode("p"), "모드 꺼짐")
        XCTAssertEqual(ProjectRulesText.rulesMenu, "상시 규칙…")
        XCTAssertEqual(ProjectRulesText.recordMenu, "결정 기록…")
        // 원문 보기: 대화 글·결재만, 고른 프로젝트·보관함 아님, 대표가 앱에서 쓴 기록은 없음.
        let message = OwnerRule(id: "r", text: "t", sourceId: "msg_1", sourceKind: "message")
        XCTAssertEqual(DecisionRecordContent.sourceTarget(message, selected: true, archive: false), .message("msg_1"))
        XCTAssertEqual(DecisionRecordContent.sourceTarget(OwnerRule(id: "r", text: "t", sourceId: "d_1", sourceKind: "decision"), selected: true, archive: false), .decision("d_1"))
        XCTAssertNil(DecisionRecordContent.sourceTarget(OwnerRule(id: "r", text: "t", sourceId: "t_1", sourceKind: "todo"), selected: true, archive: false))
        XCTAssertNil(DecisionRecordContent.sourceTarget(message, selected: false, archive: false))
        XCTAssertNil(DecisionRecordContent.sourceTarget(message, selected: true, archive: true))
        var written = message; written.ownerWritten = true
        XCTAssertNil(DecisionRecordContent.sourceTarget(written, selected: true, archive: false))
        XCTAssertEqual(DecisionRecordText.source(written), "대표님이 앱에서 직접 씀")
        XCTAssertEqual(DecisionRecordText.kind(OwnerRule(id: "r", text: "t")), "규칙", "종류가 없으면 규칙")
    }

    /// 결정을 지우거나 일을 되돌리는 것으로 읽히지 않아야 한다.
    func testStoppingADecisionIsNotDeletingIt() {
        let ended = OwnerRule(id: "r", text: "글꼴은 하나만", removedAt: "2026-12-20T00:00:00.000Z", endedAs: "removed", removedByOwner: true)
        XCTAssertEqual(DecisionRecordText.remove, "더는 따르지 않기"); XCTAssertEqual(DecisionRecordText.ended(ended), "따르지 않음")
        XCTAssertTrue(DecisionRecordText.endedMeta(ended).hasPrefix("대표님이 그만 따르기로 함"))
        // '비서가 정함'이면 비서가 그 결정을 내린 것으로 읽힌다.
        XCTAssertTrue(DecisionRecordText.endedMeta(OwnerRule(id: "r", text: "가", removedAt: "2026-12-20T00:00:00.000Z", removedBy: "비서", endedAs: "removed")).hasPrefix("비서가 그만 따르게 함"))
        for text in [DecisionRecordText.confirmMessage(ended), DecisionRetireText.confirmDetail] {
            XCTAssertTrue(text.contains("기록은 남고, 이미 끝난 일과 코드는 그대로예요")); XCTAssertFalse(text.contains("되돌"))
        }
    }

    func testRecordDraftChainAndSaveOutcomes() async throws {
        // 편집 글: 줄바꿈은 공백, 빈 까닭·대신할 기록이 없으면 칸을 보내지 않는다.
        var draft = DecisionRecordDraft(text: "  커밋은\n한국어로  ", kind: "rule", reason: " ")
        XCTAssertTrue(draft.canSave)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(draft.request)) as? [String: Any]
        XCTAssertEqual(body?.keys.sorted(), ["kind", "text"])
        XCTAssertEqual(body?["text"] as? String, "커밋은 한국어로")
        let old = OwnerRule(id: "r_old", text: "커밋은 한국어로", kind: "rule")
        draft = .editing(old)
        XCTAssertTrue(draft.unchanged); XCTAssertFalse(draft.canSave, "바뀐 것이 없는 고치기")
        draft.text = "커밋 메시지는 한국어로"
        XCTAssertTrue(draft.canSave)
        XCTAssertEqual(draft.request.supersedes, "r_old")
        draft.text = String(repeating: "가", count: 301)
        XCTAssertFalse(draft.canSave, "300자 넘음")
        // 앞 판 사슬: 끊기면 cut, 같은 id 를 두 번 만나면 멈춘다.
        let past = [OwnerRule(id: "r2", text: "둘째", supersedes: "r1"), OwnerRule(id: "r1", text: "첫째", supersedes: "r0")]
        let chain = DecisionRecordChain.earlier(OwnerRule(id: "r3", text: "셋째", supersedes: "r2"), past: past)
        XCTAssertEqual(chain.rules.map(\.id), ["r2", "r1"]); XCTAssertTrue(chain.cut, "r0 은 창 밖")
        let loop = DecisionRecordChain.earlier(OwnerRule(id: "a", text: "a", supersedes: "b"), past: [OwnerRule(id: "b", text: "b", supersedes: "a")])
        XCTAssertEqual(loop.rules.map(\.id), ["b"]); XCTAssertFalse(loop.cut)
        // 서버 답마다 화면이 할 일.
        final class Box: @unchecked Sendable {
            let lock = NSLock(); var status = 201; var body = #"{"added":{"id":"r_new","text":"x"},"notified":1,"asleep":0}"#
            func reply() -> (Int, String) { lock.withLock { (status, body) } }
            func set(_ status: Int, _ code: String) { lock.withLock { self.status = status; self.body = #"{"error":"x","code":"\#(code)"}"# } }
        }
        let box = Box()
        let network = try IsolatedTestNetwork { request in
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.path, "/api/projects/p/rules")
            let (status, body) = box.reply()
            return IsolatedTestHTTPReply(status: status, data: Data(body.utf8))
        }
        defer { Task { await network.close() } }
        let api = network.makeAPIClient()
        let edit = DecisionRecordDraft(text: "새 글", kind: "decision", replacing: old)
        var outcome = await DecisionRecordWriter.save(edit, api: api, projectID: "p", uncertain: false, limit: 30)
        XCTAssertEqual(outcome, .saved(revised: true))
        box.set(409, "rule_duplicate")
        outcome = await DecisionRecordWriter.save(edit, api: api, projectID: "p", uncertain: false, limit: 30)
        XCTAssertEqual(outcome, .refused(message: "같은 기록이 이미 있습니다.", dropReplacing: false, reload: false))
        outcome = await DecisionRecordWriter.save(edit, api: api, projectID: "p", uncertain: true, limit: 30)
        XCTAssertEqual(outcome, .maybeSaved, "앞 저장의 답을 못 받았으면 이미 들어간 것으로 본다")
        box.set(404, "rule_not_found")
        outcome = await DecisionRecordWriter.save(edit, api: api, projectID: "p", uncertain: false, limit: 30)
        XCTAssertEqual(outcome, .refused(message: DecisionRecordText.changedElsewhere, dropReplacing: true, reload: true))
        box.set(409, "rule_limit")
        outcome = await DecisionRecordWriter.save(edit, api: api, projectID: "p", uncertain: false, limit: 30)
        XCTAssertEqual(outcome, .refused(message: "가득 찼습니다(30개). 고치기로 대신하거나, 더는 따르지 않을 것을 골라 주세요.", dropReplacing: false, reload: false))
        box.set(409, "rule_unchanged")
        outcome = await DecisionRecordWriter.save(edit, api: api, projectID: "p", uncertain: false, limit: 30)
        XCTAssertEqual(outcome, .refused(message: "앞 기록과 바뀐 것이 없습니다.", dropReplacing: false, reload: false))
        box.set(409, "secretary_mode_off")
        outcome = await DecisionRecordWriter.save(edit, api: api, projectID: "p", uncertain: false, limit: 30)
        XCTAssertEqual(outcome, .modeOff)
    }

    /// 결정 기록은 지난 기록을 새 서버에서만 묻는다(?history=1). 옛 서버 응답(mode 없음)이면 상시 규칙 화면 그대로 그린다.
    func testRecordScreenAsksForHistoryOnlyOnARecordServerAndDrawsByMode() async throws {
        #if os(macOS)
        let (store, server, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        let probes = ChatFrames()
        func open(_ projectID: String) -> HostWindow {
            HostWindow(ProjectRulesView(projectID: projectID)
                .environment(store).environment(router).environment(store.drafts)
                .environment(\.layoutProbes, true)
                .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } },
                       size: CGSize(width: 600, height: 760))
        }
        let window = open(SampleSecretaryWorkspace.projectID)
        let drawn = await pollUntil("결정 기록 화면", timeout: .seconds(10)) {
            window.layout(); return probes.value["record.content"] != nil && probes.value["record.row.\(SampleSecretaryWorkspace.ruleID)"] != nil
        }
        XCTAssertTrue(drawn)
        XCTAssertNotNil(probes.value["record.add"], "새 서버: 기록 더하기 단추")
        XCTAssertNotNil(probes.value["record.source.\(SampleSecretaryWorkspace.ruleID)"], "대화 글 근거: 원문 보기")
        // '원문 보기'의 줄 높이는 글 높이 그대로다(iPhone 은 누를 자리만 44 로 넓힌다: 44 틀이 줄을 밀어 빈 띠가 생겼다, 검토 app-ui-16).
        XCTAssertLessThan(try XCTUnwrap(probes.value["record.source.\(SampleSecretaryWorkspace.ruleID)"]).height, 30)
        XCTAssertTrue(server.requests.contains { $0.url?.path == "/api/projects/\(SampleSecretaryWorkspace.projectID)/rules" && $0.url?.query == "history=1" })
        window.close()
        // 모드가 꺼진 프로젝트: 상시 규칙 화면(결정 기록 갈래 없음), 지난 기록을 묻지 않는다.
        probes.value = [:]
        let before = server.requests.count
        let plain = open("sample-pay")
        defer { plain.close() }
        let loaded = await pollUntil("상시 규칙 화면") {
            plain.layout(); return server.requests.dropFirst(before).contains { $0.url?.path == "/api/projects/sample-pay/rules" }
        }
        XCTAssertTrue(loaded)
        try await Task.sleep(for: .milliseconds(300))
        plain.layout()
        XCTAssertNil(probes.value["record.content"])
        XCTAssertFalse(server.requests.dropFirst(before).contains { $0.url?.query == "history=1" })
        #else
        throw XCTSkip("Mac 창")
        #endif
    }

    /// Mac 요청판 시트: 다시 읽기 단추는 첫 절 머리('막힘 1') 줄 오른쪽에 있다. 목록 위 한 줄을 혼자 차지하지 않는다(검토 app-ui-13).
    func testBoardSheetRefreshSitsOnTheFirstSectionLine() async throws {
        #if os(macOS)
        let (store, _, router) = try await sampleSecretary()
        defer { store.prepareForReplacement() }
        let probes = ChatFrames()
        let window = HostWindow(RequestBoardSheet()
            .environment(store).environment(router).environment(store.drafts)
            .environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } },
                                size: CGSize(width: 600, height: 760))
        defer { window.close() }
        let drawn = await pollUntil("시트 목록과 단추", timeout: .seconds(10)) {
            window.layout(); return probes.value["request.sheet.refresh"] != nil && probes.value["request.row.rq_sample3"] != nil
        }
        XCTAssertTrue(drawn)
        let refresh = try XCTUnwrap(probes.value["request.sheet.refresh"]), first = try XCTUnwrap(probes.value["request.row.rq_sample3"])
        XCTAssertLessThan(refresh.maxY, first.minY + 0.5, "첫 절(막힘)의 첫 줄 위")
        XCTAssertLessThan(first.minY - refresh.maxY, 16, "절 머리 줄에 있다(따로 한 줄을 차지하면 약 40pt 가 빈다)")
        #else
        throw XCTSkip("iPhone 시트는 당겨서 새로 고침만 쓴다")
        #endif
    }

    // MARK: A11 Mac 받아쓰기

    func testDictationButtonFocusesTheBoxAndStartsSystemDictation() async throws {
        #if os(macOS)
        // startDictation: 은 NSApplication 이 받는다(편집 메뉴 '받아쓰기 시작'과 같은 동작). 이 Mac 에서 확인.
        XCTAssertTrue(MacDictation.available)
        XCTAssertTrue(NSApplication.instancesRespond(to: MacDictation.selector))
        // 시험에서는 실제 받아쓰기 창을 열지 않는다.
        var started = 0
        let original = MacDictation.starter
        MacDictation.starter = { started += 1; return true }
        defer { MacDictation.starter = original }
        let box = DictationBox()
        let window = HostWindow(DictationHost(box: box), size: CGSize(width: 400, height: 120))
        defer { window.close() }
        window.layout()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(started, 0, "붙을 때는 받아쓰기를 열지 않는다")
        box.request += 1
        let ok = await pollUntil("받아쓰기 시작") { window.layout(); return started == 1 }
        XCTAssertTrue(ok)
        XCTAssertTrue(NSApp.windows.contains { ($0.firstResponder as? NSTextView) != nil }, "입력칸이 첫 응답자")
        XCTAssertEqual(box.text, "", "저절로 보내거나 적지 않는다")
        #else
        throw XCTSkip("Mac 받아쓰기")
        #endif
    }

    // MARK: A12 Mac 로컬 알림

    func testSecretaryRepliesNotifyUnlessThatThreadIsInFront() throws {
        func event(_ message: Message) throws -> RealtimeEvent {
            let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(message))
            return try JSONDecoder().decode(RealtimeEvent.self, from: JSONSerialization.data(withJSONObject: ["type": "message", "message": object]))
        }
        var tracker = MacNotificationTracker()
        let members = [Member(id: "s", projectId: "p", name: "비서", kind: "secretary"), Member(id: "pm", projectId: "p", name: "총괄", kind: "conductor"),
                       Member(id: "w", projectId: "p", name: "화면", kind: "worker")]
        tracker.seed(ProjectState(project: Project(id: "p"), members: members))
        // 비서의 대화 답(완료·막힘이 아니어도)은 알린다.
        let reply = try tracker.event(event(Message(id: "a", projectId: "p", at: iso(1), memberId: "s", who: "비서", kind: "답변", body: "네, 맡겼어요.")))
        XCTAssertEqual(reply?.kind, "secretary_reply")
        XCTAssertEqual(reply?.title, "비서 아잉이가 메시지를 보냈어요")
        XCTAssertEqual(reply?.identifier, "secretary_reply:a")
        // 0.3.4: 결재를 전하는 글은 먼저 뜬 그 결재 알림 자리에 들어간다(알림 센터에 두 장이 쌓이지 않는다).
        var told = Message(id: "a2", projectId: "p", at: iso(1), memberId: "s", who: "비서", kind: "알림"); told.decisionId = "d1"
        XCTAssertEqual(try tracker.event(event(told))?.identifier, "decision:d1")
        XCTAssertEqual(MacNotificationEvent(kind: "decision", sourceID: "d1", target: .inbox(projectId: "p", decisionId: "d1")).identifier, "decision:d1")
        XCTAssertEqual(reply?.target, .chat(projectId: "p", memberId: "s", messageId: "a"))
        XCTAssertEqual(reply?.projectID, "p")
        // 비서의 완료는 예전 완료 알림 그대로.
        XCTAssertEqual(try tracker.event(event(Message(id: "b", projectId: "p", at: iso(2), memberId: "s", kind: "완료")))?.kind, "report_complete")
        // 다른 직원의 대화 글, 팀 소식 칸, 내 글, 시스템 글은 알리지 않는다(0.3.0 그대로).
        XCTAssertNil(try tracker.event(event(Message(id: "c", projectId: "p", at: iso(3), memberId: "w", kind: "답변"))))
        var team = Message(id: "d", projectId: "p", at: iso(4), memberId: "s", kind: "답변"); team.channel = "team"
        XCTAssertNil(try tracker.event(event(team)))
        XCTAssertNil(try tracker.event(event(Message(id: "e", projectId: "p", at: iso(5), mine: true, kind: "나"))))
        XCTAssertNil(try tracker.event(event(Message(id: "f", projectId: "p", at: iso(6), memberId: "s", kind: "시스템"))))
        // 명부에서 빠진 앞 비서의 글은 서버가 붙인 이름으로 안다. 같은 글은 두 번 알리지 않는다.
        XCTAssertEqual(try tracker.event(event(Message(id: "g", projectId: "p", at: iso(7), memberId: "s-old", who: "비서", kind: "답변")))?.kind, "secretary_reply")
        XCTAssertEqual(try tracker.event(event(Message(id: "g2", projectId: "p", at: iso(7), memberId: "s-old", who: "비서", kind: "답변")))?.kind, "secretary_reply")
        XCTAssertNil(try tracker.event(event(Message(id: "a", projectId: "p", at: iso(1), memberId: "s", kind: "답변"))))
        // 그 비서 칸을 앞에서 보고 있으면 띄우지 않는다. 앱이 뒤에 있거나 다른 칸·다른 탭이면 띄운다.
        let target = PushTarget.chat(projectId: "p", memberId: "s", messageId: "a")
        XCTAssertTrue(MacNotificationPolicy.isVisible(target, frontmost: true, projectID: "p", destination: .chat, decisionID: nil, memberID: nil, chatTarget: "s"))
        XCTAssertFalse(MacNotificationPolicy.isVisible(target, frontmost: false, projectID: "p", destination: .chat, decisionID: nil, memberID: nil, chatTarget: "s"))
        XCTAssertFalse(MacNotificationPolicy.isVisible(target, frontmost: true, projectID: "p", destination: .chat, decisionID: nil, memberID: nil, chatTarget: "pm"))
        XCTAssertFalse(MacNotificationPolicy.isVisible(target, frontmost: true, projectID: "p", destination: .home, decisionID: nil, memberID: nil, chatTarget: "s"))
    }

    // MARK: 도우미

    /// 샘플 서버에 비서 모드 프로젝트를 넣고 그 프로젝트를 고른다. 이 서버는 기능 조회 뒤에 견본을 넣으므로 표지를 직접 켠다.
    private func sampleSecretary() async throws -> (AppStore, SampleServer, Router) {
        let store = AppStore(demo: true)
        let server = try XCTUnwrap(store.sampleServer)
        server.deliveryDelay = .milliseconds(30); server.replyDelay = .seconds(600)
        server.seedSecretaryProject()
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil) }, timeout: .seconds(15))
        await store.selectProject(id: SampleSecretaryWorkspace.projectID)
        try await waitWhile({ !(store.state?.project.id == SampleSecretaryWorkspace.projectID && store.canWrite) }, timeout: .seconds(15))
        store.serverSecretaryChat = true; store.serverDecisionRecord = true; store.serverDecisionReanswer = true
        let router = Router(destination: .chat)
        store.registerRouter(router)
        return (store, server, router)
    }

    private func openChat(_ store: AppStore, router: Router) -> (HostWindow, ChatFrames) {
        #if os(macOS)
        let size = CGSize(width: 1200, height: 900)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let probes = ChatFrames()
        let view = ChatView()
            .environment(store).environment(router).environment(store.drafts)
            .environment(\.layoutProbes, true)
            .preferredColorScheme(.dark)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { probes.value = value } }
        return (HostWindow(view, size: size), probes)
    }
}

private extension OwnerRequestStage {
    static var allStages: [OwnerRequestStage] { [.received, .accepted, .assigned, .inProgress, .reported, .done, .blocked, .dropped, .unknown] }
}

/// 요청판 칸을 여닫는 시험용 상자(AppShell 이 정해 내려 주는 값을 흉내).
@MainActor @Observable private final class ColumnToggle { var shown = false }
private struct ColumnHost: View {
    let toggle: ColumnToggle
    var body: some View { ChatView().environment(\.requestColumnShown, toggle.shown) }
}

#if os(macOS)
@MainActor @Observable private final class DictationBox { var request = 0; var text = ""; var focused = false }
private struct DictationHost: View {
    @Bindable var box: DictationBox
    var body: some View {
        MacComposerTextView(text: $box.text, focused: $box.focused, placeholder: "", intake: MacAttachmentIntake(),
                            canReceive: { false }, receive: { _ in false }, submit: {}, dictationRequest: box.request)
            .frame(width: 360, height: 60)
    }
}
#endif
