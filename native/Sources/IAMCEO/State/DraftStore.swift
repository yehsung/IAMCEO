import Foundation
import Observation

/// Shared persistence boundary. Tests inject a file URL (or disable persistence), never the user's defaults.
struct LocalStateStorage {
    let enabled: Bool
    let url: URL?
    let defaults: UserDefaults
    let key: String

    func read<T: Decodable>(_ type: T.Type) throws -> T? {
        guard enabled else { return nil }
        let data: Data?
        if let url {
            data = FileManager.default.fileExists(atPath: url.path) ? try Data(contentsOf: url) : nil
        } else { data = defaults.data(forKey: key) }
        return try data.map { try JSONDecoder().decode(type, from: $0) }
    }

    func write<T: Encodable>(_ value: T) throws {
        guard enabled else { return }
        let data = try JSONEncoder().encode(value)
        if let url {
            #if os(iOS)
            try data.write(to: url, options: [.atomic, .completeFileProtectionUnlessOpen])
            #else
            try data.write(to: url, options: .atomic)
            #endif
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
            let handle = try FileHandle(forWritingTo: url)
            defer { try? handle.close() }
            try handle.synchronize()
        } else {
            defaults.set(data, forKey: key)
            guard defaults.synchronize() else { throw CocoaError(.fileWriteUnknown) }
        }
    }
}

/// 0.5.1: 입력칸 위의 답장 띠. 초안과 한 묶음이라 프로젝트를 옮기거나 앱을 껐다 켜도, 보내다 거절돼 글이 돌아와도 함께 남는다.
struct DraftReply: Codable, Sendable, Equatable {
    var messageID: String
    /// 원글이 내 글인가.
    var mine = false
    var kind = MessageQuote.Kind.text
    var preview = ""
    /// 서버가 아직 그 글을 돌려주지 않은 동안 말풍선에 그릴 요약.
    var quote: MessageQuote { MessageQuote(messageId: messageID, mine: mine, kind: kind, preview: preview) }
}

struct DraftSnapshot: Codable, Sendable {
    let namespace: String
    let key: String
    let generation: UUID
    let revision: Int
    let textRevision: Int
    let text: String
    let attachments: [Attachment]
    let attachmentRevisions: [String: Int]
    /// 0.5.1: 이 칸이 없던 판의 기록은 nil.
    var replyTo: DraftReply? = nil
}

struct DraftUploadToken: Sendable {
    let namespace: String
    let connectionGeneration: UUID
    let key: String
    let draftGeneration: UUID
}

struct DraftUploadFailure: Codable, Identifiable, Equatable {
    let id: UUID
    let name: String
    let detail: String
    // Optional so older notices remain readable; a display name alone cannot identify an original.
    let sourceID: String?
}

@MainActor @Observable
final class DraftStore {
    private struct EditorSession {
        let namespace: String
        let key: String
        let canRestore: () -> Bool
        let commit: () -> Void
        let synchronize: (DraftSnapshot) -> Void
        let moveCaretToEnd: () -> Void
    }
    @ObservationIgnored private var editors: [UUID: EditorSession] = [:]

