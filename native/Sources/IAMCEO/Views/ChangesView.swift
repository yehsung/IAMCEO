import ImageIO
import SwiftUI

// 0.4.0 바뀐 파일 보기: 파일 목록 → 파일 화면 → 줄 의견. Mac 은 왼쪽 목록과 오른쪽 파일, iPhone 은 밀어 넣는 두 화면이다.
// 서버의 `changes` 능력이 없으면 여기로 오는 줄과 버튼이 없다.

struct ChangesView: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    @Environment(\.dismiss) private var dismiss
    /// 그 프로젝트의 팀원(받는 이와 일하는 사람의 이름).
    let members: [Member]
    @State private var model: ChangesModel
    @State private var selected: String?
    @State private var path: [String] = []

    init(target: ChangesTarget, members: [Member]) {
        self.members = members
        _model = State(initialValue: ChangesModel(target))
    }

    private var title: String { model.changes.map { ChangeText.title($0.source) } ?? String(localized: "변경") }
    private var showsSendBar: Bool { ReviewSendBar.shows(model, drafts: drafts) }

    var body: some View {
        content
            .task { await model.open(store.api, drafts: drafts) }
            .onChange(of: store.writeNamespace) { _, _ in dismiss() }
            .closesForNotification { dismiss() }
            .onDisappear { drafts.flush() }
    }

    #if os(macOS)
    private var content: some View {
        CESheet(title, subtitle: model.changes.map { ChangeText.summary($0) }, icon: "doc.text.magnifyingglass", width: 1040, scrolls: false, flexibleWidth: true) {
            HStack(spacing: 0) {
                ScrollView { list { selected = $0 }.padding(.trailing, 14).padding(.bottom, 12) }.frame(width: 320)
                Rectangle().fill(CE.line).frame(width: 1)
                Group {
                    if let changes = model.changes, let file = changes.files.first(where: { $0.path == selected }) {
                        filePage(changes, file) { selected = $0 }
                    } else if model.changes?.files.isEmpty == false {
                        Text("왼쪽에서 파일을 고르세요").font(CEFont.note).foregroundStyle(CE.ink2)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        } footer: {
            // 의견을 쓰는 중에도 다시 읽을 수 있어야 한다(자리를 못 맞췄을 때의 안내가 이 버튼을 가리킨다).
            let refresh = Button("새로 고침") { reload() }.ceSecondaryButton().fixedSize().disabled(model.loading || model.sending)
            if showsSendBar {
                HStack(spacing: 14) { refresh; ReviewSendBar(model: model, members: members) }.layoutPriority(1)
            } else {
                refresh
                Button("닫기") { dismiss() }.ceSecondaryButton()
            }
        }
        .frame(minWidth: 760, idealWidth: 1040, maxWidth: .infinity, minHeight: 480, idealHeight: 720, maxHeight: .infinity)
        // 처음 열거나 고르던 파일이 목록에서 빠지면 첫 파일을 보인다.
        .onChange(of: model.revision) { _, _ in
            let files = model.changes.map { ChangeSections($0.files).ordered } ?? []
            if !files.contains(where: { $0.path == selected }) { selected = files.first?.path }
        }
    }
    #else
    private var content: some View {
        NavigationStack(path: $path) {
            ScrollView { list { path = [$0] }.padding(.horizontal, 16).padding(.vertical, 12) }
                .refreshable { await model.reload(store.api, drafts: drafts) }
                .background { CESheetBackground() }
                .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .topBarTrailing) { SystemCloseButton { dismiss() } } }
                .safeAreaInset(edge: .bottom, spacing: 0) { sendBar }
                .navigationDestination(for: String.self) { name in
                    Group {
                        if let changes = model.changes, let file = changes.files.first(where: { $0.path == name }) {
                            filePage(changes, file) { path = [$0] }
                        } else {
                            Text("이제 바뀐 파일이 아니에요").font(CEFont.note).foregroundStyle(CE.ink2).frame(maxWidth: .infinity, maxHeight: .infinity)
                        }
                    }
                    .background { CESheetBackground() }
                    .navigationTitle((name as NSString).lastPathComponent).navigationBarTitleDisplayMode(.inline)
                    .safeAreaInset(edge: .bottom, spacing: 0) { sendBar }
                }
        }
        .foregroundStyle(CE.ink)
        .presentationDetents([.large])
    }
    @ViewBuilder private var sendBar: some View {
        if showsSendBar { ReviewSendBar(model: model, members: members).padding(.horizontal, 16).padding(.vertical, 10).background(CE.bg) }
    }
    #endif

    private func filePage(_ changes: ChangeSet, _ file: ChangeFile, open: @escaping (String) -> Void) -> some View {
        ChangeFileView(model: model, changes: changes, file: file, next: ChangeSections(changes.files).next(after: file.path), onNext: open) { reload() }
            .id(file.path)
    }
    private func reload() { Task { await model.reload(store.api, drafts: drafts) } }

    // MARK: 목록

    private func list(open: @escaping (String) -> Void) -> some View {
        LazyVStack(alignment: .leading, spacing: 14) {
            if let failure = model.failure {
                InlineNotice(tone: .attention, title: failure, actionTitle: String(localized: "다시 확인"), action: { reload() }, actionDisabled: model.loading, wrapsAction: true)
            }
            if let changes = model.changes {
                heading(changes)
                let sections = ChangeSections(changes.files)
                if !sections.risky.isEmpty { section(String(localized: "확인할 것"), sections.risky, open: open) }
                if !sections.others.isEmpty {
                    section(sections.risky.isEmpty ? String(localized: "바뀐 파일") : String(localized: "그 밖의 파일 \(sections.others.count)개"), sections.others, open: open)
                }
                if !sections.generated.isEmpty { ChangeFold(title: String(localized: "자동으로 만들어진 파일 \(sections.generated.count)개")) { rows(sections.generated, open: open) } }
                if changes.truncated { note(String(localized: "파일이 많아 \(changes.files.count)개까지만 보여요.")) }
                LostNotes(model: model)
                ChangeFold(title: String(localized: "자세히")) { details(changes) }
            } else if model.loading {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("바뀐 파일을 읽는 중이에요").font(CEFont.note).foregroundStyle(CE.ink2)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func heading(_ changes: ChangeSet) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            // Mac 은 창의 머리에 이미 있다.
            if !isMac { Text(ChangeText.summary(changes)).font(CEFont.rowTitle).foregroundStyle(CE.ink) }
            // 카드에서 연 변경은 그 변경만 본다.
            if model.target.source == nil {
                if model.sources.count > 1 {
                    SetupMenu(ChangeText.title(changes.source), label: String(localized: "누구의 변경")) {
                        ForEach(model.sources) { source in
                            Toggle(ChangeText.title(source), isOn: menuCheck(source.id == changes.source.id) { choose(source.id, nil) })
                        }
                    }
                }
                if changes.source.scopes.count > 1 {
                    SetupMenu(ChangeText.scope(changes.scope), label: String(localized: "어디까지 볼지")) {
                        ForEach(changes.source.scopes, id: \.self) { scope in
                            Toggle(ChangeText.scope(scope), isOn: menuCheck(scope == changes.scope) { choose(changes.source.id, scope) })
                        }
                    }
                }
            }
            if !changes.source.workingMembers.isEmpty, !changes.scope.isMerge, changes.scope != .lastMerge {
                let names = changes.source.workingMembers.compactMap { id in members.first { $0.id == id }?.name }
                note(names.isEmpty ? String(localized: "지금 일하는 중이라 더 바뀔 수 있어요.") : String(localized: "일하는 중: \(names.joined(separator: ", ")). 더 바뀔 수 있어요."))
            }
        }
    }
    private func choose(_ source: String, _ scope: ChangeScope?) {
        selected = nil
        Task { await model.load(store.api, drafts: drafts, source: source, scope: scope) }
    }
    private func note(_ text: String) -> some View {
        Text(text).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
    }

    private func section(_ title: String, _ files: [ChangeFile], open: @escaping (String) -> Void) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader).padding(.bottom, 2)
            rows(files, open: open)
        }
    }
    private func rows(_ files: [ChangeFile], open: @escaping (String) -> Void) -> some View {
        let draft = model.draftKey.flatMap { drafts.review(for: $0) }
        return LazyVStack(alignment: .leading, spacing: 0) {
            ForEach(files) { file in
                Button { open(file.path) } label: {
                    ChangeFileRow(file: file, notes: draft?.sendable.filter { $0.path == file.path }.count ?? 0)
                }
                .buttonStyle(RowButtonStyle(selected: isMac && selected == file.path, radius: CERadius.r(8)))
            }
        }
        .padding(.horizontal, -8)
    }

    private func details(_ changes: ChangeSet) -> some View {
        let source = changes.source, uncommitted = changes.files.filter { $0.uncommitted == true }.count
        return VStack(alignment: .leading, spacing: 6) {
            if source.kind == .shared { note(String(localized: "여러 팀장이 같은 폴더를 써서 누가 바꿨는지 나눌 수 없어요.")) }
            if let branch = source.branch {
                note([String(localized: "브랜치 \(branch)"), source.base.map { String(localized: "기준 \($0)") }].compactMap { $0 }.joined(separator: " · "))
            }
            if uncommitted > 0 { note(String(localized: "아직 커밋하지 않은 파일 \(uncommitted)개")) }
            ForEach(Array((source.overlaps ?? []).enumerated()), id: \.offset) { _, overlap in
                note([ChangeText.overlap(overlap), ChangeText.overlapFiles(overlap)].compactMap { $0 }.joined(separator: "\n"))
            }
            if !changes.commits.isEmpty {
                note(String(localized: "커밋 \(changes.commits.count)개"))
                ForEach(changes.commits) { commit in
                    Text([String(commit.sha.prefix(7)), commit.subject].filter { !$0.isEmpty }.joined(separator: " ")).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(2)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// 파일이 바뀌어 줄을 찾지 못한 의견. 잃지 않게 글을 보이고, 새 자리에 옮겨 적을 수 있게 복사를 둔다. 지우기는 한 번 묻는다.
/// 목록에는 모두, 파일 화면에는 그 파일의 것만 보인다.
private struct LostNotes: View {
    @Environment(DraftStore.self) private var drafts
    let model: ChangesModel
    var path: String? = nil
    @State private var deleting: ReviewNoteDraft?

    var body: some View {
        let items = model.draftKey.flatMap { drafts.review(for: $0) }?.lost.filter { path == nil || $0.path == path } ?? []
        if !items.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                Text("위치가 바뀐 의견 \(items.count)개").font(CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
                Text("그 줄을 찾지 못해 함께 보내지 않아요. 복사해 새 줄에 남겨 주세요.").font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
                ForEach(items) { item in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(item.trimmed).font(CEFont.body).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                        HStack(spacing: 8) {
                            Text((item.path as NSString).lastPathComponent).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.middle)
                            Spacer(minLength: 0)
                            Button("지우기") { deleting = item }.ceGhostButton().controlSize(.small)
                            Button("복사") { copyToPasteboard(item.trimmed) }.ceSecondaryButton().controlSize(.small)
                        }
                    }
                }
            }
            .confirmationDialog(String(localized: "이 의견을 지울까요?"), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                                titleVisibility: .visible, presenting: deleting) { item in
                Button("지우기", role: .destructive) { delete(item) }
                Button("취소", role: .cancel) {}
            } message: { _ in
                Text("아직 보내지 않은 의견이라 되살릴 수 없어요.")
            }
        }
    }
    private func delete(_ item: ReviewNoteDraft) {
        guard let key = model.draftKey, var latest = drafts.review(for: key) else { return }
        latest.remove(item.id)
        drafts.setReview(latest, for: key)
    }
}

private struct ChangeFileRow: View {
    let file: ChangeFile
    let notes: Int
    var body: some View {
        let name = (file.path as NSString).lastPathComponent, folder = (file.path as NSString).deletingLastPathComponent
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(name).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.middle)
                let detail = ChangeText.detail(file)
                if !detail.isEmpty {
                    Text(detail).font(CEFont.meta).foregroundStyle(file.risks.isEmpty ? CE.ink2 : CE.attention).monospacedDigit()
                        .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                }
                if !folder.isEmpty { Text(folder).font(CEFont.meta).foregroundStyle(CE.ink3).lineLimit(1).truncationMode(.head) }
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            if notes > 0 { Tag(String(localized: "의견 \(notes)개"), tone: .accent) }
            if !isMac { Image(systemName: "chevron.right").font(.ceSystem(size: 11, weight: .bold)).foregroundStyle(CE.ink3).accessibilityHidden(true) }
        }
        .padding(.horizontal, 8).padding(.vertical, 7)
        .frame(minHeight: 44)
        .help(file.path)
        .accessibilityElement(children: .combine)
    }
}

