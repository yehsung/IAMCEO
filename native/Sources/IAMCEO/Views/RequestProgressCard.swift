import SwiftUI

// MARK: - 0.3.1 대화 안 요청 카드 (명세 §5 A3, D3, ux-design U2)
//
// 비서가 PM 에게 넘긴 요청 하나에 카드 하나. 비서가 '맡겼어요'라고 답한 말풍선(OwnerRequest.replyMessageId) 바로 아래에 붙고,
// 그 글이 없으면 요청을 만든 대표 글 아래에 붙는다(RequestCardPlacement). 단계가 바뀌면 새 글을 쓰지 않고 그 자리에서 고친다
// (요청판 목록이 바뀌면 같은 카드가 다시 그려진다). 끝이면 결과 한 줄 + '결과 보기', 막힘이면 까닭(대표가 할 일) + '결과 보기'.
// 0.5.0: 누르면 그 일의 과정이 열린다(RequestStepsView). iPhone 은 시트, Mac 은 오른쪽 '지금' 칸의 한 겹. 옛 서버에서는 요청판에서 그 요청을 펼친다.
// 비서 모드의 비서 칸에서, 새 서버(capabilities.secretaryChat)일 때만 그린다. 옛 서버는 카드 없이 지금 그대로다.

struct RequestProgressCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.chatLook) private var look
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let request: OwnerRequest
    /// 기록 세 줄의 높이(글자 크기를 따라 커진다).
    @ScaledMetric(relativeTo: .caption) private var logHeight: CGFloat = 58

    var body: some View {
        // 0.3.4: iPhone 은 끝난 일을 한 줄로 접는다(결과는 비서 글로 따로 온다). 누르면 그 일의 과정을 본다.
        // 0.4.0: Mac 의 세 칸 화면도 같다. 열린 요청은 두 줄(제목, 지금 상태)과 진행 수뿐이다. 자세한 것은 '지금' 칸이 보인다.
        if look.messenger, request.stage == .done || request.stage == .dropped { folded }
        else if look.messenger, isMac { deskCard }
        else if look.messenger { live } else { card }
    }

    // MARK: 0.4.0 Mac 세 칸 화면의 두 줄 카드

    private var deskCard: some View {
        let shape = RoundedRectangle(cornerRadius: CE.macClean ? CERadius.card : CERadius.r(14), style: .continuous)
        let blocked = request.stage == .blocked
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 12) {
                Button { open() } label: { deskLines.contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .help(openHelp)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(RequestBoardText.accessibility(request, now: Date()))
                    .accessibilityHint(openHelp)
                    .accessibilityAddTraits(.isButton)
                if let counts = request.shownItemCounts {
                    Button { openItems() } label: {
                        Text(verbatim: "\(counts.done)/\(counts.total)").font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2)
                            .frame(minHeight: 28).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).fixedSize()
                    .help(RequestCardText.itemsHelp)
                    .accessibilityLabel(RequestCardText.itemsAccessibility(request))
                    .accessibilityHint(RequestCardText.itemsHelp)
                    .layoutProbe("request.card.items.\(request.id)")
                }
            }
            // 대표가 알아야 할 것만 한 줄 더: 보내신 글과 다른 곳, 못 한 것, 막힌 까닭. 남은 것의 이름은 목록에 있다.
            if let line = request.itemsLine, RequestCardText.needsLook(line) {
                Button { openItems() } label: {
                    RequestItemsLineLabel(line: line).font(CEFont.meta).lineLimit(2).fixedSize(horizontal: false, vertical: true).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(RequestCardText.itemsHelp)
            }
            if blocked, let line = RequestBoardText.closeLine(request) {
                Text(line).font(CEFont.secondary).foregroundStyle(CE.danger).lineLimit(3).fixedSize(horizontal: false, vertical: true)
            }
            if blocked { resultLink }
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(ChatBubbleMetrics.messengerFill, in: shape)
        .overlay { if blocked { shape.strokeBorder(CE.danger.opacity(0.35)) } }
        .modifier(RequestCardWidth())
        .layoutProbe("request.card.\(request.id)")
    }

    private var deskLines: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(request.summary).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.tail)
            HStack(spacing: 6) {
                StatusDot(tone: request.stage == .inProgress || request.stage == .unknown ? .live : RequestBoardText.tone(request.stage), size: 7)
                RequestStatusText(request: request)
            }
            .animation(CEMotion.use(CEMotion.change, reduce: reduceMotion), value: request.stage)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// 끝났거나 막힌 요청의 결과 글로 간다.
    @ViewBuilder private var resultLink: some View {
        if let result = request.resultMessageID {
            Button { store.openRequestJump(.result(result), router: router) } label: {
                Text(RequestBoardText.showResult).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent)
                    .frame(minHeight: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain).fixedSize()
            .layoutProbe("request.card.result.\(request.id)")
        }
    }

    private var folded: some View {
        VStack(alignment: .leading, spacing: 0) {
            if isMac {
                HStack(spacing: 8) { foldedLine; if request.stage == .done { resultLink } }
            } else {
                foldedLine
            }
            // 0.3.5: 끝난 요청에 못 한 것이나 보내신 글과 다른 곳이 있으면 둘째 줄.
            if let line = request.itemsLine {
                Button { openItems() } label: {
                    RequestItemsLineLabel(line: line).font(CEFont.meta).lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 21).padding(.bottom, 8)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(RequestItemsText.line(line))
                .accessibilityHint(RequestCardText.itemsHelp)
                .padding(.top, -4)
                .layoutProbe("request.card.items.\(request.id)")
            }
        }
        .layoutProbe("request.card.\(request.id)")
    }

    /// 이 일의 과정을 연다. 과정을 모르는 서버에서는 요청판이 열린다(Router.openRequestSteps).
    private func open() { router.openRequestSteps(projectID: request.projectId, requestID: request.id) }
    private var openHelp: String { store.serverFeatures.requestSteps ? RequestStepsText.help : RequestCardText.openHelp }
    private func openItems() { router.openRequestItems(projectID: request.projectId, requestID: request.id) }

    private var foldedLine: some View {
        Button { open() } label: {
            ChatFoldedCardLabel(icon: request.stage == .done ? "checkmark.circle.fill" : "xmark.circle", tint: request.stage == .done ? CE.success : CE.ink3,
                                state: RequestBoardText.stage(request.stage), title: request.summary)
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(RequestBoardText.accessibility(request.itemsLine == nil ? request : request.withoutItems, now: Date()))
        .accessibilityHint(openHelp)
        .accessibilityAddTraits(.isButton)
    }

    /// 0.3.4 iPhone: 지금 누가 무엇을 하는지 줄로 흐르는 카드. 줄은 서버가 아는 사실(단계·맡긴 팀장·그 팀장이 적은 '지금 하는 일')만 쓴다.
    /// 0.3.5: 서버가 시키신 일의 셈을 실은 요청은 같은 판 아래에 그 한 줄이 붙는다(누르면 항목 목록). 없으면 0.3.4 와 같다.
    private var live: some View {
        let shape = RoundedRectangle(cornerRadius: ChatBubbleMetrics.radius, style: .continuous)
        let items = request.shownItemCounts != nil || request.itemsLine != nil
        return VStack(alignment: .leading, spacing: 0) {
            liveMain(items: items)
            if items { liveItems }
        }
        .background(items ? ChatBubbleMetrics.messengerFill : .clear, in: shape)
        .modifier(RequestCardWidth())
        .layoutProbe("request.card.\(request.id)")
    }

    /// '4가지 중 3 끝 · 남은 것: 속도 조절 ›'. 누를 자리는 44.
    private var liveItems: some View {
        Button { openItems() } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                RequestItemsLineLabel(line: request.itemsLine, count: request.shownItemCounts).font(.footnote).lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(CE.ink3)
            }
            .padding(.horizontal, 14).padding(.top, 10).padding(.bottom, 13)
            .contentShape(Rectangle().inset(by: -3))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(RequestCardText.itemsAccessibility(request))
        .accessibilityHint(RequestCardText.itemsHelp)
        .accessibilityAddTraits(.isButton)
        .layoutProbe("request.card.items.\(request.id)")
    }

    private func liveMain(items: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: ChatBubbleMetrics.radius, style: .continuous)
        let blocked = request.stage == .blocked
        let steps = RequestLiveSteps.steps(request, members: store.members)
        return Button {
            // 과정에서는 막힌 까닭과 할 일이 맨 위에 있다. 옛 서버에서는 결과 글로 바로 간다.
            if blocked, !store.serverFeatures.requestSteps, let result = request.resultMessageID { store.openRequestJump(.result(result), router: router) }
            else { open() }
        } label: {
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 4) {
                    liveHead(blocked: blocked)
                    Text(request.summary).font(.callout.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(2)
                }
                if blocked {
                    if let line = RequestBoardText.closeLine(request) { Text(line).font(.footnote).foregroundStyle(CE.ink2).lineLimit(3) }
                } else {
                    log(steps)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 14).padding(.top, 13).padding(.bottom, items ? 0 : 13)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(items ? .clear : ChatBubbleMetrics.messengerFill, in: shape)
            .contentShape(shape)
            .clipShape(shape)
        }
        .buttonStyle(.plain)
        .animation(.spring(duration: 0.45, bounce: 0.12), value: steps)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(([RequestBoardText.accessibility(request.withoutItems, now: Date())] + steps.suffix(1).map(\.text)).joined(separator: ". "))
        .accessibilityHint(openHelp)
        .accessibilityAddTraits(.isButton)
    }

    /// 상태와 걸린 시간 한 줄.
    private func liveHead(blocked: Bool) -> some View {
        let tint: Color = blocked ? CE.danger : CE.live
        return HStack(spacing: 6) {
            Circle().fill(tint).frame(width: 6, height: 6)
            Text(RequestBoardText.stage(request.stage)).font(.caption.weight(.medium)).foregroundStyle(tint)
            Spacer(minLength: 8)
            TimelineView(.periodic(from: ChatReplyIndicatorsClock.epoch, by: 30)) { timeline in
                Text(RequestBoardText.elapsed(request, now: timeline.date) ?? "").font(CEFont.tech(.caption)).foregroundStyle(CE.ink3)
            }
        }
    }

    /// 터미널 기록처럼 아래로 쌓인다. 줄이 늘어도 카드 높이가 바뀌지 않게 세 줄 자리를 잡아 둔다(대화가 들썩이지 않는다).
    private func log(_ steps: [RequestLiveSteps.Step]) -> some View {
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return VStack(alignment: .leading, spacing: 5) {
            ForEach(steps) { RequestLiveStepRow(step: $0).transition(.push(from: .bottom).combined(with: .opacity)) }
        }
        .frame(maxWidth: .infinity, minHeight: logHeight, alignment: .topLeading)
        .padding(.horizontal, 10).padding(.vertical, 9)
        .background(CE.palette.codeBg, in: shape)
        .clipShape(shape)
    }

    /// 메신저 모양이 아닌 화면(보관함, 작업대 테마)의 카드.
    private var card: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        return VStack(alignment: .leading, spacing: 8) {
            Button { open() } label: { summary.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .help(openHelp)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(RequestBoardText.accessibility(request, now: Date()))
                .accessibilityHint(openHelp)
            if let result = request.resultMessageID, request.stage == .done || request.stage == .blocked {
                Button { store.openRequestJump(.result(result), router: router) } label: {
                    HStack(spacing: 4) {
                        Text(RequestBoardText.showResult)
                        Image(systemName: "chevron.right").font(.ceSystem(size: 9.5, weight: .semibold))
                    }
                    .font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent)
                    .frame(minHeight: isMac ? 22 : 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .layoutProbe("request.card.result.\(request.id)")
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.wash.opacity(0.04), in: shape)
        .overlay { shape.strokeBorder(request.stage == .blocked ? CE.danger.opacity(0.35) : CE.wash.opacity(0.09)) }
        .modifier(RequestCardWidth())
        .layoutProbe("request.card.\(request.id)")
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(request.summary).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink)
                    .lineSpacing(CELeading.secondary).lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Tag(RequestBoardText.stage(request.stage), tone: RequestBoardText.tone(request.stage))
            }
            // 걸린 시간은 서버 시각(createdAt·closedAt)으로 30초마다 다시 그린다.
            TimelineView(.periodic(from: ChatReplyIndicatorsClock.epoch, by: 30)) { timeline in
                Text(RequestCardText.statusLine(request, now: timeline.date)).font(CEFont.meta).foregroundStyle(CE.ink2).monospacedDigit()
                    .lineLimit(1)
            }
            // 0.3.5: 겹쳐도 한 줄만(다른 곳 → 못 한 것 → 남은 것). 목록은 카드를 누르면 여는 과정의 '맡긴 내용 보기'에 있다.
            if let line = request.itemsLine {
                RequestItemsLineLabel(line: line).font(CEFont.meta).lineSpacing(CELeading.meta).lineLimit(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutProbe("request.card.items.\(request.id)")
            }
            if let line = RequestBoardText.closeLine(request) {
                Text(line).font(CEFont.secondary).foregroundStyle(request.stage == .blocked ? CE.danger : CE.ink2)
                    .lineSpacing(CELeading.secondary).lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                RequestStepDots(request: request)
                if let amended = RequestBoardText.amended(request) {
                    Text(amended).font(CEFont.caption).foregroundStyle(CE.ink3)
                }
            }
        }
    }
}

