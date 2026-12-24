import Foundation

// 0.4.0 켜 둔 프로그램·미리 보기·남은 프로그램의 모델. 서버 shared/v040.ts 의 ProgramRun·PreviewTicket·LeftoverProgram 과 같은 모양이다.

private struct ProgramKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { return nil }
}

// MARK: - 팀장이 켜 둔 프로그램

struct ProgramRun: Decodable, Sendable, Equatable, Identifiable {
    enum State: String, SafeStringEnum { case waiting, starting, running, stopped, failed, unknown }
    /// 서버가 멈춘 이유를 모를 때도 unknown 을 보낸다.
    enum StopReason: String, SafeStringEnum {
        case owner, member, idle, crashed, reboot, unknown
        case worktreeRemoved = "worktree_removed"
    }
    var id = ""
    var projectId = ""
    var memberId: String? = nil
    var memberName = ""
    var name = ""
    /// 볼 화면이 있는 프로그램인가.
    var screen = false
    var port: Int? = nil
    var state = State.unknown
    var stopReason: StopReason? = nil
    var exitCode: Int? = nil
    var startedAt: String? = nil
    var bytes: Int? = nil
    var command = ""
}
extension ProgramRun {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ProgramKey.self)
        id = try c.decode(String.self, forKey: ProgramKey("id"))
        projectId = c.lenient(String.self, forKey: ProgramKey("projectId")) ?? ""
        memberId = c.lenient(String.self, forKey: ProgramKey("memberId"))
        memberName = c.lenient(String.self, forKey: ProgramKey("memberName")) ?? ""
        name = c.lenient(String.self, forKey: ProgramKey("name")) ?? ""
        screen = c.lenient(Bool.self, forKey: ProgramKey("screen")) ?? false
        port = c.lenient(Int.self, forKey: ProgramKey("port"))
        state = c.lenient(State.self, forKey: ProgramKey("state")) ?? .unknown
        stopReason = c.lenient(StopReason.self, forKey: ProgramKey("stopReason"))
        exitCode = c.lenient(Int.self, forKey: ProgramKey("exitCode"))
        startedAt = c.lenient(String.self, forKey: ProgramKey("startedAt"))
        bytes = c.lenient(Int.self, forKey: ProgramKey("bytes"))
        command = c.lenient(String.self, forKey: ProgramKey("command")) ?? ""
    }
}
/// GET /api/projects/:id/runs
struct ProgramRunList: Decodable, Sendable, Equatable {
    var runs: [ProgramRun]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ProgramKey.self)
        runs = try c.requiredLossyArray(ProgramRun.self, forKey: ProgramKey("runs"))
    }
}
/// GET /api/runs/:id/logs. cut 이면 앞부분이 잘렸다.
struct ProgramRunLogs: Decodable, Sendable, Equatable {
    var text: String
    var cut: Bool
}
/// POST /api/runs/:id/preview. 앱의 웹 화면은 서버에 닿은 그 주소의 proxyPort 를 HTTP CONNECT 프록시로 쓰고 `http://<host>:<port>/` 를 연다.
/// address 는 같은 화면의 다른 이름(10.x.x.x)이다. *.localhost 를 프록시로 보내지 않는 기기에서만 host 대신 쓴다.
/// 암호가 들었다. 기록이나 저장에 남기지 않는다.
struct PreviewTicket: Decodable, Sendable, Equatable {
    var host: String
    var address: String?
    var port: Int
    var proxyPort: Int
    var username: String
    var password: String
    var expiresAt: String
}

// MARK: - 팀이 남긴 프로그램

struct LeftoverProgram: Decodable, Sendable, Equatable, Identifiable {
    enum Kind: String, SafeStringEnum {
        case browser, java, other, unknown
        case devServer = "dev_server"
    }
    var id = ""
    var kind = Kind.unknown
    var label = ""
    var projectId = ""
    var memberId: String? = nil
    var startedAt = ""
    var processes = 0
    var bytes: Int? = nil
    var ports: [Int] = []
    var command = ""
}
extension LeftoverProgram {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ProgramKey.self)
        id = try c.decode(String.self, forKey: ProgramKey("id"))
        kind = c.lenient(Kind.self, forKey: ProgramKey("kind")) ?? .unknown
        label = c.lenient(String.self, forKey: ProgramKey("label")) ?? ""
        projectId = c.lenient(String.self, forKey: ProgramKey("projectId")) ?? ""
        memberId = c.lenient(String.self, forKey: ProgramKey("memberId"))
        startedAt = c.lenient(String.self, forKey: ProgramKey("startedAt")) ?? ""
        processes = c.lenient(Int.self, forKey: ProgramKey("processes")) ?? 0
        bytes = c.lenient(Int.self, forKey: ProgramKey("bytes"))
        ports = c.lenient([Int].self, forKey: ProgramKey("ports")) ?? []
        command = c.lenient(String.self, forKey: ProgramKey("command")) ?? ""
    }
}
/// GET /api/host/leftovers
struct LeftoverList: Decodable, Sendable, Equatable {
    var observedAt: String
    var items: [LeftoverProgram]
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: ProgramKey.self)
        observedAt = c.lenient(String.self, forKey: ProgramKey("observedAt")) ?? ""
        items = try c.requiredLossyArray(LeftoverProgram.self, forKey: ProgramKey("items"))
    }
}
/// POST /api/host/leftovers/stop. skipped 는 그 사이 끝났거나 끌 수 없던 것이다.
struct LeftoverStopResult: Decodable, Sendable, Equatable {
    var stopped: [String]
    var skipped: [String]
}
