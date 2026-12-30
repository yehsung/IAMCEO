import Foundation
import XCTest
@testable import IAMCEO

/// 팀장별 작업 폴더(git 작업본). 0.4.0 부터 켜고 끄는 스위치가 없고 상태만 보인다. 모든 칸은 서버가 실을 때만 있고, 없거나 모양이 어긋나면 지금 화면 그대로다.
final class WorktreeAppTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }
    private func json(_ value: some Encodable) throws -> String {
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        return String(decoding: try encoder.encode(value), as: UTF8.self)
    }

    // MARK: A1 모델(compat 디코더)

    func testProjectAndMemberWorktreesAreReadLenientlyAndMissingOnOldServers() throws {
        let on = try decode(Project.self, #"{"id":"p","worktrees":{"enabled":true,"base":"main","pmMayMerge":false,"maxActive":1,"maxWorktrees":4,"writable":true}}"#)
        XCTAssertEqual(on.worktrees, ProjectWorktrees(enabled: true, base: "main", pmMayMerge: false, maxActive: 1, maxWorktrees: 4, writable: true))
        // 옛 서버·켠 적 없는 프로젝트(칸 없음)와 모양이 어긋난 칸은 모두 '없음'이고, 프로젝트는 그대로 읽힌다.
        XCTAssertNil(try decode(Project.self, #"{"id":"p","name":"쇼핑몰"}"#).worktrees)
        let broken = try decode(Project.self, #"{"id":"p","name":"쇼핑몰","worktrees":"yes"}"#)
        XCTAssertNil(broken.worktrees)
        XCTAssertEqual(broken.name, "쇼핑몰")
        // 빠진 칸은 기본값(쓰기는 모르면 꺼짐 = 회색 버튼).
        XCTAssertEqual(try decode(ProjectWorktrees.self, #"{"enabled":false,"maxActive":"two"}"#),
                       ProjectWorktrees(enabled: false, base: "", pmMayMerge: false, maxActive: 2, maxWorktrees: 4, writable: false))

        let member = try decode(Member.self, #"{"id":"w","name":"결제 연동","worktree":{"id":"wt_1","branch":"iamceo/payment","base":"main","state":"removed","ahead":3,"dirty":null,"outDir":"/r/.worktrees/.out/payment"}}"#)
        XCTAssertEqual(member.worktree, MemberWorktree(id: "wt_1", branch: "iamceo/payment", base: "main", state: "removed", ahead: 3, dirty: nil, outDir: "/r/.worktrees/.out/payment"))
        XCTAssertTrue(member.worktree?.isRemoved == true)
        XCTAssertNil(try decode(Member.self, #"{"id":"w"}"#).worktree)
        let odd = try decode(Member.self, #"{"id":"w","name":"결제 연동","worktree":[1]}"#)
        XCTAssertNil(odd.worktree)
        XCTAssertEqual(odd.name, "결제 연동")
        // 모르는 새 상태 이름도 잃지 않는다.
        XCTAssertEqual(try decode(MemberWorktree.self, #"{"state":"parked"}"#).state, "parked")
    }

    func testCapabilityFlagIsOptional() throws {
        XCTAssertEqual(try decode(ServerCapabilities.self, #"{"contractVersion":2,"capabilities":{"worktrees":true}}"#).capabilities?.worktrees, true)
        XCTAssertNil(try decode(ServerCapabilities.self, #"{"contractVersion":2,"capabilities":{"secretaryMode":true}}"#).capabilities?.worktrees)
        // 0.4.0: 저절로 나누는 서버. 0.3.x 서버는 worktrees 만 알린다.
        XCTAssertTrue(ServerFeatures(try decode(ServerCapabilities.self, #"{"contractVersion":2,"capabilities":{"worktrees":true,"worktreesAlways":true}}"#).capabilities).worktreesAlways)
        XCTAssertFalse(ServerFeatures(try decode(ServerCapabilities.self, #"{"contractVersion":2,"capabilities":{"worktrees":true}}"#).capabilities).worktreesAlways)
    }

    // MARK: A5 대기 글

    func testRunLimitScopeIsOptionalAndOnlyChangesTheWorktreeWaitText() throws {
        XCTAssertEqual(try decode(DeliveryRunLimit.self, #"{"used":2,"limit":2,"scope":"worktree"}"#), DeliveryRunLimit(used: 2, limit: 2, scope: "worktree"))
        XCTAssertNil(try decode(DeliveryRunLimit.self, #"{"used":4,"limit":4}"#).scope)
        // 모양이 어긋난 scope 는 없는 것으로 읽고, 숫자는 그대로다.
        XCTAssertEqual(try decode(DeliveryRunLimit.self, #"{"used":4,"limit":4,"scope":5}"#), DeliveryRunLimit(used: 4, limit: 4))
        XCTAssertEqual(try json(DeliveryRunLimit(used: 4, limit: 4)), #"{"limit":4,"used":4}"#, "옛 꼴로 다시 쓴다(scope 칸 없음)")

        // 칸이 없으면 지금 글 그대로, worktree 면 작업본 팀장 상한.
        XCTAssertEqual(waitReasonLabel("run_limit", used: 4, limit: 4), "동시에 일하는 팀원이 다 차서 차례를 기다리는 중(4/4)")
        XCTAssertEqual(waitReasonLabel("run_limit", used: 2, limit: 2, scope: "worktree"), "작업 폴더를 따로 쓰는 팀장의 동시 실행 한도가 다 차서 차례를 기다리는 중(2/2)")
        XCTAssertEqual(waitReasonLabel("run_limit", scope: "worktree"), "작업 폴더를 따로 쓰는 팀장의 동시 실행 한도가 다 차서 차례를 기다리는 중")
        XCTAssertEqual(waitReasonLabel("run_limit", used: 2, limit: 2, scope: "build"), "동시에 일하는 팀원이 다 차서 차례를 기다리는 중(2/2)", "모르는 범위는 지금 글")
        XCTAssertEqual(waitReasonLabel("member_busy", scope: "worktree"), "지금 하던 일이 끝나면 전달")

        // 채팅 말풍선의 대기 줄과 대기열 요약도 같은 칸을 읽는다.
        let summary = try decode(MemberDeliverySummary.self, #"{"memberId":"w","undeliveredCount":1,"unknownCount":0,"deliveringCount":0,"checkingCount":0,"needsOwnerCount":0,"waitingBehindCount":0,"oldestAt":null,"reasons":[],"waitReason":"run_limit","runLimit":{"used":2,"limit":2,"scope":"worktree"}}"#)
        XCTAssertEqual(summary.runLimit?.scope, "worktree")
        let message = Message(id: "m", mine: true,
                              deliveryInfo: [MessageDeliveryInfo(deliveryId: "d", memberId: "w", waitReason: "run_limit", runLimit: DeliveryRunLimit(used: 2, limit: 2, scope: "worktree"))],
                              delivery: "queued")
        let lines = ChatDeliveryWait.lines(message, target: nil)
        XCTAssertEqual(lines.first?.label(), "작업 폴더를 따로 쓰는 팀장의 동시 실행 한도가 다 차서 차례를 기다리는 중(2/2)")
        // 범위만 바뀌어도 말풍선이 다시 그려진다.
        var other = message
        other.deliveryInfo?[0].runLimit = DeliveryRunLimit(used: 2, limit: 2)
        XCTAssertNotEqual(ChatThreadContent(items: [message]), ChatThreadContent(items: [other]))
    }

    // MARK: A2 상태와 요청

    /// 서버는 enabled 칸을 꼭 받는다. 앱은 '묻지 않고 합치기'를 끌 때만 보내고, 나누기를 켜거나 끄는 뜻으로는 보내지 않는다.
    func testRequestBodies() throws {
        XCTAssertEqual(try json(WorktreeModeRequest(enabled: true, pmMayMerge: false)), #"{"enabled":true,"pmMayMerge":false}"#)
        XCTAssertEqual(try json(WorktreeArchiveRequest()), "{}")
        XCTAssertEqual(try json(WorktreeArchiveRequest(confirm: true)), #"{"confirm":true}"#)
    }

    /// 나누면 끝난 일이 어디에 언제 합쳐지는지, 못 나누면 까닭을 쉬운 말로. 아직 모르는 프로젝트는 까닭이 없다.
    func testStatusSaysHowStaffWorkWithoutGitWords() throws {
        let on = ProjectWorktrees(enabled: true, base: "main", writable: true)
        XCTAssertEqual(WorktreeText.status(split: true), "팀장마다 작업 폴더를 따로 써요.")
        XCTAssertEqual(WorktreeText.explanation(on, off: nil, mergesFreely: false),
                       "끝난 일은 먼저 여쭤본 뒤 프로젝트에 합쳐요. 합치는 곳은 프로젝트 폴더의 main 브랜치예요. 전부터 있던 팀장은 파일을 고칠 일이 오면 그때 폴더를 받아요.")
        XCTAssertEqual(WorktreeText.explanation(on, off: nil, mergesFreely: true)?.hasPrefix("끝난 일은 묻지 않고 프로젝트에 합쳐요."), true)
        // 0.4.0 의 처음 동작: 작은 일만 묻지 않는다. 예전에 켠 '묻지 않고 합치기'가 있으면 그쪽 글이다.
        XCTAssertEqual(WorktreeText.explanation(on, off: nil, mergesFreely: false, mergesSmall: true)?.hasPrefix("끝난 일은 묻지 않고 프로젝트에 합쳐요. 지운 파일이나 DB, 비밀 값처럼 확인할 것이 있거나 변경이 크면 카드로 먼저 여쭤봐요."), true)
        XCTAssertEqual(WorktreeText.explanation(on, off: nil, mergesFreely: true, mergesSmall: true)?.contains("카드로"), false)
        XCTAssertFalse(try decode(ProjectWorktrees.self, #"{"enabled":true}"#).mergesWithoutAsking, "옛 서버는 늘 묻는다")
        XCTAssertTrue(try decode(ProjectWorktrees.self, #"{"enabled":true,"mergesWithoutAsking":true}"#).mergesWithoutAsking)

        let project = try decode(Project.self, #"{"id":"p","worktreesOff":{"code":"worktree_not_git","text":"서버가 준 글"}}"#)
        XCTAssertEqual(project.worktreesOff, WorktreesOff(code: "worktree_not_git", text: "서버가 준 글"))
        XCTAssertNil(try decode(Project.self, #"{"id":"p","worktreesOff":"no"}"#).worktreesOff)
        XCTAssertEqual(WorktreeText.status(split: false), "팀장들이 프로젝트 폴더를 함께 써요.")
        XCTAssertEqual(WorktreeText.explanation(nil, off: project.worktreesOff, mergesFreely: false), "따로 나누지 못한 이유: git 저장소가 아니에요", "화면 언어로 다시 그린다")
        XCTAssertEqual(WorktreeText.offReason(WorktreesOff(code: "worktree_new_reason", text: "서버가 준 글")), "서버가 준 글", "모르는 까닭")
        XCTAssertNil(WorktreeText.explanation(nil, off: nil, mergesFreely: false))
        // 지금은 못 나누지만 남은 폴더가 있는 프로젝트.
        XCTAssertEqual(WorktreeText.explanation(ProjectWorktrees(enabled: false, base: "main"), off: project.worktreesOff, mergesFreely: false), "따로 나누지 못한 이유: git 저장소가 아니에요")
    }

    /// 폴더가 없는 팀장에게만, 저절로 나누는 서버에서만 까닭을 보인다.
    func testStaffWithoutAFolderSayWhyTheyShare() {
        var project = Project(id: "p"); project.worktrees = ProjectWorktrees(enabled: true, base: "main", writable: true)
        var member = Member(id: "w"); member.projectId = "p"
        XCTAssertEqual(WorktreeText.sharedLine(member, project: project, always: true), "프로젝트 폴더에서 일해요. 파일을 고칠 일이 오면 작업 폴더를 따로 받아요.")
        XCTAssertNil(WorktreeText.sharedLine(member, project: project, always: false), "옛 서버")
        XCTAssertNil(WorktreeText.sharedLine(member, project: nil, always: true))

        var other = project; other.id = "q"
        XCTAssertNil(WorktreeText.sharedLine(member, project: other, always: true), "다른 프로젝트의 상태를 붙이지 않는다")
        project.worktrees = nil; project.worktreesOff = WorktreesOff(code: "worktree_submodules", text: "")
        XCTAssertEqual(WorktreeText.sharedLine(member, project: project, always: true), "프로젝트 폴더를 함께 써요. 따로 나누지 못한 이유: 서브모듈이 있어 작업 폴더를 따로 만들지 않아요")
        project.worktreesOff = nil
        XCTAssertNil(WorktreeText.sharedLine(member, project: project, always: true), "아직 확인하지 못했다")

        project.worktrees = ProjectWorktrees(enabled: true)
        var lead = member; lead.kind = "conductor"
        XCTAssertNil(WorktreeText.sharedLine(lead, project: project, always: true))
        var manual = member; manual.origin = "manual"
        XCTAssertNil(WorktreeText.sharedLine(manual, project: project, always: true), "직접 띄운 세션은 폴더를 받지 않는다")
        member.worktree = MemberWorktree(state: "active")
        XCTAssertNil(WorktreeText.sharedLine(member, project: project, always: true))
    }

    /// 붙여 받은 폴더는 cwd 가 아니라 산출물 자리 옆에서 안다.
    func testTheFolderIsNextToTheOutputs() {
        XCTAssertEqual(MemberWorktree(outDir: "/r/my app/.worktrees/.out/payment").folder, "/r/my app/.worktrees/payment")
        XCTAssertNil(MemberWorktree(outDir: "").folder)
        XCTAssertNil(MemberWorktree(outDir: "/r/.worktrees/.out/").folder)
        XCTAssertNil(MemberWorktree(outDir: "/r/.worktrees/.out/a/b").folder)
    }

    // MARK: API

    func testRequestsAndTheArchiveRefusal() async throws {
        let ignoredOnce = WorktreeTestBox(true)
        let network = try IsolatedTestNetwork { request in
            let path = request.url?.path ?? ""
            switch (request.httpMethod ?? "GET", path) {
            case ("GET", "/api/projects/p/worktrees"):
                // 원소 하나가 어긋나도(id 없음) 나머지는 읽는다.
                return IsolatedTestHTTPReply(data: Data(#"{"worktrees":[{"id":"wt_1","memberId":"w","memberName":"결제 연동","handle":"payment","path":"/r/.worktrees/payment","branch":"iamceo/payment","base":"main","state":"kept","ahead":2,"dirty":0,"buildKb":null,"lastActiveAt":null,"outFiles":3},{"memberName":"고장"}],"others":[{"path":"/r/.worktrees/demo","branch":"feat/demo","prunable":false,"lockReason":null}],"eligible":true,"reason":null}"#.utf8))
            case ("PUT", "/api/projects/p/worktrees"):
                return IsolatedTestHTTPReply(data: Data(#"{"mode":{"enabled":true,"base":"main","pmMayMerge":false,"maxActive":4,"maxWorktrees":8},"project":{"id":"p","worktrees":{"enabled":true,"base":"main","pmMayMerge":false,"maxActive":4,"maxWorktrees":8,"writable":true}},"warnings":[]}"#.utf8))
            case ("POST", "/api/projects/p/worktrees/wt_1/archive"):
                let confirmed = (request.httpBodyStream.map(Self.read) ?? request.httpBody).map { String(decoding: $0, as: UTF8.self) } == #"{"confirm":true}"#
                if !confirmed && ignoredOnce.take() {
                    return IsolatedTestHTTPReply(status: 409, data: Data(#"{"error":"보관되지 않고 지워질 파일이 있습니다. 목록을 확인한 뒤 다시 누르세요","code":"worktree_ignored_changes","ignored":[".env","supabase/new.sql"],"largeFiles":["big.mov"],"outFiles":3}"#.utf8))
                }
                if !confirmed {
                    return IsolatedTestHTTPReply(status: 409, data: Data(#"{"error":"작업본 안에 다른 git 작업본이 있어 치우지 않았습니다. 그 사본을 먼저 정리하세요: /r/.worktrees/payment/.claude/worktrees/a","code":"worktree_nested"}"#.utf8))
                }
                return IsolatedTestHTTPReply(data: Data(#"{"id":"wt_1","state":"archived","archiveRef":"refs/iamceo/archive/payment-20261220-2300","outFiles":3}"#.utf8))
            default:
                throw URLError(.resourceUnavailable)
            }
        }
        let api = network.makeAPIClient()

        let list = try await api.worktreeList(projectID: "p")
        XCTAssertEqual(list.worktrees.map(\.id), ["wt_1"])
        XCTAssertEqual(list.worktrees.first?.outFiles, 3)
        XCTAssertEqual(list.others, [WorktreeForeign(path: "/r/.worktrees/demo", branch: "feat/demo")])
        XCTAssertFalse(list.isEmpty)

        let saved = try await api.setWorktreeMode(projectID: "p", mode: WorktreeModeRequest(enabled: true, pmMayMerge: false))
        XCTAssertEqual(saved.project.worktrees?.pmMayMerge, false)
        XCTAssertEqual(saved.project.worktrees?.writable, true)
        let put = try XCTUnwrap(network.requests.last)
        XCTAssertEqual(put.httpMethod, "PUT")
        // 켜기 검사·경고(잠금 대기·du)를 기다린다(쓰기 기본 20초보다 길게).
        XCTAssertEqual(put.timeoutInterval, 90)

        // 처음 누르면 지워질 파일 목록이 오고(409), 한 번 더 누르면 confirm 으로 치운다.
        guard case .needsConfirm(let files) = try await api.archiveWorktree(projectID: "p", worktreeID: "wt_1", confirm: false) else {
            return XCTFail("지워질 파일이 있으면 한 번 더 묻는다")
        }
        XCTAssertEqual(files, WorktreeArchiveRefusal(ignored: [".env", "supabase/new.sql"], largeFiles: ["big.mov"], outFiles: 3))
        guard case .archived(let done) = try await api.archiveWorktree(projectID: "p", worktreeID: "wt_1", confirm: true) else {
            return XCTFail("확인 뒤에는 치운다")
        }
        XCTAssertEqual(done.archiveRef, "refs/iamceo/archive/payment-20261220-2300")
        XCTAssertEqual(network.requests.last?.timeoutInterval, 150)
        // 중첩 작업본은 목록만 보이는 오류다(다시 묻지 않는다).
        do {
            _ = try await api.archiveWorktree(projectID: "p", worktreeID: "wt_1", confirm: false)
            XCTFail("중첩 작업본은 거절")
        } catch let error as APIError {
            XCTAssertEqual(error.code, "worktree_nested")
            XCTAssertTrue(error.message.contains(".claude/worktrees/a"))
        }
        await network.close()
    }

    /// 목록 모델: 쓰는 중이 아니면(api nil) 비우고, 치우기는 지워질 파일을 한 번 더 묻고, 거절 까닭을 남기고, 끝나면 다시 읽는다.
    @MainActor func testListModelReadsArchivesAndShowsRefusals() async throws {
        let step = WorktreeTestBox(0)
        let network = try IsolatedTestNetwork { request in
            switch (request.httpMethod ?? "GET", request.url?.path ?? "") {
            case ("GET", "/api/projects/p/worktrees"):
                let kept = step.value < 2
                return IsolatedTestHTTPReply(data: Data((kept
                    ? #"{"worktrees":[{"id":"wt_1","memberName":"도면 변환","handle":"dxf","branch":"iamceo/dxf","state":"kept","ahead":5,"dirty":1,"outFiles":4}],"others":[],"eligible":true,"reason":null}"#
                    : #"{"worktrees":[],"others":[],"eligible":true,"reason":null}"#).utf8))
            case ("POST", "/api/projects/p/worktrees/wt_1/archive"):
                step.value += 1
                switch step.value {
                case 1: return IsolatedTestHTTPReply(status: 409, data: Data(#"{"error":"보관되지 않고 지워질 파일이 있습니다. 목록을 확인한 뒤 다시 누르세요","code":"worktree_ignored_changes","ignored":[".env"],"largeFiles":[],"outFiles":4}"#.utf8))
                case 2: return IsolatedTestHTTPReply(data: Data(#"{"id":"wt_1","state":"archived","archiveRef":"abc","outFiles":4}"#.utf8))
                default: return IsolatedTestHTTPReply(status: 409, data: Data(#"{"error":"이 서버는 작업본을 다루는 서버가 아니라(라이브 홈이 아님) 저장소와 작업본 설정을 바꾸지 않습니다","code":"worktree_writes_disabled"}"#.utf8))
                }
            default: throw URLError(.resourceUnavailable)
            }
        }
        let api = network.makeAPIClient()
        let model = WorktreeListModel()
        await model.load(api, projectID: "p")
        let item = try XCTUnwrap(model.result?.worktrees.first)
        XCTAssertEqual(item.state, "kept")

        await model.archive(api, projectID: "p", item: item, confirm: false)
        XCTAssertEqual(model.refusal?.files.ignored, [".env"], "지워질 파일을 보이고 한 번 더 묻는다")
        XCTAssertNil(model.running)
        XCTAssertNil(model.notice)

        await model.archive(api, projectID: "p", item: item, confirm: true)
        XCTAssertEqual(model.notice, "보관하고 치웠습니다. 산출물 4개는 남겼습니다.")
        XCTAssertEqual(model.result?.isEmpty, true, "치운 뒤 다시 읽는다")

        await model.archive(api, projectID: "p", item: item, confirm: false)
        XCTAssertNotNil(model.failure)

        // 쓰는 중이 아니게 되면(Project.worktrees 없음) 목록을 비운다.
        await model.load(nil, projectID: "p")
        XCTAssertNil(model.result)
        await network.close()
    }

    // MARK: 글

    func testListAndMemberTexts() {
        let working = Member(id: "w", status: "working")
        XCTAssertEqual(WorktreeText.stateLabel("active", member: working), "일하는 중")
        XCTAssertEqual(WorktreeText.stateLabel("active", member: Member(id: "w", status: "asleep")), "잠듦")
        XCTAssertEqual(WorktreeText.stateLabel("active", member: nil), "쓰는 중")
        XCTAssertEqual(["removing", "removed", "closing", "kept", "archived", "gone", "parked"].map { WorktreeText.stateLabel($0, member: working) },
                       ["치우는 중", "치워 둠", "닫는 중", "남겨 둠", "보관하고 치움", "정리됨", "parked"])

        var item = WorktreeListItem(id: "wt_1", branch: "iamceo/payment", state: "kept", ahead: 3, dirty: 0, buildKb: 1_500_000, outFiles: 2)
        XCTAssertEqual(WorktreeText.detail(item), "iamceo/payment · 커밋 3개 · 빌드 1.5 GB · 남은 산출물 2개", "0 은 뺀다")
        // 서버가 5초 안에 못 읽은 칸(null)과 없는 빌드·산출물은 뺀다.
        item.ahead = nil; item.dirty = nil; item.buildKb = nil; item.outFiles = 0
        XCTAssertEqual(WorktreeText.detail(item), "iamceo/payment")

        XCTAssertEqual(WorktreeText.leftover(ahead: 3, dirty: 1), "아직 프로젝트에 합치지 않은 일이 있어요")
        XCTAssertEqual(WorktreeText.leftover(ahead: 0, dirty: 1), "마무리하지 않은 변경이 있어요")
        XCTAssertNil(WorktreeText.leftover(ahead: 0, dirty: nil))
        XCTAssertEqual(WorktreeText.detail(branch: "iamceo/payment", ahead: 2, dirty: 1), "iamceo/payment · 커밋 2개 · 커밋하지 않은 파일 1개")
        XCTAssertEqual(WorktreeText.memberLine(MemberWorktree(state: "active", ahead: 2)), "자기 작업 폴더에서 따로 일해요 · 아직 프로젝트에 합치지 않은 일이 있어요")
        XCTAssertEqual(WorktreeText.memberLine(MemberWorktree(state: "active", ahead: 0)), "자기 작업 폴더에서 따로 일해요")
        XCTAssertEqual(WorktreeText.memberLine(MemberWorktree(state: "removed", ahead: 0)), "작업 폴더를 치워 두었어요. 깨우면 같은 자리에 다시 만들어요.")
        XCTAssertEqual(WorktreeText.memberLine(MemberWorktree(state: "removed", ahead: 0), awake: true), "작업 폴더를 다시 만들지 못해 프로젝트 폴더에서 일해요.")
        // 닫은 팀장의 산출물은 한 줄로 접고, 그때 끝난 기록은 줄로 보이지 않는다.
        var list = WorktreeListResult(worktrees: [WorktreeListItem(id: "a", state: "active"), WorktreeListItem(id: "g", state: "gone", outFiles: 2)])
        XCTAssertEqual(list.rows.map(\.id), ["a", "g"], "옛 서버면 그대로")
        list.outputs = WorktreeOutputs(folders: 1, files: 2, kb: 1_500_000)
        XCTAssertEqual(list.rows.map(\.id), ["a"])
        XCTAssertEqual(WorktreeText.outputsLine(list.outputs!), "파일 2개 · 1.5 GB")

        XCTAssertEqual(WorktreeText.archiveMessage(outFiles: 0), "합치지 않은 커밋은 보관 기록으로 남고 폴더와 브랜치는 지워집니다.")
        XCTAssertEqual(WorktreeText.archiveMessage(outFiles: 4), "합치지 않은 커밋은 보관 기록으로 남고 폴더와 브랜치는 지워집니다. 산출물 4개는 지우지 않고 남깁니다.")
        let refusal = WorktreeArchiveRefusal(ignored: (1...10).map { "f\($0)" }, largeFiles: ["big.mov"], outFiles: 1)
        XCTAssertEqual(WorktreeText.refusalMessage(refusal, limit: 3),
                       "이 파일들은 보관되지 않고 지워집니다.\n무시 파일: f1, f2, f3 외 7개\n50MB 넘는 파일: big.mov\n산출물 1개는 지우지 않고 남깁니다.")
        XCTAssertEqual(WorktreeText.archived(WorktreeArchiveResult(outFiles: 0)), "보관하고 치웠습니다.")
        XCTAssertEqual(WorktreeText.archived(WorktreeArchiveResult(outFiles: 2)), "보관하고 치웠습니다. 산출물 2개는 남겼습니다.")
    }

    // MARK: AppStore

    /// 줄은 서버가 capabilities.worktrees 를 알릴 때만. 옛 서버(칸 없음·404)는 지금 그대로(줄 없음). 다시 붙으면 다시 읽는다.
    @MainActor func testStoreReadsTheCapabilityAgainOnReconnect() async throws {
        let capabilities = WorktreeTestBox(#"{"contractVersion":1,"capabilities":{"worktrees":true}}"#)
        let network = try IsolatedTestNetwork { request in
            switch request.url?.path ?? "" {
            // 기능 조회는 bootstrap 을 받은 뒤에 한다.
            case "/api/bootstrap": return IsolatedTestHTTPReply(data: try JSONEncoder().encode(Bootstrap(projects: [ProjectSummary(id: "p")])))
            case "/api/capabilities":
                let body = capabilities.value
                return body.isEmpty ? IsolatedTestHTTPReply(status: 404) : IsolatedTestHTTPReply(data: Data(body.utf8))
            default: return IsolatedTestHTTPReply(status: 404)
            }
        }
        let store = AppStore(session: network.session, persistCredentials: false)
        store.endpoint = network.endpoint.url.absoluteString; store.accessCode = "fixture-only"
        XCTAssertFalse(store.serverWorktrees, "연결 전")
        await store.connect()
        XCTAssertTrue(store.serverWorktrees)

        // 나갔다가 같은 주소가 되돌린 옛 서버(칸 없음)로 다시 붙으면 없는 것으로 읽는다.
        store.disconnect()
        capabilities.value = #"{"contractVersion":1,"capabilities":{}}"#
        store.accessCode = "fixture-only"
        await store.connect()
        XCTAssertFalse(store.serverWorktrees, "되돌린 옛 서버")
        store.disconnect()

        // 기능 조회가 없는 아주 옛 서버(404).
        capabilities.value = ""
        let oldest = AppStore(session: network.session, persistCredentials: false)
        oldest.endpoint = network.endpoint.url.absoluteString; oldest.accessCode = "fixture-only"
        await oldest.connect()
        XCTAssertFalse(oldest.serverWorktrees)
        oldest.disconnect()
        await network.close()
    }

    private static func read(_ stream: InputStream) -> Data {
        stream.open(); defer { stream.close() }
        var data = Data(), buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

/// 시험 처리기(다른 스레드)와 시험 본문이 함께 쓰는 값.
private final class WorktreeTestBox<Value: Sendable>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value {
        get { lock.withLock { stored } }
        set { lock.withLock { stored = newValue } }
    }
}
private extension WorktreeTestBox where Value == Bool {
    /// 참이면 한 번만 참을 돌려주고 거짓으로 바꾼다.
    func take() -> Bool { lock.withLock { defer { stored = false }; return stored } }
}