/// 접어 두는 묶음. 펼칠 때만 속을 만든다.
private struct ChangeFold<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { open.toggle() } label: {
                HStack(spacing: 6) {
                    Text(title).font(CEFont.section).foregroundStyle(CE.ink2)
                    Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(CE.ink3)
                        .rotationEffect(.degrees(open ? 90 : 0)).accessibilityHidden(true)
                }
                .frame(minHeight: isMac ? 28 : 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? "펼침" : "접힘")
            if open { content }
        }
    }
}

// MARK: - 파일

private struct ChangeFileView: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    let model: ChangesModel
    let changes: ChangeSet
    let file: ChangeFile
    let next: ChangeFile?
    let onNext: (String) -> Void
    let onReload: () -> Void
    @State private var rows: [DiffRow] = []
    @State private var following: Int?
    @State private var masked = 0
    @State private var truncated = false
    @State private var loading = false
    @State private var failure: String?
    /// 지금 그린 줄이 어느 변경의 것인가. 새로 읽는 동안에는 의견을 받지 않는다.
    @State private var shownKey: String?
    @State private var ticket = 0
    /// 읽지 못한 뒤 '새로 고침'을 누르면 변경이 그대로여도 다시 읽는다.
    @State private var attempt = 0
    @State private var editing: Int?
    @State private var wraps = !isMac
    @State private var pane = CGSize.zero
    @State private var columns = 0
    @ScaledMetric(relativeTo: .caption) private var phoneColumn: CGFloat = 7.3

    /// 줄로 읽는 파일인가.
    private var readsLines: Bool { file.kind == .text || file.kind == .generated }

    var body: some View {
        ScrollView(wraps ? .vertical : [.vertical, .horizontal]) {
            LazyVStack(alignment: .leading, spacing: 0) {
                header.frame(width: paneWidth, alignment: .leading)
                if let failure {
                    InlineNotice(title: failure, actionTitle: String(localized: "새로 고침"), action: onReload, actionDisabled: model.loading, wrapsAction: true)
                        .padding(.horizontal, 14).padding(.bottom, 10).frame(width: paneWidth, alignment: .leading)
                }
                if let reason = ChangeText.unreadable(file) {
                    Text(reason).font(CEFont.note).foregroundStyle(CE.ink2).padding(.horizontal, 14).padding(.vertical, 10).frame(width: paneWidth, alignment: .leading)
                } else if file.kind == .image {
                    ChangeImages(projectID: model.target.projectID, source: changes.source.id, key: changes.key, file: file).padding(14).frame(width: paneWidth, alignment: .leading)
                } else {
                    lines
                }
                footer.frame(width: paneWidth, alignment: .leading)
            }
            .frame(width: wraps ? nil : max(pane.width, CGFloat(columns) * (isMac ? 7.8 * CE.style.fixedFontScale : phoneColumn) + 90), alignment: .leading)
            // 두 방향으로 미는 화면은 내용이 짧으면 가운데에 놓는다. 창 높이만큼 채워 위에 붙인다(TerminalMirrorView 와 같다).
            .frame(minHeight: wraps ? nil : pane.height, alignment: .topLeading)
        }
        .onGeometryChange(for: CGSize.self) { $0.size } action: { pane = $0 }
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: model.revision) { _, _ in if failure != nil { attempt += 1 } }
        .task(id: "\(changes.key)|\(attempt)") { await load(from: 0) }
    }
    private var paneWidth: CGFloat? { pane.width > 0 ? pane.width : nil }
    /// 지금 그린 줄에 맞는 초안만 줄 아래에 보인다.
    private var draft: ReviewDraft? {
        guard shownKey == changes.key, let key = model.draftKey, let draft = drafts.review(for: key), draft.key == changes.key else { return nil }
        return draft
    }

    private var header: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(file.path).font(CEFont.rowTitle).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                let detail = ChangeText.detail(file)
                if !detail.isEmpty { Text(detail).font(CEFont.meta).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true) }
                if readsLines, !rows.isEmpty { Text("줄을 누르면 의견을 남길 수 있어요").font(CEFont.meta).foregroundStyle(CE.ink3) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if readsLines {
                Button("줄바꿈") { wraps.toggle() }.buttonStyle(ViewerButtonStyle(on: wraps)).accessibilityAddTraits(wraps ? .isSelected : [])
            }
        }
        .padding(.horizontal, 14).padding(.top, 4).padding(.bottom, 10)
    }

    @ViewBuilder private var lines: some View {
        let draft = self.draft
        let sent = changes.reviews.filter { $0.path == file.path }
        let digits = max(3, String(rows.last { $0.anchor != nil }?.anchor?.line ?? 0).count)
        ForEach(rows) { row in
            switch row.content {
            case .gap(let count):
                Text("바뀌지 않은 \(count)줄").font(CEFont.meta).foregroundStyle(CE.ink3)
                    .padding(.horizontal, 14).padding(.vertical, 7).frame(maxWidth: .infinity, alignment: .leading).background(CE.wash.opacity(0.03))
            case .line(let line):
                VStack(alignment: .leading, spacing: 0) {
                    Button { if row.anchor != nil, shownKey == changes.key { editing = row.id } } label: {
                        DiffLineRow(line: line, digits: digits, wraps: wraps).equatable()
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint(row.anchor == nil ? "" : String(localized: "의견 남기기"))
                    if let anchor = row.anchor { notes(row, anchor, draft: draft, sent: sent) }
                }
            }
        }
        if loading { ProgressView().controlSize(.small).padding(14) }
        if let following, !loading {
            Button("이어서 보기") { Task { await load(from: following) } }.ceSecondaryButton().padding(14)
        }
    }

    @ViewBuilder private func notes(_ row: DiffRow, _ anchor: (side: ReviewSide, line: Int), draft: ReviewDraft?, sent: [ReviewItemState]) -> some View {
        let mine = draft?.note(path: file.path, side: anchor.side, line: anchor.line)
        let past = sent.filter { $0.side == anchor.side && $0.line == anchor.line }
        if mine != nil || !past.isEmpty || editing == row.id {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(past.enumerated()), id: \.offset) { _, item in
                    ReviewNoteBubble(text: item.text, sent: item.state)
                }
                if editing == row.id {
                    if model.unplaced(drafts) { ReviewUnplacedNotice(model: model) }
                    else if mine == nil, draft?.isFull == true {
                        Text("한 번에 \(ReviewDraft.noteLimit)개까지 보낼 수 있어요. 먼저 보낸 뒤 이어서 남겨 주세요.").font(CEFont.note).foregroundStyle(CE.attention)
                            .fixedSize(horizontal: false, vertical: true)
                    } else {
                        ReviewComposer(text: mine?.text ?? "") { write($0, row: row, anchor: anchor) } onDone: { if editing == row.id { editing = nil } }
                    }
                } else if let mine {
                    ReviewNoteBubble(text: mine.text) { editing = row.id }
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 8)
            .frame(width: paneWidth, alignment: .leading)
        }
    }

    @ViewBuilder private var footer: some View {
        VStack(alignment: .leading, spacing: 8) {
            if masked > 0 { Text("비밀 값으로 보이는 글 \(masked)곳을 가렸어요.").font(CEFont.meta).foregroundStyle(CE.ink2) }
            if truncated { Text("파일이 너무 커서 여기까지만 보여요.").font(CEFont.meta).foregroundStyle(CE.ink2) }
            // 바뀐 줄이 화면에서 사라진 의견(그 자리가 다시 원래대로 돌아감 등)은 여기 모은다.
            let gone = changes.reviews.filter { item in item.path == file.path && !loading && following == nil && !rows.contains { $0.anchor?.side == item.side && $0.anchor?.line == item.line } }
            if !gone.isEmpty {
                Text("보낸 의견").font(CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
                ForEach(Array(gone.enumerated()), id: \.offset) { _, item in ReviewNoteBubble(text: item.text, sent: item.state) }
            }
            LostNotes(model: model, path: file.path)
            if let next {
                Button { onNext(next.path) } label: {
                    HStack(spacing: 6) {
                        Text("다음 파일")
                        Text((next.path as NSString).lastPathComponent).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.middle)
                        Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .bold)).accessibilityHidden(true)
                    }
                }
                .ceSecondaryButton()
            }
        }
        .padding(14)
    }

    private func write(_ text: String, row: DiffRow, anchor: (side: ReviewSide, line: Int)) -> Bool {
        guard let shownKey else { return false }
        return model.write(text, path: file.path, side: anchor.side, line: anchor.line, code: row.text, shown: shownKey, drafts: drafts)
    }

    private func load(from: Int) async {
        guard readsLines, let api = store.api else { return }
        let key = changes.key
        ticket += 1
        let mine = ticket
        // 다시 읽는 동안 줄 번호가 달라질 수 있어 열린 입력칸은 닫는다(글은 초안에 있다).
        if from == 0 { editing = nil }
        loading = true; failure = nil
        defer { if mine == ticket { loading = false } }
        do {
            let page = try await api.changedFile(projectID: model.target.projectID, source: changes.source.id, key: key, path: file.path, from: from)
            guard mine == ticket, !Task.isCancelled else { return }
            rows = DiffRow.append(page.hunks, to: from == 0 ? [] : rows)
            columns = max(from == 0 ? 0 : columns, page.hunks.flatMap(\.lines).map { CodeColumns.count($0.s) }.max() ?? 0)
            following = page.next.flatMap { $0 > from ? $0 : nil }
            masked = (from == 0 ? 0 : masked) + page.masked
            truncated = page.truncated == true
            shownKey = key
        } catch {
            if mine == ticket, !Task.isCancelled { failure = ChangeText.failure(error) }
        }
    }
}

