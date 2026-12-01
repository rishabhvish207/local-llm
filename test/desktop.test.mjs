import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron } from 'playwright';

test('Windows executable loads the sandboxed workspace and persists SQLite settings across restart', { timeout: 45_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-desktop-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: 'Set up LocalLLM' }).waitFor();
    const status = await page.evaluate(() => window.localLLM.status());
    assert.match(status.node, /^24\./);
    assert.match(status.sqlite, /^3\./);
    assert.ok(status.dataFreeBytes > 0);
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    assert.equal(await page.evaluate(() => typeof window.process), 'undefined');
    assert.equal(await page.evaluate(() => 'invoke' in window.localLLM || 'ipcRenderer' in window.localLLM), false);
    const windowOptions = await app.evaluate(({ BrowserWindow }) => {
      const webPreferences = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
      return [webPreferences.sandbox, webPreferences.contextIsolation, webPreferences.nodeIntegration];
    });
    assert.deepEqual(windowOptions, [true, true, false]);
    assert.equal(await page.evaluate(() => window.open('https://example.invalid') === null), true);
    await assert.rejects(page.evaluate(() => window.localLLM.setTheme({ theme: 'light' })), /Invalid appearance setting/);
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Appearance').selectOption('light');
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    await page.getByRole('spinbutton', { name: 'Maximum output tokens' }).fill('1200');
    await page.getByRole('button', { name: 'Save generation settings' }).click();
    await page.getByText('Generation settings saved.', { exact: true }).waitFor();
    console.log(`packaged runtime Electron ${status.electron}, Node ${status.node}, SQLite ${status.sqlite}, ${status.os}`);
  } finally {
    await app.close();
  }

  const bytes = await readFile(join(profile, 'workspace.sqlite'));
  assert.equal(bytes.subarray(0, 16).toString(), 'SQLite format 3\u0000');
  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
    assert.equal((await page.evaluate(() => window.localLLM.status())).theme, 'light');
    assert.equal((await page.evaluate(() => window.localLLM.generationSettings())).maxTokens, 1200);
  } finally {
    await app.close();
  }
});

