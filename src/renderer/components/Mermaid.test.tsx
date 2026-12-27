/**
 * @vitest-environment jsdom
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { render, screen } from '@/test-utils'

const mocks = vi.hoisted(() => ({
  renderAsync: vi.fn(),
  trackJkAutoEvent: vi.fn(),
}))

vi.mock('pele/lazy', () => ({
  renderAsync: mocks.renderAsync,
}))

vi.mock('@/analytics/jk', () => ({
  trackJkAutoEvent: mocks.trackJkAutoEvent,
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('@/packages/navigator', () => ({
  copyToClipboard: vi.fn(),
}))

vi.mock('@/packages/pic_utils', () => ({
  svgCodeToBase64: vi.fn(),
  svgToPngBase64: vi.fn(),
}))

vi.mock('@/platform', () => ({
  default: { type: 'desktop' },
}))

vi.mock('@/stores/uiStore', () => ({
  useUIStore: () => vi.fn(),
}))

vi.mock('../stores/toastActions', () => ({
  add: vi.fn(),
}))

import { JK_EVENTS, JK_PAGE_NAMES } from '@/analytics/jk-events'
import { MessageMermaid } from './Mermaid'

describe('MessageMermaid', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.renderAsync.mockReset()
    mocks.trackJkAutoEvent.mockReset()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('shows the source and error reason when rendering fails', async () => {
    const source = 'graph TD\nA --> B'
    mocks.renderAsync.mockRejectedValue(new Error('Parse error on line 2'))

    render(<MessageMermaid source={source} />)

    expect(await screen.findByText('Parse error on line 2')).toBeTruthy()
    expect(document.querySelector('code')?.textContent).toBe(source)
    expect(mocks.renderAsync).toHaveBeenCalledWith(source, expect.objectContaining({ links: false, images: false }))
    expect(mocks.trackJkAutoEvent).toHaveBeenCalledWith(JK_EVENTS.MERMAID_RENDER_FAILED, {
      pageName: JK_PAGE_NAMES.CHAT_PAGE,
      content: source,
      contentType: 'mermaid',
      props: {
        content_add_info: {
          content: 'Parse error on line 2',
        },
      },
    })
  })
})
