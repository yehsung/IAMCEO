import Foundation
import Observation

/// 이 프로젝트에서 알아 둘 것을 읽고 지우는 길. 시험이 바꿔 넣는다.
protocol ProjectNoteService: Sendable {
    func projectNotes(projectID: String) async throws -> ProjectNoteList
    func deleteProjectNote(projectID: String, id: String) async throws -> ProjectNoteResult
}
extension APIClient: ProjectNoteService {}

/// 기억 화면 아래의 '이 프로젝트에서 알아 둘 것'. 보고 지우기만 한다. 고치기는 비서에게 말로 한다.
@MainActor @Observable final class ProjectNotesModel {
    private(set) var notes: [ProjectNote]?
    private(set) var failure: String?
    /// 지우는 중인 줄.
    private(set) var removing: Set<String> = []
    @ObservationIgnored private var projectID: String?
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

    func remove(_ note: ProjectNote, _ service: (any ProjectNoteService)?) async {
        guard let projectID, !removing.contains(note.id) else { return }
        guard let service else { failure = OwnerMemoryText.offline; return }
        removing.insert(note.id)
        defer { removing.remove(note.id) }
        do {
            _ = try await service.deleteProjectNote(projectID: projectID, id: note.id)
        } catch {
            guard projectID == self.projectID else { return }
            // 이미 없는 줄이면 목록만 다시 읽는다.
            if (error as? APIError)?.code != "memory_not_found" { failure = Self.reason(error); return }
        }
        guard projectID == self.projectID else { return }
        // 앞서 떠난 읽기의 옛 목록이 지운 줄을 되살리지 않게 한다.
        ticket &+= 1
        notes?.removeAll { $0.id == note.id }
        await load(projectID: projectID, service)
    }

    private static func reason(_ error: any Error) -> String {
        guard let api = error as? APIError, api.status != 0, !api.message.isEmpty else { return String(localized: "지운 결과를 확인하지 못했어요. 다시 눌러 주세요.") }
        return friendlyError(api.message, code: api.code)
    }
}

enum ProjectNotesText {
    static var title: String { String(localized: "이 프로젝트에서 알아 둘 것") }
    static func scope(_ project: String) -> String { project.isEmpty ? String(localized: "이 프로젝트의 비서만 봐요") : String(localized: "\(project) 비서만 봐요") }
    static var empty: String { String(localized: "아직 적어 둔 것이 없어요") }
    static var emptyDetail: String { String(localized: "\"인쇄소 담당자는 김 과장이야, 기억해 줘\"처럼 말하면 여기에 모여요") }
    static var confirm: String { String(localized: "이 내용을 지울까요?") }
    static var confirmDetail: String { String(localized: "비서가 더 떠올리지 않아요. 지난 대화의 글은 그대로 남아요.") }
    static func day(_ note: ProjectNote) -> String {
        parseISODate(note.createdAt).map { appFormatted($0, ko: "yyyy년 M월 d일", en: "yMMMd") } ?? ""
    }
}

extension AppStore {
    /// 알아 둘 것을 보일 프로젝트. 그 기능을 아는 서버의 비서 모드 프로젝트에만 있다(본사와 보관함에는 없다).
    var projectNotesID: String? {
        serverFeatures.projectMemory && projectSecretary != nil && !isArchive && stateProjectID == selectedProjectID ? selectedProjectID : nil
    }
}
