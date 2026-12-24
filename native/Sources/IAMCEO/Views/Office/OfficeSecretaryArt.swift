import Foundation

// 0.4.0: 비서 자리의 도트 그림(자료). 글자 하나가 도트 하나이고 '.' 은 빈 곳이다. 자리는 모두 접수대의 왼쪽 위에서 잰다
// (세로 0 이 접수대 윗변, 몸은 그 위에 있다). 조립과 색 바꾸기는 OfficeSecretary.swift 가 한다.
//
// 몸은 아잉이마다 쉬는 얼굴로 한 장이고, 다른 표정은 달라지는 도트만 얹는다. 자는 색은 여기 없다: 제 색을 가라앉혀 만든다.
// 몸의 글자는 사무실의 다른 사람과 같다: o 외곽선 · O 밝은 외곽선 · s 그늘 · b 바탕 · l 밝음 · h 빛점 · c 볼 · E 눈 · W 눈의 빛점 ·
// M 입 · m 입속. 나머지 글자는 그 아잉이의 장식이다.

enum OfficeSecretaryArt {
    enum Expression: Hashable, Sendable { case open, blink, asking, worried, sleep }

    struct Face: Sendable {
        let dx: Int
        let dy: Int
        let rows: [String]
    }

    /// 고른 아잉이의 색: 접수대의 띠, 스탠드의 갓, 말풍선 간판.
    struct Accent: Sendable {
        let light: UInt32
        let base: UInt32
        let shade: UInt32
    }

    struct Person: Sendable {
        let dx: Int
        let dy: Int
        let rows: [String]
        let faces: [Expression: Face]
        let palette: [Character: UInt32]
        let paws: [Character: UInt32]
        let accent: Accent
    }

