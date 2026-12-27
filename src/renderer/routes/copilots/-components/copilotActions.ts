import NiceModal from '@ebay/nice-modal-react'
import type { CopilotDetail } from '@shared/types'
import { t } from 'i18next'
import type { useMyCopilots } from '@/hooks/useCopilots'
import { listCopilotMemories } from '@/stores/agentPersonaStore'
import { MODAL_Z_INDEX } from '@/theme/mantine-theme'

type MyCopilotsStore = ReturnType<typeof useMyCopilots>

type CopilotMemoryReader = { listCopilotMemories: (id: string) => Promise<readonly unknown[]> }

/** Removal deletes every memory stored for the copilot, including ones kept while memory is turned off. */
async function hasStoredMemories(id: string, memory: CopilotMemoryReader) {
  try {
    return (await memory.listCopilotMemories(id)).length > 0
  } catch {
    return true
  }
}

export function openCopilotEditor(copilot: CopilotDetail | null, store: MyCopilotsStore) {
  void NiceModal.show('copilot-settings', {
    copilot,
    mode: copilot ? 'edit' : 'create',
    onSave: (saved: CopilotDetail) => store.addOrUpdate(saved),
  })
}

/** The fields a featured copilot keeps once it is added to My Copilots. */
export function addFeaturedCopilot(copilot: CopilotDetail, store: MyCopilotsStore) {
  store.addOrUpdate({
    id: copilot.id,
    name: copilot.name,
    prompt: copilot.prompt,
    avatar: copilot.avatar,
    backgroundImage: copilot.backgroundImage,
    description: copilot.description,
  })
}

/**
 * Removes the My Copilots copy of a featured copilot after the user confirms. The copy carries the
 * user's edits and any memories stored for it, which removal deletes as well.
 */
export async function confirmRemoveFeaturedCopilot(
  copilot: Pick<CopilotDetail, 'id' | 'name'>,
  store: Pick<MyCopilotsStore, 'remove'>,
  memory: CopilotMemoryReader = { listCopilotMemories }
): Promise<boolean> {
  const message = [
    t('The copy in My Copilots will be deleted, along with any changes you made to it.'),
    (await hasStoredMemories(copilot.id, memory)) ? t("This copilot's memories will be deleted too.") : null,
    t('The featured original is not affected and can be added again.'),
  ]
    .filter(Boolean)
    .join(' ')
  const confirmed = await NiceModal.show('confirm', {
    title: t('Remove {{name}} from My Copilots?', { name: copilot.name }),
    zIndex: MODAL_Z_INDEX + 1,
    message,
    confirmText: t('Remove'),
    cancelText: t('Cancel'),
    danger: true,
  })
  if (confirmed !== true) return false
  store.remove(copilot.id)
  return true
}
