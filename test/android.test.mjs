import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';

const serial = process.env.ANDROID_SERIAL;
const app = 'io.github.rishabhvish207.localllm.dev';
const executable = join(process.env.ANDROID_HOME, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
function adb(...args) {
  return execFileSync(executable, ['-s', serial, ...args], {encoding:'utf8', timeout:90000}).trim();
}
async function launch() {
  adb('shell','am','start','-W','-n',app + '/io.github.rishabhvish207.localllm.MainActivity');
  const pid = adb('shell','pidof',app);
  const port = adb('forward','tcp:0','localabstract:webview_devtools_remote_' + pid);
  for (let i=0; i<40; ++i) {
    await delay(500);
    const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r=>r.json()).catch(()=>[]);
    if (!pages[0]?.webSocketDebuggerUrl) continue;
    const socket = new WebSocket(pages[0].webSocketDebuggerUrl);
    await once(socket, 'open');
    let id = 0;
    async function evaluate(fn, value) {
      const expression = '(' + fn + ')(' + JSON.stringify(value) + ')';
      socket.send(JSON.stringify({ id: ++id, method:'Runtime.evaluate', params:{ expression, returnByValue:true } }));
      for (;;) {
        const [event] = await once(socket,'message');
        const message = JSON.parse(event.data);
        if (message.id !== id) continue;
        if (message.result.exceptionDetails) throw new Error(message.result.exceptionDetails.exception.description);
        return message.result.result.value;
      }
    }
    return { evaluate, close: async () => {
      socket.close();
      adb('forward','--remove','tcp:' + port);
      adb('shell','am','force-stop',app);
    }};
  }
  throw new Error('Android WebView unavailable');
}
test('installed Android APK streams a local GGUF and restores its chat after process death', {timeout:180000}, async () => {
  assert.match(serial, /^emulator-\d+$/);
  const model = readFileSync('.cache/SmolLM2-135M-Instruct-Q4_K_M.gguf');
  const hash = createHash('sha256').update(model).digest('hex');
  assert.equal(hash,'2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d');
  adb('install','-r','android/app/build/outputs/apk/debug/app-debug.apk');
  adb('shell','run-as',app,'mkdir','-p','files/models');
  const fixture = '/data/local/tmp/localllm-' + hash + '.gguf';
  adb('push','.cache/SmolLM2-135M-Instruct-Q4_K_M.gguf',fixture);
  adb('shell', 'cat ' + fixture + ' | run-as ' + app + " sh -c 'cat > files/models/" + hash + ".gguf'");
  adb('shell','rm',fixture);
  const question = 'What is the capital of France? Give a short answer.';
  const stat = adb('shell','run-as',app,'ls','-l','files/models');
  assert.match(stat,/105454432/);
  let run = await launch();
  async function waitFor(check) {
    for (let i=0;i<360;++i) {
      if (await run.evaluate(check)) return;
      await delay(250);
    }
    throw new Error(await run.evaluate(()=>document.body.innerText.slice(-500)));
  }
  try {
    await waitFor(()=>document.querySelector('textarea') !== null);
    await run.evaluate(question => {
      const field = document.querySelector('textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,question);
      field.dispatchEvent(new Event('input',{bubbles:true}));
      window.pieces=0;
      const receive=window.receive;
      window.receive=(event,data)=>{ if(event==='token') window.pieces++; receive(event,data); };
    },question);
    await run.evaluate(()=>document.querySelector('[aria-label=Send]').click());
    await waitFor(()=>document.querySelector('article') && !!document.querySelector('textarea'));
    const answer = await run.evaluate(()=>document.querySelector('article:last-of-type').innerText);
    console.log(answer.slice(0,400));
    assert.match(answer,/Paris/i);
    assert.ok(await run.evaluate(()=>window.pieces > 0));
    await run.evaluate(()=>document.querySelector('nav button:last-child').click());
    await run.evaluate(()=>{ const select=document.querySelector('select'); select.value='black'; select.dispatchEvent(new Event('change',{bubbles:true})); });
    await waitFor(()=>document.documentElement.dataset.theme==='black');
  } finally { await run.close(); }
  run = await launch();
  try {
    await waitFor(()=>document.documentElement.dataset.theme==='black');
    await run.evaluate(()=>document.querySelector('nav button:nth-child(2)').click());
    await run.evaluate(()=>document.querySelector('section button').click());
    await waitFor(()=>document.querySelector('article') !== null);
    assert.match(await run.evaluate(()=>document.querySelector('article').innerText),/Paris/i);
  } finally { await run.close(); }
});
