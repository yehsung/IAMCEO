import SwiftUI
import QuickLook
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Shared helpers

struct ChatDeliveryWait {
    let reason: String
    var since: String?
    var used: Int?
    var limit: Int?
    /// 0.3.0: "worktree" 면 작업본 팀장 동시 상한(runLimit.scope).
    var scope: String?

    func label(now: Date = Date()) -> String? {
        waitReasonLabel(reason, since: since, used: used, limit: limit, scope: scope, now: now)
    }

    func canSendNow(now: Date) -> Bool { reason == InterjectWait.reason && InterjectWait.canSendNow(since: since, now: now) }

    static func lines(_ message: Message, target: Member?) -> [Self] {
        // A later wake must not relabel an already sent/received or failed message as still waiting.
        guard message.mine, !["sent", "delivered", "failed"].contains(message.delivery ?? "") else { return [] }
        let pending = ["queued", "held", "delivering"].contains(message.delivery ?? "")
        var lines = (message.deliveryInfo ?? []).filter { info in
            target.map { $0.id.utf8.elementsEqual(info.memberId.utf8) } ?? true
        }.compactMap { info -> Self? in
            guard let reason = info.waitReason, !reason.isEmpty else { return nil }
            // 0.4.0: 하던 턴이 끝나기 전에 읽을 글이면 그렇게 말한다.
            return Self(reason: info.interject == true ? InterjectWait.reason : ["login", "provider", "model"].contains(info.stopCause) ? info.stopCause! : reason, since: info.waitingSince, used: info.runLimit?.used, limit: info.runLimit?.limit, scope: info.runLimit?.scope)
        }
        if pending, let phase = target?.lifecycleState?.phase, ["starting", "starting_unknown", "reconnecting"].contains(phase),
           !lines.contains(where: { $0.reason == "waking" }) {
            lines.append(Self(reason: "waking"))
        }
        return lines
    }
}

func chatReportFileIDs(_ message: Message) -> [String] {
    var seen = Set<Data>()
    return (message.fileIds + (message.fileId.map { [$0] } ?? [])).filter {
        !$0.isEmpty && seen.insert(Data($0.utf8)).inserted
    }
}

func chatReportCorrections(_ message: Message) -> [(title: String, messageID: String)] {
    var links: [(title: String, messageID: String)] = []
    if let id = message.supersededBy, !id.isEmpty, !id.utf8.elementsEqual(message.id.utf8) {
        links.append((String(localized: "정정됨 · 최신 보고 보기"), id))
    }
    if let id = message.supersedes, !id.isEmpty, !id.utf8.elementsEqual(message.id.utf8) {
        links.append((String(localized: "앞 보고 정정"), id))
    }
    return links
}

/// Web .th-link: rounded chip with a chevron (13.5 / 600 at 1.35, padding 6 12 6 14, radius 12); the open-decision
/// chip is the violet one. 36 tall on Mac (the web chip step), 44 on iPhone.
struct ChatJumpChip: View {
    let title: String
    var prominent = false
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).lineLimit(2).ceLineHeight(13.5, 1.35)
                Image(systemName: "chevron.right").font(.ceSystem(size: 10, weight: .semibold)).opacity(0.6)
            }
            .font(ChatFont.chip)
            .padding(.leading, 14).padding(.trailing, 12).padding(.vertical, 6)
            .frame(minHeight: isMac ? 36 : 44)
        }
        .buttonStyle(ChatJumpStyle(prominent: prominent))
    }
}

struct ChatJumpStyle: ButtonStyle {
    var prominent = false
    func makeBody(configuration: Configuration) -> some View {
        ChatJumpBody(label: configuration.label, pressed: configuration.isPressed, prominent: prominent)
    }
}

struct ChatJumpBody<Label: View>: View {
    let label: Label
    let pressed: Bool
    let prominent: Bool
    @State private var hovering = false
    /// Web: white .07 → .13 on hover; the open one violet .34 → .48. 120ms linear.
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        let fill = prominent ? (pressed ? 0.54 : hovering ? 0.48 : 0.34) : (pressed ? 0.17 : hovering ? 0.13 : 0.07)
        label
            .contentShape(shape)
            .foregroundStyle(prominent && CE.borderless ? CE.onAccent : CE.ink)
            .background(prominent ? CE.borderless ? CE.accentFill.opacity(pressed ? 0.8 : 1) : CE.violet.opacity(fill) : CE.wash.opacity(fill), in: shape)
            .overlay { if !CE.borderless { shape.strokeBorder(prominent ? CE.violet.opacity(0.8) : CE.wash.opacity(0.1)) } }
            .ceHover($hovering)
    }
}

