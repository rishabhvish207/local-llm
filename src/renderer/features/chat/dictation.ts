import { useEffect, useRef, useState } from 'react';

const captureLimitMs = 30_000;
const sampleRate = 16_000;

export async function toPcmWave(recording: Blob): Promise<Uint8Array> {
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const audio = await decoder.decodeAudioData(await recording.arrayBuffer());
  const samples = Math.min(audio.length, sampleRate * 30);
  if (samples < 1000) throw new Error('Speak for more than a moment before transcribing.');
  const wave = new Uint8Array(44 + samples * 2);
  const view = new DataView(wave.buffer);
  function tag(offset: number, value: string) { for (let index = 0; index < value.length; index++) wave[offset + index] = value.charCodeAt(index); }
  tag(0, 'RIFF'); view.setUint32(4, wave.length - 8, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, samples * 2, true);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, channel) => audio.getChannelData(channel));
  for (let index = 0; index < samples; index++) {
    const sample = channels.reduce((sum, channel) => sum + (channel[index] ?? 0), 0) / channels.length;
    view.setInt16(44 + index * 2, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
  }
  return wave;
}

interface Recording {
  token?: string;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  timer?: number;
}

export function useDictation(append: (text: string) => void) {
  const [phase, setPhase] = useState<'idle' | 'requesting' | 'recording' | 'transcribing'>('idle');
  const [error, setError] = useState('');
  const active = useRef<Recording>(null);

  function closeCapture(recording: Recording) {
    if (recording.timer) window.clearTimeout(recording.timer);
    recording.stream?.getTracks().forEach((track) => track.stop());
    if (recording.token) void window.localLLM.releaseMicrophone(recording.token).catch(() => undefined);
  }

  function cancel() {
    const recording = active.current;
    active.current = null;
    if (recording) closeCapture(recording);
    void window.localLLM.cancelDictation().catch(() => undefined);
    setPhase('idle');
  }

  useEffect(() => () => {
    const recording = active.current;
    active.current = null;
    if (recording) {
      closeCapture(recording);
      void window.localLLM.cancelDictation().catch(() => undefined);
    }
  }, []);

  function report(reason: unknown) {
    setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : 'Dictation could not be completed.');
  }

  async function start(recognizer: string) {
    if (active.current) return;
    setError('');
    const recording: Recording = {};
    active.current = recording;
    setPhase('requesting');
    try {
      if (!navigator.mediaDevices) throw new Error('Microphone capture is unavailable in this workspace.');
      recording.token = await window.localLLM.microphoneLease();
      if (active.current !== recording) { closeCapture(recording); return; }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false });
      recording.stream = stream;
      if (active.current !== recording) { closeCapture(recording); return; }
      const recorder = new MediaRecorder(stream);
      recording.recorder = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      recorder.onerror = () => {
        if (active.current === recording) { cancel(); setError('The microphone recording failed.'); }
      };
      recorder.onstop = async () => {
        closeCapture(recording);
        if (active.current !== recording) return;
        setPhase('transcribing');
        try {
          const wave = await toPcmWave(new Blob(chunks, { type: recorder.mimeType }));
          if (active.current !== recording) return;
          const text = await window.localLLM.transcribe(wave, recognizer);
          if (active.current === recording) append(text);
        } catch (reason) { if (active.current === recording) report(reason); }
        finally { if (active.current === recording) { active.current = null; setPhase('idle'); } }
      };
      recorder.start();
      recording.timer = window.setTimeout(() => { if (recorder.state === 'recording') recorder.stop(); }, captureLimitMs);
      setPhase('recording');
    } catch (reason) {
      if (active.current === recording) { cancel(); report(reason); }
    }
  }

  function finish() {
    const recorder = active.current?.recorder;
    if (recorder?.state === 'recording') recorder.stop();
  }

  return { phase, error, start, finish, cancel };
}
