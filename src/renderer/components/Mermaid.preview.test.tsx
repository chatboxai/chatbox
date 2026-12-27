/**
 * @vitest-environment jsdom
 */

import { beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, waitFor } from '@/test-utils'

const mocks = vi.hoisted(() => ({
  renderAsync: vi.fn(),
  svgToPngBase64: vi.fn(),
  setPictureShow: vi.fn(),
  toastAdd: vi.fn(),
}))

vi.mock('pele/lazy', () => ({ renderAsync: mocks.renderAsync }))
vi.mock('@/analytics/jk', () => ({ trackJkAutoEvent: vi.fn() }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/packages/navigator', () => ({ copyToClipboard: vi.fn() }))
vi.mock('@/packages/pic_utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/packages/pic_utils')>()),
  svgToPngBase64: mocks.svgToPngBase64,
}))
vi.mock('@/platform', () => ({ default: { type: 'desktop' } }))
vi.mock('@/stores/uiStore', () => ({
  useUIStore: (selector: (state: { setPictureShow: typeof mocks.setPictureShow }) => unknown) =>
    selector({ setPictureShow: mocks.setPictureShow }),
}))
vi.mock('../stores/toastActions', () => ({ add: mocks.toastAdd }))

import { MessageMermaid } from './Mermaid'

async function renderDiagram(width: number, height: number) {
  mocks.renderAsync.mockResolvedValue({
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"></svg>`,
    width,
    height,
  })
  const { container } = render(<MessageMermaid source="flowchart LR" />)
  await waitFor(() => expect(container.querySelector('svg')).not.toBeNull())
  return container.querySelector('svg') as SVGSVGElement
}

describe('Mermaid diagram preview', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.renderAsync.mockReset()
    mocks.svgToPngBase64.mockReset().mockResolvedValue('data:image/png;base64,AAAA')
    mocks.setPictureShow.mockReset()
    mocks.toastAdd.mockReset()
  })

  test('opens a wide diagram as a PNG', async () => {
    fireEvent.click(await renderDiagram(33_088, 82))

    await waitFor(() => expect(mocks.setPictureShow).toHaveBeenCalledTimes(1))
    expect(mocks.setPictureShow.mock.calls[0][0].picture).toEqual({ url: 'data:image/png;base64,AAAA' })
    expect(mocks.setPictureShow.mock.calls[0][0].notice).toBeUndefined()
    expect(mocks.toastAdd).not.toHaveBeenCalled()
  })

  test('tells the user when the preview cannot be created', async () => {
    mocks.svgToPngBase64.mockRejectedValue(new Error('SVG is too large to rasterize (65535x162)'))

    fireEvent.click(await renderDiagram(33_088, 82))

    await waitFor(() =>
      expect(mocks.toastAdd).toHaveBeenCalledWith('Unable to open the diagram preview. The diagram may be too large.')
    )
    expect(mocks.setPictureShow).not.toHaveBeenCalled()
  })

  test('warns in the preview when the diagram is reduced below half size', async () => {
    fireEvent.click(await renderDiagram(275_968, 82))

    await waitFor(() => expect(mocks.setPictureShow).toHaveBeenCalledTimes(1))
    expect(mocks.setPictureShow.mock.calls[0][0].notice).toBe(
      'This diagram is too large to show at full size. Text may be hard to read in the preview and the saved image.'
    )
  })

  test('keeps a wide diagram at least 48px tall inside a horizontal scroll area', async () => {
    const svg = await renderDiagram(33_088, 82)
    const content = svg.parentElement as HTMLElement

    expect(Number.parseFloat(content.style.minWidth)).toBeCloseTo((33_088 * 48) / 82, 1)
    expect(content.parentElement?.className).toContain('overflow-x-auto')
  })

  test('keeps fitting an ordinary diagram to the message width', async () => {
    const svg = await renderDiagram(2_700, 270)
    const content = svg.parentElement as HTMLElement

    expect(Number.parseFloat(content.style.minWidth || '0')).toBeLessThanOrEqual(480)
  })
})
