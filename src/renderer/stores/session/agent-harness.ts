import { createMemoryToolContext, type MemoryToolContext } from '@chatbox/core/application/memory'
import type { SessionContextBeforeTarget, SessionHeader } from '@chatbox/core/ports'
import { buildAgentPersonaPrompt, buildMemoriesSection } from '@shared/agent-persona/prompt'
import { buildContext, flattenToolCallPartsToText, selectMessagesBeforeTarget } from '@shared/context'
import type { AttachmentPolicy } from '@shared/context/attachments'
import type { AttachmentResolver } from '@shared/context/types'
import { ChatboxAIAPIError, OCRError } from '@shared/models/errors'
import { shouldUseNativeResponsesWebSearch } from '@shared/models/native-web-search-tool'
import type { ChatStreamOptions, ModelInterface } from '@shared/models/types'
import { extractStreamErrorMessage } from '@shared/models/utils/stream-error-message'
import { toSandboxSeedAttachment } from '@shared/sandbox/attachment-path'
import type { SandboxProvider } from '@shared/sandbox-provider'
import { supportsToolResultImages } from '@shared/tools/view-image'
import type {
  AgentModeLockReason,
  AgentModeValue,
  CompactionPoint,
  Config,
  KnowledgeBase,
  Message,
  MessageContentParts,
  MessageFile,
  SessionPromptContextSnapshot,
  SessionSettings,
  Settings,
} from '@shared/types'
import type { ModelDependencies } from '@shared/types/adapters'
import { combineMemoryStateTokens } from '@shared/types/agent-persona'
import { sequenceMessages } from '@shared/utils/message'
import {
  resolveReasoningReplayPolicy,
  shouldDisableClaudeThinkingForUnsignedResume,
} from '@shared/utils/reasoning-control'
import {
  formatTimestampWithZone,
  insertTimeGapReminders,
  SYSTEM_REMINDER_PROMPT_INSTRUCTION,
} from '@shared/utils/system-reminder'
import type { ToolSet } from 'ai'
import { t } from 'i18next'
import { getLogger } from '@/lib/utils'
import {
  hasAcceptedCallbackBackgroundTask,
  hasAcceptedCallbackBackgroundTaskResult,
} from '@/packages/chatbox-cli/background-task-result'
import {
  buildModelSystemPrompt,
  convertToModelMessages,
  injectModelSystemPrompt,
} from '@/packages/model-calls/message-utils'
import {
  buildGlobalAgentsMdInstructions,
  buildSessionAgentsMdInstructions,
} from '@/packages/model-calls/workspace-instructions'
import { getOS } from '@/packages/navigator'
import platform from '@/platform'
import { createSandboxProvider } from '@/sandbox'
import { resolveContextSandbox } from '@/sandbox/context'
import { getCopilotMemorySelection } from '@/stores/copilotStore'

import { SESSION_ATTACHMENT_RAG_LOG_PREFIX } from '../../../shared/session-attachment-rag/logging'
import { createAttachmentResolver } from './attachment-resolver'
import { applyLegacyToolFallback } from './legacy-tool-fallback'
import { getOCRModel, ocrImagesInMessages } from './ocr-helper'
import { resolveSessionPromptContextSnapshot } from './prompt-context-snapshot'
import { buildToolsForSession } from './tools-builder'

const log = getLogger('agent-generation-harness')

const GLOBAL_RESPONSE_LANGUAGE_INSTRUCTION = `
## Response Language
Unless the user requests otherwise, all visible assistant text must be in the same language as the user's latest message.
`

export interface AgentGenerationSideEffects {
  lockAgentMode?: (reason: Exclude<AgentModeLockReason, null>) => void
  persistOcrResult?: (messageId: string, storageKey: string, text: string) => Promise<void>
  /** Persist freshly captured prompt context into the session settings. */
  persistSessionPromptContextSnapshot?: (snapshot: SessionPromptContextSnapshot) => void
}

