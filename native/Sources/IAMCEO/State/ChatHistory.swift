import Foundation
import Observation

extension Message {
    /// Revisions order delivery snapshots, including explicit failed → queued retries.
    /// Legacy peers without revisions retain their arrival-order contract. Once a revision
    /// is known, an unversioned snapshot cannot erase it. Other message metadata still updates.
    func mergingDelivery(from current: Message?) -> Message {
        guard let current, id.utf8.elementsEqual(current.id.utf8),
              projectId.utf8.elementsEqual(current.projectId.utf8),
              let revision = current.deliveryRevision,
              deliveryRevision == nil || deliveryRevision! <= revision else { return self }
        var merged = self
        merged.delivery = current.delivery
        merged.deliveryNote = current.deliveryNote
        // 보류 코드는 문장과 같은 판에서 온다(서버는 둘을 함께 쓰고 판 번호를 올린다). 옛 판의 코드를 남기면 문장과 갈라진다.
        merged.deliveryCode = current.deliveryCode
        merged.deliveryRevision = revision
        if deliveryRevision == nil || deliveryRevision! < revision {
            merged.deliveryInfo = current.deliveryInfo
            // Z(0.2.6): 답 상태도 더 새 판(전달 판 번호가 큰 쪽)의 것이다. 늦게 온 옛 응답(보내기 응답 등)이 '답 쓰는 중'을 '보내는 중'으로
            // 되돌리지 않게. 판 번호가 같으면 지금처럼 나중에 온 쪽이다(같은 판 안에서 답 상태만 바뀐 사건 working → replied 는 그대로 반영).
            merged.reply = current.reply
        }
        return merged
    }
}

