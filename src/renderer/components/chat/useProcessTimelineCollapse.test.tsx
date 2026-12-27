// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react'
import { describe, expect, test } from 'vitest'
import { useProcessTimelineCollapse } from './useProcessTimelineCollapse'

describe('useProcessTimelineCollapse', () => {
  test('starts collapsed in Work Mode and expanded in Chat Mode', () => {
    const workMode = renderHook(() => useProcessTimelineCollapse('work', false))
    const chatMode = renderHook(
      ({ generating }: { generating: boolean }) => useProcessTimelineCollapse('chat', generating),
      { initialProps: { generating: false } }
    )

    expect(workMode.result.current[0]).toBe(true)
    expect(chatMode.result.current[0]).toBe(false)

    chatMode.rerender({ generating: true })
    chatMode.rerender({ generating: false })
    expect(chatMode.result.current[0]).toBe(false)
  })

  test('preserves a manual expansion until the Work Mode reply runs again', () => {
    const { result, rerender } = renderHook(
      ({ generating }: { generating: boolean }) => useProcessTimelineCollapse('work', generating),
      { initialProps: { generating: false } }
    )

    act(() => result.current[1](false))
    rerender({ generating: false })
    expect(result.current[0]).toBe(false)

    rerender({ generating: true })
    expect(result.current[0]).toBe(true)

    rerender({ generating: false })
    expect(result.current[0]).toBe(true)
  })
})

for (const mode of ['chat', 'work'] as const) {
  test(`remembers manual collapse and expansion after ${mode} message remounts`, () => {
    const key = `remount-${mode}`
    const first = renderHook(() => useProcessTimelineCollapse(mode, false, key))
    act(() => first.result.current[1](true))
    first.unmount()
    const second = renderHook(() => useProcessTimelineCollapse(mode, false, key))
    expect(second.result.current[0]).toBe(true)
    act(() => second.result.current[1](false))
    second.unmount()
    const third = renderHook(() => useProcessTimelineCollapse(mode, false, key))
    expect(third.result.current[0]).toBe(false)
  })
}

test('keeps messages independent when the mounted identity changes', () => {
  const hook = renderHook(({ key }) => useProcessTimelineCollapse('chat', false, key), {
    initialProps: { key: 'identity-a' },
  })
  act(() => hook.result.current[1](true))
  hook.rerender({ key: 'identity-b' })
  expect(hook.result.current[0]).toBe(false)
  hook.rerender({ key: 'identity-a' })
  expect(hook.result.current[0]).toBe(true)
})

test('resets a remembered Work Mode expansion when generation restarts', () => {
  const first = renderHook(() => useProcessTimelineCollapse('work', false, 'regenerate'))
  act(() => first.result.current[1](false))
  first.unmount()
  const second = renderHook(({ generating }) => useProcessTimelineCollapse('work', generating, 'regenerate'), {
    initialProps: { generating: false },
  })
  expect(second.result.current[0]).toBe(false)
  second.rerender({ generating: true })
  expect(second.result.current[0]).toBe(true)
  second.rerender({ generating: false })
  expect(second.result.current[0]).toBe(true)
})
