import SwiftUI

// MARK: - 0.5.0 GitHub 계정 연결: 카드
//
// 대화(InlineDecisionCard), 답 시트, 결재함(DecisionCard)은 GitHubConnectCard 를, GitHub 창과 설정은 GitHubConnectBox 를 쓴다. 속은 같다.
// - 단추 하나가 제자리에서 바뀐다: GitHub 연결 → 코드 복사하고 GitHub 열기 → ✓ 연결됨. 취소·만료·실패는 같은 단추로 다시 시작한다.
// - 코드는 모델의 메모리에만 있고, 대표가 누른 때 복사한다. 주소가 정확히 github.com/login/device 가 아니면 열지 않는다.
// - 단계가 바뀔 때 카드 높이가 거의 같게, 코드는 설명 글 자리에 나오고 맨 아래 줄은 늘 한 줄을 차지한다.

struct GitHubConnectCard: View {
    @Environment(AppStore.self) private var store
    let decision: Decision
    let card: DecisionGitHubConnect
    let lockReason: String?
    @State private var askingSkip = false
    @State private var skipping = false

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            if decision.status != "open" {
                // running: 옛 앱에서 '연결했어요'로 답한 카드를 서버가 확인하는 짧은 동안.
                GitHubConnectFace(stage: card.state == .done ? .done : .checking, account: card.account, keepsFoot: true)
            } else if store.serverFeatures.githubConnect || !store.knowsServerFeatures {
                // 서버의 답을 아직 받지 못했으면 되는지 모른다. 같은 모습으로 두고 단추만 잠근다.
                GitHubConnectPanel(place: decision.id, reopened: decision.reopenNote != nil, reopenNote: reopenNote, lockReason: lockReason, version: decision.updatedAt, skipping: skipping, onSkip: { askingSkip = true })
            } else {
                GitHubConnectFace(stage: .ready, line: failure ?? .init(text: GitHubConnectText.unavailable), offersConnect: false,
                                  locked: lockReason != nil || skipping || store.isArchive, keepsFoot: true, onSkip: { askingSkip = true })
                if let lockReason { SiteLoginNote(text: lockReason) }
            }
        }
        // Mac 카드는 넓어도 단추는 보기 좋은 폭까지만(사이트 로그인 카드와 같다).
        .frame(maxWidth: isMac && !CE.macClean ? 420 : .infinity, alignment: .leading)
        .confirmationDialog("GitHub에 연결하지 않고 진행할까요?", isPresented: $askingSkip, titleVisibility: .visible) {
            Button("연결하지 않기") { skip() }
            Button("취소", role: .cancel) {}
        } message: { Text("GitHub가 필요한 일은 빼고 진행할게요.") }
        .layoutProbe("github-connect.card.\(decision.id)")
    }

    /// 옛 앱의 '연결했어요'를 확인하고 다시 연 카드의 말은 '앱을 업데이트하면 된다'는 뜻이라, 이 앱에서는 보이지 않는다.
    private var reopenNote: String? { decision.reopenNoteText?.code == "card.github_connect_update" ? nil : decision.reopenNote }
    private var failure: SiteLoginLine? { store.githubConnect.line(decision.id) }

    private func skip() {
        guard !skipping else { return }
        skipping = true
        store.githubConnect.report(decision.id, nil)
        Task {
            let ok = await store.answerDecision(decision, choice: "skip", note: nil)
            skipping = false
            if !ok { store.githubConnect.report(decision.id, store.errorMessage.map(friendlyError) ?? SiteLoginText.offline) }
        }
    }
}

/// GitHub 창, 프로젝트 설정, 저장소 가져오기에서 쓰는 같은 연결. 카드가 아니므로 '연결하지 않기'가 없다.
struct GitHubConnectBox: View {
    @Environment(AppStore.self) private var store
    let place: String
    var showsTitle = false
    /// 연결됐다. 화면을 다시 읽는다.
    let onDone: () async -> Void

    var body: some View {
        GitHubConnectPanel(place: place, showsTitle: showsTitle, onDone: onDone, onSkip: nil)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(CE.sheetFill(CE.setupWell()), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).strokeBorder(CE.setupRim(CE.line)) }
            // 창을 닫으면 끝난 결과를 잊는다. 다시 열었을 때 지난번의 '연결됨'이 보이지 않게.
            .onDisappear { store.githubConnect.forget(place) }
            .layoutProbe("github-connect.box.\(place)")
    }
}