struct ChatHistoryKey: Hashable, Sendable {
    let namespace: String
    let connectionGeneration: UUID
    let projectID: String
    let scope: MessageScope
    var archived = false

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.namespace.utf8.elementsEqual(rhs.namespace.utf8) && lhs.projectID.utf8.elementsEqual(rhs.projectID.utf8)
            && lhs.connectionGeneration == rhs.connectionGeneration && lhs.archived == rhs.archived
            && scopeBytes(lhs.scope) == scopeBytes(rhs.scope)
    }
    func hash(into hasher: inout Hasher) {
        hasher.combine(Data(namespace.utf8)); hasher.combine(Data(projectID.utf8))
        hasher.combine(connectionGeneration); hasher.combine(archived); hasher.combine(Self.scopeBytes(scope))
    }
    /// Pass the selected project's roster. Removed member IDs remain valid historical scopes.
    /// 0.3.0 비서 모드(`secretary` 는 켜진 모드만, Project.secretaryMode): 받는 이 없음·비서는 대표 대화(.owner), PM 은 팀 소식(.team),
    /// 팀장은 지금처럼 그 팀장의 대화다. 모드가 꺼졌으면(nil) 지금 그대로다.
    static func normalizedScope(targetMemberID: String?, members: [Member], secretary: ProjectSecretary? = nil) -> MessageScope {
        if let secretary {
            guard let targetMemberID else { return .owner }
            let target = Data(targetMemberID.utf8)
            if secretary.memberId.map({ Data($0.utf8) == target }) == true
                || members.contains(where: { $0.kind == "secretary" && Data($0.id.utf8) == target }) { return .owner }
            if secretaryPM(secretary, members: members).map({ Data($0.utf8) == target }) == true { return .team }
            return .member(memberId: targetMemberID)
        }
        guard let targetMemberID else { return .project }
        let lead = members.first { $0.kind == "root" || $0.kind == "conductor" }
        return lead?.id.utf8.elementsEqual(targetMemberID.utf8) == true ? .project : .member(memberId: targetMemberID)
    }
    /// 이 칸의 내 글 위에 받는 이 꼬리표('{이름}에게')를 다는가. 여러 받는 이의 글이 함께 보이는 칸만 단다: 프로젝트 대화(모드가 꺼졌을 때,
    /// 총괄 id 를 골라도 같다), 0.3.0 비서 모드의 비서 칸(owner)과 팀 소식 칸(team: 대표가 PM·팀장을 골라 보낸 비상구 글이 함께 보인다).
    /// 한 직원의 대화(member)는 모든 글이 그 직원에게 간 것이라 달지 않는다. 모드가 꺼졌으면 예전 규칙(프로젝트 대화에서만)과 같다.
    static func showsTargets(in scope: MessageScope) -> Bool {
        switch scope {
        case .project, .owner, .team: return true
        case .member, .unknown: return false
        }
    }
    /// 0.3.0: 비서 모드의 PM(팀 소식 칸의 받는 이). 서버가 준 pmId, 없으면 명부의 총괄.
    static func secretaryPM(_ secretary: ProjectSecretary, members: [Member]) -> String? {
        secretary.pmId ?? members.first { $0.kind == "conductor" || $0.kind == "root" }?.id
    }
    /// 0.3.0: 이 글을 보이는 대화. 모드가 켜졌을 때만 쓴다: 팀장이 쓰거나 팀장에게 쓴 글은 그 팀장의 대화, 팀 소식 칸의 글
    /// (channel 'team': PM·팀장 글, 팀 운영 시스템 글, 대표가 비상구로 PM 에게 직접 보낸 글)은 팀 소식,
    /// 그 밖(channel 없음: 대표가 비서에게 보낸 글·비서 글·대표에게 하는 시스템 글)은 대표 대화다.
    static func scope(for message: Message, members: [Member], secretary: ProjectSecretary) -> MessageScope {
        let worker = [message.targetMemberId, message.memberId].compactMap { $0 }.first { id in
            members.contains { $0.kind == "worker" && $0.id.utf8.elementsEqual(id.utf8) }
        }
        if let worker { return .member(memberId: worker) }
        return message.isTeamChannel ? .team : .owner
    }
    /// 0.3.0: 모드에서 받는 이 `target` 으로 보낸 내 글이 `thread` 칸에 놓이는가(서버의 채널과 같은 규칙). 받는 이 없음·비서는 대표 대화,
    /// PM 은 팀 소식, 팀장은 그 팀장 칸이고, PM·팀장을 고른 비상구 글은 channel 'team' 이라 팀장에게 보낸 것도 팀 소식에 놓인다.
    static func sent(to target: String?, shows thread: MessageScope, members: [Member], secretary: ProjectSecretary) -> Bool {
        let sent = normalizedScope(targetMemberID: target, members: members, secretary: secretary)
        if scopeBytes(sent) == scopeBytes(thread) { return true }
        if case .member = sent, case .team = thread { return true }
        return false
    }
    /// 0.3.0: 그 대화를 여는 받는 이(router.chatTarget). 대표 대화는 nil, 팀 소식은 PM, 팀장은 그 팀장이다.
    static func chatTarget(for scope: MessageScope, members: [Member], secretary: ProjectSecretary?) -> String? {
        switch scope {
        case .member(let id): return id
        case .team: return secretary.flatMap { secretaryPM($0, members: members) }
        default: return nil
        }
    }
    static func scopeBytes(_ scope: MessageScope) -> Data {
        switch scope {
        case .project: return Data([0])
        case .member(let id): return Data([1]) + Data(id.utf8)
        case .unknown(let kind): return Data([2]) + Data(kind.utf8)
        case .owner: return Data([3])
        case .team: return Data([4])
        }
    }
}

struct ChatHistoryAnchor: Equatable, Sendable {
    let messageID: String
    /// The row's top relative to the viewport, including a partially visible row's negative offset.
    let offset: Double
}

enum ChatHistoryChange: Sendable { case initial, prepend, append, update, restore }
enum ChatHistoryLoad: Equatable, Sendable { case initial, older, latest, bridge }
enum ChatHistoryFailure: Error, Equatable { case invalidPage, storeChanged }

struct ChatHistoryRequest: Equatable, Sendable {
    let generation: UUID
    let id: UUID
    let kind: ChatHistoryLoad
    let cursor: String?
    var limit: Int { kind == .initial || kind == .latest ? 200 : 100 }
}

