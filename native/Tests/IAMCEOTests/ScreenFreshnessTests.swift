#if os(macOS)
import AppKit
import SwiftUI
import XCTest
@testable import IAMCEO

/// 0.4.0(C1): 화면이 프로젝트 상태를 통째로 읽던 것을 조각 값으로 바꿀 때 가장 큰 위험은 '갱신되지 않는 화면'이다.
/// 창에 띄워 둔 화면과 같은 저장소로 새로 만든 화면을 그림으로 견준다. 상태의 어느 칸이 바뀌어도 둘은 같은 그림이어야 한다.
/// 바꾸기 전 코드에서 먼저 통과시킨 시험이다. 화면 잠금과 상관없이 돌도록 창을 앞에 내지 않는다.
@MainActor final class ScreenFreshnessTests: XCTestCase {
    @MainActor private final class Screen {
        private let window: NSWindow
        private let host: NSView
        init<V: View>(_ view: V, size: CGSize) {
            let hosting = NSHostingView(rootView: view)
            hosting.sizingOptions = []
            host = hosting
            window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = hosting
        }
        func picture() -> Picture? {
            host.layoutSubtreeIfNeeded()
            guard let image = host.bitmapImageRepForCachingDisplay(in: host.bounds) else { return nil }
            host.cacheDisplay(in: host.bounds, to: image)
            return Picture(image: image)
        }
        func close() { window.contentView = nil; window.close() }
    }

