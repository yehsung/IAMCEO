import SwiftUI

// 0.4.0: 비서로 옮겨 온 사람에게 보이는 두 카드. 문구와 조건은 State/SecretaryArrival.swift 에 있다.
// - 안내 카드(SecretaryIntroCard): 비서 대화 위에 서버마다 한 번. 어느 기기에서 닫아도 모두에서 사라진다.
// - 할 일 카드(SecretarySetupCard): 비서가 답할 수 없는 동안 입력칸 바로 위. 풀리면 저절로 사라진다. 글 보내기는 막지 않는다.
// 둘 다 떠 있는 판이라 입력칸과 같은 유리를 쓴다. iPhone 에서 글을 쓰는 동안에는 대화 자리를 내준다.

/// 카드 한 장의 틀: 입력칸과 같은 유리 판, 제목과 글과 단추.
private struct ArrivalCard<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .padding(.horizontal, isMac ? 18 : 16).padding(.vertical, isMac ? 16 : 14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassPanel(RoundedRectangle(cornerRadius: CERadius.r(18), style: .continuous))
            .accessibilityElement(children: .contain)
    }
}

private extension View {
    func arrivalText(_ color: Color = CE.ink2) -> some View {
        font(CEFont.note).foregroundStyle(color).lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
    }
    /// iPhone 에서 자판이 올라와 있는가. Mac 은 늘 false.
    @ViewBuilder func watchesKeyboard(_ up: Binding<Bool>) -> some View {
        #if os(iOS)
        onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in up.wrappedValue = true }
            .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in up.wrappedValue = false }
        #else
        self
        #endif
    }
    /// 쓴 적 없는 AI 로 바꾸기 전의 확인.
    func asksBeforeSwitching(_ cli: Binding<String?>, store: AppStore) -> some View {
        alert(cli.wrappedValue.map { String(localized: "비서를 \(providerName($0))로 바꿀까요?") } ?? "",
              isPresented: Binding(get: { cli.wrappedValue != nil }, set: { if !$0 { cli.wrappedValue = nil } }), presenting: cli.wrappedValue) { picked in
            Button("바꾸기") { Task { await store.changeSecretaryAI(to: picked) } }
            Button("취소", role: .cancel) {}
        } message: { Text(SecretarySetupText.consent($0)) }
    }
}

#if os(iOS)
/// 내용의 높이만큼 차지하되 `limit` 을 넘지 않는다. 안의 ScrollView 는 넘칠 때만 움직인다.
private struct HeightCap: Layout {
    let limit: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideal = subviews.first?.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil)) ?? .zero
        return CGSize(width: proposal.width ?? ideal.width, height: min(ideal.height, limit))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}
#endif

struct SecretaryIntroCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var typing = false
    @State private var asking: String?

    var body: some View {
        // 바깥 틀은 늘 있고 안만 들고 난다(높이 0). 자판을 지켜보는 자리도 여기다.
        VStack(spacing: 0) {
            if store.showsSecretaryIntro, store.isSecretaryThread(router.chatTarget), !typing { card.padding(.vertical, 8) }
        }
        .watchesKeyboard($typing)
        .asksBeforeSwitching($asking, store: store)
        // 'Gemini로 바꾸기'를 보일지 알려면 서버가 계정을 읽어 봐야 한다.
        .task(id: store.showsSecretaryIntro) { if store.showsSecretaryIntro { await store.learnGeminiReadiness() } }
    }

    private var card: some View {
        ArrivalCard {
            #if os(iOS)
            // 큰 글자나 작은 iPhone 에서 카드가 대화를 다 밀어내면 단추가 빠른 답 아래로 들어간다. 글만 넘겨 보게 하고 단추는 늘 보인다.
            HeightCap(limit: UIScreen.main.bounds.height * 0.42 - 100) {
                ScrollView { words.frame(maxWidth: .infinity, alignment: .leading) }
                    .scrollBounceBehavior(.basedOnSize).scrollIndicatorsFlash(onAppear: true)
            }
            #else
            words
            #endif
            ChipFlow(spacing: 8, lineSpacing: isMac ? 8 : 0) {
                Button("알겠어요") { Task { await store.closeSecretaryIntro() } }.ceProminentButton()
                if store.serverSecretaryCharacters, let id = store.selectedProjectID {
                    Button("비서 모습 고르기") { router.secretaryCharacter = SecretaryCharacterSelection(projectID: id) }.ceSecondaryButton()
                }
                if store.directPM != nil {
                    Button(SecretaryText.pmDirect) { router.speakToPM() }.ceGhostButton().ceGhostLeadingInFlow()
                }
            }
            .controlSize(.small)
        }
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(SecretaryIntroText.title).font(CEFont.title).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
            Text(SecretaryIntroText.body).arrivalText(CE.ink)
            Text(SecretaryIntroText.kept).arrivalText()
            if let cli = store.projectSecretary?.cli {
                ChipFlow(spacing: 10, lineSpacing: 2) {
                    Text(SecretaryIntroText.ai(cli, several: store.projects.filter { !$0.isHq }.count > 1)).arrivalText()
                    if store.offersGeminiSecretary {
                        Button(SecretarySetupText.switchTo("gemini")) { asking = "gemini" }
                            .buttonStyle(.plain).font(CEFont.note.weight(.semibold)).foregroundStyle(CE.accent)
                            .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                            .disabled(!store.canWrite || store.changingSecretaryAI)
                    }
                }
            }
            if store.bootstrap?.secretaryIntroLeadRules == true {
                // 어느 파일에 옮겨 적으면 되는지는 점검표가 알려 준다.
                ChipFlow(spacing: 10, lineSpacing: 2) {
                    Text(SecretaryIntroText.leadRules).arrivalText()
                    Button("확인하기") { SettingsView.showRuntime(); router.showSettings = true }
                        .buttonStyle(.plain).font(CEFont.note.weight(.semibold)).foregroundStyle(CE.accent)
                        .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                }
            }
        }
    }
}

