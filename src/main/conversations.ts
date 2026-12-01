import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ChatMessage, Conversation, ConversationSummary, InferenceResult } from '../shared/desktop';

export const schema = `CREATE TABLE conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  modelId TEXT REFERENCES models(id) ON DELETE SET NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  updatedAt TEXT NOT NULL
) STRICT;
CREATE TABLE messages (
  conversationId TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content TEXT NOT NULL,
  PRIMARY KEY (conversationId, ordinal)
) STRICT;
CREATE INDEX conversations_sort ON conversations(pinned DESC, updatedAt DESC);`;

type ConversationRow = Omit<ConversationSummary, 'pinned'> & { pinned: number };
const serialized = (row: ConversationRow): ConversationSummary => ({ ...row, pinned: row.pinned !== 0 });
type MessageRow = ChatMessage & { reasoning: string | null; completion: string | null };

export class ConversationStore {
  constructor(private readonly db: DatabaseSync) {}

  list(query: string): ConversationSummary[] {
    const rows = this.db.prepare(`SELECT * FROM conversations AS c WHERE ? = '' OR instr(lower(c.title), lower(?)) > 0
      OR EXISTS (SELECT 1 FROM messages AS m WHERE m.conversationId=c.id AND instr(lower(m.content), lower(?))>0)
      ORDER BY pinned DESC, updatedAt DESC LIMIT 250`).all(query, query, query) as unknown as ConversationRow[];
    return rows.map(serialized);
  }

  private header(id: string): ConversationSummary {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id=?').get(id) as unknown as ConversationRow | undefined;
    if (!row) throw new Error('The conversation no longer exists.');
    return serialized(row);
  }

  open(id: string): Conversation {
    const header = this.header(id);
    const rows = this.db.prepare(`SELECT role, content, reasoning, completion FROM messages
      WHERE conversationId=? ORDER BY ordinal DESC LIMIT 400`).all(id) as unknown as MessageRow[];
    const messages = rows.reverse().map(({ role, content, reasoning, completion }) => ({ role, content,
      ...(reasoning ? { reasoning } : {}), ...(completion ? { generation: JSON.parse(completion) } : {}),
    }));
    return { ...header, messages };
  }

  recent(id: string): ChatMessage[] {
    this.header(id);
    const rows = this.db.prepare('SELECT role, content FROM messages WHERE conversationId=? ORDER BY ordinal DESC LIMIT 38').all(id) as unknown as ChatMessage[];
    const messages: ChatMessage[] = [];
    for (let i = 0; i + 1 < rows.length; i += 2) {
      const assistant = rows[i];
      const user = rows[i + 1];
      if (assistant?.role === 'assistant' && assistant.content.trim() && user?.role === 'user') messages.unshift(user, assistant);
    }
    return messages;
  }

  saveExchange(existingId: string | undefined, modelId: string, prompt: string, answer: string, profileId: string | null = null): ConversationSummary {
    return this.appendExchange(existingId, modelId, prompt, answer, profileId).conversation;
  }

  beginExchange(existingId: string | undefined, modelId: string, prompt: string, profileId: string | null) {
    return this.appendExchange(existingId, modelId, prompt, '', profileId, '{"reason":"interrupted"}');
  }

  updateExchange(id: string, ordinal: number, result: InferenceResult): void {
    this.db.prepare("UPDATE messages SET content=?, reasoning=?, completion=? WHERE conversationId=? AND ordinal=? AND role='assistant'")
      .run(result.answer, result.reasoning || null, JSON.stringify(result.completion), id, ordinal);
  }

  private appendExchange(existingId: string | undefined, modelId: string, prompt: string, answer: string, profileId: string | null, completion: string | null = null) {
    const id = existingId ?? randomUUID();
    const date = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (existingId) {
        this.header(id);
        this.db.prepare('UPDATE conversations SET modelId=?, profileId=?, updatedAt=? WHERE id=?').run(modelId, profileId, date, id);
      } else {
        const title = prompt.replace(/\s+/g, ' ').slice(0, 64);
        this.db.prepare('INSERT INTO conversations (id, title, modelId, updatedAt, profileId) VALUES (?, ?, ?, ?, ?)').run(id, title, modelId, date, profileId);
      }
      const next = Number(this.db.prepare('SELECT coalesce(max(ordinal), 0) + 1 AS next FROM messages WHERE conversationId=?').get(id)?.next);
      const append = this.db.prepare('INSERT INTO messages (conversationId, ordinal, role, content, completion) VALUES (?, ?, ?, ?, ?)');
      append.run(id, next, 'user', prompt, null);
      append.run(id, next + 1, 'assistant', answer, completion);
      this.db.exec('COMMIT');
      return { conversation: this.header(id), ordinal: next + 1 };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  rename(id: string, title: string): void {
    this.header(id);
    this.db.prepare('UPDATE conversations SET title=? WHERE id=?').run(title, id);
  }

  pin(id: string, pinned: boolean): void {
    this.header(id);
    this.db.prepare('UPDATE conversations SET pinned=? WHERE id=?').run(Number(pinned), id);
  }

  remove(id: string): void {
    this.header(id);
    this.db.prepare('DELETE FROM conversations WHERE id=?').run(id);
  }
}
