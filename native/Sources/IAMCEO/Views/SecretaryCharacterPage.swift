#if os(iOS)
import SwiftUI

// MARK: - 0.5.0 아잉이 고치기(iPhone)
//
// 아래에서 올라오는 시트가 아니라 옆으로 넘어가는 화면이다. 위에 큰 아잉이가 있고, 아래에서 고르면 그 자리에서 바뀐다.
// 0.4.0 시트에 있던 것을 모두 담는다: 부르는 말, 캐릭터, 나를 부르는 이름, 비서가 기억하는 것.

struct SecretaryCharacterPage: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let projectID: String
    @State private var saving: SecretaryCharacter?
    @State private var failure: String?
    @State private var name = ""
    @State private var cue: AingCue?
    @FocusState private var typing: Bool

    private var project: ProjectSummary? { store.projects.first { $0.id == projectID } }
    private var current: SecretaryCharacter { saving ?? project.flatMap { store.secretaryCharacter(of: $0) } ?? .aing }
    /// 부르는 이름을 받는 서버인가. 옛 서버면 캐릭터만 고른다.
    private var named: Bool { store.serverOwnerAddress }

    var body: some View {
        // 큰 글자에서는 미리 보기도 함께 넘긴다: 붙박아 두면 고를 자리가 남지 않는다.
        let together = typeSize.isAccessibilitySize
        ScrollViewReader { scroll in
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    if together { preview.padding(.horizontal, -16) }
                    if let failure { InlineNotice(tone: .attention, title: failure) }
                    grid
                    if named { OwnerNameSection(text: $name, focused: $typing).id(Self.nameID) }
                    // 샘플 서버에는 기억이 없다.
                    if store.serverFeatures.ownerMemory, !store.isDemo { OwnerMemoryLink() }
                }
                .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 28)
            }
            .scrollDismissesKeyboard(.interactively)
            // 시스템은 글자만 자판 위로 올린다. 칸 전체와 아래 설명까지 보이게 한다.
            .onChange(of: typing) { _, on in
                guard on else { return }
                Task { try? await Task.sleep(for: .milliseconds(450)); withAnimation(CEMotion.change) { scroll.scrollTo(Self.nameID, anchor: .center) } }
            }
        }
        .modifier(PinnedPreview(pinned: !together) { preview })
        .foregroundStyle(CE.ink)
        .background {
            ZStack(alignment: .top) {
                CESheetBackground()
                SecretaryGlow(character: current).frame(width: 520, height: 400).offset(y: -70)
                    .animation(CEMotion.change, value: current)
            }
            .ignoresSafeArea()
        }
        .navigationTitle(named ? SecretaryCharacter.name : String(localized: "캐릭터 고르기"))
        .navigationBarTitleDisplayMode(.inline)
        .sensoryFeedback(.selection, trigger: current)
        .onChange(of: current) { _, _ in play(.pop) }
        #if DEBUG
        // 화면 견본 `--typing`: 이름을 적는 중의 모양.
        .task { if LaunchOptions.demo, CommandLine.arguments.contains("--typing") { try? await Task.sleep(for: .seconds(1)); typing = true } }
        #endif
    }

    /// 큰 아잉이와 부르는 말. 이름을 적는 동안에는 자판에 자리를 내주느라 한 줄로 작아진다.
    private var preview: some View {
        let small = typing && !typeSize.isAccessibilitySize
        let layout = small ? AnyLayout(HStackLayout(alignment: .center, spacing: 10)) : AnyLayout(VStackLayout(spacing: 12))
        let size = Self.orb, scale: CGFloat = small ? 60 / size : 1
        return layout {
            Button { play(.touched) } label: {
                SecretaryOrb(character: current, size: size)
                    .overlay { AingLifeAvatar(character: current, size: size * SecretaryOrbAvatar.share, cue: cue).offset(y: -size * SecretaryOrbAvatar.lift) }
                    .contentShape(Circle())
            }
            .buttonStyle(AingSquashStyle())
            .scaleEffect(scale).frame(width: size * scale, height: size * scale)
            .accessibilityLabel(current.title)
            .accessibilityRemoveTraits(.isButton)
            if named { OwnerGreetingBubble(name: OwnerName.saved(name) ?? store.ownerName ?? "") }
            else { Text(current.title).font(.title3.weight(.semibold)).foregroundStyle(CE.ink) }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 12)
        .animation(reduceMotion ? nil : CEMotion.stageDrop, value: small)
    }
    private static let orb: CGFloat = 132
    private static let nameID = "owner-name"

    private var grid: some View {
        let users = SecretaryCharacterPicking.users(store.projects, except: projectID)
        return LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 140 : 78, maximum: 180), spacing: 6, alignment: .top)], spacing: 14) {
            ForEach(SecretaryCharacter.allCases) { cell($0, user: users[$0]) }
        }
    }

    private func cell(_ character: SecretaryCharacter, user: String?) -> some View {
        let chosen = current == character
        return Button {
            guard saving == nil, !chosen else { return }
            saving = character; failure = nil
            Task {
                failure = await store.pickSecretaryCharacter(character, projectID: projectID)
                saving = nil
            }
        } label: {
            VStack(spacing: 7) {
                SecretaryOrb(character: character, size: 70)
                    .overlay { SecretaryAvatar(character: character, size: 55).offset(y: -2) }
                    // 고른 것은 원에서 조금 떨어진 얇은 고리로 알린다.
                    .overlay { if chosen { Circle().strokeBorder(character.glow, lineWidth: 2).padding(-4) } }
                VStack(spacing: 1) {
                    Text(character.shortTitle).font(.footnote.weight(chosen ? .semibold : .medium)).foregroundStyle(chosen ? CE.ink : CE.ink2)
                        .minimumScaleFactor(0.75)
                    if let user { Text(user).font(.caption2).foregroundStyle(CE.ink3) }
                }
                .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .top)
            .padding(.top, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(AingSquashStyle())
        .animation(reduceMotion ? nil : CEMotion.pick, value: chosen)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(user.map { String(localized: "\(character.title), \($0)에서 쓰는 중") } ?? character.title)
        .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
    }

    private func play(_ act: AingAct) { cue = AingCue(act: act, id: (cue?.id ?? 0) + 1) }
}

/// 미리 보기를 위에 붙박고, 넘긴 목록은 그 아래에서 옅어지며 사라진다. 원이 비치므로 뒤로 지나가게 하지 않는다.
private struct PinnedPreview<Preview: View>: ViewModifier {
    let pinned: Bool
    @ViewBuilder let preview: Preview
    func body(content: Content) -> some View {
        if !pinned { content }
        else {
            VStack(spacing: 0) {
                preview
                content.mask {
                    VStack(spacing: 0) { LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom).frame(height: 10); Color.black }
                        .ignoresSafeArea()
                }
            }
        }
    }
}

