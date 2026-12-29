import SwiftUI

// 세 칸 화면(Mac)의 머리: 아잉이, 이름과 이름 옆 메뉴, 지금 하는 일 한 줄. 그리고 대화 바로 위의 한 줄들.

/// 화면 글자 한곳.
enum DeskText {
    static var back: String { String(localized: "아잉이로 돌아가기") }
    static var showNow: String { String(localized: "지금 하는 일 보기") }
    static func toggle(open: Bool) -> String { open ? String(localized: "오른쪽 칸 닫기") : String(localized: "오른쪽 칸 열기") }
    static var attachLater: String { String(localized: "오른쪽 칸을 닫은 뒤 첨부해 주세요") }
}

/// 이름 옆 메뉴의 한 줄(팀 소식·팀장 대화). 팀 칸을 없앤 서버에서는 하나도 없다.
struct DeskRoom: Identifiable, Equatable {
    let id: String
    let title: String
    /// 상태와 볼 것: '일하는 중 · 전달 실패한 글 있음'.
    let detail: String
    let selected: Bool
}

@MainActor enum DeskRooms {
    static func list(store: AppStore, router: Router, drafts: DraftStore) -> [DeskRoom] {
        guard !store.roomsHidden else { return [] }
        let scope = ChatScope(store: store, router: router)
        let problems = scope.deliveryProblems
        func room(_ member: Member, title: String, selected: Bool) -> DeskRoom {
            var parts = [MemberStatusInfo(member).label]
            switch problems[member.id] {
            case "failed": parts.append(String(localized: "전달 실패한 글 있음"))
            case "held": parts.append(String(localized: "보류된 전달 있음"))
            default: break
            }
            if chatHasDraft(drafts, project: store.selectedProjectID, target: member.id) { parts.append(String(localized: "쓰던 글 있음")) }
            return DeskRoom(id: member.id, title: title, detail: parts.joined(separator: " · "), selected: selected)
        }
        var rooms: [DeskRoom] = []
        if let pm = scope.pm { rooms.append(room(pm, title: SecretaryText.teamNews, selected: scope.isTeamThread)) }
        rooms += scope.workers.map { room($0, title: $0.name, selected: router.chatTarget == $0.id) }
        return rooms
    }
    /// 아잉이가 아닌 대화를 보고 있다(돌아가기가 있어야 한다).
    static func inside(store: AppStore, router: Router) -> Bool { !store.isSecretaryThread(router.chatTarget) && router.chatTarget != nil }
}

#if os(macOS)
/// 도구 막대 왼쪽. 폭은 창의 크기로만 정해, 상태 글이 바뀌어도 막대를 다시 셈하지 않는다.
struct DeskHead: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    var width = DeskLayout.headSteps[0]

    var body: some View {
        let look = store.secretaryLook
        HStack(spacing: 10) {
            Button { router.showPanel(.now) } label: {
                SecretaryAvatar(character: store.shownCharacter, mood: look.mood, size: 38, lively: look.lively)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(store.currentProjectName)
            // 아래 상태 줄이 같은 단추다.
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                name
                DeskStatusLine()
            }
            Spacer(minLength: 0)
        }
        .frame(width: width, alignment: .leading)
        .padding(.leading, 4)
    }

    @ViewBuilder private var name: some View {
        let rooms = DeskRooms.list(store: store, router: router, drafts: drafts)
        if rooms.isEmpty {
            label(menu: false, dot: false).accessibilityAddTraits(.isHeader)
        } else {
            let look = store.teamThreadsNeedLook(router: router, drafts: drafts)
            Menu {
                Section(store.currentProjectName) {
                    if DeskRooms.inside(store: store, router: router) {
                        Button(DeskText.back, systemImage: "chevron.left") { router.showSecretaryChat(messageID: nil) }
                    }
                    ForEach(rooms) { room in
                        Toggle(isOn: Binding(get: { room.selected }, set: { _ in router.openChat(room.id) })) {
                            Text(room.title)
                            Text(room.detail)
                        }
                    }
                }
            } label: { label(menu: true, dot: look) }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .fixedSize()
            .accessibilityLabel(look ? String(localized: "\(SecretaryCharacter.name), 팀 대화에 볼 것이 있음") : SecretaryCharacter.name)
        }
    }

    private func label(menu: Bool, dot: Bool) -> some View {
        HStack(spacing: 5) {
            Text(SecretaryCharacter.name).font(.ceSystem(size: 15, weight: .semibold)).tracking(-0.2).foregroundStyle(CE.ink).lineLimit(1)
            if menu { Image(systemName: "chevron.down").font(.ceSystem(size: 9, weight: .bold)).foregroundStyle(CE.ink3) }
            if dot { Circle().fill(CE.attention).frame(width: 6, height: 6) }
        }
        .contentShape(Rectangle())
    }
}

