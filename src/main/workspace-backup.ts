import { createHash, randomUUID } from 'node:crypto';
import { cpus } from 'node:os';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { validateGeneration } from './generation';
import { backupSections } from '../shared/desktop';
import { researchSource } from '../shared/research-source';
import type { BackupPreview, BackupSection } from '../shared/desktop';

const limit = 24 * 1024 ** 2;
type Row = Record<string, SQLOutputValue>;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const digest = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const reasons = new Set(['finished', 'length', 'context', 'stopped', 'failed', 'timeout', 'interrupted']);

interface Payload {
  createdAt: string;
  sections: BackupSection[];
  settings: Row[];
  profiles: Row[];
  chats: Row[];
  messages: Row[];
  benchmarks: Row[];
}

export const maximumBackupBytes = limit;

export function validateSections(input: unknown): BackupSection[] {
  if (!Array.isArray(input) || !input.length || input.length > backupSections.length || new Set(input).size !== input.length ||
      input.some((section) => !backupSections.includes(section as BackupSection))) throw new Error('Select at least one supported section of the workspace.');
  return input as BackupSection[];
}

function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('The backup contains invalid records.');
  return input as Record<string, unknown>;
}

function text(input: unknown, max: number): string {
  if (typeof input !== 'string' || input.length > max) throw new Error('The backup contains an invalid text field.');
  return input;
}

function id(input: unknown): string {
  const value = text(input, 36);
  if (!uuid.test(value)) throw new Error('The backup contains an invalid identifier.');
  return value;
}

function timestamp(input: unknown): string {
  const value = text(input, 32);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) throw new Error('The backup contains an invalid date.');
  return value;
}

function ordinal(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1) throw new Error('The backup contains an invalid message order.');
  return input;
}

function checkedSettings(input: unknown): Row {
  const row = record(input);
  if (row.key === 'theme' && (row.value === 'light' || row.value === 'dark' || row.value === 'system')) return { key: row.key, value: row.value };
  if (row.key === 'generation') return { key: row.key, value: JSON.stringify(validateGeneration(JSON.parse(text(row.value, 4096)), 64)) };
  throw new Error('The backup contains an unsupported setting.');
}

function checkedProfile(input: unknown): Row {
  const row = record(input);
  const t = row.temperature;
  if (t !== null && (typeof t !== 'number' || !Number.isFinite(t) || t < 0 || t > 2)) throw new Error('A profile temperature is invalid.');
  return { id: id(row.id), name: text(row.name, 60), instructions: text(row.instructions, 2800), modelId: row.modelId === null ? null : id(row.modelId), temperature: t };
}

function checkedChat(input: unknown): Row {
  const row = record(input);
  if (row.pinned !== 0 && row.pinned !== 1) throw new Error('A saved pin is invalid.');
  return { id: id(row.id), title: text(row.title, 100), modelId: row.modelId === null ? null : id(row.modelId),
    profileId: row.profileId === null ? null : id(row.profileId), pinned: row.pinned, updatedAt: timestamp(row.updatedAt) };
}

function checkedMessage(input: unknown): Row {
  const row = record(input);
  if (row.role !== 'user' && row.role !== 'assistant') throw new Error('The backup contains an invalid message role.');
  const completion = row.completion === null ? null : text(row.completion, 16_384);
  if (completion && !reasons.has(String(record(JSON.parse(completion)).reason))) throw new Error('A completion status is invalid.');
  const attachments = row.attachments === null ? null : text(row.attachments, 65_536);
  const images = row.images == null ? null : text(row.images, 3 * 1024 ** 2);
  if (images) {
    const list = JSON.parse(images) as unknown;
    if (!Array.isArray(list) || list.length > 1) throw new Error('The backup contains invalid image attachments.');
    for (const input of list) {
      const image = record(input);
      id(image.id);
      const url = text(image.dataUrl, 3 * 1024 ** 2);
      const name = text(image.name, 200);
      const width = ordinal(image.width);
      const height = ordinal(image.height);
      if (!name || /[/\\:\u0000-\u001f]|^\.{1,2}$/.test(name) || width > 640 || height > 640 || !/^data:image\/png;base64,[a-z0-9+/=]+$/i.test(url)) throw new Error('The backup contains an unsafe image.');
      const data = Buffer.from(url.slice(22), 'base64');
      if (data.byteLength !== image.bytes || data.byteLength < 32 || data.byteLength > 2 * 1024 ** 2 ||
        !data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) || data.readUInt32BE(16) !== width || data.readUInt32BE(20) !== height) {
        throw new Error('A backup image does not match its declared dimensions.');
      }
    }
  }
  if (attachments) {
    const files = JSON.parse(attachments) as unknown;
    if (!Array.isArray(files) || files.length > 3) throw new Error('The backup contains invalid attachments.');
    for (const input of files) {
      const file = record(input);
      const name = text(file.name, 260);
      if (!name || /[/\\:\u0000-\u001f]|^\.{1,2}$/.test(name)) throw new Error('The backup contains an unsafe attachment name.');
      id(file.id);
      if (ordinal(file.bytes) > 8192) throw new Error('An attachment exceeds the size limit.');
      text(file.text, 8192);
      if (file.source !== undefined && !researchSource(file.source)) throw new Error('The backup contains an invalid research citation.');
    }
  }
  return { conversationId: id(row.conversationId), ordinal: ordinal(row.ordinal), role: row.role, content: text(row.content, 2 * 1024 ** 2),
    reasoning: row.reasoning === null ? null : text(row.reasoning, 2 * 1024 ** 2), completion, attachments, images };
}

