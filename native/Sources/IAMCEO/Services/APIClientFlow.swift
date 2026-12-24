import Foundation

// 0.4.0 의 새 길(예약은 APIClient.swift). 그 기능을 모르는 서버는 404 다. 화면은 AppStore.serverFeatures 가 켜진 것만 부른다.

extension APIClient {
    private func project(_ id: String) -> String { "/api/projects/\(Self.segment(id))" }

    // MARK: 일 흐름
    func projectFlow(projectID: String) async throws -> ProjectFlowResult { try await request(project(projectID) + "/flow") }
    /// github 를 켤 때는 서버가 저장소에 닿아 본다. 준비되지 않았으면 409 github_not_ready.
    func setProjectFlow(projectID: String, patch: ProjectFlowPatch) async throws -> ProjectFlowResult {
        try await send(project(projectID) + "/flow", method: "PUT", body: patch, timeout: 60)
    }
    /// 이미 쓴 내 메시지를 '멈추고 지금 보내기'. 그 사이 들어갔거나 넣었는지 확인하는 중이면 409.
    func interruptForMessage(id: String) async throws -> Message {
        try await request("/api/messages/\(Self.segment(id))/interrupt", method: "POST")
    }
    func provisional(decisionID: String, action: ProvisionalAction) async throws -> Decision {
        try await send("/api/decisions/\(Self.segment(decisionID))/provisional", body: ["action": action])
    }

    /// 끝난 결재의 답을 더는 따르지 않거나(true) 다시 따른다(false). 답과 기록, 끝난 일과 코드는 그대로다.
    func retireDecision(id: String, retired: Bool) async throws -> DecisionRetireResult {
        try await send("/api/decisions/\(Self.segment(id))/retire", body: ["retired": retired])
    }

    // MARK: 대표에 대한 기억(모든 프로젝트의 비서가 함께 본다)
    func ownerMemories() async throws -> OwnerMemoryList { try await request("/api/owner/memories") }
    /// 그 사이 바뀌었으면 409 memory_changed 에 지금 기억이 온다(APIError.changedMemory).
    func patchOwnerMemory(id: String, request: OwnerMemoryPatchRequest) async throws -> OwnerMemoryResult {
        try await send("/api/owner/memories/\(Self.segment(id))", method: "PATCH", body: request)
    }
    /// 이미 지웠어도 성공이다.
    func deleteOwnerMemory(id: String) async throws -> OwnerMemoryResult {
        try await request("/api/owner/memories/\(Self.segment(id))", method: "DELETE")
    }

    // MARK: 이 프로젝트에서 알아 둘 것
    func projectNotes(projectID: String) async throws -> ProjectNoteList { try await request(project(projectID) + "/notes") }
    /// 그 사이 바뀌었으면 409 memory_changed 에 지금 줄이 온다(APIError.changedNote).
    func patchProjectNote(projectID: String, id: String, request: ProjectNotePatchRequest) async throws -> ProjectNoteResult {
        try await send(project(projectID) + "/notes/\(Self.segment(id))", method: "PATCH", body: request)
    }
    /// 이미 지웠어도 성공이다. 대표가 한 말까지 지워져 되돌릴 수 없다.
    func deleteProjectNote(projectID: String, id: String) async throws -> ProjectNoteResult {
        try await request(project(projectID) + "/notes/\(Self.segment(id))", method: "DELETE")
    }

    // MARK: 비서 답의 원래 기록(Message.sources, 서버의 MESSAGE_SOURCE_PATHS)
    func record(_ source: MessageSource, projectID: String) async throws -> RecordContent {
        let id = Self.segment(source.id)
        switch source.kind {
        case .message: return .message(try await message(id: source.id))
        case .decision: return .decision(try await request("/api/decisions/\(id)"))
        // 받아 둔 본문을 쓰면 그 사이 지운 자료가 그대로 열린다.
        case .file: return .file(try await fileBody(id: source.id, forceRefresh: true))
        case .rule:
            let result: OwnerRuleResult = try await request(project(projectID) + "/rules/\(id)")
            return .rule(result.rule)
        case .request:
            let result: OwnerRequestResult = try await request(project(projectID) + "/requests/\(id)")
            return .request(result.request)
        case .note:
            let result: ProjectNoteResult = try await request(project(projectID) + "/notes/\(id)")
            return .note(result.note)
        }
    }

    // MARK: 빌드 줄(이 Mac 전체)
    func buildQueue() async throws -> BuildQueueState { try await request("/api/build-queue") }
    func setBuildQueue(_ patch: BuildQueuePatch) async throws -> BuildQueueState {
        try await send("/api/build-queue", method: "PUT", body: patch)
    }
    /// 기다리는 빌드를 맨 앞으로.
    func skipBuildQueue(ticket: String) async throws -> BuildQueueState {
        try await request("/api/build-queue/\(Self.segment(ticket))/skip", method: "POST")
    }

