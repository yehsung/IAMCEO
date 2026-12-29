import SwiftUI

// 0.4.0 팀이 켜 둔 프로그램(개발 서버 등): 프로젝트의 목록과 실행 기록, 홈·현황과 팀원 상세의 '미리 보기' 줄.
// 명령을 새로 적는 자리는 없다. 팀장이 저장해 둔 명령만 다시 켜고 끈다.

enum ProgramText {
    /// '켜짐', '24시간 동안 쓰지 않아 껐어요'
    static func state(_ run: ProgramRun) -> String {
        switch run.state {
        case .waiting: String(localized: "승인을 기다리는 중")
        case .starting: String(localized: "program.state.starting", defaultValue: "켜는 중")
        case .running: String(localized: "program.state.running", defaultValue: "켜짐")
        case .failed: run.stopReason == .crashed ? String(localized: "실행하다 멈췄어요") : String(localized: "켜지 못했어요")
        case .stopped, .unknown:
            switch run.stopReason {
            case .owner: String(localized: "직접 껐어요")
            case .member: String(localized: "팀장이 껐어요")
            case .idle: String(localized: "24시간 동안 쓰지 않아 껐어요")
            case .crashed: String(localized: "실행하다 멈췄어요")
            case .reboot: String(localized: "Mac이 다시 켜져 꺼졌어요")
            case .worktreeRemoved: String(localized: "작업 폴더를 치우면서 껐어요")
            case .unknown, nil: String(localized: "꺼져 있어요")
            }
        }
    }
    /// 목록 줄의 작은 글: 맡은 이 · 상태(켜져 있으면 언제부터).
    static func detail(_ run: ProgramRun, now: Date) -> String {
        let shown = run.state == .running ? ChatReplyBoard.elapsed(state(run), since: run.startedAt, now: now) : state(run)
        return [run.memberName, shown].filter { !$0.isEmpty }.joined(separator: " · ")
    }
    static func summary(_ runs: [ProgramRun]) -> String {
        let on = runs.filter(\.isOn).count
        return on > 0 ? String(localized: "\(on)개 켜짐") : String(localized: "켜진 것 없음")
    }
    static func preview(_ run: ProgramRun) -> String { String(localized: "미리 보기 · \(run.name)") }
}

/// 켜 둔 프로그램을 읽는다: 화면이 보일 때, 다시 연결됐을 때, 팀원의 상태가 바뀔 때, 프로그램이 켜지거나 꺼졌을 때(주기 확인 없음).
struct ProgramsLoading: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    func body(content: Content) -> some View { content.task(id: key) { if key != nil { await store.loadPrograms() } } }
    private var key: String? {
        guard store.usesPrograms, tabVisible, store.connectionStatus == .connected else { return nil }
        return ([store.writeNamespace, store.selectedProjectID ?? "", "\(store.programsRevision)"] + store.members.map(\.status)).joined(separator: "|")
    }
}
/// 열 때 한 번 읽는 화면(목록 창·프로젝트 설정·팀원 상세·미리 보기 링크)이, 열려 있는 동안 켜지고 꺼지는 것도 따라 읽게 한다.
struct ProgramsFollowing: ViewModifier {
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View { content.onChange(of: store.programsRevision) { _, _ in Task { await store.loadPrograms() } } }
}