/// A contiguous server-confirmed interval, local optimistic rows, and unplaced entity updates are separate.
/// Byte keys are deliberate: Swift String equality folds canonically equivalent Unicode, SQLite BINARY does not.
struct ChatHistory: Sendable {
    let key: ChatHistoryKey
    /// Written out: with private stored properties the synthesized memberwise initializer is private on Swift 6.3
    /// (the CI runner's compiler), internal only from 6.4 on.
    init(key: ChatHistoryKey) { self.key = key }
    private(set) var generation = UUID()
    private(set) var initialized = false
    private(set) var nextCursor: String?
    private(set) var hasOlder = false
    private(set) var loading: ChatHistoryRequest?
    private(set) var error: String?
    private(set) var storeChanged = false
    private(set) var unreadCount = 0
    private(set) var change: ChatHistoryChange = .initial
    var anchor: ChatHistoryAnchor?
    var pinnedToBottom = true
    private var confirmed: [Data: Message] = [:] { didSet { sorted = SortedRows() } }
    private var optimistic: [Data: Message] = [:] { didSet { sorted = SortedRows() } }
    /// 정렬한 목록은 내용이 바뀔 때만 다시 만든다. 화면은 스크롤 프레임마다 items를 읽는다.
    private final class SortedRows: @unchecked Sendable {
        private let lock = NSLock()
        private var rows: [Message]?
        func value(_ make: () -> [Message]) -> [Message] {
            lock.lock(); defer { lock.unlock() }
            if let rows { return rows }
            let made = make()
            rows = made
            return made
        }
    }
    private var sorted = SortedRows()
    private var overlay: [Data: Message] = [:]
    private var journal: [Message] = []
    private struct Bridge: Sendable {
        var items: [Data: Message]
        var cursor: String?
        let anchors: Set<Data>
        let oldTail: Message?
        let oldIDs: Set<Data>
    }
    private var bridge: Bridge?

    var isBridging: Bool { bridge != nil }
    /// 0.2.9: 아직 대화 기록의 자리에 놓이지 않은 채 실시간으로 받은 글(첫 쪽을 받는 중에 보낸 글 등). 대화창 미리 보기가 최근 글에 더해 보인다.
    var arrivals: [Message] { Array(overlay.values) }
    var items: [Message] {
        sorted.value {
            var rows = confirmed
            for (id, row) in optimistic where rows[id] == nil { rows[id] = row }
            return rows.values.sorted(by: Self.ordered)
        }
    }
    /// 실시간으로 받은 글이 이 대화에 이미 놓였거나, 이어 붙이는 중인 읽기가 놓아 줄 예정인가. false면 최신 쪽을 다시 읽어야 보인다.
    /// 읽는 중에 받은 글은 놓인 것으로 치지 않는다. 그 읽기가 실패하면 글이 화면에 나오지 않은 채 남기 때문이다.
    func settled(_ message: Message) -> Bool {
        guard contains(message) else { return true }
        return confirmed[Data(message.id.utf8)] != nil || bridge != nil
    }
    var confirmedItems: [Message] { confirmed.values.sorted(by: Self.ordered) }
    var optimisticIDs: [String] { optimistic.values.map(\.id) }

    static func ordered(_ lhs: Message, _ rhs: Message) -> Bool {
        if !lhs.at.utf8.elementsEqual(rhs.at.utf8) { return lhs.at.utf8.lexicographicallyPrecedes(rhs.at.utf8) }
        return lhs.id.utf8.lexicographicallyPrecedes(rhs.id.utf8)
    }
    func contains(_ message: Message) -> Bool {
        guard message.projectId.utf8.elementsEqual(key.projectID.utf8) else { return false }
        return key.scope.includes(message)
    }

    mutating func addOptimistic(_ message: Message) {
        guard contains(message), confirmed[Data(message.id.utf8)] == nil else { return }
        let id = Data(message.id.utf8)
        optimistic[id] = message.mergingDelivery(from: optimistic[id]).mergingDelivery(from: overlay[id])
            .mergingDelivery(from: bridge?.items[id])
    }