export interface PrepareAgentGenerationHarnessOptions {
  session: SessionHeader
  settings: SessionSettings
  globalSettings: Settings
  configs: Config
  messages: Message[]
  targetMsgIx: number
  fileResourceKeys?: readonly string[]
  history?: SessionContextBeforeTarget
  model: ModelInterface
  dependencies: ModelDependencies
  knowledgeBase?: Pick<KnowledgeBase, 'id' | 'name'>
  webBrowsing: boolean
  agentModeValue: AgentModeValue
  agentModeLocked: boolean
  agentModeSupported: boolean
  signal: AbortSignal
  providerOptions?: SessionSettings['providerOptions']
  /**
   * Points of the conversation being generated (thread-level when the target
   * message lives in an archived thread).
   */
  compactionPoints?: CompactionPoint[]
  preserveLastPromptMessageToolCalls?: boolean
  attachmentResolver?: AttachmentResolver
  sideEffects?: AgentGenerationSideEffects
  sandboxProviderFactory?: () => SandboxProvider | null
  isPro?: () => boolean
}

export interface PreparedAgentGenerationHarness {
  memoryToolContext: MemoryToolContext
  promptMsgs: Message[]
  coreMessages: Awaited<ReturnType<typeof convertToModelMessages>>
  tools: ToolSet
  chatOptions: ChatStreamOptions
  infoParts: MessageContentParts
  fallbackToolCallPart: MessageContentParts[number] | undefined
  systemPrompt: string | undefined
  attachmentPolicy: AttachmentPolicy
  sandboxProvider: SandboxProvider | null
  debug: {
    effectiveAgentMode: 'on' | 'off'
    canExecuteCode: boolean
    toolNames: string[]
    instructions: string
  }
}

export function computeEffectiveAgentMode(agentModeValue: AgentModeValue, agentModeSupported: boolean): 'on' | 'off' {
  if (!agentModeSupported || agentModeValue === 'off') return 'off'
  return agentModeValue === 'on' ? 'on' : 'off'
}

export async function refreshSessionAttachmentStatuses(messages: Message[]): Promise<Message[]> {
  if (!platform.isDesktopLike) {
    return messages
  }

  const ids = Array.from(
    new Set(
      messages.flatMap((message) =>
        [...(message.files ?? []), ...(message.compactedFiles ?? [])]
          .filter((file) => file.sessionAttachmentId)
          .map((file) => file.sessionAttachmentId as number)
      )
    )
  )

  if (ids.length === 0) {
    return messages
  }

  const controller = platform.getSessionAttachmentRagController()
  const attachments = await controller.getAttachments(ids)
  log.debug(
    `${SESSION_ATTACHMENT_RAG_LOG_PREFIX} Refreshed attachment statuses: count=${attachments.length}, statuses=${attachments
      .map((attachment) => `${attachment.id}:${attachment.indexStatus ?? attachment.status}`)
      .join(',')}`
  )
  const availabilityMap = new Map(attachments.map((attachment) => [attachment.id, attachment.availability]))
  const indexStatusMap = new Map(attachments.map((attachment) => [attachment.id, attachment.indexStatus]))
  const chunkCountMap = new Map(attachments.map((attachment) => [attachment.id, attachment.chunkCount]))
  const totalChunksMap = new Map(attachments.map((attachment) => [attachment.id, attachment.totalChunks]))
  const embeddedChunksMap = new Map(attachments.map((attachment) => [attachment.id, attachment.embeddedChunks]))
  const indexingStageMap = new Map(attachments.map((attachment) => [attachment.id, attachment.indexingStage]))

  const refresh = (file: MessageFile): MessageFile => {
    if (!file.sessionAttachmentId) {
      return file
    }
    return {
      ...file,
      sessionAttachmentAvailability:
        availabilityMap.get(file.sessionAttachmentId) ?? file.sessionAttachmentAvailability,
      sessionAttachmentIndexStatus: indexStatusMap.get(file.sessionAttachmentId) ?? file.sessionAttachmentIndexStatus,
      sessionAttachmentStatus: indexStatusMap.get(file.sessionAttachmentId) ?? file.sessionAttachmentStatus,
      sessionAttachmentChunkCount: chunkCountMap.get(file.sessionAttachmentId) ?? file.sessionAttachmentChunkCount,
      sessionAttachmentTotalChunks: totalChunksMap.get(file.sessionAttachmentId) ?? file.sessionAttachmentTotalChunks,
      sessionAttachmentEmbeddedChunks:
        embeddedChunksMap.get(file.sessionAttachmentId) ?? file.sessionAttachmentEmbeddedChunks,
      sessionAttachmentIndexingStage:
        indexingStageMap.get(file.sessionAttachmentId) ?? file.sessionAttachmentIndexingStage,
    }
  }

  // A summary references covered retrieval files with the same live index state.
  return messages.map((message) =>
    message.files?.length || message.compactedFiles?.length
      ? {
          ...message,
          ...(message.files ? { files: message.files.map(refresh) } : {}),
          ...(message.compactedFiles ? { compactedFiles: message.compactedFiles.map(refresh) } : {}),
        }
      : message
  )
}

