import SwiftUI
import Observation

// Shared building blocks. Screens must compose these instead of inventing new card styles.
//
// Plate(padding:raised:) { }                    content card: dark see-through web card (cardGlass), no Liquid Glass
// .cardGlass(shape, raised:) / .glassPanel(shape) the card surface for custom shapes / for a box floating over content
// .cardPill(tint:) + TabDrop()                   the card surface for a pill of tabs/segments, and its selected drop
// Tag(_ text, tone:, icon:)                       small typed label (결재, 할 일, 승인 필요, 진행…)
// StatusDot(tone:, pulsing:, size:)               live state dot
// StatusBadge(status:)                            member CLI status dot + label (MemberStatusInfo)
// CountBadge(count:, tone:)                       numeric capsule for nav/tabs
// MetaText(_ parts: [String?])                    "a · b · c" in meta style, empty parts dropped
// InlineNotice(tone:, icon:, title:, detail:, actionTitle:, action:)
// CompactEmpty(icon:, title:, detail:)
// CESheet(title, subtitle:, icon:, width:) { body } footer: { buttons }   every popup (no NavigationStack/toolbar)
// CECloseButton { }                               round quiet ×, Esc
// MarkdownText(text:size:)                        the web board's markdown: tables, quotes, lists, code
// relativeTime(_ iso:) / clockTime(_ iso:)        "방금", "3분 전", "14:20", "어제 14:20", "11월 4일"

private struct TabVisibleKey: EnvironmentKey { static let defaultValue = true }
extension EnvironmentValues {
    /// Mac은 방문한 탭을 투명하게 계속 올려 둔다(onDisappear가 오지 않는다). 지금 보이는 탭에서만 true.
    /// 반복 애니메이션과 주기 갱신은 이 값이 false인 동안 멈춘다.
    var ceTabVisible: Bool {
        get { self[TabVisibleKey.self] }
        set { self[TabVisibleKey.self] = newValue }
    }
}

private struct InsideGlassKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    /// True inside a glass panel: nested panels become quiet fills (glass on glass is never used).
    var ceInsideGlass: Bool {
        get { self[InsideGlassKey.self] }
        set { self[InsideGlassKey.self] = newValue }
    }
}

/// A content card in the web glass style (.glass .glass--regular + `.hm-card` tint): a dark see-through tint over the
/// aurora, radius 22, bright rim, soft violet shadow. Cards nested inside a card become quiet fills.
struct Plate<Content: View>: View {
    @Environment(\.ceInsideGlass) private var insideGlass
    var padding: CGFloat = CESpace.l
    var raised = false
    /// Top-level corner radius (22, the web .glass--regular; 18 for the web's inner cards).
    var radius: CGFloat = CERadius.plate
    @ViewBuilder var content: Content
    var body: some View {
        let shape = RoundedRectangle(cornerRadius: insideGlass ? CERadius.r(14) : radius, style: .continuous)
        let inner = content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.ceInsideGlass, true)
        if insideGlass {
            inner
                .background(raised && !CE.borderless ? CE.violet.opacity(0.14) : CE.wash.opacity(CE.borderless ? 0.045 : 0.035), in: shape)
                .overlay { if !CE.borderless { shape.strokeBorder(raised ? CE.violet.opacity(0.35) : CE.line) } }
        } else {
            // Same surface on every OS version: no Liquid Glass and no material under a card (see `cardGlass`);
            // Reduce Transparency gets the solid plate there.
            inner.cardGlass(shape, raised: raised)
        }
    }
}

enum CEContentColumn {
    /// 화면 맨 아래 여백(웹 .page 44, iPhone 28).
    static var bottomSpace: CGFloat { isMac ? 44 : 28 }
}

extension View {
    /// The one content column every screen uses (web .page: 880 wide including its 24pt gutters, so cards line up
    /// with the docked composer and do not jump when switching tabs).
    func ceContentColumn(top: CGFloat = 12, bottom: CGFloat = CEContentColumn.bottomSpace) -> some View {
        self.padding(.horizontal, isMac ? 24 : 16)
            .padding(.top, top)
            .padding(.bottom, bottom)
            .frame(maxWidth: 880)
            .frame(maxWidth: .infinity)
    }
}

// MARK: - Card glass (web `.glass.glass--regular` + `.hm-card` tint)

extension View {
    /// The web card surface for a box of content: a dark see-through tint over the aurora, a faint white top-down
    /// gradient, a crisp bright rim and a shadow that falls outside the card only. No Liquid Glass and no material:
    /// both brighten and grey whatever sits behind them, which reads as fog on the dark aurora.
    /// Reduce Transparency: the solid plate.
    func cardGlass<S: InsettableShape>(_ shape: S, raised: Bool = false) -> some View {
        modifier(CardGlass(shape: shape, raised: raised))
    }

    /// The card surface for a box that floats over scrolling content (the composer): the same dark tint, gradient and
    /// rim drawn on top of glass, so what passes beneath is blurred instead of showing through sharp. The tint over
    /// the glass cancels the glass's own lift, so the panel is as dark as a card.
    func glassPanel<S: InsettableShape>(_ shape: S) -> some View {
        modifier(GlassPanel(shape: shape))
    }

    /// The card surface in a capsule, for a pill of controls (the Mac destination tabs, the inbox segment pill): the
    /// card's dark see-through tint, gradient, depth and rim, no Liquid Glass. `.regular` glass lifts and greys these
    /// into the same haze the cards had; the web draws them as `.glass` with a dark violet tint (`.gtabs`
    /// rgb(24 16 56 / .5), `.ibx-seg` rgb(16 11 38 / .55)). No card shadow: the web's −24px spread leaves none under
    /// a pill. Put `TabDrop` behind the selected item. Reduce Transparency: the solid plate.
    func cardPill(tint: Double = 0.55) -> some View {
        modifier(CardPill(tint: tint))
    }
}

private struct CardPill: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.ceInsideGlass) private var insideCard
    let tint: Double
    func body(content: Content) -> some View {
        if CE.borderless {
            // 어두운 Mac 깔끔: 카드 위에서는 카드와 같은 색이 되어 고를 수 있는 칸이 보이지 않는다.
            content.background(CE.macClean && CE.style.dark && insideCard ? CE.controlFill : CE.chipBg, in: CECapsule())
        } else if !CE.isStandard {
            // Other themes: the theme's surface with its line (and its soft shadow where the theme casts one).
            content.background { ThemedCardSurface(shape: CECapsule(), floating: true) }
        } else if reduceTransparency {
            content.background(CE.plateRaisedSolid, in: CECapsule()).overlay { CECapsule().strokeBorder(CE.lineStrong) }
        } else {
            content
                .background { CardGlassFill(shape: CECapsule(), tint: tint) }
                .overlay { CardRim(shape: CECapsule()) }
        }
    }
}

