#if os(iOS)
import SwiftTerm
import UIKit

/// The key bar above the iPhone keyboard while typing into a live terminal: the keys a CLI needs that the system
/// keyboard lacks, drawn as separate chips in the app's dark style (SwiftTerm's default bar is a row of plain grey
/// system labels with nothing between them).
///
/// - esc · tab · ctrl (a sticky modifier for the next key, lit violet while on) · ⌃C, then the arrows (they repeat
///   while held), then / - | ~ — on a horizontally scrolling row.
/// - Pinned at the right end, behind a hairline: lower the keyboard.
/// - Every chip is 34pt tall (a full-height 50pt touch target), at least 40pt wide, 9pt corners, a white .09 fill with a
///   white .10 edge. It lights up while pressed, and gives a light haptic tick.
/// - 깔끔: the theme's own background, plain chips without an edge, and the lit ctrl in the main button's colours.
final class TerminalKeyBar: UIInputView, UIInputViewAudioFeedback {
    /// 키 줄의 색. 만들 때 한 번 읽어 줄 전체가 같은 색으로 남는다.
    private struct Look {
        var bar = UIColor(red: 18 / 255, green: 14 / 255, blue: 38 / 255, alpha: 0.97)
        var hairline = UIColor.white.withAlphaComponent(0.08)
        var divider = UIColor.white.withAlphaComponent(0.1)
        var key = UIColor.white.withAlphaComponent(0.09)
        var keyPressed = UIColor.white.withAlphaComponent(0.2)
        var keyEdge = UIColor.white.withAlphaComponent(0.1)
        var ink = UIColor(red: 245 / 255, green: 242 / 255, blue: 255 / 255, alpha: 1)
        var lit = UIColor(red: 122 / 255, green: 91 / 255, blue: 255 / 255, alpha: 0.85)
        var litPressed = UIColor(red: 122 / 255, green: 91 / 255, blue: 255 / 255, alpha: 0.7)
        var litEdge = UIColor.white.withAlphaComponent(0.25)
        var litInk = UIColor.white

        static var current: Look {
            guard CE.borderless else { return Look() }
            return Look(bar: UIColor(CE.bg), hairline: .clear, divider: UIColor(CE.line), key: UIColor(CE.chipBg),
                        keyPressed: UIColor(CE.wash.opacity(0.18)), keyEdge: .clear, ink: UIColor(CE.ink),
                        lit: UIColor(CE.accentFill), litPressed: UIColor(CE.accentFill.opacity(0.8)), litEdge: .clear, litInk: UIColor(CE.onAccent))
        }
    }

