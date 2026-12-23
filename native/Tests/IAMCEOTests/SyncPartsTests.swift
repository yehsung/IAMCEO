import CryptoKit
import Foundation
import XCTest
@testable import IAMCEO

/// 0.3.5: 바뀐 칸만 주는 서버(server/sync-parts.ts)를 흉내 낸다. 지문은 그 칸으로 보내는 글자에서 만든다.
/// 틀린 답(말없이 빠진 칸, 맞지 않는 지문)도 만들어, 화면에 옛 상태가 남지 않는지 본다.
private final class PartsServer: @unchecked Sendable {
    enum Fault { case none, dropsPart, wrongMark, claimsUnknown, ignoresHeader }
    private let lock = NSRecursiveLock()
    var epoch = "E", seq = 0
    var advertises = true
    var fault = Fault.none
    var archived = false
    var states: [String: ProjectState] = [
        "p": ProjectState(project: Project(id: "p", name: "앱"), members: [Member(id: "m", projectId: "p", status: "idle")],
                          todos: [Todo(id: "t", projectId: "p", title: "할 일")],
                          files: (0..<20).map { FileDoc(id: "f\($0)", projectId: "p", title: "자료 \($0)") }),
        "q": ProjectState(project: Project(id: "q", name: "다른 곳"), members: [Member(id: "n", projectId: "q", status: "idle")])
    ]
    var revisions = SyncRevisions(settings: 1, members: ["m": MemberRevisions(configRevision: 1, sessionGeneration: 1)], todos: ["t": 1])
    /// 받은 sync 요청의 머리글(없으면 nil).
    var headers: [String?] = []
    /// 답마다 실은 칸.
    var sent: [Set<String>] = []
    /// 다음 답 하나를 만들어 둔 채 놓아줄 때까지 늦춘다(먼저 부탁한 답이 나중에 온다).
    var holdsNext = false
    var held = false
    func change(_ body: (PartsServer) -> Void) { lock.withLock { body(self) } }
    func read<T>(_ body: (PartsServer) -> T) -> T { lock.withLock { body(self) } }

    private static func json(_ value: some Encodable) throws -> Any { try JSONSerialization.jsonObject(with: JSONEncoder().encode(value), options: .fragmentsAllowed) }
    private static func mark(_ value: Any) throws -> String {
        let data = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
        return String(SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined().prefix(22))
    }

    func handle(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
        lock.lock(); defer { lock.unlock() }
        func reply(_ value: some Encodable) throws -> IsolatedTestHTTPReply { IsolatedTestHTTPReply(data: try JSONEncoder().encode(value)) }
        let bootstrap = Bootstrap(projects: [ProjectSummary(id: "p"), ProjectSummary(id: "q")])
        switch request.url!.path {
        case "/api/bootstrap": return try reply(bootstrap)
        case "/api/capabilities":
            return try reply(ServerCapabilities(contractVersion: 2, capabilities: CapabilityFlags(paging: true, realtime: true, syncParts: advertises ? true : nil)))
        case "/api/runtime": return IsolatedTestHTTPReply()
        case "/api/projects/p/messages/page", "/api/projects/q/messages/page":
            return try reply(MessagePage(projectId: "p", scope: .project, items: [], nextCursor: nil, hasOlder: false))
        case "/api/sync": break
        default: return IsolatedTestHTTPReply(status: 404)
        }
        let id = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "projectId" }?.value
        let header = request.value(forHTTPHeaderField: SyncParts.header)
        headers.append(header)
        let full = SyncSnapshot(protocolVersion: 2, cursor: try SyncCursor(epoch: epoch, seq: seq), requestedProjectId: id,
                                projectStatus: id == nil ? .none : archived ? .archived : .ok, bootstrap: bootstrap,
                                state: id.flatMap { archived ? nil : states[$0] }, revisions: revisions)
        var body = try XCTUnwrap(Self.json(full) as? [String: Any])
        if let header, fault != .ignoresHeader {
            let have = Dictionary(uniqueKeysWithValues: header.split(separator: " ").dropFirst().first.map { $0.split(separator: ",").map { entry in
                let pair = entry.split(separator: "="); return (String(pair[0]), String(pair[1]))
            } } ?? [])
            var marks: [String: String] = [:], same: [String] = []
            func trim(_ values: [String: Any], _ prefix: String, only: Set<String>? = nil) throws -> [String: Any] {
                var values = values
                for (name, value) in values where only?.contains(name) ?? true {
                    marks[prefix + name] = try Self.mark(value)
                    if have[prefix + name] == marks[prefix + name] { same.append(prefix + name); values[name] = nil }
                }
                return values
            }
            body = try trim(body, "", only: ["bootstrap", "revisions"])
            if let state = body["state"] as? [String: Any] { body["state"] = try trim(state, "state.") }
            var state = body["state"] as? [String: Any]
            switch fault {
            case .dropsPart: state?["members"] = nil; same.removeAll { $0 == "state.members" }
            // 앱이 가진 것과 다른 값인데 '같다'고 한다.
            case .wrongMark: state?["members"] = nil; same.append("state.members"); marks["state.members"] = "not-the-one-you-have"
            case .claimsUnknown: state?["members"] = nil; same.append("state.members")
            case .none, .ignoresHeader: break
            }
            if let state { body["state"] = state }
            body["parts"] = ["marks": marks, "same": same]
            sent.append(Set((state ?? [:]).keys))
        } else { sent.append(["*"]) }
        let data = try JSONSerialization.data(withJSONObject: body)
        guard holdsNext else { return IsolatedTestHTTPReply(data: data) }
        holdsNext = false; held = true
        return IsolatedTestHTTPReply(data: data, beforeDelivery: { [self] in
            while read({ $0.held }) { try? await Task.sleep(for: .milliseconds(2)) }
        })
    }
}

