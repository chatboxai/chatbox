import type { SessionService } from '@chatbox/core/application/session'
import type { Message } from '@shared/types'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  guard: vi.fn(),
  notify: vi.fn(),
  compacting: vi.fn(() => false),
  execute: vi.fn<SessionService['executeStructureCommand']>(),
}))
vi.mock('@/app/renderer-application', async () => {
  const { GenerationRuntimeStore } = await import('@chatbox/core/generation')
  return {
    rendererApplication: {
      generationRuntime: new GenerationRuntimeStore(),
      sessions: { executeStructureCommand: mocks.execute },
    },
  }
})
vi.mock('./action-guard', () => ({ guardSessionAction: mocks.guard }))
vi.mock('@/utils/session-lock-copy', () => ({ notifySessionLockBlocked: mocks.notify }))
vi.mock('@/packages/context-management/compaction-progress', () => ({ isCompactionInProgress: mocks.compacting }))
vi.mock('uuid', () => ({ v4: vi.fn(() => 'id') }))

import { rendererApplication } from '@/app/renderer-application'
import { SessionActionBlockedError } from '@chatbox/core/session/action-gates'
import { createSaveAndResendFork, deleteFork, switchFork, switchForkTo } from './forks'

const runtime = rendererApplication.generationRuntime
const replacement: Message = { id: 'edited', role: 'user', contentParts: [{ type: 'text', text: 'edited' }] }

beforeEach(() => {
  mocks.guard.mockReset().mockResolvedValue(true)
  mocks.notify.mockReset()
  mocks.compacting.mockReset().mockReturnValue(false)
  mocks.execute.mockReset()
  runtime.abort('session')
})

describe('fork row command effects', () => {
  it('discards exactly the committed branch runtimes, including nested replies', async () => {
    const removed = runtime.start('session', 'removed')
    const nested = runtime.start('session', 'nested')
    const kept = runtime.start('session', 'kept')
    mocks.execute.mockImplementation(async (_id, operation, committed) => {
      expect(operation.activeGenerationMessageIds).toEqual(['removed', 'nested', 'kept'])
      const result = { applied: true, cancelMessageIds: ['removed', 'nested'] }
      committed?.(result)
      return result
    })
    await deleteFork('session', 'pivot')
    expect(removed.abortController.signal).toMatchObject({ aborted: true, reason: 'fork-deleted' })
    expect(nested.abortController.signal.aborted).toBe(true)
    expect(kept.abortController.signal.aborted).toBe(false)
    expect(runtime.get('session', 'kept')).toBe(kept)
  })
  it('keeps runtimes alive when no row commit succeeds', async () => {
    const active = runtime.start('session', 'active')
    mocks.execute.mockRejectedValue(new Error('storage failed'))
    await expect(deleteFork('session', 'pivot')).rejects.toThrow('storage failed')
    expect(active.abortController.signal.aborted).toBe(false)
  })
  it('keeps committed cancellation after a later callback failure', async () => {
    const active = runtime.start('session', 'active')
    mocks.execute.mockImplementation(async (_id, _operation, committed) => {
      committed?.({ applied: true, cancelMessageIds: ['active'] })
      throw new Error('notification failed')
    })
    await expect(deleteFork('session', 'pivot')).rejects.toThrow('notification failed')
    expect(active.abortController.signal.aborted).toBe(true)
  })
  it('switches using stable branch identity', async () => {
    mocks.execute.mockResolvedValue({ applied: true, cancelMessageIds: [] })
    await switchForkTo('session', 'pivot', 'branch-id')
    expect(mocks.execute).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({ action: 'fork-switch', target: { branchId: 'branch-id' } }),
      undefined
    )
  })
  it('submits a switch without a storage pre-check and gates it inside the row command', async () => {
    runtime.start('session', 'streaming')
    mocks.execute.mockResolvedValue({ applied: true, cancelMessageIds: [] })
    await switchFork('session', 'pivot', 'next')
    expect(mocks.guard).not.toHaveBeenCalled()
    expect(mocks.execute).toHaveBeenCalledWith(
      'session',
      expect.objectContaining({
        action: 'fork-switch',
        target: 'next',
        guard: {
          action: 'switch-fork',
          compactionRunning: expect.any(Function),
          activeGenerationMessageIds: new Set(['streaming']),
        },
      }),
      undefined
    )
  })
  it('reads the compaction lock when the queued switch runs', async () => {
    mocks.execute.mockResolvedValue({ applied: true, cancelMessageIds: [] })
    await switchFork('session', 'pivot', 'next')
    const operation = mocks.execute.mock.calls[0][1]
    const compactionRunning = 'guard' in operation ? operation.guard?.compactionRunning : undefined
    if (typeof compactionRunning !== 'function') throw new Error('Expected a deferred compaction lock')
    expect(compactionRunning()).toBe(false)
    mocks.compacting.mockReturnValue(true)
    expect(compactionRunning()).toBe(true)
    expect(mocks.compacting).toHaveBeenLastCalledWith('session')
  })
  it('shows the lock notice when the row command refuses a switch', async () => {
    mocks.execute.mockRejectedValue(new SessionActionBlockedError('switch-fork', 'generating'))
    await switchForkTo('session', 'pivot', 'branch-id')
    expect(mocks.notify).toHaveBeenCalledWith('generating', expect.any(Function))
  })
  it('rejects a switch when persistence fails', async () => {
    mocks.execute.mockRejectedValue(new Error('storage failed'))
    await expect(switchFork('session', 'pivot', 'prev')).rejects.toThrow('storage failed')
    expect(mocks.notify).not.toHaveBeenCalled()
  })
  it('reports a committed Save & Resend after post-commit notification fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    mocks.execute.mockImplementation(async (_id, _operation, committed) => {
      committed?.({ applied: true, cancelMessageIds: [] })
      throw new Error('notification failed')
    })
    await expect(createSaveAndResendFork('session', 'original', replacement)).resolves.toBe(true)
    warn.mockRestore()
  })
  it('rejects Save & Resend when persistence fails', async () => {
    mocks.execute.mockRejectedValue(new Error('storage failed'))
    await expect(createSaveAndResendFork('session', 'original', replacement)).rejects.toThrow('storage failed')
  })
  it('reports a missing Save & Resend target without replaying another mutation', async () => {
    mocks.execute.mockResolvedValue({ applied: false, cancelMessageIds: [] })
    await expect(createSaveAndResendFork('session', 'missing', replacement)).resolves.toBe(false)
    expect(mocks.execute).toHaveBeenCalledOnce()
  })
})
