import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, writeFile, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { freemem } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { generationDefaults } from '../shared/desktop';
import type { ChatMessage, GenerationMetrics, GenerationSettings, GenerationUpdate, InferenceResult, RuntimeStatus } from '../shared/desktop';
import { readChatStream } from './chat-stream';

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
  projectorPath?: string;
  context: number;
  threads: number;
  exited: Promise<number | null>;
  failure?: Error;
}

export class RuntimeManager {
  private server?: RuntimeProcess;
  private operation?: AbortController;
  private operationFinished?: Promise<void>;
  private phase: RuntimeStatus['phase'] = 'idle';
  private version?: string;

  constructor(private readonly executable: string, private readonly dataPath: string) {}

  async status(): Promise<RuntimeStatus> {
    const available = await access(this.executable).then(() => true, () => false);
    return { available, phase: this.phase, backend: 'CPU' };
  }

  async versionLabel(): Promise<string | null> {
    if (this.version) return this.version;
    const value = await new Promise<string | null>((resolve) => {
      execFile(this.executable, ['--version'], { windowsHide: true, cwd: dirname(this.executable), timeout: 4_000, maxBuffer: 8192 }, (error, stdout, stderr) => {
        resolve(error ? null : `${stdout}\n${stderr}`.match(/^version: ([^\r\n]+)$/m)?.[1]?.trim() ?? null);
      });
    });
    this.version = value ?? undefined;
    return value;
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
    const wait = () => Promise.race([server.exited.then(() => true), delay(2_000, false, { ref: false })]);
    server.child.kill('SIGTERM');
    if (await wait()) return;
    server.child.kill('SIGKILL');
    if (!(await wait())) throw new Error('The managed runtime has not exited. Retry after its process closes.');
  }

