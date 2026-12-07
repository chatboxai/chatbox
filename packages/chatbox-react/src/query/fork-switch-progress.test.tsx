// @vitest-environment jsdom
import type { MessageRow } from '@chatbox/core/session/session-tree'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ForkSwitchProgress, firstSwitchingRowIndex, useForkSwitchView } from './fork-switch-progress'

type Row = Pick<MessageRow, 'messageId' | 'fork'>

function deferred() {
  let resolve!: () => void
  let reject!: (error: Error) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function rows(position: number): Row[] {
  return [
    { messageId: 'system' },
    {
      messageId: 'user',
      fork: { pivotId: 'user', branchPointId: 'user', selectedBranchId: `b${position}`, count: 4, position },
    },
    { messageId: 'answer' },
    { messageId: 'follow-up' },
  ]
}

describe('ForkSwitchProgress', () => {
  it('shows the target of every queued click and settles to the committed position', async () => {
    const progress = new ForkSwitchProgress()
    const first = deferred()
    const second = deferred()
    const switching = [
      progress.run('s', 'user', { position: 3, count: 4 }, 'next', () => first.promise),
      progress.run('s', 'user', { position: 3, count: 4 }, 'next', () => second.promise),
    ]
    expect(progress.targetPositions('s').get('user')).toBe(1)
    first.resolve()
    await switching[0]
    expect(progress.targetPositions('s').get('user')).toBe(1)
    second.resolve()
    await switching[1]
    expect(progress.targetPositions('s').size).toBe(0)
  })

  it('wraps a previous click and takes a chosen branch position directly', async () => {
    const progress = new ForkSwitchProgress()
    const pending = deferred()
    const previous = progress.run('s', 'user', { position: 0, count: 4 }, 'prev', () => pending.promise)
    expect(progress.targetPositions('s').get('user')).toBe(3)
    const chosen = progress.run('s', 'user', { position: 0, count: 4 }, { position: 1 }, () => Promise.resolve())
    expect(progress.targetPositions('s').get('user')).toBe(1)
    await chosen
    pending.resolve()
    await previous
    expect(progress.targetPositions('s').size).toBe(0)
  })

  it('drops the target when the switch fails', async () => {
    const progress = new ForkSwitchProgress()
    const pending = deferred()
    const switching = progress.run('s', 'user', { position: 0, count: 4 }, 'next', () => pending.promise)
    pending.reject(new Error('blocked'))
    await expect(switching).rejects.toThrow('blocked')
    expect(progress.targetPositions('s').size).toBe(0)
  })
})

describe('useForkSwitchView', () => {
  it('marks a fork as switching until its shown branch and the branch read both settle', async () => {
    const progress = new ForkSwitchProgress()
    const pending = deferred()
    const { result, rerender } = renderHook(
      ({ shown, reading }: { shown: number; reading: boolean }) =>
        useForkSwitchView(progress, 's', rows(shown), reading),
      { initialProps: { shown: 0, reading: false } }
    )
    expect(result.current.switchingPivotIds.size).toBe(0)

    let switching!: Promise<void>
    act(() => {
      switching = progress.run('s', 'user', { position: 0, count: 4 }, 'next', () => pending.promise)
    })
    expect(result.current.targets.get('user')).toBe(1)
    expect([...result.current.switchingPivotIds]).toEqual(['user'])

    rerender({ shown: 1, reading: true })
    expect([...result.current.switchingPivotIds]).toEqual(['user'])
    await act(async () => {
      pending.resolve()
      await switching
    })
    expect([...result.current.switchingPivotIds]).toEqual(['user'])

    rerender({ shown: 1, reading: false })
    expect(result.current.switchingPivotIds.size).toBe(0)
  })

  it('ends the switch in the projection that shows the selected branch', async () => {
    const progress = new ForkSwitchProgress()
    const pending = deferred()
    const { result, rerender } = renderHook(
      ({ shown }: { shown: number }) => useForkSwitchView(progress, 's', rows(shown), false),
      { initialProps: { shown: 0 } }
    )
    let switching!: Promise<void>
    act(() => {
      switching = progress.run('s', 'user', { position: 0, count: 4 }, 'next', () => pending.promise)
    })
    rerender({ shown: 1 })
    expect(result.current.targets.get('user')).toBe(1)
    expect(result.current.switchingPivotIds.size).toBe(0)
    await act(async () => {
      pending.resolve()
      await switching
    })
  })
})

describe('firstSwitchingRowIndex', () => {
  it('starts after the branch point and leaves the shared prefix alone', () => {
    expect(firstSwitchingRowIndex(rows(0), new Set(['user']))).toBe(2)
    expect(firstSwitchingRowIndex(rows(0), new Set())).toBeNull()
    expect(firstSwitchingRowIndex(rows(0), new Set(['missing']))).toBeNull()
  })
})
