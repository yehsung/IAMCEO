import SwiftUI
#if os(macOS)
import AppKit
#else
import UIKit
#endif

// MARK: - Activity

/// Recent CLI activity for one member (`GET /api/members/:id/activity`). Newest first.
struct ActivityList: View {
    @Environment(AppStore.self) private var store
    let memberID: String
    @State private var loading = false
    @State private var expanded: Set<Int> = []
    /// Bumped per request; only the newest request may clear the spinner.
    @State private var request = 0
    @ScaledMetric(relativeTo: .caption) private var metaWidth: CGFloat = 84
    /// 이 언어에서 가장 넓은 시각과 목록에 있는 종류의 너비(metaTemplate 가 잰다). 84pt 보다 넓으면(영어 '10:58 PM'·'Notice') 모든 줄이 그 너비를 쓴다.
    @State private var metaFit: CGFloat = 0

    init(memberID: String) { self.memberID = memberID }

    // 목록은 store가 한 번 읽고 실시간 이벤트로 채운다. 3초마다 다시 읽지 않는다.
    private var items: [Activity] { store.activities[memberID] ?? [] }
    private var loaded: Bool { store.activities[memberID] != nil }
    private var error: String? { store.activityErrors[memberID] }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                if loaded && !items.isEmpty {
                    Text("최근 \(items.count)건").font(CEFont.meta).foregroundStyle(CE.ink3).monospacedDigit()
                }
                Spacer(minLength: 0)
                if loading { ProgressView().controlSize(.mini) }
                Button { Task { await reload() } } label: {
                    Image(systemName: "arrow.clockwise").font(.ceSystem(size: 11, weight: .semibold)).frame(width: 26, height: 26)
                        .frame(minWidth: isMac ? nil : 44, minHeight: isMac ? nil : 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .foregroundStyle(CE.ink2)
                .disabled(loading || store.api == nil)
                .help("활동 새로 고침")
                .accessibilityLabel("활동 새로 고침")
            }
            list
        }
        .task(id: "\(store.writeNamespace)|\(memberID)|\(store.activityEpoch)") {
            let id = memberID
            expanded = []
            // 화면에 떠 있는 동안만 등록한다. 사라지면 task가 취소되어 풀린다.
            // 다시 연결되면 store가 등록을 통째로 비우고 새 task가 다시 등록한다. 늦게 끝난 옛 task는 그 등록을 풀지 않는다.
            var registered = false
            let epoch = store.activityEpoch
            defer { if registered { store.deactivateActivity(memberID: id, epoch: epoch) } }
            request &+= 1
            let mine = request
            loading = store.api != nil
            registered = await store.activateActivity(memberID: id)
            if request == mine { loading = false }
            while !Task.isCancelled { do { try await Task.sleep(for: .seconds(3600)) } catch { break } }
        }
    }

    @ViewBuilder private var list: some View {
        // Empty and loading states are the web .tm-note: centred, 14 above and below.
        if let error, items.isEmpty {
            teamFailure(error)
        } else if !loaded {
            teamEmptyNote(loading ? String(localized: "불러오는 중입니다") : String(localized: "서버에 연결되면 활동을 불러옵니다."))
        } else if items.isEmpty {
            teamEmptyNote(String(localized: "아직 활동이 없습니다"))
        } else {
            if let error { teamFailure(error) }
            LazyVStack(alignment: .leading, spacing: 0) {
                ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                    if index > 0 { TeamDivider() }
                    row(item)
                }
            }
            .background(alignment: .topLeading) { metaTemplate }
        }
    }

    /// 첫 칸(시각·종류)이 줄마다 같은 너비이고 꺾이지 않게, 이 언어에서 가장 넓은 시각(두 자리 시)과 목록에 있는 종류 가운데 가장 넓은 것을 잰다.
    /// 한국어('22:58'·'결과')는 84pt 안이라 배치가 그대로다. 영어는 '7:01 AM'·'Notice' 가 84pt 에서 'A / M'·'Notic / e' 로 꺾였다.
    /// 더 긴 종류의 줄이 새로 오면 모든 줄이 함께 넓어진다(본문 시작은 늘 맞는다).
    private var metaTemplate: some View {
        let time = Calendar.current.date(bySettingHour: 22, minute: 58, second: 0, of: Date()).map { koTime($0) } ?? "22:58"
        let kinds = Array(Set(items.map(\.kind))).sorted()
        return ZStack(alignment: .leading) {
            ForEach(kinds, id: \.self) { kind in metaLabels(time: time, kind: kind) }
        }
        .fixedSize()
        .hidden()
        .accessibilityHidden(true)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { metaFit = $0 }
    }

    private func metaLabels(time: String, kind: String) -> some View {
        HStack(spacing: 8) {
            Text(time).font(CEFont.caption).monospacedDigit().foregroundStyle(CE.ink3)
                .lineLimit(1).fixedSize()
            Text(activityKindName(kind)).font(CEFont.caption.weight(.semibold)).foregroundStyle(kindColor(kind))
                .lineLimit(1).fixedSize()
        }
    }

    /// Web .tm-act: time and kind in an 84pt column, then the text (tool output monospaced, long text clamped to 3 lines).
    /// The column widens to the widest time and kind of the language (English) and never wraps them.
    private func row(_ item: Activity) -> some View {
        let long = item.text.count > 180 || item.text.contains("\n")
        let open = expanded.contains(item.id)
        let mono = item.kind == "tool" || item.kind == "tool_result"
        // Web .tm-act: text 13.5 / 1.5 (tool output 12.5 monospaced), meta 12 in an 84pt column.
        return HStack(alignment: .firstTextBaseline, spacing: 10) {
            metaLabels(time: clockTime(item.at), kind: item.kind)
                .frame(minWidth: max(metaWidth, metaFit), alignment: .leading)
            VStack(alignment: .leading, spacing: 3) {
                Text(item.text.isEmpty ? "—" : item.text)
                    .font(mono ? CEFont.mono : CEFont.note)
                    .lineSpacing(mono ? CELeading.spacing(12.5, 1.5) : CELeading.spacing(13.5, 1.5))
                    .foregroundStyle(textColor(item.kind))
                    .lineLimit(open ? nil : 3)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                if long {
                    Button(open ? "접기" : "더 보기") {
                        if open { expanded.remove(item.id) } else { expanded.insert(item.id) }
                    }
                    .buttonStyle(.plain)
                    .font(CEFont.meta)
                    .foregroundStyle(CE.accent)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 8)
    }

    private func kindColor(_ kind: String) -> Color {
        switch kind {
        case "tool": CE.borderless ? CE.ink2 : CE.live
        case "error": CE.danger
        default: CE.ink2
        }
    }

    private func textColor(_ kind: String) -> Color {
        switch kind {
        case "error": CE.danger
        case "tool_result", "turn_start", "turn_end", "system": CE.ink2
        default: CE.ink
        }
    }

    static func same(_ a: [Activity], _ b: [Activity]) -> Bool {
        a.count == b.count && zip(a, b).allSatisfy { $0.id == $1.id && $0.at == $1.at && $0.kind == $1.kind && $0.text == $1.text && $0.memberId == $1.memberId }
    }

    private func reload() async {
        guard store.api != nil else { return }
        request &+= 1
        let mine = request
        loading = true
        defer { if request == mine { loading = false } }
        await store.refreshActivity()
    }
}
