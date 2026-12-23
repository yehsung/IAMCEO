import SwiftUI
import Observation
#if os(macOS)
import AppKit
#else
import UIKit
#endif

@MainActor @Observable
final class SettingsNavigation {
    static let shared = SettingsNavigation()
    var pendingRuntime = false
    private(set) var revision = 0
    /// 0.2.11: 실행 환경을 연 뒤 확인 창을 바로 띄울 CLI(새 판 띠의 '업데이트', CLI 새 판 알림). 그 줄이 보이면 한 번 꺼내 쓴다.
    private(set) var pendingUpdate: (cli: String, at: Date)?
    func requestRuntime() { pendingRuntime = true; revision &+= 1 }
    func requestUpdate(cli: String) { pendingUpdate = (cli, Date()); requestRuntime() }
    /// 그 CLI 의 요청이 30초 안에 있었으면 꺼내며 true. 늦게 나타난 줄이 오래된 요청으로 확인 창을 띄우지 않게 한다.
    func takeUpdate(cli: String, now: Date = Date()) -> Bool {
        guard let pending = pendingUpdate, pending.cli == cli else { return false }
        pendingUpdate = nil
        return now.timeIntervalSince(pending.at) < 30
    }
}

enum SettingsCloseAction: Equatable {
    case close, confirm, wait
    static func resolve(dirty: Bool, saving: Bool) -> Self {
        saving ? .wait : dirty ? .confirm : .close
    }
}

#if os(macOS)
/// Intercepts the title-bar close and Command-W without changing the app's other windows.
private struct SettingsCloseGuard: NSViewRepresentable {
    let dirty: Bool
    let saving: Bool
    let onWindow: (NSWindow) -> Void
    let onClose: () -> Void

    final class HostView: NSView {
        var installed: ((NSWindow) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { installed?(window) }
        }
    }
    @MainActor final class Coordinator: NSObject, NSWindowDelegate {
        var owner: SettingsCloseGuard
        weak var window: NSWindow?
        // NSObject's forwarding hooks are nonisolated; they only read this weak reference.
        nonisolated(unsafe) weak var previous: (any NSWindowDelegate)?
        init(_ owner: SettingsCloseGuard) { self.owner = owner }
        func attach(_ window: NSWindow) {
            guard self.window !== window || window.delegate !== self else { return }
            if self.window !== window { restore() }
            self.window = window; previous = window.delegate; window.delegate = self
            Task { @MainActor in owner.onWindow(window) }
        }
        func windowShouldClose(_ sender: NSWindow) -> Bool {
            switch SettingsCloseAction.resolve(dirty: owner.dirty, saving: owner.saving) {
            case .wait: return false
            case .confirm: owner.onClose(); return false
            case .close: return previous?.windowShouldClose?(sender) ?? true
            }
        }
        nonisolated override func responds(to selector: Selector!) -> Bool {
            super.responds(to: selector) || previous?.responds(to: selector) == true
        }
        nonisolated override func forwardingTarget(for selector: Selector!) -> Any? {
            previous?.responds(to: selector) == true ? previous : super.forwardingTarget(for: selector)
        }
        func restore() {
            if let window, window.delegate === self { window.delegate = previous }
            window = nil; previous = nil
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> HostView {
        let view = HostView()
        view.installed = { [weak coordinator = context.coordinator] in coordinator?.attach($0) }
        return view
    }
    func updateNSView(_ view: HostView, context: Context) {
        context.coordinator.owner = self
        if let window = view.window {
            context.coordinator.attach(window)
            window.isDocumentEdited = dirty
        }
    }
    static func dismantleNSView(_ view: HostView, coordinator: Coordinator) { coordinator.restore() }
}
#endif

// Connection and New project share the web's setup look (web/src/styles/setup.css): labelled dark input wells in a
// glass card. Settings is a list of System Settings rows (title and one quiet hint left, the control right) grouped in
// cards, in four parts, with a sticky glass save bar.

// MARK: - Shared setup pieces

/// Type of the setup and settings screens (web setup.css / shell.css form sizes).
enum SetupFont {
    #if os(macOS)
    /// web .su-brand 13/700.
    static var brand: Font { .ceSystem(size: 13, weight: .bold) }
    /// web .su-title 24/680.
    static var title: Font { .ceSystem(size: 24, weight: .bold) }
    /// web .su-lead 14.5 at 1.55.
    static var lead: Font { .ceSystem(size: 14.5) }
    /// web .field__label 13/600 ink-2.
    static var label: Font { .ceSystem(size: 13, weight: .semibold) }
    /// Row titles (web .st-pj__name, .st-rank__who 14.5/620).
    static var row: Font { .ceSystem(size: 14.5, weight: .semibold) }
    /// web .st-panel__title 16/650: the caption of a settings group.
    static var caption: Font { CEFont.heading(16) }
    /// Choice tile titles (web .choice 14/600).
    static var choice: Font { .ceSystem(size: 14, weight: .semibold) }
    /// Typed text in a full-size well (web .input 15).
    static var input: Font { .ceSystem(size: 15) }
    /// Values in the compact wells and menus inside a settings row.
    static var select: Font { .ceSystem(size: 14) }
    /// Plain values at the right of a row (web .st-facts dd 14).
    static var value: Font { .ceSystem(size: 14) }
    /// Hints and helper text (web .su-hint 12.5 at 1.5, ink-2).
    static var hint: Font { .ceSystem(size: 12.5) }
    /// Addresses and versions shown as values.
    static var code: Font { .ceSystem(size: 13, design: .monospaced) }
    /// Paths and addresses typed in a full-size well.
    static var codeInput: Font { .ceSystem(size: 13.5, design: .monospaced) }
    #else
    static var brand: Font { .footnote.weight(.bold) }
    static var title: Font { .title2.weight(.bold) }
    static var lead: Font { .subheadline }
    static var label: Font { .footnote.weight(.semibold) }
    static var row: Font { .subheadline.weight(.medium) }
    static var caption: Font { .headline }
    static var choice: Font { .subheadline.weight(.semibold) }
    static var input: Font { .subheadline }
    static var select: Font { .subheadline }
    static var value: Font { .subheadline }
    static var hint: Font { .footnote }
    static var code: Font { .system(.footnote, design: .monospaced) }
    static var codeInput: Font { .system(.subheadline, design: .monospaced) }
    #endif
    /// Line spacing of a wrapping hint (12.5 at 1.5).
    static var hintLeading: CGFloat { CELeading.spacing(12.5, 1.5) }
    /// Line spacing of a choice tile's description (12.5 at 1.4).
    static var choiceLeading: CGFloat { CELeading.spacing(12.5, 1.4) }
}

private enum SetupMetrics {
    #if os(macOS)
    static let inputHeight: CGFloat = 44
    /// Menus and fields inside a settings row.
    static let rowControlHeight: CGFloat = 32
    /// Card padding of a settings group; captions and footnotes line up with it.
    static let groupInset: CGFloat = 20
    #else
    static let inputHeight: CGFloat = 44
    static let rowControlHeight: CGFloat = 44
    static let groupInset: CGFloat = 16
    #endif
}

extension CE {
    /// 값·코드·그림을 담는 우물의 바탕. 깔끔은 흰 바탕과 회색 카드 어디에 놓아도 보이는 옅은 회색이다.
    static func setupWell(_ opacity: Double = 0.5) -> Color { borderless ? wash.opacity(0.05) : bgDeep.opacity(opacity) }
    /// 상자의 가는 테두리(깔끔은 없음).
    static func setupRim(_ color: Color) -> Color { borderless ? .clear : color }
    /// 설정 카드 안의 칸(고르는 메뉴·숫자): 깔끔은 회색 카드 위의 흰 칸.
    fileprivate static func rowControl(focused: Bool = false) -> Color {
        borderless ? focused ? selectionFill : controlFill : bgDeep.opacity(0.5)
    }
}

extension View {
    /// 폴더 줄·타일 앞의 아이콘 자리. 깔끔은 타일 없이 아이콘만 왼쪽에 맞춰 둔다.
    func setupIconTile(size: CGFloat, radius: CGFloat, rim: Bool = true) -> some View {
        let tile = RoundedRectangle(cornerRadius: CERadius.r(radius), style: .continuous)
        return frame(width: CE.borderless ? size * 0.75 : size, height: size, alignment: CE.borderless ? .leading : .center)
            .background(CE.borderless ? .clear : CE.violet.opacity(0.16), in: tile)
            .overlay { if rim, !CE.borderless { tile.strokeBorder(CE.violet.opacity(0.3)) } }
    }

    /// A small dark well for a value typed inside a settings row (a number): web .input at row height, accent ring
    /// while focused.
    func settingsWell(focused: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(10), style: .continuous)
        return self.textFieldStyle(.plain)
            .padding(.horizontal, 11)
            .frame(height: SetupMetrics.rowControlHeight)
            .background(CE.rowControl(focused: focused), in: shape)
            .overlay {
                shape.strokeBorder(CE.setupRim(focused ? CE.accent.opacity(0.85) : CE.wash.opacity(0.12)), lineWidth: focused ? 1.5 : 1)
            }
    }

    /// The on/off switch of a settings row (`CE.switchOn`), small on Mac like System Settings.
    @ViewBuilder func settingsSwitch() -> some View {
        #if os(macOS)
        self.toggleStyle(.switch).controlSize(.small).tint(CE.switchOn)
        #else
        self.toggleStyle(.switch).tint(CE.switchOn)
        #endif
    }
}

// MARK: - Settings rows (System Settings style)

/// A group of settings rows in one card: an optional caption with an optional trailing accessory above it and an
/// optional footnote below. Captions and footnotes line up with the row text inside the card. Separate rows with
/// `RowDivider(inset: 0)`.
struct SettingsGroup<Accessory: View, Content: View>: View {
    let title: String?
    let footnote: String?
    let footnoteTone: Color
    let accessory: Accessory
    let content: Content

