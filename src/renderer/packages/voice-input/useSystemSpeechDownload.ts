import { describeSpeechDownloadError } from '@chatbox/core/domain/settings'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import { useTranslation } from 'react-i18next'
import platform from '@/platform'
import { useSettingsStore } from '@/stores/settingsStore'
import { SYSTEM_SPEECH_STATUS_KEY } from './useSystemSpeechStatus'

interface LocaleDownload {
  progress?: number
  errorDetail?: string
}

export function useSystemSpeechDownload(locale: string) {
  const { t } = useTranslation()
  const interfaceLanguage = useSettingsStore((state) => state.language)
  const queryClient = useQueryClient()
  const [downloads, setDownloads] = useState<Record<string, LocaleDownload>>({})

  const download = useCallback(
    async (from = 0) => {
      const target = locale
      const update = (next: LocaleDownload) => setDownloads((current) => ({ ...current, [target]: next }))
      update({ progress: from })
      let errorDetail: string | undefined
      try {
        await platform.systemSpeech?.prepare?.(target, (progress) => update({ progress }))
      } catch (e) {
        errorDetail = e instanceof Error ? e.message : String(e)
      } finally {
        await queryClient.invalidateQueries({ queryKey: [SYSTEM_SPEECH_STATUS_KEY] })
        update({ errorDetail })
      }
    },
    [locale, queryClient]
  )

  const current = downloads[locale]
  return {
    progress: current?.progress,
    error: current?.errorDetail === undefined ? undefined : describeSpeechDownloadError(locale, interfaceLanguage, t),
    errorDetail: current?.errorDetail,
    download,
  }
}
