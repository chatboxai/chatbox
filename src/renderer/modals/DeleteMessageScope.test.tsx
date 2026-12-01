// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import DeleteMessageScope from './DeleteMessageScope'

const modal = vi.hoisted(() => ({ visible: true, resolve: vi.fn(), hide: vi.fn() }))
vi.mock('@ebay/nice-modal-react', () => ({
  default: { create: (component: unknown) => component },
  useModal: () => modal,
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (value: string) => value }) }))
vi.mock('@mantine/core', () => ({
  Button: ({ children, onClick }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  Stack: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <p>{children}</p>,
}))
vi.mock('@/components/common/AdaptiveModal', () => {
  const AdaptiveModal = ({ children, onClose }: { children: ReactNode; onClose: () => void }) => (
    <div>
      {children}
      <button type="button" onClick={onClose}>
        Dismiss
      </button>
    </div>
  )
  AdaptiveModal.Actions = ({ children }: { children: ReactNode }) => <div>{children}</div>
  AdaptiveModal.CloseButton = ({ children, onClick }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  )
  return { AdaptiveModal }
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it.each([
  ['Delete this message only', 'message'],
  ['Delete this and all following messages', 'subtree'],
  ['Cancel', null],
  ['Dismiss', null],
])('%s resolves %s', (label, result) => {
  render(<DeleteMessageScope id="delete-message-scope" />)
  fireEvent.click(screen.getByRole('button', { name: label }))
  expect(modal.resolve).toHaveBeenCalledExactlyOnceWith(result)
  expect(modal.hide).toHaveBeenCalledOnce()
})

it('states what each choice deletes, including branches that are not shown', () => {
  render(<DeleteMessageScope id="delete-message-scope" />)
  expect(screen.getByText('Messages after it move up to the message above. All branches are kept.')).toBeTruthy()
  expect(
    screen.getByText("Also deletes every branch below this message, including branches that aren't shown.")
  ).toBeTruthy()
})