// MARK: 움직이는 속

private struct GitHubConnectPanel: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    let place: String
    var showsTitle = true
    var reopened = false
    var reopenNote: String? = nil
    var lockReason: String? = nil
    var version = ""
    var skipping = false
    var onDone: (() async -> Void)? = nil
    var onSkip: (() -> Void)? = nil
    @State private var opened = false

    private var model: GitHubConnectModel { store.githubConnect }
    /// iPhone 에서 GitHub 화면을 보는 동안에는 묻지 않고, 돌아오면 바로 묻는다.
    private var away: Bool { !isMac && scenePhase != .active }
    private var locked: Bool { lockReason != nil || store.isArchive || skipping || store.api == nil || !store.serverFeatures.githubConnect }
    private var line: SiteLoginLine? {
        if let line = model.line(place) { return line }
        guard model.stage(place) == .ready, let reopenNote, !reopenNote.isEmpty else { return nil }
        return .init(tone: .warning, text: reopenNote)
    }

    var body: some View {
        let stage = model.stage(place), code = model.login?.code
        VStack(alignment: .leading, spacing: 11) {
            GitHubConnectFace(stage: stage, code: code ?? "", account: model.login?.account, line: line, showsTitle: showsTitle, opened: opened,
                              canOpen: model.login?.page != nil, locked: locked, working: model.work != nil, keepsFoot: onSkip != nil,
                              onConnect: { run { await model.start($0, place: place) } }, onOpen: open, onCancel: { run { await model.cancel($0, place: place) } }, onSkip: onSkip)
            if let lockReason, stage != .done { SiteLoginNote(text: lockReason) }
        }
        .animation(nil, value: stage)
        .onChange(of: model.login, initial: true) { _, _ in model.note(place) }
        .onChange(of: code) { _, _ in opened = false }
        // 서버가 카드를 다시 열었다: 앞에 끝난 연결을 '연결됨'으로 보이지 않는다.
        .onChange(of: version) { _, _ in if reopened { model.forget(place) } }
        .task(id: watchKey) {
            guard let api = store.api, store.connectionStatus == .connected, store.serverFeatures.githubConnect, !away else { return }
            await model.watch(api, place: place)
        }
        .onChange(of: line?.text) { _, text in if let text { outboxAnnounce(text) } }
        .onChange(of: stage) { _, now in
            if now == .code { outboxAnnounce(GitHubConnectText.paste) }
            // 대화·결재함의 카드는 카드가 끝날 때 알린다(SignInAnnouncer).
            if now == .done, let onDone {
                outboxAnnounce(GitHubConnectText.connected)
                Task { await onDone() }
            }
        }
    }

    /// 다시 이어짐, GitHub 화면에서 돌아옴, 물어볼 간격이 바뀜.
    private var watchKey: String {
        "\(store.connectionStatus.rawValue)|\(store.serverFeatures.githubConnect)|\(away)|\(version)|\(model.pollSeconds ?? 0)|\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "")"
    }
    private func run(_ action: @escaping @MainActor (APIClient) async -> Void) {
        guard let api = store.api, !locked else { return }
        Task { await action(api) }
    }
    private func open() {
        guard let login = model.login, let code = login.code, let page = login.page else { return }
        copyToPasteboard(code)
        opened = true
        // 견본의 코드는 진짜가 아니다. 브라우저를 열지 않는다.
        if !store.isDemo { openURL(page) }
    }
}

// MARK: 모습

private struct GitHubConnectFace: View {
    let stage: GitHubConnectStage
    var code = ""
    var account: String? = nil
    var line: SiteLoginLine? = nil
    var showsTitle = true
    var opened = false
    var canOpen = true
    var offersConnect = true
    var locked = false
    var working = false
    /// '연결하지 않기'가 있는 카드: 끝난 뒤에도 그 줄의 높이를 남긴다.
    var keepsFoot = false
    var onConnect: () -> Void = {}
    var onOpen: () -> Void = {}
    var onCancel: () -> Void = {}
    var onSkip: (() -> Void)? = nil

