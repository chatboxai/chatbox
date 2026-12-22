import { PasswordInput, Stack, Switch, Text, TextInput, Title } from '@mantine/core'
import { createFileRoute } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useSettingsStore } from '@/stores/settingsStore'

export const Route = createFileRoute('/settings/speech-to-text')({
  component: RouteComponent,
})

export function RouteComponent() {
  const { t } = useTranslation()
  const extension = useSettingsStore((state) => state.extension)
  const setSettings = useSettingsStore((state) => state.setSettings)
  const speechToText = extension.speechToText ?? {
    enabled: false,
    baseUrl: '',
    model: 'sensevoice',
    apiKey: '',
  }
  const update = (updates: Partial<typeof speechToText>) =>
    setSettings({
      extension: {
        ...extension,
        speechToText: { ...speechToText, ...updates },
      },
    })

  return (
    <Stack p="md" gap="xl" maw={560}>
      <Title order={5}>{t('Audio file transcription')}</Title>
      <Switch
        checked={speechToText.enabled}
        label={t('Transcribe audio file')}
        onChange={(event) => update({ enabled: event.currentTarget.checked })}
      />
      <TextInput
        value={speechToText.baseUrl}
        label={t('API Host')}
        placeholder="http://127.0.0.1:8000/v1"
        onChange={(event) => update({ baseUrl: event.currentTarget.value, apiKey: '' })}
      />
      <TextInput
        value={speechToText.model}
        label={t('Model')}
        placeholder="sensevoice"
        onChange={(event) => update({ model: event.currentTarget.value })}
      />
      <PasswordInput
        value={speechToText.apiKey ?? ''}
        label={t('API Key')}
        placeholder={t('optional') ?? undefined}
        onChange={(event) => update({ apiKey: event.currentTarget.value })}
      />
      <Text size="xs" c="chatbox-gray">
        {t('Selected files go directly to this OpenAI-compatible service. Allow CORS for the web app.')}
      </Text>
    </Stack>
  )
}
