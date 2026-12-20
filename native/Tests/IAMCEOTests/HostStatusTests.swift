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
/// 홈이 보이는 동안만 10초마다 읽는다(끊으면 멈추고 다시 붙으면 곧바로 읽는다). 실제 홈 화면을 창에 띄워 카드가 그려지는지 본다.
@MainActor final class HostStatusTests: XCTestCase {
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

    // MARK: 한도 줄

    func testEachSignedInCLIShowsItsKeyWindows() throws {
        var status = try decode(Self.json)
        var rows = HostStatusText.limitRows(status)
        XCTAssertEqual(rows.map(\.cli), ["claude", "codex"])
        XCTAssertEqual(rows[0].windows.map(\.window), ["five_hour", "seven_day"], "Claude 는 5시간과 주간, 짧은 창부터")
        XCTAssertEqual(rows[1].windows.map(\.window), ["primary", "secondary"], "Codex 는 primary·secondary")

        // 모델별 주간 한도가 더 차 있으면 그것이 주간 자리에 온다(막히는 쪽). 이름을 모르는 창은 뺀다.
        status.limits += [
            UsageLimitWindow(provider: "claude", window: "seven_day_opus", windowMinutes: 10_080, usedPct: 88),
            UsageLimitWindow(provider: "claude", window: "odd", windowMinutes: nil, usedPct: 99),
            UsageLimitWindow(provider: "gemini", window: "Gemini 4 Flash", windowMinutes: nil, usedPct: 12),
            UsageLimitWindow(provider: "gemini", window: "Gemini 4 Pro", windowMinutes: nil, usedPct: 64),
        ]
        rows = HostStatusText.limitRows(status)
        XCTAssertEqual(rows.map(\.cli), ["claude", "codex", "gemini"])
        XCTAssertEqual(rows[0].windows.map(\.window), ["five_hour", "seven_day_opus"])
        XCTAssertEqual(rows[2].windows.map(\.window), ["Gemini 4 Pro"], "Gemini 는 가장 많이 쓴 묶음 하나")
        XCTAssertEqual(HostStatusText.allWindows(status).map(\.id), [
            "claude.five_hour", "claude.seven_day", "claude.seven_day_opus", "codex.primary", "codex.secondary",
            "gemini.Gemini 4 Flash", "gemini.Gemini 4 Pro",
        ], "자세히는 모든 창(이름을 모르는 창만 뺀다)")
        XCTAssertEqual(HostStatusText.windowTitle(status.limits[4]), "Claude 주간 Opus")

        // 로그인 안 됨으로 확인된 CLI 는 한도가 남아 있어도 뺀다. 계정을 아직 못 읽었으면(목록에 없음) 한도가 있는 CLI 를 보인다.
        status.accounts = [HostAccount(cli: "claude", loggedIn: false), HostAccount(cli: "codex", loggedIn: nil)]
        XCTAssertEqual(HostStatusText.limitRows(status).map(\.cli), ["codex", "gemini"])
        status.accounts = []
        XCTAssertEqual(HostStatusText.limitRows(status).map(\.cli), ["claude", "codex", "gemini"])
        status.limits = []
        XCTAssertEqual(HostStatusText.limitRows(status), [], "한도가 없으면 줄이 없다")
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

    func testOldServerAndSampleShowNoCard() async throws {
        // capabilities 에 hostStatus 가 없는 옛 서버: /api/host 를 부르지 않는다.
        for capabilities in [#"{"contractVersion":2,"capabilities":{"realtime":true}}"#, ""] {
            let server = HostServer(capabilities: capabilities), network = try IsolatedTestNetwork(handler: server.handle)
            let panel = HostStatusPanel(pause: { _ in XCTFail("옛 서버면 기다리지 않고 끝난다") })
            await panel.run(network.makeAPIClient(), active: true)
            XCTAssertEqual(panel.supported, false)
            XCTAssertEqual(server.count("/api/host"), 0, "옛 서버에는 /api/host 를 보내지 않는다")
            XCTAssertNil(panel.visibleStatus(isDemo: false))
            await network.close()
        }

        // 알린 뒤 되돌린 서버(404): 그 연결에서는 카드를 거둔다.
        let server = HostServer(capabilities: #"{"capabilities":{"hostStatus":true}}"#, hostReply: IsolatedTestHTTPReply(status: 404))
        let network = try IsolatedTestNetwork(handler: server.handle)
        let panel = HostStatusPanel(pause: { _ in XCTFail("404 면 더 읽지 않는다") })
        await panel.run(network.makeAPIClient(), active: true)
        XCTAssertEqual(panel.supported, false)
        XCTAssertEqual(server.count("/api/host"), 1)
        XCTAssertNil(panel.visibleStatus(isDemo: false))
        await network.close()

        // 샘플 작업 공간은 값이 있어도 카드를 그리지 않는다.
        let sample = try IsolatedTestNetwork(handler: HostServer(capabilities: #"{"capabilities":{"hostStatus":true}}"#).handle)
        let shown = HostStatusPanel(pause: { _ in throw CancellationError() })
        await shown.run(sample.makeAPIClient(), active: true)
        XCTAssertNotNil(shown.visibleStatus(isDemo: false))
        XCTAssertNil(shown.visibleStatus(isDemo: true))
        await sample.close()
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

        // 보이면 지원을 한 번 확인하고 곧바로 읽은 뒤 10초를 기다린다.
        var task = Task { await panel.run(api, active: true) }
        await pollUntil("첫 읽기 뒤 기다림") { pause.waiting == 1 }
        XCTAssertEqual(server.count("/api/capabilities"), 1)
        XCTAssertEqual(server.count("/api/host"), 1)
        XCTAssertEqual(pause.requested, [.seconds(10)])
        XCTAssertEqual(panel.visibleStatus(isDemo: false)?.hostName, "Mac-mini")
        XCTAssertNotNil(panel.receivedAt)
        XCTAssertNil(panel.staleSince(now: Date()))
        XCTAssertNotNil(panel.staleSince(now: Date().addingTimeInterval(31)), "30초 넘게 못 받으면 머리에 '…기준'")
        pause.fire()
        await pollUntil("두 번째 읽기") { server.count("/api/host") == 2 && pause.waiting == 1 }

        // 화면을 떠나면(.task 취소) 멈춘다. 기다리던 차례가 와도 더 읽지 않는다.
        task.cancel()
        await task.value
        XCTAssertEqual(pause.waiting, 0)
        pause.fire()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(server.count("/api/host"), 2)
        XCTAssertNotNil(panel.status, "멈춰도 마지막 값은 둔다")

        // 다시 보이면 기다리지 않고 곧바로 읽는다(지원은 다시 묻지 않는다).
        task = Task { await panel.run(api, active: true) }
        await pollUntil("다시 시작") { server.count("/api/host") == 3 && pause.waiting == 1 }
        XCTAssertEqual(server.count("/api/capabilities"), 1)

        // 읽기가 실패해도 값은 그대로 두고 다음 차례에 다시 읽는다.
        server.hostReply = IsolatedTestHTTPReply(status: 500, data: Data(#"{"error":"fixture"}"#.utf8))
        pause.fire()
        await pollUntil("실패한 읽기") { server.count("/api/host") == 4 && pause.waiting == 1 }
        XCTAssertTrue(panel.failed)
        XCTAssertEqual(panel.status?.hostName, "Mac-mini")
        task.cancel()
        await task.value

        // 연결이 바뀌면 앞 서버의 값을 지운다.
        let other = try IsolatedTestNetwork(handler: HostServer(capabilities: "").handle)
        panel.detailOpen = true
        panel.attach(other.makeAPIClient())
        XCTAssertNil(panel.status)
        XCTAssertNil(panel.supported)
        XCTAssertFalse(panel.detailOpen)
        await network.close(); await other.close()
    }

    // MARK: 화면

    /// 실제 홈 화면(가짜 서버에 붙은 AppStore)을 창에 띄운다. 서버가 hostStatus 를 알리면 맨 위에 카드가 그려지고 계기 셋이 한 줄,
    /// 한도 줄이 카드 안에 있다. 옛 서버면 카드가 없고 /api/host 도 부르지 않는다.
    func testRealHomeDrawsTheCardOnlyForAServerThatHasIt() async throws {
        // top: 카드 위끝의 한도(내용 칸 위 여백 12. iPhone 은 상태 막대 자리가 더해진다).
        #if os(macOS)
        let size = CGSize(width: 1000, height: 900), top: CGFloat = 40
        #else
        let size = CGSize(width: 390, height: 844), top: CGFloat = 100
        #endif
        let ids = ["host.card", "host.line", "host.gauge.cpu", "host.gauge.memory", "host.gauge.disk", "host.limit.claude", "host.limit.codex"]
        for supported in [true, false] {
            let server = HomeServer(hostStatus: supported), network = try IsolatedTestNetwork(handler: server.handle)
            let store = AppStore(session: network.session, persistCredentials: false)
            store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture-only"
            await store.connect()
            XCTAssertNotNil(store.state, "가짜 서버의 프로젝트")
            let screen = HomeView().environment(store).environment(Router())
                .environment(\.scenePhase, .active).environment(\.ceWide, isMac)
            if supported {
                let frames = try await probeFrames(screen, size: size, waitFor: ids)
                let card = try XCTUnwrap(frames["host.card"])
                let cpu = try XCTUnwrap(frames["host.gauge.cpu"]), memory = try XCTUnwrap(frames["host.gauge.memory"])
                let disk = try XCTUnwrap(frames["host.gauge.disk"])
                XCTAssertLessThan(card.minY, top, "홈 맨 위 카드")
                XCTAssertEqual(cpu.minY, memory.minY, accuracy: 1, "계기 셋이 한 줄")
                XCTAssertEqual(memory.minY, disk.minY, accuracy: 1)
                XCTAssertEqual(cpu.width, disk.width, accuracy: 1, "같은 너비")
                XCTAssertLessThan(cpu.maxX, memory.minX)
                for id in ids.dropFirst() {
                    let frame = try XCTUnwrap(frames[id], id)
                    XCTAssertGreaterThan(frame.width, 0, id)
                    XCTAssertGreaterThanOrEqual(frame.minX, card.minX, id)
                    XCTAssertLessThanOrEqual(frame.maxX, card.maxX + 0.5, "\(id) 가 카드 밖으로 넘치지 않는다")
                    XCTAssertLessThanOrEqual(frame.maxY, card.maxY + 0.5, id)
                }
                XCTAssertLessThan(try XCTUnwrap(frames["host.limit.claude"]).maxY, try XCTUnwrap(frames["host.limit.codex"]).minY + 1)
                XCTAssertGreaterThanOrEqual(server.count("/api/host"), 1)
            } else {
                let frames = try await probeFrames(screen, size: size, waitFor: [], settle: {
                    server.count("/api/capabilities") >= 2 // 가게(연결)와 카드가 한 번씩 확인한 뒤
                })
                XCTAssertNil(frames["host.card"], "옛 서버면 카드가 없다")
                XCTAssertEqual(server.count("/api/host"), 0, "옛 서버에는 /api/host 를 보내지 않는다")
            }
            store.disconnect()
            await network.close()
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
}

/// 프로젝트 하나와 '메인 컴퓨터' 값을 주는 가짜 서버(PreReleaseCheckTests 의 FileVersionsServer 와 같은 방식). 글은 가짜다.
private final class HomeServer: @unchecked Sendable {
    private let lock = NSLock()
    private var counts: [String: Int] = [:]
    private let hostStatus: Bool
    private let state = ProjectState(project: Project(id: "p", connection: ProjectConnection(ok: true)), members: [], files: [])
    private let bootstrap = Bootstrap(projects: [ProjectSummary(id: "p")])
    init(hostStatus: Bool) { self.hostStatus = hostStatus }
    func count(_ path: String) -> Int { lock.withLock { counts[path] ?? 0 } }
    func handle(_ request: URLRequest) throws -> IsolatedTestHTTPReply {
        func reply<T: Encodable>(_ value: T) throws -> IsolatedTestHTTPReply { IsolatedTestHTTPReply(data: try JSONEncoder().encode(value)) }
        let path = request.url?.path ?? ""
        lock.withLock { counts[path, default: 0] += 1 }
        switch path {
        case "/api/bootstrap": return try reply(bootstrap)
        case "/api/capabilities":
            return IsolatedTestHTTPReply(data: Data((hostStatus ? #"{"capabilities":{"hostStatus":true}}"# : #"{"capabilities":{}}"#).utf8))
        case "/api/projects/p/state": return try reply(state)
        case "/api/host":
            return hostStatus ? IsolatedTestHTTPReply(data: Data(HostStatusTests.json.utf8)) : IsolatedTestHTTPReply(status: 404)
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
