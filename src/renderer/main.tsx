import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Aperture, ArrowLeft, Cpu, Database, Folder, Gauge, Globe, HardDrive, ImagePlus, MessageSquare, Mic, PanelLeft, Paperclip, Send, Settings2, ShieldCheck, Square, UserRound, X } from 'lucide-react';
import { starterModel } from '../shared/desktop';
import type { CatalogFiles, CatalogSearch, ChatMessage, ConversationSummary, DesktopApi, DesktopRecognizer, DesktopStatus, DiskSpace, DownloadProgress, GenerationMetrics, ImageAttachment, Profile, ProfileInput, SetupStatus, TextAttachment, Theme } from '../shared/desktop';
import { ChatBubble } from './features/chat/message';
import { GenerationPanel } from './features/settings/generation';
import { StorageOverview, capacity } from './features/models/storage';
import { Benchmarks } from './features/benchmarks/panel';
import { About } from './features/about/panel';
import { Backups } from './features/settings/backups';
import { useVoicePlayback, VoicePanel } from './features/settings/voice';
import { useDictation } from './features/chat/dictation';
import { ResearchPanel } from './features/chat/research';
import { application } from '../shared/branding';
import './styles.css';

declare global {
  interface Window { localLLM: DesktopApi }
}

const memory = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
const fileSize = (bytes: number) => bytes >= 1024 ** 3 ? memory(bytes) : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
const downloadLabel = 'Downloading model';
type View = 'setup' | 'models' | 'profiles' | 'settings' | 'chat' | 'benchmarks' | 'about';