/// Web `.gtabs__drop`: the selected tab of a `cardPill`. A clear violet-lit drop (a light violet wash under the white
/// top-down gradient, the card rim) with the web's violet glow around it (`0 6px 18px -6px violet .75`,
/// `0 0 16px -2px violet .45`). The glow is cut out of the drop, so it lights the pill around it and never fogs the
/// label. Draw it behind the label; with `matchedGeometryEffect` it slides from item to item.
struct TabDrop: View {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    var body: some View {
        let shape = CECapsule()
        Group {
            if CE.macClean {
                // 머리의 네 칸 단추와 같은 면: 밝게에서는 트랙보다 어두운 칸이 아니라 흰 칸이 고른 것이다.
                shape.fill(CE.switchThumb)
            } else if !CE.isStandard {
                ThemedSelection(shape: shape)
            } else if reduceTransparency {
                shape.fill(CE.violet.opacity(0.34)).overlay { shape.strokeBorder(CE.lineStrong) }
            } else {
                ZStack {
                    shape.fill(CE.violet.opacity(0.2))
                    shape.fill(LinearGradient(stops: [.init(color: CE.wash.opacity(0.13), location: 0), .init(color: CE.wash.opacity(0.05), location: 0.62)], startPoint: .top, endPoint: .bottom))
                }
                .overlay { CardRim(shape: shape, width: 1) }
                .background {
                    ZStack {
                        shape.inset(by: 6).fill(CE.violet.opacity(0.75)).offset(y: 6).blur(radius: 9)
                        shape.inset(by: 2).fill(CE.violet.opacity(0.45)).blur(radius: 8)
                    }
                    .overlay { shape.fill(Color.black).blendMode(.destinationOut) }
                    .compositingGroup()
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct CardGlass<S: InsettableShape>: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    let shape: S
    let raised: Bool
    func body(content: Content) -> some View {
        if !CE.isStandard {
            content.background { ThemedCardSurface(shape: shape, raised: raised) }
        } else if reduceTransparency {
            content.background(raised ? CE.plateRaisedSolid : CE.plateSolid, in: shape).overlay { shape.strokeBorder(CE.lineStrong) }
        } else {
            content
                .background { CardGlassFill(shape: shape, raised: raised) }
                .overlay { CardRim(shape: shape) }
                .background { CardShadow(shape: shape, raised: raised) }
        }
    }
}

private struct GlassPanel<S: InsettableShape>: ViewModifier {
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    let shape: S
    /// The card tint is drawn over the glass, so it has to cancel the glass's lift (≈ +35 per channel on the dark
    /// aurora): at 0.72 the panel lands on the web composer's colour (rgb ≈ 27 25 49) instead of a lighter grey.
    /// 0.3.4: iPhone 은 유리가 유리로 보이게 옅게.
    private static var tint: Double { isMac ? 0.72 : 0.34 }
    func body(content: Content) -> some View {
        if !CE.isStandard {
            // A box floating over scrolling content: opaque in these themes (nothing shows through its text).
            content.background { ThemedCardSurface(shape: shape, floating: true) }
        } else if reduceTransparency {
            content.background(CE.plateRaisedSolid, in: shape).overlay { shape.strokeBorder(CE.lineStrong) }
        } else if #available(macOS 26.0, iOS 26.0, *) {
            content
                .background { CardGlassFill(shape: shape, tint: Self.tint) }
                .glassEffect(.regular, in: shape)
                .overlay { CardRim(shape: shape) }
                .background { CardShadow(shape: shape) }
        } else {
            content
                .background { CardGlassFill(shape: shape, tint: Self.tint) }
                .background(.ultraThinMaterial, in: shape)
                .overlay { CardRim(shape: shape) }
                .background { CardShadow(shape: shape) }
        }
    }
}

/// A card in the themes other than the default (no aurora glass). Its depth follows the theme:
/// - shadow (서리 유리): the surface, a 1pt line and two soft shadows;
/// - hairline (작업대, 또렷): the surface and the theme's line (또렷 at 2pt);
/// - flat (말랑): an area of the alternate surface colour, no line or shadow.
/// `raised` (the card that wants attention) adds an accent wash and an accent line. `floating` (the composer, tab pills)
/// always keeps a line and a light shadow, since content scrolls under it. Opaque on every path.
struct ThemedCardSurface<S: InsettableShape>: View {
    let shape: S
    var raised = false
    var floating = false
    var body: some View {
        if CE.macClean {
            if floating { MacRaisedSurface(shape: shape) } else { MacCardFill(shape: shape) }
        } else { themed }
    }

    private var themed: some View {
        let style = CE.style
        let dark = style.dark
        let flat = style.elevation == .flat && !floating
        return ZStack {
            shape.fill(CE.borderless ? floating ? CE.bg : CE.palette.leadBubble : flat ? CE.surfaceAlt : CE.surface)
            if raised, !CE.borderless { shape.fill(CE.violet.opacity(dark ? 0.14 : 0.07)) }
            if raised, !CE.borderless {
                shape.strokeBorder(CE.accent.opacity(dark ? 0.55 : 0.5), lineWidth: style.borderWidth)
            } else if !flat {
                shape.strokeBorder(CE.line, lineWidth: style.borderWidth)
            }
        }
        .background {
            if style.elevation == .shadow || floating {
                shape.fill(CE.surface)
                    .shadow(color: CE.shadow.opacity(dark ? 0.45 : 0.10), radius: floating ? 10 : 14, y: floating ? 3 : 6)
                    .shadow(color: CE.shadow.opacity(dark ? 0.3 : 0.06), radius: 2, y: 1)
            }
        }
        .allowsHitTesting(false)
    }
}

/// Inside of the card: tint, top-down white gradient and the inset depth of web `--g-depth` (inner dark edge, top
/// highlight line, faint top and bottom glows).
struct CardGlassFill<S: InsettableShape>: View {
    let shape: S
    var raised = false
    /// Opacity of `CE.cardTint`. Cards 0.55 (raised 0.5 under a violet wash); the glass panel more, to cancel its glass.
    var tint: Double? = nil
    private static var edgeDark: Color { Color(red: 6 / 255, green: 3 / 255, blue: 20 / 255) }
    var body: some View {
        ZStack {
            shape.fill(CE.cardTint.opacity(tint ?? (raised ? 0.5 : 0.55)))
            if raised { shape.fill(CE.violet.opacity(0.16)) }
            // background: linear-gradient(180deg, white .045, white .012 62%)
            shape.fill(LinearGradient(stops: [.init(color: CE.wash.opacity(0.045), location: 0), .init(color: CE.wash.opacity(0.012), location: 0.62)], startPoint: .top, endPoint: .bottom))
            // ::after: linear-gradient(180deg, white .035, transparent 22%)
            shape.fill(LinearGradient(stops: [.init(color: CE.wash.opacity(0.035), location: 0), .init(color: CE.wash.opacity(0), location: 0.22)], startPoint: .top, endPoint: .bottom))
            // inset 0 0 7px 1px rgb(6 3 20 / .22): dark inner edge, as three stacked bands (≈ .12 → .08 → .045 from the
            // edge in, gone by 6.5pt). Not an inner shadow: SwiftUI scales an inner shadow by its fill's alpha, so on
            // this see-through card it draws nothing. Not a blur either: that is one more offscreen pass per card.
            shape.strokeBorder(Self.edgeDark.opacity(0.045), lineWidth: 6.5)
            shape.strokeBorder(Self.edgeDark.opacity(0.04), lineWidth: 3)
            shape.strokeBorder(Self.edgeDark.opacity(0.045), lineWidth: 1.25)
            // inset 0 1px .5px -.5px white .6: a half-point highlight along the whole top edge (under the rim, which
            // fades out towards the right), tapering away down the corners like the CSS one.
            shape.strokeBorder(CE.wash.opacity(0.6), lineWidth: 0.5)
                .mask(alignment: .top) {
                    LinearGradient(colors: [.white, CE.wash.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 11)
                }
            // inset 0 14px 26px -18px white .1 / inset 0 -12px 22px -16px white .06: faint top and bottom glows
            VStack(spacing: 0) {
                LinearGradient(colors: [CE.wash.opacity(0.035), CE.wash.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 18)
                Spacer(minLength: 0)
                LinearGradient(colors: [CE.wash.opacity(0), CE.wash.opacity(0.022)], startPoint: .top, endPoint: .bottom).frame(height: 14)
            }
            .clipShape(shape)
        }
        .allowsHitTesting(false)
    }
}

/// Web `.glass::before`: a 1.25pt rim lit from the top left (white .95 → .42 → 0), a softer left light, an ice/lilac
/// glow at the bottom right, over a 7% white base ring.
///
/// 0.2.12: 빛 세 줄(방사형 그라데이션)은 SwiftUI 가 CPU 로 칠한다(Core Graphics 셰이딩). 테두리 선만 칠하는 것이 아니라 선을 감싼
/// 사각형 전체를 칠해서, 값이 카드 **넓이**에 비례했다. 자료 573개가 한 카드에 든 iPhone 자료 목록(높이 수만 pt)은 다시 그릴 때마다
/// 앱을 1.5초(Mac 칩의 시뮬레이터)씩 멈췄다(11-28 대표 '자료를 누르면 앱 전체가 굳는다'). 그래서 키 큰 카드는 테두리를 위·아래 띠와
/// 왼쪽·오른쪽 가는 줄 네 조각으로 나눠 그린다. 빛은 조각마다 카드 전체에 맞춘 그대로라 모양은 같고, 칠하는 넓이만 테두리 둘레로 준다.
struct CardRim<S: InsettableShape>: View {
    let shape: S
    var width: CGFloat = 1.25
    var body: some View {
        ZStack {
            shape.strokeBorder(CE.wash.opacity(0.07), lineWidth: width)
            GeometryReader { proxy in
                let size = proxy.size
                if size.height <= CardRimLights.wholeHeight {
                    CardRimLights.lights(RimOutline(shape: shape, width: width, card: size, origin: .zero), in: CGRect(origin: .zero, size: size))
                } else {
                    let pieces = CardRimLights.pieces(size, width: width)
                    ZStack(alignment: .topLeading) {
                        ForEach(pieces.indices, id: \.self) { index in
                            let piece = pieces[index]
                            CardRimLights.lights(RimOutline(shape: shape, width: width, card: size, origin: piece.origin),
                                                 in: CGRect(origin: CGPoint(x: -piece.minX, y: -piece.minY), size: size))
                                .frame(width: piece.width, height: piece.height)
                                .offset(x: piece.minX, y: piece.minY)
                        }
                    }
                }
            }
        }
        .allowsHitTesting(false)
    }
}

/// The rim's three lights and how a tall card's rim is cut into pieces.
@MainActor enum CardRimLights {
    /// 이 높이(pt)까지의 카드는 테두리를 한 번에 그린다(보통 카드: 홈·결재 카드). 넘으면 네 조각으로 나눈다.
    static let wholeHeight: CGFloat = 240
    /// 위·아래 띠의 높이(pt). 모서리 둥글기(카드 22)보다 넉넉하게, 정수라 띠 경계가 화소에 맞는다.
    static let band: CGFloat = 40

    /// Top band, bottom band, and a thin left and right strip between them, in the card's coordinates.
    /// Together they cover the whole rim (the strips are a line wide plus a point for its smoothing).
    static func pieces(_ size: CGSize, width: CGFloat) -> [CGRect] {
        let band = min(Self.band, size.height / 2)
        let edge = min(ceil(width) + 1, size.width / 2)
        let middle = max(0, size.height - band * 2)
        return [
            CGRect(x: 0, y: 0, width: size.width, height: band),
            CGRect(x: 0, y: size.height - band, width: size.width, height: band),
            CGRect(x: 0, y: band, width: edge, height: middle),
            CGRect(x: size.width - edge, y: band, width: edge, height: middle),
        ]
    }

    /// `rim` is the rim's outline cut to the view it is drawn in; `frame` is the card, in that view's coordinates, the
    /// lights are fitted to (the gradients' unit space, as `strokeBorder` fitted them to the card before).
    static func lights<P: Shape>(_ rim: P, in frame: CGRect) -> some View {
        ZStack {
            rim.fill(EllipticalGradient(stops: [
                .init(color: CE.ice.opacity(0.34), location: 0),
                .init(color: Color(red: 196 / 255, green: 168 / 255, blue: 1).opacity(0.16), location: 0.38),
                .init(color: CE.wash.opacity(0), location: 0.68),
            ], center: .bottomTrailing, startRadiusFraction: 0, endRadiusFraction: 0.56).in(frame))
            rim.fill(EllipticalGradient(stops: [
                .init(color: CE.wash.opacity(0.6), location: 0),
                .init(color: CE.wash.opacity(0), location: 0.62),
            ], center: UnitPoint(x: 0, y: 0.12), startRadiusFraction: 0, endRadiusFraction: 0.49).in(frame))
            rim.fill(EllipticalGradient(stops: [
                .init(color: CE.wash.opacity(0.95), location: 0),
                .init(color: CE.wash.opacity(0.42), location: 0.34),
                .init(color: CE.wash.opacity(0), location: 0.68),
            ], center: UnitPoint(x: 0.34, y: 0), startRadiusFraction: 0, endRadiusFraction: 0.6).in(frame))
        }
    }
}

/// The band `strokeBorder` draws (the card's outline inset by half the line, stroked), for a card of size `card` whose
/// point `origin` sits at this view's top left, cut to this view. A piece of a tall card then shades only its own area.
struct RimOutline<S: InsettableShape>: Shape {
    let shape: S
    let width: CGFloat
    let card: CGSize
    let origin: CGPoint
    /// A band at the card's top or bottom is cut from a short card of the same width laid at that end: its corners
    /// and edges there are the same, and the numbers stay small (cut from a 50,000pt card, the bottom corners came
    /// out a hair off).
    static var endCard: CGFloat { 320 }

    func path(in rect: CGRect) -> Path {
        var cardRect = CGRect(x: rect.minX - origin.x, y: rect.minY - origin.y, width: card.width, height: card.height)
        if cardRect == rect { return shape.inset(by: width / 2).path(in: rect).strokedPath(StrokeStyle(lineWidth: width)) }
        let short = Self.endCard
        if card.height > short, rect.height <= short / 2 {
            if origin.y <= 0 { cardRect.size.height = short }
            else if origin.y + rect.height >= card.height { cardRect = CGRect(x: cardRect.minX, y: rect.maxY - short, width: card.width, height: short) }
        }
        let band = shape.inset(by: width / 2).path(in: cardRect).strokedPath(StrokeStyle(lineWidth: width))
        return band.intersection(Path(rect))
    }
}

/// Web `--g-shadow`: `0 24px 60px -24px rgb(4 2 14 / .8), 0 22px 56px -30px violet / .32`. Drawn from a caster inset
/// by the (negative) spread and cut out of the card's own area, so it never darkens the see-through inside the way a
/// SwiftUI `.shadow` on the card would (and text casts nothing).
struct CardShadow<S: InsettableShape>: View {
    let shape: S
    var raised = false
    var body: some View {
        ZStack {
            shape.inset(by: 24).fill(Color(red: 4 / 255, green: 2 / 255, blue: 14 / 255).opacity(0.8)).offset(y: 24).blur(radius: 30)
            shape.inset(by: 30).fill(CE.violet.opacity(raised ? 0.42 : 0.32)).offset(y: 22).blur(radius: 28)
        }
        .overlay { shape.fill(Color.black).blendMode(.destinationOut) }
        .compositingGroup()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Web badge (.badge: 20 tall, 12px/650, padding 0 7): a small tinted capsule (완료 = ok, 질문 = accent,
/// 막힘 = danger, others neutral).
struct Tag: View {
    let text: String
    var tone: Tone = .neutral
    var icon: String? = nil
    init(_ text: String, tone: Tone = .neutral, icon: String? = nil) { self.text = text; self.tone = tone; self.icon = icon }
    var body: some View {
        HStack(spacing: 4) {
            if let icon { Image(systemName: icon).font(.ceSystem(size: 9.5, weight: .bold)) }
            Text(text).lineLimit(1)
        }
        #if os(macOS)
        .font(.ceSystem(size: 12, weight: .semibold))
        #else
        .font(CEFont.caption.weight(.semibold))
        #endif
        .foregroundStyle(tone == .neutral ? CE.ink : tone.color)
        .padding(.horizontal, 7)
        .frame(minWidth: 20, minHeight: 20)
        .background((tone == .neutral ? CE.wash : tone.color).opacity(tone == .neutral ? 0.1 : 0.16), in: CECapsule())
        .fixedSize()
    }
}

/// Web status dot: working pulses, waiting/blocked glow, asleep/offline are hollow rings.
struct StatusDot: View {
    var tone: Tone
    var pulsing = false
    var size: CGFloat = 8
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.ceMoves) private var moves
    var body: some View {
        Group {
            if CE.style.statusShape == .bar {
                // 작업대·또렷: state as a short upright bar (a hollow one for asleep/offline).
                let bar = RoundedRectangle(cornerRadius: 1, style: .continuous)
                if tone == .dim {
                    bar.strokeBorder(tone.color, lineWidth: 1.4).frame(width: 4, height: size + 4)
                } else {
                    bar.fill(tone.color).frame(width: 4, height: size + 4)
                }
            } else if tone == .dim {
                Circle().strokeBorder(tone.color, lineWidth: 1.4).frame(width: size, height: size)
            } else {
                Circle().fill(tone.color).frame(width: size, height: size)
                    .shadow(color: [.attention, .approval, .live].contains(tone) && CE.style.dark && !CE.borderless ? tone.color.opacity(0.8) : .clear, radius: 4)
            }
        }
        .background {
            // 숨은 탭과 가려진 창에서는 맥동을 그리지 않는다.
            if StatusDot.pulses(pulsing: pulsing, reduceMotion: reduceMotion, tabVisible: moves) {
                LayerPulse(color: tone.color, size: size).frame(width: size, height: size)
            }
        }
        .accessibilityHidden(true)
    }

    static func pulses(pulsing: Bool, reduceMotion: Bool, tabVisible: Bool) -> Bool {
        // The bar themes (작업대, 또렷) mark work with the bar itself: no round pulse around it.
        pulsing && !reduceMotion && tabVisible && CE.style.statusShape != .bar
    }
}

/// Web status pill: tinted capsule with dot and label in the status colour.
struct StatusBadge: View {
    let info: MemberStatusInfo
    var compact = false
    init(status: String, compact: Bool = false) { info = MemberStatusInfo(status); self.compact = compact }
    /// Prefer this: it keeps "상태 확인 불가" and estimates the same on every screen.
    init(member: Member, compact: Bool = false) { info = MemberStatusInfo(member); self.compact = compact }
    var body: some View {
        Group {
            if compact {
                StatusDot(tone: info.tone, pulsing: info.live)
            } else {
                // web .tm-status: 24 tall, padding 0 9 0 8, 12.5px/600, a background per state.
                HStack(spacing: 6) {
                    StatusDot(tone: info.tone, pulsing: info.live, size: 8)
                    Text(info.label).font(CEFont.meta.weight(.semibold)).foregroundStyle(info.tone == .neutral || info.tone == .dim ? CE.ink2 : info.tone.color)
                }
                .padding(.leading, CE.style.statusShape == .pill ? 8 : 0).padding(.trailing, CE.style.statusShape == .pill ? 9 : 0)
                .frame(minHeight: 24)
                // The pill themes tint a capsule; the bar and dot themes show the mark and its word on the surface.
                .background(CE.style.statusShape == .pill ? Self.fill(info.tone) : Color.clear, in: CECapsule())
            }
        }
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("상태 \(info.label)")
    }

    private static func fill(_ tone: Tone) -> Color {
        if !CE.isStandard { return tone == .dim ? Color.clear : tone == .neutral ? CE.wash.opacity(0.06) : tone.color.opacity(0.14) }
        return switch tone {
        case .live, .accent: CE.violet.opacity(0.2)
        case .attention: CE.attention.opacity(0.15)
        case .approval: CE.approval.opacity(0.17)
        case .danger: CE.error.opacity(0.15)
        case .success: CE.success.opacity(0.14)
        case .neutral: CE.wash.opacity(0.06)
        case .dim: Color.clear
        }
    }
}

/// Web count bubble: violet fill with white digits (danger fill when something is blocked).
struct CountBadge: View {
    let count: Int
    var tone: Tone = .accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Digits on the danger fill or the accent fill.
    private var countTextColor: Color {
        if CE.isStandard { return .white }
        return tone == .danger || tone == .approval ? CE.palette.onError : CE.onAccent
    }
    var body: some View {
        if count > 0 {
            Text("\(count)").font(CEFont.caption.weight(.semibold)).monospacedDigit()
                .ceRoll(count)
                .animation(reduceMotion || !isMac ? nil : CEMotion.change, value: count)
                .foregroundStyle(tone == .neutral ? CE.ink : countTextColor)
                .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20)
                .background(tone == .neutral ? CE.wash.opacity(0.12) : (tone == .danger || tone == .approval ? CE.error : CE.accentFill), in: CECapsule())
                .fixedSize()
        }
    }
}

struct MetaText: View {
    let parts: [String?]
    init(_ parts: [String?]) { self.parts = parts }
    var body: some View {
        Text(parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
            .font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1)
    }
}

struct InlineNotice: View {
    var tone: Tone = .attention
    var icon: String = "exclamationmark.circle"
    let title: String
    var detail: String? = nil
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    var actionDisabled = false
    /// 켜면 제목 한 줄과 단추가 나란히 들어갈 때만 단추를 옆에 두고, 아니면(영어 iPhone 처럼 좁을 때) 단추를 글 아래로 내린다
    /// — 단추 글이 잘리거나 제목이 꺾이지 않게(0.2.7 화면 재확인 N1, 옛 판 안내). 나란히 설 때는 끈 것과 같은 자리다.
    var wrapsAction = false
    var body: some View {
        row
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tone.color.opacity(0.09), in: RoundedRectangle(cornerRadius: CERadius.control, style: .continuous))
            .overlay { if !CE.borderless { RoundedRectangle(cornerRadius: CERadius.control, style: .continuous).strokeBorder(tone.color.opacity(0.22)) } }
    }

    @ViewBuilder private var row: some View {
        if wrapsAction, let actionTitle, let action {
            // 웹 .vw-bar 처럼 둘째 갈래는 단추를 글 아래로. 첫 갈래의 맞음 판정에는 설명 글을 넣지 않는다(설명은 단추 옆에서 꺾여도 된다).
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .top, spacing: 10) {
                    iconView
                    texts(detailFitsAnyWidth: true)
                    Spacer(minLength: 6)
                    actionButton(actionTitle, action)
                }
                .padding(.vertical, 12).padding(.leading, 14).padding(.trailing, 10)
                HStack(alignment: .top, spacing: 10) {
                    iconView
                    VStack(alignment: .leading, spacing: CESpace.s) {
                        texts(detailFitsAnyWidth: false)
                        actionButton(actionTitle, action)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.vertical, 12).padding(.horizontal, 14)
            }
        } else {
            HStack(alignment: .top, spacing: 10) {
                iconView
                texts(detailFitsAnyWidth: false)
                Spacer(minLength: 6)
                if let actionTitle, let action { actionButton(actionTitle, action) }
            }
            .padding(.vertical, 12).padding(.leading, 14).padding(.trailing, actionTitle != nil ? 10 : 14)
        }
    }

    private var iconView: some View {
        Image(systemName: icon).font(CEFont.rowTitle).foregroundStyle(tone.color).padding(.top, 1)
    }

    private func texts(detailFitsAnyWidth: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineSpacing(CELeading.title)
                .fixedSize(horizontal: false, vertical: true)
                .layoutProbe("notice.title")
            if let detail, !detail.isEmpty {
                let text = Text(detail).font(CEFont.note).foregroundStyle(CE.ink2).lineSpacing(CELeading.note)
                    .fixedSize(horizontal: false, vertical: true)
                    .layoutProbe("notice.detail")
                if detailFitsAnyWidth { NoIdealWidth { text } } else { text }
            }
        }
    }

    private func actionButton(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(title, action: action).ceSecondaryButton().controlSize(.small).disabled(actionDisabled)
            .layoutProbe("notice.action")
    }
}

/// 이상적인 너비(너비 없이 묻는 것, ViewThatFits 의 맞음 판정)에만 0 이라 답하고, 실제 배치는 속 부품 그대로 한다.
/// 꺾여도 되는 긴 글이 '한 줄에 들어가는가' 판정에 끼지 않게 한다(InlineNotice.wrapsAction).
private struct NoIdealWidth: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        guard proposal.width != nil else { return CGSize(width: 0, height: child.sizeThatFits(.unspecified).height) }
        return child.sizeThatFits(proposal)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, anchor: .topLeading,
                              proposal: ProposedViewSize(width: proposal.width ?? bounds.width, height: proposal.height))
    }
}

