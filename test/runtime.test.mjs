import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { build } from 'esbuild';

test('official llama.cpp CPU runtime streams a real GGUF, cancels, and restarts', { timeout: 90_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'localllm-runtime-'));
  const model = resolve('.cache/SmolLM2-135M-Instruct-Q4_K_M.gguf');
  const bytes = (await stat(model)).size;
  const module = join(dir, 'runtime.mjs');
  await build({ entryPoints: ['src/main/runtime.ts'], bundle: true, platform: 'node', format: 'esm', outfile: module });
  const { RuntimeManager } = await import(pathToFileURL(module));
  const runtime = new RuntimeManager(resolve('resources/llama/win32-x64/llama-server.exe'), dir);
  const settings = { context: 4096, maxTokens: 64, threads: 4, temperature: 0.5, topP: 0.95, topK: 40, execution: { mode: 'cpu', backend: 'auto', layers: 8, reserveMiB: 768 } };
  try {
    const prompt = [{ role: 'user', content: 'What is the capital of France? Answer in one word.' }];
    let streamed = '';
    const reply = await runtime.chat(model, bytes, prompt, (update) => { if (update.type === 'answer') streamed += update.text; }, settings);
    assert.equal(reply.answer, streamed);
    assert.equal(reply.reasoning, '');
    assert.ok(reply.answer.trim().length > 0);
    assert.ok(reply.completion.metrics.inputTokens > 0);
    assert.equal((await runtime.status()).phase, 'ready');
    const serverPid = runtime.server.child.pid;
    const { stdout } = await promisify(execFile)('netstat.exe', ['-ano', '-p', 'tcp']);
    const listeners = stdout.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).filter((columns) =>
      columns[0] === 'TCP' && columns[2] === '0.0.0.0:0' && columns.at(-1) === String(serverPid),
    );
    assert.equal(listeners.length, 1);
    assert.match(listeners[0][1], /^127\.0\.0\.1:\d+$/);
    const fetch = globalThis.fetch;
    globalThis.fetch = (url, options) => url.endsWith('/v1/chat/completions')
      ? fetch(url, { ...options, body: JSON.stringify({ ...JSON.parse(options.body), ignore_eos: true }) }) : fetch(url, options);
    try {
      const long = await runtime.chat(model, bytes, [{ role: 'user', content: 'Write a long story about birds.' }], () => {}, { ...settings, maxTokens: 1100 });
      assert.equal(long.completion.reason, 'length');
      assert.equal(long.completion.metrics.outputTokens, 1100);
      assert.ok(long.answer.length > 300);
      const fragments = [];
      const continuous = await runtime.chat(model, bytes, prompt, update => fragments.push(update), { ...settings, maxTokens: 32, continuousTokens: 96 });
      assert.equal(continuous.completion.reason, 'length', continuous.completion.detail);
      assert.equal(continuous.completion.metrics.outputTokens, 96);
      assert.equal(continuous.completion.metrics.segments, 3);
      assert.equal(continuous.answer, fragments.filter(e => e.type === 'answer').map(e => e.text).join(''));
      assert.ok(fragments.some(e => e.stage === 'continuing'));
      const halted = await runtime.chat(model, bytes, prompt, update => {
        if (update.stage === 'continuing') runtime.cancel();
      }, { ...settings, maxTokens: 32, continuousTokens: 96 });
      assert.equal(halted.completion.reason, 'stopped');
      assert.ok(halted.answer.length);
      const stopped = await runtime.chat(model, bytes, prompt, (update) => { if (update.type === 'answer') runtime.cancel(); }, { ...settings, maxTokens: 512 });
      assert.equal(stopped.completion.reason, 'stopped');
      assert.ok(stopped.answer.length > 0);
      const killed = await runtime.chat(model, bytes, prompt, (update) => { if (update.type === 'answer') runtime.server.child.kill(); }, { ...settings, maxTokens: 512 });
      assert.equal(killed.completion.reason, 'failed');
      assert.ok(killed.answer.length > 0);
      console.log(`Real runtime produced ${long.completion.metrics.outputTokens} tokens and reported length; stop and child exit retained partial output.`);
    } finally { globalThis.fetch = fetch; }
    await runtime.stop();
    assert.throws(() => process.kill(serverPid, 0), { code: 'ESRCH' });
    assert.equal((await runtime.status()).phase, 'idle');
    assert.ok((await runtime.chat(model, bytes, prompt, () => {}, settings)).answer.trim().length > 0);
    const benchmark = await runtime.chat(model, bytes, prompt, () => {}, settings, undefined, true);
    assert.ok(benchmark.completion.metrics.promptTokensPerSecond > 0);
    assert.ok(benchmark.completion.metrics.generationTokensPerSecond > 0);
    const contextLimited = await runtime.chat(model, bytes, [
      { role: 'user', content: 'This older context was intentionally long. '.repeat(400) },
      { role: 'assistant', content: 'An older answer.' }, ...prompt,
    ], () => {}, { ...settings, context: 512 });
    assert.equal(contextLimited.completion.metrics.omittedTurns, 1);
    assert.ok(contextLimited.answer.trim());
    const earlyFailure = new RuntimeManager(resolve('resources/llama/win32-x64/llama-server.exe'), join(dir, 'absent-workspace'));
    const failed = await earlyFailure.chat(model, bytes, prompt, () => {}, settings);
    assert.equal(failed.completion.reason, 'failed');
    assert.equal((await earlyFailure.status()).phase, 'idle');
    const missingRuntime = new RuntimeManager(join(dir, 'missing.exe'), dir);
    assert.match((await missingRuntime.chat(model, bytes, prompt, () => {}, settings)).completion.detail, /runtime is missing/);
  } finally {
    await runtime.stop();
  }
});
