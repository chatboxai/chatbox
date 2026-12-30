import type { GoogleLanguageModelOptions, GoogleProvider } from '@ai-sdk/google'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import { generateText } from 'ai'
import AbstractAISDKModel, { type CallSettings } from '../../../models/abstract-ai-sdk'
import { ApiError } from '../../../models/errors'
import { rethrowImageAPIError } from '../../../models/image-api-error'
import type { CallChatCompletionOptions } from '../../../models/types'
import type { ProviderModelInfo } from '../../../types'
import type { ModelDependencies } from '../../../types/adapters'
import { normalizeGoogleThinkingConfig } from '../../../utils/google-thinking'
import { buildGeminiImageConfig } from '../gemini-types'
import { isGeminiImageModel } from '../image-models'

export interface GeminiModelOptions {
  model: ProviderModelInfo
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  stream?: boolean
}

export abstract class GeminiModel<TOptions extends GeminiModelOptions> extends AbstractAISDKModel {
  constructor(
    public options: TOptions,
    dependencies: ModelDependencies
  ) {
    super(options, dependencies)
    this.injectDefaultMetadata = false
  }

  protected abstract getProvider(options?: CallChatCompletionOptions): GoogleProvider

  isSupportSystemMessage() {
    return ![
      'gemini-2.0-flash-exp',
      'gemini-2.0-flash-thinking-exp',
      'gemini-2.0-flash-exp-image-generation',
      'gemini-2.5-flash-image-preview',
    ].includes(this.options.model.modelId)
  }

  protected getChatModel(options: CallChatCompletionOptions): LanguageModelV4 {
    const provider = this.getProvider(options)

    return provider.chat(this.options.model.modelId)
  }

  protected getCallSettings(options: CallChatCompletionOptions): CallSettings {
    const isModelSupportThinking = this.isSupportReasoning()
    let providerParams: GoogleLanguageModelOptions = {
      safetySettings: [
        { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
        { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
        { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
        { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
      ],
    }
    const { thinkingConfig, ...googleOptions } = options.providerOptions?.google || {}
    if (isModelSupportThinking && thinkingConfig) {
      const normalizedThinkingConfig = normalizeGoogleThinkingConfig(this.options.model.modelId, thinkingConfig)
      providerParams = {
        ...providerParams,
        ...googleOptions,
        ...(normalizedThinkingConfig ? { thinkingConfig: normalizedThinkingConfig } : {}),
      }
    }

    const settings: CallSettings = {
      temperature: this.options.temperature,
      topP: this.options.topP,
      maxOutputTokens: this.options.maxOutputTokens,
      providerOptions: {
        google: {
          ...providerParams,
        } satisfies GoogleLanguageModelOptions,
      },
    }
    if (isGeminiImageModel(this.options.model.modelId)) {
      settings.providerOptions = {
        google: {
          ...providerParams,
          responseModalities: ['TEXT', 'IMAGE'],
        } satisfies GoogleLanguageModelOptions,
      }
    }
    return settings
  }

  public async paint(
    params: {
      prompt: string
      images?: { imageUrl: string }[]
      num: number
      aspectRatio?: string
    },
    signal?: AbortSignal,
    callback?: (picBase64: string) => void | Promise<void>
  ): Promise<string[]> {
    if (this.options.model.type !== 'image' && !isGeminiImageModel(this.options.model.modelId)) {
      throw new ApiError(
        `Gemini model ${this.options.model.modelId} does not support image ${params.images?.length ? 'editing' : 'generation'}. Choose an image-output model.`
      )
    }

    const provider = this.getProvider()
    const model = provider.chat(this.options.model.modelId)

    const results: string[] = []
    for (let i = 0; i < params.num; i++) {
      const providerOptions: GoogleLanguageModelOptions = {
        responseModalities: ['TEXT', 'IMAGE'],
      }
      const imageConfig = buildGeminiImageConfig(params.aspectRatio)
      if (imageConfig) {
        providerOptions.imageConfig = imageConfig
      }

      const result = await generateText({
        model,
        messages: [
          {
            role: 'user',
            content: [
              ...(params.images ?? []).map((image) => ({
                type: 'file' as const,
                mediaType: 'image',
                data: /^https?:\/\//.test(image.imageUrl) ? new URL(image.imageUrl) : image.imageUrl,
              })),
              { type: 'text' as const, text: params.prompt },
            ],
          },
        ],
        abortSignal: signal,
        providerOptions: {
          google: providerOptions,
        },
        // Image generation is billable; network-error retries could double-charge.
        maxRetries: 0,
      }).catch((error: unknown) =>
        rethrowImageAPIError(error, this.options.model.modelId, 'the Gemini API', !!params.images?.length)
      )

      const before = results.length
      for (const file of result.files) {
        if (file.mediaType?.startsWith('image/') && file.base64) {
          const dataUrl = `data:${file.mediaType};base64,${file.base64}`
          results.push(dataUrl)
          await callback?.(dataUrl)
        }
      }
      if (results.length === before) {
        throw new ApiError(
          `Gemini model ${this.options.model.modelId} returned no image. Choose an image-output model; image input support alone does not enable image generation or editing.`
        )
      }
    }
    return results
  }

  protected async fetchModels(
    request: Parameters<ModelDependencies['request']['apiRequest']>[0]
  ): Promise<ProviderModelInfo[]> {
    type Response = {
      models: {
        name: string
        version: string
        displayName: string
        description: string
        inputTokenLimit: number
        outputTokenLimit: number
        supportedGenerationMethods: string[]
        temperature: number
        topP: number
        topK: number
      }[]
    }
    const res = await this.dependencies.request.apiRequest(request)
    const json: Response = await res.json()
    if (!json.models) {
      throw new ApiError(JSON.stringify(json))
    }
    return json.models
      .filter((m) => m.name.includes('gemini'))
      .flatMap((m) => {
        const type = geminiModelType(m.supportedGenerationMethods)
        if (!type) return []
        return [
          {
            modelId: m.name.replace('models/', ''),
            nickname: m.displayName,
            type,
            contextWindow: m.inputTokenLimit,
            maxOutput: m.outputTokenLimit,
          },
        ]
      })
      .sort((a, b) => a.modelId.localeCompare(b.modelId))
  }
}

/** Gemini embedding models only support embedContent; the knowledge base finds them by their embedding type. */
function geminiModelType(methods: string[]): 'chat' | 'embedding' | undefined {
  if (methods.some((method) => method.includes('generate'))) return 'chat'
  if (methods.includes('embedContent')) return 'embedding'
  return undefined
}
