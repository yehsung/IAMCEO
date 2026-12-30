import SwiftUI
import ImageIO
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
#endif
#if os(iOS)
import PhotosUI
import UIKit
import AVFoundation
#endif

/// A local acceptance, as distinct from an old/other-device `mine` row appearing in history.
struct ComposerAcceptedMessage {
    static let notification = Notification.Name("IAMCEO.composerAcceptedMessage")
    let namespace: String
    let projectID: String
    let targetMemberID: String?
    let messageID: String

    @MainActor func open(in router: Router) {
        // 세 칸 화면은 대화가 늘 보인다. 오른쪽의 상세는 그대로 둔다.
        if !router.panels { router.memberID = nil }
        router.openChat(targetMemberID, messageID: messageID)
    }
}

/// 입력칸이 있는 화면이 보여 주는 자료.
enum ComposerViewing: Equatable {
    /// 창에 입력칸이 하나라 라우터가 가리키는 화면을 따른다(Mac).
    case current
    case file(String), nothing
}

/// The one instruction surface (web Composer): a dark glass panel with a meta row (target chip, attachment chips,
/// hints), an error line, and the input row (paperclip, text, round send button).
/// Used docked under every destination (Mac, iPhone) and inline in 대화.
/// Drafts and attachments are keyed by project + target, so switching either never sends a draft to someone else.
struct ComposerBar: View {
    @Environment(AppStore.self) private var store
    @Environment(DraftStore.self) private var drafts
    @Environment(Router.self) private var router
    #if os(macOS)
    @Environment(MacAttachmentIntake.self) private var attachmentIntake
    /// 덮는 화면(옛 화면의 상세, 세 칸의 덮는 칸)이 이 칸을 가리고 있다.
    @Environment(\.composerCovered) private var covered
    #endif
    @Binding var target: String?
    var showsTargetPicker = true
    /// iPhone dock: the recipient chip appears only while typing, so the bar at rest is one row on every tab.
    var targetPickerOnFocus = false
    /// The placeholder names the lead ("총괄에게 지시나 질문") where no recipient chips are on screen.
    var namesLead = false
    /// iPhone keeps a composer on every tab: only the one on screen takes a "지시" focus request.
    var respondsToFocusRequests = true
    var autoFocus = false
    /// Called after the daemon accepted the message (saved). Delivery is shown in Chat, never here.
    var onSent: (() -> Void)? = nil
    var onOpenChat: (() -> Void)? = nil
    /// iPhone: a downward swipe on the composer. nil = lower the keyboard.
    var onSwipeDown: (() -> Void)? = nil
    /// 0.4.0: iPhone 비서 모드의 대화 밖 화면에 있는 칸(SecretaryComposerDock). 커서 요청을 따로 받고, 쉬고 있을 때는 '보던 자료' 줄을 접는다.
    var docked = false
    /// 이 칸이 있는 화면이 보여 주는 자료. 화면이 여럿 쌓여 있어도 제 화면의 자료만 싣는다.
    var viewing: ComposerViewing = .current
    @State private var importing = false
    @State private var importContext: ComposerUploadContext?
    #if os(iOS)
    @State private var choosingPhotos = false
    @State private var photoSelection: [PhotosPickerItem] = []
    @State private var photoContext: ComposerUploadContext?
    @State private var takingPhoto = false
    @State private var cameraContext: ComposerUploadContext?
    #endif
    /// Recipient of the last accepted send, shown for a few seconds.
    @State private var acceptedMessage: ComposerAcceptedMessage?
    @State private var slowSend = false
    @State private var sentTo: String?
    /// 보내기를 누른 횟수(누른 순간의 진동). 결재 답은 서버에 닿은 결과로 울린다.
    @State private var sendTaps = 0
    @State private var replyLanded = 0
    @State private var replyFailed = 0
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var contrast
    /// 직접 보낸 뒤 받는 이가 비서로 돌아오는 칸(Mac, 팀장 대화방을 없앤 화면): 받는 이가 바뀌어도 방금 보낸 안내는 남긴다.
    @State private var keepsSentHint = false
    /// 0.3.4: 접수 확인이 1.5초를 넘었다. 보낼 때마다 안내 줄이 번쩍이고 입력칸이 출렁이지 않게, 비서 대화에서는 그때부터 보인다.
    @State private var slowCheck = false
    @State private var sentToken = UUID()
    @State private var dropTargeted = false
    /// Mac: the recipient list (web .cmp-menu) is open.
    @State private var showTargets = false
    /// F1: 연결되면 보낼 글 목록(고치기·지우기)이 열려 있다.
    @State private var showOutbox = false
    #if os(macOS)
    @State private var focused = false
    @State private var attachmentReceiverID = UUID()
    /// 0.3.1(A11): 받아쓰기 단추를 누른 횟수(입력칸이 바뀐 값을 보고 받아쓰기를 연다).
    @State private var dictationRequest = 0
    #else
    @State private var focused = false
    /// The clipboard holds an image or a file (type check only; see ComposerPasteIntake).
    @State private var clipboardHasAttachment = false
    /// 아래로 쓸어 자판을 내리는 동작이 글 칸 안의 넘기기·글 고르기와 섞이지 않게 본다(참조라 바뀌어도 다시 그리지 않는다).
    @State private var swipe = ComposerSwipe()
    #endif

    private var key: String { DraftStore.key(project: store.selectedProjectID, target: target) }
    private var recipient: Member? { target.flatMap { id in store.members.first { $0.id == id } } }
    /// The target is no longer on the roster (closed, or reached through an old link). Never relabel it as the lead:
    /// the request would still carry the old id.
    private var missingTarget: Bool { target != nil && store.hasState && recipient == nil }
    /// The project lead (총괄, or 본사 AI on HQ) receives messages with no explicit target.
    private var leadName: String { store.leadRankName }
    private var recipientName: String { missingTarget ? String(localized: "명부에 없는 대상") : recipientLabel ?? leadName }
    /// 0.3.0 비서 모드의 PM 은 저장된 이름이 '… 총괄'이다. 팀 칸을 없앤 화면에서는 다른 곳과 같이 'PM'이라고 부른다.
    private var recipientLabel: String? { recipient.map { store.roomsHidden ? store.displayName($0) : $0.name } }
    private var viewedFileID: String? {
        switch viewing {
        case .current: FileLinks.viewedFileID(router: router)
        case .file(let id): id
        case .nothing: nil
        }
    }
    /// 0.4.0: 보고 있는 자료로 답을 기다리는 결재와, 이 글을 그 답으로 보내기로 켠 것.
    /// 0.4.0: 세 칸 화면에서는 결재함 칸에 펼쳐 둔 결재도 같다.
    private var viewedDecisions: [Decision] {
        guard contextFile == nil else { return ViewedDecision.open(on: contextFile, decisions: store.decisions) { store.file(id: $0) } }
        return ViewedDecision.open(expanded: expandedDecisionID, decisions: store.decisions).map { [$0] } ?? []
    }
    private var expandedDecisionID: String? { router.panels && viewing == .current ? router.shownDecisionID : nil }
    /// 자료나 결재를 닫으면 켜 둔 답도 풀린다(보이지 않는 결재에 답하지 않는다).
    private var answerPick: DecisionReplies.Pick? {
        store.decisionReplies.picks[key].flatMap { $0.fileID == contextFile?.id && ($0.fileID != nil || $0.id == expandedDecisionID) ? $0 : nil }
    }
    private var answering: Decision? { answerPick.flatMap { pick in viewedDecisions.first { pick.matches($0) } } }
    private var answerBusy: Bool { store.decisionReplies.busy.contains(key) }
    private var answered: Bool { store.decisionReplies.answered.contains(key) }
    private var sending: Bool { store.selectedProjectID.map { store.isSending(projectID: $0, targetMemberID: target) } ?? false }
    private var draftText: String { drafts.text(for: key) }
    private var files: [Attachment] { drafts.files(for: key) }
    private var pendingUploads: [ComposerUpload] { store.composerUploads.pending(for: key, drafts: drafts) }
    private var missingUploads: [DraftUploadFailure] { drafts.uploadFailures(for: key) }
    private var attempt: MessageSubmission? {
        Self.pendingAttempt(in: store, key: key)
    }
    /// 이 입력칸 키의 아직 끝나지 않은 전송 기록. 보내기와 '연결되면 보내기'(AppStore.queueBlockReason)가 같이 본다.
    @MainActor static func pendingAttempt(in store: AppStore, key: String) -> MessageSubmission? {
        store.submissions?.messages(namespace: store.drafts.namespace).first {
            $0.draft.key == key && $0.status != .refused && $0.failureDisposition != .retained
                && $0.failureDisposition != .dismissed && $0.failureDisposition != .restored
                && ($0.status != .accepted || !$0.draftConsumed)
        }
    }
    private var failures: [MessageSubmission] {
        store.submissions?.failureNotices(namespace: drafts.namespace, key: key, drafts: drafts) ?? []
    }
    private var checkingAttempt: Bool {
        attempt?.status == .checking || attempt?.status == .accepted || failures.contains { $0.status == .checking }
    }
    private var editedAttempt: Bool {
        attempt.map {
            let expected = $0.restoredDraft ?? $0.draft
            return expected.revision != drafts.revision(for: key)
        } ?? false
    }
    private var text: Binding<String> {
        let draftKey = key
        let connection = drafts.connectionGeneration
        return Binding(get: { drafts.text(for: draftKey) }, set: {
            guard drafts.connectionGeneration == connection else { return }
            drafts.setText($0, for: draftKey)
        })
    }
    private var canAttach: Bool { ComposerAttachmentUploads.blockedReason(in: store, target: target) == nil && !missingTarget }
    private var canSend: Bool { Self.sendBlockReason(in: store, targetMemberID: target) == nil }