/// Short single-paragraph messages hug their text (bubble width follows content); structured ones use MarkdownText.
/// Both read as the web .md in my bubble: 15 at 1.65 (Dynamic Type on iPhone, like MarkdownText).
struct ChatBodyText: View {
    let text: String
    /// 0.3.4: iPhone 비서 칸은 비서 말풍선과 같은 글(16 / 1.4).
    var messenger = false
    @Environment(\.chatLook) private var look
    @ScaledMetric(relativeTo: .subheadline) private var webSize: CGFloat = 15
    @ScaledMetric(relativeTo: .subheadline) private var messengerSize: CGFloat = ChatBubbleMetrics.textSize
    private var size: CGFloat { messenger ? messengerSize : webSize }
    private var lineHeight: CGFloat { messenger ? look.lineHeight : 1.65 }
    /// Mac 은 메신저 모양에서도 글자를 끌어서 고른다.
    @Environment(\.chatMenuHeld) private var menuHeld
    private var selectable: Bool { isMac || !messenger && !menuHeld }
    var body: some View {
        if Self.isStructured(text) {
            MarkdownText(text: text, size: messenger ? ChatBubbleMetrics.textSize : 15, lineHeight: lineHeight).environment(\.markdownOnAccent, true).environment(\.markdownSelectable, selectable)
        } else {
            Text(Self.inline(text))
                .font(.ceSystem(size: size))
                .lineSpacing(CELeading.spacing(size, lineHeight))
                .fixedSize(horizontal: false, vertical: true)
                .chatSelectable(selectable)
                .modifier(LocalFilePresentation())
        }
    }
    nonisolated static func isStructured(_ text: String) -> Bool {
        var previous = ""
        for raw in text.components(separatedBy: "\n") {
            let line = raw.trimmingCharacters(in: .whitespaces)
            // 표만 있는 글도 표로 그린다. 세지 않으면 `|` 글자가 그대로 보인다.
            if MarkdownBlock.startsTable(previous, line) { return true }
            previous = line
            if line.hasPrefix("```") || line.hasPrefix("# ") || line.hasPrefix("## ") || line.hasPrefix("### ")
                || line.hasPrefix("- ") || line.hasPrefix("* ") || line.hasPrefix("• ") { return true }
            if let dot = line.firstIndex(of: "."), !line[..<dot].isEmpty, line[..<dot].allSatisfy(\.isNumber),
               line[line.index(after: dot)...].hasPrefix(" ") { return true }
        }
        return false
    }
    /// Inline markdown on the violet bubble: `code` sits on a dark chip (web .th-mine .md code rgb(9 7 19 / .35)),
    /// since the shared faint white chip disappears on violet.
    static func inline(_ value: String) -> AttributedString {
        var result = markdownInline(value)
        for run in result.runs where run.inlinePresentationIntent?.contains(.code) == true {
            result[run.range].backgroundColor = ChatPalette.bubbleCode
            if run.link == nil { result[run.range].foregroundColor = CE.palette.onOwnerBubble }
        }
        return result
    }
}

/// Web thread colours that are not foundation tokens.
/// The theme supplies these (`ThemePalette.ownerBubble` …); the default theme's values are the web's below.
enum ChatPalette {
    /// .th-mine background rgb(72 50 176 / .9).
    static var bubble: Color { CE.palette.ownerBubble }
    /// The "<이름>에게" line on my bubble (#DAD2FF).
    static var bubbleTo: Color { CE.palette.ownerMuted }
    static var bubbleLink: Color { CE.isStandard ? Color(hex: 0xE6DFFF) : CE.palette.onOwnerBubble }
    /// .th-mine .md code background rgb(9 7 19 / .35).
    static var bubbleCode: Color { CE.style.id == .clean ? CE.style.dark ? Color.white.opacity(0.14) : Color.black.opacity(0.08) : CE.palette.ownerCode }
    /// .th-card background rgb(15 11 32 / .72): a dark plate, not glass (hundreds of rows scroll).
    static var cardFill: Color { CE.palette.leadBubble }
    /// Bright top edge + faint ring (inset 0 1px .5px -.5px white .4, inset 0 0 0 1px white .07).
    static let bubbleRim = LinearGradient(stops: [
        .init(color: CE.wash.opacity(0.4), location: 0),
        .init(color: CE.wash.opacity(0.08), location: 0.22),
        .init(color: CE.wash.opacity(0.07), location: 1),
    ], startPoint: .top, endPoint: .bottom)
    static let selectionRim = LinearGradient(stops: [
        .init(color: CE.wash.opacity(0.42), location: 0),
        .init(color: CE.wash.opacity(0.06), location: 0.3),
        .init(color: CE.wash.opacity(0.05), location: 1),
    ], startPoint: .top, endPoint: .bottom)
    /// .th-system background rgb(15 11 32 / .66).
    static var systemFill: Color { CE.isStandard ? Color(red: 15 / 255, green: 11 / 255, blue: 32 / 255).opacity(0.66) : CE.chipBg }
}

