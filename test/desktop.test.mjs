import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rename, stat, statfs, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { crc32, deflateRawSync } from 'node:zlib';
import { _electron } from 'playwright';

async function chatAction(page, action) {
  await page.locator('.sidebar-chat[data-selected="true"] .sidebar-menu-button').click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

async function retryTransfer(page, success, start, tries = 3) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    await start.click();
    const result = await Promise.race([
      page.getByText(success, { exact: true }).waitFor({ timeout: 180_000 }).then(() => ({ ok: true })),
      page.getByRole('alert').waitFor({ timeout: 180_000 }).then(async () => ({ error: await page.getByRole('alert').textContent() })),
    ]);
    if (result.ok) return;
    console.log(`Live transfer attempt ${attempt}: ${result.error}`);
    if (attempt === tries) assert.fail(result.error);
  }
}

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
    await page.getByLabel('Appearance', { exact: true }).selectOption('light');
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

function wordFixture(body) {
  const types = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
  const relation = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
  const parts = [
    ['[Content_Types].xml', types], ['_rels/.rels', relation], ['word/document.xml', body],
  ];
  const local = [];
  const directory = [];
  let offset = 0;
  for (const [name, xml] of parts) {
    const key = Buffer.from(name);
    const contents = Buffer.from(xml);
    const compressed = deflateRawSync(contents);
    const checksum = crc32(contents);
    const file = Buffer.alloc(30);
    file.writeUInt32LE(0x04034b50);
    file.writeUInt16LE(20, 4);
    file.writeUInt16LE(8, 8);
    file.writeUInt32LE(checksum, 14);
    file.writeUInt32LE(compressed.length, 18);
    file.writeUInt32LE(contents.length, 22);
    file.writeUInt16LE(key.length, 26);
    local.push(file, key, compressed);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    file.copy(entry, 6, 4, 28);
    entry.writeUInt32LE(offset, 42);
    directory.push(entry, key);
    offset += file.length + key.length + compressed.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, entries, end]);
}

