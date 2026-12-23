import CryptoKit
import Foundation
import Observation
import SwiftUI
import XCTest
@testable import IAMCEO
#if os(macOS)
import AppKit
#endif

/// 0.4.0(C2): 초안 저장소를 칸마다 따로 알리도록 바꾸기 전에 지금 동작을 떠 둔 시험이다. 옛 코드에서도 통과한다.
/// 값(보낸 뒤 비우기, 주소 바꾸기, 앱 다시 켜기, 첨부, 결재 메모)이 그대로이고, 값이 바뀌면 그 값을 읽던 화면이 빠짐없이 알림을 받는다.
@MainActor final class DraftObservationTests: XCTestCase {
    private final class Flag: @unchecked Sendable { var on = false }

    private func file(_ id: String) -> Attachment { Attachment(id: id, name: "\(id).txt", url: "/uploads/\(id)") }
    private let chief = DraftStore.key(project: "p", target: nil), lead = DraftStore.key(project: "p", target: "m")

    /// `read` 를 읽던 화면이 `change` 로 알림을 받았는가.
    private func notified(_ read: () -> Void, _ change: () throws -> Void) rethrows -> Bool {
        let flag = Flag()
        withObservationTracking(read, onChange: { flag.on = true })
        try change()
        return flag.on
    }

    // MARK: 값이 바뀌면 빠짐없이 알린다

    /// 화면이 읽는 값 하나: 이름, 지금 값을 글로 적은 것.
    private struct Reader { let name: String; let read: @MainActor () -> String }

    /// 되풀이할 수 있는 난수(SplitMix64). 기기·실행마다 같은 순서를 만든다.
    private struct Dice {
        var seed: UInt64
        mutating func roll(_ bound: Int) -> Int {
            seed &+= 0x9E37_79B9_7F4A_7C15
            var z = seed
            z = (z ^ (z >> 30)) &* 0xBF58_476D_1CE4_E5B9
            z = (z ^ (z >> 27)) &* 0x94D0_49BB_1331_11EB
            return Int((z ^ (z >> 31)) % UInt64(bound))
        }
    }

