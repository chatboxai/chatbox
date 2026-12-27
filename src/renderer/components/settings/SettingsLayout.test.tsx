// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SettingRow, SettingSwitchRow, SettingsSection, settingsHighlightStore } from './SettingsLayout'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn((query: string) => ({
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

describe('SettingSwitchRow', () => {
  it('scrolls to and highlights a switch row using its settings search anchor', () => {
    render(
      <MantineProvider>
        <SettingSwitchRow settingId="smart-switching" label="Smart Switching" checked={false} onChange={vi.fn()} />
      </MantineProvider>
    )
    const toggle = screen.getByRole('switch', { name: 'Smart Switching' })
    const row = toggle.closest('[data-setting-id="smart-switching"]')
    if (!row) throw new Error('Missing settings search anchor')

    const scrollIntoView = vi.fn()
    row.scrollIntoView = scrollIntoView
    act(() => settingsHighlightStore.getState().highlight('smart-switching'))

    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'center', behavior: 'smooth' })
    expect(row.classList.contains('bg-chatbox-background-brand-secondary')).toBe(true)
    act(() => settingsHighlightStore.setState({ id: null }))
  })

  it('toggles the switch when its label is clicked', () => {
    const onChange = vi.fn()
    render(
      <MantineProvider>
        <SettingSwitchRow label="Improve Network Compatibility" checked={false} onChange={onChange} />
      </MantineProvider>
    )
    fireEvent.click(screen.getByText('Improve Network Compatibility'))
    expect(onChange).toHaveBeenCalledWith(true)
    expect(screen.getByRole('switch', { name: 'Improve Network Compatibility' })).toBeTruthy()
  })
})

describe('SettingRow', () => {
  it('ties the label to a field passed as a function of its id', () => {
    render(
      <MantineProvider>
        <SettingRow label="Network Proxy" control={(id) => <input id={id} />} />
      </MantineProvider>
    )
    expect(screen.getByLabelText('Network Proxy').tagName).toBe('INPUT')
  })

  it('leaves the label unattached to controls passed as they are', () => {
    const onClick = vi.fn()
    render(
      <MantineProvider>
        <SettingRow
          label="Archived Chats"
          control={
            <button type="button" onClick={onClick}>
              View
            </button>
          }
        />
      </MantineProvider>
    )
    fireEvent.click(screen.getByText('Archived Chats'))
    expect(onClick).not.toHaveBeenCalled()
    expect(screen.getByText('Archived Chats').tagName).not.toBe('LABEL')
  })
})

describe('SettingsSection', () => {
  it('puts the rows on the shared raised surface', () => {
    const { container } = render(
      <MantineProvider>
        <SettingsSection title="Network">
          <SettingRow label="Proxy" />
        </SettingsSection>
      </MantineProvider>
    )
    const body = container.querySelector('.settings-section-body')
    expect(body?.classList.contains('bg-chatbox-background-raised')).toBe(true)
    expect(body?.classList.contains('bg-chatbox-background-primary')).toBe(false)
  })

  it('leaves a bare section without a surface', () => {
    const { container } = render(
      <MantineProvider>
        <SettingsSection bare>
          <SettingRow label="Proxy" />
        </SettingsSection>
      </MantineProvider>
    )
    expect(container.querySelector('.settings-section-body')?.className).not.toMatch(/bg-chatbox-background/)
  })
})
