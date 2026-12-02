import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ChatBranch, ChatMessage, Conversation, ConversationSummary, ImageAttachment, InferenceResult, TextAttachment } from '../shared/desktop';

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
interface MessageRow { role: ChatMessage['role']; content: string; ordinal: number; reasoning: string | null; completion: string | null; attachments: string | null; images: string | null }

function message({ role, content, ordinal, reasoning, completion, attachments, images }: MessageRow): ChatMessage {
  return { role, content, ordinal, ...(reasoning ? { reasoning } : {}), ...(completion ? { generation: JSON.parse(completion) } : {}),
    ...(attachments ? { attachments: JSON.parse(attachments) as TextAttachment[] } : {}),
    ...(images ? { images: JSON.parse(images) as ImageAttachment[] } : {}),
  };
}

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
    const rows = this.db.prepare(`SELECT ordinal, role, content, reasoning, completion, attachments, images FROM messages
      WHERE conversationId=? ORDER BY ordinal DESC LIMIT 400`);
    const messages: ChatMessage[] = [];
    let size = 0;
    for (const entry of rows.iterate(id)) {
      const row = entry as unknown as MessageRow;
      size += row.content.length + (row.images?.length ?? 0) + (row.reasoning?.length ?? 0) + (row.attachments?.length ?? 0);
      if (messages.length >= 2 && messages.length % 2 === 0 && size > 16 * 1024 ** 2) break;
      messages.push(message(row));
    }
    return { ...header, messages: messages.reverse() };
  }

  recent(id: string, before = Number.MAX_SAFE_INTEGER): ChatMessage[] {
    this.header(id);
    const rows = this.db.prepare('SELECT ordinal, role, content, attachments, images FROM messages WHERE conversationId=? AND ordinal<? ORDER BY ordinal DESC LIMIT 38').iterate(id, before);
    const messages: ChatMessage[] = [];
    let assistant: MessageRow | undefined;
    let size = 0;
    for (const entry of rows) {
      const row = entry as unknown as MessageRow;
      if (row.role === 'assistant') { assistant = row; continue; }
      if (row.role !== 'user' || !assistant?.content.trim()) continue;
      size += row.content.length + (row.images?.length ?? 0) + (row.attachments?.length ?? 0) + assistant.content.length;
      if (size > 8 * 1024 ** 2) break;
      messages.unshift(message(row), message(assistant));
      assistant = undefined;
    }
    return messages;
  }

  branchMessage(branch: ChatBranch): ChatMessage {
    this.header(branch.conversationId);
    const row = this.db.prepare("SELECT ordinal, role, content, attachments, images FROM messages WHERE conversationId=? AND ordinal=? AND role='user'")
      .get(branch.conversationId, branch.userOrdinal) as unknown as MessageRow | undefined;
    if (!row) throw new Error('The user message for this branch is unavailable.');
    return message(row);
  }

  export(id: string): Conversation {
    const header = this.header(id);
    const rows = this.db.prepare('SELECT ordinal, role, content, reasoning, completion, attachments, images FROM messages WHERE conversationId=? ORDER BY ordinal');
    const messages: ChatMessage[] = [];
    let size = 0;
    for (const row of rows.iterate(id)) {
      const current = message(row as unknown as MessageRow);
      size += JSON.stringify(current).length;
      if (size > 16 * 1024 ** 2) throw new Error('This conversation exceeds the 16 MiB export limit.');
      messages.push(current);
    }
    return { ...header, messages };
  }

  saveExchange(existingId: string | undefined, modelId: string, prompt: string, answer: string, profileId: string | null = null): ConversationSummary {
    return this.appendExchange(existingId, modelId, prompt, answer, profileId).conversation;
  }

  beginExchange(existingId: string | undefined, modelId: string, prompt: string, profileId: string | null, attachments: TextAttachment[] = [], branch?: ChatBranch, images: ImageAttachment[] = []) {
    return this.appendExchange(existingId, modelId, prompt, '', profileId, '{"reason":"interrupted"}', attachments, branch, images);
  }

  updateExchange(id: string, ordinal: number, result: InferenceResult): void {
    this.db.prepare("UPDATE messages SET content=?, reasoning=?, completion=? WHERE conversationId=? AND ordinal=? AND role='assistant'")
      .run(result.answer, result.reasoning || null, JSON.stringify(result.completion), id, ordinal);
  }

  private appendExchange(existingId: string | undefined, modelId: string, prompt: string, answer: string, profileId: string | null, completion: string | null = null,
    attachments: TextAttachment[] = [], branch?: ChatBranch, images: ImageAttachment[] = []) {
    const id = existingId ?? randomUUID();
    const date = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (existingId) {
        this.header(id);
        this.db.prepare('UPDATE conversations SET modelId=?, profileId=?, updatedAt=? WHERE id=?').run(modelId, profileId, date, id);
      } else {
        const title = branch ? `${this.header(branch.conversationId).title.slice(0, 70)} · Branch` : prompt.replace(/\s+/g, ' ').slice(0, 64);
        this.db.prepare('INSERT INTO conversations (id, title, modelId, updatedAt, profileId) VALUES (?, ?, ?, ?, ?)').run(id, title, modelId, date, profileId);
        if (branch) {
          this.branchMessage(branch);
          this.db.prepare(`INSERT INTO messages (conversationId, ordinal, role, content, reasoning, completion, attachments, images)
            SELECT ?, ordinal, role, content, reasoning, completion, attachments, images FROM messages WHERE conversationId=? AND ordinal<?`)
            .run(id, branch.conversationId, branch.userOrdinal);
        }
      }
      const next = Number(this.db.prepare('SELECT coalesce(max(ordinal), 0) + 1 AS next FROM messages WHERE conversationId=?').get(id)?.next);
      const append = this.db.prepare('INSERT INTO messages (conversationId, ordinal, role, content, completion, attachments, images) VALUES (?, ?, ?, ?, ?, ?, ?)');
      append.run(id, next, 'user', prompt, null, attachments.length ? JSON.stringify(attachments) : null, images.length ? JSON.stringify(images) : null);
      append.run(id, next + 1, 'assistant', answer, completion, null, null);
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
