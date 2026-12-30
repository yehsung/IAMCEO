import SwiftUI

/// The CLI approval window as the web's ApprovalPanel draws it (approval.css): a "승인 창" kicker with 다시 읽기, the
/// window's title, its text in a deep monospaced well, the question, numbered options tagged 승인 / 거절 (and
/// "이후에도 적용" for choices that change the session's permissions), then the inbox confirm bar. Backed by the CLI
/// approval API; the screen text is shown as read, never translated.
struct CLIApprovalCard: View {
    @Environment(AppStore.self) private var store
    let member: Member
    /// 결재함 칸은 줄을 접으면 카드가 사라지므로 상태를 밖에 둔다. 없으면 카드가 쥔다.
    var session: CLIApprovalSession? = nil
    /// What to say when the window cannot be answered here (the inbox: "answer it in the terminal"). nil draws nothing.
    var fallback: String? = nil
    @State private var own = CLIApprovalSession()
    @State private var reading = false
    @State private var readSeq = 0
    @State private var refreshes = CLIApprovalRefresh()
    @State private var bodyHeight: CGFloat = 0
    @Environment(\.sidePanel) private var panel
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var live: CLIApprovalSession { session ?? own }

    var body: some View {
        Group {
            if member.canReadCLIApproval {
                VStack(alignment: .leading, spacing: 10) {
                    if !live.loaded {
                        statusLine(String(localized: "승인 창을 읽는 중입니다"), color: CE.ink2)
                    } else if let prompt = live.prompt, !live.sent {
                        head
                        window(prompt)
                        VStack(spacing: 8) {
                            ForEach(prompt.options) { option in
                                CLIOptionTile(option: option, picked: live.picked == option.n) {
                                    live.picked = live.picked == option.n ? nil : option.n
                                    live.error = nil
                                }
                                .disabled(live.busy || !store.canWrite)
                            }
                        }
                        if let option = prompt.options.first(where: { $0.n == live.picked }) {
                            ConfirmBar(quoted: nil, verb: option.reject ? String(localized: "거절 확인") : String(localized: "확인"), hint: confirmHint(option), busy: live.busy,
                                       disabled: !store.canWrite, stretch: !isMac,
                                       onConfirm: { Task { await answer(prompt, option: option.n) } }, onCancel: { live.picked = nil })
                        }
                    } else if live.sent {
                        head
                        sentStatus
                    } else if let fallback {
                        // Web .apv--fallback: how to answer it in the terminal, 다시 읽기 at the end of the panel.
                        statusLine(fallback, color: CE.ink2)
                        HStack {
                            Spacer(minLength: 0)
                            rereadButton(String(localized: "다시 읽기"))
                        }
                    } else {
                        rereadButton(String(localized: "승인 창 다시 읽기"))
                    }
                    if let error = live.error { statusLine(error, color: CE.danger) }
                    if let readError = live.readError { statusLine(readError, color: CE.danger) }
                }
                .animation(isMac ? CEMotion.use(CEMotion.fold, reduce: reduceMotion) : .easeOut(duration: 0.18), value: live.picked)
                // 관측 시각(observedAt)은 서버가 1초마다 고쳐 써서 스냅샷마다 다르다. 이것을 task id에 넣으면 읽기가
                // 스냅샷마다 취소·재시작되어, 서버 응답이 느릴 때 '읽는 중'에서 영영 못 벗어난다.
                .task(id: CLIApprovalCard.readIdentity(namespace: store.writeNamespace, member: member)) { await read() }
                .onChange(of: member.statusObservation?.observedAt) { _, _ in refresh() }
            } else if let fallback {
                statusLine(fallback, color: CE.ink2)
            }
        }
        // 세 칸 화면에서는 명령 승인에 빠른 키를 붙이지 않는다.
        .modifier(ApprovalKeyboardShortcuts(
            active: panel == nil,
            enabled: store.uiCanWrite && !live.busy && !reading && !live.sent,
            chosen: live.picked.map { "\($0)" },
            onNumber: { number in
                guard let option = live.prompt?.options.first(where: { $0.n == number }) else { return false }
                live.picked = option.n; live.error = nil
                return true
            },
            onReturn: {
                if let prompt = live.prompt, let picked = live.picked { Task { await answer(prompt, option: picked) } }
            },
            onCancel: { live.picked = nil }))
    }

    // MARK: Pieces

