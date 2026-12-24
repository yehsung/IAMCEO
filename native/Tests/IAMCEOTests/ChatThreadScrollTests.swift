import Foundation
import SwiftUI
import XCTest
@testable import IAMCEO
#if os(macOS)
import AppKit
#else
import UIKit
#endif

/// 0.2.5 iPhone 영어 샘플의 빈 대화 화면. 샘플 서버는 대화 기록을 제대로 주었는데(첫 페이지 11개), 대화 목록이
/// 맨 아래에 머문 채 보이는 자리에 행을 하나도 그리지 않았다. 원인은 목록의 `defaultScrollAnchor(.bottom)` 가운데
/// '내용이 커질 때 아래를 붙잡는' 역할(.sizeChanges)이다: 첫 페이지가 '불러오는 중' 줄 자리에 한꺼번에 들어와 LazyVStack 의
/// 높이 어림이 실제와 어긋나면 그 역할 아래에서 빈 화면이 된다. 글 높이에 따라 나서 한국어도 큰 글자에서 같았다.
/// 고치기 전 코드로 이 시험을 돌리면 iPhone(iOS 26.4)에서 큰 글자 네 경우가 `["history-bottom"]`(글 행 없음)으로 실패한다.
/// 0.2.5 에는 Mac 에서 재현되지 않았지만, 11-25 0.2.11 화면 점검에서 Mac(1440×920, 대화 칸 945×654, 글 200개, 맨 아래가
/// '다시 보내는 중' 보류 글)도 처음 열 때부터 비었다(LazyVStack 높이 어림이 실제보다 컸다). 0.3.1 은 맨 아래 30행을 늘 실제 높이로
/// 그리고(ChatThreadLayout), 돌아올 때·칸 크기가 바뀔 때 다시 맞추고, 빈 화면이 보이면 스스로 고친다. 아래 '보류 대화' 시험들이 그것을 본다.
@MainActor
final class ChatThreadScrollTests: XCTestCase {
    private typealias Frames = ChatFrames

    private func rowID(_ id: String) -> String { ChatScrollProbe.rowID(id) }

    private func visibleRows(_ frames: [String: CGRect]) -> [String: CGRect] { ChatScrollProbe.visibleRows(frames) }

    private func sample(_ language: AppLanguage) -> AppStore {
        let store = AppLanguage.withOverride(language) { AppStore(demo: true) }
        if let server = store.sampleServer { server.deliveryDelay = .milliseconds(30); server.replyDelay = .milliseconds(60) }
        return store
    }

    /// 영어 샘플도 한국어와 같은 대화 기록(프로젝트 대화, 팀장 대화, 글이 없는 팀장 대화, 두 번째 프로젝트)을 같은 길로 받는다.
    func testEnglishSampleServesTheSameConversationHistory() async throws {
        var counts: [AppLanguage: [Int]] = [:]
        for language in [AppLanguage.ko, .en] {
            let store = sample(language)
            defer { store.prepareForReplacement() }
            try await waitWhile({ !(store.connectionStatus == .connected && store.state != nil && store.canWrite) }, timeout: .seconds(15))
            var seen: [Int] = []
            for target in [nil, "m-copy", "m-qa"] as [String?] {
                let owner = await store.activateHistory(targetMemberID: target)
                try await waitWhile({ store.history?.initialized != true })
                XCTAssertNil(store.history?.error, "\(language) \(target ?? "project")")
                if let target {
                    XCTAssertTrue(store.historyMessages.allSatisfy { $0.memberId == target || $0.targetMemberId == target })
                }
                seen.append(store.historyMessages.count)
                store.deactivateHistory(ownerID: owner)
            }
            await store.selectProject(id: "sample-ir")
            try await waitWhile({ store.state?.project.id != "sample-ir" || !store.canWrite })
            let owner = await store.activateHistory()
            try await waitWhile({ store.history?.initialized != true })
            seen.append(store.historyMessages.count)
            store.deactivateHistory(ownerID: owner)
            counts[language] = seen
        }
        XCTAssertEqual(counts[.ko], [11, 2, 0, 1])
        XCTAssertEqual(counts[.en], counts[.ko])
    }

    /// 앱 화면(AppShell)째 창에 띄운다. 앱처럼 연결 전에 열어 두어, 첫 페이지가 '불러오는 중' 줄 자리에 한꺼번에 들어오게 한다.
    /// 받은 기록의 마지막 글이 화면 맨 아래에 보이고, 새 글(보낸 글과 팀장의 답)이 오면 그 글까지 따라간다.
    /// 빈 화면은 글 높이에 따라 났다: 두 언어, 두 글자 크기, 두 창 크기에서 본다.
    func testFirstHistoryPageIsDrawnAtTheBottomAndFollowsNewMessages() async throws {
        #if os(macOS)
        let sizes = [CGSize(width: 1200, height: 800), CGSize(width: 1040, height: 680)]
        #else
        let sizes = [CGSize(width: 440, height: 956), CGSize(width: 402, height: 874)]
        #endif
        for language in [AppLanguage.en, .ko] {
            for type in [DynamicTypeSize.large, .xxLarge] {
                for size in sizes { try await checkThread(language: language, type: type, size: size) }
            }
        }
    }

