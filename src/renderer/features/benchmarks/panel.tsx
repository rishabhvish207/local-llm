import { useEffect, useState } from 'react';
import { RuntimePlacement } from '../settings/runtime-placement';
import type { BenchmarkRun, ModelInfo } from '../../../shared/desktop';

const rate = (value?: number) => value === undefined ? 'Unavailable' : `${value.toFixed(1)} t/s`;
const time = (value?: number) => value === undefined ? 'Unavailable' : `${(value / 1000).toFixed(2)} s`;

export function Benchmarks({ models, selected, disabled, run }: {
  models: ModelInfo[]; selected: string; disabled: boolean;
  run: (label: string, action: () => Promise<void>) => Promise<void>;
}) {
  const [runs, setRuns] = useState<BenchmarkRun[]>();
  const [id, setId] = useState(selected);
  const [mode, setMode] = useState<'' | 'cpu' | 'hybrid' | 'maximum'>('');
  const [error, setError] = useState('');
  useEffect(() => { void window.localLLM.benchmarkHistory().then(setRuns, () => setError('Could not read benchmark history.')); }, []);
  const available = models.filter((model) => model.available);
  const modelId = available.some((model) => model.id === id) ? id : available[0]?.id ?? '';
  return <>
    <div className="intro"><h1>Benchmarks</h1><p>Measure real local inference on your device with a fixed prompt and seed.</p></div>
    <section className="panel benchmark-run" aria-labelledby="run-benchmark">
      <h2 id="run-benchmark">New run</h2>
      {modelId ? <><label className="model-select">Benchmark model<select value={modelId} disabled={disabled} onChange={(event) => setId(event.target.value)}>
        {available.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
        <label className="model-select">Benchmark execution<select value={mode} disabled={disabled} onChange={(event) => setMode(event.target.value as typeof mode)}>
          <option value="">Model settings</option><option value="cpu">CPU Only</option><option value="hybrid">Hybrid CPU + GPU</option><option value="maximum">Maximum GPU</option>
        </select></label>
        <div className="actions"><button className="primary" disabled={disabled} onClick={() => void run('Running benchmark', async () => {
          const result = await window.localLLM.benchmark(modelId, mode || undefined);
          setRuns((previous) => [result, ...(previous ?? [])].slice(0, 100));
        })}>Run benchmark</button></div></> : <p className="muted">Import a GGUF model before running a benchmark.</p>}
    </section>
    <section className="panel"><h2>Saved runs</h2>
      {error && <p role="alert">{error}</p>}
      {runs?.length === 0 && <p className="muted">Completed benchmark runs appear here.</p>}
      {runs?.map((record) => <article key={record.id} className="benchmark-record">
        <h3>{record.modelName}</h3><p className="muted">{new Date(record.createdAt).toLocaleString()} · {record.backend} · {record.threads} threads{record.quantization && ` · ${record.quantization}`}</p>
        {record.execution && <RuntimePlacement execution={record.execution} />}
        <dl className="storage-grid"><div><dt>Prompt processing</dt><dd>{rate(record.metrics.promptTokensPerSecond)}</dd></div>
          <div><dt>Generation</dt><dd>{rate(record.metrics.generationTokensPerSecond)}</dd></div>
          <div><dt>First token</dt><dd>{time(record.metrics.firstTokenMs)}</dd></div>
          <div><dt>Total duration</dt><dd>{time(record.metrics.durationMs)}</dd></div>
          <div><dt>Context window</dt><dd>{record.metrics.context?.toLocaleString() ?? 'Unavailable'}</dd></div>
          <div><dt>Output tokens</dt><dd>{record.metrics.outputTokens?.toLocaleString() ?? 'Unavailable'}</dd></div></dl>
        <p className="muted">llama.cpp {record.runtime} · {record.reason === 'length' ? 'Reached run token budget' : 'Finished'}</p>
      </article>)}
    </section>
  </>;
}