function checkedBenchmark(input: unknown): Row {
  const row = record(input);
  const result = text(row.result, 8192);
  const fields = record(JSON.parse(result));
  if (!['CPU', 'CUDA', 'Vulkan'].includes(String(fields.backend)) || !['finished', 'length'].includes(String(fields.reason))) throw new Error('A benchmark record is invalid.');
  text(fields.modelName, 260);
  text(fields.runtime, 260);
  timestamp(fields.createdAt);
  ordinal(fields.threads);
  for (const value of Object.values(record(fields.metrics))) if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('A benchmark metric is invalid.');
  return { id: id(row.id), startedAt: timestamp(row.startedAt), result };
}

function array(input: unknown, max: number, validate: (entry: unknown) => Row): Row[] {
  if (!Array.isArray(input) || input.length > max) throw new Error('The backup contains too many or invalid records.');
  return input.map(validate);
}

function inspect(input: string): Payload {
  const root = record(JSON.parse(input));
  if (root.format !== 'localllm.workspace' || root.version !== 1) throw new Error('Choose a LocalLLM workspace backup, version 1.');
  const body = text(root.payload, limit);
  if (root.sha256 !== digest(body)) throw new Error('Backup checksum mismatch. Choose an intact backup.');
  const source = record(JSON.parse(body));
  const sections = validateSections(source.sections);
  const settings = array(source.settings, 2, checkedSettings);
  const profiles = array(source.profiles, 5000, checkedProfile);
  const chats = array(source.chats, 5000, checkedChat);
  const messages = array(source.messages, 20000, checkedMessage);
  const benchmarks = array(source.benchmarks, 5000, checkedBenchmark);
  if ((!sections.includes('settings') && settings.length) || (!sections.includes('profiles') && profiles.length) ||
      (!sections.includes('chats') && (chats.length || messages.length)) || (!sections.includes('benchmarks') && benchmarks.length)) throw new Error('Backup contents do not match the manifest.');
  for (const rows of [settings, profiles, chats, benchmarks]) {
    if (new Set(rows.map((row) => row.id ?? row.key)).size !== rows.length) throw new Error('The backup contains duplicate records.');
  }
  const chatsById = new Set(chats.map((row) => row.id));
  const seenMessages = new Set<string>();
  for (const message of messages) {
    const key = `${message.conversationId}:${message.ordinal}`;
    if (!chatsById.has(message.conversationId) || seenMessages.has(key)) throw new Error('The backup contains inconsistent conversation records.');
    seenMessages.add(key);
  }
  return { createdAt: timestamp(source.createdAt), sections, settings, profiles, chats, messages, benchmarks };
}

export class WorkspaceBackup {
  private staged?: { token: string; payload: Payload };
  constructor(private readonly db: DatabaseSync) {}