    init(_ title: String? = nil, footnote: String? = nil, footnoteTone: Color = CE.ink2,
         @ViewBuilder accessory: () -> Accessory, @ViewBuilder content: () -> Content) {
        self.title = title
        self.footnote = footnote
        self.footnoteTone = footnoteTone
        self.accessory = accessory()
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if title != nil || Accessory.self != EmptyView.self {
                // web .st-panel__title: 16/650 ink-1, tracking -.012em.
                HStack(alignment: .center, spacing: 8) {
                    if let title {
                        Text(title).font(SetupFont.caption).tracking(isMac ? -0.2 : 0).foregroundStyle(CE.ink).lineLimit(1)
                            .accessibilityAddTraits(.isHeader)
                    }
                    Spacer(minLength: 8)
                    accessory
                }
                .frame(minHeight: 22)
                .padding(.horizontal, SetupMetrics.groupInset)
            }
            Plate(padding: 0) {
                VStack(alignment: .leading, spacing: 0) { content }
                    .padding(.horizontal, SetupMetrics.groupInset)
                    .padding(.vertical, 4)
            }
            if let footnote, !footnote.isEmpty {
                Text(footnote).font(SetupFont.hint).foregroundStyle(footnoteTone)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, SetupMetrics.groupInset)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension SettingsGroup where Accessory == EmptyView {
    init(_ title: String? = nil, footnote: String? = nil, footnoteTone: Color = CE.ink2, @ViewBuilder content: () -> Content) {
        self.init(title, footnote: footnote, footnoteTone: footnoteTone, accessory: { EmptyView() }, content: content)
    }
}

/// One settings row: title and at most one short hint on the left, the control on the right. On iPhone a wide control
/// either goes under the title (`stacksOnPhone`) or keeps the title's line while the hint runs under both
/// (`hintBelowOnPhone`, for a number and its stepper). `stacked` puts the control under the title everywhere (a row of
/// choice tiles). A `monoHint` is diagnostic text the owner may need to paste.
struct SettingsRow<Control: View>: View {
    let title: String
    let hint: String?
    let hintTone: Color
    let monoHint: Bool
    let stacked: Bool
    let stacksOnPhone: Bool
    let hintBelowOnPhone: Bool
    let control: Control

    init(_ title: String, hint: String? = nil, hintTone: Color = CE.ink2, monoHint: Bool = false, stacked: Bool = false,
         stacksOnPhone: Bool = false, hintBelowOnPhone: Bool = false, @ViewBuilder control: () -> Control) {
        self.title = title
        self.hint = hint
        self.hintTone = hintTone
        self.monoHint = monoHint
        self.stacked = stacked
        self.stacksOnPhone = stacksOnPhone
        self.hintBelowOnPhone = hintBelowOnPhone
        self.control = control()
    }

    var body: some View {
        Group {
            if stacked || (!isMac && stacksOnPhone) {
                VStack(alignment: .leading, spacing: isMac ? 12 : 10) {
                    label
                    control
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if !isMac && hintBelowOnPhone {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .center, spacing: 16) {
                        titleText.frame(maxWidth: .infinity, alignment: .leading)
                        control
                    }
                    hintText
                }
            } else {
                HStack(alignment: .center, spacing: 16) {
                    label.frame(maxWidth: .infinity, alignment: .leading)
                    control
                }
            }
        }
        // web .st-pj: min-height 60 around 44pt controls; rows here hold 32pt controls.
        .padding(.vertical, 12)
        .frame(minHeight: isMac ? 56 : 52)
    }

    private var label: some View {
        VStack(alignment: .leading, spacing: 3) {
            titleText
            hintText
        }
    }

    private var titleText: some View { Text(title).font(SetupFont.row).foregroundStyle(CE.ink) }

    @ViewBuilder private var hintText: some View {
        if let hint, !hint.isEmpty {
            if monoHint {
                Text(hint).font(CEFont.mono).foregroundStyle(hintTone)
                    .ceLineHeight(12.5, 1.45)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            } else {
                Text(hint).font(SetupFont.hint).foregroundStyle(hintTone)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// The small round "다시 확인" of a settings card (↻; a spinner while it runs). iPhone keeps a 44pt target.
struct SettingsRefreshButton: View {
    let label: String
    let busy: Bool
    let action: () -> Void
    @Environment(\.isEnabled) private var isEnabled
    var body: some View {
        Button(action: action) {
            ZStack {
                if busy {
                    ProgressView().controlSize(.mini)
                } else {
                    Image(systemName: "arrow.clockwise").font(.ceSystem(size: 10.5, weight: .bold))
                }
            }
            .foregroundStyle(isEnabled ? CE.ink2 : CE.ink3)
            .frame(width: 26, height: 26)
            .background(CE.wash.opacity(isEnabled ? 0.07 : 0.03), in: Circle())
            .overlay { Circle().strokeBorder(CE.setupRim(CE.wash.opacity(0.07))) }
            .frame(minWidth: isMac ? nil : 44, minHeight: isMac ? nil : 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(label)
        .accessibilityLabel(busy ? String(localized: "\(label), 확인하는 중") : label)
    }
}

/// A short choice of a few words (총괄 CLI): the app's segment pill with the violet drop on the chosen item. `fill`
/// stretches it across a form field, as tall as an input (web select 44).
/// 0.3.0: 프로젝트 설정 창의 '비서가 쓸 AI'도 이 부품을 쓴다(새 프로젝트 창의 '총괄이 쓸 AI'와 같은 모양).
struct SettingsSegments: View {
    struct Option: Identifiable {
        let id: String
        let title: String
    }
    let options: [Option]
    let selection: String
    let label: String
    var fill = false
    let onSelect: (String) -> Void
    @Environment(\.isEnabled) private var isEnabled
    @Namespace private var dropSpace

    var body: some View {
        #if os(iOS)
        Picker(label, selection: Binding(get: { selection }, set: { onSelect($0) })) { ForEach(options) { Text($0.title).tag($0.id) } }
            .pickerStyle(.segmented).labelsHidden().controlSize(.large)
        #else
        pill
        #endif
    }

    private var pill: some View {
        let stretch = fill || !isMac
        return HStack(spacing: 0) {
            ForEach(options) { option in
                let selected = option.id == selection
                Button { onSelect(option.id) } label: {
                    Text(option.title)
                        .font(.ceSystem(size: isMac ? (fill ? 14 : 13.5) : 14, weight: selected ? .semibold : .medium))
                        .foregroundStyle(selected ? CE.onSelection : CE.ink2)
                        .lineLimit(1)
                        .padding(.horizontal, isMac ? 14 : 12)
                        .frame(maxWidth: stretch ? .infinity : nil)
                        .frame(height: isMac ? (fill ? 38 : 32) : 38)
                        .background { if selected { TabDrop().matchedGeometryEffect(id: "drop", in: dropSpace) } }
                        .contentShape(CECapsule())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(option.title)
                .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
            }
        }
        .padding(3)
        .cardPill()
        .opacity(isEnabled ? 1 : 0.55)
        .animation(.spring(response: 0.4, dampingFraction: 0.82), value: selection)
        .fixedSize(horizontal: !stretch, vertical: true)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }
}

/// A choice of a few options that each need a line of explanation (권한): equal tiles side by side on Mac, stacked on
/// iPhone (web .st-perms / .choice: radius 13, padding 11/13, 14/600 title with an optional badge, 12.5 ink-2 line;
/// the chosen tile is violet .24 with a 1.5pt violet ring).
private struct SettingsChoiceTiles: View {
    struct Option: Identifiable {
        let id: String
        let title: String
        let detail: String
        var badge: String? = nil
    }
    let options: [Option]
    let selection: String
    let label: String
    /// One tile per line on Mac too (a sheet narrower than the settings window, with longer explanations).
    var stacked = false
    let onSelect: (String) -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        let layout = isMac && !stacked ? AnyLayout(HStackLayout(alignment: .top, spacing: 8)) : AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
        layout {
            ForEach(options) { option in tile(option) }
        }
        // Mac: every tile as tall as the tallest one.
        .fixedSize(horizontal: false, vertical: true)
        .animation(.easeOut(duration: 0.12), value: selection)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }

    private func tile(_ option: Option) -> some View {
        let selected = option.id == selection
        return Button { onSelect(option.id) } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 7) {
                    Text(option.title).font(SetupFont.choice).foregroundStyle(isEnabled ? CE.ink : CE.ink3).lineLimit(1)
                    if let badge = option.badge { Tag(badge) }
                    if CE.borderless {
                        Spacer(minLength: 0)
                        // 테두리가 없는 테마는 고른 것을 체크로 알린다(색만으로 가르지 않게).
                        Image(systemName: selected ? "checkmark.circle.fill" : "circle").font(.ceSystem(size: 18))
                            .foregroundStyle(selected ? CE.ink : CE.ink3.opacity(0.5))
                            .accessibilityHidden(true)
                    }
                }
                .frame(minHeight: 20)
                Text(option.detail).font(SetupFont.hint).foregroundStyle(isEnabled ? CE.ink2 : CE.ink3)
                    .lineSpacing(SetupFont.choiceLeading)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 13).padding(.vertical, 11)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .frame(minHeight: isMac ? nil : 44)
        }
        .buttonStyle(ChoiceTileStyle(selected: selected))
        .accessibilityLabel(option.badge.map { "\(option.title), \($0)" } ?? option.title)
        .accessibilityHint(option.detail)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// A picked option among several (web .choice): white .04 with a white .1 ring, white .06 on hover; picked: violet .24
/// with a 1.5pt violet .9 ring.
private struct ChoiceTileStyle: ButtonStyle {
    var selected = false
    var radius: CGFloat = 13
    func makeBody(configuration: Configuration) -> some View {
        TileBody(configuration: configuration, selected: selected, radius: radius)
    }
    private struct TileBody: View {
        let configuration: ButtonStyleConfiguration
        let selected: Bool
        let radius: CGFloat
        @Environment(\.isEnabled) private var isEnabled
        @Environment(\.ceInsideGlass) private var insideCard
        @State private var hovering = false
        /// 고른 칸의 바탕. 깔끔: 회색 카드 안에서는 흰 칸, 흰 시트 위에서는 회색 칸.
        private var chosenFill: Color {
            guard CE.borderless else { return CE.violet.opacity(configuration.isPressed ? 0.3 : 0.24) }
            return insideCard ? CE.controlFill : CE.selectionFill
        }
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
            let idle = CE.borderless ? (configuration.isPressed ? 0.09 : hovering && isEnabled ? 0.05 : 0) : configuration.isPressed ? 0.09 : hovering && isEnabled ? 0.065 : 0.04
            configuration.label
                .contentShape(shape)
                .background(selected ? chosenFill : CE.wash.opacity(idle), in: shape)
                .overlay {
                    shape.strokeBorder(CE.setupRim(selected ? CE.violet.opacity(0.9) : CE.wash.opacity(hovering && isEnabled ? 0.16 : 0.1)),
                                       lineWidth: selected ? 1.5 : 1)
                }
                .opacity(isEnabled ? 1 : 0.6)
                .onHover { hovering = $0 }
        }
    }
}

/// Web `.field`: label above (13/600 ink-2), control, optional helper line below (12.5 ink-2 at 1.5). Every form in
/// the setup, new-project, project and GitHub sheets uses it.
struct SetupField<Control: View>: View {
    let label: String
    let hint: String?
    let hintTone: Color
    let control: Control
    init(_ label: String, hint: String? = nil, hintTone: Color = CE.ink2, @ViewBuilder control: () -> Control) {
        self.label = label
        self.hint = hint
        self.hintTone = hintTone
        self.control = control()
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(SetupFont.label).foregroundStyle(CE.ink2)
            control
            if let hint, !hint.isEmpty {
                Text(hint).font(SetupFont.hint).foregroundStyle(hintTone)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// The face of a web `select`: current value and a chevron in an input well.
private struct SetupSelectLabel: View {
    let text: String
    var mono = false
    /// Inside a settings row: shorter well, smaller corner.
    var compact = false
    @Environment(\.isEnabled) private var isEnabled
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: compact ? CERadius.r(10) : CERadius.control, style: .continuous)
        HStack(spacing: 6) {
            Text(text).font(mono ? SetupFont.code : compact ? SetupFont.select : SetupFont.input)
                .foregroundStyle(isEnabled ? CE.ink : CE.ink3).lineLimit(1)
            Spacer(minLength: 4)
            // web .st-select: a down chevron 13pt in from the right.
            Image(systemName: "chevron.down").font(.ceSystem(size: 10, weight: .semibold)).foregroundStyle(isEnabled ? CE.ink2 : CE.ink3)
        }
        .padding(.leading, compact ? 11 : 13).padding(.trailing, compact ? 11 : 13)
        .frame(maxWidth: .infinity, minHeight: compact ? SetupMetrics.rowControlHeight : SetupMetrics.inputHeight)
        .background(compact ? CE.rowControl() : CE.setupWell(), in: shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(0.12))) }
        .contentShape(shape)
    }
}

/// A web-style select: a menu of checkable items behind `SetupSelectLabel`.
private struct SetupMenu<Items: View>: View {
    let text: String
    let mono: Bool
    let compact: Bool
    let label: String
    let items: Items
    init(_ text: String, mono: Bool = false, compact: Bool = false, label: String, @ViewBuilder items: () -> Items) {
        self.text = text
        self.mono = mono
        self.compact = compact
        self.label = label
        self.items = items()
    }
    var body: some View {
        Menu { items } label: { SetupSelectLabel(text: text, mono: mono, compact: compact) }
            .menuStyle(.button)
            .buttonStyle(.plain)
            .menuIndicator(.hidden)
            .frame(maxWidth: .infinity)
            .accessibilityLabel(label)
            .accessibilityValue(text)
    }
}

/// Menu items are toggles so each platform draws its own checkmark.
@MainActor private func menuCheck(_ selected: Bool, _ action: @escaping () -> Void) -> Binding<Bool> {
    Binding(get: { selected }, set: { _ in action() })
}

/// A state at the right of a settings row: a dot and plain words (coloured only when something needs attention).
private struct DotValue: View {
    let tone: Tone
    let text: String
    /// 깔끔은 색을 상태가 있을 때만 쓴다: 문제없는 줄에는 점을 찍지 않고 글만 둔다.
    private var showsDot: Bool { !CE.borderless || ![.success, .neutral].contains(tone) }
    var body: some View {
        // web .st-facts dd: 14 at 1.45, ink-1.
        HStack(spacing: 7) {
            if showsDot { StatusDot(tone: tone, size: 7) }
            Text(text).font(SetupFont.value).foregroundStyle(tone == .danger || tone == .attention ? tone.color : CE.borderless ? CE.ink2 : CE.ink)
                .ceLineHeight(14, 1.45)
                .multilineTextAlignment(isMac ? .trailing : .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Only used inside scroll views (it may wrap). web .form__error 13.5 danger.
private struct SetupError: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Label(text, systemImage: "exclamationmark.circle")
            .font(CEFont.note).foregroundStyle(CE.danger)
            .lineSpacing(CELeading.note)
            .fixedSize(horizontal: false, vertical: true)
    }
}

private struct SetupBrand: View {
    var body: some View {
        HStack(spacing: 8) {
            BrandMark(size: 20)
            Text("IAMCEO").font(SetupFont.brand).tracking(0.8).foregroundStyle(CE.ink2)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("IAMCEO")
    }
}

/// The command chip on the connection screen: brightens under the pointer, gives a little when pressed.
private struct CopyChipStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { ChipBody(configuration: configuration) }
    private struct ChipBody: View {
        let configuration: ButtonStyleConfiguration
        @State private var hovering = false
        var body: some View {
            configuration.label
                .brightness(hovering ? 0.05 : 0)
                .scaleEffect(configuration.isPressed ? 0.97 : 1)
                .animation(.spring(response: 0.3, dampingFraction: 0.6), value: configuration.isPressed)
                .onHover { hovering = $0 }
        }
    }
}

/// web `.glass--thick` with the setup panel tint (rgb(14 10 32 / .66)): radius 30, a 1.5pt rim and the deep
/// two-layer shadow (`0 44px 100px -34px` dark .9, `0 34px 90px -44px` violet .42), cut out of the card so the
/// see-through inside stays clear. Reduce Transparency: the solid plate.
private struct ThickCardSurface: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(30), style: .continuous)
        if CE.borderless {
            // 깔끔: 상자 없이 흰 바탕에 바로 놓는다.
            content
        } else if !CE.isStandard {
            content.background { ThemedCardSurface(shape: shape, floating: true) }
        } else if reduceTransparency {
            content.background(CE.plateRaisedSolid, in: shape).overlay { shape.strokeBorder(CE.lineStrong) }
        } else {
            content
                .background { CardGlassFill(shape: shape, tint: 0.66) }
                .overlay { CardRim(shape: shape, width: 1.5) }
                .background {
                    ZStack {
                        shape.inset(by: 34).fill(Color(red: 4 / 255, green: 2 / 255, blue: 14 / 255).opacity(0.9)).offset(y: 44).blur(radius: 50)
                        shape.inset(by: 44).fill(CE.violet.opacity(0.42)).offset(y: 34).blur(radius: 45)
                    }
                    .overlay { shape.fill(Color.black).blendMode(.destinationOut) }
                    .compositingGroup()
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
        }
    }
}

@MainActor private func setupCopy(_ text: String) {
    #if os(macOS)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #else
    UIPasteboard.general.string = text
    #endif
}

private func settingsTrim(_ value: String) -> String { value.trimmingCharacters(in: .whitespacesAndNewlines) }

// MARK: - Connection (full window until a daemon is connected)

/// First screen without a connection (web Setup): one centred glass card. Never shows sample-like data.
struct ConnectionView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.appSession) private var appSession
    @State private var revealCode = false
    /// iPhone: manual address + code entry is a fallback behind the QR flow.
    @State private var showManual = false
    @State private var copiedCommand = false
    @State private var copyTick = 0
    @FocusState private var focus: Field?
    #if os(macOS)
    @State private var localHost = LocalHostService()
    @State private var localStartError: String?
    #endif

    private enum Field: Hashable { case endpoint, code }
    @State private var useQR = false

    private var restoringConnection: Bool {
        store.restoredCredentials && !useQR
    }

    /// Prints the server's addresses and access code on the server computer. A server running from the app bundle
    /// is not on PATH, so the chip names the app's own executable then (ServerAccessCommand).
    private var accessCommand: String {
        ServerAccessCommand.command(serverCLI: store.isDemo ? nil : store.serverCLI(for: settingsTrim(store.endpoint)), serviceProgram: serviceProgram)
    }
    /// macOS: ProgramArguments of this Mac's registered service, read when the screen appears.
    @State private var serviceProgram: [String]?

    private var connecting: Bool { store.isPairing || store.connectionStatus == .connecting }
    private var localHostBusy: Bool {
        #if os(macOS)
        localHost.isStarting
        #else
        false
        #endif
    }
    /// Access codes are ASCII. A Korean IME left on is the usual cause of a code that never matches.
    private var codeHasNonASCII: Bool { store.accessCode.unicodeScalars.contains { !$0.isASCII } }
    private var canConnect: Bool {
        !connecting && !localHostBusy && !codeHasNonASCII
            && !settingsTrim(store.endpoint).isEmpty && !settingsTrim(store.accessCode).isEmpty
    }
    private var connectionError: String? {
        guard !connecting, let raw = store.errorMessage, !raw.isEmpty else { return nil }
        return friendlyConnectionError(raw)
    }
    private var endpointHint: String? {
        #if os(macOS)
        nil
        #else
        String(localized: "Mac의 Tailscale 주소(100.x 또는 HTTPS)입니다. iPhone의 127.0.0.1은 Mac이 아닙니다.")
        #endif
    }

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                card
                    // 저장한 접속 코드를 읽는 짧은 사이에는 연결 카드를 띄우지 않는다(이미 연결한 기기에서 카드가 깜빡이지 않게).
                    .opacity(store.credentialRestore == .reading ? 0 : 1)
                    .disabled(store.credentialRestore == .reading)
                    .accessibilityHidden(store.credentialRestore == .reading)
                    .frame(maxWidth: 420)
                    .padding(.horizontal, CESpace.l)
                    .padding(.vertical, isMac ? 36 : CESpace.xxl)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }
            .scrollBounceBehavior(.basedOnSize)
            #if os(iOS)
            .scrollDismissesKeyboard(.interactively)
            #endif
        }
        .background { if !CE.borderless { localLight } }
        #if os(macOS)
        .onAppear {
            if !store.isDemo { serviceProgram = Self.readServiceProgram() }
            focusFirstField()
        }
        .onChange(of: store.credentialRestore) { _, _ in focusFirstField() }
        #endif
    }

    #if os(macOS)
    private func focusFirstField() {
        guard !connecting, !store.credentialRestore.isPending, store.accessCode.isEmpty else { return }
        focus = store.endpoint.isEmpty ? .endpoint : .code
    }

    /// Reads only; never loads or changes the service.
    private static func readServiceProgram() -> [String]? {
        guard let data = try? Data(contentsOf: LocalHostService.servicePlistURL),
              let plist = (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any],
              plist["Label"] as? String == "com.iamceo.server" else { return nil }
        return plist["ProgramArguments"] as? [String]
    }
    #endif

