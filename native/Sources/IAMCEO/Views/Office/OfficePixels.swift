import SwiftUI

// Pixel-art primitives for the office scene. Everything here works in sprite pixels (1 sprite pixel = `pixel` points,
// a whole number of device pixels), so a scene drawn with integer coordinates lands on the device pixel grid.

/// One colour of the office art: sRGB hex plus alpha.
struct OfficeInk: Hashable, Sendable {
    let rgb: UInt32
    let alpha: UInt8

    init(_ rgb: UInt32, alpha: Double = 1) {
        self.rgb = rgb
        self.alpha = UInt8(max(0, min(255, (alpha * 255).rounded())))
    }

    var color: Color { Color(hex: rgb).opacity(Double(alpha) / 255) }
    var isOpaque: Bool { alpha == 255 }
}

/// The furniture colours of the theme on screen. `night` is the art set as drawn (every theme but 깔끔). 깔끔 draws the
/// same pieces in neutral greys, with no light, glow or shadow: colour is left to the residents and their states.
enum OfficeSkin: String, Sendable, CaseIterable {
    case night, paper, graphite

    static var current: OfficeSkin { CE.borderless ? (CE.style.dark ? .graphite : .paper) : .night }

    /// Glows and floor shadows belong to the night office only.
    var lit: Bool { self == .night }

    /// An art-set colour in this skin (status colours, and anything not listed, stay as drawn).
    func hex(_ rgb: UInt32) -> UInt32 {
        switch self {
        case .night: rgb
        case .paper: Self.neutral[rgb]?.paper ?? rgb
        case .graphite: Self.neutral[rgb]?.graphite ?? rgb
        }
    }

    func ink(_ ink: OfficeInk) -> OfficeInk { OfficeInk(hex(ink.rgb), alpha: Double(ink.alpha) / 255) }

    private static let neutral: [UInt32: (paper: UInt32, graphite: UInt32)] = [
        // Outline.
        0x1A1433: (0x9A9AA4, 0x101013),
        // Desks.
        0x7466B4: (0xFFFFFF, 0x8E8E98), 0x5B4F98: (0xF9F9FB, 0x6C6C76), 0x4E4388: (0xECECF0, 0x5C5C65),
        0x4A3F80: (0xE2E2E7, 0x55555E), 0x3B316D: (0xD8D8DE, 0x484850), 0x30285B: (0xCDCDD4, 0x3C3C43),
        0x433A78: (0xE2E2E7, 0x4C4C54), 0x28214C: (0xBBBBC4, 0x34343A),
        // Laptops.
        0xB2A8E2: (0xFFFFFF, 0xD4D4DA), 0x8C82C6: (0xDCDCE2, 0xA6A6AF), 0x7067A8: (0xC4C4CC, 0x85858F),
        0x2E2559: (0x8E8E98, 0x34343A), 0x4A3F82: (0xA6A6AF, 0x55555E),
        // Monitors (an unlit screen is a blank grey) and keyboards.
        0x2C2554: (0xC8C8D0, 0x4A4A52), 0x443B7A: (0xE6E6EB, 0x6C6C76), 0x1B1631: (0xB4B4BD, 0x1A1A1D),
        0x2A2350: (0xB4B4BD, 0x34343A), 0x6A5FA6: (0xF4F4F6, 0x9A9AA4),
        // Chairs.
        0x504893: (0xD8D8DE, 0x5C5C65), 0x3C3573: (0xC8C8D0, 0x4A4A52), 0x2B2554: (0xB2B2BB, 0x3A3A41),
        0x5E56A2: (0xE8E8ED, 0x6C6C76), 0x241D46: (0x8E8E98, 0x34343A), 0x6A5EB0: (0xDEDEE4, 0x6C6C76),
        // Battery (its red stays).
        0xE6DEFF: (0x6B6B75, 0xDCDCE4), 0x2A2148: (0xFFFFFF, 0x28282C),
        // Lit screens: a dark neutral ground with blue code (work), the state colours unchanged.
        0x2A1F66: (0x2A2A30, 0x17171A), 0xC9BCFF: (0x8DB8FF, 0x8DB8FF), 0xB4F0FF: (0xF5F5F7, 0xF5F5F7),
        0x9DEBD2: (0xB9B9C2, 0xB9B9C2), 0x5A4AA8: (0x6C6C76, 0x6C6C76), 0xF1E9FF: (0xF5F5F7, 0xF5F5F7),
        0x7A5BFF: (0x8DB8FF, 0x8DB8FF), 0x8F88B2: (0x8E8E98, 0x8E8E98),
        // Bubbles, z's, the working twinkle.
        0xF7F4FF: (0xFFFFFF, 0xF5F5F7), 0xD9D2F2: (0xE2E2E7, 0xC8C8D0), 0xD3C9FF: (0x74747E, 0xB9B9C2),
        0xA8ECFF: (0x3E7FDB, 0x8DB8FF),
    ]