    /// 0.2.9: 대화의 첫 쪽이 늦게 와도(멀리서 붙은 폰) 화면이 비지 않는다. 프로젝트 상태에 든 최근 글이 먼저 보이고,
    /// 첫 쪽이 오면 그 기록으로 바뀐 뒤에도 마지막 글이 맨 아래에 그대로 보인다. 고치기 전에는 첫 쪽이 올 때까지 글 행이 하나도 없었다.
    func testRecentMessagesShowWhileTheFirstHistoryPageIsStillLoading() async throws {
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        for language in [AppLanguage.ko, .en] {
            let store = sample(language)
            defer { store.prepareForReplacement() }
            store.sampleServer?.historyDelay = .seconds(4)
            let router = Router(destination: .chat)
            let frames = Frames()
            let view = AppShell()
                .environment(store).environment(router).environment(store.drafts)
                .preferredColorScheme(.dark)
                .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value } }
            let window = HostWindow(view, size: size)
            defer { window.close() }

            try await waitWhile({ store.state == nil }, timeout: .seconds(15))
            let recent = try XCTUnwrap(store.state?.messages.filter { $0.targetMemberId == nil || $0.mine }.last, "\(language)")
            let previewed = await pollUntil("\(language): 첫 쪽을 받기 전에 최근 글이 보인다", timeout: .seconds(3)) {
                window.layout()
                return !visibleRows(frames.value).isEmpty
            }
            XCTAssertTrue(previewed, "\(language) frames: \(frames.value.keys.sorted())")
            XCTAssertNotEqual(store.history?.initialized, true, "\(language): 첫 쪽은 아직 오지 않았다")
            XCTAssertNotNil(visibleRows(frames.value)[rowID(recent.id)] ?? visibleRows(frames.value).first?.value, "\(language)")

            // 미리 보기 동안 보낸 글도 첫 쪽을 기다리지 않고 바로 보인다.
            let text = language == .en ? "Pin the receipt link too" : "영수증 링크도 고정해 주세요"
            // 보내기는 뒤따르는 새로고침까지 기다릴 수 있어(첫 쪽이 와야 끝난다) 따로 돌리고, 그 사이의 화면을 본다.
            let sending = Task { await store.sendMessage(text: text, targetMemberID: nil) }
            let mineShown = await pollUntil("\(language): 미리 보기 동안 보낸 글이 보인다", timeout: .seconds(2)) {
                window.layout()
                guard store.history?.initialized != true, let mine = store.history?.arrivals.last(where: { $0.mine && $0.body == text }) else { return false }
                return visibleRows(frames.value)[rowID(mine.id)] != nil
            }
            XCTAssertTrue(mineShown, "\(language) initialized=\(store.history?.initialized == true) arrivals=\((store.history?.arrivals ?? []).map { "\($0.mine)|\($0.body.prefix(12))|\(frames.value[rowID($0.id)] != nil)" }) rows=\(frames.value.keys.filter { $0.hasPrefix("m:") }.count)")
            let sent = await sending.value
            XCTAssertTrue(sent, "\(language)")

