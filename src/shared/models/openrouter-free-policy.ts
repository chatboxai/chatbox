/**
 * Free-only policy for the independent desktop fork.
 * Limit the initial release to OpenRouter text chat. Optional server-side
 * plugins and paid generation endpoints must not be used by this adapter.
 */
export function isFreeOpenRouterModelId(model: unknown): model is string {
  return typeof model === 'string' && (model === 'openrouter/free' || model.endsWith(':free'))
}

interface CatalogEntry {
  id: string
  pricing?: { prompt?: string; completion?: string; request?: string }
  architecture?: { output_modalities?: string[] }
}

function explicitlyZero(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '' && Number(value) === 0
}

export function isFreeOpenRouterCatalogEntry(item: CatalogEntry): boolean {
  return (
    isFreeOpenRouterModelId(item.id) &&
    explicitlyZero(item.pricing?.prompt) &&
    explicitlyZero(item.pricing?.completion) &&
    (item.pricing?.request === undefined || explicitlyZero(item.pricing.request)) &&
    item.architecture?.output_modalities?.includes('text') === true &&
    !item.id.startsWith('scaledown/toolcall')
  )
}

export function createFreeOnlyOpenRouterFetch(
  upstream: typeof globalThis.fetch = globalThis.fetch
): typeof globalThis.fetch {
  return async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    if (url.origin !== 'https://openrouter.ai' || url.pathname !== '/api/v1/chat/completions') {
      throw new Error('Free-only mode: only OpenRouter chat completions are supported.')
    }
    if (typeof init?.body !== 'string') {
      throw new Error('Free-only mode: request body could not be verified.')
    }
    const body = JSON.parse(init.body)
    if (!isFreeOpenRouterModelId(body?.model)) {
      throw new Error('Free-only mode: paid OpenRouter models are blocked.')
    }
    if (body.models !== undefined && (!Array.isArray(body.models) || !body.models.every(isFreeOpenRouterModelId))) {
      throw new Error('Free-only mode: paid or invalid fallback models are blocked.')
    }
    if (
      (body.plugins !== undefined && (!Array.isArray(body.plugins) || body.plugins.length > 0)) ||
      body.web_search_options !== undefined ||
      (body.tools !== undefined && (!Array.isArray(body.tools) || body.tools.some((tool: { type?: string }) => tool.type !== 'function')))
    ) {
      throw new Error('Free-only mode: server-side plugins and hosted tools are disabled.')
    }
    const provider = body.provider && typeof body.provider === 'object' && !Array.isArray(body.provider)
      ? body.provider
      : {}
    body.provider = { ...provider, max_price: { prompt: 0, completion: 0, image: 0, request: 0 } }
    return upstream(input, { ...init, body: JSON.stringify(body), redirect: 'error' })
  }
}
