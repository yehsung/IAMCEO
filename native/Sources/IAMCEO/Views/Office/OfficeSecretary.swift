import SwiftUI

// 0.4.0: 비서의 자리. 앞이 막힌 안내 접수대 뒤에 그 프로젝트가 고른 아잉이가 앉아 있다. 팀장과 달리 색으로 상태를 말하지 않는다:
// 쉴 때도 제 색이고, 표정과 앞판의 말풍선 간판이 상태를 보인다(일하면 점이 차례로 켜지고, 답을 기다리면 주황이 된다).
//
// 아잉이는 도트가 아니라 앱의 다른 화면과 같은 그림이다. 가구만 도트로 남아 그 앞을 가린다. 그림은
// 화면에 보일 크기로, 가구는 도트 한 칸을 화소 하나로 한 번만 굳혀 두고, 매 프레임에는 그 두 장을 놓기만 한다.

/// 한 순간의 모습. 값이 같으면 같은 그림이다.
struct OfficeSecretaryPose: Hashable, Sendable {
    enum Sign: Hashable, Sendable {
        /// 점 셋이 모두 또렷하다.
        case quiet
        /// 답이나 승인을 기다린다(주황).
        case waiting
        /// 말하는 중: 켜진 점의 차례. nil 이면 셋 다 흐리다.
        case talking(Int?)
    }
    /// 표정은 앱에 있는 두 장뿐이다. 어느 상태에 어느 얼굴인지는 대화 머리의 아잉이와 같다(오류와 승인 창 앞에서 걱정한다).
    var mood = SecretaryCharacter.Mood.calm
    var sign = Sign.quiet
    /// 접수대 뒤로 내려앉아 어두워진다.
    var asleep = false
    /// 일하는 동안의 숨(0~1).
    var breath = 0.0

    /// 숨 한 번(초). 1초에 두 번만 그리는 '현황' 칸에서도 끊겨 보이지 않게 천천히 쉰다.
    static let breathPeriod = 3.6

    /// 시각 `t` 의 모습. `still`(움직임 줄이기)이면 숨을 멈추고, 간판은 가운데 점만 켜 둔다.
    static func at(_ mood: OfficeSeatMood, t: Double, phase: Double, still: Bool) -> OfficeSecretaryPose {
        switch mood {
        case .working:
            guard !still else { return OfficeSecretaryPose(sign: .talking(1)) }
            let dot = Int(t * 3) % 4
            return OfficeSecretaryPose(sign: .talking(dot == 3 ? nil : dot), breath: (1 - cos((t / breathPeriod + phase) * 2 * .pi)) / 2)
        case .waiting: return OfficeSecretaryPose(sign: .waiting)
        case .blocked: return OfficeSecretaryPose(mood: .worried, sign: .waiting)
        case .error: return OfficeSecretaryPose(mood: .worried)
        case .resting: return OfficeSecretaryPose()
        case .sleeping: return OfficeSecretaryPose(asleep: true)
        }
    }
}

/// 자리의 치수(도트). 자리는 접수대의 왼쪽 위가 기준이다.
enum OfficeSecretaryDesk {
    static let width: CGFloat = 40
    static let height: CGFloat = 16
    /// PM 책상과 적어도 이만큼 떨어진다.
    static let gap: CGFloat = 7
    /// 그림이 들어가는 상자: 뿔이나 방울은 접수대 위로 15도트 남짓 올라간다.
    static let box = CGRect(x: 0, y: -18, width: 40, height: 34)
    /// 몸의 가운데.
    static let center: CGFloat = 20
    /// 아잉이 그림(정사각형)의 크기와 윗변. 몸은 가로 17, 접수대 위로 13도트로 PM 의 도트 아잉이(팔까지 가로 18)와 비슷하다. 아랫부분은 접수대가 가린다.
    /// 도트와 화소에 맞는 짝수라 가만히 있을 때 번지지 않는다.
    static let face: CGFloat = 20
    static let faceTop: CGFloat = -15
    /// 자는 동안 내려앉는 도트 수: 감은 눈 그림이 없어, 엎드린 듯 뜬 눈이 접수대 뒤로 숨고 머리만 남는다. 눈의 높이가 아잉이마다 달라
    /// 따로 정한다(케이크는 장식만큼 눈이 낮아, 덜 내려앉아야 머리가 보인다).
    static func sink(_ character: SecretaryCharacter) -> CGFloat {
        switch character {
        case .strawberryCake, .chocoCake: 7
        case .pepero, .dev: 8
        case .aing, .gold, .rainbow, .ruby, .seoul, .hwoo, .reindeer: 9
        case .busan, .santa: 10
        }
    }
    /// 숨을 다 들이쉬면 이만큼 길어진다(1도트가 안 된다).
    static let stretch: CGFloat = 0.02

