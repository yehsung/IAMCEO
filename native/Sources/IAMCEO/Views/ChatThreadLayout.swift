import Foundation
import SwiftUI
import os

/// 0.3.1: 대화 목록의 빈 화면 감시 규칙(화면 없이 시험한다).
///
/// LazyVStack 은 그리지 않은 행의 높이를 어림한다. 어림이 실제보다 크면 맨 아래로 따라간 자리에 행이 하나도 없는 빈 꼬리에 멈추고
/// (11-25 Mac 재현: 문서 높이 93372 → 65746), 작으면 맨 아래에 붙어 있다면서 옛 글을 보인다(12-22 재현, 0.2.13 에서도 18번에 1번).
/// 둘 다 화면이 스스로 고친다(`isBlank`·`lostLatest` + `ChatBlankHeal`).
/// 0.3.1 은 맨 아래 글들을 LazyVStack 밖의 VStack 으로 나눴으나, 앞쪽이 어림한 높이를 넘쳐 꼬리와 겹쳐 보여 0.3.2 에서 걷어냈다.
enum ChatThreadLayout {
    /// 빈 화면이 보인 뒤 다시 판정하기까지 기다리는 시간(한 프레임 사이의 순간 빈 화면은 고치지 않는다).
    static let blankRecheck: Duration = .milliseconds(150)
    /// 0.3.4: 새 글을 따라 올라가는 움직임과, 그것이 다 끝났다고 보는 때.
    static let glide: Animation = .spring(duration: 0.36, bounce: 0)
    static let glideTime: Duration = .milliseconds(480)
    /// 읽던 자리로 되돌리는 행의 위치가 이만큼 지나도 보고되지 않으면 그쪽으로 움직인다. restoreTries 번 뒤에는 되돌리기를 푼다.
    static let restoreWatch: Duration = .milliseconds(125)
    static let restoreTries = 16
    /// 0.3.2: 읽던 자리·찾아간 글을 제자리에 맞추는 횟수의 끝(어림이 계속 흔들려도 여기서 멈춘다).
    static let restoreMoveLimit = 8

    /// 보이는 자리(0..viewportHeight)에 글 행('m:' 로 시작)이나 답 줄('reply-line')이 하나도 걸치지 않았는가.
    /// 보일 행이 없거나(hasRows false) 크기를 모르면 false. 0.3.2: 모든 것이 한 LazyVStack 안이라 위치 보고가 하나도 없는 것도 빈 화면이다.
    static func isBlank(frames: [String: CGRect], viewportHeight: CGFloat, hasRows: Bool) -> Bool {
        guard hasRows, viewportHeight.isFinite, viewportHeight > 0 else { return false }
        return !frames.contains { id, frame in
            (id.hasPrefix("m:") || id == replyLineRow) && frame.minY.isFinite && frame.maxY.isFinite && frame.height > 0
                && frame.maxY > 0 && frame.minY < viewportHeight
        }
    }

    /// 0.5.1: 이 행이 화면 안에 다 보이는가(반올림으로 생기는 1pt 는 봐준다).
    static func showsWhole(_ frame: CGRect?, viewportHeight: CGFloat) -> Bool {
        guard let frame, frame.height > 0, viewportHeight > 0 else { return false }
        return frame.minY >= -1 && frame.maxY <= viewportHeight + 1
    }

    /// 0.3.2: 맨 아래에 붙어 있다는데 마지막 글이 보이지 않는가(붙어 있을 때만 부른다). 옛 글에 멈췄거나 답 줄만 떠 있는 화면이다
    /// (답 줄과 아래 여백은 100pt 안쪽이라 붙어 있으면 마지막 글이 늘 함께 보인다).
    static func lostLatest(frames: [String: CGRect], viewportHeight: CGFloat, lastRow: String?) -> Bool {
        guard let lastRow, viewportHeight.isFinite, viewportHeight > 0 else { return false }
        guard let frame = frames[lastRow], frame.minY.isFinite, frame.maxY.isFinite, frame.height > 0 else { return true }
        return frame.maxY <= 0 || frame.minY >= viewportHeight
    }

