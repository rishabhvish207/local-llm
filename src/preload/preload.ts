import { contextBridge, ipcRenderer } from 'electron';
import { channels } from '../shared/desktop';
import type { DesktopApi } from '../shared/desktop';

const desktop: DesktopApi = {
  status: () => ipcRenderer.invoke(channels.status),
  setTheme: (theme) => ipcRenderer.invoke(channels.theme, theme),
  setup: () => ipcRenderer.invoke(channels.setup),
  pickLibrary: () => ipcRenderer.invoke(channels.pickLibrary),
  confirmLibrary: () => ipcRenderer.invoke(channels.confirmLibrary),
  importModel: (source) => ipcRenderer.invoke(channels.importModel, source),
  removeModel: (id) => ipcRenderer.invoke(channels.removeModel, id),
  finishSetup: (id) => ipcRenderer.invoke(channels.finishSetup, id),
  generate: (id, messages) => ipcRenderer.invoke(channels.generate, id, messages),
  cancel: () => ipcRenderer.invoke(channels.cancel),
  onDelta: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, chunk: string) => listener(chunk);
    ipcRenderer.on(channels.delta, receive);
    return () => { ipcRenderer.off(channels.delta, receive); };
  },
  downloadStarter: () => ipcRenderer.invoke(channels.download),
  cancelDownload: () => ipcRenderer.invoke(channels.cancelDownload),
  onDownloadProgress: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => listener(progress);
    ipcRenderer.on(channels.downloadProgress, receive);
    return () => { ipcRenderer.off(channels.downloadProgress, receive); };
  },
};

contextBridge.exposeInMainWorld('localLLM', desktop);
