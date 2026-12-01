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
  try {
    const prompt = [{ role: 'user', content: 'What is the capital of France? Answer in one word.' }];
    let streamed = '';
    const answer = await runtime.chat(model, bytes, prompt, (text) => { streamed += text; }, 20);
    assert.equal(answer, streamed);
    assert.ok(answer.trim().length > 0);
    assert.equal((await runtime.status()).phase, 'ready');
    const serverPid = runtime.server.child.pid;
    const { stdout } = await promisify(execFile)('netstat.exe', ['-ano', '-p', 'tcp']);
    const listeners = stdout.split(/\r?\n/).map((line) => line.trim().split(/\s+/)).filter((columns) =>
      columns[0] === 'TCP' && columns[2] === '0.0.0.0:0' && columns.at(-1) === String(serverPid),
    );
    assert.equal(listeners.length, 1);
    assert.match(listeners[0][1], /^127\.0\.0\.1:\d+$/);
    await assert.rejects(runtime.chat(model, bytes, [{ role: 'user', content: 'Write a long story about birds.' }], () => runtime.cancel(), 512), /Generation stopped/);
    await runtime.stop();
    assert.throws(() => process.kill(serverPid, 0), { code: 'ESRCH' });
    assert.equal((await runtime.status()).phase, 'idle');
    assert.ok((await runtime.chat(model, bytes, prompt, () => {}, 20)).trim().length > 0);
    console.log(`SmolLM2 (${bytes} bytes), answer=${JSON.stringify(answer)}`);
  } finally {
    await runtime.stop();
  }
});
