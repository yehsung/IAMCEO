import ImageIO
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0: 비서의 접수대. 고른 아잉이가 앉고, PM 과 팀장은 자리도 크기도 그대로다.
@MainActor
final class OfficeSecretaryDeskTests: XCTestCase {
    private func member(_ id: String, _ kind: String, _ status: String = "idle") -> Member {
        var value = Member(id: id); value.kind = kind; value.name = id; value.status = status; return value
    }
    private func team(_ count: Int, lead: Bool = true, secretary: Bool = true, status: String = "idle") -> [Member] {
        (lead ? [member("pm", "conductor")] : []) + (secretary ? [member("s", "secretary", status)] : []) + (0..<count).map { member("w\($0)", "worker") }
    }
    private func map(_ members: [Member], width: CGFloat, wide: Bool = false, scale: CGFloat? = nil, skin: OfficeSkin = .night,
                     character: SecretaryCharacter?, away: Set<String> = []) -> OfficeMap {
        let decor = OfficeDecor(desks: Dictionary(uniqueKeysWithValues: members.map { ($0.id, OfficeDeskDecor(away: away.contains($0.id))) }))
        return OfficeMap.build(OfficeLayoutInput(members: members, placeholder: false, width: width, displayScale: scale ?? (wide ? 2 : 3), wide: wide,
                                                 decor: decor, forcedPixel: nil, skin: skin, aisle: wide && width == 480 ? OfficeMap.panelAisle : OfficeMap.bandAisle,
                                                 character: character))
    }
    private func scene(_ map: OfficeMap, _ members: [Member], character: SecretaryCharacter?, skin: OfficeSkin = .night) -> OfficeScene {
        var scene = OfficeScene(map: map, cast: .build(map: map, members: members), plans: [:], residents: [:], screens: [:], batteries: [], still: false, skin: skin)
        scene.secretary = character.map { OfficeSecretaryLook($0, skin: skin, pixel: map.pixel, scale: 2) }
        return scene
    }
    private let widths: [(CGFloat, Bool)] = [(268, false), (283, false), (323, false), (338, false), (388, false), (440, false),
                                             (480, true), (620, true), (900, true), (1100, true)]

    // MARK: 자리

    /// 접수대를 놓기 전(65189e72)의 배치를 그대로 적어 둔 값. 접수대가 있든 없든 PM 과 팀장은 이 자리다.
    func testLeadAndTeamKeepTheSeatsTheyHadBeforeTheCounter() {
        let before: [(CGFloat, Bool, Int, CGSize, String, small: String)] = [
            (338, false, 5, CGSize(width: 144, height: 160), "pm:49,32 w0:10,96 w1:10,113 w2:58,96 w3:58,113 w4:106,96", "5,33"),
            (283, false, 2, CGSize(width: 121, height: 118), "pm:48,32 w0:20,96 w1:72,96", "4,33"),
            (480, true, 6, CGSize(width: 160, height: 154), "pm:57,32 w0:14,92 w1:14,109 w2:66,92 w3:66,109 w4:118,92 w5:118,109", "13,33"),
            (1100, true, 4, CGSize(width: 366, height: 154), "pm:160,32 w0:143,92 w1:143,109 w2:195,92 w3:195,109", "116,33"),
        ]
        for (width, wide, count, size, desks, small) in before {
            for character in [nil, SecretaryCharacter.aing, .reindeer] {
                let map = map(team(count), width: width, wide: wide, character: character)
                XCTAssertEqual(map.size, size, "\(width)"); XCTAssertEqual(map.pixel, wide ? 3 : 7.0 / 3, accuracy: 0.001)
                func at(_ desk: OfficeDesk) -> String { "\(Int(desk.origin.x)),\(Int(desk.origin.y))" }
                XCTAssertEqual(map.desks.filter { $0.id != "s" }.map { "\($0.id):\(at($0))" }.joined(separator: " "), desks, "\(width)")
                if character == nil { XCTAssertEqual(map.desks.first { $0.id == "s" }.map(at), small, "고른 아잉이가 없으면 비서도 예전 자리다") }
            }
        }
    }

