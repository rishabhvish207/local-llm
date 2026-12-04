import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Aperture, Boxes, Ellipsis, FileDown, Gauge, Info, MessageSquare, PanelLeft, Pencil, Pin, Plus, Search, Settings2, Timer, Trash2, UserRound, X } from 'lucide-react';
import { application } from '../../../shared/branding';
import type { ConversationSummary } from '../../../shared/desktop';

export type View = 'setup' | 'models' | 'profiles' | 'settings' | 'chat' | 'benchmarks' | 'about';
export type ConversationAction = 'rename' | 'pin' | 'markdown' | 'json' | 'delete';

export function WorkspaceSidebar({ view, ready, collapsed, locked, history, active, temporary, toggle, navigate, newChat, openChat, act }: {
  view: View; ready: boolean; collapsed: boolean; locked: boolean; history: ConversationSummary[]; active?: string; temporary: boolean;
  toggle: () => void; navigate: (view: View) => void; newChat: (temporary: boolean) => void; openChat: (id: string) => void;
  act: (chat: ConversationSummary, action: ConversationAction) => void;
}) {
  const [search, setSearch] = useState(false);
  const [menu, setMenu] = useState<{ chat: ConversationSummary; anchor: HTMLButtonElement }>();
  const searchButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!ready || locked) return;
    function shortcut(event: KeyboardEvent) {
      const target = event.target;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' &&
        !(target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]'))) {
        event.preventDefault();
        setSearch(true);
      }
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [ready, locked]);

  function closeSearch() { setSearch(false); searchButton.current?.focus(); }
  function closeMenu(focus = true) {
    if (focus) menu?.anchor.focus();
    setMenu(undefined);
  }

  function entry(target: View, label: string, Icon: typeof MessageSquare) {
    return <button className="sidebar-action" type="button" title={collapsed ? label : undefined} aria-label={label}
      disabled={locked} aria-current={view === target ? 'page' : undefined} onClick={() => navigate(target)}>
      <Icon size={17} aria-hidden /><span>{label}</span>
    </button>;
  }

  function rows(title: string, list: ConversationSummary[]) {
    if (!list.length) return null;
    return <section className="sidebar-group" aria-label={title}><h2>{title}</h2><ul>{list.map((chat) =>
      <li key={chat.id} className="sidebar-chat" data-selected={chat.id === active}>
        <button type="button" className="sidebar-chat-title" title={chat.title} aria-current={chat.id === active ? 'true' : undefined}
          disabled={locked} onClick={() => openChat(chat.id)}>
          {chat.pinned && <Pin size={13} aria-label="Pinned" />}<span>{chat.title}</span>
        </button>
        <button type="button" className="sidebar-menu-button icon-button" disabled={locked} aria-haspopup="menu"
          aria-label={`Actions for ${chat.title}`} aria-expanded={menu?.chat.id === chat.id}
          onClick={(event) => menu?.chat.id === chat.id ? closeMenu() : setMenu({ chat, anchor: event.currentTarget })}>
          <Ellipsis size={17} aria-hidden />
        </button>
      </li>
    )}</ul></section>;
  }

  return <aside className="workspace-sidebar" aria-label="Workspace sidebar">
    <div className="sidebar-brand">
      <div className="brand"><span className="brand-icon"><Aperture size={19} aria-hidden /></span><span>{application.name}</span></div>
      <button type="button" className="icon-button sidebar-toggle" title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} onClick={() => { closeMenu(false); toggle(); }}>
        <PanelLeft size={17} aria-hidden />
      </button>
    </div>
    {ready && <>
      <div className="sidebar-primary">
        <button type="button" className="sidebar-action sidebar-new" aria-label="New chat" title="New chat" disabled={locked} onClick={() => newChat(false)}>
          <Plus size={17} aria-hidden /><span>New chat</span>
        </button>
        <button type="button" className="sidebar-action" ref={searchButton} aria-label="Search chats" title="Search chats" disabled={locked} onClick={() => setSearch(true)}>
          <Search size={17} aria-hidden /><span>Search chats</span>
        </button>
        <button type="button" className="sidebar-action" aria-label="Temporary chat" title="Temporary chat" aria-pressed={temporary && view === 'chat'}
          disabled={locked} onClick={() => newChat(true)}><Timer size={17} aria-hidden /><span>Temporary chat</span></button>
      </div>
      {!collapsed && <div className="sidebar-history" aria-label="Chat history">
        {rows('Pinned', history.filter((chat) => chat.pinned))}
        {rows('Recent chats', history.filter((chat) => !chat.pinned))}
        {!history.length && <p className="muted">Saved chats appear here.</p>}
      </div>}
      <nav className="sidebar-nav" aria-label="Workspace">
        {entry('chat', 'Chat', MessageSquare)}{entry('models', 'Models', Boxes)}
        {entry('profiles', 'Profiles', UserRound)}{entry('benchmarks', 'Benchmarks', Gauge)}
      </nav>
    </>}
    <nav className="sidebar-footer" aria-label="Preferences">
      {!ready && entry('setup', 'Setup', Boxes)}
      {entry('settings', 'Settings', Settings2)}{entry('about', 'About', Info)}
    </nav>
    {search && <HistorySearch close={closeSearch} open={(id) => { closeSearch(); openChat(id); }} />}
    {menu && !collapsed && !locked && <ChatMenu anchor={menu.anchor} chat={menu.chat} close={closeMenu}
      choose={(action) => { closeMenu(); act(menu.chat, action); }} />}
  </aside>;
}

