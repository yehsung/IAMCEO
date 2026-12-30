import SwiftUI

// 0.5.0 설정 › 일반의 '웹 일에 쓸 브라우저'. 서버에 하나이고 모든 프로젝트가 함께 쓴다.
// Chrome·Edge·Whale 을 이름으로 두지 않는 까닭: Chrome 136 부터 평소 쓰는 프로필은 밖에서 조종할 수 없고, 붙을 때마다 그 컴퓨터에서 허용을 눌러야 한다.
// 쓰고 싶으면 '직접 정하기'에 적는다.

enum WebBrowserText {
    static var title: String { String(localized: "웹 일에 쓸 브라우저") }
    static var note: String { String(localized: "모든 프로젝트에 적용돼요. 바꾸면 일하는 팀장은 하던 일을 마친 뒤부터 새 브라우저를 써요.") }
    static var own: String { String(localized: "IAMCEO 브라우저") }
    static var ownDetail: String { String(localized: "따로 설치할 필요가 없어요. 로그인 정보는 평소 쓰는 브라우저와 따로 보관해요.") }
    static var asideDetail: String { String(localized: "이미 로그인된 사이트를 그대로 써요. 비밀번호가 저장되는지는 Aside 설정에 따라 달라요.") }
    static var asideAbsent: String { String(localized: "Mac에 Aside를 설치하면 고를 수 있어요.") }
    static var asideMissing: String { String(localized: "Mac에서 Aside를 찾지 못했어요. Aside를 다시 설치하거나 IAMCEO 브라우저로 바꿔 주세요.") }
    static var custom: String { String(localized: "직접 정하기") }
    static var customDetail: String { String(localized: "로그인은 Mac에서 직접 해야 해요.") }
    static var name: String { String(localized: "브라우저 이름") }
    static var namePlaceholder: String { String(localized: "예: Claude in Chrome") }
    static var nameNote: String { String(localized: "팀에게 이 이름을 그대로 알려 줘요. 팀이 쓸 수 있게 Mac에 미리 준비해 두세요.") }
    static var nameInvalid: String { String(localized: "40자까지 한 줄로 적어 주세요. ` { } [ ] < > 는 쓸 수 없어요") }
    static var switchToOwn: String { String(localized: "IAMCEO 브라우저로 바꾸기") }
    static var switchConfirm: String { String(localized: "IAMCEO 브라우저로 바꿀까요?") }
    static var switchDetail: String { String(localized: "모든 프로젝트에 적용돼요. 처음 쓰면 전용 브라우저(약 200MB)를 받고, Aside에 로그인해 둔 사이트도 다시 로그인해야 해요.") }
    static var logins: String { String(localized: "로그인된 사이트") }
    static var loginsNote: String { String(localized: "IAMCEO 브라우저에 저장된 로그인 정보예요. 모든 프로젝트에서 함께 써요.") }
    static var clear: String { String(localized: "모두 지우기") }
    static var clearConfirm: String { String(localized: "IAMCEO 브라우저의 로그인 정보를 모두 지울까요?") }
    static var clearDetail: String { String(localized: "다음에 쓸 때 다시 로그인해야 해요. 평소 쓰는 브라우저의 로그인 정보는 그대로예요.") }
    static var cleared: String { String(localized: "로그인 정보를 모두 지웠어요") }
}

/// 누르면 바로 저장한다(다른 설정의 저장 막대와 따로). 능력 값이 없는 서버면 그리지 않는다.
struct WebBrowserGroup: View {
    @Environment(AppStore.self) private var store
    let editable: Bool
    @State private var info: WebBrowserInfo?
    /// '직접 정하기'를 눌렀지만 아직 이름을 저장하지 않았다.
    @State private var naming = false
    @State private var name = ""
    @State private var saving = false
    @State private var loading = false
    @State private var askingClear = false
    @State private var error: String?
    @State private var cleared = false
    @FocusState private var nameFocused: Bool

    var body: some View {
        content.task(id: loadKey) { await load() }
    }
    /// 다른 기기에서 바꿨을 때도 다시 읽는다.
    private var loadKey: String {
        guard store.serverFeatures.webBrowserChoice, let api = store.api else { return "" }
        return "\(ObjectIdentifier(api).hashValue)|\(store.webBrowser)"
    }

    private var savedName: String { if case .custom(let name) = store.webBrowser { name } else { "" } }
    private var selection: String {
        if naming { return "custom" }
        return switch store.webBrowser {
        case .own: "own"
        case .aside: "aside"
        case .custom: "custom"
        case .unknown: ""
        }
    }
    private var asideInstalled: Bool { info?.aside == true }
    /// 읽어 본 뒤에만 없다고 말한다.
    private var asideMissing: Bool { store.webBrowser == .aside && info?.aside == false }
    private var options: [SettingsChoiceTiles.Option] {
        [.init(id: "own", title: WebBrowserText.own, detail: WebBrowserText.ownDetail, badge: String(localized: "추천")),
         .init(id: "aside", title: "Aside", detail: info?.aside == false ? WebBrowserText.asideAbsent : WebBrowserText.asideDetail,
               enabled: asideInstalled || store.webBrowser == .aside),
         .init(id: "custom", title: WebBrowserText.custom, detail: WebBrowserText.customDetail)]
    }

