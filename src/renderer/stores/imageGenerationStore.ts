import { createStore, useStore } from 'zustand'

interface ImageGenerationUIState {
  currentRecordId: string | null
  selectionRevision: number
  setCurrentRecordId: (id: string | null) => void
}

/** Image creator selection. Generation runtime state is owned by `ImageGenerationService`. */
export const imageGenerationStore = createStore<ImageGenerationUIState>((set) => ({
  currentRecordId: null,
  selectionRevision: 0,
  setCurrentRecordId: (id) => set((state) => ({ currentRecordId: id, selectionRevision: state.selectionRevision + 1 })),
}))

export function useCurrentRecordId() {
  return useStore(imageGenerationStore, (s) => s.currentRecordId)
}
