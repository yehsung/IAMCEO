import Foundation

extension AppStore {
    /// 지금 보는 프로젝트의 비서가 다른 AI 를 쓰거나 한도를 기다리는 상태. 평소이거나 이 기능을 모르는 서버면 nil.
    var secretaryAiSwitch: SecretaryAiSwitch? {
        guard serverFeatures.secretaryAutoSwitch, !isArchive, let value = projectSecretary?.aiSwitch, value.known else { return nil }
        return value
    }
    /// 그 상태의 버튼을 보일 수 있는가. 비서가 시작하지 못했다는 카드가 있으면 그것이 먼저다.
    var offersAiSwitchActions: Bool { secretaryAiSwitch != nil && secretarySetup?.blocks != true }

    /// 스위치를 끄면 원래 AI 로 돌아갈 비서들.
    var switchedSecretaries: [SecretaryAiSwitchSummary] {
        guard serverFeatures.secretaryAutoSwitch else { return [] }
        return (bootstrap?.projects ?? []).compactMap(\.secretaryAiSwitch)
    }
    /// 옮겨 갈 다른 AI 가 있는가: 설치되고 로그인된 AI 가 둘 이상. 아직 확인하지 못했으면 있다고 본다(서버가 다시 가린다).
    var hasOtherSecretaryAI: Bool {
        offeredCLIs.filter { !cliMissing($0.rawValue) && !CLIInstall.signedOut($0.rawValue, runtime: runtime) }.count > 1
    }

    private func aiSwitchKey(_ project: String) -> String { "secretary-ai:\(project)" }
    var pressingAiSwitch: Bool { selectedProjectID.map { pendingActions.contains(aiSwitchKey($0)) } ?? false }

    /// 전환 글과 한도 카드의 버튼. 그사이 다른 기기에서 바뀌었으면 서버가 거절하고(409) 화면은 새 상태를 다시 읽는다.
    @discardableResult
    func pressAiSwitch(_ action: SecretaryAiSwitchRequest.Action, cli: String? = nil, episode: String) async -> Bool {
        guard let project = selectedProjectID, secretaryAiSwitch?.episode == episode else { return false }
        let request = SecretaryAiSwitchRequest(episode: episode, action: action, cli: cli)
        return await mutate(aiSwitchKey(project)) { api in try await api.switchSecretaryAI(projectID: project, request: request) } != nil
    }
}
