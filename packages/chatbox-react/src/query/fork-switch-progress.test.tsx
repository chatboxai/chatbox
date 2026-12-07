// @vitest-environment jsdom
import type { MessageRow } from '@chatbox/core/session/session-tree'
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import {
  BranchSwitchRows,
  ForkSwitchProgress,
  firstSwitchingRowIndex,
  useForkSwitchTarget,
  useIsBranchSwitching,
} from './fork-switch-progress'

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

describe('BranchSwitchRows', () => {
  function watch(store: BranchSwitchRows, messageId: string) {
    return renderHook(() => useIsBranchSwitching(store, messageId))
  }

  it('marks the rows after the branch point until the shown branch and the branch read both settle', async () => {
    const progress = new ForkSwitchProgress()
    const pending = deferred()
    const store = new BranchSwitchRows(progress, 's')
    store.update(rows(0), false)
    const answer = watch(store, 'answer')
    const question = watch(store, 'user')
    expect(answer.result.current).toBe(false)

    let switching!: Promise<void>
    act(() => {
      switching = progress.run('s', 'user', { position: 0, count: 4 }, 'next', () => pending.promise)
    })
    expect(answer.result.current).toBe(true)
    expect(question.result.current).toBe(false)

    act(() => store.update(rows(1), true))
    expect(answer.result.current).toBe(true)
    await act(async () => {
      pending.resolve()
      await switching
    })
    expect(answer.result.current).toBe(true)

    act(() => store.update(rows(1), false))
    expect(answer.result.current).toBe(false)
  })

  it('ends the switch in the projection that shows the selected branch', async () => {
    const progress = new ForkSwitchProgress()
    const pending = deferred()
    const store = new BranchSwitchRows(progress, 's')
    store.update(rows(0), false)
    const answer = watch(store, 'answer')
    let switching!: Promise<void>
    act(() => {
      switching = progress.run('s', 'user', { position: 0, count: 4 }, 'next', () => pending.promise)
    })
    act(() => store.update(rows(1), false))
    expect(progress.targetPositions('s').get('user')).toBe(1)
    expect(answer.result.current).toBe(false)
    await act(async () => {
      pending.resolve()
      await switching
    })
  })

  it('notifies only the rows whose switching state changes', () => {
    const progress = new ForkSwitchProgress()
    const store = new BranchSwitchRows(progress, 's')
    store.update(rows(0), false)
    let renders = 0
    renderHook(() => {
      renders++
      return useIsBranchSwitching(store, 'system')
    })
    const before = renders
    act(() => {
      void progress.run('s', 'user', { position: 0, count: 4 }, 'next', () => new Promise<void>(() => {}))
    })
    expect(renders).toBe(before)
  })

  it('follows the counter target for one fork', () => {
    const progress = new ForkSwitchProgress()
    const { result } = renderHook(() => useForkSwitchTarget(progress, 's', 'user'))
    expect(result.current).toBeUndefined()
    act(() => {
      void progress.run('s', 'user', { position: 0, count: 4 }, 'prev', () => new Promise<void>(() => {}))
    })
    expect(result.current).toBe(3)
  })
})

describe('firstSwitchingRowIndex', () => {
  it('starts after the branch point and leaves the shared prefix alone', () => {
    expect(firstSwitchingRowIndex(rows(0), new Set(['user']))).toBe(2)
    expect(firstSwitchingRowIndex(rows(0), new Set())).toBeNull()
    expect(firstSwitchingRowIndex(rows(0), new Set(['missing']))).toBeNull()
  })
})
