import Foundation
import Observation
import XCTest
@testable import IAMCEO

private final class SliceCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var value = 0
    var count: Int { lock.withLock { value } }
    func increment() { lock.withLock { value += 1 } }
}

/// Every HTTP request is intercepted; no daemon, credentials, defaults or socket is used.
private final class SliceServer: @unchecked Sendable {
    func handle(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
        func reply<Value: Encodable>(_ value: Value) throws -> IsolatedTestHTTPReply {
            IsolatedTestHTTPReply(data: try JSONEncoder().encode(value))
        }
        var project = Project(id: "p", name: "Project P")
        project.connection.ok = true
        let state = ProjectState(project: project, members: [Member(id: "m", projectId: "p", status: "idle")])
        let bootstrap = Bootstrap(projects: [ProjectSummary(id: "p")])
        switch request.url!.path {
        case "/api/bootstrap": return try reply(bootstrap)
        case "/api/capabilities":
            return try reply(ServerCapabilities(contractVersion: 2, capabilities: CapabilityFlags(realtime: true)))
        case "/api/runtime": return try reply(RuntimeDiagnostics())
        case "/api/projects/p/state": return try reply(state)
        case "/api/sync":
            return try reply(SyncSnapshot(protocolVersion: 2, cursor: SyncCursor(epoch: "slice", seq: 0), requestedProjectId: "p",
                                          projectStatus: .ok, bootstrap: bootstrap, state: state, revisions: SyncRevisions(settings: 1)))
        default: return IsolatedTestHTTPReply(status: 404)
        }
    }
}

/// E7 §5: 쓰기 판정·제목·전달 안내는 `state` 전체가 아니라 프로젝트 머리 값만 읽는다.
/// 팀원 한 명의 상태가 바뀌어도 그 값을 읽는 화면은 다시 계산되지 않고, 머리 값이 바뀌면 그 값을 읽는 쪽만 알림을 받는다.
@MainActor final class StateSliceObservationTests: XCTestCase {
    func testMemberChangeLeavesWriteGateReadersAloneAndProjectHeadChangesReachOnlyTheirReaders() async throws {
        let network = try IsolatedTestNetwork(handler: SliceServer().handle)
        let store = AppStore(session: network.session, persistCredentials: false, lowPowerMode: false)
        store.endpoint = network.endpoint.url.absoluteString
        store.accessCode = "fixture"
        await store.connect()
        defer { store.disconnect() }
        XCTAssertEqual(store.selectedProjectID, "p")
        XCTAssertTrue(store.canWrite)
        XCTAssertTrue(store.uiCanWrite)
        XCTAssertNil(store.writeBlockedReason)
        XCTAssertEqual(store.currentProjectName, "Project P")
        XCTAssertEqual(store.stateProjectID, "p")

        let gate = SliceCounter(), reason = SliceCounter(), ui = SliceCounter(), title = SliceCounter()
        let notices = SliceCounter(), members = SliceCounter()
        withObservationTracking { _ = store.canWrite } onChange: { gate.increment() }
        withObservationTracking { _ = store.writeBlockedReason } onChange: { reason.increment() }
        withObservationTracking { _ = store.uiCanWrite } onChange: { ui.increment() }
        withObservationTracking { _ = store.currentProjectName } onChange: { title.increment() }
        withObservationTracking { _ = store.deliveryNotices } onChange: { notices.increment() }
        withObservationTracking { _ = store.members } onChange: { members.increment() }

        store.state?.members[0].status = "working"
        XCTAssertEqual(members.count, 1)
        XCTAssertEqual([gate.count, reason.count, ui.count, title.count, notices.count], [0, 0, 0, 0, 0])

        store.state?.project.connection.ok = false
        XCTAssertEqual(gate.count, 0, "canWrite does not read the runner connection")
        XCTAssertEqual(ui.count, 1)
        XCTAssertEqual(reason.count, 1)
        XCTAssertEqual([title.count, notices.count], [0, 0])
        XCTAssertTrue(store.canWrite)
        XCTAssertFalse(store.uiCanWrite)
        XCTAssertEqual(store.writeBlockedReason, "프로젝트의 실행 연결을 확인해 주세요")

        let summary = UnassignedDeliverySummary(undeliveredCount: 0, unknownCount: 0, needsOwnerCount: 0)
        store.state?.deliveryNotices = DeliveryNotices(version: 1, members: [], unassigned: summary)
        XCTAssertEqual(notices.count, 0, "only version 2 notices are shown")
        XCTAssertNil(store.deliveryNotices)
        let current = DeliveryNotices(version: 2, members: [], unassigned: summary)
        store.state?.deliveryNotices = current
        XCTAssertEqual(notices.count, 1)
        XCTAssertEqual(store.deliveryNotices, current)

        let archived = SliceCounter(), named = SliceCounter()
        withObservationTracking { _ = store.canWrite } onChange: { archived.increment() }
        withObservationTracking { _ = store.currentProjectName } onChange: { named.increment() }
        store.state?.project.name = "Renamed"
        XCTAssertEqual([archived.count, named.count], [0, 1])
        XCTAssertEqual(store.currentProjectName, "Renamed")
        store.state?.project.archived = true
        XCTAssertEqual(archived.count, 1)
        XCTAssertFalse(store.canWrite)
        XCTAssertEqual(store.writeBlockedReason, "보관한 프로젝트는 읽기 전용입니다")

        store.state = nil
        XCTAssertNil(store.stateProjectID)
        XCTAssertNil(store.projectArchived)
        XCTAssertNil(store.projectConnectionOK)
        XCTAssertNil(store.deliveryNotices)
        XCTAssertEqual(store.writeBlockedReason, "프로젝트를 불러오는 중입니다")
        await network.close()
    }

