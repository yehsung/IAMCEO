import SwiftUI

// 0.5.0 요청 하나의 과정. 대화의 진행 카드를 누르면 iPhone 은 시트, Mac 은 오른쪽 비서 칸의 한 겹으로 열린다.
// 위에서부터 지금 상태와 걸린 시간, (막힘·끝이면) 까닭이나 결과, 지금 하는 일, 과정, 맡긴 내용. 두 화면의 내용과 차례는 같다.
// 열어 둔 동안에는 새 단계가 이어 붙고, 읽던 자리는 움직이지 않는다(RequestStepsPlace).

/// 화면에 쓰는 말.
enum RequestStepsText {
    static var title: String { String(localized: "과정 보기") }
    static var help: String { String(localized: "이 일의 과정 보기") }
    static var doing: String { String(localized: "지금 하는 일") }
    static var asked: String { String(localized: "맡긴 내용 보기") }
    static var loading: String { String(localized: "과정을 불러오는 중") }
    static var loadFailed: String { String(localized: "과정을 불러오지 못했어요") }
    static var more: String { String(localized: "더 보기") }
    static func count(_ total: Int) -> String { String(localized: "\(total)단계") }
    static func earlier(_ count: Int) -> String { String(localized: "앞 단계 \(count)개 더 보기") }
    static func detail(_ count: Int) -> String { String(localized: "세부 \(count)단계") }

    /// 맨 위의 상태.
    static func state(_ stage: OwnerRequestStage) -> String {
        RequestBoardText.stage(stage)
    }
    /// 상태 옆의 시간. 하는 일은 '2:46'처럼 흐르다가 한 시간이 넘으면 '2시간째', 막힌 일은 막힌 때부터(목록과 같다), 끝난 일은 걸린 시간.
    static func clock(_ request: OwnerRequest, now: Date) -> String? {
        guard ticks(request, now: now), let seconds = request.elapsed(now: now) else { return RequestBoardText.elapsed(request, now: now) }
        let whole = max(0, Int(seconds))
        return "\(whole / 60):\(String(format: "%02d", whole % 60))"
    }
    /// 초까지 보이는 동안인가.
    static func ticks(_ request: OwnerRequest, now: Date) -> Bool {
        !request.stage.isClosed && request.stage != .blocked && (request.elapsed(now: now) ?? 3600) < 3600
    }
    static func status(_ request: OwnerRequest, now: Date) -> String {
        [state(request.stage), clock(request, now: now)].compactMap { $0 }.joined(separator: " · ")
    }

    // 닫혀서 이름을 모르는 팀장은 '팀장'이라고만 한다. 진행 카드(RequestLiveSteps)도 이 말을 쓴다.
    static func assigned(_ name: String?, again: Bool = false) -> String {
        guard let name else { return again ? String(localized: "팀장에게 다시 맡겼어요") : String(localized: "팀장에게 맡겼어요") }
        return again ? String(localized: "\(name) 팀장에게 다시 맡겼어요") : String(localized: "\(name) 팀장에게 맡겼어요")
    }
    static func started(_ name: String?) -> String { name.map { String(localized: "\($0) 팀장이 시작했어요") } ?? String(localized: "팀장이 시작했어요") }
    static func finished(_ name: String?) -> String { name.map { String(localized: "\($0) 팀장이 마쳤어요") } ?? String(localized: "팀장이 마쳤어요") }

    /// 마디의 말과 그 아래 붙는 직원의 글. 모르는 마디는 없다.
    static func line(_ step: RequestStep, named: Bool = true) -> (title: String, detail: String?)? {
        let who = step.pm ? rankName("conductor", pm: true) : step.memberName ?? RequestBoardText.closedLead
        let text = step.text.map(plainOneLine).flatMap { $0.isEmpty ? nil : $0 }
        switch step.kind {
        case .handed: return (String(localized: "PM에게 넘겼어요"), nil)
        case .amended: return (String(localized: "말씀하신 조건을 더했어요"), nil)
        case .assigned: return (assigned(step.memberName, again: step.again), nil)
        case .started: return (step.pm ? String(localized: "PM이 시작했어요") : started(step.memberName), nil)
        case .news: return text.map { ($0, named ? who : nil) }
        case .blocked: return (String(localized: "막혔어요"), text)
        case .unblocked: return (String(localized: "막힌 일이 풀렸어요"), nil)
        case .reported: return (step.pm ? String(localized: "PM이 마쳤어요") : finished(step.memberName), text)
        case .done: return (String(localized: "끝났어요"), nil)
        case .dropped: return (String(localized: "취소했어요"), nil)
        case .work, .unknown: return nil
        }
    }

