import { type PersistStorage, persist } from 'zustand/middleware'
import { useStore } from 'zustand/react'
import { createStore } from 'zustand/vanilla'

export const LAST_USED_MODEL_PERSIST_KEY = 'last-used-model'
export const LAST_USED_MODEL_PERSIST_VERSION = 0

export interface LastUsedModel {
  provider: string
  modelId: string
}

export interface LastUsedModelState {
  chat?: LastUsedModel
  picture?: LastUsedModel
  pictureEditing?: LastUsedModel
  task?: LastUsedModel
}

export interface LastUsedModelActions {
  clearChatModel(expected?: LastUsedModel): void
  setChatModel(provider: string, modelId: string): void
  setPictureModel(provider: string, modelId: string): void
  setPictureEditingModel(provider: string, modelId: string): void
  setTaskModel(provider: string, modelId: string): void
}

export type LastUsedModelStoreState = LastUsedModelState & LastUsedModelActions

export interface CreateLastUsedModelStoreOptions {
  storage: PersistStorage<LastUsedModelState>
  skipHydration?: boolean
}

export function createLastUsedModelStore(options: CreateLastUsedModelStoreOptions) {
  return createStore<LastUsedModelStoreState>()(
    persist(
      (set) => ({
        chat: undefined,
        picture: undefined,
        pictureEditing: undefined,
        task: undefined,
        clearChatModel(expected) {
          set((state) => {
            if (expected && (state.chat?.provider !== expected.provider || state.chat.modelId !== expected.modelId)) {
              return state
            }
            return { chat: undefined }
          })
        },
        setChatModel(provider, modelId) {
          set({ chat: { provider, modelId } })
        },
        setPictureModel(provider, modelId) {
          set({ picture: { provider, modelId } })
        },
        setPictureEditingModel(provider, modelId) {
          set({ pictureEditing: { provider, modelId } })
        },
        setTaskModel(provider, modelId) {
          set({ task: { provider, modelId } })
        },
      }),
      {
        name: LAST_USED_MODEL_PERSIST_KEY,
        version: LAST_USED_MODEL_PERSIST_VERSION,
        storage: options.storage,
        skipHydration: options.skipHydration,
        partialize: ({ chat, picture, pictureEditing, task }) => ({ chat, picture, pictureEditing, task }),
      }
    )
  )
}

export type LastUsedModelStore = ReturnType<typeof createLastUsedModelStore>

export function useLastUsedModelStore<T>(
  store: LastUsedModelStore,
  selector: (state: LastUsedModelStoreState) => T
): T {
  return useStore(store, selector)
}
