#if os(macOS)
import AppKit
import SwiftUI

/// Owns paste and drag at the native editor, before NSTextView can insert a Finder path as text.
struct MacComposerTextView: NSViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    let placeholder: String
    let intake: MacAttachmentIntake
    let canReceive: () -> Bool
    let receive: ([MacAttachmentItem]) -> Bool
    let submit: () -> Void
    var rejectionReason: (() -> String?)? = nil
    /// Incremented for local edits and external changes, including send/clear.
    /// The production binding supplies this to distinguish old empty drafts from intentional clears.
    var textRevision: (() -> Int)? = nil

    var drafts: DraftStore? = nil
    var draftKey: String? = nil
    /// The theme on screen when this was made (read in the parent's body): a new theme updates the text colours.
    var themeKey = CE.style.key
    /// 0.3.1(A11): 받아쓰기 단추를 누를 때마다 오른다. 바뀌면 이 입력칸을 첫 응답자로 만들고 시스템 받아쓰기를 연다.
    var dictationRequest = 0

    func makeCoordinator() -> Coordinator {
        let coordinator = Coordinator(self)
        // 다시 만들어진 입력칸(받는 이 바뀜 등)이 앞서 누른 받아쓰기를 다시 열지 않게.
        coordinator.dictationRequest = dictationRequest
        return coordinator
    }
    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = false
        let view = Editor()
        view.allowsUndo = true
        view.isRichText = false
        view.importsGraphics = false
        view.drawsBackground = false
        view.font = .systemFont(ofSize: Self.fontSize)
        view.textColor = NSColor(CE.ink)
        view.insertionPointColor = NSColor(CE.accent)
        view.textContainerInset = .zero
        view.textContainer?.lineFragmentPadding = 0
        view.textContainer?.widthTracksTextView = true
        view.isHorizontallyResizable = false
        view.isVerticallyResizable = true
        view.autoresizingMask = [.width]
        view.minSize = .zero
        view.maxSize = NSSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        let style = NSMutableParagraphStyle()
        style.lineSpacing = Self.lineGap
        view.defaultParagraphStyle = style
        view.delegate = context.coordinator
        view.textChanged = { [weak coordinator = context.coordinator, weak view] in
            guard let view else { return }
            coordinator?.publish(view)
        }
        view.registerForDraggedTypes(MacAttachmentItem.pasteboardTypes)
        context.coordinator.connect(view)
        scroll.documentView = view
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.parent = self
        guard let view = scroll.documentView as? Editor else { return }
        context.coordinator.connect(view)
        if context.coordinator.themeKey != themeKey {
            context.coordinator.themeKey = themeKey
            view.textColor = NSColor(CE.ink)
            view.insertionPointColor = NSColor(CE.accent)
        }
        view.isEditable = context.environment.isEnabled
        view.isSelectable = context.environment.isEnabled
        view.canReceive = canReceive
        view.focusChanged = { context.coordinator.parent.focused = $0 }
        view.receive = receive
        view.rejectionReason = rejectionReason
        view.intake = intake
        view.submit = submit
        view.setAccessibilityLabel(placeholder)
        context.coordinator.synchronize(view, text: text, revision: textRevision?())
        if context.coordinator.dictationRequest != dictationRequest {
            context.coordinator.dictationRequest = dictationRequest
            if dictationRequest > 0 {
                // 입력칸을 먼저 첫 응답자로(받아쓴 글이 여기에 들어간다), 그다음 편집 메뉴의 '받아쓰기 시작'과 같은 동작.
                DispatchQueue.main.async { [weak view] in
                    guard let view, view.isEditable else { return }
                    view.window?.makeFirstResponder(view)
                    MacDictation.start()
                }
            }
        }
        if focused, view.window?.firstResponder !== view {
            // Focus requests also arrive while the hosting view is being installed.
            DispatchQueue.main.async { [weak view] in
                guard let view, context.coordinator.parent.focused else { return }
                view.window?.makeFirstResponder(view)
            }
        }
    }

    static func dismantleNSView(_ view: NSScrollView, coordinator: Coordinator) {
        coordinator.parent.drafts?.unregisterEditor(id: coordinator.editorID)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView scroll: NSScrollView, context: Context) -> CGSize? {
        Self.measuredSize(text: text, proposedWidth: proposal.width)
    }

    /// SwiftUI probes multiple widths. Never lay out the live editor while measuring it;
    /// its container width is owned by widthTracksTextView during actual view layout.
    static func measuredSize(text: String, proposedWidth: CGFloat?) -> CGSize {
        let proposedWidth = proposedWidth ?? 300
        let width = proposedWidth.isFinite ? max(1, proposedWidth) : 300
        // SwiftUI 는 한 번 그릴 때 같은 폭을 여러 번 묻는다. 마지막 넷은 다시 재지 않는다.
        if let known = measured.first(where: { $0.width == width && $0.text.utf8.elementsEqual(text.utf8) }) { return CGSize(width: width, height: known.height) }
        let height = freshHeight(text: text, width: width)
        measured = [(text: text, width: width, height: height)] + Array(measured.prefix(3))
        return CGSize(width: width, height: height)
    }
    private static var measured: [(text: String, width: CGFloat, height: CGFloat)] = []

    static func freshHeight(text: String, width: CGFloat) -> CGFloat {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = lineGap
        // TextKit's usedRect omits the empty final paragraph. A zero-width glyph gives
        // it the same font and line spacing as other lines, without adding any width.
        let measuredText = text.hasSuffix("\n") ? text + "\u{200B}" : text
        let storage = NSTextStorage(string: measuredText, attributes: [
            .font: NSFont.systemFont(ofSize: fontSize), .paragraphStyle: style,
        ])
        let layout = NSLayoutManager()
        let container = NSTextContainer(size: NSSize(width: width, height: Self.maxHeight + 60))
        container.lineFragmentPadding = 0
        layout.addTextContainer(container)
        storage.addLayoutManager(layout)
        layout.ensureLayout(for: container)
        return min(maxHeight, max(24, ceil(layout.usedRect(for: container).height)))
    }
    /// 일곱 줄. 그 뒤는 칸 안에서 굴린다. 이보다 긴 글은 끝까지 재지 않는다.
    private static let maxHeight: CGFloat = 168
    /// 대화 글(ChatBubbleMetrics.textSize)과 같은 크기다.
    static let fontSize: CGFloat = 16
    private static let lineGap: CGFloat = 4

    @MainActor final class Coordinator: NSObject, NSTextViewDelegate {
        let editorID = UUID()
        var parent: MacComposerTextView
        /// The theme the editor's colours were last set for (makeNSView sets the first).
        var themeKey = CE.style.key
        /// 0.3.1(A11): 마지막으로 처리한 받아쓰기 요청(처음 만든 값은 0 이라 붙을 때 받아쓰기를 열지 않는다).
        var dictationRequest = 0
        private var lastRevision: Int?
        private var lastPublishedText: String?
        private var lastObservedText: String?
        private var applyingExternalText = false
        init(_ parent: MacComposerTextView) { self.parent = parent }

        func connect(_ view: Editor) {
            guard let drafts = parent.drafts, let key = parent.draftKey else { return }
            drafts.registerEditor(id: editorID, key: key, canRestore: { [weak view] in
                guard let view else { return true }
                return view.string.isEmpty && !view.hasMarkedText() && !view.isHandlingInput
            }, commit: { [weak view] in view?.commitComposition() }, synchronize: { [weak self, weak view] snapshot in
                guard let view else { return }
                self?.synchronize(view, text: snapshot.text, revision: snapshot.revision)
            }, moveCaretToEnd: { [weak view] in
                guard let view else { return }
                view.setSelectedRange(NSRange(location: view.string.utf16.count, length: 0))
            })
        }

        func synchronize(_ view: Editor, text: String, revision: Int?) {
            // Even a genuine external update must not destroy AppKit's marked range.
            guard !view.hasMarkedText(), !view.isHandlingInput else { return }
            if let revision, let lastRevision, revision <= lastRevision { return }
            if revision == nil, text == lastPublishedText { return }
            lastRevision = revision
            lastObservedText = text
            guard !view.string.utf8.elementsEqual(text.utf8) else { return }
            applyingExternalText = true
            defer { applyingExternalText = false }
            view.string = text
            let length = (text as NSString).length
            view.setSelectedRange(NSRange(location: length, length: 0))
            view.undoManager?.removeAllActions()
        }

        func publish(_ view: Editor) {
            guard !view.isHandlingInput, !applyingExternalText else { return }
            let value = view.string
            if let revision = parent.textRevision?(), let lastRevision, revision > lastRevision,
               !parent.text.utf8.elementsEqual(value.utf8),
               lastObservedText.map({ parent.text.utf8.elementsEqual($0.utf8) }) != true {
                // A skipped external revision owns the binding. Never publish over an unseen value.
                synchronize(view, text: parent.text, revision: revision)
                return
            }
            lastPublishedText = value
            lastObservedText = value
            if !parent.text.utf8.elementsEqual(value.utf8) { parent.text = value }
            // The binding setter is synchronous. Remember its revision before SwiftUI echoes it.
            if let revision = parent.textRevision?() {
                lastRevision = max(lastRevision ?? revision, revision)
            }
        }

        func textDidChange(_ notification: Notification) {
            guard let view = notification.object as? Editor else { return }
            publish(view)
        }
        func textDidBeginEditing(_ notification: Notification) { parent.focused = true }
        func textDidEndEditing(_ notification: Notification) { parent.focused = false }
    }

    final class Editor: NSTextView {
        private let editUndoManager = UndoManager()
        override var undoManager: UndoManager? { editUndoManager }
        var canReceive: (() -> Bool)?
        var focusChanged: ((Bool) -> Void)?
        var receive: (([MacAttachmentItem]) -> Bool)?
        var readDrop: @MainActor (NSPasteboard) throws -> [MacAttachmentItem] = MacAttachmentItem.readDrop
        var readPaste: @MainActor (NSPasteboard) throws -> [MacAttachmentItem] = MacAttachmentItem.read
        var supportsAttachments: @MainActor (NSPasteboard) -> Bool = MacAttachmentItem.supports
        var rejectionReason: (() -> String?)?
        var intake: MacAttachmentIntake?
        var submit: (() -> Void)?
        var textChanged: (() -> Void)?
        private var inputDepth = 0
        var isHandlingInput: Bool { inputDepth > 0 }

        private func finishInput() {
            inputDepth -= 1
            if inputDepth == 0 { textChanged?() }
        }

        override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
            inputDepth += 1
            defer { finishInput() }
            super.setMarkedText(string, selectedRange: selectedRange, replacementRange: replacementRange)
        }

        override func insertText(_ string: Any, replacementRange: NSRange) {
            inputDepth += 1
            defer { finishInput() }
            super.insertText(string, replacementRange: replacementRange)
        }

        override func unmarkText() {
            inputDepth += 1
            defer { finishInput() }
            super.unmarkText()
        }

        /// Called by the send button before taking the draft snapshot.
        func commitComposition() {
            if hasMarkedText() {
                unmarkText()
                inputContext?.discardMarkedText()
            }
            textChanged?()
        }

        /// Clear in the submission's actor turn, before SwiftUI gets its next render or another keystroke.
        func clearAfterSubmission() {
            string = ""
            setSelectedRange(NSRange(location: 0, length: 0))
            undoManager?.removeAllActions()
            textChanged?()
        }

        override func becomeFirstResponder() -> Bool {
            let accepted = super.becomeFirstResponder()
            if accepted { focusChanged?(true) }
            return accepted
        }
        override func resignFirstResponder() -> Bool {
            let accepted = super.resignFirstResponder()
            if accepted { focusChanged?(false) }
            return accepted
        }
        override func paste(_ sender: Any?) {
            if !pasteAttachments(from: .general) { super.paste(sender) }
        }
        @discardableResult func pasteAttachments(from pasteboard: NSPasteboard) -> Bool {
            guard supportsAttachments(pasteboard) else { return false }
            // Consume recognized files/images even if writes are blocked; never fall back to path insertion.
            guard attachmentPreflight() else { return true }
            do {
                let items = try readPaste(pasteboard)
                if items.isEmpty { intake?.reportRejection(MacAttachmentReadError.pasted.localizedDescription) }
                else { _ = acceptAttachments(items) }
            } catch { intake?.reportRejection(MacAttachmentReadError.pasted.localizedDescription) }
            return true
        }
        private func attachmentPreflight() -> Bool {
            guard canReceive?() == true else {
                intake?.reportRejection(rejectionReason?() ?? String(localized: "지금은 이 입력칸에 첨부할 수 없습니다"))
                return false
            }
            guard receive != nil else {
                intake?.reportRejection(String(localized: "입력칸을 준비 중이라 첨부하지 못했습니다. 다시 놓아 주세요"))
                return false
            }
            return true
        }
        private func acceptAttachments(_ items: [MacAttachmentItem]) -> Bool {
            guard !items.isEmpty else {
                intake?.reportRejection(String(localized: "파일이나 이미지를 읽지 못했습니다"))
                return false
            }
            guard let receive else {
                intake?.reportRejection(String(localized: "입력칸을 준비 중이라 첨부하지 못했습니다. 다시 놓아 주세요"))
                return false
            }
            return receive(items)
        }
        /// 조합 중에 눌린 Return. 입력기가 글자를 확정한 뒤 키를 그대로 넘기는지 doCommand 에서 본다.
        var composingReturn: NSEvent?

        override func keyDown(with event: NSEvent) {
            let isReturn = event.keyCode == 36 || event.keyCode == 76
            if isReturn && !hasMarkedText() {
                if event.modifierFlags.intersection([.shift, .option]).isEmpty {
                    if !continueList(event) { submit?() }
                } else { insertNewline(nil) }
                return
            }
            if isReturn { composingReturn = event }
            defer { composingReturn = nil }
            super.keyDown(with: event)
        }

        /// 한글 입력기는 Return 을 받으면 조합 중인 글자를 확정(insertText)한 뒤 키를 그대로 통과시켜
        /// insertNewline: 이 온다. 그대로 두면 보내기가 아니라 줄바꿈이 된다. 확정만 하고 끝나는 입력기
        /// (일본어 등)는 이 명령이 오지 않으므로 영향이 없다.
        override func doCommand(by selector: Selector) {
            if selector == #selector(insertNewline(_:)), let event = composingReturn, !hasMarkedText(),
               event.modifierFlags.intersection([.shift, .option]).isEmpty {
                composingReturn = nil
                if !continueList(event) { submit?() }
                return
            }
            super.doCommand(by: selector)
        }

        /// 0.2.7(D5-10): '1. 무엇' 줄 끝의 Return 은 보내지 않고 다음 번호 줄을 연다(ComposerReturnRule). ⌘↩ 는 그대로 보낸다.
        private func continueList(_ event: NSEvent) -> Bool {
            guard !event.modifierFlags.contains(.command), selectedRange().length == 0,
                  let insert = ComposerReturnRule.listContinuation(text: string, caret: selectedRange().location) else { return false }
            insertText(insert, replacementRange: selectedRange())
            return true
        }
        // Files and images become attachments; anything else (a dragged text snippet) keeps NSTextView's own drop.
        override func draggingEntered(_ sender: any NSDraggingInfo) -> NSDragOperation {
            guard supportsAttachments(sender.draggingPasteboard) else { return super.draggingEntered(sender) }
            return updateDrag(sender)
        }
        override func draggingUpdated(_ sender: any NSDraggingInfo) -> NSDragOperation {
            guard supportsAttachments(sender.draggingPasteboard) else { return super.draggingUpdated(sender) }
            return updateDrag(sender)
        }
        private func updateDrag(_ sender: any NSDraggingInfo) -> NSDragOperation {
            intake?.targeted = true
            return canReceive?() == true && sender.draggingSourceOperationMask.contains(.copy) ? .copy : []
        }
        override func prepareForDragOperation(_ sender: any NSDraggingInfo) -> Bool {
            guard supportsAttachments(sender.draggingPasteboard) else { return super.prepareForDragOperation(sender) }
            return attachmentPreflight()
        }
        override func draggingExited(_ sender: (any NSDraggingInfo)?) { intake?.targeted = false; super.draggingExited(sender) }
        override func draggingEnded(_ sender: any NSDraggingInfo) { intake?.targeted = false; super.draggingEnded(sender) }
        override func performDragOperation(_ sender: any NSDraggingInfo) -> Bool {
            guard supportsAttachments(sender.draggingPasteboard) else { return super.performDragOperation(sender) }
            defer { intake?.targeted = false }
            guard attachmentPreflight() else { return false }
            do { return acceptAttachments(try readDrop(sender.draggingPasteboard)) }
            catch { intake?.reportRejection(MacAttachmentReadError.dropped.localizedDescription); return false }
        }
    }
}

/// 0.3.1(A11, D4): Mac 시스템 받아쓰기. 편집 메뉴 '받아쓰기 시작'(startDictation:)과 같은 동작이다. 이 동작은 NSApplication 이 받는다
/// (macOS 27.0.1 에서 확인: NSApplication 은 응답, NSTextView·NSResponder 는 아님). 새 권한·Info.plist 칸이 없다. 받아쓰기가 꺼진 Mac 은
/// 시스템이 켤지 묻는다. 받아쓴 글은 입력칸에만 들어가고 저절로 보내지 않는다.
@MainActor enum MacDictation {
    static let selector = Selector(("startDictation:"))
    /// 이 Mac 에서 받아쓰기 동작을 받을 곳이 있는가(단추를 보일지).
    static var available: Bool { NSApplication.shared.responds(to: selector) }
    /// 시험은 이것을 바꿔 실제 받아쓰기 창을 열지 않는다.
    static var starter: () -> Bool = { NSApp.sendAction(selector, to: nil, from: nil) }
    @discardableResult static func start() -> Bool { starter() }
}
#endif
