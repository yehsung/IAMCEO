import SwiftUI

// 0.4.0 GitHub 에 올린 것: 홈·현황의 카드, 팀원 상세의 한 줄, 자세히 화면(검사·리뷰 의견·맞추기), 프로젝트 설정의 '이슈 가져오기'.
// 올리기와 PR 만들기는 여기 없다. 결재 카드로만 한다.

/// GitHub 상태를 읽는다: 화면이 보일 때와 팀원의 상태나 결재가 바뀔 때. 검사가 도는 동안만 1분마다 다시 읽는다.
struct GitHubLoading: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    func body(content: Content) -> some View {
        content.task(id: key) {
            guard key != nil else { return }
            await store.loadGitHub()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(60)) } catch { return }
                if store.github.isWatching { await store.loadGitHub() }
            }
        }
    }
    private var key: String? {
        guard store.usesGitHub, tabVisible, store.connectionStatus == .connected else { return nil }
        // 올리기는 결재 카드로 시작한다. 결재가 닫힐 때도 다시 읽는다.
        return ([store.writeNamespace, store.selectedProjectID ?? "", "\(store.openDecisions.count)"] + store.members.map(\.status)).joined(separator: "|")
    }
}

/// 홈과 현황의 'GitHub' 카드. 도는 검사, 실패, 열린 PR, 받을 내용이 있을 때만 있다.
struct GitHubCard: View {
    @Environment(AppStore.self) private var store
    @State private var open = false
    private static let limit = 3
    var body: some View {
        let targets = store.gitHubTargets()
        if !targets.isEmpty || open {
            HomeCard(title: "GitHub") {
                ForEach(targets.prefix(Self.limit)) { target in
                    if target.id != targets.first?.id { HomeDivider() }
                    HomeRowButton { open = true } content: {
                        HStack(spacing: 8) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(GitHubText.line(target, fixer: store.gitHubFixer(target))).font(CEFont.rowTitle)
                                    .foregroundStyle(target.state == .failed ? CE.danger : CE.ink).monospacedDigit().fixedSize(horizontal: false, vertical: true)
                                if let title = target.title, !title.isEmpty { Text(verbatim: title).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1) }
                            }
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right").font(isMac ? .ceSystem(size: 11, weight: .semibold) : .caption.weight(.semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .sheet(isPresented: $open) { GitHubView() }
        }
    }
}

/// 팀원 상세의 'GitHub' 줄.
struct GitHubMemberLinks: View {
    @Environment(AppStore.self) private var store
    let targets: [GitHubTarget]
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: isMac ? 6 : 14) {
            ForEach(targets) { target in
                Button { open = true } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        Text(GitHubText.line(target)).foregroundStyle(target.state == .failed ? CE.danger : CE.ink).monospacedDigit()
                            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        Image(systemName: "chevron.right").font(.ceSystem(size: 9, weight: .bold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                    }
                    .padding(.vertical, isMac ? 0 : 12).contentShape(Rectangle()).padding(.vertical, isMac ? 0 : -12)
                }
                .buttonStyle(.plain)
            }
        }
        .sheet(isPresented: $open) { GitHubView() }
    }
}

/// 프로젝트 설정의 'GitHub' 줄. 고른 프로젝트의 설정에서만 있다.
struct GitHubField: View {
    private static let place = "settings.github"
    @Environment(AppStore.self) private var store
    let projectID: String
    @State private var listing = false
    @State private var importing = false
    var body: some View {
        if store.usesGitHub, store.selectedProjectID == projectID {
            let status = store.github.current(in: projectID)
            let connects = store.connectsGitHub(status, place: Self.place)
            SetupField("GitHub", hint: connects && status?.problem == .signedOut ? nil : status?.problem.map(GitHubText.problem), hintTone: CE.danger) {
                VStack(alignment: .leading, spacing: 8) {
                    if let repo = status?.repo ?? store.stateProject?.flow?.githubRepo {
                        Text(verbatim: repo).font(SetupFont.value).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.middle)
                    }
                    HStack(spacing: 8) {
                        Button("올린 것 보기") { listing = true }.ceSecondaryButton()
                        Button("이슈 가져오기") { importing = true }.ceSecondaryButton()
                    }
                    if connects { GitHubConnectBox(place: Self.place) { await store.loadGitHub() } }
                }
            }
            .task { await store.loadGitHub() }
            .sheet(isPresented: $listing) { GitHubView() }
            .sheet(isPresented: $importing) { GitHubIssuesView(projectID: projectID) }
        }
    }
}