    func registerEditor(id: UUID, key: String, canRestore: @escaping () -> Bool,
                        commit: @escaping () -> Void, synchronize: @escaping (DraftSnapshot) -> Void,
                        moveCaretToEnd: @escaping () -> Void = {}) {
        editors[id] = EditorSession(namespace: namespace, key: key, canRestore: canRestore,
                                    commit: commit, synchronize: synchronize, moveCaretToEnd: moveCaretToEnd)
    }
    func unregisterEditor(id: UUID) { editors.removeValue(forKey: id) }
    func commitEditors(for key: String) {
        for editor in Array(editors.values) where editor.namespace == namespace && editor.key == key { editor.commit() }
    }
    func moveEditorsCaretToEnd(for key: String) {
        for editor in Array(editors.values) where editor.namespace == namespace && editor.key == key { editor.moveCaretToEnd() }
    }
    private func synchronizeEditors(_ snapshot: DraftSnapshot) {
        for editor in Array(editors.values) where editor.namespace == snapshot.namespace && editor.key == snapshot.key {
            editor.synchronize(snapshot)
        }
    }
    func hasEditor(for sent: DraftSnapshot) -> Bool {
        editors.values.contains { $0.namespace == sent.namespace && $0.key == sent.key }
    }
    func canRestoreSubmission(_ sent: DraftSnapshot) -> Bool {
        _ = mark(sent.namespace, sent.key).state
        let record = stored[sent.namespace]?.records[sent.key]
        // 그 사이 새로 고른 답장에 옛 글이 붙지 않게, 새 띠가 서 있으면 되돌리지 않는다.
        return (record?.text.isEmpty ?? true) && (record?.attachments.isEmpty ?? true) && record?.replyTo == nil
            && editors.values.filter { $0.namespace == sent.namespace && $0.key == sent.key }.allSatisfy { $0.canRestore() }
    }
    func restoredSubmission(_ sent: DraftSnapshot, id: String) -> DraftSnapshot? {
        hosts[sent.namespace]?.handoffs?[id]?.restoredDraft
    }
    func matches(_ snapshot: DraftSnapshot) -> Bool {
        _ = mark(snapshot.namespace, snapshot.key).state
        guard let record = stored[snapshot.namespace]?.records[snapshot.key] else { return false }
        return record.generation == snapshot.generation && record.revision == snapshot.revision
    }
    func isCurrentGeneration(_ snapshot: DraftSnapshot) -> Bool {
        guard snapshot.namespace == namespace else { return false }
        _ = mark(snapshot.namespace, snapshot.key).state
        return stored[snapshot.namespace]?.records[snapshot.key]?.generation == snapshot.generation
    }

    private struct Record: Codable {
        var text = ""
        var attachments: [Attachment] = []
        var revision = 0
        var textRevision = 0
        var attachmentRevisions: [String: Int] = [:]
        var generation = UUID()
        // Optional for compatibility with drafts saved before upload notices were persisted.
        var uploadFailures: [DraftUploadFailure]?
        /// 0.5.1: 답장 띠. 앞 판이 적은 파일에는 없다.
        var replyTo: DraftReply?
        var isEmpty: Bool { text.isEmpty && attachments.isEmpty && (uploadFailures ?? []).isEmpty && replyTo == nil }
    }
    private struct Handoff: Codable {
        var restoredDraft: DraftSnapshot?
    }
    private struct Host: Codable {
        var records: [String: Record] = [:]
        var memos: [String: String] = [:]
        var handoffs: [String: Handoff]?
        /// 0.4.0: 바뀐 줄에 쓰는 중인 의견(ReviewDraft.storeKey 마다). 앞 판이 적은 파일에는 없다.
        var reviews: [String: ReviewDraft]?
        /// 이 주소에서 마지막으로 확인한 서버의 ID. 같은 서버를 다른 주소로 붙으면 초안을 옮긴다.
        var serverID: String?
    }
    private(set) var namespace: String
    private(set) var connectionGeneration = UUID()
    private(set) var persistenceError: String?
    /// 초안 전체의 본체. 화면은 아래 칸별 읽기(`text(for:)`·`files(for:)`·`memo(for:)` …)를 거쳐 자기 칸이 바뀔 때만 알림을 받는다.
    @ObservationIgnored private var stored: [String: Host] = [:]
    /// 전체를 읽는 길(`texts`·`pendingCount` …)은 무엇이 바뀌든 알림을 받는다.
    private var anyChange = 0
    private var hosts: [String: Host] {
        get { _ = anyChange; return stored }
        set { let old = stored; stored = newValue; notify(from: old) }
    }

    /// 줄 의견은 한 화면에서만 읽어 칸마다 나누지 않는다.
    private var reviewChange = 0

    /// 한 칸을 읽는 화면에 알리는 번호. 값마다 따로 있어 글을 쳐도 첨부만 보는 화면은 다시 계산되지 않는다.
    @MainActor @Observable
    fileprivate final class FieldMark {
        var text = 0
        var files = 0
        var failures = 0
        var reply = 0
        /// 번호·세대·비었는지.
        var state = 0
    }
    @MainActor @Observable
    fileprivate final class MemoMark { var value = 0 }
    private struct FieldID: Hashable { let namespace: String, key: String }
    /// 한 번이라도 읽은 칸만 있다. 읽지 않은 칸은 알릴 화면도 없다.
    @ObservationIgnored private var fieldMarks: [FieldID: FieldMark] = [:]
    @ObservationIgnored private var memoMarks: [FieldID: MemoMark] = [:]

