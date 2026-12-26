import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// 팀: who is doing what, in which CLI state, and the next action for each member.
// CLI state is never presented as task completion; only a `완료` report says that.
// The team is drawn as an office (OfficeView): every session is a small figure that works, rests or sleeps at its own
// desk. Provider model, context meter, folder and terminal commands live in the member detail.

// MARK: - Team screen

struct TeamView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    init() {}

    var body: some View {
        @Bindable var router = router
        ScrollView {
            // Web .tm: 12 between panels, in the one shared content column.
            VStack(alignment: .leading, spacing: CESpace.m) {
                if let project = store.stateProject {
                    sections(project)
                } else if store.isLoading {
                    EmptyTile(loading: true, title: String(localized: "팀을 불러오는 중입니다"))
                } else {
                    EmptyTile(icon: "person.2", title: String(localized: "팀을 불러오지 못했습니다"), detail: String(localized: "연결 상태를 확인한 뒤 다시 동기화하세요."))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .ceContentColumn(top: isMac ? 16 : 12)
        }
        .refreshable { await store.refresh() }
        .modifier(TeamDetailPresentation(memberID: $router.memberID))
    }

    @ViewBuilder private func sections(_ project: Project) -> some View {
        let members = store.members, work = store.work
        let needsStart = !project.runnerEnabled || project.connection.reason == "runner_off" || members.isEmpty

        if !project.connection.ok, project.connection.reason != "runner_off" {
            InlineNotice(tone: .attention, icon: "bolt.horizontal.circle", title: String(localized: "실행 연결에 문제가 있습니다"),
                         detail: project.connection.ownerDetail ?? String(localized: "이 프로젝트의 실행 연결을 확인하세요."))
        }
        if needsStart {
            TeamStartPanel(project: project, hasMembers: !members.isEmpty)
        }
        // 지금 상황 lives on Home; the office shows who works where. 팀장 추가 sits in the office header.
        if !members.isEmpty {
            OfficeView(project: project, members: members, decisions: store.decisions)
        }
        if !work.isEmpty {
            TeamWorkList(work: work)
        }
        if members.isEmpty && !project.isHq {
            // Web .tm-adopt-entry: the glass button on its own row at the end, size m (44pt, 15 semibold).
            HStack {
                Spacer(minLength: 0)
                Button { router.showNewMember = true } label: { Label("팀장 추가", systemImage: "plus") }
                    .ceSecondaryButton()
                    .controlSize(.regular)
                    .disabled(store.isDemo || !store.canWrite || !project.runnerEnabled)
                    .help(teamAddMemberHelp(store, project))
            }
        }
    }
}

/// Mac: the shell hosts the member detail (glass drawer inside the window). iOS: pushed detail on every size.
private struct TeamDetailPresentation: ViewModifier {
    @Binding var memberID: String?

    func body(content: Content) -> some View {
        #if os(macOS)
        content
        #else
        content.navigationDestination(item: $memberID) { id in
            // Fresh state per member: switching member in place must not show the previous one's activity.
            MemberDetailView(memberID: id).id(id).ceStatusStrips()
        }
        #endif
    }
}

/// The surface under a list of the team screen: a card. iPhone 깔끔: the rows sit straight on the white page.
struct TeamListSurface<Content: View>: View {
    @Environment(\.sidePanel) private var panel
    @ViewBuilder var content: Content

    var body: some View {
        if teamBareLists || panel != nil {
            content.frame(maxWidth: .infinity, alignment: .leading)
        } else {
            // Web .tm-work__list: radius 18, padding 4 14.
            Plate(padding: 0, radius: CERadius.card) { content.padding(.horizontal, 14).padding(.vertical, 4) }
        }
    }
}

/// iPhone 깔끔: lists have no card and no hairlines, only space.
private var teamBareLists: Bool { !isMac && CE.borderless }

/// A hairline between rows; none in the iPhone 깔끔 theme.
struct TeamDivider: View {
    // Mac 깔끔은 자리만 남긴다(카드 속 줄은 간격으로 나눈다).
    var body: some View { if CE.macClean { Color.clear.frame(height: 1) } else if !teamBareLists { RowDivider(inset: 0) } }
}

// MARK: - Start panel

struct TeamStartPanel: View {
    @Environment(AppStore.self) private var store
    let project: Project
    let hasMembers: Bool
    @State private var failure: String?

    private var runtimeBlock: String? {
        guard let core = store.runtime?.core, !core.available else { return nil }
        let base = core.installed ? String(localized: "herdr-core가 설치돼 있지만 지금 쓸 수 없습니다.") : String(localized: "herdr-core가 설치돼 있지 않습니다.")
        return [core.detail.map { ServerErrorText.display($0, code: "note_engine_missing") } ?? base, String(localized: "설정의 실행 환경에서 확인하세요.")].joined(separator: " ")
    }

    /// 0.4.0: 비서가 있는 프로젝트의 총괄은 PM 이라고 부른다(rankTitle 과 같은 조건). 비서로 옮기지 못한 프로젝트와 본사는 그대로다.
    private var withPM: Bool { store.projectSecretary != nil && !project.isHq }
    private var message: String {
        if let runtimeBlock { return runtimeBlock }
        if !project.connection.ok, project.connection.reason != "runner_off", let detail = project.connection.ownerDetail, !detail.isEmpty { return detail }
        if hasMembers { return withPM ? String(localized: "시작하면 비서가 답하고 팀이 다시 일을 이어갑니다.") : String(localized: "총괄을 시작하면 팀이 다시 일을 이어갑니다.") }
        if withPM { return String(localized: "비서에게 맡긴 일을 PM이 받아 팀장을 꾸립니다.") }
        // Antigravity CLI 가 깔려 있고 서버가 Gemini 를 알 때만 함께 적는다. 그 밖에는 예전 문장 그대로다.
        return GeminiText.usable(in: store) ? String(localized: "총괄이 일을 받아 Claude Code·Codex·Gemini 팀장을 꾸립니다.") : String(localized: "총괄이 일을 받아 Claude Code와 Codex 팀장을 꾸립니다.")
    }

    private var lockReason: String? {
        if !store.canWrite { return String(localized: "서버에 연결되면 시작할 수 있습니다.") }
        return nil
    }

    var body: some View {
        let busy = store.pendingActions.contains("conductor-start")
        // Web .tm-start: padding 18, gap 8, radius 18; title 16/650, text 14/1.55 ink-2, a size-m primary button.
        Plate(padding: 18, raised: true, radius: CERadius.card) {
            VStack(alignment: .leading, spacing: 8) {
                Text(project.runnerEnabled && !hasMembers ? "아직 팀이 없습니다" : withPM ? "비서와 PM을 시작하세요" : "총괄을 시작하세요")
                    .font(CEFont.title).foregroundStyle(CE.ink)
                    .lineSpacing(CELeading.title)
                    .fixedSize(horizontal: false, vertical: true)
                Text(message).font(TeamFont.fact).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.spacing(14, 1.55))
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 12) {
                    Button {
                        Task {
                            failure = nil
                            if !(await store.startConductor()) { failure = store.errorMessage ?? (withPM ? String(localized: "PM을 띄우지 못했습니다.") : String(localized: "총괄을 시작하지 못했습니다.")) }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            if busy { ProgressView().controlSize(.small).tint(CE.onAccent) }
                            Text(busy ? "시작하는 중" : withPM ? "비서와 PM 시작" : "총괄 시작")
                        }
                    }
                    .ceProminentButton()
                    .controlSize(.regular)
                    .disabled(lockReason != nil || busy || runtimeBlock != nil)
                    Group {
                        if let lockReason { Text(lockReason) }
                        else if busy { Text("CLI 세션을 띄우는 데 시간이 걸릴 수 있습니다.") }
                    }
                    .font(CEFont.meta).foregroundStyle(CE.ink3)
                    .lineSpacing(CELeading.meta)
                    .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.top, 6)
                if let failure {
                    teamFailure(failure)
                }
            }
        }
    }
}

