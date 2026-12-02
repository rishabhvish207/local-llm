import { useEffect, useState } from 'react';
import { application } from '../../../shared/branding';
import type { DesktopStatus } from '../../../shared/desktop';

export function About({ status }: { status?: DesktopStatus }) {
  const [runtime, setRuntime] = useState<string | null>();
  const [error, setError] = useState(false);
  useEffect(() => { void window.localLLM.runtimeVersion().then(setRuntime, () => setRuntime(null)); }, []);
  function open(url: string) { void window.localLLM.openLink(url).catch(() => setError(true)); }
  return <>
    <div className="intro"><h1>About {application.name}</h1><p>Local AI workspace for Windows. Development build {status?.version}.</p></div>
    <section className="panel"><h2>Components</h2>
      <dl className="storage-grid">
        <div><dt>llama.cpp CPU runtime</dt><dd>{runtime ?? (runtime === null ? 'Unavailable' : 'Checking…')}</dd></div>
        <div><dt>Electron</dt><dd>{status?.electron ?? 'Unavailable'}</dd></div>
        <div><dt>Bundled Node.js</dt><dd>{status?.node ?? 'Unavailable'}</dd></div>
        <div><dt>SQLite</dt><dd>{status?.sqlite ?? 'Unavailable'}</dd></div>
      </dl>
      <p className="muted">Maintained by {application.maintainer}. The installed runtime includes its third-party license notices.</p>
      <div className="actions"><button className="secondary" onClick={() => open(application.repository)}>GitHub repository</button>
        <button className="secondary" onClick={() => open(`${application.repository}/issues`)}>Report an issue</button>
        <button className="secondary" onClick={() => open(`${application.repository}/blob/main/docs/THIRD_PARTY_NOTICES.md`)}>Third-party notices</button></div>
      {error && <p className="notice" role="alert">The browser could not open the page.</p>}
    </section>
  </>;
}