@MainActor final class SyncPartsTests: XCTestCase {
    private func client(_ server: PartsServer) async throws -> (APIClient, IsolatedTestNetwork) {
        let network = try IsolatedTestNetwork(handler: server.handle)
        let api = APIClient(endpoint: network.endpoint, accessCode: "fixture", session: network.session, liteStateEnabled: true)
        await api.setSyncParts(true)
        return (api, network)
    }
    private func setMember(_ server: PartsServer, _ status: String, project: String = "p") {
        server.change { $0.seq += 1; $0.states[project]!.members[0].status = status }
    }

    // MARK: 합치기

    func testOnlyChangedPartsArriveAndTheMergedSnapshotIsTheWholeOne() async throws {
        let server = PartsServer(), (api, network) = try await client(server)
        let first = try await api.sync(projectID: "p")
        XCTAssertEqual(server.headers, ["1"], "처음에는 가진 것이 없다고 알린다")
        XCTAssertEqual(first.state, server.states["p"])
        setMember(server, "working")
        let second = try await api.sync(projectID: "p")
        XCTAssertEqual(server.sent.last, ["members"], "직원만 바뀌었으면 직원 칸만 온다")
        XCTAssertEqual(second.state, server.states["p"])
        XCTAssertEqual(second.revisions, server.revisions)
        XCTAssertEqual(second.bootstrap.projects.map(\.id), ["p", "q"])
        XCTAssertEqual(second.cursor.seq, 1)
        // 합친 답이 다음의 바탕이 된다. 쓰기 판 번호만 올라도 그 칸이 온다.
        server.change { $0.seq += 1; $0.revisions.todos = ["t": 2]; $0.states["p"]!.files.removeLast() }
        let third = try await api.sync(projectID: "p")
        XCTAssertEqual(server.sent.last, ["files"])
        XCTAssertEqual(third.revisions?.todos, ["t": 2])
        XCTAssertEqual(third.state, server.states["p"])
        let quiet = try await api.sync(projectID: "p")
        XCTAssertEqual(server.sent.last, [])
        XCTAssertEqual(quiet.state, server.states["p"])
        await network.close()
    }

    /// 비거나 없어진 칸은 '그대로'가 아니다. 앞서 있던 전달 안내가 사라지면 함께 사라진다.
    func testAPartThatBecomesEmptyOrDisappearsIsNotKept() async throws {
        let server = PartsServer(), (api, network) = try await client(server)
        server.change { $0.states["p"]!.window = ProjectStateWindow(doneTodos: 3) }
        let first = try await api.sync(projectID: "p")
        XCTAssertEqual(first.state?.window?.doneTodos, 3)
        server.change { $0.seq += 1; $0.states["p"]!.window = nil; $0.states["p"]!.todos = [] }
        let next = try await api.sync(projectID: "p")
        XCTAssertNil(next.state?.window)
        XCTAssertEqual(next.state?.todos, [])
        XCTAssertEqual(next.state, server.states["p"])
        await network.close()
    }