    /// Shared by the button, Return and native-editor regression tests. Read current store state
    /// at submission time rather than relying on an earlier SwiftUI render's enabled state.
    @MainActor static func sendBlockReason(in store: AppStore, targetMemberID: String?) -> String? {
        let drafts = store.drafts
        let key = DraftStore.key(project: store.selectedProjectID, target: targetMemberID)
        guard store.canWrite else { return store.writeBlockedReason ?? String(localized: "최신 상태를 확인한 뒤 보내 주세요.") }
        guard let project = store.selectedProjectID else { return String(localized: "프로젝트를 고른 뒤 보내 주세요.") }
        if store.decisionReplies.busy.contains(key) { return DecisionReplies.busyReason }
        if store.isSending(projectID: project, targetMemberID: targetMemberID) { return String(localized: "앞선 글을 보내는 중입니다. 끝난 뒤 다시 보내 주세요.") }
        let attempt = pendingAttempt(in: store, key: key)
        let failures = store.submissions?.failureNotices(namespace: drafts.namespace, key: key, drafts: drafts) ?? []
        if attempt?.status == .checking || attempt?.status == .accepted || failures.contains(where: { $0.status == .checking }) {
            return String(localized: "접수 확인 중입니다. 결과를 확인한 뒤 다시 보내 주세요.")
        }
        if let attempt, (attempt.restoredDraft ?? attempt.draft).revision != drafts.revision(for: key) {
            return String(localized: "이전 글의 접수 결과를 확인하고 편집한 글 사용을 눌러 주세요.")
        }
        if !store.composerUploads.pending(for: key, drafts: drafts).isEmpty { return String(localized: "첨부를 올리는 중입니다. 끝난 뒤 보내 주세요.") }
        if !drafts.uploadFailures(for: key).isEmpty { return String(localized: "올리지 못한 첨부를 확인하거나 빼고 보내 주세요.") }
        if let error = drafts.persistenceError { return String(localized: "초안을 저장하지 못했습니다: \(error)") }
        if let targetMemberID, !store.members.contains(where: { $0.id == targetMemberID }) { return String(localized: "명부에서 빠진 대상입니다. 보낼 대상을 바꿔 주세요.") }
        // A refused restoration is proven absent. A refreshed runner-down hint must not turn
        // Return into a no-op: the reachable server can give the new send its definitive result.
        let restoredRefusal = store.submissions?.messages(namespace: drafts.namespace).contains {
            $0.draft.key == key && $0.failureDisposition == .restored
                && ($0.status == .refused || $0.status == .notAccepted)
                && $0.restoredDraft.map(drafts.isCurrentGeneration) == true
        } == true
        if !store.uiCanWrite && !restoredRefusal { return store.writeBlockedReason ?? String(localized: "프로젝트의 실행 연결을 확인해 주세요.") }
        if drafts.text(for: key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && drafts.files(for: key).isEmpty {
            return String(localized: "보낼 글이나 첨부를 넣어 주세요.")
        }
        return nil
    }

    @MainActor @discardableResult static func submit(in store: AppStore, targetMemberID: String?, contextFileID: String? = nil) async -> Bool {
        let key = DraftStore.key(project: store.selectedProjectID, target: targetMemberID)
        store.drafts.commitEditors(for: key)
        if let reason = sendBlockReason(in: store, targetMemberID: targetMemberID) {
            store.explainMessageSendBlock(reason, targetMemberID: targetMemberID)
            return false
        }
        let snapshot = store.drafts.snapshot(for: key)
        return await store.sendMessage(text: snapshot.text, targetMemberID: targetMemberID,
                                       attachmentIDs: snapshot.attachments.map(\.id), contextFileID: contextFileID)
    }

    /// Web placeholders: the receiving project (0.2.7 D5-10) and who gets it. Drawn by `ComposerPlaceholderText`.
    private var placeholder: (project: String?, text: String) {
        if answering != nil { return (nil, String(localized: "결재에 답할 내용")) }
        if docked, contextFile != nil, !missingTarget, store.isSecretaryThread(target) {
            return (nil, String(localized: "이 자료에 대해 \(SecretaryCharacter.name)에게 말하기"))
        }
        return Self.placeholder(missingTarget: missingTarget, hq: store.projectIsHq == true, secretaryThread: store.isSecretaryThread(target),
                         recipientName: recipientLabel, namesLead: namesLead, leadName: leadName,
                         // 세 칸 화면은 왼쪽에서 고른 프로젝트가 늘 보인다.
                         projectName: deskBar ? nil : projectName)
    }

    /// 안내 글 규칙(화면 없이 시험한다).
    /// 0.3.1: 비서 모드의 비서 칸은 받는 이가 비서다. '지시나 질문'은 받는 이를 말하지 않고(iPhone 은 받는 이 칩도 없다) 실행자에게
    /// 하는 말투라, 비서와 나누는 대화로 쓴다(검토 app-ui-8). 팀장을 고른 칸·팀 소식 칸·모드 꺼진 프로젝트는 그대로다.
    static func placeholder(missingTarget: Bool, hq: Bool, secretaryThread: Bool, recipientName: String?, namesLead: Bool, leadName: String,
                            projectName: String?) -> (project: String?, text: String) {
        if missingTarget { return (nil, String(localized: "명부에 없는 대상에게는 보낼 수 없습니다")) }
        if hq {
            // 0.4.0: iPhone 의 본사는 비서와 나누는 대화다.
            return (nil, secretaryThread ? String(localized: "새 프로젝트나 다른 일을 말해 주세요") : String(localized: "본사 AI에게 — 새 프로젝트 만들기 등"))
        }
        // 0.3.4: iPhone 은 바로 위 제목 줄에 프로젝트 이름이 늘 보인다(긴 이름이 안내 글을 밀어내지 않게 뺀다).
        if secretaryThread { return (isMac ? projectName : nil, String(localized: "\(SecretaryCharacter.name)에게 말하기")) }
        let base = recipientName.map { String(localized: "\($0)에게 직접 지시") }
            ?? (namesLead ? String(localized: "\(leadName)에게 지시나 질문") : String(localized: "지시나 질문"))
        return (projectName, base)
    }

    /// 0.2.7(D5-10): 이 입력칸이 보내는 프로젝트. 다른 프로젝트 칸에 쓰는 실수를 막으려고 빈 입력칸과 Mac 의 보내기 안내에 밝힌다. 본사는 없다.
    private var projectName: String? {
        guard store.projectIsHq == false, let name = store.projectName, !name.isEmpty else { return nil }
        return name
    }

    private var blockedReason: (text: String, tone: Tone)? {
        guard !canSend, let reason = store.writeBlockedReason else { return nil }
        return (friendlyError(reason), .attention)
    }

    @State private var omittedContextFileID: String?
    private var contextFile: FileDoc? {
        guard let id = viewedFileID, id != omittedContextFileID else { return nil }
        return store.file(id: id).flatMap { $0.projectId == store.selectedProjectID ? $0 : nil }
    }

    /// 메신저 모양의 대화에서는 보낸 말풍선이 바로 보인다. 같은 말을 입력창에 또 적느라 창이 커졌다 줄지 않는다.
    /// 팀장에게 직접 보낸 글은 그 대화에 나오지 않으므로 Mac 에서는 안내를 남긴다.
    private var shownSentTo: String? {
        slim && onOpenChat == nil && (!isMac || acceptedMessage.map { store.isSecretaryThread($0.targetMemberID) } ?? true) ? nil : sentTo
    }

    private var contextFileShown: Bool { contextFile != nil && (!docked || focused || hasDraftContent) }

    private var hasMetaRow: Bool {
        contextFileShown || answered || targetPickerShown || fixedRecipientShown || !files.isEmpty || !pendingUploads.isEmpty || dropTargeted || shownSentTo != nil
            || quietBlock != nil || (isMac && focused && !deskBar) || !missingUploads.isEmpty
    }

    private var hasDraftContent: Bool {
        !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty || !pendingUploads.isEmpty
    }

    /// The placeholder names the recipient only while the field is empty: once there is a draft the chip stays,
    /// focused or not, so a draft left on 홈 never hides who it goes to.
    /// 0.4.0: 세 칸 화면은 아잉이에게 쓸 때 안내 글이 받는 이를 말한다. 다른 사람에게 쓸 때만 누구에게 가는지 단추로 보인다.
    private var targetPickerShown: Bool { deskBar ? !store.isSecretaryThread(target) : showsTargetPicker || (targetPickerOnFocus && (focused || hasDraftContent)) }

    /// A dock whose recipient the screen fixes (a worker's page on 팀) has no chip to show; it names the recipient
    /// in words once a draft hides the placeholder.
    private var fixedRecipientShown: Bool { namesLead && !targetPickerShown && hasDraftContent && answering == nil }

    /// Why sending is off (sample, offline, runner connection), shown quietly beside the target chip. Errors and a
    /// removed target take their own line instead.
    private var quietBlock: (text: String, tone: Tone)? {
        queueHint ?? blockedReason
    }

    // MARK: F1 연결되면 보내기

    /// 지금 보낼 수 없는 까닭이 '서버에 연결되지 않음'이거나 '앞 글의 결과를 확인하는 중'뿐이다. 보내기가 '연결되면(확인되면) 보내기'로 바뀐다.
    private var queueMode: Bool { !canSend && (store.waitsForConnection || store.waitsForReceipt(targetMemberID: target)) }
    private var queueTitle: String { store.waitsForConnection ? String(localized: "연결되면 보내기") : String(localized: "확인되면 보내기") }
    private var canQueue: Bool { queueMode && store.queueBlockReason(targetMemberID: target) == nil }
    /// 연결을 기다리는 동안 대상 옆의 조용한 안내. 첨부처럼 대기열에 둘 수 없는 글이면 그 까닭을 말한다.
    private var queueHint: (text: String, tone: Tone)? {
        guard queueMode else { return nil }
        if !store.waitsForConnection {
            // 앞 글의 결과만 기다린다. 다음 글을 쓰기 시작했을 때만 말한다.
            guard hasDraftContent, answering == nil else { return nil }
            if let reason = store.queueBlockReason(targetMemberID: target) { return (reason, .attention) }
            return (String(localized: "앞 글을 확인하는 중 · 보내면 확인된 뒤 차례로 보냅니다"), .dim)
        }
        if answering != nil { return (String(localized: "결재 답은 연결된 뒤에 보낼 수 있습니다"), .dim) }
        if hasDraftContent, let reason = store.queueBlockReason(targetMemberID: target) { return (reason, .attention) }
        if store.connectionStatus == .connected, store.isCheckingConnection, !store.showsOffline {
            return (String(localized: "연결을 확인하는 중 · 보내면 연결된 뒤 보냅니다"), .dim)
        }
        // iPhone 은 앱이 뒤에 있는 동안에는 보내지 못한다. 폰을 넣어 두면 나가는 줄 알지 않게 말한다.
        return (isMac ? String(localized: "연결되지 않음 · 보내면 연결된 뒤 보냅니다")
                : String(localized: "연결되지 않음 · 맡아 두었다가 앱이 열려 있을 때 보냅니다"), .dim)
    }
    /// 이 프로젝트의 연결되면 보낼 글. 멈췄으면 확인이 필요하다고만 짧게(까닭은 목록에서).
    private var outboxLine: (text: String, paused: Bool)? {
        let count = store.queuedMessages.count
        // 보관했거나 지운 프로젝트에 둔 글만 남았으면 그것을 확인하고 지울 길을 연다(4차 리뷰 data-5).
        if count == 0 {
            let orphans = store.orphanQueuedMessages.count
            if orphans > 0 { return (String(localized: "보낼 곳이 없는 글 \(orphans)개 · 확인이 필요합니다"), true) }
            // V: 다른 서버에 보내려던 글만 남았다. 이 서버로는 보내지 않는다. '보기'에서 읽고 복사하거나 지운다.
            let elsewhere = store.otherServerQueuedMessages.count
            if elsewhere > 0 { return (String(localized: "다른 서버에 보내려던 글 \(elsewhere)개 · 이 서버로는 보내지 않습니다"), false) }
        }
        guard count > 0 else { return nil }
        if store.outboxPausedReason != nil { return (String(localized: "보내기를 멈춘 글 \(count)개 · 확인이 필요합니다"), true) }
        // V: 쓴 지 하루가 넘은 글은 저절로 보내지 않는다. 대표가 목록에서 보내기·고치기·지우기를 고른다.
        let stale = store.queuedNeedingReview.count
        if stale > 0 { return (String(localized: "하루가 지난 글 \(stale)개 · 확인이 필요합니다"), true) }
        if store.outboxFlushing { return (String(localized: "연결되면 보낼 글 \(count)개 · 보내는 중"), false) }
        if store.canWrite { return (String(localized: "보낼 글 \(count)개 · 앞 글을 확인한 뒤 순서대로 보냅니다"), false) }
        return (isMac ? String(localized: "연결되면 보낼 글 \(count)개 · 연결되면 순서대로 보냅니다")
                : String(localized: "연결되면 보낼 글 \(count)개 · 앱을 열어 두면 순서대로 보냅니다"), false)
    }

    var body: some View {
        if store.isArchive || store.projectArchived == true {
            Text("보관한 대화 · 읽기 전용").font(CEFont.meta).foregroundStyle(CE.ink3)
        } else {
            panel
        }
    }

    /// 0.3.4: 비서 대화의 입력줄(단순한 메신저 모양). 알약 하나 안에 왼쪽 +, 가운데 글, 오른쪽 둥근 보내기가 있다. 안내·첨부 줄은 입력칸 안 위쪽에 붙는다.
    /// 0.4.0: Mac 의 세 칸 화면도 같다. 다른 칸과 Mac 의 옛 화면은 지금 그대로다.
    private var slim: Bool { Self.slim(in: store, target: target) }
    @MainActor static func slim(in store: AppStore, target: String?) -> Bool { (!isMac || store.panelDesk) && store.isSecretaryThread(target) }
    /// Mac 세 칸 화면의 입력칸. 팀장에게 직접 쓸 때도 모양은 같고, 받는 이 단추가 더 보인다.
    private var deskBar: Bool { isMac && store.panelDesk }
    /// 입력줄의 높이(누를 자리와 같다).
    private let rowHeight: CGFloat = 44

    @ViewBuilder private var surface: some View {
        #if os(iOS)
        if slim { slimSurface } else { panelSurface }
        #else
        if deskBar { deskSurface } else { panelSurface }
        #endif
    }

    #if os(macOS)
    /// 0.4.0: 한 줄 입력칸. 바탕은 불투명해 뒤 글이 비치지 않고, 커서가 있으면 선만 조금 밝아진다. 글을 치는 동안의 늘어남에는 움직임이 없다.
    private var deskSurface: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(27), style: .continuous)
        return VStack(alignment: .leading, spacing: 0) {
            if hasMetaRow { metaRow }
            itemReplyRow
            viewedDecisionRow
            noticeLine
            inputRow
        }
        .padding(5)
        .background {
            if CE.macClean {
                MacRaisedSurface(shape: shape, fill: CE.composerFill, focused: focused)
            } else {
                shape.fill(CE.plateSolid).shadow(color: CE.shadow.opacity(CE.style.dark ? 0.35 : 0.1), radius: 10, y: 4)
            }
        }
        .overlay {
            if dropTargeted {
                shape.strokeBorder(CE.accent, style: StrokeStyle(lineWidth: 2, dash: [6, 4])).allowsHitTesting(false)
            } else if !CE.macClean {
                shape.strokeBorder(contrast == .increased || reduceTransparency ? CE.lineStrong : CE.wash.opacity(focused ? 0.18 : 0.1), lineWidth: focused && contrast == .increased ? 2 : 1)
                    .animation(CEMotion.use(CEMotion.fade, reduce: reduceMotion), value: focused)
                    .allowsHitTesting(false)
            }
        }
    }
    #endif

    #if os(iOS)
    private var slimSurface: some View {
        let shape = RoundedRectangle(cornerRadius: 23, style: .continuous)
        return VStack(alignment: .leading, spacing: 0) {
            if hasMetaRow { metaRow.padding(.horizontal, 8).padding(.top, 8) }
            itemReplyRow.padding(.horizontal, 8).padding(.top, hasMetaRow ? 0 : 6)
            viewedDecisionRow.padding(.horizontal, 8)
            noticeLine.padding(.horizontal, 8)
            HStack(alignment: .bottom, spacing: 0) {
                attachmentButton
                pasteButton
                editor
                sendButton
            }
            .padding(1)
        }
        .contentShape(shape)
        .onTapGesture { if !focused { focused = true } }
        .liquidGlass(shape)
        // 유리 뒤로 지나가는 목록의 글이 안내 글과 겹쳐 읽히지 않게 바탕색을 깐다(위쪽 상태 알약과 같은 진하기).
        .background(CE.bg.opacity(0.82), in: shape)
        .overlay { if dropTargeted { shape.strokeBorder(CE.accent, style: StrokeStyle(lineWidth: 2, dash: [6, 4])) } }
    }
    #endif

    private var panelSurface: some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(20), style: .continuous)
        // web .cmp__panel: meta row, error line and input row stack with no gap of their own.
        return VStack(alignment: .leading, spacing: 0) {
            if hasMetaRow { metaRow }
            itemReplyRow
            viewedDecisionRow
            noticeLine
            inputRow
        }
        .padding(6)
        .glassPanel(shape)
        .overlay {
            // Focus belongs to the whole panel (web): violet outline; a dashed one while a file is dragged over it.
            if dropTargeted {
                shape.strokeBorder(CE.accent, style: StrokeStyle(lineWidth: 2, dash: [6, 4]))
            } else if focused {
                shape.strokeBorder(CE.violet.opacity(0.85), lineWidth: 1.5)
            }
        }
        .animation(.easeOut(duration: 0.12), value: focused)
    }

    private var panel: some View {
        surface
        .task(id: checkingAttempt || editedAttempt) {
            slowCheck = false
            guard checkingAttempt || editedAttempt else { return }
            try? await Task.sleep(for: .milliseconds(1500))
            if !Task.isCancelled { slowCheck = true }
        }
        #if os(iOS)
        // A downward swipe anywhere on the panel (also over the text field) puts the composer away: the keyboard goes
        // down. Simultaneous, so typing, selecting and tapping keep working.
        // 다만 글 칸 안을 넘기거나 글을 고르는 끌기는 자판을 내리지 않는다(ComposerSwipe).
        .simultaneousGesture(DragGesture(minimumDistance: 12, coordinateSpace: .global).onChanged { value in
            swipe.changed(from: value.startLocation)
        }.onEnded { value in
            guard swipe.ended(from: value.startLocation, translation: value.translation) else { return }
            focused = false
            onSwipeDown?()
        })
        #endif
        #if os(iOS)
        .dropDestination(for: URL.self) { urls, _ in
            let local = urls.filter(\.isFileURL)
            guard !local.isEmpty, let context = uploadContext() else { return false }
            store.composerUploads.upload(local, context: context, store: store)
            return true
        } isTargeted: { dropTargeted = $0 && canAttach }
        #endif
        .fileImporter(isPresented: $importing, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            switch result {
            case .success(let urls):
                if let context = importContext { store.composerUploads.upload(urls, context: context, store: store) }
                else if !urls.isEmpty { recordUploadError(String(localized: "파일을 받을 초안을 확인하지 못했습니다")) }
            case .failure(let error): recordUploadError(friendlyLoadError(error, what: "첨부", verb: "받지"), context: importContext)
            }
        }
        // F1: 연결되면 보낼 글(고치기·지우기·이어서 보내기).
        .sheet(isPresented: $showOutbox) { OutboxSheet() }
        #if DEBUG
        // 화면 견본(V): `--last-seen-preview --outbox-preview --screen chat --open-outbox` 는 대기열 화면을 바로 연다.
        .task { if LaunchOptions.arguments.contains("--open-outbox"), store.lastSeen != nil { showOutbox = true } }
        #endif
        #if os(iOS)
        .photosPicker(isPresented: $choosingPhotos, selection: $photoSelection, maxSelectionCount: 10,
                      selectionBehavior: .ordered, matching: .any(of: [.images, .videos]),
                      preferredItemEncoding: .current)
        .onChange(of: photoSelection) { _, items in
            guard !items.isEmpty else { return }
            photoSelection = []
            guard let context = photoContext else { recordUploadError(String(localized: "사진을 받을 초안을 확인하지 못했습니다")); return }
            loadPhotos(items, context: context)
        }
        .fullScreenCover(isPresented: $takingPhoto) {
            ComposerCameraPicker { result in
                takingPhoto = false
                guard let result, let context = cameraContext else { return }
                loadCameraPhoto(result, context: context)
            }
            .ignoresSafeArea()
        }
        .closesForNotification { importing = false; choosingPhotos = false; takingPhoto = false; showTargets = false }
        #endif
        #if os(iOS)
        .onAppear { clipboardHasAttachment = ComposerPasteIntake.clipboardHasAttachment }
        .onReceive(NotificationCenter.default.publisher(for: UIPasteboard.changedNotification)) { _ in
            withAnimation(.easeOut(duration: 0.15)) { clipboardHasAttachment = ComposerPasteIntake.clipboardHasAttachment }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            clipboardHasAttachment = ComposerPasteIntake.clipboardHasAttachment
        }
        #endif
        .onAppear {
            if autoFocus { focusSoon() }
            #if os(macOS)
            installAttachmentReceiver()
            #endif
        }
        #if os(macOS)
        .onDisappear { attachmentIntake.remove(owner: attachmentReceiverID) }
        .onChange(of: key) { _, _ in installAttachmentReceiver() }
        .onChange(of: drafts.connectionGeneration) { _, _ in installAttachmentReceiver() }
        .onChange(of: covered) { _, _ in installAttachmentReceiver() }
        .onChange(of: expandedDecisionID) { _, now in
            // 다른 결재를 펼치거나 접으면 켜 둔 답도 꺼진다. 다시 펼쳐도 꺼진 채로 시작한다.
            if let pick = store.decisionReplies.picks[key], pick.fileID == nil, pick.id != now, !answerBusy { store.decisionReplies.picks[key] = nil }
        }
        #endif
        .onChange(of: docked ? router.dockFocus : router.focusComposer) { _, _ in if respondsToFocusRequests { focusSoon() } }
        .onChange(of: key) { _, _ in if keepsSentHint { keepsSentHint = false } else { sentTo = nil } }
        .onChange(of: store.selectedProjectID) { _, _ in showTargets = false; omittedContextFileID = nil }
        .onChange(of: viewedFileID) { _, _ in omittedContextFileID = nil }
        .onChange(of: drafts.connectionGeneration) { _, _ in sentTo = nil }
        .onChange(of: draftText) { old, new in
            if new.count > old.count { sentTo = nil; store.decisionReplies.answered.remove(key) }
        }
        .onChange(of: canSend) { _, ready in
            if ready { store.clearBlockedSendNotice(targetMemberID: target) }
        }
    }

    // MARK: Meta row

    /// 0.4.0: 보고 있는 자료에 답을 기다리는 결재가 있을 때만 보인다. 켜지 않고 보내면 지금처럼 대화다.
    @ViewBuilder private var viewedDecisionRow: some View {
        let open = viewedDecisions
        if !open.isEmpty {
            let picked = answering
            // 끄는 것은 연결이 끊겨도 된다.
            ViewedDecisionToggle(decisions: open, picked: picked, locked: answerBusy || (picked == nil && !store.canWrite)) { decision in
                store.decisionReplies.errors[key] = nil
                store.decisionReplies.picks[key] = decision.map { DecisionReplies.Pick($0, fileID: contextFile?.id) }
                if decision != nil {
                    // 0.5.1: 무엇에 대한 말인지는 마지막에 고른 것 하나다(ChatReply.pick 과 같다).
                    drafts.setReply(nil, for: key); store.itemReplies.marks[key] = nil
                    focusSoon()
                }
            }
        }
        // 결재가 그 사이 닫혀 위 줄이 사라져도 까닭은 남는다.
        if let error = store.decisionReplies.errors[key] { ErrorLine(text: error).padding(.horizontal, 8).padding(.vertical, 6) }
    }

    /// 0.5.0: '이 항목으로 대화'로 고른 항목, 0.5.1: 답장할 글. 결재 답으로 보내는 동안에는 붙이지 않으므로 보이지 않는다.
    @ViewBuilder private var itemReplyRow: some View {
        if answering == nil {
            if let reply = ChatReply.shown(in: store, key: key) {
                ChatReplyBand(reply: reply) {
                    withAnimation(CEMotion.use(CEMotion.fade, reduce: reduceMotion)) { drafts.setReply(nil, for: key) }
                }
                .transition(.opacity)
            } else if let mark = store.itemReplies.marks[key] {
                ItemReplyRow(mark: mark) { store.itemReplies.marks[key] = nil }
            }
        }
    }

    private var metaRow: some View {
        HStack(spacing: 6) {
            if targetPickerShown {
                targetChip
                // 팀 칸을 없앤 화면에서 직접 쓰는 중: 아잉이에게 보내기로 되돌린다.
                if deskBar, store.roomsHidden {
                    Button { target = nil; focusSoon() } label: { Image(systemName: "xmark").font(.ceSystem(size: 10, weight: .bold)) }
                        .buttonStyle(ChipRemoveStyle())
                        .help(String(localized: "\(SecretaryCharacter.name)에게 보내기로 바꾸기"))
                        .accessibilityLabel(String(localized: "\(SecretaryCharacter.name)에게 보내기로 바꾸기"))
                }
            }
            if let contextFile, contextFileShown { ViewedFileContextChip(file: contextFile) { omittedContextFileID = contextFile.id; store.decisionReplies.picks[key] = nil } }
            if fixedRecipientShown {
                Text("\(recipientName)에게").font(hintFont.weight(.semibold)).foregroundStyle(CE.ink2)
                    .lineLimit(1).padding(.leading, 6)
                    .accessibilityLabel("보낼 대상: \(recipientName)")
            }
            if !files.isEmpty || !pendingUploads.isEmpty || !missingUploads.isEmpty {
                // Many attachments scroll inside the row instead of growing the panel.
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) { DraftAttachmentChips(key: key) }
                }
                .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            }
            if let block = quietBlock {
                HStack(spacing: 5) {
                    Image(systemName: queueMode ? "clock" : "wifi.exclamationmark").font(.ceSystem(size: 10.5, weight: .semibold))
                    UnfoldingText(block.text, limit: 1)
                }
                .font(hintFont).foregroundStyle(block.tone.color)
                .padding(.leading, 4)
                .help(block.text)
                .accessibilityElement(children: .combine)
            } else if dropTargeted {
                Text("놓으면 첨부됩니다").font(hintFont).foregroundStyle(CE.ink2).lineLimit(1).layoutPriority(1)
            } else if answered {
                Label("결재에 답했습니다", systemImage: "checkmark").font(hintFont).foregroundStyle(CE.ink2).lineLimit(1).layoutPriority(1)
            } else if let shownSentTo {
                sentHint(shownSentTo).layoutPriority(1)
            }
            if files.isEmpty && pendingUploads.isEmpty { Spacer(minLength: 0) }
            #if os(macOS)
            if focused && !deskBar && quietBlock == nil && sentTo == nil {
                let keys = String(localized: "↩ 보내기 · ⇧↩ 줄바꿈")
                Text(projectName.map { String(localized: "composer.project_prefix", defaultValue: "\($0) · \(keys)") } ?? keys)
                    .font(hintFont).foregroundStyle(CE.ink3).lineLimit(1).truncationMode(.head)
            }
            #endif
        }
        // web .cmp__meta: padding 2 4, so chips sit 10pt in from the panel edge in a 32pt row.
        .padding(.horizontal, 4).padding(.vertical, 2)
        .frame(minHeight: 32)
    }

    /// web .cmp__hint: 12.5px.
    private var hintFont: Font { CEFont.meta }

    /// The recipients of the target list (web .cmp-menu): the lead first ("기본"), then every worker with
    /// "@handle · role" and its status.
    private var targetEntries: [ComposerTargetEntry] {
        // 0.3.0 비서 모드: 기본은 비서(이름 '비서', 그 상태). PM 은 팀 소식 칸에서만 고른다(비상구).
        let lead = store.frontMember
        let workers = store.members.filter { $0.kind == "worker" }
        // 팀 칸을 없앤 화면에는 PM 의 칸이 없어 여기서도 고른다('PM에게 직접 말하기').
        let pm = store.roomsHidden ? store.members.first { store.isSecretaryPM($0) } : nil
        return [ComposerTargetEntry(memberID: nil, name: leadName, sub: String(localized: "기본"), status: lead.map(MemberStatusInfo.presented))]
            + [pm].compactMap { $0 }.map { ComposerTargetEntry(memberID: $0.id, name: store.displayName($0), sub: SecretaryText.pmDirect, status: MemberStatusInfo.presented($0)) }
            + workers.map { member in
                let sub = [member.handle.isEmpty ? nil : "@\(member.handle)", member.role.isEmpty ? nil : member.role]
                    .compactMap { $0 }.joined(separator: " · ")
                return ComposerTargetEntry(memberID: member.id, name: member.name, sub: sub, status: MemberStatusInfo.presented(member))
            }
    }

    /// Web target chip: "총괄"/"본사 AI" quiet; a worker is "@이름" in white on violet. Mac opens the web's recipient
    /// list (name, @handle · role, status); iPhone keeps the system menu with the same lines.
    @ViewBuilder private var targetChip: some View {
        let direct = recipient != nil && !missingTarget
        let label = missingTarget ? String(localized: "명부에 없는 대상") : recipientLabel.map { "@\($0)" } ?? leadName
        #if os(macOS)
        Button { showTargets.toggle() } label: {
            HStack(spacing: 5) {
                if missingTarget { StatusDot(tone: .danger, size: 6) }
                Text(label).font(CEFont.meta.weight(.semibold)).lineLimit(1)
                Image(systemName: "chevron.down").font(.ceSystem(size: 8.5, weight: .bold))
            }
        }
        .buttonStyle(TargetChipStyle(direct: direct, missing: missingTarget))
        .fixedSize()
        .popover(isPresented: $showTargets, arrowEdge: .top) {
            ComposerTargetMenu(entries: targetEntries, current: missingTarget ? nil : target) { picked in
                target = picked
                showTargets = false
                focusSoon()
            }
        }
        .help("보낼 대상 바꾸기")
        .accessibilityLabel("보낼 대상: \(recipientName). 눌러서 바꾸기")
        #else
        Menu {
            ForEach(Array(targetEntries.enumerated()), id: \.element.id) { position, entry in
                if position == 1 { Divider() }
                Button { target = entry.memberID } label: {
                    Label {
                        Text(entry.name)
                        Text(([entry.sub.isEmpty ? nil : entry.sub] + [entry.status?.label]).compactMap { $0 }.joined(separator: " · "))
                    } icon: {
                        if !missingTarget && target == entry.memberID { Image(systemName: "checkmark") }
                    }
                }
            }
        } label: {
            HStack(spacing: 5) {
                if missingTarget { StatusDot(tone: .danger, size: 6) }
                Text(label).font(CEFont.meta.weight(.semibold)).lineLimit(1)
                Image(systemName: "chevron.down").font(.ceSystem(size: 8.5, weight: .bold))
            }
            .foregroundStyle(direct ? CE.onSelection : missingTarget ? CE.danger : CE.ink2)
            .padding(.horizontal, 10).frame(minHeight: 28)
            .background(direct ? CE.violet.opacity(0.42) : CE.wash.opacity(0.08), in: CECapsule())
            .overlay { CECapsule().strokeBorder(direct ? CE.violet.opacity(0.95) : missingTarget ? CE.danger.opacity(0.6) : CE.wash.opacity(0.1)) }
            .frame(maxWidth: 220)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help("보낼 대상 바꾸기")
        .accessibilityLabel("보낼 대상: \(recipientName). 눌러서 바꾸기")
        #endif
    }

    /// "{대상}에게 보냈습니다 · 대화에서 보기". Sent = the server accepted it; whether the CLI received it is the
    /// delivery state in 대화 (전달 대기 · 받음), never claimed here.
    private func sentHint(_ name: String) -> some View {
        HStack(spacing: 4) {
            Text("\(name)에게 보냈습니다").lineLimit(1).truncationMode(.middle)
            // 직접 보낸 말은 비서 대화에 보이지 않는다: 그 글을 한 장으로 연다.
            let direct = store.roomsHidden && acceptedMessage?.targetMemberID != nil
            if onOpenChat != nil || direct, let acceptedMessage {
                Text("·").foregroundStyle(CE.ink3)
                Button {
                    acceptedMessage.open(in: router)
                } label: {
                    Text(direct ? String(localized: "보낸 글 보기") : String(localized: "대화에서 보기")).underline().foregroundStyle(CE.accent)
                        .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .fixedSize()
            }
        }
        .font(hintFont).foregroundStyle(CE.ink2)
        .help(store.roomsHidden && acceptedMessage?.targetMemberID != nil ? String(localized: "서버가 받았습니다. CLI에 들어갔는지는 보낸 글의 전달 상태로 확인하세요.")
              : String(localized: "서버가 받았습니다. CLI에 들어갔는지는 대화의 전달 상태로 확인하세요."))
        .accessibilityElement(children: .combine)
    }

    // MARK: Notice line

    @ViewBuilder private var noticeLine: some View {
        ForEach(failures) { failure in failureNotice(failure) }
        // 보낼 수 없던 사정을 알린 안내는 사정이 풀리면 더 보이지 않는다.
        if let reason = store.messageSendNotice(targetMemberID: target),
           !(canSend && store.messageSendNoticeEndsWithBlock(targetMemberID: target)) {
            notice(reason, icon: "exclamationmark.circle", color: CE.attention)
        }
        if checkingAttempt && (!slim || slowCheck) {
            notice(String(localized: "접수 확인 중 · 글과 첨부는 보관했습니다"), icon: "clock", color: CE.attention,
                   actionTitle: String(localized: "접수 확인"), action: { Task { await store.confirmReceipts() } })
        } else if let error = drafts.persistenceError {
            notice(friendlyLoadError(APIError(status: 0, message: error), what: "초안", verb: "저장하지"), icon: "exclamationmark.circle", color: CE.danger)
        } else if pendingUploads.isEmpty, let missing = missingUploads.first {
            notice(String(localized: "첨부 \(missingUploads.count)개를 확인하지 못했습니다: \(missing.name): \(friendlyLoadError(APIError(status: 0, message: missing.detail), what: "첨부", verb: "올리지"))"), icon: "exclamationmark.circle", color: CE.danger,
                   actionTitle: String(localized: "빠진 첨부 빼기"), action: {
                       for failure in missingUploads { store.composerUploads.cancel(failure.id, drafts: drafts) }
                       drafts.dismissUploadFailures(for: key)
                   })
        } else if let attempt, editedAttempt, !slim || (slowCheck && !sending) {
            notice(String(localized: "이전 글은 접수되지 않았습니다. 편집한 글과 첨부는 남아 있습니다."), icon: "clock", color: CE.attention,
                   actionTitle: String(localized: "편집한 글 사용"), action: {
                       guard attempt.status == .notAccepted || attempt.status == .prepared else { return }
                       do { try store.submissions?.refuseMessage(id: attempt.id) }
                       catch { store.errorMessage = friendlyLoadError(error, what: "이전 전송", verb: "정리하지") }
                   })
        } else if let intakeNotice = store.composerUploads.notice {
            notice(intakeNotice, icon: "paperclip", color: CE.attention)
        } else if missingTarget {
            notice(String(localized: "명부에서 빠진 대상입니다. 쓰던 글은 그대로 있습니다."), icon: "person.crop.circle.badge.xmark", color: CE.attention,
                   actionTitle: String(localized: "\(leadName)에게 보내기로 바꾸기"), action: { target = nil })
        }
        // F1: 이 프로젝트에 연결되면 보낼 글이 있다. '보기'에서 고치거나 지운다.
        if let outbox = outboxLine {
            notice(outbox.text, icon: "clock", color: outbox.paused ? CE.attention : CE.ink2,
                   actionTitle: String(localized: "보기"), action: { showOutbox = true })
        }
    }

    /// A refused send. Restored into an empty composer: one red line, like the other send errors.
    /// Kept beside newer text: what was not sent, why, and three actions on their own row.
    private func failureNotice(_ failure: MessageSubmission) -> some View {
        let retained = failure.failureDisposition == .retained
        let reason = friendlyError(failure.failureReason ?? String(localized: "서버가 접수하지 않았습니다"))
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: "exclamationmark.circle")
                .font(.ceSystem(size: 11.5, weight: .semibold)).foregroundStyle(CE.danger)
            VStack(alignment: .leading, spacing: 3) {
                if retained {
                    Text("보내지 못한 글 · \(failure.failurePreview)")
                        .fontWeight(.semibold).foregroundStyle(CE.ink)
                        .lineLimit(1).truncationMode(.tail)
                    UnfoldingText(reason, limit: isMac ? 1 : 2).foregroundStyle(CE.ink2)
                    HStack(spacing: 16) {
                        failureAction(String(localized: "다시 보내기"), disabled: !store.canWrite || sending || checkingAttempt || missingTarget) {
                            Task { await store.retryFailedMessage(id: failure.id) }
                        }
                        failureAction(String(localized: "입력칸에 넣기"), disabled: sending || checkingAttempt) {
                            do { try store.submissions?.insertFailedMessage(id: failure.id, drafts: drafts) }
                            catch { store.errorMessage = friendlyLoadError(error, what: "글", verb: "되돌리지") }
                        }
                        failureAction(String(localized: "버리기"), color: CE.ink2, disabled: sending || checkingAttempt) {
                            do { try store.submissions?.dismissMessageFailure(id: failure.id) }
                            catch { store.errorMessage = friendlyLoadError(error, what: "글", verb: "정리하지") }
                        }
                    }
                    .padding(.top, 1)
                } else {
                    UnfoldingText(String(localized: "보내지 못했습니다: \(reason)")
                         + (failure.failureDisposition == .restored ? (reason.hasSuffix(".") ? " " : ". ") + String(localized: "글은 입력칸에 되돌려 두었습니다") : ""),
                                  limit: isMac ? 1 : 3)
                        .foregroundStyle(CE.danger)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(CEFont.secondary)
        .lineSpacing(CELeading.spacing(13, 1.4))
        .padding(.horizontal, 8).padding(.vertical, 4)
        .help(retained ? "\(failure.draft.text)\n\n\(reason)" : failure.failureText)
    }

    /// Same weight and tint as the single action of `notice`; 44pt tall on iPhone.
    private func failureAction(_ title: String, color: Color = CE.accent, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).fontWeight(.semibold).foregroundStyle(color)
                .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1)
    }

    /// One line on Mac (full text in the tooltip): this panel sits in a bar outside any scroll view.
    /// web .cmp__error: padding 4 8, 13px at line-height 1.4.
    private func notice(_ text: String, icon: String, color: Color, actionTitle: String? = nil, action: (() -> Void)? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: icon).font(.ceSystem(size: 11.5, weight: .semibold))
            UnfoldingText(text, limit: isMac ? 1 : 3)
                .lineSpacing(CELeading.spacing(13, 1.4))
                .frame(maxWidth: .infinity, alignment: .leading)
            if let actionTitle, let action {
                Button(action: action) {
                    Text(actionTitle).fontWeight(.semibold).foregroundStyle(CE.accent)
                        .frame(minHeight: isMac ? nil : 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .fixedSize()
            }
        }
        .font(CEFont.secondary)
        .foregroundStyle(color)
        .padding(.horizontal, 8).padding(.vertical, 4)
        .help(text)
        .accessibilityElement(children: .combine)
    }

    // MARK: Input row

    private var inputRow: some View {
        HStack(alignment: .bottom, spacing: 2) {
            attachmentButton
            #if os(iOS)
            pasteButton
            #endif
            editor
            sendButton
        }
    }

    #if os(iOS)
    @ViewBuilder private var pasteButton: some View {
        // Only while the clipboard holds an image or a file: a standing grey paste button beside the paperclip
        // was clutter on every tab. A small round one appears when pasting would attach something.
        if clipboardHasAttachment {
            PasteButton(supportedContentTypes: ComposerPasteIntake.contentTypes) { providers in
                guard let context = uploadContext() else { return }
                ComposerPasteIntake.receive(providers, context: context, store: store)
            }
            .labelStyle(.iconOnly)
            .buttonBorderShape(.circle)
            .tint(CE.violet)
            .controlSize(.small)
            .frame(width: 44, height: 44)
            .disabled(!canAttach)
            .transition(.scale.combined(with: .opacity))
            .accessibilityLabel("복사한 이미지나 파일 붙여넣기")
        }
    }
    #endif

    @ViewBuilder private var editor: some View {
        let draftKey = key
        #if os(macOS)
        MacComposerTextView(text: text, focused: Binding(get: { focused }, set: { focused = $0 }),
                            placeholder: String(localized: "\(recipientName)에게 보낼 글"), intake: attachmentIntake,
                            canReceive: { macAttachmentPolicy.canAccept && attachmentIntake.receive != nil && store.selectedProjectID != nil },
                            receive: { attachmentIntake.accept($0, policy: macAttachmentPolicy) },
                            submit: { Task { await send() } },
                            rejectionReason: { macAttachmentPolicy.reason ?? String(localized: "입력칸을 준비 중이라 첨부하지 못했습니다") },
                            textRevision: { drafts.revision(for: draftKey) }, drafts: drafts, draftKey: draftKey,
                            dictationRequest: dictationRequest)
            .id([drafts.namespace, draftKey])
            .overlay(alignment: .topLeading) {
                if draftText.isEmpty {
                    ComposerPlaceholderText(project: placeholder.project, text: placeholder.text).font(.ceSystem(size: MacComposerTextView.fontSize)).foregroundStyle(CE.ink2)
                        .allowsHitTesting(false)
                }
            }
            .padding(.horizontal, 6).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: rowHeight)
        // 0.3.1(A11): 받아쓰기(시스템). 누르면 이 입력칸에 말로 적는다. 저절로 보내지 않는다. 모든 대화 칸의 입력칸에 있다.
        if MacDictation.available {
            Button { dictationRequest &+= 1 } label: {
                Image(systemName: "mic").font(.ceSystem(size: 16.5)).frame(width: deskBar ? 40 : rowHeight, height: rowHeight)
            }
            .buttonStyle(ComposerGhostStyle())
            .help(String(localized: "받아쓰기 · 말한 글은 입력칸에만 들어가고 저절로 보내지 않습니다"))
            .accessibilityLabel(String(localized: "받아쓰기"))
            .layoutProbe("composer.dictation")
        }
        #else
        IOSComposerTextView(text: text, focused: Binding(get: { focused }, set: { focused = $0 }),
                            placeholder: String(localized: "\(recipientName)에게 보낼 글"),
                            textRevision: { drafts.revision(for: draftKey) }, drafts: drafts, draftKey: draftKey, swipe: swipe)
            .id([drafts.namespace, draftKey])
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { swipe.editorFrame = $0 }
            .overlay(alignment: .topLeading) {
                if draftText.isEmpty {
                    ComposerPlaceholderText(project: placeholder.project, text: placeholder.text).font(CEFont.body).foregroundStyle(CE.ink2).allowsHitTesting(false)
                }
            }
            .padding(.horizontal, 6).padding(.vertical, 11)
            .frame(minHeight: 44)
        #endif
    }

    private var sendButton: some View {
        Button { Task { await send() } } label: {
            Group {
                // iPhone 비서 칸은 보낸 글이 바로 떠서, 오래 걸릴 때만 도는 표시를 보인다.
                if answerBusy || sending && !canQueue && (!slim || slowSend) { ProgressView().controlSize(.small).tint(CE.onAccent) }
                // F1: 연결을 기다리는 동안은 '연결되면 보내기'(시계).
                else { Image(systemName: queueMode ? "clock" : "arrow.up").font(.ceSystem(size: 16, weight: .bold)) }
            }
        }
        .buttonStyle(ComposerSendStyle(active: canSend || (sending && (!slim || slowSend)) || canQueue, slim: slim || deskBar, circle: deskBar ? 36 : 32, area: rowHeight))
        .task(id: sending) {
            slowSend = false
            guard sending else { return }
            try? await Task.sleep(for: .milliseconds(900))
            if !Task.isCancelled { slowSend = true }
        }
        // 누른 순간 가볍게 손에 닿는다(iPhone). 서버의 답을 기다리지 않는다. 결재 답만 닿았을 때 성공, 못 닿으면 오류로 울린다.
        .sensoryFeedback(.impact(weight: .light), trigger: sendTaps)
        .sensoryFeedback(.success, trigger: replyLanded)
        .sensoryFeedback(.error, trigger: replyFailed)
        .disabled(answerBusy || !canSend && (!canQueue || answering != nil))
        .help(queueMode ? (isMac ? "\(queueTitle) (↩)" : queueTitle)
                        : (isMac ? String(localized: "보내기 (↩) · 줄바꿈 ⇧↩") : String(localized: "보내기")))
        .accessibilityLabel(answering != nil ? String(localized: "결재 답으로 보내기") : queueMode ? (store.waitsForConnection ? String(localized: "연결되면 \(recipientName)에게 보내기") : String(localized: "확인되면 \(recipientName)에게 보내기")) : String(localized: "\(recipientName)에게 보내기"))
    }

    // MARK: Actions

    private var attachmentIcon: some View {
        Image(systemName: isMac && !deskBar ? "paperclip" : "plus").font(.ceSystem(size: isMac && !deskBar ? 17 : 19)).frame(width: rowHeight, height: rowHeight)
    }

    @ViewBuilder private var attachmentButton: some View {
        #if os(iOS)
        Menu {
            Button {
                photoContext = uploadContext()
                choosingPhotos = photoContext != nil
            } label: { Label("사진 보관함", systemImage: "photo.on.rectangle") }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button { openCamera() } label: { Label("사진 찍기", systemImage: "camera") }
            }
            Button { importContext = uploadContext(); importing = importContext != nil } label: {
                Label("파일", systemImage: "folder")
            }
        } label: { attachmentIcon }
        .menuStyle(.button)
        .menuOrder(.fixed)
        .menuIndicator(.hidden)
        .buttonStyle(ComposerGhostStyle())
        .disabled(!canAttach)
        .help(VideoTransfer.limitText(in: store))
        .accessibilityLabel("첨부")
        #else
        // 한 줄 입력칸에는 받는 이 단추가 없다. 다른 사람에게 직접 쓰는 길을 + 안에 둔다.
        let entries = deskBar ? targetEntries : []
        if entries.count > 1 {
            Menu {
                Button(VideoTransfer.limitText(in: store), systemImage: "paperclip") { importContext = uploadContext(); importing = importContext != nil }
                    .disabled(!canAttach)
                Menu("보낼 대상 바꾸기") {
                    ForEach(entries) { entry in
                        Toggle(isOn: Binding(get: { !missingTarget && target == entry.memberID }, set: { _ in target = entry.memberID; focusSoon() })) {
                            Text(entry.name)
                            Text([entry.sub.isEmpty ? nil : entry.sub, entry.status?.label].compactMap { $0 }.joined(separator: " · "))
                        }
                    }
                }
            } label: { attachmentIcon }
            .menuStyle(.button).menuIndicator(.hidden)
            .buttonStyle(ComposerGhostStyle())
            .fixedSize()
            .help(VideoTransfer.limitText(in: store))
            .accessibilityLabel("첨부")
        } else {
            Button { importContext = uploadContext(); importing = importContext != nil } label: { attachmentIcon }
                .buttonStyle(ComposerGhostStyle())
                .disabled(!canAttach)
                .help(VideoTransfer.limitText(in: store))
                .accessibilityLabel("첨부")
        }
        #endif
    }

    #if os(iOS)
    private func openCamera() {
        guard let context = uploadContext() else { return }
        Task {
            let allowed = await AVCaptureDevice.requestAccess(for: .video)
            guard allowed else {
                recordUploadError(String(localized: "설정에서 카메라 접근을 허용해 주세요"), context: context)
                return
            }
            guard uploadIsCurrent(context) else { return }
            cameraContext = context
            takingPhoto = true
        }
    }

    private func loadPhotos(_ items: [PhotosPickerItem], context: ComposerUploadContext) {
        store.composerUploads.loadPhotos(items, context: context, store: store)
    }

    private func loadCameraPhoto(_ result: Result<Data, Error>, context: ComposerUploadContext) {
        store.composerUploads.loadCameraPhoto(result, context: context, store: store)
    }

    #endif

    private func recordUploadError(_ detail: String, context: ComposerUploadContext? = nil) {
        store.composerUploads.reportRejection(detail)
    }

    #if os(macOS)
    private var macAttachmentPolicy: MacAttachmentPolicy {
        MacAttachmentPolicy(archived: store.isArchive || store.projectArchived == true,
                            connected: store.connectionStatus == .connected,
                            writable: canAttach && store.selectedProjectID != nil,
                            missingTarget: missingTarget, composerCovered: covered && !store.panelDesk, panelCovers: covered && store.panelDesk)
    }

    private func installAttachmentReceiver() {
        let uploads = store.composerUploads
        attachmentIntake.install(owner: attachmentReceiverID, canReceive: { uploadContext() != nil }, receive: receiveMacAttachments) { detail in
            uploads.reportRejection(detail)
        }
    }

    private func receiveMacAttachments(_ items: [MacAttachmentItem]) -> Bool {
        guard !covered else {
            recordUploadError(store.panelDesk ? DeskText.attachLater : String(localized: "구성원 상세를 닫은 뒤 첨부해 주세요"))
            return false
        }
        guard let context = uploadContext() else { return false }
        return store.composerUploads.receive(items, context: context, store: store)
    }
    #endif

    /// Focus now, and once more after a sheet that asked for it (member detail on Mac) has finished closing.
    private func focusSoon() {
        focused = true
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(400))
            focused = true
        }
    }

    private func send() async {
        drafts.commitEditors(for: key)
        let replies = store.decisionReplies
        if let answering {
            sentTo = nil
            if await store.sendDecisionReply(answering, targetMemberID: target) { replyLanded &+= 1; onSent?() } else { replyFailed &+= 1 }
            return
        }
        // 켜 둔 결재가 그 사이 바뀌었거나 닫혔다. 답으로 쓴 글을 말없이 대화로 보내지 않고 한 번 멈춘다.
        if answerPick != nil {
            replies.picks[key] = nil
            replies.errors[key] = String(localized: "그 사이 결재가 바뀌어 보내지 않았습니다. 다시 보내면 대화로 갑니다.")
            return
        }
        replies.errors[key] = nil
        if canSend || canQueue {
            sendTaps &+= 1
            // 0.5.0: 골라 둔 항목은 글 앞의 인용 한 줄이 된다. 보내지 못해도 쓴 글과 함께 입력칸에 남는다.
            if let mark = store.itemReplies.marks[key] {
                // 0.5.1: 거절된 답장이 입력칸으로 돌아와 둘이 함께 있을 수 있다. 그때는 보이는 답장만 쓴다.
                if ChatReply.shown(in: store, key: key) == nil { drafts.setText(ItemReplyQuote.text(name: mark.name, body: drafts.text(for: key)), for: key) }
                store.itemReplies.marks[key] = nil
            }
        }
        // F1: 연결을 기다리는 동안 보내면 '연결되면 보낼 글'로 둔다(기기에 남긴 뒤에 입력칸을 비운다).
        if queueMode {
            sentTo = nil; acceptedMessage = nil
            let offline = store.waitsForConnection
            if store.queueMessage(targetMemberID: target, contextFileID: contextFile?.id) {
                replies.picks[key] = nil
                outboxAnnounce(offline ? String(localized: "연결되면 \(recipientName)에게 보냅니다") : String(localized: "앞 글을 확인하면 \(recipientName)에게 보냅니다"))
            }
            return
        }
        let snapshot = drafts.snapshot(for: key)
        let connection = drafts.connectionGeneration
        let project = store.selectedProjectID
        let sendingTarget = target
        let name = recipientName
        sentTo = nil
        acceptedMessage = nil
        let ok = await Self.submit(in: store, targetMemberID: sendingTarget, contextFileID: contextFile?.id)
        guard connection == drafts.connectionGeneration, drafts.namespace == snapshot.namespace,
              project == store.selectedProjectID, key == snapshot.key else { return }
        guard ok else { return }
        store.decisionReplies.picks[snapshot.key] = nil
        // The submitted draft was detached before POST. Success leaves the next draft untouched.
        if let accepted = store.submissions?.messages(namespace: snapshot.namespace).first(where: {
            let sentDraft = $0.handoffDraft ?? $0.draft
            return sentDraft.key == snapshot.key && sentDraft.generation == snapshot.generation
                && sentDraft.revision == snapshot.revision && $0.status == .accepted
        }), let project {
            let message = ComposerAcceptedMessage(namespace: snapshot.namespace, projectID: project,
                                                  targetMemberID: sendingTarget, messageID: accepted.id)
            acceptedMessage = message
            NotificationCenter.default.post(name: ComposerAcceptedMessage.notification, object: message)
        }
        let token = UUID()
        sentToken = token
        sentTo = name
        onSent?()
        keepsSentHint = target != sendingTarget
        try? await Task.sleep(for: .seconds(5))
        if sentToken == token { sentTo = nil }
    }

    private func uploadContext() -> ComposerUploadContext? {
        if let reason = ComposerAttachmentUploads.blockedReason(in: store, target: target) {
            recordUploadError(reason)
            return nil
        }
        guard let project = store.selectedProjectID else {
            recordUploadError(String(localized: "프로젝트를 고른 뒤 첨부해 주세요"))
            return nil
        }
        return ComposerUploadContext(projectID: project, targetMemberID: target, token: drafts.uploadToken(for: key))
    }

    private func uploadIsCurrent(_ context: ComposerUploadContext) -> Bool {
        if let reason = context.invalidationReason(in: store) {
            recordUploadError(reason, context: context)
            return false
        }
        return true
    }

}

