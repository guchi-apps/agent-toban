import Crypto
import Foundation
import NIOCore
import NIOPosix
import NIOSSH
import Security

/// SSH の接続先。target は Windows 版と同じ「ユーザー名@ホスト名」
struct SSHHost: Codable, Identifiable, Hashable {
    var id = UUID()
    var name: String
    var target: String
    var port = 22

    var user: String { String(target.split(separator: "@", maxSplits: 1).first ?? "") }
    var address: String { String(target.split(separator: "@", maxSplits: 1).last ?? "") }

    static func isValid(target: String) -> Bool {
        target.range(of: #"^[A-Za-z0-9._-]+@[A-Za-z0-9._:-]+$"#, options: .regularExpression) != nil
    }
}

enum SSHFailure: LocalizedError {
    case auth
    case hostKeyChanged
    case timeout
    case closed
    case tooLarge
    case command(String)

    var errorDescription: String? {
        switch self {
        case .auth: return "認証できませんでした。接続先の Tailscale SSH の設定か、このアプリの公開鍵の登録を確認してください。"
        case .hostKeyChanged: return "接続先の確認鍵が前回と違うため、接続を止めました。接続先を作り直した覚えがあれば、同じホストの接続先をすべて削除して追加し直してください。"
        case .timeout: return "応答がありません。Tailscale がつながっているかを確認してください。"
        case .closed: return "接続が切れました。"
        case .tooLarge: return "接続先の応答が大きすぎます。"
        case .command(let message): return message
        }
    }
}

struct CommandResult {
    var stdout: String
    var stderr: String
    var status: Int
}

/// 接続先の確認鍵は初回に覚え、変わったら接続しない
enum HostKeys {
    private static func key(_ host: SSHHost) -> String { "hostkey:\(host.address):\(host.port)" }
    static func known(_ host: SSHHost) -> String? { UserDefaults.standard.string(forKey: key(host)) }
    static func remember(_ line: String, for host: SSHHost) { UserDefaults.standard.set(line, forKey: key(host)) }
    static func forget(_ host: SSHHost) { UserDefaults.standard.removeObject(forKey: key(host)) }
}

/// このアプリの鍵（Ed25519）。端末の外へは出さず、Keychain に置く
enum AppKey {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.gucchii.agenttoban",
        kSecAttrAccount as String: "ssh-ed25519",
    ]

    static func load() throws -> Curve25519.Signing.PrivateKey {
        var read = query
        read[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(read as CFDictionary, &item)
        if status == errSecSuccess, let data = item as? Data {
            return try Curve25519.Signing.PrivateKey(rawRepresentation: data)
        }
        // 読めなかっただけのときに作り直すと、接続先に登録した鍵が使えなくなる
        guard status == errSecItemNotFound else { throw SSHFailure.command("鍵を読めませんでした（\(status)）。") }
        let key = Curve25519.Signing.PrivateKey()
        var add = query
        add[kSecValueData as String] = key.rawRepresentation
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        let added = SecItemAdd(add as CFDictionary, nil)
        guard added == errSecSuccess else { throw SSHFailure.command("鍵を保存できませんでした（\(added)）。") }
        return key
    }

    /// 接続先の authorized_keys に貼る1行
    static func publicLine() throws -> String {
        let key = NIOSSHPrivateKey(ed25519Key: try load())
        return String(openSSHPublicKey: key.publicKey) + " agent-toban-ios"
    }
}

/// まず認証なし（Tailscale SSH）を試し、断られたらアプリの鍵を出す
private final class AuthDelegate: NIOSSHClientUserAuthenticationDelegate {
    private let user: String
    private let key: NIOSSHPrivateKey
    private var step = 0

    init(user: String, key: NIOSSHPrivateKey) {
        self.user = user
        self.key = key
    }

    func nextAuthenticationType(availableMethods: NIOSSHAvailableUserAuthenticationMethods, nextChallengePromise: EventLoopPromise<NIOSSHUserAuthenticationOffer?>) {
        step += 1
        if step == 1 {
            nextChallengePromise.succeed(.init(username: user, serviceName: "", offer: .none))
        } else if step == 2, availableMethods.contains(.publicKey) {
            nextChallengePromise.succeed(.init(username: user, serviceName: "", offer: .privateKey(.init(privateKey: key))))
        } else {
            nextChallengePromise.fail(SSHFailure.auth)
        }
    }
}

private final class HostKeyDelegate: NIOSSHClientServerAuthenticationDelegate {
    private let host: SSHHost

