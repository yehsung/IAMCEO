import Foundation
import Observation

// 0.4.0: 비서 없이 쓰던 사람이 새 판에서 처음 만나는 것들. 안내 카드, 비서가 아직 답할 수 없을 때의 할 일, 옛 서버에 붙었을 때의 안내.
// 새 모양은 서버가 capabilities.secretaryAlways 를 답했을 때만 보인다. 옛 서버에서는 지금 화면 그대로이고 안내 한 줄만 더해진다.

extension SecretarySetup {
    /// 비서가 대표의 손을 기다린다(카드가 뜬다).
    var blocks: Bool { state == .needsAI || state == .failed }
}

/// 비서의 형편과 할 일의 문구 한곳.
enum SecretarySetupText {
    static func title(_ setup: SecretarySetup) -> String {
        switch setup.state {
        case .starting: String(localized: "비서를 부르는 중이에요")
        case .needsAI: String(localized: "비서가 쓸 AI가 필요해요")
        case .failed: String(localized: "비서를 시작하지 못했어요")
        case .unknown: ""
        }
    }
    static func detail(_ setup: SecretarySetup) -> String {
        switch setup.state {
        case .needsAI:
            let kept = String(localized: "보내신 글은 그때 전해 드려요.")
            return (setup.reason == .notInstalled
                ? String(localized: "Mac에 \(providerFullName(setup.cli))를 설치하면 비서가 곧 시작해요.")
                : String(localized: "Mac에서 \(providerName(setup.cli))에 로그인하면 비서가 곧 시작해요.")) + " " + kept
        case .failed:
            let reason = setup.error?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            // 까닭만 적으면 보낸 글이 어떻게 되는지 알 수 없다. 늘 뒤에 붙인다(까닭 글은 마침표 없이 끝날 때가 많아 줄을 나눈다).
            return (reason.isEmpty ? "" : friendlyError(reason) + "\n") + String(localized: "보내신 글은 그대로 있고, 저절로 다시 해 봐요.")
        case .starting, .unknown: return ""
        }
    }
    /// 그 AI 를 만든 회사로 무엇이 가는지. 모르는 AI 면 회사 이름 없이 말한다.
    static func sends(_ cli: String) -> String {
        switch cli {
        case "gemini": String(localized: "대화와 진행 상황이 Google로 전송돼요")
        case "claude": String(localized: "대화와 진행 상황이 Anthropic으로 전송돼요")
        case "codex": String(localized: "대화와 진행 상황이 OpenAI로 전송돼요")
        default: String(localized: "대화와 진행 상황이 이 AI를 만든 회사로 전송돼요")
        }
    }
    /// 쓴 적 없는 AI 로 바꾸기 전에 묻는 글.
    static func consent(_ cli: String) -> String {
        switch cli {
        case "gemini": String(localized: "Gemini로 바꾸면 비서와 나누는 대화와 이 프로젝트의 진행 상황이 Google로 전송돼요.")
        case "claude": String(localized: "Claude로 바꾸면 비서와 나누는 대화와 이 프로젝트의 진행 상황이 Anthropic으로 전송돼요.")
        case "codex": String(localized: "Codex로 바꾸면 비서와 나누는 대화와 이 프로젝트의 진행 상황이 OpenAI로 전송돼요.")
        default: String(localized: "비서와 나누는 대화와 이 프로젝트의 진행 상황이 이 AI를 만든 회사로 전송돼요.")
        }
    }
    /// 새 프로젝트의 비서 AI 처음 값이 Gemini 가 아닌 까닭. 로그인만 하면 되는 때만 말한다.
    static var geminiSignedOut: String { String(localized: "Gemini는 로그인이 필요해서 PM과 같은 AI로 골라 두었어요.") }
    static func switchTo(_ cli: String) -> String { String(localized: "\(providerName(cli))로 바꾸기") }
}

/// '이제 비서에게 말하면 돼요' 카드의 문구.
enum SecretaryIntroText {
    static var title: String { String(localized: "이제 비서에게 말하면 돼요") }
    static var body: String { String(localized: "하고 싶은 일을 말씀하시면 비서가 PM에게 맡기고, 결과와 결재를 여기서 알려 드려요.") }
    static var kept: String { String(localized: "지난 대화와 하던 일은 그대로예요. 위로 올리면 볼 수 있어요.") }
    static var leadRules: String { String(localized: "직접 고쳐 두신 총괄 규칙은 PM에게 저절로 옮겨지지 않았어요.") }
    /// 앱은 지금 보는 프로젝트의 비서만 안다. 프로젝트가 여럿이면 이 프로젝트의 이야기라고 밝힌다.
    static func ai(_ cli: String, several: Bool) -> String {
        several ? String(localized: "이 프로젝트의 비서는 \(providerName(cli))로 일해요.") : String(localized: "비서는 지금 쓰고 계신 \(providerName(cli))로 일해요.")
    }
}

