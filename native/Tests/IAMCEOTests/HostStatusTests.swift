import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// 0.3.0 '메인 컴퓨터' 상태 카드(GET /api/host, capabilities.hostStatus). 명세: .pumasi/secretary/SPEC-host-status-0.3.0.md
/// 응답은 관대하게 읽고, 옛 서버(hostStatus 없음·404)와 샘플이면 카드가 없으며, 80%·95% 에서 색이 바뀌고,
/// 홈이 보이고 앱이 맨 앞인 동안만 10초마다 읽는다(끊으면 멈추고 다시 붙으면 곧바로 읽는다). 지원 여부는 AppStore 의 기능 조회가 정하고
/// 카드는 따로 묻지 않는다. 주는 서버면 값이 오기 전에도 같은 높이의 자리를 그려, 첫 값이 와도 결재 카드가 움직이지 않는다(실제 홈 창으로 잰다).
/// iPhone 은 카드 대신 한 줄 요약이다.
@MainActor final class HostStatusTests: XCTestCase {
    /// 0.5.0: 서버 Mac 의 인터넷 연결.
    func testLinkNoteShowsOnlyTrouble() throws {
        func note(_ link: String?) throws -> String? {
            let json = #"{"observedAt":"2026-12-29T00:00:00Z","hostName":"Mac""# + (link.map { ",\"link\":\($0)" } ?? "") + "}"
            return HostStatusText.linkNote(try JSONDecoder().decode(HostStatus.self, from: Data(json.utf8)))
        }
        XCTAssertNil(try note(nil), "지켜보지 않는 서버"); XCTAssertNil(try note(#"{"state":"good","kind":"wifi","autoReconnect":true}"#))
        XCTAssertNil(try note(#"{"state":"later","kind":"wifi"}"#)); XCTAssertNil(try note("7"), "틀린 칸 하나로 상태 전체를 버리지 않는다")
        let auto = " · " + String(localized: "자동으로 다시 연결합니다")
        XCTAssertEqual(try note(#"{"state":"bad","kind":"wifi","loss":45,"autoReconnect":true}"#), String(localized: "Wi-Fi 연결이 불안정합니다") + auto)
        XCTAssertEqual(try note(#"{"state":"bad","kind":"wifi","autoReconnect":false}"#), String(localized: "Wi-Fi 연결이 불안정합니다"))
        XCTAssertEqual(try note(#"{"state":"offline","kind":"wired","autoReconnect":true}"#), String(localized: "인터넷에 연결되지 않습니다"), "유선은 다시 연결하지 않는다")
        XCTAssertEqual(try note(#"{"state":"upstream","kind":"wifi","autoReconnect":true}"#), String(localized: "Wi-Fi는 정상이지만 인터넷이 되지 않습니다"))
    }

    func testWifiReconnectIsSavedAlone() throws {
        XCTAssertNil(try JSONDecoder().decode(Settings.self, from: Data("{}".utf8)).wifiReconnect, "옛 서버에는 스위치가 없다")
        var base = try JSONDecoder().decode(Settings.self, from: Data(#"{"wifiReconnect":true}"#.utf8)); XCTAssertEqual(base.wifiReconnect, true)
        let old = base; base.wifiReconnect = false
        XCTAssertNil(AppStore.settingsPatch(base: old, draft: base).wifiReconnect, "설정의 초안에는 싣지 않는다")
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(SettingsPatchRequest(wifiReconnect: false)), as: UTF8.self), #"{"wifiReconnect":false}"#)
    }

    /// 서버 tests/host-status.test.ts 와 같은 모양(이 Mac mini 에서 잰 값에 가깝게, 글은 가짜).
    nonisolated static let json = #"""
    {"observedAt":"2026-12-20T09:52:31.000Z","hostName":"Mac-mini","uptimeSec":273600,
     "cpu":{"usagePct":14.9,"load1":3.21,"load5":2.8,"load15":2.55,"cores":10},
     "memory":{"totalBytes":68719476736,"usedBytes":42305427866,"pressure":"normal","swapUsedBytes":14388000000},
     "disk":{"totalBytes":994662584320,"freeBytes":30500000000,"usedPct":96.9},
     "battery":null,
     "server":{"version":"0.3.0","startedAt":"2026-12-20T08:00:00.000Z","rssMb":182.3,"dbMb":54.1},
     "limits":[
      {"provider":"claude","window":"five_hour","windowMinutes":300,"usedPct":23,"resetsAt":"2026-12-20T12:05:00.000Z","observedAt":"2026-12-20T09:50:00.000Z"},
      {"provider":"claude","window":"seven_day","windowMinutes":10080,"usedPct":41,"resetsAt":"2026-12-23T00:00:00.000Z","observedAt":"2026-12-20T09:50:00.000Z"},
      {"provider":"codex","window":"primary","windowMinutes":300,"usedPct":81,"resetsAt":"2026-12-20T11:00:00.000Z","observedAt":"2026-12-20T09:49:00.000Z"},
      {"provider":"codex","window":"secondary","windowMinutes":10080,"usedPct":96,"resetsAt":"2026-12-24T00:00:00.000Z","observedAt":"2026-12-20T09:49:00.000Z"}],
     "accounts":[{"cli":"claude","loggedIn":true,"plan":"max"},{"cli":"codex","loggedIn":true,"plan":null}]}
    """#
    nonisolated static let now = ISO8601DateFormatter().date(from: "2026-12-20T09:52:40Z")!

    private func decode(_ json: String) throws -> HostStatus {
        try JSONDecoder().decode(HostStatus.self, from: Data(json.utf8))
    }

    // MARK: 응답 해석

    func testDecodesTheServerShapeLeniently() throws {
        let status = try decode(Self.json)
        XCTAssertEqual(status.hostName, "Mac-mini")
        XCTAssertEqual(status.uptimeSec, 273_600)
        XCTAssertEqual(status.cpu, HostCPU(usagePct: 14.9, load1: 3.21, load5: 2.8, load15: 2.55, cores: 10))
        XCTAssertEqual(status.memory.pressure, "normal")
        XCTAssertEqual(try XCTUnwrap(status.memory.usedPct), 61.56, accuracy: 0.01)
        XCTAssertEqual(status.disk, HostDisk(totalBytes: 994_662_584_320, freeBytes: 30_500_000_000, usedPct: 96.9))
        XCTAssertNil(status.battery, "데스크톱은 null")
        XCTAssertEqual(status.server, HostServerInfo(version: "0.3.0", startedAt: "2026-12-20T08:00:00.000Z", rssMb: 182.3, dbMb: 54.1))
        XCTAssertEqual(status.limits.count, 4)
        XCTAssertEqual(status.accounts, [HostAccount(cli: "claude", loggedIn: true, plan: "max"), HostAccount(cli: "codex", loggedIn: true, plan: nil)])

        // 읽지 못한 칸은 그 칸만 비운다. 모르는 칸은 건너뛴다. 0~100 밖은 잘라 낸다.
        let odd = try decode(#"""
        {"observedAt":"x","hostName":7,"uptimeSec":-3,"extra":{"a":1},
         "cpu":{"usagePct":"busy","load1":1.5,"cores":0},
         "memory":{"totalBytes":0,"usedBytes":5,"pressure":"purple","swapUsedBytes":null},
         "disk":{"totalBytes":100,"freeBytes":-1,"usedPct":50},
         "battery":{"percent":120,"charging":"yes","onAC":true},
         "server":"down",
         "limits":[{"provider":"claude"},{"provider":"gemini","window":"Flash","windowMinutes":null,"usedPct":12,"observedAt":"x"}],
         "accounts":[{"loggedIn":true},{"cli":"gemini","loggedIn":"maybe","plan":" "}]}
        """#)
        XCTAssertEqual(odd.hostName, "")
        XCTAssertNil(odd.uptimeSec)
        XCTAssertEqual(odd.cpu, HostCPU(usagePct: nil, load1: 1.5, cores: nil))
        XCTAssertEqual(odd.memory, HostMemory(totalBytes: nil, usedBytes: 5, pressure: nil, swapUsedBytes: nil))
        XCTAssertNil(odd.memory.usedPct)
        XCTAssertNil(odd.disk, "남은 공간이 음수면 디스크 칸을 버린다")
        XCTAssertEqual(odd.battery, HostBattery(percent: 100, charging: false, onAC: true))
        XCTAssertNil(odd.server)
        XCTAssertEqual(odd.limits.map(\.window), ["Flash"])
        XCTAssertEqual(odd.accounts, [HostAccount(cli: "gemini", loggedIn: nil, plan: nil)])
        XCTAssertThrowsError(try decode(#"{"hostName":"Mac-mini"}"#), "observedAt 이 없으면 이 경로의 답이 아니다")
        XCTAssertThrowsError(try decode("[]"))
    }

    func testCapabilityFlagIsOptional() throws {
        let new = try JSONDecoder().decode(ServerCapabilities.self, from: Data(#"{"contractVersion":2,"capabilities":{"realtime":true,"hostStatus":true}}"#.utf8))
        XCTAssertEqual(new.capabilities?.hostStatus, true)
        let old = try JSONDecoder().decode(ServerCapabilities.self, from: Data(#"{"contractVersion":2,"capabilities":{"realtime":true}}"#.utf8))
        XCTAssertNil(old.capabilities?.hostStatus, "옛 서버는 칸이 없다")
    }

    // MARK: 글자와 색

    func testLevelsTurnAt80And95() {
        XCTAssertEqual(HostLevel(pct: nil), .normal)
        XCTAssertEqual(HostLevel(pct: 79.9), .normal)
        XCTAssertEqual(HostLevel(pct: 80), .attention)
        XCTAssertEqual(HostLevel(pct: 94.9), .attention)
        XCTAssertEqual(HostLevel(pct: 95), .danger)
        XCTAssertEqual(HostLevel(pct: 100), .danger)
        XCTAssertNil(HostLevel.normal.tone)
        XCTAssertEqual(HostLevel.attention.tone, .attention, "앱에 있는 상태 색(내 답 기다림)")
        XCTAssertEqual(HostLevel.danger.tone, .danger, "앱에 있는 상태 색(오류)")
        XCTAssertEqual(HostLevel(pressure: "normal"), .normal)
        XCTAssertEqual(HostLevel(pressure: "warn"), .attention)
        XCTAssertEqual(HostLevel(pressure: "critical"), .danger)
        XCTAssertEqual(HostLevel(pressure: nil), .normal)

        // 램은 사용 비율과 압박 가운데 높은 쪽이다.
        var status = HostStatus(observedAt: "x", hostName: "m", memory: HostMemory(totalBytes: 100, usedBytes: 50, pressure: "warn"))
        XCTAssertEqual(HostStatusText.memoryLevel(status), .attention)
        XCTAssertEqual(HostStatusText.memoryDetail(status), "압박 높음")
        status.memory = HostMemory(totalBytes: 100, usedBytes: 96, pressure: "normal")
        XCTAssertEqual(HostStatusText.memoryLevel(status), .danger)
        status.memory.pressure = "critical"
        XCTAssertEqual(HostStatusText.memoryDetail(status), "압박 심각")
    }

    func testTextIsShortAndHonest() throws {
        let status = try decode(Self.json)
        XCTAssertEqual(HostStatusText.hostLine(status), "Mac-mini · 켜진 지 3일 4시간")
        XCTAssertEqual(HostStatusText.cpuDetail(status), "부하 3.21")
        XCTAssertEqual(HostStatusText.memoryDetail(status), "39.4 / 64 GB", "메모리는 Activity Monitor 처럼 1024 단위")
        XCTAssertEqual(HostStatusText.diskDetail(status), "30.5 GB 남음", "저장 공간은 Finder 처럼 1000 단위")
        XCTAssertEqual(HostStatusText.percent(status.disk?.usedPct), "97%")
        XCTAssertEqual(HostStatusText.percent(nil), "—", "읽지 못한 값은 채우지 않는다")
        XCTAssertEqual(HostStatusText.bytes(412_000_000_000), "412 GB")
        XCTAssertEqual(HostStatusText.bytes(1_800_000_000_000), "1.8 TB")
        XCTAssertEqual(HostStatusText.bytes(512), "512 B")
        XCTAssertEqual(HostStatusText.megabytes(182.3), "182 MB")
        XCTAssertEqual(HostStatusText.megabytes(54.1), "54.1 MB")
        XCTAssertEqual(HostStatusText.duration(7_920), "2시간 12분")
        XCTAssertEqual(HostStatusText.duration(7_920, units: 1), "2시간")
        XCTAssertEqual(HostStatusText.duration(20), "1분", "1분이 안 되면 1분")
        XCTAssertEqual(AppLanguage.withOverride(.en) { HostStatusText.duration(273_600) }, "3d 4h")

        // 배터리로 돌 때만 첫 줄에 남은 양을 붙인다.
        var laptop = status
        laptop.battery = HostBattery(percent: 45, charging: false, onAC: false)
        XCTAssertEqual(HostStatusText.hostLine(laptop), "Mac-mini · 켜진 지 3일 4시간 · 배터리 45%")
        XCTAssertEqual(HostStatusText.batteryState(laptop.battery!), "배터리 사용 중")
        laptop.battery = HostBattery(percent: 45, charging: true, onAC: true)
        XCTAssertEqual(HostStatusText.hostLine(laptop), "Mac-mini · 켜진 지 3일 4시간")
        XCTAssertEqual(HostStatusText.batteryState(laptop.battery!), "충전 중")

        // 초기화까지 남은 시간: 카드는 한 단위, 자세히는 시각과 두 단위.
        let codex = status.limits[2]
        XCTAssertEqual(HostStatusText.resetText(codex, long: false, now: Self.now), "1시간 뒤")
        XCTAssertEqual(HostStatusText.resetText(codex, long: true, now: Self.now), "1시간 뒤 초기화")
        let hint = try XCTUnwrap(HostStatusText.resetHint(codex, now: Self.now))
        XCTAssertTrue(hint.hasSuffix("초기화 · 1시간 7분 뒤"), hint)
        var past = codex
        past.resetsAt = "2026-12-20T09:00:00.000Z"
        XCTAssertNil(HostStatusText.resetText(past, long: true, now: Self.now), "지난 초기화 시각은 보이지 않는다")
        XCTAssertNil(HostStatusText.resetHint(past, now: Self.now))
    }

    /// 한도 줄을 누르면 보이는 정확한 시각. 이 기기의 시간대로 오늘·내일과 하루의 때를 가른다.
    func testExactResetTimeReadsLikeSpeech() throws {
        let calendar = Calendar.current
        func at(_ day: Int, _ hour: Int, _ minute: Int = 0, month: Int = 12) throws -> Date {
            try XCTUnwrap(calendar.date(from: DateComponents(year: 2026, month: month, day: day, hour: hour, minute: minute)))
        }
        let now = try at(26, 10)
        func moments(_ date: Date, now: Date) -> [String] {
            HostStatusText.resetMoments(UsageLimitWindow(provider: "claude", window: "seven_day", windowMinutes: 10_080, usedPct: 10, resetsAt: ISO8601DateFormatter().string(from: date)), now: now)
        }
        XCTAssertEqual(moments(try at(28, 12), now: now), ["12월 28일(월) 낮 12:00 초기화", "28일(월) 낮 12:00 초기화", "12월 28일(월) 낮 12:00", "28일(월) 낮 12:00"])
        XCTAssertEqual(moments(try at(26, 21, 33), now: now), ["오늘 밤 9:33 초기화", "오늘 밤 9:33"])
        for (hour, text) in [(0, "새벽 0:05"), (5, "새벽 5:05"), (8, "아침 8:05"), (11, "오전 11:05"), (12, "낮 12:05"), (17, "오후 5:05"), (18, "저녁 6:05"), (23, "밤 11:05")] {
            XCTAssertEqual(moments(try at(27, hour, 5), now: now).last, "내일 \(text)")
        }
        XCTAssertEqual(moments(try at(27, 0, 5), now: try at(26, 23, 50)).last, "내일 새벽 0:05", "15분 뒤라도 날이 바뀌면 내일")
        XCTAssertEqual(moments(try at(28, 15, month: 11), now: try at(20, 9, month: 10)), ["11월 28일(토) 오후 3:00 초기화", "11월 28일(토) 오후 3:00"], "먼 날은 달을 빼지 않는다")
        XCTAssertEqual(moments(try at(26, 9), now: now), [], "지난 시각")
        XCTAssertEqual(HostStatusText.resetMoments(UsageLimitWindow(provider: "claude", window: "five_hour", windowMinutes: 300, usedPct: 10), now: now), [], "모르는 시각")
        try AppLanguage.withOverride(.en) {
            XCTAssertTrue(try XCTUnwrap(moments(try at(28, 12), now: now).last).hasPrefix("Mon"))
            XCTAssertTrue(try XCTUnwrap(moments(try at(26, 21, 33), now: now).last).hasPrefix("Tonight 9:33"))
            XCTAssertTrue(try XCTUnwrap(moments(try at(26, 21, 33), now: now).first).hasPrefix("tonight 9:33"), "문장 가운데에서는 소문자(시험에는 번역 표가 없어 뒤는 한국어다)")
            XCTAssertTrue(try XCTUnwrap(moments(try at(29, 12), now: now).first).hasPrefix("Tue"), "요일은 소문자로 바꾸지 않는다")
            let far = moments(try at(2, 12, month: 12), now: now.addingTimeInterval(-30 * 86_400)).last
            XCTAssertTrue(try XCTUnwrap(far).hasPrefix("Dec 2"), "엿새 뒤부터는 요일만 적지 않는다: \(far ?? "")")
        }
    }

    /// 눌러서 글이 바뀌어도 자리의 크기가 같다.
    func testTheResetLineKeepsItsSizeWhenPressed() {
        let window = UsageLimitWindow(provider: "claude", window: "seven_day", windowMinutes: 10_080, usedPct: 63, resetsAt: ISO8601DateFormatter().string(from: Self.now.addingTimeInterval(200_000)))
        func size(_ exact: Bool, _ width: CGFloat, _ alignment: Alignment) -> CGSize {
            let view = LimitResetText(window: window, long: true, exact: exact, alignment: alignment, spill: 12, now: Self.now).font(CEFont.meta)
            #if os(macOS)
            return NSHostingController(rootView: view).sizeThatFits(in: CGSize(width: width, height: 400))
            #else
            return UIHostingController(rootView: view).sizeThatFits(in: CGSize(width: width, height: 400))
            #endif
        }
        for width in [109, 136, 160, 330] as [CGFloat] {
            for alignment in [Alignment.leading, .trailing] { XCTAssertEqual(size(true, width, alignment), size(false, width, alignment), "폭 \(width)") }
        }
    }

    /// 30~59초 묵은 값도 '방금 기준'이 아니라 받은 시각으로 적는다(카드 머리·iPhone 요약 같은 글).
    func testStaleTextUsesTheClockTime() throws {
        let received = Self.now
        let text = HostStatusText.staleText(received, now: received.addingTimeInterval(45))
        XCTAssertEqual(text, "\(koTime(received)) 기준")
        XCTAssertFalse(text.contains("방금"), text)
        XCTAssertEqual(HostStatusText.staleText(received, now: received.addingTimeInterval(59)), text, "1분이 안 되어도 시각")
        // 오늘이 아니면 날짜도 붙인다.
        let older = HostStatusText.staleText(received, now: received.addingTimeInterval(86_400 * 2))
        XCTAssertTrue(older.hasSuffix("\(koTime(received)) 기준"), older)
        XCTAssertTrue(older.contains("월"), older)
        XCTAssertNil(HostStatusPanel().staleSince(now: Date().addingTimeInterval(3_600)), "받은 값이 없으면 없음")
    }

    /// 머리의 조용한 글: 값이 있으면 묵었을 때만 '…기준'. 값이 오기 전의 자리면 오지 않는 까닭을 앱에 있는 문구로 적는다
    /// (연결 끊김 · 확인하지 못함). 처음 읽는 중이면 없다('—' 만).
    func testNoteExplainsWhyThePlaceholderStaysEmpty() {
        let received = Self.now, later = Self.now.addingTimeInterval(45)
        func note(value: Bool = false, stale: Date? = nil, failed: Bool = false, offline: Bool = false) -> String? {
            HostStatusText.note(hasValue: value, staleSince: stale, failed: failed, offline: offline, now: later)
        }
        XCTAssertNil(note(), "처음 읽는 중이면 '—' 만")
        XCTAssertEqual(note(failed: true), "확인하지 못함", "/api/host 가 404 아닌 실패를 이어 낼 때")
        XCTAssertEqual(note(offline: true), "연결 끊김", "기기 기억은 있는데 서버에 닿지 못할 때")
        XCTAssertEqual(note(failed: true, offline: true), "연결 끊김", "끊겼으면 끊김이 먼저")
        XCTAssertNil(note(value: true, failed: true, offline: true), "값이 있으면 묵기 전까지 글이 없다")
        XCTAssertEqual(note(value: true, stale: received, offline: true), HostStatusText.staleText(received, now: later))

        func offline(_ connection: ConnectionStatus, shows: Bool = false, issue: Bool = false) -> Bool {
            HostStatusText.offline(connection, showsOffline: shows, connectionIssue: issue)
        }
        XCTAssertTrue(offline(.failed), "밖에서 앱을 켰거나 서버가 꺼져 붙지 못함")
        XCTAssertTrue(offline(.disconnected, shows: true), "붙은 뒤 끊김")
        XCTAssertFalse(offline(.disconnected), "앱을 켠 직후(아직 붙기 전)")
        XCTAssertFalse(offline(.connecting), "처음 붙는 중")
        XCTAssertTrue(offline(.connecting, issue: true), "자동 재시도로 다시 붙는 중에는 앞선 실패를 둔다(글이 깜빡이지 않게)")
        XCTAssertFalse(offline(.connected, shows: true, issue: true))
        XCTAssertFalse(offline(.demo))
    }

    /// iPhone 한 줄 요약의 한도 하나: 80% 를 넘은 것이 있으면 그것(가장 많이 쓴 것), 없으면 가장 많이 쓴 것. 로그아웃된 CLI 는 뺀다.
    func testSummaryPicksOneLimit() throws {
        var status = try decode(Self.json)
        XCTAssertEqual(HostStatusText.summaryLimit(status, now: Self.now)?.id, "codex.secondary", "96% 가 가장 높다")
        status.limits = status.limits.map { var window = $0; window.usedPct = min(window.usedPct, 50); return window }
        status.limits[1].usedPct = 70
        XCTAssertEqual(HostStatusText.summaryLimit(status, now: Self.now)?.id, "claude.seven_day", "80% 를 넘은 것이 없으면 가장 많이 쓴 것")
        status.limits[0].usedPct = 70
        XCTAssertEqual(HostStatusText.summaryLimit(status, now: Self.now)?.id, "claude.five_hour", "같으면 카드 차례에서 앞의 것")
        status.limits[3].usedPct = 85
        status.accounts = [HostAccount(cli: "claude", loggedIn: true), HostAccount(cli: "codex", loggedIn: false)]
        XCTAssertEqual(HostStatusText.summaryLimit(status, now: Self.now)?.id, "claude.five_hour", "로그아웃된 CLI 의 한도는 싣지 않는다")
        status.limits = []
        XCTAssertNil(HostStatusText.summaryLimit(status, now: Self.now))
    }

    // MARK: 한도 줄

    func testEachSignedInCLIShowsItsKeyWindows() throws {
        var status = try decode(Self.json)
        var rows = HostStatusText.limitRows(status, now: Self.now)
        XCTAssertEqual(rows.map(\.cli), ["claude", "codex"])
        XCTAssertEqual(rows[0].windows.map(\.window), ["five_hour", "seven_day"], "Claude 는 5시간과 주간, 짧은 창부터")
        XCTAssertEqual(rows[1].windows.map(\.window), ["primary", "secondary"], "Codex 는 primary·secondary")

        // 모델별 주간 한도가 더 차 있으면 그것이 주간 자리에 온다(막히는 쪽). 이름을 모르는 창은 뺀다.
        status.limits += [
            UsageLimitWindow(provider: "claude", window: "seven_day_opus", windowMinutes: 10_080, usedPct: 88),
            UsageLimitWindow(provider: "claude", window: "odd", windowMinutes: nil, usedPct: 99),
            UsageLimitWindow(provider: "gemini", window: "gemini-weekly", windowMinutes: nil, usedPct: 12),
            UsageLimitWindow(provider: "gemini", window: "gemini-5h", windowMinutes: nil, usedPct: 64),
            UsageLimitWindow(provider: "gemini", window: "3p-weekly", windowMinutes: nil, usedPct: 97),
            UsageLimitWindow(provider: "gemini", window: "gemini-argon-wtu-weekly", windowMinutes: nil, usedPct: 98),
            UsageLimitWindow(provider: "gemini", window: "Gemini 5 Pro", windowMinutes: nil, usedPct: 99),
        ]
        rows = HostStatusText.limitRows(status, now: Self.now)
        XCTAssertEqual(rows.map(\.cli), ["claude", "codex", "gemini"])
        XCTAssertEqual(rows[0].windows.map(\.window), ["five_hour", "seven_day_opus"])
        XCTAssertEqual(rows[2].windows.map(\.window), ["gemini-5h", "gemini-weekly"], "Gemini 도 5시간과 주간이다. 따로 세는 모델과 모르는 묶음은 요약에 없다")
        XCTAssertEqual(rows[2].windows.map(UsageText.windowLabel), ["5시간", "주간"])
        XCTAssertEqual(HostStatusText.allWindows(status).map(\.id), [
            "claude.five_hour", "claude.seven_day", "claude.seven_day_opus", "codex.primary", "codex.secondary",
            "gemini.gemini-5h", "gemini.gemini-weekly", "gemini.Gemini 5 Pro", "gemini.3p-weekly", "gemini.gemini-argon-wtu-weekly",
        ], "자세히는 모든 창(이름을 모르는 창만 뺀다)")
        XCTAssertEqual(HostStatusText.windowTitle(status.limits[4]), "Claude 주간 Opus")
        XCTAssertEqual(status.limits[6...8].map(HostStatusText.windowTitle), ["Gemini 주간", "Gemini 5시간", "Antigravity Claude·GPT 주간"])
        XCTAssertEqual(HostStatusText.windowTitle(status.limits[9]), "Gemini 4 Argon 주간")

        // 로그인 안 됨으로 확인된 CLI 는 한도가 남아 있어도 뺀다. 계정을 아직 못 읽었으면(목록에 없음) 한도가 있는 CLI 를 보인다.
        status.accounts = [HostAccount(cli: "claude", loggedIn: false), HostAccount(cli: "codex", loggedIn: nil)]
        XCTAssertEqual(HostStatusText.limitRows(status, now: Self.now).map(\.cli), ["codex", "gemini"])
        status.accounts = []
        XCTAssertEqual(HostStatusText.limitRows(status, now: Self.now).map(\.cli), ["claude", "codex", "gemini"])
        status.limits = []
        XCTAssertEqual(HostStatusText.limitRows(status, now: Self.now), [], "한도가 없으면 줄이 없다")
    }

    /// 주간 한도가 초기화되는 순간에도 두 창이 같은 자리에 남는다. 지난 사용률은 지금 값처럼 보이지 않는다.
    func testAWindowStaysInPlaceWhenItResets() throws {
        let week = UsageLimitWindow(provider: "gemini", window: "gemini-weekly", windowMinutes: nil, usedPct: 96.1, resetsAt: "2026-12-20T10:00:00.000Z", observedAt: "2026-12-20T09:50:00.000Z")
        let five = UsageLimitWindow(provider: "gemini", window: "gemini-5h", windowMinutes: nil, usedPct: 9.8, resetsAt: "2026-12-20T13:00:00.000Z", observedAt: "2026-12-20T09:50:00.000Z")
        let status = HostStatus(observedAt: "x", hostName: "m", limits: [week, five])
        let after = Self.now.addingTimeInterval(600)
        for now in [Self.now, after] {
            XCTAssertEqual(HostStatusText.limitRows(status, now: now).first?.windows, [five, week], "많이 쓴 창이 바뀌어도 차례가 같다")
        }
        XCTAssertEqual(HostStatusText.summaryLimit(status, now: Self.now), week)
        XCTAssertEqual(HostStatusText.summaryLimit(status, now: after), five, "초기화된 96% 로 경고하지 않는다")
        XCTAssertEqual(UsageText.used(week, now: Self.now), "96%")
        XCTAssertEqual(UsageText.used(week, now: after), "초기화됨")
        XCTAssertNil(week.used(at: after))
        XCTAssertEqual(HostStatusText.limitHint(week, now: after), UsageText.resetNote)
        XCTAssertTrue(HostStatusText.accessibilitySummary(status, now: after).contains("주간 초기화됨"))
        XCTAssertFalse(HostStatusText.accessibilitySummary(status, now: after).contains("96%"))
        XCTAssertNil(HostStatusText.summaryLimit(HostStatus(observedAt: "x", hostName: "m", limits: [week]), now: after))

        // 같은 길이의 창 가운데 아직 지금 것인 창이 먼저다.
        let opus = UsageLimitWindow(provider: "claude", window: "seven_day_opus", windowMinutes: 10_080, usedPct: 90, resetsAt: "2026-12-20T09:00:00.000Z")
        let all = UsageLimitWindow(provider: "claude", window: "seven_day", windowMinutes: 10_080, usedPct: 3, resetsAt: "2026-12-24T09:00:00.000Z")
        XCTAssertEqual(HostStatusText.keyWindows(.claude, [opus, all], now: Self.now), [all])
        XCTAssertEqual(HostStatusText.keyWindows(.claude, [all], now: Self.now).count, 1, "없는 5시간 한도를 만들지 않는다")
    }

    /// 5분 넘게 새로 읽지 못한 값에는 언제 것인지 붙는다. 초기화된 창의 시각은 셈하지 않는다.
    func testOldLimitsSayWhenTheyWereRead() throws {
        func window(_ name: String, seen: String, resets: String = "2026-12-21T00:00:00.000Z") -> UsageLimitWindow {
            UsageLimitWindow(provider: "gemini", window: name, windowMinutes: nil, usedPct: 10, resetsAt: resets, observedAt: seen)
        }
        let fresh = window("gemini-5h", seen: "2026-12-20T09:30:00.000Z"), old = window("gemini-weekly", seen: "2026-12-20T07:50:00.000Z")
        let read = try XCTUnwrap(parseISODate(fresh.observedAt))
        XCTAssertNil(HostStatusText.limitAge([fresh], now: read.addingTimeInterval(300))); XCTAssertEqual(HostStatusText.limitAge([fresh], now: read.addingTimeInterval(361)), "6분 전")
        XCTAssertNil(HostStatusText.limitHint(window("gemini-5h", seen: fresh.observedAt), now: read)?.range(of: "기준"), "새 값에는 붙지 않는다")
        XCTAssertEqual(HostStatusText.limitAge([fresh, old], now: Self.now), "2시간 전"); XCTAssertEqual(HostStatusText.limitAsOf([fresh, old], now: Self.now), "2시간 전 기준")
        XCTAssertTrue(HostStatusText.limitHint(old, now: Self.now)?.hasSuffix(" · 2시간 전 기준") == true)
        // 주간 창은 이미 초기화됐으니, 두 시간 전이 아니라 5시간 창을 읽은 때로 셈한다.
        XCTAssertEqual(HostStatusText.limitAge([fresh, window("gemini-weekly", seen: "2026-12-20T07:50:00.000Z", resets: "2026-12-20T09:00:00.000Z")], now: Self.now), "22분 전")
    }

    /// 새 서버는 초기화된 창까지 limitWindows 로 준다. 그 칸이 없는 옛 서버면 limits 를 쓴다.
    func testLimitWindowsReplaceLimitsWhenTheServerSendsThem() throws {
        let row = #"{"provider":"gemini","window":"gemini-5h","windowMinutes":null,"usedPct":9.8,"resetsAt":null,"observedAt":"x"}"#
        let past = #"{"provider":"gemini","window":"gemini-weekly","windowMinutes":null,"usedPct":96.1,"resetsAt":"2026-12-20T09:00:00.000Z","observedAt":"x"}"#
        XCTAssertEqual(try decode("{\"observedAt\":\"x\",\"limits\":[\(row)],\"limitWindows\":[\(row),\(past)]}").limits.map(\.window), ["gemini-5h", "gemini-weekly"])
        XCTAssertEqual(try decode("{\"observedAt\":\"x\",\"limits\":[\(row)]}").limits.map(\.window), ["gemini-5h"])
        XCTAssertEqual(try decode("{\"observedAt\":\"x\",\"limits\":[\(row)],\"limitWindows\":[]}").limits, [], "빈 목록도 새 서버의 답이다")
    }

    // MARK: 읽기: 옛 서버·샘플·멈춤과 다시 시작

    /// /api/capabilities 와 /api/host 를 세는 가짜 서버.
    private final class HostServer: @unchecked Sendable {
        private let lock = NSLock()
        private var counts: [String: Int] = [:]
        private var reply: IsolatedTestHTTPReply
        let capabilities: String
        /// 시험 도중 바꿀 수 있다(잠금 안에서 읽고 쓴다).
        var hostReply: IsolatedTestHTTPReply {
            get { lock.withLock { reply } }
            set { lock.withLock { reply = newValue } }
        }
        init(capabilities: String, hostReply: IsolatedTestHTTPReply = IsolatedTestHTTPReply(data: Data(HostStatusTests.json.utf8))) {
            self.capabilities = capabilities; self.reply = hostReply
        }
        func count(_ path: String) -> Int { lock.withLock { counts[path] ?? 0 } }
        func handle(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
            let path = request.url?.path ?? ""
            lock.withLock { counts[path, default: 0] += 1 }
            switch path {
            case "/api/capabilities":
                return capabilities.isEmpty ? IsolatedTestHTTPReply(status: 404) : IsolatedTestHTTPReply(data: Data(capabilities.utf8))
            case "/api/host": return hostReply
            default: return IsolatedTestHTTPReply(status: 404)
            }
        }
    }

    /// 지원은 AppStore 가 기능 조회 때 정한다(serverHostStatus). 지난번에 값을 받은 서버는 기기에 기억해, 다음 연결(앱을 다시 켠 때)에는
    /// 조회 전에도 자리를 그린다. 조회가 '없음'이면 기억을 지운다. 나가면 지운다.
    func testStoreOwnsTheCapabilityAndRemembersTheServer() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "iamceo.host-status.\(UUID().uuidString)"))
        let server = HomeServer(capabilities: #"{"capabilities":{"hostStatus":true}}"#)
        let network = try IsolatedTestNetwork(handler: server.handle)
        let store = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        XCTAssertNil(store.hostStatusSupported, "연결 전·기억 없음")
        await store.connect()
        XCTAssertEqual(store.serverHostStatus, true)
        XCTAssertEqual(store.hostStatusSupported, true)
        XCTAssertEqual(server.count("/api/capabilities"), 1, "가게가 한 번만 묻는다")
        XCTAssertEqual(server.count("/api/host"), 0, "화면이 없으면 읽지 않는다")
        store.rememberHostStatus(limitCLIs: ["claude", "codex"])
        XCTAssertEqual(store.rememberedHostStatus(), ["claude", "codex"])
        store.setForeground(false)

        // 다시 켠 앱(같은 기기 저장소, 아직 연결 전): 이 서버는 자리를 그린다. 다른 주소면 모른다.
        let later = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults)
        later.endpoint = network.endpoint.url.absoluteString; later.accessCode = "fixture-only"
        XCTAssertNil(later.serverHostStatus)
        XCTAssertEqual(later.hostStatusSupported, true, "지난번에 값을 받은 서버")
        later.endpoint = "http://100.64.0.9:7878"
        XCTAssertNil(later.hostStatusSupported)
        XCTAssertNil(later.rememberedHostStatus())

        // 같은 주소가 되돌린 옛 서버가 되면: 조회가 '없음'이라 하고 기억을 지운다.
        server.capabilities = #"{"capabilities":{}}"#
        later.endpoint = network.endpoint.url.absoluteString
        await later.connect()
        XCTAssertEqual(later.serverHostStatus, false)
        XCTAssertEqual(later.hostStatusSupported, false)
        XCTAssertNil(later.rememberedHostStatus(), "옛 서버면 기억을 지운다")
        later.setForeground(false)

        // 아주 옛 서버(/api/capabilities 가 404)는 기능이 없는 서버다(카드 없음).
        server.capabilities = ""
        let oldest = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults)
        oldest.endpoint = network.endpoint.url.absoluteString; oldest.accessCode = "fixture-only"
        await oldest.connect()
        XCTAssertEqual(oldest.serverHostStatus, false)
        oldest.setForeground(false)

        // 기능 조회가 실패하면(500) 모르는 채로 둔다(기억이 없으면 카드 없음).
        server.capabilities = "fail"
        let unknown = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults)
        unknown.endpoint = network.endpoint.url.absoluteString; unknown.accessCode = "fixture-only"
        await unknown.connect()
        XCTAssertNil(unknown.serverHostStatus)
        XCTAssertNil(unknown.hostStatusSupported)
        unknown.setForeground(false)

        // 나가면 기억도 지운다.
        store.rememberHostStatus(limitCLIs: [])
        XCTAssertEqual(store.rememberedHostStatus(), [])
        store.disconnect()
        XCTAssertNil(defaults.stringArray(forKey: AppStore.hostStatusMemoryKey))
        XCTAssertNil(store.serverHostStatus)
        await network.close()
    }

    func testPanelNeverProbesAndHidesForOldServersAndSamples() async throws {
        // 패널은 /api/capabilities 를 부르지 않는다(가게의 값을 받는다).
        let server = HostServer(capabilities: #"{"capabilities":{"hostStatus":true}}"#)
        let network = try IsolatedTestNetwork(handler: server.handle)
        let panel = HostStatusPanel(pause: { _ in throw CancellationError() })
        XCTAssertFalse(panel.showsCard(supported: nil, isDemo: false), "모르면 카드 없음")
        XCTAssertFalse(panel.showsCard(supported: false, isDemo: false), "옛 서버")
        XCTAssertTrue(panel.showsCard(supported: true, isDemo: false), "주는 서버면 값이 오기 전에도 자리를 그린다")
        XCTAssertNil(panel.visibleStatus(supported: true, isDemo: false), "자리에는 값이 없다")
        XCTAssertFalse(panel.showsCard(supported: true, isDemo: true), "샘플은 그리지 않는다")
        await panel.run(network.makeAPIClient(), active: true)
        XCTAssertEqual(server.count("/api/capabilities"), 0)
        XCTAssertEqual(server.count("/api/host"), 1)
        XCTAssertEqual(panel.visibleStatus(supported: true, isDemo: false)?.hostName, "Mac-mini")
        XCTAssertNil(panel.visibleStatus(supported: true, isDemo: true))
        XCTAssertNil(panel.visibleStatus(supported: false, isDemo: false))
        // 받은 값이 없으면 자세히 보기를 열지 않는다(빈 자리를 눌러도 빈 시트가 뜨지 않게).
        let empty = HostStatusPanel()
        empty.openDetail()
        XCTAssertFalse(empty.detailOpen)
        panel.openDetail()
        XCTAssertTrue(panel.detailOpen)
        await network.close()

        // 알린 뒤 되돌린 서버(404): 그 연결에서는 카드를 거두고 더 읽지 않는다.
        let old = HostServer(capabilities: #"{"capabilities":{"hostStatus":true}}"#, hostReply: IsolatedTestHTTPReply(status: 404))
        let oldNetwork = try IsolatedTestNetwork(handler: old.handle)
        let refused = HostStatusPanel(pause: { _ in XCTFail("404 면 더 읽지 않는다") })
        let api = oldNetwork.makeAPIClient()
        await refused.run(api, active: true)
        XCTAssertTrue(refused.refused)
        XCTAssertEqual(old.count("/api/host"), 1)
        XCTAssertFalse(refused.showsCard(supported: true, isDemo: false))
        XCTAssertNil(refused.status)
        await refused.run(api, active: true)
        XCTAssertEqual(old.count("/api/host"), 1, "같은 연결에서는 다시 묻지 않는다")
        // 새 연결(서버를 올림)이면 거절 표시를 풀고 다시 읽는다.
        refused.attach(oldNetwork.makeAPIClient())
        XCTAssertFalse(refused.refused, "새 연결이면 거절 표시를 푼다")
        XCTAssertTrue(refused.showsCard(supported: true, isDemo: false))
        await oldNetwork.close()
    }

    /// 읽는 조건: 서버가 주고, 홈 탭이 보이고, 앱이 맨 앞(scenePhase .active)이고, 연결된 동안. Mac 도 inactive(다른 앱이 앞)면 읽지 않는다.
    func testReadsOnlyWhileTheAppIsFrontmost() {
        func reads(demo: Bool = false, supported: Bool? = true, tab: Bool = true, phase: ScenePhase = .active,
                   connected: Bool = true, cover: Bool = false) -> Bool {
            HostStatusPolling.reads(demo: demo, supported: supported, tabVisible: tab, phase: phase, connected: connected, settingsCover: cover)
        }
        XCTAssertTrue(reads())
        XCTAssertFalse(reads(phase: .inactive), "Mac 에서도 앱이 맨 앞이 아니면 멈춘다")
        XCTAssertFalse(reads(phase: .background))
        XCTAssertFalse(reads(supported: nil))
        XCTAssertFalse(reads(supported: false))
        XCTAssertFalse(reads(tab: false), "홈 탭이 아니면")
        XCTAssertFalse(reads(connected: false))
        XCTAssertFalse(reads(cover: true), "iPhone 의 설정 시트가 홈을 덮으면")
        XCTAssertFalse(reads(demo: true))
        // 값이 하나도 없으면 맨 앞이 아니어도(inactive) 한 번은 읽는다. 뒤(background)는 여전히 읽지 않는다.
        XCTAssertTrue(HostStatusPolling.reads(demo: false, supported: true, tabVisible: true, phase: .inactive, connected: true, settingsCover: false, hasValue: false))
        XCTAssertFalse(HostStatusPolling.reads(demo: false, supported: true, tabVisible: true, phase: .background, connected: true, settingsCover: false, hasValue: false))
    }

    /// 한도 이름에 제공자 이름이 겹치지 않는다(Gemini 묶음 이름이 이미 'Gemini …' 일 때).
    func testLimitNameDoesNotRepeatTheProvider() {
        let gemini = UsageLimitWindow(provider: "gemini", window: "Gemini 3.5 Pro", windowMinutes: nil, usedPct: 64)
        XCTAssertEqual(HostStatusSummaryView.limitName(gemini, provider: "Gemini"), "Gemini 3.5 Pro")
        let lower = UsageLimitWindow(provider: "gemini", window: "gemini-5h", windowMinutes: nil, usedPct: 10)
        XCTAssertFalse(HostStatusSummaryView.limitName(lower, provider: "Gemini").lowercased().hasPrefix("gemini gemini"))
        let codex = UsageLimitWindow(provider: "codex", window: "secondary", windowMinutes: 10080, usedPct: 96)
        XCTAssertTrue(HostStatusSummaryView.limitName(codex, provider: "Codex").hasPrefix("Codex "))
    }

    func testReadsEveryTenSecondsOnlyWhileActiveAndResumesAtOnce() async throws {
        let server = HostServer(capabilities: #"{"capabilities":{"hostStatus":true}}"#)
        let network = try IsolatedTestNetwork(handler: server.handle)
        let api = network.makeAPIClient()
        let pause = ManualPause()
        let panel = HostStatusPanel(pause: { try await pause.pause($0) })

        // 앞에 없으면(홈이 안 보임·뒤로 감) 아무것도 보내지 않는다.
        await panel.run(api, active: false)
        XCTAssertEqual(server.count("/api/capabilities") + server.count("/api/host"), 0)

        // 보이면 곧바로 읽은 뒤 10초를 기다린다.
        var task = Task { await panel.run(api, active: true) }
        await pollUntil("첫 읽기 뒤 기다림") { pause.waiting == 1 }
        XCTAssertEqual(server.count("/api/host"), 1)
        XCTAssertEqual(pause.requested, [.seconds(10)])
        XCTAssertEqual(panel.visibleStatus(supported: true, isDemo: false)?.hostName, "Mac-mini")
        XCTAssertNotNil(panel.receivedAt)
        XCTAssertNil(panel.staleSince(now: Date()))
        XCTAssertNotNil(panel.staleSince(now: Date().addingTimeInterval(31)), "30초 넘게 못 받으면 머리에 '…기준'")
        pause.fire()
        await pollUntil("두 번째 읽기") { server.count("/api/host") == 2 && pause.waiting == 1 }

        // 화면을 떠나거나 앱이 뒤로 가면(.task 취소) 멈춘다. 기다리던 차례가 와도 더 읽지 않는다.
        task.cancel()
        await task.value
        XCTAssertEqual(pause.waiting, 0)
        pause.fire()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(server.count("/api/host"), 2)
        XCTAssertNotNil(panel.status, "멈춰도 마지막 값은 둔다")

        // 다시 앞으로 오면 기다리지 않고 곧바로 읽는다.
        task = Task { await panel.run(api, active: true) }
        await pollUntil("다시 시작") { server.count("/api/host") == 3 && pause.waiting == 1 }
        XCTAssertEqual(server.count("/api/capabilities"), 0, "지원은 패널이 묻지 않는다")

        // 읽기가 실패해도 값은 그대로 두고 다음 차례에 다시 읽는다.
        server.hostReply = IsolatedTestHTTPReply(status: 500, data: Data(#"{"error":"fixture"}"#.utf8))
        pause.fire()
        await pollUntil("실패한 읽기") { server.count("/api/host") == 4 && pause.waiting == 1 }
        XCTAssertTrue(panel.failed)
        XCTAssertEqual(panel.status?.hostName, "Mac-mini")
        task.cancel()
        await task.value

        // 연결이 잠시 없는 동안(nil)과 같은 주소로 다시 붙은 새 연결은 마지막 값을 둔다(빈 자리로 깜빡이지 않게).
        panel.attach(nil)
        XCTAssertEqual(panel.status?.hostName, "Mac-mini")
        panel.attach(network.makeAPIClient())
        XCTAssertEqual(panel.status?.hostName, "Mac-mini")
        XCTAssertFalse(panel.failed, "새 연결이면 실패 표시를 푼다")

        // 다른 서버로 바뀌면 앞 서버의 값을 지운다.
        let other = try IsolatedTestNetwork(handler: HostServer(capabilities: "").handle)
        panel.detailOpen = true
        panel.attach(other.makeAPIClient())
        XCTAssertNil(panel.status)
        XCTAssertNil(panel.receivedAt)
        XCTAssertFalse(panel.detailOpen)
        await network.close(); await other.close()
    }

    // MARK: 화면

    #if os(macOS)
    /// 창 크기와 카드 위끝의 한도(내용 칸 위 여백 12. iPhone 은 상태 막대 자리가 더해진다).
    private static let homeSize = CGSize(width: 1000, height: 900), homeTop: CGFloat = 40
    #else
    private static let homeSize = CGSize(width: 390, height: 844), homeTop: CGFloat = 100
    /// iPhone 의 첫 화면 아래 끝(탭 막대와 홈 표시 자리 83 을 뺀다).
    private static let firstScreenBottom: CGFloat = 844 - 83
    #endif

    /// 가짜 서버에 붙은 실제 AppStore. `defaults` 를 주면 기기 저장소(카드 자리 기억)를 쓴다.
    private func connectedStore(_ network: IsolatedTestNetwork, defaults: UserDefaults? = nil) async throws -> AppStore {
        let store = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        await store.connect()
        XCTAssertNotNil(store.state, "가짜 서버의 프로젝트")
        return store
    }

    private func home(_ store: AppStore, panel: HostStatusPanel? = nil) -> some View {
        HomeView(host: panel).environment(store).environment(Router())
            .environment(\.scenePhase, .active).environment(\.ceWide, isMac)
    }

    /// 실제 홈 화면(가짜 서버에 붙은 AppStore)을 창에 띄운다. 서버가 hostStatus 를 알리면 맨 위에 카드가 그려진다:
    /// Mac 은 계기 셋이 한 줄, 한도 줄이 카드 안. iPhone 은 한 줄 요약(누르면 자세히). 옛 서버면 카드가 없고 /api/host 도 부르지 않는다.
    /// 받은 값의 한도 줄은 기기에 남는다(다음 연결의 자리).
    func testRealHomeDrawsTheCardOnlyForAServerThatHasIt() async throws {
        let size = Self.homeSize, top = Self.homeTop
        for supported in [true, false] {
            let defaults = try XCTUnwrap(UserDefaults(suiteName: "iamceo.host-home.\(UUID().uuidString)"))
            let server = HomeServer(capabilities: supported ? #"{"capabilities":{"hostStatus":true}}"# : #"{"capabilities":{}}"#)
            let network = try IsolatedTestNetwork(handler: server.handle)
            let store = try await connectedStore(network, defaults: defaults)
            XCTAssertEqual(store.serverHostStatus, supported)
            let screen = home(store)
            if supported {
                #if os(macOS)
                let ids = ["host.card", "host.value", "host.line", "host.gauge.cpu", "host.gauge.memory", "host.gauge.disk", "host.limit.claude", "host.limit.codex"]
                #else
                let ids = ["host.card", "host.value", "host.summary", "host.summary.limit"]
                #endif
                let frames = try await probeFrames(screen, size: size, waitFor: ids)
                let card = try XCTUnwrap(frames["host.card"])
                XCTAssertLessThan(card.minY, top, "홈 맨 위 카드")
                for id in ids.dropFirst() {
                    let frame = try XCTUnwrap(frames[id], id)
                    XCTAssertGreaterThan(frame.width, 0, id)
                    XCTAssertGreaterThanOrEqual(frame.minX, card.minX, id)
                    XCTAssertLessThanOrEqual(frame.maxX, card.maxX + 0.5, "\(id) 가 카드 밖으로 넘치지 않는다")
                    XCTAssertLessThanOrEqual(frame.maxY, card.maxY + 0.5, id)
                }
                #if os(macOS)
                let cpu = try XCTUnwrap(frames["host.gauge.cpu"]), memory = try XCTUnwrap(frames["host.gauge.memory"])
                let disk = try XCTUnwrap(frames["host.gauge.disk"])
                XCTAssertEqual(cpu.minY, memory.minY, accuracy: 1, "계기 셋이 한 줄")
                XCTAssertEqual(memory.minY, disk.minY, accuracy: 1)
                XCTAssertEqual(cpu.width, disk.width, accuracy: 1, "같은 너비")
                XCTAssertLessThan(cpu.maxX, memory.minX)
                XCTAssertLessThan(try XCTUnwrap(frames["host.limit.claude"]).maxY, try XCTUnwrap(frames["host.limit.codex"]).minY + 1)
                XCTAssertNil(frames["host.summary"], "Mac 은 카드 그대로")
                #else
                // 카드 전체(약 200pt) 대신 44pt 줄 하나. 계기·한도 줄은 그리지 않는다.
                XCTAssertLessThan(card.height, 64, "한 줄 요약: \(card.height)")
                XCTAssertNil(frames["host.gauge.cpu"])
                XCTAssertNil(frames["host.limit.codex"])
                #endif
                XCTAssertGreaterThanOrEqual(server.count("/api/host"), 1)
                XCTAssertEqual(server.count("/api/capabilities"), 1, "카드는 기능을 따로 묻지 않는다")
                await pollUntil("한도 줄을 기기에 남김") { store.rememberedHostStatus() == ["claude", "codex"] }
            } else {
                let frames = try await probeFrames(screen, size: size, waitFor: ["home.decision.d1"])
                try await Task.sleep(for: .milliseconds(200))
                XCTAssertNil(frames["host.card"], "옛 서버면 카드가 없다")
                XCTAssertEqual(server.count("/api/host"), 0, "옛 서버에는 /api/host 를 보내지 않는다")
                XCTAssertNil(store.rememberedHostStatus())
            }
            store.disconnect()
            await network.close()
        }
    }

    /// 새 연결마다 홈이 먼저 그려진 뒤 카드가 늦게 끼어들어 결재 카드를 밀던 문제: 주는 서버면 값이 오기 전에 같은 높이의 자리를 먼저 그린다.
    /// 첫 값이 오기 전과 뒤에 결재 줄의 y 와 카드 높이가 같다. iPhone 은 결재 줄이 첫 화면 안에 있다.
    /// (Mac 의 한도 줄 수는 지난번 연결에서 기기에 남긴 것: 앱을 다시 켠 연결과 같다.)
    func testFirstValueDoesNotMoveTheDecision() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "iamceo.host-first.\(UUID().uuidString)"))
        let server = HomeServer(capabilities: #"{"capabilities":{"hostStatus":true}}"#)
        // 첫 읽기는 실패한다: 값이 오기 전의 자리를 잰다.
        server.hostReply = IsolatedTestHTTPReply(status: 500, data: Data(#"{"error":"fixture"}"#.utf8))
        let network = try IsolatedTestNetwork(handler: server.handle)
        let seed = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults)
        seed.endpoint = network.endpoint.url.absoluteString
        seed.rememberHostStatus(limitCLIs: ["claude", "codex"]) // 지난번 연결에서 남긴 것
        let store = try await connectedStore(network, defaults: defaults)
        let pause = ManualPause()
        let panel = HostStatusPanel(pause: { try await pause.pause($0) })
        let frames = Frames()
        let window = HostProbeWindow(home(store, panel: panel).environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { frames.value = value } }, size: Self.homeSize)
        defer { window.close() }

        // 값이 오기 전: 자리(빈 값)가 이미 맨 위에 있다.
        var placeholderIDs = ["host.card", "host.placeholder", "home.decision.d1"]
        #if os(macOS)
        placeholderIDs += ["host.limit.claude", "host.limit.codex", "host.gauge.cpu"]
        #endif
        let ids = placeholderIDs
        await pollUntil("값이 오기 전의 자리") {
            window.layout()
            return panel.failed && pause.waiting == 1 && ids.allSatisfy { frames.value[$0].map { $0.width > 0 } ?? false }
        }
        try await settle(window)
        XCTAssertNil(panel.status)
        XCTAssertNil(frames.value["host.value"])
        // 빈 자리는 열 것이 없어 단추가 꺼져 있다. 읽기가 실패해 값이 오지 않으면 그 까닭을 적는다(iPhone 은 요약 끝).
        XCTAssertNotNil(frames.value["host.open.off"])
        XCTAssertNil(frames.value["host.open.on"])
        #if os(iOS)
        XCTAssertNotNil(frames.value["host.summary.note"], "'확인하지 못함'")
        #endif
        let before = try XCTUnwrap(frames.value["home.decision.d1"]), cardBefore = try XCTUnwrap(frames.value["host.card"])

        // 첫 값이 온다.
        server.hostReply = IsolatedTestHTTPReply(data: Data(HostStatusTests.json.utf8))
        pause.fire()
        await pollUntil("첫 값") {
            window.layout()
            return panel.status != nil && frames.value["host.value"] != nil
        }
        try await settle(window)
        XCTAssertNil(frames.value["host.placeholder"])
        XCTAssertNotNil(frames.value["host.open.on"], "값이 오면 단추가 켜진다")
        XCTAssertNil(frames.value["host.open.off"])
        let after = try XCTUnwrap(frames.value["home.decision.d1"]), cardAfter = try XCTUnwrap(frames.value["host.card"])
        XCTAssertEqual(after.minY, before.minY, accuracy: 0.5, "첫 값이 와도 결재 줄이 움직이지 않는다")
        XCTAssertEqual(cardAfter.height, cardBefore.height, accuracy: 0.5, "카드 높이가 같다")
        XCTAssertEqual(cardAfter.minY, cardBefore.minY, accuracy: 0.5)
        #if os(iOS)
        XCTAssertLessThanOrEqual(after.maxY, Self.firstScreenBottom, "결재 줄이 첫 화면 안에 남는다")
        XCTAssertLessThan(cardAfter.height, 64)
        #endif
        store.disconnect()
        await network.close()
    }

    /// 기기 기억으로 자리를 그렸는데 /api/host 가 404(알린 뒤 되돌린 옛 서버, 기능 조회는 실패)면 카드를 거두며 기억도 지운다.
    /// 남기면 기능 조회가 답하지 않는 연결마다 자리가 생겼다 사라진다.
    func testRefusedHostForgetsTheRememberedPlace() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "iamceo.host-refused.\(UUID().uuidString)"))
        let server = HomeServer(capabilities: "fail")
        server.hostReply = IsolatedTestHTTPReply(status: 404)
        let network = try IsolatedTestNetwork(handler: server.handle)
        let seed = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults)
        seed.endpoint = network.endpoint.url.absoluteString
        seed.rememberHostStatus(limitCLIs: ["claude", "codex"]) // 지난번 연결에서 남긴 것
        let store = try await connectedStore(network, defaults: defaults)
        XCTAssertNil(store.serverHostStatus, "기능 조회가 답하지 않았다")
        XCTAssertEqual(store.hostStatusSupported, true, "기억으로 자리를 그린다")
        let panel = HostStatusPanel(pause: { _ in XCTFail("404 면 더 읽지 않는다") })
        let frames = Frames()
        let window = HostProbeWindow(home(store, panel: panel).environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { frames.value = value } }, size: Self.homeSize)
        defer { window.close() }
        await pollUntil("404 로 거둠") {
            window.layout()
            return panel.refused && frames.value["home.decision.d1"] != nil
        }
        await pollUntil("기기 기억을 지움") { store.rememberedHostStatus() == nil }
        try await settle(window)
        XCTAssertNil(frames.value["host.card"], "카드를 거둔다")
        XCTAssertNil(store.hostStatusSupported, "다음 연결은 기능 조회 전에 자리를 그리지 않는다")
        XCTAssertEqual(server.count("/api/host"), 1)
        store.disconnect()
        await network.close()
    }

    /// 기기 기억은 있는데 서버에 붙지 못한 때(밖에서 앱을 켬·서버 꺼짐): 마지막으로 본 홈 위에 기억으로 자리를 그리되 값은 오지 않는다.
    /// 자리의 단추는 꺼져 있고(열 것이 없다) 까닭은 '연결 끊김'이다. 연결되지 않았으니 /api/host 는 부르지 않는다.
    func testUnreachableServerExplainsTheEmptyPlace() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("host-offline-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "iamceo.host-offline.\(UUID().uuidString)"))
        let network = try IsolatedTestNetwork { _ in throw URLError(.cannotConnectToHost) }
        let offline = OfflineStateStore(directory: root)
        await offline.saveLastSeen(LastSeenSnapshot(namespace: DraftStore.endpointNamespace(network.endpoint), savedAt: Date(timeIntervalSinceNow: -720),
                                                    serverID: nil, bootstrap: Bootstrap(projects: [ProjectSummary(id: "p")]),
                                                    state: HomeServer.projectState))
        let store = AppStore(session: network.session, persistCredentials: false, navigationDefaults: defaults, offline: offline)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        // 시험 서버는 127.0.0.1 이다. Mac 앱이 이 Mac 의 서버에 붙을 때의 예외를 끄고 iPhone·원격처럼 다룬다.
        store.lastSeenOnThisMac = true
        store.rememberHostStatus(limitCLIs: ["claude", "codex"]) // 지난번 연결에서 남긴 것
        store.restoreLastSeen()
        XCTAssertNotNil(store.state, "마지막으로 본 홈")
        await store.connect()
        XCTAssertEqual(store.connectionStatus, .failed)
        XCTAssertEqual(store.hostStatusSupported, true, "기억으로 자리를 그린다")
        XCTAssertTrue(HostStatusText.offline(store.connectionStatus, showsOffline: store.showsOffline, connectionIssue: store.connectionIssue != nil))

        let panel = HostStatusPanel(pause: { _ in XCTFail("연결되지 않으면 읽지 않는다") })
        var ids = ["host.card", "host.placeholder", "host.open.off", "home.decision.d1"]
        #if os(macOS)
        ids += ["host.limit.claude", "host.limit.codex"]
        #else
        ids.append("host.summary.note")
        #endif
        let frames = try await probeFrames(home(store, panel: panel), size: Self.homeSize, waitFor: ids)
        XCTAssertNil(frames["host.open.on"], "빈 자리의 단추는 꺼져 있다")
        XCTAssertNil(frames["host.value"])
        XCTAssertNil(panel.status)
        XCTAssertFalse(panel.failed, "읽지 않았으니 '확인하지 못함'이 아니다")
        XCTAssertEqual(HostStatusText.note(hasValue: false, staleSince: nil, failed: panel.failed,
                                           offline: HostStatusText.offline(store.connectionStatus, showsOffline: store.showsOffline,
                                                                           connectionIssue: store.connectionIssue != nil)),
                       "연결 끊김")
        XCTAssertLessThan(try XCTUnwrap(frames["host.card"]).maxY, try XCTUnwrap(frames["home.decision.d1"]).minY)
        XCTAssertEqual(store.rememberedHostStatus(), ["claude", "codex"], "붙지 못했다고 기억을 지우지 않는다")
        store.disconnect()
        await network.close()
    }

    /// 값이 오기 전의 자리는 열 것이 없다: 줄 단추를 끄고(Mac 은 '자세히'도 없다, iPhone 은 꺾쇠를 감춘다) 까닭을 머리 글에 적는다.
    /// 높이는 값이 온 뒤와 같다.
    func testPlaceholderControlsAreOff() async throws {
        let status = try decode(Self.json)
        let reason = HostStatusText.note(hasValue: false, staleSince: nil, failed: false, offline: true)
        XCTAssertEqual(reason, "연결 끊김")
        #if os(macOS)
        let size = CGSize(width: 760, height: 600)
        func card(_ status: HostStatus?, note: String?) -> HostStatusCardView {
            HostStatusCardView(status: status, placeholderCLIs: ["claude", "codex"], note: note, now: Self.now) {}
        }
        XCTAssertTrue(card(nil, note: reason).headerLinks.isEmpty, "빈 자리에는 '자세히'가 없다")
        XCTAssertEqual(card(status, note: nil).headerLinks.map(\.title), ["자세히"])
        let placeholder = AnyView(card(nil, note: reason)), value = AnyView(card(status, note: nil))
        #else
        let size = CGSize(width: 390, height: 300)
        let placeholder = AnyView(HostStatusSummaryView(status: nil, note: reason) {})
        let value = AnyView(HostStatusSummaryView(status: status, note: nil, now: Self.now) {})
        #endif
        let off = try await probeFrames(placeholder.padding(16), size: size, waitFor: ["host.card", "host.placeholder", "host.open.off"])
        XCTAssertNil(off["host.open.on"], "빈 자리의 단추는 꺼져 있다")
        let on = try await probeFrames(value.padding(16), size: size, waitFor: ["host.card", "host.value", "host.open.on"])
        XCTAssertNil(on["host.open.off"])
        let offCard = try XCTUnwrap(off["host.card"]), onCard = try XCTUnwrap(on["host.card"])
        XCTAssertEqual(offCard.height, onCard.height, accuracy: 0.5, "끈 단추·빠진 '자세히'에도 높이가 같다")
        #if os(iOS)
        XCTAssertNotNil(off["host.summary.note"], "까닭을 끝에 적는다")
        XCTAssertEqual(try XCTUnwrap(off["host.summary.chevron"]).width, try XCTUnwrap(on["host.summary.chevron"]).width, accuracy: 0.5,
                       "꺾쇠는 감추되 자리는 남긴다(값이 와도 글이 움직이지 않게)")
        #endif
    }

    /// iPhone 한 줄 요약은 큰 글자(xL·xxL·AX1)·영어·날짜가 붙은 '…기준'·모델 이름이 붙은 긴 창 이름에서도 꺾쇠를 덮거나 카드 밖으로 넘치지 않는다
    /// (375pt·390pt 폭, 홈의 좌우 여백 16).
    func testSummaryStaysInsideTheCard() async throws {
        // 영어 화면('RAM'·'Weekly')은 SwiftPM 시험 꾸러미에서 앱 문구 표가 쓰이지 않아 여기서 그리지 못한다. 실제 앱에서 확인한다.
        try await summaryStaysInsideTheCard(language: "한국어")
    }

    private func summaryStaysInsideTheCard(language: String) async throws {
        var mac = try decode(Self.json)
        mac.hostName = "Yesungs-MacBook-Pro-M4-Max"
        var longName = mac
        longName.hostName = "Yesung’s MacBook Pro (2)"
        longName.limits = [UsageLimitWindow(provider: "claude", window: "seven_day_experimentalthinking", windowMinutes: 10_080, usedPct: 97)]
        longName.accounts = [HostAccount(cli: "claude", loggedIn: true)]
        let dated = HostStatusText.staleText(Self.now, now: Self.now.addingTimeInterval(86_400 * 2))
        XCTAssertGreaterThan(dated.count, HostStatusText.staleText(Self.now, now: Self.now.addingTimeInterval(45)).count,
                             "날짜가 붙은 '…기준': \(dated)")
        func reason(failed: Bool = false, offline: Bool = false) -> String? {
            HostStatusText.note(hasValue: false, staleSince: nil, failed: failed, offline: offline)
        }
        let cases: [(label: String, status: HostStatus?, note: String?)] = [
            ("긴 Mac 이름 · 날짜가 붙은 기준", mac, dated),
            ("모델 이름이 붙은 긴 창 이름 · 날짜가 붙은 기준", longName, dated),
            ("빈 자리 · 연결 끊김", nil, reason(offline: true)),
            ("빈 자리 · 확인하지 못함", nil, reason(failed: true)),
        ]
        for width in [375.0, 390.0] {
            for type in [DynamicTypeSize.large, .xLarge, .xxLarge, .accessibility1] {
                for item in cases {
                    let what = "\(language) · \(item.label) · \(Int(width))pt · \(type)"
                    let view = HostStatusSummaryView(status: item.status, note: item.note, now: Self.now) {}
                        .padding(.horizontal, 16).frame(width: width).environment(\.dynamicTypeSize, type)
                    var ids = ["host.card", "host.summary", "host.summary.text", "host.summary.chevron", "host.summary.note"]
                    if item.status != nil { ids.append("host.summary.limit") }
                    let frames = try await probeFrames(view, size: CGSize(width: width, height: 420), waitFor: ids)
                    let card = try XCTUnwrap(frames["host.card"], what), chevron = try XCTUnwrap(frames["host.summary.chevron"], what)
                    XCTAssertGreaterThanOrEqual(card.minX, 16 - 0.5, "카드가 화면 여백 안: \(what)")
                    XCTAssertLessThanOrEqual(card.maxX, width - 16 + 0.5, "카드가 화면 여백 안: \(what)")
                    for id in ids.dropFirst() {
                        XCTAssertLessThanOrEqual(try XCTUnwrap(frames[id], what).maxX, card.maxX + 0.5, "\(id) 가 카드 안: \(what)")
                    }
                    for id in ["host.summary.text", "host.summary.limit", "host.summary.note"] {
                        guard let frame = frames[id] else { continue }
                        XCTAssertLessThanOrEqual(frame.maxX, chevron.minX + 0.5, "\(id) 가 꺾쇠를 덮지 않는다: \(what)")
                    }
                }
            }
        }
    }

    /// 자세히 보기의 본문: 모든 묶음이 그려진다.
    func testDetailsDrawEveryGroup() async throws {
        var status = try decode(Self.json)
        status.battery = HostBattery(percent: 12, charging: false, onAC: false)
        #if os(macOS)
        let size = CGSize(width: 520, height: 1600)
        #else
        let size = CGSize(width: 390, height: 1800)
        #endif
        let frames = try await probeFrames(ScrollView { HostStatusDetails(status: status, now: Self.now).padding(16) }, size: size, waitFor: ["host.details"])
        XCTAssertGreaterThan(try XCTUnwrap(frames["host.details"]).height, 400)
    }

    // MARK: 도우미

    private final class Frames { var value: [String: CGRect] = [:] }

    /// 화면을 실제 창에 띄워 `layoutProbe` 자리를 모은다. `waitFor` 가 다 모이고 `settle` 이 참이면 돌려준다.
    private func probeFrames<V: View>(_ view: V, size: CGSize, waitFor ids: [String], settle: @escaping () -> Bool = { true },
                                      file: StaticString = #filePath, line: UInt = #line) async throws -> [String: CGRect] {
        let frames = Frames()
        let window = HostProbeWindow(view.environment(\.layoutProbes, true)
            .onPreferenceChange(LayoutProbeFrames.self) { value in MainActor.assumeIsolated { frames.value = value } }, size: size)
        defer { window.close() }
        let seen = await pollUntil("자리 \(ids)", timeout: .seconds(10), file: file, line: line) {
            window.layout()
            return settle() && ids.allSatisfy { frames.value[$0].map { $0.width > 0 } ?? false }
        }
        guard seen else { throw TestDeadlineError.expired }
        // 한 번 더 배치해 마지막 자리를 받는다.
        window.layout()
        try await Task.sleep(for: .milliseconds(150))
        window.layout()
        return frames.value
    }

    /// 한 번 더 배치해 마지막 자리를 받는다.
    private func settle(_ window: HostProbeWindow) async throws {
        window.layout()
        try await Task.sleep(for: .milliseconds(150))
        window.layout()
    }
}

/// 프로젝트 하나(결재 하나와 다섯 줄의 지금 상황)와 '메인 컴퓨터' 값을 주는 가짜 서버(PreReleaseCheckTests 의 FileVersionsServer 와 같은 방식).
/// `capabilities` 가 비면 404(아주 옛 서버), "fail" 이면 500(조회 실패). 글은 가짜다.
private final class HomeServer: @unchecked Sendable {
    private let lock = NSLock()
    private var counts: [String: Int] = [:]
    private var capabilitiesBody: String
    /// 실제 시계로 그리는 홈이라 초기화 시각은 먼 뒷날로 둔다. 지나간 창은 '초기화됨'이라 iPhone 한 줄 요약에서 빠진다.
    private var reply = IsolatedTestHTTPReply(data: Data(HostStatusTests.json.replacingOccurrences(of: #""resetsAt":"2026"#, with: #""resetsAt":"2099"#).utf8))
    /// 서버가 주는 프로젝트 상태(마지막으로 본 상태로도 쓴다).
    static let projectState = ProjectState(
        project: Project(id: "p", now: (1...6).map { "지금 상황 \($0)번째 줄: 결제 연동과 환불 화면을 손보는 중입니다." }.joined(separator: "\n"),
                         nowAt: "2026-12-20T09:00:00.000Z", connection: ProjectConnection(ok: true)),
        members: [],
        decisions: [Decision(id: "d1", projectId: "p", who: "결제 연동", title: "환불 정책을 정해 주세요", status: "open",
                             createdAt: ISO8601DateFormatter().string(from: Date()))],
        files: [])
    private let bootstrap = Bootstrap(projects: [ProjectSummary(id: "p")])
    init(capabilities: String) { capabilitiesBody = capabilities }
    /// 시험 도중 바꿀 수 있다(잠금 안에서 읽고 쓴다).
    var capabilities: String {
        get { lock.withLock { capabilitiesBody } }
        set { lock.withLock { capabilitiesBody = newValue } }
    }
    var hostReply: IsolatedTestHTTPReply {
        get { lock.withLock { reply } }
        set { lock.withLock { reply = newValue } }
    }
    func count(_ path: String) -> Int { lock.withLock { counts[path] ?? 0 } }
    func handle(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
        func encoded<T: Encodable>(_ value: T) throws -> IsolatedTestHTTPReply { IsolatedTestHTTPReply(data: try JSONEncoder().encode(value)) }
        let path = request.url?.path ?? ""
        lock.withLock { counts[path, default: 0] += 1 }
        switch path {
        case "/api/bootstrap": return try encoded(bootstrap)
        case "/api/capabilities":
            let body = capabilities
            if body == "fail" { return IsolatedTestHTTPReply(status: 500, data: Data(#"{"error":"fixture"}"#.utf8)) }
            return body.isEmpty ? IsolatedTestHTTPReply(status: 404) : IsolatedTestHTTPReply(data: Data(body.utf8))
        case "/api/projects/p/state": return try encoded(Self.projectState)
        case "/api/host": return hostReply
        default: return IsolatedTestHTTPReply(status: 404)
        }
    }
}

/// 시험에서 SwiftUI 화면을 실제 창에 띄운다(ChatThreadScrollTests 의 HostWindow 와 같은 방식).
@MainActor
private final class HostProbeWindow {
    #if os(macOS)
    private let window: NSWindow
    private let hosting: NSView
    init<V: View>(_ view: V, size: CGSize) {
        hosting = NSHostingView(rootView: view)
        window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = hosting
        window.orderFront(nil)
    }
    func layout() { hosting.layoutSubtreeIfNeeded() }
    func close() { window.orderOut(nil); window.contentView = nil }
    #else
    private let window: UIWindow
    init<V: View>(_ view: V, size: CGSize) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow()
        window.frame = CGRect(origin: .zero, size: size)
        window.rootViewController = UIHostingController(rootView: view)
        window.makeKeyAndVisible()
    }
    func layout() { window.layoutIfNeeded() }
    func close() { window.isHidden = true; window.rootViewController = nil }
    #endif
}
