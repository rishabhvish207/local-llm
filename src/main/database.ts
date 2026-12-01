import { DatabaseSync } from 'node:sqlite';
import type { Theme } from '../shared/desktop';

const migrations = [
  `CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) STRICT;`,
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
    const theme = this.db.prepare("SELECT value FROM settings WHERE key='theme'").get()?.value;
    return theme === 'light' || theme === 'system' ? theme : 'dark';
  }

  setTheme(theme: Theme): void {
    this.db.prepare(`INSERT INTO settings(key, value) VALUES ('theme', ?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(theme);
  }

  close(): void {
    this.db.close();
  }
}