const modelPath = process.env.LOCALLLM_TEST_MODEL;
test('installed workspace tests inference, streams through the renderer, and preserves model ownership', { skip: !modelPath, timeout: 90_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-setup-'));
  const diskParent = await mkdtemp(join(tmpdir(), 'localllm-models-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  const selectInNativeDialog = (app, path) => app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: Array.isArray(file) ? file : [file] });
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
    const disk = await statfs(setup.library.path);
    assert.equal(setup.library.space.totalBytes, disk.blocks * disk.bsize);
    assert.equal(setup.library.usage.managedBytes, copy.bytes);
    assert.equal(setup.library.usage.externalBytes, 0);
    assert.equal(setup.runtime.phase, 'ready');
    await page.getByRole('button', { name: 'Profiles', exact: true }).click();
    for (const name of ['Coder', 'Tutor', 'Researcher', 'Writer', 'Roleplay']) {
      assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0);
    }
    await page.getByRole('button', { name: 'Create profile', exact: true }).click();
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
    await page.getByRole('button', { name: 'Models', exact: true }).click();
    await page.getByRole('button', { name: `Configure ${copy.name}`, exact: true }).click();
    await page.getByRole('spinbutton', { name: 'Context window' }).fill('3072');
    await page.getByRole('spinbutton', { name: 'CPU threads' }).fill('2');
    await page.getByRole('spinbutton', { name: 'Maximum output tokens' }).fill('1200');
    await page.getByRole('spinbutton', { name: 'Top K', exact: true }).fill('23');
    await page.getByRole('spinbutton', { name: 'Sampling seed' }).fill('12345');
    await page.getByRole('button', { name: 'Save generation settings' }).click();
    await page.getByText('Generation settings saved.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.getByRole('combobox', { name: 'AI profile' }).selectOption(profileBeforeExport.id);
    await app.evaluate(() => {
      const passthrough = globalThis.fetch;
      const childProcess = process.getBuiltinModule('node:child_process');
      const spawn = childProcess.spawn;
      childProcess.spawn = (exe, args, options) => {
        if (typeof exe === 'string' && exe.endsWith('llama-server.exe') && args?.includes('--ctx-size')) {
          globalThis.testRuntimeArgs = [args[args.indexOf('--ctx-size') + 1], args[args.indexOf('--threads') + 1]];
        }
        return spawn(exe, args, options);
      };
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
    assert.equal(actualPayload.max_tokens, 1200);
    assert.equal(actualPayload.top_k, 23);
    assert.equal(actualPayload.seed, 12345);
    assert.deepEqual(await app.evaluate(() => globalThis.testRuntimeArgs), ['3072', '2']);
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
    assert.equal((await page.evaluate((id) => window.localLLM.modelSettings(id), copy.id)).context, 3072);
    await page.getByRole('textbox', { name: 'Message' }).fill('Say hello in one sentence.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    assert.match(await page.getByRole('region', { name: 'Conversation' }).textContent(), /Local model/);
    assert.equal((await page.evaluate((id) => window.localLLM.chat(id), saved[0].id)).messages.length, 6);
    assert.equal(await page.locator('.topbar').count(), 0);
    await chatAction(page, 'Rename');
    await page.getByRole('textbox', { name: 'Chat title' }).fill('Greeting practice');
    await page.getByRole('button', { name: 'Save title' }).click();
    await chatAction(page, 'Pin');
    await page.getByRole('region', { name: 'Pinned', exact: true }).getByRole('button', { name: /Greeting practice/ }).first().waitFor();
    await page.getByRole('button', { name: 'Actions for Greeting practice', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Unpin', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Search chats', exact: true }).click();
    await page.getByRole('searchbox', { name: 'Search by title or message' }).fill('Say hello');
    await page.getByRole('dialog').getByRole('button', { name: 'Greeting practice', exact: true }).click();
    assert.equal((await page.evaluate(() => window.localLLM.chats('Say hello')))[0].title, 'Greeting practice');
    await page.getByRole('button', { name: 'Temporary chat' }).click();
    await page.getByRole('textbox', { name: 'Message' }).fill('Write a temporary greeting.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    assert.equal((await page.evaluate(() => window.localLLM.chats('temporary greeting'))).length, 0);
    await page.getByRole('button', { name: 'Benchmarks', exact: true }).click();
    await page.getByRole('button', { name: 'Run benchmark' }).click();
    await page.getByRole('heading', { name: copy.name, exact: true }).waitFor();
    const [benchmark] = await page.evaluate(() => window.localLLM.benchmarkHistory());
    assert.equal(benchmark.modelName, copy.name);
    assert.equal(benchmark.metrics.context, 3072);
    assert.ok(benchmark.metrics.outputTokens > 0);
    assert.ok(benchmark.metrics.firstTokenMs >= 0);
    assert.ok(benchmark.metrics.promptTokensPerSecond > 0);
    assert.ok(benchmark.metrics.generationTokensPerSecond > 0);
    console.log(`Packaged benchmark: ${benchmark.metrics.promptTokensPerSecond.toFixed(1)} prompt t/s, ${benchmark.metrics.generationTokensPerSecond.toFixed(1)} generation t/s.`);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'About', exact: true }).click();
    await page.getByText(/build 12900/).waitFor();
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await page.evaluate((id) => window.localLLM.saveModelSettings(id, null), copy.id);
    await app.evaluate(() => {
      const passthrough = globalThis.fetch;
      globalThis.fetch = (url, options) => {
        if (!url.endsWith('/v1/chat/completions')) return passthrough(url, options);
        const body = JSON.parse(options.body);
        globalThis.currentInferenceRequest = body;
        return passthrough(url, { ...options, body: JSON.stringify({ ...body, ignore_eos: true }) });
      };
    });
    await page.evaluate(async () => window.localLLM.saveGenerationSettings({ ...await window.localLLM.generationSettings(), maxTokens: 16 }));
    await page.getByRole('textbox', { name: 'Message' }).fill('List many different birds.');
    await page.getByRole('textbox', { name: 'Message' }).press('Shift+Enter');
    assert.match(await page.getByRole('textbox', { name: 'Message' }).inputValue(), /\n$/);
    await page.getByRole('textbox', { name: 'Message' }).press('Enter');
    await page.getByText('Output limit reached', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Continue', exact: true }).isVisible(), true);
    assert.equal(await page.getByText('Thinking', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    await page.getByText('Continue the previous answer from where it stopped.', { exact: true }).waitFor();

    const fixture = '# Rendered heading\n\n**Bold** and *italic*\n\n| Model | Value |\n| --- | --- |\n| Local | 1 |\n\n```js\nconst test = 7;\n```\n\n[Safe](https://example.com) [Unsafe](javascript:alert%281%29)\n\n<script>window.injection = true</script>\n\n![no fetch](https://example.com/image.png)';
    await app.evaluate(({ app }, body) => {
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      const path = process.getBuiltinModule('node:path');
      const db = new DatabaseSync(path.join(app.getPath('userData'), 'workspace.sqlite'));
      try { db.prepare("UPDATE messages SET content=? WHERE conversationId=(SELECT id FROM conversations WHERE title='Greeting practice') AND ordinal=2").run(body); }
      finally { db.close(); }
    }, fixture);
    await page.locator('.sidebar-chat-title').filter({ hasText: 'Greeting practice' }).click();
    await page.getByRole('heading', { name: 'Rendered heading' }).waitFor();
    assert.equal(await page.getByRole('table').count(), 1);
    assert.equal(await page.locator('.hljs-keyword').textContent(), 'const');
    assert.equal(await page.getByRole('link', { name: 'Unsafe' }).count(), 0);
    assert.equal(await page.locator('.markdown img').count(), 0);
    assert.equal(await page.evaluate(() => typeof window.injection), 'undefined');
    await assert.rejects(page.evaluate(() => window.localLLM.openLink('file:///C:/Windows/')), /valid HTTPS/);
    await page.getByRole('button', { name: 'Copy code', exact: true }).click();
    assert.match(await app.evaluate(({ clipboard }) => clipboard.readText()), /const test = 7;/);
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    if (process.env.LOCALLLM_SCREENSHOTS === '1') {
      const target = resolve('.cache/review-screenshots');
      await mkdir(target, { recursive: true });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 700));
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.screenshot({ path: join(target, 'chat-dark.png') });
      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await page.screenshot({ path: join(target, 'chat-light.png') });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(700, 460));
      const button = await page.getByRole('button', { name: 'Send', exact: true }).boundingBox();
      assert.ok(button && button.y + button.height <= await page.evaluate(() => innerHeight));
      await page.screenshot({ path: join(target, 'chat-compact.png') });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1024, 700));
    }
    const documentPath = join(diskParent, 'report.md');
    const sourceText = '# Example report\n\nProject identifier LANTERN-74.';
    await writeFile(documentPath, sourceText, 'utf8');
    const wordPath = join(diskParent, 'notes.docx');
    const unsafePath = join(diskParent, 'unsafe.docx');
    const tooLargePath = join(diskParent, 'too-long.docx');
    const wordText = 'Project name: Café & résumé.\nNext review on Tuesday.';
    const xmlStart = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>';
    const xmlEnd = '</w:t></w:r></w:p></w:body></w:document>';
    await writeFile(wordPath, wordFixture(xmlStart + 'Project name: Café &amp; résumé.</w:t></w:r></w:p><w:p><w:r><w:t>Next review on Tuesday.' + xmlEnd));
    await writeFile(unsafePath, wordFixture('<!DOCTYPE doc [<!ENTITY sample "no external lookup">]>' + xmlStart + '&sample;' + xmlEnd));
    await writeFile(tooLargePath, wordFixture(xmlStart + 'a'.repeat(8193) + xmlEnd));
    await selectInNativeDialog(app, unsafePath);
    await assert.rejects(page.evaluate(() => window.localLLM.pickAttachments()), /DOCX body could not be read/);
    await selectInNativeDialog(app, tooLargePath);
    await assert.rejects(page.evaluate(() => window.localLLM.pickAttachments()), /more than 8 KiB of text/);
    await selectInNativeDialog(app, join(diskParent, 'unsupported.pdf'));
    await assert.rejects(page.evaluate(() => window.localLLM.pickAttachments()), /PDF text extraction is unavailable/);
    await selectInNativeDialog(app, [documentPath, wordPath]);
    await page.getByRole('button', { name: 'Attach text or documents' }).click();
    await page.getByText(/notes\.docx/).waitFor();
    await page.getByText(/notes\.docx/).click();
    await page.getByText(/Next review on Tuesday\./).waitFor();
    await page.getByText(/report\.md ·/).waitFor();
    await page.getByRole('textbox', { name: 'Message' }).fill('Which identifier is listed in the attached report?');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    const original = (await page.evaluate(() => window.localLLM.chats(''))).find(({ title }) => title === 'Greeting practice');
    const originalChat = await page.evaluate((id) => window.localLLM.chat(id), original.id);
    assert.equal(originalChat.messages.at(-2).attachments[0].text, sourceText);
    assert.equal(originalChat.messages.at(-2).attachments[1].text, wordText);
    const attachedRequest = await app.evaluate(() => globalThis.currentInferenceRequest);
    assert.match(attachedRequest.messages.at(-1).content, /report\.md/);
    assert.match(attachedRequest.messages.at(-1).content, /LANTERN-74/);
    assert.match(attachedRequest.messages.at(-1).content, /notes\.docx/);
    assert.match(attachedRequest.messages.at(-1).content, /Café & résumé/);
    await page.getByRole('article').filter({ hasText: 'Which identifier is listed' }).getByRole('button', { name: 'Edit and branch' }).click();
    await page.getByRole('textbox', { name: 'Message' }).fill('Summarize the attached report.');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    const [branch] = await page.evaluate(() => window.localLLM.chats('Summarize the attached report.'));
    assert.match(branch.title, /Branch/);
    const branched = await page.evaluate((id) => window.localLLM.chat(id), branch.id);
    assert.equal(branched.messages.at(-2).attachments[0].text, sourceText);
    assert.equal((await page.evaluate((id) => window.localLLM.chat(id), original.id)).messages.at(-2).content, 'Which identifier is listed in the attached report?');
    await page.getByRole('button', { name: 'Regenerate in a branch' }).last().click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    assert.ok((await page.evaluate(() => window.localLLM.chats('Summarize the attached report.'))).length > 1);
    for (const format of ['Markdown', 'JSON']) {
      const file = join(diskParent, `export.${format === 'Markdown' ? 'md' : 'json'}`);
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, file);
      await chatAction(page, 'Export ' + format);
      await page.getByText(`Conversation exported as ${format}.`, { exact: true }).waitFor();
      const exported = await readFile(file, 'utf8');
      assert.match(exported, /LANTERN-74/);
      assert.match(exported, /Café & résumé/);
      if (format === 'JSON') assert.equal(JSON.parse(exported).version, 1);
    }
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const backupPath = join(diskParent, 'workspace-backup.json');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, backupPath);
    await page.getByRole('button', { name: 'Export backup' }).click();
    await page.getByText('Workspace backup saved.', { exact: true }).waitFor();
    const archive = JSON.parse(await readFile(backupPath, 'utf8'));
    assert.equal(archive.version, 1);
    const archived = JSON.parse(archive.payload);
    assert.equal('models' in archived, false);
    assert.ok(archived.messages.some((message) => message.attachments?.includes('LANTERN-74')));
    assert.ok(archived.benchmarks.length > 0);
    await selectInNativeDialog(app, backupPath);
    await page.getByRole('button', { name: 'Preview restore' }).click();
    await page.getByRole('heading', { name: 'Restore preview' }).waitFor();
    assert.equal(await page.getByLabel('Apply backed-up appearance and generation defaults').isChecked(), false);
    await page.getByRole('button', { name: 'Restore copies' }).click();
    await page.getByText('Workspace backup restored.', { exact: true }).waitFor();
    const restoredChats = await page.evaluate(() => window.localLLM.chats(''));
    assert.ok(restoredChats.some(({ title }) => title.endsWith('(restored)')));
    assert.ok(restoredChats.some(({ id }) => id === original.id));
    const restored = restoredChats.find(({ title }) => title.endsWith('(restored)'));
    await page.getByRole('button', { name: 'Actions for ' + restored.title, exact: true }).click();
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
    await page.getByRole('menuitem', { name: 'Delete chat', exact: true }).click();
    await page.waitForFunction(async (id) => !(await window.localLLM.chats('')).some((chat) => chat.id === id), restored.id);
    assert.ok((await page.evaluate(() => window.localLLM.chats(''))).some(({ id }) => id === original.id));
    assert.equal((await page.evaluate(() => window.localLLM.setup())).models.length, 1);
    await page.getByRole('button', { name: 'Models' }).click();
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
    await page.getByRole('button', { name: `Remove ${copy.name}` }).click();
    await page.getByText('Removed a 100.6 MiB model file.').waitFor();
    await assert.rejects(stat(copy.path), { code: 'ENOENT' });
    await selectInNativeDialog(app, resolve(modelPath));
    await page.getByRole('button', { name: 'Reference original GGUF' }).click();
    await page.getByText(/External reference ·/).waitFor();
    const reference = await page.evaluate(() => window.localLLM.setup());
    assert.equal(reference.library.usage.managedBytes, 0);
    assert.equal(reference.library.usage.externalBytes, copy.bytes);
    await page.getByRole('button', { name: `Remove ${copy.name}` }).click();
    await page.getByText('Removed the model registration.').waitFor();
    assert.equal((await stat(modelPath)).size, copy.bytes);
  } finally { await app.close(); }
});

