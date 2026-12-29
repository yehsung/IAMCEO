import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Member detail (Mac: glass drawer hosted by the shell · iPhone: pushed)
//
// Top to bottom: who (name, state, one quiet meta line), what needs me (delivery, approval window, last error), what it
// is doing now (last report, next, queue, decisions, context), what I can do (지시 first, the rest in "…"), the last few
// lines of the room, then folded settings and activity. Flat plates (no glass on glass), quiet ink3 labels.

struct MemberDetailView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.ceTabVisible) private var tabVisible
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #endif
    /// 0.4.0: 오른쪽 '현황' 칸 안의 한 겹. 닫기 대신 뒤로가 있고, 연결 줄은 대화 위에 이미 있다.
    @Environment(\.sidePanel) private var panel
    let memberID: String
    private let onClose: (() -> Void)?

    @State private var provider = "claude"
    @State private var model = ""
    @State private var effort = ""
    @State private var baseline = TeamConfigSnapshot()
    @State private var configRevision: Int?
    @State private var freshMember: Member?
    @State private var freshGeneration: Int?
    @State private var running: String?
    @State private var note: String?
    @State private var failure: String?
    @State private var sleepRefusal: String?
    @State private var configNote: String?
    @State private var configFailure: String?
    /// The last apply opened a session and left a handoff note in the queue (wake:false: it goes with the next instruction).
    @State private var configHandoff = false
    @State private var confirmConfig = false
    @State private var confirmFresh = false
    @State private var confirmForceSleep = false
    @State private var confirmClose = false
    @State private var configOpen = false
    @State private var activityOpen = false
    /// Shown after "터미널 명령 복사" (what the command does, and a warning for a running session).
    @State private var copyNote: String?
    /// 0.4.0: 이 팀원의 작업본(없으면 같이 쓰는 폴더)의 바뀐 파일. 능력이 없는 서버면 비어 있다.
    @State private var changes = ChangesSummary()

    /// 돌아갈 칸. 뒤로 나가는 0.2초 동안 막대의 글이 바뀌지 않게 붙들어 둔다.
    @State private var backTo: SidePanel?

    init(memberID: String, onClose: (() -> Void)? = nil) {
        self.memberID = memberID
        self.onClose = onClose
    }

    private var current: Member? { store.members.first { $0.id == memberID } }
    private var compactAt: Int { store.bootstrap?.settings.compactAtPct ?? 70 }

    var body: some View {
        let _ = followRelativeTimes(panel == nil ? store : nil, visible: tabVisible)
        let member = current
        Group {
            if let member { content(member) } else { missing }
        }
        // Pushed (iOS): the app background. In the Mac drawer the shell's glass is the surface.
        .background { if onClose == nil { AmbientBackground() } }
        .modifier(TeamPushTitle(title: member.map { store.displayName($0) } ?? String(localized: "팀원"), enabled: onClose == nil))
        .onAppear { if let member { loadConfig(member) } }
        .onChange(of: router.panelOrigins[.team], initial: true) { _, origin in
            if panel != nil, router.panel == .team { backTo = origin ?? .team }
        }
        .task(id: "\(store.writeNamespace)|\(memberID)") { await store.recoverWrites() }
        .onChange(of: store.writeNamespace) { _, _ in
            freshMember = nil; freshGeneration = nil; confirmFresh = false; confirmConfig = false
            if let latest = current { loadConfig(latest) }
        }
        .onChange(of: store.writeRevisions?.members?[memberID]?.configRevision) { _, _ in
            if running != "config", TeamConfigSnapshot(provider: provider, model: model, effort: effort) == baseline,
               let latest = current { loadConfig(latest) }
        }
        .onChange(of: memberID) { _, _ in
            freshMember = nil; freshGeneration = nil; confirmFresh = false; confirmConfig = false
            running = nil; note = nil; failure = nil; sleepRefusal = nil; configNote = nil; configFailure = nil; configHandoff = false
            copyNote = nil
            if let latest = current { loadConfig(latest) }
        }
        .onChange(of: member.map(TeamConfigSnapshot.init)) { old, new in
            // Follow server-side changes unless the user is in the middle of editing.
            guard new != nil else { return }
            if running != "config", old == nil || TeamConfigSnapshot(provider: provider, model: model, effort: effort) == baseline {
                if let latest = current { loadConfig(latest) }
            }
        }
    }

    // MARK: Layout

    @ViewBuilder private func deliveryPlate(_ m: Member) -> some View {
        if let summary = store.deliverySummary(memberID: m.id), !store.isArchive {
            let page = store.deliveryPages[m.id]
            // A-60: the full plate only when the CEO has to act (or the notices failed to load). Ordinary waiting —
            // the member is busy, waking, or a turn ahead is being confirmed — is one line in 대기열 below.
            if summary.needsOwnerCount > 0 || store.deliveryErrors[m.id] != nil {
                DeliveryNoticeView(summary: summary, items: page?.items ?? [], canWrite: store.canWrite,
                    pendingIDs: store.deliveryChecking, error: store.deliveryErrors[m.id],
                    hasOlder: page?.nextBefore != nil,
                    onLoadOlder: { Task { await store.loadDeliveryNotices(memberID: m.id, older: true) } },
                    onOpenMessage: { id in
                        openChat(m, messageID: id)
                    }, onOpenReference: { ref in
                        if ref.type == "message" { openChat(m, messageID: ref.id); return }
                        leaveDetail()
                        switch ref.type {
                        case "decision": router.openDecision(ref.id)
                        case "file", "attachment": router.openFile(ref.id, from: panel)
                        default: router.openTodos()
                        }
                    }, onAction: { item, action, risk in
                        Task { _ = await store.recoverDelivery(item, action: action, acceptDuplicateRisk: risk) }
                    })
                if store.deliveryErrors[m.id] != nil {
                    Button("전달 안내 다시 읽기") { Task { await store.loadDeliveryNotices(memberID: m.id) } }
                        .ceGhostButton().controlSize(.small).disabled(store.connectionStatus != .connected)
                }
            }
        }
    }

    /// 전달 안내를 따라 읽을 때의 열쇠. 읽을 것이 없으면 nil.
    private func deliveryWatchKey(_ m: Member) -> String? {
        store.deliverySummary(memberID: m.id) != nil && !store.isArchive ? "\(store.writeNamespace)|\(m.projectId)|\(m.id)" : nil
    }

    private func freshReceipts(_ m: Member) -> [OperationReceipt] {
        store.operationResults.values.filter { $0.memberId == m.id && $0.kind == .freshSession }
            .sorted { ($0.updatedAt ?? $0.createdAt ?? "", $0.operationId) > ($1.updatedAt ?? $1.createdAt ?? "", $1.operationId) }
    }

    private func freshUnresolved(_ m: Member) -> Bool {
        freshReceipts(m).contains { $0.status == .unknown || $0.status == .pending }
    }

    @ViewBuilder private func freshReceipt(_ m: Member) -> some View {
        if let receipt = freshReceipts(m).first(where: { $0.status == .unknown || $0.status == .pending }) ?? freshReceipts(m).first {
            VStack(alignment: .leading, spacing: 6) {
                switch receipt.status {
                case .pending, .unknown:
                    teamNote(String(localized: "새 세션 결과 확인 중 · 같은 작업을 다시 실행하지 않습니다."))
                    Button("결과 다시 확인") { Task { await store.recoverWrites() } }
                        .ceSecondaryButton().controlSize(.small).disabled(!store.canWrite || running != nil)
                case .refused:
                    teamNote(receipt.error ?? String(localized: "새 세션 요청이 거부됐습니다. 최신 상태를 검토하세요."))
                case .applied:
                    teamNote(String(localized: "새 세션 요청이 적용됐습니다. 업무 완료를 뜻하지 않습니다."))
                }
            }
        }
    }

    /// Last thing the session did: the manual tool activity, or the newest turn timestamp (input, start, progress, end).
    /// The observation clock is not activity (it ticks every poll), so it is not used here.
    private func lastActivity(_ m: Member) -> (at: String, date: Date, label: String)? {
        if m.origin == "manual" {
            guard let at = m.manualActivityAt, let date = parseISODate(at) else { return nil }
            return (at, date, String(localized: "도구 활동"))
        }
        guard let execution = m.executionState else { return nil }
        let stamps = [execution.endedAt, execution.lastProgressAt, execution.startedAt, execution.inputReceivedAt]
            .compactMap { at in at.flatMap { value in parseISODate(value).map { (value, $0) } } }
        guard let latest = stamps.max(by: { $0.1 < $1.1 }) else { return nil }
        var label = executionLabel(execution)
        if let code = execution.exitCode { label += String(localized: " · 종료 코드 \(code)") }
        if let reason = execution.reason, !reason.isEmpty { label += "\n\(reason)" }
        return (latest.0, latest.1, label)
    }

    private func executionLabel(_ execution: MemberExecutionState) -> String {
        switch execution.phase {
        case "received": String(localized: "입력 수신 · 턴 시작 확인 중")
        case "starting": String(localized: "입력 전달 중 · 턴 시작 확인 중")
        case "running", "working": String(localized: "턴 진행 중 · 업무 완료는 보고로 확인합니다")
        case "ended", "finished": execution.result == "error" ? String(localized: "턴 오류 · 입력 수신과 구분합니다") : String(localized: "턴 종료 · 업무 완료는 보고로 확인합니다")
        case "interrupted": String(localized: "턴 중단 · 자동으로 다시 입력하지 않습니다")
        default: String(localized: "실행 상태 확인 중 · 자동으로 다시 입력하지 않습니다")
        }
    }

    private func compactBlock(_ m: Member) -> String? {
        if let reason = readOnlyReason { return reason }
        if m.origin == "manual" { return String(localized: "직접 띄운 세션은 원래 터미널에서 압축하세요.") }
        if store.projectRunnerEnabled != true { return String(localized: "실행이 꺼져 있어 압축할 수 없습니다.") }
        if m.paneId == nil || ["asleep", "offline", "gone"].contains(m.status) { return String(localized: "열린 세션이 있어야 압축할 수 있습니다.") }
        if (m.backend ?? store.bootstrap?.settings.backend) == "core", m.contextState == nil || m.sessionId == nil {
            return String(localized: "세션 기록 확인 중 · 문맥 압축 대기")
        }
        if store.contextChecking.contains(m.id) { return String(localized: "압축 결과 확인 중 · 다시 전송하지 않습니다.") }
        if let phase = m.contextState?.compaction?.phase, [.queued, .sending, .running, .uncertain, .unknown].contains(phase) {
            return compactionLabel(m.contextState?.compaction)
        }
        return nil
    }

    private func compactionLabel(_ compact: ContextCompaction?) -> String { CompactionText.label(compact) }

    /// One compact row: "문맥" + bar + percentage (how it was measured in the tooltip), and only while a compaction is
    /// pending, running, unconfirmed or failed, its one-line status. Compacting itself lives in the "…" menu.
    private func contextRow(_ m: Member) -> some View {
        let pct = contextPercent(m)
        return VStack(alignment: .leading, spacing: 4) {
            TeamFactRow(label: String(localized: "문맥"), alignment: .center) {
                Group {
                    if let pct {
                        TeamContextBar(pct: pct, compactAt: compactAt)
                    } else {
                        Text("확인 중").foregroundStyle(CE.ink3)
                    }
                }
                .help(contextHelp(m))
            }
            if let status = compactionStatus(m) {
                TeamFactRow(label: "") {
                    Text(status).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    /// Compaction status worth a line: in flight, unconfirmed, or failed (not a finished one, not a user release).
    private func compactionStatus(_ m: Member) -> String? {
        if store.contextChecking.contains(m.id) { return String(localized: "압축 결과 확인 중 · 다시 전송하지 않습니다.") }
        return CompactionText.status(m.contextState?.compaction)
    }

    /// Tooltip of the context meter: how the number was measured, the window and when.
    private func contextHelp(_ m: Member) -> String {
        guard contextPercent(m) != nil else { return String(localized: "문맥 사용량을 아직 측정하지 못했습니다.") }
        let measurement = contextMeasurement(m)
        var lines = [contextSource(m)]
        if let window = measurement?.window ?? m.contextWindow, window > 0 { lines.append(String(localized: "문맥 창 \(window.formatted()) 토큰")) }
        if let date = parseISODate(measurement?.measuredAt) { lines.append(String(localized: "측정 \(koDateTime(date))")) }
        lines.append(String(localized: "압축 기준 \(compactAt)%"))
        return lines.joined(separator: "\n")
    }

    private func contextMeasurement(_ m: Member) -> ContextMeasurement? {
        guard let measurement = m.contextState?.measurement else { return nil }
        if let generation = measurement.sessionGeneration, let current = store.writeRevisions?.members?[m.id]?.sessionGeneration,
           generation != current { return nil }
        if let session = measurement.sessionId, let current = m.sessionId, session != current { return nil }
        return measurement
    }

    private func contextPercent(_ m: Member) -> Double? {
        if m.contextState?.measurement != nil, contextMeasurement(m) == nil { return nil }
        // The shared collector already prefers the CLI's official percentage over a token ratio.
        if let pct = m.contextPct, pct.isFinite { return min(max(pct, 0), 100) }
        if let measurement = contextMeasurement(m), let tokens = measurement.tokens, tokens >= 0,
           let window = measurement.window, window > 0 {
            return min(max(Double(tokens) / Double(window) * 100, 0), 100)
        }
        return nil
    }

    private func contextSource(_ m: Member) -> String {
        let measurement = contextMeasurement(m)
        guard measurement?.fresh == true else { return String(localized: "마지막 측정 · 갱신 대기") }
        if measurement?.quality == "estimated" {
            let source: String
            switch measurement?.source {
            case "screen": source = String(localized: "화면 기준")
            case "model": source = String(localized: "모델 기준")
            case "default": source = String(localized: "기본 창 기준")
            case "stored": source = String(localized: "이전 측정 기준")
            default: source = String(localized: "사용량 기준")
            }
            return String(localized: "약 \(Int((contextPercent(m) ?? 0).rounded()))% · \(source) 추정")
        }
        guard measurement?.quality == "exact" else { return String(localized: "측정 정확도 확인 중") }
        switch measurement?.source {
        case "statusline", "codex", "gemini": return String(localized: "CLI 측정")
        case "stored": return String(localized: "이전 CLI 측정")
        default: return String(localized: "측정 출처 확인 중")
        }
    }

    private func content(_ m: Member) -> some View {
        let drawer = onClose != nil
        return VStack(spacing: 0) {
            if let onClose {
                if panel != nil {
                    SidePanelBar(back: panelBack, title: store.displayName(m), onBack: onClose)
                    panelHeader(m)
                } else {
                drawerHeader(m, onClose: onClose)
                // Lost connection / failed write stay visible while the drawer covers the content column.
                StatusStrips().padding(.horizontal, -10)
                }
            }
            ScrollView {
                VStack(alignment: .leading, spacing: CESpace.m) {
                    // iPhone: the name is the navigation title; state, rank and the meta line open the page.
                    if !drawer { phoneHeader(m) }
                    // What needs the CEO first (an approval window, an error); a delivery plate only below them.
                    if m.status == "blocked" { approvalBox(m) }
                    errorBox(m)
                    deliveryPlate(m)
                    nowPlate(m)
                    actions(m).padding(.horizontal, 2)
                    if store.roomsHidden, store.takesDirectWords(m.id) {
                        MemberRecordPlates(member: m, notices: store.deliveryPages[m.id]?.items ?? []).id("\(store.writeNamespace)|\(m.id)")
                    } else { recentTalkPlate(m) }
                    // A manual session has no settings here: only its folder, so no empty fold without one.
                    if m.origin != "manual" || !m.cwd.isEmpty { configPlate(m) }
                    activityPlate(m)
                }
                // 전달 안내가 없어 판이 비어 있는 동안에도 돌게 늘 있는 칸에 단다.
                .task(id: deliveryWatchKey(m)) {
                    guard deliveryWatchKey(m) != nil else { return }
                    // 이 상세가 화면에 떠 있는 동안만 전달 안내를 자동으로 다시 읽게 한다. 닫으면 task가 취소되어 풀린다.
                    let owner = UUID(), memberID = m.id
                    store.watchDeliveryNotices(memberID: memberID, owner: owner)
                    defer { store.unwatchDeliveryNotices(owner: owner) }
                    await store.loadDeliveryNotices(memberID: memberID)
                    while !Task.isCancelled { do { try await Task.sleep(for: .seconds(3600)) } catch { break } }
                }
                .frame(maxWidth: 760, alignment: .leading)
                // The plates start where the name in the drawer header does (18), as the web dialog's body does.
                .padding(.horizontal, drawer ? edge : 16)
                .padding(.top, drawer ? 4 : 10)
                .padding(.bottom, drawer ? 14 : 24)
                .frame(maxWidth: .infinity)
            }
            .scrollIndicators(.automatic)
        }
        .confirmationDialog("새 세션으로 이어갈까요?", isPresented: $confirmFresh, titleVisibility: .visible) {
            Button("새 세션으로 이어가기") {
                // The server queues the handoff with wake:false; it reaches the CLI only with the next instruction.
                Task {
                    guard let reviewed = freshMember, let latest = current, latest.id == reviewed.id,
                          latest.projectId == reviewed.projectId, TeamConfigSnapshot(latest) == TeamConfigSnapshot(reviewed),
                          freshGeneration == store.writeRevisions?.members?[m.id]?.sessionGeneration else {
                        failure = String(localized: "세션이 바뀌었습니다. 최신 상태를 확인하고 다시 선택하세요."); return
                    }
                    await run("fresh", success: Self.handoffQueuedNote(String(localized: "새 세션을 열었습니다."))) { await store.freshSession(latest) }
                }
            }
            Button("취소", role: .cancel) {}
        } message: {
            Text("이전 세션의 기록을 보관하고 새 세션을 엽니다. CLI 내부 대화 기록이나 추론은 넘어가지 않고 역할·현재 일·다음만 인계 메모로 남깁니다. 인계 메모는 대기열에 들어가 다음 지시와 함께 전달됩니다. 이전 세션은 끝냅니다.")
        }
        .confirmationDialog("세션을 다시 열까요?", isPresented: $confirmConfig, titleVisibility: .visible) {
            Button("적용하고 다시 열기") {
                Task { await applyConfig(m) }
            }
            Button("취소", role: .cancel) {}
        } message: {
            Text(reopenDetail(m, target: configTarget(m)))
        }
        .confirmationDialog("그래도 재울까요?", isPresented: $confirmForceSleep, titleVisibility: .visible) {
            Button("그래도 재우기", role: .destructive) {
                Task { await run("sleep", success: String(localized: "잠재웠습니다. 대기열은 깨울 때까지 멈춥니다.")) { await store.sleepMember(m, force: true) } }
            }
            Button("취소", role: .cancel) {}
        } message: {
            Text(forceSleepMessage)
        }
        .confirmationDialog("명부에서 뺄까요?", isPresented: $confirmClose, titleVisibility: .visible) {
            Button("명부에서 빼기", role: .destructive) {
                Task {
                    running = "close"; failure = nil; note = nil
                    let ok = await store.closeMember(m)
                    running = nil
                    if ok {
                        router.closeMember(m.id)
                        if router.chatTarget == m.id { router.chatTarget = nil }
                        if router.directTarget == m.id { router.directTarget = nil }
                    } else { failure = store.errorMessage ?? String(localized: "명부에서 빼지 못했습니다.") }
                }
            }
            Button("취소", role: .cancel) {}
        } message: {
            Text("\(m.name) 세션을 IAMCEO 명부에서 뺍니다. 이 팀원에게 열린 결재는 함께 닫힙니다.")
        }
    }

    private var missing: some View {
        VStack(spacing: 0) {
            if panel != nil, let onClose { SidePanelBar(back: panelBack, title: String(localized: "팀원"), onBack: onClose) }
            missingBody
        }
    }

    /// 칸 안에서는 목록의 카드와 같은 자리에 카드를 놓는다(Mac 깔끔 12, 다른 테마 18).
    private var edge: CGFloat { panel != nil ? PanelCardMetrics.edge(panel) : 18 }

    /// 뒤로가 데려가는 칸의 이름.
    private var panelBack: String { (backTo ?? router.panelOrigins[.team] ?? .team).title }

    /// 이름은 위 막대에 있다. 여기는 상태와 직급, 맡은 일, 모델.
    private func panelHeader(_ m: Member) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                TeamMemberStatusBadge(member: m).fixedSize()
                if m.kind != "worker", store.displayName(m) != store.rankTitle(m) { Tag(store.rankTitle(m), tone: .accent) }
                if m.origin == "manual" { Tag(String(localized: "직접 띄움")) }
                metaLine(m)
            }
            headerDetails(m, meta: false)
        }
        // 글은 카드 속 글과 같은 자리에서 시작한다.
        .padding(.horizontal, CE.macClean ? edge + 16 : 18).padding(.vertical, 12)
    }

    private var missingBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            if panel == nil, let onClose {
                HStack { Spacer(); CECloseButton(escapeCloses: false, action: onClose) }
            }
            if !store.hasState && store.isLoading {
                HStack(spacing: 8) { ProgressView().controlSize(.small); Text("불러오는 중입니다").font(CEFont.note).foregroundStyle(CE.ink2) }
            } else {
                CompactEmpty(icon: "person.crop.circle.badge.questionmark", title: String(localized: "찾을 수 없는 팀원입니다"), detail: String(localized: "명부에서 빠졌거나 다른 프로젝트의 팀원입니다."))
            }
            Spacer(minLength: 0)
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// Drawer header, inline (no title bar, no hairline): name, state badge and rank on one line with the round close
    /// button, then the role, the provider/model line and, only for a state I have to understand, what it means.
    private func drawerHeader(_ m: Member, onClose: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 8) {
                // 0.3.1(A13): 비서 모드의 PM 은 'PM'. 이름이 직급과 같으면 직급 꼬리표를 겹쳐 달지 않는다.
                Text(store.displayName(m)).font(CEFont.title).foregroundStyle(CE.ink).lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                TeamMemberStatusBadge(member: m).fixedSize()
                if m.kind != "worker", store.displayName(m) != store.rankTitle(m) { Tag(store.rankTitle(m), tone: .accent) }
                if m.origin == "manual" { Tag(String(localized: "직접 띄움")) }
                Spacer(minLength: 8)
                CECloseButton(escapeCloses: false, action: onClose)
            }
            headerDetails(m)
                .padding(.trailing, 6)
        }
        .padding(.leading, 18).padding(.trailing, 12)
        .padding(.top, 13).padding(.bottom, 12)
    }

    /// iPhone page top (the name is the navigation title): state, rank, then the same meta lines.
    private func phoneHeader(_ m: Member) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                TeamMemberStatusBadge(member: m).fixedSize()
                if m.kind != "worker", store.displayName(m) != store.rankTitle(m) { Tag(store.rankTitle(m), tone: .accent) }
                if m.origin == "manual" { Tag(String(localized: "직접 띄움")) }
            }
            headerDetails(m)
        }
        .padding(.horizontal, 2)
    }

    /// Web .tm-detail__top under the name: the role (13.5 ink-2), then the provider badge · model, 서브에이전트 n개
    /// in the working colour and the time at the trailing edge; the state meaning only when it matters.
    @ViewBuilder private func headerDetails(_ m: Member, meta: Bool = true) -> some View {
        let info = MemberStatusInfo(m)
        VStack(alignment: .leading, spacing: 4) {
            if !m.role.isEmpty && m.role != m.name {
                Text(m.role).font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.spacing(13.5, 1.4)).lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if meta { metaLine(m) }
            if showsExplanation(m, info: info) {
                Text(info.explanation).font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
        }
    }

    private func metaLine(_ m: Member) -> some View {
        let config = store.bootstrap?.settings.memberConfig(m)
        let applied = m.appliedModel ?? config?.model
        let requested = config?.model.flatMap { $0.isEmpty ? nil : $0 }
        let pending = requested.flatMap { value in m.appliedModel.flatMap { $0 != value ? value : nil } }
        var model: Text?
        if let applied, !applied.isEmpty { model = Text(applied).foregroundStyle(CE.ink2) }
        if let pending {
            let arrow = Text((model == nil ? "→ " : " → ") + pending).foregroundStyle(CE.attention)
            model = model.map { $0 + arrow } ?? arrow
        }
        let subagents = SubagentInfo(m)
        let subagentText: String? = subagents.count.flatMap { count in
            count > 0 ? (m.subagentState?.quality == "estimated" ? String(localized: "서브에이전트 약 \(count)개") : String(localized: "서브에이전트 \(count)개")) : nil
        }
        let activity = lastActivity(m)
        var help: [String] = []
        if let pending { help.append(String(localized: "요청한 모델 \(pending) · 세션을 다시 열 때 적용")) }
        if let activity { help.append("\(activity.label)\n\(koDateTime(activity.date))") }
        return HStack(alignment: .center, spacing: 8) {
            Tag(providerName(m.cli))
            if let model {
                model.font(CEFont.meta).lineLimit(1).truncationMode(.middle)
            }
            if let subagentText {
                Text(subagentText).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.live).monospacedDigit()
                    .lineLimit(1).fixedSize()
            }
            Spacer(minLength: 8)
            if let activity {
                Text(relativeTime(activity.at)).font(CEFont.caption).foregroundStyle(CE.ink3).monospacedDigit()
                    .lineLimit(1).fixedSize()
            }
        }
        .help(help.joined(separator: "\n"))
        .accessibilityElement(children: .combine)
    }

    /// The state sentence only where the badge alone is not enough: down, failed, waiting on me, or not observed.
    /// blocked has its own box; a failed session with an error text says it in the error box.
    private func showsExplanation(_ m: Member, info: MemberStatusInfo) -> Bool {
        if MemberStatusInfo.progressNote(m) != nil { return true }
        if m.status == "blocked" { return false }
        if m.status == "error", !(m.lastError ?? "").isEmpty { return false }
        return info.tone == .attention || ["asleep", "offline", "gone", "error"].contains(m.status)
    }

    /// The approval window: a flat plate with a faint approval wash; colour stays in the mark, the text stays ink.
    /// The badge above already names the state, so the box says what to do. A prompt IAMCEO can read (core folder
    /// trust) is answered right here with Home's option card; 터미널 열기 stays as the way to look at the CLI itself
    /// and is the one main action when there is no card.
    private func approvalBox(_ m: Member) -> some View {
        let info = MemberStatusInfo(m)
        let readable = m.canReadCLIApproval
        // A stuck start the server named (an unread folder-trust window, a slow start): the terminal is the way through.
        let terminalTitle = readable ? BlockedGuide.openTerminal : (BlockedGuide(m)?.actionTitle ?? BlockedGuide.openTerminal)
        return stateBox(tone: info.tone, icon: info.icon, title: String(localized: "CLI 화면에서 처리가 필요합니다")) {
            if readable {
                CLIApprovalCard(member: m)
            } else {
                // On core, blocked also means the CLI state could not be read.
                Text(info.explanation)
                    .font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if m.origin != "manual" && !teamIsLegacy(m) {
                Group {
                    if readable {
                        Button { openTerminal(m) } label: { Label(terminalTitle, systemImage: "terminal") }.ceSecondaryButton()
                    } else {
                        Button { openTerminal(m) } label: { Label(terminalTitle, systemImage: "terminal") }.ceProminentButton()
                    }
                }
                .controlSize(.small)
                .help(terminalHelp(m))
                .padding(.top, 2)
            }
        }
    }

    /// The last error the session reported, in the same box as the approval window.
    @ViewBuilder private func errorBox(_ m: Member) -> some View {
        if let error = m.lastError?.trimmingCharacters(in: .whitespacesAndNewlines), !error.isEmpty {
            stateBox(tone: .danger, icon: "exclamationmark.triangle.fill", title: String(localized: "마지막 오류")) {
                // Web .tm-error: the error itself in the danger colour, 13.5 / 1.45.
                // 0.2.6 Y: 서버가 정한 문장(코드가 있는 것)만 영어 화면에서 영어로. 한국어 화면은 받은 그대로.
                Text(ServerErrorText.display(error, code: m.errorTextCode))
                    .font(CEFont.note).foregroundStyle(CE.danger.opacity(0.92)).lineSpacing(CELeading.note)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                // The way back that is actually in reach: 깨우기 in the row, or for an older runner's session the menu.
                if m.status == "error" && m.origin != "manual" {
                    Text(teamIsLegacy(m) ? "… 메뉴의 새 세션으로 이어가기로 복구하세요." : "깨우기로 다시 여세요.")
                        .font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func stateBox<Content: View>(tone: Tone, icon: String, title: String, @ViewBuilder content: () -> Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: icon).font(.ceSystem(size: isMac ? 13.5 : 15, weight: .semibold)).foregroundStyle(tone.color)
                Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                    .lineSpacing(CELeading.spacing(14.5, 1.35))
                    .fixedSize(horizontal: false, vertical: true)
            }
            content()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        // 깔끔: the same grey card as the rest; the mark alone carries the colour.
        .background(CE.borderless ? CE.palette.leadBubble : tone.color.opacity(0.07), in: shape)
        .overlay { if !CE.borderless { shape.strokeBorder(tone.color.opacity(0.2)) } }
    }

    /// The last few lines of this member's conversation room, oldest first like the chat. A worker's room is its
    /// reports and what I sent it; the lead's room is its reports and what I sent without a target.
    /// 0.3.0 비서 모드: the 비서 has the lead's room (what I sent without a target goes to it); the PM's room is its reports
    /// and what I sent it directly (its 팀 소식).
    private func recentTalk(_ m: Member) -> [Message] {
        let room = m.kind == "worker" || store.isTeamTarget(m.id)
            ? store.messages.filter { $0.memberId == m.id || $0.targetMemberId == m.id }
            : store.messages.filter { $0.memberId == m.id || ($0.mine && $0.targetMemberId == nil) }
        return Array(room.suffix(4))
    }

    /// The room's last lines. The way into the room is the 대화방 action; a line opens the room at that message.
    private func recentTalkPlate(_ m: Member) -> some View {
        let talk = recentTalk(m)
        return DetailPlate {
            VStack(alignment: .leading, spacing: 4) {
                DetailSectionTitle(String(localized: "최근 대화"))
                if talk.isEmpty {
                    Text("아직 주고받은 말이 없습니다").font(CEFont.note).foregroundStyle(CE.ink2)
                        .lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, 6)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(talk.enumerated()), id: \.element.id) { index, message in
                            if index > 0 { TeamDivider() }
                            Button {
                                openChat(m, messageID: message.id)
                            } label: {
                                TeamTalkRow(message: message, notice: store.deliveryPages[m.id]?.items.first { $0.messageId == message.id },
                                            hasDeliveryNotices: store.deliveryNotices != nil)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
                            .help(store.roomsHidden ? String(localized: "대화에서 이 말 보기") : String(localized: "대화방에서 이 말 보기"))
                        }
                    }
                    // The row text stays under the title; the hover fill reaches a little past it.
                    .padding(.horizontal, -4)
                }
            }
            .padding(.horizontal, 2)
        }
    }

    /// What it is doing now: the last report (with when), next, queue, open decisions, then one context row.
    private func nowPlate(_ m: Member) -> some View {
        let decisions = store.decisions.filter { $0.status == "open" && $0.memberId == m.id }.count
        let report = LastReportInfo(m)
        let reportedAt = parseISODate(m.nowAt)
        return DetailPlate {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        DetailSectionTitle(report.label)
                        Spacer(minLength: 8)
                        if let reportedAt {
                            Text(relativeTime(m.nowAt)).font(CEFont.caption).foregroundStyle(CE.ink3).monospacedDigit()
                                .help("보고 시각 \(koDateTime(reportedAt))")
                        }
                    }
                    // Web .tm-facts: 14 / 1.45.
                    if m.now.isEmpty {
                        Text(report.text).font(TeamFont.fact).foregroundStyle(CE.ink3)
                            .lineSpacing(CELeading.spacing(14, 1.45))
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        Text(teamInlineMarkdown(m.now)).font(TeamFont.fact).foregroundStyle(CE.ink)
                            .lineSpacing(CELeading.spacing(14, 1.45))
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                // Waiting deliveries the plate above no longer shows sit here (the larger of the two counts).
                let queued = max(m.queuedCount, store.deliverySummary(memberID: m.id)?.undeliveredCount ?? 0)
                let buildWait = store.serverFeatures.buildQueue ? m.buildWait : nil
                let changed = store.serverFeatures.changes && changes.memberID == m.id ? changes.text : nil
                let programs = store.usesPrograms ? store.programs.list(in: m.projectId, memberID: m.id) : []
                let uploads = store.gitHubTargets(memberID: m.id)
                let restores = store.usesCheckpoints && m.kind == "worker"
                if !m.next.isEmpty || queued > 0 || decisions > 0 || buildWait != nil || changed != nil || !programs.isEmpty || restores || !uploads.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        if !m.next.isEmpty {
                            TeamFactRow(label: String(localized: "다음")) {
                                Text(teamInlineMarkdown(m.next)).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        if let buildWait {
                            TeamFactRow(label: String(localized: "빌드")) { BuildWaitLine(memberID: m.id, wait: buildWait) }
                        }
                        if changed != nil || restores {
                            TeamFactRow(label: String(localized: "변경")) {
                                VStack(alignment: .leading, spacing: isMac ? 6 : 14) {
                                    if let changed { ChangesSummaryLink(text: changed, target: changesTarget(m), members: store.members) }
                                    if restores { RestoreLink(memberID: m.id, name: m.name) }
                                }
                            }
                        }
                        if !uploads.isEmpty { TeamFactRow(label: "GitHub") { GitHubMemberLinks(targets: uploads) } }
                        if !programs.isEmpty {
                            TeamFactRow(label: String(localized: "프로그램")) { MemberProgramLinks(runs: programs) }
                        }
                        if queued > 0 {
                            TeamFactRow(label: String(localized: "대기열")) {
                                let summary = store.deliverySummary(memberID: m.id)
                                let reason = waitReasonLabel(summary?.waitReason, since: summary?.waitingSince,
                                                             used: summary?.runLimit?.used, limit: summary?.runLimit?.limit,
                                                             scope: summary?.runLimit?.scope)
                                Text([String(localized: "\(queued)건"), reason].compactMap { $0 }.joined(separator: " · "))
                                    .foregroundStyle(summary?.waitReason.map { waitReasonTone($0) == .attention } == true ? CE.attention : CE.ink)
                                    .monospacedDigit()
                                    .fixedSize(horizontal: false, vertical: true)
                                    .help("아직 이 팀원에게 넣지 않은 지시입니다")
                            }
                        }
                        if decisions > 0 {
                            TeamFactRow(label: String(localized: "결재")) {
                                // Web .tm-inlink: decisions waiting for me pull the eye (wait colour, semibold, underlined).
                                Button { goInbox(m) } label: {
                                    HStack(spacing: 5) {
                                        Text("\(decisions)건 대기 · 결재함으로").fontWeight(.semibold).foregroundStyle(CE.attention)
                                            .underline(!CE.macClean, color: CE.attention.opacity(0.7))
                                        // Mac 깔끔: 밑줄 대신 다른 곳으로 가는 줄의 › 를 단다.
                                        if CE.macClean {
                                            Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(CE.attention).accessibilityHidden(true)
                                        }
                                    }
                                    .teamTallHitArea()
                                }
                                .buttonStyle(DetailPressStyle())
                                .help("결재함 열기")
                            }
                        }
                    }
                }
                if showsContextRow(m) {
                    TeamDivider()
                    contextRow(m)
                }
            }
            .padding(.horizontal, 2)
        }
        // 일이 시작되고 끝날 때만 다시 잰다(주기 확인 없음).
        .task(id: "\(store.writeNamespace)|\(m.id)|\(m.status)|\(store.serverFeatures.changes)") {
            guard m.kind == "worker" || m.kind == "conductor" else { return }
            await changes.load(store, target: changesTarget(m))
        }
        .task(id: "\(store.writeNamespace)|\(m.id)|\(m.status)|\(store.usesPrograms)|\(store.usesGitHub)") {
            await store.loadPrograms()
            await store.loadGitHub()
        }
        .modifier(ProgramsFollowing())
    }
    private func changesTarget(_ m: Member) -> ChangesTarget { ChangesTarget(projectID: m.projectId, memberID: m.id) }

    /// A session that is down is never measured: no "확인 중" that cannot resolve. A pending compaction still shows.
    private func showsContextRow(_ m: Member) -> Bool {
        contextPercent(m) != nil || compactionStatus(m) != nil || !["asleep", "offline", "gone", "error"].contains(m.status)
    }

    /// 지시 first (the one main action, unless the approval box above holds it), 대화방 and 터미널 beside it, the
    /// state's urgent action (중단 / 깨우기) visible, everything else in "…". Notes and results stay right below.
    @ViewBuilder private func actions(_ m: Member) -> some View {
        let canAct = store.canWrite && !store.pendingActions.contains("member:\(m.id)") && running == nil
        let manual = m.origin == "manual"
        let legacy = teamIsLegacy(m)
        let busyTurn = ["working", "blocked"].contains(m.status)
        let runnerOn = store.projectRunnerEnabled ?? false
        let wakeable = ["asleep", "offline", "error"].contains(m.status)
        let approvalHoldsMain = m.status == "blocked" && !manual && !legacy
        // Only when there is a CLI to look at: an open pane, or a state that has one.
        let hasPane = !(m.paneId ?? "").isEmpty && !["asleep", "offline", "gone"].contains(m.status)
        let showsTerminal = !manual && !legacy && !approvalHoldsMain && (hasPane || ["working", "waiting", "idle"].contains(m.status) || TerminalAvailability.needsWake(m) || store.terminalWake.members.contains(m.id))
        VStack(alignment: .leading, spacing: 8) {
            TeamWrapLayout(spacing: 8, lineSpacing: 8) {
                Group {
                    if approvalHoldsMain {
                        Button { instruct(m) } label: { Label(instructTitle(m), systemImage: "text.bubble") }.ceSecondaryButton()
                    } else {
                        Button { instruct(m) } label: { Label(instructTitle(m), systemImage: "text.bubble") }.ceProminentButton()
                    }
                }
                .controlSize(.small)
                .help("\(m.name)에게 지시를 보냅니다")
                // 대화방을 없앤 화면: 팀장과 PM 의 글은 아래 '최근 보고'에 있다. 비서 상세에서는 비서 대화로 간다.
                if !store.roomsHidden || !store.takesDirectWords(m.id) {
                    Button { openChat(m) } label: { Label(store.roomsHidden ? String(localized: "대화") : String(localized: "대화방"), systemImage: "bubble.left.and.bubble.right") }
                        .ceSecondaryButton().controlSize(.small)
                        .help("\(m.name)와 주고받은 대화")
                }
                if showsTerminal {
                    Button { openTerminal(m) } label: {
                        Label(TerminalAvailability.title(m, waking: store.terminalWake.members.contains(m.id), normal: isMac ? String(localized: "터미널 보기") : String(localized: "터미널")), systemImage: "terminal")
                    }
                        .ceSecondaryButton().controlSize(.small)
                        .disabled(!store.canOpenTerminal(m))
                        .help(isMac ? String(localized: "이 CLI 터미널을 봅니다. 입력 시작을 누를 때만 자동 전달이 멈춥니다.") : terminalHelp(m))
                        .accessibilityLabel("\(m.name) \(TerminalAvailability.title(m, waking: store.terminalWake.members.contains(m.id)))")
                }
                if !manual && busyTurn {
                    actionButton(String(localized: "중단"), icon: "stop.circle", busyTitle: String(localized: "멈추는 중"), name: "interrupt", enabled: canAct,
                                 help: String(localized: "지금 턴을 멈추라고 보냅니다")) {
                        Task { await run("interrupt", success: String(localized: "멈추라고 보냈습니다. 지금 턴이 끊기면 대기로 바뀝니다.")) { await store.memberAction(m, action: "interrupt") } }
                    }
                }
                if !manual && wakeable {
                    actionButton(String(localized: "깨우기"), icon: "sunrise", busyTitle: String(localized: "깨우는 중"), name: "resume", enabled: canAct && runnerOn && !legacy && !store.terminalWake.members.contains(m.id),
                                 help: runnerOn ? String(localized: "세션을 다시 엽니다") : String(localized: "실행이 꺼져 있어 깨울 수 없습니다")) {
                        Task { await run("resume", success: String(localized: "다시 열라고 보냈습니다. 세션이 열리면 상태가 바뀝니다.")) { await store.memberAction(m, action: "resume") } }
                    }
                }
                // Right after the server refused a plain 잠재우기 (failure line below): the follow-up stays in reach.
                if !manual && sleepRefusal != nil && !["asleep", "offline"].contains(m.status) {
                    actionButton(String(localized: "그래도 재우기…"), icon: "moon.zzz.fill", enabled: canAct, help: String(localized: "돌던 턴을 끊고 재웁니다. 먼저 확인을 받습니다.")) {
                        confirmForceSleep = true
                    }
                }
                if hasMoreMenu(m) { moreMenu(m, canAct: canAct) }
            }
            #if os(iOS)
            // iPhone: words only, so the row stays on one line at phone width.
            .labelStyle(.titleOnly)
            #endif
            if let busy = menuBusyTitle {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text(busy).font(CEFont.note).foregroundStyle(CE.ink2)
                }
            }
            freshReceipt(m)
            if let reason = readOnlyReason {
                teamStatus(reason, icon: "wifi.slash")
            }
            if manual {
                teamNote(String(localized: "직접 띄운 세션입니다. 압축하거나 재울 수 없고, 보낸 말은 그 세션이 wait를 부를 때 전달됩니다."))
            } else if legacy {
                teamNote(teamLegacyNote)
            } else if wakeable && !runnerOn {
                teamNote(String(localized: "실행 중이 아니어서 깨울 수 없습니다. 팀 화면에서 시작하세요."))
            }
            if let note {
                teamStatus(note, icon: "paperplane")
            }
            if let copyNote {
                teamStatus(copyNote, icon: "doc.on.doc")
            }
            if let failure {
                teamFailure(failure)
            }
        }
    }

    /// Progress of an action started from the "…" menu, which closes as soon as it is chosen.
    private var menuBusyTitle: String? {
        switch running {
        case "sleep": String(localized: "재우는 중")
        case "fresh": String(localized: "새 세션을 준비하는 중")
        case "compact": String(localized: "압축을 요청하는 중")
        case "close": String(localized: "명부에서 빼는 중")
        default: nil
        }
    }

    /// False only for a manual lead with nothing to copy: no empty "…" menu.
    private func hasMoreMenu(_ m: Member) -> Bool {
        m.origin != "manual" || m.kind == "worker" || terminalCommand(m) != nil
    }

    /// The less frequent actions. A disabled item says why right under it (the sample/offline reason is shown once,
    /// below the buttons, instead).
    private func moreMenu(_ m: Member, canAct: Bool) -> some View {
        let manual = m.origin == "manual"
        let busyTurn = ["working", "blocked"].contains(m.status)
        let down = ["asleep", "offline"].contains(m.status)
        let compact = compactBlock(m)
        let freshReason: String? = store.isDemo ? String(localized: "샘플에서는 새 세션을 열 수 없습니다")
            : busyTurn ? String(localized: "일하거나 승인 창 앞이면 끝난 뒤 시작하세요") : (freshUnresolved(m) ? String(localized: "새 세션 결과를 확인하는 중입니다") : nil)
        let command = terminalCommand(m)
        return Menu {
            if manual {
                if m.kind == "worker" {
                    Button(role: .destructive) { confirmClose = true } label: {
                        Label("명부에서 빼기…", systemImage: "person.crop.circle.badge.minus")
                    }
                    .disabled(!canAct)
                }
            } else {
                // After a refusal, 그래도 재우기 sits visibly in the row instead.
                if !down {
                    Button { Task { await sleep(m) } } label: { Label("잠재우기", systemImage: "moon.zzz") }
                        .disabled(!canAct)
                }
                Button {
                    freshMember = m
                    freshGeneration = store.writeRevisions?.members?[m.id]?.sessionGeneration
                    confirmFresh = true
                } label: { Label("새 세션으로 이어가기…", systemImage: "arrow.triangle.2.circlepath") }
                    .disabled(!canAct || freshReason != nil)
                    .help(freshReason ?? String(localized: "역할·현재 일·다음을 새 세션에 인계합니다"))
                if let freshReason, canAct { Text(freshReason) }
                Button {
                    Task { await run("compact", success: String(localized: "압축 요청을 접수했습니다. 끝나면 문맥 사용량에 반영됩니다.")) { await store.compactMember(m) } }
                } label: { Label("문맥 압축", systemImage: "arrow.down.right.and.arrow.up.left") }
                    .disabled(compact != nil || running != nil || store.pendingActions.contains("member:\(m.id)"))
                    .help(compact ?? String(localized: "CLI에 문맥 압축을 요청합니다"))
                if let compact, compact != readOnlyReason { Text(compact) }
            }
            if let command {
                Divider()
                // 0.3.0: 치워 둔 작업본(removed)은 폴더가 없어 명령이 그 자리로 가지 못한다. 앱에서 깨우면 서버가 같은 자리에 다시 만든다.
                // 하던 대화에 폴더를 붙여 받은 팀장의 세션은 프로젝트 폴더에 있어 명령이 그대로 된다.
                let removed = m.worktree.map { $0.isRemoved && $0.folder == m.cwd } == true && !command.attached
                Button { copyTerminalCommand(m, command: command) } label: { Label("터미널 명령 복사", systemImage: "doc.on.doc") }
                    .disabled(removed)
                    .help(removed ? WorktreeText.removedNote
                          : command.attached ? String(localized: "서버 컴퓨터의 터미널에서 실행하면 같은 CLI 터미널을 엽니다") : String(localized: "서버 컴퓨터의 터미널에서 이 세션을 다시 엽니다"))
                if removed { Text(WorktreeText.removedNote) }
            }
        } label: {
            // As tall as the 32pt buttons beside it, so the row keeps one height.
            Image(systemName: "ellipsis")
                .font(.ceSystem(size: 13, weight: .bold))
                .foregroundStyle(CE.ink2)
                .frame(width: isMac ? 32 : 38, height: isMac ? 32 : 38)
                .background(CE.wash.opacity(CE.borderless ? 0.07 : 0.06), in: CECapsule())
                .overlay { if !CE.borderless { CECapsule().strokeBorder(CE.wash.opacity(0.1)) } }
                .frame(minWidth: isMac ? nil : 44, minHeight: isMac ? nil : 44)
                .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("다른 조작")
        .accessibilityLabel("\(m.name) 다른 조작")
    }

    private func copyTerminalCommand(_ m: Member, command: (text: String, attached: Bool)) {
        copyToPasteboard(command.text)
        if !command.attached && !["asleep", "offline"].contains(m.status) {
            // The warning stays until the next action: running the copy now would drive one session from two places.
            copyNote = String(localized: "터미널 명령을 복사했습니다. 지금 도는 세션입니다. 두 곳에서 함께 쓰면 꼬이니 먼저 잠재우고 여세요.")
            return
        }
        let shown = command.attached
            ? String(localized: "터미널 명령을 복사했습니다. 서버 컴퓨터에서 실행하면 같은 CLI 터미널을 엽니다.")
            : String(localized: "터미널 명령을 복사했습니다.")
        copyNote = shown
        // A plain confirmation clears itself, like the old 복사함.
        Task {
            try? await Task.sleep(for: .seconds(4))
            if copyNote == shown { copyNote = nil }
        }
    }

    private func terminalHelp(_ m: Member) -> String { String(localized: "이 CLI의 터미널을 엽니다") }

    /// Folded: the session's folder, then (sessions IAMCEO started) the CLI, model and effort.
    private func configPlate(_ m: Member) -> some View {
        DetailPlate(padding: 0) {
            DisclosureGroup(isExpanded: $configOpen) {
                VStack(alignment: .leading, spacing: 10) {
                    if !m.cwd.isEmpty {
                        // 하던 대화에 작업 폴더를 붙여 받은 팀장은 세션만 프로젝트 폴더에 있다. 실제로 일하는 폴더를 보인다.
                        let folder = m.worktree?.folder ?? m.cwd
                        TeamFactRow(label: String(localized: "폴더")) {
                            VStack(alignment: .leading, spacing: 3) {
                                HStack(alignment: .center, spacing: 8) {
                                    Text(folder).font(CEFont.mono).foregroundStyle(CE.ink2)
                                        .textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                                        .help(folder)
                                    #if os(macOS)
                                    // 0.2.13: 서버가 이 Mac 일 때만 Finder·에디터·터미널 앱으로 연다. 치워 둔 작업본은 폴더가 없다.
                                    if m.worktree?.isRemoved != true { FolderOpenMenu(path: folder, owner: m.name) }
                                    #endif
                                }
                                // 따로 일하는 중인지, 합치지 않은 일이 있는지, 프로젝트 폴더를 함께 쓰는 까닭. 옛 서버면 아무것도 없다.
                                if let line = m.worktree.map({ WorktreeText.memberLine($0, awake: !["asleep", "offline"].contains(m.status)) })
                                    ?? WorktreeText.sharedLine(m, project: store.stateProject, always: store.serverFeatures.worktreesAlways) {
                                    Text(line).font(CEFont.meta).foregroundStyle(CE.ink3)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                if let worktree = m.worktree, !worktree.isRemoved {
                                    Text(WorktreeText.detail(branch: worktree.branch, ahead: worktree.ahead, dirty: worktree.dirty)).font(CEFont.meta).foregroundStyle(CE.ink3)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                    }
                    if m.origin != "manual" { configBody(m) }
                }
                .padding(.bottom, 14)
            } label: {
                HStack(spacing: 8) {
                    DetailSectionTitle(String(localized: "실행 설정"), fold: true)
                    Spacer(minLength: 8)
                    Text(configSummary(m)).font(CEFont.meta).foregroundStyle(CE.ink3).lineLimit(1)
                }
            }
            .disclosureGroupStyle(TeamFoldStyle())
            .padding(.horizontal, 16)
            .padding(.vertical, 2)
        }
    }

    private func configBody(_ m: Member) -> some View {
        let switchAllowed = canSwitchProvider(m)
        let target = configTarget(m)
        let trimmed = model.trimmingCharacters(in: .whitespacesAndNewlines)
        let dirty = TeamConfigSnapshot(provider: target, model: trimmed, effort: effort) != baseline
        let reopens = dirty && configReopens(m, target: target, model: trimmed)
        let block = configBlock(m, target: target, reopens: reopens)
        let busy = running == "config"
        let rank = m.kind == "worker" ? "lead" : "manager"
        // 이 앱이 모르는 CLI 면 nil 이다. 그때는 다른 CLI 의 모델 목록·직급 기본값을 대신 보이지 않는다(목록이 비고, 정해 둔 값은 '목록에 없음').
        let cli = RankSettingsCLI(cli: target)
        let rankConfig = cli.flatMap { store.bootstrap?.settings.rankConfig(rank, cli: $0) }
        let list = cli.map { store.modelCatalog.list(for: $0) } ?? ModelList(models: [], source: "unknown")
        let selected = list.option(for: trimmed)
        let efforts = cli.map { list.efforts(for: trimmed.isEmpty ? (rankConfig?.model ?? "") : trimmed, cli: $0) } ?? []
        // 0.3.1(재실측 문제 2): Gemini 비서는 모델을 비우면 서버가 비서 기본(Gemini Neon · low, 모델 목록에 있을 때)으로 연다. 직급 기본값 대신 그 이름을 보인다.
        let secretaryDefault = m.kind == "secretary" && cli == .gemini ? list.option(for: "gemini-4-neon") : nil
        // 0.4.0: Claude·Codex 비서도 모델을 비우면 서버가 비서 기본으로 연다(어느 모델인지는 서버가 그때의 목록에서 고른다). 전부터 비워 둔 채 쓰던 비서는 직급 기본값 그대로다.
        let secretaryOther = m.kind == "secretary" && (cli == .claude || cli == .codex) && (target != m.cli || m.modelOverride != nil)
        let modelDefault = secretaryOther ? String(localized: "비서 기본값") : secretaryDefault.map { String(localized: "비서 기본값 (\($0.label))") }
            ?? rankConfig?.model.map { String(localized: "직급 기본값 (\($0))") } ?? String(localized: "직급 기본값")
        let effortDefault = secretaryDefault != nil || (secretaryOther && trimmed.isEmpty) ? String(localized: "비서 기본값 (low)")
            : rankConfig?.effort.map { String(localized: "직급 기본값 (\($0))") } ?? String(localized: "직급 기본값")
        let modelShown = trimmed.isEmpty ? modelDefault : (selected?.label ?? list.unknownCurrent(trimmed) ?? trimmed)
        let effortShown = effort.isEmpty ? effortDefault : (efforts.contains(effort) ? effort : String(localized: "현재: \(effort)"))
        return VStack(alignment: .leading, spacing: 10) {
            // Web .field__label 13/600 ink-2 next to .input-sized controls (the fact rows above keep 13 ink-3).
            TeamFactRow(label: "AI CLI", alignment: .center, strong: true) {
                // 칸에는 짧은 이름만 둔다(세 칸이 iPhone 폭에 들어가게). 깔려 있지 않은 CLI 는 아래 줄에 적고, 고르면 까닭이 뜬다(configBlock).
                Picker("AI CLI", selection: Binding(get: { switchAllowed ? provider : m.cli }, set: { provider = $0; settleEffort(m, target: switchAllowed ? $0 : m.cli, model: model) })) {
                    ForEach(providerChoices(m), id: \.self) { Text(providerName($0)).tag($0) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                #if os(macOS)
                .controlSize(.large)
                #endif
                .fixedSize()
                .disabled(!switchAllowed || !store.canWrite)
            }
            if let missing = store.missingCLINote(providerChoices(m)) { teamNote(missing) }
            if let reason = switchBlockReason(m) { teamNote(reason) }
            if cli == nil { teamNote(String(localized: "이 앱이 모르는 CLI(\(target))를 쓰는 세션입니다. 앱을 새 버전으로 올리면 모델을 고를 수 있습니다.")) }
            if target != m.cli, cli == .gemini, !store.cliMissing(target) { teamNote(GeminiText.firstUse) }
            TeamFactRow(label: String(localized: "모델"), alignment: .center, strong: true) {
                TeamSelect(value: modelShown, mono: !trimmed.isEmpty, accessibility: String(localized: "모델")) {
                    Picker("모델", selection: Binding(get: { model }, set: { model = $0; settleEffort(m, target: target, model: $0) })) {
                        Text(modelDefault).tag("")
                        ForEach(list.models) { option in
                            Text(option.label).tag(selected?.value == option.value ? trimmed : option.value)
                        }
                        if let unknown = list.unknownCurrent(trimmed) { Text(unknown).tag(trimmed).disabled(true) }
                    }
                    .labelsHidden()
                    .pickerStyle(.inline)
                }
                .disabled(!store.canWrite)
            }
            TeamFactRow(label: "effort", alignment: .center, strong: true) {
                TeamSelect(value: effortShown, accessibility: "effort") {
                    Picker("effort", selection: $effort) {
                        Text(effortDefault).tag("")
                        ForEach(efforts, id: \.self) { Text($0).tag($0) }
                        if !([""] + efforts).contains(effort) { Text("현재: \(effort)").tag(effort).disabled(true) }
                    }
                    .labelsHidden()
                    .pickerStyle(.inline)
                }
                .disabled(!store.canWrite)
            }
            if reopens {
                InlineNotice(tone: .attention, icon: "arrow.triangle.2.circlepath", title: reopenTitle(m, target: target),
                             detail: reopenDetail(m, target: target))
            }
            teamNote(configHelp(m))
            if configChanged(m) {
                teamNote(String(localized: "서버 설정이 바뀌었습니다. 내 편집은 보존했습니다. 현재 값 · \(configSummary(m))"))
                Button("내 편집 유지하고 다시 검토") {
                    configRevision = store.writeRevisions?.members?[m.id]?.configRevision
                    baseline = TeamConfigSnapshot(m); configFailure = nil
                }.ceSecondaryButton().controlSize(.small).disabled(busy || !store.canWrite)
            }
            if let block {
                teamStatus(block, icon: "exclamationmark.circle", color: CE.attention)
            }
            HStack(spacing: 8) {
                if dirty && !busy {
                    Button("되돌리기") { loadConfig(m) }.ceGhostButton().controlSize(.small)
                }
                Spacer(minLength: 0)
                // A change that closes and reopens the session is confirmed first; a stored-only change applies directly.
                Button { if reopens { confirmConfig = true } else { Task { await applyConfig(m) } } } label: {
                    HStack(spacing: 6) {
                        if busy { ProgressView().controlSize(.small).tint(CE.onAccent) }
                        Text(busy ? "적용하는 중" : "변경 적용")
                    }
                }
                .ceProminentButton()
                .controlSize(.small)
                .disabled(list.unknownCurrent(trimmed) != nil || !dirty || configChanged(m) || block != nil || !store.canWrite || running != nil || store.pendingActions.contains("member:\(m.id)"))
            }
            if let configNote {
                teamStatus(configNote, icon: configHandoff ? "tray.full" : "checkmark.circle")
                if configHandoff {
                    Button { instruct(m) } label: { Label("\(m.name)에게 지시", systemImage: "text.bubble") }
                        .ceSecondaryButton().controlSize(.small)
                }
            }
            if let configFailure {
                teamFailure(configFailure)
            }
        }
        .task(id: "\(store.writeNamespace)|\(configOpen)") {
            if configOpen { await store.refreshModels() }
        }
    }

    private func activityPlate(_ m: Member) -> some View {
        DetailPlate(padding: 0) {
            DisclosureGroup(isExpanded: $activityOpen) {
                ActivityList(memberID: m.id).padding(.bottom, 10)
            } label: {
                HStack {
                    DetailSectionTitle(String(localized: "활동"), fold: true)
                    Spacer(minLength: 0)
                }
            }
            .disclosureGroupStyle(TeamFoldStyle())
            .padding(.horizontal, 16)
            .padding(.vertical, 2)
        }
    }

    /// State actions in the row (중단, 깨우기): the same quiet glass capsule as 대화방, with a spinner and a busy title
    /// while they run.
    @ViewBuilder private func actionButton(_ title: String, icon: String, busyTitle: String? = nil, name: String? = nil, enabled: Bool, help: String? = nil, action: @escaping () -> Void) -> some View {
        let busy = name != nil && running == name
        Button(action: action) {
            Label {
                Text(busy ? (busyTitle ?? title) : title)
            } icon: {
                if busy { ProgressView().controlSize(.small) } else { Image(systemName: icon) }
            }
        }
        .ceSecondaryButton()
        .controlSize(.small)
        .disabled(!enabled || busy)
        .help(help ?? title)
    }

    // MARK: Navigation

    /// On Mac the detail is a drawer over the window: leave it before going to another screen or the composer.
    private func leaveDetail() {
        // 세 칸에서는 대화와 다른 칸이 이 상세를 가리지 않는다. 그대로 두면 돌아와 이어 본다.
        if panel != nil { return }
        #if os(macOS)
        if let onClose { onClose() } else { router.memberID = nil }
        #endif
    }

    /// Points the instruction composer at this member: the docked composer on Mac and iPhone.
    /// Drafts are keyed per target, so nothing already typed moves to someone else.
    private func instruct(_ m: Member) {
        leaveDetail()
        if store.roomsHidden {
            if store.takesDirectWords(m.id) { router.writeDirectly(to: m.id); return }
            router.directTarget = nil
        }
        let target = store.chatTarget(forMember: m)
        #if os(iOS)
        // 이 화면의 입력칸이 같은 사람에게 보낸다.
        if store.chatFirst, SecretaryComposerDock.writes(to: target, router: router, store: store) { router.dockFocus &+= 1; return }
        #endif
        // 비서 모드의 PM 은 대화 탭의 팀 소식 칸에서만 직접 말할 수 있다(다른 탭의 입력칸은 비서에게 보낸다).
        if store.isTeamTarget(target) { router.move { router.openChat(target); router.teamComposerOpen = true } } else { router.chatTarget = target }
        router.focusComposer &+= 1
    }

    /// PM 에게는 비서를 거치지 않는 길임을 밝힌다.
    private func instructTitle(_ m: Member) -> String {
        store.roomsHidden && store.isSecretaryPM(m) ? SecretaryText.pmDirect : String(localized: "지시")
    }

    private func openChat(_ m: Member, messageID: String? = nil) {
        // 팀의 글은 이 상세 위에 한 장으로 뜬다. 닫으면 보던 상세로 돌아온다.
        if !(store.roomsHidden && store.takesDirectWords(m.id) && messageID != nil) { leaveDetail() }
        // 0.3.0 비서 모드: PM 의 대화방은 팀 소식 칸이다(모드가 꺼졌으면 팀장만 제 칸, 나머지는 프로젝트 대화).
        router.openChat(store.chatTarget(forMember: m), messageID: messageID)
    }

    private func goInbox(_ member: Member) {
        guard let decision = UXTeamTerminal.openDecision(for: member.id, in: store.decisions) else { return }
        leaveDetail()
        router.openDecision(decision.id)
    }

    /// Mac opens a member-keyed window; iPhone presents the terminal before waking.
    private func openTerminal(_ m: Member) {
        guard store.canOpenTerminal(m) else { return }
        #if os(macOS)
        openWindow(id: "terminal", value: m.id)
        #else
        router.openTerminal(m.id)
        #endif
    }

    // MARK: Logic

    private var readOnlyReason: String? {
        if store.isArchive { return String(localized: "보관함은 읽기 전용입니다.") }
        if store.connectionStatus != .connected { return String(localized: "서버에 연결되지 않아 조작할 수 없습니다.") }
        return nil
    }

    private var forceSleepMessage: String {
        var reason = (sleepRefusal ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        while reason.hasSuffix(".") { reason.removeLast() }
        let tail = String(localized: "그래도 재우면 돌던 턴이 끊기고 대기열은 깨울 때까지 멈춥니다.")
        return reason.isEmpty ? tail : "\(reason). \(tail)"
    }

    /// Web CopyCommand: the shared attach command (with the server's IAMCEO_HOME) for a core session with a pane, else
    /// the provider's resume command.
    private func terminalCommand(_ m: Member) -> (text: String, attached: Bool)? {
        if m.backend == "core", let pane = m.paneId, !pane.isEmpty {
            return (TerminalCommand.attach(memberID: m.id, bootstrap: store.bootstrap), true)
        }
        // 이 앱이 모르는 CLI 는 다시 여는 명령을 모른다: 다른 CLI 의 명령을 내주지 않는다.
        if let session = m.sessionId, !session.isEmpty, let cli = RankSettingsCLI(cli: m.cli) {
            return ("cd \(TerminalCommand.shellQuote(m.cwd)) && \(cli.resumeCommand) \(TerminalCommand.shellQuote(session))", false)
        }
        return nil
    }

    private func configSummary(_ m: Member) -> String {
        let desired = store.bootstrap?.settings.memberConfig(m)
        return [providerFullName(m.cli), m.appliedModel ?? desired?.model, (m.appliedEffort ?? desired?.effort).map { "effort \($0)" }]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// AI CLI 칸에 늘어놓을 값: 서버가 아는 CLI 들, 그리고 이 팀장이 지금 쓰는 CLI(목록을 받기 전이거나 이 앱이 모르는 값이어도 고른 칸이 비지 않게).
    private func providerChoices(_ m: Member) -> [String] {
        let offered = store.offeredCLIs.map(\.rawValue)
        return offered.contains(m.cli) ? offered : offered + [m.cli]
    }

    private func canSwitchProvider(_ m: Member) -> Bool {
        !teamIsLegacy(m) && !["working", "blocked"].contains(m.status) && m.queuedCount == 0
    }

    private func switchBlockReason(_ m: Member) -> String? {
        if teamIsLegacy(m) { return String(localized: "이전 실행기의 세션은 여기서 CLI를 전환할 수 없습니다. 새 세션으로 이어가기를 쓰세요.") }
        if ["working", "blocked"].contains(m.status) { return String(localized: "일이나 전달 대기가 끝나면 CLI를 바꿀 수 있습니다.") }
        // Held notes (e.g. a handoff, wake:false) leave the queue only together with the next instruction.
        if m.queuedCount > 0 { return String(localized: "대기열 \(m.queuedCount)건이 CLI에 들어간 뒤 바꿀 수 있습니다. 대기열은 다음 지시와 함께 들어갑니다.") }
        return nil
    }

    private func configTarget(_ m: Member) -> String { canSwitchProvider(m) ? provider : m.cli }

    /// CLI 나 모델을 직접 고른 뒤에 부른다. 모델을 정해야 effort 를 고르는 CLI(Gemini)에서 쓸 모델이 없으면(팀장 모델도 직급 모델도 기본값)
    /// 고른 effort 를 직급 기본값으로 되돌린다(RankSettingsEditing.memberEffort). Claude·Codex 에서는 아무것도 바꾸지 않는다.
    /// 서버 값을 읽어 들일 때(loadConfig)는 부르지 않는다: 대표가 고치지 않은 것이 '바뀐 설정'으로 보이지 않게.
    private func settleEffort(_ m: Member, target: String, model: String) {
        let cli = RankSettingsCLI(cli: target)
        let rankModel = cli.flatMap { store.bootstrap?.settings.rankConfig(m.kind == "worker" ? "lead" : "manager", cli: $0)?.model }
        let kept = RankSettingsEditing.memberEffort(effort, model: model, rankModel: rankModel, cli: cli)
        if kept != effort { effort = kept }
    }

    /// Server: on a core member with a session, a model/effort change closes the CLI and opens it again (patchMemberConfig → switchProvider).
    private func hasLiveCoreSession(_ m: Member) -> Bool {
        m.backend == "core" && (!(m.sessionId ?? "").isEmpty || !(m.paneId ?? "").isEmpty)
    }

    /// True when applying closes the current session and opens a new one (provider switch, or model/effort on a live core session).
    private func configReopens(_ m: Member, target: String, model trimmed: String) -> Bool {
        if target != m.cli { return true }
        let changed = trimmed != (m.modelOverride ?? "") || effort != (m.effortOverride ?? "")
        return changed && hasLiveCoreSession(m)
    }

    /// 같은 CLI 에서 모델·effort 만 바꿀 때 같은 대화를 이어 연다고 안내하는가(RankSettingsCLI.resumesOnConfigChange).
    /// 그 밖(CLI 전환, 세션 기록 없음, 이 앱이 모르는 CLI)은 새 세션으로 안내한다.
    private func resumesConversation(_ m: Member, target: String) -> Bool {
        target == m.cli && RankSettingsCLI(cli: m.cli)?.resumesOnConfigChange == true && !(m.sessionId ?? "").isEmpty
    }

    private func reopenTitle(_ m: Member, target: String) -> String {
        target != m.cli ? String(localized: "적용하면 \(providerFullName(target)) 새 세션으로 인계합니다") : String(localized: "적용하면 지금 세션을 닫고 새 설정으로 다시 엽니다")
    }

    private func reopenDetail(_ m: Member, target: String) -> String {
        var parts: [String] = []
        if resumesConversation(m, target: target) {
            // Claude 의 문장은 예전 그대로 둔다. 다른 CLI(Gemini)는 그 이름을 끼운다.
            parts.append(m.cli == "claude" ? String(localized: "같은 Claude 대화를 새 모델·effort로 이어 엽니다.")
                         : String(localized: "같은 \(providerName(m.cli)) 대화를 새 모델·effort로 이어 엽니다."))
        } else {
            parts.append(String(localized: "새 \(providerFullName(target)) 세션을 엽니다. 이전 대화는 이어지지 않고 역할·현재 일·다음만 인계합니다."))
        }
        if m.status == "asleep" { parts.append(String(localized: "잠든 팀원도 바로 깨워서 엽니다.")) }
        parts.append(String(localized: "인계 메모는 대기열에 들어가 다음 지시와 함께 전달됩니다."))
        return parts.joined(separator: " ")
    }

    private func configHelp(_ m: Member) -> String {
        hasLiveCoreSession(m)
            ? String(localized: "CLI를 바꾸면 새 세션을 열어 인계합니다. 세션이 있어서 모델·effort를 바꿔도 지금 세션을 닫고 다시 엽니다. 빈 모델은 직급 기본값을 씁니다.")
            : String(localized: "CLI를 바꾸면 새 세션을 열어 인계합니다. 모델·effort 변경은 세션을 열 때 적용됩니다. 빈 모델은 직급 기본값을 씁니다.")
    }

    private func configBlock(_ m: Member, target: String, reopens: Bool) -> String? {
        // 이 앱이 모르는 CLI 는 effort 목록을 몰라 여기서 가르지 않는다(서버가 검사한다).
        if !effort.isEmpty, let cli = RankSettingsCLI(cli: target), !cli.efforts.contains(effort) { return String(localized: "선택한 CLI에서 지원하지 않는 effort입니다. 다른 값을 고르세요.") }
        if target != m.cli, store.cliMissing(target) {
            return String(localized: "\(providerFullName(target))가 실행 호스트에 설치돼 있지 않습니다. 설정의 실행 환경을 확인하세요.")
        }
        // The server refuses to close a session mid-turn or at an approval window (409). A usage-limit menu is not one (memberReopenBlock).
        return memberReopenBlock(m, reopens: reopens)
    }

    /// "Opened" is not "handed over": the handoff note waits in the queue until a wake message goes out.
    private static func handoffQueuedNote(_ opened: String) -> String {
        String(localized: "\(opened) 인계 메모는 대기열에 있고, 다음 지시를 보내면 함께 들어갑니다.")
    }

    private func loadConfig(_ m: Member) {
        apply(TeamConfigSnapshot(m))
        configRevision = store.writeRevisions?.members?[m.id]?.configRevision
    }

    private func configChanged(_ m: Member) -> Bool {
        TeamConfigSnapshot(m) != baseline || configRevision != store.writeRevisions?.members?[m.id]?.configRevision
    }

    private func apply(_ snapshot: TeamConfigSnapshot) {
        provider = snapshot.provider
        model = snapshot.model
        effort = snapshot.effort
        baseline = snapshot
    }

    private func run(_ name: String, success: String, _ operation: () async -> Bool) async {
        let namespace = store.writeNamespace, id = memberID
        running = name; failure = nil; note = nil; sleepRefusal = nil; copyNote = nil
        let ok = await operation()
        guard namespace == store.writeNamespace, id == memberID else { return }
        running = nil
        guard ok else {
            failure = store.errorMessage ?? String(localized: "요청을 처리하지 못했습니다.")
            return
        }
        // A start failure after a handoff leaves the member in error: say so instead of claiming success.
        if ["fresh", "resume"].contains(name), let latest = current, latest.status == "error" {
            failure = latest.lastError ?? String(localized: "세션을 열지 못했습니다.")
        } else {
            note = success
        }
    }

    private func sleep(_ m: Member) async {
        var refusal: APIError?
        await run("sleep", success: String(localized: "잠재웠습니다. 깨우거나 지시를 보내면 다시 엽니다.")) {
            let outcome = await store.sleepMemberOutcome(m)
            refusal = outcome.refusal
            return outcome.ok
        }
        // The daemon refuses a plain sleep while the member works, waits on a decision or has queued input.
        // An input-box or approval-window refusal cannot be overridden: the CEO has to clear it first.
        // 새 서버는 코드로 가른다(문장에는 팀장 이름이 들어간다). 옛 서버는 예전처럼 문장으로.
        if let failure, ServerCode.sleepForceable(code: refusal?.code, message: failure) {
            sleepRefusal = failure
        }
    }

    private func applyConfig(_ m: Member) async {
        guard !configChanged(m) else {
            configFailure = String(localized: "서버 설정이 바뀌었습니다. 내 편집을 유지하고 다시 검토하세요."); return
        }
        let target = configTarget(m)
        let switching = target != m.cli
        let sent = TeamConfigSnapshot(provider: provider, model: model, effort: effort)
        let trimmed = model.trimmingCharacters(in: .whitespacesAndNewlines)
        let reopens = configReopens(m, target: target, model: trimmed)
        let namespace = store.writeNamespace, id = memberID
        running = "config"; configNote = nil; configFailure = nil; configHandoff = false
        let ok = await store.patchMember(m, provider: target, model: trimmed.isEmpty ? nil : trimmed, effort: sent.effort.isEmpty ? nil : sent.effort)
        guard namespace == store.writeNamespace, id == memberID else { return }
        running = nil
        guard ok else {
            configFailure = store.errorMessage ?? String(localized: "설정을 바꾸지 못했습니다.")
            return
        }
        if let latest = current {
            if TeamConfigSnapshot(provider: provider, model: model, effort: effort) == sent { loadConfig(latest) }
            else {
                baseline = TeamConfigSnapshot(latest)
                configRevision = store.writeRevisions?.members?[latest.id]?.configRevision
            }
            // Any apply that rotated the session can leave the member in error ("새 세션 시작 실패: …").
            if reopens && latest.status == "error" {
                configFailure = latest.lastError ?? String(localized: "새 세션을 시작하지 못했습니다.")
                return
            }
        }
        guard reopens else {
            configNote = String(localized: "저장했습니다. 세션을 열 때 적용됩니다.")
            return
        }
        configHandoff = true
        let opened = switching
            ? String(localized: "\(providerFullName(target)) 새 세션을 열었습니다.")
            : (resumesConversation(m, target: target)
                ? (m.cli == "claude" ? String(localized: "같은 Claude 대화를 새 설정으로 다시 열었습니다.") : String(localized: "같은 \(providerName(m.cli)) 대화를 새 설정으로 다시 열었습니다."))
                : String(localized: "새 설정으로 \(providerFullName(target)) 새 세션을 열었습니다."))
        configNote = Self.handoffQueuedNote(opened)
    }
}

/// One line of the room: mine = "나" · text · delivery · time; a report = kind tag · title (or first line) · time.
struct TeamTalkRow: View {
    let message: Message
    var notice: DeliveryNoticeItem?
    var hasDeliveryNotices = false
    /// 여러 사람의 글이 섞인 목록(PM 상세의 팀 전체 기록)에서 쓴 사람과 받는 사람.
    var who: String? = nil
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    @ScaledMetric(relativeTo: .caption) private var markWidth: CGFloat = 40

    var body: some View {
        // 받은 값이 그대로면 이 줄은 다시 그려지지 않으므로 시각은 스스로 맞춘다.
        let _ = followRelativeTimes(store, visible: tabVisible)
        // Same rhythm as the activity rows (web .tm-act 13.5): about 36pt a row.
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            mark.frame(minWidth: markWidth, alignment: .leading)
            Text(who.map { "\($0) · \(text)" } ?? text).font(CEFont.note).foregroundStyle(CE.ink).lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            if message.mine, let delivery = notice.map(DeliveryInfo.init) ?? DeliveryInfo(hasDeliveryNotices && ["held", "failed"].contains(message.delivery ?? "") ? nil : message.delivery) {
                Text(delivery.label).font(CEFont.meta.weight(.semibold)).foregroundStyle(delivery.tone.color).lineLimit(1).fixedSize()
                    .help(delivery.explanation)
            }
            Text(relativeTime(message.at)).font(CEFont.caption).foregroundStyle(CE.ink3).monospacedDigit().lineLimit(1).fixedSize()
        }
        .padding(.vertical, 9)
        .padding(.horizontal, 4)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var mark: some View {
        if message.mine {
            Text("나").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent)
        } else if !message.kind.isEmpty {
            Tag(messageKindLabel(message.kind), tone: messageKindTone(message.kind))
        } else {
            Text(message.who).font(CEFont.meta).foregroundStyle(CE.ink3).lineLimit(1)
        }
    }

    private var text: String {
        if message.mine {
            let body = plainOneLine(message.body)
            if !body.isEmpty { return body }
            return message.attachments.isEmpty ? "—" : String(localized: "첨부 \(message.attachments.count)개")
        }
        let title = plainOneLine(message.title)
        if !title.isEmpty { return title }
        let first = message.body.components(separatedBy: .newlines).map(plainOneLine).first { !$0.isEmpty }
        return first ?? "—"
    }
}

private struct TeamConfigSnapshot: Equatable {
    var provider = "claude"
    var model = ""
    var effort = ""
    init() {}
    init(provider: String, model: String, effort: String) { self.provider = provider; self.model = model; self.effort = effort }
    init(_ m: Member) { provider = m.cli; model = m.modelOverride ?? ""; effort = m.effortOverride ?? "" }
}

private struct TeamPushTitle: ViewModifier {
    let title: String
    let enabled: Bool
    func body(content: Content) -> some View {
        #if os(iOS)
        if enabled {
            content.navigationTitle(title).navigationBarTitleDisplayMode(.inline)
        } else {
            content
        }
        #else
        content
        #endif
    }
}

/// Web .tm-ctx: 72×5 bar and the percentage; orange with a badge once the compact threshold is reached.
private struct TeamContextBar: View {
    let pct: Double
    let compactAt: Int

    var body: some View {
        let value = Int(min(max(pct, 0), 100).rounded())
        let due = value >= compactAt
        HStack(spacing: 8) {
            CECapsule().fill(CE.wash.opacity(0.12)).frame(width: 72, height: 5)
                .overlay(alignment: .leading) {
                    CECapsule().fill(due ? CE.attention : CE.borderless ? CE.ink3 : CE.live).frame(width: 72 * CGFloat(value) / 100, height: 5)
                }
            Text("\(value)%").font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink)
            if due { Tag(String(localized: "압축 기준 도달"), tone: .attention) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(String(localized: "문맥 사용 \(value)퍼센트") + (due ? String(localized: ", 압축 기준 도달") : ""))
    }
}

// MARK: - Member detail surfaces (file-private)

/// Section plate of the member detail. In the Mac drawer (already a panel) a flat faint white fill and rim, no dark
/// wells; on the iPhone page, which sits on the aurora, the shared card surface, so it is as clear as every other card.
struct DetailPlate<Content: View>: View {
    @Environment(\.ceInsideGlass) private var insideGlass
    var padding: CGFloat = 14
    @ViewBuilder var content: Content

    var body: some View {
        // Web team panels: radius 18.
        let shape = RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)
        let inner = content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.ceInsideGlass, true)
        if insideGlass {
            inner
                .background(CE.wash.opacity(isMac ? 0.035 : 0.045), in: shape)
                .overlay { if !CE.borderless { shape.strokeBorder(CE.wash.opacity(0.065)) } }
        } else {
            inner.cardGlass(shape)
        }
    }
}

/// Section title inside a plate, as on Home cards (14 semibold); a fold's title is the web .tm-fold__sum, 14.5.
struct DetailSectionTitle: View {
    let title: String
    var fold = false
    init(_ title: String, fold: Bool = false) { self.title = title; self.fold = fold }
    var body: some View {
        Text(title).font(fold ? CEFont.rowTitle : CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
    }
}

/// Web .input.tm-select: a dark well with a white .12 ring, the value and a chevron at the trailing edge; the choices
/// open as a menu. `content` is an inline Picker, so the chosen value keeps its checkmark.
private struct TeamSelect<Content: View>: View {
    let value: String
    var mono = false
    let accessibility: String
    @ViewBuilder var content: Content
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
        Menu {
            content
        } label: {
            HStack(spacing: 10) {
                Text(value)
                    .font(mono ? Self.monoFont : Self.font)
                    .foregroundStyle(isEnabled ? CE.ink : CE.ink3)
                    .lineLimit(1).truncationMode(.middle)
                Spacer(minLength: 0)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.ceSystem(size: 10, weight: .semibold))
                    .foregroundStyle(isEnabled ? CE.ink2 : CE.ink3)
            }
            .padding(.horizontal, 12)
            .frame(minWidth: 170, minHeight: isMac ? 36 : 44, alignment: .leading)
            .background(CE.borderless ? CE.controlFill : CE.bgDeep.opacity(0.5), in: shape)
            .overlay { if !CE.borderless { shape.strokeBorder(CE.wash.opacity(isEnabled && hovering ? 0.2 : 0.12)) } }
            .contentShape(shape)
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .onHover { hovering = $0 }
        .accessibilityLabel(accessibility)
        .accessibilityValue(value)
    }

    #if os(macOS)
    private static var font: Font { .ceSystem(size: 13.5) }
    private static var monoFont: Font { .ceSystem(size: 13, design: .monospaced) }
    #else
    private static var font: Font { .subheadline }
    private static var monoFont: Font { .system(.subheadline, design: .monospaced) }
    #endif
}

/// Inline links: dim on press, nothing else.
private struct DetailPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.7 : 1)
    }
}

private extension View {
}

/// Collapsible section in the web .tm-fold look (summary 48 tall, 14.5/600, a small chevron): chevron, label, content
/// below. Content is built only when open.
private struct TeamFoldStyle: DisclosureGroupStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(CEMotion.use(CEMotion.fold, reduce: isMac && reduceMotion)) { configuration.isExpanded.toggle() }
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: "chevron.right")
                        .font(.ceSystem(size: 10.5, weight: .bold))
                        .foregroundStyle(CE.ink2)
                        .rotationEffect(.degrees(configuration.isExpanded ? 90 : 0))
                    configuration.label
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(minHeight: isMac ? 46 : 48)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(configuration.isExpanded ? "펼침" : "접힘")
            if configuration.isExpanded {
                configuration.content
            }
        }
    }
}