    /// Web .apv-head: the kicker (12.5 / 650 in the approval colour) and a small ghost 다시 읽기.
    private var head: some View {
        HStack(spacing: 8) {
            Text("승인 창").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.approval)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 0)
            rereadButton(String(localized: "다시 읽기"))
                .padding(.vertical, -6)
        }
    }

    private func rereadButton(_ title: String) -> some View {
        Button(reading ? String(localized: "읽는 중") : title) { Task { await read() } }
            .ceGhostButton().ceCompactControl()
            .disabled(reading || live.busy || !store.canWrite)
            .accessibilityLabel(reading ? "승인 창 읽는 중" : "승인 창 다시 읽기")
    }

    /// Title 15.5 / 650 at 1.4, the window text in a deep monospaced well (12.5 at 1.5, up to 280 tall, scrolling),
    /// and the question 14.5 / 600 at 1.45.
    @ViewBuilder private func window(_ prompt: CLIApprovalPrompt) -> some View {
        if !prompt.title.isEmpty {
            Text(prompt.title)
                .font(isMac ? .ceSystem(size: 15.5, weight: .semibold) : CEFont.rowTitle)
                .tracking(-0.16)
                .lineSpacing(CELeading.spacing(15.5, 1.4))
                .foregroundStyle(CE.ink)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        if !prompt.body.isEmpty {
            let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
            ScrollView(.vertical) {
                Text(prompt.body)
                    .font(CEFont.mono)
                    .lineSpacing(CELeading.spacing(12.5, 1.5))
                    .foregroundStyle(CE.ink)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.vertical, 10).padding(.horizontal, 12)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { bodyHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: min(max(bodyHeight, 20), 280))
            .background(CE.setupWell(0.72), in: shape)
            .overlay { shape.strokeBorder(CE.setupRim(CE.line)) }
        }
        if !prompt.question.isEmpty {
            Text(prompt.question)
                .font(isMac ? .ceSystem(size: 14.5, weight: .semibold) : CEFont.rowTitle)
                .lineSpacing(CELeading.spacing(14.5, 1.45))
                .foregroundStyle(CE.ink)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    /// Web .apv-sent: what was pressed, in the ok colour; the session state is still being confirmed.
    private var sentStatus: some View {
        let pressed = Text(live.sentLine ?? String(localized: "선택을 보냈습니다")).foregroundStyle(CE.success)
        let checking = Text(" · 세션 상태를 확인하고 있습니다").foregroundStyle(CE.ink2)
        return Text("\(pressed)\(checking)")
            .font(CEFont.note)
            .lineSpacing(CELeading.note)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// Notes, waits and errors: 13.5 at 1.45 (web .apv-wait / .apv-error / .ibx-blocked__hint).
    private func statusLine(_ text: String, color: Color) -> some View {
        Text(text).font(CEFont.note).foregroundStyle(color).lineSpacing(CELeading.note)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func confirmHint(_ option: CLIApprovalOption) -> String {
        if option.reject { return String(localized: "칸에서 이 거절을 누릅니다.") }
        return option.persists ? String(localized: "칸에서 이 선택지를 누릅니다. 이번 한 번이 아니라 이후에도 적용됩니다.") : String(localized: "칸에서 이 선택지를 누릅니다.")
    }

    // MARK: Reading and answering

    /// 처음 읽기와 다시 읽기의 단위: 연결·직원이 같으면 진행 중인 읽기를 취소하지 않는다.
    static func readIdentity(namespace: String, member: Member) -> String { "\(namespace)|\(member.id)" }

    /// 새 관측이 올 때마다 창을 조용히 다시 읽는다(창이 바뀌었을 수 있다). 진행 중인 읽기는 끝까지 두고,
    /// 그 사이 온 요청은 끝난 뒤 한 번으로 합친다. 버튼의 '읽는 중' 표시와 숫자 단축키는 건드리지 않는다.
    @MainActor private func refresh() {
        guard live.loaded, refreshes.request() else { return }
        let identity = CLIApprovalCard.readIdentity(namespace: store.writeNamespace, member: member)
        Task { @MainActor in
            repeat { await read(quiet: true) }
            while refreshes.finished() && identity == CLIApprovalCard.readIdentity(namespace: store.writeNamespace, member: member)
            refreshes = CLIApprovalRefresh()
        }
    }

    @MainActor private func read(quiet: Bool = false) async {
        let namespace = store.writeNamespace, live = self.live
        var token = 0
        if !quiet { readSeq += 1; token = readSeq; reading = true }
        defer { if !quiet, token == readSeq { reading = false } }
        do {
            let next = try await store.readCLIApproval(member)
            guard !Task.isCancelled, namespace == store.writeNamespace else { return }
            live.take(next)
        } catch {
            guard !Task.isCancelled, namespace == store.writeNamespace else { return }
            live.prompt = nil; live.picked = nil
            live.readError = friendlyLoadError(error, what: "승인 창", verb: "읽지")
            live.loaded = true
        }
    }

    @MainActor private func answer(_ prompt: CLIApprovalPrompt, option: Int) async {
        let live = self.live
        guard !live.busy else { return }
        live.busy = true; live.error = nil
        defer { live.busy = false }
        if await store.answerCLIApproval(member, prompt: prompt, option: option) {
            live.sentLine = prompt.options.first(where: { $0.n == option }).map { String(localized: "눌렀습니다: \($0.n). \($0.label)") }
            live.sent = true; live.prompt = nil; live.picked = nil
        } else {
            live.error = store.errorMessage.map(friendlyError) ?? String(localized: "선택 결과를 확인하지 못했습니다. 창을 다시 확인하세요.")
            live.picked = nil
            await read()
        }
    }
}

/// 승인 창 하나를 읽고 답하는 동안의 상태.
@MainActor @Observable final class CLIApprovalSession {
    var prompt: CLIApprovalPrompt?
    var picked: Int?
    var busy = false
    var error: String?
    var readError: String?
    var sent = false
    var sentLine: String?
    /// False until the first read answers: "읽는 중" instead of an empty panel or a re-read button.
    var loaded = false

    /// 새로 읽은 창. 다른 창으로 바뀌었으면 고른 것을 버린다.
    func take(_ next: CLIApprovalPrompt?) {
        if next?.fingerprint != prompt?.fingerprint {
            picked = nil
            if next != nil { sent = false; sentLine = nil }
        }
        prompt = next
        readError = nil
        loaded = true
    }
}

/// 승인 창 자동 다시 읽기의 합치기: 한 번에 하나만 읽고, 읽는 동안 온 요청은 끝난 뒤 한 번만 더 읽는다.
struct CLIApprovalRefresh: Equatable {
    private(set) var running = false
    private(set) var queued = false
    /// true면 지금 읽기를 시작한다. false면 진행 중인 읽기 뒤로 미뤘다.
    mutating func request() -> Bool {
        if running { queued = true; return false }
        running = true
        return true
    }
    /// 읽기 하나가 끝났다. true면 미뤄 둔 요청이 있어 한 번 더 읽는다.
    mutating func finished() -> Bool {
        if queued { queued = false; return true }
        running = false
        return false
    }
}

private extension CLIApprovalOption {
    /// Changes the session's permission settings instead of answering once (web ApprovalPanel PERSISTS).
    var persists: Bool {
        !reject && label.range(of: "don'?t ask again|do not ask again|always allow|allow all|during this session|for this session|auto-accept|accept edits|bypass|switch to .*mode",
                               options: [.regularExpression, .caseInsensitive]) != nil
    }
    /// A plain "Yes…" choice (web: the 승인 badge).
    var approves: Bool {
        !reject && label.trimmingCharacters(in: .whitespaces).range(of: "^yes\\b", options: [.regularExpression, .caseInsensitive]) != nil
    }
}

/// Web .apv-opt: the option number in a mono gutter, the label 14.5 / 600 at 1.45, tags under it. Picked is the violet
/// drop with a focus ring; a picked rejection is red (danger .2 with a 2pt danger ring).
private struct CLIOptionTile: View {
    let option: CLIApprovalOption
    let picked: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.ceInsideGlass) private var insideCard
    @State private var hovering = false

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous)
        Button(action: action) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text("\(option.n).")
                    .font(.ceSystem(size: 13, design: .monospaced)).monospacedDigit()
                    .foregroundStyle(CE.ink3)
                    .frame(minWidth: 19, alignment: .leading)
                VStack(alignment: .leading, spacing: 5) {
                    Text(option.label)
                        .font(isMac ? .ceSystem(size: 14.5, weight: .semibold) : CEFont.rowTitle)
                        .lineSpacing(CELeading.spacing(14.5, 1.45))
                        .foregroundStyle(isEnabled || picked ? CE.ink : CE.ink2)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    if option.reject || option.approves || option.persists {
                        HStack(spacing: 8) {
                            if option.reject { Tag(String(localized: "거절"), tone: .danger) } else if option.approves { Tag(String(localized: "승인"), tone: .success) }
                            if option.persists { Text("이후에도 적용").font(CEFont.meta).foregroundStyle(CE.ink3) }
                        }
                    }
                }
                Spacer(minLength: 0)
                if picked {
                    Image(systemName: "checkmark").font(.ceSystem(size: 13, weight: .bold)).foregroundStyle(CE.onSelection)
                        .accessibilityHidden(true)
                }
            }
            .padding(.horizontal, 14).padding(.vertical, 11)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .topLeading)
            .background(fill, in: shape)
            .overlay { shape.strokeBorder(stroke.color, lineWidth: stroke.width) }
            .contentShape(shape)
            .animation(CEMotion.fade, value: picked)
        }
        .buttonStyle(OptionPressStyle())
        .onHover { hovering = $0 }
        .accessibilityLabel(accessibilityText)
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityHint("고른 뒤 아래 확인 버튼을 눌러야 칸에서 누릅니다")
    }

    private var accessibilityText: String {
        var parts = ["\(option.n). \(option.label)"]
        if option.reject { parts.append(String(localized: "거절")) } else if option.approves { parts.append(String(localized: "승인")) }
        if option.persists { parts.append(String(localized: "이후에도 적용")) }
        return parts.joined(separator: ", ")
    }

    private var fill: Color {
        if picked { return option.reject ? CE.danger.opacity(0.2) : CE.borderless ? CE.selectionFill : CE.violet.opacity(0.5) }
        // 깔끔: 회색 카드 안에서는 흰 칸, 흰 바탕에서는 옅은 회색 칸.
        if CE.borderless, insideCard, !hovering { return CE.controlFill }
        return CE.wash.opacity(hovering && isEnabled ? 0.11 : 0.06)
    }

    private var stroke: (color: Color, width: CGFloat) {
        if CE.borderless { return (.clear, 0) }
        if picked { return (option.reject ? CE.danger : CE.accent, 2) }
        return (CE.wash.opacity(0.14), 1)
    }
}