test('installed renderer recovers a partial reply after a crash and ignores stale generation events', {
  skip: !modelPath, timeout: 60_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-renderer-crash-'));
  const storage = await mkdtemp(join(tmpdir(), 'localllm-renderer-storage-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const app = await _electron.launch({ executablePath, args: ['--user-data-dir=' + profile], timeout: 10_000 });
  const prompt = 'Continue the sequence. Start with the numbers from one to one hundred.';
  try {
    const page = await app.firstWindow();
    const choose = (path) => app.evaluate(({ dialog }, value) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [value] });
    }, path);
    await choose(storage);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    await choose(resolve(modelPath));
    await page.getByRole('button', { name: 'Reference original GGUF' }).click();
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    await app.evaluate(() => {
      const fetchLocal = globalThis.fetch;
      globalThis.fetch = (url, options) => {
        if (new URL(url).pathname === '/v1/chat/completions') {
          options = { ...options, body: JSON.stringify({ ...JSON.parse(options.body), ignore_eos: true }) };
        }
        return fetchLocal(url, options);
      };
    });
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.locator('.bubble.assistant .markdown').waitFor();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('workspace:chat-delta', {
      operationId: 'cafe0000-0000-4000-8000-000000000001', type: 'answer', text: 'STALE TOKEN FROM FORMER CHAT',
    }));
    assert.doesNotMatch(await page.locator('.bubble.assistant').textContent(), /STALE TOKEN FROM FORMER CHAT/);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());

    const recovered = await app.evaluate(async ({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      for (let attempt = 0; attempt < 80; attempt++) {
        if (!contents.isCrashed() && !contents.isLoading()) {
          try {
            const rendered = await contents.executeJavaScript('document.body.textContent.includes("The workspace restarted after an interruption.")');
            if (rendered) return true;
          } catch { /* The Chromium document can change during the check. */ }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    });
    assert.equal(recovered, true, 'Expected the installed workspace to reload with the recovery notice');
    const conversation = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript(
      "(async () => { const [item] = await window.localLLM.chats(''); return window.localLLM.chat(item.id); })()",
    ));
    assert.equal(conversation.messages[0].content, prompt);
    assert.equal(conversation.messages[1].generation.reason, 'interrupted');
    assert.ok(conversation.messages[1].content.trim(), 'Expected real tokens produced before the crash');
    assert.doesNotMatch(conversation.messages[1].content, /STALE TOKEN FROM FORMER CHAT/);
    const db = new DatabaseSync(join(profile, 'workspace.sqlite'), { readOnly: true });
    try {
      const events = db.prepare("SELECT operation, timestamp, reason, metrics FROM inference_log WHERE reason='interrupted'").all();
      assert.ok(events.some((entry) => entry.operation && entry.reason === 'interrupted'));
      assert.doesNotMatch(JSON.stringify(events), /Continue the sequence|STALE TOKEN FROM FORMER CHAT/);
    } finally { db.close(); }
  } finally { await app.close(); }
});

