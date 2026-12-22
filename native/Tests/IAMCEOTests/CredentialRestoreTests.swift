import XCTest
import Security
@testable import IAMCEO

/// 0.3.2 점검: 키체인이 늦게 답하거나 거부해도 앱이 멈추지 않고, 저장한 코드를 잃지 않는다. 진짜 키체인은 만지지 않는다.
private actor FakeVault: AccessCodeVault {
    var codes: [String: String]
    private var held: CheckedContinuation<Void, Never>?
    private var holds: Bool
    var refusal: OSStatus?
    private(set) var saves: [String] = []
    private(set) var removed: [String] = []
    private(set) var reads = 0
    init(_ codes: [String: String] = [:], holds: Bool = false, refusal: OSStatus? = nil) { self.codes = codes; self.holds = holds; self.refusal = refusal }
    func read(_ endpoint: String) async -> AccessCodeReading {
        reads += 1
        if holds { await withCheckedContinuation { held = $0 } }
        if let refusal { return .refused(refusal) }
        return codes[endpoint].map(AccessCodeReading.found) ?? .missing
    }
    func save(_ code: String, for endpoint: String) async throws { saves.append(code); codes[endpoint] = code }
    func remove(for endpoint: String) async { removed.append(endpoint); codes[endpoint] = nil }
    func answer() { holds = false; held?.resume(); held = nil }
    func allow() { refusal = nil }
    var waiting: Bool { held != nil }
}

@MainActor
final class CredentialRestoreTests: XCTestCase {
    private let address = "http://127.0.0.1:7878"
    private func store(_ vault: FakeVault, clock: any RealtimeClock = SystemRealtimeClock(), network: IsolatedTestNetwork) -> AppStore {
        let store = AppStore(session: network.session, persistCredentials: false, clock: clock, restoreCredentials: false, vault: vault)
        store.endpoint = address
        return store
    }

    private func waitUntil(line: UInt = #line, _ condition: () async -> Bool) async throws {
        guard await pollUntil(line: line, condition) else { throw TestDeadlineError.expired }
    }

    func testSlowKeychainNeverBlocksAndSaysSoAfterAFewSeconds() async throws {
        let network = try IsolatedTestNetwork(), vault = FakeVault([address: "saved"], holds: true), clock = CoordinatorClock()
        let store = store(vault, clock: clock, network: network)
        store.restoreSavedCredentials()
        XCTAssertEqual(store.credentialRestore, .reading)
        try await waitUntil { await vault.waiting }
        try await waitUntil { await !clock.deadlines.isEmpty }
        await clock.advance(.seconds(3))
        try await waitUntil { store.credentialRestore == .slow }
        XCTAssertFalse(store.restoredCredentials)
        await vault.answer()
        try await waitUntil { store.restoredCredentials }
        XCTAssertEqual(store.accessCode, "saved")
        XCTAssertEqual(store.credentialRestore, .idle)
        XCTAssertTrue(store.retriesSavedConnection)
        await network.close()
    }

    func testLateReadNeverReplacesWhatTheOwnerTyped() async throws {
        let network = try IsolatedTestNetwork(), vault = FakeVault([address: "old"], holds: true)
        let store = store(vault, network: network)
        store.restoreSavedCredentials()
        try await waitUntil { await vault.waiting }
        store.accessCode = "typed"
        await vault.answer()
        try await waitUntil { store.credentialRestore == .idle }
        XCTAssertEqual(store.accessCode, "typed")
        XCTAssertFalse(store.restoredCredentials)
        await network.close()
    }

    func testRefusedKeychainIsNotShownAsNoSavedCode() async throws {
        let network = try IsolatedTestNetwork(), vault = FakeVault([address: "saved"], refusal: errSecAuthFailed)
        let store = store(vault, network: network)
        store.restoreSavedCredentials()
        try await waitUntil { store.credentialRestore == .refused(errSecAuthFailed) }
        // 거부한 창을 앱이 앞으로 올 때마다 다시 띄우지 않는다. 단추로만 다시 읽는다.
        store.retryLockedCredentials()
        XCTAssertEqual(store.credentialRestore, .refused(errSecAuthFailed))
        await vault.allow()
        store.restoreSavedCredentials()
        try await waitUntil { store.restoredCredentials }
        await network.close()
    }

    func testLockedDeviceReadsAgainWhenTheAppComesForward() async throws {
        let network = try IsolatedTestNetwork(), vault = FakeVault([address: "saved"], refusal: errSecInteractionNotAllowed)
        let store = store(vault, network: network)
        store.restoreSavedCredentials()
        try await waitUntil { store.credentialRestore == .refused(errSecInteractionNotAllowed) }
        await vault.allow()
        store.retryLockedCredentials()
        try await waitUntil { store.accessCode == "saved" }
        await network.close()
    }

    func testSameCodeIsNotWrittenAgain() async throws {
        let network = try IsolatedTestNetwork(), vault = FakeVault([address: "saved"])
        let store = store(vault, network: network)
        store.restoreSavedCredentials()
        try await waitUntil { store.restoredCredentials }
        store.storeCredentials("saved", for: address)
        store.storeCredentials("new", for: address)
        store.storeCredentials("new", for: address)
        try await waitUntil { await vault.saves == ["new"] }
        store.forgetCredentials(for: address)
        try await waitUntil { await vault.codes.isEmpty }
        let saves = await vault.saves
        XCTAssertEqual(saves, ["new"])
        await network.close()
    }

    func testDraftFollowsTheSameServerToAnotherAddress() throws {
        let drafts = DraftStore(persist: false), key = DraftStore.key(project: "p", target: nil), other = DraftStore.key(project: "p", target: "m")
        drafts.selectNamespace("http://100.1.1.1:7878"); drafts.claim(serverID: "S")
        drafts.setText("쓰던 글", for: key); drafts.setText("옛 주소 글", for: other); drafts.setMemo("메모", for: "d")
        drafts.selectNamespace("https://mac.ts.net"); drafts.setText("새 주소 글", for: other)
        drafts.claim(serverID: "S")
        XCTAssertEqual(drafts.text(for: key), "쓰던 글")
        XCTAssertEqual(drafts.text(for: other), "새 주소 글")
        XCTAssertEqual(drafts.memo(for: "d"), "메모")
        // 다른 서버로는 가지 않는다.
        drafts.selectNamespace("https://other.ts.net"); drafts.claim(serverID: "T")
        XCTAssertEqual(drafts.text(for: key), "")
        // 이미 쓰던 것이 있던 칸은 옛 주소에 그대로 남고, 옮긴 칸은 두 번 나오지 않는다.
        drafts.selectNamespace("http://100.1.1.1:7878")
        XCTAssertEqual(drafts.text(for: other), "옛 주소 글")
        XCTAssertEqual(drafts.text(for: key), "")
    }
}