// MARK: - Brand

/// The app icon as a small tile next to the IAMCEO wordmark (sidebar, connection screen). `BrandMark` is an image set
/// made from the app icon; app icon sets themselves cannot be loaded by name on iOS.
struct BrandMark: View {
    var size: CGFloat = 22
    var body: some View {
        let tile = RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
        Image(decorative: "BrandMark")
            .resizable()
            .interpolation(.high)
            .frame(width: size, height: size)
            .clipShape(tile)
            .overlay { tile.strokeBorder(CE.wash.opacity(0.14), lineWidth: 0.5) }
            .shadow(color: CE.isStandard ? CE.violet.opacity(0.45) : CE.shadow.opacity(CE.borderless ? 0 : CE.style.dark ? 0.4 : 0.12), radius: 5, y: 1)
            .accessibilityHidden(true)
    }
}

// MARK: - Sheet (popup) frame

/// The one quiet round close button (×) of drawers and sheets: 26pt white-tint circle, no focus ring, Esc closes.
/// iPhone keeps a 44pt hit target around the visible circle.
struct CECloseButton: View {
    var label = String(localized: "닫기")
    var escapeCloses = true
    /// The tooltip; nil = the label with its shortcut.
    var help: String? = nil
    let action: () -> Void
    var body: some View {
        let button = Button(action: action) { Image(systemName: "xmark").font(.ceSystem(size: 10, weight: .bold)) }
            .buttonStyle(CECloseButtonStyle())
            .focusEffectDisabled()
            #if os(macOS)
            .help(help ?? (escapeCloses ? "\(label) (esc)" : "\(label) (⌘W)"))
            #else
            .help(help ?? (escapeCloses ? "\(label) (esc)" : label))
            #endif
            .accessibilityLabel(label)
        if escapeCloses { button.keyboardShortcut(.cancelAction) } else { button }
    }
}

