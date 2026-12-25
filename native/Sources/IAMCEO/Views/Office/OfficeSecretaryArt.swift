import Foundation

// 0.4.0: 비서 접수대의 도트 그림(자료). 글자 하나가 도트 하나이고 '.' 은 빈 곳이다. 자리는 모두 접수대의 왼쪽 위에서 잰다
// (세로 0 이 접수대 윗변). 조립과 색 바꾸기는 OfficeSecretary.swift 가 한다. 앉은 아잉이는 도트가 아니라 앱의 그림(Resources/Characters)이다.

enum OfficeSecretaryArt {
    /// 고른 아잉이의 색: 접수대의 띠, 스탠드의 갓, 말풍선 간판.
    struct Accent: Sendable {
        let light: UInt32
        let base: UInt32
        let shade: UInt32
    }

    static func accent(_ character: SecretaryCharacter) -> Accent {
        switch character {
        case .aing: Accent(light: 0xD9CFFF, base: 0xB9A8FF, shade: 0x7F69DC)
        case .gold: Accent(light: 0xFFE57C, base: 0xF0BB3C, shade: 0xA87418)
        case .rainbow: Accent(light: 0xFFD98A, base: 0xF58FB0, shade: 0xA85A86)
        case .ruby: Accent(light: 0xF7A4F7, base: 0xDE55E2, shade: 0x8F2A99)
        case .busan: Accent(light: 0xBFE2FB, base: 0x74B8EC, shade: 0x3F7DB4)
        case .seoul: Accent(light: 0xB4C3FF, base: 0x6D84EA, shade: 0x3B4FAE)
        case .dev: Accent(light: 0xC3CAD8, base: 0x8F97A8, shade: 0x555B6A)
        case .strawberryCake: Accent(light: 0xFFD7E2, base: 0xFF9FBB, shade: 0xB85878)
        case .chocoCake: Accent(light: 0xE6BD94, base: 0xA86F48, shade: 0x6A4028)
        case .hwoo: Accent(light: 0x7FE6F2, base: 0xEE4FB2, shade: 0x6A2A78)
        case .pepero: Accent(light: 0xFF8B80, base: 0xD8252F, shade: 0x8C1420)
        case .santa: Accent(light: 0xFF9A94, base: 0xDC2F38, shade: 0x8C1420)
        case .reindeer: Accent(light: 0xF0CFA0, base: 0xCF9257, shade: 0x8F5A33)
        }
    }

    // MARK: 가구
    //
    // K 외곽선 · T 윗판의 빛 · D 윗판 · d 윗판의 그늘 · f 앞판의 빛 · F 앞판 · g 앞판의 그늘 · G 바닥 줄 · l b s 아잉이의 색(밝음 바탕 그늘)
    // w 갓 밑의 빛 · p 스탠드 기둥 · P 스탠드 받침 · y Y z 벨(밝음 바탕 그늘) · q Q 간판(바탕, 아랫줄) · 1 2 3 간판의 점

    /// 바닥까지 막힌 안내 접수대 40x16.
    static let counter = [
        ".KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK.",
        "KTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTTK",
        "KDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDK",
        "KDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDK",
        "KddddddddddddddddddddddddddddddddddddddK",
        "KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK",
        ".KllllllllllllllllllllllllllllllllllllK.",
        ".KbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbK.",
        ".KggggggggggggggggggggggggggggggggggggK.",
        ".KfFFFFFgfFFFFFFFFFFFFFFFFFFFFgfFFFFFFK.",
        ".KfFFFFFgfFFFFFFFFFFFFFFFFFFFFgfFFFFFFK.",
        ".KfFFFFFgfFFFFFFFFFFFFFFFFFFFFgfFFFFFFK.",
        ".KfFFFFFgfFFFFFFFFFFFFFFFFFFFFgfFFFFFFK.",
        ".KggggggggggggggggggggggggggggggggggggK.",
        ".KGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGGK.",
        ".KKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKKK.",
    ]
    /// 접수대 왼쪽 끝의 스탠드 9x17.
    static let lamp = [
        "..KKKKK..",
        ".KlbbbsK.",
        ".KlbbbsK.",
        "KlbbbbbsK",
        "KwwwwwwwK",
        ".KKKpKKK.",
        "....p....",
        "....p....",
        "....p....",
        "....p....",
        "....p....",
        "....p....",
        "....p....",
        "....p....",
        "....p....",
        "..PPPPP..",
        "..KKKKK..",
    ]
    /// 앞판의 말풍선 간판 13x8.
    static let sign = [
        ".KKKKKKKKKKK.",
        "KqqqqqqqqqqqK",
        "Kqq1qq2qq3qqK",
        "KqqqqqqqqqqqK",
        "KQQQQQQQQQQQK",
        ".KKQQQKKKKKK.",
        "..KQKK.......",
        "..KK.........",
    ]
    /// 오른쪽 끝의 호출 벨 6x6.
    static let bell = [
        "..yy..",
        "..KK..",
        ".yyYz.",
        "yyYYYz",
        "yYYYzz",
        "KKKKKK",
    ]
}