    /// The 2px state light on a laptop lid or a monitor back.
    func led(_ screen: OfficeScreen) -> UInt32 {
        guard self == .paper else { return screen == .working && self == .graphite ? 0x8DB8FF : hex(OfficePalette.led(screen)) }
        // On a light lid the light needs a deeper colour to be seen.
        return switch screen {
        case .off: 0xA6A6AF
        case .working: 0x0B57C2
        case .waiting: 0xC46A12
        case .blocked: 0xD2492A
        case .error: 0xD23C4E
        }
    }
}

/// Colours the scene uses outside the art pieces: state lights, glows, screens, bubbles and shadows.
enum OfficePalette {
    static let line = OfficeInk(0x1A1433)
    static let shadow = OfficeInk(0x05030D, alpha: 0.28)
    /// The shadow colour drawn opaque into one layer that is then faded as a whole (overlaps never darken twice).
    static let shadowSolid = OfficeInk(0x05030D)
    static let bubble = OfficeInk(0xF7F4FF)
    static let bubbleShade = OfficeInk(0xD9D2F2)
    static let screenOn = OfficeInk(0x2A1F66)
    static let code: [OfficeInk] = [OfficeInk(0xC9BCFF), OfficeInk(0xB4F0FF), OfficeInk(0x9DEBD2)]
    static let zed = OfficeInk(0xD3C9FF)
    static let glowWork: UInt32 = 0xB9A8FF
    static let glowError: UInt32 = 0xFF5A62

    /// The 2px state light on a laptop lid or a monitor back.
    static func led(_ screen: OfficeScreen) -> UInt32 {
        switch screen {
        case .off: 0x4A3F82
        case .working: 0xB9A8FF
        case .waiting: 0xFFB070
        case .blocked: 0xFF8A80
        case .error: 0xFF5A62
        }
    }
}

/// Pixel art ready to draw: one merged path per opaque ink, then translucent overlays in order. `opacity` fades the
/// whole piece (a desk whose owner is away), so overlapping fills never double up.
struct PixelArt {
    struct Fill {
        let color: Color
        let path: Path
    }
    var fills: [Fill] = []
    var opacity: Double = 1

    func draw(_ ctx: inout GraphicsContext) {
        guard !fills.isEmpty else { return }
        if opacity < 1 {
            ctx.drawLayer { layer in
                layer.opacity = opacity
                for fill in fills { layer.fill(fill.path, with: .color(fill.color)) }
            }
        } else {
            for fill in fills { ctx.fill(fill.path, with: .color(fill.color)) }
        }
    }
}

/// A paint-over grid in sprite pixels (later writes win), turned into one path per ink made of horizontal runs.
/// Translucent inks never replace pixels; they are kept as overlays drawn after the opaque art.
struct PixelCanvas {
    let originX: Int
    let originY: Int
    let width: Int
    let height: Int
    private let skin: OfficeSkin
    private var cells: [UInt16]
    private var inks: [OfficeInk] = []
    private var lookup: [OfficeInk: UInt16] = [:]
    private var overlays: [(OfficeInk, CGRect)] = []