private struct CECloseButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { CloseBody(configuration: configuration) }
    private struct CloseBody: View {
        let configuration: ButtonStyleConfiguration
        @State private var hovering = false
        var body: some View {
            configuration.label
                .foregroundStyle(hovering ? CE.ink : CE.ink2)
                .frame(width: 26, height: 26)
                .background(CE.wash.opacity(configuration.isPressed ? 0.14 : hovering ? 0.1 : 0.06), in: Circle())
                .overlay { if !CE.borderless { Circle().strokeBorder(CE.wash.opacity(0.07)) } }
                .frame(minWidth: isMac ? nil : 44, minHeight: isMac ? nil : 44)
                .contentShape(Rectangle())
                .onHover { hovering = $0 }
        }
    }
}

/// Surface of every popup: the card's deep violet, darker toward the bottom, one faint violet light at the top
/// left. No aurora blobs (they read as stains in a small window) and no material (it greys the colour).
struct CESheetBackground: View {
    var body: some View {
        ZStack {
            if CE.isStandard {
                LinearGradient(colors: [Color(hex: 0x19132F), Color(hex: 0x0F0B20)], startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [CE.violet.opacity(0.16), .clear], center: UnitPoint(x: 0.12, y: 0), startRadius: 0, endRadius: 380)
            } else {
                // Other themes: the theme's background, the colour its cards stand on.
                CE.bg
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Every popup (sheet) uses this frame instead of NavigationStack + a system toolbar.
/// - Header: optional icon tile, title, optional one-line subtitle, `CECloseButton` (Esc).
/// - Body: on Mac the sheet's height follows the content and scrolls only past `maxBodyHeight`; `scrolls: false`
///   hands the body the space as is (a terminal, a reader) and the caller sizes it.
/// - Footer (optional): right-aligned buttons on a slightly darker band. `ceSecondaryButton` for 닫기/취소/다시 확인,
///   one `ceProminentButton` (with `.keyboardShortcut(.defaultAction)`) for the main action. Never system-tinted buttons.
/// iPhone: the same body and footer in a NavigationStack with an inline title and a trailing close button.
extension EnvironmentValues {
    /// 0.3.4: iPhone 시트를 시스템 시트 바탕(iOS 26 유리) 그대로 둔다.
    @Entry var systemSheet = false
}
struct CESheet<Content: View, Footer: View>: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.systemSheet) private var systemSheet
    let title: String
    var subtitle: String?
    var icon: String?
    var width: CGFloat
    var maxBodyHeight: CGFloat
    var scrolls: Bool
    var flexibleWidth: Bool
    var escapeCloses: Bool
    var onClose: (() -> Void)?
    /// 상태에 따라 아래 줄이 없을 수 있는 시트(목록 결재의 답 시트)는 여기서 끈다.
    var showsFooter: Bool
    private let content: Content
    private let footer: Footer
    @State private var bodyHeight: CGFloat = 0

    init(_ title: String, subtitle: String? = nil, icon: String? = nil, width: CGFloat = 520, maxBodyHeight: CGFloat = 620,
         scrolls: Bool = true, flexibleWidth: Bool = false, escapeCloses: Bool = true, showsFooter: Bool = true, onClose: (() -> Void)? = nil,
         @ViewBuilder content: () -> Content, @ViewBuilder footer: () -> Footer) {
        self.title = title; self.subtitle = subtitle; self.icon = icon; self.width = width
        self.maxBodyHeight = maxBodyHeight; self.scrolls = scrolls; self.flexibleWidth = flexibleWidth; self.escapeCloses = escapeCloses; self.showsFooter = showsFooter; self.onClose = onClose
        self.content = content(); self.footer = footer()
    }

    private var hasFooter: Bool { showsFooter && Footer.self != EmptyView.self }
    private func close() { if let onClose { onClose() } else { dismiss() } }

    var body: some View {
        #if os(macOS)
        VStack(spacing: 0) {
            header
                .padding(.leading, 22).padding(.trailing, 16)
                .padding(.top, 18).padding(.bottom, 14)
            if scrolls {
                ScrollView {
                    content
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 22)
                        .padding(.top, 2)
                        .padding(.bottom, hasFooter ? 16 : 22)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { bodyHeight = $0 }
                }
                .scrollBounceBehavior(.basedOnSize)
                .scrollIndicators(.automatic)
                .frame(height: bodyHeight > 0 ? min(bodyHeight, maxBodyHeight) : nil)
            } else {
                content
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .padding(.horizontal, 22)
                    .padding(.bottom, hasFooter ? 16 : 22)
            }
            if hasFooter { footerBar }
        }
        .frame(width: flexibleWidth ? nil : width)
        .frame(maxWidth: flexibleWidth ? .infinity : nil)
        .foregroundStyle(CE.ink)
        .background { CESheetBackground() }
        #else
        NavigationStack {
            Group {
                if scrolls {
                    ScrollView {
                        VStack(alignment: .leading, spacing: CESpace.m) {
                            if let subtitle { Text(subtitle).font(CEFont.secondary).foregroundStyle(CE.ink2) }
                            content
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(16)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                } else {
                    content.padding(.horizontal, 16).padding(.top, 8)
                }
            }
            .foregroundStyle(CE.ink)
            // 깔끔: 뒤 대화가 비치지 않는 단색 바탕.
            .background { if !systemSheet || CE.borderless { CESheetBackground() } }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SystemCloseButton { close() }
                }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) { if hasFooter { footerBar } }
        }
        .closesForNotification { dismiss() }
        #endif
    }

    private var header: some View {
        HStack(alignment: .center, spacing: 12) {
            if let icon {
                let tile = RoundedRectangle(cornerRadius: CERadius.r(9), style: .continuous)
                Image(systemName: icon)
                    .font(.ceSystem(size: 14, weight: .semibold))
                    .foregroundStyle(CE.accent)
                    .frame(width: 32, height: 32)
                    .background(CE.borderless ? CE.chipBg : CE.violet.opacity(0.16), in: tile)
                    .overlay { if !CE.borderless { tile.strokeBorder(CE.violet.opacity(0.3)) } }
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(CEFont.title).foregroundStyle(CE.ink).lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                if let subtitle {
                    Text(subtitle).font(CEFont.meta).foregroundStyle(CE.ink2).lineSpacing(CELeading.meta).lineLimit(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 12)
            CECloseButton(escapeCloses: escapeCloses) { close() }
        }
    }

    private var footerBar: some View {
        HStack(spacing: 8) {
            Spacer(minLength: 0)
            footer
        }
        .padding(.horizontal, isMac ? 22 : 16)
        .padding(.vertical, isMac ? 14 : 10)
        .background(CE.isStandard ? Color.black.opacity(0.22) : CE.borderless ? CE.bg : CE.surfaceAlt)
        .overlay(alignment: .top) { if !CE.borderless { Rectangle().fill(CE.line).frame(height: 1) } }
    }
}

extension CESheet where Footer == EmptyView {
    init(_ title: String, subtitle: String? = nil, icon: String? = nil, width: CGFloat = 520, maxBodyHeight: CGFloat = 620,
         scrolls: Bool = true, escapeCloses: Bool = true, onClose: (() -> Void)? = nil, @ViewBuilder content: () -> Content) {
        self.init(title, subtitle: subtitle, icon: icon, width: width, maxBodyHeight: maxBodyHeight, scrolls: scrolls, escapeCloses: escapeCloses,
                  onClose: onClose, content: content, footer: { EmptyView() })
    }
}

struct CompactEmpty: View {
    let icon: String
    let title: String
    var detail: String? = nil
    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon).font(CEFont.rowTitle).foregroundStyle(CE.ink3).frame(width: 18)
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(CEFont.rowTitle).foregroundStyle(CE.ink)
                if let detail {
                    Text(detail).font(CEFont.secondary).foregroundStyle(CE.ink2).lineSpacing(CELeading.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, CESpace.s)
    }
}

/// Markdown as the old web board drew it (GitHub style), with its typography: body text at `size` (15 by default)
/// with a 1.65 line height, 0.7em between blocks, headings at 1.3 / 1.18 / 1.06em with room above them. Blocks:
/// headings, paragraphs, nested and numbered lists with task boxes, block quotes, rules, fenced code, and pipe tables
/// drawn as a real grid. Inline: bold, italic, `code` (a faint chip), links and ~~strikethrough~~; a single `~` stays a
/// tilde ("0.0~3.9" is a range, never a strike). Sizes follow Dynamic Type on iPhone.
extension EnvironmentValues {
    /// Markdown drawn on the violet "mine" bubble (web .th-mine .md): dark code chips and boxes, a white quote bar,
    /// lilac quote text and list markers, since the default faint white details vanish on violet.
    @Entry var markdownOnAccent = false
    /// 0.3.4: 메신저 말풍선은 길게 누르기를 메뉴가 쓰므로 글을 끌어 고르지 않는다.
    @Entry var markdownSelectable = true
}

struct MarkdownText: View {
    @Environment(\.markdownOnAccent) private var onAccent
    @Environment(\.markdownSelectable) private var selectable
    let text: String
    /// When the body opens with `# <this title>` (documents repeat their own title), that heading is not drawn again.
    var omitTitle: String?
    @ScaledMetric private var size: CGFloat
    /// 글자 크기 설정으로 키우기 전의 크기. 인용문 안의 글에는 이것을 넘긴다(`size` 를 넘기면 iPhone 에서 두 번 커진다).
    let baseSize: CGFloat
    /// 인용문 안으로 몇 번 들어왔는가.
    private let quoteDepth: Int
    /// '>' 가 이보다 깊게 겹치면 더 들어가지 않고 남은 글을 그대로 보인다. 뷰가 끝없이 깊어지지 않게 한다.
    static let maxQuoteDepth = 8

    /// The web line height (1.65 for documents and chat; inbox and home details use 1.6 / 1.55).
    private let lineHeight: CGFloat

    init(text: String, size: CGFloat = 15, lineHeight: CGFloat = 1.65, omitTitle: String? = nil, quoteDepth: Int = 0) {
        self.text = text
        self.omitTitle = omitTitle
        self.lineHeight = lineHeight
        self.quoteDepth = quoteDepth
        baseSize = size
        _size = ScaledMetric(wrappedValue: size, relativeTo: .subheadline)
    }

    /// Extra space between two lines of one paragraph: the web line height over the system font's own ~1.2.
    private var leading: CGFloat { CELeading.spacing(size, lineHeight) }
    /// On the owner's bubble in a theme other than the default: the bubble's own text colours (the bubble may be light
    /// in a dark theme, as in 말랑's pink one). The default theme keeps 0.2.10's colours, all near white.
    private var onBubble: Bool { onAccent && !CE.isStandard }

    var body: some View {
        VStack(alignment: .leading, spacing: (size * 0.7).rounded()) {
            ForEach(Array(visibleBlocks.enumerated()), id: \.offset) { index, block in
                switch block {
                case .heading(let level, let value):
                    Text(inline(value))
                        .font(.ceSystem(size: headingSize(level), weight: .semibold))
                        .tracking(-0.15)
                        .lineSpacing((size * 0.2).rounded())
                        .foregroundStyle(onBubble ? CE.palette.onOwnerBubble : level >= 4 ? CE.ink2 : CE.ink)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, index == 0 ? 0 : (size * (level <= 2 ? 0.55 : 0.4)).rounded())
                        .accessibilityAddTraits(.isHeader)
                case .code(let value):
                    let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
                    ScrollView(.horizontal, showsIndicators: false) {
                        Text(value).font(.ceSystem(size: (size * 0.87).rounded(), design: .monospaced))
                            .lineSpacing((size * 0.3).rounded())
                            .foregroundStyle(onBubble ? CE.palette.onOwnerBubble : CE.isStandard ? CE.ink2 : CE.codeText)
                            .padding(.horizontal, 14).padding(.vertical, 12)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(!CE.isStandard ? (onAccent ? CE.palette.ownerCode : CE.palette.codeBg)
                                : onAccent ? Color(red: 9 / 255, green: 7 / 255, blue: 19 / 255).opacity(0.5)
                                         : Color(red: 5 / 255, green: 4 / 255, blue: 11 / 255).opacity(0.55), in: shape)
                    .overlay { shape.strokeBorder(CE.line) }
                case .list(let items):
                    VStack(alignment: .leading, spacing: (size * 0.25).rounded()) {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, item in listRow(item) }
                    }
                case .quote(let value) where quoteDepth >= Self.maxQuoteDepth:
                    Text(inline(value)).font(.ceSystem(size: size)).lineSpacing(leading)
                        .fixedSize(horizontal: false, vertical: true)
                case .quote(let value):
                    HStack(alignment: .top, spacing: 12) {
                        RoundedRectangle(cornerRadius: CERadius.r(1)).fill(onBubble ? CE.palette.onOwnerBubble.opacity(0.5) : onAccent ? CE.wash.opacity(0.5) : CE.accent.opacity(0.7)).frame(width: 2)
                        MarkdownText(text: value, size: baseSize, lineHeight: lineHeight, quoteDepth: quoteDepth + 1)
                            .foregroundStyle(onBubble ? CE.palette.ownerMuted : onAccent ? Color(hex: 0xE6DFFF) : CE.ink2)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                case .rule:
                    Rectangle().fill(CE.line).frame(height: 1).padding(.vertical, (size * 0.2).rounded())
                case .table(let table):
                    MarkdownTableView(table: table, size: (size * 0.93).rounded())
                case .paragraph(let value):
                    Text(inline(value)).font(.ceSystem(size: size)).lineSpacing(leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .chatSelectable(selectable)
        .frame(maxWidth: .infinity, alignment: .leading)
        .modifier(LocalFilePresentation())
    }

    /// One item: the marker in a gutter (1.35em, like the web list padding), the text wrapping beside it.
    @ViewBuilder private func listRow(_ item: ListItem) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Group {
                if let done = item.task {
                    Image(systemName: done ? "checkmark.square.fill" : "square")
                        .font(.ceSystem(size: size * 0.9)).foregroundStyle(onBubble ? CE.palette.onOwnerBubble : done ? CE.accent : CE.ink3)
                } else {
                    Text(item.marker).font(.ceSystem(size: item.marker.count > 1 ? size * 0.93 : size))
                        .foregroundStyle(onBubble ? CE.palette.ownerMuted : onAccent ? Color(hex: 0xDAD2FF) : CE.ink3)
                        .monospacedDigit()
                }
            }
            .frame(minWidth: (size * 1.35).rounded(), alignment: .leading)
            .padding(.trailing, item.marker.count > 2 ? 4 : 0)
            Text(inline(item.text)).font(.ceSystem(size: size)).lineSpacing(leading)
                .foregroundStyle(onBubble ? CE.palette.onOwnerBubble : item.task == true ? CE.ink2 : CE.ink)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, CGFloat(item.level) * (size * 1.35).rounded())
    }

    /// Inline markdown; on the violet bubble `code` sits on a dark chip (web .th-mine .md code rgb(9 7 19 / .35)).
    private func inline(_ value: String) -> AttributedString {
        var result = markdownInline(value)
        guard onAccent else { return result }
        for run in result.runs where run.inlinePresentationIntent?.contains(.code) == true {
            result[run.range].backgroundColor = CE.isStandard ? Color(red: 9 / 255, green: 7 / 255, blue: 19 / 255).opacity(0.35) : CE.palette.ownerCode
            if run.link == nil { result[run.range].foregroundColor = CE.palette.onOwnerBubble }
        }
        return result
    }

    private func headingSize(_ level: Int) -> CGFloat {
        switch level { case 1: (size * 1.3).rounded(); case 2: (size * 1.18).rounded(); case 3: (size * 1.06).rounded(); default: size }
    }

    private var visibleBlocks: [MarkdownBlock] {
        let all = MarkdownBlockCache.blocks(text)
        guard let title = omitTitle?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty,
              case .heading(1, let first)? = all.first,
              first.trimmingCharacters(in: .whitespacesAndNewlines) == title else { return all }
        return Array(all.dropFirst())
    }
}

struct MarkdownListItem: Equatable {
    let marker: String
    let text: String
    /// Nesting depth (two spaces or a tab per level).
    var level = 0
    /// A task box: nil for a plain item, else whether it is ticked.
    var task: Bool? = nil
}
private typealias ListItem = MarkdownListItem

struct MarkdownTable: Equatable {
    enum Align: Equatable { case leading, center, trailing }
    var header: [String]
    var align: [Align]
    var rows: [[String]]
}

/// 같은 글의 해석을 기억한다. 폭이 바뀔 때마다 대화와 자료의 본문이 다시 셈되므로 그때마다 새로 해석하지 않게 한다.
/// 기억이 모자라면 시스템이 오래된 것부터 버린다.
enum MarkdownBlockCache {
    private final class Box { let blocks: [MarkdownBlock]; init(_ blocks: [MarkdownBlock]) { self.blocks = blocks } }
    nonisolated(unsafe) private static let cache: NSCache<NSString, Box> = {
        let cache = NSCache<NSString, Box>()
        cache.countLimit = 400
        cache.totalCostLimit = 8_000_000
        return cache
    }()
    static func blocks(_ text: String) -> [MarkdownBlock] {
        let key = text as NSString
        if let hit = cache.object(forKey: key) { return hit.blocks }
        let made = MarkdownBlock.parse(text)
        cache.setObject(Box(made), forKey: key, cost: key.length)
        return made
    }
}

enum MarkdownBlock: Equatable {
    case heading(Int, String), code(String), list([MarkdownListItem]), quote(String), rule, table(MarkdownTable), paragraph(String)

    static func parse(_ text: String) -> [MarkdownBlock] {
        var result: [MarkdownBlock] = []
        var paragraph: [String] = []
        var list: [MarkdownListItem] = []
        var quote: [String] = []
        var code: [String]? = nil
        func flush() {
            if !paragraph.isEmpty { result.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
            if !list.isEmpty { result.append(.list(list)); list = [] }
            if !quote.isEmpty { result.append(.quote(quote.joined(separator: "\n"))); quote = [] }
        }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var i = 0
        while i < lines.count {
            let raw = lines[i]
            let line = raw.trimmingCharacters(in: .whitespaces)
            defer { i += 1 }
            if line.hasPrefix("```") || line.hasPrefix("~~~") {
                if let current = code { result.append(.code(current.joined(separator: "\n"))); code = nil }
                else { flush(); code = [] }
                continue
            }
            if code != nil { code?.append(raw); continue }
            if line.isEmpty { flush(); continue }
            // A pipe table: a row of cells, then a separator row of dashes.
            if line.contains("|"), i + 1 < lines.count, let align = separator(lines[i + 1]) {
                let header = cells(line)
                if header.count == align.count || (header.count > 0 && align.count > 0) {
                    flush()
                    let width = max(header.count, align.count)
                    var rows: [[String]] = []
                    var j = i + 2
                    while j < lines.count {
                        let next = lines[j].trimmingCharacters(in: .whitespaces)
                        guard !next.isEmpty, next.contains("|") else { break }
                        rows.append(pad(cells(next), to: width))
                        j += 1
                    }
                    result.append(.table(MarkdownTable(header: pad(header, to: width), align: pad(align, to: width, with: .leading), rows: rows)))
                    i = j - 1
                    continue
                }
            }
            if line.hasPrefix(">") {
                if !paragraph.isEmpty || !list.isEmpty { flush() }
                var inner = String(line.dropFirst())
                if inner.hasPrefix(" ") { inner.removeFirst() }
                quote.append(inner)
                continue
            }
            if !quote.isEmpty { flush() }
            if isRule(line) { flush(); result.append(.rule); continue }
            if let heading = heading(line) { flush(); result.append(heading); continue }
            if let item = listItem(raw) {
                if !paragraph.isEmpty { result.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
                list.append(item)
                continue
            }
            if !list.isEmpty {
                // An indented line under a list item continues that item.
                if raw.hasPrefix("  ") || raw.hasPrefix("\t"), var last = list.popLast() {
                    last = MarkdownListItem(marker: last.marker, text: last.text + "\n" + line, level: last.level, task: last.task)
                    list.append(last)
                    continue
                }
                result.append(.list(list)); list = []
            }
            paragraph.append(line)
        }
        if let code { result.append(.code(code.joined(separator: "\n"))) }
        flush()
        return result
    }

    static func heading(_ line: String) -> MarkdownBlock? {
        let hashes = line.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes), line.dropFirst(hashes).hasPrefix(" ") else { return nil }
        var title = line.dropFirst(hashes + 1).trimmingCharacters(in: .whitespaces)
        // Closing hashes ("## Title ##") are not part of the title.
        while title.hasSuffix("#") { title.removeLast() }
        return .heading(hashes, title.trimmingCharacters(in: .whitespaces))
    }

    static func isRule(_ line: String) -> Bool {
        let compact = line.replacingOccurrences(of: " ", with: "")
        guard compact.count >= 3, let first = compact.first, "-*_".contains(first) else { return false }
        return compact.allSatisfy { $0 == first }
    }

    static func listItem(_ raw: String) -> MarkdownListItem? {
        let indent = raw.prefix { $0 == " " || $0 == "\t" }.reduce(0) { $0 + ($1 == "\t" ? 2 : 1) }
        let line = raw.trimmingCharacters(in: .whitespaces)
        let level = min(indent / 2, 4)
        var marker: String
        var rest: Substring
        if line.hasPrefix("- ") || line.hasPrefix("* ") || line.hasPrefix("+ ") || line.hasPrefix("• ") {
            marker = ["•", "◦", "▪"][min(level, 2)]
            rest = line.dropFirst(2)
        } else if let dot = line.firstIndex(where: { $0 == "." || $0 == ")" }), !line[..<dot].isEmpty, line[..<dot].count <= 3,
                  line[..<dot].allSatisfy(\.isNumber), line[line.index(after: dot)...].hasPrefix(" ") {
            marker = String(line[..<dot]) + "."
            rest = line[line.index(dot, offsetBy: 2)...]
        } else {
            return nil
        }
        var task: Bool?
        let lower = rest.lowercased()
        if lower.hasPrefix("[ ] ") || lower.hasPrefix("[x] ") {
            task = lower.hasPrefix("[x]")
            rest = rest.dropFirst(4)
            marker = ""
        }
        return MarkdownListItem(marker: marker, text: String(rest), level: level, task: task)
    }

    /// 두 줄이 표의 머리와 그 아래 구분 줄인가(위 `parse` 가 표로 읽는 조건과 같다).
    static func startsTable(_ line: String, _ next: String) -> Bool { line.contains("|") && separator(next) != nil }

    /// The alignment row of a pipe table ("|---|:-:|--:|"), or nil when the line is not one.
    private static func separator(_ raw: String) -> [MarkdownTable.Align]? {
        let line = raw.trimmingCharacters(in: .whitespaces)
        guard line.contains("-"), line.allSatisfy({ "|-: \t".contains($0) }) else { return nil }
        let parts = cells(line)
        guard !parts.isEmpty, parts.allSatisfy({ $0.contains("-") }) else { return nil }
        if !line.contains("|") && parts.count < 2 { return nil }
        return parts.map { part in
            let left = part.hasPrefix(":"), right = part.hasSuffix(":")
            return left && right ? .center : right ? .trailing : .leading
        }
    }

    /// The cells of a table row: split on `|` outside `code` and not escaped (`\|`), outer pipes dropped.
    private static func cells(_ line: String) -> [String] {
        var trimmed = line.trimmingCharacters(in: .whitespaces)
        if trimmed.hasPrefix("|") { trimmed.removeFirst() }
        if trimmed.hasSuffix("|") && !trimmed.hasSuffix("\\|") { trimmed.removeLast() }
        var result: [String] = []
        var current = ""
        var inCode = false
        var escaped = false
        for ch in trimmed {
            if escaped { current.append(ch == "|" ? "|" : "\\\(ch)"); escaped = false; continue }
            if ch == "\\" { escaped = true; continue }
            if ch == "`" { inCode.toggle() }
            if ch == "|" && !inCode { result.append(current.trimmingCharacters(in: .whitespaces)); current = ""; continue }
            current.append(ch)
        }
        if escaped { current.append("\\") }
        result.append(current.trimmingCharacters(in: .whitespaces))
        return result
    }

    private static func pad<T>(_ values: [T], to count: Int, with filler: T) -> [T] {
        values.count >= count ? Array(values.prefix(count)) : values + Array(repeating: filler, count: count - values.count)
    }
    private static func pad(_ values: [String], to count: Int) -> [String] { pad(values, to: count, with: "") }
}

/// Inline markdown for Text: bold, italic, `code` (monospaced on a faint chip), links and ~~strikethrough~~. A single
/// `~` is kept as a tilde: Apple's parser would strike out everything between two of them ("0.0~3.9 ... 3.9~7.3").
/// `style` 은 글자 색을 정하는 테마다. 화면 밖에서 미리 해석할 때(LaunchText)는 주 스레드에서 읽어 둔 것을 넘긴다.
func markdownInline(_ value: String, style: ThemeStyle = CE.style) -> AttributedString {
    // 같은 문단은 다시 그릴 때마다 다시 해석하지 않는다(대화·자료는 스크롤할 때마다 본문을 다시 계산한다).
    guard value.utf8.count <= 4_000 else { return markdownInlineUncached(value, style: style) }
    // 테마마다 글자 색이 다르므로 테마 열쇠를 붙여 기억한다(바꾼 테마가 옛 색을 꺼내 쓰지 않게).
    return MarkdownInlineCache.shared.value(style.key + "\u{1}" + value) { markdownInlineUncached(value, style: style) }
}

private final class MarkdownInlineCache: @unchecked Sendable {
    static let shared = MarkdownInlineCache()
    private final class Box { let text: AttributedString; init(_ text: AttributedString) { self.text = text } }
    /// 가득 차도 한꺼번에 비우지 않는다. 긴 대화를 넘기다가 보이는 글을 모두 다시 해석하는 일이 없게 한다.
    private let values: NSCache<NSString, Box> = {
        let cache = NSCache<NSString, Box>()
        cache.countLimit = 2_000
        cache.totalCostLimit = 4_000_000
        return cache
    }()
    func value(_ key: String, make: () -> AttributedString) -> AttributedString {
        let key = key as NSString
        if let hit = values.object(forKey: key) { return hit.text }
        let made = make()
        values.setObject(Box(made), forKey: key, cost: key.length)
        return made
    }
}

func markdownInlineUncached(_ value: String, style: ThemeStyle = CE.style) -> AttributedString {
    let source = markdownEscapingSingleTildes(value)
    var result = (try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
        ?? AttributedString(value)
    for run in result.runs where run.inlinePresentationIntent?.contains(.code) == true {
        result[run.range].backgroundColor = style.isStandard ? style.palette.wash.opacity(0.08) : style.palette.chipBg
        result[run.range].foregroundColor = style.isStandard ? style.palette.ink : style.palette.codeText
    }
    return LocalFileLinks.applying(to: result, style: style)
}

/// `\~` for every tilde that is not part of a `~~` pair, outside `code` spans (where a backslash would show).
func markdownEscapingSingleTildes(_ value: String) -> String {
    guard value.contains("~") else { return value }
    let chars = Array(value)
    var out = ""
    out.reserveCapacity(chars.count + 8)
    var codeFence = 0
    var i = 0
    while i < chars.count {
        let ch = chars[i]
        if ch == "`" {
            var run = 0
            while i < chars.count, chars[i] == "`" { run += 1; i += 1 }
            out.append(String(repeating: "`", count: run))
            if codeFence == 0 { codeFence = run } else if codeFence == run { codeFence = 0 }
            continue
        }
        if ch == "\\", i + 1 < chars.count {
            out.append(ch); out.append(chars[i + 1]); i += 2
            continue
        }
        if ch == "~" && codeFence == 0 {
            let paired = (i + 1 < chars.count && chars[i + 1] == "~") || (i > 0 && chars[i - 1] == "~")
            out.append(paired ? "~" : "\\~")
            i += 1
            continue
        }
        out.append(ch)
        i += 1
    }
    return out
}

/// A pipe table as a grid: a tinted header row, hairlines between rows and columns, cells wrapping inside columns sized
/// to their content (shrunk in proportion when the table is wider than the space, stretched to fill it otherwise).
private struct MarkdownTableView: View {
    @Environment(\.markdownOnAccent) private var onAccent
    let table: MarkdownTable
    /// Cell text size (the web's .93em).
    let size: CGFloat

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.control, style: .continuous)
        let columns = table.header.count
        MarkdownTableLayout(columns: columns, floor: (size * 4).rounded()) {
            ForEach(0..<columns, id: \.self) { c in
                cell(table.header[c], row: 0, column: c, header: true)
            }
            ForEach(Array(table.rows.enumerated()), id: \.offset) { r, row in
                ForEach(0..<columns, id: \.self) { c in
                    cell(row[c], row: r + 1, column: c, header: false)
                }
            }
        }
        .background(CE.wash.opacity(0.02))
        .clipShape(shape)
        .overlay { shape.strokeBorder(CE.line) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("표, \(table.rows.count)행 \(columns)열")
    }

    private func cell(_ value: String, row: Int, column: Int, header: Bool) -> some View {
        let align = table.align.indices.contains(column) ? table.align[column] : .leading
        let frameAlign: Alignment = align == .center ? .top : align == .trailing ? .topTrailing : .topLeading
        let textAlign: TextAlignment = align == .center ? .center : align == .trailing ? .trailing : .leading
        return Text(markdownInline(value))
            .font(.ceSystem(size: size, weight: header ? .semibold : .regular))
            .foregroundStyle(onAccent && !CE.isStandard ? CE.palette.onOwnerBubble : CE.ink)
            .multilineTextAlignment(textAlign)
            .lineSpacing((size * 0.35).rounded())
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 10).padding(.vertical, 7)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: frameAlign)
            .background(header ? CE.wash.opacity(0.04) : Color.clear)
            .overlay(alignment: .top) { if row > 0 { Rectangle().fill(CE.line).frame(height: 1) } }
            .overlay(alignment: .leading) { if column > 0 { Rectangle().fill(CE.line).frame(width: 1) } }
    }
}

/// Column widths for a markdown table, like a browser's auto table layout. The result never adds up to more than the
/// space offered: a table wider than the phone would push the whole page sideways and clip both edges.
enum MarkdownTableColumns {
    static func widths(ideal natural: [CGFloat], floor: CGFloat, available: CGFloat?) -> [CGFloat] {
        let ideal = natural.map { max($0, floor) }
        guard let available, available.isFinite, available > 0, !ideal.isEmpty else { return ideal }
        let total = ideal.reduce(0, +)
        if total <= available {
            // Stretch to fill the width, in proportion to each column's natural size.
            return ideal.map { $0 * available / max(total, 1) }
        }
        // Not even the floors fit: equal columns that add up to the space.
        guard available > CGFloat(ideal.count) * floor else { return ideal.map { _ in available / CGFloat(ideal.count) } }
        var result = Array(repeating: CGFloat(0), count: ideal.count)
        var open = Set(ideal.indices)
        var remaining = available
        // A column that fits within an even share keeps its natural width (a short "15.6~18.0" never wraps).
        var settled = true
        while settled && !open.isEmpty {
            settled = false
            let share = remaining / CGFloat(open.count)
            for i in open.sorted() where ideal[i] <= share {
                result[i] = ideal[i]
                remaining -= ideal[i]
                open.remove(i)
                settled = true
            }
        }
        // The wide ones split what is left in proportion to their natural widths. A column whose share falls under the
        // floor is held at the floor, and the others share what remains after it, so the total stays exact.
        while !open.isEmpty {
            let openIdeal = max(open.reduce(CGFloat(0)) { $0 + ideal[$1] }, 1)
            let pinned = open.filter { remaining * ideal[$0] / openIdeal < floor }
            if pinned.isEmpty {
                for i in open { result[i] = remaining * ideal[i] / openIdeal }
                break
            }
            for i in pinned {
                result[i] = floor
                remaining -= floor
                open.remove(i)
            }
        }
        return result
    }
}

/// Lays out table cells (row-major, `columns` per row). Column widths follow the widest cell of each column (capped),
/// stretched to fill the width or shrunk in proportion down to a floor; each row is as tall as its tallest cell.
private struct MarkdownTableLayout: Layout {
    let columns: Int
    /// The narrowest a column gets (the web's min-width 4em), and the widest its natural size counts as.
    var floor: CGFloat = 56
    private let cap: CGFloat = 460

    struct Cache {
        var ideal: [CGFloat] = []
        /// 마지막으로 잰 칸 폭과 그 줄 높이. 재기와 놓기가 한 번 잰 것을 함께 쓴다.
        var widths: [CGFloat] = []
        var heights: [CGFloat] = []
    }

    func makeCache(subviews: Subviews) -> Cache {
        var ideal = Array(repeating: CGFloat(0), count: max(columns, 1))
        for (i, subview) in subviews.enumerated() where columns > 0 {
            let w = subview.sizeThatFits(.unspecified).width
            ideal[i % columns] = max(ideal[i % columns], min(w, cap))
        }
        return Cache(ideal: ideal)
    }

    private func widths(_ available: CGFloat?, cache: Cache) -> [CGFloat] {
        MarkdownTableColumns.widths(ideal: cache.ideal, floor: floor, available: available)
    }

    private func rowHeights(_ widths: [CGFloat], subviews: Subviews, cache: inout Cache) -> [CGFloat] {
        guard columns > 0 else { return [] }
        if cache.widths == widths, !cache.heights.isEmpty { return cache.heights }
        let rows = (subviews.count + columns - 1) / columns
        var heights = Array(repeating: CGFloat(0), count: rows)
        for (i, subview) in subviews.enumerated() {
            let h = subview.sizeThatFits(ProposedViewSize(width: widths[i % columns], height: nil)).height
            heights[i / columns] = max(heights[i / columns], h)
        }
        cache.widths = widths; cache.heights = heights
        return heights
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) -> CGSize {
        let w = widths(proposal.width, cache: cache)
        return CGSize(width: w.reduce(0, +), height: rowHeights(w, subviews: subviews, cache: &cache).reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Cache) {
        let w = widths(bounds.width, cache: cache)
        let h = rowHeights(w, subviews: subviews, cache: &cache)
        var y = bounds.minY
        for row in h.indices {
            var x = bounds.minX
            for column in 0..<columns {
                let i = row * columns + column
                guard i < subviews.count else { break }
                subviews[i].place(at: CGPoint(x: x, y: y), anchor: .topLeading,
                                  proposal: ProposedViewSize(width: w[column], height: h[row]))
                x += w[column]
            }
            y += h[row]
        }
    }
}

// MARK: - Time

/// 조용한 화면(이벤트가 없어 스냅샷이 적용되지 않는 동안)에서도 '방금 · n분 전 · n시간째 기다림'이 맞게 보이도록
/// 1분마다 올라가는 값. 본문에서 읽기만 하면 그 화면이 1분마다 다시 그려진다. 상태는 건드리지 않는다.
@MainActor @Observable final class MinuteClock {
    static let shared = MinuteClock()
    private(set) var minute = 0
    @ObservationIgnored private var task: Task<Void, Never>?
    private init() {
        task = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(60)) } catch { return }
                self?.tick()
            }
        }
    }
    func tick() { minute &+= 1 }
}

