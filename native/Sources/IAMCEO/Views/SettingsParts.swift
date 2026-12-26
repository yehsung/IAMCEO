import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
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

enum SetupMetrics {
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
    /// 시트와 자료 칸의 바탕 위에 바로 놓이는 판(표, 원문, 폴더 목록, 고르는 타일). Mac 깔끔은 카드와 같은 면을 써서 밝게에서 바탕보다 어두운 판이 되지 않는다.
    static func sheetFill(_ other: Color) -> Color { macClean ? palette.leadBubble : other }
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
struct SettingsChoiceTiles: View {
    struct Option: Identifiable {
        let id: String
        let title: String
        let detail: String
        var badge: String? = nil
        /// false 면 흐리게 보이고 누를 수 없다(까닭은 detail 에 적는다).
        var enabled = true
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
        let selected = option.id == selection, isEnabled = isEnabled && option.enabled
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
        .disabled(!option.enabled)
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
    @Environment(\.ceInsideGlass) private var insideCard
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
        .background(compact ? CE.rowControl() : insideCard ? CE.setupWell() : CE.sheetFill(CE.setupWell()), in: shape)
        .overlay { shape.strokeBorder(CE.setupRim(CE.wash.opacity(0.12))) }
        .contentShape(shape)
    }
}

/// A web-style select: a menu of checkable items behind `SetupSelectLabel`.
struct SetupMenu<Items: View>: View {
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
@MainActor func menuCheck(_ selected: Bool, _ action: @escaping () -> Void) -> Binding<Bool> {
    Binding(get: { selected }, set: { _ in action() })
}

/// A state at the right of a settings row: a dot and plain words (coloured only when something needs attention).
struct DotValue: View {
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
struct SetupError: View {
    let text: String
    init(_ text: String) { self.text = text }
    var body: some View {
        Label(text, systemImage: "exclamationmark.circle")
            .font(CEFont.note).foregroundStyle(CE.danger)
            .lineSpacing(CELeading.note)
            .fixedSize(horizontal: false, vertical: true)
    }
}

func settingsTrim(_ value: String) -> String { value.trimmingCharacters(in: .whitespacesAndNewlines) }
