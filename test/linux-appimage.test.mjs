import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron } from 'playwright';

test('actual Linux AppImage imports a GGUF, runs CPU inference, and reopens its SQLite workspace', { timeout: 90_000 }, async () => {
  assert.equal(process.platform, 'linux');
  const home = await mkdtemp(join(tmpdir(), 'localllm-appimage-'));
  const profile = join(home, 'workspace');
  const model = resolve('.cache/SmolLM2-135M-Instruct-Q4_K_M.gguf');
  const launch = () => _electron.launch({
    executablePath: resolve(process.env.LOCALLLM_EXE), args: ['--user-data-dir=' + profile],
    env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '1' }, timeout: 25_000,
  });
  const prompt = 'Say a short greeting.';
  let app = await launch();
  try {
    const page = await app.firstWindow();
    const choose = (path) => app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, path);
    await page.getByRole('heading', { name: 'Set up LocalLLM' }).waitFor();
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    assert.match((await page.evaluate(() => window.localLLM.status())).sqlite, /^3\./);
    await choose(home);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    await choose(model);
    await page.getByRole('button', { name: 'Copy GGUF into library' }).click();
    await page.waitForFunction(async () => (await window.localLLM.setup()).models.length === 1);
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    await page.evaluate(async () => window.localLLM.saveGenerationSettings({
      ...await window.localLLM.generationSettings(), maxTokens: 64,
      execution: { mode: 'cpu', backend: 'auto', layers: 0, reserveMiB: 768 },
    }));
    await page.getByRole('textbox', { name: 'Message' }).fill(prompt);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    const [entry] = await page.evaluate(() => window.localLLM.chats(''));
    const chat = await page.evaluate((id) => window.localLLM.chat(id), entry.id);
    assert.ok(chat.messages[1].content.trim(), JSON.stringify(chat.messages[1].generation));
    assert.equal(chat.messages[1].generation.execution.backend, 'CPU');
    const [registered] = (await page.evaluate(() => window.localLLM.setup())).models;
    assert.equal((await stat(registered.path)).size, (await stat(model)).size);
  } finally { await app.close(); }
  const bytes = await readFile(join(profile, 'workspace.sqlite'));
  assert.equal(bytes.subarray(0, 16).toString(), 'SQLite format 3\u0000');
  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByRole('button', { name: prompt, exact: true }).click();
    await page.getByRole('region', { name: 'Conversation' }).getByText(prompt, { exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.localLLM.generationSettings())).execution.mode, 'cpu');
  } finally { await app.close(); }
});
