import { MemoryService } from '@chatbox/core/application/memory'
import { InMemoryKeyValueStorage } from '@chatbox/core/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ show: vi.fn() }))
vi.mock('@ebay/nice-modal-react', () => ({ default: { show: mocks.show } }))
vi.mock('i18next', () => ({
  t: (key: string, values?: Record<string, string>) =>
    values ? key.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values[name] ?? '') : key,
}))

vi.mock('@/stores/agentPersonaStore', () => ({ listCopilotMemories: vi.fn(async () => []) }))

import { confirmRemoveFeaturedCopilot } from './copilotActions'

const copilot = { id: 'featured-1', name: 'Paper polisher' }
const noMemories = { listCopilotMemories: async () => [] }

beforeEach(() => mocks.show.mockReset())

describe('confirmRemoveFeaturedCopilot', () => {
  it('removes the My Copilots copy only after the user confirms', async () => {
    const store = { remove: vi.fn() }
    mocks.show.mockResolvedValueOnce(false)
    await expect(confirmRemoveFeaturedCopilot(copilot, store, noMemories)).resolves.toBe(false)
    expect(store.remove).not.toHaveBeenCalled()

    mocks.show.mockResolvedValueOnce(true)
    await expect(confirmRemoveFeaturedCopilot(copilot, store, noMemories)).resolves.toBe(true)
    expect(store.remove).toHaveBeenCalledExactlyOnceWith('featured-1')
  })

  it('warns that edits go with the copy, and mentions memories only when some are stored', async () => {
    mocks.show.mockResolvedValue(false)
    const memory = new MemoryService({ storage: new InMemoryKeyValueStorage() })
    await confirmRemoveFeaturedCopilot(copilot, { remove: vi.fn() }, memory)
    const [withoutMemory] = mocks.show.mock.calls.map(([, props]) => props)
    expect(withoutMemory).toMatchObject({
      title: 'Remove Paper polisher from My Copilots?',
      danger: true,
      confirmText: 'Remove',
      cancelText: 'Cancel',
    })
    expect(withoutMemory.message).toContain('along with any changes you made to it')
    expect(withoutMemory.message).not.toContain('memories')
  })

  it('still warns about memories kept after memory was turned off', async () => {
    mocks.show.mockResolvedValue(false)
    const memory = new MemoryService({ storage: new InMemoryKeyValueStorage() })
    await memory.enableCopilotMemory({ id: copilot.id, name: copilot.name })
    await expect(memory.addCopilotMemory(copilot.id, 'Prefers British spelling')).resolves.toMatchObject({ ok: true })
    await memory.disableCopilotMemory(copilot.id)
    expect(await memory.listCopilotMemories(copilot.id)).toHaveLength(1)

    await confirmRemoveFeaturedCopilot(copilot, { remove: vi.fn() }, memory)
    expect(mocks.show.mock.calls[0][1].message).toContain("This copilot's memories will be deleted too.")
  })

  it('mentions memories when they cannot be read, since removal deletes them regardless', async () => {
    mocks.show.mockResolvedValue(false)
    const unreadable = { listCopilotMemories: () => Promise.reject(new Error('storage unavailable')) }
    await confirmRemoveFeaturedCopilot(copilot, { remove: vi.fn() }, unreadable)
    expect(mocks.show.mock.calls[0][1].message).toContain("This copilot's memories will be deleted too.")
  })
})
