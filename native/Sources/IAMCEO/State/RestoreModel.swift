import Foundation
import Observation

/// 되돌리기 화면이 서버에 묻는 것. 시험이 바꿔 넣는다.
protocol RestoreService: Sendable {
    func checkpoints(memberID: String) async throws -> [CheckpointItem]
    func restorePlan(checkpointID: String) async throws -> RestorePlan
    func restore(checkpointID: String, request body: RestoreRequest) async throws -> RestoreResult
    func undoRestore(restoreID: String, id: String) async throws -> RestoreResult
}
extension APIClient: RestoreService {}

/// 취소할 수 있는 되돌리기. 서버의 목록에는 없어서 이 기기에 적어 둔다(화면을 닫았다 열어도 취소할 수 있게).
struct RestoreUndo: Codable, Equatable, Sendable {
    var restoreID: String
    var label: String
    var files: Int
    /// 취소 요청의 id. 답을 잃고 다시 눌러도 한 번만 한다.
    var request = UUID().uuidString
}

/// 0.4.0 되돌리기: 팀장 한 명의 지난 지시와, 그 지시 전으로 돌리는 일.
@MainActor @Observable final class RestoreModel {
    let memberID: String
    private(set) var items: [CheckpointItem] = []
    private(set) var loaded = false
    private(set) var failure: String?
    /// 고른 지시와 그 계획(무엇이 돌아가고 무엇이 남는지).
    private(set) var picked: CheckpointItem?
    private(set) var plan: RestorePlan?
    private(set) var working = false
    /// 방금 한 일의 결과.
    private(set) var note: String?
    private(set) var undo: RestoreUndo?
    @ObservationIgnored private var request = UUID().uuidString
    @ObservationIgnored private var ticket = 0
    @ObservationIgnored private let defaults: UserDefaults?

    init(memberID: String, defaults: UserDefaults?) {
        self.memberID = memberID; self.defaults = defaults
        undo = defaults?.data(forKey: Self.key(memberID)).flatMap { try? JSONDecoder().decode(RestoreUndo.self, from: $0) }
    }
    private static func key(_ memberID: String) -> String { "iamceo.restoreUndo.v1." + memberID }
    private func keep(_ next: RestoreUndo?) {
        undo = next
        if let data = next.flatMap({ try? JSONEncoder().encode($0) }) { defaults?.set(data, forKey: Self.key(memberID)) } else { defaults?.removeObject(forKey: Self.key(memberID)) }
    }

    /// 되돌리기를 눌러도 되는가: 되돌릴 파일이 있고, 같은 폴더에서 일하는 팀장이 없다.
    var canRestore: Bool { !working && plan?.restore.isEmpty == false && plan?.busy.isEmpty == true }

    func load(_ service: (any RestoreService)?) async {
        guard let service else { return }
        do { items = try await service.checkpoints(memberID: memberID); loaded = true; if picked == nil { failure = nil } } catch {
            if !Task.isCancelled, picked == nil { failure = friendlyLoadError(error, what: "지난 지시", verb: "불러오지") }
        }
    }

    func pick(_ item: CheckpointItem, service: (any RestoreService)?) async {
        picked = item; note = nil; failure = nil
        await loadPlan(service)
    }
    func back() {
        guard !working else { return }
        ticket &+= 1
        picked = nil; plan = nil; failure = nil
    }

    /// 계획을 새로 읽으면 다른 되돌리기다. 요청 id 도 새로 만든다.
    func loadPlan(_ service: (any RestoreService)?) async {
        guard let service, let picked else { return }
        ticket &+= 1
        let mine = ticket
        plan = nil
        do {
            let next = try await service.restorePlan(checkpointID: picked.id)
            guard mine == ticket else { return }
            plan = next; request = UUID().uuidString
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            failure = Self.reason(error) ?? friendlyLoadError(error, what: "되돌릴 내용", verb: "불러오지")
        }
    }

    func restore(_ service: (any RestoreService)?) async {
        guard let service, let picked, let plan, canRestore else { return }
        working = true; failure = nil
        do {
            let result = try await service.restore(checkpointID: picked.id, request: RestoreRequest(id: request, key: plan.key))
            working = false
            keep(result.canUndo ? RestoreUndo(restoreID: result.id, label: picked.label, files: result.restored) : nil)
            back()
            note = String(localized: "파일 \(result.restored)개를 되돌렸어요")
            await load(service)
        } catch {
            working = false
            let code = (error as? APIError)?.code
            failure = Self.reason(error) ?? String(localized: "되돌린 결과를 확인하지 못했어요. 다시 누르면 같은 되돌리기를 이어서 확인해요.")
            // 그사이 달라졌거나 누가 일을 시작했다. 지금의 계획을 다시 보인다(되돌리기는 다시 눌러야 한다).
            if code == "restore_changed" || code == "restore_busy" { await loadPlan(service) }
        }
    }