    init(host: SSHHost) { self.host = host }

    func validateHostKey(hostKey: NIOSSHPublicKey, validationCompletePromise: EventLoopPromise<Void>) {
        let line = String(openSSHPublicKey: hostKey)
        if let known = HostKeys.known(host), known != line {
            validationCompletePromise.fail(SSHFailure.hostKeyChanged)
        } else {
            HostKeys.remember(line, for: host)
            validationCompletePromise.succeed(())
        }
    }
}

/// 認証が済むまでを待つ
private final class SessionWatcher: ChannelInboundHandler {
    typealias InboundIn = Any
    private let ready: EventLoopPromise<Void>
    private var failure: Error?

    init(ready: EventLoopPromise<Void>) { self.ready = ready }

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        if event is UserAuthSuccessEvent { ready.succeed(()) }
        context.fireUserInboundEventTriggered(event)
    }

    func errorCaught(context: ChannelHandlerContext, error: Error) {
        failure = failure ?? error
        ready.fail(error)
        context.close(promise: nil)
    }

    func channelInactive(context: ChannelHandlerContext) {
        ready.fail(failure ?? SSHFailure.closed)
        context.fireChannelInactive()
    }
}

/// 1回のコマンド実行。手順は標準入力で sh に渡す（Windows 版と同じ）
private final class ExecHandler: ChannelInboundHandler {
    typealias InboundIn = SSHChannelData
    typealias OutboundOut = SSHChannelData

    private let script: String
    private let result: EventLoopPromise<CommandResult>
    private var stdout = ByteBuffer()
    private var stderr = ByteBuffer()
    private var status: Int?
    private static let limit = 8 << 20

    init(script: String, result: EventLoopPromise<CommandResult>) {
        self.script = script
        self.result = result
    }

    func channelActive(context: ChannelHandlerContext) {
        context.triggerUserOutboundEvent(SSHChannelRequestEvent.ExecRequest(command: "sh -s", wantReply: true), promise: nil)
        let data = SSHChannelData(type: .channel, data: .byteBuffer(context.channel.allocator.buffer(string: script)))
        context.writeAndFlush(wrapOutboundOut(data), promise: nil)
        context.close(mode: .output, promise: nil)
        context.fireChannelActive()
    }

    func channelRead(context: ChannelHandlerContext, data: NIOAny) {
        let message = unwrapInboundIn(data)
        guard case .byteBuffer(var bytes) = message.data else { return }
        if message.type == .stdErr { stderr.writeBuffer(&bytes) } else { stdout.writeBuffer(&bytes) }
        if stdout.readableBytes + stderr.readableBytes > Self.limit {
            result.fail(SSHFailure.tooLarge)
            context.close(promise: nil)
        }
    }

    func userInboundEventTriggered(context: ChannelHandlerContext, event: Any) {
        if let exit = event as? SSHChannelRequestEvent.ExitStatus { status = exit.exitStatus }
        context.fireUserInboundEventTriggered(event)
    }

    func channelInactive(context: ChannelHandlerContext) {
        if let status {
            result.succeed(CommandResult(stdout: String(buffer: stdout), stderr: String(buffer: stderr), status: status))
        } else {
            result.fail(SSHFailure.closed)
        }
        context.fireChannelInactive()
    }

    func errorCaught(context: ChannelHandlerContext, error: Error) {
        result.fail(error)
        context.close(promise: nil)
    }
}

protocol Runner: Sendable {
    /// 手順を実行して標準出力を返す。0 以外で終わったら、標準エラーを添えて失敗にする
    func run(_ script: String, on host: SSHHost) async throws -> CommandResult
}