/// 비서가 쓸 AI 를 고르는 규칙(앱 쪽). 고를 수 있는 것과, 먼저 물어야 하는 것을 가른다.
struct SecretaryAIChoices: Equatable {
    /// 바로 바꿔도 되는 AI(이 프로젝트에서 이미 쓴 것).
    var familiar: [String] = []
    /// 바꾸면 대화가 새 회사로 가는 AI.
    var fresh: [String] = []
    var isEmpty: Bool { familiar.isEmpty && fresh.isEmpty }

    /// 로그인이 필요한 때는 서버가 된다고 확인한 AI 만 보인다. 시작하지 못한 때는 서버가 목록을 주지 않으므로, 이 Mac 에 깔려 있고
    /// 로그인이 빠졌다고 알려지지 않은 AI 를 보인다. `team` 은 이 프로젝트의 팀이 쓰는 AI 다.
    static func resolve(_ setup: SecretarySetup, offered: [String], team: Set<String>, missing: (String) -> Bool, signedOut: (String) -> Bool) -> SecretaryAIChoices {
        switch setup.state {
        case .needsAI:
            return SecretaryAIChoices(familiar: setup.used.filter { $0 != setup.cli }, fresh: setup.offer.filter { $0 != setup.cli && !setup.used.contains($0) })
        case .failed:
            let known = team.union(setup.used)
            let open = offered.filter { $0 != setup.cli && !missing($0) && !signedOut($0) }
            return SecretaryAIChoices(familiar: open.filter(known.contains), fresh: open.filter { !known.contains($0) })
        case .starting, .unknown: return SecretaryAIChoices()
        }
    }
}

extension AppStore {
    /// 비서가 아직 답할 수 없는 까닭. 옛 서버, 보관함, 연결이 끊긴 동안, 모르는 상태면 nil.
    var secretarySetup: SecretarySetup? {
        guard serverSecretaryAlways, !isArchive, !showsOffline, let setup = projectSecretary?.setup, setup.state != .unknown else { return nil }
        return setup
    }

    /// 안내 카드를 보일 때인가. 비서가 막혀 있으면 할 일 카드가 먼저이고, 대화가 비어 있으면 첫 만남 화면이 대신한다.
    var showsSecretaryIntro: Bool {
        guard serverSecretaryAlways, !secretaryIntroClosed, bootstrap?.secretaryIntro == true, projectSecretary != nil, !isArchive, !showsOffline,
              secretarySetup?.blocks != true else { return false }
        return !messages.isEmpty
    }
    /// 카드를 닫는다. 서버에 적지 못해도 이번 연결에서는 다시 띄우지 않는다.
    func closeSecretaryIntro() async {
        guard !secretaryIntroClosed else { return }
        secretaryIntroClosed = true
        try? await api?.seeSecretaryIntro()
    }

    /// 비서를 거치지 않고 말할 수 있는 PM. 명부에 없거나 그 AI 도 쓸 수 없으면 nil(단추를 뺀다).
    var directPM: Member? {
        guard let id = secretaryPMID, let pm = members.first(where: { $0.id == id }), !cliMissing(pm.cli), !CLIInstall.signedOut(pm.cli, runtime: runtime) else { return nil }
        if let setup = secretarySetup, setup.state == .needsAI, setup.cli == pm.cli { return nil }
        return pm
    }
    /// 옛 실행기의 세션에 남아 있어 일을 시작할 수 없는 PM.
    var stalledPM: Member? {
        guard serverSecretaryAlways, !isArchive, !showsOffline, let id = secretaryPMID, let pm = members.first(where: { $0.id == id }),
              let backend = pm.backend, backend != "core", pm.sessionId != nil || pm.paneId != nil else { return nil }
        return pm
    }
    /// 모든 프로젝트에 비서가 있는 서버인데 이 프로젝트에는 아직 없다(서버가 비서로 바꾸지 못했다). 그동안은 총괄이 답한다.
    /// 둘러보기 샘플의 다른 프로젝트는 비서 없이 만들어 둔 이야기라, 실패했다고 말하지 않는다.
    var secretaryNotArrived: Bool {
        serverSecretaryAlways && sampleServer?.opening != .assistant && !isArchive && !showsOffline && hasState && projectIsHq == false && projectArchived != true && projectSecretary == nil
    }