function HistorySearch({ close, open }: { close: () => void; open: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<ConversationSummary[]>();
  const [error, setError] = useState('');
  useLayoutEffect(() => { dialog.current?.showModal(); input.current?.focus(); }, []);
  useEffect(() => {
    let current = true;
    const timer = window.setTimeout(() => {
      void window.localLLM.chats(query.trim()).then((rows) => { if (current) { setMatches(rows); setError(''); } },
        () => { if (current) setError('Chat search is unavailable.'); });
    }, 150);
    return () => { current = false; window.clearTimeout(timer); };
  }, [query]);
  return <dialog ref={dialog} className="workspace-dialog search-dialog" aria-labelledby="search-chats-title" onClose={close}
    onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
    <section>
      <div className="dialog-title"><h2 id="search-chats-title">Search chats</h2><button type="button" className="icon-button" aria-label="Close search" onClick={() => dialog.current?.close()}><X size={16} aria-hidden /></button></div>
      <label className="sr-only" htmlFor="history-query">Search by title or message</label>
      <input id="history-query" ref={input} type="search" maxLength={100} value={query} placeholder="Search by title or message"
        onChange={(event) => { setMatches(undefined); setQuery(event.target.value); }} />
      {error && <p role="alert">{error}</p>}
      {matches && <ul>{matches.map((chat) => <li key={chat.id}><button type="button" className="sidebar-action" onClick={() => open(chat.id)}>
        {chat.pinned ? <Pin size={15} aria-hidden /> : <MessageSquare size={15} aria-hidden />}<span>{chat.title}</span></button></li>)}</ul>}
      {matches?.length === 0 && <p className="muted">{query ? 'No matching chats.' : 'Saved chats appear here.'}</p>}
    </section>
  </dialog>;
}

function ChatMenu({ anchor, chat, close, choose }: {
  anchor: HTMLButtonElement; chat: ConversationSummary; close: (focus?: boolean) => void; choose: (action: ConversationAction) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const box = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - 206, box.right - 190));
  const top = Math.max(8, Math.min(window.innerHeight - 200, box.bottom + 4));

  useLayoutEffect(() => { ref.current?.querySelector('button')?.focus(); }, [anchor]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !ref.current?.contains(event.target) && !anchor.contains(event.target)) close(false);
    };
    const reposition = () => close(false);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [anchor, close]);

  return createPortal(<div ref={ref} role="menu" aria-label={`Actions for ${chat.title}`} className="sidebar-popover"
    style={{ left, top }} onKeyDown={(event) => {
      const items = [...(ref.current?.querySelectorAll('button') ?? [])];
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); close(); return; }
      const next = event.key === 'ArrowDown' ? (index + 1) % items.length : event.key === 'ArrowUp' ? (index - 1 + items.length) % items.length :
        event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : -1;
      if (next >= 0) { event.preventDefault(); items[next]?.focus(); }
    }}>
    <button type="button" role="menuitem" onClick={() => choose('rename')}><Pencil size={15} aria-hidden /> Rename</button>
    <button type="button" role="menuitem" onClick={() => choose('pin')}><Pin size={15} aria-hidden /> {chat.pinned ? 'Unpin' : 'Pin'}</button>
    <button type="button" role="menuitem" onClick={() => choose('markdown')}><FileDown size={15} aria-hidden /> Export Markdown</button>
    <button type="button" role="menuitem" onClick={() => choose('json')}><FileDown size={15} aria-hidden /> Export JSON</button>
    <button type="button" role="menuitem" className="danger-action" onClick={() => choose('delete')}><Trash2 size={15} aria-hidden /> Delete chat</button>
  </div>, document.body);
}

export function RenameChat({ chat, save, close }: {
  chat: ConversationSummary; save: (title: string) => Promise<void>; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(chat.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  useLayoutEffect(() => { dialog.current?.showModal(); input.current?.select(); }, []);
  return <dialog ref={dialog} className="workspace-dialog" aria-labelledby="rename-chat-title" onClose={close}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (saving || !title.trim()) return;
      setSaving(true);
      void save(title.trim()).then(close, () => { setError('Could not rename this chat.'); setSaving(false); });
    }}>
      <div className="dialog-title"><h2 id="rename-chat-title">Rename chat</h2></div>
      <label>Chat title<input ref={input} value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="actions"><button type="button" className="quiet" onClick={() => dialog.current?.close()}>Cancel</button>
        <button type="submit" className="primary" disabled={saving || !title.trim()}>Save title</button></div>
    </form>
  </dialog>;
}
