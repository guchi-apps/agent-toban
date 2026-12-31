# Agent Pit

複数の AI エージェントを並べて動かす Windows デスクトップアプリ（Electron・素の JavaScript）。使い方は README.md。

## ブランチと公開

- `develop` から `issue-<番号>` を切り、`develop` 向けに PR を出す。`main` へは `develop` からの公開 PR だけ
- `main` へのマージで `release-artifacts.yml` が Windows 用インストーラを GitHub Releases に公開する。**`deploy.yml` は無い**（サーバーに置くアプリではない）
- 利用者の手元に入るのは、アプリの「再起動して◯◯に更新」を押したとき。`main` へのマージ＝配布開始であって、反映完了ではない
- `package.json` の `version` は公開の仕組みが上げる。Issue の PR では触らない
- issue-deck が名前で参照しているもの: ワークフロー名 `CI`、ジョブ名 `lint-and-build`、`release-artifacts.yml`・`release-flow-version.yml` のファイル名。変えない
- `develop` のブランチ保護が必須チェックにしているもの: `CI` のジョブ名 `linux`・`lint-and-build`。変えない（変えると、設定も直すまで PR をマージできなくなる）

## 見た目を変えるとき

- サブPCは画面の無い Linux なので、`npm run dev`（`PORT` を見る）の確認ページで見る。アプリと同じ `src/index.html`・`src/style.css`・`src/renderer.js` を、見本データ（`preview/mock-bridge.js`）で動かしている
- `npm run shot` で `shots/` に画像を出せる。見た目の PR では確認に使う
- 新しい状態や画面を足したら、見本データにも足す
- 方針: 普段は静かに見せ、**人の操作が要るペインだけ見出しを琥珀色にする**。琥珀色を他の用途に使わない
- 文言は日本語で、使う人の言葉で書く（tmux・pty などの仕組みの名前を画面に出さない。SSH 接続先の説明は例外）

## 構成

| 場所 | 役割 |
|---|---|
| `src/main.js` | プロセスの起動、SSH、設定の保存、通知 |
| `src/preload.js` | 画面に渡す `bridge`。増やしたら `preview/mock-bridge.js` にも足す |
| `src/renderer.js` | 画面 |
| `src/agents.js` | エージェントの種類の表（名前・起動コマンド・モデル・案内）。新しい AI はここに足す |
| `src/spec.js` | 起動コマンドの組み立て（引用符・入力の検査）。純粋関数 |
| `src/move.js` | 動いている Claude Code を別の端末へ移す手順（会話・Git の作業状態）。このPCと接続先の違いは「場所」に閉じ込める |
| `src/classify.js` | 画面の文字から「確認待ち / 作業中」を推定 |
| `src/resize.js` | 端末のサイズ変更（Windows の node-pty が遅れて投げる例外を避ける） |
| `src/updater.js` | 自動更新 |
| `installer/installer.nsh` | zip で配っていた旧版の片付け |

## 確認

- `npm test`、`npm run test:app`（実アプリ＋sshd＋tmux。xvfb が要る）、`npm run shot`
- `npm run test:windows` は CI の Windows 専用（実際に入れて更新まで行う）
- `asar` は使わない。node-pty が実行ファイルと DLL を子プロセスから開くため

## 守ること

- 公開リポジトリ。個人のアドレス・接続先・非公開の情報を、コード・見本データ・画像・Issue に書かない
- 画面側に Node の機能を渡さない（`contextIsolation`・`sandbox`・CSP を緩めない）。接続先や名前は `src/spec.js` で検査してから使う
- 設定ファイル（`settings.json`）の形を変えるときは、前の版の設定をそのまま読めるようにする
