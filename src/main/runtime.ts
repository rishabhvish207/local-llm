import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, writeFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { freemem } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ChatMessage, RuntimeStatus } from '../shared/desktop';

const loopback = '127.0.0.1';

async function choosePort(): Promise<number> {
  const socket = createServer();
  return new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, loopback, () => {
      const address = socket.address();
      socket.close((error) => {
        if (error) reject(error);
        else if (address && typeof address !== 'string') resolve(address.port);
        else reject(new Error('No local port was available.'));
      });
    });
  });
}

interface RuntimeProcess {
  child: ChildProcess;
  endpoint: string;
  key: string;
  alias: string;
  modelPath: string;
  exited: Promise<number | null>;
  failure?: Error;
}

interface ChatChunk {
  choices?: { delta?: { content?: string; reasoning_content?: string } }[];
  error?: { message?: string };
}

export class RuntimeManager {
  private server?: RuntimeProcess;
  private operation?: AbortController;
  private operationFinished?: Promise<void>;
  private phase: RuntimeStatus['phase'] = 'idle';
  private recentOutput = '';

  constructor(private readonly executable: string, private readonly dataPath: string) {}

  async status(): Promise<RuntimeStatus> {
    const available = await access(this.executable).then(() => true, () => false);
    return { available, phase: this.phase, backend: 'CPU' };
  }

  cancel(): void {
    this.operation?.abort(new Error('Generation stopped.'));
  }

  async stop(): Promise<void> {
    this.cancel();
    await this.operationFinished;
    await this.stopChild();
  }

  private async stopChild(): Promise<void> {
    const server = this.server;
    if (!server) return;
    server.child.kill();
    await server.exited;
  }

  private async start(modelPath: string, bytes: number, signal: AbortSignal): Promise<RuntimeProcess> {
    if (this.server?.modelPath === modelPath && this.phase === 'ready') return this.server;
    await this.stopChild();
    if (bytes + 256 * 1024 ** 2 > freemem()) throw new Error('This model may exceed available RAM. Close other applications or use a smaller GGUF.');
    await access(this.executable).catch(() => { throw new Error('The bundled CPU runtime is missing. Reinstall LocalLLM to repair it.'); });

    this.phase = 'loading';
    this.recentOutput = '';
    const port = await choosePort();
    const key = randomBytes(32).toString('hex');
    const alias = `localllm-${randomBytes(12).toString('hex')}`;
    const keyPath = join(this.dataPath, `${alias}.key`);
    signal.throwIfAborted();
    await writeFile(keyPath, key, { flag: 'wx', mode: 0o600 });
    const child = spawn(this.executable, [
      '--host', loopback, '--port', String(port), '--model', modelPath, '--alias', alias,
      '--api-key-file', keyPath, '--no-webui', '--no-webui-mcp-proxy', '--n-gpu-layers', '0',
      '--ctx-size', '2048', '--threads', '4', '--parallel', '1',
    ], {
      cwd: dirname(this.executable), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: process.env.TEMP, TMP: process.env.TMP },
    });
    const server: RuntimeProcess = { child, endpoint: `http://${loopback}:${port}`, key, alias, modelPath,
      exited: new Promise((resolve) => child.once('close', resolve)) };
    this.server = server;
    child.once('error', (error) => { server.failure = error; });
    void server.exited.then((code) => {
      server.failure ??= new Error(`llama.cpp exited (${code ?? 'terminated'}).`);
      if (this.server === server) { this.server = undefined; this.phase = 'idle'; }
    });
    const collect = (data: Buffer) => {
      this.recentOutput = (this.recentOutput + data.toString()).slice(-12_000)
        .replaceAll(key, '[redacted]').replaceAll(modelPath, '[model]').replaceAll(this.dataPath, '[workspace]');
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
    try {
      while (!server.failure) {
        deadline.throwIfAborted();
        const check = AbortSignal.any([deadline, AbortSignal.timeout(1500)]);
        const health = await this.request(server, '/health', check).catch(() => undefined);
        if (health?.ok) {
          const models = await this.request(server, '/v1/models', check).then(async (r) => r.ok ? await r.json() : undefined).catch(() => undefined) as { data?: { id?: string }[] } | undefined;
          if (models?.data?.some(({ id }) => id === alias) && !server.failure) {
            this.phase = 'ready';
            return server;
          }
        }
        await delay(250, undefined, { signal: deadline });
      }
      throw server.failure;
    } catch (error) {
      await this.stopChild();
      if (signal.aborted) throw signal.reason;
      console.error('Managed runtime startup failed', this.recentOutput);
      throw new Error(`Could not load the model on the CPU. ${server.failure?.message ?? 'Startup timed out.'}`, { cause: error });
    } finally {
      await unlink(keyPath).catch(() => undefined);
      if (!this.server) this.phase = 'idle';
    }
  }

  private request(server: RuntimeProcess, path: string, signal: AbortSignal, payload?: object) {
    return fetch(`${server.endpoint}${path}`, {
      method: payload ? 'POST' : 'GET', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${server.key}`, 'Content-Type': 'application/json' },
      body: payload && JSON.stringify(payload),
    });
  }

  async chat(modelPath: string, modelBytes: number, messages: ChatMessage[], onText: (text: string) => void, maxTokens = 384, temperature?: number): Promise<string> {
    if (this.operation) throw new Error('Wait for the current generation or stop it first.');
    const controller = new AbortController();
    this.operation = controller;
    let settle!: () => void;
    this.operationFinished = new Promise<void>((resolve) => { settle = resolve; });
    try {
      const server = await this.start(modelPath, modelBytes, controller.signal);
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]);
      const response = await this.request(server, '/v1/chat/completions', signal, {
        model: server.alias, messages, stream: true, max_tokens: maxTokens, temperature,
      });
      if (!response.ok || !response.body) throw new Error(`The model could not generate a response (HTTP ${response.status}).`);
      let pending = '';
      let answer = '';
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        pending += value;
        if (pending.length > 2 ** 20) throw new Error('The runtime sent an oversized stream event.');
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') return answer;
          const parsed = JSON.parse(data) as ChatChunk;
          if (parsed.error) throw new Error(parsed.error.message ?? 'Generation failed.');
          const text = parsed.choices?.[0]?.delta?.content;
          if (typeof text === 'string' && text) {
            answer += text;
            if (answer.length > 2 ** 18) throw new Error('The response exceeded the workspace limit.');
            onText(text);
          }
        }
      }
      throw new Error('The inference stream ended before completion.');
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason;
      throw error;
    } finally {
      controller.abort();
      this.operation = undefined;
      this.operationFinished = undefined;
      settle();
    }
  }
}
