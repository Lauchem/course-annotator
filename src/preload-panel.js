const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('annotatorApi', {
  onInitState: (cb) => ipcRenderer.on('init-state', (_, v) => cb(v)),
  onAnnotatingChanged: (cb) => ipcRenderer.on('annotating-changed', (_, v) => cb(v)),
  onAdjustModeChanged: (cb) => ipcRenderer.on('adjust-mode-changed', (_, v) => cb(v)),
  onAdjustableChanged: (cb) => ipcRenderer.on('adjustable-changed', (_, v) => cb(v)),
  onCommand: (cb) => ipcRenderer.on('board-command', (_, cmd, payload) => cb(cmd, payload)),
  getBounds: () => ipcRenderer.invoke('get-panel-bounds'),
  getBoundsSync: () => ipcRenderer.sendSync('get-panel-bounds-sync'),
  setBounds: (bounds) => ipcRenderer.send('set-panel-bounds', bounds),
  movePanelTo: (x, y, w, h) => ipcRenderer.send('move-panel-to', x, y, w, h),
  quickCloseAnnotate: () => ipcRenderer.send('quick-close-annotate'),
  // 画布上按下鼠标：通知主进程忽略随之而来的 focus，避免误判为点击任务栏图标
  markCanvasPointer: () => ipcRenderer.send('canvas-pointer-down'),
  saveImage: (dataUrl) => ipcRenderer.invoke('save-image', dataUrl)
});
