import SwiftUI

// MARK: - 0.3.1 대화 안 요청 카드 (명세 §5 A3, D3, ux-design U2)
//
// 비서가 PM 에게 넘긴 요청 하나에 카드 하나. 비서가 '맡겼어요'라고 답한 말풍선(OwnerRequest.replyMessageId) 바로 아래에 붙고,
// 그 글이 없으면 요청을 만든 대표 글 아래에 붙는다(RequestCardPlacement). 단계가 바뀌면 새 글을 쓰지 않고 그 자리에서 고친다
// (요청판 목록이 바뀌면 같은 카드가 다시 그려진다). 끝이면 결과 한 줄 + '결과 보기', 막힘이면 까닭(대표가 할 일) + '결과 보기'.
// 누르면 Mac 은 오른쪽 요청판 칸(좁으면 시트), iPhone 은 요청판 시트에서 그 요청을 펼친다.
// 비서 모드의 비서 칸에서, 새 서버(capabilities.secretaryChat)일 때만 그린다. 옛 서버는 카드 없이 지금 그대로다.

struct RequestProgressCard: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let request: OwnerRequest

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        VStack(alignment: .leading, spacing: 8) {
            Button { router.openRequestBoard(focus: request.id) } label: { summary.contentShape(Rectangle()) }
                .buttonStyle(.plain)
                .help(RequestCardText.openHelp)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(RequestBoardText.accessibility(request, now: Date()))
                .accessibilityHint(RequestCardText.openHelp)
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

/// 카드 문구.
enum RequestCardText {
    static var openHelp: String { String(localized: "요청판에서 이 요청 보기") }
    /// 둘째 줄: 누가 무엇을 하는 중인지 + 걸린 시간. '답장 문구 팀장이 일하는 중 · 12분째' / 'PM이 살피는 중 · 2분째' / '끝 · 1시간 20분 걸림'.
    static func statusLine(_ request: OwnerRequest, now: Date) -> String {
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
        return [doing, RequestBoardText.elapsed(request, now: now)].compactMap { $0 }.joined(separator: " · ")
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

/// 카드 폭: 받은 말풍선과 같은 규칙(Mac 최대 620, iPhone 칸 폭의 85%), 작업대(평평한 줄)는 720.
private struct RequestCardWidth: ViewModifier {
    func body(content: Content) -> some View {
        if CE.style.bubble == .flat {
            content.frame(maxWidth: 720, alignment: .leading)
        } else {
            ChatBubbleWidth(fraction: ChatBubbleMetrics.phoneFraction, cap: isMac ? ChatBubbleMetrics.macMaxWidth : .infinity) { content }
        }
    }
}

/// 대화 안 요청 카드를 그릴 비서 칸에서 요청판 목록을 읽는다(요약이 바뀔 때만). 새 서버의 비서 칸에서만 붙인다.
struct RequestCardFeed: ViewModifier {
    @Environment(AppStore.self) private var store
    let active: Bool
    func body(content: Content) -> some View {
        content.task(id: active ? store.requestBoardReloadKey : nil) {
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