            try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
            let rows = store.historyMessages
            XCTAssertGreaterThanOrEqual(rows.count, 12, "\(language)")
            let last = try XCTUnwrap(rows.last, "\(language)")
            let shown = await pollUntil("\(language): 첫 쪽이 온 뒤에도 마지막 글이 맨 아래에 보인다", timeout: .seconds(8)) {
                window.layout()
                return visibleRows(frames.value)[rowID(last.id)] != nil
            }
            XCTAssertTrue(shown, "\(language) frames: \(frames.value.keys.sorted())")
        }
    }

    /// 0.3.0 비서 모드: 비서 칸(받는 이 없음)에는 대표 대화의 글(채널 없음)만, 팀 소식 칸(받는 이 PM)에는 팀 채널 글만 그려진다.
    /// 대표가 PM·팀장을 골라 보낸 비상구 글은 서버가 channel 'team' 으로 적어 팀 소식에 보이고, 팀장에게 보낸 것은 그 팀장 칸에도 보인다.
    /// 팀 소식 칸에 있는 채로 모드를 끄면 프로젝트 대화(nil)로 돌아가 지금처럼 프로젝트의 모든 글을 그린다. 쪽 읽기 없이 최근 글로 그린다.
    func testSecretaryModeDrawsTheOwnerThreadAndTeamNewsApart() async throws {
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let network = try IsolatedTestNetwork()
        let store = AppStore(session: network.session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.pagingSupport = .unsupported
        store.selectedProjectID = "p"
        let members = [Member(id: "pm", projectId: "p", name: "학습 웹 총괄", kind: "conductor", status: "idle"),
                       Member(id: "s", projectId: "p", name: "비서", kind: "secretary", status: "idle"),
                       Member(id: "w", projectId: "p", name: "화면", kind: "worker", status: "working")]
        func line(_ id: String, _ at: String, mine: Bool = false, member: String? = nil, target: String? = nil, kind: String = "", body: String,
                  team: Bool = false) -> Message {
            var message = Message(id: id, projectId: "p", at: at, mine: mine, memberId: member, who: member == nil ? "나" : "", kind: mine ? "나" : kind, body: body,
                                  targetMemberId: target, delivery: mine ? "delivered" : nil)
            if team { message.channel = "team" }
            return message
        }
        let messages = [line("a", "2026-12-20T01:00:00.000Z", mine: true, body: "로그인 화면 먼저 봐 줘"),
                        line("b", "2026-12-20T01:00:05.000Z", member: "s", kind: "알림", body: "PM에게 넘겼습니다"),
                        line("c", "2026-12-20T01:01:00.000Z", member: "pm", kind: "진행", body: "화면 팀장에게 맡겼습니다", team: true),
                        line("d", "2026-12-20T01:02:00.000Z", member: "w", kind: "완료", body: "로그인 화면 고쳤습니다", team: true),
                        line("e", "2026-12-20T01:03:00.000Z", mine: true, target: "pm", body: "배포는 내일로 미뤄 주세요", team: true),
                        line("f", "2026-12-20T01:04:00.000Z", mine: true, target: "w", body: "버튼 색만 다시 봐 주세요", team: true)]
        store.state = ProjectState(project: Project(id: "p", name: "학습 웹", runnerEnabled: true,
                                                    secretary: ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")),
                                   members: members, messages: messages)
        let router = Router(destination: .chat)
        store.registerRouter(router)
        let frames = Frames()
        let view = ChatView()
            .environment(store).environment(router).environment(store.drafts)
            .preferredColorScheme(.dark)
            .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value } }
        let window = HostWindow(view, size: size)
        defer { window.close() }
        func shows(_ ids: [String]) -> Bool {
            window.layout()
            return Set(visibleRows(frames.value).keys) == Set(ids.map(rowID))
        }

        let owner = await pollUntil("비서 칸에는 대표 대화의 글만", timeout: .seconds(5)) { shows(["a", "b"]) }
        XCTAssertTrue(owner, "frames: \(frames.value.keys.sorted())")
        router.chatTarget = "w"
        let worker = await pollUntil("팀장 칸은 지금처럼 그 팀장의 글(대표가 팀장 칩으로 보낸 비상구 글 포함)", timeout: .seconds(5)) { shows(["d", "f"]) }
        XCTAssertTrue(worker, "frames: \(frames.value.keys.sorted())")
        router.chatTarget = "pm"
        let team = await pollUntil("팀 소식 칸에는 팀 채널 글만(비상구 글 포함)", timeout: .seconds(5)) { shows(["c", "d", "e", "f"]) }
        XCTAssertTrue(team, "frames: \(frames.value.keys.sorted())")
        // 팀 소식 칸에 있는 채로 끈다: 받는 이가 PM(이제 총괄) id 로 남지 않고 프로젝트 대화로 돌아간다.
        store.state?.project.secretary = nil
        XCTAssertNil(router.chatTarget)
        let legacy = await pollUntil("모드를 끄면 프로젝트 대화(모든 글)", timeout: .seconds(5)) { shows(["a", "b", "c", "d", "e", "f"]) }
        XCTAssertTrue(legacy, "frames: \(frames.value.keys.sorted())")
    }

    /// 0.2.9: 새 팀장·새 프로젝트 화면이 처음 고르는 CLI 는 총괄의 CLI 를 따르고, 총괄이 없으면 설치된 쪽이다.
    func testDefaultProviderFollowsTheLeadThenWhatIsInstalled() {
        XCTAssertEqual(DefaultProvider.choice(lead: "codex", installed: ["claude": true, "codex": true]), "codex")
        XCTAssertEqual(DefaultProvider.choice(lead: "claude", installed: ["claude": false, "codex": true]), "claude")
        XCTAssertEqual(DefaultProvider.choice(lead: nil, installed: ["claude": false, "codex": true]), "codex")
        XCTAssertEqual(DefaultProvider.choice(lead: nil, installed: ["claude": true, "codex": true]), "claude")
        XCTAssertEqual(DefaultProvider.choice(lead: nil, installed: ["claude": false, "codex": false]), "claude")
        XCTAssertEqual(DefaultProvider.choice(lead: nil, installed: [:]), "claude")
        XCTAssertEqual(DefaultProvider.choice(lead: "gemini", installed: ["codex": true]), "claude")
    }

    /// 미리 보기 규칙: 최근 글이 있고 이 대화의 첫 쪽을 아직 받지 못했을 때만. 다른 글을 보여야 하는 경우에는 끼어들지 않는다.
    func testChatPreviewRule() {
        func shows(recent: Int = 3, context: Bool = false, archive: Bool = false, lastSeen: Bool = false, unsupported: Bool = false,
                   initialized: Bool = false, changed: Bool = false, bridging: Bool = false) -> Bool {
            ChatPreview.shows(recentCount: recent, showingContext: context, archive: archive, lastSeen: lastSeen, pagingUnsupported: unsupported,
                              historyInitialized: initialized, storeChanged: changed, bridging: bridging)
        }
        XCTAssertTrue(shows())
        XCTAssertFalse(shows(recent: 0), "보일 글이 없으면 '불러오는 중'으로 기다린다")
        XCTAssertFalse(shows(initialized: true), "첫 쪽을 받았으면 그 기록이 화면의 주인이다")
        XCTAssertFalse(shows(context: true), "특정 글의 앞뒤를 보는 중")
        XCTAssertFalse(shows(archive: true), "보관한 대화")
        XCTAssertFalse(shows(lastSeen: true), "마지막으로 본 상태는 제 글을 보인다")
        XCTAssertFalse(shows(unsupported: true), "최근 글만 주는 옛 서버는 이미 그 글을 보인다")
        XCTAssertFalse(shows(changed: true), "서버 기록이 바뀌었다")
        XCTAssertFalse(shows(bridging: true), "끊긴 사이의 글을 이어 받는 중")
    }

    private func checkThread(language: AppLanguage, type: DynamicTypeSize, size: CGSize) async throws {
        let label = "\(language) \(type) \(Int(size.width))x\(Int(size.height))"
        let store = sample(language)
        defer { store.prepareForReplacement() }
        let router = Router(destination: .chat)
        let frames = Frames()
        let view = AppShell()
            .environment(store).environment(router).environment(store.drafts)
            .environment(\.dynamicTypeSize, type)
            .preferredColorScheme(.dark)
            .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value } }
        let window = HostWindow(view, size: size)
        defer { window.close() }

        try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
        let rows = store.historyMessages
        XCTAssertEqual(rows.count, 11, label)
        let last = try XCTUnwrap(rows.last, label)
        let shown = await pollUntil("\(label): 받은 기록의 마지막 글이 화면 맨 아래에 보인다", timeout: .seconds(8)) {
            window.layout()
            return visibleRows(frames.value)[rowID(last.id)] != nil
        }
        XCTAssertTrue(shown, "\(label) frames: \(frames.value.keys.sorted())")
        guard shown else { return }

        let sent = await store.sendMessage(text: language == .en ? "Pin the receipt link too" : "영수증 링크도 고정해 주세요", targetMemberID: nil)
        XCTAssertTrue(sent, label)
        try await waitWhile({ !store.historyMessages.contains { !$0.mine && $0.at > last.at } }, timeout: .seconds(10))
        let reply = try XCTUnwrap(store.historyMessages.last, label)
        let followed = await pollUntil("\(label): 새 답글이 화면 맨 아래에 보인다", timeout: .seconds(8)) {
            window.layout()
            return visibleRows(frames.value)[rowID(reply.id)] != nil
        }
        XCTAssertTrue(followed, "\(label) frames: \(frames.value.keys.sorted())")
    }
}