enum ChatFont {
    #if os(macOS)
    static var cardTitle: Font { CEFont.heading(15.5) }
    static var who: Font { .ceSystem(size: 13.5, weight: .semibold) }
    static var chip: Font { .ceSystem(size: 13.5, weight: .semibold) }
    static var bubbleTo: Font { .ceSystem(size: 12.5, weight: .semibold) }
    static var emptyTitle: Font { .ceSystem(size: 16, weight: .semibold) }
    static var emptyBody: Font { .ceSystem(size: 14) }
    /// .th-retry 13 / 600.
    static var footerAction: Font { .ceSystem(size: 13, weight: .semibold) }
    /// .atv-file 13.5, name 550.
    static var fileName: Font { .ceSystem(size: 13.5, weight: .medium) }
    #else
    static var cardTitle: Font { .callout.weight(.semibold) }
    static var who: Font { .footnote.weight(.semibold) }
    static var chip: Font { .footnote.weight(.semibold) }
    static var bubbleTo: Font { .caption.weight(.semibold) }
    static var emptyTitle: Font { .callout.weight(.semibold) }
    static var emptyBody: Font { .subheadline }
    static var footerAction: Font { .footnote.weight(.semibold) }
    static var fileName: Font { .footnote.weight(.medium) }
    #endif
}

extension View {
    /// Mac: right-click a bubble or card to copy its text without drag-selecting a long report; the full date is
    /// the last (inert) line. iPhone keeps the text's own long-press selection.
    /// `reply`: 이 글에 답장한다. 답장할 수 없는 글이면 nil 이고 메뉴는 예전 그대로다.
    @ViewBuilder func chatMessageMenu(_ message: Message, reply: (() -> Void)? = nil) -> some View {
        #if os(macOS)
        self.overlay { if let reply { ReplyOverText(reply: reply) } }.contextMenu {
            if let reply { Button("답장", action: reply) }
            if !message.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button("본문 복사") { copyToPasteboard(message.body) }
            }
            if !message.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Button("제목 복사") { copyToPasteboard(message.title) }
            }
            if let date = parseISODate(message.at) {
                Divider()
                Text(koDateTime(date))
            }
        }
        // 글자 위에서는 읽기 도구가 여는 메뉴도 글자 메뉴라 '답장'이 없다. 동작으로 따로 준다.
        .accessibilityActions { if let reply { Button("답장", action: reply) } }
        #else
        self
        #endif
    }

    /// 0.3.4: iPhone 비서 대화의 말풍선을 길게 누르면 시스템 메뉴(답장·복사·공유·보낸 때). 말풍선 모양 그대로 떠오른다.
    @ViewBuilder func messengerMenu<S: Shape>(_ message: Message, text: String, shape: S, active: Bool, reply: (() -> Void)? = nil) -> some View {
        #if os(iOS)
        // 메신저 모양이 아닌 테마(작업대)에서도 답장할 수 있는 글이면 메뉴를 연다. 길게 누르기를 메뉴가 쓰므로 글 고르기는 메뉴 안에서 한다.
        if active || reply != nil { environment(\.chatMenuHeld, true).modifier(MessengerMenu(message: message, text: text, shape: shape, reply: reply)) } else { self }
        #else
        self
        #endif
    }

    /// 글을 끌어 고를 수 있게 할까. 메신저 말풍선은 길게 누르기를 메뉴가 쓴다.
    @ViewBuilder func chatSelectable(_ on: Bool) -> some View {
        if on { textSelection(.enabled) } else { textSelection(.disabled) }
    }
}