function App() {
  const voice = useVoicePlayback();
  const [canSpeak, setCanSpeak] = useState(false);
  const [status, setStatus] = useState<DesktopStatus>();
  const [setup, setSetup] = useState<SetupStatus>();
  const [view, setView] = useState<View>('setup');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [candidate, setCandidate] = useState<DiskSpace>();
  const [selected, setSelected] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [stream, setStream] = useState<{ answer: string; reasoning: string; stage?: string; metrics?: GenerationMetrics }>();
  const activeStream = useRef<{ id: string; answer: string; reasoning: string }>(null);
  const [collapsed, setCollapsed] = useState(false);
  const chatScroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [draft, setDraft] = useState('');
  const dictation = useDictation((text) => setDraft((current) => `${current}${current && !/\s$/.test(current) ? ' ' : ''}${text}`.slice(0, 16000)));
  const [recognizers, setRecognizers] = useState<DesktopRecognizer[]>([]);
  const [recognizerId, setRecognizerId] = useState('');
  const [pendingFiles, setPendingFiles] = useState<TextAttachment[]>([]);
  const [showResearch, setShowResearch] = useState(false);
  const [picture, setPicture] = useState<ImageAttachment>();
  const [editing, setEditing] = useState<number>();
  const composerField = useRef<HTMLTextAreaElement>(null);
  const [progress, setProgress] = useState<DownloadProgress>();
  const [history, setHistory] = useState<ConversationSummary[]>([]);
  const [savedChat, setSavedChat] = useState<ConversationSummary>();
  const [temporary, setTemporary] = useState(false);
  const [historyQuery, setHistoryQuery] = useState('');
  const [rename, setRename] = useState<string>();
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profileId, setProfileId] = useState('');
  const [configuration, setConfiguration] = useState<string>();
  const modelId = setup?.models.some((model) => model.id === selected && model.available) ? selected
    : (setup?.verifiedModel ?? setup?.models.find((model) => model.available)?.id ?? '');
  const canUseVision = setup?.models.find((model) => model.id === modelId)?.vision?.available === true;

  useEffect(() => {
    void window.localLLM.voiceOptions().then(({ voices }) => setCanSpeak(voices.length > 0), () => undefined);
    void window.localLLM.recognizers().then((options) => {
      setRecognizers(options);
      const local = options.find(({ culture }) => culture === navigator.language) ?? options[0];
      if (local) setRecognizerId(local.id);
    }, () => undefined);
    void Promise.all([window.localLLM.status(), window.localLLM.setup(), window.localLLM.chats(''), window.localLLM.profiles()]).then(([system, initial, chats, savedProfiles]) => {
      setStatus(system);
      if (system.recoveredWorkspace) setNotice('The workspace restarted after an interruption. Open your saved chat to review the last reply.');
      setSetup(initial);
      setHistory(chats);
      setProfiles(savedProfiles);
      setView(initial.completed ? 'chat' : 'setup');
    }).catch((reason: Error) => setError(reason.message));
    const offMessage = window.localLLM.onDelta((update) => {
      const active = activeStream.current;
      if (!active || active.id !== update.operationId) return;
      if (update.type === 'answer' || update.type === 'reasoning') active[update.type] += update.text;
      const { answer, reasoning } = active;
      setStream((previous) => ({ ...previous, answer, reasoning,
        ...(update.type === 'status' ? { stage: update.stage } : {}), ...(update.type === 'metrics' ? { metrics: update.metrics } : {}),
      }));
    });
    const offDownload = window.localLLM.onDownloadProgress(setProgress);
    return () => { offMessage(); offDownload(); };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = status?.theme ?? 'dark';
  }, [status?.theme]);
  useEffect(() => {
    const panel = chatScroll.current;
    if (panel && follow.current) panel.scrollTop = panel.scrollHeight;
  }, [messages, stream, view]);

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
  async function refreshHistory(query = historyQuery) { setHistory(await window.localLLM.chats(query)); }
  async function refreshProfiles() { setProfiles(await window.localLLM.profiles()); }

  function newChat(isTemporary: boolean) {
    setShowResearch(false);
    if (dictation.phase !== 'idle') dictation.cancel();
    setSavedChat(undefined);
    setTemporary(isTemporary);
    setMessages([]);
    setStream(undefined);
    follow.current = true;
    setDraft('');
    setPendingFiles([]);
    setPicture(undefined);
    setEditing(undefined);
    setRename(undefined);
    setError('');
  }

  function openChat(id: string) { return run('Opening chat', async () => {
    setShowResearch(false);
    if (dictation.phase !== 'idle') dictation.cancel();
    const { messages, ...chat } = await window.localLLM.chat(id);
    setMessages(messages);
    setSavedChat(chat);
    setSelected(chat.modelId ?? '');
    setProfileId(chat.profileId ?? '');
    setTemporary(false);
    setDraft('');
    setPendingFiles([]);
    setPicture(undefined);
    setEditing(undefined);
    setRename(undefined);
  }); }

  function navigate(destination: View) {
    setShowResearch(false);
    if (dictation.phase !== 'idle') dictation.cancel();
    setError('');
    setNotice('');
    setView(destination);
  }

  function pickAttachments() { return run('Choosing attachments', async () => {
    const files = await window.localLLM.pickAttachments();
    const combined = [...pendingFiles, ...files];
    if (combined.length > 3 || combined.reduce((sum, file) => sum + file.bytes, 0) > 8192) throw new Error('Attach up to three text files totaling 8 KiB.');
    setPendingFiles(combined);
  }); }

  function addPicture(file?: File) { return run('Preparing image', async () => {
    if (!canUseVision) throw new Error('Choose a model with a verified vision projector to attach an image.');
    if (file && file.size > 2 * 1024 ** 2) throw new Error('Choose a PNG image no larger than 2 MiB.');
    const selected = file ? await window.localLLM.importImage(new Uint8Array(await file.arrayBuffer()), file.name || 'Pasted image.png') : await window.localLLM.pickImage();
    if (selected) setPicture(selected);
  }); }

  function beginEdit(index: number) {
    const message = messages[index];
    if (!message || message.role !== 'user') return;
    setDraft(message.content);
    setEditing(index);
    setPendingFiles([]);
    setPicture(undefined);
    composerField.current?.focus();
  }

  async function send(override?: string, forkIndex = override ? undefined : editing) {
    const prompt = (override ?? draft).trim();
    if (!prompt || !modelId || busy || activeStream.current || dictation.phase !== 'idle' || (picture && !canUseVision)) return;
    const operation = { id: crypto.randomUUID(), answer: '', reasoning: '' };
    activeStream.current = operation;
    setShowResearch(false);
    const original = forkIndex === undefined ? undefined : messages[forkIndex];
    const branch = savedChat && original?.ordinal ? { conversationId: savedChat.id, userOrdinal: original.ordinal } : undefined;
    const selectedFiles = override ? [] : pendingFiles;
    const files = selectedFiles.length ? selectedFiles : original?.attachments ?? [];
    const selectedImage = override ? undefined : picture;
    const pictures = selectedImage ? [selectedImage] : original?.images ?? [];
    const context: ChatMessage[] = [...(forkIndex === undefined ? messages : messages.slice(0, forkIndex)), { role: 'user', content: prompt, attachments: files, images: pictures }];
    if (!override) { setDraft(''); setPendingFiles([]); setPicture(undefined); }
    setError('');
    follow.current = true;
    setMessages(context);
    setStream({ answer: '', reasoning: '' });
    try {
      const input: ChatMessage[] = temporary ? context.slice(-39).filter((message) => message.content.trim()) : [{ role: 'user', content: prompt }];
      const activeProfile = profiles.find(({ id }) => id === profileId);
      const picked = branch && !selectedFiles.length ? undefined : files.map((file) => file.id);
      const imageId = branch && !selectedImage ? undefined : pictures[0]?.id ?? null;
      const result = await window.localLLM.generate(modelId, input, temporary ? null : branch ? 'new' : savedChat?.id ?? 'new', activeProfile?.id ?? null, operation.id, picked, branch, imageId);
      if (!temporary && !result.conversation && result.completion.reason === 'stopped') {
        setMessages(messages);
        if (!override) { setDraft((current) => current || prompt); setPendingFiles(selectedFiles); setPicture(selectedImage); }
      } else {
        setMessages([...context, { role: 'assistant', content: result.answer, reasoning: result.reasoning, generation: result.completion }]);
      }
      if (result.conversation) {
        setSavedChat(result.conversation);
        setMessages((await window.localLLM.chat(result.conversation.id)).messages);
        await refreshHistory();
      }
      setEditing(undefined);
    } catch (error) {
      if (branch && !operation.answer && !operation.reasoning) setMessages(messages);
      else setMessages([...context, { role: 'assistant', content: operation.answer, reasoning: operation.reasoning,
        generation: { reason: 'failed', detail: error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : 'Generation failed.' } }]);
      if (!override && !operation.answer && !operation.reasoning) { setDraft((current) => current || prompt); setPendingFiles(selectedFiles); setPicture(selectedImage); }
    } finally {
      activeStream.current = null;
      setStream(undefined);
    }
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

  function downloadStarter() { return run(downloadLabel, async () => {
    setProgress(undefined);
    const model = await window.localLLM.downloadStarter();
    setSelected(model.id);
    await refresh();
    setNotice('Starter model installed and SHA-256 verified.');
  }); }

  function downloadCatalog(token: string) { return run(downloadLabel, async () => {
    setProgress(undefined);
    const model = await window.localLLM.downloadCatalog(token);
    if (!model) return;
    setSelected(model.id);
    await refresh();
    setNotice(`${model.name} installed and SHA-256 verified.`);
  }); }

  return <div className={view === 'chat' ? 'shell workspace-shell' : 'shell'}>
    {voice.player}
    <header className="topbar">
      <div className="brand"><span className="brand-icon"><Aperture size={19} aria-hidden /></span>{application.name}</div>
      <nav aria-label="Workspace">
        {setup?.completed && <>
          <button className="quiet" disabled={!!busy} aria-current={view === 'chat' ? 'page' : undefined} onClick={() => navigate('chat')}><MessageSquare size={16} aria-hidden /> Chat</button>
          <button className="quiet" disabled={!!busy} aria-current={view === 'models' ? 'page' : undefined} onClick={() => navigate('models')}><Folder size={16} aria-hidden /> Models</button>
          <button className="quiet" disabled={!!busy} aria-current={view === 'profiles' ? 'page' : undefined} onClick={() => navigate('profiles')}><UserRound size={16} aria-hidden /> Profiles</button>
          <button className="quiet" disabled={!!busy} aria-current={view === 'benchmarks' ? 'page' : undefined} onClick={() => navigate('benchmarks')}><Gauge size={16} aria-hidden /> Benchmarks</button>
        </>}
        <button className="quiet" disabled={!!busy} onClick={() => navigate(view === 'settings' ? setup?.completed ? 'chat' : 'setup' : 'settings')}>
          {view === 'settings' ? <><ArrowLeft size={16} aria-hidden /> Back</> : <><Settings2 size={16} aria-hidden /> Settings</>}
        </button>
      </nav>
    </header>
    <main className={view === 'chat' ? 'content chat-view' : 'content'}>
      {voice.error && <p className="notice" role="alert">{voice.error}</p>}
      {error && <p role="alert" className="notice">{error}</p>}
      {notice && <p role="status" className="notice success">{notice}</p>}
      {busy && <div className="operation" role="status">{busy}…{busy === 'Testing local inference' && <button className="secondary" onClick={() => void window.localLLM.cancel()}>Stop test</button>}
        {busy === 'Moving model library' && <button className="secondary" onClick={() => void window.localLLM.cancelRelocation()}>Stop move</button>}</div>}
      {busy === downloadLabel && <DownloadStatus progress={progress} />}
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
        <GenerationPanel cores={status?.logicalCores ?? 1} />
        <VoicePanel playback={voice} />
        <Backups busy={!!busy || !!stream} run={run} report={setNotice} refresh={async () => {
          await Promise.all([refreshHistory(), refreshProfiles(), window.localLLM.status().then(setStatus)]);
        }} />
        <section className="panel"><h2>Workspace</h2><p className="muted">Check the runtime, model storage and installed component versions.</p>
          <div className="actions"><button className="secondary" onClick={() => navigate('setup')}>Open setup</button><button className="secondary" onClick={() => navigate('about')}>About {application.name}</button></div></section>
      </> : view === 'about' ? <About status={status} /> : view === 'benchmarks' && setup ?
        <Benchmarks models={setup.models} selected={modelId} disabled={!!busy || !!stream} run={run} />
      : view === 'models' && setup ? <>
        <div className="intro"><h1>Model library</h1><p>Import GGUF files for local CPU inference.</p></div>
        <section className="panel"><h2>Storage</h2><StorageOverview library={setup.library} />
          {setup.library?.issue && <p className="notice">{setup.library.issue}</p>}
          {setup.relocation && <p className="notice">Pending model library move to {setup.relocation.destination}. Reconnect both locations to resume.</p>}
          <div className="actions"><button className="secondary" disabled={!!busy || !setup.library?.space} onClick={() => void importModel('copy')}>Copy GGUF into library</button>
            <button className="secondary" disabled={!!busy || !setup.library?.space} onClick={() => void importModel('reference')}>Reference original GGUF</button>
            <button className="secondary" disabled={!!busy || !!stream || (!setup.library?.space && !setup.relocation)} onClick={() => void run('Moving model library', async () => {
              try { if (await window.localLLM.relocateLibrary()) setNotice('Model library moved and verified.'); }
              finally { await refresh(); }
            })}>{setup.relocation ? 'Resume library move' : 'Move library'}</button>
            <button className="quiet" disabled={!!busy} onClick={() => void run('Checking model files', refresh)}>Refresh</button></div>
        </section>
        <section className="panel"><h2>Registered models</h2>
          {setup.models.length === 0 && <p className="muted">Import a GGUF file to start chatting.</p>}
          {setup.models.map((model) => <article className="model-row" key={model.id}>
            <div><h3>{model.name}</h3><p className="muted">{model.source === 'copy' ? 'Managed copy' : 'External reference'} · {fileSize(model.bytes)} · GGUF v{model.ggufVersion}{!model.available && ' · File unavailable'}</p><p className="path">{model.path}</p>
              {(model.metadata?.architecture || model.metadata?.quantization || model.metadata?.contextLength) && <p className="muted">{[model.metadata.architecture, model.metadata.quantization, model.metadata.contextLength ? `${model.metadata.contextLength.toLocaleString()} model context` : undefined].filter(Boolean).join(' · ')}</p>}
              {model.vision && <p className="muted">{model.vision.available ? 'Vision verified · external GGUF projector' : 'Paired projector unavailable'}</p>}
              {model.origin && <p className="path">Source: {model.origin}</p>}</div>
            <div className="chat-actions model-actions">
              {model.available && <><button type="button" className="secondary" disabled={!!stream || !!busy} aria-label={`Chat with ${model.name}`} onClick={() => { newChat(false); setSelected(model.id); navigate('chat'); }}>Chat</button>
                <button type="button" className="secondary" aria-label={`Configure ${model.name}`} disabled={!!busy} onClick={() => setConfiguration(configuration === model.id ? undefined : model.id)}>Configure</button>
                <button type="button" className="quiet" aria-label={`Pair projector for ${model.name}`} disabled={!!busy || !!stream} onClick={() => void run('Verifying vision projector', async () => {
                  if (await window.localLLM.pairProjector(model.id)) { await refresh(); setNotice('Vision projector verified.'); }
                })}>{model.vision ? 'Change projector' : 'Pair projector'}</button>
                {model.vision && <button type="button" className="quiet" disabled={!!busy || !!stream} onClick={() => void run('Unpairing projector', async () => {
                  await window.localLLM.unpairProjector(model.id); await refresh();
                })}>Unpair projector</button>}
                <button type="button" className="quiet" aria-label={`Show ${model.name} in Explorer`} disabled={!!busy} onClick={() => void run('Opening Explorer', () => window.localLLM.revealModel(model.id))}>Show in Explorer</button></>}
              <button className="secondary" aria-label={`Remove ${model.name}`} disabled={!!busy || !!stream} onClick={() => void run('Removing model', async () => {
                const result = await window.localLLM.removeModel(model.id);
                if (!result) return;
                await refresh();
                const detail = result.availableBefore !== undefined && result.availableAfter !== undefined
                  ? ` Volume available before ${capacity(result.availableBefore)} and after ${capacity(result.availableAfter)}.` : '';
                setNotice(result.removedFileBytes ? `Removed a ${fileSize(result.removedFileBytes)} model file.${detail}` : 'Removed the model registration.');
              })}>Remove</button>
            </div>
          </article>)}
        </section>
        {setup.models.filter((model) => model.id === configuration).map((model) => <GenerationPanel key={model.id} cores={status?.logicalCores ?? 1} modelId={model.id} name={model.name} />)}
        {!setup.models.some((model) => model.name === starterModel.name) && <section className="panel"><h2>Starter model</h2>
          <StarterDownload disabled={!!busy || !setup.library?.space} onDownload={downloadStarter} /></section>}
        <ModelCatalog run={run} disabled={!!busy} install={downloadCatalog} canInstall={!!setup.library?.space} memoryBytes={status?.memoryBytes} />
      </> : view === 'profiles' && setup ? <Profiles profiles={profiles} setup={setup} busy={!!busy} refresh={refreshProfiles} run={run} /> : view === 'chat' && setup ? <>
        <div className={`chat-layout${collapsed ? ' collapsed' : ''}`}>
          <aside className="history" aria-label="Chat history" hidden={collapsed}>
            <h2>Chat history</h2>
            <div className="actions"><button className="secondary" disabled={!!busy || !!stream} onClick={() => newChat(false)}>New chat</button>
              <button className="quiet" disabled={!!busy || !!stream} onClick={() => newChat(true)}>Temporary chat</button></div>
            <form className="history-search" onSubmit={(event) => { event.preventDefault(); void run('Searching chats', () => refreshHistory()); }}>
              <label className="sr-only" htmlFor="history-query">Search chats</label>
              <input id="history-query" type="search" placeholder="Search chats" maxLength={100} value={historyQuery} onChange={(event) => setHistoryQuery(event.target.value)} />
              <button className="secondary" disabled={!!busy}>Search</button>
            </form>
            <ul>{history.map((conversation) => <li key={conversation.id}>
              <button className="history-item" disabled={!!busy || !!stream} aria-current={savedChat?.id === conversation.id ? 'true' : undefined} onClick={() => void openChat(conversation.id)}>
                {conversation.pinned && <span className="muted">Pinned · </span>}{conversation.title}</button>
            </li>)}</ul>
            {!history.length && <p className="muted">{historyQuery ? 'No matching chats.' : 'Saved chats appear here.'}</p>}
          </aside>
          <div className="chat-column">
        <div className="chat-title"><button className="icon-button" type="button" title={collapsed ? 'Show history' : 'Hide history'} aria-label={collapsed ? 'Show history' : 'Hide history'} aria-expanded={!collapsed} onClick={() => setCollapsed(!collapsed)}><PanelLeft size={18} aria-hidden /></button>
          <div><h1>Local chat</h1><p>{temporary ? 'Temporary chat' : savedChat?.title ?? 'New conversation'}</p></div></div>
        {savedChat && <section className="panel">
          {rename !== undefined ? <form className="history-search" onSubmit={(event) => {
            event.preventDefault();
            void run('Renaming chat', async () => {
              await window.localLLM.renameChat(savedChat.id, rename);
              setSavedChat({ ...savedChat, title: rename.trim() }); setRename(undefined); await refreshHistory();
            });
          }}><label className="sr-only" htmlFor="chat-title">Chat title</label>
            <input id="chat-title" value={rename} maxLength={100} onChange={(event) => setRename(event.target.value)} />
            <button className="secondary" disabled={!!busy || !rename.trim()}>Save title</button>
            <button type="button" className="quiet" onClick={() => setRename(undefined)}>Cancel</button></form>
            : <div className="chat-actions"><button className="secondary" disabled={!!busy} onClick={() => setRename(savedChat.title)}>Rename</button>
              <button className="secondary" disabled={!!busy} onClick={() => void run('Updating chat pin', async () => {
                await window.localLLM.pinChat(savedChat.id, !savedChat.pinned);
                setSavedChat({ ...savedChat, pinned: !savedChat.pinned }); await refreshHistory();
              })}>{savedChat.pinned ? 'Unpin' : 'Pin'}</button>
              <button className="quiet" disabled={!!busy || !!stream} onClick={() => void run('Exporting chat', async () => {
                if (await window.localLLM.exportChat(savedChat.id, 'markdown')) setNotice('Conversation exported as Markdown.');
              })}>Export Markdown</button>
              <button className="quiet" disabled={!!busy || !!stream} onClick={() => void run('Exporting chat', async () => {
                if (await window.localLLM.exportChat(savedChat.id, 'json')) setNotice('Conversation exported as JSON.');
              })}>Export JSON</button>
              <button className="quiet" disabled={!!busy} onClick={() => void run('Deleting chat', async () => {
                if (await window.localLLM.removeChat(savedChat.id)) { newChat(false); await refreshHistory(); }
              })}>Delete chat</button>
            </div>}
        </section>}
        {modelId ? <>
          <div className="conversation-scroll" ref={chatScroll} onScroll={(event) => {
            const target = event.currentTarget;
            follow.current = target.scrollHeight - target.scrollTop - target.clientHeight < 100;
          }}><section className="chat" aria-label="Conversation">
            {messages.length === 0 && <div className="chat-empty"><h2>What would you like to work on?</h2><p className="muted">Your selected model runs on this device.</p></div>}
            {messages.map((message, index) => <ChatBubble key={index} message={message}
              edit={!stream && !busy && message.role === 'user' ? () => beginEdit(index) : undefined}
              regenerate={!stream && !busy && message.role === 'assistant' && messages[index - 1]?.role === 'user' ? () => void send(messages[index - 1]!.content, index - 1) : undefined}
              read={canSpeak && !stream && voice.phase === 'idle' && message.role === 'assistant' && message.content.trim() ? () => void voice.play(message.content) : undefined}
              recover={index === messages.length - 1 && !stream ? (action) => {
              if (action === 'continue') void send('Continue the previous answer from where it stopped.');
              else { const previous = messages[index - 1]; if (previous?.role === 'user') void send(previous.content, index - 1); }
            } : undefined} />)}
            {stream && (stream.answer || stream.reasoning) && <ChatBubble message={{ role: 'assistant', content: stream.answer, reasoning: stream.reasoning }} streaming />}
          </section></div>
          <div className="composer-wrap">{showResearch && <ResearchPanel selected={pendingFiles} onClose={() => setShowResearch(false)}
            onAdd={(source) => setPendingFiles((files) => [...files, source])} />}
          <form className="composer" onSubmit={(event) => { event.preventDefault(); void send(); }}
            onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
            onDrop={(event) => {
              if (!event.dataTransfer.files.length) return;
              event.preventDefault();
              if (!busy && !stream) void addPicture(event.dataTransfer.files[0]);
            }}>
            {editing !== undefined && <div className="composer-edit">{savedChat ? 'Editing in a new branch' : 'Editing the temporary conversation'}
              <button type="button" className="quiet" onClick={() => setEditing(undefined)}>Cancel edit</button></div>}
            {!!pendingFiles.length && <div className="attachment-list composer-attachments">{pendingFiles.map((file) => <div key={file.id}>
              <details><summary>{file.name} · {capacity(file.bytes)}</summary><pre>{file.text}</pre></details>
              <button className="icon-button" type="button" aria-label={`Remove attachment ${file.name}`} onClick={() => setPendingFiles(pendingFiles.filter(({ id }) => id !== file.id))}><X size={14} aria-hidden /></button>
            </div>)}</div>}
            {picture && <div className="picture-preview"><img src={picture.dataUrl} alt={picture.name} />
              <span>{picture.name} · {picture.width} × {picture.height}</span><button className="icon-button" type="button" aria-label="Remove image" onClick={() => setPicture(undefined)}><X size={14} aria-hidden /></button></div>}
            {picture && !canUseVision && <p className="notice composer-status">Choose a vision-ready model or remove the image.</p>}
            <label className="sr-only" htmlFor="message">Message</label>
            <textarea id="message" ref={composerField} value={draft} rows={1} maxLength={16000} placeholder="Write a message" onChange={(event) => setDraft(event.target.value)}
              onPaste={(event) => {
                const file = [...event.clipboardData.files].find(({ type }) => type.startsWith('image/'));
                if (!file || busy || stream) return;
                event.preventDefault(); void addPicture(file);
              }} onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); }
            }} />
            <div className="composer-controls"><button type="button" className="icon-button" title="Wikipedia research" aria-label="Wikipedia research"
              aria-expanded={showResearch} disabled={!!busy || !!stream} onClick={() => setShowResearch(!showResearch)}><Globe size={16} aria-hidden /></button>
              <button type="button" className="icon-button" title="Attach UTF-8 text, code, or DOCX" aria-label="Attach text or documents"
              disabled={!!busy || !!stream || pendingFiles.length >= 3} onClick={() => void pickAttachments()}><Paperclip size={16} aria-hidden /></button>
              <button type="button" className="icon-button" title={canUseVision ? 'Attach a PNG image' : 'Choose a vision model with a matching projector'} aria-label="Attach a PNG image"
                disabled={!!busy || !!stream || !canUseVision} onClick={() => void addPicture()}><ImagePlus size={16} aria-hidden /></button>
              {recognizerId && dictation.phase === 'idle' && <button type="button" className="icon-button" title="Record local dictation" aria-label="Record local dictation"
                disabled={!!busy || !!stream || voice.phase !== 'idle'} onClick={() => void dictation.start(recognizerId)}><Mic size={16} aria-hidden /></button>}
              <ModelSelect setup={setup} id={modelId} change={setSelected} disabled={!!busy || !!stream} />
            <label className="model-select">AI profile<select value={profiles.some(({ id }) => id === profileId) ? profileId : ''} disabled={!!busy || !!stream} onChange={(event) => {
              const profile = profiles.find(({ id }) => id === event.target.value);
              setProfileId(profile?.id ?? '');
              if (profile?.modelId && setup.models.some((model) => model.id === profile.modelId && model.available)) setSelected(profile.modelId);
            }}><option value="">No profile</option>{profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}</select></label>
            {stream ? <button className="secondary composer-send" type="button" onClick={() => void window.localLLM.cancel(activeStream.current?.id)}><Square size={16} aria-hidden /> Stop</button>
              : <button className="primary composer-send" type="submit" disabled={!!busy || !draft.trim() || dictation.phase !== 'idle' || (!!picture && !canUseVision)}><Send size={16} aria-hidden /> Send</button>}</div>
            {dictation.phase !== 'idle' && <div className="composer-status actions">
              <span role="status">{dictation.phase === 'recording' ? 'Recording locally' : dictation.phase === 'requesting' ? 'Opening microphone' : 'Transcribing locally'}</span>
              {dictation.phase === 'recording' && <button type="button" className="secondary" onClick={dictation.finish}>Transcribe recording</button>}
              <button type="button" className="quiet" onClick={dictation.cancel}>Discard recording</button>
            </div>}
            {recognizers.length > 1 && dictation.phase === 'idle' && <label className="dictation-language">Dictation language<select value={recognizerId}
              onChange={(event) => setRecognizerId(event.target.value)}>{recognizers.map(({ id, culture }) => <option key={id} value={id}>{culture}</option>)}</select></label>}
            {dictation.error && <p className="notice composer-status" role="alert">{dictation.error}</p>}
          </form>{voice.phase !== 'idle' && <div className="composer-status actions"><span role="status">{voice.phase === 'playing' ? 'Reading aloud' : 'Preparing audio'}</span>
            <button className="secondary" type="button" onClick={voice.stop}>Stop voice</button></div>}{stream && <p className="composer-status" role="status">
            {stream.stage === 'budgeting' ? 'Checking context' : stream.stage === 'generating' ? 'Generating' : 'Preparing model'}
            {stream.metrics?.inputTokens !== undefined && ` · ${stream.metrics.inputTokens.toLocaleString()} / ${stream.metrics.context?.toLocaleString()} context tokens`}
          </p>}</div>
        </> : <section className="panel"><h2>Model needed</h2><p className="muted">Import a local GGUF to use chat.</p><div className="actions"><button className="primary" onClick={() => navigate('models')}>Open model library</button></div></section>}
          </div>
        </div>
      </> : null}
    </main>
    <footer className="footer">{application.name}{status && ` ${status.version}`}</footer>
  </div>;
}