/// iPhone 입력칸을 아래로 쓸어 자판을 내리는 동작의 판단. 글 칸은 일곱 줄을 넘으면 안에서 넘어간다. 앞부분을 다시 보려고 끌어내리거나 글을 고르는
/// 손잡이를 끄는 것까지 '자판 내리기'로 받으면 커서를 잃는다. 끌기가 시작된 순간에 글 칸이 이미 넘어가 있었거나 고른 글이 있었으면 그 끌기는 글 칸의
/// 것이다(끝날 때의 자리로 보면 맨 위까지 넘긴 끌기를 잘못 닫는다).
@MainActor final class ComposerSwipe {
    /// 글 칸이 화면에서 차지하는 자리(끌기의 시작점과 같은 좌표).
    var editorFrame: CGRect = .zero
    private var scrolled = false
    private var selecting = false
    private var start: CGPoint?
    private var editing = false

    /// 손가락이 글 칸에 닿은 순간의 글 칸.
    func touchedEditor(scrolled: Bool, selecting: Bool) { self.scrolled = scrolled; self.selecting = selecting }

    /// 끌기 하나에 한 번만 정한다(시작점이 바뀌면 새 끌기다).
    func changed(from point: CGPoint) {
        guard start != point else { return }
        start = point
        editing = editorFrame.contains(point) && (scrolled || selecting)
    }

