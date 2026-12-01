import type { CatalogFile, CatalogFiles, CatalogModel, CatalogSearch } from '../shared/desktop';
import type { WorkspaceDatabase } from './database';
import { starterDownload } from './download';
import type { ModelDownload } from './download';

const hub = 'https://huggingface.co';
const repositoryPattern = /^[a-z\d][a-z\d._-]{0,94}\/[a-z\d][a-z\d._-]{0,94}$/i;
const revisionPattern = /^[a-f0-9]{40}$/;
const digestPattern = /^[a-f0-9]{64}$/;

async function readHub(url: URL): Promise<unknown> {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/json' } });
  if (!response.ok || !response.body) throw new Error(`Hugging Face returned HTTP ${response.status}.`);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let json = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    json += value;
    if (json.length > 4 * 1024 ** 2) {
      await reader.cancel();
      throw new Error('Hugging Face returned an oversized catalog response. Use a narrower search.');
    }
  }
  return JSON.parse(json) as unknown;
}

function repository(value: unknown): CatalogModel[] {
  if (!value || typeof value !== 'object') return [];
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !repositoryPattern.test(row.id) || typeof row.sha !== 'string' || !revisionPattern.test(row.sha) || row.private || row.gated) return [];
  const author = typeof row.author === 'string' ? row.author : row.id.split('/')[0] ?? row.id;
  const tags = Array.isArray(row.tags) ? row.tags : [];
  const licenseTag = tags.find((tag): tag is string => typeof tag === 'string' && tag.startsWith('license:'));
  return [{ repo: row.id, revision: row.sha, author, license: licenseTag?.slice(8) }];
}

function catalogFile(value: unknown): CatalogFile[] {
  if (!value || typeof value !== 'object') return [];
  const row = value as { path?: unknown; size?: unknown; type?: unknown; lfs?: { oid?: unknown } };
  if (row.type !== 'file' || typeof row.path !== 'string' || row.path.length > 260 || !row.path.toLowerCase().endsWith('.gguf') ||
      row.path.split('/').some((segment) => !segment || segment === '.' || segment === '..' || /[\\\x00-\x1f]/.test(segment)) ||
      typeof row.size !== 'number' || !Number.isSafeInteger(row.size) || row.size <= 0) return [];
  const checksum = typeof row.lfs?.oid === 'string' && digestPattern.test(row.lfs.oid) ? row.lfs.oid : '';
  const name = row.path.split('/').at(-1) ?? row.path;
  const singleModel = !/(?:^mmproj|-[0-9]{5}-of-[0-9]{5}\.gguf$)/i.test(name);
  return [{ token: `${row.path}:${checksum}`, path: row.path, bytes: row.size, checksum, downloadable: !!checksum && singleModel }];
}

export class ModelCatalog {
  private models: CatalogModel[] = [];
  private selection?: { model: CatalogModel; files: CatalogFile[]; fetchedAt: number };

  constructor(private readonly db: WorkspaceDatabase) {}

  async search(input: unknown): Promise<CatalogSearch> {
    if (typeof input !== 'string' || input.trim().length < 2 || input.length > 100) throw new Error('Enter 2 to 100 characters to search for GGUF models.');
    const query = input.trim();
    let result: CatalogSearch;
    try {
      const url = new URL('/api/models', hub);
      url.search = new URLSearchParams({ search: query, filter: 'gguf', limit: '15', full: 'true' }).toString();
      const rows = await readHub(url);
      if (!Array.isArray(rows)) throw new Error('Unexpected catalog response.');
      result = { models: rows.slice(0, 15).flatMap(repository), fetchedAt: Date.now(), cached: false };
    } catch {
      const saved = JSON.parse(this.db.getSetting('catalogSearch') ?? 'null') as (CatalogSearch & { query: string }) | null;
      if (saved?.query.toLowerCase() !== query.toLowerCase()) throw new Error('Hugging Face is unavailable and this search has no cached results.');
      result = { models: saved.models, fetchedAt: saved.fetchedAt, cached: true };
    }
    if (!result.cached) this.db.setSetting('catalogSearch', JSON.stringify({ ...result, query }));
    this.models = result.models;
    this.selection = undefined;
    return result;
  }

  private model(repo: unknown): CatalogModel {
    const model = this.models.find((value) => value.repo === repo);
    if (!model) throw new Error('Select a repository from the current Hugging Face search.');
    return model;
  }

  card(repo: unknown): string { return `${hub}/${this.model(repo).repo}`; }

  async files(repo: unknown): Promise<CatalogFiles> {
    const model = this.model(repo);
    let cached = false;
    try {
      const url = new URL(`/api/models/${model.repo}/tree/${model.revision}`, hub);
      url.searchParams.set('recursive', 'true');
      const rows = await readHub(url);
      if (!Array.isArray(rows)) throw new Error('Unexpected model file list.');
      this.selection = { model, files: rows.slice(0, 400).flatMap(catalogFile), fetchedAt: Date.now() };
    } catch {
      const saved = JSON.parse(this.db.getSetting('catalogFiles') ?? 'null') as typeof this.selection;
      if (!saved || saved.model.repo !== model.repo || saved.model.revision !== model.revision) throw new Error('Hugging Face is unavailable and there is no cached file list for this revision.');
      this.selection = saved;
      cached = true;
    }
    if (!cached) this.db.setSetting('catalogFiles', JSON.stringify(this.selection));
    return { files: this.selection.files, fetchedAt: this.selection.fetchedAt, cached };
  }

  download(token: unknown): ModelDownload {
    const selection = this.selection;
    const file = selection?.files.find((entry) => entry.token === token && entry.downloadable);
    if (!selection || !file) throw new Error('Choose a complete GGUF file with a published checksum.');
    const { model } = selection;
    if (file.checksum === starterDownload.digest) return starterDownload;
    const d = file.checksum;
    const id = `${d.slice(0, 8)}-${d.slice(8, 12)}-${d.slice(12, 16)}-${d.slice(16, 20)}-${d.slice(20, 32)}`;
    const source = file.path.split('/').map(encodeURIComponent).join('/');
    return { id, name: file.path.split('/').at(-1)!.slice(0, -5), bytes: file.bytes, digest: file.checksum,
      origin: `${hub}/${model.repo}`, url: `${hub}/${model.repo}/resolve/${model.revision}/${source}?download=true` };
  }
}
