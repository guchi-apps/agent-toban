import XCTest
@testable import AgentToban

@MainActor
final class TobanTests: XCTestCase {
    private func demoRow() async throws -> (Store, Row) {
        let store = Store(runner: DemoRunner(), hosts: [DemoRunner.host])
        await store.refresh()
        XCTAssertNil(store.lists[DemoRunner.host.id]?.error)
        let row = try XCTUnwrap(store.todo.first)
        return (store, row)
    }

    func testListIsReadBySharedScripts() async throws {
        let (store, row) = try await demoRow()
        XCTAssertEqual(row.session.name, "toban-claude-1a2b3c")
        XCTAssertEqual(row.session.status, "waiting")
        XCTAssertEqual(row.session.model, "Claude Opus 5.6")
        XCTAssertEqual(store.groups.map(\.name), ["blog", "booking", "tools"])
    }

    func testScreenHasChoices() async throws {
        let (store, row) = try await demoRow()
        let screen = try await store.screen(row)
        XCTAssertEqual(screen.options.map(\.label), ["1. Yes", "2. No"])
        XCTAssertFalse(screen.confirm.isEmpty)
    }

    func testTextNeedsConfirmWhileWaiting() async throws {
        let (store, row) = try await demoRow()
        let result = try await store.send("続けて", to: row)
        guard case .needsConfirm = result else { return XCTFail("確認せずに送った") }
    }

    func testBadSessionNameIsRejected() {
        XCTAssertThrowsError(try SharedScripts.shared.keyScript("a'; rm -rf ~", key: "1"))
        XCTAssertThrowsError(try SharedScripts.shared.keyScript("ok", key: "C-c"))
    }

    func testHostTarget() {
        XCTAssertTrue(SSHHost.isValid(target: "me@100.64.0.1"))
        XCTAssertFalse(SSHHost.isValid(target: "subpc"))
        XCTAssertFalse(SSHHost.isValid(target: "-o@x y"))
    }

    func testPublicKeyLine() throws {
        // シミュレータの Keychain が使えない環境では確かめられない
        guard let line = try? AppKey.publicLine() else { throw XCTSkip("Keychain が使えません") }
        XCTAssertTrue(line.hasPrefix("ssh-ed25519 "))
    }
}
