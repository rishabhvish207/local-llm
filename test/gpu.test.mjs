import assert from 'node:assert/strict';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

test('real llama.cpp benchmarks CPU, hybrid CUDA, maximum CUDA and insufficient-VRAM fallback', { timeout: 180_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'localllm-gpu-'));
  const bundled = join(dir, 'runtime.mjs');
  await build({ entryPoints: ['src/main/runtime.ts'], bundle: true, platform: 'node', format: 'esm', outfile: bundled });
  const { RuntimeManager } = await import(pathToFileURL(bundled));
  const runtime = new RuntimeManager(resolve(process.env.LOCALLLM_RUNTIME_TEST ?? 'resources/llama/win32-x64/llama-server.exe'), dir);
  const model = resolve(process.env.LOCALLLM_GPU_MODEL ?? '.cache/SmolLM2-135M-Instruct-Q4_K_M.gguf');
  const { size } = await stat(model);
  const input = [{ role: 'user', content: 'Explain in clear detail how evaporation, condensation, and precipitation form the water cycle.' }];
  const common = { threads: 4, temperature: 0, topP: 0.95, topK: 40, context: 4096, maxTokens: 256 };
  const modes = ['cpu', 'hybrid', 'maximum', 'auto', 'advanced', 'insufficient'];
  try {
    for (const mode of modes) {
      const execution = { mode: mode === 'insufficient' ? 'maximum' : mode, backend: mode === 'auto' ? 'auto' : 'cuda', layers: 2,
        reserveMiB: mode === 'insufficient' ? 8192 : 768 };
      const reply = await runtime.chat(model, size, input, () => {}, { ...common, execution }, undefined, true);
      const details = reply.completion.execution;
      assert.equal(reply.completion.reason, 'length', reply.completion.detail);
      assert.equal(reply.completion.metrics.outputTokens, 256);
      assert.ok(reply.completion.metrics.generationTokensPerSecond > 0);
      assert.ok(details);
      console.log(JSON.stringify({ mode, ...details, metrics: reply.completion.metrics }));
      if (mode === 'cpu' || mode === 'insufficient') {
        assert.equal(details.backend, 'CPU');
        assert.equal(details.gpuLayers, 0);
        if (mode === 'insufficient') assert.match(details.fallback, /available RAM and VRAM/);
      } else {
        assert.equal(details.backend, 'CUDA');
        assert.ok(details.gpuLayers > 0);
        if (mode === 'hybrid' || mode === 'advanced') assert.ok(details.cpuLayers > 0);
        if (mode === 'maximum') assert.equal(details.cpuLayers, 0);
        if (mode === 'advanced') assert.equal(details.gpuLayers, 2);
      }
    }
    const hybridSettings = { ...common, execution: { mode: 'hybrid', backend: 'cuda', layers: 0, reserveMiB: 768 } };
    let terminated = false;
    const crashed = await runtime.chat(model, size, input, (update) => {
      if (update.type === 'answer' && !terminated) {
        terminated = true;
        runtime.server.child.kill();
      }
    }, hybridSettings, undefined, true);
    assert.equal(terminated, true);
    assert.equal(crashed.completion.execution.backend, 'CUDA');
    assert.equal(crashed.completion.reason, 'failed');
    assert.ok(crashed.answer.trim());
    const recovered = await runtime.chat(model, size, input, () => {}, hybridSettings, undefined, true);
    assert.equal(recovered.completion.execution.backend, 'CUDA');
    assert.equal(recovered.completion.reason, 'length', recovered.completion.detail);

    if (process.env.LOCALLLM_TEST_VULKAN === '1') {
      const reply = await runtime.chat(model, size, input, () => {}, { ...hybridSettings, execution: { ...hybridSettings.execution, backend: 'vulkan' } }, undefined, true);
      const details = reply.completion.execution;
      assert.equal(reply.completion.reason, 'length', reply.completion.detail);
      assert.equal(details.backend, 'Vulkan');
      assert.ok(details.gpuLayers > 0 && details.cpuLayers > 0);
      console.log('Vulkan hybrid', JSON.stringify({ ...details, ...reply.completion.metrics }));
    }
  } finally { await runtime.stop(); }
});