/// Web .tm-facts: a 56pt label column (13, ink-3) and the value at 14 / 1.45. `strong` labels a control instead of a
/// fact (web .field__label: 13/600 ink-2).
private struct TeamFactRow<Value: View>: View {
    let label: String
    var alignment: VerticalAlignment = .firstTextBaseline
    var strong = false
    @ViewBuilder var value: Value
    @ScaledMetric(relativeTo: .footnote) private var labelWidth: CGFloat = 56

    var body: some View {
        HStack(alignment: alignment, spacing: 10) {
            Text(label).font(strong ? TeamFont.label.weight(.semibold) : TeamFont.label).foregroundStyle(strong ? CE.ink2 : CE.ink3)
                .lineLimit(1).frame(width: labelWidth, alignment: .leading)
            value.font(TeamFont.fact).lineSpacing(CELeading.spacing(14, 1.45)).frame(maxWidth: .infinity, alignment: .leading)
        }
    }
}

private extension View {
    /// iPhone: a 44pt tall hit area around a small inline link without changing its layout height.
    @ViewBuilder func teamTallHitArea() -> some View {
        #if os(macOS)
        self
        #else
        self.padding(.vertical, 12).contentShape(Rectangle()).padding(.vertical, -12)
        #endif
    }
}

private let teamLegacyNote = String(localized: "이전 실행기의 세션이라 여기서 이어 쓸 수 없습니다. … 메뉴의 새 세션으로 이어가기로 옮기세요.")

/// Web .tm-note--left: 13.5 / 1.5, ink-2.
private func teamNote(_ text: String) -> some View {
    Text(text).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.spacing(13.5, 1.5))
        .fixedSize(horizontal: false, vertical: true)
}

/// A status line with its mark (sent, copied, applied, why it is locked): 13.5 / 1.5.
private func teamStatus(_ text: String, icon: String, color: Color = CE.ink2) -> some View {
    Label(text, systemImage: icon).font(CEFont.note).foregroundStyle(color).lineSpacing(CELeading.spacing(13.5, 1.5))
        .fixedSize(horizontal: false, vertical: true)
}

private func teamIsLegacy(_ member: Member) -> Bool {
    if let backend = member.backend, backend != "core" { return true }
    return member.origin == "adopted"
}

private func teamInlineMarkdown(_ value: String) -> AttributedString { markdownInline(value) }
