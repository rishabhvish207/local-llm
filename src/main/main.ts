import { app, BrowserWindow, dialog, ipcMain, net, protocol, session } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { mkdir, realpath, statfs } from 'node:fs/promises';
import { arch, cpus, totalmem, version } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { channels, desktopUrl, themes } from '../shared/desktop';
import type { ChatMessage, DesktopStatus, SetupStatus, Theme } from '../shared/desktop';
import { WorkspaceDatabase } from './database';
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
let closing = false;

function exclusive<T>(action: () => Promise<T>): Promise<T> {
  if (activeTask || closing) throw new Error('Wait for the current workspace operation to finish.');
  const task = action().finally(() => { activeTask = undefined; });
  activeTask = task;
  return task;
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
  if (typeof input !== 'string' || !/^[\da-f-]{36}$/i.test(input)) throw new Error('Invalid model identifier.');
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

function registerSetup(db: WorkspaceDatabase, library: ModelLibrary, engine: RuntimeManager) {
  const defaultParent = app.getPath('documents');
  let candidate: string | undefined;
  register(channels.setup, 0, async (): Promise<SetupStatus> => {
    const [storage, disks, models, runtimeStatus] = await Promise.all([library.status(), volumes(), library.list(), engine.status()]);
    const setup = db.getSetting('completedSetup');
    return { defaultParent, library: storage, disks, models, runtime: runtimeStatus, completed: setup !== undefined,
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
  register(channels.importModel, 1, (_event, [source]) => exclusive(async () => {
    if (source !== 'copy' && source !== 'reference') throw new Error('Choose copy or reference.');
    const result = await dialog.showOpenDialog(window!, { title: 'Import a local GGUF model', properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'GGUF models', extensions: ['gguf'] }] });
    return result.canceled || !result.filePaths[0] ? undefined : library.import(result.filePaths[0], source);
  }));
  register(channels.download, 0, ({ sender }) => exclusive(async () => {
    const controller = new AbortController();
    activeDownload = controller;
    try {
      return await library.installStarter(controller.signal, (progress) => {
        if (!sender.isDestroyed()) sender.send(channels.downloadProgress, progress);
      });
    } finally {
      activeDownload = undefined;
    }
  }));
  register(channels.cancelDownload, 0, () => activeDownload?.abort(new Error('Download stopped. Select Download starter model to retry.')));
  register(channels.removeModel, 1, (_event, [id]) => exclusive(async () => {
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
  register(channels.finishSetup, 1, (_event, [id]) => exclusive(async () => {
    const storage = await library.status();
    if (!storage?.space) throw new Error('Confirm a usable model library to finish setup.');
    if (id === undefined) { db.setSetting('completedSetup', 'limited'); return; }
    const model = await library.get(modelId(id));
    if (closing) throw new Error('LocalLLM is closing.');
    const reply = await engine.chat(model.path, model.bytes, [{ role: 'user', content: 'Write a short greeting.' }], () => {}, 32);
    if (!reply.trim()) throw new Error('The runtime loaded the model but its test reply was empty. Try again or choose another model.');
    db.setSetting('completedSetup', model.id);
  }));
  register(channels.generate, 2, (event, [id, history]) => exclusive(async () => {
    const messages = chatMessages(history);
    const model = await library.get(modelId(id));
    if (closing) throw new Error('LocalLLM is closing.');
    const sender = event.sender;
    let pending = '';
    let next = 0;
    const flush = () => {
      if (pending && !sender.isDestroyed()) sender.send(channels.delta, pending);
      pending = '';
    };
    try {
      return await engine.chat(model.path, model.bytes, messages, (text) => {
        pending += text;
        if (performance.now() < next) return;
        next = performance.now() + 40;
        flush();
      });
    } finally {
      flush();
    }
  }));
  register(channels.cancel, 0, () => engine.cancel());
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
    if (!runtime) return;
    event.preventDefault();
    void runtime.stop().then(() => activeTask?.catch(() => undefined)).finally(() => app.quit());
  });
  app.on('will-quit', () => database?.close());
  void app.whenReady().then(openWorkspace).catch((error: unknown) => {
    dialog.showErrorBox('LocalLLM could not open', error instanceof Error ? error.message : String(error));
    app.quit();
  });
} else {
  app.quit();
}
