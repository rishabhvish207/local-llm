import { createRoot } from 'react-dom/client';
import { useEffect, useRef, useState } from 'react';
import { ArrowUp, BookOpen, Cpu, History, MessageSquare, Paperclip, Plus, Settings, Square, Trash2 } from 'lucide-react';
import { selectModel } from '../shared/model-selection';
import { applyAppearance, defaultAppearance, themes, themeNames, type Theme } from '../shared/themes';
import '../shared/themes.css';
import './mobile.css';

interface Android {
  load(key: string): string | null;
  save(key: string, value: string): void;
  available(): number;
  thermal(): number;
  models(): string;
  remove(id: string): void;
  pick(document: boolean): void;
  download(): void;
  stop(): void;
  generate(id: string, messages: string, continuous: boolean): void;
}
declare global { interface Window { device: Android; receive(event: string, data: string): void } }
const device = window.device;
const tabs = { Chat: MessageSquare, History, Models: Cpu, Profiles: BookOpen, Settings };
type Tab = keyof typeof tabs;
interface Turn { question: string; answer: string; status: string }
interface Profile { id: string; name: string; instructions: string; model: string }
interface Chat { id: string; title: string; model: string; profile: string }
interface Workspace { theme: Theme; profiles: Profile[]; chats: Chat[]; preferred: string; continuous: boolean }
const initial: Workspace = { theme: 'dark', profiles: [], chats: [], preferred: '', continuous: false };
function read<T>(key: string, fallback: T): T {
  const raw = device.load(key);
  return raw ? JSON.parse(raw) : fallback;
}
function inventory() {
  const rows: [string, string, number][] = JSON.parse(device.models());
  return rows.map(([id, name, bytes]) => ({ id, name, bytes, available: true }));
}
const mib = (n: number) => Math.floor(n / 1048576) + ' MiB';