// MARK: - Work list

struct TeamWorkList: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.sidePanel) private var panel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let work: [WorkItem]
    /// nil = 전체 (everything not done).
    @State private var filter: WorkSection?
    @State private var showAll = false
    private static let limit = 8

    var body: some View {
        let _ = followRelativeTimes(panel == nil ? store : nil, visible: tabVisible)
        let active = effectiveFilter
        let items = visible(active)
        let shown = showAll ? items : Array(items.prefix(Self.limit))
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Text("업무").font(isMac ? CEFont.section : CEFont.title).foregroundStyle(isMac ? CE.ink2 : CE.ink).accessibilityAddTraits(.isHeader)
                    .padding(.leading, teamBareLists ? 4 : 0)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        TeamFilterChip(title: String(localized: "전체"), count: nil, selected: active == nil) { select(nil) }
                        ForEach(WorkSection.allCases) { section in
                            let n = count(section)
                            if n > 0 {
                                TeamFilterChip(title: section.title, count: n, selected: active == section) { select(section) }
                            }
                        }
                    }
                    .padding(.vertical, 2)
                }
            }
            TeamListSurface {
                VStack(spacing: 0) {
                    if shown.isEmpty {
                        teamEmptyNote(String(localized: "없음"))
                    }
                    ForEach(Array(shown.enumerated()), id: \.element.id) { index, item in
                        if index > 0 { TeamDivider() }
                        row(item, filtered: active != nil)
                    }
                    if items.count > shown.count {
                        TeamDivider()
                        Button { withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { showAll = true } } label: {
                            Text("\(items.count - shown.count)건 더 보기").font(CEFont.note.weight(.medium)).foregroundStyle(CE.accent)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    } else if active == .done, store.canLoadOlderWork || store.olderDone.loadingWork {
                        // 0.2.10 창 묶음: 오래전에 끝낸 업무는 눌러서 더 받는다.
                        TeamDivider()
                        let loading = store.olderDone.loadingWork
                        Button { Task { await store.loadOlderDoneWork() } } label: {
                            Text(loading ? String(localized: "이전 완료를 불러오는 중") : String(localized: "이전 완료 더 보기"))
                                .font(CEFont.note.weight(.medium)).foregroundStyle(loading ? CE.ink2 : CE.accent)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(loading)
                        if let error = store.olderDone.workError, !loading {
                            Text(error).font(CEFont.secondary).foregroundStyle(CE.danger).frame(maxWidth: .infinity).padding(.bottom, 8)
                        }
                    }
                }
            }
        }
    }

    private func select(_ section: WorkSection?) {
        filter = section
        showAll = false
    }

    /// 0.2.10 창 묶음이면 완료 칸은 최근 것만 와서, 완료 수는 서버가 센 전체 수를 쓴다.
    private func count(_ section: WorkSection) -> Int {
        section == .done && store.stateWindow != nil ? store.doneWorkTotal : work.filter { $0.sec == section.rawValue }.count
    }

    /// A chip that emptied out (its last item moved) falls back to 전체.
    private var effectiveFilter: WorkSection? {
        guard let filter, count(filter) > 0 else { return nil }
        return filter
    }

    private func visible(_ filter: WorkSection?) -> [WorkItem] {
        let sections = WorkSection.allCases
        func rank(_ item: WorkItem) -> Int { sections.firstIndex { $0.rawValue == item.sec } ?? sections.count }
        if let filter {
            // 0.2.10 창 묶음: 완료 칸은 창 묶음 + '더 보기'로 받은 것을 최근 끝낸 순서로(서버와 같은 순서라 더 받은 것이 아래에 붙는다).
            if filter == .done, let done = store.windowedDoneWork { return done }
            let list = work.filter { $0.sec == filter.rawValue }
            if filter == .done { return list.sorted { ($0.doneAt ?? $0.updatedAt) > ($1.doneAt ?? $1.updatedAt) } }
            return list.sorted { $0.order < $1.order }
        }
        return work.filter { $0.sec != WorkSection.done.rawValue }
            .sorted { rank($0) != rank($1) ? rank($0) < rank($1) : $0.order < $1.order }
    }

    private func row(_ item: WorkItem, filtered: Bool) -> some View {
        let section = WorkSection(rawValue: item.sec)
        let trailing = section == .done ? relativeTime(item.doneAt) : (filtered ? "" : (section?.title ?? item.sec))
        let sub = [item.who, item.detail].filter { !$0.isEmpty }.joined(separator: " · ")
        // Web .tm-wi: padding 11 2, gap 11; title 14.5/1.4 wraps, sub 13/1.45 ink-2, the section label on the title's
        // baseline, the dot centred on the first line.
        return HStack(alignment: .firstTextBaseline, spacing: 11) {
            StatusDot(tone: section?.tone ?? .neutral, size: 8)
                .alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title).font(CEFont.body.weight(.medium)).foregroundStyle(CE.ink)
                    .lineSpacing(CELeading.spacing(14.5, 1.4))
                    .fixedSize(horizontal: false, vertical: true)
                if !sub.isEmpty {
                    Text(sub).font(CEFont.secondary).foregroundStyle(CE.ink2)
                        .lineSpacing(CELeading.secondary).lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if !trailing.isEmpty {
                Text(trailing).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1).fixedSize()
            }
        }
        .padding(.vertical, 11).padding(.horizontal, teamBareLists ? 4 : 2)
        .accessibilityElement(children: .combine)
    }
}

