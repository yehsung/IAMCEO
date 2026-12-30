import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

private struct SetupBrand: View {
    var body: some View {
        HStack(spacing: 8) {
            BrandMark(size: 20)
            Text("IAMCEO").font(SetupFont.brand).tracking(0.8).foregroundStyle(CE.ink2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("IAMCEO")
    }
}

#if os(macOS)
/// 앞세울 단추만 채운다. 주소를 적는 동안 바뀌어도 같은 단추로 남아 커서와 화면 읽기의 자리가 끊기지 않는다.
private struct LeadingButtonStyle: ViewModifier {
    let leads: Bool
    func body(content: Content) -> some View {
        content.buttonStyle(Style(leads: leads))
    }
    private struct Style: ButtonStyle {
        let leads: Bool
        @ViewBuilder func makeBody(configuration: Configuration) -> some View {
            if leads { CEFilledButtonStyle().makeBody(configuration: configuration) } else { CEQuietButtonStyle().makeBody(configuration: configuration) }
        }
    }
}
#endif

/// The command chip on the connection screen: brightens under the pointer, gives a little when pressed.
private struct CopyChipStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { ChipBody(configuration: configuration) }
    private struct ChipBody: View {
        let configuration: ButtonStyleConfiguration
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        @State private var hovering = false
        var body: some View {
            configuration.label
                .brightness(hovering ? 0.05 : 0)
                .scaleEffect(configuration.isPressed && !(isMac && reduceMotion) ? 0.97 : 1)
                .animation(.spring(response: 0.3, dampingFraction: 0.6), value: configuration.isPressed)
                .onHover { hovering = $0 }
        }
    }
}

/// web `.glass--thick` with the setup panel tint (rgb(14 10 32 / .66)): radius 30, a 1.5pt rim and the deep
/// two-layer shadow (`0 44px 100px -34px` dark .9, `0 34px 90px -44px` violet .42), cut out of the card so the
/// see-through inside stays clear. Reduce Transparency: the solid plate.
private struct ThickCardSurface: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(30), style: .continuous)
        if CE.borderless {
            // 깔끔: 상자 없이 흰 바탕에 바로 놓는다.
            content
        } else if !CE.isStandard {
            content.background { ThemedCardSurface(shape: shape, floating: true) }
        } else if reduceTransparency {
            content.background(CE.plateRaisedSolid, in: shape).overlay { shape.strokeBorder(CE.lineStrong) }
        } else {
            content
                .background { CardGlassFill(shape: shape, tint: 0.66) }
                .overlay { CardRim(shape: shape, width: 1.5) }
                .background {
                    ZStack {
                        shape.inset(by: 34).fill(Color(red: 4 / 255, green: 2 / 255, blue: 14 / 255).opacity(0.9)).offset(y: 44).blur(radius: 50)
                        shape.inset(by: 44).fill(CE.violet.opacity(0.42)).offset(y: 34).blur(radius: 45)
                    }
                    .overlay { shape.fill(Color.black).blendMode(.destinationOut) }
                    .compositingGroup()
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
        }
    }
}

// MARK: - Connection (full window until a daemon is connected)

