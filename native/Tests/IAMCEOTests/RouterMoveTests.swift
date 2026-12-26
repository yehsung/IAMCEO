import XCTest
@testable import IAMCEO

/// 0.4.0: 다른 화면으로 옮기는 길 하나(Router.move)와 아잉이 화면이 닫히는 차례.
@MainActor final class RouterMoveTests: XCTestCase {
    private func phone(attached: Bool = true) -> Router {
        let router = Router(destination: .chat, usesPhoneNavigation: true)
        router.aingStageAttached = attached
        return router
    }
    /// 옮기는 함수 하나와, 옮겨졌는지.
    private typealias Move = (name: String, run: (Router) -> Void, arrived: (Router) -> Bool)
    private var moves: [Move] {
        [("go", { $0.go(.files) }, { $0.destination == .files }),
         ("openTodos", { $0.openTodos() }, { $0.destination == .home }),
         ("openDecision", { $0.openDecision("d") }, { $0.destination == .inbox && $0.decisionID == "d" }),
         ("openMember", { $0.openMember("m") }, { $0.phonePaths[.chat] == [.member("m")] }),
         ("openFile", { $0.openFile("f") }, { $0.phonePaths[.chat] == [.file("f")] }),
         ("openChat", { $0.openChat("t", messageID: "x") }, { $0.chatTarget == "t" && $0.chatMessageID == "x" })]
    }

    /// 명부에서 뺀 팀장의 상세는 어디서 열었든 닫힌다. 다른 상세는 그대로다.
    func testRemovedMemberIsClosedWhereverItWasOpen() {
        let router = phone()
        router.phonePaths = [.team: [.member("m")], .chat: [.file("f"), .member("m")], .files: [.member("n")]]
        router.memberID = "m"
        router.closeMember("m")
        XCTAssertNil(router.memberID)
        XCTAssertEqual(router.phonePaths[.team], []); XCTAssertEqual(router.phonePaths[.chat], [.file("f")]); XCTAssertEqual(router.phonePaths[.files], [.member("n")])
        router.memberID = "n"; router.closeMember("m")
        XCTAssertEqual(router.memberID, "n")
    }

    /// 0.4.0: 같은 것을 두 번 눌러도, 판을 여러 번 견주어도 뒤로 가기는 한 번이다.
    func testRepeatedOpensAndVersionsDoNotPileUp() {
        let router = phone()
        router.openMember("m"); router.openMember("m")
        XCTAssertEqual(router.phonePaths[.chat], [.member("m")])
        router.openFile("v3"); router.openFile("v3")
        XCTAssertEqual(router.phonePaths[.chat], [.member("m"), .file("v3")])
        for version in ["v2", "v1", "v3", "v2"] { router.openFileVersion(version) }
        XCTAssertEqual(router.phonePaths[.chat], [.member("m"), .file("v2")])
        XCTAssertEqual(FileLinks.viewedFileID(router: router), "v2")
        // 자료를 보고 있지 않으면 보통처럼 연다.
        router.phonePaths[.chat] = []; router.openFileVersion("v1")
        XCTAssertEqual(router.phonePaths[.chat], [.file("v1")])
    }

    /// Mac 설정 창은 본 창과 같은 Router 를 본다. 본 창의 화면에서 여는 시트는 설정 창에 붙지 않는다.
    func testSettingsWindowLeavesWorkSheetsToTheMainWindow() {
        XCTAssertTrue(ProjectSheetScope.all.takesWorkSheets); XCTAssertFalse(ProjectSheetScope.settingsWindow.takesWorkSheets)
    }

    func testMovesAtOnceWhileTheStageIsClosed() {
        for move in moves {
            let router = phone()
            move.run(router)
            XCTAssertTrue(move.arrived(router), "\(move.name): 부른 자리에서 바로 옮긴다")
        }
    }

    func testClosesTheStageBeforeMoving() {
        for move in moves {
            let router = phone()
            router.openAingStage()
            move.run(router)
            XCTAssertEqual(router.aingStagePhase, .shrinking, move.name)
            XCTAssertFalse(move.arrived(router), "\(move.name): 닫히는 동안에는 뒤가 바뀌지 않는다")
            router.finishAingStage()
            XCTAssertNil(router.aingStage); XCTAssertEqual(router.aingStagePhase, .closed)
            XCTAssertTrue(move.arrived(router), move.name)
        }
    }

    func testWithoutTheTransitionViewItMovesAtOnce() {
        let router = phone()
        router.openAingStage()
        router.aingStageAttached = false
        router.go(.files)
        XCTAssertNil(router.aingStage); XCTAssertEqual(router.destination, .files)
    }

    func testMovesEvenIfTheEndOfTheTransitionNeverComes() async throws {
        let router = phone()
        router.openAingStage()
        router.go(.files)
        for _ in 0..<40 where router.aingStage != nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertNil(router.aingStage); XCTAssertEqual(router.destination, .files)
    }