    var secretaryAIAction: String { "secretary-ai:\(selectedProjectID ?? "")" }
    var changingSecretaryAI: Bool { pendingActions.contains(secretaryAIAction) }
    /// 비서가 쓸 AI 를 바꾸거나(cli), 지금 AI 로 다시 시작해 본다(같은 cli). nil 이면 서버가 고른다. 실패하면 까닭이 위쪽 띠에 보인다.
    @discardableResult func changeSecretaryAI(to cli: String?) async -> Bool {
        guard let projectID = selectedProjectID else { return false }
        return await mutate(secretaryAIAction) { api in try await api.setSecretaryAI(projectID: projectID, cli: cli) } != nil
    }
    /// 비서를 끌 수 없다는 거절(409 secretary_always_on): 붙어 있는 동안 서버가 새 버전으로 바뀐 것이다. 능력 값을 다시 읽고 할 말을 돌려준다.
    func settleSecretaryRefusal(_ failure: APIError) async -> String? {
        guard failure.code == "secretary_always_on" else { return nil }
        await discoverCapabilities(force: true)
        return String(localized: "서버가 새 버전으로 바뀌어 비서 설정을 다시 읽었어요. 확인한 뒤 다시 저장해 주세요.")
    }
    /// 막힌 비서에게 고를 수 있는 AI.
    func secretaryAIChoices(_ setup: SecretarySetup) -> SecretaryAIChoices {
        .resolve(setup, offered: offeredCLIs.map(\.rawValue), team: Set(members.filter { $0.kind != "secretary" }.map(\.cli)),
                 missing: { cliMissing($0) }, signedOut: { CLIInstall.signedOut($0, runtime: runtime) })
    }
    /// 안내 카드의 'Gemini로 바꾸기': 비서도 팀도 Gemini 를 쓰지 않는데 이 Mac 에서 바로 쓸 수 있다고 서버가 알려 준 때만.
    var offersGeminiSecretary: Bool {
        guard let mode = projectSecretary, mode.cli != "gemini", !members.contains(where: { $0.cli == "gemini" }),
              !members.isEmpty else { return false }
        return geminiReady
    }
    /// 이 Mac 에서 Gemini 를 바로 쓸 수 있다고 서버가 분명히 알려 주었는가. 로그인 기록(login)으로는 알 수 없어, 계정을 읽어 본 답(ready)만 믿는다.
    private var geminiReady: Bool {
        guard offeredCLIs.contains(.gemini), let gemini = runtime?.providers["gemini"] else { return false }
        return gemini.installed && gemini.ready == "ready"
    }
    /// Gemini 를 바로 쓸 수 있는지 서버에 묻는다(새 프로젝트 창과 안내 카드가 뜰 때). 서버가 그 자리에서 읽지 못했으면 잠시 뒤 한 번만 더 묻는다.
    func learnGeminiReadiness() async {
        guard serverSecretaryAlways else { return }
        await readDiagnostics()
        guard let gemini = runtime?.providers["gemini"], gemini.installed, gemini.ready == nil else { return }
        try? await Task.sleep(for: .seconds(4))
        guard !Task.isCancelled else { return }
        await readDiagnostics()
    }
    /// 새 프로젝트의 '비서가 쓸 AI' 처음 값: 바로 쓸 수 있는 Gemini, 아니면 PM 과 같은 AI.
    func startingSecretaryCLI(pm: String) -> String { geminiReady ? "gemini" : pm }
    /// 처음 값이 Gemini 가 아닌 까닭. Gemini 가 깔려 있는데 로그인만 빠졌을 때만 있다.
    func startingSecretaryNote(pm: String) -> String? {
        guard pm != "gemini", !geminiReady, offeredCLIs.contains(.gemini), CLIInstall.signedOut("gemini", runtime: runtime) else { return nil }
        return SecretarySetupText.geminiSignedOut
    }
}

/// 새 앱이 옛 서버에 붙었을 때의 한 줄. 막지 않고 알리기만 한다. 닫으면 앱을 새 판으로 올릴 때까지 나오지 않는다.
@MainActor @Observable final class SecretaryServerNotice {
    static let shared = SecretaryServerNotice()
    private static let key = "iamceo.secretaryServerNotice.closed.v1"
    private(set) var closedVersion: String?
    @ObservationIgnored private let defaults: UserDefaults?
    init(defaults: UserDefaults? = .standard) { self.defaults = defaults; closedVersion = defaults?.string(forKey: Self.key) }

    func close(version: String = AppVersion.version) {
        closedVersion = version
        defaults?.set(version, forKey: Self.key)
    }

    static var text: String { String(localized: "Mac의 IAMCEO를 업데이트하면 비서와 이야기할 수 있어요.") }
    static var guide: URL {
        URL(string: "https://github.com/yehsung/IAMCEO/blob/main/docs/guide/upgrade-backup-uninstall\(AppLanguage.current == .en ? ".en" : "").md")!
    }

    /// 옛 서버라고 분명히 안 때만, 비서와 이미 말하고 있지 않은 화면에서 보인다.
    func shows(_ store: AppStore, version: String = AppVersion.version) -> Bool {
        Self.old(store) && closedVersion != version && store.hasState && !store.chatFirst && !store.isArchive
    }
    /// 샘플 서버는 앱 안에 있어 업데이트할 것이 없다. 견본(`--arrival old-server`)에서만 보인다.
    private static var inSample: Bool {
        #if DEBUG
        SampleArrival.launch == .oldServer
        #else
        false
        #endif
    }
    static func old(_ store: AppStore) -> Bool {
        (!store.isDemo || inSample) && store.serverCapabilitiesAnswered && !store.serverSecretaryAlways && store.connectionStatus == .connected && !store.showsOffline && !store.isRestarting
    }
}

extension Router {
    /// 'PM에게 직접 말하기'. 팀 칸이 있으면 그 칸의 입력칸을 펴고, 없앤 화면이면 받는 이를 PM 으로 둔다.
    func speakToPM() {
        guard let store, let id = store.secretaryPMID else { return }
        if store.roomsHidden { writeDirectly(to: id); return }
        move { self.openChat(id); self.teamComposerOpen = true; self.focusComposer &+= 1 }
    }
}
