import Foundation
import XCTest

/// 0.5.1: 자료를 연 채 보낸 뒤 '대화에서 보기'를 누르면 iPhone 화면이 굳던 문제(12-30).
/// SwiftUI 가 화면을 고치는 도중(updateUIView 따위)에 첫 응답자를 바로 바꾸면, UIKit 이 다음 응답자를 찾으며 SwiftUI 에 되묻고
/// 고치던 화면을 안에서 다시 고친다. 첫 응답자는 갱신이 끝난 뒤(DispatchQueue.main.async · Task)에 바꾼다.
/// 이 규칙이 다시 깨지지 않게 소스를 본다. iPhone 코드도 Mac 시험에서 읽는다.
final class UpdateResponderTests: XCTestCase {
    func testAppNeverChangesTheFirstResponderDuringAnUpdate() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/IAMCEO")
        let files = try XCTUnwrap(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
            .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
        var seen = 0
        for file in files {
            let report = UpdateResponderScan.scan(try String(contentsOf: file, encoding: .utf8))
            seen += report.updates
            for found in report.found { XCTFail("\(file.lastPathComponent): \(found). 갱신이 끝난 뒤로 미뤄 주세요(DispatchQueue.main.async).") }
        }
        XCTAssertGreaterThan(seen, 20, "갱신 함수를 찾지 못했다(시험 도구의 문제)")
    }

    func testScanCatchesDirectChanges() {
        func found(_ body: String, _ rest: String = "") -> Int {
            UpdateResponderScan.scan("struct A { func updateUIView(_ view: UITextView, context: Context) {\n\(body)\n}\n\(rest) }").found.count
        }
        // 12-30 에 굳은 모양과 그 이웃.
        XCTAssertEqual(found("if !focused, view.isFirstResponder { view.resignFirstResponder() }"), 1)
        XCTAssertEqual(found("view.isEditable = context.environment.isEnabled"), 1)
        XCTAssertEqual(found("_ = host.terminal.becomeFirstResponder()"), 1)
        XCTAssertEqual(found("context.coordinator.lower(view)", "func lower(_ view: UITextView) { view.resignFirstResponder() }"), 1, "같은 파일의 함수를 거쳐도")
        XCTAssertEqual(found("view.endEditing(true)"), 1)
        XCTAssertEqual(found("controller.present(alert, animated: true)"), 1)
        // 괜찮은 모양.
        XCTAssertEqual(found("DispatchQueue.main.async { [weak view] in if ready { view?.resignFirstResponder() } }"), 0)
        XCTAssertEqual(found("Task { @MainActor in view.becomeFirstResponder() }"), 0)
        XCTAssertEqual(found("view.lowered = { view.resignFirstResponder() }"), 0, "나중에 불리는 닫힌 글")
        XCTAssertEqual(found("if !view.isFirstResponder { view.isEditable = enabled }"), 0)
        XCTAssertEqual(found("// view.resignFirstResponder()\nview.text = \"becomeFirstResponder()\""), 0)
        XCTAssertEqual(found("context.coordinator.lower(view)", "func lower(_ view: UITextView) { DispatchQueue.main.async { view.resignFirstResponder() } }"), 0)
    }
}

/// 갱신 함수 안에서 첫 응답자를 바로 바꾸거나 화면을 띄우는 곳을 찾는다. 같은 파일에 있는 함수는 따라 들어간다.
enum UpdateResponderScan {
    static let updates = ["updateUIView", "updateUIViewController", "updateNSView", "updateNSViewController", "sizeThatFits",
                          "layoutSubviews", "viewWillLayoutSubviews", "viewDidLayoutSubviews"]
    private static let changes = #"\b(becomeFirstResponder|resignFirstResponder|makeFirstResponder|endEditing|present)\s*\(|#selector\(UIResponder\.resignFirstResponder\)"#
    /// 쓰는 중인 글 칸을 잠그면 UIKit 이 자판을 내린다(AppKit 은 그러지 않는다). 첫 응답자가 아닐 때만 바로 바꾼다.
    private static let locks = #"\.(isEditable|isSelectable)\s*=(?!=)"#