    /// 0.4.0: 본사 비서와 예약 조각은 그 값이 바뀔 때만 알린다(직원 상태나 다른 칸이 바뀌어도 비서 틀이 다시 그려지지 않게).
    func testHqAndScheduleSlicesFollowOnlyTheirOwnValues() {
        let store = AppStore(persistCredentials: false)
        store.showsHqFront = true
        var project = Project(id: "hq", name: "본사"); project.isHq = true
        project.hqSecretary = HqSecretary(memberId: "r", character: "aing_gold"); project.schedules = ProjectSchedules(active: 1, revision: 1)
        store.state = ProjectState(project: project, members: [Member(id: "r", projectId: "hq", status: "idle")])
        let front = SliceCounter(), schedules = SliceCounter()
        withObservationTracking { _ = store.secretaryFront } onChange: { front.increment() }
        withObservationTracking { _ = store.projectSchedules } onChange: { schedules.increment() }
        store.state?.members[0].status = "working"
        store.state?.project.now = "정리하는 중"
        XCTAssertEqual([front.count, schedules.count], [0, 0])
        store.state?.project.schedules?.revision = 2
        XCTAssertEqual([front.count, schedules.count], [0, 1])
        store.state?.project.hqSecretary?.character = "aing_ruby"
        XCTAssertEqual(front.count, 1); XCTAssertEqual(store.secretaryCharacter, .ruby)
    }

