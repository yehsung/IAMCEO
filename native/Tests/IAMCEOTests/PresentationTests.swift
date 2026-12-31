import Foundation
import XCTest
@testable import IAMCEO

final class PresentationTests: XCTestCase {
    @MainActor func testOfficeCountsMatchHomeClassificationIncludingUnavailableObservations() {
        var members = MemberStatusInfo.order.map { Member(id: $0, status: $0, blockedReason: $0 == "blocked" ? "permission" : nil) }
        for code in ["progress_stalled", "start_stalled", "timeout"] {
            for freshness in ["fresh", "stale", "unknown"] {
                members.append(Member(id: "\(code)-\(freshness)", status: "working", statusObservation:
                    StatusObservation(freshness: freshness, ownership: "verified", error: ObservationError(code: code, note: code))))
            }
        }
        members.append(Member(id: "conflict", status: "working", statusObservation: StatusObservation(freshness: "fresh", ownership: "conflict")))
        let home = MemberStatusInfo.summaryCounts(members)
        let office = OfficeView.counts(members)
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: office.map { ($0.status, $0.count) }), home)
        XCTAssertEqual(office.first { $0.status == "unknown" }?.label, "상태 확인 불가")
        XCTAssertEqual(office.first { $0.status == "idle" }?.label, "쉬는 중")
        XCTAssertEqual(office.reduce(0) { $0 + $1.count }, members.count)
        for member in members where MemberStatusInfo.isUncertain(member) {
            XCTAssertEqual(officeStateLabel(member), MemberStatusInfo(member).label)
        }
    }

    func testQuietRunAdvisoriesPreserveWorkingBadgeAndShareSummaryClassification() throws {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        for code in ["progress_stalled", "start_stalled"] {
            var member = Member(id: code, status: "working", statusObservation: StatusObservation(source: "core", freshness: "fresh", ownership: "verified",
                error: ObservationError(code: code, note: "technical diagnostic")))
            member.executionState = MemberExecutionState(runId: "run", inputReceivedAt: "2027-01-15T07:34:00Z", lastProgressAt: "2027-01-15T07:34:00Z")
            // Use a fixed baseline so the elapsed line can be asserted independently of wall time.
            let baseline = try XCTUnwrap(ISO8601DateFormatter().date(from: "2027-01-15T07:34:00Z"))
            XCTAssertEqual(MemberStatusInfo.progressNote(member, now: baseline.addingTimeInterval(30 * 60)), "화면 출력 없이 30분째 진행 중")
            XCTAssertEqual(MemberStatusInfo(member).label, "일하는 중")
            XCTAssertTrue(MemberStatusInfo(member).live)
            XCTAssertFalse(MemberStatusInfo.isUncertain(member))
            XCTAssertEqual(MemberStatusInfo.summaryCounts([member]), ["working": 1])
            XCTAssertFalse(MemberObservationInfo(member).error?.contains("technical") ?? true)
            for freshness in ["stale", "unknown", nil] as [String?] {
                var stale = member; stale.statusObservation?.freshness = freshness
                XCTAssertTrue(MemberStatusInfo.isUncertain(stale))
                XCTAssertEqual(MemberStatusInfo(stale).label, "상태 확인 불가")
                XCTAssertNil(MemberStatusInfo.progressNote(stale, now: now))
            }
            for ownership in ["unknown", "conflict", nil] as [String?] {
                var unowned = member; unowned.statusObservation?.ownership = ownership
                XCTAssertTrue(MemberStatusInfo.isUncertain(unowned))
                XCTAssertEqual(MemberStatusInfo.summaryCounts([member, unowned]), ["working": 1, "unknown": 1])
            }
        }
    }

    func testAllObservationFailureCodesRemainUncertainAndFolderTrustRemainsApproval() {
        let codes = ["unsupported_generation", "session_owned", "no_owned_terminal", "multiple_terminals", "ownership_changed",
                     "core_owner_conflict", "timeout", "protocol", "down", "closed", "rpc", "config", "unavailable", "unsupported",
                     "conflict", "stale", "not_found", "error", "status_unknown", "snapshot_failed", "disconnected", "future_failure"]
        for code in codes {
            let member = Member(status: "working", statusObservation: StatusObservation(freshness: "fresh", ownership: "verified", error: ObservationError(code: code, note: code)))
            XCTAssertTrue(MemberStatusInfo.isUncertain(member), code)
            XCTAssertEqual(MemberStatusInfo(member).label, "상태 확인 불가", code)
            XCTAssertEqual(MemberStatusInfo.summaryCounts([member]), ["unknown": 1], code)
        }
        let trust = Member(backend: "core", status: "blocked", blockedReason: "setup", statusObservation: StatusObservation(source: "core", freshness: "fresh", ownership: "verified", error: ObservationError(code: "folder_trust", note: "폴더 신뢰")))
        XCTAssertFalse(MemberStatusInfo.isUncertain(trust))
        XCTAssertEqual(MemberStatusInfo.summaryCounts([trust]), ["blocked": 1])
        XCTAssertEqual(MemberStatusInfo(trust).label, "승인 창 앞")
    }

    /// 샘플은 잘 돌아가는 팀이다(대표 요청 2026-11-11): 홈의 '내 차례'에 오류·승인 창·전달 실패가 없고, 관측도 모두 정상이다.
    func testDemoHomeHasNoErrorApprovalOrFailedDelivery() throws {
        let (_, state) = DemoFixtures.workspace(now: Date(timeIntervalSince1970: 1_800_000_000))
        for member in state.members {
            XCTAssertEqual(member.statusObservation?.freshness, "fresh", member.id)
            XCTAssertEqual(member.statusObservation?.ownership, "verified", member.id)
            XCTAssertNotNil(member.statusObservation?.observedAt, member.id)
            XCTAssertNil(member.statusObservation?.error, member.id)
            XCTAssertNotEqual(MemberStatusInfo(member).label, "상태 확인 불가", member.id)
        }
        let attention = HomeAttention(members: state.members, notices: state.deliveryNotices, messages: state.messages)
        XCTAssertTrue(attention.members.isEmpty)
        XCTAssertTrue(attention.failedMessages.isEmpty)
        XCTAssertTrue(attention.missingMembers.isEmpty)
        XCTAssertEqual(attention.unassigned, 0)
        XCTAssertTrue(InboxHomePolicy.approvals(state.members).isEmpty)
        XCTAssertEqual(state.deliveryNotices?.version, 2)
        // 결재 대기는 남아 있다: 한 팀장이 대표의 답을 기다린다.
        XCTAssertEqual(state.members.filter { $0.status == "waiting" }.map(\.id), ["m-pg"])
        XCTAssertEqual(MemberStatusInfo(try XCTUnwrap(state.members.first { $0.id == "m-pg" })).label, "내 답 기다림")
        XCTAssertFalse(state.decisions.filter { $0.status == "open" }.isEmpty)
    }

    func testHomeOnlyAddsFailedMessageWhenRecoveryNeedsOwner() {
        let member = Member(id: "m", status: "working")
        let failed = Message(id: "failed", mine: true, body: "지시", targetMemberId: "m", delivery: "failed")
        func attention(_ value: MemberDeliverySummary, messages: [Message] = [failed]) -> HomeAttention {
            HomeAttention(members: [member], notices: DeliveryNotices(version: 2, members: [value],
                          unassigned: UnassignedDeliverySummary(undeliveredCount: 0, unknownCount: 0, needsOwnerCount: 0)), messages: messages)
        }
        for value in [summary(checking: 123), summary(unknown: 10), summary()] {
            XCTAssertTrue(attention(value).failedMessages.isEmpty)
            XCTAssertTrue(attention(value).members.isEmpty)
        }
        XCTAssertEqual(attention(summary(needsOwner: 1)).failedMessages.map(\.id), [failed.id])
        let delivered = Message(id: "delivered", mine: true, body: "지시", targetMemberId: "m", delivery: "delivered")
        XCTAssertTrue(attention(summary(needsOwner: 1), messages: [failed, delivered]).failedMessages.isEmpty)
        XCTAssertTrue(HomeAttention(members: [member], notices: nil, messages: [failed]).failedMessages.isEmpty)
        // 0.4.0(C9): 홈은 못 보낸 글만 추린 목록(AppStore.failedDeliveries)을 넘긴다. 글 전체를 넘긴 것과 결과와 차례가 같다.
        var sent = failed; sent.delivery = "delivered"
        for messages in [[failed], [failed, sent], [failed, failed], [sent, failed]] {
            let kept = unresolvedDeliveries(messages, status: "failed")
            XCTAssertEqual(unresolvedDeliveries(kept, status: "failed"), kept)
        }
    }

    /// F8: 샘플에는 전달 실패 글이 없다. 실패한 글을 다시 보내도 샘플 서버는 같은 id 의 글(이미 전달됨)을 돌려줄 뿐 새 글을 만들지 않는다.
    @MainActor func testDemoResendStaysInsideTheSample() async throws {
        let store = AppStore(demo: true, persistCredentials: false)
        defer { store.prepareForReplacement() }
        try await waitWhile({ !store.uiCanWrite }, timeout: .seconds(15))
        guard let message = store.messages.first(where: { $0.id == "x7" }) else {
            return XCTFail("샘플에 대표가 팀장에게 보낸 지시가 없습니다")
        }
        XCTAssertEqual(message.delivery, "delivered")
        let count = store.messages.count
        var failed = message; failed.delivery = "failed"
        let sent = await store.resend(failed)
        XCTAssertTrue(sent)
        XCTAssertNil(store.errorMessage)
        XCTAssertEqual(store.messages.count, count)
        XCTAssertEqual(store.messages.first(where: { $0.id == message.id })?.delivery, "delivered")
    }

    func testObservationFailureKeepsLastStateAndDedicatedTimestamp() {
        let member = Member(status: "working", lastError: "지난 턴 오류", updatedAt: "new-db-time",
                            statusObservation: StatusObservation(source: "core", observedAt: "last-observation", freshness: "stale",
                                                                 ownership: "unknown", error: ObservationError(code: "timeout", note: "재관측 중")))
        let info = MemberStatusInfo(member)
        XCTAssertEqual(info.label, "상태 확인 불가")
        XCTAssertFalse(info.live)
        XCTAssertFalse(info.needsMe)
        XCTAssertEqual(MemberObservationInfo(member).lastStatus, "일하는 중")
        XCTAssertEqual(MemberObservationInfo(member).lastObservedAt, "last-observation")
        XCTAssertEqual(MemberObservationInfo(member).error, "재관측 중")
        XCTAssertNil(MemberObservationInfo(Member(updatedAt: "db-time")).lastObservedAt)
    }

    func testOnlyConfirmedApprovalIsCalledApproval() {
        for reason in [nil, "setup", "status_unknown", "future"] as [String?] {
            let info = MemberStatusInfo(Member(status: "blocked", blockedReason: reason))
            XCTAssertNotEqual(info.label, "승인 창 앞")
            XCTAssertFalse(info.needsMe)
        }
        for reason in ["permission", "selection"] {
            XCTAssertEqual(MemberStatusInfo(Member(status: "blocked", blockedReason: reason)).label, "승인 창 앞")
            XCTAssertTrue(MemberStatusInfo(Member(status: "blocked", blockedReason: reason)).needsMe)
            var observed = Member(status: "blocked", blockedReason: reason,
                                  statusObservation: StatusObservation(source: "herdr", observedAt: "observed", freshness: "fresh",
                                                                       ownership: "verified", consecutiveFailures: 0))
            XCTAssertEqual(MemberStatusInfo(observed).label, "승인 창 앞")
            XCTAssertTrue(MemberStatusInfo(observed).needsMe)
            observed.statusObservation?.freshness = "stale"
            observed.statusObservation?.ownership = "unknown"
            observed.statusObservation?.error = ObservationError(code: "disconnected", note: "연결 끊김")
            XCTAssertEqual(MemberStatusInfo(observed).label, "상태 확인 불가")
            XCTAssertFalse(MemberStatusInfo(observed).needsMe)
        }
        XCTAssertEqual(MemberStatusInfo("blocked").label, "승인 창 앞") // Existing string initializer remains compatible.
        let conflict = MemberStatusInfo(Member(status: "idle", statusObservation: StatusObservation(ownership: "conflict")))
        XCTAssertTrue(conflict.needsMe)
        XCTAssertFalse(conflict.live)
        XCTAssertEqual(MemberStatusInfo(Member(status: "future-status")).label, "상태 확인 불가")
    }

    func testCoreFolderTrustReusesApprovalInInboxAndHomeOnlyWithVerifiedEvidence() {
        let observation = StatusObservation(source: "core", observedAt: "observed", freshness: "fresh", ownership: "verified",
                                            error: ObservationError(code: "folder_trust", note: "폴더 신뢰 확인 창에서 멈췄습니다: /fixture"))
        let member = Member(id: "trust", backend: "core", status: "blocked", paneId: "t1", blockedReason: "setup", statusObservation: observation)
        XCTAssertTrue(member.canReadCLIApproval)
        XCTAssertEqual(MemberStatusInfo(member).tone, .approval)
        XCTAssertTrue(MemberStatusInfo(member).needsMe)
        XCTAssertEqual(HomeAttention(members: [member], notices: nil, messages: []).members.map { $0.member.id }, ["trust"])
        for change in ["stale", "unknown", "otherError", "otherSource", "otherBackend", "working", "noPane"] {
            var other = member
            switch change {
            case "stale": other.statusObservation?.freshness = "stale"
            case "unknown": other.statusObservation?.ownership = "unknown"
            case "otherError": other.statusObservation?.error = ObservationError(code: "status_unknown", note: "알 수 없는 창")
            case "otherSource": other.statusObservation?.source = "herdr"
            case "otherBackend": other.backend = "herdr"
            case "working": other.status = "working"
            default: other.paneId = nil
            }
            XCTAssertFalse(other.canReadCLIApproval, change)
            if change != "noPane" { XCTAssertNotEqual(MemberStatusInfo(other).tone, .approval, change) }
        }
    }

    func testManualStatusAndLastReportDoNotUseUpdatedAt() {
        let member = Member(origin: "manual", status: "working", now: "지난 작업", next: "보존할 예정",
                            updatedAt: "unrelated-edit", nowAt: "report-time", manualActivityAt: "tool-time")
        XCTAssertTrue(MemberStatusInfo(member).label.contains("추정"))
        XCTAssertFalse(MemberStatusInfo(member).live)
        XCTAssertEqual(MemberObservationInfo(member).manualActivityAt, "tool-time")
        XCTAssertEqual(LastReportInfo(member).label, "마지막 보고")
        XCTAssertEqual(LastReportInfo(member).text, "지난 작업")
        XCTAssertEqual(LastReportInfo(member).reportedAt, "report-time")
        XCTAssertEqual(LastReportInfo(member).next, "보존할 예정")
        XCTAssertNil(LastReportInfo(Member(updatedAt: "db-time")).reportedAt)
        XCTAssertNil(LastReportInfo(Member(nowAt: "report-time")).reportedAt, "보고한 글이 없으면 '2분 전'과 '아직 보고가 없습니다'를 함께 보이지 않는다")
        XCTAssertEqual(LastReportInfo(Member()).text, "아직 보고가 없습니다")
    }

    func testUncollectedSubagentsNeverInventZeroFromLegacyField() {
        XCTAssertNil(SubagentInfo(Member(subagents: 0)).count)
        XCTAssertNil(SubagentInfo(Member(subagents: 8)).count)
        XCTAssertEqual(SubagentInfo(Member(subagentState: SubagentState(quality: "exact", count: 0))).count, 0)
        XCTAssertTrue(SubagentInfo(Member(subagentState: SubagentState(quality: "estimated", count: 2))).label.contains("추정"))
        for quality in ["unknown", "unsupported", "future"] {
            XCTAssertNil(SubagentInfo(Member(subagentState: SubagentState(quality: quality, count: 10))).count)
        }
        XCTAssertNil(SubagentInfo(Member(subagentState: SubagentState(quality: "exact", count: -1))).count)
    }

    /// 0.2.7(묶음 6): 서버 status 는 쉬는 중(새 지시를 받음) 그대로이고, 서버가 잰 서브에이전트가 돌면 화면은 '서브에이전트 일하는 중'이다.
    @MainActor func testIdleLeadWithWorkingSubagentsReadsAsWorkingEverywhere() {
        let busy = Member(id: "busy", status: "idle", subagentState: SubagentState(quality: "exact", count: 2))
        XCTAssertEqual(busy.subagentsAtWork, 2)
        XCTAssertEqual(busy.presentedStatus, "working")
        let info = MemberStatusInfo(busy)
        XCTAssertEqual(info.label, "서브에이전트 일하는 중")
        XCTAssertEqual(info.tone, MemberStatusInfo("working").tone)
        XCTAssertEqual(info.icon, MemberStatusInfo("working").icon)
        XCTAssertTrue(info.live)
        XCTAssertFalse(info.needsMe)
        XCTAssertEqual(info.explanation, "턴은 끝났고 서브에이전트 2개가 뒤에서 일하고 있습니다. 새 지시는 바로 받습니다.")
        XCTAssertEqual(MemberStatusInfo(Member(status: "idle", subagentState: SubagentState(quality: "estimated", count: 3))).explanation,
                       "턴은 끝났고 서브에이전트 약 3개가 뒤에서 일하고 있습니다. 새 지시는 바로 받습니다.")
        // 홈의 요약·사무실의 수: 일하는 중으로 센다. 사무실 글도 같은 말.
        let rest = Member(id: "rest", status: "idle")
        XCTAssertEqual(MemberStatusInfo.summaryCounts([busy, rest]), ["working": 1, "idle": 1])
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: OfficeView.counts([busy, rest]).map { ($0.status, $0.count) }), ["working": 1, "idle": 1])
        XCTAssertEqual(officeStateLabel(busy), "서브에이전트 일하는 중")
        XCTAssertEqual(officeStateLabel(rest), "쉬는 중")
        // 모르거나(unknown·unsupported·옛 subagents 칸만) 0 이면 쉬는 중 그대로다.
        for quiet in [Member(status: "idle"), Member(status: "idle", subagents: 3), Member(status: "idle", subagentState: SubagentState(quality: "unknown", count: nil)),
                      Member(status: "idle", subagentState: SubagentState(quality: "exact", count: 0)), Member(status: "idle", subagentState: SubagentState(quality: "unsupported", count: 4))] {
            XCTAssertNil(quiet.subagentsAtWork)
            XCTAssertEqual(quiet.presentedStatus, "idle")
            XCTAssertEqual(MemberStatusInfo(quiet).label, "쉬는 중")
        }
        // 다른 상태는 그 상태가 먼저다(일하는 중·내 답 기다림·승인 창 앞·오류·잠듦).
        for status in ["working", "waiting", "blocked", "error", "asleep", "offline"] {
            let other = Member(status: status, blockedReason: status == "blocked" ? "permission" : nil, subagentState: SubagentState(quality: "exact", count: 2))
            XCTAssertNil(other.subagentsAtWork, status)
            XCTAssertEqual(other.presentedStatus, status)
            XCTAssertEqual(MemberStatusInfo(other).label, MemberStatusInfo(status).label, status)
        }
        // 관측이 낡았으면 '상태 확인 불가'가 먼저다.
        let stale = Member(status: "idle", statusObservation: StatusObservation(freshness: "stale", ownership: "verified"), subagentState: SubagentState(quality: "exact", count: 2))
        XCTAssertEqual(MemberStatusInfo(stale).label, "상태 확인 불가")
        XCTAssertEqual(MemberStatusInfo.summaryCounts([stale]), ["unknown": 1])
        // 프로젝트 줄의 '일하는 중' 수: 서버가 따로 보내는 수를 더한다(구형 서버는 0).
        let project = ProjectSummary(id: "p", workingCount: 1, memberCount: 3, subagentWorkingCount: 2)
        XCTAssertEqual(project.presentedWorkingCount, 3)
        XCTAssertEqual(projectRailLine(project), "3명 일하는 중")
        XCTAssertTrue(projectStatusLine(project).contains("3명 일하는 중"))
        XCTAssertEqual(projectRailLine(ProjectSummary(id: "q", memberCount: 2, subagentWorkingCount: 1)), "1명 일하는 중")
    }

    /// 0.4.0 Mac 왼쪽 목록: 급한 것 하나만. 결재 → 막힌 일·오류 → 일하는 중 → 쉬는 중.
    func testRailLinePicksTheMostUrgent() {
        var project = ProjectSummary(id: "p", runnerEnabled: true, decisionCount: 2, workingCount: 1, blockedCount: 1, errorCount: 1, memberCount: 4)
        let stuck = OwnerRequestSummary(open: 3, blocked: 3)
        XCTAssertEqual(projectUrgentLine(project, requests: stuck), "결재 2건"); XCTAssertFalse(projectLineIsStuck(project, requests: stuck))
        project.decisionCount = 0
        XCTAssertEqual(projectUrgentLine(project, requests: stuck), "승인 창 앞 1명"); XCTAssertTrue(projectLineIsStuck(project))
        project.blockedCount = 0
        XCTAssertEqual(projectUrgentLine(project, requests: stuck), "오류 1명"); XCTAssertTrue(projectLineIsStuck(project))
        project.errorCount = 0
        XCTAssertEqual(projectUrgentLine(project, requests: stuck), "막힌 요청 3건"); XCTAssertTrue(projectLineIsStuck(project, requests: stuck))
        XCTAssertEqual(projectUrgentLine(project), "1명 일하는 중"); XCTAssertFalse(projectLineIsStuck(project))
        project.workingCount = 0
        XCTAssertEqual(projectUrgentLine(project), "쉬는 중")
        project.runnerEnabled = false
        XCTAssertEqual(projectUrgentLine(project), "시작 전")
        XCTAssertEqual(projectUrgentLine(ProjectSummary(id: "n", runnerEnabled: true)), "아직 팀원 없음")
    }

    /// 같은 수를 글과 배지로 두 번 적지 않는다. 다른 일이 섞였으면 배지가 남는다.
    func testRailBadgeDoesNotRepeatTheLine() {
        let project = ProjectSummary(id: "p", decisionCount: 3)
        XCTAssertFalse(projectBadgeShows(project, count: 3, danger: false)); XCTAssertTrue(projectBadgeShows(project, count: 5, danger: false))
        XCTAssertTrue(projectBadgeShows(project, count: 3, danger: true), "오류의 색은 감추지 않는다")
        XCTAssertFalse(projectBadgeShows(ProjectSummary(id: "p"), count: 0, danger: false)); XCTAssertTrue(projectBadgeShows(ProjectSummary(id: "p"), count: 1, danger: false))
    }

    /// 0.2.7(묶음 6 검토): 받는 이 목록과 사무실 글도 팀 배지·대화 머리와 같은 말이다. 받는 이 목록의 다른 상태는 지금처럼 서버 status 의 글.
    @MainActor func testRecipientListAndOfficeLineSayWhatSubagentsDo() {
        let busy = Member(id: "busy", status: "idle", subagentState: SubagentState(quality: "exact", count: 2))
        // 받는 이 목록: 그냥 '일하는 중'(보낸 지시가 기다린다고 읽힘)이 아니라 '서브에이전트 일하는 중'.
        XCTAssertEqual(MemberStatusInfo.presented(busy).label, "서브에이전트 일하는 중")
        XCTAssertEqual(MemberStatusInfo.presented(busy).explanation, MemberStatusInfo(busy).explanation)
        XCTAssertTrue(MemberStatusInfo.presented(busy).live)
        XCTAssertEqual(MemberStatusInfo.presented(Member(status: "idle")).label, "쉬는 중")
        XCTAssertEqual(MemberStatusInfo.presented(Member(status: "working", subagentState: SubagentState(quality: "exact", count: 2))).label, "일하는 중")
        // 서브에이전트가 없으면 지금처럼 status 의 글이다(관측 갈래를 새로 보지 않는다).
        let stale = Member(status: "idle", statusObservation: StatusObservation(freshness: "stale", ownership: "verified"))
        XCTAssertEqual(MemberStatusInfo.presented(stale).label, MemberStatusInfo("idle").label)
        // 사무실 글: 맡은 일 글이 없으면 '맡은 일 없음' 대신 서브에이전트 수(추정이면 '약').
        XCTAssertEqual(busy.subagentsAtWorkLine, "서브에이전트 2개")
        XCTAssertEqual(officeDetail(busy), "서브에이전트 2개")
        XCTAssertEqual(officeDetail(Member(status: "idle", subagentState: SubagentState(quality: "estimated", count: 3))), "서브에이전트 약 3개")
        XCTAssertEqual(officeDetail(Member(status: "idle", now: "가짜 조사 맡김", subagentState: SubagentState(quality: "exact", count: 2))), "서브에이전트 2개 · 마지막: 가짜 조사 맡김")
        // 일하는 팀장(턴이 도는 중)은 서브에이전트가 있어도 지금처럼 '지금' 글 그대로다.
        XCTAssertEqual(officeDetail(Member(status: "working", now: "가짜 일", subagentState: SubagentState(quality: "exact", count: 2))), "가짜 일")
        XCTAssertNil(Member(status: "idle").subagentsAtWorkLine)
        XCTAssertEqual(officeDetail(Member(status: "idle")), "맡은 일 없음")
        XCTAssertEqual(officeDetail(Member(status: "working")), "맡은 일 없음")
    }

    /// 0.2.7 화면 재확인 N5: 말풍선은 서브에이전트만 일하는 팀장에게 상태 글을 따로 쓰지 않는다('서브에이전트'가 두 번 나왔다).
    /// 그 밖의 팀장은 전과 같고, 읽기 도움말(접근성)에는 상태가 그대로 있다. 화면째 자리는 PreReleaseCheckTests 가 잰다.
    @MainActor func testOfficeBubbleSaysSubagentsOnceButStillReadsTheState() {
        let busy = Member(id: "busy", name: "가짜 개발", status: "idle", now: "가짜 판 8 값 넣는 중", subagentState: SubagentState(quality: "exact", count: 2))
        XCTAssertFalse(officeBubbleShowsState(busy))
        XCTAssertFalse(officeBubbleShowsState(Member(status: "idle", subagentState: SubagentState(quality: "estimated", count: 3))))
        for other in [Member(status: "idle"), Member(status: "working", subagentState: SubagentState(quality: "exact", count: 2)),
                      Member(status: "waiting"), Member(status: "blocked", blockedReason: "permission"), Member(status: "error"),
                      Member(status: "asleep"), Member(status: "offline"), Member(status: "idle", subagentState: SubagentState(quality: "unknown", count: nil))] {
            XCTAssertTrue(officeBubbleShowsState(other), other.status)
        }
        // 읽기 도움말: 이름, 상태, 하는 일 — 화면에서 뺀 상태도 읽는다.
        XCTAssertEqual(officeBubbleAccessibilityLabel(busy, line: officeDetail(busy)),
                       "가짜 개발, 서브에이전트 일하는 중, 서브에이전트 2개 · 마지막: 가짜 판 8 값 넣는 중")
        let working = Member(id: "w", name: "가짜 서버", status: "working", now: "가짜 시험")
        XCTAssertEqual(officeBubbleAccessibilityLabel(working, line: officeDetail(working)), "가짜 서버, 일하는 중, 가짜 시험")
        XCTAssertEqual(officeBubbleAccessibilityLabel(nil, line: "모두 쉬는 중입니다."), "모두 쉬는 중입니다.")
    }

    func testProjectSummaryDecodesSubagentWorkingCountAndOldServersMeanZero() throws {
        let decoder = JSONDecoder()
        XCTAssertEqual(try decoder.decode(ProjectSummary.self, from: Data(#"{"id":"p","workingCount":1,"subagentWorkingCount":2}"#.utf8)).subagentWorkingCount, 2)
        XCTAssertEqual(try decoder.decode(ProjectSummary.self, from: Data(#"{"id":"p","workingCount":1}"#.utf8)).subagentWorkingCount, 0)
    }

    private func summary(needsOwner: Int = 0, checking: Int = 0, unknown: Int = 0) -> MemberDeliverySummary {
        MemberDeliverySummary(memberId: "m", undeliveredCount: 123, unknownCount: unknown, deliveringCount: 0,
                              checkingCount: checking, needsOwnerCount: needsOwner, waitingBehindCount: 100,
                              oldestAt: nil, reasons: [])
    }

    func testDeliveryAggregatesUseAllRowsAndOnlyNeedsOwnerCreatesAttention() {
        for value in [summary(checking: 123), summary(unknown: 10), summary()] {
            XCTAssertFalse(DeliveryInfo(value).needsOwner)
        }
        let info = DeliveryInfo(summary(needsOwner: 123, checking: 300))
        XCTAssertEqual(info.label, "전달 확인 99+")
        XCTAssertTrue(info.explanation.contains("123건"))
        XCTAssertTrue(info.needsOwner)
        XCTAssertEqual(DeliveryInfo.badgeCount(-1), "0")
        XCTAssertEqual(DeliveryInfo.badgeCount(99), "99")
        XCTAssertNil(DeliveryInfo(nil))
        XCTAssertEqual(DeliveryInfo("delivered")?.label, "받음")
        XCTAssertEqual(DeliveryInfo(DeliveryNoticeItem(id: "d", phase: .retryWait)).label, "자동 재전송 대기")
        XCTAssertEqual(DeliveryInfo(DeliveryNoticeItem(id: "d", status: "delivered", phase: .resolved)).label, "받음")
        XCTAssertNotEqual(DeliveryInfo(DeliveryNoticeItem(id: "d", status: "delivered", phase: .unknown)).label, "받음")
        XCTAssertTrue(DeliveryInfo(DeliveryNoticeItem(id: "d", phase: .stopped)).explanation.contains("알 수 없습니다"))
    }

    func testHomeDeliverySummaryOmitsZeroCountsAndOwnerConfirmation() {
        func value(unknown: Int = 0, undelivered: Int = 0, waitingBehind: Int = 0) -> MemberDeliverySummary {
            MemberDeliverySummary(memberId: "m", undeliveredCount: undelivered, unknownCount: unknown,
                                  deliveringCount: 3, checkingCount: 4, needsOwnerCount: 1,
                                  waitingBehindCount: waitingBehind, oldestAt: nil, reasons: [])
        }
        XCTAssertEqual(homeDeliverySummary(value(undelivered: 1)), "미전달 1")
        XCTAssertEqual(homeDeliverySummary(value(unknown: 2)), "미확인 2")
        XCTAssertEqual(homeDeliverySummary(value(waitingBehind: 3)), "뒤에서 대기 3")
        XCTAssertEqual(homeDeliverySummary(value(unknown: 2, undelivered: 1)), "미확인 2 · 미전달 1")
        XCTAssertEqual(homeDeliverySummary(value(unknown: 2, waitingBehind: 3)), "미확인 2 · 뒤에서 대기 3")
        XCTAssertEqual(homeDeliverySummary(value(undelivered: 1, waitingBehind: 3)), "미전달 1 · 뒤에서 대기 3")
        XCTAssertEqual(homeDeliverySummary(value(unknown: 2, undelivered: 1, waitingBehind: 3)),
                       "미확인 2 · 미전달 1 · 뒤에서 대기 3")
        XCTAssertNil(homeDeliverySummary(value()))
        XCTAssertNil(homeDeliverySummary(value(unknown: -1, undelivered: -2, waitingBehind: -3)))
        XCTAssertEqual(homeDeliverySummary(value(unknown: -1, undelivered: 123, waitingBehind: -3)), "미전달 123")

        // Compact Home copy must not remove the full detail's owner-confirmation information.
        XCTAssertEqual(DeliveryInfo(value(undelivered: 1)).label, "전달 확인 1")
        XCTAssertEqual(DeliveryInfo(value(undelivered: 1)).explanation, "전달 확인이 필요한 항목 1건입니다.")
        XCTAssertTrue(DeliveryInfo(value()).needsOwner)
    }

    func testEvidenceAbsenceNeedsCompleteScanAndDoesNotMeanNotReceived() {
        func evidence(_ verdict: EvidenceVerdict, complete: Bool) -> DeliveryEvidence {
            DeliveryEvidence(source: "codex_jsonl", verdict: verdict, location: "private-path", code: "test", complete: complete, checkedAt: "time")
        }
        XCTAssertEqual(DeliveryEvidenceInfo(evidence(.present, complete: false)).label, "확인됨")
        XCTAssertEqual(DeliveryEvidenceInfo(evidence(.absent, complete: true)).label, "해당 없음")
        XCTAssertTrue(DeliveryEvidenceInfo(evidence(.absent, complete: true)).detail.contains("미수신을 확정하지 않습니다"))
        XCTAssertEqual(DeliveryEvidenceInfo(evidence(.absent, complete: false)).label, "취득 불가")
        XCTAssertEqual(DeliveryEvidenceInfo(evidence(.unknown, complete: true)).label, "취득 불가")
        let composer = DeliveryEvidenceInfo(DeliveryEvidence(source: "core_screen", verdict: .present, location: "composer", code: "draft_pending", complete: true, checkedAt: "time"))
        XCTAssertEqual(composer.sourceLabel, "입력칸")
        XCTAssertTrue(composer.detail.contains("받았다는 뜻은 아닙니다"))
    }

    func testConfirmedAbsenceAndIdentityNotesUseServerEvidenceAndActions() {
        let note = "기록상 아직 안 들어갔습니다. 입력칸에 다른 글이 있어 자동으로 넣지 않았습니다."
        var item = DeliveryNoticeItem(id: "d", deliveryId: "d", status: "held", phase: .needsOwner,
                                     reason: "complete_range_without_marker", note: note, version: 2,
                                     evidence: [DeliveryEvidence(source: "codex_jsonl", verdict: .absent, location: "none",
                                                                 code: "complete_range_without_marker", complete: true, checkedAt: "time")],
                                     allowedActions: [.recheck, .retryWithRisk, .stopRetry])
        XCTAssertEqual(DeliveryInfo(item).explanation, note)
        XCTAssertTrue(deliveryPanelActions(item).contains(.retryWithRisk))
        item.reason = "identity_changed"; item.note = "세션이 다시 열려 이전 입력의 결과를 이어서 확인하지 못했습니다."
        XCTAssertEqual(DeliveryInfo(item).explanation, item.note)
        XCTAssertTrue(deliveryPanelActions(item).contains(.retryWithRisk))
        item.evidence = []
        XCTAssertFalse(deliveryPanelActions(item).contains(.retryWithRisk))
        item.reason = "not_received"; item.phase = .some(.none); item.note = "입력 전에 5회 거절되어 보류했습니다."
        XCTAssertEqual(DeliveryInfo(item).explanation, item.note)
    }

    func testFutureAndDuplicateDraftCannotAuthorizePhysicalInput() {
        var item = DeliveryNoticeItem(id: "d", deliveryId: "d", phase: .needsOwner, reason: "retry_exhausted",
                                      version: 2, allowedActions: [.recheck, .retryWithRisk, .stopRetry, .unknown, .recheck])
        XCTAssertEqual(deliveryPanelActions(item), [.recheck, .retryWithRisk, .stopRetry])
        item.reason = "future"
        XCTAssertEqual(deliveryPanelActions(item), [.recheck, .stopRetry])
        item.reason = "duplicate_draft"
        XCTAssertEqual(deliveryPanelActions(item), [.recheck])
        item.reason = "session_lost"
        XCTAssertFalse(deliveryPanelActions(item).contains(.retryWithRisk))
        item.phase = .resolved
        XCTAssertTrue(deliveryPanelActions(item).isEmpty)
        item.reason = "retry_exhausted"; item.phase = .checking
        XCTAssertEqual(deliveryPanelActions(item), [.recheck])
        item.phase = .unknown
        XCTAssertEqual(deliveryPanelActions(item), [.recheck])
        item.version = 0
        XCTAssertTrue(deliveryPanelActions(item).isEmpty)
        item.version = 2; item.deliveryId = nil
        XCTAssertTrue(deliveryPanelActions(item).isEmpty)
    }
    /// Real rehearsal screen (2026-11-07): the runner-down banner showed the raw socket error and CLI hint.
    func testRunnerDownDetailHidesTransportError() {
        var c = ProjectConnection(ok: false, reason: "backend_down", detail: "herdr-core에 연결할 수 없습니다. 연결되면 쓸 수 있습니다 (hello: connect ENOENT /tmp/no-core.sock. Start herdr-core with /usr/bin/false server start)")
        XCTAssertEqual(c.ownerDetail, "herdr-core에 연결할 수 없습니다. 연결되면 쓸 수 있습니다 · 원인은 실행 환경 보기에서 확인할 수 있습니다")
        c.detail = "herdr-core에 연결할 수 없습니다. 연결되면 쓸 수 있습니다"
        XCTAssertEqual(c.ownerDetail, "herdr-core에 연결할 수 없습니다. 연결되면 쓸 수 있습니다")
        c.reason = "archived"; c.detail = "보관된 프로젝트입니다 (보관함)"
        XCTAssertEqual(c.ownerDetail, "보관된 프로젝트입니다 (보관함)")
        c.detail = ""
        XCTAssertNil(c.ownerDetail)
    }

    /// n-models-4: 서버가 실제로 보내는 대기 이유는 모두 제 문구가 있다(shared/types.ts DeliveryWaitReason).
    func testEveryServerWaitReasonHasItsOwnLabelAndHeldDeliveriesSayWhy() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let reasons = ["next_turn", "run_limit", "member_busy", "waking", "receipt_check", "approval", "manual_control",
                       "runner_off", "archived", "api_outage", "usage_limit"]
        for reason in reasons {
            XCTAssertNotEqual(waitReasonLabel(reason, now: now), "전달을 기다리는 중", reason)
        }
        XCTAssertEqual(Set(reasons.compactMap { waitReasonLabel($0, now: now) }).count, reasons.count)
        XCTAssertEqual(waitReasonLabel("api_outage", now: now), "인터넷 연결이 돌아오면 전달")
        XCTAssertEqual(waitReasonLabel("usage_limit", now: now), "사용 한도가 풀리면 전달")
        XCTAssertEqual(waitReasonLabel("unknown", now: now), "전달을 기다리는 중")
        XCTAssertEqual(waitReasonTone("usage_limit"), .neutral)
    }

    /// n-models-4: 서버가 쓰는 사유(멈춘 전달 감시, 오래된 지시, 옛 전달)는 서버의 설명을 그대로 보인다.
    func testServerDeliveryReasonsKeepTheServersExplanation() {
        for reason in ["stalled", "stale_instruction", "legacy_unknown"] {
            let item = DeliveryNoticeItem(id: "d", deliveryId: "d", memberId: "m", projectId: "p", phase: .needsOwner, reason: reason,
                                          note: "서버가 적은 설명", version: 1, allowedActions: [.recheck, .retryWithRisk, .stopRetry])
            XCTAssertEqual(item.reasonDescription, "서버가 적은 설명", reason)
            // 재전송은 여전히 허용 사유가 따로 정한다. 이 사유들에는 열리지 않는다.
            XCTAssertEqual(deliveryPanelActions(item), [.recheck, .stopRetry], reason)
        }
        let future = DeliveryNoticeItem(id: "d", deliveryId: "d", memberId: "m", projectId: "p", phase: .needsOwner, reason: "future",
                                        note: "서버가 적은 설명", version: 1, allowedActions: [.recheck, .retryWithRisk])
        // 0.5.0: 앱이 모르는 사유여도 서버의 안내는 버리지 않는다. 다시 보내기만 열리지 않는다.
        XCTAssertEqual(future.reasonDescription, "서버가 적은 설명")
        XCTAssertEqual(future.safeAllowedActions, [.recheck])
    }

    /// n-models-4: 인터넷 끊김·사용 한도로 멈춘 직원은 '상태 확인 불가'가 아니라 그 이유로 센다.
    @MainActor func testNetworkAndUsagePausesAreCountedByTheirReasonNotAsUnknown() {
        var members: [Member] = []
        for (index, code) in MemberStatusInfo.networkPauseCodes.enumerated() {
            members.append(Member(id: "m\(index)", status: "working", statusObservation:
                StatusObservation(freshness: "fresh", ownership: "verified", error: ObservationError(code: code, note: code))))
        }
        members.append(Member(id: "limit2", status: "idle", statusObservation:
            StatusObservation(freshness: "stale", ownership: "verified", error: ObservationError(code: "usage_limit", note: "limit"))))
        members.append(Member(id: "timeout", status: "working", statusObservation:
            StatusObservation(freshness: "fresh", ownership: "verified", error: ObservationError(code: "timeout", note: "t"))))
        members.append(Member(id: "conflict", status: "working", statusObservation:
            StatusObservation(freshness: "fresh", ownership: "conflict", error: ObservationError(code: "usage_limit", note: "limit"))))
        let counts = MemberStatusInfo.summaryCounts(members)
        XCTAssertEqual(counts, ["network_outage": 1, "network_retry": 1, "usage_limit": 2, "unknown": 2])
        let office = OfficeView.counts(members)
        XCTAssertEqual(Dictionary(uniqueKeysWithValues: office.map { ($0.status, $0.count) }), counts)
        XCTAssertEqual(office.first { $0.status == "usage_limit" }?.label, "사용 한도 도달")
        XCTAssertEqual(office.first { $0.status == "network_outage" }?.label, MemberStatusInfo(members[0]).label)
        XCTAssertEqual(office.last?.status, "unknown")
    }
}


final class FriendlyErrorTests: XCTestCase {
    func testKnownProviderErrorsBecomePlainKorean() {
        XCTAssertTrue(friendlyError("Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew").contains("결제"))
        XCTAssertTrue(friendlyError("API Error: No response from API (waited 3m)").contains("응답하지 않습니다"))
        XCTAssertTrue(friendlyError("codex가 사용 한도 오류로 종료했습니다 (exit 1)").contains("사용 한도"))
        // 계정 수를 가정하지 않는다: 기다리면 저절로, 다른 모델로 바꾸면 바로 이어 간다(2026-11-13).
        XCTAssertEqual(friendlyError("사용 한도 해제를 기다립니다"), "사용 한도에 닿았습니다. 한도가 풀리면 자동으로 이어 갑니다. 다른 모델로 바꾸면 바로 이어 갑니다.")
        XCTAssertEqual(MemberStatusInfo("usage_limit").explanation, "한도가 풀리면 자동으로 이어 갑니다. 다른 모델로 바꾸면 바로 이어 갑니다.")
        XCTAssertEqual(friendlyError("글을 넣었지만 턴이 시작되지 않았습니다"), "글을 넣었지만 일을 시작하지 않았습니다")
        XCTAssertEqual(friendlyError("세션이 끝났습니다 (exit_code=2)"), "세션이 끝났습니다 (종료 코드 2)")
    }

    func testUnknownErrorsPassThrough() {
        XCTAssertEqual(friendlyError("  알 수 없는 문제  "), "알 수 없는 문제")
    }

    /// a176ecf review F6: every refusal of a usage card's model answer used to contain "사용 한도", so the card showed
    /// "…다른 모델로 바꾸면 바로 이어 갑니다" instead of the real reason (close the menu in the terminal) and the person pressed the same button again.
    /// The server's refusals now pass through unchanged (server/orchestrator.ts closeUsageMenu · answerDecision · switchUsageCard).
    func testUsageCardModelRefusalsKeepTheirReason() {
        for refusal in [
            "한도 창을 Esc로 닫지 못했습니다(창을 닫지 못했습니다). 터미널을 확인한 뒤 다시 해 주세요",
            "한도 창을 확인하지 못했습니다: terminal.read: no reply. 잠시 뒤 다시 해 주세요",
            "이 CLI의 모델 목록에 없는 모델입니다",
            "모델을 바꾸지 못했습니다. B2B 랜딩: 한도 창을 Esc로 닫지 못했습니다(창을 닫지 못했습니다). 터미널을 확인한 뒤 다시 해 주세요",
            "다른 선택을 처리하는 중입니다. 잠시 뒤 카드를 다시 확인해 주세요",
            "카드의 팀장이 바뀌었습니다. 카드를 다시 확인해 주세요",
            "카드의 팀장이 모두 이어가기 결과를 기다리는 중입니다. 잠시 뒤 카드를 다시 확인해 주세요",
            "한도에 걸린 모델이거나 선택지에 없는 모델입니다. 카드를 다시 확인해 주세요",
        ] {
            XCTAssertEqual(friendlyError(refusal), refusal)
        }
    }
}

final class FriendlyLoadErrorTests: XCTestCase {
    func testChatHistoryFailuresUseKoreanAndUnknownErrorsHideInternalNames() {
        XCTAssertEqual(friendlyLoadError(ChatHistoryFailure.invalidPage),
                       "대화 기록을 확인하지 못했습니다. 다시 불러오기를 눌러 주세요.")
        XCTAssertEqual(friendlyLoadError(ChatHistoryFailure.storeChanged), "서버의 대화 기록이 변경되었습니다")
        enum UnknownFailure: Error { case unexpected }
        let raw = "작업을 완료할 수 없습니다.(IAMCEO.UnknownFailure 오류 0.)"
        let failures: [Error] = [UnknownFailure.unexpected, NSError(domain: "IAMCEO.UnknownFailure", code: 0),
                                 NSError(domain: "IAMCEO.UnknownFailure", code: 0, userInfo: [NSLocalizedDescriptionKey: raw]),
                                 APIError(status: 400, message: raw)]
        for error in failures {
            XCTAssertEqual(friendlyLoadError(error, what: "대화", verb: "읽지"), "대화를 읽지 못했습니다.")
        }
    }

    func testStatusCodesAndNetworkErrorsBecomeActionableKorean() {
        XCTAssertEqual(friendlyLoadError(APIError(status: 502, message: "Request failed (502).")),
                       "서버 문제로 원본을 받지 못했습니다. 잠시 뒤 다시 시도해 주세요.")
        XCTAssertEqual(friendlyLoadError(APIError(status: 404, message: "Request failed (404)."), what: "페이지"),
                       "페이지가 서버에 없습니다. 지워졌거나 옮겨졌을 수 있습니다.")
        XCTAssertEqual(friendlyLoadError(URLError(.networkConnectionLost), what: "자료", verb: "올리지"),
                       "서버와 연결이 끊겨 자료를 올리지 못했습니다.")
        XCTAssertEqual(friendlyLoadError(URLError(.timedOut), what: "승인 창", verb: "읽지"),
                       "시간이 너무 오래 걸려 승인 창을 읽지 못했습니다. 다시 시도해 주세요.")
        // A Korean message from the server is already for the CEO.
        XCTAssertEqual(friendlyLoadError(APIError(status: 400, message: "보관한 프로젝트입니다")), "보관한 프로젝트입니다")
        XCTAssertFalse(friendlyLoadError(APIError(status: 418, message: "I'm a teapot")).contains("teapot"))
    }

    func testParticlesFollowTheLastSyllable() {
        XCTAssertEqual(objectParticle("원본"), "을"); XCTAssertEqual(objectParticle("페이지"), "를")
        XCTAssertEqual(subjectParticle("첨부"), "가"); XCTAssertEqual(subjectParticle("파일"), "이")
    }
}

final class WaitReasonLabelTests: XCTestCase {
    func testReasonsReadPlainlyWithElapsedTime() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let tenMinutesAgo = ISO8601DateFormatter().string(from: now.addingTimeInterval(-600))
        XCTAssertEqual(waitReasonLabel("run_limit", since: tenMinutesAgo, used: 4, limit: 4, now: now),
                       "동시에 일하는 팀원이 다 차서 차례를 기다리는 중(4/4) · 10분째")
        XCTAssertEqual(waitReasonLabel("waking", now: now), "깨우는 중")
        XCTAssertEqual(waitReasonLabel("member_busy", since: ISO8601DateFormatter().string(from: now.addingTimeInterval(-7300)), now: now),
                       "지금 하던 일이 끝나면 전달 · 2시간째")
        XCTAssertNil(waitReasonLabel(nil))
        XCTAssertEqual(waitReasonLabel("something_new", now: now), "전달을 기다리는 중")
        XCTAssertEqual(waitReasonTone("approval"), .attention)
        XCTAssertEqual(waitReasonTone("member_busy"), .neutral)
    }
}

/// 0.2.7 배포 전 재확인 검토: 팀장 상세 '문맥' 줄의 압축 상태 글(CompactionText). Claude 가 압축할 대화가 적다고 끝낸 압축
/// (서버 문맥 상태 failed + reason nothing_to_compact)은 줄을 보이지 않고(활동 줄이 알린다), 단계 글을 불러도 '터미널을 확인하세요'가 아니다.
/// 다른 실패·대표가 푼 압축·진행 중인 압축의 한국어 글은 예전 그대로다.
final class CompactionTextTests: XCTestCase {
    private static let nativeRoot = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    private func compaction(_ phase: ContextCompactionPhase, _ reason: String?) -> ContextCompaction {
        ContextCompaction(id: "c", trigger: "manual", phase: phase, reason: reason)
    }

    func testNothingToCompactShowsNoLineAndNeverAsksToCheckTheTerminal() throws {
        let nothing = compaction(.failed, "nothing_to_compact")
        XCTAssertNil(CompactionText.status(nothing))
        XCTAssertEqual(CompactionText.label(nothing), "압축할 대화가 아직 적어 압축하지 않았습니다.")
        XCTAssertFalse(CompactionText.label(nothing).contains("터미널"))
        // 영어 화면의 글(문구 표).
        let catalog = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: Self.nativeRoot.appendingPathComponent("Resources/Shared/Localizable.xcstrings"))) as? [String: Any])
        let entry = try XCTUnwrap((catalog["strings"] as? [String: Any])?["압축할 대화가 아직 적어 압축하지 않았습니다."] as? [String: Any])
        let english = ((entry["localizations"] as? [String: Any])?["en"] as? [String: Any])?["stringUnit"] as? [String: Any]
        XCTAssertEqual(english?["value"] as? String, "Not enough conversation to compact yet.")
    }

    func testOtherCompactionStatesKeepTheirKoreanText() {
        for reason in ["provider_error", "interrupted", "draft", nil, "future_reason"] as [String?] {
            XCTAssertEqual(CompactionText.status(compaction(.failed, reason)), "문맥 압축이 끝나지 않았습니다. 터미널을 확인하세요.", reason ?? "nil")
        }
        XCTAssertNil(CompactionText.status(compaction(.failed, "user_resolved")))
        XCTAssertEqual(CompactionText.label(compaction(.failed, "user_resolved")), "사용자 확인으로 압축 대기를 해제했습니다.")
        XCTAssertNil(CompactionText.status(compaction(.succeeded, nil)))
        XCTAssertEqual(CompactionText.label(compaction(.succeeded, nil)), "문맥 압축 완료 · 사용량 갱신 중")
        XCTAssertNil(CompactionText.status(nil))
        XCTAssertEqual(CompactionText.label(nil), "압축 결과 확인 중 · 다시 전송하지 않습니다.")
        XCTAssertEqual(CompactionText.status(compaction(.running, nil)), "문맥 압축 중")
        XCTAssertEqual(CompactionText.status(compaction(.sending, nil)), "문맥 압축 중")
        XCTAssertEqual(CompactionText.status(compaction(.queued, "working")), "압축 예약됨 · 지금 턴이 끝난 뒤 진행합니다.")
        XCTAssertEqual(CompactionText.status(compaction(.queued, "manual_control")), "직접 조작 중 · 압축 대기")
        XCTAssertEqual(CompactionText.status(compaction(.queued, "draft")), "작성 중인 입력이 있어 압축을 기다립니다.")
        XCTAssertEqual(CompactionText.status(compaction(.queued, "blocked")), "CLI 화면을 먼저 확인하세요 · 압축 대기")
        XCTAssertEqual(CompactionText.status(compaction(.queued, nil)), "압축 예약됨 · 안전한 실행 조건을 기다립니다.")
        XCTAssertEqual(CompactionText.status(compaction(.uncertain, "completion_timeout")), "압축 결과를 확인할 수 없습니다. 다시 보내지 말고 터미널을 확인하세요.")
        XCTAssertEqual(CompactionText.status(compaction(.unknown, nil)), "압축 결과를 확인할 수 없습니다. 다시 보내지 말고 터미널을 확인하세요.")
    }
}
