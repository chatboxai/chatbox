// @vitest-environment jsdom

import NiceModal from '@ebay/nice-modal-react'
import { MantineProvider } from '@mantine/core'
import { settings as defaultSettings } from '@shared/defaults'
import { ModelProviderType, type ProviderModelInfo, type Settings } from '@shared/types'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { ModelTestState, TestModelOptions } from '@/utils/model-tester'

const mocks = vi.hoisted(() => ({
  settings: undefined as Settings | undefined,
  testModel: vi.fn<(options: TestModelOptions) => Promise<ModelTestState>>(),
}))

vi.mock('@/utils/model-tester', () => ({ testModelCapabilities: mocks.testModel }))
vi.mock('@/stores/settingsStore', () => ({ settingsStore: { getState: () => mocks.settings } }))
vi.mock('@/platform', () => ({ default: { getConfig: async () => ({ uuid: 'test' }) } }))
vi.mock('@/adapters', () => ({ createModelDependencies: async () => ({}) }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('@/components/ui/tooltip', () => ({ AppTooltip: ({ children }: { children: ReactNode }) => children }))
vi.mock('@/components/AdaptiveSelect', () => ({
  AdaptiveSelect: (props: {
    data: { value: string; label: string }[]
    value?: string | null
    onChange?: (value: string | null) => void
  }) => (
    <select value={props.value ?? ''} onChange={(event) => props.onChange?.(event.currentTarget.value)}>
      {props.data.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  ),
}))
vi.mock('@/components/common/AdaptiveModal', () => {
  const AdaptiveModal = ({ children, opened }: { children: ReactNode; opened: boolean }) =>
    opened ? <div role="dialog">{children}</div> : null
  AdaptiveModal.Actions = ({ children }: { children: ReactNode }) => <div>{children}</div>
  AdaptiveModal.CloseButton = (props: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      Close
    </button>
  )
  return { AdaptiveModal }
})

import ModelEdit from './ModelEdit'

NiceModal.register('model-edit-test', ModelEdit)

const savedModel: ProviderModelInfo = { modelId: 'relay-model', capabilities: [] }
const apiTypes = [ModelProviderType.OpenAI, ModelProviderType.Claude]

function open(model?: ProviderModelInfo) {
  render(
    <MantineProvider>
      <NiceModal.Provider />
    </MantineProvider>
  )
  act(() => {
    void NiceModal.show('model-edit-test', { model, providerId: 'relay', apiTypes })
  })
}

async function apiModeSelect() {
  await screen.findByText('API Mode')
  const select = screen
    .getAllByRole('combobox')
    .find((element) => element.querySelector(`option[value="${ModelProviderType.Claude}"]`))
  if (!select) throw new Error('API Mode select not found')
  return select
}

function testedModels() {
  const options = mocks.testModel.mock.calls.at(-1)?.[0]
  return options?.settings.providers?.relay?.models
}

describe('ModelEdit model test', () => {
  beforeEach(() => {
    mocks.settings = {
      ...defaultSettings(),
      providers: {
        relay: {
          apiHost: 'https://api.relay.example',
          endpoints: { claude: { apiHost: 'https://claude.relay.example' } },
          models: [savedModel],
        },
      },
    }
    mocks.testModel.mockReset()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    vi.stubGlobal(
      'matchMedia',
      (query: string): MediaQueryList => ({
        matches: false,
        media: query,
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent: () => false,
      })
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    act(() => {
      void NiceModal.hide('model-edit-test')
    })
  })

  test('tests a saved model with the API format selected in the form', async () => {
    open(savedModel)
    fireEvent.change(await apiModeSelect(), { target: { value: ModelProviderType.Claude } })
    fireEvent.click(screen.getByText('Test Model'))
    await waitFor(() => expect(mocks.testModel).toHaveBeenCalledTimes(1))
    expect(testedModels()).toEqual([{ ...savedModel, apiStyle: 'anthropic' }])
    expect(mocks.settings?.providers?.relay?.models).toEqual([savedModel])
  })

  test('tests a new model with the API format selected in the form', async () => {
    open()
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'new-model' } })
    fireEvent.change(await apiModeSelect(), { target: { value: ModelProviderType.Claude } })
    fireEvent.click(screen.getByText('Test Model'))
    await waitFor(() => expect(mocks.testModel).toHaveBeenCalledTimes(1))
    expect(testedModels()).toEqual([savedModel, { modelId: 'new-model', apiStyle: 'anthropic' }])
  })

  test.each([true, false])('leaves tool use unchanged after a plain text reply (enabled: %s)', async (enabled) => {
    mocks.testModel.mockImplementation((options) => {
      const state: ModelTestState = {
        testing: false,
        basicTest: { status: 'success' },
        toolTest: { status: 'not-called' },
      }
      options.onStateChange?.(state)
      return Promise.resolve(state)
    })
    open({ ...savedModel, capabilities: enabled ? ['tool_use'] : [] })
    fireEvent.click(await screen.findByText('Test Model'))
    await screen.findByText('Connection successful!')
    expect((screen.getByLabelText('Tool use') as HTMLInputElement).checked).toBe(enabled)
  })

  test('drops test results and the capabilities they enabled when the API format changes', async () => {
    mocks.testModel.mockImplementation(async (options) => {
      const state: ModelTestState = {
        testing: false,
        basicTest: { status: 'success' },
        visionTest: { status: 'success' },
        toolTest: { status: 'error', error: 'no tools' },
      }
      options.onStateChange?.(state)
      return state
    })
    open(savedModel)
    fireEvent.click(await screen.findByText('Test Model'))
    expect(await screen.findByText('Connection successful!')).toBeTruthy()
    const vision = screen.getByLabelText('Vision') as HTMLInputElement
    expect(vision.checked).toBe(true)

    fireEvent.change(await apiModeSelect(), { target: { value: ModelProviderType.Claude } })
    expect(screen.queryByText('Connection successful!')).toBeNull()
    expect((screen.getByLabelText('Vision') as HTMLInputElement).checked).toBe(false)
  })

  test('ignores a test that finishes after the API format changed', async () => {
    let finish: (() => void) | undefined
    mocks.testModel.mockImplementation(
      (options) =>
        new Promise((resolve) => {
          finish = () => {
            const state: ModelTestState = {
              testing: false,
              basicTest: { status: 'success' },
              visionTest: { status: 'success' },
              toolTest: { status: 'success' },
            }
            options.onStateChange?.(state)
            resolve(state)
          }
        })
    )
    open(savedModel)
    fireEvent.click(await screen.findByText('Test Model'))
    await waitFor(() => expect(finish).toBeDefined())
    fireEvent.change(await apiModeSelect(), { target: { value: ModelProviderType.Claude } })
    await act(async () => finish?.())
    expect(screen.queryByText('Connection successful!')).toBeNull()
    expect((screen.getByLabelText('Vision') as HTMLInputElement).checked).toBe(false)
    expect((screen.getByLabelText('Tool use') as HTMLInputElement).checked).toBe(false)
  })
})
