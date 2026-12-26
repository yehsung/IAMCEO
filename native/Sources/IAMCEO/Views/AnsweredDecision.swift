import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Answered / closed rendering

struct AnsweredBody: View {
    let decision: Decision
    let asker: Member?
    /// 0.2.7: '새 카드 보기'. 없으면 그 카드만 연다.
    var onOpenReplacement: ((String) -> Void)? = nil
    @Environment(Router.self) private var router
    @Environment(AppStore.self) private var store
    @Environment(RecordTrail.self) private var trail: RecordTrail?
    @Environment(\.ceTabVisible) private var tabVisible
    @Environment(\.sidePanel) private var panel

    private var closed: Bool { decision.status == "closed" }
    /// 0.3.1(A13): 비서 모드에서 PM 이 물은 결재는 'PM'.
    private var who: String { let who = store.askerName(decision); return who.isEmpty ? String(localized: "담당자") : who }

    var body: some View {
        // Web .ibx-answered (gap 4): title 14.5 / 600 at 1.4; answer, memo and close reason 13.5 at 1.5; meta 12.5 at 1.45.
        // Nothing is clamped: the done list is the only place to read the full answer and memo again.
        // 답한 카드는 더 바뀌지 않아, 목록이 다시 계산되어도 이 줄은 그대로다. 시각은 줄이 스스로 따른다.
        // 칸에서는 1분 시계만 본다(상관없는 상태가 와도 다시 셈하지 않는다).
        let _ = followRelativeTimes(store, visible: tabVisible && panel == nil)
        VStack(alignment: .leading, spacing: 4) {
            if isMac { deskTop } else { phoneTop }
            Text(decision.title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                .lineSpacing(CELeading.spacing(14.5, 1.4))
                .fixedSize(horizontal: false, vertical: true)
            if closed {
                // iPhone: '닫힘'은 윗줄에 이미 있어 까닭만 적는다.
                let reason: String = isMac ? String(localized: "닫힘") + (decision.closeReason.map { " · \($0)" } ?? "") : decision.closeReason ?? ""
                if !reason.isEmpty {
                    Text(reason).font(isMac ? CEFont.note : CEFont.body).foregroundStyle(isMac ? CE.ink : CE.ink2).lineSpacing(textLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                let meta = [closeKindName(decision.closeKind), decision.closedBy.map { String(localized: "닫은 이: \($0)") }].compactMap { $0 }
                if !meta.isEmpty {
                    Text(meta.joined(separator: " · ")).font(smallFont).foregroundStyle(CE.ink2).lineSpacing(metaLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let quote = decision.closeQuote, !quote.isEmpty {
                    Text("근거로 든 대표 말: '\(quote)'").font(smallFont).foregroundStyle(CE.ink2).lineSpacing(metaLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // 0.3.5 목록 결재: 닫히기 전에 답한 항목.
                if decision.answeredItemCount > 0 { DecisionItemsAnswered(items: decision.items) }
                // 0.2.7: 팀장이 고쳐 다시 올린 새 카드.
                if let next = decision.replacedBy {
                    Button { if let onOpenReplacement { onOpenReplacement(next) } else { router.openDecision(next) } } label: {
                        Text("새 카드 보기").font(smallFont.weight(.semibold)).foregroundStyle(CE.accent)
                            .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).fixedSize()
                }
            } else {
                if decision.hasItems {
                    DecisionItemsAnswered(items: decision.items)
                    // '원래 기록' 한 장은 보기만 한다. 다시 답하는 시트는 그 위에 뜨지 못한다.
                    if decision.hasReanswerableItem, trail == nil { DecisionItemsChangeButton(decision: decision) }
                } else if !isMac, decision.choice != nil, let label = answerLabel {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: "checkmark").font(CEFont.note.weight(.semibold))
                        Text(label).font(CEFont.body).fixedSize(horizontal: false, vertical: true)
                    }
                    .foregroundStyle(CE.ink2)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("답: \(label)")
                } else if CE.macClean, panel != nil, decision.choice != nil, let label = answerLabel {
                    // 접힌 줄의 초록 체크와 같은 표시. 무엇으로 정했는지가 먼저 보인다.
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Image(systemName: "checkmark").font(.ceSystem(size: 12, weight: .bold)).foregroundStyle(CE.success)
                        Text(label).font(CEFont.note.weight(.medium)).foregroundStyle(CE.ink).lineSpacing(textLeading).fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("답: \(label)")
                } else if let label = answerLabel {
                    Text("답: \(label)").font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(textLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let note = decision.note, !note.isEmpty {
                    Text("메모: \(note)").font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(textLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // 0.3.0 비서 모드: 비서가 대표님의 대화 글을 근거로 대신 답한 카드. 옆의 다른 꼬리표(사용 한도·도구 승인)와 같은 부품이다.
                if decision.answeredBySecretary {
                    origin(store.calling(String(localized: "비서가 대표님 말로 답함")), icon: "text.bubble")
                        .padding(.top, 2)
                        .help(store.calling(InlineDecisionText.byOwnerWordsHelp))
                    // 0.3.1(R4): 비서가 근거로 든 대표님 말(0.3.0 서버도 싣는다). 닫힌 카드의 '근거로 든 대표 말'과 같은 모양.
                    if let quote = decision.answerQuote?.trimmingCharacters(in: .whitespacesAndNewlines), !quote.isEmpty {
                        Text(InlineDecisionText.ownerQuote(quote, owner: store.ownerName)).font(smallFont).foregroundStyle(CE.ink2).lineSpacing(metaLeading)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else if let previous = decision.previousAnswer {
                    // 0.3.1(R4): 대표가 '다르게 답하기'로 바꾼 카드. 앞 답(비서가 전한 답)을 옅게 남긴다.
                    origin(store.calling(InlineDecisionText.changedByOwner), icon: "arrow.triangle.2.circlepath")
                        .padding(.top, 2)
                    let label = previous.choice.map { key in decision.options.first { $0.k == key }?.label ?? key } ?? previous.note.map(plainOneLine) ?? InlineDecisionText.memoOnly
                    Text(InlineDecisionText.previous(label, at: previous.answeredAt)).font(smallFont).foregroundStyle(CE.ink3).lineSpacing(metaLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // 0.4.0: 서버가 실행한 반영·올리기의 결과와 그 변경.
                DecisionChangeLink(decision: decision).textSelection(.disabled)
                // 0.2.7: 답에 붙인 첨부. 대화의 첨부와 같은 부품(그림은 미리보기, 파일은 칩)이라 눌러 연다.
                // 대화처럼 글 선택 밖에 둔다: 이 카드 본문은 글 선택이 켜져 있어, 칩의 이름 글자가 누름 대신 선택을 받지 않게.
                if !decision.answerAttachments.isEmpty {
                    ChatAttachments(items: decision.answerAttachments).padding(.top, 2).textSelection(.disabled)
                }
                if decision.status == "answered", let asker, ["blocked", "error", "asleep", "offline"].contains(asker.status) {
                    let info = MemberStatusInfo(asker.status)
                    let askerName = store.displayName(asker)
                    Label("\(askerName)\(particleIGa(askerName)) '\(info.label)' 상태라 아직 받지 못했습니다", systemImage: info.icon)
                        .font(CEFont.note).foregroundStyle(CE.attention).lineSpacing(CELeading.note)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            DecisionRetiredLine(decision: decision)
        }
        .textSelection(.enabled)
    }

    private var deskTop: some View {
        HStack(alignment: .center, spacing: 8) {
            Text(who).font(CEFont.secondary.weight(.semibold)).foregroundStyle(CE.ink).lineLimit(1)
            if decision.kind == "usage_limit" { Tag(String(localized: "사용 한도"), tone: .attention) }
            if decision.isToolPermission { Tag(String(localized: "도구 승인")) }
            if closed { Tag(String(localized: "닫힘")) } else { AnswerFlow(decision: decision) }
            Spacer(minLength: 6)
            Text(relativeTime(decision.answeredAt ?? decision.closedAt ?? decision.createdAt))
                .font(CEFont.meta).monospacedDigit().foregroundStyle(CE.ink2).fixedSize()
        }
    }

    /// iPhone 윗줄: 'PM · 1시간 전'과 오른쪽 끝의 상태 한 낱말(보냄·받음·닫힘).
    private var phoneTop: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text([decisionKindLabel(decision), who, relativeTime(decision.answeredAt ?? decision.closedAt ?? decision.createdAt)].compactMap { $0 }.joined(separator: " · "))
                .monospacedDigit().lineLimit(1)
            Spacer(minLength: 6)
            if closed { Text("닫힘").fixedSize() } else { AnswerFlow(decision: decision) }
        }
        .font(CEFont.note).foregroundStyle(CE.ink2)
    }

    /// 누구 말로 답했는지: Mac 은 꼬리표, iPhone 은 보조 글 한 줄.
    @ViewBuilder private func origin(_ text: String, icon: String) -> some View {
        if isMac { Tag(text, icon: icon) } else {
            Label(text, systemImage: icon).font(CEFont.note).foregroundStyle(CE.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var textLeading: CGFloat { CELeading.spacing(13.5, 1.5) }
    private var metaLeading: CGFloat { CELeading.spacing(12.5, 1.45) }

    private var answerLabel: String? {
        let chosen = decision.choice.map { key in decision.options.first { $0.k == key }?.label ?? key }
        guard let chosen else { return (decision.note ?? "").isEmpty ? String(localized: "답 없음") : nil }
        return decision.batch ? String(localized: "\(chosen) (묶음 추천대로)") : chosen
    }
}

/// "보냄 → 받음": 보냄 is always lit; 받음 lights only when the asker's CLI received the answer.
private struct AnswerFlow: View {
    let decision: Decision
    @Environment(AppStore.self) private var store
    var body: some View {
        let received = decision.status == "delivered"
        let asker = store.askerName(decision)
        let who = asker.isEmpty ? String(localized: "담당자") : asker
        // Web .ibx-flow: 12.5 / 600, gap 5, a 12×8 arrow.
        // iPhone: 지금 상태 한 낱말만.
        Group {
            if isMac {
                HStack(spacing: 5) {
                    Text("보냄").foregroundStyle(CE.success)
                    Image(systemName: "arrow.right").font(.ceSystem(size: 9.5, weight: .semibold)).foregroundStyle(CE.ink3)
                    Text("받음").foregroundStyle(received ? CE.success : CE.ink3)
                }
                .font(CEFont.meta.weight(.semibold))
            } else {
                Text(received ? "받음" : "보냄").font(CEFont.note).foregroundStyle(CE.ink2)
            }
        }
        .fixedSize()
        .help(received ? "\(who)의 CLI가 받았습니다. 처리했다는 뜻은 아닙니다." : "서버에 저장했습니다. \(who)의 CLI에 들어가면 받음으로 바뀝니다.")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(received ? "\(who)\(particleIGa(who)) 받음" : "보냄, 아직 받기 전")
    }
}
