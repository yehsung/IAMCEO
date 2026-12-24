import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Reply lines (Z 0.2.6)

/// Under the last message: who is on my latest words, one line per recipient (the server's `Message.reply`).
/// While the recipient's turn carries my message, a received-side bubble with three moving dots ("결제 총괄이 답을 쓰는 중…",
/// after a minute "… 읽고 일하는 중 · 3분째"). While it waits (earlier work, waking, checking) or is stopped (approval, usage
/// limit, error), the same bubble holds one status dot and the line says why, in the tone that says who can clear it.
/// The minute count refreshes every 30 seconds; nothing here polls the server.
struct ChatReplyIndicators: View {
    @Environment(AppStore.self) private var store
    let messages: [Message]
    let names: [String: String]
    /// 0.3.1(A2): 비서 칸(대표 대화)의 답 줄인가. 비서가 하는 일(doing)·경과 초·[멈추기]를 그린다(SecretaryReply).
    var secretaryThread = false
    @Environment(\.chatLook) private var look
    @Environment(\.ceMoves) private var moves
    /// 지금 초를 세는 글자가 보인다.
    @State private var wordy = true
    /// 30초 주기의 시작점. 몸체를 다시 계산할 때마다 새로 만들지 않게 한 번만 정한다(예전 `from: .now` 는 스크롤 프레임마다 새로 생겼다).
    static let epoch = Date()
    var body: some View {
        // 대화를 통째로 훑는 일은 글이 바뀔 때 한 번만. 시계는 남은 몇 글의 문구만 다시 셈한다.
        let waiting = ChatReplyFeed.relevant(messages)
        // 비서 칸은 '· 12초'를 세므로 1초마다, 다른 칸은 지금처럼 30초마다 다시 그린다(이 줄만 다시 그린다).
        // 보이는 글자가 없거나 화면이 가려졌으면 천천히 본다.
        let recall = store.serverFeatures.recall
        TimelineView(.periodic(from: Self.epoch, by: Self.pace(secretary: secretaryThread, wordy: wordy || !look.messenger, shown: moves))) { timeline in
            let lines = ChatReplyBoard.statuses(waiting, names: names, now: timeline.date, secretary: secretaryThread, recall: recall)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(lines) { status in
                    ChatReplyLine(status: status, secretaryThread: secretaryThread)
                        .modifier(ChatArrivalEffect(arriving: true, mine: false, done: {}))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .onChange(of: lines.contains { ChatReplyLine.showsLabel($0) }, initial: true) { _, now in wordy = now }
        }
    }

    /// 다시 셈하는 간격(초). 점 셋만 보이면 5초: 오래 걸리면 나오는 글과 멈추기가 늦지 않게.
    static func pace(secretary: Bool, wordy: Bool, shown: Bool, mac: Bool = isMac) -> TimeInterval {
        guard secretary, !mac || shown else { return 30 }
        return mac && !wordy ? 5 : 1
    }
}

/// 답 줄을 정하는 데 필요한 글만 남긴다. 남긴 글로 셈한 답 줄은 전체로 셈한 것과 같다(ChatMemoTests).
enum ChatReplyFeed {
    static func relevant(_ messages: [Message]) -> [Message] {
        // 끝난 상태는 그 팀장의 앞선 글을 지운다: 마지막으로 끝난 글 뒤의 기다리는 글만 본다.
        var settledAt: [String: Int] = [:]
        for (index, message) in messages.enumerated() where message.mine {
            if let reply = message.reply, ChatReplyBoard.settled.contains(reply.state) { settledAt[reply.memberId] = index }
        }
        var keep = Set<Int>()
        for (index, message) in messages.enumerated() where message.mine {
            guard let reply = message.reply, ChatReplyBoard.open.contains(reply.state), index > settledAt[reply.memberId] ?? -1 else { continue }
            keep.insert(index)
        }
        guard !keep.isEmpty else { return [] }
        // '이미 답했는가'는 기다리는 팀장의 가장 늦은 말로 정한다.
        let waiting = Set(keep.compactMap { messages[$0].reply?.memberId })
        let system = String(localized: "message.kind.system", defaultValue: "시스템")
        var last: [String: (index: Int, at: Date)] = [:]
        for (index, message) in messages.enumerated() where !message.mine {
            guard let member = message.memberId, waiting.contains(member), message.kind != "시스템", message.who != "시스템", message.who != system,
                  let at = parseISODate(message.at) else { continue }
            if last[member].map({ $0.at < at }) ?? true { last[member] = (index, at) }
        }
        keep.formUnion(last.values.map(\.index))
        return keep.sorted().map { messages[$0] }
    }
}

private struct ChatReplyLine: View {
    @Environment(AppStore.self) private var store
    @Environment(\.chatLook) private var look
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let status: ChatReplyStatus
    var secretaryThread = false
    /// 0.3.1(A2): 지금 보이는 문구의 갈래. 일반 문구(읽는 중·생각하는 중)로 바뀔 때는 1초 동안 앞 문구(`previous`)를 그대로 둔다.
    @State private var shownPhase: String?
    @State private var previous: ChatReplyStatus?
    @State private var stopping = false
    /// 보일 줄: 일반 문구로 바뀌는 1초 동안만 앞 값, 그 밖에는 늘 지금 값(경과 초가 바뀐다). 모드가 꺼진 칸은 늦추는 일이 없어 늘 지금 값이다.
    private var display: ChatReplyStatus {
        guard status.holdsPrevious, let previous, let shownPhase, shownPhase != status.phase else { return status }
        return previous
    }
    /// 메신저 모양에서 점 옆에 글까지 보일 줄: 오래 걸림, 막힘. 지금 하는 일은 머리의 아잉이 밑에 나온다(SecretaryStatusHeader).
    static func showsLabel(_ line: ChatReplyStatus) -> Bool {
        line.canStop || ![.neutral, .live].contains(line.tone)
    }

