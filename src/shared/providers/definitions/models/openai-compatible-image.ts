import { createOpenAI } from '@ai-sdk/openai'
import type { ImageModel } from 'ai'
import { getOpenAIImageSizeForRatio } from '../image-models'

export function getOpenAIImageGenerationOptions(
  modelId: string,
  aspectRatio?: string
): { size?: `${number}x${number}` } {
  if (!aspectRatio || aspectRatio === 'auto') return {}
  const size = getOpenAIImageSizeForRatio(modelId, aspectRatio)
  return size ? { size } : {}
}

export function compatibleImageApiHeaders(apiHost: string): Record<string, string> | undefined {
  if (apiHost.includes('openrouter.ai')) {
    return {
      'HTTP-Referer': 'https://chatboxai.app',
      'X-Title': 'Chatbox AI',
    }
  }
  if (apiHost.includes('aihubmix.com')) {
    return {
      'APP-Code': 'VAFU9221',
    }
  }
  return undefined
}

/** Older and compatible image models need explicit base64 output on multipart edits. */
export function createOpenAIImageFetch(fetch: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
  return (url, init) => {
    if (url.toString().includes('/images/edits') && init?.body instanceof FormData) {
      const model = init.body.get('model')
      const modelName = typeof model === 'string' ? model.split('/').at(-1) : undefined
      if (modelName && !/^(gpt-image-|chatgpt-image-)/i.test(modelName) && !init.body.has('response_format')) {
        init.body.set('response_format', 'b64_json')
      }
    }
    return fetch(url, init)
  }
}

export function createOpenAICompatibleImageModel(options: {
  apiKey: string
  apiHost: string
  modelId: string
  fetch?: typeof globalThis.fetch
  headers?: Record<string, string>
}): ImageModel {
  const provider = createOpenAI({
    apiKey: options.apiKey,
    baseURL: options.apiHost,
    fetch: createOpenAIImageFetch(options.fetch),
    headers: options.headers ?? compatibleImageApiHeaders(options.apiHost),
  })
  return provider.image(options.modelId)
}