    /// 틀린 답은 버리고 그 자리에서 전체를 읽는다. 되풀이되면 이 연결에서는 끈다.
    func testAReplyThatDoesNotFitIsThrownAwayAndTheWholeIsReadAtOnce() async throws {
        for fault in [PartsServer.Fault.dropsPart, .wrongMark, .claimsUnknown] {
            let server = PartsServer(), (api, network) = try await client(server)
            if fault != .claimsUnknown { _ = try await api.sync(projectID: "p") }
            let before = server.headers.count
            server.change { $0.fault = fault }
            setMember(server, "working")
            let healed = try await api.sync(projectID: "p")
            XCTAssertEqual(healed.state?.members.first?.status, "working", "\(fault)")
            XCTAssertEqual(healed.state, server.states["p"])
            XCTAssertEqual(server.headers.count, before + 2)
            XCTAssertNil(server.headers.last!, "다시 읽을 때는 예전 요청이다")
            setMember(server, "blocked")
            let again = try await api.sync(projectID: "p")
            XCTAssertEqual(again.state?.members.first?.status, "blocked")
            let on = await api.syncParts
            XCTAssertFalse(on, "두 번 어긋나면 끈다")
            setMember(server, "idle")
            _ = try await api.sync(projectID: "p")
            XCTAssertNil(server.headers.last!)
            await api.setSyncParts(true)
            let afterProbe = await api.syncParts
            XCTAssertFalse(afterProbe, "기능 조회를 다시 해도 이 연결에서는 켜지 않는다")
            await network.close()
        }
    }

    /// 먼저 부탁한 답이 늦게 와 바탕이 되어도, 다음 답은 지금 상태다.
    func testLateOldReplyDoesNotLeaveOldParts() async throws {
        let server = PartsServer(), (api, network) = try await client(server)
        _ = try await api.sync(projectID: "p")
        setMember(server, "working")
        server.change { $0.holdsNext = true }
        let late = Task { try await api.sync(projectID: "p") }
        await pollUntil("늦는 답") { server.read { $0.held } }
        server.change { $0.seq += 1; $0.states["p"]!.members[0].status = "blocked"; $0.states["p"]!.todos = [] }
        let newer = try await api.sync(projectID: "p")
        XCTAssertEqual(newer.state, server.states["p"])
        server.change { $0.held = false }
        let old = try await late.value
        XCTAssertEqual(old.cursor.seq, 1); XCTAssertEqual(old.state?.members.first?.status, "working"); XCTAssertEqual(old.state?.todos.count, 1)
        let now = try await api.sync(projectID: "p")
        XCTAssertEqual(now.state, server.states["p"])
        await network.close()
    }

    func testEachProjectKeepsItsOwnBaseAndARestartedServerIsReadWhole() async throws {
        let server = PartsServer(), (api, network) = try await client(server)
        _ = try await api.sync(projectID: "p")
        let other = try await api.sync(projectID: "q")
        XCTAssertEqual(server.headers.last!, "1", "다른 프로젝트의 지문을 보내지 않는다")
        XCTAssertEqual(other.state, server.states["q"])
        setMember(server, "working")
        let back = try await api.sync(projectID: "p")
        XCTAssertEqual(server.sent.last, ["members"])
        XCTAssertEqual(back.state, server.states["p"])
        // 서버가 다시 켜졌다: 그 답도 맞고, 다음 한 번은 전체를 받는다.
        server.change { $0.epoch = "E2"; $0.seq = 0; $0.states["p"]!.members[0].status = "idle" }
        let restarted = try await api.sync(projectID: "p")
        XCTAssertEqual(restarted.state, server.states["p"])
        _ = try await api.sync(projectID: "p")
        XCTAssertEqual(server.headers.last!, "1")
        _ = try await api.sync(projectID: "p")
        XCTAssertNotEqual(server.headers.last!, "1")
        // 보관된 프로젝트는 state 가 없다. 앞서 받은 상태로 채우지 않는다.
        server.change { $0.seq += 1; $0.archived = true }
        let gone = try await api.sync(projectID: "p")
        XCTAssertEqual(gone.projectStatus, .archived); XCTAssertNil(gone.state)
        _ = try await api.sync(projectID: nil)
        XCTAssertNil(server.headers.last!)
        await network.close()
    }

