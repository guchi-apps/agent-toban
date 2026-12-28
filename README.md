# Agent Toban

複数の AI エージェント（Claude Code / Codex / Gemini / 任意のコマンド）を1つの画面に並べて動かす Windows デスクトップアプリ。
このPCのエージェントと、SSH 接続先の tmux で動いているエージェントを同じ画面で扱う。

## 入れ方・更新（Windows の PowerShell）

[Releases](https://github.com/guchi-apps/agent-toban/releases/latest) から `agent-toban.zip` をダウンロードして展開し、展開したフォルダで `install.ps1` を実行する。Windows 10 (1809) 以降が必要。Electron 本体は公式の GitHub Releases から取得し、SHA-256 を照合する。

```powershell
powershell -ExecutionPolicy Bypass -File install.ps1 -SshHost user@100.64.0.1 -SshName サブPC
```

- 本体: `%LOCALAPPDATA%\Programs\AgentToban`
- 設定: `%APPDATA%\Agent Toban\settings.json`（SSH 接続先の登録は設定ファイルが無い初回だけ）

## キー操作

| キー | 動作 |
| --- | --- |
| Ctrl+Shift+N | エージェントを追加 |
| Ctrl+1〜9 / Ctrl+Tab | ペインを切り替え |
| Ctrl+Shift+M | 拡大 / 戻す |
| Ctrl+Shift+B | まとめて指示 |
| Shift+Enter | 改行 |
| Ctrl+C | 選択中はコピー、それ以外は中断 |

## 閉じたときの扱い

- このPCのエージェント: 止まる。次回起動時、Claude Code は同じ会話、Gemini は直近の会話を再開し、Codex は会話の一覧を出す。
- SSH 接続先のエージェント: tmux で動き続ける。次回起動時に自動でつなぎ直す。

## 開発

```bash
npm install
npm test          # 単体テスト
npm run test:app  # 実アプリ + sshd + tmux の通しテスト（Linux・root。Playwright, xvfb, sshd が必要）
npm run pack      # dist/agent-toban.zip を作る
```

「確認待ち / 作業中」は画面の文字から推定している。CLI の表示が変わって判定が外れたら `src/classify.js` を直す。
