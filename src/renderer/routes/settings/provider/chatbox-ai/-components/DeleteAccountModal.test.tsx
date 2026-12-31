// @vitest-environment jsdom

import { MantineProvider } from '@mantine/core'
import { ApiError } from '@shared/models/errors'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type AccountDeletionBlockingLicense,
  type AccountDeletionEligibility,
  getAccountDeletionEligibility,
  submitAccountDeletionRequest,
} from '@/packages/remote'
import { DeleteAccountModal } from './DeleteAccountModal'

const mocks = vi.hoisted(() => ({
  onClose: vi.fn(),
  onConfirmLogout: vi.fn(),
  openLinkWithAuth: vi.fn(),
  addToast: vi.fn(),
}))

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, values?: Record<string, unknown>) =>
      values ? key.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(values[k] ?? '')) : key,
    i18n: { language: 'en' },
  }),
}))

vi.mock('@/packages/openLinkWithAuth', () => ({
  openLinkWithAuth: mocks.openLinkWithAuth,
}))

vi.mock('@/packages/remote', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/packages/remote')>()),
  buildChatboxUrl: (path: string) => `https://chatboxai.app${path}`,
  getAccountDeletionEligibility: vi.fn(),
  submitAccountDeletionRequest: vi.fn(),
}))

vi.mock('@/stores/toastActions', () => ({
  add: mocks.addToast,
}))

function createBlockingLicense(
  overrides: Partial<AccountDeletionBlockingLicense> = {}
): AccountDeletionBlockingLicense {
  return {
    key_masked: 'cbx_test••••7890',
    product_name: 'Chatbox AI Pro',
    platform: 'stripe',
    status: 'active',
    expires_at: '2099-01-01T00:00:00Z',
    ...overrides,
  }
}

function createEligibility(overrides: Partial<AccountDeletionEligibility> = {}): AccountDeletionEligibility {
  return {
    eligible: true,
    email: 'user@example.com',
    blocking_licenses: [],
    ...overrides,
  }
}

function renderModal(opened = true, userEmail = 'user@example.com') {
  return render(
    <MantineProvider>
      <DeleteAccountModal
        opened={opened}
        onClose={mocks.onClose}
        onConfirmLogout={mocks.onConfirmLogout}
        language="en"
        userEmail={userEmail}
      />
    </MantineProvider>
  )
}

