import Foundation
import CoreGraphics
import os

/// 0.3.1: 대화 목록의 '늘 실제 높이로 그리는 꼬리'와 빈 화면 감시 규칙(화면 없이 시험한다).
///
/// 빈 화면의 원인: LazyVStack 은 그리지 않은 행의 높이를 어림한다. 위쪽이 긴 보고 카드이고 맨 아래가 짧은 줄(시스템 알림·
/// 보류 글·답 줄)이면 어림이 실제보다 커서, 맨 아래 표시(LazyVStack 밖)로 따라가면 보이는 자리에 행이 하나도 없는 빈 꼬리에 멈춘다
/// (11-25 Mac 재현: 문서 높이 93372 → 65746 으로 줄어든 뒤에야 글이 보였다). 그래서 맨 아래 몇십 행은 LazyVStack 밖의 일반
/// VStack 으로 늘 실제 높이로 그리고(`split`), 그래도 빈 화면이 보이면 화면이 스스로 고친다(`isBlank` + `ChatBlankHeal`).
enum ChatThreadLayout {
    /// 맨 아래 꼬리로 LazyVStack 밖(일반 VStack)에 그릴 행 수의 위 한도. 화면 하나(iPhone 874pt)를 짧은 줄만으로도 넘기는 값.
    static let eagerTail = 30
    /// 꼬리 행 수의 아래 한도. 어림(`estimatedHeight`)은 늘 실제보다 작거나 같아, 어림 합이 예산(보이는 높이의 두 배)을 넘으면
    /// 맨 아래에 붙어 있을 때 보이는 자리는 이미 실제 행으로 덮인다. 그래서 한 행이면 된다. 예전 4 는 긴 보고(30~55줄)가 이어지는
    /// 팀 소식에서 어림 한두 장으로 예산을 채우고도 MarkdownText 보고 4장을 늘 배치해 첫 그림이 0.11~0.14초에서 0.32~0.40초로
    /// 늘었다(디버그, 한 장에 약 0.06초, 검토 app-state-2). 모드가 꺼진 프로젝트의 대화 칸에도 걸린다.
    static let minimumTail = 1
    /// 글 한 줄의 어림 높이(본문 15pt·줄높이 1.45 ≈ 22pt 보다 낮게 잡는다: 어림이 작을수록 꼬리가 넉넉해진다).
    static let estimatedLineHeight: CGFloat = 18
    /// 빈 화면이 보인 뒤 다시 판정하기까지 기다리는 시간(한 프레임 사이의 순간 빈 화면은 고치지 않는다).
    static let blankRecheck: Duration = .milliseconds(150)
    /// 읽던 자리로 되돌리는 행이 이만큼 지나도 위치가 보고되지 않으면 한 번 더 굴리고, 또 지나면 되돌리기를 푼다.
    static let restoreWatch: Duration = .seconds(1)

    /// 행을 (앞쪽 lazy, 꼬리) 로 나눈다. 꼬리의 첫 행이 날짜 구분 줄이 아니면서 바로 앞 행이 날짜 구분 줄이면,
    /// 그 구분 줄을 꼬리로 당겨 날짜와 첫 글이 갈라지지 않게 한다. 행이 tail 이하면 전부 꼬리.
    static func split<Row>(_ rows: [Row], isDay: (Row) -> Bool, tail: Int = eagerTail) -> (lazy: ArraySlice<Row>, tail: ArraySlice<Row>) {
        let count = max(0, tail)
        guard rows.count > count else { return (rows[rows.startIndex..<rows.startIndex], rows[...]) }
        var cut = rows.endIndex - count
        if cut < rows.endIndex, !isDay(rows[cut]), cut > rows.startIndex, isDay(rows[cut - 1]) { cut -= 1 }
        return (rows[rows.startIndex..<cut], rows[cut...])
    }

    /// 꼬리에 둘 행 수: 맨 아래부터 행의 어림 높이를 더해 budget 을 넘으면 멈춘다(최소 minimum, 최대 maximum).
    /// 긴 보고 카드가 이어지는 대화(팀 소식)는 몇 행만, 짧은 줄이 많은 대화는 30행까지 늘 실제 높이로 그린다.
    /// 행 수로만 정하면 긴 카드 30장을 늘 배치해 첫 그림이 크게 늦었다(디버그 빌드, 카드 120장: 30행 2.1초 · 0행 0.14초).
    static func tailCount<Row>(_ rows: [Row], budget: CGFloat, minimum: Int = minimumTail, maximum: Int = eagerTail,
                               estimate: (Row) -> CGFloat) -> Int {
        var total: CGFloat = 0
        var count = 0
        for row in rows.reversed() {
            if count >= maximum || (count >= minimum && total >= budget) { break }
            let height = estimate(row)
            total += height.isFinite ? max(0, height) : 0
            count += 1
        }
        return count
    }

    /// 꼬리 어림 높이의 목표: 보이는 높이의 두 배(칸 크기를 아직 모르면 900pt 로 본다). 맨 아래에 붙어 있을 때 보이는 자리는
    /// 늘 꼬리 안이고, 어림이 두 배까지 빗나가도 남는다.
    static func tailBudget(viewportHeight: CGFloat) -> CGFloat {
        max(viewportHeight.isFinite ? viewportHeight : 0, 900) * 2
    }

