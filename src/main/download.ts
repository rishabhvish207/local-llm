import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, open, readFile, unlink, writeFile } from 'node:fs/promises';
import type { DownloadProgress } from '../shared/desktop';
import { starterModel } from '../shared/desktop';

export interface ModelDownload {
  id: string;
  name: string;
  url: string;
  bytes: number;
  digest: string;
  origin: string;
}

export const starterDownload: ModelDownload = {
  ...starterModel,
  id: '26ebecb0-f066-44dd-b183-5f70445f156a',
  url: 'https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/resolve/09816acd5d99df7be770d85ea30822623dab342c/SmolLM2-135M-Instruct-Q4_K_M.gguf?download=true',
  digest: '2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d',
  origin: 'https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF',
};

export async function fileSize(path: string): Promise<number> {
  const result = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (result && !result.isFile()) throw new Error('A download path is occupied by a directory or symbolic link.');
  return result?.size ?? 0;
}

async function follow(url: string, headers: Headers, signal: AbortSignal): Promise<Response> {
  let target = new URL(url);
  for (let redirects = 0; redirects < 6; redirects++) {
    const allowed = target.hostname === 'huggingface.co' || target.hostname.endsWith('.huggingface.co') || target.hostname.endsWith('.hf.co');
    if (target.protocol !== 'https:' || !allowed || target.port || target.username || target.password) {
      throw new Error('The model host returned a download location outside Hugging Face.');
    }
    const response = await fetch(target, { redirect: 'manual', headers, signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const destination = response.headers.get('location');
    await response.body?.cancel();
    if (!destination) throw new Error('The model host returned an incomplete redirect.');
    target = new URL(destination, target);
  }
  throw new Error('The model host redirected too many times.');
}

async function verified(path: string, manifest: ModelDownload, signal: AbortSignal): Promise<boolean> {
  if (await fileSize(path) !== manifest.bytes) return false;
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(path, { signal })) hash.update(bytes);
  return hash.digest('hex') === manifest.digest;
}

async function removePartial(path: string): Promise<void> {
  await fileSize(path);
  await unlink(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
}

export async function downloadModel(manifest: ModelDownload, path: string, space: number, signal: AbortSignal, onProgress: (progress: DownloadProgress) => void): Promise<void> {
  const sidecar = `${path}.etag`;
  if (await verified(path, manifest, signal)) { await removePartial(sidecar); return; }
  const size = await fileSize(path);
  const tag = await fileSize(sidecar);
  const etag = tag > 0 && tag <= 512 && size > 0 && size < manifest.bytes ? (await readFile(sidecar, 'utf8')).trim() : '';
  let offset = /^"[\x21\x23-\x7e]+"$/.test(etag) ? size : 0;
  const totalBytes = manifest.bytes;
  if (space + size < totalBytes) throw new Error('There is not enough space for the model plus the temporary storage reserve.');
  const headers = new Headers({ 'Accept-Encoding': 'identity' });
  if (offset) {
    headers.set('Range', `bytes=${offset}-`);
    headers.set('If-Range', etag);
  }
  const timeout = new AbortController();
  const downloadSignal = AbortSignal.any([signal, timeout.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchActivity = () => {
    clearTimeout(timer);
    timer = setTimeout(() => timeout.abort(new Error('The download stopped receiving data. You can retry.')), 45_000);
  };
  watchActivity();
  try {
    const response = await follow(manifest.url, headers, downloadSignal);
    if (!response.body) throw new Error('The model host returned an empty download.');
    const receivedTag = response.headers.get('etag');
    if (response.status === 206 && offset) {
      const expected = `bytes ${offset}-${totalBytes - 1}/${totalBytes}`;
      if (response.headers.get('content-range') !== expected || receivedTag !== etag) {
        await removePartial(sidecar);
        throw new Error('The model host could not validate this partial download. Retry to start a fresh copy.');
      }
    } else if (response.status === 200) {
      offset = 0;
    } else {
      throw new Error(`Hugging Face returned HTTP ${response.status}. Check your connection and retry.`);
    }
    if (response.headers.has('content-length') && Number(response.headers.get('content-length')) !== totalBytes - offset) {
      throw new Error('Hugging Face reported an unexpected file size.');
    }
    if (!offset) {
      await removePartial(sidecar);
      await removePartial(path);
    }
    const file = await open(path, offset ? 'a' : 'wx');
    try {
      if (receivedTag && /^"[\x21\x23-\x7e]+"$/.test(receivedTag) && !offset) {
        await writeFile(sidecar, receivedTag, { flag: 'wx' });
      }
      const reader = response.body.getReader();
      const began = performance.now();
      let receivedBytes = offset;
      let next = 0;
      onProgress({ receivedBytes, totalBytes, bytesPerSecond: 0, resumed: offset > 0 });
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        watchActivity();
        if (receivedBytes + value.length > totalBytes) throw new Error('The download exceeded the published model size.');
        for (let position = 0; position < value.length;) {
          const { bytesWritten } = await file.write(value, position, value.length - position);
          if (!bytesWritten) throw new Error('The model library could not write the next download block.');
          position += bytesWritten;
        }
        receivedBytes += value.length;
        const now = performance.now();
        if (now >= next || receivedBytes === totalBytes) {
          next = now + 175;
          onProgress({ receivedBytes, totalBytes, bytesPerSecond: (receivedBytes - offset) * 1000 / Math.max(1, now - began), resumed: offset > 0 });
        }
      }
      await file.sync();
    } finally {
      await file.close();
    }
    clearTimeout(timer);
    if (await fileSize(path) !== totalBytes) throw new Error('The connection ended before the full model arrived. You can retry.');
    if (!(await verified(path, manifest, downloadSignal))) {
      await removePartial(sidecar);
      await removePartial(path);
      throw new Error('The downloaded model did not match the published SHA-256 checksum. Retry for a fresh copy.');
    }
    await removePartial(sidecar);
  } catch (error) {
    if (downloadSignal.aborted) throw downloadSignal.reason;
    if (error instanceof TypeError) throw new Error('Could not reach Hugging Face. Check your connection and retry.', { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
    timeout.abort();
  }
}
