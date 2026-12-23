import SwiftUI

// MARK: - 0.3.4 비서 대화가 메인(iPhone)
//
// 대표(12-23): "비서와의 채팅창도 그냥 그게 메인이 되게끔 나머지들은 좀 숨겨놓고 원할때 언제든 접근가능하게". 비서 모드 프로젝트에서는
// 대화가 첫 탭이고(AppShell.secretaryPhone) 결재함·팀·자료가 아래 막대에 함께 있다. 이 파일은 대화 화면의 나머지 길이다:
// - SecretaryLeadingButton: 왼쪽 위. 네 탭에서는 메뉴, 메뉴에서 들어간 화면이면 비서 대화로 돌아가기.
// - SecretaryDrawer / SecretaryMenu: 왼쪽에서 밀려 나오는 메뉴. 맡긴 일·팀 소식·결정 기록·한눈에 보기·설정과 아잉이 바꾸기.
// - PendingDecisionsButton / PendingDecisionsSheet: 기다리는 결재를 그 자리에서 모아 답한다.

/// 화면 글자 한곳.
enum SecretaryHomeText {
    static var menu: String { String(localized: "메뉴") }
    static var backToSecretary: String { String(localized: "\(SecretaryCharacter.name)와의 대화로") }
    static var pendingTitle: String { String(localized: "기다리는 결재") }
    static var openInbox: String { String(localized: "결재함 전체 보기") }
    static func pending(_ count: Int) -> String { String(localized: "결재 \(count)") }
    static func inboxLine(_ count: Int) -> String { count > 0 ? String(localized: "기다리는 결재 \(count)건") : String(localized: "기다리는 결재 없음") }
    static var homeTitle: String { String(localized: "한눈에 보기") }
    static func requestLine(_ summary: OwnerRequestSummary?) -> String? {
        let open = max(0, summary?.open ?? 0), blocked = min(open, max(0, summary?.blocked ?? 0))
        if open == 0 { return nil }
        return blocked > 0 ? String(localized: "진행 중 \(open - blocked)건 · 막힘 \(blocked)건") : String(localized: "진행 중 \(open)건")
    }
}

#if os(iOS)
/// 머리의 둥근 단추(44). 글자가 있으면 알약으로 늘어난다.
struct SecretaryRoundButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 11)
            .frame(minWidth: 38, minHeight: 38)
            .liquidGlass(Capsule())
            .scaleEffect(configuration.isPressed ? 0.92 : 1)
            .animation(.spring(duration: 0.25, bounce: 0.3), value: configuration.isPressed)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
    }
}

/// 시트가 펼쳐져 나오는 자리(iOS 18+).
struct SheetSource: ViewModifier {
    let id: String
    let space: Namespace.ID
    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) { content.matchedTransitionSource(id: id, in: space) } else { content }
    }
}

/// 왼쪽 위 단추. 네 탭에서는 메뉴, 메뉴에서 들어간 화면(한눈에 보기·팀 소식·팀장 칸)에서는 비서 대화로 돌아가기.
struct SecretaryLeadingButton: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    let back: (() -> Void)?

    var body: some View {
        let look = back == nil && (store.navBadgeDanger(for: .home) || store.teamThreadsNeedLook(router: router, drafts: drafts))
        Button { if let back { back() } else { router.secretaryMenu = true } } label: {
            Image(systemName: back == nil ? "line.3.horizontal" : "chevron.left")
                .contentTransition(.symbolEffect(.replace))
                .overlay(alignment: .topTrailing) {
                    if look { Circle().fill(CE.danger).frame(width: 7, height: 7).offset(x: 6, y: -5) }
                }
        }
        .accessibilityLabel(back == nil ? SecretaryHomeText.menu : SecretaryHomeText.backToSecretary)
        .accessibilityValue(look ? String(localized: "확인할 것 있음") : "")
    }
}

