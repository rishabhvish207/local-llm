import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, session, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, realpath, statfs, writeFile } from 'node:fs/promises';
import { arch, cpus, totalmem, version } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { executionDefaults, channels, desktopUrl, themes } from '../shared/desktop';
import type { BenchmarkRun, ChatBranch, ChatMessage, DesktopStatus, GenerationResult, GenerationUpdate, ImageAttachment, ProfileInput, SetupStatus, TextAttachment, Theme, VoiceSettings } from '../shared/desktop';
import { application } from '../shared/branding';
import { safeExternalUrl } from '../shared/external-url';
import { generationSettings, validateGeneration } from './generation';
import { attachmentLimits, contextWithAttachments, readTextAttachment, textExtensions } from './text-attachments';
import { maximumBackupBytes, validateSections } from './workspace-backup';
import { WindowsSpeech } from './windows-speech';
import { normalizePng, readImage } from './images';
import { searchWikipedia } from './research';
import { WorkspaceDatabase } from './database';
import { ModelCatalog } from './catalog';
import { starterDownload } from './download';
import type { ModelDownload } from './download';
import { ModelLibrary, readModel, volumes } from './library';
import { RuntimeManager } from './runtime';
import { runtimeName } from './runtime-backends';

app.setName(application.dataName);
if (process.platform === 'win32') app.setAppUserModelId(application.windowsId);
protocol.registerSchemesAsPrivileged([
  { scheme: 'localllm', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; media-src blob:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
let window: BrowserWindow | undefined;
let database: WorkspaceDatabase | undefined;
let runtime: RuntimeManager | undefined;
let activeTask: Promise<unknown> | undefined;
let activeDownload: AbortController | undefined;
let activeRelocation: AbortController | undefined;
interface ActiveGeneration { id: string; stopped: boolean; interrupted?: boolean; finished?: Promise<GenerationResult> }
let activeGeneration: ActiveGeneration | undefined;
let runtimeMaintenance = false;
const speech = new WindowsSpeech();
let microphone: { token: string; until: number } | undefined;
let closing = false;

function exclusive<T>(action: () => Promise<T>): Promise<T> {
  if (activeTask || closing) throw new Error('Wait for the current workspace operation to finish.');
  const task = action().finally(() => { activeTask = undefined; });
  activeTask = task;
  return task;
}

function maintainRuntime<T>(action: () => Promise<T>): Promise<T> {
  return exclusive(async () => {
    if (activeGeneration) throw new Error('Stop or finish the current generation before changing the active model library.');
    runtimeMaintenance = true;
    try { return await action(); }
    finally { runtimeMaintenance = false; }
  });
}

function requireWorkspace(event: IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame?.url !== desktopUrl) {
    throw new Error('Request rejected outside the LocalLLM workspace.');
  }
}

function register(channel: string, count: number, handler: (event: IpcMainInvokeEvent, args: unknown[]) => unknown) {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    requireWorkspace(event);
    if (args.length !== count) throw new Error('Unexpected arguments.');
    return handler(event, args);
  });
}

function modelId(input: unknown): string {
  if (typeof input !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(input)) throw new Error('Invalid identifier.');
  return input;
}

function chatMessages(input: unknown, resolveAttachments: (ids: unknown) => TextAttachment[], resolveImage: (id: unknown) => ImageAttachment[]): ChatMessage[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 40) throw new Error('Send between 1 and 40 messages in a request.');
  const messages = input.map((value): ChatMessage => {
    if (!value || !['user', 'assistant'].includes(value.role) || typeof value.content !== 'string' || !value.content.trim() || value.content.length > 16_000) {
      throw new Error('The conversation contains an invalid message.');
    }
    return { role: value.role, content: value.content, attachments: resolveAttachments(value.attachmentIds), images: resolveImage(value.imageId) };
  });
  if (messages.at(-1)?.role !== 'user' || messages.reduce((total, message) => total + message.content.length, 0) > 32_000) {
    throw new Error('Send a user message with a shorter conversation.');
  }
  return messages;
}

function chatBranch(value: unknown): ChatBranch | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null) throw new Error('Invalid source message.');
  const { conversationId, userOrdinal } = value as Partial<ChatBranch>;
  if (typeof userOrdinal !== 'number' || !Number.isSafeInteger(userOrdinal) || userOrdinal < 1) throw new Error('Invalid source message.');
  return { conversationId: modelId(conversationId), userOrdinal };
}

function profileInput(input: unknown): ProfileInput {
  if (!input || typeof input !== 'object') throw new Error('Enter a valid profile.');
  const { name, instructions, modelId: linkedModel, temperature } = input as Partial<ProfileInput>;
  if (typeof name !== 'string' || !name.trim() || name.length > 60 || typeof instructions !== 'string' || instructions.length > 2800 ||
      (temperature !== null && (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2))) {
    throw new Error('Provide a profile name, up to 2,800 characters of instructions, and a temperature between 0 and 2 or the runtime default.');
  }
  return { name: name.trim(), instructions: instructions.trim(), modelId: linkedModel === null ? null : modelId(linkedModel), temperature };
}