    /// 초안 기능을 아무 순서로나 2,400번 부른다. 부를 때마다 화면이 읽는 값 가운데 달라진 것은 모두 알림이 와야 하고,
    /// 값이 지나온 길은 고치기 전 코드와 한 글자도 다르지 않아야 한다(아래 지문은 옛 코드에서 뜬 것).
    func testEveryChangedValueNotifiesItsReadersAndTheValuesNeverDrift() throws {
        var transcript = SHA256()
        for seed in 1...6 {
            let drafts = DraftStore(persist: false, namespace: "a")
            var dice = Dice(seed: UInt64(seed))
            let keys = [chief, lead, "decision:d1", "decision:d2"], memos = ["d1", "d2"]
            // 같은 글자를 다르게 적은 것(NFC·NFD), 빈칸만 있는 글, 조합 중인 글자까지 넣는다.
            let texts = ["", " ", "\n", "가", "\u{1100}\u{1161}", "하", "한", "한국", "내일 오전에 알려 주세요", "é", "e\u{301}", "\u{200B}"]
            var sent: [DraftSnapshot] = [], tokens: [DraftUploadToken] = [], failures: [UUID] = [], step = 0

            func readers() -> [Reader] {
                var list: [Reader] = []
                for key in keys {
                    list.append(Reader(name: "text \(key)") { Data(drafts.text(for: key).utf8).base64EncodedString() })
                    list.append(Reader(name: "files \(key)") { drafts.files(for: key).map(\.id).joined(separator: ",") })
                    list.append(Reader(name: "failures \(key)") { drafts.uploadFailures(for: key).map { "\($0.name)|\($0.detail)|\($0.sourceID ?? "-")" }.joined(separator: ",") })
                    list.append(Reader(name: "revision \(key)") { "\(drafts.revision(for: key))" })
                    list.append(Reader(name: "content \(key)") { "\(drafts.hasContent(for: key))" })
                }
                for id in memos { list.append(Reader(name: "memo \(id)") { drafts.memo(for: id) ?? "nil" }) }
                list.append(Reader(name: "texts") { drafts.texts.sorted { $0.key < $1.key }.map { "\($0.key)=\(Data($0.value.utf8).base64EncodedString())" }.joined(separator: ";") })
                list.append(Reader(name: "attachments") { drafts.attachments.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value.map(\.id))" }.joined(separator: ";") })
                list.append(Reader(name: "memos") { drafts.memos.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ";") })
                list.append(Reader(name: "pending") { "\(drafts.pendingCount)" })
                list.append(Reader(name: "namespace") { drafts.namespace })
                for (index, snapshot) in sent.enumerated() {
                    list.append(Reader(name: "matches \(index)") { "\(drafts.matches(snapshot))" })
                    list.append(Reader(name: "generation \(index)") { "\(drafts.isCurrentGeneration(snapshot))" })
                    list.append(Reader(name: "restorable \(index)") { "\(drafts.canRestoreSubmission(snapshot))" })
                }
                for (index, token) in tokens.enumerated() {
                    list.append(Reader(name: "upload \(index)") { "\(drafts.isCurrentUpload(token))" })
                }
                return list
            }

            for _ in 0..<400 {
                step += 1
                let key = keys[dice.roll(keys.count)], memo = memos[dice.roll(memos.count)]
                let text = texts[dice.roll(texts.count)], id = "f\(dice.roll(3))"
                let pick = dice.roll(23), chosen = dice.roll(8)
                var name = ""
                let before = readers().map { reader -> (Reader, String, Flag) in
                    let flag = Flag()
                    let value = withObservationTracking(reader.read, onChange: { flag.on = true })
                    return (reader, value, flag)
                }
                switch pick {
                case 0...5: name = "setText"; drafts.setText(text, for: key)
                case 6: name = "addFile"; drafts.addFile(file(id), for: key)
                case 7: name = "removeFile"; drafts.removeFile(id, for: key)
                case 8: name = "clear"; drafts.clear(key)
                case 9: name = "consumeSent"; if !sent.isEmpty { drafts.consumeSent(sent[chosen % sent.count]) }
                case 10: name = "consumeText"; drafts.consumeSent(text: text, attachmentIDs: [id], for: key)
                case 11: name = "detach"; if !sent.isEmpty { try drafts.detachSubmission(sent[chosen % sent.count], id: "s\(chosen)") }
                case 12: name = "restore"; if !sent.isEmpty { try drafts.restoreSubmission(sent[chosen % sent.count], id: "s\(chosen)") }
                case 13: name = "prune"; drafts.pruneHandoffs(["s\(chosen)"])
                case 14:
                    name = "fail"
                    if !tokens.isEmpty {
                        let failure = UUID(); failures.append(failure)
                        drafts.failUpload(name: "사진\(step)", token: tokens[chosen % tokens.count], id: failure, sourceID: id, detail: "올리지 못함")
                    }
                case 15: name = "resolve"; if !tokens.isEmpty { drafts.resolveUploadFailures(sourceID: id, token: tokens[chosen % tokens.count]) }
                case 16: name = "dismiss"; if !failures.isEmpty { drafts.dismissUploadFailure(failures[chosen % failures.count]) }
                case 17: name = "dismissAll"; drafts.dismissUploadFailures(for: key)
                case 18: name = "forward"; drafts.forwardUploads(from: "decision:d1", to: "decision:d2")
                case 19: name = "complete"; if !tokens.isEmpty { drafts.completeUpload(file(id), token: tokens[chosen % tokens.count]) }
                case 20: name = "memo"; if chosen < 6 { drafts.setMemo(text, for: memo) } else { drafts.clearMemo(memo) }
                case 21: name = "address"; if chosen < 6 { drafts.selectNamespace(["a", "b"][chosen % 2]) } else { drafts.claim(serverID: "server-\(chosen % 2)") }
                default: name = "removeAll"; if chosen == 0 { drafts.removeAll() }
                }
                for (reader, value, flag) in before {
                    let now = reader.read()
                    if now != value { XCTAssertTrue(flag.on, "씨앗 \(seed) \(step)번째 \(name): '\(reader.name)' 값이 바뀌었는데 화면에 알리지 않았다") }
                    if !reader.name.hasPrefix("restorable") { transcript.update(data: Data("\(reader.name):\(now)\n".utf8)) }
                }
                // 가끔 지금 칸을 보내는 글·올리는 첨부로 잡아 둔다(다음 차례부터 그것의 유효함도 읽는다).
                if dice.roll(6) == 0, sent.count < 6 { sent.append(drafts.snapshot(for: key)) }
                if dice.roll(6) == 0, tokens.count < 6 { tokens.append(drafts.uploadToken(for: key)) }
            }
        }
        let fingerprint = transcript.finalize().map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(fingerprint, "017a3557a3f14afc99b4643be87b5cd8185a6270cb40b72126ad413480d4146f", "초안 값이 지나온 길이 0.3.5 와 다르다")
    }

