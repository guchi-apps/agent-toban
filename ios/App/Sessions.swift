import Foundation

struct HostSessions: Identifiable {
    var host: SSHHost
    var sessions: [Session] = []
    var error: String?
    var loaded = false

    var id: UUID { host.id }
}

struct Row: Identifiable, Hashable {
    var host: SSHHost
    var session: Session

    var id: String { "\(host.id):\(session.name)" }
}

/// 終了できた行。同じ名前をもう一度終了しても変化が分かるように、毎回別の値にする
struct Ended: Equatable {
    var rowID: String
    var token = UUID()
}

struct EndFailure {
    var row: Row
    var message: String
}

/// 送った結果。確認の画面が変わっていたら送らない
enum SendResult {
    case sent
    case changed
    /// 確認待ちの画面へ文章を送ると、Enter が選択肢の決定になりうる
    case needsConfirm
}

@MainActor
final class Store: ObservableObject {
    @Published private(set) var hosts: [SSHHost] = []
    @Published private(set) var lists: [UUID: HostSessions] = [:]
    /// 終了の手順を実行している行
    @Published private(set) var ending: Set<String> = []
    @Published private(set) var ended: Ended?
    @Published var endFailure: EndFailure?
    /// 外から指定されて開く途中の状態
    @Published private(set) var linkState: LinkState?
    /// 指定を受けた回数。開いている入力画面を閉じるのに使う
    @Published private(set) var linkRequests = 0
    /// 後から来た指定や人の操作があれば、前の探索の結果は使わない
    private var linkToken = 0
    /// 接続先ごとの始めた・終了した回数。その前に始めた一覧の読み込みは、読み直す
    private var changeCount: [UUID: Int] = [:]
    /// 接続先ごとの、読み込みを始めた回数と、一覧に反映した読み込みの番号
    private var readCount: [UUID: Int] = [:]
    private var appliedRead: [UUID: Int] = [:]

    private let runner: Runner
    private let persist: Bool

    init(runner: Runner = SSHRunner(), hosts: [SSHHost]? = nil) {
        self.runner = runner
        persist = hosts == nil
        if let hosts {
            self.hosts = hosts
        } else if let data = UserDefaults.standard.data(forKey: "hosts"),
                  let saved = try? JSONDecoder().decode([SSHHost].self, from: data) {
            self.hosts = saved
        }
    }

    private func save() {
        guard persist, let data = try? JSONEncoder().encode(hosts) else { return }
        UserDefaults.standard.set(data, forKey: "hosts")
    }

    func add(_ host: SSHHost) {
        hosts.append(host)
        save()
    }

    func remove(_ host: SSHHost) {
        hosts.removeAll { $0.id == host.id }
        lists[host.id] = nil
        // 確認鍵はホストとポートごと。同じ接続先を使う登録が残っていれば消さない
        if !hosts.contains(where: { $0.address == host.address && $0.port == host.port }) { HostKeys.forget(host) }
        save()
    }

    func disconnect() {
        guard let ssh = runner as? SSHRunner else { return }
        Task { await ssh.disconnect() }
    }

    /* 一覧 */

    func refresh() async {
        await refresh(hosts)
    }

    /// 接続先ごとの、今回の読み込みの結果を返す。一覧に反映されたかどうかは問わない
    @discardableResult
    private func refresh(_ targets: [SSHHost]) async -> [UUID: Result<[Session], Error>] {
        await withTaskGroup(of: (UUID, Result<[Session], Error>).self) { group in
            for host in targets {
                group.addTask { (host.id, await self.refresh(host)) }
            }
            var results: [UUID: Result<[Session], Error>] = [:]
            for await (id, result) in group { results[id] = result }
            return results
        }
    }

