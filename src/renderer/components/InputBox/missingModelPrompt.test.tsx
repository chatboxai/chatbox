// @vitest-environment jsdom
import NiceModal from '@ebay/nice-modal-react'
import { MantineProvider } from '@mantine/core'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConfirmModal from '@/modals/ConfirmModal'
import { promptForMissingModel } from './missingModelPrompt'

const viewport = vi.hoisted(() => ({ mobile: true }))
vi.mock('@/hooks/useScreenChange', () => ({ useIsSmallScreen: () => viewport.mobile }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

beforeEach(() => {
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  NiceModal.register('missing-model-confirm', ConfirmModal)
  render(
    <MantineProvider>
      <NiceModal.Provider />
    </MantineProvider>
  )
})

afterEach(() => {
  act(() => NiceModal.remove('missing-model-confirm'))
  cleanup()
  vi.unstubAllGlobals()
})

describe('missing model prompt', () => {
  it.each([
    [0, 'Model Provider', 'Set up a model provider before sending a message.', 'Add provider'],
    [1, 'Select Model', 'Select a model before sending a message.', 'Select Model'],
  ])(
    'opens the correct action only after the drawer closes with %i providers',
    async (providerCount, title, message, confirmText) => {
      const openProviders = vi.fn()
      const openModelSelector = vi.fn()
      let prompt!: Promise<void>
      act(() => {
        prompt = promptForMissingModel({ providerCount, t: (key) => key, openProviders, openModelSelector })
      })
      const dialog = await screen.findByRole('dialog', { name: title })
      expect(within(dialog).getByText(message)).toBeTruthy()
      fireEvent.click(within(dialog).getByRole('button', { name: confirmText }))
      expect(openProviders).not.toHaveBeenCalled()
      expect(openModelSelector).not.toHaveBeenCalled()
      const drawer = document.querySelector('[data-vaul-drawer][data-state="closed"]')
      expect(drawer).toBeTruthy()
      fireEvent(
        drawer!,
        Object.assign(new Event('animationend', { bubbles: true }), { animationName: 'slideToBottom' })
      )
      await prompt
      expect(openProviders).toHaveBeenCalledTimes(providerCount ? 0 : 1)
      expect(openModelSelector).toHaveBeenCalledTimes(providerCount ? 1 : 0)
    }
  )

  it('does not open an action when cancelled', async () => {
    const openProviders = vi.fn()
    const openModelSelector = vi.fn()
    let prompt!: Promise<void>
    act(() => {
      prompt = promptForMissingModel({ providerCount: 0, t: (key) => key, openProviders, openModelSelector })
    })
    const dialog = await screen.findByRole('dialog', { name: 'Model Provider' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    const drawer = document.querySelector('[data-vaul-drawer][data-state="closed"]')
    expect(drawer).toBeTruthy()
    fireEvent(drawer!, Object.assign(new Event('animationend', { bubbles: true }), { animationName: 'slideToBottom' }))
    await prompt
    expect(openProviders).not.toHaveBeenCalled()
    expect(openModelSelector).not.toHaveBeenCalled()
  })
})
