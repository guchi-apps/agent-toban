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
echo "ARGS:$*"; echo "Claude Code (テスト用)"
while true; do printf '❯ '; IFS= read -r l || exit; case "$l" in
 *go*) echo "✻ Pondering… (3s · ↓ 1.2k tokens)"; sleep 3; clear; echo "● 作業が終わりました";;
 *ask*) echo "Do you want to proceed?"; echo "❯ 1. Yes"; read -r _; clear;;
 *exit*) exit 0;; *) echo "GOT:$l";; esac; done
`, { mode: 0o755 });
fs.writeFileSync(path.join(tmp, '.bash_profile'), `export PATH="${bin}:$PATH"\n`);
// 専用の sshd と、それを使うための ssh ラッパー
const port = 22022;
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(tmp, 'k')]);
execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', path.join(tmp, 'hk')]);
fs.copyFileSync(path.join(tmp, 'k.pub'), path.join(tmp, 'ak'));
if (process.getuid() === 0) fs.mkdirSync('/run/sshd', { recursive: true });
const target = `${os.userInfo().username}@127.0.0.1`;
const sshd = spawn('/usr/sbin/sshd', ['-D', '-f', '/dev/null', '-p', port, '-h', path.join(tmp, 'hk'), '-o', `AuthorizedKeysFile=${tmp}/ak`, '-o', 'StrictModes=no', '-o', 'ListenAddress=127.0.0.1', '-o', 'PidFile=none'], { stdio: 'ignore' });
fs.writeFileSync(path.join(bin, 'ssh'), `#!/bin/sh\nexec /usr/bin/ssh -p ${port} -i ${tmp}/k -o UserKnownHostsFile=${tmp}/kh "$@"\n`, { mode: 0o755 });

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
const add = async (page, { agent = 'claude', place, dir, title, command }) => {
  await page.click('#new');
  await page.locator(`input[value=${agent}] + span`).click();
  if (place) await page.selectOption('#f-place', place);
  if (command) await page.fill('#f-command', command);
  await page.fill('#f-dir', dir || ''); if (title) await page.fill('#f-title', title);
  await page.click('#dlg-new button[type=submit]');
};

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

    await page.click('#add-host'); await page.fill('#h-name', 'サブPC'); await page.fill('#h-target', target); await page.click('#dlg-host button[type=submit]');
    const remoteBtn = page.locator('#hosts .list button', { hasText: 'sample-issue-245' });
    await until('接続先の既存セッションが確認待ちとして出る', async () => (await remoteBtn.getAttribute('data-s')) === 'waiting');
    await remoteBtn.click();
    await until('既存セッションを開き、確認待ちになる', async () => (await status(page, 1)) === 'waiting');

    await add(page, { place: target, dir: '~', agent: 'custom', command: `${bin}/claude --x 'a b'`, title: '遠隔の新規' });
    await until('接続先で新規起動', async () => /ARGS:--x a b/.test(await text(page, 2)));

    await add(page, { dir: proj, title: '2つ目' });
    await until('4ペイン目', async () => /ARGS/.test(await text(page, 3)));
    await page.click('#cast-toggle');
    await page.locator('#cast-targets label', { hasText: 'sample' }).locator('input').uncheck();
    await page.fill('#cast-text', 'go'); await page.keyboard.press('Control+Enter');
    await until('まとめて指示→作業中', async () => (await status(page, 0)) === 'busy' && (await status(page, 2)) === 'busy' && (await status(page, 3)) === 'busy');
    assert.equal(await status(page, 1), 'waiting');
    await page.screenshot({ path: path.join(shots, '2-grid.png') });
    await until('終わると完了になる', async () => (await status(page, 0)) === 'done');
    await page.click('#cast-toggle');

    await page.keyboard.press('Control+2'); await page.keyboard.press('Control+Shift+M');
    await until('拡大', async () => (await page.locator('.pane:visible').count()) === 1);
    await page.keyboard.press('Control+Shift+M');
    await until('戻す', async () => (await page.locator('.pane:visible').count()) === 4);

    await page.locator('.pane').nth(1).locator('button', { hasText: '閉じる' }).click();
    await until('接続先のペインを閉じる', async () => (await page.locator('.pane').count()) === 3);
    assert.match(tm('ls'), /sample-issue-245/); console.log('ok 閉じてもtmuxは残る');

    await add(page, { agent: 'custom', command: 'no-such-cmd', title: '失敗' });
    await until('見つからないコマンドの案内', async () => /見つかりません/.test(await page.locator('.pane').nth(3).locator('.over').innerText()));
    await page.locator('.pane').nth(3).locator('button', { hasText: '閉じる' }).click();

    await page.click('#new'); await page.screenshot({ path: path.join(shots, '3-dialog.png') }); await page.keyboard.press('Escape');
    await sleep(400); await app.close();
    ({ app, page } = await open());
    await until('開き直すと3ペイン復元', async () => (await page.locator('.pane').count()) === 3);
    const saved = JSON.parse(fs.readFileSync(path.join(data, 'settings.json')));
    assert.equal(saved.fontSize, 14); console.log('ok 旧名の設定を引き継ぐ');
    const sid = saved.panes[0].sessionId;
    await until('同じ会話を再開', async () => (await text(page, 0)).replace(/\s/g, '').includes(`--resume${sid}`));
    await until('遠隔はtmuxの続き', async () => /作業が終わりました/.test(await text(page, 1)));
    await page.locator('.pane').nth(0).locator('button', { hasText: '閉じる' }).click();
    await page.click('#c-yes');
    await until('確認してから閉じる', async () => (await page.locator('.pane').count()) === 2);
  } catch (e) { await page.screenshot({ path: path.join(shots, 'fail.png') }).catch(() => {}); console.error(e); process.exitCode = 1; }
  finally {
    await app.close().catch(() => {}); sshd.kill();
    for (const s of tm('ls', '-F', '#{session_name}').trim().split('\n')) if (/^(sample-issue-245|toban-custom-)/.test(s)) tm('kill-session', '-t', `=${s}`);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();
