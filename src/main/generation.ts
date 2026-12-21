import { cpus } from 'node:os';
import { executionModes, generationDefaults } from '../shared/desktop';
import type { ExecutionSettings, GenerationSettings } from '../shared/desktop';

export function validateGeneration(value: unknown, threadLimit = Math.min(64, Math.max(1, cpus().length))): GenerationSettings {
  if (!value || typeof value !== 'object') throw new Error('Provide generation settings.');
  const fields = value as Record<string, unknown>;
  function number(key: keyof GenerationSettings, min: number, max: number, integer = true): number {
    const field = fields[key];
    if (typeof field !== 'number' || !Number.isFinite(field) || field < min || field > max || (integer && !Number.isInteger(field))) {
      throw new Error(`${key} must be ${integer ? 'a whole number' : 'a number'} between ${min} and ${max}.`);
    }
    return field;
  }
  const context = number('context', 512, 16384);
  return {
    ...(fields.continuousTokens === undefined ? {} : { continuousTokens: number('continuousTokens', 16, 131072) }),
    ...(fields.preserveHistory === true ? { preserveHistory: true } : {}),
    context, maxTokens: number('maxTokens', 16, Math.min(8192, context - 128)), threads: number('threads', 1, threadLimit),
    temperature: number('temperature', 0, 2, false), topP: number('topP', 0.01, 1, false), topK: number('topK', 0, 200),
    ...(fields.execution === undefined ? {} : { execution: validateExecution(fields.execution) }),
    ...(fields.seed === undefined ? {} : { seed: number('seed', 0, 4_294_967_294) }),
  };
}

export function validateExecution(value: unknown): ExecutionSettings {
  if (!value || typeof value !== 'object') throw new Error('Invalid execution settings.');
  const { mode, backend, layers, reserveMiB } = value as ExecutionSettings;
  if (!executionModes.includes(mode) || !['auto', 'cuda', 'vulkan'].includes(backend) ||
      !Number.isInteger(layers) || layers < 0 || layers > 512 ||
      !Number.isInteger(reserveMiB) || reserveMiB < 256 || reserveMiB > 8192) {
    throw new Error('Choose a supported execution mode, 0 to 512 layers and a 256 to 8192 MiB VRAM reserve.');
  }
  return { mode, backend, layers, reserveMiB };
}

export function generationSettings(raw?: string): GenerationSettings {
  if (raw) return validateGeneration(JSON.parse(raw));
  return { ...generationDefaults, threads: Math.min(generationDefaults.threads, Math.max(1, cpus().length)) };
}