// MARK: - 0.3.4 승인 카드(도구 승인·터미널 확인 창)

/// 대화 안 결재 카드와 결재함이 함께 쓰는 승인 카드의 속. 쉬운 설명 한 줄, 왜 묻는지 한 문장, 로그 칸, 단추.
/// 다른 결재처럼 고른 뒤 같은 자리에서 한 번 더 눌러야 보낸다. 글로 답할 때는 적고 보내기를 누르면 바로 보낸다.
struct ToolPermissionPanel: View {
    @Environment(Router.self) private var router
    let decision: Decision
    let card: PermissionCardInfo
    /// 직원 이름. 결재함은 카드 머리에 이미 있어 비운다.
    var who: String? = nil
    @Binding var choice: String?
    @Binding var note: String
    let busy: Bool
    /// 지금은 답할 수 없다(연결 끊김·보관함·낡은 카드).
    let locked: Bool
    var lockReason: String? = nil
    /// 방금 보낸 답의 결과(보내지 못함·이미 닫힘·화면이 바뀜).
    var message: String? = nil
    var confirmID: String? = nil
    /// 대화 목록 안의 카드. 고를 때 행 높이가 크게 바뀌면 목록이 배치를 되풀이하는 것이 화면 멈춤의 원인으로 보여(추정), 글은 정한 높이 안에서 넘겨 본다.
    var inChat = false
    /// 전체 글을 보러 연 시트: 처음부터 다 펼쳐 둔다.
    var startsUnfolded = false
    /// true 면 선택지 없이 적은 글만 보낸다.
    let onSubmit: (_ textOnly: Bool) -> Void
    @FocusState private var typing: Bool
    /// 대화 안 카드의 글을 아직 끝까지 보지 않았다.
    @State private var unread = false

