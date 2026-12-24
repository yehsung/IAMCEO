import Foundation
import Observation

/// 이 프로젝트에서 알아 둘 것을 읽고 고치고 지우는 길. 시험이 바꿔 넣는다.
protocol ProjectNoteService: Sendable {
    func projectNotes(projectID: String) async throws -> ProjectNoteList
    func patchProjectNote(projectID: String, id: String, request: ProjectNotePatchRequest) async throws -> ProjectNoteResult
    func deleteProjectNote(projectID: String, id: String) async throws -> ProjectNoteResult
}
extension APIClient: ProjectNoteService {}

/// 기억 화면 아래의 '이 프로젝트에서 알아 둘 것'. 보고 고치고 지운다. 새로 적기는 비서에게 말로 한다.
@MainActor @Observable final class ProjectNotesModel {
    /// 고치기의 끝. changed 는 다른 곳에서 먼저 바뀐 지금의 줄이다(OwnerMemoryModel.Outcome 과 같은 규칙).
    enum Outcome: Equatable { case done, changed(ProjectNote), gone, failed(String) }
    /// 서버가 받는 길이.
    nonisolated static let maxLength = 120

    private(set) var notes: [ProjectNote]?
    private(set) var failure: String?
    /// 지우는 중인 줄.
    private(set) var removing: Set<String> = []
    /// 지금 목록의 프로젝트.
    @ObservationIgnored private(set) var projectID: String?
    @ObservationIgnored private var ticket = 0

    /// projectID 가 nil 이면 이 프로젝트에는 그런 목록이 없다. 프로젝트가 바뀌면 앞 프로젝트의 줄을 바로 비운다.
    func load(projectID next: String?, _ service: (any ProjectNoteService)?) async {
        if next != projectID { projectID = next; notes = nil; failure = nil }
        ticket &+= 1
        let mine = ticket
        guard let next, let service else { return }
        do {
            let list = try await service.projectNotes(projectID: next).notes
            guard mine == ticket else { return }
            // 지운 줄(글이 빈 줄)은 목록에 오지 않지만, 와도 그리지 않는다.
            let shown = list.filter { !$0.text.isEmpty }
            if notes != shown { notes = shown }
            failure = nil
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            failure = friendlyLoadError(error, what: "알아 둘 것", verb: "불러오지")
        }
    }

    /// 서버처럼 글자 하나를 코드 포인트로 센다. 그림 글자가 많은 글이 여기서는 되고 서버에서 막히지 않게 한다.
    static func left(_ text: String) -> Int { maxLength - OwnerMemoryModel.cleaned(text).unicodeScalars.count }
    static func canSave(_ text: String, of note: ProjectNote) -> Bool {
        let next = OwnerMemoryModel.cleaned(text)
        return !next.isEmpty && left(text) >= 0 && next != note.text
    }

    /// project 는 그 줄을 연 프로젝트다. 고치는 사이 다른 프로젝트로 갔어도 그 줄의 프로젝트에 저장한다. 없으면 지금 목록의 것이다.
    func save(_ text: String, of note: ProjectNote, in project: String? = nil, _ service: (any ProjectNoteService)?) async -> Outcome {
        guard let projectID = project ?? self.projectID, let service else { return .failed(OwnerMemoryText.offline) }
        let next = OwnerMemoryModel.cleaned(text)
        do {
            let saved = try await service.patchProjectNote(projectID: projectID, id: note.id, request: ProjectNotePatchRequest(expectedRevision: note.revision, text: next)).note
            replace(note.id, with: saved, in: projectID)
            await reload(projectID, service)
            return .done
        } catch {
            if let api = error as? APIError {
                if let now = api.changedNote {
                    replace(note.id, with: now, in: projectID)
                    // 앞서 저장됐는데 답만 잃은 것이면 끝난 것이다.
                    return now.text == next ? .done : .changed(now)
                }
                if api.code == "memory_not_found" { await reload(projectID, service); return .gone }
            }
            return .failed(Self.reason(error) ?? String(localized: "저장한 결과를 확인하지 못했어요. 다시 눌러 주세요."))
        }
    }
    private func replace(_ id: String, with note: ProjectNote, in project: String) {
        guard project == projectID, let index = notes?.firstIndex(where: { $0.id == id }) else { return }
        // 앞서 떠난 읽기의 옛 목록이 덮지 않게 한다.
        ticket &+= 1
        if id != note.id, notes?.contains(where: { $0.id == note.id }) == true { notes?.remove(at: index) } else { notes?[index] = note }
    }
    /// 기다리는 사이 다른 프로젝트로 갔으면 그 목록을 건드리지 않는다.
    private func reload(_ project: String, _ service: any ProjectNoteService) async {
        if project == projectID { await load(projectID: project, service) }
    }