    /// WS and POST arrivals share this path; explicit retry transitions (failed → queued) remain valid.
    mutating func receive(_ message: Message) {
        guard contains(message) else { return }
        let id = Data(message.id.utf8)
        let message = message.mergingDelivery(from: optimistic[id]).mergingDelivery(from: confirmed[id])
            .mergingDelivery(from: overlay[id]).mergingDelivery(from: bridge?.items[id])
        let wasOptimistic = optimistic[id] != nil
        if wasOptimistic { optimistic[id] = message }
        if loading != nil { journal.append(message) }
        if confirmed[id] != nil {
            optimistic.removeValue(forKey: id)
            confirmed[id] = message
            change = .update
        } else if bridge != nil {
            overlay[id] = message
            if bridge!.items[id] != nil || bridge!.items.values.max(by: Self.ordered).map({ Self.ordered($0, message) }) == true {
                bridge!.items[id] = message
            }
        } else if loading?.kind == .latest || loading?.kind == .initial {
            overlay[id] = message
        } else if initialized, confirmed.isEmpty || confirmed.values.max(by: Self.ordered).map({ Self.ordered($0, message) }) == true {
            confirmed[id] = message
            optimistic.removeValue(forKey: id)
            change = .append
            if !pinnedToBottom && !wasOptimistic { unreadCount += 1 }
        } else {
            // An unknown historical delivery update is not proof of a contiguous interval.
            overlay[id] = message
        }
    }

    mutating func begin(_ kind: ChatHistoryLoad) -> ChatHistoryRequest? {
        guard loading == nil, !storeChanged else { return nil }
        switch kind {
        case .initial: guard !initialized else { return nil }
        case .older: guard initialized, bridge == nil, hasOlder, nextCursor != nil else { return nil }
        case .latest: guard initialized, bridge == nil else { return nil }
        case .bridge: guard bridge != nil, bridge?.cursor != nil else { return nil }
        }
        let cursor = kind == .older ? nextCursor : kind == .bridge ? bridge?.cursor : nil
        let request = ChatHistoryRequest(generation: generation, id: UUID(), kind: kind, cursor: cursor)
        loading = request; error = nil; journal = []
        return request
    }

    @discardableResult mutating func apply(_ page: MessagePage, request: ChatHistoryRequest) -> Bool {
        guard loading == request, request.generation == generation else { return false }
        guard page.projectId.utf8.elementsEqual(key.projectID.utf8), ChatHistoryKey.scopeBytes(page.scope) == ChatHistoryKey.scopeBytes(key.scope),
              page.items.count <= request.limit, page.items.allSatisfy(contains), (!page.hasOlder && page.nextCursor == nil)
                || (page.hasOlder && !page.items.isEmpty && page.nextCursor?.isEmpty == false && page.nextCursor != request.cursor) else {
            fail(ChatHistoryFailure.invalidPage, request: request)
            return false
        }
        let old = confirmed
        let knownIDs = Set(old.keys).union(optimistic.keys)
        let tail = old.values.max(by: Self.ordered)
        var rows: [Data: Message] = [:]
        for message in page.items {
            let id = Data(message.id.utf8)
            let buffered = overlay.removeValue(forKey: id)
            rows[id] = (buffered?.mergingDelivery(from: message) ?? message)
                .mergingDelivery(from: old[id]).mergingDelivery(from: bridge?.items[id])
        }
        // Revision order for delivery; legacy messages still use arrival order, never status ranking.
        for message in journal where rows[Data(message.id.utf8)] != nil {
            let id = Data(message.id.utf8)
            rows[id] = message.mergingDelivery(from: rows[id])
        }
        let arrivals = journal
        loading = nil; journal = []; error = nil
        switch request.kind {
        case .initial:
            confirmed = rows
            initialized = true; nextCursor = page.nextCursor; hasOlder = page.hasOlder
            confirmed = mergeBufferedTail(confirmed)
            change = .initial
        case .older:
            confirmed.merge(rows) { current, page in page.mergingDelivery(from: current) }
            nextCursor = page.nextCursor; hasOlder = page.hasOlder
            change = .prepend
        case .latest:
            if old.isEmpty {
                confirmed = rows
                nextCursor = page.nextCursor; hasOlder = page.hasOlder
                confirmed = mergeBufferedTail(confirmed)
                countNew(oldIDs: knownIDs, oldTail: tail)
            } else if !page.hasOlder && !Set(old.keys).isSubset(of: Set(rows.keys)) {
                bridge = Bridge(items: rows, cursor: nil, anchors: Set(old.keys), oldTail: tail, oldIDs: knownIDs)
                markStoreChanged()
            } else if !Set(rows.keys).isDisjoint(with: old.keys) {
                confirmed.merge(rows) { current, page in page.mergingDelivery(from: current) }
                confirmed = mergeBufferedTail(confirmed)
                countNew(oldIDs: knownIDs, oldTail: tail)
            } else {
                bridge = Bridge(items: rows, cursor: page.nextCursor, anchors: Set(old.keys), oldTail: tail, oldIDs: knownIDs)
                mergeBufferedBridgeTail()
            }
        case .bridge:
            guard var staged = bridge else { return false }
            staged.items.merge(rows) { current, page in page.mergingDelivery(from: current) }
            staged.cursor = page.nextCursor
            bridge = staged
            if !page.hasOlder && !staged.anchors.isSubset(of: Set(staged.items.keys)) {
                markStoreChanged()
            } else if !Set(rows.keys).isDisjoint(with: staged.anchors) {
                confirmed.merge(staged.items) { current, page in page.mergingDelivery(from: current) }
                confirmed = mergeBufferedTail(confirmed)
                bridge = nil
                countNew(oldIDs: staged.oldIDs, oldTail: staged.oldTail)
            } else if !page.hasOlder { markStoreChanged() }
        }
        // Retain events arriving during GET even when omitted from a stale page.
        // Updates to old visible IDs were already applied; no unread increments for replay.
        for message in arrivals {
            let id = Data(message.id.utf8)
            if confirmed[id] != nil { confirmed[id] = message.mergingDelivery(from: confirmed[id]) }
            if let staged = bridge?.items[id] { bridge?.items[id] = message.mergingDelivery(from: staged) }
        }
        for id in confirmed.keys { optimistic.removeValue(forKey: id) }
        return true
    }

