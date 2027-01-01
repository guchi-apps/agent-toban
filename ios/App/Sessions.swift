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
    /// 接続先ごとの終了した回数。終了の前に始めた一覧の読み込みは、結果を捨てる
    private var endCount: [UUID: Int] = [:]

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

    private func refresh(_ targets: [SSHHost]) async {
        await withTaskGroup(of: Void.self) { group in
            for host in targets {
                group.addTask { await self.refresh(host) }
            }
        }
    }

    private func refresh(_ host: SSHHost) async {
        var list = lists[host.id] ?? HostSessions(host: host)
        let before = endCount[host.id]
        do {
            let output = try await runner.run(try SharedScripts.shared.listScript(), on: host)
            list.sessions = try SharedScripts.shared.parseList(output.stdout).sorted { $0.name < $1.name }
            list.error = nil
        } catch is CancellationError {
            return
        } catch {
            list.error = error.localizedDescription
        }
        list.loaded = true
        // 読んでいる間に終了した分が、一覧に戻らないようにする
        guard endCount[host.id] == before else { return }
        if hosts.contains(where: { $0.id == host.id }) { lists[host.id] = list }
    }

    /* 外から開く */

    /// 指定のエージェントを探して、開く行を返す。指定の接続先を先に読み、そこに無ければ残りも読む。
    /// 指定の接続先を読めなかったときは、別の接続先の同じ名前を開かずに止める
    func open(_ link: SessionLink) async -> Row? {
        linkToken += 1
        let token = linkToken
        linkRequests += 1
        linkState = .searching(name: link.name)
        func find(in targets: [SSHHost]) -> Row? {
            // 読めなかった接続先に残っている前の一覧は使わない
            rows.first { row in
                row.session.name == link.name && lists[row.host.id]?.error == nil && targets.contains { $0.id == row.host.id }
            }
        }
        let preferred = hosts.filter(link.matches)
        await refresh(preferred)
        var found = find(in: preferred)
        let failed = preferred.filter { lists[$0.id]?.error != nil }
        if found == nil && failed.isEmpty {
            await refresh(hosts.filter { !link.matches($0) })
            found = find(in: hosts)
        }
        guard token == linkToken else { return nil }
        if found == nil {
            linkState = .notFound(name: link.name, reason: failed.isEmpty ? notFoundReason : failedReason(failed))
        } else {
            linkState = nil
        }
        return found
    }

    /// 指定の接続先を読めなかった理由
    private func failedReason(_ failed: [SSHHost]) -> String {
        failed.map { "指定の接続先「\($0.name)」を確かめられませんでした。\(lists[$0.id]?.error ?? "")" }.joined(separator: "\n")
    }

    func dismissLink() {
        linkToken += 1
        linkState = nil
    }

    private var notFoundReason: String {
        if hosts.isEmpty { return "接続先がまだ登録されていません。接続先を追加してから、もう一度開いてください。" }
        let failed = hosts.filter { lists[$0.id]?.error != nil }.map(\.name)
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
        // 次の更新を待たずに一覧へ出す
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
            endCount[row.host.id, default: 0] += 1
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

    func screen(_ row: Row) async throws -> Screen {
        // 開いている間に状態や IssueDeck の待ちが変わるので、一覧の最新を使う
        let session = lists[row.host.id]?.sessions.first { $0.name == row.session.name } ?? row.session
        let nonce = UUID().uuidString
        let output = try await runner.run(try SharedScripts.shared.screenScript(session, nonce: nonce), on: row.host)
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
