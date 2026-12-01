export const desktopUrl = 'localllm://workspace/index.html';

export const channels = {
  status: 'workspace:status',
  theme: 'workspace:set-theme',
  setup: 'workspace:setup-status',
  pickLibrary: 'workspace:pick-library',
  confirmLibrary: 'workspace:confirm-library',
  importModel: 'workspace:import-model',
  removeModel: 'workspace:remove-model',
  finishSetup: 'workspace:finish-setup',
  generate: 'workspace:generate',
  cancel: 'workspace:cancel',
  delta: 'workspace:chat-delta',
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

export interface DiskSpace { path: string; freeBytes: number; totalBytes: number }

export interface LibraryStatus {
  path: string;
  space?: DiskSpace;
  issue?: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  bytes: number;
  source: 'copy' | 'reference';
  path: string;
  addedAt: string;
  ggufVersion: number;
  available: boolean;
}

export interface SetupStatus {
  defaultParent: string;
  library?: LibraryStatus;
  disks: DiskSpace[];
  models: ModelInfo[];
  runtime: RuntimeStatus;
  completed: boolean;
  verifiedModel?: string;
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
  setup(): Promise<SetupStatus>;
  pickLibrary(): Promise<DiskSpace | undefined>;
  confirmLibrary(): Promise<void>;
  importModel(source: ModelInfo['source']): Promise<ModelInfo | undefined>;
  removeModel(id: string): Promise<number | undefined>;
  finishSetup(modelId?: string): Promise<void>;
  generate(modelId: string, messages: ChatMessage[]): Promise<string>;
  cancel(): Promise<void>;
  onDelta(listener: (chunk: string) => void): () => void;
}
