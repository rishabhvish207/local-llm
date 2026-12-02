import { useEffect, useRef, useState } from 'react';
import type { VoiceInfo, VoiceSettings } from '../../../shared/desktop';

export function useVoicePlayback() {
  const audio = useRef<HTMLAudioElement>(null);
  const url = useRef<string>(null);
  const sequence = useRef(0);
  const [phase, setPhase] = useState<'idle' | 'synthesizing' | 'playing'>('idle');
  const [error, setError] = useState('');

  function release() {
    if (audio.current) { audio.current.pause(); audio.current.removeAttribute('src'); }
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
  }

  function stop() {
    sequence.current++;
    release();
    setPhase('idle');
    void window.localLLM.cancelVoice().catch(() => undefined);
  }

  async function play(text: string) {
    if (phase !== 'idle') return;
    const request = ++sequence.current;
    setError('');
    setPhase('synthesizing');
    try {
      const result = await window.localLLM.speak(text.slice(0, 4000));
      if (request !== sequence.current) return;
      release();
      url.current = URL.createObjectURL(new Blob([new Uint8Array(result)], { type: 'audio/wav' }));
      const element = audio.current;
      if (!element) throw new Error('The audio player is unavailable.');
      element.src = url.current;
      await element.play();
      if (request === sequence.current) setPhase('playing');
    } catch (error) {
      if (request === sequence.current) {
        release();
        setPhase('idle');
        setError(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : 'Voice playback failed.');
      }
    }
  }

  const player = <audio ref={audio} onEnded={() => { release(); setPhase('idle'); }} />;
  return { phase, error, play, stop, player };
}

export function VoicePanel({ playback }: { playback: ReturnType<typeof useVoicePlayback> }) {
  const [voices, setVoices] = useState<VoiceInfo[]>();
  const [settings, setSettings] = useState<VoiceSettings>({ voice: null, rate: 0 });
  const [feedback, setFeedback] = useState('');
  useEffect(() => {
    void window.localLLM.voiceOptions().then(({ voices: available, settings: saved }) => {
      setVoices(available);
      setSettings({ ...saved, voice: available.some(({ name }) => saved.voice === name) ? saved.voice : null });
    }, () => { setVoices([]); });
  }, []);
  return <section className="panel" aria-labelledby="voice-title">
    <h2 id="voice-title">Voice playback</h2>
    <p className="muted">Read replies aloud with a desktop voice installed on Windows.</p>
    {!voices ? <p role="status">Checking installed voices…</p> : voices.length ? <form onSubmit={(event) => {
      event.preventDefault();
      void window.localLLM.saveVoice(settings).then(() => setFeedback('Voice settings saved.'), () => setFeedback('Voice settings could not be saved.'));
    }}><div className="settings-fields"><label>Voice<select value={settings.voice ?? ''} onChange={(event) => setSettings({ ...settings, voice: event.target.value || null })}>
      <option value="">First available desktop voice</option>{voices.map(({ name, culture }) => <option key={name} value={name}>{name} · {culture}</option>)}</select></label>
      <label>Voice speed<input type="number" min={-5} max={5} step={1} required value={Number.isFinite(settings.rate) ? settings.rate : ''} onChange={(event) => setSettings({ ...settings, rate: event.target.valueAsNumber })} /></label></div>
      <div className="actions"><button className="primary" type="submit">Save voice settings</button>
        {playback.phase === 'idle' ? <button className="secondary" type="button" onClick={() => void playback.play('This is a local voice playback test in LocalLLM.')}>Test saved voice</button>
          : <button className="secondary" type="button" onClick={playback.stop}>Stop voice</button>}</div>
      {feedback && <p className="muted" role="status">{feedback}</p>}
    </form> : <p className="muted">No local Windows desktop voice is available.</p>}
  </section>;
}
