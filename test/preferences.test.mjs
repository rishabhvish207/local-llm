import assert from 'node:assert/strict';
import { copyFile, mkdtemp, rename } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { _electron } from 'playwright';

const modelPath = process.env.LOCALLLM_TEST_MODEL;
test('installed SQLite restores manual model and execution preferences across profiles, chats, and restart', {
  skip: !modelPath, timeout: 90_000,
}, async () => {
  const profile = await mkdtemp(join(tmpdir(), 'localllm-selection-'));
  const folder = await mkdtemp(join(tmpdir(), 'localllm-selection-models-'));
  const alternate = join(folder, 'Alternate-model.gguf');
  await copyFile(resolve(modelPath), alternate);
  const launch = () => _electron.launch({
    executablePath: resolve(process.env.LOCALLLM_EXE ?? 'release/win-unpacked/LocalLLM.exe'),
    args: ['--user-data-dir=' + profile], timeout: 15_000,
  });
  let app = await launch();
  let initial, other, bound;
  const prompt = 'Give a short greeting for a new neighbor.';
  try {
    const page = await app.firstWindow();
    const choose = (file) => app.evaluate(({ dialog }, value) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [value] });
    }, file);
    await choose(folder);
    await page.getByRole('button', { name: 'Choose folder' }).click();
    await page.getByRole('button', { name: 'Confirm folder' }).click();
    await page.getByRole('button', { name: 'Folder confirmed' }).waitFor();
    for (const path of [resolve(modelPath), alternate]) {
      await choose(path);
      await page.getByRole('button', { name: 'Reference original GGUF' }).click();
      await page.waitForFunction(async (file) => (await window.localLLM.setup()).models.some((model) => model.path === file), path);
    }
    await page.getByRole('button', { name: 'Finish without model' }).click();
    await page.getByRole('heading', { name: 'Local chat' }).waitFor();
    const { models } = await page.evaluate(() => window.localLLM.setup());
    other = models.find(({ name }) => name === 'Alternate-model');
    initial = models.find(({ id }) => id !== other.id);
    const model = page.getByRole('combobox', { name: 'Model', exact: true });
    const ai = page.getByRole('combobox', { name: 'AI profile', exact: true });
    await model.selectOption(initial.id);
    await page.waitForFunction(async (id) => (await window.localLLM.setup()).preferredModel === id, initial.id);
    bound = await page.evaluate((id) => window.localLLM.saveProfile(null, { name: 'Bound', modelId: id, temperature: null, instructions: '' }), other.id);
    const plain = await page.evaluate(() => window.localLLM.saveProfile(null, { name: 'Plain', modelId: null, temperature: null, instructions: '' }));
    await page.reload();
    await ai.selectOption(bound.id);
    assert.equal(await model.inputValue(), other.id);
    await ai.selectOption(plain.id);
    assert.equal(await model.inputValue(), initial.id);
    await ai.selectOption(bound.id);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(prompt);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).waitFor();
    assert.equal((await page.evaluate(() => window.localLLM.chats('')))[0].modelId, other.id);
    await page.getByRole('button', { name: 'Temporary chat', exact: true }).click();
    assert.equal(await model.inputValue(), initial.id);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('combobox', { name: 'Execution mode', exact: true }).selectOption('advanced');
    await page.getByRole('combobox', { name: 'GPU backend', exact: true }).selectOption('cuda');
    await page.getByRole('spinbutton', { name: 'GPU layers', exact: true }).fill('5');
    await page.getByRole('spinbutton', { name: 'CPU threads', exact: true }).fill('2');
    await page.getByRole('button', { name: 'Save generation settings', exact: true }).click();
    await page.getByText('Generation settings saved.', { exact: true }).waitFor();

    if (process.env.LOCALLLM_TEST_GPU === '1') {
      await page.getByRole('button', { name: 'Benchmarks', exact: true }).click();
      const options = page.getByRole('combobox', { name: 'Benchmark execution' });
      let count = 0;
      for (const mode of ['cpu', 'hybrid', 'maximum']) {
        await options.selectOption(mode);
        await page.getByRole('button', { name: 'Run benchmark', exact: true }).click();
        const ready = await Promise.race([
          page.locator('.benchmark-record').nth(count++).waitFor().then(() => true),
          page.getByRole('alert').waitFor().then(() => false),
        ]);
        assert.ok(ready, ready ? undefined : await page.getByRole('alert').textContent());
        const [record] = await page.evaluate(() => window.localLLM.benchmarkHistory());
        assert.equal(record.execution.mode, mode);
        assert.equal(record.backend, mode === 'cpu' ? 'CPU' : 'CUDA');
        if (mode === 'hybrid') assert.ok(record.execution.gpuLayers > 0 && record.execution.cpuLayers > 0);
        if (mode === 'maximum') assert.ok(record.execution.gpuLayers > 0 && record.execution.cpuLayers === 0);
        console.log('Installed benchmark', mode, JSON.stringify({ ...record.execution, ...record.metrics }));
      }
    }
  } finally { await app.close(); }
  app = await launch();
  try {
    const page = await app.firstWindow();
    const model = page.getByRole('combobox', { name: 'Model', exact: true });
    await model.waitFor();
    assert.equal(await model.inputValue(), initial.id);
    const persisted = await page.evaluate(() => window.localLLM.generationSettings());
    assert.equal(persisted.threads, 2);
    assert.deepEqual(persisted.execution, { mode: 'advanced', backend: 'cuda', layers: 5, reserveMiB: 768 });
    await page.getByRole('button', { name: prompt, exact: true }).click();
    await page.getByRole('region', { name: 'Conversation' }).getByText(prompt, { exact: true }).waitFor();
    assert.equal(await model.inputValue(), other.id);
    assert.equal(await page.getByRole('combobox', { name: 'AI profile' }).inputValue(), bound.id);
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    assert.equal(await model.inputValue(), initial.id);
    await model.selectOption(other.id);
    await page.waitForFunction(async (id) => (await window.localLLM.setup()).preferredModel === id, other.id);
  } finally { await app.close(); }
  await rename(alternate, alternate + '.offline');
  app = await launch();
  try {
    const page = await app.firstWindow();
    await page.getByText(/Alternate-model is unavailable. Using/).waitFor();
    assert.equal(await page.getByRole('combobox', { name: 'Model', exact: true }).inputValue(), initial.id);
  } finally { await app.close(); }
});
