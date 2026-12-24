import Foundation
import Observation

/// 쪽을 읽는 길. 시험이 바꿔 넣는다.
protocol MemberRecordService: Sendable {
    func messagePage(projectID: String, scope: MessageScope, cursor: String?, limit: Int) async throws -> MessagePage
}
extension APIClient: MemberRecordService {}

/// 팀장·PM 상세의 '최근 보고'와 '직접 보낸 말'. 받아 둔 최근 글(AppStore.messages)에 옛 쪽을 이어 붙인다.
/// 팀장은 그 팀장의 글(scope member), PM 은 팀 소식의 글(scope team)에서 읽는다.
@MainActor @Observable final class MemberRecordsModel {
    static let pageSize = 50
    /// 한 번 눌러 읽는 쪽 수의 끝. 팀 전체의 글에서 PM 글만 고를 때 맞는 글이 드물어도 끝없이 읽지 않는다.
    static let pagesPerTap = 5
    private(set) var fetched: [Message] = []
    private(set) var loading = false
    private(set) var failed = false
    /// 첫 쪽을 읽었는가. 읽기 전에는 더 있는지 모른다.
    private(set) var started = false
    private(set) var hasOlder = true
    @ObservationIgnored private var cursor: String?

    /// 받아 둔 글과 읽은 쪽을 합쳐 새것부터. 같은 글은 한 번만, 받아 둔 쪽(전달 상태가 지금 것)을 쓴다.
    func rows(live: [Message], matches: (Message) -> Bool) -> [Message] {
        var seen = Set<Data>()
        return (live + fetched).filter { matches($0) && seen.insert(Data($0.id.utf8)).inserted }
            .sorted { ChatHistory.ordered($1, $0) }
    }

    /// 아직 보이지 않는 맞는 글이 하나라도 나올 때까지 옛 쪽을 읽는다.
    func loadOlder(projectID: String, scope: MessageScope, service: (any MemberRecordService)?, live: [Message], matches: (Message) -> Bool) async {
        guard !loading, hasOlder else { return }
        guard let service else { failed = true; return }
        loading = true; failed = false
        defer { loading = false }
        let before = rows(live: live, matches: matches).count
        for _ in 0..<Self.pagesPerTap {
            do {
                let page = try await service.messagePage(projectID: projectID, scope: scope, cursor: cursor, limit: Self.pageSize)
                guard page.projectId == projectID, page.scope == scope else { failed = true; return }
                started = true
                fetched += page.items
                // 다음 쪽을 가리키는 것이 없거나 그대로면 끝이다(같은 쪽을 되풀이해 읽지 않는다).
                hasOlder = page.hasOlder && page.nextCursor != nil && page.nextCursor != cursor
                cursor = page.nextCursor
            } catch {
                if !Task.isCancelled { failed = true }
                return
            }
            if !hasOlder || rows(live: live, matches: matches).count > before { return }
        }
    }
}

/// 상세의 두 목록에 어느 글이 들어가는가.
enum MemberRecordFilter {
    static func scope(member: Member, isPM: Bool) -> MessageScope { isPM ? .team : .member(memberId: member.id) }
    /// 그 사람이 쓴 글. `everyone`(PM 상세의 '팀 전체 기록')이면 팀의 모든 글이다: 명부에서 빠진 팀장의 글과 시스템 글, 대표가 직접 한 말까지.
    static func report(_ message: Message, by id: String, everyone: Bool) -> Bool { everyone || !message.mine && message.memberId == id }
    static func direct(_ message: Message, to id: String) -> Bool { message.mine && message.targetMemberId == id }
}
