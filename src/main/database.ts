import { DatabaseSync } from 'node:sqlite';
import type { ModelInfo, Theme } from '../shared/desktop';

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
];

export class WorkspaceDatabase {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
      if (!Number.isInteger(version) || version < 0 || version > migrations.length) {
        throw new Error('This workspace schema requires a different version of LocalLLM.');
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

  getSetting(key: string): string | undefined {
    return this.db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.value as string | undefined;
  }

  setSetting(key: string, value: string): void {
    this.db.prepare(`INSERT INTO settings(key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(key, value);
  }

  listModels(): ModelRecord[] {
    return this.db.prepare('SELECT * FROM models ORDER BY addedAt DESC').all() as unknown as ModelRecord[];
  }

  addModel(model: ModelRecord): void {
    this.db.prepare('INSERT INTO models VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      model.id, model.name, model.bytes, model.source, model.path, model.addedAt, model.ggufVersion);
  }

  deleteModel(id: string): void {
    this.db.prepare('DELETE FROM models WHERE id=?').run(id);
  }

  close(): void {
    this.db.close();
  }
}
