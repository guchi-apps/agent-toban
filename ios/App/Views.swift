import SwiftUI
import UIKit

private let screenBackground = Color(red: 0.047, green: 0.059, blue: 0.078)
/// 人の操作が要るものにだけ使う
private let amber = Color(red: 0.902, green: 0.741, blue: 0.384)

private func statusColor(_ status: String) -> Color {
    switch status {
    case "waiting": return amber
    case "busy": return .green
    case "failed": return .red
    default: return .secondary
    }
}

/* 一覧 */

struct SessionList: View {
    @Binding var path: [Row]
    /// 追加画面を開いた状態で始める（画面の確認用）
    var startAdding = false

    @EnvironmentObject private var store: Store
    @Environment(\.scenePhase) private var phase
    @State private var settings = false
    @State private var adding = false
    @State private var endTarget: Row?

    var body: some View {
        List {
            linkStatus
            if store.hosts.isEmpty {
                Section {
                    Text("接続先を追加すると、そこで動いているエージェントがここに出ます。")
                    Button("接続先を追加") { settings = true }
                }
            }
            ForEach(store.hosts) { host in
                if let error = store.lists[host.id]?.error {
                    Section(host.name) {
                        Text(error).foregroundStyle(.red)
                    }
                }
            }
            if !store.todo.isEmpty {
                Section("あなたの番") {
                    ForEach(store.todo) { row in link(row) }
                }
            }
            ForEach(store.groups, id: \.name) { group in
                Section(group.name) {
                    ForEach(group.rows) { row in link(row) }
                }
            }
            if !store.hosts.isEmpty && store.groups.isEmpty {
                Text(store.hosts.allSatisfy { store.lists[$0.id]?.loaded == true } ? "動いているエージェントはありません" : "確認しています…")
                    .foregroundStyle(.secondary)
            }
        }
        .scrollContentBackground(.hidden)
        .background(screenBackground)
        .navigationTitle("Agent Pit")
        .toolbar {
            Button { adding = true } label: { Image(systemName: "plus") }
                .accessibilityLabel("エージェントを追加")
                .disabled(store.hosts.isEmpty)
            Button { settings = true } label: { Image(systemName: "gearshape") }
                .accessibilityLabel("設定")
        }
        .refreshable { await store.refresh() }
        .task(id: "\(phase == .active):\(store.hosts.count)") {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await store.refresh()
                try? await Task.sleep(for: .seconds(10))
            }
        }
        .confirmEnd($endTarget)
        .sheet(isPresented: $settings) { SettingsView() }
        .sheet(isPresented: $adding) {
            NewSessionView { row in
                adding = false
                path = [row]
            }
        }
        .onAppear {
            if startAdding && path.isEmpty { adding = true }
        }
        // 外から指定されたら、開いている入力画面や確認は閉じる
        .onChange(of: store.linkRequests) { _, _ in
            settings = false
            adding = false
            endTarget = nil
        }
        // 探している間に人が別の操作を始めたら、勝手に画面を移さない
        .onChange(of: settings || adding) { _, open in
            if open { store.dismissLink() }
        }
    }

    @ViewBuilder
    private var linkStatus: some View {
        switch store.linkState {
        case .searching(let name):
            Section {
                HStack(spacing: 8) {
                    ProgressView()
                    Text("「\(name)」を探しています…")
                }
            }
        case .notFound(let name, let reason):
            Section {
                VStack(alignment: .leading, spacing: 4) {
                    Text("「\(name)」が見つかりませんでした")
                    Text(reason).font(.caption).foregroundStyle(.secondary)
                }
                Button("閉じる") { store.dismissLink() }
            }
        case nil:
            EmptyView()
        }
    }

    private func link(_ row: Row) -> some View {
        NavigationLink(value: row) {
            VStack(alignment: .leading, spacing: 4) {
                Text(row.session.title).lineLimit(2)
                HStack(spacing: 8) {
                    Circle().fill(statusColor(row.session.status)).frame(width: 8, height: 8)
                    Text(row.session.statusText).foregroundStyle(statusColor(row.session.status))
                    Text(row.host.name)
                    Text(row.session.model).lineLimit(1)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
        }
        // 確認の前に行が消えないよう、role は付けない
        .swipeActions(edge: .trailing) {
            Button("終了する") { endTarget = row }
                .tint(.red)
                .disabled(store.ending.contains(row.id))
        }
    }
}

/* エージェントの画面と返事 */

struct SessionView: View {
    let row: Row
    /// 終了の確認を開いた状態で始める（画面の確認用）
    var startEnding = false

    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var endTarget: Row?
    @Environment(\.scenePhase) private var phase
    @State private var screen: Screen?
    @State private var error: String?
    @State private var notice: String?
    @State private var text = ""
    @State private var sending = false
    @State private var confirmSend = false
    /// 端末 / 会話。選んだ方は次に開いたときも使う
    @AppStorage("sessionView") private var mode = "terminal"
    /// 出力を開いているコマンド
    @State private var expanded: Set<String> = []

    private var chat: Bool { mode == "chat" }

    private var ending: Bool { store.ending.contains(row.id) }

    var body: some View {
        VStack(spacing: 0) {
            Picker("表示", selection: $mode) {
                Text("端末").tag("terminal")
                Text("会話").tag("chat")
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            ScrollViewReader { proxy in
                ScrollView {
                    content
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                    Color.clear.frame(height: 1).id("end")
                }
                .defaultScrollAnchor(.bottom)
                // 最初に読めたときと、表示を切り替えて中身が入ったときは末尾へ
                .onChange(of: shown) { old, new in
                    if new && !old { proxy.scrollTo("end", anchor: .bottom) }
                }
                .onChange(of: mode) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
            }
            if let error { banner(error, .red) }
            if let notice { banner(notice, .secondary) }
            if let screen, screen.status == "waiting" { card(screen) }
            keys
            input
        }
        .background(screenBackground)
        .navigationTitle(row.session.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(row.session.title).font(.headline).lineLimit(1)
                    Text(ending ? "終了しています…" : screen?.statusText ?? row.session.statusText)
                        .font(.caption)
                        .foregroundStyle(statusColor(screen?.status ?? row.session.status))
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button(role: .destructive) { endTarget = row } label: {
                        Label("終了する", systemImage: "xmark.circle")
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("その他の操作")
                .disabled(ending)
            }
        }
        .confirmEnd($endTarget)
        .onChange(of: store.ended) { _, ended in
            if ended?.rowID == row.id { dismiss() }
        }
        .onAppear {
            if startEnding { endTarget = row }
        }
        .task(id: "\(phase == .active):\(chat)") {
            guard phase == .active else { return }
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(3))
            }
        }
        .confirmationDialog("確認待ちの画面です", isPresented: $confirmSend, titleVisibility: .visible) {
            Button("このまま送る") { send(force: true) }
            Button("やめる", role: .cancel) {}
        } message: {
            Text("文章を送ると、最後の Enter で選択肢が決まることがあります。")
        }
    }

    /// 選んでいる表示の中身がそろっているか
    private var shown: Bool { chat ? screen?.chat != nil : screen != nil }

    @ViewBuilder
    private var content: some View {
        let loading = error == nil ? "読み込んでいます…" : ""
        if !chat {
            terminal(screen?.history ?? loading)
        } else if let talk = screen?.chat {
            if talk.items.isEmpty {
                // 記録を読めないときは、端末の文字を整えて出す
                Text(talk.plain).font(.subheadline).textSelection(.enabled)
            } else {
                ChatView(items: talk.items, expanded: $expanded)
            }
        } else {
            // 切り替えた直後は、読み直すまで空にしない
            terminal(screen?.history ?? loading)
        }
    }

    private func terminal(_ text: String) -> some View {
        Text(text)
            .font(.system(.footnote, design: .monospaced))
            .textSelection(.enabled)
    }

    private func banner(_ message: String, _ color: Color) -> some View {
        Text(message)
            .font(.caption)
            .foregroundStyle(color)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
    }

    private func card(_ screen: Screen) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(screen.detailTitle.isEmpty ? "確認待ち" : screen.detailTitle)
                .font(.headline)
                .foregroundStyle(amber)
            if !screen.question.isEmpty { Text(screen.question).font(.subheadline) }
            if !screen.detail.isEmpty {
                ScrollView {
                    Text(screen.detail)
                        .font(.caption)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 140)
            }
            if !screen.note.isEmpty { Text(screen.note).font(.caption).foregroundStyle(.secondary) }
            ForEach(screen.options, id: \.self) { choice in
                Button {
                    choose(choice, seen: screen)
                } label: {
                    Text(choice.label).frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(.bordered)
                .disabled(sending || ending)
            }
        }
        .padding(12)
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(amber, lineWidth: 1))
        .padding(.horizontal, 8)
    }

    /// 矢印で選ぶ画面を進めるための操作ボタン。入力欄の文章は送らない
    private var keys: some View {
        HStack(spacing: 6) {
            key("Left", "左", narrow: true) { Image(systemName: "arrow.left") }
            key("Up", "上", narrow: true) { Image(systemName: "arrow.up") }
            key("Down", "下", narrow: true) { Image(systemName: "arrow.down") }
            key("Right", "右", narrow: true) { Image(systemName: "arrow.right") }
            key("Space", "スペース") { Text("Space") }
            key("Tab", "タブ") { Text("Tab") }
            key("Enter", "決定（Enter）") { Text("Enter") }
        }
        .font(.footnote)
        .padding(.horizontal, 8)
        .padding(.top, 8)
    }

    /// narrow は矢印。幅を詰めて、文字のボタンが欠けないようにする
    private func key(_ name: String, _ label: String, narrow: Bool = false, @ViewBuilder content: () -> some View) -> some View {
        Button {
            guard let seen = screen else { return }
            act { try await store.press(name, in: row, seen: seen) }
        } label: {
            content()
                .lineLimit(1)
                .minimumScaleFactor(0.7)
                .frame(width: narrow ? 16 : nil)
                .frame(maxWidth: narrow ? nil : .infinity, minHeight: 22)
        }
        .buttonStyle(.bordered)
        .buttonBorderShape(.roundedRectangle(radius: 8))
        // 画面を読めていない間は、何に効くか分からないので押せない
        .disabled(sending || ending || screen == nil || error != nil)
        .accessibilityLabel(label)
    }

    private var input: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Button("Esc") {
                act { try await store.escape(row); return .sent }
            }
            .buttonStyle(.bordered)
            .disabled(sending || ending)
            .accessibilityLabel("中断（Esc）")
            TextField("指示を送る", text: $text, axis: .vertical)
                .lineLimit(1...5)
                .textFieldStyle(.roundedBorder)
            Button {
                send(force: false)
            } label: {
                Image(systemName: "paperplane.fill")
            }
            .buttonStyle(.borderedProminent)
            .disabled(sending || ending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityLabel("送信")
        }
        .padding(8)
    }

    private func load() async {
        do {
            let asked = chat
            let next = try await store.screen(row, chat: asked)
            // 読んでいる間に表示を切り替えたら、切り替え後の読み込みに任せる
            guard asked == chat else { return }
            screen = next
            error = nil
        } catch is CancellationError {
        } catch {
            // 終了の実行中は、画面が読めなくなって当然なので出さない
            if ending { return }
            self.error = error.localizedDescription
            // 古い画面の選択肢を押せないようにする
            screen?.options = []
        }
    }

    private func choose(_ choice: Choice, seen: Screen) {
        act { try await store.choose(choice, in: row, seen: seen) }
    }

    private func send(force: Bool) {
        let message = text
        act {
            let result = try await store.send(message, to: row, force: force)
            if case .sent = result, text == message { text = "" }
            return result
        }
    }

    private func act(_ work: @escaping @MainActor () async throws -> SendResult) {
        guard !sending else { return }
        sending = true
        notice = nil
        Task {
            var ask = false
            do {
                switch try await work() {
                case .sent: break
                case .changed: notice = "画面が変わったので送りませんでした。内容を確かめて、もう一度押してください。"
                case .needsConfirm: ask = true
                }
                await load()
            } catch {
                notice = "送れなかった可能性があります。画面を確かめてください。\(error.localizedDescription)"
            }
            sending = false
            // 送信中のうちに出すと、すぐ「このまま送る」を押したときに送られない
            if ask { confirmSend = true }
        }
    }
}

