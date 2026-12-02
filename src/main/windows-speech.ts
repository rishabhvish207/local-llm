import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { VoiceInfo, VoiceSettings } from '../shared/desktop';

const script = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  if ($request.action -eq 'list') {
    $voices = @($speech.GetInstalledVoices() | Where-Object Enabled | ForEach-Object {
      @{ name = $_.VoiceInfo.Name; culture = $_.VoiceInfo.Culture.Name }
    })
    [Console]::Write((ConvertTo-Json -InputObject $voices -Compress))
  } elseif ($request.action -eq 'speak') {
    if ($request.voice) { $speech.SelectVoice($request.voice) }
    $speech.Rate = [int]$request.rate
    $wave = New-Object IO.MemoryStream
    try {
      $speech.SetOutputToWaveStream($wave)
      $speech.Speak([string]$request.text)
      [Console]::Write([Convert]::ToBase64String($wave.ToArray()))
    } finally { $wave.Dispose() }
  }
} finally { $speech.Dispose() }
`;

function runSpeech(payload: object, signal: AbortSignal, maxBytes: number): Promise<string> {
  const windows = process.env.SystemRoot;
  if (process.platform !== 'win32' || !windows) throw new Error('Windows desktop speech is unavailable.');
  const executable = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise<string>((resolve, reject) => {
    const child = spawn(executable, ['-NoProfile', '-NoLogo', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
      shell: false, windowsHide: true, signal, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let oversized = false;
    child.stdin.on('error', () => { /* Early worker exit is reported through close. */ });
    child.stdout.on('data', (buffer: Buffer) => {
      bytes += buffer.byteLength;
      if (bytes > maxBytes) { oversized = true; child.kill(); }
      else chunks.push(buffer);
    });
    child.once('error', () => reject(signal.aborted ? signal.reason : new Error('Windows desktop speech could not start.')));
    child.once('close', (code) => {
      if (signal.aborted) reject(signal.reason);
      else if (oversized) reject(new Error('The synthesized audio exceeded the workspace limit.'));
      else if (code !== 0) reject(new Error('Windows desktop speech could not complete this request.'));
      else resolve(Buffer.concat(chunks).toString('utf8'));
    });
    child.stdin.end(JSON.stringify(payload), 'utf8');
  });
}

export class WindowsSpeech {
  private available?: Promise<VoiceInfo[]>;
  private operation?: AbortController;

  voices(): Promise<VoiceInfo[]> {
    this.available ??= runSpeech({ action: 'list' }, AbortSignal.timeout(10_000), 64 * 1024).then((raw) => {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) throw new Error('Windows reported an invalid voice list.');
      return parsed.filter((entry): entry is VoiceInfo => typeof entry?.name === 'string' && typeof entry?.culture === 'string');
    }).catch(() => { this.available = undefined; return []; });
    return this.available;
  }

  async synthesize(text: string, settings: VoiceSettings): Promise<Uint8Array> {
    if (this.operation) throw new Error('Stop the current voice request first.');
    const controller = new AbortController();
    this.operation = controller;
    try {
      const voices = await this.voices();
      const voice = voices.find(({ name }) => name === settings.voice)?.name ?? voices[0]?.name;
      if (!voice) throw new Error('No local Windows desktop voice is available.');
      controller.signal.throwIfAborted();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]);
      const output = await runSpeech({ action: 'speak', text, voice, rate: settings.rate }, signal, 16 * 1024 ** 2);
      const wave = Buffer.from(output, 'base64');
      if (wave.length < 44 || wave.toString('ascii', 0, 4) !== 'RIFF' || wave.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Windows did not return playable WAV audio.');
      return Uint8Array.from(wave);
    } finally { this.operation = undefined; }
  }

  cancel(): void { this.operation?.abort(new Error('Voice playback stopped.')); }
}
