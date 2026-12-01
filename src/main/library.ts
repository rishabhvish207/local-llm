import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, lstat, mkdir, open, readFile, realpath, rename, rmdir, statfs, unlink, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { starterModel } from '../shared/desktop';
import type { DiskSpace, DownloadProgress, LibraryStatus, ModelInfo } from '../shared/desktop';
import type { ModelRecord, WorkspaceDatabase } from './database';
import { downloadStarter, fileSize, starterId } from './download';

const directory = 'LocalLLM Models';
const markerFile = '.localllm-library.json';
const reserveBytes = 128 * 1024 ** 2;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
interface LibraryRecord { path: string; id: string; version: 1 }

const samePath = (a: string, b: string) => a.toLocaleLowerCase('en-US') === b.toLocaleLowerCase('en-US');
const inside = (parent: string, target: string) => {
  const child = relative(parent, target);
  return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`);
};

export async function diskSpace(path: string): Promise<DiskSpace> {
  const disk = await statfs(path);
  if (disk.bsize <= 0 || disk.blocks <= 0) throw new Error('Windows could not read this volume’s capacity.');
  return { path, freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize };
}

export async function volumes(): Promise<DiskSpace[]> {
  if (process.platform !== 'win32') return [];
  const disks = await Promise.allSettled(Array.from({ length: 26 }, (_, i) => diskSpace(`${String.fromCharCode(65 + i)}:\\`)));
  return disks.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
}

async function readModel(file: string): Promise<{ bytes: number; ggufVersion: number }> {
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
    return { bytes: stat.size, ggufVersion };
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

  private assertManagedPath(model: ModelRecord, library: string): void {
    if (!uuid.test(model.id) || !samePath(join(library, `${model.id}.gguf`), model.path)) throw new Error('The managed file path failed validation.');
  }

  private async checkedModel(model: ModelRecord, library?: string): Promise<ModelRecord> {
    if (model.source === 'copy') this.assertManagedPath(model, library ?? await this.openLibrary());
    if (!samePath(await realpath(model.path), model.path) || !(await lstat(model.path)).isFile()) throw new Error('The model file moved or is a symbolic link.');
    await access(model.path, constants.R_OK);
    const metadata = await readModel(model.path);
    if (metadata.bytes !== model.bytes || metadata.ggufVersion !== model.ggufVersion) throw new Error('The model file changed. Remove its entry and import the correct file.');
    return model;
  }

  async list(): Promise<ModelInfo[]> {
    return Promise.all(this.db.listModels().map(async (model) => ({
      ...model, available: await this.checkedModel(model).then(() => true, () => false),
    })));
  }

  async get(id: string): Promise<ModelRecord> {
    const model = this.db.listModels().find((entry) => entry.id === id);
    if (!model) throw new Error('Choose a model from your library.');
    return this.checkedModel(model);
  }

  async import(path: string, source: ModelInfo['source']): Promise<ModelInfo> {
    const original = await realpath(path);
    const metadata = await readModel(original);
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

  async installStarter(signal: AbortSignal, onProgress: (progress: DownloadProgress) => void): Promise<ModelInfo> {
    const existing = this.db.listModels().find((model) => model.id === starterId);
    if (existing) return { ...await this.checkedModel(existing), available: true };
    const library = await this.openLibrary();
    const file = join(library, `${starterId}.gguf`);
    const partial = join(library, `${starterId}.download.gguf`);
    if (await fileSize(file)) throw new Error('An unregistered starter model file already exists. Move it out of the library and import it.');
    const space = await diskSpace(library);
    await downloadStarter(partial, space.freeBytes - reserveBytes, signal, onProgress);
    signal.throwIfAborted();
    const metadata = await readModel(partial);
    const model: ModelRecord = { id: starterId, name: starterModel.name, source: 'copy', path: file, ...metadata, addedAt: new Date().toISOString() };
    await rename(partial, file);
    try {
      this.db.addModel(model);
    } catch (error) {
      await rename(file, partial).catch(() => undefined);
      throw error;
    }
    return { ...model, available: true };
  }

  async remove(model: ModelRecord): Promise<number> {
    let reclaimed = 0;
    if (model.source === 'copy') {
      const library = await this.openLibrary();
      this.assertManagedPath(model, library);
      const stat = await lstat(model.path).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (stat) {
        if (!stat.isFile() || !samePath(await realpath(model.path), model.path)) throw new Error('The managed path changed. The file was left untouched.');
        await unlink(model.path);
        reclaimed = stat.size;
      }
    }
    this.db.deleteModel(model.id);
    return reclaimed;
  }
}