/// 두 줄 카드의 둘째 줄. 1분이 지나면 이 글만 다시 그린다.
private struct RequestStatusText: View {
    let request: OwnerRequest
    var body: some View {
        let _ = MinuteClock.shared.minute
        Text([RequestCardText.statusLine(request, now: Date(), counted: false), RequestBoardText.amended(request)].compactMap { $0 }.joined(separator: " · "))
            .font(CEFont.secondary).foregroundStyle(CE.ink2).monospacedDigit().lineLimit(1).truncationMode(.tail)
            .contentTransition(.opacity)
    }
}

/// 진행 카드의 줄. 마지막 줄이 지금이고 그 앞은 지난 일이다(많아야 셋).
enum RequestLiveSteps {
    struct Step: Identifiable, Equatable { let id: String; let text: String; let now: Bool }

    static func steps(_ request: OwnerRequest, members: [Member]) -> [Step] {
        var out = [Step(id: "pm", text: String(localized: "PM에게 넘겼어요"), now: false)]
        let links = request.links
        for link in links {
            let name = link.memberName ?? members.first { $0.id == link.memberId }?.name ?? String(localized: "팀장")
            if link.reportedKind == "완료" { out.append(Step(id: "done-\(link.deliveryId)", text: String(localized: "\(name) 팀장이 마쳤어요"), now: false)); continue }
            out.append(Step(id: "link-\(link.deliveryId)", text: String(localized: "\(name) 팀장에게 맡겼어요"), now: false))
            // 팀장이 지금 적어 둔 일. 이 요청을 맡긴 뒤에 적은 것만(그 전 글은 다른 일이다).
            if let member = members.first(where: { $0.id == link.memberId }), member.status == "working" {
                let doing = plainOneLine(member.now)
                if !doing.isEmpty, let at = member.nowAt.flatMap(parseISODate), let given = parseISODate(link.createdAt), at >= given {
                    out.append(Step(id: "now-\(link.memberId)-\(member.nowAt ?? "")", text: doing, now: true))
                }
            }
        }
        if !out.contains(where: \.now) {
            let open = links.contains { $0.reportedKind == nil }
            let text = request.stage == .received ? String(localized: "PM이 곧 살펴봐요")
                : request.stage == .reported || (!links.isEmpty && !open) ? String(localized: "PM이 마무리하고 있어요")
                : links.isEmpty ? String(localized: "PM이 살펴보고 있어요") : String(localized: "일하고 있어요")
            out.append(Step(id: "stage-\(request.stage)", text: text, now: true))
        }
        // 지금 줄은 맨 아래로. 지난 줄은 가장 최근 것부터 남긴다.
        let current = out.filter(\.now).suffix(2), past = out.filter { !$0.now }.suffix(3 - current.count)
        return Array(past) + Array(current)
    }
}

