import Foundation
import os

/// 샘플 모드의 가짜 서버(F8). '샘플로 둘러보기'(iPhone)와 `--demo`(Mac)의 AppStore 는 실제 서버에 붙을 때와 같은 길로
/// 연결·동기화·대화 페이지·쓰기를 하고, 그 요청을 이 서버가 기기 안에서 받는다. 화면 코드는 샘플인지 모르고 그대로 돈다.
///
/// - 자료: `SampleWorkspaceData.json`(서버 시험 tests/sample-workspace.test.ts 가 실제 서버 응답으로 만든다). 불러올 때 모든 시각을
///   '지금' 기준으로 옮겨, 언제 열어도 방금 일하던 팀으로 보인다.
/// - 언어(0.2.5 W): 앱 화면이 영어면 같은 회사·같은 흐름의 영어 자료(`SampleWorkspaceData.english`)로 답하고, 샘플 서버가 지어내는
///   글(팀장의 답글, 활동 줄, 다시 연 결재의 메모)도 영어로 쓴다. 언어는 샘플을 열 때 정해 샘플을 나갈 때까지 그대로다.
/// - 쓰기: 보내기, 결재 답, 할 일 끝내기·정리, 설정, 팀장 모델, 첨부 올리기를 메모리에서만 받는다. 앱을 끄거나 샘플을 나가면 사라진다.
/// - 바깥으로 나가는 길이 없다: 요청은 `SampleURLProtocol`(이 세션의 유일한 프로토콜)이 모두 받고, 다른 주소는 거절한다.
///   주소는 예약된 `.invalid` 이름이라 잘못 새어도 어디에도 닿지 않는다. 실시간 연결도 소켓을 열지 않고 이 서버가 직접 프레임을 넣는다.
final class SampleServer: @unchecked Sendable {
    static let host = "sample.iamceo.invalid"
    static let endpoint = "https://\(host)"
    /// 샘플의 '접속 코드'. 이 서버만 받는다(어디에도 저장하지 않는다).
    static let accessCode = "sample"
    static let headerName = "X-IAMCEO-Sample"

    typealias Object = [String: Any]
    /// 맨 앞에 무엇을 열어 두는가. `classic`: 비서 모드가 꺼진 결제 프로젝트(`--demo`). `assistant`: '샘플로 둘러보기'와 `--tour` 가 여는 비서 모드
    /// 프로젝트(SampleStory)이고, 결제 프로젝트는 그다음에 그대로 있다.
    enum Opening: Sendable { case classic, assistant }
    struct Reply { var status = 200; var headers = ["Content-Type": "application/json"]; var body = Data() }

    let id = UUID().uuidString
    /// 이 샘플의 자료와 지어내는 글의 언어(W). 샘플을 열 때의 앱 화면 언어.
    let language: AppLanguage
    private let lock = NSLock()
    private let epoch = "sample"
    let opening: Opening
    private var seq = 1
    private var bootstrap: Object
    private var capabilities: Any
    private var models: Any
    private var runtime: Any
    private var settingsRevision: Int
    private var projects: [String: Project] = [:]
    private var files: [String: Object]
    private var artifacts: [String: String]
    /// 시안 화면이 여는 render=1 문서와 그 정책 머리글(실제 서버 응답 그대로).
    private var artifactDocuments: [String: String]
    private var artifactPolicy: String
    private var blobs: [String: (mime: String, data: Data)] = [:]
    private var uploads: [String: Object] = [:]
    private var usage: [String: Any]
    private var sockets: [UUID: SampleRealtimeTransport] = [:]
    private var activitySeq = 1000
    private var captured: [URLRequest] = []
    /// 0.3.1: 비서 모드 견본 프로젝트의 요청판(GET /api/projects/:id/requests)과 결정 기록. seedSecretaryProject 가 채운다.
    private var ownerRequests: [String: Object] = [:]
    /// 0.3.5: 요청 id → 항목 목록. 견본에 넣은 때만 있다.
    private var requestItems: [String: Object] = [:]
    #if DEBUG
    /// 0.5.1 화면 견본(`--many-tasks`)과 시험: 여러 일을 시킨 요청이 많은 목록.
    private var manyTasks = SampleManyTasks.launch
    func seedManyTasks(_ kind: SampleManyTasks, now: Date = Date()) {
        lock.withLock { manyTasks = kind; seedSecretaryProjectLocked(now: now, ending: .choices, items: true, records: false) }
    }
    #endif
    private var secretaryRules: [String: [Object]] = [:]
    /// 0.3.1(R3): 결정 기록의 지난 기록(?history=1).
    private var secretaryPastRules: [String: [Object]] = [:]
    /// 0.4.0: 이 프로젝트에서 알아 둘 것과 대표에 대한 기억. 견본에 넣은 때만 있다.
    private var projectNotes: [String: [Object]] = [:]
    private var ownerMemories: [Object] = []
    /// 0.4.0: 예약(모든 프로젝트). 지운 줄도 남겨 요약의 revision 이 줄지 않게 한다.
    private var schedules: [Object] = []
    /// 보낸 글이 '전달됨'이 되고 팀장이 받았다고 답하기까지의 간격. 시험이 줄인다.
    /// Z(0.2.6): 그 사이에는 '답 쓰는 중' 말풍선(reply working)이 보인다.
    var deliveryDelay: Duration = .milliseconds(700)
    var replyDelay: Duration = .milliseconds(3200)
    /// 대화 한 쪽(messages/page)의 답을 늦춘다. 시험이 멀리서 붙은 폰처럼 첫 쪽이 늦게 오는 경우를 만든다(기본은 바로).
    var historyDelay: Duration = .zero
    /// 아직 나가지 않은 답(글 ID → 낼 일). 간격이 지나거나 시험이 acknowledgeNow 를 부르면 한 번만 나간다.
    private var pendingAcknowledgements: [String: (SampleServer) -> Void] = [:]
    /// 실시간 연결의 심장 박동 간격(서버와 같다).
    var heartbeat: Duration = .seconds(15)
    #if DEBUG
    /// 촬영용 견본(`--promo`, PromoSample.swift)의 상태. 다른 샘플에서는 없다.
    var promo: PromoSample.Run?
    #endif

    #if DEBUG
    /// 0.4.0: 사이트 로그인 카드의 가짜 상태(결재 id → 줄). 견본에 넣은 때만 있다.
    private var siteLogins: [String: SampleSiteLogin.Row] = [:]
    /// 견본(`--arrival retry-fails`): 비서로 바꾸기가 늘 실패한다.
    private var arrivalRetryFails = false
    /// 견본에 넣을 갈래. 시험은 seedSecretaryProject 전에 바꾼다.
    var siteLoginKinds = SampleSiteLogin.kinds(LaunchOptions.value(after: "--site-login") ?? (SampleRequestSteps.unblock == .siteLogin ? "ready" : nil))
    /// 0.5.0: GitHub 연결 카드의 견본(`--github-connect`)과 가짜 로그인. nil 이면 이 기능을 모르는 서버다. 시험은 seedSecretaryProject 전에 바꾼다.
    var githubConnectKind = SampleGitHubConnect.launch
    private var githubLogin = SampleGitHubConnect.Row()
    /// 0.5.0 웹 일에 쓸 브라우저의 견본(`--web-browser own|aside|missing|custom`): 그 Mac 에 Aside 가 있는가, 지울 로그인이 있는가. nil 이면 이 기능을 모르는 서버다.
    private var webBrowser: (aside: Bool, logins: Bool)?
    #endif

    private struct Project {
        var state: Object
        var revisions: Object
        var messages: [Object]
        var deliveryNotices: Any
        var activity: [String: [Object]]
        var memberNotices: [String: Any]
    }