    func testCounterMovesNobodyElse() throws {
        for (width, wide) in widths {
            for count in 0...10 {
                for skin in count == 5 ? OfficeSkin.allCases : [.graphite] {
                    let label = "폭 \(width) 팀장 \(count) \(skin)"
                    let people = team(count), old = map(people, width: width, wide: wide, skin: skin, character: nil)
                    let new = map(people, width: width, wide: wide, skin: skin, character: .busan)
                    XCTAssertEqual(new.pixel, old.pixel, label); XCTAssertEqual(new.size, old.size, label); XCTAssertEqual(new.plateHeight, old.plateHeight, label)
                    XCTAssertEqual(new.desks.map(\.id), old.desks.map(\.id), label)
                    for (a, b) in zip(new.desks, old.desks) where a.id != "s" {
                        XCTAssertEqual(a.origin, b.origin, label); XCTAssertEqual(a.seat, b.seat, label); XCTAssertEqual(a.arrive, b.arrive, label)
                        XCTAssertEqual(a.cell, b.cell, label); XCTAssertEqual(a.plate, b.plate, label); XCTAssertEqual(a.screen, b.screen, label)
                        if a.id != "pm" { XCTAssertEqual(a.approach, b.approach, label) }
                    }
                    // 움직이지 않는 가구: 비서의 작은 책상 하나만 빠진다.
                    let small = try XCTUnwrap(old.desks.first { $0.id == "s" }).origin
                    XCTAssertEqual(new.furniture.map(\.bounds), old.furniture.map(\.bounds).filter { $0.origin != CGPoint(x: small.x, y: small.y - 13) }, label)
                    // 앉은 사람의 모습과 자리도 같다.
                    let now = 812_000_000.4, a = scene(new, people, character: nil).actors(at: now), b = scene(old, people, character: nil).actors(at: now)
                    for (x, y) in zip(a, b) where x.id != "s" {
                        XCTAssertEqual(x.point, y.point, label); XCTAssertEqual(x.frame, y.frame, label); XCTAssertEqual(x.sortY, y.sortY, label)
                    }
                }
            }
        }
    }

    func testCounterStandsBesideTheLead() throws {
        for (width, wide) in widths {
            for count in 0...10 {
                let label = "폭 \(width) 팀장 \(count)", map = map(team(count), width: width, wide: wide, character: .aing)
                let lead = try XCTUnwrap(map.desks.first { $0.id == "pm" }), seat = try XCTUnwrap(map.desks.first { $0.id == "s" })
                XCTAssertEqual(seat.row, .secretary)
                XCTAssertEqual(seat.origin.y + 16, lead.origin.y + 14, "두 책상의 바닥 줄이 나란하다")
                // 팀장이 많아 줄이 넓어져도 PM 곁을 떠나지 않는다: 예전 작은 책상의 16도트보다 멀어지지 않는다.
                XCTAssertTrue((7...16).contains(lead.origin.x - (seat.origin.x + 40)), "\(label): \(lead.origin.x - (seat.origin.x + 40))")
                XCTAssertGreaterThanOrEqual(seat.origin.x, 1, label)
                XCTAssertEqual(seat.plate, OfficePlateSlot(center: seat.origin.x + 20, minX: 2, maxX: map.size.width - 2, y: lead.plate.y, above: false))
                // 그 사이에서 첫 열 팀장의 가운데에 맞춘다.
                let column = map.desks.filter { $0.id.hasPrefix("w") }.map(\.plate.center).min()
                let free = lead.origin.x - 47
                XCTAssertEqual(seat.origin.x, max(1, lead.origin.x - 56, min(free, column.map { $0 - 20 } ?? free)), label)
                // 누르는 자리: 44pt 이상이고 장면 안이며, 누구의 자리와도 겹치지 않는다.
                XCTAssertGreaterThanOrEqual(seat.cell.width * map.pixel, 44, label); XCTAssertGreaterThanOrEqual(seat.cell.height * map.pixel, 44, label)
                XCTAssertGreaterThanOrEqual(seat.cell.minX, 0, label)
                for desk in map.desks where desk.id != "s" { XCTAssertFalse(desk.cell.intersects(seat.cell), "\(label) \(desk.id)") }
                // 접수대를 뚫지 않고 PM 과 팀장 자리를 오갈 수 있다(칸 사이가 좁아 전에도 길이 없던 자리는 그대로 없다).
                let old = self.map(team(count), width: width, wide: wide, character: nil)
                let oldFrom = try XCTUnwrap(old.walk.nearestOpen(to: try XCTUnwrap(old.desks.first { $0.id == "pm" }).approach))
                let from = try XCTUnwrap(map.walk.nearestOpen(to: lead.approach)), counter = CGRect(x: seat.origin.x, y: seat.origin.y, width: 40, height: 16)
                XCTAssertGreaterThan(lead.approach.x, lead.origin.x + 47)
                for desk in map.desks where desk.id != "pm" {
                    if desk.id != "s", old.walk.route(from: oldFrom, to: try XCTUnwrap(old.walk.nearestOpen(to: desk.approach))) == nil { continue }
                    let route = try XCTUnwrap(map.walk.route(from: from, to: try XCTUnwrap(map.walk.nearestOpen(to: desk.approach))), "\(label) → \(desk.id)")
                    for (p, q) in zip(route, route.dropFirst()) {
                        XCTAssertFalse(counter.intersects(CGRect(x: min(p.x, q.x), y: min(p.y, q.y), width: abs(p.x - q.x) + 0.1, height: abs(p.y - q.y) + 0.1)), label)
                    }
                }
            }
        }
    }