    private func mark(_ namespace: String, _ key: String) -> FieldMark {
        let id = FieldID(namespace: namespace, key: key)
        if let mark = fieldMarks[id] { return mark }
        let mark = FieldMark()
        fieldMarks[id] = mark
        return mark
    }
    private func memoMark(_ namespace: String, _ id: String) -> MemoMark {
        let id = FieldID(namespace: namespace, key: id)
        if let mark = memoMarks[id] { return mark }
        let mark = MemoMark()
        memoMarks[id] = mark
        return mark
    }
    /// 값이 정말 달라진 칸에만 알린다. 어느 길로 바뀌었든(보내기, 되돌리기, 주소 옮기기) `hosts` 를 거치므로 빠지는 길이 없다.
    private func notify(from old: [String: Host]) {
        anyChange += 1
        for (id, mark) in fieldMarks {
            let a = old[id.namespace]?.records[id.key], b = stored[id.namespace]?.records[id.key]
            if a == nil && b == nil { continue }
            // String 의 == 는 NFC 와 NFD 를 같다고 본다. 입력칸은 글자 그대로를 맞춰야 하므로 바이트로 견준다.
            if !(a?.text ?? "").utf8.elementsEqual((b?.text ?? "").utf8) { mark.text += 1 }
            if (a?.attachments ?? []) != (b?.attachments ?? []) { mark.files += 1 }
            if (a?.uploadFailures ?? []) != (b?.uploadFailures ?? []) { mark.failures += 1 }
            if a?.replyTo != b?.replyTo { mark.reply += 1 }
            if a?.revision != b?.revision || a?.generation != b?.generation
                || a?.text.isEmpty != b?.text.isEmpty || a?.attachments.isEmpty != b?.attachments.isEmpty
                || (a?.replyTo == nil) != (b?.replyTo == nil) { mark.state += 1 }
        }
        if Set(old.keys).union(stored.keys).contains(where: { old[$0]?.reviews != stored[$0]?.reviews }) { reviewChange += 1 }
        for (id, mark) in memoMarks {
            let a = old[id.namespace]?.memos[id.key], b = stored[id.namespace]?.memos[id.key]
            if (a == nil) != (b == nil) || !(a ?? "").utf8.elementsEqual((b ?? "").utf8) { mark.value += 1 }
        }
    }
    /// 쓰던 글이나 첨부가 있는 칸. 글자마다가 아니라 비었다·찼다가 바뀔 때만 달라져, 대화 목록은 초안 글 대신 이것을 본다.
    private var filled: Set<String> = []
    /// 글자를 칠 때 저장을 이만큼 모은다(0 이면 바로). 보내기·첨부·지우기·주소 바꾸기는 늘 바로 저장한다.
    @ObservationIgnored private let textSaveDelay: Duration
    @ObservationIgnored private var pendingSave: Task<Void, Never>?
    @ObservationIgnored private let storage: LocalStateStorage
    @ObservationIgnored private var canPersist = true
    /// 0.2.7: forwardUploads 의 옛 열쇠 → 새 열쇠(이름 공간별). 저장하지 않는다.
    @ObservationIgnored private var uploadForwards: [String: String] = [:]
    /// 위 열쇠표가 바뀐 횟수. 올리는 중인 첨부를 그리는 화면(`uploadDestination`)이 새 열쇠를 바로 알게 한다.
    private var forwardRevision = 0

