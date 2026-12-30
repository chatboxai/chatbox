/** @vitest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileModelDrawer } from './MobileDrawers'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/icons/ModelIcon', () => ({ ModelIcon: () => null }))
vi.mock('@/components/icons/ProviderIcon', () => ({ default: () => null }))
vi.mock('@/components/ImageModelDetails', () => ({
  getImageModelDetail: () => ({}),
  ImageModelDetailDrawer: () => null,
}))

vi.mock('./HistoryPanel', () => ({ HistoryListContent: () => null }))

describe('mobile image model selection', () => {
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

  it('shows both selected models and sends the purpose of the chosen section', () => {
    const onSelect = vi.fn()
    const onOpenChange = vi.fn()
    render(
      <MantineProvider>
        <MobileModelDrawer
          open
          onOpenChange={onOpenChange}
          onSelect={onSelect}
          selectedProvider="custom"
          selectedModel="generate"
          modelGroups={[
            {
              providerId: 'custom',
              label: 'Local',
              isCustom: true,
              models: [
                { modelId: 'generate', displayName: 'Generation model', imageEditing: false },
                { modelId: 'edit', displayName: 'Editing model', imageGeneration: false, imageEditing: true },
                { modelId: 'both', displayName: 'Both model', imageGeneration: true, imageEditing: true },
              ],
            },
          ]}
          sections={[
            {
              purpose: 'generation',
              label: 'Image Generation',
              selectedModel: { provider: 'custom', modelId: 'generate' },
            },
            { purpose: 'editing', label: 'Image Editing', selectedModel: { provider: 'custom', modelId: 'edit' } },
          ]}
        />
      </MantineProvider>
    )
    expect(screen.getByText('Image Generation')).not.toBeNull()
    expect(screen.getByText('Image Editing')).not.toBeNull()
    expect(document.querySelectorAll('[aria-label="Selected"]')).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: /Generation model/ })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: /Editing model/ })).toHaveLength(1)
    fireEvent.click(screen.getAllByRole('button', { name: /Both model/ })[1])
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('custom', 'both', 'editing')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