const modelPath = process.env.LOCALLLM_TEST_MODEL;
test('installed workspace tests inference, streams through the renderer, and preserves model ownership', { skip: !modelPath, timeout: 60_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-setup-'));
  const diskParent = await mkdtemp(join(tmpdir(), 'localllm-models-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  const selectInNativeDialog = (app, path) => app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, path);
  let app = await launch();
  let copy;
  try {
    const page = await app.firstWindow();
    await page.getByText('Runtime ready · model needed').waitFor();
    await assert.rejects(stat(join(diskParent, 'LocalLLM Models')), { code: 'ENOENT' });
    assert.ok((await page.evaluate(() => window.localLLM.setup())).disks.some((disk) => disk.freeBytes > 0));
    await selectInNativeDialog(app, diskParent);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    await selectInNativeDialog(app, resolve(modelPath));
    await page.getByRole('button', { name: 'Copy GGUF into library' }).click();
    await page.getByRole('button', { name: 'Run inference test' }).click();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    const setup = await page.evaluate(() => window.localLLM.setup());
    copy = setup.models.find((entry) => entry.id === setup.verifiedModel);
    assert.equal(copy.source, 'copy');
    assert.equal(copy.ggufVersion, 3);
    assert.equal(copy.metadata.architecture, 'llama');
    assert.equal(copy.metadata.quantization, 'Q4_K_M');
    assert.ok(copy.metadata.contextLength > 0);
    assert.equal(copy.bytes, (await stat(modelPath)).size);
    assert.equal((await stat(copy.path)).size, copy.bytes);
    assert.equal(setup.runtime.phase, 'ready');
    await page.getByRole('button', { name: 'Profiles', exact: true }).click();
    await page.getByRole('button', { name: 'Coder', exact: true }).click();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Friendly guide');
    await page.getByRole('textbox', { name: 'System instructions' }).fill('Use a friendly tone and keep greetings short.');
    await page.getByRole('spinbutton', { name: 'Temperature' }).fill('0.25');
    await page.getByRole('combobox', { name: 'Default model' }).selectOption(copy.id);
    await page.getByRole('button', { name: 'Save profile' }).click();
    await page.getByRole('button', { name: 'Duplicate Friendly guide' }).click();
    await page.getByRole('heading', { name: 'Friendly guide (copy)', exact: true }).waitFor();
    await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Alternate guide');
    await page.getByRole('button', { name: 'Save profile' }).click();
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
    await page.getByRole('button', { name: 'Delete Alternate guide' }).click();
    await page.getByRole('heading', { name: 'Alternate guide', exact: true }).waitFor({ state: 'detached' });
    const profileBeforeExport = (await page.evaluate(() => window.localLLM.profiles()))[0];
    const profileExport = join(diskParent, 'profile.json');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, profileExport);
    await page.getByRole('button', { name: 'Export Friendly guide' }).click();
    await page.getByRole('button', { name: 'Import profile' }).isEnabled();
    await selectInNativeDialog(app, profileExport);
    await page.getByRole('button', { name: 'Import profile' }).click();
    await page.waitForFunction(async () => (await window.localLLM.profiles()).length === 2);
    const imported = (await page.evaluate(() => window.localLLM.profiles())).find(({ id }) => id !== profileBeforeExport.id);
    assert.deepEqual({ ...imported, id: profileBeforeExport.id }, profileBeforeExport);
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByRole('combobox', { name: 'AI profile' }).selectOption(profileBeforeExport.id);
    await app.evaluate(() => {
      const passthrough = globalThis.fetch;
      globalThis.fetch = (resource, config) => {
        if (typeof resource === 'string' && resource.endsWith('/v1/chat/completions')) {
          globalThis.testInferencePayload = JSON.parse(config.body);
        }
        return passthrough(resource, config);
      };
    });
    await page.evaluate(() => {
      window.testChunks = [];
      window.localLLM.onDelta((update) => { if (update.type === 'answer') window.testChunks.push(update.text); });
    });
    await page.getByRole('textbox', { name: 'Message' }).fill('Write a short greeting.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    assert.ok((await page.evaluate(() => window.testChunks.join(''))).trim());
    assert.match(await page.getByRole('region', { name: 'Conversation' }).textContent(), /Local model/);
    assert.equal((await page.evaluate(() => window.localLLM.chats(''))).length, 1);
    const actualPayload = await app.evaluate(() => globalThis.testInferencePayload);
    assert.deepEqual(actualPayload.messages[0], { role: 'system', content: profileBeforeExport.instructions });
    assert.equal(actualPayload.temperature, 0.25);
    await page.evaluate(() => {
      const unsubscribe = window.localLLM.onDelta((update) => {
        if (update.type !== 'answer') return;
        unsubscribe(); void window.localLLM.cancel(update.operationId);
      });
    });
    await page.getByRole('textbox', { name: 'Message' }).fill('Write a detailed story about a cat living in a busy city.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('status').getByText('Stopped', { exact: true }).waitFor();
    const [chat] = await page.evaluate(() => window.localLLM.chats(''));
    const history = await page.evaluate((id) => window.localLLM.chat(id), chat.id);
    assert.equal(history.messages.at(-1).generation.reason, 'stopped');
    assert.ok(history.messages.at(-1).content.length > 0);
  } finally { await app.close(); }

  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    const reopened = await page.evaluate(() => window.localLLM.setup());
    assert.equal(reopened.verifiedModel, copy.id);
    assert.equal(reopened.runtime.phase, 'idle');
    await page.getByRole('button', { name: 'Write a short greeting.', exact: true }).click();
    await page.getByRole('region', { name: 'Conversation' }).getByText('Write a short greeting.', { exact: true }).waitFor();
    const saved = await page.evaluate(() => window.localLLM.chats(''));
    assert.equal((await page.evaluate((id) => window.localLLM.chat(id), saved[0].id)).messages.length, 4);
    assert.equal(await page.getByRole('combobox', { name: 'AI profile' }).inputValue(), saved[0].profileId);
    await page.getByRole('textbox', { name: 'Message' }).fill('Say hello in one sentence.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    assert.match(await page.getByRole('region', { name: 'Conversation' }).textContent(), /Local model/);
    assert.equal((await page.evaluate((id) => window.localLLM.chat(id), saved[0].id)).messages.length, 6);
    await page.getByRole('button', { name: 'Rename' }).click();
    await page.getByRole('textbox', { name: 'Chat title' }).fill('Greeting practice');
    await page.getByRole('button', { name: 'Save title' }).click();
    await page.getByRole('button', { name: 'Pin', exact: true }).click();
    await page.getByRole('button', { name: 'Unpin', exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.localLLM.chats('Say hello')))[0].title, 'Greeting practice');
    await page.getByRole('button', { name: 'Temporary chat' }).click();
    await page.getByRole('textbox', { name: 'Message' }).fill('Write a temporary greeting.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    assert.equal((await page.evaluate(() => window.localLLM.chats('temporary greeting'))).length, 0);
    await app.evaluate(() => {
      const passthrough = globalThis.fetch;
      globalThis.fetch = (url, options) => url.endsWith('/v1/chat/completions')
        ? passthrough(url, { ...options, body: JSON.stringify({ ...JSON.parse(options.body), ignore_eos: true }) }) : passthrough(url, options);
    });
    await page.evaluate(async () => window.localLLM.saveGenerationSettings({ ...await window.localLLM.generationSettings(), maxTokens: 16 }));
    await page.getByRole('textbox', { name: 'Message' }).fill('List many different birds.');
    await page.getByRole('textbox', { name: 'Message' }).press('Enter');
    await page.getByText('Output limit reached', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Continue', exact: true }).isVisible(), true);
    assert.equal(await page.getByText('Thinking', { exact: true }).count(), 0);

    const fixture = '# Rendered heading\n\n**Bold** and *italic*\n\n| Model | Value |\n| --- | --- |\n| Local | 1 |\n\n```js\nconst test = 7;\n```\n\n[Safe](https://example.com) [Unsafe](javascript:alert%281%29)\n\n<script>window.injection = true</script>\n\n![no fetch](https://example.com/image.png)';
    await app.evaluate(({ app }, body) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const path = process.getBuiltinModule('node:path');
      const db = new DatabaseSync(path.join(app.getPath('userData'), 'workspace.sqlite'));
      try { db.prepare("UPDATE messages SET content=? WHERE conversationId=(SELECT id FROM conversations WHERE title='Greeting practice') AND ordinal=2").run(body); }
      finally { db.close(); }
    }, fixture);
    await page.getByRole('button', { name: /Greeting practice/ }).click();
    await page.getByRole('heading', { name: 'Rendered heading' }).waitFor();
    assert.equal(await page.getByRole('table').count(), 1);
    assert.equal(await page.locator('.hljs-keyword').textContent(), 'const');
    assert.equal(await page.getByRole('link', { name: 'Unsafe' }).count(), 0);
    assert.equal(await page.locator('.markdown img').count(), 0);
    assert.equal(await page.evaluate(() => typeof window.injection), 'undefined');
    await assert.rejects(page.evaluate(() => window.localLLM.openLink('file:///C:/Windows/')), /valid HTTPS/);
    await page.getByRole('button', { name: 'Copy code', exact: true }).click();
    assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /const test = 7;/);
    await page.getByRole('button', { name: 'Hide history' }).click();
    await page.getByRole('button', { name: 'Show history' }).click();
    if (process.env.LOCALLLM_SCREENSHOTS === '1') {
      const target = resolve('.cache/review-screenshots');
      await mkdir(target, { recursive: true });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 700));
      await page.screenshot({ path: join(target, 'chat-dark.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await page.screenshot({ path: join(target, 'chat-light.png') });
    }
    await page.getByRole('button', { name: 'Models' }).click();
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
    await page.getByRole('button', { name: `Remove ${copy.name}` }).click();
    await page.getByText('Removed a 100.6 MiB model file.').waitFor();
    await assert.rejects(stat(copy.path), { code: 'ENOENT' });
    await selectInNativeDialog(app, resolve(modelPath));
    await page.getByRole('button', { name: 'Reference original GGUF' }).click();
    await page.getByText(/External reference ·/).waitFor();
    await page.getByRole('button', { name: `Remove ${copy.name}` }).click();
    await page.getByText('Removed the model registration.').waitFor();
    assert.equal((await stat(modelPath)).size, copy.bytes);
  } finally { await app.close(); }
});

const reasoningModel = process.env.LOCALLLM_TEST_REASONING;
test('packaged Qwen chat shows genuine reasoning separately and restores it', { skip: !reasoningModel, timeout: 90_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-reasoning-'));
  const storage = await mkdtemp(join(tmpdir(), 'localllm-reasoning-storage-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  let app = await launch();
  try {
    const page = await app.firstWindow();
    const choose = (path) => app.evaluate(({ dialog }, value) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [value] });
    }, path);
    await choose(storage);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    await choose(reasoningModel);
    await page.getByRole('button', { name: 'Reference original GGUF' }).click();
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('textbox', { name: 'Message' }).fill('What is seven times eight?');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    const [saved] = await page.evaluate(() => window.localLLM.chats(''));
    const result = (await page.evaluate((id) => window.localLLM.chat(id), saved.id)).messages.at(-1);
    assert.ok(result.reasoning?.trim());
    assert.ok(result.content.trim());
    assert.doesNotMatch(result.content, /<\/?think>/i);
    console.log(`Real Qwen3 result: reasoning chars=${result.reasoning.length}, answer chars=${result.content.length}, reason=${result.generation.reason}`);
  } finally { await app.close(); }
  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'What is seven times eight?', exact: true }).click();
    await page.locator('details.reasoning summary').getByText('Thinking', { exact: true }).waitFor();
    assert.equal(await page.locator('details.reasoning').evaluate((element) => element.open), false);
    await page.locator('details.reasoning summary').click();
    assert.equal(await page.locator('details.reasoning').evaluate((element) => element.open), true);
  } finally { await app.close(); }
});

