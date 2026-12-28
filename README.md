# Agent Toban

複数の AI エージェント（Claude Code / Codex / Gemini / 任意のコマンド）を1つの画面でまとめて扱う Windows デスクトップアプリ。右の一覧で選んだ1つを、左に大きく表示する。
このPCのエージェントと、SSH 接続先の tmux で動いているエージェントを同じ画面で扱う。

## 入れ方

[Releases](https://github.com/guchi-apps/agent-toban/releases/latest) から `Agent-Toban-Setup-<版>.exe` をダウンロードして実行する。管理者権限は不要。Windows 10 (1809) 以降。

署名していないため、初回は「WindowsによってPCが保護されました」と出ることがある（「詳細情報」→「実行」）。

## 更新

起動時と4時間おきに新しい版を確認し、裏でダウンロードする。準備ができると画面上部に「再起動して◯◯に更新」が出るので、都合のよいときに押す。押すまでは何も変わらない。右の一覧の下にある「更新を確認」ですぐに確認もできる。

設定は `%APPDATA%\Agent Toban\settings.json` にあり、更新しても残る。

## エージェントを追加するとき

「何をする」で作業フォルダの決め方を選ぶ。表示名は自動で付く（ペインの名前をダブルクリックすると変えられる）。前回の種類・場所・選び方は覚えておく。

| 選び方 | このPC | SSH 接続先 |
| --- | --- | --- |
| 新しく作る | `%USERPROFILE%\agent-work\<名前>` | `~/agent-work/<名前>` |
| リポジトリで作業 | 本体 `%USERPROFILE%\agent-work\repos\<repo>`、作業は `…\<repo>-worktrees\toban-<8文字>` | 本体 `~/apps/<repo>`、作業は `~/apps/<repo>-worktrees/toban-<8文字>` |
| フォルダを指定 | 指定したフォルダ（空欄ならホーム） | 指定したフォルダ（空欄ならホーム） |

- 「リポジトリで作業」のリポジトリは一覧から選ぶ。一覧は「動かす場所」（このPC または接続先）の [GitHub CLI](https://cli.github.com/)（`gh auth login` 済み）で取り、最近使ったものが先頭、残りは更新が新しい順。名前を打つと絞り込め、`owner/repo` や URL の手入力もできる。`gh` が無くても手入力で使える。非公開リポジトリの取得には、その場所の `git` の認証も要る（`gh auth setup-git`）
- 「リポジトリで作業」は、本体が無ければ `https://github.com/<owner>/<repo>.git` から取得し、既定ブランチの最新から detached の worktree を作る。本体のチェックアウトは変えない。同じ名前の本体がすでにあって、`origin` が選んだリポジトリと違う（持ち主が違うフォークなど）ときは、作業用コピーを作らずにエラーで止める。SSH 接続先の `~/apps/<repo>` は IssueDeck のレビュー・統合用に空けておく本体なので、エージェントは必ず worktree 側で動かす
- 準備は初回だけ。フォルダが既にあれば（再開・再接続）何もしない
- フォルダを分けても隔離にはならない。エージェントはコマンドでフォルダの外にも触れられる
- ペインを閉じても作業フォルダと worktree は残る

## 確認待ちのカード

エージェントが確認を待つと、ペインの下にカードが出る。

- 押せる選択肢は画面から拾う（番号付きの並びと `(y/n)`）。ボタンを押すと、その番号のキーを端末へ送る。`Esc` は取り消し・計画を続ける
- Claude Code は会話ログ（`~/.claude/projects/*/<セッションID>.jsonl` の末尾）から、何を待っているかも出す。計画（ExitPlanMode）は本文、質問（AskUserQuestion）は選択肢と説明、ツールの許可はコマンドやファイル名。SSH 接続先のものも ssh で読む
- 複数選ぶ質問は端末で答える。「隠す」でカードを隠せる（次に確認を待つまで出ない）

### IssueDeck が起こしたセッション

SSH 接続先の一覧で、tmux 名が `<repo>-issue-<番号>` のセッションは IssueDeck のものとして扱う（owner は作業フォルダの `origin` から取る）。開くとペイン名が `#<番号> <repo>` になる。

- IssueDeck のセッションの計画・質問は、フックが IssueDeck の返事を待つあいだ端末に選択肢を出さない。そこで作業フォルダの会話ログを10秒ごとに読み、答え待ちなら「確認待ち」にしてカードに中身を出す
- 答えるのは IssueDeck の画面。「IssueDeck で答える」で、左の画面に `<IssueDeck>/issues/<owner>/<repo>/<番号>` を開く。IssueDeck の回答の受け口はログインした本人だけが使えるもので、Toban から代わりに送ることはしない
- IssueDeck は右の一覧の「IssueDeck を開く」（Ctrl+Shift+D）でも開ける。開いている間にエージェントを選ぶ・追加する・「まとめて指示」を開くと、IssueDeck は閉じてその画面に戻る。ログインは Toban 専用の保存領域に残るので、初回だけ IssueDeck にログインする。新しいウィンドウを開くリンクはいつものブラウザで開く
- IssueDeck で「端末で答える」を選ぶと端末に選択肢が出て、いつものボタンで答えられる
- IssueDeck の URL は初めて開くときに聞く（IssueDeck の上の「場所」で変えられる。設定ファイルの `issueDeckUrl`）

## キー操作

| キー | 動作 |
| --- | --- |
| Ctrl+Shift+N | エージェントを追加 |
| Ctrl+1〜9 / Ctrl+Tab | ペインを切り替え |
| Ctrl+Shift+B | まとめて指示 |
| Ctrl+Shift+D | IssueDeck を開く / 閉じる |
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

「確認待ち / 作業中」と、カードの選択肢は画面の文字から推定している。CLI の表示が変わって判定が外れたら `src/classify.js` を直す。会話ログの読み方は `src/spec.js` の `pendingFromTranscript`（非公開の形式なので、読めなければカードに本文が出ないだけ）。