/// 홈과 현황의 '미리 보기' 카드. 지금 볼 수 있는 화면이 있을 때만 있다.
struct PreviewCard: View {
    @Environment(AppStore.self) private var store
    @State private var target: PreviewTarget?
    var body: some View {
        let screens = store.previewScreens
        // 보던 프로그램이 꺼져도 열어 둔 화면('다시 켜기')은 남는다.
        if !screens.isEmpty || target != nil {
            HomeCard(title: String(localized: "미리 보기")) {
                ForEach(screens) { run in
                    if run.id != screens.first?.id { HomeDivider() }
                    HomeRowButton { target = PreviewTarget(run: run) } content: {
                        HStack(spacing: 8) {
                            Text(run.name).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                            Spacer(minLength: 8)
                            Text(run.memberName).font(CEFont.secondary).foregroundStyle(CE.ink2).lineLimit(1)
                            Image(systemName: "chevron.right").font(isMac ? .ceSystem(size: 11, weight: .semibold) : .caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityHint("미리 보기 열기")
                }
            }
            .previewScreen($target)
        }
    }
}

/// 팀원 상세의 '프로그램' 줄: 볼 화면은 바로 열고, 나머지는 목록을 연다.
struct MemberProgramLinks: View {
    @Environment(AppStore.self) private var store
    let runs: [ProgramRun]
    @State private var target: PreviewTarget?
    @State private var listing = false
    var body: some View {
        VStack(alignment: .leading, spacing: isMac ? 6 : 14) {
            ForEach(runs) { run in
                let previews = run.canPreview && store.serverFeatures.preview
                Button { if previews { target = PreviewTarget(run: run) } else { listing = true } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(previews ? ProgramText.preview(run) : "\(run.name) · \(ProgramText.state(run))").foregroundStyle(CE.ink)
                            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        Image(systemName: "chevron.right").font(.ceSystem(size: 9, weight: .bold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                    }
                    .padding(.vertical, isMac ? 0 : 12).contentShape(Rectangle()).padding(.vertical, isMac ? 0 : -12)
                }
                .buttonStyle(.plain)
            }
        }
        .previewScreen($target)
        .sheet(isPresented: $listing) { ProgramsView() }
    }
}

/// 프로젝트 설정의 '켜 둔 프로그램' 줄. 고른 프로젝트의 설정에서만 있다(목록은 고른 프로젝트 하나의 것이다).
struct ProgramsField: View {
    @Environment(AppStore.self) private var store
    let projectID: String
    @State private var open = false
    var body: some View {
        if store.usesPrograms, store.selectedProjectID == projectID {
            SetupField(String(localized: "켜 둔 프로그램")) {
                HStack {
                    Text(store.programs.loaded ? ProgramText.summary(store.programs.list(in: projectID)) : String(localized: "확인 중…"))
                        .font(SetupFont.value).foregroundStyle(CE.ink).monospacedDigit()
                    Spacer(minLength: 8)
                    Button("보기…") { open = true }.ceSecondaryButton()
                }
            }
            .task { await store.loadPrograms() }
            .modifier(ProgramsFollowing())
            .sheet(isPresented: $open) { ProgramsView() }
        }
    }
}

struct ProgramsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var target: PreviewTarget?
    @State private var logs: ProgramRun?

    var body: some View {
        let model = store.programs, runs = model.list(in: store.selectedProjectID)
        CESheet(String(localized: "켜 둔 프로그램"), subtitle: String(localized: "24시간 쓰지 않으면 저절로 꺼져요"), icon: "macwindow", width: 520) {
            VStack(alignment: .leading, spacing: 12) {
                if let failure = model.failure { ErrorLine(text: failure) }
                if !model.loaded, model.failure == nil {
                    ProgressView().controlSize(.small).frame(maxWidth: .infinity)
                } else if model.loaded, runs.isEmpty {
                    EmptyTile(icon: "macwindow", title: String(localized: "켜 둔 프로그램이 없어요"), detail: String(localized: "팀이 개발 서버 같은 프로그램을 켜면 여기에 보여요."), framed: false)
                }
                ForEach(runs) { run in
                    if run.id != runs.first?.id { RowDivider(inset: 0) }
                    ProgramRow(run: run, onPreview: { target = PreviewTarget(run: run) }, onLogs: { logs = run })
                }
            }
        } footer: {
            Button("새로 고침") { Task { await store.loadPrograms() } }.ceSecondaryButton()
            Button("닫기") { dismiss() }.ceSecondaryButton()
        }
        .task { await store.loadPrograms() }
        .modifier(ProgramsFollowing())
        .previewScreen($target)
        .sheet(item: $logs) { ProgramLogsView(run: $0) }
        .onChange(of: store.selectedProjectID) { _, _ in dismiss() }
    }
}

private struct ProgramRow: View {
    @Environment(AppStore.self) private var store
    let run: ProgramRun
    let onPreview: () -> Void
    let onLogs: () -> Void
    @State private var expanded = false

    var body: some View {
        let _ = followRelativeTimes(nil)
        let model = store.programs, busy = model.busy.contains(run.id)
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(run.name).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(2)
                Text(ProgramText.detail(run, now: Date())).font(CEFont.meta).foregroundStyle(run.state == .failed ? CE.danger : CE.ink2).monospacedDigit()
                    .fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            HStack(spacing: 8) {
                if run.canPreview, store.serverFeatures.preview { Button("미리 보기", action: onPreview).ceSecondaryButton().controlSize(.small) }
                if run.state != .waiting {
                    Button { Task { await model.setOn(!run.isOn, id: run.id, service: store.api) } } label: {
                        if busy { ProgressView().controlSize(.small) } else { Text(run.isOn ? String(localized: "program.stop", defaultValue: "끄기") : String(localized: "program.start", defaultValue: "켜기")) }
                    }
                    .ceSecondaryButton().controlSize(.small).disabled(busy || !store.uiCanWrite)
                }
                Button("실행 기록", action: onLogs).ceSecondaryButton().controlSize(.small)
                Spacer(minLength: 0)
            }
            if let issue = model.issues[run.id] { ErrorLine(text: issue) }
            DisclosureGroup(isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(run.command).font(CEFont.mono).foregroundStyle(CE.ink2).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    let facts = [run.port.map { String(localized: "포트 \(String($0))") }, run.bytes.map { String(localized: "메모리 \(HostStatusText.bytes(Double($0), binary: true))") },
                                 run.exitCode.map { String(localized: "종료 코드 \($0)") }].compactMap { $0 }
                    if !facts.isEmpty { Text(facts.joined(separator: " · ")).font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit() }
                }
                .frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
            } label: {
                Text("자세히").font(CEFont.meta).foregroundStyle(CE.ink2).frame(minHeight: isMac ? 20 : 44, alignment: .leading)
            }
        }
        .padding(.vertical, 4)
    }
}

/// 프로그램이 화면에 찍은 글의 끝부분. 열 때와 새로 고침을 누를 때만 읽는다.
private struct ProgramLogsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let run: ProgramRun
    @State private var logs: ProgramRunLogs?
    @State private var failure: String?
    @State private var loading = false
    /// 서버가 한 번에 주는 가장 많은 줄.
    private static let most = 400
    @State private var lines = 80

    var body: some View {
        CESheet(String(localized: "실행 기록"), subtitle: run.name, icon: "text.alignleft", width: 720) {
            VStack(alignment: .leading, spacing: 12) {
                if let failure { ErrorLine(text: failure) }
                if let logs {
                    if logs.cut, lines < Self.most {
                        Button("앞부분 더 보기") { lines = Self.most }.ceSecondaryButton().controlSize(.small).disabled(loading)
                    }
                    Text(logs.text.isEmpty ? String(localized: "아직 찍힌 글이 없어요") : logs.text)
                        .font(CEFont.mono).foregroundStyle(CE.ink2).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                } else if failure == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
            }
        } footer: {
            Button("새로 고침") { Task { await load() } }.ceSecondaryButton().disabled(loading)
            Button("닫기") { dismiss() }.ceSecondaryButton()
        }
        .task(id: lines) { await load() }
    }

    private func load() async {
        guard let api = store.api, !loading else { return }
        loading = true
        defer { loading = false }
        do { logs = try await api.runLogs(id: run.id, lines: lines); failure = nil } catch {
            if !Task.isCancelled { failure = friendlyLoadError(error, what: "실행 기록", verb: "불러오지") }
        }
    }
}