function App() {
  const [workspace, setWorkspace] = useState(() => read('workspace', initial));
  const [models, setModels] = useState(inventory);
  const [tab, setTab] = useState<Tab>(models.length ? 'Chat' : 'Models');
  const [profileId, setProfile] = useState('');
  const [editing, edit] = useState<Profile>();
  const [chatId, setChat] = useState('');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [file, setFile] = useState<[string,string]>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const running = useRef<{ id: string; turns: Turn[]; decoder: TextDecoder; saved: number } | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const profile = workspace.profiles.find(p => p.id === profileId);
  const current = workspace.chats.find(c => c.id === chatId);
  const choice = selectModel(models, { chat: current?.model, profile: profile?.model, manual: workspace.preferred });
  const free = tab === 'Models' ? device.available() : 0;
  function save(changes: Partial<Workspace>) {
    setWorkspace(previous => {
      const next = { ...previous, ...changes };
      device.save('workspace', JSON.stringify(next));
      return next;
    });
  }
  function open(chat?: Chat) {
    setChat(chat?.id ?? '');
    setProfile(chat?.profile ?? '');
    setTurns(chat ? read<Turn[]>(chat.id, []) : []);
    setDraft(''); setFile(undefined); setNotice(''); setTab('Chat');
  }
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: light)');
    const apply = () => applyAppearance(workspace.theme === 'system' ? (media.matches ? 'light' : 'dark') : workspace.theme, defaultAppearance);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [workspace.theme]);
  useEffect(() => { end.current?.scrollIntoView(); }, [turns, tab]);
  useEffect(() => {
    window.receive = (event, data) => {
      if (event === 'document') setFile(JSON.parse(data));
      if (event === 'selected') save({ preferred: data });
      if (event === 'progress') { setBusy(true); setNotice(data); }
      const active = running.current;
      if (active && (event === 'token' || event === 'done')) {
        const turn = active.turns.at(-1)!;
        turn.answer += event === 'token' ? active.decoder.decode(Uint8Array.from(atob(data), c => c.charCodeAt(0)), { stream: true }) : active.decoder.decode();
        if (event === 'done') turn.status = data;
        if (event === 'done' || performance.now() - active.saved > 400) {
          device.save(active.id, JSON.stringify(active.turns));
          active.saved = performance.now();
        }
        setTurns([...active.turns]);
      }
      if (event === 'done' || event === 'error') {
        running.current = null; setBusy(false); setModels(inventory()); setNotice(active ? '' : data);
      }
    };
  }, []);
  function generate(retry = false) {
    if (busy || !choice.id) return;
    const before = retry ? turns.slice(0,-1) : turns;
    const question = retry ? turns.at(-1)!.question : draft.trim() + (file ? '\n\nReference only: ' + file[0] + '\n' + file[1] : '');
    if (!question) return;
    const chat = { id: chatId || crypto.randomUUID(), title: current?.title || question.slice(0,60), model: choice.id, profile: profileId };
    const next = [...before, { question, answer: '', status: 'Interrupted' }];
    if (new Blob([JSON.stringify(next)]).size > 1400000) { setNotice('Start a new chat to keep this history intact.'); return; }
    device.save(chat.id, JSON.stringify(next));
    save({ chats: [chat, ...workspace.chats.filter(c => c.id !== chat.id)] });
    setChat(chat.id); setTurns(next); setBusy(true); setDraft(''); setFile(undefined);
    running.current = { id: chat.id, turns: next, decoder: new TextDecoder(), saved: 0 };
    const recent = before.slice(-30);
    while (recent.length && JSON.stringify(recent).length + question.length > 105000) recent.shift();
    setNotice('Generating locally · up to 2,048 context tokens. Older turns may be omitted.');
    device.generate(choice.id, JSON.stringify([profile?.instructions ?? '', ...recent.flatMap(t => [t.question,t.answer]), question]), workspace.continuous);
  }

  const options = models.map(m => <option key={m.id} value={m.id}>{m.name}</option>);
  return <>
    <header><strong>LocalLLM</strong><span>{tab}</span><button aria-label="New chat" disabled={busy} onClick={() => open()}><Plus/></button></header>
    <main>
    {tab === 'Chat' && <>
      {!turns.length && <section><h1>What’s on your mind?</h1><p>Messages and inference stay on this device.</p>
      <select aria-label="Profile" value={profileId} onChange={e => setProfile(e.target.value)}><option value="">No profile</option>
      {workspace.profiles.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></section>}
      {choice.unavailable && <p>Previous model unavailable. Check the selected model below.</p>}
      {turns.map((t,i) => <article key={i}><div className="question">{t.question}</div><div>{t.answer}</div>
      {t.status && !(busy && i === turns.length - 1) && <small>{t.status}</small>}</article>)}
      {!busy && turns.length > 0 && <button onClick={() => generate(true)}>Regenerate</button>}
      <div ref={end}/>
    </>}
    {tab === 'Models' && <><h1>On this device</h1><p>{mib(free)} available · {device.thermal() >= 2 ? 'Warm device. Use a smaller model.' : 'CPU inference'}</p>
      <p>Try a 4-bit instruct model under {mib(Math.max(0,(free-200000000)*0.65))}. This estimate leaves room for context and other apps.</p>
      {models.map(m => <section key={m.id}><strong>{m.name}</strong><p>{mib(m.bytes)}</p>
        <button disabled={busy} onClick={() => { save({ preferred: m.id }); open(); }}>Use model</button>
        <button disabled={busy} onClick={() => { if (confirm('Delete this managed copy?')) { setBusy(true); device.remove(m.id); } }}>Delete</button></section>)}
      <button className="solid" disabled={busy} onClick={() => device.pick(false)}>Import GGUF</button>
      <button disabled={busy} onClick={() => { if (confirm('Download 101 MiB from Hugging Face?')) { setBusy(true); setNotice('Downloading SmolLM2'); device.download(); } }}>Download SmolLM2 · 135M</button></>}
    {tab === 'History' && <><h1>Conversations</h1>{!workspace.chats.length && <p>Saved chats appear here.</p>}
      {workspace.chats.map(c => <section key={c.id}><button disabled={busy} onClick={() => open(c)}>{c.title}</button>
      <button onClick={() => { const title = prompt('Rename chat',c.title)?.trim(); if (title) save({ chats: workspace.chats.map(x => x.id === c.id ? {...x,title:title.slice(0,100)} : x) }); }}>Rename</button>
      <button aria-label="Delete chat" disabled={busy} onClick={() => { if (confirm('Delete this chat?')) { save({ chats: workspace.chats.filter(x => x.id !== c.id) }); device.save(c.id,''); if (chatId === c.id) open(); } }}><Trash2/></button></section>)}</>}
    {tab === 'Profiles' && <><h1>Profiles</h1>{workspace.profiles.map(p => <button key={p.id} onClick={() => edit(p)}>{p.name}</button>)}
      <button onClick={() => edit({ id: crypto.randomUUID(), name:'', instructions:'', model:'' })}>Create profile</button>
      {editing && <section><input placeholder="Name" maxLength={60} value={editing.name} onChange={e => edit({...editing,name:e.target.value})}/>
      <textarea placeholder="Instructions" maxLength={2000} value={editing.instructions} onChange={e => edit({...editing,instructions:e.target.value})}/>
      <select aria-label="Default model" value={editing.model} onChange={e => edit({...editing,model:e.target.value})}><option value="">Use selected model</option>{options}</select>
      <button disabled={!editing.name.trim()} onClick={() => { save({ profiles:[...workspace.profiles.filter(p => p.id !== editing.id),editing] }); edit(undefined); }}>Save</button>
      <button onClick={() => { if (confirm('Delete profile?')) { save({ profiles:workspace.profiles.filter(p => p.id !== editing.id) }); edit(undefined); } }}>Delete</button></section>}</>}
    {tab === 'Settings' && <><h1>Preferences</h1><label>Appearance<select value={workspace.theme} onChange={e => save({theme:e.target.value as Theme})}>{themes.map(t => <option key={t} value={t}>{themeNames[t]}</option>)}</select></label>
      <label><input type="checkbox" checked={workspace.continuous} onChange={e => save({ continuous:e.target.checked })}/> Generate through the remaining context</label>
      <p>Generation stops when the model finishes, the context fills, or you leave the app.</p></>}
    </main>
    {notice && <aside role="status">{notice}</aside>}
    {busy && <button className="solid" onClick={() => device.stop()}><Square/> Stop</button>}
    {tab === 'Chat' && !busy && <footer>
      {file && <details><summary>{file[0]}</summary>{file[1].slice(0,500)}<button onClick={() => setFile(undefined)}>Remove</button></details>}
      {models.length ? <><select aria-label="Model" value={choice.id} onChange={e => save({ preferred:e.target.value, chats:workspace.chats.map(c => c.id === chatId ? {...c,model:e.target.value} : c) })}>{options}</select>
      <div><button aria-label="Attach text" onClick={() => device.pick(true)}><Paperclip/></button>
      <textarea placeholder="Message" maxLength={12000} value={draft} onChange={e => setDraft(e.target.value)}/>
      <button className="solid" aria-label="Send" disabled={!draft.trim()} onClick={() => generate()}><ArrowUp/></button></div></> : <button onClick={() => setTab('Models')}>Choose a model</button>}
    </footer>}
    <nav>{(Object.keys(tabs) as Tab[]).map(t => { const Icon = tabs[t]; return <button key={t} aria-current={tab === t} onClick={() => setTab(t)}><Icon size={20}/>{t}</button>; })}</nav>
  </>;
}
createRoot(document.getElementById('root')!).render(<App/>);
