#if DEBUG
import Foundation
import XCTest
@testable import IAMCEO

/// 촬영용 견본(`--promo`): 때마다 약속한 화면이 나오고, 한 때에서 다음 때로 이어지며, 두 언어가 같은 흐름이다.
@MainActor
final class PromoSampleTests: XCTestCase {
    private let project = PromoSample.projectID
    /// 언어마다의 서버 글 틀(시험 앱의 문구 표는 늘 한국어다).
    nonisolated private static let templates: [String: [String: String]] = {
        struct Unit: Decodable { let value: String }
        struct Localization: Decodable { let stringUnit: Unit? }
        struct Entry: Decodable { let localizations: [String: Localization]? }
        struct Catalog: Decodable { let strings: [String: Entry] }
        let native = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        guard let data = try? Data(contentsOf: native.appendingPathComponent("Resources/Shared/Localizable.xcstrings")),
              let catalog = try? JSONDecoder().decode(Catalog.self, from: data) else { return [:] }
        var out: [String: [String: String]] = [:]
        for (key, entry) in catalog.strings where key.hasPrefix("server.text.") {
            out[String(key.dropFirst("server.text.".count))] = (entry.localizations ?? [:]).compactMapValues { $0.stringUnit?.value }
        }
        return out
    }()

    override func setUp() {
        super.setUp()
        ServerText.templateOverride = { code, language in Self.templates[code]?[language.rawValue] }
    }
    override func tearDown() {
        PromoSample.launch = nil
        ServerText.templateOverride = nil
        super.tearDown()
    }

    private func serve(_ stage: PromoSample.Stage, _ language: AppLanguage = .ko) -> SampleServer {
        PromoSample.launch = PromoSample.Launch(stage)
        return SampleServer(language: language, opening: .assistant)
    }
    private func call(_ server: SampleServer, _ method: String, _ path: String, _ body: [String: Any]? = nil) throws -> SampleServer.Reply {
        var request = URLRequest(url: try XCTUnwrap(URL(string: SampleServer.endpoint + path)))
        request.httpMethod = method
        request.setValue("Bearer \(SampleServer.accessCode)", forHTTPHeaderField: "Authorization")
        return server.reply(to: request, body: try body.map { try JSONSerialization.data(withJSONObject: $0) })
    }
    private func read<T: Decodable>(_ server: SampleServer, _ path: String, as type: T.Type) throws -> T {
        let reply = try call(server, "GET", path)
        XCTAssertEqual(reply.status, 200, path)
        return try JSONDecoder().decode(T.self, from: reply.body)
    }
    private func readState(_ server: SampleServer) throws -> ProjectState { try read(server, "/api/projects/\(project)/state", as: ProjectState.self) }
    private func readMessages(_ server: SampleServer) throws -> [Message] {
        try read(server, "/api/projects/\(project)/messages/page?scope=project", as: MessagePage.self).items
    }
    private func status(_ state: ProjectState, _ id: String) -> String? { state.members.first { $0.id == id }?.status }
    private func readChanges(_ server: SampleServer) throws -> ChangeSet { try read(server, "/api/projects/\(project)/changes/\(PromoSample.sourceID)", as: ChangeSet.self) }
    private func refusal(_ reply: SampleServer.Reply) throws -> String? { (try JSONSerialization.jsonObject(with: reply.body) as? [String: Any])?["code"] as? String }

