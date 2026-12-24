import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Recipients

/// Wide (Mac; iPad is not supported): recipients column in the web sidebar-row style. Selection is the shared
/// composer target.
struct ChatRecipientList: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        let problems = scope.deliveryProblems
        ScrollView {
            VStack(alignment: .leading, spacing: 2) {
                row(nil, scope: scope, problems: problems)
                // 0.3.0 비서 모드: 비서(기본 칸) 아래에 팀 소식(PM·팀장의 글) 한 줄.
                if let pm = scope.pm { teamRow(pm, scope: scope, problems: problems) }
                if !scope.workers.isEmpty {
                    // Web .pj-heading: padding 14 12 6, 12 / 600 in ink-3.
                    Text("팀장")
                        .font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.ink3)
                        .padding(.horizontal, 12).padding(.top, 14).padding(.bottom, 6)
                        .accessibilityAddTraits(.isHeader)
                    ForEach(scope.workers) { member in
                        row(member, scope: scope, problems: problems)
                    }
                } else if store.projectIsHq != true {
                    Text("팀장이 아직 없습니다")
                        .font(CEFont.meta).foregroundStyle(CE.ink3)
                        .padding(.horizontal, 12).padding(.top, 12)
                }
            }
            .padding(.horizontal, 8).padding(.vertical, 10)
        }
        .scrollIndicators(.never)
        .background(CE.isStandard ? CE.glassTint.opacity(0.22) : CE.palette.sidebar.opacity(0.6))
    }

    private func row(_ member: Member?, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isSelected(member)
        let problem = problems[member?.id ?? "chief"]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: member?.id)
        let detail = member ?? scope.front
        // Web .pj: min height 48, padding 7 12, radius 13, gap 10; name 14.5 / 600 at −.01em over a 12 sub-line, 1 apart.
        return Button { router.chatTarget = member?.id } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(member?.name ?? scope.threadTitle).font(CEFont.rowTitle).tracking(-0.15).foregroundStyle(CE.ink).lineLimit(1)
                        if draft { ChatDraftMark() }
                    }
                    subtitle(member, scope: scope)
                }
                Spacer(minLength: 4)
                if let problem { ChatProblemMark(kind: problem) }
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        }
        .buttonStyle(RowButtonStyle(selected: selected, radius: CERadius.r(13)))
        .contextMenu {
            if !store.isArchive, let detail {
                Button(detail.kind == "worker" ? "팀원 보기" : "\(store.rankTitle(detail)) 보기") { router.openMember(detail.id) }
                if detail.status == "blocked" { Button("터미널 열기") { router.openTerminal(detail.id) } }
            }
        }
        .accessibilityLabel(scope.accessibilityText(member, problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// 0.3.0 비서 모드: '팀 소식' 줄. 다른 줄과 같은 모양(48pt, 이름 + 'PM · 상태' 한 줄)이고, 고르면 받는 이는 PM 이다(입력칸은 접혀 있다).
    private func teamRow(_ pm: Member, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isTeamThread
        let problem = problems[pm.id]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: pm.id)
        let info = MemberStatusInfo(pm)
        return Button { router.chatTarget = pm.id } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 1) {
                    HStack(spacing: 5) {
                        Text(SecretaryText.teamNews).font(CEFont.rowTitle).tracking(-0.15).foregroundStyle(CE.ink).lineLimit(1)
                        if draft { ChatDraftMark() }
                    }
                    HStack(spacing: 5) {
                        StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                        Text("\(store.rankTitle(pm)) · \(info.label)")
                            .font(CEFont.caption).foregroundStyle(CE.ink2).lineLimit(1)
                    }
                }
                Spacer(minLength: 4)
                if let problem { ChatProblemMark(kind: problem) }
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        }
        .buttonStyle(RowButtonStyle(selected: selected, radius: CERadius.r(13)))
        .contextMenu {
            if !store.isArchive {
                Button("\(store.rankTitle(pm)) 보기") { router.openMember(pm.id) }
                if pm.status == "blocked" { Button("터미널 열기") { router.openTerminal(pm.id) } }
            }
        }
        .help("PM과 팀장이 남긴 소식")
        .accessibilityLabel(scope.teamAccessibilityText(problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// One quiet line, like the web project rows: status (dot carries the colour) or "총괄 · status".
    /// 0.3.0 비서 모드: the row is already named "비서", so the line is the status alone.
    @ViewBuilder private func subtitle(_ member: Member?, scope: ChatScope) -> some View {
        if let shown = member ?? scope.front {
            let info = MemberStatusInfo(shown)
            HStack(spacing: 5) {
                StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                Text(member == nil && scope.mode == nil ? "\(scope.leadTitle) · \(info.label)" : info.label)
                    .font(CEFont.caption).foregroundStyle(CE.ink2).lineLimit(1)
            }
        } else if scope.mode != nil {
            Text("비서를 띄우는 중입니다").font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
        } else {
            Text("총괄이 아직 없습니다").font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
        }
    }
}

#if os(iOS)
extension AppStore {
    /// 0.3.4: 비서 대화 밖(팀 소식·팀장 칸)에 대표가 볼 것이 있는가: 전달하지 못한 글이나 쓰던 글. 왼쪽 위 메뉴에 점을 단다.
    func teamThreadsNeedLook(router: Router, drafts: DraftStore) -> Bool {
        let scope = ChatScope(store: self, router: router)
        let others = scope.workers.map(\.id) + [scope.pm?.id].compactMap { $0 }
        return !Set(scope.deliveryProblems.keys).isDisjoint(with: others)
            || others.contains { chatHasDraft(drafts, project: selectedProjectID, target: $0) }
    }
}
#endif

/// iPhone: horizontal recipient chips under the navigation bar (selected = violet drop, like the web sidebar row).
struct ChatRecipientChips: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    private static let projectChipID = "chat-recipient-project"
    private static let teamChipID = "chat-recipient-team"

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        let problems = scope.deliveryProblems
        let selectedID = scope.isProjectThread ? Self.projectChipID : scope.isTeamThread ? Self.teamChipID : (router.chatTarget ?? Self.projectChipID)
        ScrollViewReader { proxy in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    chip(nil, scope: scope, problems: problems)
                    // 0.3.0 비서 모드: 비서 칩 다음에 팀 소식 칩.
                    if let pm = scope.pm { teamChip(pm, scope: scope, problems: problems) }
                    ForEach(scope.workers) { member in
                        chip(member, scope: scope, problems: problems)
                    }
                }
                .padding(.horizontal, CESpace.l)
            }
            .onAppear { proxy.scrollTo(selectedID, anchor: .center) }
            .onChange(of: selectedID) { _, id in
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(id, anchor: .center) }
            }
        }
        .overlay(alignment: .bottom) { if !CE.borderless { Rectangle().fill(CE.line).frame(height: 1) } }
        .sensoryFeedback(.selection, trigger: selectedID)
    }

    private func chip(_ member: Member?, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isSelected(member)
        let problem = problems[member?.id ?? "chief"]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: member?.id)
        return Button { router.chatTarget = member?.id } label: {
            HStack(spacing: 6) {
                if let member = member ?? scope.front {
                    let info = MemberStatusInfo(member)
                    StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                }
                Text(member?.name ?? scope.threadTitle).font(CEFont.meta.weight(.semibold)).lineLimit(1)
                if draft { ChatDraftMark() }
                if let problem { ChatProblemMark(kind: problem) }
            }
            .foregroundStyle(selected ? CE.ink : CE.ink2)
            .padding(.horizontal, 13)
            .frame(height: 34)
            .background { ChatSelectionFill(shape: CECapsule(), selected: selected, rest: 0.06) }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(member?.id ?? Self.projectChipID)
        .accessibilityLabel(scope.accessibilityText(member, problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /// 0.3.0 비서 모드: '팀 소식' 칩. 다른 칩과 같은 모양(34pt 캡슐, PM 의 상태 점)이다.
    private func teamChip(_ pm: Member, scope: ChatScope, problems: [String: String]) -> some View {
        let selected = scope.isTeamThread
        let problem = problems[pm.id]
        let draft = chatHasDraft(drafts, project: store.selectedProjectID, target: pm.id)
        let info = MemberStatusInfo(pm)
        return Button { router.chatTarget = pm.id } label: {
            HStack(spacing: 6) {
                StatusDot(tone: info.tone, pulsing: info.live, size: 6)
                Text(SecretaryText.teamNews).font(CEFont.meta.weight(.semibold)).lineLimit(1)
                if draft { ChatDraftMark() }
                if let problem { ChatProblemMark(kind: problem) }
            }
            .foregroundStyle(selected ? CE.ink : CE.ink2)
            .padding(.horizontal, 13)
            .frame(height: 34)
            .background { ChatSelectionFill(shape: CECapsule(), selected: selected, rest: 0.06) }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(Self.teamChipID)
        .accessibilityLabel(scope.teamAccessibilityText(problem: problem, draft: draft))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

// MARK: - Headers

/// Wide: one row. Who the thread is with and their CLI state, the one note that changes what sending does (with the
/// action that clears it), and the detail link. Everything is single-line: this sits outside the scroll view.
struct ChatThreadHeader: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(Router.self) private var router

    var body: some View {
        // 상태 배지의 도움말('n분째').
        let _ = followRelativeTimes(store, visible: tabVisible)
        let scope = ChatScope(store: store, router: router)
        let note = store.isArchive ? nil : scope.runnerOffNote ?? scope.currentMember.flatMap { scope.note(for: $0, wide: true) }
        HStack(spacing: 10) {
            identity(scope)
            if let note { ChatNoteCapsule(note: note).layoutPriority(-1) }
            Spacer(minLength: CESpace.s)
            action(scope)
        }
        // 24 on Mac, the thread column's gutter, so the title lines up with the cards under it.
        .padding(.horizontal, isMac ? 24 : CESpace.l)
        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
        .overlay(alignment: .bottom) { Rectangle().fill(CE.line).frame(height: 1) }
    }

    /// Web .shell__title: 17 / 650 at −.015em.
    private func title(_ text: String) -> some View {
        Text(text).font(CEFont.pageTitle).tracking(-0.25).foregroundStyle(CE.ink).lineLimit(1)
    }

    @ViewBuilder private func identity(_ scope: ChatScope) -> some View {
        if let member = scope.recipient {
            title(member.name)
                .help(member.role.isEmpty ? rankName(member.kind) : member.role)
            statusBadge(member)
            if member.queuedCount > 0 {
                Text("대기열 \(member.queuedCount)").font(CEFont.meta).foregroundStyle(CE.ink3).monospacedDigit().fixedSize()
                    .help("먼저 보낸 글 \(member.queuedCount)건이 차례를 기다립니다")
            }
        } else if scope.missingTarget {
            title(String(localized: "명부에 없는 대화 상대"))
                .help("이 대상에게는 보낼 수 없습니다")
        } else if scope.isTeamThread {
            // 0.3.0 비서 모드: 팀 소식(PM·팀장의 글). PM 의 상태를 곁에 둔다.
            title(SecretaryText.teamNews)
                .help("PM과 팀장이 남긴 소식")
            if let pm = scope.pm {
                Text(store.rankTitle(pm)).font(CEFont.meta).foregroundStyle(CE.ink3).fixedSize()
                statusBadge(pm)
            }
        } else if scope.mode != nil {
            // 0.3.0 비서 모드: 비서와의 대화(대표 대화). 제목이 이미 '비서'다.
            // 0.3.1(A6): 이름 아래 상태 줄(12.5 ink2 한 줄, '요청 2건 진행 중 · 막힘 1 · 결재 1'). 누르면 요청판. 옛 서버면 없다.
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 10) {
                    if let character = store.secretaryCharacter {
                        let look = store.secretaryLook
                        SecretaryAvatar(character: character, mood: look.mood, size: 30, lively: look.lively)
                    }
                    title(scope.threadTitle)
                        .help("비서와 나누는 대화")
                    if let front = scope.front { statusBadge(front) }
                }
                if let headline = store.secretaryHeadline { ChatSecretaryHeadline(text: headline) }
            }
        } else {
            title(scope.threadTitle)
                .help("모든 보고와 지시")
            if let lead = scope.lead {
                Text(scope.leadTitle).font(CEFont.meta).foregroundStyle(CE.ink3).fixedSize()
                statusBadge(lead)
            }
        }
    }

    private func statusBadge(_ member: Member) -> some View {
        StatusBadge(member: member).help(MemberStatusInfo(member).explanation)
    }

    @ViewBuilder private func action(_ scope: ChatScope) -> some View {
        if store.isArchive {
            Tag(String(localized: "읽기 전용"), tone: .dim)
        } else if scope.missingTarget {
            Button("프로젝트 대화로") { router.chatTarget = nil }.ceSecondaryButton().controlSize(.small)
        } else {
            // 0.3.1(A8): 비서 모드면 '요청판 n'(칸 여닫기, 좁으면 시트). 요청은 프로젝트 단위라 비서·팀 소식·팀장 칸 모두에 둔다.
            if scope.mode != nil { RequestBoardHeaderButton() }
            if let member = scope.currentMember {
                Button(member.kind == "worker" ? "팀원 보기" : "\(store.rankTitle(member)) 보기") { router.openMember(member.id) }
                    .ceSecondaryButton().controlSize(.small)
            }
        }
    }
}

/// iPhone: only the notes that change what sending does. The detail link is in the nav bar, so a healthy thread
/// spends no height here.
struct ChatCompactNotes: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        let note = scope.currentMember.flatMap { scope.note(for: $0, wide: false) }
        let runner = scope.runnerOffNote
        if !store.isArchive && (note != nil || scope.missingTarget || runner != nil) {
            VStack(alignment: .leading, spacing: 6) {
                if scope.missingTarget {
                    ChatNoteStrip(note: ChatNote(tone: .attention, icon: "person.crop.circle.badge.questionmark",
                                                 text: String(localized: "명부에 없는 대화 상대 · 보낼 수 없습니다"),
                                                 actionTitle: String(localized: "프로젝트 대화로"), action: { router.chatTarget = nil }))
                }
                if let runner { ChatNoteStrip(note: runner) }
                if let note { ChatNoteStrip(note: note) }
            }
            .padding(.horizontal, CESpace.l).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

/// Recipient facts derived from the store and the shared composer target.
@MainActor struct ChatScope {
    let store: AppStore
    let router: Router

    var lead: Member? { store.members.first { $0.kind == "conductor" || $0.kind == "root" } }
    var workers: [Member] { store.members.filter { $0.kind == "worker" } }
    /// 0.3.0: 켜진 비서 모드. nil 이면 이 화면은 지금 그대로다.
    var mode: ProjectSecretary? { store.projectSecretary }
    /// 0.4.0: 비서와 나누는 칸인가(비서 모드의 비서 칸, iPhone 의 본사). 메신저 모양은 이것으로 가른다.
    var isSecretaryThread: Bool { store.isSecretaryThread(router.chatTarget) }
    /// 0.3.0: 팀 소식 칸의 PM. 모드가 꺼졌으면 nil.
    var pm: Member? { store.secretaryPMID.flatMap { id in store.members.first { $0.id == id } } }
    /// The member a message with no target goes to: the lead, or (0.3.0 비서 모드) the 비서.
    var front: Member? { store.frontMember }
    /// nil (or the lead's own id) = the project conversation with the lead.
    /// 0.3.0 비서 모드: nil (or the 비서's id) = the 비서 conversation (대표 대화). The PM's id is the 팀 소식 thread.
    var isProjectThread: Bool {
        // 쪽 기록 범위와 같은 규칙(ChatHistoryKey.normalizedScope)이라 칸과 기록이 어긋나지 않는다.
        if mode != nil { return historyScope == .owner }
        return router.chatTarget == nil || router.chatTarget == lead?.id
    }
    /// 0.3.0: 팀 소식 칸(PM·팀장의 글). 입력칸은 접혀 있고 'PM에게 직접 말하기'로 편다.
    var isTeamThread: Bool { store.isTeamTarget(router.chatTarget) }
    var recipient: Member? {
        guard !isProjectThread, !isTeamThread, let id = router.chatTarget else { return nil }
        return store.members.first { $0.id == id }
    }
    var currentMember: Member? { isProjectThread ? front : isTeamThread ? pm : recipient }
    var missingTarget: Bool { !isProjectThread && !isTeamThread && recipient == nil }
    var leadTitle: String { lead.map { rankName($0.kind) } ?? String(localized: "총괄") }
    /// The all-messages thread: "본사 대화" on HQ, "프로젝트 대화" elsewhere. 0.3.0 비서 모드: the 비서's thread, "비서".
    var threadTitle: String {
        if store.secretaryFront != nil { return SecretaryCharacter.name }
        return store.projectIsHq == true ? String(localized: "본사 대화") : String(localized: "프로젝트 대화")
    }
    var threadKey: String { DraftStore.key(project: store.selectedProjectID, target: isProjectThread ? nil : router.chatTarget) }
    /// 0.3.0: 이 칸의 쪽 기록 범위(모드가 꺼졌으면 지금 그대로 project·member).
    var historyScope: MessageScope {
        ChatHistoryKey.normalizedScope(targetMemberID: router.chatTarget, members: store.members, secretary: mode)
    }

    /// Project thread = everything; a member thread = their reports and what I sent them.
    /// 0.3.0 비서 모드: the 비서 thread = 대표 대화 (no channel), 팀 소식 = channel 'team'.
    var messages: [Message] {
        if mode != nil {
            let scope = historyScope
            return store.messages.filter { scope.includes($0) }
        }
        guard !isProjectThread, let id = router.chatTarget else { return store.messages }
        return store.messages.filter { $0.memberId == id || $0.targetMemberId == id }
    }

    func isSelected(_ member: Member?) -> Bool {
        guard let member else { return isProjectThread }
        return router.chatTarget == member.id
    }
    /// 방금 받은(서버가 접수한) 내 글이 이 칸에 놓이는가: 그 글을 따라 맨 아래로 간다. 모드가 꺼졌으면 지금 그대로
    /// (프로젝트 대화는 모든 글, 그 밖은 같은 받는 이). 0.3.0 비서 모드에서는 서버의 채널과 같은 규칙이다: 받는 이 없음·비서는 대표 대화,
    /// PM·팀장을 고른 비상구 글은 channel 'team' 이라 팀 소식이고, 팀장에게 보낸 것은 그 팀장 칸에도 놓인다.
    func showsSent(to target: String?) -> Bool {
        guard let mode else { return isProjectThread || target == router.chatTarget }
        return ChatHistoryKey.sent(to: target, shows: historyScope, members: store.members, secretary: mode)
    }
    /// 0.3.0: 팀 소식 줄의 읽어 주기: '팀 소식, PM 대기, …'.
    func teamAccessibilityText(problem: String?, draft: Bool) -> String {
        var parts = [SecretaryText.teamNews]
        if let pm { parts.append("\(store.rankTitle(pm)) \(MemberStatusInfo(pm).label)") }
        if problem == "failed" { parts.append(String(localized: "전달 실패한 글 있음")) } else if problem == "held" { parts.append(String(localized: "보류된 전달 있음")) }
        if draft { parts.append(String(localized: "쓰던 글 있음")) }
        return parts.joined(separator: ", ")
    }

    /// Target key ("chief" for the project conversation) → "failed" / "held", only while that is my latest message there.
    var deliveryProblems: [String: String] {
        var map: [String: String] = [:]
        for message in unresolvedDeliveries(store.messages, status: "held") { map[message.targetMemberId ?? "chief"] = "held" }
        for message in unresolvedDeliveries(store.messages, status: "failed") { map[message.targetMemberId ?? "chief"] = "failed" }
        return map
    }
    var unresolvedIDs: Set<String> {
        Set((unresolvedDeliveries(store.messages, status: "failed") + unresolvedDeliveries(store.messages, status: "held")).map(\.id))
    }

    /// What sending to this member will do right now, with the one action that unblocks it. Short on purpose: the
    /// full reason is the tooltip, the member detail and the status explanation. 잠듦 / 안 보임 need no note (sending
    /// wakes or reopens the session; the status badge's tooltip says so).
    func note(for member: Member, wide: Bool) -> ChatNote? {
        let router = router
        let id = member.id
        let detailTitle = member.kind == "worker" ? String(localized: "팀원 보기") : String(localized: "\(store.rankTitle(member)) 보기")
        if MemberStatusInfo.isUncertain(member) {
            let info = MemberStatusInfo(member)
            return ChatNote(tone: info.tone, icon: info.icon, text: info.label,
                            actionTitle: wide ? nil : detailTitle, action: wide ? nil : { router.openMember(id) })
        }
        if MemberStatusInfo(member).tone == .approval {
            return ChatNote(tone: .approval, icon: "hand.raised.fill",
                            text: String(localized: "승인 창 앞 · 처리할 때까지 보낸 글은 보류됩니다"),
                            actionTitle: String(localized: "터미널 열기"), action: { router.openTerminal(id) })
        }
        if member.status == "error" {
            let error = member.lastError?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return ChatNote(tone: .danger, icon: "exclamationmark.triangle.fill",
                            text: error.isEmpty ? String(localized: "오류 · 일을 시작하거나 이어 가다 실패했습니다") : String(localized: "오류: \(friendlyError(error, code: member.errorTextCode))"),
                            actionTitle: wide ? nil : detailTitle, action: wide ? nil : { router.openMember(id) })
        }
        if let backend = member.backend, backend != "core" {
            return ChatNote(tone: .attention, icon: "arrow.triangle.2.circlepath",
                            text: String(localized: "이전 실행기 세션 · 새 세션으로 이어가야 합니다"),
                            actionTitle: wide ? nil : detailTitle, action: wide ? nil : { router.openMember(id) })
        }
        if member.origin == "manual" {
            return ChatNote(tone: .neutral, icon: "terminal",
                            text: String(localized: "직접 띄운 세션 · 그 세션이 wait를 부를 때 전달됩니다"))
        }
        if member.status == "waiting" {
            let open = newestFirst(store.decisions.filter { $0.status == "open" && $0.memberId == id })
            let decisionID = open.first?.id
            return ChatNote(tone: .attention, icon: "hourglass",
                            text: open.isEmpty ? String(localized: "답을 기다리는 결재가 있습니다") : String(localized: "답하지 않은 결재 \(open.count)건"),
                            actionTitle: String(localized: "결재함으로"), action: { if let decisionID { router.openDecision(decisionID) } else { router.go(.inbox) } })
        }
        return nil
    }

    /// The composer footer already shows the connection detail; this adds the way out for a stopped runner.
    var runnerOffNote: ChatNote? {
        guard let connection = store.projectConnection, !connection.ok, connection.reason == "runner_off" else { return nil }
        let router = router, link = store.teamLink
        return ChatNote(tone: .attention, icon: "power",
                        text: store.secretaryFront != nil ? String(localized: "비서가 꺼져 있어 지금은 보낼 수 없습니다 · 쓰던 글은 남아 있습니다")
                            : String(localized: "총괄이 꺼져 있어 지금은 보낼 수 없습니다 · 쓰던 글은 남아 있습니다"),
                        actionTitle: link.title, action: { router.go(link.destination) })
    }

    func accessibilityText(_ member: Member?, problem: String?, draft: Bool) -> String {
        var parts = [member?.name ?? threadTitle]
        if let member {
            parts.append(MemberStatusInfo(member).label)
        } else if mode != nil {
            // 0.3.0: 줄 이름이 이미 '비서'다.
            if let front { parts.append(MemberStatusInfo(front).label) }
        } else if let lead {
            parts.append("\(rankName(lead.kind)) \(MemberStatusInfo(lead).label)")
        }
        if problem == "failed" { parts.append(String(localized: "전달 실패한 글 있음")) } else if problem == "held" { parts.append(String(localized: "보류된 전달 있음")) }
        if draft { parts.append(String(localized: "쓰던 글 있음")) }
        return parts.joined(separator: ", ")
    }
}

struct ChatNote {
    let tone: Tone
    let icon: String
    let text: String
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil

    var actionColor: Color { tone == .neutral || tone == .dim ? CE.accent : tone.color }
}

/// Wide header: the note inline as a tinted capsule. Single line (truncates; full text on hover and to VoiceOver),
/// so the header's height never depends on its width.
private struct ChatNoteCapsule: View {
    let note: ChatNote
    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: note.icon).foregroundStyle(note.tone.color)
            Text(note.text).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.tail)
            if let title = note.actionTitle, let action = note.action {
                Button(title, action: action)
                    .buttonStyle(.plain)
                    .font(CEFont.meta.weight(.semibold))
                    .foregroundStyle(note.actionColor)
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .font(CEFont.meta)
        .padding(.horizontal, 10)
        .frame(height: 26)
        .background(note.tone.color.opacity(0.1), in: CECapsule())
        .overlay { if !CE.borderless { CECapsule().strokeBorder(note.tone.color.opacity(0.22)) } }
        .help(note.text)
    }
}

/// iPhone: the note as a tinted strip under the chips. At most two lines (it sits outside the scroll view).
private struct ChatNoteStrip: View {
    let note: ChatNote
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: CESpace.s) {
            Image(systemName: note.icon).foregroundStyle(note.tone.color)
            Text(note.text).foregroundStyle(CE.ink2)
                .lineLimit(2)
                .lineSpacing(CELeading.meta)
                .help(note.text)
            Spacer(minLength: 6)
            if let title = note.actionTitle, let action = note.action {
                Button(title, action: action)
                    .buttonStyle(.plain)
                    .font(CEFont.meta.weight(.semibold))
                    .foregroundStyle(note.actionColor)
                    .padding(.vertical, isMac ? 0 : 6)
                    .contentShape(Rectangle())
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
            }
        }
        .font(CEFont.meta)
        .padding(.horizontal, 12).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(note.tone.color.opacity(0.1), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
        .overlay { if !CE.borderless { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).strokeBorder(note.tone.color.opacity(0.22)) } }
    }
}