function registerSetup(db: WorkspaceDatabase, library: ModelLibrary, engine: RuntimeManager) {
  const defaultParent = app.getPath('documents');
  const catalog = new ModelCatalog(db);
  let candidate: string | undefined;
  const attachmentRegistry = new Map<string, TextAttachment>();
  function registerAttachments(files: TextAttachment[]): TextAttachment[] {
    for (const file of files) {
      attachmentRegistry.set(file.id, file);
      if (attachmentRegistry.size > 64) attachmentRegistry.delete(attachmentRegistry.keys().next().value!);
    }
    return files;
  }
  const imageRegistry = new Map<string, ImageAttachment>();
  type ProjectorRecord = { path: string; bytes: number; modified: number };
  const projector = (id: string): ProjectorRecord | undefined => {
    const value = db.getSetting(`vision.projector.${id}`);
    return value ? JSON.parse(value) as ProjectorRecord : undefined;
  };
  async function projectorAvailable(record: ProjectorRecord): Promise<boolean> {
    try {
      const entry = await lstat(record.path);
      return entry.isFile() && entry.size === record.bytes && entry.mtimeMs === record.modified && await realpath(record.path) === record.path;
    } catch { return false; }
  }
  function registerImage(image: ImageAttachment): ImageAttachment {
    imageRegistry.set(image.id, image);
    if (imageRegistry.size > 12) imageRegistry.delete(imageRegistry.keys().next().value!);
    return image;
  }
  function image(id: unknown): ImageAttachment[] {
    if (id === undefined || id === null) return [];
    const selected = imageRegistry.get(modelId(id));
    if (!selected) throw new Error('The image is no longer in this session. Attach it again.');
    return [selected];
  }
  function attachments(value: unknown): TextAttachment[] {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > attachmentLimits.files || new Set(value).size !== value.length) throw new Error('Attach up to three different text files.');
    const files = value.map((id) => {
      const attachment = attachmentRegistry.get(modelId(id));
      if (!attachment) throw new Error('One attachment is unavailable. Select the file again.');
      return attachment;
    });
    if (files.reduce((total, file) => total + file.bytes, 0) > attachmentLimits.totalBytes) throw new Error('Attachments may use up to 8 KiB combined.');
    return files;
  }
  const modelDefaults = (id: string) => {
    const globalSettings = generationSettings(db.getSetting('generation'));
    const override = db.getSetting(`generation.model.${id}`);
    if (!override) return globalSettings;
    const settings = generationSettings(override);
    return { ...settings, execution: settings.execution ?? globalSettings.execution };
  };
  const voiceSettings = (): VoiceSettings => JSON.parse(db.getSetting('voice') ?? '{"voice":null,"rate":0}') as VoiceSettings;
  register(channels.setup, 0, async (): Promise<SetupStatus> => {
    const [storage, disks, registrations, runtimeStatus] = await Promise.all([library.status(), volumes(), library.list(), engine.status()]);
    const models = await Promise.all(registrations.map(async (model) => {
      const sidecar = projector(model.id);
      return sidecar ? { ...model, vision: { projector: sidecar.path, bytes: sidecar.bytes, available: model.available && await projectorAvailable(sidecar) } } : model;
    }));
    const setup = db.getSetting('completedSetup');
    if (storage?.space) storage.usage = await library.usage(models).catch(() => undefined);
    return { defaultParent, library: storage, disks, models, runtime: runtimeStatus, completed: setup !== undefined, preferredModel: db.getSetting('preferredModel'), relocation: library.relocationStatus(),
      verifiedModel: models.some((model) => model.id === setup && model.available) ? setup : undefined };
  });
  register(channels.pickLibrary, 0, () => exclusive(async () => {
    const result = await dialog.showOpenDialog(window!, { title: 'Choose where to create the model library', defaultPath: defaultParent,
      properties: ['openDirectory', 'dontAddToRecent'] });
    if (result.canceled || !result.filePaths[0]) return undefined;
    const space = await library.preview(result.filePaths[0]);
    candidate = space.path;
    return space;
  }));
  register(channels.confirmLibrary, 0, () => exclusive(async () => {
    await library.configure(candidate ?? defaultParent);
    candidate = undefined;
  }));
  register(channels.relocateLibrary, 0, () => maintainRuntime(async () => {
    const controller = new AbortController();
    activeRelocation = controller;
    try {
      if (library.relocationStatus()) {
        await engine.stop();
        await library.resumeMove(controller.signal);
        return true;
      }
      const chosen = await dialog.showOpenDialog(window!, { title: 'Choose a new model library folder', properties: ['openDirectory', 'dontAddToRecent'] });
      if (chosen.canceled || !chosen.filePaths[0]) return false;
      const destination = await library.preview(chosen.filePaths[0]);
      const confirmation = await dialog.showMessageBox(window!, { type: 'question', buttons: ['Cancel', 'Move models'], defaultId: 0, cancelId: 0,
        message: `Move the library to ${join(destination.path, 'LocalLLM Models')}?`,
        detail: 'The app copies and verifies the managed files before switching libraries, then removes those verified originals.' });
      if (confirmation.response !== 1 || closing) return false;
      await engine.stop();
      await library.startMove(destination.path, controller.signal);
      return true;
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      throw error;
    } finally { activeRelocation = undefined; }
  }));
  register(channels.cancelRelocation, 0, () => activeRelocation?.abort(new Error('Library move stopped. Resume it from Models.')));
  register(channels.importModel, 1, (_event, [source]) => exclusive(async () => {
    if (source !== 'copy' && source !== 'reference') throw new Error('Choose copy or reference.');
    const result = await dialog.showOpenDialog(window!, { title: 'Import a local GGUF model', properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'GGUF models', extensions: ['gguf'] }] });
    return result.canceled || !result.filePaths[0] ? undefined : library.import(result.filePaths[0], source);
  }));
  async function install(manifest: ModelDownload, { sender }: IpcMainInvokeEvent) {
    const controller = new AbortController();
    activeDownload = controller;
    try {
      return await library.installDownload(manifest, controller.signal, (progress) => {
        if (!sender.isDestroyed()) sender.send(channels.downloadProgress, progress);
      });
    } finally {
      activeDownload = undefined;
    }
  }
  register(channels.download, 0, (event) => exclusive(() => install(starterDownload, event)));
  register(channels.cancelDownload, 0, () => activeDownload?.abort(new Error('Download stopped. Select the model again to retry.')));
  register(channels.searchCatalog, 1, (_event, [query]) => exclusive(() => catalog.search(query)));
  register(channels.catalogFiles, 1, (_event, [repo]) => exclusive(() => catalog.files(repo)));
  register(channels.openModelCard, 1, (_event, [repo]) => shell.openExternal(catalog.card(repo)));
  register(channels.downloadCatalog, 1, (event, [token]) => exclusive(async () => {
    const manifest = catalog.download(token);
    const decision = await dialog.showMessageBox(window!, { type: 'question', buttons: ['Cancel', 'Download'], defaultId: 0, cancelId: 0,
      message: `Download ${manifest.name}?`, detail: `Hugging Face will transfer ${(manifest.bytes / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 1 })} MiB to your model library.` });
    if (decision.response !== 1 || closing) return undefined;
    return install(manifest, event);
  }));
  register(channels.removeModel, 1, (_event, [id]) => maintainRuntime(async () => {
    const model = db.listModels().find((entry) => entry.id === modelId(id));
    if (!model) throw new Error('The model is no longer registered.');
    const decision = await dialog.showMessageBox(window!, { type: 'warning', buttons: ['Cancel', 'Remove model'], defaultId: 0, cancelId: 0,
      message: `Remove ${model.name}?`, detail: model.source === 'copy'
        ? `Delete the managed model file at ${model.path}.`
        : `Remove the reference and retain the original file at ${model.path}.` });
    if (decision.response !== 1) return undefined;
    await engine.stop();
    const removed = await library.remove(model);
    db.clearSetting(`vision.projector.${model.id}`);
    return removed;
  }));
  register(channels.rememberModel, 1, async (_event, [id]) => {
    const model = await library.get(modelId(id));
    db.setSetting('preferredModel', model.id);
  });
  register(channels.finishSetup, 1, (_event, [id]) => maintainRuntime(async () => {
    const storage = await library.status();
    if (!storage?.space) throw new Error('Confirm a usable model library to finish setup.');
    if (id === undefined) { db.setSetting('completedSetup', 'limited'); return; }
    const model = await library.get(modelId(id));
    if (closing) throw new Error('LocalLLM is closing.');
    const settings = generationSettings(db.getSetting('generation'));
    const reply = await engine.chat(model.path, model.bytes, [{ role: 'user', content: 'Write a short greeting.' }], () => {},
      { ...settings, maxTokens: 128 }, model.metadata?.contextLength);
    if (!reply.answer.trim() || !['finished', 'length'].includes(reply.completion.reason)) {
      throw new Error(reply.completion.detail ?? 'The runtime did not finish the setup test. Try again or choose another model.');
    }
    db.setSetting('completedSetup', model.id);
    if (!db.getSetting('preferredModel')) db.setSetting('preferredModel', model.id);
  }));
  register(channels.chats, 1, (_event, [query]) => {
    if (typeof query !== 'string' || query.length > 100) throw new Error('Invalid chat search.');
    return db.conversations.list(query.trim());
  });
  register(channels.chat, 1, (_event, [id]) => db.conversations.open(modelId(id)));
  register(channels.exportBackup, 1, (_event, [input]) => exclusive(async () => {
    const sections = validateSections(input);
    const selection = await dialog.showSaveDialog(window!, { title: 'Save workspace backup', defaultPath: `LocalLLM Backup ${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'LocalLLM backup', extensions: ['json'] }], properties: ['dontAddToRecent'] });
    if (selection.canceled || !selection.filePath) return false;
    await writeFile(selection.filePath, db.backup.serialize(sections), { encoding: 'utf8', flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error('Choose a new filename for this backup.');
      throw error;
    });
    return true;
  }));
  register(channels.previewBackup, 0, () => exclusive(async () => {
    const selection = await dialog.showOpenDialog(window!, { title: 'Open workspace backup', properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'LocalLLM backup', extensions: ['json'] }] });
    if (selection.canceled || !selection.filePaths[0]) return undefined;
    const file = await open(selection.filePaths[0], 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > maximumBackupBytes) throw new Error('Choose a LocalLLM backup no larger than 24 MiB.');
      const data = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(data, 0, data.length, 0);
      if (bytesRead !== stat.size) throw new Error('The backup changed during import. Select it again.');
      return db.backup.preview(data.subarray(0, bytesRead).toString('utf8'));
    } finally { await file.close(); }
  }));
  register(channels.restoreBackup, 2, (_event, [token, overwrite]) => exclusive(async () => db.backup.restore(token, overwrite)));
  register(channels.pickAttachments, 0, () => exclusive(async () => {
    const selection = await dialog.showOpenDialog(window!, { title: 'Attach text or documents', properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
      filters: [{ name: 'UTF-8 text, code and Word documents', extensions: [...textExtensions, 'docx'] }] });
    if (selection.canceled) return [];
    if (selection.filePaths.length > attachmentLimits.files) throw new Error('Select at most three files.');
    const files = await Promise.all(selection.filePaths.map(readTextAttachment));
    if (files.reduce((total, file) => total + file.bytes, 0) > attachmentLimits.totalBytes) throw new Error('Attachments may use up to 8 KiB combined.');
    return registerAttachments(files);
  }));
  register(channels.searchResearch, 1, (_event, [query]) => exclusive(async () => registerAttachments(await searchWikipedia(query, app.getVersion()))));
  register(channels.exportChat, 2, (_event, [id, format]) => exclusive(async () => {
    if (format !== 'markdown' && format !== 'json') throw new Error('Choose Markdown or JSON.');
    const chat = db.conversations.export(modelId(id));
    const extension = format === 'markdown' ? 'md' : 'json';
    const filename = chat.title.replace(/[^\p{L}\d _-]/gu, '_').trim().slice(0, 80) || 'chat';
    const selected = await dialog.showSaveDialog(window!, { title: 'Export conversation', defaultPath: `LocalLLM ${filename}.${extension}`,
      filters: [{ name: format === 'markdown' ? 'Markdown' : 'JSON', extensions: [extension] }], properties: ['dontAddToRecent'] });
    if (selected.canceled || !selected.filePath) return false;
    const body = format === 'json' ? JSON.stringify({ type: 'localllm.chat', version: 1, conversation: chat }, null, 2)
      : [`# ${chat.title}`, ...chat.messages.map((message) => [
        `## ${message.role === 'assistant' ? 'Assistant' : 'User'}`,
        ...(message.reasoning ? [`### Thinking\n\n${message.reasoning}`] : []), message.content,
        ...(message.attachments ?? []).map((file) => `### Attached text: ${file.name}\n\n${file.source ? `Source: <${file.source.url}> (retrieved ${new Date(file.source.retrievedAt).toISOString()})\n\n` : ''}${file.text.split(/\r?\n/).map((line) => `    ${line}`).join('\n')}`),
        ...(message.images ?? []).map((picture) => `Attached image: ${picture.name} (${picture.width} × ${picture.height}). The JSON export contains its pixels.`),
      ].filter(Boolean).join('\n\n'))].join('\n\n');
    await writeFile(selected.filePath, `${body}\n`, { encoding: 'utf8', flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error('Choose a new filename for this conversation export.');
      throw error;
    });
    return true;
  }));
  register(channels.renameChat, 2, (_event, [id, title]) => exclusive(async () => {
    if (typeof title !== 'string' || title.length > 100 || !title.trim()) throw new Error('Enter a title between 1 and 100 characters.');
    db.conversations.rename(modelId(id), title.trim());
  }));
  register(channels.pinChat, 2, (_event, [id, pinned]) => exclusive(async () => {
    if (typeof pinned !== 'boolean') throw new Error('Invalid pin state.');
    db.conversations.pin(modelId(id), pinned);
  }));
  register(channels.removeChat, 1, (_event, [id]) => exclusive(async () => {
    if (activeGeneration) throw new Error('Finish or stop generation before deleting a conversation.');
    const chat = db.conversations.open(modelId(id));
    const confirmation = await dialog.showMessageBox(window!, { type: 'warning', message: `Delete ${chat.title}?`,
      detail: 'The workspace will permanently delete this chat and its saved messages.', buttons: ['Cancel', 'Delete chat'], defaultId: 0, cancelId: 0 });
    if (confirmation.response !== 1) return false;
    if (activeGeneration) throw new Error('Finish or stop generation before deleting a conversation.');
    db.conversations.remove(chat.id);
    return true;
  }));
  register(channels.profiles, 0, () => db.profiles.list());
  register(channels.pickImage, 0, () => exclusive(async () => {
    const selected = await dialog.showOpenDialog(window!, { title: 'Attach a PNG image', properties: ['openFile', 'dontAddToRecent'], filters: [{ name: 'PNG image', extensions: ['png'] }] });
    if (selected.canceled || !selected.filePaths[0]) return undefined;
    return registerImage(await readImage(selected.filePaths[0]));
  }));
  register(channels.importImage, 2, (_event, [bytes, name]) => {
    if (!(bytes instanceof Uint8Array) || typeof name !== 'string' || name.length > 260) throw new Error('Choose a PNG image.');
    return registerImage(normalizePng(bytes, name));
  });
  register(channels.pairProjector, 1, (_event, [id]) => maintainRuntime(async () => {
    const model = await library.get(modelId(id));
    const selected = await dialog.showOpenDialog(window!, { title: 'Select the matching vision projector', properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'GGUF projector', extensions: ['gguf'] }] });
    if (selected.canceled || !selected.filePaths[0] || closing) return false;
    const path = await realpath(selected.filePaths[0]);
    if (path === model.path) throw new Error('The vision projector is a separate GGUF file.');
    const found = await readModel(path, true);
    if (found.metadata?.architecture !== 'clip') throw new Error('The selected file does not contain a supported CLIP-based GGUF projector.');
    const file = await lstat(path);
    const record = { path, bytes: found.bytes, modified: file.mtimeMs };
    await engine.verifyProjector(model.path, model.bytes, record, modelDefaults(model.id), model.metadata?.contextLength);
    db.setSetting(`vision.projector.${model.id}`, JSON.stringify(record));
    return true;
  }));
  register(channels.unpairProjector, 1, (_event, [id]) => maintainRuntime(async () => {
    const key = modelId(id);
    await engine.stop();
    db.clearSetting(`vision.projector.${key}`);
  }));
  register(channels.saveProfile, 2, (_event, [id, values]) => exclusive(async () => {
    const input = profileInput(values);
    if (input.modelId && !db.listModels().some((model) => model.id === input.modelId)) throw new Error('Choose a model from your library.');
    return db.profiles.save(id === null ? null : modelId(id), input);
  }));
  register(channels.duplicateProfile, 1, (_event, [id]) => exclusive(async () => db.profiles.duplicate(modelId(id))));
  register(channels.removeProfile, 1, (_event, [id]) => exclusive(async () => {
    const profile = db.profiles.get(modelId(id));
    const decision = await dialog.showMessageBox(window!, { type: 'warning', message: `Delete the profile ${profile.name}?`,
      buttons: ['Cancel', 'Delete profile'], defaultId: 0, cancelId: 0 });
    if (decision.response !== 1) return false;
    db.profiles.remove(profile.id);
    return true;
  }));
  register(channels.exportProfile, 1, (_event, [id]) => exclusive(async () => {
    const { name, instructions, modelId: linkedModel, temperature } = db.profiles.get(modelId(id));
    const filename = name.replace(/[^\p{L}\d _-]/gu, '_').trim() || 'profile';
    const result = await dialog.showSaveDialog(window!, { title: 'Export profile', defaultPath: `LocalLLM ${filename}.json`,
      filters: [{ name: 'LocalLLM profile', extensions: ['json'] }], properties: ['dontAddToRecent'] });
    if (result.canceled || !result.filePath) return false;
    const output = JSON.stringify({ type: 'localllm.profile', version: 1, profile: { name, instructions, modelId: linkedModel, temperature } }, null, 2);
    await writeFile(result.filePath, `${output}\n`, { encoding: 'utf8', flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error('Choose a new filename to export this profile.');
      throw error;
    });
    return true;
  }));
  register(channels.importProfile, 0, () => exclusive(async () => {
    const result = await dialog.showOpenDialog(window!, { title: 'Import profile', properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'LocalLLM profile', extensions: ['json'] }] });
    if (result.canceled || !result.filePaths[0]) return undefined;
    const file = await open(result.filePaths[0], 'r');
    try {
      const data = Buffer.alloc(32_769);
      const { bytesRead } = await file.read(data);
      if (bytesRead === 0 || bytesRead >= data.length || !(await file.stat()).isFile()) throw new Error('Choose a LocalLLM profile export smaller than 32 KiB.');
      let document: { type?: unknown; version?: unknown; profile?: unknown };
      try { document = JSON.parse(data.subarray(0, bytesRead).toString('utf8')); }
      catch { throw new Error('The selected profile file is not valid JSON.'); }
      if (document?.type !== 'localllm.profile' || document.version !== 1) throw new Error('The profile export version is unsupported.');
      const input = profileInput(document.profile);
      if (input.modelId && !db.listModels().some(({ id }) => id === input.modelId)) input.modelId = null;
      return db.profiles.save(null, input);
    } finally { await file.close(); }
  }));
  register(channels.generationSettings, 0, () => generationSettings(db.getSetting('generation')));
  register(channels.voiceOptions, 0, async () => ({ voices: await speech.voices(), settings: voiceSettings() }));
  register(channels.saveVoice, 1, async (_event, [input]) => {
    if (!input || typeof input !== 'object') throw new Error('Invalid voice settings.');
    const { voice, rate } = input as Partial<VoiceSettings>;
    if (typeof rate !== 'number' || !Number.isInteger(rate) || rate < -5 || rate > 5 ||
        (voice !== null && (typeof voice !== 'string' || !(await speech.voices()).some(({ name }) => name === voice)))) throw new Error('Choose an installed voice and a speed between -5 and 5.');
    db.setSetting('voice', JSON.stringify({ voice, rate }));
  });
  register(channels.speak, 1, (_event, [value]) => {
    if (closing || typeof value !== 'string' || !value.trim() || value.length > 4000) throw new Error('Choose up to 4,000 characters to read aloud.');
    return speech.synthesize(value, voiceSettings());
  });
  register(channels.cancelVoice, 0, () => speech.cancel());
  register(channels.recognizers, 0, () => speech.recognizers());
  register(channels.microphoneLease, 0, async () => {
    if (closing || !(await speech.recognizers()).length) throw new Error('No local Windows dictation engine is available.');
    microphone = { token: randomUUID(), until: Date.now() + 15_000 };
    return microphone.token;
  });
  register(channels.releaseMicrophone, 1, (_event, [token]) => { if (token === microphone?.token) microphone = undefined; });
  register(channels.cancelDictation, 0, () => { microphone = undefined; speech.cancelRecognition(); });
  register(channels.transcribe, 2, (_event, [wave, id]) => {
    if (closing || !(wave instanceof Uint8Array) || typeof id !== 'string' || id.length > 120) throw new Error('Invalid local dictation recording.');
    return speech.transcribe(wave, id);
  });
  register(channels.saveGenerationSettings, 1, (_event, [value]) => {
    const validated = validateGeneration(value);
    db.setSetting('generation', JSON.stringify(validated));
    return validated;
  });
  register(channels.modelSettings, 1, (_event, [id]) => {
    const key = modelId(id);
    const raw = db.getSetting(`generation.model.${key}`);
    return raw ? generationSettings(raw) : null;
  });
  register(channels.saveModelSettings, 2, (_event, [id, input]) => {
    const key = modelId(id);
    if (!db.listModels().some((model) => model.id === key)) throw new Error('This model is no longer registered.');
    if (input === null) { db.clearSetting(`generation.model.${key}`); return null; }
    const settings = validateGeneration(input);
    db.setSetting(`generation.model.${key}`, JSON.stringify(settings));
    return settings;
  });
  register(channels.revealModel, 1, async (_event, [id]) => {
    const model = await library.get(modelId(id));
    shell.showItemInFolder(model.path);
  });
  register(channels.runtimeVersion, 0, () => engine.versionLabel());
  register(channels.benchmarkHistory, 0, () => db.listBenchmarks());
  register(channels.benchmark, 2, (_event, [id, mode]) => maintainRuntime(async (): Promise<BenchmarkRun> => {
    const model = await library.get(modelId(id));
    const settings = modelDefaults(model.id);
    if (mode !== undefined && mode !== 'cpu' && mode !== 'hybrid' && mode !== 'maximum') throw new Error('Choose a benchmark execution mode.');
    const execution: import('../shared/desktop').ExecutionSettings | undefined = mode ? { ...(settings.execution ?? executionDefaults), mode } : settings.execution;
    const runtimeVersion = await engine.versionLabel();
    if (closing) throw new Error('LocalLLM is closing.');
    const message: ChatMessage = { role: 'user', content: 'Write a concise technical explanation of how rain forms. Cover evaporation, condensation, cloud droplets, and precipitation with concrete examples.' };
    const result = await engine.chat(model.path, model.bytes, [message], () => {}, { ...settings, execution, maxTokens: Math.min(256, settings.maxTokens), temperature: 0 }, model.metadata?.contextLength, true);
    const { completion } = result;
    if (!completion.metrics || !['finished', 'length'].includes(completion.reason) || (!result.answer.trim() && !result.reasoning.trim())) {
      throw new Error(completion.detail ?? 'The benchmark did not complete.');
    }
    if ((mode === 'hybrid' || mode === 'maximum') && completion.execution?.backend === 'CPU') {
      throw new Error(completion.execution.fallback ?? 'This benchmark requires a supported GPU runtime.');
    }
    const run: BenchmarkRun = { id: randomUUID(), modelName: model.name, quantization: model.metadata?.quantization,
      execution: completion.execution, backend: completion.execution?.backend ?? 'CPU', runtime: runtimeVersion ?? 'Unavailable',
      createdAt: new Date().toISOString(), threads: settings.threads, reason: completion.reason, metrics: completion.metrics };
    db.saveBenchmark(run);
    return run;
  }));
  register(channels.openLink, 1, (_event, [value]) => {
    const link = safeExternalUrl(value);
    if (!link) throw new Error('Choose a valid HTTPS link without credentials or a custom port.');
    return shell.openExternal(link);
  });
  register(channels.copyText, 1, (_event, [value]) => {
    if (typeof value !== 'string' || value.length > 1024 ** 2) throw new Error('Text exceeds the clipboard limit.');
    clipboard.writeText(value);
  });
  async function generate(event: IpcMainInvokeEvent, [id, history, saveTo, profileId, , picked, original, picture]: unknown[], operation: ActiveGeneration): Promise<GenerationResult> {
    const input = chatMessages(history, attachments, image);
    const prompt = input.at(-1)!;
    const savedId = saveTo === null || saveTo === 'new' ? undefined : modelId(saveTo);
    const profile = profileId === null ? undefined : db.profiles.get(modelId(profileId));
    const branch = chatBranch(original);
    if (branch && saveTo !== 'new') throw new Error('A branch must create its own conversation.');
    const branched = branch ? db.conversations.branchMessage(branch) : undefined;
    prompt.attachments = picked === undefined && branched ? branched.attachments ?? [] : attachments(picked);
    prompt.images = picture === undefined && branched ? branched.images ?? [] : image(picture);
    const base = branch ? db.conversations.recent(branch.conversationId, branch.userOrdinal)
      : savedId ? db.conversations.recent(savedId) : saveTo === null ? input.slice(0, -1) : [];
    const messages: ChatMessage[] = [...base, prompt].map(({ role, content, attachments, images }) => ({ role, content: contextWithAttachments(content, attachments ?? []), images }));
    if (profile?.instructions) messages.unshift({ role: 'system', content: profile.instructions });
    const model = await library.get(modelId(id));
    if (closing || operation.stopped) return { answer: '', reasoning: '', completion: { reason: operation.interrupted ? 'interrupted' : 'stopped' } };
    const settings = modelDefaults(model.id);
    const sidecar = projector(model.id);
    if (sidecar && !(await projectorAvailable(sidecar))) throw new Error('The paired projector is missing or changed. Pair it again in Models.');
    if (!sidecar && messages.some(({ images }) => images?.length)) throw new Error('Choose a vision model with a verified projector to use images in this conversation.');
    const checkpoint = saveTo === null ? undefined : db.conversations.beginExchange(savedId, model.id, prompt.content, profile?.id ?? null, prompt.attachments, branch, prompt.images);
    const sender = event.sender;
    const pending = { answer: '', reasoning: '' };
    const accumulated = { answer: '', reasoning: '' };
    let next = 0;
    let nextCheckpoint = performance.now() + 850;
    const notify = (update: GenerationUpdate) => {
      if (!operation.interrupted && !sender.isDestroyed()) sender.send(channels.delta, { ...update, operationId: operation.id });
    };
    const flush = () => {
      for (const type of ['answer', 'reasoning'] as const) {
        if (pending[type]) notify({ type, text: pending[type] });
        pending[type] = '';
      }
    };
    try {
      const response = await engine.chat(model.path, model.bytes, messages, (update) => {
        if (update.type === 'status' || update.type === 'metrics' || update.type === 'execution') { notify(update); return; }
        pending[update.type] += update.text;
        accumulated[update.type] += update.text;
        const now = performance.now();
        if (checkpoint && now >= nextCheckpoint) {
          db.conversations.updateExchange(checkpoint.conversation.id, checkpoint.ordinal, { ...accumulated, completion: { reason: 'interrupted' } });
          nextCheckpoint = now + 850;
        }
        if (now >= next) { next = now + 40; flush(); }
      }, { ...settings, temperature: profile?.temperature ?? settings.temperature }, model.metadata?.contextLength, false, sidecar);
      const result = operation.interrupted
        ? { ...response, completion: { ...response.completion, reason: 'interrupted' as const, detail: undefined } }
        : response;
      if (checkpoint) db.conversations.updateExchange(checkpoint.conversation.id, checkpoint.ordinal, result);
      db.logInference(operation.id, result.completion);
      return { ...result, conversation: checkpoint?.conversation };
    } finally {
      flush();
    }
  }
  register(channels.generate, 8, (event, args) => {
    if (closing || runtimeMaintenance || activeGeneration) throw new Error('Wait for the current generation or runtime operation to finish.');
    const operation: ActiveGeneration = { id: modelId(args[4]), stopped: false };
    activeGeneration = operation;
    operation.finished = generate(event, args, operation).finally(() => { activeGeneration = undefined; });
    return operation.finished;
  });
  register(channels.cancel, 1, (_event, [requested]) => {
    if (activeGeneration && requested === activeGeneration.id) { activeGeneration.stopped = true; engine.cancel(); }
    else if (!activeGeneration && runtimeMaintenance && requested === undefined) engine.cancel();
  });
}

