import NiceModal from '@ebay/nice-modal-react'

const EXIT_FALLBACK_MS = 700

export async function promptForMissingModel(options: {
  providerCount: number
  t: (key: string) => string
  openProviders: () => void
  openModelSelector: () => void
  signal?: AbortSignal
}): Promise<void> {
  const { providerCount, t, openProviders, openModelSelector, signal } = options
  if (signal?.aborted) return
  const hasProviders = providerCount > 0
  let finishClose: (() => void) | undefined
  let closed = false
  const modalResult = NiceModal.show<boolean>('missing-model-confirm', {
    title: hasProviders ? t('Select Model') : t('Model Provider'),
    message: hasProviders
      ? t('Select a model before sending a message.')
      : t('Set up a model provider before sending a message.'),
    confirmText: hasProviders ? t('Select Model') : t('Add provider'),
    cancelText: t('Cancel'),
    signal,
    onAfterClose: () => {
      closed = true
      finishClose?.()
    },
  })
  const confirmed = await new Promise<boolean>((resolve, reject) => {
    let settled = false
    const finish = (result: boolean) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      resolve(result)
    }
    const abort = () => finish(false)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    void modalResult.then(finish, (error: unknown) => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      reject(error)
    })
  })
  if (!closed && !signal?.aborted) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(finish, EXIT_FALLBACK_MS)
      function finish() {
        clearTimeout(timer)
        signal?.removeEventListener('abort', finish)
        finishClose = undefined
        resolve()
      }
      finishClose = finish
      signal?.addEventListener('abort', finish, { once: true })
      if (closed || signal?.aborted) finish()
    })
  }
  if (!confirmed || signal?.aborted) return
  if (hasProviders) openModelSelector()
  else openProviders()
}