/// Web `.pj[aria-current]`: violet gradient (.32 → .2) with a bright top edge; otherwise a plain white fill.
private struct ChatSelectionFill<S: InsettableShape>: View {
    let shape: S
    let selected: Bool
    var rest: Double = 0
    var body: some View {
        if selected && !CE.isStandard {
            ThemedSelection(shape: shape)
        } else if selected {
            shape
                .fill(LinearGradient(colors: [CE.violet.opacity(0.34), CE.violet.opacity(0.2)], startPoint: .top, endPoint: .bottom))
                .overlay { shape.strokeBorder(ChatPalette.selectionRim, lineWidth: 1) }
        } else if rest > 0 {
            shape.fill(CE.wash.opacity(rest))
        } else {
            Color.clear
        }
    }
}

private struct ChatDraftMark: View {
    var body: some View {
        Image(systemName: "pencil")
            .font(.ceSystem(size: 9, weight: .bold))
            .foregroundStyle(CE.ink3)
            .help("쓰던 글이 있습니다")
            .accessibilityLabel("쓰던 글 있음")
    }
}

private struct ChatProblemMark: View {
    let kind: String
    var body: some View {
        let failed = kind == "failed"
        Image(systemName: failed ? "exclamationmark.circle.fill" : "pause.circle.fill")
            .font(.ceSystem(size: 12))
            .foregroundStyle(failed ? CE.danger : CE.warn)
            .help(failed ? "전달 실패한 글이 있습니다" : "보류된 전달이 있습니다")
            .accessibilityLabel(failed ? "전달 실패한 글 있음" : "보류된 전달 있음")
    }
}

@MainActor private func chatHasDraft(_ drafts: DraftStore, project: String?, target: String?) -> Bool {
    drafts.hasContent(for: DraftStore.key(project: project, target: target))
}