/// 'n분 전'·'n시간째'를 그리는 화면이 몸체 첫 줄에서 부른다. 1분이 지날 때와 상태를 새로 받을 때 그 화면을 다시 그린다.
/// 화면은 상태의 조각 값만 읽으므로, 부르지 않으면 대화 글처럼 상관없는 것이 바뀐 때에 시각이 옛 값으로 남는다.
/// Mac 의 숨은 탭(`ceTabVisible` 거짓)은 1분마다만 맞춘다. 다시 보일 때 몸체가 새로 계산된다.
@MainActor func followRelativeTimes(_ store: AppStore?, visible: Bool = true) {
    _ = MinuteClock.shared.minute
    if visible { _ = store?.stateRevision }
}

/// 날짜 문자열 파싱과 포매터 생성은 건당 수십~수백 µs라, 화면을 그릴 때마다 되풀이하지 않게 결과를 기억한다.
/// 뷰 본문과 백그라운드 양쪽에서 불리므로 잠금으로 보호한다. 결과는 기억하지 않을 때와 같다.
final class ISODateCache: @unchecked Sendable {
    static let shared = ISODateCache()
    private let lock = NSLock()
    private let limit: Int
    private let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    private let plain = ISO8601DateFormatter()
    private var dates: [String: Date?] = [:]
    private var formatters: [String: DateFormatter] = [:]
    /// 실제로 파싱한 횟수(시험용).
    private(set) var parses = 0

