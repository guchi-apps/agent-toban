'use strict';
// Windows で、実際のインストーラを使って「入れる → 使う → 更新する」を確かめる（CI用。自分のPCでは実行しない）
//   dist/       今回の版のインストーラ
//   dist-next/  更新先に見立てた、版番号だけ大きいインストーラ
const { _electron } = require('playwright');
const { spawnSync, execFileSync } = require('node:child_process');
const assert = require('node:assert'), fs = require('node:fs'), http = require('node:http'), os = require('node:os'), path = require('node:path');
if (process.platform !== 'win32' || !process.env.CI) { console.error('WindowsのCI専用です（既存のAgent Pitを上書きするため）'); process.exit(1); }

const root = path.join(__dirname, '..'), programs = path.join(process.env.LOCALAPPDATA, 'Programs');
const home = path.join(programs, 'agent-toban'), exe = path.join(home, 'Agent Pit.exe');
const oldExe = path.join(home, 'Agent Toban.exe'); // 改名前の版
const startMenu = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'toban-')), bin = path.join(tmp, 'bin'), proj = path.join(tmp, 'my app');
const shots = path.join(root, 'shots');
for (const d of [bin, proj, shots]) fs.mkdirSync(d, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, f, ms = 30000) => { const t = Date.now(); let last; for (;;) { try { if (await f()) { console.log('ok', what); return; } } catch (e) { last = e; } if (Date.now() - t > ms) throw new Error(`時間切れ: ${what} ${last ? last.message : ''}`); await sleep(250); } };
const installed = () => JSON.parse(fs.readFileSync(path.join(home, 'resources', 'app', 'package.json'), 'utf8')).version;
const running = () => execFileSync('tasklist', ['/FI', 'IMAGENAME eq Agent Pit.exe', '/NH']).toString().includes('Agent Pit.exe');

// 偽の claude。npm で入れたときと同じ .cmd 形式
fs.writeFileSync(path.join(bin, 'fake.js'), `
console.log('ARGS:' + process.argv.slice(2).join(' ')); console.log('CWD:' + process.cwd());
const rl = require('readline').createInterface({ input: process.stdin });
rl.on('line', (l) => { if (l.includes('ask')) console.log('Do you want to proceed?\\n❯ 1. Yes'); else console.log('GOT:' + l); });
`);
fs.writeFileSync(path.join(bin, 'claude.cmd'), `@echo off\r\n"${process.execPath}" "${path.join(bin, 'fake.js')}" %*\r\n`);

const open = async (executablePath = exe) => {
  const app = await _electron.launch({ executablePath, env: { ...process.env, PATH: `${bin};${process.env.PATH}`, AGENT_TOBAN_NO_CONFIRM: '1' }, timeout: 60000 });
  app.process().stderr.on('data', (d) => process.stderr.write(d));
  const page = await app.firstWindow();
  page.on('pageerror', (e) => { console.error('PAGEERROR', e); process.exitCode = 1; });
  await page.waitForSelector('#ver-name:not(:empty)', { state: 'attached' });
  return { app, page };
};
const text = (page, i) => page.locator('.pane').nth(i).locator('.xterm-rows').innerText();
const flat = async (page, i) => (await text(page, i)).replace(/\s/g, '');
const status = (page, i) => page.locator('.pane').nth(i).getAttribute('data-s');
const add = async (page, agent, _title, command) => {
  await page.click('#new'); await page.locator(`input[value=${agent}] + span`).click();
  await page.locator('input[value=dir] + span').click();
  if (command) await page.fill('#f-command', command);
  await page.fill('#f-dir', proj);
  await page.click('#dlg-new button[type=submit]');
};

// 更新を確認して、準備ができたら「再起動して更新」を押す
const updateTo = async (page, version, ready) => {
  await page.click('#settings'); await page.click('#ver-check', { timeout: 5000 }).catch(() => {}); // 起動10秒後の自動確認が先に走っていれば不要
  await page.click('#dlg-settings [data-close]');
  await until(`${version} への更新の準備ができる`, async () => (await page.locator('#update').innerText()).includes(version) && page.locator('#update').isVisible(), 120000);
  await ready?.();
  await page.click('#update');
  // 動いているエージェントが無ければ確認は出ず、そのままアプリが閉じる
  if (await page.locator('#dlg-confirm').isVisible().catch(() => false)) await page.click('#c-yes');
};

