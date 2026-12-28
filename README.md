# Agent Toban

複数の AI エージェント（Claude Code / Codex / Gemini / 任意のコマンド）を1つの画面に並べて動かす Windows デスクトップアプリ。
このPCのエージェントと、SSH 接続先の tmux で動いているエージェントを同じ画面で扱う。

## 入れ方

[Releases](https://github.com/guchi-apps/agent-toban/releases/latest) から `Agent-Toban-Setup-<版>.exe` をダウンロードして実行する。管理者権限は不要。Windows 10 (1809) 以降。

署名していないため、初回は「WindowsによってPCが保護されました」と出ることがある（「詳細情報」→「実行」）。

## 更新

起動時と4時間おきに新しい版を確認し、裏でダウンロードする。準備ができると画面上部に「再起動して◯◯に更新」が出るので、都合のよいときに押す。押すまでは何も変わらない。左下の「更新を確認」ですぐに確認もできる。

設定は `%APPDATA%\Agent Toban\settings.json` にあり、更新しても残る。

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
npm start         # アプリを起動
npm run dev       # 見た目の確認ページ（ブラウザ。見本データで動く）
npm run shot      # 確認ページの画像を shots/ に保存
npm test          # 単体テスト
npm run test:app  # 実アプリ + sshd + tmux の通しテスト（Linux。xvfb が必要）
npm run dist      # Windows 用インストーラを作る（Windows 上で）
```

`main` へのマージで、Windows 上のテストを通したインストーラが Releases に公開される。

「確認待ち / 作業中」は画面の文字から推定している。CLI の表示が変わって判定が外れたら `src/classify.js` を直す。
