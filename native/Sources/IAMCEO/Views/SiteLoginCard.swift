import SwiftUI

// MARK: - 0.4.0 대화창에서 사이트 로그인: 카드
//
// 비서 말풍선 아래(InlineDecisionCard), 답 시트, 결재함(DecisionCard)이 모두 이 속을 그린다. 바탕과 여백은 부르는 쪽 것이다.
// - 주소는 서버가 실제로 열린 화면에서 읽은 것이고, 등록 도메인만 굵게 보인다. 좁거나 글자가 커도 도메인은 잘리지 않는다.
// - 비밀번호·인증번호는 SecureField 와 모델의 메모리에만 있다. 보이게 해도 복사할 수 없는 글자로만 겹쳐 그린다.
// - 앱이 앞에 없으면 칸을 가린다. 앱 전환 화면에 찍히지 않게.

struct SiteLoginCard: View {
    @Environment(AppStore.self) private var store
    let decision: Decision
    let card: DecisionSiteLogin
    let lockReason: String?

    var body: some View {
        if decision.status != "open" {
            SiteLoginFinishedCard(decision: decision, card: card)
        } else if store.serverFeatures.siteLogin {
            SiteLoginPanel(decision: decision, card: card, model: store.siteLogins.model(decision.id, card: card), lockReason: lockReason)
        } else {
            SiteLoginManualPanel(decision: decision, card: card, lockReason: lockReason)
        }
    }

    nonisolated static func succeeded(_ decision: Decision, _ card: DecisionSiteLogin) -> Bool {
        card.state == .done || card.state == .checking || card.state != .closed && decision.choice == "done"
    }
}

/// 끝난 로그인 카드. 주소와 로그인한 이유는 그대로 두고 단추 자리만 '✓ 로그인됨'으로 바뀐다. 지난 대화를 다시 열어도 같다.
private struct SiteLoginFinishedCard: View {
    let decision: Decision
    let card: DecisionSiteLogin
    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            SiteLoginHeader(title: String(localized: "\(card.domain) 로그인"), card: card, host: card.host, domain: card.domain, newSite: false)
            if card.state == .checking { SignInWaitingButton(title: SiteLoginText.checking) } else { SignInDoneBadge(text: SiteLoginText.signedIn) }
        }
        .frame(maxWidth: isMac && !CE.macClean ? 420 : .infinity, alignment: .leading)
        .layoutProbe("site-login.finished.\(decision.id)")
    }
}

// MARK: 로그인 카드가 함께 쓰는 것(사이트 로그인, GitHub 연결)

/// 로그인 카드의 속. 바탕과 여백은 부르는 쪽 것이다.
struct SignInCard: View {
    let decision: Decision
    var lockReason: String? = nil
    var body: some View {
        Group {
            if let site = decision.siteLogin { SiteLoginCard(decision: decision, card: site, lockReason: lockReason) }
            else if let connect = decision.githubConnect { GitHubConnectCard(decision: decision, card: connect, lockReason: lockReason) }
        }
    }
}

/// 로그인이 끝난 것을 VoiceOver 로 알린다. 결재함은 끝나는 순간 카드를 답한 카드로 갈아 끼우므로 카드 안이 아니라 그 바깥에 붙인다.
/// 카드가 보이지 않는 동안(접힌 줄)에는 nil 을 준다. 끝난 카드를 펼친 것은 알리지 않는다.
struct SignInAnnouncer: ViewModifier {
    let decision: Decision?
    func body(content: Content) -> some View {
        content.onChange(of: Self.done(decision)) { old, now in
            guard old == false, now == true, let decision else { return }
            outboxAnnounce(decision.siteLogin.map { SiteLoginText.done($0.host) } ?? GitHubConnectText.connected)
        }
    }
    nonisolated static func done(_ decision: Decision?) -> Bool? {
        guard let decision, decision.isSignIn else { return nil }
        return decision.siteLogin?.state == .done || decision.githubConnect?.state == .done
    }
}