test('installed Windows desktop voice synthesizes and plays a local WAV, then stops', {
  skip: process.env.LOCALLLM_TEST_VOICE !== '1', timeout: 45_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-voice-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  let app = await launch();
  let voice;
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Test saved voice' }).waitFor();
    const options = await page.evaluate(() => window.localLLM.voiceOptions());
    voice = options.voices[0];
    assert.ok(voice.name && voice.culture);
    await page.getByRole('combobox', { name: 'Voice', exact: true }).selectOption(voice.name);
    await page.getByRole('spinbutton', { name: 'Voice speed', exact: true }).fill('-2');
    await page.getByRole('button', { name: 'Save voice settings' }).click();
    await page.getByText('Voice settings saved.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Test saved voice' }).click();
    await page.waitForFunction(() => {
      const player = document.querySelector('audio');
      return player?.src.startsWith('blob:') && player.currentTime > 0.05 && player.duration > 0.2 && !player.paused;
    });
    await page.getByRole('button', { name: 'Stop voice' }).click();
    assert.equal(await page.locator('audio').evaluate((audio) => audio.paused), true);
    console.log(`Actual local WAV playback verified with ${voice.name}.`);
  } finally { await app.close(); }
  app = await launch();
  try {
    const page = await app.firstWindow();
    const saved = await page.evaluate(() => window.localLLM.voiceOptions());
    assert.deepEqual(saved.settings, { voice: voice.name, rate: -2 });
  } finally { await app.close(); }
});

