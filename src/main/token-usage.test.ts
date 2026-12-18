import { describe, expect, it, vi } from 'vitest'
import type { TokenUsageEvent } from '../shared/models/token-usage-recording'

vi.mock('electron', () => ({ app: {}, BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: vi.fn() } }))
vi.mock('./model-call-telemetry', () => ({ writeFileAtomic: vi.fn() }))

const { MAX_PENDING_TOKEN_USAGE_EVENTS, PendingTokenUsage } = await import('./token-usage')

const event: TokenUsageEvent = {
  providerId: 'openai',
  modelId: 'gpt-5.1',
  callType: 'kb_ocr',
  usage: { inputTokens: 100, outputTokens: 20 },
}

function createPending(stored: unknown = null) {
  let saved: unknown = stored
  let nextId = 0
  const notify = vi.fn()
  const save = vi.fn(async (events: TokenUsageEvent[]) => {
    saved = structuredClone(events)
  })
  const pending = new PendingTokenUsage({
    load: async () => saved,
    save,
    notify,
    now: () => 1_000,
    createId: () => `id-${++nextId}`,
  })
  return { pending, notify, save, saved: () => saved }
}

describe('PendingTokenUsage', () => {
  it('stamps, saves and announces each main-process request, and keeps it until it is acknowledged', async () => {
    const { pending, notify, saved } = createPending()
    pending.record(event)
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    const queued = { ...event, time: 1_000, id: 'id-1' }
    expect(saved()).toEqual([queued])
    expect(await pending.drain()).toEqual([queued])
    expect(await pending.drain()).toEqual([queued])
    expect(saved()).toEqual([queued])
    await pending.acknowledge(['id-1'])
    expect(saved()).toEqual([])
    expect(await pending.drain()).toEqual([])
  })

  it('removes only the acknowledged requests', async () => {
    const { pending, notify } = createPending()
    pending.record(event)
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    const delivered = await pending.drain()
    pending.record(event)
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2))
    await pending.acknowledge(delivered.map((queued) => queued.id ?? ''))
    expect((await pending.drain()).map((queued) => queued.id)).toEqual(['id-2'])
  })

  it('keeps acknowledged requests when removing them from disk fails, so a later request cannot overwrite them', async () => {
    const { pending, notify, save, saved } = createPending()
    pending.record(event)
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1))
    save.mockRejectedValueOnce(new Error('disk full'))
    await expect(pending.acknowledge(['id-1'])).rejects.toThrow('disk full')
    expect((await pending.drain()).map((queued) => queued.id)).toEqual(['id-1'])
    pending.record(event)
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(2))
    expect((saved() as TokenUsageEvent[]).map((queued) => queued.id)).toEqual(['id-1', 'id-2'])
  })

  it('delivers requests saved before a restart and ignores malformed entries', async () => {
    const { pending } = createPending([{ ...event, time: 5, id: 'stored' }, { providerId: 'x' }, 'bad'])
    expect(await pending.drain()).toEqual([{ ...event, time: 5, id: 'stored' }])
  })

  it('keeps only the newest requests when the renderer stays away', async () => {
    const stored = Array.from({ length: MAX_PENDING_TOKEN_USAGE_EVENTS }, (_, index) => ({
      ...event,
      time: index,
      id: `stored-${index}`,
    }))
    const { pending, notify } = createPending(stored)
    pending.record(event)
    await vi.waitFor(() => expect(notify).toHaveBeenCalled())
    const drained = await pending.drain()
    expect(drained).toHaveLength(MAX_PENDING_TOKEN_USAGE_EVENTS)
    expect(drained[0].time).toBe(1)
    expect(drained.at(-1)?.time).toBe(1_000)
  })
})
