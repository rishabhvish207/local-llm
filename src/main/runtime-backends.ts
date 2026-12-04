import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ExecutionSettings, GgufMetadata, RuntimeExecution } from '../shared/desktop';

export const MiB = 1024 ** 2;
type AcceleratedBackend = 'CUDA' | 'Vulkan';
export interface Device { backend: AcceleratedBackend; executable: string; id: string; label: string; totalMiB: number; freeMiB: number }
export interface Placement { device?: Device; layers: number; hostBytes: number }
export const runtimeName = (platform: NodeJS.Platform) => platform === 'win32' ? 'llama-server.exe' : 'llama-server';

export function runtimeEnvironment(executable: string): NodeJS.ProcessEnv {
  return process.platform === 'win32'
    ? { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: process.env.TEMP, TMP: process.env.TMP }
    : { LD_LIBRARY_PATH: dirname(executable), LANG: 'C', TMPDIR: process.env.TMPDIR };
}

export function parseDevices(text: string, backend: AcceleratedBackend, executable: string): Device[] {
  const results: Device[] = [];
  for (const match of text.matchAll(/^\s*(CUDA\d+|Vulkan\d+): (.+?) \((\d+) MiB, (\d+) MiB free\)\s*$/gim)) {
    const [, id, label, total, free] = match;
    const totalMiB = Number(total);
    const freeMiB = Math.min(Number(free), totalMiB);
    if (!id || !label || !id.toLowerCase().startsWith(backend.toLowerCase()) || totalMiB <= 0 || !Number.isSafeInteger(totalMiB)) continue;
    results.push({ backend, executable, id, label: label.trim().slice(0, 120), totalMiB, freeMiB });
  }
  return results.sort((a, b) => b.freeMiB - a.freeMiB);
}

export async function probeDevice(cpuExecutable: string, backend: AcceleratedBackend, signal: AbortSignal): Promise<Device[]> {
  const executable = join(dirname(cpuExecutable), backend.toLowerCase(), runtimeName(process.platform));
  if (!(await access(executable).then(() => true, () => false))) return [];
  return new Promise((resolve) => {
    execFile(executable, ['--list-devices'], {
      cwd: dirname(executable), env: runtimeEnvironment(executable), windowsHide: true, timeout: 8_000, maxBuffer: 64 * 1024, signal,
    }, (error, stdout) => resolve(error ? [] : parseDevices(stdout, backend, executable)));
  });
}

export function backendOrder({ mode, backend, layers }: ExecutionSettings): AcceleratedBackend[] {
  if (mode === 'cpu' || (mode === 'advanced' && layers === 0)) return [];
  return backend === 'cuda' ? ['CUDA'] : backend === 'vulkan' ? ['Vulkan'] : ['CUDA', 'Vulkan'];
}

export function makePlacement(settings: ExecutionSettings, metadata: GgufMetadata, modelBytes: number, context: number, extraBytes: number, device?: Device): Placement {
  const blocks = metadata.blockCount ?? 0;
  const layers = blocks + 1;
  const headWidth = Math.ceil((metadata.embeddingLength ?? 4096) / (metadata.heads ?? 32));
  const cachePerBlock = context * Math.max(1, metadata.kvHeads ?? metadata.heads ?? 8) * headWidth * 4;
  const fullCache = cachePerBlock * (blocks || 48);
  const compute = (context > 8192 ? 512 : 320) * MiB;
  const hostReserve = 384 * MiB + extraBytes;
  if (!device || !blocks) return { layers: 0, hostBytes: modelBytes + fullCache + hostReserve };

  const margin = Math.max(settings.reserveMiB, device.totalMiB * 0.12) * MiB;
  const safe = Math.max(0, Math.floor((device.freeMiB * MiB - margin - compute) / ((modelBytes / layers) * 1.12 + cachePerBlock * 1.18)));
  const desired = settings.mode === 'hybrid' ? Math.min(blocks - 1, Math.max(1, Math.ceil(blocks * 0.65)))
    : settings.mode === 'advanced' ? settings.layers : layers;
  const count = Math.min(desired, safe, layers);
  const hostBytes = modelBytes * (1 - 0.82 * count / layers) + cachePerBlock * (blocks - Math.min(blocks, count)) + hostReserve;
  return { device, layers: count, hostBytes };
}

export function placementArgs(placement: Placement): string[] {
  return ['--device', placement.device?.id ?? 'none', '--n-gpu-layers', String(placement.layers), '--fit', 'off'];
}

// Retain only typed diagnostics. Raw runtime output can contain model paths and metadata.
export function observePlacement(line: string, execution: RuntimeExecution): void {
  const layers = /\boffloaded (\d+)\/(\d+) layers to GPU\b/.exec(line);
  const blockCount = /\bn_layer\s*=\s*(\d+)\s*$/.exec(line);
  if (layers && Number(layers[2]) >= Number(layers[1]) && Number(layers[2]) <= 1024) {
    execution.gpuLayers = Number(layers[1]);
    execution.cpuLayers = Number(layers[2]) - execution.gpuLayers;
  } else if (blockCount && execution.backend === 'CPU' && Number(blockCount[1]) <= 1024) {
    execution.gpuLayers = 0;
    execution.cpuLayers = Number(blockCount[1]) + 1;
  }
  const buffer = /\b(?:CUDA|Vulkan)\d+\s+(?:model|KV|compute) buffer size\s*=\s*(\d+(?:\.\d+)?) MiB/i.exec(line);
  if (buffer) execution.gpuBufferMiB = (execution.gpuBufferMiB ?? 0) + Number(buffer[1]);
}