    private var picked: DecisionOption? { card.options.first { $0.k == choice && !card.locks($0) } }
    private var typed: Bool { card.note(for: nil, typed: note) != nil }

    var body: some View {
        VStack(alignment: .leading, spacing: 11) {
            VStack(alignment: .leading, spacing: 4) {
                if let who {
                    Text(card.described ? String(localized: "\(who)의 설명") : "\(who) · \(card.action)").font(CEFont.note).foregroundStyle(CE.ink2).lineLimit(1)
                }
                KeptText(card.headline).font(isMac ? CEFont.rowTitle : .callout.weight(.semibold)).foregroundStyle(CE.ink)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                if card.described, who == nil {
                    Text("직원이 적은 설명").font(CEFont.meta).foregroundStyle(CE.ink3)
                }
                if !card.reason.isEmpty {
                    KeptText(card.reason).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if card.deletes {
                    Label(card.irreversible ? "되돌리기 어려운 명령이 들어 있습니다" : "지우는 명령이 들어 있습니다", systemImage: "exclamationmark.triangle.fill")
                        .font(CEFont.note.weight(.medium)).foregroundStyle(CE.attention)
                        .layoutProbe("permission.deletes")
                }
            }
            let limit: Int? = card.showsScreen ? card.primary == nil ? nil : 12 : 6
            if inChat, let limit {
                PermissionLogWindow(text: card.log, folder: card.folder, lines: limit, unread: $unread, openFull: openFull)
            } else {
                PermissionLogWell(text: card.log, folder: card.folder, limit: limit, startsUnfolded: startsUnfolded, unread: $unread,
                                  unfolded: picked.map { !card.denies($0) } ?? false)
            }
            if card.masked > 0 {
                Text("비밀로 보이는 값 \(card.masked)곳을 가렸습니다").font(CEFont.meta).foregroundStyle(CE.ink2)
            }
            if let screen = card.screen { PermissionScreenPeek(text: screen, inChat: inChat) }
            if card.truncated { cutNotice }
            Group {
                if busy { sending } else if let picked { confirm(picked) } else { answers }
            }
            .disabled(locked)
            if let message { PermissionNote(text: message) }
            if let lockReason { Text(lockReason).font(CEFont.meta).foregroundStyle(CE.ink2) }
            if let left = minutesLeft, picked == nil, !busy {
                Text("답이 없으면 \(left)분 뒤 닫힙니다").font(CEFont.meta).foregroundStyle(CE.ink3)
            }
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .sensoryFeedback(.selection, trigger: choice)
        .onChange(of: typing) { _, focused in router.inlineFieldFocused = focused }
        .onDisappear { if typing { router.inlineFieldFocused = false } }
        .layoutProbe("permission.panel.\(decision.id)")
    }

    private func openFull() { router.decisionSheet = DecisionSheetSelection(decision: decision, mode: .answer, showsAll: true, choice: choice) }

    private var minutesLeft: Int? {
        let _ = MinuteClock.shared.minute
        guard let until = card.expiresAt, until > Date() else { return nil }
        return max(1, Int((until.timeIntervalSinceNow / 60).rounded(.up)))
    }

    /// 다 보이지 않는 카드: 왜 허용이 잠겼는지와 직접 볼 곳.
    private var cutNotice: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("내용이 길어 다 보이지 않습니다. 여기서는 거절만 할 수 있고, 허용은 터미널에서 직접 보고 해 주세요.")
                .font(CEFont.note).foregroundStyle(CE.ink).lineSpacing(CELeading.note)
                .fixedSize(horizontal: false, vertical: true)
            if let member = decision.memberId {
                Button("터미널 열기") { router.openTerminal(member) }
                    .buttonStyle(.plain).font(CEFont.note.weight(.semibold)).foregroundStyle(CE.accent)
                    .frame(minHeight: isMac ? 26 : 40).contentShape(Rectangle())
            }
        }
        .layoutProbe("permission.cut")
    }

