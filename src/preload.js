'use strict';
const { contextBridge, ipcRenderer: ipc } = require('electron');
contextBridge.exposeInMainWorld('bridge', {
  load: () => ipc.invoke('store:load'),
  save: (d) => ipc.invoke('store:save', d),
  start: (id, pane, opt) => ipc.invoke('pty:start', id, pane, opt),
  write: (id, d) => ipc.send('pty:write', id, d),
  resize: (id, c, r) => ipc.send('pty:resize', id, c, r),
  kill: (id) => ipc.invoke('pty:kill', id),
  listRemote: (host) => ipc.invoke('remote:list', host),
  pickDir: (cur) => ipc.invoke('dialog:dir', cur),
  copy: (t) => ipc.send('clipboard:write', t),
  notify: (id, t, b) => ipc.send('notify', id, t, b),
  checkUpdate: () => ipc.send('update:check'),
  installUpdate: () => ipc.invoke('update:install'),
  onUpdate: (f) => ipc.on('update:status', (_e, s) => f(s)),
  onData: (f) => ipc.on('pty:data', (_e, id, d) => f(id, d)),
  onExit: (f) => ipc.on('pty:exit', (_e, id, c) => f(id, c)),
  onFocusPane: (f) => ipc.on('pane:focus', (_e, id) => f(id)),
});
