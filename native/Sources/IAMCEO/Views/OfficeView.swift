import SwiftUI

// 팀 > 사무실: a calm, work-first office on the team plate. The lead (총괄) sits alone at the top behind a wide desk,
// facing the team; below it the team sits in bands, two rows of desks facing each other on an even grid of columns
// that spans the plate. Every session is the same small pixel mascot with its own desk (desk, laptop or monitor,
// keyboard, chair; nothing else); its body colour is its state, and one small accessory tells members apart (the lead
// wears the crown). Working ones type at a lit screen; one waiting for the CEO looks up (or turns its chair around)
// with a "?", one at an approval prompt waves with a "!", an error squashes flat with dizzy eyes. Nobody leaves the
// desk: one on a break folds its paws on it, content; an asleep one slumps onto it under drifting z's. At most
// `OfficeSeating.workerDesks` team desks: past that the longest unused give theirs up and wait in a quiet row under the
// scene until they work again. The 비서 sits beside the lead: with a picked 아잉이 it is that 아잉이 at a reception counter, in
// its own colours, and its face and the sign on the counter tell its state (`OfficeSecretary`). Sessions keep their work
// names; residents never carry letters or initials. Map, art,
// sprites, cast and drawing live in Views/Office/.

/// Help text of the 팀장 추가 button (office header, and the bare button when there is no team yet).
@MainActor func teamAddMemberHelp(_ store: AppStore, _ project: Project) -> String {
    if store.isDemo { return String(localized: "샘플에서는 팀장을 추가할 수 없습니다") }
    if !store.canWrite { return String(localized: "서버에 연결되면 추가할 수 있습니다") }
    if !project.runnerEnabled { return String(localized: "팀 화면에서 시작한 뒤 추가할 수 있습니다") }
    return String(localized: "새 CLI 세션을 띄워 팀장으로 등록합니다")
}

/// 팀장을 추가할 수 있는 때(팀 화면의 단추와 비서 머리의 '+' 가 같이 쓴다).
@MainActor func teamCanAddMember(_ store: AppStore, _ project: Project) -> Bool { !store.isDemo && store.canWrite && project.runnerEnabled }

/// State label. In the office an idle CLI reads as a break, not as "대기".
private func officeStateLabel(_ status: String) -> String {
    status == "unknown" ? String(localized: "상태 확인 불가") : status == "idle" ? String(localized: "쉬는 중") : MemberStatusInfo(status).label
}

private func officeStateKey(_ member: Member) -> String {
    MemberStatusInfo.isUncertain(member) ? "unknown" : member.presentedStatus
}

/// Keep observation failures and quiet-run guidance consistent with Home and member detail.
func officeStateLabel(_ member: Member) -> String {
    // 0.2.7: 서브에이전트만 일하는 팀장은 그 말 그대로('서브에이전트 일하는 중').
    MemberStatusInfo.isUncertain(member) || member.subagentsAtWork != nil ? MemberStatusInfo(member).label : officeStateLabel(member.status)
}

/// The office's state colour: the body colour of a resident in that state (its base tone), so the header legend and
/// the nameplate dots match what the scene shows (깔끔: the tone colour instead). nil for states nobody is drawn in (offline, unknown).
private func officeStateColor(_ status: String) -> Color? {
    // 깔끔: the body colours are too pale for a small mark on white, so dots take the state's text colour (asleep: a ring).
    if CE.borderless {
        let tone = MemberStatusInfo(status).tone
        return OfficeArt.states[status] == nil || tone == .dim ? nil : tone.color
    }
    guard let ramp = OfficeArt.states[status], let i = OfficeArt.stateRoles.firstIndex(of: "b"), ramp.indices.contains(i)
    else { return nil }
    return Color(hex: ramp[i])
}

/// A state dot in the office's state colour; offline and unknown states, which have no body, are a hollow ring.
private struct OfficeStateDot: View {
    let status: String
    var size: CGFloat = 5

    var body: some View {
        if let color = officeStateColor(status) {
            Circle().fill(color).frame(width: size, height: size)
        } else {
            Circle().strokeBorder(MemberStatusInfo(status).tone.color, lineWidth: size > 5 ? 1.4 : 1).frame(width: size, height: size)
        }
    }
}

/// Absent: offline or in an unknown state (no body is drawn). Such desks recede, their chairs empty.
private func officeAway(_ status: String) -> Bool {
    !["working", "waiting", "blocked", "error", "idle", "asleep"].contains(status)
}

/// A quieter nameplate: asleep or absent.
private func officeDim(_ status: String) -> Bool {
    status == "asleep" || officeAway(status)
}

/// Same rule as the member detail: no terminal for a session started by hand or by a legacy runner.
private func officeAllowsTerminal(_ member: Member) -> Bool {
    TerminalAvailability.supportsTerminal(member)
}

/// 말풍선의 이름 옆에 상태 글을 쓰는가. 서브에이전트만 일하는 팀장은 쓰지 않는다: 옆 글이 이미 '서브에이전트 N개 · 마지막: …'이라
/// '서브에이전트'가 두 번 나왔다(0.2.7 화면 재확인 N5). 장면의 점 색이 일하는 중을 보이고, 읽기 도움말에는 상태가 그대로 있다.
func officeBubbleShowsState(_ member: Member) -> Bool { member.subagentsAtWorkLine == nil }

/// 말풍선의 읽기 도움말: 이름, 상태, 하는 일. 화면에서 상태 글을 뺀 경우(서브에이전트만 일함)에도 상태를 읽는다.
func officeBubbleAccessibilityLabel(_ member: Member?, line: String) -> String {
    member.map { "\($0.name), \(officeStateLabel($0)), \(line)" } ?? line
}

/// What the message box (and accessibility) says a member is doing.
func officeDetail(_ member: Member) -> String {
    if MemberStatusInfo.isUncertain(member) { return MemberStatusInfo(member).explanation }
    let now = plainOneLine(member.now)
    switch member.presentedStatus {
    case "error":
        if let error = member.lastError, !error.isEmpty { return plainOneLine(friendlyError(error, code: member.errorTextCode)) }
    case "idle", "asleep":
        return now.isEmpty ? (member.status == "idle" ? String(localized: "맡은 일 없음") : String(localized: "세션을 내려 두었습니다")) : String(localized: "마지막: \(now)")
    case "offline":
        return String(localized: "세션을 찾지 못했습니다")
    default:
        break
    }
    // 0.2.7: 서브에이전트만 일하는 팀장(턴은 끝남)은 그 수를 먼저 쓰고, 맡은 일 글은 '마지막:'으로 쓴다(홈 줄과 같은 말).
    if let line = member.subagentsAtWorkLine { return now.isEmpty ? line : "\(line) · " + String(localized: "마지막: \(now)") }
    return now.isEmpty ? String(localized: "맡은 일 없음") : now
}

// MARK: - Cache

/// Memoised map and residents (not observed: rebuilding only follows the inputs read in `body`).
@MainActor
private final class OfficeCache {
    private var key = ""
    private(set) var map = OfficeMap()
    private(set) var revision = 0
    private var wearKey = ""
    private var residents: [String: OfficeResident] = [:]
    /// Frames composed per accessory, kept across team changes.
    private var shapes: [OfficeAccessory: OfficeShapeSet] = [:]
    private var secretary: OfficeSecretaryLook?

    /// 비서 접수대의 그림. 고른 아잉이, 스킨, 보이는 크기가 바뀔 때만 새로 만든다(그림을 아직 불러오지 못했으면 다시).
    func secretary(_ character: SecretaryCharacter?, skin: OfficeSkin, pixel: CGFloat, scale: CGFloat) -> OfficeSecretaryLook? {
        guard let character else { return nil }
        if let secretary, secretary.character == character, secretary.skin == skin, secretary.pixel == pixel, secretary.scale == scale,
           secretary.hasFace { return secretary }
        let made = OfficeSecretaryLook(character, skin: skin, pixel: pixel, scale: scale)
        secretary = made
        return made
    }

    func map(key: String, build: () -> OfficeMap) -> (OfficeMap, Int) {
        if key != self.key {
            self.key = key
            map = build()
            revision &+= 1
        }
        return (map, revision)
    }

    /// One accessory per member in display order (see `OfficeWear.assign`), with its composed frames.
    func residents(_ ids: [String], lead: String?) -> [String: OfficeResident] {
        let key = (lead ?? "") + "|" + ids.joined(separator: ",")
        if key != wearKey {
            wearKey = key
            residents = OfficeWear.assign(ids, lead: lead).mapValues { accessory in
                let set = shapes[accessory] ?? OfficeShapeSet(accessory: accessory)
                shapes[accessory] = set
                return OfficeResident(accessory: accessory, shapes: set)
            }
        }
        return residents
    }
}

// MARK: - Office

