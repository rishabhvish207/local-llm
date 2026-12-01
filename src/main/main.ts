import { app, BrowserWindow, dialog, ipcMain, net, protocol, session } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { mkdir, statfs } from 'node:fs/promises';
import { arch, cpus, totalmem, version } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { channels, desktopUrl, themes } from '../shared/desktop';
import type { DesktopStatus, Theme } from '../shared/desktop';
import { WorkspaceDatabase } from './database';

app.setName('localllm');
app.setAppUserModelId('io.github.rishabhvish207.localllm');
protocol.registerSchemesAsPrivileged([
  { scheme: 'localllm', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const policy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
let window: BrowserWindow | undefined;
let database: WorkspaceDatabase | undefined;

function requireWorkspace(event: IpcMainInvokeEvent): void {
  if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || event.senderFrame?.url !== desktopUrl) {
    throw new Error('Request rejected outside the LocalLLM workspace.');
  }
}

async function openWorkspace(): Promise<void> {
  const dataPath = app.getPath('userData');
  await mkdir(dataPath, { recursive: true });
  const db = new WorkspaceDatabase(join(dataPath, 'workspace.sqlite'));
  database = db;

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
  app.on('will-quit', () => database?.close());
  void app.whenReady().then(openWorkspace).catch((error: unknown) => {
    dialog.showErrorBox('LocalLLM could not open', error instanceof Error ? error.message : String(error));
    app.quit();
  });
} else {
  app.quit();
}