/// `router.secretaryCharacter` 를 시스템의 '옆으로 넘어가기'로 보인다. 아잉이 화면이나 대화 위에 투명한 길 하나를 얹고 거기서 넘긴다:
/// 뒤로가기 단추와 왼쪽 끝 밀기는 시스템 것이고, 밀면 뒤의 화면이 그대로 드러난다. 다 돌아오면 길째 걷는다.
struct SecretaryCharacterPush: ViewModifier {
    @Environment(Router.self) private var router
    @Environment(\.ceCovered) private var covered
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var path: [String] = []
    @State private var mounted = false
    /// 화면을 한 번 넘겼다. 넘기기 전에 닫으면 나갈 화면이 없으므로 길을 바로 걷는다.
    @State private var entered = false

    func body(content: Content) -> some View {
        content
            // 덮인 화면의 움직임은 멈춘다. 밀어서 돌아오면 다시 움직인다.
            .environment(\.ceCovered, covered || !path.isEmpty)
            .accessibilityHidden(mounted)
            .overlay {
                if mounted {
                    NavigationStack(path: $path) {
                        Color.clear
                            .toolbar(.hidden, for: .navigationBar)
                            .modifier(ClearNavigation())
                            .navigationDestination(for: String.self) { SecretaryCharacterPage(projectID: $0).onDisappear(perform: left) }
                            // 빈 길이 한 번 그려진 다음에 넘겨야 옆에서 들어온다. 놓이는 순간에 넘기면 시스템이 움직임 없이 바꾼다.
                            .onAppear { if reduceMotion { enter() } else { CEMotion.afterDrawing { enter() } } }
                    }
                    .transition(.identity)
                }
            }
            .onChange(of: router.secretaryCharacter, initial: true) { _, next in
                guard let next else { if entered { path = [] } else { mounted = false }; return }
                UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                if entered { path = [next.projectID] } else { mounted = true }
            }
            .onChange(of: path.isEmpty) { was, empty in if !was, empty { router.secretaryCharacter = nil } }
    }

    /// 화면이 다 나갔다. 기억 화면으로 더 들어간 것이면 길은 남아 있다.
    private func left() { if path.isEmpty { mounted = false; entered = false } }
    private func enter() {
        guard mounted, !entered, let next = router.secretaryCharacter else { return }
        entered = true; path = [next.projectID]
    }
}

/// 길의 바탕을 비운다. iOS 17 에는 그런 설정이 없어 바탕을 칠한 뷰를 찾아 비운다.
private struct ClearNavigation: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18.0, *) { content.containerBackground(.clear, for: .navigation) }
        else { content.background { NavigationClearer().allowsHitTesting(false).accessibilityHidden(true) } }
    }
}
private struct NavigationClearer: UIViewRepresentable {
    final class Clearer: UIView {
        override func didMoveToWindow() {
            super.didMoveToWindow()
            var next: UIResponder? = self
            while let responder = next {
                if let controller = responder as? UIViewController { controller.viewIfLoaded?.backgroundColor = .clear }
                if responder is UINavigationController { return }
                next = responder.next
            }
        }
    }
    func makeUIView(context: Context) -> Clearer { let view = Clearer(); view.isUserInteractionEnabled = false; return view }
    func updateUIView(_ view: Clearer, context: Context) {}
}
#endif