struct OfficeView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.displayScale) private var displayScale
    @Environment(\.scenePhase) private var scenePhase
    /// Mac: the wide office (more columns, the rest area a column at the right edge). iPad is not supported.
    @Environment(\.ceWide) private var wide
    /// Mac은 숨은 탭도 계속 올려 둔다. 보이지 않는 동안에는 장면을 한 프레임만 그리고 멈춘다.
    @Environment(\.ceTabVisible) private var tabVisible
    /// 0.4.0: 오른쪽 '현황' 칸(528) 안. 카드 대신 줄이고, 말풍선 대신 그 사람의 줄이 켜진다.
    @Environment(\.sidePanel) private var panel
    @Environment(\.panelMoving) private var panelMoving
    #if os(macOS)
    /// Keyboard focus is only shown while the window is active (a background window keeps AppKit's first key view).
    @Environment(\.appearsActive) private var appearsActive
    @State private var windowAllowsAnimation = false
    #endif
    let project: Project
    let members: [Member]
    let decisions: [Decision]

    @State private var width: CGFloat = 0
    /// Moves the map onto the device pixel grid when the stage itself sits between pixels.
    @State private var nudge: CGSize = .zero
    @State private var cache = OfficeCache()
    /// The cast being drawn, and the walks in progress (the only moving state; positions are pure functions of time).
    @State private var cast: OfficeCast?
    @State private var plans: [String: OfficeWalkPlan] = [:]
    @State private var hovered: String?
    @State private var visible = true
    @State private var fadeUntil: Double = 0
    @AppStorage("teamOfficeList") private var savedShowsList = false
    @State private var sampleShowsList = false
    private var showsList: Bool { store.isDemo ? sampleShowsList : savedShowsList }
    private var listSelection: Binding<Bool> {
        Binding(get: { showsList }, set: {
            if store.isDemo { sampleShowsList = $0 } else { savedShowsList = $0 }
        })
    }
    @State private var fadeTick = 0
    @FocusState private var focused: String?
    #if DEBUG
    /// `--office-cycle` (demo only): 자료 조사 goes back and forth between a break and work, to review the walk.
    @State private var cycleWorking = false
    #endif

    init(project: Project, members: [Member], decisions: [Decision]) {
        self.project = project
        self.members = members
        self.decisions = decisions
    }

    /// Lead first, then everyone in `state.members` order. Never sorted by status.
    /// 0.3.0 비서 모드: the 비서 comes right after the lead. 0.3.4: its desk stands beside the lead's, apart from the team's (`OfficeMap`).
    private var shown: [Member] {
        var ordered = members.filter { $0.kind != "worker" && $0.kind != "secretary" } + members.filter { $0.kind == "secretary" }
            + members.filter { $0.kind == "worker" }
        #if DEBUG
        ordered = OfficeDebug.members(ordered)
        if cycleWorking {
            ordered = ordered.map { member in
                var copy = member
                if copy.id == "m-research" && copy.status == "idle" { copy.status = "working" }
                return copy
            }
        }
        #endif
        return ordered
    }

    private var canAdd: Bool { teamCanAddMember(store, project) }

    var body: some View {
        let list = shown
        Group {
            #if os(iOS)
            phone(list)
            #else
            if panel != nil { inPanel(list) } else {
            // Web team panels (.tm-card, .tm-work__list): radius 18, text 16pt in from the edge.
            Plate(padding: 0, radius: CERadius.card) {
                VStack(alignment: .leading, spacing: 12) {
                    OfficeHeader(counts: Self.counts(list), showsAdd: !project.isHq, canAdd: canAdd, help: teamAddMemberHelp(store, project)) {
                        router.showNewMember = true
                    }
                    .padding(.horizontal, 2)
                    stage(list)
                }
                .padding(14)
            }
            }
            #endif
        }
        .task { await cycle() }
    }

    #if os(macOS)
    /// '현황' 칸: 팀 n 과 팀장 추가, 옅은 판 위의 장면, 지금 하는 일.
    private func inPanel(_ list: [Member]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            // Mac 깔끔은 제목, 상태 수, 사무실이 카드 하나다(`stage` 안에서 함께 그린다).
            if !CE.macClean { panelHeader(list).padding(.top, 14) }
            stage(list)
        }
    }

    private func panelHeader(_ list: [Member]) -> some View {
        OfficeHeader(counts: Self.counts(list), showsAdd: !project.isHq, canAdd: canAdd, help: teamAddMemberHelp(store, project),
                     team: list.count { $0.kind != "secretary" }) { router.showNewMember = true }
    }
    #endif

    #if os(iOS)
    /// iPhone: the screen's title already says 팀, so the page starts with the 사무실/목록 switch and one line of counts.
    /// 사무실 장면이 먼저, 지금 하는 일은 그 아래(쉬는 사람은 한 줄로 접는다). 장면은 제 판 위에 있다. 팀장 추가 is the "+" in the bar, there only when it works.
    private func phone(_ list: [Member]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            CESegmentPill(selection: listSelection, items: [(false, String(localized: "사무실")), (true, String(localized: "목록"))])
                .accessibilityLabel("팀 보기")
            OfficePhoneCounts(counts: Self.counts(list)).padding(.horizontal, 4)
            if showsList {
                OfficeNowList(members: wholeList(list), decisions: openDecisions, selected: router.memberID,
                              compactAt: compactAt, hover: { _, _ in }) { router.openMember($0) }
            } else {
                stage(list)
                // One list instead of a bench, a bubble and a list: whoever is awake at work first, the resting ones folded.
                OfficeNowList(members: listed(list), decisions: openDecisions, selected: router.memberID, compactAt: compactAt, foldsResting: true,
                              hover: { _, _ in }) { id in router.showMember(id) }
            }
        }
        .toolbar {
            if !project.isHq, canAdd {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { router.showNewMember = true } label: { Image(systemName: "plus") }
                        .accessibilityLabel("팀장 추가")
                        .accessibilityHint(teamAddMemberHelp(store, project))
                }
            }
        }
    }
    #endif

    // MARK: Stage

    private var compactAt: Int { store.bootstrap?.settings.compactAtPct ?? 70 }

    /// `--office-pixel P` (DEBUG review hook); nil = the pixel size follows the width.
    private var forcedPixel: CGFloat? {
        #if DEBUG
        OfficeDebug.pixel
        #else
        nil
        #endif
    }

    /// Device pixels per point the layout snaps to (`--office-scale S` lays out a Retina screen on a 1x one, DEBUG).
    private var layoutScale: CGFloat {
        #if DEBUG
        OfficeDebug.scale ?? displayScale
        #else
        displayScale
        #endif
    }

    private func contextDue(_ member: Member) -> Int? {
        guard let pct = member.contextPct else { return nil }
        let value = Int(min(max(pct, 0), 100).rounded())
        return value >= compactAt ? value : nil
    }

    /// 비서가 접수대에 앉는 프로젝트에서 고른 아잉이. 비서 모드가 아니거나, 본사이거나, 보관했거나, 고른 아잉이를 싣지 않는
    /// 옛 서버(0.3.3 까지)면 nil 이고, 사무실은 그 전과 같다.
    static func deskCharacter(_ project: Project) -> SecretaryCharacter? {
        guard !project.isHq, !project.archived, let picked = project.secretaryMode?.character else { return nil }
        return SecretaryCharacter(server: picked)
    }

    private var openDecisions: [String: Int] {
        Dictionary(grouping: decisions.filter { $0.status == "open" }, by: { $0.memberId ?? "" }).mapValues(\.count)
    }

    @ViewBuilder private func stage(_ everyone: [Member]) -> some View {
        let open = openDecisions
        let placeholder = !project.isHq && !everyone.contains { $0.kind == "worker" }
        // At most `OfficeSeating.workerDesks` team desks; the rest wait in a row under the scene (iPhone: in the list).
        #if os(iOS)
        let list = OfficeSeating.split(everyone).seated
        #else
        let (list, benched) = OfficeSeating.split(everyone)
        #endif
        let decor = decor(list)
        let wideLayout = isMac || wide
        let skin = OfficeSkin.current
        let character = list.contains { $0.kind == "secretary" } ? Self.deskCharacter(project) : nil
        let input = OfficeLayoutInput(members: list, placeholder: placeholder, width: width, displayScale: layoutScale,
                                      wide: wideLayout, decor: decor, forcedPixel: forcedPixel, skin: skin,
                                      aisle: panel == nil ? OfficeMap.bandAisle : OfficeMap.panelAisle, character: character)
        let key = ["\(width)", "\(layoutScale)", wideLayout ? "W" : "N", placeholder ? "P" : "", skin.rawValue, character?.rawValue ?? "",
                   list.map { "\($0.id):\($0.kind == "worker" ? "w" : $0.kind == "secretary" ? "s" : "l")" }.joined(separator: ","),
                   list.map { (decor.desks[$0.id]?.away ?? true) ? "1" : "0" }.joined()].joined(separator: "|")
        let (map, revision) = cache.map(key: key) { OfficeMap.build(input) }
        let fresh = OfficeCast.build(map: map, members: list)
        let current = cast.flatMap { $0.signature == fresh.signature ? $0 : nil } ?? fresh
        let p = map.pixel
        let mapSize = CGSize(width: map.size.width * p, height: map.size.height * p)
        let scale = max(displayScale, 1)
        // The few leftover points (less than a sprite pixel) split evenly on both sides, on the device pixel grid.
        let originX = ((max(0, width - mapSize.width) / 2) * scale).rounded(.down) / scale
        let lead = list.first { $0.kind != "worker" && $0.kind != "secretary" }?.id
        // 접수대의 비서는 장식을 달지 않는다. 그래도 장식을 나눌 때는 함께 세어, 팀장들의 장식이 그대로 남는다.
        let scene = OfficeScene(map: map, cast: current, plans: plans, residents: cache.residents(list.map(\.id), lead: lead),
                                screens: screens(map, list), batteries: batteries(map, list), still: reduceMotion, skin: skin,
                                secretary: width > 0 ? cache.secretary(character, skin: skin, pixel: p, scale: scale) : nil)
        let _ = fadeTick
        VStack(alignment: .leading, spacing: 10) {
            // 폭은 그림과 상관없이 잰다. 화소에 맞추는 자리 밀기(nudge)가 그림을 넓히면, 넓어진 폭으로 다시 그리고 다시 미는 일이 끝없이
            // 되풀이된다(12-23: 팀장 화면에서 밀어 돌아오는 도중 자리가 소수점일 때 앱이 굳었다).
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: width > 0 ? mapSize.height : 200)
                .overlay(alignment: .topLeading) {
                    ZStack(alignment: .topLeading) {
                        if !CE.borderless { OfficeFloorDots(step: 8 * p, origin: CGPoint(x: originX + nudge.width, y: nudge.height)) }
                        if width > 0 {
                            sceneStack(scene, list: list, revision: revision, pixel: p, size: mapSize, cadence: cadence(map: map, list: list), open: open)
                                .padding(.leading, originX + nudge.width)
                                .padding(.top, nudge.height)
                        }
                    }
                }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .onGeometryChange(for: CGSize.self) { proxy in
                let origin = proxy.frame(in: .global).origin
                func rest(_ v: CGFloat) -> CGFloat {
                    let px = v * scale
                    let f = px - px.rounded(.down)
                    return f < 0.01 || f > 0.99 ? 0 : ((1 - f) / scale * 100).rounded() / 100
                }
                return CGSize(width: rest(origin.x), height: rest(origin.y))
            } action: { nudge = $0 }
            .onChange(of: fresh, initial: true) { _, new in apply(new, map: map) }
            #if os(macOS)
            .background {
                OfficeAnimationWindowReader { windowAllowsAnimation = $0 }
                    .allowsHitTesting(false)
            }
            #endif
            .onAppear { visible = true }
            .onDisappear { visible = false }
            .modifier(OfficeScrollVisibility(visible: $visible))
            #if os(iOS)
            .modifier(OfficePhoneStage())
            #else
            .modifier(OfficePanelStage(on: panel != nil) { panelHeader(everyone) } bench: {
                if !benched.isEmpty { OfficeBench(members: benched, decisions: open) { id in router.showMember(id) } }
            })
            #endif

            #if os(macOS)
            if !benched.isEmpty, panel == nil || !CE.macClean {
                OfficeBench(members: benched, decisions: open) { id in router.showMember(id) }
            }
            if panel != nil {
                OfficeNowList(members: listed(everyone), decisions: open, selected: router.memberID, compactAt: compactAt, foldsResting: true,
                              lit: hovered, hover: { id, inside in
                    if inside { hovered = id } else if hovered == id { hovered = nil }
                }) { id in router.showMember(id) }
            } else {
            OfficeMessageBox(subject: boxSubject(everyone), queue: boxQueue(everyone), decisions: open, compactAt: compactAt,
                             still: reduceMotion, displayName: { [store] in store.displayName($0) }) { id in router.showMember(id) }
            // Everyone awake at a glance (the web's member cards): what each one is doing, one row per member.
            let awake = nowList(everyone)
            if !awake.isEmpty {
                OfficeNowList(members: awake, decisions: open, selected: router.memberID, hover: { id, inside in
                    if inside { hovered = id } else if hovered == id { hovered = nil }
                }) { id in router.showMember(id) }
                .padding(.top, 4)
            }
            }
            #endif
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("사무실")
    }

    /// Who the 지금 list shows: everyone not asleep, the lead first, then who needs the CEO first (승인 창 앞, 내 답
    /// 기다림, 오류), then who works, rests or is missing. Same order as the web's member cards.
    private func nowList(_ list: [Member]) -> [Member] {
        Self.nowList(list) { OfficeRoomText.staysListed($0, store: store) }
    }
    static func nowList(_ list: [Member], staysListed: (Member) -> Bool) -> [Member] {
        let rank = ["blocked": 0, "waiting": 1, "error": 2, "working": 3, "idle": 4, "offline": 5]
        let awake = list.enumerated().filter { $0.element.status != "asleep" || staysListed($0.element) }
        return awake.sorted { a, b in
            let la = tier(a.element), lb = tier(b.element)
            if la != lb { return la < lb }
            let ra = rank[a.element.presentedStatus] ?? 6, rb = rank[b.element.presentedStatus] ?? 6
            return ra != rb ? ra < rb : a.offset < b.offset
        }.map(\.element)
    }

    /// 모두 한 번씩: 위의 목록, 그 뒤에 거기 없는 잠든 사람. 자도 위에 남는 사람을 뒤에서 다시 넣지 않는다.
    static func wholeList(_ list: [Member], staysListed: (Member) -> Bool) -> [Member] {
        nowList(list, staysListed: staysListed) + list.filter { $0.status == "asleep" && !staysListed($0) }
    }

    private func wholeList(_ list: [Member]) -> [Member] {
        Self.wholeList(list) { OfficeRoomText.staysListed($0, store: store) }
    }

    /// iPhone 과 '현황' 칸: the awake list, then whoever sleeps. The 비서 has its own chat and its desk in the scene, so it is
    /// listed here only when something is wrong with it.
    private func listed(_ list: [Member]) -> [Member] {
        wholeList(list).filter { $0.kind != "secretary" || Self.listsSecretary($0) }
    }
    static func listsSecretary(_ member: Member) -> Bool {
        MemberStatusInfo.isUncertain(member) || !["working", "idle", "asleep"].contains(member.presentedStatus)
    }

    /// 0.3.4: 비서(대표 바로 곁) → 총괄 → 팀장. 비서 모드가 꺼진 프로젝트는 비서가 없어 예전과 같다.
    static func tier(_ member: Member) -> Int { member.kind == "secretary" ? 0 : member.kind == "worker" ? 2 : 1 }

    /// Only the office's own key, unoccluded Mac window animates. A terminal window becoming key pauses it.
    private var sceneActive: Bool {
        #if os(macOS)
        scenePhase == .active && windowAllowsAnimation
        #else
        scenePhase == .active
        #endif
    }

    /// 장면이 한 프레임에 멈춰 있어야 하는가. 칸이 밀리는 동안에도 멈춰 그 움직임과 다투지 않는다.
    static func rests(visible: Bool, tabVisible: Bool, active: Bool, panelMoving: Bool, still: Bool) -> Bool {
        !visible || !tabVisible || !active || panelMoving || still
    }
    /// '현황' 칸은 대화 옆에 늘 열려 있을 수 있다. 걷는 사람이 없으면 1초에 두 번만 그린다.
    static func restingStep(inPanel: Bool) -> Double { inPanel ? 0.5 : OfficeCadence().slow }

    /// 30 fps for walking, 12 fps at rest (2 fps in the side panel, 4 in Low Power Mode when everyone is on a break or asleep); one frame when hidden, inactive, or Reduce Motion is at rest.
    private func cadence(map: OfficeMap, list: [Member]) -> OfficeCadence {
        let now = Date().timeIntervalSinceReferenceDate
        var cadence = OfficeCadence()
        cadence.paused = Self.rests(visible: visible, tabVisible: tabVisible, active: sceneActive, panelMoving: panelMoving, still: reduceMotion && now > fadeUntil)
        cadence.slow = max(Self.restingStep(inPanel: panel != nil), OfficeCadence.rest(statuses: list.map(\.presentedStatus), lowPower: ProcessInfo.processInfo.isLowPowerModeEnabled))
        cadence.walks = plans.values.filter { $0.signature == map.layout && $0.end > now }.map { $0.start...$0.end }
        return cadence
    }

    private func focusedDesk(_ map: OfficeMap) -> String? {
        #if os(macOS)
        guard appearsActive else { return nil }
        #endif
        return focused.flatMap { id in map.desks.first { $0.id == id }.map { $0.memberID ?? $0.id } }
    }

    /// Static desk facts: away (the desk recedes).
    private func decor(_ list: [Member]) -> OfficeDecor {
        var decor = OfficeDecor()
        for member in list { decor.desks[member.id] = OfficeDeskDecor(away: officeAway(member.status)) }
        return decor
    }

    /// Desks whose member's context window is filling up (a low battery on the desk front).
    private func batteries(_ map: OfficeMap, _ list: [Member]) -> Set<Int> {
        Set(list.compactMap { member in
            contextDue(member) == nil ? nil : map.desks.firstIndex { $0.memberID == member.id }
        })
    }

    private func screens(_ map: OfficeMap, _ list: [Member]) -> [Int: OfficeScreen] {
        var result: [Int: OfficeScreen] = [:]
        for member in list {
            guard let d = map.desks.firstIndex(where: { $0.memberID == member.id }) else { continue }
            result[d] = switch member.presentedStatus {
            case "working": .working
            case "waiting": .waiting
            case "blocked": .blocked
            case "error": .error
            default: .off
            }
        }
        return result
    }

    private func sceneStack(_ scene: OfficeScene, list: [Member], revision: Int, pixel p: CGFloat, size: CGSize,
                            cadence: OfficeCadence, open: [String: Int]) -> some View {
        let map = scene.map
        let byID = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return ZStack(alignment: .topLeading) {
            ForEach(marks(map: map)) { mark in
                let shape = RoundedRectangle(cornerRadius: CERadius.r(isMac ? 10 : 8), style: .continuous)
                shape.fill(CE.borderless ? CE.wash.opacity(mark.strong ? 0.08 : 0.05) : CE.accent.opacity(mark.strong ? 0.15 : 0.10))
                    .overlay { if !CE.borderless { shape.strokeBorder(CE.accent.opacity(mark.strong ? 0.5 : 0.35), lineWidth: 1) } }
                    .frame(width: mark.rect.width * p, height: mark.rect.height * p)
                    .offset(x: mark.rect.minX * p, y: mark.rect.minY * p)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            OfficeStaticLayer(map: map, revision: revision, pixel: p, theme: scene.skin.rawValue)
                .equatable()
                .frame(width: size.width, height: size.height)
            TimelineView(cadence) { context in
                Canvas { ctx, _ in
                    ctx.scaleBy(x: p, y: p)
                    OfficeRenderer.drawDynamic(&ctx, scene: scene, t: context.date.timeIntervalSinceReferenceDate)
                }
            }
            .frame(width: size.width, height: size.height)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            // Above the residents: seated ones never reach a nameplate, and one walking past goes behind it, so a
            // name is never hidden.
            OfficePlateLayout(pixel: p) {
                ForEach(map.desks) { desk in
                    OfficeNameplate(member: desk.memberID.flatMap { byID[$0] }, decisions: open[desk.memberID ?? ""] ?? 0,
                                    delivery: desk.memberID.flatMap { store.deliverySummary(memberID: $0) })
                        .layoutValue(key: OfficePlateKey.self, value: desk.plate)
                }
            }
            .frame(width: size.width, height: size.height)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
            ForEach(map.desks) { desk in
                deskControl(desk, member: desk.memberID.flatMap { byID[$0] }, decisions: open[desk.memberID ?? ""] ?? 0,
                            scene: scene, pixel: p, residents: Set(byID.keys))
                    .frame(width: desk.cell.width * p, height: desk.cell.height * p)
                    .position(x: desk.cell.midX * p, y: desk.cell.midY * p)
            }
        }
        .frame(width: size.width, height: size.height, alignment: .topLeading)
        .contentShape(Rectangle())
        .onTapGesture(coordinateSpace: .local) { location in
            let point = CGPoint(x: location.x / p, y: location.y / p)
            if let id = scene.hit(point, t: Date().timeIntervalSinceReferenceDate), byID[id] != nil { router.showMember(id) }
        }
        #if os(macOS)
        .onContinuousHover(coordinateSpace: .local) { phase in
            switch phase {
            case .active(let location):
                let point = CGPoint(x: location.x / p, y: location.y / p)
                let id = scene.hit(point, t: Date().timeIntervalSinceReferenceDate)
                if hovered != id { hovered = id }
            case .ended:
                if hovered != nil { hovered = nil }
            }
        }
        #endif
    }

    // MARK: Hover and selection

    /// Soft accent areas under the scene: the selected member (stronger) and the hovered or focused one. Each covers
    /// the member's desk with its resident.
    private func marks(map: OfficeMap) -> [OfficeMark] {
        var result: [OfficeMark] = []
        func add(_ id: String, strong: Bool) {
            guard let desk = map.desks.first(where: { ($0.memberID ?? $0.id) == id }) else { return }
            result.append(OfficeMark(id: "\(id)-desk", rect: desk.cell, strong: strong))
        }
        let selected = router.memberID
        if let selected { add(selected, strong: true) }
        if let hover = hovered ?? focusedDesk(map), hover != selected { add(hover, strong: false) }
        return result
    }

    // MARK: Desks (tap, context menu, accessibility, keyboard)

    @ViewBuilder private func deskControl(_ desk: OfficeDesk, member: Member?, decisions: Int, scene: OfficeScene, pixel p: CGFloat,
                                          residents: Set<String>) -> some View {
        if let member {
            let due = contextDue(member)
            // Keyboard (Space/Return) and VoiceOver activate the Button: always this desk's member.
            Button {
                router.showMember(member.id)
            } label: {
                Color.clear.contentShape(Rectangle())
            }
            .buttonStyle(OfficeHitStyle())
            // A click or tap takes the scene's hit test at that point: a resident drawn over the desk (walking past,
            // or a neighbour's) wins over the desk itself.
            .highPriorityGesture(SpatialTapGesture().onEnded { value in
                let point = CGPoint(x: desk.cell.minX + value.location.x / p, y: desk.cell.minY + value.location.y / p)
                let hit = scene.hit(point, t: Date().timeIntervalSinceReferenceDate)
                router.showMember(hit.flatMap { residents.contains($0) ? $0 : nil } ?? member.id)
            })
            .focused($focused, equals: desk.id)
            .focusEffectDisabled()
            .help(deskHelp(member, decisions: decisions, due: due))
            .contextMenu {
                Button { openChat(member) } label: { Label(OfficeRoomText.open(store, member), systemImage: "bubble.left.and.bubble.right") }
                Button { instruct(member) } label: { Label(OfficeRoomText.instruct(store, member), systemImage: "text.bubble") }
                if officeAllowsTerminal(member) {
                    TeamSessionMenu(member: member)
                }
            } preview: {
                OfficeContextPreview(member: member)
            }
            .accessibilityLabel(accessibilityText(member, decisions: decisions))
            .accessibilityHint(OfficeRoomText.detail(store))
            .accessibilityAction(.default) { router.showMember(member.id) }
            .accessibilityAction(named: Text(OfficeRoomText.open(store, member))) { openChat(member) }
            .accessibilityAction(named: Text(OfficeRoomText.instruct(store, member))) { instruct(member) }
            .accessibilityActions {
                if officeAllowsTerminal(member) {
                    Button(TerminalAvailability.title(member, waking: store.terminalWake.members.contains(member.id))) {
                        router.openTerminal(member.id)
                    }
                    .disabled(!store.canOpenTerminal(member))
                }
            }
        } else {
            Color.clear
                .contentShape(Rectangle())
                .help("아직 팀장이 없습니다. 일을 맡기면 생깁니다.")
                .accessibilityElement()
                .accessibilityLabel("빈자리, 아직 팀장이 없습니다. 일을 맡기면 생깁니다.")
        }
    }

    private func deskHelp(_ member: Member, decisions: Int, due: Int?) -> String {
        let name = store.displayName(member)
        var title = store.roomsHidden
            ? (decisions > 0 ? String(localized: "\(name) · 결재 \(decisions)건 · 상세 보기") : String(localized: "\(name) · 상세 보기"))
            : decisions > 0 ? String(localized: "\(name) · 결재 \(decisions)건 · 대화방 정보 보기") : String(localized: "\(name) · 대화방 정보 보기")
        if let summary = store.deliverySummary(memberID: member.id), summary.needsOwnerCount > 0 {
            title += String(localized: " · 전달 확인 \(summary.needsOwnerCount)건 · 상세에서 근거 확인")
        }
        title += "\n\(officeStateLabel(member)) · \(MemberStatusInfo(member).explanation)"
        return due.map { String(localized: "\(title)\n문맥 \($0)% 사용 — 상세에서 '문맥 압축'") } ?? title
    }

    private func accessibilityText(_ member: Member, decisions: Int) -> String {
        var parts = [store.displayName(member), officeStateLabel(member), officeDetail(member)]
        if decisions > 0 { parts.append(String(localized: "결재 \(decisions)건")) }
        if let summary = store.deliverySummary(memberID: member.id), summary.needsOwnerCount > 0 {
            parts.append(String(localized: "전달 확인 \(summary.needsOwnerCount)건, 상세에서 근거 확인"))
        }
        if let due = contextDue(member) { parts.append(String(localized: "문맥 \(due)퍼센트 사용, 상세에서 문맥 압축")) }
        return parts.joined(separator: ", ")
    }

    private func openChat(_ member: Member) {
        if store.roomsHidden, store.takesDirectWords(member.id) { router.openLastReport(of: member.id) }
        else { router.openChat(store.chatTarget(forMember: member)) }
    }

    /// Same as the detail's 지시: point the composer at this member (the docked composer on Mac and iPhone).
    private func instruct(_ member: Member) {
        if store.roomsHidden {
            if store.takesDirectWords(member.id) { router.writeDirectly(to: member.id); return }
            router.directTarget = nil
        }
        let target = store.chatTarget(forMember: member)
        // 비서 모드의 PM 은 대화 탭의 팀 소식 칸에서만 직접 말할 수 있다(다른 탭의 입력칸은 비서에게 보낸다).
        if store.isTeamTarget(target) { router.move { router.openChat(target); router.teamComposerOpen = true } } else { router.chatTarget = target }
        router.focusComposer &+= 1
    }

    // MARK: Message box

    /// Hovered (Mac), else selected; nil shows the first of `boxQueue`.
    private func boxSubject(_ list: [Member]) -> Member? {
        if let hovered, let member = list.first(where: { $0.id == hovered }) { return member }
        if let selected = router.memberID, let member = list.first(where: { $0.id == selected }) { return member }
        return nil
    }

    /// Who needs the CEO first (승인 창 앞, 오류, 내 답 기다림), then who is working.
    private func boxQueue(_ list: [Member]) -> [Member] {
        ["blocked", "error", "waiting", "working"].flatMap { status in list.filter { $0.presentedStatus == status } }
    }

    // MARK: Walks

    /// A new cast: every resident whose place changed walks there from where it is right now (a walk in progress
    /// re-plans from its current point). A new map (resize, members added or removed) places everyone directly.
    private func apply(_ new: OfficeCast, map: OfficeMap) {
        let now = Date().timeIntervalSinceReferenceDate
        guard let old = cast, old.signature == new.signature, map.layout == new.signature else {
            cast = new
            plans = [:]
            return
        }
        guard old != new else { return }
        var next = plans.filter { new.placements[$0.key] != nil }
        for id in new.ids {
            let before = old.placements[id]
            let after = new.placements[id] ?? .hidden
            guard before != after else { continue }
            let tone = new.tones[id] ?? old.tones[id] ?? .idle
            let current = before.flatMap { OfficeStage.actor(id, placement: $0, tone: tone, plan: plans[id], map: map, t: now, still: reduceMotion) }
            next[id] = OfficeStage.plan(id, from: current, old: before, to: after, map: map, t: now, still: reduceMotion)
        }
        plans = next
        cast = new
        if reduceMotion && next.values.contains(where: { $0.fade && $0.end > now }) {
            fadeUntil = now + 0.3
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(350))
                fadeTick &+= 1
            }
        }
    }

    /// "일하는 중 2 · 내 답 기다림 1 · …" as items, so a line never breaks inside one; zero counts drop out.
    static func counts(_ members: [Member]) -> [OfficeCount] {
        let counts = MemberStatusInfo.summaryCounts(members)
        return (["working", "waiting", "blocked", "error", "idle", "offline", "asleep"] + MemberStatusInfo.networkPauseCodes + ["unknown"]).compactMap { status in
            let count = counts[status, default: 0]
            return count > 0 ? OfficeCount(status: status, label: officeStateLabel(status), count: count) : nil
        }
    }

    private func cycle() async {
        #if DEBUG
        // Review hook: read-only sample data only, never in release builds, never sent anywhere.
        guard store.isDemo, ProcessInfo.processInfo.arguments.contains("--office-cycle") else { return }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(6))
            if Task.isCancelled { return }
            cycleWorking.toggle()
        }
        #endif
    }
}