    /// 보이는 키(34)보다 위아래로 넓은 누를 자리: 줄 높이 전체.
    private final class KeyButton: UIButton {
        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            bounds.insetBy(dx: -3, dy: -(TerminalKeyBar.height - bounds.height) / 2).contains(point)
        }
    }

    private let look = Look.current
    private weak var terminal: SwiftTerm.TerminalView?
    private let scroll = UIScrollView()
    private let row = UIStackView()
    private var controlChip: UIButton?
    private var repeatTimer: Timer?
    private let haptic = UIImpactFeedbackGenerator(style: .light)

    static let height: CGFloat = 50

    init(terminal: SwiftTerm.TerminalView) {
        self.terminal = terminal
        super.init(frame: CGRect(x: 0, y: 0, width: 390, height: Self.height), inputViewStyle: .keyboard)
        allowsSelfSizing = true
        build()
        NotificationCenter.default.addObserver(self, selector: #selector(controlReset),
                                               name: Notification.Name("SwiftTerm.TerminalView.controlModifierReset"), object: nil)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    // The repeat timer is invalidated on touch up / cancel, and when the bar leaves its window.
    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil { repeatTimer?.invalidate(); repeatTimer = nil }
    }

    var enableInputClicksWhenVisible: Bool { true }
    override var intrinsicContentSize: CGSize { CGSize(width: UIView.noIntrinsicMetric, height: Self.height) }

    // MARK: Layout

    private func build() {
        backgroundColor = look.bar
        let hairline = UIView()
        hairline.backgroundColor = look.hairline
        hairline.translatesAutoresizingMaskIntoConstraints = false
        addSubview(hairline)

        row.axis = .horizontal
        row.spacing = 6
        row.alignment = .center
        row.translatesAutoresizingMaskIntoConstraints = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.alwaysBounceHorizontal = true
        scroll.delaysContentTouches = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(row)
        addSubview(scroll)

        let groups: [[UIButton]] = [
            [chip("esc") { [weak self] in self?.send([0x1b]) },
             chip("tab") { [weak self] in self?.send([0x09]) },
             controlToggle(),
             chip("⌃C", accessibility: String(localized: "컨트롤 C, 중단")) { [weak self] in self?.send([0x03]) }],
            [arrow("arrow.up", String(localized: "위")) { [weak self] in self?.sendCursor(up: true) },
             arrow("arrow.down", String(localized: "아래")) { [weak self] in self?.sendCursor(up: false) },
             arrow("arrow.left", String(localized: "왼쪽")) { [weak self] in self?.sendHorizontal(left: true) },
             arrow("arrow.right", String(localized: "오른쪽")) { [weak self] in self?.sendHorizontal(left: false) }],
            ["/", "-", "|", "~"].map { text in chip(text) { [weak self] in self?.insert(text) } },
        ]
        for (index, group) in groups.enumerated() {
            if index > 0 { row.addArrangedSubview(gap()) }
            group.forEach(row.addArrangedSubview)
        }

        // Pinned right: lower the keyboard, set off by a hairline.
        let divider = UIView()
        divider.backgroundColor = look.divider
        divider.translatesAutoresizingMaskIntoConstraints = false
        addSubview(divider)
        let lower = chip(symbol: "keyboard.chevron.compact.down", accessibility: String(localized: "키보드 내리기")) { [weak self] in
            self?.terminal?.resignFirstResponder()
        }
        lower.translatesAutoresizingMaskIntoConstraints = false
        addSubview(lower)

        NSLayoutConstraint.activate([
            hairline.topAnchor.constraint(equalTo: topAnchor),
            hairline.leadingAnchor.constraint(equalTo: leadingAnchor),
            hairline.trailingAnchor.constraint(equalTo: trailingAnchor),
            hairline.heightAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale),

            lower.trailingAnchor.constraint(equalTo: safeAreaLayoutGuide.trailingAnchor, constant: -8),
            lower.centerYAnchor.constraint(equalTo: centerYAnchor),
            divider.trailingAnchor.constraint(equalTo: lower.leadingAnchor, constant: -8),
            divider.centerYAnchor.constraint(equalTo: centerYAnchor),
            divider.widthAnchor.constraint(equalToConstant: 1 / UIScreen.main.scale),
            divider.heightAnchor.constraint(equalToConstant: 26),

            scroll.leadingAnchor.constraint(equalTo: safeAreaLayoutGuide.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: divider.leadingAnchor, constant: -2),
            scroll.topAnchor.constraint(equalTo: topAnchor),
            scroll.bottomAnchor.constraint(equalTo: bottomAnchor),
            row.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 8),
            row.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -6),
            row.centerYAnchor.constraint(equalTo: scroll.frameLayoutGuide.centerYAnchor),
            row.heightAnchor.constraint(equalToConstant: Self.height),
        ])
    }

    private func gap() -> UIView {
        let spacer = UIView()
        spacer.widthAnchor.constraint(equalToConstant: 4).isActive = true
        return spacer
    }

    // MARK: Chips

    private func style(_ button: UIButton, title: String?, symbol: String?, mono: Bool) {
        var config = UIButton.Configuration.plain()
        if let title {
            var attributed = AttributedString(title)
            attributed.font = mono ? UIFont.monospacedSystemFont(ofSize: 15, weight: .semibold)
                                   : UIFont.systemFont(ofSize: 14, weight: .semibold)
            config.attributedTitle = attributed
        }
        if let symbol {
            config.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 14, weight: .semibold))
        }
        config.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 11, bottom: 0, trailing: 11)
        config.background.cornerRadius = 9
        config.background.strokeWidth = 1
        config.cornerStyle = .fixed
        button.configuration = config
        let look = self.look
        button.configurationUpdateHandler = { button in
            var config = button.configuration ?? .plain()
            let on = button.isSelected
            let pressed = button.isHighlighted
            config.background.backgroundColor = on ? (pressed ? look.litPressed : look.lit) : (pressed ? look.keyPressed : look.key)
            config.background.strokeColor = on ? look.litEdge : look.keyEdge
            config.baseForegroundColor = on ? look.litInk : look.ink
            button.configuration = config
        }
        button.translatesAutoresizingMaskIntoConstraints = false
        button.heightAnchor.constraint(equalToConstant: 34).isActive = true
        button.widthAnchor.constraint(greaterThanOrEqualToConstant: 40).isActive = true
    }

    private func chip(_ title: String, accessibility: String? = nil, action: @escaping () -> Void) -> UIButton {
        let button = KeyButton(type: .custom)
        style(button, title: title, symbol: nil, mono: title.count == 1)
        button.accessibilityLabel = accessibility ?? title
        button.addAction(UIAction { [weak self] _ in self?.tick(); action() }, for: .touchUpInside)
        return button
    }

    private func chip(symbol: String, accessibility: String, action: @escaping () -> Void) -> UIButton {
        let button = KeyButton(type: .custom)
        style(button, title: nil, symbol: symbol, mono: false)
        button.accessibilityLabel = accessibility
        button.addAction(UIAction { [weak self] _ in self?.tick(); action() }, for: .touchUpInside)
        return button
    }

    /// Arrows fire on touch down and repeat while held (0.4s, then every 0.08s), like a hardware key.
    private func arrow(_ symbol: String, _ name: String, action: @escaping () -> Void) -> UIButton {
        let button = KeyButton(type: .custom)
        style(button, title: nil, symbol: symbol, mono: false)
        button.accessibilityLabel = String(localized: "\(name) 화살표")
        button.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.tick(); action()
            self.repeatTimer?.invalidate()
            self.repeatTimer = Timer.scheduledTimer(withTimeInterval: 0.4, repeats: false) { [weak self] _ in
                self?.repeatTimer = Timer.scheduledTimer(withTimeInterval: 0.08, repeats: true) { _ in action() }
            }
        }, for: .touchDown)
        for event: UIControl.Event in [.touchUpInside, .touchUpOutside, .touchCancel] {
            button.addAction(UIAction { [weak self] _ in self?.repeatTimer?.invalidate(); self?.repeatTimer = nil }, for: event)
        }
        return button
    }

    /// ctrl: on until the next key is typed (SwiftTerm resets the terminal's modifier then and posts a notification).
    private func controlToggle() -> UIButton {
        let button = KeyButton(type: .custom)
        style(button, title: "ctrl", symbol: nil, mono: false)
        button.accessibilityLabel = String(localized: "컨트롤 키")
        button.addAction(UIAction { [weak self, weak button] _ in
            guard let self, let button else { return }
            self.tick()
            button.isSelected.toggle()
            self.terminal?.controlModifier = button.isSelected
            button.accessibilityValue = button.isSelected ? String(localized: "켜짐") : String(localized: "꺼짐")
        }, for: .touchUpInside)
        controlChip = button
        return button
    }

    @objc private func controlReset() {
        DispatchQueue.main.async { [weak self] in
            guard let self, let chip = self.controlChip, self.terminal?.controlModifier != true else { return }
            chip.isSelected = false
            chip.accessibilityValue = String(localized: "꺼짐")
        }
    }

    // MARK: Sending

    private func tick() {
        haptic.impactOccurred(intensity: 0.6)
        UIDevice.current.playInputClick()
    }

    private func send(_ bytes: [UInt8]) {
        terminal?.send(bytes)
    }

    private func insert(_ text: String) {
        terminal?.insertText(text)
    }

    private func sendCursor(up: Bool) {
        guard let terminal else { return }
        let app = terminal.getTerminal().applicationCursor
        terminal.send(up ? (app ? EscapeSequences.moveUpApp : EscapeSequences.moveUpNormal)
                         : (app ? EscapeSequences.moveDownApp : EscapeSequences.moveDownNormal))
    }

    private func sendHorizontal(left: Bool) {
        guard let terminal else { return }
        let app = terminal.getTerminal().applicationCursor
        terminal.send(left ? (app ? EscapeSequences.moveLeftApp : EscapeSequences.moveLeftNormal)
                           : (app ? EscapeSequences.moveRightApp : EscapeSequences.moveRightNormal))
    }
}

#if DEBUG
import SwiftUI

/// Review hook (`--sheet keybar`): a local terminal with sample text, typing enabled, so the key bar shows over the
/// keyboard in screenshots. Nothing is sent anywhere.
struct TerminalKeyBarPreview: UIViewRepresentable {
    func makeUIView(context: Context) -> SwiftTerm.TerminalView {
        let view = SwiftTerm.TerminalView(frame: CGRect(x: 0, y: 0, width: 390, height: 500),
                                          font: .monospacedSystemFont(ofSize: 11, weight: .regular))
        view.nativeBackgroundColor = UIColor(red: 11 / 255, green: 9 / 255, blue: 24 / 255, alpha: 1)
        view.nativeForegroundColor = UIColor(red: 245 / 255, green: 242 / 255, blue: 255 / 255, alpha: 1)
        view.feed(text: AppLanguage.current == .en ? "Claude Code\r\n\r\n> Type your next task\r\n" : "Claude Code\r\n\r\n> 다음 작업을 입력하세요\r\n")
        view.inputAccessoryView = TerminalKeyBar(terminal: view)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { _ = view.becomeFirstResponder() }
        return view
    }
    func updateUIView(_ uiView: SwiftTerm.TerminalView, context: Context) {}
}
#endif
#endif
