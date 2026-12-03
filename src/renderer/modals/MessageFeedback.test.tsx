// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ButtonHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MessageFeedback from './MessageFeedback'

const mocks = vi.hoisted(() => ({
  modal: { visible: true, hide: vi.fn(), remove: vi.fn() },
  updateMessage: vi.fn().mockResolvedValue(undefined),
  recordMessageFeedback: vi.fn().mockResolvedValue(undefined),
  toastAdd: vi.fn(),
  licenseKey: 'lic-1',
}))

vi.mock('@ebay/nice-modal-react', () => ({
  default: { create: (component: unknown) => component },
  useModal: () => mocks.modal,
}))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (value: string) => value }) }))
vi.mock('@mantine/core', () => ({
  Button: ({ children, onClick, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" onClick={onClick} {...rest}>
      {children}
    </button>
  ),
  Flex: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Stack: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Textarea: ({
    value,
    onChange,
    placeholder,
    'data-testid': testId,
  }: TextareaHTMLAttributes<HTMLTextAreaElement> & { 'data-testid'?: string }) => (
    <textarea value={value} onChange={onChange} placeholder={placeholder} data-testid={testId} />
  ),
}))
vi.mock('@/components/common/AdaptiveModal', () => {
  const AdaptiveModal = ({ children }: { children: ReactNode }) => <div>{children}</div>
  AdaptiveModal.Actions = ({ children }: { children: ReactNode }) => <div>{children}</div>
  return { AdaptiveModal }
})
vi.mock('@/components/common/ScalableIcon', () => ({
  ScalableIcon: () => null,
}))
vi.mock('@/app/renderer-application', () => ({
  rendererApplication: {
    sessions: {
      updateMessage: (...args: unknown[]) => mocks.updateMessage(...args),
    },
  },
}))
vi.mock('@/packages/remote', () => ({
  recordMessageFeedback: (...args: unknown[]) => mocks.recordMessageFeedback(...args),
}))
vi.mock('@/stores/settingsStore', () => ({
  settingsStore: {
    getState: () => ({ licenseKey: mocks.licenseKey }),
  },
}))
vi.mock('@/stores/toastActions', () => ({
  add: (...args: unknown[]) => mocks.toastAdd(...args),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('MessageFeedback', () => {
  it('sends message_timestamp without error fields on like even if message has an error', () => {
    render(
      <MessageFeedback
        id="message-feedback"
        rating="like"
        messageId="m1"
        sessionId="s1"
        messageTimestamp={1700000000123}
        modelId="gpt-5"
        aiProvider="chatbox-ai"
        error="API Error: Status Code 500"
        requestId="req-123"
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    expect(mocks.recordMessageFeedback).toHaveBeenCalledWith({
      event: 'like',
      licenseKey: 'lic-1',
      metadata: {
        message_id: 'm1',
        conversation_id: 's1',
        message_timestamp: 1700000000123,
        model_id: 'gpt-5',
        provider: 'chatbox-ai',
        reasons: [],
        comment: undefined,
      },
    })
  })

  it('sends message_timestamp without error or request_id on dislike when message has no error', () => {
    render(
      <MessageFeedback
        id="message-feedback"
        rating="dislike"
        messageId="m2"
        sessionId="s1"
        messageTimestamp={1700000000456}
        modelId="gpt-5"
        aiProvider="chatbox-ai"
        requestId="req-ignored"
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    expect(mocks.recordMessageFeedback).toHaveBeenCalledWith({
      event: 'dislike',
      licenseKey: 'lic-1',
      metadata: {
        message_id: 'm2',
        conversation_id: 's1',
        message_timestamp: 1700000000456,
        model_id: 'gpt-5',
        provider: 'chatbox-ai',
        reasons: [],
        comment: undefined,
      },
    })
  })

  it('sends error and request_id on dislike when message has an error', () => {
    render(
      <MessageFeedback
        id="message-feedback"
        rating="dislike"
        messageId="m3"
        sessionId="s1"
        messageTimestamp={1700000000789}
        modelId="gpt-5"
        aiProvider="chatbox-ai"
        error="API Error: Status Code 502"
        requestId="req-abc"
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    expect(mocks.recordMessageFeedback).toHaveBeenCalledWith({
      event: 'dislike',
      licenseKey: 'lic-1',
      metadata: {
        message_id: 'm3',
        conversation_id: 's1',
        message_timestamp: 1700000000789,
        model_id: 'gpt-5',
        provider: 'chatbox-ai',
        reasons: [],
        comment: undefined,
        error: 'API Error: Status Code 502',
        request_id: 'req-abc',
      },
    })
  })

  it('sends error without request_id on dislike when error message has no requestId', () => {
    render(
      <MessageFeedback
        id="message-feedback"
        rating="dislike"
        messageId="m4"
        sessionId="s1"
        messageTimestamp={1700000000999}
        error="Network Error: Failed to fetch"
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Submit' }))

    expect(mocks.recordMessageFeedback).toHaveBeenCalledWith({
      event: 'dislike',
      licenseKey: 'lic-1',
      metadata: {
        message_id: 'm4',
        conversation_id: 's1',
        message_timestamp: 1700000000999,
        model_id: undefined,
        provider: undefined,
        reasons: [],
        comment: undefined,
        error: 'Network Error: Failed to fetch',
      },
    })
  })
})