    var body: some View {
        if secretaryThread, look.messenger { messengerBody } else { deskBody }
    }

    /// 0.3.4 iPhone: 답이 올 자리에 답과 같은 모양의 말풍선으로 기다린다.
    private var messengerBody: some View {
        let line = display
        let calm = [.neutral, .live].contains(line.tone)
        return VStack(alignment: .leading, spacing: 6) {
            messengerLine(line, calm: calm)
            if isMac, let id = line.sendNowID, !store.isArchive { ChatSendNowButton(messageID: id) }
        }
        .animation(isMac ? CEMotion.use(CEMotion.fold, reduce: reduceMotion) : .snappy(duration: 0.28), value: Self.showsLabel(line) ? line.phase : "")
        .modifier(ReplyLineBehavior(line: line, status: status, shownPhase: $shownPhase, previous: $previous))
    }
    private func messengerLine(_ line: ChatReplyStatus, calm: Bool) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 9) {
                if calm { ChatTypingDots() } else { StatusDot(tone: line.tone, size: 8) }
                if Self.showsLabel(line) {
                    Text(line.label).font(CEFont.tech(.footnote)).foregroundStyle(CE.ink2).lineLimit(2)
                        .contentTransition(.numericText()).transition(.opacity)
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 37)
            .modifier(ChatReceivedSurface())
            if line.canStop { stopButton(line) }
            Spacer(minLength: 0)
        }
    }

    private var deskBody: some View {
        let line = display
        return VStack(alignment: .leading, spacing: 6) {
            deskLine(line)
            if let id = line.sendNowID, !store.isArchive { ChatSendNowButton(messageID: id) }
        }
        .padding(.leading, 2)
        .modifier(ReplyLineBehavior(line: line, status: status, shownPhase: $shownPhase, previous: $previous))
    }
    private func deskLine(_ line: ChatReplyStatus) -> some View {
        HStack(alignment: .center, spacing: 10) {
            // 0.3.4: 비서 칸은 이 프로젝트의 아잉이가 답을 쓰고 있다.
            if secretaryThread, let character = store.secretaryCharacter {
                SecretaryAvatar(character: character, mood: line.typing || line.tone == .neutral || line.tone == .live ? .calm : .worried,
                                size: 36, lively: line.typing).padding(.trailing, -4)
            }
            ChatReplyBubble(typing: line.typing, tone: line.tone)
            Text(line.label)
                .font(CEFont.meta)
                .foregroundStyle(line.tone == .neutral || line.tone == .live ? CE.ink2 : line.tone.color)
                .ceLineHeight(12.5, 1.4)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityLabel(line.accessibilityLabel)
            if line.canStop { stopButton(line) }
            Spacer(minLength: 0)
        }
    }

    /// 두 모양이 같이 쓰는 읽어 주기와 '일반 문구는 1초 늦게' 규칙.
    private struct ReplyLineBehavior: ViewModifier {
        let line: ChatReplyStatus
        let status: ChatReplyStatus
        @Binding var shownPhase: String?
        @Binding var previous: ChatReplyStatus?
        func body(content: Content) -> some View {
        content
        .accessibilityElement(children: line.canStop || line.sendNowID != nil ? .contain : .ignore)
        .accessibilityLabel(line.accessibilityLabel)
        .accessibilityAddTraits(.updatesFrequently)
        .onAppear { if shownPhase == nil { shownPhase = status.phase; previous = status } }
        .onChange(of: status) { _, now in
            // 늦추지 않는 문구(구체 상태·다른 칸)와 이미 보이는 갈래는 바로 따라간다.
            if !now.holdsPrevious || now.phase == shownPhase { shownPhase = now.phase; previous = now }
        }
        .task(id: status.phase) {
            // 일반 문구(읽는 중·생각하는 중)로 바뀔 때만 1초 뒤에. 그 사이 구체 상태가 오면 이 기다림은 버려지고 구체 문구가 바로 보인다.
            guard status.holdsPrevious, previous != nil, shownPhase != status.phase else { return }
            try? await Task.sleep(for: .seconds(1))
            guard !Task.isCancelled else { return }
            shownPhase = status.phase; previous = status
        }
        }
    }

    /// 45초 넘게 움직임이 없는 비서 턴을 멈춘다(POST /api/members/:id/interrupt, 팀 화면의 '중단'과 같은 길).
    @ViewBuilder private func stopButton(_ line: ChatReplyStatus) -> some View {
        if let member = store.members.first(where: { $0.id.utf8.elementsEqual(line.memberID.utf8) }), !store.isArchive {
            Button {
                Task {
                    stopping = true
                    _ = await store.memberAction(member, action: "interrupt")
                    stopping = false
                }
            } label: {
                HStack(spacing: 4) {
                    if stopping { ProgressView().controlSize(.mini) }
                    Text(stopping ? String(localized: "멈추는 중") : String(localized: "멈추기"))
                }
            }
            .ceSecondaryButton()
            .controlSize(.small)
            .fixedSize()
            .disabled(stopping || !store.uiCanWrite)
            .help("비서가 하던 턴을 멈춥니다. 다시 보내면 이어서 읽습니다.")
        }
    }
}