test('starter download writes actual bytes, cancels, retries and verifies the GGUF', {
  skip: process.env.LOCALLLM_TEST_DOWNLOAD !== '1', timeout: 120_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-download-profile-'));
  const diskParent = await mkdtemp(join(tmpdir(), 'localllm-download-models-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(90_000);
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, diskParent);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    await page.evaluate(() => {
      window.downloadEvidence = [];
      window.localLLM.onDownloadProgress((event) => window.downloadEvidence.push(event));
      const stopListening = window.localLLM.onDownloadProgress(({ receivedBytes, totalBytes }) => {
        if (receivedBytes >= 128 * 1024 && receivedBytes < totalBytes) {
          stopListening();
          void window.localLLM.cancelDownload();
        }
      });
    });
    const download = page.getByRole('button', { name: 'Download starter model' });
    await download.click();
    await page.getByText(/Download stopped/).waitFor();
    const cancelled = await page.evaluate(() => window.localLLM.setup());
    assert.equal(cancelled.models.length, 0);
    await download.click();
    await page.getByText('Starter model installed and SHA-256 verified.').waitFor();
    const installed = await page.evaluate(() => window.localLLM.setup());
    assert.equal(installed.models.length, 1);
    assert.equal(installed.models[0].bytes, 105454432);
    assert.equal(installed.models[0].available, true);
    const progress = await page.evaluate(() => window.downloadEvidence);
    assert.ok(progress.some((event) => event.receivedBytes > 0 && event.receivedBytes < event.totalBytes));
    assert.ok(progress.some((event) => event.receivedBytes === event.totalBytes));
    console.log(`Starter GGUF: observed ${progress.length} progress events, HTTP resume=${progress.some((entry) => entry.resumed)}`);
    await page.getByRole('button', { name: 'Run inference test' }).click();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
  } finally { await app.close(); }
});