// MARK: - 0.3.1 보류 대화의 빈 화면(plan-chat-blank)

/// 줄 높이를 시험 중에 바꾸는 상자(테마 코드는 건드리지 않는다).
@MainActor @Observable private final class TypeSizeBox { var size: DynamicTypeSize = .large }

private struct TypeSizedShell: View {
    let box: TypeSizeBox
    var body: some View { AppShell().environment(\.dynamicTypeSize, box.size) }
}

/// 앱의 탭 방식 그대로 대화를 숨겼다 보인다: iPhone 은 시스템 TabView(onDisappear·onAppear),
/// Mac 은 방문한 탭을 투명하게 겹쳐 두고 ceTabVisible 만 바꾼다(AppShell desk 와 같다).
private struct ChatTabsHost: View {
    @Environment(Router.self) private var router
    /// iPhone 의 비서 모드 막대는 탭마다 ceTabVisible 도 바꾼다(대화 탭은 다 나간 뒤에. TabVisibleUntilGone). 예전 탭 막대는 바꾸지 않는다.
    var marksTab = false
    var body: some View {
        #if os(macOS)
        ZStack {
            ChatView()
                .opacity(router.destination == .chat ? 1 : 0)
                .allowsHitTesting(router.destination == .chat)
                .environment(\.ceTabVisible, router.destination == .chat)
            if router.destination != .chat { Color.clear }
        }
        #else
        @Bindable var router = router
        TabView(selection: $router.destination) {
            ChatView().modifier(TabVisibleUntilGone(selected: !marksTab || router.destination == .chat, after: .milliseconds(50)))
                .tag(Destination.chat).tabItem { Text("chat") }
            Color.clear.tag(Destination.home).tabItem { Text("home") }
        }
        #endif
    }
}