/// 0.4.0: 하던 일을 멈추고 기다리는 글을 바로 보낸다. 하던 일이 끊기므로 한 번 묻는다.
/// 서버가 넣는 중이거나 확인하는 중이면 기다림의 사유가 바뀌어 이 버튼이 사라진다.
struct ChatSendNowButton: View {
    let messageID: String
    @Environment(AppStore.self) private var store
    @State private var asking = false
    /// 서버가 받았다. 기다림의 상태가 곧 바뀌므로 잠시 다시 누르지 않게 둔다.
    @State private var sent = false
    private var busy: Bool { sent || store.pendingActions.contains(AppStore.sendNowKey(messageID)) }
    var body: some View {
        Button { asking = true } label: {
            HStack(spacing: 4) {
                if busy { ProgressView().controlSize(.mini) }
                Text(busy ? String(localized: "멈추는 중") : String(localized: "멈추고 지금 보내기"))
            }
        }
        .ceSecondaryButton()
        .controlSize(.small)
        .fixedSize()
        .disabled(busy || !store.uiCanWrite)
        .confirmationDialog(String(localized: "하던 일이 중간에 끊겨요"), isPresented: $asking, titleVisibility: .visible) {
            Button(String(localized: "멈추고 지금 보내기"), role: .destructive) { Task { await send() } }
            Button("취소", role: .cancel) {}
        }
    }
    private func send() async {
        guard await store.sendNow(messageID: messageID) else { return }
        sent = true
        // 멈추지 못했으면 언제까지나 '멈추는 중'이라고 하지 않는다.
        try? await Task.sleep(for: .seconds(20))
        sent = false
    }
}

