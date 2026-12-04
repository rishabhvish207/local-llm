import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const bundle = async (path) => {
  const { outputFiles: [file] } = await build({ entryPoints: [path], bundle: true, format: 'esm', platform: 'node', write: false });
  return import('data:text/javascript;base64,' + Buffer.from(file.contents).toString('base64'));
};

test('model selection honors chat, profile and manual IDs and explains an unavailable choice', async () => {
  const { selectModel } = await bundle('src/shared/model-selection.ts');
  const models = [{ id: 'manual', name: 'Manual', available: true }, { id: 'profile', name: 'Profile', available: true },
    { id: 'chat', name: 'Chat', available: true }, { id: 'old', name: 'Offline GGUF', available: false }];
  assert.equal(selectModel(models, { chat: 'chat', profile: 'profile', manual: 'manual' }).id, 'chat');
  assert.equal(selectModel(models, { profile: 'profile', manual: 'manual' }).id, 'profile');
  assert.equal(selectModel(models, { profile: null, manual: 'manual' }).id, 'manual');
  assert.deepEqual(selectModel(models, { chat: 'old', manual: 'manual' }), { id: 'manual', unavailable: 'Offline GGUF' });
  assert.deepEqual(selectModel(models, { manual: 'deleted', verified: 'profile' }), { id: 'profile', unavailable: 'The previously selected model' });
});

test('validated placement selects CUDA first, retains CPU layers in hybrid and respects memory limits', async () => {
  const { backendOrder, makePlacement, observePlacement, parseDevices, placementArgs, MiB } = await bundle('src/main/runtime-backends.ts');
  const { validateGeneration } = await bundle('src/main/generation.ts');
  const settings = { mode: 'auto', backend: 'auto', layers: 8, reserveMiB: 768 };
  assert.deepEqual(backendOrder(settings), ['CUDA', 'Vulkan']);
  assert.deepEqual(backendOrder({ ...settings, mode: 'cpu', backend: 'cuda' }), []);
  assert.deepEqual(backendOrder({ ...settings, mode: 'advanced', backend: 'vulkan' }), ['Vulkan']);
  const [device] = parseDevices('Available devices:\n  CUDA0: Test GPU (6144 MiB, 5600 MiB free)\n  Vulkan0: Other (4000 MiB, 3900 MiB free)\n', 'CUDA', 'cuda/llama-server');
  assert.equal(device.id, 'CUDA0');
  assert.equal(device.freeMiB, 5600);
  const shape = { blockCount: 32, embeddingLength: 4096, heads: 32, kvHeads: 8 };
  const hybrid = makePlacement({ ...settings, mode: 'hybrid' }, shape, 3 * 1024 * MiB, 4096, 0, device);
  assert.ok(hybrid.layers > 0 && hybrid.layers < 32);
  assert.deepEqual(placementArgs(hybrid), ['--device', 'CUDA0', '--n-gpu-layers', String(hybrid.layers), '--fit', 'off']);
  const maximum = makePlacement({ ...settings, mode: 'maximum' }, shape, 7 * 1024 * MiB, 8192, 0, device);
  assert.ok(maximum.layers > 0 && maximum.layers < 33);
  assert.ok(maximum.hostBytes < 7 * 1024 * MiB);
  assert.equal(makePlacement(settings, shape, 3 * 1024 * MiB, 4096, 0, { ...device, freeMiB: 512 }).layers, 0);
  const observed = { backend: 'CUDA' };
  observePlacement('load_tensors: offloaded 21/33 layers to GPU', observed);
  observePlacement('llama: CUDA0 KV buffer size = 88.00 MiB', observed);
  assert.deepEqual(observed, { backend: 'CUDA', gpuLayers: 21, cpuLayers: 12, gpuBufferMiB: 88 });

  const generation = { context: 4096, maxTokens: 256, threads: 1, temperature: 0, topP: 1, topK: 1 };
  assert.deepEqual(validateGeneration({ ...generation, execution: settings }).execution, settings);
  assert.deepEqual(validateGeneration(generation), generation);
  for (const execution of [{ ...settings, layers: -1 }, { ...settings, reserveMiB: 0 }, { ...settings, backend: 'external' }]) {
    assert.throws(() => validateGeneration({ ...generation, execution }), /supported execution mode/);
  }
});
