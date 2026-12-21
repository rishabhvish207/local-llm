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
  modelSettings: 'workspace:model-settings',
  rememberModel: 'workspace:remember-model',
  saveModelSettings: 'workspace:save-model-settings',
  revealModel: 'workspace:reveal-model',
  benchmark: 'workspace:benchmark',
  benchmarkHistory: 'workspace:benchmark-history',
  runtimeVersion: 'workspace:runtime-version',
  pickAttachments: 'workspace:pick-attachments',
  searchResearch: 'workspace:search-research',
  exportChat: 'workspace:export-chat',
  exportBackup: 'workspace:export-backup',
  previewBackup: 'workspace:preview-backup',
  restoreBackup: 'workspace:restore-backup',
  voiceOptions: 'workspace:voice-options',
  saveVoice: 'workspace:save-voice',
  speak: 'workspace:speak',
  cancelVoice: 'workspace:cancel-voice',
  recognizers: 'workspace:recognizers',
  microphoneLease: 'workspace:microphone-lease',
  releaseMicrophone: 'workspace:release-microphone',
  transcribe: 'workspace:transcribe-audio',
  cancelDictation: 'workspace:cancel-dictation',
  pickImage: 'workspace:pick-image',
  importImage: 'workspace:import-image',
  pairProjector: 'workspace:pair-projector',
  unpairProjector: 'workspace:unpair-projector',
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
  backend: RuntimeBackend;
  execution?: RuntimeExecution;
}

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  reasoning?: string;
  generation?: GenerationCompletion;
  ordinal?: number;
  attachments?: TextAttachment[];
  images?: ImageAttachment[];
}

export interface ResearchSource { url: string; retrievedAt: number }
export interface TextAttachment { id: string; name: string; bytes: number; text: string; source?: ResearchSource }
export interface ImageAttachment { id: string; name: string; bytes: number; width: number; height: number; dataUrl: string }
export interface ChatBranch { conversationId: string; userOrdinal: number }

export const backupSections = ['chats', 'profiles', 'settings', 'benchmarks'] as const;
export type BackupSection = typeof backupSections[number];
export interface BackupPreview {
  token: string;
  date: string;
  parts: BackupSection[];
  chats: number;
  messages: number;
  profiles: number;
  benchmarks: number;
  collisions: number;
}

export interface VoiceInfo { name: string; culture: string }
export interface VoiceSettings { voice: string | null; rate: number }
export interface DesktopRecognizer { id: string; name: string; culture: string }

export const executionModes = ['auto', 'hybrid', 'maximum', 'cpu', 'advanced'] as const;
export type ExecutionMode = typeof executionModes[number];
export type RuntimeBackend = 'CPU' | 'CUDA' | 'Vulkan';
export interface ExecutionSettings { mode: ExecutionMode; backend: 'auto' | 'cuda' | 'vulkan'; layers: number; reserveMiB: number }
export const executionDefaults: ExecutionSettings = { mode: 'auto', backend: 'auto', layers: 8, reserveMiB: 768 };
export interface RuntimeExecution {
  mode: ExecutionMode;
  backend: RuntimeBackend;
  device?: string;
  gpuLayers?: number;
  cpuLayers?: number;
  requestedLayers: number;
  deviceTotalMiB?: number;
  deviceFreeMiB?: number;
  hostFreeMiB: number;
  gpuBufferMiB?: number;
  fallback?: string;
}

export interface GenerationSettings {
  context: number;
  maxTokens: number;
  continuousTokens?: number;
  preserveHistory?: boolean;
  threads: number;
  temperature: number;
  topP: number;
  topK: number;
  seed?: number;
  execution?: ExecutionSettings;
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
  segments?: number;
  trimmedAnswer?: boolean;
  context?: number;
}

export interface GenerationCompletion {
  reason: 'finished' | 'length' | 'context' | 'stopped' | 'failed' | 'timeout' | 'interrupted';
  detail?: string;
  metrics?: GenerationMetrics;
  execution?: RuntimeExecution;
}