/// 하지 않기로 했거나 서버가 거둔 카드의 한 줄(대화). 답은 바꿀 수 없으므로 펼칠 것이 없다.
struct SignInSkippedRow: View {
    let decision: Decision
    var body: some View {
        Label {
            Text(SiteLoginText.closeReason(decision) ?? (decision.siteLogin != nil ? SiteLoginText.skipped : GitHubConnectText.skipped))
                .foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "xmark.circle").foregroundStyle(CE.ink3)
        }
        .font(CEFont.meta.weight(.semibold))
        .padding(.leading, 6).padding(.vertical, 8)
        .accessibilityElement(children: .combine)
        .layoutProbe("sign-in.skipped.\(decision.id)")
    }
}

/// 단추가 있던 자리의 '✓ 로그인됨'. 보통 단추와 같은 모양이라 높이와 폭이 그대로고, 누를 수는 없다.
struct SignInDoneBadge: View {
    let text: String
    var body: some View {
        Button {} label: {
            HStack(spacing: 6) {
                Image(systemName: "checkmark").fontWeight(.bold).foregroundStyle(CE.success)
                Text(text)
            }
            .frame(maxWidth: isMac ? CGFloat.infinity : nil)
        }
        .siteLoginButton(filled: false)
        .focusable(false)
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(text)
        .accessibilityAddTraits(.isStaticText)
        .layoutProbe("sign-in.done")
    }
}
/// 단추 자리에서 기다린다: 도는 표시와 무엇을 기다리는지.
struct SignInWaitingButton: View {
    let title: String
    var filled = false
    var body: some View {
        Button {} label: {
            HStack(spacing: 7) {
                ProgressView().controlSize(.small)
                Text(title)
            }
            .frame(maxWidth: isMac ? CGFloat.infinity : nil)
        }
        .siteLoginButton(filled: filled)
        .focusable(false)
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(title)
        .accessibilityAddTraits(.isStaticText)
        .layoutProbe("sign-in.waiting")
    }
}

// MARK: 주소와 머리

/// 등록 도메인만 굵은 주소. 앞부분은 줄여도 도메인은 줄이지 않는다.
struct SiteLoginAddress: View {
    let host: String
    let domain: String
    var secure = true

    /// 주소를 앞부분과 도메인으로 나눈다. 끝이 도메인이 아니면 나누지 않고 모두 굵게 보인다.
    static func parts(host: String, domain: String) -> (lead: String, domain: String) {
        guard !domain.isEmpty, host != domain, host.hasSuffix("." + domain) else { return ("", host) }
        return (String(host.dropLast(domain.count)), domain)
    }

