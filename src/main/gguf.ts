import type { GgufMetadata } from '../shared/desktop';

// GGUF metadata scalar types from ggml/docs/gguf.md.
const sizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
// general.file_type uses llama_ftype in llama.cpp, not ggml_type.
const formats: Record<number, string> = {
  0: 'F32', 1: 'F16', 2: 'Q4_0', 3: 'Q4_1', 7: 'Q8_0', 8: 'Q5_0', 9: 'Q5_1',
  10: 'Q2_K', 11: 'Q3_K_S', 12: 'Q3_K_M', 13: 'Q3_K_L', 14: 'Q4_K_S', 15: 'Q4_K_M',
  16: 'Q5_K_S', 17: 'Q5_K_M', 18: 'Q6_K', 19: 'IQ2_XXS', 20: 'IQ2_XS', 25: 'IQ4_NL',
  30: 'IQ4_XS', 32: 'BF16', 36: 'TQ1_0', 37: 'TQ2_0', 38: 'MXFP4_MOE', 39: 'NVFP4',
};

export function readMetadata(buffer: Buffer): GgufMetadata {
  let position = 24;
  const values = new Map<string, string | number>();
  const shapeKeys = /\.(?:context_length|block_count|embedding_length|attention\.head_count(?:_kv)?)$/;
  function take(length: number): number {
    if (!Number.isSafeInteger(length) || length < 0 || position + length > buffer.length) throw new RangeError('Outside metadata prefix');
    const start = position;
    position += length;
    return start;
  }
  const u32 = () => buffer.readUInt32LE(take(4));
  const u64 = () => Number(buffer.readBigUInt64LE(take(8)));
  function string(keep: boolean, limit = 65535): string | undefined {
    const length = u64();
    const start = take(length);
    return keep && length <= limit ? buffer.toString('utf8', start, start + length) : undefined;
  }
  function skip(type: number, depth = 0): void {
    const size = sizes[type];
    if (size) { take(size); return; }
    if (type === 8) { string(false); return; }
    if (type !== 9 || depth > 4) throw new RangeError('Unknown metadata type or depth');
    const elementType = u32();
    const length = u64();
    const elementSize = sizes[elementType];
    if (elementSize) { take(length * elementSize); return; }
    if (length > 300000) throw new RangeError('Metadata array exceeds inspection limit');
    for (let index = 0; index < length; index++) skip(elementType, depth + 1);
  }
  try {
    const count = Math.min(4096, Number(buffer.readBigUInt64LE(16)));
    for (let index = 0; index < count; index++) {
      const key = string(true);
      const type = u32();
      if (key && type === 8 && key === 'general.architecture') {
        const value = string(true, 80);
        if (value && /^[a-z][a-z0-9_]*$/.test(value)) values.set(key, value);
      } else if (key && type === 4 && (key === 'general.file_type' || shapeKeys.test(key))) {
        values.set(key, u32());
      } else {
        skip(type);
      }
    }
  } catch (error) {
    // The file prefix is bounded. Metadata that follows a large tokenizer is left unset.
    if (!(error instanceof RangeError)) throw error;
  }
  const architecture = values.get('general.architecture');
  const fileType = values.get('general.file_type');
  const dimension = (key: string) => {
    const value = values.get(`${architecture}.${key}`);
    return typeof value === 'number' && value > 0 ? value : undefined;
  };
  return {
    architecture: typeof architecture === 'string' ? architecture : undefined,
    quantization: typeof fileType === 'number' ? formats[fileType] : undefined,
    contextLength: dimension('context_length'), blockCount: dimension('block_count'), embeddingLength: dimension('embedding_length'),
    heads: dimension('attention.head_count'), kvHeads: dimension('attention.head_count_kv'),
  };
}
