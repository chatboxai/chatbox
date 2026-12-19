import type { SystemSpeechStatus } from '@chatbox/core/domain/settings'
import type { SessionRowStorePort } from '@chatbox/core/ports'
import type { LocalMemoryScanResult } from '@shared/agent-persona/memory-import'
import type { AnalyticsEventParams } from '@shared/analytics'
import type {
  BuiltInBrowserFloatingChatAction,
  BuiltInBrowserFloatingChatRequest,
  BuiltInBrowserRequest,
  BuiltInBrowserResults,
  BuiltInBrowserShortcutAction,
  BuiltInBrowserTabs,
  BuiltInBrowserViewRequest,
} from '@shared/built-in-browser'
import type { FileEditRequest, FileEditResult } from '@shared/file-edits'
import type { OnDeviceEmbeddingDeleteResult, OnDeviceEmbeddingStatus } from '@shared/on-device-embedding'
import type { PlatformType as SharedPlatformType } from '@shared/platform'
import type {
  SandboxExecLanguage,
  SandboxExecResult,
  SandboxOperationResult,
  SandboxReadResult,
} from '@shared/sandbox-provider'
import type { Config, Language, Settings, ShortcutSetting } from '@shared/types'
import type { WorkspaceInstructionsResult } from '@shared/types/workspace-instructions'
import type { ImageGenerationStorage } from '@/storage/ImageGenerationStorage'
import type { SessionMetaStorage } from '@/storage/SessionMetaStorage'
import type { KnowledgeBaseController } from './knowledge-base/interface'
import type { SessionAttachmentRagController } from './session-attachment-rag/interface'

export type PlatformType = SharedPlatformType

export interface Storage {
  /** Copy a value inside the backend; returns false when the source is absent. */
  copyStoreValue?(source: string, destination: string): Promise<boolean>
  /** Return unused storage pages to the file system. */
  compactStore?(): Promise<void>
  /** Removes several keys at once; the batch is atomic where the backend supports transactions. */
  delStoreValues?(keys: string[]): Promise<void>
  getStorageType(): string
  setStoreValue(key: string, value: unknown): Promise<void>
  getStoreValue(key: string): Promise<unknown>
  delStoreValue(key: string): Promise<void>
  getAllStoreValues(): Promise<{ [key: string]: unknown }>
  getAllStoreKeys(): Promise<string[]>
  setAllStoreValues(data: { [key: string]: unknown }): Promise<void>
}

/** One tab of a conversation's built-in browser, as the side panel drives it. */
export interface BuiltInBrowserTabControls {
  navigate(url: string): Promise<void>
  goBack(): Promise<void>
  goForward(): Promise<void>
  reload(): Promise<void>
  stop(): Promise<void>
  /** Snapshot requests resolve to a still of the page; visible captures keep the page shown. */
  setView(request: BuiltInBrowserViewRequest): Promise<string | null>
}

