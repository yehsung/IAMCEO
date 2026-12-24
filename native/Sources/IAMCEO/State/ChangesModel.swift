import Foundation
import Observation

/// 어떤 변경을 여는가. source 가 정해져 있으면(결재 카드) 그 변경만 보인다. memberID 는 그 팀원의 작업본을 먼저 고른다.
struct ChangesTarget: Identifiable, Equatable {
    var projectID: String
    var source: String? = nil
    var scope: ChangeScope? = nil
    var memberID: String? = nil
    var id: String { [projectID, source ?? "", scope?.rawValue ?? "", memberID ?? ""].joined(separator: "\u{1}") }

    /// 그 팀원의 작업본, 없으면 같이 쓰는 폴더, 그것도 없으면 첫째.
    func pick(from sources: [ChangeSource]) -> ChangeSource? {
        sources.first { $0.id == source } ?? sources.first { memberID != nil && $0.memberId == memberID } ?? sources.first { $0.kind == .shared } ?? sources.first
    }
}

/// 바뀐 파일 화면이 서버에서 읽는 것. 시험이 바꿔 넣는다.
protocol ChangesService: Sendable {
    func changeSources(projectID: String) async throws -> ChangeSourceList
    func changes(projectID: String, source: String, scope: ChangeScope?) async throws -> ChangeSet
    func changedFile(projectID: String, source: String, key: String, path: String, from: Int) async throws -> FileDiff
}
extension APIClient: ChangesService {}

/// 의견을 보낸 결과. failed 는 서버에 남았는지 모르는 것까지 담는다(다음에 보내기 전에 확인한다).
enum ReviewOutcome: Sendable, Equatable { case sent, stale, failed(String) }

/// 바뀐 파일 화면의 상태. 화면이 열려 있는 동안만 산다. 서버는 부를 때만 잰다(주기 확인 없음).
@MainActor @Observable final class ChangesModel {
    /// 의견의 자리를 맞추는 사이 또 바뀌면 목록부터 다시 읽는 횟수(처음 것까지).
    static let placeAttempts = 3
    let target: ChangesTarget
    private(set) var sources: [ChangeSource] = []
    private(set) var changes: ChangeSet?
    private(set) var loading = false
    private(set) var failure: String?
    /// 의견을 보내지 못한 이유. 의견이 모두 자리를 잃어 보내기 줄이 사라져도 남고, 다시 읽거나 다시 보내면 지운다.
    private(set) var notice: String?
    private(set) var sending = false
    /// 다시 읽을 때마다 오른다. 파일 화면이 새로 읽는다.
    private(set) var revision = 0
    private var ticket = 0

    init(_ target: ChangesTarget) { self.target = target }

    var draftKey: String? { changes.map { draftKey($0) } }
    private func draftKey(_ value: ChangeSet) -> String { ReviewDraft.storeKey(project: target.projectID, source: value.source.id, scope: value.scope) }

    /// 쓰던 의견을 지금 줄에 맞추지 못했다. 이동안은 줄 아래에 보이지도, 새로 받지도, 보내지도 않는다(다른 줄에 달린다).
    func unplaced(_ drafts: DraftStore) -> Bool {
        guard let changes, let draft = drafts.review(for: draftKey(changes)) else { return false }
        return draft.key != changes.key
    }

    func open(_ api: (any ChangesService)?, drafts: DraftStore) async {
        guard let api, changes == nil, !loading else { return }
        if let source = target.source { await load(api, drafts: drafts, source: source, scope: target.scope); return }
        ticket += 1
        let mine = ticket
        loading = true; failure = nil
        do {
            let list = try await api.changeSources(projectID: target.projectID).sources
            guard mine == ticket else { return }
            sources = list
            guard let first = target.pick(from: list) else { loading = false; failure = String(localized: "이제 볼 수 없는 변경이에요."); return }
            await load(api, drafts: drafts, source: first.id, scope: nil)
        } catch {
            guard mine == ticket else { return }
            loading = false
            if !Task.isCancelled { failure = ChangeText.failure(error) }
        }
    }

    /// 다시 읽는다. 아직 한 번도 읽지 못했으면 처음부터.
    func reload(_ api: (any ChangesService)?, drafts: DraftStore) async {
        guard let changes else { await open(api, drafts: drafts); return }
        await load(api, drafts: drafts, source: changes.source.id, scope: changes.scope)
    }