    /// Web Setup LocalLight: violet glow above the card, orchid low right.
    private var localLight: some View {
        GeometryReader { geo in
            let width = min(1000, geo.size.width * 1.5)
            ZStack {
                Rectangle()
                    .fill(EllipticalGradient(colors: [CE.violet.opacity(0.36), CE.violet.opacity(0.12), .clear]))
                    .frame(width: width, height: width * 0.6)
                    .position(x: geo.size.width * 0.5, y: geo.size.height * 0.24)
                Rectangle()
                    .fill(EllipticalGradient(colors: [CE.orchid.opacity(0.22), CE.orchid.opacity(0.07), .clear]))
                    .frame(width: width * 0.8, height: width * 0.48)
                    .position(x: geo.size.width * 0.72, y: geo.size.height * 0.88)
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    /// web .su-code: a thick glass card (radius 30, tint .66), every child 12 apart.
    private var card: some View {
        VStack(alignment: .leading, spacing: 12) {
            SetupBrand()
            Text(isMac ? "AI 팀에 연결" : "Mac과 연결").font(SetupFont.title).tracking(isMac ? -0.5 : 0).foregroundStyle(CE.ink)
                .ceLineHeight(24, 1.3)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2)
                .accessibilityAddTraits(.isHeader)
            Text(isMac ? "접속 코드는 이 기기에 저장되어 다음부터는 묻지 않습니다." : "한 번 연결하면 다음부터는 자동으로 연결합니다.")
                .font(SetupFont.lead).foregroundStyle(CE.ink2)
                .ceLineHeight(14.5, 1.55)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 6)
            credentialNotice
            #if os(iOS)
            if restoringConnection {
                if connecting {
                    ProgressView("연결 중")
                } else {
                    connectionFailure
                    Button("다시 시도") { connect() }.ceProminentButton().disabled(!canConnect)
                    Button("QR로 다시 연결") { useQR = true }.ceSecondaryButton()
                }
            } else {
                PhonePairingSection()
                if store.errorMessage != nil { connectionFailure }
            }
            Button { withAnimation(.snappy) { showManual.toggle() } } label: {
                HStack(spacing: 5) {
                    Text("주소와 접속 코드를 직접 입력")
                    Image(systemName: showManual ? "chevron.up" : "chevron.down").font(.ceSystem(size: 10, weight: .semibold))
                }
                .font(CEFont.meta.weight(.medium)).foregroundStyle(CE.ink2)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if showManual { manualFields }
            if !store.isDemo && !connecting {
                orDivider
                Button { appSession?.browseSample() } label: {
                    Text("샘플로 둘러보기")
                        .frame(maxWidth: .infinity, minHeight: 44)
                }
                .ceSecondaryButton()
                .accessibilityLabel("샘플로 둘러보기")
                Text("Mac 없이 화면을 둘러봅니다. 예시 데이터이며, 보내기·결재 같은 변경은 이 기기 안에서만 반영됩니다.")
                    .font(CEFont.meta).foregroundStyle(CE.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            #else
            localStart
            orDivider
            DisclosureGroup("다른 컴퓨터의 서버에 연결", isExpanded: $showManual) { manualFields }
            #endif
            foot
            #if os(iOS)
            HStack(alignment: .center, spacing: 12) {
                Link("개인정보 처리방침", destination: URL(string: "https://github.com/yehsung/IAMCEO/blob/main/PRIVACY.md")!)
                    .font(CEFont.meta).foregroundStyle(CE.ink3)
                Spacer(minLength: 0)
                // W(0.2.5, 리뷰 lang-1): iPhone 은 연결 전에 설정에 들어갈 길이 없다. 앱 화면 언어를 여기서도 바꾼다.
                AppLanguageQuickMenu(settings: AppLanguageSettings.shared)
            }
            AppLanguageRelaunchNote(settings: AppLanguageSettings.shared)
            #endif
        }
        .padding(.horizontal, 22).padding(.top, 26).padding(.bottom, 20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .environment(\.ceInsideGlass, true)
        .modifier(ThickCardSurface())
    }

    /// 저장해 둔 접속 코드를 읽지 못하는 까닭. 기다리지 않고 아래에서 새로 연결해도 된다.
    @ViewBuilder private var credentialNotice: some View {
        switch store.credentialRestore {
        case .idle, .reading: EmptyView()
        case .slow:
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                ProgressView().controlSize(.small)
                Text(isMac ? "저장해 둔 접속 코드를 읽고 있습니다. 키체인 허용 창이 떠 있으면 답해 주세요." : "저장해 둔 접속 코드를 읽고 있습니다.")
                    .font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
            }
        case .refused:
            VStack(alignment: .leading, spacing: 8) {
                SetupError(String(localized: "키체인에서 접속 코드를 읽지 못했습니다. 다시 읽거나 아래에서 새로 연결해 주세요."))
                Button("다시 읽기") { store.restoreSavedCredentials() }.ceSecondaryButton()
            }
        }
    }

    private var connectionFailure: some View {
        ConnectionRecoveryNotice(rawError: store.rawErrorMessage ?? store.connectionIssue)
    }

    @ViewBuilder private var manualFields: some View {
        @Bindable var store = store
                SetupField(String(localized: "서버 주소"), hint: endpointHint) {
                    TextField("서버 주소", text: $store.endpoint, prompt: Text(isMac ? "http://127.0.0.1:7878" : "https://your-mac.tailnet.ts.net"))
                        .labelsHidden()
                        .font(SetupFont.input)
                        .focused($focus, equals: .endpoint)
                        .onSubmit { focus = .code }
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .textContentType(.URL)
                        #endif
                        .ceField(focused: focus == .endpoint)
                }
                SetupField(String(localized: "접속 코드")) {
                    HStack(spacing: 6) {
                        // web .t-code: the code itself in the code face; the placeholder stays in the text face.
                        Group {
                            if revealCode {
                                TextField("접속 코드", text: $store.accessCode, prompt: Text("서버 컴퓨터의 접속 코드").font(SetupFont.input))
                            } else {
                                SecureField("접속 코드", text: $store.accessCode, prompt: Text("서버 컴퓨터의 접속 코드").font(SetupFont.input))
                            }
                        }
                        .labelsHidden()
                        .font(store.accessCode.isEmpty ? SetupFont.input : SetupFont.codeInput)
                        .focused($focus, equals: .code)
                        .onSubmit { connect() }
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        Button { revealCode.toggle() } label: {
                            Image(systemName: revealCode ? "eye.slash" : "eye")
                                .font(.ceSystem(size: 13, weight: .medium))
                                .frame(width: 28, height: 24)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .foregroundStyle(CE.ink2)
                        .help(revealCode ? "접속 코드 숨기기" : "접속 코드 보기")
                        .accessibilityLabel(revealCode ? "접속 코드 숨기기" : "접속 코드 보기")
                    }
                    .ceField(focused: focus == .code)
                }
                if codeHasNonASCII {
                    SetupError(String(localized: "접속 코드는 영문·숫자로 되어 있습니다. 한글 입력 상태인지 확인해 주세요."))
                } else if let connectionError {
                    SetupError(connectionError)
                }
                // web .su-submit: .gbtn--primary .gbtn--l, 52 tall, full width.
                Button { connect() } label: {
                    HStack(spacing: 7) {
                        if connecting { ProgressView().controlSize(.small).tint(CE.onAccent) }
                        Text(connecting ? "연결하는 중" : "연결하기")
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, isMac ? 0 : 5)
                }
                .ceProminentButton()
                .controlSize(.large)
                .disabled(!canConnect)
                .padding(.top, 4)
    }

    private var orDivider: some View {
        HStack(spacing: 10) {
            Rectangle().fill(CE.line).frame(height: 1)
            Text("또는").font(CEFont.meta).foregroundStyle(CE.ink3)
            Rectangle().fill(CE.line).frame(height: 1)
        }
        .padding(.vertical, 2)
        .accessibilityHidden(true)
    }

    #if os(macOS)
    private var localStart: some View {
        VStack(spacing: 8) {
            Button { startLocal() } label: {
                HStack(spacing: 7) {
                    if localHost.isStarting {
                        ProgressView().controlSize(.small)
                    } else {
                        Image(systemName: "desktopcomputer").font(.ceSystem(size: 14, weight: .semibold))
                    }
                    Text(localHost.isStarting ? "준비하는 중" : "이 Mac에서 시작")
                }
                .frame(maxWidth: .infinity)
            }
            .ceProminentButton()
            .keyboardShortcut(.defaultAction)
            .controlSize(.large)
            .disabled(localHost.isStarting || connecting)
            Text(localHost.isStarting && !localHost.statusText.isEmpty ? localHost.statusText : String(localized: "이 Mac의 서버를 찾아 바로 연결합니다. 없으면 새로 준비합니다."))
                .font(SetupFont.hint).foregroundStyle(CE.ink2)
                .lineSpacing(SetupFont.hintLeading)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .fixedSize(horizontal: false, vertical: true)
            if let localStartError { SetupError(localStartError) }
        }
    }

    /// Same flow as before the redesign: explicit start, then connect with the local config's code.
    private func startLocal() {
        Task {
            localStartError = nil
            do {
                let connection = try await localHost.start()
                store.endpoint = connection.url.absoluteString
                store.accessCode = connection.accessCode
                await store.connect()
            } catch { localStartError = friendlyLoadError(error, what: "이 Mac의 연결", verb: "준비하지") }
        }
    }
    #endif

    /// Web `.su-foot`: where the code comes from, with the command as a chip so it never breaks in half.
    private var foot: some View {
        VStack(spacing: 8) {
            Text("주소와 접속 코드는 서버 컴퓨터에서 확인합니다.")
                .font(SetupFont.hint).foregroundStyle(CE.ink2)
                .lineSpacing(SetupFont.hintLeading)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            Button { copyAccessCommand() } label: {
                HStack(spacing: 7) {
                    Image(systemName: "terminal").font(.ceSystem(size: 10.5, weight: .semibold)).foregroundStyle(CE.ink2)
                    Text(accessCommand).font(SetupFont.code).foregroundStyle(CE.ink).lineLimit(1)
                        .truncationMode(.middle)
                    Text(copiedCommand ? "복사함" : "복사").font(CEFont.meta.weight(.semibold))
                        .foregroundStyle(copiedCommand ? CE.success : CE.accent)
                        .fixedSize()
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 30)
                .background(CE.wash.opacity(0.08), in: CECapsule())
                .overlay { CECapsule().strokeBorder(CE.setupRim(CE.line)) }
                .frame(minHeight: isMac ? nil : 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(CopyChipStyle())
            // The short command never breaks or shortens. The app's own path is long: it may shorten in the middle
            // to fit the card, and the copy is always the whole command.
            .fixedSize(horizontal: !ServerAccessCommand.isLong(accessCommand), vertical: true)
            .help(ServerAccessCommand.isLong(accessCommand)
                  ? "\(accessCommand)\n서버 컴퓨터의 터미널에서 실행하면 주소와 접속 코드를 보여 줍니다"
                  : "서버 컴퓨터의 터미널에서 실행하면 주소와 접속 코드를 보여 줍니다")
            .accessibilityLabel(ServerAccessCommand.isLong(accessCommand)
                                ? (copiedCommand ? "접속 코드 확인 명령 복사함" : "접속 코드 확인 명령 복사")
                                : (copiedCommand ? "iamceo open 명령 복사함" : "iamceo open 명령 복사"))
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 4)
    }

    private func copyAccessCommand() {
        setupCopy(accessCommand)
        copiedCommand = true
        copyTick += 1
        let tick = copyTick
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(1.6))
            if copyTick == tick { copiedCommand = false }
        }
    }

    private func connect() {
        guard canConnect else { return }
        Task { await store.connect() }
    }

    /// The server's 401 text says nothing about what to do next.
    private func friendlyConnectionError(_ raw: String) -> String {
        if raw == "인증이 필요합니다" || ServerErrorText.matches(raw, code: "unauthorized") {
            // The chip under the card carries the exact command (the app's own path for an app install).
            return ServerAccessCommand.isLong(accessCommand)
                ? String(localized: "접속 코드가 맞지 않거나 바뀌었습니다. 서버 컴퓨터의 터미널에서 아래 명령으로 확인해 다시 넣어 주세요.")
                : String(localized: "접속 코드가 맞지 않거나 바뀌었습니다. 서버 컴퓨터에서 iamceo\u{00A0}open 으로 확인해 다시 넣어 주세요.")
        }
        return ConnectionRecovery.reason(raw)
    }
}

// MARK: - Settings (macOS Settings window / iOS sheet)

/// The four parts of settings. Mac: a sidebar inside the settings window; iPhone: a list that pushes each part.
private enum SettingsSection: String, CaseIterable, Identifiable, Hashable {
    case general, ai, notifications
    #if os(iOS)
    /// 0.3.4: 위젯과 실시간 표시(iPhone 에만 있다).
    case widgets
    #endif
    case connection
    var id: String { rawValue }
    var title: String {
        switch self {
        case .general: String(localized: "일반")
        case .ai: String(localized: "AI 모델")
        case .notifications: String(localized: "settings.tab.notifications", defaultValue: "알림")
        #if os(iOS)
        case .widgets: String(localized: "위젯과 잠금화면")
        #endif
        case .connection: String(localized: "settings.tab.connection", defaultValue: "연결")
        }
    }
    /// 서버 설정을 보이는 묶음인가(연결 전에는 빈 안내).
    var needsServer: Bool {
        #if os(iOS)
        self != .connection && self != .widgets
        #else
        self != .connection
        #endif
    }
    var icon: String {
        switch self {
        case .general: "gearshape"
        case .ai: "cpu"
        case .notifications: "bell"
        #if os(iOS)
        case .widgets: "rectangle.on.rectangle"
        #endif
        case .connection: "network"
        }
    }
}

struct SettingsView: View {
    /// What the server does at this percentage: the bar on 팀 marks it, and a member past it is compacted by the
    /// server before its next piece of work (orchestrator `autoCompact`).
    static let compactAtHint = String(localized: "모델 전체 창 대비 비율이며(1M 창에서 40은 40만 토큰), 넘은 팀장은 하던 일이 끝나 쉴 때 압축합니다.")
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts
    @Environment(\.dismiss) private var dismiss
    /// What the screen edits. `base` is the server value the edits are measured against.
    @State private var draft = Settings()
    @State private var base = Settings()
    @State private var loaded = false
    /// Ranks switched to "직접 입력"; kept apart so an emptied field stays open (web `custom`).
    @State private var customRanks: Set<String> = []
    @State private var saveError: String?
    @State private var savedNotice = false
    /// 방금 저장한 것에 모델·생각 깊이가 들어 있었는가(팀장 세션이 다시 열린다).
    @State private var savedRanks = false
    @State private var noticeTask: Task<Void, Never>?
    @State private var busy: Busy?
    @State private var syncError: String?
    @State private var runtimeError: String?
    @State private var confirmLeave = false
    @State private var confirmDiscard = false
    @State private var editedNamespace = ""
    @State private var macAlerts = false
    @State private var baseMacAlerts = false
    @State private var savingLocal = false
    @State private var highlightRuntime = false
    /// B3·D8: the runtime check list and the diagnostics file of the connected server.
    @State private var doctor = DoctorPanel()
    /// 0.2.11: 점검표의 CLI 줄에 붙는 새 판·업데이트(CLIUpdateModels.swift).
    @State private var cliUpdates = CLIUpdatesPanel()
    #if os(macOS)
    @State private var settingsWindow: NSWindow?
    #endif

    /// Call before opening Settings; also works when its Mac window is already open.
    static func showRuntime() { SettingsNavigation.shared.requestRuntime() }
    /// The number field being typed in (its well gets the focus ring).
    @FocusState private var numberFocus: String?
    #if os(macOS)
    @State private var section: SettingsSection = SettingsView.launchSection ?? .general
    #else
    @State private var path: [SettingsSection] = SettingsView.launchSection.map { [$0] } ?? []
    #endif

    private enum Busy { case sync, runtime }

    /// The same three choices the first-run sheet offers (`PermissionModeChoice`).
    private typealias PermissionChoice = PermissionModeChoice
    private static let permissionChoices = PermissionModeChoice.settings

    private struct RankRow: Identifiable {
        let key: String
        let title: String
        let scope: String
        let cli: RankSettingsCLI
        var id: String { "\(cli.rawValue).\(key)" }
        /// Codex·Gemini 서브에이전트는 effort 를 따로 받지 않는다(Gemini 는 단계에 묶여 있다).
        var showsEffort: Bool {
            switch cli {
            case .claude: true
            case .codex, .gemini: key != "staff"
            }
        }
        /// 이 줄에서 모델 대신 고르는 단계(Gemini 서브에이전트). nil 이면 모델 목록이다.
        var tiers: [String]? { key == "staff" ? cli.subagentTiers : nil }
    }
    private static let rankRows = RankSettingsCLI.allCases.flatMap { cli in [
        RankRow(key: "manager", title: String(localized: "총괄"), scope: String(localized: "본사 AI도 같음"), cli: cli),
        RankRow(key: "lead", title: String(localized: "팀장"), scope: String(localized: "총괄이 일을 맡기는 팀원"), cli: cli),
        RankRow(key: "staff", title: String(localized: "서브에이전트"),
                scope: cli.subagentTiers == nil ? String(localized: "팀장이 나눠 맡기는 일") : String(localized: "팀장이 나눠 맡기는 일의 단계 · 실제 모델은 Antigravity가 정함"), cli: cli)
    ].filter { cli.editableRanks.contains($0.key) } }
    /// 직급 설정을 보일 CLI. Gemini 는 서버가 알고(모델 목록에 gemini) 설정에 그 직급표가 실려 올 때만 보인다(0.2.9 까지의 서버에는 없다).
    private var rankCLIs: [RankSettingsCLI] { store.offeredCLIs.filter { $0 != .gemini || draft.geminiRanks != nil } }
    /// 화면에 보이는 직급 줄. 보이지 않는 줄(이 서버가 모르는 CLI)은 저장을 막지 않는다.
    private var shownRankRows: [RankRow] { let shown = rankCLIs; return Self.rankRows.filter { shown.contains($0.cli) } }
    private static let tidyChoices = [0, 3, 6, 12, 24]
    /// B1: languages the lead and staff can write to the owner in (server `Settings.reportLanguage`).
    static let reportLanguages = ["ko", "en"]
    static let reportLanguageHint = String(localized: "총괄·팀장이 보고·결재 카드·할 일을 쓰는 언어입니다. 새 세션부터 적용됩니다.")
    /// Each language in its own name, so a reader of either language finds theirs.
    static func reportLanguageLabel(_ code: String) -> String { code == "ko" ? "한국어" : code == "en" ? "English" : code }
    /// Mac rank rows: the model and effort columns (the group caption lines up with them).
    private static let modelWidth: CGFloat = 176
    private static let effortWidth: CGFloat = 116

    /// Review hook for the read-only sample workspace (DEBUG): `--settings-section general|ai|notifications|connection`
    /// opens that part of settings (screenshots of each part).
    private static var launchSection: SettingsSection? {
        #if DEBUG
        guard LaunchOptions.demo, let raw = LaunchOptions.value(after: "--settings-section") else { return nil }
        return SettingsSection(rawValue: raw)
        #else
        return nil
        #endif
    }

    // MARK: State

    private var editable: Bool { store.canWrite && store.bootstrap != nil }
    private var saving: Bool { savingLocal || store.pendingActions.contains("settings") }
    /// A rank switched to "직접 입력" with nothing typed yet counts as an unsaved (and invalid) change, as on the web.
    private var pendingEmptyCustom: Bool { shownRankRows.contains { customRanks.contains($0.id) && model(of: $0).isEmpty } }
    private var isDirty: Bool { loaded && (Self.signature(draft) != Self.signature(base) || pendingEmptyCustom || macAlerts != baseMacAlerts) }
    private var firstModelError: String? { shownRankRows.lazy.compactMap { modelError(for: $0) }.first }
    private var canSave: Bool { editable && isDirty && firstModelError == nil && !saving && store.settingsConflict == nil }
    private var serverSignature: String { store.bootstrap.map { Self.signature($0.settings) } ?? "" }

    /// Which part holds unsaved edits (the dot on its sidebar item / list row). Together they cover `signature`.
    private func hasEdits(in section: SettingsSection) -> Bool {
        guard loaded else { return false }
        switch section {
        case .general: return Self.generalEdited(draft, base)
        case .ai: return RankSettingsEditing.signature(draft) != RankSettingsEditing.signature(base) || pendingEmptyCustom
        case .notifications: return draft.notifyMac != base.notifyMac || draft.notifyCliUpdates != base.notifyCliUpdates || macAlerts != baseMacAlerts
        #if os(iOS)
        case .widgets: return false
        #endif
        case .connection: return false
        }
    }

    private var lockNotice: (title: String, detail: String)? {
        if store.connectionStatus != .connected { return (String(localized: "서버에 연결되지 않았습니다"), String(localized: "보이는 값은 마지막 동기화 기준이며 지금은 바꿀 수 없습니다.")) }
        return nil
    }

    var body: some View {
        #if os(macOS)
        @Bindable var router = router
        #endif
        return container
            .projectManagementSheets()
            .task { await store.refreshModels() }
            .onAppear {
                editedNamespace = store.writeNamespace; syncFromStore()
                #if os(macOS)
                macAlerts = MacNotificationService.shared.enabled; baseMacAlerts = macAlerts
                #endif
                if SettingsNavigation.shared.pendingRuntime { revealRuntime() }
                #if os(macOS)
                if store.bootstrap == nil, !store.isDemo, Self.launchSection == nil { section = .connection }
                #endif
                #if DEBUG
                // Review hook (sample only, never saved): `--settings-dirty` makes two unsaved edits, one of them invalid,
                // so the save bar and the section dots can be screenshotted.
                if store.isDemo, loaded, LaunchOptions.arguments.contains("--settings-dirty"), let lead = Self.rankRows.first(where: { $0.cli == .claude && $0.key == "lead" }) {
                    draft.maxConcurrentTurns += 1
                    customRanks.insert(lead.id)
                    setModel("opus 1m", for: lead)
                }
                #endif
            }
            .onChange(of: SettingsNavigation.shared.revision) { _, _ in revealRuntime() }
            .onChange(of: serverSignature) { _, _ in syncFromStore() }
            .onChange(of: Self.signature(draft)) { _, _ in
                saveError = nil
                if loaded { store.setSettingsDraft(draft) }
            }
            .onChange(of: store.writeNamespace) { _, namespace in
                editedNamespace = namespace; loaded = false; customRanks = []; saveError = nil; syncFromStore()
            }
            #if os(macOS)
            .sheet(isPresented: $router.showPairing) { MacPairingSheet() }
            .background(SettingsCloseGuard(dirty: isDirty, saving: saving, onWindow: { settingsWindow = $0 }, onClose: { confirmDiscard = true }))
            #endif
            .confirmationDialog("저장하지 않은 변경이 있습니다", isPresented: $confirmDiscard, titleVisibility: .visible) {
                Button("저장하고 닫기") { Task { await saveAndClose() } }.disabled(!canSave)
                Button("버리고 닫기", role: .destructive) { revert(); finishClosing() }.disabled(saving)
                Button("취소", role: .cancel) {}
            }
    }

    // MARK: Frame

    #if os(macOS)
    /// System Settings: the four parts in a sidebar, the chosen part on the right, the save bar pinned under it.
    private var container: some View {
        HStack(spacing: 0) {
            sidebar
            page(section)
                .id(section)
                .ceBar(.bottom) { saveBarHost }
        }
        .frame(width: 780, height: 700)
        .background { AmbientBackground() }
        .navigationTitle(section.title)
    }

    private var sidebar: some View {
        VStack(alignment: .leading, spacing: 3) {
            ForEach(SettingsSection.allCases) { item in sidebarItem(item) }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10).padding(.top, 12).padding(.bottom, 12)
        .frame(width: 196)
        .frame(maxHeight: .infinity, alignment: .top)
        .background {
            (CE.isStandard ? Color.black.opacity(0.24) : CE.palette.sidebar)
                .overlay(alignment: .trailing) { Rectangle().fill(CE.line).frame(width: CE.borderWidth) }
                .ignoresSafeArea()
        }
    }

    private func sidebarItem(_ item: SettingsSection) -> some View {
        let selected = section == item
        let dirty = hasEdits(in: item)
        // web .pj--foot: 40 tall, 14/500, radius 13, padding 7/12.
        return Button { section = item } label: {
            HStack(spacing: 10) {
                sectionIcon(item, size: 24)
                Text(item.title).font(.ceSystem(size: 14, weight: selected ? .semibold : .medium))
                    .foregroundStyle(selected ? CE.ink : CE.ink2).lineLimit(1)
                Spacer(minLength: 4)
                if dirty { unsavedDot(item) }
            }
            .padding(.horizontal, 10)
            .frame(height: 40)
        }
        .buttonStyle(SettingsNavStyle(selected: selected))
        .accessibilityLabel(dirty ? "\(item.title), \(unsavedLabel(item))" : item.title)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
    #else
    /// iPhone: the four parts as a list; each pushes its page. The save bar stays pinned under every page.
    private var container: some View {
        NavigationStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    notices
                    SettingsGroup {
                        ForEach(Array(SettingsSection.allCases.enumerated()), id: \.element) { index, item in
                            if index > 0 { RowDivider(inset: 40) }
                            NavigationLink(value: item) { sectionLink(item) }
                                .buttonStyle(.plain)
                        }
                    }
                }
                .padding(16)
            }
            .scrollBounceBehavior(.basedOnSize)
            .background { AmbientBackground() }
            .navigationTitle("설정")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { phoneSettingsActions }
            .navigationDestination(for: SettingsSection.self) { item in
                page(item)
                    .background { AmbientBackground() }
                    .navigationTitle(item.title)
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { phoneSettingsActions }
            }
        }
        .ceBar(.bottom) { saveBarHost }
        .interactiveDismissDisabled(isDirty)
    }

    @ToolbarContentBuilder private var phoneSettingsActions: some ToolbarContent {
        ToolbarItem(placement: .cancellationAction) { Button("취소") { close() }.disabled(saving) }
        ToolbarItem(placement: .confirmationAction) {
            Button("저장") { Task { await saveAndClose() } }.disabled(isDirty && !canSave || saving)
        }
    }

    private func sectionLink(_ item: SettingsSection) -> some View {
        let dirty = hasEdits(in: item)
        return HStack(spacing: 12) {
            sectionIcon(item, size: 28)
            VStack(alignment: .leading, spacing: 3) {
                Text(item.title).font(SetupFont.row).foregroundStyle(CE.ink)
                Text(summary(item)).font(SetupFont.hint).foregroundStyle(CE.ink2).lineLimit(1)
            }
            Spacer(minLength: 8)
            if dirty { unsavedDot(item) }
            Image(systemName: "chevron.right").font(.ceSystem(size: 12, weight: .semibold)).foregroundStyle(CE.ink3)
        }
        .padding(.vertical, 10)
        .frame(minHeight: 56)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(dirty ? unsavedLabel(item) : "")
    }

    /// One line under each part on the iPhone list: its current value at a glance (nothing made up before the first load).
    private func summary(_ item: SettingsSection) -> String {
        if item.needsServer && !loaded { return String(localized: "연결 후 표시") }
        switch item {
        case .general:
            return String(localized: "\(permissionChoice.title) · 동시 실행 \(draft.maxConcurrentTurns)개")
        case .ai:
            func name(_ rank: String) -> String {
                let value = settingsTrim(draft.rankConfig(rank, cli: .claude)?.model ?? "")
                return value.isEmpty ? String(localized: "기본값") : value
            }
            return String(localized: "총괄 \(name("manager")) · 팀장 \(name("lead"))")
        case .notifications:
            var parts = ["Mac \(draft.notifyMac ? String(localized: "켬") : String(localized: "끔"))"]
            if let service = store.pushNotifications {
                // The same rule as the switch on the 알림 page. This phone's own state comes first.
                let on = PhonePushSwitch.isOn(service.state, device: store.pushSettings.device(id: service.installationID))
                parts.insert("iPhone \(on ? String(localized: "켬") : String(localized: "끔"))", at: 0)
            }
            return parts.joined(separator: " · ")
        case .widgets:
            return store.glance?.isLive == true ? String(localized: "실시간 표시 켬") : String(localized: "CPU·메모리·저장공간·작업 상태·AI 한도")
        case .connection:
            return connectionSummary().text
        }
    }
    #endif

    private func sectionIcon(_ item: SettingsSection, size: CGFloat) -> some View {
        let tile = RoundedRectangle(cornerRadius: size * 0.3, style: .continuous)
        // 깔끔: 타일 없이 선 아이콘만.
        return Image(systemName: item.icon)
            .font(.ceSystem(size: size * (CE.borderless ? 0.64 : 0.46), weight: CE.borderless ? .regular : .semibold))
            .foregroundStyle(CE.accent)
            .frame(width: size, height: size)
            .background(CE.borderless ? .clear : CE.violet.opacity(0.16), in: tile)
            .overlay { if !CE.borderless { tile.strokeBorder(CE.violet.opacity(0.3)) } }
            .accessibilityHidden(true)
    }

    /// Unsaved edits in that part; red when one of them cannot be saved as is.
    private func unsavedDot(_ item: SettingsSection) -> some View {
        let invalid = hasInvalidEdit(item)
        return Circle().fill(invalid ? CE.danger : CE.accent).frame(width: 7, height: 7)
            .shadow(color: CE.setupRim((invalid ? CE.danger : CE.violet).opacity(0.7)), radius: 4)
            .help(invalid ? "고쳐야 저장할 수 있는 변경이 있습니다" : "저장하지 않은 변경이 있습니다")
            .accessibilityHidden(true)
    }

    private func hasInvalidEdit(_ item: SettingsSection) -> Bool { item == .ai && firstModelError != nil }

    /// What the dot says to VoiceOver.
    private func unsavedLabel(_ item: SettingsSection) -> String {
        hasInvalidEdit(item) ? String(localized: "고쳐야 저장할 수 있는 변경 있음") : String(localized: "저장하지 않은 변경 있음")
    }

    /// One part of settings, scrolling under the save bar.
    private func page(_ item: SettingsSection) -> some View {
        ScrollViewReader { scroll in
          ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                notices
                sectionContent(item)
            }
            .padding(.horizontal, isMac ? 24 : 16)
            .padding(.top, isMac ? 20 : 12)
            .padding(.bottom, isMac ? 28 : 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .task(id: "\(SettingsNavigation.shared.revision):\(highlightRuntime)") {
            guard highlightRuntime, item == .ai else { return }
            await Task.yield()
            // The groups above (accounts) load after the screen opens and push the checklist down: scroll again as they arrive
            // (11-25 smoke: one scroll landed below the new-version rows).
            for wait in [0, 250, 350, 600] {
                if wait > 0 { try? await Task.sleep(for: .milliseconds(wait)) }
                guard !Task.isCancelled, highlightRuntime else { return }
                scroll.scrollTo("runtime", anchor: .top)
            }
        }
        #if os(iOS)
        .scrollDismissesKeyboard(.interactively)
        #endif
        }
    }

    /// Read-only and conflict notices, at the top of every part.
    @ViewBuilder private var notices: some View {
        if store.bootstrap != nil {
            if let lockNotice {
                InlineNotice(tone: .attention, icon: "wifi.slash", title: lockNotice.title, detail: lockNotice.detail)
            }
            if store.settingsConflict != nil {
                VStack(alignment: .leading, spacing: 8) {
                    InlineNotice(title: String(localized: "다른 기기에서 설정이 바뀌었습니다"), detail: String(localized: "적은 내용은 남아 있습니다. 새 설정을 확인한 뒤 저장해 주세요."))
                    HStack(spacing: 8) {
                        Button("새 설정 불러오기") { revert() }.ceSecondaryButton().controlSize(.small)
                        Button("내 변경 다시 검토") { reviewChanges() }.ceSecondaryButton().controlSize(.small)
                    }.disabled(saving)
                }
            }
        }
    }

    @ViewBuilder private func sectionContent(_ item: SettingsSection) -> some View {
        if store.bootstrap == nil && item.needsServer {
            // W(0.2.5, 리뷰 lang-1): 앱 화면 언어는 이 기기의 설정이라 연결 전에도 바꾼다(서버 설정은 연결한 뒤에).
            if item == .general { appLanguageGroup }
            // web .empty: 16/600 title, 14 ink-2 line, generous room; no tile, the page itself is the surface.
            EmptyTile(icon: "wifi.slash", title: String(localized: "서버에 연결하면 볼 수 있습니다"),
                      detail: isMac ? String(localized: "메인 창에서 서버에 연결하세요.") : String(localized: "서버에 연결하면 설정을 볼 수 있습니다."), framed: false)
                .padding(.vertical, 16)
        } else {
            switch item {
            case .general: generalSection
            case .ai: aiSection
            case .notifications: notificationsSection
            #if os(iOS)
            case .widgets: WidgetSettingsView()
            #endif
            case .connection: connectionSection
            }
        }
        if item == .general {
            SettingsGroup {
                Link("개인정보 처리방침", destination: URL(string: "https://github.com/yehsung/IAMCEO/blob/main/PRIVACY.md")!)
                    .font(CEFont.meta).foregroundStyle(CE.ink3)
                    .padding(.vertical, 12)
                    .frame(maxWidth: .infinity, minHeight: isMac ? 56 : 52, alignment: .leading)
            }
        }
    }

    // MARK: 일반

    private var permissionChoice: PermissionChoice {
        Self.permissionChoices.first { $0.id == draft.permissionMode }
            ?? PermissionChoice(id: draft.permissionMode, title: draft.permissionMode, detail: "")
    }

    private var generalSection: some View {
        VStack(alignment: .leading, spacing: 22) {
            // W(0.2.5): 이 기기의 앱 화면 언어. 서버 설정이 아니라 연결 없이도, 샘플에서도 바꾼다.
            appLanguageGroup
            SettingsGroup(String(localized: "운영"), footnote: String(localized: "세션은 샌드박스 없이 실행됩니다. 권한은 새 세션부터 적용됩니다.")) {
                // web .st-perms: three explained choices, the server default marked 기본.
                SettingsRow(String(localized: "권한"), stacked: true) {
                    SettingsChoiceTiles(options: permissionOptions, selection: draft.permissionMode, label: String(localized: "권한")) { draft.permissionMode = $0 }
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "동시 실행"), hint: String(localized: "넘치면 차례를 기다립니다"), hintBelowOnPhone: true) {
                    numberControl(String(localized: "동시 실행"), unit: String(localized: "개"), value: $draft.maxConcurrentTurns, range: 1...64)
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "팀장 수 경보"), hint: String(localized: "넘으면 총괄에게 잠재울 후보를 알립니다"), hintBelowOnPhone: true) {
                    numberControl(String(localized: "팀장 수 경보"), unit: String(localized: "명"), value: $draft.maxAwakeWorkers, range: 1...256)
                }
                RowDivider(inset: 0)
                if let hours = draft.idleSleepHours {
                    SettingsRow(String(localized: "쉬는 팀장 재우기"), hint: String(localized: "메모리를 비웁니다. 일을 맡기면 대화를 이어서 엽니다"), hintBelowOnPhone: true) { idleSleepMenu(hours) }
                    RowDivider(inset: 0)
                }
                SettingsRow(String(localized: "문맥 기준"), hint: Self.compactAtHint, hintBelowOnPhone: true) {
                    numberControl(String(localized: "문맥 기준"), unit: "%", value: $draft.compactAtPct, range: 1...100, step: 5)
                }
                RowDivider(inset: 0)
                SettingsRow(String(localized: "판 정리 주기"), hint: String(localized: "총괄이 쉬고 바뀐 게 있을 때만 판을 맞춥니다"), hintBelowOnPhone: true) { tidyMenu }
                // B1: only on a server that reports the setting; an older server would refuse the key.
                if showsReportLanguage {
                    RowDivider(inset: 0)
                    SettingsRow(String(localized: "보고 언어"), hint: Self.reportLanguageHint, hintBelowOnPhone: true) { reportLanguageMenu }
                }
            }
            .disabled(!editable || saving)
            SettingsProjectsGroup(editable: editable)
        }
    }

    /// The three known modes, plus a mode the server holds that this app does not know (shown, not replaced).
    private var permissionOptions: [SettingsChoiceTiles.Option] {
        var options = Self.permissionChoices.map { SettingsChoiceTiles.Option(id: $0.id, title: $0.title, detail: $0.detail, badge: $0.badge) }
        if !Self.permissionChoices.contains(where: { $0.id == draft.permissionMode }) {
            options.append(SettingsChoiceTiles.Option(id: draft.permissionMode, title: draft.permissionMode, detail: String(localized: "서버에 저장된 값입니다")))
        }
        return options
    }

    private func idleSleepMenu(_ current: Int) -> some View {
        SetupMenu(Self.idleSleepLabel(current), compact: true, label: String(localized: "쉬는 팀장 재우기")) {
            ForEach(Array(Set([0, 12, 24, 72, 168, base.idleSleepHours ?? 24, current])).sorted(), id: \.self) { hours in
                Toggle(Self.idleSleepLabel(hours), isOn: menuCheck(current == hours) { draft.idleSleepHours = hours })
            }
        }
        .frame(width: isMac ? 120 : 128)
    }
    static func idleSleepLabel(_ hours: Int) -> String {
        hours == 0 ? String(localized: "끔") : hours % 24 == 0 ? String(localized: "\(hours / 24)일 뒤") : String(localized: "\(hours)시간 뒤")
    }

    private var tidyMenu: some View {
        let current = Int(draft.boardTidyHours.rounded())
        return SetupMenu(tidyLabel(current), compact: true, label: String(localized: "판 정리 주기")) {
            ForEach(tidyOptions, id: \.self) { hours in
                Toggle(tidyLabel(hours), isOn: menuCheck(current == hours) { draft.boardTidyHours = Double(hours) })
            }
        }
        .frame(width: isMac ? 120 : 128)
    }

    /// Fixed choices plus any custom value the server holds, so it is shown instead of silently replaced.
    private var tidyOptions: [Int] {
        Array(Set(Self.tidyChoices + [Int(base.boardTidyHours.rounded()), Int(draft.boardTidyHours.rounded())])).sorted()
    }

    private func tidyLabel(_ hours: Int) -> String { hours == 0 ? String(localized: "끔") : hours == 24 ? String(localized: "매일") : String(localized: "\(hours)시간") }

    /// B1: shown when the server reports the value (older servers send nothing), and in the sample.
    private var showsReportLanguage: Bool { base.reportLanguage != nil }

    private var reportLanguageMenu: some View {
        let current = draft.reportLanguage ?? "ko"
        // A value the server holds that this app does not know is shown, not silently replaced.
        let options = Self.reportLanguages + (Self.reportLanguages.contains(current) ? [] : [current])
        return SetupMenu(Self.reportLanguageLabel(current), compact: true, label: String(localized: "보고 언어")) {
            ForEach(options, id: \.self) { code in
                Toggle(Self.reportLanguageLabel(code), isOn: menuCheck(current == code) { draft.reportLanguage = code })
            }
        }
        .frame(width: isMac ? 120 : 128)
    }

    /// A typed number with its unit and a stepper, at the right of a row.
    private func numberControl(_ title: String, unit: String, value: Binding<Int>, range: ClosedRange<Int>, step: Int = 1) -> some View {
        let clamped = Binding<Int>(get: { value.wrappedValue }, set: { value.wrappedValue = min(max($0, range.lowerBound), range.upperBound) })
        // web .st-number: 15 tabular digits in an input well, unit 14 ink-2. Wide enough for three digits (up to 256).
        return HStack(spacing: 8) {
            TextField(title, value: clamped, format: .number)
                .labelsHidden()
                .font(SetupFont.input)
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                #if os(iOS)
                .keyboardType(.numberPad)
                #endif
                .focused($numberFocus, equals: title)
                .onSubmit { Task { await save() } }
                .frame(width: isMac ? 34 : 38)
                .settingsWell(focused: numberFocus == title)
            Text(unit).font(SetupFont.value).foregroundStyle(CE.ink2)
                .frame(minWidth: 16, alignment: .leading)
            Stepper(title, value: clamped, in: range, step: step).labelsHidden()
        }
        .fixedSize()
    }

    // MARK: AI 모델

    private var aiSection: some View {
        VStack(alignment: .leading, spacing: 22) {
            // 0.2.8: 이 Mac 의 CLI 가 쓰는 계정과 로그인(Views/CLIAccountsView.swift). 대표가 손을 대는 묶음이라 점검표보다 위. 옛 서버면 그리지 않는다.
            CLIAccountsGroup()
            runtimeGroup
                .id("runtime")
                .overlay { 
                    if highlightRuntime {
                        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
                        // 깔끔: 테두리 대신 잠깐 옅은 파랑을 덮는다.
                        if CE.borderless { shape.fill(CE.live.opacity(0.08)).allowsHitTesting(false) }
                        else { RoundedRectangle(cornerRadius: CERadius.control).stroke(CE.accent, lineWidth: 2) }
                    }
                 }
            ForEach(rankCLIs, id: \.self) { cli in
                rankGroup(cli).disabled(!editable || saving)
            }
            // T(F6): 팀원·프로젝트·날짜별 사용량(Views/UsageView.swift). 옛 서버면 그리지 않는다.
            UsageGroup()
        }
    }

    /// B3: the server's check list (GET /api/doctor), one row per item with how to fix it. An older server does not
    /// know the list; then the three rows from /api/runtime stay as they were.
    private var runtimeGroup: some View {
        let runtime = store.runtime
        let report = store.isDemo ? nil : doctor.report.flatMap { $0.checks.isEmpty ? nil : $0 }
        // 각주가 'Claude Code를 설치하고…'라 Claude Code·Codex 줄만 본다. 다른 CLI(Gemini)는 깔려 있을 때만 줄이 오고, 없어도 준비가 덜 된 것이 아니다.
        let needsSetup = runtime != nil && (runtime?.core.available != true || ["claude", "codex"].contains { runtime?.providers[$0]?.installed == false })
        let footnote: String = store.isDemo ? String(localized: "샘플에는 연결된 실행 환경이 없습니다.")
            : report != nil ? String(localized: "\(store.serverIsThisMac ? String(localized: "이 Mac") : String(localized: "연결된 Mac"))의 서버가 확인한 결과입니다. 로그인은 CLI가 남긴 기록으로 봅니다.")
            : needsSetup ? String(localized: "Claude Code를 설치하고 로그인한 뒤 다시 확인하세요. 실행 엔진이 없으면 IAMCEO 앱을 다시 설치하세요.")
            : String(localized: "로그인은 세션을 열 때 확인합니다.")
        return VStack(alignment: .leading, spacing: 10) {
            SettingsGroup(String(localized: "실행 환경"), footnote: footnote, footnoteTone: report == nil && needsSetup && !store.isDemo ? CE.attention : CE.ink2, accessory: {
                if !store.isDemo {
                    SettingsRefreshButton(label: String(localized: "실행 환경 다시 확인"), busy: busy == .runtime || doctor.loading) { Task { await refresh(.runtime) } }
                        .disabled(store.connectionStatus != .connected || store.isLoading || busy != nil)
                }
            }) {
                if let report {
                    ForEach(Array(report.checks.enumerated()), id: \.element.id) { index, check in
                        if index > 0 { RowDivider(inset: 0) }
                        DoctorCheckRow(check: check) {
                            if let info = cliUpdate(for: check.id) { CLIUpdateLine(info: info, panel: cliUpdates) }
                            // 0.2.13: 개발 도구 줄의 되돌리기·서비스 PATH 에 더하기(DoctorActionsView.swift). 옛 서버는 actions 가 없다.
                            if !check.actions.isEmpty || doctor.actionNotes[check.id] != nil { DoctorActionsFooter(check: check, panel: doctor) }
                        }
                    }
                } else {
                    SettingsRow(String(localized: "실행 엔진"), hint: runtime?.core.detail, monoHint: true) { DotValue(tone: coreState(runtime).tone, text: coreState(runtime).text) }
                        .help("모든 팀원은 이 실행 엔진(herdr-core) 위에서 일합니다. 팀원마다 Claude Code 또는 Codex를 고릅니다.")
                    RowDivider(inset: 0)
                    SettingsRow("Claude Code") { DotValue(tone: providerState(runtime, "claude").tone, text: providerState(runtime, "claude").text) }
                    RowDivider(inset: 0)
                    SettingsRow("Codex CLI") { DotValue(tone: providerState(runtime, "codex").tone, text: providerState(runtime, "codex").text) }
                    // 서버는 Antigravity CLI 가 깔려 있을 때만 이 줄을 보낸다(점검표가 없는 화면: 샘플).
                    if runtime?.providers["gemini"] != nil {
                        RowDivider(inset: 0)
                        SettingsRow(providerFullName("gemini")) { DotValue(tone: providerState(runtime, "gemini").tone, text: providerState(runtime, "gemini").text) }
                    }
                }
                if showsDiagnostics {
                    RowDivider(inset: 0)
                    diagnosticsRow
                }
            }
            if let runtimeError { SetupError(String(localized: "진단을 읽지 못했습니다. \(runtimeError)")).padding(.horizontal, SetupMetrics.groupInset) }
            else if !store.isDemo, let error = doctor.error { SetupError(String(localized: "점검표를 읽지 못했습니다. \(error)")).padding(.horizontal, SetupMetrics.groupInset) }
        }
        // A new connection reads its own list; coming back to this part keeps the last one while it re-reads.
        .task(id: store.isDemo ? nil : store.api.map { ObjectIdentifier($0) }) {
            guard !store.isDemo else { return }
            cliUpdates.attach(store.api)
            await doctor.attach(store.api)
        }
        // 0.2.11: 서버 스냅샷이 따라잡은 이 기기 값은 버린다. 업데이트가 끝나면(끝·실패) 점검표를 다시 읽는다(판·'새 판' 글이 바뀐다).
        .onChange(of: store.bootstrap?.cliUpdates) { _, updates in cliUpdates.noteServer(updates) }
        .onChange(of: cliUpdateEndings) { _, _ in Task { await doctor.load(store.api) } }
        // 도는 업데이트가 있는 동안은 실시간 소식이 늦어도 진행이 보이게 몇 초마다 읽는다(옛 서버면 읽지 않는다).
        .task(id: cliUpdateActive) {
            guard cliUpdateActive else { return }
            for _ in 0..<600 {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
                await cliUpdates.load(store.api)
                if !cliUpdateActive { return }
            }
        }
    }

    /// 0.2.11: 점검표 id(claude·codex·gemini)의 CLI 새 판 상태. 샘플·옛 서버(칸 없음)는 nil.
    private func cliUpdate(for checkID: String) -> CLIUpdateInfo? {
        guard !store.isDemo, ["claude", "codex", "gemini"].contains(checkID), let updates = store.bootstrap?.cliUpdates else { return nil }
        return cliUpdates.shown(checkID, server: updates)
    }
    private var shownCLIUpdates: [CLIUpdateInfo] {
        ["claude", "codex", "gemini"].compactMap(cliUpdate(for:))
    }
    /// 끝난 업데이트들의 표시. 바뀌면(새로 끝남) 점검표를 다시 읽는다.
    private var cliUpdateEndings: String {
        shownCLIUpdates.compactMap { info in info.run.flatMap { $0.active ? nil : "\($0.id):\($0.phase)" } }.joined(separator: ",")
    }
    private var cliUpdateActive: Bool { shownCLIUpdates.contains { $0.run?.active == true } }

    /// D8: only the Mac app on the server's own Mac makes the file (the server takes the request from this Mac only).
    private var showsDiagnostics: Bool {
        #if os(macOS)
        !store.isDemo && store.serverIsThisMac && store.api != nil && !doctor.unsupported
        #else
        false
        #endif
    }

    private var diagnosticsHint: String {
        if let error = doctor.diagnoseError { return error }
        if let file = doctor.diagnostics { return "\(file.path) · \(file.sizeText)" }
        return String(localized: "문제를 알릴 때 보낼 파일을 만듭니다. 버전·상태·로그 끝부분을 담고, 대화 내용과 접속 코드는 넣지 않습니다.")
    }

    @ViewBuilder private var diagnosticsRow: some View {
        #if os(macOS)
        let file = doctor.diagnostics
        SettingsRow(String(localized: "진단 파일"), hint: diagnosticsHint, hintTone: doctor.diagnoseError != nil ? CE.danger : CE.ink2,
                    monoHint: doctor.diagnoseError == nil && file != nil) {
            HStack(spacing: 8) {
                if let file {
                    Button("Finder에서 보기") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: file.path)]) }
                        .ceSecondaryButton().controlSize(.small)
                }
                Button(doctor.diagnosing ? "만드는 중" : file == nil ? "진단 파일 만들기" : "다시 만들기") { Task { await doctor.makeDiagnostics(store.api) } }
                    .ceSecondaryButton().controlSize(.small)
                    .disabled(doctor.diagnosing || store.connectionStatus != .connected)
            }
        }
        #endif
    }

    private struct RuntimeState { let tone: Tone; let text: String }

    private func coreState(_ runtime: RuntimeDiagnostics?) -> RuntimeState {
        guard let core = runtime?.core else { return RuntimeState(tone: .neutral, text: String(localized: "확인 전")) }
        if core.available { return RuntimeState(tone: .success, text: core.version.map { String(localized: "사용 가능 · \($0)") } ?? String(localized: "사용 가능")) }
        if core.installed { return RuntimeState(tone: .danger, text: String(localized: "설치됨 · 사용할 수 없음")) }
        return RuntimeState(tone: .attention, text: String(localized: "설치 필요"))
    }

    /// The daemon only reports whether the CLI is installed; login is checked when a session starts (the footnote says so).
    private func providerState(_ runtime: RuntimeDiagnostics?, _ cli: String) -> RuntimeState {
        guard let provider = runtime?.providers[cli] else { return RuntimeState(tone: .neutral, text: String(localized: "확인 전")) }
        return provider.installed ? RuntimeState(tone: .success, text: String(localized: "설치됨")) : RuntimeState(tone: .attention, text: String(localized: "설치 필요"))
    }

    /// One item of the check list, laid out like a settings row: the item, what was found and how to fix it at the
    /// left (hint type), the state at the right. The fix is in the attention colour only when something needs doing.
    private struct DoctorCheckRow<Footer: View>: View {
        let check: DoctorCheck
        /// 0.2.11: 줄의 왼쪽 글 아래에 붙는 것(CLI 줄의 새 판·업데이트).
        let footer: Footer
        init(check: DoctorCheck, @ViewBuilder footer: () -> Footer) { self.check = check; self.footer = footer() }
        var body: some View {
            // 붙는 것(단추가 든다)은 한 덩이로 읽는 줄 밖에 둔다: 줄을 합쳐 읽어도 단추는 따로 누를 수 있다.
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .center, spacing: 16) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(check.title).font(SetupFont.row).foregroundStyle(CE.ink)
                        if let detail = check.detail, !detail.isEmpty { line(detail, tone: CE.ink2) }
                        if let fix = check.fix, !fix.isEmpty { line(fix, tone: check.needsAction ? CE.attention : CE.ink2) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    DotValue(tone: check.tone, text: check.stateLabel)
                }
                .accessibilityElement(children: .combine)
                footer
            }
            .padding(.vertical, 12)
            .frame(minHeight: isMac ? 56 : 52)
        }
        private func line(_ text: String, tone: Color) -> some View {
            Text(text).font(SetupFont.hint).foregroundStyle(tone)
                .lineSpacing(SetupFont.hintLeading)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    private func rankGroup(_ cli: RankSettingsCLI) -> some View {
        let rows = Self.rankRows.filter { $0.cli == cli }
        let last = cli == rankCLIs.last
        return SettingsGroup(cli.title, footnote: last ? String(localized: "팀원별로 지정한 값이 먼저입니다. 저장하면 쉬는 팀장은 같은 대화로 차례로 다시 열리고, 일하는 팀장은 턴이 끝난 뒤, 잠든 팀장은 깨울 때 바뀝니다.") : nil, accessory: {
            // web .st-ranks thead th: 13/600 ink-2, over the value in each select.
            #if os(macOS)
            HStack(spacing: 8) {
                Text("모델").padding(.leading, 11).frame(width: Self.modelWidth, alignment: .leading)
                Text("생각 깊이").padding(.leading, 11).frame(width: Self.effortWidth, alignment: .leading)
            }
            .font(SetupFont.label).foregroundStyle(CE.ink2)
            .accessibilityHidden(true)
            #else
            Text("모델 · 생각 깊이").font(SetupFont.label).foregroundStyle(CE.ink2).accessibilityHidden(true)
            #endif
        }) {
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, rank in
                if index > 0 { RowDivider(inset: 0) }
                rankRow(rank)
            }
        }
    }

    private func rankRow(_ rank: RankRow) -> some View {
        let overrides = rank.cli == .claude && rank.key != "staff" ? (store.bootstrap?.rankOverrides[rank.key] ?? 0) : 0
        let invalid = modelError(for: rank)
        let scope = overrides > 0 ? String(localized: "\(rank.scope) · 팀원별 지정 \(overrides)명") : rank.scope
        #if os(macOS)
        // web .st-ranks: 8 above and below a 44pt line (min-height 60); the rank 14.5/620, its scope 12.5 ink-2.
        return HStack(alignment: invalid != nil ? .top : .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 2) {
                Text(rank.title).font(SetupFont.row).foregroundStyle(CE.ink)
                Text(scope).font(SetupFont.hint).foregroundStyle(CE.ink2)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    modelColumn(rank).frame(width: Self.modelWidth)
                    Group {
                        if rank.showsEffort { effortMenu(rank) }
                        else {
                            Text("기본값").font(SetupFont.select).foregroundStyle(CE.ink3)
                                .padding(.leading, 11).frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .frame(width: Self.effortWidth)
                }
                if let invalid {
                    Text(invalid).font(SetupFont.hint).foregroundStyle(CE.danger)
                        .lineSpacing(SetupFont.hintLeading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(width: Self.modelWidth + 8 + Self.effortWidth)
        }
        .padding(.vertical, 12)
        .frame(minHeight: 60)
        #else
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(rank.title).font(SetupFont.row).foregroundStyle(CE.ink)
                Text(scope).font(SetupFont.hint).foregroundStyle(CE.ink2)
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                modelColumn(rank)
                if rank.showsEffort { effortMenu(rank).frame(width: 124) }
            }
            if let invalid {
                Text(invalid).font(SetupFont.hint).foregroundStyle(CE.danger)
                    .lineSpacing(SetupFont.hintLeading)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 12)
        #endif
    }

    private func model(of rank: RankRow) -> String { settingsTrim(draft.rankConfig(rank.key, cli: rank.cli)?.model ?? "") }

    /// 모델 칸: Gemini 서브에이전트 줄은 단계 메뉴, 그 밖은 모델 메뉴.
    @ViewBuilder private func modelColumn(_ rank: RankRow) -> some View {
        if let tiers = rank.tiers { tierMenu(rank, tiers: tiers) } else { modelMenu(rank) }
    }

    /// Gemini 서브에이전트의 단계. '기본값'은 팀장 모델 그대로다(서버가 invoke_subagent 를 건드리지 않는다).
    /// 단계가 아닌 값(0.2.10 이전 미출시 빌드가 저장한 모델 이름)은 서버가 기본값으로 다루므로 기본값으로 보인다.
    private func tierMenu(_ rank: RankRow, tiers: [String]) -> some View {
        let value = model(of: rank)
        let defaultLabel = String(localized: "기본값")
        let chosen = tiers.contains(value) ? value : nil
        return SetupMenu(chosen.map(SubagentTier.label) ?? defaultLabel, compact: true, label: String(localized: "\(rank.title) 단계")) {
            Toggle(defaultLabel, isOn: menuCheck(chosen == nil) { setModel(nil, for: rank) })
            Divider()
            ForEach(tiers, id: \.self) { tier in
                Toggle(SubagentTier.label(tier), isOn: menuCheck(chosen == tier) { setModel(tier, for: rank) })
            }
        }
    }

    private func modelMenu(_ rank: RankRow) -> some View {
        let value = model(of: rank)
        let list = store.modelCatalog.list(for: rank.cli)
        let selected = list.option(for: value)
        let defaultLabel = String(localized: "기본값")
        let label = list.unknownCurrent(value) ?? selected?.label ?? defaultLabel
        // Sans like the web select, so 'CLI 기본' and a model name sit at the same size in the column.
        return SetupMenu(label, compact: true, label: String(localized: "\(rank.title) 모델")) {
            Toggle(defaultLabel, isOn: menuCheck(value.isEmpty) { customRanks.remove(rank.id); setModel(nil, for: rank) })
            Divider()
            ForEach(list.models) { option in
                Toggle(option.label, isOn: menuCheck(selected?.value == option.value) { customRanks.remove(rank.id); setModel(option.value, for: rank) })
            }
            if let unknown = list.unknownCurrent(value) { Text(unknown).disabled(true) }
        }
    }

    private func effortMenu(_ rank: RankRow) -> some View {
        let current = draft.rankConfig(rank.key, cli: rank.cli)?.effort
        let options = store.modelCatalog.list(for: rank.cli).efforts(for: model(of: rank), cli: rank.cli)
        let defaultLabel = String(localized: "기본값")
        // 고를 값이 없을 때(모델을 정하지 않은 Gemini, effort 가 없는 모델)는 '기본값' 한 줄만 둔다: 아래가 빈 구분선을 그리지 않는다.
        let stale = current.flatMap { options.contains($0) ? nil : $0 }
        return SetupMenu(current ?? defaultLabel, compact: true, label: String(localized: "\(rank.title) 생각 깊이")) {
            Toggle(defaultLabel, isOn: menuCheck(current == nil) { setEffort(nil, for: rank) })
            if !options.isEmpty || stale != nil { Divider() }
            ForEach(options, id: \.self) { effort in
                Toggle(effort, isOn: menuCheck(current == effort) { setEffort(effort, for: rank) })
            }
            if let stale { Text("현재: \(stale)").disabled(true) }
        }
    }

    private func setModel(_ value: String?, for rank: RankRow) {
        // Gemini 는 모델을 기본값으로 되돌리면 고른 effort 도 기본값으로 되돌린다(Settings.setRankModel). Claude·Codex 는 모델만 바뀐다.
        draft.setRankModel(value, rank: rank.key, cli: rank.cli)
    }

    private func setEffort(_ value: String?, for rank: RankRow) {
        var config = draft.rankConfig(rank.key, cli: rank.cli) ?? RankConfig()
        config.effort = value
        draft[keyPath: rank.cli.ranksKeyPath][rank.key] = config
    }

    /// Same rule as the daemon: the name goes straight after `--model`, so no flags or spaces.
    private func modelError(for rank: RankRow) -> String? {
        // 단계 메뉴는 고르기만 한다(글로 넣지 않는다).
        if rank.tiers != nil { return nil }
        // 고치지 않은 직급은 저장된 모델이 목록에서 빠졌어도 막지 않는다(권한·언어 같은 다른 칸의 저장까지 막혔다).
        if !customRanks.contains(rank.id), model(of: rank) == settingsTrim(base.rankConfig(rank.key, cli: rank.cli)?.model ?? "") { return nil }
        if store.modelCatalog.list(for: rank.cli).unknownCurrent(model(of: rank)) != nil {
            return "\(rank.cli.title) " + String(localized: "\(rank.title): 목록에서 모델을 선택해 주세요")
        }
        return RankSettingsEditing.modelError(model(of: rank), custom: customRanks.contains(rank.id), title: rank.title)
    }

    // MARK: 알림

    /// The iPhone hears about its own notifications first; the Mac about its own banner first.
    private var notificationsSection: some View {
        VStack(alignment: .leading, spacing: 22) {
            #if os(iOS)
            PushSettingsView()
            macNotifyGroup
            #else
            macNotifyGroup
            PushSettingsView()
            #endif
            cliUpdateNotifyGroup
        }
    }

    /// 0.2.11: 'AI 도구 새 판 알림'(서버 설정이라 이 서버에 붙은 모든 기기에 같다). 이 칸을 모르는 옛 서버(nil)에서는 그리지 않는다.
    @ViewBuilder private var cliUpdateNotifyGroup: some View {
        if draft.notifyCliUpdates != nil {
            SettingsGroup(isMac ? String(localized: "AI 도구") : nil) {
                SettingsRow(String(localized: "AI 도구 새 판 알림"),
                            hint: String(localized: "Claude Code·Codex·Antigravity CLI에 새 판이 나오면 iPhone 알림, Mac 알림, 앱 위쪽 띠로 알립니다. 꺼도 실행 환경의 새 판 표시와 업데이트 단추는 그대로 있습니다.")) {
                    Toggle("AI 도구 새 판 알림", isOn: Binding(get: { draft.notifyCliUpdates ?? true },
                                                          set: { draft.notifyCliUpdates = $0 }))
                        .labelsHidden().settingsSwitch()
                }
            }
            .disabled(!editable || saving)
        }
    }

    @ViewBuilder private var macNotifyGroup: some View {
        #if os(macOS)
        SettingsGroup("Mac") {
            SettingsRow(String(localized: "Mac 알림"), hint: String(localized: "새 결재, 승인·선택 대기, 완료·막힘 보고, 대표 할 일을 알립니다")) {
                Toggle("Mac 알림", isOn: $macAlerts).labelsHidden().settingsSwitch()
            }
            if let message = MacNotificationService.shared.permissionNotice { MetaText([message]) }
        }
        .disabled(!editable || saving)
        #else
        // iPhone: 누를 것이 없는 안내 한 줄이라 카드를 만들지 않는다.
        Text("Mac 알림은 Mac의 IAMCEO 설정에서 켜거나 끌 수 있습니다.")
            .font(SetupFont.hint).foregroundStyle(CE.ink2)
            .lineSpacing(SetupFont.hintLeading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, SetupMetrics.groupInset)
        #endif
    }

    // MARK: 연결

    private var connectionSection: some View {
        let summary = connectionSummary()
        let online = store.bootstrap != nil && (!store.isDemo || Self.connectionSample)
        let notConnected: String? = store.bootstrap == nil && !store.isDemo
            ? (isMac ? String(localized: "메인 창에서 서버에 연결하세요.") : String(localized: "서버에 연결하면 설정을 볼 수 있습니다.")) : nil
        let urls = online ? (store.bootstrap?.urls ?? []) : []
        return VStack(alignment: .leading, spacing: 24) {
            VStack(alignment: .leading, spacing: 10) {
                SettingsGroup(String(localized: "접속"), footnote: notConnected) {
                    SettingsRow(String(localized: "상태"), hint: store.lastHeartbeatAt.map { String(localized: "마지막 연결 신호 \(koTime($0, seconds: true))") }) {
                        DotValue(tone: summary.tone, text: summary.text)
                    }
                    if online {
                        RowDivider(inset: 0)
                        // F1: 마지막 상태를 보는 동안은 이번 실행에 확인한 때가 없다. 그 상태를 서버가 확인해 준 때를 보인다(4차 리뷰 ui-5).
                        SettingsRow(String(localized: "동기화"), hint: store.lastDataCheckAt.map { String(localized: "마지막 데이터 확인 \(koDateTime($0))") }) {
                            Button { Task { await refresh(.sync) } } label: {
                                HStack(spacing: 6) {
                                    if busy == .sync { ProgressView().controlSize(.small) }
                                    Text("지금 동기화")
                                }
                            }
                            .ceSecondaryButton()
                            .ceCompactControl()
                            .fixedSize()
                            .disabled(store.connectionStatus != .connected || store.isLoading || busy != nil)
                        }
                        RowDivider(inset: 0)
                        SettingsRow(String(localized: "서버 주소"), stacksOnPhone: true) { addressText(store.endpoint) }
                        if !urls.isEmpty {
                            RowDivider(inset: 0)
                            SettingsRow(String(localized: "밖에서 접속할 주소"), stacksOnPhone: true) {
                                VStack(alignment: isMac ? .trailing : .leading, spacing: 4) {
                                    ForEach(urls, id: \.self) { addressText($0) }
                                }
                            }
                        }
                        if let version = store.bootstrap?.version, !version.isEmpty {
                            RowDivider(inset: 0)
                            SettingsRow(String(localized: "서버 버전")) { Text(version).font(SetupFont.code).foregroundStyle(CE.ink).textSelection(.enabled) }
                        }
                        serverUpgradeRow
                    } else if let date = store.lastDataCheckAt {
                        // F1: 연결 전 마지막 상태를 보는 중이면 그 상태를 서버가 확인해 준 때.
                        RowDivider(inset: 0)
                        SettingsRow(String(localized: "마지막 데이터 확인")) { Text(koDateTime(date)).font(SetupFont.value).foregroundStyle(CE.ink) }
                    }
                }
                // web: how phones reach the server, under the facts (.su-hint with the command as a code chip).
                if !urls.isEmpty {
                    Text(reachHint)
                        .font(SetupFont.hint).foregroundStyle(CE.ink2)
                        .lineSpacing(SetupFont.hintLeading)
                        .fixedSize(horizontal: false, vertical: true)
                        .textSelection(.enabled)
                        .padding(.horizontal, SetupMetrics.groupInset)
                }
                if let syncError { SetupError(syncError).padding(.horizontal, SetupMetrics.groupInset) }
            }
            appVersionGroup
            #if os(macOS)
            if !store.isDemo || Self.connectionSample {
                SettingsGroup {
                    SettingsRow(String(localized: "iPhone 연결"), hint: String(localized: "iPhone으로 QR을 찍으면 Tailscale로 연결됩니다")) {
                        Button { router.showPairing = true } label: { Label("QR 보기", systemImage: "qrcode") }
                            .ceSecondaryButton()
                            .ceCompactControl()
                            .fixedSize()
                            .disabled(store.connectionStatus != .connected)
                    }
                    // N(C8): 대표가 고를 때만 켜는 HTTPS 주소(tailscale serve). 이 Mac 의 서버이고 새 서버일 때만 줄이 생긴다.
                    TailnetHttpsRow()
                }
            }
            #endif
            // G(C3): 연결된 기기(QR로 받은 기기별 열쇠·공용 접속 코드)와 최근 실패한 시도. 옛 서버(404)면 그리지 않는다.
            if online && !store.isDemo { ConnectedDevicesGroup() }
            if canLeave || Self.connectionSample {
                SettingsGroup {
                    SettingsRow(String(localized: "이 기기에서 나가기"), hint: String(localized: "키체인에 저장한 접속 코드를 지웁니다")) {
                        Button { confirmLeave = true } label: { Text("나가기").foregroundStyle(store.isDemo ? CE.ink3 : CE.danger) }
                            .ceSecondaryButton()
                            .ceCompactControl()
                            .fixedSize()
                            .disabled(store.isDemo)
                    }
                }
            }
            #if os(macOS)
            // B 묶음: 이 Mac에서 완전히 멈추기(앱에 든 iamceo uninstall). 앱 묶음 안에 서버가 있을 때만 보인다.
            if !store.isDemo && FullStopRunner.available { FullStopGroup(onDataDeleted: { leave() }) }
            #endif
        }
        .confirmationDialog("이 기기에서 나갈까요?", isPresented: $confirmLeave, titleVisibility: .visible) {
            Button("나가기", role: .destructive) { leave() }
            Button("취소", role: .cancel) {}
        } message: {
            Text(leaveMessage)
        }
    }

    /// web .st-facts dd: the address itself is the value, so it reads at full ink.
    private func addressText(_ value: String) -> some View {
        Text(value).font(SetupFont.code).foregroundStyle(CE.ink)
            .textSelection(.enabled)
            .lineLimit(1).truncationMode(.middle)
            .help(value)
            .frame(maxWidth: isMac ? 320 : .infinity, alignment: isMac ? .trailing : .leading)
    }

    /// "폰에서는 Tailscale 주소(100.으로 시작)로 …": the command as a code chip (mono on a faint white fill).
    private var reachHint: AttributedString {
        var command = AttributedString("\u{00A0}iamceo setup --hosts lan\u{00A0}")
        command.font = SetupFont.code
        command.foregroundColor = CE.ink
        command.backgroundColor = CE.wash.opacity(0.08)
        return AttributedString(String(localized: "폰에서는 Tailscale 주소(100.으로 시작)로 들어옵니다. 같은 망의 기기까지 열려면 서버 컴퓨터에서 "))
            + command + AttributedString(String(localized: " 뒤 서버를 다시 켭니다."))
    }

    /// Review hook (DEBUG, sample only): `--connection-sample` lays out the rows a connected Mac shows (all disabled).
    private static var connectionSample: Bool {
        #if DEBUG
        return LaunchOptions.demo && LaunchOptions.arguments.contains("--connection-sample")
        #else
        return false
        #endif
    }

    private var canLeave: Bool { !store.isDemo && (store.bootstrap != nil || !store.accessCode.isEmpty || drafts.pendingCount > 0) }

    private var leaveMessage: String {
        let count = drafts.pendingCount
        let what = count > 0 ? String(localized: "접속 코드와 쓰던 초안·메모 \(count)건을") : String(localized: "접속 코드를")
        let message = String(localized: "이 기기의 \(what) 지웁니다. 다시 들어오려면 서버 컴퓨터에서 iamceo\u{00A0}open 으로 코드를 확인해야 합니다.")
        // F1: 이 서버에 보내려던 대기열도 함께 지운다. 그 수를 미리 알린다.
        // V: 이 서버의 글만 센다(다른 서버에 보내려던 글은 나가도 남는다).
        let queued = store.queuedForThisServerCount
        return queued > 0 ? message + " " + String(localized: "연결되면 보내려던 글 \(queued)개도 지웁니다.") : message
    }

    private func connectionSummary() -> (tone: Tone, text: String) {
        if store.isDemo { return (.accent, String(localized: "샘플 작업 공간")) }
        // F1: 연결하지 못해 기기에 남긴 마지막 상태를 보는 중.
        if store.lastSeen != nil, store.connectionStatus == .failed || store.connectionStatus == .disconnected {
            return (.attention, String(localized: "마지막으로 본 상태"))
        }
        switch store.connectionStatus {
        case .connecting: return (.live, String(localized: "연결하는 중"))
        case .connected:
            return (store.realtimeStatus == .fallback || store.realtimeStatus == .blocked ? .attention : .success, store.localizedSyncDescription)
        case .failed: return (.danger, String(localized: "연결 실패"))
        case .disconnected, .demo: return (.danger, String(localized: "연결 끊김"))
        }
    }

    // MARK: Save bar (sticky glass, only when there is something to say)

    private var saveBarHost: some View {
        VStack(spacing: 0) { saveBar }
            .animation(.snappy(duration: 0.24), value: isDirty || savedNotice)
    }

    @ViewBuilder private var saveBar: some View {
        if isDirty || savedNotice {
            // web .st-bar: 60 tall, padding 8 8 8 18, gap 10, text 13.5 at 1.4 ink-2, buttons .gbtn--m (44).
            HStack(spacing: 10) {
                if isDirty {
                    VStack(alignment: .leading, spacing: 2) {
                        // iPhone: the short form fits beside 되돌리기 and 저장.
                        Text(isMac ? "저장하지 않은 변경이 있습니다" : "저장하지 않은 변경").font(CEFont.note.weight(.medium)).foregroundStyle(CE.ink2).lineLimit(1)
                        if let problem = saveError ?? firstModelError {
                            Text(problem).font(CEFont.caption).foregroundStyle(CE.danger).lineLimit(2)
                                .ceLineHeight(12, 1.4)
                        } else if let lockNotice {
                            Text(lockNotice.title).font(CEFont.caption).foregroundStyle(CE.ink3).lineLimit(1)
                        }
                    }
                    Spacer(minLength: CESpace.s)
                    Button("되돌리기") { revert() }
                        .ceSecondaryButton()
                        .controlSize(.regular)
                        .disabled(saving)
                        .fixedSize()
                    Button { Task { await save() } } label: {
                        HStack(spacing: 6) {
                            if saving { ProgressView().controlSize(.small).tint(CE.onAccent) }
                            Text(saving ? "저장하는 중" : "저장")
                        }
                    }
                    .ceProminentButton()
                    .controlSize(.regular)
                    .keyboardShortcut("s", modifiers: .command)
                    .disabled(!canSave)
                    .fixedSize()
                } else {
                    Image(systemName: "checkmark.circle.fill").font(.ceSystem(size: 15)).foregroundStyle(CE.success)
                    Text(savedRanks ? "저장했습니다. 쉬는 팀장부터 같은 대화로 차례로 다시 엽니다." : "저장했습니다.")
                        .font(CEFont.note).foregroundStyle(CE.success).lineLimit(2)
                        .ceLineHeight(13.5, 1.4)
                    Spacer(minLength: 0)
                }
            }
            .padding(.leading, isMac ? 18 : 14).padding(.trailing, 8).padding(.vertical, 8)
            .frame(minHeight: isMac ? 60 : 56)
            .glassChrome(RoundedRectangle(cornerRadius: CERadius.plate, style: .continuous), tint: CE.borderless ? nil : CE.isStandard ? Color(red: 16 / 255, green: 11 / 255, blue: 38 / 255).opacity(0.86) : CE.surface.opacity(0.94))
            .frame(maxWidth: 880)
            .padding(.horizontal, isMac ? 24 : 16).padding(.top, CESpace.s).padding(.bottom, CESpace.m)
            .transition(.move(edge: .bottom).combined(with: .opacity))
        }
    }

    // MARK: Actions

    /// Keep the reviewed baseline pinned while the person edits.
    private func syncFromStore() {
        guard let server = store.bootstrap?.settings else { return }
        guard !loaded || !isDirty else { return }
        let edit = store.beginSettingsEditing()
        draft = edit?.draft ?? server
        base = edit?.base ?? server
        loaded = true
    }

    private func revert() {
        let edit = store.beginSettingsEditing()
        base = edit?.base ?? store.bootstrap?.settings ?? base
        draft = base
        store.setSettingsDraft(base)
        customRanks = []
        saveError = nil
        macAlerts = baseMacAlerts
    }

    /// Rebase only fields this screen changed, after the owner explicitly chooses to review them.
    private func reviewChanges() {
        let previous = base, mine = draft
        guard let edit = store.beginSettingsEditing() else { return }
        var next = edit.base
        if mine.permissionMode != previous.permissionMode { next.permissionMode = mine.permissionMode }
        if mine.maxConcurrentTurns != previous.maxConcurrentTurns { next.maxConcurrentTurns = mine.maxConcurrentTurns }
        if mine.compactAtPct != previous.compactAtPct { next.compactAtPct = mine.compactAtPct }
        if mine.maxAwakeWorkers != previous.maxAwakeWorkers { next.maxAwakeWorkers = mine.maxAwakeWorkers }
        if mine.notifyMac != previous.notifyMac { next.notifyMac = mine.notifyMac }
        // 0.2.11: 새 서버만 이 칸을 안다(옛 서버의 값은 nil 이라 고칠 것이 없다).
        if mine.notifyCliUpdates != previous.notifyCliUpdates, next.notifyCliUpdates != nil { next.notifyCliUpdates = mine.notifyCliUpdates }
        if mine.boardTidyHours != previous.boardTidyHours { next.boardTidyHours = mine.boardTidyHours }
        if mine.reportLanguage != previous.reportLanguage { next.reportLanguage = mine.reportLanguage }
        if mine.idleSleepHours != previous.idleSleepHours, next.idleSleepHours != nil { next.idleSleepHours = mine.idleSleepHours }
        next = RankSettingsEditing.rebase(previous: previous, mine: mine, onto: next)
        base = edit.base; draft = next; store.setSettingsDraft(next)
        saveError = String(localized: "새 설정과 내 변경을 확인한 뒤 저장해 주세요.")
    }

    private func save() async {
        guard canSave else { return }
        savingLocal = true
        defer { savingLocal = false }
        saveError = nil
        var next = draft
        // This screen never chooses the runner. Omitting the key leaves the daemon's value untouched.
        next.backend = nil
        for cli in RankSettingsCLI.allCases {
            for (key, config) in next[keyPath: cli.ranksKeyPath] {
                var cleaned = config
                let model = settingsTrim(config.model ?? "")
                cleaned.model = model.isEmpty ? nil : model
                next[keyPath: cli.ranksKeyPath][key] = cleaned
            }
        }
        let namespace = editedNamespace
        let accepted = await store.updateSettings(next)
        guard namespace == store.writeNamespace else { return }
        if accepted {
            #if os(macOS)
            if macAlerts != baseMacAlerts || macAlerts && store.bootstrap?.settings.macScriptNotifications != false {
                let configured = await MacNotificationService.shared.setEnabled(macAlerts, api: store.api)
                guard namespace == store.writeNamespace else { return }
                if !configured {
                    saveError = MacNotificationService.shared.permissionNotice ?? String(localized: "Mac 알림 설정을 저장하지 못했습니다.")
                    base = store.bootstrap?.settings ?? next; draft = base
                    return
                }
                await store.refresh()
                guard namespace == store.writeNamespace else { return }
            }
            baseMacAlerts = macAlerts
            #endif
            let saved = store.bootstrap?.settings ?? next
            savedRanks = Self.rankRows.contains { let old = base.rankConfig($0.key, cli: $0.cli), new = saved.rankConfig($0.key, cli: $0.cli)
                return old?.model != new?.model || old?.effort != new?.effort }
            base = saved
            draft = saved
            customRanks = []
            noticeTask?.cancel()
            savedNotice = true
            noticeTask = Task {
                try? await Task.sleep(for: .seconds(6))
                if !Task.isCancelled { savedNotice = false }
            }
        } else {
            saveError = store.errorMessage.map(friendlyError) ?? String(localized: "저장하지 못했습니다.")
        }
    }

    /// Both buttons re-read bootstrap, which carries the runtime diagnostics.
    private func refresh(_ kind: Busy) async {
        busy = kind
        if kind == .sync { syncError = nil } else { runtimeError = nil }
        defer { busy = nil }
        let before = store.lastUpdated
        if kind == .runtime {
            // B3: the check list is read beside the runtime diagnostics; its own failure shows under the card.
            async let checks: Void = doctor.load(store.api)
            // 0.2.11: CLI 최신 판도 다시 읽는다(옛 서버의 404 는 조용히 넘어간다).
            async let updates: Void = cliUpdates.load(store.isDemo ? nil : store.api, refresh: true)
            await store.refreshDiagnostics()
            await checks
            await updates
        } else { await store.refresh() }
        guard store.lastUpdated == before, let error = store.errorMessage else { return }
        if kind == .sync { syncError = friendlyError(error) } else { runtimeError = friendlyError(error) }
    }

    private func leave() {
        drafts.removeAll()
        store.disconnect()
        dismiss()
    }

    #if os(iOS)
    private func close() {
        switch SettingsCloseAction.resolve(dirty: isDirty, saving: saving) {
        case .close: dismiss()
        case .confirm: confirmDiscard = true
        case .wait: break
        }
    }
    #endif

    private func saveAndClose() async {
        if !isDirty { finishClosing(); return }
        await save()
        if !isDirty && !saving { finishClosing() }
    }

    private func finishClosing() {
        #if os(macOS)
        settingsWindow?.close()
        #else
        dismiss()
        #endif
    }

    private func revealRuntime() {
        guard SettingsNavigation.shared.pendingRuntime else { return }
        SettingsNavigation.shared.pendingRuntime = false
        #if os(macOS)
        section = .ai
        #else
        path = [.ai]
        #endif
        highlightRuntime = true
        let revision = SettingsNavigation.shared.revision
        Task {
            try? await Task.sleep(for: .seconds(3))
            if revision == SettingsNavigation.shared.revision { highlightRuntime = false }
        }
    }

    /// Compares only what this screen edits, with model names normalized the way they are saved.
    /// B1: the report language is part of it, so changing only the language can be saved and another device's change shows up here.
    static func signature(_ settings: Settings) -> String {
        var parts = [settings.permissionMode, "\(settings.maxConcurrentTurns)", "\(settings.compactAtPct)", "\(settings.maxAwakeWorkers)", "\(settings.notifyMac)", "\(Int(settings.boardTidyHours.rounded()))", settings.reportLanguage ?? "",
                     settings.notifyCliUpdates.map { "\($0)" } ?? "", settings.idleSleepHours.map { "\($0)" } ?? ""]
        parts += RankSettingsEditing.signature(settings)
        return parts.joined(separator: "|")
    }

    /// The 일반 part of `signature` (the dot on its sidebar item / list row).
    static func generalEdited(_ draft: Settings, _ base: Settings) -> Bool {
        draft.permissionMode != base.permissionMode || draft.maxConcurrentTurns != base.maxConcurrentTurns
            || draft.maxAwakeWorkers != base.maxAwakeWorkers || draft.compactAtPct != base.compactAtPct
            || Int(draft.boardTidyHours.rounded()) != Int(base.boardTidyHours.rounded())
            || (draft.reportLanguage ?? "") != (base.reportLanguage ?? "") || draft.idleSleepHours != base.idleSleepHours
    }
}

#if os(macOS)
/// The settings sidebar item: the main window rail's row (hover tint, violet gradient when chosen).
private struct SettingsNavStyle: ButtonStyle {
    var selected = false
    func makeBody(configuration: Configuration) -> some View { NavBody(configuration: configuration, selected: selected) }
    private struct NavBody: View {
        let configuration: ButtonStyleConfiguration
        let selected: Bool
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: CERadius.r(13), style: .continuous)
            configuration.label
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(shape)
                .background {
                    if selected && CE.borderless {
                        ThemedSelection(shape: shape)
                    } else if selected {
                        shape.fill(LinearGradient(colors: [CE.violet.opacity(0.32), CE.violet.opacity(0.2)], startPoint: .top, endPoint: .bottom))
                            .overlay {
                                shape.strokeBorder(LinearGradient(colors: [CE.wash.opacity(0.32), CE.wash.opacity(0.05)], startPoint: .top, endPoint: .bottom), lineWidth: 1)
                            }
                    } else if configuration.isPressed {
                        shape.fill(CE.wash.opacity(0.09))
                    } else if hovering {
                        shape.fill(CE.wash.opacity(0.06))
                    }
                }
                .onHover { hovering = $0 }
        }
    }
}
#endif

