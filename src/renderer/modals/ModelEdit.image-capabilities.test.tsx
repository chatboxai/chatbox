/** @vitest-environment jsdom */
import { MantineProvider } from '@mantine/core'
import { type ProviderModelInfo, ProviderModelInfoSchema } from '@shared/types'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { type ReactNode, useId } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ModelEdit from './ModelEdit'

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), hide: vi.fn() }))
vi.mock('@ebay/nice-modal-react', () => ({
  default: { create: (component: unknown) => component },
  useModal: () => ({ visible: true, resolve: mocks.resolve, hide: mocks.hide }),
}))
vi.mock('@/components/common/AdaptiveModal', () => {
  const Modal = ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>
  return {
    AdaptiveModal: Object.assign(Modal, {
      Actions: ({ children }: { children: ReactNode }) => <div>{children}</div>,
      CloseButton: ({ onClick }: { onClick: () => void }) => (
        <button type="button" onClick={onClick}>
          Cancel
        </button>
      ),
    }),
  }
})
vi.mock('@/components/AdaptiveSelect', () => ({
  AdaptiveSelect: ({
    value,
    onChange,
    data,
  }: {
    value: string
    onChange: (value: string) => void
    data: { value: string; label: string }[]
  }) => (
    <select aria-label="Model Type" value={value} onChange={(event) => onChange(event.target.value)}>
      {data.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
}))
vi.mock('@shared/defaults', () => ({ SystemProviders: () => [{ id: 'custom', type: 'openai' }] }))
vi.mock('@/stores/settingsStore', () => ({
  settingsStore: { getState: () => ({}) },
  useSettingsStore: () => undefined,
}))
vi.mock('@/adapters', () => ({ createModelDependencies: vi.fn() }))
vi.mock('@/platform', () => ({ default: { getConfig: vi.fn() } }))
vi.mock('@/utils/model-tester', () => ({ testModelCapabilities: vi.fn() }))
vi.mock('@/components/ui/tooltip', () => ({ AppTooltip: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

function Editor({ model }: { model?: ProviderModelInfo }) {
  const id = useId()
  return (
    <MantineProvider>
      <ModelEdit id={id} providerId="custom" model={model} />
    </MantineProvider>
  )
}
function mount(model?: ProviderModelInfo) {
  render(<Editor model={model} />)
}
function checked(name: string) {
  return (screen.getByRole('checkbox', { name }) as HTMLInputElement).checked
}

describe('Edit Model image capabilities', () => {
  beforeEach(() => {
    mocks.resolve.mockReset()
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    )
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('defaults an existing Image model to generation only and persists the defaults', () => {
    mount({ modelId: 'legacy-image', type: 'image' })
    expect(checked('Image Generation')).toBe(true)
    expect(checked('Image Editing')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const saved = ProviderModelInfoSchema.parse(mocks.resolve.mock.calls[0][0])
    expect(saved).toMatchObject({ modelId: 'legacy-image', type: 'image', imageGeneration: true, imageEditing: false })
  })

  it('defaults a newly configured Image model to generation only', () => {
    mount()
    fireEvent.change(screen.getByRole('combobox', { name: 'Model Type' }), { target: { value: 'image' } })
    expect(checked('Image Generation')).toBe(true)
    expect(checked('Image Editing')).toBe(false)
  })

  it('allows editing-only and both capabilities to be saved', () => {
    mount({ modelId: 'editor', type: 'image', imageGeneration: false, imageEditing: true })
    expect(checked('Image Generation')).toBe(false)
    expect(checked('Image Editing')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(mocks.resolve).toHaveBeenLastCalledWith(
      expect.objectContaining({ imageGeneration: false, imageEditing: true })
    )
    fireEvent.click(screen.getByRole('checkbox', { name: 'Image Generation' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(mocks.resolve).toHaveBeenLastCalledWith(
      expect.objectContaining({ imageGeneration: true, imageEditing: true })
    )
  })

  it('permits both checkboxes to be disabled and leaves Chat model capabilities separate', () => {
    mount({ modelId: 'disabled', type: 'image', imageGeneration: false, imageEditing: false })
    expect(checked('Image Generation')).toBe(false)
    expect(checked('Image Editing')).toBe(false)
    fireEvent.change(screen.getByRole('combobox', { name: 'Model Type' }), { target: { value: 'chat' } })
    expect(screen.queryByRole('checkbox', { name: 'Image Generation' })).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Vision' })).not.toBeNull()
  })
})