/// '글 고르기'로 여는 글: 말풍선이 제목과 본문으로 나뉘어 있어도 한 글로 잇는다. 본문이 제목으로 시작하면 제목을 되풀이하지 않는다.
func chatSelectionText(title: String, body: String) -> String {
    let title = title.trimmingCharacters(in: .whitespacesAndNewlines), body = body.trimmingCharacters(in: .whitespacesAndNewlines)
    if title.isEmpty || body.hasPrefix(title) { return body }
    return body.isEmpty ? title : "\(title)\n\n\(body)"
}

extension EnvironmentValues {
    /// 이 말풍선의 길게 누르기를 메뉴(답장·복사·글 고르기)가 쓰는가. 그러면 안의 글은 끌어서 고르지 않는다.
    @Entry var chatMenuHeld = false
}

#if os(iOS)
private struct MessengerMenu<S: Shape>: ViewModifier {
    let message: Message
    let text: String
    let shape: S
    let reply: (() -> Void)?
    @State private var selecting = false
    func body(content: Content) -> some View {
        content.contentShape(.contextMenuPreview, shape).contextMenu {
            if let date = parseISODate(message.at) { Section(koDateTime(date)) { actions } } else { actions }
        }
        .sheet(isPresented: $selecting) {
            CESheet(String(localized: "글 고르기"), scrolls: false) {
                SelectableText(text: chatSelectionText(title: message.mine ? "" : message.title, body: message.body))
            }
            .presentationDetents([.medium, .large])
        }
    }
    @ViewBuilder private var actions: some View {
        if let reply { Button(action: reply) { Label("답장", systemImage: "arrowshape.turn.up.left") } }
        if !text.isEmpty {
            Button { copyToPasteboard(text) } label: { Label("복사", systemImage: "doc.on.doc") }
            // 말풍선의 길게 누르기는 이 메뉴가 쓴다. 한 부분만 고르려면 고를 수 있는 글로 따로 연다.
            Button { selecting = true } label: { Label("글 고르기", systemImage: "character.cursor.ibeam") }
            ShareLink(item: text) { Label("공유", systemImage: "square.and.arrow.up") }
        }
    }
}

/// 한 부분만 끌어 고를 수 있는 읽기 전용 글(iPhone 의 SwiftUI Text 는 통째로만 복사된다).
private struct SelectableText: UIViewRepresentable {
    let text: String
    func makeUIView(context: Context) -> UITextView {
        let view = UITextView()
        view.isEditable = false
        view.isSelectable = true
        view.backgroundColor = .clear
        view.font = .preferredFont(forTextStyle: .body)
        view.adjustsFontForContentSizeCategory = true
        view.textContainerInset = UIEdgeInsets(top: 12, left: 12, bottom: 24, right: 12)
        view.alwaysBounceVertical = true
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {
        view.textColor = UIColor(CE.ink)
        view.tintColor = UIColor(CE.accent)
        if view.text != text { view.text = text }
    }
}
#endif

// MARK: - Attachments (web .atv)

/// Web .atv: 208×148 image thumbnails and file chips in one wrapping row, 8 apart. A fixed thumbnail size, so nothing
/// below moves while an image loads. `onBubble` keeps the chip text readable on my violet bubble.
/// 글·카드에 붙은 첨부 묶음. 대화 글·보고 카드, 그리고 결재된 카드의 답 첨부(0.2.7)가 같이 쓴다.
struct ChatAttachments: View {
    let items: [Attachment]
    var onBubble = false
    /// 0.5.1: 이 첨부가 붙은 글에 답장한다. 첨부의 메뉴가 말풍선의 메뉴보다 먼저 열려 여기에도 둔다. 답장할 수 없는 자리면 nil 이고 메뉴는 예전 그대로다.
    var reply: (() -> Void)?
    @State private var gallery = PhotoGallery()
    var body: some View {
        TeamWrapLayout(spacing: 8, lineSpacing: 8) {
            ForEach(items) { ChatAttachmentItem(attachment: $0, gallery: gallery, onBubble: onBubble, reply: reply) }
        }
        .photoGallery(gallery, items: items)
    }
}

/// One attachment. Loads only through the connected daemon (the API client sends the access code). A picture opens
/// with the others of its message (PhotoGallery), any other file in Quick Look. The name is the tooltip and the accessibility label; share and 텍스트 보기 are in the context menu.
private struct ChatAttachmentItem: View {
    @Environment(AppStore.self) private var store
    let attachment: Attachment
    let gallery: PhotoGallery
    var onBubble = false
    var reply: (() -> Void)?
    @State private var data: Data?
    @State private var fileURL: URL?
    /// 받아 둔 원본. 공용 캐시가 같은 첨부를 다시 내려받지 않게 하고, 놓으면 임시 파일도 지워진다.
    @State private var resource: FileResource?
    @State private var image: Image?
    @State private var loading = false
    @State private var error: String?
    /// 작은 그림은 이미 보이는데 원본을 받지 못한 까닭.
    @State private var originalFailure: String?
    @State private var showText = false
    @State private var quickLook: URL?
    @State private var sharing: FileResource?
    @State private var hovering = false

