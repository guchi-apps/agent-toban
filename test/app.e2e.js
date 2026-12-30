'use strict';
// 実際のアプリを起動し、本物の sshd と tmux につないで一通り操作する（Linux 用）
const { _electron } = require('playwright');
const { execFileSync, spawn } = require('node:child_process');
const assert = require('node:assert'), fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-')), bin = path.join(tmp, 'bin'), proj = path.join(tmp, 'my-app');
const shots = process.env.SHOTS || tmp;
const tm = (...a) => execFileSync('tmux', a).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(bin); fs.mkdirSync(proj);
// 偽の claude: 引数を表示し、go で作業中→完了、ask で確認待ち
fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/bash
case "$1" in --version) echo "2.1.0 (Claude Code)"; exit;; auth) echo '{ "loggedIn": true }'; exit;; esac
echo "ARGS:$*"; echo "Claude Code (テスト用)"
SID=$(echo "$*" | grep -oE '[0-9a-f-]{36}' | head -n1)
PLAN=${JSON.stringify(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'p1', name: 'ExitPlanMode', input: { plan: '# テスト計画\n1. 画面を作る\n2. テストする' } }] } }))}
while true; do printf '❯ '; IFS= read -r l || exit; case "$l" in
 *go*) echo "✻ Pondering… (3s · ↓ 1.2k tokens)"; sleep 3; clear; echo "● 作業が終わりました";;
 *ask*) echo "Do you want to proceed?"; echo "❯ 1. Yes"; echo "  2. No"; read -r _; clear;;
 *plan*) mkdir -p "$HOME/.claude/projects/fake"; printf '%s\n' "$PLAN" >> "$HOME/.claude/projects/fake/$SID.jsonl"
   echo "Would you like to proceed?"; echo "❯ 1. Yes, and auto-accept edits"; echo "  2. Yes, and manually approve edits"; echo "  3. No, keep planning"
   IFS= read -rsn1 a; clear; echo "ANS:$a";;
 *many*) seq -f 'row-%g' 1 300;;
 *big*) awk 'BEGIN { for (i = 1; i <= 1900; i++) { for (j = 0; j < 90; j++) printf "\\033[38;5;%dm%d", 100 + (i + j) % 100, j % 10; print "" } }'; echo BIG-END;;
 *alton*) printf '\\033[?1049h'; echo "ALT-ON";;
 *altoff*) printf '\\033[?1049l';;
 *mouse*) printf '\\033[?1000h\\033[?1006h'; echo "MOUSE-ON";;
 *osc*) printf '\\033]52;c;%s\\007\\n' "$(printf from-term | base64)";;
 *exit*) exit 0;; *) echo "GOT:$l";; esac; done
`, { mode: 0o755 });
fs.writeFileSync(path.join(tmp, '.bash_profile'), `export PATH="${bin}:$PATH"\n`);
// 偽の gh: このPCと接続先のリポジトリ一覧と、Issue の見出し
fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh
case "$2" in repos/*/issues/*) echo '見本の見出し'; exit 0;; esac
case "$*" in *'head=someone:issue-248 '*) printf '9\\topen\\tfalse\\t0000000000000000000000000000000000000000\\n'; exit 0;; */pulls*) exit 0;; esac
printf 'someone/other-repo\\tfalse\\t2026-01-02T00:00:00Z\\nsomeone/my-repo\\ttrue\\t2026-01-01T00:00:00Z\\n'
`, { mode: 0o755 });
// 専用の sshd と、それを使うための ssh ラッパー
const port = 22022;
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(tmp, 'k')]);
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(tmp, 'hk')]);
fs.copyFileSync(path.join(tmp, 'k.pub'), path.join(tmp, 'ak'));
if (process.getuid() === 0) fs.mkdirSync('/run/sshd', { recursive: true });
const target = `${os.userInfo().username}@127.0.0.1`;
const sshd = spawn('/usr/sbin/sshd', ['-D', '-f', '/dev/null', '-p', port, '-h', path.join(tmp, 'hk'), '-o', `AuthorizedKeysFile=${tmp}/ak`, '-o', 'StrictModes=no', '-o', 'ListenAddress=127.0.0.1', '-o', 'PidFile=none'], { stdio: 'ignore' });
// 接続先の sh にも偽の gh を先に見せる。本物の gh だと、実在のリポジトリ名が画面や画像に出る
fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nn=$#\nfor a in "$@"; do [ "$a" = "sh -s" ] && a='PATH=${bin}:$PATH sh -s'; set -- "$@" "$a"; done\nshift $n\nexec /usr/bin/ssh -p ${port} -i ${tmp}/k -o UserKnownHostsFile=${tmp}/kh "$@"\n`, { mode: 0o755 });