    /// 가끔 전체를 받아 맞춘다: 바뀐 칸만 이어 받아도 마지막으로 전체를 받은 때는 늘어나지 않는다.
    func testBasesExpireFromTheLastWholeReadNotFromTheLastChange() throws {
        let snapshot = SyncSnapshot(protocolVersion: 2, cursor: try SyncCursor(epoch: "E", seq: 1), requestedProjectId: "p", projectStatus: .ok,
                                    bootstrap: Bootstrap(), state: ProjectState(project: Project(id: "p")), revisions: nil, parts: SyncParts(marks: ["state.files": "a"], same: []))
        let start = ContinuousClock.now
        var bases = SyncPartsBases()
        bases.remember(snapshot, projectID: "p", on: nil, at: start)
        let middle = start.advanced(by: .seconds(590))
        let base = try XCTUnwrap(bases.usable("p", at: middle))
        bases.remember(snapshot, projectID: "p", on: base, at: middle)
        XCTAssertNotNil(bases.usable("p", at: middle))
        XCTAssertNil(bases.usable("p", at: start.advanced(by: SyncPartsBases.fullEvery)))
        XCTAssertEqual(SyncParts.headerValue(nil), "1")
        // 오래된 프로젝트부터 버린다.
        for id in ["a", "b", "c"] { bases.remember(snapshot, projectID: id, on: nil, at: middle) }
        XCTAssertNil(bases.usable("p", at: middle)); XCTAssertNotNil(bases.usable("a", at: middle))
    }

    /// 상태에 칸을 더하고 여기를 잊으면, 그 칸은 다시 쓰지 않고(서버가 늘 싣고) 이 시험이 알려 준다.
    func testEveryPartOfTheStateIsKnownAndKept() throws {
        XCTAssertEqual(Set(Mirror(reflecting: ProjectState()).children.compactMap(\.label)), ProjectState.partNames)
        let full = ProjectState(project: Project(id: "p", name: "앱"), members: [Member(id: "m")], decisions: [Decision(id: "d")], doneDecisionCount: 4,
                                todos: [Todo(id: "t")], work: [WorkItem(id: "w")], messages: [Message(id: "g")], files: [FileDoc(id: "f")],
                                deliveryNotices: DeliveryNotices(version: 1, members: [], unassigned: UnassignedDeliverySummary(undeliveredCount: 0, unknownCount: 0, needsOwnerCount: 1)), window: ProjectStateWindow(doneTodos: 2))
        struct Kept: Decodable {
            static let base = CodingUserInfoKey(rawValue: "base")!
            let state: ProjectState
            init(from decoder: Decoder) throws {
                state = try ProjectState(from: decoder, kept: ProjectState.partNames, base: decoder.userInfo[Self.base] as? ProjectState)
            }
        }
        let decoder = JSONDecoder(); decoder.userInfo[Kept.base] = full
        XCTAssertEqual(try decoder.decode(Kept.self, from: Data("{}".utf8)).state, full)
        XCTAssertThrowsError(try JSONDecoder().decode(Kept.self, from: Data("{}".utf8)), "바탕 없이 뺀 칸을 빈 칸으로 읽지 않는다")
    }

    // MARK: 화면까지

