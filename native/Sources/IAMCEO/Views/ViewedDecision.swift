import SwiftUI

/// 0.4.0: 보고 있는 자료로 답을 기다리는 결재. 자료를 보며 쓴 글은 그냥 두면 대화이고, 대표가 '결재 답으로 보내기'를 켜고 보낸 글만
/// 결재함에서 메모로 답한 것과 같이 처리한다. 글만 보고 답으로 짐작하지 않는다(잘못 닫히면 물은 직원이 틀린 답으로 일한다).
enum ViewedDecision {
    /// 이 자료(이전·새 버전 포함)로 답을 기다리는 결재, 오래된 것부터. 메모로 답할 수 없는 카드(도구 승인·사용 한도, 항목마다 고르는 카드)는 뺀다.
    static func open(on file: FileDoc?, decisions: [Decision], files: [FileDoc]) -> [Decision] {
        guard let file else { return [] }
        let newest = FileVersions.newest(of: file, in: files).id
        return decisions.filter { decision in
            guard decision.status == "open", decision.kind == nil, !decision.hasItems, let id = decision.fileId else { return false }
            return id == file.id || id == newest || files.first { $0.id == id }.map { FileVersions.newest(of: $0, in: files).id } == newest
        }.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }
}

/// 켠 결재와 켤 때의 판. 그 사이 카드가 바뀌거나 닫히면 저절로 꺼진다(대표가 읽지 않은 내용에 답하지 않게).
struct ViewedDecisionPick: Equatable {
    let id: String
    let version: String
    init(_ decision: Decision) { id = decision.id; version = decision.updatedAt }
    func current(in open: [Decision]) -> Decision? { open.first { $0.id == id && $0.updatedAt == version } }
}

/// 입력칸 위의 '결재 답으로 보내기'. 기본은 꺼짐이고, 한 번 보내면 다시 꺼진다.
struct ViewedDecisionToggle: View {
    let decisions: [Decision]
    let picked: Decision?
    let locked: Bool
    let onPick: (Decision?) -> Void

    var body: some View {
        Group {
            if decisions.count > 1, picked == nil {
                Menu {
                    ForEach(decisions) { decision in Button(plainOneLine(decision.title)) { onPick(decision) } }
                } label: { label }
                    .menuStyle(.button).menuIndicator(.hidden).buttonStyle(.plain)
                    .accessibilityHint("어느 결재의 답인지 고릅니다")
            } else {
                Button { onPick(picked == nil ? decisions.first : nil) } label: { label }.buttonStyle(.plain)
                    .accessibilityAddTraits(picked == nil ? [] : .isSelected)
            }
        }
        .disabled(locked)
        .help(picked == nil ? String(localized: "켜고 보내면 이 글이 결재의 답이 됩니다. 끄면 대화로 보냅니다") : String(localized: "누르면 대화로 보냅니다"))
        .layoutProbe("composer.decision")
    }

    private var label: some View {
        HStack(spacing: 6) {
            Image(systemName: picked == nil ? "circle" : "checkmark.circle.fill").font(.ceSystem(size: 14, weight: .semibold))
                .foregroundStyle(picked == nil ? CE.ink2 : CE.accent)
            if let picked {
                Text("‘\(plainOneLine(picked.title))’의 답으로 보냅니다").foregroundStyle(CE.ink)
            } else {
                Text("결재 답으로 보내기").foregroundStyle(CE.ink2)
            }
        }
        .font(CEFont.meta.weight(.semibold)).lineLimit(1).truncationMode(.middle)
        .padding(.horizontal, 8)
        .frame(minHeight: isMac ? 28 : 44)
        .contentShape(Rectangle())
    }
}