    init(persist: Bool = true, namespace: String = "unassigned", storageURL: URL? = nil, defaults: UserDefaults? = nil,
         persistMigration: Bool = true, textSaveDelay: Duration = .zero) {
        self.namespace = namespace
        self.textSaveDelay = textSaveDelay
        storage = LocalStateStorage(enabled: persist, url: storageURL, defaults: defaults ?? .standard, key: "iamceo.drafts.v2")
        do {
            if let saved = try storage.read([String: Host].self) { hosts = saved }
            else if persist, storageURL == nil {
                // Legacy drafts have no proven host. Keep them quarantined until explicitly selected, never copy into a host.
                let source = defaults ?? .standard
                var legacy = Host()
                for (key, text) in source.dictionary(forKey: "iamceo.chatDrafts") as? [String: String] ?? [:] {
                    let parts = key.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
                    let migratedKey = parts.count == 2
                        ? Self.key(project: parts[0] == "none" ? nil : String(parts[0]), target: parts[1] == "chief" ? nil : String(parts[1]))
                        : key
                    legacy.records[migratedKey] = Record(text: text)
                }
                legacy.memos = source.dictionary(forKey: "iamceo.decisionMemos") as? [String: String] ?? [:]
                hosts["unassigned"] = legacy
                if persistMigration { save() }
            }
        } catch { persistenceError = error.localizedDescription; canPersist = false }
        trackFilled()
    }

    /// Length prefixes distinguish nil from literal IDs, and prevent delimiter collisions.
    static func key(project: String?, target: String?) -> String {
        [project, target].map { $0.map { "\($0.utf8.count):\($0)" } ?? "-" }.joined(separator: "|")
    }

    /// Use serverId plus repository generation when available; otherwise use a verified endpoint's canonical origin.
    static func endpointNamespace(_ endpoint: ServerEndpoint) -> String {
        var parts = URLComponents(url: endpoint.url, resolvingAgainstBaseURL: false)!
        parts.scheme = parts.scheme?.lowercased()
        parts.host = parts.host?.lowercased()
        if (parts.scheme == "https" && parts.port == 443) || (parts.scheme == "http" && parts.port == 80) { parts.port = nil }
        parts.path = ""
        return parts.string!
    }

    func selectNamespace(_ value: String) {
        namespace = value
        connectionGeneration = UUID() // A → B → A must also invalidate old callbacks.
    }

    /// 지금 주소의 서버가 `serverID` 로 확인됐다. 같은 서버의 다른 주소(100.x ↔ ts.net)에서 쓰던 초안·결재 메모를 이 주소로 옮긴다.
    /// 이 주소에 이미 쓰던 것이 있는 칸은 건드리지 않는다(옛 주소에 그대로 남는다).
    func claim(serverID: String?) {
        guard let serverID, namespace != "unassigned" else { return }
        var here = hosts[namespace] ?? Host()
        let stamped = here.serverID == serverID
        here.serverID = serverID
        var moved: [String] = []
        for (address, host) in hosts where address != namespace && host.serverID == serverID {
            var rest = host
            for (key, record) in host.records where !record.isEmpty && here.records[key]?.isEmpty ?? true {
                var taken = record
                // 이 칸을 보던 편집 창의 옛 번호와 겹치지 않게 한다.
                taken.revision = max(record.revision, here.records[key]?.revision ?? 0) + 1
                taken.textRevision = taken.revision
                taken.attachmentRevisions = Dictionary(uniqueKeysWithValues: taken.attachments.map { ($0.id, taken.revision) })
                taken.generation = UUID()
                here.records[key] = taken
                rest.records[key] = Record(revision: record.revision + 1, textRevision: record.revision + 1)
                moved.append(key)
            }
            for (id, memo) in host.memos where !memo.isEmpty && (here.memos[id] ?? "").isEmpty {
                here.memos[id] = memo; rest.memos.removeValue(forKey: id)
            }
            for (key, review) in host.reviews ?? [:] where here.reviews?[key] == nil {
                here.reviews = (here.reviews ?? [:]).merging([key: review]) { mine, _ in mine }
                rest.reviews?.removeValue(forKey: key)
            }
            hosts[address] = rest
        }
        guard !stamped || !moved.isEmpty || here.memos != (hosts[namespace]?.memos ?? [:]) || here.reviews != hosts[namespace]?.reviews else { return }
        hosts[namespace] = here
        for key in moved { synchronizeEditors(snapshot(for: key)) }
        save()
    }