    private var sending: some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text(card.source == .screen ? String(localized: "터미널에 보내는 중") : String(localized: "보내는 중")).font(CEFont.note).foregroundStyle(CE.ink2)
        }
        .frame(maxWidth: .infinity, minHeight: 40)
        .accessibilityElement(children: .combine)
    }

    // MARK: 고르기

    @ViewBuilder private var answers: some View {
        VStack(alignment: .leading, spacing: 10) {
            if card.options.count == 2 {
                // 글이 짧으면 나란히, 길면 쌓는다(쌓을 때는 허용이 위).
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { ForEach(card.sideBySide, id: \.k) { button($0) }; if isMac { Spacer(minLength: 0) } }
                        .environment(\.decisionPillFits, true)
                    VStack(alignment: .leading, spacing: 8) { ForEach(card.stacked, id: \.k) { button($0) } }
                }
            } else if isMac {
                VStack(spacing: 8) {
                    ForEach(card.options, id: \.k) { option in
                        OptionTile(option: option, recommended: false, picked: false, somethingPicked: false, wasLastChoice: false) { choice = option.k }
                            .disabled(card.locks(option))
                    }
                }
            } else {
                VStack(spacing: 8) { ForEach(card.options, id: \.k) { button($0) } }
            }
            if card.acceptsText { textReply }
        }
    }

    @ViewBuilder private func button(_ option: DecisionOption) -> some View {
        let filled = option.k == card.primary
        let atOnce = card.allowsAtOnce(option) && !unread
        let press = Button {
            typing = false; choice = option.k
            if atOnce { onSubmit(false) }
        } label: { Text(option.label) }
        Group {
            if !isMac { press.buttonStyle(DecisionPillStyle(filled: filled)) }
            else if filled { press.ceProminentButton() } else { press.ceSecondaryButton() }
        }
        .disabled(card.locks(option))
        .help(option.desc ?? option.label)
        .accessibilityHint(card.locks(option) ? "내용이 다 보이지 않아 잠겼습니다" : atOnce ? "누르면 바로 허용됩니다" : "고른 뒤 아래 확인 버튼을 눌러야 결정이 전달됩니다")
        .layoutProbe("permission.option.\(option.k)")
    }

    /// 터미널에 넣을 글. 보내면 그 글을 치고 Enter 를 누른다.
    private var textReply: some View {
        HStack(alignment: .bottom, spacing: 8) {
            TextField("터미널에 보낼 글", text: $note, axis: .vertical)
                .lineLimit(1...4).focused($typing)
                .modifier(PermissionFieldWell(focused: typing))
            Button { typing = false; onSubmit(true) } label: {
                Image(systemName: "arrow.up").font(.ceSystem(size: 15, weight: .semibold))
                    .foregroundStyle(typed ? CE.onAccent : CE.ink3)
                    .frame(width: 44, height: 44)
                    .background(typed ? CE.accentFill : CE.wash.opacity(0.07), in: Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(.plain).disabled(!typed)
            .help("이 글을 터미널에 넣고 Enter를 누릅니다")
            .accessibilityLabel("터미널에 글 보내기")
            .layoutProbe("permission.text.send")
        }
    }

    // MARK: 확인

    private func confirm(_ option: DecisionOption) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let desc = option.desc, !desc.isEmpty {
                Text(desc).font(CEFont.note).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
            }
            if card.takesReason(option.k) {
                TextField("거절하는 까닭 (선택)", text: $note, axis: .vertical)
                    .lineLimit(1...4).focused($typing)
                    .modifier(PermissionFieldWell(focused: typing))
            }
            // 안 본 줄을 두고 허용하지 않는다: 끝까지 넘겨 보기 전에는 같은 자리의 단추가 전체 글을 연다.
            let hidden = unread && !card.denies(option)
            let send = HeldConfirmButton { typing = false; if hidden { openFull() } else { onSubmit(false) } } label: {
                Text(hidden ? String(localized: "전체 내용 보고 결정") : InlineDecisionText.confirm(option.label))
            }
            let cancel = Button("취소") { typing = false; choice = nil }
            if isMac {
                HStack(spacing: 8) { send.ceProminentButton(); cancel.ceGhostButton() }
            } else {
                send.buttonStyle(DecisionPillStyle(filled: true)).layoutProbe("permission.confirm")
                cancel.buttonStyle(DecisionPillStyle(filled: false))
            }
        }
        .modifier(PermissionConfirmID(id: confirmID))
        .transition(.opacity)
    }
}

