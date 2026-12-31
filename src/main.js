'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, dialog, shell, Notification, Menu, clipboard } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pty = require('node-pty');
const { AGENTS } = require('./agents');
const { historyScript, parseHistory, FIXED_BRANCHES, prArgs, parsePrRow, choosePr, prScript, parsePrs, buildLaunch, localEnv, githubRepo, localPrep, sshError, sshArgs, parseSessions, LIST_SCRIPT, pendingFromTranscript, transcriptScript, TRANSCRIPT_BYTES, UUID_RE, parseRepos, REPO_LIST_ARGS, REPO_LIST_SCRIPT, checkOrigin, pasteName, remoteSaveCommand, quotePath, PASTE_PREFIX, PASTE_MAX_BYTES, PASTE_KEEP_DAYS, endSessionScript, issueTitleScript, limiter, remoteReadCommand, FILE_MAX_BYTES, transcriptModel } = require('./spec');
const { fileTarget } = require('./links');
const { createUpdater } = require('./updater');
const { appKey } = require('./reader');
const { createResizer } = require('./resize');
const { localPlace, sshPlace, check, move } = require('./move');

// 旧名（Agent Toban）のころから使っているPCは、設定とログインの保存先をそのまま使う
const oldData = path.join(app.getPath('appData'), 'Agent Toban');
if (process.env.AGENT_TOBAN_DATA) app.setPath('userData', process.env.AGENT_TOBAN_DATA);
else if (fs.existsSync(oldData)) app.setPath('userData', oldData);
if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId(app.isPackaged ? 'com.gucchii.agenttoban' : process.execPath); // インストーラが作るショートカットのIDと揃える（通知に必要）
Menu.setApplicationMenu(null);

const storeFile = () => path.join(app.getPath('userData'), 'settings.json');
const legacyFile = () => path.join(app.getPath('appData'), 'Agent Deck', 'deck.json'); // 旧名のころの設定
const ptys = new Map(); // id -> { proc, local, resize }
const preparing = new Map(); // 作業フォルダを準備中のペイン -> 準備中に閉じられたか
const workRoot = () => path.join(os.homedir(), 'agent-work'); // 新しく作るフォルダ・リポジトリの置き場
let win = null;
let updating = false; // 更新のための終了では確認を出さない（画面側で確認済み）

function loadStore() {
  try { return JSON.parse(fs.readFileSync(storeFile(), 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') { try { return JSON.parse(fs.readFileSync(legacyFile(), 'utf8')); } catch { return null; } }
    // 壊れた設定は上書きで失わないよう退避する
    try { fs.renameSync(storeFile(), storeFile() + '.broken'); } catch { /* 退避できなければ初期値で続行 */ }
    return null;
  }
}
function saveStore(data) {
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  const tmp = storeFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, storeFile());
}

const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); };