const reasoningModel = process.env.LOCALLLM_TEST_REASONING;

const visionModel = process.env.LOCALLLM_TEST_VISION;
const projector = process.env.LOCALLLM_TEST_PROJECTOR;
test('packaged local vision pairs its projector, reads a real PNG, and restores the image after restart', {
  skip: !visionModel || !projector || !modelPath, timeout: 120_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-vision-profile-'));
  const storage = await mkdtemp(join(tmpdir(), 'localllm-vision-library-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  const prompt = 'What is the solid color in this image?';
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
    for (const file of [resolve(visionModel), resolve(modelPath)]) {
      await choose(file);
      await page.getByRole('button', { name: 'Reference original GGUF' }).click();
      await page.getByRole('button', { name: 'Reference original GGUF' }).waitFor();
    }
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Attach a PNG image' }).isDisabled(), true);
    await page.evaluate(async () => window.localLLM.saveGenerationSettings({ ...await window.localLLM.generationSettings(), seed: 12345, temperature: 0 }));
    await app.evaluate(() => {
      const localFetch = globalThis.fetch;
      globalThis.fetch = (url, init) => {
        const endpoint = new URL(typeof url === 'string' ? url : url.url);
        if (endpoint.hostname !== '127.0.0.1') throw new Error('External network disabled for vision acceptance.');
        if (endpoint.pathname === '/v1/chat/completions') {
          const request = JSON.parse(init.body);
          globalThis.visionPartSeen = request.messages.some(({ content }) => Array.isArray(content) && content.some((part) => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png;base64,')));
        }
        return localFetch(url, init);
      };
    });
    await page.getByRole('button', { name: 'Models', exact: true }).click();
    await choose(resolve(projector));
    await page.getByRole('button', { name: 'Pair projector for SmolVLM-256M-Instruct-Q8_0' }).click();
    await page.getByText('Vision projector verified.', { exact: true }).waitFor();
    const setup = await page.evaluate(() => window.localLLM.setup());
    const selected = setup.models.find((model) => model.vision?.available);
    assert.ok(selected);
    assert.equal(setup.library.usage.projectorBytes, (await stat(projector)).size);
    await page.getByRole('button', { name: `Chat with ${selected.name}` }).click();
    await assert.rejects(page.evaluate(() => window.localLLM.importImage(new Uint8Array(2 * 1024 ** 2 + 1), 'oversized.png')), /no larger than 2 MiB/);
    const uri = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 260;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#d60000';
      ctx.fillRect(0, 0, 260, 260);
      return canvas.toDataURL('image/png');
    });
    const sample = join(profile, 'solid-color.png');
    const pixels = Array.from(Buffer.from(uri.split(',')[1], 'base64'));
    await writeFile(sample, Buffer.from(pixels));
    await choose(sample);
    await page.getByRole('button', { name: 'Attach a PNG image' }).click();
    await page.getByRole('button', { name: 'Remove image' }).waitFor();
    await page.getByRole('button', { name: 'Remove image' }).click();
    await page.locator('.composer').evaluate((target, bytes) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(bytes)], 'drop-color.png', { type: 'image/png' }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    }, pixels);
    await page.getByText(/drop-color\.png ·/).waitFor();
    await page.getByRole('button', { name: 'Remove image' }).click();
    await page.getByRole('textbox', { name: 'Message' }).evaluate((target, bytes) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(new File([new Uint8Array(bytes)], 'paste-color.png', { type: 'image/png' }));
      target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    }, pixels);
    await page.getByText(/paste-color\.png ·/).waitFor();
    await page.getByRole('textbox', { name: 'Message' }).fill(prompt);
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    const [saved] = await page.evaluate(() => window.localLLM.chats(''));
    const chat = await page.evaluate((id) => window.localLLM.chat(id), saved.id);
    assert.equal(chat.messages[0].images[0].width, 260);
    assert.equal(chat.messages[0].images[0].name, 'paste-color.png');
    assert.match(chat.messages[1].content, /red/i);
    assert.equal(await app.evaluate(() => globalThis.visionPartSeen), true);
    console.log('Bundled llama.cpp correctly identified the color in an attached PNG using an actual local vision model.');
  } finally { await app.close(); }
  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.locator('.sidebar-chat-title').filter({ hasText: 'What is the solid color in this image' }).click();
    await page.getByRole('img', { name: 'paste-color.png' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Attach a PNG image' }).isEnabled(), true);
  } finally { await app.close(); }
});