    /// 판정이 `state` 전체를 읽지 않으므로, 확인이 끝나는 순간(확인한 세대가 지금 세대가 되는 때)이 그 값을 읽는 화면에 알려져야 한다.
    func testFinishingValidationReachesWriteGateReaders() async throws {
        let network = try IsolatedTestNetwork(handler: SliceServer().handle)
        let store = AppStore(session: network.session, persistCredentials: false, lowPowerMode: false)
        store.endpoint = network.endpoint.url.absoluteString
        store.accessCode = "fixture"
        await store.connect()
        defer { store.disconnect() }
        XCTAssertTrue(store.canWrite)
        let validated = store.validatedProjectGeneration
        store.validatedProjectGeneration = nil
        XCTAssertFalse(store.canWrite)
        XCTAssertEqual(store.writeBlockedReason, "프로젝트를 불러오는 중입니다")
        let gate = SliceCounter(), reason = SliceCounter()
        withObservationTracking { _ = store.canWrite } onChange: { gate.increment() }
        withObservationTracking { _ = store.writeBlockedReason } onChange: { reason.increment() }
        store.validatedProjectGeneration = validated
        XCTAssertEqual([gate.count, reason.count], [1, 1])
        XCTAssertTrue(store.canWrite)
        XCTAssertNil(store.writeBlockedReason)
        let again = SliceCounter()
        withObservationTracking { _ = store.canWrite } onChange: { again.increment() }
        store.validatedProjectGeneration = validated
        store.validatedWriteGeneration = store.validatedWriteGeneration
        XCTAssertEqual(again.count, 0, "putting the same value back is not a change")
        await network.close()
    }

    /// E7 §6: 화면이 직접 받은 것을 반영하기 전의 확인은 AppStore.stillCurrent 한 곳에서 한다(전에는 화면마다 35번 손으로 썼다).
    func testStillCurrentChecksTheConnectionTheProjectAndTheArchiveView() async throws {
        let network = try IsolatedTestNetwork(handler: SliceServer().handle)
        let store = AppStore(session: network.session, persistCredentials: false, lowPowerMode: false)
        store.endpoint = network.endpoint.url.absoluteString
        store.accessCode = "fixture"
        await store.connect()
        let api = try XCTUnwrap(store.api)
        XCTAssertTrue(store.stillCurrent(api))
        XCTAssertTrue(store.stillCurrent(api, project: "p"))
        XCTAssertFalse(store.stillCurrent(api, project: "q"))
        XCTAssertFalse(store.stillCurrent(api, project: nil), "a request sent with no project does not land in a project")
        XCTAssertTrue(store.stillCurrent(api, project: "p", archived: false))
        XCTAssertFalse(store.stillCurrent(api, project: "p", archived: true))
        let other = APIClient(endpoint: network.endpoint, accessCode: "fixture", session: network.session)
        XCTAssertFalse(store.stillCurrent(other), "another client to the same address is another connection")
        XCTAssertFalse(store.stillCurrent(other, project: "p"))
        XCTAssertFalse(store.stillCurrent(nil))
        store.disconnect()
        XCTAssertFalse(store.stillCurrent(api))
        XCTAssertFalse(store.stillCurrent(api, project: nil))
        XCTAssertTrue(store.stillCurrent(nil), "no connection then and now")
        XCTAssertTrue(store.stillCurrent(nil, project: nil))
        await network.close()
    }