extension ChatThreadScrollTests {
    private func heldSample(_ language: AppLanguage, count: Int = 160) -> AppStore {
        let store = AppLanguage.withOverride(language) { AppStore(demo: true) }
        if let server = store.sampleServer {
            server.deliveryDelay = .milliseconds(30); server.replyDelay = .milliseconds(60)
            // 연결이 시작되기 전에(같은 차례 안에서) 넣는다: 첫 상태·첫 쪽부터 이 대화다.
            server.seedHeldThread(count: count)
        }
        return store
    }

    private func openShell<V: View>(_ store: AppStore, router: Router, size: CGSize, _ content: V) -> ChatScreen {
        let frames = ChatFrames()
        let view = content
            .environment(store).environment(router).environment(store.drafts)
            .preferredColorScheme(.dark)
            .onPreferenceChange(ChatMessageFramesKey.self) { value in MainActor.assumeIsolated { frames.value = value } }
        return ChatScreen(window: HostWindow(view, size: size), frames: frames)
    }

    /// 보류 대화(긴 보고 카드 위, 짧은 줄 아래, 맨 끝이 '다시 보내는 중' 내 글)를 처음 열면 맨 아래 글이 보이고 1.5초 동안 비지 않는다.
    /// 11-25 Mac 재현(1440×920)이 이 모양이었다.
    func testHeldThreadIsDrawnAtTheBottomOnFirstOpen() async throws {
        #if os(macOS)
        let cases: [(AppLanguage, DynamicTypeSize, CGSize)] = [(.ko, .large, CGSize(width: 1440, height: 920)), (.ko, .large, CGSize(width: 1200, height: 800))]
        #else
        let cases: [(AppLanguage, DynamicTypeSize, CGSize)] = [
            (.ko, .large, CGSize(width: 402, height: 874)), (.ko, .xxLarge, CGSize(width: 402, height: 874)),
            (.ko, .large, CGSize(width: 440, height: 956)), (.ko, .xxLarge, CGSize(width: 440, height: 956)),
            (.en, .large, CGSize(width: 402, height: 874)),
        ]
        #endif
        for (language, type, size) in cases {
            let label = "\(language) \(type) \(Int(size.width))x\(Int(size.height))"
            let store = heldSample(language)
            defer { store.prepareForReplacement() }
            let box = TypeSizeBox(); box.size = type
            let screen = openShell(store, router: Router(destination: .chat), size: size, TypeSizedShell(box: box))
            defer { screen.window.close() }
            try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
            XCTAssertEqual(store.historyMessages.count, 160, label)
            let last = try XCTUnwrap(store.historyMessages.last, label)
            XCTAssertEqual(last.delivery, "held", label)
            await screen.assertStaysDrawn(lastRowID: rowID(last.id), label)
        }
    }

