import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const { outputFiles } = await build({ entryPoints: ['src/main/chat-stream.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { readChatStream } = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);

function sse(text) {
  const data = new TextEncoder().encode(text);
  return new ReadableStream({ start(controller) {
    for (let offset = 0; offset < data.length; offset += 3) controller.enqueue(data.slice(offset, offset + 3));
    controller.close();
  }});
}
const line = (event) => `data: ${JSON.stringify(event)}\r\n\r\n`;

test('split UTF-8 and reasoning stay separate, and length retains final usage', async () => {
  const body = sse(line({ choices: [{ delta: { reasoning_content: 'é' } }] }) + line({ choices: [{ delta: { content: '你好' }, finish_reason: 'length' }] }) +
    line({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 16 }, timings: { prompt_per_second: 50, predicted_per_second: 25 } }) + 'data: [DONE]');
  const fragments = [];
  const result = await readChatStream(body, (event) => fragments.push(event), () => {});
  assert.deepEqual(fragments, [{ type: 'reasoning', text: 'é' }, { type: 'answer', text: '你好' }]);
  assert.deepEqual(result, { reason: 'length', metrics: { inputTokens: 20, outputTokens: 16, promptTokensPerSecond: 50, generationTokensPerSecond: 25 } });
});

test('missing terminal metadata and malformed events fail while earlier text is retained', async () => {
  for (const tail of ['', 'data: [DONE]\n', 'data: [BROKEN]\n']) {
    let answer = '';
    await assert.rejects(readChatStream(sse(line({ choices: [{ delta: { content: 'part' } }] }) + tail), ({ text }) => { answer += text; }, () => {}),
      /completion reason|final event|invalid stream event/);
    assert.equal(answer, 'part');
  }
});