/** Desktop-only browser with its own persistent profile for reading rendered or signed-in pages. */
export interface BuiltInBrowser {
  /** Performs one request on the conversation's pages; aborting `signal` cancels it. */
  request<Request extends BuiltInBrowserRequest>(
    request: Request,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<BuiltInBrowserResults[Request['kind']]>
  getTabs(): Promise<BuiltInBrowserTabs>
  onTabsChange(callback: (tabs: BuiltInBrowserTabs) => void): () => void
  onShortcut?(callback: (action: BuiltInBrowserShortcutAction) => void): () => void
  setFloatingChat?(request: BuiltInBrowserFloatingChatRequest): Promise<void>
  onFloatingChatAction?(callback: (action: BuiltInBrowserFloatingChatAction) => void): () => void
  /** Opens an empty tab and resolves to its id. */
  openTab(): Promise<string>
  closeTab(tabId: string): Promise<void>
  tab(tabId: string): BuiltInBrowserTabControls
  /** Closes every conversation's tabs and clears the shared website profile, signing out of websites. */
  clearData(): Promise<void>
  /** Closes the conversation's tabs and removes the files its runs downloaded. */
  dispose(): Promise<void>
}

/** On-device speech recognition that transcribes a finished recording (the macOS helper). */
export interface FileSystemSpeech {
  kind: 'file'
  getStatus(locale: string): Promise<SystemSpeechStatus>
  /** Downloads the language's recognition assets through the system, reporting progress from 0 to 1. */
  prepare(locale: string, onProgress: (fraction: number) => void): Promise<void>
  /** Transcribes a 16 kHz mono WAV recording. Rejects with SystemSpeechError. */
  transcribe(wav: Uint8Array, options: { locale?: string; signal?: AbortSignal }): Promise<string>
}

/** One dictation captured and recognized by the system while the user speaks. */
export interface LiveSpeechSession {
  /**
   * The recognized text, once recognition finishes after `stop()` or ends by itself (an interruption or leaving the
   * app). Rejects with SystemSpeechError; never settles after `cancel()`.
   */
  result: Promise<string>
  stop(): void
  cancel(): void
}

/** On-device speech recognition that listens on the microphone itself (iOS, Android). */
export interface LiveSystemSpeech {
  kind: 'live'
  keepsUnconfirmedTranscriptInDraft?: boolean
  getStatus(locale: string): Promise<SystemSpeechStatus>
  /**
   * Asks the system to download the language's recognition assets. Absent where the system installs them from its
   * own settings (iOS). Resolving does not mean the language is installed; check the status again.
   */
  prepare?(locale: string, onProgress: (fraction: number) => void): Promise<void>
  /**
   * Asks for access when needed and starts listening. Rejects with SystemSpeechError. Once `signal` is aborted it
   * does not start, and the returned session is already canceled.
   */
  listen(options: {
    locale: string
    onPartial: (text: string) => void
    /** The input level from 0 to 1 while listening. */
    onLevel: (level: number) => void
    signal: AbortSignal
  }): Promise<LiveSpeechSession>
  /** Opens the app's page in the system settings, where microphone and speech recognition access are granted. */
  openSettings(): Promise<void>
}

/** On-device speech recognition provided by the operating system. */
export type SystemSpeech = FileSystemSpeech | LiveSystemSpeech

/** The embedding model Chatbox downloads and runs for knowledge bases. */
export interface OnDeviceEmbedding {
  getStatus(): Promise<OnDeviceEmbeddingStatus>
  /** Downloads the model, or joins the download that is running. Rejects with the reason it failed. */
  download(onProgress: (fraction: number) => void): Promise<void>
  /** Keeps the model when knowledge bases use it or it is downloading. */
  delete(): Promise<OnDeviceEmbeddingDeleteResult>
}

export interface Platform extends Storage {
  type: PlatformType
  builtInBrowser?: BuiltInBrowser & { forSession(sessionId: string): BuiltInBrowser }
  systemSpeech?: SystemSpeech
  onDeviceEmbedding?: OnDeviceEmbedding
  /** Asks the operating system for microphone access where it requires an app-level prompt. */
  requestMicrophoneAccess?(): Promise<boolean>
  /** Whether this platform is backed by the Electron main/preload bridge. */
  isDesktopLike: boolean

  exporter: Exporter
  resourceFiles?: ResourceFileStorage

  // 系统相关

  getVersion(): Promise<string>
  getPlatform(): Promise<string>
  getArch(): Promise<string>
  shouldUseDarkColors(): Promise<boolean>
  onSystemThemeChange(callback: () => void): () => void
  onWindowShow(callback: () => void): () => void
  /**
   * Fires when the app surface becomes active enough for the user to see and interact with it.
   * Desktop maps this to Electron BrowserWindow focus; Web maps to window focus / visible tab;
   * Mobile maps to Capacitor app active / visible WebView.
   */
  onWindowFocused(callback: () => void): () => void
  /**
   * Returns whether the current app surface is active enough to start user-visible UI work.
   * This is a product-level visibility/focus signal, not a strict DOM document focus guarantee.
   */
  isWindowFocused(): Promise<boolean>
  onUpdaterChecking?(callback: () => void): () => void
  onUpdaterAvailable?(callback: (data: { version: string }) => void): () => void
  onUpdaterNotAvailable?(callback: () => void): () => void
  onUpdaterProgress?(
    callback: (data: { percent: number; bytesPerSecond: number; transferred: number; total: number }) => void
  ): () => void
  onUpdaterDownloaded?(callback: (data: { version: string }) => void): () => void
  onUpdaterError?(callback: (data: { message: string }) => void): () => void
  checkForUpdate?(): Promise<{ started: boolean }>
  setTaskCloseProtection?(active: boolean): Promise<void>
  onTaskCloseRequest?(callback: () => void): () => void
  finishTaskClose?(confirmed: boolean): Promise<void>
  onNavigate?(callback: (path: string) => void): () => void
  openLink(url: string): Promise<void>
  getDeviceName(): Promise<string>
  getInstanceName(): Promise<string>
  getLocale(): Promise<Language>
  ensureShortcutConfig(config: ShortcutSetting): Promise<void>
  ensureProxyConfig(config: { proxy?: string }): Promise<void>
  relaunch(): Promise<void>

