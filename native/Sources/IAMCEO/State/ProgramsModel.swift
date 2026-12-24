import Foundation
import Observation

/// 켜 둔 프로그램 화면이 서버에 묻는 것. 시험이 바꿔 넣는다.
protocol ProgramsService: Sendable {
    func runs(projectID: String) async throws -> ProgramRunList
    func startRun(id: String) async throws -> ProgramRun
    func stopRun(id: String) async throws -> ProgramRun
}
extension APIClient: ProgramsService {}

/// 0.4.0 팀이 켜 둔 프로그램. 고른 프로젝트 하나의 것만 든다(홈·현황·팀원 상세·프로젝트 설정이 함께 읽는다).
@MainActor @Observable final class ProgramsModel {
    private(set) var projectID: String?
    private(set) var runs: [ProgramRun] = []
    /// 이 프로젝트의 목록을 한 번이라도 읽었는가.
    private(set) var loaded = false
    private(set) var failure: String?
    /// 켜거나 끄는 중인 프로그램.
    private(set) var busy: Set<String> = []
    /// 줄마다 켜거나 끄지 못한 이유.
    private(set) var issues: [String: String] = [:]
    @ObservationIgnored private var ticket = 0

    /// 프로젝트를 바꾼 직후에는 앞 프로젝트의 목록을 보이지 않는다.
    func list(in projectID: String?, memberID: String? = nil) -> [ProgramRun] {
        guard let projectID, projectID == self.projectID else { return [] }
        return memberID.map { id in runs.filter { $0.memberId == id } } ?? runs
    }
    /// 지금 열어 볼 수 있는 화면.
    func screens(in projectID: String?, memberID: String? = nil) -> [ProgramRun] { list(in: projectID, memberID: memberID).filter(\.canPreview) }

    func reset() {
        ticket &+= 1
        projectID = nil; runs = []; loaded = false; failure = nil; busy = []; issues = [:]
    }

    func load(_ service: (any ProgramsService)?, projectID: String) async {
        guard let service else { return }
        if projectID != self.projectID { reset(); self.projectID = projectID }
        ticket &+= 1
        let mine = ticket
        do {
            let next = try await service.runs(projectID: projectID).runs
            guard mine == ticket else { return }
            if runs != next { runs = next }
            loaded = true; failure = nil
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            failure = friendlyLoadError(error, what: "프로그램", verb: "불러오지")
        }
    }

    /// 팀장이 저장한 명령을 다시 켜거나 끈다. 성공이면 지금의 프로그램, 실패면 nil 이고 줄에 이유가 남는다.
    @discardableResult func setOn(_ on: Bool, id: String, service: (any ProgramsService)?) async -> ProgramRun? {
        guard let service, !busy.contains(id) else { return nil }
        let project = projectID
        busy.insert(id); issues[id] = nil
        do {
            let run = try await (on ? service.startRun(id: id) : service.stopRun(id: id))
            guard project == projectID else { return run }
            busy.remove(id)
            // 앞서 떠난 읽기의 옛 값이 이 결과를 덮지 않게 한다.
            ticket &+= 1
            if let at = runs.firstIndex(where: { $0.id == id }) { runs[at] = run }
            return run
        } catch {
            guard project == projectID else { return nil }
            busy.remove(id)
            issues[id] = (error as? APIError).flatMap { $0.message.isEmpty ? nil : friendlyError($0.message, code: $0.code) }
                ?? (on ? String(localized: "켜지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요.") : String(localized: "끄지 못했어요. 연결을 확인한 뒤 다시 시도해 주세요."))
            return nil
        }
    }
}

extension ProgramRun {
    var isOn: Bool { state == .running || state == .starting }
    var canPreview: Bool { screen && state == .running }
}

extension AppStore {
    /// 이 프로젝트가 '프로그램 켜 두기'를 켰는가. 아니면 묻지도 그리지도 않는다.
    var usesPrograms: Bool { serverFeatures.programs && !isDemo && !isArchive && stateProjectID == selectedProjectID && stateProject?.flow?.programs == true }
    var previewScreens: [ProgramRun] { usesPrograms && serverFeatures.preview ? programs.screens(in: selectedProjectID) : [] }
    func loadPrograms() async {
        guard usesPrograms, connectionStatus == .connected, let projectID = selectedProjectID else { return }
        await programs.load(api, projectID: projectID)
    }
    /// 프로그램이 켜지거나 꺼졌을 수 있다. 프로젝트 사건은 다른 일로도 오므로 0.5초 모아 한 번만 알린다. 읽기는 목록이 보이는 화면이 한다.
    func noteProgramsChanged() {
        guard serverFeatures.programs, programsPulse == nil else { return }
        programsPulse = Task { [weak self, syncClock] in
            _ = try? await syncClock.sleep(for: .milliseconds(500))
            guard let self else { return }
            programsPulse = nil; programsRevision &+= 1
        }
    }
}

// MARK: - 팀이 남긴 프로그램

/// 남은 프로그램 화면이 서버에 묻는 것. 시험이 바꿔 넣는다.
protocol LeftoversService: Sendable {
    func leftovers() async throws -> LeftoverList
    func stopLeftovers(ids: [String]) async throws -> LeftoverStopResult
}
extension APIClient: LeftoversService {}

/// 0.4.0 팀이 남긴 프로그램('메인 컴퓨터' 자세히). 화면을 열 때와 끈 뒤에만 읽는다.
@MainActor @Observable final class LeftoversModel {
    /// 서버가 한 번에 받는 수.
    static let batch = 200
    private(set) var items: [LeftoverProgram] = []
    private(set) var loading = false
    private(set) var failure: String?
    /// 방금 끈 결과.
    private(set) var note: String?
    private(set) var stopping: Set<String> = []

    /// 크기를 아는 것만 더한다. 하나도 모르면 nil.
    var bytes: Int? {
        let known = items.compactMap(\.bytes)
        return known.isEmpty ? nil : known.reduce(0, +)
    }

    func load(_ service: (any LeftoversService)?) async {
        guard let service, !loading, stopping.isEmpty else { return }
        loading = true
        defer { loading = false }
        do { items = try await service.leftovers().items; failure = nil } catch {
            if !Task.isCancelled { failure = friendlyLoadError(error, what: "프로그램", verb: "불러오지") }
        }
    }

    func stop(_ ids: [String], service: (any LeftoversService)?) async {
        guard let service, stopping.isEmpty, !ids.isEmpty else { return }
        stopping = Set(ids); note = nil; failure = nil
        var stopped = 0, problem: String?
        for start in stride(from: 0, to: ids.count, by: Self.batch) {
            do {
                let part = Array(ids[start..<min(start + Self.batch, ids.count)])
                let done = try await service.stopLeftovers(ids: part)
                stopped += done.stopped.count
                items.removeAll { done.stopped.contains($0.id) }
            } catch {
                problem = (error as? APIError).flatMap { $0.message.isEmpty ? nil : friendlyError($0.message, code: $0.code) }
                    ?? String(localized: "끈 결과를 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요.")
                break
            }
        }
        stopping = []
        if let problem { failure = problem } else {
            note = stopped == 0 ? String(localized: "그사이 끝났거나 끌 수 없는 프로그램이에요.")
                : stopped == ids.count ? String(localized: "프로그램 \(stopped)개를 껐어요")
                : String(localized: "프로그램 \(stopped)개를 껐어요. 나머지는 그사이 끝났거나 끌 수 없었어요.")
        }
        // 서버가 아는 지금의 목록으로 맞춘다. 읽지 못해도 위에서 뺀 목록이 남는다.
        if let latest = try? await service.leftovers() { items = latest.items }
    }
}
