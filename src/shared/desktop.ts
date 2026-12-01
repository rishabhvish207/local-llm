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
  generationSettings: 'workspace:generation-settings',
  saveGenerationSettings: 'workspace:save-generation-settings',
  openLink: 'workspace:open-link',
  copyText: 'workspace:copy-text',
  download: 'workspace:download-starter',
  cancelDownload: 'workspace:cancel-download',
  downloadProgress: 'workspace:download-progress',
  searchCatalog: 'workspace:search-catalog',
  catalogFiles: 'workspace:catalog-files',
  downloadCatalog: 'workspace:download-catalog',
  openModelCard: 'workspace:open-model-card',
  chats: 'workspace:list-chats',
  chat: 'workspace:open-chat',
  renameChat: 'workspace:rename-chat',
  pinChat: 'workspace:pin-chat',
  removeChat: 'workspace:remove-chat',
  profiles: 'workspace:list-profiles',
  saveProfile: 'workspace:save-profile',
  duplicateProfile: 'workspace:duplicate-profile',
  removeProfile: 'workspace:remove-profile',
  exportProfile: 'workspace:export-profile',
  importProfile: 'workspace:import-profile',
  relocateLibrary: 'workspace:relocate-library',
  cancelRelocation: 'workspace:cancel-relocation',
} as const;

export const themes = ['dark', 'light', 'system'] as const;
export type Theme = typeof themes[number];

export const starterModel = {
  name: 'SmolLM2-135M-Instruct Q4_K_M',
  bytes: 105_454_432,
  license: 'Apache 2.0',
} as const;

export interface DownloadProgress {
  receivedBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  resumed: boolean;
}

export interface RuntimeStatus {
  available: boolean;
  phase: 'idle' | 'loading' | 'ready';
  backend: 'CPU';
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoning?: string;
  generation?: GenerationCompletion;
}

export interface GenerationSettings {
  context: number;
  maxTokens: number;
  threads: number;
  temperature: number;
  topP: number;
  topK: number;
}

export const generationDefaults: GenerationSettings = {
  context: 4096, maxTokens: 1536, threads: 4, temperature: 0.7, topP: 0.95, topK: 40,
};

export interface GenerationMetrics {
  durationMs: number;
  firstTokenMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  promptTokensPerSecond?: number;
  generationTokensPerSecond?: number;
  omittedTurns?: number;
  context?: number;
}

export interface GenerationCompletion {
  reason: 'finished' | 'length' | 'stopped' | 'failed' | 'timeout' | 'interrupted';
  detail?: string;
  metrics?: GenerationMetrics;
}

export type GenerationUpdate =
  | { type: 'answer' | 'reasoning'; text: string }
  | { type: 'status'; stage: 'loading' | 'budgeting' | 'generating' }
  | { type: 'metrics'; metrics: GenerationMetrics };
export type GenerationEvent = GenerationUpdate & { operationId: string };

export interface InferenceResult { answer: string; reasoning: string; completion: GenerationCompletion }

export interface ConversationSummary {
  id: string;
  title: string;
  modelId: string | null;
  profileId: string | null;
  pinned: boolean;
  updatedAt: string;
}

export interface Conversation extends ConversationSummary { messages: ChatMessage[] }
export interface GenerationResult extends InferenceResult { conversation?: ConversationSummary }

export interface ProfileInput {
  name: string;
  instructions: string;
  modelId: string | null;
  temperature: number | null;
}
export interface Profile extends ProfileInput { id: string }

export interface DiskSpace { path: string; freeBytes: number; totalBytes: number }

export interface LibraryStatus {
  path: string;
  space?: DiskSpace;
  issue?: string;
}

export interface GgufMetadata { architecture?: string; quantization?: string; contextLength?: number }

export interface ModelInfo {
  id: string;
  name: string;
  bytes: number;
  source: 'copy' | 'reference';
  path: string;
  addedAt: string;
  ggufVersion: number;
  origin?: string | null;
  metadata?: GgufMetadata;
  available: boolean;
}

export interface CatalogModel {
  repo: string;
  revision: string;
  author: string;
  license?: string;
}

export interface CatalogSearch { models: CatalogModel[]; fetchedAt: number; cached: boolean }

export interface CatalogFile {
  token: string;
  path: string;
  bytes: number;
  checksum: string;
  downloadable: boolean;
}

export interface CatalogFiles { files: CatalogFile[]; fetchedAt: number; cached: boolean }

export interface SetupStatus {
  defaultParent: string;
  library?: LibraryStatus;
  disks: DiskSpace[];
  models: ModelInfo[];
  runtime: RuntimeStatus;
  completed: boolean;
  verifiedModel?: string;
  relocation?: { destination: string; cleanup: boolean };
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
  generate(modelId: string, messages: ChatMessage[], saveTo: string | null, profileId: string | null, operationId: string): Promise<GenerationResult>;
  cancel(operationId?: string): Promise<void>;
  onDelta(listener: (event: GenerationEvent) => void): () => void;
  generationSettings(): Promise<GenerationSettings>;
  saveGenerationSettings(settings: GenerationSettings): Promise<GenerationSettings>;
  openLink(url: string): Promise<void>;
  copyText(text: string): Promise<void>;
  downloadStarter(): Promise<ModelInfo>;
  cancelDownload(): Promise<void>;
  onDownloadProgress(listener: (progress: DownloadProgress) => void): () => void;
  searchCatalog(query: string): Promise<CatalogSearch>;
  catalogFiles(repo: string): Promise<CatalogFiles>;
  downloadCatalog(token: string): Promise<ModelInfo | undefined>;
  openModelCard(repo: string): Promise<void>;
  chats(query: string): Promise<ConversationSummary[]>;
  chat(id: string): Promise<Conversation>;
  renameChat(id: string, name: string): Promise<void>;
  pinChat(id: string, pinned: boolean): Promise<void>;
  removeChat(id: string): Promise<boolean>;
  profiles(): Promise<Profile[]>;
  saveProfile(id: string | null, input: ProfileInput): Promise<Profile>;
  duplicateProfile(id: string): Promise<Profile>;
  removeProfile(id: string): Promise<boolean>;
  exportProfile(id: string): Promise<boolean>;
  importProfile(): Promise<Profile | undefined>;
  relocateLibrary(): Promise<boolean>;
  cancelRelocation(): Promise<void>;
}