    private func connected(_ server: PartsServer) async throws -> (AppStore, IsolatedTestNetwork, CoordinatorClock, CoordinatorSockets) {
        let network = try IsolatedTestNetwork(handler: server.handle), clock = CoordinatorClock(), factory = CoordinatorSockets()
        let store = AppStore(session: network.session, persistCredentials: false, realtime: RealtimeClient(factory: factory, clock: clock), clock: clock, retryJitter: { $0 })
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture"
        await store.connect() // 첫 프로젝트(p)를 고른다
        await pollUntil("첫 소켓") { await factory.sockets.count == 1 }
        try await hello(factory, server)
        await settleAndAdvance(clock, .milliseconds(500))
        await pollUntil("실시간") { store.realtimeStatus == .live }
        return (store, network, clock, factory)
    }
    private func hello(_ factory: CoordinatorSockets, _ server: PartsServer) async throws {
        let (epoch, seq) = server.read { ($0.epoch, $0.seq) }
        try await factory.sockets.last!.enqueue(.success(Data(#"{"type":"hello","protocol":2,"epoch":"\#(epoch)","seq":\#(seq),"heartbeatMs":15000,"staleAfterMs":45000}"#.utf8)))
    }
    private func memberEvent(_ factory: CoordinatorSockets, _ server: PartsServer) async throws {
        let (epoch, seq) = server.read { ($0.epoch, $0.seq) }
        try await factory.sockets.last!.enqueue(.success(Data(#"{"type":"member","epoch":"\#(epoch)","seq":\#(seq),"member":{"id":"m","projectId":"p"}}"#.utf8)))
    }

    func testEventsGapsReconnectAndRestartAllEndAtTheServersState() async throws {
        let server = PartsServer()
        let (store, network, clock, factory) = try await connected(server)
        defer { store.disconnect() }
        XCTAssertEqual(store.state, server.states["p"])
        // 사건 하나: 직원 칸만 받아 화면이 바뀐다.
        setMember(server, "working")
        try await memberEvent(factory, server)
        await settleAndAdvance(clock, .seconds(1))
        await pollUntil("직원 상태") { store.state?.members.first?.status == "working" }
        XCTAssertEqual(server.read { $0.sent.last }, ["members"])
        XCTAssertEqual(store.state, server.states["p"])
        // 화면이 스스로 고친 값은 바탕에 섞이지 않는다. 다음 읽기가 서버의 값으로 돌려놓는다.
        store.state?.files = []
        server.change { $0.seq += 1; $0.states["p"]!.todos = [] }
        try await memberEvent(factory, server)
        await settleAndAdvance(clock, .seconds(1))
        await pollUntil("서버의 값") { store.appliedSnapshotCursor?.seq == 2 }
        XCTAssertEqual(server.read { $0.sent.last }, ["todos"])
        XCTAssertEqual(store.state, server.states["p"])
        // 순번이 건너뛰었다(사건 몇 개를 못 받음).
        server.change { $0.seq += 5; $0.states["p"]!.files.removeFirst(); $0.revisions.members = ["m": MemberRevisions(configRevision: 9, sessionGeneration: 2)] }
        try await memberEvent(factory, server)
        await settleAndAdvance(clock, .seconds(1))
        await pollUntil("건너뛴 순번") { store.appliedSnapshotCursor?.seq == 7 }
        XCTAssertEqual(store.state, server.states["p"])
        XCTAssertEqual(store.writeRevisions?.members?["m"]?.configRevision, 9, "쓰기 판 번호도 함께 따라온다")
        // 끊긴 사이 바뀌고, 서버는 다시 켜져 순번이 처음부터다.
        server.change { $0.epoch = "E2"; $0.seq = 0; $0.states["p"]!.members[0].status = "blocked"; $0.states["p"]!.project.name = "새 이름" }
        try await factory.sockets.last!.enqueue(.failure(URLError(.networkConnectionLost)))
        for _ in 0..<20 where await factory.sockets.count < 2 { await settleAndAdvance(clock, .milliseconds(500)) }
        try await hello(factory, server)
        for _ in 0..<20 where store.appliedSnapshotCursor?.epoch != "E2" || store.realtimeStatus != .live { await settleAndAdvance(clock, .milliseconds(500)) }
        XCTAssertEqual(store.appliedSnapshotCursor?.epoch, "E2")
        XCTAssertEqual(store.state, server.states["p"])
        await network.close()
    }

    func testSwitchingProjectsWhilePartsArriveShowsOnlyTheChosenProject() async throws {
        let server = PartsServer()
        let (store, network, clock, _) = try await connected(server)
        defer { store.disconnect() }
        for (id, status) in [("q", "working"), ("p", "blocked"), ("q", "idle"), ("p", "working")] {
            setMember(server, status, project: id)
            let selecting = Task { await store.selectProject(id: id) }
            for _ in 0..<10 where store.state?.members.first?.status != status { await settleAndAdvance(clock, .milliseconds(500)) }
            await selecting.value
            XCTAssertEqual(store.state, server.states[id], "\(id) \(status)")
        }
        XCTAssertTrue(server.read { $0.headers.compactMap { $0 }.contains { $0 != "1" } }, "돌아온 프로젝트는 바뀐 칸만 받는다")
        await network.close()
    }

    // MARK: 옛 서버

    func testAnOldServerNeverSeesTheHeaderAndARolledBackOneIsReadAsBefore() async throws {
        let old = PartsServer(); old.advertises = false
        let (store, network, clock, factory) = try await connected(old)
        setMember(old, "working")
        try await memberEvent(factory, old)
        await settleAndAdvance(clock, .seconds(1))
        await pollUntil("옛 서버의 상태") { store.state?.members.first?.status == "working" }
        XCTAssertTrue(old.read { $0.headers.allSatisfy { $0 == nil } })
        store.disconnect(); await network.close()

        // 붙어 있는 동안 옛 판으로 되돌린 서버: 머리글을 모르고 전체를 준다.
        let server = PartsServer(), (api, fixture) = try await client(server)
        _ = try await api.sync(projectID: "p")
        server.change { $0.fault = .ignoresHeader }
        setMember(server, "working")
        let whole = try await api.sync(projectID: "p")
        XCTAssertEqual(whole.state, server.states["p"]); XCTAssertNil(whole.parts)
        _ = try await api.sync(projectID: "p")
        XCTAssertEqual(server.headers.last!, "1", "지문이 없는 답은 바탕이 되지 않는다")
        await fixture.close()
    }
}