// MARK: - 프로젝트 (rename, archive, restore)

/// Common management sheets keep settings, the rail and the phone switcher on one mutation path.
private struct SettingsProjectsGroup: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let editable: Bool
    @State private var showArchive = false

    var body: some View {
        SettingsGroup(String(localized: "프로젝트"), accessory: {
            Button { showArchive = true } label: {
                Label("보관함", systemImage: "archivebox")
            }
            .ceSecondaryButton()
            // The caption line's own size (26, like the ↻ of the other captions); iPhone keeps its 44pt target.
            .controlSize(.mini)
            .fixedSize()
            .help("보관한 프로젝트 보기")
        }) {
            ForEach(Array(store.projects.enumerated()), id: \.element.id) { index, project in
                if index > 0 { RowDivider(inset: 0) }
                row(project)
            }
        }
        .sheet(isPresented: $showArchive) { ArchiveLibraryView() }
    }

    /// web .st-pj: name 14.5/620 and the folder in code 12.5 ink-2 (wrapping), 고치기 and 보관 in sight. iPhone keeps
    /// them in the ⋯ menu so the row stays one line.
    private func row(_ project: ProjectSummary) -> some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(project.name).font(SetupFont.row).foregroundStyle(CE.ink).lineLimit(1)
                Text(project.cwd).font(CEFont.mono).foregroundStyle(CE.ink2)
                    .ceLineHeight(12.5, 1.45)
                    .lineLimit(2).truncationMode(.middle)
                    .fixedSize(horizontal: false, vertical: true)
                    .help(project.cwd)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            #if os(macOS)
            HStack(spacing: 6) {
                // 0.2.13: 서버가 이 Mac 일 때만 보인다. 폴더를 여는 것은 고치기가 아니어서 editable 과 무관하다.
                FolderOpenMenu(path: project.cwd, owner: project.name, size: .small)
                Group {
                    Button("고치기") { router.manageProject(id: project.id, mode: .settings) }
                        .accessibilityLabel("\(project.name) 고치기")
                        .help("이름과 폴더 고치기")
                    if !project.isHq && project.id != "hq" {
                        Button("보관") { router.manageProject(id: project.id, mode: .archive) }
                            .accessibilityLabel("\(project.name) 보관하기")
                    }
                }
                .disabled(!editable)
            }
            .ceSecondaryButton()
            .controlSize(.small)
            .fixedSize()
            #else
            Menu {
                Button("이름 바꾸기…") { router.manageProject(id: project.id, mode: .rename) }
                Button("폴더 고치기…") { router.manageProject(id: project.id, mode: .settings) }
                // 0.2.13: 대화로 남긴 상시 규칙 보기·빼기(Mac 은 '고치기' 창의 '상시 규칙' 줄에서 연다).
                Button(store.decisionRecordMode(project.id) ? ProjectRulesText.recordMenu : ProjectRulesText.rulesMenu) { router.showProjectRules(id: project.id) }
                if !project.isHq && project.id != "hq" {
                    Button("보관…") { router.manageProject(id: project.id, mode: .archive) }
                }
            } label: {
                Image(systemName: "ellipsis").font(.ceSystem(size: 13, weight: .semibold)).foregroundStyle(editable ? CE.ink2 : CE.ink3)
                    .frame(width: 28, height: 28)
                    .frame(minWidth: isMac ? nil : 44, minHeight: isMac ? nil : 44)
                    .contentShape(Rectangle())
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
            .disabled(!editable)
            .help("관리")
            .accessibilityLabel("\(project.name) 관리")
            #endif
        }
        .padding(.vertical, 12)
        .frame(minHeight: isMac ? 60 : 52)
    }
}