(async () => {
  const setup = (d) => path.join(root, d, fs.readdirSync(path.join(root, d)).find((f) => /^Agent-(Pit|Toban)-Setup-.*\.exe$/.test(f)));
  const next = JSON.parse(fs.readFileSync(path.join(root, 'dist-next', 'version.json'), 'utf8')).version;
  // zip で配っていた版が残っている状態から始める
  for (const [d, e] of [['AgentToban', 'AgentToban.exe'], ['AgentDeck', 'AgentDeck.exe']]) { fs.mkdirSync(path.join(programs, d), { recursive: true }); fs.writeFileSync(path.join(programs, d, e), 'x'); }
  const oldConf = path.join(process.env.APPDATA, 'Agent Deck'); fs.mkdirSync(oldConf, { recursive: true });
  fs.writeFileSync(path.join(oldConf, 'deck.json'), JSON.stringify({ hosts: [], fontSize: 14 }));

  // 改名前の版を入れて一度使い（設定が保存される）、その上に今回の版を入れる
  assert.equal(spawnSync(setup('dist-old'), ['/S']).status, 0);
  await until('改名前の版が入る', () => fs.existsSync(oldExe));
  const conf = path.join(process.env.APPDATA, 'Agent Toban', 'settings.json');
  const before = await open(oldExe);
  // 設定は画面で何かを操作したときに保存される（起動しただけでは作られない）。ペインを開いて閉じ、空の状態で保存させる
  await add(before.page, 'custom', '失敗', 'no-such-cmd');
  await until('改名前の版が設定を保存する', () => fs.existsSync(conf));
  await before.page.locator('.pane').nth(0).locator('button', { hasText: '閉じる' }).click();
  await until('改名前の版でペインを閉じる', async () => (await before.page.locator('.pane').count()) === 0);
  await sleep(1000); // 閉じた状態の保存（200ms 遅らせている）を待つ
  await before.app.close();

  // 更新の取得先を手元のサーバーに差し替える。最初は今回の版、次の更新では版番号だけ大きい版を配る
  let feed = 'dist';
  const useLocalFeed = () => fs.writeFileSync(path.join(home, 'resources', 'app-update.yml'), 'provider: generic\nurl: http://127.0.0.1:8099/\nupdaterCacheDirName: agent-toban-updater\n');
  const server = http.createServer((q, r) => {
    const f = path.join(root, feed, path.basename(decodeURIComponent(new URL(q.url, 'http://x').pathname)));
    if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
    const size = fs.statSync(f).size, m = /^bytes=(\d+)-(\d+)?$/.exec(q.headers.range || '');
    if (m) { const s = +m[1], e = m[2] ? +m[2] : size - 1; r.writeHead(206, { 'content-range': `bytes ${s}-${e}/${size}`, 'content-length': e - s + 1 }); return fs.createReadStream(f, { start: s, end: e }).pipe(r); }
    r.writeHead(200, { 'content-length': size }); fs.createReadStream(f).pipe(r);
  }).listen(8099, '127.0.0.1');

  // 改名前の版の「再起動して更新」で、今回の版へ上げる（利用者の手元で起きる経路）
  const current = require('../package.json').version;
  useLocalFeed();
  const old = await open(oldExe);
  await updateTo(old.page, current);
  await until('改名前の版からアプリ内で更新できる', () => fs.existsSync(exe) && !fs.existsSync(oldExe) && installed() === current, 120000);
  await until('改名後の版が自動で開く', () => running(), 60000);
  await sleep(3000);
  spawnSync('taskkill', ['/F', '/T', '/IM', 'Agent Pit.exe']);
  await until('終了を待つ', () => !running());
  await until('ショートカットが新しい名前だけになる', () => fs.existsSync(path.join(startMenu, 'Agent Pit.lnk')) && !fs.existsSync(path.join(startMenu, 'Agent Toban.lnk')));
  await until('zip版の本体が片付く', () => !fs.existsSync(path.join(programs, 'AgentToban')) && !fs.existsSync(path.join(programs, 'AgentDeck')));

  feed = 'dist-next';
  useLocalFeed();
  let { app, page } = await open();
  try {
    await add(page, 'claude', 'Claude');
    await until('claude.cmd を作業フォルダで起動', async () => /ARGS:--session-id/.test(await flat(page, 0)) && (await flat(page, 0)).includes('myapp'));
    await page.keyboard.type('hello'); await page.keyboard.press('Enter');
    await until('入力が届く', async () => /GOT:hello/.test(await text(page, 0)));
    await page.keyboard.type('ask'); await page.keyboard.press('Enter');
    await until('確認待ちになる', async () => (await status(page, 0)) === 'waiting');
    await add(page, 'shell', 'PowerShell');
    await until('PowerShellが開く', async () => /PSC:.*>/.test(await flat(page, 1)));
    await page.keyboard.type('echo ("ni" + "hao")'); await page.keyboard.press('Enter');
    await until('PowerShellで実行できる', async () => /nihao/.test(await text(page, 1)));
    await add(page, 'custom', '失敗', 'no-such-cmd');
    await until('見つからないコマンドの案内', async () => /見つかりません/.test(await page.locator('.pane').nth(2).locator('.over').innerText()));
    await page.locator('.pane').nth(2).locator('button', { hasText: '閉じる' }).click();
    await until('ペインを閉じる', async () => (await page.locator('.pane').count()) === 2);

    // 確認のダイアログは、このPCのエージェントが動いているので出る
    await updateTo(page, next, async () => { await page.screenshot({ path: path.join(shots, 'windows.png') }); });
    await until('更新が入る', () => installed() === next, 120000);
    await until('更新後に自動で開き直す', () => running(), 60000);
    await sleep(3000);
    spawnSync('taskkill', ['/F', '/T', '/IM', 'Agent Pit.exe']);
    await until('終了を待つ', () => !running());

    ({ app, page } = await open());
    await until('新しい版が表示される', async () => (await page.locator('#ver-name').innerText()).endsWith(next));
    await until('開いていたペインが戻る', async () => (await page.locator('.pane').count()) === 2);
    const saved = JSON.parse(fs.readFileSync(conf, 'utf8'));
    assert.equal(saved.fontSize, 14); console.log('ok 旧名の設定を引き継ぐ');
    assert.ok(!fs.existsSync(path.join(process.env.APPDATA, 'Agent Pit'))); console.log('ok 保存先が分かれない');
    await until('同じ会話を再開', async () => (await flat(page, 0)).includes(`--resume${saved.panes[0].sessionId}`));
  } catch (e) {
    console.error(e); process.exitCode = 1;
    await page.screenshot({ path: path.join(shots, 'fail.png') }).catch(() => {});
    console.error(await page.locator('body').innerText().catch(() => ''));
  } finally {
    await Promise.race([app.close().catch(() => {}), sleep(5000)]);
    spawnSync('taskkill', ['/F', '/T', '/IM', 'Agent Pit.exe']); server.close();
  }
  process.exit();
})().catch((e) => { console.error(e); process.exit(1); });
