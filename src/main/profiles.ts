import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Profile, ProfileInput } from '../shared/desktop';

export const schema = `CREATE TABLE profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  instructions TEXT NOT NULL,
  modelId TEXT REFERENCES models(id) ON DELETE SET NULL,
  temperature REAL CHECK (temperature BETWEEN 0 AND 2)
) STRICT;
ALTER TABLE conversations ADD COLUMN profileId TEXT REFERENCES profiles(id) ON DELETE SET NULL;`;

export class ProfileStore {
  constructor(private readonly db: DatabaseSync) {}

  list(): Profile[] {
    return this.db.prepare('SELECT * FROM profiles ORDER BY name COLLATE NOCASE LIMIT 500').all() as unknown as Profile[];
  }

  get(id: string): Profile {
    const profile = this.db.prepare('SELECT * FROM profiles WHERE id=?').get(id) as unknown as Profile | undefined;
    if (!profile) throw new Error('The profile no longer exists.');
    return profile;
  }

  save(id: string | null, input: ProfileInput): Profile {
    const target = id ?? randomUUID();
    if (id) {
      this.get(id);
      this.db.prepare('UPDATE profiles SET name=?, instructions=?, modelId=?, temperature=? WHERE id=?')
        .run(input.name, input.instructions, input.modelId, input.temperature, id);
    } else {
      this.db.prepare('INSERT INTO profiles VALUES (?, ?, ?, ?, ?)')
        .run(target, input.name, input.instructions, input.modelId, input.temperature);
    }
    return this.get(target);
  }

  duplicate(id: string): Profile {
    const profile = this.get(id);
    return this.save(null, { ...profile, name: `${profile.name.slice(0, 54)} (copy)` });
  }

  remove(id: string): void {
    this.get(id);
    this.db.prepare('DELETE FROM profiles WHERE id=?').run(id);
  }
}