    func testCounterWithoutALeadTakesTheCentre() throws {
        let map = map(team(3, lead: false), width: 338, character: .gold)
        XCTAssertEqual(try XCTUnwrap(map.desks.first { $0.id == "s" }).origin, CGPoint(x: 52, y: 30))
    }

    /// 비서가 없으면 고른 아잉이가 넘어와도 달라지는 것이 없다.
    func testWithoutASecretaryNothingChanges() {
        let people = team(4, secretary: false), a = map(people, width: 338, character: .aing), b = map(people, width: 338, character: nil)
        XCTAssertEqual(a.layout, b.layout); XCTAssertEqual(a.desks.map(\.cell), b.desks.map(\.cell)); XCTAssertEqual(a.desks.map(\.approach), b.desks.map(\.approach))
        XCTAssertEqual(a.furniture.map(\.bounds), b.furniture.map(\.bounds)); XCTAssertEqual(a.walk.open, b.walk.open)
    }

    func testOnlySecretaryProjectsOnANewServerGetTheCounter() {
        func project(_ secretary: ProjectSecretary?, _ change: (inout Project) -> Void = { _ in }) -> Project {
            var value = Project(id: "p"); value.secretary = secretary; change(&value); return value
        }
        let on = ProjectSecretary(enabled: true, character: "aing_seoul")
        XCTAssertEqual(OfficeView.deskCharacter(project(on)), .seoul)
        XCTAssertEqual(OfficeView.deskCharacter(project(ProjectSecretary(enabled: true, character: "aing_later"))), .aing, "더 새로운 서버의 모르는 아잉이")
        XCTAssertNil(OfficeView.deskCharacter(project(nil)), "비서가 없는 프로젝트")
        XCTAssertNil(OfficeView.deskCharacter(project(ProjectSecretary(enabled: false, character: "aing"))), "비서 모드가 꺼짐")
        XCTAssertNil(OfficeView.deskCharacter(project(ProjectSecretary(enabled: true))), "아잉이를 싣지 않는 옛 서버")
        XCTAssertNil(OfficeView.deskCharacter(project(on) { $0.archived = true }), "보관함")
        XCTAssertNil(OfficeView.deskCharacter(project(on) { $0.isHq = true }), "본사")
    }

    // MARK: 모습

