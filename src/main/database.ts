import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import type { BenchmarkRun, GenerationCompletion, GgufMetadata, ModelInfo, Theme } from '../shared/desktop';
import { ConversationStore, schema as conversationsSchema } from './conversations';
import { ProfileStore, schema as profilesSchema } from './profiles';
import { WorkspaceBackup } from './workspace-backup';

export type ModelRecord = Omit<ModelInfo, 'available'>;

const migrations = [
  `CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;`,
  `CREATE TABLE models (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL CHECK (bytes > 0),
    source TEXT NOT NULL CHECK (source IN ('copy', 'reference')),
    path TEXT NOT NULL COLLATE NOCASE UNIQUE,
    addedAt TEXT NOT NULL,
    ggufVersion INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX models_added_at ON models(addedAt);`,
  'ALTER TABLE models ADD COLUMN origin TEXT;',
  conversationsSchema,
  profilesSchema,
  'ALTER TABLE models ADD COLUMN metadata TEXT;',
  `ALTER TABLE messages ADD COLUMN reasoning TEXT;
   ALTER TABLE messages ADD COLUMN completion TEXT;
   CREATE TABLE inference_log (id INTEGER PRIMARY KEY, operation TEXT, timestamp TEXT NOT NULL, reason TEXT NOT NULL, metrics TEXT) STRICT;`,
  `CREATE TABLE benchmarks (id TEXT PRIMARY KEY, startedAt TEXT NOT NULL, result TEXT NOT NULL) STRICT;
   CREATE INDEX benchmarks_recent ON benchmarks(startedAt DESC);`,
  'ALTER TABLE messages ADD COLUMN attachments TEXT;',
  'ALTER TABLE messages ADD COLUMN images TEXT;',
];

export class WorkspaceDatabase {
  private readonly db: DatabaseSync;
  readonly conversations: ConversationStore;
  readonly profiles: ProfileStore;
  readonly backup: WorkspaceBackup;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.conversations = new ConversationStore(this.db);
    this.profiles = new ProfileStore(this.db);
    this.backup = new WorkspaceBackup(this.db);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
      if (!Number.isInteger(version) || version < 0 || version > migrations.length) {
        throw new Error('This workspace schema requires a different version of LocalLLM.');
      }
      if (path !== ':memory:' && version > 0 && version < migrations.length) {
        const backup = `${path}.before-v${version}.backup`;
        if (!existsSync(backup)) this.db.prepare('VACUUM INTO ?').run(backup);
      }
      for (const [index, sql] of migrations.entries()) {
        if (index < version) continue;
        this.db.exec('BEGIN IMMEDIATE');
        try {
          this.db.exec(sql);
          this.db.exec(`PRAGMA user_version=${index + 1}; COMMIT;`);
        } catch (error) {
          this.db.exec('ROLLBACK');
          throw error;
        }
      }
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  getVersion(): string {
    return String(this.db.prepare('SELECT sqlite_version() AS version').get()?.version);
  }

  getTheme(): Theme {
    const theme = this.getSetting('theme');
    return theme === 'light' || theme === 'system' ? theme : 'dark';
  }

  setTheme(theme: Theme): void {
    this.setSetting('theme', theme);
  }

  logInference(operation: string | null, completion: GenerationCompletion): void {
    this.db.prepare('INSERT INTO inference_log(operation, timestamp, reason, metrics) VALUES (?, ?, ?, ?)')
      .run(operation, new Date().toISOString(), completion.reason, completion.metrics ? JSON.stringify(completion.metrics) : null);
    this.db.exec('DELETE FROM inference_log WHERE id <= (SELECT max(id) - 200 FROM inference_log)');
  }

  saveBenchmark(run: BenchmarkRun): void {
    this.db.prepare('INSERT INTO benchmarks(id, startedAt, result) VALUES (?, ?, ?)').run(run.id, run.createdAt, JSON.stringify(run));
  }

  listBenchmarks(): BenchmarkRun[] {
    return this.db.prepare('SELECT result FROM benchmarks ORDER BY startedAt DESC LIMIT 100').all().map(({ result }) => JSON.parse(String(result)) as BenchmarkRun);
  }

  getSetting(key: string): string | undefined {
    return this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value as string | undefined;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare(`INSERT INTO settings(key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key, value);
  }

  listModels(): ModelRecord[] {
    const models = this.db.prepare('SELECT * FROM models ORDER BY addedAt DESC').all() as unknown as (Omit<ModelRecord, 'metadata'> & { metadata: string | null })[];
    return models.map(({ metadata, ...record }) => ({ ...record, metadata: metadata ? JSON.parse(metadata) as GgufMetadata : undefined }));
  }

  addModel(model: ModelRecord): void {
    this.db.prepare('INSERT INTO models (id, name, bytes, source, path, addedAt, ggufVersion, origin, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      model.id, model.name, model.bytes, model.source, model.path, model.addedAt, model.ggufVersion, model.origin ?? null, model.metadata ? JSON.stringify(model.metadata) : null);
  }

  updateMetadata(id: string, metadata: GgufMetadata): void {
    this.db.prepare('UPDATE models SET metadata=? WHERE id=? AND metadata IS NULL').run(JSON.stringify(metadata), id);
  }

  deleteModel(id: string): void {
    this.db.prepare('DELETE FROM models WHERE id=?').run(id);
  }

  clearSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key=?').run(key);
  }

  commitLibraryMove(models: { id: string; from: string; to: string }[], library: string, journal: string): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const update = this.db.prepare("UPDATE models SET path=? WHERE id=? AND path=? AND source='copy'");
      for (const model of models) {
        if (Number(update.run(model.to, model.id, model.from).changes) !== 1) throw new Error('The model index changed during relocation.');
      }
      this.setSetting('library', library);
      this.setSetting('relocation', journal);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close(): void {
    this.db.close();
  }
}
