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
  pending: (pane) => ipc.invoke('transcript:pending', pane),
  deckOpen: (url) => ipc.invoke('deck:open', url),
  deckLayout: (r) => ipc.send('deck:layout', r),
  deckNav: (what) => ipc.send('deck:nav', what),
  onDeckUrl: (f) => ipc.on('deck:url', (_e, u) => f(u)),
  onDeckError: (f) => ipc.on('deck:error', (_e, m) => f(m)),
  pickDir: (cur) => ipc.invoke('dialog:dir', cur),
  copy: (t) => ipc.send('clipboard:write', t),
  notify: (id, t, b) => ipc.send('notify', id, t, b),
  onData: (f) => ipc.on('pty:data', (_e, id, d) => f(id, d)),
  onExit: (f) => ipc.on('pty:exit', (_e, id, c) => f(id, c)),
  onFocusPane: (f) => ipc.on('pane:focus', (_e, id) => f(id)),
});