    func cancelRestore(_ service: (any RestoreService)?) async {
        guard let service, let undo, !working else { return }
        working = true; failure = nil; note = nil
        do {
            let result = try await service.undoRestore(restoreID: undo.restoreID, id: undo.request)
            working = false
            keep(nil)
            note = String(localized: "되돌리기를 취소해 파일 \(result.restored)개가 돌아왔어요")
            await load(service)
        } catch {
            working = false
            switch (error as? APIError)?.code {
            case "restore_changed": failure = String(localized: "되돌린 뒤에 파일이 또 바뀌어 취소할 수 없어요. 바뀐 파일은 없어요.")
            case "restore_unavailable", "not_found": keep(nil); failure = String(localized: "보관 기간이 지났거나 이미 취소한 되돌리기예요.")
            default: failure = Self.reason(error) ?? String(localized: "취소한 결과를 확인하지 못했어요. 다시 눌러 확인해 주세요.")
            }
        }
    }

    /// 서버가 말한 이유. 답을 받지 못했거나 서버가 이유를 주지 않았으면 nil.
    private static func reason(_ error: any Error) -> String? {
        guard let api = error as? APIError, api.status >= 400, api.status < 500, !api.message.isEmpty else { return nil }
        return friendlyError(api.message, code: api.code)
    }
}

/// 화면에 쓰는 말.
enum RestoreText {
    /// 목록 줄에서 되돌릴 수 없는 이유.
    static func blocked(_ item: CheckpointItem) -> String {
        if let note = item.note, !note.isEmpty { return note }
        return switch item.why {
        case .together: String(localized: "다른 팀장과 함께 고쳐서 되돌릴 수 없어요")
        case .changedLater: String(localized: "그 뒤에 파일이 다시 바뀌어 되돌릴 수 없어요")
        case .large: String(localized: "5MB가 넘는 파일이라 되돌릴 수 없어요")
        case .expired: String(localized: "보관 기간이 지났어요")
        case .missing: String(localized: "그때의 파일이 남아 있지 않아요")
        case .folder, .link, .converted, .unknown, nil: String(localized: "되돌릴 수 있는 파일이 없어요")
        }
    }
    /// 그대로 두는 파일 묶음의 이름.
    static func kept(_ why: RestoreWhy) -> String {
        switch why {
        case .together: String(localized: "다른 팀장도 함께 고친 파일")
        case .changedLater: String(localized: "그 뒤에 다시 바뀐 파일")
        case .large: String(localized: "5MB가 넘는 파일")
        case .missing: String(localized: "그때의 내용이 남아 있지 않은 파일")
        case .folder: String(localized: "그 자리에 폴더가 생긴 파일")
        case .link: String(localized: "다른 파일을 가리키는 링크")
        case .converted: String(localized: "git 설정 때문에 내용이 달라질 수 있는 파일")
        case .expired: String(localized: "보관 기간이 지난 파일")
        case .unknown: String(localized: "되돌릴 수 없는 파일")
        }
    }
    /// 되돌리면 이 파일이 어떻게 되는가. status 는 지시가 한 일이라, 되돌리기는 그 반대다.
    static func effect(_ file: ChangeFile) -> String {
        switch file.status {
        case .added: String(localized: "이 지시가 만든 파일이라 지워져요")
        case .deleted: String(localized: "지운 파일이 다시 생겨요")
        default: String(localized: "지시 전 내용으로 돌아가요")
        }
    }
    /// 이유마다 묶되 처음 나온 차례를 지킨다.
    static func groups(_ keep: [RestoreKeep]) -> [(why: RestoreWhy, paths: [String])] {
        var order: [RestoreWhy] = [], paths: [RestoreWhy: [String]] = [:]
        for item in keep {
            if paths[item.why] == nil { order.append(item.why) }
            paths[item.why, default: []].append(item.path)
        }
        return order.map { ($0, paths[$0] ?? []) }
    }
}

extension AppStore {
    /// 이 프로젝트가 되돌리기 지점을 남기는가. 아니면 묻지도 그리지도 않는다.
    var usesCheckpoints: Bool { serverFeatures.checkpoints && !isDemo && !isArchive && stateProjectID == selectedProjectID && stateProject?.flow?.checkpoints == true }
}