// MARK: - First-run permission choice (sheet)

/// Shown once on a newly installed server, on whichever device connects first: how sessions run commands, before
/// anything is handed to them. The three
/// choices and their names are the ones in Settings › 일반 › 권한, with 묻지 않기 picked to begin with. Closing it without
/// choosing leaves the server as it was; starting a new project asks again.
struct PermissionChoiceSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// false inside 새 프로젝트: there the form takes this sheet's place once the choice is saved.
    var closesWhenChosen = true
    @State private var mode = PermissionModeChoice.bypass
    @State private var working = false
    @State private var error: String?

    var body: some View {
        CESheet(PermissionModeChoice.firstRunTitle, icon: "hand.raised", width: 520, onClose: { dismiss() }) {
            VStack(alignment: .leading, spacing: 16) {
                Text(PermissionModeChoice.firstRunLead(onThisMac: store.serverIsThisMac, gemini: GeminiText.usable(in: store))).font(CEFont.note).foregroundStyle(CE.ink2)
                    .lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
                SettingsChoiceTiles(options: PermissionModeChoice.firstRun.map {
                    SettingsChoiceTiles.Option(id: $0.id, title: $0.title, detail: $0.detail, badge: $0.badge)
                }, selection: mode, label: String(localized: "권한"), stacked: true) { mode = $0 }
                    .disabled(working)
                // Only a real loss of connection is said out loud: right after connecting, writes open a moment later.
                if store.showsOffline || store.connectionStatus != .connected {
                    InlineNotice(tone: .attention, icon: "wifi.slash", title: String(localized: "서버에 연결되지 않았습니다"), detail: String(localized: "연결된 뒤에 고를 수 있습니다."))
                }
                if let error { SetupError(error) }
            }
        } footer: {
            Button { Task { await confirm() } } label: {
                HStack(spacing: 6) {
                    if working { ProgressView().controlSize(.small).tint(CE.onAccent) }
                    Text(PermissionModeChoice.firstRunConfirm)
                }
            }
            .ceProminentButton()
            .keyboardShortcut(.defaultAction)
            .disabled(working || !store.canWrite)
        }
        .interactiveDismissDisabled(working)
        // Chosen here, or meanwhile on another device: nothing left to ask.
        .onChange(of: store.needsPermissionChoice) { _, needed in
            if !needed, closesWhenChosen { dismiss() }
        }
    }

    private func confirm() async {
        guard !working else { return }
        working = true; error = nil
        defer { working = false }
        if await store.acknowledgePermission(mode: mode) { return }
        if store.needsPermissionChoice {
            error = store.errorMessage.map(friendlyError) ?? String(localized: "선택을 저장하지 못했습니다. 잠시 뒤 다시 눌러 주세요.")
        }
    }
}

