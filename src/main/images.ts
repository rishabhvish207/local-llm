import { nativeImage } from 'electron';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { basename } from 'node:path';
import type { ImageAttachment } from '../shared/desktop';

export const maxImageBytes = 2 * 1024 ** 2;
const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function normalizePng(input: Uint8Array, name: string): ImageAttachment {
  if (input.byteLength < 32 || input.byteLength > maxImageBytes) throw new Error('Choose a PNG image no larger than 2 MiB.');
  const buffer = Buffer.from(input);
  if (!buffer.subarray(0, 8).equals(pngMagic) || buffer.readUInt32BE(8) !== 13 || buffer.toString('ascii', 12, 16) !== 'IHDR') throw new Error('The attached file is not a PNG image.');
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 2048 || height > 2048) throw new Error('Choose a PNG no larger than 2,048 pixels on either side.');
  const decoded = nativeImage.createFromBuffer(buffer);
  if (decoded.isEmpty() || decoded.getSize().width !== width || decoded.getSize().height !== height) throw new Error('The PNG could not be decoded safely.');
  const scale = Math.min(1, 640 / Math.max(width, height));
  const normalized = scale === 1 ? decoded : decoded.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' });
  const output = normalized.toPNG();
  if (!output.byteLength || output.byteLength > maxImageBytes) throw new Error('The normalized image is too large.');
  return { id: randomUUID(), name: cleanImageName(name), ...normalized.getSize(), bytes: output.length, dataUrl: `data:image/png;base64,${output.toString('base64')}` };
}

function cleanImageName(name: string): string {
  return basename(name).replace(/[:/\\\u0000-\u001f]/g, '_').slice(0, 200) || 'Attached image.png';
}

export async function readImage(path: string): Promise<ImageAttachment> {
  const file = await open(path, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > maxImageBytes) throw new Error('Choose a PNG image no larger than 2 MiB.');
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead !== stat.size) throw new Error('The image changed while reading it.');
    return normalizePng(data.subarray(0, bytesRead), path);
  } finally { await file.close(); }
}