    func testEveryStatusHasItsOwnLook() throws {
        let map = map(team(1), width: 338, character: .aing)
        func pose(_ status: String, still: Bool = true, t: Double = 812_000_000) throws -> OfficeSecretaryPose {
            var scene = scene(map, team(1, status: status), character: nil); scene.still = still
            return try XCTUnwrap(scene.actors(at: t).first { $0.id == "s" }?.secretary)
        }
        XCTAssertEqual(try pose("idle"), OfficeSecretaryPose())
        XCTAssertEqual(try pose("working"), OfficeSecretaryPose(sign: .talking(1)))
        XCTAssertEqual(try pose("waiting"), OfficeSecretaryPose(sign: .waiting))
        XCTAssertEqual(try pose("blocked"), OfficeSecretaryPose(mood: .worried, sign: .waiting))
        XCTAssertEqual(try pose("error"), OfficeSecretaryPose(mood: .worried))
        XCTAssertEqual(try pose("asleep"), OfficeSecretaryPose(asleep: true))
        // 일할 때만 간판의 점과 숨이 움직인다. 나머지와 움직임 줄이기에서는 한 모습에 머문다.
        for status in ["idle", "working", "waiting", "blocked", "error", "asleep"] {
            var seen = Set<OfficeSecretaryPose>(), still = Set<OfficeSecretaryPose>()
            for i in 0..<600 {
                seen.insert(try pose(status, still: false, t: 812_000_000 + Double(i) / 12)); still.insert(try pose(status, t: 812_000_000 + Double(i) / 12))
            }
            XCTAssertEqual(still.count, 1, status)
            XCTAssertEqual(seen.count > 1, status == "working", status)
            XCTAssertTrue(seen.allSatisfy { (0...1).contains($0.breath) }, status)
            if status == "working" { XCTAssertEqual(Set(seen.map(\.sign)).count, 4) }
        }
    }

    /// 숨은 1도트보다 작고, 아랫변과 폭은 그대로라 접수대에 붙어 있다.
    func testBreathIsTinyAndKeepsTheSeat() {
        let rest = OfficeSecretaryDesk.face(.aing, OfficeSecretaryPose()), full = OfficeSecretaryDesk.face(.aing, OfficeSecretaryPose(breath: 1))
        XCTAssertEqual(full.maxY, rest.maxY, accuracy: 0.001); XCTAssertEqual(full.minX, rest.minX); XCTAssertEqual(full.width, rest.width)
        XCTAssertGreaterThan(rest.minY - full.minY, 0); XCTAssertLessThan(rest.minY - full.minY, 1)
        // 가만히 있을 때는 도트 칸에 맞아 다시 줄이지 않고 그대로 놓인다.
        XCTAssertEqual(rest, rest.integral)
    }

    func testAnAbsentSecretaryLeavesAnEmptyCounter() throws {
        let people = team(2, status: "offline"), map = map(people, width: 338, character: .aing, away: ["s"])
        XCTAssertFalse(scene(map, people, character: .aing).actors(at: 0).contains { $0.id == "s" })
        let seat = try XCTUnwrap(map.desks.first { $0.id == "s" })
        let desk = try XCTUnwrap(map.furniture.first { $0.bounds.minX == seat.origin.x && $0.bounds.maxY == seat.origin.y + 16 })
        XCTAssertEqual(desk.art.opacity, OfficeMap.awayOpacity)
    }

    func testSecretaryAppearsInPlaceInsteadOfWalking() throws {
        let people = team(2), map = map(people, width: 338, character: .aing)
        let actor = try XCTUnwrap(scene(map, people, character: .aing).actors(at: 0).first { $0.id == "pm" })
        XCTAssertNil(OfficeStage.plan("s", from: actor, old: .hidden, to: .seat(1, .resting), map: map, t: 0, still: false))
    }

    func testTapsReachTheSecretaryAndTheLead() throws {
        for character in SecretaryCharacter.allCases {
            let people = team(5), map = map(people, width: 338, character: character), scene = scene(map, people, character: character)
            let seat = try XCTUnwrap(map.desks.first { $0.id == "s" }).origin, lead = try XCTUnwrap(map.desks.first { $0.id == "pm" }).origin
            for point in [CGPoint(x: seat.x + 20, y: seat.y - 10), CGPoint(x: seat.x + 1, y: seat.y + 14), CGPoint(x: seat.x + 39, y: seat.y + 2), CGPoint(x: seat.x + 4, y: seat.y - 12)] {
                XCTAssertEqual(scene.hit(point, t: 0), "s", "\(character) \(point)")
            }
            XCTAssertEqual(scene.hit(CGPoint(x: lead.x, y: lead.y + 5), t: 0), "pm", "\(character)")
        }
    }

    // MARK: 그림

