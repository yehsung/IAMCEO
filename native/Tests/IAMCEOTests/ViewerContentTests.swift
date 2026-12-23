#if os(macOS)
import AppKit
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0(C10): 코드·표 보기는 길이가 같은 새 내용도 새 내용으로 그린다(전에는 글의 길이로만 바뀐 것을 알았다).
@MainActor final class ViewerContentTests: XCTestCase {
    @Observable @MainActor final class Source {
        var file: FileDoc
        var text: String
        init(_ text: String) { file = FileDoc(id: "f", projectId: "p", title: "자료"); self.text = text }
    }
    private struct Code: View {
        let source: Source
        var body: some View { CodeBlock(file: source.file, attachment: nil, text: source.text, truncated: false) }
    }
    private struct Table: View {
        let source: Source
        var body: some View { TableBlock(file: source.file, attachment: nil, text: source.text, truncated: false, tabSeparated: false) }
    }

    private func host(_ view: some View) -> NSHostingView<some View> {
        _ = NSApplication.shared
        let store = AppStore(persistCredentials: false)
        store.setForeground(false)
        let host = NSHostingView(rootView: view.frame(width: 600, height: 300, alignment: .topLeading)
            .environment(store).environment(store.drafts).environment(Router()).environment(\.ceWide, true))
        host.frame = NSRect(x: 0, y: 0, width: 600, height: 300)
        return host
    }
    private func picture(_ host: NSView) -> Data {
        host.layoutSubtreeIfNeeded()
        guard let image = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return Data() }
        host.cacheDisplay(in: host.bounds, to: image)
        return image.tiffRepresentation ?? Data()
    }

    private func check(_ name: String, old: String, new: String, _ make: (Source) -> NSView) async throws {
        XCTAssertEqual(old.utf8.count, new.utf8.count, "길이가 같은 두 내용으로 본다")
        let source = Source(old), shown = make(source), oldAgain = make(Source(old)), fresh = make(Source(new))
        let ready = await pollUntil("\(name) 처음", timeout: .seconds(5), every: .milliseconds(30)) {
            let a = self.picture(shown), b = self.picture(oldAgain), c = self.picture(fresh)
            return a == b && a != c
        }
        XCTAssertTrue(ready, "\(name): 두 내용의 그림이 다르다")
        source.text = new
        let updated = await pollUntil("\(name) 바꾼 뒤", timeout: .seconds(5), every: .milliseconds(30)) { self.picture(shown) == self.picture(fresh) }
        XCTAssertTrue(updated, "\(name): 새 내용을 그린다")
        source.text = old
        let back = await pollUntil("\(name) 되돌린 뒤", timeout: .seconds(5), every: .milliseconds(30)) { self.picture(shown) == self.picture(oldAgain) }
        XCTAssertTrue(back, "\(name): 되돌린 내용을 그린다")
    }

    func testCodeOfTheSameLengthIsRedrawn() async throws {
        try await check("코드", old: "let price = 100\nlet name = 1", new: "var count = 999\nvar rows = 2") { self.host(Code(source: $0)) }
    }
    func testTableOfTheSameLengthIsRedrawn() async throws {
        try await check("표", old: "name,count\nalpha,10\nbravo,20", new: "item,price\ndelta,77\nhotel,88") { self.host(Table(source: $0)) }
    }

    /// 길이뿐 아니라 어느 자료의 어느 원본인지까지 같아야 같은 내용이다.
    func testTheSourceIsTheFileTheOriginalAndTheContent() {
        let base = ViewerSource(fileID: "f", attachmentID: "a", text: "가나")
        XCTAssertEqual(base, ViewerSource(fileID: "f", attachmentID: "a", text: "가나"))
        XCTAssertNotEqual(base, ViewerSource(fileID: "f", attachmentID: "a", text: "다라"))
        XCTAssertNotEqual(base, ViewerSource(fileID: "g", attachmentID: "a", text: "가나"))
        XCTAssertNotEqual(base, ViewerSource(fileID: "f", attachmentID: "b", text: "가나"))
        XCTAssertNotEqual(base, ViewerSource(fileID: "f", attachmentID: "a", text: "가나", truncated: true))
    }
}
#endif