    var texts: [String: String] { (hosts[namespace]?.records ?? [:]).mapValues(\.text) }
    var attachments: [String: [Attachment]] { (hosts[namespace]?.records ?? [:]).mapValues(\.attachments) }
    var memos: [String: String] { hosts[namespace]?.memos ?? [:] }
    func text(for key: String) -> String {
        _ = mark(namespace, key).text
        return stored[namespace]?.records[key]?.text ?? ""
    }
    func files(for key: String) -> [Attachment] {
        _ = mark(namespace, key).files
        return stored[namespace]?.records[key]?.attachments ?? []
    }
    /// 0.5.1: 이 칸에 선 답장 띠.
    func reply(for key: String) -> DraftReply? {
        _ = mark(namespace, key).reply
        return stored[namespace]?.records[key]?.replyTo
    }
    func setReply(_ value: DraftReply?, for key: String) {
        guard value != reply(for: key) else { return }
        edit(key) { $0.replyTo = value }
    }
    /// 이 칸에 쓰던 글(빈칸만은 뺌)이나 첨부가 있는가. 띠만 선 칸은 쓰던 글이 아니다.
    func hasContent(for key: String) -> Bool { filled.contains(Self.fieldKey(namespace, key)) }
    func revision(for key: String) -> Int {
        _ = mark(namespace, key).state
        return stored[namespace]?.records[key]?.revision ?? 0
    }

    func setText(_ value: String, for key: String) {
        guard !value.utf8.elementsEqual(text(for: key).utf8) else { return }
        edit(key, typing: true) { record in record.text = value; record.textRevision = record.revision }
    }
    func addFile(_ file: Attachment, for key: String) {
        guard !files(for: key).contains(where: { $0.id == file.id }) else { return }
        edit(key) { record in
            record.attachments.append(file)
            record.attachmentRevisions[file.id] = record.revision
        }
    }
    func removeFile(_ id: String, for key: String) {
        guard files(for: key).contains(where: { $0.id == id }) else { return }
        edit(key) { record in
            record.attachments.removeAll { $0.id == id }
            record.attachmentRevisions.removeValue(forKey: id)
        }
    }
    func clear(_ key: String) {
        edit(key) { record in
            record.text = ""; record.attachments = []; record.attachmentRevisions = [:]; record.replyTo = nil
            record.textRevision = record.revision; record.generation = UUID()
        }
    }
    func snapshot(for key: String) -> DraftSnapshot {
        if hosts[namespace]?.records[key] == nil { edit(key) { _ in } }
        let record = hosts[namespace]!.records[key]!
        return DraftSnapshot(namespace: namespace, key: key, generation: record.generation, revision: record.revision,
                             textRevision: record.textRevision, text: record.text, attachments: record.attachments,
                             attachmentRevisions: record.attachmentRevisions, replyTo: record.replyTo)
    }

    /// The draft change and its receipt share one atomic file write. Replaying after a crash is harmless.
    @discardableResult func detachSubmission(_ sent: DraftSnapshot, id: String) throws -> Bool {
        guard hosts[sent.namespace]?.handoffs?[id] == nil else { return false }
        let detached = try updateSubmission {
            var detached = false
            var record = hosts[sent.namespace]?.records[sent.key] ?? Record()
            if record.generation == sent.generation, record.revision == sent.revision {
                record.revision += 1
                record.text = ""; record.attachments = []; record.attachmentRevisions = [:]; record.replyTo = nil
                record.textRevision = record.revision
                record.generation = UUID()
                hosts[sent.namespace, default: Host()].records[sent.key] = record
                detached = true
            }
            if hosts[sent.namespace]?.handoffs == nil { hosts[sent.namespace, default: Host()].handoffs = [:] }
            hosts[sent.namespace]?.handoffs?[id] = Handoff()
            return detached
        }
        if detached {
            let record = hosts[sent.namespace]!.records[sent.key]!
            synchronizeEditors(DraftSnapshot(namespace: sent.namespace, key: sent.key, generation: record.generation,
                revision: record.revision, textRevision: record.textRevision, text: record.text,
                attachments: record.attachments, attachmentRevisions: record.attachmentRevisions, replyTo: record.replyTo))
        }
        return detached
    }