    /// 이 서버로만 가는 세션 설정(첨부 올리기도 이것을 쓴다). 바깥 망·쿠키·자격 증명·캐시를 쓰지 않는다.
    var configuration: URLSessionConfiguration { Self.configuration(id: id) }
    private static func configuration(id: String) -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [SampleURLProtocol.self]
        config.httpAdditionalHeaders = [Self.headerName: id]
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 10
        config.timeoutIntervalForResource = 30
        return config
    }
    let session: URLSession
    var realtimeFactory: any RealtimeTransportFactory { SampleRealtimeFactory(server: self) }
    /// 이 서버가 받은 요청(시험이 '바깥으로 나가지 않았다'를 확인한다).
    var requests: [URLRequest] { lock.withLock { captured } }

    init(now: Date = Date(), language: AppLanguage = .current, opening: Opening = .classic) {
        self.language = language
        self.opening = opening
        let data = SampleWorkspace.load(now: now, language: language)
        bootstrap = data["bootstrap"] as? Object ?? [:]
        capabilities = data["capabilities"] ?? [:]
        models = data["models"] ?? [:]
        runtime = data["runtime"] ?? [:]
        settingsRevision = data["settingsRevision"] as? Int ?? 1
        files = data["files"] as? [String: Object] ?? [:]
        artifacts = data["artifacts"] as? [String: String] ?? [:]
        artifactDocuments = data["artifactDocuments"] as? [String: String] ?? [:]
        artifactPolicy = data["artifactPolicy"] as? String ?? "sandbox allow-scripts; default-src 'none'"
        usage = data["usage"] as? [String: Any] ?? [:]
        for (path, value) in data["blobs"] as? [String: Object] ?? [:] {
            if let mime = value["mime"] as? String, let base64 = value["base64"] as? String, let bytes = Data(base64Encoded: base64) {
                blobs[path] = (mime, bytes)
            }
        }
        for (pid, value) in data["projects"] as? [String: Object] ?? [:] {
            projects[pid] = Project(state: value["state"] as? Object ?? [:], revisions: value["revisions"] as? Object ?? [:],
                                    messages: value["messages"] as? [Object] ?? [], deliveryNotices: value["deliveryNotices"] ?? [:],
                                    activity: value["activity"] as? [String: [Object]] ?? [:], memberNotices: value["memberNotices"] as? [String: Any] ?? [:])
        }
        session = URLSession(configuration: Self.configuration(id: id))
        SampleServerRegistry.shared.add(self)
        #if DEBUG
        if let picked = LaunchOptions.value(after: "--web-browser") { useWebBrowser(picked) }
        #endif
        if opening == .assistant {
            // 둘러보기는 실제 서버가 켜 둔 기능만 보인다: 자료(실제 서버의 답)의 능력 값을 그대로 따른다. 꺼진 채 출시한 화면을 샘플만 보여 주지 않는다.
            if serverCan("hqSecretary") { seedHqLocked(flags: []) }
            seedSecretaryProjectLocked(now: now, ending: .choices, items: false, records: false)
            #if DEBUG
            // 화면 견본: `--rooms-hidden` 은 지난 기록 찾기를 켠 서버처럼(팀 소식과 팀장 대화방이 없다).
            if LaunchOptions.arguments.contains("--rooms-hidden"), var value = capabilities as? Object {
                var flags = value["capabilities"] as? Object ?? [:]
                flags["recall"] = true
                value["capabilities"] = flags
                capabilities = value
            }
            #endif
        } else {
            seedHqLocked(flags: ["ownerAddress", "schedules", "hqSecretary"])
            seedSchedulesLocked(now: now)
        }
        #if DEBUG
        // 화면 견본(Z): `--reply-preview` 는 최근 지시에 '답 쓰는 중' 줄을 띄운다(스크린샷·화면 확인용).
        if LaunchOptions.arguments.contains("--reply-preview") { previewReplies(now: now) }
        // 0.3.1 빈 화면 재현: `--held-thread-preview` 는 '다시 보내는 중' 긴 대화를 넣고 20초마다 다시 보내기를 흉내 낸다.
        if LaunchOptions.arguments.contains("--held-thread-preview") { startHeldPreview(now: now) }
        // 0.3.1 비서 칸 견본: `--secretary-preview` 는 비서 모드 프로젝트(말풍선·요청 카드·결재·빠른 답·기억 칩)를 넣는다.
        if opening == .classic, LaunchOptions.arguments.contains("--secretary-preview") {
            // `--request-items` 를 함께 주면 0.3.5 요청 항목도 넣는다.
            // `--record-sources` 를 함께 주면 0.4.0 원래 기록과 알아 둘 것도 넣는다.
            seedSecretaryProjectLocked(now: now, ending: .choices, items: LaunchOptions.arguments.contains("--request-items"),
                                       records: LaunchOptions.arguments.contains("--record-sources"))
        }
        if opening == .assistant, let launch = PromoSample.launch { startPromo(launch, now: now) }
        if let arrival = SampleArrival.launch { arriveLocked(arrival, now: now) }
        if let sample = SampleAiSwitch.launch { showAiSwitchLocked(sample, now: now) }
        if SampleResultCard.shows { postResultCardLocked(now: now) }
        if SampleReply.shows { postRepliesLocked(now: now) }
        // 둘러보기에는 막힌 요청이 없다. 화면 견본(`--request-steps blocked`)에서만 하나를 막힌 것으로 바꾼다.
        if opening == .assistant, let launch = SampleRequestSteps.launch, launch == .blocked {
            moveOwnerRequest(launch.requestID, to: "blocked", closeNote: language == .en ? "No app password for the mailbox · please add one" : "메일 계정 앱 비밀번호가 없음 · 대표님이 앱 비밀번호를 넣어 주세요", now: now)
        }
        // 화면 견본(0.5.1): `--unblock <decision|site_login>` 은 막힌 요청에 바로 푸는 단추를 단다.
        if let kind = SampleRequestSteps.unblock {
            let card = kind == .siteLogin ? siteLogins.keys.sorted().first : SampleSecretaryWorkspace.openDecisionID
            if let card { setUnblock(RequestUnblock(kind: kind, decisionId: card)) }
        }
        #endif
    }
    deinit { SampleServerRegistry.shared.remove(id) }

    /// 앱을 바꿔 끼울 때(샘플을 나갈 때) 열린 실시간 연결을 닫는다.
    func shutdown() {
        let open = lock.withLock { () -> [SampleRealtimeTransport] in defer { sockets.removeAll() }; return Array(sockets.values) }
        open.forEach { $0.finish() }
        session.getAllTasks { $0.forEach { $0.cancel() } }
    }

    // MARK: - 요청

    func reply(to request: URLRequest, body: Data?) -> Reply {
        lock.withLock { captured.append(request) }
        guard let url = request.url, url.scheme == "https", url.host == Self.host, url.port == nil,
              url.user == nil, url.password == nil else {
            return Self.json(["error": "샘플 서버 밖의 주소입니다.", "code": "sample_foreign"], status: 421)
        }
        guard request.value(forHTTPHeaderField: "Authorization") == "Bearer \(Self.accessCode)" else {
            return fail("unauthorized", status: 401)
        }
        let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
        let query = Dictionary((parts?.queryItems ?? []).map { ($0.name, $0.value ?? "") }, uniquingKeysWith: { first, _ in first })
        let path = url.path
        let segments = path.split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
        let method = request.httpMethod ?? "GET"
        let input = body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? Object ?? [:]
        return lock.withLock { route(method: method, path: path, segments: segments, query: query, input: input, request: request, body: body) }
    }

    private func route(method: String, path: String, segments s: [String], query: [String: String], input: Object, request: URLRequest, body: Data?) -> Reply {
        #if DEBUG
        if let reply = promoRoute(method: method, segments: s, query: query, input: input) { return reply }
        if s.count >= 2, s[1] == "site-browser", let now = webBrowser {
            if method == "DELETE", s.last == "logins" { webBrowser = (now.aside, false) }
            return Self.json(["choice": sampleBrowser, "aside": now.aside, "logins": webBrowser?.logins == true] as Object)
        }
        #endif
        let lite = query["lite"] == "1"
        switch (method, s.count) {
        case ("GET", _) where path == "/api/health": return Self.json(["ok": true, "version": "sample"])
        case ("GET", _) where path == "/api/capabilities": return Self.json(capabilities)
        case ("GET", _) where path == "/api/models": return Self.json(models)
        case ("GET", _) where path == "/api/runtime": return Self.json(runtime)
        case ("GET", _) where path == "/api/bootstrap": return Self.json(currentBootstrap(withRuntime: true))
        case ("GET", _) where path == "/api/sync": return Self.json(sync(projectID: query["projectId"], lite: lite))
        case ("GET", _) where path == "/api/projects/archived": return Self.json([Any]())
        case ("GET", _) where path == "/api/usage":
            // T(F6): 오늘·7일·30일의 사용량(서버 시험이 실제 서버로 만든 보고). 다른 기간은 가장 가까운 것.
            let days = Int(query["days"] ?? "") ?? 7
            let key = ["1", "7", "30"].min { abs((Int($0) ?? 7) - days) < abs((Int($1) ?? 7) - days) } ?? "7"
            return usage[key].map { Self.json($0) } ?? missing()
        case ("PUT", _) where path == "/api/settings", ("PATCH", _) where path == "/api/settings":
            return writeSettings(input, versioned: request.value(forHTTPHeaderField: "X-IAMCEO-Contract") == "2")
        case ("GET", _) where path == "/api/schedules": return Self.json(["schedules": SampleSchedules.list(schedules)])
        case ("POST", _) where path == "/api/uploads": return upload(request: request, body: body ?? Data())
        default: break
        }
        if method == "GET", let blob = blobs[path] {
            return Reply(headers: ["Content-Type": blob.mime, "Content-Length": String(blob.data.count)], body: blob.data)
        }
        guard s.count >= 3, s[0] == "api" else { return missing() }
        let versioned = request.value(forHTTPHeaderField: "X-IAMCEO-Contract") == "2"
        #if DEBUG
        if path == "/api/github/login", githubConnectKind != nil { return gitHubLogin(method: method) }
        if s[1] == "site-logins" {
            return siteLogin(id: s[2], method: method, action: s.count > 3 ? s[3] : nil, query: query, input: input, request: request, body: body)
        }
        #endif
        switch (method, s[1], s.count) {
        case ("GET", "projects", 4) where s[3] == "state":
            guard let project = projects[s[2]] else { return missing("project_not_found") }
            return Self.json(state(of: project, lite: lite))
        #if DEBUG
        case ("GET", "projects", 4) where s[3] == "secretary": return secretarySetting(projectID: s[2])
        case ("PUT", "projects", 4) where s[3] == "secretary": return changeSecretary(projectID: s[2], input: input)
        case ("POST", "projects", 5) where s[3] == "conductor" && s[4] == "start": return startRunner(projectID: s[2])
        case ("POST", "projects", 5) where s[3] == "secretary" && s[4] == "ai-switch": return pressAiSwitch(projectID: s[2], input: input)
        case ("POST", "decisions", 4) where s[3] == "answer" && s[2] == SampleAiSwitch.decisionID && (input["choice"] as? String ?? "").hasPrefix("model:@"):
            // 카드의 버튼은 대화의 버튼과 같은 처리를 부른다.
            let choice = String((input["choice"] as? String ?? "").dropFirst("model:@".count))
            _ = pressAiSwitch(projectID: SampleSecretaryWorkspace.projectID, input: ["episode": SampleAiSwitch.episode, "action": choice == "wait" ? "wait" : "use", "cli": choice])
            return Self.json(decisions(of: projects[SampleSecretaryWorkspace.projectID]!).first { $0["id"] as? String == s[2] } ?? [:])
        case ("POST", "secretary-intro", 3) where s[2] == "seen":
            bootstrap.removeValue(forKey: "secretaryIntro"); changed()
            return Self.json(["ok": true])
        #endif
        case ("PUT", "projects", 5) where s[3] == "secretary" && s[4] == "character":
            return pickCharacter(projectID: s[2], input: input)
        case ("GET", "projects", 4) where s[3] == "schedules":
            guard projects[s[2]] != nil else { return missing("project_not_found") }
            return Self.json(["schedules": SampleSchedules.list(schedules, projectID: s[2])])
        case ("PATCH", "schedules", 3): return patchSchedule(id: s[2], input: input)
        case ("DELETE", "schedules", 3): return deleteSchedule(id: s[2])
        case ("GET", "projects", 5) where s[3] == "messages" && s[4] == "page":
            return messagePage(projectID: s[2], query: query)
        case ("GET", "projects", 4) where s[3] == "messages":
            guard let project = projects[s[2]] else { return missing("project_not_found") }
            guard let around = query["around"], let index = project.messages.firstIndex(where: { $0["id"] as? String == around }) else { return missing("message_not_found") }
            let limit = Int(query["limit"] ?? "") ?? 41
            let lower = max(0, index - limit / 2), upper = min(project.messages.count, lower + limit)
            return Self.json(Array(project.messages[lower..<upper]))
        case ("GET", "projects", 4) where s[3] == "decisions":
            guard let project = projects[s[2]] else { return missing("project_not_found") }
            let done = decisions(of: project).filter { ($0["status"] as? String) != "open" }
                .sorted { ($0["updatedAt"] as? String ?? "") > ($1["updatedAt"] as? String ?? "") }
            return Self.json(Array(done.prefix(Int(query["limit"] ?? "") ?? 50)))
        case ("GET", "projects", 4) where s[3] == "delivery-notices":
            guard let project = projects[s[2]] else { return missing("project_not_found") }
            return Self.json(project.deliveryNotices)
        case ("GET", "projects", 5) where s[3] == "files" && s[4] == "search":
            return searchFiles(projectID: s[2], query: query["q"] ?? "")
        case ("POST", "projects", 4) where s[3] == "messages":
            return sendMessage(projectID: s[2], input: input)
        case ("GET", "messages", 3):
            guard let message = projects.values.lazy.compactMap({ $0.messages.first { $0["id"] as? String == s[2] } }).first else { return missing("message_not_found") }
            return Self.json(message)
        case ("GET", "decisions", 3):
            guard let decision = projects.values.lazy.compactMap({ project in self.decisions(of: project).first { $0["id"] as? String == s[2] } }).first else { return missing("decision_not_found") }
            return Self.json(decision)
        case ("POST", "decisions", 4) where s[3] == "answer":
            return answerDecision(id: s[2], input: input)
        case ("POST", "decisions", 4) where s[3] == "reopen":
            return reopenDecision(id: s[2])
        case ("POST", "decisions", 4) where s[3] == "reanswer":
            return reanswerDecision(id: s[2], input: input)
        case ("POST", "decisions", 4) where s[3] == "retire":
            return retireDecision(id: s[2], input: input)
        case ("POST", "todos", 4) where s[3] == "done" || s[3] == "drop":
            return writeTodo(id: s[2], drop: s[3] == "drop", input: input, versioned: versioned)
        case ("GET", "files", 3):
            guard let file = files[s[2]] else { return missing("file_not_found") }
            return Self.json(file)
        case ("GET", "files", 4) where s[3] == "artifact":
            guard let html = artifacts[s[2]] else { return missing("file_not_found") }
            // 앱의 시안 화면은 render=1 로 실제 서버가 감싼 문서(srcdoc)와 격리 정책 머리글을 받아야 연다(4차 리뷰 data-3).
            // 문서와 정책은 서버 시험이 실제 서버의 render=1 응답으로 담는다.
            if query["render"] == "1" {
                guard let document = artifactDocuments[s[2]] else { return missing("file_not_found") }
                return Reply(headers: ["Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": artifactPolicy,
                                       "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"], body: Data(document.utf8))
            }
            return Self.json(["html": html])
        case ("GET", "members", 3):
            guard let member = member(id: s[2]) else { return missing("member_not_found") }
            return Self.json(member.value)
        case ("GET", "members", 4) where s[3] == "activity":
            guard let found = member(id: s[2]) else { return missing("member_not_found") }
            let rows = projects[found.projectID]?.activity[s[2]] ?? []
            return Self.json(rows.sorted { ($0["id"] as? Int ?? 0) < ($1["id"] as? Int ?? 0) })
        case ("GET", "members", 4) where s[3] == "delivery-notices":
            guard let found = member(id: s[2]) else { return missing("member_not_found") }
            return Self.json(projects[found.projectID]?.memberNotices[s[2]] ?? ["memberId": s[2], "items": [Any](), "nextBefore": NSNull()])
        case ("PATCH", "members", 3):
            return writeMember(id: s[2], input: input, versioned: versioned)
        case ("POST", "members", 4) where ["sleep", "resume", "interrupt", "compact"].contains(s[3]):
            return memberAction(id: s[2], action: s[3])
        case ("GET", "projects", 4) where s[3] == "rules":
            // 0.2.13: 상시 규칙 창의 견본. 빼기는 받지 않는다(아래 default 의 501, 화면도 샘플에서는 빼기 단추를 끈다).
            guard projects[s[2]] != nil else { return missing("project_not_found") }
            if let rules = secretaryRules[s[2]] {
                // 0.3.1(R3): 비서 모드 프로젝트는 결정 기록(mode decisions, 지난 기록 수, ?history=1 이면 지난 기록).
                let past = secretaryPastRules[s[2]] ?? []
                var body: Object = ["rules": rules, "limit": 30, "mode": "decisions", "pastCount": past.count]
                if query["history"] == "1" { body["past"] = past }
                return Self.json(body)
            }
            return Self.json(sampleRules(projectID: s[2]))
        case ("GET", "projects", 4) where s[3] == "requests":
            // 0.3.1: 비서 모드 견본의 요청판. 비서 모드가 아닌 프로젝트는 빈 판(실제 서버도 열린 요청이 없으면 빈 목록).
            guard projects[s[2]] != nil else { return missing("project_not_found") }
            return Self.json(ownerRequests[s[2]] ?? ["open": [Any](), "closed": [Any]()])
        case ("GET", "projects", 5) where s[3] == "rules":
            // 0.4.0: 원래 기록에서 여는 결정 하나(지난 결정도).
            guard let rule = Self.find(s[4], in: (secretaryRules[s[2]] ?? []) + (secretaryPastRules[s[2]] ?? [])) else { return missing("rule_not_found") }
            return Self.json(["rule": rule])
        case ("GET", "projects", 5) where s[3] == "requests":
            let board = ownerRequests[s[2]] ?? [:]
            guard let request = Self.find(s[4], in: (board["open"] as? [Object] ?? []) + (board["closed"] as? [Object] ?? [])) else { return missing("request_not_found") }
            return Self.json(["request": request])
        case ("GET", "projects", 4) where s[3] == "notes":
            guard projects[s[2]] != nil else { return missing("project_not_found") }
            // 새 줄로 바뀐 줄은 목록에 없고 원래 기록에서만 열린다.
            let notes: [Object] = (projectNotes[s[2]] ?? []).filter { $0["replacedBy"] == nil }
            return Self.json(["limit": 100, "notes": notes] as Object)
        case ("GET", "projects", 5) where s[3] == "notes":
            guard let note = Self.find(s[4], in: projectNotes[s[2]] ?? []) else { return missing("memory_not_found") }
            return Self.json(["note": note])
        case ("PATCH", "projects", 5) where s[3] == "notes":
            guard serverCan("projectMemory") else { return fail("note_edit_off", status: 409) }
            guard let index = projectNotes[s[2]]?.firstIndex(where: { $0["id"] as? String == s[4] }), var note = projectNotes[s[2]]?[index] else { return missing("memory_not_found") }
            guard note["revision"] as? Int == input["expectedRevision"] as? Int else {
                return Self.json(["error": ServerErrorText.text("memory_changed", language: .ko) ?? "", "code": "memory_changed", "note": note] as Object, status: 409)
            }
            guard let text = input["text"] as? String, ProjectNotesModel.maxLength >= text.unicodeScalars.count else { return fail("note_too_long", status: 400) }
            note["text"] = text; note["editedByOwner"] = true; note["revision"] = (note["revision"] as? Int ?? 0) + 1; note["updatedAt"] = Self.timestamp()
            projectNotes[s[2]]?[index] = note
            return Self.json(["note": note])
        case ("DELETE", "projects", 5) where s[3] == "notes":
            guard var note = Self.find(s[4], in: projectNotes[s[2]] ?? []) else { return missing("memory_not_found") }
            projectNotes[s[2]]?.removeAll { $0["id"] as? String == s[4] }
            note["text"] = ""; note["quote"] = ""; note["messageId"] = nil; note["revision"] = (note["revision"] as? Int ?? 0) + 1
            return Self.json(["note": note])
        case ("GET", "projects", 6) where s[3] == "requests" && s[5] == "items":
            // 0.3.5: 요청 하나의 항목 목록.
            guard projects[s[2]] != nil else { return missing("project_not_found") }
            guard let items = requestItems[s[4]] else { return missing("request_not_found") }
            return Self.json(items)
        case ("GET", "projects", 6) where s[3] == "requests" && s[5] == "steps", ("GET", "projects", 7) where s[3] == "requests" && s[5] == "steps":
            // 0.5.0: 요청 하나의 과정과, 묶음 하나의 잔 단계.
            guard let project = projects[s[2]] else { return missing("project_not_found") }
            let board = ownerRequests[s[2]] ?? [:]
            guard let request = Self.find(s[4], in: (board["open"] as? [Object] ?? []) + (board["closed"] as? [Object] ?? [])) else { return missing("request_not_found") }
            let sample = SampleRequestSteps.build(request, messages: project.messages, members: project.state["members"] as? [Object] ?? [], language: language)
            guard s.count == 7 else { return Self.json(sample.result) }
            guard let rows = sample.work[s[6]] else { return missing("request_step_not_found") }
            return Self.json(["steps": Array(rows.dropFirst(query["from"].flatMap(Int.init) ?? 0)), "next": NSNull()] as Object)
        case ("POST", "projects", 4) where s[3] == "tidy":
            guard projects[s[2]] != nil else { return missing("project_not_found") }
            // 판 정리는 총괄에게 맡기는 일이다. 샘플에서는 맡겼다는 답만 한다(진행판은 그대로).
            return Self.json(["already": false])
        case ("GET", "owner", 3) where s[2] == "memories":
            // 0.4.0: 기본 견본에는 기억이 없다. 오류 대신 빈 목록을 보인다(`--record-sources` 를 주면 넣는다).
            let on = (bootstrap["settings"] as? Object)?["ownerMemory"] as? Bool ?? true
            return Self.json(["enabled": on, "limit": 12, "memories": ownerMemories] as Object)
        default:
            // 샘플에 없는 기능(새 프로젝트, 터미널, 알림 기기 등). 화면은 이런 동작을 샘플에서 내보이지 않는다.
            return method == "GET" ? missing() : Self.json(["error": String(localized: "샘플에서는 할 수 없는 동작입니다. 실제 Mac에 연결하면 할 수 있습니다."), "code": "sample_unsupported"], status: 501)
        }
    }

    // MARK: - 읽기

    private static func find(_ id: String, in rows: [Object]) -> Object? { rows.first { $0["id"] as? String == id } }

    /// 0.2.13: 결제 프로젝트의 상시 규칙 둘(지어낸 글). 남긴 세션은 그 프로젝트의 총괄, 때는 '지금' 기준으로 며칠 전.
    private func sampleRules(projectID: String) -> Object {
        let members = projects[projectID]?.state["members"] as? [Object] ?? []
        let lead = members.first { $0["kind"] as? String == "conductor" }?["name"] as? String ?? ""
        typealias Row = (text: String, quote: String, ago: TimeInterval)
        let day: TimeInterval = 86_400, hour: TimeInterval = 3_600
        let english: [Row] = [
            ("Write payment copy in plain words a first-time buyer understands", "From now on, always write payment copy so a first-time buyer gets it", 2 * day),
            ("Attach screenshots of every changed screen to the report", "From now on, always attach screenshots of the screens you changed", 26 * hour),
        ]
        let korean: [Row] = [
            ("결제 문구는 처음 사는 사람도 알아듣는 쉬운 말로 쓴다", "앞으로 결제 문구는 늘 처음 사는 사람도 알아듣게 써", 2 * day),
            ("보고에는 바꾼 화면의 스크린샷을 붙인다", "앞으로는 바꾼 화면 스크린샷을 꼭 붙여서 보고해", 26 * hour),
        ]
        let rows: [Row] = projectID != "sample-pay" ? [] : (language == .en ? english : korean)
        let now = Date()
        let rules: [Object] = rows.enumerated().map { index, row in
            let at = Self.timestamp(now.addingTimeInterval(-row.ago))
            return ["id": "r_sample\(index + 1)", "text": row.text, "quote": row.quote, "sourceId": NSNull(), "sourceAt": at, "addedBy": lead, "createdAt": at]
        }
        return ["rules": rules, "limit": 30]
    }

    private func currentBootstrap(withRuntime: Bool) -> Object {
        var value = bootstrap
        if !withRuntime { value.removeValue(forKey: "runtime") }
        // 샘플 서버는 앱 안에 있어 늘 이 앱과 같은 단계다. 버전 머리글을 받은 실제 서버처럼 자기 단계를 싣는다.
        // 없으면 앱의 API 단계가 오를 때 '서버가 옛 버전' 줄이 샘플에 늘 뜬다(4차 리뷰 ui-8).
        value["server"] = ["version": "sample", "apiLevel": AppVersion.apiLevel]
        value["projects"] = (bootstrap["projects"] as? [Object] ?? []).map { summary in
            guard let pid = summary["id"] as? String, let project = projects[pid] else { return summary }
            var next = summary
            let open = decisions(of: project).filter { $0["status"] as? String == "open" }.count
            let todos = (project.state["todos"] as? [Object] ?? []).filter { $0["done"] as? Bool != true }.count
            let members = project.state["members"] as? [Object] ?? []
            next["decisionCount"] = open; next["todoCount"] = todos
            next["inboxCount"] = open + todos; next["needsCount"] = open + todos
            next["workingCount"] = members.filter { $0["status"] as? String == "working" }.count
            next["memberCount"] = members.count
            if let now = (project.state["project"] as? Object)?["now"] { next["now"] = now }
            return next
        }
        return value
    }

    private func decisions(of project: Project) -> [Object] { project.state["decisions"] as? [Object] ?? [] }

    private func state(of project: Project, lite: Bool) -> Object {
        var value = project.state
        value["messages"] = Array(project.messages.suffix(50))
        value["doneDecisionCount"] = decisions(of: project).filter { ($0["status"] as? String) != "open" }.count
        if var record = value["project"] as? Object, let id = record["id"] as? String, let summary = SampleSchedules.summary(schedules, projectID: id) {
            record["schedules"] = summary
            value["project"] = record
        }
        if lite { value["files"] = (value["files"] as? [Object] ?? []).map { file in var file = file; file.removeValue(forKey: "body"); return file } }
        return value
    }

    private func sync(projectID: String?, lite: Bool) -> Object {
        var value: Object = ["protocol": 2, "cursor": ["epoch": epoch, "seq": seq], "apiOutage": NSNull(), "bootstrap": currentBootstrap(withRuntime: false)]
        if let projectID, let project = projects[projectID] {
            value["requestedProjectId"] = projectID
            value["projectStatus"] = "ok"
            value["state"] = state(of: project, lite: lite)
            var revisions = project.revisions
            revisions["settings"] = settingsRevision
            value["revisions"] = revisions
        } else {
            value["requestedProjectId"] = projectID ?? NSNull()
            value["projectStatus"] = projectID == nil ? "none" : "not_found"
            value["state"] = NSNull()
            value["revisions"] = ["settings": settingsRevision, "members": Object(), "todos": Object()]
        }
        return value
    }

    private func messagePage(projectID: String, query: [String: String]) -> Reply {
        guard let project = projects[projectID] else { return missing("project_not_found") }
        var scope: Object = ["kind": "project"]
        var rows = project.messages
        if query["scope"] == "owner" || query["scope"] == "team" {
            // 0.3.0 비서 모드: 대표 대화(채널 없음)·팀 소식(channel 'team'). 서버 Store 의 쪽 읽기와 같은 거르기다.
            let team = query["scope"] == "team"
            scope = ["kind": team ? "team" : "owner"]
            rows = rows.filter { ($0["channel"] as? String == "team") == team }
        } else if query["scope"] == "member", let memberID = query["memberId"] {
            // 총괄과의 대화는 프로젝트 전체 대화다(서버와 같은 규칙).
            let kind = (project.state["members"] as? [Object] ?? []).first { $0["id"] as? String == memberID }?["kind"] as? String
            if kind != "conductor", kind != "root" {
                scope = ["kind": "member", "memberId": memberID]
                rows = rows.filter { $0["memberId"] as? String == memberID || $0["targetMemberId"] as? String == memberID }
            }
        }
        // 샘플의 대화는 짧다. 한 페이지에 모두 싣고 더 오래된 기록은 없다고 답한다.
        return Self.json(["projectId": projectID, "scope": scope, "items": rows, "nextCursor": NSNull(), "hasOlder": false])
    }

    private func searchFiles(projectID: String, query: String) -> Reply {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else { return Self.json([Any]()) }
        var results: [Object] = []
        for file in (projects[projectID]?.state["files"] as? [Object] ?? []) {
            guard let fid = file["id"] as? String else { continue }
            let full = files[fid] ?? file
            let title = [full["title"], full["path"], full["summary"]].compactMap { $0 as? String }.first { $0.localizedCaseInsensitiveContains(term) }
            let body = full["body"] as? String ?? ""
            guard title != nil || body.localizedCaseInsensitiveContains(term) else { continue }
            let excerpt = title ?? body.components(separatedBy: "\n").first { $0.localizedCaseInsensitiveContains(term) } ?? ""
            results.append(["id": fid, "match": title == nil ? "body" : "title", "excerpt": String(excerpt.prefix(200)), "rank": results.count + 1])
        }
        return Self.json(results)
    }

    private func member(id: String) -> (projectID: String, index: Int, value: Object)? {
        for (pid, project) in projects {
            let members = project.state["members"] as? [Object] ?? []
            if let index = members.firstIndex(where: { $0["id"] as? String == id }) { return (pid, index, members[index]) }
        }
        return nil
    }

    // MARK: - 쓰기(메모리에서만)

    private func sendMessage(projectID: String, input: Object) -> Reply {
        guard var project = projects[projectID] else { return missing("project_not_found") }
        let messageID = input["id"] as? String ?? UUID().uuidString
        // 같은 id 로 다시 보내면 처음 받은 글을 돌려준다(실제 서버와 같다).
        if let existing = project.messages.first(where: { $0["id"] as? String == messageID }) { return Self.json(existing) }
        let text = input["text"] as? String ?? ""
        let attachmentIDs = input["attachmentIds"] as? [String] ?? []
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachmentIDs.isEmpty else {
            return fail("message_empty", status: 400)
        }
        let members = project.state["members"] as? [Object] ?? []
        let targetID = input["targetMemberId"] as? String
        let target = targetID.flatMap { id in members.first { $0["id"] as? String == id } }
        if targetID != nil, target == nil { return fail("member_not_in_project", status: 400) }
        // 0.5.1: 답장이면 원글의 요약을 싣는다. 쓸 수 없는 글이면 실제 서버처럼 글을 만들지 않는다.
        var quote: Object?
        if let id = input["replyToMessageId"] as? String {
            quote = project.messages.first { $0["id"] as? String == id }.flatMap(Self.quote)
            if quote == nil { return fail("reply_unavailable", status: 400) }
        }
        // 받은 팀장(받는 사람이 없으면 총괄)이 곧 받고, 조금 뒤 받았다고 답한다. 샘플이 살아 있는 팀처럼 보이게.
        // 0.3.1: 비서 모드 견본은 받는 이 없는 글을 비서가 받는다(PM·팀장을 고른 글은 팀 소식 칸, 서버와 같다).
        let secretaryMode = Self.secretaryMode(project)
        let leads = secretaryMode ? ["secretary"] : ["conductor", "root"]
        let recipient = target ?? members.first { leads.contains($0["kind"] as? String ?? "") }
        let recipientID = recipient?["id"] as? String, recipientName = recipient?["name"] as? String ?? ""
        let sentAt = Self.timestamp()
        var message: Object = [
            "id": messageID, "projectId": projectID, "at": sentAt, "mine": true, "memberId": NSNull(), "who": "나", "kind": "나",
            "title": "", "body": text, "targetMemberId": targetID ?? NSNull(), "targetName": target?["name"] ?? NSNull(),
            "decisionId": NSNull(), "fileId": NSNull(), "attachments": attachmentIDs.compactMap { uploads[$0] },
            "delivery": "queued", "deliveryNote": NSNull(), "deliveryRevision": 0, "contextFileId": input["contextFileId"] ?? NSNull(),
            "fileIds": [Any](), "supersedes": NSNull(), "supersededBy": NSNull(),
        ]
        if secretaryMode, target != nil { message["channel"] = "team" }
        if let quote { message["quote"] = quote }
        // Z: 실제 서버처럼 보낸 글에 답 상태를 싣는다. 받기 전에는 보내는 중.
        if let recipientID { message["reply"] = Self.reply("queued", memberID: recipientID, since: sentAt, reason: "unknown") }
        project.messages.append(message)
        projects[projectID] = project
        changed()
        later(deliveryDelay) { server in server.deliver(messageID: messageID, projectID: projectID, recipientID: recipientID, text: text) }
        if let recipientID {
            pendingAcknowledgements[messageID] = { server in
                // 바쁜 Mac 에서는 두 타이머의 차례가 바뀔 수 있다. 받기 전에 답하면 답한 뒤에 받은 것이 되어 '일하는 중'에 멈춘다.
                server.deliver(messageID: messageID, projectID: projectID, recipientID: recipientID, text: text)
                server.acknowledge(projectID: projectID, memberID: recipientID, name: recipientName, text: text, messageID: messageID)
            }
            later(replyDelay) { server in server.pendingAcknowledgements.removeValue(forKey: messageID)?(server) }
        }
        return Self.json(message)
    }

    /// 답장할 수 있는 글이면 그 요약(Message.quote).
    private static func quote(_ source: Object) -> Object? {
        guard let message = try? JSONDecoder().decode(Message.self, from: encode(source)), ChatReply.accepts(message),
              let data = try? JSONEncoder().encode(ChatReply.draft(for: message).quote) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? Object
    }

    /// 시험용: 그 글의 답(받았다는 팀장 글)을 간격을 기다리지 않고 지금 낸다. 이미 답했으면 아무것도 하지 않는다.
    /// 시험이 '답 쓰는 중'을 실제 시간의 짧은 틈에서 잡지 않게, 답 간격을 길게 두고 이것으로 답하게 한다.
    func acknowledgeNow(messageID: String) {
        lock.withLock { pendingAcknowledgements.removeValue(forKey: messageID)?(self) }
    }

    private func deliver(messageID: String, projectID: String, recipientID: String?, text: String) {
        guard var project = projects[projectID], let index = project.messages.firstIndex(where: { $0["id"] as? String == messageID }),
              project.messages[index]["delivery"] as? String == "queued" else { return }
        project.messages[index]["delivery"] = "delivered"
        project.messages[index]["deliveryRevision"] = (project.messages[index]["deliveryRevision"] as? Int ?? 0) + 1
        // Z: 받은 팀장이 이 글로 턴을 시작했다. 답이 올 때까지 '답 쓰는 중'.
        if let recipientID { project.messages[index]["reply"] = Self.reply("working", memberID: recipientID, since: Self.timestamp()) }
        // 0.3.1: 비서(0.4.0: 비서처럼 쓰는 본사의 본사 AI 도)는 읽기 시작한 때(readAt)와 하는 일(doing)을 싣는다. 먼저 생각하는 중, 조금 뒤 진행판을 보는 중.
        if let recipientID, isSecretary(recipientID, in: project), var reply = project.messages[index]["reply"] as? Object {
            reply["readAt"] = reply["since"]; reply["doing"] = "thinking"
            project.messages[index]["reply"] = reply
            later(.milliseconds(1200)) { server in server.secretaryDoing(messageID: messageID, projectID: projectID, doing: "checking") }
        }
        if let recipientID, var members = project.state["members"] as? [Object], let at = members.firstIndex(where: { $0["id"] as? String == recipientID }) {
            let now = Self.timestamp()
            members[at]["status"] = "working"
            // 비서처럼 쓰는 본사에서는 이 글이 '하고 있는 일'로 보인다.
            let label = kind(recipientID, in: project) == "root" ? "" : language == .en ? "Your instruction: " : "대표 지시: "
            members[at]["now"] = label + Self.oneLine(text, limit: 40)
            members[at]["nowAt"] = now; members[at]["updatedAt"] = now; members[at]["lastActiveAt"] = now
            project.state["members"] = members
            activitySeq += 1
            project.activity[recipientID, default: []].append(["id": activitySeq, "memberId": recipientID, "at": now, "kind": "turn_start",
                                                               "text": (language == .en ? "Got the instruction: " : "지시를 받았습니다: ") + Self.oneLine(text, limit: 60)])
        }
        projects[projectID] = project
        changed()
    }

    /// 영어 샘플 팀장의 답글. 인용한 지시가 문장 끝에 오지 않게 하고, 지시 끝의 마침표·물음표·느낌표는 뗀다
    /// (리뷰 lang-3: “….”. 처럼 문장 부호가 겹치지 않게). 60자를 넘어 줄인 지시의 … 는 남긴다.
    static func englishAcknowledgement(_ text: String) -> String {
        var quote = oneLine(text, limit: 60)
        while let last = quote.last, ".?!。".contains(last) { quote.removeLast() }
        quote = quote.trimmingCharacters(in: .whitespaces)
        return "Got it. I'll wrap up what I'm doing and start right away on “\(quote)”, then report back when it's done."
    }

    private func acknowledge(projectID: String, memberID: String, name: String, text: String, messageID: String) {
        guard var project = projects[projectID] else { return }
        if isSecretary(memberID, in: project) { secretaryAnswer(projectID: projectID, memberID: memberID, name: name, messageID: messageID); return }
        let answeredAt = Self.timestamp()
        var reply: Object = [
            "id": "sample-" + UUID().uuidString.lowercased(), "projectId": projectID, "at": answeredAt, "mine": false,
            "memberId": memberID, "who": name, "kind": "진행", "title": language == .en ? "Instruction received" : "지시를 받았습니다",
            "body": language == .en
                ? Self.englishAcknowledgement(text)
                : "‘\(Self.oneLine(text, limit: 60))’ 지시를 받았습니다. 하던 일을 정리하고 바로 이어서 하겠습니다. 끝나면 결과를 보고드리겠습니다.",
            "targetMemberId": NSNull(), "targetName": NSNull(), "decisionId": NSNull(), "fileId": NSNull(), "attachments": [Any](),
            "delivery": NSNull(), "deliveryNote": NSNull(), "deliveryRevision": 0, "contextFileId": NSNull(), "fileIds": [Any](),
            "supersedes": NSNull(), "supersededBy": NSNull(),
        ]
        // 비서 모드에서 PM·팀장이 쓴 글은 팀 소식 칸이다(서버와 같다). 빼면 비서 대화에 섞인다.
        if Self.secretaryMode(project) { reply["channel"] = "team" }
        project.messages.append(reply)
        // Z: 답했다. 대화 맨 아래 '답 쓰는 중' 줄이 사라진다.
        if let index = project.messages.firstIndex(where: { $0["id"] as? String == messageID }) {
            project.messages[index]["reply"] = Self.reply("replied", memberID: memberID, since: answeredAt)
        }
        projects[projectID] = project
        changed()
    }

    // MARK: 0.3.1 비서 모드 견본

    /// 비서 모드 견본 프로젝트를 넣는다(이미 있으면 다시 만든다). 시험·화면 견본이 쓴다. 둘러보기(`Opening.assistant`)는 처음부터 넣고 시작한다.
    /// 이 서버는 그때부터 capabilities.secretaryChat 을 true 로 답한다(빠른 답·기억 칩·요청 요약·하는 일을 싣는 서버).
    /// `items`: 0.3.5 요청 항목도 넣는다(capabilities.requestItems). 빼면 항목을 모르는 서버다.
    /// `records`: 0.4.0 원래 기록과 알아 둘 것도 넣는다(capabilities.recall·projectMemory). 빼면 그 기능이 없는 서버다.
    func seedSecretaryProject(now: Date = Date(), ending: SampleSecretaryWorkspace.Ending = .choices, items: Bool = false, records: Bool = false) {
        lock.withLock { seedSecretaryProjectLocked(now: now, ending: ending, items: items, records: records) }
    }

    private func seedSecretaryProjectLocked(now: Date, ending: SampleSecretaryWorkspace.Ending, items: Bool, records: Bool) {
        // 칸을 빠뜨리지 않으려고 샘플의 다른 프로젝트 모양을 고쳐 쓴다.
        guard let template = projects["sample-ir"] ?? projects.values.first(where: { !(($0.state["members"] as? [Object]) ?? []).isEmpty }),
              let member = (template.state["members"] as? [Object])?.first(where: { $0["kind"] as? String == "worker" }) ?? (template.state["members"] as? [Object])?.first
        else { return }
        let summaries = bootstrap["projects"] as? [Object] ?? []
        let summary = summaries.first { $0["id"] as? String == "sample-ir" } ?? summaries.last ?? [:]
        var seed = SampleSecretaryWorkspace.build(now: now, language: language, ending: ending, memberTemplate: member, summaryTemplate: summary,
                                                  projectTemplate: template.state["project"] as? Object ?? [:],
                                                  noticeTemplate: template.deliveryNotices as? Object)
        if opening == .assistant {
            SampleStory.fill(&seed, now: now, language: language)
            // 화면 견본: `--decision-set` 은 결재함을 여러 갈래로 채운다.
            if LaunchOptions.demo, LaunchOptions.arguments.contains("--decision-set") { SampleSecretaryWorkspace.addDecisionSet(to: &seed, now: now, language: language) }
            #if DEBUG
            // 화면 견본: `--decision-items` 는 항목이 여럿인 결재 하나를 더한다.
            if LaunchOptions.demo, LaunchOptions.arguments.contains("--decision-items") { SampleSecretaryWorkspace.addDecisionItems(to: &seed, now: now, language: language) }
            #endif
        }
        else if items { SampleSecretaryWorkspace.addRequestItems(to: &seed, now: now, language: language) }
        if records { SampleSecretaryWorkspace.addRecordSources(to: &seed, now: now, language: language) }
        #if DEBUG
        manyTasks?.add(to: &seed, now: now, language: language)
        if SamplePhotos.shows { blobs.merge(SamplePhotos.add(to: &seed, now: now, language: language)) { _, new in new } }
        SampleSiteLogin.add(siteLoginKinds, to: &seed, now: now, language: language)
        for kind in siteLoginKinds { siteLogins[SampleSiteLogin.decisionID(kind)] = SampleSiteLogin.row(kind, language: language) }
        if let kind = githubConnectKind {
            SampleGitHubConnect.add(kind, to: &seed, now: now, language: language)
            githubLogin = SampleGitHubConnect.row(kind, language: language)
        }
        #endif
        let pid = SampleSecretaryWorkspace.projectID
        if opening == .assistant, projects[pid] == nil { SampleStory.addUsage(to: &usage, summary: seed.summary, members: seed.state["members"] as? [Object] ?? [], now: now) }
        var state = seed.state
        state.removeValue(forKey: "messages")
        projects[pid] = Project(state: state, revisions: seed.revisions, messages: seed.messages, deliveryNotices: seed.deliveryNotices,
                                activity: opening == .assistant ? SampleStory.activity(now: now, language: language) : [:],
                                memberNotices: Self.memberNotices(seed.deliveryNotices))
        ownerRequests[pid] = seed.requests
        requestItems = seed.requestItems
        for file in seed.files { if let id = file["id"] as? String { files[id] = file } }
        secretaryRules[pid] = seed.rules
        secretaryPastRules[pid] = seed.pastRules
        projectNotes[pid] = seed.notes
        ownerMemories = seed.ownerMemories
        let others = summaries.filter { $0["id"] as? String != pid }
        if opening == .assistant {
            // 목록은 실제 서버처럼 본사가 먼저고, 앱은 본사 다음의 첫 프로젝트를 연다.
            let hq = others.filter { $0["isHq"] as? Bool == true }
            bootstrap["projects"] = hq + [seed.summary] + others.filter { $0["isHq"] as? Bool != true }
        } else {
            // 화면 견본: `--secretary-first` 는 비서 프로젝트를 맨 앞에 두어 앱이 그 프로젝트로 열리게 한다.
            bootstrap["projects"] = LaunchOptions.arguments.contains("--secretary-first") ? [seed.summary] + others : others + [seed.summary]
        }
        if var value = capabilities as? Object {
            var flags = value["capabilities"] as? Object ?? [:]
            flags["secretaryChat"] = true
            // 0.5.1: 대화의 한 글에 답장하기.
            flags["messageReplies"] = true
            // 0.3.1: 결정 기록 지난 기록 읽기(쓰기는 샘플에서 받지 않는다: 501)와 비서가 답한 결재 다시 답하기.
            flags["decisionRecord"] = true
            flags["decisionReanswer"] = true
            // 둘러보기는 비서가 늘 있는 지금 서버처럼 말한다(총괄이 아니라 PM). 안내 카드는 bootstrap.secretaryIntro 가 없어 뜨지 않는다.
            if opening == .assistant { flags["secretaryAlways"] = true; flags["secretaryMode"] = true }
            if items { flags["requestItems"] = true }
            #if DEBUG
            if let manyTasks { flags["requestItems"] = true; if manyTasks != .old { flags["requestHolds"] = true } }
            #endif
            if records { for name in ["ownerMemory", "recall", "projectMemory"] { flags[name] = true } }
            #if DEBUG
            if !siteLoginKinds.isEmpty, !siteLoginKinds.contains(.manual) { flags["siteLogin"] = true; flags["siteLoginView"] = true }
            if githubConnectKind != nil { flags["githubConnect"] = true }
            #endif
            value["capabilities"] = flags
            capabilities = value
        }
        #if DEBUG
        if siteLoginKinds.contains(.noaside), webBrowser == nil { useWebBrowserLocked("missing") }
        #endif
        seedSchedulesLocked(now: now)
        changed()
    }

    /// 팀원마다의 전달 기록(GET /api/members/:id/delivery-notices). 밀린 것이 없는 빈 쪽이다.
    private static func memberNotices(_ notices: Any) -> [String: Any] {
        var pages: [String: Any] = [:]
        for row in (notices as? Object)?["members"] as? [Object] ?? [] {
            guard let id = row["memberId"] as? String else { continue }
            pages[id] = ["memberId": id, "summary": row, "items": [Any](), "nextBefore": NSNull()] as Object
        }
        return pages
    }

    #if DEBUG
    // MARK: 0.4.0 비서로 옮겨 온 화면 견본(SampleArrival)

    func arrive(_ arrival: SampleArrival, now: Date = Date()) { lock.withLock { arriveLocked(arrival, now: now) } }

    private func arriveLocked(_ arrival: SampleArrival, now: Date) {
        let pid = SampleSecretaryWorkspace.projectID
        if projects[pid] == nil { seedSecretaryProjectLocked(now: now, ending: .choices, items: false, records: false) }
        // 안내 카드와 프로젝트 이야기가 섞이지 않게 이 프로젝트(와 본사)만 남긴다.
        bootstrap["projects"] = (bootstrap["projects"] as? [Object] ?? []).filter { $0["id"] as? String == pid || $0["isHq"] as? Bool == true }.map { summary in
            guard arrival.withoutSecretary, summary["id"] as? String == pid else { return summary }
            var next = summary; next.removeValue(forKey: "secretaryMode"); next.removeValue(forKey: "secretaryCharacter")
            return next
        }
        if var value = capabilities as? Object {
            var flags = value["capabilities"] as? Object ?? [:]
            flags["secretaryAlways"] = arrival.alwaysSecretary ? true : nil
            flags["secretaryMode"] = true
            value["capabilities"] = flags; capabilities = value
        }
        if arrival.showsIntro { bootstrap["secretaryIntro"] = true }
        if arrival == .introRules { bootstrap["secretaryIntroLeadRules"] = true }
        if arrival == .runnerOff {
            bootstrap["projects"] = (bootstrap["projects"] as? [Object] ?? []).map { summary in
                guard summary["id"] as? String == pid else { return summary }
                return summary.merging(Self.stopped) { $1 }
            }
        }
        arrivalRetryFails = arrival == .retryFails
        // 쓰던 AI(Claude)로 시작한 비서. 이 Mac 의 Gemini 는 로그인돼 있다.
        if var info = bootstrap["runtime"] as? Object { info["providers"] = Self.arrivalProviders(info["providers"], arrival: arrival); bootstrap["runtime"] = info }
        if var info = runtime as? Object { info["providers"] = Self.arrivalProviders(info["providers"], arrival: arrival); runtime = info }
        guard var project = projects[pid], var record = project.state["project"] as? Object, var secretary = record["secretary"] as? Object else { return }
        secretary["cli"] = arrival.setup?["cli"] ?? "claude"
        secretary["setup"] = arrival.setup
        if arrival == .runnerOff { record.merge(Self.stopped) { $1 } }
        record["secretary"] = arrival.withoutSecretary ? nil : secretary
        project.state["project"] = record
        project.state["members"] = (project.state["members"] as? [Object] ?? []).compactMap { member -> Object? in
            var next = member
            if member["kind"] as? String == "secretary" {
                if arrival.withoutSecretary || arrival.setup != nil { return nil }
                next["cli"] = "claude"
            }
            if arrival == .runnerOff { next["status"] = "asleep"; next["now"] = "" }
            if member["kind"] as? String == "conductor", arrival == .legacyPM { next["backend"] = "herdr"; next["status"] = "stopped"; next["now"] = "" }
            return next
        }
        projects[pid] = project
        if arrival == .starting { later(.seconds(12)) { $0.finishSecretary(projectID: pid) } }
        changed()
    }

    // MARK: 0.5.0 비서 AI 자동 전환 견본(SampleAiSwitch)

    func showAiSwitch(_ sample: SampleAiSwitch, now: Date = Date()) { lock.withLock { showAiSwitchLocked(sample, now: now) } }

    private func showAiSwitchLocked(_ sample: SampleAiSwitch, now: Date) {
        let pid = SampleSecretaryWorkspace.projectID, secretary = SampleSecretaryWorkspace.secretaryID
        if projects[pid] == nil { seedSecretaryProjectLocked(now: now, ending: .choices, items: false, records: false) }
        if var value = capabilities as? Object {
            var flags = value["capabilities"] as? Object ?? [:]
            flags["secretaryAutoSwitch"] = true; flags["secretaryAlways"] = true; flags["secretaryMode"] = true
            value["capabilities"] = flags; capabilities = value
        }
        var settings = bootstrap["settings"] as? Object ?? [:]
        settings["secretaryAutoSwitch"] = sample.setting; bootstrap["settings"] = settings
        if var info = bootstrap["runtime"] as? Object { info["providers"] = sample.providers(info["providers"]); bootstrap["runtime"] = info }
        if var info = runtime as? Object { info["providers"] = sample.providers(info["providers"]); runtime = info }
        if let fields = sample.decision(now: now, language: language, memberID: secretary), var project = projects[pid], let base = decisions(of: project).first {
            var card = base.merging(fields) { $1 }
            card["status"] = "open"; card["createdAt"] = Self.timestamp(now); card["updatedAt"] = Self.timestamp(now); card["who"] = language == .en ? "Assistant" : "비서"
            project.state["decisions"] = decisions(of: project) + [card]
            projects[pid] = project
        }
        if let message = sample.message(now: now, language: language) { postAiSwitch(message, id: SampleAiSwitch.messageID, projectID: pid) }
        setAiSwitch(sample.state(now: now), projectID: pid)
        // 실제 차례대로: 바뀌었으면 알린 뒤에 답했고, 기다리면 마지막 글에 아직 답하지 못했다.
        guard sample.state(now: now) != nil, var project = projects[pid],
              let answer = project.messages.firstIndex(where: { $0["id"] as? String == SampleSecretaryWorkspace.choicesMessageID }) else { return }
        let last = project.messages.remove(at: answer)
        if sample.message(now: now, language: language) != nil, [.switched, .quiet, .returning].contains(sample) {
            project.messages[project.messages.count - 1]["at"] = last["at"]
            project.messages.append(last)
        }
        if sample == .quiet {
            project.state["members"] = (project.state["members"] as? [Object] ?? []).map { $0.merging(["status": "idle", "now": ""]) { $1 } }
            project.state["decisions"] = [Object]()
            if var info = project.state["project"] as? Object, var secretary = info["secretary"] as? Object {
                secretary["requests"] = ["open": 2, "blocked": 0, "updatedAt": Self.timestamp(now)] as Object
                info["secretary"] = secretary; project.state["project"] = info
            }
        }
        projects[pid] = project
    }
    private func postAiSwitch(_ fields: Object, id: String, projectID: String) {
        guard var project = projects[projectID],
              let base = project.messages.last(where: { $0["memberId"] as? String == SampleSecretaryWorkspace.secretaryID }) else { return }
        var message = base.merging(fields) { $1 }
        message["id"] = id; message["at"] = Self.timestamp(); message["attachments"] = [Any](); message["memory"] = nil; message["sources"] = nil
        project.messages.append(message)
        projects[projectID] = project
    }
    /// 0.5.0: 항목으로 나뉜 비서 글(SampleResultCard).
    private func postResultCardLocked(now: Date) {
        if projects[SampleSecretaryWorkspace.projectID] == nil { seedSecretaryProjectLocked(now: now, ending: .choices, items: false, records: false) }
        postAiSwitch(SampleResultCard.message(language: language), id: SampleResultCard.messageID, projectID: SampleSecretaryWorkspace.projectID)
    }
    /// 0.5.1: 답장한 말풍선들(SampleReply).
    private func postRepliesLocked(now: Date) {
        if projects[SampleSecretaryWorkspace.projectID] == nil { seedSecretaryProjectLocked(now: now, ending: .choices, items: false, records: false) }
        guard var project = projects[SampleSecretaryWorkspace.projectID],
              let mine = project.messages.last(where: { $0["mine"] as? Bool == true && $0["channel"] as? String == nil }),
              let secretary = project.messages.last(where: { $0["memberId"] as? String == SampleSecretaryWorkspace.secretaryID }) else { return }
        let list = SampleReply.messages(language: language)
        for (index, fields) in list.enumerated() {
            var message = (fields["mine"] as? Bool == true ? mine : secretary).merging(fields) { $1 }
            message["at"] = SampleWorkspace.format(now.addingTimeInterval(Double(index - list.count) * 10))
            message["title"] = ""; message["attachments"] = [Any](); message["decisionId"] = NSNull(); message["choices"] = [String]()
            for key in ["reply", "replyTo", "memory", "sources"] { message[key] = nil }
            if fields["mine"] as? Bool == true { message["delivery"] = "delivered" } else { message["kind"] = "답변" }
            project.messages.append(message)
        }
        projects[SampleSecretaryWorkspace.projectID] = project
    }
    /// 0.5.0: 위를 읽는 중에 온 비서의 새 글.
    func postNewSample() {
        lock.withLock {
            postAiSwitch(SampleResultCard.newMessage(language: language), id: SampleResultCard.unreadID, projectID: SampleSecretaryWorkspace.projectID)
            changed()
        }
    }
    /// 상태를 바꾸고 실제 서버처럼 목록의 요약과 비서가 쓰는 AI 를 맞춘다.
    private func setAiSwitch(_ value: Object?, projectID: String) {
        guard var project = projects[projectID], var record = project.state["project"] as? Object, var secretary = record["secretary"] as? Object else { return }
        secretary["aiSwitch"] = value; record["secretary"] = secretary; project.state["project"] = record
        let state = value?["state"] as? String, to = ["switched", "returning"].contains(state) ? value?["to"] as? String : nil
        let limited = ["asking", "waiting"].contains(state)
        project.state["members"] = (project.state["members"] as? [Object] ?? []).map { member in
            guard member["kind"] as? String == "secretary" else { return member }
            // 한도에 걸린 비서는 명부에서 오류로 보인다.
            return member.merging(["cli": to ?? secretary["cli"] ?? "gemini", "status": limited ? "error" : "idle",
                                   "lastError": limited ? "사용 한도 해제를 기다립니다" : NSNull(), "fenceCode": limited ? "usage_wait" : NSNull(), "blockedReason": limited ? "usage_limit" : NSNull(),
                                   "statusObservation": ["source": "core", "observedAt": Self.timestamp(), "freshness": "fresh", "ownership": "verified", "consecutiveFailures": 0,
                                                         "error": limited ? ["code": "usage_limit", "note": "You've reached your usage limit"] as Object : NSNull()] as Object]) { $1 }
        }
        projects[projectID] = project
        bootstrap["projects"] = (bootstrap["projects"] as? [Object] ?? []).map { summary in
            guard summary["id"] as? String == projectID else { return summary }
            var next = summary
            next["secretaryAiSwitch"] = to.map { ["from": value?["from"] ?? "", "to": $0, "resetsAt": value?["resetsAt"] ?? NSNull()] as Object }
            return next
        }
        changed()
    }
    private func pressAiSwitch(projectID: String, input: Object) -> Reply {
        guard let record = projects[projectID]?.state["project"] as? Object, let secretary = record["secretary"] as? Object else { return missing("project_not_found") }
        let now = Date(), current = secretary["aiSwitch"] as? Object, state = current?["state"] as? String, action = input["action"] as? String ?? ""
        let changedMeanwhile = Self.json(["error": "비서가 쓰는 AI가 그사이 바뀌었어요. 다시 확인해 주세요.", "code": "secretary_ai_switch_changed"], status: 409)
        guard let current, input["episode"] as? String == current["episode"] as? String else { return changedMeanwhile }
        func t(_ ko: String, _ english: String) -> String { language == .en ? english : ko }
        let at = UsageLimitInfo.moment(SampleAiSwitch.resetsAt(now)), id = "sample-" + UUID().uuidString.lowercased()
        switch (action, state) {
        case ("return", "switched"), ("return", "returning"):
            goBackFromAiSwitch(projectID: projectID)
        case ("keep", "switched"), ("keep", "returning"):
            let to = current["to"] as? String ?? "claude"
            if var project = projects[projectID], var record = project.state["project"] as? Object, var secretary = record["secretary"] as? Object {
                secretary["cli"] = to; record["secretary"] = secretary; project.state["project"] = record; projects[projectID] = project
            }
            postAiSwitch(SampleAiSwitch.message(t("앞으로도 \(providerName(to))로 답할게요. 프로젝트 설정에서 언제든 바꿀 수 있어요.",
                                                  "I'll keep answering with \(providerName(to)). You can change this anytime in the project settings."), event: "note", to: to), id: id, projectID: projectID)
            setAiSwitch(nil, projectID: projectID)
        case ("use", "asking"):
            guard let cli = input["cli"] as? String, (current["choices"] as? [String] ?? []).contains(cli) else { return changedMeanwhile }
            saveAutoSwitch(["on": true, "ais": ["gemini", cli]])
            closeLimitCard(projectID: projectID)
            postAiSwitch(SampleAiSwitch.message(SampleAiSwitch.switchedText(cli, at: at, language: language), event: "switched", to: cli), id: id, projectID: projectID)
            setAiSwitch(SampleAiSwitch.state("switched", to: cli, now: now).merging(["messageId": id]) { $1 }, projectID: projectID)
        case ("wait", "asking"):
            if (settings["secretaryAutoSwitch"] as? Object)?["on"] as? Bool == nil { saveAutoSwitch(["on": false, "ais": [String]()]) }
            closeLimitCard(projectID: projectID)
            postAiSwitch(SampleAiSwitch.message(t("알겠어요. \(at)에 Gemini 한도가 풀리면 이어서 답할게요. 자동 전환은 설정에서 언제든 바꿀 수 있어요.",
                                                  "Okay. I'll continue when the Gemini limit resets on \(at). You can change automatic switching anytime in Settings."), event: "note"), id: id, projectID: projectID)
            setAiSwitch(SampleAiSwitch.state("waiting", now: now).merging(["messageId": id, "why": "off"]) { $1 }, projectID: projectID)
        default: return changedMeanwhile
        }
        return Self.json(["project": projects[projectID]?.state["project"] ?? [:]] as Object)
    }
    /// 하던 답을 마치고(2초) 원래 AI 로 돌아간 셈 친다.
    private func goBackFromAiSwitch(projectID: String) {
        guard let current = ((projects[projectID]?.state["project"] as? Object)?["secretary"] as? Object)?["aiSwitch"] as? Object else { return }
        setAiSwitch(current.merging(["state": "returning", "cause": "owner"]) { $1 }, projectID: projectID)
        later(.seconds(2)) { server in
            let at = UsageLimitInfo.moment(SampleAiSwitch.resetsAt(Date())), id = "sample-" + UUID().uuidString.lowercased()
            let text = server.language == .en ? "I'm back on Gemini. I'll continue when the usage limit resets on \(at)." : "Gemini로 돌아왔어요. \(at)에 사용 한도가 풀리면 이어서 답할게요."
            server.postAiSwitch(SampleAiSwitch.message(text, event: "note"), id: id, projectID: projectID)
            server.setAiSwitch(SampleAiSwitch.state("waiting", now: Date()).merging(["messageId": id, "why": "declined"]) { $1 }, projectID: projectID)
        }
    }
    private var settings: Object { bootstrap["settings"] as? Object ?? [:] }
    private func saveAutoSwitch(_ value: Object) {
        var next = settings
        next["secretaryAutoSwitch"] = value; bootstrap["settings"] = next; settingsRevision += 1
    }
    private func closeLimitCard(projectID: String) {
        guard var project = projects[projectID] else { return }
        project.state["decisions"] = decisions(of: project).map { $0["id"] as? String == SampleAiSwitch.decisionID ? $0.merging(["status": "delivered", "updatedAt": Self.timestamp()]) { $1 } : $0 }
        projects[projectID] = project
    }
    private static func arrivalProviders(_ value: Any?, arrival: SampleArrival) -> Object {
        var providers = value as? Object ?? [:]
        let signedOut = arrival == .needsAI || arrival == .needsAIOffer
        providers["claude"] = ["installed": true, "login": signedOut ? "no" : "yes"] as Object
        // 실제 서버처럼 Gemini 의 login 은 늘 모른다. 바로 쓸 수 있는지는 ready 가 말한다.
        providers["gemini"] = ["installed": true, "login": "unknown", "ready": arrival == .manyAIs ? "login_needed" : "ready"] as Object
        if arrival == .notInstalled { providers["codex"] = ["installed": false, "login": "no", "ready": "not_installed"] as Object }
        return providers
    }
    /// 실행을 꺼 둔 프로젝트의 칸.
    private static var stopped: Object { ["runnerEnabled": false, "connection": ["ok": false, "reason": "runner_off", "detail": NSNull()] as Object] }
    /// 견본의 '시작': 실행을 켜고 팀을 쉬는 상태로 되돌린다.
    private func startRunner(projectID: String) -> Reply {
        guard var project = projects[projectID], var record = project.state["project"] as? Object else { return missing("project_not_found") }
        let on: Object = ["runnerEnabled": true, "connection": ["ok": true, "reason": NSNull(), "detail": NSNull()] as Object]
        record.merge(on) { $1 }; project.state["project"] = record
        let members = (project.state["members"] as? [Object] ?? []).map { member in member["status"] as? String == "asleep" ? member.merging(["status": "idle"]) { $1 } : member }
        project.state["members"] = members
        projects[projectID] = project
        bootstrap["projects"] = (bootstrap["projects"] as? [Object] ?? []).map { $0["id"] as? String == projectID ? $0.merging(on) { $1 } : $0 }
        changed()
        return Self.json(members.first { $0["kind"] as? String == "conductor" } ?? [:] as Object)
    }

    private func secretarySetting(projectID: String) -> Reply {
        guard let record = projects[projectID]?.state["project"] as? Object else { return missing("project_not_found") }
        let secretary = record["secretary"] as? Object
        return Self.json(["mode": ["enabled": secretary != nil, "cli": secretary?["cli"] ?? "gemini"] as Object, "project": record] as Object)
    }
    /// 고른 AI 로 비서를 띄운다(견본): 띄우는 중을 거쳐 곧 준비된다.
    private func changeSecretary(projectID: String, input: Object) -> Reply {
        guard var project = projects[projectID], var record = project.state["project"] as? Object else { return missing("project_not_found") }
        guard input["enabled"] as? Bool != false else { return fail("secretary_always_on", status: 409) }
        guard !arrivalRetryFails else { return fail("secretary_adopt_failed", status: 503) }
        var secretary = record["secretary"] as? Object ?? ["enabled": true, "pmId": SampleSecretaryWorkspace.pmID]
        let cli: String = (input["cli"] as? String) ?? (secretary["cli"] as? String) ?? "claude"
        secretary["cli"] = cli
        secretary["setup"] = ["state": "starting"] as Object
        record["secretary"] = secretary; project.state["project"] = record
        projects[projectID] = project
        later(.seconds(2)) { $0.finishSecretary(projectID: projectID) }
        changed()
        return secretarySetting(projectID: projectID)
    }
    private func finishSecretary(projectID: String) {
        guard var project = projects[projectID], var record = project.state["project"] as? Object, var secretary = record["secretary"] as? Object else { return }
        secretary["setup"] = nil; secretary["memberId"] = SampleSecretaryWorkspace.secretaryID
        var members = project.state["members"] as? [Object] ?? []
        if let at = members.firstIndex(where: { $0["kind"] as? String == "secretary" }) { members[at]["cli"] = secretary["cli"] }
        else if var member = members.first(where: { $0["kind"] as? String == "conductor" }) {
            member["id"] = SampleSecretaryWorkspace.secretaryID; member["handle"] = SampleSecretaryWorkspace.secretaryID; member["kind"] = "secretary"
            member["name"] = language == .en ? "Assistant" : "비서"; member["role"] = language == .en ? "Your assistant" : "대표 비서"
            member["cli"] = secretary["cli"]; member["status"] = "idle"; member["now"] = ""
            members.insert(member, at: 0)
        }
        project.state["members"] = members
        record["secretary"] = secretary; project.state["project"] = record
        projects[projectID] = project
        changed()
    }

    // MARK: 0.5.0 웹 일에 쓸 브라우저 견본

    /// missing 은 Aside 를 골랐는데 그 Mac 에서 지워진 때.
    func useWebBrowser(_ kind: String) { lock.withLock { useWebBrowserLocked(kind) } }
    private var sampleBrowser: Object { (bootstrap["settings"] as? Object)?["webBrowser"] as? Object ?? ["kind": "own"] }
    private func useWebBrowserLocked(_ kind: String) {
        webBrowser = (kind != "missing", true)
        var settings = bootstrap["settings"] as? Object ?? [:]
        switch kind {
        case "aside", "missing": settings["webBrowser"] = ["kind": "aside"]
        case "custom": settings["webBrowser"] = ["kind": "custom", "name": "Claude in Chrome"]
        default: settings["webBrowser"] = nil
        }
        bootstrap["settings"] = settings
        var value = capabilities as? Object ?? [:], flags = value["capabilities"] as? Object ?? [:]
        flags["webBrowserChoice"] = true
        value["capabilities"] = flags
        capabilities = value
    }

    // MARK: 0.4.0 사이트 로그인 견본

    private func siteLogin(id: String, method: String, action: String?, query: [String: String], input: Object, request: URLRequest, body: Data?) -> Reply {
        guard var row = siteLogins[id] else { return missing("decision_not_found") }
        // 설정에서 IAMCEO 브라우저로 바꾸면 기다리던 카드에 칸이 나온다.
        if row.kind == .noaside, sampleBrowser["kind"] as? String == "own", row.state["phase"] as? String == "preparing" {
            row.state["phase"] = "ready"; row.state["reason"] = nil; row.state["browser"] = nil
        }
        let (answer, completed) = SampleSiteLogin.answer(&row, method: method, action: action, input: input, body: body,
                                                         key: request.value(forHTTPHeaderField: "X-Site-Login-Key"), after: Int(query["after"] ?? "") ?? 0)
        siteLogins[id] = row
        if completed, let (pid, index) = decisionIndex(id), var project = projects[pid], var list = project.state["decisions"] as? [Object], list[index]["status"] as? String == "open" {
            let now = Self.timestamp()
            var card = list[index]["siteLogin"] as? Object ?? [:]
            card["state"] = "done"; card["doneBy"] = "form"
            list[index]["siteLogin"] = card; list[index]["status"] = "delivered"; list[index]["choice"] = "done"
            list[index]["answeredAt"] = now; list[index]["deliveredAt"] = now; list[index]["updatedAt"] = now
            project.state["decisions"] = list
            projects[pid] = project
            changed()
        }
        switch answer {
        case .json(let value, let status): return Self.json(value, status: status)
        case .empty: return Reply(status: 204)
        case .refuse(let code, let status): return fail(code, status: status)
        case .lost: return Reply(status: 0)
        }
    }

    // MARK: 0.5.0 GitHub 연결 견본

    private func gitHubLogin(method: String) -> Reply {
        let (login, connected) = SampleGitHubConnect.answer(&githubLogin, method: method)
        if connected, let (pid, index) = decisionIndex(SampleGitHubConnect.decisionID), var project = projects[pid],
           var list = project.state["decisions"] as? [Object], list[index]["status"] as? String == "open" {
            let now = Self.timestamp()
            list[index]["githubConnect"] = ["state": "done", "account": SampleGitHubConnect.account]
            list[index]["status"] = "delivered"; list[index]["choice"] = "done"
            list[index]["answeredAt"] = now; list[index]["deliveredAt"] = now; list[index]["updatedAt"] = now
            project.state["decisions"] = list
            if let note = project.messages.last(where: { $0["memberId"] as? String == SampleSecretaryWorkspace.secretaryID }) {
                project.messages.append(SampleGitHubConnect.connected(note, at: now, language: language))
            }
            projects[pid] = project
            changed()
        }
        return Self.json(login)
    }
    #endif

    // MARK: 0.4.0 비서처럼 쓰는 본사와 예약

    /// 이 샘플 서버가 그 기능을 안다고 답하는가.
    private func serverCan(_ name: String) -> Bool { ((capabilities as? Object)?["capabilities"] as? Object)?[name] as? Bool == true }

    /// 본사 AI 가 비서처럼 말하는 서버로 만든다. 예약과 부르는 이름도 아는 서버다. 자료의 본사 직원은 총괄로 적혀 있어 실제 서버처럼 root 로 고친다.
    /// `flags`: 자료의 값과 상관없이 켜 둘 능력(시험과 화면 견본).
    private func seedHqLocked(flags names: [String]) {
        guard var project = projects[SampleSchedules.hqID], var record = project.state["project"] as? Object, var members = project.state["members"] as? [Object],
              let lead = members.firstIndex(where: { ["conductor", "root"].contains($0["kind"] as? String ?? "") }), var value = capabilities as? Object else { return }
        members[lead]["kind"] = "root"
        let secretary: Object = ["memberId": members[lead]["id"] ?? NSNull(), "character": SecretaryCharacter.gold.rawValue]
        record["hqSecretary"] = secretary
        project.state["project"] = record; project.state["members"] = members
        projects[SampleSchedules.hqID] = project
        setHqSummaryLocked(secretary)
        var flags = value["capabilities"] as? Object ?? [:]
        for name in names { flags[name] = true }
        value["capabilities"] = flags
        capabilities = value
    }
    private func setHqSummaryLocked(_ secretary: Object) {
        bootstrap["projects"] = (bootstrap["projects"] as? [Object] ?? []).map { summary in
            guard summary["id"] as? String == SampleSchedules.hqID else { return summary }
            var next = summary; next["hqSecretary"] = secretary
            return next
        }
    }

    private func seedSchedulesLocked(now: Date) {
        #if DEBUG
        let kind = LaunchOptions.value(after: "--schedules").flatMap(SampleSchedules.Kind.init(rawValue:)) ?? .normal
        #else
        let kind = SampleSchedules.Kind.normal
        #endif
        guard serverCan("schedules") else { schedules = []; return }
        let assistant = SampleSecretaryWorkspace.projectID
        schedules = SampleSchedules.rows(now: now, language: language, kind: kind, assistant: projects[assistant] != nil, promises: serverCan("recall"))
        // 본사가 비서처럼 말하지 않는 서버에는 본사 예약도 없다.
        if !serverCan("hqSecretary") { schedules.removeAll { $0["projectId"] as? String == SampleSchedules.hqID } }
        // 화면 견본: 예약으로 들어간 글 하나를 맨 앞에 둔다('예약 · 08:30').
        if kind == .many, var project = projects[assistant], var first = project.messages.first {
            let due = Self.timestamp(now.addingTimeInterval(-8 * 3600))
            first["id"] = "sa-s1"; first["at"] = due; first["reply"] = nil
            first["scheduled"] = ["scheduleId": "sch-week", "title": "", "dueAt": due] as Object
            project.messages.insert(first, at: 0)
            projects[assistant] = project
        }
    }

    private func patchSchedule(id: String, input: Object) -> Reply {
        guard let index = schedules.firstIndex(where: { $0["id"] as? String == id }) else { return missing("schedule_not_found") }
        if let code = SampleSchedules.patch(&schedules[index], input: input, now: Date()) {
            var body: Object = ["error": ServerErrorText.text(code, language: .ko) ?? code, "code": code]
            if code == "schedule_changed" { body["schedule"] = schedules[index] }
            return Self.json(body, status: 409)
        }
        changed()
        return Self.json(["schedule": schedules[index]])
    }
    private func deleteSchedule(id: String) -> Reply {
        guard let index = schedules.firstIndex(where: { $0["id"] as? String == id }) else { return missing("schedule_not_found") }
        if schedules[index]["state"] as? String != "removed" {
            schedules[index]["state"] = "removed"; schedules[index]["nextAt"] = NSNull()
            schedules[index]["revision"] = (schedules[index]["revision"] as? Int ?? 0) + 1
            changed()
        }
        return Self.json(["schedule": schedules[index]])
    }

    /// 0.3.1(A3·A8): 견본 요청의 단계를 바꾼다(요청 카드가 그 자리에서 고쳐지는지 보는 시험·견본). 실제 서버처럼 요청 줄과 함께
    /// Project.secretary.requests 요약(열린 수·막힌 수·바뀐 때)을 고치고 project 사건을 낸다.
    /// replyMessageID 를 주면 요청의 답 글(카드가 붙는 글)도 바꾼다.
    func moveOwnerRequest(_ id: String, projectID: String = SampleSecretaryWorkspace.projectID, to stage: String, closeNote: String? = nil,
                          resultMessageID: String? = nil, replyMessageID: String? = nil, now: Date = Date()) {
        lock.withLock {
            guard var board = ownerRequests[projectID], var project = projects[projectID] else { return }
            var open = board["open"] as? [Object] ?? [], closed = board["closed"] as? [Object] ?? []
            guard var request = (open + closed).first(where: { $0["id"] as? String == id }) else { return }
            open.removeAll { $0["id"] as? String == id }; closed.removeAll { $0["id"] as? String == id }
            let at = Self.timestamp(now)
            request["stage"] = stage; request["stageAt"] = at; request["updatedAt"] = at
            if let closeNote { request["closeNote"] = closeNote }
            if let resultMessageID { request["resultMessageId"] = resultMessageID }
            if let replyMessageID { request["replyMessageId"] = replyMessageID }
            if stage == "done" || stage == "dropped" { request["closedAt"] = at; closed.insert(request, at: 0) } else { request["closedAt"] = NSNull(); open.append(request) }
            board["open"] = open; board["closed"] = closed
            ownerRequests[projectID] = board
            if var info = project.state["project"] as? Object, var secretary = info["secretary"] as? Object {
                secretary["requests"] = ["open": open.count, "blocked": open.filter { $0["stage"] as? String == "blocked" }.count, "updatedAt": at] as Object
                info["secretary"] = secretary
                project.state["project"] = info
                projects[projectID] = project
            }
            changed()
        }
    }

    /// 0.5.1: 막힌 요청에 바로 푸는 자리(OwnerRequest.unblock)를 단다.
    func setUnblock(_ way: RequestUnblock, projectID: String = SampleSecretaryWorkspace.projectID) {
        lock.withLock {
            guard var board = ownerRequests[projectID], var open = board["open"] as? [Object],
                  let at = open.firstIndex(where: { $0["stage"] as? String == "blocked" }) else { return }
            open[at]["unblock"] = ["kind": way.kind.rawValue, "decisionId": way.decisionId] as Object
            board["open"] = open; ownerRequests[projectID] = board
            changed()
        }
    }

    /// 0.3.4: 샘플에서도 아잉이를 바꿔 볼 수 있다(이 기기에만 남는다).
    private func pickCharacter(projectID: String, input: Object) -> Reply {
        guard var project = projects[projectID], var record = project.state["project"] as? Object,
              let character = input["character"] as? String else { return missing("project_not_found") }
        if var hq = record["hqSecretary"] as? Object {
            hq["character"] = character; record["hqSecretary"] = hq; project.state["project"] = record
            projects[projectID] = project
            setHqSummaryLocked(hq)
            changed()
            return Self.json(["mode": ["enabled": false], "project": record] as Object)
        }
        guard var secretary = record["secretary"] as? Object else { return missing("project_not_found") }
        secretary["character"] = character; record["secretary"] = secretary; project.state["project"] = record
        projects[projectID] = project
        bootstrap["projects"] = (bootstrap["projects"] as? [Object] ?? []).map { summary in
            guard summary["id"] as? String == projectID else { return summary }
            var next = summary; next["secretaryCharacter"] = character
            return next
        }
        changed()
        return Self.json(["mode": ["enabled": true, "cli": "gemini"], "project": record] as Object)
    }

    private static func secretaryMode(_ project: Project) -> Bool {
        ((project.state["project"] as? Object)?["secretary"] as? Object)?["enabled"] as? Bool == true
    }

    private func kind(_ memberID: String, in project: Project) -> String? {
        (project.state["members"] as? [Object] ?? []).first { $0["id"] as? String == memberID }?["kind"] as? String
    }
    /// 비서처럼 말하는 직원인가(비서와 본사 AI).
    private func isSecretary(_ memberID: String, in project: Project) -> Bool { ["secretary", "root"].contains(kind(memberID, in: project)) }

    /// 비서가 아직 그 글을 읽는 중이면 하는 일을 바꾼다(서버는 도구를 부를 때마다 바꾼다).
    private func secretaryDoing(messageID: String, projectID: String, doing: String) {
        guard var project = projects[projectID], let index = project.messages.firstIndex(where: { $0["id"] as? String == messageID }),
              var reply = project.messages[index]["reply"] as? Object, reply["state"] as? String == "working" else { return }
        reply["doing"] = doing
        project.messages[index]["reply"] = reply
        projects[projectID] = project
        changed()
    }

    /// 비서의 답: 꼬리표 없는 답변 글(replyTo = 그 대표 글), 대표 글의 답 상태는 답함(readAt·replyId 를 남긴다).
    private func secretaryAnswer(projectID: String, memberID: String, name: String, messageID: String) {
        guard var project = projects[projectID] else { return }
        let answeredAt = Self.timestamp()
        let replyID = "sample-" + UUID().uuidString.lowercased()
        // 본사에는 PM 이 없고, 스스로 일하므로 답하면 쉰다. 둘러보기의 비서도 답을 마치면 쉰다(팀 화면에 '일하는 중'으로 남지 않게).
        let hq = kind(memberID, in: project) == "root"
        if hq || opening == .assistant, var members = project.state["members"] as? [Object], let at = members.firstIndex(where: { $0["id"] as? String == memberID }) {
            members[at]["status"] = "idle"; members[at]["now"] = ""
            project.state["members"] = members
        }
        // 둘러보기의 비서는 빠른 답이면 그대로 맡기고, 다른 말에는 샘플이라고 말한다.
        let asked = project.messages.first { $0["id"] as? String == messageID }?["body"] as? String ?? ""
        let story = opening == .assistant ? SampleStory.answer(to: asked, hq: hq, language: language) : nil
        var answer: Object = [
            "id": replyID, "projectId": projectID, "at": answeredAt, "mine": false, "memberId": memberID, "who": name, "kind": "답변", "title": "",
            "body": story?.body ?? (hq ? (language == .en ? "Sure, I'll look into it and get back to you." : "네, 확인해 보고 바로 알려 드릴게요.")
                : (language == .en ? "Sure, I'll check with the PM and get back to you." : "네, PM에게 확인해 보고 바로 알려 드릴게요.")),
            "targetMemberId": NSNull(), "targetName": NSNull(), "decisionId": NSNull(), "fileId": NSNull(), "attachments": [Any](),
            "delivery": NSNull(), "deliveryNote": NSNull(), "deliveryRevision": 0, "contextFileId": NSNull(), "fileIds": [Any](),
            "supersedes": NSNull(), "supersededBy": NSNull(),
        ]
        answer["replyTo"] = messageID
        project.messages.append(answer)
        if let index = project.messages.firstIndex(where: { $0["id"] as? String == messageID }) {
            let readAt = (project.messages[index]["reply"] as? Object)?["readAt"] ?? answeredAt
            var reply = Self.reply("replied", memberID: memberID, since: answeredAt)
            reply["readAt"] = readAt; reply["replyId"] = replyID
            project.messages[index]["reply"] = reply
        }
        projects[projectID] = project
        if story?.handsOver == true { handOverMeetingSummary(replyID: replyID) }
        #if DEBUG
        promoAnswered(projectID: projectID, messageID: messageID, replyID: replyID)
        #endif
        changed()
    }

    /// 둘러보기: 빠른 답으로 고른 회의용 요약이 요청 기록에 오르고 팀장 하나가 일을 시작한다.
    private func handOverMeetingSummary(replyID: String) {
        let pid = SampleSecretaryWorkspace.projectID
        guard var board = ownerRequests[pid], var open = board["open"] as? [Object], !open.contains(where: { $0["id"] as? String == SampleStory.meetingRequestID }) else { return }
        open.append(SampleStory.meetingRequest(replyID: replyID, now: Date(), language: language))
        board["open"] = open
        ownerRequests[pid] = board
        if var project = projects[pid], var info = project.state["project"] as? Object, var secretary = info["secretary"] as? Object {
            secretary["requests"] = ["open": open.count, "blocked": open.filter { $0["stage"] as? String == "blocked" }.count, "updatedAt": Self.timestamp()] as Object
            info["secretary"] = secretary
            project.state["project"] = info
            projects[pid] = project
        }
        putToWork("m-triage", doing: SampleStory.meetingWork(language))
        putToWork(SampleSecretaryWorkspace.pmID, doing: SampleStory.meetingHandedOver(language))
    }

    /// 그 팀장을 '일하는 중'으로 바꾼다.
    private func putToWork(_ memberID: String, doing: String) {
        guard let found = member(id: memberID), var project = projects[found.projectID], var members = project.state["members"] as? [Object] else { return }
        let now = Self.timestamp()
        members[found.index]["status"] = "working"; members[found.index]["now"] = doing
        for key in ["nowAt", "updatedAt", "lastActiveAt"] { members[found.index][key] = now }
        project.state["members"] = members
        projects[found.projectID] = project
    }

    /// 실제 서버의 Message.reply 와 같은 모양(shared/types.ts MessageReply).
    static func reply(_ state: String, memberID: String, since: String, reason: String? = nil) -> Object {
        var value: Object = ["state": state, "memberId": memberID, "since": since]
        if let reason { value["reason"] = reason }
        return value
    }

    #if DEBUG
    /// 화면 견본: 결제 프로젝트의 마지막 지시 둘(총괄에게, 카드 결제 구현에게)에 '답 쓰는 중', 첫 지시에 '답 없이 끝남'.
    private func previewReplies(now: Date) {
        guard var project = projects["sample-pay"] else { return }
        let chief = (project.state["members"] as? [Object] ?? []).first { $0["kind"] as? String == "conductor" }?["id"] as? String ?? "m-chief"
        let marks: [String: Object] = [
            "x2": Self.reply("no_reply", memberID: chief, since: Self.timestamp(now.addingTimeInterval(-36 * 60))),
            "x9": Self.reply("working", memberID: "m-card", since: Self.timestamp(now.addingTimeInterval(-2 * 60 - 5))),
            "x10": Self.reply("working", memberID: chief, since: Self.timestamp(now.addingTimeInterval(-20))),
        ]
        for index in project.messages.indices {
            if let id = project.messages[index]["id"] as? String, let mark = marks[id] { project.messages[index]["reply"] = mark }
        }
        projects["sample-pay"] = project
    }

    // MARK: 0.3.1 빈 화면 재현(DEBUG 전용)

    /// 0.3.1 재현: '다시 보내는 중' 대화. 높이가 크게 다른 글(30~60줄 보고 카드, 한 줄 시스템 알림, 내 글)을 섞어 넣고,
    /// 맨 끝은 총괄에게 보낸 내 글(보류·'다시 보내는 중 · 8분째')이다. 전체는 200개 이하다(앱은 200개 넘는 쪽을 거절한다).
    /// 상태 묶음은 최근 50개라 미리 보기 → 첫 쪽 넘김 길도 탄다. 프로젝트를 고르지 않으면 본사가 아닌 첫 프로젝트.
    /// 실제 서버가 되풀이해 보낼 때 앱이 받는 변화는 `retryTick` 이 흉내 낸다.
    func seedHeldThread(projectID: String? = nil, count: Int = 160, now: Date = Date()) {
        lock.withLock { seedHeldThreadLocked(projectID: projectID, count: count, now: now) }
    }

    /// 보류 글의 다시 보내기 한 번: 시스템 알림 한 줄, 보류 글의 deliveryRevision·reply.since 를 바꾸고, 총괄 상태를
    /// '안 보임 ↔ 확인 중'으로 뒤집는다(iPhone 대화 칸 위 메모 띠가 켜지고 꺼진다).
    func retryTick(projectID: String? = nil) {
        lock.withLock { retryTickLocked(projectID: projectID) }
    }

    private func heldProjectID(_ projectID: String?) -> String? {
        if let projectID { return projects[projectID] == nil ? nil : projectID }
        let order = (bootstrap["projects"] as? [Object] ?? []).filter { $0["isHq"] as? Bool != true }.compactMap { $0["id"] as? String }
        return order.first { projects[$0] != nil }
    }

    private func seedHeldThreadLocked(projectID: String?, count: Int, now: Date) {
        guard let pid = heldProjectID(projectID), var project = projects[pid] else { return }
        let members = project.state["members"] as? [Object] ?? []
        guard let chief = members.first(where: { $0["kind"] as? String == "conductor" }), let chiefID = chief["id"] as? String else { return }
        let workers = members.filter { $0["kind"] as? String == "worker" }
        let total = min(200, max(2, count))
        let english = language == .en
        var rows: [Object] = []
        func row(_ id: String, at: Date, mine: Bool, member: Object?, kind: String, title: String, body: String) -> Object {
            let who: Any = mine ? "나" : (member?["name"] ?? (english ? "System" : "시스템"))
            let delivery: Any = mine ? "delivered" : NSNull()
            return [
                "id": id, "projectId": pid, "at": Self.timestamp(at), "mine": mine, "memberId": member?["id"] ?? NSNull(),
                "who": who, "kind": kind, "title": title, "body": body,
                "targetMemberId": NSNull(), "targetName": NSNull(), "decisionId": NSNull(), "fileId": NSNull(), "attachments": [Any](),
                "delivery": delivery, "deliveryNote": NSNull(), "deliveryRevision": 0, "contextFileId": NSNull(),
                "fileIds": [Any](), "supersedes": NSNull(), "supersededBy": NSNull(),
            ]
        }
        // 이틀에 걸쳐 고르게 늘어놓는다(날짜 구분 줄도 생긴다). 맨 끝 글은 8분 전.
        let start = now.addingTimeInterval(-2 * 86_400)
        let step = (2 * 86_400 - 8 * 60) / Double(total)
        for index in 0..<(total - 1) {
            let at = start.addingTimeInterval(Double(index) * step)
            let id = "held-\(index)"
            switch index % 6 {
            case 0, 3:
                // 긴 보고 카드: 30~60줄 마크다운.
                let lines = 30 + (index * 7) % 31
                let member = workers.isEmpty ? chief : workers[index % workers.count]
                var body = english ? "## Result\n" : "## 결과\n"
                for line in 0..<lines {
                    body += english ? "- Step \(line + 1): checked the payment screen copy and the receipt mail for case \(index)-\(line)\n"
                        : "- \(line + 1)단계: 결제 화면 문구와 영수증 메일을 \(index)-\(line) 경우로 확인했습니다\n"
                }
                rows.append(row(id, at: at, mine: false, member: member, kind: "완료",
                                title: english ? "Report \(index)" : "보고 \(index)", body: body))
            case 1, 4:
                // 한 줄 시스템 알림.
                rows.append(row(id, at: at, mine: false, member: nil, kind: "시스템", title: "",
                                body: english ? "Delivery check \(index)" : "전달 확인 \(index)"))
            default:
                rows.append(row(id, at: at, mine: true, member: nil, kind: "나", title: "",
                                body: english ? "Please check case \(index)" : "\(index)번 경우를 봐 주세요"))
            }
        }
        // 맨 끝: 총괄에게 보낸 내 글. 세션이 보이지 않아 보류됐고, 서버가 8분째 다시 보내는 중이다.
        var held = row("held-last", at: now.addingTimeInterval(-8 * 60), mine: true, member: nil, kind: "나", title: "",
                       body: english ? "Hold the release until the receipt mail is fixed" : "영수증 메일 고칠 때까지 배포는 보류해 주세요")
        held["delivery"] = "held"
        held["deliveryNote"] = english ? "The session is not visible" : "세션이 보이지 않음"
        held["reply"] = Self.reply("queued", memberID: chiefID, since: Self.timestamp(now.addingTimeInterval(-8 * 60)), reason: "retry_wait")
        rows.append(held)
        project.messages = rows
        if var list = project.state["members"] as? [Object], let at = list.firstIndex(where: { $0["id"] as? String == chiefID }) {
            list[at]["status"] = "offline"
            project.state["members"] = list
        }
        projects[pid] = project
        changed()
    }

    private func retryTickLocked(projectID: String?) {
        guard let pid = heldProjectID(projectID), var project = projects[pid] else { return }
        let now = Date()
        let english = language == .en
        let ticks = project.messages.filter { ($0["id"] as? String)?.hasPrefix("held-retry-") == true }.count + 1
        var notice: Object = [
            "id": "held-retry-\(ticks)-" + UUID().uuidString.prefix(8).lowercased(), "projectId": pid, "at": Self.timestamp(now), "mine": false,
            "memberId": NSNull(), "who": english ? "System" : "시스템", "kind": "시스템", "title": "",
            "body": english ? "Retrying delivery to the lead (\(ticks))" : "총괄에게 다시 보내는 중 (\(ticks)번째)",
        ]
        for key in ["targetMemberId", "targetName", "decisionId", "fileId", "deliveryNote", "contextFileId", "supersedes", "supersededBy"] { notice[key] = NSNull() }
        notice["attachments"] = [Any](); notice["fileIds"] = [Any](); notice["delivery"] = NSNull(); notice["deliveryRevision"] = 0
        project.messages.append(notice)
        if project.messages.count > 200 { project.messages.removeFirst(project.messages.count - 200) }
        if let index = project.messages.lastIndex(where: { $0["delivery"] as? String == "held" }) {
            project.messages[index]["deliveryRevision"] = (project.messages[index]["deliveryRevision"] as? Int ?? 0) + 1
            if var reply = project.messages[index]["reply"] as? Object {
                reply["since"] = Self.timestamp(now.addingTimeInterval(-8 * 60 - Double(ticks)))
                project.messages[index]["reply"] = reply
            }
        }
        if var list = project.state["members"] as? [Object], let at = list.firstIndex(where: { $0["kind"] as? String == "conductor" }) {
            // 확인할 수 없는 관측이면 '상태 확인 불가' 띠가 켜지고, 확인된 관측이면 꺼진다.
            let uncertain = ticks % 2 == 1
            list[at]["status"] = "offline"
            list[at]["statusObservation"] = ["source": "core", "observedAt": Self.timestamp(now), "freshness": uncertain ? "unknown" : "fresh",
                                             "ownership": uncertain ? "unknown" : "verified", "consecutiveFailures": uncertain ? ticks : 0, "error": NSNull()] as Object
            list[at]["updatedAt"] = Self.timestamp(now)
            project.state["members"] = list
        }
        projects[pid] = project
        changed()
    }

    /// `--held-thread-preview`: 위 대화를 넣고, 앱이 떠 있는 동안 20초마다 다시 보내기를 흉내 낸다(iPhone 은 뒤로 가면 앱째 멈춘다).
    private func startHeldPreview(now: Date) {
        seedHeldThreadLocked(projectID: nil, count: 160, now: now)
        Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(20))
                guard let self else { return }
                self.retryTick()
            }
        }
    }
    #endif

    private func answerDecision(id: String, input: Object) -> Reply {
        guard let (pid, index) = decisionIndex(id), var project = projects[pid], var list = project.state["decisions"] as? [Object] else {
            return missing("decision_not_found")
        }
        var decision = list[index]
        guard decision["status"] as? String == "open" else {
            // 같은 답을 다시 보낸 것이면 그대로 돌려준다. 다른 답이면 이미 정해졌다고 알린다.
            if decision["choice"] as? String == input["choice"] as? String { return Self.json(decision) }
            return fail("decision_closed", status: 409)
        }
        let now = Self.timestamp()
        decision["status"] = "answered"
        decision["choice"] = input["choice"] ?? NSNull()
        decision["note"] = (input["note"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? NSNull()
        decision["batch"] = input["batch"] as? Bool ?? false
        // 0.2.7: 결재 답 첨부(실제 서버처럼 올린 첨부를 답에 남긴다).
        let attached = (input["fileIds"] as? [String] ?? []).compactMap { uploads[$0] }
        if !attached.isEmpty { decision["answerAttachments"] = attached }
        decision["lastAnswerAttachments"] = nil
        decision["answeredAt"] = now; decision["updatedAt"] = now
        list[index] = decision
        project.state["decisions"] = list
        projects[pid] = project
        changed()
        // 실제 서버처럼 답은 곧 물은 팀장에게 전달된다.
        later(deliveryDelay) { server in server.markDelivered(decisionID: id) }
        return Self.json(decision)
    }

    /// 0.3.1(R4) '다르게 답하기' 흉내: 비서가 대표 말로 답한 카드만, 기간 안, 한 번. 앞 답을 previousAnswer 로 남기고 대표 답으로 바꾼다.
    private func reanswerDecision(id: String, input: Object) -> Reply {
        guard let (pid, index) = decisionIndex(id), var project = projects[pid], var list = project.state["decisions"] as? [Object] else {
            return missing("decision_not_found")
        }
        var decision = list[index]
        let status = decision["status"] as? String ?? ""
        if status == "open" { return fail("decision_reanswer_open", status: 409) }
        if status == "closed" { return fail("decision_closed", status: 409) }
        guard decision["answeredBy"] as? String == "secretary" else { return fail("decision_reanswer_not_secretary", status: 409) }
        guard input["expectedVersion"] as? String == decision["updatedAt"] as? String else { return fail("decision_changed", status: 409) }
        if let until = (decision["reanswerableUntil"] as? String).flatMap(parseISODate), until <= Date() { return fail("decision_reanswer_expired", status: 409) }
        let choice = input["choice"] as? String
        let note = (input["note"] as? String).flatMap { $0.isEmpty ? nil : $0 }
        if choice == decision["choice"] as? String && note == decision["note"] as? String { return Self.json(decision) }
        let now = Self.timestamp()
        decision["previousAnswer"] = ["choice": decision["choice"] ?? NSNull(), "note": decision["note"] ?? NSNull(), "answeredBy": "secretary",
                                      "answeredAt": decision["answeredAt"] ?? NSNull(), "sourceMessageId": decision["answerSourceMessageId"] ?? NSNull(),
                                      "quote": decision["answerQuote"] ?? NSNull()] as Object
        decision["choice"] = choice ?? NSNull(); decision["note"] = note ?? NSNull()
        decision["status"] = "answered"; decision["answeredAt"] = now; decision["updatedAt"] = now; decision["deliveredAt"] = NSNull()
        for key in ["answeredBy", "answerSourceMessageId", "answerQuote", "reanswerableUntil", "retiredAt"] { decision.removeValue(forKey: key) }
        list[index] = decision
        project.state["decisions"] = list
        projects[pid] = project
        changed()
        later(deliveryDelay) { server in server.markDelivered(decisionID: id) }
        return Self.json(decision)
    }

    /// 0.4.0: 끝난 결재의 답을 더는 따르지 않거나 다시 따른다. 답과 기록은 그대로다.
    private func retireDecision(id: String, input: Object) -> Reply {
        guard let (pid, index) = decisionIndex(id), var project = projects[pid], var list = project.state["decisions"] as? [Object] else { return missing("decision_not_found") }
        guard serverCan("recall") else { return fail("decision_retire_off", status: 409) }
        var decision = list[index]
        guard decision["status"] as? String != "open" else { return fail("decision_retire_unanswered", status: 409) }
        let now = Self.timestamp()
        decision["retiredAt"] = input["retired"] as? Bool == true ? now : nil
        decision["updatedAt"] = now
        list[index] = decision
        project.state["decisions"] = list
        projects[pid] = project
        changed()
        return Self.json(decision)
    }

    /// 결재됨의 '다시 열기'(4차 리뷰 ui-1). 실제 서버(flows/owner.ts·store.reopenDecision)와 같게: AI 가 닫은 결재만 열고,
    /// 직전 답을 last* 로 옮기고 닫은 표시를 지운다.
    private func reopenDecision(id: String) -> Reply {
        guard let (pid, index) = decisionIndex(id), var project = projects[pid], var list = project.state["decisions"] as? [Object] else {
            return missing("decision_not_found")
        }
        var decision = list[index]
        guard decision["status"] as? String == "closed", let kind = decision["closeKind"] as? String, !kind.isEmpty else {
            return fail("decision_reopen_refused", status: 409)
        }
        let closer = decision["closedBy"] as? String ?? "AI"
        let reason = (decision["closeReason"] as? String).map { $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") } ?? ""
        if language == .en {
            decision["reopenNote"] = "You reopened a decision closed by \(closer)" + (reason.isEmpty ? "" : " (reason it was closed: \(reason))")
        } else {
            let particle = closer.unicodeScalars.last.map { (0xAC00...0xD7A3).contains($0.value) && ($0.value - 0xAC00) % 28 != 0 } == true ? "이" : "가"
            decision["reopenNote"] = "\(closer)\(particle) 닫았던 결재를 대표가 다시 열었습니다" + (reason.isEmpty ? "" : "(닫은 이유: \(reason))")
        }
        if let choice = decision["choice"] as? String { decision["lastChoice"] = choice }
        if let note = decision["note"] as? String { decision["lastNote"] = note }
        if let attached = decision["answerAttachments"] as? [Object], !attached.isEmpty { decision["lastAnswerAttachments"] = attached }
        decision["answerAttachments"] = nil
        decision["retiredAt"] = nil
        decision["status"] = "open"
        for key in ["choice", "note", "answeredAt", "deliveredAt", "closeKind", "closeReason", "closeQuote", "closedBy", "closedAt"] {
            decision[key] = NSNull()
        }
        decision["batch"] = false
        decision["updatedAt"] = Self.timestamp()
        list[index] = decision
        project.state["decisions"] = list
        projects[pid] = project
        changed()
        return Self.json(decision)
    }

    private func markDelivered(decisionID: String) {
        guard let (pid, index) = decisionIndex(decisionID), var project = projects[pid], var list = project.state["decisions"] as? [Object],
              list[index]["status"] as? String == "answered" else { return }
        let now = Self.timestamp()
        list[index]["status"] = "delivered"; list[index]["deliveredAt"] = now; list[index]["updatedAt"] = now
        project.state["decisions"] = list
        if opening == .assistant { SampleStory.settle(decision: decisionID, state: &project.state, at: now, language: language) }
        projects[pid] = project
        // 둘러보기: 답을 기다리던 팀장이 그 답을 받아 일을 시작한다.
        if opening == .assistant, let next = SampleStory.workAfter(decision: decisionID, language: language) { putToWork(next.memberID, doing: next.doing) }
        #if DEBUG
        promoDelivered(decisionID: decisionID)
        #endif
        changed()
    }

    private func decisionIndex(_ id: String) -> (String, Int)? {
        for (pid, project) in projects {
            if let index = decisions(of: project).firstIndex(where: { $0["id"] as? String == id }) { return (pid, index) }
        }
        return nil
    }

    private func writeTodo(id: String, drop: Bool, input: Object, versioned: Bool) -> Reply {
        for (pid, var project) in projects {
            guard var todos = project.state["todos"] as? [Object], let index = todos.firstIndex(where: { $0["id"] as? String == id }) else { continue }
            let now = Self.timestamp()
            var todo = todos[index]
            let done = drop ? true : (input["done"] as? Bool ?? true)
            // 0.2.7: 할 일 닫기 결과(했음·필요 없음·팀장에게 맡김). 실제 서버(flows/owner.ts setTodoDone)와 같게 메모가 까닭이 된다.
            let outcome = drop ? "dropped" : (input["outcome"] as? String).flatMap { ["dropped", "delegated"].contains($0) ? $0 : nil }
            todo["done"] = done
            todo["doneAt"] = done ? now : NSNull()
            todo["outcome"] = done ? (outcome ?? "done") : NSNull()
            if drop { todo["closeReason"] = input["reason"] ?? NSNull(); todo["closedBy"] = language == .en ? "you" : "나" }
            if !drop, done, let outcome {
                let note = (input["note"] as? String).flatMap { $0.isEmpty ? nil : $0 }
                if let note { todo["closeReason"] = note }
                else if outcome == "dropped" { todo["closeReason"] = language == .en ? "You marked it not needed" : "대표가 필요 없음으로 정리" }
                else { todo["closeReason"] = NSNull() }
                todo["closedBy"] = language == .en ? "you" : "나"
            }
            if !drop, done, outcome != "dropped", let note = input["note"] as? String, !note.isEmpty { todo["completionNote"] = note }
            if !done { todo["completionNote"] = NSNull(); todo["closeReason"] = NSNull(); todo["closedBy"] = NSNull() }
            todos[index] = todo
            project.state["todos"] = todos
            var revisions = project.revisions["todos"] as? Object ?? [:]
            let revision = (revisions[id] as? Int ?? 0) + 1
            revisions[id] = revision
            project.revisions["todos"] = revisions
            projects[pid] = project
            changed()
            return Self.json(versioned ? ["todo": todo, "revision": revision] : todo)
        }
        return missing("todo_not_found")
    }

    private func writeSettings(_ input: Object, versioned: Bool) -> Reply {
        var settings = bootstrap["settings"] as? Object ?? [:]
        for (key, value) in input {
            if key == "ranks" || key == "codexRanks" || key == "geminiRanks", let patch = value as? Object {
                var ranks = settings[key] as? Object ?? [:]
                for (rank, change) in patch {
                    var current = ranks[rank] as? Object ?? [:]
                    for (field, item) in change as? Object ?? [:] { current[field] = item }
                    ranks[rank] = current
                }
                settings[key] = ranks
            } else if key == "ownerAddress", value as? String == "" {
                settings[key] = nil
            } else if key == "secretaryAutoSwitch" {
                // 0.5.0: 허락한 AI 는 서버가 채운다. on 이 null 이면 바꾸지 않는다.
                guard let on = (value as? Object)?["on"] as? Bool else { continue }
                settings[key] = ["on": on, "ais": on ? ["gemini", "claude"] : [String]()] as Object
                #if DEBUG
                if !on { for pid in projects.keys { goBackFromAiSwitch(projectID: pid) } }
                #endif
            } else { settings[key] = value }
        }
        bootstrap["settings"] = settings
        settingsRevision += 1
        changed()
        return Self.json(versioned ? ["settings": settings, "revision": settingsRevision] : settings)
    }

    private func writeMember(id: String, input: Object, versioned: Bool) -> Reply {
        guard let found = member(id: id), var project = projects[found.projectID], var members = project.state["members"] as? [Object] else { return missing("member_not_found") }
        var member = members[found.index]
        for key in ["cli", "modelOverride", "effortOverride"] where input.keys.contains(key) { member[key] = input[key] }
        member["updatedAt"] = Self.timestamp()
        members[found.index] = member
        project.state["members"] = members
        var revisions = project.revisions["members"] as? Object ?? [:]
        var revision = revisions[id] as? Object ?? ["configRevision": 0, "sessionGeneration": 1]
        revision["configRevision"] = (revision["configRevision"] as? Int ?? 0) + 1
        revisions[id] = revision
        project.revisions["members"] = revisions
        projects[found.projectID] = project
        changed()
        guard versioned else { return Self.json(member) }
        return Self.json(["member": member, "configRevision": revision["configRevision"] ?? 1, "sessionGeneration": revision["sessionGeneration"] ?? 1])
    }

    /// 팀장 상세의 재우기·깨우기·멈추기·문맥 압축. 상태만 바꾼다.
    private func memberAction(id: String, action: String) -> Reply {
        guard let found = member(id: id), var project = projects[found.projectID], var members = project.state["members"] as? [Object] else { return missing("member_not_found") }
        var member = members[found.index]
        let now = Self.timestamp()
        switch action {
        case "sleep": member["status"] = "asleep"; member["now"] = ""; member["nowAt"] = NSNull(); member["subagents"] = 0
        case "resume", "interrupt": member["status"] = "idle"
        default:
            // 압축은 실제처럼 '도는 중'을 거쳐 끝난다. 앱은 새 압축 기록이 끝난 것을 보고 확인을 마친다.
            var context = member["contextState"] as? Object ?? [:]
            context["compaction"] = ["id": "sample-" + UUID().uuidString.lowercased(), "trigger": "manual", "phase": "running", "reason": NSNull(),
                                     "requestedAt": now, "startedAt": now, "finishedAt": NSNull()]
            member["contextState"] = context
            later(deliveryDelay * 2) { server in server.finishCompaction(memberID: id) }
        }
        member["updatedAt"] = now
        members[found.index] = member
        project.state["members"] = members
        projects[found.projectID] = project
        changed()
        return Self.json(member)
    }

    private func finishCompaction(memberID: String) {
        guard let found = member(id: memberID), var project = projects[found.projectID], var members = project.state["members"] as? [Object] else { return }
        var member = members[found.index]
        var context = member["contextState"] as? Object ?? [:]
        guard var compaction = context["compaction"] as? Object, compaction["phase"] as? String == "running" else { return }
        let now = Self.timestamp()
        compaction["phase"] = "succeeded"; compaction["finishedAt"] = now
        context["compaction"] = compaction
        let pct = 6
        if var measurement = context["measurement"] as? Object {
            let window = measurement["window"] as? Int ?? 200_000
            measurement["tokens"] = window * pct / 100; measurement["measuredAt"] = now
            context["measurement"] = measurement
        }
        member["contextState"] = context
        member["contextPct"] = pct
        member["updatedAt"] = now
        members[found.index] = member
        project.state["members"] = members
        projects[found.projectID] = project
        changed()
    }

    private func upload(request: URLRequest, body: Data) -> Reply {
        guard let type = request.value(forHTTPHeaderField: "Content-Type"), let range = type.range(of: "boundary=") else {
            return fail("multipart_required", status: 400)
        }
        let boundary = Data(("--" + type[range.upperBound...].trimmingCharacters(in: CharacterSet(charactersIn: "\""))).utf8)
        let separator = Data("\r\n\r\n".utf8)
        guard let start = body.range(of: boundary), let headerEnd = body.range(of: separator, in: start.upperBound..<body.endIndex),
              let end = body.range(of: Data("\r\n".utf8) + boundary, in: headerEnd.upperBound..<body.endIndex) else {
            return fail("upload_file_missing", status: 400)
        }
        let header = String(decoding: body[start.upperBound..<headerEnd.lowerBound], as: UTF8.self)
        let name = header.range(of: "filename=\"").flatMap { open in header[open.upperBound...].split(separator: "\"").first.map(String.init) } ?? "file"
        let mime = header.components(separatedBy: "\r\n").first { $0.lowercased().hasPrefix("content-type:") }
            .map { String($0.dropFirst("content-type:".count)).trimmingCharacters(in: .whitespaces) } ?? "application/octet-stream"
        let bytes = Data(body[headerEnd.upperBound..<end.lowerBound])
        let attachmentID = "sample-" + UUID().uuidString.lowercased()
        let url = "/files/\(attachmentID)/" + (name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "file")
        // 받을 때는 디코딩한 경로(URL.path)로 찾는다. 한글·띄어쓰기 이름(iPhone 사진 '사진-…')도 같은 열쇠가 되게
        // 디코딩한 경로로 넣는다(4차 리뷰 ui-2).
        blobs[url.removingPercentEncoding ?? url] = (mime, bytes)
        let attachment: Object = ["id": attachmentID, "name": name, "mime": mime, "size": bytes.count, "url": url, "path": "", "isImage": mime.hasPrefix("image/")]
        uploads[attachmentID] = attachment
        return Self.json(attachment)
    }

    // MARK: - 실시간

    /// 무엇이든 바뀌면 순번을 올리고 열린 연결에 알린다. 앱은 순번이 오른 ping 을 받으면 최신 상태를 다시 읽는다(실제 서버의 규약).
    private func changed() {
        seq += 1
        let frame = Self.encode(["type": "ping", "epoch": epoch, "seq": seq])
        sockets.values.forEach { $0.enqueue(frame) }
    }

    fileprivate func openSocket() -> SampleRealtimeTransport {
        let transport = SampleRealtimeTransport()
        let socketID = transport.id
        transport.onClose = { [weak self] in
            guard let self else { return }
            self.lock.withLock { _ = self.sockets.removeValue(forKey: socketID) }
        }
        let pause = lock.withLock { heartbeat }
        transport.pulse = Task { [weak self, weak transport] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: pause) } catch { return }
                guard let self, let transport else { return }
                self.lock.withLock { transport.enqueue(Self.encode(["type": "ping", "epoch": self.epoch, "seq": self.seq])) }
            }
        }
        // hello 와 등록을 한 잠금 안에서 한다. 그 사이의 변경 알림이 hello 보다 앞서거나 빠지지 않는다.
        lock.withLock {
            sockets[socketID] = transport
            transport.enqueue(Self.encode(["type": "hello", "protocol": 2, "epoch": epoch, "seq": seq, "heartbeatMs": 15_000, "staleAfterMs": 45_000]))
        }
        return transport
    }

    private func later(_ delay: Duration, _ action: @escaping @Sendable (SampleServer) -> Void) {
        Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard let self else { return }
            self.lock.withLock { action(self) }
        }
    }

    // MARK: - 도움

    /// 실제 서버처럼 코드와 그 코드의 대표 문장을 싣는다. 그래서 영어 화면에서는 앱이 코드의 영어 문장을 고른다(4차 리뷰 lang-7).
    private func fail(_ code: String, status: Int) -> Reply {
        Self.json(["error": ServerErrorText.text(code, language: .ko) ?? code, "code": code], status: status)
    }
    private func missing(_ code: String = "not_found") -> Reply { fail(code, status: 404) }
    static func json(_ value: Any, status: Int = 200) -> Reply {
        Reply(status: status, headers: ["Content-Type": "application/json", "Cache-Control": "no-store"], body: encode(value))
    }
    static func encode(_ value: Any) -> Data { (try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed])) ?? Data("{}".utf8) }
    static func timestamp(_ date: Date = Date()) -> String { SampleWorkspace.format(date) }
    static func oneLine(_ text: String, limit: Int) -> String {
        let line = text.split(whereSeparator: \.isNewline).first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
        return line.count > limit ? String(line.prefix(limit)) + "…" : line
    }
}