    private struct Picture {
        let image: NSBitmapImageRep
        /// 눈에 보일 만큼 다른 점이 없는가. 글자 가장자리의 반올림(256 가운데 2쯤)은 같은 그림으로 보고, `except` 안은 보지 않는다.
        func matches(_ other: Picture, except: CGRect) -> Bool {
            guard image.bytesPerRow == other.image.bytesPerRow, image.pixelsHigh == other.image.pixelsHigh, image.pixelsWide == other.image.pixelsWide,
                  let a = image.bitmapData, let b = other.image.bitmapData else { return false }
            let row = image.bytesPerRow, pixel = image.bitsPerPixel / 8, scale = CGFloat(image.pixelsWide) / image.size.width
            for y in 0..<image.pixelsHigh where memcmp(a + y * row, b + y * row, row) != 0 {
                for x in 0..<image.pixelsWide where memcmp(a + y * row + x * pixel, b + y * row + x * pixel, pixel) != 0 {
                    if except.contains(CGPoint(x: CGFloat(x) / scale, y: CGFloat(y) / scale)) { continue }
                    for byte in (y * row + x * pixel)..<(y * row + (x + 1) * pixel) where abs(Int(a[byte]) - Int(b[byte])) > 8 { return false }
                }
            }
            return true
        }
        func save(_ path: String) { try? image.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: path)) }
    }

    private typealias Change = (name: String, apply: (inout ProjectState) -> Void)

    /// 상태의 칸을 하나씩 바꾼다. 화면이 조각 값으로 읽는 것은 모두 들어 있다.
    private static let changes: [Change] = [
        ("프로젝트 이름", { $0.project.name = "바꾼 이름" }),
        ("프로젝트 지금 하는 일", { $0.project.now = "바꾼 지금 하는 일" }),
        ("프로젝트 고친 때", { $0.project.nowAt = "2026-01-02T03:04:05.000Z" }),
        ("실행 연결 끊김", { $0.project.connection = ProjectConnection(ok: false, reason: "backend_down", detail: "실행 환경에 연결하지 못했습니다") }),
        ("실행 꺼짐", { $0.project.connection = ProjectConnection(ok: false, reason: "runner_off", detail: "실행이 꺼져 있습니다") }),
        ("실행 연결 돌아옴", { $0.project.connection = ProjectConnection(ok: true) }),
        ("실행기 끔", { $0.project.runnerEnabled = false }),
        ("실행기 켬", { $0.project.runnerEnabled = true }),
        ("본사로", { $0.project.isHq = true }),
        ("본사 아님", { $0.project.isHq = false }),
        ("보관", { $0.project.archived = true }),
        ("보관 풀기", { $0.project.archived = false }),
        ("끝난 결재 수", { $0.doneDecisionCount += 40 }),
        ("창 묶음의 수", { $0.window = ProjectStateWindow(doneTodos: 77, doneWork: 88, olderFileVersions: 3, todosCursor: "c", workCursor: "c") }),
        ("창 묶음 없음", { $0.window = nil }),
        ("직원 상태", { if !$0.members.isEmpty { $0.members[0].status = $0.members[0].status == "idle" ? "sleeping" : "idle"; $0.members[0].now = "바꾼 일" } }),
        ("직원 빠짐", { if $0.members.count > 1 { $0.members.removeLast() } }),
        ("결재 닫힘", { if !$0.decisions.isEmpty { $0.decisions.removeFirst() } }),
        ("결재 제목", { if !$0.decisions.isEmpty { $0.decisions[0].title = "바꾼 결재 제목" } }),
        ("할 일 끝냄", { if let at = $0.todos.firstIndex(where: { !$0.done }) { $0.todos[at].done = true; $0.todos[at].doneAt = "2026-01-02T03:04:05.000Z" } }),
        ("할 일 추가", { $0.todos.append(Todo(id: "todo-new", projectId: $0.project.id, title: "새로 생긴 할 일", createdAt: "2026-01-02T03:04:05.000Z")) }),
        ("업무 끝냄", { if let at = $0.work.firstIndex(where: { $0.sec != "done" }) { $0.work[at].sec = "done"; $0.work[at].doneAt = "2026-01-02T03:04:05.000Z" } }),
        ("업무 제목", { if !$0.work.isEmpty { $0.work[0].title = "바꾼 업무 제목" } }),
        ("자료 제목", { if !$0.files.isEmpty { $0.files[0].title = "바꾼 자료 제목" } }),
        ("자료 빠짐", { if !$0.files.isEmpty { $0.files.removeFirst() } }),
        ("대화 글", { if !$0.messages.isEmpty { $0.messages[$0.messages.count - 1].body = "바꾼 대화 글" } }),
    ]

    private func connected() async throws -> AppStore {
        let store = AppLanguage.withOverride(.ko) { AppStore(demo: true) }
        try await waitUntil(store) { $0.connectionStatus == .connected && $0.state != nil && $0.canWrite }
        // 'n분 전'이 시험 도중 넘어가지 않게 모든 때를 400일 앞으로 옮긴다(순서는 그대로).
        store.state = try aged(XCTUnwrap(store.state))
        return store
    }
    private func aged(_ state: ProjectState) throws -> ProjectState {
        let text = String(decoding: try JSONEncoder().encode(state), as: UTF8.self)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let old = text.replacing(#/"(\d{4}-\d\d-\d\dT[0-9:.]+Z)"/#) { match in
            parseISODate(String(match.1)).map { "\"\(formatter.string(from: $0.addingTimeInterval(-400 * 86_400)))\"" } ?? String(match.0)
        }
        return try JSONDecoder().decode(ProjectState.self, from: Data(old.utf8))
    }
    private func waitUntil(_ store: AppStore, _ ready: (AppStore) -> Bool) async throws {
        let ok = await pollUntil("보기 서버의 상태", timeout: .seconds(15)) { ready(store) }
        guard ok else { throw XCTSkip("보기 서버가 준비되지 않았다") }
    }

    private func check(_ label: String, _ store: AppStore, _ router: Router, size: CGSize = CGSize(width: 900, height: 1400), except: CGRect = .null, moving: Int, _ content: () -> some View) async throws {
        let intake = MacAttachmentIntake()
        func open() -> Screen {
            Screen(content().environment(intake).environment(store).environment(store.drafts).environment(router).environment(\.ceWide, true)
                // 사무실과 상태 점의 움직임은 멈춘다(그림을 견주려고).
                .environment(\.scenePhase, .inactive).environment(\.ceWindowVisible, false)
                .environment(\.colorScheme, .light), size: size)
        }
        let kept = open()
        defer { kept.close() }
        _ = kept.picture()
        try await Task.sleep(for: .milliseconds(300))
        var last = try XCTUnwrap(kept.picture()), moved: [String] = []
        for change in Self.changes + [("상태 없음", { _ in })] {
            if change.name == "상태 없음" { store.state = nil }
            else {
                var next = try XCTUnwrap(store.state)
                change.apply(&next)
                store.state = next
            }
            let fresh = open()
            // 바뀌는 움직임이 끝나기를 기다린다. 끝까지 다르면 띄워 둔 화면이 옛 값을 보이고 있는 것이다.
            var same = false
            for _ in 0..<25 {
                try await Task.sleep(for: .milliseconds(60))
                guard let a = kept.picture(), let b = fresh.picture() else { continue }
                if a.matches(b, except: except) { same = true; if !a.matches(last, except: except) { moved.append(change.name) }; last = a; break }
            }
            // 그림을 남겨 두면 고치기 전과 뒤의 화면을 파일로 견줄 수 있다(시험이 아니라 손으로 볼 때).
            if let folder = ProcessInfo.processInfo.environment["IAMCEO_SCREEN_DUMP"] {
                fresh.picture()?.save("\(folder)/\(label)-\(change.name).png")
                if !same { kept.picture()?.save("\(folder)/\(label)-\(change.name)-띄워 둔.png") }
            }
            fresh.close()
            XCTAssertTrue(same, "\(label): '\(change.name)' 이 바뀐 뒤 띄워 둔 화면이 새로 만든 화면과 다르다")
        }
        // 그림이 실제로 바뀌었는지도 본다(빈 그림끼리 같다고 통과하지 않게).
        XCTAssertGreaterThanOrEqual(moved.count, moving, "\(label)에서 그림이 바뀐 것: \(moved)")
        print("화면 갱신 \(label): \(moved.joined(separator: ", "))")
    }

    func testHomeFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        try await check("홈", store, Router(destination: .home), moving: 5) { HomeView(host: nil) }
    }
    func testInboxFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        try await check("결재함", store, Router(destination: .inbox), moving: 4) { InboxView() }
    }
    func testTeamFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        // 사무실 그림은 캐릭터가 저마다 움직여 견주지 않는다. 그 아래 직원 줄과 업무 목록, 위의 안내는 견준다.
        try await check("팀", store, Router(destination: .team), except: CGRect(x: 150, y: 70, width: 600, height: 560), moving: 4) { TeamView() }
    }
    func testMemberDetailFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        let id = try XCTUnwrap(store.members.first?.id)
        try await check("팀원 상세", store, Router(destination: .team), moving: 2) { MemberDetailView(memberID: id, onClose: {}) }
    }
    func testFilesFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        let router = Router(destination: .files)
        router.fileID = try XCTUnwrap(store.files.first { $0.kind == "document" }?.id)
        // 읽는 칸의 'n분 전'은 보기 서버가 준 지금 때라 견주지 않는다.
        try await check("자료", store, router, except: CGRect(x: 420, y: 28, width: 200, height: 24), moving: 2) { FilesView() }
    }
    func testChatFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        try await check("대화", store, Router(destination: .chat), size: CGSize(width: 1100, height: 800), moving: 3) { ChatView() }
    }
    func testSidebarFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        try await check("왼쪽 줄", store, Router(destination: .home), size: CGSize(width: 260, height: 700), moving: 0) { ProjectSidebar() }
    }
    func testComposerFollowsEveryPartOfTheState() async throws {
        let store = try await connected(); defer { store.prepareForReplacement() }
        try await check("입력칸", store, Router(destination: .chat), size: CGSize(width: 700, height: 220), moving: 1) { ComposerBar(target: .constant(nil)) }
    }
}
#endif