/// A highlighted area of the scene, in sprite pixels.
private struct OfficeMark: Identifiable {
    let id: String
    let rect: CGRect
    let strong: Bool
}

/// Where a desk's nameplate goes (sprite pixels).
private struct OfficePlateKey: LayoutValueKey {
    static let defaultValue = OfficePlateSlot(center: 0, minX: 0, maxX: 0, y: 0, above: false)
}

/// Lays out the nameplates. The plates of one row (same line, same bounds) are packed like map labels: each wants to
/// sit centred on its desk; where neighbours would overlap, they slide apart just enough (as a group, keeping their
/// order), staying within the row's bounds. Only when a row's names cannot fit side by side are they truncated, each
/// in proportion to its length.
private struct OfficePlateLayout: Layout {
    let pixel: CGFloat
    /// Space between two neighbouring plates (points).
    private let gap: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        proposal.replacingUnspecifiedDimensions()
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        // Rows: plates sharing a line and its bounds.
        var rows: [String: [Int]] = [:]
        var order: [String] = []
        for (i, subview) in subviews.enumerated() {
            let slot = subview[OfficePlateKey.self]
            let key = "\(slot.y)|\(slot.above)|\(slot.minX)|\(slot.maxX)"
            if rows[key] == nil { order.append(key) }
            rows[key, default: []].append(i)
        }
        for key in order {
            let members = (rows[key] ?? []).sorted { subviews[$0][OfficePlateKey.self].center < subviews[$1][OfficePlateKey.self].center }
            guard let first = members.first else { continue }
            let slot = subviews[first][OfficePlateKey.self]
            let lo = slot.minX * pixel, hi = slot.maxX * pixel
            let span = max(0, hi - lo)
            var sizes = members.map { subviews[$0].sizeThatFits(ProposedViewSize(width: span, height: nil)) }
            let total = sizes.map(\.width).reduce(0, +) + gap * CGFloat(max(0, members.count - 1))
            if total > span, total > 0 {
                // Too many names for the row: shrink each in proportion, then measure again (truncated).
                let room = span - gap * CGFloat(max(0, members.count - 1))
                let natural = sizes.map(\.width).reduce(0, +)
                sizes = zip(members, sizes).map { i, size in
                    subviews[i].sizeThatFits(ProposedViewSize(width: (size.width * room / max(natural, 1)).rounded(.down), height: nil))
                }
            }
            let widths = sizes.map { min($0.width, span) }
            let lefts = Self.pack(centers: members.map { subviews[$0][OfficePlateKey.self].center * pixel }, widths: widths,
                                  gap: gap, lo: lo, hi: hi)
            for (k, i) in members.enumerated() {
                let plate = subviews[i][OfficePlateKey.self]
                let y = plate.above ? plate.y * pixel - sizes[k].height : plate.y * pixel
                subviews[i].place(at: CGPoint(x: bounds.minX + lefts[k].rounded(), y: bounds.minY + y.rounded()), anchor: .topLeading,
                                  proposal: ProposedViewSize(width: widths[k], height: sizes[k].height))
            }
        }
    }

    /// Left edges for boxes that want to be centred on `centers`, in order, without overlapping, within [lo, hi]:
    /// overlapping neighbours merge into a cluster placed at the mean of what its members want.
    static func pack(centers: [CGFloat], widths: [CGFloat], gap: CGFloat, lo: CGFloat, hi: CGFloat) -> [CGFloat] {
        struct Cluster { var first: Int; var last: Int; var left: CGFloat; var width: CGFloat; var want: CGFloat; var count: CGFloat }
        var clusters: [Cluster] = []
        for i in centers.indices {
            let want = centers[i] - widths[i] / 2
            clusters.append(Cluster(first: i, last: i, left: want, width: widths[i], want: want, count: 1))
            while clusters.count > 1 {
                var b = clusters.removeLast()
                var a = clusters.removeLast()
                b.left = min(max(b.left, lo), max(lo, hi - b.width))
                a.left = min(max(a.left, lo), max(lo, hi - a.width))
                if a.left + a.width + gap <= b.left {
                    clusters.append(a)
                    clusters.append(b)
                    break
                }
                // Merge: `want` sums each member's wished left edge minus its offset inside the cluster.
                let offset = a.width + gap
                var merged = Cluster(first: a.first, last: b.last, left: 0, width: a.width + gap + b.width,
                                     want: a.want + b.want - offset * b.count, count: a.count + b.count)
                merged.left = merged.want / merged.count
                merged.left = min(max(merged.left, lo), max(lo, hi - merged.width))
                a = merged
                clusters.append(a)
            }
            if var only = clusters.last, clusters.count == 1 {
                only.left = min(max(only.left, lo), max(lo, hi - only.width))
                clusters[0] = only
            }
        }
        var lefts = [CGFloat](repeating: 0, count: centers.count)
        for cluster in clusters {
            var x = min(max(cluster.left, lo), max(lo, hi - cluster.width))
            for i in cluster.first...cluster.last {
                lefts[i] = x
                x += widths[i] + gap
            }
        }
        return lefts
    }
}

