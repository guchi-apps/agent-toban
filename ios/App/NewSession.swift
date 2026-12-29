import SwiftUI

/// 接続先でエージェントを新しく始める画面。選んだ内容は次の初期値にする
struct NewSessionView: View {
    /// 始められたら、その行を開く
    let started: (Row) -> Void

    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var hostID: UUID?
    @State private var form = StartForm()
    @State private var repos: [String] = []
    @State private var repoNotice: String?
    @State private var loadingRepos = false
    @State private var error: String?
    @State private var starting = false

    @State private var agents: [AgentKind] = []
    private var agent: AgentKind? { agents.first { $0.id == form.agent } }
    private var host: SSHHost? { store.hosts.first { $0.id == hostID } }

    /// 入力欄の文字を含むもの。欄が空か、選び終えたあとは全部
    private var matches: [String] {
        let query = form.repo.lowercased()
        if query.isEmpty || repos.contains(form.repo) { return repos }
        return repos.filter { $0.lowercased().contains(query) }
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Picker("接続先", selection: $hostID) {
                        ForEach(store.hosts) { Text($0.name).tag(Optional($0.id)) }
                    }
                    Picker("エージェント", selection: $form.agent) {
                        ForEach(agents) { Text($0.name).tag($0.id) }
                    }
                } footer: {
                    if let note = agent?.note, !note.isEmpty { Text(note) }
                }
                place
                options
                if let error {
                    Section { Text(error).foregroundStyle(.red) }
                }
            }
            .navigationTitle("エージェントを追加")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("閉じる") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(starting ? "開始中…" : "始める") { start() }
                        .disabled(starting || host == nil)
                }
            }
            .onAppear(perform: restore)
            .task(id: "\(form.mode):\(hostID?.uuidString ?? "")") { await loadRepos() }
            // 入力を変えたら別のセッションにする。同じ入力のやり直しは、同じ名前のまま（二重に起動しない）
            .onChange(of: [form.agent, form.mode, form.name, form.repo, form.dir, form.model, form.effort, hostID?.uuidString ?? ""]) {
                form.id = UUID().uuidString.lowercased()
                form.sessionId = UUID().uuidString.lowercased()
                error = nil
            }
            // モデルとエフォートは種類ごと
            .onChange(of: form.agent) { restoreOptions() }
        }
    }

    private var place: some View {
        Section("作業の場所") {
            Picker("作業の場所", selection: $form.mode) {
                Text("新しく作る").tag("new")
                Text("リポジトリで作業").tag("repo")
                Text("フォルダを指定").tag("dir")
            }
            .pickerStyle(.segmented)
            switch form.mode {
            case "new":
                field("名前（空欄なら自動）", text: $form.name)
            case "repo":
                field("owner/repo", text: $form.repo)
                if loadingRepos { Text("リポジトリの一覧を読んでいます…").font(.caption).foregroundStyle(.secondary) }
                if let repoNotice { Text(repoNotice).font(.caption).foregroundStyle(.secondary) }
                if !matches.isEmpty {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            ForEach(matches, id: \.self) { name in
                                Button { form.repo = name } label: {
                                    HStack {
                                        Text(name).lineLimit(1)
                                        Spacer()
                                        if name == form.repo { Image(systemName: "checkmark") }
                                    }
                                    .padding(.vertical, 8)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .frame(maxHeight: 220)
                }
            default:
                field("フォルダ（空欄ならホーム）", text: $form.dir)
            }
        }
    }

    @ViewBuilder private var options: some View {
        if let agent, !agent.models.isEmpty {
            Section {
                Picker("モデル", selection: $form.model) {
                    Text("指定しない").tag("")
                    ForEach(agent.models, id: \.value) { Text($0.label).tag($0.value) }
                    if !agent.older.isEmpty {
                        Section("前の世代") {
                            ForEach(agent.older, id: \.value) { Text($0.label).tag($0.value) }
                        }
                    }
                }
                if !agent.efforts.isEmpty {
                    Picker("エフォート", selection: $form.effort) {
                        Text("指定しない").tag("")
                        ForEach(agent.efforts, id: \.self) { Text($0).tag($0) }
                    }
                }
            }
        }
    }

    private func field(_ title: String, text: Binding<String>) -> some View {
        TextField(title, text: text)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
    }

    private func restore() {
        guard hostID == nil else { return }
        agents = (try? SharedScripts.shared.agentList()) ?? []
        let saved = UserDefaults.standard
        let last = saved.string(forKey: "new.host").flatMap(UUID.init(uuidString:))
        hostID = store.hosts.first { $0.id == last }?.id ?? store.hosts.first?.id
        if let value = saved.string(forKey: "new.agent"), agents.contains(where: { $0.id == value }) { form.agent = value }
        if let value = saved.string(forKey: "new.mode") { form.mode = value }
        restoreOptions()
    }

    private func restoreOptions() {
        let saved = UserDefaults.standard
        let model = saved.string(forKey: "new.model.\(form.agent)") ?? ""
        let effort = saved.string(forKey: "new.effort.\(form.agent)") ?? ""
        // 一覧から消えた値は使わない
        form.model = ((agent?.models ?? []) + (agent?.older ?? [])).contains { $0.value == model } ? model : ""
        form.effort = agent?.efforts.contains(effort) == true ? effort : ""
    }

    private func loadRepos() async {
        repos = []
        repoNotice = nil
        loadingRepos = false
        guard form.mode == "repo", let host else { return }
        loadingRepos = true
        // SSH の実行は取り消しても最後まで進む。取り消された読み込みは、次の読み込みの表示を書き換えない
        do {
            let list = try await store.repos(on: host)
            guard !Task.isCancelled else { return }
            repos = list
        } catch {
            guard !Task.isCancelled else { return }
            repoNotice = "一覧を取れませんでした。「owner/repo」か URL を入力しても始められます。\(error.localizedDescription)"
        }
        loadingRepos = false
    }

    private func start() {
        guard let host, !starting else { return }
        starting = true
        error = nil
        let sent = form
        Task {
            do {
                let row = try await store.start(sent, on: host)
                let saved = UserDefaults.standard
                saved.set(host.id.uuidString, forKey: "new.host")
                saved.set(sent.agent, forKey: "new.agent")
                saved.set(sent.mode, forKey: "new.mode")
                saved.set(sent.model, forKey: "new.model.\(sent.agent)")
                saved.set(sent.effort, forKey: "new.effort.\(sent.agent)")
                started(row)
            } catch {
                self.error = "始められませんでした。\(error.localizedDescription)"
            }
            starting = false
        }
    }
}
