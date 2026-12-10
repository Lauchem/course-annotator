const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('settingsApi', {
  getSettings: () => ipcRenderer.invoke('get-settings'),
  saveSettings: (data) => ipcRenderer.invoke('save-settings', data),
  resetSettings: () => ipcRenderer.invoke('reset-settings'),
  checkShortcut: (accel) => ipcRenderer.invoke('check-shortcut', accel),
  close: () => ipcRenderer.send('settings-close')
});