// MARK: - 올린 것

struct GitHubView: View {
    private static let place = "github"
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var reading: GitHubTarget?

    var body: some View {
        let model = store.github, status = model.current(in: store.selectedProjectID)
        let connects = store.connectsGitHub(status, place: Self.place)
        CESheet("GitHub", subtitle: subtitle(status), icon: "arrow.triangle.branch", width: 560) {
            VStack(alignment: .leading, spacing: 12) {
                if let failure = model.failure { InlineNotice(title: failure) }
                if let note = model.note { InlineNotice(tone: .success, icon: "checkmark.circle", title: note) }
                if connects { GitHubConnectBox(place: Self.place) { await store.loadGitHub() } }
                if let problem = status?.problem, !(connects && problem == .signedOut) { InlineNotice(title: GitHubText.problem(problem)) }
                if let status {
                    if status.targets.isEmpty {
                        EmptyTile(icon: "arrow.triangle.branch", title: String(localized: "아직 올린 것이 없어요"), detail: String(localized: "팀이 올리려고 하면 먼저 결재로 물어봐요."), framed: false)
                    }
                    ForEach(status.targets) { target in
                        if target.id != status.targets.first?.id { RowDivider(inset: 0) }
                        GitHubTargetRow(target: target) { reading = target }
                    }
                } else if model.failure == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
            }
        } footer: {
            Button("다시 확인") { Task { await store.loadGitHub() } }.ceSecondaryButton()
            Button("닫기") { dismiss() }.ceSecondaryButton()
        }
        .task { await store.loadGitHub() }
        .sheet(item: $reading) { target in if let id = store.selectedProjectID { GitHubThreadsView(projectID: id, target: target) } }
        .onChange(of: store.selectedProjectID) { _, _ in dismiss() }
    }
    private func subtitle(_ status: GitHubStatus?) -> String? {
        guard let repo = status?.repo else { return nil }
        return status?.isPublic == true ? "\(repo) · " + String(localized: "공개 저장소예요") : repo
    }
}

private struct GitHubTargetRow: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let target: GitHubTarget
    let onThreads: () -> Void

    var body: some View {
        let _ = followRelativeTimes(store)
        let syncing = store.github.syncing
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: [GitHubText.name(target), target.title ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(2)
                Text([GitHubText.state(target, fixer: store.gitHubFixer(target)), relativeTime(target.updatedAt)].filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(CEFont.meta).foregroundStyle(target.state == .failed ? CE.danger : CE.ink2).monospacedDigit().fixedSize(horizontal: false, vertical: true)
            }
            .accessibilityElement(children: .combine)
            if !target.failed.isEmpty {
                VStack(alignment: .leading, spacing: isMac ? 4 : 0) {
                    ForEach(Array(target.failed.prefix(10).enumerated()), id: \.offset) { _, check in
                        if let url = GitHubLinks.url(check.url) {
                            Button { openURL(url) } label: { Text(verbatim: check.name).underline().multilineTextAlignment(.leading).frame(minHeight: isMac ? nil : 44, alignment: .leading).contentShape(Rectangle()) }
                                .buttonStyle(.plain).accessibilityHint("브라우저에서 열기")
                        } else { Text(verbatim: check.name).frame(minHeight: isMac ? nil : 28) }
                    }
                }
                .font(CEFont.secondary).foregroundStyle(CE.ink2)
            }
            ChipFlow(spacing: 8, lineSpacing: 8) {
                if target.threads > 0, target.kind == .pr { Button("의견 \(target.threads)개 보기", action: onThreads).ceSecondaryButton().controlSize(.small) }
                if target.canSyncBase == true {
                    Button { Task { await store.github.sync(target, service: store.api) } } label: {
                        if syncing == target.id { ProgressView().controlSize(.small) } else { Text("합쳐진 내용 받기") }
                    }
                    .ceSecondaryButton().controlSize(.small).disabled(syncing != nil || !store.uiCanWrite)
                }
                if let url = GitHubLinks.url(target.url) { Button("GitHub에서 보기") { openURL(url) }.ceSecondaryButton().controlSize(.small) }
            }
        }
        .padding(.vertical, 4)
    }
}

