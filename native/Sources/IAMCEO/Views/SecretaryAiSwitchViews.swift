import SwiftUI

// 비서 AI 자동 전환의 화면: 전환 글 아래의 버튼, 'AI 사용 한도' 카드의 한 줄, 설정의 스위치. 정하고 움직이는 것은 서버다(Models/SecretaryAiSwitch.swift).

/// 전환 글과 한도 카드가 함께 쓰는 '돌아가기'. 한도가 아직 풀리지 않았으면 비서가 답하지 못하게 되므로 먼저 묻는다.
private struct SecretaryAiReturn: ViewModifier {
    @Environment(AppStore.self) private var store
    @Binding var asked: SecretaryAiSwitch?

    @MainActor static func press(_ ai: SecretaryAiSwitch, store: AppStore, ask: (SecretaryAiSwitch) -> Void) {
        if ai.stillLimited() { ask(ai) } else { Task { await store.pressAiSwitch(.goBack, episode: ai.episode) } }
    }

    func body(content: Content) -> some View {
        content.alert(asked.map { SecretaryAiSwitchText.confirmTitle($0.from) } ?? "", isPresented: Binding(get: { asked != nil }, set: { if !$0 { asked = nil } }), presenting: asked) { ai in
            Button("돌아가기") { Task { await store.pressAiSwitch(.goBack, episode: ai.episode) } }
            Button("취소", role: .cancel) {}
        } message: { ai in
            Text(SecretaryAiSwitchText.confirmBody(ai.resetsAt))
        }
    }
}

/// 전환 글(또는 어느 AI 로 답할지 묻는 글) 아래의 버튼. 그 상태가 끝나면 버튼만 사라지고 글은 남는다.
struct SecretaryAiMessageButtons: View {
    @Environment(AppStore.self) private var store
    let messageID: String
    @State private var asked: SecretaryAiSwitch?

    /// 이 글에 버튼을 붙일 상태.
    static func state(_ store: AppStore, messageID: String) -> SecretaryAiSwitch? {
        guard store.offersAiSwitchActions, let ai = store.secretaryAiSwitch, ai.messageId == messageID, [.asking, .switched].contains(ai.state) else { return nil }
        return ai
    }

    var body: some View {
        if let ai = Self.state(store, messageID: messageID) {
            TeamWrapLayout(spacing: 8, lineSpacing: isMac ? 8 : 0) {
                if ai.state == .asking {
                    ForEach(ai.choices, id: \.self) { cli in
                        pill(SecretaryAiSwitchText.answer(cli)) { press(.use, cli: cli, ai) }
                    }
                    pill(SecretaryAiSwitchText.wait) { press(.wait, ai) }
                } else if let to = ai.to {
                    pill(SecretaryAiSwitchText.goBack(ai.from)) { SecretaryAiReturn.press(ai, store: store) { asked = $0 } }
                    pill(SecretaryAiSwitchText.keep(to)) { press(.keep, ai) }
                }
            }
            .disabled(store.pressingAiSwitch || !store.canWrite)
            .modifier(SecretaryAiReturn(asked: $asked))
            .padding(.top, isMac ? 6 : 2).padding(.bottom, isMac ? 8 : 4)
            .layoutProbe("secretary.ai.buttons")
            #if DEBUG
            // 화면 견본: `--ai-switch-return` 은 돌아갈지 묻는 창을 띄운다.
            .onAppear { if store.isDemo, LaunchOptions.arguments.contains("--ai-switch-return"), ai.state == .switched { asked = ai } }
            #endif
        }
    }

    private func pill(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(SecretaryPillStyle())
    }
    private func press(_ action: SecretaryAiSwitchRequest.Action, cli: String? = nil, _ ai: SecretaryAiSwitch) {
        Task { await store.pressAiSwitch(action, cli: cli, episode: ai.episode) }
    }
}

/// 'AI 사용 한도' 카드에서 한도가 찬 AI 의 줄 아래: 비서가 지금 무엇으로 답하는지와 '바꾸기'. 풀리는 때는 바로 위의 줄에 있어 적지 않는다.
struct SecretaryAiLimitLine: View {
    @Environment(AppStore.self) private var store
    private let shows: (String) -> Bool
    @State private var asked: SecretaryAiSwitch?

    /// 이 AI 의 줄 아래.
    init(cli: String) { shows = { $0 == cli } }
    /// 카드의 맨 아래: 원래 AI 의 줄이 없을 때만 그린다.
    init(missingFrom rows: [HostLimitRow]) { shows = { from in !rows.contains { $0.cli == from } } }

    var body: some View {
        if let ai = store.secretaryAiSwitch, let to = ai.borrowed, shows(ai.from) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(ai.state == .returning ? SecretaryAiSwitchText.returning(ai.from) : SecretaryAiSwitchText.answering(to))
                    .foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                if ai.state == .switched, store.offersAiSwitchActions {
                    Menu {
                        Button(SecretaryAiSwitchText.goBack(ai.from)) { SecretaryAiReturn.press(ai, store: store) { asked = $0 } }
                        Button(SecretaryAiSwitchText.keep(to)) { Task { await store.pressAiSwitch(.keep, episode: ai.episode) } }
                    } label: {
                        Text("바꾸기").fontWeight(.medium).foregroundStyle(CE.accent)
                            .padding(.vertical, isMac ? 0 : 12).padding(.leading, 12).contentShape(Rectangle())
                            .padding(.vertical, isMac ? 0 : -12)
                    }
                    .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
                    .disabled(store.pressingAiSwitch || !store.canWrite)
                }
            }
            .font(isMac ? CEFont.meta : CEFont.secondary)
            .padding(.top, isMac ? 0 : 2).padding(.bottom, isMac ? 0 : 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .modifier(SecretaryAiReturn(asked: $asked))
            .layoutProbe("secretary.ai.limit")
        }
    }
}

/// 설정 › AI 모델의 '비서' 묶음. 이 칸을 모르는 서버면 그리지 않는다.
struct SecretaryAutoSwitchGroup: View {
    @Environment(AppStore.self) private var store
    @Binding var draft: SecretaryAutoSwitch?
    /// 서버에 저장된 값.
    let saved: SecretaryAutoSwitch?
    let enabled: Bool

    var body: some View {
        if store.serverFeatures.secretaryAutoSwitch, let saved {
            let on = draft?.on == true, others = store.hasOtherSecretaryAI
            SettingsGroup(String(localized: "비서")) {
                SettingsRow(SecretaryAiSwitchText.title, hint: SecretaryAiSwitchText.hint(saved: saved, on: on, others: others), hintBelowOnPhone: true) {
                    Toggle(SecretaryAiSwitchText.title, isOn: Binding(get: { draft?.on == true },
                                                                    set: { draft?.on = SecretaryAutoSwitch.edited($0, base: saved) }))
                        .labelsHidden().settingsSwitch()
                        // 옮겨 갈 AI 가 없으면 켤 수 없다. 이미 켜져 있으면 끌 수는 있다.
                        .disabled(!others && !on && saved.on != true)
                }
                // 저장이 한 번 더 누르는 단계라 확인 창 없이 여기서 알린다.
                if saved.on == true, !on, let warning = SecretaryAiSwitchText.offWarning(store.switchedSecretaries) {
                    Text(warning).font(SetupFont.hint).foregroundStyle(CE.attention).lineSpacing(SetupFont.hintLeading)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.bottom, 12)
                        .layoutProbe("settings.ai.switch.warning")
                }
            }
            .disabled(!enabled)
            .layoutProbe("settings.ai.switch")
        }
    }
}