/// 接続先ごとに1本の接続を使い回す
actor SSHRunner: Runner {
    private var connections: [SSHHost: Task<Channel, Error>] = [:]
    /// 認証と、1回のコマンドのそれぞれを待つ上限
    private let limit: TimeAmount

    init(limitSeconds: Int64 = 20) { limit = .seconds(limitSeconds) }

    func run(_ script: String, on host: SSHHost) async throws -> CommandResult {
        let task = connections[host] ?? Task { [limit] in try await Self.connect(host, limit: limit) }
        connections[host] = task
        do {
            var channel = try await task.value
            if !channel.isActive {
                drop(host, task)
                let next = connections[host] ?? Task { [limit] in try await Self.connect(host, limit: limit) }
                connections[host] = next
                channel = try await next.value
            }
            return try await Self.exec(script, on: channel, limit: limit)
        } catch {
            drop(host, task)
            throw error
        }
    }

    /// アプリが裏に回ったときに接続を閉じる
    func disconnect() {
        for task in connections.values {
            Task { try? await task.value.close().get() }
        }
        connections = [:]
    }

    private func drop(_ host: SSHHost, _ task: Task<Channel, Error>) {
        guard connections[host] == task else { return }
        connections[host] = nil
        Task { try? await task.value.close().get() }
    }

    private static func connect(_ host: SSHHost, limit: TimeAmount) async throws -> Channel {
        let key = try AppKey.load()
        let group = MultiThreadedEventLoopGroup.singleton
        let ready = group.next().makePromise(of: Void.self)
        let bootstrap = ClientBootstrap(group: ready.futureResult.eventLoop)
            .connectTimeout(.seconds(10))
            .channelInitializer { channel in
                channel.eventLoop.makeCompletedFuture {
                    let ssh = NIOSSHHandler(
                        role: .client(.init(
                            userAuthDelegate: AuthDelegate(user: host.user, key: NIOSSHPrivateKey(ed25519Key: key)),
                            serverAuthDelegate: HostKeyDelegate(host: host)
                        )),
                        allocator: channel.allocator,
                        inboundChildChannelInitializer: nil
                    )
                    try channel.pipeline.syncOperations.addHandler(ssh)
                    try channel.pipeline.syncOperations.addHandler(SessionWatcher(ready: ready))
                }
            }
        let channel: Channel
        do {
            channel = try await bootstrap.connect(host: host.address, port: host.port).get()
        } catch {
            ready.fail(error)
            throw SSHFailure.command("\(host.address) につながりません。Tailscale がつながっているかを確認してください。")
        }
        let timeout = channel.eventLoop.scheduleTask(in: limit) {
            ready.fail(SSHFailure.timeout)
            channel.close(promise: nil)
        }
        defer { timeout.cancel() }
        do {
            try await ready.futureResult.get()
        } catch {
            channel.close(promise: nil)
            throw error
        }
        return channel
    }

    private static func exec(_ script: String, on channel: Channel, limit: TimeAmount) async throws -> CommandResult {
        let result = channel.eventLoop.makePromise(of: CommandResult.self)
        let child = channel.eventLoop.makePromise(of: Channel.self)
        child.futureResult.whenFailure { result.fail($0) }
        let timeout = channel.eventLoop.scheduleTask(in: limit) {
            child.fail(SSHFailure.timeout)
            result.fail(SSHFailure.timeout)
        }
        defer { timeout.cancel() }
        channel.eventLoop.execute {
            do {
                let ssh = try channel.pipeline.syncOperations.handler(type: NIOSSHHandler.self)
                ssh.createChannel(child, channelType: .session) { childChannel, _ in
                    childChannel.eventLoop.makeCompletedFuture {
                        try childChannel.syncOptions?.setOption(ChannelOptions.allowRemoteHalfClosure, value: true)
                        try childChannel.pipeline.syncOperations.addHandler(ExecHandler(script: script, result: result))
                    }
                }
            } catch {
                child.fail(error)
            }
        }
        let output = try await result.futureResult.get()
        guard output.status == 0 else {
            let lines = output.stderr.split(whereSeparator: \.isNewline).suffix(4).joined(separator: "\n")
            throw SSHFailure.command(lines.isEmpty ? "接続先の処理が失敗しました（コード \(output.status)）。" : lines)
        }
        return output
    }
}
