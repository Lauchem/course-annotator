const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('annotatorApi', {
  setAnnotating: (value) => ipcRenderer.send('set-annotating', value),
  onAnnotatingChanged: (cb) => ipcRenderer.on('annotating-changed', (_, v) => cb(v)),
  onAdjustModeChanged: (cb) => ipcRenderer.on('adjust-mode-changed', (_, v) => cb(v)),
  setAdjustMode: (value) => ipcRenderer.send('set-adjust-mode', value),
  onFullscreenChanged: (cb) => ipcRenderer.on('fullscreen-changed', (_, v) => cb(v)),
  onPanelHiddenChanged: (cb) => ipcRenderer.on('panel-hidden-changed', (_, v) => cb(v)),
  onTrayModeChanged: (cb) => ipcRenderer.on('tray-mode-changed', (_, v) => cb(v)),
  onInitState: (cb) => ipcRenderer.on('init-state', (_, v) => cb(v)),
  boardCommand: (cmd, payload) => ipcRenderer.send('board-command', cmd, payload),
  setFrozen: (value) => ipcRenderer.send('set-frozen', value),
  freezeFrame: () => ipcRenderer.invoke('freeze-frame'),
  saveImage: (dataUrl) => ipcRenderer.invoke('save-image', dataUrl),
  hideWindow: () => ipcRenderer.send('window-hide'),
  minimizeWindow: () => ipcRenderer.send('window-minimize'),
  restoreWindow: () => ipcRenderer.send('window-restore'),
  closeWindow: () => ipcRenderer.send('window-close'),
  openSettings: () => ipcRenderer.send('open-settings'),
  setAlwaysOnTop: (value) => ipcRenderer.send('set-always-on-top', value),
  nudgePanel: (dx, dy) => ipcRenderer.send('nudge-panel', dx, dy),
  resizePanel: (mode) => ipcRenderer.send('resize-panel', mode),
  setToolbarWidth: (w) => ipcRenderer.send('set-toolbar-width', w),
  saveToolbarFoldState: (state) => ipcRenderer.send('save-toolbar-fold-state', state),
  getBounds: () => ipcRenderer.invoke('get-panel-bounds')
});