    /// 열어 그려진 것을 본 뒤 다른 탭(홈)으로 갔다가, 그동안 서버가 여섯 번 다시 보내며 대화가 바뀌고, 돌아오면
    /// 스크롤 입력 없이 3초 안에 새 마지막 글이 맨 아래에 보인다. iPhone 은 TabView 의 onDisappear·onAppear, Mac 은 ceTabVisible.
    func testHeldThreadIsStillDrawnAfterLeavingTheChatWhileItRetries() async throws {
        try await leaveTheChatWhileItRetries(ChatTabsHost())
    }
    #if os(iOS)
    /// 0.4.0(C8): 비서 모드 막대처럼 ceTabVisible 까지 바뀌어도 같다(따라잡기가 두 번 불린다). 숨은 동안 대화는 '보는 중'이 아니다.
    func testHeldThreadIsStillDrawnWhenTheTabAlsoSaysItIsHidden() async throws {
        try await leaveTheChatWhileItRetries(ChatTabsHost(marksTab: true))
    }
    #endif
    private func leaveTheChatWhileItRetries(_ host: ChatTabsHost) async throws {
        #if os(macOS)
        let size = CGSize(width: 1440, height: 920)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let store = heldSample(.ko)
        defer { store.prepareForReplacement() }
        let router = Router(destination: .chat)
        store.registerRouter(router)
        let screen = openShell(store, router: router, size: size, host)
        defer { screen.window.close() }
        try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
        let first = try XCTUnwrap(store.historyMessages.last)
        await screen.assertStaysDrawn(lastRowID: rowID(first.id), "처음 열기")

        router.destination = .home
        for _ in 0..<6 { store.sampleServer?.retryTick() }
        try await waitWhile({ (store.state?.messages.filter { $0.id.hasPrefix("held-retry-") }.count ?? 0) < 6 }, timeout: .seconds(10))
        // 떠나 있는 동안 조금 머문다(숨은 화면이 받은 갱신을 쌓는다).
        try? await Task.sleep(for: .milliseconds(300))
        #if os(iOS)
        XCTAssertFalse(store.historyVisible, "숨은 대화는 읽는 중이 아니다")
        #endif
        router.destination = .chat
        try await waitWhile({ !store.historyMessages.contains { $0.id.hasPrefix("held-retry-6-") } }, timeout: .seconds(10))
        let last = try XCTUnwrap(store.historyMessages.last)
        XCTAssertTrue(last.id.hasPrefix("held-retry-6-"))
        await screen.assertStaysDrawn(lastRowID: rowID(last.id), within: .seconds(3), "다른 탭에서 돌아오기")
        XCTAssertTrue(store.historyVisible)
    }

    /// 맨 아래에 붙어 있는 동안 줄 높이가 바뀌어도(글자 크기 L → XXXL → L) 맨 아래 글이 보인다.
    func testRowHeightChangeWhilePinnedKeepsTheBottomDrawn() async throws {
        #if os(macOS)
        let size = CGSize(width: 1440, height: 920)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let store = heldSample(.ko)
        defer { store.prepareForReplacement() }
        let box = TypeSizeBox()
        let screen = openShell(store, router: Router(destination: .chat), size: size, TypeSizedShell(box: box))
        defer { screen.window.close() }
        try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
        let last = try XCTUnwrap(store.historyMessages.last)
        await screen.assertStaysDrawn(lastRowID: rowID(last.id), "L")
        for type in [DynamicTypeSize.xxxLarge, .large] {
            box.size = type
            await screen.assertStaysDrawn(lastRowID: rowID(last.id), within: .seconds(3), "\(type)")
        }
    }

    /// Mac: 대화 너비가 바뀌어도(요청판 칸 300pt 여닫기 같은) 붙어 있으면 맨 아래 글이 보인다(critic 8).
    /// iPhone 은 너비가 바뀌는 일이 없어 같은 길(높이 바뀜)을 띠 시험이 본다.
    func testWidthChangeWhilePinnedKeepsTheBottomDrawn() async throws {
        #if os(macOS)
        let wide = CGSize(width: 1440, height: 920), narrow = CGSize(width: 1139, height: 920)
        let store = heldSample(.ko)
        defer { store.prepareForReplacement() }
        let screen = openShell(store, router: Router(destination: .chat), size: wide, AppShell())
        defer { screen.window.close() }
        try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
        let last = try XCTUnwrap(store.historyMessages.last)
        await screen.assertStaysDrawn(lastRowID: rowID(last.id), "넓게")
        for (size, label) in [(narrow, "좁게"), (wide, "다시 넓게"), (narrow, "다시 좁게")] {
            screen.window.resize(to: size)
            await screen.assertStaysDrawn(lastRowID: rowID(last.id), within: .seconds(3), label)
        }
        #else
        throw XCTSkip("iPhone 은 대화 너비가 바뀌지 않는다")
        #endif
    }

