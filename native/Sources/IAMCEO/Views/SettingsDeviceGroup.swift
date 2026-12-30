import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - W: 앱 화면 언어(0.2.5)

extension SettingsView {
    /// W: 이 기기의 앱 화면 언어(자동 / 한국어 / English). 서버 설정인 '운영 → 보고 언어'와 따로 있고, 연결 없이도 바꾼다.
    var appLanguageGroup: some View { AppLanguageGroup(settings: AppLanguageSettings.shared) }
}

/// '이 기기' 묶음: 언어 줄 하나와, 바꾼 언어가 아직 화면에 없을 때만 '다시 열면 바뀝니다' 줄.
struct AppLanguageGroup: View {
    let settings: AppLanguageSettings

    var body: some View {
        SettingsGroup(String(localized: "이 기기")) {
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

    private var hint: String { Self.hint(settings.choice, followsStore: settings.automaticFollowsStore) }
    /// 두 문장: 무엇을 따르는지(고른 언어면 어디에 쓰이는지), AI 가 쓰는 언어는 어디서 정하는지.
    static func hint(_ choice: AppLanguageChoice, followsStore: Bool) -> String {
        let first = choice != .auto ? String(localized: "앱의 메뉴와 안내에 쓰는 언어입니다.")
            : followsStore ? String(localized: "App Store 국가가 한국이면 한국어, 그 외에는 영어로 나옵니다.")
            : String(localized: "기기 언어가 한국어면 한국어, 그 외에는 영어로 나옵니다.")
        return first + " " + String(localized: "AI가 쓰는 언어는 '보고 언어'에서 정합니다.")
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
struct AppLanguageQuickMenu: View {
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
struct AppLanguageRelaunchNote: View {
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