    init(limit: Int = 4096) { self.limit = max(1, limit) }

    func date(_ value: String) -> Date? {
        lock.lock(); defer { lock.unlock() }
        if let known = dates[value] { return known }
        parses += 1
        let date = fractional.date(from: value) ?? plain.date(from: value)
        if dates.count >= limit { dates.removeAll(keepingCapacity: true) }
        dates.updateValue(date, forKey: value)
        return date
    }

    func korean(_ date: Date, format: String) -> String {
        lock.lock(); defer { lock.unlock() }
        if let formatter = formatters[format] { return formatter.string(from: date) }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "ko_KR")
        // 기억해 둔 포매터도 시스템 시간대 변경을 따라간다.
        formatter.timeZone = .autoupdatingCurrent
        formatter.dateFormat = format
        formatters[format] = formatter
        return formatter.string(from: date)
    }

    /// 0.4.0 예약: 서버가 준 시간대로 읽는 날짜·시각.
    func zoned(_ date: Date, format: String, language: AppLanguage, zone: TimeZone) -> String {
        let locale = language.dateLocale, key = "\(zone.identifier)|\(locale.identifier)|\(format)"
        lock.lock(); defer { lock.unlock() }
        if let formatter = formatters[key] { return formatter.string(from: date) }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = zone
        formatter.dateFormat = format
        formatters[key] = formatter
        return formatter.string(from: date)
    }

    /// 영어 화면의 날짜 글자(완성도 4차 R): 템플릿을 영어 로케일과 기기 지역에 맞춰 푼다. 한국어 형식과 따로 기억한다.
    func english(_ date: Date, template: String) -> String {
        let locale = AppLanguage.en.dateLocale
        let key = "en|\(locale.identifier)|\(template)"
        lock.lock(); defer { lock.unlock() }
        if let formatter = formatters[key] { return formatter.string(from: date) }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = .autoupdatingCurrent
        formatter.setLocalizedDateFormatFromTemplate(template)
        formatters[key] = formatter
        return formatter.string(from: date)
    }
}