/// 오른쪽 위 '결재 2'. 기다리는 결재가 있을 때만 있다.
struct PendingDecisionsButton: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        Button { router.pendingDecisions = true } label: {
            Text(SecretaryHomeText.pending(store.openDecisions.count)).font(.subheadline.weight(.semibold)).monospacedDigit()
                .contentTransition(.numericText()).foregroundStyle(CE.ink)
        }
        .accessibilityLabel(SecretaryHomeText.inboxLine(store.openDecisions.count))
        .accessibilityHint("모아서 바로 답합니다")
    }
}

/// 머리 자리(`height`)를 비우고 그 아래에 그린다. 시스템 내비 막대는 감춘다.
struct UnderSecretaryTop: ViewModifier {
    let height: CGFloat
    let driver: SecretaryTabDriver
    func body(content: Content) -> some View {
        content
            .ceBar(.top) { Color.clear.frame(height: height).allowsHitTesting(false).accessibilityHidden(true) }
            .modifier(SoftScrollEdges())
            .toolbar(.hidden, for: .navigationBar)
            .background { AmbientBackground() }
            .background { SecretaryTabLink(driver: driver).allowsHitTesting(false).accessibilityHidden(true) }
    }
}

/// 왼쪽 메뉴를 얼마나 열지. 손가락을 따라가는 셈만 따로 둔다(시험).
enum SecretaryDrawerMath {
    static func width(screen: CGFloat) -> CGFloat { min(320, (screen * 0.82).rounded()) }
    /// 손가락이 움직인 만큼. 열려 있던 정도(0 또는 1)에서 시작한다.
    static func progress(from start: CGFloat, moved: CGFloat, width: CGFloat) -> CGFloat {
        guard width > 0 else { return start }
        return min(1, max(0, start + moved / width))
    }
    /// 손을 뗐을 때 열릴지. `projected` 는 가던 빠르기로 더 갔을 자리까지의 움직임이다.
    static func opens(from start: CGFloat, projected: CGFloat, width: CGFloat) -> Bool {
        width > 0 && start + projected / width > 0.5
    }
}

/// 대표 12-23 "왼쪽 위 버튼 누르면 왼쪽에서 튀어나와야지": 메뉴는 누른 단추 쪽인 왼쪽에서 나온다. 화면 왼쪽 끝을 밀어도 열리고,
/// 왼쪽으로 밀거나 바깥을 누르면 닫힌다. 아래 막대까지 덮는다.
struct SecretaryDrawer: ViewModifier {
    @Environment(Router.self) private var router
    let driver: SecretaryTabDriver
    /// 메뉴에서 들어간 화면이면 돌아가기. 그때 왼쪽 끝을 밀면 메뉴 대신 돌아간다. 밀 때마다 지금 화면을 묻는다.
    let back: () -> (() -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// 0 닫힘, 1 열림.
    @State private var progress: CGFloat = 0
    /// 안에 든 것은 여는 동안에만 그린다.
    @State private var filled = false
    @State private var dragging = false
    @State private var screen: CGFloat = 0

    private var width: CGFloat { SecretaryDrawerMath.width(screen: screen) }

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(router.secretaryMenu)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { screen = $0 }
            .overlay(alignment: .leading) { panel }
            .onChange(of: router.secretaryMenu, initial: true) { _, open in settle(open) }
            .onAppear {
                driver.edgeMoved = { edge($0, ended: false) }
                driver.edgeEnded = { edge($0, ended: true) }
            }
            .onChange(of: canSwipeOpen, initial: true) { _, on in driver.edgeEnabled = on }
    }

    private func edge(_ moved: CGFloat, ended: Bool) {
        if let back = back() { if ended, moved > width / 3 { back() }; return }
        if ended { finish(SecretaryDrawerMath.opens(from: 0, projected: moved, width: width)); return }
        filled = true
        progress = SecretaryDrawerMath.progress(from: 0, moved: moved, width: width)
    }

    /// 팀장·자료 하나를 연 화면에서는 시스템의 뒤로 밀기가 이 자리를 쓴다.
    private var canSwipeOpen: Bool { !router.secretaryMenu && !router.secretaryDetailOpen }

