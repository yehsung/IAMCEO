import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - 대화
//
// The project conversation (총괄) plus one thread per 팀장, after the web thread (Thread.tsx / thread.css):
// my words are violet bubbles on the right, team reports are glass cards, server notices are centred pills.
// Delivery stays honest and compact: "시간  전달 대기 / 보냄 / 보류 / 받음 / 실패". "받음" is never "done"; what a label
// means is a tooltip (Mac) or a tap popover, never a standing line of text.
// Mac: AppShell docks the shared ComposerBar under this screen, bound to `router.chatTarget`, so no composer here.
// 0.4.0: Mac 의 비서 틀은 이 화면이 아니라 DeskChat(SecretaryDesk.swift)이 같은 ChatThread 를 그린다.
// iOS: the composer is inline at the bottom; the recipient is picked by chips. (The recipients column is the wide
// layout, which only Mac reaches: the iOS app is iPhone-only and iPad is not supported.)

struct ChatView: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.ceWide) private var wide

    var body: some View {
        if !store.hasState {
            ChatPlaceholder()
        } else if wide {
            // Column width + divider = 231pt: AppShell offsets the docked Mac composer by exactly this much
            // (RequestBoardLayout.leading). 팀 칸을 없앤 화면에는 비서 대화 하나뿐이라 목록이 없다.
            HStack(spacing: 0) {
                if !store.roomsHidden {
                    ChatRecipientList()
                        .frame(width: RequestBoardLayout.recipientListWidth)
                    Rectangle().fill(CE.line).frame(width: 1)
                }
                VStack(spacing: 0) {
                    ChatThreadHeader()
                    ChatThread()
                    #if os(macOS)
                    // 0.3.1(A5): 비서 칸의 빠른 답 단추. 대화 아래, 붙어 있는 입력칸 바로 위(없으면 높이 0).
                    ChatQuickReplies()
                    #endif
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                #if os(iOS)
                .ceBar(.bottom) { ChatInlineComposer() }
                #endif
            }
        } else {
            let scope = ChatScope(store: store, router: router)
            // 0.3.4: iPhone 비서 칸은 칩 줄 없이(위쪽 제목 한 줄만).
            let bare = !isMac && scope.isSecretaryThread && !store.isArchive
            // 두 갈래는 서로 다른 화면이다. 한 화면 안에서 칩 줄만 넣었다 빼면 대화 목록의 배치가 끝없이 돌아 앱이 굳는다
            // (iPhone 시험 testSecretaryModeDrawsTheOwnerThreadAndTeamNewsApart, 12-23).
            Group {
                if bare {
                    VStack(spacing: 0) {
                        SecretaryIntroCard().padding(.horizontal, CESpace.l)
                        ChatCompactNotes()
                        ChatThread()
                    }
                } else {
                    VStack(spacing: 0) { ChatRecipientChips(); ChatCompactNotes(); ChatThread() }
                }
            }
            #if os(iOS)
            .ceBar(.bottom) { ChatInlineComposer() }
            // The recipient's detail link lives in the nav bar (AppShell leaves the trailing slot empty on Chat).
            .toolbar {
                // 0.3.4: 비서 칸(bare)의 머리(메뉴·아잉이·결재)는 AppShell.secretaryHeader 가 그린다.
                if !bare, !store.isArchive, let member = scope.currentMember {
                    ToolbarItem(placement: .topBarTrailing) {
                        let title = member.kind == "worker" ? String(localized: "\(member.name) 팀원 보기") : String(localized: "\(store.replyName(member)) 보기")
                        Button { router.openMember(member.id) } label: { Image(systemName: "person.crop.circle") }
                            .help(title)
                            .accessibilityLabel(title)
                    }
                }
            }
            #endif
        }
    }
}

// MARK: - iOS inline composer