  // 数据配置

  getConfig(): Promise<Config>
  getSettings(): Promise<Settings>

  // Blob 存储

  getStoreBlob(key: string): Promise<string | null>
  setStoreBlob(key: string, value: string): Promise<void>
  delStoreBlob(key: string): Promise<void>
  listStoreBlobKeys(): Promise<string[]>

  // 追踪

  initTracking(): Promise<void> | void
  trackingEvent(name: string, params: AnalyticsEventParams): Promise<void> | void

  // 通知
  shouldShowAboutDialogWhenStartUp(): Promise<boolean>

  appLog(level: string, message: string): Promise<void>

  // 日志导出与管理
  exportLogs(): Promise<string> // 返回日志内容
  clearLogs(): Promise<void> // 清空日志

  ensureAutoLaunch(enable: boolean): Promise<void>

  parseFileLocally(file: File): Promise<{ key?: string; isSupported: boolean; errorCode?: string }>
  getLocalFilePath(file: File): string
  readLocalFileContent?(filePath: string): Promise<string | null>
  fsRead?(params: { filePath: string; offset?: number; limit?: number }): Promise<{
    success: boolean
    content?: string
    startLine?: number
    endLine?: number
    totalLines?: number
    truncatedLineCount?: number
    error?: string
  }>
  readWorkspaceInstructions?(directories: string[]): Promise<WorkspaceInstructionsResult>
  fsList?(params: { dirPath: string }): Promise<{ success: boolean; content?: string; error?: string }>
  fsSearch?(params: {
    pattern: string
    dirPath: string
    regex?: boolean
    include?: string
  }): Promise<{ success: boolean; content?: string; error?: string }>
  /** Read host image bytes (read-only, size-capped in the main process). */
  fsReadImage?(params: { filePath: string }): Promise<{ success: boolean; bytes?: ArrayBuffer; error?: string }>
  fsWrite?(params: { filePath: string; content: string }): Promise<{ success: boolean; error?: string }>
  fsEdit?(params: FileEditRequest): Promise<FileEditResult>

  // Parse file using MinerU service (Desktop only)
  parseFileWithMineru?(
    file: File,
    apiToken: string
  ): Promise<{ success: boolean; content?: string; error?: string; cancelled?: boolean }>

  // Cancel MinerU parsing task (Desktop only)
  cancelMineruParse?(filePath: string): Promise<{ success: boolean; error?: string }>

  isFullscreen(): Promise<boolean>
  setFullscreen(enabled: boolean): Promise<void>
  installUpdate(): Promise<void>

  getKnowledgeBaseController(): KnowledgeBaseController
  getSessionAttachmentRagController(): SessionAttachmentRagController

  getImageGenerationStorage(): ImageGenerationStorage

  getSessionMetaStorage(): SessionMetaStorage

  getSessionRowStore(): SessionRowStorePort

  // Sandbox operations (Desktop only)
  // Single code-execution entry point for all platforms: code is fed to the sandboxed process
  // via stdin (macOS/Linux under SRT confinement, Windows natively with no OS sandbox).
  sandboxExecCode?(params: {
    code: string
    language: SandboxExecLanguage
    timeout?: number
    sessionId?: string
    toolCallId?: string
  }): Promise<SandboxExecResult>
  sandboxRunCommand?(params: {
    command: string
    shell: 'bash' | 'powershell'
    workdir?: string
    timeout?: number
    sessionId?: string
    toolCallId: string
  }): Promise<import('@shared/sandbox-provider').SandboxRunCommandResult>
  sandboxRead?(params: {
    filePath: string
    offset?: number
    limit?: number
    sessionId?: string
  }): Promise<SandboxReadResult>
  sandboxWrite?(params: {
    filePath: string
    content: string
    sessionId?: string
  }): Promise<{ success: boolean; error?: string }>
  sandboxEdit?(params: FileEditRequest & { sessionId?: string }): Promise<FileEditResult>
  sandboxLs?(params: { dirPath: string; sessionId?: string }): Promise<SandboxOperationResult>
  sandboxSearch?(params: {
    pattern: string
    path: string
    regex?: boolean
    include?: string
    sessionId?: string
  }): Promise<SandboxOperationResult>
  sandboxKill?(params?: { sessionId?: string; toolCallId?: string }): Promise<{ killed: boolean }>
  sandboxReset?(params?: { sessionId?: string }): Promise<{ success: boolean; error?: string }>
  sandboxStatus?(params?: {
    sessionId?: string
  }): Promise<{ state: string; workingDirectory?: string | null; platform?: string; homeDirectory?: string }>
  /** Resolve a session's sandbox working directory without initializing the sandbox. */
  sandboxResolveWorkingDir?(params: { sessionId: string }): Promise<{ workingDirectory: string | null }>
  sandboxCheckAvailability?(): Promise<{ available: boolean; reason?: string }>

