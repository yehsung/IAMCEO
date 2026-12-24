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

    func testAnswersMoveTheTeamAlong() async throws {
        let (store, _) = try await tour()
        defer { store.prepareForReplacement() }
        let decision = try XCTUnwrap(store.decisions.first { $0.id == SampleSecretaryWorkspace.openDecisionID })
        let answered = await store.answerDecision(decision, choice: "a", note: nil)
        XCTAssertTrue(answered)
        try await waitWhile({ store.decisions.first { $0.id == decision.id }?.status != "delivered" || store.members.first { $0.id == SampleSecretaryWorkspace.mailboxID }?.status != "working" })
        XCTAssertEqual(store.openDecisions.count, 1)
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
        case let text as String: return key == "kind" || !SourceLiterals.hasHangul(text) ? [] : [text]
        default: return []
        }
    }
}