    func testOnlyTheLastMoveCounts() {
        let router = phone()
        router.openAingStage()
        router.go(.files); router.openDecision("d")
        router.finishAingStage()
        XCTAssertEqual(router.destination, .inbox)
        // 닫히는 중에 다시 열면 옮기지 않는다.
        router.openAingStage(); router.go(.files); router.openAingStage()
        XCTAssertEqual(router.aingStagePhase, .open)
        router.finishAingStage()
        XCTAssertEqual(router.destination, .inbox)
    }

    func testANotificationWinsOverAPendingMove() {
        let router = phone()
        router.openAingStage()
        router.go(.files)
        _ = router.beginOpeningNotification(.team(projectId: "p", memberId: "m"))
        XCTAssertNil(router.aingStage, "움직임 없이 닫힌다")
        router.finishAingStage()
        XCTAssertEqual(router.destination, .team)
        // 닫히는 사이에 다른 길로 옮겼으면(하단 단추) 간직한 것은 버린다.
        router.openAingStage(); router.openChat(nil)
        router.destination = .files
        router.finishAingStage()
        XCTAssertEqual(router.destination, .files)
    }

    /// 닫히는 사이에 알림 센터나 전화로 앱이 물러나도 누른 이동은 사라지지 않는다.
    func testLeavingTheAppFinishesAPendingMove() {
        for move in moves {
            let router = phone()
            router.openAingStage()
            move.run(router)
            router.leaveForeground()
            XCTAssertNil(router.aingStage, move.name); XCTAssertTrue(move.arrived(router), move.name)
        }
        // 이동이 없으면 화면은 그대로다. 열던 알림은 앞과 같이 버린다.
        let router = phone()
        router.openAingStage()
        let revision = router.navigationRevision
        router.leaveForeground()
        XCTAssertEqual(router.aingStagePhase, .open); XCTAssertNotEqual(router.navigationRevision, revision)
        router.closeAingStage(); router.leaveForeground()
        XCTAssertEqual(router.aingStagePhase, .shrinking, "그냥 닫히던 중이면 움직임이 끝까지 간다")
        _ = router.beginOpeningNotification(.home)
        router.leaveForeground()
        XCTAssertFalse(router.isOpeningNotification)
        // 닫히는 사이에 다른 길로 옮겼으면 간직한 것은 여전히 버린다.
        router.openAingStage(); router.openChat(nil); router.destination = .files
        router.leaveForeground(); router.finishAingStage()
        XCTAssertEqual(router.destination, .files)
    }

    /// 읽어 주기의 초점은 그냥 닫았을 때만 머리로 돌아간다.
    func testOnlyAPlainCloseReturnsToTheHead() {
        let router = phone()
        router.openAingStage(); router.closeAingStage(); router.finishAingStage()
        XCTAssertEqual(router.aingStageReturns, 1)
        router.openAingStage(); router.go(.files); router.finishAingStage()
        XCTAssertEqual(router.aingStageReturns, 1, "옮겨 갔으면 새 화면에 둔다")
        router.openAingStage(); _ = router.beginOpeningNotification(.home)
        router.openAingStage(); router.resetForProjectChange()
        XCTAssertEqual(router.aingStageReturns, 1, "알림이나 프로젝트 바꾸기로 닫힌 것도 아니다")
    }

    func testResetsCloseTheStage() {
        let resets: [(Router) -> Void] = [{ _ = $0.closeSheets() }, { $0.resetForProjectChange() }, { $0.resetForConnectionChange() }]
        for reset in resets {
            let router = phone()
            router.openAingStage(.schedules, requestID: "rq")
            reset(router)
            XCTAssertNil(router.aingStage); XCTAssertNil(router.requestBoardFocusID)
        }
    }

    /// 위에 시트가 있으면 함께 내리고, 원이 아니라 흐려짐으로 닫는다.
    func testSheetsAboveGoDownWithTheStage() {
        let router = phone()
        router.openAingStage()
        router.pendingDecisions = true
        router.openDecision("d")
        XCTAssertFalse(router.pendingDecisions); XCTAssertEqual(router.aingStagePhase, .fading)
        router.finishAingStage()
        XCTAssertEqual(router.decisionID, "d")
        router.openAingStage()
        router.requestItems = RequestItemsSelection(projectID: "p", requestID: "rq")
        router.closeAingStage()
        XCTAssertNil(router.requestItems); XCTAssertEqual(router.aingStagePhase, .fading)
    }

    func testWorkAfterTheMoveTravelsWithIt() {
        let router = phone()
        let before = router.focusComposer
        router.openAingStage()
        router.move { router.openChat(nil); router.focusComposer &+= 1 }
        XCTAssertEqual(router.focusComposer, before, "닫힌 뒤에 커서를 둔다")
        router.finishAingStage()
        XCTAssertEqual(router.focusComposer, before &+ 1)
    }

