/** @vitest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import type { ProviderModelInfo } from '@shared/types'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ModelList } from './ModelList'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/ui/tooltip', () => ({ AppTooltip: ({ children }: { children: ReactNode }) => <>{children}</> }))

beforeEach(() => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  )
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('provider model badges', () => {
  it.each([
    [true, false, ['Image Generation']],
    [false, true, ['Image Editing']],
    [true, true, ['Image Generation', 'Image Editing']],
    [false, false, ['Image']],
    [undefined, undefined, ['Image Generation', 'Image Editing']],
  ] as const)('shows badges for generation=%s editing=%s', (imageGeneration, imageEditing, labels) => {
    render(
      <MantineProvider>
        <ModelList models={[{ modelId: 'image', type: 'image', imageGeneration, imageEditing }]} showSearch={false} />
      </MantineProvider>
    )
    const badges = document.querySelectorAll('.mantine-Badge-root')
    expect(Array.from(badges, (badge) => badge.textContent)).toEqual(labels)
  })

  it('shows generic image badges for fetched models and passes the image type to the add action', () => {
    const onAddModel = vi.fn()
    const model: ProviderModelInfo = {
      modelId: 'fetched-image',
      type: 'image',
      imageGeneration: true,
      imageEditing: true,
    }
    render(
      <MantineProvider>
        <ModelList
          models={[model]}
          showSearch={false}
          showImageModeTags={false}
          onAddModel={onAddModel}
          onRemoveModel={vi.fn()}
          displayedModelIds={[]}
        />
      </MantineProvider>
    )
    expect(screen.getByText('Image')).not.toBeNull()
    expect(screen.queryByText('Image Generation')).toBeNull()
    fireEvent.click(screen.getByRole('button'))
    expect(onAddModel).toHaveBeenCalledExactlyOnceWith(model)
  })
})
