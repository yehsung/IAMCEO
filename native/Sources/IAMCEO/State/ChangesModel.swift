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

/// 바뀐 파일 화면의 상태. 화면이 열려 있는 동안만 산다. 서버는 부를 때만 잰다(주기 확인 없음).
@MainActor @Observable final class ChangesModel {
    let target: ChangesTarget
    private(set) var sources: [ChangeSource] = []
    private(set) var changes: ChangeSet?
    private(set) var loading = false
    private(set) var failure: String?
    /// 다시 읽을 때마다 오른다. 파일 화면이 새로 읽는다.
    private(set) var revision = 0
    private var ticket = 0

    init(_ target: ChangesTarget) { self.target = target }

    var draftKey: String? { changes.map { ReviewDraft.storeKey(project: target.projectID, source: $0.source.id, scope: $0.scope) } }

    func open(_ api: APIClient?, drafts: DraftStore) async {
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
    func reload(_ api: APIClient?, drafts: DraftStore) async {
        guard let changes else { await open(api, drafts: drafts); return }
        await load(api, drafts: drafts, source: changes.source.id, scope: changes.scope)
    }

    func load(_ api: APIClient?, drafts: DraftStore, source: String, scope: ChangeScope?) async {
        guard let api else { return }
        ticket += 1
        let mine = ticket
        loading = true; failure = nil
        defer { if mine == ticket { loading = false } }
        do {
            let value = try await api.changes(projectID: target.projectID, source: source, scope: scope)
            guard mine == ticket else { return }
            await relocate(api, drafts: drafts, to: value)
            guard mine == ticket else { return }
            changes = value; revision += 1
        } catch {
            if mine == ticket, !Task.isCancelled { failure = ChangeText.failure(error) }
        }
    }

    /// 앞 변경에 쓰던 의견을 지금 줄에 다시 맞춘다. 읽는 사이 더 고친 글은 그대로 두고 자리만 옮긴다.
    private func relocate(_ api: APIClient, drafts: DraftStore, to value: ChangeSet) async {
        let key = ReviewDraft.storeKey(project: target.projectID, source: value.source.id, scope: value.scope)
        guard let draft = drafts.review(for: key), draft.key != value.key else { return }
        let listed = Set(value.files.map(\.path))
        var rows: [String: [DiffRow]] = [:]
        for path in Set(draft.notes.filter { !$0.lost }.map(\.path)) where listed.contains(path) {
            var from = 0
            // 못 읽은 파일의 의견은 잃지 않게 이번에는 맞추지 않는다(다음에 다시 맞춘다).
            repeat {
                guard let page = try? await api.changedFile(projectID: target.projectID, source: value.source.id, key: value.key, path: path, from: from) else { return }
                rows[path] = DiffRow.append(page.hunks, to: rows[path] ?? [])
                guard let next = page.next, next > from else { break }
                from = next
            } while true
        }
        guard var latest = drafts.review(for: key), latest.key == draft.key else { return }
        latest.relocate(key: value.key, rows: rows)
        drafts.setReview(latest, for: key)
    }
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
        guard store.serverFeatures.changes, !store.isDemo, let api = store.api else { source = nil; changes = nil; return }
        guard let list = try? await api.changeSources(projectID: target.projectID).sources, mine == ticket, !Task.isCancelled else { return }
        let picked = target.pick(from: list)
        if picked?.id != source?.id || memberID != target.memberID { changes = nil }
        source = picked; memberID = target.memberID
        guard let picked, let value = try? await api.changes(projectID: target.projectID, source: picked.id, scope: nil), mine == ticket, !Task.isCancelled else { return }
        changes = value
    }
}