describe('DeleteAccountModal', () => {
  beforeEach(() => {
    mocks.onClose.mockReset()
    mocks.onConfirmLogout.mockReset().mockResolvedValue(undefined)
    mocks.openLinkWithAuth.mockReset().mockResolvedValue(undefined)
    mocks.addToast.mockReset()
    vi.mocked(getAccountDeletionEligibility).mockReset().mockResolvedValue(createEligibility())
    vi.mocked(submitAccountDeletionRequest).mockReset().mockResolvedValue({
      id: 1,
      email: 'user@example.com',
      status: 'pending_deletion',
      source: 'app',
      requested_at: '2026-12-25T06:00:00Z',
      scheduled_delete_at: '2027-01-24T06:00:00Z',
    })
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    })
  })

  afterEach(cleanup)

  it('fetches eligibility fresh on open and shows checking state while pending', async () => {
    let resolveEligibility!: (value: AccountDeletionEligibility) => void
    vi.mocked(getAccountDeletionEligibility).mockImplementationOnce(
      () =>
        new Promise<AccountDeletionEligibility>((resolve) => {
          resolveEligibility = resolve
        })
    )

    renderModal(true)

    expect(screen.getByText('Checking account status...')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm Deletion' })).toBeNull()

    resolveEligibility(createEligibility({ eligible: false, blocking_licenses: [createBlockingLicense()] }))
    expect(await screen.findByText('Unable to delete account')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm Deletion' })).toBeNull()
  })

  it('blocks deletion and allows retry when fetching eligibility fails', async () => {
    vi.mocked(getAccountDeletionEligibility).mockRejectedValueOnce(new Error('network error'))
    renderModal(true)

    expect(await screen.findByText('Failed to load account data. Please try again.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm Deletion' })).toBeNull()

    vi.mocked(getAccountDeletionEligibility).mockResolvedValueOnce(createEligibility())
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))

    expect(await screen.findByRole('button', { name: 'Confirm Deletion' })).toBeTruthy()
  })

  it('blocks deletion when backend reports ineligible and opens web license management link', async () => {
    vi.mocked(getAccountDeletionEligibility).mockResolvedValue(
      createEligibility({
        eligible: false,
        blocking_licenses: [
          createBlockingLicense({
            key_masked: 'cbx_pro_••••9999',
            product_name: 'Chatbox AI Pro',
            platform: 'stripe',
          }),
        ],
      })
    )

    renderModal(true)

    expect(await screen.findByText('Unable to delete account')).toBeTruthy()
    expect(screen.getByText('Chatbox AI Pro')).toBeTruthy()
    expect(screen.getByText('cbx_pro_••••9999')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm Deletion' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Manage License' }))
    await waitFor(() =>
      expect(mocks.openLinkWithAuth).toHaveBeenCalledWith(
        'https://chatboxai.app/redirect_app/manage_license/en/?utm_source=app&utm_content=delete_account_active_license'
      )
    )
  })

  it('allows deletion when backend reports eligible and submits request before logging out', async () => {
    vi.mocked(getAccountDeletionEligibility).mockResolvedValue(createEligibility({ eligible: true }))

    renderModal(true)

    expect(await screen.findByText('user@example.com')).toBeTruthy()
    expect(screen.getByText('Your account will be automatically deleted after a 30-day grace period.')).toBeTruthy()
    expect(
      screen.getByText('Once deletion is complete, your account and related records will be deleted.')
    ).toBeTruthy()
    expect(
      screen.getByText(
        'If you used a phone number to verify and claim Free, that number cannot be used to verify another account.'
      )
    ).toBeTruthy()
    expect(
      screen.getByText('Signing in again within the 30-day period will automatically cancel the deletion.')
    ).toBeTruthy()
    expect(
      screen.getByText('Make sure you have signed out of this account on all other devices before continuing.')
    ).toBeTruthy()

    const confirmButton = screen.getByRole('button', { name: 'Confirm Deletion' }) as HTMLButtonElement
    expect(confirmButton.disabled).toBe(true)

    fireEvent.click(
      screen.getByRole('checkbox', {
        name: 'I have signed out on all other devices and understand that my account and related records will be deleted.',
      })
    )
    expect(confirmButton.disabled).toBe(false)

    fireEvent.click(confirmButton)

    await waitFor(() => expect(submitAccountDeletionRequest).toHaveBeenCalledOnce())
    await waitFor(() => expect(mocks.onConfirmLogout).toHaveBeenCalledOnce())
    expect(mocks.addToast).toHaveBeenCalledWith(
      'You have been signed out. Your account will be deleted in 30 days unless you sign in again.'
    )
    expect(mocks.onClose).toHaveBeenCalledOnce()
  })

  it('keeps user signed in and switches to blocked state when backend returns 409 active paid license', async () => {
    vi.mocked(getAccountDeletionEligibility)
      .mockResolvedValueOnce(createEligibility({ eligible: true }))
      .mockResolvedValueOnce(
        createEligibility({
          eligible: false,
          blocking_licenses: [createBlockingLicense({ product_name: 'Chatbox AI Pro' })],
        })
      )
    vi.mocked(submitAccountDeletionRequest).mockRejectedValueOnce(
      new ApiError('Status Code 409', JSON.stringify({ error: { code: 'account_deletion_active_paid_license' } }), 409)
    )

    renderModal(true)
    const checkbox = await screen.findByRole('checkbox')
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deletion' }))

    expect(await screen.findByText('Unable to delete account')).toBeTruthy()
    expect(mocks.onConfirmLogout).not.toHaveBeenCalled()
    expect(mocks.onClose).not.toHaveBeenCalled()
  })

  it('keeps user signed in and shows error when backend submission fails or session expires', async () => {
    vi.mocked(getAccountDeletionEligibility).mockResolvedValue(createEligibility({ eligible: true }))
    vi.mocked(submitAccountDeletionRequest)
      .mockRejectedValueOnce(new Error('network error'))
      .mockRejectedValueOnce(
        new ApiError('Status Code 401', JSON.stringify({ error: { code: 'signature_inactived' } }), 401)
      )

    renderModal(true)
    const checkbox = await screen.findByRole('checkbox')
    fireEvent.click(checkbox)
    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deletion' }))

    expect(await screen.findByText('Failed to submit account deletion request. Please try again.')).toBeTruthy()
    expect(mocks.onConfirmLogout).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deletion' }))
    expect(
      await screen.findByText('Your sign-in session has expired. Please sign in again and try again.')
    ).toBeTruthy()
    expect(mocks.addToast).toHaveBeenCalledWith('Your sign-in session has expired. Please sign in again and try again.')
    expect(mocks.onConfirmLogout).not.toHaveBeenCalled()
  })

  it('shows a global toast when token refresh fails during submit and unmounts the modal', async () => {
    vi.mocked(getAccountDeletionEligibility).mockResolvedValue(createEligibility({ eligible: true }))
    const { unmount } = renderModal(true)

    const checkbox = await screen.findByRole('checkbox')
    fireEvent.click(checkbox)

    vi.mocked(submitAccountDeletionRequest).mockImplementationOnce(async () => {
      unmount()
      throw new ApiError('Token refresh failed, please login again')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Confirm Deletion' }))

    await waitFor(() =>
      expect(mocks.addToast).toHaveBeenCalledWith(
        'Your sign-in session has expired. Please sign in again and try again.'
      )
    )
    expect(mocks.onConfirmLogout).not.toHaveBeenCalled()
  })

  it('shows a global toast when token refresh fails during eligibility check and unmounts the modal', async () => {
    let rejectEligibility!: (reason?: unknown) => void
    vi.mocked(getAccountDeletionEligibility).mockImplementationOnce(
      () =>
        new Promise<AccountDeletionEligibility>((_, reject) => {
          rejectEligibility = reject
        })
    )

    const { unmount } = renderModal(true)
    await waitFor(() => expect(getAccountDeletionEligibility).toHaveBeenCalledOnce())

    unmount()
    rejectEligibility(new ApiError('Token refresh failed, please login again'))

    await waitFor(() =>
      expect(mocks.addToast).toHaveBeenCalledWith(
        'Your sign-in session has expired. Please sign in again and try again.'
      )
    )
  })

  it('closes without logging out when Cancel is clicked', async () => {
    renderModal(true)

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(mocks.onConfirmLogout).not.toHaveBeenCalled()
    expect(mocks.onClose).toHaveBeenCalledOnce()
  })

  it('re-checks eligibility and unlocks confirmation after Refresh', async () => {
    vi.mocked(getAccountDeletionEligibility)
      .mockResolvedValueOnce(createEligibility({ eligible: false, blocking_licenses: [createBlockingLicense()] }))
      .mockResolvedValueOnce(createEligibility({ eligible: true }))
    renderModal(true)

    expect(await screen.findByText('Unable to delete account')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))

    expect(await screen.findByRole('button', { name: 'Confirm Deletion' })).toBeTruthy()
  })

  it('resets checkbox and re-fetches eligibility when closed and reopened', async () => {
    vi.mocked(getAccountDeletionEligibility)
      .mockResolvedValueOnce(createEligibility({ eligible: true }))
      .mockResolvedValueOnce(createEligibility({ eligible: true }))
    const { rerender } = renderModal(true)

    const checkbox = (await screen.findByRole('checkbox')) as HTMLInputElement
    fireEvent.click(checkbox)
    expect(checkbox.checked).toBe(true)

    rerender(
      <MantineProvider>
        <DeleteAccountModal
          opened={false}
          onClose={mocks.onClose}
          onConfirmLogout={mocks.onConfirmLogout}
          language="en"
          userEmail="user@example.com"
        />
      </MantineProvider>
    )

    rerender(
      <MantineProvider>
        <DeleteAccountModal
          opened={true}
          onClose={mocks.onClose}
          onConfirmLogout={mocks.onConfirmLogout}
          language="en"
          userEmail="user@example.com"
        />
      </MantineProvider>
    )

    const reopenedCheckbox = (await screen.findByRole('checkbox')) as HTMLInputElement
    expect(reopenedCheckbox.checked).toBe(false)
    expect(getAccountDeletionEligibility).toHaveBeenCalledTimes(2)
  })
})