  // Sandbox temp dir operations (Desktop only, for code execution)
  sandboxInitTemp?(params: { sessionId: string; workingDirectories?: string[] }): Promise<{
    success: boolean
    workingDirectory?: string
    acceptedWorkingDirectories?: string[]
    error?: string
  }>
  sandboxCopyFile?(params: {
    content: string
    targetFilename: string
    sessionId?: string
  }): Promise<{ success: boolean; sandboxPath?: string; error?: string }>
  sandboxCopyBlob?(params: {
    blobKey: string
    targetFilename: string
    sessionId?: string
  }): Promise<{ success: boolean; sandboxPath?: string; error?: string }>
  sandboxSeedBlobs?(params: {
    items: Array<{ blobKey: string; targetFilename: string }>
    sessionId?: string
  }): Promise<{
    success: boolean
    results: Array<{ targetFilename: string; success: boolean; skipped: boolean; sandboxPath?: string; error?: string }>
    error?: string
  }>
  sandboxExportFile?(params: {
    sandboxPath: string
    suggestedName?: string
  }): Promise<{ success: boolean; localPath?: string; error?: string }>
  sandboxPersistArtifact?(params: {
    sandboxPath: string
    sessionId: string
    displayName?: string
  }): Promise<{ success: boolean; artifactPath?: string; error?: string }>
  sandboxHasArtifacts?(params: { sessionId: string }): Promise<{ has: boolean }>
  sandboxRemoveArtifacts?(params: { sessionId: string }): Promise<{ success: boolean; error?: string }>
  sandboxReadFileBase64?(params: {
    filePath: string
    /** Reject files larger than this many bytes before reading them into memory. */
    maxBytes?: number
  }): Promise<{ success: boolean; base64?: string; error?: string }>
  sandboxReadFileBytes?(params: {
    filePath: string
    /** Reject files larger than this many bytes before reading them into memory. */
    maxBytes?: number
  }): Promise<{ success: boolean; bytes?: ArrayBuffer; error?: string }>
  readCommandOutputCapture?(filePath: string, toolCallId: string): Promise<string | null>
  sandboxCreateHtmlPreview?(params: { filePath: string }): Promise<{ success: boolean; url?: string; error?: string }>

  // Directory dialog (Desktop only)
  openDirectoryDialog?(): Promise<{ canceled: boolean; path?: string }>
  /** Scan local Claude/Codex memory files for import candidates (desktop only). */
  scanLocalAgentMemories?(): Promise<LocalMemoryScanResult>

  // window controls
  minimize(): Promise<void>

  maximize(): Promise<void>

  unmaximize(): Promise<void>

  closeWindow(): Promise<void>

  isMaximized(): Promise<boolean>

  onMaximizedChange(callback: (isMaximized: boolean) => void): () => void
}

/** Raw bytes in managed resource files, including their stored text or data URL encoding. */
export interface ResourceFileStorage {
  open(key: string): Promise<import('@chatbox/core/io').ClosableByteSource | null>
  create(key: string): Promise<import('@chatbox/core/io').ByteSink>
}

export interface StreamingExportResult {
  boundedMemory: boolean
  delivery?: 'share-sheet'
  pendingDownload?: {
    filename: string
    blob: Blob
  }
}

export interface Exporter {
  exportTextFile: (filename: string, content: string) => Promise<void>
  exportImageFile: (basename: string, base64: string) => Promise<void>
  exportByUrl: (filename: string, url: string) => Promise<void>
  exportStreamingFile: (
    filename: string,
    dataCallback: () => AsyncGenerator<Uint8Array, void, unknown>,
    mimeType: string,
    signal?: AbortSignal,
    requirements?: { requiresStreaming: boolean; estimatedBytes?: number }
  ) => Promise<StreamingExportResult>
}