/// Web .tm-chip: 13.5/600 ink-2, 36 tall (44 on a phone), padding 0 13, dark capsule rgb(11 8 26 / .55) with a white
/// .1 hairline; selected = violet .42 fill and violet .9 rim; hover brightens the label.
/// 깔끔: a grey pill without a rim, the selected one in ink.
private struct TeamFilterChip: View {
    let title: String
    let count: Int?
    let selected: Bool
    let action: () -> Void
    @State private var hovering = false

    private var fill: Color {
        if CE.borderless { return selected ? CE.accentFill : CE.chipBg }
        if selected { return CE.violet.opacity(CE.isStandard || CE.style.dark ? 0.42 : 0.16) }
        return CE.isStandard ? Color(red: 11 / 255, green: 8 / 255, blue: 26 / 255).opacity(0.55) : CE.surface
    }

    private var ink: Color {
        if selected && CE.borderless { return CE.onAccent }
        return selected || hovering ? CE.ink : CE.ink2
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                if let count { Text("\(count)").monospacedDigit().fontWeight(.medium) }
            }
            #if os(macOS)
            .font(.ceSystem(size: 13.5, weight: .semibold))
            #else
            .font(.footnote.weight(.semibold))
            #endif
            .foregroundStyle(ink)
            .padding(.horizontal, isMac ? 13 : 14)
            .frame(minHeight: isMac ? 36 : CE.borderless ? 34 : 44)
            .background(fill, in: CECapsule())
            .overlay { if !CE.borderless { CECapsule().strokeBorder(selected ? CE.violet.opacity(0.9) : CE.isStandard ? CE.wash.opacity(0.1) : CE.line, lineWidth: CE.borderWidth) } }
            .frame(minHeight: isMac ? nil : 44)
            .contentShape(CECapsule())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityLabel(count.map { String(localized: "\(title) \($0)건") } ?? title)
        .accessibilityAddTraits(selected ? [.isSelected] : [])
    }
}
