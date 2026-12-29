import SwiftUI

// MARK: - 0.5.0 새 글 알약
//
// 비서 대화에서 위를 읽는 중에 비서의 새 글이 오면 '새 글 n개' 대신 아잉이 얼굴과 그 글의 첫 줄을 보인다. 누르면 그 글의 첫머리로 간다.
// 여러 개가 왔으면 아직 보지 않은 것 가운데 가장 먼저 온 글이다(차례대로 읽게).

enum ChatNewMessages {
    /// 아직 보지 않은 새 글. `unread` 는 위를 읽는 동안 붙은 글 수(ChatHistory.unreadCount), `seen` 은 그 뒤 화면에 들어온 마지막 새 글.
    static func fresh(_ items: [Message], unread: Int, seen: String?) -> ArraySlice<Message> {
        let new = items.suffix(max(0, unread))
        guard let seen, let at = new.lastIndex(where: { $0.id.utf8.elementsEqual(seen.utf8) }) else { return new }
        return new[(at + 1)...]
    }
    /// 알약에 보일 글: 비서가 쓴 글만. 시스템 알림과 다른 기기에서 보낸 내 글은 아니다.
    static func first(_ fresh: ArraySlice<Message>) -> Message? { fresh.first { !$0.mine && $0.kind != "시스템" && !line($0).isEmpty } }
    /// 새 글의 첫 줄(꾸밈 표시 없이).
    static func line(_ message: Message) -> String {
        for part in ChatSecretaryRow.parts(message) {
            for raw in part.components(separatedBy: "\n") {
                let trimmed = raw.trimmingCharacters(in: .whitespaces)
                if trimmed.hasPrefix("```") || trimmed.hasPrefix("~~~") || MarkdownBlock.isRule(trimmed) { continue }
                let line = String(markdownInline(plainOneLine(trimmed)).characters).trimmingCharacters(in: .whitespaces)
                if !line.isEmpty { return line }
            }
        }
        return ""
    }
    /// 화면 아래에서 이만큼은 올라와야 본 글이다.
    static let peek: CGFloat = 48
    /// 이번 위치 보고로 화면에 들어온 마지막 새 글.
    static func seen(_ fresh: ArraySlice<Message>, frames: [String: CGRect], viewportHeight: CGFloat) -> String? {
        fresh.last { message in frames[chatMessageRowID(message.id)].map { $0.minY < viewportHeight - peek } == true }?.id
    }
}

/// 대화 위에 뜬 알약의 모양. 바탕이 불투명해 뒤의 글과 겹쳐 읽히지 않는다.
struct ChatFloatingPillStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        let shape = CECapsule()
        configuration.label
            .foregroundStyle(CE.ink)
            .frame(minHeight: isMac ? 34 : 38)
            .background { shape.fill(CE.wash.opacity(configuration.isPressed ? 0.09 : 0)) }
            .background { MacRaisedSurface(shape: shape, fill: isMac ? CE.raisedFill : CE.plateRaisedSolid) }
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .animation(CEMotion.press, value: configuration.isPressed)
            // 보이는 높이는 38, 누르는 자리는 44.
            .contentShape(Rectangle().inset(by: isMac ? 0 : -3))
    }
}

struct ChatNewMessagePill: View {
    let line: String
    let character: SecretaryCharacter
    let open: () -> Void
    @ScaledMetric(relativeTo: .subheadline) private var face: CGFloat = 24
    var body: some View {
        Button(action: open) {
            HStack(spacing: 7) {
                SecretaryAvatar(character: character, size: min(face, 34))
                Text(line).font(isMac ? CEFont.note.weight(.medium) : .subheadline.weight(.medium)).lineLimit(1).truncationMode(.tail)
            }
            .padding(.leading, 7).padding(.trailing, 14)
        }
        .buttonStyle(ChatFloatingPillStyle())
        .frame(maxWidth: 340)
        .padding(.horizontal, 24)
        .accessibilityLabel(String(localized: "새 글: \(line)"))
        .accessibilityHint("누르면 그 글로 가요")
        .layoutProbe("chat.new.pill")
    }
}