    func load(_ api: (any ChangesService)?, drafts: DraftStore, source: String, scope: ChangeScope?) async {
        guard let api else { return }
        ticket += 1
        let mine = ticket
        loading = true; failure = nil; notice = nil
        defer { if mine == ticket { loading = false } }
        do {
            for attempt in 1...Self.placeAttempts {
                let value = try await api.changes(projectID: target.projectID, source: source, scope: scope)
                guard mine == ticket else { return }
                if await show(value, api, drafts: drafts, ticket: mine, last: attempt == Self.placeAttempts) { return }
            }
        } catch {
            if mine == ticket, !Task.isCancelled { failure = ChangeText.failure(error) }
        }
    }

    /// 앞 변경에 쓰던 의견을 지금 줄에 다시 맞추고 화면을 바꾼다. 맞추는 사이 또 바뀌었으면 false(목록부터 다시).
    /// 끝내 맞추지 못하면 초안은 그대로 두고 변경만 보인다(unplaced).
    private func show(_ value: ChangeSet, _ api: any ChangesService, drafts: DraftStore, ticket mine: Int, last: Bool) async -> Bool {
        let key = draftKey(value)
        // 답을 못 받은 의견이 이미 갔으면 자리를 맞추기 전에 뺀다.
        if var draft = drafts.review(for: key), draft.attempt != nil { draft.settle(value.reviews); drafts.setReview(draft, for: key) }
        let listed = Set(value.files.map(\.path))
        var rows: [String: [DiffRow]] = [:], placed = true
        // 읽는 사이 다른 파일에 새로 쓴 의견도 빠지지 않게 한 파일을 읽을 때마다 초안을 다시 본다.
        while let path = drafts.review(for: key).flatMap({ draft in
            draft.key == value.key ? nil : draft.notes.first { !$0.lost && listed.contains($0.path) && rows[$0.path] == nil }?.path
        }) {
            do { rows[path] = try await lines(api, value, path) } catch {
                guard mine == ticket, !Task.isCancelled else { return true }
                if !last, (error as? APIError)?.code == "changes_stale" { return false }
                placed = false
            }
            guard mine == ticket else { return true }
            if !placed { break }
        }
        // 여기부터는 기다리는 곳이 없다: 초안과 화면이 같은 순간에 바뀐다.
        if placed, var draft = drafts.review(for: key), draft.key != value.key {
            draft.relocate(key: value.key, rows: rows)
            drafts.setReview(draft, for: key)
        }
        changes = value; revision += 1
        return true
    }
    private func lines(_ api: any ChangesService, _ value: ChangeSet, _ path: String) async throws -> [DiffRow] {
        var rows: [DiffRow] = [], from = 0
        while true {
            let page = try await api.changedFile(projectID: target.projectID, source: value.source.id, key: value.key, path: path, from: from)
            rows = DiffRow.append(page.hunks, to: rows)
            guard let next = page.next, next > from else { return rows }
            from = next
        }
    }

    /// 한 줄의 의견을 초안에 적는다. 적지 못했으면 false 이고, 입력칸은 닫지 않는다.
    /// shown 은 그 줄을 그린 변경(ChangeSet.key).
    func write(_ text: String, path: String, side: ReviewSide, line: Int, code: String, shown: String, drafts: DraftStore) -> Bool {
        guard let changes, changes.key == shown else { return false }
        let key = draftKey(changes)
        var draft = drafts.review(for: key) ?? ReviewDraft(key: shown)
        // 앞 변경에 맞춘 초안이면 자리를 확인하기 전에는 더하지 않는다.
        guard draft.key == shown else { return false }
        let kept = draft.write(text, path: path, side: side, line: line, code: code)
        drafts.setReview(draft, for: key)
        return kept
    }

