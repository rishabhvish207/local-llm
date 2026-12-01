import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Aperture, ArrowLeft, Cpu, Database, Folder, HardDrive, MessageSquare, Send, Settings2, ShieldCheck, Square } from 'lucide-react';
import { starterModel } from '../shared/desktop';
import type { ChatMessage, DesktopApi, DesktopStatus, DiskSpace, DownloadProgress, SetupStatus, Theme } from '../shared/desktop';
import './styles.css';

declare global {
  interface Window { localLLM: DesktopApi }
}

const memory = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const fileSize = (bytes: number) => bytes >= 1024 ** 3 ? memory(bytes) : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
type View = 'setup' | 'models' | 'settings' | 'chat';

function App() {
  const [status, setStatus] = useState<DesktopStatus>();
  const [setup, setSetup] = useState<SetupStatus>();
  const [view, setView] = useState<View>('setup');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [candidate, setCandidate] = useState<DiskSpace>();
  const [selected, setSelected] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [delta, setDelta] = useState('');
  const [draft, setDraft] = useState('');
  const [progress, setProgress] = useState<DownloadProgress>();
  const modelId = setup?.models.some((model) => model.id === selected && model.available) ? selected
    : (setup?.verifiedModel ?? setup?.models.find((model) => model.available)?.id ?? '');

  useEffect(() => {
    void Promise.all([window.localLLM.status(), window.localLLM.setup()]).then(([system, initial]) => {
      setStatus(system);
      setSetup(initial);
      setView(initial.completed ? 'chat' : 'setup');
    }).catch((reason: Error) => setError(reason.message));
    const offMessage = window.localLLM.onDelta((chunk) => setDelta((current) => current + chunk));
    const offDownload = window.localLLM.onDownloadProgress(setProgress);
    return () => { offMessage(); offDownload(); };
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

  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    setNotice('');
    try { await action(); }
    catch (reason) { setError((reason instanceof Error ? reason.message : String(reason)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')); }
    finally { setBusy(''); }
  }

  async function refresh() { setSetup(await window.localLLM.setup()); }

  function navigate(destination: View) {
    setError('');
    setNotice('');
    setView(destination);
  }

  async function send() {
    const prompt = draft.trim();
    if (!prompt || !modelId || busy) return;
    const context: ChatMessage[] = [...messages, { role: 'user', content: prompt }];
    setDraft('');
    setMessages(context);
    setDelta('');
    await run('Generating', async () => {
      try {
        const answer = await window.localLLM.generate(modelId, context);
        setMessages([...context, { role: 'assistant', content: answer }]);
      } catch (error) {
        setMessages(messages);
        setDraft(prompt);
        throw error;
      } finally { setDelta(''); }
    });
  }

  function chooseFolder() { return run('Choosing folder', async () => {
    const chosen = await window.localLLM.pickLibrary();
    if (chosen) setCandidate(chosen);
  }); }

  function confirmFolder() { return run('Preparing storage', async () => {
    await window.localLLM.confirmLibrary(); await refresh(); setCandidate(undefined);
  }); }

  function importModel(source: 'copy' | 'reference') { return run('Importing model', async () => {
    const model = await window.localLLM.importModel(source);
    if (model) { setSelected(model.id); await refresh(); }
  }); }

  function finish(model?: string) { return run(model ? 'Testing local inference' : 'Saving setup', async () => {
    await window.localLLM.finishSetup(model); await refresh(); navigate('chat');
  }); }

  function downloadStarter() { return run('Downloading starter model', async () => {
    setProgress(undefined);
    const model = await window.localLLM.downloadStarter();
    setSelected(model.id);
    await refresh();
    setNotice('Starter model installed and SHA-256 verified.');
  }); }

  return <div className="shell">
    <header className="topbar">
      <div className="brand"><span className="brand-icon"><Aperture size={19} aria-hidden /></span>LocalLLM</div>
      <nav aria-label="Workspace">
        {setup?.completed && <>
          <button className="quiet" disabled={!!busy} aria-current={view === 'chat' ? 'page' : undefined} onClick={() => navigate('chat')}><MessageSquare size={16} aria-hidden /> Chat</button>
          <button className="quiet" disabled={!!busy} aria-current={view === 'models' ? 'page' : undefined} onClick={() => navigate('models')}><Folder size={16} aria-hidden /> Models</button>
        </>}
        <button className="quiet" disabled={!!busy} onClick={() => navigate(view === 'settings' ? setup?.completed ? 'chat' : 'setup' : 'settings')}>
          {view === 'settings' ? <><ArrowLeft size={16} aria-hidden /> Back</> : <><Settings2 size={16} aria-hidden /> Settings</>}
        </button>
      </nav>
    </header>
    <main className="content">
      {error && <p role="alert" className="notice">{error}</p>}
      {notice && <p role="status" className="notice success">{notice}</p>}
      {busy && <div className="operation" role="status">{busy}…{busy === 'Testing local inference' && <button className="secondary" onClick={() => void window.localLLM.cancel()}>Stop test</button>}</div>}
      {busy === 'Downloading starter model' && <DownloadStatus progress={progress} />}
      {view === 'setup' ? <>
        <div className="intro">
          <p className="eyebrow"><ShieldCheck size={15} aria-hidden /> Local workspace</p>
          <h1>Set up LocalLLM</h1>
          <p>Choose where to keep your models, then import a GGUF file and test the CPU runtime on this computer.</p>
        </div>
        {setup && <>
          <section className="panel" aria-labelledby="storage-title">
            <h2 id="storage-title">Model storage</h2>
            <p className="muted">LocalLLM creates a dedicated folder for managed models. Keep 128 MiB free in addition to the model’s file size.</p>
            <p className="path">{candidate?.path ?? setup.library?.path ?? `${setup.defaultParent}\\LocalLLM Models`}</p>
            {candidate && <p className="muted">{memory(candidate.freeBytes)} available</p>}
            {setup.library?.issue && <p className="notice">{setup.library.issue}</p>}
            <div className="disk-list" aria-label="Available volumes">{setup.disks.map((disk) => <span key={disk.path}>{disk.path} · {memory(disk.freeBytes)} free of {memory(disk.totalBytes)}</span>)}</div>
            <div className="actions">
              <button className="secondary" disabled={!!busy} onClick={() => void chooseFolder()}>Choose folder</button>
              <button className="primary" disabled={!!busy || (!!setup.library?.space && !candidate)} onClick={() => void confirmFolder()}>{setup.library?.space && !candidate ? 'Folder confirmed' : 'Confirm folder'}</button>
            </div>
          </section>
          <section className="panel" aria-labelledby="models-title">
            <h2 id="models-title">Local model</h2>
            <p className="muted">{setup.runtime.available ? (modelId ? 'The bundled CPU runtime is ready to test.' : 'Runtime ready · model needed') : 'The CPU runtime is missing. Reinstall LocalLLM to repair it.'}</p>
            {setup.models.some((model) => model.available) && <ModelSelect setup={setup} id={modelId} change={setSelected} disabled={!!busy} />}
            <div className="actions">
              <button className="secondary" disabled={!!busy || !setup.library?.space} onClick={() => void importModel('copy')}>Copy GGUF into library</button>
              <button className="secondary" disabled={!!busy || !setup.library?.space} onClick={() => void importModel('reference')}>Reference original GGUF</button>
            </div>
            {!setup.models.some((model) => model.name === starterModel.name) && <StarterDownload disabled={!!busy || !setup.library?.space} onDownload={downloadStarter} />}
            <div className="actions">
              <button className="primary" disabled={!!busy || !modelId || !setup.runtime.available} onClick={() => void finish(modelId)}>Run inference test</button>
              <button className="quiet" disabled={!!busy || !setup.library?.space} onClick={() => void finish()}>Finish without model</button>
            </div>
          </section>
        </>}
        <section className="panel" aria-labelledby="system-title">
          <h2 id="system-title">System check</h2>
          {status ? <dl className="checks">
            <Check icon={<Cpu size={20} />} label="Computer" value={`${status.os} · ${status.architecture}`} detail={`${status.processor} · ${memory(status.memoryBytes)} RAM`} />
            <Check icon={<HardDrive size={20} />} label="Workspace storage" value={`${memory(status.dataFreeBytes)} available`} detail="Free space on your Windows profile volume" />
            <Check icon={<Database size={20} />} label="Workspace database" value={`SQLite ${status.sqlite}`} detail={`Electron ${status.electron} · Node ${status.node}`} />
          </dl> : !error && <p role="status">Checking this computer…</p>}
        </section>
      </> : view === 'settings' ? <>
        <div className="intro"><h1>Settings</h1><p>Choose how your workspace looks.</p></div>
        <section className="panel"><label htmlFor="theme">Appearance</label>
          <select id="theme" value={status?.theme ?? 'dark'} disabled={!status} onChange={(event) => void changeTheme(event.target.value as Theme)}>
            <option value="dark">Dark</option><option value="light">Light</option><option value="system">Use Windows setting</option>
          </select>
        </section>
        <section className="panel"><h2>Setup and repair</h2><p className="muted">Open the setup tools to check the runtime and model storage.</p>
          <div className="actions"><button className="secondary" onClick={() => navigate('setup')}>Open setup</button></div></section>
      </> : view === 'models' && setup ? <>
        <div className="intro"><h1>Model library</h1><p>Import GGUF files for local CPU inference.</p></div>
        <section className="panel"><h2>Storage</h2><p className="path">{setup.library?.path}</p>
          {setup.library?.space && <p className="muted">{memory(setup.library.space.freeBytes)} available · {fileSize(setup.models.filter((model) => model.source === 'copy' && model.available).reduce((total, model) => total + model.bytes, 0))} in managed GGUF files</p>}
          {setup.library?.issue && <p className="notice">{setup.library.issue}</p>}
          <div className="actions"><button className="secondary" disabled={!!busy || !setup.library?.space} onClick={() => void importModel('copy')}>Copy GGUF into library</button>
            <button className="secondary" disabled={!!busy || !setup.library?.space} onClick={() => void importModel('reference')}>Reference original GGUF</button>
            <button className="quiet" disabled={!!busy} onClick={() => void run('Checking model files', refresh)}>Refresh</button></div>
        </section>
        <section className="panel"><h2>Registered models</h2>
          {setup.models.length === 0 && <p className="muted">Import a GGUF file to start chatting.</p>}
          {setup.models.map((model) => <article className="model-row" key={model.id}>
            <div><h3>{model.name}</h3><p className="muted">{model.source === 'copy' ? 'Managed copy' : 'External reference'} · {fileSize(model.bytes)} · GGUF v{model.ggufVersion}{!model.available && ' · File unavailable'}</p><p className="path">{model.path}</p></div>
            <button className="secondary" aria-label={`Remove ${model.name}`} disabled={!!busy} onClick={() => void run('Removing model', async () => {
              const bytes = await window.localLLM.removeModel(model.id);
              if (bytes !== undefined) { await refresh(); setNotice(bytes > 0 ? `Removed a ${fileSize(bytes)} model file.` : 'Removed the model registration.'); }
            })}>Remove</button>
          </article>)}
        </section>
        {!setup.models.some((model) => model.name === starterModel.name) && <section className="panel"><h2>Starter model</h2>
          <StarterDownload disabled={!!busy || !setup.library?.space} onDownload={downloadStarter} /></section>}
      </> : view === 'chat' && setup ? <>
        <div className="intro"><h1>Local chat</h1><p>This session’s messages are kept in memory.</p></div>
        {modelId ? <>
          <section className="panel"><ModelSelect setup={setup} id={modelId} change={setSelected} disabled={!!busy} /></section>
          <section className="panel chat" aria-label="Conversation">
            {messages.length === 0 && <p className="muted">Start a conversation with the selected model.</p>}
            {messages.map((message, index) => <ChatBubble key={index} message={message} />)}
            {delta && <ChatBubble message={{ role: 'assistant', content: delta }} />}
          </section>
          <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(); }}>
            <label className="sr-only" htmlFor="message">Message</label>
            <textarea id="message" value={draft} maxLength={16000} placeholder="Write a message" onChange={(event) => setDraft(event.target.value)} />
            {busy === 'Generating' ? <button className="secondary" type="button" onClick={() => void window.localLLM.cancel()}><Square size={16} aria-hidden /> Stop</button>
              : <button className="primary" type="submit" disabled={!!busy || !draft.trim()}><Send size={16} aria-hidden /> Send</button>}
          </form>
        </> : <section className="panel"><h2>Model needed</h2><p className="muted">Import a local GGUF to use chat.</p><div className="actions"><button className="primary" onClick={() => navigate('models')}>Open model library</button></div></section>}
      </> : null}
    </main>
    <footer className="footer">{status ? <>LocalLLM {status.version}</> : 'LocalLLM'}</footer>
  </div>;
}

function StarterDownload({ disabled, onDownload }: { disabled: boolean; onDownload: () => void }) {
  return <div className="starter"><p className="muted">{starterModel.name} · {fileSize(starterModel.bytes)} · {starterModel.license}. Uses an internet connection to Hugging Face.</p>
    <button className="secondary" disabled={disabled} onClick={onDownload}>Download starter model</button></div>;
}

function DownloadStatus({ progress }: { progress?: DownloadProgress }) {
  const eta = progress && progress.bytesPerSecond > 0 ? Math.ceil((progress.totalBytes - progress.receivedBytes) / progress.bytesPerSecond) : undefined;
  const verifying = progress?.receivedBytes === progress?.totalBytes && !!progress;
  return <section className="panel download" aria-label="Download progress">
    <progress aria-label="Starter model bytes received" max={starterModel.bytes} value={progress?.receivedBytes} />
    <p className="muted">{verifying ? 'Verifying SHA-256…' : progress
      ? `${fileSize(progress.receivedBytes)} of ${fileSize(progress.totalBytes)}${progress.bytesPerSecond > 0 ? ` · ${fileSize(progress.bytesPerSecond)}/s` : ''}${eta ? ` · about ${eta}s remaining` : ''}${progress.resumed ? ' · Resumed' : ''}`
      : 'Connecting to Hugging Face…'}</p>
    <button className="secondary" onClick={() => void window.localLLM.cancelDownload()}>Stop download</button>
  </section>;
}

function ModelSelect({ setup, id, change, disabled }: { setup: SetupStatus; id: string; change: (id: string) => void; disabled: boolean }) {
  return <label className="model-select">Model<select value={id} disabled={disabled} onChange={(event) => change(event.target.value)}>
    {setup.models.filter((model) => model.available).map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
  </select></label>;
}

function ChatBubble({ message }: { message: ChatMessage }) {
  return <article className={`bubble ${message.role}`}><h3>{message.role === 'user' ? 'You' : 'Local model'}</h3><p>{message.content}</p></article>;
}

function Check({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: string; detail: string }) {
  return <div className="check">
    <span className="check-icon" aria-hidden>{icon}</span>
    <div><dt>{label}</dt><dd>{value}<small>{detail}</small></dd></div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