/// 결과 한 줄. 경고 색은 지우는 명령에만 쓰므로 조용한 색이다.
struct PermissionNote: View {
    let text: String
    var body: some View {
        Label(text, systemImage: "info.circle")
            .font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
            .fixedSize(horizontal: false, vertical: true)
            .layoutProbe("permission.note")
    }
}

/// 명령이나 화면 글을 보이는 로그 칸. `limit` 줄까지 접고 '전체 보기'로 펼친다(nil 이면 다 보인다).
private struct PermissionLogWell: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var motion: Animation { isMac ? CEMotion.use(CEMotion.fold, reduce: reduceMotion) : .easeOut(duration: 0.18) }
    let text: String
    let folder: String?
    let limit: Int?
    var startsUnfolded = false
    /// 접혀서 안 보이는 줄이 있다.
    var unread: Binding<Bool> = .constant(false)
    /// 허용을 고르면 접힌 줄을 모두 펼친다(안 본 줄을 두고 허용하지 않게).
    var unfolded = false
    @State private var expanded = false
    @State private var shown: CGFloat = 0
    @State private var full: CGFloat = 0

    private var font: Font { isMac ? CEFont.mono : .system(.footnote, design: .monospaced) }
    private var folds: Bool { limit != nil && (expanded || full > shown + 1) }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        VStack(alignment: .leading, spacing: 6) {
            if let folder {
                Text(verbatim: folder).font(.system(.caption2, design: .monospaced)).foregroundStyle(CE.ink3)
                    .lineLimit(1).truncationMode(.head)
                    .accessibilityLabel("폴더 \(folder)")
            }
            Text(verbatim: text).font(font).lineSpacing(3).foregroundStyle(CE.codeText)
                .lineLimit(expanded ? nil : limit)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
                .background(alignment: .topLeading) {
                    // 접힌 줄이 있는지 재는 글. 그리지 않는다.
                    if limit != nil, !expanded {
                        Text(verbatim: text).font(font).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { full = $0 }
                            .hidden().accessibilityHidden(true)
                    }
                }
            if folds {
                Button { withAnimation(motion) { expanded.toggle() } } label: {
                    Text(expanded ? String(localized: "접기") : String(localized: "전체 보기"))
                        .font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent)
                        .frame(maxWidth: .infinity, minHeight: isMac ? 22 : 32, alignment: .leading)
                        .contentShape(Rectangle().inset(by: -6))
                }
                .buttonStyle(.plain)
                .layoutProbe("permission.log.toggle")
            }
        }
        .padding(.horizontal, 12).padding(.top, 10).padding(.bottom, folds ? 4 : 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.palette.codeBg, in: shape)
        .overlay { if !CE.borderless { shape.strokeBorder(CE.line) } }
        .layoutProbe("permission.log")
        .onAppear { if startsUnfolded { expanded = true } }
        .onChange(of: folds && !expanded, initial: true) { _, hidden in unread.wrappedValue = hidden }
        .onChange(of: unfolded) { _, open in if open, folds { withAnimation(motion) { expanded = true } } }
    }
}

