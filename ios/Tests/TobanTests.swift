import XCTest
@testable import AgentToban

/// 番号の無い確認画面だけを返す接続先
private struct TrustRunner: Runner {
    func run(_ script: String, on host: SSHHost) async throws -> CommandResult {
        guard let range = script.range(of: #"@@[0-9A-F-]{36}H"#, options: .regularExpression) else {
            return CommandResult(stdout: "", stderr: "", status: 0)
        }
        let nonce = script[range].dropFirst(2).dropLast()
        let screen = "Do you trust this folder?\n● Yes\n  No\n(Use Enter to select)"
        return CommandResult(stdout: "\(screen)\n\n@@\(nonce)H\n\(screen)\n\n@@\(nonce)L\n", stderr: "", status: 0)
    }
}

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

    func testChatIsBuiltFromTranscript() async throws {
        let (store, row) = try await demoRow()
        let terminal = try await store.screen(row)
        XCTAssertNil(terminal.chat)
        let screen = try await store.screen(row, chat: true)
        let items = try XCTUnwrap(screen.chat?.items)
        XCTAssertEqual(items.map(\.kind), ["user", "text", "tool", "text", "tool"])
        XCTAssertEqual(items.last?.state, "running")
        XCTAssertEqual(screen.options.map(\.label), ["1. Yes", "2. No"])
    }

    func testTextNeedsConfirmWhileWaiting() async throws {
        let (store, row) = try await demoRow()
        let result = try await store.send("続けて", to: row)
        guard case .needsConfirm = result else { return XCTFail("確認せずに送った") }
    }

    func testEnterIsNotSentWhenScreenChanged() async throws {
        let (store, row) = try await demoRow()
        let seen = try await store.screen(row)
        let same = try await store.press("Enter", in: row, seen: seen)
        guard case .sent = same else { return XCTFail("同じ画面なのに送らない") }
        var old = seen
        old.confirm = ""
        old.status = "busy"
        for key in ["Enter", "Space"] {
            let result = try await store.press(key, in: row, seen: old)
            guard case .changed = result else { return XCTFail("画面が変わったのに \(key) を送った") }
        }
        let arrow = try await store.press("Down", in: row, seen: old)
        guard case .sent = arrow else { return XCTFail("矢印は確かめずに送る") }
    }

    /// 番号の無い確認画面は confirm が空なので、状態と表示で比べる
    func testEnterWithoutNumbersComparesScreen() async throws {
        let store = Store(runner: TrustRunner(), hosts: [DemoRunner.host])
        let row = DemoRunner.row
        let seen = try await store.screen(row)
        XCTAssertEqual(seen.status, "waiting")
        XCTAssertEqual(seen.confirm, "")
        let same = try await store.press("Enter", in: row, seen: seen)
        guard case .sent = same else { return XCTFail("同じ画面なのに送らない") }
        var busy = seen
        busy.status = "busy"
        var other = seen
        other.history = "別の画面"
        for old in [busy, other] {
            let result = try await store.press("Enter", in: row, seen: old)
            guard case .changed = result else { return XCTFail("画面が変わったのに送った") }
        }
    }

    func testBadSessionNameIsRejected() {
        XCTAssertThrowsError(try SharedScripts.shared.keyScript("a'; rm -rf ~", key: "1"))
        XCTAssertThrowsError(try SharedScripts.shared.keyScript("ok", key: "C-c"))
    }

    func testStartAddsRow() async throws {
        let (store, _) = try await demoRow()
        var form = StartForm()
        form.mode = "repo"
        form.repo = "example/booking"
        let row = try await store.start(form, on: DemoRunner.host)
        XCTAssertEqual(row.session.name, "toban-claude-\(form.id.prefix(6))")
        XCTAssertEqual(row.session.group, "booking")
        XCTAssertTrue(store.groups.flatMap(\.rows).contains { $0.id == row.id })
    }

    func testEndRemovesRow() async throws {
        let (store, row) = try await demoRow()
        await store.end(row)
        XCTAssertNil(store.endFailure)
        XCTAssertEqual(store.ended?.rowID, row.id)
        XCTAssertFalse(store.groups.flatMap(\.rows).contains { $0.id == row.id })
    }

    func testEndFailureKeepsRow() async throws {
        let store = Store(runner: FailingEndRunner(), hosts: [DemoRunner.host])
        await store.refresh()
        let row = try XCTUnwrap(store.todo.first)
        await store.end(row)
        XCTAssertEqual(store.endFailure?.message, "だめでした")
        XCTAssertTrue(store.groups.flatMap(\.rows).contains { $0.id == row.id })
    }

    func testAgentsAndReposComeFromSharedScripts() async throws {
        XCTAssertEqual(try SharedScripts.shared.agentList().map(\.id), ["claude", "codex", "gemini", "deepseek"])
        let repos = try await Store(runner: DemoRunner(), hosts: [DemoRunner.host]).repos(on: DemoRunner.host)
        XCTAssertEqual(repos, ["example/booking", "example/blog"])
    }

    func testSessionLinkIsParsed() throws {
        func link(_ text: String) -> SessionLink? { URL(string: text).flatMap(SessionLink.init) }
        XCTAssertEqual(link("agentpit://session?name=blog-issue-56&host=subpc"), SessionLink(name: "blog-issue-56", host: "subpc"))
        XCTAssertEqual(link("agentpit://session?name=blog-issue-56&host="), SessionLink(name: "blog-issue-56"))
        XCTAssertNil(link("agentpit://session?host=subpc"))
        XCTAssertNil(link("agentpit://other?name=a"))
        XCTAssertNil(link("https://session?name=a"))
        // 登録した URL の形が、ビルドしたアプリに入っている
        let types = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
        XCTAssertEqual(types?.first?["CFBundleURLSchemes"] as? [String], ["agentpit"])
    }

    func testSessionLinkOpensRow() async throws {
        // 起動していなかったとき（一覧を読んでいない）でも見つける。ホスト名が違っても開く
        let store = Store(runner: DemoRunner(), hosts: [DemoRunner.host])
        let row = await store.open(SessionLink(name: "blog-issue-56", host: "other"))
        XCTAssertEqual(row?.session.name, "blog-issue-56")
        XCTAssertNil(store.linkState)
    }

    func testSessionLinkPrefersNamedHost() async throws {
        let first = SSHHost(name: "サブPC", target: "me@subpc")
        let second = SSHHost(name: "予備", target: "me@spare.example.test")
        let store = Store(runner: DemoRunner(), hosts: [first, second])
        for name in ["spare", "予備", "SPARE.example.test"] {
            let row = await store.open(SessionLink(name: "blog-issue-56", host: name))
            XCTAssertEqual(row?.host.id, second.id, name)
        }
        let row = await store.open(SessionLink(name: "blog-issue-56"))
        XCTAssertEqual(row?.host.id, first.id)
        XCTAssertFalse(SessionLink(name: "a", host: "100.64.0.2").matches(SSHHost(name: "a", target: "me@100.64.0.1")))
    }

    /// 同じ名前が両方にあっても、指定の接続先を読めなければ別の接続先を開かない
    func testSessionLinkStopsWhenNamedHostFails() async throws {
        let first = SSHHost(name: "サブPC", target: "me@subpc")
        let second = SSHHost(name: "予備", target: "me@spare.example.test")
        let runner = DownRunner()
        let store = Store(runner: runner, hosts: [first, second])
        let link = SessionLink(name: "blog-issue-56", host: "spare")
        func assertStopped(_ message: String) async {
            let row = await store.open(link)
            XCTAssertNil(row, message)
            guard case .notFound(_, let reason) = store.linkState else { return XCTFail("失敗が出ない: \(message)") }
            XCTAssertTrue(reason.contains("予備") && reason.contains("だめでした"), reason)
        }

        runner.down = [second.address]
        await assertStopped("前の一覧が無い")

        runner.down = []
        await store.refresh()
        runner.down = [second.address]
        await assertStopped("前の一覧がある")

        // 指定が無ければ、読めなかった接続先の前の一覧を飛ばす
        runner.down = [first.address]
        let row = await store.open(SessionLink(name: "blog-issue-56"))
        XCTAssertEqual(row?.host.id, second.id)
    }

    /// 指定に複数の接続先が当たるとき、1つでも読めないか、どれか決められなければ開かない
    func testSessionLinkStopsWhenSeveralHostsMatch() async {
        let first = SSHHost(name: "サブPC", target: "me@subpc")
        let second = SSHHost(name: "予備", target: "me@subpc.example.test")
        let runner = DownRunner()
        let store = Store(runner: runner, hosts: [first, second])
        for down in [[second.address], [first.address], []] {
            runner.down = Set(down)
            let row = await store.open(SessionLink(name: "blog-issue-56", host: "subpc"))
            XCTAssertNil(row, "\(down)")
            guard case .notFound = store.linkState else { return XCTFail("止めたことが出ない: \(down)") }
        }
    }

    /// 探索より先に始めた定期更新が後から成功しても、探索の失敗は消えない
    func testSessionLinkIgnoresOlderRefresh() async {
        let host = SSHHost(name: "予備", target: "me@spare.example.test")
        let runner = HeldRunner()
        let store = Store(runner: runner, hosts: [host])
        await store.refresh()
        runner.holding = true
        let periodic = Task { await store.refresh() }
        await runner.wait(1)
        let search = Task { await store.open(SessionLink(name: "blog-issue-56", host: "spare")) }
        await runner.wait(2)
        runner.resume(1, fail: true)
        let row = await search.value
        runner.resume(0, fail: false)
        await periodic.value
        XCTAssertNil(row)
        XCTAssertNotNil(store.lists[host.id]?.error)
    }

    /// 読んでいる間に別のエージェントを終了しても、読み直した失敗が伝わる
    func testSessionLinkKeepsFailureWhileEnding() async {
        let other = SSHHost(name: "サブPC", target: "me@subpc")
        let named = SSHHost(name: "予備", target: "me@spare.example.test")
        let runner = HeldRunner()
        let store = Store(runner: runner, hosts: [other, named])
        runner.holding = true
        let search = Task { await store.open(SessionLink(name: "blog-issue-56", host: "spare")) }
        await runner.wait(1)
        await store.end(Row(host: named, session: DemoRunner.row.session))
        runner.resume(0, fail: true)
        await runner.wait(2)
        runner.resume(1, fail: true)
        let row = await search.value
        XCTAssertNil(row)
        guard case .notFound(_, let reason) = store.linkState else { return XCTFail("失敗が出ない") }
        XCTAssertTrue(reason.contains("予備") && reason.contains("だめでした"), reason)
    }

    func testSessionLinkNotFound() async throws {
        let store = Store(runner: DemoRunner(), hosts: [DemoRunner.host])
        let row = await store.open(SessionLink(name: "none"))
        XCTAssertNil(row)
        guard case .notFound(let name, _) = store.linkState else { return XCTFail("見つからないことが出ない") }
        XCTAssertEqual(name, "none")
        store.dismissLink()
        XCTAssertNil(store.linkState)
    }

    func testHostTarget() {
        XCTAssertTrue(SSHHost.isValid(target: "me@100.64.0.1"))
        XCTAssertFalse(SSHHost.isValid(target: "subpc"))
        XCTAssertFalse(SSHHost.isValid(target: "-o@x y"))
    }

    func testHostKeyStaysWhileSameHostRemains() {
        let first = SSHHost(name: "a", target: "one@hostkey.test")
        let second = SSHHost(name: "b", target: "two@hostkey.test")
        defer { HostKeys.forget(first) }
        let store = Store(runner: DemoRunner(), hosts: [first, second])
        HostKeys.remember("ssh-ed25519 AAAA", for: first)
        store.remove(first)
        XCTAssertNotNil(HostKeys.known(second))
        store.remove(second)
        XCTAssertNil(HostKeys.known(second))
    }

    func testPublicKeyLine() throws {
        // シミュレータの Keychain が使えない環境では確かめられない
        guard let line = try? AppKey.publicLine() else { throw XCTSkip("Keychain が使えません") }
        XCTAssertTrue(line.hasPrefix("ssh-ed25519 "))
    }

    /// 本物の sshd につなぐ。CI が 127.0.0.1 に立てたときだけ動く（認証なしは断られ、アプリの鍵で入る）
    func testRealSSH() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let user = environment["SSH_USER"], let keys = environment["SSH_KEYS"],
              let port = environment["SSH_PORT"].flatMap(Int.init) else { throw XCTSkip("試験用の sshd がありません") }
        try (try AppKey.publicLine() + "\n").write(toFile: keys, atomically: true, encoding: .utf8)
        let host = SSHHost(name: "test", target: "\(user)@127.0.0.1", port: port)
        HostKeys.forget(host)
        defer { HostKeys.forget(host) }

        // 段階ごとの時間を記録に残す（遅くなったら気づけるように）
        var last = Date()
        func lap(_ step: String) {
            print("SSH_TIME \(step) \(String(format: "%.2f", Date().timeIntervalSince(last)))s")
            last = Date()
        }
        // CI のシミュレータは最初の接続が 20 秒を超えることがあるので、試験では長く待つ
        let runner = SSHRunner(limitSeconds: 90)
        let first = try await runner.run("echo こんにちは\n", on: host)
        XCTAssertEqual(first.stdout, "こんにちは\n")
        XCTAssertNotNil(HostKeys.known(host))
        lap("接続して1回目")
        _ = try await runner.run("true\n", on: host)
        lap("同じ接続で2回目")
        // 同じ接続を使い回し、大きな出力も欠けずに受け取る
        let large = try await runner.run("head -c 1000000 /dev/zero | tr '\\0' a\n", on: host)
        XCTAssertEqual(large.stdout.count, 1_000_000)
        lap("1MB")
        do {
            _ = try await runner.run("echo だめでした >&2; exit 3\n", on: host)
            XCTFail("失敗が伝わらない")
        } catch {
            XCTAssertEqual(error.localizedDescription, "だめでした")
        }
        lap("失敗の手順")
        await runner.disconnect()

        // 覚えた確認鍵と違えば、つながない
        HostKeys.remember("ssh-ed25519 AAAA", for: host)
        do {
            _ = try await SSHRunner(limitSeconds: 90).run("true\n", on: host)
            XCTFail("確認鍵が違うのにつないだ")
        } catch {
            XCTAssertEqual(error.localizedDescription, SSHFailure.hostKeyChanged.localizedDescription)
        }
        lap("確認鍵の違い")
    }
}

