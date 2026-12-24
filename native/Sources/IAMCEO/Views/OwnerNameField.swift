import SwiftUI

enum OwnerNameText {
    static var label: String { String(localized: "나를 부르는 이름") }
    static var note: String { String(localized: "모든 프로젝트의 비서가 이렇게 불러요") }
    static var invalid: String { String(localized: "12자까지, 글자와 숫자로 적어 주세요") }
    static var placeholder: String { String(localized: "대표님") }
    static func greeting(_ name: String?) -> String {
        guard let name, !name.isEmpty else { return String(localized: "안녕하세요, 대표님. 무엇을 도와드릴까요?") }
        return String(localized: "안녕하세요, \(name). 무엇을 도와드릴까요?")
    }
}

#if os(iOS)
/// 아잉이 시트의 위쪽: 비서가 나를 부르는 모습과 그 이름. 저장을 눌러야 바뀌고, 저장하지 않고 닫으면 버린다.
struct OwnerNameSection: View {
    @Environment(AppStore.self) private var store
    let character: SecretaryCharacter
    @State private var text = ""
    @State private var saving = false
    @State private var failure: String?
    @State private var savedCount = 0

    var body: some View {
        let stored = store.ownerName ?? "", next = OwnerName.saved(text)
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .bottom, spacing: 8) {
                SecretaryOrbAvatar(character: character, size: 60)
                    .id(character).transition(.scale(scale: 0.8).combined(with: .opacity))
                Text(OwnerNameText.greeting(next ?? stored)).font(.callout).foregroundStyle(CE.ink)
                    .lineLimit(2).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: 280, alignment: .leading)
                    .padding(.horizontal, 13).padding(.vertical, 9)
                    .background(ChatBubbleMetrics.messengerFill, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            }
            .padding(.top, 4)
            .animation(.spring(duration: 0.32, bounce: 0.3), value: character)
            VStack(alignment: .leading, spacing: 8) {
                Text(OwnerNameText.label).font(CEFont.section).foregroundStyle(CE.ink)
                HStack(spacing: 10) {
                    TextField(OwnerNameText.label, text: $text, prompt: Text(OwnerNameText.placeholder))
                        .font(.callout).autocorrectionDisabled().submitLabel(.done)
                        .onSubmit { save(next) }
                    if saving { ProgressView().controlSize(.small) }
                    else if next != stored {
                        Button("저장") { save(next) }.ceGhostButton().controlSize(.regular)
                            .disabled(next == nil || !store.canWrite)
                    }
                }
                .padding(.leading, 14).padding(.trailing, 10)
                .frame(minHeight: 48)
                .background(CE.controlFill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                let problem = next == nil ? OwnerNameText.invalid : failure
                Text(problem ?? OwnerNameText.note).font(CEFont.note).foregroundStyle(problem == nil ? CE.ink2 : CE.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // 다른 기기에서 바뀌었으면 고치던 것이 없을 때만 따라간다.
        .onChange(of: stored, initial: true) { old, new in if text == old || text.isEmpty { text = new } }
        .onChange(of: text) { _, _ in failure = nil }
        .sensoryFeedback(.success, trigger: savedCount)
    }

    private func save(_ next: String?) {
        guard let next, !saving, next != store.ownerName ?? "" else { return }
        saving = true; failure = nil
        Task {
            failure = await store.saveOwnerName(next)
            saving = false
            if failure == nil { text = store.ownerName ?? ""; savedCount += 1 }
        }
    }
}
#endif
