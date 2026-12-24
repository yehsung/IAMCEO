import Foundation
import Observation

/// 프로젝트마다 고르는 기능을 읽고 쓰는 길. 시험이 바꿔 넣는다.
protocol ProjectFlowService: Sendable {
    func projectFlow(projectID: String) async throws -> ProjectFlowResult
    func setProjectFlow(projectID: String, patch: ProjectFlowPatch) async throws -> ProjectFlowResult
}
extension APIClient: ProjectFlowService {}

/// 0.4.0 비서가 먼저 말 걸기(아침 브리핑과 제안). 누르면 바로 저장하고, 저장하지 못하면 되돌린다.
@MainActor @Observable final class FirstTalkModel {
    private(set) var projectID: String?
    private(set) var failure: String?
    /// 화면에 보이는 값. 저장 중이면 누른 값이다.
    private var flow: ProjectFlow?
    @ObservationIgnored private var saved: ProjectFlow?
    @ObservationIgnored private var saving = false
    @ObservationIgnored private var ticket = 0

    func current(in projectID: String?) -> ProjectFlow? { projectID != nil && projectID == self.projectID ? flow : nil }

    private func reset(_ projectID: String?) {
        ticket &+= 1
        self.projectID = projectID; flow = nil; saved = nil; failure = nil; saving = false
    }

    func load(_ service: (any ProjectFlowService)?, projectID: String) async {
        guard let service else { return }
        if projectID != self.projectID { reset(projectID) }
        guard !saving else { return }
        ticket &+= 1
        let mine = ticket
        do {
            let next = try await service.projectFlow(projectID: projectID).flow
            guard mine == ticket else { return }
            saved = next; failure = nil
            if flow != next { flow = next }
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            if flow == nil { failure = friendlyLoadError(error, what: "먼저 말 걸기 설정", verb: "불러오지") }
        }
    }

    /// 한 번에 하나씩 보낸다. 보내는 동안 또 바꾸면 마지막 값만 이어 보낸다.
    func set(_ edited: ProjectFlow, service: (any ProjectFlowService)?) async {
        guard let service, let projectID, saved != nil, flow != edited else { return }
        flow = edited; failure = nil
        guard !saving else { return }
        saving = true; ticket &+= 1
        let mine = ticket
        defer { if mine == ticket { saving = false } }
        while let base = saved, let shown = flow {
            let wanted = base.firstTalk(from: shown)
            guard wanted != base else { flow = base; return }
            do {
                let next = try await service.setProjectFlow(projectID: projectID, patch: ProjectFlowPatch(from: base, to: wanted)).flow
                guard mine == ticket else { return }
                saved = next
                if flow == shown { flow = next; return }
            } catch {
                guard mine == ticket else { return }
                flow = base
                failure = (error as? APIError).flatMap { $0.message.isEmpty ? nil : friendlyError($0.message, code: $0.code) } ?? String(localized: "저장하지 못했어요. 다시 눌러 주세요.")
                return
            }
        }
    }
}

extension ProjectFlow {
    /// 먼저 말 걸기의 세 칸만 가져온다. 그 사이 다른 곳에서 바뀐 나머지 칸을 되돌리지 않는다.
    func firstTalk(from other: ProjectFlow) -> ProjectFlow {
        var next = self
        next.briefing = other.briefing; next.briefingTime = other.briefingTime; next.suggestions = other.suggestions
        return next
    }
}

/// "HH:MM" 과 시각 고르기의 날짜. 하루의 시각만 다루므로 시간대와 서머타임이 끼지 않게 GMT 로 읽고 쓴다.
enum FirstTalkTime {
    static let zone = TimeZone(secondsFromGMT: 0) ?? .gmt
    static func date(_ text: String) -> Date? {
        let parts = text.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, parts.allSatisfy({ $0.count == 2 && $0.allSatisfy { ("0"..."9").contains($0) } }),
              let hour = Int(parts[0]), let minute = Int(parts[1]), hour < 24, minute < 60 else { return nil }
        return Date(timeIntervalSince1970: TimeInterval((hour * 60 + minute) * 60))
    }
    static func text(_ date: Date) -> String {
        let minutes = ((Int(date.timeIntervalSince1970) / 60) % 1440 + 1440) % 1440
        func two(_ value: Int) -> String { value < 10 ? "0\(value)" : "\(value)" }
        return two(minutes / 60) + ":" + two(minutes % 60)
    }
}

extension AppStore {
    /// 비서 모드 프로젝트이고 서버가 아는 때만. 본사에는 없다.
    var usesFirstTalk: Bool {
        FirstTalkRows.offered(serverFeatures) && projectSecretary != nil && !isHqFront && !isDemo && !isArchive && stateProjectID == selectedProjectID
    }
}