    // MARK: 화면에서 겪는 일

    func testSendingClearsTheFieldAndTellsEveryWindow() throws {
        let drafts = DraftStore(persist: false, namespace: "a")
        var windows: [[String]] = [[], []], carets = 0
        for window in 0..<2 {
            drafts.registerEditor(id: UUID(), key: chief, canRestore: { true }, commit: {},
                                  synchronize: { windows[window].append($0.text) }, moveCaretToEnd: { carets += 1 })
        }
        drafts.registerEditor(id: UUID(), key: lead, canRestore: { true }, commit: {}, synchronize: { _ in XCTFail("다른 칸은 맞추지 않는다") })
        drafts.setText("보낼 글", for: chief); drafts.addFile(file("f"), for: chief)
        let sent = drafts.snapshot(for: chief)
        XCTAssertTrue(try notified({ _ = drafts.text(for: chief) }) { XCTAssertTrue(try drafts.detachSubmission(sent, id: "s")) })
        XCTAssertEqual(drafts.text(for: chief), ""); XCTAssertTrue(drafts.files(for: chief).isEmpty)
        XCTAssertEqual(windows, [[""], [""]], "같은 칸을 보는 창 둘이 함께 빈다")
        // 보내지 못해 되돌리면 글과 첨부가 두 창에 돌아온다.
        XCTAssertTrue(try notified({ _ = drafts.files(for: chief) }) { try drafts.restoreSubmission(sent, id: "s") })
        XCTAssertEqual(drafts.text(for: chief), "보낼 글"); XCTAssertEqual(drafts.files(for: chief).map(\.id), ["f"])
        XCTAssertEqual(windows, [["", "보낼 글"], ["", "보낼 글"]])
        drafts.moveEditorsCaretToEnd(for: chief)
        XCTAssertEqual(carets, 2)
    }