    /// 자판을 내릴 끌기였는가.
    func ended(from point: CGPoint, translation: CGSize) -> Bool {
        changed(from: point)
        defer { start = nil }
        return !editing && translation.height > 28 && translation.height > abs(translation.width) * 1.2
    }
}

#if os(iOS)
/// UIKit owns IME and selection. Only a genuinely different external value moves the caret.
struct IOSComposerTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    let placeholder: String
    let textRevision: () -> Int
    var drafts: DraftStore? = nil
    var draftKey: String? = nil
    var swipe: ComposerSwipe? = nil
    /// The theme on screen when this was made (read in the parent's body): a new theme updates the text colours.
    var themeKey = CE.style.key

    /// Web .cmp__input: 15px text with 22pt lines (4pt extra leading).
    static func attributes(_ font: UIFont?) -> [NSAttributedString.Key: Any] {
        let style = NSMutableParagraphStyle()
        style.lineSpacing = 4
        return [.font: font ?? UIFont.preferredFont(forTextStyle: .subheadline), .foregroundColor: UIColor(CE.ink), .paragraphStyle: style]
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> UITextView {
        let view = Editor()
        view.textChanged = { [weak coordinator = context.coordinator, weak view] in
            guard let view else { return }
            coordinator?.textViewDidChange(view)
        }
        view.backgroundColor = .clear
        // Same size as the placeholder and the former TextField (CEFont.body = .subheadline on iOS).
        view.font = .preferredFont(forTextStyle: .subheadline)
        view.adjustsFontForContentSizeCategory = true
        view.textColor = UIColor(CE.ink)
        view.tintColor = UIColor(CE.accent)
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.typingAttributes = Self.attributes(view.font)
        view.delegate = context.coordinator
        view.swipe = swipe
        context.coordinator.connect(view)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }
    func updateUIView(_ view: UITextView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.connect(view)
        if context.coordinator.themeKey != themeKey {
            context.coordinator.themeKey = themeKey
            view.textColor = UIColor(CE.ink)
            view.tintColor = UIColor(CE.accent)
            view.typingAttributes = Self.attributes(view.font)
        }
        // 쓰는 중인 칸을 잠그면 UIKit 이 그 자리에서 자판을 내린다. 아래에서 내릴 때와 같은 까닭으로 갱신이 끝난 뒤에 잠그거나 푼다.
        let enabled = context.environment.isEnabled
        context.coordinator.locks = !enabled
        if !view.isFirstResponder {
            view.isEditable = enabled
            view.isSelectable = enabled
        } else if view.isEditable != enabled { context.coordinator.matchLock(view) }
        view.accessibilityLabel = placeholder
        context.coordinator.synchronize(view, text: text, revision: textRevision())
        if focused, !view.isFirstResponder {
            DispatchQueue.main.async { [weak view, weak coordinator = context.coordinator] in
                guard coordinator?.parent.focused == true else { return }
                view?.becomeFirstResponder()
            }
        } else if !focused, view.isFirstResponder {
            context.coordinator.lower(view)
        }
    }
    static func dismantleUIView(_ view: UITextView, coordinator: Coordinator) {
        coordinator.parent.drafts?.unregisterEditor(id: coordinator.editorID)
    }
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        let proposedWidth = proposal.width ?? 300
        let width = proposedWidth.isFinite ? max(1, proposedWidth) : 300
        let height = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        return CGSize(width: width, height: min((uiView.font?.lineHeight ?? 22) * 7 + 24, max(22, height)))
    }
    @MainActor final class Coordinator: NSObject, UITextViewDelegate {
        let editorID = UUID()
        var parent: IOSComposerTextView
        /// The theme the editor's colours were last set for (makeUIView sets the first).
        var themeKey = CE.style.key
        /// 칸을 잠가야 한다. 쓰는 중이면 갱신이 끝난 뒤에 그때의 값에 맞춘다(matchLock).
        var locks = false
        /// 자판 내리기가 기다리고 있다. 그 사이 화면이 여러 번 고쳐져도 한 번만 내린다.
        private var lowers = false
        private var lastRevision: Int?
        private var lastObservedText: String?
        init(_ parent: IOSComposerTextView) { self.parent = parent }
        func connect(_ view: UITextView) {
            guard let drafts = parent.drafts, let key = parent.draftKey else { return }
            drafts.registerEditor(id: editorID, key: key, canRestore: { [weak view] in
                guard let view else { return true }
                return view.text.isEmpty && view.markedTextRange == nil && (view as? Editor)?.isHandlingInput != true
            }, commit: { [weak self, weak view] in
                guard let view else { return }
                view.unmarkText()
                self?.textViewDidChange(view)
            }, synchronize: { [weak self, weak view] snapshot in
                guard let view else { return }
                self?.synchronize(view, text: snapshot.text, revision: snapshot.revision)
            }, moveCaretToEnd: { [weak view] in
                guard let view else { return }
                view.selectedRange = NSRange(location: view.text.utf16.count, length: 0)
            })
        }
        func synchronize(_ view: UITextView, text: String, revision: Int) {
            guard view.markedTextRange == nil, (view as? Editor)?.isHandlingInput != true else { return }
            if let lastRevision, revision <= lastRevision { return }
            lastRevision = revision
            lastObservedText = text
            guard !view.text.utf8.elementsEqual(text.utf8) else { return }
            // Plain `text =` drops the paragraph style, so restored drafts would lose the 4pt line spacing.
            let attributes = IOSComposerTextView.attributes(view.font)
            view.attributedText = NSAttributedString(string: text, attributes: attributes)
            view.typingAttributes = attributes
            view.selectedRange = NSRange(location: text.utf16.count, length: 0)
            view.undoManager?.removeAllActions()
        }
        func textViewDidChange(_ view: UITextView) {
            guard (view as? Editor)?.isHandlingInput != true else { return }
            let revision = parent.textRevision()
            if let lastRevision, revision > lastRevision, !parent.text.utf8.elementsEqual(view.text.utf8),
               lastObservedText.map({ parent.text.utf8.elementsEqual($0.utf8) }) != true {
                synchronize(view, text: parent.text, revision: revision)
                return
            }
            if !parent.text.utf8.elementsEqual(view.text.utf8) { parent.text = view.text }
            lastObservedText = view.text
            lastRevision = max(lastRevision ?? 0, parent.textRevision())
        }
        /// 잠긴 채 첫 응답자로 남은 칸도 다시 풀린다. 이미 맞으면 건드리지 않아 갱신마다 되풀이되지 않는다.
        func matchLock(_ view: UITextView) {
            DispatchQueue.main.async { [weak self, weak view] in
                guard let self, let view, view.isEditable == self.locks else { return }
                view.isEditable = !self.locks
                view.isSelectable = !self.locks
            }
        }
        /// 자판을 SwiftUI 의 갱신이 끝난 다음에 내린다(올릴 때와 같다).
        /// 갱신 도중에 첫 응답자를 내려놓으면 UIKit 이 다음 응답자를 찾으며 SwiftUI 에 화면 전체의 초점 자리를 묻고, 그 답을 내려고 고치던 화면을
        /// 안에서 다시 고친다. 영상 자료를 연 채 보낸 뒤 대화로 가다 여기서 앱이 굳었다(12-30 iPhone 기록).
        func lower(_ view: UITextView) {
            guard !lowers else { return }
            lowers = true
            DispatchQueue.main.async { [weak self, weak view] in
                guard let self else { return }
                self.lowers = false
                guard let view, !self.parent.focused, view.isFirstResponder else { return }
                view.resignFirstResponder()
                // 내려놓자마자 SwiftUI 나 UIKit 이 도로 쥐여 주었으면 있는 그대로 적는다. 다음 갱신마다 또 내리려 들면 끝없이 돈다.
                if view.isFirstResponder { self.parent.focused = true }
            }
        }
        func textViewDidBeginEditing(_ view: UITextView) { parent.focused = true }
        func textViewDidEndEditing(_ view: UITextView) { parent.focused = false }
    }
    final class Editor: UITextView {
        var textChanged: (() -> Void)?
        weak var swipe: ComposerSwipe?
        private var inputDepth = 0
        /// 손가락이 닿는 순간 불린다. 끌기가 끝난 뒤의 자리가 아니라 시작할 때의 자리로 판단하려고 여기서 적어 둔다.
        override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
            let inside = super.point(inside: point, with: event)
            if inside { swipe?.touchedEditor(scrolled: contentOffset.y > 1, selecting: selectedRange.length > 0) }
            return inside
        }
        var isHandlingInput: Bool { inputDepth > 0 }
        private func finishInput() {
            inputDepth -= 1
            if inputDepth == 0 { textChanged?() }
        }
        override func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
            inputDepth += 1
            defer { finishInput() }
            super.setMarkedText(markedText, selectedRange: selectedRange)
        }
        override func insertText(_ text: String) {
            inputDepth += 1
            defer { finishInput() }
            super.insertText(text)
        }
        override func unmarkText() {
            inputDepth += 1
            defer { finishInput() }
            super.unmarkText()
        }
    }
}
#endif