private struct RequestLiveStepRow: View {
    let step: RequestLiveSteps.Step
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text(verbatim: step.now ? "›" : "✓").font(.system(.caption, design: .monospaced).weight(.semibold))
                .foregroundStyle(step.now ? CE.live : CE.ink3).frame(width: 10)
            Text(step.text).font(.caption).foregroundStyle(step.now ? CE.codeText : CE.ink3).lineLimit(1).truncationMode(.tail)
            if step.now { RequestCursor() }
        }
    }
}

/// 지금 줄 끝에서 깜박이는 커서. 동작 줄이기면 켜진 채 멈춘다.
private struct RequestCursor: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ceMoves) private var moves
    var body: some View {
        // 0.55초마다 한 번만 그린다. .animation 일정은 최소 간격을 줘도 화면 주사율에 맞춰 앱을 깨운다.
        let still = reduceMotion || !moves
        TimelineView(.periodic(from: ChatReplyIndicatorsClock.epoch, by: still ? 3600 : 0.55)) { context in
            let on = still || Int(context.date.timeIntervalSinceReferenceDate / 0.55) % 2 == 0
            RoundedRectangle(cornerRadius: 1).fill(CE.live).frame(width: 6, height: 12).opacity(on ? 0.9 : 0).offset(y: 2)
        }
        .accessibilityHidden(true)
    }
}

