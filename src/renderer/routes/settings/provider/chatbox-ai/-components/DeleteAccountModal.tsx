import { Alert, Button, Checkbox, Flex, Loader, Paper, Stack, Text } from '@mantine/core'
import { ApiError } from '@shared/models/errors'
import { getAccountLicenseStatus } from '@shared/utils/account-license'
import { IconAlertTriangle, IconClock, IconDevicesOff, IconLogin, IconPhoneOff, IconRefresh } from '@tabler/icons-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ScalableIcon } from '@/components/common/ScalableIcon'
import { Modal } from '@/components/layout/Overlay'
import { openLinkWithAuth } from '@/packages/openLinkWithAuth'
import {
  type AccountDeletionEligibility,
  buildChatboxUrl,
  getAccountDeletionEligibility,
  submitAccountDeletionRequest,
} from '@/packages/remote'
import { add as addToast } from '@/stores/toastActions'
import { LicenseStatusBadge } from './LicenseOptionContent'

interface DeleteAccountModalProps {
  opened: boolean
  onClose: () => void
  onConfirmLogout: () => Promise<void> | void
  language: string
  userEmail?: string
}

function isActivePaidLicenseDeletionError(error: unknown): boolean {
  if (error instanceof ApiError) {
    if (error.statusCode === 409) {
      return !error.responseBody || error.responseBody.includes('account_deletion_active_paid_license')
    }
    return Boolean(error.responseBody?.includes('account_deletion_active_paid_license'))
  }
  if (error && typeof error === 'object') {
    const candidate = error as { statusCode?: unknown; status?: unknown; code?: unknown; responseBody?: unknown }
    if (candidate.code === 'account_deletion_active_paid_license') return true
    if (
      typeof candidate.responseBody === 'string' &&
      candidate.responseBody.includes('account_deletion_active_paid_license')
    ) {
      return true
    }
    if (candidate.statusCode === 409 || candidate.status === 409) return true
  }
  return false
}

function isUnauthorizedDeletionError(error: unknown): boolean {
  if (error instanceof ApiError) {
    if (error.statusCode === 401 || Boolean(error.responseBody?.includes('signature_inactived'))) {
      return true
    }
    return (
      error.message.includes('Token refresh failed') || error.message.includes('No authentication tokens available')
    )
  }
  if (error && typeof error === 'object') {
    const candidate = error as { statusCode?: unknown; status?: unknown; responseBody?: unknown; message?: unknown }
    if (candidate.statusCode === 401 || candidate.status === 401) return true
    if (typeof candidate.responseBody === 'string' && candidate.responseBody.includes('signature_inactived')) {
      return true
    }
    if (
      typeof candidate.message === 'string' &&
      (candidate.message.includes('Token refresh failed') ||
        candidate.message.includes('No authentication tokens available'))
    ) {
      return true
    }
  }
  return false
}

