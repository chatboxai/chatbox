/**
 * Ollama replays assistant thinking from `reasoning`, while the SDK emits `reasoning_content`.
 * Ollama releases that predate `reasoning_effort: none` reject it, so such a request is sent
 * again without it.
 */
export function createOllamaReasoningFetch(fetchFunction: typeof globalThis.fetch): typeof globalThis.fetch {
  return async (input, init) => {
    if (typeof init?.body !== 'string') return fetchFunction(input, init)
    let body: { messages?: unknown[]; reasoning_effort?: unknown }
    try {
      body = JSON.parse(init.body)
    } catch {
      return fetchFunction(input, init)
    }
    if (!body || !Array.isArray(body.messages)) return fetchFunction(input, init)
    let changed = false
    body.messages = body.messages.map((message: unknown) => {
      if (!message || typeof message !== 'object') return message
      const value = message as Record<string, unknown>
      if (value.role !== 'assistant' || typeof value.reasoning_content !== 'string') return message
      const { reasoning_content, ...rest } = value
      changed = true
      return { ...rest, reasoning: rest.reasoning ?? reasoning_content }
    })
    const request = changed ? { ...init, body: JSON.stringify(body) } : init
    const response = await fetchFunction(input, request)
    if (response.status !== 400 || body.reasoning_effort !== 'none') return response
    const { reasoning_effort: _reasoningEffort, ...rest } = body
    return fetchFunction(input, { ...init, body: JSON.stringify(rest) })
  }
}