/// down に入れた接続先だけ失敗する
private final class DownRunner: Runner, @unchecked Sendable {
    var down: Set<String> = []

    func run(_ script: String, on host: SSHHost) async throws -> CommandResult {
        if down.contains(host.address) { throw SSHFailure.command("だめでした") }
        return try await DemoRunner().run(script, on: host)
    }
}

/// holding の間の読み込みを止めておき、試験が決めた順に返す（終了の手順は止めない）
@MainActor
private final class HeldRunner: Runner {
    var holding = false
    private var held: [CheckedContinuation<Bool, Never>] = []

    func run(_ script: String, on host: SSHHost) async throws -> CommandResult {
        if holding, !script.contains("kill-session") {
            let fail = await withCheckedContinuation { held.append($0) }
            if fail { throw SSHFailure.command("だめでした") }
        }
        return try await DemoRunner().run(script, on: host)
    }

    /// 止めた読み込みが count 件になるまで待つ
    func wait(_ count: Int) async {
        while held.count < count { await Task.yield() }
    }

    func resume(_ index: Int, fail: Bool) {
        held[index].resume(returning: fail)
    }
}

private struct FailingEndRunner: Runner {
    func run(_ script: String, on host: SSHHost) async throws -> CommandResult {
        if script.contains("kill-session") { throw SSHFailure.command("だめでした") }
        return try await DemoRunner().run(script, on: host)
    }
}