/// Web ghost icon button (paperclip, .gbtn--ghost): ink-2 and no fill; ink-1 on white .07 when hovered.
struct ComposerGhostStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { GhostBody(configuration: configuration) }
    private struct GhostBody: View {
        let configuration: ButtonStyleConfiguration
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false
        var body: some View {
            let lit = isEnabled && (hovering || configuration.isPressed)
            configuration.label
                .foregroundStyle(!isEnabled ? CE.ink3.opacity(0.6) : lit ? CE.ink : CE.ink2)
                .background {
                    Circle().fill(CE.wash.opacity(!isEnabled ? 0 : configuration.isPressed ? 0.11 : hovering ? 0.07 : 0))
                }
                .contentShape(Circle())
                .ceHover($hovering)
        }
    }
}

/// Web primary 44pt round send button (.gbtn--primary): violet gradient, a glossy top half, a lilac glow along the
/// bottom, a deep violet shadow and a dark arrow shadow; hover brightens, press shrinks to .97. Nothing to send: the
/// same violet circle at 40%, so it keeps its identity (web :disabled opacity .4).
private struct ComposerSendStyle: ButtonStyle {
    let active: Bool
    var slim = false
    /// 작은 모양의 보이는 원과 누르는 자리.
    var circle: CGFloat = 32
    var area: CGFloat = 44
    func makeBody(configuration: Configuration) -> some View { SendBody(configuration: configuration, active: active, slim: slim, circle: circle, area: area) }
    private struct SendBody: View {
        let configuration: ButtonStyleConfiguration
        let active: Bool
        let slim: Bool
        let circle: CGFloat
        let area: CGFloat
        @Environment(\.accessibilityReduceMotion) private var reduceMotion
        @State private var hovering = false
        /// Mac 에서 동작 줄이기면 크기는 그대로고 색만 바뀐다.
        private var still: Bool { isMac && reduceMotion }
        var body: some View {
            if slim { small } else if CE.isStandard { aurora } else { themed }
        }