/// 코드 한 줄: 번호, 늘고 빠짐 표시, 글. 색만으로 가르지 않는다. 줄을 바꾸면 이어진 글은 첫 글자에 맞춰 들어간다.
private struct DiffLineRow: View, Equatable {
    let line: DiffLine
    let digits: Int
    let wraps: Bool
    nonisolated static func == (a: Self, b: Self) -> Bool { a.line == b.line && a.digits == b.digits && a.wraps == b.wraps }

    var body: some View {
        let number = (line.t == .removed ? line.o : line.n).map(String.init) ?? ""
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text(String(repeating: " ", count: max(0, digits - number.count)) + number).foregroundStyle(CE.ink3).padding(.leading, 6).padding(.trailing, 6)
            Text(line.t == .added ? "+" : line.t == .removed ? "\u{2212}" : " ").foregroundStyle(line.t == .added ? CE.success : CE.danger).padding(.trailing, 6)
            Text(line.s.isEmpty ? " " : line.s + (line.cut == true ? " …" : "")).foregroundStyle(CE.ink)
                .fixedSize(horizontal: !wraps, vertical: true).padding(.trailing, 14)
            Spacer(minLength: 0)
        }
        .font(CEFont.mono)
        .multilineTextAlignment(.leading)
        .padding(.vertical, isMac ? 2 : 3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(line.t == .added ? CE.success.opacity(0.12) : line.t == .removed ? CE.danger.opacity(0.12) : .clear)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label(number))
    }
    private func label(_ number: String) -> String {
        switch line.t {
        case .added: String(localized: "늘어난 줄 \(number): \(line.s)")
        case .removed: String(localized: "빠진 줄 \(number): \(line.s)")
        case .same, .unknown: String(localized: "줄 \(number): \(line.s)")
        }
    }
}

