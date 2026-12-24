import SwiftUI

// 0.4.0: 비서의 자리. 앞이 막힌 안내 접수대 뒤에 그 프로젝트가 고른 아잉이가 앉아 있다. 팀장과 달리 색으로 상태를 말하지 않는다:
// 쉴 때도 제 색이고, 표정과 앞판의 말풍선 간판이 상태를 보인다(일하면 점이 차례로 켜지고, 답을 기다리면 주황이 된다).
//
// 그림은 도트 자료(OfficeSecretaryArt)를 아잉이와 스킨마다 한 번만 이미지로 굳혀 두고, 매 프레임에는 그 가운데 한 장을 놓는다.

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
    /// nil 은 쉬는 얼굴(웃는 눈).
    var face: OfficeSecretaryArt.Expression?
    /// 0 둘 다 얹음, 1 왼손을 듦, 2 오른손을 듦.
    var paws = 0
    var sign = Sign.quiet
    /// 자는 동안 내려앉은 도트 수. 0 이면 깨어 있다.
    var sink = 0

    var asleep: Bool { sink > 0 }

    /// 시각 `t` 의 모습. `still`(움직임 줄이기)이면 손도 눈도 숨도 멈추고, 간판은 가운데 점만 켜 둔다.
    static func at(_ mood: OfficeSeatMood, t: Double, phase: Double, still: Bool) -> OfficeSecretaryPose {
        func beat(_ fps: Double, _ count: Int, offset: Double = 0) -> Int { Int((t + offset) * fps) % count }
        switch mood {
        case .working:
            guard !still else { return OfficeSecretaryPose(face: .open, sign: .talking(1)) }
            let blink = ((t + phase * 9) / 3.9).truncatingRemainder(dividingBy: 1) < 0.03
            let dot = beat(3, 4)
            return OfficeSecretaryPose(face: blink ? .blink : .open, paws: [0, 1, 0, 2][beat(2, 4, offset: phase * 7)],
                                       sign: .talking(dot == 3 ? nil : dot))
        case .waiting, .blocked: return OfficeSecretaryPose(face: .asking, sign: .waiting)
        case .error: return OfficeSecretaryPose(face: .worried)
        case .resting: return OfficeSecretaryPose()
        case .sleeping: return OfficeSecretaryPose(face: .sleep, sink: still ? 4 : 4 + beat(0.7, 2))
        }
    }

    /// `at` 이 낼 수 있는 모습 전부.
    static let all: [OfficeSecretaryPose] = {
        var all = [OfficeSecretaryPose(), OfficeSecretaryPose(face: .asking, sign: .waiting), OfficeSecretaryPose(face: .worried),
                   OfficeSecretaryPose(face: .sleep, sink: 4), OfficeSecretaryPose(face: .sleep, sink: 5)]
        for face in [OfficeSecretaryArt.Expression.open, .blink] {
            for paws in 0...2 {
                for dot in [0, 1, 2, nil] { all.append(OfficeSecretaryPose(face: face, paws: paws, sign: .talking(dot))) }
            }
        }
        return all
    }()
}

/// 자리의 치수(도트). 자리는 접수대의 왼쪽 위가 기준이다.
enum OfficeSecretaryDesk {
    static let width: CGFloat = 40
    static let height: CGFloat = 16
    /// PM 책상과 적어도 이만큼 떨어진다.
    static let gap: CGFloat = 7
    /// 그림이 들어가는 상자: 뿔이나 촛불은 접수대 위로 25도트까지 올라간다.
    static let box = CGRect(x: 0, y: -26, width: 40, height: 42)
    /// 몸의 가운데.
    static let center: CGFloat = 20
}

/// 한 아잉이의 접수대: 모든 모습을 이미지로 굳혀 둔 것. 아잉이나 스킨이 바뀔 때만 새로 만든다.
final class OfficeSecretaryLook: Sendable {
    let character: SecretaryCharacter
    let skin: OfficeSkin
    private let images: [OfficeSecretaryPose: Image]
    /// 몸이 차지하는 자리(쉬는 모습).
    private let body: CGRect

    init(_ character: SecretaryCharacter, skin: OfficeSkin) {
        self.character = character
        self.skin = skin
        let person = OfficeSecretaryArt.person(character)
        body = CGRect(x: person.dx, y: person.dy, width: person.rows.first?.count ?? 0, height: person.rows.count)
        var images: [OfficeSecretaryPose: Image] = [:]
        for pose in OfficeSecretaryPose.all {
            guard let picture = Self.bitmap(character, pose: pose, skin: skin).image() else { continue }
            images[pose] = Image(decorative: picture, scale: 1).interpolation(.none)
        }
        self.images = images
    }