    /// 그 모습의 아잉이 그림이 놓이는 자리. 아랫변을 붙인 채 숨 쉰다.
    static func face(_ character: SecretaryCharacter, _ pose: OfficeSecretaryPose) -> CGRect {
        let tall = face * (1 + stretch * pose.breath)
        return CGRect(x: center - face / 2, y: faceTop + face - tall + (pose.asleep ? sink(character) : 0), width: face, height: tall)
    }
}

/// 한 아잉이의 접수대: 표정과 가구를 이미지로 굳혀 둔 것. 아잉이, 스킨, 보이는 크기가 바뀔 때만 새로 만든다.
final class OfficeSecretaryLook: Sendable {
    /// 이름의 그림을 그 크기(pt)와 배율로 줄여 준다. 없으면 nil.
    typealias Loader = @MainActor (_ name: String, _ size: CGFloat, _ scale: CGFloat) -> CGImage?
    private struct Face: Hashable { var mood: SecretaryCharacter.Mood, asleep: Bool }
    private struct Desk: Hashable { var sign: OfficeSecretaryPose.Sign, asleep: Bool }

    let character: SecretaryCharacter
    let skin: OfficeSkin
    /// 도트 하나의 크기(pt)와 화면 배율.
    let pixel: CGFloat
    let scale: CGFloat
    private let faces: [Face: Image]
    private let desks: [Desk: Image]
    /// 아잉이를 그릴 수 있는가. 아니면 다음에 다시 불러온다.
    var hasFace: Bool { !faces.isEmpty }

    @MainActor init(_ character: SecretaryCharacter, skin: OfficeSkin, pixel: CGFloat, scale: CGFloat,
                    load: Loader = { LayerFaces.image(named: $0, size: $1, scale: $2) }) {
        self.character = character
        self.skin = skin
        self.pixel = pixel
        self.scale = scale
        var faces: [Face: Image] = [:]
        for mood in [SecretaryCharacter.Mood.calm, .worried] {
            guard let picture = Self.picture(character, mood, load: { load($0, OfficeSecretaryDesk.face * pixel, scale) }) else { continue }
            faces[Face(mood: mood, asleep: false)] = Image(decorative: picture, scale: 1).interpolation(.high)
            // 잘 때는 걱정하지 않는다.
            if mood == .calm { faces[Face(mood: mood, asleep: true)] = Image(decorative: Self.asleep(picture, skin: skin) ?? picture, scale: 1).interpolation(.high) }
        }
        self.faces = faces
        var desks: [Desk: Image] = [:]
        for desk in [Desk(sign: .quiet, asleep: false), Desk(sign: .quiet, asleep: true), Desk(sign: .waiting, asleep: false)]
            + [0, 1, 2, nil].map({ Desk(sign: .talking($0), asleep: false) }) {
            guard let picture = Self.desk(character, sign: desk.sign, asleep: desk.asleep, skin: skin).image() else { continue }
            desks[desk] = Image(decorative: picture, scale: 1).interpolation(.none)
        }
        self.desks = desks
    }

    /// 그 표정의 그림. 없으면 같은 아잉이의 평소 얼굴, 그것도 없으면 기본 아잉이: 자리를 비워 두지 않는다.
    @MainActor static func picture(_ character: SecretaryCharacter, _ mood: SecretaryCharacter.Mood, load: @MainActor (String) -> CGImage?) -> CGImage? {
        load(character.image(mood)) ?? load(character.image()) ?? load(SecretaryCharacter.aing.image(mood)) ?? load(SecretaryCharacter.aing.image())
    }

    func draw(_ ctx: inout GraphicsContext, _ pose: OfficeSecretaryPose, at origin: CGPoint) {
        let box = OfficeSecretaryDesk.box.offsetBy(dx: origin.x, dy: origin.y)
        if let face = faces[Face(mood: pose.mood, asleep: pose.asleep)] {
            // 접수대 윗변의 외곽선 아래로는 그리지 않는다.
            var c = ctx
            c.clip(to: Path(CGRect(x: box.minX, y: box.minY, width: box.width, height: origin.y + 1 - box.minY)))
            c.draw(face, in: OfficeSecretaryDesk.face(character, pose).offsetBy(dx: origin.x, dy: origin.y))
        }
        if let desk = desks[Desk(sign: pose.sign, asleep: pose.asleep)] { ctx.draw(desk, in: box) }
    }

