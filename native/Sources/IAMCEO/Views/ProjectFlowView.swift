import SwiftUI

/// 0.4.0 프로젝트마다 고르는 기능: 프로젝트 설정의 스위치 묶음. 서버가 아는 기능만 줄이 있다.
/// 저장은 설정 창의 '저장'이 바뀐 칸만 보낸다(ProjectFlowPatch).
struct ProjectFlowField: View {
    @Environment(AppStore.self) private var store
    @Binding var flow: ProjectFlow

    var body: some View {
        let features = store.serverFeatures
        SetupField(String(localized: "일하는 방식")) {
            VStack(alignment: .leading, spacing: 12) {
                if features.interject {
                    toggle(String(localized: "일하는 중에도 메시지 전하기"), store.calling(String(localized: "하던 작업 하나가 끝나면 대표님 메시지를 바로 읽어요")), \.interject)
                }
                if features.provisionalDecisions {
                    toggle(String(localized: "추천안으로 먼저 시작"), String(localized: "답이 없으면 되돌릴 수 있는 일만 먼저 해 둬요"), \.provisional)
                    if flow.provisional {
                        HStack(spacing: 12) {
                            Text("기다리는 시간").font(SetupFont.value).foregroundStyle(CE.ink2)
                            Spacer(minLength: 0)
                            SetupMenu(Self.waitLabel(flow.provisionalWaitMinutes), compact: true, label: String(localized: "기다리는 시간")) {
                                ForEach(Self.waitChoices(flow.provisionalWaitMinutes), id: \.self) { minutes in
                                    Toggle(Self.waitLabel(minutes), isOn: menuCheck(flow.provisionalWaitMinutes == minutes) { flow.provisionalWaitMinutes = minutes })
                                }
                            }
                            .frame(width: isMac ? 120 : 128)
                        }
                    }
                }
                if features.checkpoints {
                    toggle(String(localized: "되돌리기 지점 남기기"), String(localized: "일하기 전 파일을 남겨 두고 필요하면 되돌려요"), \.checkpoints)
                }
                if features.programs {
                    toggle(String(localized: "프로그램 켜 두기"), String(localized: "개발 서버처럼 계속 도는 프로그램을 팀이 켜 둬요"), \.programs)
                }
                if features.github {
                    toggle(String(localized: "GitHub 연결"), flow.githubRepo ?? String(localized: "올리기 전에는 결재로 물어봐요"), \.github)
                }
            }
        }
    }

    private func toggle(_ title: String, _ detail: String, _ key: WritableKeyPath<ProjectFlow, Bool>) -> some View {
        Toggle(isOn: Binding(get: { flow[keyPath: key] }, set: { flow[keyPath: key] = $0 })) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(SetupFont.value).foregroundStyle(CE.ink)
                    Text(detail).font(SetupFont.hint).foregroundStyle(CE.ink2).fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
        }
        .settingsSwitch()
    }

    /// 이 서버에 켤 수 있는 것이 하나라도 있는가. 없으면 묶음을 그리지도, 설정을 읽지도 않는다.
    static func offered(_ features: ServerFeatures) -> Bool {
        features.interject || features.provisionalDecisions || features.checkpoints || features.programs || features.github
    }
    /// 정해 둔 시간과, 서버에 저장된 다른 값(목록에 없어도 보인다).
    static func waitChoices(_ current: Int) -> [Int] { Array(Set([10, 30, 60, 120, 240, current])).sorted() }
    static func waitLabel(_ minutes: Int) -> String {
        minutes >= 60 && minutes % 60 == 0 ? String(localized: "settings.hours", defaultValue: "\(minutes / 60)시간") : String(localized: "\(minutes)분")
    }
}