#if os(iOS)
/// The recipient is the selected chip/row and the composer's placeholder ("{대상}에게 …"), so no extra target line.
/// 0.3.0 비서 모드: on 팀 소식 the composer is folded to 'PM에게 직접 말하기' (the emergency exit) until opened.
private struct ChatInlineComposer: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router

    var body: some View {
        @Bindable var router = router
        let team = store.isTeamTarget(router.chatTarget)
        Group {
            if team && !router.teamComposerOpen {
                ChatTeamComposerFold()
                    .padding(.horizontal, CESpace.m).padding(.top, 2).padding(.bottom, CESpace.s)
            } else {
                // 팀 소식 칸에서 PM 에게 보낸 글은 그 칸에 바로 보인다(서버: 모드에서 PM·팀장을 고른 대표 글은 channel 'team').
                // 그래서 보낸 뒤의 동작은 다른 칸과 같다. 펼친 입력칸은 다른 칸으로 갈 때 접힌다(Router.chatTarget).
                // 빠른 답 단추는 이 띠가 아니라 대화 목록이 그린다(ChatConversation). 띠의 높이에 넣으면 보내며 줄이 물러나는 순간 시스템이
                // 목록을 끌어내렸다가 다시 올리고, 띠 밖으로 띄우면(0.3.4) 보이기만 하고 손가락이 닿지 않는다.
                VStack(spacing: 8) {
                    SecretarySetupCard()
                    ComposerBar(target: $router.chatTarget, showsTargetPicker: false,
                                respondsToFocusRequests: router.destination == .chat && router.phonePaths[.chat]?.isEmpty != false,
                                autoFocus: team, viewing: .nothing)
                }
                    .padding(.horizontal, store.isSecretaryThread(router.chatTarget) ? 16 : CESpace.m).padding(.top, 6).padding(.bottom, CESpace.s)
                    .animation(.snappy(duration: 0.3), value: store.sendingEcho(to: router.chatTarget)?.id ?? store.messages.last?.id)
                    // 비서 대화는 유리 입력줄이 대화 위에 떠 있다(어두운 바닥을 깔지 않는다).
                    .background { if !store.isSecretaryThread(router.chatTarget) { ComposerFloor() } }
            }
        }
        .animation(.easeOut(duration: 0.18), value: router.teamComposerOpen)
        // '답하기'·'지시'가 PM 을 고르면 접힌 입력칸을 편다.
        .onChange(of: router.focusComposer) { _, _ in
            if store.isTeamTarget(router.chatTarget), router.destination == .chat { router.teamComposerOpen = true }
        }
    }
}
#endif

/// 0.3.0 비서 모드: 팀 소식 칸의 접힌 입력칸. iPhone 의 접힌 입력칸(결재함·자료)과 같은 40pt 유리 캡슐 하나이고, 누르면 PM 에게 직접 쓰는
/// 입력칸이 열린다(비상구: 보통은 비서에게 말하면 비서가 PM 에게 넘긴다). PM 에게 쓰던 글이 있으면 그렇게 말하고 점을 단다.
struct ChatTeamComposerFold: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(DraftStore.self) private var drafts

    var body: some View {
        let target = store.secretaryPMID
        let key = DraftStore.key(project: store.selectedProjectID, target: target)
        let hasDraft = !drafts.text(for: key).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !drafts.files(for: key).isEmpty
        let title = hasDraft ? String(localized: "PM에게 쓰던 글") : SecretaryText.pmDirect
        HStack {
            Spacer(minLength: 0)
            Button { router.teamComposerOpen = true } label: {
                HStack(spacing: 7) {
                    Image(systemName: "square.and.pencil").font(.ceSystem(size: 14, weight: .semibold))
                    Text(title).font(CEFont.secondary.weight(.semibold)).lineLimit(1)
                    if hasDraft { Circle().fill(CE.accent).frame(width: 6, height: 6) }
                }
                .foregroundStyle(CE.ink)
                .padding(.horizontal, 16).frame(height: 40)
                .glassPanel(CECapsule())
                .frame(minHeight: 44)
                .contentShape(CECapsule())
            }
            .buttonStyle(.plain)
            .disabled(target == nil)
            .help("비서를 거치지 않고 PM에게 바로 보냅니다")
            .accessibilityLabel(title)
            .accessibilityHint("비서를 거치지 않고 PM에게 바로 보냅니다")
        }
    }
}

// MARK: - Placeholder (no project state yet)

struct ChatPlaceholder: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    /// Mac: 금방 오는 대화에는 '불러오는 중'을 비치지 않는다.
    @State private var late = !isMac

    var body: some View {
        VStack(spacing: CESpace.m) {
            if store.isLoading {
                VStack(spacing: CESpace.m) {
                    ProgressView().controlSize(.small)
                    Text("대화를 불러오는 중입니다").font(ChatFont.emptyBody).foregroundStyle(CE.ink2)
                }
                .opacity(late ? 1 : 0)
                .task(id: store.selectedProjectID) {
                    guard isMac else { return }
                    late = false
                    do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
                    withAnimation(CEMotion.fade) { late = true }
                }
            } else if store.bootstrap != nil && store.projects.isEmpty {
                ChatEmpty(title: String(localized: "아직 프로젝트가 없습니다"), detail: store.serverSecretaryAlways ? String(localized: "새 프로젝트를 만들면 비서와 대화할 수 있습니다.") : String(localized: "새 프로젝트를 만들면 총괄과 대화할 수 있습니다."))
                Button("새 프로젝트") { router.showNewProject = true }
                    .ceProminentButton()
                    .disabled(!store.canWrite)
            } else {
                ChatEmpty(title: String(localized: "대화를 불러오지 못했습니다"),
                          detail: store.connectionStatus == .connected ? String(localized: "잠시 뒤 다시 동기화하세요.") : String(localized: "서버 연결을 확인한 뒤 다시 연결하세요."))
                if store.connectionStatus == .connected {
                    Button("지금 동기화") { Task { await store.refresh() } }.ceSecondaryButton()
                }
            }
        }
        .frame(maxWidth: 420)
        .padding(CESpace.xxl)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