/* 会話表示 */

private struct ChatView: View {
    let items: [ChatItem]
    @Binding var expanded: Set<String>

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(items) { item in
                switch item.kind {
                case "user":
                    Text(item.blocks.first?.text ?? "")
                        .font(.subheadline)
                        .textSelection(.enabled)
                        .padding(10)
                        .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                        .frame(maxWidth: .infinity, alignment: .trailing)
                        .padding(.leading, 32)
                case "tool":
                    tool(item)
                default:
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(item.blocks.enumerated()), id: \.offset) { _, block in
                            paragraph(block)
                        }
                    }
                    .textSelection(.enabled)
                }
            }
        }
    }

    @ViewBuilder
    private func paragraph(_ block: ChatBlock) -> some View {
        switch block.type {
        case "code":
            code(block.text)
        case "h":
            Text(inline(block.text)).font(.headline)
        case "li":
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(block.marker).foregroundStyle(.secondary)
                Text(inline(block.text))
            }
            .font(.subheadline)
            .padding(.leading, CGFloat(block.depth) * 16)
        default:
            Text(inline(block.text)).font(.subheadline)
        }
    }

    /// 太字・コード・リンクだけを解釈する。読めなければそのまま出す
    private func inline(_ text: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        return (try? AttributedString(markdown: text, options: options)) ?? AttributedString(text)
    }

    private func code(_ text: String) -> some View {
        ScrollView(.horizontal) {
            Text(text)
                .font(.system(.caption, design: .monospaced))
                .textSelection(.enabled)
                .padding(8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
    }

    /// コマンドは1行にまとめ、タップで出力を開く
    private func tool(_ item: ChatItem) -> some View {
        let open = expanded.contains(item.id)
        return VStack(alignment: .leading, spacing: 4) {
            Button {
                if open { expanded.remove(item.id) } else { expanded.insert(item.id) }
            } label: {
                HStack(spacing: 8) {
                    mark(item.state)
                    Text(item.title)
                        .font(.system(.caption, design: .monospaced))
                        .lineLimit(open ? nil : 1)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: open ? "chevron.down" : "chevron.right")
                        .font(.caption2)
                        .foregroundStyle(.secondary)
                }
                .padding(8)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
            if open {
                code(item.output.isEmpty ? (item.state == "running" ? "まだ出力はありません" : "出力はありません") : item.output)
            }
        }
    }

    private func mark(_ state: String) -> some View {
        let (icon, color, label): (String, Color, String) = switch state {
        case "running": ("circle.dotted", .green, "実行中")
        case "failed": ("xmark.circle.fill", .red, "失敗")
        default: ("checkmark.circle", .secondary, "完了")
        }
        return Image(systemName: icon).font(.caption).foregroundStyle(color).accessibilityLabel(label)
    }
}

/* 終了する */

/// 終了は取り消せないので、必ず確認する
private struct ConfirmEnd: ViewModifier {
    @Binding var target: Row?
    @EnvironmentObject private var store: Store

    func body(content: Content) -> some View {
        content.alert(
            "「\(target?.session.title ?? "")」を終了しますか？",
            isPresented: Binding(get: { target != nil }, set: { if !$0 { target = nil } }),
            presenting: target
        ) { row in
            Button("キャンセル", role: .cancel) {}
            Button("終了する", role: .destructive) { Task { await store.end(row) } }
        } message: { row in
            Text(store.endMessage(row))
        }
    }
}

/// 画面を移ったあとでも失敗に気づけるように、一番外側に付ける
private struct EndFailureAlert: ViewModifier {
    @ObservedObject var store: Store

    func body(content: Content) -> some View {
        content.alert(
            "「\(store.endFailure?.row.session.title ?? "")」を終了できませんでした",
            isPresented: Binding(get: { store.endFailure != nil }, set: { if !$0 { store.endFailure = nil } }),
            presenting: store.endFailure
        ) { failure in
            Button("閉じる", role: .cancel) {}
            Button("もう一度試す") { Task { await store.end(failure.row) } }
        } message: { failure in
            Text(failure.message)
        }
    }
}

extension View {
    func confirmEnd(_ target: Binding<Row?>) -> some View { modifier(ConfirmEnd(target: target)) }
    func endFailureAlert(_ store: Store) -> some View { modifier(EndFailureAlert(store: store)) }
}

/* 設定 */

struct SettingsView: View {
    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var target = ""
    @State private var port = "22"
    @State private var publicKey = ""

    private var valid: Bool {
        SSHHost.isValid(target: target) && (Int(port).map { (1...65535).contains($0) } ?? false)
            && !store.hosts.contains { $0.target == target && $0.port == Int(port) }
    }

    var body: some View {
        NavigationStack {
            Form {
                if !store.hosts.isEmpty {
                    Section("接続先（左へはらうと削除）") {
                        ForEach(store.hosts) { host in
                            VStack(alignment: .leading) {
                                Text(host.name)
                                Text(host.target).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        .onDelete { offsets in
                            offsets.map { store.hosts[$0] }.forEach(store.remove)
                        }
                    }
                }
                Section("接続先を追加") {
                    TextField("表示名（サブPC）", text: $name)
                    TextField("ユーザー名@ホスト名", text: $target)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .keyboardType(.asciiCapable)
                    TextField("ポート", text: $port).keyboardType(.numberPad)
                    Button("追加") {
                        store.add(SSHHost(name: name.isEmpty ? target : name, target: target, port: Int(port) ?? 22))
                        dismiss()
                    }
                    .disabled(!valid)
                }
                Section {
                    Text(publicKey).font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    Button("公開鍵をコピー") { UIPasteboard.general.string = publicKey }
                } header: {
                    Text("このアプリの公開鍵")
                } footer: {
                    Text("Tailscale SSH の接続先では登録は要りません。それ以外は、接続先の ~/.ssh/authorized_keys にこの1行を足してください。")
                }
            }
            .navigationTitle("設定")
            .toolbar { Button("閉じる") { dismiss() } }
            .onAppear { publicKey = (try? AppKey.publicLine()) ?? "鍵を作れませんでした" }
        }
    }
}
