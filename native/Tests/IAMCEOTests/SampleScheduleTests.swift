import Foundation
import XCTest
@testable import IAMCEO

/// 0.4.0 샘플의 예약과 비서처럼 쓰는 본사, 그리고 Mac 설정의 묶기.
@MainActor
final class SampleScheduleTests: XCTestCase {
    private func client(_ server: SampleServer) throws -> APIClient {
        APIClient(endpoint: try ServerEndpoint(SampleServer.endpoint), accessCode: SampleServer.accessCode, session: server.session, liteStateEnabled: true)
    }

    func testSampleHasSchedulesCountedFromNow() async throws {
        let server = SampleServer(); defer { server.shutdown() }
        server.seedSecretaryProject()
        let api = try client(server), pid = SampleSecretaryWorkspace.projectID, now = Date()
        let list = try await api.schedules(projectID: pid).schedules
        XCTAssertEqual(list.map(\.state).last, .paused); XCTAssertEqual(list.count, 4, "예약 셋과 챙기기로 한 약속 하나")
        for one in list where one.state == .active { XCTAssertGreaterThan(try XCTUnwrap(parseISODate(one.nextAt)), now) }
        let resting = try XCTUnwrap(list.last)
        XCTAssertLessThan(try XCTUnwrap(parseISODate(resting.nextAt)), now, "이틀 전에 멈춘 예약이다")
        XCTAssertTrue(["오늘 19:00", "내일 19:00"].contains(ScheduleText.time(resting, now: now, twelve: false)))
        XCTAssertEqual(list.first { $0.repeat == .once }.map { ScheduleText.time($0, now: now, twelve: false) }, "내일 09:00")
        let all = try await api.allSchedules().schedules
        XCTAssertEqual(all.count, 5); XCTAssertEqual(all.filter { $0.projectId == "hq" }.map(\.repeat), [.daily])
        let state: ProjectState = try await api.request("/api/projects/\(pid)/state")
        XCTAssertEqual(state.project.schedules?.active, 3); XCTAssertEqual(state.project.schedules?.missed, 0); XCTAssertNotNil(state.project.schedules?.nextAt)
        let plain: ProjectState = try await api.request("/api/projects/sample-pay/state")
        XCTAssertNil(plain.project.schedules, "예약을 만든 적이 없는 프로젝트에는 싣지 않는다")
    }

    func testSampleScheduleChangesFollowTheServerRules() async throws {
        let server = SampleServer(); defer { server.shutdown() }
        let api = try client(server)
        func revision() async throws -> Int { let state: ProjectState = try await api.request("/api/projects/hq/state"); return state.project.schedules?.revision ?? 0 }
        let first = try await revision()
        let paused = try await api.patchSchedule(id: "sch-hq", request: SchedulePatchRequest(expectedRevision: 1, state: .paused)).schedule
        XCTAssertEqual(paused.state, .paused); XCTAssertEqual(paused.revision, 2); XCTAssertNotNil(paused.nextAt)
        do { _ = try await api.patchSchedule(id: "sch-hq", request: SchedulePatchRequest(expectedRevision: 1, state: .active)); XCTFail("옛 revision 은 거절한다") } catch {
            XCTAssertEqual((error as? APIError)?.changedSchedule?.revision, 2)
        }
        do {
            _ = try await api.patchSchedule(id: "sch-hq", request: SchedulePatchRequest(expectedRevision: 2, when: ScheduleWhen(repeat: .once, date: "2020-01-01", time: "09:00")))
            XCTFail("지난 시각은 거절한다")
        } catch { XCTAssertEqual((error as? APIError)?.code, "schedule_past") }
        let weekly = try await api.patchSchedule(id: "sch-hq", request: SchedulePatchRequest(expectedRevision: 2, when: ScheduleWhen(repeat: .weekly, weekdays: [1, 3], time: "10:00"))).schedule
        XCTAssertEqual(weekly.weekdays, [1, 3]); XCTAssertEqual(weekly.state, .paused, "시각만 고치면 멈춘 것은 멈춘 채다")
        _ = try await api.deleteSchedule(id: "sch-hq")
        let again = try await api.deleteSchedule(id: "sch-hq").schedule
        XCTAssertEqual(again.state, .removed); XCTAssertNil(again.nextAt)
        let left = try await api.schedules(projectID: "hq").schedules, last = try await revision()
        XCTAssertTrue(left.isEmpty); XCTAssertGreaterThan(last, first)
    }