// MARK: - New project (sheet)

struct NewProjectView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var cwd = ""
    @State private var showFolderPicker = false
    @State private var showGitHubClone = false
    /// Set when the folder came from "GitHub에서 가져오기", so the chosen-folder tile can say where it came from.
    @State private var clonedRepository: String?
    @State private var legacyFolderInput = false
    @State private var provider = "claude"
    @State private var providerDefaulted = false
    /// 사용자가 CLI 칸을 직접 골랐다. 고르기 전에는 고르는 칸이 바뀔 때(모델 목록이 늦게 와 Gemini 칸이 생길 때) 처음 값을 다시 맞춘다.
    @State private var providerPicked = false
    /// "이 폴더를 신뢰하고…": on to begin with. The server then answers the CLI's own folder-trust window itself.
    @State private var trustFolder = true
    @State private var working = false
    @State private var error: String?
    /// The daemon keeps a project whose conductor failed to start; retrying "만들기" would make a second one.
    @State private var partial: Partial?
    @State private var createdID: String?
    @FocusState private var focus: Field?

    private enum Field: Hashable { case name, cwd }
    private struct Partial { let id: String; var detail: String }

    private var canCreate: Bool {
        !store.isDemo && store.canWrite && !working && !ProjectCreationNotice.shared.running && partial == nil && createdID == nil && !store.pendingActions.contains("create-project") && !settingsTrim(name).isEmpty && !settingsTrim(cwd).isEmpty
    }
    private var lockNotice: (title: String, detail: String)? {
        if store.isDemo { return (String(localized: "샘플에서는 새 프로젝트를 만들 수 없습니다"), String(localized: "실제 Mac에 연결하면 프로젝트를 만들 수 있습니다.")) }
        if !store.canWrite { return (String(localized: "서버에 연결되지 않았습니다"), String(localized: "연결된 뒤에 만들 수 있습니다. 적은 내용은 이 창을 닫기 전까지 남아 있습니다.")) }
        return nil
    }
    private var coreUnavailable: CoreRuntime? {
        guard let core = store.runtime?.core, !core.available else { return nil }
        return core
    }

    static let trustFolderLabel = String(localized: "이 폴더를 신뢰하고 AI가 이 안에서 명령을 실행하게 합니다")
    /// Servers that know the folder-trust field are the ones that also report the permission choice; an older
    /// server would ignore the switch, so it is not shown there. The sample shows it (nothing is sent).
    private var showsFolderTrust: Bool { store.bootstrap?.settings.permissionAcknowledged != nil }

    var body: some View {
        // How sessions run commands is chosen once before the first project, on whichever device makes it.
        if store.needsPermissionChoice {
            PermissionChoiceSheet(closesWhenChosen: false)
        } else {
            projectSheet
        }
    }

    private var projectSheet: some View {
        CESheet(String(localized: "새 프로젝트"), subtitle: String(localized: "작업 폴더를 고르면 총괄이 바로 일을 시작합니다."), icon: "folder.badge.plus", width: 520,
                onClose: { dismiss() }) {
            form
        } footer: {
            Button(working ? "뒤에서 계속 만들기" : partial == nil && createdID == nil ? "취소" : "닫기") { dismiss() }
                .ceSecondaryButton()
            if let createdID {
                Button("총괄에게 첫 일 맡기기") { Task { await openCreated(createdID) } }.ceProminentButton()
            } else if partial != nil {
                Button { Task { await retryConductor() } } label: { busyLabel(working ? String(localized: "띄우는 중") : String(localized: "다시 시도")) }
                    .ceProminentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(working || !store.canWrite)
            } else {
                Button { Task { await create() } } label: { busyLabel(working ? String(localized: "만드는 중") : String(localized: "만들기")) }
                    .ceProminentButton()
                    .keyboardShortcut(.defaultAction)
                    .disabled(!canCreate)
            }
        }
        #if os(iOS)
        // Flows through the environment to CESheet's ScrollView: a swipe puts the keyboard away.
        .scrollDismissesKeyboard(.interactively)
        #endif
        .sheet(isPresented: $showFolderPicker) { FolderPickerView(initialPath: cwd.isEmpty ? nil : cwd) { cwd = $0; clonedRepository = nil } }
        .sheet(isPresented: $showGitHubClone) {
            GitHubCloneView { path, repositoryName in
                cwd = path
                clonedRepository = repositoryName
                if settingsTrim(name).isEmpty { name = repositoryName }
            }
        }
        .onAppear {
            // 0.2.9: 처음 뜰 때 한 번만 지금 프로젝트의 총괄(본사는 본사 AI)이 쓰는 CLI 로 맞춘다.
            if !providerDefaulted { providerDefaulted = true; provider = DefaultProvider.choice(in: store) }
        }
        .onChange(of: store.offeredCLIs) { _, _ in
            // 만들기를 누른 뒤(칸이 잠긴 동안)에는 건드리지 않는다: 보낸 값과 화면의 값이 달라지지 않게.
            let next = DefaultProvider.followed(current: provider, picked: providerPicked || working || partial != nil || createdID != nil,
                                                choice: DefaultProvider.choice(in: store))
            if next != provider { provider = next }
        }
        // 고르는 칸의 Gemini 는 모델 목록에서 온다. 연결 때의 첫 읽기가 실패했어도 이 시트를 열면 다시 읽는다(새 팀장 시트와 같다).
        .task { await store.refreshModels() }
        .task {
            if let browser = try? await store.folderBrowser(), case .legacy = browser { legacyFolderInput = true }
            #if DEBUG
            if store.isDemo {
                showFolderPicker = LaunchOptions.value(after: "--sheet") == "folder-picker"
                showGitHubClone = LaunchOptions.value(after: "--sheet") == "github-clone"
            }
            #endif
        }
        #if os(macOS)
        .onAppear { if store.canWrite { focus = .name } }
        #endif
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let lockNotice {
                InlineNotice(tone: store.isDemo ? .accent : .attention, icon: store.isDemo ? "eye" : "wifi.slash", title: lockNotice.title, detail: lockNotice.detail)
            }
            Group {
                SetupField(String(localized: "이름")) {
                    TextField("이름", text: $name, prompt: Text("랜딩 리뉴얼"))
                        .labelsHidden()
                        .font(SetupFont.input)
                        .focused($focus, equals: .name)
                        .onSubmit { if legacyFolderInput { focus = .cwd } }
                        .ceField(focused: focus == .name)
                }
                SetupField(String(localized: "폴더")) {
                    if legacyFolderInput {
                        TextField("폴더", text: $cwd, prompt: Text(verbatim: "~/code/landing"))
                            .labelsHidden().font(SetupFont.codeInput).focused($focus, equals: .cwd).autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                            .onSubmit { Task { await create() } }.ceField(focused: focus == .cwd)
                    } else if cwd.isEmpty {
                        // Two ways in, side by side: an existing/new server folder, or a GitHub repository cloned for it.
                        HStack(spacing: 10) {
                            FolderSourceTile(icon: "folder", title: String(localized: "폴더 고르기"), detail: String(localized: "서버 컴퓨터의 폴더를 고르거나 새로 만듭니다")) { showFolderPicker = true }
                            FolderSourceTile(icon: "arrow.down.circle", title: String(localized: "GitHub에서 가져오기"), detail: String(localized: "내 저장소를 받아 그 폴더로 엽니다")) { showGitHubClone = true }
                        }
                    } else {
                        chosenFolder
                    }
                    // One line for every way a folder gets here (picked, newly made, cloned from GitHub).
                    if showsFolderTrust { folderTrustRow }
                }
                SetupField(String(localized: "총괄이 쓸 AI"), hint: store.missingCLINote(store.offeredCLIs.map(\.rawValue))) {
                    // 칸에는 짧은 이름만 둔다(세 칸이 iPhone 폭에 들어가게). 깔려 있지 않은 CLI 는 칸 아래 줄에 적는다.
                    SettingsSegments(options: store.offeredCLIs.map { SettingsSegments.Option(id: $0.rawValue, title: $0.title) },
                                     selection: provider, label: String(localized: "총괄이 쓸 AI"), fill: true) { provider = $0; providerPicked = true }
                }
                // 새 팀장 시트와 같은 안내: 고른 CLI 가 깔려 있지 않으면 알리고, Gemini 면 첫 설정을 알린다.
                if store.cliMissing(provider) {
                    InlineNotice(tone: .attention, icon: "exclamationmark.triangle", title: String(localized: "\(providerFullName(provider))가 설치돼 있지 않습니다"),
                                 detail: String(localized: "설정의 실행 환경을 확인하세요."))
                } else if provider == RankSettingsCLI.gemini.rawValue {
                    InlineNotice(tone: .accent, icon: "info.circle", title: GeminiText.firstUseTitle, detail: GeminiText.firstUseDetail)
                }
            }
            .disabled(partial != nil || createdID != nil || working)
            if working {
                InlineNotice(title: String(localized: "프로젝트를 만드는 중입니다"), detail: String(localized: "이 창을 닫아도 만들기는 계속됩니다. 결과는 안내 띠로 알려 드립니다."))
            }
            if createdID != nil {
                InlineNotice(tone: .success, title: String(localized: "프로젝트를 만들었습니다"), detail: String(localized: "총괄에게 첫 일을 맡겨 보세요."))
            }
            if let core = coreUnavailable, partial == nil {
                InlineNotice(tone: .attention, icon: "exclamationmark.triangle",
                             title: core.installed ? String(localized: "실행 엔진을 쓸 수 없습니다") : String(localized: "실행 엔진(herdr-core)이 설치되지 않았습니다"),
                             detail: [core.detail, String(localized: "지금 만들면 프로젝트만 생기고 총괄은 뜨지 않을 수 있습니다. 설정 › AI 모델의 실행 환경을 확인하세요.")].compactMap { $0 }.joined(separator: " "),
                             actionTitle: String(localized: "실행 환경 보기"), action: {
                    SettingsView.showRuntime(); dismiss(); router.showSettings = true
                })
            }
            if let partial {
                InlineNotice(tone: .danger, icon: "exclamationmark.triangle", title: String(localized: "프로젝트는 만들었지만 총괄을 띄우지 못했습니다"),
                             detail: partial.detail + String(localized: " 다시 시도하면 같은 프로젝트에 총괄만 다시 띄웁니다."),
                             actionTitle: String(localized: "프로젝트로 가기"), action: { Task { await openPartial() } }, actionDisabled: working)
            }
            if let error { SetupError(error) }
        }
    }

    /// The folder-trust line under the folder: the sentence in the note face, the settings switch at the right.
    private var folderTrustRow: some View {
        HStack(alignment: .center, spacing: 16) {
            // The switch carries the same sentence as its (hidden) label, so the text is not read twice.
            Text(Self.trustFolderLabel).font(CEFont.note).foregroundStyle(CE.ink)
                .lineSpacing(CELeading.note)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityHidden(true)
            Toggle(Self.trustFolderLabel, isOn: $trustFolder).labelsHidden().settingsSwitch()
        }
        .frame(minHeight: isMac ? nil : 44)
        .padding(.top, 4)
    }

    /// The chosen folder as one quiet tile: where the project will live, where it came from, and a way to change it.
    private var chosenFolder: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(13), style: .continuous)
        return HStack(spacing: 12) {
            Image(systemName: clonedRepository == nil ? "folder.fill" : "arrow.down.circle.fill")
                .font(.ceSystem(size: 15, weight: .semibold)).foregroundStyle(CE.accent)
                .setupIconTile(size: 32, radius: 9)
            VStack(alignment: .leading, spacing: 3) {
                Text(cwd).font(SetupFont.codeInput).foregroundStyle(CE.ink).lineLimit(1).truncationMode(.middle)
                    .help(cwd)
                Text(clonedRepository.map { "GitHub 저장소 \($0)에서 받은 폴더" } ?? "서버 컴퓨터의 폴더")
                    .font(SetupFont.hint).foregroundStyle(CE.ink2).lineLimit(1)
            }
            Spacer(minLength: 8)
            Menu {
                Button { showFolderPicker = true } label: { Label("다른 폴더 고르기…", systemImage: "folder") }
                Button { showGitHubClone = true } label: { Label("GitHub에서 가져오기…", systemImage: "arrow.down.circle") }
            } label: {
                QuietMenuLabel(title: String(localized: "바꾸기"))
            }
            .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .fixedSize()
            .accessibilityLabel("폴더 바꾸기")
        }
        .padding(.leading, 12).padding(.trailing, 10).padding(.vertical, 10)
        .background(CE.wash.opacity(CE.borderless ? 0.05 : 0.04), in: shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(0.1))) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(String(localized: "선택한 폴더: ") + cwd)
    }

    private func busyLabel(_ text: String) -> some View {
        HStack(spacing: 6) {
            if working { ProgressView().controlSize(.small).tint(CE.onAccent) }
            Text(text)
        }
    }

    private func create() async {
        guard canCreate else { return }
        error = nil
        working = true
        defer { working = false }
        let result = await ProjectCreationNotice.shared.create(store: store, name: settingsTrim(name), cwd: settingsTrim(cwd), provider: provider,
                                                                trustFolder: showsFolderTrust && trustFolder)
        switch result {
        case .created(let id): createdID = id
        case .partial(let id, let detail): partial = Partial(id: id, detail: detail)
        case .failed(let detail): error = detail
        case .hostChanged: error = String(localized: "연결이 바뀌었습니다. 원래 Mac에서 만들기 결과를 확인해 주세요.")
        }
    }

    private func retryConductor() async {
        guard let target = partial else { return }
        let namespace = store.writeNamespace
        working = true
        defer { working = false }
        if store.selectedProjectID != target.id { await store.selectProject(id: target.id) }
        guard namespace == store.writeNamespace, store.selectedProjectID == target.id else { return }
        if await store.startConductor() {
            guard namespace == store.writeNamespace else { return }
            createdID = target.id; partial = nil
            ProjectCreationNotice.shared.finish(projectID: target.id, message: String(localized: "총괄이 준비되었습니다. 첫 일을 맡겨 보세요."))
        } else {
            partial?.detail = store.errorMessage.map(friendlyError) ?? String(localized: "총괄을 띄우지 못했습니다.")
        }
    }

    private func openCreated(_ id: String) async {
        if await ProjectCreationNotice.openProject(id, store: store, router: router) { dismiss() }
    }

    private func openPartial() async {
        guard let target = partial else { return }
        if store.selectedProjectID != target.id { await store.selectProject(id: target.id) }
        router.go(.team)
        dismiss()
    }
}

