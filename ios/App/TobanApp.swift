import SwiftUI

@main
struct TobanApp: App {
    @StateObject private var store: Store
    @State private var path: [Row] = []
    private let demoNew = ProcessInfo.processInfo.arguments.contains("-demoNew")
    private let demoEnd = ProcessInfo.processInfo.arguments.contains("-demoEnd")
    private let demoMissing = ProcessInfo.processInfo.arguments.contains("-demoMissing")
    @Environment(\.scenePhase) private var phase

    init() {
        let arguments = ProcessInfo.processInfo.arguments
        // 見本データでの表示（画面の確認用）。接続はしない
        if arguments.contains("-demo") {
            _store = StateObject(wrappedValue: Store(runner: DemoRunner(), hosts: [DemoRunner.host]))
            if arguments.contains("-demoSession") {
                _path = State(initialValue: [DemoRunner.row])
            }
        } else {
            _store = StateObject(wrappedValue: Store())
        }
    }

    var body: some Scene {
        WindowGroup {
            NavigationStack(path: $path) {
                SessionList(path: $path, startAdding: demoNew)
                    .navigationDestination(for: Row.self) { SessionView(row: $0, startEnding: demoEnd) }
            }
            .endFailureAlert(store)
            .onOpenURL { url in
                if let link = SessionLink(url) { open(link) }
            }
            .task {
                if demoMissing { open(SessionLink(name: "toban-claude-000000")) }
            }
            .onChange(of: path) { _, next in
                if !next.isEmpty { store.dismissLink() }
            }
            .environmentObject(store)
            .preferredColorScheme(.dark)
            .tint(Color(red: 0.56, green: 0.65, blue: 1))
            .onChange(of: phase) { _, next in
                if next == .background { store.disconnect() }
            }
        }
    }

    /// 一覧へ戻してから探す。見つからなければ、一覧にその旨が出る
    private func open(_ link: SessionLink) {
        path = []
        Task {
            if let row = await store.open(link) { path = [row] }
        }
    }
}

/// 見本の接続先。出力の形は本物と同じで、読み取りは本物の手順を通る
struct DemoRunner: Runner {
    static let host = SSHHost(name: "サブPC", target: "me@subpc")
    static let row = Row(host: host, session: Session(
        name: "toban-claude-1a2b3c", path: "~/apps/booking", activity: 0, issue: nil, waits: false, agent: true,
        title: "予約サイトの並び順を直す", group: "booking", model: "Claude Opus 5.6",
        status: "waiting", statusText: "確認待ち", todo: true
    ))

    func run(_ script: String, on host: SSHHost) async throws -> CommandResult {
        let screen = """
        ● 並び替えの処理を修正しました。テストを実行します。

        Bash command
          pnpm test src/lib/sort.test.ts

        Do you want to proceed?
        ❯ 1. Yes
          2. No
        """
        if script.contains("@@NOGH") {
            return CommandResult(stdout: "example/booking\ttrue\t2026-01-03T00:00:00Z\nexample/blog\tfalse\t2026-01-02T00:00:00Z\n@@END\n", stderr: "", status: 0)
        }
        if script.contains("@@NOTMUX") {
            let list = """
            @@S|toban-claude-1a2b3c|0|~/apps/booking
            @@O|https://github.com/example/booking.git
            @@T|✳ 予約サイトの並び順を直す
            @@M|claude-opus-5-6
            \(screen)
            @@S|blog-issue-56|0|~/apps/blog-worktrees/issue-56
            @@O|https://github.com/example/blog.git
            >
            @@S|toban-codex-9f21ab|0|~/apps/tools
            @@O|https://github.com/example/tools.git
            @@T|✳ 一覧の余白を詰める
            • Working (8s • esc to interrupt)
            @@END
            """
            return CommandResult(stdout: list, stderr: "", status: 0)
        }
        // 区切りの印は手順の中から拾う
        if let range = script.range(of: #"@@[0-9A-F-]{36}H"#, options: .regularExpression) {
            let nonce = script[range].dropFirst(2).dropLast()
            return CommandResult(stdout: "\(screen)\n\n@@\(nonce)H\n\(screen)\n\n@@\(nonce)L\n", stderr: "", status: 0)
        }
        return CommandResult(stdout: "", stderr: "", status: 0)
    }
}