    /// 0.3.2: 아직 배치되지 않은 행(target)으로 가려면 움직일 거리(위로 음수). 보이는 행이 없거나 순서를 모르면 0.
    static func stepToward(_ target: String, rows: [String], frames: [String: CGRect], viewportHeight: CGFloat) -> CGFloat {
        guard viewportHeight.isFinite, viewportHeight > 0, let goal = rows.firstIndex(of: target) else { return 0 }
        let shown = rows.indices.filter { frames[rows[$0]] != nil }
        guard let first = shown.first, let last = shown.last else { return 0 }
        if goal < first { return -viewportHeight * 0.8 }
        return goal > last ? viewportHeight * 0.8 : 0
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

/// 빈 화면이 보였을 때 스스로 고치는 순서(값 타입 상태 기계). 한 '빈 화면 동안' 최대 6번, 그 뒤에는 멈추고 기록만 남긴다.
/// 0.3.3: 예전에는 0.5초 안에 세 번을 다 쓰고 포기했다. 기기가 바쁘면 새로 만든 목록이 자리를 잡기 전이라 빈 채로 남았다(12-22 iPhone 시험
/// 12번 중 1번). 네 번째부터는 기다리는 시간을 늘리며 목록 새로 만들기와 최신으로 가기를 번갈아 한다.
struct ChatBlankHeal: Equatable {
    enum Action: Equatable { case followBottom, restoreReading, rebuild, jumpToLatest }
    static let limit = 6
    private(set) var attempts = 0
    /// 여섯 번을 다 썼다(다음 행동 없음). 행이 다시 보이거나 사용자가 잡으면 reset 으로 처음부터.
    var exhausted: Bool { attempts >= Self.limit }

    /// blank 가 아니면 상태를 비우고 nil. blank 이면 다음 행동:
    /// 1번째 = pinned ? .followBottom : (hasReading ? .restoreReading : .followBottom),
    /// 2번째 = .rebuild(0.3.2: 굳은 목록은 굴려도 돌아오지 않는다), 그 뒤 = .jumpToLatest 와 .rebuild 를 번갈아, limit 뒤 nil.
    mutating func next(blank: Bool, pinned: Bool, hasReading: Bool) -> Action? {
        guard blank else { attempts = 0; return nil }
        guard attempts < Self.limit else { return nil }
        attempts += 1
        switch attempts {
        case 1: return pinned || !hasReading ? .followBottom : .restoreReading
        default: return attempts.isMultiple(of: 2) ? .rebuild : .jumpToLatest
        }
    }

    /// 다음 판정까지 기다리는 시간: 세 번째까지는 150ms, 그 뒤 300·600·1200ms.
    var wait: Duration { ChatThreadLayout.blankRecheck * (1 << max(0, attempts - 2)) }

    mutating func reset() { attempts = 0 }
}

/// 위치 보고 안에서 하는 일의 횟수 제한. 그 일이 다시 위치 보고를 부르면 끝없이 돌 수 있어, 보고가 잇달아 오는 동안 `limit` 번까지만 한다.
/// 부르는 것이 `quiet` 만큼 그치면 새 일로 보고 처음부터 센다. 거절한 때도 부른 것으로 치므로 도는 고리는 다시 살아나지 않는다.
struct ChatBurst: Equatable {
    static let quiet: Duration = .milliseconds(400)
    let limit: Int
    private(set) var count = 0
    private var last: ContinuousClock.Instant?

    init(limit: Int) { self.limit = limit }

    mutating func allows(now: ContinuousClock.Instant = .now) -> Bool {
        if let last, last.duration(to: now) > Self.quiet { count = 0 }
        last = now
        guard count < limit else { return false }
        count += 1
        return true
    }
    /// 부르지 않았어도 지금까지 이어진 것으로 친다(우리가 한 움직임 뒤의 위치 보고를 새 일로 세지 않게).
    mutating func touch(now: ContinuousClock.Instant = .now) { last = now }
    mutating func reset() { count = 0 }
}

/// 위치 보고 안에서 맨 아래로 맞추기. 잇달아 48번까지는 바로 맞춘다: 0.3초 남짓한 카드의 움직임(120Hz 로 40프레임)은 끝까지 따라간다.
/// 넘으면 부르는 것이 `ChatBurst.quiet` 만큼 그친 뒤 마무리를 한 번만 한다. 마무리도 새 위치 보고를 부르므로, 그 보고로 또 예약하면
/// 느린 되풀이가 된다. 마무리 표시는 다시 조용해지거나, 글 목록이 바뀌거나, 사람이 넘기면(reset) 지운다.
struct ChatFollow: Equatable {
    enum Step: Equatable {
        /// 바로 맞춘다.
        case now
        /// 그친 뒤의 마무리를 (다시) 예약한다.
        case settle
        /// 마무리까지 했다. 아무것도 하지 않는다.
        case rest
    }
    private var burst = ChatBurst(limit: 48)
    private var settled = false

    mutating func next(now: ContinuousClock.Instant = .now) -> Step {
        if burst.allows(now: now) { settled = false; return .now }
        return settled ? .rest : .settle
    }
    /// 예약한 마무리가 화면을 옮기기 바로 전에 부른다.
    mutating func settle(now: ContinuousClock.Instant = .now) { settled = true; burst.touch(now: now) }
    mutating func reset() { burst.reset(); settled = false }
}

/// 빈 화면 감시의 상태 상자. 몸체를 다시 그리지 않는 참조라(@State 에 한 번 담는다) 스크롤 프레임마다 바꿔도 다시 계산되지 않는다.
@MainActor final class ChatBlankWatch {
    /// 0.3.4: 새 글을 따라 부드럽게 올라가는 중인가. 끝내기를 놓쳐도 시간이 지나면 스스로 꺼진다(맨 아래 따라가기가 멈춘 채 남지 않게).
    /// 붙어 있는 동안 남긴 마지막 두 자리와, 그 둘을 번갈아 쓴 횟수(ChatConversation.savePosition).
    private var saved: [ChatHistoryAnchor?] = []
    private var flipCount = 0
    /// 최근에 쓴 두 값을 네 번 넘게 오가면 true. 다른 값이 오면 처음부터 센다.
    func flips(to value: ChatHistoryAnchor?) -> Bool {
        if saved.contains(value) { flipCount += 1 } else { flipCount = 0; saved = saved.suffix(1) + [value] }
        return flipCount > 4
    }
    /// 붙어 있는 동안 자리를 잇달아 남기는 횟수. 이 쓰기는 대화 몸체를 다시 계산시켜 새 위치 보고를 부른다. 위의 두 값 번갈기만 막으면
    /// 값이 셋 이상이거나 조금씩 다를 때 끝없이 돈다. 아예 쓰지 않으면 긴 대화가 빈 화면으로 굳으므로(12-22) 몇 번은 쓴다.
    var pinnedWrites = ChatBurst(limit: 12)
    private var glideUntil: ContinuousClock.Instant?
    var gliding: Bool { glideUntil.map { ContinuousClock.now < $0 } ?? false }
    func beginGlide() { glideUntil = ContinuousClock.now.advanced(by: ChatThreadLayout.glideTime + .milliseconds(120)) }
    func endGlide() { glideUntil = nil }
    /// 맨 아래로 굴린 뒤의 확인(하나만 돈다).
    var settle: Task<Void, Never>?
    /// 손으로 넘기는 동안 미룬 '읽던 자리 남기기'(하나만 돈다).
    var save: Task<Void, Never>?
    /// 이번 되돌리기에서 맞춘 횟수.
    var restoreMoves = 0
    /// 위치 보고 안에서 맨 아래로 다시 맞추기와, 읽던 자리를 지키려고 옮긴 횟수.
    var follows = ChatFollow()
    var holds = ChatBurst(limit: 48)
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
    /// 행의 마지막 폭(오른쪽 칸을 여닫으면 바뀐다).
    var rowWidth: CGFloat = 0
    /// 답 줄의 마지막 높이(한 줄 → 두 줄로 바뀌면 붙어 있을 때 다시 맞춘다).
    var replyLineHeight: CGFloat?
    /// 읽던 자리 되돌리기 감시(F6).
    var restoreTask: Task<Void, Never>?
    #if DEBUG
    /// `--chat-probe` 가 마지막으로 남긴 줄(바뀔 때만 남긴다).
    var lastProbe = ""
    #endif

    func cancel() { pending?.cancel(); pending = nil }
    func cancelAll() { cancel(); restoreTask?.cancel(); restoreTask = nil; settle?.cancel(); settle = nil; save?.cancel(); save = nil }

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
