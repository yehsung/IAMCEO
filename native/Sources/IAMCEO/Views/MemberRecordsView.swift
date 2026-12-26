import SwiftUI

// 팀 소식 칸과 팀장 대화방을 없앤 화면(AppStore.roomsHidden)의 팀장·PM 상세에 있는 두 칸: '직접 보낸 말'과 '최근 보고'.
// 한 줄을 누르면 그 자리에서 한 장(RecordSourceSheet)으로 열린다. 줄과 칸의 모양은 상세의 다른 칸과 같다.

struct MemberRecordPlates: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let member: Member
    let notices: [DeliveryNoticeItem]
    @State private var model = MemberRecordsModel()
    @State private var shownReports = 5
    @State private var shownDirect = 3
    /// PM 상세: PM 의 글만이 아니라 팀의 글을 모두 본다.
    @State private var everyone = false

    private var isPM: Bool { store.isSecretaryPM(member) }
    private var scope: MessageScope { MemberRecordFilter.scope(member: member, isPM: isPM) }
    /// 받아 둔 최근 글 가운데 서버의 쪽과 같은 범위의 것.
    private var live: [Message] {
        let scope = self.scope
        return store.messages.filter { scope.includes($0) }
    }

    var body: some View {
        let live = self.live
        let direct = model.rows(live: live) { MemberRecordFilter.direct($0, to: member.id) }
        let reports = model.rows(live: live) { MemberRecordFilter.report($0, by: member.id, everyone: everyone) }
        VStack(alignment: .leading, spacing: CESpace.m) {
            if !direct.isEmpty { directPlate(direct) }
            reportPlate(reports)
        }
        // 오래 쉰 팀장은 받아 둔 최근 글에 보고가 없다. 상세를 열 때 한 쪽을 읽는다.
        .task(id: "\(store.writeNamespace)|\(member.projectId)|\(member.id)|\(store.connectionStatus == .connected)") {
            guard store.connectionStatus == .connected, !model.started else { return }
            await model.loadOlder(projectID: member.projectId, scope: scope, service: store.api, live: []) {
                MemberRecordFilter.report($0, by: member.id, everyone: false) || MemberRecordFilter.direct($0, to: member.id)
            }
        }
    }

    // MARK: 직접 보낸 말

    private func directPlate(_ rows: [Message]) -> some View {
        let troubled = Set((store.failedDeliveries + store.heldDeliveries).map(\.id))
        // 전달되지 않은 말은 접힌 줄에 묻히지 않게 늘 보인다.
        let shown = rows.enumerated().filter { $0.offset < shownDirect || troubled.contains($0.element.id) }.map(\.element)
        return DetailPlate {
            VStack(alignment: .leading, spacing: 4) {
                DetailSectionTitle(String(localized: "직접 보낸 말"))
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(shown.enumerated()), id: \.element.id) { index, message in
                        if index > 0 { TeamDivider() }
                        row(message)
                        if troubled.contains(message.id) {
                            DirectMessageStatus(message: message).padding(.horizontal, 4).padding(.bottom, 10)
                        }
                    }
                }
                .padding(.horizontal, -4)
                if rows.count > shown.count || model.hasOlder && model.started { more(rows.count > shown.count) { shownDirect += 10 } older: { await load { MemberRecordFilter.direct($0, to: member.id) } } }
            }
            .padding(.horizontal, 2)
        }
        .layoutProbe("member.direct")
    }

    // MARK: 최근 보고

    private func reportPlate(_ rows: [Message]) -> some View {
        DetailPlate {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    DetailSectionTitle(everyone ? String(localized: "팀 전체 기록") : String(localized: "최근 보고"))
                    Spacer(minLength: 8)
                    if isPM {
                        Button(everyone ? String(localized: "PM 보고만 보기") : String(localized: "팀 전체 기록 보기")) { everyone.toggle(); shownReports = everyone ? 15 : 5 }
                            .ceGhostButton().controlSize(.small)
                            // 글 끝이 아래 시각의 끝과 맞는다.
                            .padding(.trailing, CE.macClean ? -14 : 0).padding(.vertical, CE.macClean ? -6 : 0)
                            .help(String(localized: "팀원 목록에서 제외된 팀장의 보고와 팀 운영 기록까지 봅니다"))
                    }
                }
                if rows.isEmpty {
                    if model.loading { ProgressView().controlSize(.small).padding(.vertical, 6) }
                    else if !model.failed {
                        // 한 번도 읽지 못했으면 없다고 말하지 않는다.
                        Text(!model.started && store.connectionStatus != .connected ? "연결되면 불러옵니다" : "아직 보고가 없습니다").font(CEFont.note).foregroundStyle(CE.ink2)
                            .lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, 6)
                    }
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(rows.prefix(shownReports).enumerated()), id: \.element.id) { index, message in
                            if index > 0 { TeamDivider() }
                            row(message)
                        }
                    }
                    .padding(.horizontal, -4)
                }
                if rows.count > shownReports || model.hasOlder && (model.started || model.failed) {
                    more(rows.count > shownReports) { shownReports += 10 } older: { await load { MemberRecordFilter.report($0, by: member.id, everyone: everyone) } }
                }
            }
            .padding(.horizontal, 2)
        }
        .layoutProbe("member.reports")
    }

    private func row(_ message: Message) -> some View {
        Button { router.showRecord(messageID: message.id) } label: {
            TeamTalkRow(message: message, notice: notices.first { $0.messageId == message.id }, hasDeliveryNotices: store.deliveryNotices != nil,
                        who: everyone ? writer(message) : nil)
                .contentShape(Rectangle())
        }
        .buttonStyle(RowButtonStyle(radius: CERadius.r(8)))
        .help(message.mine ? String(localized: "보낸 글 보기") : String(localized: "보고 보기"))
    }

    private func writer(_ message: Message) -> String? {
        if message.mine { return ChatMineRow.targetName(message, showsTarget: true, members: store.members).map { String(localized: "\($0)에게") } }
        let name = store.senderName(message)
        return name.isEmpty ? nil : name
    }

    // MARK: 더 보기

    /// 이미 읽은 것이 남았으면 펴고, 없으면 옛 쪽을 읽은 뒤 편다.
    private func more(_ folded: Bool, expand: @escaping () -> Void, older: @escaping () async -> Void) -> some View {
        HStack(spacing: 8) {
            Button {
                if folded { expand() } else { Task { await older(); if !model.failed { expand() } } }
            } label: {
                HStack(spacing: 6) {
                    if model.loading { ProgressView().controlSize(.mini) }
                    Text(model.loading ? String(localized: "불러오는 중") : String(localized: "이전 것 더 보기"))
                }
            }
            .ceGhostButton().controlSize(.small)
            .disabled(model.loading || (!folded && store.connectionStatus != .connected))
            if model.failed {
                Text("이전 글을 불러오지 못했습니다").font(CEFont.secondary).foregroundStyle(CE.danger).lineLimit(2)
            }
        }
    }

    private func load(_ matches: @escaping (Message) -> Bool) async {
        await model.loadOlder(projectID: member.projectId, scope: scope, service: store.api, live: live, matches: matches)
    }
}

