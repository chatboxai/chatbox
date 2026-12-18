import { useProviderBalance } from '@chatbox/react/provider-balance'
import { ActionIcon, Button } from '@mantine/core'
import { formatBalanceCheckedAt, formatBalanceMoney, getProviderBalanceTarget } from '@shared/provider-balance/balance'
import { IconExternalLink, IconRefresh } from '@tabler/icons-react'
import { useTranslation } from 'react-i18next'
import { SettingRow, SettingsListItem, SettingsSection } from '@/components/settings/SettingsLayout'
import { AppTooltip as Tooltip } from '@/components/ui/tooltip'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'
import styles from './ProviderBalanceSection.module.css'

export function ProviderBalanceSection({ providerId }: { providerId: string }) {
  const { t, i18n } = useTranslation()
  const providers = useSettingsStore((s) => s.providers)
  const target = getProviderBalanceTarget(providerId, { providers }, platform.type)
  const { snapshot, loading, paused, failed, refresh } = useProviderBalance(target)
  if (!target) return null
  const openBilling = () => void platform.openLink(target.billingUrl)
  if (!target.query) {
    return (
      <SettingsSection title={t('Balance')}>
        <SettingRow
          label={t('Billing dashboard')}
          control={
            <ActionIcon
              variant="subtle"
              color="chatbox-secondary"
              aria-label={t('Billing dashboard')}
              onClick={openBilling}
            >
              <IconExternalLink size={16} />
            </ActionIcon>
          }
        />
      </SettingsSection>
    )
  }
  const money = (nanos: number, currency: string) => formatBalanceMoney(nanos, currency, i18n.language)
  const amounts = snapshot?.amounts ?? []
  const status = paused ? (
    <span className={styles.muted}>{t('Waiting for network')}</span>
  ) : failed ? (
    <span role="status" className={styles.error}>
      {t('Failed to load')}
    </span>
  ) : snapshot ? (
    <time className={styles.muted} dateTime={new Date(snapshot.fetchedAtMs).toISOString()}>
      {t('Last checked: {{time}}', { time: formatBalanceCheckedAt(snapshot.fetchedAtMs, i18n.language) })}
    </time>
  ) : null
  return (
    <SettingsSection title={t('Balance')}>
      <SettingsListItem>
        <div className={styles.entry}>
          <div className={styles.label}>
            {target.query.kind === 'key_limit' ? t('Key allowance') : t('Account balance')}
          </div>
          <div className={styles.amounts}>
            {amounts.length ? (
              amounts.map((amount) => {
                const breakdown = [
                  amount.cashNanos !== undefined && `${t('Cash balance')} ${money(amount.cashNanos, amount.currency)}`,
                  amount.grantedNanos !== undefined &&
                    `${t('Granted balance')} ${money(amount.grantedNanos, amount.currency)}`,
                ].filter(Boolean)
                return (
                  <div className={styles.amountRow} key={amount.currency}>
                    <span className={styles.amount}>
                      {amount.noKeyCap
                        ? t('No key limit')
                        : amount.availableNanos === undefined
                          ? '—'
                          : money(amount.availableNanos, amount.currency)}
                    </span>
                    {breakdown.length > 0 && <span className={styles.muted}>{breakdown.join(' · ')}</span>}
                  </div>
                )
              })
            ) : (
              <span className={styles.placeholder}>—</span>
            )}
          </div>
          <div className={styles.footer}>
            <div className={styles.status}>
              {status}
              <Tooltip label={t('Refresh')}>
                <ActionIcon
                  size="sm"
                  variant="subtle"
                  color="chatbox-secondary"
                  aria-label={t('Refresh')}
                  loading={loading}
                  disabled={paused}
                  onClick={() => void refresh()}
                >
                  <IconRefresh size={14} />
                </ActionIcon>
              </Tooltip>
            </div>
            <Button
              size="compact-xs"
              variant="subtle"
              color="chatbox-secondary"
              rightSection={<IconExternalLink size={13} />}
              onClick={openBilling}
            >
              {t('Billing dashboard')}
            </Button>
          </div>
        </div>
      </SettingsListItem>
    </SettingsSection>
  )
}