function sshPath() {
  const p = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe');
  return process.platform === 'win32' ? (fs.existsSync(p) ? p : 'ssh.exe') : 'ssh';
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 920, minWidth: 720, minHeight: 480, show: false,
    backgroundColor: '#1b282e', title: 'Agent Pit',
    icon: path.join(__dirname, '..', 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('focus', () => win.flashFrame(false));
  win.on('close', (e) => {
    const n = [...ptys.values()].filter((p) => p.local).length;
    if (!n || updating || process.env.AGENT_TOBAN_NO_CONFIRM) return;
    const r = dialog.showMessageBoxSync(win, {
      type: 'question', buttons: ['終了する', 'キャンセル'], defaultId: 1, cancelId: 1, title: 'Agent Pit',
      message: `このPCで動いているエージェントが ${n} 件あります。終了しますか？`,
      detail: 'このPCのエージェントは作業中でも止まります。SSH接続先のエージェントは動き続けます。',
    });
    if (r !== 0) e.preventDefault();
  });
  win.on('closed', () => {
    win = null; deck = null;
    for (const { proc } of ptys.values()) { try { proc.kill(); } catch { /* 既に終了済み */ } }
    ptys.clear();
  });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
let updater;
app.whenReady().then(() => { createWindow(); updater = createUpdater(send); });
app.on('window-all-closed', () => app.quit());

ipcMain.handle('store:load', () => ({ data: loadStore(), home: os.homedir(), version: app.getVersion(), update: updater.status(), workRoot: workRoot(), sep: path.sep }));
ipcMain.handle('store:save', (_e, data) => saveStore(data));

const git = (args) => new Promise((resolve, reject) => {
  execFile('git', args, { timeout: 10 * 60000, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
    if (!err) return resolve(stdout);
    if (err.code === 'ENOENT') return reject(new Error('git が見つかりません。Git for Windows をインストールしてください。'));
    reject(new Error(`git ${args[0] === '-C' ? args[2] : args[0]} に失敗しました:\n${sshError(stderr) || err.message}`));
  });
});

// 作業フォルダの準備（初回だけ。フォルダがあれば何もしない）
async function prepare(id, pane) {
  if (!pane.prep || fs.existsSync(pane.dir)) return;
  const root = workRoot();
  if (path.relative(root, pane.dir).startsWith('..') || path.isAbsolute(path.relative(root, pane.dir))) throw new Error(`作業フォルダが置き場（${root}）の外です: ${pane.dir}`);
  if (pane.prep === 'worktree') send('pty:data', id, 'リポジトリを準備しています…\r\n');
  for (const s of localPrep(pane)) {
    if (s.mkdir) { fs.mkdirSync(s.mkdir, { recursive: true }); continue; }
    if (s.unlessExists && fs.existsSync(path.join(s.git[2], s.unlessExists))) continue;
    if (s.originMustBe) { checkOrigin(await git(s.git).catch(() => ''), s.originMustBe, s.git[1]); continue; }
    try { await git(s.git); } catch (e) { if (!s.optional) throw e; }
  }
}

ipcMain.handle('pty:start', async (_e, id, pane, { cols, rows, resume }) => {
  if (ptys.has(id) || preparing.has(id)) throw new Error('このペインは既に起動しています。');
  const local = pane.place !== 'ssh';
  const { file, args } = buildLaunch(pane, { resume });
  if (local) {
    preparing.set(id, false);
    let closed;
    try { await prepare(id, pane); } finally { closed = preparing.get(id); preparing.delete(id); }
    if (closed) return; // 準備中に閉じられたペインは起動しない
  }
  let cwd = os.homedir();
  if (local && pane.dir) {
    if (!fs.existsSync(pane.dir) || !fs.statSync(pane.dir).isDirectory()) throw new Error(`フォルダが見つかりません: ${pane.dir}`);
    cwd = pane.dir;
  }
  let env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
  if (local) env = localEnv(pane, env, { cwd: fs.realpathSync(cwd), home: fs.realpathSync(os.homedir()) });
  const proc = pty.spawn(local ? file : sshPath(), args, {
    name: 'xterm-256color', cols, rows, cwd,
    env,
  });
  ptys.set(id, { proc, local, resize: createResizer(proc) });
  proc.onData((d) => send('pty:data', id, d));
  proc.onExit(({ exitCode }) => {
    if (ptys.get(id)?.proc === proc) { ptys.delete(id); send('pty:exit', id, exitCode); }
  });
});
ipcMain.on('pty:write', (_e, id, d) => ptys.get(id)?.proc.write(d));
ipcMain.on('pty:resize', (_e, id, c, r) => ptys.get(id)?.resize(c, r));
ipcMain.handle('pty:kill', (_e, id) => {
  if (preparing.has(id)) preparing.set(id, true);
  const p = ptys.get(id);
  if (!p) return;
  ptys.delete(id);
  try { p.proc.kill(); } catch { /* 既に終了済み */ }
});

ipcMain.handle('remote:list', (_e, host) => new Promise((resolve) => {
  let args;
  try { args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), 'sh -s']; } catch (e) { return resolve({ error: e.message }); }
  const child = execFile(sshPath(), args, { timeout: 20000, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
    if (err) return resolve({ error: sshError(stderr) || (err.killed ? '応答がありません（20秒で打ち切り）' : err.message) });
    try { resolve({ sessions: parseSessions(stdout) }); } catch (e) { resolve({ error: e.message }); }
  });
  child.stdin.on('error', () => {}); // 接続失敗時の EPIPE。原因は上の stderr で伝える
  child.stdin.end(LIST_SCRIPT);
}));