    var body: some View {
        let parts = Self.parts(host: host, domain: domain)
        let lead = Text(verbatim: parts.lead).foregroundStyle(CE.ink2)
        let name = Text(verbatim: parts.domain).fontWeight(.semibold).foregroundStyle(CE.ink)
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Image(systemName: secure ? "lock.fill" : "lock.open.fill")
                .font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(secure ? CE.success : CE.danger)
            ViewThatFits(in: .horizontal) {
                (lead + name).lineLimit(1).fixedSize()
                HStack(spacing: 0) {
                    lead.lineLimit(1).truncationMode(.head).frame(minWidth: 18, idealWidth: 18, alignment: .trailing)
                    name.lineLimit(1).fixedSize()
                }
                name.fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(CEFont.secondary)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(secure ? String(localized: "주소 \(host)") : String(localized: "안전하지 않은 주소 \(host)"))
        .layoutProbe("site-login.address")
    }
}

private struct SiteLoginHeader: View {
    let title: String
    let card: DecisionSiteLogin
    let host: String
    let domain: String
    let newSite: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text(title).font(isMac ? CEFont.rowTitle : .callout.weight(.semibold)).foregroundStyle(CE.ink)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            SiteLoginAddress(host: host, domain: domain)
            if let from = card.from, from != host {
                Text(String(localized: "이용할 사이트: \(from)")).font(CEFont.note).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
            }
            if !card.reason.isEmpty {
                // AI가 적은 말이다. 확인된 주소와 섞이지 않게 이름표를 붙인다. 누가 요청했는지는 보이지 않는다(대표가 알 필요 없는 정보).
                Text(String(localized: "로그인 필요 이유: \(card.reason)")).font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
            }
            if newSite {
                Label("IAMCEO에서 처음 로그인하는 사이트예요. 주소가 맞는지 확인해 주세요", systemImage: "exclamationmark.triangle")
                    .font(CEFont.note).foregroundStyle(CE.attention).lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct SiteLoginLineView: View {
    let line: SiteLoginLine
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            switch line.tone {
            // 도는 표시에는 글줄이 없어 아래로 처진다. 같은 글꼴의 보이지 않는 글자 한가운데에 얹어, 글자를 키워도 첫 줄의 가운데에 있게 한다.
            case .working: Text(verbatim: "가").hidden().frame(minWidth: isMac ? 16 : 14).overlay { ProgressView().controlSize(.small) }.accessibilityHidden(true)
            case .plain: icon("info.circle", CE.ink2)
            case .warning: icon("exclamationmark.triangle", CE.attention)
            case .failure: icon("exclamationmark.circle", CE.danger)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(line.text).foregroundStyle(line.tone == .failure ? CE.danger : CE.ink)
                if let detail = line.detail { Text(detail).foregroundStyle(CE.attention) }
            }
            .lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
        }
        .font(CEFont.note)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .layoutProbe("site-login.line")
    }
    private func icon(_ name: String, _ color: Color) -> some View {
        Image(systemName: name).font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(color).accessibilityHidden(true)
    }
}

// MARK: 단추

extension View {
    /// 카드 폭을 다 쓰는 큰 단추. iPhone 은 결재 카드의 단추, Mac 은 보통 단추.
    @ViewBuilder func siteLoginButton(filled: Bool) -> some View {
        #if os(macOS)
        if filled { ceProminentButton() } else { ceSecondaryButton() }
        #else
        buttonStyle(DecisionPillStyle(filled: filled))
        #endif
    }
}
struct SiteLoginButton: View {
    let title: String
    var filled = false
    var busy = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Group { if busy { ProgressView().controlSize(.small).accessibilityLabel(title) } else { Text(title) } }
                .frame(maxWidth: isMac ? CGFloat.infinity : nil)
        }
        .siteLoginButton(filled: filled)
    }
}
struct SiteLoginNote: View {
    let text: String
    var body: some View {
        Text(text).font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta).fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: 비밀번호 칸

/// 가린 칸. 눈 단추를 눌러도 입력은 SecureField 가 받고(다른 회사 키보드와 복사가 막힌다) 그 위에 글자만 겹쳐 보인다.
struct SiteLoginSecretField: View {
    let label: String
    @Binding var text: String
    /// 앱이 앞에 없거나 보내는 동안에는 보이던 글자도 가린다.
    let concealed: Bool
    var focused = false
    @State private var revealed = false

    var body: some View {
        let shows = revealed && !concealed
        HStack(spacing: 6) {
            SecureField(label, text: $text, prompt: Text(label).foregroundStyle(CE.ink3))
                .foregroundStyle(shows ? Color.clear : CE.ink)
                .tint(shows ? Color.clear : CE.accent)
                .overlay(alignment: .leading) {
                    if shows {
                        Text(verbatim: text).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.head)
                            .allowsHitTesting(false).accessibilityHidden(true)
                    }
                }
            Button { revealed.toggle() } label: {
                Image(systemName: shows ? "eye.slash" : "eye").font(.ceSystem(size: 13, weight: .medium)).foregroundStyle(CE.ink2)
                    .frame(width: 28, height: 24).contentShape(Rectangle().inset(by: isMac ? 0 : -10))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(shows ? String(localized: "\(label) 가리기") : String(localized: "\(label) 보기"))
        }
        .ceField(focused: focused)
        .onChange(of: concealed) { _, now in if now { revealed = false } }
        .onChange(of: text.isEmpty) { _, empty in if empty { revealed = false } }
        // 보이게 둔 채 잊어도 다시 가린다.
        .task(id: revealed) {
            guard revealed else { return }
            try? await Task.sleep(for: .seconds(30))
            if !Task.isCancelled { revealed = false }
        }
    }
}

// MARK: 카드의 속

private struct SiteLoginPanel: View {
    private enum Field: Hashable { case id, password, code }
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    let decision: Decision
    let card: DecisionSiteLogin
    @Bindable var model: SiteLoginModel
    let lockReason: String?
    @FocusState private var focus: Field?
    @State private var viewing = false
    @State private var askingSkip = false
    @State private var skipping = false
    @State private var askingSwitch = false
    @State private var switching = false

