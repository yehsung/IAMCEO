import Foundation
import Observation

// 0.3.1 요청판(명세 §5 A3·A8, .pumasi 설계 plan-requests-board). GET /api/projects/:id/requests 를 읽어 대화 안 요청 카드·Mac 오른쪽 칸·
// 시트가 함께 쓴다(AppStore.requestBoard 하나). 새 실시간 사건은 없다: 0.3.1 서버는 요청 줄이 바뀌면 Project.secretary.requests 요약
// (열린 수·막힌 수·마지막 바뀐 때)을 고친 project 사건을 내고, 앱은 그 요약이 바뀔 때만 목록을 다시 읽는다(requestBoardReloadKey).
// 0.3.0 서버는 요약이 없어 '최근 글·직원 상태' 지문으로 대신한다(그 서버의 단계 바뀜은 거의 다 글·직원 사건과 같은 거래다).

/// 한 프로젝트의 요청판 목록 상태. 서버·프로젝트가 바뀌면 앞의 목록을 지운다. 다시 읽는 동안 마지막 목록은 그대로 둔다.
@MainActor @Observable final class RequestBoardPanel {
    private(set) var list: OwnerRequestList?
    /// 서버가 이 경로를 모른다(0.3.0 보다 옛 서버). 오류가 아니다.
    private(set) var unsupported = false
    private(set) var loading = false
    private(set) var error: String?
    /// 지금 목록이 일마다의 막힘·보류를 싣는 서버(capabilities.requestHolds)의 것인가. 서버가 새 판이 되어도 다시 읽기 전의 목록은 옛 것이다.
    private(set) var holds = false
    /// 목록을 읽은 서버·프로젝트(api 식별|프로젝트). 다른 것이면 attach 가 비운다.
    private(set) var owner: String?
    /// 아잉이 아래 줄이 읽는 열린 요청의 줄. 상태 글을 셀 때마다 다시 만들지 않는다.
    @ObservationIgnored let openLines = RequestLineMemo()
    @ObservationIgnored private var token = 0
    /// 마지막으로 읽은(또는 읽는 중인) 다시 읽기 열쇠. 대화 카드·칸·시트가 같은 열쇠로 불러도 한 번만 읽는다.
    @ObservationIgnored private var syncedKey: String?

    static func ownerKey(_ api: APIClient?, projectID: String) -> String? {
        api.map { "\(ObjectIdentifier($0).hashValue)|\(projectID)" }
    }

    /// 이 목록이 그 서버·프로젝트의 것인가(프로젝트를 바꾼 직후에는 앞 프로젝트 목록이 남아 있다. sync 가 비우기 전까지 그리지 않는다).
    func showsList(for api: APIClient?, projectID: String) -> Bool {
        list != nil && owner != nil && owner == Self.ownerKey(api, projectID: projectID)
    }

    /// 읽기가 취소되었나. URLSession 은 작업이 취소되면 CancellationError 가 아니라 URLError(.cancelled) 를 던진다.
    static func isCancellation(_ error: Error) -> Bool {
        error is CancellationError || (error as? URLError)?.code == .cancelled
    }

    func reset() {
        token &+= 1
        list = nil; unsupported = false; loading = false; error = nil; syncedKey = nil; holds = false
    }

    /// 이 서버·이 프로젝트에 붙이고, 열쇠가 바뀌었으면 읽는다(같은 열쇠면 읽지 않는다). force 는 ↻·당겨서 새로 고침.
    func sync(_ api: APIClient?, projectID: String, key: String, holds: Bool = false, force: Bool = false) async {
        guard let api else { return }
        let next = Self.ownerKey(api, projectID: projectID)
        if next != owner { reset(); owner = next }
        guard force || key != syncedKey else { return }
        syncedKey = key
        await load(api, projectID: projectID, holds: holds)
    }

    /// 옛 서버(경로 없음)의 답인가. 이 경로가 있는 서버의 404(없는·보관한 프로젝트)는 오류다.
    static func isUnsupported(_ failure: APIError) -> Bool {
        guard [404, 405, 501].contains(failure.status) else { return false }
        return !["project_not_found", "project_archived", "sample_unsupported"].contains(failure.code ?? "")
    }

    private func load(_ api: APIClient, projectID: String, holds: Bool) async {
        token &+= 1
        let mine = token
        loading = true
        defer { if mine == token { loading = false } }
        do {
            let result: OwnerRequestList = try await api.request("/api/projects/\(APIClient.segment(projectID))/requests")
            guard mine == token else { return }
            if result != list { list = result }
            if holds != self.holds { self.holds = holds }
            unsupported = false; error = nil
        } catch let failure as APIError where Self.isUnsupported(failure) {
            guard mine == token else { return }
            list = nil; unsupported = true; error = nil
        } catch let error where Self.isCancellation(error) {
            // 다음 계기에 다시 읽게 열쇠를 지운다. 취소는 오류가 아니다: '서버에 연결하지 못했습니다'를 띄우지 않는다
            // (다시 읽기 열쇠가 읽는 도중 바뀌면 흔히 일어난다).
            if mine == token { syncedKey = nil }
        } catch {
            guard mine == token else { return }
            syncedKey = nil
            if let failure = error as? APIError, !failure.message.isEmpty { self.error = failure.localizedDescription }
            else if error is URLError { self.error = String(localized: "서버에 연결하지 못했습니다. 잠시 뒤 다시 시도해 주세요.") }
            else { self.error = RequestBoardText.loadFailed }
        }
    }