// 接続先のセッションを終了する。失敗は { error } で返し、画面側はペインを残す
ipcMain.handle('remote:end', (_e, host, name) => new Promise((resolve) => {
  let args, script;
  try { args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), 'sh -s']; script = endSessionScript(name); } catch (e) { return resolve({ error: e.message }); }
  const child = execFile(sshPath(), args, { timeout: 20000, windowsHide: true }, (err, _out, stderr) => {
    resolve(err ? { error: sshError(stderr) || (err.killed ? '応答がありません（20秒で打ち切り）' : err.message) } : {});
  });
  child.stdin.on('error', () => {});
  child.stdin.end(script);
}));

// 動いている Claude Code を別の端末へ移す（手順は move.js）。to は接続先、このPCへなら null
const placeAt = (host) => (host ? sshPlace(host, { ssh: sshPath() }) : localPlace({ workRoot: workRoot() }));
const moveEnds = (pane, to) => {
  const from = pane.place === 'ssh' ? pane.host : null;
  if (from === (to || null)) throw new Error('移し先が、いまと同じ端末です。');
  return [placeAt(from), placeAt(to)];
};
ipcMain.handle('move:check', (_e, pane, to) => check(...moveEnds(pane, to), pane));
ipcMain.handle('move:run', (_e, id, pane, to) => {
  const [src, dst] = moveEnds(pane, to);
  return move(src, dst, pane, {
    id: crypto.randomUUID().slice(0, 8), step: (text) => send('move:step', id, text),
    stop: async () => { if (src.ssh) await src.end(pane.tmux); else ptys.get(id)?.proc.kill(); },
  });
});

// 接続先の画面の履歴。{ full, lines } か { error } を返す
ipcMain.handle('remote:history', (_e, host, name) => new Promise((resolve) => {
  let args, script;
  try { args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), 'sh -s']; script = historyScript(name); } catch (e) { return resolve({ error: e.message }); }
  const child = execFile(sshPath(), args, { timeout: 20000, windowsHide: true, maxBuffer: 32 << 20 }, (err, stdout, stderr) => {
    resolve(err ? { error: sshError(stderr) || (err.killed ? '応答がありません（20秒で打ち切り）' : err.message) } : parseHistory(stdout));
  });
  child.stdin.on('error', () => {});
  child.stdin.end(script);
}));

// Issue の見出し。取れなければ null（一覧は番号だけになる）
// 一覧は Issue の数だけまとめて聞いてくるので、SSH 接続は同時に3本までにする
const titleSlot = limiter(3);
ipcMain.handle('issue:title', (_e, host, issue) => titleSlot(() => new Promise((resolve) => {
  let args, script;
  try { args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), 'sh -s']; script = issueTitleScript(issue); } catch { return resolve(null); }
  const child = execFile(sshPath(), args, { timeout: 20000, windowsHide: true }, (err, stdout) => resolve(err ? null : stdout.trim() || null));
  child.stdin.on('error', () => {});
  child.stdin.end(script);
})));

// 作業ブランチのPR。items は [{ dir, repo }]、結果は同じ並びの [{ ok, pr }]。host が無ければこのPC
const quietRun = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { timeout: 20000, windowsHide: true }, (err, stdout) => (err ? reject(err) : resolve(stdout.trim())));
});
async function localPr({ dir, repo }) {
  const none = { ok: true, pr: null }, run = (...a) => quietRun('git', ['-C', String(dir), ...a]);
  const branch = await run('symbolic-ref', '-q', '--short', 'HEAD').catch(() => '');
  if (!branch || FIXED_BRANCHES.includes(branch) || githubRepo(`https://github.com/${repo}`) !== repo) return none;
  if (await run('rev-parse', '--abbrev-ref', 'origin/HEAD').catch(() => '') === `origin/${branch}`) return none;
  let out;
  try { out = await quietRun('gh', prArgs(repo, branch)); } catch { return { ok: false }; }
  const rows = out.split(/\r?\n/).map(parsePrRow).filter(Boolean);
  for (const r of rows) {
    const known = await run('cat-file', '-e', `${r.sha}^{commit}`).then(() => true, () => false);
    r.ahead = known && !(await run('merge-base', '--is-ancestor', 'HEAD', r.sha).then(() => true, () => false));
  }
  return { ok: true, pr: choosePr(rows) };
}
ipcMain.handle('pr:list', async (_e, host, items) => {
  const failed = items.map(() => ({ ok: false }));
  if (!host) return Promise.all(items.map((x) => localPr(x).catch(() => ({ ok: false }))));
  let args, script;
  try { args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), 'sh -s']; script = prScript(items); } catch { return failed; }
  return new Promise((resolve) => {
    // 途中で時間切れになっても、調べ終えた分は使う
    const child = execFile(sshPath(), args, { timeout: 60000, windowsHide: true, maxBuffer: 4 << 20 }, (_err, stdout) => resolve(parsePrs(stdout, items.length)));
    child.stdin.on('error', () => {});
    child.stdin.end(script);
  });
});