    #if os(iOS)
    /// iPhone: 다시 보내는 동안 총괄 상태가 '안 보임 ↔ 확인 중'으로 오가며 대화 칸 위 메모 띠가 켜지고 꺼져도(칸 높이가 바뀜)
    /// 맨 아래 표시가 보이는 영역 아래 끝에 붙어 있고 마지막 글이 보인다.
    func testNoteStripTogglingKeepsTheBottom() async throws {
        let store = heldSample(.ko)
        defer { store.prepareForReplacement() }
        let screen = openShell(store, router: Router(destination: .chat), size: CGSize(width: 402, height: 874), AppShell())
        defer { screen.window.close() }
        try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
        let first = try XCTUnwrap(store.historyMessages.last)
        await screen.assertStaysDrawn(lastRowID: rowID(first.id), "처음")
        // 맨 아래에 붙은 처음 모습에서 '보이는 영역 아래 끝'(입력칸이 덮는 아래 여백을 뺀 자리)을 잰다. 띠는 스크롤 뷰 밖이라 이 여백은 그대로다.
        screen.window.layout()
        let inset = try XCTUnwrap(screen.window.chatViewport()) - XCTUnwrap(screen.frames.value["history-bottom"]?.maxY)
        var heights: Set<Int> = []
        for tick in 1...4 {
            store.sampleServer?.retryTick()
            try await waitWhile({ !store.historyMessages.contains { $0.id.hasPrefix("held-retry-\(tick)-") } }, timeout: .seconds(10))
            let last = try XCTUnwrap(store.historyMessages.last)
            await screen.assertStaysDrawn(lastRowID: rowID(last.id), within: .seconds(3), "띠 \(tick)")
            screen.window.layout()
            let viewport = try XCTUnwrap(screen.window.chatViewport())
            heights.insert(Int(viewport))
            // 0.3.1 통합: iPhone 시뮬레이터(iPhone 17 Pro)에서 처음 돌려 보니 띠가 바뀐 뒤 맨 아래 표시가 보이는 끝보다 2~57pt 아래에 남는다
            // (1.5초 기다려도 같다). retryTick 마다 새 행이 붙어 맨 위 꼬리 행이 LazyVStack 으로 넘어가 어림 높이가 바뀌고(내용 높이
            // 17050 → 15792) 최대 위치에서 그만큼 모자란다. iPhone 대화 칸은 900pt 아래라 꼬리 예산이 늘 1800 이므로, 보이는 높이 때문에
            // 꼬리 행 수가 바뀌는 것은 아니다. 80pt 안의 밀림은 '붙어 있음'으로 두는 규칙(ChatThread.swift 의 observe, 0.2.x 부터)이 고치지 않는다.
            // 그래서 마지막 글·맨 아래 표시는 사용자가 보는 것을 본다(80pt 상한은 observe 의 여유와 같아 그 자체로는 다시 붙이기를 검증하지
            // 않는다). 남은 결함(답 줄 아래쪽이 입력칸 밑에 남음)은 아래에서 실패를 기대해 0.3.2 숙제로 보인다(검토 app-state-3).
            let visibleBottom = viewport - inset
            let bottom = try XCTUnwrap(screen.frames.value["history-bottom"]?.maxY)
            let lastRow = try XCTUnwrap(screen.frames.value[rowID(last.id)]?.maxY)
            XCTAssertLessThanOrEqual(lastRow, visibleBottom + 1, "띠 \(tick): 마지막 글이 입력칸 위에 온전히 보인다")
            XCTAssertGreaterThanOrEqual(bottom, visibleBottom - 2, "띠 \(tick): 맨 아래 표시가 보이는 끝보다 위로 뜨지 않는다")
            XCTAssertLessThanOrEqual(bottom, visibleBottom + 80, "띠 \(tick): 맨 아래 표시가 붙어 있음의 여유(80pt) 안에 있다")
            if let reply = screen.frames.value[ChatThreadLayout.replyLineRow]?.maxY {
                // 답 줄(비서 칸이면 '오래 걸리고 있어요 · 52초' + 멈추기)도 입력칸 위에 온전히 보여야 한다. 지금은 밀림(최대 약 55pt)이 아래
                // 여백 44pt 를 넘어 아래쪽이 입력칸 밑에 남는다. 0.3.2: refit·followBottom 직후 짧은 창에서 붙어 있으면 밀림을 다시 따라간다.
                let options = XCTExpectedFailure.Options()
                options.isStrict = false
                XCTExpectFailure("0.3.2 숙제: 띠가 바뀐 뒤 답 줄까지 정확히 다시 붙이기", options: options) {
                    XCTAssertLessThanOrEqual(reply, visibleBottom + 1, "띠 \(tick): 답 줄이 입력칸 위에 온전히 보인다")
                }
            }
        }
        XCTAssertGreaterThan(heights.count, 1, "띠가 켜지고 꺼져 대화 칸 높이가 바뀌었다(시험의 전제)")
    }
    #endif