    private static let thumbSize = CGSize(width: 208, height: 148)
    private var displayName: String { attachment.name.isEmpty ? String(localized: "이름 없는 첨부") : attachment.name }
    private var isTextual: Bool { attachment.mime.hasPrefix("text/") || attachment.mime.contains("json") }
    private var sizeText: String { fileSizeText(attachment.size) }

    var body: some View {
        Group {
            if attachment.isImage { thumbnail } else { fileChip }
        }
        .quickLookPreview($quickLook)
        .originalFailureAlert($originalFailure)
        .closesForNotification { quickLook = nil; originalFailure = nil }
        .task(id: attachment.id) { if attachment.isImage { await load() } }
    }

    @ViewBuilder private var replyButton: some View {
        if let reply { Button("답장", action: reply) }
    }

    // MARK: Image (web .atv-thumb)

    private var thumbnail: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        return Button {
            if fileURL != nil || image != nil { openFile() } else { Task { await load() } }
        } label: {
            ZStack {
                CE.bgDeep.opacity(0.5)
                if let image {
                    image.resizable().scaledToFill()
                        .frame(width: Self.thumbSize.width, height: Self.thumbSize.height)
                        .clipped()
                        // 크게 보려고 원본을 받는 동안.
                        .overlay { if loading { ProgressView().controlSize(.small).padding(8).background(.regularMaterial, in: Circle()) } }
                } else if loading {
                    ProgressView().controlSize(.small)
                } else if let error {
                    VStack(spacing: 4) {
                        Image(systemName: "photo").foregroundStyle(CE.ink3)
                        Text(error).font(CEFont.caption).foregroundStyle(CE.ink2)
                            .multilineTextAlignment(.center).lineLimit(3).lineSpacing(2)
                        if store.api != nil {
                            Text("눌러서 다시 불러오기").font(CEFont.caption.weight(.semibold)).foregroundStyle(CE.ink)
                        }
                    }
                    .padding(10)
                } else if resource != nil {
                    VStack(spacing: 4) {
                        Image(systemName: "photo").foregroundStyle(CE.ink3)
                        Text("여기서 그릴 수 없는 형식 · 눌러서 열기").font(CEFont.caption).foregroundStyle(CE.ink2)
                            .multilineTextAlignment(.center).lineSpacing(2)
                    }
                    .padding(10)
                }
            }
            .frame(width: Self.thumbSize.width, height: Self.thumbSize.height)
            .clipShape(shape)
            .overlay { shape.strokeBorder(CE.wash.opacity(hovering ? 0.28 : 0.1), lineWidth: 1) }
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(loading)
        .ceHover($hovering)
        .help(fileURL == nil && image == nil ? displayName : String(localized: "\(displayName) · 크게 보기"))
        .accessibilityLabel(fileURL == nil && image == nil ? "\(displayName) 불러오기" : "\(displayName) 크게 보기")
        .contextMenu {
            replyButton
            if let fileURL {
                Button("크게 보기") { openFile() }
                ShareLink("공유·저장", item: fileURL)
            } else if image != nil {
                Button("크게 보기") { openFile() }
                Button("공유·저장") { Task { await loadOriginal(); sharing = resource } }
            }
        }
        .modifier(ResourceSharing(resource: $sharing))
    }

    // MARK: Other files (web .atv-file)

