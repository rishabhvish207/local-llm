import { spawn } from 'node:child_process';
import { join } from 'node:path';
import type { DesktopRecognizer, VoiceInfo, VoiceSettings } from '../shared/desktop';

const script = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ($request.action -eq 'recognizers') {
  $list = @([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | ForEach-Object {
    @{ id = $_.Id; name = $_.Name; culture = $_.Culture.Name }
  })
  [Console]::Write((ConvertTo-Json -InputObject $list -Compress))
  exit
}
if ($request.action -eq 'transcribe') {
  $wave = [IO.MemoryStream]::new([Convert]::FromBase64String([string]$request.wave))
  $engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new([string]$request.recognizer)
  try {
    $engine.SetInputToWaveStream($wave)
    $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $results = [Collections.Generic.List[string]]::new()
    Register-ObjectEvent -InputObject $engine -EventName SpeechRecognized -SourceIdentifier 'dictation-result'
    Register-ObjectEvent -InputObject $engine -EventName RecognizeCompleted -SourceIdentifier 'dictation-complete'
    $engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
    while ($results.Count -lt 150) {
      $event = Wait-Event -Timeout 35
      if (!$event) { throw 'Windows did not finish processing the recording.' }
      Remove-Event -EventIdentifier $event.EventIdentifier
      if ($event.SourceIdentifier -eq 'dictation-complete') {
        if ($event.SourceEventArgs.Error) { throw $event.SourceEventArgs.Error }
        break
      }
      $item = $event.SourceEventArgs.Result
      if ($item.Text) { $results.Add($item.Text) }
    }
    [Console]::Write(($results -join ' '))
  } finally { $engine.Dispose(); $wave.Dispose() }
  exit
}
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
  private availableRecognizers?: Promise<DesktopRecognizer[]>;
  private operation?: AbortController;
  private recognition?: AbortController;

  voices(): Promise<VoiceInfo[]> {
    this.available ??= runSpeech({ action: 'list' }, AbortSignal.timeout(10_000), 64 * 1024).then((raw) => {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) throw new Error('Windows reported an invalid voice list.');
      return parsed.filter((entry): entry is VoiceInfo => typeof entry?.name === 'string' && typeof entry?.culture === 'string');
    }).catch(() => { this.available = undefined; return []; });
    return this.available;
  }

  recognizers(): Promise<DesktopRecognizer[]> {
    this.availableRecognizers ??= runSpeech({ action: 'recognizers' }, AbortSignal.timeout(10_000), 64 * 1024).then((raw) => {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) throw new Error('Windows reported an invalid recognizer list.');
      return parsed.filter((entry): entry is DesktopRecognizer => typeof entry?.id === 'string' && typeof entry?.name === 'string' && typeof entry?.culture === 'string');
    }).catch(() => { this.availableRecognizers = undefined; return []; });
    return this.availableRecognizers;
  }

  async transcribe(wave: Uint8Array, recognizerId: string): Promise<string> {
    if (this.recognition) throw new Error('A local transcription is already running.');
    if (!validPcmWave(wave)) throw new Error('Expected a short 16-bit PCM WAV recording.');
    const controller = new AbortController();
    this.recognition = controller;
    try {
      if (!(await this.recognizers()).some(({ id }) => id === recognizerId)) throw new Error('Choose an installed Windows speech recognizer.');
      controller.signal.throwIfAborted();
      const text = await runSpeech({ action: 'transcribe', wave: Buffer.from(wave).toString('base64'), recognizer: recognizerId },
        AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]), 32 * 1024);
      if (!text.trim()) throw new Error('No speech was recognized. Check your microphone and retry.');
      return text.trim();
    } finally { this.recognition = undefined; }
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
  cancelRecognition(): void { this.recognition?.abort(new Error('Dictation stopped.')); }
}

export function validPcmWave(wave: Uint8Array): boolean {
  if (wave.byteLength < 46 || wave.byteLength > 2 * 1024 ** 2) return false;
  const buffer = Buffer.from(wave.buffer, wave.byteOffset, wave.byteLength);
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE' || buffer.readUInt32LE(4) + 8 > buffer.length) return false;
  let format = false;
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const name = buffer.toString('ascii', offset, offset + 4);
    const length = buffer.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > buffer.length) return false;
    if (name === 'fmt ' && length >= 16) {
      const rate = buffer.readUInt32LE(offset + 4);
      format = buffer.readUInt16LE(offset) === 1 && buffer.readUInt16LE(offset + 2) === 1 && rate >= 8000 && rate <= 48000 && buffer.readUInt16LE(offset + 14) === 16;
    }
    if (name === 'data') return format && length > 0 && length % 2 === 0;
    offset += length + (length % 2);
  }
  return false;
}