/// Pauses the moving layer while the office is scrolled out of view.
private struct OfficeScrollVisibility: ViewModifier {
    @Binding var visible: Bool
    func body(content: Content) -> some View {
        if #available(macOS 15.0, iOS 18.0, *) {
            content.onScrollVisibilityChange(threshold: 0.02) { visible = $0 }
        } else {
            // macOS 14 / iOS 17: compare the frame with the visible bounds of the enclosing scroll view.
            content.onGeometryChange(for: Bool.self) { proxy in
                guard let bounds = proxy.bounds(of: .scrollView) else { return true }
                return bounds.intersects(CGRect(origin: .zero, size: proxy.size))
            } action: { visible = $0 }
        }
    }
}

private struct OfficeHitStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.contentShape(Rectangle())
    }
}

/// The floor: the plate's quiet dot grid, one dot every 8 sprite pixels.
private struct OfficeFloorDots: View {
    let step: CGFloat
    let origin: CGPoint

    var body: some View {
        Canvas { ctx, size in
            guard step >= 6 else { return }
            var dots = Path()
            let radius: CGFloat = isMac ? 0.9 : 0.85
            let startX = origin.x.truncatingRemainder(dividingBy: step) + step / 2
            var y = origin.y + step / 2
            while y < size.height {
                var x = startX
                while x < size.width {
                    dots.addEllipse(in: CGRect(x: x - radius, y: y - radius, width: radius * 2, height: radius * 2))
                    x += step
                }
                y += step
            }
            ctx.fill(dots, with: .color(CE.wash.opacity(0.045)))
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// The desks and chairs. Redrawn only when the map or the theme's furniture colours change.
private struct OfficeStaticLayer: View, Equatable {
    let map: OfficeMap
    let revision: Int
    let pixel: CGFloat
    let theme: String

    nonisolated static func == (a: OfficeStaticLayer, b: OfficeStaticLayer) -> Bool {
        a.revision == b.revision && a.pixel == b.pixel && a.theme == b.theme
    }

    var body: some View {
        Canvas { ctx, _ in
            ctx.scaleBy(x: pixel, y: pixel)
            OfficeRenderer.drawStatic(&ctx, map: map)
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

// MARK: - Nameplate

/// The session name on the outer side of its desk's row, with the state dot and, while decisions wait for the CEO,
/// their count at the trailing end. An asleep or absent member's plate recedes; the count never does.
private struct OfficeNameplate: View {
    @Environment(AppStore.self) private var store
    @Environment(\.sidePanel) private var panel
    let member: Member?
    var decisions = 0
    var delivery: MemberDeliverySummary? = nil

    var body: some View {
        // Never below the web's smallest word size (11.5-12px): name 12, marks 10, about 20pt tall.
        // 깔끔: a white pill without a line, name 13, a dot only while the state says something.
        let clean = CE.borderless
        let shape = RoundedRectangle(cornerRadius: clean ? 11 : CERadius.r(6), style: .continuous)
        let away = member.map { officeDim($0.status) } ?? true
        let counted = member != nil && decisions > 0
        HStack(spacing: 5) {
            if let member {
                HStack(spacing: 5) {
                    if !clean || !["idle", "asleep"].contains(officeStateKey(member)) { dot(officeStateKey(member)) }
                    // iPhone and the side panel: four desks share a row, so a name may take two short lines rather than end in "…".
                    // 0.3.1(A13): 비서 모드의 PM 은 'PM'(이름이 직급과 같으면 직급 꼬리표를 겹쳐 달지 않는다).
                    let name = store.displayName(member)
                    Text(name).font(.ceSystem(size: clean ? 13 : isMac && panel == nil ? 12 : 11.5, weight: clean ? .medium : .semibold)).foregroundStyle(away ? CE.ink2 : CE.ink)
                        .lineLimit(isMac && panel == nil ? 1 : 2).truncationMode(.tail)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    if member.kind != "worker", !name.contains(store.rankTitle(member)) {
                        Text(store.rankTitle(member)).font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(clean ? CE.ink2 : CE.accent)
                            .padding(.horizontal, 4).padding(.vertical, 1)
                            .background(clean ? CE.wash.opacity(0.08) : CE.accent.opacity(0.18), in: RoundedRectangle(cornerRadius: CERadius.r(3.5), style: .continuous))
                            .fixedSize()
                    }
                }
                .opacity(away ? 0.78 : 1)
                if let delivery, delivery.needsOwnerCount > 0 {
                    if isMac {
                        ViewThatFits(in: .horizontal) {
                            Text("전달 확인 \(DeliveryInfo.badgeCount(delivery.needsOwnerCount))")
                                .font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(CE.attention).fixedSize()
                            Image(systemName: "exclamationmark.circle").font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(CE.attention)
                        }
                    } else {
                        Image(systemName: "exclamationmark.circle").font(.ceSystem(size: 10, weight: .bold)).foregroundStyle(CE.attention)
                    }
                }
                if counted && isMac { count }
            } else {
                Text("새 팀장 자리").font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink3).lineLimit(1)
                    .opacity(0.78)
            }
        }
        // The count capsule sits as far in from the trailing edge as from the top and bottom.
        .padding(.leading, clean ? 8 : 6).padding(.trailing, counted && isMac ? 3 : clean ? 8 : 6).padding(.vertical, 3)
        // Other themes: the theme's surface (a dark plate on a light card would leave its dark name text unreadable).
        .background(Self.fill(away: away), in: shape)
        // On a dark plate the white wash is see-through: the plate's own colour under it keeps a walker behind the name.
        .background(clean ? CE.palette.leadBubble : Color.clear, in: shape)
        .overlay {
            if clean {
                EmptyView()
            } else if member == nil {
                shape.strokeBorder(CE.wash.opacity(0.125), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
            } else {
                shape.strokeBorder(CE.wash.opacity(away ? 0.04 : 0.09), lineWidth: 1)
            }
        }
        .overlay(alignment: .topTrailing) {
            if counted && !isMac { count.offset(x: 5, y: -6) }
        }
    }

    private static func fill(away: Bool) -> Color {
        if CE.isStandard { return Color(hex: 0x0E0A1F).opacity(away ? 0.25 : 0.5) }
        return CE.borderless ? CE.controlFill : CE.surface.opacity(away ? 0.7 : 0.94)
    }

    /// Decisions waiting for the CEO (결재): an app-style count capsule in the attention colour (깔끔: ink).
    private var count: some View {
        Text(decisions > 9 ? "9+" : "\(decisions)")
            .font(.ceSystem(size: 10, weight: .bold)).monospacedDigit()
            .foregroundStyle(CE.isStandard ? Color(hex: 0x2B1708) : CE.borderless ? CE.onAccent : CE.onStatus)
            .padding(.horizontal, 4)
            .frame(minWidth: CE.borderless ? 16 : 14, minHeight: CE.borderless ? 16 : 14)
            .background(CE.borderless ? CE.accentFill : CE.attention, in: CECapsule())
            .fixedSize()
    }

    private func dot(_ status: String) -> some View {
        OfficeStateDot(status: status, size: 6)
    }
}

private struct OfficeContextPreview: View {
    @Environment(AppStore.self) private var store
    let member: Member

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                OfficeStateDot(status: officeStateKey(member), size: 8)
                    .alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
                Text(store.displayName(member)).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                Text(officeStateLabel(member)).font(CEFont.meta.weight(.semibold))
                    .foregroundStyle(member.presentedStatus == "idle" ? CE.ink3 : MemberStatusInfo(member).tone.color)
                    .lineLimit(1).fixedSize()
            }
            Text(officeDetail(member)).font(CEFont.note).foregroundStyle(member.status == "error" ? CE.danger : CE.ink2)
                .lineSpacing(CELeading.note).lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .frame(width: 300, alignment: .leading)
        .background(CE.plateRaisedSolid)
    }
}

// MARK: - Bench

/// Members without a desk (past `OfficeSeating.workerDesks`, the longest unused): one quiet row of small plates under the
/// scene, most recently active first, each opening the member's detail. Working again brings a member back to a desk.
private struct OfficeBench: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.sidePanel) private var panel
    let members: [Member]
    let decisions: [String: Int]
    let open: (String) -> Void

    private static let explanation = String(localized: "오래 쉬어 책상을 비운 팀장입니다. 일을 맡기면 다시 자리에 앉습니다.")

    var body: some View {
        let _ = followRelativeTimes(panel == nil ? store : nil, visible: tabVisible)
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            HStack(spacing: 5) {
                Text("자리 비움").font(.ceSystem(size: 12.5, weight: .semibold)).foregroundStyle(CE.ink2)
                Text("\(members.count)").font(.ceSystem(size: 12.5)).foregroundStyle(CE.ink3).monospacedDigit()
            }
            .fixedSize()
            .help(Self.explanation)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(String(localized: "자리 비움 \(members.count)명. ") + Self.explanation)
            TeamWrapLayout(spacing: 8, lineSpacing: 8) {
                ForEach(members) { member in plate(member) }
            }
        }
        .padding(.horizontal, isMac ? 2 : 4)
    }

    private func plate(_ member: Member) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(8), style: .continuous)
        let count = decisions[member.id] ?? 0
        let when = member.lastActiveAt.map { relativeTime($0) }
        let fill = CE.isStandard ? Color(hex: 0x0E0A1F).opacity(0.3) : CE.borderless ? CE.controlFill : CE.surface.opacity(0.9)
        return Button { open(member.id) } label: {
            HStack(spacing: 6) {
                OfficeStateDot(status: officeStateKey(member), size: 6)
                Text(store.displayName(member)).font(.ceSystem(size: 12.5, weight: .semibold)).foregroundStyle(CE.ink2).lineLimit(1)
                if let when, !when.isEmpty {
                    Text(when).font(.ceSystem(size: 11.5)).foregroundStyle(CE.ink3).monospacedDigit().lineLimit(1)
                }
                if count > 0 {
                    Text(count > 9 ? "9+" : "\(count)")
                        .font(.ceSystem(size: 10, weight: .bold)).monospacedDigit()
                        .foregroundStyle(CE.isStandard ? Color(hex: 0x2B1708) : CE.borderless ? CE.onAccent : CE.onStatus)
                        .padding(.horizontal, 4)
                        .frame(minWidth: 14, minHeight: 14)
                        .background(CE.borderless ? CE.accentFill : CE.attention, in: CECapsule())
                }
            }
            .fixedSize()
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(fill, in: shape)
            .overlay { if !CE.borderless { shape.strokeBorder(CE.wash.opacity(0.07), lineWidth: 1) } }
            .frame(minHeight: isMac ? nil : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help("\(store.displayName(member)) · \(officeStateLabel(member))" + (when.map { String(localized: " · 마지막 작업 \($0)") } ?? "") + "\n" + Self.explanation)
        .accessibilityLabel([store.displayName(member), officeStateLabel(member), when.map { String(localized: "마지막 작업 \($0)") }, count > 0 ? String(localized: "결재 \(count)건") : nil]
            .compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint(OfficeRoomText.detail(store))
    }
}

// MARK: - Message box

/// A flat plate under the scene: name · state, then what the member is doing (one line on Mac, two on iPhone).
/// Hovered, else selected, else it cycles every ~6s through who needs the CEO, then who works. Tapping it opens
/// that member's detail.
struct OfficeMessageBox: View {
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.ceTabVisible) private var tabVisible
    let subject: Member?
    let queue: [Member]
    let decisions: [String: Int]
    let compactAt: Int
    let still: Bool
    /// 0.3.1(A13): 화면 이름(비서 모드의 PM 은 'PM'). 없으면 저장된 이름.
    var displayName: @MainActor (Member) -> String = { $0.name }
    let open: (String) -> Void

    /// Hovered or selected, else whoever needs the CEO most. It does not rotate: a line that changes while it is
    /// being read (every 6 s before) is worse than one that waits for a hover or a click.
    private var member: Member? { subject ?? queue.first }

    var body: some View {
        let _ = followRelativeTimes(store, visible: tabVisible)
        let member = member
        let line = member.map(officeDetail) ?? String(localized: "모두 쉬는 중입니다.")
        let key = (member?.id ?? "-") + "|" + (member?.status ?? "") + "|" + line
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        Button {
            if let member { open(member.id) }
        } label: {
            ZStack(alignment: .leading) {
                content(member, line: line)
                    .id(key)
                    .transition(.opacity)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 14).padding(.vertical, 10)
            .frame(minHeight: isMac ? 44 : 52)
            .background(CE.wash.opacity(0.04), in: shape)
            .overlay { if !CE.borderless { shape.strokeBorder(CE.wash.opacity(0.07), lineWidth: 1) } }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(member == nil)
        .animation(still ? nil : .easeInOut(duration: 0.18), value: key)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(officeBubbleAccessibilityLabel(member, line: line))
        .accessibilityHint(member == nil ? "" : store?.roomsHidden == true ? String(localized: "상세 보기") : String(localized: "대화방 정보 보기"))
    }

    @ViewBuilder private func content(_ member: Member?, line: String) -> some View {
        // Web member card: name 15.5/650, state pill 12.5/600, what it does 14/1.45 ink-1 (here ink2 under the name).
        let detail = Text(line)
            .font(.ceSystem(size: isMac ? 13.5 : 14))
            .foregroundStyle(member == nil ? CE.ink3 : (member?.status == "error" ? CE.danger : CE.ink2))
            .lineSpacing(isMac ? 0 : CELeading.spacing(14, 1.45))
            .lineLimit(isMac ? 1 : 2)
            .truncationMode(.tail)
            .layoutProbe("office.bubble.detail")
        if let member {
            let count = decisions[member.id] ?? 0
            let due: Int? = member.contextPct.flatMap { pct in
                let value = Int(min(max(pct, 0), 100).rounded())
                return value >= compactAt ? value : nil
            }
            let time = relativeTime(member.nowAt)
            #if os(macOS)
            ViewThatFits(in: .horizontal) {
                macRow(member, extra: extras(count: count, due: due, long: true), detail: detail, time: time)
                macRow(member, extra: extras(count: count, due: due, long: false), detail: detail, time: time)
            }
            #else
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    ViewThatFits(in: .horizontal) {
                        title(member, extra: extras(count: count, due: due, long: true))
                        title(member, extra: extras(count: count, due: due, long: false))
                        title(member, extra: nil)
                    }
                    Spacer(minLength: 0)
                    stamp(time)
                }
                detail.fixedSize(horizontal: false, vertical: true)
            }
            #endif
        } else {
            detail
        }
    }

