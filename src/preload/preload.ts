import { contextBridge, ipcRenderer } from 'electron';
import { channels } from '../shared/desktop';
import type { DesktopApi } from '../shared/desktop';

const desktop: DesktopApi = {
  status: () => ipcRenderer.invoke(channels.status),
  setTheme: (theme) => ipcRenderer.invoke(channels.theme, theme),
  setup: () => ipcRenderer.invoke(channels.setup),
  rememberModel: (id) => ipcRenderer.invoke(channels.rememberModel, id),
  pickLibrary: () => ipcRenderer.invoke(channels.pickLibrary),
  confirmLibrary: () => ipcRenderer.invoke(channels.confirmLibrary),
  importModel: (source) => ipcRenderer.invoke(channels.importModel, source),
  removeModel: (id) => ipcRenderer.invoke(channels.removeModel, id),
  finishSetup: (id) => ipcRenderer.invoke(channels.finishSetup, id),
  generate: (id, messages, saveTo, profileId, operationId, attachments, branch, imageId) => ipcRenderer.invoke(channels.generate, id,
    messages.map(({ role, content, attachments: files, images }) => ({ role, content, attachmentIds: files?.map((file) => file.id), imageId: images?.[0]?.id })),
    saveTo, profileId, operationId, attachments, branch, imageId),
  cancel: (operationId) => ipcRenderer.invoke(channels.cancel, operationId),
  onDelta: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, update: Parameters<typeof listener>[0]) => listener(update);
    ipcRenderer.on(channels.delta, receive);
    return () => { ipcRenderer.off(channels.delta, receive); };
  },
  generationSettings: () => ipcRenderer.invoke(channels.generationSettings),
  saveGenerationSettings: (settings) => ipcRenderer.invoke(channels.saveGenerationSettings, settings),
  modelSettings: (id) => ipcRenderer.invoke(channels.modelSettings, id),
  saveModelSettings: (id, settings) => ipcRenderer.invoke(channels.saveModelSettings, id, settings),
  revealModel: (id) => ipcRenderer.invoke(channels.revealModel, id),
  benchmark: (id, mode) => ipcRenderer.invoke(channels.benchmark, id, mode),
  benchmarkHistory: () => ipcRenderer.invoke(channels.benchmarkHistory),
  runtimeVersion: () => ipcRenderer.invoke(channels.runtimeVersion),
  pickAttachments: () => ipcRenderer.invoke(channels.pickAttachments),
  searchResearch: (query) => ipcRenderer.invoke(channels.searchResearch, query),
  exportChat: (id, format) => ipcRenderer.invoke(channels.exportChat, id, format),
  exportBackup: (sections) => ipcRenderer.invoke(channels.exportBackup, sections),
  previewBackup: () => ipcRenderer.invoke(channels.previewBackup),
  restoreBackup: (token, overwrite) => ipcRenderer.invoke(channels.restoreBackup, token, overwrite),
  voiceOptions: () => ipcRenderer.invoke(channels.voiceOptions),
  saveVoice: (settings) => ipcRenderer.invoke(channels.saveVoice, settings),
  speak: (value) => ipcRenderer.invoke(channels.speak, value),
  cancelVoice: () => ipcRenderer.invoke(channels.cancelVoice),
  recognizers: () => ipcRenderer.invoke(channels.recognizers),
  microphoneLease: () => ipcRenderer.invoke(channels.microphoneLease),
  releaseMicrophone: (token) => ipcRenderer.invoke(channels.releaseMicrophone, token),
  transcribe: (wave, id) => ipcRenderer.invoke(channels.transcribe, wave, id),
  cancelDictation: () => ipcRenderer.invoke(channels.cancelDictation),
  pickImage: () => ipcRenderer.invoke(channels.pickImage),
  importImage: (bytes, name) => ipcRenderer.invoke(channels.importImage, bytes, name),
  pairProjector: (id) => ipcRenderer.invoke(channels.pairProjector, id),
  unpairProjector: (id) => ipcRenderer.invoke(channels.unpairProjector, id),
  openLink: (url) => ipcRenderer.invoke(channels.openLink, url),
  copyText: (text) => ipcRenderer.invoke(channels.copyText, text),
  downloadStarter: () => ipcRenderer.invoke(channels.download),
  cancelDownload: () => ipcRenderer.invoke(channels.cancelDownload),
  onDownloadProgress: (listener) => {
    const receive = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]) => listener(progress);
    ipcRenderer.on(channels.downloadProgress, receive);
    return () => { ipcRenderer.off(channels.downloadProgress, receive); };
  },
  searchCatalog: (query) => ipcRenderer.invoke(channels.searchCatalog, query),
  catalogFiles: (repo) => ipcRenderer.invoke(channels.catalogFiles, repo),
  downloadCatalog: (token) => ipcRenderer.invoke(channels.downloadCatalog, token),
  openModelCard: (repo) => ipcRenderer.invoke(channels.openModelCard, repo),
  chats: (query) => ipcRenderer.invoke(channels.chats, query),
  chat: (id) => ipcRenderer.invoke(channels.chat, id),
  renameChat: (id, name) => ipcRenderer.invoke(channels.renameChat, id, name),
  pinChat: (id, pinned) => ipcRenderer.invoke(channels.pinChat, id, pinned),
  removeChat: (id) => ipcRenderer.invoke(channels.removeChat, id),
  profiles: () => ipcRenderer.invoke(channels.profiles),
  saveProfile: (id, input) => ipcRenderer.invoke(channels.saveProfile, id, input),
  duplicateProfile: (id) => ipcRenderer.invoke(channels.duplicateProfile, id),
  removeProfile: (id) => ipcRenderer.invoke(channels.removeProfile, id),
  exportProfile: (id) => ipcRenderer.invoke(channels.exportProfile, id),
  importProfile: () => ipcRenderer.invoke(channels.importProfile),
  relocateLibrary: () => ipcRenderer.invoke(channels.relocateLibrary),
  cancelRelocation: () => ipcRenderer.invoke(channels.cancelRelocation),
};

contextBridge.exposeInMainWorld('localLLM', desktop);
