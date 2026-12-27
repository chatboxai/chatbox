// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import type { Message } from '@shared/types'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const { showModalMock, isDismissedMock, dismissMock, displaySettings } = vi.hoisted(() => ({
  displaySettings: {} as Record<string, boolean | undefined>,
  showModalMock: vi.fn(),
  isDismissedMock: vi.fn((_action?: string) => false),
  dismissMock: vi.fn((_action?: string) => undefined),
}))

vi.mock('@ebay/nice-modal-react', () => ({ default: { show: showModalMock } }))
vi.mock('@/components/Markdown', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }))
vi.mock('@/components/ui/tooltip', () => ({
  AppTooltip: ({ label, children }: { label: ReactNode; children: ReactNode }) => (
    <span aria-label={String(label)}>{children}</span>
  ),
}))
vi.mock('@/lib/utils', () => ({
  cn: (...classes: (string | false | null | undefined)[]) => classes.filter(Boolean).join(' '),
}))
vi.mock('@/stores/settingsStore', () => ({
  useSettingsStore: (selector: (state: Record<string, boolean | undefined>) => unknown) =>
    selector({
      enableMarkdownRendering: false,
      enableLaTeXRendering: false,
      enableMermaidRendering: false,
      ...displaySettings,
    }),
}))
vi.mock('@/utils/prompt-cache-confirm', () => ({
  isPromptCacheBreakConfirmDismissed: isDismissedMock,
  dismissPromptCacheBreakConfirm: dismissMock,
}))
vi.mock('../common/ScalableIcon', () => ({ ScalableIcon: () => null }))
vi.mock('../layout/Overlay', () => ({
  Modal: ({ opened, children }: { opened: boolean; children: ReactNode }) => (opened ? <div>{children}</div> : null),
}))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

import SummaryMessage from './SummaryMessage'

const summary: Message = {
  id: 'summary-1',
  role: 'assistant',
  isSummary: true,
  contentParts: [{ type: 'text', text: 'compacted history' }],
}

function renderSummary(props: Partial<React.ComponentProps<typeof SummaryMessage>> = {}) {
  return render(
    <MantineProvider>
      <SummaryMessage msg={summary} sessionId="session-1" isLatestSummary onDelete={vi.fn()} {...props} />
    </MantineProvider>
  )
}

function expandSummary() {
  fireEvent.click(screen.getByText('Earlier messages summarized'))
}

describe('SummaryMessage mode policy', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    for (const key of Object.keys(displaySettings)) delete displaySettings[key]
    isDismissedMock.mockReturnValue(false)
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    })
  })

  test('the summary body is a translucent glass fill in the transcript', () => {
    const view = renderSummary()
    expect(view.container.querySelector('.msg-block.chatbox-glass-fill')).not.toBeNull()
  })

  test('chat mode keeps the latest-summary edit and delete controls', () => {
    renderSummary()
    expandSummary()

    expect(screen.getByLabelText('Edit')).toBeTruthy()
    expect(screen.getByLabelText('Delete')).toBeTruthy()
  })

  test('work mode keeps the latest-summary edit and delete controls', () => {
    renderSummary({ sessionMode: 'work' })
    expandSummary()

    expect(screen.getByLabelText('Edit')).toBeTruthy()
    const deleteButton = within(screen.getByLabelText('Delete')).getByRole('button')
    expect(deleteButton).toBeTruthy()
    expect(deleteButton.getAttribute('data-color') || deleteButton.getAttribute('style') || '').toMatch(
      /error|red|chatbox-error/
    )
  })

  test('explains the cache miss when deleting a summary in a long work-mode chat', async () => {
    renderSummary({ sessionMode: 'work', shouldConfirmPromptCacheDelete: async () => true })
    expandSummary()
    fireEvent.click(within(screen.getByLabelText('Delete')).getByRole('button'))

    expect(
      await screen.findByText('Deleting this summary will restore original messages to context calculation.')
    ).toBeTruthy()
    expect(
      screen.getByText(
        "It will also invalidate the model's cached context, so the next reply may cost more and take longer."
      )
    ).toBeTruthy()
    expect(screen.getByLabelText("Don't show again")).toBeTruthy()
  })

  test('hides the cache explanation after the user dismissed future prompts', async () => {
    isDismissedMock.mockReturnValue(true)
    renderSummary({ sessionMode: 'work', shouldConfirmPromptCacheDelete: async () => true })
    expandSummary()
    fireEvent.click(within(screen.getByLabelText('Delete')).getByRole('button'))

    expect(
      await screen.findByText('Deleting this summary will restore original messages to context calculation.')
    ).toBeTruthy()
    expect(
      screen.queryByText(
        "It will also invalidate the model's cached context, so the next reply may cost more and take longer."
      )
    ).toBeNull()
    expect(screen.queryByLabelText("Don't show again")).toBeNull()
  })

  test('persists dont-show-again when deleting a cache-sensitive summary', async () => {
    renderSummary({ sessionMode: 'work', shouldConfirmPromptCacheDelete: async () => true })
    expandSummary()
    fireEvent.click(within(screen.getByLabelText('Delete')).getByRole('button'))
    fireEvent.click(await screen.findByLabelText("Don't show again"))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))

    expect(dismissMock).toHaveBeenCalledWith('delete-summary')
  })

  test('without an onDelete callback only the edit control renders', () => {
    renderSummary({ onDelete: undefined })
    expandSummary()

    expect(screen.getByLabelText('Edit')).toBeTruthy()
    expect(screen.queryByLabelText('Delete')).toBeNull()
  })

  test('reveals the summary when navigation highlights it', () => {
    renderSummary({ highlighted: true })

    expect(screen.getByText('compacted history')).toBeTruthy()
  })

  test('shows the model and token usage of the summary request like a reply', () => {
    displaySettings.showTokenUsed = true
    renderSummary({
      msg: {
        ...summary,
        aiProvider: 'openai',
        aiProviderName: 'OpenAI',
        model: 'OpenAI (gpt-4.1-mini)',
        modelId: 'gpt-4.1-mini',
        usage: { inputTokens: 1200, outputTokens: 300, totalTokens: 1500, cachedInputTokens: 800 },
        finishReason: 'stop',
      },
    })
    expandSummary()

    expect(screen.getByText('OpenAI (gpt-4.1-mini)')).toBeTruthy()
    expect(screen.getByText('· 1500 tokens')).toBeTruthy()
    expect(screen.getByText('· 800 cached')).toBeTruthy()
  })

  test('follows the model-name and token display settings', () => {
    displaySettings.showModelName = false
    displaySettings.showTokenUsed = false
    renderSummary({
      msg: {
        ...summary,
        aiProvider: 'openai',
        model: 'OpenAI (gpt-4.1-mini)',
        modelId: 'gpt-4.1-mini',
        usage: { totalTokens: 1500 },
        finishReason: 'stop',
      },
    })
    expandSummary()

    expect(screen.queryByText(/gpt-4\.1-mini/)).toBeNull()
    expect(screen.queryByText(/tokens/)).toBeNull()
  })

  test('a summary without recorded model or usage shows no details line', () => {
    displaySettings.showTokenUsed = true
    renderSummary()
    expandSummary()

    expect(screen.queryByText(/tokens/)).toBeNull()
    expect(screen.queryByText(/·/)).toBeNull()
  })
})