    mutating func fail(_ failure: Error, request: ChatHistoryRequest) {
        guard loading == request, generation == request.generation else { return }
        loading = nil; journal = []
        if !(failure is CancellationError), (failure as? URLError)?.code != .cancelled {
            error = friendlyLoadError(failure, what: "대화", verb: "읽지")
        }
        finishInitialLoadIfIdle()
    }
    mutating func cancel() {
        generation = UUID(); loading = nil; journal = []
        finishInitialLoadIfIdle()
    }
    /// An interrupted initial read must expose the existing retry control, never an idle spinner.
    mutating func finishInitialLoadIfIdle() {
        guard !initialized, loading == nil, error == nil else { return }
        error = String(localized: "대화 불러오기가 중단되었습니다. 다시 불러오기를 눌러 주세요.")
    }
    mutating func jumpToLatest() { anchor = nil; pinnedToBottom = true; unreadCount = 0 }

    /// Explicit recovery only. Drafts/attempts are owned elsewhere and cannot be discarded here.
    mutating func restartFromLatest() {
        let staged = bridge
        cancel()
        confirmed = staged?.items ?? [:]
        bridge = nil; overlay = [:]; storeChanged = false; error = nil; unreadCount = 0; anchor = nil
        initialized = false; hasOlder = false; nextCursor = nil
        change = .restore
    }

    private mutating func markStoreChanged() {
        storeChanged = true; error = String(localized: "서버의 대화 기록이 변경되었습니다")
    }
    private mutating func countNew(oldIDs: Set<Data>, oldTail: Message?) {
        let count = confirmed.filter { id, row in !oldIDs.contains(id) && (oldTail.map { Self.ordered($0, row) } ?? true) }.count
        if !pinnedToBottom { unreadCount += count }
        change = count > 0 ? .append : .update
    }
    private mutating func mergeBufferedTail(_ source: [Data: Message]) -> [Data: Message] {
        var rows = source
        let oldest = rows.values.min(by: Self.ordered)
        for (id, row) in overlay where rows[id] != nil || oldest.map({ !Self.ordered(row, $0) }) == true || rows.isEmpty {
            rows[id] = row.mergingDelivery(from: rows[id]); overlay.removeValue(forKey: id); optimistic.removeValue(forKey: id)
        }
        return rows
    }
    private mutating func mergeBufferedBridgeTail() {
        guard var staged = bridge else { return }
        staged.items = mergeBufferedTail(staged.items)
        bridge = staged
    }
}

