import type { ModelCallScenario } from './token-usage-recording'
import type { JSONValue, ModelMessage, PrepareStepFunction, TextStreamPart, ToolSet } from 'ai'
import type {
  MessageContentParts,
  MessageStatus,
  ProviderModelInfo,
  ProviderOptions,
  StreamTextResult,
  ToolUseScope,
} from '../types'
import type { TranscribeOptions } from './transcription'

export interface ModelInterface {
  configuredApiHost?: string
  directoryListingId?: string
  getRequestBaseURL?(): string | undefined
  name: string
  modelId: string
  /**
   * Resolved API family of this model instance. getModel() stamps it from the provider
   * type (builtin/custom providers) or the per-model remote config (ChatboxAI).
   */
  readonly apiStyle?: ProviderModelInfo['apiStyle']
  /** Opaque provider/model/endpoint/auth binding for encrypted reasoning replay. */
  reasoningReplaySource?: string
  isSupportVision(): boolean
  isSupportToolUse(scope?: ToolUseScope): boolean
  isSupportSystemMessage(): boolean
  /**
   * Context the service actually loaded the model with, when it reports one. It can be smaller than the
   * configured window and changes with whoever loaded the model, so callers use it per request and never save it.
   */
  getRuntimeContextWindow?(signal: AbortSignal): Promise<number | undefined>
  /**
   * One-shot reply. A reply the provider ends through its content filter or an error rejects with
   * `IncompleteGenerationError`; a reply cut off at the length limit resolves with `finishReason: 'length'`.
   */
  chat: (messages: ModelMessage[], options: CallChatCompletionOptions) => Promise<StreamTextResult>
  chatStream: (messages: ModelMessage[], options: ChatStreamOptions) => AsyncGenerator<ModelStreamPart>
  /** Apply model-specific normalization after a streamed response has completed. */
  normalizeCompletedResponse: (
    contentParts: MessageContentParts,
    finishReason: string | undefined
  ) => MessageContentParts
  /** Speech to text for models whose provider exposes an OpenAI-compatible transcription endpoint. */
  transcribe?: (audio: Uint8Array, options: TranscribeOptions) => Promise<string>
  paint: (
    params: {
      prompt: string
      images?: { imageUrl: string }[]
      num: number
      aspectRatio?: string
    },
    signal?: AbortSignal,
    callback?: (picBase64: string) => void | Promise<void>
  ) => Promise<string[]>
}

/** The exact provider-facing settings after model-specific normalization. */
export interface CallSettings {
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  providerOptions?: Record<string, Record<string, JSONValue>>
  system?: string
}

export interface ResolvedChatRequest {
  callSettings: CallSettings
  modelMessages: ModelMessage[]
  tools: ToolSet
  stream: boolean
}

export interface CallChatCompletionOptions<Tools extends ToolSet = ToolSet> {
  sessionId?: string
  /** Whether Agent/Work Mode capabilities are active for this request. */
  agentMode?: boolean
  signal?: AbortSignal
  onResultChange?: OnResultChange
  onStatusChange?: OnStatusChange
  tools?: Tools
  providerOptions?: ProviderOptions
  maxSteps?: number
  scenario?: ModelCallScenario
}

export interface ResultChange {
  // webBrowsing?: MessageWebBrowsing
  // reasoningContent?: string
  // toolCalls?: MessageToolCalls
  contentParts?: MessageContentParts
  tokenCount?: number // 当前消息的 token 数量
  tokensUsed?: number // 生成当前消息的 token 使用量
}

export type OnResultChangeWithCancel = (data: ResultChange & { cancel?: () => void }) => void
export type OnResultChange = (data: ResultChange) => void
export type OnStatusChange = (status: MessageStatus | null) => void

// New types for chatStream() API
export interface ChatStreamOptions {
  sessionId?: string
  /** Whether Agent/Work Mode capabilities are active for this request. */
  agentMode?: boolean
  signal?: AbortSignal
  tools?: ToolSet
  providerOptions?: ProviderOptions
  maxSteps?: number
  prepareStep?: PrepareStepFunction<ToolSet>
  /**
   * Runs after each step's preparation resolves provider-facing messages/tools
   * and before dispatch. **Fail-closed**: the hook is awaited and a rejection
   * propagates instead of starting the provider stream. A consumer that must
   * not block dispatch (request logging, telemetry) has to swallow its own
   * failures.
   */
  onRequestResolved?: (request: ResolvedChatRequest) => void | Promise<void>
  /** Sees each model request's output as it streams, before the SDK runs the tools that request calls. */
  modelOutput?: ModelOutputObserver
}

export interface ModelOutputObserver {
  /** A model request starts: a new step, or a retry of one. */
  onRequestStart(): void
  /** Reasoning or text the request streamed, or the input of a tool call it made. */
  onOutput(text: string): void
}

export type ModelStatus = MessageStatus

// ModelStreamPart extends AI SDK's TextStreamPart with custom status events
export type ModelStreamPart<T extends ToolSet = ToolSet> = TextStreamPart<T> | { type: 'status'; status: MessageStatus }