        /// 0.3.4: 입력칸 안의 작은 원(iPhone 보이는 32·누르는 자리 44, Mac 34·36). 보낼 글이 있으면 보라로 차오른다. 반짝임·그림자는 없다.
        private var small: some View {
            configuration.label
                .foregroundStyle(active ? CE.onAccent : CE.ink3)
                .scaleEffect(0.9)
                .frame(width: circle, height: circle)
                .background { Circle().fill(active ? AnyShapeStyle(CE.accentFill) : AnyShapeStyle(CE.wash.opacity(hovering ? 0.15 : 0.1))) }
                .brightness(active && hovering && !configuration.isPressed ? (CE.style.dark ? 0.06 : -0.05) : 0)
                .scaleEffect(still ? 1 : configuration.isPressed ? 0.88 : active ? 1 : 0.92)
                .frame(width: area, height: area)
                .contentShape(Rectangle())
                .ceHover($hovering)
                .animation(isMac ? CEMotion.use(CEMotion.press, reduce: reduceMotion) : .spring(duration: 0.3, bounce: 0.35), value: active)
                .animation(isMac ? CEMotion.use(CEMotion.press, reduce: reduceMotion) : .spring(duration: 0.25, bounce: 0.3), value: configuration.isPressed)
        }

        /// Other themes: the accent fill and its text colour, square where the theme squares its controls.
        private var themed: some View {
            let shape = RoundedRectangle(cornerRadius: CE.style.squareCapsules ? CE.style.controlRadius : 22, style: .continuous)
            return configuration.label
                .foregroundStyle(CE.onAccent)
                .frame(width: 44, height: 44)
                .background {
                    shape.fill(CE.accentFill)
                        .shadow(color: CE.shadow.opacity(active && CE.style.elevation == .shadow ? 0.22 : 0), radius: 6, y: 3)
                }
                .brightness(active && hovering && !configuration.isPressed ? (CE.style.dark ? 0.06 : -0.05) : 0)
                .opacity(active ? 1 : 0.4)
                .scaleEffect(configuration.isPressed && !still ? 0.97 : 1)
                .animation(.spring(response: 0.3, dampingFraction: 0.55), value: configuration.isPressed)
                .animation(.linear(duration: 0.16), value: active)
                .contentShape(shape)
                .onHover { hovering = $0 }
        }