    /// iPhone 은 앱이 앞에 있을 때만 칸을 보인다(앱 전환 화면). Mac 창은 뒤에 있어도 화면에 그대로 있어 가리지 않는다.
    private var covered: Bool { !isMac && scenePhase != .active }
    private var locked: Bool { lockReason != nil || store.isArchive || skipping }
    private var canView: Bool { store.serverFeatures.siteLoginView }
    private var idle: Bool { model.work == nil && !locked }
    private var title: String {
        model.stage == .code ? String(localized: "\(model.domain) 인증번호") : String(localized: "\(model.domain) 로그인")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            if model.stage == .done {
                // 서버가 카드를 끝냈다고 알리기 전에도 끝난 카드(SiteLoginFinishedCard)와 같은 모습이다.
                SiteLoginHeader(title: title, card: card, host: model.host, domain: model.domain, newSite: false)
                SignInDoneBadge(text: SiteLoginText.signedIn)
            } else if model.stage == .closed {
                // 서버가 닫았다고 알리기 전에도 닫힌 카드(SignInSkippedRow)와 같은 글이다.
                Label(SiteLoginText.closeReason(decision) ?? (model.blockedBySite ? SiteLoginText.refusedBySite : SiteLoginText.skipped), systemImage: "xmark.circle")
                    .font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                SiteLoginHeader(title: title, card: card, host: model.host, domain: model.domain, newSite: model.newSite && !model.confirming && model.stage != .working && model.stage != .preparing)
                if let line = model.line { SiteLoginLineView(line: line) }
                controls
                if let lockReason { SiteLoginNote(text: lockReason) }
            }
        }
        // Mac 카드는 넓어도 칸은 읽기 좋은 폭까지만. 깔끔은 카드의 다른 칸(선택지)처럼 카드 폭을 채운다.
        .frame(maxWidth: isMac && !CE.macClean ? 420 : .infinity, alignment: .leading)
        .animation(nil, value: model.stage)
        .confirmationDialog("로그인하지 않고 진행할까요?", isPresented: $askingSkip, titleVisibility: .visible) {
            Button("로그인하지 않기") { skip() }
            Button("취소", role: .cancel) {}
        } message: { Text("로그인 없이 할 수 있는 다른 방법을 찾아볼게요.") }
        .modifier(SiteLoginBrowserPresentation(isPresented: $viewing, model: model))
        .onAppear { model.appeared(); if SiteLoginPreview.opensBrowser { viewing = true }; if SiteLoginPreview.opensOthers { model.showsOther = true } }
        .onDisappear { model.disappeared() }
        .onChange(of: card, initial: true) { _, now in model.adopt(now) }
        .task(id: watchKey) {
            guard let api = store.api, store.connectionStatus == .connected, !covered else { return }
            await model.watch(api)
        }
        .onChange(of: model.stage) { old, now in
            // 문자로 온 번호를 키보드가 바로 추천할 수 있게 한다.
            if old == .working, now == .code { focus = .code }
        }
        .onChange(of: model.line?.text) { _, text in
            if let text { outboxAnnounce(text) }
        }
        .layoutProbe("site-login.card.\(decision.id)")
    }

    /// 다시 이어짐, 앞으로 돌아옴, 카드가 바뀜, 물어볼 간격이 바뀜.
    private var watchKey: String {
        "\(store.connectionStatus.rawValue)|\(covered)|\(decision.updatedAt)|\(model.pollSeconds ?? 0)|\(store.api.map { "\(ObjectIdentifier($0).hashValue)" } ?? "")"
    }

    private func run(_ action: @escaping @MainActor (APIClient) async -> Void) {
        guard let api = store.api, !locked else { return }
        Task { await action(api) }
    }
    private func submit() {
        guard model.canSubmit, !locked else { return }
        focus = nil
        run { await model.submit($0) }
    }
    private func skip() {
        guard !skipping else { return }
        skipping = true
        model.clearSecrets()
        Task {
            let ok = await store.answerDecision(decision, choice: "skip", note: nil)
            skipping = false
            if !ok { model.report(store.errorMessage.map(friendlyError) ?? SiteLoginText.offline) }
        }
    }

    /// 고른 Aside 가 없다: 설정을 IAMCEO 브라우저로 바꾸고 이 카드를 다시 읽는다.
    private func switchToOwn() {
        guard !switching else { return }
        switching = true
        model.clearReport()
        Task {
            if let why = await store.saveWebBrowser(.own) { model.report(why) } else if let api = store.api { await model.refresh(api) }
            switching = false
        }
    }