/// 0.3.4: 끝난 카드(요청·결재)를 접은 한 줄. 메신저 모양에서 쓴다. 왼쪽은 말풍선 가장자리와 같은 선이다.
/// iPhone 은 보이는 높이 36 에 누를 자리 44, Mac 은 28.
struct ChatFoldedCardLabel: View {
    let icon: String
    let tint: Color
    let state: String
    let title: String
    var chevron = "chevron.right"
    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: icon).font(.ceSystem(size: 13, weight: .semibold)).foregroundStyle(tint)
            Text(state).font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1).layoutPriority(1)
            Text(title).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1).truncationMode(.tail)
            Image(systemName: chevron).font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(CE.ink3)
        }
        .frame(minHeight: isMac ? 28 : 36)
        .contentShape(Rectangle().inset(by: isMac ? 0 : -4))
    }
}

/// 카드 문구.
enum RequestCardText {
    static var openHelp: String { String(localized: "요청판에서 이 요청 보기") }
    /// 둘째 줄: 누가 무엇을 하는 중인지 + 걸린 시간. '답장 문구 팀장이 일하는 중 · 12분째' / 'PM이 살피는 중 · 2분째' / '끝 · 1시간 20분 걸림'.
    /// `counted`: 앞에 '4가지 중 3 끝'을 붙인다. 두 줄 카드는 셈을 오른쪽에 따로 두므로 뺀다.
    static func statusLine(_ request: OwnerRequest, now: Date, counted: Bool = true) -> String {
        let who = RequestBoardText.assignee(request)
        let doing: String
        switch request.stage {
        case .received: doing = String(localized: "PM에게 넘김")
        case .accepted: doing = String(localized: "PM이 살피는 중")
        case .assigned: doing = String(localized: "\(who)에게 맡김")
        case .inProgress, .unknown:
            doing = request.links.isEmpty ? String(localized: "PM이 살피는 중") : String(localized: "\(who)\(subject(who)) 일하는 중")
        case .reported: doing = String(localized: "PM이 마무리하는 중")
        case .done: doing = String(localized: "끝났어요")
        case .blocked: doing = String(localized: "막혔어요")
        case .dropped: doing = String(localized: "취소했어요")
        }
        // 0.3.5: 시키신 일이 둘 이상이면 앞에 '4가지 중 3 끝'.
        let count = !counted ? nil : request.shownItemCounts.map { RequestItemsText.count(total: $0.total, done: $0.done) }
        return [count, doing, RequestBoardText.elapsed(request, now: now)].compactMap { $0 }.joined(separator: " · ")
    }

