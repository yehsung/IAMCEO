import Foundation

/// 0.3.5: 바뀐 칸만 받기(서버 server/sync-parts.ts, capabilities.syncParts).
///
/// 앱은 앞서 받은 답의 지문을 머리글로 보내고, 서버는 지문이 같은 칸(`same`)을 빼고 답한다. 뺀 칸은 앞서 받은 답에서 가져와
/// SyncSnapshot 을 늘 다 채운다. 그래서 순번·쓰기 판 규칙(AppStore+Sync 의 readSnapshot)은 전체를 받을 때와 똑같이 돈다.
///
/// 지문은 서버가 실제로 보내는 글자에서 만든다. '글자가 같으면 같은 칸'이므로 답의 순서가 바뀌거나 서버가 다시 켜져도 뜻이 변하지 않는다.
struct SyncParts: Codable, Sendable, Equatable {
    /// 칸 이름(`bootstrap`·`revisions`·`state.<칸>`) → 지문. 뺀 칸도 모두 있다.
    var marks: [String: String]
    /// 앱이 가진 것과 같아 뺀 칸.
    var same: [String]

    static let header = "X-IAMCEO-Sync-Parts"
    private static let statePrefix = "state."
    /// 이 앱이 앞서 받은 것을 다시 쓸 줄 아는 칸. 여기 없는 칸의 지문은 보내지 않아 서버가 늘 싣는다.
    static let reusable: Set<String> = Set(ProjectState.partNames.map { statePrefix + $0 }).union(["bootstrap", "revisions"])
    /// 프로젝트 상태를 준 답이면 언제나 있어야 하는 칸. 빠진 답을 '비었다'로 읽지 않는다.
    private static let required = Set(ProjectState.partNames.subtracting(["deliveryNotices", "window"]).map { statePrefix + $0 })

    /// 앞서 받은 답이 없으면 "1" 뿐이다: 전체를 지문과 함께 받는다.
    static func headerValue(_ base: SyncSnapshot?) -> String {
        let marks = (base?.parts?.marks ?? [:]).filter { reusable.contains($0.key) }
        return marks.isEmpty ? "1" : "1 " + marks.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ",")
    }

    static func stateNames(_ kept: Set<String>) -> Set<String> {
        Set(kept.filter { $0.hasPrefix(statePrefix) }.map { String($0.dropFirst(statePrefix.count)) })
    }

    /// 앞서 받은 답에서 가져올 칸. 하나라도 어긋나면 실패한다: 뺐다는데 갖고 있지 않은 칸, 뺐다는 말도 없이 빠진 칸.
    func kept(in c: KeyedDecodingContainer<SyncSnapshot.CodingKeys>, requested: String?, base: SyncSnapshot?) throws -> Set<String> {
        func fail(_ reason: String) -> DecodingError {
            .dataCorruptedError(forKey: SyncSnapshot.CodingKeys.parts, in: c, debugDescription: reason)
        }
        let kept = Set(same)
        if !kept.isEmpty {
            guard let base, let old = base.parts?.marks, base.requestedProjectId == requested else { throw fail("Kept parts without a base") }
            for name in kept {
                guard Self.reusable.contains(name), let mark = marks[name], old[name] == mark else { throw fail("Kept part does not match") }
            }
        }
        struct Name: CodingKey {
            var stringValue: String
            var intValue: Int? { nil }
            init(stringValue: String) { self.stringValue = stringValue }
            init?(intValue: Int) { nil }
        }
        let hasState = try c.contains(.state) && !c.decodeNil(forKey: .state)
        let sent = hasState ? Set(try c.nestedContainer(keyedBy: Name.self, forKey: .state).allKeys.map { Self.statePrefix + $0.stringValue }) : []
        if hasState, !Self.required.isSubset(of: marks.keys) { throw fail("Missing state part") }
        for name in marks.keys where !kept.contains(name) {
            let present = name.hasPrefix(Self.statePrefix) ? sent.contains(name) : c.allKeys.contains { $0.stringValue == name }
            // 모르는 이름(더 새 서버)은 보지 않는다.
            if !present, Self.reusable.contains(name) { throw fail("Missing part") }
        }
        return kept
    }
}

extension CodingUserInfoKey {
    /// 앞서 받은 답(SyncSnapshot). 바뀐 칸만 온 답을 풀 때 나머지 칸을 여기서 가져온다.
    static let syncBase = CodingUserInfoKey(rawValue: "iamceo.sync.base")!
}

/// 프로젝트마다 앞서 받은 답. 연결 하나(APIClient)의 것이고 기기에 남기지 않는다. 받은 그대로만 두어 화면이 고친 값이 섞이지 않는다.
struct SyncPartsBases: Sendable {
    /// 서버가 뺀 칸을 믿고 이어 쓰는 가장 긴 시간. 지나면 한 번 전체를 받아 맞춘다(지문·합치기에 우리가 모르는 잘못이 있어도 여기서 끝난다).
    static let fullEvery: Duration = .seconds(600)
    private static let limit = 3
    struct Base: Sendable {
        let snapshot: SyncSnapshot
        /// 마지막으로 전체를 받은 때. 바뀐 칸만 받은 답은 바탕의 값을 물려받는다.
        let fullAt: ContinuousClock.Instant
    }
    private var bases: [(id: String, base: Base)] = []

    func usable(_ projectID: String, at now: ContinuousClock.Instant) -> Base? {
        bases.first { $0.id == projectID }.flatMap { $0.base.fullAt.advanced(by: Self.fullEvery) > now ? $0.base : nil }
    }

    /// `base`: 이 답을 부탁할 때 지문을 보낸 바탕(전체를 부탁했으면 nil).
    mutating func remember(_ snapshot: SyncSnapshot, projectID: String, on base: Base?, at now: ContinuousClock.Instant) {
        forget(projectID)
        // 서버가 다시 켜졌으면(순번이 새로 시작) 이어 쓰지 않고 다음에 전체를 받는다.
        guard snapshot.state != nil, snapshot.parts != nil, base == nil || base?.snapshot.cursor.epoch == snapshot.cursor.epoch else { return }
        bases.append((projectID, Base(snapshot: snapshot, fullAt: base?.fullAt ?? now)))
        if bases.count > Self.limit { bases.removeFirst() }
    }

    mutating func forget(_ projectID: String) { bases.removeAll { $0.id == projectID } }
    mutating func removeAll() { bases = [] }
}