    // MARK: 단계마다

    @ViewBuilder private var controls: some View {
        switch model.stage {
        case .preparing:
            if model.asideMissing, store.serverFeatures.webBrowserChoice {
                SiteLoginButton(title: WebBrowserText.switchToOwn, filled: true, busy: switching) { askingSwitch = true }
                    .disabled(!idle || switching)
                    .confirmationDialog(WebBrowserText.switchConfirm, isPresented: $askingSwitch, titleVisibility: .visible) {
                        Button(WebBrowserText.switchToOwn) { switchToOwn() }
                        Button("취소", role: .cancel) {}
                    } message: { Text(WebBrowserText.switchDetail) }
                    .layoutProbe("site-login.switch")
            }
            skipButton
        case .byHand:
            SiteLoginNote(text: String(localized: "이 브라우저는 로그인됐는지 자동으로 확인할 수 없어요.\n비밀번호는 대화나 메모에 적지 마세요."))
            SiteLoginButton(title: String(localized: "로그인했어요"), filled: true, busy: model.work == .check) { run { await model.check($0) } }.disabled(!idle)
            skipButton
        case .form:
            if model.confirming { confirmAddress } else { form }
        case .code:
            if model.confirming { confirmAddress } else { codeForm }
        case .working: EmptyView()
        case .page where model.viewOnly == .insecure:
            directSteps(prominent: true)
            skipButton
        case .page:
            if canView { viewButton(String(localized: "화면 보며 로그인"), filled: true) } else { directSteps(prominent: true) }
            footer(others: canView)
        case .unsure: unsure
        case .viewing:
            if canView { viewButton(String(localized: "로그인 계속하기"), filled: true) }
            SiteLoginButton(title: String(localized: "로그인했어요"), filled: !canView, busy: model.work == .check) { run { await model.check($0) } }.disabled(!idle)
            folded {
                SiteLoginButton(title: String(localized: "로그인 화면 닫기"), busy: model.work == .stop) { run { await model.stop($0) } }.disabled(!idle)
                openOnMac
            }
        case .done, .closed: EmptyView()
        }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(spacing: 8) {
                if model.fields.id {
                    TextField("아이디 또는 이메일", text: $model.loginID, prompt: Text("아이디 또는 이메일").foregroundStyle(CE.ink3))
                        .textContentType(.username)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .keyboardType(.emailAddress)
                        .submitLabel(model.fields.password ? .next : .go)
                        #endif
                        .focused($focus, equals: .id)
                        .onSubmit { if model.fields.password { focus = .password } else { submit() } }
                        .ceField(focused: focus == .id)
                        .accessibilityLabel("아이디 또는 이메일")
                }
                if model.fields.password {
                    SiteLoginSecretField(label: String(localized: "비밀번호"), text: $model.password, concealed: covered || model.work != nil, focused: focus == .password)
                        .textContentType(.password)
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        .submitLabel(.go)
                        #endif
                        .focused($focus, equals: .password)
                        .onSubmit { submit() }
                }
            }
            .modifier(fieldRules)
            SiteLoginButton(title: model.fields.password ? String(localized: "로그인") : String(localized: "다음"), filled: true, busy: model.work == .submit, action: submit)
                .disabled(!model.canSubmit || locked)
                .layoutProbe("site-login.submit")
            if model.fields.password {
                SiteLoginNote(text: SiteLoginText.promise(model.browser))
            }
            footer(others: true)
        }
    }

    private var codeForm: some View {
        VStack(alignment: .leading, spacing: 10) {
            SiteLoginSecretField(label: String(localized: "인증번호"), text: $model.code, concealed: covered || model.work != nil, focused: focus == .code)
                .textContentType(.oneTimeCode)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .submitLabel(.go)
                #endif
                .focused($focus, equals: .code)
                .onSubmit { submit() }
                .modifier(fieldRules)
            SiteLoginButton(title: String(localized: "확인"), filled: true, busy: model.work == .submit, action: submit).disabled(!model.canSubmit || locked)
            if canView { viewButton(String(localized: "화면 보기"), filled: false) }
            footer(others: !canView)
        }
    }
    private var fieldRules: SiteLoginFieldRules { SiteLoginFieldRules(covered: covered, disabled: model.work != nil || locked) }

    /// 처음 보는 사이트: 넣기 전에 주소를 한 번 더 묻는다.
    private var confirmAddress: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "IAMCEO에서 처음 로그인하는 사이트예요. \(model.domain) 주소가 맞나요?")).font(CEFont.body.weight(.semibold)).foregroundStyle(CE.ink)
                .fixedSize(horizontal: false, vertical: true)
            SiteLoginButton(title: String(localized: "맞아요, 로그인하기"), filled: true, busy: model.work == .submit) { run { await model.submit($0, confirmed: true) } }
                .disabled(!model.canSubmit || locked)
            SiteLoginButton(title: String(localized: "취소")) { model.confirming = false }.disabled(model.work != nil)
        }
        .layoutProbe("site-login.confirm")
    }

    private var unsure: some View {
        let state = model.state?.reason
        // 누를 것은 둘만 앞에 두고 나머지는 '다른 방법'에 접는다.
        // 사이트가 할 일을 남겼거나 아직 로그인 화면이면 '로그인됐어요' 대신 '다시 확인'을 앞에 둔다.
        let more = state == .changePassword || state == .blocked || state == .stillOut || state == .codeLocked
        let again = SiteLoginButton(title: String(localized: "다시 확인"), filled: !canView, busy: model.work == .check) { run { await model.check($0) } }.disabled(!idle)
        let sure = SiteLoginButton(title: more ? String(localized: "화면에서 로그인된 것을 확인했어요") : String(localized: "로그인됐어요"), busy: model.work == .sure) { run { await model.check($0, sure: true) } }.disabled(!idle)
        return VStack(alignment: .leading, spacing: 10) {
            if canView { viewButton(String(localized: "화면 보기"), filled: true) } else { again }
            if canView, more { again } else if !more { sure }
            folded {
                if canView, !more { again }
                if more { sure }
                if state == .unclear || state == .stillOut, model.viewOnly == nil {
                    SiteLoginButton(title: String(localized: "아이디와 비밀번호 다시 입력하기"), busy: model.work == .stop) { run { await model.stop($0) } }.disabled(!idle)
                }
                openOnMac
            }
        }
    }

    private func viewButton(_ title: String, filled: Bool) -> some View {
        SiteLoginButton(title: title, filled: filled) { focus = nil; viewing = true }.disabled(!idle).layoutProbe("site-login.view")
    }

    /// 마지막 출구: Mac 에서 직접.
    private func directSteps(prominent: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            showButton
            SiteLoginButton(title: String(localized: "로그인했어요"), filled: prominent, busy: model.work == .check) { run { await model.check($0) } }.disabled(!idle)
            SiteLoginNote(text: model.browser == .aside ? String(localized: "Aside에서 로그인한 뒤 '로그인했어요'를 눌러 주세요.\n비밀번호는 대화나 메모에 적지 마세요.")
                : String(localized: "Mac에서 로그인한 뒤 '로그인했어요'를 눌러 주세요.\n비밀번호는 대화나 메모에 적지 마세요."))
        }
    }
    /// 같은 길이지만 확인하는 단추가 이미 있는 카드에서 쓴다. 창을 열면 카드가 '로그인했어요'가 있는 모양으로 바뀐다.
    @ViewBuilder private var openOnMac: some View {
        showButton
        SiteLoginNote(text: String(localized: "비밀번호는 대화나 메모에 적지 마세요."))
    }
    private var showButton: some View {
        SiteLoginButton(title: model.browser == .aside ? String(localized: "Mac의 Aside에서 열기") : String(localized: "Mac에서 로그인 창 열기"), busy: model.work == .show) { run { await model.show($0) } }.disabled(!idle)
    }

    /// 글자만 있는 단추. 글자의 왼쪽 끝을 카드의 다른 글에 맞춘다(iPhone 은 손을 올린 바탕이 없어 여백만 어긋나 보인다).
    private var otherToggle: some View {
        Button { model.showsOther.toggle() } label: {
            HStack(spacing: 5) {
                Text("다른 방법")
                Image(systemName: "chevron.down").font(.ceSystem(size: 10, weight: .semibold)).rotationEffect(.degrees(model.showsOther ? 180 : 0)).accessibilityHidden(true)
            }
        }
        .ceCardTextButton()
        .accessibilityValue(model.showsOther ? String(localized: "펼침") : String(localized: "접힘"))
        .layoutProbe("site-login.other")
    }
    private var skipButton: some View {
        Button("로그인하지 않기") { askingSkip = true }.ceCardTextButton().disabled(!idle).padding(.leading, Self.ghostInset)
    }
    private static let ghostInset: CGFloat = isMac ? 0 : -16

    /// 누를 것이 이미 둘인 카드: 나머지와 '로그인하지 않기'까지 접어 둔다.
    private func folded(@ViewBuilder _ more: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            otherToggle.padding(.leading, Self.ghostInset)
            if model.showsOther {
                more()
                SiteLoginButton(title: String(localized: "로그인하지 않기")) { askingSkip = true }.disabled(!idle)
            }
        }
    }
    private func footer(others: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if others {
                TeamWrapLayout(spacing: CE.macClean ? 22 : 0, lineSpacing: 2) {
                    otherToggle
                    Button("로그인하지 않기") { askingSkip = true }.ceCardTextButton().disabled(!idle)
                }
                .padding(.leading, Self.ghostInset)
                if model.showsOther {
                    if canView, model.stage == .form {
                        viewButton(String(localized: "화면 보며 로그인"), filled: false)
                        SiteLoginNote(text: String(localized: "간편 인증, 인증서, 소셜 로그인, QR 코드로 로그인할 때 이용하세요."))
                    }
                    directSteps(prominent: false)
                }
            } else { skipButton }
        }
    }
}