/// 넘겨 보는 로그 칸을 끝까지 봤는가. 화면에서 떼어 시험한다.
enum PermissionLogReading {
    /// 글의 아래 끝(`bottom`)이 글이 보이는 칸의 높이(`room`) 안에 들어왔다. 칸의 높이에는 '전체 보기' 줄이 들지 않는다.
    static func atEnd(bottom: CGFloat, room: CGFloat?) -> Bool {
        guard let room, room > 0 else { return false }
        return bottom <= room + 4
    }
}

/// 대화 목록 안의 로그 칸. 높이는 처음 `lines` 줄이 정하고 그 뒤로 바뀌지 않는다. 더 긴 글은 그 안에서 넘겨 보거나 '전체 보기'로 시트에서 본다.
/// 잰 값(`shown`·`full`)은 넘겨 보는 칸을 쓸지만 가르고 높이에는 쓰지 않는다.
private struct PermissionLogWindow: View {
    let text: String
    let folder: String?
    let lines: Int
    /// 안 본 줄이 남았다.
    @Binding var unread: Bool
    var openFull: (() -> Void)? = nil
    @State private var shown: CGFloat = 0
    @State private var full: CGFloat = 0
    @State private var seen = false

    private var overflows: Bool { full > shown + 1 }
    private var log: some View {
        Text(verbatim: text).font(isMac ? CEFont.mono : .system(.footnote, design: .monospaced)).lineSpacing(3).foregroundStyle(CE.codeText)
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        VStack(alignment: .leading, spacing: 6) {
            if let folder {
                Text(verbatim: folder).font(.system(.caption2, design: .monospaced)).foregroundStyle(CE.ink3)
                    .lineLimit(1).truncationMode(.head)
                    .accessibilityLabel("폴더 \(folder)")
            }
            log.lineLimit(lines).fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
                // 넘겨 보는 칸이 판의 폭을 다 써서 처음 잰 글과 같은 곳에서 줄이 바뀐다.
                .frame(maxWidth: .infinity, alignment: .leading)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shown = $0 }
                .background(alignment: .topLeading) {
                    // 넘치는지 재는 글. 그리지 않고, 뒤에 깔려 높이에도 끼지 않는다.
                    log.fixedSize(horizontal: false, vertical: true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { full = $0 }
                        .hidden().accessibilityHidden(true)
                }
                .opacity(overflows ? 0 : 1).accessibilityHidden(overflows)
                .overlay { if overflows { window.id(text) } }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CE.palette.codeBg, in: shape)
        .overlay { if !CE.borderless { shape.strokeBorder(CE.line) } }
        .layoutProbe("permission.log")
        .onChange(of: text) { _, _ in seen = false }
        .onChange(of: overflows && !seen, initial: true) { _, left in unread = left }
    }