const data = path.join(tmp, 'data');
// 旧名の設定が引き継がれることも確かめる
fs.mkdirSync(path.join(tmp, '.config', 'Agent Deck'), { recursive: true });
fs.writeFileSync(path.join(tmp, '.config', 'Agent Deck', 'deck.json'), JSON.stringify({ hosts: [], fontSize: 14 }));
const open = async () => {
  const app = await _electron.launch({ args: ['--no-sandbox', path.join(__dirname, '..')], executablePath: require('electron'),
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: tmp, XDG_CONFIG_HOME: path.join(tmp, '.config'), AGENT_TOBAN_DATA: data, AGENT_TOBAN_NO_CONFIRM: '1' } });
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { console.error('PAGEERROR', e); process.exitCode = 1; });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 920));
  return { app, page };
};
const text = (page, i) => page.locator('.pane').nth(i).locator('.xterm-rows').innerText();
const until = async (what, f, ms = 12000) => { const t = Date.now(); for (;;) { if (await f().catch(() => false)) { console.log('ok', what); return; } if (Date.now() - t > ms) throw new Error('時間切れ: ' + what); await sleep(150); } };
const status = (page, i) => page.locator('.pane').nth(i).getAttribute('data-s');
const add = async (page, { agent = 'claude', place = 'local', mode = 'dir', dir, name, repo, command, shot, model, effort }) => {
  await page.click('#new');
  await page.locator(`input[value=${agent}] + span`).click();
  await page.selectOption('#f-place', place);
  await page.locator(`input[value=${mode}] + span`).click();
  if (command) await page.fill('#f-command', command);
  if (model !== undefined) await page.selectOption('#f-model', model);
  if (effort !== undefined) await page.selectOption('#f-effort', effort);
  if (mode === 'dir') await page.fill('#f-dir', dir || '');
  if (mode === 'new') await page.fill('#f-name', name || '');
  if (mode === 'repo') await page.fill('#f-repo', repo);
  if (shot) await page.screenshot({ path: path.join(shots, shot) });
  await page.click('#dlg-new button[type=submit]');
};
// 取得元（bare）と、それを origin に持つ本体を作る
const git = (...a) => execFileSync('git', a, { env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString();
const makeRepo = (base, repo) => {
  const origin = base + '-origin.git', seed = base + '-seed';
  git('init', '-q', '--bare', '-b', 'main', origin); git('init', '-q', '-b', 'main', seed);
  fs.writeFileSync(path.join(seed, 'README.md'), 'hello\n'); git('-C', seed, 'add', '.'); git('-C', seed, 'commit', '-qm', 'init');
  git('-C', seed, 'push', '-q', origin, 'main'); git('clone', '-q', origin, base);
  fs.rmSync(seed, { recursive: true, force: true });
  // origin は GitHub の URL に見せ、実際の取得はこのマシンの bare へ向ける
  git('-C', base, 'remote', 'set-url', 'origin', `https://github.com/${repo}.git`);
  git('-C', base, 'config', `url.${origin}.insteadOf`, `https://github.com/${repo}.git`);
};
const remoteName = `toban-e2e-${process.pid}`;
const rhome = os.userInfo().homedir; // 接続先（このマシンの同じユーザー）のホーム
const pasted = path.join(rhome, '.cache', 'agent-toban'); // 接続先に保存した添付の置き場
const pastedFiles = () => (fs.existsSync(pasted) ? fs.readdirSync(pasted) : []);
const pastedBefore = new Set(pastedFiles());
// 偽の IssueDeck
const deckServer = require('node:http').createServer((req, res) => { res.setHeader('content-type', 'text/html; charset=utf-8'); res.end(`<!doctype html><title>IssueDeck</title><body style="font:16px sans-serif;padding:20px"><h1>#246 計画の承認を待っています</h1><p>${req.url}</p><button>承認する</button> <button>修正を依頼</button> <button>端末で答える</button>`); }).listen(0, '127.0.0.1');
const deckPort = () => deckServer.address().port;
// 接続先（root）の会話ログの置き場。IssueDeck のセッションの作業フォルダから決まる
const issueLog = path.join(rhome, '.claude', 'projects', path.join(tmp, 'issue-wt').replace(/[^A-Za-z0-9]/g, '-'));
// 移す会話。動いている Claude Code の記録と会話ログは、接続先（このマシンの同じユーザー）のホームに置く
const moveId = require('node:crypto').randomUUID(), moveName = `toban-e2e-move-${process.pid}`;
const moveRecord = path.join(rhome, '.claude', 'sessions', `${moveName}.json`);
const moveLog = path.join(rhome, '.claude', 'projects', path.join(tmp, 'move-src').replace(/[^A-Za-z0-9]/g, '-'));
// 右の一覧で、左の i 番目のペインに当たる行（一覧はリポジトリごとに並ぶので、順番ではなくペインの id で引く）
const row = async (page, i) => page.locator(`#session-list button[data-pane="${await page.locator('.pane').nth(i).getAttribute('data-id')}"]`);
// 右の一覧で i 番目のペインを選んで前面に出し、その画面を撮る
const cardShot = async (page, i, file) => {
  await (await row(page, i)).click();
  await page.screenshot({ path: path.join(shots, file) });
};
// 設定画面の「接続先」で一覧を読み直す
const refreshHosts = async (page) => {
  await page.click('#settings');
  await page.locator('#hosts button', { hasText: '更新' }).click();
  await page.click('#dlg-settings [data-close]');
};
// 画像をクリップボードに置く（スクリーンショットを撮った状態）
const copyImage = (page) => page.evaluate(async () => {
  const c = Object.assign(document.createElement('canvas'), { width: 4, height: 4 });
  c.getContext('2d').fillRect(0, 0, 4, 4);
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': await new Promise((r) => c.toBlob(r, 'image/png')) })]);
});

(async () => {
  tm('new-session', '-d', '-s', 'sample-issue-245', '-c', proj, `${bin}/claude`);
  await sleep(300); tm('send-keys', '-t', 'sample-issue-245', 'ask', 'Enter');
  let { app, page } = await open();
  try {
    await until('空の画面', () => page.locator('#empty').isVisible());
    await page.screenshot({ path: path.join(shots, '1-empty.png') });

    await add(page, { dir: proj });
    await until('ローカルで起動', async () => /ARGS:--session-id/.test(await text(page, 0)));
    await page.keyboard.type('hello'); await page.keyboard.press('Enter');
    await until('入力が届く', async () => /GOT:hello/.test(await text(page, 0)));
    await until('待機中になる', async () => (await status(page, 0)) === 'idle');

    // Ctrl+D は届けず、案内だけ出す（偽の claude は、届くと終了する）
    await page.keyboard.press('Control+D'); await page.keyboard.press('Control+D');
    await until('Ctrl+D の案内が出る', async () => /送りませんでした/.test(await page.locator('.pane').nth(0).locator('.toast').innerText()));
    await page.keyboard.type('alive'); await page.keyboard.press('Enter');
    await until('Ctrl+D で終了しない', async () => /GOT:alive/.test(await text(page, 0)));
    await until('Ctrl+D の案内が消える', async () => (await page.locator('.pane').nth(0).locator('.toast').count()) === 0);

    // 計画カード: 会話ログの計画と、画面の選択肢がボタンで出る。押すと番号が端末に届く
    await page.keyboard.type('plan'); await page.keyboard.press('Enter');
    const card = page.locator('.pane').nth(0).locator('.card');
    await until('計画カードが出る', async () => /テスト計画[\s\S]*テストする/.test(await card.locator('.card-body').innerText()));
    assert.equal(await card.locator('.card-head b').innerText(), '計画の確認');
    assert.equal(await card.locator('.card-acts button').count(), 4);
    await page.screenshot({ path: path.join(shots, '1b-plan-card.png') });
    await card.locator('button', { hasText: '2. Yes, and manually' }).click();
    await until('答えが端末に届く', async () => /ANS:2/.test(await text(page, 0)));
    await until('カードが消える', async () => (await card.count()) === 0);

    // 貼り付け: クリップボードの画像は保存されてパスが入り、右クリックは選択がなければ文字を貼る
    const clip = (f) => app.evaluate(f);
    await copyImage(page);
    await page.keyboard.press('Control+V');
    await until('画像を貼るとパスが入る', async () => /toban-paste-[\w-]+\.png/.test((await text(page, 0)).replace(/\n/g, '')));
    await page.keyboard.press('Enter');
    await until('画像のパスが届く', async () => /GOT:.*toban-paste-/.test((await text(page, 0)).replace(/\n/g, '')));
    await clip(({ clipboard }) => clipboard.writeText('right-click-paste'));
    await page.locator('.pane').nth(0).locator('.term').click({ button: 'right' });
    await until('右クリックで貼り付く', async () => /right-click-paste/.test(await text(page, 0)));
    await page.keyboard.press('Enter');
    await page.keyboard.type(`osc`); await page.keyboard.press('Enter');
    await until('端末からのコピーがクリップボードに入る', async () => (await clip(({ clipboard }) => clipboard.readText())) === 'from-term');

    // Ctrl+V・Ctrl+Shift+V・code の無いキー操作（音声入力）は、どれも一度だけ貼る
    const cdp = await page.context().newCDPSession(page);
    const injected = async () => {
      for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, modifiers: 2, windowsVirtualKeyCode: 86, key: 'v' });
    };
    for (const [name, word, press] of [
      ['Ctrl+V', '貼付一', () => page.keyboard.press('Control+V')],
      ['Ctrl+Shift+V', '貼付二', () => page.keyboard.press('Control+Shift+V')],
      ['code の無い Ctrl+V', '貼付三', injected],
    ]) {
      await app.evaluate(({ clipboard }, t) => clipboard.writeText(t), word);
      await press();
      await until(`${name} で貼り付く`, async () => (await text(page, 0)).includes(word));
      await sleep(300);
      await page.keyboard.press('Enter');
      await until(`${name} は一度だけ`, async () => (await text(page, 0)).includes(`GOT:${word}`));
      assert.ok(!(await text(page, 0)).includes(word + word));
    }

    // 中ボタン: 押した場所より上へ動かすと履歴へ流れ、もう一度押すと止まる
    await page.keyboard.press('Enter');
    await page.keyboard.type('many'); await page.keyboard.press('Enter');
    await until('長い出力', async () => /row-300/.test(await text(page, 0)));
    const tb = await page.locator('.pane').nth(0).locator('.term').boundingBox(), cx = tb.x + tb.width / 2, cy = tb.y + tb.height / 2;
    await page.mouse.click(cx, cy, { button: 'middle' });
    assert.ok(await page.locator('#autoscroll').isVisible());
    await page.mouse.move(cx, cy - 150);
    await until('中ボタンで端末が上へ流れる', async () => !/row-300/.test(await text(page, 0)));
    await page.mouse.click(cx, cy, { button: 'middle' });
    assert.ok(await page.locator('#autoscroll').isHidden()); console.log('ok もう一度押すと終わる');
    await page.mouse.move(cx, cy);
    await page.mouse.down({ button: 'middle' }); await page.mouse.move(cx, cy + 250, { steps: 5 });
    await until('押したまま下へ動かすと下へ流れる', async () => /row-300/.test(await text(page, 0)));
    await page.mouse.up({ button: 'middle' });
    assert.ok(await page.locator('#autoscroll').isHidden()); console.log('ok 離すと終わる');

    // 履歴を読むモード: キーだけで流し、その間のキーと貼り付けはエージェントへ送らない
    const at = () => page.locator('.pane.focus .reader .at').innerText();
    const first = async (i) => Number((await page.locator('.pane').nth(i).locator('.term:not(:has(.term)) .xterm-rows').innerText()).match(/row-(\d+)/)?.[1]);
    // 中ボタンの確認で入った残りの文字（貼り付け）を送って、入力欄を空にする。
    // 送る前から空のこともあるので、目印の返事が画面に出るまで待つ（遅れた出力で履歴の位置がずれないように）
    await page.keyboard.type('ready'); await page.keyboard.press('Enter');
    await until('入力欄が空になる', async () => /GOT:[^❯]*ready\s*❯\s*$/.test((await text(page, 0)).replace(/\n/g, '')));
    await page.keyboard.press('Control+Shift+H');
    await until('履歴を読み始める', async () => (await at()) === '末尾');
    const bottom = await first(0);
    await page.keyboard.press('k'); await until('k で1行上へ', async () => (await first(0)) === bottom - 1);
    await page.keyboard.press('j'); await until('j で1行下へ', async () => (await first(0)) === bottom);
    await page.keyboard.press('Control+U'); await until('Ctrl+U で半画面上へ', async () => (await first(0)) < bottom - 5);
    await page.keyboard.press('Control+D'); await until('Ctrl+D で戻る', async () => (await at()) === '末尾');
    await page.keyboard.press('g'); await page.keyboard.press('g');
    await until('gg で先頭へ', async () => (await at()) === '先頭' && /row-1\n/.test(await text(page, 0)));
    await page.screenshot({ path: path.join(shots, '2b-reader.png') });
    await page.locator('.pane').nth(0).locator('.term').click(); // 端末を押しても入力には戻らない
    await clip(({ clipboard }) => clipboard.writeText('leak-paste'));
    await page.keyboard.type('leak-key'); await page.keyboard.press('Enter'); await page.keyboard.press('Control+V');
    await page.locator('.pane').nth(0).locator('.term').click({ button: 'right' });
    await copyImage(page); await page.keyboard.press('Control+V'); // 画像の貼り付けも届かない（届くと下の GOT:back の前にパスが付く）
    await page.keyboard.press('Shift+G'); await until('G で末尾へ', async () => (await at()) === '末尾');
    await page.keyboard.press('Shift+?'); await until('? でキー操作の一覧', () => page.locator('#dlg-keys').isVisible());
    await page.keyboard.press('Escape'); await until('一覧だけ閉じる', async () => await page.locator('#dlg-keys').isHidden() && (await at()) === '末尾');
    await page.keyboard.down('q'); await page.keyboard.down('q'); await page.keyboard.up('q'); // 押しっぱなし
    await until('q で戻る', async () => (await page.locator('.reader').count()) === 0);
    await page.keyboard.type('back'); await page.keyboard.press('Enter');
    await until('戻ると入力できる', async () => /GOT:back/.test(await text(page, 0)));
    assert.doesNotMatch(await text(page, 0), /leak|GOT:q/); console.log('ok 読んでいる間のキーは送られない');

    // 履歴もマウスの受け付けも無い画面では始まらず、矢印キーを送らない
    await page.keyboard.press('Enter');
    await page.keyboard.type('alton'); await page.keyboard.press('Enter');
    await until('別画面にする', async () => /ALT-ON/.test(await text(page, 0)));
    await page.mouse.click(cx, cy, { button: 'middle' }); await page.mouse.move(cx, cy - 150); await sleep(500);
    assert.ok(await page.locator('#autoscroll').isHidden());
    assert.doesNotMatch(await text(page, 0), /\[[AB]/); console.log('ok 流せない画面では何も送らない');
    await page.keyboard.type('altoff'); await page.keyboard.press('Enter');

    await page.keyboard.press('Enter');
    await page.keyboard.type('mouse'); await page.keyboard.press('Enter');
    await until('マウスを使う画面にする', async () => /MOUSE-ON/.test(await text(page, 0)));
    await clip(({ clipboard }) => clipboard.writeText('mouse-paste'));
    await page.locator('.pane').nth(0).locator('.term').click({ button: 'right' });
    await until('マウスを使う画面でも右クリックで貼り付く', async () => /mouse-paste/.test(await text(page, 0)));
    assert.doesNotMatch(await text(page, 0), /\[<2;/); console.log('ok 右クリックは端末の中へ送らない');
    // マウスを使うプログラムには、中ボタンではなくホイールとして届く（64=上）
    const mb = await page.locator('.pane').nth(0).locator('.term').boundingBox(), mx = mb.x + mb.width / 2, my = mb.y + mb.height / 2;
    await page.mouse.click(mx, my, { button: 'middle' }); await page.mouse.move(mx, my - 80);
    await until('マウスを使う画面ではホイールとして届く', async () => /\[<64;/.test(await text(page, 0)));
    await page.keyboard.press('Escape');
    assert.doesNotMatch(await text(page, 0), /\[<1;/); console.log('ok 中ボタンは端末の中へ送らない');
    await page.keyboard.press('Enter');

    await page.click('#settings'); await page.click('#add-host'); await page.fill('#h-name', 'サブPC'); await page.fill('#h-target', target); await page.click('#dlg-host button[type=submit]');
    await page.click('#dlg-settings [data-close]');
    const remoteBtn = page.locator('#session-list button[data-tmux="sample-issue-245"]');
    await until('接続先の既存セッションが確認待ちとして出る', async () => (await remoteBtn.getAttribute('data-s')) === 'waiting');
    await remoteBtn.click();
    await until('既存セッションを開き、確認待ちになる', async () => (await status(page, 1)) === 'waiting');
    tm('set-buffer', '-w', 'from-tmux');
    await until('tmux のコピーがクリップボードに入る', async () => (await clip(({ clipboard }) => clipboard.readText())) === 'from-tmux');

    await add(page, { place: target, dir: '~', agent: 'custom', command: `${bin}/claude --x 'a b'` });
    await until('接続先で新規起動', async () => /ARGS:--x a b/.test(await text(page, 2)));

    await add(page, { dir: proj });
    await until('4ペイン目', async () => /ARGS/.test(await text(page, 3)));
    await page.click('#cast-toggle');
    await page.locator('#cast-targets label', { hasText: 'sample' }).locator('input').uncheck();
    await page.fill('#cast-text', 'go'); await page.keyboard.press('Control+Enter');
    await until('まとめて指示→作業中', async () => (await status(page, 0)) === 'busy' && (await status(page, 2)) === 'busy' && (await status(page, 3)) === 'busy');
    assert.equal(await status(page, 1), 'waiting');
    await page.screenshot({ path: path.join(shots, '2-grid.png') });
    await until('終わると完了になる', async () => (await status(page, 0)) === 'done');
    // まとめて指示の添付: 接続先には ssh で保存される
    await copyImage(page);
    await page.click('#cast-text'); await page.keyboard.press('Control+V');
    await until('添付が並ぶ', async () => (await page.locator('#cast-files .chip').count()) === 1);
    await page.screenshot({ path: path.join(shots, '2b-cast-attach.png') });
    await page.keyboard.press('Control+Enter');
    // 裏のペインは隠れていて innerText では読めないため、textContent で見る
    await until('接続先に保存したパスが届く', async () => (await page.locator('.pane').nth(2).locator('.xterm-rows').textContent()).includes(`${rhome}/.cache/agent-toban/toban-paste-`));
    await until('添付が消える', async () => (await page.locator('#cast-files .chip').count()) === 0);
    await page.click('#cast-toggle');

    await page.keyboard.press('Control+2');
    const second = await page.locator('#session-list button[data-pane]').nth(1).getAttribute('data-pane');
    await until('数字キーで一覧の2番目に切り替わる', async () => (await page.locator('.pane.focus').getAttribute('data-id')) === second);
    await (await row(page, 1)).click();

    // ★: 付けると「あとで見る」へ移り、もう一度押すと戻る
    const star = async (i) => (await row(page, i)).locator('xpath=following-sibling::button');
    const pinned = () => page.locator('.pinned button[data-pane]').evaluateAll((l) => l.map((b) => b.dataset.pane));
    const paneId = (i) => page.locator('.pane').nth(i).getAttribute('data-id');
    await (await row(page, 3)).hover(); await (await star(3)).click();
    await until('★を付けると上に固定される', async () => (await pinned()).join() === (await paneId(3)));
    assert.equal(await page.locator('.pane.focus').getAttribute('data-id'), await paneId(1)); console.log('ok ★を押しても画面は切り替わらない');
    await page.keyboard.press('Control+1');
    await until('数字キーは★を先に数える', async () => (await page.locator('.pane.focus').getAttribute('data-id')) === (await paneId(3)));
    await (await star(3)).click();
    await until('もう一度押すと戻る', async () => (await page.locator('.pinned').count()) === 0);
    await (await row(page, 0)).hover(); await (await star(0)).click(); // 開き直しても残ることを、あとで確かめる
    await (await row(page, 1)).click();

    await page.locator('.pane').nth(1).locator('button', { hasText: '閉じる' }).click();
    await until('接続先のペインを閉じる', async () => (await page.locator('.pane').count()) === 3);
    assert.match(tm('ls'), /sample-issue-245/); console.log('ok 閉じてもtmuxは残る');

    // 終了する: 確認してから、接続先のセッションごと終わらせる。キャンセルすれば何も起きない
    const gone = `toban-e2e-end-${process.pid}`;
    tm('new-session', '-d', '-s', gone, '-c', proj, `${bin}/claude`);
    await refreshHosts(page);
    await page.locator(`#session-list button[data-tmux="${gone}"]`).click();
    await until('終了するセッションを開く', async () => (await page.locator('.pane').count()) === 4);
    const endBtn = page.locator('.pane').nth(3).locator('button', { hasText: '終了する' });
    await endBtn.click(); await page.click('#dlg-confirm button[value=no]');
    assert.ok(tm('ls').includes(gone)); assert.equal(await page.locator('.pane').count(), 4);
    await endBtn.click(); await page.click('#c-yes');
    await until('終了するとペインが消える', async () => (await page.locator('.pane').count()) === 3);
    await until('接続先のセッションも終わる', async () => !tm('ls').includes(gone));

    await add(page, { agent: 'custom', command: 'no-such-cmd' });
    await until('見つからないコマンドの案内', async () => /見つかりません/.test(await page.locator('.pane').nth(3).locator('.over').innerText()));
    await page.locator('.pane').nth(3).locator('button', { hasText: '閉じる' }).click();

    // 接続先で起動に失敗したら、理由が残り、Enter で閉じる（tmux ごと消えると理由が分からない）
    await add(page, { place: target, dir: '~', agent: 'custom', command: 'no-such-cmd' });
    await until('接続先でも見つからない理由が残る', async () => /コマンドが見つかりません[\s\S]*Enter キーを押すと閉じます/.test(await text(page, 3)));
    await page.locator('.pane').nth(3).locator('.xterm').click(); await page.keyboard.press('Enter');
    await until('Enter で接続先のセッションが終わる', async () => (await status(page, 3)) === 'stopped');
    await page.locator('.pane').nth(3).locator('button', { hasText: '閉じる' }).click();
    // DeepSeek はホームでは動かさない（個人の設定が送られるため）
    await add(page, { agent: 'deepseek', dir: '' });
    assert.match(await page.locator('#new-error').innerText(), /ホームフォルダでは動かせません/); console.log('ok DeepSeek はホームで動かさない');
    await page.locator('input[value=claude] + span').click(); await page.keyboard.press('Escape');

    await page.click('#new'); await page.screenshot({ path: path.join(shots, '3-dialog.png') }); await page.keyboard.press('Escape');
    await sleep(400); await app.close();
    ({ app, page } = await open());
    await until('開き直すと3ペイン復元', async () => (await page.locator('.pane').count()) === 3);
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'settings.json')));
    assert.equal(saved.fontSize, 14); console.log('ok 旧名の設定を引き継ぐ');
    const sid = saved.panes[0].sessionId;
    assert.deepEqual(saved.stars, [saved.panes[0].id]);
    await until('開き直しても★が残る', async () => (await page.locator('.pinned button[data-pane]').getAttribute('data-pane')) === saved.panes[0].id);
    await (await row(page, 0)).click(); // 起動直後に前面へ出るのは一覧の先頭
    await until('同じ会話を再開', async () => (await text(page, 0)).replace(/\s/g, '').includes(`--resume${sid}`));
    await (await row(page, 1)).click(); // 裏のペインは隠れていて文字を読めない
    await until('遠隔はtmuxの続き', async () => /作業が終わりました/.test(await text(page, 1)));
    await (await row(page, 0)).click();
    await page.locator('.pane').nth(0).locator('button', { hasText: '終了する' }).click();
    await page.click('#c-yes');
    await until('確認してから終了する', async () => (await page.locator('.pane').count()) === 2);
    await until('終了すると★も外れる', async () => (await page.locator('.pinned').count()) === 0);

    // 新しく作る: 置き場の下にフォルダができて、そこで動く
    await add(page, { mode: 'new', name: 'tool-a', model: 'claude-opus-5-6', effort: 'high' });
    await until('新しく作ったフォルダで起動', async () => /ARGS:--session-id/.test(await text(page, 2)));
    await until('モデルとエフォートを付けて起動', async () => /--model claude-opus-5-6 --effort high/.test((await text(page, 2)).replace(/\s+/g, ' ')));
    assert.ok(fs.statSync(path.join(tmp, 'agent-work', 'tool-a')).isDirectory());
    assert.match(await page.locator('.pane').nth(2).locator('.where').innerText(), /agent-work.tool-a$/); console.log('ok 新規フォルダ');

    // リポジトリで作業: 本体はそのままに、worktree を作ってそこで動く
    makeRepo(path.join(tmp, 'agent-work', 'repos', 'my-repo'), 'someone/my-repo');
    await page.click('#new');
    await page.locator('input[value=claude] + span').click();
    assert.deepEqual([await page.inputValue('#f-model'), await page.inputValue('#f-effort')], ['claude-opus-5-6', 'high']); // 前回の指定を覚えている
    await page.selectOption('#f-model', ''); await page.selectOption('#f-effort', '');
    await page.selectOption('#f-place', 'local');
    await page.locator('input[value=repo] + span').click();
    const options = page.locator('#repo-list [role=option]');
    await until('リポジトリの一覧が出る', async () => (await options.count()) === 2);
    await page.fill('#f-repo', 'my');
    await until('打つと絞り込む', async () => (await options.count()) === 1);
    // 一覧の名前の一部になる owner/repo は、似た候補ではなく打ったとおりを選ぶ
    await page.fill('#f-repo', 'someone/my');
    await until('打ったままの行が選ばれる', async () => (await page.locator('#repo-list [aria-selected=true] .name').innerText()) === 'someone/my');
    assert.equal(await options.count(), 2);
    await page.fill('#f-repo', '');
    await page.keyboard.press('ArrowDown');
    assert.match(await page.locator('#repo-list [aria-selected=true]').innerText(), /someone\/my-repo[\s\S]*非公開/);
    await options.filter({ hasText: 'other-repo' }).click();
    await options.filter({ hasText: 'my-repo' }).click();
    assert.match(await page.locator('#f-where').innerText(), /my-repo-worktrees/);
    await page.screenshot({ path: path.join(shots, '4-dialog-repo.png') });
    await page.click('#dlg-new button[type=submit]');
    await until('worktree で起動', async () => /ARGS:--session-id/.test(await text(page, 3)));
    const wts = fs.readdirSync(path.join(tmp, 'agent-work', 'repos', 'my-repo-worktrees'));
    assert.equal(wts.length, 1); assert.match(wts[0], /^toban-[0-9a-f]{8}$/);
    assert.ok(fs.existsSync(path.join(tmp, 'agent-work', 'repos', 'my-repo-worktrees', wts[0], 'README.md')));
    assert.match(git('-C', path.join(tmp, 'agent-work', 'repos', 'my-repo'), 'status', '-sb'), /^## main/); console.log('ok 本体は main のまま');
    await until('リポジトリ名の見出しにまとまる', async () => (await page.locator('#session-list h2').allInnerTexts()).includes('my-repo'));

    // SSH 接続先でも同じ: ~/agent-work/<名前> と ~/apps/<repo>-worktrees/toban-…
    await add(page, { place: target, mode: 'new', name: remoteName, agent: 'custom', command: 'pwd; sleep 600' });
    await until('接続先で新規フォルダ', async () => (await text(page, 4)).includes(`${rhome}/agent-work/${remoteName}`));
    makeRepo(`${rhome}/apps/${remoteName}`, `someone/${remoteName}`);
    await page.click('#new');
    await page.selectOption('#f-place', target);
    await page.locator('input[value=repo] + span').click();
    await until('接続先の一覧は偽の gh のもの', async () => (await page.locator('#repo-list [role=option]', { hasText: 'other-repo' }).count()) === 1);
    await page.keyboard.press('Escape');
    await add(page, { place: target, mode: 'repo', repo: `someone/${remoteName}`, agent: 'custom', command: 'pwd; git status -sb; sleep 600' });
    await until('接続先で worktree', async () => new RegExp(`${rhome}/apps/${remoteName}-worktrees/toban-[0-9a-f]{8}## HEAD \\(no branch\\)`).test((await text(page, 5)).replace(/\n/g, '')));
    await page.screenshot({ path: path.join(shots, '5-new-modes.png') });

    // 接続先の履歴: tmux の設定にも状態にも触らずに読む。途中のキーは接続先へ送らない
    tm('new-session', '-d', '-s', 'sample-history', '-c', proj, `${bin}/claude`);
    await sleep(300); tm('send-keys', '-t', '=sample-history:', 'many', 'Enter');
    await refreshHosts(page);
    await page.locator('#session-list button[data-tmux="sample-history"]').click();
    await until('接続先の長い出力', async () => /row-300/.test(await text(page, 6)));
    await page.keyboard.press('Control+Shift+H');
    await page.keyboard.type('leak');
    await until('接続先の履歴を読み始める', async () => (await at()) === '末尾');
    const past = page.locator('.pane.focus .past .xterm-rows');
    await page.keyboard.press('g'); await page.keyboard.press('g');
    await until('接続先でも gg で先頭へ', async () => /ARGS:/.test(await past.innerText()) && (await at()) === '先頭');
    await page.screenshot({ path: path.join(shots, '5b-reader-ssh.png') });
    await page.keyboard.press('Control+F'); await until('接続先でも1画面下へ', async () => (await first(6)) > 10);
    assert.equal(tm('display-message', '-p', '-t', '=sample-history:', '#{pane_in_mode}').trim(), '0');
    await page.keyboard.press('Escape');
    await until('接続先でも戻る', async () => (await page.locator('.reader, .past').count()) === 0);
    await page.keyboard.type('back'); await page.keyboard.press('Enter');
    await until('接続先でも戻ると入力できる', async () => /GOT:back/.test(await text(page, 6)));
    // 一覧から開いた画面は種類が「ターミナル」なので、作業した形跡から AI と見分けて Ctrl+D を止める
    await page.keyboard.type('go'); await page.keyboard.press('Enter');
    await until('接続先で作業中になる', async () => (await status(page, 6)) === 'busy');
    await until('接続先の作業が終わる', async () => /作業が終わりました/.test(await text(page, 6)));
    await page.keyboard.press('Control+D'); await page.keyboard.press('Control+D');
    await page.keyboard.type('alive'); await page.keyboard.press('Enter');
    await until('接続先でも Ctrl+D で終了しない', async () => /GOT:alive/.test(await text(page, 6)));
    // 色付きの長い履歴（1MiB超）も読める。別の画面へ行って戻っても、キーは送られない
    await page.keyboard.type('big'); await page.keyboard.press('Enter');
    await until('色付きの長い出力', async () => /BIG-END/.test(await text(page, 6)));
    assert.ok(execFileSync('tmux', ['capture-pane', '-p', '-e', '-S', '-8000', '-t', '=sample-history:'], { maxBuffer: 32 << 20 }).length > 1 << 20);
    await page.keyboard.press('Control+Shift+H');
    await until('1MiBを超える履歴を読める', async () => (await at()) === '末尾');
    await (await row(page, 0)).click(); await until('別の画面へ', async () => (await page.locator('.pane.focus .reader').count()) === 0);
    const order = await page.locator('#session-list button[data-pane]').evaluateAll((l) => [...new Set(l.map((b) => b.dataset.pane))]);
    const me = await page.locator('.pane').nth(6).getAttribute('data-id');
    for (let i = 0; i < order.length && (await page.locator('.pane.focus').getAttribute('data-id')) !== me; i++) await page.keyboard.press('Control+Tab');
    assert.equal(await at(), '末尾'); console.log('ok 戻っても読んでいるまま');
    await page.keyboard.type('zzz'); await page.keyboard.press('Enter');
    // 「まとめて指示」は、読んでいる間も本文と Enter がそろって届く
    await page.keyboard.press('Control+Shift+B');
    for (const c of await page.locator('#cast-targets input').all()) await c.setChecked((await c.getAttribute('data-id')) === me, { force: true });
    await page.fill('#cast-text', 'cast-while-reading'); await page.keyboard.press('Control+Enter');
    await until('読んでいる間もまとめて指示は届く', async () => /GOT:cast-while-reading/.test(tm('capture-pane', '-p', '-t', '=sample-history:')));
    assert.doesNotMatch(tm('capture-pane', '-p', '-t', '=sample-history:'), /zzz/); console.log('ok 往復のあともキーは送られない');
    await page.keyboard.press('Control+Shift+B'); await page.keyboard.press('Control+Shift+H');
    tm('kill-session', '-t', '=sample-history');
    await until('履歴の確認用の画面が閉じる', async () => (await page.locator('.pane').count()) === 6);

    // IssueDeck のセッション: 端末に選択肢が無くても、会話ログで計画の答え待ちを知り、IssueDeck へ案内する
    const issueDir = path.join(tmp, 'issue-wt'); fs.mkdirSync(issueDir);
    git('init', '-q', issueDir); git('-C', issueDir, 'remote', 'add', 'origin', 'https://github.com/someone/sample.git');
    fs.mkdirSync(issueLog, { recursive: true });
    const log = path.join(issueLog, 's.jsonl');
    fs.writeFileSync(log, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: 'ExitPlanMode', input: { plan: '# Issue 246 の計画' } }] } }) + '\n');
    // 本文に番号付きの並びがあり、作業中の表示の経過秒が動き続ける画面
    tm('new-session', '-d', '-s', 'sample-issue-246', '-c', issueDir, `printf '1. 調べる\\n2. 直す\\n'; i=0; while [ $i -lt 600 ]; do i=$((i+1)); printf '\\r✻ Running PreToolUse hook… (%ds)' $i; sleep 1; done`);
    await refreshHosts(page);
    await page.locator('#session-list button[data-tmux="sample-issue-246"]').click();
    const ip = page.locator('.pane').nth(6);
    await until('IssueDeck のペイン名', async () => (await ip.locator('.title').innerText()) === '#246 sample');
    await until('リポジトリごとにまとまり、端末の名札が付く', async () => {
      const g = page.locator('#session-list .group', { has: page.locator('h2', { hasText: /^sample$/ }) });
      return (await g.locator('.num').allInnerTexts()).includes('#246') && (await g.locator('.name').allInnerTexts()).some((t) => t.includes('見本の見出し')) && (await g.locator('.dev').allInnerTexts()).includes('サブPC');
    });
    await until('会話ログで確認待ちになる', async () => (await status(page, 6)) === 'waiting', 20000);
    assert.match(await ip.locator('.card-body').innerText(), /Issue 246 の計画/);
    await sleep(1500);
    for (let i = 0; i < 20; i++) {
      assert.equal(await status(page, 6), 'waiting');
      assert.equal(await ip.locator('.card-body').count(), 1);
      await sleep(300);
    }
    console.log('ok 番号付きの並びと作業中の表示があっても確認待ちのまま');
    assert.equal(await ip.locator('.card-acts button').count(), 1); // 「IssueDeck で答える」だけ
    assert.match(await ip.locator('.card-acts .note').innerText(), /IssueDeck の返事を待っています/);
    console.log('ok 本文の番号の並びはボタンにしない');
    // 会話ログの取得が一度失敗しても、確認待ちは外れない
    const sshWrap = fs.readFileSync(path.join(bin, 'ssh'), 'utf8');
    fs.writeFileSync(path.join(bin, 'ssh'), '#!/bin/sh\nexit 255\n');
    for (let i = 0; i < 40; i++) { assert.equal(await status(page, 6), 'waiting'); await sleep(300); }
    fs.writeFileSync(path.join(bin, 'ssh'), sshWrap);
    console.log('ok 取得に失敗しても確認待ちのまま');
    await cardShot(page, 6, '6-issuedeck-card.png');

    // 「IssueDeck で答える」: 初回は IssueDeck の場所を聞き、左の枠に Issue を開く（Toban の画面に重ねた別の WebContents）
    await ip.locator('.card button', { hasText: 'IssueDeck で答える' }).click();
    await until('場所を聞かれる', () => page.locator('#dlg-deck').isVisible());
    await page.fill('#d-url', 'ftp://x'); await page.click('#dlg-deck button[type=submit]');
    assert.match(await page.locator('#deck-error').innerText(), /https/);
    await page.fill('#d-url', `http://127.0.0.1:${deckPort()}/`); await page.click('#dlg-deck button[type=submit]');
    await until('カードのリンクが変わる', async () => (await ip.locator('.card button', { hasText: 'IssueDeck で答える' }).getAttribute('title')) === `http://127.0.0.1:${deckPort()}/issues/someone/sample/246`);
    const deckView = () => app.evaluate(({ BrowserWindow }) => {
      const v = BrowserWindow.getAllWindows()[0].contentView.children[0];
      return v && { url: v.webContents.getURL(), bounds: v.getBounds(), visible: v.getVisible() };
    });
    await until('IssueDeck の Issue が開く', async () => (await deckView())?.url.endsWith('/issues/someone/sample/246'));
    await until('枠に重なる', async () => {
      const [d, r] = [await deckView(), await page.locator('#deck-body').boundingBox()];
      return d.visible && Math.abs(d.bounds.x - r.x) <= 1 && Math.abs(d.bounds.width - r.width) <= 1 && d.bounds.height > 300;
    });
    assert.match(await page.locator('#deck-url').innerText(), /\/issues\/someone\/sample\/246$/);
    const inDeck = (js) => app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.executeJavaScript(code, true), js);
    await until('枠のページの読み込み', async () => (await inDeck('document.readyState')) === 'complete');
    assert.equal(await inDeck('Notification.requestPermission()'), 'denied');
    assert.equal(await inDeck("navigator.permissions.query({ name: 'geolocation' }).then((s) => s.state)"), 'denied');
    console.log('ok 枠の権限要求は断る');
    await page.screenshot({ path: path.join(shots, '7-deck-app.png') });
    fs.writeFileSync(path.join(shots, '7-deck-view.png'), await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.capturePage()).toPNG().toString('base64')), 'base64');
    fs.writeFileSync(path.join(shots, '7-deck-bounds.json'), JSON.stringify((await deckView()).bounds));
    await page.click('#new');
    await until('ダイアログの間は隠れる', async () => !(await deckView()).visible);
    await page.keyboard.press('Escape');
    await until('閉じると戻る', async () => (await deckView()).visible);
    // IssueDeck を開いたまま一覧やキー操作で選ぶと、閉じてその画面が出る
    const deckClosed = async () => !(await deckView()).visible && await page.locator('#deck').isHidden();
    await (await row(page, 0)).click();
    await until('一覧で選ぶと IssueDeck が閉じる', async () => (await deckClosed()) && await page.locator('.pane').nth(0).isVisible());
    assert.equal(await page.locator('.pane:visible').count(), 1); console.log('ok 裏のペインは見えない');
    await page.keyboard.press('Control+Shift+D'); await until('開き直す', async () => (await deckView()).visible);
    await page.keyboard.press('Control+Shift+B');
    await until('まとめて指示で IssueDeck が閉じる', async () => (await deckClosed()) && await page.locator('#cast').isVisible());
    await page.keyboard.press('Control+Shift+B');
    await page.keyboard.press('Control+Shift+D'); await until('開き直す', async () => (await deckView()).visible);
    // 枠の中に焦点があっても、アプリ全体のショートカットは効く。閉じたら入力は端末に戻る
    const pressInDeck = (keyCode, modifiers) => app.evaluate(({ BrowserWindow }, ev) => {
      const wc = BrowserWindow.getAllWindows()[0].contentView.children[0].webContents;
      wc.focus(); for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, ...ev });
    }, { keyCode, modifiers });
    const appFocused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isFocused());
    await pressInDeck('9', ['control']); await sleep(300);
    assert.equal((await deckView()).visible, true); assert.equal(await appFocused(), false); console.log('ok 行き先の無い番号では、入力は枠に残る');
    await pressInDeck('D', ['control', 'shift']);
    await until('枠の中の Ctrl+Shift+D で閉じる', deckClosed);
    await until('入力が Toban に戻る', appFocused);
    await page.keyboard.type('from-deck'); await page.keyboard.press('Enter');
    await until('続けて打つと端末に届く', async () => /GOT:from-deck/.test(await text(page, 0)));
    await page.keyboard.press('Control+Shift+D'); await until('開き直す', async () => (await deckView()).visible);
    await page.click('#deck-close');
    await until('枠を閉じると消える', async () => !(await deckView()).visible && await page.locator('#deck').isHidden());
    fs.appendFileSync(log, JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'ok' }] } }) + '\n');
    await until('IssueDeck で答えると確認待ちが解ける', async () => (await status(page, 6)) !== 'waiting' && (await ip.locator('.card').count()) === 0, 20000);

    // PRを出し終えたセッションは「レビュー中」、PRの無いものは「指示待ち」。返事が要るものだけが「あなたの番」に並ぶ
    const prDir = path.join(tmp, 'pr-wt');
    git('init', '-q', '-b', 'issue-248', prDir); git('-C', prDir, 'remote', 'add', 'origin', 'https://github.com/someone/sample.git');
    const askDir = path.join(tmp, 'ask-wt');
    git('init', '-q', '-b', 'issue-249', askDir); git('-C', askDir, 'remote', 'add', 'origin', 'https://github.com/someone/sample.git');
    tm('new-session', '-d', '-s', 'sample-issue-248', '-c', prDir, 'echo done; sleep 600');
    tm('new-session', '-d', '-s', 'sample-issue-249', '-c', askDir, 'echo done; sleep 600');
    await refreshHosts(page);
    const rest = (n) => page.locator(`#session-list button[data-tmux="sample-issue-${n}"]`);
    await until('PRが開いていればレビュー中', async () => (await rest(248).getAttribute('data-s')) === 'review');
    await until('PRが無ければ指示待ち', async () => (await rest(249).getAttribute('data-s')) === 'ask');
    const todo = async () => (await page.locator('.todo .num').allInnerTexts()).join(' ');
    assert.match(await todo(), /#249/); assert.doesNotMatch(await todo(), /#248/); console.log('ok 「あなたの番」には指示待ちだけ');
    await page.screenshot({ path: path.join(shots, '7b-todo.png') });
    // アプリの外で終わったセッションの★は残さない（同じ名前の次のセッションに付かないように）
    await rest(249).hover(); await rest(249).locator('xpath=following-sibling::button').click();
    const savedStars = () => JSON.parse(fs.readFileSync(path.join(data, 'settings.json'))).stars;
    await until('開いていないセッションに★を付ける', async () => savedStars().some((k) => k.endsWith('|sample-issue-249')));
    for (const n of [248, 249]) tm('kill-session', '-t', `=sample-issue-${n}`);
    await refreshHosts(page);
    await until('終わると「あなたの番」から消える', async () => !/#249/.test(await todo()));
    await until('終わったセッションの★は外れる', async () => !savedStars().some((k) => k.endsWith('|sample-issue-249')));

    // 端末のリンク: 接続先の tmux 越しでも行き先が届き、押すと画像を表示して保存できる
    const art = path.join(tmp, 'art'); fs.mkdirSync(art);
    fs.copyFileSync(path.join(__dirname, '..', 'assets', 'icon.png'), path.join(art, 'a.png'));
    // 起動したフォルダとは別の場所へ cd していても、相対パスは今いる場所から数える
    tm('new-session', '-d', '-s', 'sample-issue-247', '-c', tmp, `cd art; printf '\\033]8;;file://anyhost${art}/a.png\\033\\\\OPEN-LINK\\033]8;;\\033\\\\\\nsee ./a.png\\nsee ./none.png\\n'; sleep 600`);
    await refreshHosts(page);
    await page.locator('#session-list button[data-tmux="sample-issue-247"]').click();
    const lp = page.locator('.pane.focus');
    const clickText = async (t) => {
      const line = lp.locator('.xterm-rows > div', { hasText: t });
      const box = await line.evaluate((el, s) => { const r = document.createRange(), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { const i = n.textContent.indexOf(s); if (i >= 0) { r.setStart(n, i); r.setEnd(n, i + s.length); const b = r.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; } } return null; }, t);
      await page.mouse.move(box.x - 2, box.y); await page.mouse.move(box.x, box.y); await sleep(300);
      await page.mouse.click(box.x, box.y);
    };
    const shownImage = () => page.locator('#file-img').evaluate((i) => !i.hidden && i.naturalWidth > 0);
    await until('リンクの行が出る', async () => /OPEN-LINK/.test(await lp.locator('.xterm-rows').innerText()));
    await clickText('OPEN-LINK');
    await until('接続先の画像が表示される', shownImage);
    await page.screenshot({ path: path.join(shots, '8-file.png') });
    const saveTo = path.join(tmp, 'saved.png');
    await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, saveTo);
    await page.click('#file-save');
    await until('保存できる', async () => fs.readFileSync(saveTo).equals(fs.readFileSync(path.join(art, 'a.png'))));
    await page.click('#dlg-file [data-close]');
    await clickText('./a.png');
    await until('パスの文字も押せる', shownImage);
    await page.click('#dlg-file [data-close]');
    await clickText('./none.png');
    await until('無いファイルは理由を出す', async () => /見つかりません/.test(await page.locator('#file-msg').innerText()));
    await page.click('#dlg-file [data-close]');
    tm('kill-session', '-t', '=sample-issue-247');
    await until('終わった画面は閉じる', async () => (await page.locator('.pane').count()) === 7);

    // 自動で閉じる: このPCは正常に終了したら閉じる
    const count = () => page.locator('.pane').count();
    await (await row(page, 2)).click(); // tool-a（このPCの claude）
    await page.locator('.pane').nth(2).locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('exit'); await page.keyboard.press('Enter');
    await until('このPCのエージェントが終了すると閉じる', async () => (await count()) === 6);
    // 接続先: 切り離しただけなら残り、セッションが終わると閉じる
    const auto = `toban-e2e-auto-${process.pid}`;
    const openAuto = async () => {
      tm('new-session', '-d', '-s', auto, '-c', proj, `${bin}/claude`);
      await refreshHosts(page);
      await page.locator(`#session-list button[data-tmux="${auto}"]`).click();
      await until('接続先のセッションを開く', async () => (await count()) === 7 && /ARGS/.test(await text(page, 6)));
    };
    await openAuto();
    tm('detach-client', '-s', auto);
    await until('切り離しただけなら停止で残る', async () => (await status(page, 6)) === 'stopped');
    await sleep(2000); assert.equal(await count(), 7);
    await page.locator('.pane').nth(6).locator('button', { hasText: '再接続' }).click();
    await until('つなぎ直せる', async () => (await status(page, 6)) !== 'stopped' && /ARGS/.test(await text(page, 6)));
    tm('kill-session', '-t', `=${auto}`);
    await until('接続先のセッションが終わると閉じる', async () => (await count()) === 6);
    // アプリで作った画面も、一覧で確かめたあとに終われば閉じる
    const made = () => JSON.parse(fs.readFileSync(path.join(data, 'settings.json'))).panes.find((p) => p.place === 'ssh' && p.agent === 'custom' && !p.prep);
    await until('作ったセッションを一覧で確かめる', async () => made().seen === true, 45000);
    const madeName = made().tmux;
    // 閉じている間に終わったセッションは、開き直すと作り直さずに閉じる
    await openAuto();
    await sleep(400); await app.close();
    tm('kill-session', '-t', `=${auto}`); tm('kill-session', '-t', `=${madeName}`);
    ({ app, page } = await open());
    await until('閉じている間に終わった画面は消える', async () => (await count()) === 5, 30000);
    assert.doesNotMatch(tm('ls'), new RegExp(`${madeName}|${auto}`)); console.log('ok 終わったエージェントは立ち上がり直さない');

    // 別の端末へ移す: 接続先の会話と作業フォルダを、このPCで続きから開く。元は止まる
    const url = `https://github.com/someone/${remoteName}.git`, bare = `${rhome}/apps/${remoteName}-origin.git`;
    fs.writeFileSync(path.join(tmp, '.gitconfig'), `[url "${bare}"]\ninsteadOf = ${url}\n`);
    const from = path.join(tmp, 'move-src'), base = path.join(tmp, 'agent-work', 'repos', remoteName);
    git('clone', '-q', bare, from); git('-C', from, 'remote', 'set-url', 'origin', url); git('-C', from, 'checkout', '-q', '-b', 'topic');
    fs.writeFileSync(path.join(from, 'README.md'), 'edited\n'); fs.writeFileSync(path.join(from, 'new.txt'), 'new\n');
    fs.mkdirSync(moveLog, { recursive: true }); fs.writeFileSync(path.join(moveLog, `${moveId}.jsonl`), '{}\n');
    tm('new-session', '-d', '-s', moveName, '-c', from, `${bin}/claude`);
    fs.mkdirSync(path.dirname(moveRecord), { recursive: true });
    fs.writeFileSync(moveRecord, JSON.stringify({ pid: Number(tm('list-panes', '-t', `=${moveName}:`, '-F', '#{pane_pid}')), sessionId: moveId, cwd: from, kind: 'interactive', status: 'idle', tmux: `${moveName}:@1.%1` }));
    await refreshHosts(page);
    await page.locator(`#session-list button[data-tmux="${moveName}"]`).click();
    const mp = page.locator('.pane.focus');
    await until('移すセッションを開く', async () => /ARGS/.test(await mp.locator('.xterm-rows').innerText()) && (await mp.getAttribute('data-s')) === 'idle');
    await mp.locator('button.move').click();
    await until('移るものが出る', async () => /ブランチ topic[\s\S]*コミットしていない変更 2件/.test(await page.locator('#move-info').innerText()));
    await page.screenshot({ path: path.join(shots, '9-move.png') });
    await page.click('#move-go');
    await until('このPCで続きから開く', async () => (await mp.locator('.xterm-rows').innerText()).replace(/\s/g, '').includes(`ARGS:--resume${moveId}`), 30000);
    assert.equal(await count(), 6); assert.ok(!tm('ls').includes(moveName)); console.log('ok 元のセッションは止まり、画面は置き換わる');
    const moved = path.join(`${base}-worktrees`, fs.readdirSync(`${base}-worktrees`)[0]);
    assert.equal(fs.readFileSync(path.join(moved, 'README.md'), 'utf8'), 'edited\n'); assert.match(git('-C', moved, 'status', '-sb'), /^## topic\n M README\.md\n\?\? new\.txt/);
    assert.ok(fs.existsSync(path.join(tmp, '.claude', 'projects', moved.replace(/[^A-Za-z0-9]/g, '-'), `${moveId}.jsonl`))); console.log('ok 作業フォルダと会話が移る');
  } catch (e) { await page.screenshot({ path: path.join(shots, 'fail.png') }).catch(() => {}); console.error(e); process.exitCode = 1; }
  finally {
    await app.close().catch(() => {}); sshd.kill(); deckServer.close();
    for (const s of tm('ls', '-F', '#{session_name}').trim().split('\n')) if (/^(sample-issue-24[5-9]|toban-custom-|toban-e2e-move-)/.test(s)) tm('kill-session', '-t', `=${s}`);
    fs.rmSync(issueLog, { recursive: true, force: true });
    fs.rmSync(moveLog, { recursive: true, force: true }); fs.rmSync(moveRecord, { force: true });
    for (const f of pastedFiles()) if (!pastedBefore.has(f)) fs.rmSync(path.join(pasted, f), { force: true });
    for (const d of [`${rhome}/agent-work/${remoteName}`, ...['', '-origin.git', '-worktrees'].map((x) => `${rhome}/apps/${remoteName}${x}`)]) fs.rmSync(d, { recursive: true, force: true });
    for (const d of ['apps', 'agent-work']) try { fs.rmdirSync(path.join(rhome, d)); } catch { /* 元からあるか、中身がある */ }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