    static func scan(_ source: String) -> (updates: Int, found: [String]) {
        let code = plain(source)
        let functions = bodies(code)
        var count = 0, found: [String] = []
        for start in functions where updates.contains(start.name) {
            count += 1
            var visited: Set<String> = [start.name], queue = [(path: start.name, body: start.body)]
            while !queue.isEmpty {
                let (path, body) = queue.removeFirst()
                for match in matches(changes, in: body) { found.append("\(path) 안의 \(match.text)") }
                if !start.name.contains("NS") {
                    for match in matches(locks, in: body) where matches(#"![\w.]*\.isFirstResponder\b"#, in: blockHeader(body, at: match.at)).isEmpty {
                        found.append("\(path) 안의 \(match.text)")
                    }
                }
                for call in matches(#"\b[a-zA-Z_]\w*(?=\()"#, in: body) where !visited.contains(call.text) {
                    let next = functions.filter { $0.name == call.text }
                    if !next.isEmpty { visited.insert(call.text) }
                    queue += next.map { (path: "\(path) → \($0.name)", body: $0.body) }
                }
            }
        }
        return (count, found)
    }

    /// 주석과 글자를 지운 소스.
    private static func plain(_ source: String) -> String {
        var text = source
        for pattern in [#"(?s)/\*.*?\*/"#, #"(?s)"""(.*?)""""#, #""(\\.|[^"\\\n])*""#, #"//[^\n]*"#] {
            text = text.replacingOccurrences(of: pattern, with: pattern.hasPrefix("//") || pattern.hasPrefix("(?s)/") ? "" : "\"\"", options: .regularExpression)
        }
        return text
    }

    /// 함수의 이름과 몸. 나중에 불리는 닫힌 글(async · Task · 값으로 넘겨 두는 것)은 뺀다.
    private static func bodies(_ code: String) -> [(name: String, body: String)] {
        matches(#"\bfunc\s+\w+"#, in: code).compactMap { match in
            // 프로토콜의 선언처럼 몸이 없는 것은 다음 줄로 넘어간다.
            guard let open = opening(code, from: code.index(match.at, offsetBy: match.text.count)), let end = closing(code, from: open) else { return nil }
            let name = match.text.split(whereSeparator: \.isWhitespace).last.map(String.init) ?? ""
            return (name, withoutLater(String(code[code.index(after: open)..<end])))
        }
    }
    private static func opening(_ code: String, from start: String.Index) -> String.Index? {
        var depth = 0, at = start
        while at < code.endIndex {
            switch code[at] {
            case "(", "[": depth += 1
            case ")", "]": depth -= 1
            case "{" where depth == 0: return at
            case "}" where depth == 0: return nil
            case "\n" where depth == 0:
                // 몸이 다음 줄에서 여는 함수(긴 머리)는 '->' 나 'where' 로 이어진다.
                let rest = code[at...].drop(while: \.isWhitespace)
                if !rest.hasPrefix("->") && !rest.hasPrefix("where") && !rest.hasPrefix("{") { return nil }
            default: break
            }
            at = code.index(after: at)
        }
        return nil
    }
    private static func closing(_ code: String, from open: String.Index) -> String.Index? {
        var depth = 0, at = open
        while at < code.endIndex {
            if code[at] == "{" { depth += 1 } else if code[at] == "}" { depth -= 1; if depth == 0 { return at } }
            at = code.index(after: at)
        }
        return nil
    }
    private static func withoutLater(_ body: String) -> String {
        var text = body
        let later = #"(\.async\s*|\.asyncAfter\([^{}]*\)\s*|\bTask(\.detached)?\s*(\([^{}]*\)\s*)?|[\w\]?]\s*=\s*)\{"#
        while let range = text.range(of: later, options: .regularExpression) {
            let open = text.index(before: range.upperBound)
            guard let end = closing(text, from: open) else { break }
            text.replaceSubrange(range.lowerBound...end, with: "()")
        }
        return text
    }
    /// 그 자리를 바로 감싼 묶음의 머리(if 의 조건).
    private static func blockHeader(_ body: String, at: String.Index) -> String {
        var depth = 0, i = at
        while i > body.startIndex {
            i = body.index(before: i)
            if body[i] == "}" { depth += 1 } else if body[i] == "{" {
                if depth == 0 { return String(body[..<i].split(whereSeparator: { $0 == "\n" || $0 == "{" || $0 == "}" }).last ?? "") }
                depth -= 1
            }
        }
        return ""
    }
    private static func matches(_ pattern: String, in text: String) -> [(text: String, at: String.Index)] {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        return regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { result in
            Range(result.range, in: text).map { (String(text[$0]), $0.lowerBound) }
        }
    }
}
