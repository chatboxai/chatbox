import type { Message } from '@shared/types'
import { rendererApplication } from '@/app/renderer-application'
import { getLogger } from '@/lib/utils'

const log = getLogger('session-cost')

/**
 * Adds a finalized message's cost to the session's running total
 * (`totalCostUsd` on the session header). Messages without a cost (local
 * models, providers without pricing) are skipped. Failures are logged but
 * never surface to the user — the total is informational.
 */
export async function addMessageCostToSession(sessionId: string, message: Message): Promise<void> {
  const cost = message.usage?.costUsd
  if (cost === undefined || !Number.isFinite(cost) || cost <= 0) return
  try {
    await rendererApplication.sessions.updateSessionHeader(sessionId, (current) => {
      if (!current) throw new Error(`Session ${sessionId} not found`)
      const previous = current.totalCostUsd ?? 0
      return { ...current, totalCostUsd: previous + cost }
    })
  } catch (error) {
    log.log('warn', 'Failed to accumulate session cost', { sessionId, error })
  }
}