    /// Merges only when explicitly requested by the caller; SubmissionStore gates automatic restoration.
    @discardableResult func restoreSubmission(_ sent: DraftSnapshot, id: String) throws -> DraftSnapshot {
        if let restored = hosts[sent.namespace]?.handoffs?[id]?.restoredDraft { return restored }
        // A prepared intent may have crashed before the detach. Do not prepend an uncleared original.
        try detachSubmission(sent, id: id)
        let restored = try updateSubmission {
            var record = hosts[sent.namespace]?.records[sent.key] ?? Record()
            record.revision += 1
            if !sent.text.isEmpty {
                record.text = sent.text + (record.text.isEmpty ? "" : "\n\n" + record.text)
                record.textRevision = record.revision
            }
            let sentIDs = Set(sent.attachments.map(\.id))
            record.attachments = sent.attachments + record.attachments.filter { !sentIDs.contains($0.id) }
            for file in sent.attachments { record.attachmentRevisions[file.id] = record.revision }
            // 되돌아온 글의 답장도 함께 돌아온다. 새로 고른 답장이 있으면 그것을 지킨다.
            record.replyTo = record.replyTo ?? sent.replyTo
            hosts[sent.namespace, default: Host()].records[sent.key] = record
            let restored = DraftSnapshot(namespace: sent.namespace, key: sent.key, generation: record.generation,
                                     revision: record.revision, textRevision: record.textRevision, text: record.text,
                                     attachments: record.attachments, attachmentRevisions: record.attachmentRevisions, replyTo: record.replyTo)
            hosts[sent.namespace]?.handoffs?[id] = Handoff(restoredDraft: restored)
            return restored
        }
        synchronizeEditors(restored)
        return restored
    }

    /// 지운 전송 기록의 인수 영수증만 지운다. 남은 기록의 영수증은 건드리지 않는다.
    func pruneHandoffs(_ ids: Set<String>) {
        guard !ids.isEmpty else { return }
        var changed = false
        for host in Array(hosts.keys) {
            for id in ids where hosts[host]?.handoffs?.removeValue(forKey: id) != nil { changed = true }
        }
        if changed { save() }
    }

    private func updateSubmission<Value>(_ change: () -> Value) throws -> Value {
        guard canPersist else { throw APIError(status: 0, message: persistenceError ?? String(localized: "초안을 저장하지 못했습니다")) }
        let previous = hosts
        let result = change()
        do {
            try storage.write(hosts)
            pendingSave?.cancel(); pendingSave = nil // 방금 전부 썼다.
            persistenceError = nil; trackFilled(); return result
        } catch {
            hosts = previous
            persistenceError = error.localizedDescription
            throw error
        }
    }

    /// Revision comparisons preserve even edit → undo, and remove/re-attach of the same ID.
    func consumeSent(_ sent: DraftSnapshot) {
        guard let record = hosts[sent.namespace]?.records[sent.key], record.generation == sent.generation else { return }
        var updated = record
        updated.revision += 1
        if record.textRevision == sent.textRevision {
            updated.text = ""; updated.textRevision = updated.revision
        }
        let ids = Set(sent.attachments.filter { record.attachmentRevisions[$0.id] == sent.attachmentRevisions[$0.id] }.map(\.id))
        updated.attachments.removeAll { ids.contains($0.id) }
        for id in ids { updated.attachmentRevisions.removeValue(forKey: id) }
        // 보내는 사이 다른 글에 답장을 골랐으면 그 띠는 다음 글의 것이다.
        if record.replyTo == sent.replyTo { updated.replyTo = nil }
        hosts[sent.namespace]?.records[sent.key] = updated
        save()
    }

    /// Legacy callers retain their previous behavior until the composer adopts captured revisions.
    func consumeSent(text sent: String, attachmentIDs: [String], for key: String) {
        edit(key) { record in
            if record.text == sent { record.text = ""; record.textRevision = record.revision }
            else if !sent.isEmpty, record.text.hasPrefix(sent) {
                record.text = String(record.text.dropFirst(sent.count).drop(while: \.isWhitespace))
                record.textRevision = record.revision
            }
            record.attachments.removeAll { attachmentIDs.contains($0.id) }
            for id in attachmentIDs { record.attachmentRevisions.removeValue(forKey: id) }
        }
    }

