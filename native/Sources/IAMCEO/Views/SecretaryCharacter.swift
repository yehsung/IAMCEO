import SwiftUI

// MARK: - 0.3.4 비서의 모습: 아잉이
//
// 대표(12-23): "내 비서가 아잉이인것처럼", "아잉이 종류로 각각 프로젝트의 비서를 구분". 프로젝트마다 아잉이 하나를 고르고(서버가 간직해
// Mac·iPhone 이 같다), 프로젝트 목록·대화 머리·답 쓰는 줄·첫 만남에 그 아잉이를 그린다. 그림은 Resources/Characters 의 두 표정이다.

/// 아잉이 종류. 차례와 값은 서버 shared/types.ts 의 SECRETARY_CHARACTERS 와 같다.
enum SecretaryCharacter: String, CaseIterable, Identifiable, Sendable {
    case aing, gold = "aing_gold", rainbow = "aing_rainbow", ruby = "aing_ruby", busan = "aing_busan", seoul = "aing_seoul", dev = "aing_dev"
    case strawberryCake = "aing_cake_strawberry", chocoCake = "aing_cake_choco", hwoo = "aing_hwoo", pepero = "aing_pepero", santa = "aing_santa", reindeer = "aing_reindeer"

    enum Mood: String, Sendable { case calm, worried }

    var id: String { rawValue }
    /// 모르는 값(더 새로운 서버)과 옛 서버(값 없음)는 보라 아잉이.
    init(server value: String?) { self = value.flatMap(Self.init(rawValue:)) ?? .aing }
    func image(_ mood: Mood = .calm) -> String { "\(rawValue)-\(mood.rawValue)" }

    /// 대표가 부르는 이름(종류와 상관없이 하나).
    static var name: String { String(localized: "아잉이") }
    /// 고르기 화면의 짧은 이름('보라'). 모두 '아잉이'로 끝나 되풀이되지 않게 뗀다.
    var shortTitle: String {
        let short = title.replacingOccurrences(of: Self.name, with: "").trimmingCharacters(in: .whitespaces)
        return short.isEmpty ? title : short
    }
    var title: String {
        switch self {
        case .aing: String(localized: "보라 아잉이")
        case .gold: String(localized: "황금 아잉이")
        case .rainbow: String(localized: "무지개 아잉이")
        case .ruby: String(localized: "루비 아잉이")
        case .busan: String(localized: "부산 갈매기 아잉이")
        case .seoul: String(localized: "서울의 밤 아잉이")
        case .dev: String(localized: "개발에 찌든 아잉이")
        case .strawberryCake: String(localized: "딸기 케이크 아잉이")
        case .chocoCake: String(localized: "초코 케이크 아잉이")
        case .hwoo: String(localized: "흑우 아잉이")
        case .pepero: String(localized: "빼빼로 아잉이")
        case .santa: String(localized: "산타 아잉이")
        case .reindeer: String(localized: "순록 아잉이")
        }
    }
}

extension SecretaryCharacter {
    /// 0.3.4: 깔끔 테마에서 내 말풍선의 바탕(그 아잉이의 색을 옅게). 글은 늘 검정이라 밝음·어둠이 같다.
    var bubbleHex: UInt32 {
        switch self {
        case .aing: 0xDCD3FF
        case .gold: 0xFFE68A
        case .rainbow: 0xFFD3C2
        case .ruby: 0xF7C8F7
        case .busan: 0xCBE3F7
        case .seoul: 0xC5CEFF
        case .dev: 0xCBD5E8
        case .strawberryCake: 0xFFCDDD
        case .chocoCake: 0xEBCFBB
        case .hwoo: 0xD4CBE2
        case .pepero: 0xFFC6CB
        case .santa: 0xFFD0C7
        case .reindeer: 0xEAD3B6
        }
    }
    /// 내 말풍선 바탕. 다른 테마는 그 테마의 색을 쓴다(nil).
    @MainActor var bubble: Color? { CE.style.id == .clean ? CE.style.dark ? Color(hex: deepBubbleHex) : Color(hex: bubbleHex) : nil }
    /// 어두운 화면의 내 말풍선: 같은 색상을 가라앉힌 짙은 색(흰 글).
    var deepBubbleHex: UInt32 {
        let r = Double((bubbleHex >> 16) & 255) / 255, g = Double((bubbleHex >> 8) & 255) / 255, b = Double(bubbleHex & 255) / 255
        let high = max(r, g, b), spread = high - min(r, g, b)
        guard high > 0, spread > 0 else { return 0x444F66 }
        let saturation = min(0.5, spread / high * 1.9 + 0.1), value = 0.40
        // 색상은 그대로 두고 채도와 밝기만 바꾼다: 채널마다 (가장 밝은 값에서 떨어진 비율)을 새 채도로 늘인다.
        func channel(_ c: Double) -> UInt32 { UInt32((value * (1 - saturation * (high - c) / spread) * 255).rounded()) }
        return channel(r) << 16 | channel(g) << 8 | channel(b)
    }
}

