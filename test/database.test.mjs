import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { build } from 'esbuild';

test('SQLite upgrades an existing workspace and rolls back an interrupted exchange', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'localllm-migration-'));
  const dbPath = join(temp, 'workspace.sqlite');
  const fixture = new DatabaseSync(dbPath);
  fixture.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    INSERT INTO settings VALUES ('theme', 'light'); PRAGMA user_version=1;`);
  fixture.close();

  const outfile = join(temp, 'database.mjs');
  await build({ entryPoints: ['src/main/database.ts'], bundle: true, platform: 'node', format: 'esm', outfile });
  const { WorkspaceDatabase } = await import(pathToFileURL(outfile));
  const db = new WorkspaceDatabase(dbPath);
  try {
    assert.equal(db.getTheme(), 'light');
    const model = { id: 'demo', name: 'demo', bytes: 42, source: 'reference', path: 'demo.gguf', addedAt: '2026-12-02', ggufVersion: 3 };
    db.addModel(model);
    assert.throws(() => db.conversations.saveExchange(undefined, 'demo', 'Rollback', null), /NOT NULL constraint failed/);
    assert.equal(db.conversations.list('').length, 0);
    const chat = db.conversations.saveExchange(undefined, 'demo', 'Persist', 'Confirmed');
    assert.equal(db.conversations.open(chat.id).messages.length, 2);
    assert.throws(() => db.conversations.saveExchange(chat.id, 'demo', 'Rollback again', null), /NOT NULL constraint failed/);
    assert.equal(db.conversations.open(chat.id).messages.length, 2);
    db.deleteModel('demo');
    assert.equal(db.conversations.open(chat.id).modelId, null);
  } finally { db.close(); }
});