// 選択肢に出すリポジトリの一覧。host が無ければこのPCの gh、あれば接続先の gh で取る。
// 取れない理由は reason（nogh / auth / other）で返し、画面が案内を出し分ける
const repoFailure = (err, stderr) => ({
  reason: err.code === 4 || /gh auth login|HTTP 401/.test(stderr) ? 'auth' : 'other',
  error: sshError(stderr) || (err.killed ? '応答がありません（60秒で打ち切り）' : err.message),
});
ipcMain.handle('repos:list', (_e, host) => new Promise((resolve) => {
  const opts = { timeout: 60000, windowsHide: true, maxBuffer: 4 << 20 };
  if (!host) {
    execFile('gh', REPO_LIST_ARGS, opts, (err, stdout, stderr) => {
      if (err) return resolve(err.code === 'ENOENT' ? { reason: 'nogh' } : repoFailure(err, stderr));
      resolve({ repos: parseRepos(stdout) });
    });
    return;
  }
  let args;
  try { args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), 'sh -s']; } catch (e) { return resolve({ reason: 'other', error: e.message }); }
  const child = execFile(sshPath(), args, opts, (err, stdout, stderr) => {
    if (err) return resolve(repoFailure(err, stderr));
    if (stdout.includes('@@NOGH')) return resolve({ reason: 'nogh' });
    if (!stdout.includes('@@END')) return resolve({ reason: 'other', error: '一覧の取得が途中で切れました。' });
    resolve({ repos: parseRepos(stdout) });
  });
  child.stdin.on('error', () => {});
  child.stdin.end(REPO_LIST_SCRIPT);
}));

// このPCの作業フォルダがどのリポジトリのものか（一覧のまとめ先）。git が無い・origin が無ければ null
ipcMain.handle('repo:of', (_e, dir) => new Promise((resolve) => {
  execFile('git', ['-C', String(dir), 'config', '--get', 'remote.origin.url'], { timeout: 10000, windowsHide: true }, (err, stdout) => resolve(err ? null : githubRepo(stdout)));
}));

ipcMain.on('update:check', () => updater.check());
ipcMain.handle('update:install', () => { updating = updater.install(); return updating; });