    private var panel: some View {
        ZStack(alignment: .leading) {
            if filled {
                Color.black.ignoresSafeArea()
                    .opacity(0.5 * progress)
                    .contentShape(Rectangle())
                    .onTapGesture { router.secretaryMenu = false }
                    .accessibilityHidden(true)
                    .transition(.identity)
            }
            ZStack {
                if filled {
                    SecretaryMenu(lively: router.secretaryMenu) { action in
                        // 밀어서 닫는 손가락이 줄 위에서 떨어져도 누른 것이 아니다.
                        guard !dragging else { return }
                        router.secretaryMenu = false
                        action()
                    }
                    .transition(.identity)
                }
            }
            .frame(width: width)
            .frame(maxHeight: .infinity)
            .background {
                let shape = UnevenRoundedRectangle(bottomTrailingRadius: 26, topTrailingRadius: 26, style: .continuous)
                shape.fill(CE.bg).overlay { shape.fill(CE.palette.sidebar) }.ignoresSafeArea()
            }
            .offset(x: reduceMotion ? 0 : (progress - 1) * width)
            .opacity(reduceMotion ? progress : 1)
            .accessibilityAddTraits(.isModal)
            .accessibilityAction(.escape) { router.secretaryMenu = false }
        }
        .allowsHitTesting(filled)
        .accessibilityHidden(!router.secretaryMenu)
        .simultaneousGesture(closing)
    }

    private var closing: some Gesture {
        DragGesture(minimumDistance: 10, coordinateSpace: .global)
            .onChanged { value in
                if !dragging {
                    guard router.secretaryMenu, abs(value.translation.width) > abs(value.translation.height) else { return }
                    dragging = true
                }
                progress = SecretaryDrawerMath.progress(from: 1, moved: value.translation.width, width: width)
            }
            .onEnded { value in
                guard dragging else { return }
                finish(SecretaryDrawerMath.opens(from: 1, projected: value.predictedEndTranslation.width, width: width))
                Task { @MainActor in dragging = false }
            }
    }

    private func finish(_ open: Bool) {
        if router.secretaryMenu == open { settle(open) } else { router.secretaryMenu = open }
    }

    private func settle(_ open: Bool) {
        if open {
            filled = true
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .spring(duration: 0.3, bounce: 0)) { progress = open ? 1 : 0 } completion: {
            if !router.secretaryMenu, progress == 0 { filled = false }
            if open { UIAccessibility.post(notification: .screenChanged, argument: nil) }
        }
    }
}

