import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, session, shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { mkdir, open, realpath, statfs, writeFile } from 'node:fs/promises';
import { arch, cpus, totalmem, version } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { channels, desktopUrl, themes } from '../shared/desktop';
import type { ChatMessage, DesktopStatus, GenerationResult, GenerationUpdate, ProfileInput, SetupStatus, Theme } from '../shared/desktop';
import { safeExternalUrl } from '../shared/external-url';
import { generationSettings, validateGeneration } from './generation';
import { WorkspaceDatabase } from './database';
import { ModelCatalog } from './catalog';
import { starterDownload } from './download';
import type { ModelDownload } from './download';
import { ModelLibrary, volumes } from './library';
import { RuntimeManager } from './runtime';

app.setName('localllm');
app.setAppUserModelId('io.github.rishabhvish207.localllm');
protocol.registerSchemesAsPrivileged([
  { scheme: 'localllm', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
let window: BrowserWindow | undefined;
let database: WorkspaceDatabase | undefined;
let runtime: RuntimeManager | undefined;
let activeTask: Promise<unknown> | undefined;
let activeDownload: AbortController | undefined;
let activeRelocation: AbortController | undefined;
interface ActiveGeneration { id: string; stopped: boolean; finished?: Promise<GenerationResult> }
let activeGeneration: ActiveGeneration | undefined;
let runtimeMaintenance = false;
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

function chatMessages(input: unknown): ChatMessage[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 40) throw new Error('Send between 1 and 40 messages in a request.');
  const messages = input.map((value): ChatMessage => {
    if (!value || !['user', 'assistant'].includes(value.role) || typeof value.content !== 'string' || !value.content.trim() || value.content.length > 16_000) {
      throw new Error('The conversation contains an invalid message.');
    }
    return { role: value.role, content: value.content };
  });
  if (messages.at(-1)?.role !== 'user' || messages.reduce((total, message) => total + message.content.length, 0) > 32_000) {
    throw new Error('Send a user message with a shorter conversation.');
  }
  return messages;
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
  register(channels.setup, 0, async (): Promise<SetupStatus> => {
    const [storage, disks, models, runtimeStatus] = await Promise.all([library.status(), volumes(), library.list(), engine.status()]);
    const setup = db.getSetting('completedSetup');
    return { defaultParent, library: storage, disks, models, runtime: runtimeStatus, completed: setup !== undefined, relocation: library.relocationStatus(),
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
    return library.remove(model);
  }));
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
  }));
  register(channels.chats, 1, (_event, [query]) => {
    if (typeof query !== 'string' || query.length > 100) throw new Error('Invalid chat search.');
    return db.conversations.list(query.trim());
  });
  register(channels.chat, 1, (_event, [id]) => db.conversations.open(modelId(id)));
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
  register(channels.saveGenerationSettings, 1, (_event, [value]) => {
    const validated = validateGeneration(value);
    db.setSetting('generation', JSON.stringify(validated));
    return validated;
  });
  register(channels.openLink, 1, (_event, [value]) => {
    const link = safeExternalUrl(value);
    if (!link) throw new Error('Choose a valid HTTPS link without credentials or a custom port.');
    return shell.openExternal(link);
  });
  register(channels.copyText, 1, (_event, [value]) => {
    if (typeof value !== 'string' || value.length > 1024 ** 2) throw new Error('Text exceeds the clipboard limit.');
    clipboard.writeText(value);
  });
  async function generate(event: IpcMainInvokeEvent, [id, history, saveTo, profileId]: unknown[], operation: ActiveGeneration): Promise<GenerationResult> {
    const input = chatMessages(history);
    const prompt = input.at(-1)!;
    const savedId = saveTo === null || saveTo === 'new' ? undefined : modelId(saveTo);
    const profile = profileId === null ? undefined : db.profiles.get(modelId(profileId));
    const base = savedId ? db.conversations.recent(savedId) : saveTo === null ? input.slice(0, -1) : [];
    const messages = [...base, prompt];
    if (profile?.instructions) messages.unshift({ role: 'system', content: profile.instructions });
    const model = await library.get(modelId(id));
    if (closing || operation.stopped) return { answer: '', reasoning: '', completion: { reason: 'stopped' } };
    const settings = generationSettings(db.getSetting('generation'));
    const checkpoint = saveTo === null ? undefined : db.conversations.beginExchange(savedId, model.id, prompt.content, profile?.id ?? null);
    const sender = event.sender;
    const pending = { answer: '', reasoning: '' };
    const accumulated = { answer: '', reasoning: '' };
    let next = 0;
    let nextCheckpoint = performance.now() + 850;
    const notify = (update: GenerationUpdate) => {
      if (!sender.isDestroyed()) sender.send(channels.delta, { ...update, operationId: operation.id });
    };
    const flush = () => {
      for (const type of ['answer', 'reasoning'] as const) {
        if (pending[type]) notify({ type, text: pending[type] });
        pending[type] = '';
      }
    };
    try {
      const result = await engine.chat(model.path, model.bytes, messages, (update) => {
        if (update.type === 'status' || update.type === 'metrics') { notify(update); return; }
        pending[update.type] += update.text;
        accumulated[update.type] += update.text;
        const now = performance.now();
        if (checkpoint && now >= nextCheckpoint) {
          db.conversations.updateExchange(checkpoint.conversation.id, checkpoint.ordinal, { ...accumulated, completion: { reason: 'interrupted' } });
          nextCheckpoint = now + 850;
        }
        if (now >= next) { next = now + 40; flush(); }
      }, { ...settings, temperature: profile?.temperature ?? settings.temperature }, model.metadata?.contextLength);
      if (checkpoint) db.conversations.updateExchange(checkpoint.conversation.id, checkpoint.ordinal, result);
      db.logInference(operation.id, result.completion);
      return { ...result, conversation: checkpoint?.conversation };
    } finally {
      flush();
    }
  }
  register(channels.generate, 5, (event, args) => {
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
  runtime = new RuntimeManager(join(runtimeRoot, 'llama', `${process.platform}-${process.arch}`, 'llama-server.exe'), dataPath);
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
    return new Response(file.body, { status: file.status, headers });
  });
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.on('will-download', (event) => event.preventDefault());

  ipcMain.handle(channels.status, async (event, ...args: unknown[]): Promise<DesktopStatus> => {
    requireWorkspace(event);
    if (args.length) throw new Error('Unexpected arguments.');
    const disk = await statfs(dataPath);
    const processors = cpus();
    return {
      version: app.getVersion(), os: version(), architecture: arch(),
      electron: process.versions.electron, node: process.versions.node, sqlite: db.getVersion(),
      processor: processors[0]?.model.trim() ?? 'Unavailable', logicalCores: processors.length,
      memoryBytes: totalmem(), dataFreeBytes: disk.bavail * disk.bsize, theme: db.getTheme(),
    };
  });
  ipcMain.handle(channels.theme, (event, ...args: unknown[]) => {
    requireWorkspace(event);
    if (args.length !== 1 || !themes.some((theme) => theme === args[0])) throw new Error('Invalid appearance setting.');
    db.setTheme(args[0] as Theme);
  });

  window = new BrowserWindow({
    show: false, title: 'LocalLLM', width: 1140, height: 760, minWidth: 700, minHeight: 540,
    backgroundColor: '#131416', autoHideMenuBar: true,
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
    db.logInference(activeGeneration?.id ?? null, { reason: 'interrupted' });
    if (activeGeneration) activeGeneration.stopped = true;
    runtime?.cancel();
    if (!closing && window && !window.isDestroyed()) window.webContents.reload();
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