#if DEBUG
/// 촬영용 견본(PromoSample.swift)이 쓰는 창구. 이 서버의 자료는 이 파일 밖에서 보이지 않아 여기에 둔다. promoLocked 말고는 잠금을 잡은 채 부른다.
extension SampleServer {
    struct PromoDesk {
        var state: Object
        var messages: [Object]
        var activity: [String: [Object]]
        var deliveryNotices: Any
        var requests: Object
    }
    func promoDesk() -> PromoDesk? {
        let id = SampleSecretaryWorkspace.projectID
        return projects[id].map { PromoDesk(state: $0.state, messages: $0.messages, activity: $0.activity, deliveryNotices: $0.deliveryNotices, requests: ownerRequests[id] ?? [:]) }
    }
    func savePromoDesk(_ desk: PromoDesk) {
        let id = SampleSecretaryWorkspace.projectID
        projects[id]?.state = desk.state; projects[id]?.messages = desk.messages
        projects[id]?.activity = desk.activity; projects[id]?.deliveryNotices = desk.deliveryNotices
        ownerRequests[id] = desk.requests
        for file in desk.state["files"] as? [Object] ?? [] { if let fileID = file["id"] as? String { files[fileID] = file } }
        changed()
    }
    /// 본사와 이 프로젝트만 남기고, 이 이야기에 없는 예약과 결정 기록을 비운다.
    func openPromoDesk() -> PromoDesk? {
        let id = SampleSecretaryWorkspace.projectID, kept = [SampleSchedules.hqID, id]
        projects = projects.filter { kept.contains($0.key) }
        bootstrap["projects"] = (bootstrap["projects"] as? [Object] ?? []).filter { kept.contains($0["id"] as? String ?? "") }
        schedules = []; secretaryRules[id] = []; secretaryPastRules[id] = []; requestItems = [:]
        return promoDesk()
    }
    func promoLocked<T>(_ body: () -> T) -> T { lock.withLock(body) }
    func promoLater(_ seconds: Double, _ action: @escaping @Sendable (SampleServer) -> Void) { later(.seconds(seconds), action) }
    func sendPromoMessage(_ input: Object) -> Reply { sendMessage(projectID: SampleSecretaryWorkspace.projectID, input: input) }
}
#endif