        private var aurora: some View {
            configuration.label
                .foregroundStyle(Color.white)
                .shadow(color: Color(red: 28 / 255, green: 8 / 255, blue: 92 / 255).opacity(0.45), radius: 0.5, y: 1)
                .frame(width: 44, height: 44)
                .background {
                    Circle().fill(CE.primaryGradient)
                        .overlay {
                            Circle().fill(LinearGradient(stops: [
                                .init(color: CE.wash.opacity(0.14), location: 0), .init(color: CE.wash.opacity(0.025), location: 0.44),
                                .init(color: .clear, location: 0.52),
                            ], startPoint: .top, endPoint: .bottom))
                        }
                        .overlay {
                            Circle().fill(LinearGradient(colors: [.clear, Color(red: 222 / 255, green: 208 / 255, blue: 1).opacity(0.35)],
                                                         startPoint: .center, endPoint: .bottom))
                        }
                        .overlay { GlassRim(shape: Circle()) }
                        .shadow(color: CE.violet.opacity(active ? 0.6 : 0), radius: 12, y: 8)
                        .shadow(color: Color(red: 16 / 255, green: 6 / 255, blue: 52 / 255).opacity(active ? 0.55 : 0), radius: 3, y: 2)
                }
                .brightness(active && hovering && !configuration.isPressed ? 0.06 : 0)
                .opacity(active ? 1 : 0.4)
                .scaleEffect(configuration.isPressed && !still ? 0.97 : 1)
                .animation(.spring(response: 0.3, dampingFraction: 0.55), value: configuration.isPressed)
                .animation(.linear(duration: 0.16), value: active)
                .contentShape(Circle())
                .onHover { hovering = $0 }
        }
    }
}