func parseISODate(_ value: String?) -> Date? {
    guard let value, !value.isEmpty else { return nil }
    return ISODateCache.shared.date(value)
}

/// 한국어 로케일의 고정 형식 날짜 글자. 포매터는 형식마다 한 번만 만든다.
func koFormatted(_ date: Date, _ format: String) -> String { ISODateCache.shared.korean(date, format: format) }

/// 24-hour Korean clock ("14:20"), independent of the system locale so the UI never mixes "PM" into Korean text.
/// 영어 화면은 기기 지역의 시각 관례를 따른다("2:20 PM").
func koTime(_ date: Date, seconds: Bool = false) -> String {
    appFormatted(date, ko: seconds ? "HH:mm:ss" : "HH:mm", en: seconds ? "jmmss" : "jmm")
}
func koDateTime(_ date: Date) -> String { appFormatted(date, ko: "yyyy년 M월 d일 HH:mm", en: "yMMMdjmm") }

func clockTime(_ value: String?) -> String {
    guard let date = parseISODate(value) else { return "" }
    return koTime(date)
}

/// Short Korean relative time for meta lines: 방금 · N분 전 · N시간 전 · 어제 14:20 · 11월 4일 · 2025년 3월 2일.
func relativeTime(_ value: String?, now: Date = Date()) -> String {
    guard let date = parseISODate(value) else { return "" }
    let seconds = now.timeIntervalSince(date)
    if seconds < 60 { return String(localized: "방금") }
    if seconds < 3600 { return String(localized: "\(Int(seconds / 60))분 전") }
    if seconds < 6 * 3600 { return String(localized: "\(Int(seconds / 3600))시간 전") }
    let calendar = Calendar.current
    if calendar.isDateInToday(date) { return koTime(date) }
    if calendar.isDateInYesterday(date) { return String(localized: "어제 \(koTime(date))") }
    if calendar.component(.year, from: date) == calendar.component(.year, from: now) {
        return appFormatted(date, ko: "M월 d일", en: "MMMd")
    }
    return appFormatted(date, ko: "yyyy년 M월 d일", en: "yMMMd")
}