/// 두 입력 화면이 함께 쓰는 규칙: 자동 고침 끔, 앱이 앞에 없으면 덮음(칸을 떼지 않아 초점과 글자가 남는다).
private struct SiteLoginFieldRules: ViewModifier {
    let covered: Bool
    let disabled: Bool
    func body(content: Content) -> some View {
        content
            .autocorrectionDisabled()
            .disabled(disabled)
            .privacySensitive()
            .overlay {
                if covered { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).fill(CE.surface).accessibilityHidden(true) }
            }
    }
}

// MARK: 서버가 기능을 껐을 때

/// 카드는 왔지만 서버가 기능을 껐다(IAMCEO_SITE_LOGIN=0): 로그인할 길이 없으므로 안 한다고 답하는 것만 둔다. 메모 칸은 두지 않는다(비밀번호를 적기 쉽다).
private struct SiteLoginManualPanel: View {
    @Environment(AppStore.self) private var store
    let decision: Decision
    let card: DecisionSiteLogin
    let lockReason: String?
    @State private var sent: String?
    @State private var error: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            SiteLoginHeader(title: String(localized: "\(card.domain) 로그인"), card: card, host: card.host, domain: card.domain, newSite: card.newSite)
            if let error { ErrorLine(text: error) }
            else if let note = decision.reopenNote, !note.isEmpty { SiteLoginLineView(line: .init(tone: .warning, text: note)) }
            SiteLoginNote(text: String(localized: "지금은 이 Mac에서 사이트에 로그인할 수 없어요."))
            SiteLoginButton(title: String(localized: "로그인하지 않기"), busy: sent == "skip") { answer("skip") }
            if let lockReason { SiteLoginNote(text: lockReason) }
        }
        .disabled(sent != nil || lockReason != nil || store.isArchive)
        .frame(maxWidth: isMac && !CE.macClean ? 420 : .infinity, alignment: .leading)
    }
    private func answer(_ choice: String) {
        guard sent == nil else { return }
        sent = choice; error = nil
        Task {
            // 확인하느라 브라우저를 여는 동안 답이 늦다.
            let ok = await store.answerDecision(decision, choice: choice, note: nil, timeout: 60)
            sent = nil
            if !ok { error = store.errorMessage ?? SiteLoginText.offline }
        }
    }
}

/// 견본에서 화면 보기나 '다른 방법'을 바로 연다(사진용).
enum SiteLoginPreview {
    static var opensOthers: Bool {
        #if DEBUG
        LaunchOptions.arguments.contains("--site-login-others")
        #else
        false
        #endif
    }
    static var opensBrowser: Bool {
        #if DEBUG
        LaunchOptions.arguments.contains("--site-login-browser")
        #else
        false
        #endif
    }
}