/// 그림의 앞과 뒤. iPhone 은 위아래, Mac 은 나란히.
private struct ChangeImages: View {
    @Environment(AppStore.self) private var store
    let projectID: String
    let source: String
    let key: String
    let file: ChangeFile
    @State private var images: [ReviewSide: PreviewImage] = [:]
    @State private var failure: String?
    @State private var loaded = false

    private var sides: [ReviewSide] { (file.status == .added ? [] : [.old]) + (file.status == .deleted ? [] : [.new]) }
    var body: some View {
        let layout = isMac ? AnyLayout(HStackLayout(alignment: .top, spacing: 14)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 14))
        VStack(alignment: .leading, spacing: 10) {
            if let failure { ErrorLine(text: failure) }
            layout {
                ForEach(sides, id: \.self) { side in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(side == .old ? "고치기 전" : "고친 뒤").font(CEFont.meta).foregroundStyle(CE.ink2)
                        if let image = images[side] {
                            Image(decorative: image.value, scale: 1).resizable().scaledToFit().frame(maxWidth: .infinity, maxHeight: 420, alignment: .leading)
                                .accessibilityLabel(side == .old ? "고치기 전 그림" : "고친 뒤 그림")
                        } else if loaded { Text("그림을 보일 수 없어요").font(CEFont.note).foregroundStyle(CE.ink2) } else { ProgressView().controlSize(.small) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .task(id: key) {
            images = [:]; failure = nil; loaded = false
            guard let api = store.api else { return }
            for side in sides {
                do {
                    let data = try await api.changedImage(projectID: projectID, source: source, key: key, path: file.path, side: side)
                    let image = await Task.detached(priority: .userInitiated) { PreviewImage(data, longest: 1600) }.value
                    if Task.isCancelled { return }
                    images[side] = image
                } catch { if Task.isCancelled { return }; failure = ChangeText.failure(error) }
            }
            loaded = true
        }
    }
}

/// 화면에 맞게 줄여 푼 그림(원본은 20MB 까지 온다).
private struct PreviewImage: @unchecked Sendable {
    let value: CGImage
    nonisolated init?(_ data: Data, longest: Int) {
        let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                       kCGImageSourceThumbnailMaxPixelSize: longest] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        value = image
    }
}

// MARK: - 들어가는 곳

/// 결재 카드의 '바뀐 파일 n개 보기'와, 서버가 실행한 결과 한 줄.
struct DecisionChangeLink: View {
    @Environment(AppStore.self) private var store
    let decision: Decision
    @State private var target: ChangesTarget?

    var body: some View {
        if let change = decision.change, change.kind != .unknown, store.serverFeatures.mergeCards || store.serverFeatures.github {
            VStack(alignment: .leading, spacing: 4) {
                if let state = ChangeText.card(change) {
                    Text(state).font(CEFont.note).foregroundStyle(change.state == .failed ? CE.attention : CE.ink2)
                }
                if store.serverFeatures.changes, change.files > 0, let scope = change.scope {
                    Button { target = ChangesTarget(projectID: decision.projectId, source: change.source, scope: scope) } label: {
                        let files: Text = Text("바뀐 파일 \(change.files)개 보기").foregroundStyle(CE.accent).fontWeight(.semibold)
                        let risks: Text? = change.risks.isEmpty ? nil : Text("확인할 것 \(change.risks.count)가지").foregroundStyle(CE.attention)
                        let arrow = Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                        // 둘 다 반영을 정할 때 보는 값이라 자르지 않는다. 한 줄에 안 들어가면(큰 글자) 두 줄로 내린다.
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 6) { files.fixedSize(); risks?.fixedSize(); arrow }
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) { files.fixedSize(horizontal: false, vertical: true); arrow }
                                risks?.fixedSize(horizontal: false, vertical: true)
                            }
                            .multilineTextAlignment(.leading)
                        }
                        .font(CEFont.note)
                        .frame(minHeight: isMac ? 28 : 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                }
            }
            .sheet(item: $target) { ChangesView(target: $0, members: store.members) }
        }
    }
}

/// 팀원 상세의 '변경' 값과 프로젝트 설정의 '변경' 줄이 같이 쓰는 링크.
struct ChangesSummaryLink: View {
    let text: String
    let target: ChangesTarget
    let members: [Member]
    @State private var opened: ChangesTarget?
    var body: some View {
        Button { opened = target } label: {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(text).foregroundStyle(CE.ink).monospacedDigit().multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                Image(systemName: "chevron.right").font(.ceSystem(size: 9, weight: .bold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
            }
            .padding(.vertical, isMac ? 0 : 12).contentShape(Rectangle()).padding(.vertical, isMac ? 0 : -12)
        }
        .buttonStyle(.plain)
        .accessibilityHint("바뀐 파일 보기")
        .sheet(item: $opened) { ChangesView(target: $0, members: members) }
    }
}