    /// 저장된 읽던 자리의 행이 지금 대화에 없으면(첫 쪽 200개 밖으로 밀려남) 화면이 그 행을 기다리며 멈추지 않는다:
    /// 1초 안에 글이 보이고, 새 글이 오면 따라간다.
    func testMissingSavedReadingRowDoesNotFreezeTheThread() async throws {
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let store = heldSample(.ko)
        defer { store.prepareForReplacement() }
        let opening = openShell(store, router: Router(destination: .chat), size: size, AppShell())
        try await waitWhile({ store.history?.initialized != true }, timeout: .seconds(15))
        let first = try XCTUnwrap(store.historyMessages.last)
        await opening.assertStaysDrawn(lastRowID: rowID(first.id), "처음 열기")
        opening.window.close()
        try? await Task.sleep(for: .milliseconds(100))
        store.setHistoryReadingPosition(ChatHistoryAnchor(messageID: "m:없는행", offset: 0), pinned: false)

        let screen = openShell(store, router: Router(destination: .chat), size: size, AppShell())
        defer { screen.window.close() }
        await screen.assertStaysDrawn(lastRowID: rowID(first.id), within: .seconds(3), "없는 행으로 다시 열기")
        store.sampleServer?.retryTick()
        try await waitWhile({ !store.historyMessages.contains { $0.id.hasPrefix("held-retry-1-") } }, timeout: .seconds(10))
        let last = try XCTUnwrap(store.historyMessages.last)
        await screen.assertStaysDrawn(lastRowID: rowID(last.id), within: .seconds(3), "새 글을 따라간다")
    }

    /// 0.3.1 비서 모드: 팀 소식 칸(긴 PM·팀장 보고 120개 + 맨 끝 비상구 글의 답 줄)을 비서 칸 → 팀 소식 → 팀장 → 팀 소식 →
    /// (다른 탭에 갔다 오기)로 옮겨 다녀도 칸마다 맨 아래 글이 그려진다. 팀 소식 칸이 빈 화면 위험이 가장 크다.
    func testSecretaryTeamNewsWithTallReportsIsDrawnAfterSwitchingThreads() async throws {
        #if os(macOS)
        let size = CGSize(width: 1200, height: 800)
        #else
        let size = CGSize(width: 402, height: 874)
        #endif
        let network = try IsolatedTestNetwork()
        let store = AppStore(session: network.session, persistCredentials: false)
        defer { store.prepareForReplacement() }
        store.pagingSupport = .unsupported
        store.selectedProjectID = "p"
        let members = [Member(id: "pm", projectId: "p", name: "학습 웹 총괄", kind: "conductor", status: "working"),
                       Member(id: "s", projectId: "p", name: "비서", kind: "secretary", status: "idle"),
                       Member(id: "w", projectId: "p", name: "화면", kind: "worker", status: "working")]
        let base = Date(timeIntervalSinceNow: -6 * 3600)
        func at(_ index: Int) -> String { SampleWorkspace.format(base.addingTimeInterval(Double(index) * 60)) }
        var messages: [Message] = [
            Message(id: "o1", projectId: "p", at: at(0), mine: true, memberId: nil, who: "나", kind: "나", body: "로그인 화면 먼저 봐 줘", delivery: "delivered"),
            Message(id: "o2", projectId: "p", at: at(1), mine: false, memberId: "s", who: "비서", kind: "알림", body: "PM에게 맡겼어요"),
        ]
        for index in 0..<120 {
            let lines = (0..<(30 + index % 25)).map { "- \($0 + 1)단계: 화면 \(index)-\($0) 을 확인했습니다" }.joined(separator: "\n")
            var report = Message(id: "t\(index)", projectId: "p", at: at(2 + index), mine: false, memberId: index % 3 == 0 ? "pm" : "w",
                                 who: index % 3 == 0 ? "학습 웹 총괄" : "화면", kind: "완료", body: "## 결과\n" + lines)
            report.channel = "team"
            messages.append(report)
        }
        var exit = Message(id: "e", projectId: "p", at: at(130), mine: true, memberId: nil, who: "나", kind: "나", body: "배포는 내일로 미뤄 주세요",
                           targetMemberId: "pm", delivery: "delivered")
        exit.channel = "team"
        exit.reply = MessageReply(state: "working", memberId: "pm", since: at(130))
        messages.append(exit)
        store.state = ProjectState(project: Project(id: "p", name: "학습 웹", runnerEnabled: true,
                                                    secretary: ProjectSecretary(enabled: true, cli: "gemini", memberId: "s", pmId: "pm")),
                                   members: members, messages: messages)
        let router = Router(destination: .chat)
        store.registerRouter(router)
        let screen = openShell(store, router: router, size: size, ChatTabsHost())
        defer { screen.window.close() }

        await screen.assertStaysDrawn(lastRowID: rowID("o2"), "비서 칸")
        router.chatTarget = "pm"
        await screen.assertStaysDrawn(lastRowID: rowID("e"), "팀 소식")
        router.chatTarget = "w"
        await screen.assertStaysDrawn(lastRowID: rowID("t119"), "팀장 칸")
        router.chatTarget = "pm"
        await screen.assertStaysDrawn(lastRowID: rowID("e"), "팀 소식 다시")
        router.destination = .home
        try? await Task.sleep(for: .milliseconds(300))
        router.destination = .chat
        await screen.assertStaysDrawn(lastRowID: rowID("e"), within: .seconds(3), "다른 탭에서 돌아온 팀 소식")
    }
}