/// 샘플 자료를 불러와 시각을 '지금'으로 옮긴다.
enum SampleWorkspace {
    /// 그 언어의 자료(W): 영어는 같은 회사·같은 흐름의 영어 벌, 그 밖은 한국어 벌.
    static func source(_ language: AppLanguage) -> String { language == .en ? SampleWorkspaceData.english : SampleWorkspaceData.json }

    static func load(now: Date = Date(), language: AppLanguage = .current) -> [String: Any] {
        guard let object = try? JSONSerialization.jsonObject(with: Data(source(language).utf8)) as? [String: Any] else { return [:] }
        let base = (object["baseTime"] as? String).flatMap(parse) ?? now
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        // 날짜만 적힌 값(사용량의 날짜 칸, 자료는 UTC 로 만든다)은 기준일에서 이 기기의 오늘까지 날 수만큼 옮긴다.
        var utc = Calendar(identifier: .gregorian); utc.timeZone = TimeZone(identifier: "UTC") ?? .current
        var local = Calendar(identifier: .gregorian); local.timeZone = .current
        let today = utc.date(from: local.dateComponents([.year, .month, .day], from: now)) ?? now
        let days = utc.dateComponents([.day], from: utc.startOfDay(for: base), to: today).day ?? 0
        var data = shift(object, by: now.timeIntervalSince(base), days: days, formatter: formatter, calendar: utc) as? [String: Any] ?? [:]
        if var usage = data["usage"] as? [String: [String: Any]] {
            for key in usage.keys { usage[key]?["timeZone"] = TimeZone.current.identifier }
            data["usage"] = usage
        }
        return data
    }

