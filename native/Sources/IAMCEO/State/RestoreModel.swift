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
    /// 취소 요청의 id. 답을 잃고 다시 눌러도 한 번만 한다. 서버가 거절하면 새로 만든다: 서버는 끝내지 못한 요청의 id 를 다시 받지 않는다.
    var request = UUID().uuidString
    var at = Date.now
}

/// 보냈지만 아직 답을 받지 못한 되돌리기. 보내기 전에 적어 두어, 답을 잃고 화면을 닫아도 결과를 확인하고 취소할 수 있다.
struct RestorePending: Codable, Equatable, Sendable {
    /// 요청의 id. 되돌린 뒤에는 서버에서 그 되돌리기의 id 이기도 하다.
    var id = UUID().uuidString
    var checkpointID: String
    var label: String
    var at = Date.now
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
    /// 결과를 모르는 되돌리기. 있는 동안에는 다른 지시를 고르지 않는다.
    private(set) var pending: RestorePending?
    /// 서버가 취소할 기록이 없다고 했다. 취소 기록을 대표가 직접 지울 수 있게 한다.
    private(set) var canForget = false
    @ObservationIgnored private var ticket = 0
    @ObservationIgnored private let defaults: UserDefaults?

    init(memberID: String, defaults: UserDefaults?) {
        self.memberID = memberID; self.defaults = defaults
        // 서버가 지운 뒤의 기록은 할 수 있는 일이 없다.
        let oldest = Date.now.addingTimeInterval(-Self.keepFor)
        undo = read(Self.undoKey, as: RestoreUndo.self).flatMap { $0.at > oldest ? $0 : nil }
        pending = read(Self.pendingKey, as: RestorePending.self).flatMap { $0.at > oldest ? $0 : nil }
    }
    /// 서버가 되돌린 기록을 두는 동안(server/checkpoints.ts 의 14일).
    private static let keepFor: TimeInterval = 14 * 86_400
    private static let undoKey = "iamceo.restoreUndo.v1.", pendingKey = "iamceo.restorePending.v1."
    private func read<Value: Decodable>(_ key: String, as type: Value.Type) -> Value? {
        defaults?.data(forKey: key + memberID).flatMap { try? JSONDecoder().decode(type, from: $0) }
    }
    private func write(_ value: (some Encodable)?, _ key: String) {
        if let data = value.flatMap({ try? JSONEncoder().encode($0) }) { defaults?.set(data, forKey: key + memberID) } else { defaults?.removeObject(forKey: key + memberID) }
    }
    private func keep(_ next: RestoreUndo?) { undo = next; canForget = false; write(next, Self.undoKey) }
    private func hold(_ next: RestorePending?) { pending = next; write(next, Self.pendingKey) }
    /// 되돌리기가 끝났다. 취소할 수 있게 적는다.
    private func finish(_ sent: RestorePending, _ result: RestoreResult) {
        hold(nil)
        keep(result.canUndo ? RestoreUndo(restoreID: result.id, label: sent.label, files: result.restored) : nil)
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
        guard pending == nil, !working else { return }
        picked = item; note = nil
        await loadPlan(service)
    }
    func back() {
        guard !working else { return }
        ticket &+= 1
        picked = nil; plan = nil; failure = nil
    }

    /// why 는 계획을 다시 읽는 이유(앞의 거절). 새 계획 위에 그대로 보인다.
    func loadPlan(_ service: (any RestoreService)?, because why: String? = nil) async {
        guard let service, let picked else { return }
        ticket &+= 1
        let mine = ticket
        plan = nil; failure = why
        do {
            let next = try await service.restorePlan(checkpointID: picked.id)
            guard mine == ticket else { return }
            plan = next
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            failure = why ?? Self.reason(error) ?? friendlyLoadError(error, what: "되돌릴 내용", verb: "불러오지")
        }
    }