    /// 앱에 싣는 그림 파일.
    private func file(_ name: String) throws -> CGImage {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let url = root.appendingPathComponent("Resources/Characters/Characters.xcassets/\(name).imageset/\(name).png")
        let source = try XCTUnwrap(CGImageSourceCreateWithURL(url as CFURL, nil), name)
        return try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil), name)
    }
    /// 그림이 있는 곳(위에서 잰 0~1). `alpha` 보다 옅은 화소는 없는 것으로 본다.
    private func drawn(_ picture: CGImage, alpha: UInt8) throws -> CGRect {
        let side = 128
        let context = try XCTUnwrap(CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4, space: CGColorSpaceCreateDeviceRGB(),
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(picture, in: CGRect(x: 0, y: 0, width: side, height: side))
        let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        var box = CGRect.null
        for y in 0..<side { for x in 0..<side where bytes[(y * side + x) * 4 + 3] > alpha { box = box.union(CGRect(x: x, y: y, width: 1, height: 1)) } }
        return CGRect(x: box.minX / 128, y: box.minY / 128, width: box.width / 128, height: box.height / 128)
    }

    /// 13종 모두 뿔과 촛불까지 상자 안에 들고, 몸의 아래는 접수대가 가린다.
    func testEveryCharacterFitsTheCounterWhole() throws {
        let box = OfficeSecretaryDesk.box
        for character in SecretaryCharacter.allCases {
            for mood in [SecretaryCharacter.Mood.calm, .worried] {
                let name = character.image(mood), picture = try file(name)
                XCTAssertEqual(picture.width, picture.height, name)
                let part = try drawn(picture, alpha: 25)
                for breath in [0.0, 1] {
                    let face = OfficeSecretaryDesk.face(character, OfficeSecretaryPose(mood: mood, breath: breath))
                    let body = CGRect(x: face.minX + part.minX * face.width, y: face.minY + part.minY * face.height, width: part.width * face.width, height: part.height * face.height)
                    XCTAssertGreaterThanOrEqual(body.minY, box.minY, name); XCTAssertGreaterThanOrEqual(body.minX, box.minX, name)
                    XCTAssertLessThanOrEqual(body.maxX, box.maxX, name)
                    XCTAssertGreaterThan(body.maxY, 1, "\(name): 접수대와 몸 사이가 뜨지 않는다"); XCTAssertLessThan(body.maxY, OfficeSecretaryDesk.height, name)
                }
            }
            // 자도 머리는 보인다.
            let asleep = OfficeSecretaryDesk.face(character, OfficeSecretaryPose(asleep: true)), head = try drawn(file(character.image()), alpha: 25)
            XCTAssertLessThan(asleep.minY + head.minY * asleep.height, -3.5, "\(character)")
        }
    }

    /// 비서의 몸집은 옆의 PM(도트 아잉이)과 비슷하다: 폭과 높이가 2도트 안에서 같다.
    func testTheSecretaryIsAboutAsBigAsTheLead() throws {
        let part = try drawn(file("aing-calm"), alpha: 128), face = OfficeSecretaryDesk.face(.aing, OfficeSecretaryPose())
        let people = team(2), map = map(people, width: 338, character: .aing)
        let actor = try XCTUnwrap(scene(map, people, character: .aing).actors(at: 0).first { $0.id == "pm" })
        // 왕관을 뺀 몸.
        let lead = OfficeShapeSet(accessory: nil).art(actor.frame).bounds
        let width = part.width * face.width, height = -(face.minY + part.minY * face.height)
        XCTAssertEqual(width, lead.width, accuracy: 2)
        XCTAssertGreaterThanOrEqual(height, 12); XCTAssertLessThanOrEqual(height, lead.height + 2)
    }

    /// 그림을 불러오지 못해도 자리가 비지 않는다: 같은 아잉이의 평소 얼굴, 그다음은 기본 아잉이.
    func testMissingPicturesFallBackToTheDefaultCharacter() throws {
        let calm = try file("aing-calm"), worried = try file("aing-worried"), santa = try file("aing_santa-calm")
        func pick(_ files: [String: CGImage], _ mood: SecretaryCharacter.Mood) -> CGImage? { OfficeSecretaryLook.picture(.santa, mood) { files[$0] } }
        XCTAssertTrue(pick(["aing_santa-calm": santa, "aing-worried": worried], .worried) === santa)
        XCTAssertTrue(pick(["aing-calm": calm, "aing-worried": worried], .worried) === worried)
        XCTAssertTrue(pick(["aing-calm": calm], .worried) === calm)
        XCTAssertTrue(OfficeSecretaryLook(.santa, skin: .night, pixel: 3, scale: 2) { name, _, _ in name == "aing-calm" ? calm : nil }.hasFace)
        // 하나도 없으면 다음에 다시 불러온다(OfficeCache).
        XCTAssertFalse(OfficeSecretaryLook(.santa, skin: .night, pixel: 3, scale: 2) { _, _, _ in nil }.hasFace)
    }

    /// 그림은 만들 때 보이는 크기로 한 번씩만 부른다.
    func testPicturesAreLoadedOnceAtTheSizeOnScreen() throws {
        let picture = try file("aing-calm")
        var asked: [String] = []
        _ = OfficeSecretaryLook(.gold, skin: .paper, pixel: 3, scale: 2) { name, size, scale in asked.append("\(name) \(size) \(scale)"); return picture }
        XCTAssertEqual(asked, ["aing_gold-calm 60.0 2.0", "aing_gold-worried 60.0 2.0"])
    }

    /// 잠든 그림은 어두운 테마에서 어둡게, 밝은 테마에서는 옅게 가라앉는다(어둡게 하면 흰 바탕에 얼룩이 진다). 빈 곳은 그대로 비어 있다.
    func testSleepingPictureFadesTheWayTheThemeDoes() throws {
        func center(_ picture: CGImage) throws -> (light: Int, corner: UInt8) {
            let context = try XCTUnwrap(CGContext(data: nil, width: 64, height: 64, bitsPerComponent: 8, bytesPerRow: 256, space: CGColorSpaceCreateDeviceRGB(),
                                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            context.draw(picture, in: CGRect(x: 0, y: 0, width: 64, height: 64))
            let bytes = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self), at = (40 * 64 + 32) * 4
            return (Int(bytes[at]) + Int(bytes[at + 1]) + Int(bytes[at + 2]), bytes[3])
        }
        let awake = try file("aing_gold-calm"), before = try center(awake).light
        for skin in OfficeSkin.allCases {
            let after = try center(XCTUnwrap(OfficeSecretaryLook.asleep(awake, skin: skin)))
            if skin == .paper { XCTAssertGreaterThan(after.light, before) } else { XCTAssertLessThan(after.light, before, "\(skin)") }
            XCTAssertEqual(after.corner, 0, "\(skin)")
        }
    }

    /// 간판과 잠은 가구 그림에서도 갈리고, 밤이 아닌 스킨은 가구만 그 색으로 바뀐다(띠는 아잉이 색 그대로).
    func testFurnitureFollowsTheSignAndTheSkin() {
        typealias Look = OfficeSecretaryLook
        for character in SecretaryCharacter.allCases {
            for skin in OfficeSkin.allCases {
                let signs: [OfficeSecretaryPose.Sign] = [.quiet, .waiting, .talking(0), .talking(1), .talking(2), .talking(nil)]
                let pictures = signs.map { Look.desk(character, sign: $0, asleep: false, skin: skin) } + [Look.desk(character, sign: .quiet, asleep: true, skin: skin)]
                XCTAssertEqual(Set(pictures.map(\.cells)).count, pictures.count, "\(character) \(skin)")
                XCTAssertNotNil(pictures[0].image())
            }
        }
        func at(_ picture: OfficeBitmap, _ x: Int, _ y: Int) -> UInt32 { picture.cells[(y - picture.y) * picture.width + x] }
        let night = Look.desk(.aing, sign: .quiet, asleep: false, skin: .night)
        XCTAssertEqual(at(night, 20, -12), 0, "몸의 자리는 비어 있다")
        for skin in [OfficeSkin.paper, .graphite] {
            let other = Look.desk(.aing, sign: .quiet, asleep: false, skin: skin)
            XCTAssertEqual(at(other, 5, 6), at(night, 5, 6), "아잉이 색 띠")
            XCTAssertEqual(at(other, 20, 2), 0xFF00_0000 | skin.hex(0x5B4F98), "윗판")
        }
    }
}