    /// 마크는 옆의 이름과 함께 커진다.
    @ScaledMetric(relativeTo: .callout) private var markSize: CGFloat = 17

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            VStack(alignment: .leading, spacing: 5) {
                if showsTitle {
                    HStack(spacing: 7) {
                        GitHubMark().fill(CE.ink).frame(width: markSize, height: markSize).accessibilityHidden(true)
                        Text(verbatim: "GitHub").font(isMac ? CEFont.rowTitle : .callout.weight(.semibold)).foregroundStyle(CE.ink)
                            .accessibilityAddTraits(.isHeader)
                    }
                }
                Text(stage == .code ? GitHubConnectText.paste : GitHubConnectText.ask).font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
            }
            if stage == .code { codeWell }
            if let line { SiteLoginLineView(line: line) }
            if offersConnect { main }
            foot
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var main: some View {
        switch stage {
        case .ready:
            SiteLoginButton(title: GitHubConnectText.connect, filled: true, action: onConnect).disabled(locked || working).layoutProbe("github-connect.start")
        case .starting: SignInWaitingButton(title: String(localized: "GitHub에서 코드를 받는 중이에요"))
        case .code:
            SiteLoginButton(title: opened ? GitHubConnectText.reopen : GitHubConnectText.open, filled: true, action: onOpen)
                .disabled(locked || working || !canOpen).layoutProbe("github-connect.open")
        case .checking: SignInWaitingButton(title: String(localized: "연결됐는지 확인하는 중이에요"))
        case .done: SignInDoneBadge(text: GitHubConnectText.connected)
        }
    }

    private var codeWell: some View {
        HStack(spacing: 8) {
            Text(verbatim: code)
                .font(.ceSystem(size: isMac ? 24 : 22, weight: .semibold, design: .monospaced)).tracking(2)
                .foregroundStyle(CE.ink).lineLimit(1).minimumScaleFactor(0.5)
                .textSelection(.enabled)
                .accessibilityLabel(Text("일회용 코드"))
                .accessibilityValue(Text(verbatim: code).speechSpellsOutCharacters())
            Spacer(minLength: 0)
            CopyCodeButton(code: code)
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, isMac ? 6 : 4)
        .background(CE.setupWell(), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
        .privacySensitive()
        .layoutProbe("github-connect.code")
    }

    /// 맨 아래 한 줄: 연결하지 않기 → 그만두기 → @이름.
    @ViewBuilder private var foot: some View {
        let name = stage == .done ? account.flatMap { $0.isEmpty ? nil : "@\($0)" } : nil
        let active = stage == .starting || stage == .code || stage == .checking
        if keepsFoot || name != nil || active {
            ZStack(alignment: .leading) {
                // 보이지 않는 단추로 줄 높이를 잡아 둔다.
                if keepsFoot { textButton(GitHubConnectText.skip) {}.hidden().accessibilityHidden(true) }
                if let name {
                    Text(verbatim: name).font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                        .accessibilityLabel("연결한 계정 \(name)").layoutProbe("github-connect.account")
                } else if active {
                    if onSkip != nil || !keepsFoot { textButton(String(localized: "그만두기"), action: onCancel).disabled(locked || working || stage == .checking) }
                } else if let onSkip, stage == .ready {
                    textButton(GitHubConnectText.skip, action: onSkip).disabled(locked || working).layoutProbe("github-connect.skip")
                }
            }
        }
    }
    /// 글자만 있는 단추. 글자의 왼쪽 끝을 카드의 다른 글에 맞춘다(사이트 로그인 카드와 같다).
    private func textButton(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action).ceCardTextButton().padding(.leading, isMac ? 0 : -16)
    }
}

private struct CopyCodeButton: View {
    let code: String
    @State private var copied = false
    var body: some View {
        Button { copyToPasteboard(code); copied = true } label: {
            Image(systemName: copied ? "checkmark" : "doc.on.doc").font(.ceSystem(size: 14, weight: .medium)).foregroundStyle(copied ? CE.success : CE.ink2)
                .frame(width: isMac ? 32 : 44, height: isMac ? 32 : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? String(localized: "복사함") : String(localized: "코드 복사"))
        .help(String(localized: "코드 복사"))
        .onChange(of: code) { _, _ in copied = false }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .seconds(2))
            if !Task.isCancelled { copied = false }
        }
    }
}
