import Foundation

/// 위젯 푸시와 실시간 표시의 토큰 등록(PUT·DELETE /api/glance/push). 앱과 확장이 함께 쓴다.
enum GlancePushKind: String, Codable, Sendable { case widget, activity, activityStart = "activity_start" }

struct GlancePushRegistration: Encodable, Sendable, Equatable {
    var deviceId: String
    var kind: GlancePushKind
    var token: String
    var environment: String
    /// 둘은 activity 일 때만, 그때는 꼭.
    var activityId: String? = nil
    var activityStartedAt: Int? = nil
}

struct GlancePushClient: Sendable {
    enum Outcome: Sendable, Equatable {
        case registered
        /// 이 기기에 더 새 활동이 이미 있다: 이 활동은 바로 끝낸다.
        case superseded
        /// 이 서버는 보낼 수 없다(옛 서버이거나 그 환경의 키가 없다).
        case unavailable
        case failed
    }
    let client: GlanceClient
    init?(_ access: GlanceAccess, session: URLSession? = nil) {
        guard access.push != nil else { return nil }
        client = session.map { GlanceClient(access: access, session: $0) } ?? GlanceClient(access: access)
    }

    static func hex(_ token: Data) -> String { token.map { String(format: "%02x", $0) }.joined() }

    func register(_ kind: GlancePushKind, token: Data, activityID: String? = nil, startedAt: Int? = nil) async -> Outcome {
        guard let push = client.access.push, !token.isEmpty else { return .unavailable }
        let body = GlancePushRegistration(deviceId: push.installationID, kind: kind, token: Self.hex(token), environment: push.environment,
                                          activityId: activityID, activityStartedAt: startedAt)
        guard let data = try? JSONEncoder().encode(body), let request = try? client.request("/api/glance/push", method: "PUT", body: data),
              let (answer, response) = try? await client.session.data(for: request) else { return .failed }
        return Self.outcome(status: (response as? HTTPURLResponse)?.statusCode ?? 0, data: answer)
    }
    static func outcome(status: Int, data: Data) -> Outcome {
        struct Answer: Decodable { let state: String }
        switch status {
        case 200..<300: return (try? JSONDecoder().decode(Answer.self, from: data))?.state == "superseded" ? .superseded : .registered
        case 404, 409: return .unavailable
        default: return .failed
        }
    }

    /// 지울 것. `live` 는 실시간 표시 끄기(활동과 시작 토큰), nil 은 이 기기의 것 모두.
    static func removalPath(deviceID: String, kind: String?, activityID: String? = nil) -> String {
        var parts = URLComponents()
        parts.path = "/api/glance/push"
        parts.queryItems = [URLQueryItem(name: "deviceId", value: deviceID)] + (kind.map { [URLQueryItem(name: "kind", value: $0)] } ?? [])
            + (activityID.map { [URLQueryItem(name: "activityId", value: $0)] } ?? [])
        return parts.string ?? parts.path
    }
    /// 그 서버에 등록이 남아 있지 않다고 알 수 있으면 true: 지웠거나, 접속 코드가 거절됐다(서버가 자격과 함께 지운다).
    @discardableResult func remove(_ kind: String?, activityID: String? = nil) async -> Bool {
        guard let push = client.access.push,
              let request = try? client.request(Self.removalPath(deviceID: push.installationID, kind: kind, activityID: activityID), method: "DELETE"),
              let (_, response) = try? await client.session.data(for: request) else { return false }
        return Self.isGone(status: (response as? HTTPURLResponse)?.statusCode ?? 0)
    }
    static func isGone(status: Int) -> Bool { (200..<300).contains(status) || status == 401 }
}