    init(x: Int, y: Int, width: Int, height: Int, skin: OfficeSkin = .night) {
        self.skin = skin
        originX = x
        originY = y
        self.width = max(0, width)
        self.height = max(0, height)
        cells = Array(repeating: 0, count: self.width * self.height)
    }

    private mutating func index(of ink: OfficeInk) -> UInt16 {
        if let found = lookup[ink] { return found }
        inks.append(ink)
        let value = UInt16(inks.count)
        lookup[ink] = value
        return value
    }

    mutating func fill(_ x: Int, _ y: Int, _ w: Int, _ h: Int, _ ink: OfficeInk) {
        guard w > 0, h > 0 else { return }
        if !ink.isOpaque {
            overlays.append((ink, CGRect(x: x, y: y, width: w, height: h)))
            return
        }
        let x0 = max(x - originX, 0), x1 = min(x - originX + w, width)
        let y0 = max(y - originY, 0), y1 = min(y - originY + h, height)
        guard x0 < x1, y0 < y1 else { return }
        let value = index(of: ink)
        for row in y0..<y1 {
            let base = row * width
            for column in x0..<x1 { cells[base + column] = value }
        }
    }

    /// Paints a piece of the art set with its top-left at (x, y). `light` recolours its '@' state light.
    mutating func stamp(_ piece: OfficeArt.Piece, x: Int, y: Int, light: UInt32? = nil) {
        for (dy, row) in piece.rows.enumerated() {
            var dx = 0
            for char in row {
                defer { dx += 1 }
                guard char != "." else { continue }
                let hex = char == "@" ? (light ?? piece.palette[char] ?? 0) : (piece.palette[char] ?? 0)
                fill(x + dx, y + dy, 1, 1, OfficeInk(skin.hex(hex)))
            }
        }
    }

    func art(opacity: Double = 1) -> PixelArt {
        var paths = Array(repeating: Path(), count: inks.count)
        for row in 0..<height {
            var column = 0
            let base = row * width
            while column < width {
                let value = cells[base + column]
                guard value != 0 else { column += 1; continue }
                var end = column + 1
                while end < width && cells[base + end] == value { end += 1 }
                paths[Int(value) - 1].addRect(CGRect(x: originX + column, y: originY + row, width: end - column, height: 1))
                column = end
            }
        }
        var art = PixelArt(opacity: opacity)
        for (index, ink) in inks.enumerated() where !paths[index].isEmpty {
            art.fills.append(PixelArt.Fill(color: ink.color, path: paths[index]))
        }
        for (ink, rect) in overlays {
            art.fills.append(PixelArt.Fill(color: ink.color, path: Path(rect)))
        }
        return art
    }
}

/// A piece of the art set prebuilt once as one path per palette character, with its top-left at the origin; drawn
/// anywhere by translating. Used for what the moving layer draws every frame (chairs, lids, monitor backs, fx).
struct OfficePieceArt: Sendable {
    struct Layer: Sendable {
        let char: Character
        let color: Color
        let path: Path
    }
    let width: Int
    let height: Int
    let layers: [Layer]

    init(_ piece: OfficeArt.Piece, skin: OfficeSkin = .night) {
        width = piece.width
        height = piece.height
        var paths: [Character: Path] = [:]
        var order: [Character] = []
        for (y, row) in piece.rows.enumerated() {
            let chars = Array(row)
            var x = 0
            while x < chars.count {
                let char = chars[x]
                guard char != "." else { x += 1; continue }
                var end = x + 1
                while end < chars.count && chars[end] == char { end += 1 }
                if paths[char] == nil { order.append(char) }
                paths[char, default: Path()].addRect(CGRect(x: x, y: y, width: end - x, height: 1))
                x = end
            }
        }
        layers = order.map { Layer(char: $0, color: Color(hex: skin.hex(piece.palette[$0] ?? 0)), path: paths[$0] ?? Path()) }
    }