    /// 자료 속 시각·날짜 문자열을 모두 같은 만큼 옮긴다. 다른 글(제목·본문)은 그대로다.
    private static func shift(_ value: Any, by offset: TimeInterval, days: Int, formatter: ISO8601DateFormatter, calendar: Calendar) -> Any {
        switch value {
        case let object as [String: Any]: return object.mapValues { shift($0, by: offset, days: days, formatter: formatter, calendar: calendar) }
        case let array as [Any]: return array.map { shift($0, by: offset, days: days, formatter: formatter, calendar: calendar) }
        case let text as String where text.count == 24:
            guard text.wholeMatch(of: #/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/#) != nil, let date = formatter.date(from: text) else { return text }
            return formatter.string(from: date.addingTimeInterval(offset))
        case let text as String where text.count == 10:
            guard let match = text.wholeMatch(of: #/(\d{4})-(\d{2})-(\d{2})/#),
                  let day = calendar.date(from: DateComponents(year: Int(match.1), month: Int(match.2), day: Int(match.3))),
                  let moved = calendar.date(byAdding: .day, value: days, to: day) else { return text }
            let parts = calendar.dateComponents([.year, .month, .day], from: moved)
            return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
        default: return value
        }
    }

    static func parse(_ text: String) -> Date? {
        let fractional = ISO8601DateFormatter(); fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return fractional.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }
    static func format(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter(); formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter.string(from: date)
    }

    /// 샘플의 첫 화면(본사 말고 첫 프로젝트)을 앱의 모델로 읽는다. 시험과 화면 견본이 쓴다.
    static func decoded(now: Date = Date(), language: AppLanguage = .current) throws -> (Bootstrap, ProjectState) {
        let data = load(now: now, language: language)
        let bootstrap = try JSONDecoder().decode(Bootstrap.self, from: JSONSerialization.data(withJSONObject: data["bootstrap"] ?? [:]))
        let projects = data["projects"] as? [String: [String: Any]] ?? [:]
        guard let main = bootstrap.projects.first(where: { !$0.isHq }), var state = projects[main.id]?["state"] as? [String: Any] else {
            throw DecodingError.dataCorrupted(.init(codingPath: [], debugDescription: "샘플 자료에 프로젝트가 없습니다"))
        }
        state["messages"] = projects[main.id]?["messages"] ?? state["messages"]
        return (bootstrap, try JSONDecoder().decode(ProjectState.self, from: JSONSerialization.data(withJSONObject: state)))
    }
}

/// 열려 있는 샘플 서버들. URLProtocol 은 클래스로 등록되므로 요청의 머리글로 어느 서버인지 찾는다.
private final class SampleServerRegistry: @unchecked Sendable {
    static let shared = SampleServerRegistry()
    private let lock = NSLock()
    private var servers: [String: WeakSampleServer] = [:]
    private struct WeakSampleServer { weak var value: SampleServer? }
    func add(_ server: SampleServer) { lock.withLock { servers[server.id] = WeakSampleServer(value: server) } }
    func remove(_ id: String) { lock.withLock { _ = servers.removeValue(forKey: id) } }
    func get(_ id: String) -> SampleServer? { lock.withLock { servers[id]?.value } }
}

/// 샘플 세션의 유일한 프로토콜. 이 세션의 모든 요청을 받는다(그래야 실제 HTTP 로 넘어가지 않는다). 샘플 서버가 없거나 주소가 다르면 실패시킨다.
final class SampleURLProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canInit(with task: URLSessionTask) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let id = request.value(forHTTPHeaderField: SampleServer.headerName), let server = SampleServerRegistry.shared.get(id),
              let url = request.url, url.host == SampleServer.host else {
            client?.urlProtocol(self, didFailWithError: URLError(.unsupportedURL))
            return
        }
        let delay = url.path.hasSuffix("/messages/page") ? server.historyDelay : .zero
        guard delay > .zero else { finish(server: server, url: url); return }
        let seconds = Double(delay.components.seconds) + Double(delay.components.attoseconds) / 1e18
        DispatchQueue.global().asyncAfter(deadline: .now() + seconds) { [self] in
            guard !stopped.withLock({ $0 }) else { return }
            finish(server: server, url: url)
        }
    }
    private let stopped = OSAllocatedUnfairLock(initialState: false)
    private func finish(server: SampleServer, url: URL) {
        let reply = server.reply(to: request, body: Self.body(of: request))
        // 견본이 끊긴 연결을 흉내 낸다(SampleSiteLogin 의 lost).
        guard reply.status != 0 else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        guard let response = HTTPURLResponse(url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers) else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        if request.httpMethod != "HEAD" { client?.urlProtocol(self, didLoad: reply.body) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() { stopped.withLock { $0 = true } }

    /// URLSession 은 본문을 httpBody 대신 스트림으로 넘기기도 한다(올리기 포함).
    private static func body(of request: URLRequest) -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open(); defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 64 * 1024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

/// 실시간 연결의 샘플 판. 소켓을 열지 않는다. 주소가 샘플 서버가 아니면 거절한다.
private struct SampleRealtimeFactory: RealtimeTransportFactory {
    let server: SampleServer
    func connect(request: URLRequest) async throws -> any RealtimeTransport {
        guard let url = request.url, url.scheme == "wss", url.host == SampleServer.host, url.port == nil, url.path == "/ws",
              request.value(forHTTPHeaderField: "Authorization") == "Bearer \(SampleServer.accessCode)" else { throw URLError(.unsupportedURL) }
        return server.openSocket()
    }
}

/// 샘플 서버가 넣는 프레임을 차례대로 내준다. 넣기는 서버의 잠금 안에서 하므로 순번이 뒤집히지 않는다.
final class SampleRealtimeTransport: RealtimeTransport, @unchecked Sendable {
    let id = UUID()
    private let lock = NSLock()
    private var frames: [Data] = []
    private var waiter: (id: UUID, continuation: CheckedContinuation<Data, any Error>)?
    private var closed = false
    var onClose: (@Sendable () -> Void)?
    var pulse: Task<Void, Never>?

    func enqueue(_ frame: Data) {
        let resume: CheckedContinuation<Data, any Error>? = lock.withLock {
            guard !closed else { return nil }
            if let waiter { self.waiter = nil; return waiter.continuation }
            frames.append(frame)
            return nil
        }
        resume?.resume(returning: frame)
    }

    func receive() async throws -> Data {
        try Task.checkCancellation()
        let ticket = UUID()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Data, any Error>) in
                let ready: Result<Data, any Error>? = lock.withLock {
                    if closed || Task.isCancelled { return .failure(URLError(.cancelled)) }
                    if !frames.isEmpty { return .success(frames.removeFirst()) }
                    if waiter != nil { return .failure(URLError(.cannotLoadFromNetwork)) }
                    waiter = (ticket, continuation)
                    return nil
                }
                if let ready { continuation.resume(with: ready) }
            }
        } onCancel: { [self] in
            let pending: CheckedContinuation<Data, any Error>? = lock.withLock {
                guard waiter?.id == ticket else { return nil }
                defer { waiter = nil }
                return waiter?.continuation
            }
            pending?.resume(throwing: CancellationError())
        }
    }

    func close() async { finish() }

    func finish() {
        let pending: CheckedContinuation<Data, any Error>? = lock.withLock {
            guard !closed else { return nil }
            closed = true
            frames.removeAll()
            defer { waiter = nil }
            return waiter?.continuation
        }
        pending?.resume(throwing: URLError(.cancelled))
        pulse?.cancel()
        onClose?()
    }
}
