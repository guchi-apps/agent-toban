import Foundation

/// 外（IssueDeck）から開くエージェントの指定。`agentpit://session?name=<名前>&host=<ホスト名>`
struct SessionLink: Equatable {
    var name: String
    /// 呼び名が両アプリで違うことがあるので、一致する接続先が無ければ使わない。
    /// 一致すれば先に探し、そこを読めなかったときや、一致した複数の接続先に同じ名前があるときは開かない
    var host: String?

    init(name: String, host: String? = nil) {
        self.name = name
        self.host = host
    }

    init?(_ url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme?.lowercased() == "agentpit", parts.host?.lowercased() == "session" else { return nil }
        func value(_ key: String) -> String? {
            parts.queryItems?.first { $0.name == key }?.value.flatMap { $0.isEmpty ? nil : $0 }
        }
        guard let name = value("name") else { return nil }
        self.init(name: name, host: value("host"))
    }

    /// 表示名か接続先のホスト名が一致する。ドメインの有無は区別しない（IP アドレスは丸ごと比べる）
    func matches(_ registered: SSHHost) -> Bool {
        guard let host else { return false }
        func short(_ value: String) -> String {
            let lower = value.lowercased()
            let label = String(lower.prefix { $0 != "." })
            return label.allSatisfy(\.isNumber) ? lower : label
        }
        return registered.name.lowercased() == host.lowercased() || short(registered.address) == short(host)
    }
}

/// 指定されたエージェントを開く途中の状態。一覧の画面に出す
enum LinkState: Equatable {
    case searching(name: String)
    case notFound(name: String, reason: String)
}
