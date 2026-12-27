// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('react-i18next', () => ({
  Trans: () => null,
  useTranslation: () => ({
    t: (key: string, options?: { count?: number }) =>
      options?.count === undefined ? key : key.replace('{{count}}', String(options.count)),
  }),
}))
vi.mock('@/packages/remote', () => ({ buildChatboxUrl: (path: string) => path }))
vi.mock('@/packages/tools', () => ({ getToolName: (toolName: string) => `Tool(${toolName})` }))
vi.mock('@/stores/atoms', () => ({}))
vi.mock('@/stores/settingActions', () => ({}))
vi.mock('../common/Link', () => ({ default: () => null }))
vi.mock('./RetryingIndicator', () => ({ RetryingIndicator: () => null }))

import { PreparingToolCallStatus } from './MessageLoading'

Object.defineProperty(window, 'matchMedia', {
  configurable: true,
  value: vi.fn((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => false),
  })),
})

function renderStatus(status: Parameters<typeof PreparingToolCallStatus>[0]['status']) {
  return render(
    <MantineProvider>
      <PreparingToolCallStatus status={status} />
    </MantineProvider>
  )
}

describe('PreparingToolCallStatus', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  test('labels command tools as writing the command', () => {
    renderStatus({ type: 'preparing_tool_call', toolName: 'run_command' })
    expect(screen.getByText('Writing command')).toBeTruthy()
  })

  test('keeps the tool name for other tools', () => {
    renderStatus({ type: 'preparing_tool_call', toolName: 'write_file' })
    expect(screen.getByText('Preparing Tool(write_file)')).toBeTruthy()
  })

  test('shows progress and elapsed time once preparation passes the step threshold', () => {
    renderStatus({
      type: 'preparing_tool_call',
      toolName: 'run_command',
      startedAt: 10_000,
      progress: { kind: 'lines', value: 42 },
    })
    expect(screen.getByText('Writing command · 42 lines')).toBeTruthy()

    act(() => {
      vi.advanceTimersByTime(3_000)
    })
    expect(screen.getByText('Writing command · 42 lines · 3.0s')).toBeTruthy()
  })
})