/// First screen without a connection (web Setup): one centred glass card. Never shows sample-like data.
struct ConnectionView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.appSession) private var appSession
    @State private var revealCode = false
    #if os(iOS)
    /// iPhone: manual address + code entry is a fallback behind the QR flow.
    @State private var showManual = false
    #endif
    @State private var copiedCommand = false
    @State private var copyTick = 0
    @FocusState private var focus: Field?
    #if os(macOS)
    @State private var localHost = LocalHostService()
    @State private var localStartError: String?
    /// 종료 코드·버전·경로 같은 기술 정보. 접어 둔다.
    @State private var localStartDetail: String?
    /// 서버는 켜졌는데 이어서 한 연결이 되지 않았다. 까닭은 연결 쪽의 글이 말한다.
    @State private var startedButNotConnected = false
    /// '다른 방법으로 연결'을 접고 편 상태.
    @State private var otherWays = ConnectionFold()
    #endif

    private enum Field: Hashable { case endpoint, code }
    @State private var useQR = false

    private var restoringConnection: Bool {
        store.restoredCredentials && !useQR
    }

    /// Prints the server's addresses and access code on the server computer. A server running from the app bundle
    /// is not on PATH, so the chip names the app's own executable then (ServerAccessCommand).
    private var accessCommand: String {
        ServerAccessCommand.command(serverCLI: store.isDemo ? nil : store.serverCLI(for: settingsTrim(store.endpoint)), serviceProgram: serviceProgram)
    }
    /// macOS: ProgramArguments of this Mac's registered service, read when the screen appears.
    @State private var serviceProgram: [String]?

    private var connecting: Bool { store.isPairing || store.connectionStatus == .connecting }
    private var localHostBusy: Bool {
        #if os(macOS)
        localHost.isStarting
        #else
        false
        #endif
    }
    /// Access codes are ASCII. A Korean IME left on is the usual cause of a code that never matches.
    private var codeHasNonASCII: Bool { store.accessCode.unicodeScalars.contains { !$0.isASCII } }
    private var canConnect: Bool {
        !connecting && !localHostBusy && !codeHasNonASCII
            && !settingsTrim(store.endpoint).isEmpty && !settingsTrim(store.accessCode).isEmpty
    }
    private var connectionError: String? {
        guard !connecting, let raw = store.errorMessage, !raw.isEmpty else { return nil }
        #if os(macOS)
        // '이 Mac에서 시작'을 누른 뒤에는 그 결과만 말한다. 앞선 연결의 오류가 '준비하는 중'이나 새 오류와 나란히 남지 않게.
        if localHost.isStarting || localStartError != nil { return nil }
        // 링크로는 이 Mac 을 연결할 수 없다. 펴 둔 칸을 쓰라고 말한다.
        if store.rawErrorMessage == PairingLink.phoneOnlyMessage {
            return String(localized: "iPhone을 연결하는 링크입니다. Mac에서는 서버 주소와 접속 코드로 연결해 주세요.")
        }
        #endif
        return friendlyConnectionError(raw)
    }
    private var endpointHint: String? {
        #if os(macOS)
        nil
        #else
        String(localized: "Mac의 Tailscale 주소(100.x 또는 HTTPS)입니다. iPhone의 127.0.0.1은 Mac이 아닙니다.")
        #endif
    }

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                card
                    // 저장한 접속 코드를 읽는 짧은 사이에는 연결 카드를 띄우지 않는다(이미 연결한 기기에서 카드가 깜빡이지 않게).
                    .opacity(store.credentialRestore == .reading ? 0 : 1)
                    .disabled(store.credentialRestore == .reading)
                    .accessibilityHidden(store.credentialRestore == .reading)
                    .frame(maxWidth: 420)
                    .padding(.horizontal, CESpace.l)
                    .padding(.vertical, CE.macClean ? 12 : isMac ? 36 : CESpace.xxl)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            #if os(iOS)
            .scrollDismissesKeyboard(.interactively)
            #endif
        }
        .background { if !CE.borderless { localLight } }
        #if os(macOS)
        .onAppear {
            if !store.isDemo { serviceProgram = Self.readServiceProgram() }
            otherWays.note(foldReason)
            // 방금 편 칸은 한 번 그려진 뒤에야 커서를 받는다.
            Task { @MainActor in focusFirstField() }
        }
        .onChange(of: foldReason) { _, reason in withAnimation(CEMotion.fold) { otherWays.note(reason) } }
        .onChange(of: store.credentialRestore) { _, _ in focusFirstField() }
        .modifier(SettingsTitleBand())
        #endif
    }

    #if os(macOS)
    private func focusFirstField() {
        guard otherWays.open, !connecting, !store.credentialRestore.isPending, store.accessCode.isEmpty else { return }
        // 이 Mac 의 주소는 처음부터 적혀 있는 값이다. 다른 Mac 에 연결하려면 주소부터 바꾼다.
        focus = store.endpoint.isEmpty || endpointIsThisMac ? .endpoint : .code
    }

    private var endpointIsThisMac: Bool { AppStore.serverIsThisMac(endpoint: store.endpoint, onMac: true) }
    /// 접어 둔 쪽이 답인 까닭. 없으면 '이 Mac에서 시작'만 보인다.
    private var foldReason: ConnectionFold.Reason? {
        ConnectionFold.reason(thisMac: endpointIsThisMac, startFailed: localStartError != nil || startedButNotConnected, rawError: store.rawErrorMessage)
    }
    /// 다른 Mac 에 연결하는 중에는 '이 Mac에서 시작'을 채운 단추로 권하지 않는다(누르면 이 Mac 에 서버가 새로 생긴다).
    private var startLeads: Bool { !otherWays.open || endpointIsThisMac || settingsTrim(store.endpoint).isEmpty }

    private func toggleOtherWays() {
        withAnimation(CEMotion.fold) { otherWays.toggle() }
        // 펴면 글을 바로 넣을 수 있게 첫 칸으로, 접으면 없어진 칸에 커서를 남기지 않는다.
        if otherWays.open { Task { @MainActor in focusFirstField() } } else { focus = nil }
    }

    /// Reads only; never loads or changes the service.
    private static func readServiceProgram() -> [String]? {
        guard let data = try? Data(contentsOf: LocalHostService.servicePlistURL),
              let plist = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any],
              plist["Label"] as? String == "com.iamceo.server" else { return nil }
        return plist["ProgramArguments"] as? [String]
    }
    #endif

    /// Web Setup LocalLight: violet glow above the card, orchid low right.
    private var localLight: some View {
        GeometryReader { geo in
            let width = min(1000, geo.size.width * 1.5)
            ZStack {
                Rectangle()
                    .fill(EllipticalGradient(colors: [CE.violet.opacity(0.36), CE.violet.opacity(0.12), .clear]))
                    .frame(width: width, height: width * 0.6)
                    .position(x: geo.size.width * 0.5, y: geo.size.height * 0.24)
                Rectangle()
                    .fill(EllipticalGradient(colors: [CE.orchid.opacity(0.22), CE.orchid.opacity(0.07), .clear]))
                    .frame(width: width * 0.8, height: width * 0.48)
                    .position(x: geo.size.width * 0.72, y: geo.size.height * 0.88)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// web .su-code: a thick glass card (radius 30, tint .66), every child 12 apart.
    private var card: some View {
        let centered = CE.macClean
        return VStack(alignment: centered ? .center : .leading, spacing: 12) {
            if centered { BrandMark(size: 64).padding(.bottom, 4) } else { SetupBrand() }
            Text(isMac ? "AI 팀에 연결" : "Mac과 연결").font(SetupFont.title).tracking(isMac ? -0.5 : 0).foregroundStyle(CE.ink)
                .ceLineHeight(24, 1.3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2)
                .accessibilityAddTraits(.isHeader)
            Text("한 번 연결하면 다음부터는 자동으로 연결합니다.")
                .font(SetupFont.lead).foregroundStyle(CE.ink2)
                .ceLineHeight(14.5, 1.55)
                .multilineTextAlignment(centered ? .center : .leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, centered ? 12 : 6)
            credentialNotice
            #if os(iOS)
            if restoringConnection {
                if connecting {
                    ProgressView("연결 중")
                } else {
                    connectionFailure
                    Button("다시 시도") { connect() }.ceProminentButton().disabled(!canConnect)
                    Button("QR로 다시 연결") { useQR = true }.ceSecondaryButton()
                }
            } else {
                PhonePairingSection()
                if store.errorMessage != nil { connectionFailure }
            }
            Button { withAnimation(.snappy) { showManual.toggle() } } label: {
                HStack(spacing: 5) {
                    Text("주소와 접속 코드를 직접 입력")
                    Image(systemName: showManual ? "chevron.up" : "chevron.down").font(.ceSystem(size: 10, weight: .semibold))
                }
                .font(CEFont.meta.weight(.medium)).foregroundStyle(CE.ink2)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if showManual { manualFields }
            if !store.isDemo && !connecting {
                orDivider
                Button { appSession?.browseSample() } label: {
                    Text("샘플로 둘러보기")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .ceSecondaryButton()
                .accessibilityLabel("샘플로 둘러보기")
                Text("Mac 없이 화면을 둘러봅니다. 예시 데이터이며, 보내기·결재 같은 변경은 이 기기 안에서만 반영됩니다.")
                    .font(CEFont.meta).foregroundStyle(CE.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            #else
            localStart
            // 접힌 칸 안에만 두면 자동 연결이 실패해도 까닭이 보이지 않는다.
            if connecting {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("연결하는 중").font(CEFont.note).foregroundStyle(CE.ink2)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .combine)
            } else if let connectionError { SetupError(connectionError) }
            otherWaysSection
            #endif
            #if os(iOS)
            foot
            HStack(alignment: .center, spacing: 12) {
                Link("개인정보 처리방침", destination: URL(string: "https://github.com/yehsung/IAMCEO/blob/main/PRIVACY.md")!)
                    .font(CEFont.meta).foregroundStyle(CE.ink3)
                Spacer(minLength: 0)
                // W(0.2.5, 리뷰 lang-1): iPhone 은 연결 전에 설정에 들어갈 길이 없다. 앱 화면 언어를 여기서도 바꾼다.
                AppLanguageQuickMenu(settings: AppLanguageSettings.shared)
            }
            AppLanguageRelaunchNote(settings: AppLanguageSettings.shared)
            #endif
        }
        .padding(.horizontal, 22).padding(.top, 26).padding(.bottom, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
        // Mac 깔끔은 카드 없이 바탕에 바로 놓는다. 카드 안이라고 하면 밝게에서 입력칸이 바탕과 같은 색이 된다.
        .environment(\.ceInsideGlass, !CE.macClean)
        .modifier(ThickCardSurface())
    }

    /// 저장해 둔 접속 코드를 읽지 못하는 까닭. 기다리지 않고 아래에서 새로 연결해도 된다.
    @ViewBuilder private var credentialNotice: some View {
        switch store.credentialRestore {
        case .idle, .reading: EmptyView()
        case .slow:
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                ProgressView().controlSize(.small)
                Text(isMac ? "저장해 둔 접속 코드를 읽고 있습니다. 키체인 허용 창이 떠 있으면 답해 주세요." : "저장해 둔 접속 코드를 읽고 있습니다.")
                    .font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        case .refused:
            VStack(alignment: .leading, spacing: 8) {
                SetupError(String(localized: "키체인에서 접속 코드를 읽지 못했습니다. 다시 읽거나 아래에서 새로 연결해 주세요."))
                Button("다시 읽기") { store.restoreSavedCredentials() }.ceSecondaryButton()
            }
        }
    }

    private var connectionFailure: some View {
        ConnectionRecoveryNotice(rawError: store.rawErrorMessage ?? store.connectionIssue)
    }

    @ViewBuilder private var manualFields: some View {
        @Bindable var store = store
                SetupField(String(localized: "서버 주소"), hint: endpointHint) {
                    TextField("서버 주소", text: $store.endpoint, prompt: Text(isMac ? "http://127.0.0.1:7878" : "https://your-mac.tailnet.ts.net").foregroundStyle(CE.ink3))
                        .labelsHidden()
                        .accessibilityLabel("서버 주소")
                        .font(SetupFont.input)
                        .focused($focus, equals: .endpoint)
                        .onSubmit { focus = .code }
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .textContentType(.URL)
                        #endif
                        .ceField(focused: focus == .endpoint)
                }
                SetupField(String(localized: "접속 코드")) {
                    HStack(spacing: 6) {
                        // web .t-code: the code itself in the code face; the placeholder stays in the text face.
                        Group {
                            if revealCode {
                                TextField("접속 코드", text: $store.accessCode, prompt: Text("서버 컴퓨터의 접속 코드").font(SetupFont.input).foregroundStyle(CE.ink3))
                            } else {
                                SecureField("접속 코드", text: $store.accessCode, prompt: Text("서버 컴퓨터의 접속 코드").font(SetupFont.input).foregroundStyle(CE.ink3))
                            }
                        }
                        .labelsHidden()
                        .accessibilityLabel("접속 코드")
                        .font(store.accessCode.isEmpty ? SetupFont.input : SetupFont.codeInput)
                        .focused($focus, equals: .code)
                        .onSubmit { connect() }
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        Button { revealCode.toggle() } label: {
                            Image(systemName: revealCode ? "eye.slash" : "eye")
                                .font(.ceSystem(size: 13, weight: .medium))
                                .frame(width: 28, height: 24)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(CE.ink2)
                        .help(revealCode ? "접속 코드 숨기기" : "접속 코드 보기")
                        .accessibilityLabel(revealCode ? "접속 코드 숨기기" : "접속 코드 보기")
                    }
                    .ceField(focused: focus == .code)
                }
                if codeHasNonASCII {
                    SetupError(String(localized: "접속 코드는 영문·숫자로 되어 있습니다. 한글 입력 상태인지 확인해 주세요."))
                } else if !isMac, let connectionError {
                    SetupError(connectionError)
                }
                // web .su-submit: .gbtn--primary .gbtn--l, 52 tall, full width.
                Button { connect() } label: {
                    HStack(spacing: 7) {
                        if connecting { CEButtonSpinner().controlSize(.small) }
                        Text(connecting ? "연결하는 중" : "연결하기")
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, isMac ? 0 : 5)
                }
                #if os(macOS)
                // 채운 단추는 하나만: '이 Mac에서 시작'이 앞설 때는 조용한 단추다. 꺼진 조용한 단추는 면이 없어 글로만 보이므로, 꺼져 있을 때는 늘 면이 있는 쪽을 쓴다.
                .modifier(LeadingButtonStyle(leads: !startLeads || !canConnect))
                .keyboardShortcut(!startLeads && focus == nil ? KeyboardShortcut.defaultAction : nil)
                #else
                .ceProminentButton()
                #endif
                .controlSize(.large)
                .disabled(!canConnect)
                .padding(.top, 4)
    }

    #if os(iOS)
    private var orDivider: some View {
        HStack(spacing: 10) {
            Rectangle().fill(CE.line).frame(height: 1)
            Text("또는").font(CEFont.meta).foregroundStyle(CE.ink3)
            Rectangle().fill(CE.line).frame(height: 1)
        }
        .padding(.vertical, 2)
        .accessibilityHidden(true)
    }
    #endif

    #if os(macOS)
    /// 0.5.0: 처음 쓰는 사람은 '이 Mac에서 시작'만 누르면 된다. 다른 Mac 에 연결하는 칸과 접속 코드를 찾는 명령은 여기에 접어 둔다.
    private var otherWaysSection: some View {
        VStack(spacing: 14) {
            Button { toggleOtherWays() } label: {
                HStack(spacing: 6) {
                    Text("다른 방법으로 연결")
                    Image(systemName: otherWays.open ? "chevron.up" : "chevron.down").font(.ceSystem(size: 10, weight: .semibold)).accessibilityHidden(true)
                }
            }
            .ceGhostButton().controlSize(.small)
            .help("다른 Mac의 서버에 주소와 접속 코드로 연결합니다")
            .accessibilityValue(otherWays.open ? "펼침" : "접힘")
            if otherWays.open {
                VStack(alignment: .leading, spacing: 12) {
                    Text("다른 컴퓨터의 서버에 연결").font(SetupFont.caption).foregroundStyle(CE.ink)
                        .accessibilityAddTraits(.isHeader)
                    manualFields
                    foot
                }
                .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 10)
    }

    private var localStart: some View {
        VStack(spacing: 8) {
            startButton
                .modifier(LeadingButtonStyle(leads: startLeads))
                // 주소나 코드를 적는 중의 Return 은 '연결하기'다. 이 Mac 에 서버를 새로 만들지 않는다.
                .keyboardShortcut(startLeads && focus == nil ? KeyboardShortcut.defaultAction : nil)
                .controlSize(.large)
                .disabled(localHost.isStarting || connecting)
            Text(localHost.isStarting && !localHost.statusText.isEmpty ? localHost.statusText : String(localized: "이 Mac의 서버를 찾아 바로 연결합니다. 없으면 새로 준비합니다."))
                .font(SetupFont.hint).foregroundStyle(CE.ink2)
                .lineSpacing(SetupFont.hintLeading)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
            if let localStartError {
                VStack(alignment: .leading, spacing: 8) {
                    SetupError(localStartError)
                    if let localStartDetail, !localStartDetail.isEmpty {
                        DisclosureGroup("자세히") {
                            Text(localStartDetail).font(CEFont.mono).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .font(SetupFont.hint).foregroundStyle(CE.ink2)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 4)
            }
        }
    }

    private var startButton: some View {
        Button { startLocal() } label: {
            HStack(spacing: 7) {
                if localHost.isStarting {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "desktopcomputer").font(.ceSystem(size: 14, weight: .semibold))
                }
                Text(localHost.isStarting ? "준비하는 중" : "이 Mac에서 시작")
            }
            .frame(maxWidth: .infinity)
        }
    }

    /// Same flow as before the redesign: explicit start, then connect with the local config's code.
    private func startLocal() {
        otherWays.retry()
        Task {
            localStartError = nil
            localStartDetail = nil
            startedButNotConnected = false
            do {
                let connection = try await localHost.start()
                store.endpoint = connection.url.absoluteString
                store.accessCode = connection.accessCode
                await store.connect()
                startedButNotConnected = store.connectionStatus == .failed
            } catch {
                localStartError = friendlyLoadError(error, what: "이 Mac의 연결", verb: "준비하지")
                localStartDetail = (error as? LocalHostError)?.detail
            }
        }
    }
    #endif

    /// Web `.su-foot`: where the code comes from, with the command as a chip so it never breaks in half.
    private var foot: some View {
        // iPhone 은 이 화면의 다른 글처럼 왼쪽에서 시작한다.
        VStack(alignment: isMac ? .center : .leading, spacing: 8) {
            Text("주소와 접속 코드는 서버 컴퓨터에서 확인합니다.")
                .font(SetupFont.hint).foregroundStyle(CE.ink2)
                .lineSpacing(SetupFont.hintLeading)
                .multilineTextAlignment(isMac ? .center : .leading)
                .fixedSize(horizontal: false, vertical: true)
            // Mac 깔끔: 긴 명령은 가운데를 줄이지 않고 줄을 바꿔 전체를 보인다.
            let wraps = CE.macClean && ServerAccessCommand.isLong(accessCommand)
            let chip = RoundedRectangle(cornerRadius: wraps ? CERadius.control : 15, style: .continuous)
            Button { copyAccessCommand() } label: {
                HStack(spacing: wraps ? 10 : 7) {
                    Image(systemName: "terminal").font(.ceSystem(size: 10.5, weight: .semibold)).foregroundStyle(CE.ink2)
                    Text(accessCommand).font(SetupFont.code).foregroundStyle(CE.ink).lineLimit(wraps ? nil : 1)
                        .truncationMode(.middle).multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: wraps)
                        .frame(maxWidth: wraps ? .infinity : nil, alignment: .leading)
                    Text(copiedCommand ? "복사함" : "복사").font(CEFont.meta.weight(.semibold))
                        .foregroundStyle(copiedCommand ? CE.success : CE.accent)
                        .fixedSize()
                }
                .padding(.horizontal, wraps ? 14 : 12).padding(.vertical, wraps ? 9 : 0)
                .frame(minHeight: 30)
                .background { if wraps { chip.fill(CE.quietFill) } else { CECapsule().fill(CE.wash.opacity(0.08)) } }
                .overlay { CECapsule().strokeBorder(CE.setupRim(CE.line)) }
                .frame(minHeight: isMac ? nil : 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(CopyChipStyle())
            // The short command never breaks or shortens. The app's own path is long: it may shorten in the middle
            // to fit the card, and the copy is always the whole command.
            .fixedSize(horizontal: !ServerAccessCommand.isLong(accessCommand), vertical: true)
            .help(ServerAccessCommand.isLong(accessCommand)
                  ? "\(accessCommand)\n서버 컴퓨터의 터미널에서 실행하면 주소와 접속 코드를 보여 줍니다"
                  : "서버 컴퓨터의 터미널에서 실행하면 주소와 접속 코드를 보여 줍니다")
            .accessibilityLabel(ServerAccessCommand.isLong(accessCommand)
                                ? (copiedCommand ? "접속 코드 확인 명령 복사함" : "접속 코드 확인 명령 복사")
                                : (copiedCommand ? "iamceo open 명령 복사함" : "iamceo open 명령 복사"))
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
    }

    private func copyAccessCommand() {
        copyToPasteboard(accessCommand)
        copiedCommand = true
        copyTick += 1
        let tick = copyTick
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.6))
            if copyTick == tick { copiedCommand = false }
        }
    }

    private func connect() {
        guard canConnect else { return }
        #if os(macOS)
        otherWays.retry()
        localStartError = nil; localStartDetail = nil; startedButNotConnected = false
        #endif
        Task { await store.connect() }
    }

    /// The server's 401 text says nothing about what to do next.
    private func friendlyConnectionError(_ raw: String) -> String {
        if raw == "인증이 필요합니다" || ServerErrorText.matches(raw, code: "unauthorized") {
            // The chip under the card carries the exact command (the app's own path for an app install).
            return ServerAccessCommand.isLong(accessCommand)
                ? String(localized: "접속 코드가 맞지 않거나 바뀌었습니다. 서버 컴퓨터의 터미널에서 아래 명령으로 확인해 다시 넣어 주세요.")
                : String(localized: "접속 코드가 맞지 않거나 바뀌었습니다. 서버 컴퓨터에서 iamceo\u{00A0}open 으로 확인해 다시 넣어 주세요.")
        }
        return ConnectionRecovery.reason(raw)
    }
}