    /// 다른 프로젝트·주소로 갔다가 돌아와도 그 자리의 글이 보인다.
    func testAddressChangeShowsThatAddressAndComingBackShowsTheOldText() {
        let drafts = DraftStore(persist: false, namespace: "a")
        drafts.setText("가 주소의 글", for: chief); drafts.setMemo("메모", for: "d")
        XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.selectNamespace("b") })
        XCTAssertEqual(drafts.text(for: chief), ""); XCTAssertNil(drafts.memo(for: "d"))
        // 나 주소를 보는 동안에는 나 주소의 글이 바뀔 때 알린다.
        XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.setText("나 주소의 글", for: chief) })
        XCTAssertTrue(notified({ _ = drafts.memo(for: "d") }) { drafts.selectNamespace("a") })
        XCTAssertEqual(drafts.text(for: chief), "가 주소의 글"); XCTAssertEqual(drafts.memo(for: "d"), "메모")
        XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.setText("고친 글", for: chief) })
    }

    /// 같은 서버를 다른 주소로 붙으면 쓰던 글이 옮겨 오고, 이미 그 칸을 보던 화면과 편집 창이 새 글을 받는다.
    func testClaimingTheSameServerMovesTheDraftUnderAnOpenField() {
        let drafts = DraftStore(persist: false, namespace: "a")
        drafts.claim(serverID: "server"); drafts.setText("옮겨 올 글", for: chief); drafts.setMemo("메모", for: "d")
        drafts.selectNamespace("b")
        var shown: [String] = []
        drafts.registerEditor(id: UUID(), key: chief, canRestore: { true }, commit: {}, synchronize: { shown.append($0.text) })
        let memo = Flag()
        withObservationTracking { _ = drafts.memo(for: "d") } onChange: { memo.on = true }
        XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.claim(serverID: "server") })
        XCTAssertTrue(memo.on)
        XCTAssertEqual(drafts.text(for: chief), "옮겨 올 글"); XCTAssertEqual(drafts.memo(for: "d"), "메모"); XCTAssertEqual(shown, ["옮겨 올 글"])
    }

    /// 앱을 다시 켜면 쓰던 글·첨부·메모가 있고, 그 칸은 그 뒤로도 알림을 준다.
    func testRestartKeepsDraftsAndTheRestoredFieldStillNotifies() {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("draft-observe-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: url) }
        let first = DraftStore(namespace: "a", storageURL: url)
        first.setText("쓰다 만 글", for: chief); first.addFile(file("f"), for: chief); first.setMemo("메모", for: "d")
        let drafts = DraftStore(namespace: "a", storageURL: url)
        XCTAssertEqual(drafts.text(for: chief), "쓰다 만 글"); XCTAssertEqual(drafts.files(for: chief).map(\.id), ["f"])
        XCTAssertEqual(drafts.memo(for: "d"), "메모"); XCTAssertTrue(drafts.hasContent(for: chief))
        XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.setText("이어 쓴 글", for: chief) })
        XCTAssertTrue(notified({ _ = drafts.files(for: chief) }) { drafts.removeFile("f", for: chief) })
        XCTAssertTrue(notified({ _ = drafts.memo(for: "d") }) { drafts.clearMemo("d") })
    }

    /// 저장하지 못해 되돌리면 글이 남아 있고 그 뒤의 바뀜도 알린다.
    func testFailedSaveRollsBackAndKeepsNotifying() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("draft-observe-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let drafts = DraftStore(namespace: "a", storageURL: directory.appendingPathComponent("drafts.json"))
        drafts.setText("보낼 글", for: chief)
        let sent = drafts.snapshot(for: chief)
        try FileManager.default.removeItem(at: directory)
        XCTAssertThrowsError(try drafts.detachSubmission(sent, id: "s"))
        XCTAssertEqual(drafts.text(for: chief), "보낼 글"); XCTAssertTrue(drafts.matches(sent)); XCTAssertNotNil(drafts.persistenceError)
        XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.setText("다시 쓴 글", for: chief) })
    }

    /// 자모로 풀어 쓴 글과 붙여 쓴 글은 Swift 비교로는 같지만 입력칸에는 다른 글이다. 바뀌면 알린다(한글 조합 중 입력).
    func testDecomposedHangulCountsAsADifferentText() {
        let drafts = DraftStore(persist: false, namespace: "a")
        let composed = "한글", decomposed = composed.decomposedStringWithCanonicalMapping
        XCTAssertEqual(composed, decomposed)
        drafts.setText(composed, for: chief)
        XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.setText(decomposed, for: chief) })
        XCTAssertTrue(drafts.text(for: chief).utf8.elementsEqual(decomposed.utf8))
        for text in ["ㅎ", "하", "한", "한ㄱ", "한그", "한글"] {
            XCTAssertTrue(notified({ _ = drafts.text(for: chief) }) { drafts.setText(text, for: chief) }, text)
        }
    }

    // MARK: 상관없는 칸에는 알리지 않는다

    func testOnlyTheReadersOfTheChangedFieldAreTold() throws {
        let drafts = DraftStore(persist: false, namespace: "a")
        drafts.setText("처음", for: chief); drafts.setText("처음", for: lead); drafts.setMemo("메모", for: "d1")
        let readers: [(name: String, read: () -> Void)] = [
            ("이 칸 글", { _ = drafts.text(for: self.chief) }), ("이 칸 첨부", { _ = drafts.files(for: self.chief) }),
            ("이 칸 올리기 실패", { _ = drafts.uploadFailures(for: self.chief) }), ("이 칸 번호", { _ = drafts.revision(for: self.chief) }),
            ("이 칸 있음", { _ = drafts.hasContent(for: self.chief) }),
            ("다른 칸 글", { _ = drafts.text(for: self.lead) }), ("다른 칸 첨부", { _ = drafts.files(for: self.lead) }),
            ("다른 칸 올리기 실패", { _ = drafts.uploadFailures(for: self.lead) }), ("다른 칸 번호", { _ = drafts.revision(for: self.lead) }),
            ("다른 칸 있음", { _ = drafts.hasContent(for: self.lead) }),
            ("메모 1", { _ = drafts.memo(for: "d1") }), ("메모 2", { _ = drafts.memo(for: "d2") }),
            ("남은 초안 수", { _ = drafts.pendingCount }),
        ]
        func told(_ change: () throws -> Void) rethrows -> Set<String> {
            let flags = readers.map { reader -> Flag in
                let flag = Flag()
                withObservationTracking(reader.read, onChange: { flag.on = true })
                return flag
            }
            try change()
            return Set(zip(readers, flags).filter { $0.1.on }.map(\.0.name))
        }
        // '쓰던 것이 있는가'는 전부터 어느 칸이든 비었다·찼다가 바뀔 때만 함께 알린다(글자마다가 아니다).
        let filled: Set = ["이 칸 있음", "다른 칸 있음"]
        XCTAssertEqual(told { drafts.setText("한 글자 더", for: chief) }, ["이 칸 글", "이 칸 번호", "남은 초안 수"], "글을 친 칸만")
        XCTAssertEqual(told { drafts.setText("한 글자 더", for: chief) }, [], "같은 글이면 아무에게도")
        XCTAssertEqual(told { drafts.addFile(file("f"), for: chief) }, ["이 칸 첨부", "이 칸 번호", "남은 초안 수"])
        let token = drafts.uploadToken(for: chief)
        XCTAssertEqual(told { drafts.failUpload(name: "사진", token: token, detail: "못 올림") }, ["이 칸 올리기 실패", "남은 초안 수"])
        XCTAssertEqual(told { drafts.setMemo("고친 메모", for: "d1") }, ["메모 1", "남은 초안 수"])
        XCTAssertEqual(try told { try drafts.detachSubmission(drafts.snapshot(for: chief), id: "s") },
                       filled.union(["이 칸 글", "이 칸 첨부", "이 칸 번호", "남은 초안 수"]), "보낸 뒤 비워진 칸만")
        XCTAssertTrue(told { drafts.selectNamespace("b") }.isSuperset(of: ["이 칸 글", "다른 칸 글", "메모 1", "다른 칸 있음"]), "주소가 바뀌면 모두")
        XCTAssertEqual(drafts.text(for: chief), "")
        XCTAssertEqual(told { drafts.setText("새 주소", for: chief) }, filled.union(["이 칸 글", "이 칸 번호", "남은 초안 수"]))
    }

    /// 대체된 결재 카드에서 넘어온 올리는 중 첨부: 새 카드가 바로 다시 그려진다.
    func testForwardingAnUploadTellsTheNewCard() {
        let drafts = DraftStore(persist: false, namespace: "a")
        let token = drafts.uploadToken(for: "decision:old")
        XCTAssertTrue(notified({ _ = drafts.uploadDestination(token) }) { drafts.forwardUploads(from: "decision:old", to: "decision:new") })
        XCTAssertEqual(drafts.uploadDestination(token), "decision:new")
    }

    #if os(macOS)
    /// 실제 입력칸 둘(창 둘)이 같은 칸을 본다. 한쪽에 쓰면 다른 쪽에 보이고, 조합 중인 글자는 끊기지 않으며, 보낸 뒤에는 둘 다 빈다.
    func testTwoWindowsShareOneFieldWhileTypingComposingAndSending() async throws {
        _ = NSApplication.shared
        let store = AppStore(persistCredentials: false)
        store.setForeground(false)
        let intake = MacAttachmentIntake(), key = DraftStore.key(project: nil, target: nil)
        func open(_ target: String?) -> NSHostingView<some View> {
            let host = NSHostingView(rootView: ComposerBar(target: .constant(target))
                .environment(store).environment(store.drafts).environment(Router()).environment(intake))
            host.frame = NSRect(x: 0, y: 0, width: 600, height: 160)
            return host
        }
        func editor(in view: NSView) -> MacComposerTextView.Editor? {
            if let found = view as? MacComposerTextView.Editor { return found }
            return view.subviews.lazy.compactMap { editor(in: $0) }.first
        }
        let first = open(nil), second = open(nil), other = open("m")
        func shows(_ note: String, _ ready: @escaping () -> Bool) async {
            let ok = await pollUntil(note, timeout: .seconds(10), every: .milliseconds(20)) {
                for host in [first, second, other] { host.layoutSubtreeIfNeeded() }
                return ready()
            }
            XCTAssertTrue(ok, note)
        }
        await shows("입력칸이 뜬다") { editor(in: first) != nil && editor(in: second) != nil && editor(in: other) != nil }
        let a = try XCTUnwrap(editor(in: first)), b = try XCTUnwrap(editor(in: second)), c = try XCTUnwrap(editor(in: other))
        a.insertText("내일 ", replacementRange: NSRange(location: NSNotFound, length: 0))
        await shows("한쪽에 쓴 글이 다른 창에 보인다") { b.string == "내일 " }
        for part in ["ㅇ", "오", "오ㅈ", "오저", "오전"] {
            a.setMarkedText(part, selectedRange: NSRange(location: (part as NSString).length, length: 0),
                            replacementRange: NSRange(location: NSNotFound, length: 0))
            first.layoutSubtreeIfNeeded(); second.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(20))
            XCTAssertTrue(a.hasMarkedText(), "조합이 끊기지 않는다: \(part)")
            XCTAssertEqual(a.string, "내일 " + part)
        }
        a.insertText("오전", replacementRange: NSRange(location: NSNotFound, length: 0))
        await shows("조합을 마친 글이 다른 창에 보인다") { b.string == "내일 오전" && store.drafts.text(for: key) == "내일 오전" }
        XCTAssertEqual(c.string, "", "다른 직원의 칸은 그대로다")
        XCTAssertTrue(try store.drafts.detachSubmission(store.drafts.snapshot(for: key), id: "sent"))
        await shows("보낸 뒤 두 창이 함께 빈다") { a.string.isEmpty && b.string.isEmpty }
        // 화면 밖에서 넣은 글(다른 화면의 '이어 쓰기')도 두 창에 보인다.
        store.drafts.setText("이어서", for: key)
        await shows("밖에서 넣은 글이 보인다") { a.string == "이어서" && b.string == "이어서" }
    }
    #endif
}