/// The label of a menu that should look like a small quiet button (web .gbtn--glass .gbtn--s: 32 tall, 13.5/600).
/// Menus draw their own label, so the capsule is drawn here instead of through a button style.
private struct QuietMenuLabel: View {
    let title: String
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false
    var body: some View {
        Text(title)
            .font(isMac ? .ceSystem(size: 13.5, weight: .semibold) : CEFont.rowTitle)
            .tracking(-0.15)
            .foregroundStyle(isEnabled ? CE.ink : CE.ink3)
            .padding(.horizontal, 14)
            .frame(minHeight: isMac ? 32 : 38)
            .background {
                // 깔끔: 조용한 단추와 같은 회색 면 하나(번짐·테두리 없음).
                if CE.borderless {
                    CECapsule().fill(CE.wash.opacity(!isEnabled ? 0 : hovering ? 0.12 : 0.07))
                } else {
                    CECapsule().fill(LinearGradient(colors: [CE.wash.opacity(hovering && isEnabled ? 0.16 : 0.10), CE.wash.opacity(hovering && isEnabled ? 0.06 : 0.03)],
                                                    startPoint: .top, endPoint: .bottom))
                }
            }
            .overlay {
                if CE.borderless { EmptyView() }
                else if isEnabled { GlassRim(shape: CECapsule()) } else { CECapsule().strokeBorder(CE.line) }
            }
            .frame(minHeight: isMac ? nil : 44)
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

/// One of the two ways to give a new project its folder: icon tile, title, one short line. Equal width side by side.
private struct FolderSourceTile: View {
    let icon: String
    let title: String
    let detail: String
    let action: () -> Void
    var body: some View {
        // web .choice: radius 13, padding 11/13 (a little more here: the tile carries an icon), 14/600 title,
        // 12.5 ink-2 line at 1.4.
        Button(action: action) {
            VStack(alignment: .leading, spacing: 0) {
                Image(systemName: icon)
                    .font(.ceSystem(size: 15, weight: .semibold)).foregroundStyle(CE.accent)
                    .setupIconTile(size: 32, radius: 9)
                    .padding(.bottom, 10)
                Text(title).font(SetupFont.row).foregroundStyle(CE.ink)
                    .padding(.bottom, 3)
                Text(detail).font(SetupFont.hint).foregroundStyle(CE.ink2)
                    .lineSpacing(SetupFont.choiceLeading)
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, minHeight: 112, alignment: .topLeading)
            .padding(.horizontal, 14).padding(.vertical, 13)
            .contentShape(Rectangle())
        }
        .buttonStyle(FolderSourceTileStyle())
        .accessibilityLabel(title)
        .accessibilityHint(detail)
    }
}

private struct FolderSourceTileStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { TileBody(configuration: configuration) }
    private struct TileBody: View {
        let configuration: ButtonStyleConfiguration
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false
        var body: some View {
            let shape = RoundedRectangle(cornerRadius: CERadius.r(13), style: .continuous)
            configuration.label
                .background(CE.wash.opacity(configuration.isPressed ? 0.09 : hovering && isEnabled ? 0.065 : 0.04), in: shape)
                .overlay { shape.strokeBorder(CE.setupRim(hovering && isEnabled ? CE.violet.opacity(0.55) : CE.wash.opacity(0.1)), lineWidth: hovering && isEnabled ? 1.25 : 1) }
                .scaleEffect(configuration.isPressed ? 0.985 : 1)
                .animation(.spring(response: 0.3, dampingFraction: 0.6), value: configuration.isPressed)
                .opacity(isEnabled ? 1 : 0.5)
                .onHover { hovering = $0 }
        }
    }
}

// MARK: - C: 버전(D1·D6)

extension SettingsView {
    /// D1: 이 Mac 서버가 앱에 든 서버보다 옛 버전일 때만 보이는 줄. 앱이 직접 관리하는 설치판에서만 생긴다.
    @ViewBuilder var serverUpgradeRow: some View {
        #if os(macOS)
        let watch = ServerUpgradeWatch.shared
        if !store.isDemo, store.serverIsThisMac, let offer = watch.offer {
            RowDivider(inset: 0)
            SettingsRow(String(localized: "새 버전으로 다시 시작"), hint: watch.error ?? ServerUpgradeText.settingsHint(offer),
                        hintTone: watch.error == nil ? CE.ink2 : CE.danger) {
                Button { Task { await watch.restart(store: store) } } label: {
                    HStack(spacing: 6) {
                        if watch.isRestarting { ProgressView().controlSize(.small) }
                        Text(watch.isRestarting ? "다시 시작하는 중" : "다시 시작")
                    }
                }
                .ceSecondaryButton()
                .ceCompactControl()
                .fixedSize()
                .disabled(watch.isRestarting || store.connectionStatus != .connected)
            }
        }
        #endif
    }