test('packaged dictation keeps media gated, transcribes local PCM through the Windows engine and fills the draft', {
  skip: !modelPath || process.env.LOCALLLM_TEST_DICTATION !== '1', timeout: 90_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-dictation-'));
  const storage = await mkdtemp(join(tmpdir(), 'localllm-dictation-storage-'));
  const input = join(profile, 'sample.wav');
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = (args = []) => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`, ...args], timeout: 10_000 });
  let app = await launch();
  let captureMs;
  try {
    const page = await app.firstWindow();
    const options = await page.evaluate(() => window.localLLM.recognizers());
    const selected = options.find(({ culture }) => culture === 'en-US');
    assert.ok(selected);
    const generated = await page.evaluate(() => window.localLLM.speak('The weather is sunny today.'));
    const wave = Buffer.from(Object.values(generated));
    assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
    const localResult = await page.evaluate(({ bytes, id }) => window.localLLM.transcribe(new Uint8Array(bytes), id), { bytes: Array.from(wave), id: selected.id });
    assert.match(localResult, /weather is sunny/i);
    await assert.rejects(page.evaluate((id) => window.localLLM.transcribe(new Uint8Array(100), id), selected.id), /Expected a short 16-bit PCM WAV/);
    captureMs = Math.ceil(wave.length / wave.readUInt32LE(28) * 1000) + 1500;
    await writeFile(input, wave, { flag: 'wx' });
  } finally { await app.close(); }

  app = await launch(['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${input}%noloop`]);
  try {
    const page = await app.firstWindow();
    const choose = (path) => app.evaluate(({ dialog }, value) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [value] });
    }, path);
    await choose(storage);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    await choose(resolve(modelPath));
    await page.getByRole('button', { name: 'Reference original GGUF' }).click();
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await assert.rejects(page.evaluate(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
    }), /Permission|NotAllowed|denied/i);
    await page.evaluate(() => {
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = (constraints) => open({ ...constraints, audio: {
        ...constraints.audio, echoCancellation: false, noiseSuppression: false, autoGainControl: false,
      } });
    });
    assert.equal(await page.getByRole('combobox', { name: 'Dictation language' }).count(), 0);
    await page.getByRole('button', { name: 'Record local dictation' }).click();
    await page.getByText('Recording locally', { exact: true }).waitFor({ timeout: 7000 });
    await new Promise((resolve) => setTimeout(resolve, captureMs));
    await page.getByRole('button', { name: 'Transcribe recording' }).click();
    await page.getByRole('button', { name: 'Record local dictation' }).waitFor({ timeout: 45_000 });
    const note = await page.getByRole('alert').allTextContents();
    assert.match(await page.locator('#message').inputValue(), /weather is sunny/i, note.join('\n') || 'Expected the recorded fixture in the draft');
    assert.equal((await page.evaluate(() => window.localLLM.chats(''))).length, 0);
    console.log('Real Windows recognition and recorder pipeline verified with a locally synthesized recording fixture.');
  } finally { await app.close(); }
});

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
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    await page.evaluate(async () => window.localLLM.saveGenerationSettings({ ...await window.localLLM.generationSettings(), seed: 12345, temperature: 0.6, maxTokens: 3072 }));
    await page.getByRole('textbox', { name: 'Message' }).fill('What is seven times eight?');
    await page.getByRole('button', { name: 'Send' }).click();
    await page.getByRole('button', { name: 'Send' }).waitFor();
    const [saved] = await page.evaluate(() => window.localLLM.chats(''));
    const result = (await page.evaluate((id) => window.localLLM.chat(id), saved.id)).messages.at(-1);
    assert.ok(result.reasoning?.trim(), JSON.stringify(result.generation));
    assert.ok(result.content.trim(), JSON.stringify(result.generation));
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