    func uploadToken(for key: String) -> DraftUploadToken {
        let sent = snapshot(for: key)
        return DraftUploadToken(namespace: namespace, connectionGeneration: connectionGeneration, key: key, draftGeneration: sent.generation)
    }
    func isCurrentUpload(_ token: DraftUploadToken) -> Bool {
        guard token.namespace == namespace, token.connectionGeneration == connectionGeneration else { return false }
        _ = mark(namespace, token.key).state
        return token.draftGeneration == stored[namespace]?.records[token.key]?.generation
    }
    func uploadFailures(for key: String) -> [DraftUploadFailure] {
        _ = mark(namespace, key).failures
        return stored[namespace]?.records[key]?.uploadFailures ?? []
    }
    func failUpload(name: String, token: DraftUploadToken, id: UUID = UUID(), sourceID: String? = nil, detail: String) {
        let key = uploadDestination(token)
        var record = hosts[token.namespace]?.records[key] ?? Record()
        var failures = record.uploadFailures ?? []
        failures.removeAll { $0.id == id }
        failures.append(DraftUploadFailure(id: id, name: name, detail: detail, sourceID: sourceID))
        record.uploadFailures = failures
        hosts[token.namespace, default: Host()].records[key] = record
        save()
    }
    func resolveUploadFailures(sourceID: String?, token: DraftUploadToken) {
        let key = uploadDestination(token)
        guard let sourceID, isCurrentUpload(token),
              let failures = hosts[token.namespace]?.records[key]?.uploadFailures,
              failures.contains(where: { $0.sourceID == sourceID }) else { return }
        hosts[token.namespace]?.records[key]?.uploadFailures = failures.filter { $0.sourceID != sourceID }
        save()
    }
    /// 0.2.7: 결재 카드가 새 카드로 대체됐다. 옛 카드 열쇠로 올리던 첨부(올리는 중이거나 실패해 다시 올릴 것)를 새 카드 열쇠에서 받는다.
    /// 옛 열쇠의 세대는 그대로 둔다(비우면 올리던 것이 끝나도 버려진다). 올리기처럼 앱이 켜져 있는 동안만이다.
    func forwardUploads(from old: String, to new: String) {
        guard old != new else { return }
        uploadForwards[Self.fieldKey(namespace, old)] = new
        forwardRevision += 1
        guard let failures = hosts[namespace]?.records[old]?.uploadFailures, !failures.isEmpty else { return }
        var record = hosts[namespace]?.records[new] ?? Record()
        let present = Set((record.uploadFailures ?? []).map(\.id))
        record.uploadFailures = (record.uploadFailures ?? []) + failures.filter { !present.contains($0.id) }
        hosts[namespace, default: Host()].records[new] = record
        hosts[namespace]?.records[old]?.uploadFailures = nil
        save()
    }
    /// 0.4.0: 받는 이가 명부에서 빠진 초안을 다른 받는 이의 초안으로 옮긴다. 그쪽에 쓰던 글이 있으면 그 뒤에 잇는다.
    /// 올리는 중인 첨부도 새 초안으로 들어가야 하므로 옛 초안의 세대는 바꾸지 않는다(forwardUploads 와 같다).
    func moveDraft(from old: String, to new: String) {
        guard old != new else { return }
        let moved = text(for: old), kept = text(for: new)
        if moved.contains(where: { !$0.isWhitespace }) {
            setText(kept.contains(where: { !$0.isWhitespace }) ? kept + "\n\n" + moved : moved, for: new)
        }
        for file in files(for: old) { addFile(file, for: new) }
        if reply(for: new) == nil { setReply(reply(for: old), for: new) }
        edit(old) { record in
            record.text = ""; record.attachments = []; record.attachmentRevisions = [:]; record.replyTo = nil; record.textRevision = record.revision
        }
        forwardUploads(from: old, to: new)
    }
    /// 올린 첨부가 들어갈 열쇠: 대체된 결재 카드의 열쇠면 새 카드 열쇠, 아니면 그 열쇠.
    func uploadDestination(_ token: DraftUploadToken) -> String {
        _ = forwardRevision
        var key = token.key
        var seen: Set<String> = [key]
        while let next = uploadForwards[Self.fieldKey(token.namespace, key)], seen.insert(next).inserted { key = next }
        return key
    }
    private static func fieldKey(_ namespace: String, _ key: String) -> String { "\(namespace)\n\(key)" }
    func dismissUploadFailure(_ id: UUID) {
        for key in hosts[namespace]?.records.keys.map({ $0 }) ?? [] {
            hosts[namespace]?.records[key]?.uploadFailures?.removeAll { $0.id == id }
        }
        save()
    }
    func dismissUploadFailures(for key: String) {
        hosts[namespace]?.records[key]?.uploadFailures = nil
        save()
    }
    @discardableResult func completeUpload(_ file: Attachment, token: DraftUploadToken) -> Bool {
        guard isCurrentUpload(token) else { return false }
        addFile(file, for: uploadDestination(token))
        return true
    }