    func restore(_ service: (any RestoreService)?) async {
        guard let service, let picked, let plan, canRestore else { return }
        // 답을 잃은 요청만 같은 id 로 다시 보낸다. 서버는 그 id 의 일을 한 번만 한다.
        let again = pending != nil, sent = pending ?? RestorePending(checkpointID: picked.id, label: picked.label)
        hold(sent)
        working = true; failure = nil
        do {
            let result = try await service.restore(checkpointID: picked.id, request: RestoreRequest(id: sent.id, key: plan.key))
            working = false
            finish(sent, result)
            back()
            note = String(localized: "파일 \(result.restored)개를 되돌렸어요")
            await load(service)
        } catch {
            working = false
            guard Self.refused(error, again: again) else {
                failure = Self.reason(error) ?? String(localized: "되돌린 결과를 확인하지 못했어요. 다시 누르면 같은 되돌리기를 이어서 확인해요.")
                return
            }
            hold(nil)
            let code = (error as? APIError)?.code
            let why = again && code == "restore_unavailable" ? String(localized: "앞서 누른 되돌리기는 끝나지 않았어요. 되돌리는 파일을 확인하고 다시 눌러 주세요.")
                : Self.reason(error) ?? String(localized: "되돌리지 못했어요. 되돌리는 파일을 확인하고 다시 눌러 주세요.")
            // 일부만 바뀐 채 멈췄으면 지금의 파일로는 계획을 바르게 셀 수 없다. 서버는 다음 되돌리기 앞에서 원래대로 돌려놓으므로, 보던 계획 그대로 다시 누르게 한다.
            if code == "restore_stopped" { failure = why } else { await loadPlan(service, because: why) }
        }
    }

    /// 답을 잃은 되돌리기가 끝났는지 같은 id 로 묻는다. 끝났으면 서버가 그 결과를 주고, 아니면 key 가 맞지 않아 아무 파일도 바꾸지 않는다.
    func confirm(_ service: (any RestoreService)?) async {
        guard let service, let pending, !working else { return }
        working = true; failure = nil; note = nil
        do {
            let result = try await service.restore(checkpointID: pending.checkpointID, request: RestoreRequest(id: pending.id, key: Self.askOnly))
            working = false
            finish(pending, result)
            note = String(localized: "파일 \(result.restored)개를 되돌렸어요")
            await load(service)
        } catch {
            working = false
            guard Self.refused(error, again: true) else {
                failure = Self.reason(error) ?? String(localized: "아직 결과를 확인하지 못했어요. 연결을 확인한 뒤 다시 눌러 주세요.")
                return
            }
            hold(nil)
            failure = String(localized: "앞서 누른 되돌리기는 끝나지 않았어요. 필요하면 지시를 다시 골라 주세요.")
        }
    }
    /// 계획의 key(40자)와 같을 수 없는 값.
    static let askOnly = "check"

    func cancelRestore(_ service: (any RestoreService)?) async {
        guard let service, var undo, !working else { return }
        working = true; failure = nil; note = nil; canForget = false
        do {
            let result = try await service.undoRestore(restoreID: undo.restoreID, id: undo.request)
            working = false
            keep(nil)
            note = String(localized: "되돌리기를 취소해 파일 \(result.restored)개가 돌아왔어요")
            await load(service)
        } catch {
            working = false
            if Self.refused(error, again: true) { undo.request = UUID().uuidString; keep(undo) }
            switch (error as? APIError)?.code {
            case "restore_changed": failure = String(localized: "되돌린 뒤에 파일이 또 바뀌어 취소할 수 없어요. 바뀐 파일은 없어요.")
            case "restore_stopped": failure = String(localized: "일부 파일만 바꾼 채 멈췄어요. '되돌리기 취소'를 다시 눌러 주세요.")
            case "restore_unavailable", "not_found":
                // 서버가 잠시 쓰지 못하거나 폴더를 읽지 못할 때도 같은 답이 온다. 기록은 대표가 지운다.
                canForget = true
                failure = String(localized: "지금은 취소할 수 없어요. 다시 눌러도 안 되면 이미 취소했거나 보관 기간이 지난 되돌리기예요.")
            default: failure = Self.reason(error) ?? String(localized: "취소한 결과를 확인하지 못했어요. 다시 눌러 확인해 주세요.")
            }
        }
    }
    func forgetUndo() {
        guard !working else { return }
        keep(nil); failure = nil
    }

    /// 이 요청이 되지 않은 것이 확실한가. 처음 보낸 것이면 4xx 답은 모두 그렇다. 답을 잃은 뒤 다시 보낸 것(again)이면 되돌리기가 준 이유만 믿는다:
    /// 접속 코드나 프로젝트 때문에 막힌 답은 앞의 요청이 끝났는지 말해 주지 않는다.
    private static func refused(_ error: any Error, again: Bool) -> Bool {
        guard let api = error as? APIError, (400..<500).contains(api.status) else { return false }
        return !again || api.code == "not_found" || api.code?.hasPrefix("restore_") == true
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
    var usesCheckpoints: Bool { serverFeatures.checkpoints && (!isDemo || LaunchOptions.promo) && !isArchive && stateProjectID == selectedProjectID && stateProject?.flow?.checkpoints == true }
}