  serialize(sections: BackupSection[]): string {
    let size = 0;
    const rows = (section: BackupSection, query: string) => {
      if (!sections.includes(section)) return [];
      const result: Row[] = [];
      for (const row of this.db.prepare(query).iterate()) {
        size += Buffer.byteLength(JSON.stringify(row));
        if (size > limit / 2) throw new Error('The selected sections are too large. Export fewer sections in each backup.');
        result.push(row);
      }
      return result;
    };
    const data: Payload = { createdAt: new Date().toISOString(), sections,
      settings: rows('settings', "SELECT key, value FROM settings WHERE key IN ('theme', 'generation')"),
      profiles: rows('profiles', 'SELECT id, name, instructions, modelId, temperature FROM profiles'),
      chats: rows('chats', 'SELECT id, title, modelId, profileId, pinned, updatedAt FROM conversations'),
      messages: rows('chats', 'SELECT conversationId, ordinal, role, content, reasoning, completion, attachments, images FROM messages'),
      benchmarks: rows('benchmarks', 'SELECT id, startedAt, result FROM benchmarks'),
    };
    const payload = JSON.stringify(data);
    const output = JSON.stringify({ format: 'localllm.workspace', version: 1, sha256: digest(payload), payload });
    if (Buffer.byteLength(output) > limit) throw new Error('The backup exceeds the supported file size.');
    inspect(output);
    return output;
  }

  preview(input: string): BackupPreview {
    const payload = inspect(input);
    const token = randomUUID();
    this.staged = { token, payload };
    const existsChat = this.db.prepare('SELECT 1 FROM conversations WHERE id=? OR title=?');
    const existsProfile = this.db.prepare('SELECT 1 FROM profiles WHERE id=? OR name=? COLLATE NOCASE');
    const collisions = payload.chats.filter((row) => existsChat.get(String(row.id), String(row.title))).length
      + payload.profiles.filter((row) => existsProfile.get(String(row.id), String(row.name))).length;
    return { token, date: payload.createdAt, parts: payload.sections, chats: payload.chats.length, messages: payload.messages.length,
      profiles: payload.profiles.length, benchmarks: payload.benchmarks.length, collisions };
  }

  restore(token: unknown, overwriteSettings: unknown): void {
    if (token !== this.staged?.token || !this.staged || typeof overwriteSettings !== 'boolean') throw new Error('Preview the backup before restoring it.');
    const { payload } = this.staged;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const models = new Set(this.db.prepare('SELECT id FROM models').all().map((row) => row.id));
      const knownProfiles = new Set(this.db.prepare('SELECT id FROM profiles').all().map((row) => row.id));
      const profiles = new Map<string, string>();
      const chats = new Map<string, string>();
      const saveProfile = this.db.prepare('INSERT INTO profiles (id, name, instructions, modelId, temperature) VALUES (?, ?, ?, ?, ?)');
      const saveChat = this.db.prepare('INSERT INTO conversations (id, title, modelId, profileId, pinned, updatedAt) VALUES (?, ?, ?, ?, ?, ?)');
      const saveMessage = this.db.prepare('INSERT INTO messages (conversationId, ordinal, role, content, reasoning, completion, attachments, images) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      const saveRun = this.db.prepare('INSERT INTO benchmarks (id, startedAt, result) VALUES (?, ?, ?)');
      const labelled = (name: unknown, size: number) => `${String(name).slice(0, size - 11)} (restored)`;
      for (const row of payload.profiles) {
        const target = randomUUID();
        profiles.set(String(row.id), target);
        saveProfile.run(target, labelled(row.name, 60), String(row.instructions), models.has(row.modelId) ? String(row.modelId) : null, row.temperature ?? null);
      }
      for (const row of payload.chats) {
        const target = randomUUID();
        chats.set(String(row.id), target);
        const oldProfile = String(row.profileId);
        saveChat.run(target, labelled(row.title, 100), models.has(row.modelId) ? String(row.modelId) : null,
          profiles.get(oldProfile) ?? (knownProfiles.has(oldProfile) ? oldProfile : null), Number(row.pinned), String(row.updatedAt));
      }
      for (const row of payload.messages) saveMessage.run(chats.get(String(row.conversationId))!, Number(row.ordinal), String(row.role), String(row.content), row.reasoning ?? null, row.completion ?? null, row.attachments ?? null, row.images ?? null);
      for (const row of payload.benchmarks) {
        const target = randomUUID();
        const result = { ...JSON.parse(String(row.result)), id: target };
        saveRun.run(target, String(row.startedAt), JSON.stringify(result));
      }
      if (overwriteSettings) {
        const setting = this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value');
        for (const row of payload.settings) {
          const value = String(row.value);
          if (row.key === 'generation') {
            const generation = validateGeneration(JSON.parse(value), 64);
            setting.run('generation', JSON.stringify({ ...generation, threads: Math.min(generation.threads, Math.max(1, cpus().length)) }));
          } else setting.run(String(row.key), value);
        }
      }
      this.db.exec('COMMIT');
      this.staged = undefined;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
}