    var pendingCount: Int {
        (hosts[namespace]?.records.values.filter {
            !$0.text.isEmpty || !$0.attachments.isEmpty || !($0.uploadFailures ?? []).isEmpty
        }.count ?? 0)
            + memos.values.filter { !$0.isEmpty }.count
            + (hosts[namespace]?.reviews ?? [:]).values.filter { !$0.notes.isEmpty }.count
    }
    func review(for key: String) -> ReviewDraft? {
        _ = reviewChange
        return stored[namespace]?.reviews?[key]
    }
    /// 의견이 하나도 남지 않으면 칸을 지운다.
    func setReview(_ value: ReviewDraft?, for key: String) {
        let kept = value.flatMap { $0.notes.isEmpty ? nil : $0 }
        guard kept != stored[namespace]?.reviews?[key] else { return }
        var reviews = hosts[namespace]?.reviews ?? [:]
        reviews[key] = kept
        hosts[namespace, default: Host()].reviews = reviews.isEmpty ? nil : reviews
        saveSoon()
    }
    func memo(for decisionID: String) -> String? {
        _ = memoMark(namespace, decisionID).value
        return stored[namespace]?.memos[decisionID]
    }
    func setMemo(_ value: String, for decisionID: String) {
        hosts[namespace, default: Host()].memos[decisionID] = value; saveSoon()
    }
    func clearMemo(_ decisionID: String) { hosts[namespace]?.memos.removeValue(forKey: decisionID); save() }
    func removeAll() {
        hosts[namespace] = Host(handoffs: hosts[namespace]?.handoffs, serverID: hosts[namespace]?.serverID)
        connectionGeneration = UUID()
        save()
    }
    private func edit(_ key: String, typing: Bool = false, _ change: (inout Record) -> Void) {
        var record = hosts[namespace]?.records[key] ?? Record()
        record.revision += 1
        change(&record)
        hosts[namespace, default: Host()].records[key] = record
        if typing { saveSoon() } else { save() }
    }
    private func trackFilled() {
        var now: Set<String> = []
        for (address, host) in hosts {
            for (key, record) in host.records where !record.attachments.isEmpty || record.text.contains(where: { !$0.isWhitespace }) {
                now.insert(Self.fieldKey(address, key))
            }
        }
        if now != filled { filled = now }
    }
    /// 글자마다 초안 전체를 파일에 쓰지 않는다. 첫 글자부터 `textSaveDelay` 뒤에 그때까지의 것을 한 번 쓴다.
    private func saveSoon() {
        guard textSaveDelay > .zero else { save(); return }
        trackFilled()
        guard pendingSave == nil else { return }
        pendingSave = Task { [weak self, textSaveDelay] in
            do { try await Task.sleep(for: textSaveDelay) } catch { return }
            guard !Task.isCancelled else { return }
            self?.flush()
        }
    }
    /// 모으던 글을 지금 쓴다. 앱이 뒤로 가거나 끝날 때 부른다.
    func flush() { if pendingSave != nil { save() } }
    private func save() {
        pendingSave?.cancel(); pendingSave = nil
        trackFilled()
        guard canPersist else { return }
        do { try storage.write(hosts); persistenceError = nil }
        catch { persistenceError = error.localizedDescription }
    }
}
