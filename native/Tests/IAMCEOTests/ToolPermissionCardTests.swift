import Foundation
import XCTest
@testable import IAMCEO

/// K(E2): 도구 승인 카드(kind "tool_permission"). 서버의 요약을 읽고, 모양이 어긋나도 카드는 보통 결재로 남는다.
final class ToolPermissionCardTests: XCTestCase {
    private func decode(_ json: String) throws -> Decision {
        try JSONDecoder().decode(Decision.self, from: Data(json.utf8))
    }

    func testDecodesToolPermissionSummary() throws {
        let card = try decode(#"""
        {"id":"d1","kind":"tool_permission","who":"결제 연동","title":"명령 실행: bun test","detail":"…","status":"open",
         "options":[{"k":"allow","label":"허용","desc":"이번 한 번만 실행합니다"},{"k":"deny","label":"거절"}],
         "toolPermission":{"tool":"Bash","action":"명령 실행","target":"bun test","cwd":"/tmp/w","expiresAt":"2026-11-13T01:00:00.000Z"}}
        """#)
        XCTAssertTrue(card.isToolPermission)
        XCTAssertEqual(card.toolPermission, ToolPermission(tool: "Bash", action: "명령 실행", target: "bun test", cwd: "/tmp/w", expiresAt: "2026-11-13T01:00:00.000Z"))
        XCTAssertEqual(card.options.map(\.k), ["allow", "deny"])
        XCTAssertNil(card.rec)
    }

    func testMalformedSummaryKeepsTheCard() throws {
        // 요약의 형이 어긋나도 카드는 그대로 읽는다(선택지와 본문으로 답할 수 있다).
        let card = try decode(#"{"id":"d2","kind":"tool_permission","title":"t","options":[{"k":"allow","label":"허용"}],"toolPermission":"bad"}"#)
        XCTAssertTrue(card.isToolPermission)
        XCTAssertNil(card.toolPermission)
        XCTAssertEqual(card.options.map(\.k), ["allow"])
        // 다른 종류는 도구 승인 카드가 아니다.
        XCTAssertFalse(try decode(#"{"id":"d3","kind":"usage_limit"}"#).isToolPermission)
        XCTAssertFalse(try decode(#"{"id":"d4"}"#).isToolPermission)
    }

    // MARK: 0.3.4 승인 카드

    private func info(_ permission: String, options: String = #"[{"k":"allow","label":"허용"},{"k":"deny","label":"거절"}]"#) throws -> PermissionCardInfo {
        let card = try decode(#"{"id":"d5","kind":"tool_permission","title":"명령 실행: ls","status":"open","options":\#(options),"toolPermission":\#(permission)}"#)
        return try XCTUnwrap(PermissionCardInfo(card))
    }

    func testDecodesNewFieldsAndSurvivesBadOnes() throws {
        let card = try decode(#"""
        {"id":"d6","kind":"tool_permission","title":"t","toolPermission":{"tool":"Bash","action":"명령 실행","target":"ls","source":"hook","command":"ls -l",
         "truncated":true,"description":"목록을 봅니다","reasonText":{"code":"card.tool_permission.why_safety","params":{}},"deletes":false,"expiresAt":null}}
        """#)
        let permission = try XCTUnwrap(card.toolPermission)
        XCTAssertEqual(permission.source, "hook")
        XCTAssertEqual(permission.command, "ls -l")
        XCTAssertEqual(permission.truncated, true)
        XCTAssertEqual(permission.description, "목록을 봅니다")
        XCTAssertEqual(permission.reasonText?.code, "card.tool_permission.why_safety")
        XCTAssertEqual(permission.deletes, false)
        // 새 칸의 형이 어긋나면 그 칸만 비운다.
        let odd = try decode(#"{"id":"d7","kind":"tool_permission","toolPermission":{"tool":"Bash","action":"a","target":"ls","source":"hook","command":3,"deletes":"yes","reasonText":"x"}}"#)
        XCTAssertEqual(odd.toolPermission?.target, "ls")
        XCTAssertEqual(odd.toolPermission?.source, "hook")
        XCTAssertNil(odd.toolPermission?.command)
        XCTAssertNil(odd.toolPermission?.deletes)
    }

    func testOnlyCardsWithASourceUseTheNewLook() throws {
        let old = try decode(#"{"id":"d8","kind":"tool_permission","toolPermission":{"tool":"Bash","action":"a","target":"ls"}}"#)
        XCTAssertNil(PermissionCardInfo(old), "옛 서버의 카드는 보통 결재 모양 그대로")
        XCTAssertFalse(old.answersInChat)
        XCTAssertTrue(try decode(#"{"id":"d9","kind":"tool_permission","toolPermission":{"tool":"Bash","action":"a","target":"ls","source":"screen"}}"#).answersInChat)
        XCTAssertTrue(try decode(#"{"id":"d10"}"#).answersInChat)
        XCTAssertFalse(try decode(#"{"id":"d11","kind":"usage_limit"}"#).answersInChat)
    }

    func testCutCardLocksEverythingButDeclining() throws {
        let hook = try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook","command":"x","truncated":true}"#)
        XCTAssertEqual(hook.options.filter(hook.locks).map(\.k), ["allow"])
        XCTAssertNil(hook.option(number: 1), "숫자 단축키로도 허용할 수 없다")
        XCTAssertEqual(hook.option(number: 2)?.k, "deny")
        let screen = #"[{"k":"opt1","label":"Yes"},{"k":"opt2","label":"Yes, and don't ask again"},{"k":"opt3","label":"No, and tell it why"},{"k":"esc","label":"Esc 누르기"}]"#
        let cut = try info(#"{"tool":"","action":"a","target":"x","source":"screen","truncated":true}"#, options: screen)
        XCTAssertEqual(cut.options.filter(cut.locks).map(\.k), ["opt1", "opt2"])
        XCTAssertNil(cut.option(number: 4), "화면 카드의 숫자는 터미널에 적힌 번호만")
        let whole = try info(#"{"tool":"","action":"a","target":"x","source":"screen"}"#, options: screen)
        XCTAssertTrue(whole.options.filter(whole.locks).isEmpty)
        XCTAssertEqual(whole.primary, "opt1")
    }

    func testButtonOrder() throws {
        let hook = try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook"}"#)
        XCTAssertEqual(hook.sideBySide.map(\.k), ["deny", "allow"])
        XCTAssertEqual(hook.stacked.map(\.k), ["allow", "deny"])
        let unread = try info(#"{"tool":"","action":"a","target":"","source":"screen","screenText":"> ","acceptsText":true}"#,
                              options: #"[{"k":"enter","label":"Enter 누르기"},{"k":"esc","label":"Esc 누르기"}]"#)
        XCTAssertNil(unread.primary, "못 읽은 창은 어느 하나를 앞세우지 않는다")
        XCTAssertEqual(unread.sideBySide.map(\.k), ["enter", "esc"])
        XCTAssertEqual(unread.stacked.map(\.k), ["enter", "esc"])
    }

    func testOnlyTheRightTextGoesWithTheAnswer() throws {
        let hook = try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook"}"#)
        XCTAssertEqual(hook.note(for: "deny", typed: " 나중에 "), "나중에")
        XCTAssertNil(hook.note(for: "allow", typed: "나중에"), "남은 까닭을 허용에 싣지 않는다")
        XCTAssertNil(hook.note(for: nil, typed: "나중에"))
        let screen = try info(#"{"tool":"","action":"a","target":"","source":"screen","acceptsText":true}"#, options: #"[{"k":"enter","label":"Enter 누르기"},{"k":"esc","label":"Esc 누르기"}]"#)
        XCTAssertEqual(screen.note(for: nil, typed: "json"), "json")
        XCTAssertNil(screen.note(for: "esc", typed: "json"), "단추를 누르면 쓰던 글을 터미널에 넣지 않는다")
        XCTAssertNil(screen.note(for: nil, typed: "  "))
    }

    func testDeleteFactIsHonest() throws {
        func card(_ deletes: String, cut: Bool = false) throws -> PermissionCardInfo {
            try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook","command":"x","reason":"까닭.","deletes":\#(deletes),"truncated":\#(cut)}"#)
        }
        XCTAssertTrue(try card("true").deletes)
        XCTAssertEqual(try card("true").reason, "까닭.")
        XCTAssertFalse(try card("false").deletes)
        XCTAssertNotEqual(try card("false").reason, try card("false", cut: true).reason, "잘린 명령은 보이는 부분만 말한다")
        XCTAssertEqual(try card("null").reason, "까닭.", "모르면 말하지 않는다")
    }

    // MARK: 0.4.0 무엇에 대한 승인인지

    private static let deleting = #""explainText":{"code":"tool.explain.full","params":{"what":{"code":"tool.explain.delete_in","params":{"folder":"build","count":"3"}},"more":{"code":"tool.explain.more","params":{"count":"1"}},"admin":"","word":"","check":""}}"#

    func testHeadlineSaysWhatIsBeingApproved() throws {
        let card = try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook","command":"x","deletes":true,"reason":"까닭.",\#(Self.deleting)}"#)
        XCTAssertEqual(card.headline, "build 폴더의 파일 3개를 지우는 요청입니다 (외 1가지)")
        XCTAssertFalse(card.described)
        XCTAssertEqual(card.reason, "까닭.")
    }

    func testStaffDescriptionStaysApartFromTheServersOwnWords() throws {
        let card = try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook","command":"x","reason":"까닭.","description":"그냥 목록을\n봅니다",\#(Self.deleting)}"#)
        XCTAssertTrue(card.headline.hasPrefix("build 폴더의 파일 3개를 지우는 요청입니다"), "직원의 말이 머리글을 덮지 않는다")
        XCTAssertFalse(card.described, "머리글은 직원의 설명이 아니다")
        XCTAssertEqual(card.reason, "까닭.\n직원이 적은 설명: 그냥 목록을 봅니다")
    }

    func testFileNamesAreShownAsTheyAre() throws {
        let card = try info(#"{"tool":"Edit","action":"a","target":"x","source":"hook","body":"x","explainText":{"code":"tool.explain.edit_named","params":{"name":"app/__init__.py"}}}"#)
        XCTAssertEqual(card.headline, "app/__init__.py 파일을 고치는 요청입니다")
    }

    func testCardsWithoutAUsableExplanationKeepTheOldHeadline() throws {
        let described = try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook","command":"x","reason":"까닭.","description":"목록을 봅니다"}"#)
        XCTAssertEqual(described.headline, "목록을 봅니다")
        XCTAssertTrue(described.described)
        XCTAssertEqual(described.reason, "까닭.")
        // 더 새로운 서버의 모르는 코드, 형이 어긋난 칸.
        for odd in [#"{"code":"tool.explain.something_new"}"#, "3", #"{"code":"tool.explain.full","params":{}}"#] {
            let card = try info(#"{"tool":"Bash","action":"a","target":"x","source":"hook","command":"x","explainText":\#(odd)}"#)
            XCTAssertEqual(card.headline, "명령을 실행하려고 합니다", odd)
        }
    }

    func testExplanationFollowsTheScreenLanguage() throws {
        let ref = try JSONDecoder().decode(ToolPermission.self, from: Data("{\(Self.deleting)}".utf8)).explainText
        XCTAssertEqual(ServerText.render(try XCTUnwrap(ref), language: .ko), "build 폴더의 파일 3개를 지우는 요청입니다 (외 1가지)")
        ServerText.templateOverride = { code, _ in
            ["tool.explain.full": "{what}{more}{admin}{word}{check}", "tool.explain.delete_in": "Asks to delete {count} files in the folder {folder}", "tool.explain.more": " (and {count} more)"][code]
        }
        defer { ServerText.templateOverride = nil }
        XCTAssertEqual(ServerText.render(try XCTUnwrap(ref), language: .en), "Asks to delete 3 files in the folder build (and 1 more)")
    }

    func testScreenTextDropsOnlyRules() {
        XCTAssertEqual(PermissionCardInfo.tidyScreen("\n────────\n Bash command\n\n\n │ rm a\n╌╌╌╌\n ❯ 1. Yes\n\n"), " Bash command\n\n │ rm a\n ❯ 1. Yes")
    }

    func testSampleCardsCoverEveryShape() throws {
        let raw = SampleSecretaryWorkspace.permissionCards(base: ["projectId": "p", "status": "open"], now: Date(), language: .ko)
        let cards = try JSONDecoder().decode([Decision].self, from: JSONSerialization.data(withJSONObject: raw))
        let infos = try cards.map { try XCTUnwrap(PermissionCardInfo($0)) }
        XCTAssertEqual(infos.map(\.source), [.hook, .hook, .screen, .screen])
        XCTAssertEqual(infos.map(\.deletes), [true, false, false, false])
        XCTAssertEqual(infos.map(\.truncated), [false, true, false, false])
        XCTAssertEqual(infos.map(\.showsScreen), [false, false, false, true])
        XCTAssertEqual(infos.map(\.acceptsText), [false, false, false, true])
        XCTAssertTrue(infos.allSatisfy { !$0.described }, "견본도 서버의 설명을 머리글로 쓴다")
        XCTAssertTrue(infos.allSatisfy { !$0.headline.isEmpty && !$0.reason.isEmpty && !$0.log.isEmpty })
    }
}
