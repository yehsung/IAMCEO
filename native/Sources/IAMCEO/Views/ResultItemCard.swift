import SwiftUI

// MARK: - 0.5.0 결과를 항목으로 보기
//
// 비서의 긴 글이 제목으로 둘 이상 나뉘면(MarkdownSections) 앞 요약, 항목 카드, 맺음말을 말풍선 셋으로 나눠 보인다. 항목을 누르면 가운데 높이의 시트에
// 그 글이 열리고, 거기서 '이 항목으로 대화'로 입력칸에 답장 표시를 붙인다. 원문은 '전체 보기'와 말풍선의 복사에 그대로 있다.
// 시트는 목록의 행이 아니라 대화 화면(ChatConversation)에 붙인다. 행은 화면 밖으로 나가면 사라지고, 그러면 시트도 닫힌다.

/// 열어 둔 항목. 행은 누를 때 쓰기만 하고, 읽는 곳은 시트를 붙인 자리(ResultSheets) 하나다.
@MainActor @Observable final class ResultSheetHost {
    var shown: ResultSheetItem?
    /// 시트 안에서 누른 자료. 시트가 다 닫힌 뒤에 연다.
    var fileAfterClose: String?
    func openWaitingFile(_ router: Router) {
        guard let file = fileAfterClose else { return }
        fileAfterClose = nil
        router.openFile(file)
    }
}
struct ResultSheetItem: Identifiable {
    let messageID: String
    let author: String?
    let text: String
    let sections: MarkdownSections
    /// 누른 항목. nil 이면 원문 전체.
    let index: Int?
    var id: String { "\(messageID)|\(index ?? -1)" }
    var item: MarkdownSections.Item? { index.map { sections.items[$0] } }
}

/// 항목 목록만 담은 카드. 앞 요약과 맺음말은 위아래의 보통 말풍선이 맡는다(ChatSecretaryRow).
/// 항목마다 한 칸: 굵은 이름, 그 아래 첫 문장. 열지 않아도 무슨 내용인지 보인다.
struct ResultItemCard<Mark: View>: View {
    let messageID: String
    let author: String?
    let text: String
    let sections: MarkdownSections
    let host: ResultSheetHost
    /// 요약 없이 카드가 첫 말풍선일 때 붙는 완료·막힘 표시.
    @ViewBuilder let mark: Mark
    @ScaledMetric(relativeTo: .subheadline) private var size: CGFloat = ChatBubbleMetrics.textSize
    @ScaledMetric(relativeTo: .subheadline) private var small: CGFloat = 13.5

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                mark
                Text("항목 \(sections.items.count)개").foregroundStyle(CE.ink2)
                Spacer(minLength: 8)
                Button { open(nil) } label: {
                    Text("전체 보기").fontWeight(.semibold).foregroundStyle(CE.ink)
                        .padding(.leading, 12).frame(minHeight: isMac ? 34 : 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .layoutProbe("result.all")
            }
            .font(.ceSystem(size: small))
            .padding(.horizontal, 6)
            // 누르는 자리는 44, 첫 칸까지 보이는 틈은 시안대로 좁게.
            .padding(.bottom, isMac ? -4 : -9)
            ForEach(Array(sections.items.enumerated()), id: \.offset) { index, item in
                Button { open(index) } label: { row(item) }
                    .buttonStyle(ResultRowStyle())
                    .layoutProbe("result.item.\(index)")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ item: MarkdownSections.Item) -> some View {
        HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                KeptText(item.name).font(.ceSystem(size: size, weight: .semibold)).foregroundStyle(CE.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if !item.excerpt.isEmpty {
                    KeptText(item.excerpt).font(.ceSystem(size: small)).foregroundStyle(CE.ink2).lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .multilineTextAlignment(.leading)
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink3)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12).padding(.vertical, 11)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    }
    private func open(_ index: Int?) {
        host.shown = ResultSheetItem(messageID: messageID, author: author, text: text, sections: sections, index: index)
    }
}

/// 대화 안 결재 카드의 선택지와 같은 판.
private struct ResultRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Row(configuration: configuration) }
    private struct Row: View {
        let configuration: ButtonStyleConfiguration
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: CERadius.r(13), style: .continuous)
            configuration.label
                .background(CE.borderless && hovering ? CE.optionHover : CE.controlFill, in: shape)
                .overlay { shape.fill(CE.wash.opacity(configuration.isPressed ? 0.08 : 0)).allowsHitTesting(false) }
                .contentShape(shape)
                .ceHover($hovering)
        }
    }
}