    /// 앉은 몸이 보이는 자리(뿔이나 방울은 빼고). 접수대 뒤로 내려앉으면 그만큼 낮아진다.
    func bounds(_ pose: OfficeSecretaryPose, at origin: CGPoint) -> CGRect {
        let face = OfficeSecretaryDesk.face(character, pose), top = face.minY + 2
        return CGRect(x: face.minX + 1, y: top, width: face.width - 2, height: -top).offsetBy(dx: origin.x, dy: origin.y)
    }

    /// 밤 스킨의 빛: 아잉이 뒤로 번지는 띠의 색과 스탠드의 불빛. PM 쪽으로 넘어가지 않게 접수대 끝에서 자르고, 자면 끈다.
    func drawGlow(_ ctx: inout GraphicsContext, _ pose: OfficeSecretaryPose, at origin: CGPoint) {
        guard skin.lit, !pose.asleep else { return }
        var c = ctx
        c.clip(to: Path(CGRect(x: 0, y: 0, width: origin.x + OfficeSecretaryDesk.width, height: origin.y + 30)))
        var strength = 0.16
        if case .talking = pose.sign { strength = 0.24 }
        OfficeRenderer.glow(&c, center: CGPoint(x: origin.x + OfficeSecretaryDesk.center, y: origin.y - 5), rx: 13, ry: 11,
                            hex: OfficeSecretaryArt.accent(character).base, alpha: strength)
        // 스탠드는 장면 왼쪽 끝 가까이에 서서, 불빛이 거기서 칼로 자른 듯 끊기지 않게 그만큼 좁힌다.
        OfficeRenderer.glow(&c, center: CGPoint(x: origin.x + 4, y: origin.y - 7), rx: min(10, origin.x + 4), ry: 10, hex: 0xF5C98B, alpha: 0.24)
    }

    // MARK: 조립

    /// 가구의 도트: 접수대, 간판, 스탠드, 벨. 아잉이 위에 덮는다.
    static func desk(_ character: SecretaryCharacter, sign: OfficeSecretaryPose.Sign, asleep: Bool, skin: OfficeSkin) -> OfficeBitmap {
        let colors = furniture(OfficeSecretaryArt.accent(character), sign: sign, asleep: asleep, skin: skin)
        var out = OfficeBitmap(OfficeSecretaryDesk.box)
        out.stamp(OfficeSecretaryArt.counter, colors, x: 0, y: 0)
        out.stamp(OfficeSecretaryArt.sign, colors, x: 13, y: 7)
        out.stamp(OfficeSecretaryArt.lamp, colors, x: 0, y: -14)
        out.stamp(OfficeSecretaryArt.bell, colors, x: 32, y: -3)
        return out
    }

    /// 비서가 없을 때(꺼짐, 확인 불가)의 빈 접수대. 움직이지 않는 층에 흐리게 놓는다.
    static func emptyDesk(_ character: SecretaryCharacter, skin: OfficeSkin, at origin: CGPoint) -> PixelArt {
        let colors = furniture(OfficeSecretaryArt.accent(character), sign: .quiet, asleep: true, skin: skin)
        let x = Int(origin.x), y = Int(origin.y), box = OfficeSecretaryDesk.box
        // 색은 이미 스킨에 맞춘 것이라 그대로 칠한다.
        var canvas = PixelCanvas(x: x, y: y + Int(box.minY), width: Int(box.width), height: Int(box.height))
        func put(_ rows: [String], _ dx: Int, _ dy: Int) { canvas.stamp(OfficeArt.Piece(rows: rows, palette: colors), x: x + dx, y: y + dy) }
        put(OfficeSecretaryArt.counter, 0, 0)
        put(OfficeSecretaryArt.sign, 13, 7)
        put(OfficeSecretaryArt.lamp, 0, -14)
        put(OfficeSecretaryArt.bell, 32, -3)
        return canvas.art(opacity: OfficeMap.awayOpacity)
    }

    // MARK: 색