    /// 쓴 의견을 글 하나로 보낸다. to 는 같이 쓰는 폴더에서 고른 받는 이.
    func send(_ api: (any ChangesService)?, drafts: DraftStore, to: String?, post: (ReviewRequest) async -> ReviewOutcome) async {
        guard !sending, !loading, let key = draftKey, let first = drafts.review(for: key), !first.sendable.isEmpty else { return }
        sending = true; notice = nil
        defer { sending = false }
        let namespace = drafts.namespace
        if let attempt = first.attempt, attempt.id != first.id {
            // 앞서 보낸 결과를 모르는 채 의견이나 줄이 바뀌었다. 같은 의견이 두 번 가지 않게 그 글이 서버에 있는지부터 본다.
            let before = revision
            await reload(api, drafts: drafts)
            guard namespace == drafts.namespace else { return }
            guard revision != before else { notice = String(localized: "앞서 보낸 의견이 전달됐는지 확인하지 못했어요. 잠시 뒤 다시 확인해 주세요."); return }
            guard var draft = drafts.review(for: key), !unplaced(drafts) else { return }
            // 방금 읽은 변경에 없으니 가지 않은 글이다.
            draft.attempt = nil
            drafts.setReview(draft, for: key)
            let old = Dictionary(first.notes.map { ($0.id, $0) }, uniquingKeysWith: { one, _ in one })
            guard draft.notes.allSatisfy({ note in old[note.id].map { $0.line == note.line && $0.lost == note.lost } ?? true }) else {
                notice = Self.moved
                return
            }
        }
        guard let changes, var draft = drafts.review(for: key), draft.key == changes.key else { return }
        let notes = draft.sendable
        guard !notes.isEmpty else { return }
        let id = draft.id
        draft.attempt = ReviewAttempt(id: id, notes: notes)
        // 보내는 사이 앱이 꺼져도 다음에 확인할 수 있게 먼저 저장한다.
        drafts.setReview(draft, for: key); drafts.flush()
        let outcome = await post(ReviewRequest(id: id, source: changes.source.id, scope: changes.scope, key: changes.key, to: to,
                                               items: notes.map { ReviewItem(path: $0.path, side: $0.side, line: $0.line, text: $0.trimmed) }))
        guard namespace == drafts.namespace else { return }
        switch outcome {
        case .sent:
            if var latest = drafts.review(for: key) { latest.consume(notes); drafts.setReview(latest, for: key) }
            await reload(api, drafts: drafts)
        case .stale:
            // 서버는 앞서 받은 id 면 파일을 보지 않고 그 글을 돌려준다. 거절했으면 가지 않은 글이다.
            if var latest = drafts.review(for: key), latest.attempt?.id == id { latest.attempt = nil; drafts.setReview(latest, for: key) }
            await reload(api, drafts: drafts)
            if !unplaced(drafts) { notice = Self.moved }
        case .failed(let text): notice = text
        }
    }
    private static var moved: String { String(localized: "그사이 파일이 바뀌어 보내지 않았어요. 의견의 위치를 보고 다시 보내 주세요.") }
}

/// 팀원 상세와 프로젝트 설정의 '변경' 줄. 읽지 못했거나 git 저장소가 아니면 줄이 없다.
@MainActor @Observable final class ChangesSummary {
    private(set) var source: ChangeSource?
    private(set) var changes: ChangeSet?
    /// 이 값이 누구의 것인가(상세 화면이 다른 팀원으로 바뀌면 앞사람의 값을 보이지 않는다).
    private(set) var memberID: String?
    private var ticket = 0

    var text: String? {
        guard let source else { return nil }
        guard let changes else { return String(localized: "바뀐 파일 보기") }
        let summary = ChangeText.summary(changes)
        return source.kind == .shared && changes.total > 0 ? String(localized: "프로젝트 전체") + " · " + summary : summary
    }

    func load(_ store: AppStore, target: ChangesTarget) async {
        ticket += 1
        let mine = ticket
        guard store.serverFeatures.changes, !store.isDemo || LaunchOptions.promo, let api = store.api else { source = nil; changes = nil; return }
        guard let list = try? await api.changeSources(projectID: target.projectID).sources, mine == ticket, !Task.isCancelled else { return }
        let picked = target.pick(from: list)
        if picked?.id != source?.id || memberID != target.memberID { changes = nil }
        source = picked; memberID = target.memberID
        guard let picked, let value = try? await api.changes(projectID: target.projectID, source: picked.id, scope: nil), mine == ticket, !Task.isCancelled else { return }
        changes = value
    }
}