/// 항목 하나(또는 원문 전체)의 글.
struct ResultItemSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    let shown: ResultSheetItem
    let host: ResultSheetHost

    /// 머리에 한 줄로 다 들어가지 않을 이름은 본문 위에 다시 온전히 보인다.
    static let titleLimit = isMac ? 40 : 16
    private var talks: Bool { shown.item != nil && !store.isArchive && store.projectArchived != true }

    var body: some View {
        CESheet(shown.item?.name ?? String(localized: "전체 보기"), width: 560, maxBodyHeight: 460, showsFooter: talks) {
            VStack(alignment: .leading, spacing: 12) {
                if let item = shown.item, item.linked || item.name.count > Self.titleLimit {
                    Text(item.linked ? markdownInline(item.title) : AttributedString(item.name))
                        .font(CEFont.title).foregroundStyle(CE.ink).fixedSize(horizontal: false, vertical: true)
                        .modifier(LocalFilePresentation())
                        .accessibilityAddTraits(.isHeader)
                }
                MarkdownText(text: shown.item?.body ?? shown.text, size: ChatBubbleMetrics.textSize, lineHeight: isMac ? 1.65 : 1.45)
                    .foregroundStyle(CE.ink)
            }
            .environment(\.localFileAuthor, shown.author)
            .environment(\.opensFileBehindSheet) { host.fileAfterClose = $0; dismiss() }
            .frame(maxWidth: .infinity, alignment: .leading)
            .layoutProbe("result.sheet.body")
        } footer: {
            if let item = shown.item {
                let talk = Button("이 내용으로 대화하기") { reply(to: item) }
                // 시트의 아래 줄 앞에는 빈칸과 간격 8이 있다(DecisionItemsSendBar 와 같다).
                if isMac { talk.ceProminentButton() } else { talk.buttonStyle(DecisionPillStyle(filled: true)).padding(.leading, -8).layoutPriority(1) }
            }
        }
        #if os(iOS)
        .environment(\.systemSheet, true)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
    }

    /// 보내지 않는다. 입력칸에 표시만 붙이고 커서를 둔다. 쓰던 글은 그대로다.
    private func reply(to item: MarkdownSections.Item) {
        let key = DraftStore.key(project: store.selectedProjectID, target: router.chatTarget)
        store.itemReplies.marks[key] = ItemReplies.Mark(messageID: shown.messageID, name: item.name)
        // 0.5.1: 무엇에 대한 말인지는 마지막에 고른 것 하나다(ChatReply.pick 과 같다).
        store.drafts.setReply(nil, for: key)
        if !store.decisionReplies.busy.contains(key) { store.decisionReplies.picks[key] = nil }
        // 팀 칸이 없는 화면에서 팀장에게 직접 쓰던 중이면 이 대화로 되돌린다.
        if store.roomsHidden, router.directTarget != nil { router.directTarget = nil }
        dismiss()
        router.focusComposer &+= 1
    }
}

/// 대화 화면에 한 번 붙이는 자리.
struct ResultSheets: ViewModifier {
    @Environment(Router.self) private var router
    @Bindable var host: ResultSheetHost
    func body(content: Content) -> some View {
        content.environment(host).sheet(item: $host.shown, onDismiss: { host.openWaitingFile(router) }) { ResultItemSheet(shown: $0, host: host) }
    }
}
