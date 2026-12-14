const { contextBridge, ipcRenderer } = require('electron');

function listen(channel, callback) {
  const handler = (_event, value) => callback(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('airoomDesktop', Object.freeze({
  platform: process.platform,
  arch: process.arch,
  rpc: (method, params) => ipcRenderer.invoke('airoom:rpc', method, params),
  pickWorkspace: () => ipcRenderer.invoke('airoom:pick-workspace'),
  revealWorkspace: id => ipcRenderer.invoke('airoom:reveal-workspace', id),
  notify: (title, body) => ipcRenderer.invoke('airoom:notify', title, body),
  onRuntimeEvent: callback => listen('airoom:runtime-event', callback),
  onRuntimeStatus: callback => listen('airoom:runtime-status', callback),
}));