    /// 잔 단계: 직원이 적은 설명이 있으면 그 글, 없으면 갈래의 말.
    static func work(_ step: RequestWorkStep) -> String {
        let text = step.text.map(plainOneLine) ?? ""
        let base = text.isEmpty ? kind(step.kind) : text
        return step.count > 1 ? String(localized: "\(base) · \(step.count)번") : base
    }
    static func kind(_ kind: RequestWorkKind) -> String {
        switch kind {
        case .read: String(localized: "파일을 읽었어요")
        case .edit: String(localized: "파일을 고쳤어요")
        case .run: String(localized: "명령을 실행했어요")
        case .search: String(localized: "내용을 찾았어요")
        case .web: String(localized: "웹을 살펴봤어요")
        case .delegate: String(localized: "일을 나눠 맡겼어요")
        case .ask: String(localized: "여쭤볼 것을 올렸어요")
        case .file: String(localized: "자료를 올렸어요")
        case .other, .unknown: String(localized: "도구를 썼어요")
        }
    }
}

/// 새 단계가 붙어도 읽던 줄을 제자리에 둔다. 줄의 자리는 내용 안의 좌표로 적어 두고(스크롤할 때마다 바뀌지 않는다),
/// 맞추는 일은 대화창과 같은 부품(ChatScrollAnchor)이 한다.
@MainActor final class RequestStepsPlace {
    static let scope = "request-steps"
    let anchor = ChatScrollAnchor(scope: scope)
    private var rows: [String: CGRect] = [:]
    /// 보이는 곳의 위에서 내용의 맨 위까지. 내려 읽으면 음수다.
    private var top: CGFloat = 0

    static func onScreen(_ rows: [String: CGRect], top: CGFloat) -> [String: CGRect] { rows.mapValues { $0.offsetBy(dx: 0, dy: top) } }
    private func report() { anchor.observe(frames: Self.onScreen(rows, top: top), scope: Self.scope) }
    func laidOut(_ rows: [String: CGRect]) { self.rows = rows; if anchor.isPreservingPosition { report() } }
    func scrolled(top: CGFloat) { self.top = top; if anchor.isPreservingPosition { report() } }
    func resized(height: CGFloat) { anchor.setViewport(height: height, scope: Self.scope) }
    /// 저절로 늘어난 내용을 넣는다.
    func insert(_ change: @escaping () -> Void) {
        report()
        if !anchor.prepend(scope: Self.scope, mutation: change) { change() }
    }
    /// 사람이 펼치거나 접는다. 그 줄은 누른 자리에 그대로 있다.
    func release() { anchor.cancelPreservation() }
}

