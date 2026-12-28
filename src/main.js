'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Notification, Menu, clipboard } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pty = require('node-pty');
const { buildLaunch, sshError, sshArgs, parseSessions, LIST_SCRIPT } = require('./spec');
const { createUpdater } = require('./updater');

if (process.env.AGENT_TOBAN_DATA) app.setPath('userData', process.env.AGENT_TOBAN_DATA);
if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId(app.isPackaged ? 'com.gucchii.agenttoban' : process.execPath); // インストーラが作るショートカットのIDと揃える（通知に必要）
Menu.setApplicationMenu(null);

const storeFile = () => path.join(app.getPath('userData'), 'settings.json');
const legacyFile = () => path.join(app.getPath('appData'), 'Agent Deck', 'deck.json'); // 旧名のころの設定
const ptys = new Map(); // id -> { proc, local }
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
    backgroundColor: '#1b282e', title: 'Agent Toban',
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
      type: 'question', buttons: ['終了する', 'キャンセル'], defaultId: 1, cancelId: 1, title: 'Agent Toban',
      message: `このPCで動いているエージェントが ${n} 件あります。終了しますか？`,
      detail: 'このPCのエージェントは作業中でも止まります。SSH接続先のエージェントは動き続けます。',
    });
    if (r !== 0) e.preventDefault();
  });
  win.on('closed', () => {
    win = null;
    for (const { proc } of ptys.values()) { try { proc.kill(); } catch { /* 既に終了済み */ } }
    ptys.clear();
  });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
let updater;
app.whenReady().then(() => { createWindow(); updater = createUpdater(send); });
app.on('window-all-closed', () => app.quit());

ipcMain.handle('store:load', () => ({ data: loadStore(), home: os.homedir(), version: app.getVersion(), update: updater.status() }));
ipcMain.handle('store:save', (_e, data) => saveStore(data));

ipcMain.handle('pty:start', (_e, id, pane, { cols, rows, resume }) => {
  if (ptys.has(id)) throw new Error('このペインは既に起動しています。');
  const local = pane.place !== 'ssh';
  const { file, args } = buildLaunch(pane, { resume });
  let cwd = os.homedir();
  if (local && pane.dir) {
    if (!fs.existsSync(pane.dir) || !fs.statSync(pane.dir).isDirectory()) throw new Error(`フォルダが見つかりません: ${pane.dir}`);
    cwd = pane.dir;
  }
  const proc = pty.spawn(local ? file : sshPath(), args, {
    name: 'xterm-256color', cols, rows, cwd,
    env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' },
  });
  ptys.set(id, { proc, local });
  proc.onData((d) => send('pty:data', id, d));
  proc.onExit(({ exitCode }) => {
    if (ptys.get(id)?.proc === proc) { ptys.delete(id); send('pty:exit', id, exitCode); }
  });
});
ipcMain.on('pty:write', (_e, id, d) => ptys.get(id)?.proc.write(d));
ipcMain.on('pty:resize', (_e, id, c, r) => { try { ptys.get(id)?.proc.resize(c, r); } catch { /* 終了直後の競合 */ } });
ipcMain.handle('pty:kill', (_e, id) => {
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

ipcMain.on('update:check', () => updater.check());
ipcMain.handle('update:install', () => { updating = updater.install(); return updating; });

ipcMain.handle('dialog:dir', async (_e, current) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: current || os.homedir() });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.on('clipboard:write', (_e, t) => clipboard.writeText(String(t)));
ipcMain.on('notify', (_e, id, title, body) => {
  if (!win || win.isFocused()) return;
  win.flashFrame(true);
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body });
  n.on('click', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); send('pane:focus', id); } });
  n.show();
});
