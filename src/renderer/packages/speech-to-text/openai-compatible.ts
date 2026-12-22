export interface OpenAICompatibleTranscriptionConfig {
  baseUrl: string
  model: string
  apiKey?: string
}

type FetchLike = typeof fetch

function getTranscriptionUrl(baseUrl: string): string {
  const value = baseUrl.trim()
  const invalid = 'Use an HTTP or HTTPS Base URL without credentials, query parameters or fragments'
  if (!/^https?:\/\//i.test(value) || /[?#]/.test(value) || !URL.canParse(value)) {
    throw new Error(invalid)
  }
  const url = new URL(value)
  if (url.username || url.password) throw new Error(invalid)
  const normalized = url.href.replace(/\/+$/, '').replace(/\/v1$/, '')
  return `${normalized}/v1/audio/transcriptions`
}

export async function transcribeOpenAICompatibleAudio(
  config: OpenAICompatibleTranscriptionConfig,
  file: File,
  request: FetchLike = fetch
): Promise<string> {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('model', config.model.trim())

  const apiKey = config.apiKey?.trim()
  const response = await request(getTranscriptionUrl(config.baseUrl), {
    method: 'POST',
    redirect: 'error',
    credentials: 'omit',
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    body: formData,
  })
  const payload = await response.json().catch((error: unknown) => {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
    if (response.ok) {
      throw new Error('The transcription service returned invalid JSON')
    }
    return undefined
  })

  if (!response.ok) {
    const message = [payload?.error?.message, payload?.detail].find(
      (value): value is string => typeof value === 'string' && Boolean(value.trim())
    )
    throw new Error(`Audio transcription failed (HTTP ${response.status})${message ? `: ${message}` : ''}`)
  }
  if (typeof payload?.text !== 'string' || !payload.text.trim()) {
    throw new Error('The transcription service returned no text')
  }

  return payload.text
}
