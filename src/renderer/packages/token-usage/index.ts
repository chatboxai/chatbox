import type { TokenUsageEvent } from '@shared/models/token-usage-recording'
import { getProviderDisplayName } from '@shared/providers'
import { receiveTokenUsage, type TokenUsageDevice, TokenUsageStore } from '@shared/token-usage/store'
import { getBrowser, getOS } from '@/packages/navigator'
import platform from '@/platform'
import { settingsStore } from '@/stores/settingsStore'

function getDeviceLabel(): string {
  const os = getOS()
  const osLabel = os === 'Mac' ? 'macOS' : os === 'Unknown' ? '' : os
  if (platform.type === 'web') {
    const browser = getBrowser()
    return [browser && browser !== 'Unknown' ? browser : 'Web', osLabel].filter(Boolean).join(' · ')
  }
  return osLabel || platform.type
}

let devicePromise: Promise<TokenUsageDevice> | null = null

function getDevice(): Promise<TokenUsageDevice> {
  devicePromise ??= platform
    .getConfig()
    .then((config) => ({ id: config.uuid, label: getDeviceLabel() }))
    .catch((error) => {
      devicePromise = null
      throw error
    })
  return devicePromise
}

export function getCurrentTokenUsageDeviceId(): Promise<string> {
  return getDevice().then((device) => device.id)
}

const TOKEN_USAGE_LOCK = 'chatbox.token-usage'

async function runExclusive<T>(task: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return await task()
  return await navigator.locks.request(TOKEN_USAGE_LOCK, task)
}

export const tokenUsageStore = new TokenUsageStore({
  get: (key) => platform.getStoreValue(key),
  set: (key, value) => platform.setStoreValue(key, value),
  exclusive: runExclusive,
  getDevice,
  getProviderName: (providerId) =>
    getProviderDisplayName(providerId, settingsStore.getState().customProviders) || undefined,
})

const MAIN_PROCESS_TOKEN_USAGE_DRAIN = 'token-usage:drain'
const MAIN_PROCESS_TOKEN_USAGE_ACKNOWLEDGE = 'token-usage:acknowledge'

export function initMainProcessTokenUsage(): void {
  const ipc = typeof window === 'undefined' ? undefined : window.electronAPI
  if (platform.type !== 'desktop' || !ipc?.onTokenUsageRecorded) return
  const source = {
    drain: (): Promise<TokenUsageEvent[]> => ipc.invoke(MAIN_PROCESS_TOKEN_USAGE_DRAIN),
    acknowledge: async (ids: string[]) => {
      await ipc.invoke(MAIN_PROCESS_TOKEN_USAGE_ACKNOWLEDGE, ids)
    },
  }
  const receive = () =>
    receiveTokenUsage(tokenUsageStore, source).catch((error) =>
      console.warn('Failed to receive main-process token usage', error)
    )
  ipc.onTokenUsageRecorded(() => void receive())
  void receive()
}
