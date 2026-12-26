import SwiftUI

// 0.4.0 본사의 '지금 일'. 본사에는 요청 기록이 없어(PM 도 팀도 없다) 앱이 이미 가진 것으로 보인다: 본사 AI 가 적은 지금 하는 일과 최근 완료 글.

/// 화면 없이 시험하는 판단.
enum HqNow {
    static let limit = 5
    /// 지금 하는 일. 쉬면 nil. 턴이 끝났는데 남은 글은 지난 일이다.
    static func doing(_ member: Member?) -> (text: String, since: String?)? {
        guard let member, member.presentedStatus == "working" else { return nil }
        let text = member.status == "working" ? plainOneLine(member.now) : ""
        return (text.isEmpty ? String(localized: "일하는 중") : text, member.executionState?.startedAt ?? member.nowAt)
    }
    /// 멈췄으면 무엇 때문인지. 머리의 상태 글과 같은 말을 쓴다.
    static func stopped(_ member: Member?) -> (status: SecretaryStatus, reason: String)? {
        guard let member, let status = SecretaryStatus.stopped(member) else { return nil }
        return (status, MemberStatusInfo(member).explanation)
    }
    /// 최근에 끝낸 일: 본사 AI 의 완료 글, 새것부터.
    static func finished(_ messages: [Message]) -> [Message] {
        Array(messages.filter { !$0.mine && $0.kind == "완료" }.suffix(limit).reversed())
    }
    static func title(_ message: Message) -> String {
        let title = plainOneLine(message.title)
        return title.isEmpty ? plainOneLine(message.body) : title
    }
}

struct HqNowList: View {
    @Environment(AppStore.self) private var store
    @Environment(Router.self) private var router
    @Environment(\.sidePanel) private var panel

    var body: some View { if panel == nil { plated } else { flat } }

    /// Mac 의 '지금' 칸.
    @ViewBuilder private var flat: some View {
        let finished = HqNow.finished(store.messages), member = store.secretaryMember
        let doing = HqNow.doing(member), stopped = HqNow.stopped(member)
        if doing != nil || stopped != nil {
            SidePanelSection(RequestBoardText.sectionOpen) {
                if let member {
                    SidePanelRow(help: String(localized: "터미널과 모델, 깨우기를 봅니다"), action: { router.openMember(member.id, from: .now) }) {
                        if let doing { HqNowRow(text: doing.text, at: doing.since, live: true) }
                        else if let stopped { HqNowRow(text: stopped.status.text, at: nil, tone: stopped.status.tone, detail: stopped.reason) }
                    }
                }
            }
        }
        if !finished.isEmpty {
            SidePanelSection(String(localized: "최근에 끝낸 일")) {
                ForEach(finished) { message in
                    SidePanelRow(chevron: false, help: String(localized: "그 글로 갑니다"), action: { router.openChat(nil, messageID: message.id) }) {
                        HqNowRow(text: HqNow.title(message), at: message.at)
                    }
                }
            }
        }
    }

    private var plated: some View {
        let finished = HqNow.finished(store.messages)
        return VStack(alignment: .leading, spacing: 10) {
            header(String(localized: "하고 있는 일"))
            if let doing = HqNow.doing(store.secretaryMember) {
                HqNowRow(text: doing.text, at: doing.since, live: true)
                    .padding(.horizontal, 16).padding(.vertical, 14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .modifier(ListRowPlate())
            } else if let member = store.secretaryMember, let stopped = HqNow.stopped(member) {
                Button { router.openMember(member.id) } label: {
                    HqNowRow(text: stopped.status.text, at: nil, tone: stopped.status.tone, detail: stopped.reason)
                        .padding(.horizontal, 16).padding(.vertical, 14)
                        .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                        .modifier(ListRowPlate())
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint("터미널과 모델, 깨우기를 봅니다")
            } else {
                Text("지금 하는 일이 없어요").font(CEFont.body).foregroundStyle(CE.ink2).padding(.vertical, 4)
            }
            if !finished.isEmpty {
                header(String(localized: "최근에 끝낸 일")).padding(.top, 14)
                ForEach(finished) { message in
                    Button { router.openChat(nil, messageID: message.id) } label: {
                        HqNowRow(text: HqNow.title(message), at: message.at)
                            .padding(.horizontal, 16).padding(.vertical, 14)
                            .frame(maxWidth: .infinity, minHeight: 52, alignment: .leading)
                            .modifier(ListRowPlate())
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("그 글로 갑니다")
                }
            }
        }
        // 줄이 하나도 없으면 글의 폭만큼만 차지해 가운데로 몰린다.
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func header(_ title: String) -> some View {
        Text(title).font(CEFont.section).foregroundStyle(CE.ink).accessibilityAddTraits(.isHeader)
    }
}

/// 시각은 줄이 스스로 맞춘다: 부모만 다시 그리면 값이 그대로인 줄은 'n분 전'이 남는다.
private struct HqNowRow: View {
    @Environment(AppStore.self) private var store
    @Environment(\.ceTabVisible) private var tabVisible
    let text: String
    let at: String?
    var live = false
    /// 멈춘 줄의 점과 까닭.
    var tone: Tone? = nil
    var detail: String? = nil

    var body: some View {
        let _ = followRelativeTimes(store, visible: tabVisible)
        let time = relativeTime(at)
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if CE.macClean, live || tone != nil {
                    StatusDot(tone: tone ?? .live, pulsing: live, size: 7).panelLead()
                } else if live || tone != nil { StatusDot(tone: tone ?? .live, pulsing: live, size: 7) }
                Text(text).font(CEFont.rowTitle).foregroundStyle(CE.ink).lineLimit(live ? 3 : 2).multilineTextAlignment(.leading)
            }
            if let detail {
                Text(detail).font(CEFont.secondary).foregroundStyle(CE.ink2).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            }
            if !time.isEmpty {
                Text(live ? String(localized: "\(time)부터 하는 중") : time).font(CEFont.secondary).monospacedDigit().foregroundStyle(CE.ink2)
            }
        }
        .accessibilityElement(children: .combine)
    }
}
