import { ModelProviderEnum } from '@shared/types'

/** Local model services whose models Chatbox links to through their existing providers. */
export type LocalServiceProviderId = ModelProviderEnum.Ollama | ModelProviderEnum.LMStudio

export interface LocalServiceDefinition {
  providerId: LocalServiceProviderId
  name: string
  /** Address the service listens on when started with its defaults; also the auto-discovery target. */
  defaultApiHost: string
  docsUrl: string
  /** Terminal command that adds a model back to the service. */
  addModelCommand: (modelId: string) => string
}

export const LOCAL_SERVICES: readonly LocalServiceDefinition[] = [
  {
    providerId: ModelProviderEnum.Ollama,
    name: 'Ollama',
    defaultApiHost: 'http://127.0.0.1:11434',
    docsUrl: 'https://docs.ollama.com',
    addModelCommand: (modelId) => `ollama pull ${modelId}`,
  },
  {
    providerId: ModelProviderEnum.LMStudio,
    name: 'LM Studio',
    defaultApiHost: 'http://127.0.0.1:1234',
    docsUrl: 'https://lmstudio.ai/docs',
    addModelCommand: (modelId) => `lms get ${modelId}`,
  },
]

export function getLocalService(providerId: string): LocalServiceDefinition | undefined {
  return LOCAL_SERVICES.find((service) => service.providerId === providerId)
}

export type ServiceLocation = 'local' | 'remote' | 'unknown'

const LOOPBACK_HOSTNAMES = new Set(['localhost', '::1', '[::1]', '0.0.0.0'])

/** Whether a service address points at this device, another machine, or can't be determined. */
export function getServiceLocation(apiHost: string | undefined): ServiceLocation {
  const host = apiHost?.trim()
  if (!host) return 'unknown'
  let hostname: string
  try {
    hostname = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(host) ? host : `http://${host}`).hostname.toLowerCase()
  } catch {
    return 'unknown'
  }
  if (!hostname) return 'unknown'
  if (LOOPBACK_HOSTNAMES.has(hostname) || /^127(\.\d{1,3}){3}$/.test(hostname)) return 'local'
  return 'remote'
}

/** The service's base address without the OpenAI-compatible `/v1` suffix or trailing slashes. */
export function getServiceBaseUrl(apiHost: string): string {
  let base = apiHost.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(base)) base = `http://${base}`
  base = base.replace(/\/+$/, '')
  base = base.replace(/\/v1$/i, '')
  return base.replace(/\/+$/, '')
}

/** Short address shown next to a service, e.g. `127.0.0.1:11434`. */
export function formatServiceAddress(apiHost: string): string {
  return getServiceBaseUrl(apiHost).replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
}