export async function prepareAgentGenerationHarness(
  options: PrepareAgentGenerationHarnessOptions
): Promise<PreparedAgentGenerationHarness> {
  const {
    session,
    settings,
    globalSettings,
    configs,
    messages,
    targetMsgIx,
    history,
    model,
    dependencies,
    knowledgeBase,
    webBrowsing,
    agentModeValue,
    agentModeLocked,
    agentModeSupported,
    signal,
    providerOptions,
    compactionPoints,
    preserveLastPromptMessageToolCalls = false,
    attachmentResolver = createAttachmentResolver(),
    sideEffects,
    sandboxProviderFactory = createSandboxProvider,
    isPro = () => true,
  } = options

  const allMessages = messages.slice(0, targetMsgIx)
  const resumedMessage = preserveLastPromptMessageToolCalls ? messages[targetMsgIx - 1] : undefined
  const resumedMessageWaitsForCallback =
    Boolean(resumedMessage) && hasAcceptedCallbackBackgroundTaskResult(resumedMessage?.contentParts ?? [])

  if (agentModeSupported && agentModeValue === 'on' && !agentModeLocked) {
    sideEffects?.lockAgentMode?.('message_sent')
  }

  const effectiveAgentMode = computeEffectiveAgentMode(agentModeValue, agentModeSupported)

  // Memory scope: a session created from a copilot with its own memory enabled
  // reads and writes that copilot's list, and global memories stay out of the
  // session entirely; otherwise the global switch decides. When the effective
  // switch is off, stored memories are neither injected nor maintained in
  // either mode (Soul/identity are unaffected).
  const memorySelection = await getCopilotMemorySelection(session.copilotId)
  const memoryScope = memorySelection.scope
  const memoryEnabled = memoryScope.type === 'copilot' || globalSettings.memoryEnabled !== false
  const memoryStateToken = combineMemoryStateTokens(
    memorySelection.memoryStateToken,
    memoryScope.type === 'global' ? globalSettings.memoryStateToken : ''
  )
  const promptContextSnapshot = await resolveSessionPromptContextSnapshot({
    effectiveAgentMode,
    memoryEnabled,
    memoryStateToken,
    memoryScope,
    settings,
    messages,
    targetMsgIx,
    history,
    persist: sideEffects?.persistSessionPromptContextSnapshot,
    copilotId: session.copilotId,
  })

  const { sandboxProvider, canExecuteCode } = await resolveContextSandbox({
    enabled: effectiveAgentMode !== 'off',
    model,
    settings,
    createProvider: sandboxProviderFactory,
    isPro,
  })

  const messagesForPrompt = await refreshSessionAttachmentStatuses(
    selectMessagesBeforeTarget(messages, targetMsgIx, preserveLastPromptMessageToolCalls)
  )
  const attachmentPolicy = {
    modelSupportToolUseForFile: model.isSupportToolUse('read-file'),
    sandboxMode: canExecuteCode,
  }
  let promptMsgs = await buildContext(messagesForPrompt, {
    attachmentResolver,
    compactionPoints,
    ...attachmentPolicy,
    maxContextMessageCount: settings.maxContextMessageCount,
    language: globalSettings.language,
  })

  // Agent mode owns its identity header: session-level system messages are
  // dropped from the transcript. A Copilot's prompt is frozen into the snapshot
  // and spliced into the Soul section instead.
  if (effectiveAgentMode === 'on') {
    promptMsgs = promptMsgs.filter((message) => message.role !== 'system')
  }

  const infoParts: MessageContentParts = []

  if (
    !model.isSupportVision() &&
    promptMsgs.some((message) => message.contentParts.some((part) => part.type === 'image' && !part.ocrResult))
  ) {
    const ocrResult = getOCRModel(globalSettings, configs, dependencies)
    if (!ocrResult) {
      throw ChatboxAIAPIError.fromCodeName('model_not_support_image_2', 'model_not_support_image_2')
    }
    try {
      await ocrImagesInMessages(promptMsgs, ocrResult.model, session.id, sideEffects?.persistOcrResult)
    } catch (err) {
      throw new OCRError(ocrResult.providerName, err instanceof Error ? err : new Error(extractStreamErrorMessage(err)))
    }
    infoParts.push({
      type: 'info',
      text: t('Current model {{modelName}} does not support image input, using OCR to process images', {
        modelName: model.modelId,
      }),
    })
  }

  // When native server-side Responses search will be attached, do not run the
  // legacy prompt-engineering fallback (which requires a configured client-side
  // search engine and only fires for models without client `tool_use`).
  const nativeResponsesSearch = shouldUseNativeResponsesWebSearch(
    model.apiStyle,
    webBrowsing,
    globalSettings.extension?.webSearch?.nativeResponsesSearch !== false
  )
  const { promptMsgs: updatedMsgs, fallbackToolCallPart } = await applyLegacyToolFallback({
    sessionId: session.id,
    model,
    promptMsgs,
    knowledgeBase,
    webBrowsing: nativeResponsesSearch ? false : webBrowsing,
    signal,
  })
  promptMsgs = updatedMsgs

  const codeExecutionOption =
    canExecuteCode && sandboxProvider
      ? {
          sessionId: session.id,
          provider: sandboxProvider,
          files:
            history?.sandboxSeedAttachments ??
            allMessages.flatMap((message) => message.files?.map(toSandboxSeedAttachment) || []),
        }
      : undefined

  const {
    tools,
    instructions: toolInstructions,
    prepareStepMessages,
  } = await buildToolsForSession(model, {
    sessionId: session.id,
    webBrowsing,
    knowledgeBase,
    messages: promptMsgs,
    fileMessages: messagesForPrompt,
    fileResourceKeys: options.fileResourceKeys,
    agentMode: effectiveAgentMode,
    sessionSettings: settings,
    codeExecution: codeExecutionOption,
    commandExecution:
      effectiveAgentMode === 'on' && sandboxProvider
        ? { sessionId: session.id, provider: canExecuteCode ? sandboxProvider : undefined }
        : undefined,
    agentToolContractVersion: promptContextSnapshot?.agentToolContractVersion ?? 1,
    onAgentModeActivated: () => {
      sideEffects?.lockAgentMode?.('load_skill')
    },
    workspaceInstructionsOverride: promptContextSnapshot?.workspaceInstructions,
    globalSettings,
    memoryScope,
  })
  const hasTools = Object.keys(tools).length > 0
  // A request that declares no tools must not carry tool wire blocks: providers
  // such as Anthropic reject tool-call/tool-result content when the request has
  // no `tools` definition. Fold the whole tool history (any cleanup mode, any
  // round) into bounded plain text instead of dropping it.
  if (!hasTools) {
    promptMsgs = flattenToolCallPartsToText(promptMsgs)
  }
  let instructions = hasTools ? `${GLOBAL_RESPONSE_LANGUAGE_INSTRUCTION}${toolInstructions}` : toolInstructions

  // Chat mode gets memories (no Soul/identity) from the same frozen snapshot,
  // appended to the regular instruction path so the session system prompt stays
  // authoritative. Tool guidance follows whether the memory tools were actually
  // registered for this model.
  if (
    effectiveAgentMode !== 'on' &&
    memoryEnabled &&
    promptContextSnapshot &&
    promptContextSnapshot.memories.length > 0
  ) {
    const memoryToolsAvailable = 'save_memory' in tools
    instructions = `${buildMemoriesSection(promptContextSnapshot.memories, { includeToolGuidance: memoryToolsAvailable })}${instructions}`
  }

  // AGENTS.md layers (Kimi Code-style): the global setting is explicit and
  // applies to every conversation; the session workspace layer auto-loads an
  // AGENTS.md from the mobile session workspace when one exists. Both are
  // best-effort and never block generation.
  instructions += buildGlobalAgentsMdInstructions(globalSettings.extension?.agentsMd)
  if (platform.readSessionWorkspaceAgentsMd) {
    const sessionAgentsMd = await platform.readSessionWorkspaceAgentsMd(session.id).catch(() => null)
    if (sessionAgentsMd) {
      instructions += buildSessionAgentsMdInstructions(sessionAgentsMd)
    }
  }

  // Conversation-start anchor shared by the frozen system-prompt line and the
  // time-gap reminder walk below: snapshot capture when one exists, otherwise
  // the first surface message.
  const conversationStartedAt =
    promptContextSnapshot?.capturedAt ?? (history ? history.firstMessageTimestamp : messages[0]?.timestamp)

  // The "Inject default metadata" setting covers the runtime block (model name,
  // conversation start time, `<system-reminder>` contract) and the time-gap
  // reminders. Session prompts, persona and tool instructions are always sent.
  const injectDefaultMetadata = globalSettings.injectDefaultMetadata !== false

  let injectedMessages: Message[]
  let systemPrompt: string
  if (effectiveAgentMode === 'on' && promptContextSnapshot) {
    // Agent mode assembles its own system prompt, ordered by stability for prefix
    // caching: fixed identity → frozen Soul/memories → tool instructions → runtime
    // metadata. The timestamp is the snapshot's capture time (not now) so the
    // system prompt never drifts mid-session.
    const personaPrompt = buildAgentPersonaPrompt({
      soul: promptContextSnapshot.soul,
      copilotPersona: promptContextSnapshot.copilotPersona,
      memories: memoryEnabled ? promptContextSnapshot.memories : [],
      platformType: platform.type,
      os: getOS(),
    })
    const runtimeMetadata = injectDefaultMetadata
      ? `\n## Runtime\nCurrent model: ${model.modelId}\nSession context captured: ${formatTimestampWithZone(promptContextSnapshot.capturedAt, promptContextSnapshot.capturedUtcOffsetMinutes)}\n${SYSTEM_REMINDER_PROMPT_INSTRUCTION}`
      : ''
    const systemText = `${personaPrompt}\n${instructions}${runtimeMetadata}`
    systemPrompt = systemText
    injectedMessages = [
      {
        id: `agent-system-prompt-${promptContextSnapshot.capturedAt}`,
        role: model.isSupportSystemMessage() ? 'system' : 'user',
        timestamp: promptContextSnapshot.capturedAt,
        contentParts: [{ type: 'text', text: systemText }],
      },
      ...promptMsgs,
    ]
  } else if (!injectDefaultMetadata) {
    systemPrompt = instructions.trim() ? `Additional info for this conversation: ${instructions}` : ''
    injectedMessages = systemPrompt
      ? injectModelSystemPrompt(model.modelId, promptMsgs, instructions, 'system', systemPrompt)
      : promptMsgs
  } else {
    // Chat mode mirrors the agent-mode ordering above: the session's own
    // system prompt keeps the byte-0 position, instructions follow, and the
    // volatile model/date metadata sits last with a date frozen at the
    // conversation start (snapshot capture when one exists, otherwise the
    // first surface message) — a day rollover must not rewrite the prefix.
    systemPrompt = buildModelSystemPrompt(model.modelId, instructions, {
      conversationStartedAt,
      // Frozen with the snapshot so a device timezone change never rewrites the
      // prefix; snapshot-less sessions derive it from the anchor instant.
      conversationStartUtcOffsetMinutes: promptContextSnapshot?.capturedUtcOffsetMinutes,
    })
    // Always target the system slot: models without system-message support get
    // the whole message coerced to `user` below, and `sequenceMessages` merges
    // it with the first user turn — instructions still precede the request.
    // Injecting into the first user message directly would append them AFTER
    // the user's own text (appended-metadata ordering) and flip precedence.
    injectedMessages = injectModelSystemPrompt(model.modelId, promptMsgs, instructions, 'system', systemPrompt)
  }

  // Time reminders ride ephemeral `<system-reminder>`s injected at conversation
  // gaps (≥30 min of silence before a user message) instead of on every request.
  // Each is derived from persisted message timestamps, so rebuilds reproduce the
  // same bytes at the same position — cache-stable — while never being persisted
  // themselves. A live trailing reminder covers regenerate/stale-resume, where
  // the wall clock moved past everything in context without a new user message.
  // `sequenceMessages` merges each into its user turn's tail, or leaves the
  // trailing one as its own user turn after a resumed tool history (both
  // provider-safe shapes).
  if (injectDefaultMetadata) {
    injectedMessages = insertTimeGapReminders(injectedMessages, { anchorTimestamp: conversationStartedAt })
  }

  if (!model.isSupportSystemMessage()) {
    injectedMessages = injectedMessages.map((message) => ({
      ...message,
      role: message.role === 'system' ? 'user' : message.role,
    }))
  }

  injectedMessages = sequenceMessages(injectedMessages)

  const reasoningReplay = resolveReasoningReplayPolicy(
    settings.provider,
    { modelId: model.modelId, apiStyle: model.apiStyle },
    model.reasoningReplaySource
  )
  // Anchored on the last surface message, before synthetic trailing time
  // reminders: only a request that resumes an assistant tool exchange is
  // subject to the Anthropic turn-start rule. When the resumed turn cannot
  // open with signed thinking, this request degrades to thinking-off and must
  // then carry no thinking blocks at all — replay is dropped alongside.
  const disableClaudeThinkingForResume = shouldDisableClaudeThinkingForUnsignedResume(
    promptMsgs.at(-1),
    // Keyed on the route, not on "signed replay is on": OpenAI Responses also
    // replays signed metadata but has no turn-start rule, and degrading it here
    // would drop the encrypted reasoning items this request exists to replay.
    reasoningReplay.replayNamespaces.includes('anthropic'),
    model.modelId
  )
  const coreMessages = await convertToModelMessages(injectedMessages, {
    modelSupportVision: model.isSupportVision(),
    ...reasoningReplay,
    preserveReasoning: disableClaudeThinkingForResume ? false : reasoningReplay.preserveReasoning,
    // getModel() stamps apiStyle from the provider type (builtin/custom Gemini providers)
    // or the per-model remote config (ChatboxAI google-routed models), so it is the single
    // signal for "this request speaks the Gemini function-call protocol".
    ensureGoogleFunctionCallSignatures: model.apiStyle === 'google',
    // Re-inline stored view_image results as images on history resends for protocols
    // that accept media in tool results.
    supportToolResultImages: supportsToolResultImages(model.apiStyle),
  })

  const chatOptions: ChatStreamOptions = {
    sessionId: session.id,
    agentMode: effectiveAgentMode === 'on',
    signal,
    providerOptions: disableClaudeThinkingForResume
      ? {
          ...providerOptions,
          claude: {
            ...providerOptions?.claude,
            thinking: { type: 'disabled' },
          },
        }
      : providerOptions,
  }

  if (Object.keys(tools).length > 0) {
    chatOptions.tools = tools as ToolSet
  }

  const allToolNames = Object.keys(tools)
  if (allToolNames.includes('chatbox_cli')) {
    chatOptions.prepareStep = ({ steps }) => {
      return {
        activeTools:
          resumedMessageWaitsForCallback || hasAcceptedCallbackBackgroundTask(steps)
            ? allToolNames.filter((toolName) => toolName !== 'chatbox_cli')
            : allToolNames,
      }
    }
  }

  // Protocols without tool-result media support get view_image results injected as
  // follow-up user messages with real image parts. Compose with any existing prepareStep.
  if (prepareStepMessages) {
    const basePrepareStep = chatOptions.prepareStep
    chatOptions.prepareStep = async (prepareOptions) => {
      const base = await basePrepareStep?.(prepareOptions)
      const stepMessages = await prepareStepMessages(prepareOptions.messages)
      return stepMessages === prepareOptions.messages ? base : { ...base, messages: stepMessages }
    }
  }

  return {
    promptMsgs,
    memoryToolContext: createMemoryToolContext(memoryScope, memoryEnabled),
    coreMessages,
    tools,
    chatOptions,
    infoParts,
    fallbackToolCallPart,
    systemPrompt,
    attachmentPolicy,
    sandboxProvider,
    debug: {
      effectiveAgentMode,
      canExecuteCode,
      toolNames: Object.keys(tools),
      instructions,
    },
  }
}