/// 팀장·PM 에게 직접 보낸 말의 전달 상태: 상태와 까닭, 다시 보내기, 멈추고 지금 보내기, 막은 것을 푸는 곳. 상세의 '직접 보낸 말'과 기록 한 장이 함께 쓴다.
struct DirectMessageStatus: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    let message: Message
    @State private var resending = false
    @State private var failure: String?

    private var target: Member? { message.targetMemberId.flatMap { id in store.members.first { $0.id == id } } }
    private var note: String? {
        let value = message.deliveryNote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return value.isEmpty ? nil : plainDeliveryNote(value, code: message.deliveryCode)
    }

    var body: some View {
        let waits = ChatDeliveryWait.lines(message, target: target)
        VStack(alignment: .leading, spacing: 6) {
            if let info = DeliveryInfo(message.delivery) {
                Text(info.label).font(CEFont.note.weight(.semibold)).foregroundStyle(chatDeliveryColor(message.delivery)).help(info.explanation)
                    .accessibilityLabel("전달 상태: \(info.label)")
            }
            if !waits.isEmpty {
                TimelineView(.periodic(from: .now, by: 60)) { timeline in
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(waits.enumerated()), id: \.offset) { _, wait in
                            line(wait.label(now: timeline.date) ?? "", waitReasonTone(wait.reason).color)
                        }
                        if !store.isArchive, waits.contains(where: { $0.canSendNow(now: timeline.date) }) { ChatSendNowButton(messageID: message.id) }
                    }
                }
            }
            if let note { line(note, CE.ink2) }
            if let reply = store.isArchive ? nil : ChatReplyBoard.footnote(message.reply, secretary: false) { line(reply, CE.ink3) }
            if let failure { line(failure, CE.danger) }
            if !store.isArchive { action }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func line(_ text: String, _ color: Color) -> some View {
        Text(text).font(CEFont.note).foregroundStyle(color).lineSpacing(CELeading.note).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var action: some View {
        if message.delivery == "failed" {
            Button { Task { await resend() } } label: {
                HStack(spacing: 6) {
                    if resending { ProgressView().controlSize(.mini) }
                    Text(resending ? "보내는 중" : "다시 보내기")
                }
            }
            .ceSecondaryButton().controlSize(.small)
            .disabled(resending || !store.uiCanWrite || store.isSending(projectID: message.projectId, targetMemberID: message.targetMemberId))
            .help(String(localized: "같은 글·대상·첨부로 다시 보냅니다."))
        } else if message.delivery == "held", let target, MemberStatusInfo(target).tone == .approval {
            Button("터미널 열기") { router.recordSource = nil; router.openTerminal(target.id) }
                .ceSecondaryButton().controlSize(.small)
                .help("승인 창을 터미널에서 처리하면 보류된 글이 다시 전달됩니다.")
        }
    }

    private func resend() async {
        resending = true; failure = nil
        let ok = await store.resend(message)
        resending = false
        if !ok { failure = String(localized: "다시 보내지 못했습니다") + (store.errorMessage.map { ": \(friendlyError($0))" } ?? ".") }
    }
}
