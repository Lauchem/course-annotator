const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('miniApi', {
  restore: () => ipcRenderer.send('window-restore'),
  close: () => ipcRenderer.send('window-close'),
  getBounds: () => ipcRenderer.sendSync('get-mini-bounds-sync'),
  setBounds: (bounds) => ipcRenderer.send('set-mini-bounds', bounds),
  setPosition: (x, y) => ipcRenderer.send('set-mini-position', x, y),
  commitPos: () => ipcRenderer.send('commit-mini-pos')
});