    /// 대표가 바로 알아야 하는 줄인가(다른 곳, 못 한 것). 남은 것은 아니다.
    static func needsLook(_ line: RequestItemsLine) -> Bool { if case .left = line { false } else { true } }

    static var itemsHelp: String { String(localized: "시키신 일의 목록 보기") }
    /// iPhone 카드 아래 줄을 읽어 주는 글: '네 가지 중 세 가지 끝, 남은 것: 속도 조절'.
    static func itemsAccessibility(_ request: OwnerRequest) -> String {
        [request.shownItemCounts.map { RequestItemsText.spokenCount(total: $0.total, done: $0.done) }, request.itemsLine.map(RequestItemsText.line)]
            .compactMap { $0 }.joined(separator: ", ")
    }

    /// 담당 이름 뒤의 이/가. 담당은 맡은 일 이름('답장 문구')이라 조사가 없으면 사람이 일하는 문장으로 읽히지 않는다.
    /// '답장 문구 외 1'처럼 숫자로 끝나면 숫자를 읽은 소리(일·이·삼…)의 받침으로 정한다. 영어 화면은 빈 글자.
    static func subject(_ who: String) -> String {
        guard appUsesParticles else { return "" }
        if let last = who.trimmingCharacters(in: .whitespacesAndNewlines).last, let digit = last.wholeNumberValue {
            // 영(ㅇ)·일(ㄹ)·삼(ㅁ)·육(ㄱ)·칠(ㄹ)·팔(ㄹ)은 받침이 있다.
            return [0, 1, 3, 6, 7, 8].contains(digit) ? "이" : "가"
        }
        return particleIGa(who)
    }
}