  private async start(modelPath: string, bytes: number, context: number, threads: number, signal: AbortSignal, projectorPath?: string): Promise<RuntimeProcess> {
    if (this.server?.modelPath === modelPath && this.server.projectorPath === projectorPath && this.server.context === context && this.server.threads === threads && this.phase === 'ready') return this.server;
    await this.stopChild();
    if (bytes + 256 * 1024 ** 2 > freemem()) throw new Error('This model may exceed available RAM. Close other applications or use a smaller GGUF.');
    await access(this.executable).catch(() => { throw new Error('The bundled CPU runtime is missing. Reinstall LocalLLM to repair it.'); });

    this.phase = 'loading';
    let keyPath: string | undefined;
    let server: RuntimeProcess | undefined;
    try {
      const port = await choosePort();
      const key = randomBytes(32).toString('hex');
      const alias = `localllm-${randomBytes(12).toString('hex')}`;
      const candidateKey = join(this.dataPath, `${alias}.key`);
      signal.throwIfAborted();
      const file = await writeFile(candidateKey, key, { flag: 'wx', mode: 0o600 }).then(() => candidateKey);
      keyPath = file;
      signal.throwIfAborted();
      const child = spawn(this.executable, [
        '--host', loopback, '--port', String(port), '--model', modelPath, '--alias', alias,
        '--api-key-file', file, '--no-webui', '--no-webui-mcp-proxy', '--n-gpu-layers', '0',
        '--ctx-size', String(context), '--threads', String(threads), '--parallel', '1', '--reasoning-format', 'deepseek',
        ...(projectorPath ? ['--mmproj', projectorPath, '--no-mmproj-offload', '--image-max-tokens', '768'] : []),
      ], {
        cwd: dirname(this.executable), windowsHide: true, stdio: 'ignore',
        env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: process.env.TEMP, TMP: process.env.TMP },
      });
      const owned: RuntimeProcess = { child, endpoint: `http://${loopback}:${port}`, key, alias, modelPath, projectorPath, context, threads,
        exited: new Promise((resolve) => child.once('close', resolve)) };
      this.server = server = owned;
      child.on('error', () => { owned.failure = new Error('Windows could not start or signal the managed runtime.'); });
      void owned.exited.then((code) => {
        owned.failure ??= new Error(`The managed runtime exited (${code ?? 'terminated'}).`);
        if (this.server === owned) { this.server = undefined; this.phase = 'idle'; }
      });
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
      while (!owned.failure) {
        deadline.throwIfAborted();
        const check = AbortSignal.any([deadline, AbortSignal.timeout(1500)]);
        const health = await this.request(owned, '/health', check).catch(() => undefined);
        if (health?.ok) {
          const models = await this.request(owned, '/v1/models', check).then(async (r) => r.ok ? await r.json() : undefined).catch(() => undefined) as { data?: { id?: string }[] } | undefined;
          if (models?.data?.some(({ id }) => id === alias) && !owned.failure) {
            this.phase = 'ready';
            return owned;
          }
        }
        await delay(250, undefined, { signal: deadline });
      }
      throw owned.failure;
    } catch (error) {
      const reason = server?.failure?.message;
      await this.stopChild();
      if (signal.aborted) throw signal.reason;
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        throw new DOMException('The runtime timed out loading this GGUF.', 'TimeoutError');
      }
      throw new Error(reason ?? 'Could not prepare the managed runtime. Check that the model library and workspace are accessible.', { cause: error });
    } finally {
      if (keyPath) await unlink(keyPath).catch(() => undefined);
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

  private async countTokens(server: RuntimeProcess, messages: ChatMessage[], signal: AbortSignal): Promise<number> {
    const template = await this.request(server, '/apply-template', signal, { messages: messages.map(({ role, content }) => ({ role, content })) });
    if (!template.ok) throw new Error(`The model could not format this conversation (HTTP ${template.status}).`);
    const { prompt } = await template.json() as { prompt?: string };
    if (typeof prompt !== 'string') throw new Error('The runtime did not return the formatted prompt.');
    const tokenized = await this.request(server, '/tokenize', signal, { content: prompt, add_special: true });
    if (!tokenized.ok) throw new Error(`The model could not count context tokens (HTTP ${tokenized.status}).`);
    const { tokens } = await tokenized.json() as { tokens?: number[] };
    if (!Array.isArray(tokens)) throw new Error('The runtime did not return a token count.');
    return tokens.length;
  }

  private async supportsVision(server: RuntimeProcess, signal: AbortSignal): Promise<boolean> {
    const response = await this.request(server, '/props', signal);
    if (!response.ok) return false;
    const data = await response.json() as { modalities?: { vision?: boolean } };
    return data.modalities?.vision === true;
  }

  async verifyProjector(modelPath: string, bytes: number, projector: { path: string; bytes: number }, settings: GenerationSettings, modelContext?: number): Promise<void> {
    const signal = AbortSignal.timeout(180_000);
    const server = await this.start(modelPath, bytes + projector.bytes, Math.min(settings.context, modelContext ?? settings.context), settings.threads, signal, projector.path);
    if (!(await this.supportsVision(server, signal))) {
      await this.stopChild();
      throw new Error('The model and projector did not expose a vision-capable runtime. Use the matching projector for this model.');
    }
  }

  async chat(modelPath: string, modelBytes: number, messages: ChatMessage[], onUpdate: (event: GenerationUpdate) => void,
    settings: GenerationSettings = generationDefaults, modelContext?: number, benchmark = false, projector?: { path: string; bytes: number }): Promise<InferenceResult> {
    if (this.operation) throw new Error('Wait for the current generation or stop it first.');
    const controller = new AbortController();
    this.operation = controller;
    let settle!: () => void;
    this.operationFinished = new Promise<void>((resolve) => { settle = resolve; });
    let server: RuntimeProcess | undefined;
    const requestStarted = performance.now();
    const metrics: GenerationMetrics = { durationMs: 0 };
    let answer = '';
    let reasoning = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inactivity = new AbortController();
    const watchActivity = () => {
      clearTimeout(timer);
      timer = setTimeout(() => inactivity.abort(new DOMException('The runtime stopped responding.', 'TimeoutError')), 180_000);
      timer.unref();
    };
    const result = (reason: InferenceResult['completion']['reason'], detail?: string): InferenceResult => ({
      answer, reasoning, completion: { reason, detail, metrics: { ...metrics, durationMs: Math.round(performance.now() - requestStarted) } },
    });
    try {
      const context = Math.min(settings.context, modelContext ?? settings.context);
      onUpdate({ type: 'status', stage: 'loading' });
      server = await this.start(modelPath, modelBytes + (projector?.bytes ?? 0), context, settings.threads, controller.signal, projector?.path);
      const signal = AbortSignal.any([controller.signal, inactivity.signal]);
      watchActivity();
      onUpdate({ type: 'status', stage: 'budgeting' });
      if (messages.some(({ images }) => images?.length) && (!projector || !(await this.supportsVision(server, signal)))) {
        throw new Error('Image input requires a verified vision model and its matching projector.');
      }
      const system = messages[0]?.role === 'system' ? messages.slice(0, 1) : [];
      const turns = messages.slice(system.length);
      const maxTokens = Math.min(settings.maxTokens, context - 96);
      let omittedTurns = 0;
      let candidate = [...system, ...turns];
      let inputTokens = await this.countTokens(server, candidate, signal);
      const visualReserve = () => candidate.reduce((total, message) => total + (message.images?.length ?? 0) * 768, 0);
      while (inputTokens + visualReserve() + maxTokens + 8 > context && turns.length > 1) {
        const removed = turns[1]?.role === 'assistant' ? 2 : 1;
        turns.splice(0, removed);
        omittedTurns++;
        candidate = [...system, ...turns];
        inputTokens = await this.countTokens(server, candidate, signal);
      }
      const budget = Math.min(maxTokens, context - inputTokens - visualReserve() - 8);
      if (budget < 16) throw new Error('The prompt and profile exceed the context window. Shorten the message or increase the context size.');
      Object.assign(metrics, { omittedTurns, inputTokens, context });
      onUpdate({ type: 'metrics', metrics: { ...metrics } });
      onUpdate({ type: 'status', stage: 'generating' });
      const generationStarted = performance.now();
      watchActivity();
      const response = await this.request(server, '/v1/chat/completions', signal, {
        model: server.alias, messages: candidate.map(({ role, content, images }) => ({ role, content: images?.length
          ? [{ type: 'text', text: content }, ...images.map(({ dataUrl }) => ({ type: 'image_url', image_url: { url: dataUrl } }))] : content })),
        stream: true, stream_options: { include_usage: true },
        max_tokens: budget, temperature: settings.temperature, top_p: settings.topP, top_k: settings.topK,
        ...(settings.seed === undefined ? {} : { seed: settings.seed }),
        ...(benchmark ? { cache_prompt: false, seed: 12345, timings_per_token: true } : {}),
      });
      if (!response.ok || !response.body) throw new Error(`The model could not generate a response (HTTP ${response.status}).`);
      const finish = await readChatStream(response.body, (fragment) => {
        metrics.firstTokenMs ??= Math.round(performance.now() - generationStarted);
        if (fragment.type === 'answer') answer += fragment.text;
        else reasoning += fragment.text;
        onUpdate(fragment);
      }, watchActivity);
      Object.assign(metrics, finish.metrics);
      return result(finish.reason);
    } catch (error) {
      if (controller.signal.aborted) return result('stopped');
      if (inactivity.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')) return result('timeout', 'The runtime stopped responding.');
      if (server?.failure) return result('failed', server.failure.message);
      if (error instanceof TypeError) return result('failed', 'The local inference connection was interrupted.');
      return result('failed', error instanceof Error ? error.message : 'The generation failed.');
    } finally {
      clearTimeout(timer);
      controller.abort();
      this.operation = undefined;
      this.operationFinished = undefined;
      settle();
    }
  }
}