/// A small received-side bubble (radius 15 15 15 5: the tail points at the speaker, mirroring my bubble's 18 18 5 18) on the
/// report card's plate. Reduce Transparency: the solid plate.
private struct ChatReplyBubble: View {
    let typing: Bool
    let tone: Tone
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    var body: some View {
        let shape = UnevenRoundedRectangle(topLeadingRadius: 15, bottomLeadingRadius: 5, bottomTrailingRadius: 15, topTrailingRadius: 15, style: .continuous)
        Group {
            if typing { ChatTypingDots() } else { StatusDot(tone: tone, size: 7) }
        }
        .frame(width: 46, height: 30)
        .background(reduceTransparency ? CE.plateSolid : ChatPalette.cardFill, in: shape)
        .overlay { shape.strokeBorder(reduceTransparency ? CE.lineStrong : CE.isStandard ? CE.wash.opacity(0.08) : CE.line, lineWidth: CE.borderWidth) }
        .accessibilityHidden(true)
    }
}

/// Three dots that rise and brighten in turn. Reduce Motion (and a tab that is not on screen) keeps them still.
/// 0.3.1 검토(app-ui-3): 예전에는 onAppear 에서 상태를 켜고 `.repeatForever` 애니메이션을 달았다. 처음 보일 때 부모 배치가 움직이면
/// (답 줄이 꼬리에 붙고 맨 아래 따라가기가 여러 번 도는 때) 그 위치 이동까지 영원히 되풀이하는 애니메이션에 담겨, iPhone 에서 점 하나가
/// 말풍선 밖 약 48pt 아래에서 깜박였다. 그래서 SwiftUI 의 되풀이 애니메이션을 쓰지 않고 레이어가 `lift` 의 식대로 그린다(부모 위치는 늘 지금 배치 그대로다).
struct ChatTypingDots: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ceMoves) private var moves
    @Environment(\.self) private var environment
    /// 한 번 오르고 내리는 데 걸리는 시간(0.45초씩), 점 사이의 늦음.
    nonisolated static let period: Double = 0.9
    nonisolated static let stagger: Double = 0.15

    /// 그 시각의 점 하나의 들림(0 = 쉼, 1 = 가장 높고 밝음). easeInOut 으로 0.45초 오르고 0.45초 내린다.
    nonisolated static func lift(at time: TimeInterval, index: Int) -> Double {
        guard time.isFinite else { return 0 }
        var phase = (time - Double(index) * stagger).truncatingRemainder(dividingBy: period)
        if phase < 0 { phase += period }
        let half = period / 2
        let x = phase < half ? phase / half : (period - phase) / half
        return x * x * (3 - 2 * x)
    }

    var body: some View {
        let moving = ChatReplyBoard.dotsMove(reduceMotion: reduceMotion, tabVisible: moves)
        if moving {
            LayerMotionSurface(motion: .dots(CE.ink2.resolve(in: environment).cgColor))
                .frame(width: LayerMotion.dotSize * 3 + LayerMotion.dotGap * 2, height: LayerMotion.dotSize)
        } else {
            HStack(spacing: LayerMotion.dotGap) {
                ForEach(0..<3, id: \.self) { _ in Circle().fill(CE.ink2).frame(width: LayerMotion.dotSize, height: LayerMotion.dotSize).opacity(0.75) }
            }
        }
    }
}