    // MARK: 바뀐 파일
    func changeSources(projectID: String) async throws -> ChangeSourceList { try await request(project(projectID) + "/changes", timeout: 30) }
    /// scope 가 nil 이면 서버가 그 출처의 처음 구간을 고른다.
    func changes(projectID: String, source: String, scope: ChangeScope?) async throws -> ChangeSet {
        let query = scope.map { "?scope=\(Self.segment($0.rawValue))" } ?? ""
        return try await request(project(projectID) + "/changes/\(Self.segment(source))" + query, timeout: 30)
    }
    /// 그 사이 바뀌었으면 409 changes_stale.
    func changedFile(projectID: String, source: String, key: String, path: String, from: Int = 0) async throws -> FileDiff {
        try await request(project(projectID) + "/changes/\(Self.segment(source))/file?key=\(Self.segment(key))&path=\(Self.segment(path))&from=\(from)", timeout: 30)
    }
    func changedImage(projectID: String, source: String, key: String, path: String, side: ReviewSide) async throws -> Data {
        try await raw(project(projectID) + "/changes/\(Self.segment(source))/blob?key=\(Self.segment(key))&path=\(Self.segment(path))&side=\(side.rawValue)", timeout: 60).0
    }
    func sendReview(projectID: String, request review: ReviewRequest) async throws -> Message {
        try await send(project(projectID) + "/changes/review", body: review, timeout: 60)
    }

    // MARK: 되돌리기
    func checkpoints(memberID: String) async throws -> [CheckpointItem] { try await request("/api/members/\(Self.segment(memberID))/checkpoints") }
    func restorePlan(checkpointID: String) async throws -> RestorePlan { try await request("/api/checkpoints/\(Self.segment(checkpointID))/plan", timeout: 30) }
    func restore(checkpointID: String, request body: RestoreRequest) async throws -> RestoreResult {
        try await send("/api/checkpoints/\(Self.segment(checkpointID))/restore", body: body, timeout: 60)
    }
    /// id 는 다시 보내도 한 번만 하게 하는 값이다.
    func undoRestore(restoreID: String, id: String) async throws -> RestoreResult {
        try await send("/api/restores/\(Self.segment(restoreID))/undo", body: ["id": id], timeout: 60)
    }

    // MARK: GitHub
    func github(projectID: String) async throws -> GitHubStatus { try await request(project(projectID) + "/github", timeout: 30) }
    func assignGitHubIssue(projectID: String, number: Int, request body: GitHubIssueAssignRequest) async throws -> Message {
        try await send(project(projectID) + "/github/issues/\(number)/assign", body: body, timeout: 60)
    }
    func gitHubIssues(projectID: String) async throws -> GitHubIssueList { try await request(project(projectID) + "/github/issues", timeout: 30) }
    func gitHubThreads(projectID: String, target: String) async throws -> GitHubThreadList {
        try await request(project(projectID) + "/github/targets/\(Self.segment(target))/threads", timeout: 30)
    }
    /// 고른 리뷰 의견을 맡은 팀장에게. 그 사이 풀린 것이 있으면 409 changes_stale.
    func assignGitHubThreads(projectID: String, target: String, request body: GitHubThreadsAssignRequest) async throws -> Message {
        try await send(project(projectID) + "/github/targets/\(Self.segment(target))/threads/assign", body: body, timeout: 60)
    }
    /// PR 이 합쳐진 뒤 이 Mac 의 기준 브랜치와 그 작업본을 맞춘다.
    func syncGitHubBase(projectID: String, target: String) async throws -> GitHubSyncResult {
        try await request(project(projectID) + "/github/targets/\(Self.segment(target))/sync-base", method: "POST", timeout: 120)
    }

    // MARK: 켜 둔 프로그램과 남은 프로그램
    func runs(projectID: String) async throws -> ProgramRunList { try await request(project(projectID) + "/runs") }
    /// lines 가 nil 이면 서버의 처음 값.
    func runLogs(id: String, lines: Int? = nil) async throws -> ProgramRunLogs {
        try await request("/api/runs/\(Self.segment(id))/logs" + (lines.map { "?lines=\($0)" } ?? ""))
    }
    /// 팀장이 저장한 명령을 다시 켠다.
    func startRun(id: String) async throws -> ProgramRun { try await request("/api/runs/\(Self.segment(id))/start", method: "POST", timeout: 60) }
    func stopRun(id: String) async throws -> ProgramRun { try await request("/api/runs/\(Self.segment(id))/stop", method: "POST", timeout: 60) }
    func previewTicket(runID: String) async throws -> PreviewTicket { try await request("/api/runs/\(Self.segment(runID))/preview", method: "POST") }
    func leftovers() async throws -> LeftoverList { try await request("/api/host/leftovers", timeout: 30) }
    /// 한 번에 200개까지.
    func stopLeftovers(ids: [String]) async throws -> LeftoverStopResult {
        try await send("/api/host/leftovers/stop", body: ["ids": ids], timeout: 60)
    }
}
