import type { SessionTranscriptOrigin } from '@chatbox/core/ports'
import {
  delayReportedPreparation,
  type SessionTranscriptOptions,
  useSessionTranscript as useSharedSessionTranscript,
} from '@chatbox/react/query'
import { rendererApplication } from '@/app/renderer-application'
import platform from '@/platform'
import { getRendererSlowLibraryBackfillMs } from '@/utils/dev-launch'

export function useSessionPresentation(sessionId: string | null) {
  const query = rendererApplication.sessionHooks.useSessionHeader(sessionId)
  return { ...query, header: query.session }
}

let transcriptSource: SessionTranscriptOptions['source'] | undefined

/** The session service, with the development-only open preparation preview delay when requested. */
export function getSessionTranscriptSource(): SessionTranscriptOptions['source'] {
  if (transcriptSource) return transcriptSource
  const sessions = rendererApplication.sessions
  const delayMs = getRendererSlowLibraryBackfillMs()
  transcriptSource =
    delayMs > 0
      ? {
          readSessionTranscriptWindow: (request) => sessions.readSessionTranscriptWindow(request),
          prefetchSessionThreadLinks: (request) => sessions.prefetchSessionThreadLinks(request),
          prepareSessionForOpen: delayReportedPreparation(
            (request) => sessions.prepareSessionForOpen(request),
            delayMs
          ),
        }
      : sessions
  return transcriptSource
}

export function useSessionTranscript(sessionId: string | null, initialOrigin: SessionTranscriptOrigin = 'tail') {
  return useSharedSessionTranscript({
    sessionId: sessionId ?? '',
    platform: platform.type === 'mobile' ? 'capacitor' : platform.type === 'desktop' ? 'electron' : 'web',
    source: getSessionTranscriptSource(),
    bridge: rendererApplication.sessionQueryBridge,
    initialOrigin,
  })
}