    static func person(_ character: SecretaryCharacter) -> Person {
        switch character {
        case .aing: aing
        case .gold: gold
        case .rainbow: rainbow
        case .ruby: ruby
        case .busan: busan
        case .seoul: seoul
        case .dev: dev
        case .strawberryCake: strawberryCake
        case .chocoCake: chocoCake
        case .hwoo: hwoo
        case .pepero: pepero
        case .santa: santa
        case .reindeer: reindeer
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
    /// 접수대 모서리에 얹은 두 손.
    static let leftPaw = [".OOo", "Ollo", "Obbo", ".oo."]
    static let rightPaw = ["ooo.", "obso", "obso", ".oo."]

    // MARK: 아잉이 13종

    private static let aing = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOllllllllbboo....",
            "...Olllhhlllllbbbbo...",
            "..Ollhhhhllllllbbbbo..",
            "..Olhhhlllllllbbbbbo..",
            ".Ollhhlllllllbbbbbbbo.",
            ".Ollllllllllbbbbbbbso.",
            ".Olllllllllbbbbbbbbso.",
            "OllllEEllbbbbbbEEbbsso",
            "OlllEllEbbbbbbEbbEbsso",
            "Ollllllbbbbbbbbbbbbsso",
            "OllcccbbMbbbbMbbcccsso",
            "OlbbbbbbbMmmMbbbbbssso",
            "obbbbbbbbbbbbbbbbbssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbssssso",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....bM..Mb....",
                ".....bMMb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...bM..Mb...",
                "....bMMb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                "......bb......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...b.MM.b...",
                "....bbbb....",
            ]),
        ], palette: [
            "O": 0x5944B4, "l": 0xE6DCFF, "o": 0x2E2170, "b": 0xC9B9FF, "h": 0xFBF8FF, "s": 0xA08CF8, "E": 0x24163F, "c": 0xFF9BC4,
            "M": 0x4A1631, "m": 0xFF7FA8, "W": 0xFFFFFF,
        ], paws: ["o": 0x2E2170, "s": 0xA08CF8, "b": 0xC9B9FF, "l": 0xE6DCFF, "O": 0x5944B4],
        accent: Accent(light: 0xD9CFFF, base: 0xB9A8FF, shade: 0x7F69DC))
    private static let gold = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOllllllllbboo....",
            "...Olllhhlllllbbbbo...",
            "..Ollhhhhllllllbbbbo..",
            "..Olhhhlllllllbbbbbo..",
            ".Ollhhlllllllbbbbbbbo.",
            ".Ollllllllllbbbbbbbso.",
            ".Olllllllllbbbbbbbbso.",
            "OllllEEllbbbbbbEEbbsso",
            "OlllEllEbbbbbbEbbEbsso",
            "Ollllllbbbbbbbbbbbbsso",
            "OllcccbbMbbbbMbbcccsso",
            "OlbbbbbbbMmmMbbbbbssso",
            "obbbbbbbbbbbbbbbbbssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbssssso",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....bM..Mb....",
                ".....bMMb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...bM..Mb...",
                "....bMMb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                "......bb......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...b.MM.b...",
                "....bbbb....",
            ]),
        ], palette: [
            "O": 0x9A6A14, "l": 0xFFE57C, "o": 0x5A3A08, "b": 0xF7C948, "h": 0xFFFBE0, "s": 0xDC9C30, "E": 0x24163F, "c": 0xFF9B8F,
            "M": 0x4A1631, "m": 0xFF7FA8, "W": 0xFFFFFF,
        ], paws: ["o": 0x5A3A08, "s": 0xDC9C30, "b": 0xF7C948, "l": 0xFFE57C, "O": 0x9A6A14],
        accent: Accent(light: 0xFFE57C, base: 0xF0BB3C, shade: 0xA87418))
    private static let rainbow = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOllllllllbboo....",
            "...Olllhhlllllbbbbo...",
            "..Ollhhhhllllllbbbbo..",
            "..Olhhhlllllllbbbbbo..",
            ".Oaaddaaaaaaaeeeeeeeo.",
            ".Oaaaaaaaaaaeeeeeeefo.",
            ".Oaaaaaaaaaeeeeeeeefo.",
            "OaaaaEEaaeeeeeeEEeeffo",
            "OgggEggEiiiiiiEiiEijjo",
            "Oggggggiiiiiiiiiiiijjo",
            "OggccciiMiiiiMiicccjjo",
            "OgiiiiiiiMmmMiiiiijjjo",
            "okkkkkkkkkkkkkkkkknnno",
            "okkkkkkkkkkkkkkkknnnno",
            "oppppppppppppppppqqqqo",
            "opppppppppppppppqqqqqo",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....iM..Mi....",
                ".....iMMi.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "aa........ee",
                "EE........EE",
                "............",
                "...iM..Mi...",
                "....iMMi....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....i.MM.i....",
                ".....i..i.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....i.MM.i....",
                "......ii......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "aa........ee",
                "EE........EE",
                "............",
                "...i.MM.i...",
                "....iiii....",
            ]),
        ], palette: [
            "O": 0x8A78A8, "l": 0xFFD6C8, "o": 0x5B4A78, "b": 0xFFBFAE, "h": 0xFFF4EE, "a": 0xFFE9AE, "d": 0xFFF8E0, "e": 0xFFD98A,
            "f": 0xF2C06C, "E": 0x24163F, "g": 0xC6F2BE, "i": 0xA5E6A0, "j": 0x7ED08A, "c": 0xFF8FA8, "M": 0x4A1631, "m": 0xFF7FA8,
            "k": 0x7CD4F0, "n": 0x4FB4DC, "p": 0x93A6FA, "q": 0x6F86E6, "W": 0xFFFFFF,
        ], paws: ["o": 0x5B4A78, "s": 0xF0A58E, "b": 0xFFBFAE, "l": 0xFFD6C8, "O": 0x8A78A8],
        accent: Accent(light: 0xFFD98A, base: 0xF58FB0, shade: 0xA85A86))
    private static let ruby = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOalllllllbaoo....",
            "...Ollahhlllllbabbo...",
            "..Ollhahhllllllabbbo..",
            "..Olhahlllllllbbabbo..",
            ".Ollhalllllllbbbabbbo.",
            ".Olllallllllbbbbabbso.",
            ".Olllalllllbbbbbabbso.",
            "OllllEEllbbbbbbEEbbsso",
            "OlllEalEbbbbbbEbaEbsso",
            "Ollllalbbbbbbbbbabbsso",
            "OllcccbbMbbbbMbbcccsso",
            "OlbbbabbbMmmMbbbabssso",
            "oaaaaaaaaaaaaaaaaaaaao",
            "obbbbabbbbbbbbbbasssso",
            "obbbbabbbbbbbbbbasssso",
            "obbbbabbbbbbbbbbasssso",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....bM..Mb....",
                ".....bMMb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "al........ba",
                "EE........EE",
                "............",
                "...bM..Mb...",
                "....bMMb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                "......bb......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "al........ba",
                "EE........EE",
                "............",
                "...b.MM.b...",
                "....bbbb....",
            ]),
        ], palette: [
            "O": 0x8F2A99, "l": 0xF7A4F7, "o": 0x5C1266, "a": 0xFFD3FF, "b": 0xE667EA, "h": 0xFFE6FF, "s": 0xBB38C6, "E": 0x24163F,
            "c": 0xFF8FBF, "M": 0x4A1631, "m": 0xFF7FA8, "W": 0xFFFFFF,
        ], paws: ["o": 0x5C1266, "s": 0xBB38C6, "b": 0xE667EA, "l": 0xF7A4F7, "O": 0x8F2A99],
        accent: Accent(light: 0xF7A4F7, base: 0xDE55E2, shade: 0x8F2A99))
    private static let busan = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOllllllllbboo....",
            "...Olllhhlllllbbbbo...",
            "..Ollhhhhllllllbbbbo..",
            "..Olhhhlllllllbbbbbo..",
            ".Ollhhlllllllbbbbbbbo.",
            ".Ollllllllllbbbbbbbso.",
            ".Olllllllllbbbbbbbbso.",
            "OllllEEllbbbbbbEEbbsso",
            "OallEllEbbbbbbEbbEbsao",
            "Oalllllbbbddbbbbbbbsao",
            "Oalcccbbbddddbbbcccaao",
            "Oababbbbbeeeebbbbbsaao",
            "oaabbbbbbbffbbbbbbsago",
            "oaabbbbbbbbbbbbbbssago",
            "oaabbbbbbbbbbbbbbssago",
            "oaabbbbbbbbbbbbbsssago",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "Eh.E......Eh.E",
                ".EE........EE.",
                ".EE........EE.",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "Eh.E......Eh.E",
                ".EE........EE.",
                ".EE........EE.",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "Eh.E......Eh.E",
                ".EE........EE.",
                ".EE........EE.",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
            ]),
        ], palette: [
            "O": 0x79839A, "l": 0xF8FAFC, "o": 0x3C4254, "b": 0xE1E7EE, "h": 0xFFFFFF, "s": 0xB4BECD, "E": 0x24163F, "a": 0x8B95AB,
            "d": 0xFFC94D, "c": 0xFF9BBD, "e": 0xEF9A2C, "f": 0xC8453C, "g": 0x5D6780,
        ], paws: ["o": 0x2B303E, "s": 0x4A5264, "b": 0x66708A, "l": 0x8B95AB, "O": 0x2B303E],
        accent: Accent(light: 0xBFE2FB, base: 0x74B8EC, shade: 0x3F7DB4))
    private static let seoul = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOllllllalbboo....",
            "...Olalhhlllllbabbo...",
            "..Olahhhhllllllbbbbo..",
            "..Olaahlllllllbbbabo..",
            ".Ollhhlllllllbbbbbbbo.",
            ".Ollllllllllbbbbbbbso.",
            ".Olllllllllbbbbbbbbso.",
            "Ollllddllbbbbbbddbbsso",
            "Ollldlldbbbbbbdbbdbsso",
            "Ollllllbbbbbbbbbbbbsso",
            "Ollcccbbebbbbebbcccsso",
            "Olbbbbbbbeffebbbbbssso",
            "obbbbbbbbbobbbbboossso",
            "oobbooobbooobbboooosoo",
            "oooooooooooooooooooooo",
            "oogooggoooooogoooggooo",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".dd........dd.",
                "diid......diid",
                ".ii........ii.",
                ".dd........dd.",
                "....be..eb....",
                ".....beeb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "dd........dd",
                "............",
                "...be..eb...",
                "....beeb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".dd........dd.",
                "diid......diid",
                ".ii........ii.",
                ".dd........dd.",
                "....b.ee.b....",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".dd........dd.",
                "diid......diid",
                ".ii........ii.",
                ".dd........dd.",
                "....b.ee.b....",
                "......ob......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "dd........dd",
                "............",
                "...b.ee.b...",
                "....bobb....",
            ]),
        ], palette: [
            "O": 0x5268C4, "l": 0x3F53A8, "o": 0x0D1236, "a": 0xFFF1B8, "b": 0x2B3B88, "h": 0x8EA2F0, "s": 0x1D2968, "d": 0xF4F1FF,
            "c": 0xFF8FB4, "e": 0xFF6F8F, "f": 0xFFB3C4, "g": 0xFFD76A, "i": 0x0B0A1C,
        ], paws: ["o": 0x0D1236, "s": 0x1D2968, "b": 0x2B3B88, "l": 0x3F53A8, "O": 0x5268C4],
        accent: Accent(light: 0xB4C3FF, base: 0x6D84EA, shade: 0x3B4FAE))
    private static let dev = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOllllllllbboo....",
            "...Olllhhlllllbbbbo...",
            "..Ollhhhaaaaaalbbbbo..",
            "..Olhhaaaaaaaaddbbbo..",
            ".Ollhaaaaaaaaaaddbbbo.",
            ".Ollaaaaaaaaaaaaddbso.",
            ".Ollaaaaaaaaaaaaddbso.",
            "OlllaEEaaaaaaaaEEdbsso",
            "OlllEaaEaaaaaaEadEbsso",
            "Olllaaaaaaaaaaadddbsso",
            "OllcccaaMaaaaMadcccsso",
            "OlbbbbaaaMmmMaddbbssso",
            "obbbbbbbddddddbbbbssso",
            "obbbbbbbbebbebbbbsssso",
            "obbbbbbbbebbebbbbsssso",
            "obbbbbbbbebbebbbssssso",
        ], faces: [
            .open: Face(dx: 13, dy: -9, rows: [
                "E..E......E..E",
                ".WE........WE.",
                ".EE........EE.",
                "....aM..Ma....",
                ".....aMMa.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "aa........ad",
                "EE........EE",
                "............",
                "...aM..Ma...",
                "....aMMa....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....a.MM.a....",
                ".....a..a.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....a.MM.a....",
                "......aa......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "aa........ad",
                "EE........EE",
                "............",
                "...a.MM.a...",
                "....aaaa....",
            ]),
        ], palette: [
            "O": 0x565B69, "l": 0xA8AEBB, "o": 0x2B2E3A, "b": 0x868C9B, "h": 0xCBD0DA, "a": 0xD9CFFF, "d": 0xB9A8FF, "s": 0x626775,
            "E": 0x24163F, "c": 0xF59BC8, "M": 0x4A1631, "m": 0xFF7FA8, "e": 0xE6E9F0, "W": 0xFFFFFF,
        ], paws: ["o": 0x2B2E3A, "s": 0x626775, "b": 0x868C9B, "l": 0xA8AEBB, "O": 0x565B69],
        accent: Accent(light: 0xC3CAD8, base: 0x8F97A8, shade: 0x555B6A))
    private static let strawberryCake = Person(
        dx: 9, dy: -23, rows: [
            "...........a..........",
            "...........c..........",
            "......dd...e...dd.....",
            ".....ffff..c..ffff....",
            ".....fgfg..e..fgfg....",
            ".....ffffeeeeeffff....",
            "......OOeeeeeeoo......",
            "....OOeeeeeeeeeeoo....",
            "...Oleeeeeeeeeeiibo...",
            "..Oleeeeeeeeeeeeiibo..",
            "..Oleeheeelleeebiibo..",
            ".Ollehllellllebbbibbo.",
            ".Ollllllllllbbbbbbbso.",
            ".Olllllllllbbbbbbbbso.",
            "OllllEEllbbbbbbEEbbsso",
            "OlllEllEbbbbbbEbbEbsso",
            "Ollllllbbbbbbbbbbbbsso",
            "OllcccbbMbbbbMbbcccsso",
            "OlbbbbbbbMmmMbbbbbssso",
            "obbbbbbbbbbbbbbbbbssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbssssso",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....bM..Mb....",
                ".....bMMb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...bM..Mb...",
                "....bMMb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                "......bb......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...b.MM.b...",
                "....bbbb....",
            ]),
        ], palette: [
            "a": 0xFFD25E, "c": 0xFF7F9F, "d": 0x5DBB63, "e": 0xFFFDF6, "f": 0xE2404A, "g": 0xFFB3A8, "O": 0xB05878, "o": 0x7A3050,
            "l": 0xFFD7E2, "i": 0xE9D9D0, "b": 0xFFB9CD, "h": 0xFFF4F7, "s": 0xEA8FAE, "E": 0x24163F, "M": 0x4A1631, "m": 0xFF7FA8,
            "W": 0xFFFFFF,
        ], paws: ["o": 0x7A3050, "s": 0xEA8FAE, "b": 0xFFB9CD, "l": 0xFFD7E2, "O": 0xB05878],
        accent: Accent(light: 0xFFD7E2, base: 0xFF9FBB, shade: 0xB85878))
    private static let chocoCake = Person(
        dx: 9, dy: -24, rows: [
            ".......a....dd........",
            ".......e...ffff.......",
            ".......g...fiff.......",
            ".......e...ffif.......",
            ".......g...gffg.......",
            ".......e..gggggg......",
            ".......gOOOOOO........",
            "......Oejjjjjjoo......",
            "....OOjjjjjjjjjjoo....",
            "...Oljjjjjjjjjjjjbo...",
            "..Oljjjjjjjjjjjjjjbo..",
            "..Oljjhjjjlljjjbjjbo..",
            ".Olljhlljlllljbbbjbbo.",
            ".Ollllllllllbbbbbbbso.",
            ".Olllllllllbbbbbbbbso.",
            "OllllEEllbbbbbbEEbbsso",
            "OlllEllEbbbbbbEbbEbsso",
            "Ollllllbbbbbbbbbbbbsso",
            "OllcccbbMbbbbMbbcccsso",
            "OlbbbbbbbMmmMbbbbbssso",
            "oggggggggggggggggggggo",
            "oggggggggggggggggggggo",
            "obbbbbbbbbbbbbbbbsssso",
            "okkkkkkkkkkkkkkkkkkkko",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....bM..Mb....",
                ".....bMMb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...bM..Mb...",
                "....bMMb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....b.MM.b....",
                "......bb......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "............",
                "...b.MM.b...",
                "....bbbb....",
            ]),
        ], palette: [
            "a": 0xFFD25E, "d": 0x5DBB63, "e": 0xFF9FBB, "f": 0xE2404A, "g": 0xFFF6EA, "i": 0xFFB3A8, "O": 0x5C3420, "j": 0x5A3018,
            "o": 0x2E160C, "l": 0xB58058, "b": 0x94603D, "h": 0xDFB48A, "s": 0x6E4128, "E": 0x24163F, "c": 0xFF9BA6, "M": 0x4A1631,
            "m": 0xFF7FA8, "k": 0xF0A0AE, "W": 0xFFFFFF,
        ], paws: ["o": 0x2E160C, "s": 0x6E4128, "b": 0x94603D, "l": 0xB58058, "O": 0x5C3420],
        accent: Accent(light: 0xE6BD94, base: 0xA86F48, shade: 0x6A4028))
    private static let hwoo = Person(
        dx: 9, dy: -18, rows: [
            "........OOOOOO........",
            "......OOlllllloo......",
            "....OOllllllllbboo....",
            "...Olllhhlllllbbbbo...",
            "..Ollhhhhllllllbbbbo..",
            "..Olhhhlllllllbbbbbo..",
            ".Ollhhlllllllbbbbbbbo.",
            ".Ollllllllllbbbbbbbso.",
            ".Olllllllllbbbbbbbbso.",
            "Ollllaallbbbbbbaabbsso",
            "Olllallabbbbbbabbabsso",
            "Ollllllbbbbbbbbbbbbsso",
            "Ollcccbbdbbbbdbbcccsso",
            "Olbbbbbbbdeedbbbbbssso",
            "obbbbbbbbbbbbbbbbbssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbbsssso",
            "obbbbbbbbbbbbbbbssssso",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".aa........aa.",
                "affa......affa",
                ".ff........ff.",
                ".aa........aa.",
                "....bd..db....",
                ".....bddb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "aa........aa",
                "............",
                "...bd..db...",
                "....bddb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".aa........aa.",
                "affa......affa",
                ".ff........ff.",
                ".aa........aa.",
                "....b.dd.b....",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".aa........aa.",
                "affa......affa",
                ".ff........ff.",
                ".aa........aa.",
                "....b.dd.b....",
                "......bb......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "aa........aa",
                "............",
                "...b.dd.b...",
                "....bbbb....",
            ]),
        ], palette: [
            "O": 0x37CFE4, "l": 0x272647, "o": 0xEE4FB2, "b": 0x1C1B36, "h": 0x454472, "s": 0x12112A, "a": 0xF4F1FF, "c": 0xFF9BC4,
            "d": 0xFF6F8F, "e": 0xFFB3C4, "f": 0x0B0A1C,
        ], paws: ["o": 0xEE4FB2, "s": 0x12112A, "b": 0x1C1B36, "l": 0x272647, "O": 0x37CFE4],
        accent: Accent(light: 0x7FE6F2, base: 0xEE4FB2, shade: 0x6A2A78))
    private static let pepero = Person(
        dx: 8, dy: -23, rows: [
            "...aa..............aa...",
            "...da..............da...",
            "...da..........aa..da...",
            "...ef..........da..ef...",
            "...ef..........ef..ef...",
            "...ef....OOOOOOef..ef...",
            "...ef..OOlllllloo..ef...",
            "...efOOllllllllbbooef...",
            "...eOlllhhlllllbbbbof...",
            "...Ollhhhhllllllbbbbo...",
            "...Olhhhlllllllbbbbbo...",
            "..Ollhhlllllllbbbbbbbo..",
            "..Ollllllllllbbbbbbbso..",
            "..Olllllllllbbbbbbbbso..",
            ".OllllEEllbbbbbbEEbbsso.",
            ".OlllEllEbbbbbbEbbEbsso.",
            ".OllllllbMbbbbMbbbbbsso.",
            ".OllcccbbbMmmMbbbcccsso.",
            "gggggggggggggggggggggggg",
            "ijjjjjjkjkjjjkjkjjjjjjii",
            "ijjjjjjkjkjjjkjkjjjjjjii",
            "ijjjjjjkjkjkjkjkjjjjjjii",
            "ijjjjjjjjjjjjjjjjjjjjjii",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE.bM..Mb.EE.",
                ".....bMMb.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "...bM..Mb...",
                "....bMMb....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE.b.MM.b.EE.",
                ".....b..b.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE.b.MM.b.EE.",
                "......bb......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
                "...b.MM.b...",
                "....bbbb....",
            ]),
        ], palette: [
            "a": 0xB97A34, "d": 0xF0B868, "e": 0x8A4C2A, "f": 0x5A2C18, "O": 0x5944B4, "l": 0xE6DCFF, "o": 0x2E2170, "b": 0xC9B9FF,
            "h": 0xFBF8FF, "s": 0xA08CF8, "E": 0x24163F, "M": 0x4A1631, "c": 0xFF9BC4, "m": 0xFF7FA8, "g": 0xFFD25E, "i": 0xA3141F,
            "j": 0xD8252F, "k": 0xFFF6EA, "W": 0xFFFFFF,
        ], paws: ["o": 0x2E2170, "s": 0xA08CF8, "b": 0xC9B9FF, "l": 0xE6DCFF, "O": 0x5944B4],
        accent: Accent(light: 0xFF8B80, base: 0xD8252F, shade: 0x8C1420))
    private static let santa = Person(
        dx: 9, dy: -23, rows: [
            ".........WWWW.........",
            "........WWWWaa........",
            "........WWWaaa........",
            ".........aaaa.........",
            "........ObbbsO........",
            "........bbbbss........",
            "......OOlllllloo......",
            "....OOllllllllbboo....",
            "...Olllhhlllllbbbbo...",
            "..OllhWWWWWWWWaabbbo..",
            "..OlhWWWWWWWWWWaabbo..",
            ".Ollddddddddddddeebbo.",
            ".Ollddddddddddddeebso.",
            ".Ollddddddddddddeebso.",
            "OllldEEddddddddEEebsso",
            "OlllEddEddddddEdeEbsso",
            "OlllWdddddffdddeeabsso",
            "OllcccWWgWWWWgWWcccsso",
            "OlbbWWWWWgmmgWWWaassso",
            "obbbbWWWWWWWWWWWabssso",
            "obbbbbWWWWWWWWaabsssso",
            "obbbbbbWWWWWaaabbsssso",
            "obbbbbbbbbbbbbbbssssso",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....Wg..gW....",
                ".....WggW.....",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "dd........de",
                "EE........EE",
                "............",
                "...Wg..gW...",
                "....WggW....",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....W.gg.W....",
                ".....W..W.....",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
                "....W.gg.W....",
                "......WW......",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "dd........de",
                "EE........EE",
                "............",
                "...W.MM.W...",
                "....WWWW....",
            ]),
        ], palette: [
            "W": 0xFFFFFF, "a": 0xCFD6E2, "O": 0x8C1A24, "b": 0xDC2F38, "s": 0xB01C26, "l": 0xF4676A, "o": 0x5A0F16, "h": 0xFFC0B8,
            "d": 0xFFE0CF, "e": 0xF6C6B0, "E": 0x24163F, "f": 0xF0908C, "c": 0xFF8F9A, "g": 0xA8323A, "m": 0xFF7FA8, "M": 0x4A1631,
        ], paws: ["o": 0x5B6272, "s": 0xCFD6E2, "b": 0xFFFFFF, "l": 0xFFFFFF, "O": 0x5B6272],
        accent: Accent(light: 0xFF9A94, base: 0xDC2F38, shade: 0x8C1420))
    private static let reindeer = Person(
        dx: 8, dy: -25, rows: [
            "aa....................aa",
            "ada..a............a..ada",
            "adaada............adaada",
            ".addda............addda.",
            "..aadda..........addaa..",
            "....adda........adda....",
            ".....adda......adda.....",
            ".........OOOOOO.........",
            ".......OOlllllloo.......",
            ".....OOllllllllbboo.....",
            "....Olllhhlllllbbbbo....",
            ".OOOllhhhhllllllbbbbooo.",
            "OeeOlhhhlllllllbbbbboeeo",
            "OeOllhhlllllllbbbbbbboeo",
            ".OOllllllllllbbbbbbbsoo.",
            "..Olllllllllbbbbbbbbso..",
            ".OllllEEllbbbbbbEEbbsso.",
            ".OlllEllEbbbbbbEbbEbsso.",
            ".Ollllllbbffffbbbbbbsso.",
            ".Ollcccbbffggffbbcccsso.",
            ".Olbbbbbbffffffbbbbssso.",
            ".obbbbbbbffiiffbbbbssso.",
            ".ojjjjjjjjjjjjjjjjjjjjo.",
            ".okkkknnkkknnkkknnkkkko.",
            ".obbbbnpbbbnpbbbnpsssso.",
        ], faces: [
            .open: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
            ]),
            .blink: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
            ]),
            .asking: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
            ]),
            .worried: Face(dx: 13, dy: -10, rows: [
                ".EE........EE.",
                "EW.E......EW.E",
                ".EE........EE.",
                ".EE........EE.",
            ]),
            .sleep: Face(dx: 14, dy: -9, rows: [
                "ll........bb",
                "EE........EE",
            ]),
        ], palette: [
            "a": 0x6B4A2E, "d": 0xE2C39A, "O": 0x6B4028, "l": 0xD59C69, "o": 0x3A2014, "b": 0xB87A4A, "h": 0xF2CFA4, "e": 0xE9A08F,
            "s": 0x8F5634, "E": 0x24163F, "f": 0xECD2AE, "c": 0xFF9BAE, "g": 0x4A2316, "i": 0xC8303C, "j": 0xD5303A, "k": 0x9C1C28,
            "n": 0xFFD25E, "p": 0xC98A22, "W": 0xFFFFFF,
        ], paws: ["o": 0x3A2014, "s": 0x8F5634, "b": 0xB87A4A, "l": 0xD59C69, "O": 0x6B4028],
        accent: Accent(light: 0xF0CFA0, base: 0xCF9257, shade: 0x8F5A33))
}