    func testSampleKindsForPictures() {
        func ids(_ kind: SampleSchedules.Kind) -> [String] {
            SampleSchedules.list(SampleSchedules.rows(now: Date(), language: .ko, kind: kind, assistant: true), projectID: SampleSecretaryWorkspace.projectID).compactMap { $0["id"] as? String }
        }
        XCTAssertEqual(ids(.none), []); XCTAssertEqual(ids(.missed).first, "sch-missed"); XCTAssertEqual(ids(.missed).last, "sch-evening"); XCTAssertEqual(ids(.many).count, 15)
        for row in SampleSchedules.rows(now: Date(), language: .en, kind: .many, assistant: true) + SampleSchedules.rows(now: Date(), language: .en, kind: .missed, assistant: true) {
            for key in ["title", "quote"] { XCTAssertNil((row[key] as? String)?.range(of: "[가-힣]", options: .regularExpression), "영어 샘플은 영어로만 말한다") }
        }
    }

    /// 샘플 본사: 비서처럼 답하고, 부탁해도 예약했다고 말하지 않는다. 아잉이도 바꿀 수 있다.
    func testSampleHqTalksLikeTheAssistant() async throws {
        let store = AppStore(demo: true); defer { store.prepareForReplacement() }
        store.showsHqFront = true
        let server = try XCTUnwrap(store.sampleServer)
        server.deliveryDelay = .milliseconds(30); server.replyDelay = .milliseconds(60)
        func until(_ what: String, _ ready: () -> Bool) async throws {
            let deadline = ContinuousClock.now + .seconds(15)
            while !ready() { guard ContinuousClock.now < deadline else { return XCTFail(what) }; try await Task.sleep(for: .milliseconds(30)) }
        }
        try await until("샘플에 붙기") { store.connectionStatus == .connected && store.state != nil && store.canWrite }
        await store.selectProject(id: "hq")
        try await until("본사 열기") { store.stateProjectID == "hq" && store.canWrite }
        XCTAssertTrue(store.isHqFront); XCTAssertEqual(store.secretaryCharacter, .gold); XCTAssertEqual(store.secretaryMember?.id, "m-hq")
        XCTAssertTrue(store.serverSchedules); XCTAssertNotNil(store.scheduleReloadKey)
        let sent = await store.sendMessage(text: "매일 아침 9시에 AI 소식 알려 줘", targetMemberID: nil)
        XCTAssertTrue(sent)
        try await until("답 받기") { store.messages.contains { !$0.mine && $0.memberId == "m-hq" } }
        let answer = try XCTUnwrap(store.messages.last { !$0.mine })
        XCTAssertEqual(answer.kind, "답변"); XCTAssertFalse(answer.body.contains("예약")); XCTAssertFalse(answer.body.contains("PM"))
        try await until("쉬는 중으로 돌아오기") { store.secretaryMember?.status == "idle" }
        XCTAssertEqual(store.secretaryMember?.status, "idle", store.secretaryMember?.now ?? "없음")
        let failure = await store.pickSecretaryCharacter(.ruby, projectID: "hq")
        XCTAssertNil(failure); XCTAssertEqual(store.secretaryCharacter, .ruby); XCTAssertEqual(store.projects.first { $0.id == "hq" }?.pickedCharacter, "aing_ruby")
    }

    // MARK: Mac 설정

    func testSettingsGroupByProjectInTheSidebarOrder() {
        func row(_ id: String, _ project: String) -> Schedule { Schedule(id: id, projectId: project, state: .active) }
        let projects = [ProjectSummary(id: "hq", name: "본사"), ProjectSummary(id: "p", name: "가게"), ProjectSummary(id: "q", name: "빈 프로젝트")]
        let groups = ScheduleGroups.make([row("1", "p"), row("2", "hq"), row("3", "x"), row("4", "p"), row("5", "x")], projects: projects)
        XCTAssertEqual(groups.map(\.name), ["본사", "가게", "다른 프로젝트"]); XCTAssertEqual(groups.map { $0.rows.map(\.id) }, [["2"], ["1", "4"], ["3", "5"]])
        XCTAssertTrue(ScheduleGroups.make([], projects: projects).isEmpty)
    }
}