    /// Draws with the top-left at (x, y); `light` colours the '@' state light; `clipBottom` cuts everything at and
    /// below that y (a chair tucked behind a desk).
    func draw(_ ctx: inout GraphicsContext, x: CGFloat, y: CGFloat, light: UInt32? = nil, clipBottom: CGFloat? = nil) {
        var c = ctx
        if let clipBottom {
            c.clip(to: Path(CGRect(x: x - 1, y: y - 1, width: CGFloat(width) + 2, height: max(0, clipBottom - y + 1))))
        }
        c.translateBy(x: x, y: y)
        for layer in layers {
            let color = layer.char == "@" ? light.map { Color(hex: $0) } ?? layer.color : layer.color
            c.fill(layer.path, with: .color(color))
        }
    }
}

/// The pieces the moving layer draws, prebuilt once per skin.
struct OfficePieces: Sendable {
    let chairFront, chairLead, chairBack, chairFrontLip, lid, lidClosed, monitorBack: OfficePieceArt
    let battery, sweat, sparkle0, sparkle1, screenWaiting, screenBlocked, screenError: OfficePieceArt

    private init(_ skin: OfficeSkin) {
        chairFront = OfficePieceArt(OfficeArt.chairFront, skin: skin)
        chairLead = OfficePieceArt(OfficeArt.chairLead, skin: skin)
        chairBack = OfficePieceArt(OfficeArt.chairBack, skin: skin)
        chairFrontLip = OfficePieceArt(OfficeArt.chairFrontLip, skin: skin)
        lid = OfficePieceArt(OfficeArt.lid, skin: skin)
        lidClosed = OfficePieceArt(OfficeArt.lidClosed, skin: skin)
        monitorBack = OfficePieceArt(OfficeArt.monitorBack, skin: skin)
        battery = OfficePieceArt(OfficeArt.battery, skin: skin)
        sweat = OfficePieceArt(OfficeArt.sweat, skin: skin)
        sparkle0 = OfficePieceArt(OfficeArt.sparkle0, skin: skin)
        sparkle1 = OfficePieceArt(OfficeArt.sparkle1, skin: skin)
        screenWaiting = OfficePieceArt(OfficeArt.screenWaiting, skin: skin)
        screenBlocked = OfficePieceArt(OfficeArt.screenBlocked, skin: skin)
        screenError = OfficePieceArt(OfficeArt.screenError, skin: skin)
    }

    private static let night = OfficePieces(.night)
    private static let paper = OfficePieces(.paper)
    private static let graphite = OfficePieces(.graphite)

    static func of(_ skin: OfficeSkin) -> OfficePieces {
        switch skin {
        case .night: night
        case .paper: paper
        case .graphite: graphite
        }
    }
}

// MARK: - Pixel glyphs

/// Tiny pixel glyphs for the emotes ('#' = ink).
enum PixelGlyph {
    static let question = [".##.", "#..#", "..#.", "....", "..#."]
    static let bang = ["##", "##", "##", "..", "##"]
    static let zed = ["####", "..#.", ".#..", "####"]

    static func path(_ rows: [String], x: Int, y: Int) -> Path {
        var path = Path()
        for (dy, row) in rows.enumerated() {
            var dx = 0
            let chars = Array(row)
            while dx < chars.count {
                guard chars[dx] == "#" else { dx += 1; continue }
                var end = dx + 1
                while end < chars.count && chars[end] == "#" { end += 1 }
                path.addRect(CGRect(x: x + dx, y: y + dy, width: end - dx, height: 1))
                dx = end
            }
        }
        return path
    }
}

/// Stable per-member numbers (djb2). `hashValue` changes per launch, so it would reshuffle accessories on every start.
func officeHash(_ value: String) -> UInt64 {
    var hash: UInt64 = 5381
    for byte in value.utf8 { hash = (hash &<< 5) &+ hash &+ UInt64(byte) }
    return hash
}

/// A second, independent stream from the same seed (splitmix64 finaliser).
func officeMix(_ seed: UInt64, _ salt: UInt64) -> UInt64 {
    var z = seed &+ salt &* 0x9E3779B97F4A7C15
    z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
    z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
    return z ^ (z >> 31)
}