    private func refresh(_ host: SSHHost) async -> Result<[Session], Error> {
        while true {
            let number = readCount[host.id, default: 0] + 1
            readCount[host.id] = number
            let before = changeCount[host.id]
            let result: Result<[Session], Error>
            do {
                let output = try await runner.run(try SharedScripts.shared.listScript(), on: host)
                result = .success(try SharedScripts.shared.parseList(output.stdout).sorted { $0.name < $1.name })
            } catch is CancellationError {
                return .failure(CancellationError())
            } catch {
                result = .failure(error)
            }
            // 読んでいる間に始めた・終了した分が食い違わないように、読み直す
            guard changeCount[host.id] == before else { continue }
            // 後から始めた読み込みが先に反映されていたら、古い結果で上書きしない
            guard number > appliedRead[host.id, default: 0], hosts.contains(where: { $0.id == host.id }) else { return result }
            appliedRead[host.id] = number
            var list = lists[host.id] ?? HostSessions(host: host)
            switch result {
            case .success(let sessions):
                list.sessions = sessions
                list.error = nil
            case .failure(let error):
                list.error = error.localizedDescription
            }
            list.loaded = true
            lists[host.id] = list
            return result
        }
    }

    /* 外から開く */

    /// 指定のエージェントを探して、開く行を返す。指定の接続先を先に読み、そこに無ければ残りも読む。
    /// 指定の接続先を読めなかったときや、指定に当たる複数の接続先に同じ名前があるときは、開かずに止める
    func open(_ link: SessionLink) async -> Row? {
        linkToken += 1
        let token = linkToken
        linkRequests += 1
        linkState = .searching(name: link.name)
        // 共有の一覧は定期更新も書き換えるので、この探索で読んだ結果で判定する
        var results: [UUID: Result<[Session], Error>] = [:]
        func find(in targets: [SSHHost]) -> [Row] {
            targets.compactMap { host in
                guard case .success(let sessions)? = results[host.id],
                      let session = sessions.first(where: { $0.name == link.name }),
                      // 読んだ後に終了した行や、削除した接続先は開かない
                      lists[host.id]?.sessions.contains(where: { $0.name == link.name }) == true else { return nil }
                return Row(host: host, session: session)
            }
        }
        func error(_ host: SSHHost) -> String? {
            guard case .failure(let error)? = results[host.id] else { return nil }
            return error.localizedDescription
        }
        let preferred = hosts.filter(link.matches)
        results = await refresh(preferred)
        var matched = find(in: preferred)
        let failed = preferred.filter { error($0) != nil }
        if matched.isEmpty && failed.isEmpty {
            let others = await refresh(hosts.filter { !link.matches($0) })
            results.merge(others) { $1 }
            matched = find(in: hosts)
        }
        guard token == linkToken else { return nil }
        let ambiguous = find(in: preferred).count > 1
        if failed.isEmpty, !ambiguous, let found = matched.first {
            linkState = nil
            return found
        }
        let reason: String
        if !failed.isEmpty {
            reason = failed.map { "指定の接続先「\($0.name)」を確かめられませんでした。\(error($0) ?? "")" }.joined(separator: "\n")
        } else if ambiguous {
            let names = matched.map(\.host.name).joined(separator: "」「")
            reason = "指定に当たる接続先「\(names)」に同じ名前があり、どれを開くか決められません。一覧から選んでください。"
        } else {
            reason = notFoundReason(unreachable: hosts.filter { error($0) != nil }.map(\.name))
        }
        linkState = .notFound(name: link.name, reason: reason)
        return nil
    }

    func dismissLink() {
        linkToken += 1
        linkState = nil
    }

    private func notFoundReason(unreachable failed: [String]) -> String {
        if hosts.isEmpty { return "接続先がまだ登録されていません。接続先を追加してから、もう一度開いてください。" }
        if !failed.isEmpty {
            return "「\(failed.joined(separator: "」「"))」につながらず、確かめられませんでした。Tailscale がつながっているかを確認して、もう一度開いてください。"
        }
        return "終了したか、動いている接続先がこのアプリに登録されていません。"
    }

    /* 新しく始める */

    func repos(on host: SSHHost) async throws -> [String] {
        let output = try await runner.run(try SharedScripts.shared.repoScript(), on: host)
        return try SharedScripts.shared.parseRepoList(output.stdout)
    }

