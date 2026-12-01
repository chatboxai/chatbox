import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useState } from 'react'
import platform from '@/platform'
import { SYSTEM_SPEECH_STATUS_KEY } from './useSystemSpeechStatus'

interface LocaleDownload {
  progress?: number
  error?: string
}

export function useSystemSpeechDownload(locale: string) {
  const queryClient = useQueryClient()
  const [downloads, setDownloads] = useState<Record<string, LocaleDownload>>({})

  const download = useCallback(
    async (from = 0) => {
      const target = locale
      const update = (next: LocaleDownload) => setDownloads((current) => ({ ...current, [target]: next }))
      update({ progress: from })
      let error: string | undefined
      try {
        await platform.systemSpeech?.prepare?.(target, (progress) => update({ progress }))
      } catch (e) {
        error = e instanceof Error ? e.message : String(e)
      } finally {
        await queryClient.invalidateQueries({ queryKey: [SYSTEM_SPEECH_STATUS_KEY] })
        update({ error })
      }
    },
    [locale, queryClient]
  )

  const current = downloads[locale]
  return { progress: current?.progress, error: current?.error, download }
}
