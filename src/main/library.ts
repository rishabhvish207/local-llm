import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rmdir, statfs, unlink, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { DiskSpace, DownloadProgress, GgufMetadata, LibraryStatus, LibraryUsage, ModelInfo, ModelRemoval } from '../shared/desktop';
import type { ModelRecord, WorkspaceDatabase } from './database';
import { downloadModel, fileSize } from './download';
import type { ModelDownload } from './download';
import { readMetadata } from './gguf';

const directory = 'LocalLLM Models';
const markerFile = '.localllm-library.json';
const reserveBytes = 128 * 1024 ** 2;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
interface LibraryRecord { path: string; id: string; version: 1 }
interface Relocation { source: LibraryRecord; target: LibraryRecord; modelIds: string[]; cleanup: boolean }

const samePath = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const inside = (parent: string, target: string) => {
  const child = relative(parent, target);
  return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`);
};

export async function diskSpace(path: string): Promise<DiskSpace> {
  const disk = await statfs(path);
  if (disk.bsize <= 0 || disk.blocks <= 0) throw new Error('LocalLLM could not read this volume’s capacity.');
  return { path, freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize, usedBytes: (disk.blocks - disk.bfree) * disk.bsize };
}

export async function volumes(): Promise<DiskSpace[]> {
  if (process.platform !== 'win32') return [await diskSpace('/').catch(() => undefined)].filter((value): value is DiskSpace => !!value);
  const disks = await Promise.allSettled(Array.from({ length: 26 }, (_, i) => diskSpace(`${String.fromCharCode(65 + i)}:\\`)));
  return disks.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
}

export async function readModel(file: string, inspect = false): Promise<{ bytes: number; ggufVersion: number; metadata?: GgufMetadata }> {
  const extension = file.toLowerCase();
  if (!extension.endsWith('.gguf')) throw new Error('Choose a .gguf model file.');
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    const header = Buffer.alloc(24);
    if (!stat.isFile() || stat.size < 24 || (await handle.read(header)).bytesRead !== 24 || header.toString('ascii', 0, 4) !== 'GGUF') {
      throw new Error('The selected file does not have a valid GGUF header.');
    }
    const ggufVersion = header.readUInt32LE(4);
    if (![2, 3].includes(ggufVersion) || header.readBigUInt64LE(8) === 0n) throw new Error('The GGUF version or tensor table is unsupported.');
    const result: { bytes: number; ggufVersion: number; metadata?: GgufMetadata } = { bytes: stat.size, ggufVersion };
    if (inspect) {
      const prefix = Buffer.alloc(Math.min(stat.size, 2 * 1024 ** 2));
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      result.metadata = readMetadata(prefix.subarray(0, bytesRead));
    }
    return result;
  } finally {
    await handle.close();
  }
}

export class ModelLibrary {
  constructor(private readonly db: WorkspaceDatabase, private readonly protectedPaths: string[]) {}

  private registration(): LibraryRecord | undefined {
    const value = this.db.getSetting('library');
    return value ? JSON.parse(value) as LibraryRecord : undefined;
  }

  private relocation(): Relocation | undefined {
    const journal = this.db.getSetting('relocation');
    return journal ? JSON.parse(journal) as Relocation : undefined;
  }

  relocationStatus(): { destination: string; cleanup: boolean } | undefined {
    const move = this.relocation();
    return move && { destination: move.target.path, cleanup: move.cleanup };
  }

  private requireNoMove(): void {
    if (this.relocation()) throw new Error('Resume the pending library move before changing managed models.');
  }

  private async validateParent(parent: string): Promise<string> {
    const path = await realpath(parent);
    if (!(await lstat(path)).isDirectory()) throw new Error('Choose a folder on a writable volume.');
    const target = join(path, directory);
    if (this.protectedPaths.some((restricted) => inside(restricted, target) || inside(target, restricted))) {
      throw new Error('Choose a folder outside the LocalLLM program and workspace data directories.');
    }
    return path;
  }

  async preview(parent: string): Promise<DiskSpace> {
    return diskSpace(await this.validateParent(parent));
  }

  async configure(parent: string): Promise<void> {
    this.requireNoMove();
    const path = await this.validateParent(parent);
    const target = join(path, directory);
    const existing = this.registration();
    if (existing && samePath(existing.path, target)) { await this.openLibrary(); return; }
    if (this.db.listModels().some((model) => model.source === 'copy')) {
      throw new Error('This library contains managed models. Keep it connected to preserve access to their files.');
    }
    if ((await diskSpace(path)).freeBytes < reserveBytes) throw new Error('Choose a volume with at least 128 MiB available for temporary files.');
    await mkdir(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error('A folder named LocalLLM Models already exists here. Choose another parent folder.');
      if (error.code === 'EACCES' || error.code === 'EPERM') throw new Error('Windows denied write access. Choose another folder.');
      throw error;
    });
    const library: LibraryRecord = { path: await realpath(target), id: randomUUID(), version: 1 };
    const marker = join(library.path, markerFile);
    try {
      await writeFile(marker, JSON.stringify({ id: library.id, version: library.version }), { flag: 'wx' });
      this.db.setSetting('library', JSON.stringify(library));
    } catch (error) {
      await unlink(marker).catch(() => undefined);
      await rmdir(target).catch(() => undefined);
      throw error;
    }
  }

  private async openLibrary(): Promise<string> {
    const library = this.registration();
    if (!library) throw new Error('Choose and confirm a model storage folder first.');
    return this.ownedDirectory(library);
  }

  private async ownedDirectory(library: LibraryRecord): Promise<string> {
    try {
      if (library.version !== 1 || !uuid.test(library.id) || !samePath(await realpath(library.path), library.path)) throw new Error();
      const marker = join(library.path, markerFile);
      const descriptor = await lstat(marker);
      if (!descriptor.isFile() || descriptor.size > 4096) throw new Error();
      const contents = JSON.parse(await readFile(marker, 'utf8')) as { id?: string; version?: number };
      if (contents.id !== library.id || contents.version !== library.version) throw new Error();
      return library.path;
    } catch {
      throw new Error('Model storage is unavailable or its ownership marker changed. Reconnect the original volume at the recorded path.');
    }
  }

  async status(): Promise<LibraryStatus | undefined> {
    const library = this.registration();
    if (!library) return undefined;
    try {
      const path = await this.openLibrary();
      return { path, space: await diskSpace(path) };
    } catch (error) {
      return { path: library.path, issue: error instanceof Error ? error.message : String(error) };
    }
  }

  async usage(models: ModelInfo[]): Promise<LibraryUsage> {
    const path = await this.openLibrary();
    const usage: LibraryUsage = { managedBytes: 0, partialBytes: 0, sidecarBytes: 0, externalBytes: 0, projectorBytes: 0 };
    const projectors = new Map<string, number>();
    for (const model of models) {
      if (!model.available) continue;
      if (model.source === 'copy' && inside(path, model.path)) usage.managedBytes += model.bytes;
      if (model.source === 'reference') usage.externalBytes += model.bytes;
      if (model.vision?.available) projectors.set(model.vision.projector.toLowerCase(), model.vision.bytes);
    }
    usage.projectorBytes = [...projectors.values()].reduce((sum, bytes) => sum + bytes, 0);
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const dot = entry.name.indexOf('.');
      if (dot === -1 || !uuid.test(entry.name.slice(0, dot))) continue;
      const suffix = entry.name.slice(dot).toLowerCase();
      const key = suffix === '.download.gguf.etag' ? 'sidecarBytes'
        : ['.download.gguf', '.partial.gguf', '.gguf.relocating'].includes(suffix) ? 'partialBytes' : undefined;
      if (!key) continue;
      const file = await lstat(join(path, entry.name)).catch(() => undefined);
      if (file?.isFile()) usage[key] += file.size;
    }
    return usage;
  }

  private assertManagedPath(model: ModelRecord, library: string): void {
    if (!uuid.test(model.id) || !samePath(join(library, `${model.id}.gguf`), model.path)) throw new Error('The managed file path failed validation.');
  }

  private async checkedModel(model: ModelRecord, library?: string): Promise<ModelRecord> {
    if (model.source === 'copy') this.assertManagedPath(model, library ?? await this.openLibrary());
    if (!samePath(await realpath(model.path), model.path) || !(await lstat(model.path)).isFile()) throw new Error('The model file moved or is a symbolic link.');
    await access(model.path, constants.R_OK);
    const checked = await readModel(model.path, !model.metadata);
    if (checked.bytes !== model.bytes || checked.ggufVersion !== model.ggufVersion) throw new Error('The model file changed. Remove its entry and import the correct file.');
    if (!checked.metadata) return model;
    this.db.updateMetadata(model.id, checked.metadata);
    return { ...model, metadata: checked.metadata };
  }

  async list(): Promise<ModelInfo[]> {
    return Promise.all(this.db.listModels().map(async (model) => this.checkedModel(model).then(
      (checked) => ({ ...checked, available: true }), () => ({ ...model, available: false }),
    )));
  }

  async get(id: string): Promise<ModelRecord> {
    const model = this.db.listModels().find((entry) => entry.id === id);
    if (!model) throw new Error('Choose a model from your library.');
    return this.checkedModel(model);
  }

  async import(path: string, source: ModelInfo['source']): Promise<ModelInfo> {
    this.requireNoMove();
    const original = await realpath(path);
    const metadata = await readModel(original, true);
    const library = await this.openLibrary();
    if (inside(library, original)) throw new Error('Choose a GGUF file outside the managed model library.');
    if (this.db.listModels().some((model) => samePath(model.path, original))) throw new Error('This GGUF file is already registered.');
    const id = randomUUID();
    const target = source === 'copy' ? join(library, `${id}.gguf`) : original;
    const model = { id, name: basename(original, '.gguf'), source, path: target, ...metadata, addedAt: new Date().toISOString() };
    if (source === 'reference') {
      this.db.addModel(model);
      return { ...model, available: true };
    }
    if ((await diskSpace(library)).freeBytes < metadata.bytes + reserveBytes) throw new Error('Free up space for the model plus 128 MiB of temporary storage, or reference the original file.');
    const partial = join(library, `${id}.partial.gguf`);
    let promoted = false;
    try {
      await copyFile(original, partial, constants.COPYFILE_EXCL);
      if ((await readModel(partial)).bytes !== model.bytes) throw new Error('The copied model size does not match the original.');
      await rename(partial, target);
      promoted = true;
      this.db.addModel(model);
      return { ...model, available: true };
    } catch (error) {
      await unlink(promoted ? target : partial).catch(() => undefined);
      throw error;
    }
  }

  async installDownload(manifest: ModelDownload, signal: AbortSignal, onProgress: (progress: DownloadProgress) => void): Promise<ModelInfo> {
    this.requireNoMove();
    const existing = this.db.listModels().find((model) => model.id === manifest.id);
    if (existing) return { ...await this.checkedModel(existing), available: true };
    const library = await this.openLibrary();
    const file = join(library, `${manifest.id}.gguf`);
    const partial = join(library, `${manifest.id}.download.gguf`);
    if (await fileSize(file)) throw new Error('An unregistered model file already exists. Move it out of the library and import it.');
    const space = await diskSpace(library);
    await downloadModel(manifest, partial, space.freeBytes - reserveBytes, signal, onProgress);
    signal.throwIfAborted();
    const metadata = await readModel(partial, true);
    const model: ModelRecord = { id: manifest.id, name: manifest.name, source: 'copy', origin: manifest.origin, path: file, ...metadata, addedAt: new Date().toISOString() };
    await rename(partial, file);
    try {
      this.db.addModel(model);
    } catch (error) {
      await rename(file, partial).catch(() => undefined);
      throw error;
    }
    return { ...model, available: true };
  }

  async remove(model: ModelRecord): Promise<ModelRemoval> {
    this.requireNoMove();
    const outcome: ModelRemoval = { removedFileBytes: 0 };
    if (model.source === 'copy') {
      const library = await this.openLibrary();
      this.assertManagedPath(model, library);
      const stat = await lstat(model.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (stat) {
        if (!stat.isFile() || !samePath(await realpath(model.path), model.path)) throw new Error('The managed path changed. The file was left untouched.');
        outcome.availableBefore = (await diskSpace(library).catch(() => undefined))?.freeBytes;
        await unlink(model.path);
        outcome.removedFileBytes = stat.size;
        outcome.availableAfter = (await diskSpace(library).catch(() => undefined))?.freeBytes;
      }
    }
    this.db.deleteModel(model.id);
    return outcome;
  }

  async startMove(parent: string, signal: AbortSignal): Promise<void> {
    this.requireNoMove();
    const source = this.registration();
    if (!source) throw new Error('Confirm the model library before moving it.');
    await this.ownedDirectory(source);
    const target = { ...source, path: join(await this.validateParent(parent), directory), id: randomUUID() };
    if (inside(source.path, target.path) || inside(target.path, source.path)) throw new Error('Choose a model library location outside the current library.');
    const managed = this.db.listModels().filter((model) => model.source === 'copy');
    const modelIds = managed.map((model) => model.id);
    if ((await diskSpace(parent)).freeBytes < reserveBytes + managed.reduce((sum, model) => sum + model.bytes, 0)) {
      throw new Error('The destination needs space for the managed models plus the temporary storage reserve.');
    }
    signal.throwIfAborted();
    await mkdir(target.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'EEXIST') throw new Error('A folder named LocalLLM Models already exists at the destination. Choose a different parent.');
      throw error;
    });
    const marker = join(target.path, markerFile);
    try {
      await writeFile(marker, JSON.stringify({ id: target.id, version: target.version }), { flag: 'wx' });
      this.db.setSetting('relocation', JSON.stringify({ source, target, modelIds, cleanup: false } satisfies Relocation));
    } catch (error) {
      await unlink(marker).catch(() => undefined);
      await rmdir(target.path).catch(() => undefined);
      throw error;
    }
    await this.resumeMove(signal);
  }

  async resumeMove(signal: AbortSignal): Promise<void> {
    const move = this.relocation();
    if (!move) throw new Error('There is no pending library move.');
    const source = await this.ownedDirectory(move.source);
    const target = await this.ownedDirectory(move.target);
    const files = move.modelIds.map((id) => {
      if (!uuid.test(id)) throw new Error('A model identifier in the move journal is invalid.');
      return { id, from: join(source, `${id}.gguf`), to: join(target, `${id}.gguf`) };
    });
    if (!move.cleanup) {
      const records = new Map(this.db.listModels().map((model) => [model.id, model]));
      for (const file of files) {
        signal.throwIfAborted();
        const model = records.get(file.id);
        if (!model) throw new Error('A model registration changed while the library move was pending.');
        await this.checkedModel(model, source);
        const partial = `${file.to}.relocating`;
        if (!(await fileSize(file.to))) {
          await fileSize(partial);
          await unlink(partial).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
          await pipeline(createReadStream(file.from), createWriteStream(partial, { flags: 'wx' }), { signal });
          if (!(await identical(file.from, partial, signal))) throw new Error('A copied model did not pass the checksum comparison.');
          await rename(partial, file.to);
        } else if (!(await identical(file.from, file.to, signal))) {
          throw new Error('A staged model changed. Preserve the original library and move the conflicting destination file aside before retrying.');
        }
      }
      signal.throwIfAborted();
      this.db.commitLibraryMove(files, JSON.stringify(move.target), JSON.stringify({ ...move, cleanup: true }));
    }
    for (const file of files) {
      signal.throwIfAborted();
      if (!(await fileSize(file.from))) continue;
      if (!(await identical(file.from, file.to, signal))) throw new Error('An original changed after the move. Resolve the difference before retrying cleanup.');
      signal.throwIfAborted();
      await unlink(file.from);
    }
    this.db.clearSetting('relocation');
  }
}

async function identical(source: string, target: string, signal: AbortSignal): Promise<boolean> {
  const bytes = await fileSize(source);
  if (!bytes || bytes !== await fileSize(target)) return false;
  async function hash(file: string): Promise<string> {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(file, { signal })) digest.update(chunk);
    return digest.digest('hex');
  }
  const [a, b] = await Promise.all([hash(source), hash(target)]);
  return a === b;
}