    /// 가구의 색(OfficeSecretaryArt 의 글자마다). 책상은 스킨을 따르고 띠·갓·간판은 고른 아잉이의 색이다.
    private static func furniture(_ accent: OfficeSecretaryArt.Accent, sign: OfficeSecretaryPose.Sign, asleep: Bool,
                                  skin: OfficeSkin) -> [Character: UInt32] {
        func dim(_ hex: UInt32) -> UInt32 {
            guard asleep else { return hex }
            let veil = veil(skin)
            return mix(hex, veil.hex, veil.share)
        }
        let line = skin.hex(0x1A1433), light = dim(accent.light), base = dim(accent.base), shade = dim(accent.shade)
        var colors: [Character: UInt32] = [
            "K": line, "T": skin.hex(0x7466B4), "D": skin.hex(0x5B4F98), "d": skin.hex(0x4E4388),
            "f": skin.hex(0x4A3F80), "F": skin.hex(0x3B316D), "g": skin.hex(0x30285B), "G": skin.hex(0x28214C),
            "l": light, "b": base, "s": shade, "w": asleep ? shade : 0xFFF0C4, "p": skin.hex(0x8C82C6), "P": skin.hex(0x7067A8),
            "y": dim(0xFFEBC2), "Y": dim(0xF5C98B), "z": dim(0xD9A55E), "q": light, "Q": base,
        ]
        let dots: [Character] = ["1", "2", "3"]
        for (i, dot) in dots.enumerated() {
            if case .talking(let lit) = sign { colors[dot] = lit == i ? line : shade } else { colors[dot] = line }
        }
        if sign == .waiting { colors["q"] = 0xFFC47D; colors["Q"] = 0xE0913E }
        return colors
    }

    /// 잠: 색을 버리지 않고 이 빛으로 가라앉힌다(어느 아잉이인지는 알아본다). 밝은 테마에서 어둡게 가라앉히면 얼룩처럼 보여, 거기서는 옅게 한다.
    private static func veil(_ skin: OfficeSkin) -> (hex: UInt32, share: Double) { skin == .paper ? (0xD3D2DC, 0.55) : (0x2B2850, 0.46) }

    /// 자는 아잉이의 그림: 가구와 같은 빛을 그림이 있는 곳에만 얹는다.
    static func asleep(_ picture: CGImage, skin: OfficeSkin) -> CGImage? {
        let all = CGRect(x: 0, y: 0, width: picture.width, height: picture.height), veil = veil(skin)
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: picture.width, height: picture.height, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.draw(picture, in: all)
        context.setBlendMode(.sourceAtop)
        let channel = { (shift: UInt32) in CGFloat((veil.hex >> shift) & 255) / 255 }
        context.setFillColor(CGColor(srgbRed: channel(16), green: channel(8), blue: channel(0), alpha: veil.share))
        context.fill(all)
        return context.makeImage()
    }

    private static func mix(_ a: UInt32, _ b: UInt32, _ k: Double) -> UInt32 {
        [16, 8, 0].reduce(UInt32(0)) { sum, shift in
            let from = Double((a >> UInt32(shift)) & 255), to = Double((b >> UInt32(shift)) & 255)
            return sum | UInt32((from + (to - from) * k).rounded()) << UInt32(shift)
        }
    }
}

/// 한 도트가 한 화소인 그림. 만들 때 한 번 칠하고, 화면에는 이미지로 늘여 놓는다.
struct OfficeBitmap {
    let x: Int
    let y: Int
    let width: Int
    let height: Int
    /// 0 은 빈 곳, 그 밖에는 0xFFRRGGBB.
    private(set) var cells: [UInt32]

    init(_ box: CGRect) {
        x = Int(box.minX); y = Int(box.minY); width = Int(box.width); height = Int(box.height)
        cells = Array(repeating: 0, count: width * height)
    }

    /// 글자 그림을 (x, y)에 찍는다.
    mutating func stamp(_ rows: [String], _ palette: [Character: UInt32], x left: Int, y top: Int) {
        for (dy, row) in rows.enumerated() {
            let line = top + dy - y
            guard line >= 0, line < height else { continue }
            for (dx, char) in row.enumerated() {
                let column = left + dx - x
                guard column >= 0, column < width, let hex = palette[char] else { continue }
                cells[line * width + column] = 0xFF00_0000 | hex
            }
        }
    }

    func image() -> CGImage? {
        var bytes = Data(capacity: cells.count * 4)
        for cell in cells { for shift in [16, 8, 0, 24] as [UInt32] { bytes.append(UInt8(truncatingIfNeeded: cell >> shift)) } }
        guard let space = CGColorSpace(name: CGColorSpace.sRGB), let provider = CGDataProvider(data: bytes as CFData) else { return nil }
        return CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
                       bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider,
                       decode: nil, shouldInterpolate: false, intent: .defaultIntent)
    }
}
