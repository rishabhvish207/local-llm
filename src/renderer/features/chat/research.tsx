import { useRef, useState } from 'react';
import type { ResearchSource, TextAttachment } from '../../../shared/desktop';

export function Citation({ source, title }: { source: ResearchSource; title: string }) {
  const [error, setError] = useState('');
  return <div className="source-citation">
    <a href={source.url} onClick={(event) => {
      event.preventDefault();
      void window.localLLM.openLink(source.url).catch(() => setError('The source could not be opened.'));
    }}>Open {title} on Wikipedia</a>
    <time dateTime={new Date(source.retrievedAt).toISOString()}>Retrieved {new Date(source.retrievedAt).toLocaleDateString()}</time>
    {error && <span role="alert">{error}</span>}
  </div>;
}

export function ResearchPanel({ selected, onAdd, onClose }: { selected: TextAttachment[]; onAdd: (source: TextAttachment) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<TextAttachment[]>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');
  async function search() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setResults(undefined);
    try { setResults(await window.localLLM.searchResearch(query)); }
    catch (reason) { setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : 'Research could not be completed.'); }
    finally { pending.current = false; setBusy(false); }
  }
  return <section className="panel research-panel" id="research-panel" aria-labelledby="research-title">
    <div className="actions"><h2 id="research-title">Wikipedia research</h2><button type="button" className="quiet" onClick={onClose}>Close research</button></div>
    <p className="muted">Search sends the query you enter here to Wikipedia. Chat and attached files stay local.</p>
    <form className="actions" onSubmit={(event) => { event.preventDefault(); void search(); }}>
      <label className="sr-only" htmlFor="research-query">Wikipedia search query</label>
      <input id="research-query" value={query} onChange={(event) => setQuery(event.target.value)} maxLength={140} placeholder="Search Wikipedia" />
      <button type="submit" className="secondary" disabled={busy || query.trim().length < 2}>Search Wikipedia</button>
    </form>
    {busy && <p role="status">Searching Wikipedia</p>}
    {error && <p role="alert">{error}</p>}
    {results?.length === 0 && <p role="status">No article excerpts matched this search.</p>}
    {results?.map((file) => {
      const added = selected.some((item) => item.source?.url === file.source?.url);
      const fits = selected.length < 3 && selected.reduce((bytes, item) => bytes + item.bytes, file.bytes) <= 8192;
      return <article key={file.id}>
        <h3>{file.name}</h3>
        <p>{file.text}</p>
        {file.source && <Citation source={file.source} title={file.name} />}
        <button type="button" className="secondary" aria-label={added ? undefined : 'Attach source ' + file.name}
          disabled={added || !fits} onClick={() => onAdd(file)}>{added ? 'Attached' : 'Attach source'}</button>
      </article>;
    })}
  </section>;
}
