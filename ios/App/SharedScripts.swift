import Foundation
import JavaScriptCore

struct Issue: Codable, Hashable {
    var repo: String
    var number: Int
}

/// 接続先の tmux のセッション1件（mobile.js の describe と同じ形）
struct Session: Codable, Hashable, Identifiable {
    var name: String
    var path: String
    var activity: Double
    var issue: Issue?
    var waits: Bool
    var agent: Bool
    var title: String
    var group: String
    var model: String
    var status: String
    var statusText: String
    var todo: Bool

    var id: String { name }
}

struct Choice: Codable, Hashable {
    var key: String
    var label: String
}

/// 返答の文章の1塊（chat.js の blocks と同じ形）
struct ChatBlock: Codable, Equatable {
    var type: String
    var text: String
    var marker: String
    var depth: Int
}

/// 会話表示の1件。kind は user / text / tool。state は tool だけ（running / done / failed）
struct ChatItem: Codable, Equatable, Identifiable {
    var id: String
    var kind: String
    var title: String
    var state: String
    var output: String
    var blocks: [ChatBlock]
}

/// 記録から組み立てた会話。読めなければ items は空で、plain に整えた端末の文字が入る
struct Chat: Codable, Equatable {
    var items: [ChatItem]
    var plain: String
}

/// エージェントの画面（mobile.js の parseScreen と同じ形）
struct Screen: Codable, Equatable {
    var history: String
    var status: String
    var statusText: String
    var question: String
    var options: [Choice]
    var confirm: String
    var note: String
    var detailTitle: String
    var detail: String
    /// 会話表示で読んだときだけ入る
    var chat: Chat?
}

struct ModelChoice: Codable, Hashable {
    var value: String
    var label: String
}

/// 新しく始められるエージェント（mobile.js の agentList と同じ形）
struct AgentKind: Codable, Hashable, Identifiable {
    var id: String
    var name: String
    var note: String
    var models: [ModelChoice]
    var older: [ModelChoice]
    var efforts: [String]
}

/// 追加画面の入力（mobile.js の startPlan の引数）
struct StartForm: Codable, Equatable {
    var id = UUID().uuidString.lowercased()
    var sessionId = UUID().uuidString.lowercased()
    var agent = "claude"
    var mode = "new"
    var name = ""
    var repo = ""
    var dir = ""
    var model = ""
    var effort = ""
}

struct StartPlan: Codable {
    var script: String
    var session: Session
}

struct ScriptError: LocalizedError {
    var message: String
    var errorDescription: String? { message }
}

/// Windows 版と共有する src/ の JavaScript と、mobile.js を読み込んで呼ぶ
@MainActor
final class SharedScripts {
    static let shared = SharedScripts()
    private let context = JSContext()!

    private init() {
        // src/ は node の形（require / module.exports）なので、その分だけ用意する
        context.evaluateScript("var __mods = {}; function require(name) { return __mods[name.split('/').pop()]; }")
        for name in ["classify", "agents", "spec", "chat", "mobile"] {
            guard let url = Bundle.main.url(forResource: name, withExtension: "js"),
                  let source = try? String(contentsOf: url, encoding: .utf8) else {
                fatalError("\(name).js がアプリに入っていません。")
            }
            context.evaluateScript("(function () { var module = { exports: {} }, exports = module.exports;\n\(source)\n;__mods['\(name)'] = module.exports; })();")
            if let exception = context.exception {
                fatalError("\(name).js を読み込めません: \(exception)")
            }
        }
    }

    private func call(_ function: String, _ arguments: [Any]) throws -> JSValue {
        context.exception = nil
        let api = context.objectForKeyedSubscript("__mods")?.objectForKeyedSubscript("mobile")
        let result = api?.invokeMethod(function, withArguments: arguments)
        if let exception = context.exception {
            context.exception = nil
            throw ScriptError(message: exception.objectForKeyedSubscript("message")?.toString() ?? "\(exception)")
        }
        guard let result else { throw ScriptError(message: "\(function) を実行できません。") }
        return result
    }

    private func string(_ function: String, _ arguments: [Any]) throws -> String {
        try call(function, arguments).toString()
    }

    private func decode<T: Decodable>(_ type: T.Type, _ function: String, _ arguments: [Any]) throws -> T {
        let value = try call(function, arguments)
        guard let json = context.objectForKeyedSubscript("JSON")?.invokeMethod("stringify", withArguments: [value])?.toString() else {
            throw ScriptError(message: "\(function) の結果を読めません。")
        }
        return try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    private func object<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    func listScript() throws -> String { try string("listScript", []) }
    func parseList(_ output: String) throws -> [Session] { try decode([Session].self, "parseList", [output]) }
    func screenScript(_ session: Session, nonce: String, chat: Bool = false) throws -> String {
        try string("screenScript", [try object(session), nonce, ["chat": chat]])
    }
    func parseScreen(_ output: String, nonce: String, session: Session) throws -> Screen {
        try decode(Screen.self, "parseScreen", [output, nonce, try object(session)])
    }
    func textScript(_ name: String, text: String) throws -> String { try string("textScript", [name, text]) }
    func keyScript(_ name: String, key: String) throws -> String { try string("keyScript", [name, key]) }
    func endScript(_ name: String) throws -> String { try string("endScript", [name]) }
    func endMessage(_ session: Session, host: String) throws -> String { try string("endMessage", [try object(session), host]) }
    func agentList() throws -> [AgentKind] { try decode([AgentKind].self, "agentList", []) }
    func startPlan(_ form: StartForm) throws -> StartPlan { try decode(StartPlan.self, "startPlan", [try object(form)]) }
    func repoScript() throws -> String { try string("repoScript", []) }
    func parseRepoList(_ output: String) throws -> [String] { try decode([String].self, "parseRepoList", [output]) }
}
