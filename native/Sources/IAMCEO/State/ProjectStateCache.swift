import Foundation

/// The payload is stored as bounded Data, so the inactive cache has a real byte ceiling,
/// independent of the number or size of file bodies in a ProjectState. Never persisted to disk.
struct ProjectStateCache {
    let countLimit: Int
    let byteLimit: Int
    private var entries: [String: Data] = [:]
    private var recency: [String] = []
    private(set) var byteCount = 0
    /// 방금 떠나 아직 인코딩 중인 상태. 그 사이 되돌아오면 이것을 그대로 쓴다. 인코딩이 끝나면 바이트로 바뀐다.
    private var leaving: [String: (token: UUID, state: ProjectState)] = [:]
    var count: Int { entries.count }
    init(countLimit: Int = 4, byteLimit: Int = 8 * 1024 * 1024) {
        self.countLimit = max(0, countLimit); self.byteLimit = max(0, byteLimit)
    }
    private func key(_ id: String, _ archived: Bool) -> String { "\(archived):\(id)" }
    /// Shared by the app and tests; generic so an Encodable probe can verify the actual executor.
    static func encode<Value: Encodable & Sendable>(_ value: Value) async -> Data? {
        await Task.detached(priority: .utility) { try? JSONEncoder().encode(value) }.value
    }
    mutating func insert(_ state: ProjectState) async {
        let encoded = await Self.encode(state)
        insert(state, encoded: encoded)
    }
    mutating func insert(_ state: ProjectState, encoded data: Data?) {
        let key = key(state.project.id, state.project.archived)
        removeKey(key)
        guard countLimit > 0, let data, data.count <= byteLimit else { return }
        while entries.count >= countLimit || byteCount + data.count > byteLimit {
            guard let victim = recency.first else { break }
            removeKey(victim)
        }
        entries[key] = data; byteCount += data.count; recency.append(key)
    }
    /// 떠나는 상태를 곧바로 맡긴다. 돌려준 표를 settle 에 넘겨 바이트로 바꾼다.
    mutating func hold(_ state: ProjectState) -> UUID? {
        guard countLimit > 0, byteLimit > 0 else { return nil }
        let key = key(state.project.id, state.project.archived), token = UUID()
        removeKey(key)
        leaving[key] = (token, state)
        return token
    }
    /// 그 사이 지웠거나 다시 맡겼으면(표가 다르면) 아무것도 하지 않는다.
    mutating func settle(_ state: ProjectState, token: UUID, encoded: Data?) {
        guard leaving[key(state.project.id, state.project.archived)]?.token == token else { return }
        insert(state, encoded: encoded)
    }
    mutating func value(projectID: String, archived: Bool) -> ProjectState? {
        let key = key(projectID, archived)
        if let left = leaving[key] { return left.state }
        guard let data = entries[key], let state = try? JSONDecoder().decode(ProjectState.self, from: data) else { return nil }
        recency.removeAll { $0 == key }; recency.append(key)
        return state
    }
    mutating func remove(projectID: String) { removeKey(key(projectID, false)); removeKey(key(projectID, true)) }
    private mutating func removeKey(_ key: String) {
        if let data = entries.removeValue(forKey: key) { byteCount -= data.count }
        recency.removeAll { $0 == key }
        leaving[key] = nil
    }
    mutating func removeAll() { entries = [:]; recency = []; byteCount = 0; leaving = [:] }
}
