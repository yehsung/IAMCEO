import Foundation

/// 0.4.0 바뀐 파일 화면의 말. 커밋·브랜치 같은 말은 '자세히' 안에서만 쓴다.
enum ChangeText {
    static func title(_ source: ChangeSource) -> String {
        source.kind == .worktree && !source.title.isEmpty ? String(localized: "\(source.title)의 변경") : String(localized: "프로젝트 전체의 변경")
    }
    static func risky(_ files: [ChangeFile]) -> Int { files.filter { !$0.risks.isEmpty }.count }

    /// '파일 12개 · 확인할 것 2개'
    static func summary(_ set: ChangeSet) -> String {
        guard set.total > 0 else { return String(localized: "바뀐 파일이 없어요") }
        let count = risky(set.files), files = String(localized: "파일 \(set.total)개")
        return count > 0 ? files + " · " + String(localized: "확인할 것 \(count)개") : files
    }
    static func scope(_ scope: ChangeScope) -> String {
        switch scope {
        case .open: String(localized: "아직 커밋하지 않은 변경")
        case .unpushed: String(localized: "아직 올리지 않은 변경")
        case .all: String(localized: "작업 전체")
        case .lastMerge: String(localized: "지난번에 반영한 변경")
        default: scope.isTurn ? String(localized: "이 지시가 바꾼 것") : scope.isMerge ? String(localized: "반영할 변경") : String(localized: "바뀐 파일")
        }
    }
    static func risk(_ risk: ChangeRisk) -> String? {
        switch risk {
        case .deleted: String(localized: "지웠어요")
        case .database: String(localized: "데이터베이스 구조를 바꿔요")
        case .env: String(localized: "실행 환경 설정이에요")
        case .dependency: String(localized: "설치하는 패키지가 바뀌어요")
        case .ci: String(localized: "자동 검사·배포 설정이에요")
        case .secret: String(localized: "비밀 값이 들어 있을 수 있어요")
        case .large: String(localized: "5MB가 넘어요")
        case .unknown: nil
        }
    }
    /// 목록의 아랫줄: 확인할 까닭이 있으면 그것부터, 이어서 얼마나 바뀌었는지.
    static func detail(_ file: ChangeFile) -> String {
        var parts = file.risks.compactMap(risk)
        switch file.status {
        case .added: parts.append(String(localized: "새 파일"))
        case .deleted: if !file.risks.contains(.deleted) { parts.append(String(localized: "지웠어요")) }
        case .renamed: parts.append(file.oldPath.map { String(localized: "앞 이름 \(($0 as NSString).lastPathComponent)") } ?? String(localized: "이름이 바뀌었어요"))
        case .type: parts.append(String(localized: "파일 종류가 바뀌었어요"))
        case .modified, .unknown: break
        }
        if let lines = lines(file) { parts.append(lines) }
        if file.shared == true { parts.append(String(localized: "함께 일하던 때 바뀜")) }
        return parts.joined(separator: " · ")
    }
    static func lines(_ file: ChangeFile) -> String? {
        switch (file.added ?? 0, file.removed ?? 0) {
        case (0, 0): nil
        case (let added, 0): String(localized: "\(added)줄 늘어남")
        case (0, let removed): String(localized: "\(removed)줄 빠짐")
        case (let added, let removed): String(localized: "\(added)줄 늘고 \(removed)줄 빠짐")
        }
    }
    /// 줄로 보일 수 없는 파일.
    static func unreadable(_ file: ChangeFile) -> String? {
        switch file.kind {
        case .text, .generated, .image: nil
        case .hidden: String(localized: "비밀 값이 있을 수 있어 내용은 숨겼어요.")
        case .submodule: String(localized: "다른 저장소를 가리키는 폴더예요.")
        case .binary, .unknown:
            switch (file.oldBytes, file.newBytes) {
            case (let old?, let new?): String(localized: "\(fileSizeText(old)) → \(fileSizeText(new)), 미리 볼 수 없는 파일이에요.")
            case (let size?, nil), (nil, let size?): String(localized: "\(fileSizeText(size)), 미리 볼 수 없는 파일이에요.")
            case (nil, nil): String(localized: "미리 볼 수 없는 파일이에요.")
            }
        }
    }
    static func state(_ state: ReviewItemState.State) -> String? {
        switch state {
        case .same: String(localized: "그대로")
        case .changed: String(localized: "바뀜")
        case .gone: String(localized: "없음")
        case .unknown: nil
        }
    }
    static func overlap(_ overlap: ChangeOverlap) -> String {
        overlap.conflict ? String(localized: "\(overlap.with): 파일 \(overlap.files.count)개가 겹쳐 충돌할 수 있어요")
            : String(localized: "\(overlap.with): 같은 파일 \(overlap.files.count)개를 고치고 있어요")
    }
    /// 겹친 파일의 이름. 앞의 셋까지 적는다.
    static func overlapFiles(_ overlap: ChangeOverlap) -> String? {
        guard !overlap.files.isEmpty else { return nil }
        let names = overlap.files.prefix(3).map { ($0 as NSString).lastPathComponent }.joined(separator: ", "), more = overlap.files.count - 3
        return more > 0 ? names + " " + String(localized: "외 \(more)개") : names
    }
    /// 서버가 실행하는 카드의 결과. 아직 답하지 않은 카드는 nil.
    static func card(_ change: DecisionChange) -> String? {
        switch (change.kind, change.state) {
        case (.merge, .running): String(localized: "반영하는 중이에요")
        case (.merge, .done): String(localized: "반영했어요")
        case (.merge, .failed): String(localized: "반영하지 못했어요")
        case (.push, .running), (.pr, .running): String(localized: "GitHub에 올리는 중이에요")
        case (.push, .done), (.pr, .done): String(localized: "GitHub에 올렸어요")
        case (.push, .failed), (.pr, .failed): String(localized: "GitHub에 올리지 못했어요")
        default: nil
        }
    }
    /// 읽지 못한 까닭.
    static func failure(_ error: Error) -> String {
        if let api = error as? APIError {
            if api.code == "changes_stale" { return String(localized: "방금 바뀌었어요. 새로 고쳐 주세요.") }
            if api.code == "changes_timeout" { return String(localized: "변경을 읽는 데 오래 걸려요.") }
            if api.status == 404 { return String(localized: "이제 볼 수 없는 변경이에요.") }
        }
        return friendlyLoadError(error, what: "변경", verb: "읽지")
    }
}

/// 파일 목록의 묶음.
struct ChangeSections: Equatable {
    var risky: [ChangeFile] = [], others: [ChangeFile] = [], generated: [ChangeFile] = []
    init(_ files: [ChangeFile]) {
        for file in files {
            if !file.risks.isEmpty { risky.append(file) } else if file.kind == .generated { generated.append(file) } else { others.append(file) }
        }
    }
    /// 화면에 보이는 차례. '다음 파일'도 이 차례로 간다.
    var ordered: [ChangeFile] { risky + others + generated }
    func next(after path: String) -> ChangeFile? {
        let all = ordered
        guard let at = all.firstIndex(where: { $0.path == path }), all.indices.contains(at + 1) else { return nil }
        return all[at + 1]
    }
}
