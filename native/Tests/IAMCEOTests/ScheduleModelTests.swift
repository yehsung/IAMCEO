import XCTest
@testable import IAMCEO

/// 0.4.0 예약의 모델: 서버와 함께 읽는 사례(tests/fixtures/schedules.json)와, 모르는 값에도 목록이 깨지지 않는지.
final class ScheduleModelTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T { try JSONDecoder().decode(type, from: Data(json.utf8)) }
    private func decode<T: Decodable>(_ type: T.Type, _ object: Any?) throws -> T {
        try JSONDecoder().decode(type, from: JSONSerialization.data(withJSONObject: XCTUnwrap(object)))
    }
    /// 서버 시험이 쓰는 파일을 그대로 읽는다. 아직 합쳐지지 않은 작업본이면 건너뛴다.
    static func shared(_ name: String) throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../tests/fixtures/\(name)").standardizedFileURL
        guard FileManager.default.fileExists(atPath: file.path) else { throw XCTSkip("\(name) 이 아직 없다(서버 갈래와 합친 뒤에 돈다)") }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    func testReadsTheSharedCases() throws {
        let cases = try Self.shared("schedules.json")
        for name in ["list", "all"] {
            let raw = try XCTUnwrap((cases[name] as? [String: Any])?["schedules"] as? [[String: Any]])
            let list = try decode(ScheduleList.self, cases[name])
            XCTAssertEqual(list.schedules.map(\.id), raw.compactMap { $0["id"] as? String }, "버린 줄이 없고 차례도 그대로다")
            for (one, source) in zip(list.schedules, raw) {
                XCTAssertNotEqual(one.repeat, .unknown); XCTAssertNotEqual(one.state, .unknown); XCTAssertNotEqual(one.waiting, .unknown)
                XCTAssertNotEqual(one.lastRun?.outcome, .unknown)
                XCTAssertEqual(one.nextAt, source["nextAt"] as? String); XCTAssertEqual(one.weekdays, source["weekdays"] as? [Int])
                XCTAssertEqual(one.waiting?.rawValue, source["waiting"] as? String); XCTAssertEqual(one.quote, source["quote"] as? String)
                XCTAssertEqual(one.lastRun?.messageId, (source["lastRun"] as? [String: Any])?["messageId"] as? String)
            }
        }
        let changed = try XCTUnwrap(cases["changed"] as? [String: Any])
        let body = try JSONSerialization.data(withJSONObject: XCTUnwrap(changed["response"]))
        XCTAssertEqual(APIError(status: 409, message: "", code: "schedule_changed", body: body).changedSchedule?.revision, 2)
        XCTAssertNil(APIError(status: 400, message: "", code: "schedule_past", body: body).changedSchedule)
        XCTAssertEqual(try decode(ProjectSchedules.self, cases["project"]).active, 4)
        XCTAssertEqual(try decode(MessageScheduled.self, cases["message"]).scheduleId, "sch_demo2")
        for one in try XCTUnwrap(cases["when"] as? [[String: Any]]) {
            let when = ScheduleWhen(repeat: try XCTUnwrap(ScheduleRepeat(rawValue: one["repeat"] as? String ?? "")), date: one["date"] as? String,
                                    weekdays: one["weekdays"] as? [Int], monthDay: one["monthDay"] as? Int, time: one["time"] as? String ?? "")
            let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(SchedulePatchRequest(expectedRevision: 3, when: when))) as? NSDictionary
            XCTAssertEqual(sent, ["expectedRevision": 3, "when": one] as NSDictionary, "없는 칸은 싣지 않는다")
        }
    }

    func testUnknownValuesDoNotBreakTheList() throws {
        let list = try decode(ScheduleList.self, #"""
        {"schedules":[
          {"id":"a","quote":"가","repeat":"hourly","time":"09:00","nextAt":null,"state":"sleeping","revision":1,"waiting":"moon","lastRun":{"outcome":"later"},"extra":{}},
          {"quote":"id 없음"},
          {"id":"b","quote":"나","repeat":"weekly","weekdays":"mon","state":"active","revision":"x","lastRun":3}]}
        """#).schedules
        XCTAssertEqual(list.map(\.id), ["a", "b"])
        XCTAssertEqual(list[0].repeat, .unknown); XCTAssertEqual(list[0].state, .unknown)
        XCTAssertEqual(list[0].waiting, .unknown); XCTAssertEqual(list[0].lastRun?.outcome, .unknown)
        XCTAssertNil(list[1].weekdays); XCTAssertNil(list[1].lastRun); XCTAssertEqual(list[1].revision, 0)
        XCTAssertThrowsError(try decode(ScheduleList.self, #"{"error":"x"}"#), "읽지 못한 것을 '예약이 없다'로 보이지 않는다")
    }

    func testPauseSendsOnlyTheState() throws {
        let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(SchedulePatchRequest(expectedRevision: 1, state: .paused))) as? NSDictionary
        XCTAssertEqual(sent, ["expectedRevision": 1, "state": "paused"] as NSDictionary)
    }

    /// 놓친 예약이나 멈춘 예약만 있는데 '없다'고 하지 않는다.
    func testScheduleTitleNeverHidesMissedOnes() {
        XCTAssertEqual(AingStageText.scheduleTitle(nil), "예약한 일이 없어요")
        XCTAssertEqual(AingStageText.scheduleTitle(ProjectSchedules(active: 2)), "예약 2건")
        XCTAssertEqual(AingStageText.scheduleTitle(ProjectSchedules(missed: 1)), "놓친 예약 1건")
        XCTAssertEqual(AingStageText.scheduleTitle(ProjectSchedules(active: 2, missed: 1)), "예약 2건 · 놓친 예약 1건")
        XCTAssertEqual(AingStageText.scheduleTitle(ProjectSchedules(revision: 3)), "켜진 예약이 없어요", "멈춘 예약이 남아 있을 수 있다")
    }

    /// 옛 서버: 새 칸은 모두 없고, 틀린 모양이어도 나머지를 읽는다.
    func testNewFieldsAreOptional() throws {
        let old = try decode(Project.self, #"{"id":"p","name":"가"}"#)
        XCTAssertNil(old.schedules); XCTAssertNil(old.hqSecretary)
        XCTAssertNil(try decode(Project.self, #"{"id":"p","schedules":3,"hqSecretary":"x"}"#).schedules)
        let hq = try decode(Project.self, #"{"id":"hq","isHq":true,"schedules":{"active":2,"missed":1,"nextAt":null,"revision":7},"hqSecretary":{"character":"aing"}}"#)
        XCTAssertEqual(hq.schedules, ProjectSchedules(active: 2, missed: 1, revision: 7))
        XCTAssertEqual(hq.hqSecretary, HqSecretary(character: "aing"))
        XCTAssertNil(hq.secretaryMode, "본사는 비서 모드로 읽히지 않는다")
        XCTAssertNil(try decode(ProjectSummary.self, #"{"id":"p"}"#).hqSecretary)
        XCTAssertNil(try decode(Message.self, #"{"id":"m","scheduled":{"title":"id 없음"}}"#).scheduled)
        let flags = try decode(ServerCapabilities.self, #"{"capabilities":{"schedules":true,"ownerAddress":false}}"#).capabilities
        XCTAssertEqual(flags?.schedules, true); XCTAssertEqual(flags?.ownerAddress, false); XCTAssertNil(flags?.hqSecretary)
    }

    /// 부르는 이름은 바꾼 때만 싣고, 비우면 nil 이 아니라 빈 글자를 싣는다.
    @MainActor func testOwnerAddressPatch() throws {
        XCTAssertNil(try decode(Settings.self, "{}").ownerAddress)
        XCTAssertNil(try decode(Settings.self, #"{"ownerAddress":""}"#).ownerAddress)
        var base = Settings(), draft = Settings()
        func patch() throws -> NSDictionary? {
            try JSONSerialization.jsonObject(with: JSONEncoder().encode(AppStore.settingsPatch(base: base, draft: draft))) as? NSDictionary
        }
        XCTAssertEqual(try patch(), [:] as NSDictionary)
        draft.ownerAddress = ""
        XCTAssertEqual(try patch(), [:] as NSDictionary, "처음 값을 비워 둔 것은 바뀐 것이 아니다")
        draft.ownerAddress = "대장"
        XCTAssertEqual(try patch(), ["ownerAddress": "대장"] as NSDictionary)
        base.ownerAddress = "대장"
        XCTAssertEqual(try patch(), [:] as NSDictionary)
        draft.ownerAddress = nil
        XCTAssertEqual(try patch(), ["ownerAddress": ""] as NSDictionary)
    }
}
