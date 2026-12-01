import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron } from 'playwright';

test('Windows executable loads the sandboxed workspace and persists SQLite settings across restart', { timeout: 45_000 }, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-desktop-'));
  const executablePath = resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe');
  const launch = () => _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`] });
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
    assert.deepEqual(await page.evaluate(() => Object.keys(window.localLLM).sort()), ['setTheme', 'status']);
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
  } finally {
    await app.close();
  }
});