extension SecretaryCharacter {
    /// 캐릭터가 비추는 빛의 색: 말풍선과 같은 색상을 맑고 밝게.
    var glowHex: UInt32 {
        let r = Double((bubbleHex >> 16) & 255) / 255, g = Double((bubbleHex >> 8) & 255) / 255, b = Double(bubbleHex & 255) / 255
        let high = max(r, g, b), spread = high - min(r, g, b)
        guard spread > 0 else { return 0xFFFFFF }
        func channel(_ c: Double) -> UInt32 { UInt32(((1 - 0.55 * (high - c) / spread) * 255).rounded()) }
        return channel(r) << 16 | channel(g) << 8 | channel(b)
    }
    var glow: Color { Color(hex: glowHex) }
    /// 빛의 세기. 노랑처럼 밝은 색은 어두운 바탕에서 탁해 보여 더 옅게 한다.
    var glowStrength: Double {
        let r = Double((glowHex >> 16) & 255) / 255, g = Double((glowHex >> 8) & 255) / 255, b = Double(glowHex & 255) / 255
        return 0.36 * (1 - 0.8 * (0.2126 * r + 0.7152 * g + 0.0722 * b))
    }
}

/// 캐릭터 뒤에서 은은하게 번지는 빛. 정한 크기로 한 번만 놓는다(움직이거나 흐리게 하지 않는다).
struct SecretaryGlow: View {
    let character: SecretaryCharacter
    var body: some View {
        let tint = character.glow, strength = character.glowStrength * (CE.style.dark ? 1 : 0.8)
        EllipticalGradient(stops: [.init(color: tint.opacity(strength), location: 0), .init(color: tint.opacity(strength * 0.42), location: 0.42),
                                   .init(color: tint.opacity(strength * 0.12), location: 0.75), .init(color: tint.opacity(0), location: 1)],
                           center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
            .allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// 캐릭터를 감싸는 맑은 유리 원: 색을 채우지 않고 위에서 받은 빛, 아래에 비친 캐릭터의 색, 얇은 테두리, 발밑 그림자만 둔다.
struct SecretaryOrb: View {
    let character: SecretaryCharacter
    let size: CGFloat
    /// 테두리를 함께 그린다. 배율을 바꿔 그리는 곳은 끄고 굵기를 따로 맞춘다.
    var rimmed = true
    var body: some View {
        let dark = CE.style.dark, light = Color.white
        ZStack {
            Circle().fill(LinearGradient(colors: dark ? [light.opacity(0.15), light.opacity(0.04)] : [light, light.opacity(0.72)], startPoint: .top, endPoint: .bottom))
            Circle().fill(RadialGradient(colors: [character.glow.opacity(dark ? 0.30 : 0.34), character.glow.opacity(0)],
                                         center: UnitPoint(x: 0.5, y: 1.02), startRadius: 0, endRadius: size * 0.55))
            Ellipse().fill(RadialGradient(colors: [.black.opacity(dark ? 0.42 : 0.16), .black.opacity(0)], center: .center, startRadius: 0, endRadius: size * 0.27))
                .frame(width: size * 0.54, height: size * 0.54).scaleEffect(y: 0.2).offset(y: size * 0.325)
            if rimmed { SecretaryOrbRim(size: size) }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
/// 유리 원의 얇은 테두리. 위가 밝고 옆이 옅다.
struct SecretaryOrbRim: View {
    let size: CGFloat
    var width: CGFloat = 1
    var body: some View {
        let light = Color.white
        Circle().strokeBorder(LinearGradient(colors: CE.style.dark ? [light.opacity(0.40), light.opacity(0.08), light.opacity(0.16)] : [.black.opacity(0.05), .black.opacity(0.10)],
                                             startPoint: .top, endPoint: .bottom), lineWidth: width)
            .frame(width: size, height: size)
    }
}
/// 유리 원 안의 아잉이. 어디서나 같은 비율이라 머리의 원이 그대로 커지면 아잉이 화면의 원이 된다.
struct SecretaryOrbAvatar: View {
    /// 원의 지름에 대한 아잉이의 크기와 들림.
    nonisolated static let share: CGFloat = 0.78, lift: CGFloat = 0.03
    let character: SecretaryCharacter
    var mood: SecretaryCharacter.Mood = .calm
    let size: CGFloat
    var lively = false
    var body: some View {
        SecretaryOrb(character: character, size: size)
            .overlay { SecretaryAvatar(character: character, mood: mood, size: size * Self.share, lively: lively).offset(y: -size * Self.lift) }
    }
}

#if os(iOS)
extension SecretaryCharacter {
    @MainActor private static var icons: [SecretaryCharacter: UIImage] = [:]
    /// 메뉴 줄의 그림(메뉴는 그림을 원래 크기로 그리고 글자색으로 물들인다).
    @MainActor var menuIcon: UIImage? {
        if let made = Self.icons[self] { return made }
        guard let source = UIImage(named: image()) else { return nil }
        let size = CGSize(width: 30, height: 30)
        let made = UIGraphicsImageRenderer(size: size).image { _ in source.draw(in: CGRect(origin: .zero, size: size)) }.withRenderingMode(.alwaysOriginal)
        Self.icons[self] = made
        return made
    }
}
#endif

/// 아잉이 그림 한 장. `lively` 면 천천히 숨 쉬듯 움직인다(답을 쓰는 중·첫 만남에만. 동작 줄이기면 멈춘다).
struct SecretaryAvatar: View {
    let character: SecretaryCharacter
    var mood: SecretaryCharacter.Mood = .calm
    var size: CGFloat = 32
    var lively = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ceMoves) private var moves

    /// 그 시각의 들림(0~1). 움직임은 레이어가 이 식대로 그린다(LayerMotion).
    nonisolated static func breath(at time: TimeInterval) -> Double { time.isFinite ? (1 - cos(time * 2 * .pi / period)) / 2 : 0 }
    /// 숨 한 번(초).
    nonisolated static let period: Double = 1.6
    @Environment(\.displayScale) private var displayScale

    var body: some View {
        let moving = lively && !reduceMotion && moves
        Group {
            if moving, let face = LayerFaces.image(named: character.image(mood), size: size, scale: displayScale) {
                LayerMotionSurface(motion: .face(face, size: size))
            } else {
                let rest = LayerMotion.faceScale(0)
                Image(character.image(mood))
                    .resizable().interpolation(.high).scaledToFit()
                    .frame(width: size, height: size)
                    .scaleEffect(x: rest.width, y: rest.height, anchor: .bottom)
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

extension AppStore {
    /// 지금 프로젝트 비서의 모습. 비서 틀이 아니면 nil.
    var secretaryCharacter: SecretaryCharacter? { secretaryFront?.character }
    /// 화면에 그릴 아잉이. 프로젝트를 바꾸는 동안(상태가 아직 없을 때)에도 목록에서 그 프로젝트가 고른 아잉이를 알아,
    /// 보라 아잉이나 다른 그림이 스쳐 가지 않는다.
    var shownCharacter: SecretaryCharacter {
        secretaryCharacter ?? projects.first { $0.id == selectedProjectID }.flatMap { secretaryCharacter(of: $0) } ?? .aing
    }
    /// 목록의 한 프로젝트가 비서 틀로 열리면 그 비서의 모습. 본사는 iPhone 에서만 있다.
    func secretaryCharacter(of project: ProjectSummary) -> SecretaryCharacter? {
        guard opensInChat(project) else { return nil }
        // 고른 프로젝트는 상태가 먼저 바뀐다(목록은 뒤따라온다).
        if stateProjectID == project.id, let now = secretaryCharacter { return now }
        return SecretaryCharacter(server: project.pickedCharacter)
    }
    /// 아잉이를 바꾼다. 성공이면 nil, 실패면 보일 까닭.
    func pickSecretaryCharacter(_ character: SecretaryCharacter, projectID: String) async -> String? {
        guard let api else { return String(localized: "서버에 연결되지 않았습니다") }
        do {
            let result = try await api.setSecretaryCharacter(projectID: projectID, character: character.rawValue)
            guard stillCurrent(api) else { return nil }
            if state?.project.id == projectID {
                state?.project.secretary?.character = result.project.secretary?.character
                state?.project.hqSecretary?.character = result.project.hqSecretary?.character
            }
            if let index = bootstrap?.projects.firstIndex(where: { $0.id == projectID }) {
                bootstrap?.projects[index].secretaryCharacter = result.project.secretary?.character
                bootstrap?.projects[index].hqSecretary?.character = result.project.hqSecretary?.character
            }
            return nil
        } catch let failure as APIError { return friendlyError(failure.message, code: failure.code) }
        catch { return String(localized: "바꾸지 못했습니다. 잠시 뒤 다시 해 주세요.") }
    }
}

extension ProjectSummary {
    /// 서버에 저장된 아잉이. 비서처럼 쓰는 본사는 따로 싣는다.
    var pickedCharacter: String? { hqSecretary?.character ?? secretaryCharacter }
}

struct SecretaryCharacterSelection: Identifiable, Equatable {
    let projectID: String
    var id: String { projectID }
}

/// 아잉이 고르기의 공통 부분.
enum SecretaryCharacterPicking {
    /// 아잉이 → 그 아잉이를 쓰는 다른 프로젝트 이름. 겹치지 않게 돕는다.
    static func users(_ projects: [ProjectSummary], except id: String) -> [SecretaryCharacter: String] {
        projects.filter { $0.id != id && ($0.secretaryMode == true || $0.hqSecretary != nil) }
            .reduce(into: [:]) { $0[SecretaryCharacter(server: $1.pickedCharacter), default: $1.name] = $1.name }
    }
}

#if os(macOS)
/// 아잉이 고르기(Mac). 누르면 바로 바뀐다. iPhone 은 SecretaryCharacterPage.
struct SecretaryCharacterSheet: View {
    @Environment(AppStore.self) private var store
    let projectID: String
    @State private var saving: SecretaryCharacter?
    @State private var failure: String?

    private var project: ProjectSummary? { store.projects.first { $0.id == projectID } }
    private var current: SecretaryCharacter? { project.flatMap { store.secretaryCharacter(of: $0) } }

    var body: some View {
        let users = SecretaryCharacterPicking.users(store.projects, except: projectID)
        CESheet(String(localized: "캐릭터 고르기"), subtitle: nil) {
            VStack(spacing: 14) {
                if let failure { InlineNotice(tone: .attention, title: failure) }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 98, maximum: 150), spacing: 8)], spacing: 14) {
                    ForEach(SecretaryCharacter.allCases) { cell($0, user: users[$0]) }
                }
            }
        }
    }

    private func cell(_ character: SecretaryCharacter, user: String?) -> some View {
        let chosen = (saving ?? current) == character
        let shape = RoundedRectangle(cornerRadius: CERadius.r(18), style: .continuous)
        return Button {
            guard saving == nil, !chosen else { return }
            saving = character; failure = nil
            Task {
                failure = await store.pickSecretaryCharacter(character, projectID: projectID)
                saving = nil
            }
        } label: {
            VStack(spacing: 7) {
                // 원의 색이 곧 내 말풍선 색이다.
                Circle().fill((character.bubble ?? Color(hex: character.bubbleHex)).opacity(chosen ? 1 : 0.5))
                    .frame(width: 88, height: 88)
                    .overlay { SecretaryAvatar(character: character, size: 66).scaleEffect(chosen ? 1.08 : 1) }
                    .overlay { if chosen { Circle().strokeBorder(CE.ink, lineWidth: 2.5) } }
                VStack(spacing: 1) {
                    Text(character.shortTitle).font((isMac ? .ceSystem(size: 13.5) : Font.footnote).weight(chosen ? .semibold : .medium)).foregroundStyle(CE.ink)
                    if let user { Text(user).font(isMac ? .ceSystem(size: 12) : .caption2).foregroundStyle(CE.ink2) }
                }
                .lineLimit(1)
            }
            .frame(maxWidth: .infinity, minHeight: 124, alignment: .top)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .animation(CEMotion.pick, value: chosen)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(user.map { String(localized: "\(character.title), \($0)에서 쓰는 중") } ?? character.title)
        .accessibilityAddTraits(chosen ? [.isButton, .isSelected] : .isButton)
    }
}
#endif

// MARK: - 0.3.4 새 말풍선의 움직임

/// 방금 도착한 글의 id. 행이 처음 그려질 때 한 번만 쓰고 지운다. 관찰하지 않는 상자라 바뀌어도 화면이 다시 계산되지 않는다.
@MainActor final class ChatArrivals {
    private(set) var ids: Set<String> = []
    /// 새 글로 볼 최대 수. 한꺼번에 많이 오면(다시 연결 등) 움직이지 않고 바로 보인다.
    static let limit = 4

    /// 맨 끝에 붙은 새 글만 고른다. 앞쪽이 늘었거나(이전 글) 첫 글이 바뀌었으면 없다.
    static func appended(old: [Message], new: [Message]) -> [String] {
        guard let last = old.last, let at = new.lastIndex(where: { $0.id.utf8.elementsEqual(last.id.utf8) }) else { return [] }
        let known = Set(old.map(\.id))
        let added = new[(at + 1)...].map(\.id).filter { !known.contains($0) }
        return added.count > limit ? [] : added
    }
    func mark(_ new: [String]) { ids = Set(new) }
    func contains(_ id: String) -> Bool { ids.contains(id) }
    func finish(_ id: String) { ids.remove(id) }
}

/// 말하는 쪽 아래 모서리에서 살짝 커지며 떠오른다. 그리는 모양만 바꾸고 자리·높이는 처음부터 다 잡는다(목록 배치와 맨 아래 따라가기를 건드리지 않는다).
/// 끝났을 때 할 일을 클로저로 받지 않는다: 부르는 화면을 통째로 붙잡아, 행마다 그때의 글 목록 사본이 대화를 떠날 때까지 남았다(12-26).
struct ChatArrivalEffect: ViewModifier {
    let mine: Bool
    private let id: String
    /// 새 글 목록. 답 줄처럼 늘 떠오르는 것은 없다(nil).
    private let arrivals: ChatArrivals?
    @State private var shown: Bool
    /// 이 행은 말풍선이 저마다 커지며 나타난다(ChatBubbleUnfold). 행 전체는 움직이지 않는다. 처음 만든 때의 값을 끝까지 쓴다.
    @State private var unfolds: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(id: String, mine: Bool, unfolds: Bool = false, in arrivals: ChatArrivals) {
        self.id = id; self.mine = mine; self.arrivals = arrivals
        _shown = State(initialValue: !arrivals.contains(id))
        _unfolds = State(initialValue: unfolds && arrivals.contains(id))
    }
    /// 처음 보일 때 늘 떠오른다.
    init() {
        id = ""; mine = false; arrivals = nil
        _shown = State(initialValue: false)
        _unfolds = State(initialValue: false)
    }

    func body(content: Content) -> some View {
        let grows = unfolds && !reduceMotion, still = shown || reduceMotion || grows
        content
            .environment(\.chatUnfolds, grows)
            // 투명도는 커지는 움직임보다 먼저 끝난다: 답을 기다리던 말풍선이 사라진 자리가 비어 보이지 않게.
            .animation(.easeOut(duration: 0.12)) { $0.opacity(shown || grows ? 1 : mine || reduceMotion ? 0 : 0.6) }
            .scaleEffect(still ? 1 : mine ? 0.94 : 0.9, anchor: mine ? .bottomTrailing : .topLeading)
            .offset(y: still ? 0 : mine ? 26 : 0)
            .onAppear {
                guard !shown else { return }
                withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .spring(duration: 0.42, bounce: 0.22)) { shown = true }
                arrivals?.finish(id)
            }
    }
}

extension EnvironmentValues {
    /// 방금 도착한 비서 글의 행이다: 첫 말풍선은 점 셋 말풍선에서 커지고, 나머지는 뒤따라 떠오른다.
    @Entry var chatUnfolds = false
}

/// 점 셋 말풍선의 크기(p = 0)에서 글이 다 들어가는 말풍선(p = 1)까지. 다 커지면 자르지 않는 것과 같다.
struct ChatUnfoldShape: Shape {
    var progress: CGFloat
    static let seed = CGSize(width: 28 + LayerMotion.dotSize * 3 + LayerMotion.dotGap * 2, height: 37)
    var animatableData: CGFloat { get { progress } set { progress = newValue } }
    func path(in rect: CGRect) -> Path {
        guard progress < 1 else { return Path(rect.insetBy(dx: -8, dy: -8)) }
        let p = max(0, progress), small = CGSize(width: min(Self.seed.width, rect.width), height: min(Self.seed.height, rect.height))
        let size = CGSize(width: small.width + (rect.width - small.width) * p, height: small.height + (rect.height - small.height) * p)
        return Path(roundedRect: CGRect(origin: rect.origin, size: size), cornerRadius: min(ChatBubbleMetrics.radius, size.height / 2), style: .continuous)
    }
}

/// 답을 기다리던 점 셋 말풍선이 그대로 답이 된다. 글자는 바탕이 커지는 동안 나타난다. 높이와 자리는 처음부터 다 잡는다.
/// `text` 는 바탕 안쪽(글자)에, `plate` 는 바탕까지 그린 말풍선에 건다.
struct ChatBubbleUnfold: ViewModifier {
    enum Part { case text, plate }
    let part: Part
    let active: Bool
    @Environment(\.chatUnfolds) private var unfolds
    @State private var grown = false

    func body(content: Content) -> some View {
        let small = active && unfolds && !grown
        Group {
            switch part {
            case .text: content.opacity(small ? 0 : 1)
            case .plate:
                content
                    .overlay(alignment: .topLeading) {
                        if small { ChatTypingDots().frame(width: ChatUnfoldShape.seed.width, height: ChatUnfoldShape.seed.height).transition(.opacity.animation(.easeOut(duration: 0.12))) }
                    }
                    .clipShape(ChatUnfoldShape(progress: small ? 0 : 1))
            }
        }
        .onAppear {
            guard active, unfolds, !grown else { return }
            withAnimation(part == .text ? .easeOut(duration: 0.2).delay(0.1) : .spring(duration: 0.36, bounce: 0)) { grown = true }
        }
    }
}

/// 첫 말풍선 뒤에 딸린 말풍선·사진·카드. 앞의 것이 커진 다음 차례로 떠오른다.
struct ChatUnfoldFollower: ViewModifier {
    let order: Int
    @Environment(\.chatUnfolds) private var unfolds
    @State private var shown = false
    func body(content: Content) -> some View {
        let waits = order > 0 && unfolds && !shown
        content.opacity(waits ? 0 : 1).offset(y: waits ? 10 : 0)
            .onAppear {
                guard order > 0, unfolds, !shown else { return }
                withAnimation(.spring(duration: 0.34, bounce: 0).delay(0.14 + 0.07 * Double(min(order, 4)))) { shown = true }
            }
    }
}