enum GitHubLinks {
    /// 브라우저로 열어도 되는 주소만(https).
    static func url(_ text: String?) -> URL? {
        guard let text, let url = URL(string: text), url.scheme?.lowercased() == "https", url.host() != nil, url.user == nil, url.password == nil else { return nil }
        return url
    }
}

// MARK: - 리뷰 의견

private struct GitHubThreadsView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: GitHubThreadsModel
    @State private var note = ""
    @FocusState private var focused: Bool

    init(projectID: String, target: GitHubTarget) { _model = State(initialValue: GitHubThreadsModel(projectID: projectID, target: target)) }

    var body: some View {
        CESheet(String(localized: "리뷰 의견"), subtitle: GitHubText.name(model.target), icon: "text.bubble", width: 600) {
            VStack(alignment: .leading, spacing: 12) {
                Text("고른 의견만 팀장에게 보내요. GitHub에서 온 글이라 먼저 읽어 보세요.").font(CEFont.secondary).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                if let failure = model.failure { InlineNotice(title: failure) }
                if let done = model.note { InlineNotice(tone: .success, icon: "checkmark.circle", title: done) }
                if let threads = model.threads {
                    if threads.isEmpty { EmptyTile(icon: "checkmark.circle", title: String(localized: "남은 의견이 없어요"), framed: false) }
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(threads) { thread in
                            if thread.id != threads.first?.id { RowDivider(inset: 0) }
                            GitHubThreadRow(thread: thread, chosen: model.chosen.contains(thread.id)) {
                                if model.chosen.contains(thread.id) { model.chosen.remove(thread.id) } else { model.chosen.insert(thread.id) }
                            }
                        }
                    }
                    .disabled(model.sending)
                } else if model.failure == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
                if !model.chosen.isEmpty {
                    TextField("함께 전할 말 (선택)", text: $note, axis: .vertical).lineLimit(1...4).focused($focused).ceField(focused: focused).disabled(model.sending)
                }
                if model.chosen.count > GitHubThreadsModel.batch { Text("한 번에 \(GitHubThreadsModel.batch)개까지 보낼 수 있어요").font(CEFont.secondary).foregroundStyle(CE.danger) }
            }
        } footer: {
            Button("닫기") { dismiss() }.ceSecondaryButton()
            Button(model.sending ? String(localized: "보내는 중…") : String(localized: "팀장에게 보내기")) {
                Task { if await model.send(note: note, service: store.api) { note = "" } }
            }
            .ceProminentButton().disabled(!model.canSend || !store.uiCanWrite)
        }
        .interactiveDismissDisabled(model.sending)
        .holdsForNotification(model.sending || !model.chosen.isEmpty || !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .task { await model.load(store.api) }
    }
}

