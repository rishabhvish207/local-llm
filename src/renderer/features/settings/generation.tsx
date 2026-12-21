import { useEffect, useState } from 'react';
import { executionDefaults, generationDefaults } from '../../../shared/desktop';
import type { ExecutionSettings, GenerationSettings } from '../../../shared/desktop';

const fields = [
  { key: 'context', title: 'Context window', min: 512, max: 16384, step: 1 },
  { key: 'maxTokens', title: 'Maximum output tokens', min: 16, max: 8192, step: 1 },
  { key: 'temperature', title: 'Temperature', min: 0, max: 2, step: 0.01 },
  { key: 'topP', title: 'Top P', min: 0.01, max: 1, step: 0.01 },
  { key: 'topK', title: 'Top K', min: 0, max: 200, step: 1 },
  { key: 'threads', title: 'CPU threads', min: 1, max: 64, step: 1 },
] as const;

export function GenerationPanel({ cores, modelId, name }: { cores: number; modelId?: string; name?: string }) {
  const [settings, setSettings] = useState<GenerationSettings>();
  const [state, setState] = useState<{ text: string; error?: boolean }>();
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let current = true;
    const load = async () => (modelId ? await window.localLLM.modelSettings(modelId) : null) ?? await window.localLLM.generationSettings();
    setSettings(undefined);
    setState(undefined);
    void load().then((settings) => { if (current) setSettings(settings); }, (error: Error) => {
      if (current) setState({ text: error.message, error: true });
    });
    return () => { current = false; };
  }, [modelId]);

  function save(value: GenerationSettings | null, message: string) {
    setSaving(true);
    const apply = async () => (modelId ? await window.localLLM.saveModelSettings(modelId, value) : await window.localLLM.saveGenerationSettings(value!))
      ?? await window.localLLM.generationSettings();
    void apply().then((saved) => {
      setSettings(saved);
      setState({ text: message });
    }, (error: Error) => {
      setState({ text: error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ''), error: true });
    }).finally(() => setSaving(false));
  }

  return <section className="panel settings-panel" aria-labelledby="generation-heading">
    <h2 id="generation-heading">{name ? `Configure ${name}` : 'Generation defaults'}</h2>
    <p className="muted">Execution, context and thread changes take effect on your next request. Auto chooses a compatible device and leaves VRAM for inference buffers and other applications. An active profile can override temperature.</p>
    {settings && <form onSubmit={(event) => { event.preventDefault(); save(settings, 'Generation settings saved.'); }}>
      <div className="settings-fields">
        <label>Execution mode<select value={(settings.execution ?? executionDefaults).mode} onChange={(event) => setSettings({ ...settings,
          execution: { ...(settings.execution ?? executionDefaults), mode: event.target.value as ExecutionSettings['mode'] } })}>
          <option value="auto">Auto</option><option value="hybrid">Hybrid CPU + GPU</option><option value="maximum">Maximum GPU</option>
          <option value="cpu">CPU Only</option><option value="advanced">Advanced</option>
        </select></label>
        {settings.execution?.mode === 'advanced' && <>
          <label>GPU backend<select value={settings.execution.backend} onChange={(event) => setSettings({ ...settings,
            execution: { ...settings.execution!, backend: event.target.value as ExecutionSettings['backend'] } })}>
            <option value="auto">Auto</option><option value="cuda">CUDA</option><option value="vulkan">Vulkan</option>
          </select></label>
          <label>GPU layers<input type="number" min={0} max={512} required value={settings.execution.layers}
            onChange={(event) => setSettings({ ...settings, execution: { ...settings.execution!, layers: event.target.valueAsNumber } })} /></label>
          <label>VRAM reserve (MiB)<input type="number" min={256} max={8192} required value={settings.execution.reserveMiB}
            onChange={(event) => setSettings({ ...settings, execution: { ...settings.execution!, reserveMiB: event.target.valueAsNumber } })} /></label>
        </>}
        {fields.map(({ key, title, min, max, step }) => <label key={key}>{title}
        <input type="number" required value={Number.isFinite(settings[key]) ? settings[key] : ''} min={min}
          max={key === 'threads' ? Math.min(max, cores) : key === 'maxTokens' ? Math.min(max, settings.context - 128) : max} step={step}
          onChange={(event) => setSettings({ ...settings, [key]: event.target.valueAsNumber })} />
      </label>)}<label>Sampling seed<input type="number" value={settings.seed ?? ''} min={0} max={4294967294} step={1} placeholder="Random"
        onChange={(event) => setSettings({ ...settings, seed: event.target.value === '' ? undefined : event.target.valueAsNumber })} /></label></div>
      <label className="actions"><input type="checkbox" checked={settings.continuousTokens !== undefined}
        onChange={e => setSettings({ ...settings, continuousTokens: e.target.checked ? Math.max(8192, settings.maxTokens) : undefined })}/> Continuous generation</label>
      {settings.continuousTokens !== undefined && <div className="settings-fields"><label>Total output budget
        <input type="number" required min={16} max={131072} value={settings.continuousTokens || ''}
          onChange={e => setSettings({ ...settings, continuousTokens: e.target.valueAsNumber })}/></label>
        <p className="muted">Continue at each output limit. Long replies can omit earlier text from the next request. Saved text stays intact.</p></div>}
      <label className="actions"><input type="checkbox" checked={!!settings.preserveHistory}
        onChange={e => setSettings({ ...settings, preserveHistory: e.target.checked })}/> Stop before trimming supplied context</label>
      <div className="actions"><button type="submit" className="primary" disabled={saving}>Save generation settings</button>
        <button type="button" className="secondary" disabled={saving} onClick={() => save(modelId ? null : { ...generationDefaults, threads: Math.min(cores, generationDefaults.threads) },
          modelId ? 'Model now uses workspace defaults.' : 'Generation defaults restored.')}>{modelId ? 'Use workspace defaults' : 'Restore defaults'}</button></div>
    </form>}
    {state && <p role={state.error ? 'alert' : 'status'} className={state.error ? 'notice' : 'muted'}>{state.text}</p>}
  </section>;
}