struct SecretarySetupCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @State private var typing = false
    @State private var asking: String?

    var body: some View {
        VStack(spacing: 0) {
            if let setup = store.secretarySetup, setup.blocks, store.isSecretaryThread(router.chatTarget) { card(setup) }
        }
        .watchesKeyboard($typing)
        .asksBeforeSwitching($asking, store: store)
    }

    private func card(_ setup: SecretarySetup) -> some View {
        let choices = store.secretaryAIChoices(setup)
        let changing = store.changingSecretaryAI
        return ArrivalCard {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Image(systemName: setup.state == .failed ? "exclamationmark.triangle.fill" : "person.crop.circle.badge.exclamationmark")
                        .foregroundStyle(setup.state == .failed ? CE.danger : CE.attention).accessibilityHidden(true)
                    Text(SecretarySetupText.title(setup)).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
                }
                .font(CEFont.rowTitle)
                if !typing { Text(SecretarySetupText.detail(setup)).arrivalText() }
            }
            if changing {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("비서를 부르는 중이에요").arrivalText()
                }
            } else if !typing {
                ChipFlow(spacing: 8, lineSpacing: isMac ? 8 : 0) {
                    first(setup)
                    if setup.state == .needsAI { switcher(choices.familiar, asksFor: []) }
                    else { switcher(choices.familiar + choices.fresh, asksFor: choices.fresh) }
                    // 앱 밖(Mac 의 터미널)에서 로그인하거나 설치했으면 서버가 다시 볼 때까지 몇 분 걸릴 수 있다. 기다리지 않게 한다.
                    if setup.state == .needsAI {
                        Button("지금 다시 해 보기") { Task { await store.changeSecretaryAI(to: setup.cli) } }.ceSecondaryButton().disabled(!store.canWrite)
                    }
                    if store.directPM != nil { Button(SecretaryText.pmDirect) { router.speakToPM() }.ceGhostButton().ceGhostLeadingInFlow() }
                }
                .controlSize(.small)
                if setup.state == .needsAI {
                    // 쓴 적 없는 AI: 어디로 가는지 단추 바로 옆에 적어 두고, 누르면 시작한다.
                    ForEach(choices.fresh, id: \.self) { cli in
                        ChipFlow(spacing: 10, lineSpacing: 2) {
                            Button(String(localized: "\(providerName(cli))로 시작")) { Task { await store.changeSecretaryAI(to: cli) } }
                                .ceSecondaryButton().controlSize(.small).disabled(!store.canWrite)
                            Text(SecretarySetupText.sends(cli)).arrivalText()
                        }
                    }
                }
            }
        }
    }

    /// 가장 먼저 할 일 하나: 로그인, 설치 확인, 다시 시도.
    @ViewBuilder private func first(_ setup: SecretarySetup) -> some View {
        if setup.state == .failed {
            Button("다시 시도") { Task { await store.changeSecretaryAI(to: setup.cli) } }.ceProminentButton().disabled(!store.canWrite)
        } else if setup.reason == .notInstalled {
            Button("실행 환경 보기") { SettingsView.showRuntime(); router.showSettings = true }.ceProminentButton()
        } else {
            Button("로그인") { store.cliAccounts.requestedLogin = CLILoginTarget(cli: setup.cli) }
                .ceProminentButton().disabled(store.connectionStatus != .connected)
        }
    }

    /// 다른 AI 로 바꾸기. 하나면 그 이름의 단추, 여럿이면 메뉴다. `asksFor` 는 바꾸기 전에 물어볼 AI.
    @ViewBuilder private func switcher(_ list: [String], asksFor: [String]) -> some View {
        let pick: (String) -> Void = { cli in
            if asksFor.contains(cli) { asking = cli } else { Task { await store.changeSecretaryAI(to: cli) } }
        }
        if list.count == 1, let cli = list.first {
            Button(SecretarySetupText.switchTo(cli)) { pick(cli) }.ceSecondaryButton().disabled(!store.canWrite)
        } else if !list.isEmpty {
            Menu("다른 AI로 바꾸기") {
                ForEach(list, id: \.self) { cli in Button(providerName(cli)) { pick(cli) } }
            }
            .menuStyle(.button).ceSecondaryButton().menuIndicator(.hidden).fixedSize().disabled(!store.canWrite)
        }
    }
}