/// 카드 폭: 받은 말풍선과 같은 규칙(ChatLook.maxWidth, iPhone 칸 폭의 86%), 작업대(평평한 줄)는 720.
private struct RequestCardWidth: ViewModifier {
    @Environment(\.chatLook) private var look
    func body(content: Content) -> some View {
        if CE.style.bubble == .flat {
            content.frame(maxWidth: 720, alignment: .leading)
        } else {
            ChatBubbleWidth(fraction: ChatBubbleMetrics.phoneFraction, cap: look.maxWidth) { content }
        }
    }
}

/// 대화 안 요청 카드를 그릴 비서 칸에서 요청판 목록을 읽는다(요약이 바뀔 때만). 새 서버의 비서 칸에서만 붙인다.
struct RequestCardFeed: ViewModifier {
    @Environment(AppStore.self) private var store
    let active: Bool
    func body(content: Content) -> some View {
        content.task(id: active ? store.requestBoardTaskID : nil) {
            guard active, let key = store.requestBoardReloadKey, let project = store.selectedProjectID,
                  store.connectionStatus == .connected else { return }
            // 잇따른 바뀜을 묶는 0.25초 기다림은 같은 서버·프로젝트의 목록이 있을 때만(다른 프로젝트 목록이면 바로 읽어 비운다).
            if store.requestBoard.showsList(for: store.api, projectID: project) {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
            }
            await store.requestBoard.sync(store.api, projectID: project, key: key)
        }
    }
}
