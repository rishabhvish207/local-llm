import type { GenerationMetrics } from '../shared/desktop';

type Fragment = { type: 'answer' | 'reasoning'; text: string };
interface Chunk {
  choices?: { finish_reason?: string | null; delta?: { content?: string; reasoning_content?: string } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  timings?: { prompt_per_second?: number; predicted_per_second?: number; prompt_n?: number; predicted_n?: number };
  error?: unknown;
}

export class StreamFailure extends Error {
  constructor(readonly code: 'malformed-stream' | 'broken-stream' | 'backend-error' | 'stream-size' | 'unsupported-finish', message: string) {
    super(message);
  }
}

export async function readChatStream(body: ReadableStream<Uint8Array>, onFragment: (event: Fragment) => void, activity: () => void): Promise<{ reason: 'finished' | 'length'; metrics: Partial<GenerationMetrics> }> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const metrics: Partial<GenerationMetrics> = {};
  let pending = '';
  let finish: string | undefined;
  let received = 0;
  const setMetric = (key: 'inputTokens' | 'outputTokens' | 'generationTokensPerSecond' | 'promptTokensPerSecond', value: unknown) => {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) metrics[key] = value;
  };
  function consume(line: string): boolean {
    if (!line.startsWith('data:')) return false;
    const value = line.slice(5).trim();
    if (value === '[DONE]') return true;
    try {
      const chunk = JSON.parse(value) as Chunk | null;
      if (!chunk || typeof chunk !== 'object' || Array.isArray(chunk)) throw new Error('Invalid event');
      if (chunk.error) throw new StreamFailure('backend-error', 'The runtime reported a generation error.');
      const choice = chunk.choices?.[0];
      const delta = choice?.delta;
      if (typeof delta?.reasoning_content === 'string' && delta.reasoning_content) onFragment({ type: 'reasoning', text: delta.reasoning_content });
      if (typeof delta?.content === 'string' && delta.content) onFragment({ type: 'answer', text: delta.content });
      if (typeof choice?.finish_reason === 'string' && choice.finish_reason) finish = choice.finish_reason;
      setMetric('inputTokens', chunk.usage?.prompt_tokens ?? chunk.timings?.prompt_n);
      setMetric('outputTokens', chunk.usage?.completion_tokens ?? chunk.timings?.predicted_n);
      setMetric('promptTokensPerSecond', chunk.timings?.prompt_per_second);
      setMetric('generationTokensPerSecond', chunk.timings?.predicted_per_second);
      return false;
    } catch (error) {
      if (error instanceof StreamFailure) throw error;
      throw new StreamFailure('malformed-stream', 'The runtime sent an invalid stream event.');
    }
  }
  function completed() {
    if (finish === 'stop') return { reason: 'finished' as const, metrics };
    if (finish === 'length') return { reason: 'length' as const, metrics };
    if (finish) throw new StreamFailure('unsupported-finish', 'The runtime ended with an unsupported completion reason.');
    throw new StreamFailure('broken-stream', 'The runtime closed without a completion reason.');
  }
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      activity();
      received += value.byteLength;
      if (received > 16 * 1024 ** 2) throw new StreamFailure('stream-size', 'The stream exceeded the safety limit.');
      pending += decoder.decode(value, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) if (consume(line)) return completed();
      if (pending.length > 1024 ** 2) throw new StreamFailure('stream-size', 'A runtime event exceeded the safety limit.');
    }
    if (consume(pending + decoder.decode())) return completed();
    throw new StreamFailure('broken-stream', 'The inference connection ended before the final event.');
  } finally {
    reader.releaseLock();
  }
}
