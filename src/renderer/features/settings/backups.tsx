import { useState } from 'react';
import { backupSections } from '../../../shared/desktop';
import type { BackupPreview, BackupSection } from '../../../shared/desktop';

const labels = { chats: 'Chats and attached text', profiles: 'AI profiles', settings: 'Appearance and generation defaults', benchmarks: 'Benchmark history' };

export function Backups({ busy, run, refresh, report }: { busy: boolean;
  run: (label: string, action: () => Promise<void>) => Promise<void>;
  refresh: () => Promise<void>; report: (message: string) => void;
}) {
  const [sections, setSections] = useState<BackupSection[]>([...backupSections]);
  const [preview, setPreview] = useState<BackupPreview>();
  const [overwrite, setOverwrite] = useState(false);
  return <section className="panel" aria-labelledby="backups-title">
    <h2 id="backups-title">Backups</h2>
    <p className="muted">Save selected workspace data to a checksum-verified JSON file. Model weights, model locations, and local runtime logs stay on this device.</p>
    <fieldset className="backup-options"><legend>Include in backup</legend>{backupSections.map((section) => <label key={section}>
      <input type="checkbox" checked={sections.includes(section)} onChange={(event) => setSections(event.target.checked ? [...sections, section] : sections.filter((part) => part !== section))} />
      {labels[section]}</label>)}</fieldset>
    <div className="actions"><button className="primary" disabled={busy || !sections.length} onClick={() => void run('Exporting backup', async () => {
      if (await window.localLLM.exportBackup(sections)) report('Workspace backup saved.');
    })}>Export backup</button>
      <button className="secondary" disabled={busy} onClick={() => void run('Validating backup', async () => {
        setPreview(undefined); setOverwrite(false); setPreview(await window.localLLM.previewBackup());
      })}>Preview restore</button></div>
    {preview && <div className="backup-preview">
      <h3>Restore preview</h3><p className="muted">{new Date(preview.date).toLocaleString()} · {preview.parts.map((part) => labels[part]).join(', ')}</p>
      <dl className="storage-grid"><div><dt>Chats</dt><dd>{preview.chats}</dd></div><div><dt>Messages</dt><dd>{preview.messages}</dd></div>
        <div><dt>Profiles</dt><dd>{preview.profiles}</dd></div><div><dt>Benchmarks</dt><dd>{preview.benchmarks}</dd></div></dl>
      <p className="muted">Restore creates copies. {preview.collisions} existing chats or profiles match items in this backup.</p>
      {preview.parts.includes('settings') && <label className="backup-option"><input type="checkbox" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} /> Apply backed-up appearance and generation defaults</label>}
      <div className="actions"><button className="primary" disabled={busy} onClick={() => void run('Restoring workspace backup', async () => {
        await window.localLLM.restoreBackup(preview.token, overwrite); setPreview(undefined); await refresh(); report('Workspace backup restored.');
      })}>Restore copies</button><button className="quiet" disabled={busy} onClick={() => setPreview(undefined)}>Cancel</button></div>
    </div>}
  </section>;
}
