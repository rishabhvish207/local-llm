export const desktopUrl = 'localllm://workspace/index.html';

export const channels = {
  status: 'workspace:status',
  theme: 'workspace:set-theme',
} as const;

export const themes = ['dark', 'light', 'system'] as const;
export type Theme = typeof themes[number];

export interface RuntimeStatus {
  available: boolean;
  phase: 'idle' | 'loading' | 'ready';
  backend: 'CPU';
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface DesktopStatus {
  version: string;
  os: string;
  architecture: string;
  electron: string;
  node: string;
  sqlite: string;
  processor: string;
  logicalCores: number;
  memoryBytes: number;
  dataFreeBytes: number;
  theme: Theme;
}

export interface DesktopApi {
  status(): Promise<DesktopStatus>;
  setTheme(theme: Theme): Promise<void>;
}
