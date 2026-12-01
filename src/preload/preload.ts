import { contextBridge, ipcRenderer } from 'electron';
import { channels } from '../shared/desktop';
import type { DesktopApi } from '../shared/desktop';

const desktop: DesktopApi = {
  status: () => ipcRenderer.invoke(channels.status),
  setTheme: (theme) => ipcRenderer.invoke(channels.theme, theme),
};

contextBridge.exposeInMainWorld('localLLM', desktop);
