import { createStore, useStore } from 'zustand'

interface ImageGenerationUIState {
  currentRecordId: string | null
  setCurrentRecordId: (id: string | null) => void
}

/** Image creator selection. Generation runtime state is owned by `ImageGenerationService`. */
export const imageGenerationStore = createStore<ImageGenerationUIState>((set) => ({
  currentRecordId: null,
  setCurrentRecordId: (id) => set({ currentRecordId: id }),
}))

export function useCurrentRecordId() {
  return useStore(imageGenerationStore, (s) => s.currentRecordId)
}