/// 이름 아래 '지금 하는 일' 한 줄: 점 + 글 + '+2'. 누르면 '지금' 칸이 열린다.
/// 상태는 대화 글을 훑어 셈하므로 지키는 뷰(SecretaryStatusKeeper)가 붙들어 둔 값을 읽는다.
private struct DeskStatusLine: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let held = router.secretaryStatusHold
        let status = held.flatMap { $0.projectID == store.selectedProjectID ? $0.status : nil } ?? store.secretaryStatus
        Button { router.showPanel(.now) } label: {
            HStack(spacing: 6) {
                StatusDot(tone: status.tone, pulsing: status.kind == .working, size: 7)
                Text(status.text).font(.ceSystem(size: 12.5)).foregroundStyle(status.kind == .stuck ? CE.danger : CE.ink2)
                    .lineLimit(1).truncationMode(.tail)
                    .id(status.text)
                    .transition(reduceMotion ? .opacity : .push(from: .bottom).combined(with: .opacity))
                if status.others > 0 {
                    Text(verbatim: "+\(status.others)").font(.ceSystem(size: 12.5)).monospacedDigit().foregroundStyle(CE.ink3)
                        .ceRoll(status.others).fixedSize()
                }
            }
            .frame(height: 17)
            .clipped()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .animation(CEMotion.use(CEMotion.change, reduce: reduceMotion), value: status)
        .help(DeskText.showNow)
        .accessibilityLabel([status.who, status.text].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint(DeskText.showNow)
        .accessibilityAddTraits(.updatesFrequently)
    }
}

/// 대화 바로 위: 연결·안내 띠 하나, 방이면 돌아가기 줄, 막힌 까닭 한 줄, 비서 안내 카드. 아무 일도 없으면 높이가 0 이다.
struct DeskTop: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.chatRoomy) private var roomy

    var body: some View {
        VStack(spacing: 0) {
            StatusStrips(folded: true, gutter: roomy ? 40 : 20)
            if DeskRooms.inside(store: store, router: router) { DeskRoomBar() }
            DeskGateLine()
            SecretaryIntroCard()
                .frame(maxWidth: 880 - (roomy ? 80 : 40))
                .padding(.horizontal, roomy ? 40 : 20)
                .frame(maxWidth: .infinity)
        }
        .background { if CE.macClean { GeometryReader { geo in if geo.size.height > 1 { floor } } } }
    }

    /// 띠·막힘 줄·안내 카드 뒤의 바탕(Mac 깔끔). 대화가 그 둘레에 잘린 채 비치지 않고, 아래 28 에서 스러진다.
    private var floor: some View {
        VStack(spacing: 0) {
            CE.bg
            LinearGradient(colors: [CE.bg, CE.bg.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 28)
        }
        .padding(.bottom, -28)
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct DeskRoomBar: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        let scope = ChatScope(store: store, router: router)
        let member = scope.currentMember
        SidePanelBar(back: DeskText.back, title: scope.isTeamThread ? SecretaryText.teamNews : member?.name ?? String(localized: "명부에 없는 대화 상대"),
                     onBack: { router.showSecretaryChat(messageID: nil) }) {
            if let member {
                StatusBadge(member: member).help(MemberStatusInfo(member).explanation)
                if member.queuedCount > 0 {
                    Text("대기열 \(member.queuedCount)").font(CEFont.meta).foregroundStyle(CE.ink3).monospacedDigit().fixedSize()
                }
                Button(member.kind == "worker" ? String(localized: "팀원 보기") : String(localized: "\(store.rankTitle(member)) 보기")) { router.openMember(member.id) }
                    .ceGhostButton().controlSize(.small)
            }
        }
    }
}

/// 보내기가 지금 어떻게 되는지와 푸는 단추 하나.
private struct DeskGateLine: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.chatRoomy) private var roomy
    @Environment(\.openSettings) private var openSettings
    /// 시작하지 못한 까닭과 그때의 프로젝트·막힌 까닭. 둘 다 그대로일 때만 보인다.
    @State private var failure: (key: String, text: String)?

    var body: some View {
        if let note {
            ChatNoteStrip(note: note, lines: 1)
                // 줄의 색은 옅게 비친다. 밑으로 지나가는 대화가 글과 겹치지 않게 불투명한 바탕을 깐다.
                .background(CE.bg, in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
                .frame(maxWidth: 880 - (roomy ? 80 : 40))
                .padding(.horizontal, roomy ? 40 : 20).padding(.vertical, 6)
                .frame(maxWidth: .infinity)
        }
    }

    private var note: ChatNote? {
        if let gate = store.projectGate { return gateNote(gate) }
        let scope = ChatScope(store: store, router: router)
        guard let member = scope.currentMember else { return nil }
        // 결재함 칸이 열려 있으면 그 결재가 이미 옆에 있다.
        if member.status == "waiting", router.foldsInlineDecisions { return nil }
        return scope.note(for: member, wide: false)
    }

    private func gateNote(_ gate: ProjectGate) -> ChatNote {
        let key = "\(store.selectedProjectID ?? "")|\(gate.text)"
        var note = ChatNote(tone: gate.tone, icon: gate.icon, text: failure.flatMap { $0.key == key ? $0.text : nil } ?? gate.text)
        switch gate.action {
        case .startLead:
            let starting = store.pendingActions.contains("conductor-start"), name = store.leadRankName
            if starting { return ChatNote(tone: .neutral, icon: gate.icon, text: String(localized: "시작하는 중")) }
            note.actionTitle = String(localized: "\(name) 시작")
            guard store.canWrite else { break }
            note.action = {
                Task {
                    failure = nil
                    if !(await store.startConductor()) {
                        failure = (key, String(localized: "\(name) 시작에 실패했습니다.") + (store.errorMessage.map { " \($0)" } ?? ""))
                    }
                }
            }
        case .openRuntime:
            note.actionTitle = String(localized: "실행 환경 보기")
            note.action = { HomeView.openRuntime(router: router) { openSettings() } }
        case .manageArchive, .none: break
        }
        return note
    }
}
#endif