const blankProfile: ProfileInput = { name: '', instructions: '', modelId: null, temperature: null };
const templates = [
  { name: 'Coder', instructions: 'Help with software engineering. Explain the relevant tradeoffs and prefer clear, testable code.' },
  { name: 'Tutor', instructions: 'Teach through examples and questions. Explain concepts in steps at the learner’s current level.' },
  { name: 'Researcher', instructions: 'Distinguish evidence from inference. Use sources provided in the conversation and state uncertainty directly.' },
  { name: 'Writer', instructions: 'Edit for clarity and preserve the author’s voice. Match the style to the intended audience.' },
  { name: 'Roleplay', instructions: 'Follow the user’s fictional setting and character details. Maintain continuity within the story.' },
];

function Profiles({ profiles, setup, busy, refresh, run }: {
  profiles: Profile[]; setup: SetupStatus; busy: boolean; refresh: () => Promise<void>;
  run: (label: string, action: () => Promise<void>) => Promise<void>;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [values, setValues] = useState<ProfileInput>(blankProfile);
  const edit = (profile?: Profile) => { setEditingId(profile?.id ?? null); setValues(profile ?? blankProfile); };
  return <>
    <div className="intro"><h1>AI profiles</h1><p>Save instructions and generation defaults you can apply to a chat.</p></div>
    <section className="panel"><h2>Saved profiles</h2>
      <div className="actions"><button className="secondary" disabled={busy} onClick={() => void run('Importing profile', async () => {
        const profile = await window.localLLM.importProfile();
        if (profile) { edit(profile); await refresh(); }
      })}>Import profile</button></div>
      {!profiles.length && <p className="muted">Start with a template or create a profile below.</p>}
      {profiles.map((profile) => <article className="model-row" key={profile.id}><div><h3>{profile.name}</h3><p className="muted">{profile.instructions.slice(0, 100)}</p></div>
        <div className="chat-actions"><button className="secondary" disabled={busy} aria-label={`Edit ${profile.name}`} onClick={() => edit(profile)}>Edit</button>
          <button className="secondary" disabled={busy} aria-label={`Duplicate ${profile.name}`} onClick={() => void run('Duplicating profile', async () => {
            edit(await window.localLLM.duplicateProfile(profile.id)); await refresh();
          })}>Duplicate</button>
          <button className="secondary" disabled={busy} aria-label={`Export ${profile.name}`} onClick={() => void run('Exporting profile', async () => {
            await window.localLLM.exportProfile(profile.id);
          })}>Export</button>
          <button className="quiet" disabled={busy} aria-label={`Delete ${profile.name}`} onClick={() => void run('Deleting profile', async () => {
            if (await window.localLLM.removeProfile(profile.id)) { if (editingId === profile.id) edit(); await refresh(); }
          })}>Delete</button></div>
      </article>)}
    </section>
    <section className="panel"><h2>{editingId ? 'Edit profile' : 'Create profile'}</h2>
      <div className="actions">{templates.map((template) => <button className="secondary" key={template.name} disabled={busy} onClick={() => {
        setEditingId(null); setValues({ ...blankProfile, ...template });
      }}>{template.name}</button>)}</div>
      <form className="profile-form" onSubmit={(event) => {
        event.preventDefault();
        void run('Saving profile', async () => { edit(await window.localLLM.saveProfile(editingId, values)); await refresh(); });
      }}>
        <label>Name<input value={values.name} maxLength={60} onChange={(event) => setValues({ ...values, name: event.target.value })} /></label>
        <label>System instructions<textarea value={values.instructions} maxLength={2800} rows={5} onChange={(event) => setValues({ ...values, instructions: event.target.value })} /></label>
        <label>Default model<select value={values.modelId ?? ''} onChange={(event) => setValues({ ...values, modelId: event.target.value || null })}>
          <option value="">Use chat selection</option>{setup.models.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}</select></label>
        <label>Temperature<input type="number" min="0" max="2" step="0.05" placeholder="Runtime default" value={values.temperature ?? ''}
          onChange={(event) => setValues({ ...values, temperature: event.target.value ? event.target.valueAsNumber : null })} /></label>
        <div className="actions"><button className="primary" disabled={busy || !values.name.trim()}>Save profile</button>
          {editingId && <button className="secondary" type="button" disabled={busy} onClick={() => edit()}>New profile</button>}</div>
      </form>
    </section>
  </>;
}

function ModelCatalog({ run, disabled, install, canInstall, memoryBytes }: {
  run: (label: string, action: () => Promise<void>) => Promise<void>;
  disabled: boolean;
  install: (token: string) => Promise<void>;
  canInstall: boolean;
  memoryBytes?: number;
}) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<CatalogSearch>();
  const [selection, setSelection] = useState<{ repo: string; listing: CatalogFiles }>();
  return <section className="panel" aria-labelledby="catalog-title">
    <h2 id="catalog-title">Find GGUF models</h2>
    <p className="muted">Search sends your query to Hugging Face. It returns public GGUF repositories and available variants.</p>
    <form className="catalog-search" onSubmit={(event) => {
      event.preventDefault();
      void run('Searching Hugging Face', async () => { setSearch(await window.localLLM.searchCatalog(query)); setSelection(undefined); });
    }}>
      <label className="sr-only" htmlFor="model-query">Search Hugging Face</label>
      <input id="model-query" value={query} maxLength={100} placeholder="Model or publisher" onChange={(event) => setQuery(event.target.value)} />
      <button className="secondary" disabled={disabled || query.trim().length < 2}>Search</button>
    </form>
    {search && <p className="muted">{search.cached ? 'Cached' : 'Checked'} {new Date(search.fetchedAt).toLocaleString()}{!search.models.length && ' · No matching public repositories'}</p>}
    {search?.models.map((model) => <article key={model.repo} className="catalog-entry">
      <h3>{model.repo}</h3><p className="muted">{model.author} · {model.license ?? 'License unavailable'}</p>
      <div className="actions">
        <button className="secondary" disabled={disabled} onClick={() => void run('Checking model variants', async () => {
          setSelection({ repo: model.repo, listing: await window.localLLM.catalogFiles(model.repo) });
        })}>View GGUF files</button>
        <button className="quiet" disabled={disabled} onClick={() => void run('Opening model card', () => window.localLLM.openModelCard(model.repo))}>Open model card</button>
      </div>
      {selection?.repo === model.repo && <div className="catalog-files">
        <p className="muted">{selection.listing.cached ? 'Cached' : 'Checked'} {new Date(selection.listing.fetchedAt).toLocaleString()}{!selection.listing.files.length && ' · No GGUF files listed'}</p>
        {selection.listing.files.map((file) => <div className="model-row" key={file.path}>
          <div><p className="path">{file.path}</p><p className="muted">{fileSize(file.bytes)}
            {memoryBytes && file.bytes >= memoryBytes && ' · File exceeds system RAM'}
            {!file.downloadable && ' · Requires a complete GGUF and a published checksum'}</p></div>
          {file.downloadable && <button className="secondary" disabled={disabled || !canInstall} onClick={() => void install(file.token)}>Download</button>}
        </div>)}
      </div>}
    </article>)}
  </section>;
}

function StarterDownload({ disabled, onDownload }: { disabled: boolean; onDownload: () => void }) {
  return <div className="starter"><p className="muted">{starterModel.name} · {fileSize(starterModel.bytes)} · {starterModel.license}. Uses an internet connection to Hugging Face.</p>
    <button className="secondary" disabled={disabled} onClick={onDownload}>Download starter model</button></div>;
}

function DownloadStatus({ progress }: { progress?: DownloadProgress }) {
  const eta = progress && progress.bytesPerSecond > 0 ? Math.ceil((progress.totalBytes - progress.receivedBytes) / progress.bytesPerSecond) : undefined;
  const verifying = progress?.receivedBytes === progress?.totalBytes && !!progress;
  return <section className="panel download" aria-label="Download progress">
    <progress aria-label="Model bytes received" max={progress?.totalBytes ?? 1} value={progress?.receivedBytes} />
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


function Check({ icon, label, value, detail }: { icon: React.ReactNode; label: string; value: string; detail: string }) {
  return <div className="check">
    <span className="check-icon" aria-hidden>{icon}</span>
    <div><dt>{label}</dt><dd>{value}<small>{detail}</small></dd></div>
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);
