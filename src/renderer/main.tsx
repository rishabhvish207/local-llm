import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Aperture, ArrowLeft, Cpu, Database, HardDrive, Settings2, ShieldCheck } from 'lucide-react';
import type { DesktopApi, DesktopStatus, Theme } from '../shared/desktop';
import './styles.css';

declare global {
  interface Window { localLLM: DesktopApi }
}

const memory = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

function App() {
  const [status, setStatus] = useState<DesktopStatus>();
  const [view, setView] = useState<'setup' | 'settings'>('setup');
  const [error, setError] = useState('');
  useEffect(() => {
    void window.localLLM.status().then(setStatus).catch((reason: Error) => setError(reason.message));
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = status?.theme ?? 'dark';
  }, [status?.theme]);

  async function changeTheme(theme: Theme) {
    try {
      await window.localLLM.setTheme(theme);
      setStatus((previous) => previous && { ...previous, theme });
    } catch (reason) {
      setError(String(reason));
    }
  }

  return <div className="shell">
    <header className="topbar">
      <div className="brand"><span className="brand-icon"><Aperture size={19} aria-hidden /></span>LocalLLM</div>
      <button className="quiet" onClick={() => setView(view === 'setup' ? 'settings' : 'setup')}>
        {view === 'setup' ? <><Settings2 size={16} aria-hidden /> Settings</> : <><ArrowLeft size={16} aria-hidden /> Back to setup</>}
      </button>
    </header>
    <main className="content">
      {error && <p role="alert" className="notice">{error}</p>}
      {view === 'setup' ? <>
        <div className="intro">
          <p className="eyebrow"><ShieldCheck size={15} aria-hidden /> Local workspace</p>
          <h1>Set up LocalLLM</h1>
          <p>Local models run on this computer. Your workspace settings and conversations are stored in your Windows profile.</p>
        </div>
        <section className="panel" aria-labelledby="system-title">
          <h2 id="system-title">System check</h2>
          {status ? <dl className="checks">
            <Check icon={<Cpu size={20} />} label="Computer" value={`${status.os} · ${status.architecture}`} detail={`${status.processor} · ${memory(status.memoryBytes)} RAM`} />
            <Check icon={<HardDrive size={20} />} label="Workspace storage" value={`${memory(status.dataFreeBytes)} available`} detail="Free space on your Windows profile volume" />
            <Check icon={<Database size={20} />} label="Workspace database" value={`SQLite ${status.sqlite}`} detail={`Electron ${status.electron} · Node ${status.node}`} />
          </dl> : !error && <p role="status">Checking this computer…</p>}
        </section>
      </> : <>
        <div className="intro"><h1>Settings</h1><p>Choose how your workspace looks.</p></div>
        <section className="panel"><label htmlFor="theme">Appearance</label>
          <select id="theme" value={status?.theme ?? 'dark'} disabled={!status} onChange={(event) => void changeTheme(event.target.value as Theme)}>
            <option value="dark">Dark</option><option value="light">Light</option><option value="system">Use Windows setting</option>
          </select>
        </section>
      </>}
    </main>
    <footer className="footer">{status ? <>LocalLLM {status.version}</> : 'LocalLLM'}</footer>
  </div>;
}

function Check({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: string; detail: string }) {
  return <div className="check">
    <span className="check-icon" aria-hidden>{icon}</span>
    <div><dt>{label}</dt><dd>{value}<small>{detail}</small></dd></div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