/// 과정 화면의 내용. 스크롤은 밖(시트, 칸)이 갖는다.
struct RequestStepsView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.sidePanel) private var side
    @Environment(\.ceTabVisible) private var visible
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    let projectID: String
    let requestID: String
    @State private var panel = RequestStepsPanel()
    @State private var place = RequestStepsPlace()
    @State private var showsSteps = true
    @State private var showsAsked = false
    @State private var retry = 0

    private var request: OwnerRequest? { store.requestBoard.request(requestID) }
    private var fold: Animation { CEMotion.use(CEMotion.fold, reduce: reduceMotion) }
    private var connected: Bool { store.connectionStatus == .connected }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let request {
                RequestStepsHead(request: request).padding(.horizontal, cardInset).placed("head")
                result(request)
                doing(request)
            }
            process
            if let request, !request.quote.isEmpty || request.hasItemList { asked(request) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .coordinateSpace(name: RequestStepsPlace.scope)
        .background { ChatScrollHostProbe(anchor: place.anchor, scope: RequestStepsPlace.scope).frame(width: 0, height: 0) }
        .onPreferenceChange(ChatMessageFramesKey.self) { [place] rows in MainActor.assumeIsolated { place.laidOut(rows) } }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .scrollView).minY } action: { place.scrolled(top: $0) }
        .onGeometryChange(for: CGFloat.self) { $0.bounds(of: .scrollView)?.height ?? 0 } action: { place.resized(height: $0) }
        .task(id: reading) { await read() }
        .layoutProbe("request.steps")
    }

    // MARK: 읽기

    /// 요청판이 바뀌면(단계, 보고) 바로 다시 읽는다. 가려진 칸은 읽지 않는다.
    private var reading: String {
        "\(projectID)|\(requestID)|\(store.requestBoardReloadKey ?? "-")|\(request?.stage.rawValue ?? "-")|\(connected)|\(visible)|\(retry)"
    }
    private func read() async {
        guard let api = store.api, connected, visible else { return }
        panel.place = { [place] change in place.insert(change) }
        while !Task.isCancelled {
            // 앞서 넣은 것이 아직 자리를 잡는 중이면(손으로 굴리는 중이면 멈출 때까지) 기다린다.
            if place.anchor.isPreservingPosition {
                do { try await Task.sleep(for: .milliseconds(300)) } catch { return }
                continue
            }
            await panel.load(api, projectID: projectID, requestID: requestID)
            #if DEBUG
            openSample(api)
            #endif
            guard let pause = panel.pause(closed: request?.stage.isClosed == true) else { return }
            do { try await Task.sleep(for: pause) } catch { return }
        }
    }
    #if DEBUG
    /// 화면 견본(`--request-steps open`): 첫 묶음을 펼친 채로 본다.
    private func openSample(_ api: APIClient) {
        guard SampleRequestSteps.launch == .open, panel.opened.isEmpty, let step = panel.shown.first(where: { $0.kind == .work }) else { return }
        Task { await panel.toggle(step, api, projectID: projectID, requestID: requestID) }
    }
    #endif

    // MARK: 끝난 일의 결과, 막힌 일의 까닭과 할 일

    @ViewBuilder private func result(_ request: OwnerRequest) -> some View {
        let blocked = request.stage == .blocked
        let note = RequestBoardText.closeText(request)
        let line = request.stage == .done ? request.itemsLine : nil
        if blocked || request.stage.isClosed && (note != nil || line != nil || request.resultMessageID != nil) {
            VStack(alignment: .leading, spacing: 10) {
                if let note {
                    Text(note).font(CEFont.body).foregroundStyle(CE.ink).lineSpacing(CELeading.body)
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                }
                if let line { RequestItemsLineLabel(line: line).font(CEFont.secondary).fixedSize(horizontal: false, vertical: true) }
                // 갈 곳이 분명하면 그 단추가 맨 앞이다. iPhone 은 한 줄을 다 쓴다.
                let way = store.unblocking(request)
                if let way, !isMac { button(RequestBoardText.unblock(way.kind), main: true) { router.unblock(way) }.layoutProbe("request.steps.unblock") }
                let buttons = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
                buttons {
                    if let way, isMac { button(RequestBoardText.unblock(way.kind), main: true) { router.unblock(way) }.layoutProbe("request.steps.unblock") }
                    if blocked { button(String(localized: "\(SecretaryCharacter.name)에게 말하기"), main: !isMac && way == nil, talk).layoutProbe("request.steps.talk") }
                    if let id = request.resultMessageID {
                        button(RequestBoardText.showResult, main: !blocked && !isMac) { open(.result(id)) }.layoutProbe("request.steps.result")
                    }
                }
            }
            .modifier(RequestStepsCard(tint: blocked ? CE.danger : nil))
            .placed("result")
        }
    }

    @ViewBuilder private func button(_ title: String, main: Bool, _ action: @escaping () -> Void) -> some View {
        #if os(macOS)
        if main { Button(title, action: action).ceProminentButton().controlSize(.small) }
        else { Button(title, action: action).ceSecondaryButton().controlSize(.small) }
        #else
        Button(title, action: action).buttonStyle(DecisionPillStyle(filled: main))
        #endif
    }
    private func talk() {
        router.requestSteps = nil
        router.move { router.openChat(nil); router.focusComposer &+= 1 }
    }
    private func open(_ jump: RequestJump) {
        // 결과가 한 장으로 뜨면 과정은 그 뒤에 그대로 있다.
        if !store.opensAsRecord(jump) { router.requestSteps = nil }
        store.openRequestJump(jump, router: router)
    }

    // MARK: 지금 하는 일

    @ViewBuilder private func doing(_ request: OwnerRequest) -> some View {
        if !request.stage.isClosed, request.stage != .blocked || !panel.doing.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 7) {
                    StatusDot(tone: .live, pulsing: true, size: 7)
                    Text(RequestStepsText.doing).font(CEFont.secondary).foregroundStyle(CE.ink2)
                }
                .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                if panel.doing.isEmpty {
                    now(RequestLiveSteps.steps(request, members: store.members).last { $0.now }?.text ?? String(localized: "일하고 있어요"), who: nil, last: nil)
                } else {
                    ForEach(panel.doing) { one in
                        now(one.text.map(plainOneLine).flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "일하고 있어요"),
                            who: one.pm ? rankName("conductor", pm: true) : one.memberName, last: one.last.map(RequestStepsText.work))
                    }
                }
            }
            .modifier(RequestStepsCard())
            .placed("doing")
        }
    }
    private func now(_ text: String, who: String?, last: String?) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
            // 둘째 줄은 늘 자리를 잡아 둔다. 단계가 바뀔 때마다 아래가 들썩이지 않는다.
            if let who {
                Text([who, last].compactMap { $0 }.joined(separator: " · ")).font(CEFont.secondary).foregroundStyle(CE.ink2)
                    .lineLimit(typeSize.isAccessibilitySize ? 3 : 1).truncationMode(.tail).contentTransition(.opacity)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    // MARK: 과정

    private var process: some View {
        VStack(alignment: .leading, spacing: 0) {
            header(RequestStepsText.title, icon: "list.bullet", trailing: panel.total.map(RequestStepsText.count), open: showsSteps) { showsSteps.toggle() }
                .layoutProbe("request.steps.header")
            if showsSteps { timeline.padding(.top, 10).transition(.opacity) }
        }
        .modifier(RequestStepsCard())
    }

    @ViewBuilder private var timeline: some View {
        if panel.loaded {
            let named = Set(panel.steps.filter { !$0.pm }.compactMap(\.memberId)).count > 1
            let shown = panel.shown.filter { $0.kind == .work || RequestStepsText.line($0) != nil }
            let going = request.map { !$0.stage.isClosed && $0.stage != .blocked } ?? false
            VStack(alignment: .leading, spacing: 0) {
                if panel.hidden > 0 {
                    link(RequestStepsText.earlier(panel.hidden), busy: panel.loadingEarlier) {
                        guard let api = store.api else { return }
                        Task { await panel.loadEarlier(api, projectID: projectID, requestID: requestID) }
                    }
                    .padding(.leading, RequestStepRailMetrics.lead + RequestStepRailMetrics.gap).padding(.bottom, 10)
                }
                ForEach(shown) { step in
                    let last = step.id == shown.last?.id && !going
                    if step.kind == .work { group(step, named: named, last: last) }
                    else if let line = RequestStepsText.line(step, named: named) { milestone(step, line: line, last: last) }
                }
                if going, let request {
                    RequestStepRail(mark: .live, last: true) {
                        Text(RequestStepsText.state(request.stage)).font(CEFont.body.weight(.semibold)).foregroundStyle(CE.live)
                    }
                    .accessibilityElement(children: .combine)
                    .placed("going")
                }
            }
        } else if let error = panel.error {
            InlineNotice(tone: .attention, title: RequestStepsText.loadFailed, detail: error, actionTitle: String(localized: "다시 시도"), action: { retry += 1 }, wrapsAction: true)
        } else if !connected {
            Text("연결되면 불러옵니다").font(CEFont.secondary).foregroundStyle(CE.ink2).frame(minHeight: 28)
        } else {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(RequestStepsText.loading).font(CEFont.secondary).foregroundStyle(CE.ink2)
            }
            .frame(minHeight: 28).accessibilityElement(children: .combine)
        }
    }

    private func milestone(_ step: RequestStep, line: (title: String, detail: String?), last: Bool) -> some View {
        let words = step.kind == .news
        return RequestStepRail(mark: .of(step.kind), last: last) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(line.title).font(CEFont.body).foregroundStyle(words || step.kind == .blocked || step.kind == .done ? CE.ink : CE.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if !typeSize.isAccessibilitySize { time(step.at) }
                }
                if let detail = line.detail {
                    Text(detail).font(CEFont.secondary).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                }
                if typeSize.isAccessibilitySize { time(step.at) }
            }
            .multilineTextAlignment(.leading)
        }
        .accessibilityElement(children: .combine)
        .placed(step.id)
        .layoutProbe("request.steps.row.\(step.id)")
    }
    private func time(_ at: String) -> some View {
        Text(fileTime(at, relative: false)).font(CEFont.caption).monospacedDigit().foregroundStyle(CE.ink3).lineLimit(1).fixedSize()
    }

    /// 두 마디 사이에 한 일. 누르면 잔 단계가 펼쳐진다.
    private func group(_ step: RequestStep, named: Bool, last: Bool) -> some View {
        let open = panel.opened.contains(step.id)
        let who = named || step.pm ? step.pm ? rankName("conductor", pm: true) : step.memberName : nil
        let title = [RequestStepsText.detail(step.count), who].compactMap { $0 }.joined(separator: " · ")
        return RequestStepRail(mark: .group, last: last) {
            VStack(alignment: .leading, spacing: 8) {
                Button {
                    place.release()
                    withAnimation(fold) { toggle(step) }
                } label: {
                    HStack(spacing: 5) {
                        Text(title).font(CEFont.body).monospacedDigit().foregroundStyle(CE.ink2)
                        Image(systemName: "chevron.down").font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(CE.ink3)
                            .rotationEffect(.degrees(open ? 180 : 0))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .quietHitArea()
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(title)
                .accessibilityHint(open ? RequestBoardText.collapse : RequestBoardText.expand)
                .accessibilityAddTraits(.isButton)
                if open { small(step).transition(.opacity) }
            }
        }
        .placed(step.id)
        .layoutProbe("request.steps.group.\(step.id)")
    }
    private func toggle(_ step: RequestStep) {
        // 펼침 표시는 지금 바꾸고(움직임을 탄다) 읽기는 뒤에서 한다.
        guard let api = store.api, panel.flip(step), panel.work[step.id] == nil else { return }
        Task { await panel.more(step, api, projectID: projectID, requestID: requestID) }
    }

    private func small(_ step: RequestStep) -> some View {
        VStack(alignment: .leading, spacing: isMac ? 8 : 10) {
            if let rows = panel.work[step.id] {
                ForEach(rows.steps) { row in
                    let known = (row.text ?? "").isEmpty
                    HStack(alignment: .firstTextBaseline, spacing: 9) {
                        Circle().fill(known ? CE.accent.opacity(0.7) : CE.ink2).frame(width: 5, height: 5).alignmentGuide(.firstTextBaseline) { $0.height / 2 + 4.5 }
                        Text(RequestStepsText.work(row)).font(CEFont.secondary).foregroundStyle(known ? CE.ink2 : CE.ink)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .accessibilityElement(children: .combine)
                    .placed("\(step.id)/\(row.id)")
                }
                if rows.next != nil {
                    link(RequestStepsText.more, busy: false) {
                        guard let api = store.api else { return }
                        Task { await panel.more(step, api, projectID: projectID, requestID: requestID) }
                    }
                }
            } else {
                ProgressView().controlSize(.small).accessibilityLabel(RequestStepsText.loading)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.wash.opacity(0.05), in: RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous))
    }

    private func link(_ title: String, busy: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.accent)
                if busy { ProgressView().controlSize(.mini) }
            }
            .quietHitArea()
        }
        .buttonStyle(.plain).disabled(busy || !connected)
    }

    // MARK: 맡긴 내용

    private func asked(_ request: OwnerRequest) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            header(RequestStepsText.asked, icon: "text.quote", trailing: nil, open: showsAsked) { showsAsked.toggle() }
                .layoutProbe("request.steps.asked")
            if showsAsked {
                VStack(alignment: .leading, spacing: 14) {
                    if !request.quote.isEmpty {
                        Text(request.quote).font(CEFont.body).foregroundStyle(CE.ink).lineSpacing(CELeading.body)
                            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    }
                    if request.hasItemList { RequestItemsList(projectID: request.projectId, requestID: request.id) }
                }
                .padding(.top, 10)
                .transition(.opacity)
            }
        }
        .modifier(RequestStepsCard())
        .placed("asked")
    }

    /// 누르면 접히고 펼쳐지는 카드의 머리.
    private func header(_ title: String, icon: String, trailing: String?, open: Bool, _ flip: @escaping () -> Void) -> some View {
        Button {
            place.release()
            withAnimation(fold, flip)
        } label: {
            HStack(spacing: 8) {
                Image(systemName: icon).font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink3).frame(width: 16)
                Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink).frame(maxWidth: .infinity, alignment: .leading)
                if let trailing { Text(trailing).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2).fixedSize() }
                Image(systemName: "chevron.down").font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(CE.ink3)
                    .rotationEffect(.degrees(open ? 180 : 0))
            }
            .frame(minHeight: isMac ? 24 : 28)
            .quietHitArea()
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([title, trailing].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint(open ? RequestBoardText.collapse : RequestBoardText.expand)
        .accessibilityAddTraits([.isButton, .isHeader])
    }

    /// 카드 밖의 글을 카드 속 글과 같은 줄에서 시작하게 한다.
    private var cardInset: CGFloat { side != nil && CE.macClean ? PanelCardMetrics.inset(side) : 14 }
}

