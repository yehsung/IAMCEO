import SwiftUI

// MARK: - 0.3.4 비서 대화가 메인(iPhone)
//
// 대표(12-23): "비서와의 채팅창도 그냥 그게 메인이 되게끔 나머지들은 좀 숨겨놓고 원할때 언제든 접근가능하게". 비서 모드 프로젝트에서는
// 대화가 첫 탭이고(AppShell.secretaryPhone) 결재함·팀·자료가 아래 막대에 함께 있다. 이 파일은 대화 화면의 나머지 길이다:
// - SecretaryLeadingButton: 왼쪽 위. 비서 대화면 메뉴, 팀 소식·팀장 칸이면 비서 대화로 돌아가기.
// - SecretaryMenuSheet: 맡긴 일·팀 소식·결정 기록·한눈에 보기·설정과 아잉이 바꾸기.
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

struct SecretaryLeadingButton: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts

    var body: some View {
        if store.isSecretaryThread(router.chatTarget) {
            let look = store.navBadgeDanger(for: .home) || store.teamThreadsNeedLook(router: router, drafts: drafts)
            Button { router.secretaryMenu = true } label: {
                Image(systemName: "line.3.horizontal")
                    .overlay(alignment: .topTrailing) {
                        if look { Circle().fill(CE.danger).frame(width: 7, height: 7).offset(x: 6, y: -5) }
                    }
            }
            .accessibilityLabel(SecretaryHomeText.menu)
            .accessibilityValue(look ? String(localized: "확인할 것 있음") : "")
        } else {
            Button { router.chatTarget = nil } label: { Image(systemName: "chevron.left") }
                .accessibilityLabel(SecretaryHomeText.backToSecretary)
        }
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

/// 메뉴: iOS 의 시트·목록·배지를 그대로 쓴다.
struct SecretaryMenuSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    /// 시트가 다 닫힌 뒤에 할 일(닫히는 시트 위에는 다른 시트를 띄울 수 없다).
    @State private var next: (() -> Void)?

    var body: some View {
        List {
            if let character = store.secretaryCharacter {
                Section { profile(character) }.listRowBackground(Color.clear).listRowInsets(EdgeInsets(top: 6, leading: 4, bottom: 0, trailing: 4))
            }
            Section {
                row("checklist", RequestBoardText.title, SecretaryHomeText.requestLine(store.requestSummary)) { router.openRequestBoard() }
                row("bubble.left", SecretaryText.teamNews, nil, dot: store.teamThreadsNeedLook(router: router, drafts: drafts)) { router.openChat(store.secretaryPMID) }
                row("bookmark", DecisionRecordText.title, nil) {
                    if let id = store.selectedProjectID { router.showProjectRules(id: id) }
                }
                row("square.grid.2x2", SecretaryHomeText.homeTitle, nil, dot: store.navBadgeDanger(for: .home)) { router.go(.home) }
            }
            Section { row("gearshape", String(localized: "설정"), nil) { router.showSettings = true } }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(14)
        .environment(\.defaultMinListRowHeight, 46)
        .contentMargins(.top, 14, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .tint(CE.accent)
        .presentationDetents([.height(364), .large])
        .presentationDragIndicator(.visible)
        .modifier(CleanSheetBackground())
        .onDisappear { next?(); next = nil }
        // 모드가 꺼지면 뼈대가 탭으로 바뀐다: 메뉴도 닫는다.
        .onChange(of: store.chatFirst) { _, on in if !on { router.secretaryMenu = false } }
    }

    private func leave(_ action: @escaping () -> Void) { next = action; router.secretaryMenu = false }

    /// 이 프로젝트의 아잉이. 새 서버면 눌러서 바꾼다.
    private func profile(_ character: SecretaryCharacter) -> some View {
        let changes = store.serverSecretaryCharacters
        return Button {
            guard let id = store.selectedProjectID else { return }
            leave { router.secretaryCharacter = SecretaryCharacterSelection(projectID: id) }
        } label: {
            HStack(spacing: 12) {
                SecretaryAvatar(character: character, size: 44, lively: true)
                Text(store.currentProjectName).font(.headline).foregroundStyle(.primary).lineLimit(1)
                Spacer(minLength: 8)
                if changes { Text("아잉이 바꾸기").font(.subheadline).foregroundStyle(.secondary) }
            }
            .contentShape(Rectangle())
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
            .contentShape(Rectangle())
        }
        .modifier(CleanListRow())
        .accessibilityElement(children: .combine)
    }
}

/// 깔끔: 시트는 뒤가 비치지 않는 옅은 회색, 줄은 흰 판 한 겹(구분선 없음).
struct CleanSheetBackground: ViewModifier {
    func body(content: Content) -> some View {
        if CE.borderless { content.presentationBackground(CE.palette.sidebar) } else { content }
    }
}
struct CleanListRow: ViewModifier {
    func body(content: Content) -> some View {
        if CE.borderless { content.listRowBackground(CE.surface).listRowSeparator(.hidden) } else { content }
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