/// Web .cmp-chip--target: 28pt capsule. Quiet: ink-2 on white .08, ink-1 on white .13 when hovered. A worker:
/// white on violet .42 with a violet ring. A removed target: danger text and ring.
private struct TargetChipStyle: ButtonStyle {
    let direct: Bool
    let missing: Bool
    func makeBody(configuration: Configuration) -> some View {
        TargetChipBody(configuration: configuration, direct: direct, missing: missing)
    }
    private struct TargetChipBody: View {
        let configuration: ButtonStyleConfiguration
        let direct: Bool
        let missing: Bool
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false
        var body: some View {
            let lit = isEnabled && (hovering || configuration.isPressed)
            configuration.label
                .foregroundStyle(direct ? CE.onSelection : missing ? CE.danger : lit ? CE.ink : CE.ink2)
                .padding(.horizontal, 10).frame(height: 28)
                .background(direct ? CE.violet.opacity(lit ? 0.52 : 0.42) : CE.wash.opacity(lit ? 0.13 : 0.08), in: CECapsule())
                .overlay {
                    // Mac 깔끔은 면만 둔다. 받는 이가 없을 때의 빨간 선은 남긴다.
                    if missing || !CE.macClean { CECapsule().strokeBorder(direct ? CE.violet.opacity(0.95) : missing ? CE.danger.opacity(0.6) : CE.wash.opacity(0.1)) }
                }
                .frame(maxWidth: 220)
                .contentShape(CECapsule())
                .ceHover($hovering)
        }
    }
}

/// Web .cmp-chip__x: a 28pt round × in ink-2; ink-1 on white .10 when hovered.
struct ChipRemoveStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { RemoveBody(configuration: configuration) }
    private struct RemoveBody: View {
        let configuration: ButtonStyleConfiguration
        @State private var hovering = false
        var body: some View {
            let lit = hovering || configuration.isPressed
            configuration.label
                .foregroundStyle(lit ? CE.ink : CE.ink2)
                .frame(width: 28, height: 28)
                .background(CE.wash.opacity(configuration.isPressed ? 0.14 : hovering ? 0.1 : 0), in: Circle())
                .contentShape(Circle())
                .ceHover($hovering)
        }
    }
}

/// One recipient in the composer's target list.
private struct ComposerTargetEntry: Identifiable {
    /// nil = the project lead (총괄 / 본사 AI), the default recipient.
    let memberID: String?
    let name: String
    let sub: String
    /// 표시용 상태(MemberStatusInfo.presented): 서브에이전트만 일하는 팀장은 '서브에이전트 일하는 중'(팀 배지와 같은 말)이다.
    let status: MemberStatusInfo?
    var id: String { memberID ?? "lead" }
}

#if os(macOS)
/// Web .cmp-menu: a dark list (rgb 18 14 38 / .98, padding 6) of 48pt rows, radius 12: name 14.5/600, "@handle ·
/// role" 12.5 ink-2, status dot and label on the right; the hovered or keyboard row is violet .3. ↑↓ move,
/// Return/Tab pick, Esc closes. Scrolls past 292pt.
private struct ComposerTargetMenu: View {
    let entries: [ComposerTargetEntry]
    let current: String?
    let onPick: (String?) -> Void
    @State private var active = 0
    @FocusState private var focused: Bool

    private static let rowHeight: CGFloat = 48
    private static let maxHeight: CGFloat = 292

    var body: some View {
        let height = CGFloat(entries.count) * Self.rowHeight + 12
        // 0.2.7: 웹과 같은 340 이 기본이고, 상태 글('서브에이전트 일하는 중' 등)에 밀려 '@handle · 역할' 줄이 잘리면 다 들어가는
        // 너비까지(520) 넓힌다. 다 들어가는 목록은 전과 같은 340 이다.
        ClampedWidthLayout(minWidth: 340, maxWidth: 520) {
            if height > Self.maxHeight {
                ScrollViewReader { reader in
                    ScrollView { list }
                        .frame(height: Self.maxHeight)
                        .onChange(of: active) { _, row in reader.scrollTo(row) }
                }
            } else {
                list
            }
        }
        .background(CE.isStandard ? Color(red: 18 / 255, green: 14 / 255, blue: 38 / 255).opacity(0.98) : CE.surface)
        .focusable()
        .focused($focused)
        .focusEffectDisabled()
        .onKeyPress(.upArrow) { move(-1); return .handled }
        .onKeyPress(.downArrow) { move(1); return .handled }
        .onKeyPress(.return) { pick(active); return .handled }
        .onKeyPress(.tab) { pick(active); return .handled }
        .onAppear {
            active = entries.firstIndex { $0.memberID == current } ?? 0
            focused = true
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("보낼 대상")
    }

    private var list: some View {
        VStack(spacing: 0) {
            ForEach(Array(entries.enumerated()), id: \.element.id) { position, entry in row(entry, position: position).id(position) }
        }
        .padding(6)
    }

    private func row(_ entry: ComposerTargetEntry, position: Int) -> some View {
        let shape = RoundedRectangle(cornerRadius: CERadius.r(12), style: .continuous)
        let selected = entry.memberID == current
        let info = entry.status
        return Button { onPick(entry.memberID) } label: {
            HStack(spacing: 12) {
                // web: name and sub at line-height 1.3, 1px apart.
                VStack(alignment: .leading, spacing: 3) {
                    Text(entry.name).font(.ceSystem(size: 14.5, weight: .semibold)).foregroundStyle(CE.ink).lineLimit(1)
                    if !entry.sub.isEmpty {
                        Text(entry.sub).font(CEFont.meta).foregroundStyle(CE.ink2).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if let info {
                    HStack(spacing: 6) {
                        StatusDot(tone: info.tone, pulsing: info.live, size: 8)
                        Text(info.label).font(CEFont.meta).foregroundStyle(info.tone.color).lineLimit(1)
                    }
                    .fixedSize()
                }
                Image(systemName: "checkmark").font(.ceSystem(size: 11, weight: .bold)).foregroundStyle(CE.accent)
                    .frame(width: 12)
                    .opacity(selected ? 1 : 0)
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
            .frame(maxWidth: .infinity, minHeight: Self.rowHeight, alignment: .leading)
            .background(position == active ? CE.violet.opacity(0.3) : Color.clear, in: shape)
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { if $0 { active = position } }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([entry.name, entry.sub.isEmpty ? nil : entry.sub, info?.label].compactMap { $0 }.joined(separator: ", "))
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }

    private func move(_ step: Int) {
        guard !entries.isEmpty else { return }
        active = (active + step + entries.count) % entries.count
    }

    private func pick(_ position: Int) {
        guard entries.indices.contains(position) else { return }
        onPick(entries[position].memberID)
    }
}
#endif

/// 빈 입력칸의 안내 '프로젝트 · 받는 이에게 …'(0.2.7 D5-10). 한 줄에 다 들어가면 전과 같은 한 글(composer.project_prefix)이고,
/// 모자라면 받는 이 쪽을 먼저 다 보이고 프로젝트 이름을 줄인다(영어 iPhone 에서 받는 이가 'to L…'로 잘리던 것, 배포 전 확인 문제 2).
struct ComposerPlaceholderText: View {
    let project: String?
    let text: String

    var body: some View {
        if let project {
            ViewThatFits(in: .horizontal) {
                Text(String(localized: "composer.project_prefix", defaultValue: "\(project) · \(text)")).lineLimit(1)
                HStack(spacing: 0) {
                    Text(project).lineLimit(1).truncationMode(.tail).layoutProbe("composer.hint.project")
                    Text(verbatim: " · ").lineLimit(1).fixedSize()
                    Text(text).lineLimit(1).truncationMode(.tail).layoutProbe("composer.hint.recipient").layoutPriority(1)
                }
            }
        } else {
            Text(text)
        }
    }
}

#if os(macOS)
/// 내용이 바라는 너비(한 줄로 다 들어가는 너비)를 `minWidth`~`maxWidth` 안에서 쓴다. 넘치면 `maxWidth` 에서 줄인다.
struct ClampedWidthLayout: Layout {
    let minWidth: CGFloat
    let maxWidth: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let view = subviews.first else { return .zero }
        let width = min(max(view.sizeThatFits(.unspecified).width, minWidth), maxWidth)
        return CGSize(width: width, height: view.sizeThatFits(ProposedViewSize(width: width, height: proposal.height)).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }
}
#endif

/// An image attachment's 20pt round thumbnail in its chip (web .cmp-chip__thumb). Read once per attachment and kept
/// small; very large files and the sample keep the photo glyph.
struct ComposerChipThumb: View {
    @Environment(AppStore.self) private var store
    let file: Attachment
    @State private var image: Image?

    var body: some View {
        ZStack {
            if let image {
                image.resizable().scaledToFill()
            } else {
                Circle().fill(CE.wash.opacity(0.1))
                Image(systemName: "photo").font(.ceSystem(size: 9, weight: .semibold)).foregroundStyle(CE.ink2)
            }
        }
        .frame(width: 20, height: 20)
        .clipShape(Circle())
        .task(id: file.id) { await load() }
        .accessibilityHidden(true)
    }

    private func load() async {
        if let cached = composerThumbCache[file.id] { image = cached; return }
        guard file.size <= 20 * 1024 * 1024, let api = store.api,
              let data = try? await api.attachmentData(file),
              let cgImage = await PreviewImages.decodeOffMain(data, maxPixel: 60) else { return }
        let thumb = Image(decorative: cgImage, scale: 1)
        if composerThumbCache.count > 100 { composerThumbCache.removeAll() }
        composerThumbCache[file.id] = thumb
        // 줄이는 동안 다른 첨부로 바뀌었으면 그 첨부의 그림을 덮지 않는다.
        if !Task.isCancelled { image = thumb }
    }
}

@MainActor private var composerThumbCache: [String: Image] = [:]