private extension View {
    /// 읽던 자리를 지킬 때 기준이 되는 줄.
    func placed(_ id: String) -> some View { chatScrollRow(id: "m:\(id)", coordinateSpace: RequestStepsPlace.scope) }
}

/// 상태와 흐르는 시간 한 줄.
private struct RequestStepsHead: View {
    @Environment(\.ceMoves) private var moves
    let request: OwnerRequest
    private var tint: Color {
        switch request.stage {
        case .blocked: CE.danger
        case .done: CE.success
        case .dropped: CE.ink3
        default: CE.live
        }
    }
    var body: some View {
        // 초가 보일 때만 1초마다 그린다.
        TimelineView(.periodic(from: ChatReplyIndicatorsClock.epoch, by: moves && RequestStepsText.ticks(request, now: Date()) ? 1 : 30)) { timeline in
            Text(RequestStepsText.status(request, now: max(timeline.date, Date()))).font(CEFont.body.weight(.semibold)).monospacedDigit().foregroundStyle(tint)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([RequestStepsText.state(request.stage), request.stage == .blocked ? RequestStepsText.clock(request, now: Date()) : RequestBoardText.elapsed(request, now: Date())].compactMap { $0 }.joined(separator: ", "))
    }
}

/// 카드 한 장의 면. Mac 의 칸에서는 다른 묶음과 같은 카드, 그 밖에서는 요청판 줄과 같은 판이다.
private struct RequestStepsCard: ViewModifier {
    @Environment(\.sidePanel) private var side
    var tint: Color? = nil
    func body(content: Content) -> some View {
        let clean = side != nil && CE.macClean
        let wide = content.frame(maxWidth: .infinity, alignment: .leading)
        Group {
            if clean { wide.padding(.top, 12).padding(.bottom, 4).panelCard() }
            else { wide.padding(.horizontal, 14).padding(.vertical, 12).modifier(ListRowPlate()) }
        }
        .overlay {
            if let tint {
                RoundedRectangle(cornerRadius: clean || !isMac && CE.borderless ? CERadius.card : CERadius.r(14), style: .continuous).strokeBorder(tint.opacity(0.35))
            }
        }
    }
}

/// 점이 서는 폭과 거기서 글까지.
enum RequestStepRailMetrics { static let lead: CGFloat = 16, gap: CGFloat = 9 }

/// 왼쪽의 점과 다음 줄로 이어지는 선.
struct RequestStepRail<Content: View>: View {
    enum Mark: Equatable {
        /// 지난 마디, 직원의 말, 잔 단계 묶음, 막힘, 끝, 지금.
        case past, words, group, blocked, done, live
        static func of(_ kind: RequestStepKind) -> Mark {
            switch kind {
            case .news: .words
            case .blocked: .blocked
            case .done: .done
            default: .past
            }
        }
    }
    let mark: Mark
    let last: Bool
    @ViewBuilder let content: Content
    /// 첫 줄 글의 가운데. 글자 크기를 따라간다.
    @ScaledMetric(relativeTo: .subheadline) private var middle: CGFloat = isMac ? 9 : 10

