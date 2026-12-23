import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { ipcErrorReason } from '../shared/display-text';
if (process.platform === 'darwin') {
  window.addEventListener('DOMContentLoaded', () => document.documentElement.classList.add('mac-inset'), {once:true});
}
contextBridge.exposeInMainWorld('airoom', {
  invoke: (method: string, params?: unknown) => ipcRenderer.invoke('airoom:invoke', method, params).catch(error => { throw new Error(ipcErrorReason(error)); }),
  /** Local path of a file dropped onto the window (Electron no longer exposes File.path). */
  pathForFile: (file: File) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  onTerminal: (callback:(event:unknown)=>void)=>{
    const listener=(_event:unknown,value:unknown)=>callback(value);
    ipcRenderer.on('airoom:terminal',listener);
    return ()=>ipcRenderer.removeListener('airoom:terminal',listener);
  },
  onEvent: (callback: (event: unknown) => void) => {
    const listener = (_event: unknown, value: unknown) => callback(value);
    ipcRenderer.on('airoom:event', listener);
    return () => ipcRenderer.removeListener('airoom:event', listener);
  },
});