export type GenerationUpdate =
  | { type: 'answer' | 'reasoning'; text: string }
  | { type: 'status'; stage: 'loading' | 'budgeting' | 'generating' | 'continuing' }
  | { type: 'metrics'; metrics: GenerationMetrics }
  | { type: 'execution'; execution: RuntimeExecution };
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

export interface DiskSpace { path: string; freeBytes: number; totalBytes: number; usedBytes: number }

export interface LibraryUsage {
  managedBytes: number;
  partialBytes: number;
  sidecarBytes: number;
  externalBytes: number;
  projectorBytes: number;
}

export interface LibraryStatus {
  path: string;
  space?: DiskSpace;
  issue?: string;
  usage?: LibraryUsage;
}

export interface ModelRemoval { removedFileBytes: number; availableBefore?: number; availableAfter?: number }

export interface BenchmarkRun {
  id: string;
  modelName: string;
  quantization?: string;
  backend: RuntimeStatus['backend'];
  runtime: string;
  createdAt: string;
  threads: number;
  reason: GenerationCompletion['reason'];
  metrics: GenerationMetrics;
  execution?: RuntimeExecution;
}

export interface GgufMetadata { architecture?: string; quantization?: string; contextLength?: number; blockCount?: number; embeddingLength?: number; heads?: number; kvHeads?: number }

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
  vision?: { projector: string; bytes: number; available: boolean };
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
  preferredModel?: string;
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
  recoveredWorkspace?: boolean;
}

export interface DesktopApi {
  status(): Promise<DesktopStatus>;
  setTheme(theme: Theme): Promise<void>;
  setup(): Promise<SetupStatus>;
  rememberModel(id: string): Promise<void>;
  pickLibrary(): Promise<DiskSpace | undefined>;
  confirmLibrary(): Promise<void>;
  importModel(source: ModelInfo['source']): Promise<ModelInfo | undefined>;
  removeModel(id: string): Promise<ModelRemoval | undefined>;
  finishSetup(modelId?: string): Promise<void>;
  generate(modelId: string, messages: ChatMessage[], saveTo: string | null, profileId: string | null, operationId: string, attachments?: string[], branch?: ChatBranch, imageId?: string | null): Promise<GenerationResult>;
  cancel(operationId?: string): Promise<void>;
  onDelta(listener: (event: GenerationEvent) => void): () => void;
  generationSettings(): Promise<GenerationSettings>;
  saveGenerationSettings(settings: GenerationSettings): Promise<GenerationSettings>;
  modelSettings(id: string): Promise<GenerationSettings | null>;
  saveModelSettings(id: string, settings: GenerationSettings | null): Promise<GenerationSettings | null>;
  revealModel(id: string): Promise<void>;
  benchmark(id: string, mode?: 'cpu' | 'hybrid' | 'maximum'): Promise<BenchmarkRun>;
  benchmarkHistory(): Promise<BenchmarkRun[]>;
  runtimeVersion(): Promise<string | null>;
  pickAttachments(): Promise<TextAttachment[]>;
  searchResearch(query: string): Promise<TextAttachment[]>;
  exportChat(id: string, format: 'markdown' | 'json'): Promise<boolean>;
  exportBackup(sections: BackupSection[]): Promise<boolean>;
  previewBackup(): Promise<BackupPreview | undefined>;
  restoreBackup(token: string, overwriteSettings: boolean): Promise<void>;
  voiceOptions(): Promise<{ voices: VoiceInfo[]; settings: VoiceSettings }>;
  saveVoice(settings: VoiceSettings): Promise<void>;
  speak(value: string): Promise<Uint8Array>;
  cancelVoice(): Promise<void>;
  recognizers(): Promise<DesktopRecognizer[]>;
  microphoneLease(): Promise<string>;
  releaseMicrophone(token: string): Promise<void>;
  transcribe(wave: Uint8Array, recognizerId: string): Promise<string>;
  cancelDictation(): Promise<void>;
  pickImage(): Promise<ImageAttachment | undefined>;
  importImage(bytes: Uint8Array, name: string): Promise<ImageAttachment>;
  pairProjector(id: string): Promise<boolean>;
  unpairProjector(id: string): Promise<void>;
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