    /// 13.5 at 1.35, padding 6 14, radius 12, white .07 (hover .13) with a white .1 ring; name 550, size 12.5 ink-2.
    private var fileChip: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        return VStack(alignment: .leading, spacing: 6) {
            Button { openFile() } label: {
                HStack(spacing: 10) {
                    Group {
                        if loading { ProgressView().controlSize(.mini) }
                        else { Image(systemName: fileKindIcon(chatAttachmentKind(attachment))).font(.ceSystem(size: 13)) }
                    }
                    .foregroundStyle(onBubble ? ChatPalette.bubbleTo : CE.ink2)
                    .frame(width: 16)
                    Text(displayName).font(ChatFont.fileName)
                        .foregroundStyle(onBubble ? CE.palette.onOwnerBubble : CE.ink)
                        .lineLimit(1).truncationMode(.middle)
                    Text(sizeText).font(CEFont.meta).monospacedDigit()
                        .foregroundStyle(onBubble ? ChatPalette.bubbleTo : CE.ink2)
                        .fixedSize()
                }
                .padding(.horizontal, 14).padding(.vertical, 6)
                .frame(minHeight: isMac ? 36 : 44)
                .background(CE.wash.opacity(hovering ? 0.13 : 0.07), in: shape)
                .overlay { shape.strokeBorder(CE.wash.opacity(0.1), lineWidth: 1) }
                .contentShape(shape)
            }
            .buttonStyle(.plain)
            .disabled(loading)
            .ceHover($hovering)
            .help("\(displayName) · 원본을 받아 미리 봅니다")
            .accessibilityLabel("\(displayName) 열기")
            .accessibilityValue(sizeText)
            .contextMenu {
                replyButton
                Button("열기") { openFile() }
                if isTextual {
                    Button(showText ? "텍스트 접기" : "텍스트 보기") {
                        if data == nil { Task { await load(); showText = data != nil } } else { showText.toggle() }
                    }
                }
                if let fileURL { ShareLink("공유·저장", item: fileURL) }
            }
            if showText, let data {
                AttachmentTextBody(data: data, spacing: CELeading.spacing(12.5, 1.55))
                    .foregroundStyle(onBubble ? CE.palette.onOwnerBubble : CE.ink2)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .background(onBubble ? ChatPalette.bubbleCode : CE.bgDeep.opacity(0.5),
                                in: RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous))
            }
            if let error {
                Label(error, systemImage: "exclamationmark.circle")
                    .font(CEFont.caption).foregroundStyle(onBubble ? ChatPalette.bubbleTo : CE.attention)
                    .lineSpacing(2)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 320, alignment: .leading)
            }
        }
    }

    private func openFile() {
        // 사진은 이 글의 다른 사진과 함께 연다. iPhone 은 줄인 그림으로 바로 열고 원본은 크게 보는 화면이 받는다.
        if attachment.isImage, image != nil, !isMac || fileURL != nil { gallery.open(attachment.id); return }
        if let fileURL { quickLook = fileURL; return }
        Task {
            await loadOriginal()
            if fileURL != nil { openFile() }
        }
    }
    /// 그림이 이미 보이면 그 자리에는 까닭을 적을 곳이 없어 알림창으로 알린다. 다시 누르면 다시 받는다.
    private func loadOriginal() async {
        await load(original: true)
        if resource == nil, image != nil { originalFailure = error }
    }

    // MARK: Loading (authenticated, same origin only)

    /// iPhone 은 줄인 그림만 먼저 받고, 크게 보거나 내보낼 때 원본을 받는다.
    private func load(original: Bool = false) async {
        guard resource == nil, !loading, original || image == nil else { return }
        guard let api = store.api else {
            error = String(localized: "서버 연결 후 원본을 불러올 수 있습니다.")
            return
        }
        loading = true; defer { loading = false }
        do {
            if !isMac, !original, attachment.isImage,
               let small = try await Thumbnails.shared.image(attachment, api: api, width: .chat, maxPixel: 720) {
                image = Image(decorative: small, scale: 1); error = nil
                gallery.keep(attachment.id, picture: small)
                return
            }
            // 행이 다시 만들어질 때마다 원본을 새로 받아 새 임시 폴더에 쌓지 않도록, 한도가 있는 공용 캐시를 쓴다.
            let loaded = try await FileResources.attachment(attachment, api: api)
            // A thumbnail only needs ~2× its 208×148 box: decode small (off the main thread) so a thread of screenshots stays light.
            if attachment.isImage {
                let decoded = await PreviewImages.image(loaded, maxPixel: 720)
                image = decoded.map { Image(decorative: $0, scale: 1) }
                gallery.keep(attachment.id, picture: decoded, file: loaded)
            }
            // 원본 바이트는 글자로 펼쳐 볼 파일만 쥔다. 그림은 캐시의 파일과 축소본만 쓴다.
            if isTextual { data = try await Task.detached(priority: .userInitiated) { try loaded.read() }.value }
            resource = loaded; fileURL = loaded.url; error = nil
        } catch { self.error = friendlyLoadError(error, what: "첨부", verb: "받지") }
    }
}

