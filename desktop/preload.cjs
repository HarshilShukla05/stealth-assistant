const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cuepointDesktop', {
  platform: process.platform,
  setFocus: enabled => ipcRenderer.send('cuepoint:focus', enabled === true),
});
