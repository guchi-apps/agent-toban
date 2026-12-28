'use strict';
// 新しい版を GitHub Releases から見つけて裏でダウンロードし、画面のボタンが押されたら入れ替える。
// 作業中のエージェントを止めないよう、勝手には再起動も適用もしない
const { app } = require('electron');

const FIRST_CHECK = 10 * 1000, INTERVAL = 4 * 60 * 60 * 1000;

function createUpdater(send) {
  let status = { state: 'idle' };
  const set = (s) => { status = s; send('update:status', s); };
  if (!app.isPackaged) return { check() {}, install: () => false, status: () => status };

  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.on('update-available', (i) => set({ state: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => set({ ...status, percent: Math.floor(p.percent) }));
  autoUpdater.on('update-not-available', () => set({ state: 'latest' }));
  autoUpdater.on('update-downloaded', (i) => set({ state: 'ready', version: i.version }));
  autoUpdater.on('error', (e) => { console.error('update:', e.message); set({ state: 'error' }); });

  const check = () => {
    if (['checking', 'downloading', 'ready'].includes(status.state)) return;
    set({ state: 'checking' });
    autoUpdater.checkForUpdates().catch(() => {}); // 失敗は error イベントで画面へ伝わる
  };
  setTimeout(check, FIRST_CHECK);
  setInterval(check, INTERVAL);
  return {
    check, status: () => status,
    install() {
      if (status.state !== 'ready') return false;
      setImmediate(() => autoUpdater.quitAndInstall(true, true));
      return true;
    },
  };
}
module.exports = { createUpdater };
