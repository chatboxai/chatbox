/**
 * @vitest-environment jsdom
 */

import type { ComponentProps, ReactNode } from 'react'
import type { TransformWrapper as TransformWrapperType } from 'react-zoom-pan-pinch'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { fireEvent, render, screen } from '@/test-utils'

const mocks = vi.hoisted(() => ({ transformProps: vi.fn() }))

vi.mock('react-zoom-pan-pinch', () => ({
  TransformWrapper: (props: ComponentProps<typeof TransformWrapperType>) => {
    mocks.transformProps(props)
    return <div>{props.children as ReactNode}</div>
  },
  TransformComponent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/hooks/useBlob', () => ({ useBlob: () => ({ data: undefined }), useFetchBlob: () => vi.fn() }))
vi.mock('@/platform', () => ({ default: { exporter: {} } }))

import { uiStore } from '@/stores/uiStore'
import PictureDialog from './PictureDialog'

function loadImage(naturalWidth: number, naturalHeight: number) {
  const { container } = render(<PictureDialog />)
  const image = container.querySelector('img') as HTMLImageElement
  Object.defineProperties(image, {
    naturalWidth: { value: naturalWidth },
    naturalHeight: { value: naturalHeight },
  })
  fireEvent.load(image)
  return {
    style: (container.querySelector('img') as HTMLImageElement).style,
    zoom: mocks.transformProps.mock.lastCall?.[0] as ComponentProps<typeof TransformWrapperType>,
  }
}

describe('PictureDialog', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 1000)
    vi.stubGlobal('innerHeight', 800)
    mocks.transformProps.mockReset()
    uiStore.setState({ pictureShow: { picture: { url: 'data:image/png;base64,AAAA' } } })
  })

  afterEach(() => {
    uiStore.setState({ pictureShow: null })
    vi.unstubAllGlobals()
  })

  test('fits an ordinary image to the window with the default zoom range', () => {
    const { style, zoom } = loadImage(1800, 1200)

    expect(style.width).toBe('')
    expect(zoom).toMatchObject({ centerOnInit: true, minScale: 0.1, maxScale: 8 })
  })

  test('opens a wide strip at its left edge in a readable size and can zoom out to all of it', () => {
    const { style, zoom } = loadImage(65_535, 162)

    const width = (65_535 * 48) / 162
    expect(Number.parseFloat(style.width)).toBeCloseTo(width, 1)
    expect(Number.parseFloat(style.height)).toBeCloseTo(48, 1)
    expect(zoom).toMatchObject({
      centerOnInit: false,
      initialPositionX: expect.closeTo(50, 3),
      initialPositionY: 376,
      maxScale: 8,
    })
    expect((zoom.minScale ?? 1) * width).toBeCloseTo(900, 1)
  })

  test('opens a tall strip at its top edge', () => {
    const { style, zoom } = loadImage(162, 65_535)

    expect(Number.parseFloat(style.width)).toBeCloseTo(48, 1)
    expect(zoom).toMatchObject({ centerOnInit: false, initialPositionX: 476, initialPositionY: expect.closeTo(40, 3) })
  })

  test('zooms a large image up to its original pixels', () => {
    const { zoom } = loadImage(26_333, 2_000)

    expect((zoom.maxScale ?? 0) * 900).toBeCloseTo(26_333, 1)
  })

  test('shows the notice over the picture', () => {
    uiStore.setState({
      pictureShow: { picture: { url: 'data:image/png;base64,AAAA' }, notice: 'Text may be hard to read' },
    })

    render(<PictureDialog />)

    expect(screen.getByRole('status').textContent).toBe('Text may be hard to read')
  })
})