extension MessageScope {
    /// 이 범위가 보이는 글인가(프로젝트는 따로 본다). 서버 쪽 읽기와 같은 거르기다: 어긋나면 받은 쪽이 '기록이 바뀌었다'로 읽힌다.
    func includes(_ message: Message) -> Bool {
        switch self {
        case .project: return true
        case .member(let id):
            return message.memberId?.utf8.elementsEqual(id.utf8) == true || message.targetMemberId?.utf8.elementsEqual(id.utf8) == true
        // 0.3.0: 서버의 owner(channel IS NULL)·team(channel = 'team')과 같다.
        case .owner: return message.channel == nil
        case .team: return message.isTeamChannel
        case .unknown: return false
        }
    }
}

/// An around response is a separate interval: it must never manufacture a page cursor or bridge a history gap.
@MainActor @Observable
final class ChatMessageFocus {
    private(set) var messageID: String?
    private(set) var context: [Message]?
    private(set) var loading = false
    private(set) var error: String?
    private(set) var revision = UUID()
    private var flight = UUID()

    func clear() {
        flight = UUID(); messageID = nil; context = nil; loading = false; error = nil
        revision = UUID()
    }

    /// Returns a destination only for a valid project message outside the current conversation.
    @discardableResult
    func open(_ id: String, key: ChatHistoryKey, available: [Message], members: [Member] = [], secretary: ProjectSecretary? = nil,
              fetch: @Sendable () async throws -> [Message]) async -> MessageScope? {
        guard !Task.isCancelled else { return nil }
        let token = UUID()
        flight = token; messageID = nil; loading = true; error = nil
        let range = ChatHistory(key: key)
        // Keep an already opened around interval when following another correction within it.
        let known = (context ?? []) + available
        if known.contains(where: { $0.id.utf8.elementsEqual(id.utf8) && range.contains($0) }) {
            if context?.contains(where: { $0.id.utf8.elementsEqual(id.utf8) && range.contains($0) }) != true { context = nil }
            loading = false; messageID = id; revision = UUID()
            return nil
        }
        do {
            let rows = try await fetch()
            try Task.checkCancellation()
            guard flight == token else { return nil }
            guard rows.count <= 100, rows.allSatisfy({ $0.projectId.utf8.elementsEqual(key.projectID.utf8) }) else {
                throw ChatHistoryFailure.invalidPage
            }
            guard let message = rows.first(where: { $0.id.utf8.elementsEqual(id.utf8) }) else {
                context = nil; loading = false
                error = String(localized: "이 글은 다른 대화에 있습니다")
                return nil
            }
            if !range.contains(message) {
                clear()
                // 0.3.0: 비서 모드에서는 그 글이 있는 칸(팀장 대화·팀 소식·대표 대화)으로 간다.
                if let secretary { return ChatHistoryKey.scope(for: message, members: members, secretary: secretary) }
                let member = [message.memberId, message.targetMemberId].compactMap { $0 }.first { id in
                    members.contains { $0.kind == "worker" && $0.id.utf8.elementsEqual(id.utf8) }
                }
                return member.map { .member(memberId: $0) } ?? .project
            }
            var unique: [Data: Message] = [:]
            for row in rows where range.contains(row) { unique[Data(row.id.utf8)] = row }
            context = unique.values.sorted(by: ChatHistory.ordered)
            loading = false; messageID = id; revision = UUID()
        } catch {
            guard flight == token else { return nil }
            loading = false
            if !(error is CancellationError), (error as? URLError)?.code != .cancelled {
                self.error = friendlyLoadError(error, what: "대화", verb: "읽지")
            }
        }
        return nil
    }
}

extension APIClient {
    /// Archive and active reads use the same existing around contract, with no write or wake operation.
    func chatMessagesAround(projectID: String, messageID: String, archived: Bool) async throws -> [Message] {
        if !archived { return try await messagesAround(projectID: projectID, messageID: messageID, limit: 41) }
        return try await request("/api/projects/\(Self.segment(projectID))/archive/messages?around=\(Self.segment(messageID))&limit=41")
    }
}

/// Connection-scoped cache. The active range is unbounded; only two inactive ranges survive eviction.
@MainActor @Observable
final class ChatHistoryCache {
    private(set) var activeKey: ChatHistoryKey?
    private(set) var histories: [ChatHistoryKey: ChatHistory] = [:]
    private var recency: [ChatHistoryKey] = []
    /// 읽던 자리는 스크롤하는 내내 바뀐다. 관찰하지 않는 칸에 두어, 자리만 바뀔 때 대화 화면 전체를 다시 계산하지 않게 한다.
    @ObservationIgnored private var anchors: [ChatHistoryKey: ChatHistoryAnchor] = [:]