async function openWorkspace(): Promise<void> {
  const dataPath = app.getPath('userData');
  await mkdir(dataPath, { recursive: true });
  const db = new WorkspaceDatabase(join(dataPath, 'workspace.sqlite'));
  database = db;
  const runtimeRoot = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources');
  runtime = new RuntimeManager(join(runtimeRoot, 'llama', `${process.platform}-${process.arch}`, runtimeName(process.platform)), dataPath);
  const protectedPaths = await Promise.all([dataPath, runtimeRoot].map((path) => realpath(path).catch(() => path)));
  if (app.isPackaged) protectedPaths.push(await realpath(join(process.resourcesPath, '..')));
  const library = new ModelLibrary(db, protectedPaths);
  registerSetup(db, library, runtime);

  protocol.handle('localllm', async (request) => {
    const url = new URL(request.url);
    const asset = url.pathname;
    if (request.method !== 'GET' || url.host !== 'workspace' || url.username || url.password || url.search ||
        (asset !== '/index.html' && !/^\/assets\/[\w.-]+\.(?:js|css|woff2|png|ico)$/.test(asset))) {
      return new Response(null, { status: 404 });
    }
    const file = await net.fetch(pathToFileURL(join(__dirname, 'renderer', asset)).href);
    const headers = new Headers(file.headers);
    headers.set('Content-Security-Policy', policy);
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Permissions-Policy', 'microphone=(self), camera=(), display-capture=()');
    return new Response(file.body, { status: file.status, headers });
  });
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    const types = 'mediaTypes' in details ? details.mediaTypes : undefined;
    callback(permission === 'media' && contents === window?.webContents && details.isMainFrame && details.requestingUrl === desktopUrl &&
      types?.length === 1 && types[0] === 'audio' && Date.now() < (microphone?.until ?? 0));
  });
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) =>
    permission === 'media' && contents === window?.webContents && details.isMainFrame && details.requestingUrl === desktopUrl &&
    details.mediaType === 'audio' && Date.now() < (microphone?.until ?? 0));
  session.defaultSession.on('will-download', (event) => event.preventDefault());

  let recoveredWorkspace = false;
  ipcMain.handle(channels.status, async (event, ...args: unknown[]): Promise<DesktopStatus> => {
    requireWorkspace(event);
    if (args.length) throw new Error('Unexpected arguments.');
    const disk = await statfs(dataPath);
    const processors = cpus();
    return {
      version: app.getVersion(), os: version(), architecture: arch(),
      electron: process.versions.electron, node: process.versions.node, sqlite: db.getVersion(),
      processor: processors[0]?.model.trim() ?? 'Unavailable', logicalCores: processors.length,
      memoryBytes: totalmem(), dataFreeBytes: disk.bavail * disk.bsize, theme: db.getTheme(), recoveredWorkspace,
    };
  });
  ipcMain.handle(channels.theme, (event, ...args: unknown[]) => {
    requireWorkspace(event);
    if (args.length !== 1 || !themes.some((theme) => theme === args[0])) throw new Error('Invalid appearance setting.');
    db.setTheme(args[0] as Theme);
  });

  window = new BrowserWindow({
    show: false, title: application.name, width: 1140, height: 760, minWidth: 660, minHeight: 430,
    backgroundColor: '#09090b', autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, webSecurity: true, webviewTag: false,
    },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-frame-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('render-process-gone', () => {
    if (closing) return;
    recoveredWorkspace = true;
    microphone = undefined;
    speech.cancel();
    speech.cancelRecognition();
    const current = activeGeneration;
    if (current) {
      current.interrupted = true;
      current.stopped = true;
    }
    runtime?.cancel();
    db.logInference(current?.id ?? null, { reason: 'interrupted' });
    void Promise.resolve(current?.finished).catch(() => undefined).then(() => {
      if (!closing && window && !window.isDestroyed()) window.webContents.reload();
    });
  });
  window.once('ready-to-show', () => window?.show());
  await window.loadURL(desktopUrl);
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (closing) return;
    closing = true;
    activeDownload?.abort(new Error('LocalLLM is closing.'));
    activeRelocation?.abort(new Error('LocalLLM is closing.'));
    speech.cancel();
    speech.cancelRecognition();
    microphone = undefined;
    if (!runtime) return;
    event.preventDefault();
    if (activeGeneration) activeGeneration.stopped = true;
    const pending = activeGeneration?.finished;
    void Promise.allSettled([runtime.stop(), activeTask, pending]).finally(() => app.quit());
  });
  app.on('will-quit', () => database?.close());
  void app.whenReady().then(openWorkspace).catch((error: unknown) => {
    dialog.showErrorBox('LocalLLM could not open', error instanceof Error ? error.message : String(error));
    app.quit();
  });
} else {
  app.quit();
}