    /// 0.4.0(C1): 나눈 값은 언제나 `state` 와 같고, 자기 값이 바뀔 때는 꼭 알리며, 상관없는 칸이 바뀔 때는 알리지 않는다.
    func testEverySliceFollowsItsPartOfTheStateAndIgnoresTheRest() throws {
        let store = AppStore(persistCredentials: false)
        store.setForeground(false)
        /// 화면이 읽는 조각 값과, 나누기 전에 화면이 쓰던 식.
        let slices: [(name: String, slice: @MainActor () -> String, whole: @MainActor () -> String)] = [
            ("hasState", { "\(store.hasState)" }, { "\(store.state != nil)" }),
            ("stateProject", { "\(String(describing: store.stateProject))" }, { "\(String(describing: store.state?.project))" }),
            ("projectIsHq", { "\(String(describing: store.projectIsHq))" }, { "\(String(describing: store.state?.project.isHq))" }),
            ("projectRunnerEnabled", { "\(String(describing: store.projectRunnerEnabled))" }, { "\(String(describing: store.state?.project.runnerEnabled))" }),
            ("projectConnection", { "\(String(describing: store.projectConnection))" }, { "\(String(describing: store.state?.project.connection))" }),
            ("projectConnectionOK", { "\(String(describing: store.projectConnectionOK))" }, { "\(String(describing: store.state?.project.connection.ok))" }),
            ("projectArchived", { "\(String(describing: store.projectArchived))" }, { "\(String(describing: store.state?.project.archived))" }),
            ("projectName", { "\(String(describing: store.projectName))" }, { "\(String(describing: store.state?.project.name))" }),
            ("stateProjectID", { "\(String(describing: store.stateProjectID))" }, { "\(String(describing: store.state?.project.id))" }),
            ("doneDecisionCount", { "\(store.doneDecisionCount)" }, { "\(store.state?.doneDecisionCount ?? 0)" }),
            ("stateWindow", { "\(String(describing: store.stateWindow))" }, { "\(String(describing: store.state?.window))" }),
            ("failedDeliveries", { "\(store.failedDeliveries)" }, { "\(unresolvedDeliveries(store.state?.messages ?? [], status: "failed"))" }),
            ("latestReports", { "\(store.latestReports)" }, { "\(recentReports(store.state?.messages ?? [], limit: 5))" }),
        ]
        let head: Set = ["hasState", "stateProject", "projectIsHq", "projectRunnerEnabled", "projectConnection", "projectConnectionOK", "projectArchived",
                         "projectName", "stateProjectID"]
        var filled = ProjectState(project: Project(id: "p", name: "가"), members: [Member(id: "m", projectId: "p", status: "idle")])
        filled.project.connection.ok = true
        filled.doneDecisionCount = 3
        filled.window = ProjectStateWindow(doneTodos: 5)
        /// 바꾸는 일과, 그 일로 알림이 와야 하는 값.
        let steps: [(name: String, apply: () -> Void, reaches: Set<String>)] = [
            ("상태를 받음", { store.state = filled }, head.union(["doneDecisionCount", "stateWindow"])),
            ("직원 상태", { store.state?.members[0].status = "working" }, []),
            ("대화 글", { store.state?.messages = [Message(id: "a", projectId: "p", body: "글")] }, []),
            ("완료 보고", { store.state?.messages.append(Message(id: "r", projectId: "p", at: "2026-01-01T00:00:00.000Z", kind: "완료", body: "보고")) }, ["latestReports"]),
            ("내 글", { store.state?.messages.append(Message(id: "mine", projectId: "p", mine: true, body: "다른 글", delivery: "queued")) }, []),
            ("내 글이 전해짐", { store.state?.messages[2].delivery = "delivered" }, []),
            ("보내지 못한 글", { store.state?.messages.append(Message(id: "f", projectId: "p", mine: true, body: "내 글", delivery: "failed")) }, ["failedDeliveries"]),
            ("같은 글을 다시 보냄", { store.state?.messages.append(Message(id: "g", projectId: "p", mine: true, body: "내 글", delivery: "delivered")) }, ["failedDeliveries"]),
            ("보고 고침", { store.state?.messages[1].body = "고친 보고" }, ["latestReports"]),
            ("보고 사라짐", { store.state?.messages.removeAll { $0.id == "r" } }, ["latestReports"]),
            ("결재", { store.state?.decisions = [Decision(id: "d", projectId: "p", title: "결재")] }, []),
            ("할 일", { store.state?.todos = [Todo(id: "t", projectId: "p", title: "할 일")] }, []),
            ("업무", { store.state?.work = [WorkItem(id: "w", projectId: "p", title: "업무")] }, []),
            ("자료", { store.state?.files = [FileDoc(id: "f", projectId: "p", title: "자료")] }, []),
            ("이름", { store.state?.project.name = "나" }, ["stateProject", "projectName"]),
            ("지금 하는 일", { store.state?.project.now = "일" }, ["stateProject"]),
            ("실행기", { store.state?.project.runnerEnabled = true }, ["stateProject", "projectRunnerEnabled"]),
            ("연결 까닭", { store.state?.project.connection.reason = "runner_off" }, ["stateProject", "projectConnection"]),
            ("연결 끊김", { store.state?.project.connection.ok = false }, ["stateProject", "projectConnection", "projectConnectionOK"]),
            ("본사", { store.state?.project.isHq = true }, ["stateProject", "projectIsHq"]),
            ("보관", { store.state?.project.archived = true }, ["stateProject", "projectArchived"]),
            ("끝난 결재 수", { store.state?.doneDecisionCount = 4 }, ["doneDecisionCount"]),
            ("창 묶음의 수", { store.state?.window?.doneTodos = 6 }, ["stateWindow"]),
            ("창 묶음 없음", { store.state?.window = nil }, ["stateWindow"]),
            ("같은 상태를 다시 넣음", { let same = store.state; store.state = same }, []),
            ("다른 프로젝트", { store.state = ProjectState(project: Project(id: "q", name: "다")) },
             ["stateProject", "projectIsHq", "projectRunnerEnabled", "projectConnection", "projectArchived", "projectName", "stateProjectID", "doneDecisionCount"]),
            ("상태 없음", { store.state = nil }, head),
        ]
        for step in steps {
            let counters = slices.map { slice -> SliceCounter in
                let counter = SliceCounter()
                withObservationTracking { _ = slice.slice() } onChange: { counter.increment() }
                return counter
            }
            step.apply()
            for (slice, counter) in zip(slices, counters) {
                XCTAssertEqual(slice.slice(), slice.whole(), "\(step.name): \(slice.name) 이 상태와 같다")
                XCTAssertEqual(counter.count, step.reaches.contains(slice.name) ? 1 : 0, "\(step.name): \(slice.name) 을 읽는 화면의 알림")
            }
        }
    }