    /// 터미널은 이 화면 위에 뜨고, 닫으면 이 화면으로 돌아온다.
    func testTheTerminalDoesNotCloseTheStage() {
        let router = phone()
        router.openAingStage()
        router.openTerminal("m")
        XCTAssertEqual(router.aingStagePhase, .open)
    }

    /// 비서 틀의 iPhone 에서는 요청판이 아잉이 화면의 '지금 일'이다. 그 밖은 앞과 같다.
    func testTheRequestBoardOpensInTheStage() {
        let router = phone()
        router.openRequestBoard(focus: "rq")
        XCTAssertEqual(router.aingStage, AingStage(tab: .now, requestID: "rq")); XCTAssertEqual(router.requestBoardFocusID, "rq")
        XCTAssertFalse(router.requestBoardSheet)
        let old = phone(attached: false)
        old.openRequestBoard(focus: "rq")
        XCTAssertNil(old.aingStage); XCTAssertTrue(old.requestBoardSheet)
        // 팀장·자료 상세를 연 동안에는 퍼질 자리가 없어 흐려지며 열린다.
        let detail = phone()
        detail.openMember("m"); detail.openAingStage()
        XCTAssertEqual(detail.aingStage?.entry, .fade)
    }

    // MARK: 팀 소식·팀장 대화에서 돌아가기

    func testLeavingAThreadReturnsToWhereItWasOpened() {
        for (name, start): (String, (Router) -> Void) in [("현황", { $0.destination = .home }), ("팀장 상세", { $0.destination = .team; $0.phonePaths[.team] = [.member("m")] })] {
            let router = phone()
            start(router)
            let from = router.destination, path = router.phonePaths[from]
            router.openChat("pm")
            XCTAssertEqual(router.destination, .chat, name); XCTAssertEqual(router.chatTarget, "pm", name)
            router.leaveThread()
            XCTAssertEqual(router.destination, from, name); XCTAssertEqual(router.phonePaths[from], path, name)
        }
    }

    func testLeavingAThreadReopensTheStageItCameFrom() {
        let router = phone()
        router.openAingStage(.now, requestID: "r")
        router.openChat("pm", messageID: "x"); router.finishAingStage()
        XCTAssertEqual(router.chatTarget, "pm"); XCTAssertNil(router.aingStage)
        router.leaveThread()
        XCTAssertNil(router.chatTarget); XCTAssertEqual(router.destination, .chat)
        XCTAssertEqual(router.aingStage?.tab, .now); XCTAssertEqual(router.aingStage?.requestID, "r")
    }

    /// 팀장 상세 → 대화 → 그 팀장의 상세 → 대화 … 를 되풀이해도 한 번에 처음 자리로 나온다.
    func testDetailAndThreadDoNotPileUp() {
        let router = phone()
        router.destination = .team
        for _ in 0..<3 { router.openChat("m"); router.openMember("m") }
        router.openChat("m")
        XCTAssertEqual(router.phonePaths[.chat], [])
        router.leaveThread()
        XCTAssertEqual(router.destination, .team)
    }

    func testWithoutAnOriginAThreadReturnsToTheSecretary() {
        let router = phone()
        router.chatTarget = "pm"
        router.leaveThread()
        XCTAssertNil(router.chatTarget); XCTAssertEqual(router.destination, .chat); XCTAssertNil(router.aingStage)
        // 비서 대화를 지나면 앞의 자리는 잊는다.
        router.destination = .home; router.openChat("pm"); router.openChat(nil); router.chatTarget = "pm"
        router.leaveThread()
        XCTAssertEqual(router.destination, .chat)
    }

    func testTheSecretaryTabAlwaysShowsTheSecretary() async throws {
        let router = phone()
        router.openChat("pm"); router.openMember("m")
        router.secretaryTab.wrappedValue = .inbox
        XCTAssertEqual(router.chatTarget, "pm", "미끄러져 나가는 동안에는 떠나는 화면을 바꾸지 않는다")
        router.secretaryTab.wrappedValue = .chat
        XCTAssertNil(router.chatTarget); XCTAssertEqual(router.phonePaths[.chat], [])
        // 다른 탭에 머물면 저절로 비서 대화로 돌아가 있다.
        router.openChat("pm"); router.secretaryTab.wrappedValue = .inbox
        for _ in 0..<40 where router.chatTarget != nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertNil(router.chatTarget); XCTAssertEqual(router.destination, .inbox)
    }

    func testOutsideTheSecretaryShellTheThreadStays() async throws {
        let router = phone(attached: false)
        router.destination = .home; router.openChat("m"); router.destination = .inbox
        try await Task.sleep(for: .milliseconds(800))
        XCTAssertEqual(router.chatTarget, "m")
    }
}
