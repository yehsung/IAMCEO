#if os(macOS)
import AppKit
import SwiftUI

/// 0.5.1: Mac 의 고를 수 있는 글자(textSelection) 위를 오른쪽 클릭하면 SwiftUI 의 contextMenu 가 아니라 글자 메뉴(복사·글꼴 …)가 열려 '답장'을 찾을 수 없다.
/// 말풍선에 덮어 두었다가 글자 위의 오른쪽 클릭(control 클릭)만 받아, 그 글자 메뉴의 맨 위에 '답장'을 끼워 연다. 글자가 없는 자리의 메뉴, 끌어서 고르기,
/// 링크 누르기, 스크롤은 모두 그대로 지나간다.
struct ReplyOverText: NSViewRepresentable {
    let reply: () -> Void
    func makeNSView(context: Context) -> Catcher { let view = Catcher(); view.reply = reply; return view }
    func updateNSView(_ view: Catcher, context: Context) { view.reply = reply }

    final class Catcher: NSView {
        var reply: (() -> Void)?
        private var looking = false

        override func hitTest(_ point: NSPoint) -> NSView? {
            guard !looking, let event = NSApp.currentEvent, event.window === window, frame.contains(point),
                  event.type == .rightMouseDown || (event.type == .leftMouseDown && event.modifierFlags.contains(.control)) else { return nil }
            return text(under: event) == nil ? nil : self
        }
        /// 이 자리의 고를 수 있는 글자. 없으면 nil 이고, 클릭은 원래 가던 곳으로 간다.
        private func text(under event: NSEvent) -> NSView? {
            guard let root = window?.contentView else { return nil }
            looking = true; defer { looking = false }
            let point = root.superview?.convert(event.locationInWindow, from: nil) ?? event.locationInWindow
            guard let view = root.hitTest(point), view.responds(to: #selector(NSResponder.selectAll(_:))) else { return nil }
            return view
        }
        /// 그 글자의 메뉴에 '답장'을 얹은 것.
        func menu(over text: NSView, for event: NSEvent) -> NSMenu? {
            guard let menu = text.menu(for: event) else { return nil }
            let item = NSMenuItem(title: String(localized: "답장"), action: #selector(pick), keyEquivalent: "")
            item.target = self
            menu.insertItem(item, at: 0)
            menu.insertItem(.separator(), at: 1)
            return menu
        }
        @objc private func pick() { reply?() }

        override func rightMouseDown(with event: NSEvent) { open(event) }
        override func mouseDown(with event: NSEvent) { open(event) }
        private func open(_ event: NSEvent) {
            guard let text = text(under: event), let menu = menu(over: text, for: event) else { return }
            NSMenu.popUpContextMenu(menu, with: event, for: text)
        }
    }
}
#endif