// 確認待ちのときに、何を待っているか（計画・質問・ツールの許可）を会話ログから読む。
// 待ちが無ければ null。読み込みに失敗したときはエラーにして、画面側が「待ちなし」と区別できるようにする
function readTail(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size, len = Math.min(size, TRANSCRIPT_BYTES), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}
function localTranscript(sessionId, configDir) {
  const root = path.join(configDir ? path.join(os.homedir(), configDir) : process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  let best = null;
  for (const d of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const f = path.join(root, d, `${sessionId}.jsonl`);
    try { const t = fs.statSync(f).mtimeMs; if (!best || t > best.t) best = { f, t }; } catch { /* このフォルダには無い */ }
  }
  return best ? readTail(best.f) : '';
}
const remoteTranscript = (host, which) => new Promise((resolve, reject) => {
  const args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), 'sh -s'];
  const child = execFile(sshPath(), args, { timeout: 15000, windowsHide: true, maxBuffer: TRANSCRIPT_BYTES * 2 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  child.stdin.on('error', () => {});
  child.stdin.end(transcriptScript(which));
});
ipcMain.handle('transcript:pending', async (_e, pane) => {
  let text;
  // IssueDeck が起こしたセッションはIDが分からないので、作業フォルダの最新の会話ログを読む
  if (pane.issue && pane.place === 'ssh' && pane.dir) text = await remoteTranscript(pane.host, { dir: pane.dir });
  else if (AGENTS[pane.agent]?.log && !pane.attach && UUID_RE.test(pane.sessionId || '')) {
    const { configDir } = AGENTS[pane.agent];
    text = pane.place === 'ssh' ? await remoteTranscript(pane.host, { sessionId: pane.sessionId, configDir }) : localTranscript(pane.sessionId, configDir);
  } else return null;
  return pendingFromTranscript(text);
});

// このPCの Claude Code が使っているモデル（接続先は remote:list で一覧と一緒に読む）
ipcMain.handle('transcript:model', (_e, pane) => (AGENTS[pane.agent]?.log && pane.place !== 'ssh' && UUID_RE.test(pane.sessionId || '') ? transcriptModel(localTranscript(pane.sessionId, AGENTS[pane.agent].configDir)) : ''));

/* ---------- IssueDeck の埋め込み ----------
 * 左の画面に IssueDeck を開く。ログインは専用の保存領域（persist:issuedeck）に残る。
 * アプリの画面（renderer）とは別の WebContents で、アプリ側の bridge やファイルには触れない。
 * 新しいウィンドウを開くリンクは既定のブラウザへ回す */
let deck = null;
const httpUrl = (u) => { try { const x = new URL(String(u)); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };
function deckView() {
  if (deck && !deck.webContents.isDestroyed()) return deck;
  deck = new WebContentsView({ webPreferences: { partition: 'persist:issuedeck', enableBlinkFeatures: 'MiddleClickAutoscroll', sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const wc = deck.webContents;
  // Electron は指定が無いと権限要求を確認なしで許可する。通知・カメラ・位置情報などは断り、コピーボタンの書き込みだけ通す
  const allowed = (permission) => permission === 'clipboard-sanitized-write';
  wc.session.setPermissionRequestHandler((_wc, permission, callback) => callback(allowed(permission)));
  wc.session.setPermissionCheckHandler((_wc, permission) => allowed(permission));
  // 埋め込みのブラウザとして扱われてログインを断られないよう、Electron とアプリの名前は外す
  wc.setUserAgent(wc.getUserAgent().replace(/\s(Electron|Agent ?Pit|agent-toban)\/\S+/gi, ''));
  wc.setWindowOpenHandler(({ url }) => { if (httpUrl(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!httpUrl(url)) e.preventDefault(); });
  wc.on('did-navigate', () => send('deck:url', wc.getURL()));
  wc.on('did-navigate-in-page', () => send('deck:url', wc.getURL()));
  wc.on('did-fail-load', (_e, code, desc, url, main) => { if (main && code !== -3) send('deck:error', `${desc}（${url}）`); });
  // 枠の中で押したキーはアプリの画面に届かないので、アプリ全体のショートカットだけ渡す
  wc.on('before-input-event', (e, i) => {
    const act = i.type === 'keyDown' && !i.isComposing && appKey({ code: i.code, ctrl: i.control, shift: i.shift, alt: i.alt });
    if (act) { e.preventDefault(); send('app:key', act, i.isAutoRepeat); }
  });
  deck.setVisible(false);
  win.contentView.addChildView(deck);
  return deck;
}
ipcMain.on('app:focus', () => win?.webContents.focus());
ipcMain.handle('deck:open', (_e, url) => {
  const u = httpUrl(url);
  if (!u) throw new Error(`IssueDeck の URL が正しくありません: ${url}`);
  const v = deckView();
  if (v.webContents.getURL() !== u) v.webContents.loadURL(u).catch(() => { /* did-fail-load で伝える */ });
});
ipcMain.on('deck:layout', (_e, r) => {
  if (!deck) return;
  const ok = r && r.width > 0 && r.height > 0;
  if (ok) deck.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
  deck.setVisible(!!ok);
});
ipcMain.on('deck:nav', (_e, what) => {
  const wc = deck?.webContents; if (!wc) return;
  if (what === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  if (what === 'reload') wc.reload();
  if (what === 'external' && httpUrl(wc.getURL())) shell.openExternal(wc.getURL());
});

ipcMain.handle('dialog:dir', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: current || os.homedir() });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.on('clipboard:write', (_e, t) => clipboard.writeText(String(t)));
ipcMain.on('clipboard:paste', () => win?.webContents.paste());

// 貼り付けた画像・ファイルを、エージェントが動いている側に保存して、端末に貼るパスを返す
const pasteDir = () => path.join(app.getPath('temp'), 'agent-toban-paste');
function saveLocal(name, data) {
  const dir = pasteDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const f of fs.readdirSync(dir).filter((x) => x.startsWith(PASTE_PREFIX))) {
    try { if (Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > PASTE_KEEP_DAYS * 86400000) fs.unlinkSync(path.join(dir, f)); } catch { /* 消せなければ次の機会に */ }
  }
  const file = path.join(dir, name);
  fs.writeFileSync(file, data, { mode: 0o600 });
  return file;
}
const saveRemote = (host, name, data) => new Promise((resolve, reject) => {
  const args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(host), remoteSaveCommand(name)];
  const child = execFile(sshPath(), args, { timeout: 120000, windowsHide: true }, (err, stdout, stderr) => {
    if (!err && stdout) return resolve(stdout);
    reject(new Error(sshError(stderr) || (err?.killed ? '接続先への転送が2分で終わりませんでした。' : err?.message || '接続先に保存できませんでした。')));
  });
  child.stdin.on('error', () => {}); // 接続失敗時の EPIPE。原因は stderr で伝える
  child.stdin.end(data);
});
ipcMain.handle('paste:save', async (_e, pane, original, bytes) => {
  const data = Buffer.from(bytes);
  if (data.length > PASTE_MAX_BYTES) throw new Error('20MB より大きいファイルは貼り付けられません。');
  const name = pasteName(original, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  return quotePath(pane.place === 'ssh' ? await saveRemote(pane.host, name, data) : saveLocal(name, data));
});

// 端末のリンクから開くファイル。エージェントが動いている側から読むだけで、OS で開いたり実行したりはしない
const READ_ERRORS = { 2: 'ファイルが見つかりません。', 3: '50MB より大きいファイルは開けません。', 4: 'ファイルを読む権限がありません。' };
async function readLocal(target) {
  const file = path.resolve(target.replace(/^~(?=$|[\\/])/, () => os.homedir()));
  const st = await fs.promises.stat(file).catch((e) => { throw new Error(`${READ_ERRORS[e.code === 'EACCES' ? 4 : 2]}\n${file}`); });
  if (!st.isFile()) throw new Error(`${READ_ERRORS[2]}\n${file}`);
  if (st.size > FILE_MAX_BYTES) throw new Error(READ_ERRORS[3]);
  return { path: file, data: await fs.promises.readFile(file).catch(() => { throw new Error(READ_ERRORS[4]); }) };
}
const readRemote = (pane, target) => new Promise((resolve, reject) => {
  const args = ['-T', '-o', 'BatchMode=yes', ...sshArgs(pane.host), 'sh -s'];
  const script = remoteReadCommand(target, pane);
  const child = execFile(sshPath(), args, { timeout: 120000, windowsHide: true, encoding: 'buffer', maxBuffer: FILE_MAX_BYTES + 65536 }, (err, stdout, stderr) => {
    if (err) return reject(new Error((err.code === 2 && stderr.length ? `${READ_ERRORS[2]}\n${sshError(stderr.toString())}` : READ_ERRORS[err.code]) || sshError(stderr.toString()) || (err.killed ? '接続先からの取得が2分で終わりませんでした。' : err.message)));
    const nl = stdout.indexOf(10);
    resolve({ path: stdout.subarray(0, nl).toString(), data: stdout.subarray(nl + 1) });
  });
  child.stdin.on('error', () => {}); // 接続失敗時の EPIPE。原因は stderr で伝える
  child.stdin.end(script);
});
ipcMain.handle('file:read', (_e, pane, target) => {
  const ssh = pane.place === 'ssh';
  const p = fileTarget(target, ssh ? '.' : pane.dir);
  if (!p || p !== target) throw new Error('このパスは開けません。');
  return ssh ? readRemote(pane, p) : readLocal(p);
});
ipcMain.handle('file:save', async (_e, name, bytes) => {
  const safe = String(name).split(/[\\/]/).pop().replace(/[<>:"|?*\x00-\x1f]/g, '_') || 'file';
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), safe) });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, Buffer.from(bytes));
  return r.filePath;
});

ipcMain.on('notify', (_e, id, title, body) => {
  if (!win || win.isFocused()) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); send('pane:focus', id); } });
  n.show();
});