    #if os(macOS) // 소스 폴더를 읽는 검사라 Mac 에서만 돈다.
    /// 화면이 `store.state` 를 통째로 읽으면 직원 한 명의 상태만 바뀌어도 화면 전체가 다시 계산된다. 필요한 조각 값을 읽는다.
    /// 정말로 전부가 필요한 곳만 까닭과 함께 여기에 적는다.
    func testScreensDoNotReadTheWholeState() throws {
        let allowed: [String: (count: Int, why: String)] = [
            "Views/ArchiveView.swift": (1, "보관함은 상태 전체(업무·할 일·결재·대화)를 한 화면에 그리고, 보관한 프로젝트라 바뀌지 않는다"),
            "Views/ProjectManageView.swift": (2, "샘플에서 설정 창을 열 때 한 번 사본을 뜬다. 화면을 그리면서 읽지 않는다"),
        ]
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/IAMCEO")
        let files = try XCTUnwrap(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil)).compactMap { $0 as? URL }
            .filter { $0.pathExtension == "swift" }
        XCTAssertGreaterThan(files.count, 100, "앱 소스를 찾지 못했다")
        var found: [String: Int] = [:]
        for file in files {
            let path = String(file.path.dropFirst(sources.path.count + 1))
            // AppStore 자신(State)은 상태의 주인이다. 앱 언어 저장소의 store 는 다른 것이다.
            guard !path.hasPrefix("State/"), path != "Services/AppLanguagePreference.swift" else { continue }
            let text = try String(contentsOf: file, encoding: .utf8)
            let count = text.matches(of: #/\bstore\.state\b/#).count
            if count > 0 { found[path] = count }
        }
        for (path, count) in found.sorted(by: { $0.key < $1.key }) {
            XCTAssertLessThanOrEqual(count, allowed[path]?.count ?? 0,
                                     "\(path): store.state 를 통째로 읽는다. AppStore 의 조각 값(stateProject·projectIsHq·hasState …)을 읽는다")
        }
        for (path, entry) in allowed { XCTAssertEqual(found[path] ?? 0, entry.count, "\(path): 허용 목록(\(entry.why))이 낡았다") }
    }
    #endif
}