test('Hugging Face catalog shows real files and downloads the selected variant', {
  skip: process.env.LOCALLLM_TEST_CATALOG !== '1', timeout: 120_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-catalog-profile-'));
  const diskParent = await mkdtemp(join(tmpdir(), 'localllm-catalog-models-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const app = await _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(90_000);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    }, diskParent);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('button', { name: 'Open model library' }).click();
    await page.getByRole('textbox', { name: 'Search Hugging Face' }).fill('bartowski/SmolLM2-135M-Instruct-GGUF');
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const repo = page.getByRole('article').filter({ hasText: 'bartowski/SmolLM2-135M-Instruct-GGUF' });
    await repo.getByRole('button', { name: 'View GGUF files' }).click();
    const variant = repo.locator('.model-row').filter({ hasText: 'SmolLM2-135M-Instruct-Q2_K.gguf' });
    await variant.getByRole('button', { name: 'Download', exact: true }).click();
    await page.getByText('SmolLM2-135M-Instruct-Q2_K installed and SHA-256 verified.').waitFor();
    const models = (await page.evaluate(() => window.localLLM.setup())).models;
    assert.equal(models.length, 1);
    assert.equal(models[0].origin, 'https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF');
    assert.equal((await stat(models[0].path)).size, models[0].bytes);
    console.log(`Catalog variant downloaded and registered (${models[0].bytes} bytes)`);
  } finally { await app.close(); }
});

test('model relocation resumes after an unavailable source and an app restart', {
  skip: !modelPath, timeout: 60_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-move-profile-'));
  const diskParent = await mkdtemp(join(tmpdir(), 'localllm-move-source-'));
  const destination = await mkdtemp(join(resolve('.cache'), 'localllm-move-destination-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  let app = await launch();
  let model;
  const choose = async (file) => app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, file);
  try {
    const page = await app.firstWindow();
    await choose(diskParent);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    await choose(resolve(modelPath));
    await page.getByRole('button', { name: 'Copy GGUF into library' }).click();
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('button', { name: 'Models', exact: true }).click();
    const initial = await page.evaluate(() => window.localLLM.setup());
    model = initial.models[0];
    await choose(destination);
    await rename(model.path, `${model.path}.held`);
    try {
      await page.getByRole('button', { name: 'Move library', exact: true }).click();
      await page.getByRole('button', { name: 'Resume library move' }).waitFor();
      const interrupted = await page.evaluate(() => window.localLLM.setup());
      assert.equal(interrupted.library.path, initial.library.path);
      assert.equal(interrupted.models[0].available, false);
      assert.equal(interrupted.relocation.destination, join(destination, 'LocalLLM Models'));
    } finally {
      await rename(`${model.path}.held`, model.path);
    }
  } finally { await app.close(); }

  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Models', exact: true }).click();
    await page.getByRole('button', { name: 'Resume library move' }).click();
    await page.getByText('Model library moved and verified.').waitFor();
    const setup = await page.evaluate(() => window.localLLM.setup());
    assert.equal(setup.library.path, join(destination, 'LocalLLM Models'));
    assert.equal(setup.relocation, undefined);
    assert.equal(setup.models[0].id, model.id);
    assert.equal((await stat(setup.models[0].path)).size, model.bytes);
    await assert.rejects(stat(model.path), { code: 'ENOENT' });
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByRole('textbox', { name: 'Message' }).fill('Say hello.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    assert.match(await page.getByRole('region', { name: 'Conversation' }).textContent(), /Local model/);
    console.log(`Resumed real GGUF relocation from ${model.path.slice(0, 3)} to ${setup.models[0].path.slice(0, 3)}`);
  } finally { await app.close(); }
});