/// '3분 전'·'3시간째'. 시각만 1분마다 혼자 바뀐다: 그 줄이 든 화면은 다시 셈하지 않는다.
enum RelativeTimeStyle: Sendable {
    /// 3분 전
    case ago
    /// 3시간째
    case waiting

    func text(_ iso: String?, now: Date = Date()) -> String {
        guard self == .waiting else { return relativeTime(iso, now: now) }
        guard let date = parseISODate(iso) else { return "" }
        let minutes = max(0, Int(now.timeIntervalSince(date) / 60))
        if minutes < 1 { return String(localized: "방금") }
        if minutes < 60 { return String(localized: "\(minutes)분째") }
        return minutes < 48 * 60 ? String(localized: "\(minutes / 60)시간째") : String(localized: "\(minutes / 1440)일째")
    }
}

struct RelativeTimeText: View {
    let iso: String?
    let style: RelativeTimeStyle
    init(_ iso: String?, style: RelativeTimeStyle = .ago) { self.iso = iso; self.style = style }
    var body: some View {
        let _ = MinuteClock.shared.minute
        Text(style.text(iso)).monospacedDigit()
    }
}

// MARK: - Lean list helpers (iteration 2)

/// Inset hairline between rows inside a glass panel.
struct RowDivider: View {
    var inset: CGFloat = 14
    // 밝은 Mac 깔끔: 회색 바탕에 맞춘 선은 흰 카드 위에서 진하다. 카드 속 줄 사이는 옅게.
    var body: some View { Rectangle().fill(CE.macClean && !CE.style.dark ? CE.wash.opacity(0.08) : CE.line).frame(height: 1).padding(.leading, inset) }
}

extension View {
    /// A 44pt touch target (iPhone) that does not make the line taller: the hit area grows by `slack` above and below
    /// while the layout keeps the label's own height, so a footer link sits as close to its bubble as plain text.
    func quietHitArea(_ slack: CGFloat = 12) -> some View {
        padding(.vertical, isMac ? 0 : slack).contentShape(Rectangle()).padding(.vertical, isMac ? 0 : -slack)
    }
}

/// A two-or-more way switch in the inbox's look (web .ibx-seg): a card-tinted capsule with a violet drop that slides to
/// the chosen item. Use it wherever a screen switches between views of the same content (결재함, 사무실/목록), so every
/// switch in the app looks and moves the same.
struct CESegmentPill<Value: Hashable>: View {
    @Binding var selection: Value
    let items: [(value: Value, title: String)]
    var stretch = true
    @Namespace private var drop
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(iOS)
    @Environment(\.dynamicTypeSize) private var typeSize
    #endif

    var body: some View {
        #if os(iOS)
        Group {
            // 시스템 구분 단추는 글자 크기 설정을 따라 커지지 않는다. 손쉬운 사용의 큰 글자에서만 Mac 과 같은 모양으로 그린다.
            if typeSize.isAccessibilitySize { pill } else {
                // 0.3.4: iPhone 은 시스템 구분 단추(iOS 26 에서는 유리 손잡이가 미끄러진다).
                Picker("", selection: $selection) { ForEach(items, id: \.value) { Text($0.title).tag($0.value) } }
                    .pickerStyle(.segmented).labelsHidden().controlSize(.large)
                    .fixedSize(horizontal: !stretch, vertical: false)
            }
        }
        .sensoryFeedback(.selection, trigger: selection)
        #else
        pill
        #endif
    }

    private var pill: some View {
        HStack(spacing: 2) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                CESegmentPillItem(title: item.title, selected: selection == item.value, stretch: stretch, drop: drop) {
                    selection = item.value
                }
            }
        }
        .animation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.82), value: selection)
        .padding(3)
        .cardPill()
        .fixedSize(horizontal: !stretch, vertical: false)
        .frame(maxWidth: stretch ? .infinity : nil, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
}

private struct CESegmentPillItem: View {
    let title: String
    let selected: Bool
    let stretch: Bool
    let drop: Namespace.ID
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Text(title)
                .font(isMac ? .ceSystem(size: 13.5, weight: .semibold) : CEFont.secondary.weight(.semibold))
                .foregroundStyle(selected ? CE.onSelection : hovering ? CE.ink : CE.ink2)
                .lineLimit(1).minimumScaleFactor(isMac ? 1 : 0.6)
                .padding(.horizontal, stretch ? 8 : 14).padding(.vertical, isMac ? 0 : 6)
                .frame(maxWidth: stretch ? .infinity : nil, minHeight: isMac ? 34 : 44)
                .background {
                    if selected {
                        CECapsule().fill(CE.macClean ? CE.switchThumb : CE.borderless ? CE.style.dark ? CE.wash.opacity(0.16) : CE.bg : CE.selectionFill).padding(CE.borderless ? 2 : 0)
                            .overlay { CECapsule().strokeBorder(CE.selectionLine, lineWidth: CE.borderWidth) }
                            .shadow(color: CE.isStandard ? CE.violet.opacity(0.45) : .clear, radius: 10, y: 2)
                            .matchedGeometryEffect(id: "drop", in: drop)
                    }
                }
                .contentShape(CECapsule())
                .animation(.linear(duration: 0.12), value: hovering)
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}