    /// D6: 이 앱의 버전. Mac 은 하루 한 번 GitHub 의 최신 릴리스와 견줘 새 버전이 있으면 한 줄을 더한다(알리기만 한다).
    var appVersionGroup: some View {
        let version = AppVersion.version == "dev" ? String(localized: "개발 빌드") : AppVersion.version + (AppVersion.build.map { " (\($0))" } ?? "")
        #if os(macOS)
        let checker = UpdateChecker.shared
        let hint: String? = switch checker.state {
        case .current: checker.checkedAt.map { String(localized: "최신 버전입니다 · \(koDateTime($0)) 확인") } ?? String(localized: "최신 버전입니다")
        default: nil
        }
        #else
        let hint: String? = nil
        #endif
        return SettingsGroup(isMac ? String(localized: "앱") : nil) {
            SettingsRow(String(localized: "앱 버전"), hint: hint) { Text(version).font(SetupFont.code).foregroundStyle(CE.ink).textSelection(.enabled) }
            #if os(macOS)
            if case .available(let latest, let page) = checker.state {
                RowDivider(inset: 0)
                SettingsRow(String(localized: "새 버전 있음"), hint: String(localized: "IAMCEO \(latest) · GitHub 릴리스 페이지에서 받습니다. 자동으로 설치하지는 않습니다.")) {
                    Button { NSWorkspace.shared.open(page) } label: { Text("받기") }
                        .ceSecondaryButton()
                        .ceCompactControl()
                        .fixedSize()
                }
            }
            #endif
        }
    }
}

// MARK: - W: 앱 화면 언어(0.2.5)

extension SettingsView {
    /// W: 이 기기의 앱 화면 언어(자동 / 한국어 / English). 서버 설정인 '운영 → 보고 언어'와 따로 있고, 연결 없이도 바꾼다.
    var appLanguageGroup: some View { AppLanguageGroup(settings: AppLanguageSettings.shared) }
}

/// '이 기기' 묶음: 언어 줄 하나와, 바꾼 언어가 아직 화면에 없을 때만 '다시 열면 바뀝니다' 줄.
private struct AppLanguageGroup: View {
    let settings: AppLanguageSettings

    var body: some View {
        SettingsGroup(String(localized: "이 기기"),
                      footnote: String(localized: "앱의 메뉴와 안내 글에 쓰는 언어로, 이 기기에만 저장됩니다. 총괄·팀장이 쓰는 보고의 언어는 '보고 언어'에서 따로 정합니다.")) {
            SettingsRow(String(localized: "언어"), hint: hint, hintBelowOnPhone: true) { menu }
            if settings.needsRelaunch {
                RowDivider(inset: 0)
                SettingsRow(String(localized: "다시 열면 바뀝니다"), hint: relaunchHint) {
                    #if os(macOS)
                    Button { AppRelaunch.relaunch() } label: { Text("지금 다시 열기") }
                        .ceSecondaryButton()
                        .ceCompactControl()
                        .fixedSize()
                    #else
                    EmptyView()
                    #endif
                }
            }
            RowDivider(inset: 0)
            ThemeSettingRows(store: ThemeStore.shared)
            #if os(macOS)
            RowDivider(inset: 0)
            EditorSettingRow(preference: EditorPreference.shared)
            #endif
        }
    }

    /// '자동'일 때만: 무엇을 따르는지 한 줄.
    private var hint: String? {
        guard settings.choice == .auto else { return nil }
        return settings.automaticFollowsStore
            ? String(localized: "자동은 App Store 국가를 따릅니다. 한국은 한국어, 그 밖은 English입니다.")
            : String(localized: "자동은 기기 언어를 따릅니다. 한국어 기기는 한국어, 그 밖은 English입니다.")
    }

    private var relaunchHint: String {
        let name = settings.next.displayName
        #if os(macOS)
        return String(localized: "앱을 다시 열어야 화면이 \(name)로 바뀝니다.")
        #else
        return String(localized: "앱을 완전히 닫았다가 다시 열면 화면이 \(name)로 바뀝니다.")
        #endif
    }

    /// 언어 이름은 그 언어로 적는다(보고 언어 선택지와 같은 규칙). '자동'만 화면 언어로.
    private func label(_ choice: AppLanguageChoice) -> String { AppLanguageMenuItems.label(choice) }

    private var menu: some View {
        SetupMenu(label(settings.choice), compact: true, label: String(localized: "언어")) {
            AppLanguageMenuItems(settings: settings)
        }
        .frame(width: isMac ? 120 : 128)
    }
}

/// 언어 메뉴의 항목(자동 / 한국어 / English). 언어 이름은 그 언어로, '자동'만 화면 언어로.
/// 이미 고른 항목을 다시 누르면 아무것도 하지 않는다(리뷰 lang-2: 체크된 '자동'을 다시 눌러 언어가 바뀌지 않게).
private struct AppLanguageMenuItems: View {
    let settings: AppLanguageSettings

    static func label(_ choice: AppLanguageChoice) -> String {
        switch choice {
        case .auto: String(localized: "자동")
        case .ko: "한국어"
        case .en: "English"
        }
    }

    var body: some View {
        ForEach(AppLanguageChoice.allCases) { choice in
            Toggle(Self.label(choice), isOn: menuCheck(settings.choice == choice) {
                if settings.choice != choice { settings.select(choice) }
            })
        }
    }
}

#if os(iOS)
/// iPhone 연결 화면 맨 아래(개인정보 처리방침 옆)의 작은 언어 메뉴. 연결 전에는 설정에 들어갈 수 없어 여기 둔다(리뷰 lang-1).
private struct AppLanguageQuickMenu: View {
    let settings: AppLanguageSettings

    var body: some View {
        Menu { AppLanguageMenuItems(settings: settings) } label: {
            HStack(spacing: 5) {
                Image(systemName: "globe").font(.ceSystem(size: 11, weight: .medium))
                Text(verbatim: String(localized: "언어") + " · " + AppLanguageMenuItems.label(settings.choice))
                Image(systemName: "chevron.up.chevron.down").font(.ceSystem(size: 9, weight: .semibold))
            }
            .font(CEFont.meta).foregroundStyle(CE.ink2)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel(String(localized: "언어"))
        .accessibilityValue(AppLanguageMenuItems.label(settings.choice))
    }
}

/// 바꾼 언어가 아직 화면에 없을 때만: 설정과 같은 '다시 열면 바뀝니다' 한 줄(연결 화면의 다른 안내 글과 같은 모양).
private struct AppLanguageRelaunchNote: View {
    let settings: AppLanguageSettings

    var body: some View {
        if settings.needsRelaunch {
            Text("앱을 완전히 닫았다가 다시 열면 화면이 \(settings.next.displayName)로 바뀝니다.")
                .font(CEFont.meta).foregroundStyle(CE.ink3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
#endif

// MARK: - 테마(0.2.11)

/// '이 기기'의 테마와 밝기. 이 기기의 UserDefaults 에만 저장하고 서버로 보내지 않는다. 고르면 그 자리에서 바뀐다(다시 열지 않는다).
private struct ThemeSettingRows: View {
    let store: ThemeStore

    var body: some View {
        // iPhone: 바로 바뀌는 것은 눈에 보이고, '이 기기에만'은 이 묶음의 아래 글이 말한다.
        SettingsRow(String(localized: "테마"), hint: isMac ? String(localized: "이 기기에만 저장되고 바로 바뀝니다.") : nil, stacked: true) {
            ThemePickerGrid(store: store)
        }
        RowDivider(inset: 0)
        SettingsRow(String(localized: "밝기"), hint: brightnessHint, hintBelowOnPhone: true) {
            SetupMenu(store.brightnessEnabled ? store.brightness.title : ThemeBrightness.dark.title, compact: true, label: String(localized: "밝기")) {
                ForEach(ThemeBrightness.allCases) { value in
                    Toggle(value.title, isOn: menuCheck(store.brightness == value) {
                        if store.brightness != value { store.setBrightness(value) }
                    })
                }
            }
            .disabled(!store.brightnessEnabled)
            .frame(width: isMac ? 168 : 176)
        }
    }

    /// The default theme is drawn for a dark backdrop only, so its brightness cannot change: say why in one line.
    private var brightnessHint: String? {
        guard store.brightnessEnabled else { return String(localized: "이 테마는 어두운 화면만 있어 밝기를 바꿀 수 없습니다.") }
        return store.brightness == .theme ? String(localized: "테마마다 정해진 밝기로 엽니다.") : nil
    }
}

#if os(macOS)
// MARK: - 열 때 쓸 에디터(0.2.13)

/// '이 기기'의 '열 때 쓸 에디터'(run-verify-9). 이 Mac 에 깔린 것만 고른다. 테마처럼 이 기기의 UserDefaults 에만 저장한다.
/// 기본값은 Finder·기본 앱(예전과 같다). 고르면 파일 미리보기의 '…에서 열기'와 '폴더 열기' 메뉴에 그 에디터가 나온다.
private struct EditorSettingRow: View {
    let preference: EditorPreference
    @State private var installed: [ExternalEditor] = []

    var body: some View {
        SettingsRow(String(localized: "열 때 쓸 에디터"), hint: hint, hintBelowOnPhone: true) {
            SetupMenu(preference.choice?.title ?? String(localized: "Finder·기본 앱"), compact: true, label: String(localized: "열 때 쓸 에디터")) {
                Toggle(String(localized: "Finder·기본 앱"), isOn: menuCheck(preference.choice == nil) { preference.select(nil) })
                ForEach(installed) { editor in
                    Toggle(editor.title, isOn: menuCheck(preference.choice == editor) { preference.select(editor) })
                }
            }
            .frame(width: 168)
        }
        // 깔린 앱은 이 줄이 보일 때 한 번 읽는다(LaunchServices).
        .onAppear { installed = ExternalEditor.installed }
    }

    private var hint: String {
        if let choice = preference.choice, choice.appURL == nil {
            return String(localized: "이 Mac에서 \(choice.title) 앱을 찾지 못해 기본 앱으로 엽니다.")
        }
        if installed.isEmpty { return String(localized: "이 Mac에 고를 수 있는 에디터가 없어 Finder·기본 앱으로 엽니다.") }
        return String(localized: "파일과 폴더를 이 에디터로 엽니다. 서버가 이 Mac일 때만 쓰며, 이 기기에만 저장됩니다.")
    }
}
#endif

/// The themes as small previews with their names; the chosen one has a tick and an accent ring (깔끔: a grey tile instead of the ring).
private struct ThemePickerGrid: View {
    let store: ThemeStore

    var body: some View {
        // Three a row: six in one Mac row would squeeze the names.
        LazyVGrid(columns: isMac ? Array(repeating: GridItem(.flexible(), spacing: 10, alignment: .top), count: 3)
                                 : [GridItem(.adaptive(minimum: 96), spacing: 10, alignment: .top)], alignment: .leading, spacing: 10) {
            ForEach(ThemeID.allCases) { id in tile(id) }
        }
        .padding(.bottom, 2)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(String(localized: "테마"))
    }

    private func tile(_ id: ThemeID) -> some View {
        let selected = store.choice == id
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        let preview = ThemeStyle.lookup(id, dark: ThemeStore.resolveDark(id, store.brightness, systemDark: store.systemDark))
        return Button { store.select(id) } label: {
            VStack(alignment: .leading, spacing: 7) {
                ThemeSwatch(style: preview).frame(height: 46)
                HStack(spacing: 5) {
                    Text(id.title)
                        .font(CEFont.meta.weight(selected ? .semibold : .medium))
                        .foregroundStyle(selected ? CE.ink : CE.ink2)
                        // Never shrunk under the meta size: a long English name takes a second line instead.
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    if selected {
                        Image(systemName: "checkmark").font(.ceSystem(size: 11, weight: .bold)).foregroundStyle(CE.accent)
                            .accessibilityHidden(true)
                    }
                }
                .frame(minHeight: 18)
            }
            .padding(7)
            .background(!selected ? Color.clear : CE.borderless ? CE.selectionFill : CE.violet.opacity(CE.isStandard || CE.style.dark ? 0.18 : 0.08), in: shape)
            .overlay { shape.strokeBorder(CE.setupRim(selected ? CE.accent : CE.line), lineWidth: selected ? 2 : CE.borderWidth) }
            .frame(minHeight: 44)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(id.title)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// A miniature of a theme in its own colours (not the theme on screen): background, sidebar strip, a card with its line,
/// a report line, my message in the owner bubble colour and an accent dot. 깔끔 has no strip, card line or dot to show, so
/// it is drawn as what it is: received grey bubbles and my coloured one on the plain background.
struct ThemeSwatch: View {
    let style: ThemeStyle

    var body: some View {
        let p = style.palette
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        let card = RoundedRectangle(cornerRadius: min(5, style.cardRadius / 3), style: .continuous)
        ZStack {
            p.bg
            if style.isStandard {
                // The default theme's violet aurora, in miniature.
                RadialGradient(colors: [Color(hex: 0x7A5BFF).opacity(0.6), .clear], center: UnitPoint(x: 0.8, y: 0.1), startRadius: 0, endRadius: 56)
            }
            if style.id == .clean {
                VStack(alignment: .leading, spacing: 3) {
                    bubble(p.leadBubble, ink: p.onLeadBubble, width: 46)
                    bubble(p.leadBubble, ink: p.onLeadBubble, width: 32)
                    bubble(p.ownerBubble, ink: p.onOwnerBubble, width: 36).frame(maxWidth: .infinity, alignment: .trailing)
                }
                .padding(.horizontal, 7)
            } else {
            HStack(spacing: 0) {
                (style.isStandard ? Color.white.opacity(0.05) : p.sidebar).frame(width: 13)
                VStack(alignment: .leading, spacing: 4) {
                    VStack(alignment: .leading, spacing: 3) {
                        Capsule().fill(p.ink).frame(width: 26, height: 3)
                        Capsule().fill(p.ink3).frame(width: 38, height: 3)
                    }
                    .padding(5)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(style.isStandard ? Color(red: 15 / 255, green: 11 / 255, blue: 32 / 255) : p.leadBubble, in: card)
                    .overlay { card.strokeBorder(style.isStandard ? Color.white.opacity(0.14) : p.line, lineWidth: 1) }
                    HStack(spacing: 4) {
                        Circle().fill(p.accent).frame(width: 6, height: 6)
                        Spacer(minLength: 0)
                        Capsule().fill(p.ownerBubble).frame(width: 30, height: 9)
                    }
                }
                .padding(5)
            }
            }
        }
        .clipShape(shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.line), lineWidth: 1) }
        .accessibilityHidden(true)
    }

    /// 말풍선 하나: 말풍선 색 위에 짧은 글줄.
    private func bubble(_ fill: Color, ink: Color, width: CGFloat) -> some View {
        Capsule().fill(fill).frame(width: width, height: 11)
            .overlay(alignment: .leading) { Capsule().fill(ink.opacity(0.55)).frame(width: width - 16, height: 2.5).padding(.leading, 8) }
    }
}
