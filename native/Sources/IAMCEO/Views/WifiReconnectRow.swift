import SwiftUI

/// 설정 › 연결: 서버 Mac 의 Wi-Fi 가 불안정하면 서버가 껐다 켠다(server/network-guard.ts). 누르면 바로 저장한다.
/// 이 칸을 모르는 옛 서버에서는 그리지 않는다.
struct WifiReconnectRow: View {
    @Environment(AppStore.self) private var store
    /// 저장하는 동안 보일 값.
    @State private var pending: Bool?
    @State private var error: String?

    var body: some View {
        if let saved = store.bootstrap?.settings.wifiReconnect {
            RowDivider(inset: 0)
            SettingsRow(String(localized: "Wi-Fi 자동 재연결"), hint: error ?? String(localized: "서버 Mac의 Wi-Fi가 불안정하면 껐다 켜서 다시 연결합니다"),
                        hintTone: error == nil ? CE.ink2 : CE.danger, hintBelowOnPhone: true) {
                Toggle("Wi-Fi 자동 재연결", isOn: Binding(get: { pending ?? saved }, set: { save($0) }))
                    .labelsHidden().settingsSwitch()
            }
            .disabled(!store.canWrite || pending != nil)
            .layoutProbe("wifi-reconnect")
        }
    }

    private func save(_ on: Bool) {
        pending = on; error = nil
        Task { error = await store.saveWifiReconnect(on); pending = nil }
    }
}