    #if os(macOS)
    /// Mac 한 줄: 이름 · 상태 다음에 하는 일(12 띄움). 상태 글이 없으면(서브에이전트만 일함) '이름 · 서브에이전트 N개 · 마지막: …'으로,
    /// 점 양옆은 이름 줄과 같은 6 이다(N5).
    @ViewBuilder private func macRow(_ member: Member, extra: String?, detail: some View, time: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            if officeBubbleShowsState(member) {
                title(member, extra: extra); detail
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 6) { title(member, extra: extra); dot; detail }
            }
            Spacer(minLength: 0); stamp(time)
        }
    }
    #endif

    private var dot: some View { Text("·").font(.ceSystem(size: 13)).foregroundStyle(CE.ink3) }

    /// When the member last reported (the web card's time), quiet at the trailing edge.
    @ViewBuilder private func stamp(_ time: String) -> some View {
        if !time.isEmpty {
            Text(time).font(.ceSystem(size: 12)).foregroundStyle(CE.ink3).monospacedDigit().lineLimit(1).fixedSize()
        }
    }

    private func title(_ member: Member, extra: String?) -> some View {
        let info = MemberStatusInfo(member)
        let showsState = officeBubbleShowsState(member)
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(displayName(member)).font(.ceSystem(size: isMac ? 14 : 15, weight: .semibold)).foregroundStyle(CE.ink).lineLimit(1)
                .layoutProbe("office.bubble.name")
            if showsState {
                dot
                Text(officeStateLabel(member)).font(.ceSystem(size: isMac ? 12.5 : 13, weight: .semibold))
                    .foregroundStyle(member.presentedStatus == "idle" ? CE.ink3 : info.tone.color)
                    .lineLimit(1).fixedSize()
                    .layoutProbe("office.bubble.state")
            }
            if let extra {
                // 상태 글이 없으면 '이름 · 결재 1건'(N5).
                if !showsState { dot }
                Text(extra).font(.ceSystem(size: isMac ? 12.5 : 13, weight: .semibold)).foregroundStyle(CE.attention).lineLimit(1).fixedSize()
                    .padding(.leading, showsState ? 4 : 0)
            }
        }
        .fixedSize(horizontal: true, vertical: false)
    }

    private func extras(count: Int, due: Int?, long: Bool) -> String? {
        var parts: [String] = []
        if count > 0 { parts.append(String(localized: "결재 \(count)건")) }
        if let due { parts.append(long ? String(localized: "문맥 \(due)% 사용 · 압축 권장") : String(localized: "문맥 \(due)%")) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

// MARK: - 지금 list

/// Everyone awake, one row each, under the message box: what the web's member cards showed at once (who, what it is
/// doing, open decisions, when it last reported). Mac: one line (dot · name · what · 결재 · time); iPhone: the name line,
/// then up to two lines of what, with those who rest folded into one line under the scene (`foldsResting`). Hovering a
/// row lights that member's desk; a row opens the member's detail.
private struct OfficeNowList: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    let members: [Member]
    let decisions: [String: Int]
    let selected: String?
    /// iPhone and the side panel: a row says so once the context passes this (the older Mac screen says it in the message box).
    var compactAt = 101
    var foldsResting = false
    /// 장면에서 마우스를 올린 사람. 그 줄도 함께 켠다.
    var lit: String?
    let hover: (String, Bool) -> Void
    let open: (String) -> Void
    @ScaledMetric(relativeTo: .subheadline) private var nameWidth: CGFloat = 120
    @State private var restingOpen = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.sidePanel) private var panel
    private var awake: Int { members.count { $0.status != "asleep" } }

    private func rests(_ member: Member) -> Bool {
        // PM 에게 직접 말하기와 전달되지 않은 말은 접힌 줄 안에 숨기지 않는다.
        !OfficeRoomText.staysListed(member, store: store) && !MemberStatusInfo.isUncertain(member) && ["idle", "asleep"].contains(member.presentedStatus)
    }

    #if os(iOS)
    /// Nothing is listed (a lead alone with its 비서, both fine): no empty plate.
    @ViewBuilder var body: some View {
        let _ = followRelativeTimes(store, visible: tabVisible)
        if !members.isEmpty { TeamListSurface { phone } }
    }

    private var phone: some View {
        VStack(alignment: .leading, spacing: 0) {
            if foldsResting {
                let resting = members.filter { rests($0) }, busy = members.filter { !rests($0) }
                if !busy.isEmpty {
                    title("지금 하는 일").accessibilityLabel("지금 하는 일, \(busy.count)명")
                    rows(busy)
                }
                if !resting.isEmpty {
                    restingLine(resting.count)
                    if restingOpen { rows(resting) }
                }
            } else if members.contains(where: { $0.kind == "secretary" }) {
                // 0.3.4: 비서가 있으면 비서·PM 과 팀장을 두 묶음으로 가른다(비서는 팀장이 아니다).
                rows(members.filter { $0.kind == "secretary" } + members.filter { OfficeView.tier($0) == 1 })
                let team = members.filter { $0.kind == "worker" }
                if !team.isEmpty {
                    title("팀장").padding(.top, 8)
                    rows(team)
                }
            } else {
                rows(members)
            }
        }
    }

    private func title(_ text: LocalizedStringKey) -> some View {
        Text(text).font(CEFont.title).foregroundStyle(CE.ink)
            .padding(.horizontal, 4).padding(.top, 10).padding(.bottom, 2)
            .accessibilityAddTraits(.isHeader)
    }

    private func restingLine(_ count: Int) -> some View {
        Button {
            withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { restingOpen.toggle() }
        } label: {
            HStack(spacing: 6) {
                Text("쉬는 중").foregroundStyle(CE.ink2)
                Text("\(count)").foregroundStyle(CE.ink3).monospacedDigit()
                Spacer(minLength: 8)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CE.ink3)
                    .rotationEffect(.degrees(restingOpen ? 90 : 0))
                    .accessibilityHidden(true)
            }
            .font(CEFont.body)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityValue(restingOpen ? "펼침" : "접힘")
    }
    #else
    var body: some View {
        // 칸에서는 시각을 1분마다만 맞춘다. 상관없는 상태가 와도 목록을 다시 셈하지 않는다.
        let _ = followRelativeTimes(panel == nil ? store : nil, visible: tabVisible)
        if panel == nil { grouped } else if !CE.macClean { flat } else if !members.isEmpty { flat.padding(.top, 6).panelCard() }
    }

    /// '현황' 칸: 카드 없는 44 줄. 쉬는 사람은 이름만 한 줄에 모으고, 누르면 줄로 편다.
    @ViewBuilder private var flat: some View {
        let resting = members.filter { rests($0) }, busy = members.filter { !rests($0) }
        VStack(alignment: .leading, spacing: 0) {
            if !busy.isEmpty {
                // 마우스가 목록 위에 있는 동안 차례가 바뀌어 다른 사람이 눌리지 않게 한다.
                SteadyRows(rows: busy) { list in rows(list) }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("지금 하는 일, \(busy.count)명")
            }
            if !resting.isEmpty {
                Button { withAnimation(CEMotion.use(CEMotion.fold, reduce: reduceMotion)) { restingOpen.toggle() } } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text("쉬는 중").foregroundStyle(CE.ink3).fixedSize()
                        Text(verbatim: resting.map { store.displayName($0) }.joined(separator: ", ")).foregroundStyle(CE.ink2)
                            .lineLimit(1).truncationMode(.tail)
                            .opacity(restingOpen ? 0 : 1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right").font(.ceSystem(size: 11, weight: .semibold)).foregroundStyle(CE.ink3)
                            .rotationEffect(.degrees(restingOpen ? 90 : 0)).accessibilityHidden(true)
                    }
                    .font(CEFont.secondary)
                    .padding(.horizontal, 8)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(RowButtonStyle(radius: CE.macClean ? CERadius.control : CERadius.row))
                .padding(.horizontal, -8)
                .help(resting.map { store.displayName($0) }.joined(separator: ", "))
                .accessibilityLabel("쉬는 중 \(resting.count)명")
                .accessibilityValue(restingOpen ? "펼침" : "접힘")
                if restingOpen { rows(resting).transition(.opacity) }
            }
        }
    }

    private var grouped: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("지금 하는 일").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2)
                Text("\(awake)").font(CEFont.meta).foregroundStyle(CE.ink3).monospacedDigit()
            }
            .padding(.horizontal, isMac ? 2 : 4)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("지금 하는 일, \(awake)명")
            .accessibilityAddTraits(.isHeader)
            // 0.3.4: 비서가 있으면 비서·PM 과 팀장을 두 묶음으로 가른다(비서는 팀장이 아니다).
            if members.contains(where: { $0.kind == "secretary" }) {
                rows(members.filter { $0.kind == "secretary" } + members.filter { OfficeView.tier($0) == 1 })
                let team = members.filter { $0.kind == "worker" }
                if !team.isEmpty {
                    Text("팀장").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink2)
                        .padding(.horizontal, isMac ? 2 : 4).padding(.top, 10)
                        .accessibilityAddTraits(.isHeader)
                    rows(team)
                }
            } else {
                rows(members)
            }
        }
    }
    #endif

    private func rows(_ list: [Member]) -> some View {
        let clean = CE.macClean && panel != nil
        return VStack(spacing: clean ? 8 : 0) {
            ForEach(Array(list.enumerated()), id: \.element.id) { index, member in
                if index > 0, panel == nil, isMac || !CE.borderless { Rectangle().fill(CE.line).frame(height: 1).padding(.horizontal, 10) }
                row(member)
                    .overlay(alignment: .bottom) { if panel != nil, !clean { Rectangle().fill(CE.line).frame(height: 1) } }
            }
        }
        // Row text lines up with the header text; the hover fill reaches a little past it.
        .padding(.horizontal, isMac ? -8 : -6)
    }

    /// 팀 칸을 없앤 화면에서는 줄 아래에 최근 보고와 PM 에게 직접 말하기가 붙는다. 그 밖에는 앞 판의 줄 그대로다.
    @ViewBuilder private func row(_ member: Member) -> some View {
        if store.roomsHidden, store.takesDirectWords(member.id) {
            VStack(alignment: .leading, spacing: 0) {
                mainRow(member)
                OfficeRecordLines(member: member, inset: panel != nil ? 26 : isMac ? 28 + nameWidth + 10 : 28)
            }
        } else { mainRow(member) }
    }

    private func mainRow(_ member: Member) -> some View {
        let info = MemberStatusInfo(member)
        let count = decisions[member.id] ?? 0
        let time = relativeTime(member.nowAt)
        let detail = officeDetail(member)
        let due = member.contextPct.map { Int(min(max($0, 0), 100).rounded()) }.flatMap { $0 >= compactAt ? $0 : nil }
        let dueText = due.map { String(localized: "문맥 \($0)%") } ?? ""
        let asleep = member.status == "asleep"
        let quiet = asleep || ["idle", "offline"].contains(member.presentedStatus)
        let urgent = ["waiting", "blocked", "error"].contains(member.status)
        // Who needs the CEO says so before what it is doing; the error itself is the line for a failed session.
        let lead = urgent && member.status != "error" ? Text("\(officeStateLabel(member)) · ").foregroundStyle(info.tone.color).fontWeight(.semibold)
            : asleep ? Text("\(officeStateLabel(member)) · ").foregroundStyle(CE.ink3) : Text("")
        // 칸에서는 결재가 하는 일 앞에 온다.
        let asks = panel != nil && count > 0 ? Text(verbatim: String(localized: "결재 \(count)건") + " ").foregroundStyle(CE.attention).fontWeight(.semibold) : Text("")
        let what = asks + lead + Text(detail).foregroundStyle(member.status == "error" ? CE.danger : (quiet ? CE.ink3 : CE.ink2))
        return Button { open(member.id) } label: {
            Group {
                if isMac {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        OfficeStateDot(status: officeStateKey(member), size: 8)
                            .frame(width: 8)
                            .alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
                        Text(store.displayName(member)).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                            .frame(width: nameWidth, alignment: .leading)
                        what.font(CEFont.note).lineLimit(1).truncationMode(.tail)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if count > 0, panel == nil { decisionMark(count) }
                        if due != nil, panel != nil { Text(dueText).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.attention).lineLimit(1).fixedSize() }
                        if !time.isEmpty { stamp(time) }
                    }
                } else {
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        OfficeStateDot(status: officeStateKey(member), size: 8)
                            .frame(width: 8)
                            .alignmentGuide(.firstTextBaseline) { $0.height / 2 + 5 }
                        VStack(alignment: .leading, spacing: 3) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(store.displayName(member)).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1)
                                if count > 0 { decisionMark(count) }
                                if due != nil { Text(dueText).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.attention).lineLimit(1).fixedSize() }
                                Spacer(minLength: 8)
                                if !time.isEmpty { stamp(time) }
                            }
                            what.font(CEFont.note).lineSpacing(CELeading.note).lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            .padding(.horizontal, panel == nil ? 10 : 8).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle(selected: selected == member.id, radius: CE.macClean ? CERadius.control : CERadius.row))
        .background { if lit == member.id { RoundedRectangle(cornerRadius: CE.macClean ? CERadius.control : CERadius.row, style: .continuous).fill(CE.wash.opacity(0.05)) } }
        .contextMenu { TeamSessionMenu(member: member) }
        .onHover { hover(member.id, $0) }
        .help(info.explanation)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([member.name, officeStateLabel(member), detail, count > 0 ? String(localized: "결재 \(count)건") : "",
                             dueText, time]
            .filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityHint(OfficeRoomText.detail(store))
        .accessibilityAddTraits(selected == member.id ? [.isSelected] : [])
    }

    private func decisionMark(_ count: Int) -> some View {
        Text("결재 \(count)").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.attention).monospacedDigit()
            .lineLimit(1).fixedSize()
    }

    private func stamp(_ time: String) -> some View {
        Text(time).font(isMac ? CEFont.caption : CEFont.secondary).foregroundStyle(CE.ink3).monospacedDigit().lineLimit(1).fixedSize()
    }
}