export function DeleteAccountModal({ opened, onClose, onConfirmLogout, language, userEmail }: DeleteAccountModalProps) {
  const { t, i18n } = useTranslation()

  const [checking, setChecking] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [eligibility, setEligibility] = useState<AccountDeletionEligibility | null>(null)
  const [acknowledged, setAcknowledged] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [pendingManageId, setPendingManageId] = useState<string | null>(null)
  const checkEpochRef = useRef(0)
  const submittingRef = useRef(false)
  const pendingManageRef = useRef(false)

  const checkAccountStatus = useCallback(async () => {
    const epoch = ++checkEpochRef.current
    setChecking(true)
    setLoadError(false)
    setSubmitError(null)
    setAcknowledged(false)
    try {
      const result = await getAccountDeletionEligibility()
      if (epoch !== checkEpochRef.current) return
      setEligibility(result)
    } catch (error) {
      if (epoch !== checkEpochRef.current) return
      if (isUnauthorizedDeletionError(error)) {
        addToast(t('Your sign-in session has expired. Please sign in again and try again.'))
      }
      setLoadError(true)
      setEligibility(null)
    } finally {
      if (epoch === checkEpochRef.current) {
        setChecking(false)
      }
    }
  }, [])

  useEffect(() => {
    if (!opened) {
      checkEpochRef.current += 1
      setChecking(false)
      setLoadError(false)
      setSubmitError(null)
      setEligibility(null)
      setAcknowledged(false)
      return
    }
    void checkAccountStatus()
  }, [opened, checkAccountStatus])

  const handleClose = useCallback(() => {
    if (submittingRef.current) return
    onClose()
  }, [onClose])

  const handleManageLicense = useCallback(
    async (manageId: string) => {
      if (pendingManageRef.current) return
      pendingManageRef.current = true
      setPendingManageId(manageId)
      try {
        await openLinkWithAuth(
          buildChatboxUrl(
            `/redirect_app/manage_license/${language}/?utm_source=app&utm_content=delete_account_active_license`
          )
        )
      } finally {
        pendingManageRef.current = false
        setPendingManageId(null)
      }
    },
    [language]
  )

  const handleConfirmDelete = useCallback(async () => {
    if (submittingRef.current || checking || loadError || !eligibility?.eligible || !acknowledged) {
      return
    }
    submittingRef.current = true
    setIsSubmitting(true)
    setSubmitError(null)
    try {
      await submitAccountDeletionRequest()
      await onConfirmLogout()
      addToast(t('You have been signed out. Your account will be deleted in 30 days unless you sign in again.'))
      onClose()
    } catch (error) {
      if (isActivePaidLicenseDeletionError(error)) {
        await checkAccountStatus()
        return
      }
      if (isUnauthorizedDeletionError(error)) {
        const message = t('Your sign-in session has expired. Please sign in again and try again.')
        addToast(message)
        setSubmitError(message)
        return
      }
      setSubmitError(t('Failed to submit account deletion request. Please try again.'))
    } finally {
      submittingRef.current = false
      setIsSubmitting(false)
    }
  }, [acknowledged, checkAccountStatus, checking, eligibility, loadError, onClose, onConfirmLogout, t])

  const displayEmail = eligibility?.email || userEmail
  const blockingLicenses = eligibility?.blocking_licenses ?? []

  return (
    <>
      <Modal
        opened={opened}
        onClose={handleClose}
        centered
        size="md"
        title={t('Delete Account')}
        closeOnClickOutside={!isSubmitting}
        withCloseButton={!isSubmitting}
      >
        {checking || (eligibility === null && !loadError) ? (
          <Flex align="center" gap="sm" py="md">
            <Loader size="xs" />
            <Text size="sm" c="chatbox-secondary">
              {t('Checking account status...')}
            </Text>
          </Flex>
        ) : loadError ? (
          <Stack gap="md">
            <Alert variant="light" color="chatbox-error" icon={<ScalableIcon icon={IconAlertTriangle} size={18} />}>
              <Text size="sm">{t('Failed to load account data. Please try again.')}</Text>
            </Alert>
            <Flex gap="sm" justify="flex-end">
              <Button variant="default" onClick={handleClose}>
                {t('Cancel')}
              </Button>
              <Button onClick={() => void checkAccountStatus()}>{t('Retry')}</Button>
            </Flex>
          </Stack>
        ) : !eligibility?.eligible ? (
          <Stack gap="md">
            {displayEmail && (
              <Flex align="center" justify="space-between" gap="sm">
                <Text size="xs" c="chatbox-tertiary">
                  {t('Email')}
                </Text>
                <Text size="sm" fw={500} c="chatbox-primary" className="truncate">
                  {displayEmail}
                </Text>
              </Flex>
            )}

            <Alert
              variant="light"
              color="chatbox-warning"
              title={t('Unable to delete account')}
              icon={<ScalableIcon icon={IconAlertTriangle} size={18} />}
            >
              <Text size="sm">
                {t(
                  'Your account still has an unexpired paid license. You can delete your account once all paid licenses have expired.'
                )}
              </Text>
            </Alert>

            {blockingLicenses.length > 0 && (
              <Stack gap="xs">
                <Text size="xs" fw={600} c="chatbox-secondary">
                  {t('Active Paid Licenses')}
                </Text>
                <Stack gap="xs" style={{ maxHeight: '40vh', overflowY: 'auto' }}>
                  {blockingLicenses.map((license, index) => {
                    const manageId = `${license.platform}:${license.key_masked}:${index}`
                    const status = getAccountLicenseStatus({
                      key: license.key_masked,
                      status: license.status,
                      platform: license.platform,
                      expiresAt: license.expires_at,
                    })
                    const expiryDate = license.expires_at
                      ? new Date(license.expires_at).toLocaleDateString(i18n.language)
                      : null
                    const expiryLabel = !expiryDate
                      ? t('No expiration')
                      : status.kind === 'expired'
                        ? t('Expired on {{date}}', { date: expiryDate })
                        : t('Valid until {{date}}', { date: expiryDate })
                    const manageLabel = t('Manage License')

                    return (
                      <Paper key={manageId} withBorder radius="md" p="sm" className="bg-chatbox-background-raised">
                        <Flex align="center" justify="space-between" gap="sm" wrap="wrap">
                          <Stack gap={2} flex={1} miw={0}>
                            <Flex align="center" gap="xs" wrap="wrap">
                              <Text size="sm" fw={600} c="chatbox-primary">
                                {license.product_name}
                              </Text>
                              <LicenseStatusBadge status={status} />
                            </Flex>
                            <Text size="xs" c="chatbox-tertiary">
                              <Text span inherit className="font-mono whitespace-nowrap">
                                {license.key_masked}
                              </Text>
                              {' · '}
                              {expiryLabel}
                            </Text>
                          </Stack>
                          <Button
                            size="xs"
                            variant="subtle"
                            loading={pendingManageId === manageId}
                            disabled={pendingManageId !== null}
                            onClick={() => void handleManageLicense(manageId)}
                          >
                            {manageLabel}
                          </Button>
                        </Flex>
                      </Paper>
                    )
                  })}
                </Stack>
              </Stack>
            )}

            <Flex gap="sm" justify="flex-end">
              <Button
                variant="default"
                leftSection={<ScalableIcon icon={IconRefresh} size={14} />}
                onClick={() => void checkAccountStatus()}
              >
                {t('Refresh')}
              </Button>
              <Button variant="subtle" color="chatbox-gray" onClick={handleClose}>
                {t('Cancel')}
              </Button>
            </Flex>
          </Stack>
        ) : (
          <Stack gap="md">
            {displayEmail && (
              <Flex align="center" justify="space-between" gap="sm">
                <Text size="xs" c="chatbox-tertiary">
                  {t('Email')}
                </Text>
                <Text size="sm" fw={500} c="chatbox-primary" className="truncate">
                  {displayEmail}
                </Text>
              </Flex>
            )}

            <Paper withBorder radius="md" p="sm" className="border-chatbox-border-error bg-chatbox-background-raised">
              <Stack gap="sm">
                <Text size="xs" fw={600} c="chatbox-error">
                  {t('Please review before continuing')}
                </Text>
                <Flex align="flex-start" gap="xs">
                  <ScalableIcon icon={IconClock} size={16} className="mt-0.5 shrink-0 text-chatbox-tint-error" />
                  <Text size="sm" c="chatbox-primary">
                    {t('Your account will be automatically deleted after a 30-day grace period.')}
                  </Text>
                </Flex>
                <Flex align="flex-start" gap="xs">
                  <ScalableIcon
                    icon={IconAlertTriangle}
                    size={16}
                    className="mt-0.5 shrink-0 text-chatbox-tint-error"
                  />
                  <Text size="sm" c="chatbox-primary">
                    {t('Once deletion is complete, your account and related records will be deleted.')}
                  </Text>
                </Flex>
                <Flex align="flex-start" gap="xs">
                  <ScalableIcon icon={IconPhoneOff} size={16} className="mt-0.5 shrink-0 text-chatbox-tint-secondary" />
                  <Text size="sm" c="chatbox-primary">
                    {t(
                      'If you used a phone number to verify and claim Free, that number cannot be used to verify another account.'
                    )}
                  </Text>
                </Flex>
                <Flex align="flex-start" gap="xs">
                  <ScalableIcon icon={IconLogin} size={16} className="mt-0.5 shrink-0 text-chatbox-tint-secondary" />
                  <Text size="sm" c="chatbox-primary">
                    {t('Signing in again within the 30-day period will automatically cancel the deletion.')}
                  </Text>
                </Flex>
                <Flex align="flex-start" gap="xs">
                  <ScalableIcon
                    icon={IconDevicesOff}
                    size={16}
                    className="mt-0.5 shrink-0 text-chatbox-tint-secondary"
                  />
                  <Text size="sm" c="chatbox-primary">
                    {t('Make sure you have signed out of this account on all other devices before continuing.')}
                  </Text>
                </Flex>
              </Stack>
            </Paper>

            <Checkbox
              checked={acknowledged}
              disabled={isSubmitting}
              onChange={(event) => {
                setAcknowledged(event.currentTarget.checked)
                setSubmitError(null)
              }}
              label={t(
                'I have signed out on all other devices and understand that my account and related records will be deleted.'
              )}
            />

            {submitError && (
              <Alert variant="light" color="chatbox-error" icon={<ScalableIcon icon={IconAlertTriangle} size={18} />}>
                <Text size="sm">{submitError}</Text>
              </Alert>
            )}

            <Flex gap="sm" justify="flex-end">
              <Button variant="default" disabled={isSubmitting} onClick={handleClose}>
                {t('Cancel')}
              </Button>
              <Button
                color="chatbox-error"
                variant="filled"
                disabled={!acknowledged || isSubmitting}
                loading={isSubmitting}
                onClick={() => void handleConfirmDelete()}
              >
                {t('Confirm Deletion')}
              </Button>
            </Flex>
          </Stack>
        )}
      </Modal>
    </>
  )
}