    @ViewBuilder private var content: some View {
        if store.serverFeatures.webBrowserChoice {
            SettingsGroup(WebBrowserText.title, footnote: error ?? (cleared ? WebBrowserText.cleared : WebBrowserText.note), footnoteTone: error == nil ? CE.ink2 : CE.danger, accessory: {
                SettingsRefreshButton(label: String(localized: "브라우저 설정 다시 확인"), busy: loading) { Task { await load() } }.disabled(loading || saving)
            }) {
                rows.disabled(!editable || saving)
            }
            .layoutProbe("web-browser.group")
        }
    }

    private var rows: some View {
        VStack(alignment: .leading, spacing: 0) {
            // 설명이 길어 한 줄에 하나씩 둔다. Mac 에서 셋을 나란히 두면 'IAMCEO 브라우저'가 '추천' 옆에서 잘린다.
            SettingsChoiceTiles(options: options, selection: selection, label: WebBrowserText.title, stacked: true) { pick($0) }
                .padding(.vertical, 12)
            if asideMissing {
                RowDivider(inset: 0)
                SettingsRow("Aside", hint: WebBrowserText.asideMissing, hintTone: CE.attention, stacksOnPhone: true) {
                    Button(WebBrowserText.switchToOwn) { save(.own) }.ceSecondaryButton().controlSize(.small).fixedSize()
                }
            }
            if selection == "custom" {
                RowDivider(inset: 0)
                nameRow
            }
            if info?.logins == true {
                RowDivider(inset: 0)
                SettingsRow(WebBrowserText.logins, hint: WebBrowserText.loginsNote, hintBelowOnPhone: true) {
                    Button(WebBrowserText.clear) { askingClear = true }.ceSecondaryButton().controlSize(.small).fixedSize()
                        .confirmationDialog(WebBrowserText.clearConfirm, isPresented: $askingClear, titleVisibility: .visible) {
                            Button(WebBrowserText.clear, role: .destructive) { clear() }
                            Button("취소", role: .cancel) {}
                        } message: { Text(WebBrowserText.clearDetail) }
                }
            }
        }
    }

    private var nameRow: some View {
        let next = WebBrowserChoice.savedName(name), invalid = !name.isEmpty && next == nil
        return SettingsRow(WebBrowserText.name, hint: invalid ? WebBrowserText.nameInvalid : WebBrowserText.nameNote, hintTone: invalid ? CE.danger : CE.ink2, stacksOnPhone: true) {
            HStack(spacing: 8) {
                TextField(WebBrowserText.name, text: $name, prompt: Text(WebBrowserText.namePlaceholder).foregroundStyle(CE.ink3))
                    .labelsHidden().font(SetupFont.input).autocorrectionDisabled().submitLabel(.done)
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .focused($nameFocused)
                    .onSubmit { saveName(next) }
                    .frame(maxWidth: isMac ? 200 : .infinity)
                    .settingsWell(focused: nameFocused)
                if next != savedName, !name.isEmpty || naming {
                    Button("저장") { saveName(next) }.ceSecondaryButton().controlSize(.small).fixedSize().disabled(next == nil)
                }
            }
        }
        // 다른 기기에서 바뀌었으면 고치던 것이 없을 때만 따라간다.
        .onChange(of: savedName, initial: true) { old, new in if name == old || name.isEmpty { name = new } }
        .onAppear { if naming { nameFocused = true } }
        .layoutProbe("web-browser.name")
    }

    private func pick(_ id: String) {
        error = nil; cleared = false
        switch id {
        case "own": naming = false; if store.webBrowser != .own { save(.own) }
        case "aside": naming = false; if store.webBrowser != .aside, asideInstalled { save(.aside) }
        case "custom" where savedName.isEmpty: naming = true
        default: break
        }
    }
    private func saveName(_ next: String?) {
        guard let next, next != savedName else { return }
        save(.custom(next))
    }
    private func save(_ choice: WebBrowserChoice) {
        guard !saving else { return }
        saving = true; error = nil; cleared = false
        Task {
            error = await store.saveWebBrowser(choice)
            saving = false
            if error == nil { naming = false; nameFocused = false } else { await load(keepsError: true) }
        }
    }
    private func clear() {
        guard !saving, let api = store.api else { return }
        saving = true; error = nil; cleared = false
        Task {
            do { info = try await api.clearSiteLogins(); cleared = true }
            catch { self.error = (error as? APIError).map { friendlyError($0.message, code: $0.code) } ?? SiteLoginText.offline }
            saving = false
        }
    }
    private func load(keepsError: Bool = false) async {
        guard store.serverFeatures.webBrowserChoice, let api = store.api else { info = nil; return }
        loading = true
        defer { loading = false }
        do { info = try await api.webBrowser(); if !keepsError { error = nil } }
        catch { if !Task.isCancelled, !keepsError { self.error = friendlyLoadError(error, what: "브라우저 설정", verb: "확인하지") } }
    }
}