test('installed opt-in research cites real Wikipedia sources and keeps inference local when offline', {
  skip: !modelPath || process.env.LOCALLLM_TEST_RESEARCH !== '1', timeout: 90_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-research-'));
  const storage = await mkdtemp(join(tmpdir(), 'localllm-research-storage-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: ['--user-data-dir=' + profile], timeout: 10_000 });
  const prompt = 'Summarize SQLite using the attached source.';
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
    await choose(resolve(modelPath));
    await page.getByRole('button', { name: 'Reference original GGUF' }).click();
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    await app.evaluate(() => {
      const original = globalThis.fetch;
      globalThis.researchQueries = [];
      globalThis.fetch = (input, options) => {
        const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url);
        if (url.hostname === 'en.wikipedia.org') {
          globalThis.researchQueries.push([...url.searchParams.entries()]);
          if (globalThis.blockWikipedia) throw new Error('External network disabled in research acceptance.');
        }
        if (url.hostname === '127.0.0.1' && url.pathname === '/v1/chat/completions') globalThis.localResearchRequest = JSON.parse(options.body);
        return original(input, options);
      };
    });
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
    await page.getByRole('button', { name: 'Wikipedia research', exact: true }).click();
    await page.getByText(/Search sends the query you enter here to Wikipedia/).waitFor();
    assert.deepEqual(await app.evaluate(() => globalThis.researchQueries), []);
    await page.getByRole('textbox', { name: 'Wikipedia search query', exact: true }).fill('SQLite');
    await page.getByRole('button', { name: 'Search Wikipedia', exact: true }).click();
    const citation = page.getByRole('link', { name: 'Open SQLite on Wikipedia', exact: true });
    await citation.waitFor({ timeout: 18_000 });
    assert.equal(await citation.getAttribute('href'), 'https://en.wikipedia.org/wiki/SQLite');
    const [parameters] = await app.evaluate(() => globalThis.researchQueries);
    assert.equal(new Map(parameters).get('gsrsearch'), 'SQLite');
    assert.ok(!JSON.stringify(parameters).includes(prompt));
    await page.getByRole('button', { name: 'Attach source SQLite', exact: true }).click();
    await page.getByRole('button', { name: 'Close research', exact: true }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), prompt);
    await app.evaluate(() => { globalThis.blockWikipedia = true; });
    await page.getByRole('button', { name: 'Wikipedia research', exact: true }).click();
    await page.getByRole('textbox', { name: 'Wikipedia search query', exact: true }).fill('Relational database');
    await page.getByRole('button', { name: 'Search Wikipedia', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Wikipedia is unavailable' }).waitFor();
    await page.getByRole('button', { name: 'Close research', exact: true }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    const [entry] = await page.evaluate(() => window.localLLM.chats(''));
    const saved = await page.evaluate((id) => window.localLLM.chat(id), entry.id);
    const [source] = saved.messages[0].attachments;
    assert.equal(source.source.url, 'https://en.wikipedia.org/wiki/SQLite');
    assert.ok(source.source.retrievedAt <= Date.now());
    assert.ok(saved.messages[1].content.trim());
    const request = await app.evaluate(() => globalThis.localResearchRequest);
    assert.match(request.messages.at(-1).content, /https:\/\/en\.wikipedia\.org\/wiki\/SQLite/);
    assert.ok(request.messages.at(-1).content.includes(JSON.stringify(source.text)));
    assert.equal((await app.evaluate(() => globalThis.researchQueries)).length, 2);
    console.log('Live SQLite article source retrieved, cited and used in real loopback inference with Wikipedia disabled.');
  } finally { await app.close(); }

  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: prompt, exact: true }).click();
    await page.getByText('SQLite', { exact: true }).click();
    assert.equal(await page.getByRole('link', { name: 'Open SQLite on Wikipedia', exact: true }).getAttribute('href'), 'https://en.wikipedia.org/wiki/SQLite');
  } finally { await app.close(); }
});

test('starter download writes actual bytes, cancels, retries and verifies the GGUF', {
  skip: process.env.LOCALLLM_TEST_DOWNLOAD !== '1', timeout: 600_000,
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
    assert.ok(cancelled.library.usage.partialBytes > 0);
    await retryTransfer(page, 'Starter model installed and SHA-256 verified.', download);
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
  skip: process.env.LOCALLLM_TEST_CATALOG !== '1', timeout: 600_000,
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
    const hide = repo.getByRole('button', { name: 'Hide GGUF files' });
    await hide.waitFor();
    assert.equal(await hide.getAttribute('aria-expanded'), 'true');
    await hide.click();
    assert.equal(await repo.locator('.catalog-files').count(), 0);
    await repo.getByRole('button', { name: 'View GGUF files' }).click();
    const variant = repo.locator('.model-row').filter({ hasText: 'SmolLM2-135M-Instruct-Q2_K.gguf' });
    await retryTransfer(page, 'SmolLM2-135M-Instruct-Q2_K installed and SHA-256 verified.', variant.getByRole('button', { name: 'Download', exact: true }));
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