    /// 목록에서 바로 지울 때: 이유를 목록 위에 보인다.
    func remove(_ note: ProjectNote, _ service: (any ProjectNoteService)?) async {
        let project = projectID, outcome = await delete(note, service)
        guard project == projectID else { return }
        switch outcome {
        case .done, .gone: break
        case .changed: failure = ProjectNotesText.changed
        case .failed(let reason): failure = reason
        }
    }
    /// project 는 그 줄을 연 프로젝트다(save 와 같다). 그 사이 비서가 새 줄로 바꿨으면 지우지 않고 새 줄을 준다.
    func delete(_ note: ProjectNote, in project: String? = nil, _ service: (any ProjectNoteService)?) async -> Outcome {
        guard let projectID = project ?? self.projectID, !removing.contains(note.id) else { return .done }
        guard let service else { return .failed(OwnerMemoryText.offline) }
        removing.insert(note.id)
        defer { removing.remove(note.id) }
        do {
            _ = try await service.deleteProjectNote(projectID: projectID, id: note.id)
        } catch {
            let api = error as? APIError
            if let now = api?.changedNote { replace(note.id, with: now, in: projectID); return .changed(now) }
            // 이미 없는 줄이면 목록만 다시 읽는다.
            if api?.code != "memory_not_found" { return .failed(Self.reason(error) ?? String(localized: "지운 결과를 확인하지 못했어요. 다시 눌러 주세요.")) }
        }
        guard projectID == self.projectID else { return .done }
        // 앞서 떠난 읽기의 옛 목록이 지운 줄을 되살리지 않게 한다.
        ticket &+= 1
        notes?.removeAll { $0.id == note.id }
        await load(projectID: projectID, service)
        return .done
    }

    private static func reason(_ error: any Error) -> String? {
        (error as? APIError).flatMap { $0.status == 0 || $0.message.isEmpty ? nil : friendlyError($0.message, code: $0.code) }
    }
}

enum ProjectNotesText {
    static var title: String { String(localized: "이 프로젝트에서 알아 둘 것") }
    static func scope(_ project: String) -> String { project.isEmpty ? String(localized: "이 프로젝트의 비서만 봐요") : String(localized: "\(project) 비서만 봐요") }
    static var empty: String { String(localized: "아직 적어 둔 것이 없어요") }
    static var emptyDetail: String { String(localized: "\"인쇄소 담당자는 김 과장이야, 기억해 줘\"처럼 말하면 여기에 모여요") }
    static var confirm: String { String(localized: "이 내용을 지울까요?") }
    static var confirmDetail: String { String(localized: "비서가 더 떠올리지 않아요. 지난 대화의 글은 그대로 남아요.") }
    static var changed: String { String(localized: "방금 다른 곳에서 바뀌었어요") }
    static var edited: String { String(localized: "직접 고치셨어요") }
    static var firstWords: String { String(localized: "처음에 하신 말씀") }
    static func day(_ note: ProjectNote) -> String {
        parseISODate(note.createdAt).map { appFormatted($0, ko: "yyyy년 M월 d일", en: "yMMMd") } ?? ""
    }
    /// 줄 아래의 날짜. 고친 줄은 그렇게 적는다.
    static func meta(_ note: ProjectNote) -> String {
        [day(note), note.editedByOwner ? edited : ""].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

extension AppStore {
    /// 알아 둘 것을 보일 프로젝트. 그 기능을 아는 서버의 비서 모드 프로젝트에만 있다(본사와 보관함에는 없다).
    var projectNotesID: String? {
        serverFeatures.projectMemory && projectSecretary != nil && !isArchive && stateProjectID == selectedProjectID ? selectedProjectID : nil
    }
}