    /// 接続先で起こして、開く行を返す。準備は接続先で続くので、すぐ返る
    func start(_ form: StartForm, on host: SSHHost) async throws -> Row {
        let plan = try SharedScripts.shared.startPlan(form)
        _ = try await runner.run(plan.script, on: host)
        // 次の更新を待たずに一覧へ出す。起こす前に始めた読み込みで消えないようにする
        changeCount[host.id, default: 0] += 1
        var list = lists[host.id] ?? HostSessions(host: host)
        if !list.sessions.contains(where: { $0.name == plan.session.name }) { list.sessions.append(plan.session) }
        lists[host.id] = list
        return Row(host: host, session: plan.session)
    }

    /* 終了する */

    func endMessage(_ row: Row) -> String {
        (try? SharedScripts.shared.endMessage(row.session, host: row.host.name)) ?? "作業中の処理は中断されます。"
    }

    /// 失敗したら、止まっていないかもしれないので行を残す
    func end(_ row: Row) async {
        guard ending.insert(row.id).inserted else { return }
        defer { ending.remove(row.id) }
        do {
            _ = try await runner.run(try SharedScripts.shared.endScript(row.session.name), on: row.host)
            changeCount[row.host.id, default: 0] += 1
            lists[row.host.id]?.sessions.removeAll { $0.name == row.session.name }
            ended = Ended(rowID: row.id)
        } catch {
            endFailure = EndFailure(row: row, message: error.localizedDescription)
        }
    }

    private var rows: [Row] {
        hosts.flatMap { host in (lists[host.id]?.sessions ?? []).map { Row(host: host, session: $0) } }
    }

    /// 「あなたの番」。確認待ちが先
    var todo: [Row] {
        let list = rows.filter { $0.session.todo }
        return list.filter { $0.session.status == "waiting" } + list.filter { $0.session.status != "waiting" }
    }

    /// リポジトリごと。分からないものは末尾の「その他」
    var groups: [(name: String, rows: [Row])] {
        Dictionary(grouping: rows, by: { $0.session.group })
            .map { (name: $0.key, rows: $0.value) }
            .sorted { a, b in
                if (a.name == "その他") != (b.name == "その他") { return b.name == "その他" }
                return a.name.localizedStandardCompare(b.name) == .orderedAscending
            }
    }

    /* 画面と入力 */

    func screen(_ row: Row, chat: Bool = false) async throws -> Screen {
        // 開いている間に状態や IssueDeck の待ちが変わるので、一覧の最新を使う
        let session = lists[row.host.id]?.sessions.first { $0.name == row.session.name } ?? row.session
        let nonce = UUID().uuidString
        let output = try await runner.run(try SharedScripts.shared.screenScript(session, nonce: nonce, chat: chat), on: row.host)
        return try SharedScripts.shared.parseScreen(output.stdout, nonce: nonce, session: session)
    }

    /// 選択肢を押す。押した時点と違う確認になっていたら送らない
    func choose(_ choice: Choice, in row: Row, seen: Screen) async throws -> SendResult {
        let now = try await screen(row)
        guard now.confirm == seen.confirm, now.options.contains(choice) else { return .changed }
        _ = try await runner.run(try SharedScripts.shared.keyScript(row.session.name, key: choice.key), on: row.host)
        return .sent
    }

    func send(_ text: String, to row: Row, force: Bool = false) async throws -> SendResult {
        if !force, try await screen(row).status == "waiting" { return .needsConfirm }
        _ = try await runner.run(try SharedScripts.shared.textScript(row.session.name, text: text), on: row.host)
        return .sent
    }

    /// 操作ボタンのキーを送る。Enter と Space は選択肢を決めうるので、見ていた画面から確認が変わっていたら送らない
    func press(_ key: String, in row: Row, seen: Screen) async throws -> SendResult {
        if key == "Enter" || key == "Space" {
            let now = try await screen(row)
            guard now.confirm == seen.confirm else { return .changed }
            // 番号も (y/n) も無い確認画面は confirm が空なので、状態と表示で比べる
            if now.status == "waiting" {
                guard seen.status == "waiting", !now.confirm.isEmpty || now.history == seen.history else { return .changed }
            }
        }
        _ = try await runner.run(try SharedScripts.shared.keyScript(row.session.name, key: key), on: row.host)
        return .sent
    }

    func escape(_ row: Row) async throws {
        _ = try await runner.run(try SharedScripts.shared.keyScript(row.session.name, key: "Escape"), on: row.host)
    }
}