    /// 글 하나의 낮은 어림 높이: 틀(머리·여백) + 줄바꿈 수 × 18pt. 긴 줄이 접히는 것은 세지 않아 실제보다 작다.
    static func estimatedHeight(body: String, chrome: CGFloat) -> CGFloat {
        var lines = 1
        for byte in body.utf8 where byte == 10 { lines += 1 }
        return chrome + CGFloat(lines) * estimatedLineHeight
    }

    /// 보이는 자리(0..viewportHeight)에 글 행('m:' 로 시작)이나 답 줄('reply-line')이 하나도 걸치지 않았는가.
    /// 보일 행이 없거나(hasRows false) 크기를 모르면 false.
    static func isBlank(frames: [String: CGRect], viewportHeight: CGFloat, hasRows: Bool) -> Bool {
        guard hasRows, viewportHeight.isFinite, viewportHeight > 0, !frames.isEmpty else { return false }
        return !frames.contains { id, frame in
            (id.hasPrefix("m:") || id == replyLineRow) && frame.minY.isFinite && frame.maxY.isFinite && frame.height > 0
                && frame.maxY > 0 && frame.minY < viewportHeight
        }
    }

    /// 대화 칸 크기가 바뀌었다고 볼 만큼 달라졌는가(높이: 위쪽 띠·입력칸·키보드, 너비: Mac 요청판 칸 여닫기·창 크기).
    /// 붙어 있으면 다시 맨 아래로 맞춘다. 0.5pt 안의 흔들림은 무시한다.
    static func resized(from old: CGSize, to new: CGSize) -> Bool {
        guard new.width.isFinite, new.height.isFinite, new.width > 0, new.height > 0 else { return false }
        return abs(old.width - new.width) > 0.5 || abs(old.height - new.height) > 0.5
    }

    /// 답 줄(대화 맨 아래 '… 답을 쓰는 중')의 위치 보고 이름과 scrollTo 이름.
    static let replyLineRow = "reply-line"
    static let replyLineID = "chat-reply-line"
}

/// 빈 화면이 보였을 때 스스로 고치는 순서(값 타입 상태 기계). 한 '빈 화면 동안' 최대 3번, 그 뒤에는 멈추고 기록만 남긴다.
struct ChatBlankHeal: Equatable {
    enum Action: Equatable { case followBottom, restoreReading, jumpToLatest }
    static let limit = 3
    private(set) var attempts = 0
    /// 세 번을 다 썼다(다음 행동 없음). 행이 다시 보이거나 사용자가 잡으면 reset 으로 처음부터.
    var exhausted: Bool { attempts >= Self.limit }

    /// blank 가 아니면 상태를 비우고 nil. blank 이면 다음 행동:
    /// 1번째 = pinned ? .followBottom : (hasReading ? .restoreReading : .followBottom),
    /// 2번째 = .followBottom, 3번째 = .jumpToLatest, 그 뒤 nil.
    mutating func next(blank: Bool, pinned: Bool, hasReading: Bool) -> Action? {
        guard blank else { attempts = 0; return nil }
        guard attempts < Self.limit else { return nil }
        attempts += 1
        switch attempts {
        case 1: return pinned || !hasReading ? .followBottom : .restoreReading
        case 2: return .followBottom
        default: return .jumpToLatest
        }
    }

    mutating func reset() { attempts = 0 }
}

/// 빈 화면 감시의 상태 상자. 몸체를 다시 그리지 않는 참조라(@State 에 한 번 담는다) 스크롤 프레임마다 바꿔도 다시 계산되지 않는다.
@MainActor final class ChatBlankWatch {
    /// 마지막 위치 보고(다시 판정할 때 쓴다).
    var frames: [String: CGRect] = [:]
    var heal = ChatBlankHeal()
    /// 150ms 뒤 다시 판정하는 일. 하나만 돈다.
    var pending: Task<Void, Never>?
    /// 마지막으로 보인 읽던 행(빈 화면이 되면 reading 은 nil 이 되므로 따로 둔다).
    var lastReading: ChatVisibleAnchor?
    /// 감시가 보던 목록(행 수·마지막 행). 바뀌면 고치기 횟수를 처음부터 센다.
    var content: String = ""
    /// 마지막 글 행과 그 높이(같은 행의 높이가 바뀌면 붙어 있을 때 다시 맞춘다).
    var lastRow: (id: String, height: CGFloat)?
    /// 답 줄의 마지막 높이(한 줄 → 두 줄로 바뀌면 붙어 있을 때 다시 맞춘다).
    var replyLineHeight: CGFloat?
    /// 읽던 자리 되돌리기 감시(F6).
    var restoreTask: Task<Void, Never>?
    #if DEBUG
    /// `--chat-probe` 가 마지막으로 남긴 줄(바뀔 때만 남긴다).
    var lastProbe = ""
    #endif

    func cancel() { pending?.cancel(); pending = nil }
    func cancelAll() { cancel(); restoreTask?.cancel(); restoreTask = nil }

    /// 개발 기록. 글 내용은 남기지 않고 행 수·붙어 있음·시도 번호·플랫폼만.
    static let log = Logger(subsystem: "com.iamceo.native", category: "chat-scroll")
    static var platform: String {
        #if os(macOS)
        "mac"
        #else
        "ios"
        #endif
    }
}