    func draw(_ ctx: inout GraphicsContext, _ pose: OfficeSecretaryPose, at origin: CGPoint) {
        guard let image = images[pose] else { return }
        ctx.draw(image, in: OfficeSecretaryDesk.box.offsetBy(dx: origin.x, dy: origin.y))
    }

    /// 앉은 몸이 보이는 자리. 접수대 뒤로 내려앉으면 그만큼 낮아진다.
    func bounds(_ pose: OfficeSecretaryPose, at origin: CGPoint) -> CGRect {
        CGRect(x: body.minX, y: body.minY + CGFloat(pose.sink), width: body.width, height: body.height - CGFloat(pose.sink))
            .offsetBy(dx: origin.x, dy: origin.y)
    }

    /// 밤 스킨의 빛: 아잉이 뒤로 번지는 띠의 색과 스탠드의 불빛. PM 쪽으로 넘어가지 않게 접수대 끝에서 자르고, 자면 끈다.
    func drawGlow(_ ctx: inout GraphicsContext, _ pose: OfficeSecretaryPose, at origin: CGPoint) {
        guard skin.lit, !pose.asleep else { return }
        var c = ctx
        c.clip(to: Path(CGRect(x: 0, y: 0, width: origin.x + OfficeSecretaryDesk.width, height: origin.y + 30)))
        var strength = 0.16
        if case .talking = pose.sign { strength = 0.24 }
        OfficeRenderer.glow(&c, center: CGPoint(x: origin.x + OfficeSecretaryDesk.center, y: origin.y - 7), rx: 17, ry: 14,
                            hex: OfficeSecretaryArt.person(character).accent.base, alpha: strength)
        OfficeRenderer.glow(&c, center: CGPoint(x: origin.x + 4, y: origin.y - 7), rx: 10, ry: 10, hex: 0xF5C98B, alpha: 0.24)
    }

    // MARK: 조립

    /// 한 모습의 도트: 몸, 접수대, 간판, 손, 스탠드, 벨의 차례로 덮는다.
    static func bitmap(_ character: SecretaryCharacter, pose: OfficeSecretaryPose, skin: OfficeSkin) -> OfficeBitmap {
        let person = OfficeSecretaryArt.person(character)
        let colors = furniture(person.accent, sign: pose.sign, asleep: pose.asleep, skin: skin)
        func body(_ palette: [Character: UInt32]) -> [Character: UInt32] { pose.asleep ? palette.mapValues(sleeping) : palette }
        let ink = body(person.palette), paws = body(person.paws)
        var out = OfficeBitmap(OfficeSecretaryDesk.box)
        out.stamp(person.rows, ink, x: person.dx, y: person.dy + pose.sink, above: 0)
        if let face = pose.face.flatMap({ person.faces[$0] }) { out.stamp(face.rows, ink, x: face.dx, y: face.dy + pose.sink, above: 0) }
        out.stamp(OfficeSecretaryArt.counter, colors, x: 0, y: 0)
        out.stamp(OfficeSecretaryArt.sign, colors, x: 13, y: 7)
        let fold = pose.asleep ? 1 : 0
        out.stamp(OfficeSecretaryArt.leftPaw, paws, x: 9 + fold, y: pose.paws == 1 ? -1 : 0)
        out.stamp(OfficeSecretaryArt.rightPaw, paws, x: 27 - fold, y: pose.paws == 2 ? -1 : 0)
        out.stamp(OfficeSecretaryArt.lamp, colors, x: 0, y: -14)
        out.stamp(OfficeSecretaryArt.bell, colors, x: 32, y: -3)
        return out
    }

    /// 비서가 없을 때(꺼짐, 확인 불가)의 빈 접수대. 움직이지 않는 층에 흐리게 놓는다.
    static func emptyDesk(_ character: SecretaryCharacter, skin: OfficeSkin, at origin: CGPoint) -> PixelArt {
        let colors = furniture(OfficeSecretaryArt.person(character).accent, sign: .quiet, asleep: true, skin: skin)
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
        // 밝은 테마에서 어둡게 가라앉히면 얼룩처럼 보여, 거기서는 옅게 한다.
        func dim(_ hex: UInt32) -> UInt32 { !asleep ? hex : skin == .paper ? mix(hex, 0xD3D2DC, 0.55) : sleeping(hex) }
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

    /// 잠: 색을 버리지 않고 밤빛으로 가라앉힌다(어느 아잉이인지는 알아본다).
    private static func sleeping(_ hex: UInt32) -> UInt32 { mix(hex, 0x2B2850, 0.46) }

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

    /// 글자 그림을 (x, y)에 찍는다. `above`: 그 줄부터 아래는 그리지 않는다.
    mutating func stamp(_ rows: [String], _ palette: [Character: UInt32], x left: Int, y top: Int, above: Int = .max) {
        for (dy, row) in rows.enumerated() where top + dy < above {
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