    /// 지금 목록의 요청 하나.
    func request(_ id: String) -> OwnerRequest? {
        guard let list else { return nil }
        return list.open.first { $0.id == id } ?? list.closed.first { $0.id == id }
    }
    /// 열린 것과 끝난 것을 한 줄로(대화 카드 자리 정하기).
    var all: [OwnerRequest] { (list?.open ?? []) + (list?.closed ?? []) }
}

extension AppStore {
    /// 요청판 목록을 다시 읽을 열쇠. 0.3.1 서버는 요약(바뀐 때·열린 수·막힌 수), 0.3.0 서버는 최근 글과 직원 상태 지문.
    /// 모드가 꺼졌거나 프로젝트가 없으면 nil(읽지 않는다).
    var requestBoardReloadKey: String? {
        guard projectSecretary != nil, let project = selectedProjectID, let api else { return nil }
        // 서버가 새 판이 되면 요약이 그대로여도 한 번 다시 읽는다.
        let base = "\(ObjectIdentifier(api).hashValue)|\(project)\(serverFeatures.requestHolds ? "|holds" : "")"
        if let summary = requestSummary {
            // 비서의 마지막 대표 대화 글도 넣는다: 서버는 요청에 비서 답 글을 이을 때(reply_message_id) 요약의 바뀐 때를 올리지 않아,
            // 이것이 없으면 카드가 '맡겼어요' 말풍선 아래로 옮겨 가지 않는다(서버 담당에 보고함). 비서 답마다 한 번 더 읽는다.
            // 비서 글만이 아니라 대표 대화의 마지막 받은 글(종류 무관, 팀 소식 제외)을 본다: 비서가 말 없이 턴을 끝내면 서버가 남긴
            // 확인 글(kind 시스템, memberId 없음)이 요청의 답 글이 되는데, 그때도 다시 읽어 카드를 그 글 아래로 옮긴다(검토 app-state-1).
            let reply = messages.last { !$0.mine && !$0.isTeamChannel }?.id ?? "-"
            return "\(base)|\(summary.updatedAt ?? "-")|\(summary.open)|\(summary.blocked)|\(reply)"
        }
        let members = members.map { "\($0.id):\($0.status):\($0.queuedCount)" }.joined(separator: ",")
        return "\(base)|\(messages.last?.id ?? "-")|\(members)"
    }

    /// 요청판 목록을 읽는 화면(대화 카드, 요청판)이 함께 쓰는 `.task` 의 id. 평소에는 열쇠 그대로다. 앞 읽기가 실패했으면 상태를 새로 받을 때마다
    /// (30초쯤) 바뀌어 한 번씩 다시 읽는다. 상태를 받지 못하는 동안에는 바뀌지 않으므로 끊긴 채 되풀이하지 않는다.
    var requestBoardTaskID: String? {
        requestBoardReloadKey.map { "\($0)|\(requestBoard.error == nil ? 0 : resyncRevision)" }
    }

    /// 요청판·요청 카드에서 글로 가기. 대표 글은 비서 칸, 팀 소식 기록·결과는 팀 소식 칸에서 찾는다(그 글이 다른 칸에 있으면
    /// ChatMessageFocus 가 그 칸으로 옮긴다). 고른 프로젝트 안에서만.
    func openRequestJump(_ jump: RequestJump, router: Router) {
        switch jump {
        case .ownerMessage: router.openChat(nil, messageID: jump.messageID)
        case .teamRecord, .result: router.openChat(secretaryPMID, messageID: jump.messageID)
        }
    }
    /// 그 글이 화면을 옮기지 않고 한 장으로 열리는가(팀 칸을 없앤 화면의 팀 글). 요청판 시트는 이때 닫지 않는다.
    func opensAsRecord(_ jump: RequestJump) -> Bool {
        guard roomsHidden else { return false }
        if let message = receivedMessage(jump.messageID) { return isTeamRecord(message) }
        if case .ownerMessage = jump { return false }
        return true
    }
    /// 다시 읽기(당겨서 새로 고침, 단추).
    func refreshRequestBoard() async {
        guard let key = requestBoardReloadKey, let project = selectedProjectID else { return }
        await requestBoard.sync(api, projectID: project, key: key, holds: serverFeatures.requestHolds, force: true)
    }
}