/// 왼쪽 메뉴에 든 것. 고르면 메뉴가 닫히면서 그 화면이 열린다.
struct SecretaryMenu: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    let lively: Bool
    let leave: (@escaping () -> Void) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 2) {
                    if let character = store.secretaryCharacter { profile(character).padding(.bottom, 10) }
                    row("checklist", RequestBoardText.title, SecretaryHomeText.requestLine(store.requestSummary)) { router.openRequestBoard() }
                    row("bubble.left", SecretaryText.teamNews, nil, dot: store.teamThreadsNeedLook(router: router, drafts: drafts)) { router.openChat(store.secretaryPMID) }
                    row("bookmark", DecisionRecordText.title, nil) {
                        if let id = store.selectedProjectID { router.showProjectRules(id: id) }
                    }
                    row("square.grid.2x2", SecretaryHomeText.homeTitle, nil, dot: store.navBadgeDanger(for: .home)) { router.go(.home) }
                }
                .padding(.horizontal, 10).padding(.top, 10).padding(.bottom, 12)
            }
            .scrollBounceBehavior(.basedOnSize)
            row("gearshape", String(localized: "설정"), nil) { router.showSettings = true }
                .padding(.horizontal, 10).padding(.vertical, 6)
        }
        .buttonStyle(SecretaryMenuRowStyle())
    }

    /// 이 프로젝트의 아잉이. 새 서버면 눌러서 바꾼다.
    private func profile(_ character: SecretaryCharacter) -> some View {
        let changes = store.serverSecretaryCharacters
        return Button {
            guard let id = store.selectedProjectID else { return }
            leave { router.secretaryCharacter = SecretaryCharacterSelection(projectID: id) }
        } label: {
            HStack(spacing: 12) {
                SecretaryAvatar(character: character, size: 44, lively: lively)
                VStack(alignment: .leading, spacing: 2) {
                    Text(store.currentProjectName).font(.headline).foregroundStyle(CE.ink).lineLimit(1)
                    if changes { Text("캐릭터 바꾸기").font(.footnote).foregroundStyle(CE.ink2) }
                }
                Spacer(minLength: 8)
            }
            .frame(minHeight: 60)
        }
        .disabled(!changes)
        .accessibilityElement(children: .combine)
    }

    private func row(_ icon: String, _ title: String, _ detail: String?, dot: Bool = false, action: @escaping () -> Void) -> some View {
        Button { leave(action) } label: {
            HStack(spacing: 14) {
                Image(systemName: icon).font(.system(size: 16, weight: .regular)).foregroundStyle(CE.ink2).frame(width: 24)
                Text(title).foregroundStyle(CE.ink)
                Spacer(minLength: 8)
                if let detail { Text(detail).font(.footnote).monospacedDigit().foregroundStyle(CE.ink2).lineLimit(1) }
                if dot { Circle().fill(CE.danger).frame(width: 8, height: 8).accessibilityLabel("확인할 것 있음") }
            }
            .frame(minHeight: 48)
        }
        .accessibilityElement(children: .combine)
    }
}

/// 메뉴 줄: 평소에는 바탕이 없고 누르는 동안만 옅은 판이 깔린다.
struct SecretaryMenuRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .padding(.horizontal, 12)
            .background(CE.surface.opacity(configuration.isPressed ? 1 : 0), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .contentShape(Rectangle())
    }
}

/// 시트 오른쪽 위의 시스템 닫기 단추.
struct SystemCloseButton: View {
    let action: () -> Void
    var body: some View {
        if #available(iOS 26.0, *) { Button(role: .close, action: action) }
        else { Button(action: action) { Image(systemName: "xmark") }.accessibilityLabel("닫기") }
    }
}
#endif

/// 기다리는 결재를 모아 그 자리에서 답한다. 대화 안 결재 카드를 그대로 쓴다(고르기 → 확인 → 바로 전달).
struct PendingDecisionsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    /// 연 동안 보인 결재(답해도 한 줄로 접혀 남아, 방금 무엇을 답했는지 보인다).
    @State private var shown: [String] = []

    var body: some View {
        let open = store.openDecisions
        CESheet(SecretaryHomeText.pendingTitle, subtitle: open.isEmpty ? String(localized: "모두 답했습니다") : nil) {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(shown.compactMap { store.decision(id: $0) }) { decision in
                    if ChatSecretaryRow.showsInlineDecision(decision, newServer: true, archive: store.isArchive) {
                        InlineDecisionCard(decision: decision, wide: true)
                    } else {
                        // 사용 한도·도구 승인처럼 답하는 길이 다른 카드는 결재함에서 답한다.
                        ChatJumpChip(title: plainOneLine(decision.title), prominent: decision.status == "open") { router.openDecision(decision.id) }
                    }
                }
                Button(SecretaryHomeText.openInbox) { router.pendingDecisions = false; router.go(.inbox) }
                    .ceGhostButton().controlSize(.regular)
            }
            .animation(.easeOut(duration: 0.18), value: shown)
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
        .onChange(of: open.map(\.id), initial: true) { _, ids in shown += ids.filter { !shown.contains($0) } }
        // 다 답했으면 잠깐 보인 뒤 대화로 돌아온다.
        .task(id: open.isEmpty) {
            guard open.isEmpty else { return }
            try? await Task.sleep(for: .seconds(1))
            if !Task.isCancelled, store.openDecisions.isEmpty { router.pendingDecisions = false }
        }
    }
}