    /// 글을 넘겨 보는 칸과 그 아래 '전체 보기' 한 줄. 단추를 글 위에 얹지 않아 지울 폴더 이름 같은 마지막 글자가 가리지 않는다.
    private var window: some View {
        VStack(alignment: .trailing, spacing: 0) {
            ScrollView(.vertical) {
                log.fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: Bool.self) { geometry in
                        PermissionLogReading.atEnd(bottom: geometry.frame(in: .scrollView).maxY, room: geometry.bounds(of: .scrollView)?.height)
                    } action: { atEnd in if atEnd { seen = true } }
            }
            // 바깥 대화 목록은 맨 아래에서 시작한다. 이 칸은 첫 줄부터 보인다.
            .defaultScrollAnchor(.top)
            .scrollBounceBehavior(.basedOnSize)
            .scrollIndicatorsFlash(onAppear: true)
            .layoutProbe("permission.log.text")
            if let openFull {
                Button(action: openFull) {
                    Text("전체 보기").font(CEFont.meta.weight(.semibold)).foregroundStyle(CE.accent)
                        .padding(.horizontal, 10).frame(minHeight: isMac ? 22 : 28)
                        // 명령 판과 같은 색이면 단추인지 모른다. Mac 깔끔은 떠 있는 면으로 그린다.
                        .background { if CE.macClean { MacRaisedSurface(shape: Capsule()) } else { Capsule().fill(CE.palette.codeBg) } }
                        .overlay { if !CE.borderless { Capsule().strokeBorder(CE.line) } }
                        .contentShape(Rectangle().inset(by: -8))
                }
                .buttonStyle(.plain)
                .padding(.top, 4)
                .layoutProbe("permission.log.full")
            }
        }
    }
}

/// 명령을 따로 읽은 화면 카드: 창에 적힌 나머지 글은 눌러서 본다.
private struct PermissionScreenPeek: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let text: String
    var inChat = false
    @State private var open = false
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { withAnimation(inChat ? nil : isMac ? CEMotion.use(CEMotion.fold, reduce: reduceMotion) : .easeOut(duration: 0.18)) { open.toggle() } } label: {
                HStack(spacing: 5) {
                    Text("터미널 화면 보기")
                    Image(systemName: "chevron.down").font(.ceSystem(size: 10, weight: .semibold)).rotationEffect(.degrees(open ? 180 : 0))
                }
                .font(CEFont.note).foregroundStyle(CE.ink2)
                .frame(minHeight: isMac ? 22 : 28).contentShape(Rectangle().inset(by: -8))
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? "펼침" : "접힘")
            if open {
                if inChat { PermissionLogWindow(text: text, folder: nil, lines: 12, unread: .constant(false)) }
                else { PermissionLogWell(text: text, folder: nil, limit: nil) }
            }
        }
    }
}

/// 카드 안 입력칸: 깔끔은 단추와 같은 흰 칸, 다른 테마는 보통 입력칸.
private struct PermissionFieldWell: ViewModifier {
    let focused: Bool
    func body(content: Content) -> some View {
        if CE.borderless {
            content.textFieldStyle(.plain).font(CEFont.body)
                .padding(.horizontal, 14).padding(.vertical, 10).frame(minHeight: 44)
                .background(CE.controlFill, in: RoundedRectangle(cornerRadius: CERadius.r(14), style: .continuous))
        } else {
            content.ceField(focused: focused)
        }
    }
}

/// 결재함이 확인 단추로 스크롤할 자리.
private struct PermissionConfirmID: ViewModifier {
    let id: String?
    func body(content: Content) -> some View { if let id { content.id(id) } else { content } }
}
