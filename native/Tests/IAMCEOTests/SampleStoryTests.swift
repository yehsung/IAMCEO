import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0: '샘플로 둘러보기'가 여는 비서 모드 프로젝트. 맨 앞에서 열리고, 눌러 볼 수 있는 것이 모두 답하며, 두 언어가 같은 이야기다.
@MainActor
final class SampleStoryTests: XCTestCase {
    private let project = SampleSecretaryWorkspace.projectID

    private func tour(_ language: AppLanguage = .ko) async throws -> (AppStore, SampleServer) {
        let store = AppLanguage.withOverride(language) { AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false) }
        let server = try XCTUnwrap(store.sampleServer)
        server.deliveryDelay = .milliseconds(30); server.replyDelay = .milliseconds(60)
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil && store.canWrite) }, timeout: .seconds(15))
        return (store, server)
    }

    private func read<T: Decodable>(_ server: SampleServer, _ path: String, as type: T.Type) throws -> T {
        var request = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + path)))
        request.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
        let reply = server.reply(to: request, body: nil)
        XCTAssertEqual(reply.status, 200, path)
        return try JSONDecoder().decode(T.self, from: reply.body)
    }

    func testTourOpensTheAssistantProjectFirst() async throws {
        let (store, server) = try await tour()
        defer { store.prepareForReplacement() }
        XCTAssertEqual(store.projects.map(\.id), ["hq", project, "sample-pay", "sample-ir"])
        XCTAssertEqual(store.selectedProjectID, project)
        XCTAssertTrue(store.chatFirst, "iPhone 은 아잉이 대화에서 시작한다")
        XCTAssertTrue(store.serverSecretaryChat); XCTAssertTrue(store.serverSecretaryCharacters)
        // 0.5.1: 지금 서버처럼 '총괄'이 아니라 PM 이라고 부른다. 처음 안내 카드와 '바꾸지 못했다'는 띠는 뜨지 않는다.
        XCTAssertTrue(store.serverSecretaryAlways); XCTAssertFalse(store.showsSecretaryIntro); XCTAssertNil(store.stalledPM)
        XCTAssertEqual(store.shownProjectName, "고객 문의 자동화")
        XCTAssertEqual(store.openDecisions.map(\.id), [SampleStory.couponDecisionID, SampleSecretaryWorkspace.openDecisionID])
        XCTAssertEqual(store.todos.map(\.id), [SampleStory.todoID])
        XCTAssertEqual(store.files.count, 3); XCTAssertEqual(store.members.count, 7); XCTAssertEqual(store.work.count, 7)
        XCTAssertEqual(Set(store.members.map(\.status)), ["working", "waiting", "idle", "asleep"])
        XCTAssertTrue(store.members.allSatisfy { $0.lastError == nil && $0.blockedReason == nil })
        XCTAssertFalse(store.messages.contains { $0.kind == "막힘" }, "오류만 보이는 견본 갈래는 넣지 않는다")
        // 실제 서버의 답에 켜져 있는 기능만 보인다.
        let raw = try XCTUnwrap((SampleWorkspace.load()["capabilities"] as? [String: Any])?["capabilities"] as? [String: Any])
        XCTAssertEqual(store.serverSchedules, raw["schedules"] as? Bool == true)
        store.showsHqFront = true
        XCTAssertEqual(store.isHqFront(project: "hq"), raw["hqSecretary"] as? Bool == true)
        let schedules = try read(server, "/api/projects/\(project)/schedules", as: ScheduleList.self).schedules
        XCTAssertEqual(schedules.isEmpty, raw["schedules"] as? Bool != true)
    }

    func testExploreTheSampleButtonOpensTheTour() async throws {
        let network = try IsolatedTestNetwork()
        let session = AppSession(store: AppStore(session: network.session, persistCredentials: false))
        session.browseSample()
        defer { session.store.prepareForReplacement() }
        try await waitWhile({ session.store.state == nil }, timeout: .seconds(15))
        XCTAssertEqual(session.store.selectedProjectID, project)
        XCTAssertTrue(network.requests.isEmpty)
        await network.close()
    }

    /// 글·결재·요청이 가리키는 것이 모두 있고, 팀원 상세가 읽는 것도 모두 답한다.
    func testNothingInTheTourLeadsNowhere() async throws {
        for language in [AppLanguage.ko, .en] {
            let server = SampleServer(language: language, opening: .assistant)
            defer { server.shutdown() }
            let state = try read(server, "/api/projects/\(project)/state", as: ProjectState.self)
            let page = try read(server, "/api/projects/\(project)/messages/page?scope=project", as: MessagePage.self)
            let ids = Set(page.items.map(\.id)), files = Set(state.files.map(\.id)), decisions = Set(state.decisions.map(\.id))
            XCTAssertEqual(ids.count, page.items.count, "글 번호가 겹치지 않는다")
            for message in page.items {
                XCTAssertTrue(Set(message.fileIds).isSubset(of: files), message.id)
                if let decision = message.decisionId { XCTAssertTrue(decisions.contains(decision), message.id) }
                if let reply = message.reply?.replyId { XCTAssertTrue(ids.contains(reply), message.id) }
                if let source = message.replyTo { XCTAssertTrue(ids.contains(source), message.id) }
            }
            for decision in state.decisions { if let file = decision.fileId { XCTAssertTrue(files.contains(file), decision.id) } }
            for file in state.files { XCTAssertFalse(try read(server, "/api/files/\(file.id)", as: FileDoc.self).body.isEmpty, file.id) }
            let board = try read(server, "/api/projects/\(project)/requests", as: OwnerRequestList.self)
            XCTAssertEqual(board.open.map(\.stage), [.inProgress, .inProgress, .inProgress]); XCTAssertEqual(board.closed.map(\.stage), [.done])
            for request in board.open + board.closed {
                XCTAssertTrue(ids.isSuperset(of: request.sourceMessageIds + [request.replyMessageId, request.resultMessageId].compactMap { $0 }), request.id)
                guard request.hasItemList else { continue }
                let list = try read(server, "/api/projects/\(project)/requests/\(request.id)/items", as: RequestItemsResult.self)
                XCTAssertEqual(list.items.map(\.state), [.done, .done, .open])
                for quote in list.items.compactMap(\.quote) { XCTAssertTrue(request.quote.contains(quote), quote) }
            }
            XCTAssertEqual(state.members.compactMap { member in board.open.flatMap(\.links).first { $0.memberId == member.id }.map { $0.memberName == member.name } }, [true, true, true])
            for member in state.members {
                _ = try read(server, "/api/members/\(member.id)/activity?limit=100", as: [Activity].self)
                _ = try read(server, "/api/members/\(member.id)/delivery-notices?limit=20", as: DeliveryNoticePage.self)
            }
        }
    }

    /// 샘플 서버는 팀원을 id 하나로 찾는다. 두 프로젝트에 같은 id 가 있으면 엉뚱한 팀장이 바뀐다.
    func testMemberIDsAreUniqueAcrossTheSample() throws {
        let server = SampleServer(language: .ko, opening: .assistant)
        defer { server.shutdown() }
        let ids = try ["hq", project, "sample-pay", "sample-ir"].flatMap { try read(server, "/api/projects/\($0)/state", as: ProjectState.self).members.map(\.id) }
        XCTAssertEqual(Set(ids).count, ids.count)
    }

    /// 결정 기록의 인용은 가리키는 글에 그대로 들어 있다(지난 규칙도).
    func testRulesQuoteTheMessagesTheyPointAt() throws {
        for language in [AppLanguage.ko, .en] {
            let server = SampleServer(language: language, opening: .assistant)
            defer { server.shutdown() }
            let messages = try read(server, "/api/projects/\(project)/messages/page?scope=project", as: MessagePage.self).items
            let list = try read(server, "/api/projects/\(project)/rules?history=1", as: OwnerRuleList.self)
            let rules = list.rules + list.past
            XCTAssertEqual(rules.count, 2)
            for rule in rules {
                let source = try XCTUnwrap(messages.first { $0.id == rule.sourceId }, rule.id)
                XCTAssertTrue(source.mine && source.body.contains(rule.quote), rule.id); XCTAssertEqual(source.at, rule.sourceAt, rule.id)
            }
        }
    }

    /// 둘러보기가 여는 프로젝트가 사용량에도 있고, 합계는 줄의 합과 같다.
    func testUsageIncludesTheTourProject() throws {
        let server = SampleServer(language: .ko, opening: .assistant)
        defer { server.shutdown() }
        for days in [1, 7, 30] {
            let report = try read(server, "/api/usage?days=\(days)", as: UsageReport.self)
            let own = report.members.filter { $0.projectId == project }
            XCTAssertEqual(own.count, 7); XCTAssertEqual(report.projects.first { $0.projectId == project }?.members, 7)
            XCTAssertEqual(report.projects.first { $0.projectId == project }?.name, "고객 문의 자동화")
            XCTAssertEqual(report.totals.inputTokens, report.members.reduce(0) { $0 + ($1.amounts.inputTokens ?? 0) })
            XCTAssertEqual(report.totals.costUsd ?? 0, report.members.reduce(0) { $0 + ($1.amounts.costUsd ?? 0) }, accuracy: 0.011)
            XCTAssertEqual(report.daily.last?.day, report.to)
            // 토큰 네 갈래와 AI 별 몫도 합이 맞는다: 견본 화면의 그래프가 서로 다른 값을 말하지 않는다.
            XCTAssertEqual(report.totals.tokens, report.members.reduce(0) { $0 + ($1.amounts.tokens ?? 0) })
            XCTAssertEqual(report.totals.split?.total, (report.totals.inputTokens ?? 0) + (report.totals.outputTokens ?? 0))
            for day in report.daily { XCTAssertEqual(day.amounts.tokens, day.providers.reduce(0) { $0 + ($1.amounts.tokens ?? 0) }, day.day) }
        }
    }

    func testQuickReplyHandsTheWorkOver() async throws {
        let (store, server) = try await tour()
        defer { store.prepareForReplacement() }
        let ids = store.secretaryMemberIDs
        let offer = try XCTUnwrap(SecretaryQuickReplies.choices(store.messages.filter { MessageScope.owner.includes($0) }) {
            AppStore.isSecretaryMessage($0, secretaryIDs: ids, members: store.members)
        })
        XCTAssertEqual(offer.choices, SampleStory.choices(.ko))
        let sent = await SecretaryQuickSend.send(offer.choices[1], store: store, target: nil)
        XCTAssertTrue(sent)
        try await waitWhile({ store.messages.first { $0.mine && $0.body == "표로" }?.reply?.state != "replied" })
        let answer = try XCTUnwrap(store.messages.last { !$0.mine && $0.channel == nil })
        XCTAssertTrue(answer.body.hasPrefix("네, 표로 만들게요."), answer.body)
        try await waitWhile({ store.members.first { $0.id == "m-triage" }?.status != "working" })
        let board = try read(server, "/api/projects/\(project)/requests", as: OwnerRequestList.self)
        XCTAssertEqual(board.open.last?.id, SampleStory.meetingRequestID); XCTAssertEqual(board.open.last?.replyMessageId, answer.id)
        XCTAssertEqual(store.state?.project.secretaryMode?.requests?.open, 4)
        XCTAssertEqual(store.state.flatMap { OfficeView.deskCharacter($0.project) }, .aing, "고르지 않은 프로젝트도 진짜 아잉이가 접수대에 앉는다")
        XCTAssertEqual(store.members.first { $0.id == SampleSecretaryWorkspace.pmID }?.now, SampleStory.meetingHandedOver(.ko), "PM 은 더는 누구에게 맡길지 고르지 않는다")
        XCTAssertEqual(store.secretaryMember?.status, "idle", "답을 마친 비서는 일하는 중으로 남지 않는다")
    }

    /// 다른 말에는 샘플이라고 말한다. PM·팀장에게 쓴 글과 그 답은 팀 소식 칸에 남아 비서 대화에 섞이지 않는다.
    func testOtherWordsAndTeamTalk() async throws {
        let (store, _) = try await tour()
        defer { store.prepareForReplacement() }
        let sent = await store.sendMessage(text: "오늘 뭐 했어?", targetMemberID: nil)
        XCTAssertTrue(sent)
        try await waitWhile({ store.messages.last { !$0.mine && $0.channel == nil }?.body.contains("샘플") != true })
        let direct = await store.sendMessage(text: "영어 답장부터 끝내 줘", targetMemberID: "m-reply")
        XCTAssertTrue(direct)
        try await waitWhile({ !store.messages.contains { $0.memberId == "m-reply" && $0.title == "지시를 받았습니다" } })
        XCTAssertEqual(store.messages.first { $0.memberId == "m-reply" && $0.title == "지시를 받았습니다" }?.channel, "team")
    }

    /// 아잉이 화면에는 진척과 진행 중인 요청이 위아래로 붙어 있다. 같은 일이 한쪽에서는 예정, 한쪽에서는 진행 중이면 안 된다.
    func testNothingIsPlannedAndUnderwayAtOnce() throws {
        for language in [AppLanguage.ko, .en] {
            let server = SampleServer(language: language, opening: .assistant); defer { server.shutdown() }
            let state = try read(server, "/api/projects/\(project)/state", as: ProjectState.self), open = try read(server, "/api/projects/\(project)/requests", as: OwnerRequestList.self).open
            XCTAssertFalse(open.isEmpty)
            for item in state.work where item.sec == "next" { XCTAssertFalse(open.contains { $0.covers(item) }, item.title) }
        }
    }

    func testARequestKnowsItsWorkByTheWordsAndTheAssignee() {
        func work(_ title: String, _ who: String = "") -> WorkItem { WorkItem(title: title, who: who) }
        let request = OwnerRequest(summary: "홈페이지 자주 묻는 질문 고치기", links: [OwnerRequestLink(memberId: "a", memberName: "질문 담당")])
        XCTAssertTrue(request.covers(work("홈페이지 자주 묻는 질문 고치기.")), "빈칸과 부호는 보지 않는다")
        XCTAssertTrue(request.covers(work("자주 묻는 질문 고치기", "질문 담당")))
        XCTAssertFalse(request.covers(work("자주 묻는 질문 고치기", "다른 담당")), "맡은 이가 다르면 다른 일일 수 있다")
        XCTAssertFalse(request.covers(work("질문", "질문 담당")), "짧은 낱말 하나로 잇지 않는다")
        XCTAssertFalse(request.covers(work("환불 답장", "질문 담당"))); XCTAssertFalse(request.covers(work("")))
    }

    func testAnswersMoveTheTeamAlong() async throws {
        let (store, _) = try await tour()
        defer { store.prepareForReplacement() }
        let decision = try XCTUnwrap(store.decisions.first { $0.id == SampleSecretaryWorkspace.openDecisionID })
        let answered = await store.answerDecision(decision, choice: "a", note: nil)
        XCTAssertTrue(answered)
        try await waitWhile({ store.decisions.first { $0.id == decision.id }?.status != "delivered" || store.members.first { $0.id == SampleSecretaryWorkspace.mailboxID }?.status != "working" })
        XCTAssertEqual(store.openDecisions.count, 1)
        // 현황의 '지금 상황'과 진행판도 방금 한 답을 따른다.
        XCTAssertEqual(store.state?.project.now.hasSuffix("자동 답장은 정해 주신 대로 준비하고 있습니다."), true, store.state?.project.now ?? "")
        let work = try XCTUnwrap(store.work.first { $0.id == SampleStory.autoReplyWorkID })
        XCTAssertEqual(work.sec, "doing"); XCTAssertEqual(work.detail, "정해 주신 대로 준비하고 있습니다")
        try await waitWhile({ store.writeRevisions?.todos?[SampleStory.todoID] == nil || !store.canWrite })
        let todo = try XCTUnwrap(store.todos.first)
        let done = await store.setTodoDone(todo, done: true)
        XCTAssertTrue(done)
        XCTAssertNil(store.errorMessage)
    }

    func testEnglishTourIsTheSameStoryInEnglish() throws {
        let korean = SampleServer(language: .ko, opening: .assistant), english = SampleServer(language: .en, opening: .assistant)
        defer { korean.shutdown(); english.shutdown() }
        let paths = ["/api/projects/\(project)/messages/page?scope=project", "/api/projects/\(project)/requests", "/api/projects/\(project)/requests/rq_sample2/items",
                     "/api/projects/\(project)/rules?history=1", "/api/projects/\(project)/schedules", "/api/projects/\(project)/state", "/api/members/m-faq/activity"]
        for path in paths {
            var request = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + path)))
            request.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
            let value = try JSONSerialization.jsonObject(with: english.reply(to: request, body: nil).body)
            XCTAssertEqual(hangul(value), [], path)
        }
        let ko = try read(korean, "/api/projects/\(project)/messages/page?scope=project", as: MessagePage.self), en = try read(english, "/api/projects/\(project)/messages/page?scope=project", as: MessagePage.self)
        XCTAssertEqual(ko.items.map(\.id), en.items.map(\.id)); XCTAssertEqual(ko.items.map(\.kind), en.items.map(\.kind))
        XCTAssertFalse(SourceLiterals.hasHangul(SampleStory.answer(to: "A table", language: .en).body + SampleStory.answer(to: "Hi", language: .en).body + SampleStory.answer(to: "Hi", hq: true, language: .en).body))
    }

    /// 서버가 정한 한국어 상수(글 종류)를 뺀 한글.
    private func hangul(_ value: Any, key: String = "") -> [String] {
        switch value {
        case let object as [String: Any]: return object.flatMap { hangul($0.value, key: $0.key) }
        case let array as [Any]: return array.flatMap { hangul($0, key: key) }
        case let text as String: return ["kind", "reportedKind"].contains(key) || !SourceLiterals.hasHangul(text) ? [] : [text]
        default: return []
        }
    }
}
