import {
  type CompactionSummaryGenerationInfo,
  createSummaryModel,
  summaryRequestFits,
} from '@chatbox/core/application/context'
import { isExpectedGenerationError } from '@shared/models/error-classification'
import * as promptFormat from '@shared/prompts'
import type { Language, Message, ModelProvider, SessionSettings, Settings } from '@shared/types'
import { createModel } from '@/adapters'
import { languageNameMap } from '@/i18n/locales'
import { convertToModelMessages } from '@/packages/model-calls/message-utils'
import { getMessageProviderName, getModelDisplayName } from '@/packages/model-setting-utils'
import * as settingActions from '@/stores/settingActions'
import { settingsStore } from '@/stores/settingsStore'
import { reportError } from '@/utils/sentry'
import { getEffectiveContextWindow } from './context-pressure'

export interface SummaryGeneratorOptions {
  messages: Message[]
  language?: Language
  sessionSettings?: SessionSettings
  prompt?: string
}

export interface SummaryResult {
  success: boolean
  summary?: string
  error?: Error
  generationInfo?: CompactionSummaryGenerationInfo
}

function buildModelSettings(globalSettings: Settings, sessionSettings?: SessionSettings): SessionSettings & Settings {
  const remoteConfig = settingActions.getRemoteConfig()

  const fastModel = (remoteConfig as { fastModel?: { provider: string; model: string } })?.fastModel
  if (fastModel?.provider && fastModel?.model) {
    return {
      ...globalSettings,
      ...sessionSettings,
      provider: fastModel.provider as ModelProvider,
      modelId: fastModel.model,
    }
  }

  if (globalSettings.threadNamingModel?.provider && globalSettings.threadNamingModel?.model) {
    return {
      ...globalSettings,
      ...sessionSettings,
      provider: globalSettings.threadNamingModel.provider as ModelProvider,
      modelId: globalSettings.threadNamingModel.model,
    }
  }

  if (sessionSettings?.provider && sessionSettings?.modelId) {
    return {
      ...globalSettings,
      ...sessionSettings,
    }
  }

  return {
    ...globalSettings,
    ...sessionSettings,
  }
}

export interface StreamingSummaryOptions extends SummaryGeneratorOptions {
  sessionId: string
  summaryAllowanceTokens?: number
  onStreamUpdate?: (text: string) => void
  abortSignal?: AbortSignal
}

export async function generateSummaryWithStream(options: StreamingSummaryOptions): Promise<SummaryResult> {
  const { sessionId, messages, sessionSettings, onStreamUpdate } = options

  if (messages.length === 0) {
    return { success: true, summary: '' }
  }

  const globalSettings = settingsStore.getState().getSettings()
  const language = options.language ?? globalSettings.language
  const languageName = languageNameMap[language]

  let settings = buildModelSettings(globalSettings, sessionSettings)
  // Use the session model when the request does not fit the chosen summary model.
  const fits = summaryRequestFits({
    messages,
    languageName,
    prompt: options.prompt,
    contextWindow: getEffectiveContextWindow(globalSettings, settings.provider, settings.modelId),
    allowanceTokens: options.summaryAllowanceTokens,
  })
  if (!fits && sessionSettings?.provider && sessionSettings.modelId) {
    settings = { ...globalSettings, ...sessionSettings }
  }

  try {
    const { model, providerOptions, maxOutputTokens } = await createSummaryModel(
      settings,
      createModel,
      options.summaryAllowanceTokens
    )

    const promptMessages = promptFormat.summarizeConversation(messages, languageName, options.prompt, maxOutputTokens)
    const coreMessages = await convertToModelMessages(promptMessages, { modelSupportVision: model.isSupportVision() })

    const result = await model.chat(coreMessages, {
      sessionId,
      signal: options.abortSignal,
      providerOptions,
      onResultChange: (data) => {
        if (data.contentParts && onStreamUpdate) {
          const newText = data.contentParts
            .filter((c) => c.type === 'text')
            .map((c) => c.text)
            .join('')
          onStreamUpdate(newText)
        }
      },
    })

    const summary =
      result.contentParts
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('') ?? ''

    const cleanedSummary = summary.replace(/<think>.*?<\/think>/gs, '').trim()

    return {
      success: true,
      summary: cleanedSummary,
      generationInfo: {
        aiProvider: settings.provider,
        aiProviderName: getMessageProviderName(settings, globalSettings),
        model: await getModelDisplayName(settings, globalSettings, 'chat'),
        modelId: settings.modelId,
        usage: result.usage,
        finishReason: result.finishReason,
      },
    }
  } catch (e: unknown) {
    if (!isExpectedGenerationError(e)) {
      reportError(e, {
        domain: 'ai-generation',
        operation: 'generate_summary_stream',
      })
    }

    return {
      success: false,
      error: e instanceof Error ? e : new Error(String(e)),
    }
  }
}