    private func open(_ launch: PromoSample.Launch) async throws -> (AppStore, SampleServer) {
        PromoSample.launch = launch
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        let server = try XCTUnwrap(store.sampleServer)
        server.deliveryDelay = .milliseconds(30); server.replyDelay = .milliseconds(60); server.setPromoPace(0.01)
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil && store.canWrite) }, timeout: .seconds(15))
        return (store, server)
    }

    // MARK: 정지된 때

    func testArguments() {
        XCTAssertEqual(PromoSample.Launch(argument: "auto"), PromoSample.Launch(.before, auto: true))
        for stage in PromoSample.Stage.allCases { XCTAssertEqual(PromoSample.Launch(argument: stage.rawValue), PromoSample.Launch(stage)) }
        XCTAssertNil(PromoSample.Launch(argument: "아무 말")); XCTAssertNil(PromoSample.Launch(argument: nil))
    }

    func testEachStageShowsWhatItPromises() throws {
        let mail = PromoSample.mailID, copy = PromoSample.copyID, check = PromoSample.checkID
        for language in [AppLanguage.ko, .en] {
            for stage in PromoSample.Stage.allCases {
                let server = serve(stage, language)
                defer { server.shutdown() }
                let state = try readState(server), label = "\(stage) \(language)"
                XCTAssertEqual(state.members.map(\.id), [SampleSecretaryWorkspace.secretaryID, SampleSecretaryWorkspace.pmID, mail, copy, check], label)
                XCTAssertEqual(state.members.suffix(3).map(\.cli), ["claude", "gemini", "codex"], label)
                XCTAssertTrue(state.members.allSatisfy { $0.lastError == nil && $0.blockedReason == nil }, label)
                let open = state.decisions.filter { $0.status == "open" }.map(\.id)
                switch stage {
                case .before:
                    XCTAssertEqual(Set(state.members.map(\.status)), ["idle"], label); XCTAssertEqual(open, [], label)
                case .split:
                    XCTAssertEqual([mail, copy, check].map { status(state, $0) }, ["working", "working", "working"], label); XCTAssertEqual(open, [], label)
                case .decide:
                    XCTAssertEqual([mail, copy, check].map { status(state, $0) }, ["waiting", "working", "working"], label); XCTAssertEqual(open, [PromoSample.decisionID], label)
                case .done:
                    XCTAssertEqual(Set(state.members.map(\.status)), ["idle"], label); XCTAssertEqual(open, [], label)
                    XCTAssertEqual(try readMessages(server).last?.fileIds, [SampleStory.replyFileID], label)
                    XCTAssertTrue(state.work.allSatisfy { $0.sec == "done" }, label)
                case .review:
                    XCTAssertEqual(Set(state.members.map(\.status)), ["idle"], label); XCTAssertEqual(open, [PromoSample.prDecisionID], label)
                case .restore:
                    XCTAssertEqual(Set(state.members.map(\.status)), ["idle"], label); XCTAssertEqual(open, [], label)
                    XCTAssertEqual(try read(server, "/api/members/\(mail)/checkpoints", as: [CheckpointItem].self).map(\.canRestore), [true, true], label)
                }
            }
        }
    }

    /// 가리키는 것이 모두 있고, 시각의 차례가 맞으며, 빈 글이 없다.
    func testNothingLeadsNowhere() throws {
        for language in [AppLanguage.ko, .en] {
            for stage in PromoSample.Stage.allCases {
                let server = serve(stage, language)
                defer { server.shutdown() }
                let state = try readState(server), items = try readMessages(server), label = "\(stage) \(language)"
                let ids = Set(items.map(\.id)), files = Set(state.files.map(\.id)), decisions = Set(state.decisions.map(\.id)), members = Set(state.members.map(\.id))
                XCTAssertEqual(ids.count, items.count, label); XCTAssertEqual(items.map(\.at), items.map(\.at).sorted(), label)
                for item in items {
                    XCTAssertFalse((item.title + item.body).isEmpty, "\(label) \(item.id)")
                    XCTAssertTrue(Set(item.fileIds).isSubset(of: files), "\(label) \(item.id)")
                    if let id = item.decisionId { XCTAssertTrue(decisions.contains(id), "\(label) \(item.id)") }
                    if let id = item.replyTo { XCTAssertTrue(ids.contains(id), "\(label) \(item.id)") }
                    if let id = item.memberId { XCTAssertTrue(members.contains(id), "\(label) \(item.id)") }
                }
                for decision in state.decisions { if let file = decision.fileId { XCTAssertTrue(files.contains(file), "\(label) \(decision.id)") } }
                for file in state.files { XCTAssertFalse(try read(server, "/api/files/\(file.id)", as: FileDoc.self).body.isEmpty, "\(label) \(file.id)") }
                let board = try read(server, "/api/projects/\(project)/requests", as: OwnerRequestList.self)
                XCTAssertEqual(state.project.secretaryMode?.requests?.open, board.open.count, label)
                for request in board.open + board.closed {
                    XCTAssertTrue(ids.isSuperset(of: request.sourceMessageIds + [request.replyMessageId, request.resultMessageId].compactMap { $0 }), "\(label) \(request.id)")
                    XCTAssertTrue(request.links.allSatisfy { members.contains($0.memberId) }, "\(label) \(request.id)")
                }
            }
        }
    }

    func testTestRecordBelongsToTheReplyChecker() throws {
        let server = serve(.split)
        defer { server.shutdown() }
        let rows = try read(server, "/api/members/\(PromoSample.checkID)/activity?limit=100", as: [Activity].self).map(\.text)
        let sent = try XCTUnwrap(rows.firstIndex { $0.contains("bun run send-test --count 20") })
        XCTAssertEqual(rows[(sent + 1)...].first, "시험 메일 20통이 모두 도착했습니다.")
        XCTAssertFalse(try read(server, "/api/members/\(PromoSample.mailID)/activity?limit=100", as: [Activity].self).contains { $0.text.contains("send-test") })
    }

    // MARK: 이어지는 흐름

    func testAskingWakesTheTeam() async throws {
        let (store, _) = try await open(.init(.before))
        defer { store.prepareForReplacement() }
        PromoDirector.start(store)
        let key = DraftStore.key(project: store.selectedProjectID, target: nil)
        try await waitWhile({ store.drafts.text(for: key).isEmpty })
        XCTAssertEqual(store.drafts.text(for: key), "고객 문의 메일에 자동 답장 붙여 줘")
        let sent = await ComposerBar.submit(in: store, targetMemberID: nil)
        XCTAssertTrue(sent)
        try await waitWhile({ store.members.filter { $0.status == "working" }.map(\.id).count < 4 })
        XCTAssertEqual(store.messages.last { !$0.mine && $0.channel == nil }?.body, "네, PM에게 맡겼어요. 끝나면 바로 알려 드릴게요.")
        XCTAssertEqual(store.openDecisions.count, 0, "저절로 넘기지 않으면 결재는 올라오지 않는다")
    }

    func testAnsweringPutsTheWaitingLeadBackToWork() async throws {
        let (store, _) = try await open(.init(.decide))
        defer { store.prepareForReplacement() }
        let card = try XCTUnwrap(store.openDecisions.first)
        XCTAssertEqual(store.openDecisions.count, 1); XCTAssertEqual(card.title, "자동 답장을 언제 켤까요?")
        let answered = await store.answerDecision(card, choice: "a", note: nil)
        XCTAssertTrue(answered)
        try await waitWhile({ store.members.first { $0.id == PromoSample.mailID }?.status != "working" })
        XCTAssertEqual(store.members.first { $0.id == PromoSample.mailID }?.now, "정해 주신 대로 자동 답장을 준비하는 중")
        XCTAssertEqual(store.state?.project.now, "자동 답장은 정해 주신 대로 준비하고 있습니다.", "이 이야기에 없는 일은 말하지 않는다")
    }

    func testAutoRunsToTheReview() async throws {
        let (store, server) = try await open(.init(.before))
        defer { store.prepareForReplacement() }
        PromoDirector.fill(store)
        await PromoDirector.run(store, hold: 0, pace: 0.1)
        try await waitWhile({ store.openDecisions.map(\.id) != [PromoSample.prDecisionID] })
        XCTAssertEqual(store.decisions.first { $0.id == PromoSample.decisionID }?.choice, "a")
        XCTAssertEqual(Set(store.members.map(\.status)), ["idle"])
        XCTAssertEqual(try readState(server).files.count, 2)
    }

    func testStoryDoesNotFinishBeforeTheAnswer() {
        let server = serve(.decide)
        defer { server.shutdown() }
        XCTAssertFalse(server.advancePromo(to: .done))
    }

    // MARK: 바뀐 코드와 PR

    func testChangedFilesAddUp() throws {
        for stage in [PromoSample.Stage.review, .restore] {
            let server = serve(stage)
            defer { server.shutdown() }
            let set = try readChanges(server)
            XCTAssertEqual(set.files.map(\.path), ["src/auto-reply.ts", "src/schedule.ts", "tests/auto-reply.test.ts"]); XCTAssertEqual(set.total, 3)
            XCTAssertEqual(set.added, set.files.reduce(0) { $0 + ($1.added ?? 0) })
            for file in set.files {
                let diff = try read(server, "/api/projects/\(project)/changes/\(PromoSample.sourceID)/file?key=\(set.key)&path=\(file.path)&from=0", as: FileDiff.self)
                let lines = diff.hunks.flatMap(\.lines)
                XCTAssertEqual(lines.filter { $0.t == .added }.count, file.added, file.path); XCTAssertEqual(lines.filter { $0.t == .removed }.count, file.removed, file.path)
                XCTAssertEqual(lines.compactMap(\.n), Array(1...lines.compactMap(\.n).count), file.path)
                let old = lines.compactMap(\.o)
                XCTAssertEqual(old, old.isEmpty ? [] : Array(1...old.count), file.path)
            }
            XCTAssertEqual(try refusal(call(server, "GET", "/api/projects/\(project)/changes/\(PromoSample.sourceID)/file?key=all.old&path=src/auto-reply.ts")), "changes_stale")
        }
        let quiet = serve(.before)
        defer { quiet.shutdown() }
        XCTAssertEqual(try read(quiet, "/api/projects/\(project)/changes", as: ChangeSourceList.self).sources, [])
    }

    func testCommentGoesToTheLeadOnce() throws {
        let server = serve(.review)
        defer { server.shutdown() }
        let set = try readChanges(server), line = PromoSample.Code.sendingLine(version: 1), before = try readMessages(server).count
        let body: [String: Any] = ["id": "rv1", "source": PromoSample.sourceID, "scope": "all", "key": set.key,
                                   "items": [["path": "src/auto-reply.ts", "side": "new", "line": line, "text": PromoSample.comment(.ko)]]]
        for _ in 0..<2 { XCTAssertEqual(try call(server, "POST", "/api/projects/\(project)/changes/review", body).status, 200) }
        let items = try readMessages(server)
        XCTAssertEqual(items.count, before + 1); XCTAssertEqual(items.last?.body, "1. src/auto-reply.ts \(line)번 줄: 밤 10시 뒤에는 보내지 않게 해 주세요")
        XCTAssertEqual(items.last?.targetMemberId, PromoSample.mailID)
        let left = try readChanges(server).reviews
        XCTAssertEqual(left.map(\.line), [line]); XCTAssertEqual(left.map(\.state), [.same])
        var stale = body; stale["id"] = "rv2"; stale["key"] = "all.old"
        XCTAssertEqual(try refusal(call(server, "POST", "/api/projects/\(project)/changes/review", stale)), "changes_stale")
    }

    func testPullRequestCardUsesTheAppsWordsAndOpensOne() async throws {
        let (store, server) = try await open(.init(.review))
        defer { store.prepareForReplacement() }
        let card = try XCTUnwrap(store.openDecisions.first)
        XCTAssertEqual(card.title, "메일 연결의 작업을 PR로 올릴까요?"); XCTAssertEqual(card.options.map(\.label), ["PR로 올리기", "고칠 게 있어요"])
        XCTAssertFalse(card.detail.contains("{")); XCTAssertEqual(card.change?.files, 3)
        let scope = try XCTUnwrap(card.change?.scope?.rawValue)
        XCTAssertEqual(try read(server, "/api/projects/\(project)/changes/\(PromoSample.sourceID)?scope=\(scope)", as: ChangeSet.self).key, card.change?.key)
        XCTAssertTrue(store.usesGitHub); XCTAssertTrue(store.usesCheckpoints)
        let answered = await store.answerDecision(card, choice: "pr", note: nil)
        XCTAssertTrue(answered)
        try await waitWhile({ store.decisions.first { $0.id == card.id }?.change?.state != .done })
        await store.loadGitHub()
        XCTAssertEqual(store.gitHubTargets(memberID: PromoSample.mailID).map(GitHubText.name), ["PR #12"])
        XCTAssertNil(store.gitHubTargets().first?.url, "브라우저로 나가는 단추가 없다")
    }

    // MARK: 되돌리기

    func testRestoreAndUndo() throws {
        let server = serve(.restore)
        defer { server.shutdown() }
        let path = "/api/members/\(PromoSample.mailID)/checkpoints", before = try readChanges(server).key
        let last = try XCTUnwrap(read(server, path, as: [CheckpointItem].self).first)
        XCTAssertTrue(last.label.hasSuffix(PromoSample.comment(.ko)), last.label)
        let plan = try read(server, "/api/checkpoints/\(last.id)/plan", as: RestorePlan.self)
        XCTAssertEqual(plan.restore.map(\.path), ["src/auto-reply.ts", "tests/auto-reply.test.ts"]); XCTAssertEqual(plan.busy, []); XCTAssertEqual(plan.restore.count, last.files)
        XCTAssertEqual(try refusal(call(server, "POST", "/api/checkpoints/\(last.id)/restore", ["id": "r0", "key": "old"])), "restore_changed")
        for _ in 0..<2 {
            let result = try JSONDecoder().decode(RestoreResult.self, from: call(server, "POST", "/api/checkpoints/\(last.id)/restore", ["id": "r1", "key": plan.key]).body)
            XCTAssertEqual(result, RestoreResult(id: "r1", restored: 2, canUndo: true))
        }
        XCTAssertNotEqual(try readChanges(server).key, before)
        XCTAssertEqual(try read(server, path, as: [CheckpointItem].self).map(\.canRestore), [false, true])
        let undone = try JSONDecoder().decode(RestoreResult.self, from: call(server, "POST", "/api/restores/r1/undo", ["id": "u1"]).body)
        XCTAssertEqual(undone, RestoreResult(id: "u1", restored: 2, canUndo: false)); XCTAssertEqual(try readChanges(server).key, before)
    }

    // MARK: 두 언어와 지킬 것

    func testEnglishIsTheSameStory() throws {
        for stage in PromoSample.Stage.allCases {
            let korean = serve(stage, .ko), english = serve(stage, .en)
            defer { korean.shutdown(); english.shutdown() }
            let ko = try readState(korean), en = try readState(english)
            XCTAssertEqual(ko.members.map(\.status), en.members.map(\.status)); XCTAssertEqual(ko.decisions.map(\.id), en.decisions.map(\.id))
            XCTAssertEqual(ko.work.map(\.sec), en.work.map(\.sec)); XCTAssertEqual(ko.files.map(\.id), en.files.map(\.id))
            XCTAssertEqual(try readMessages(korean).map(\.id), try readMessages(english).map(\.id))
            XCTAssertEqual(try read(korean, "/api/projects/\(project)/changes", as: ChangeSourceList.self).sources.map(\.id), try read(english, "/api/projects/\(project)/changes", as: ChangeSourceList.self).sources.map(\.id))
            for path in paths(stage) {
                let value = try JSONSerialization.jsonObject(with: call(english, "GET", path).body)
                XCTAssertEqual(texts(value).filter { !["kind", "reportedKind"].contains($0.key) && SourceLiterals.hasHangul($0.text) }.map(\.text), [], "\(stage) \(path)")
            }
        }
    }

    /// 공개 저장소와 영상에 나갈 자료다: 주소·메일·실제 폴더가 없고, 다른 샘플 프로젝트도 보이지 않는다.
    func testNothingPrivateAndNoOtherProject() throws {
        for language in [AppLanguage.ko, .en] {
            for stage in PromoSample.Stage.allCases {
                let server = serve(stage, language)
                defer { server.shutdown() }
                XCTAssertEqual(try read(server, "/api/bootstrap", as: Bootstrap.self).projects.map(\.id), ["hq", project])
                for path in paths(stage) {
                    for (_, text) in texts(try JSONSerialization.jsonObject(with: call(server, "GET", path).body)) {
                        XCTAssertFalse(text.contains("://"), text)
                        XCTAssertNil(text.range(of: #"[A-Za-z0-9._-]+@[A-Za-z0-9-]+\.[A-Za-z]"#, options: .regularExpression), text)
                        XCTAssertFalse(text.replacingOccurrences(of: "/Users/sample", with: "").contains("/Users/"), text)
                    }
                }
            }
        }
    }

    /// `--promo` 를 주지 않은 '샘플로 둘러보기'에는 이 견본이 섞이지 않는다.
    func testTheTourIsUntouched() async throws {
        PromoSample.launch = nil
        XCTAssertFalse(LaunchOptions.promo)
        let store = AppStore(demo: true, sampleOpening: .assistant, persistCredentials: false)
        defer { store.prepareForReplacement() }
        try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil && store.canWrite) }, timeout: .seconds(15))
        let server = try XCTUnwrap(store.sampleServer)
        XCTAssertNil(server.promoLocked { server.promo })
        XCTAssertEqual(store.members.count, 7); XCTAssertEqual(store.openDecisions.count, 2); XCTAssertFalse(store.usesGitHub); XCTAssertFalse(store.usesCheckpoints)
        XCTAssertEqual(try call(server, "GET", "/api/projects/\(project)/changes").status, 404)
        XCTAssertEqual(store.drafts.text(for: DraftStore.key(project: store.selectedProjectID, target: nil)), "")
    }

    private func paths(_ stage: PromoSample.Stage) -> [String] {
        let members = [SampleSecretaryWorkspace.pmID, PromoSample.mailID, PromoSample.copyID, PromoSample.checkID]
        return ["state", "messages/page?scope=project", "requests", "changes", "github"].map { "/api/projects/\(project)/\($0)" }
            + members.map { "/api/members/\($0)/activity" } + ["/api/members/\(PromoSample.mailID)/checkpoints"]
            + (stage == .before ? [] : ["/api/projects/\(project)/changes/\(PromoSample.sourceID)"])
    }
    private func texts(_ value: Any, key: String = "") -> [(key: String, text: String)] {
        switch value {
        case let object as [String: Any]: object.flatMap { texts($0.value, key: $0.key) }
        case let array as [Any]: array.flatMap { texts($0, key: key) }
        case let text as String: [(key, text)]
        default: []
        }
    }
}
#endif
