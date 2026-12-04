import assert from 'node:assert/strict';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron } from 'playwright';

const { LOCALLLM_UPGRADE_ROOT: root, LOCALLLM_UPGRADE_PHASE: phase, LOCALLLM_EXE: executablePath, LOCALLLM_TEST_MODEL: model } = process.env;
test(`Windows installer upgrade ${phase ?? 'unselected'}`, { skip: !root || !executablePath || !model, timeout: 90_000 }, async () => {
  const profile = join(root, 'profile');
  const modelParent = join(root, 'storage');
  const expectedPath = join(root, 'expected.json');
  await mkdir(modelParent, { recursive: true });
  const installed = await _electron.launch({ executablePath, args: [`--user-data-dir=${profile}`], timeout: 10_000 });
  try {
    const page = await installed.firstWindow();
    const choose = (value) => installed.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, value);
    if (phase === 'seed') {
      await page.getByRole('heading', { name: 'Set up LocalLLM' }).waitFor();
      const status = await page.evaluate(() => window.localLLM.status());
      assert.equal(status.version, process.env.LOCALLLM_UPGRADE_BASELINE_VERSION);
      await choose(modelParent);
      await page.getByRole('button', { name: 'Choose folder' }).click();
      await page.getByRole('button', { name: 'Confirm folder' }).click();
      await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
      await choose(resolve(model));
      await page.getByRole('button', { name: 'Copy GGUF into library' }).click();
      await page.getByRole('button', { name: 'Run inference test' }).click();
      await page.getByRole('heading', { name: 'Local chat' }).waitFor();
      await page.getByRole('textbox', { name: 'Message' }).fill('Write a short greeting for upgrade testing.');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByRole('button', { name: 'Send' }).waitFor();
      const expected = await page.evaluate(async () => {
        const [chat] = await window.localLLM.chats('');
        const setup = await window.localLLM.setup();
        const [model] = setup.models;
        const profile = await window.localLLM.saveProfile(null, { name: 'Upgrade test profile', instructions: 'Keep replies short.', modelId: model.id, temperature: null });
        await window.localLLM.setTheme('light');
        const generation = typeof window.localLLM.generationSettings === 'function'
          ? await window.localLLM.saveGenerationSettings({ ...await window.localLLM.generationSettings(), maxTokens: 224 })
          : undefined;
        return { chat: await window.localLLM.chat(chat.id), model, profile, library: setup.library.path, generation };
      });
      assert.ok(expected.chat.messages.at(-1).content);
      await writeFile(expectedPath, JSON.stringify(expected), { flag: 'wx' });
    } else {
      assert.equal(phase, 'verify');
      const expected = JSON.parse(await readFile(expectedPath, 'utf8'));
      await page.getByRole('heading', { name: 'Local chat' }).waitFor();
      const status = await page.evaluate(() => window.localLLM.status());
      assert.equal(status.version, process.env.LOCALLLM_UPGRADE_TARGET_VERSION);
      assert.equal(status.theme, 'light');
      const migrated = await page.evaluate(async (fixture) => ({
        chat: await window.localLLM.chat(fixture.chat.id),
        profiles: await window.localLLM.profiles(),
        setup: await window.localLLM.setup(),
      }), expected);
      assert.equal(migrated.setup.library.path, expected.library);
      const migratedModel = migrated.setup.models.find(({ id }) => id === expected.model.id);
      assert.equal(migratedModel.path, expected.model.path);
      assert.equal(migratedModel.available, true);
      assert.deepEqual(migrated.profiles[0], expected.profile);
      const text = (messages) => messages.map(({ role, content }) => ({ role, content }));
      assert.deepEqual(text(migrated.chat.messages), text(expected.chat.messages));
      if (expected.generation) {
        assert.deepEqual(await page.evaluate(() => window.localLLM.generationSettings()), expected.generation);
      } else {
        assert.equal((await stat(join(profile, 'workspace.sqlite.before-v6.backup'))).isFile(), true);
      }
      await page.getByRole('button', { name: expected.chat.title, exact: true }).click();
      await page.getByRole('textbox', { name: 'Message' }).fill('Continue with another brief greeting.');
      await page.getByRole('button', { name: 'Send' }).click();
      await page.getByRole('button', { name: 'Send' }).waitFor();
      const chat = await page.evaluate((id) => window.localLLM.chat(id), expected.chat.id);
      assert.equal(chat.messages.length, 4);
      assert.ok(chat.messages.at(-1).content);
    }
  } finally { await installed.close(); }
});