private struct GitHubThreadRow: View {
    let thread: GitHubThread
    let chosen: Bool
    let onToggle: () -> Void
    var body: some View {
        Button(action: onToggle) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: chosen ? "checkmark.circle.fill" : "circle").font(CEFont.body).foregroundStyle(chosen ? CE.accent : CE.ink3).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 8) {
                        if let path = thread.path { Text(verbatim: thread.line.map { "\(path):\($0)" } ?? path).font(CEFont.mono).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.middle) }
                        if thread.sent == true { Tag(String(localized: "보냈어요"), tone: .neutral) }
                        if thread.outdated == true { Tag(String(localized: "그 뒤 코드가 바뀜"), tone: .neutral) }
                    }
                    ForEach(Array(thread.comments.enumerated()), id: \.offset) { _, comment in
                        VStack(alignment: .leading, spacing: 1) {
                            Text(verbatim: comment.author).font(CEFont.meta).foregroundStyle(CE.ink3)
                            Text(verbatim: comment.text).font(CEFont.note).foregroundStyle(CE.ink).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, 10).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

// MARK: - 이슈

struct GitHubIssuesView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: GitHubIssuesModel
    /// 메모를 쓰고 맡기려고 편 이슈.
    @State private var opened: Int?
    @State private var note = ""

    init(projectID: String) { _model = State(initialValue: GitHubIssuesModel(projectID: projectID)) }

    var body: some View {
        CESheet(String(localized: "이슈 가져오기"), subtitle: String(localized: "열려 있는 이슈를 팀에게 일로 맡겨요"), icon: "tray.and.arrow.down", width: 600) {
            VStack(alignment: .leading, spacing: 12) {
                if let failure = model.failure { InlineNotice(title: failure) }
                if let issues = model.issues {
                    if issues.isEmpty { EmptyTile(icon: "checkmark.circle", title: String(localized: "열려 있는 이슈가 없어요"), framed: false) }
                    LazyVStack(alignment: .leading, spacing: 0) {
                        ForEach(issues) { issue in
                            if issue.id != issues.first?.id { RowDivider(inset: 0) }
                            GitHubIssueRow(issue: issue, model: model, open: opened == issue.number, note: $note,
                                           onOpen: { note = ""; opened = opened == issue.number ? nil : issue.number },
                                           onSend: { Task { if await model.assign(issue, note: note, service: store.api) { opened = nil; note = "" } } })
                        }
                    }
                } else if model.failure == nil { ProgressView().controlSize(.small).frame(maxWidth: .infinity) }
            }
        } footer: {
            Button("다시 확인") { Task { await model.load(store.api) } }.ceSecondaryButton().disabled(model.sending != nil)
            Button("닫기") { dismiss() }.ceSecondaryButton()
        }
        .interactiveDismissDisabled(model.sending != nil)
        .holdsForNotification(model.sending != nil || !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .task { await model.load(store.api) }
    }
}

private struct GitHubIssueRow: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let issue: GitHubIssue
    let model: GitHubIssuesModel
    let open: Bool
    @Binding var note: String
    let onOpen: () -> Void
    let onSend: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        let _ = followRelativeTimes(nil)
        let done = model.assigned.contains(issue.number), sending = model.sending == issue.number
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: issue.title).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(2)
                    Text(verbatim: (["#\(issue.number)", issue.author, relativeTime(issue.updatedAt)] + issue.labels.prefix(3)).filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit().lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
                if done { Tag(String(localized: "맡겼어요"), tone: .success) }
                else { Button("일로 맡기기", action: onOpen).ceSecondaryButton().controlSize(.small).fixedSize().disabled(model.sending != nil) }
            }
            if open, !done {
                TextField("함께 전할 말 (선택)", text: $note, axis: .vertical).lineLimit(1...4).focused($focused).ceField(focused: focused).disabled(sending)
                HStack(spacing: 8) {
                    if let url = GitHubLinks.url(issue.url) { Button("GitHub에서 보기") { openURL(url) }.ceSecondaryButton().controlSize(.small) }
                    Spacer(minLength: 0)
                    Button(sending ? String(localized: "맡기는 중…") : String(localized: "맡기기"), action: onSend)
                        .ceProminentButton().controlSize(.small).disabled(model.sending != nil || !store.uiCanWrite)
                }
            }
        }
        .padding(.vertical, 8)
    }
}