/// 팀 화면이 팀장 대화방을 부르던 말. 없앤 화면에서는 최근 보고와 상세를 말한다.
@MainActor enum OfficeRoomText {
    static func open(_ store: AppStore, _ member: Member) -> String {
        guard store.roomsHidden else { return String(localized: "대화방 열기") }
        return store.takesDirectWords(member.id) ? String(localized: "최근 보고 보기") : String(localized: "대화 보기")
    }
    static func instruct(_ store: AppStore, _ member: Member) -> String {
        store.roomsHidden && store.isSecretaryPM(member) ? SecretaryText.pmDirect : String(localized: "지시")
    }
    static func detail(_ store: AppStore) -> String { store.roomsHidden ? String(localized: "상세 보기") : String(localized: "대화방 정보 보기") }
    /// 자거나 쉬어도 목록에 그대로 두는 사람: PM(직접 말하기가 이 줄에 있다), 전달되지 않은 말이나 쓰던 글이 있는 팀장.
    static func staysListed(_ member: Member, store: AppStore) -> Bool {
        guard store.roomsHidden, store.takesDirectWords(member.id) else { return false }
        return store.isSecretaryPM(member) || store.directWordProblems[member.id] != nil
            || chatHasDraft(store.drafts, project: store.selectedProjectID, target: member.id)
    }
}