extension View {
    /// 작은 그림을 눌렀는데 원본을 받지 못했을 때.
    func originalFailureAlert(_ failure: Binding<String?>) -> some View {
        alert("파일을 받지 못했습니다", isPresented: Binding(get: { failure.wrappedValue != nil }, set: { if !$0 { failure.wrappedValue = nil } })) {
            Button(String(localized: "alert.ok", defaultValue: "확인"), role: .cancel) {}
        } message: { Text(failure.wrappedValue ?? "") }
    }
}

/// The server's file kind for an attachment's icon (images are drawn as thumbnails, so never asked here).
func chatAttachmentKind(_ attachment: Attachment) -> String {
    let ext = (attachment.name as NSString).pathExtension.lowercased()
    let mime = attachment.mime.lowercased()
    if ["md", "markdown"].contains(ext) { return "document" }
    if ["html", "htm"].contains(ext) || mime == "text/html" { return "artifact" }
    if ext == "pdf" || mime == "application/pdf" { return "pdf" }
    if ["csv", "tsv"].contains(ext) || mime == "text/csv" || mime == "text/tab-separated-values" { return "table" }
    if ["mp4", "mov", "webm", "m4v", "mkv", "avi"].contains(ext) || mime.hasPrefix("video/") { return "video" }
    if ["mp3", "wav", "m4a", "aac", "ogg", "flac", "opus"].contains(ext) || mime.hasPrefix("audio/") { return "audio" }
    if mime.hasPrefix("text/") || mime.contains("json") { return "code" }
    return "file"
}

/// Link text for a report's decision (web decisionLinkText) and whether it is the open, highlighted one.
func chatDecisionLink(_ decision: Decision?) -> (title: String, open: Bool) {
    guard let decision else { return (String(localized: "결재함에서 보기"), false) }
    switch decision.status {
    case "open": return (String(localized: "결재함에서 답하기"), true)
    case "closed": return (String(localized: "닫힌 결재 보기"), false)
    default:
        let chosen = decision.hasItems ? decision.answerLabel : decision.options.first { $0.k == decision.choice }?.label
        let label = (chosen ?? decision.note)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return (label.isEmpty ? String(localized: "답한 결재 보기") : String(localized: "답함: \(plainOneLine(label))"), false)
    }
}

/// Z(0.2.6): who the reply line at the bottom of the thread names (a staff member by name, its rank when the name is empty).
func chatReplyName(_ member: Member) -> String {
    member.kind == "worker" ? (member.name.isEmpty ? rankName(member.kind) : member.name) : chatLeadLabel(member)
}

/// "결제 총괄" stays as is; a lead whose name does not say its rank gets it as a prefix ("총괄 하나"). The server names a lead in the
/// report language it had then ("X 총괄" / "X Lead", server/text.ts DEFAULT_NAMES), which can differ from the app language: a name
/// that says the rank in either language stays as is, so English never reads "Lead check 총괄" (nor Korean "총괄 check Lead").
func chatLeadLabel(_ lead: Member) -> String {
    let rank = rankName(lead.kind)
    if lead.name.isEmpty { return rank }
    // 0.3.0: 비서의 이름은 그대로 쓴다('<프로젝트> 비서'/'<Project> Assistant', server/text.ts secretaryName).
    let ranks = [rank] + (lead.kind == "conductor" ? ["총괄", "Lead"] : lead.kind == "root" ? ["본사 AI", "HQ AI"]
        : lead.kind == "secretary" ? ["비서", "Assistant"] : [])
    return ranks.contains { lead.name.contains($0) } ? lead.name : "\(rank) \(lead.name)"
}
