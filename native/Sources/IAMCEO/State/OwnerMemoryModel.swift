import Foundation
import Observation

/// 대표에 대한 기억을 읽고 고치는 길. 시험이 바꿔 넣는다.
protocol OwnerMemoryService: Sendable {
    func ownerMemories() async throws -> OwnerMemoryList
    func patchOwnerMemory(id: String, request: OwnerMemoryPatchRequest) async throws -> OwnerMemoryResult
    func deleteOwnerMemory(id: String) async throws -> OwnerMemoryResult
}
extension APIClient: OwnerMemoryService {}

/// 기억 화면의 상태. 화면을 열 때와 고치거나 지운 뒤에 다시 읽는다.
@MainActor @Observable final class OwnerMemoryModel {
    /// 고치기의 끝. changed 는 다른 곳에서 먼저 바뀐 지금의 기억이다.
    enum Outcome: Equatable { case done, changed(OwnerMemory), gone, failed(String) }
    /// 서버가 받는 길이.
    static let maxLength = 50

    private(set) var memories: [OwnerMemory]?
    private(set) var failure: String?
    private(set) var switching = false
    /// 켜고 끄기의 지금 모습. 저장 중이면 누른 값이다.
    private(set) var enabled = true
    @ObservationIgnored private var ticket = 0

    func load(_ service: (any OwnerMemoryService)?) async {
        guard let service else { return }
        ticket &+= 1
        let mine = ticket
        do {
            let next = try await service.ownerMemories()
            guard mine == ticket else { return }
            if memories != next.memories { memories = next.memories }
            if !switching { enabled = next.enabled }
            failure = nil
        } catch {
            guard mine == ticket, !Task.isCancelled else { return }
            failure = friendlyLoadError(error, what: "기억", verb: "불러오지")
        }
    }

    /// 누르면 바로 바뀌고, 저장하지 못하면 되돌린다.
    func setEnabled(_ on: Bool, save: @MainActor (Bool) async -> String?) async {
        guard !switching, on != enabled else { return }
        switching = true; enabled = on; failure = nil
        let problem = await save(on)
        // 앞서 떠난 읽기의 옛 값이 덮지 않게 한다.
        ticket &+= 1
        switching = false
        if let problem { enabled = !on; failure = problem }
    }

    static func cleaned(_ text: String) -> String { text.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
    static func canSave(_ text: String, of memory: OwnerMemory) -> Bool {
        let next = cleaned(text)
        return !next.isEmpty && next.count <= maxLength && next != memory.text
    }

    func save(_ text: String, of memory: OwnerMemory, service: (any OwnerMemoryService)?) async -> Outcome {
        guard let service else { return .failed(OwnerMemoryText.offline) }
        do {
            let saved = try await service.patchOwnerMemory(id: memory.id, request: OwnerMemoryPatchRequest(expectedRevision: memory.revision, text: Self.cleaned(text))).memory
            replace(saved)
            await load(service)
            return .done
        } catch {
            if let api = error as? APIError {
                if let now = api.changedMemory {
                    replace(now)
                    // 앞서 저장됐는데 답만 잃은 것이면 끝난 것이다.
                    return now.text == Self.cleaned(text) ? .done : .changed(now)
                }
                if api.code == "memory_not_found" { await load(service); return .gone }
            }
            return .failed(Self.reason(error) ?? String(localized: "저장한 결과를 확인하지 못했어요. 다시 눌러 주세요."))
        }
    }

    /// 성공이면 nil, 실패면 보일 이유.
    func remove(_ memory: OwnerMemory, service: (any OwnerMemoryService)?) async -> String? {
        guard let service else { return OwnerMemoryText.offline }
        do {
            _ = try await service.deleteOwnerMemory(id: memory.id)
            ticket &+= 1
            memories?.removeAll { $0.id == memory.id }
            await load(service)
            return nil
        } catch { return Self.reason(error) ?? String(localized: "지운 결과를 확인하지 못했어요. 다시 눌러 주세요.") }
    }
    /// 목록에서 바로 지울 때: 이유를 목록 위에 보인다.
    func removeFromList(_ memory: OwnerMemory, service: (any OwnerMemoryService)?) async {
        if let problem = await remove(memory, service: service) { failure = problem }
    }

    private func replace(_ memory: OwnerMemory) {
        ticket &+= 1
        if let index = memories?.firstIndex(where: { $0.id == memory.id }) { memories?[index] = memory }
    }
    private static func reason(_ error: any Error) -> String? {
        (error as? APIError).flatMap { $0.status == 0 || $0.message.isEmpty ? nil : friendlyError($0.message, code: $0.code) }
    }
}

/// '대표님'이 든 글은 화면이 store.calling 으로 부르는 이름에 맞춘다.
enum OwnerMemoryText {
    static var title: String { String(localized: "대표님에 대한 기억") }
    static var toggle: String { String(localized: "대표님에 대해 기억하기") }
    static var shared: String { String(localized: "모든 프로젝트의 비서가 함께 봐요") }
    static var off: String { String(localized: "꺼 두는 동안 비서가 보지 않아요") }
    static var offline: String { String(localized: "서버에 연결되면 고칠 수 있어요") }
    static func day(_ memory: OwnerMemory) -> String {
        parseISODate(memory.createdAt).map { appFormatted($0, ko: "yyyy년 M월 d일", en: "yMMMd") } ?? ""
    }
    /// 기한이 있는 기억: '12월 23일까지'. 지났으면 비서가 더 보지 않는다.
    static func until(_ memory: OwnerMemory, calendar: Calendar = .current) -> String? {
        let parts = (memory.until ?? "").split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3, let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12)) else { return nil }
        let day = appFormatted(date, ko: "M월 d일", en: "MMMd")
        return memory.ended == true ? String(localized: "\(day)까지였어요") : String(localized: "\(day)까지")
    }

    struct Mark: Equatable {
        let state: String
        let text: String
        let title: String
    }
    /// 비서 글의 표시. 모르는 바뀜이나 글이 빠진 것은 그리지 않는다.
    static func mark(_ memory: MessageOwnerMemory) -> Mark? {
        if memory.isProjectNote { return noteMark(memory) }
        if memory.change == .removed {
            let text = String(localized: "지운 기억")
            return Mark(state: text, text: "", title: text)
        }
        guard let text = memory.text.map({ plainOneLine($0) }), !text.isEmpty else { return nil }
        switch memory.change {
        case .added: return Mark(state: String(localized: "기억함"), text: text, title: String(localized: "기억함: \(text)"))
        case .updated: return Mark(state: String(localized: "고쳐 기억함"), text: text, title: String(localized: "고쳐 기억함: \(text)"))
        case .removed, .unknown: return nil
        }
    }
    /// 이 프로젝트에서 알아 둘 것을 적거나 지운 표시.
    private static func noteMark(_ memory: MessageOwnerMemory) -> Mark? {
        if memory.change == .removed {
            let text = String(localized: "알아 둘 것에서 지움")
            return Mark(state: text, text: "", title: text)
        }
        guard memory.change != .unknown, let text = memory.text.map({ plainOneLine($0) }), !text.isEmpty else { return nil }
        return Mark(state: String(localized: "알아 둠"), text: text, title: String(localized: "알아 둠: \(text)"))
    }
}