/// 팀 화면의 한 사람 아래 줄들: 전달되지 않은 말과 쓰던 글, 최근 보고 한 줄(누르면 한 장), PM 이면 'PM에게 직접 말하기'.
private struct OfficeRecordLines: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let member: Member
    let inset: CGFloat

    var body: some View {
        let report = store.lastReports[member.id]
        let problem = store.directWordProblems[member.id]
        let draft = chatHasDraft(store.drafts, project: store.selectedProjectID, target: member.id)
        let pm = store.isSecretaryPM(member)
        VStack(alignment: .leading, spacing: 0) {
            if let problem {
                line { router.showMember(member.id) } label: {
                    ChatProblemMark(kind: problem)
                    Text(problem == "failed" ? "전달하지 못한 말이 있습니다" : "보류된 말이 있습니다").font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(1)
                }
            }
            if let report {
                line { router.showRecord(messageID: report.id) } label: {
                    if !report.kind.isEmpty { Tag(messageKindLabel(report.kind), tone: messageKindTone(report.kind)) }
                    Text(headline(report)).font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(1)
                    Text(relativeTime(report.at)).font(CEFont.caption).foregroundStyle(CE.ink3).monospacedDigit().lineLimit(1).fixedSize()
                    Image(systemName: "chevron.right").font(.ceSystem(size: 9.5, weight: .semibold)).foregroundStyle(CE.ink3).accessibilityHidden(true)
                }
                .accessibilityHint(String(localized: "최근 보고 보기"))
            }
            if pm || draft {
                Button { router.writeDirectly(to: member.id) } label: {
                    Label(pm ? (draft ? String(localized: "PM에게 쓰던 글") : SecretaryText.pmDirect) : String(localized: "쓰던 글 이어 쓰기"), systemImage: "square.and.pencil")
                }
                .ceSecondaryButton().controlSize(.small)
                .help(pm ? String(localized: "비서를 거치지 않고 PM에게 바로 보냅니다") : String(localized: "쓰던 글이 있습니다"))
                .padding(.top, 2).padding(.bottom, 10)
            }
        }
        .padding(.leading, inset).padding(.trailing, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func line<Content: View>(_ action: @escaping () -> Void, @ViewBuilder label: () -> Content) -> some View {
        Button(action: action) {
            HStack(spacing: 8) { label() }
                .frame(maxWidth: .infinity, minHeight: isMac ? 28 : 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
    }

    /// 보고의 제목이나 첫 줄. 바로 위 줄이 같은 말을 하고 있으면 되풀이하지 않는다.
    private func headline(_ report: Message) -> String {
        let title = plainOneLine(report.title)
        let text = title.isEmpty ? report.body.components(separatedBy: .newlines).map(plainOneLine).first { !$0.isEmpty } ?? "" : title
        return text.isEmpty || text == plainOneLine(member.now) ? String(localized: "최근 보고 보기") : text
    }
}

#if os(macOS)
/// '현황' 칸에서 장면이 앉는 옅은 면.
/// Mac 깔끔은 제목과 상태 수, 자리 비운 사람까지 한 카드다. 어느 쪽이든 그림이 쓰는 폭은 480 이다.
private struct OfficePanelStage<Header: View, Bench: View>: ViewModifier {
    let on: Bool
    @ViewBuilder let header: Header
    @ViewBuilder let bench: Bench
    func body(content: Content) -> some View {
        if on, CE.macClean {
            VStack(alignment: .leading, spacing: 10) {
                header.padding(.horizontal, 4)
                content
                bench.padding(.horizontal, 2).padding(.bottom, 4)
            }
            .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, 10)
            .background { MacCardFill(shape: RoundedRectangle(cornerRadius: CERadius.card, style: .continuous)) }
            .environment(\.ceInsideGlass, true)
            .padding(.top, PanelCardMetrics.gap)
        } else if on {
            content.padding(.horizontal, 6).padding(.vertical, 10)
                .background(CE.borderless ? CE.palette.leadBubble : CE.wash.opacity(0.035), in: RoundedRectangle(cornerRadius: CERadius.card, style: .continuous))
        } else { content }
    }
}
#endif

#if os(iOS)
/// The scene's own plate on iPhone: one quiet surface around the drawing, nothing else on it.
private struct OfficePhoneStage: ViewModifier {
    func body(content: Content) -> some View {
        Plate(padding: 0, radius: CERadius.plate) {
            content.padding(.horizontal, 10).padding(.vertical, 12)
        }
    }
}

/// One line over the scene: who is doing something or needs something. Resting members are left out (they are counted
/// under the scene); when that leaves nobody, it says so.
private struct OfficePhoneCounts: View {
    let counts: [OfficeCount]

    var body: some View {
        let shown = counts.filter { !["idle", "asleep"].contains($0.status) }
        Group {
            if shown.isEmpty {
                Text("모두 쉬는 중").font(CEFont.secondary).foregroundStyle(CE.ink2)
            } else {
                TeamWrapLayout(spacing: 14, lineSpacing: 6) {
                    ForEach(shown, id: \.self) { OfficeCountItem(item: $0) }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(counts.map { "\($0.label) \($0.count)" }.joined(separator: ", "))
    }
}
#endif

// MARK: - Header

struct OfficeCount: Hashable {
    let status: String
    let label: String
    let count: Int
}

private struct OfficeCountItem: View {
    let item: OfficeCount

    var body: some View {
        HStack(spacing: 5) {
            OfficeStateDot(status: item.status, size: 7)
            Text(item.label).foregroundStyle(isMac ? CE.ink3 : CE.ink2)
            Text("\(item.count)").monospacedDigit().fontWeight(.semibold).foregroundStyle(isMac ? CE.ink2 : CE.ink)
        }
        .font(CEFont.secondary)
        .lineLimit(1)
        .fixedSize()
    }
}

/// Mac: the office card's title row. (iPhone: the bar's "+" and `OfficePhoneCounts`.)
private struct OfficeHeader: View {
    let counts: [OfficeCount]
    let showsAdd: Bool
    let canAdd: Bool
    let help: String
    /// '현황' 칸: 제목이 '팀 n' 이다.
    var team: Int?
    let add: () -> Void

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .center, spacing: 12) {
                title
                if !counts.isEmpty { summary.fixedSize() }
                Spacer(minLength: 8)
                addButton
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .center, spacing: 10) {
                    title
                    Spacer(minLength: 8)
                    addButton
                }
                if !counts.isEmpty { summary }
            }
        }
    }

    @ViewBuilder private var title: some View {
        if let team {
            let clean = CE.macClean
            HStack(spacing: 7) {
                Text("팀").font(.ceSystem(size: clean ? 14 : 13, weight: .semibold)).foregroundStyle(clean ? CE.ink : CE.ink2)
                Text(verbatim: "\(team)").font(.ceSystem(size: clean ? 14 : 13)).monospacedDigit().foregroundStyle(CE.ink3)
            }
            .fixedSize()
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
        } else { officeTitle }
    }

    private var officeTitle: some View {
        Text("사무실").font(CEFont.section).foregroundStyle(CE.ink2).accessibilityAddTraits(.isHeader)
    }

    /// Quiet counts with the same state dots as the nameplates (Home's team line: label ink3, number ink2); wraps
    /// between items, never inside one.
    private var summary: some View {
        TeamWrapLayout(spacing: 14, lineSpacing: 6) {
            ForEach(counts, id: \.self) { OfficeCountItem(item: $0) }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(counts.map { "\($0.label) \($0.count)" }.joined(separator: ", "))
    }

    /// Web 직원 추가 is a glass button; in this card header it takes the dense size (32pt, 13.5 semibold, web gbtn--s).
    @ViewBuilder private var addButton: some View {
        if showsAdd {
            Button(action: add) { Label("팀장 추가", systemImage: "plus") }
                .ceSecondaryButton()
                .controlSize(.small)
                .disabled(!canAdd)
                .help(help)
        }
    }
}

// MARK: - Debug hooks

#if DEBUG
/// Review hooks for the read-only sample workspace (`--demo`), never in release builds:
/// `--office-members N` shows the first N sample members (1 = the lead alone), or pads the sample team with extra
/// work-named sessions up to N (for example 20). `--office-flip` swaps the two seats of every band column, which
/// puts the sample's attention members (waiting, blocked, error) in the bottom row. `--office-pixel P` draws a sprite
/// pixel as P points (for example 2.5, a Retina Mac's size, on a 1x screen). `--office-scale S` lays the office out as
/// on a screen of S device pixels per point (for example 2: a Retina Mac's layout, drawn on a 1x screen).
private enum OfficeDebug {
    static let count: Int? = {
        guard LaunchOptions.demo, let raw = LaunchOptions.value(after: "--office-members") else { return nil }
        return Int(raw)
    }()
    static let flip = LaunchOptions.demo && LaunchOptions.arguments.contains("--office-flip")
    static let pixel: CGFloat? = {
        guard LaunchOptions.demo, let raw = LaunchOptions.value(after: "--office-pixel"), let value = Double(raw),
              value >= 1, value <= 4 else { return nil }
        return CGFloat(value)
    }()
    static let scale: CGFloat? = {
        guard LaunchOptions.demo, let raw = LaunchOptions.value(after: "--office-scale"), let value = Double(raw),
              value >= 1, value <= 3 else { return nil }
        return CGFloat(value)
    }()

    static func members(_ list: [Member]) -> [Member] {
        let padded = pad(list)
        guard flip else { return padded }
        // Swap each top seat with the bottom seat facing it (workers only; the lead stays first).
        let leads = padded.filter { $0.kind != "worker" }
        var workers = padded.filter { $0.kind == "worker" }
        var i = 0
        while i + 1 < workers.count {
            workers.swapAt(i, i + 1)
            i += 2
        }
        return leads + workers
    }

    private static func pad(_ list: [Member]) -> [Member] {
        guard let count, count > 0, !list.isEmpty else { return list }
        if count <= list.count { return Array(list.prefix(count)) }
        // 예시 팀원의 이름·하는 일은 샘플 자료처럼 앱 화면 언어를 따른다(W).
        let extra: [(String, String, String)] = AppLanguage.current == .en ? [
            ("Coupons", "working", "Ordering how discount coupons apply"), ("Refunds", "idle", "Checking the partial refund flow"),
            ("Shipping Fees", "working", "Adding the shipping fee table by region"), ("Reward Points", "asleep", "Drafting the points rules"),
            ("Order History", "waiting", "Filters for the order history screen"), ("Notifications", "working", "Payment complete notification text"),
            ("Log Analysis", "idle", "Grouping payment failure logs"), ("Security Review", "blocked", "Checking how keys are stored"),
            ("Performance", "asleep", "First load of the checkout page"), ("Docs", "idle", "Integration docs outline"),
            ("Accessibility", "working", "Screen reader order for the pay button"), ("Pricing Display", "working", "Prices shown with tax"),
            ("Receipt Layout", "error", "Receipt PDF layout"),
        ] : [
            ("쿠폰 적용", "working", "할인 쿠폰 적용 순서 정리"), ("환불 처리", "idle", "부분 환불 흐름 점검"),
            ("배송비 계산", "working", "지역별 배송비 표 반영"), ("포인트 적립", "asleep", "적립 규칙 초안"),
            ("주문 내역", "waiting", "주문 내역 화면 필터"), ("알림 발송", "working", "결제 완료 알림 문구"),
            ("로그 분석", "idle", "결제 실패 로그 묶기"), ("보안 점검", "blocked", "키 보관 방식 확인"),
            ("속도 개선", "asleep", "결제 페이지 첫 화면 속도"), ("문서 정리", "idle", "연동 문서 목차"),
            ("접근성 점검", "working", "결제 버튼 읽기 순서"), ("가격 표시", "working", "세금 포함 가격 표시"),
            ("영수증 양식", "error", "영수증 PDF 양식"),
        ]
        var result = list
        var k = 0
        while result.count < count {
            let item = extra[k % extra.count]
            let suffix = k >= extra.count ? " \(k / extra.count + 1)" : ""
            result.append(Member(id: "m-extra-\(k)", projectId: list[0].projectId, handle: "extra\(k)", name: item.0 + suffix,
                                 role: item.0, cli: k.isMultiple(of: 2) ? "claude" : "codex", status: item.1, now: item.2,
                                 contextPct: k == 4 ? 84 : Double(10 + k * 5)))
            k += 1
        }
        return result
    }
}
#endif

/// Shared session shortcuts; refusals retain the server's ownership and delivery checks.
private struct TeamSessionMenu: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    #if os(macOS)
    @Environment(\.openWindow) private var openWindow
    #endif
    let member: Member
    private var busy: Bool { store.pendingActions.contains("member:\(member.id)") }
    var body: some View {
        if TerminalAvailability.supportsTerminal(member) {
            Button("터미널 열기", systemImage: "terminal") {
                #if os(macOS)
                openWindow(id: "terminal", value: member.id)
                #else
                router.openTerminal(member.id)
                #endif
            }.disabled(!store.canOpenTerminal(member))
            if ["asleep", "offline"].contains(member.status) {
                Button("깨우기", systemImage: "sunrise") { Task { _ = await store.memberAction(member, action: "resume") } }
                    .disabled(!store.canWrite || busy || store.terminalWake.members.contains(member.id))
            } else {
                Button("재우기", systemImage: "moon") { Task { _ = await store.sleepMember(member) } }
                    .disabled(!store.canWrite || busy)
                Button("문맥 압축", systemImage: "arrow.down.right.and.arrow.up.left") {
                    Task { _ = await store.memberAction(member, action: "compact") }
                }.disabled(!store.canWrite || busy)
            }
        }
    }
}

#if os(macOS)
/// Observe the containing window, never NSApp.keyWindow (which may be the terminal).
enum OfficeAnimationVisibility {
    static func allowsAnimation(isKeyWindow: Bool, occlusionState: NSWindow.OcclusionState) -> Bool {
        isKeyWindow && occlusionState.contains(.visible)
    }
}

private struct OfficeAnimationWindowReader: NSViewRepresentable {
    let changed: (Bool) -> Void

    func makeNSView(context: Context) -> OfficeAnimationWindowView {
        let view = OfficeAnimationWindowView()
        view.changed = changed
        return view
    }
    func updateNSView(_ view: OfficeAnimationWindowView, context: Context) { view.changed = changed }
}

private final class OfficeAnimationWindowView: NSView {
    var changed: ((Bool) -> Void)?

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        NotificationCenter.default.removeObserver(self)
        if let window {
            for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification,
                         NSWindow.didChangeOcclusionStateNotification] {
                // Selector observers are automatically removed when this view is deallocated.
                NotificationCenter.default.addObserver(self, selector: #selector(windowChanged), name: name, object: window)
            }
        }
        publishVisibility()
    }

    @objc private func windowChanged(_ notification: Notification) { publishVisibility() }

    private func publishVisibility() {
        // Moving into a window can happen during a SwiftUI update; publish on the next actor turn.
        // Read the current window then so a late notification cannot restart a detached office.
        Task { @MainActor [weak self] in
            guard let self else { return }
            changed?(window.map {
                OfficeAnimationVisibility.allowsAnimation(isKeyWindow: $0.isKeyWindow, occlusionState: $0.occlusionState)
            } ?? false)
        }
    }
}
#endif