    func activate(_ key: ChatHistoryKey) {
        if let activeKey, activeKey != key { histories[activeKey]?.cancel() }
        activeKey = key
        if histories[key] == nil { histories[key] = ChatHistory(key: key) }
        recency.removeAll { $0 == key }; recency.append(key)
        while recency.count > 3 {
            let victim = recency.removeFirst()
            histories.removeValue(forKey: victim); anchors.removeValue(forKey: victim)
        }
    }
    func history(for key: ChatHistoryKey) -> ChatHistory? {
        guard var history = histories[key] else { return nil }
        if let anchor = anchors[key] { history.anchor = anchor }
        return history
    }
    func cancelLoad(for key: ChatHistoryKey) { histories[key]?.cancel() }
    func finishInitialLoadIfIdle(for key: ChatHistoryKey) { histories[key]?.finishInitialLoadIfIdle() }
    func receive(_ message: Message, namespace: String, connectionGeneration: UUID) {
        for key in Array(histories.keys) where key.namespace == namespace && key.connectionGeneration == connectionGeneration {
            histories[key]?.receive(message)
        }
    }
    func setReadingPosition(_ anchor: ChatHistoryAnchor?, pinned: Bool, for key: ChatHistoryKey) {
        guard let history = histories[key] else { return }
        if pinned {
            // 붙어 있을 때는 관찰되는 칸에 그대로 쓴다(ChatThread.swift 의 savePosition 참고).
            anchors[key] = nil
            histories[key]?.anchor = anchor; histories[key]?.pinnedToBottom = true
            histories[key]?.jumpToLatest()
            return
        }
        anchors[key] = anchor
        if history.pinnedToBottom { histories[key]?.pinnedToBottom = false }
    }
    func removeAll() { histories = [:]; anchors = [:]; recency = []; activeKey = nil }
    func invalidate(projectID: String) {
        for key in Array(histories.keys) where key.projectID == projectID {
            histories.removeValue(forKey: key); anchors.removeValue(forKey: key); recency.removeAll { $0 == key }
            if activeKey == key { activeKey = nil }
        }
    }

    /// Single flight includes the bridge queue. Each user continuation fetches at most three pages.
    func load(_ kind: ChatHistoryLoad, for key: ChatHistoryKey, using service: any MessageHistoryService,
              mergeDelivery: @MainActor (Message) -> Message = { $0 }) async {
        guard !Task.isCancelled, activeKey == key, let request = histories[key]?.begin(kind) else { return }
        await fetch(request, for: key, using: service, mergeDelivery: mergeDelivery)
        guard !Task.isCancelled, histories[key]?.generation == request.generation, histories[key]?.error == nil,
              kind == .latest || kind == .bridge else { return }
        for _ in 1..<3 {
            guard !Task.isCancelled, activeKey == key, histories[key]?.generation == request.generation,
                  let request = histories[key]?.begin(.bridge) else { break }
            await fetch(request, for: key, using: service, mergeDelivery: mergeDelivery)
            if histories[key]?.error != nil { break }
        }
    }
    private func fetch(_ request: ChatHistoryRequest, for key: ChatHistoryKey, using service: any MessageHistoryService,
                       mergeDelivery: @MainActor (Message) -> Message) async {
        do {
            try Task.checkCancellation()
            let page: MessagePage
            if key.archived {
                page = try await service.archivedMessagePage(projectID: key.projectID, scope: key.scope, cursor: request.cursor, limit: request.limit)
            } else {
                page = try await service.messagePage(projectID: key.projectID, scope: key.scope, cursor: request.cursor, limit: request.limit)
            }
            try Task.checkCancellation()
            guard histories[key]?.loading == request else { return }
            let merged = MessagePage(projectId: page.projectId, scope: page.scope, items: page.items.map { mergeDelivery($0) },
                                     nextCursor: page.nextCursor, hasOlder: page.hasOlder)
            histories[key]?.apply(merged, request: request)
        } catch {
            histories[key]?.fail(error, request: request)
        }
    }
}