    var body: some View {
        HStack(alignment: .top, spacing: RequestStepRailMetrics.gap) {
            dot.frame(width: RequestStepRailMetrics.lead, height: middle * 2)
            content.frame(maxWidth: .infinity, alignment: .leading).padding(.bottom, last ? 0 : isMac ? 12 : 14)
        }
        .background(alignment: .topLeading) {
            if !last {
                // 점의 아래에서 다음 줄의 점 위까지.
                Rectangle().fill(CE.wash.opacity(0.14)).frame(width: 1).padding(.top, middle + 8).padding(.bottom, 8 - middle)
                    .frame(width: RequestStepRailMetrics.lead)
                    .accessibilityHidden(true)
            }
        }
    }

    @ViewBuilder private var dot: some View {
        Group {
            switch mark {
            case .past: Circle().strokeBorder(CE.ink3, lineWidth: 1.4).frame(width: 7, height: 7)
            case .words: Circle().fill(CE.ink).frame(width: 7, height: 7)
            case .group: Image(systemName: "square.stack.3d.up").font(.ceSystem(size: 10.5, weight: .medium)).foregroundStyle(CE.ink3)
            case .blocked: Circle().fill(CE.danger).frame(width: 7, height: 7)
            case .done: Circle().fill(CE.success).frame(width: 7, height: 7)
            case .live: StatusDot(tone: .live, pulsing: true, size: 7)
            }
        }
        .accessibilityHidden(true)
    }
}

/// 과정 시트(iPhone, 세 칸이 아닌 Mac 화면).
struct RequestStepsSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let selection: RequestItemsSelection
    #if os(iOS)
    @State private var height: PresentationDetent = Self.firstHeight
    private static var firstHeight: PresentationDetent {
        #if DEBUG
        if SampleRequestSteps.launch == .open { return .large }
        #endif
        return .medium
    }
    #endif

    var body: some View {
        CESheet(store.requestBoard.request(selection.requestID)?.summary ?? RequestStepsText.title, icon: "list.bullet", width: 560) {
            RequestStepsView(projectID: selection.projectID, requestID: selection.requestID)
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large], selection: $height)
        .presentationDragIndicator(.visible)
        #endif
        // 결과는 과정을 닫지 않고 그 위에 한 장으로 뜬다.
        .sheet(item: Binding(get: { router.requestSteps != nil ? router.recordSource : nil }, set: { router.recordSource = $0 })) { RecordSourceSheet(selection: $0).id($0.id) }
        // 모드가 꺼지면(다른 기기에서 끔) 시트를 닫는다.
        .onChange(of: store.projectSecretary == nil) { _, off in if off { router.recordSource = nil; router.requestSteps = nil } }
        .layoutProbe("request.steps.sheet")
    }
}
